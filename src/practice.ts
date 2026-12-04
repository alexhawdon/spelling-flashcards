import { createEmptyCard, fsrs, Rating, type Card } from 'ts-fsrs';

interface Word {
  spelling: string;
  promptSentence: string;
  card: Card | null;
}

interface Attempt {
  spelling: string;
  correct: boolean;
  markedAt: Date;
}

type SessionStep =
  | { name: 'prompt' | 'reveal'; spelling: string }
  | { name: 'caught up' };

interface Session {
  startedAt: Date;
  step: SessionStep;
  attempts: Attempt[];
  undo: { previousCard: Card | null } | null;
}

interface CompletedSession {
  startedAt: Date;
  attempts: Attempt[];
}

export interface Practice {
  words: Word[];
  session: Session | null;
  completedSessions: CompletedSession[];
}

const scheduler = fsrs();

export function findWord(practice: Practice, spelling: string): Word | undefined {
  return practice.words.find(word => word.spelling === spelling);
}

export function addWord(practice: Practice, spelling: string, promptSentence: string): Practice {
  spelling = spelling.trim();
  if (!spelling) throw new Error('Enter a spelling.');
  if (findWord(practice, spelling)) {
    throw new Error('That spelling is already on your word list.');
  }

  return {
    ...practice,
    words: [...practice.words, { spelling, promptSentence: promptSentence.trim(), card: null }],
  };
}

function nextStep(words: Word[], attempts: Attempt[], now: Date): SessionStep {
  const marked = new Set(attempts.map(attempt => attempt.spelling));
  const word = words
    .filter(word => !marked.has(word.spelling) && (!word.card || word.card.due <= now))
    .sort((first, second) => {
      const dueTime = (word: Word) => word.card?.due.getTime() ?? Number.MAX_VALUE;
      return dueTime(first) - dueTime(second);
    })[0];

  return word ? { name: 'prompt', spelling: word.spelling } : { name: 'caught up' };
}

export function startSession(practice: Practice, now: Date): Practice {
  if (practice.session || !practice.words.length) return practice;

  return {
    ...practice,
    session: { startedAt: now, step: nextStep(practice.words, [], now), attempts: [], undo: null },
  };
}

export function resumeSession(practice: Practice, now: Date): Practice {
  const { session } = practice;
  if (session?.step.name !== 'caught up') return practice;

  const step = nextStep(practice.words, session.attempts, now);
  if (step.name === 'caught up') return practice;

  return { ...practice, session: { ...session, step } };
}

export function setPromptStep(practice: Practice, name: 'prompt' | 'reveal'): Practice {
  const { session } = practice;
  if (!session || session.step.name === 'caught up' || session.step.name === name) return practice;

  return { ...practice, session: { ...session, step: { ...session.step, name } } };
}

export function markAttempt(practice: Practice, outcome: 'correct' | 'incorrect', now: Date): Practice {
  const { session } = practice;
  if (session?.step.name !== 'prompt') return practice;

  const { spelling } = session.step;
  const word = findWord(practice, spelling);
  if (!word || session.attempts.some(attempt => attempt.spelling === spelling)) return practice;

  const correct = outcome === 'correct';
  const rating = correct ? Rating.Good : Rating.Again;
  const { card } = scheduler.next(word.card ?? createEmptyCard(now), now, rating);
  const words = practice.words.map(entry => entry === word ? { ...word, card } : entry);
  const attempts = [...session.attempts, { spelling, correct, markedAt: now }];

  return {
    ...practice,
    words,
    session: { ...session, attempts, step: nextStep(words, attempts, now), undo: { previousCard: word.card } },
  };
}

export function undoAttempt(practice: Practice): Practice {
  const { session } = practice;
  if (!session?.undo) return practice;

  const attempt = session.attempts.at(-1);
  if (!attempt) return practice;

  const { previousCard } = session.undo;
  const { spelling } = attempt;
  return {
    ...practice,
    words: practice.words.map(word => word.spelling === spelling ? { ...word, card: previousCard } : word),
    session: {
      ...session,
      attempts: session.attempts.slice(0, -1),
      step: { name: 'prompt', spelling },
      undo: null,
    },
  };
}

export function finishSession(practice: Practice): Practice {
  if (!practice.session) return practice;

  const { startedAt, attempts } = practice.session;
  const completedSessions = attempts.length
    ? [...practice.completedSessions, { startedAt, attempts }]
    : practice.completedSessions;
  return { ...practice, session: null, completedSessions };
}

export function nextScheduledReview(practice: Practice, now: Date): Date | undefined {
  let nextReview: Date | undefined;
  for (const { card } of practice.words) {
    if (card && card.due > now && (!nextReview || card.due < nextReview)) nextReview = card.due;
  }
  return nextReview;
}
