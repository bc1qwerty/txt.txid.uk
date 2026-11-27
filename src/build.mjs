#!/usr/bin/env node
// txt.txid.uk builder — fetches both feeds and emits plain HTML into dist/.
// Zero external dependencies.

import { mkdir, writeFile, rm, readFile, copyFile } from 'node:fs/promises';
import { buildDirFor, swapIn, sweepStaleBuildDirs } from './build-dir.mjs';
import { rewriteLearnLinks, assertNoBareLearnLinks, learnSlug } from './learn-links.mjs';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderMarkdown, esc } from './markdown.mjs';
import { renderPage, fullSiteBanner, CSS_SHA256 } from './template.mjs';
import { assertFeedFloor, FEED_TIMEOUT_MS } from './feed-guard.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT = resolve(__dirname, '..');
// 옆 디렉토리에 짓고 끝에서 바꿔 끼운다 — 빌드가 중간에 죽어도 반쯤 찬 산출물이 배포·동기화 대상이 되지 않는다.
const FINAL = join(ROOT, 'dist');
const DIST = buildDirFor(FINAL);

// Local file paths (옛 acer 배치 — 맥에는 이 경로가 없어 늘 라이브 URL 로 간다).
// Used when txt is built on the same machine as the origin
// sites (always fresher than live URLs since those depend on deploy propagation).
const LOCAL_NEWS_FEED = '/data/projects/news.txid.uk/public/txt-feed.json';
const LOCAL_LEARN_FEED = '/data/projects/learn.txid.uk/dist/txt-feed.json';

const NEWS_FEED_URL =
  process.env.NEWS_FEED_URL ||
  (existsSync(LOCAL_NEWS_FEED) ? LOCAL_NEWS_FEED : 'https://news.txid.uk/txt-feed.json');
const LEARN_FEED_URL =
  process.env.LEARN_FEED_URL ||
  (existsSync(LOCAL_LEARN_FEED) ? LOCAL_LEARN_FEED : 'https://learn.txid.uk/txt-feed.json');

const SITE_URL = 'https://txt.txid.uk';

