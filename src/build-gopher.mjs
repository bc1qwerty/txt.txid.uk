#!/usr/bin/env node
// Gopher builder for txt.txid.uk. Zero dependencies.
// Reads txt-feed.json (news + learn) and emits Gopher menus + text files
// under dist-gopher/. Upload target: /var/gopher/ on VPS (gophernicus root).

import { mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { buildDirFor, swapIn, sweepStaleBuildDirs } from './build-dir.mjs';
import { rewriteLearnLinks, assertNoBareLearnLinks } from './learn-links.mjs';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markdownToGopherText, wrap } from './markdown-to-gophertext.mjs';
import { assertFeedFloor, FEED_TIMEOUT_MS } from './feed-guard.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT = resolve(__dirname, '..');
// 옆 디렉토리에 짓고 끝에서 바꿔 끼운다. 빌드가 중간에 죽어도 반쯤 찬 산출물이 배포·동기화 대상이 되지 않는다.
const FINAL = join(ROOT, 'dist-gopher');
const DIST = buildDirFor(FINAL);

const HOST = 'gopher.txid.uk';
const PORT = 70;

const LOCAL_NEWS_FEED = '/data/projects/news.txid.uk/public/txt-feed.json';
const LOCAL_LEARN_FEED = '/data/projects/learn.txid.uk/dist/txt-feed.json';

const NEWS_FEED_URL =
  process.env.NEWS_FEED_URL ||
  (existsSync(LOCAL_NEWS_FEED) ? LOCAL_NEWS_FEED : 'https://news.txid.uk/txt-feed.json');
const LEARN_FEED_URL =
  process.env.LEARN_FEED_URL ||
  (existsSync(LOCAL_LEARN_FEED) ? LOCAL_LEARN_FEED : 'https://learn.txid.uk/txt-feed.json');

