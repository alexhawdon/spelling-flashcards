import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { publish } from './production.mjs';

const activeVersion = '12345678-abcd-4321-abcd-123456789abc';
const activeSha = 'a'.repeat(40);
const incomingSha = 'b'.repeat(40);
const incomingVersionId = '12345678-abcd-4321-abcd-123456789abe';
const objectId = 'c'.repeat(64);
const settings = {
  ACCESS_ISSUER: 'https://example.cloudflareaccess.com',
  ACCESS_AUDIENCE: 'a'.repeat(64),
  PREVIEW_AUDIENCE: 'b'.repeat(64),
  CHECKPOINT_AUDIENCE: 'c'.repeat(64),
  CHECKPOINT_CLIENT_ID: `${'d'.repeat(32)}.access`,
  CHECKPOINT_KV_ID: 'e'.repeat(32),
  CHECKPOINT_CLIENT_SECRET: 'test-only-secret',
  CLOUDFLARE_ACCOUNT_ID: 'f'.repeat(32),
  CLOUDFLARE_API_TOKEN: 'test-only-publisher',
  WORKER_ORIGIN: 'https://spelling-flashcards.example.workers.dev',
  PRACTICE_OBJECT_ID: objectId,
  GITHUB_REPOSITORY: 'alexhawdon/spelling-flashcards',
  GITHUB_SHA: incomingSha,
  GITHUB_RUN_ID: '1872',
  GITHUB_RUN_ATTEMPT: '2',
};