// ── Fetch helper (supports http(s):// and file://) ──
async function fetchFeed(url) {
  if (url.startsWith('file://')) {
    const p = fileURLToPath(url);
    const raw = await readFile(p, 'utf8');
    return JSON.parse(raw);
  }
  if (url.startsWith('/')) {
    const raw = await readFile(url, 'utf8');
    return JSON.parse(raw);
  }
  const res = await fetch(url, { signal: AbortSignal.timeout(FEED_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status}`);
  return res.json();
}

// ── File writer ──
async function emit(relPath, content) {
  const full = join(DIST, relPath);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, content);
}

// ── Format helpers ──
function fmtDate(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return d.toISOString().slice(0, 10);
  } catch {
    return '';
  }
}

function toRssDate(iso) {
  if (!iso) return new Date().toUTCString();
  const d = new Date(iso);
  if (isNaN(d.getTime())) return new Date().toUTCString();
  return d.toUTCString();
}

function newsPostPath(p) {
  if (p.section === 'digest') return `/news/digest/${p.slug}/`;
  return `/news/post/${p.slug}/`;
}

function isDigestPost(p) {
  return p.section === 'digest';
}

// ⚠ encodeURIComponent 를 쓰면 안 된다. 출력 디렉토리 이름이 리터럴
//   `bond%20market` 이 되는데, 링크의 `%20` 은 CF Pages 가 공백으로 디코드해
//   `bond market` 디렉토리를 찾는다 — 그런 디렉토리는 없으니 404 다.
//   실측: 링크로 등장한 태그 URL 255개 중 92개가 404 였고, 그 92개 전부가
//   `%` 를 포함했다(상관 100%). URL-safe 슬러그로 만들면 파일명과 링크가
//   같은 문자열이라 양쪽이 항상 맞는다.
const _tagSlugSeen = new Map();
const _tagSlugWarned = new Set();
function tagSlug(tag) {
  const display = String(tag).toLowerCase().trim();
  let slug = display.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (!slug) slug = 'tag-' + Buffer.from(display).toString('hex').slice(0, 8);
  // 서로 다른 태그가 같은 슬러그로 접히면(예: "bond market" 과 "bond-market")
  // 페이지가 조용히 합쳐진다. 지금 데이터엔 충돌이 없지만, 생기면 알린다.
  const prev = _tagSlugSeen.get(slug);
  if (prev !== undefined && prev !== display && !_tagSlugWarned.has(slug)) {
    // 실제 사례: "censorship resistance" 와 "censorship-resistance" 가 공존한다 —
    // 의미가 같은 표기 차이라 합쳐지는 쪽이 오히려 맞다. 그래도 새 충돌은 알린다.
    console.warn(`[tags] 슬러그 충돌: "${prev}" 와 "${display}" → ${slug} (페이지가 합쳐진다)`);
    _tagSlugWarned.add(slug);
  }
  _tagSlugSeen.set(slug, display);
  return slug;
}

function tagPath(tag) {
  return `/news/tag/${tagSlug(tag)}/`;
}

function learnPostPath(p) {
  return `/learn/${p.lang}/${p.section}/${learnSlug(p.slug)}/`;
}

// ── News pages ──
async function buildNews(feed) {
  if (!feed) return { count: 0, digests: 0 };
  const allEntries = feed.posts || [];
  const posts = allEntries.filter((p) => !isDigestPost(p));
  const digests = allEntries.filter((p) => isDigestPost(p));

  // Post list
  const listBody = `
${fullSiteBanner('https://news.txid.uk', 'View news.txid.uk')}
<h1>News</h1>
<p class="meta">Text-only mirror of <a href="https://news.txid.uk">news.txid.uk</a>. ${posts.length} posts${digests.length ? ` + ${digests.length} daily digests` : ''}.</p>
${digests.length ? `<h2>Daily digests</h2>
<ul class="posts">
${digests
  .map(
    (p) => `<li>
<div class="title"><a href="${newsPostPath(p)}">${esc(p.title)}</a></div>
<div class="meta">${fmtDate(p.date)} · digest</div>
</li>`
  )
  .join('\n')}
</ul>
<h2>Articles</h2>` : ''}
<ul class="posts">
${posts
  .map(
    (p) => `<li>
<div class="title"><a href="${newsPostPath(p)}">${esc(p.title)}</a></div>
<div class="meta">${fmtDate(p.date)}${p.category ? ' · ' + esc(p.category) : ''}${p.summary ? ' — ' + esc(p.summary) : ''}</div>
</li>`
  )
  .join('\n')}
</ul>`;

  await emit(
    'news/index.html',
    renderPage({
      title: 'News — txt.txid.uk',
      description: 'Text-only mirror of news.txid.uk',
      canonical: 'https://news.txid.uk',
      body: listBody,
    })
  );

  // Individual posts and digests
  for (const p of allEntries) {
    const bodyHtml = renderMarkdown(p.content);
    const tagsHtml =
      p.tags && p.tags.length
        ? `<p class="meta">Tags: ${p.tags
            .map((t) => `<a href="${tagPath(t)}">${esc(t)}</a>`)
            .join(', ')}</p>`
        : '';
    const lastModStr =
      p.lastModified && fmtDate(p.lastModified) !== fmtDate(p.date)
        ? ` · updated ${fmtDate(p.lastModified)}`
        : '';
    const body = `
${fullSiteBanner(p.canonicalUrl)}
<h1>${esc(p.title)}</h1>
<p class="meta">${fmtDate(p.date)}${lastModStr}${p.category ? ' · ' + esc(p.category) : ''}${p.author ? ' · by ' + esc(p.author) : ''}</p>
${p.summary ? `<p><em>${esc(p.summary)}</em></p><hr>` : ''}
${bodyHtml}
${tagsHtml}
<p class="meta">Read on the full site: <a href="${esc(p.canonicalUrl)}">${esc(p.canonicalUrl)}</a></p>`;

    const relPath = isDigestPost(p)
      ? `news/digest/${p.slug}/index.html`
      : `news/post/${p.slug}/index.html`;

    await emit(
      relPath,
      renderPage({
        title: `${p.title} — txt.txid.uk`,
        description: p.summary,
        canonical: p.canonicalUrl,
        lang: 'en',
        body,
        ogType: 'article',
      })
    );
  }

  return { count: posts.length, digests: digests.length };
}

// ── News tag pages ──
async function buildNewsTags(feed) {
  if (!feed) return { count: 0 };
  const posts = feed.posts || [];

  // Collect tag -> posts map (skip digests — they don't use tags meaningfully)
  const tagMap = new Map();
  for (const p of posts) {
    if (isDigestPost(p)) continue;
    for (const tag of p.tags || []) {
      if (!String(tag).trim()) continue;
      // 키는 슬러그다 — 표기만 다른 태그("censorship resistance" / "censorship-resistance")는
      // 같은 주소로 나가므로 여기서 합쳐야 한다. 표기별로 두면 뒤 것이 앞 페이지를 덮어쓴다.
      const key = tagSlug(tag);
      if (!tagMap.has(key)) tagMap.set(key, { display: tag, posts: [] });
      const entry = tagMap.get(key);
      if (!entry.posts.includes(p)) entry.posts.push(p);
    }
  }

  // Tag index page — all tags with post counts
  const sortedTags = [...tagMap.entries()].sort(
    ([a], [b]) => tagMap.get(b).posts.length - tagMap.get(a).posts.length || a.localeCompare(b)
  );

  const indexBody = `
${fullSiteBanner('https://news.txid.uk', 'View news.txid.uk')}
<h1>News tags</h1>
<p class="meta">${tagMap.size} unique tags across ${posts.length} posts.</p>
<ul>
${sortedTags
  .map(
    ([key, { display, posts: items }]) =>
      `<li><a href="${tagPath(display)}">${esc(display)}</a> (${items.length})</li>`
  )
  .join('\n')}
</ul>`;

  await emit(
    'news/tag/index.html',
    renderPage({
      title: 'News tags — txt.txid.uk',
      description: 'Browse news posts by tag',
      canonical: 'https://news.txid.uk',
      body: indexBody,
    })
  );

  // Per-tag pages
  for (const [, { display, posts: items }] of tagMap) {
    const tagBody = `
${fullSiteBanner('https://news.txid.uk', 'View news.txid.uk')}
<h1>Tag: ${esc(display)}</h1>
<p class="meta">${items.length} post${items.length === 1 ? '' : 's'}. <a href="/news/tag/">← all tags</a></p>
<ul class="posts">
${items
  .map(
    (p) => `<li>
<div class="title"><a href="${newsPostPath(p)}">${esc(p.title)}</a></div>
<div class="meta">${fmtDate(p.date)}${p.category ? ' · ' + esc(p.category) : ''}${p.summary ? ' — ' + esc(p.summary) : ''}</div>
</li>`
  )
  .join('\n')}
</ul>`;

    await emit(
      `news/tag/${tagSlug(display)}/index.html`,
      renderPage({
        title: `${display} — news tag — txt.txid.uk`,
        description: `News posts tagged ${display}`,
        canonical: 'https://news.txid.uk',
        body: tagBody,
      })
    );
  }

  return { count: tagMap.size };
}

// ── Learn pages ──
async function buildLearn(feed) {
  if (!feed) return { count: 0 };
  const posts = feed.posts || [];

  // Group by lang → section
  const byLang = new Map();
  for (const p of posts) {
    if (!byLang.has(p.lang)) byLang.set(p.lang, new Map());
    const bySection = byLang.get(p.lang);
    if (!bySection.has(p.section)) bySection.set(p.section, []);
    bySection.get(p.section).push(p);
  }

  // Top-level learn index
  const langSections = [];
  for (const [lang, sections] of byLang) {
    const sectionLinks = [];
    for (const [section, items] of sections) {
      sectionLinks.push(
        `<li><a href="/learn/${lang}/${section}/">${esc(section)}</a> (${items.length})</li>`
      );
    }
    langSections.push(
      `<h2>${esc(lang)}</h2><ul>${sectionLinks.join('')}</ul>`
    );
  }

  const learnIndexBody = `
${fullSiteBanner('https://learn.txid.uk', 'View learn.txid.uk')}
<h1>Learn</h1>
<p class="meta">Text-only mirror of <a href="https://learn.txid.uk">learn.txid.uk</a>. ${posts.length} posts across ${byLang.size} languages.</p>
${langSections.join('\n')}`;

  await emit(
    'learn/index.html',
    renderPage({
      title: 'Learn — txt.txid.uk',
      description: 'Text-only mirror of learn.txid.uk',
      canonical: 'https://learn.txid.uk',
      body: learnIndexBody,
    })
  );

  // Per-locale index. ⚠ 이게 없으면 _redirects 의 로케일 루트 규칙
  // (/en → /learn/en/)이 404 로 착지한다 - 순수 404 가 301→404 체인이 될
  // 뿐이라 크롤 예산만 더 쓴다(2026-09-07 실측·수정).
  for (const [lang, sections] of byLang) {
    const links = [];
    let total = 0;
    for (const [section, items] of sections) {
      total += items.length;
      links.push(`<li><a href="/learn/${lang}/${section}/">${esc(section)}</a> (${items.length})</li>`);
    }
    await emit(
      `learn/${lang}/index.html`,
      renderPage({
        title: `Learn (${lang}) — txt.txid.uk`,
        description: `Text-only mirror of learn.txid.uk (${lang})`,
        canonical: `https://learn.txid.uk/${lang}/`,
        body: `
${fullSiteBanner(`https://learn.txid.uk/${lang}/`, 'View on learn.txid.uk')}
<h1>Learn (${esc(lang)})</h1>
<p class="meta">${total} posts. <a href="/learn/">All languages</a></p>
<ul>${links.join('')}</ul>`,
      })
    );
  }

  // Section list pages and individual posts
  for (const [lang, sections] of byLang) {
    for (const [section, items] of sections) {
      // Section list
      const sectionBody = `
${fullSiteBanner(`https://learn.txid.uk/${lang}/${section}/`, 'View on learn.txid.uk')}
<h1>${esc(section)} (${esc(lang)})</h1>
<p class="meta">${items.length} entries.</p>
<ul class="posts">
${items
  .map(
    (p) => `<li>
<div class="title"><a href="${learnPostPath(p)}">${esc(p.title)}</a></div>
${p.summary ? `<div class="meta">${esc(p.summary)}</div>` : ''}
</li>`
  )
  .join('\n')}
</ul>`;

      await emit(
        `learn/${lang}/${section}/index.html`,
        renderPage({
          title: `${section} (${lang}) — txt.txid.uk`,
          canonical: `https://learn.txid.uk/${lang}/${section}/`,
          lang,
          body: sectionBody,
        })
      );

      // Individual posts
      for (const p of items) {
        const bodyHtml = renderMarkdown(rewriteLearnLinks(p.content));
        assertNoBareLearnLinks(bodyHtml, `learn/${p.lang}/${p.section}/${p.slug}`);
        const body = `
${fullSiteBanner(p.canonicalUrl)}
<h1>${esc(p.title)}</h1>
<p class="meta">${fmtDate(p.date)}${p.section ? ' · ' + esc(p.section) : ''} · ${esc(p.lang)}</p>
${p.summary ? `<p><em>${esc(p.summary)}</em></p><hr>` : ''}
${bodyHtml}
<p class="meta">Read on the full site: <a href="${esc(p.canonicalUrl)}">${esc(p.canonicalUrl)}</a></p>`;

        await emit(
          `learn/${lang}/${section}/${learnSlug(p.slug)}/index.html`,
          renderPage({
            title: `${p.title} — txt.txid.uk`,
            description: p.summary,
            canonical: p.canonicalUrl,
            lang,
            body,
            ogType: 'article',
          })
        );
      }
    }
  }

  return { count: posts.length };
}

