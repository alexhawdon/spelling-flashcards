import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { handleRecovery, recoverPractice, recoveryPath } from '../../worker/recovery.ts';
import { productionTarget } from '../../hosting-targets.ts';

const issuer = 'https://recovery-test.cloudflareaccess.com';
const service = 'restore-service.access';

test('a rewind requires the configured maintainer identity and a valid request', async (t) => {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'recovery-test-key', alg: 'RS256' };
  t.mock.method(globalThis, 'fetch', async () => Response.json({ keys: [jwk] }));
  const env = {
    ACCESS_ISSUER: issuer,
    ACCESS_AUDIENCE: 'parents',
    RECOVERY_AUDIENCE: 'recovery',
    RECOVERY_CLIENT_ID: service,
  };
  async function request({
    audience = 'recovery',
    name = service,
    parent = false,
    body = { operation: 'status' },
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
    return new Request(`https://example.workers.dev${recoveryPath}`, {
      method: 'POST',
      headers: { 'Cf-Access-Jwt-Assertion': token },
      body: JSON.stringify(body),
    });
  }
  const denied = () => assert.fail('A denied request reached practice storage');
  assert.equal(
    (await handleRecovery(await request(), { ...env, RECOVERY_CLIENT_ID: undefined }, denied))
      .status,
    404
  );
  for (const identity of [
    { parent: true },
    { audience: 'parents' },
    { name: 'other-service.access' },
    { expiry: '1 second ago' },
  ]) {
    assert.equal((await handleRecovery(await request(identity), env, denied)).status, 401);
  }
  for (const body of [
    { operation: 'restore', at: '2000-01-01T00:00:00Z' },
    { operation: 'restore', bookmark: 'invalid' },
    { operation: 'restart' },
  ]) {
    assert.equal((await handleRecovery(await request({ body }), env, denied)).status, 400);
  }

  const at = new Date(Date.now() - 60_000).toISOString();
  const response = await handleRecovery(
    await request({ body: { operation: 'restore', at } }),
    env,
    async (command) => {
      assert.deepEqual(command, { operation: 'restore', target: { timestamp: Date.parse(at) } });
      return { bookmark: 'target-bookmark', returnBookmark: 'return-bookmark' };
    }
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  assert.equal((await response.json()).returnBookmark, 'return-bookmark');
});

test('the object schedules Cloudflare recovery and restarts only while it is pending', async () => {
  let current = 'original-bookmark';
  const calls = [];
  const context = {
    storage: {
      async getCurrentBookmark() {
        return current;
      },
      async getBookmarkForTime(timestamp) {
        calls.push(timestamp);
        return 'earlier-bookmark';
      },
      async onNextSessionRestoreBookmark(bookmark) {
        calls.push(bookmark);
        return 'return-bookmark';
      },
    },
    abort() {
      throw new Error('Object restarted');
    },
  };
  assert.deepEqual(await recoverPractice(context, { operation: 'status' }), {
    bookmark: 'original-bookmark',
  });
  assert.deepEqual(
    await recoverPractice(context, {
      operation: 'restore',
      target: { timestamp: 123 },
    }),
    {
      bookmark: 'earlier-bookmark',
      returnBookmark: 'return-bookmark',
    }
  );
  assert.deepEqual(calls, [123, 'earlier-bookmark']);
  const restart = { operation: 'restart', returnBookmark: 'return-bookmark' };
  await assert.rejects(recoverPractice(context, restart), /Object restarted/);
  current = 'return-bookmark';
  await recoverPractice(context, restart);
});

test('only production builds can opt into the separate recovery application', () => {
  const config = {
    ACCESS_ISSUER: issuer,
    ACCESS_AUDIENCE: 'a'.repeat(64),
    PREVIEW_AUDIENCE: 'b'.repeat(64),
  };
  assert.equal(productionTarget(config).env.RECOVERY_AUDIENCE, undefined);
  assert.throws(() => productionTarget({ ...config, RECOVERY_AUDIENCE: 'c'.repeat(64) }));
  assert.throws(() =>
    productionTarget({
      ...config,
      RECOVERY_AUDIENCE: config.PREVIEW_AUDIENCE,
      RECOVERY_CLIENT_ID: `${'d'.repeat(32)}.access`,
    })
  );
  assert.equal(
    productionTarget({
      ...config,
      RECOVERY_AUDIENCE: 'c'.repeat(64),
      RECOVERY_CLIENT_ID: `${'d'.repeat(32)}.access`,
    }).env.RECOVERY_AUDIENCE.value,
    'c'.repeat(64)
  );
});
