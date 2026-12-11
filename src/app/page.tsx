'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';

import {
  getDefaultFeeds,
  mergeFeeds,
  serializeCustomFeeds,
  type FeedRecord,
} from '@/lib/feed-catalog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  createArticles, filterArticles, mergeArticles,
  type Article, type FeedItem, type ReadingFilter, type ReadingState,
} from '@/lib/reading-list';
import { loadLibrary, parseBackup, saveLibrary, type FeedSnapshot, type Library } from '@/lib/library';
import { exportOpml, importOpml } from '@/lib/opml';

const READING_KEY = 'geekrss.reading-list.v1';
const FILTERS: ReadingFilter[] = ['all', 'unread', 'saved', 'later'];
const CUSTOM_FEEDS_STORAGE_KEY = 'geekrss.custom-feeds.v1';
const CREATOR_LINKS = [
  { label: 'github', href: 'https://github.com/NoahIsARider' },
  { label: 'site', href: 'https://noahisarider.github.io/' },
  { label: 'source', href: 'https://github.com/NoahIsARider/GeekRSS' },
] as const;

function formatDate(d: string): string {
  if (!d) return '';
  try {
    const date = new Date(d);
    const now = new Date();
    const diff = now.getTime() - date.getTime();
    const hours = Math.floor(diff / 3600000);
    if (hours < 1) return 'just now';
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 30) return `${days}d ago`;
    return date.toISOString().slice(0, 10);
  } catch {
    return '';
  }
}

function stripHtml(html: string): string {
  const tmp = document.createElement('template');
  tmp.innerHTML = html;
  return tmp.content.textContent || '';
}

function loadStoredCustomFeeds(): FeedRecord[] {
  if (typeof window === 'undefined') {
    return [];
  }

  try {
    const raw = window.localStorage.getItem(CUSTOM_FEEDS_STORAGE_KEY);
    if (!raw) {
      return [];
    }

    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as FeedRecord[]) : [];
  } catch {
    return [];
  }
}

