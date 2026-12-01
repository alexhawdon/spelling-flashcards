import {
  addWord, finishSession, markAttempt, nextScheduledReview, revealSpelling, startSession,
  undoAttempt, type Practice,
} from './practice';
import { openPracticeDatabase, PracticeChangedError, readPractice, savePractice } from './storage';
import './style.css';

const app = find<HTMLElement>('#app', document);
const reviewDate = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });

let database: IDBDatabase;
let saved: Awaited<ReturnType<typeof readPractice>>;
let inSession = false;
let saving = false;

function find<T extends Element>(selector: string, root: ParentNode = app): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`Missing element ${selector}`);
  return element;
}

function showError(message: string) {
  find('#save-error').textContent = message;
}

async function update(next: Practice, showSession: boolean, focus = 'h1') {
  if (saving || next === saved.practice) return;

  saving = true;
  try {
    saved = await savePractice(database, saved.revision, next);
  } catch (error) {
    showError(error instanceof PracticeChangedError
      ? 'Practice changed in another tab. Reload this page to continue.'
      : 'Your changes could not be saved. Try again.');
    return;
  } finally {
    saving = false;
  }

  inSession = showSession;
  render(focus);
}

function resultText(attempts: { correct: boolean }[]) {
  const correctCount = attempts.filter(attempt => attempt.correct).length;
  return `${correctCount} of ${attempts.length} correct`;
}

function renderWordList(practice: Practice) {
  const practiceButton = find<HTMLButtonElement>('#practice-button');
  practiceButton.textContent = practice.session ? 'Resume session' : 'Start session';
  practiceButton.disabled = !practice.session && !practice.words.length;
  practiceButton.addEventListener('click', () => {
    if (saving) return;
    if (practice.session) {
      inSession = true;
      render('h1');
    } else {
      void update(startSession(practice, new Date()), true);
    }
  });

  const spelling = find<HTMLInputElement>('#spelling');
  const spellingError = find('#spelling-error');
  const promptSentence = find<HTMLInputElement>('#prompt-sentence');
  find('form').addEventListener('submit', event => {
    event.preventDefault();
    try {
      const next = addWord(practice, spelling.value, promptSentence.value);
      void update(next, false, '#spelling');
    } catch (error) {
      spellingError.textContent = (error as Error).message;
      spelling.setAttribute('aria-invalid', 'true');
      spelling.focus();
    }
  });
  spelling.addEventListener('input', () => {
    spellingError.textContent = '';
    spelling.removeAttribute('aria-invalid');
  });

  const lastSession = practice.completedSessions.at(-1);
  if (lastSession) {
    find<HTMLElement>('#last-session').hidden = false;
    find('#last-result').textContent = resultText(lastSession.attempts);
  }

  if (practice.words.length) {
    find<HTMLElement>('#empty-list').hidden = true;
    const list = find<HTMLUListElement>('#word-list');
    list.hidden = false;
    for (const word of practice.words) {
      const item = document.createElement('li');
      const text = document.createElement('strong');
      text.className = 'spelling';
      text.textContent = word.spelling;
      item.append(text);
      if (word.promptSentence) {
        const clue = document.createElement('p');
        clue.className = 'muted';
        clue.textContent = word.promptSentence;
        item.append(clue);
      }
      list.append(item);
    }
  }
}

function renderSession(practice: Practice, session: NonNullable<Practice['session']>) {
  find('#finish').addEventListener('click', () => void update(finishSession(practice), false));
  const undo = find<HTMLButtonElement>('#undo');
  if (session.undo) {
    undo.hidden = false;
    undo.addEventListener('click', () => void update(undoAttempt(practice), true));
  }

  const heading = find<HTMLElement>('#practice-word');
  const stage = find<HTMLElement>('#practice-stage');
  const detail = find<HTMLElement>('#practice-detail');
  if (session.step.name === 'caught up') {
    stage.textContent = 'Practice';
    heading.textContent = 'All caught up';
    if (session.attempts.length) {
      detail.textContent = resultText(session.attempts);
      detail.hidden = false;
    }
    const due = nextScheduledReview(practice, new Date());
    if (due) {
      const time = find<HTMLTimeElement>('#next-review time');
      time.dateTime = due.toISOString();
      time.textContent = reviewDate.format(due);
      find<HTMLElement>('#next-review').hidden = false;
    }
    return;
  }

  const { spelling } = session.step;
  heading.textContent = spelling;
  if (session.step.name === 'prompt') {
    stage.textContent = 'Read aloud';
    const word = practice.words.find(word => word.spelling === spelling);
    if (word?.promptSentence) {
      detail.textContent = word.promptSentence;
      detail.hidden = false;
    }
    const reveal = find<HTMLButtonElement>('#reveal');
    reveal.hidden = false;
    reveal.addEventListener('click', () => void update(revealSpelling(practice), true));
    return;
  }

  stage.textContent = 'Check the spelling';
  heading.classList.add('revealed');
  find<HTMLElement>('#marks').hidden = false;
  find('#correct').addEventListener('click', () => void update(markAttempt(practice, true, new Date()), true));
  find('#incorrect').addEventListener('click', () => void update(markAttempt(practice, false, new Date()), true));
}

function render(focus?: string) {
  const { practice } = saved;
  const session = inSession ? practice.session : null;
  const template = find<HTMLTemplateElement>(session ? '#session-view' : '#word-list-view', document);
  const error = document.createElement('p');
  error.id = 'save-error';
  error.className = 'error';
  error.setAttribute('role', 'alert');
  app.replaceChildren(template.content.cloneNode(true), error);
  if (session) renderSession(practice, session);
  else renderWordList(practice);
  if (focus) find<HTMLElement>(focus).focus();
}

async function start() {
  try {
    database = await openPracticeDatabase();
    saved = await readPractice(database);
    render();
  } catch {
    const message = document.createElement('p');
    message.setAttribute('role', 'alert');
    message.textContent = 'Practice could not be loaded. Check that browser storage is available and reload the page.';
    app.replaceChildren(message);
  }
}

void start();
