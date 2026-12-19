#!/usr/bin/env bash
# Reproducibly verifies that apps/browser matches upstream bitwarden/clients@web-v2026.10.1
# (commit 91214c3b978edb5496a32a946451960fe7d44531), listing every added/modified/deleted file
# and confirming zero bitwarden_license or commercial SDK references exist.
set -euo pipefail

UPSTREAM_REPO="${UPSTREAM_REPO:-https://github.com/bitwarden/clients.git}"
UPSTREAM_TAG="${UPSTREAM_TAG:-web-v2026.10.1}"
UPSTREAM_COMMIT="${UPSTREAM_COMMIT:-91214c3b978edb5496a32a946451960fe7d44531}"

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
LOCAL_DIR="$ROOT/apps/browser"

# Exact allowlist of files intentionally added or modified vs. upstream bitwarden/clients@91214c3b.
ALLOWED_DIFFS=(
  "docs/permissions.md"
  "scripts/verify-upstream-fidelity.sh"
  "src/ky-baseline-guards.spec.ts"
  "src/manifest.json"
  "src/manifest.v3.json"
  "src/platform/services/browser-initial-install.service.spec.ts"
  "src/platform/services/browser-initial-install.service.ts"
  "webpack.base.js"
)

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

echo "Fetching upstream apps/browser from $UPSTREAM_REPO @ $UPSTREAM_TAG ($UPSTREAM_COMMIT)..."
git clone --quiet --filter=blob:none --no-checkout --depth 1 --branch "$UPSTREAM_TAG" \
  "$UPSTREAM_REPO" "$tmp/upstream"
git -C "$tmp/upstream" sparse-checkout set --cone apps/browser
git -C "$tmp/upstream" checkout --quiet

resolved="$(git -C "$tmp/upstream" rev-parse HEAD)"
if [ "$resolved" != "$UPSTREAM_COMMIT" ]; then
  echo "ERROR: tag $UPSTREAM_TAG resolved to $resolved, expected $UPSTREAM_COMMIT" >&2
  exit 1
fi
echo "Verified upstream commit: $resolved"

UPSTREAM_DIR="$tmp/upstream/apps/browser"

python3 - "$UPSTREAM_DIR" "$LOCAL_DIR" >"$tmp/diffs.txt" <<'PY'
import filecmp, os, sys
up, loc = sys.argv[1], sys.argv[2]
ignore = {"build", "dist", "node_modules"}
out = []
def walk(rel):
    u = os.path.join(up, rel) if rel else up
    l = os.path.join(loc, rel) if rel else loc
    u_entries = set(os.listdir(u)) - ignore if os.path.isdir(u) else set()
    l_entries = set(os.listdir(l)) - ignore if os.path.isdir(l) else set()
    for name in sorted(u_entries | l_entries):
        sub = f"{rel}/{name}" if rel else name
        up_p, loc_p = os.path.join(up, sub), os.path.join(loc, sub)
        if name not in l_entries:
            out.append(f"D\t{sub}")
        elif name not in u_entries:
            if os.path.isdir(loc_p):
                for r, dirs, files in os.walk(loc_p):
                    dirs[:] = sorted(d for d in dirs if d not in ignore)
                    for f in sorted(files):
                        out.append(f"A\t{os.path.relpath(os.path.join(r, f), loc)}")
            else:
                out.append(f"A\t{sub}")
        elif os.path.isdir(up_p) and os.path.isdir(loc_p):
            walk(sub)
        elif os.path.isdir(up_p) != os.path.isdir(loc_p) or not filecmp.cmp(up_p, loc_p, shallow=False):
            out.append(f"M\t{sub}")
walk("")
for line in out:
    print(line)
PY

upstream_count="$(find "$UPSTREAM_DIR" -type f | wc -l | tr -d ' ')"
diff_count="$(wc -l <"$tmp/diffs.txt" | tr -d ' ')"
echo "Upstream file count: $upstream_count"
echo "Differences vs. upstream ($diff_count files):"

unexpected=0
while IFS= read -r line; do
  [ -z "$line" ] && continue
  echo "  $line"
  rel="${line#*$'\t'}"
  allowed=0
  for ok in "${ALLOWED_DIFFS[@]}"; do
    if [ "$rel" = "$ok" ]; then
      allowed=1
      break
    fi
  done
  if [ "$allowed" -ne 1 ]; then
    echo "ERROR: unexpected diff outside allowlist: $line" >&2
    unexpected=1
  fi
done <"$tmp/diffs.txt"

if [ "$unexpected" -ne 0 ]; then
  exit 1
fi

# Verify zero bitwarden_license files/imports or commercial-sdk dependencies in apps/browser.
if [ -d "$ROOT/bitwarden_license" ]; then
  echo "ERROR: bitwarden_license directory must not exist" >&2
  exit 1
fi
if grep -rnE "bitwarden_license|@bitwarden/bit-|@bitwarden/commercial-sdk" \
  "$LOCAL_DIR/src" "$LOCAL_DIR/webpack" "$LOCAL_DIR/webpack.base.js" "$LOCAL_DIR/webpack.config.js" \
  "$LOCAL_DIR/tsconfig.json" "$LOCAL_DIR/tsconfig.build.json" "$LOCAL_DIR/tsconfig.spec.json" \
  "$LOCAL_DIR/package.json" 2>/dev/null | grep -v "build:bit" | grep -v "dist:bit" | grep -v "ky-baseline-guards.spec.ts"; then
  echo "ERROR: unexpected commercial/bitwarden_license reference found" >&2
  exit 1
fi

echo "PASS: upstream fidelity verified ($diff_count allowlisted diffs out of $upstream_count files; 0 bitwarden_license references)."
