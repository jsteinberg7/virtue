#!/bin/sh
set -eu
runtime="$(cd "$1" && pwd)/Virtue.app/Contents/Resources/OpenCode/runtime"
here=$(cd "$(dirname "$0")" && pwd)
home=$(mktemp -d)
trap 'rm -rf "$home"' EXIT
cd "$home"
for test in check.mjs cloud-check.mjs; do
    env -i HOME="$home" CFFIXED_USER_HOME="$home" TMPDIR="$home" PATH=/usr/bin:/bin BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 \
        /usr/bin/sandbox-exec -p '(version 1)(allow default)(deny network*)' "$runtime" --no-install "$here/$test"
done
