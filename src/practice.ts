import { type Card, createEmptyCard, fsrs, Rating } from 'ts-fsrs';
import type { Mastery } from './shared-practice-contract';

const scheduler = fsrs();

export function readCard(value: string): Card {
  const card = JSON.parse(value) as Omit<Card, 'due' | 'last_review'> & {
    due: string;
    last_review?: string;
  };
  return {
    ...card,
    due: new Date(card.due),
    last_review: card.last_review ? new Date(card.last_review) : undefined,
  };
}

export function scheduleReview(card: Card | null, correct: boolean, now: Date): Card {
  return scheduler.next(card ?? createEmptyCard(now), now, correct ? Rating.Good : Rating.Again)
    .card;
}

export function wordMastery(card: Pick<Card, 'stability'> | null): Mastery {
  if (!card) return 'Not started';
  // FSRS stability is the unrounded interval in days at 90% recall.
  const days = card.stability;
  if (days < 1) return 'Just starting';
  if (days < 7) return 'Developing';
  if (days < 21) return 'Becoming secure';
  if (days < 60) return 'Secure';
  return 'Well established';
}
