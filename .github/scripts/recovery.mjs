import { resolve } from 'node:path';
import { productionWorkerName, rehearsalWorkerName } from '../../hosting-targets.ts';
import { gitSha, objectIdPattern, versionIdPattern } from '../../worker/checkpoint-contract.ts';
import { parseRecoveryRequest, recoveryPath } from '../../worker/recovery-contract.ts';
import { activeWorkerVersion, command } from './production.mjs';

export async function recoverPractice(
  [environment, operation, runId, instanceId, sourceKey, extra],
  env,
  { run = command, request = fetch } = {}
) {
  const worker = { production: productionWorkerName, rehearsal: rehearsalWorkerName }[environment];
  const {
    WORKER_ORIGIN: origin,
    PRACTICE_OBJECT_ID: objectId,
    RECOVERY_SHA: expectedSha,
    RECOVERY_CLIENT_SECRET: secret,
    RECOVERY_CLIENT_ID: clientId,
    CLOUDFLARE_API_TOKEN: token,
    CLOUDFLARE_ACCOUNT_ID: account,
  } = env;
  if (
    !['production', 'rehearsal'].includes(environment) ||
    !origin?.startsWith(`https://${worker}.`) ||
    !/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/.test(origin) ||
    !objectIdPattern.test(objectId ?? '') ||
    !gitSha.test(expectedSha ?? '') ||
    !/^[0-9a-f]{32}\.access$/.test(clientId ?? '') ||
    !/^[0-9a-f]{32}$/.test(account ?? '') ||
    !token ||
    !secret
  ) {
    throw new Error(
      'Expected the scoped Worker, recovery credential, origin, object ID and Git SHA.'
    );
  }
  if (
    extra ||
    (operation === 'status' && runId !== undefined) ||
    (operation !== 'status' && operation !== 'schedule' && sourceKey !== undefined)
  )
    throw new Error(
      'Expected status, schedule <run> <instance> <source key>, restart <run> <instance> or finalize <run> <instance>.'
    );

  const { activeVersion, activeSha } = await activeWorkerVersion({ worker }, run, {
    PATH: env.PATH,
    CLOUDFLARE_ACCOUNT_ID: account,
    CLOUDFLARE_API_TOKEN: token,
    CF_SEND_TELEMETRY: 'false',
  });
  if (activeSha !== expectedSha) throw new Error('The active Git SHA differs from RECOVERY_SHA.');

  const details = parseRecoveryRequest({
    activeVersion,
    activeSha,
    objectId,
    operation,
    runId,
    instanceId,
    sourceKey,
  });
  if (!details) throw new Error('Invalid recovery operation or arguments.');

  const response = await request(new URL(recoveryPath, origin), {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(30000),
    headers: {
      'Content-Type': 'application/json',
      'Cf-Access-Client-Id': clientId,
      'Cf-Access-Client-Secret': secret,
    },
    body: JSON.stringify(details),
  }).catch(() => undefined);
  const status = response ? `HTTP ${response.status}` : 'request failed';
  if (operation === 'status' && response?.status === 200) {
    const value = await response.json().catch(() => undefined);
    if (
      value?.status === 'ready' &&
      (value.phase === 'restore' || value.phase === 'verify') &&
      value.writesPaused === true &&
      typeof value.canSchedule === 'boolean' &&
      value.objectId === objectId &&
      value.versionId === activeVersion &&
      versionIdPattern.test(value.instanceId ?? '') &&
      (value.finalizedRunId === null || versionIdPattern.test(value.finalizedRunId ?? '')) &&
      (value.schemaVersion === null ||
        (Number.isInteger(value.schemaVersion) && value.schemaVersion > 0))
    ) {
      const { phase, schemaVersion, instanceId, versionId, canSchedule, finalizedRunId } = value;
      return {
        phase,
        objectId,
        versionId,
        activeSha,
        schemaVersion,
        instanceId,
        writesPaused: true,
        canSchedule,
        finalizedRunId,
      };
    }
    throw new Error('Could not verify a paused practice object.');
  }
  if (operation === 'restart' && response?.status === 503) {
    return 'The restart request returned HTTP 503. Confirm a new paused instance before finalizing.';
  }

  const result = operation === 'schedule' ? 'scheduled' : 'finalized';
  if (
    (operation === 'schedule' || operation === 'finalize') &&
    response?.status === 204 &&
    response.headers.get('X-Practice-Recovery') === result
  ) {
    return result;
  }
  await response?.body?.cancel().catch(() => {});
  throw new Error(
    `Could not confirm recovery ${operation} (${status}). Check the paused object before continuing.`
  );
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  try {
    const result = await recoverPractice(process.argv.slice(2), process.env);
    console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
