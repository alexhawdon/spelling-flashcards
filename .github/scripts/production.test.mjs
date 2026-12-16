import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import lock from '../../package-lock.json' with { type: 'json' };
import { productionTarget } from '../../hosting-targets.ts';
import { publish, restore } from './production.mjs';
import { activateReleaseVersion, d1 } from './release-data.mjs';

const oldSha = 'a'.repeat(40);
const sha = 'b'.repeat(40);
const tag = `prod-${sha}`;
const versionId = '12345678-abcd-4321-abcd-123456789abc';
const oldVersionId = '12345678-abcd-4321-abcd-123456789abe';
const checkpoint = {
  databaseId: 'abcdefab-abcd-abcd-abcd-abcdefabcdef',
  bookmark: 'checkpoint-bookmark',
  capturedAt: '2026-12-15T07:00:00.000Z',
};
const env = {
  ACCESS_ISSUER: 'https://example.cloudflareaccess.com',
  ACCESS_AUDIENCE: 'a'.repeat(64),
  PREVIEW_AUDIENCE: 'b'.repeat(64),
  CLOUDFLARE_ACCOUNT_ID: 'f'.repeat(32),
  CLOUDFLARE_API_TOKEN: 'test-deployment-credential',
  CLOUDFLARE_D1_DATABASE_ID: checkpoint.databaseId,
  GITHUB_REPOSITORY: 'alexhawdon/spelling-flashcards',
  GITHUB_SHA: sha,
  GITHUB_RUN_ID: '1872',
  GH_TOKEN: 'test-github-credential',
};
const recorded = { ...checkpoint, sha, tag, versionId, worker: 'spelling-flashcards' };
const currentTime = () => Date.parse('2026-12-16T00:00:00.000Z');

