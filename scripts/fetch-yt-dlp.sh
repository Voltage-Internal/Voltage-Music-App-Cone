#!/usr/bin/env bash
# Downloads the yt-dlp build that the macOS and Linux installers bundle, into app/bin/yt-dlp,
# and checks it against yt-dlp's published SHA-256 sums. Windows uses fetch-yt-dlp.ps1.
#
#   bash scripts/fetch-yt-dlp.sh [version]     # default: latest
set -euo pipefail

version="${1:-latest}"
root=$(cd "$(dirname "$0")/.." && pwd)
dest="$root/app/bin/yt-dlp"
case "$(uname -s)" in
  Darwin) asset=yt-dlp_macos ;;            # universal: Apple silicon and Intel
  Linux)  asset=yt-dlp_linux ;;            # x86_64, no Python needed
  *) echo "Use scripts/fetch-yt-dlp.ps1 on Windows" >&2; exit 1 ;;
esac
if [ "$version" = latest ]; then
  base=https://github.com/yt-dlp/yt-dlp/releases/latest/download
else
  base=https://github.com/yt-dlp/yt-dlp/releases/download/$version
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
echo "Downloading $asset ($version)..."
curl -fsSL --retry 5 --retry-all-errors "$base/$asset" -o "$tmp/$asset"
curl -fsSL --retry 5 --retry-all-errors "$base/SHA2-256SUMS" -o "$tmp/SHA2-256SUMS"

expected=$(awk -v f="$asset" '$2 == f { print $1 }' "$tmp/SHA2-256SUMS")
if command -v sha256sum >/dev/null; then actual=$(sha256sum "$tmp/$asset" | cut -d' ' -f1)
else actual=$(shasum -a 256 "$tmp/$asset" | cut -d' ' -f1); fi
if [ -z "$expected" ] || [ "$expected" != "$actual" ]; then
  echo "Checksum mismatch for $asset" >&2
  exit 1
fi

rm -rf "$dest"
mkdir -p "$dest"
mv "$tmp/$asset" "$dest/yt-dlp"
chmod 755 "$dest/yt-dlp"
echo "yt-dlp ready in $dest"
