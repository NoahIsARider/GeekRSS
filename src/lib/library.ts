import type { FeedRecord } from './feed-catalog';
import type { Article, ReadingState } from './reading-list';

export interface FeedSnapshot {
  articles: Article[];
  status: 'ok' | 'failed';
  checkedAt?: string;
  succeededAt?: string;
}

export interface Library {
  version: 1;
  feeds: FeedRecord[];
  reading: ReadingState;
  snapshots: Record<string, FeedSnapshot>;
}

function access<T>(operation: (store: IDBObjectStore) => IDBRequest<T>, mode: IDBTransactionMode) {
  return new Promise<T>((resolve, reject) => {
    const open = indexedDB.open('geekrss-library', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('library');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const database = open.result;
      database.onversionchange = () => database.close();
      const transaction = database.transaction('library', mode);
      const work = operation(transaction.objectStore('library'));
      transaction.oncomplete = () => { database.close(); resolve(work.result); };
      transaction.onabort = () => { database.close(); reject(transaction.error); };
    };
  });
}

export function loadLibrary(): Promise<Library | undefined> {
  return access((store) => store.get('current'), 'readonly');
}

export function saveLibrary(library: Library) {
  return access((store) => store.put(library, 'current'), 'readwrite');
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function safeUrl(value: string) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

function article(value: unknown): value is Article {
  return record(value) && typeof value.id === 'string' && typeof value.title === 'string' &&
    typeof value.link === 'string' && (value.link === '' || safeUrl(value.link)) &&
    typeof value.pubDate === 'string' && typeof value.contentSnippet === 'string' &&
    (value.contentText === undefined || typeof value.contentText === 'string') &&
    Array.isArray(value.sources) && value.sources.every((source) => typeof source === 'string');
}

export function parseBackup(raw: string): Library {
  const data: unknown = JSON.parse(raw);
  if (!record(data) || data.version !== 1 || !Array.isArray(data.feeds) ||
    !record(data.reading) || !record(data.snapshots)) throw new Error('Unsupported library backup.');
  for (const feed of data.feeds) {
    if (!record(feed) || feed.source !== 'custom' || typeof feed.id !== 'string' ||
        typeof feed.title !== 'string' || typeof feed.addedAt !== 'string' ||
        typeof feed.url !== 'string' || !safeUrl(feed.url)) throw new Error('Invalid subscription.');
  }
  for (const [key, entry] of Object.entries(data.reading)) {
    if (!record(entry) || !article(entry.article) || entry.article.id !== key ||
        typeof entry.read !== 'boolean' || typeof entry.saved !== 'boolean' ||
        typeof entry.later !== 'boolean') throw new Error('Invalid reading state.');
  }
  for (const value of Object.values(data.snapshots)) {
    if (!record(value) || !Array.isArray(value.articles) || !value.articles.every(article) ||
        (value.status !== 'ok' && value.status !== 'failed') ||
        (value.checkedAt !== undefined && typeof value.checkedAt !== 'string') ||
        (value.succeededAt !== undefined && typeof value.succeededAt !== 'string')) {
      throw new Error('Invalid article cache.');
    }
  }
  return data as unknown as Library;
}
