#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
check_dir=$(mktemp -d /tmp/hato-bot-chats.XXXXXX)
xcrun swiftc -o "$check_dir/check" \
  hato/Agents/*.swift hato/Conversations/*.swift \
  hato/Pi/*.swift \
  scripts/BotChatsCheck.swift
cp hato/Pi/hato-pi.ts "$check_dir/hato-pi.ts"
# Reuse installed code, but keep credentials and session writes in the isolated home.
mkdir -p "$check_dir/Library/Application Support/Hato/pi"
ln -s "$HOME/Library/Application Support/Hato/pi/runtime" \
  "$check_dir/Library/Application Support/Hato/pi/runtime"
# models.json holds no secret: pi reads Relay's key at request time.
mkdir -p "$check_dir/Library/Application Support/Hato/pi/agent"
cp "$HOME/Library/Application Support/Hato/pi/agent/models.json" \
  "$check_dir/Library/Application Support/Hato/pi/agent/"
CFFIXED_USER_HOME="$check_dir" "$check_dir/check"
