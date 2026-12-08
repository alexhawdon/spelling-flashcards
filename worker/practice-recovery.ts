import type { RecoveryBindings } from './recovery.ts';
import type { RecoveryInspection, RecoveryRequest, RecoveryResult } from './recovery-contract.ts';
import { bookmarkRetentionSeconds, type PracticeBookmark } from './practice-bookmark.ts';
import {
  currentPracticeSchema,
  isPracticeSchemaVersion,
  practiceSchema,
} from './practice-schema.ts';

interface RecoveryRecord extends PracticeBookmark {
  activeVersion: string;
  activeSha: string;
  runId: string;
  instanceId: string;
  sourceKey: string;
  targetSchemaVersion: number | null;
}

const generationKey = 'writeGeneration';
const runKey = 'finalizedRecoveryRun';
const recordKey = (runId: string, kind: 'original' | 'return') => `recovery:${runId}:${kind}`;

async function readReturnRecord(kv: KVNamespace, runId: string, objectId: string) {
  const record = await kv.get<RecoveryRecord>(recordKey(runId, 'return'), 'json');
  if (
    record?.runId === runId &&
    record.objectId === objectId &&
    typeof record.bookmark === 'string' &&
    record.bookmark
  ) {
    return record;
  }
}

function inspectWord(sql: SqlStorage, spelling: string, before: number | null): RecoveryInspection {
  const stored = sql
    .exec<{ promptSentence: string; addedAt: string; removed: number; card: string | null }>(
      'SELECT promptSentence, addedAt, removed, card FROM words WHERE spelling = ?',
      spelling
    )
    .toArray()[0];

  // Schema 3 has no spelling index. Seek through a fixed window of row IDs
  // and return only matches, including older Attempts of a removed spelling.
  const attempts = sql
    .exec<{
      rowid: number;
      id: string;
      sessionId: string;
      spelling: string;
      correct: number;
      markedAt: string;
      review: number;
    }>(
      `SELECT rowid, id, sessionId, spelling, correct, markedAt, review FROM attempts
       ${before === null ? '' : 'WHERE rowid < ?'} ORDER BY rowid DESC LIMIT 65`,
      ...(before === null ? [] : [before])
    )
    .toArray();
  const hasOlder = attempts.length === 65;
  if (hasOlder) attempts.pop();
  return {
    status: 'inspected',
    spelling,
    word: stored
      ? {
          promptSentence: stored.promptSentence,
          addedAt: stored.addedAt,
          removed: Boolean(stored.removed),
          reviewCard: stored.card === null ? null : JSON.parse(stored.card),
        }
      : null,
    attempts: attempts
      .filter((attempt) => attempt.spelling === spelling)
      .map(({ id, sessionId, markedAt, correct, review }) => ({
        id,
        sessionId,
        spelling,
        markedAt,
        correct: Boolean(correct),
        review: Boolean(review),
      })),
    nextBefore: hasOlder ? (attempts.at(-1)?.rowid ?? null) : null,
  };
}

export function writeGeneration(storage: DurableObjectStorage) {
  return storage.kv.get<string>(generationKey);
}

export class PracticeRecovery {
  private readonly instanceId = crypto.randomUUID();
  private busy = false;
  private attempted = false;
  private scheduledRunId?: string;

  private readonly ctx: DurableObjectState;
  private readonly env: RecoveryBindings;

  constructor(ctx: DurableObjectState, env: RecoveryBindings) {
    this.ctx = ctx;
    this.env = env;
  }

