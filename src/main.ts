import {
  activeWords,
  addWord,
  advanceSession,
  editWord,
  findWord,
  finishSession,
  isRecentWord,
  markAttempt,
  nextScheduledReview,
  removeWord,
  resumeSession,
  setPromptStep,
  startSession,
  undoAttempt,
  type Practice,
  type SessionStartView,
} from './practice';
import { startOfWeek, weeklyReviewAccuracy } from './progress';
import {
  PracticeForbidden,
  SignInRequired,
  readSharedPractice,
  readSharedSessionHistory,
  readSharedWeeklyReviews,
  saveSharedAction,
} from './shared-practice';
import {
  type SharedActionResult,
  type SharedPracticeView,
  type SharedProgressPage,
  type SharedSessionAction,
  type WordAction,
} from './shared-practice-contract';
import { openPracticeDatabase, PracticeChangedError, readPractice, savePractice } from './storage';
import './style.css';

const app = find<HTMLElement>('#app', document);
const header = find<HTMLElement>('.site-header', document);
const navigation = find<HTMLElement>('#app-navigation', header);
const historyDate = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' });
const reviewDate = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });

declare const __SHARED_PRACTICE__: boolean;

type View = SessionStartView | 'session';
type PracticeSource =
  | { local: Practice; shared?: never }
  | { shared: SharedPracticeView; local?: never };

interface SaveOptions {
  viewAfterSave?: View;
  focus?: string;
  retryAction?: 'correct' | 'incorrect' | 'undo';
}

interface WordFields {
  spelling: string;
  promptSentence: string;
}

interface WordDraft extends WordFields {
  editing?: {
    originalSpelling: string;
    revision?: string;
    addDraft: WordFields;
  };
}

const viewButtons: Record<View, HTMLButtonElement> = {
  'word list': find('#nav-words', navigation),
  session: find('#nav-practice', navigation),
  progress: find('#nav-progress', navigation),
};

let database: IDBDatabase;
let saved: Awaited<ReturnType<typeof readPractice>>;
let view: View = 'word list';
let saving = false;
let sharedView: SharedPracticeView | undefined;
let sharedReveal = false;
let sharedSessionStart: SessionStartView = 'word list';
let currentWordDraft: (() => WordDraft) | undefined;
let staleSharedView: SharedPracticeView | undefined;
let pendingSharedSessionAction: SharedSessionAction | undefined;
let refreshing = false;

function find<T extends Element>(selector: string, root: ParentNode = app): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`Missing element ${selector}`);
  return element;
}

function showError(message: string) {
  find('#save-error').textContent = message;
}

function showRetry(existing: HTMLButtonElement | null, retry: () => void) {
  const button = existing ?? document.createElement('button');
  if (!existing) {
    button.id = 'retry-save';
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = 'Retry';
    find('#save-error').after(button);
  }
  button.onclick = () => {
    if (button.isConnected) retry();
  };
  button.disabled = false;
  button.focus();
}

function syncFullscreen() {
  const isFullscreen = document.fullscreenElement === document.documentElement;
  if (isFullscreen && view !== 'session') {
    void document.exitFullscreen().catch(() => showError('Could not exit full screen.'));
  }

  const button = app.querySelector('#fullscreen');
  if (button) button.textContent = isFullscreen ? 'Exit full screen' : 'Full screen';
}

