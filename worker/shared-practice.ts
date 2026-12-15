import { DurableObject } from 'cloudflare:workers';
import type { Card } from 'ts-fsrs';
import { scheduleReview } from '../src/practice';
import type {
  PracticeAction,
  SaveResult,
  SharedTurn,
  SharedWord,
  SharedWords,
  WordAction,
} from '../src/shared-practice-contract';
import { initializePracticeSchema } from './practice-schema';
import { weeklyReviewPage } from './progress';
import { type AccessBindings, recoverPractice } from './recovery';

type StoredWord = SharedWord & {
  card: string | null;
  due: string | null;
};

interface UndoMark {
  attemptId: string;
  spelling: string;
  card: string | null;
  due: string | null;
}

function readCard(value: string): Card {
  const card = JSON.parse(value) as Omit<Card, 'due' | 'last_review'> & {
    due: string;
    last_review?: string;
  };
  return {
    ...card,
    due: new Date(card.due),
    last_review: card.last_review ? new Date(card.last_review) : undefined,
  };
}

export class SharedPractice extends DurableObject<AccessBindings> {
  constructor(ctx: DurableObjectState, env: AccessBindings) {
    super(ctx, env);
    initializePracticeSchema(ctx.storage);
  }

  recover(command: Parameters<typeof recoverPractice>[1]) {
    return recoverPractice(this.ctx, command);
  }

  private revision() {
    return this.ctx.storage.kv.get<string>('revision') ?? 'initial';
  }

  private advanceRevision() {
    this.ctx.storage.kv.put('revision', crypto.randomUUID());
  }

  private wordList(): SharedWords {
    return {
      revision: this.revision(),
      words: this.ctx.storage.sql
        .exec<SharedWord>('SELECT spelling, promptSentence FROM words ORDER BY rowid DESC')
        .toArray(),
    };
  }

  private turn(now: Date, early = false): SharedTurn {
    const { kv, sql } = this.ctx.storage;
    const base = { revision: this.revision(), canUndo: kv.get('undoMark') !== undefined };

    const time = now.toISOString();
    const due = sql
      .exec<SharedWord>(
        'SELECT spelling, promptSentence FROM words WHERE due <= ? ORDER BY due, addedAt, spelling LIMIT 1',
        time
      )
      .toArray()[0];
    const ready =
      due ??
      sql
        .exec<SharedWord>(
          'SELECT spelling, promptSentence FROM words WHERE due IS NULL ORDER BY addedAt, spelling LIMIT 1'
        )
        .toArray()[0];
    if (ready) return { ...base, prompt: ready, nextReviewAt: null };

    const next = sql
      .exec<SharedWord & { due: string }>(
        'SELECT spelling, promptSentence, due FROM words WHERE due > ? ORDER BY due, addedAt, spelling LIMIT 1',
        time
      )
      .toArray()[0];
    return {
      ...base,
      prompt:
        early && next ? { spelling: next.spelling, promptSentence: next.promptSentence } : null,
      nextReviewAt: next?.due ?? null,
    };
  }

  readWords() {
    return this.wordList();
  }

  readTurn(early: boolean) {
    return this.turn(new Date(), early);
  }

  readWeeklyReviews(timeZone: string, before: string | null) {
    return weeklyReviewPage(this.ctx.storage.sql, timeZone, before);
  }

  saveWord(action: WordAction): SaveResult<SharedWords> {
    const { kv, sql } = this.ctx.storage;
    return this.ctx.storage.transactionSync(() => {
      if (action.revision !== this.revision()) {
        return { status: 'conflict', view: this.wordList() };
      }

      const spelling = action.spelling.trim();
      if (action.kind === 'add word') {
        if (!spelling) return { status: 'invalid', message: 'Enter a spelling.' };
        const inserted = sql
          .exec(
            `INSERT INTO words (spelling, promptSentence, addedAt) VALUES (?, ?, ?)
             ON CONFLICT(spelling) DO NOTHING RETURNING spelling`,
            spelling,
            action.promptSentence.trim(),
            new Date().toISOString()
          )
          .toArray();
        if (!inserted.length) {
          return { status: 'invalid', message: 'That spelling is already on your word list.' };
        }
      } else {
        const deleted = sql
          .exec('DELETE FROM words WHERE spelling = ? RETURNING spelling', spelling)
          .toArray();
        if (!deleted.length) return { status: 'conflict', view: this.wordList() };
        if (kv.get<UndoMark>('undoMark')?.spelling === spelling) kv.delete('undoMark');
      }
      this.advanceRevision();
      return { status: 'saved', view: this.wordList() };
    });
  }

  saveMark(action: PracticeAction): SaveResult<SharedTurn> {
    const { kv, sql } = this.ctx.storage;
    return this.ctx.storage.transactionSync(() => {
      const now = new Date();
      if (action.revision !== this.revision()) {
        return { status: 'conflict', view: this.turn(now) };
      }

      if (action.kind === 'undo') {
        const undo = kv.get<UndoMark>('undoMark');
        if (!undo) return { status: 'conflict', view: this.turn(now) };
        const word = sql
          .exec<SharedWord>(
            'UPDATE words SET card = ?, due = ? WHERE spelling = ? RETURNING spelling, promptSentence',
            undo.card,
            undo.due,
            undo.spelling
          )
          .one();
        sql.exec('DELETE FROM attempts WHERE id = ?', undo.attemptId);
        kv.delete('undoMark');
        this.advanceRevision();
        return { status: 'saved', view: { ...this.turn(now), prompt: word } };
      }

      const word = sql
        .exec<StoredWord>(
          'SELECT spelling, promptSentence, card, due FROM words WHERE spelling = ?',
          action.spelling
        )
        .toArray()[0];
      if (!word) return { status: 'conflict', view: this.turn(now) };

      const correct = action.outcome === 'correct';
      const card = scheduleReview(word.card ? readCard(word.card) : null, correct, now);
      const attemptId = crypto.randomUUID();
      sql.exec(
        'INSERT INTO attempts (id, spelling, correct, markedAt, review) VALUES (?, ?, ?, ?, ?)',
        attemptId,
        word.spelling,
        Number(correct),
        now.toISOString(),
        Number(word.card !== null)
      );
      sql.exec(
        'UPDATE words SET card = ?, due = ? WHERE spelling = ?',
        JSON.stringify(card),
        card.due.toISOString(),
        word.spelling
      );
      kv.put<UndoMark>('undoMark', {
        attemptId,
        spelling: word.spelling,
        card: word.card,
        due: word.due,
      });
      this.advanceRevision();
      return { status: 'saved', view: this.turn(now, action.early) };
    });
  }
}
