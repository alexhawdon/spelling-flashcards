import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { productionTarget, productionWorkerName, uuidPattern } from '../../hosting-targets.ts';
import { command, githubEnvironment, gitSha, publisherEnvironment } from './release-command.mjs';
import { activateReleaseVersion, d1 } from './release-data.mjs';
import { validateBuildOutput } from './validate-build.mjs';

const releaseAsset = 'production.json';
const releaseTagPattern = /^prod-([0-9a-f]{40})$/;
const bookmarkWindow = 7 * 24 * 60 * 60 * 1000;

function releaseTools(env, run) {
  if (
    !/^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPOSITORY ?? '') ||
    !/^[1-9][0-9]*$/.test(env.GITHUB_RUN_ID ?? '') ||
    !/^[0-9a-f]{32}$/.test(env.CLOUDFLARE_ACCOUNT_ID ?? '') ||
    !env.CLOUDFLARE_API_TOKEN
  ) {
    throw new Error('Expected the GitHub release run and scoped Cloudflare publisher.');
  }

  const gh = (args) => run('gh', args, { env: githubEnvironment(env) });
  const release = (args) => gh(['release', ...args, '--repo', env.GITHUB_REPOSITORY]);
  const cf = (args, cwd) => run('cf', args, { env: publisherEnvironment(env), cwd });
  const version = async (id) => {
    if (!uuidPattern.test(id ?? '')) throw new Error('Invalid Worker version ID.');
    const result = JSON.parse(
      await cf(['workers', 'versions', 'get', id, '--worker', productionWorkerName])
    );
    if (result.id !== id) throw new Error('Could not confirm the Worker version.');
    const db = result.env?.DB ?? result.bindings?.find((binding) => binding.name === 'DB');
    return {
      id,
      sha: result.annotations?.['workers/tag'],
      databaseId: db?.type === 'd1' ? (db.database_id ?? db.id) : undefined,
    };
  };
  const activeVersion = async () => {
    const { deployments } = JSON.parse(
      await cf([
        'workers',
        'deployments',
        'list',
        '--worker',
        productionWorkerName,
        '--per-page',
        '1',
      ])
    );
    const versions = deployments?.[0]?.versions;
    if (versions?.length !== 1 || versions[0].percentage !== 100) {
      throw new Error('Could not confirm one active Worker version at 100%.');
    }
    return version(versions[0].version_id);
  };
  const readRelease = async (tag) =>
    JSON.parse(await release(['view', tag, '--json', 'tagName,targetCommitish,isDraft,assets']));
  const readMetadata = async (tag) =>
    JSON.parse(await release(['download', tag, '--pattern', releaseAsset, '--output', '-']));
  return { gh, release, cf, version, activeVersion, readRelease, readMetadata };
}

function validateRelease(release, tag, sha) {
  if (release.tagName !== tag || release.targetCommitish !== sha) {
    throw new Error('The GitHub release does not match the requested commit.');
  }
}

function validateCheckpoint(data) {
  if (
    !uuidPattern.test(data?.databaseId ?? '') ||
    !/^[a-z0-9-]{12,128}$/i.test(data?.bookmark ?? '') ||
    !Number.isFinite(Date.parse(data?.capturedAt ?? ''))
  ) {
    throw new Error('Missing or invalid release bookmark metadata.');
  }
  const { databaseId, bookmark, capturedAt } = data;
  return { databaseId, bookmark, capturedAt };
}

function validateMetadata(data, tag, sha, databaseId) {
  if (
    data?.databaseId !== databaseId ||
    data?.tag !== tag ||
    data?.sha !== sha ||
    data?.worker !== productionWorkerName ||
    !uuidPattern.test(data?.versionId ?? '')
  ) {
    throw new Error('Release metadata does not identify the requested production Worker version.');
  }
  validateCheckpoint(data);
  return data;
}

