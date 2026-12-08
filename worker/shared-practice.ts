import { DurableObject } from 'cloudflare:workers';
import type { Card } from 'ts-fsrs';
import {
  activeWords,
  addWord,
  editWord,
  findWord,
  finishSession,
  markAttempt,
  nextScheduledReview,
  type Practice,
  removeWord,
  resumeSession,
  SpellingValidationError,
  startSession,
  undoAttempt,
} from '../src/practice';
import type {
  MarkAction,
  SharedAction,
  SharedActionResult,
  SharedAttempt,
  SharedPracticeView,
  SharedSessionSummary,
  UndoAction,
  WordAction,
} from '../src/shared-practice-contract';
import { capturePracticeCheckpoint } from './checkpoint';
import { PracticeRecovery, practiceSchema, writeGeneration } from './practice-recovery';
import type { RecoveryBindings } from './recovery';
import type { RecoveryRequest } from './recovery-contract';
import { sessionHistoryPage, type SessionHistoryCursor, weeklyReviewPage } from './progress';

type Session = NonNullable<Practice['session']>;
type StoredSession = Omit<Session, 'attempts' | 'startedFrom'> & { id: string };

interface CurrentPractice {
  practice: Practice;
  sessionId: string | null;
  attempts: SharedAttempt[];
  revision: string;
  generation: string | undefined;
}

function readCard(value: string | null): Card | null {
  if (!value) return null;
  const card = JSON.parse(value) as Card;
  return {
    ...card,
    due: new Date(card.due),
    last_review: card.last_review && new Date(card.last_review),
  };
}

export class SharedPractice extends DurableObject<RecoveryBindings> {
  private readonly recovery?: PracticeRecovery;

  constructor(ctx: DurableObjectState, env: RecoveryBindings) {
    super(ctx, env);
    if (env.RECOVERY_PHASE) {
      this.recovery = new PracticeRecovery(ctx, env);
      return;
    }
    const { kv, sql } = ctx.storage;
    ctx.storage.transactionSync(() => {
      const version = kv.get<number>('schemaVersion') ?? 0;
      if (version < 2) {
        sql.exec(`
          CREATE TABLE IF NOT EXISTS words (
            spelling TEXT PRIMARY KEY,
            promptSentence TEXT NOT NULL,
            addedAt TEXT NOT NULL
          ) STRICT;
          CREATE TABLE IF NOT EXISTS accepted_actions (
            id TEXT PRIMARY KEY,
            request TEXT NOT NULL
          ) STRICT;
          ALTER TABLE words ADD COLUMN card TEXT;
          ALTER TABLE words ADD COLUMN removed INTEGER NOT NULL DEFAULT 0;
          CREATE TABLE attempts (
            id TEXT PRIMARY KEY,
            sessionId TEXT NOT NULL,
            spelling TEXT NOT NULL,
            correct INTEGER NOT NULL,
            markedAt TEXT NOT NULL,
            review INTEGER NOT NULL
          ) STRICT;
          CREATE INDEX attempts_session ON attempts (sessionId);
        `);
      }
      if (version < 3) {
        sql.exec(`
          CREATE TABLE completed_sessions (
            sequence INTEGER PRIMARY KEY,
            id TEXT NOT NULL UNIQUE,
            startedAt TEXT NOT NULL,
            correct INTEGER NOT NULL,
            total INTEGER NOT NULL
          ) STRICT;
          CREATE INDEX completed_sessions_started ON completed_sessions (startedAt, id);
          CREATE INDEX review_attempts_marked ON attempts (markedAt, correct) WHERE review = 1;
        `);
        kv.put('schemaVersion', 3);
      }
    });
  }

  async recover(command: RecoveryRequest) {
    return (await this.recovery?.run(command)) ?? { status: 'conflict' as const };
  }

  async checkpoint(expectedObjectId: string, requireEmpty: boolean) {
    if (this.recovery) return;
    const { kv, sql } = this.ctx.storage;
    if (
      requireEmpty &&
      (this.env.CHECKPOINT_PHASE !== 'bootstrap' ||
        kv.get('revision') !== undefined ||
        kv.get('session') !== undefined ||
        sql
          .exec<{ present: number }>(`
          SELECT EXISTS(SELECT 1 FROM words)
            OR EXISTS(SELECT 1 FROM attempts)
            OR EXISTS(SELECT 1 FROM completed_sessions)
            OR EXISTS(SELECT 1 FROM accepted_actions) AS present
        `)
          .one().present !== 0)
    ) {
      return;
    }
    return capturePracticeCheckpoint(this.ctx, expectedObjectId);
  }

