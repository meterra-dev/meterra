#!/bin/sh
# Installs Meterra on macOS or Linux. No Node.js needed.
#
#   curl -fsSL https://www.meterra.site/install.sh | sh
#   curl -fsSL https://www.meterra.site/install.sh | sh -s 0xYourVault    (also sets up this agent)
#
# The program goes to ~/.meterra/bin (or METERRA_INSTALL_DIR) and is checked against the release's
# published SHA-256 before it is used. Source: https://github.com/meterra-dev/meterra

set -eu

RELEASES="${METERRA_RELEASES:-https://github.com/meterra-dev/meterra/releases/latest/download}"
DIR="${METERRA_INSTALL_DIR:-$HOME/.meterra/bin}"
VAULT="${1:-${METERRA_VAULT:-}}"

fail() {
  printf 'Meterra install: %s\n' "$1" >&2
  exit 1
}

case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) fail "no Meterra program for $(uname -s) yet. With Node.js installed, npx -y meterra works anywhere." ;;
esac

case "$(uname -m)" in
  x86_64 | amd64) arch=x64 ;;
  arm64 | aarch64) arch=arm64 ;;
  *) fail "no Meterra program for $(uname -m) yet. With Node.js installed, npx -y meterra works anywhere." ;;
esac

# A shell running under Rosetta reports x86_64 on Apple silicon; the native program is better.
if [ "$os" = darwin ] && [ "$arch" = x64 ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = 1 ]; then
  arch=arm64
fi

asset="meterra-$os-$arch"

download() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 3 -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$2" "$1"
  else
    fail "needs curl or wget."
  fi
}

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d ' ' -f 1
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | cut -d ' ' -f 1
  else
    fail "needs sha256sum or shasum to check the download."
  fi
}

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT INT TERM

printf 'Downloading Meterra for %s %s...\n' "$os" "$arch"
download "$RELEASES/$asset" "$tmp/meterra"
download "$RELEASES/SHA256SUMS" "$tmp/SHA256SUMS"

expected="$(grep " $asset\$" "$tmp/SHA256SUMS" | cut -d ' ' -f 1)"
[ -n "$expected" ] || fail "the release lists no checksum for $asset."
actual="$(sha256 "$tmp/meterra")"
[ "$expected" = "$actual" ] || fail "the download does not match its published checksum. Nothing was installed."

mkdir -p "$DIR"
chmod 755 "$tmp/meterra"
mv -f "$tmp/meterra" "$DIR/meterra"

# Make `meterra` work in new terminals. Agent apps are given the full path, so they do not need this.
case ":$PATH:" in
  *":$DIR:"*) ;;
  *)
    line="export PATH=\"$DIR:\$PATH\""
    for rc in "$HOME/.zshrc" "$HOME/.bashrc" "$HOME/.profile"; do
      if [ -f "$rc" ] && ! grep -qs "$DIR" "$rc"; then
        printf '\n# Meterra\n%s\n' "$line" >>"$rc"
      fi
    done
    ;;
esac

printf 'Installed %s (%s)\n' "$DIR/meterra" "$("$DIR/meterra" --version)"

if [ -n "$VAULT" ]; then
  "$DIR/meterra" setup "$VAULT"
else
  printf '\nNext: %s setup 0xYourVault\nYour vault address and this command are on your dashboard: https://www.meterra.site/app\n' "$DIR/meterra"
fi
