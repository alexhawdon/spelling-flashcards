import { createRemoteJWKSet, jwtVerify } from 'jose';

export interface AccessBindings {
  MONITOR_ID_HASH?: string;
  ACCESS_ISSUER: string;
  ACCESS_AUDIENCE: string;
}

let keySet: { issuer: string; keys: ReturnType<typeof createRemoteJWKSet> } | undefined;

async function accessClaims(request: Request, issuer: string, audience: string) {
  const assertion = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!assertion || !issuer || !audience) return;

  try {
    if (keySet?.issuer !== issuer) {
      keySet = {
        issuer,
        keys: createRemoteJWKSet(new URL('/cdn-cgi/access/certs', issuer)),
      };
    }
    const { payload } = await jwtVerify(assertion, keySet.keys, {
      algorithms: ['RS256'],
      issuer,
      audience,
      requiredClaims: ['exp', 'type'],
    });
    if (payload.type === 'app') return payload;
  } catch {
    return;
  }
}

export async function identity(request: Request, env: AccessBindings) {
  const claims = await accessClaims(request, env.ACCESS_ISSUER, env.ACCESS_AUDIENCE);
  if (!claims) return;
  if (claims.common_name !== undefined) {
    if (!env.MONITOR_ID_HASH || typeof claims.common_name !== 'string' || !claims.common_name)
      return;
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(claims.common_name)
    );
    const hash = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, '0')
    ).join('');
    if (hash === env.MONITOR_ID_HASH) return 'monitor';
    return;
  }
  if (
    typeof claims.sub === 'string' &&
    claims.sub &&
    typeof claims.email === 'string' &&
    claims.email
  )
    return 'parent';
}
