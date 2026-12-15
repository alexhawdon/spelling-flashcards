import { appendFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { productionTarget } from '../../hosting-targets.ts';
import {
  command,
  githubEnvironment,
  gitSha,
  publisherEnvironment,
  versionIdPattern,
} from './release-command.mjs';
import { validateBuildOutput } from './validate-build.mjs';

async function activeWorkerVersion(worker, run, env) {
  try {
    const { deployments } = JSON.parse(
      await run('cf', ['workers', 'deployments', 'list', '--worker', worker, '--per-page', '1'], {
        env,
      })
    );
    const versions = deployments?.[0]?.versions;
    if (versions?.length !== 1 || versions[0].percentage !== 100) throw new Error();
    const id = versions[0].version_id;
    if (!versionIdPattern.test(id ?? '')) throw new Error();
    const version = JSON.parse(
      await run('cf', ['workers', 'versions', 'get', id, '--worker', worker], { env })
    );
    const sha = version.annotations?.['workers/tag'];
    if (version.id !== id || !gitSha.test(sha ?? '')) throw new Error();
    return { id, sha, message: version.annotations['workers/message'] };
  } catch {
    throw new Error('Could not confirm one active Worker version at 100% with a Git SHA tag.');
  }
}

export async function publish(artifact, env, run = command) {
  const target = productionTarget(env);
  const { GITHUB_REPOSITORY: repository, GITHUB_SHA: sha, GITHUB_RUN_ID: runId } = env;
  if (
    !/^[\w.-]+\/[\w.-]+$/.test(repository ?? '') ||
    !gitSha.test(sha ?? '') ||
    !/^[1-9][0-9]*$/.test(runId ?? '') ||
    !/^[0-9a-f]{32}$/.test(env.CLOUDFLARE_ACCOUNT_ID ?? '') ||
    !env.CLOUDFLARE_API_TOKEN
  ) {
    throw new Error('Expected a checked Git revision and scoped Cloudflare publisher.');
  }

  const currentMain = async () => {
    try {
      const current = JSON.parse(
        await run('gh', ['api', `repos/${repository}/git/ref/heads/main`], {
          env: githubEnvironment(env),
        })
      ).object?.sha;
      if (!gitSha.test(current ?? '')) throw new Error();
      return current === sha;
    } catch {
      throw new Error('Could not confirm the current Git revision.');
    }
  };

  await validateBuildOutput(artifact, target);
  if (!(await currentMain())) return;
  const cfEnv = publisherEnvironment(env);
  const message = `${target.mode} run ${runId}`;
  const matches = (version) => version.sha === sha && version.message === message;
  const active = await activeWorkerVersion(target.worker, run, cfEnv);
  if (matches(active)) return active.id;

  if (!(await currentMain())) return;
  await run(
    'cf',
    [
      'deploy',
      '--prebuilt',
      '--mode',
      target.mode,
      '--tag',
      sha,
      '--message',
      message,
      '--no-provision',
      '--quiet',
    ],
    { cwd: artifact, env: cfEnv }
  ).catch(() => {});

  // The upload can succeed even if its acknowledgement is lost.
  const deployed = await activeWorkerVersion(target.worker, run, cfEnv);
  if (!matches(deployed)) {
    throw new Error('Could not confirm the checked live deployment. Recheck before retrying.');
  }
  return deployed.id;
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  try {
    const [artifact] = process.argv.slice(2);
    if (!artifact) throw new Error('Expected a checked production artifact directory.');
    const version = await publish(resolve(artifact), process.env);
    const sha = process.env.GITHUB_SHA;
    const message = version
      ? `Git commit ${sha} is active as Cloudflare live version ${version}.`
      : `Skipped ${sha} because the checked revision is no longer current.`;
    if (process.env.GITHUB_STEP_SUMMARY) {
      await appendFile(process.env.GITHUB_STEP_SUMMARY, `${message}\n`);
    }
    console.log(message);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
