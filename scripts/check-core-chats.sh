#!/bin/bash
# Runs Udit's real crew through the core, in an isolated home: the bots are the
# workspace's .agents/agents files and they keep pi's default tools, so this
# sends one read-only question and nothing else.
# Usage: check-core-chats.sh [evidence folder]   (HATO_WORKSPACE overrides the workspace)
set -euo pipefail
cd "$(dirname "$0")/.."
check_dir=$(mktemp -d /tmp/hato-core-chats.XXXXXX)
workspace="${HATO_WORKSPACE:-$HOME/Hato}"
evidence="${1:-$check_dir/evidence}"
mkdir -p "$evidence"
xcrun swiftc -o "$check_dir/check" \
  hato/Agents/*.swift hato/Conversations/*.swift \
  hato/Pi/*.swift hato/Core/*.swift \
  scripts/CoreChatsCheck.swift
# Reuse installed code, but keep credentials and session writes in the isolated home.
mkdir -p "$check_dir/Library/Application Support/Hato/pi/agent"
ln -s "$HOME/Library/Application Support/Hato/pi/runtime" \
  "$check_dir/Library/Application Support/Hato/pi/runtime"
# models.json holds no secret: Relay's key is read at request time, from "~" —
# which this isolated home moves, so point it at the real one.
ln -s "$HOME/.relay" "$check_dir/.relay"
cp "$HOME/Library/Application Support/Hato/pi/agent/models.json" \
  "$check_dir/Library/Application Support/Hato/pi/agent/"
# The app reaches the core through this symlink, here pointing at the repo.
ln -s "$PWD/core" "$check_dir/Library/Application Support/Hato/core"
# The isolated home moves "~", so the workspace goes in as an absolute path.
status=0
HATO_WORKSPACE="$workspace" HATO_EVIDENCE="$evidence" CFFIXED_USER_HOME="$check_dir" \
  "$check_dir/check" 2>"$evidence/core-stderr.log" | tee "$evidence/check-stdout.log" || status=$?
# The core logs the bots it loaded itself; the app's list alone would not prove that.
crew="brook, chopper, franky, jinbei, luffy, nami, robin, sanji, sonnet, usopp, zoro"
if grep -qF "bots loaded (11): $crew" "$evidence/core-stderr.log"; then
  echo "PASS: the core loaded all eleven bot files" | tee -a "$evidence/check-stdout.log"
else
  echo "FAIL: the core did not log all eleven bots — see $evidence/core-stderr.log" | tee -a "$evidence/check-stdout.log"
  status=1
fi
echo "evidence: $evidence"
exit "$status"
