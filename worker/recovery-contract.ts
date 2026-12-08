import { gitSha, objectIdPattern, versionIdPattern } from './checkpoint-contract.ts';

export const recoveryPath = '/api/maintenance/recovery';
export type RecoveryPhase = 'restore' | 'verify';

const checkpointKey =
  /^checkpoint:(?:baseline:[0-9a-f-]{36}|release:[1-9][0-9]{0,19}:[1-9][0-9]{0,19}:[0-9a-f]{40}:[0-9a-f-]{36})$/;
const recoveryKey = /^recovery:[0-9a-f-]{36}:(?:original|return)$/;

export function isRecoverySource(value: unknown): value is string {
  return typeof value === 'string' && (checkpointKey.test(value) || recoveryKey.test(value));
}

interface RecoveryTarget {
  activeVersion: string;
  activeSha: string;
  objectId: string;
}

interface RecoveryRun {
  runId: string;
  instanceId: string;
}

export type RecoveryRequest = RecoveryTarget &
  (
    | { operation: 'status' }
    | (RecoveryRun & { operation: 'schedule'; sourceKey: string })
    | (RecoveryRun & { operation: 'restart' | 'finalize' })
  );

export type RecoveryResult =
  | {
      status: 'ready';
      phase: RecoveryPhase;
      objectId: string;
      schemaVersion: number | null;
      instanceId: string;
      versionId: string;
      writesPaused: true;
      canSchedule: boolean;
      finalizedRunId: string | null;
    }
  | { status: 'scheduled' | 'finalized' | 'conflict' | 'unavailable' };

export function parseRecoveryRequest(value: unknown): RecoveryRequest | undefined {
  if (!value || typeof value !== 'object') return;
  const { activeVersion, activeSha, objectId, operation, runId, instanceId, sourceKey } =
    value as Record<string, unknown>;
  if (
    typeof activeVersion !== 'string' ||
    !versionIdPattern.test(activeVersion) ||
    typeof activeSha !== 'string' ||
    !gitSha.test(activeSha) ||
    typeof objectId !== 'string' ||
    !objectIdPattern.test(objectId)
  )
    return;

  const target = { activeVersion, activeSha, objectId };
  if (operation === 'status') return { ...target, operation };

  if (
    typeof runId !== 'string' ||
    !versionIdPattern.test(runId) ||
    typeof instanceId !== 'string' ||
    !versionIdPattern.test(instanceId)
  )
    return;

  const run = { ...target, runId, instanceId };
  if (operation === 'schedule' && isRecoverySource(sourceKey))
    return { ...run, operation, sourceKey };
  if (operation === 'restart' || operation === 'finalize') return { ...run, operation };
}