  private readCurrent(): CurrentPractice {
    const { kv, sql } = this.ctx.storage;
    const stored = kv.get<StoredSession>('session');
    const attempts = stored
      ? sql
          .exec<Omit<SharedAttempt, 'correct'> & { correct: number }>(
            'SELECT id, spelling, correct, markedAt FROM attempts WHERE sessionId = ? ORDER BY rowid',
            stored.id
          )
          .toArray()
          .map((attempt) => ({ ...attempt, correct: Boolean(attempt.correct) }))
      : [];
    const words = sql
      .exec<{
        spelling: string;
        promptSentence: string;
        addedAt: string;
        card: string | null;
        removed: number;
      }>('SELECT spelling, promptSentence, addedAt, card, removed FROM words ORDER BY rowid')
      .toArray()
      .map(({ spelling, promptSentence, addedAt, card, removed }) => ({
        spelling,
        promptSentence,
        addedAt: new Date(addedAt),
        card: readCard(card),
        removed: removed ? (true as const) : undefined,
      }));
    const generation = writeGeneration(this.ctx.storage);
    const revision = kv.get<string>('revision') ?? 'initial';
    return {
      generation,
      revision: generation ? `${generation}/${revision}` : revision,
      practice: {
        words,
        session: stored
          ? {
              startedAt: stored.startedAt,
              step: stored.step,
              undo: stored.undo,
              attempts: attempts.map(({ spelling, correct, markedAt }) => ({
                spelling,
                correct,
                markedAt: new Date(markedAt),
              })),
            }
          : null,
        completedSessions: [],
      },
      sessionId: stored?.id ?? null,
      attempts,
    };
  }

  private view(current: CurrentPractice, now: Date): SharedPracticeView {
    const { practice, sessionId, attempts, revision } = current;
    const { session } = practice;
    return {
      revision,
      words: activeWords(practice).map(({ spelling, promptSentence, addedAt }) => ({
        spelling,
        promptSentence,
        addedAt: addedAt!.toISOString(),
      })),
      session:
        session && sessionId
          ? {
              id: sessionId,
              startedAt: session.startedAt.toISOString(),
              step: session.step,
              attempts,
              undoAttemptId: session.undo ? (attempts.at(-1)?.id ?? null) : null,
            }
          : null,
      latestSession:
        this.ctx.storage.sql
          .exec<SharedSessionSummary>(
            'SELECT startedAt, correct, total FROM completed_sessions ORDER BY sequence DESC LIMIT 1'
          )
          .toArray()[0] ?? null,
      nextReviewAt: nextScheduledReview(practice, now)?.toISOString() ?? null,
    };
  }

  private canRead() {
    return (
      !this.recovery ||
      (this.env.RECOVERY_PHASE === 'verify' && practiceSchema(this.ctx.storage) === 3)
    );
  }

  read(): SharedPracticeView | undefined {
    if (this.canRead()) return this.view(this.readCurrent(), new Date());
  }

  readSessionHistory(before: SessionHistoryCursor | null) {
    if (this.canRead()) return sessionHistoryPage(this.ctx.storage.sql, before);
  }

  readWeeklyReviews(timeZone: string, before: string | null) {
    if (this.canRead()) return weeklyReviewPage(this.ctx.storage.sql, timeZone, before);
  }

  private writeSession(id: string, { startedAt, step, undo }: Session) {
    this.ctx.storage.kv.put<StoredSession>('session', { id, startedAt, step, undo });
  }

  private activateWord(word: Practice['words'][number], now: Date) {
    this.ctx.storage.sql.exec(
      `INSERT INTO words (spelling, promptSentence, addedAt) VALUES (?, ?, ?)
       ON CONFLICT(spelling) DO UPDATE SET promptSentence = excluded.promptSentence,
         addedAt = excluded.addedAt, removed = 0, rowid = excluded.rowid`,
      word.spelling,
      word.promptSentence,
      now.toISOString()
    );
  }

  private removeWordRow(spelling: string) {
    this.ctx.storage.sql.exec('UPDATE words SET removed = 1 WHERE spelling = ?', spelling);
  }

  private saveWord(practice: Practice, action: WordAction, now: Date): Practice {
    if (action.kind === 'add word') {
      const next = addWord(practice, action.spelling, action.promptSentence, now);
      this.activateWord(next.words[next.words.length - 1], now);
      return next;
    }
    if (action.kind === 'remove word') {
      const word = findWord(practice, action.spelling);
      if (!word || word.removed) return practice;
      this.removeWordRow(word.spelling);
      return removeWord(practice, word.spelling);
    }

    const { originalSpelling, spelling, promptSentence } = action;
    const next = editWord(practice, originalSpelling, spelling, promptSentence, now);
    if (next === practice) return practice;
    const word = findWord(next, spelling.trim())!;
    if (findWord(next, originalSpelling)?.removed) {
      this.removeWordRow(originalSpelling);
      this.activateWord(word, now);
    } else {
      this.ctx.storage.sql.exec(
        'UPDATE words SET spelling = ?, promptSentence = ? WHERE spelling = ?',
        word.spelling,
        word.promptSentence,
        originalSpelling
      );
    }
    return next;
  }

  private saveWordCard(spelling: string, card: Card | null) {
    this.ctx.storage.sql.exec(
      'UPDATE words SET card = ? WHERE spelling = ?',
      card ? JSON.stringify(card) : null,
      spelling
    );
  }

