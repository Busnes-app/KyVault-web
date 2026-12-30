#!/usr/bin/env bash
# The vendored SDK package and its patch are the reviewed ones, and npm installs that package.
set -euo pipefail
cd "$(dirname "$0")/../vendor/sdk-internal"

if command -v sha256sum >/dev/null; then
  sha256sum --check SHA256SUMS
else
  shasum -a 256 --check SHA256SUMS
fi

package="$(awk '$2 ~ /\.tgz$/ { print $2 }' SHA256SUMS)"
integrity="sha512-$(openssl dgst -sha512 -binary "$package" | openssl base64 -A)"
PACKAGE="file:vendor/sdk-internal/$package" INTEGRITY="$integrity" node -e '
  const { PACKAGE, INTEGRITY } = process.env;
  const wanted = require("../../package.json").dependencies["@bitwarden/sdk-internal"];
  const locked = require("../../package-lock.json").packages["node_modules/@bitwarden/sdk-internal"];
  if (wanted !== PACKAGE || locked.resolved !== PACKAGE || locked.integrity !== INTEGRITY) {
    console.error("package.json or package-lock.json does not name the vendored SDK package");
    process.exit(1);
  }
'
