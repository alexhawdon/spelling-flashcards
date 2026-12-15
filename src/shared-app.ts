import { startOfWeek } from './progress';
import {
  PracticeForbidden,
  SignInRequired,
  readSharedTurn,
  readSharedWeeklyReviews,
  readSharedWords,
  saveSharedMark,
  saveSharedWord,
} from './shared-practice';
import type {
  PracticeAction,
  SharedReviewWeek,
  SharedTurn,
  SharedWord,
  SharedWords,
  WordAction,
} from './shared-practice-contract';

const app = document.querySelector<HTMLElement>('#app')!;
const header = document.querySelector<HTMLElement>('.site-header')!;
const navigation = header.querySelector<HTMLElement>('#app-navigation')!;
const reviewDate = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
const weekDate = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' });

const navigationButtons = {
  words: navigation.querySelector<HTMLButtonElement>('#nav-words')!,
  practice: navigation.querySelector<HTMLButtonElement>('#nav-practice')!,
  progress: navigation.querySelector<HTMLButtonElement>('#nav-progress')!,
};

let view: keyof typeof navigationButtons = 'words';
let busy = false;
let keepPractising = false;

function find<T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = app) {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`Missing element ${selector}`);
  return element;
}

function showError(message: string) {
  find('#save-error').textContent = message;
}

function errorMessage(error: unknown, fallback: string) {
  if (error instanceof SignInRequired) return 'Sign in again to use shared practice.';
  if (error instanceof PracticeForbidden) return 'Access to shared practice was denied.';
  return fallback;
}

