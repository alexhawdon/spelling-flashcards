import { execFile } from 'node:child_process';
import { appendFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  checkpointPath,
  gitSha,
  objectIdPattern,
  versionIdPattern,
} from '../../worker/checkpoint-contract.ts';
import { checkpointTarget } from '../../hosting-targets.ts';
import { validateBuildOutput } from './validate-build.mjs';

const execute = promisify(execFile);
const cf = fileURLToPath(new URL('../../node_modules/.bin/cf', import.meta.url));
const count = /^[1-9][0-9]*$/;

export async function command(executable, args, options) {
  return (await execute(executable === 'cf' ? cf : executable, args, options)).stdout;
}

function targetSettings(environment, env) {
  if (environment !== 'production' && environment !== 'rehearsal') {
    throw new Error('Expected production or rehearsal.');
  }
  const target = checkpointTarget(`shared-${environment}`, env);
  const origin = env.WORKER_ORIGIN;
  if (
    !origin?.startsWith(`https://${target.worker}.`) ||
    !/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/.test(origin) ||
    !objectIdPattern.test(env.PRACTICE_OBJECT_ID ?? '') ||
    !/^[0-9a-f]{32}$/.test(env.CLOUDFLARE_ACCOUNT_ID ?? '') ||
    !env.CLOUDFLARE_API_TOKEN ||
    !env.CHECKPOINT_CLIENT_SECRET
  ) {
    throw new Error(
      'Expected a scoped Cloudflare publisher, checkpoint credential, origin and practice object ID.'
    );
  }
  return { ...target, origin };
}

export async function activeWorkerVersion(target, run, cfEnv) {
  let activeVersion;
  let activeSha;
  let message;
  try {
    const { deployments } = JSON.parse(
      await run(
        'cf',
        ['workers', 'deployments', 'list', '--worker', target.worker, '--per-page', '1'],
        {
          env: cfEnv,
        }
      )
    );
    const versions = deployments?.[0]?.versions;
    if (versions?.length !== 1 || versions[0].percentage !== 100) throw new Error();
    activeVersion = versions[0].version_id;
    if (!versionIdPattern.test(activeVersion ?? '')) throw new Error();
    const version = JSON.parse(
      await run('cf', ['workers', 'versions', 'get', activeVersion, '--worker', target.worker], {
        env: cfEnv,
      })
    );
    activeSha = version.annotations?.['workers/tag'];
    message = version.annotations?.['workers/message'];
    if (version.id !== activeVersion || !gitSha.test(activeSha ?? '')) throw new Error();
  } catch {
    throw new Error('Could not confirm one active Worker version at 100% with a Git SHA tag.');
  }

  return { activeVersion, activeSha, message };
}

async function requestCheckpoint(target, request, env, { activeVersion, activeSha }, details) {
  const response = await request(new URL(checkpointPath, target.origin), {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(30000),
    headers: {
      'Content-Type': 'application/json',
      'Cf-Access-Client-Id': env.CHECKPOINT_CLIENT_ID,
      'Cf-Access-Client-Secret': env.CHECKPOINT_CLIENT_SECRET,
    },
    body: JSON.stringify({
      ...details,
      activeVersion,
      activeSha,
      objectId: env.PRACTICE_OBJECT_ID,
    }),
  }).catch(() => undefined);
  if (response?.status !== 204 || response.headers.get('X-Practice-Checkpoint') !== 'saved') {
    const status = response ? `HTTP ${response.status}` : 'request failed';
    await response?.body?.cancel().catch(() => {});
    throw new Error(`Could not confirm the practice checkpoint (${status}).`);
  }
}

export async function publish(
  environment,
  directory,
  env,
  { command: run = command, request = fetch } = {}
) {
  const target = targetSettings(environment, env);
  const {
    GITHUB_REPOSITORY: repository,
    GITHUB_SHA: incomingSha,
    GITHUB_RUN_ID: runId,
    GITHUB_RUN_ATTEMPT: runAttempt,
    CHECKPOINT_CLIENT_SECRET: _checkpointSecret,
    CLOUDFLARE_API_TOKEN: apiToken,
    GH_TOKEN: ghToken,
    ...publicEnv
  } = env;
  if (
    !/^[\w.-]+\/[\w.-]+$/.test(repository ?? '') ||
    !gitSha.test(incomingSha ?? '') ||
    !count.test(runId ?? '') ||
    !count.test(runAttempt ?? '')
  ) {
    throw new Error('Expected a checked Git revision and release run.');
  }

  await validateBuildOutput(directory, target);
  const ref = environment === 'production' ? 'main' : 'integration/shared-practice-41';
  let current;
  try {
    current = JSON.parse(
      await run('gh', ['api', `repos/${repository}/git/ref/heads/${ref}`], {
        env: { ...publicEnv, GH_TOKEN: ghToken },
      })
    ).object?.sha;
    if (!gitSha.test(current ?? '')) throw new Error();
  } catch {
    throw new Error('Could not confirm the current Git revision.');
  }
  if (current !== incomingSha) return;

  const cfEnv = { ...publicEnv, CLOUDFLARE_API_TOKEN: apiToken, CF_SEND_TELEMETRY: 'false' };
  const message = `${target.mode} run ${runId}`;
  const active = await activeWorkerVersion(target, run, cfEnv);
  if (active.activeSha === incomingSha && active.message === message) {
    return active.activeVersion;
  }

  await requestCheckpoint(target, request, env, active, {
    operation: 'release',
    incomingSha,
    runId,
    runAttempt,
  });

  await run(
    'cf',
    [
      'deploy',
      '--prebuilt',
      '--mode',
      target.mode,
      '--tag',
      incomingSha,
      '--message',
      message,
      '--no-provision',
      '--quiet',
    ],
    { cwd: directory, env: cfEnv }
  ).catch(() => {});

  // The response can be lost after the upload has reached Cloudflare.
  const deployed = await activeWorkerVersion(target, run, cfEnv);
  if (deployed.activeSha !== incomingSha || deployed.message !== message) {
    throw new Error('Could not confirm the checked live deployment. Recheck before retrying.');
  }
  return deployed.activeVersion;
}

export async function captureBaseline(
  environment,
  env,
  { command: run = command, request = fetch } = {}
) {
  const target = targetSettings(environment, env);
  const { CHECKPOINT_CLIENT_SECRET: _checkpointSecret, GH_TOKEN: _ghToken, ...cfEnv } = env;
  const active = await activeWorkerVersion(target, run, cfEnv);
  await requestCheckpoint(target, request, env, active, { operation: 'bootstrap-empty' });
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  try {
    const [operation, environment, directory] = process.argv.slice(2);
    if (operation === 'baseline') {
      await captureBaseline(environment, process.env);
      console.log('Saved the empty practice baseline.');
    } else if (operation === 'publish' && directory) {
      const version = await publish(environment, resolve(directory), process.env);
      const sha = process.env.GITHUB_SHA;
      const message = version
        ? `Git commit ${sha} is active as Cloudflare live version ${version}.`
        : `Skipped ${sha} because the checked revision is no longer current.`;
      if (process.env.GITHUB_STEP_SUMMARY) {
        await appendFile(process.env.GITHUB_STEP_SUMMARY, `${message}\n`);
      }
      console.log(message);
    } else {
      throw new Error(
        'Expected publish <production|rehearsal> <directory> or baseline <production|rehearsal>.'
      );
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
