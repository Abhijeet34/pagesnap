// Shots travel from the service worker to the viewer through IndexedDB because
// a full-page PNG easily exceeds chrome.storage.session's 10 MB quota.
const DB = 'pagesnap';
const STORE = 'shots';
// What was drawn on each shot, apart from it so saving a mark never rewrites
// the image.
const MARKS = 'marks';
const KEEP_MS = 24 * 60 * 60 * 1000;
const KEEP_COUNT = 20;
export const PRUNE_ALARM = 'prune';

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 3);
    req.onupgradeneeded = () => {
      const db = req.result;
      const store = db.objectStoreNames.contains(STORE) ? req.transaction.objectStore(STORE) : db.createObjectStore(STORE);
      // Lets pruning find old shots by key without loading their images.
      if (!store.indexNames.contains('created')) store.createIndex('created', 'created');
      if (!db.objectStoreNames.contains(MARKS)) db.createObjectStore(MARKS);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx(db, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction([STORE, MARKS], mode);
    const request = fn(t.objectStore(STORE), t.objectStore(MARKS));
    t.oncomplete = () => resolve(request.result);
    // Every failure ends here, with its cause; an error event comes before it.
    t.onabort = () => reject(t.error || new Error('Could not store the screenshot (storage full?).'));
  });
}

async function withDb(fn) {
  const db = await open();
  try {
    return await fn(db);
  } finally {
    db.close();
  }
}

export function putShot(blob, meta) {
  return withDb(async (db) => {
    const id = crypto.randomUUID();
    // First, so what has expired makes room.
    await prune(db);
    await tx(db, 'readwrite', (store) => store.put({ blob, ...meta, created: Date.now() }, id));
    await prune(db);
    return id;
  });
}

// Screenshots can hold sensitive pages, so old ones go: anything past a day,
// and anything beyond the newest few.
// In one transaction, so two captures ending together agree on what is left.
async function prune(db) {
  const cutoff = Date.now() - KEEP_MS;
  let kept = 0;
  let oldest;
  await tx(db, 'readwrite', (store, marks) => {
    const newestFirst = store.index('created').openKeyCursor(null, 'prev');
    newestFirst.onsuccess = () => {
      const shot = newestFirst.result;
      if (!shot) return;
      if (kept < KEEP_COUNT && shot.key >= cutoff) {
        kept++;
        oldest = shot.key;
      } else {
        store.delete(shot.primaryKey);
        marks.delete(shot.primaryKey);
      }
      shot.continue();
    };
    return newestFirst;
  });
  // Wakes the service worker when the oldest shot left is due.
  if (kept) await chrome.alarms.create(PRUNE_ALARM, { when: oldest + KEEP_MS + 1000 });
}

export const pruneShots = () => withDb(prune);

export function getShot(id) {
  return withDb(async (db) => {
    // Both at once: were the shot deleted in between, it would look unmarked.
    let drawn;
    const shot = await tx(db, 'readonly', (store, marks) => {
      drawn = marks.get(id);
      return store.get(id);
    });
    if (!shot || shot.created < Date.now() - KEEP_MS) return undefined;
    return { ...shot, marks: drawn.result ?? [] };
  });
}

export function putMarks(id, list) {
  return withDb((db) => tx(db, 'readwrite', (store, marks) => {
    const found = store.count(id);
    found.onsuccess = () => {
      if (found.result) marks.put(list, id);
      // The shot has gone, and nothing would ever delete its marks.
      else marks.transaction.abort();
    };
    return found;
  }));
}

// Two captures on one tab would scroll it against each other, whichever of the
// extension's pages runs them. `job` gets null when there is one already; the
// browser lets go by itself if a holder dies.
export const holdTab = (tabId, job) => navigator.locks.request(`tab:${tabId}`, { ifAvailable: true }, job);

// Area selection is armed by the popup or a shortcut and consumed by the one
// selection that follows. chrome.storage.session is out of reach of content
// scripts by default, so a page cannot arm a capture of itself.
const AREA_TTL_MS = 5 * 60 * 1000;

export function armArea(tabId) {
  return chrome.storage.session.set({ [`area:${tabId}`]: Date.now() });
}

export async function takeArea(tabId) {
  const key = `area:${tabId}`;
  const { [key]: armed } = await chrome.storage.session.get(key);
  await chrome.storage.session.remove(key);
  return typeof armed === 'number' && Date.now() - armed < AREA_TTL_MS;
}
