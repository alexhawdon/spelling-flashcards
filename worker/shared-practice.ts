import { DurableObject } from 'cloudflare:workers';
import type { Card } from 'ts-fsrs';
import {
  activeWords,
  addWord,
  nextScheduledReview,
  type Practice,
  resumeSession,
  SpellingValidationError,
  startSession,
} from '../src/practice';
import type {
  AddWordAction,
  SharedAction,
  SharedActionResult,
  SharedAttempt,
  SharedPracticeView,
} from '../src/shared-practice-contract';

export interface SharedPracticeBindings {
  CHECKPOINT_PHASE?: 'bootstrap' | 'live';
}

type Session = NonNullable<Practice['session']>;
type StoredSession = Omit<Session, 'attempts' | 'startedFrom'> & { id: string };

interface CurrentPractice {
  practice: Practice;
  sessionId: string | null;
  attempts: SharedAttempt[];
  revision: string;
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

export class SharedPractice extends DurableObject<SharedPracticeBindings> {
  constructor(ctx: DurableObjectState, env: SharedPracticeBindings) {
    super(ctx, env);
    const { kv, sql } = ctx.storage;
    ctx.storage.transactionSync(() => {
      if ((kv.get<number>('schemaVersion') ?? 0) >= 2) return;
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
      kv.put('schemaVersion', 2);
    });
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
    return {
      revision: kv.get<string>('revision') ?? 'initial',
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
      nextReviewAt: nextScheduledReview(practice, now)?.toISOString() ?? null,
    };
  }

  read(): SharedPracticeView {
    return this.view(this.readCurrent(), new Date());
  }

  private writeSession(id: string, { startedAt, step, undo }: Session) {
    this.ctx.storage.kv.put<StoredSession>('session', { id, startedAt, step, undo });
  }

  private saveWord(practice: Practice, action: AddWordAction, now: Date) {
    const next = addWord(practice, action.spelling, action.promptSentence, now);
    const word = next.words[next.words.length - 1];
    this.ctx.storage.sql.exec(
      'INSERT INTO words (spelling, promptSentence, addedAt) VALUES (?, ?, ?)',
      word.spelling,
      word.promptSentence,
      now.toISOString()
    );
  }

  apply(action: SharedAction): SharedActionResult {
    const { kv, sql } = this.ctx.storage;
    return this.ctx.storage.transactionSync(() => {
      if (this.env.CHECKPOINT_PHASE === 'bootstrap') {
        return { status: 'paused', message: 'Shared practice saves are paused.' };
      }
      const current = this.readCurrent();
      const now = new Date();
      const request = JSON.stringify(action);
      const accepted = sql
        .exec<{ request: string }>('SELECT request FROM accepted_actions WHERE id = ?', action.id)
        .toArray()[0];
      if (accepted) {
        return accepted.request === request
          ? { status: 'saved', view: this.view(current, now) }
          : { status: 'invalid', message: 'That save ID already belongs to another action.' };
      }
      const { revision, practice, sessionId } = current;
      const conflict = () => ({ status: 'conflict' as const, view: this.view(current, now) });
      if (action.revision !== revision) return conflict();

      try {
        if (action.kind === 'add word') {
          this.saveWord(practice, action, now);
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
      sql.exec('INSERT INTO accepted_actions (id, request) VALUES (?, ?)', action.id, request);
      kv.put('revision', crypto.randomUUID());
      return { status: 'saved', view: this.view(this.readCurrent(), now) };
    });
  }
}
