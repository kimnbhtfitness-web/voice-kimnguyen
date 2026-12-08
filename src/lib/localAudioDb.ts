const DB_NAME = "voice_studio_local_samples_v1";
const STORE_NAME = "samples";
const DB_VERSION = 1;

export interface AudioSampleEntry {
  blob: Blob;
  fileName: string;
  mimeType: string;
}

export interface StoredAudioSample {
  key: string;
  blob: Blob;
  fileName: string;
  mimeType: string;
  extraSamples?: AudioSampleEntry[];
  savedAt: number;
}

function openSampleDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === "undefined" || !("indexedDB" in window)) {
      reject(new Error("INDEXEDDB_UNAVAILABLE"));
      return;
    }

    const request = window.indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "key" });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("INDEXEDDB_OPEN_FAILED"));
  });
}

export async function saveLocalAudioSample(
  key: string,
  file: Blob,
  fileName: string
): Promise<void> {
  return saveLocalAudioSamples(key, [
    {
      blob: file,
      fileName,
      mimeType: file.type || "audio/wav",
    },
  ]);
}

export async function saveLocalAudioSamples(
  key: string,
  entries: AudioSampleEntry[]
): Promise<void> {
  if (entries.length === 0) {
    throw new Error("EMPTY_SAMPLES");
  }
  const db = await openSampleDb();
  const [first, ...rest] = entries;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const record: StoredAudioSample = {
      key,
      blob: first.blob,
      fileName: first.fileName,
      mimeType: first.mimeType || first.blob.type || "audio/wav",
      extraSamples: rest.length > 0 ? rest : undefined,
      savedAt: Date.now(),
    };
    store.put(record);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error("INDEXEDDB_WRITE_FAILED"));
    };
  });
}

export async function getLocalAudioSample(key: string): Promise<StoredAudioSample | null> {
  const db = await openSampleDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const req = store.get(key);
    req.onsuccess = () => {
      db.close();
      resolve((req.result as StoredAudioSample) || null);
    };
    req.onerror = () => {
      db.close();
      reject(req.error || new Error("INDEXEDDB_READ_FAILED"));
    };
  });
}

export async function getLocalAudioSamples(key: string): Promise<AudioSampleEntry[]> {
  const stored = await getLocalAudioSample(key);
  if (!stored || !stored.blob) return [];
  const list: AudioSampleEntry[] = [
    {
      blob: stored.blob,
      fileName: stored.fileName || "speaker-1.webm",
      mimeType: stored.mimeType || stored.blob.type || "audio/wav",
    },
  ];
  if (Array.isArray(stored.extraSamples)) {
    for (const item of stored.extraSamples) {
      if (item && item.blob && item.blob.size > 0) {
        list.push({
          blob: item.blob,
          fileName: item.fileName || `speaker-${list.length + 1}.webm`,
          mimeType: item.mimeType || item.blob.type || "audio/wav",
        });
      }
    }
  }
  return list;
}

export async function deleteLocalAudioSample(key: string): Promise<void> {
  try {
    const db = await openSampleDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    });
  } catch {
    // Ignore cleanup errors cleanly
  }
}