  private saveMark(current: CurrentPractice, action: MarkAction, now: Date): boolean {
    const { practice, sessionId } = current;
    const step = practice.session?.step;
    if (
      sessionId !== action.sessionId ||
      step?.name !== 'prompt' ||
      step.spelling !== action.spelling
    )
      return false;

    const next = markAttempt(practice, action.outcome, now);
    const attempt = next.session?.attempts.at(-1);
    if (next === practice || !next.session || !attempt) return false;
    this.ctx.storage.sql.exec(
      'INSERT INTO attempts (id, sessionId, spelling, correct, markedAt, review) VALUES (?, ?, ?, ?, ?, ?)',
      action.id,
      sessionId,
      attempt.spelling,
      Number(attempt.correct),
      attempt.markedAt.toISOString(),
      Number(Boolean(next.session.undo?.previousCard))
    );
    this.saveWordCard(attempt.spelling, findWord(next, attempt.spelling)!.card);
    this.writeSession(sessionId, next.session);
    return true;
  }

  private saveUndo(current: CurrentPractice, action: UndoAction, now: Date): boolean {
    const { practice, sessionId, attempts } = current;
    const attempt = attempts.at(-1);
    if (sessionId !== action.sessionId || attempt?.id !== action.attemptId) return false;
    const next = undoAttempt(practice, now);
    if (next === practice || !next.session) return false;
    this.ctx.storage.sql.exec('DELETE FROM attempts WHERE id = ?', attempt.id);
    this.saveWordCard(attempt.spelling, findWord(next, attempt.spelling)!.card);
    this.writeSession(sessionId, next.session);
    return true;
  }

  private saveCompletedSession(practice: Practice, sessionId: string) {
    const { kv, sql } = this.ctx.storage;
    const [completed] = finishSession(practice).completedSessions;
    if (completed) {
      sql.exec(
        'INSERT INTO completed_sessions (id, startedAt, correct, total) VALUES (?, ?, ?, ?)',
        sessionId,
        completed.startedAt.toISOString(),
        completed.attempts.filter(({ correct }) => correct).length,
        completed.attempts.length
      );
    }
    kv.delete('session');
  }

  apply(action: SharedAction): SharedActionResult {
    const { kv, sql } = this.ctx.storage;
    return this.ctx.storage.transactionSync(() => {
      if (this.recovery || this.env.CHECKPOINT_PHASE === 'bootstrap') {
        return { status: 'paused', message: 'Shared practice saves are paused.' };
      }
      const current = this.readCurrent();
      const now = new Date();
      const { revision, practice, sessionId, generation } = current;
      const conflict = () => ({ status: 'conflict' as const, view: this.view(current, now) });
      const separator = action.revision.indexOf('/');
      const actionGeneration = separator === -1 ? undefined : action.revision.slice(0, separator);
      if (actionGeneration !== generation) return conflict();

      const acceptedId = generation ? `${generation}/${action.id}` : action.id;
      const request = JSON.stringify(action);
      const accepted = sql
        .exec<{ request: string }>('SELECT request FROM accepted_actions WHERE id = ?', acceptedId)
        .toArray()[0];
      if (accepted) {
        return accepted.request === request
          ? { status: 'saved', view: this.view(current, now) }
          : { status: 'invalid', message: 'That save ID already belongs to another action.' };
      }
      if (action.revision !== revision) return conflict();

      try {
        if (
          action.kind === 'add word' ||
          action.kind === 'edit word' ||
          action.kind === 'remove word'
        ) {
          const next = this.saveWord(practice, action, now);
          if (next === practice) return conflict();
          const step = next.session?.step;
          const updated =
            step?.name === 'prompt' && findWord(next, step.spelling)?.removed
              ? resumeSession(next, now)
              : next;
          if (sessionId && updated.session && updated.session !== practice.session) {
            this.writeSession(sessionId, updated.session);
          }
        } else if (action.kind === 'mark') {
          if (!this.saveMark(current, action, now)) return conflict();
        } else if (action.kind === 'undo') {
          if (!this.saveUndo(current, action, now)) return conflict();
        } else if (action.kind === 'finish') {
          if (action.sessionId !== sessionId) return conflict();
          this.saveCompletedSession(practice, sessionId);
        } else {
          if (action.sessionId !== sessionId) return conflict();
          const next = practice.session
            ? resumeSession(practice, now)
            : startSession(practice, now);
          if (next === practice || !next.session) {
            return { status: 'saved', view: this.view(current, now) };
          }
          this.writeSession(sessionId ?? crypto.randomUUID(), next.session);
        }
      } catch (error) {
        if (error instanceof SpellingValidationError) {
          return { status: 'invalid', message: error.message };
        }
        throw error;
      }
      sql.exec('INSERT INTO accepted_actions (id, request) VALUES (?, ?)', acceptedId, request);
      kv.put('revision', crypto.randomUUID());
      return { status: 'saved', view: this.view(this.readCurrent(), now) };
    });
  }
}
