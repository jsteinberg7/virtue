#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
if [ "$#" -gt 1 ] || { [ "$#" -eq 1 ] && [ "$1" != "--live-models" ]; }; then
    echo "Usage: tests/run-storage-model.sh [--live-models]" >&2
    exit 2
fi
scratch=$(mktemp -d "${TMPDIR:-/tmp}/virtue-storage-model.XXXXXX")
trap 'rm -rf "$scratch"' EXIT
. ./AgentKit/build-env.sh
swiftc_with_agentkit -enable-bare-slash-regex Reflection.swift JournalSearch.swift tests/ReflectionCheck.swift -o "$scratch/reflection-check"
"$scratch/reflection-check"
swiftc_with_agentkit -O Reflection.swift JournalSearch.swift tests/JournalSearchCheck.swift -o "$scratch/search-check"
"$scratch/search-check"
swiftc DiskImage.swift Vault.swift JournalLibrary.swift tests/VaultCheck.swift -o "$scratch/vault-check"
"$scratch/vault-check"
swiftc_with_agentkit Reflection.swift JournalSearch.swift tests/AppCommandCheck.swift -o "$scratch/command-check"
"$scratch/command-check"
if [ "${1:-}" = "--live-models" ]; then
    "$scratch/command-check" 'Apple · On Device'
    "$scratch/command-check" 'qwen3:0.6b'
    swiftc_with_agentkit Reflection.swift JournalSearch.swift tests/LocalModelCheck.swift -o "$scratch/model-check"
    "$scratch/model-check" 'Apple · On Device'
    "$scratch/model-check" 'qwen3:0.6b'
else
    echo 'SKIP live Apple and Qwen checks (pass --live-models).'
fi
