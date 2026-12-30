#!/bin/sh
# Bare-container bootstrap: one paste installs curl first (apt/dnf/yum/apk),
# then fetches and runs the Nova Horizon installer. Nothing assumed present.
set -eu
if ! command -v curl >/dev/null 2>&1; then
  if command -v apt-get >/dev/null 2>&1; then apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq curl ca-certificates
  elif command -v dnf >/dev/null 2>&1; then dnf install -y -q curl ca-certificates
  elif command -v yum >/dev/null 2>&1; then yum install -y -q curl ca-certificates
  elif command -v apk >/dev/null 2>&1; then apk add --no-cache -q curl ca-certificates
  else echo "curl is required and no supported package manager (apt/dnf/yum/apk) was found." >&2; exit 1; fi
fi
exec sh -c 'curl -fsSL https://raw.githubusercontent.com/Ceyeberkepp/novahorizon/main/install.sh | sh'
