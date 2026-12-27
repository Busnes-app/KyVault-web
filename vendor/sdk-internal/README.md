# Vendored `@bitwarden/sdk-internal`

`package.json` installs the `.tgz` in this folder instead of the package on npm. It is built from
<https://github.com/bitwarden/sdk-internal> at commit `4a9eb239fa7f63132ad7a32cce9aeb5fae252243`
(published by Bitwarden as `0.2.0-main.1126`) plus `ky-v2-keys.patch`.

The patch adds one function, `CryptoClient.make_account_keys()`. It returns the V2 account keys
which the SDK already knows how to make, without sending them anywhere, so that the hosted build
can store them together with the keyring envelope in one request. The patch contains no encryption
code of its own.

- **Licence:** GPL-3.0, one of the two licences Bitwarden offers for this code (`LICENSE_GPL.txt`
  there). The source is the commit above plus the patch. Nothing from a `bitwarden_license` folder
  is built in.
- **Same patch in KyVault-for-Android.** Both repositories check the patch against the same
  SHA-256 (`SHA256SUMS`). Change it in both at once.
- **Check:** `scripts/check-vendored-sdk.sh` compares the patch, the package and the lockfile. CI
  runs it. It proves which package is installed, not that the package was built from this commit and
  this patch: only building it again (below) and comparing the checksum shows that.

## Build it again

```sh
docker build -t ky-sdk-build vendor/sdk-internal
docker run --rm -v "$PWD/vendor/sdk-internal:/src:ro" -v "$PWD/sdk-out:/out" ky-sdk-build \
  /src/build.sh /out
```

The build is reproducible: `sdk-out/SHA256SUMS` then shows the package checksum from `SHA256SUMS`
here.

## Move to a newer SDK

1. Set `commit` and `version` in `build.sh`, and the Rust version in `Dockerfile` to the one in the
   SDK's `rust-toolchain.toml`.
2. Build, replace the `.tgz`, and update `SHA256SUMS`, `package.json` and `package-lock.json`.
3. Drop the patch and this folder once the SDK offers such a function itself.
