import { readCard, scheduleReview, wordMastery } from '../src/practice';
import type {
  PracticeAction,
  SaveResult,
  SharedTurn,
  SharedWord,
  SharedWords,
  WordAction,
} from '../src/shared-practice-contract';

type StoredWord = SharedWord & {
  card: string | null;
  due: string | null;
};

// The banner reports the real due time even when we skip an immediate repeat.
function orderWords(
  rows: (SharedWord & { due: string | null })[],
  last: string | undefined,
  time: string
) {
  const due = rows[0]?.due;
  if (!due || due <= time) return null;
  if (rows.length > 1 && rows[0].spelling === last) {
    [rows[0], rows[1]] = [rows[1], rows[0]];
  }
  return due;
}

export class SharedPractice {
  constructor(private readonly db: D1Database) {}

  private lastAttempt() {
    return this.db.prepare('SELECT spelling FROM attempts ORDER BY rowid DESC LIMIT 1');
  }

  async readWords(): Promise<SharedWords> {
    const time = new Date().toISOString();
    const [words, last] = await this.db.batch<StoredWord>([
      this.db
        .prepare(`SELECT spelling, revision, card, due FROM words
        ORDER BY CASE WHEN due <= ? THEN 0 WHEN due IS NULL THEN 1 ELSE 2 END,
        due, addedAt, spelling`)
        .bind(time),
      this.lastAttempt(),
    ]);
    const nextReviewAt = orderWords(words.results, last.results[0]?.spelling, time);
    return {
      nextReviewAt,
      words: words.results.map(({ spelling, revision, card }) => ({
        spelling,
        revision,
        mastery: wordMastery(card ? readCard(card) : null),
      })),
    };
  }

  async readTurn(): Promise<SharedTurn> {
    const time = new Date().toISOString();
    // Each lookup uses the due index and reads at most two candidates.
    const [due, fresh, future, last] = await this.db.batch<SharedWord & { due: string | null }>([
      this.db
        .prepare(
          'SELECT spelling, revision, due FROM words WHERE due <= ? ORDER BY due, addedAt, spelling LIMIT 1'
        )
        .bind(time),
      this.db.prepare(
        'SELECT spelling, revision, due FROM words WHERE due IS NULL ORDER BY addedAt, spelling LIMIT 1'
      ),
      this.db
        .prepare(
          'SELECT spelling, revision, due FROM words WHERE due > ? ORDER BY due, addedAt, spelling LIMIT 2'
        )
        .bind(time),
      this.lastAttempt(),
    ]);
    const ready = due.results[0] ?? fresh.results[0];
    if (ready)
      return { prompt: { spelling: ready.spelling, revision: ready.revision }, nextReviewAt: null };
    const nextReviewAt = orderWords(future.results, last.results[0]?.spelling, time);
    const next = future.results[0];
    return {
      prompt: next ? { spelling: next.spelling, revision: next.revision } : null,
      nextReviewAt,
    };
  }

  async saveWord(action: WordAction): Promise<SaveResult<SharedWords>> {
    const spelling = action.spelling.trim();
    if (!spelling) return { status: 'invalid', message: 'Enter a spelling.' };
    if (action.kind === 'add word') {
      const inserted = await this.db
        .prepare(
          'INSERT INTO words (spelling, revision, addedAt) VALUES (?, ?, ?) ON CONFLICT(spelling) DO NOTHING'
        )
        .bind(spelling, crypto.randomUUID(), new Date().toISOString())
        .run();
      if (!inserted.meta.changes)
        return { status: 'invalid', message: 'That spelling is already on your word list.' };
    } else {
      const deleted = await this.db
        .prepare('DELETE FROM words WHERE spelling = ? AND revision = ?')
        .bind(spelling, action.revision)
        .run();
      if (!deleted.meta.changes) return { status: 'conflict', view: await this.readWords() };
    }
    return { status: 'saved', view: await this.readWords() };
  }

  async saveMark(action: PracticeAction): Promise<SaveResult<SharedTurn>> {
    const { spelling, revision, outcome } = action;
    const word = await this.db
      .prepare('SELECT card FROM words WHERE spelling = ? AND revision = ?')
      .bind(spelling, revision)
      .first<{ card: string | null }>();
    if (!word) return { status: 'conflict', view: await this.readTurn() };

    const now = new Date();
    const correct = outcome === 'correct';
    const card = scheduleReview(word.card ? readCard(word.card) : null, correct, now);
    const attemptId = crypto.randomUUID();
    // The new revision doubles as the attempt ID. A stale update inserts no history.
    const [updated] = await this.db.batch([
      this.db
        .prepare(
          'UPDATE words SET card = ?, due = ?, revision = ? WHERE spelling = ? AND revision = ?'
        )
        .bind(JSON.stringify(card), card.due.toISOString(), attemptId, spelling, revision),
      this.db
        .prepare(`INSERT INTO attempts (id, spelling, correct, markedAt, review)
        SELECT revision, spelling, ?, ?, ? FROM words WHERE spelling = ? AND revision = ?`)
        .bind(Number(correct), now.toISOString(), Number(word.card !== null), spelling, attemptId),
    ]);
    return { status: updated.meta.changes ? 'saved' : 'conflict', view: await this.readTurn() };
  }
}
