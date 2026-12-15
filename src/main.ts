import {
  PracticeForbidden,
  SignInRequired,
  readSharedTurn,
  readSharedWords,
  saveSharedMark,
  saveSharedWord,
} from './shared-practice';
import type {
  PracticeAction,
  SharedTurn,
  SharedWord,
  SharedWords,
  WordAction,
} from './shared-practice-contract';
import './style.css';

const app = document.querySelector<HTMLElement>('#app')!;
const header = document.querySelector<HTMLElement>('.site-header')!;
const navigation = header.querySelector<HTMLElement>('#app-navigation')!;
const reviewDate = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });

const navigationButtons = {
  words: navigation.querySelector<HTMLButtonElement>('#nav-words')!,
  practice: navigation.querySelector<HTMLButtonElement>('#nav-practice')!,
};

let view: keyof typeof navigationButtons = 'words';
let busy = false;
let reviewTimer: ReturnType<typeof setTimeout> | undefined;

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

function showReviewStatus(nextReviewAt: string | null) {
  clearTimeout(reviewTimer);
  const status = find('#review-status', header);
  const remaining = nextReviewAt ? Date.parse(nextReviewAt) - Date.now() : 0;
  status.hidden = remaining <= 0;
  if (nextReviewAt && remaining > 0) {
    const time = find<HTMLTimeElement>('time', status);
    time.dateTime = nextReviewAt;
    time.textContent = reviewDate.format(new Date(nextReviewAt));
    reviewTimer = setTimeout(
      () => showReviewStatus(nextReviewAt),
      Math.min(remaining, 2_147_483_647)
    );
  }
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
  showReviewStatus(data.nextReviewAt);
  const practice = find<HTMLButtonElement>('#practice-button');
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
    const memory = document.createElement('p');
    memory.className = 'word-memory';
    memory.textContent = word.recall === null ? 'New word' : `Estimated recall ${word.recall}%`;
    details.append(memory);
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
  mount('#practice-view');
  showReviewStatus(turn.nextReviewAt);
  const heading = find('#practice-word');
  const stage = find('#practice-stage');
  const { prompt } = turn;
  heading.textContent = prompt?.spelling ?? 'No words yet';
  stage.textContent = prompt ? 'Read aloud' : 'Practice';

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
          showError('Practice changed on another device. The latest prompt is shown.');
        }
      } catch (error) {
        const message = 'The save could not be confirmed.';
        try {
          renderTurn(await readSharedTurn());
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
        })
      );
    }
  } else {
    const detail = find('#practice-detail');
    detail.textContent = 'Add a word to start practising.';
    detail.hidden = false;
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

async function loadTurn() {
  try {
    renderTurn(await readSharedTurn());
  } catch (error) {
    showError(errorMessage(error, 'Practice could not be loaded. Try opening it again.'));
  }
}

function open(destination: keyof typeof navigationButtons) {
  void run(async () => {
    view = destination;
    if (view !== 'practice' && document.fullscreenElement) {
      await document.exitFullscreen().catch(() => {});
    }
    showReviewStatus(null);
    if (view === 'practice') {
      mount('#practice-view');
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
open('words');
