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

export async function putShot(blob, meta) {
  const db = await open();
  const id = crypto.randomUUID();
  try {
    // First, so what has expired makes room.
    await prune(db);
    await tx(db, 'readwrite', (store) => store.put({ blob, ...meta, created: Date.now() }, id));
    await prune(db);
  } finally {
    db.close();
  }
  return id;
}

// Screenshots can hold sensitive pages, so old ones go: anything past a day,
// and anything beyond the newest few.
async function prune(db) {
  const cutoff = Date.now() - KEEP_MS;
  const oldestFirst = await tx(db, 'readonly', (store) => store.index('created').getAllKeys());
  const excess = Math.max(0, oldestFirst.length - KEEP_COUNT);
  const expired = await tx(db, 'readonly', (store) => store.index('created').getAllKeys(IDBKeyRange.upperBound(cutoff, true)));
  const stale = new Set([...oldestFirst.slice(0, excess), ...expired]);
  if (stale.size) await tx(db, 'readwrite', (store, marks) => {
    for (const key of stale) {
      store.delete(key);
      marks.delete(key);
    }
    return store.count();
  });
  // Wakes the service worker when the oldest shot left is due.
  const oldest = await tx(db, 'readonly', (store) => store.index('created').openKeyCursor());
  if (oldest) await chrome.alarms.create(PRUNE_ALARM, { when: oldest.key + KEEP_MS + 1000 });
}

export async function pruneShots() {
  const db = await open();
  try {
    await prune(db);
  } finally {
    db.close();
  }
}

export async function getShot(id) {
  const db = await open();
  try {
    // Both at once: were the shot deleted in between, it would look unmarked.
    let drawn;
    const shot = await tx(db, 'readonly', (store, marks) => {
      drawn = marks.get(id);
      return store.get(id);
    });
    await prune(db);
    if (!shot || shot.created < Date.now() - KEEP_MS) return undefined;
    return { ...shot, marks: drawn.result ?? [] };
  } finally {
    db.close();
  }
}

export async function putMarks(id, list) {
  const db = await open();
  try {
    // Not for a shot that has gone: nothing would ever delete them.
    await tx(db, 'readwrite', (store, marks) => {
      const found = store.count(id);
      found.onsuccess = () => { if (found.result) marks.put(list, id); };
      return found;
    });
  } finally {
    db.close();
  }
}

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
