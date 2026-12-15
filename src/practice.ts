import { type Card, createEmptyCard, fsrs, Rating, State } from 'ts-fsrs';
import type { WordRecall } from './shared-practice-contract';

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

export function wordRecall(card: Card | null, now: Date): WordRecall {
  if (!card || card.state === State.New) return 'new';
  if (card.state === State.Learning) return 'learning';
  if (card.state === State.Relearning) return 'relearning';
  return Math.round(100 * scheduler.get_retrievability(card, now, false));
}