async function toggleFullscreen() {
  try {
    if (document.fullscreenElement === document.documentElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
  } catch {
    showError('Could not change full screen mode.');
  }
}

async function saveAndRender(next: Practice, options: SaveOptions = {}) {
  if (saving || next === saved.practice) return;

  const { viewAfterSave = view, focus = 'h1', retryAction } = options;
  const revision = saved.revision;
  const retryButton = app.querySelector<HTMLButtonElement>('#retry-save');
  if (retryButton) retryButton.disabled = true;
  saving = true;
  try {
    saved = await savePractice(database, revision, next);
  } catch (error) {
    const changedInAnotherTab = error instanceof PracticeChangedError;
    if (retryAction && !changedInAnotherTab) {
      showError(
        retryAction === 'undo'
          ? 'Undo could not be saved.'
          : `The ${retryAction} mark could not be saved.`
      );
      showRetry(retryButton, () => {
        if (saving || saved.revision !== revision) return;
        const now = new Date();
        const pending =
          retryAction === 'undo' ? resumeSession(next, now) : advanceSession(next, now);
        void saveAndRender(pending, options);
      });
    } else {
      showError(
        changedInAnotherTab
          ? 'Practice changed in another tab. Reload this page to continue.'
          : 'Your changes could not be saved. Try again.'
      );
      retryButton?.remove();
    }
    return;
  } finally {
    saving = false;
  }

  view = viewAfterSave;
  render(focus);
}

function openSession() {
  if (saving || view === 'session') return;
  if (__SHARED_PRACTICE__) {
    void openSharedSession(view);
    return;
  }
  const { practice } = saved;
  const now = new Date();
  const next = practice.session ? resumeSession(practice, now) : startSession(practice, now, view);
  if (!next.session) return;

  if (next === practice) {
    view = 'session';
    render('h1');
  } else {
    void saveAndRender(next, { viewAfterSave: 'session' });
  }
}

function openParentView(destination: SessionStartView) {
  if (saving || view === destination) return;
  const leftPendingSessionSave = pendingSharedSessionAction !== undefined;
  pendingSharedSessionAction = undefined;
  view = destination;
  if (staleSharedView) renderSharedPractice(staleSharedView, 'h1');
  else render('h1');
  if (leftPendingSessionSave) void refreshSharedPractice();
}

function resultText(correct: number, total: number) {
  return `${correct} of ${total} correct`;
}

function attemptResultText(attempts: { correct: boolean }[]) {
  const correctCount = attempts.filter((attempt) => attempt.correct).length;
  return resultText(correctCount, attempts.length);
}

function renderSharedPractice(next: SharedPracticeView, focus?: string, wordDraft?: WordDraft) {
  sharedView = next;
  staleSharedView = undefined;
  sharedReveal = false;
  render(focus, wordDraft);
}

function updateSharedSessionControls() {
  const saveLocked = Boolean(pendingSharedSessionAction || staleSharedView);
  for (const button of app.querySelectorAll<HTMLButtonElement>(
    '#correct, #incorrect, #undo, #finish'
  )) {
    button.disabled = saveLocked;
  }
  const reveal = app.querySelector<HTMLButtonElement>('#reveal');
  if (reveal) reveal.disabled = Boolean(pendingSharedSessionAction);
}

function showSharedConflict() {
  showError('Practice changed on another device.');
  updateSharedSessionControls();
  if (app.querySelector('#review-latest-practice')) return;
  const review = document.createElement('button');
  review.id = 'review-latest-practice';
  review.className = 'secondary';
  review.type = 'button';
  review.textContent = 'Review latest practice';
  review.addEventListener('click', () => {
    if (!staleSharedView || saving) return;
    if (!staleSharedView.session) view = 'word list';
    renderSharedPractice(staleSharedView, 'h1');
  });
  find('#save-error').after(review);
}

async function refreshSharedPractice() {
  if (
    !sharedView ||
    saving ||
    refreshing ||
    pendingSharedSessionAction ||
    app.querySelector('#retry-save')
  )
    return;
  const visible = sharedView;
  const pending = staleSharedView;
  refreshing = true;
  try {
    const latest = await readSharedPractice();
    if (
      saving ||
      pendingSharedSessionAction ||
      sharedView !== visible ||
      staleSharedView !== pending ||
      latest.revision === visible.revision
    )
      return;
    if (view === 'session') {
      staleSharedView = latest;
      showSharedConflict();
    } else {
      renderSharedPractice(latest, undefined, currentWordDraft?.());
    }
  } catch (error) {
    if (
      !saving &&
      !pendingSharedSessionAction &&
      sharedView === visible &&
      (error instanceof SignInRequired || error instanceof PracticeForbidden)
    ) {
      showSharedError(error, '');
    }
  } finally {
    refreshing = false;
  }
}

function showSharedError(error: unknown, fallback: string) {
  if (error instanceof SignInRequired) {
    showError('Sign in again to use shared practice.');
  } else if (error instanceof PracticeForbidden) {
    showError('Access to shared practice was denied.');
  } else {
    showError(fallback);
  }
}

async function openSharedSession(startedFrom: SessionStartView) {
  saving = true;
  try {
    const latest = await readSharedPractice();
    const result = await saveSharedAction({
      kind: 'open session',
      id: crypto.randomUUID(),
      revision: latest.revision,
      sessionId: latest.session?.id ?? null,
    });
    if (result.status === 'invalid' || result.status === 'paused') {
      showError(result.message);
      return;
    }
    if (result.view.session) {
      sharedSessionStart = startedFrom;
      view = 'session';
    }
    renderSharedPractice(result.view, view === 'session' ? 'h1' : undefined);
    if (result.status === 'conflict' && !result.view.session) {
      showError('Practice changed on another device. Review the Word list before trying again.');
    }
  } catch (error) {
    showSharedError(error, 'Practice could not be opened. Check your connection and try again.');
  } finally {
    saving = false;
  }
}

async function saveSharedSessionAction(action: SharedSessionAction) {
  if (
    saving ||
    staleSharedView ||
    (pendingSharedSessionAction && pendingSharedSessionAction !== action)
  )
    return;

  const retry = app.querySelector<HTMLButtonElement>('#retry-save');
  const retrying = pendingSharedSessionAction === action;
  pendingSharedSessionAction = action;
  saving = true;
  if (retry) retry.disabled = true;
  app.querySelector('#save-confirmation')?.remove();
  showError('');
  updateSharedSessionControls();

  let result: SharedActionResult;
  try {
    result = await saveSharedAction(action);
  } catch (error) {
    if (error instanceof SignInRequired || error instanceof PracticeForbidden) {
      pendingSharedSessionAction = undefined;
      retry?.remove();
      updateSharedSessionControls();
      showSharedError(error, '');
    } else {
      showError('The practice save could not be confirmed. Retry to check the original save.');
      showRetry(retry, () => void saveSharedSessionAction(action));
    }
    return;
  } finally {
    saving = false;
  }

  pendingSharedSessionAction = undefined;
  retry?.remove();
  if (result.status === 'invalid' || result.status === 'paused') {
    updateSharedSessionControls();
    showError(result.message);
  } else if (result.status === 'conflict') {
    staleSharedView = result.view;
    showSharedConflict();
  } else {
    const focus =
      action.kind === 'finish' &&
      sharedSessionStart === 'progress' &&
      sharedView?.session?.attempts.length
        ? '#session-history-heading'
        : 'h1';
    if (action.kind === 'finish' || !result.view.session) view = sharedSessionStart;
    renderSharedPractice(result.view, focus);
    if (retrying) {
      const status = document.createElement('p');
      status.id = 'save-confirmation';
      status.setAttribute('role', 'status');
      find('#save-error').after(status);
      status.textContent = 'The original save was confirmed.';
    }
  }
}

async function saveSharedWord(action: WordAction, showSpellingError: (message: string) => void) {
  const retry = app.querySelector<HTMLButtonElement>('#retry-save');
  retry?.remove();
  showError('');
  saving = true;
  try {
    const result = await saveSharedAction(action);
    if (result.status === 'invalid') {
      if (action.kind === 'remove word') showError(result.message);
      else showSpellingError(result.message);
    } else if (result.status === 'paused') {
      showError(result.message);
    } else if (result.status === 'conflict') {
      const draft = currentWordDraft?.();
      if (draft?.editing) {
        const { editing } = draft;
        draft.editing = result.view.words.some((word) => word.spelling === editing.originalSpelling)
          ? { ...editing, revision: result.view.revision }
          : undefined;
      }
      renderSharedPractice(result.view, '#spelling', draft);
      showError('Practice changed on another device. Review the Word list before saving again.');
    } else {
      renderSharedPractice(result.view, '#spelling');
    }
  } catch (error) {
    if (error instanceof SignInRequired) {
      showError('Sign in again to save shared practice.');
    } else if (error instanceof PracticeForbidden) {
      showError('Access to save shared practice was denied.');
    } else {
      showError('The Word save could not be confirmed.');
      showRetry(null, () => {
        if (!saving) void saveSharedWord(action, showSpellingError);
      });
    }
  } finally {
    saving = false;
  }
}

function renderWordList(
  { local, shared }: PracticeSource,
  words: Pick<Practice['words'][number], 'spelling' | 'promptSentence' | 'addedAt'>[],
  canPractice: boolean,
  draft?: WordDraft
) {
  const practiceButton = find<HTMLButtonElement>('#practice-button');
  practiceButton.textContent =
    (shared?.session ?? local?.session) ? 'Resume session' : 'Start session';
  practiceButton.disabled = !canPractice;
  practiceButton.addEventListener('click', openSession);

  const spelling = find<HTMLInputElement>('#spelling');
  const spellingError = find('#spelling-error');
  const promptSentence = find<HTMLInputElement>('#prompt-sentence');
  const editTitle = find<HTMLElement>('#edit-title');
  const saveWord = find<HTMLButtonElement>('#save-word');
  const editActions = find<HTMLElement>('#edit-actions');
  let editing = draft?.editing;
  let editButton: HTMLButtonElement | undefined;

  const readFields = () => ({ spelling: spelling.value, promptSentence: promptSentence.value });
  if (shared) currentWordDraft = () => ({ ...readFields(), editing });

  const renderWordForm = (fields: WordFields) => {
    spelling.value = fields.spelling;
    promptSentence.value = fields.promptSentence;
    editTitle.hidden = editActions.hidden = !editing;
    if (editing) editTitle.textContent = `Edit ${editing.originalSpelling}`;
    saveWord.textContent = editing ? 'Save changes' : 'Add word';
  };
  if (draft) renderWordForm(draft);

  const clearSpellingError = () => {
    spellingError.textContent = '';
    spelling.removeAttribute('aria-invalid');
  };

  const clearWordRetry = () => {
    const retry = app.querySelector('#retry-save');
    if (shared && retry) {
      retry.remove();
      showError('');
    }
  };

  const showSpellingError = (message: string) => {
    spellingError.textContent = message;
    spelling.setAttribute('aria-invalid', 'true');
    spelling.focus();
  };

  find('form').addEventListener('submit', (event) => {
    event.preventDefault();
    if (saving) return;
    if (shared) {
      const values = {
        id: crypto.randomUUID(),
        revision: editing?.revision ?? shared.revision,
        ...readFields(),
      };
      const action: WordAction = editing
        ? { kind: 'edit word', originalSpelling: editing.originalSpelling, ...values }
        : { kind: 'add word', ...values };
      void saveSharedWord(action, showSpellingError);
      return;
    }
    try {
      const now = new Date();
      const next = editing
        ? editWord(local, editing.originalSpelling, spelling.value, promptSentence.value, now)
        : addWord(local, spelling.value, promptSentence.value, now);
      void saveAndRender(next, { viewAfterSave: 'word list', focus: '#spelling' });
    } catch (error) {
      showSpellingError((error as Error).message);
    }
  });
  spelling.addEventListener('input', clearSpellingError);
  find('#cancel-edit').addEventListener('click', () => {
    if (saving || !editing) return;
    const { addDraft } = editing;
    editing = undefined;
    renderWordForm(addDraft);
    clearSpellingError();
    clearWordRetry();
    (editButton ?? spelling).focus();
  });
  find('#remove-word').addEventListener('click', () => {
    if (saving || !editing) return;
    if (shared) {
      void saveSharedWord(
        {
          kind: 'remove word',
          id: crypto.randomUUID(),
          revision: editing.revision ?? shared.revision,
          spelling: editing.originalSpelling,
        },
        showSpellingError
      );
      return;
    }
    void saveAndRender(removeWord(local, editing.originalSpelling), {
      viewAfterSave: 'word list',
      focus: '#spelling',
    });
  });

  const lastSession = local?.completedSessions.at(-1);
  const lastResult = shared?.latestSession
    ? resultText(shared.latestSession.correct, shared.latestSession.total)
    : lastSession && attemptResultText(lastSession.attempts);
  if (lastResult) {
    find<HTMLElement>('#last-session').hidden = false;
    find('#last-result').textContent = lastResult;
  }

  if (words.length) {
    const now = new Date();
    find<HTMLElement>('#empty-list').hidden = true;
    const list = find<HTMLUListElement>('#word-list');
    list.hidden = false;
    for (const word of [...words].reverse()) {
      const item = document.createElement('li');
      const details = document.createElement('div');
      const text = document.createElement('strong');
      text.className = 'spelling';
      text.textContent = word.spelling;
      details.append(text);
      if (isRecentWord(word, now)) {
        const label = document.createElement('span');
        label.className = 'recent-word-label';
        label.textContent = 'Last 7 days';
        details.append(' ', label);
      }
      if (word.promptSentence) {
        const clue = document.createElement('p');
        clue.className = 'muted';
        clue.textContent = word.promptSentence;
        details.append(clue);
      }
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'secondary';
      edit.textContent = 'Edit';
      edit.setAttribute('aria-label', `Edit ${word.spelling}`);
      if (editing?.originalSpelling === word.spelling) editButton = edit;
      edit.addEventListener('click', () => {
        if (saving) return;
        editing = {
          originalSpelling: word.spelling,
          revision: shared?.revision,
          addDraft: editing?.addDraft ?? readFields(),
        };
        editButton = edit;
        renderWordForm(word);
        clearSpellingError();
        clearWordRetry();
        spelling.focus();
      });
      item.append(details, edit);
      list.append(item);
    }
  }
}

function createHistoryDate(value: Date, prefix = '') {
  const date = document.createElement('time');
  date.dateTime = value.toISOString();
  date.textContent = prefix + historyDate.format(value);
  return date;
}

function appendWeeklyReviews(weeks: ReturnType<typeof weeklyReviewAccuracy>) {
  find<HTMLElement>('#weekly-reviews').hidden = false;
  const list = find<HTMLOListElement>('#review-weeks');
  for (const { start, correct, total, isCurrentWeek } of weeks) {
    const row = document.createElement('li');
    const details = document.createElement('div');
    details.append(createHistoryDate(start, 'Week of '));
    if (isCurrentWeek) {
      const ongoing = document.createElement('span');
      ongoing.className = 'week-ongoing';
      ongoing.textContent = 'so far';
      details.append(' ', ongoing);
    }
    const counts = document.createElement('p');
    counts.className = 'muted';
    counts.textContent = resultText(correct, total);
    details.append(counts);

    const accuracy = document.createElement('strong');
    accuracy.className = 'review-accuracy';
    accuracy.textContent = `${Math.round((100 * correct) / total)}%`;
    row.append(details, accuracy);
    list.append(row);
  }
}

function appendSessionResults(sessions: { startedAt: Date; result: string }[]) {
  if (!sessions.length) return;

  const history = find<HTMLOListElement>('#session-history');
  history.hidden = false;
  find<HTMLElement>('#no-completed-sessions').hidden = true;
  for (const { startedAt, result } of sessions) {
    const row = document.createElement('li');
    const counts = document.createElement('strong');
    counts.textContent = result;
    row.append(createHistoryDate(startedAt), counts);
    history.append(row);
  }
}

function renderProgress(practice: Practice) {
  const weeks = weeklyReviewAccuracy(practice, new Date());
  if (weeks.length >= 2) appendWeeklyReviews(weeks);
  const sessions = [...practice.completedSessions]
    .reverse()
    .sort((first, second) => second.startedAt.getTime() - first.startedAt.getTime());
  appendSessionResults(
    sessions.map(({ startedAt, attempts }) => ({ startedAt, result: attemptResultText(attempts) }))
  );
}

function loadProgressPages<Item>(
  older: HTMLButtonElement,
  readPage: (before: string | null) => Promise<SharedProgressPage<Item>>,
  display: (items: Item[], firstPage: boolean) => void
) {
  let nextBefore: string | null = null;
  const load = async () => {
    older.disabled = true;
    try {
      const result = await readPage(nextBefore);
      if (!older.isConnected) return;
      display(result.items, nextBefore === null);
      nextBefore = result.nextBefore;
      older.hidden = nextBefore === null;
    } catch (error) {
      if (older.isConnected) showSharedError(error, 'Progress could not be loaded.');
    } finally {
      older.disabled = false;
    }
  };
  older.addEventListener('click', () => {
    showError('');
    void load();
  });
  return load();
}

function renderSharedProgress() {
  const status = find<HTMLElement>('#progress-loading');
  const empty = find<HTMLElement>('#no-completed-sessions');
  status.hidden = false;
  empty.hidden = true;
  const sessions = loadProgressPages(find('#older-sessions'), readSharedSessionHistory, (items) => {
    empty.hidden = items.length > 0;
    appendSessionResults(
      items.map(({ startedAt, correct, total }) => ({
        startedAt: new Date(startedAt),
        result: resultText(correct, total),
      }))
    );
  });
  const reviews = loadProgressPages(
    find('#older-review-weeks'),
    readSharedWeeklyReviews,
    (items, firstPage) => {
      if (firstPage && items.length < 2) return;
      const current = startOfWeek(new Date()).toISOString();
      appendWeeklyReviews(
        items.map(({ start, correct, total }) => ({
          start: new Date(start),
          correct,
          total,
          isCurrentWeek: start === current,
        }))
      );
    }
  );
  void Promise.all([sessions, reviews]).then(() => {
    status.hidden = true;
  });
}

function renderSession(
  { local, shared }: PracticeSource,
  session: NonNullable<Practice['session'] | SharedPracticeView['session']>
) {
  const sharedSession = shared?.session;
  const sharedRevision = shared?.revision;
  const finish = find<HTMLButtonElement>('#finish');
  finish.addEventListener('click', () => {
    if (sharedSession && sharedRevision) {
      void saveSharedSessionAction({
        kind: 'finish',
        id: crypto.randomUUID(),
        revision: sharedRevision,
        sessionId: sharedSession.id,
      });
      return;
    }
    if (!local?.session) return;
    const destination = local.session.startedFrom ?? 'word list';
    const focus =
      destination === 'progress' && session.attempts.length ? '#session-history-heading' : 'h1';
    void saveAndRender(finishSession(local), { viewAfterSave: destination, focus });
  });

  const fullscreen = find<HTMLButtonElement>('#fullscreen');
  if (
    document.fullscreenEnabled &&
    typeof document.documentElement.requestFullscreen === 'function'
  ) {
    fullscreen.hidden = false;
    fullscreen.addEventListener('click', toggleFullscreen);
  }

  const undo = find<HTMLButtonElement>('#undo');
  const undoAttemptId = sharedSession?.undoAttemptId;
  if (sharedSession && sharedRevision && undoAttemptId) {
    undo.hidden = false;
    undo.addEventListener(
      'click',
      () =>
        void saveSharedSessionAction({
          kind: 'undo',
          id: crypto.randomUUID(),
          revision: sharedRevision,
          sessionId: sharedSession.id,
          attemptId: undoAttemptId,
        })
    );
  } else if (local?.session?.undo) {
    undo.hidden = false;
    undo.addEventListener(
      'click',
      () => void saveAndRender(undoAttempt(local, new Date()), { retryAction: 'undo' })
    );
  }

  const heading = find<HTMLElement>('#practice-word');
  const stage = find<HTMLElement>('#practice-stage');
  const detail = find<HTMLElement>('#practice-detail');
  if (session.step.name === 'caught up') {
    stage.textContent = 'Practice';
    heading.textContent = 'All caught up';
    if (session.attempts.length) {
      detail.textContent = attemptResultText(session.attempts);
      detail.hidden = false;
    }
    const due = shared
      ? shared.nextReviewAt && new Date(shared.nextReviewAt)
      : nextScheduledReview(local, new Date());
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
  stage.textContent = 'Read aloud';
  const word = shared
    ? shared.words.find((word) => word.spelling === spelling)
    : findWord(local, spelling);
  if (word?.promptSentence) {
    detail.textContent = word.promptSentence;
    detail.hidden = false;
  }
  find<HTMLElement>('#practice-actions').hidden = false;
  find('#reveal').addEventListener('click', () => {
    if (saving) return;
    if (shared) {
      sharedReveal = true;
      render();
    } else {
      void saveAndRender(setPromptStep(local, 'reveal'));
    }
  });
  for (const outcome of ['correct', 'incorrect'] as const) {
    find(`#${outcome}`).addEventListener('click', () => {
      if (sharedSession && sharedRevision) {
        void saveSharedSessionAction({
          kind: 'mark',
          id: crypto.randomUUID(),
          revision: sharedRevision,
          sessionId: sharedSession.id,
          spelling,
          outcome,
        });
      } else if (local) {
        void saveAndRender(markAttempt(local, outcome, new Date()), { retryAction: outcome });
      }
    });
  }
}

function renderReveal({ local, shared }: PracticeSource, spelling: string) {
  const button = find<HTMLButtonElement>('#return-to-prompt');
  button.textContent = spelling;
  const returnToPrompt = () => {
    if (shared) {
      sharedReveal = false;
      render('#reveal');
    } else {
      void saveAndRender(setPromptStep(local, 'prompt'), {
        viewAfterSave: 'session',
        focus: '#reveal',
      });
    }
  };
  button.addEventListener('click', returnToPrompt);
  button.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') returnToPrompt();
  });
  button.focus({ preventScroll: true });
}

