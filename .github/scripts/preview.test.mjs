import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

const execute = promisify(execFile);

const head = 'a'.repeat(40);
const merge = 'b'.repeat(40);
const previous = 'c'.repeat(40);
const repository = { id: 10, name: 'spelling-flashcards', owner: { login: 'owner' } };
const run = {
  id: 20,
  run_attempt: 1,
  path: '.github/workflows/ci.yml',
  event: 'pull_request',
  status: 'completed',
  conclusion: 'success',
  head_repository: repository,
  head_branch: 'feature/hosting',
  head_sha: head,
  actor: { login: 'owner' },
  pull_requests: [
    {
      number: 30,
      head: { repo: repository, ref: 'feature/hosting', sha: head },
      base: { repo: repository, ref: 'main', sha: previous },
    },
  ],
};
const pr = {
  number: 30,
  state: 'open',
  user: { login: 'owner' },
  head: { repo: repository, ref: run.head_branch, sha: head },
  base: { repo: repository, ref: 'main' },
  merge_commit_sha: merge,
};
const artifact = {
  id: 40,
  name: `vite-dist-${merge}`,
  expired: false,
  workflow_run: {
    id: run.id,
    repository_id: repository.id,
    head_repository_id: repository.id,
    head_branch: run.head_branch,
    head_sha: head,
  },
};

async function gate(
  t,
  command,
  { pull = pr, workflow = run, site = artifact, testedBase = previous } = {}
) {
  const dir = mkdtempSync(join(tmpdir(), 'spelling-preview-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const eventPath = join(dir, 'event.json');
  const outputPath = join(dir, 'output');
  writeFileSync(eventPath, JSON.stringify({ repository, workflow_run: run }));
  writeFileSync(outputPath, '');
  const responses = {
    pulls: [pull],
    'pulls/30': pull,
    'actions/runs/20': workflow,
    'actions/runs/20/artifacts': [{ artifacts: [site] }],
    [`git/commits/${merge}`]: { parents: [{ sha: testedBase }, { sha: head }] },
  };
  for (const [endpoint, response] of Object.entries(responses)) {
    writeFileSync(join(dir, endpoint.replaceAll('/', '_')), JSON.stringify(response));
  }
  writeFileSync(
    join(dir, 'gh'),
    `#!/bin/sh
endpoint=\${4#repos/owner/spelling-flashcards/}
file=$(printf '%s' "$endpoint" | tr / _)
cat "${dir}/$file"
`,
    { mode: 0o755 }
  );
  await execute(process.execPath, ['.github/scripts/preview.mjs', ...command], {
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_REPOSITORY: 'owner/spelling-flashcards',
      GITHUB_OUTPUT: outputPath,
    },
  });
  return Object.fromEntries(
    readFileSync(outputPath, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split('='))
  );
}

test('resolves the exact artifact and merge revision from a successful same-repository PR run', async (t) => {
  assert.deepEqual(await gate(t, ['resolve']), {
    number: '30',
    revision: merge,
    artifact_id: '40',
  });
});

test('an artifact associated with another CI run cannot be published', async (t) => {
  const site = { ...artifact, workflow_run: { ...artifact.workflow_run, id: 21 } };
  await assert.rejects(gate(t, ['resolve'], { site }), /Expected one build artifact/);
});

test('recognises the checked merge after GitHub refreshes the synthetic merge ref', async (t) => {
  const pull = { ...pr, merge_commit_sha: previous };
  assert.deepEqual(await gate(t, ['verify', '30', merge], { pull }), { publish: 'true' });
});

test('rejects a merge of the current head into a different base revision', async (t) => {
  assert.deepEqual(await gate(t, ['verify', '30', merge], { testedBase: 'd'.repeat(40) }), {});
});

test('accepts the current GitHub merge when the run has no PR association', async (t) => {
  const workflow = { ...run, pull_requests: [] };
  assert.deepEqual(await gate(t, ['resolve'], { workflow }), {
    number: '30',
    revision: merge,
    artifact_id: '40',
  });
});

test('a newer PR head prevents an already queued build from publishing', async (t) => {
  const pull = { ...pr, head: { ...pr.head, sha: previous } };
  assert.deepEqual(await gate(t, ['verify', '30', merge], { pull }), {});
});

test('closing the PR prevents an already queued build from publishing', async (t) => {
  const pull = { ...pr, state: 'closed' };
  assert.deepEqual(await gate(t, ['verify', '30', merge], { pull }), {});
});

test('an outdated workflow attempt cannot publish', async (t) => {
  const workflow = { ...run, run_attempt: 2 };
  assert.deepEqual(await gate(t, ['verify', '30', merge], { workflow }), {});
});

test('a failed workflow cannot publish', async (t) => {
  const workflow = { ...run, conclusion: 'failure' };
  assert.deepEqual(await gate(t, ['resolve'], { workflow }), {});
});

test('a fork run is ineligible for preview hosting', async (t) => {
  const workflow = { ...run, head_repository: { ...repository, id: 50 } };
  assert.deepEqual(await gate(t, ['resolve'], { workflow }), {});
});

test('a maintainer rerun of Dependabot CI remains ineligible for preview hosting', async (t) => {
  const pull = { ...pr, user: { login: 'dependabot[bot]' } };
  assert.deepEqual(await gate(t, ['resolve'], { pull }), {});
});
