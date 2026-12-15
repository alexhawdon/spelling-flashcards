import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { audiencePattern, issuerPattern, previewWorkerName } from '../../hosting-targets.ts';
import { closedPreview, githubApi, verifyPreview } from './preview.mjs';
import { command, gitSha, publisherEnvironment, versionIdPattern } from './release-command.mjs';
import { d1 } from './release-data.mjs';
import { validateBuildOutput } from './validate-build.mjs';

const previewIdPattern = /^[0-9a-f]{32}$/;
const namePattern = /^pr-[1-9][0-9]*$/;
const mode = 'shared-preview';

function cloudflare(env, request) {
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } = env;
  if (!previewIdPattern.test(account ?? '') || !token) {
    throw new Error('Expected a Cloudflare account ID and the scoped Preview publisher token.');
  }
  const base = `https://api.cloudflare.com/client/v4/accounts/${account}/workers/workers/${previewWorkerName}/previews`;
  return async (path) => {
    const response = await request(`${base}/${path}`, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
    });
    const body = await response.json();
    if (response.status === 404 && body.errors?.some(({ code }) => code === 10025)) return;
    if (!response.ok || body.success !== true) {
      throw new Error(`Could not read the Cloudflare Preview (HTTP ${response.status}).`);
    }
    return body;
  };
}

async function getPreview(api, name, lookup = name) {
  const response = await api(lookup);
  if (!response) return;
  const preview = response.result;
  if (!previewIdPattern.test(preview?.id ?? '') || preview.name !== name) {
    throw new Error(`Could not confirm the identity of ${name}.`);
  }
  return preview;
}

function workersUrl(urls, hostname) {
  if (!Array.isArray(urls)) return;
  const pattern = new RegExp(`^https://${hostname}\\.[a-z0-9-]+\\.workers\\.dev/?$`);
  return urls.find((url) => typeof url === 'string' && pattern.test(url))?.replace(/\/$/, '');
}

async function activeDeployment(api, preview) {
  if (!preview?.deployed_on) return;
  const response = await api(`${preview.id}/deployments?per_page=100`);
  const records = response?.result;
  if (!Array.isArray(records) || records.length !== response.result_info?.total_count) {
    throw new Error('Could not confirm the complete Cloudflare Preview deployment list.');
  }

  // Match the exact timestamp including microseconds. Older retained deployments
  // can have the same timestamp after rounding to milliseconds.
  const matches = records.filter(({ created_on }) => created_on === preview.deployed_on);
  const active = matches[0];
  const sha = active?.annotations?.['workers/commit_sha'];
  if (matches.length !== 1 || !versionIdPattern.test(active?.id ?? '') || !gitSha.test(sha ?? '')) {
    throw new Error('Could not confirm one active Cloudflare Preview deployment and its Git SHA.');
  }

  const stableUrl = workersUrl(preview.urls, `${preview.name}-${previewWorkerName}`);
  const deploymentUrl = workersUrl(active.urls, `${active.id.slice(0, 8)}-${previewWorkerName}`);
  if (!stableUrl || !deploymentUrl)
    throw new Error('Could not confirm both Cloudflare Preview URLs.');
  return { sha, previewId: preview.id, deploymentId: active.id, stableUrl, deploymentUrl };
}

async function retire(name, preview, api, run, env) {
  // Use the immutable ID so a delayed request cannot delete a replacement.
  await run('cf', ['previews', 'delete', preview.id, '--worker', previewWorkerName, '--force'], {
    env,
  }).catch(() => {});
  if (await getPreview(api, name, preview.id)) {
    throw new Error(`Could not confirm retirement of ${name} (${preview.id}).`);
  }
}

export async function retirePreview(number, env, { command: run = command, request = fetch } = {}) {
  const name = `pr-${number}`;
  if (!namePattern.test(name)) throw new Error('Expected a PR number.');
  const cfEnv = publisherEnvironment(env);
  const api = cloudflare(cfEnv, request);
  const preview = await getPreview(api, name);
  const { json } = githubApi(env, run);
  if (!(await closedPreview(json, number))) return;
  if (preview) await retire(name, preview, api, run, cfEnv);
  await d1(env, request).preview(number, 'delete');
  return preview?.id;
}

