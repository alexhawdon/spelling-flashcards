import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { productionTarget, productionWorkerName } from '../../hosting-targets.ts';
import {
  command,
  githubEnvironment,
  gitSha,
  publisherEnvironment,
  versionIdPattern,
} from './release-command.mjs';
import { activateReleaseVersion, releaseData } from './release-data.mjs';
import { validateBuildOutput } from './validate-build.mjs';

const releaseAsset = 'production.json';
const releaseTagPattern = /^prod-([0-9a-f]{40})$/;
const bookmarkWindow = 30 * 24 * 60 * 60 * 1000;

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
    if (!versionIdPattern.test(id ?? '')) throw new Error('Invalid Worker version ID.');
    const result = JSON.parse(
      await cf(['workers', 'versions', 'get', id, '--worker', productionWorkerName])
    );
    const sha = result.annotations?.['workers/tag'];
    if (result.id !== id || !gitSha.test(sha ?? ''))
      throw new Error('Could not confirm the Worker version and Git SHA.');
    return { id, sha };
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
    !/^[0-9a-f]{64}$/.test(data?.objectId ?? '') ||
    !/^[a-z0-9-]{12,128}$/i.test(data?.bookmark ?? '') ||
    !Number.isSafeInteger(data?.schema) ||
    data.schema < 1 ||
    !Number.isFinite(Date.parse(data?.capturedAt ?? ''))
  ) {
    throw new Error('Missing or invalid release bookmark metadata.');
  }
  const { objectId, bookmark, schema, capturedAt } = data;
  return { objectId, bookmark, schema, capturedAt };
}

function validateMetadata(data, tag, sha) {
  if (
    data?.tag !== tag ||
    data?.sha !== sha ||
    data?.worker !== productionWorkerName ||
    !versionIdPattern.test(data?.versionId ?? '')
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

export async function publish(artifact, env, { run = command, data = releaseData } = {}) {
  const target = productionTarget(env);
  const { GITHUB_REPOSITORY: repository, GITHUB_SHA: sha, GITHUB_RUN_ID: runId } = env;
  if (!gitSha.test(sha ?? '') || !env.CLOUDFLARE_WORKFLOW_API_TOKEN) {
    throw new Error('Expected the checked commit and Cloudflare Workflow credential.');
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
    const metadata = validateMetadata(await tools.readMetadata(tag), tag, sha);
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
  let active = await tools.activeVersion();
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
    active = await tools.activeVersion();
    if (active.sha !== sha) throw new Error('Could not confirm the checked production deployment.');
  }

  const captured = validateCheckpoint(
    await data(env, tag, {
      operation: 'checkpoint',
      versionId: active.id,
    })
  );
  const metadata = { tag, sha, worker: target.worker, versionId: active.id, ...captured };
  await uploadMetadata(tools.release, tag, metadata);
  await tools.release(['edit', tag, '--draft=false']);
  return metadata;
}

export async function restore(
  tag,
  rewindDatabase,
  env,
  { run = command, data = releaseData, activate = activateReleaseVersion, now = Date.now } = {}
) {
  const sha = tag?.match(releaseTagPattern)?.[1];
  if (!sha) throw new Error('Expected a production release tag such as prod-<full Git SHA>.');
  const tools = releaseTools(env, run);
  const release = await tools.readRelease(tag);
  validateRelease(release, tag, sha);
  if (release.isDraft) throw new Error('Choose a published production release.');

  const metadata = validateMetadata(await tools.readMetadata(tag), tag, sha);
  if ((await tools.version(metadata.versionId)).sha !== sha) {
    throw new Error('The selected release does not match the retained Worker version.');
  }

  if (rewindDatabase) {
    const capturedAt = Date.parse(metadata.capturedAt);
    if (capturedAt > now() || now() - capturedAt >= bookmarkWindow) {
      throw new Error('The release bookmark is outside the 30-day recovery window.');
    }
    if (!env.CLOUDFLARE_WORKFLOW_API_TOKEN)
      throw new Error('Expected the Cloudflare Workflow credential.');
    const result = await data(env, `rewind-${env.GITHUB_RUN_ID}`, {
      operation: 'rewind',
      objectId: metadata.objectId,
      bookmark: metadata.bookmark,
    });
    if (
      result?.objectId !== metadata.objectId ||
      result?.bookmark !== metadata.bookmark ||
      !result.returnBookmark
    ) {
      throw new Error('Could not confirm the release rewind.');
    }
  }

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
    console.log(message);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
