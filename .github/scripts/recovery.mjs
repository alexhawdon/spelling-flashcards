import { resolve } from 'node:path';
import { productionWorkerName, rehearsalWorkerName } from '../../hosting-targets.ts';
import { gitSha, objectIdPattern, versionIdPattern } from '../../worker/checkpoint-contract.ts';
import { isPracticeSchemaVersion } from '../../worker/practice-schema.ts';
import { parseRecoveryRequest, recoveryPath } from '../../worker/recovery-contract.ts';
import { activeWorkerVersion } from './production.mjs';
import { command, publisherEnvironment } from './release-command.mjs';

export async function recoverPractice(
  [environment, operation, ...args],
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
  const arity = {
    status: 0,
    inspect: args.length === 2 ? 2 : 1,
    schedule: 3,
    restart: 2,
    finalize: 2,
  };
  if (args.length !== arity[operation]) {
    throw new Error(
      'Expected status, inspect <spelling> [cursor], schedule <run> <instance> <source key>, restart <run> <instance> or finalize <run> <instance>.'
    );
  }

  const { activeVersion, activeSha } = await activeWorkerVersion(
    { worker },
    run,
    publisherEnvironment(env)
  );
  if (activeSha !== expectedSha) throw new Error('The active Git SHA differs from RECOVERY_SHA.');

  const [first, second, sourceKey] = args;
  const details = parseRecoveryRequest({
    activeVersion,
    activeSha,
    objectId,
    operation,
    ...(operation === 'inspect'
      ? { spelling: first, before: second === undefined ? null : Number(second) }
      : { runId: first, instanceId: second, sourceKey }),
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
      (value.schemaVersion === null || isPracticeSchemaVersion(value.schemaVersion))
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
  if (operation === 'inspect' && response?.status === 200) {
    const value = await response.json().catch(() => undefined);
    if (
      value?.status === 'inspected' &&
      value.spelling === first &&
      Array.isArray(value.attempts)
    ) {
      const { spelling, word, attempts, nextBefore } = value;
      return { spelling, word, attempts, nextBefore };
    }
    throw new Error('Could not inspect the spelling in the paused practice object.');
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
