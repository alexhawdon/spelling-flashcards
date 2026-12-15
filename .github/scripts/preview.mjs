import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gitSha } from '../../worker/checkpoint-contract.ts';
import { command, githubEnvironment } from './release-command.mjs';

const idPattern = /^[1-9][0-9]*$/;
const artifactPattern = /^worker-preview-([0-9a-f]{40})$/;
const rehearsalArtifactPattern = /^worker-(rehearsal(?:-bootstrap)?)-([0-9a-f]{40})-([1-9][0-9]*)$/;
export const rehearsalBranch = 'integration/shared-practice-41';

export function githubApi(env, run) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPOSITORY ?? '')) {
    throw new Error('Expected the GitHub repository.');
  }
  const endpoint = `repos/${env.GITHUB_REPOSITORY}`;
  const github = (path, options, ...args) =>
    run('gh', ['api', '--method', 'GET', path ? `${endpoint}/${path}` : endpoint, ...args], {
      env: githubEnvironment(env),
      ...options,
    });

  return {
    async json(path, ...args) {
      return JSON.parse(await github(path, undefined, ...args));
    },
    archive(id) {
      if (!idPattern.test(id)) throw new Error('Expected a GitHub artifact ID.');
      return github(`actions/artifacts/${id}/zip`, {
        encoding: 'buffer',
        maxBuffer: 16 * 1024 * 1024,
      });
    },
  };
}

function output(values) {
  for (const [key, value] of Object.entries(values)) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
  }
}

function eligible(pr, run, repository) {
  return (
    pr.state === 'open' &&
    pr.base.ref === 'main' &&
    pr.base.repo?.id === repository.id &&
    pr.head.repo?.id === repository.id &&
    pr.head.ref === run.head_branch &&
    pr.head.sha === run.head_sha &&
    pr.user.login !== 'dependabot[bot]'
  );
}

async function matchesRevision(api, pr, checkedPull, revision) {
  // GitHub can regenerate a synthetic merge SHA without changing its parents.
  // Without a CI PR association, require GitHub's current merge SHA as well.
  if (checkedPull ? checkedPull.base.sha !== pr.base.sha : revision !== pr.merge_commit_sha) {
    return false;
  }
  const commit = await api(`git/commits/${revision}`);
  return (
    commit.parents.length === 2 &&
    commit.parents[0].sha === pr.base.sha &&
    commit.parents[1].sha === pr.head.sha
  );
}

