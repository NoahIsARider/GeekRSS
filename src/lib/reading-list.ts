export interface FeedItem {
  title: string;
  link: string;
  pubDate: string;
  contentSnippet: string;
  guid?: string;
  contentText?: string;
}

export interface Article extends FeedItem {
  id: string;
  sources: string[];
}

export interface ReadingEntry {
  article: Article;
  read: boolean;
  saved: boolean;
  later: boolean;
}

export type ReadingState = Record<string, ReadingEntry>;
export type ReadingFilter = 'all' | 'unread' | 'saved' | 'later';

function canonicalLink(link: string, feedUrl: string) {
  if (!link.trim()) return null;
  try {
    const url = new URL(link, feedUrl);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    const href = url.href;
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_.*|fbclid|gclid)$/i.test(key)) url.searchParams.delete(key);
    }
    return { href, id: url.href };
  } catch {
    return null;
  }
}

export function createArticles(items: FeedItem[], feed: { title: string; url: string }): Article[] {
  return items.map((item) => {
    const link = canonicalLink(item.link, feed.url);
    return {
      ...item,
      link: link?.href ?? '',
      id: link?.id ?? JSON.stringify([feed.url, item.guid || [item.title, item.pubDate, item.contentSnippet]]),
      sources: [feed.title],
    };
  });
}

export function mergeArticles(articles: Article[]): Article[] {
  const merged = new Map<string, Article>();
  for (const article of articles) {
    const previous = merged.get(article.id);
    if (previous) {
      merged.set(article.id, {
        ...previous,
        sources: [...new Set([...previous.sources, ...article.sources])],
      });
    } else {
      merged.set(article.id, article);
    }
  }
  const timestamp = (value: string) => Date.parse(value) || 0;
  return [...merged.values()].sort((a, b) => timestamp(b.pubDate) - timestamp(a.pubDate));
}

export function filterArticles(
  articles: Article[],
  state: ReadingState,
  filter: ReadingFilter,
  query: string,
): Article[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const candidates = filter === 'saved' || filter === 'later'
    ? mergeArticles([
        ...articles.filter((article) => state[article.id]?.[filter]),
        ...Object.values(state).filter((entry) => entry[filter]).map((entry) => entry.article),
      ])
    : articles;
  return candidates.filter((article) => {
    if (filter === 'unread' && state[article.id]?.read) return false;
    const text = [article.title, article.contentSnippet, article.contentText, ...article.sources].join(' ').toLowerCase();
    return terms.every((term) => text.includes(term));
  });
}