async function artifact(t, modify = () => {}) {
  const directory = await mkdtemp(join(tmpdir(), 'spelling-production-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const output = join(directory, '.cloudflare', 'output', 'v1');
  const worker = join(output, 'workers', 'default');
  await mkdir(join(worker, 'assets', 'assets'), { recursive: true });
  await mkdir(join(worker, 'bundle'));
  const root = {
    producer: { name: '@cloudflare/vite-plugin', version: '2.0.0-rc.5' },
    buildContext: { isPreview: false, mode: 'shared-production' },
  };
  const config = {
    name: 'spelling-flashcards',
    compatibilityDate: '2026-11-30',
    compatibilityFlags: ['enable_ctx_exports'],
    workersDev: true,
    previewUrls: false,
    assets: { runWorkerFirst: ['/api/*'] },
    env: {
      ACCESS_ISSUER: { type: 'text', value: settings.ACCESS_ISSUER },
      ACCESS_AUDIENCE: { type: 'text', value: settings.ACCESS_AUDIENCE },
      CHECKPOINT_AUDIENCE: { type: 'text', value: settings.CHECKPOINT_AUDIENCE },
      CHECKPOINT_CLIENT_ID: { type: 'text', value: settings.CHECKPOINT_CLIENT_ID },
      CHECKPOINT_PHASE: { type: 'text', value: 'live' },
      CHECKPOINT_KV: { type: 'kv', id: settings.CHECKPOINT_KV_ID },
      WORKER_VERSION: { type: 'version-metadata' },
    },
    exports: { SharedPractice: { type: 'durable-object', storage: 'sqlite' } },
    manifest: { type: 'partial', mainModule: 'index.js', modules: {} },
  };
  modify({ config, root });
  await Promise.all([
    writeFile(join(worker, 'assets', 'index.html'), '<!doctype html>'),
    writeFile(join(worker, 'assets', 'manifest.webmanifest'), '{}'),
    writeFile(join(worker, 'assets', 'assets', 'index-example.js'), ''),
    writeFile(join(worker, 'bundle', 'index.js'), 'export default {};'),
    writeFile(join(output, 'config.json'), JSON.stringify(root)),
    writeFile(join(worker, 'worker.config.json'), JSON.stringify(config)),
  ]);
  return directory;
}

function harness({
  head = incomingSha,
  deployments = [{ versions: [{ version_id: activeVersion, percentage: 100 }] }],
  version = { id: activeVersion, annotations: { 'workers/tag': activeSha } },
  checkpointStatus = 204,
  lostResponse = false,
  acknowledgement = 'saved',
} = {}) {
  const calls = [];
  let published = false;
  return {
    calls,
    async command(executable, args, { cwd, env } = {}) {
      if (executable === 'gh') {
        assert.deepEqual(args, ['api', 'repos/alexhawdon/spelling-flashcards/git/ref/heads/main']);
        assert.equal(env.CLOUDFLARE_API_TOKEN, undefined);
        assert.equal(env.CHECKPOINT_CLIENT_SECRET, undefined);
        calls.push('check Git revision');
        return JSON.stringify({ object: { sha: head } });
      }
      assert.equal(executable, 'cf');
      assert.equal(env.CHECKPOINT_CLIENT_SECRET, undefined);
      if (args[1] === 'deployments') {
        assert.deepEqual(args, [
          'workers',
          'deployments',
          'list',
          '--worker',
          'spelling-flashcards',
          '--per-page',
          '1',
        ]);
        calls.push('identify active deployment');
        const current = [{ versions: [{ version_id: incomingVersionId, percentage: 100 }] }];
        return JSON.stringify({ deployments: published ? current : deployments });
      }
      if (args[1] === 'versions') {
        assert.deepEqual(args, [
          'workers',
          'versions',
          'get',
          published ? incomingVersionId : deployments[0].versions[0].version_id,
          '--worker',
          'spelling-flashcards',
        ]);
        calls.push('identify active Git SHA');
        return JSON.stringify(
          published
            ? {
                id: incomingVersionId,
                annotations: {
                  'workers/tag': incomingSha,
                  'workers/message': 'shared-production run 1872',
                },
              }
            : version
        );
      }
      assert.deepEqual(args, [
        'deploy',
        '--prebuilt',
        '--mode',
        'shared-production',
        '--tag',
        incomingSha,
        '--message',
        'shared-production run 1872',
        '--no-provision',
        '--quiet',
      ]);
      assert.match(cwd, /spelling-production-test-/);
      calls.push('publish checked Worker');
      published = true;
      if (lostResponse) throw new Error('CLI disconnected after publishing');
      return '';
    },
    async request(url, init) {
      assert.equal(
        url.href,
        'https://spelling-flashcards.example.workers.dev/api/maintenance/checkpoint'
      );
      assert.equal(init.redirect, 'manual');
      assert.equal(init.method, 'POST');
      assert.equal(init.headers['Cf-Access-Client-Id'], settings.CHECKPOINT_CLIENT_ID);
      assert.equal(init.headers['Cf-Access-Client-Secret'], settings.CHECKPOINT_CLIENT_SECRET);
      assert.deepEqual(JSON.parse(init.body), {
        operation: 'release',
        activeVersion,
        activeSha: version.annotations['workers/tag'],
        objectId,
        incomingSha,
        runId: '1872',
        runAttempt: '2',
      });
      calls.push('request checkpoint');
      return new Response(checkpointStatus === 204 ? null : 'private response', {
        status: checkpointStatus,
        headers: { 'X-Practice-Checkpoint': acknowledgement },
      });
    },
  };
}

test('publishes the checked Worker only after the current revision receives a saved checkpoint', async (t) => {
  const { calls, ...dependencies } = harness();
  assert.equal(
    await publish('production', await artifact(t), settings, dependencies),
    incomingVersionId
  );
  assert.deepEqual(calls, [
    'check Git revision',
    'identify active deployment',
    'identify active Git SHA',
    'request checkpoint',
    'publish checked Worker',
    'identify active deployment',
    'identify active Git SHA',
  ]);
});

test('a stale Git revision never uses a Cloudflare credential', async (t) => {
  const { calls, ...dependencies } = harness({ head: activeSha });
  assert.equal(await publish('production', await artifact(t), settings, dependencies), undefined);
  assert.deepEqual(calls, ['check Git revision']);
});

test('rejects unchecked target bindings or a paused build before using credentials', async (t) => {
  for (const modify of [
    ({ config }) => (config.env.CHECKPOINT_KV.id = '1'.repeat(32)),
    ({ config }) => delete config.env.WORKER_VERSION,
    ({ root }) => (root.buildContext.mode = 'shared-production-bootstrap'),
    ({ config }) => (config.name = 'spelling-flashcards-rehearsal'),
  ]) {
    const { calls, ...dependencies } = harness();
    await assert.rejects(
      publish('production', await artifact(t, modify), settings, dependencies),
      /Invalid Cloudflare Build Output/
    );
    assert.deepEqual(calls, []);
  }
});

test('ambiguous active versions and missing Git tags block checkpoint and publish', async (t) => {
  const directory = await artifact(t);
  for (const fixtures of [
    { deployments: [] },
    {
      deployments: [
        {
          versions: [
            { version_id: activeVersion, percentage: 90 },
            { version_id: '12345678-abcd-4321-abcd-123456789abe', percentage: 10 },
          ],
        },
      ],
    },
    { version: { id: activeVersion, annotations: {} } },
    {
      version: {
        id: '12345678-abcd-4321-abcd-123456789abe',
        annotations: { 'workers/tag': activeSha },
      },
    },
  ]) {
    const { calls, ...dependencies } = harness(fixtures);
    await assert.rejects(
      publish('production', directory, settings, dependencies),
      /Could not confirm one active Worker version/
    );
    assert.ok(!calls.includes('request checkpoint'));
    assert.ok(!calls.includes('publish checked Worker'));
  }
});

test('any missing checkpoint acknowledgement blocks publish without reading the response body', async (t) => {
  const directory = await artifact(t);
  for (const fixtures of [
    { checkpointStatus: 200 },
    { checkpointStatus: 302 },
    { checkpointStatus: 401 },
    { checkpointStatus: 409 },
    { checkpointStatus: 503 },
    { acknowledgement: '' },
  ]) {
    const { calls, ...dependencies } = harness(fixtures);
    await assert.rejects(
      publish('production', directory, settings, dependencies),
      (error) =>
        error.message.startsWith('Could not confirm the practice checkpoint') &&
        !error.message.includes('private response')
    );
    assert.equal(calls.at(-1), 'request checkpoint');
  }
});

test('network failure blocks deployment with a private error message', async (t) => {
  const { calls, ...dependencies } = harness();
  const directory = await artifact(t);
  await assert.rejects(
    publish('production', directory, settings, {
      ...dependencies,
      async request() {
        throw new Error('private network details');
      },
    }),
    /^Error: Could not confirm the practice checkpoint \(request failed\)\.$/
  );
  assert.equal(calls.at(-1), 'identify active Git SHA');
});

test('rehearsal refuses to reuse a production credential or namespace', async (t) => {
  const { calls, ...dependencies } = harness();
  const directory = await artifact(t);
  const rehearsalSettings = {
    ...settings,
    WORKER_ORIGIN: 'https://spelling-flashcards-rehearsal.example.workers.dev',
    PRODUCTION_AUDIENCE: '1'.repeat(64),
    PRODUCTION_CHECKPOINT_AUDIENCE: '2'.repeat(64),
    PRODUCTION_CHECKPOINT_CLIENT_ID: `${'3'.repeat(32)}.access`,
    PRODUCTION_CHECKPOINT_KV_ID: '4'.repeat(32),
  };
  for (const setting of [
    'ACCESS_AUDIENCE',
    'CHECKPOINT_AUDIENCE',
    'CHECKPOINT_CLIENT_ID',
    'CHECKPOINT_KV_ID',
  ]) {
    const reference =
      setting === 'ACCESS_AUDIENCE' ? 'PRODUCTION_AUDIENCE' : `PRODUCTION_${setting}`;
    await assert.rejects(
      publish(
        'rehearsal',
        directory,
        { ...rehearsalSettings, [setting]: rehearsalSettings[reference] },
        dependencies
      ),
      /separate applications, credentials and storage/
    );
    assert.deepEqual(calls, []);
  }
});

test('a paused bootstrap at the same Git SHA still requires a checkpoint and live deployment', async (t) => {
  const { calls, ...dependencies } = harness({
    version: {
      id: activeVersion,
      annotations: { 'workers/tag': incomingSha, 'workers/message': 'shared-production-bootstrap' },
    },
  });
  assert.equal(
    await publish('production', await artifact(t), settings, dependencies),
    incomingVersionId
  );
  assert.ok(calls.includes('request checkpoint'));
  assert.ok(calls.includes('publish checked Worker'));
});

test('an interrupted upload reconciles the active checked live version and a retry preserves it', async (t) => {
  const { calls, ...dependencies } = harness({ lostResponse: true });
  const directory = await artifact(t);
  assert.equal(await publish('production', directory, settings, dependencies), incomingVersionId);
  assert.equal(await publish('production', directory, settings, dependencies), incomingVersionId);
  assert.equal(calls.filter((call) => call === 'publish checked Worker').length, 1);
  assert.equal(calls.filter((call) => call === 'request checkpoint').length, 1);
});
