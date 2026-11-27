#!/usr/bin/env bash
# dist 를 Cloudflare Pages(txt-txid-uk)에 올린다. `npm run deploy` 가 부른다.
#
# 토큰: 환경변수 CLOUDFLARE_API_TOKEN → 키체인 기본 검색 → 로그인 키체인 경로 지정 순.
#   백그라운드·원격 세션은 키체인 검색 목록에 로그인 키체인이 없다(security 44) — 경로를 지정하면
#   풀려 있는 동안 읽힌다. 2026-11-27 에 그런 세션에서 wrangler 가 «토큰이 필요하다» 로 멈췄다.
#   어디서도 못 읽으면 그대로 wrangler 를 부른다(터미널에서는 wrangler 자체 로그인을 쓴다).
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -z "${CLOUDFLARE_API_TOKEN:-}" ]; then
  CLOUDFLARE_API_TOKEN=$(security find-generic-password -s CLOUDFLARE_API_TOKEN -w 2>/dev/null \
    || security find-generic-password -s CLOUDFLARE_API_TOKEN -w "$HOME/Library/Keychains/login.keychain-db" 2>/dev/null || true)
fi
if [ -n "$CLOUDFLARE_API_TOKEN" ]; then
  export CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID=${CLOUDFLARE_ACCOUNT_ID:-0be0b40c530d79edcb5d069fe308bb4a}
fi

exec npx wrangler pages deploy dist --project-name=txt-txid-uk --branch=main
