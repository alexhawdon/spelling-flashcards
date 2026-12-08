import type { Practice } from './practice';

export const practicePath = '/api/practice';
export const actionsPath = '/api/practice/actions';

export interface SharedWordList {
  revision: string;
  words: { spelling: string; promptSentence: string; addedAt: string }[];
}

export interface AddWordAction {
  kind: 'add word';
  id: string;
  revision: string;
  spelling: string;
  promptSentence: string;
}

export type AddWordResult =
  | { status: 'saved' | 'conflict'; view: SharedWordList }
  | { status: 'invalid'; message: string };

export function practiceFromWordList({ words }: SharedWordList): Practice {
  return {
    words: words.map((word) => ({ ...word, addedAt: new Date(word.addedAt), card: null })),
    session: null,
    completedSessions: [],
  };
}
