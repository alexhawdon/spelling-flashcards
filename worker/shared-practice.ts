import { DurableObject } from 'cloudflare:workers';
import { addWord, SpellingValidationError } from '../src/practice';
import {
  type AddWordAction,
  type AddWordResult,
  type SharedWordList,
  practiceFromWordList,
} from '../src/shared-practice-contract';

export class SharedPractice extends DurableObject<unknown> {
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS words (
        spelling TEXT PRIMARY KEY,
        promptSentence TEXT NOT NULL,
        addedAt TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS accepted_actions (
        id TEXT PRIMARY KEY,
        request TEXT NOT NULL
      ) STRICT;
    `);
  }

  read(): SharedWordList {
    return {
      revision: this.ctx.storage.kv.get<string>('revision') ?? 'initial',
      words: this.ctx.storage.sql
        .exec<SharedWordList['words'][number]>(
          'SELECT spelling, promptSentence, addedAt FROM words ORDER BY rowid'
        )
        .toArray(),
    };
  }

  add(action: AddWordAction): AddWordResult {
    const { kv, sql } = this.ctx.storage;
    return this.ctx.storage.transactionSync(() => {
      const view = this.read();
      const request = JSON.stringify(action);
      const accepted = sql
        .exec<{ request: string }>('SELECT request FROM accepted_actions WHERE id = ?', action.id)
        .toArray()[0];
      if (accepted) {
        return accepted.request === request
          ? { status: 'saved', view }
          : { status: 'invalid', message: 'That save ID already belongs to another action.' };
      }
      if (action.revision !== view.revision) return { status: 'conflict', view };

      const now = new Date();
      try {
        const next = addWord(
          practiceFromWordList(view),
          action.spelling,
          action.promptSentence,
          now
        );
        const word = next.words[next.words.length - 1];
        sql.exec(
          'INSERT INTO words (spelling, promptSentence, addedAt) VALUES (?, ?, ?)',
          word.spelling,
          word.promptSentence,
          now.toISOString()
        );
      } catch (error) {
        if (error instanceof SpellingValidationError) {
          return { status: 'invalid', message: error.message };
        }
        throw error;
      }
      sql.exec('INSERT INTO accepted_actions (id, request) VALUES (?, ?)', action.id, request);
      kv.put('revision', crypto.randomUUID());
      return { status: 'saved', view: this.read() };
    });
  }
}
