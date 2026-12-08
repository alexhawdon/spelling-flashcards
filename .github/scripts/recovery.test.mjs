import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { checkpointTarget } from '../../hosting-targets.ts';
import { PracticeRecovery } from '../../worker/practice-recovery.ts';
import { handleRecovery } from '../../worker/recovery.ts';
import { recoverPractice } from './recovery.mjs';

const activeVersion = '12345678-abcd-4321-abcd-123456789abc';
const activeSha = 'a'.repeat(40);
const objectId = 'b'.repeat(64);
const issuer = 'https://recovery-test.cloudflareaccess.com';
const service = 'restore-service.access';
const target = { activeVersion, activeSha, objectId };
const storage = {};

test('recovery requires the maintenance deployment and the designated restore credential', async (t) => {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'recovery-test-key', alg: 'RS256' };
  t.mock.method(globalThis, 'fetch', async () => Response.json({ keys: [jwk] }));

  const env = {
    ACCESS_ISSUER: issuer,
    ACCESS_AUDIENCE: 'parents',
    CHECKPOINT_AUDIENCE: 'checkpoint',
    CHECKPOINT_CLIENT_ID: 'checkpoint-service.access',
    CHECKPOINT_KV: storage,
    RECOVERY_AUDIENCE: 'recovery',
    RECOVERY_CLIENT_ID: service,
    RECOVERY_PHASE: 'restore',
    WORKER_VERSION: { id: activeVersion, tag: activeSha },
  };
  async function request({
    audience = 'recovery',
    name = service,
    parent,
    body,
    expiry = '1h',
  } = {}) {
    const identity = parent
      ? { sub: 'parent-id', email: 'parent@example.com' }
      : { sub: '', common_name: name };
    const token = await new SignJWT({ type: 'app', ...identity })
      .setProtectedHeader({ alg: 'RS256', kid: jwk.kid })
      .setAudience(audience)
      .setIssuer(issuer)
      .setExpirationTime(expiry)
      .sign(privateKey);
    return new Request('https://example.workers.dev/api/maintenance/recovery', {
      method: 'POST',
      headers: { 'Cf-Access-Jwt-Assertion': token },
      body: JSON.stringify({ ...target, operation: 'status', ...body }),
    });
  }
  const denied = () => assert.fail('A denied request reached the practice object');

  for (const phase of [undefined, 'live', 'bootstrap']) {
    assert.equal(
      (await handleRecovery(await request(), { ...env, RECOVERY_PHASE: phase }, denied)).status,
      404
    );
  }
  for (const credentials of [
    { parent: true },
    { parent: true, audience: 'parents' },
    { audience: 'preview' },
    { audience: 'checkpoint', name: 'checkpoint-service.access' },
    { name: 'checkpoint-service.access' },
    { expiry: '1 second ago' },
  ]) {
    assert.equal((await handleRecovery(await request(credentials), env, denied)).status, 401);
  }
  assert.equal(
    (await handleRecovery(await request({ body: { activeSha: 'c'.repeat(40) } }), env, denied))
      .status,
    409
  );
  assert.equal(
    (await handleRecovery(await request({ body: { operation: 'unrecognized' } }), env, denied))
      .status,
    400
  );
  const restart = await request({
    body: { operation: 'restart', runId: activeVersion, instanceId: activeVersion },
  });
  assert.equal(
    (await handleRecovery(restart, { ...env, RECOVERY_PHASE: 'verify' }, denied)).status,
    409
  );

  const response = await handleRecovery(await request(), env, async (command) => {
    assert.deepEqual(command, { ...target, operation: 'status' });
    return {
      status: 'ready',
      phase: 'restore',
      objectId,
      schemaVersion: 3,
      instanceId: activeVersion,
      versionId: activeVersion,
      writesPaused: true,
      canSchedule: true,
      finalizedRunId: null,
    };
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  assert.equal((await response.json()).objectId, objectId);
});

test('recovery preserves both bookmarks before aborting and requires a different instance to finalize', async () => {
  const runId = '87654321-bcda-4321-bcda-123456789abc';
  const sourceKey = `checkpoint:baseline:${activeVersion}`;
  const recordPrefix = `recovery:${runId}`;
  const state = new Map([['schemaVersion', 99]]);
  const records = new Map([
    [
      sourceKey,
      {
        objectId,
        bookmark: 'selected-bookmark',
        schemaVersion: 3,
        capturedAt: new Date().toISOString(),
      },
    ],
  ]);
  let scheduled = false;
  let aborted = false;
  let failedWrite;
  let blockOriginal;
  let currentBookmark = 'original-bookmark';
  const env = {
    RECOVERY_PHASE: 'restore',
    WORKER_VERSION: { id: activeVersion, tag: activeSha },
    CHECKPOINT_KV: {
      async get(key) {
        return records.get(key) ?? null;
      },
      async put(key, value, options) {
        if (key.endsWith(failedWrite ?? 'never-matches')) throw new Error('private KV failed');
        if (key.endsWith(':original') && blockOriginal) await blockOriginal;
        assert.equal(options.expirationTtl, 2592000);
        records.set(key, JSON.parse(value));
      },
    },
  };
  const ctx = {
    id: { toString: () => objectId },
    storage: {
      kv: { get: (key) => state.get(key), put: (key, value) => state.set(key, value) },
      transactionSync: (fn) => fn(),
      getCurrentBookmark: async () => currentBookmark,
      async onNextSessionRestoreBookmark(bookmark) {
        assert.equal(bookmark, 'selected-bookmark');
        const originals = [...records.entries()].filter(([key]) => key.endsWith(':original'));
        assert.equal(originals.at(-1)[1].bookmark, 'original-bookmark');
        scheduled = true;
        return 'return-bookmark';
      },
    },
    abort() {
      assert.equal(records.get(`${recordPrefix}:return`).bookmark, 'return-bookmark');
      aborted = true;
      throw new Error('object aborted');
    },
  };

  const recovery = new PracticeRecovery(ctx, env);
  const ready = await recovery.run({ ...target, operation: 'status' });
  assert.equal(ready.schemaVersion, 99);
  assert.equal(ready.writesPaused, true);
  const run = { ...target, runId, instanceId: ready.instanceId };
  assert.equal(
    (await recovery.run({ ...run, objectId: 'c'.repeat(64), operation: 'schedule', sourceKey }))
      .status,
    'conflict'
  );
  assert.equal((await recovery.run({ ...run, operation: 'restart' })).status, 'conflict');

  failedWrite = ':original';
  assert.equal(
    (await recovery.run({ ...run, operation: 'schedule', sourceKey })).status,
    'unavailable'
  );
  assert.equal(scheduled, false);
  failedWrite = undefined;

  const hold = Promise.withResolvers();
  blockOriginal = hold.promise;
  const schedule = recovery.run({ ...run, operation: 'schedule', sourceKey });
  assert.equal(
    (await recovery.run({ ...run, operation: 'schedule', sourceKey })).status,
    'conflict'
  );
  assert.equal((await recovery.run({ ...run, operation: 'restart' })).status, 'conflict');
  hold.resolve();
  assert.deepEqual(await schedule, { status: 'scheduled' });
  assert.equal(scheduled, true);
  assert.equal((await recovery.run({ ...run, operation: 'finalize' })).status, 'conflict');
  await assert.rejects(recovery.run({ ...run, operation: 'restart' }), /object aborted/);
  assert.equal(aborted, true);

  const resumedTarget = {
    ...target,
    activeVersion: crypto.randomUUID(),
    activeSha: 'c'.repeat(40),
  };
  const fresh = new PracticeRecovery(ctx, {
    ...env,
    WORKER_VERSION: { id: resumedTarget.activeVersion, tag: resumedTarget.activeSha },
  });
  const restarted = await fresh.run({ ...resumedTarget, operation: 'status' });
  const next = { ...resumedTarget, runId, instanceId: restarted.instanceId, operation: 'finalize' };
  assert.equal((await fresh.run(next)).status, 'conflict');
  state.set('schemaVersion', 3);
  assert.equal((await fresh.run(next)).status, 'conflict');
  await assert.rejects(fresh.run({ ...next, operation: 'restart' }), /object aborted/);
  currentBookmark = 'subsequent-bookmark';
  assert.equal((await fresh.run({ ...next, operation: 'restart' })).status, 'conflict');
  assert.equal((await fresh.run(next)).status, 'finalized');
  assert.equal((await fresh.run({ ...resumedTarget, operation: 'status' })).finalizedRunId, runId);

  state.delete('schemaVersion');
  currentBookmark = 'original-bookmark';
  const interruptedRun = { ...next, runId: crypto.randomUUID() };
  failedWrite = ':return';
  assert.equal(
    (await fresh.run({ ...interruptedRun, operation: 'schedule', sourceKey })).status,
    'unavailable'
  );
  assert.deepEqual(records.get(`recovery:${interruptedRun.runId}:original`).schemaVersion, null);
  assert.equal(records.has(`recovery:${interruptedRun.runId}:return`), false);
  assert.equal((await fresh.run({ ...interruptedRun, operation: 'restart' })).status, 'conflict');
  assert.equal((await fresh.run({ ...resumedTarget, operation: 'status' })).canSchedule, false);
});

test('maintenance builds keep the intended Worker and isolate recovery from the checkpoint gate', () => {
  const settings = {
    ACCESS_ISSUER: issuer,
    ACCESS_AUDIENCE: '1'.repeat(64),
    PREVIEW_AUDIENCE: '2'.repeat(64),
    CHECKPOINT_AUDIENCE: '3'.repeat(64),
    CHECKPOINT_CLIENT_ID: `${'4'.repeat(32)}.access`,
    CHECKPOINT_KV_ID: '5'.repeat(32),
    RECOVERY_AUDIENCE: '6'.repeat(64),
    RECOVERY_CLIENT_ID: `${'7'.repeat(32)}.access`,
    PRODUCTION_AUDIENCE: '8'.repeat(64),
    PRODUCTION_CHECKPOINT_UNPROVISIONED: 'true',
    PRODUCTION_RECOVERY_UNPROVISIONED: 'true',
  };
  for (const [environment, worker] of [
    ['production', 'spelling-flashcards'],
    ['rehearsal', 'spelling-flashcards-rehearsal'],
  ]) {
    const mode = `shared-${environment}`;
    const live = checkpointTarget(mode, settings);
    assert.equal(live.env.RECOVERY_PHASE, undefined);
    for (const [flavor, phase] of [
      ['recovery', 'restore'],
      ['recovery-verify', 'verify'],
    ]) {
      const target = checkpointTarget(`${mode}-${flavor}`, settings);
      assert.equal(target.worker, worker);
      assert.equal(target.preview, false);
      assert.equal(target.env.RECOVERY_PHASE.value, phase);
      assert.equal(target.env.CHECKPOINT_PHASE, undefined);
    }
  }
  assert.throws(
    () =>
      checkpointTarget('shared-production-recovery', {
        ...settings,
        RECOVERY_CLIENT_ID: settings.CHECKPOINT_CLIENT_ID,
      }),
    /separate applications/
  );
  assert.throws(
    () =>
      checkpointTarget('shared-rehearsal-recovery', {
        ...settings,
        PRODUCTION_RECOVERY_AUDIENCE: settings.RECOVERY_AUDIENCE,
        PRODUCTION_RECOVERY_CLIENT_ID: settings.RECOVERY_CLIENT_ID,
      }),
    /separate applications/
  );
});

test('the operator sends only the restore credential after confirming the scoped active version', async () => {
  const env = {
    CLOUDFLARE_ACCOUNT_ID: 'f'.repeat(32),
    CLOUDFLARE_API_TOKEN: 'worker-editor',
    RECOVERY_CLIENT_ID: `${'a'.repeat(32)}.access`,
    RECOVERY_CLIENT_SECRET: 'restore-secret',
    RECOVERY_SHA: activeSha,
    WORKER_ORIGIN: 'https://spelling-flashcards-rehearsal.example.workers.dev',
    PRACTICE_OBJECT_ID: objectId,
  };
  let scheduled = false;
  const deps = {
    async run(executable, args, { env: credentials }) {
      assert.equal(executable, 'cf');
      assert.ok(args.includes('spelling-flashcards-rehearsal'));
      assert.equal(credentials.CLOUDFLARE_API_TOKEN, env.CLOUDFLARE_API_TOKEN);
      assert.equal(credentials.RECOVERY_CLIENT_SECRET, undefined);
      if (args[1] === 'deployments') {
        return JSON.stringify({
          deployments: [{ versions: [{ version_id: activeVersion, percentage: 100 }] }],
        });
      }
      return JSON.stringify({ id: activeVersion, annotations: { 'workers/tag': activeSha } });
    },
    async request(url, init) {
      assert.equal(url.href, env.WORKER_ORIGIN + '/api/maintenance/recovery');
      assert.equal(init.redirect, 'manual');
      assert.equal(init.headers['Cf-Access-Client-Secret'], env.RECOVERY_CLIENT_SECRET);
      assert.ok(!Object.values(init.headers).includes(env.CLOUDFLARE_API_TOKEN));
      const body = JSON.parse(init.body);
      assert.equal(body.objectId, objectId);
      assert.equal(body.activeVersion, activeVersion);
      assert.equal(body.sourceKey, `checkpoint:baseline:${activeVersion}`);
      scheduled = true;
      return new Response(null, { status: 204, headers: { 'X-Practice-Recovery': 'scheduled' } });
    },
  };
  const command = [
    'rehearsal',
    'schedule',
    activeVersion,
    activeVersion,
    `checkpoint:baseline:${activeVersion}`,
  ];
  await assert.rejects(
    recoverPractice(command, { ...env, RECOVERY_SHA: 'c'.repeat(40) }, deps),
    /differs from RECOVERY_SHA/
  );
  assert.equal(scheduled, false);
  assert.equal(await recoverPractice(command, env, deps), 'scheduled');
  assert.equal(scheduled, true);
});
