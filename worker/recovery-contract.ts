import type { SharedAttempt } from '../src/shared-practice-contract.ts';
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
    | { operation: 'inspect'; spelling: string; before: number | null }
    | (RecoveryRun & { operation: 'schedule'; sourceKey: string })
    | (RecoveryRun & { operation: 'restart' | 'finalize' })
  );

export interface RecoveryInspection {
  status: 'inspected';
  spelling: string;
  word: {
    promptSentence: string;
    addedAt: string;
    removed: boolean;
    reviewCard: Record<string, unknown> | null;
  } | null;
  attempts: (SharedAttempt & { sessionId: string; review: boolean })[];
  nextBefore: number | null;
}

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
  | RecoveryInspection
  | { status: 'scheduled' | 'finalized' | 'conflict' | 'unavailable' };

export function parseRecoveryRequest(value: unknown): RecoveryRequest | undefined {
  if (!value || typeof value !== 'object') return;
  const {
    activeVersion,
    activeSha,
    objectId,
    operation,
    runId,
    instanceId,
    sourceKey,
    spelling,
    before,
  } = value as Record<string, unknown>;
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
  if (operation === 'inspect') {
    if (
      typeof spelling === 'string' &&
      spelling.trim() === spelling &&
      spelling.length > 0 &&
      (before === null ||
        (typeof before === 'number' && Number.isSafeInteger(before) && before > 0))
    )
      return { ...target, operation, spelling, before };
    return;
  }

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
