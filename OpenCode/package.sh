#!/bin/sh
set -eu
mkdir -p "$1"
dest=$(cd "$1" && pwd)
cd "$(dirname "$0")"
case "$(uname -m)" in
    arm64) arch=aarch64 ;;
    x86_64) arch=x64 ;;
    *) echo 'Unsupported Mac architecture' >&2; exit 1 ;;
esac
runtime="node_modules/@oven/bun-darwin-$arch/bin/bun"
if [ ! -x "$runtime" ] || ! cmp -s package-lock.json node_modules/.virtue-package-lock; then
    npm ci --include=optional --ignore-scripts --no-audit --no-fund
    cp package-lock.json node_modules/.virtue-package-lock
fi
"$runtime" --no-install build.mjs "$dest"
mv "$dest/host.js" "$dest/host.mjs"
install -m 755 "$runtime" "$dest/runtime"

# Read only the pinned SDK's offline catalogs, never the builder's accounts.
here=$PWD
home=$(mktemp -d)
trap 'find "$home" -depth -delete' EXIT
cd "$home"
run_offline() {
    env -i HOME="$home" CFFIXED_USER_HOME="$home" TMPDIR="$home" PATH=/usr/bin:/bin BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 \
        /usr/bin/sandbox-exec -p '(version 1)(allow default)(deny network*)' \
        "$dest/runtime" --no-install "$here/$1" "$dest/models.json"
}
run_offline catalog.mjs
run_offline catalog-check.mjs