export async function candidate(api, repository, { runId, runAttempt, number, rehearsal }) {
  if (!idPattern.test(runId ?? '')) return;
  const run = await api(`actions/runs/${runId}`);
  if (
    String(run.id) !== runId ||
    run.event !== 'pull_request' ||
    run.path !== '.github/workflows/ci.yml' ||
    run.status !== 'completed' ||
    run.conclusion !== 'success' ||
    !Number.isSafeInteger(run.run_attempt) ||
    (runAttempt !== undefined && String(run.run_attempt) !== runAttempt) ||
    run.head_repository?.id !== repository.id ||
    run.actor.login === 'dependabot[bot]' ||
    (rehearsal && run.head_branch !== rehearsalBranch) ||
    !gitSha.test(run.head_sha)
  )
    return;

  const associatedPulls = run.pull_requests ?? [];
  const checkedPull = associatedPulls.find(
    (pr) =>
      pr.base.repo?.id === repository.id &&
      pr.base.ref === 'main' &&
      pr.head.repo?.id === repository.id &&
      pr.head.ref === run.head_branch &&
      pr.head.sha === run.head_sha &&
      (!number || String(pr.number) === number)
  );
  if (associatedPulls.length && !checkedPull) return;

  const target = number ?? checkedPull?.number;
  const pulls = target
    ? [await api(`pulls/${target}`)]
    : await api(
        'pulls',
        '-f',
        'state=open',
        '-f',
        'base=main',
        '-f',
        `head=${repository.owner.login}:${run.head_branch}`
      );
  const pr = pulls.find(
    (pull) => (!target || String(pull.number) === String(target)) && eligible(pull, run, repository)
  );
  if (!pr) return;

  const artifactRevision = (name) => {
    if (!rehearsal) return name.match(artifactPattern)?.[1];
    const match = name.match(rehearsalArtifactPattern);
    if (match?.[1] === rehearsal && match[3] === String(run.run_attempt)) return match[2];
  };
  const pages = await api(`actions/runs/${runId}/artifacts`, '--paginate', '--slurp');
  const artifacts = pages
    .flatMap((page) => page.artifacts)
    .filter(
      ({ expired, name, workflow_run: source }) =>
        !expired &&
        artifactRevision(name) &&
        source?.id === run.id &&
        source.repository_id === repository.id &&
        source.head_repository_id === repository.id &&
        source.head_branch === run.head_branch &&
        source.head_sha === run.head_sha
    );
  if (artifacts.length !== 1) {
    throw new Error(`Expected one build artifact for CI run ${runId}, found ${artifacts.length}`);
  }

  const [artifact] = artifacts;
  const revision = artifactRevision(artifact.name);
  if (!(await matchesRevision(api, pr, checkedPull, revision))) return;
  if (!Number.isSafeInteger(pr.number) || !Number.isSafeInteger(artifact.id)) {
    throw new Error('Invalid GitHub PR or artifact identifier');
  }
  // The run, artifact and merge lookups can outlast a PR update or close.
  const current = await api(`pulls/${pr.number}`);
  if (
    current.number !== pr.number ||
    !eligible(current, run, repository) ||
    current.base.sha !== pr.base.sha ||
    (!checkedPull && current.merge_commit_sha !== revision)
  )
    return;

  return {
    number: String(pr.number),
    revision,
    artifact_id: String(artifact.id),
    run_id: runId,
    run_attempt: String(run.run_attempt),
    ...(rehearsal ? { digest: artifact.digest } : {}),
  };
}

export async function verifyPreview(
  api,
  repository,
  { number, revision, runId, runAttempt, artifactId }
) {
  if (
    ![number, runId, runAttempt, artifactId].every((id) => idPattern.test(id ?? '')) ||
    !gitSha.test(revision ?? '')
  ) {
    throw new Error('Invalid checked preview candidate.');
  }
  const result = await candidate(api, repository, { runId, runAttempt, number });
  return result?.revision === revision && result.artifact_id === artifactId;
}

export async function closedPreview(api, number) {
  if (!idPattern.test(number ?? '')) throw new Error('Expected a PR number.');
  const pr = await api(`pulls/${number}`);
  return String(pr.number) === number && pr.state === 'closed';
}

async function main() {
  const env = process.env;
  const {
    repository,
    workflow_run: eventRun,
    inputs,
  } = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  const { json: api } = githubApi(env, command);
  const [operation, ...args] = process.argv.slice(2);
  if (operation === 'resolve') {
    if (inputs) {
      const number = String(inputs.pr ?? '');
      const runId = String(inputs.ci_run ?? '');
      if (!idPattern.test(number) || !idPattern.test(runId)) {
        throw new Error('Expected a PR number and the successful CI run ID.');
      }
      const result = await candidate(api, repository, { number, runId });
      if (!result) throw new Error('The selected CI run does not check the current eligible PR.');
      output(result);
    } else {
      const result = await candidate(api, repository, {
        runId: String(eventRun?.id),
        runAttempt: String(eventRun?.run_attempt),
      });
      if (result) output(result);
    }
  } else if (operation === 'verify') {
    const [number, revision, runId, runAttempt, artifactId] = args;
    if (await verifyPreview(api, repository, { number, revision, runId, runAttempt, artifactId })) {
      output({ publish: 'true' });
    } else if (inputs) {
      throw new Error(
        'The checked Preview artifact or PR revision changed while awaiting publication.'
      );
    }
  } else if (operation === 'closed') {
    const [number] = args;
    if (await closedPreview(api, number)) output({ closed: 'true' });
  } else {
    throw new Error('Expected resolve, verify or closed.');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) await main();
