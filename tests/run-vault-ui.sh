#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
scratch=$(mktemp -d "${TMPDIR:-/tmp}/virtue-ui.XXXXXX")
trap 'rm -rf "$scratch"' EXIT
VIRTUE_VAULT_UI_TEST=1 ./build.sh "$scratch/VaultCheck.app"
"$scratch/VaultCheck.app/Contents/MacOS/Virtue" --smoke-test
"$scratch/VaultCheck.app/Contents/MacOS/Virtue" --smoke-test --touch-id-launch-fixture
