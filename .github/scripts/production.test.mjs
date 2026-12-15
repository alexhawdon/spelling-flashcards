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
const settings = {
  ACCESS_ISSUER: 'https://example.cloudflareaccess.com',
  ACCESS_AUDIENCE: 'a'.repeat(64),
  PREVIEW_AUDIENCE: 'b'.repeat(64),
  CLOUDFLARE_ACCOUNT_ID: 'f'.repeat(32),
  CLOUDFLARE_API_TOKEN: 'test-only-publisher',
  GITHUB_REPOSITORY: 'alexhawdon/spelling-flashcards',
  GITHUB_SHA: incomingSha,
  GITHUB_RUN_ID: '1872',
  HOME: '/example/home',
  XDG_STATE_HOME: '/example/github-state',
  GH_TOKEN: 'test-only-github',
  GITHUB_TOKEN: 'test-only-alternate-github',
  UNRELATED_SECRET: 'release-test-secret',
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
  main = [incomingSha, incomingSha],
  lostResponse = false,
  published = false,
} = {}) {
  const calls = [];
  return {
    calls,
    async run(executable, args, { cwd, env }) {
      if (executable === 'gh') {
        assert.deepEqual(args, ['api', 'repos/alexhawdon/spelling-flashcards/git/ref/heads/main']);
        assert.equal(env.GH_TOKEN, settings.GH_TOKEN);
        assert.equal(env.CLOUDFLARE_API_TOKEN, undefined);
        calls.push('check Git revision');
        return JSON.stringify({ object: { sha: main.shift() } });
      }
      assert.equal(executable, 'cf');
      assert.equal(env.CLOUDFLARE_API_TOKEN, settings.CLOUDFLARE_API_TOKEN);
      assert.equal(env.GH_TOKEN, undefined);
      assert.equal(env.UNRELATED_SECRET, undefined);
      if (args[1] === 'deployments') {
        calls.push('identify active deployment');
        return JSON.stringify({
          deployments: [
            {
              versions: [
                { version_id: published ? incomingVersionId : activeVersion, percentage: 100 },
              ],
            },
          ],
        });
      }
      if (args[1] === 'versions') {
        return JSON.stringify({
          id: published ? incomingVersionId : activeVersion,
          annotations: {
            'workers/tag': published ? incomingSha : activeSha,
            'workers/message': published ? 'shared-production run 1872' : undefined,
          },
        });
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
  };
}

test('publishes the current checked build and confirms activation after a lost acknowledgement', async (t) => {
  const { calls, run } = harness({ lostResponse: true });
  assert.equal(await publish(await artifact(t), settings, run), incomingVersionId);
  assert.deepEqual(calls, [
    'check Git revision',
    'identify active deployment',
    'check Git revision',
    'publish checked Worker',
    'identify active deployment',
  ]);
});

test('a newer main revision prevents uploading the old checked build', async (t) => {
  const { calls, run } = harness({ main: [incomingSha, activeSha] });
  assert.equal(await publish(await artifact(t), settings, run), undefined);
  assert.deepEqual(calls, [
    'check Git revision',
    'identify active deployment',
    'check Git revision',
  ]);
});

test('a stale build skips all Cloudflare calls', async (t) => {
  const { calls, run } = harness({ main: [activeSha] });
  assert.equal(await publish(await artifact(t), settings, run), undefined);
  assert.deepEqual(calls, ['check Git revision']);
});

test('retrying an already active checked build does not redeploy', async (t) => {
  const { calls, run } = harness({ published: true });
  assert.equal(await publish(await artifact(t), settings, run), incomingVersionId);
  assert.deepEqual(calls, ['check Git revision', 'identify active deployment']);
});

test('a build with unexpected production config is rejected before remote calls', async (t) => {
  const directory = await artifact(t, ({ config }) => {
    config.previewUrls = true;
  });
  await assert.rejects(
    publish(directory, settings, async () => assert.fail('Unexpected remote call')),
    /Invalid Cloudflare Build Output/
  );
});
