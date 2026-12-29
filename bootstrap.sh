#!/bin/sh
# Bare-container bootstrap: one paste installs curl first, then Horizon.
set -eu
if ! command -v curl >/dev/null 2>&1; then
  if command -v apt-get >/dev/null 2>&1; then apt-get update && apt-get install -y curl ca-certificates
  elif command -v apk >/dev/null 2>&1; then apk add --no-cache curl ca-certificates
  fi
fi
exec sh ./install.sh