// ── Landing page (with latest posts preview) ──
async function buildLanding(newsFeed, learnFeed) {
  const newsPosts = (newsFeed && newsFeed.posts) || [];
  const learnPosts = (learnFeed && learnFeed.posts) || [];

  const newsPreview = newsPosts
    .slice(0, 10)
    .map(
      (p) => `<li>
<div class="title"><a href="${newsPostPath(p)}">${esc(p.title)}</a></div>
<div class="meta">${fmtDate(p.date)}${p.category ? ' · ' + esc(p.category) : ''}${p.summary ? ' — ' + esc(p.summary) : ''}</div>
</li>`
    )
    .join('\n');

  const learnPreview = learnPosts
    .slice(0, 10)
    .map(
      (p) => `<li>
<div class="title"><a href="${learnPostPath(p)}">${esc(p.title)}</a></div>
<div class="meta">${esc(p.lang)} · ${esc(p.section)}${p.summary ? ' · ' + esc(p.summary) : ''}</div>
</li>`
    )
    .join('\n');

  const body = `
<h1>txt.txid.uk</h1>
<p>A text-only mirror of <a href="https://txid.uk">txid.uk</a>. No JavaScript, no tracking.</p>
<details><summary>Who it is for</summary>
<p>Built for readers who prefer unstyled content, screen readers, text browsers (Lynx, w3m), reader mode, and low-bandwidth connections.</p>
</details>

<h2>Latest News <a href="/news/">→ all ${newsPosts.length}</a></h2>
<ul class="posts">
${newsPreview}
</ul>

<h2>Latest from Learn <a href="/learn/">→ all ${learnPosts.length}</a></h2>
<ul class="posts">
${learnPreview}
</ul>

<h2>Feeds</h2>
<ul>
<li><a href="/feed.xml">RSS feed</a> — combined news and learn, latest 50 items</li>
</ul>

<h2>Censorship-resistant access</h2>
<p>Also available via:</p>
<h3>Tor hidden service (v3 onion)</h3>
<pre tabindex="0"><code>http://3gtfnkxog3gymzodli5bzzr5uwahklap3jldaqohowldtdlhwfbcdeid.onion/</code></pre>
<details class="meta"><summary>How to use</summary>
<p>Open in <a href="https://www.torproject.org/download/">Tor Browser</a>. Self-hosted reverse proxy fronted by Tor, no third party in the anonymity path.</p>
</details>
<h3>Gemini protocol</h3>
<pre tabindex="0"><code>gemini://gemini.txid.uk/</code></pre>
<details class="meta"><summary>How to use</summary>
<p>The entire mirror is also served over the <a href="https://geminiprotocol.net/">Gemini protocol</a> — a minimalist alternative to HTTP. No HTML, no CSS, no JavaScript, no cookies, no tracking. Requires a Gemini browser such as <a href="https://gmi.skyjake.fi/lagrange/">Lagrange</a> (desktop), <a href="https://github.com/makeworld-the-better-one/amfora">Amfora</a> (terminal), or <a href="https://ariane.app/">Ariane</a> (Android).</p>
</details>
<h3>Gopher protocol</h3>
<pre tabindex="0"><code>gopher://gopher.txid.uk/</code></pre>
<details class="meta"><summary>How to use</summary>
<p>The 1991 pre-web hypertext system. Pure text menus and files, zero formatting. Requires a Gopher client such as <a href="https://www.floodgap.com/overbite/">OverbiteWX</a>, Lagrange (which also speaks Gopher), or the terminal command <code>nc gopher.txid.uk 70</code>.</p>
</details>
<h3>IPFS (content-addressed)</h3>
<pre tabindex="0"><code>https://ipfs.io/ipns/k51qzi5uqu5djaf06lbcq4kmw5hzrhkhrvpuqvpynq0jlgeic8kq1mzmt0mhb2/</code></pre>
<details class="meta"><summary>How to use</summary>
<p>This mirror is also pinned to <a href="https://ipfs.tech/">IPFS</a>. Every byte is addressed by its content hash — no central authority can alter or take down a specific version. The IPNS link above tracks the latest build; a <a href="https://docs.ipfs.tech/concepts/ipfs-gateway/#public-gateways">public gateway</a> fetches from any peer that has the content. For direct peer access, run <code>ipfs</code> locally and use the same path.</p>
<p>The Gemini gemtext mirror is also pinned at <code>https://ipfs.io/ipns/k51qzi5uqu5djaf06lbcq4kmw5hzrhkhrvpuqvpynq0jlgeic8kq1mzmt0mhb2/gemini/</code> — content-addressed Gemini access without a Gemini server.</p>
</details>

<details class="about"><summary>About this mirror</summary>
<p>Every page here has a <code>&lt;link rel="canonical"&gt;</code> pointing back to the original. Search engines should index the originals; this mirror is a companion, not a replacement.</p>
<p>Rebuilt as part of the news.txid.uk / learn.txid.uk deploy chain; may lag the originals until their next deploy.</p>
</details>
<p class="meta">Last built: ${new Date().toISOString()}</p>`;

  await emit(
    'index.html',
    renderPage({
      title: 'txt.txid.uk — text-only mirror',
      description: 'Text-only mirror of the txid.uk ecosystem',
      canonical: SITE_URL,
      body,
    })
  );
}

