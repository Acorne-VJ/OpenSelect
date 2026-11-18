#!/bin/bash
# Owner: bash scripts/w3-oauth-launch.sh --real
# Credentials remain in the private directory printed below; do not share its contents.
set -eu
project="$(cd "$(dirname "$0")/.." && pwd -P)"
mode="${1:-}"
case "$mode" in
  --real) [ "$#" -eq 1 ] || exit 64; bun="$(command -v bun)"; path='/usr/bin:/bin:/usr/sbin:/sbin'; issuer=''; local_url='' ;;
  --local) [ "$#" -eq 2 ] || exit 64; bun="${W3_BUN:?}"; path="${W3_TEST_OPEN_DIR:?}:/usr/bin:/bin:/usr/sbin:/sbin"; issuer="$2"; local_url="$2" ;;
  --verify) [ "$#" -eq 2 ] || exit 64; bun="$(command -v bun)"; path='/usr/bin:/bin:/usr/sbin:/sbin'; issuer=''; local_url=''; root="$2"; mode=--real; verify=yes ;;
  --verify-local) [ "$#" -eq 3 ] || exit 64; bun="${W3_BUN:?}"; path='/usr/bin:/bin:/usr/sbin:/sbin'; issuer="$3"; local_url="$3"; root="$2"; mode=--local; verify=yes ;;
  *) printf '%s\n' 'Choose --real, --local URL, --verify ROOT or --verify-local ROOT URL' >&2; exit 64 ;;
esac
umask 077
if [ "${verify:-no}" = yes ]; then
  case "$root" in /*) ;; *) printf '%s\n' 'W3 isolation guard rejected launch' >&2; exit 64 ;; esac
  set -- "$project/scripts/w3-oauth-verify.ts"
else
  temp="${TMPDIR:-/tmp}"
  root="$(mktemp -d "${temp%/}/openselect-w3-oauth.XXXXXX")"
  mkdir "$root/home" "$root/codex"
  printf 'W3 isolation directory: %s\n' "$root"
  set -- "$project/src/cli.ts" login chatgpt
fi
exec /usr/bin/env -i HOME="$root/home" CODEX_HOME="$root/codex" OPENSELECT_DB_PATH="$root/home/data.sqlite" W3_ROOT="$root" W3_MODE="$mode" W3_LOCAL_URL="$local_url" OPENSELECT_CHATGPT_ISSUER="$issuer" OPENSELECT_CHATGPT_PROXY='' PATH="$path" TMPDIR="${TMPDIR:-/tmp/}" /usr/bin/nice -n 10 "$bun" --preload "$project/scripts/w3-oauth-guard.ts" "$@"
