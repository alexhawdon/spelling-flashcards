import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { productionTarget } from '../../hosting-targets.ts';
import { publish, restore } from './production.mjs';
import { activateReleaseVersion, releaseData } from './release-data.mjs';

const oldSha = 'a'.repeat(40);
const sha = 'b'.repeat(40);
const tag = `prod-${sha}`;
const versionId = '12345678-abcd-4321-abcd-123456789abc';
const oldVersionId = '12345678-abcd-4321-abcd-123456789abe';
const checkpoint = {
  objectId: 'c'.repeat(64),
  bookmark: 'checkpoint-bookmark',
  schema: 4,
  capturedAt: '2026-12-15T07:00:00.000Z',
};
const env = {
  ACCESS_ISSUER: 'https://example.cloudflareaccess.com',
  ACCESS_AUDIENCE: 'a'.repeat(64),
  PREVIEW_AUDIENCE: 'b'.repeat(64),
  CLOUDFLARE_ACCOUNT_ID: 'f'.repeat(32),
  CLOUDFLARE_API_TOKEN: 'test-deployment-credential',
  CLOUDFLARE_WORKFLOW_API_TOKEN: 'test-workflow-credential',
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
    compatibilityFlags: ['enable_ctx_exports'],
    workersDev: true,
    previewUrls: false,
    assets: { runWorkerFirst: ['/api/*'] },
    env: target.env,
    exports: target.exports,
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
        producer: { name: '@cloudflare/vite-plugin', version: '2.0.0-rc.5' },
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
  draft = false,
  failRewind = false,
  loseDeployResponse = false,
} = {}) {
  let active = oldVersionId;
  let release = metadata ? { tagName: tag, targetCommitish: sha, isDraft: draft } : undefined;
  const calls = [];
  const deps = {
    now: currentTime,
    async run(executable, args, options) {
      if (executable === 'gh') {
        assert.equal(options.env.CLOUDFLARE_API_TOKEN, undefined);
        assert.equal(options.env.CLOUDFLARE_WORKFLOW_API_TOKEN, undefined);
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
      assert.equal(options.env.CLOUDFLARE_WORKFLOW_API_TOKEN, undefined);
      if (args[1] === 'deployments') {
        return JSON.stringify({
          deployments: [{ versions: [{ version_id: active, percentage: 100 }] }],
        });
      }
      if (args[1] === 'versions') {
        const id = args[3];
        return JSON.stringify({
          id,
          annotations: { 'workers/tag': id === versionId ? sha : oldSha },
        });
      }
      assert.equal(args[0], 'deploy');
      assert.ok(args.includes('--prebuilt'));
      calls.push('activate checked build');
      active = versionId;
      if (loseDeployResponse) throw new Error('Lost Cloudflare acknowledgement');
      return '';
    },
    async data(_env, instance, operation) {
      if (operation.operation === 'checkpoint') {
        calls.push('bookmark');
        assert.equal(active, versionId);
        assert.equal(instance, tag);
        assert.equal(operation.versionId, versionId);
        return checkpoint;
      }
      calls.push('rewind');
      assert.equal(instance, 'rewind-1872');
      assert.deepEqual(operation, {
        operation: 'rewind',
        objectId: checkpoint.objectId,
        bookmark: checkpoint.bookmark,
      });
      if (failRewind) throw new Error('Rewind failed');
      return { ...operation, returnBookmark: 'pre-rewind-bookmark' };
    },
    async activate(_env, id) {
      calls.push('activate earlier version');
      active = id;
    },
  };
  return { calls, deps };
}

test('drafts the release, activates the checked Worker, bookmarks it, and publishes', async (t) => {
  const { calls, deps } = harness({ loseDeployResponse: true });
  const site = await artifact(t);
  assert.deepEqual(await publish(site, env, deps), recorded);
  assert.deepEqual(calls, [
    'draft',
    'activate checked build',
    'bookmark',
    'save metadata',
    'publish release',
  ]);
  assert.deepEqual(await publish(site, env, deps), recorded);
  assert.equal(calls.filter((call) => call === 'bookmark').length, 1);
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

test('code-only rollback skips Workflows and can use an expired bookmark', async () => {
  const { calls, deps } = harness({
    metadata: { ...recorded, capturedAt: '2025-12-11T08:00:00Z' },
  });
  await restore(tag, false, { ...env, CLOUDFLARE_WORKFLOW_API_TOKEN: undefined }, deps);
  assert.deepEqual(calls, ['activate earlier version']);
});

test('a failed or expired rewind leaves the Worker deployment alone', async () => {
  const expired = harness({ metadata: { ...recorded, capturedAt: '2025-12-11T08:00:00Z' } });
  await assert.rejects(restore(tag, true, env, expired.deps), /30-day/);
  assert.deepEqual(expired.calls, []);
  const failed = harness({ metadata: recorded, failRewind: true });
  await assert.rejects(restore(tag, true, env, failed.deps), /Rewind failed/);
  assert.deepEqual(failed.calls, ['rewind']);
});

test('reuses the Workflow instance if the create response was lost', async () => {
  const params = { operation: 'checkpoint', versionId };
  let created = false;
  let complete = false;
  let calls = 0;
  const output = await releaseData(env, tag, params, {
    async request(url, init) {
      assert.match(url, /api\.cloudflare\.com.*workflows\/spelling-flashcards-release/);
      assert.equal(init.headers.Authorization, `Bearer ${env.CLOUDFLARE_WORKFLOW_API_TOKEN}`);
      if (init.method === 'POST') {
        assert.deepEqual(JSON.parse(init.body), { instance_id: tag, params });
        calls++;
        created = true;
        throw new Error('Connection lost');
      }
      if (!created) return Response.json({ success: false }, { status: 404 });
      return Response.json({
        success: true,
        result: {
          status: complete ? 'complete' : 'running',
          params,
          output: JSON.stringify(checkpoint),
        },
      });
    },
    async wait() {
      complete = true;
    },
  });
  assert.deepEqual(output, checkpoint);
  assert.equal(calls, 1);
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
