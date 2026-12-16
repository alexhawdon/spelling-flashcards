import assert from 'node:assert/strict';
import { test } from 'node:test';
import manifest from '../../package.json' with { type: 'json' };
import lock from '../../package-lock.json' with { type: 'json' };
import { mergeRoutineUpdate } from './dependabot.mjs';

const repo = 'owner/project';
const base = 'b'.repeat(40);
const head = 'a'.repeat(40);
const merged = 'c'.repeat(40);
const bot = { login: 'dependabot[bot]' };
const repository = { full_name: repo };
const branch = 'dependabot/npm_and_yarn/tooling-abc';

function fixture() {
  const pr = {
    number: 7,
    state: 'open',
    draft: false,
    user: bot,
    commits: 1,
    changed_files: 2,
    base: { repo: repository, ref: 'main', sha: base },
    head: { repo: repository, ref: branch, sha: head },
    mergeable_state: 'clean',
  };
  const commit = {
    sha: head,
    author: bot,
    parents: [{ sha: base }],
    commit: { verification: { verified: true } },
    files: ['package-lock.json', 'package.json'].map((filename) => ({
      filename,
      status: 'modified',
    })),
  };
  const run = {
    conclusion: 'success',
    actor: bot,
    head_sha: head,
    head_repository: repository,
    head_branch: branch,
  };
  const next = structuredClone(manifest);
  const nextLock = structuredClone(lock);
  function bump(name, change) {
    const entry = nextLock.packages['node_modules/' + name];
    const [major, minor, patch] = entry.version.split('.').map(Number);
    entry.version = change(major, minor, patch);
    if (name in next.dependencies) next.dependencies[name] = entry.version;
  }
  bump('jose', (major, minor, patch) => `${major}.${minor}.${patch + 1}`);
  const calls = [];
  const result = { merged: true, sha: merged };
  const api = async (path, method, body) => {
    if (method) {
      calls.push({ path, method, body });
      if (method === 'PUT') return result;
      return;
    }
    const encode = (value) => ({ content: Buffer.from(JSON.stringify(value)).toString('base64') });
    const responses = {
      'pulls?state=open&base=main&per_page=100': [pr],
      'pulls/7': pr,
      ['commits/' + head]: commit,
      [`actions/workflows/ci.yml/runs?event=pull_request&head_sha=${head}&per_page=1`]: {
        workflow_runs: [run],
      },
      ['contents/package.json?ref=' + head]: encode(next),
      ['contents/package-lock.json?ref=' + head]: encode(nextLock),
    };
    assert.ok(Object.hasOwn(responses, path), path);
    return responses[path];
  };
  return {
    pr,
    commit,
    run,
    next,
    nextLock,
    bump,
    calls,
    result,
    execute: () => mergeRoutineUpdate(api, repo, base),
  };
}

test('a signed, checked group of stable patch and minor updates merges once and dispatches main CI', async () => {
  const { bump, calls, execute } = fixture();
  bump('typescript', (major, minor) => `${major}.${minor + 1}.0`);
  await execute();
  assert.deepEqual(calls, [
    { path: 'pulls/7/merge', method: 'PUT', body: { sha: head, merge_method: 'squash' } },
    {
      path: 'dispatches',
      method: 'POST',
      body: { event_type: 'dependabot-merged', client_payload: { sha: merged } },
    },
  ]);
});

test('a lockfile-only update of a direct dependency can merge', async () => {
  const { next, nextLock, pr, commit, bump, calls, execute } = fixture();
  next.dependencies.jose = manifest.dependencies.jose;
  nextLock.packages['node_modules/jose'].version = lock.packages['node_modules/jose'].version;
  bump('typescript', (major, minor, patch) => `${major}.${minor}.${patch + 1}`);
  pr.changed_files = 1;
  commit.files.pop();
  await execute();
  assert.equal(calls.length, 2);
});

test('untrusted, stale, blocked and unchecked PRs never request a merge', async () => {
  for (const change of [
    ({ pr }) => (pr.user = { login: 'someone' }),
    ({ pr }) => (pr.head.repo = { full_name: 'fork/project' }),
    ({ pr }) => (pr.head.ref = 'dependabot/github_actions/action'),
    ({ pr }) => (pr.base.sha = merged),
    ({ pr }) => (pr.draft = true),
    ({ pr }) => (pr.state = 'closed'),
    ({ pr }) => pr.commits++,
    ({ pr }) => (pr.mergeable_state = 'blocked'),
    ({ commit }) => (commit.commit.verification.verified = false),
    ({ commit }) => (commit.author = { login: 'maintainer' }),
    ({ commit }) => (commit.parents[0].sha = merged),
    ({ commit }) => (commit.files[0].filename = '.github/workflows/ci.yml'),
    ({ run }) => (run.head_sha = merged),
    ({ run }) => (run.actor = { login: 'someone' }),
    ({ run }) => (run.conclusion = 'failure'),
  ]) {
    const context = fixture();
    change(context);
    await context.execute();
    assert.deepEqual(context.calls, [], String(change));
  }
});

test('one major, prerelease, downgrade or unrelated manifest edit disqualifies a group', async () => {
  for (const change of [
    ({ bump }) => bump('typescript', (major) => `${major + 1}.0.0`),
    ({ bump }) => bump('typescript', (major, minor) => `${major}.${minor + 1}.0-beta`),
    ({ bump }) => bump('typescript', (major) => `${major - 1}.0.0`),
    ({ next }) => (next.scripts.test = 'true'),
    ({ next }) => (next.dependencies.jose = '*'),
    ({ next }) => (next.dependencies.extra = '1.0.0'),
    ({ nextLock }) => delete nextLock.packages['node_modules/typescript'],
  ]) {
    const context = fixture();
    change(context);
    await context.execute();
    assert.deepEqual(context.calls, [], String(change));
  }
});

test('a rejected merge never requests a release', async () => {
  const { result, execute, calls } = fixture();
  result.merged = false;
  await assert.rejects(execute(), /not confirmed/);
  assert.equal(calls.length, 1);
});
