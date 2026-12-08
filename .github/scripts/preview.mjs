import { execFile } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { promisify } from 'node:util';

const { repository, workflow_run: eventRun } = JSON.parse(
  readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')
);
const endpoint = `repos/${process.env.GITHUB_REPOSITORY}`;
const [command, number, revision] = process.argv.slice(2);
const shaPattern = /^[0-9a-f]{40}$/;
const artifactPattern = /^worker-preview-([0-9a-f]{40})$/;

const execute = promisify(execFile);

async function api(path, ...args) {
  const { stdout } = await execute('gh', [
    'api',
    '--method',
    'GET',
    `${endpoint}/${path}`,
    ...args,
  ]);
  return JSON.parse(stdout);
}

function output(values) {
  for (const [key, value] of Object.entries(values)) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
  }
}

function eligible(pr, run) {
  return (
    pr.state === 'open' &&
    pr.base.ref === 'main' &&
    pr.base.repo?.id === repository.id &&
    pr.head.repo?.id === repository.id &&
    pr.head.ref === run.head_branch &&
    pr.user.login !== 'dependabot[bot]'
  );
}

async function matchesRevision(pr, run, checkedPull, built) {
  if (run.head_sha !== pr.head.sha) return false;

  // PR CI checks out the synthetic merge ref. GitHub sometimes
  // returns no PR association, so in that case require the current merge SHA.
  if (!checkedPull) return built === pr.merge_commit_sha;

  const commit = await api(`git/commits/${built}`);
  return (
    commit.parents.length === 2 &&
    commit.parents[0].sha === checkedPull.base.sha &&
    commit.parents[1].sha === checkedPull.head.sha
  );
}

async function candidate() {
  if (!Number.isSafeInteger(eventRun?.id)) return;
  const run = await api(`actions/runs/${eventRun.id}`);
  if (
    run.event !== 'pull_request' ||
    run.path !== '.github/workflows/ci.yml' ||
    run.status !== 'completed' ||
    run.conclusion !== 'success' ||
    run.run_attempt !== eventRun.run_attempt ||
    run.head_repository?.id !== repository.id ||
    run.actor.login === 'dependabot[bot]' ||
    !shaPattern.test(run.head_sha)
  )
    return;

  const associatedPulls = run.pull_requests ?? [];
  const checkedPull = associatedPulls.find(
    (pr) =>
      pr.base.repo?.id === repository.id &&
      pr.base.ref === 'main' &&
      pr.head.repo?.id === repository.id &&
      pr.head.ref === run.head_branch &&
      pr.head.sha === run.head_sha
  );
  if (associatedPulls.length && !checkedPull) return;

  if (command === 'verify') {
    if (!/^[1-9]\d*$/.test(number) || !shaPattern.test(revision)) {
      throw new Error('Invalid preview candidate');
    }
    if (checkedPull && String(checkedPull.number) !== number) return;
    const pr = await api(`pulls/${number}`);
    if (!eligible(pr, run) || !(await matchesRevision(pr, run, checkedPull, revision))) return;
    output({ publish: 'true' });
    return;
  }

  const pulls = checkedPull
    ? [await api(`pulls/${checkedPull.number}`)]
    : await api(
        'pulls',
        '-f',
        'state=open',
        '-f',
        'base=main',
        '-f',
        `head=${repository.owner.login}:${run.head_branch}`
      );
  const pr = pulls.find((pull) => eligible(pull, run) && pull.head.sha === run.head_sha);
  if (!pr) return;

  const pages = await api(`actions/runs/${run.id}/artifacts`, '--paginate', '--slurp');
  const artifacts = pages
    .flatMap((page) => page.artifacts)
    .filter(
      ({ expired, name, workflow_run: source }) =>
        !expired &&
        artifactPattern.test(name) &&
        source?.id === run.id &&
        source.repository_id === repository.id &&
        source.head_repository_id === repository.id &&
        source.head_branch === run.head_branch &&
        source.head_sha === run.head_sha
    );
  if (artifacts.length !== 1) {
    throw new Error(`Expected one build artifact for CI run ${run.id}, found ${artifacts.length}`);
  }

  const [artifact] = artifacts;
  const built = artifact.name.match(artifactPattern)[1];
  if (!(await matchesRevision(pr, run, checkedPull, built))) return;
  if (!Number.isSafeInteger(pr.number) || !Number.isSafeInteger(artifact.id)) {
    throw new Error('Invalid GitHub PR or artifact identifier');
  }
  output({ number: pr.number, revision: built, artifact_id: artifact.id });
}

if (command !== 'resolve' && command !== 'verify') {
  throw new Error('Expected resolve or verify');
}

await candidate();
