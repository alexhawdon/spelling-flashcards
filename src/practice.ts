import { createEmptyCard, fsrs, Rating, type Card } from 'ts-fsrs';

interface Word {
  spelling: string;
  promptSentence: string;
  card: Card | null;
  addedAt?: Date;
  removed?: true;
}

interface Attempt {
  spelling: string;
  correct: boolean;
  markedAt: Date;
}

type SessionStep = { name: 'prompt' | 'reveal'; spelling: string } | { name: 'caught up' };

export type SessionStartView = 'word list' | 'progress';

interface Session {
  startedAt: Date;
  startedFrom?: SessionStartView;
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
const recentWordWindowMs = 7 * 24 * 60 * 60 * 1000;
const wordsPerPracticeCycle = 3;

export function findWord(practice: Practice, spelling: string): Word | undefined {
  return practice.words.find((word) => word.spelling === spelling);
}

function isActiveWord(word: Word | undefined): word is Word & { removed?: undefined } {
  return word !== undefined && !word.removed;
}

export function activeWords(practice: Practice): Word[] {
  return practice.words.filter(isActiveWord);
}

export class SpellingValidationError extends Error {}

function validateSpelling(practice: Practice, input: string, originalSpelling?: string) {
  const spelling = input.trim();
  if (!spelling) throw new SpellingValidationError('Enter a spelling.');
  const existing = findWord(practice, spelling);
  if (isActiveWord(existing) && spelling !== originalSpelling) {
    throw new SpellingValidationError('That spelling is already on your word list.');
  }
  return { spelling, existing };
}

function activateWord(
  practice: Practice,
  spelling: string,
  promptSentence: string,
  now: Date,
  existing?: Word
): Practice {
  return {
    ...practice,
    words: [
      ...practice.words.filter((word) => word.spelling !== spelling),
      {
        spelling,
        promptSentence: promptSentence.trim(),
        card: existing?.card ?? null,
        addedAt: now,
      },
    ],
  };
}

export function addWord(
  practice: Practice,
  input: string,
  promptSentence: string,
  now: Date
): Practice {
  const { spelling, existing } = validateSpelling(practice, input);
  return activateWord(practice, spelling, promptSentence, now, existing);
}

export function removeWord(practice: Practice, spelling: string): Practice {
  return {
    ...practice,
    words: practice.words.map((word) =>
      word.spelling === spelling ? { ...word, removed: true } : word
    ),
  };
}

export function editWord(
  practice: Practice,
  originalSpelling: string,
  input: string,
  promptSentence: string,
  now: Date
): Practice {
  const original = findWord(practice, originalSpelling);
  if (!isActiveWord(original)) return practice;
  const { spelling, existing } = validateSpelling(practice, input, originalSpelling);
  if (spelling !== originalSpelling && (original.card || existing)) {
    return activateWord(
      removeWord(practice, originalSpelling),
      spelling,
      promptSentence,
      now,
      existing
    );
  }

  const words = practice.words.map((word) =>
    word === original ? { ...word, spelling, promptSentence: promptSentence.trim() } : word
  );
  const { session } = practice;
  if (
    session &&
    session.step.name !== 'caught up' &&
    session.step.spelling === originalSpelling &&
    spelling !== originalSpelling
  ) {
    return { ...practice, words, session: { ...session, step: { ...session.step, spelling } } };
  }
  return { ...practice, words };
}

export function isRecentWord(word: Pick<Word, 'addedAt'>, now: Date): boolean {
  if (!word.addedAt) return false;
  const age = now.getTime() - word.addedAt.getTime();
  return age >= 0 && age < recentWordWindowMs;
}

function nextStep(words: Word[], attempts: Attempt[], now: Date): SessionStep {
  const marked = new Set(attempts.map((attempt) => attempt.spelling));
  const eligible = words
    .filter(
      (word) =>
        isActiveWord(word) && !marked.has(word.spelling) && (!word.card || word.card.due <= now)
    )
    .sort((first, second) => {
      const dueTime = (word: Word) => word.card?.due.getTime() ?? Number.MAX_VALUE;
      return dueTime(first) - dueTime(second);
    });
  const preferRecent = attempts.length % wordsPerPracticeCycle === 0;
  const word = eligible.find((word) => isRecentWord(word, now) === preferRecent) ?? eligible[0];

  return word ? { name: 'prompt', spelling: word.spelling } : { name: 'caught up' };
}

export function advanceSession(practice: Practice, now: Date): Practice {
  const { session, words } = practice;
  if (!session) return practice;
  return { ...practice, session: { ...session, step: nextStep(words, session.attempts, now) } };
}

export function startSession(
  practice: Practice,
  now: Date,
  startedFrom: SessionStartView = 'word list'
): Practice {
  if (practice.session || !activeWords(practice).length) return practice;

  return {
    ...practice,
    session: {
      startedAt: now,
      startedFrom,
      step: nextStep(practice.words, [], now),
      attempts: [],
      undo: null,
    },
  };
}

export function resumeSession(practice: Practice, now: Date): Practice {
  const { session } = practice;
  if (!session) return practice;
  if (session.step.name !== 'caught up') {
    const word = findWord(practice, session.step.spelling);
    if (isActiveWord(word)) return practice;
  }

  const step = nextStep(practice.words, session.attempts, now);
  if (step.name === 'caught up' && session.step.name === 'caught up') return practice;

  return { ...practice, session: { ...session, step } };
}

export function setPromptStep(practice: Practice, name: 'prompt' | 'reveal'): Practice {
  const { session } = practice;
  if (!session || session.step.name === 'caught up' || session.step.name === name) return practice;

  return { ...practice, session: { ...session, step: { ...session.step, name } } };
}

export function scheduleReview(card: Card | null, correct: boolean, now: Date): Card {
  return scheduler.next(card ?? createEmptyCard(now), now, correct ? Rating.Good : Rating.Again)
    .card;
}

export function markAttempt(
  practice: Practice,
  outcome: 'correct' | 'incorrect',
  now: Date
): Practice {
  const { session } = practice;
  if (session?.step.name !== 'prompt') return practice;

  const { spelling } = session.step;
  const word = findWord(practice, spelling);
  if (!isActiveWord(word) || session.attempts.some((attempt) => attempt.spelling === spelling))
    return practice;

  const correct = outcome === 'correct';
  const card = scheduleReview(word.card, correct, now);
  const words = practice.words.map((entry) => (entry === word ? { ...word, card } : entry));
  const attempts = [...session.attempts, { spelling, correct, markedAt: now }];

  return advanceSession(
    {
      ...practice,
      words,
      session: { ...session, attempts, undo: { previousCard: word.card } },
    },
    now
  );
}

export function undoAttempt(practice: Practice, now: Date): Practice {
  const { session } = practice;
  if (!session?.undo) return practice;

  const attempt = session.attempts.at(-1);
  if (!attempt) return practice;

  const { previousCard } = session.undo;
  const { spelling } = attempt;
  const word = findWord(practice, spelling);
  const words = practice.words.map((entry) =>
    entry === word ? { ...entry, card: previousCard } : entry
  );
  const attempts = session.attempts.slice(0, -1);
  const step: SessionStep = isActiveWord(word)
    ? { name: 'prompt', spelling }
    : nextStep(words, attempts, now);
  return {
    ...practice,
    words,
    session: { ...session, attempts, step, undo: null },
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
  for (const { card } of activeWords(practice)) {
    if (card && card.due > now && (!nextReview || card.due < nextReview)) nextReview = card.due;
  }
  return nextReview;
}
