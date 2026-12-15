import { readFile } from 'node:fs/promises';
import { productionWorkerName, databaseIdPattern } from '../../hosting-targets.ts';

class CloudflareResponseError extends Error {
  constructor(status) {
    super(`Cloudflare release operation failed (HTTP ${status}).`);
    this.status = status;
  }
}

async function cloudflare(
  account,
  token,
  request,
  path,
  body,
  method = body === undefined ? 'GET' : 'POST'
) {
  if (!/^[0-9a-f]{32}$/.test(account ?? '') || !token) {
    throw new Error('Expected a Cloudflare account ID and release credential.');
  }
  const response = await request(
    `https://api.cloudflare.com/client/v4/accounts/${account}${path}`,
    {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
      body: body === undefined ? undefined : JSON.stringify(body),
    }
  );
  const data = await response.json().catch(() => undefined);
  if (!response.ok || data?.success !== true) throw new CloudflareResponseError(response.status);
  return data.result;
}

export function d1(env, request = fetch) {
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_D1_API_TOKEN: token } = env;
  const call = (path, body, method) =>
    cloudflare(account, token, request, '/d1/database' + path, body, method);
  const database = (id) => {
    if (!databaseIdPattern.test(id ?? '')) throw new Error('Invalid D1 database ID.');
    return '/' + id;
  };
  return {
    async initialize(id) {
      const sql = await readFile(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
      const results = await call(database(id) + '/query', { sql });
      if (!results?.length || results.some((row) => !row.success))
        throw new Error('Could not initialize D1.');
    },
    async bookmark(id) {
      const { bookmark } = await call(database(id) + '/time_travel/bookmark');
      return { databaseId: id, bookmark, capturedAt: new Date().toISOString() };
    },
    async rewind(id, bookmark) {
      const result = await call(
        database(id) + '/time_travel/restore?bookmark=' + encodeURIComponent(bookmark),
        undefined,
        'POST'
      );
      if (!result?.bookmark || !result.previous_bookmark)
        throw new Error('Could not confirm the D1 rewind.');
      return result.previous_bookmark;
    },
    async preview(number, operation) {
      if (!/^[1-9][0-9]*$/.test(number)) throw new Error('Invalid preview number.');
      const name = 'spelling-flashcards-pr-' + number;
      const rows = await call('?name=' + name);
      const existing = rows.find((row) => row.name === name);
      if (operation === 'delete') {
        if (existing) await call(database(existing.uuid), undefined, 'DELETE');
        return;
      }
      const db = existing ?? (await call('', { name, primary_location_hint: 'weur' }));
      if (db.name !== name || !databaseIdPattern.test(db.uuid))
        throw new Error('Unexpected Preview database.');
      return db.uuid;
    },
  };
}

export async function activateReleaseVersion(env, versionId, request = fetch) {
  return cloudflare(
    env.CLOUDFLARE_ACCOUNT_ID,
    env.CLOUDFLARE_API_TOKEN,
    request,
    `/workers/scripts/${productionWorkerName}/deployments`,
    {
      strategy: 'percentage',
      versions: [{ version_id: versionId, percentage: 100 }],
      code_update_strategy: { mode: 'immediate' },
    }
  );
}
