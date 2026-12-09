import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createArticles, filterArticles, mergeArticles, type ReadingState } from './reading-list';

const alpha = { title: 'Alpha', url: 'https://alpha.example/rss' };
const beta = { title: 'Beta', url: 'https://beta.example/rss' };
const item = { title: 'New TypeScript release', link: 'https://example.org/article?id=7',
  pubDate: '2026-10-10', contentSnippet: 'Compiler improvements' };

test('merges matching article URLs across feeds while preserving meaningful query values', () => {
  const articles = mergeArticles([
    ...createArticles([item], alpha),
    ...createArticles([{ ...item, link: item.link + '&UTM_source=beta#comments' }], beta),
    ...createArticles([{ ...item, link: 'https://example.org/article?id=8' }], beta),
  ]);
  assert.equal(articles.length, 2);
  assert.deepEqual(articles[0].sources, ['Alpha', 'Beta']);
});

test('linkless entries do not collide across feeds and unsafe links are discarded', () => {
  const unsafe = { ...item, link: 'javascript:void(0)', guid: 'entry-7' };
  const articles = mergeArticles([...createArticles([unsafe], alpha), ...createArticles([unsafe], beta)]);
  assert.equal(articles.length, 2);
  assert.equal(articles[0].link, '');
});

test('saved items remain queryable without feeds and read items leave the unread view', () => {
  const [article] = createArticles([item], alpha);
  const reading: ReadingState = {
    [article.id]: { article, read: true, saved: true, later: false },
  };
  assert.deepEqual(filterArticles([], reading, 'saved', 'typescript compiler'), [article]);
  assert.deepEqual(filterArticles([], reading, 'saved', 'rust'), []);
  assert.deepEqual(filterArticles([article], reading, 'unread', ''), []);
  assert.deepEqual(filterArticles([article], reading, 'later', ''), []);
});
