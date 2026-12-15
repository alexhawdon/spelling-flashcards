export const practicePath = '/api/practice';
export const wordsPath = '/api/practice/words';
export const actionsPath = '/api/practice/actions';
export const weeklyReviewsPath = '/api/practice/progress/weekly-reviews';

export interface SharedAttempt {
  id: string;
  spelling: string;
  correct: boolean;
  markedAt: string;
}

export interface SharedProgressPage<Item> {
  items: Item[];
  nextBefore: string | null;
}

export interface SharedReviewWeek {
  start: string;
  correct: number;
  total: number;
}

export type SharedWord = {
  spelling: string;
  promptSentence: string;
};

export interface SharedWords {
  revision: string;
  words: SharedWord[];
}

export interface SharedTurn {
  revision: string;
  prompt: SharedWord | null;
  nextReviewAt: string | null;
  canUndo: boolean;
}

export type WordAction = { revision: string } & (
  | ({ kind: 'add word' } & SharedWord)
  | { kind: 'delete word'; spelling: string }
);

export type PracticeAction = { revision: string } & (
  | { kind: 'mark'; spelling: string; outcome: 'correct' | 'incorrect'; early?: boolean }
  | { kind: 'undo' }
);

export type SaveResult<View> =
  | { status: 'saved' | 'conflict'; view: View }
  | { status: 'invalid'; message: string };
