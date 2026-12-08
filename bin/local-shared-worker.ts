import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { readBuildOutput } from '@cloudflare/build-output-utils';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { Miniflare, Response } from 'miniflare';

const keyId = 'local-signing-key';

const recoveryAudience = 'local-recovery-app';
const recoveryClientId = 'local-recovery-client.access';

export async function startSharedWorker(
  options: {
    storagePath?: string;
    recovery?: { phase: 'restore' | 'verify'; id: string; tag: string };
  } = {}
) {
  const { workers } = await readBuildOutput(process.cwd());
  const { config, bundleDir, assetsDir } = workers.default;
  const { manifest, ...worker } = config;
  const issuer = worker.env?.ACCESS_ISSUER;
  const audience = worker.env?.ACCESS_AUDIENCE;
  const sharedPractice = worker.exports?.SharedPractice;
  if (
    !manifest ||
    !bundleDir ||
    !assetsDir ||
    issuer?.type !== 'text' ||
    audience?.type !== 'text' ||
    sharedPractice?.type !== 'durable-object' ||
    !('storage' in sharedPractice) ||
    sharedPractice.storage !== 'sqlite' ||
    sharedPractice.container
  ) {
    throw new Error('Build the shared preview with npm run build:shared-preview first.');
  }
  const certsUrl = new URL('/cdn-cgi/access/certs', issuer.value).href;
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: keyId, alg: 'RS256', use: 'sig' };

  const recovery = options.recovery;
  const recoveryBindings = recovery
    ? {
        RECOVERY_AUDIENCE: { type: 'text' as const, value: recoveryAudience },
        RECOVERY_CLIENT_ID: { type: 'text' as const, value: recoveryClientId },
        RECOVERY_PHASE: { type: 'text' as const, value: recovery.phase },
        WORKER_VERSION: { type: 'json' as const, value: { id: recovery.id, tag: recovery.tag } },
        CHECKPOINT_KV: { type: 'kv' as const },
      }
    : undefined;

  const miniflare = new Miniflare({
    host: '127.0.0.1',
    port: 0,
    resourcePersistencePath: options.storagePath,
    telemetry: { enabled: false },
    workers: [
      {
        config: {
          ...worker,
          env: { ACCESS_ISSUER: issuer, ACCESS_AUDIENCE: audience, ...recoveryBindings },
          exports: { SharedPractice: { ...sharedPractice, container: undefined } },
          manifest: {
            mainModule: manifest.mainModule,
            modulesRoot: bundleDir,
            modules: Object.fromEntries(
              await Promise.all(
                Object.entries(manifest.modules).map(async ([path, { type }]) => {
                  const file = await readFile(resolve(bundleDir, path));
                  const contents =
                    type === 'wasm' || type === 'data' ? new Uint8Array(file) : file.toString();
                  return [path, { type, contents }];
                })
              )
            ),
          },
          assets: {
            ...worker.assets,
            directory: assetsDir,
            hasUserWorker: true,
          },
        },
        dev: {
          outboundService: {
            type: 'fetcher',
            handler(request) {
              return request.url === certsUrl
                ? Response.json({ keys: [jwk] })
                : new Response(null, { status: 404 });
            },
          },
        },
      },
    ],
  });

  try {
    return {
      url: (await miniflare.ready).origin,
      audience: audience.value,
      dispatchFetch: miniflare.dispatchFetch,
      async signIn(parent: string, targetAudience = audience.value, expiry = '10m') {
        return {
          'Cf-Access-Jwt-Assertion': await new SignJWT({
            type: 'app',
            email: `${parent}@local.invalid`,
          })
            .setProtectedHeader({ alg: 'RS256', kid: keyId })
            .setSubject(parent)
            .setIssuer(issuer.value)
            .setAudience(targetAudience)
            .setExpirationTime(expiry)
            .sign(privateKey),
        };
      },
      async recoveryHeaders() {
        return {
          'Cf-Access-Jwt-Assertion': await new SignJWT({
            type: 'app',
            common_name: recoveryClientId,
          })
            .setProtectedHeader({ alg: 'RS256', kid: keyId })
            .setSubject('')
            .setIssuer(issuer.value)
            .setAudience(recoveryAudience)
            .setExpirationTime('10m')
            .sign(privateKey),
          'Content-Type': 'application/json',
        };
      },
      async seedRecoveryRecord(key: string, record: unknown) {
        const { CHECKPOINT_KV: namespace } = await miniflare.getBindings<{
          CHECKPOINT_KV: { put(key: string, value: string): Promise<void> };
        }>();
        await namespace.put(key, JSON.stringify(record));
      },
      close: () => miniflare.dispose(),
    };
  } catch (error) {
    await miniflare.dispose();
    throw error;
  }
}