// ── RSS feed ──
function rssItem(p, txtPath) {
  const fullUrl = `${SITE_URL}${txtPath}`;
  return `
    <item>
      <title>${esc(p.title)}</title>
      <link>${fullUrl}</link>
      <guid isPermaLink="true">${fullUrl}</guid>
      <pubDate>${toRssDate(p.date)}</pubDate>
      <description>${esc(p.summary || '')}</description>${p.category ? `\n      <category>${esc(p.category)}</category>` : ''}
    </item>`;
}

async function buildFeed(newsFeed, learnFeed) {
  const combined = [];
  if (newsFeed) {
    for (const p of (newsFeed.posts || []).slice(0, 30)) {
      combined.push({ post: p, path: newsPostPath(p) });
    }
  }
  if (learnFeed) {
    for (const p of (learnFeed.posts || []).slice(0, 20)) {
      combined.push({ post: p, path: learnPostPath(p) });
    }
  }
  combined.sort((a, b) => {
    const da = a.post.date ? new Date(a.post.date).getTime() : 0;
    const db = b.post.date ? new Date(b.post.date).getTime() : 0;
    return db - da;
  });

  const items = combined.map(({ post, path }) => rssItem(post, path)).join('');
  const now = new Date().toUTCString();
  const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>txt.txid.uk — Text-only mirror</title>
    <link>${SITE_URL}</link>
    <description>Text-only mirror of the txid.uk ecosystem. News, learn, and more.</description>
    <language>en</language>
    <lastBuildDate>${now}</lastBuildDate>
    <generator>txt.txid.uk builder</generator>
    <atom:link href="${SITE_URL}/feed.xml" rel="self" type="application/rss+xml"/>${items}
  </channel>
</rss>`;

  await emit('feed.xml', rss);
}

// ── favicon ──
// 이 빌드는 모든 산출물을 코드로 만들기 때문에 정적 복사 단계가 없다.
// 브랜드 마크 정본은 Google Drive `AI-Assistant-Archive/Weblog/favicon.ico` 이고
// 그 사본을 `assets/` 에 두고 여기서 내보낸다.
// ⚠ 다른 emit 들처럼 함수로 두고 main 흐름에서 부를 것. 모듈 최상위에 두면
//   아래 `rm(DIST)` 보다 먼저 실행돼 방금 쓴 파일이 지워진다(실제로 그랬다).
async function buildFavicon() {
  const src = new URL('../assets/favicon.ico', import.meta.url);
  await copyFile(src, join(DIST, 'favicon.ico'));
}

// ── robots.txt ──
async function buildRobots() {
  const body = `User-agent: *
Disallow:
`;
  await emit('robots.txt', body);
}

// ── _headers (Cloudflare Pages security headers) ──
// CSP pins the single inline <style> block by sha256 — no 'unsafe-inline',
// matching the ecosystem strict-CSP standard. Keep each line well under the
// 2KB Cloudflare Pages limit (lines over it are silently dropped).
async function buildHeaders() {
  const body = `/*
  Content-Security-Policy: default-src 'none'; style-src 'sha256-${CSS_SHA256}'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'
  X-Frame-Options: DENY
  Permissions-Policy: camera=(), microphone=(), geolocation=()
`;
  await emit('_headers', body);
}

// ── _redirects (Cloudflare Pages) ──
// learn 미러가 /learn/ 접두사로 이사하기 전의 루트 로케일 경로가 구글에
// 남아 404 를 낸다(GSC 2026-09-06 경고, 실측 /ja/ideas/self-ownership/).
// 현 구조에는 루트 /en|/ko|/ja 가 없으므로 전부 접두사 붙여 301.
// ⚠ `/en/*` 는 리터럴 `/en/` 접두사를 요구해서 슬래시 없는 `/en` 은 안 걸린다
//   (라이브 404 실측) - 로케일 루트 3줄을 따로 둔다.
async function buildRedirects() {
  const body = `/en /learn/en/ 301
/ko /learn/ko/ 301
/ja /learn/ja/ 301
/en/* /learn/en/:splat 301
/ko/* /learn/ko/:splat 301
/ja/* /learn/ja/:splat 301
`;
  await emit('_redirects', body);
}

// ── sitemap.xml ── (2026-09-16 제거)
// ⚠ 다시 만들지 말 것. 이 사이트는 template.mjs 79행에서 **전 페이지에**
//   `noindex, follow` 를 박는다 — 원본(news/learn)만 색인시키고 이 미러는
//   색인시키지 않는 것이 방침이다(README). 그런데 사이트맵은 «이 URL 들을
//   색인해 달라»는 신호라 방침과 정면으로 모순된다. 크롤러가 991개 URL 을
//   전부 훑고 전부 'noindex 로 제외' 로 쌓이는 낭비만 남았다.
//   robots 의 `Sitemap:` 줄은 bb118b1(9/14)에서 이미 지웠고, 이번에 산출물
//   자체를 끊는다. 미러도 색인시키기로 방침이 바뀌면 noindex 를 먼저 걷어낼 것.

// ── 404 page ──
async function build404() {
  const body = `
<h1>Page not found</h1>
<p>The page you're looking for doesn't exist on this text-only mirror.</p>
<ul>
<li><a href="/">Return to the landing page</a></li>
<li><a href="/news/">Browse news</a></li>
<li><a href="/learn/">Browse learn</a></li>
</ul>
<p class="meta">If you expected a specific post here, it may exist on <a href="https://txid.uk">txid.uk</a> but not yet be mirrored. This mirror only includes published content from news.txid.uk and learn.txid.uk.</p>`;

  await emit(
    '404.html',
    renderPage({
      title: 'Not found — txt.txid.uk',
      description: 'Page not found',
      body,
    })
  );
}

// ── Main ──
async function main() {
  console.log('txt.txid.uk builder');
  console.log('  NEWS_FEED_URL =', NEWS_FEED_URL);
  console.log('  LEARN_FEED_URL =', LEARN_FEED_URL);

  console.log('Fetching feeds...');
  const [newsFeed, learnFeed] = await Promise.all([
    fetchFeed(NEWS_FEED_URL),
    fetchFeed(LEARN_FEED_URL),
  ]);
  assertFeedFloor(newsFeed, learnFeed);

  // 하한 검사 뒤에 비운다 — 피드가 비어 실패한 빌드가 옛 산출물을 지우면 단독 rsync --delete 가 미러를 비운다.
  await sweepStaleBuildDirs(FINAL);
  await rm(DIST, { recursive: true, force: true });
  await mkdir(DIST, { recursive: true });

  console.log('Generating pages...');
  const [newsRes, learnRes, tagRes] = await Promise.all([
    buildNews(newsFeed),
    buildLearn(learnFeed),
    buildNewsTags(newsFeed),
  ]);

  await buildLanding(newsFeed, learnFeed);
  await buildFeed(newsFeed, learnFeed);
  await buildFavicon();
  await buildRobots();
  await buildHeaders();
  await buildRedirects();
  await build404();

  await swapIn(DIST, FINAL);

  console.log(
    `Done. ${newsRes.count} news + ${newsRes.digests} digests + ${learnRes.count} learn + ${tagRes.count} tag pages, plus feed.xml, robots.txt, 404.html -> ${FINAL}`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