async function fetchFeed(url) {
  if (url.startsWith('/')) {
    const raw = await readFile(url, 'utf8');
    return JSON.parse(raw);
  }
  const res = await fetch(url, { signal: AbortSignal.timeout(FEED_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status}`);
  return res.json();
}

async function emit(relPath, content) {
  const full = join(DIST, relPath);
  await mkdir(dirname(full), { recursive: true });
  // 홀로 선 `.` 줄은 RFC 1436 의 본문 끝, 글이 거기서 잘린다.
  if (relPath.endsWith('.txt') && /^\.\r?$/m.test(content)) throw new Error(`gopher: 홀로 선 '.' 줄, ${relPath}`);
  await writeFile(full, content);
}

function gInfo(text) {
  return `i${text}\tfake\t(NULL)\t0`;
}
function gText(display, selector) {
  return `0${display}\t${selector}\t${HOST}\t${PORT}`;
}
function gDir(display, selector) {
  return `1${display}\t${selector}\t${HOST}\t${PORT}`;
}
function gUrl(display, url) {
  return `h${display}\tURL:${url}\t${HOST}\t${PORT}`;
}
function gmapEnd(lines) {
  return lines.join('\n') + '\n.\n';
}

function fmtDate(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    // The sites write Korean time. A value without an offset ("2026-12-02T06:11") is that day as written: read as
    // local time and printed in UTC it came out a day early. One with an offset or Z is shown as its Korean day.
    if (!/(Z|[+-]\d{2}:?\d{2})$/.test(String(iso))) return String(iso).slice(0, 10);
    return new Date(d.getTime() + 9 * 3600000).toISOString().slice(0, 10);
  } catch {
    return '';
  }
}

function safeSlug(s) {
  return String(s).replace(/[^A-Za-z0-9._-]/g, '_');
}

function isDigest(p) {
  return p.section === 'digest';
}

function postText(p) {
  const body = markdownToGopherText(p.content || '');
  let doc = '';
  const wrappedTitle = wrap(p.title, 70);
  doc += wrappedTitle + '\n';
  doc += '='.repeat(70) + '\n\n';
  const meta = [fmtDate(p.date), p.category, p.author && `by ${p.author}`, p.lang].filter(Boolean).join(' | ');
  if (meta) doc += meta + '\n\n';
  if (p.summary) doc += wrap(p.summary, 70) + '\n\n';
  doc += body;
  if (p.tags && p.tags.length) doc += '\n' + wrap('Tags: ' + p.tags.join(', '), 70) + '\n';
  if (p.canonicalUrl) doc += '\nRead on full site: ' + p.canonicalUrl + '\n';
  return doc;
}

// -- News --
async function buildNews(feed) {
  if (!feed) return { count: 0, digests: 0 };
  const entries = feed.posts || [];
  const posts = entries.filter((p) => !isDigest(p));
  const digests = entries.filter(isDigest);
  const sortedPosts = [...posts].sort((a, b) => new Date(b.date) - new Date(a.date));
  const sortedDigests = [...digests].sort((a, b) => new Date(b.date) - new Date(a.date));

  for (const p of entries) {
    const slug = safeSlug(p.slug);
    const rel = isDigest(p) ? `news/digest/${slug}.txt` : `news/post/${slug}.txt`;
    await emit(rel, postText(p));
  }

  const lines = [];
  lines.push(gInfo('=================================='));
  lines.push(gInfo('   News - txt.txid.uk (Gopher)'));
  lines.push(gInfo('=================================='));
  lines.push(gInfo(''));
  lines.push(gInfo(`${posts.length} posts + ${digests.length} daily digests`));
  lines.push(gInfo(''));
  if (sortedDigests.length) {
    lines.push(gInfo('--- Daily digests ---'));
    for (const p of sortedDigests) {
      lines.push(gText(`${fmtDate(p.date)}  ${p.title}`, `/news/digest/${safeSlug(p.slug)}.txt`));
    }
    lines.push(gInfo(''));
  }
  lines.push(gInfo('--- Articles ---'));
  for (const p of sortedPosts) {
    lines.push(gText(`${fmtDate(p.date)}  ${p.title}`, `/news/post/${safeSlug(p.slug)}.txt`));
  }
  lines.push(gInfo(''));
  lines.push(gDir('.. Back to root', '/'));
  await emit('news/gophermap', gmapEnd(lines));
  return { count: posts.length, digests: digests.length };
}

// -- Learn --
async function buildLearn(feed) {
  if (!feed) return { count: 0 };
  const posts = feed.posts || [];

  const byLang = new Map();
  for (const p of posts) {
    if (!byLang.has(p.lang)) byLang.set(p.lang, new Map());
    const bySection = byLang.get(p.lang);
    if (!bySection.has(p.section)) bySection.set(p.section, []);
    bySection.get(p.section).push(p);
  }

  // write all post .txt files
  for (const p of posts) {
    const rel = `learn/${p.lang}/${p.section}/${safeSlug(p.slug)}.txt`;
    // ⚠ postText 는 news 와 공용이다. learn 링크 재작성은 여기(learn 호출처)에서만.
    const md = rewriteLearnLinks(p.content);
    assertNoBareLearnLinks(md, rel, 'gopher');
    await emit(rel, postText({ ...p, content: md }));
  }

  // top learn menu
  const top = [];
  top.push(gInfo('=================================='));
  top.push(gInfo('   Learn - txt.txid.uk (Gopher)'));
  top.push(gInfo('=================================='));
  top.push(gInfo(''));
  top.push(gInfo(`${posts.length} posts across ${byLang.size} languages`));
  top.push(gInfo(''));
  for (const [lang, sections] of byLang) {
    const langTotal = Array.from(sections.values()).reduce((a, b) => a + b.length, 0);
    top.push(gDir(`${lang} (${langTotal} posts)`, `/learn/${lang}/`));
  }
  top.push(gInfo(''));
  top.push(gDir('.. Back to root', '/'));
  await emit('learn/gophermap', gmapEnd(top));

  for (const [lang, sections] of byLang) {
    const langMenu = [];
    langMenu.push(gInfo(`Learn - ${lang}`));
    langMenu.push(gInfo('=================================='));
    langMenu.push(gInfo(''));
    for (const [section, items] of sections) {
      langMenu.push(gDir(`${section} (${items.length})`, `/learn/${lang}/${section}/`));
    }
    langMenu.push(gInfo(''));
    langMenu.push(gDir('.. Back to Learn', '/learn/'));
    await emit(`learn/${lang}/gophermap`, gmapEnd(langMenu));

    for (const [section, items] of sections) {
      const secMenu = [];
      secMenu.push(gInfo(`${section} - ${lang}`));
      secMenu.push(gInfo('=================================='));
      secMenu.push(gInfo(''));
      secMenu.push(gInfo(`${items.length} entries`));
      secMenu.push(gInfo(''));
      const sorted = [...items].sort((a, b) => String(a.title).localeCompare(String(b.title)));
      for (const p of sorted) {
        secMenu.push(gText(p.title, `/learn/${lang}/${section}/${safeSlug(p.slug)}.txt`));
      }
      secMenu.push(gInfo(''));
      secMenu.push(gDir(`.. Back to ${lang}`, `/learn/${lang}/`));
      await emit(`learn/${lang}/${section}/gophermap`, gmapEnd(secMenu));
    }
  }
  return { count: posts.length };
}

async function buildRoot(newsStats, learnStats) {
  const lines = [];
  lines.push(gInfo('======================================'));
  lines.push(gInfo('     txt.txid.uk - Gopher mirror'));
  lines.push(gInfo('======================================'));
  lines.push(gInfo(''));
  lines.push(gInfo('A text-only mirror of the txid.uk sites'));
  lines.push(gInfo('Tip: tip@txid.uk (Lightning)'));
  lines.push(gInfo('over Gopher (RFC 1436).'));
  lines.push(gInfo(''));
  lines.push(gDir(`News  (${newsStats.count} posts + ${newsStats.digests} digests)`, '/news/'));
  lines.push(gDir(`Learn (${learnStats.count} entries, en/ko/ja)`, '/learn/'));
  lines.push(gInfo(''));
  lines.push(gInfo('--- Other access methods ---'));
  lines.push(gUrl('Clearnet HTTPS (HTML)', 'https://txt.txid.uk/'));
  lines.push(gUrl('Gemini protocol', 'gemini://gemini.txid.uk/'));
  lines.push(gUrl('Tor hidden service (v3)', 'http://3gtfnkxog3gymzodli5bzzr5uwahklap3jldaqohowldtdlhwfbcdeid.onion/'));
  lines.push(gUrl('IPFS (content-addressed)', 'https://ipfs.io/ipns/k51qzi5uqu5djaf06lbcq4kmw5hzrhkhrvpuqvpynq0jlgeic8kq1mzmt0mhb2/'));
  lines.push(gInfo(''));
  lines.push(gInfo(`Last built: ${new Date().toISOString()}`));
  await emit('gophermap', gmapEnd(lines));
}

async function main() {
  console.log('txt.txid.uk gopher builder');
  console.log('  NEWS_FEED_URL =', NEWS_FEED_URL);
  console.log('  LEARN_FEED_URL =', LEARN_FEED_URL);

  console.log('Fetching feeds...');
  const [newsFeed, learnFeed] = await Promise.all([
    fetchFeed(NEWS_FEED_URL),
    fetchFeed(LEARN_FEED_URL),
  ]);
  assertFeedFloor(newsFeed, learnFeed);

  // 하한 검사 뒤에 비운다. 피드가 비어 실패한 빌드가 옛 산출물을 지우면 단독 rsync --delete 가 미러를 비운다.
  await sweepStaleBuildDirs(FINAL);
  await rm(DIST, { recursive: true, force: true });
  await mkdir(DIST, { recursive: true });

  console.log('Generating gopher menus + text files...');
  const [newsStats, learnStats] = await Promise.all([
    buildNews(newsFeed),
    buildLearn(learnFeed),
  ]);
  await buildRoot(newsStats, learnStats);

  // robots.txt, allow Veronica-2 and all Gopher crawlers
  await emit('robots.txt', 'User-agent: *\nAllow: /\n\nUser-agent: veronica\nAllow: /\n');

  await swapIn(DIST, FINAL);

  console.log(
    `Done. ${newsStats.count} news + ${newsStats.digests} digests + ${learnStats.count} learn plain-text files -> ${FINAL}`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