function mount(templateId: string) {
  const template = find<HTMLTemplateElement>(templateId, document);
  const error = document.createElement('p');
  error.id = 'save-error';
  error.className = 'error';
  error.setAttribute('role', 'alert');
  app.classList.remove('reveal-screen');
  header.hidden = false;
  navigation.hidden = false;
  for (const [name, button] of Object.entries(navigationButtons)) {
    if (name === view) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  app.replaceChildren(template.content.cloneNode(true), error);
}

async function run(task: () => Promise<void>) {
  if (busy) return;
  busy = true;
  const controls = Array.from(
    app.querySelectorAll<HTMLInputElement | HTMLButtonElement>('button, input')
  ).filter((element) => !element.disabled);
  for (const element of controls) element.disabled = true;
  try {
    await task();
  } finally {
    busy = false;
    for (const element of controls) element.disabled = false;
  }
}

function renderWords(data: SharedWords, draft?: SharedWord, focus = '#spelling') {
  mount('#word-list-view');
  find('#last-session').remove();
  find('#edit-title').remove();
  find('#edit-actions').remove();
  const practice = find<HTMLButtonElement>('#practice-button');
  practice.textContent = 'Practise';
  practice.addEventListener('click', () => open('practice'));

  const spelling = find<HTMLInputElement>('#spelling');
  const sentence = find<HTMLInputElement>('#prompt-sentence');
  const wordError = find('#spelling-error');
  if (draft) {
    spelling.value = draft.spelling;
    sentence.value = draft.promptSentence;
  }
  const readDraft = () => ({ spelling: spelling.value, promptSentence: sentence.value });
  const save = (action: WordAction) =>
    void run(async () => {
      showError('');
      const draft = readDraft();
      try {
        const result = await saveSharedWord(action);
        if (result.status === 'invalid') {
          wordError.textContent = result.message;
          spelling.setAttribute('aria-invalid', 'true');
          spelling.disabled = false;
          spelling.focus();
          return;
        }
        const keepDraft = result.status === 'conflict' || action.kind === 'delete word';
        renderWords(result.view, keepDraft ? draft : undefined);
        if (result.status === 'conflict') {
          showError(
            'Practice changed on another device. Review the word list before trying again.'
          );
        }
      } catch (error) {
        const message = 'The save could not be confirmed.';
        try {
          renderWords(await readSharedWords(), draft);
          showError(`${message} Review the word list before trying again.`);
        } catch {
          showError(
            errorMessage(error, `${message} Reopen the word list to check what was saved.`)
          );
        }
      }
    });

  find('form').addEventListener('submit', (event) => {
    event.preventDefault();
    save({ kind: 'add word', revision: data.revision, ...readDraft() });
  });
  spelling.addEventListener('input', () => {
    wordError.textContent = '';
    spelling.removeAttribute('aria-invalid');
  });

  const list = find('#word-list');
  list.hidden = data.words.length === 0;
  find('#empty-list').hidden = data.words.length > 0;
  for (const word of data.words) {
    const row = document.createElement('li');
    const details = document.createElement('div');
    const name = document.createElement('strong');
    name.className = 'spelling';
    name.textContent = word.spelling;
    details.append(name);
    if (word.promptSentence) {
      const prompt = document.createElement('p');
      prompt.className = 'muted';
      prompt.textContent = word.promptSentence;
      details.append(prompt);
    }
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'secondary remove-word';
    remove.textContent = 'Delete';
    remove.setAttribute('aria-label', `Delete ${word.spelling}`);
    remove.addEventListener('click', () =>
      save({ kind: 'delete word', revision: data.revision, spelling: word.spelling })
    );
    row.append(details, remove);
    list.append(row);
  }
  find(focus).focus();
}

function updateFullscreenLabel() {
  const button = app.querySelector('#fullscreen');
  if (button) button.textContent = document.fullscreenElement ? 'Exit full screen' : 'Full screen';
}

function renderTurn(turn: SharedTurn, focus = 'h1') {
  mount('#session-view');
  find('#finish').remove();
  const heading = find('#practice-word');
  const stage = find('#practice-stage');
  const { prompt } = turn;
  heading.textContent = prompt?.spelling ?? (turn.nextReviewAt ? 'All caught up' : 'No words yet');
  stage.textContent = 'Practice';
  if (prompt) stage.textContent = turn.nextReviewAt ? 'All caught up · Early review' : 'Read aloud';

  const save = (action: PracticeAction) =>
    void run(async () => {
      showError('');
      try {
        const result = await saveSharedMark(action);
        if (result.status === 'invalid') {
          showError(result.message);
          return;
        }
        renderTurn(result.view);
        if (result.status === 'conflict') {
          keepPractising = false;
          showError('Practice changed on another device. The latest prompt is shown.');
        }
      } catch (error) {
        const message = 'The save could not be confirmed.';
        try {
          renderTurn(await readSharedTurn(keepPractising));
          showError(`${message} The latest practice is shown.`);
        } catch {
          showError(errorMessage(error, `${message} Reopen Practice to check what was saved.`));
        }
      }
    });

  if (prompt) {
    const detail = find('#practice-detail');
    if (prompt.promptSentence) {
      detail.textContent = prompt.promptSentence;
      detail.hidden = false;
    }
    find('#practice-actions').hidden = false;
    find('#reveal').addEventListener('click', () => renderReveal(turn, prompt));
    for (const outcome of ['correct', 'incorrect'] as const) {
      find(`#${outcome}`).addEventListener('click', () =>
        save({
          kind: 'mark',
          revision: turn.revision,
          spelling: prompt.spelling,
          outcome,
          early: keepPractising,
        })
      );
    }
  } else if (turn.nextReviewAt) {
    const keep = find('#keep-practising');
    keep.hidden = false;
    keep.addEventListener('click', () => void run(() => loadTurn(true)));
  } else {
    const detail = find('#practice-detail');
    detail.textContent = 'Add a word to start practising.';
    detail.hidden = false;
  }

  if (turn.nextReviewAt) {
    const nextReview = find('#next-review');
    const time = find<HTMLTimeElement>('time', nextReview);
    time.dateTime = turn.nextReviewAt;
    time.textContent = reviewDate.format(new Date(turn.nextReviewAt));
    nextReview.hidden = false;
  }

  const undo = find('#undo');
  undo.hidden = !turn.canUndo;
  undo.addEventListener('click', () => save({ kind: 'undo', revision: turn.revision }));

  const fullscreen = find('#fullscreen');
  if (document.fullscreenEnabled) {
    fullscreen.hidden = false;
    fullscreen.addEventListener('click', async () => {
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      } catch {
        showError('Could not change full screen mode.');
      }
    });
    updateFullscreenLabel();
  }
  find(focus).focus();
}