export async function publishPreview(
  { number, revision, directory, resetId, runId, runAttempt, artifactId, repository },
  env,
  { command: run = command, request = fetch } = {}
) {
  const name = `pr-${number}`;
  if (
    !namePattern.test(name) ||
    !gitSha.test(revision ?? '') ||
    (resetId !== undefined && !previewIdPattern.test(resetId))
  ) {
    throw new Error('Expected a checked PR revision and a valid Preview ID for reset.');
  }

  const { ACCESS_ISSUER: issuer, ACCESS_AUDIENCE: audience } = env;
  if (!issuerPattern.test(issuer ?? '') || !audiencePattern.test(audience ?? '')) {
    throw new Error('Expected the Preview Access issuer and audience.');
  }
  await validateBuildOutput(directory, {
    mode,
    worker: previewWorkerName,
    preview: true,
    issuer,
    audience,
  });

  const cfEnv = publisherEnvironment(env);
  const api = cloudflare(cfEnv, request);
  const { json } = githubApi(env, run);
  async function current() {
    const eligible = await verifyPreview(json, repository, {
      number,
      revision,
      runId,
      runAttempt,
      artifactId,
    });
    if (!eligible && env.PREVIEW_OPERATION) {
      throw new Error(
        'The checked Preview artifact or PR revision changed while awaiting publication.'
      );
    }
    return eligible;
  }

  const databases = d1(env, request);
  let previous = await getPreview(api, name);
  if (resetId && previous?.id === resetId) {
    if (!(await current())) return;
    await retire(name, previous, api, run, cfEnv);
    previous = await getPreview(api, name);
  }
  const before = await activeDeployment(api, previous);
  if (!(await current())) return;
  if (before?.sha === revision && before.previewId !== resetId) {
    const { sha: _sha, ...active } = before;
    return active;
  }
  if (resetId && previous) {
    throw new Error(
      `The named Preview is now ${previous.id}. Check it before requesting another reset.`
    );
  }

  if (resetId) await databases.preview(number, 'delete');
  const databaseId = await databases.preview(number, 'create');
  await databases.initialize(databaseId);
  if (!(await current())) return;

  // Only the trusted publisher selects the database, never the PR artifact.
  const configPath = resolve(directory, '.cloudflare/output/v1/workers/default/worker.config.json');
  const original = await readFile(configPath, 'utf8');
  const config = JSON.parse(original);
  config.env.DB.id = databaseId;
  await writeFile(configPath, JSON.stringify(config));
  try {
    await run(
      'cf',
      [
        'previews',
        'deploy',
        '--prebuilt',
        '--mode',
        mode,
        '--worker',
        previewWorkerName,
        '--preview-name',
        name,
        '--quiet',
      ],
      { cwd: directory, env: { ...cfEnv, GITHUB_SHA: revision } }
    ).catch(() => {});
  } finally {
    await writeFile(configPath, original);
  }
  const deployed = await getPreview(api, name);
  const { sha, ...active } = (await activeDeployment(api, deployed)) ?? {};
  if (sha !== revision || active.previewId === resetId) {
    throw new Error(
      'Could not confirm the active checked Preview deployment. Recheck before retrying.'
    );
  }
  return active;
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  try {
    const [operation, number, revision, directory, resetId] = process.argv.slice(2);
    const env = process.env;
    let message;
    if (operation === 'cleanup') {
      const retired = await retirePreview(number, env);
      message = retired
        ? `Retired pr-${number} (${retired}) and its deployments.`
        : `No closed PR Preview to retire for pr-${number}.`;
    } else if (operation === 'publish' && directory) {
      const { repository } = JSON.parse(await readFile(env.GITHUB_EVENT_PATH, 'utf8'));
      const active = await publishPreview(
        {
          number,
          revision,
          directory: resolve(directory),
          resetId,
          repository,
          runId: env.CI_RUN_ID,
          runAttempt: env.CI_RUN_ATTEMPT,
          artifactId: env.ARTIFACT_ID,
        },
        env
      );
      if (active) {
        if (env.GITHUB_OUTPUT) await appendFile(env.GITHUB_OUTPUT, `url=${active.stableUrl}\n`);
        message = [
          `Git commit \`${revision}\` is active in Preview \`${active.previewId}\`, deployment \`${active.deploymentId}\`.`,
          `[Stable Preview URL](${active.stableUrl}) · [Deployment URL](${active.deploymentUrl})`,
        ].join('\n\n');
      } else {
        message = `Skipped ${revision} because the checked PR revision or artifact is no longer current.`;
      }
    } else {
      throw new Error(
        'Expected publish <PR number> <revision> <directory> [old Preview ID] or cleanup <PR number>.'
      );
    }
    if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, `${message}\n`);
    console.log(message);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
