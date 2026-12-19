#!/usr/bin/env bash
# Downloads the static Linux x86_64 ffmpeg build that the prepare-audio Lambda uses as a layer.
# The binary is not committed: Amplify's build and `npm run sandbox` fetch it, and the checksum pins the version.
set -euo pipefail

URL="https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-amd64-static.tar.xz"
MD5="7fa72b652e19bf84c9461e332ea1cdf3"
DEST="$(cd "$(dirname "$0")/.." && pwd)/amplify/layers/ffmpeg/bin"

if [ -x "$DEST/ffmpeg" ]; then
  exit 0
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
curl -fsSL --retry 3 -o "$TMP/ffmpeg.tar.xz" "$URL"

if command -v md5sum >/dev/null; then
  ACTUAL="$(md5sum "$TMP/ffmpeg.tar.xz" | cut -d' ' -f1)"
else
  ACTUAL="$(md5 -q "$TMP/ffmpeg.tar.xz")"
fi
if [ "$ACTUAL" != "$MD5" ]; then
  echo "ffmpeg checksum mismatch: expected $MD5, got $ACTUAL" >&2
  exit 1
fi

# Amplify's build image has no xz binary; Python's tarfile reads .tar.xz on its own.
if command -v xz >/dev/null; then
  tar -xJf "$TMP/ffmpeg.tar.xz" -C "$TMP"
else
  python3 -c 'import sys, tarfile; tarfile.open(sys.argv[1], "r:xz").extractall(sys.argv[2])' "$TMP/ffmpeg.tar.xz" "$TMP"
fi
mkdir -p "$DEST"
find "$TMP" -type f -name ffmpeg -perm -u+x -exec cp {} "$DEST/ffmpeg" \;
chmod +x "$DEST/ffmpeg"
echo "ffmpeg ready at $DEST/ffmpeg"
