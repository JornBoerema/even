#!/bin/sh
# Rehearses an update on this Mac, with nothing from or to the internet: builds
# the app for both kinds of Mac, signs it with a key made for the occasion, and
# has the app's own updater check and install it into a folder that goes away.
# Apple's part (certificate and notarization) is only in the release workflow.
#   apps/vault-desktop/scripts/update-test.sh
# Needs both Rust targets: rustup target add x86_64-apple-darwin aarch64-apple-darwin
set -e
cd "$(dirname "$0")/.."
KEYS=$(mktemp -d)
trap 'rm -rf "$KEYS"' EXIT
node ../desktop/node_modules/@tauri-apps/cli/tauri.js signer generate --ci -p "" -w "$KEYS/key" >/dev/null
TAURI_SIGNING_PRIVATE_KEY=$(cat "$KEYS/key")
TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""
export TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD
rm -rf target/release-files
for TARGET in aarch64-apple-darwin x86_64-apple-darwin; do
  EVEN_UNNOTARIZED=1 node scripts/package.mjs "$TARGET"
done
node scripts/manifest.mjs target/release-files
EVEN_TEST_KEY=$(cat "$KEYS/key.pub") EVEN_RELEASE_DIR="$PWD/target/release-files" \
  cargo test --locked updates::tests::verify_release -- --ignored --exact --nocapture
