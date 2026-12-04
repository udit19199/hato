#!/bin/bash
# Usage: bash client/scripts/copy-core.sh <dest>  (copies the core and its production dependencies into <dest>)
set -euo pipefail

core="$(cd "$(dirname "$0")/../../core" && pwd)"
dest="${1:?destination folder required}"

mkdir -p "$dest"
cp -R "$core/src" "$core/bin" "$core/package.json" "$core/package-lock.json" "$dest/"
(cd "$dest" && npm ci --omit=dev)
