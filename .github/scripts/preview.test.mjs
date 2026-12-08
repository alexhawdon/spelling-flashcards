import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { validateBuildOutput } from './validate-build.mjs';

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
  name: `worker-preview-${merge}`,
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

test('production and old static artifacts cannot be published as a shared preview', async (t) => {
  for (const name of [`worker-production-${merge}`, `vite-dist-${merge}`]) {
    await assert.rejects(
      gate(t, ['resolve'], { site: { ...artifact, name } }),
      /Expected one build artifact/
    );
  }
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

const buildTarget = {
  mode: 'shared-preview',
  preview: true,
  worker: 'spelling-flashcards-preview',
  issuer: 'https://example.cloudflareaccess.com',
  audience: 'a'.repeat(64),
};

function workerOutput(t, change = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), 'spelling-build-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const output = join(dir, '.cloudflare', 'output', 'v1');
  const worker = join(output, 'workers', 'default');
  mkdirSync(join(worker, 'assets', 'assets'), { recursive: true });
  mkdirSync(join(worker, 'bundle'));
  writeFileSync(join(worker, 'assets', 'index.html'), '<!doctype html>');
  writeFileSync(join(worker, 'assets', 'manifest.webmanifest'), '{}');
  writeFileSync(join(worker, 'assets', 'assets', 'index-example.js'), '');
  writeFileSync(join(worker, 'bundle', 'index.js'), 'export default {};');
  const root = {
    producer: { name: '@cloudflare/vite-plugin', version: '2.0.0-rc.5' },
    buildContext: { isPreview: true, mode: 'shared-preview' },
  };
  const config = {
    name: 'spelling-flashcards-preview',
    compatibilityDate: '2026-12-05',
    compatibilityFlags: ['enable_ctx_exports'],
    workersDev: false,
    previewUrls: true,
    assets: { runWorkerFirst: ['/api/*'] },
    env: {
      ACCESS_ISSUER: { type: 'text', value: buildTarget.issuer },
      ACCESS_AUDIENCE: { type: 'text', value: buildTarget.audience },
    },
    exports: { SharedPractice: { type: 'durable-object', storage: 'sqlite' } },
    manifest: { type: 'partial', mainModule: 'index.js', modules: {} },
  };
  change({ root, config, dir, output, worker });
  writeFileSync(join(output, 'config.json'), JSON.stringify(root));
  writeFileSync(join(worker, 'worker.config.json'), JSON.stringify(config));
  return dir;
}

test('accepts a portable, isolated Preview Build Output', async (t) => {
  await validateBuildOutput(workerOutput(t), buildTarget);
});

test('rejects worker output for a different target, mode, account or Access audience', async (t) => {
  const deviations = [
    ({ config }) => (config.name = 'spelling-flashcards'),
    ({ root }) => (root.buildContext.isPreview = false),
    ({ root }) => (root.buildContext.mode = 'development'),
    ({ root }) => (root.settings = { accountId: 'another-account' }),
    ({ config }) => (config.env.ACCESS_AUDIENCE.value = 'b'.repeat(64)),
    ({ config }) => (config.access = { dev: { aud: buildTarget.audience } }),
  ];
  for (const change of deviations) {
    await assert.rejects(validateBuildOutput(workerOutput(t, change), buildTarget));
  }
});

test('rejects changed routing, bindings and class metadata', async (t) => {
  const deviations = [
    ({ config }) => (config.workersDev = true),
    ({ config }) => (config.assets.runWorkerFirst = false),
    ({ config }) => (config.domains = ['other.example.com']),
    ({ config }) => (config.exports.SharedPractice.state = 'deleted'),
    ({ config }) => (config.env.OTHER = { type: 'kv', id: 'production' }),
  ];
  for (const change of deviations) {
    await assert.rejects(validateBuildOutput(workerOutput(t, change), buildTarget));
  }
});

test('rejects paths that could change deployment inputs or leave the checked tree', async (t) => {
  const deviations = [
    ({ dir }) => writeFileSync(join(dir, '.env'), 'CLOUDFLARE_API_TOKEN=unexpected'),
    ({ config }) => (config.manifest.mainModule = '../../index.js'),
    ({ config }) => (config.manifest.modules['../../outside.js'] = { type: 'esm' }),
    ({ output }) => mkdirSync(join(output, 'containers')),
    ({ worker }) =>
      symlinkSync(join(worker, 'assets', 'index.html'), join(worker, 'bundle', 'other.js')),
    ({ worker }) => writeFileSync(join(worker, 'assets', '_redirects'), '/api/* / 200'),
  ];
  for (const change of deviations) {
    await assert.rejects(validateBuildOutput(workerOutput(t, change), buildTarget));
  }
});