  async run(command: RecoveryRequest): Promise<RecoveryResult> {
    const { CHECKPOINT_KV: kv, WORKER_VERSION: version, RECOVERY_PHASE: phase } = this.env;
    const objectId = this.ctx.id.toString();
    if (
      (phase !== 'restore' && phase !== 'verify') ||
      !kv ||
      !version ||
      objectId !== command.objectId ||
      version.id !== command.activeVersion ||
      version.tag !== command.activeSha
    )
      return { status: 'conflict' };

    const { storage } = this.ctx;
    const schemaVersion = practiceSchema(storage);
    if (command.operation === 'status') {
      return {
        status: 'ready',
        phase,
        objectId,
        schemaVersion,
        instanceId: this.instanceId,
        versionId: version.id,
        writesPaused: true,
        canSchedule: phase === 'restore' && !this.busy && !this.attempted,
        finalizedRunId: storage.kv.get<string>(runKey) ?? null,
      };
    }

    if (command.operation === 'inspect') {
      if (phase !== 'verify' || schemaVersion !== currentPracticeSchema) {
        return { status: 'conflict' };
      }
      return inspectWord(storage.sql, command.spelling, command.before);
    }

    if (phase !== 'restore' || command.instanceId !== this.instanceId || this.busy) {
      return { status: 'conflict' };
    }
    if (command.operation === 'restart') {
      if (command.runId !== this.scheduledRunId) {
        this.busy = true;
        try {
          const saved = await readReturnRecord(kv, command.runId, objectId);
          const current = saved && (await storage.getCurrentBookmark());
          if (!saved || !current || current >= saved.bookmark) return { status: 'conflict' };
        } catch {
          return { status: 'unavailable' };
        } finally {
          this.busy = false;
        }
      }
      this.ctx.abort('Restarting paused shared practice for recovery.');
    }
    if (this.attempted) return { status: 'conflict' };

    this.busy = true;
    try {
      if (command.operation === 'schedule') {
        const originalKey = recordKey(command.runId, 'original');
        const returnKey = recordKey(command.runId, 'return');
        if (await kv.get(originalKey)) return { status: 'conflict' };
        const selected = await kv.get<PracticeBookmark>(command.sourceKey, 'json');
        const age = Date.now() - Date.parse(selected?.capturedAt ?? '');
        if (
          !selected ||
          typeof selected.bookmark !== 'string' ||
          !selected.bookmark ||
          selected.objectId !== objectId ||
          (selected.schemaVersion !== null && !isPracticeSchemaVersion(selected.schemaVersion)) ||
          !Number.isFinite(age) ||
          age < 0 ||
          age >= bookmarkRetentionSeconds * 1000
        )
          return { status: 'conflict' };

        const original = await storage.getCurrentBookmark();
        if (!original) return { status: 'unavailable' };
        const record: RecoveryRecord = {
          bookmark: original,
          capturedAt: new Date().toISOString(),
          objectId,
          schemaVersion,
          activeVersion: command.activeVersion,
          activeSha: command.activeSha,
          runId: command.runId,
          instanceId: this.instanceId,
          sourceKey: command.sourceKey,
          targetSchemaVersion: selected.schemaVersion,
        };
        await kv.put(originalKey, JSON.stringify(record), {
          expirationTtl: bookmarkRetentionSeconds,
        });

        // The next runtime instance may apply PITR as soon as scheduling succeeds.
        this.attempted = true;
        const undo = await storage.onNextSessionRestoreBookmark(selected.bookmark);
        if (!undo) return { status: 'unavailable' };
        await kv.put(returnKey, JSON.stringify({ ...record, bookmark: undo }), {
          expirationTtl: bookmarkRetentionSeconds,
        });
        this.scheduledRunId = command.runId;
        return { status: 'scheduled' };
      }

      const saved = await readReturnRecord(kv, command.runId, objectId);
      if (
        !saved ||
        saved.instanceId === this.instanceId ||
        saved.targetSchemaVersion !== schemaVersion
      )
        return { status: 'conflict' };
      // A Worker instance can change while the storage rewind is still pending.
      const current = await storage.getCurrentBookmark();
      if (!current || current < saved.bookmark) return { status: 'conflict' };

      storage.transactionSync(() => {
        if (storage.kv.get(runKey) === command.runId && writeGeneration(storage)) return;
        storage.kv.put(generationKey, crypto.randomUUID());
        storage.kv.put(runKey, command.runId);
      });
      return { status: 'finalized' };
    } catch {
      return { status: 'unavailable' };
    } finally {
      this.busy = false;
    }
  }
}
