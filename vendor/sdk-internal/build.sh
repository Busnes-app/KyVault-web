#!/usr/bin/env bash
# Builds our @bitwarden/sdk-internal package: one upstream commit plus ky-v2-keys.patch.
# Runs inside the container that Dockerfile describes: build.sh <out-dir>
set -euo pipefail
out="$1"
commit=4a9eb239fa7f63132ad7a32cce9aeb5fae252243
version=0.2.0-main.1126-ky.1
here="$(cd "$(dirname "$0")" && pwd)"

# The path is part of the binary, so it is always the same one.
rm -rf /build/sdk && mkdir -p /build/sdk && cd /build/sdk
git init -q
git fetch -q --depth 1 https://github.com/bitwarden/sdk-internal "$commit"
git checkout -q FETCH_HEAD
[ "$(git rev-parse HEAD)" = "$commit" ]
patch -p1 --fuzz=2 <"$here/ky-v2-keys.patch"

export SDK_VERSION="$version (${commit:0:7})"
npm ci --ignore-scripts --no-audit --no-fund
./crates/bitwarden-wasm-internal/build.sh -r

cd crates/bitwarden-wasm-internal/npm
npm version --no-git-tag-version --allow-same-version "$version" >/dev/null
npm pack --silent --pack-destination "$out"
cd "$out" && sha256sum ./*.tgz | tee SHA256SUMS
