/**
 * Session history tracker (brief §7): IndexedDB, this origin only. Never
 * sent to the backend. Plain IndexedDB, no library.
 */
export interface TrackerRow {
  key: string; // conversation id + role id
  company: string;
  title: string;
  url: string;
  status: string;
  updated: number;
}

const DB = 'jobstead';
const STORE = 'tracker';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'key' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function allRows(): Promise<TrackerRow[]> {
  try {
    const db = await open();
    return await new Promise((resolve, reject) => {
      const r = db.transaction(STORE).objectStore(STORE).getAll();
      r.onsuccess = () => resolve((r.result as TrackerRow[]).sort((a, b) => b.updated - a.updated));
      r.onerror = () => reject(r.error);
    });
  } catch {
    return [];
  }
}

export async function putRow(row: TrackerRow): Promise<void> {
  try {
    const db = await open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(row);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    /* tracker is optional: never break the page */
  }
}
