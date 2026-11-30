# txt.txid.uk

Text-only mirror of the txid.uk ecosystem. Plain HTML, minimal CSS (~1KB), zero JavaScript. No framework, no build tool dependencies.

## Sources

- `https://news.txid.uk/txt-feed.json`: news posts
- `https://learn.txid.uk/txt-feed.json`: learn articles, guides, books, etc.

## Design

Modeled on text.npr.org and legiblenews.com. Pages rely on the browser's default styles.

## Build

```bash
npm test              # unit tests (node --test)
npm run build         # writes dist/
npm run build:gemini  # writes dist-gemini/
npm run build:gopher  # writes dist-gopher/
npm run deploy        # all builds, then Cloudflare Pages, Gemini, Gopher, IPFS, health check
```

Builds read both feeds and generate static files. No database, no runtime. Set `NEWS_FEED_URL` / `LEARN_FEED_URL` to point at other feeds.

`npm run deploy` uploads `dist/` to Cloudflare Pages with `scripts/deploy-pages.sh` (token from `CLOUDFLARE_API_TOKEN`, then the macOS keychain, else wrangler's own login). It then syncs the Gemini and Gopher builds to their server and publishes `dist/` to IPFS under a fixed IPNS name (`scripts/sync-*.sh`).

A push to `main` runs `.github/workflows/build.yml`: tests and builds against the live feeds, no deploy.

## Sync

`txt.txid.uk` rebuilds when news.txid.uk or learn.txid.uk is deployed locally: their `npm run deploy` has a `postdeploy` step that runs this repo's `npm run deploy`. There is no Cloudflare Pages deploy hook: origin deploys that go out via push → GitHub Actions do not rebuild this mirror, so it can lag until the next local deploy.

## Canonical URLs

Every page includes `<link rel="canonical">` pointing back to the original site, so search engines index the original.
