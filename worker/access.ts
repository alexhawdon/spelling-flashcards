import { createRemoteJWKSet, jwtVerify } from 'jose';

let keySet: { issuer: string; keys: ReturnType<typeof createRemoteJWKSet> } | undefined;

export async function hasAccess(request: Request, issuer: string, audience: string) {
  const assertion = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!assertion || !issuer || !audience) return false;

  try {
    if (keySet?.issuer !== issuer) {
      keySet = {
        issuer,
        keys: createRemoteJWKSet(new URL('/cdn-cgi/access/certs', issuer)),
      };
    }
    await jwtVerify(assertion, keySet.keys, {
      algorithms: ['RS256'],
      issuer,
      audience,
      requiredClaims: ['exp', 'sub'],
    });
    return true;
  } catch {
    return false;
  }
}
