import type { Practice } from './practice';

const storeName = 'practice';
const recordKey = 'current';

interface SavedPractice {
  revision: number;
  practice: Practice;
}

const emptyPractice: SavedPractice = {
  revision: 0,
  practice: { words: [], session: null, completedSessions: [] },
};

export class PracticeChangedError extends Error {}

export function openPracticeDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('spelling-flashcards', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function readPractice(database: IDBDatabase): Promise<SavedPractice> {
  return new Promise((resolve, reject) => {
    const request = database.transaction(storeName).objectStore(storeName).get(recordKey);
    request.onsuccess = () => resolve(request.result ?? emptyPractice);
    request.onerror = () => reject(request.error);
  });
}

export function savePractice(
  database: IDBDatabase,
  revision: number,
  practice: Practice
): Promise<SavedPractice> {
  return new Promise((resolve, reject) => {
    const next = { revision: revision + 1, practice };
    const transaction = database.transaction(storeName, 'readwrite');
    const store = transaction.objectStore(storeName);
    let changedInAnotherTab = false;

    const request = store.get(recordKey);
    request.onsuccess = () => {
      const saved: SavedPractice = request.result ?? emptyPractice;
      if (saved.revision !== revision) {
        changedInAnotherTab = true;
        transaction.abort();
        return;
      }
      store.put(next, recordKey);
    };

    transaction.oncomplete = () => resolve(next);
    transaction.onabort = () =>
      reject(changedInAnotherTab ? new PracticeChangedError() : transaction.error);
  });
}
