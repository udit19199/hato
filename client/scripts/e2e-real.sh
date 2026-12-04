#!/usr/bin/env bash
set -euo pipefail

if [ $# -ne 2 ]; then
  echo "usage: $0 <workspace> <model>" >&2
  exit 2
fi
workspace=$(cd "$1" && pwd)
model=$2
client=$(cd "$(dirname "$0")/.." && pwd)
core=$(cd "$client/../core" && pwd)

if [ "$(uname)" = Darwin ]; then
  keys="$HOME/Library/Application Support/Hato"
  [ -f "$keys/pi/agent/models.json" ] && keys="$keys/pi/agent"
else
  keys="${XDG_STATE_HOME:-$HOME/.local/state}/hato"
fi
auth=${HATO_AUTH:-$keys/auth.json}
models=${HATO_MODELS:-$keys/models.json}

bots=()
for file in "$workspace"/.agents/bots/*.md; do
  [ -e "$file" ] || continue
  name=$(sed -n 's/^name:[[:space:]]*//p' "$file" | head -n 1)
  bots+=("${name:-$(basename "$file" .md)}")
done
if [ ${#bots[@]} -eq 0 ]; then
  echo "FAIL setup: no bot files in $workspace/.agents/bots"
  exit 1
fi

out="$client/target/e2e-real/$(date +%d-%m-%Y-%H%M%S)"
mkdir -p "$out"
state=$(mktemp -d "${TMPDIR:-/tmp}/hato-real.XXXXXX")
node "$core/src/server.ts" --state "$state" --workspace "$workspace" --model "$model" --auth "$auth" --models "$models" \
  </dev/null >"$out/core.log" 2>&1 &
pid=$!
cleanup() {
  kill "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
  rm -rf "$state"
}
trap cleanup EXIT

for _ in $(seq 300); do
  [ -S "$state/control.sock" ] && break
  if ! kill -0 "$pid" 2>/dev/null; then
    echo "FAIL setup: the core exited: $(tail -n 1 "$out/core.log")"
    exit 1
  fi
  sleep 0.1
done
if [ ! -S "$state/control.sock" ]; then
  echo "FAIL setup: the core made no socket in 30 seconds"
  exit 1
fi

echo "core: $model, workspace $workspace, bots: ${bots[*]}"
cd "$client"
cargo build --tests --quiet
status=0
HATO_E2E_SOCKET="$state/control.sock" \
HATO_E2E_BOT="${bots[0]}" \
HATO_E2E_SECOND="${bots[1]:-}" \
HATO_E2E_PROMPT="${HATO_E2E_PROMPT:-Reply with exactly: ok. Use no tools.}" \
HATO_E2E_EXPECT="${HATO_E2E_EXPECT:-ok}" \
HATO_E2E_OUT="$out" \
  cargo test --quiet --test e2e real_model -- --ignored --exact --nocapture >"$out/test.log" 2>&1 || status=$?
grep -E '^(PASS|FAIL|SKIP) ' "$out/test.log" || tail -n 20 "$out/test.log"
echo "PNGs, core log and test log: $out"
exit "$status"
