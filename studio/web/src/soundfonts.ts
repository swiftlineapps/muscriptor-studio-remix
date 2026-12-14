const DATABASE = "muscriptor-studio-soundfonts";
const STORE = "soundfonts";
const VERSION = 1;

type StoredSoundFont = {
  id: string;
  name: string;
  bytes: ArrayBuffer;
};

function openDatabase(): Promise<IDBDatabase> {
  if (!("indexedDB" in globalThis)) {
    return Promise.reject(new Error("Persistent SoundFont storage is unavailable in this browser."));
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, VERSION);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open SoundFont storage."));
    request.onblocked = () => reject(new Error("SoundFont storage is blocked by another browser tab."));
  });
}

async function transaction<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const request = run(tx.objectStore(STORE));
    let result!: T;
    request.onsuccess = () => {
      result = request.result;
    };
    request.onerror = () => reject(request.error ?? new Error("SoundFont storage request failed."));
    tx.oncomplete = () => {
      db.close();
      resolve(result);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error("SoundFont storage transaction failed."));
    };
    tx.onabort = () => {
      db.close();
      reject(tx.error ?? new Error("SoundFont storage transaction was aborted."));
    };
  });
}

export async function saveSoundFont(file: File): Promise<{ id: string; name: string }> {
  const id = crypto.randomUUID();
  const bytes = await file.arrayBuffer();
  await saveSoundFontBytes(id, file.name, bytes);
  return { id, name: file.name };
}

export async function saveSoundFontBytes(id: string, name: string, bytes: ArrayBuffer): Promise<void> {
  await transaction("readwrite", (store) =>
    store.put({ id, name, bytes: bytes.slice(0) } satisfies StoredSoundFont),
  );
}

export async function loadSoundFont(id: string): Promise<ArrayBuffer> {
  const stored = await transaction("readonly", (store) => store.get(id)) as StoredSoundFont | undefined;
  if (!stored?.bytes) {
    throw new Error("This SoundFont is missing from this browser. Re-import it to restore custom playback.");
  }
  return stored.bytes.slice(0);
}

export async function removeSoundFont(id: string): Promise<void> {
  await transaction("readwrite", (store) => store.delete(id));
}
