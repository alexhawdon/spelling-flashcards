import type { Practice } from './practice';

export const practicePath = '/api/practice';
export const actionsPath = '/api/practice/actions';
export const sessionHistoryPath = '/api/practice/progress/sessions';
export const weeklyReviewsPath = '/api/practice/progress/weekly-reviews';

export interface SharedAttempt {
  id: string;
  spelling: string;
  correct: boolean;
  markedAt: string;
}

export type SharedSessionSummary = {
  startedAt: string;
  correct: number;
  total: number;
};

export interface SharedProgressPage<Item> {
  items: Item[];
  nextBefore: string | null;
}

export interface SharedReviewWeek {
  start: string;
  correct: number;
  total: number;
}

export interface SharedPracticeView {
  revision: string;
  words: { spelling: string; promptSentence: string; addedAt: string }[];
  session: {
    id: string;
    startedAt: string;
    step: NonNullable<Practice['session']>['step'];
    attempts: SharedAttempt[];
    undoAttemptId: string | null;
  } | null;
  latestSession: SharedSessionSummary | null;
  nextReviewAt: string | null;
}

interface Action {
  id: string;
  revision: string;
}

export interface AddWordAction extends Action {
  kind: 'add word';
  spelling: string;
  promptSentence: string;
}

export interface EditWordAction extends Action {
  kind: 'edit word';
  originalSpelling: string;
  spelling: string;
  promptSentence: string;
}

export interface RemoveWordAction extends Action {
  kind: 'remove word';
  spelling: string;
}

export interface OpenSessionAction extends Action {
  kind: 'open session';
  sessionId: string | null;
}

export interface MarkAction extends Action {
  kind: 'mark';
  sessionId: string;
  spelling: string;
  outcome: 'correct' | 'incorrect';
}

export interface UndoAction extends Action {
  kind: 'undo';
  sessionId: string;
  attemptId: string;
}

export interface FinishAction extends Action {
  kind: 'finish';
  sessionId: string;
}

export type SharedSessionAction = MarkAction | UndoAction | FinishAction;
export type WordAction = AddWordAction | EditWordAction | RemoveWordAction;
export type SharedAction = WordAction | OpenSessionAction | SharedSessionAction;

export type SharedActionResult =
  | { status: 'saved' | 'conflict'; view: SharedPracticeView }
  | { status: 'invalid'; message: string }
  | { status: 'paused'; message: string };

export function practiceFromSharedView({ words, session }: SharedPracticeView): Practice {
  return {
    words: words.map((word) => ({ ...word, addedAt: new Date(word.addedAt), card: null })),
    session: session && {
      startedAt: new Date(session.startedAt),
      step: session.step,
      attempts: session.attempts.map(({ spelling, correct, markedAt }) => ({
        spelling,
        correct,
        markedAt: new Date(markedAt),
      })),
      undo: session.undoAttemptId ? { previousCard: null } : null,
    },
    completedSessions: [],
  };
}
