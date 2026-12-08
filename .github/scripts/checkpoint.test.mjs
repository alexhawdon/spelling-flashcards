import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { handleCheckpoint } from '../../worker/checkpoint.ts';
import { hasAccess } from '../../worker/access.ts';

const issuer = 'https://example.cloudflareaccess.com';
const checkpointAudience = 'checkpoint-application';
const parentAudience = 'parent-application';
const previewAudience = 'preview-application';
const service = 'release-credential.access';
const activeVersion = '12345678-abcd-4321-abcd-123456789abc';
const activeSha = 'a'.repeat(40);
const incomingSha = 'b'.repeat(40);
const objectId = 'c'.repeat(64);
const path = 'https://example.workers.dev/api/maintenance/checkpoint';
const release = {
  operation: 'release',
  activeVersion,
  activeSha,
  objectId,
  incomingSha,
  runId: '1',
  runAttempt: '2',
};
const snapshot = {
  bookmark: 'a-private-bookmark',
  objectId,
  schemaVersion: 2,
  capturedAt: '2026-12-08T00:15:54.000Z',
};

test('production checkpoint authentication and private durable acknowledgement', async (t) => {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'checkpoint-test-key', alg: 'RS256' };
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(String(url), `${issuer}/cdn-cgi/access/certs`);
    return Response.json({ keys: [jwk] });
  });

  async function request(payload, audience, body = release, expiry = '1h') {
    const jwt = await new SignJWT({ type: 'app', ...payload })
      .setProtectedHeader({ alg: 'RS256', kid: jwk.kid })
      .setIssuer(issuer)
      .setAudience(audience)
      .setExpirationTime(expiry)
      .sign(privateKey);
    return new Request(path, {
      method: 'POST',
      headers: { 'Cf-Access-Jwt-Assertion': jwt, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  const publisher = { sub: '', common_name: service };
  const parent = { sub: 'parent-user-id', email: 'parent@example.com' };
  const writes = [];
  const reads = new Map();
  const env = {
    ACCESS_ISSUER: issuer,
    ACCESS_AUDIENCE: parentAudience,
    CHECKPOINT_AUDIENCE: checkpointAudience,
    CHECKPOINT_CLIENT_ID: service,
    CHECKPOINT_PHASE: 'live',
    WORKER_VERSION: { id: activeVersion, tag: activeSha },
    CHECKPOINT_KV: {
      async put(key, body, options) {
        reads.set(key, JSON.parse(body));
        writes.push({ key, body: JSON.parse(body), options });
      },
      async get(key) {
        return reads.get(key) ?? null;
      },
    },
  };

  await t.test('a signed parent or preview assertion lacks checkpoint authority', async () => {
    for (const [identity, audience] of [
      [parent, parentAudience],
      [parent, checkpointAudience],
      [publisher, previewAudience],
      [{ sub: '', common_name: 'wrong.access' }, checkpointAudience],
    ]) {
      const response = await handleCheckpoint(await request(identity, audience), env, () => {
        assert.fail('A denied assertion reached the Durable Object');
      });
      assert.equal(response.status, 401);
    }
    assert.equal(
      await hasAccess(await request(publisher, parentAudience), issuer, parentAudience),
      false
    );
    assert.equal(
      await hasAccess(await request(parent, parentAudience), issuer, parentAudience),
      true
    );
  });

  await t.test(
    'preview has no checkpoint bindings and expired credentials are denied',
    async () => {
      const auth = await request(publisher, checkpointAudience);
      const unopened = () => assert.fail('An unavailable checkpoint reached the Durable Object');
      assert.equal((await handleCheckpoint(auth, { ACCESS_ISSUER: issuer }, unopened)).status, 404);
      assert.equal(
        (
          await handleCheckpoint(
            await request(publisher, checkpointAudience, release, '1 second ago'),
            env,
            unopened
          )
        ).status,
        401
      );
    }
  );

  await t.test('the active version must match before a bookmark can be captured', async () => {
    const response = await handleCheckpoint(
      await request(publisher, checkpointAudience, { ...release, activeSha: incomingSha }),
      env,
      () => assert.fail('The request referred to a different version')
    );
    assert.equal(response.status, 409);
  });

  await t.test('live capture stores the recovery record privately for 30 days', async () => {
    const response = await handleCheckpoint(
      await request(publisher, checkpointAudience),
      env,
      async (id, requireEmpty) => {
        assert.equal(id, objectId);
        assert.equal(requireEmpty, false);
        return snapshot;
      }
    );
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('X-Practice-Checkpoint'), 'saved');
    assert.equal(await response.text(), '');
    assert.equal(writes.length, 1);
    assert.match(writes[0].key, /^checkpoint:release:1:2:/);
    assert.deepEqual(writes[0].body, { ...release, ...snapshot });
    assert.deepEqual(writes[0].options, { expirationTtl: 2592000 });
  });

  await t.test('bookmark and KV errors leave an unconfirmed response', async () => {
    const withoutKV = {
      ...env,
      CHECKPOINT_KV: {
        put: async () => {
          throw new Error('private KV failure');
        },
      },
    };
    for (const [bindings, capture] of [
      [
        env,
        async () => {
          throw new Error('private bookmark failure');
        },
      ],
      [withoutKV, async () => snapshot],
    ]) {
      const response = await handleCheckpoint(
        await request(publisher, checkpointAudience),
        bindings,
        capture
      );
      assert.equal(response.status, 503);
      assert.equal(response.headers.get('X-Practice-Checkpoint'), null);
      assert.equal(await response.text(), '');
    }
  });

  await t.test('a paused initial build requires a separate verified-empty baseline', async () => {
    const bootstrap = { ...env, CHECKPOINT_PHASE: 'bootstrap' };
    const baseline = { operation: 'bootstrap-empty', activeVersion, activeSha, objectId };
    const capture = async (id, requireEmpty) => {
      assert.equal(id, objectId);
      assert.equal(requireEmpty, true);
      return snapshot;
    };
    const requestBaseline = () => request(publisher, checkpointAudience, baseline);
    const requestRelease = () => request(publisher, checkpointAudience, release);
    assert.equal((await handleCheckpoint(await requestBaseline(), env, capture)).status, 409);
    assert.equal(
      (
        await handleCheckpoint(await requestRelease(), bootstrap, () =>
          assert.fail('Release bypassed the baseline')
        )
      ).status,
      409
    );
    assert.equal(
      (await handleCheckpoint(await requestBaseline(), bootstrap, async () => undefined)).status,
      409
    );
    assert.equal((await handleCheckpoint(await requestBaseline(), bootstrap, capture)).status, 204);
    assert.equal(reads.get(`checkpoint:baseline:${activeVersion}`).bookmark, snapshot.bookmark);
    assert.equal((await handleCheckpoint(await requestRelease(), bootstrap, capture)).status, 204);
  });
});
