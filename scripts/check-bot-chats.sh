#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
check_dir=$(mktemp -d /tmp/staff-bot-chats.XXXXXX)
xcrun swiftc -o "$check_dir/check" \
  staff/Agents/*.swift staff/Conversations/*.swift \
  staff/Pi/*.swift \
  scripts/BotChatsCheck.swift
cp staff/Pi/staff-pi.ts "$check_dir/staff-pi.ts"
# Reuse installed code, but keep credentials and session writes in the isolated home.
mkdir -p "$check_dir/Library/Application Support/Staff/pi"
ln -s "$HOME/Library/Application Support/Staff/pi/runtime" \
  "$check_dir/Library/Application Support/Staff/pi/runtime"
# models.json holds no secret: pi reads Relay's key at request time.
mkdir -p "$check_dir/Library/Application Support/Staff/pi/agent"
cp "$HOME/Library/Application Support/Staff/pi/agent/models.json" \
  "$check_dir/Library/Application Support/Staff/pi/agent/"
CFFIXED_USER_HOME="$check_dir" "$check_dir/check"
