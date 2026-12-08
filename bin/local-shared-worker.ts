import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { readBuildOutput } from '@cloudflare/build-output-utils';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { Miniflare, Response } from 'miniflare';

const keyId = 'local-signing-key';

export async function startSharedWorker(options: { storagePath?: string } = {}) {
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

  const miniflare = new Miniflare({
    host: '127.0.0.1',
    port: 0,
    resourcePersistencePath: options.storagePath,
    telemetry: { enabled: false },
    workers: [
      {
        config: {
          ...worker,
          env: { ACCESS_ISSUER: issuer, ACCESS_AUDIENCE: audience },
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
      close: () => miniflare.dispose(),
    };
  } catch (error) {
    await miniflare.dispose();
    throw error;
  }
}
