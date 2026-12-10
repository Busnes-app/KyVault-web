#!/usr/bin/env bash
# Builds the shared X-Wing helper (ky-primitives cmd/pqwasm, pinned in apps/web/pqwasm/go.mod)
# into apps/web/pqwasm/out for the Krotri build. Output only: never commit it.
set -euo pipefail
cd "$(dirname "$0")/../pqwasm"
mkdir -p out
GOOS=js GOARCH=wasm CGO_ENABLED=0 go build -trimpath -buildvcs=false -ldflags='-s -w -buildid=' \
  -o out/pq.wasm github.com/Busnes-app/ky-primitives/cmd/pqwasm
cp "$(go env GOROOT)/lib/wasm/wasm_exec.js" out/wasm_exec.js
chmod 0644 out/pq.wasm out/wasm_exec.js
