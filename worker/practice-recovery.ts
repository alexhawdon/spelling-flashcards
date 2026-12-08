import type { RecoveryBindings } from './recovery.ts';
import type { RecoveryRequest, RecoveryResult } from './recovery-contract.ts';

interface BookmarkRecord {
  bookmark: string;
  capturedAt: string;
  objectId: string;
  schemaVersion: number | null;
}

interface RecoveryRecord extends BookmarkRecord {
  activeVersion: string;
  activeSha: string;
  runId: string;
  instanceId: string;
  sourceKey: string;
  targetSchemaVersion: number | null;
}

const retention = 2_592_000;
const generationKey = 'writeGeneration';
const runKey = 'finalizedRecoveryRun';
const recordKey = (runId: string, kind: 'original' | 'return') => `recovery:${runId}:${kind}`;

export function practiceSchema(storage: DurableObjectStorage) {
  const value = storage.kv.get<number>('schemaVersion');
  return value && Number.isInteger(value) && value > 0 ? value : null;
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

    if (phase !== 'restore' || command.instanceId !== this.instanceId || this.busy) {
      return { status: 'conflict' };
    }
    if (command.operation === 'restart') {
      if (command.runId !== this.scheduledRunId) return { status: 'conflict' };
      this.ctx.abort('Restarting paused shared practice for recovery.');
    }
    if (this.attempted) return { status: 'conflict' };

    this.busy = true;
    try {
      if (command.operation === 'schedule') {
        const originalKey = recordKey(command.runId, 'original');
        const returnKey = recordKey(command.runId, 'return');
        if (await kv.get(originalKey)) return { status: 'conflict' };
        const selected = await kv.get<BookmarkRecord>(command.sourceKey, 'json');
        const age = Date.now() - Date.parse(selected?.capturedAt ?? '');
        if (
          !selected ||
          typeof selected.bookmark !== 'string' ||
          !selected.bookmark ||
          selected.objectId !== objectId ||
          (selected.schemaVersion !== null &&
            (!Number.isInteger(selected.schemaVersion) || selected.schemaVersion < 1)) ||
          !Number.isFinite(age) ||
          age < 0 ||
          age >= retention * 1000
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
        await kv.put(originalKey, JSON.stringify(record), { expirationTtl: retention });

        // The next runtime instance may apply PITR as soon as scheduling succeeds.
        this.attempted = true;
        const undo = await storage.onNextSessionRestoreBookmark(selected.bookmark);
        if (!undo) return { status: 'unavailable' };
        await kv.put(returnKey, JSON.stringify({ ...record, bookmark: undo }), {
          expirationTtl: retention,
        });
        this.scheduledRunId = command.runId;
        return { status: 'scheduled' };
      }

      const saved = await kv.get<RecoveryRecord>(recordKey(command.runId, 'return'), 'json');
      if (
        !saved?.bookmark ||
        saved.runId !== command.runId ||
        saved.objectId !== objectId ||
        saved.activeVersion !== command.activeVersion ||
        saved.activeSha !== command.activeSha ||
        saved.instanceId === this.instanceId ||
        saved.targetSchemaVersion !== schemaVersion
      )
        return { status: 'conflict' };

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