function renderReveal(turn: SharedTurn, prompt: SharedWord) {
  mount('#reveal-view');
  app.classList.add('reveal-screen');
  header.hidden = true;
  const button = find<HTMLButtonElement>('#return-to-prompt');
  button.textContent = prompt.spelling;
  const back = () => renderTurn(turn, '#reveal');
  button.addEventListener('click', back);
  button.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') back();
  });
  button.focus({ preventScroll: true });
}

async function loadTurn(early = false) {
  try {
    const turn = await readSharedTurn(early);
    keepPractising = early;
    renderTurn(turn);
  } catch (error) {
    showError(errorMessage(error, 'Practice could not be loaded. Try opening it again.'));
  }
}

function appendReviews(weeks: SharedReviewWeek[]) {
  const currentWeek = startOfWeek(new Date()).toISOString();
  const list = find('#review-weeks');
  for (const { start, correct, total } of weeks) {
    const row = document.createElement('li');
    const details = document.createElement('div');
    const time = document.createElement('time');
    time.dateTime = start;
    time.textContent = `Week of ${weekDate.format(new Date(start))}`;
    details.append(time);
    if (start === currentWeek) {
      const ongoing = document.createElement('span');
      ongoing.className = 'week-ongoing';
      ongoing.textContent = 'so far';
      details.append(' ', ongoing);
    }
    const counts = document.createElement('p');
    counts.className = 'muted';
    counts.textContent = `${correct} of ${total} correct`;
    details.append(counts);
    const accuracy = document.createElement('strong');
    accuracy.className = 'review-accuracy';
    accuracy.textContent = `${Math.round((100 * correct) / total)}%`;
    row.append(details, accuracy);
    list.append(row);
  }
}

async function loadProgress() {
  mount('#progress-view');
  find('#session-history-panel').remove();
  find('h1').focus();
  const status = find('#progress-loading');
  const older = find('#older-review-weeks');
  let nextBefore: string | null = null;
  const load = async () => {
    status.hidden = false;
    showError('');
    try {
      const result = await readSharedWeeklyReviews(nextBefore);
      if (!nextBefore) {
        find('#empty-reviews').hidden = result.items.length > 0;
        find('#weekly-reviews').hidden = result.items.length === 0;
      }
      appendReviews(result.items);
      nextBefore = result.nextBefore;
      older.hidden = nextBefore === null;
    } catch (error) {
      showError(errorMessage(error, 'Progress could not be loaded.'));
    } finally {
      status.hidden = true;
    }
  };
  older.addEventListener('click', () => void run(load));
  await load();
}

function open(destination: keyof typeof navigationButtons) {
  void run(async () => {
    view = destination;
    if (view !== 'practice' && document.fullscreenElement) {
      await document.exitFullscreen().catch(() => {});
    }
    if (view === 'progress') return loadProgress();
    if (view === 'practice') {
      mount('#session-view');
      find('#finish').remove();
      find('#practice-word').textContent = 'Loading practice…';
      return loadTurn();
    }

    mount('#word-list-view');
    find('#empty-list').hidden = true;
    find('form').hidden = true;
    find('#practice-button').hidden = true;
    try {
      renderWords(await readSharedWords(), undefined, 'h1');
    } catch (error) {
      showError(errorMessage(error, 'The word list could not be loaded. Try opening it again.'));
    }
  });
}

document.addEventListener('fullscreenchange', updateFullscreenLabel);
navigationButtons.words.addEventListener('click', () => open('words'));
navigationButtons.practice.addEventListener('click', () => open('practice'));
navigationButtons.progress.addEventListener('click', () => open('progress'));
open('words');