export default function Home() {
  const [defaultFeeds, setDefaultFeeds] = useState<FeedRecord[]>([]);
  const [customFeeds, setCustomFeeds] = useState<FeedRecord[]>([]);
  const [snapshots, setSnapshots] = useState<Record<string, FeedSnapshot>>({});
  const [reading, setReading] = useState<ReadingState>({});
  const [filter, setFilter] = useState<ReadingFilter>('all');
  const [query, setQuery] = useState('');
  const requestRef = useRef<AbortController | null>(null);
  const [aggregate, setAggregate] = useState(false);
  const [selectedFeed, setSelectedFeed] = useState<FeedRecord | null>(null);
  const [inputUrl, setInputUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [itemsLoading, setItemsLoading] = useState(false);
  const [error, setError] = useState('');
  const [storageReady, setStorageReady] = useState(false);
  const [importStatus, setImportStatus] = useState('');
  const [libraryStatus, setLibraryStatus] = useState('');
  const [pendingBackup, setPendingBackup] = useState<Library | null>(null);

  const feeds = useMemo(
    () => mergeFeeds(defaultFeeds, customFeeds),
    [defaultFeeds, customFeeds],
  );

  const fetchFeeds = useCallback(async () => {
    try {
      const res = await fetch('/api/feeds');
      if (!res.ok) throw new Error('feed catalog unavailable');
      const data = await res.json();
      setDefaultFeeds(Array.isArray(data.feeds) ? (data.feeds as FeedRecord[]) : []);
    } catch {
      setDefaultFeeds(getDefaultFeeds());
    }
  }, []);

  const refresh = useCallback(async (targets: FeedRecord[]) => {
    requestRef.current?.abort();
    const request = new AbortController();
    requestRef.current = request;
    setItemsLoading(true);
    try {
      for (let offset = 0; offset < targets.length && !request.signal.aborted; offset += 4) {
        await Promise.all(targets.slice(offset, offset + 4).map(async (feed) => {
          const checkedAt = new Date().toISOString();
          try {
            const response = await fetch(`/api/feeds/items?url=${encodeURIComponent(feed.url)}`, {
              signal: request.signal,
            });
            if (!response.ok) throw new Error('feed unavailable');
            const data: { items?: FeedItem[] } = await response.json();
            if (!Array.isArray(data.items)) throw new Error('unexpected response');
            const articles = createArticles(data.items, feed).map((entry) => ({
              ...entry, contentText: entry.contentText ? stripHtml(entry.contentText) : undefined,
            }));
            if (!request.signal.aborted) {
              setSnapshots((previous) => ({
                ...previous,
                [feed.id]: {
                  articles: mergeArticles([...articles, ...(previous[feed.id]?.articles ?? [])]).slice(0, 300),
                  checkedAt, succeededAt: checkedAt, status: 'ok',
                },
              }));
            }
          } catch {
            if (!request.signal.aborted) {
              setSnapshots((previous) => ({
                ...previous,
                [feed.id]: {
                  articles: previous[feed.id]?.articles ?? [], checkedAt,
                  succeededAt: previous[feed.id]?.succeededAt, status: 'failed',
                },
              }));
            }
          }
        }));
      }
    } finally {
      if (!request.signal.aborted) setItemsLoading(false);
    }
  }, []);

  const fetchItems = useCallback((feed: FeedRecord) => {
    setSelectedFeed(feed);
    setAggregate(false);
    void refresh([feed]);
  }, [refresh]);

  useEffect(() => {
    let active = true;
    async function initialize() {
      let stored: Library | undefined;
      try {
        stored = await loadLibrary();
      } catch {
        if (active) setLibraryStatus('Offline storage unavailable.');
      }
      if (!active) return;
      if (stored) {
        setCustomFeeds(stored.feeds);
        setReading(stored.reading);
        setSnapshots(stored.snapshots);
      } else {
        setCustomFeeds(loadStoredCustomFeeds());
        try {
          const raw = window.localStorage.getItem(READING_KEY);
          const parsed: unknown = raw ? JSON.parse(raw) : {};
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) setReading(parsed as ReadingState);
        } catch {
          // Continue when legacy browser storage is unavailable.
        }
      }
      setStorageReady(true);
      if ('serviceWorker' in navigator && process.env.NODE_ENV === 'production') {
        void navigator.serviceWorker.register('/reader-worker.js').catch(() => {
          if (active) setLibraryStatus('Offline reopening is unavailable in this browser.');
        });
      }
    }
    void initialize();
    return () => { active = false; requestRef.current?.abort(); };
  }, []);

  useEffect(() => {
    if (!storageReady) return;
    void saveLibrary({
      version: 1, feeds: serializeCustomFeeds(customFeeds), reading, snapshots,
    }).catch(() => setLibraryStatus('Could not save the reading library.'));
  }, [customFeeds, reading, snapshots, storageReady]);

  async function readBackup(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    try {
      if (file.size > 64 * 1024 * 1024) throw new Error('Backup exceeds 64 MB.');
      setPendingBackup(parseBackup(await file.text()));
      setLibraryStatus('');
    } catch (error) {
      setPendingBackup(null);
      setLibraryStatus(error instanceof Error ? error.message : 'Could not read backup.');
    }
  }

  async function restoreBackup() {
    if (!pendingBackup) return;
    try {
      await saveLibrary(pendingBackup);
    } catch {
      setLibraryStatus('Could not write the backup to browser storage.');
      return;
    }
    requestRef.current?.abort();
    setItemsLoading(false);
    setCustomFeeds(pendingBackup.feeds);
    setReading(pendingBackup.reading);
    setSnapshots(pendingBackup.snapshots);
    setSelectedFeed(null);
    setAggregate(true);
    setFilter('all');
    setQuery('');
    setPendingBackup(null);
    setLibraryStatus('Library restored.');
  }

  function exportBackup() {
    const library: Library = { version: 1, feeds: serializeCustomFeeds(customFeeds), reading, snapshots };
    download(new Blob([JSON.stringify(library)], { type: 'application/json' }), 'geekrss-library.json');
  }

  function updateReading(article: Article, key: 'read' | 'saved' | 'later', value?: boolean) {
    setReading((previous) => {
      const entry = previous[article.id] ?? { article, read: false, saved: false, later: false };
      const updated = { ...entry, article, [key]: value ?? !entry[key] };
      if (updated.read || updated.saved || updated.later) return { ...previous, [article.id]: updated };
      const next = { ...previous };
      delete next[article.id];
      return next;
    });
  }

  const items = useMemo(() => {
    const scope = aggregate
      ? feeds.flatMap((feed) => snapshots[feed.id]?.articles ?? [])
      : selectedFeed ? snapshots[selectedFeed.id]?.articles ?? [] : [];
    return filterArticles(mergeArticles(scope), reading, filter, query);
  }, [aggregate, feeds, selectedFeed, snapshots, reading, filter, query]);

  useEffect(() => {
    fetchFeeds();
  }, [fetchFeeds]);

  // auto-select first feed on initial load
  useEffect(() => {
    if (storageReady && feeds.length > 0 && !selectedFeed && !aggregate) {
      fetchItems(feeds[0]);
    }
  }, [feeds, selectedFeed, aggregate, fetchItems, storageReady]);

  const handleAddFeed = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputUrl.trim()) return;
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/feeds', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: inputUrl.trim() }),
      });
      const data = await res.json();
      if (data.error) {
        setError(data.error);
      } else {
        const feed = data.feed as FeedRecord;
        const nextCustomFeeds = mergeFeeds([], [...customFeeds, feed]).filter(
          (customFeed) => customFeed.source === 'custom',
        );
        const nextFeeds = mergeFeeds(defaultFeeds, nextCustomFeeds);
        const nextSelectedFeed =
          nextFeeds.find((candidate) => candidate.url === feed.url) || feed;

        setInputUrl('');
        setCustomFeeds(nextCustomFeeds);
        fetchItems(nextSelectedFeed);
      }
    } catch {
      setError('failed to add feed');
    } finally {
      setLoading(false);
    }
  }, [customFeeds, defaultFeeds, fetchItems, inputUrl]);

  const handleRemoveFeed = useCallback((id: string) => {
    setCustomFeeds((previousFeeds) =>
      previousFeeds.filter((feed) => feed.id !== id),
    );

    if (selectedFeed?.id === id) {
      setSelectedFeed(null);
      requestRef.current?.abort();
      setItemsLoading(false);
    }
    setSnapshots((previous) => {
      const next = { ...previous };
      delete next[id];
      return next;
    });
  }, [selectedFeed]);

  async function handleImport(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    try {
      if (file.size > 2 ** 20) throw new Error('OPML files must be 1 MB or smaller');
      const incoming = importOpml(await file.text());
      setCustomFeeds((previous) => mergeFeeds(defaultFeeds, [...previous, ...incoming])
        .filter((feed) => feed.source === 'custom'));
      setImportStatus(incoming.length ? 'Subscription list imported.' : 'No valid feed URLs found.');
    } catch (err) {
      setImportStatus(err instanceof Error ? err.message : 'Failed to import OPML.');
    }
  }

  function download(file: Blob, filename: string) {
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="min-h-screen max-w-[960px] mx-auto px-4 py-6">
      {/* header */}
      <header className="mb-6 border-b border-border pb-4">
        <h1 className="text-[15px] font-bold tracking-tight text-foreground">
          {'>'} rss
        </h1>
        <p className="text-muted text-[12px] mt-1">minimal feed reader</p>
      </header>

      {/* add feed */}
      <form onSubmit={handleAddFeed} className="flex gap-2 mb-6">
        <input
          type="text"
          value={inputUrl}
          onChange={(e) => setInputUrl(e.target.value)}
          placeholder="https://example.com/feed.xml"
          className="flex-1 bg-transparent border border-border px-3 py-1.5 text-foreground placeholder:text-muted focus:outline-none focus:border-accent-green"
        />
        <button
          type="submit"
          disabled={loading}
          className="px-4 py-1.5 border border-border text-accent-green hover:bg-hover disabled:opacity-50 cursor-pointer"
        >
          {loading ? '...' : '+ add'}
        </button>
      </form>

      {error && (
        <div className="text-red-400 text-[12px] mb-4">! {error}</div>
      )}

      <div className="mb-4 text-muted text-[11px]">
        repo defaults ship with the site, custom feeds stay in this browser
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-3 text-[12px]">
        <label>
          <span className="mr-2">Import OPML</span>
          <input type="file" accept=".opml,.xml" disabled={!storageReady} onChange={handleImport} />
        </label>
        <button type="button" onClick={() => download(new Blob([exportOpml(customFeeds)], { type: 'text/x-opml' }), 'geekrss-subscriptions.opml')} disabled={!customFeeds.length}>
          Export OPML
        </button>
        <span role="status">{importStatus}</span>
        <Button variant="ghost" disabled={!storageReady} onClick={exportBackup}>Back up library</Button>
        <label>
          <span className="mr-2">Restore library</span>
          <input type="file" accept=".json" disabled={!storageReady} onChange={readBackup} />
        </label>
        {pendingBackup && (
          <div className="basis-full">
            Replace this browser’s library with {pendingBackup.feeds.length} custom feeds and{' '}
            {Object.keys(pendingBackup.reading).length} reading records?
            <Button variant="ghost" onClick={restoreBackup}>Replace library</Button>
            <Button variant="ghost" onClick={() => setPendingBackup(null)}>Cancel</Button>
          </div>
        )}
        <span role="status">{libraryStatus}</span>
      </div>

      <div className="flex flex-col gap-6 sm:flex-row">
        {/* sidebar: feed list */}
        <aside className="min-w-0 shrink-0 sm:w-[200px]">
          <div className="text-muted text-[11px] uppercase tracking-wider mb-2">
            feeds ({feeds.length})
          </div>
          {feeds.length === 0 && (
            <div className="text-muted text-[12px]">no feeds yet</div>
          )}
          <Button
            variant="ghost"
            className="mb-1 w-full justify-start px-0"
            aria-pressed={aggregate}
            onClick={() => { setAggregate(true); setSelectedFeed(null); void refresh(feeds); }}
            disabled={!feeds.length}
          >
            All feeds
          </Button>
          <ul className="space-y-0">
            {feeds.map((feed) => (
              <li
                key={feed.id}
                className="group flex items-start justify-between border-b border-border py-1.5"
              >
                <button
                  onClick={() => fetchItems(feed)}
                  className={`text-left flex-1 truncate cursor-pointer ${
                    selectedFeed?.id === feed.id
                      ? 'text-accent-green'
                      : 'text-foreground hover:text-accent-green'
                  }`}
                >
                  {feed.title}
                  {snapshots[feed.id]?.status === 'failed' && (
                    <span className="ml-1 text-red-400" title="Last refresh failed"> !</span>
                  )}
                </button>
                {feed.source === 'custom' && (
                  <button
                    onClick={() => handleRemoveFeed(feed.id)}
                    className="text-muted hover:text-red-400 ml-2 opacity-0 group-hover:opacity-100 cursor-pointer text-[12px]"
                    title="remove"
                  >
                    x
                  </button>
                )}
              </li>
            ))}
          </ul>
        </aside>

        {/* main: items */}
        <main className="flex-1 min-w-0">
          <div className="mb-3 flex flex-wrap items-center gap-1 border-b border-border pb-2">
            {FILTERS.map((entry) => (
              <Button key={entry} size="sm" variant={filter === entry ? 'secondary' : 'ghost'}
                aria-pressed={filter === entry} onClick={() => setFilter(entry)}>
                {entry === 'all' ? 'Articles' : entry === 'unread' ? 'Unread' : entry === 'saved' ? 'Saved' : 'Read later'}
              </Button>
            ))}
            {(aggregate || selectedFeed) && (
              <Button size="sm" variant="ghost" className="ml-auto" disabled={itemsLoading}
                onClick={() => void refresh(aggregate ? feeds : selectedFeed ? [selectedFeed] : [])}>
                Refresh
              </Button>
            )}
          </div>
          <Input aria-label="Filter articles by keyword" placeholder="Filter by keyword"
            className="mb-3" value={query} onChange={(event) => setQuery(event.target.value)} />
          <div role="status" className="mb-2 text-[12px] text-muted">
            {itemsLoading ? 'Refreshing feeds…' : `${items.length} articles`}
            {selectedFeed && snapshots[selectedFeed.id]?.status === 'failed' && (
              <span className="ml-2 text-red-400">Refresh failed. Retry with Refresh.</span>
            )}
          </div>
          {items.length === 0 && !itemsLoading && (
            <p className="text-muted text-[12px]">No matching articles.</p>
          )}
          <ul>
            {items.map((item) => {
              const entry = reading[item.id];
              return (
                <li key={item.id} className="border-b border-border py-2">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    {item.link ? (
                      <a href={item.link} target="_blank" rel="noopener noreferrer"
                        onClick={() => updateReading(item, 'read', true)}
                        className={entry?.read ? 'text-muted' : 'text-foreground'}>
                        {item.title}
                      </a>
                    ) : <span>{item.title}</span>}
                    <span className="text-[11px] text-muted">{formatDate(item.pubDate)}</span>
                  </div>
                  <div className="text-[11px] text-muted">{item.sources.join(' · ')}</div>
                  {item.contentSnippet && (
                    <div className="text-muted text-[12px] truncate">
                      {stripHtml(item.contentSnippet)}
                    </div>
                  )}
                  <div className="mt-1 flex flex-wrap gap-1">
                    <Button size="sm" variant="ghost" onClick={() => updateReading(item, 'read')}>
                      {entry?.read ? 'Mark unread' : 'Mark read'}
                    </Button>
                    <Button size="sm" variant="ghost" aria-pressed={!!entry?.saved}
                      onClick={() => updateReading(item, 'saved')}>
                      {entry?.saved ? 'Unsave' : 'Save'}
                    </Button>
                    <Button size="sm" variant="ghost" aria-pressed={!!entry?.later}
                      onClick={() => updateReading(item, 'later')}>
                      {entry?.later ? 'Remove from later' : 'Read later'}
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </main>
      </div>

      {/* footer */}
      <footer className="mt-12 pt-4 border-t border-border text-muted text-[11px]">
        <div>rss - no cookies, no tracking, just feeds</div>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
          {CREATOR_LINKS.map((link) => (
            <a
              key={link.href}
              href={link.href}
              target="_blank"
              rel="noopener noreferrer"
              className="text-muted underline underline-offset-2 hover:text-accent-green"
            >
              {link.label}: {link.href}
            </a>
          ))}
        </div>
      </footer>
    </div>
  );
}