function mountView(templateId: string) {
  const template = find<HTMLTemplateElement>(templateId, document);
  const error = document.createElement('p');
  error.id = 'save-error';
  error.className = 'error';
  error.setAttribute('role', 'alert');
  app.replaceChildren(template.content.cloneNode(true), error);
}

function render(focus?: string, wordDraft?: WordDraft) {
  currentWordDraft = undefined;
  const source: PracticeSource = sharedView ? { shared: sharedView } : { local: saved.practice };
  const practiceSession = source.shared ? source.shared.session : source.local.session;
  const session = view === 'session' ? practiceSession : null;
  const step = session?.step;
  const reveal =
    step && step.name !== 'caught up' && (sharedReveal || step.name === 'reveal') ? step : null;
  const words = source.shared
    ? source.shared.words.map(({ spelling, promptSentence, addedAt }) => ({
        spelling,
        promptSentence,
        addedAt: new Date(addedAt),
      }))
    : activeWords(source.local);
  const canPractice = Boolean(practiceSession) || words.length > 0;
  header.hidden = Boolean(reveal);
  navigation.hidden = false;
  viewButtons.session.disabled = !canPractice;
  for (const [destination, button] of Object.entries(viewButtons)) {
    if (view === destination) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  app.classList.toggle('reveal-screen', Boolean(reveal));

  if (reveal) {
    mountView('#reveal-view');
    renderReveal(source, reveal.spelling);
    if (staleSharedView) showSharedConflict();
    return;
  }
  if (session) {
    mountView('#session-view');
    renderSession(source, session);
  } else if (view === 'progress') {
    mountView('#progress-view');
    if (source.shared) renderSharedProgress();
    else renderProgress(source.local);
  } else {
    mountView('#word-list-view');
    renderWordList(source, words, canPractice, wordDraft);
  }
  syncFullscreen();
  if (staleSharedView) showSharedConflict();
  if (focus) find<HTMLElement>(focus).focus();
}

async function start() {
  try {
    if (__SHARED_PRACTICE__) {
      renderSharedPractice(await readSharedPractice());
      return;
    }
    database = await openPracticeDatabase();
    saved = await readPractice(database);
    render();
  } catch (error) {
    const message = document.createElement('p');
    message.setAttribute('role', 'alert');
    if (!__SHARED_PRACTICE__) {
      message.textContent =
        'Practice could not be loaded. Check that browser storage is available and reload the page.';
    } else if (error instanceof SignInRequired) {
      message.textContent = 'Sign in again to view shared practice.';
    } else if (error instanceof PracticeForbidden) {
      message.textContent = 'Access to shared practice was denied.';
    } else {
      message.textContent =
        'Shared practice could not be loaded. Check your connection and reload the page.';
    }
    app.replaceChildren(message);
  }
}

document.addEventListener('fullscreenchange', syncFullscreen);
if (__SHARED_PRACTICE__) {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void refreshSharedPractice();
  });
  window.addEventListener('focus', () => void refreshSharedPractice());
}
viewButtons['word list'].addEventListener('click', () => openParentView('word list'));
viewButtons.session.addEventListener('click', openSession);
viewButtons.progress.addEventListener('click', () => openParentView('progress'));
void start();
