import { setTimeout as sleep } from 'node:timers/promises';
import { productionWorkerName, releaseWorkflowName } from '../../hosting-targets.ts';

class CloudflareResponseError extends Error {
  constructor(status) {
    super(`Cloudflare release operation failed (HTTP ${status}).`);
    this.status = status;
  }
}

async function cloudflare(account, token, request, path, body) {
  if (!/^[0-9a-f]{32}$/.test(account ?? '') || !token) {
    throw new Error('Expected a Cloudflare account ID and release credential.');
  }
  const response = await request(
    `https://api.cloudflare.com/client/v4/accounts/${account}${path}`,
    {
      method: body === undefined ? 'GET' : 'POST',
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

export async function releaseData(env, instanceId, params, { request = fetch, wait = sleep } = {}) {
  const root = `/workflows/${releaseWorkflowName}/instances`;
  const call = (path, body) =>
    cloudflare(env.CLOUDFLARE_ACCOUNT_ID, env.CLOUDFLARE_WORKFLOW_API_TOKEN, request, path, body);
  const inspect = () => call(`${root}/${encodeURIComponent(instanceId)}?simple=true`);
  const existing = await inspect().catch((error) => {
    if (error.status === 404) return undefined;
    throw error;
  });
  if (!existing) {
    try {
      await call(root, { instance_id: instanceId, params });
    } catch (error) {
      // A lost create response may still have started a rewind. Reuse the
      // same instance rather than creating a second one.
      await inspect().catch(() => {
        throw error;
      });
    }
  }
  for (let attempt = 0; attempt < 100; attempt++) {
    const status = await inspect();
    for (const [key, value] of Object.entries(params)) {
      if (status.params?.[key] !== value) {
        throw new Error('The Cloudflare Workflow instance belongs to a different request.');
      }
    }
    if (status.status === 'complete') {
      return JSON.parse(status.output);
    }
    if (['errored', 'terminated', 'paused'].includes(status.status)) {
      throw new Error(
        `Cloudflare Workflow ${instanceId} is ${status.status}. Inspect it before retrying.`
      );
    }
    await wait(5_000);
  }
  throw new Error(`Cloudflare Workflow ${instanceId} is still pending. Check it before retrying.`);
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
