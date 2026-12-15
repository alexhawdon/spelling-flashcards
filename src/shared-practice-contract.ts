export const practicePath = '/api/practice';
export const wordsPath = '/api/practice/words';
export const actionsPath = '/api/practice/actions';

export type SharedWord = {
  revision: string;
  spelling: string;
};

export type Mastery =
  | 'Not started'
  | 'Just starting'
  | 'Developing'
  | 'Becoming secure'
  | 'Secure'
  | 'Well established';

export interface SharedWords {
  words: (SharedWord & { mastery: Mastery })[];
  nextReviewAt: string | null;
}

export interface SharedTurn {
  prompt: SharedWord | null;
  nextReviewAt: string | null;
}

export type WordAction =
  | { kind: 'add word'; spelling: string }
  | ({ kind: 'delete word' } & SharedWord);

export type PracticeAction = SharedWord & {
  kind: 'mark';
  outcome: 'correct' | 'incorrect';
};

export type SaveResult<View> =
  | { status: 'saved' | 'conflict'; view: View }
  | { status: 'invalid'; message: string };
