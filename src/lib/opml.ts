import { createCustomFeed, type FeedRecord } from './feed-catalog';

export function importOpml(text: string): FeedRecord[] {
  if (/<!DOCTYPE/i.test(text)) {
    throw new Error('OPML files with a document type are unsupported');
  }

  const document = new DOMParser().parseFromString(text, 'application/xml');
  const root = document.documentElement;
  const body = root.querySelector(':scope > body');
  if (root.tagName !== 'opml' || !body || document.querySelector('parsererror')) {
    throw new Error('Invalid OPML file');
  }

  const feeds: FeedRecord[] = [];
  for (const outline of body.querySelectorAll('outline[xmlUrl]')) {
    const rawUrl = outline.getAttribute('xmlUrl')?.trim();
    if (!rawUrl) continue;
    try {
      const url = new URL(rawUrl);
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) continue;
      const title = outline.getAttribute('title')?.trim()
        || outline.getAttribute('text')?.trim()
        || url.hostname;
      feeds.push(createCustomFeed(url.href, title));
    } catch {
      // A malformed entry should not discard the rest of the subscription list.
    }
  }
  return feeds;
}

export function exportOpml(feeds: FeedRecord[]): string {
  const document = new DOMParser().parseFromString(
    '<opml version="2.0"><head><title>GeekRSS subscriptions</title></head><body/></opml>',
    'application/xml',
  );
  const body = document.querySelector('body')!;
  for (const feed of feeds) {
    const outline = document.createElement('outline');
    outline.setAttribute('type', 'rss');
    outline.setAttribute('text', feed.title);
    outline.setAttribute('xmlUrl', feed.url);
    body.append(outline);
  }
  return '<?xml version="1.0" encoding="UTF-8"?>\n'
    + new XMLSerializer().serializeToString(document);
}
