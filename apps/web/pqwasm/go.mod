// Pins the shared browser X-Wing helper (ky-primitives cmd/pqwasm) for the Krotri build.
// scripts/build-pqwasm.sh compiles it; the WASM is build output and never committed.
module github.com/Busnes-app/KyVault-web/pqwasm

go 1.26.6

require github.com/Busnes-app/ky-primitives v0.13.1
