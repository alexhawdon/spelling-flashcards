import { DurableObject } from 'cloudflare:workers';
import { estimatedRecall, readCard, scheduleReview } from '../src/practice';
import type {
  PracticeAction,
  SaveResult,
  SharedTurn,
  SharedWord,
  SharedWords,
  WordAction,
} from '../src/shared-practice-contract';
import type { AccessBindings } from './access';
import { currentPracticeSchema, initializePracticeSchema } from './practice-schema';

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

interface PracticeBindings extends AccessBindings {
  WORKER_VERSION?: { id: string };
}

export class SharedPractice extends DurableObject<PracticeBindings> {
  private ready = false;

  private ensureSchema() {
    if (this.ready) return;
    initializePracticeSchema(this.ctx.storage);
    this.ready = true;
  }

  async releaseCheckpoint(versionId: string) {
    if (this.env.WORKER_VERSION?.id !== versionId) {
      throw new Error('The Durable Object is still on a different Worker version.');
    }
    this.ensureSchema();
    return {
      objectId: this.ctx.id.toString(),
      schema: currentPracticeSchema,
      capturedAt: new Date().toISOString(),
      bookmark: await this.ctx.storage.getCurrentBookmark(),
    };
  }

  async scheduleReleaseRewind(objectId: string, bookmark: string) {
    if (objectId !== this.ctx.id.toString() || !/^[a-z0-9-]{12,128}$/i.test(bookmark)) {
      throw new Error('The release bookmark belongs to a different object or is invalid.');
    }
    return this.ctx.storage.onNextSessionRestoreBookmark(bookmark);
  }

  async restartForReleaseRewind(returnBookmark: string) {
    if ((await this.ctx.storage.getCurrentBookmark()) < returnBookmark) {
      this.ctx.abort('Restarting shared practice to apply the release rewind.');
    }
  }

  async confirmReleaseRewind(returnBookmark: string) {
    if ((await this.ctx.storage.getCurrentBookmark()) < returnBookmark) {
      throw new Error('The release rewind is still pending.');
    }
    this.ready = false;
    this.advanceRevision();
  }

  private revision() {
    return this.ctx.storage.kv.get<string>('revision') ?? 'initial';
  }

  private advanceRevision() {
    this.ctx.storage.kv.put('revision', crypto.randomUUID());
  }

  private wordList(now = new Date()): SharedWords {
    const time = now.toISOString();
    const rows = this.ctx.storage.sql
      .exec<StoredWord>(
        `SELECT spelling, promptSentence, card, due FROM words
         ORDER BY CASE WHEN due <= ? THEN 0 WHEN due IS NULL THEN 1 ELSE 2 END,
           due, addedAt, spelling`,
        time
      )
      .toArray();
    const firstDue = rows[0]?.due;
    return {
      revision: this.revision(),
      words: rows.map(({ spelling, promptSentence, card }) => ({
        spelling,
        promptSentence,
        recall: card ? estimatedRecall(readCard(card), now) : null,
      })),
      nextReviewAt: firstDue && firstDue > time ? firstDue : null,
    };
  }

  private turn(now: Date): SharedTurn {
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
      prompt: next ? { spelling: next.spelling, promptSentence: next.promptSentence } : null,
      nextReviewAt: next?.due ?? null,
    };
  }

  readWords() {
    this.ensureSchema();
    return this.wordList();
  }

  readTurn() {
    this.ensureSchema();
    return this.turn(new Date());
  }

  saveWord(action: WordAction): SaveResult<SharedWords> {
    this.ensureSchema();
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
    this.ensureSchema();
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
      return { status: 'saved', view: this.turn(now) };
    });
  }
}