async function uploadMetadata(release, tag, metadata) {
  const directory = await mkdtemp(join(tmpdir(), 'spelling-release-'));
  try {
    const file = join(directory, releaseAsset);
    await writeFile(file, `${JSON.stringify(metadata, null, 2)}\n`);
    await release(['upload', tag, file]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

// Emit only fixed stage names for the trusted notification workflow.
async function stage(env, name) {
  if (env.GITHUB_OUTPUT) await appendFile(env.GITHUB_OUTPUT, 'stage=' + name + '\n');
}

export async function publish(artifact, env, { run = command, data = d1(env) } = {}) {
  const target = productionTarget(env);
  const { GITHUB_REPOSITORY: repository, GITHUB_SHA: sha, GITHUB_RUN_ID: runId } = env;
  if (!gitSha.test(sha ?? '')) {
    throw new Error('Expected the checked commit.');
  }
  const tools = releaseTools(env, run);
  const currentMain = async () => {
    const current = JSON.parse(await tools.gh(['api', `repos/${repository}/git/ref/heads/main`]))
      .object?.sha;
    if (!gitSha.test(current ?? '')) throw new Error('Could not confirm the current Git revision.');
    return current === sha;
  };

  await validateBuildOutput(artifact, target);
  if (!(await currentMain())) return;

  await stage(env, 'release metadata');
  const tag = `prod-${sha}`;
  let release = await tools.readRelease(tag).catch(() => undefined);
  if (!release) {
    await tools.release([
      'create',
      tag,
      '--draft',
      '--target',
      sha,
      '--title',
      `Production ${sha.slice(0, 12)}`,
    ]);
    release = await tools.readRelease(tag);
  }
  validateRelease(release, tag, sha);
  if (release.assets.some(({ name }) => name === releaseAsset)) {
    const metadata = validateMetadata(
      await tools.readMetadata(tag),
      tag,
      sha,
      env.CLOUDFLARE_D1_DATABASE_ID
    );
    if (release.isDraft) {
      if ((await tools.activeVersion()).id !== metadata.versionId) {
        throw new Error('The bookmarked release is no longer the active production version.');
      }
      await tools.release(['edit', tag, '--draft=false']);
    }
    return metadata;
  }
  if (!release.isDraft)
    throw new Error('The published release is missing its production metadata.');

  if (!(await currentMain())) return;
  await stage(env, 'deployment');
  const databaseId = target.env.DB.id;
  let active = await tools.activeVersion();
  if (active.sha === sha && active.databaseId !== databaseId) {
    throw new Error('The active release uses a different D1 database.');
  }
  await data.initialize(databaseId);
  if (active.sha !== sha) {
    await tools
      .cf(
        [
          'deploy',
          '--prebuilt',
          '--mode',
          target.mode,
          '--tag',
          sha,
          '--message',
          `shared-production run ${runId}`,
          '--no-provision',
          '--quiet',
        ],
        artifact
      )
      .catch(() => {});
    await stage(env, 'deployment verification');
    active = await tools.activeVersion();
  }
  if (active.sha !== sha || active.databaseId !== databaseId) {
    throw new Error('Could not confirm the checked production deployment and D1 binding.');
  }

  await stage(env, 'D1 bookmark');
  const captured = validateCheckpoint(await data.bookmark(databaseId));
  const metadata = { tag, sha, worker: target.worker, versionId: active.id, ...captured };
  await stage(env, 'release metadata');
  await uploadMetadata(tools.release, tag, metadata);
  await tools.release(['edit', tag, '--draft=false']);
  return metadata;
}

export async function restore(
  tag,
  rewindDatabase,
  env,
  { run = command, data = d1(env), activate = activateReleaseVersion, now = Date.now } = {}
) {
  const sha = tag?.match(releaseTagPattern)?.[1];
  if (!sha) throw new Error('Expected a production release tag such as prod-<full Git SHA>.');
  const tools = releaseTools(env, run);
  const release = await tools.readRelease(tag);
  validateRelease(release, tag, sha);
  if (release.isDraft) throw new Error('Choose a published production release.');

  const metadata = validateMetadata(
    await tools.readMetadata(tag),
    tag,
    sha,
    env.CLOUDFLARE_D1_DATABASE_ID
  );
  const target = await tools.version(metadata.versionId);
  if (target.sha !== sha || target.databaseId !== metadata.databaseId) {
    throw new Error('The selected release does not match the retained Worker version.');
  }

  if (rewindDatabase) {
    const capturedAt = Date.parse(metadata.capturedAt);
    if (capturedAt > now() || now() - capturedAt >= bookmarkWindow) {
      throw new Error('The release bookmark is outside the 7-day recovery window.');
    }
    await stage(env, 'database rewind');
    const previous = await data.rewind(metadata.databaseId, metadata.bookmark);
    if (env.GITHUB_STEP_SUMMARY)
      await appendFile(env.GITHUB_STEP_SUMMARY, `D1 bookmark before rewind: \`${previous}\`.\n`);
  }

  await stage(env, 'Worker restore');
  if ((await tools.activeVersion()).id !== metadata.versionId) {
    await activate(env, metadata.versionId).catch(() => {});
    if ((await tools.activeVersion()).id !== metadata.versionId) {
      throw new Error('Could not confirm that the selected Worker version is active.');
    }
  }
  return metadata;
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  try {
    const [operation, artifact] = process.argv.slice(2);
    const env = process.env;
    let metadata;
    if (operation === 'publish' && artifact) metadata = await publish(resolve(artifact), env);
    else if (operation === 'restore' && ['true', 'false'].includes(env.REWIND_DATABASE)) {
      metadata = await restore(env.RELEASE_TAG, env.REWIND_DATABASE === 'true', env);
    } else {
      throw new Error('Expected publish <checked artifact> or restore with a release tag.');
    }
    const database =
      operation === 'publish' ? 'bookmarked' : env.REWIND_DATABASE === 'true' ? 'rewound' : 'kept';
    const message = metadata
      ? `Release ${metadata.tag} · Worker version ${metadata.versionId} · database ${database}.`
      : `Skipped ${env.GITHUB_SHA} because the checked revision is no longer current.`;
    if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, `${message}\n`);
    if (metadata && env.GITHUB_OUTPUT) await appendFile(env.GITHUB_OUTPUT, 'completed=true\n');
    console.log(message);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
