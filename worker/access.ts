import { createRemoteJWKSet, jwtVerify } from 'jose';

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

export async function hasAccess(request: Request, issuer: string, audience: string) {
  const claims = await accessClaims(request, issuer, audience);
  return (
    typeof claims?.sub === 'string' &&
    claims.sub.length > 0 &&
    typeof claims.email === 'string' &&
    claims.email.length > 0 &&
    claims.common_name === undefined
  );
}

export async function hasServiceAccess(
  request: Request,
  issuer: string,
  audience: string,
  clientId: string
) {
  const claims = await accessClaims(request, issuer, audience);
  return claims?.common_name === clientId && claims.sub === '' && claims.email === undefined;
}