async function artifact(t, change = () => {}) {
  const directory = await mkdtemp(join(tmpdir(), 'spelling-production-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const output = join(directory, '.cloudflare', 'output', 'v1');
  const worker = join(output, 'workers', 'default');
  await mkdir(join(worker, 'assets', 'assets'), { recursive: true });
  await mkdir(join(worker, 'bundle'));
  const target = productionTarget(env);
  const config = {
    name: target.worker,
    compatibilityDate: '2026-11-30',
    workersDev: true,
    previewUrls: false,
    assets: { runWorkerFirst: ['/api/*'] },
    env: target.env,
    manifest: { type: 'partial', mainModule: 'index.js', modules: {} },
  };
  change(config);
  await Promise.all([
    writeFile(join(worker, 'assets', 'index.html'), '<!doctype html>'),
    writeFile(join(worker, 'assets', 'manifest.webmanifest'), '{}'),
    writeFile(join(worker, 'assets', 'assets', 'index-example.js'), ''),
    writeFile(join(worker, 'bundle', 'index.js'), 'export default {};'),
    writeFile(
      join(output, 'config.json'),
      JSON.stringify({
        producer: {
          name: '@cloudflare/vite-plugin',
          version: lock.packages['node_modules/@cloudflare/vite-plugin'].version,
        },
        buildContext: { isPreview: false, mode: 'shared-production' },
      })
    ),
    writeFile(join(worker, 'worker.config.json'), JSON.stringify(config)),
  ]);
  return directory;
}

function harness({
  main = sha,
  metadata,
  initialVersion = oldVersionId,
  databaseId = checkpoint.databaseId,
  failRewind = false,
  loseDeployResponse = false,
} = {}) {
  let active = initialVersion;
  let release = metadata ? { tagName: tag, targetCommitish: sha, isDraft: false } : undefined;
  const calls = [];
  const deps = {
    now: currentTime,
    async run(executable, args, options) {
      if (executable === 'gh') {
        assert.equal(options.env.CLOUDFLARE_API_TOKEN, undefined);
        if (args[0] === 'api') return JSON.stringify({ object: { sha: main } });
        assert.equal(args[2], tag);
        if (args[1] === 'view') {
          if (!release) throw new Error('No release yet');
          return JSON.stringify({
            ...release,
            assets: metadata ? [{ name: 'production.json' }] : [],
          });
        }
        if (args[1] === 'create') {
          assert.ok(args.includes('--draft'));
          calls.push('draft');
          release = { tagName: tag, targetCommitish: sha, isDraft: true };
        }
        if (args[1] === 'download') return JSON.stringify(metadata);
        if (args[1] === 'upload') {
          calls.push('save metadata');
          metadata = JSON.parse(await readFile(args[3], 'utf8'));
        }
        if (args[1] === 'edit') {
          assert.ok(metadata);
          calls.push('publish release');
          release.isDraft = false;
        }
        return '';
      }
      assert.equal(executable, 'cf');
      assert.equal(options.env.GH_TOKEN, undefined);
      if (args[1] === 'deployments') {
        return JSON.stringify({
          deployments: [{ versions: [{ version_id: active, percentage: 100 }] }],
        });
      }
      if (args[1] === 'versions') {
        const id = args[3];
        return JSON.stringify({
          id,
          annotations: id === versionId ? { 'workers/tag': sha } : {},
          env: id === versionId ? { DB: { type: 'd1', database_id: databaseId } } : {},
        });
      }
      assert.equal(args[0], 'deploy');
      assert.ok(args.includes('--prebuilt'));
      calls.push('activate checked build');
      active = versionId;
      if (loseDeployResponse) throw new Error('Lost Cloudflare acknowledgement');
      return '';
    },
    data: {
      async initialize(id) {
        assert.equal(id, checkpoint.databaseId);
        calls.push('initialize');
      },
      async bookmark(id) {
        calls.push('bookmark');
        assert.equal(active, versionId);
        assert.equal(id, checkpoint.databaseId);
        return checkpoint;
      },
      async rewind(id, bookmark) {
        calls.push('rewind');
        assert.equal(id, checkpoint.databaseId);
        assert.equal(bookmark, checkpoint.bookmark);
        if (failRewind) throw new Error('Rewind failed');
        return 'pre-rewind-bookmark';
      },
    },
    async activate(_env, id) {
      calls.push('activate earlier version');
      active = id;
    },
  };
  return { calls, deps };
}

test('replaces an untagged Worker, bookmarks the checked deployment and publishes', async (t) => {
  const { calls, deps } = harness({ loseDeployResponse: true });
  const site = await artifact(t);
  assert.deepEqual(await publish(site, env, deps), recorded);
  assert.deepEqual(calls, [
    'draft',
    'initialize',
    'activate checked build',
    'bookmark',
    'save metadata',
    'publish release',
  ]);
  assert.deepEqual(await publish(site, env, deps), recorded);
  assert.equal(calls.filter((call) => call === 'bookmark').length, 1);
});

test('a retry cannot bookmark a database different from the live binding', async (t) => {
  const { calls, deps } = harness({ initialVersion: versionId, databaseId: oldVersionId });
  await assert.rejects(publish(await artifact(t), env, deps), /different D1 database/);
  assert.deepEqual(calls, ['draft']);
});

test('rejects stale or invalid build artifacts before a draft or production upload', async (t) => {
  const { calls, deps } = harness({ main: oldSha });
  assert.equal(await publish(await artifact(t), env, deps), undefined);
  const invalid = await artifact(t, (config) => {
    config.previewUrls = true;
  });
  await assert.rejects(publish(invalid, env, deps), /Invalid Cloudflare Build Output/);
  assert.deepEqual(calls, []);
});

test('a manual restore rewinds the bookmark before activating the target Worker', async () => {
  const { calls, deps } = harness({ metadata: recorded });
  assert.deepEqual(await restore(tag, true, env, deps), recorded);
  assert.deepEqual(calls, ['rewind', 'activate earlier version']);
});

test('code-only rollback skips D1 and can use an expired bookmark', async () => {
  const { calls, deps } = harness({
    metadata: { ...recorded, capturedAt: '2025-12-11T08:00:00Z' },
  });
  await restore(tag, false, env, deps);
  assert.deepEqual(calls, ['activate earlier version']);
});

test('a failed or expired rewind leaves the Worker deployment alone', async () => {
  const expired = harness({ metadata: { ...recorded, capturedAt: '2025-12-11T08:00:00Z' } });
  await assert.rejects(restore(tag, true, env, expired.deps), /7-day/);
  assert.deepEqual(expired.calls, []);
  const failed = harness({ metadata: recorded, failRewind: true });
  await assert.rejects(restore(tag, true, env, failed.deps), /Rewind failed/);
  assert.deepEqual(failed.calls, ['rewind']);
});

test('rejects a release from another D1 database before rewinding', async () => {
  const { deps, calls } = harness({ metadata: { ...recorded, databaseId: versionId } });
  await assert.rejects(restore(tag, true, env, deps), /metadata/);
  assert.deepEqual(calls, []);
});

test('D1 Time Travel uses the production credential and restores by bookmark', async () => {
  const db = d1(env, async (url, init) => {
    assert.equal(init.headers.Authorization, 'Bearer ' + env.CLOUDFLARE_API_TOKEN);
    const base =
      'https://api.cloudflare.com/client/v4/accounts/' +
      env.CLOUDFLARE_ACCOUNT_ID +
      '/d1/database/' +
      checkpoint.databaseId +
      '/time_travel/';
    if (init.method === 'GET') {
      assert.equal(url, base + 'bookmark');
      return Response.json({ success: true, result: { bookmark: checkpoint.bookmark } });
    }
    assert.equal(url, base + 'restore?bookmark=' + checkpoint.bookmark);
    assert.equal(init.method, 'POST');
    return Response.json({
      success: true,
      result: { bookmark: 'new-bookmark', previous_bookmark: 'previous-bookmark' },
    });
  });
  const { bookmark } = await db.bookmark(checkpoint.databaseId);
  assert.equal(await db.rewind(checkpoint.databaseId, bookmark), 'previous-bookmark');
});

test('preview provisioning uses an exact database name and never accepts a partial match', async () => {
  const calls = [];
  const db = d1(env, async (url, init) => {
    assert.ok(url.includes('/d1/database'));
    calls.push(init.method);
    if (init.method === 'GET')
      return Response.json({
        success: true,
        result: [{ name: 'spelling-flashcards-pr-570', uuid: oldVersionId }],
      });
    assert.equal(init.method, 'POST');
    assert.equal(JSON.parse(init.body).name, 'spelling-flashcards-pr-57');
    return Response.json({
      success: true,
      result: { name: 'spelling-flashcards-pr-57', uuid: versionId },
    });
  });
  assert.equal(await db.preview('57', 'create'), versionId);
  await db.preview('57', 'delete');
  assert.deepEqual(calls, ['GET', 'POST', 'GET']);
});

test('activating an earlier release uses only the scoped deployment credential', async () => {
  await activateReleaseVersion(env, versionId, async (url, init) => {
    assert.match(url, /workers\/scripts\/spelling-flashcards\/deployments$/);
    assert.equal(init.headers.Authorization, `Bearer ${env.CLOUDFLARE_API_TOKEN}`);
    assert.deepEqual(JSON.parse(init.body), {
      strategy: 'percentage',
      versions: [{ version_id: versionId, percentage: 100 }],
      code_update_strategy: { mode: 'immediate' },
    });
    return Response.json({ success: true, result: {} });
  });
});
