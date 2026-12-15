export const practicePath = '/api/practice';
export const wordsPath = '/api/practice/words';
export const actionsPath = '/api/practice/actions';

export type SharedWord = {
  spelling: string;
  promptSentence: string;
};

export type Mastery =
  | 'Not started'
  | 'Just starting'
  | 'Developing'
  | 'Becoming secure'
  | 'Secure'
  | 'Well established';

export interface SharedWords {
  revision: string;
  words: (SharedWord & { mastery: Mastery })[];
  nextReviewAt: string | null;
}

export interface SharedTurn {
  revision: string;
  prompt: SharedWord | null;
  nextReviewAt: string | null;
}

export type WordAction = { revision: string } & (
  | ({ kind: 'add word' } & SharedWord)
  | { kind: 'delete word'; spelling: string }
);

export interface PracticeAction {
  kind: 'mark';
  revision: string;
  spelling: string;
  outcome: 'correct' | 'incorrect';
}

export type SaveResult<View> =
  | { status: 'saved' | 'conflict'; view: View }
  | { status: 'invalid'; message: string };
