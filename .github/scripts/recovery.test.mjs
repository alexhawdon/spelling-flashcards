import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { handleRecovery } from '../../worker/recovery.ts';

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
  const { PracticeRecovery } = await import('../../worker/practice-recovery.ts');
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
      getCurrentBookmark: async () => 'original-bookmark',
      async onNextSessionRestoreBookmark(bookmark) {
        assert.equal(bookmark, 'selected-bookmark');
        assert.equal(records.get(`${recordPrefix}:original`).bookmark, 'original-bookmark');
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

  const fresh = new PracticeRecovery(ctx, env);
  const restarted = await fresh.run({ ...target, operation: 'status' });
  const next = { ...run, instanceId: restarted.instanceId, operation: 'finalize' };
  assert.equal((await fresh.run(next)).status, 'conflict');
  state.set('schemaVersion', 3);
  assert.equal((await fresh.run(next)).status, 'finalized');
  assert.equal((await fresh.run({ ...target, operation: 'status' })).finalizedRunId, runId);
});
