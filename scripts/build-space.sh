#!/usr/bin/env sh
# Assemble the files a Hugging Face Docker Space needs into one folder.
# Usage: sh scripts/build-space.sh [output-dir]   (default: dist/space)
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
out=${1:-"$root/dist/space"}
mkdir -p "$out"
cp "$root/Dockerfile" "$root/.dockerignore" "$root/package.json" "$root/server.js" "$out/"
cp "$root/deploy/huggingface/README.md" "$out/README.md"
echo "Space files ready in $out"
