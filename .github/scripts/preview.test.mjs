import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import lock from '../../package-lock.json' with { type: 'json' };
import { verifyPreview } from './preview.mjs';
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
  base: { repo: repository, ref: 'main', sha: previous },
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
  { pull = pr, workflow = run, site = artifact, testedBase = previous, inputs } = {}
) {
  const dir = mkdtempSync(join(tmpdir(), 'spelling-preview-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const eventPath = join(dir, 'event.json');
  const outputPath = join(dir, 'output');
  writeFileSync(
    eventPath,
    JSON.stringify(inputs ? { repository, inputs } : { repository, workflow_run: run })
  );
  writeFileSync(outputPath, '');
  const responses = {
    pulls: [pull],
    'pulls/30': pull,
    'actions/runs/20': workflow,
    'actions/runs/20/artifacts': [{ artifacts: [site] }],
    [`git/commits/${merge}`]: { parents: [{ sha: testedBase }, { sha: head }] },
  };
  if (command === 'verify') {
    const ok = await verifyPreview(async (path) => responses[path], repository, checkedJob);
    return ok ? { publish: 'true' } : {};
  }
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
  await execute(process.execPath, ['.github/scripts/preview.mjs'], {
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
  assert.deepEqual(await gate(t, 'resolve'), {
    number: '30',
    revision: merge,
    artifact_id: '40',
    run_id: '20',
    run_attempt: '1',
  });
});

test('manual reset pins the checked CI run, attempt, revision and artifact for the selected PR', async (t) => {
  const inputs = { operation: 'reset', pr: '30', ci_run: '20' };
  assert.deepEqual(await gate(t, 'resolve', { inputs }), {
    number: '30',
    revision: merge,
    artifact_id: '40',
    run_id: '20',
    run_attempt: '1',
  });
});

test('an artifact associated with another CI run cannot be published', async (t) => {
  const site = { ...artifact, workflow_run: { ...artifact.workflow_run, id: 21 } };
  await assert.rejects(gate(t, 'resolve', { site }), /Expected one build artifact/);
});

test('production and old static artifacts cannot be published as a shared preview', async (t) => {
  for (const name of [`worker-production-${merge}`, `vite-dist-${merge}`]) {
    await assert.rejects(
      gate(t, 'resolve', { site: { ...artifact, name } }),
      /Expected one build artifact/
    );
  }
});

test('recognises the checked merge after GitHub refreshes the synthetic merge ref', async (t) => {
  const pull = { ...pr, merge_commit_sha: previous };
  assert.deepEqual(await gate(t, 'verify', { pull }), {
    publish: 'true',
  });
});

test('rejects a merge of the current head into a different base revision', async (t) => {
  assert.deepEqual(await gate(t, 'verify', { testedBase: 'd'.repeat(40) }), {});
});

test('accepts the current GitHub merge when the run has no PR association', async (t) => {
  const workflow = { ...run, pull_requests: [] };
  assert.deepEqual(await gate(t, 'resolve', { workflow }), {
    number: '30',
    revision: merge,
    artifact_id: '40',
    run_id: '20',
    run_attempt: '1',
  });
});

test('a newer PR head prevents an already queued build from publishing', async (t) => {
  const pull = { ...pr, head: { ...pr.head, sha: previous } };
  assert.deepEqual(await gate(t, 'verify', { pull }), {});
});

test('closing the PR prevents an already queued build from publishing', async (t) => {
  const pull = { ...pr, state: 'closed' };
  assert.deepEqual(await gate(t, 'verify', { pull }), {});
});

test('an outdated workflow attempt cannot publish', async (t) => {
  const workflow = { ...run, run_attempt: 2 };
  assert.deepEqual(await gate(t, 'verify', { workflow }), {});
});

test('a failed workflow cannot publish', async (t) => {
  const workflow = { ...run, conclusion: 'failure' };
  assert.deepEqual(await gate(t, 'resolve', { workflow }), {});
});

test('a fork run is ineligible for preview hosting', async (t) => {
  const workflow = { ...run, head_repository: { ...repository, id: 50 } };
  assert.deepEqual(await gate(t, 'resolve', { workflow }), {});
});

test('a maintainer rerun of Dependabot CI remains ineligible for preview hosting', async (t) => {
  const pull = { ...pr, user: { login: 'dependabot[bot]' } };
  assert.deepEqual(await gate(t, 'resolve', { pull }), {});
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
    producer: {
      name: '@cloudflare/vite-plugin',
      version: lock.packages['node_modules/@cloudflare/vite-plugin'].version,
    },
    buildContext: { isPreview: true, mode: 'shared-preview' },
  };
  const config = {
    name: 'spelling-flashcards-preview',
    compatibilityDate: '2026-11-30',
    workersDev: false,
    previewUrls: true,
    assets: { runWorkerFirst: ['/api/*'] },
    env: {
      DB: { type: 'd1', id: '00000000-0000-4000-8000-000000000000' },
      ACCESS_ISSUER: { type: 'text', value: buildTarget.issuer },
      ACCESS_AUDIENCE: { type: 'text', value: buildTarget.audience },
    },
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

test('accepts public and bundled images, icons and WOFF2 fonts', async (t) => {
  const directory = workerOutput(t, ({ worker }) => {
    for (const extension of ['svg', 'png', 'jpg', 'jpeg', 'webp', 'avif', 'ico', 'woff2']) {
      writeFileSync(join(worker, 'assets', `cards.${extension}`), '');
      writeFileSync(join(worker, 'assets', 'assets', `cards-Ab_12.${extension}`), '');
    }
  });
  await validateBuildOutput(directory, buildTarget);
});

test('rejects unexpected public files and reports the offending asset', async (t) => {
  for (const file of [
    'debug.js',
    'extra.css',
    'other.html',
    'cards.svg.txt',
    'assets/app.js.map',
    'assets/config.json',
    'assets/extra/cards.svg',
  ]) {
    const directory = workerOutput(t, ({ worker }) => {
      const path = join(worker, 'assets', file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, '');
    });
    await assert.rejects(validateBuildOutput(directory, buildTarget), {
      message: `Invalid Cloudflare Build Output: unexpected static asset ${file}`,
    });
  }
});

test('static media cannot replace the required app files', async (t) => {
  for (const file of ['index.html', 'manifest.webmanifest', 'assets/index-example.js']) {
    const directory = workerOutput(t, ({ worker }) => {
      rmSync(join(worker, 'assets', file));
      writeFileSync(join(worker, 'assets', 'assets', 'cards.svg'), '');
    });
    await assert.rejects(validateBuildOutput(directory, buildTarget), /missing/);
  }
});

test('rejects worker output for a different target, mode, account or Access audience', async (t) => {
  const deviations = [
    ({ config }) => (config.name = 'spelling-flashcards'),
    ({ root }) => (root.producer.version = '0.0.0-wrong'),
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
    ({ config }) => (config.env.DB.id = '12345678-abcd-4321-abcd-123456789abc'),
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
    ({ worker }) => writeFileSync(join(worker, 'assets', '.env'), ''),
    ({ worker }) => symlinkSync('index.html', join(worker, 'assets', 'cards.svg')),
  ];
  for (const change of deviations) {
    await assert.rejects(validateBuildOutput(workerOutput(t, change), buildTarget));
  }
});

const previewId = '1'.repeat(32);
const replacementId = '2'.repeat(32);
const deploymentId = '12345678-abcd-4321-abcd-123456789abc';
const previewUrl = 'https://pr-30-spelling-flashcards-preview.example.workers.dev';
const deploymentUrl = 'https://12345678-spelling-flashcards-preview.example.workers.dev';
const deployedOn = '2026-12-08T15:01:38.821834Z';
const previewSettings = {
  ACCESS_ISSUER: buildTarget.issuer,
  ACCESS_AUDIENCE: buildTarget.audience,
  CLOUDFLARE_ACCOUNT_ID: '3'.repeat(32),
  CLOUDFLARE_API_TOKEN: 'preview-scoped-token',
  GITHUB_REPOSITORY: 'owner/spelling-flashcards',
  HOME: '/example/home',
  XDG_STATE_HOME: '/example/github-state',
  GH_TOKEN: 'github-read-token',
  GITHUB_TOKEN: 'alternate-github-token',
  UNRELATED_SECRET: 'preview-test-secret',
};
const checkedJob = {
  number: '30',
  revision: merge,
  runId: '20',
  runAttempt: '1',
  artifactId: '40',
  repository,
};

function cloudflareHarness({
  id = previewId,
  revision = previous,
  lostResponse = false,
  pull = pr,
  afterCloudflare,
} = {}) {
  const operations = [];
  const lookups = [];
  return {
    operations,
    lookups,
    async request(url, init) {
      if (url.includes('/d1/database')) {
        assert.equal(init.headers.Authorization, 'Bearer preview-scoped-token');
        const db = { name: 'spelling-flashcards-pr-30', uuid: deploymentId };
        if (url.endsWith('?name=' + db.name)) return Response.json({ success: true, result: [db] });
        if (init.method === 'DELETE') {
          assert.ok(url.endsWith('/' + db.uuid));
          return Response.json({ success: true, result: {} });
        }
        assert.ok(url.endsWith('/' + db.uuid + '/query'));
        return Response.json({ success: true, result: [{ success: true }] });
      }
      assert.equal(init.headers.Authorization, 'Bearer preview-scoped-token');
      const path = new URL(url).pathname.split('/').slice(-2).join('/');
      lookups.push(path);
      if (path === `${id}/deployments`) {
        return Response.json({
          success: true,
          result_info: { total_count: 2 },
          result: [
            {
              id: '00000000-abcd-4321-abcd-123456789abc',
              created_on: '2026-12-08T15:01:38.821001Z',
            },
            {
              id: deploymentId,
              created_on: deployedOn,
              annotations: { 'workers/commit_sha': revision },
              urls: [deploymentUrl],
            },
          ],
        });
      }
      assert.ok(path === 'previews/pr-30' || path === `previews/${previewId}`);
      if (!id || (path !== 'previews/pr-30' && path !== `previews/${id}`)) {
        return Response.json({ success: false, errors: [{ code: 10025 }] }, { status: 404 });
      }
      return Response.json({
        success: true,
        result: { id, name: 'pr-30', deployed_on: deployedOn, urls: [previewUrl] },
      });
    },
    async command(executable, args, options) {
      if (executable === 'gh') {
        assert.deepEqual(options.env, {
          PATH: previewSettings.PATH,
          HOME: previewSettings.HOME,
          XDG_STATE_HOME: previewSettings.XDG_STATE_HOME,
          GH_TOKEN: previewSettings.GH_TOKEN,
        });
        const endpoint = args[3].replace('repos/owner/spelling-flashcards/', '');
        const { currentPull = pull, currentArtifact = artifact } = afterCloudflare?.(lookups) ?? {};
        const responses = {
          'pulls/30': currentPull,
          'actions/runs/20': run,
          'actions/runs/20/artifacts': [{ artifacts: [currentArtifact] }],
          [`git/commits/${merge}`]: { parents: [{ sha: previous }, { sha: head }] },
        };
        return JSON.stringify(responses[endpoint]);
      }
      assert.equal(executable, 'cf');
      assert.equal(options.env.GH_TOKEN, undefined);
      assert.equal(options.env.GITHUB_TOKEN, undefined);
      if (args[1] === 'delete') {
        assert.deepEqual(args, [
          'previews',
          'delete',
          previewId,
          '--worker',
          buildTarget.worker,
          '--force',
        ]);
        operations.push('retire previous Preview');
        id = undefined;
      } else {
        assert.deepEqual(args, [
          'previews',
          'deploy',
          '--prebuilt',
          '--mode',
          'shared-preview',
          '--worker',
          buildTarget.worker,
          '--preview-name',
          'pr-30',
          '--quiet',
        ]);
        const config = JSON.parse(
          readFileSync(
            join(options.cwd, '.cloudflare/output/v1/workers/default/worker.config.json'),
            'utf8'
          )
        );
        assert.equal(config.env.DB.id, deploymentId);
        assert.equal(options.env.GITHUB_SHA, merge);
        operations.push('upload checked Preview');
        id ??= replacementId;
        revision = merge;
        if (lostResponse) throw new Error('interrupted after uploading');
      }
    },
  };
}

test('an ordinary preview update reconciles a completed upload after losing the CLI response', async (t) => {
  const { publishPreview } = await import('./publish-preview.mjs');
  const { operations, ...dependencies } = cloudflareHarness({ lostResponse: true });
  const directory = workerOutput(t);
  const result = await publishPreview({ ...checkedJob, directory }, previewSettings, dependencies);
  assert.deepEqual(result, { previewId, deploymentId, stableUrl: previewUrl, deploymentUrl });
  assert.deepEqual(
    await publishPreview({ ...checkedJob, directory }, previewSettings, dependencies),
    result
  );
  assert.deepEqual(operations, ['upload checked Preview']);
});

test('a reset replaces the pinned Preview once while a retry keeps its replacement deployment', async (t) => {
  const { publishPreview } = await import('./publish-preview.mjs');
  const { operations, ...dependencies } = cloudflareHarness({ revision: merge });
  const job = { ...checkedJob, directory: workerOutput(t), resetId: previewId };
  const active = await publishPreview(job, previewSettings, dependencies);
  assert.equal(active.previewId, replacementId);
  assert.equal(active.stableUrl, previewUrl);
  assert.deepEqual(await publishPreview(job, previewSettings, dependencies), active);
  assert.deepEqual(operations, ['retire previous Preview', 'upload checked Preview']);
});

test('a reset cannot retire a differently identified Preview or proceed with invalid output', async (t) => {
  const { publishPreview } = await import('./publish-preview.mjs');
  const { operations, ...dependencies } = cloudflareHarness({ id: replacementId });
  const job = { ...checkedJob, directory: workerOutput(t), resetId: previewId };
  await assert.rejects(publishPreview(job, previewSettings, dependencies), /named Preview is now/);
  await assert.rejects(
    publishPreview(
      {
        ...job,
        directory: workerOutput(t, ({ config }) => (config.name = 'spelling-flashcards')),
      },
      previewSettings,
      dependencies
    ),
    /Invalid Cloudflare Build Output/
  );
  assert.deepEqual(operations, []);
});

test('cleanup verifies a closed PR and retires just its immutable Preview ID', async () => {
  const { retirePreview } = await import('./publish-preview.mjs');
  const { operations, ...dependencies } = cloudflareHarness({ pull: { ...pr, state: 'closed' } });
  assert.equal(await retirePreview('30', previewSettings, dependencies), previewId);
  assert.equal(await retirePreview('30', previewSettings, dependencies), undefined);
  assert.deepEqual(operations, ['retire previous Preview']);
});

test('an artifact replaced during the Cloudflare deployment lookup cannot be uploaded', async (t) => {
  const { publishPreview } = await import('./publish-preview.mjs');
  const { operations, ...dependencies } = cloudflareHarness({
    afterCloudflare: (lookups) =>
      lookups.some((path) => path.endsWith('/deployments'))
        ? { currentArtifact: { ...artifact, id: 41 } }
        : {},
  });
  assert.equal(
    await publishPreview(
      { ...checkedJob, directory: workerOutput(t) },
      previewSettings,
      dependencies
    ),
    undefined
  );
  assert.deepEqual(operations, []);
});

test('a PR closed during the Cloudflare lookup cannot reset its Preview', async (t) => {
  const { publishPreview } = await import('./publish-preview.mjs');
  const { operations, ...dependencies } = cloudflareHarness({
    afterCloudflare: (lookups) =>
      lookups.length ? { currentPull: { ...pr, state: 'closed' } } : {},
  });
  assert.equal(
    await publishPreview(
      { ...checkedJob, directory: workerOutput(t), resetId: previewId },
      previewSettings,
      dependencies
    ),
    undefined
  );
  assert.deepEqual(operations, []);
});

test('a PR reopening during the Cloudflare lookup keeps its Preview', async () => {
  const { retirePreview } = await import('./publish-preview.mjs');
  const { operations, ...dependencies } = cloudflareHarness({
    pull: { ...pr, state: 'closed' },
    afterCloudflare: (lookups) => (lookups.length ? { currentPull: pr } : {}),
  });
  assert.equal(await retirePreview('30', previewSettings, dependencies), undefined);
  assert.deepEqual(operations, []);
});

test('a changed PR head between retirement and replacement prevents stale upload', async (t) => {
  const { publishPreview } = await import('./publish-preview.mjs');
  const { operations, ...dependencies } = cloudflareHarness({
    afterCloudflare: (lookups) =>
      lookups.includes(`previews/${previewId}`)
        ? { currentPull: { ...pr, head: { ...pr.head, sha: previous } } }
        : {},
  });
  assert.equal(
    await publishPreview(
      { ...checkedJob, directory: workerOutput(t), resetId: previewId },
      previewSettings,
      dependencies
    ),
    undefined
  );
  assert.deepEqual(operations, ['retire previous Preview']);
});

test('a main advance makes a queued checked PR revision ineligible', async (t) => {
  const pull = { ...pr, base: { ...pr.base, sha: 'd'.repeat(40) } };
  assert.deepEqual(await gate(t, 'verify', { pull }), {});
});

test('a manual reset refuses CI from a different PR or a closed PR', async (t) => {
  const inputs = { operation: 'reset', pr: '30', ci_run: '20' };
  for (const variant of [
    { pull: { ...pr, state: 'closed' } },
    { workflow: { ...run, pull_requests: [{ ...run.pull_requests[0], number: 31 }] } },
  ]) {
    await assert.rejects(
      gate(t, 'resolve', { inputs, ...variant }),
      /does not check the current eligible PR/
    );
  }
});
