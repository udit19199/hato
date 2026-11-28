#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
check_dir=$(mktemp -d /tmp/maestro-core-chats.XXXXXX)
xcrun swiftc -o "$check_dir/check" \
  maestro/Agents/*.swift maestro/Conversations/*.swift \
  maestro/Pi/*.swift maestro/Core/*.swift \
  scripts/CoreChatsCheck.swift
# Reuse installed code, but keep credentials and session writes in the isolated home.
mkdir -p "$check_dir/Library/Application Support/Maestro/pi/agent"
ln -s "$HOME/Library/Application Support/Maestro/pi/runtime" \
  "$check_dir/Library/Application Support/Maestro/pi/runtime"
# models.json holds no secret: Relay's key is read at request time.
cp "$HOME/Library/Application Support/Maestro/pi/agent/models.json" \
  "$check_dir/Library/Application Support/Maestro/pi/agent/"
# The app reaches the core through this symlink, here pointing at the repo.
ln -s "$PWD/core" "$check_dir/Library/Application Support/Maestro/core"
CFFIXED_USER_HOME="$check_dir" "$check_dir/check"
