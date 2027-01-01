#!/bin/sh
cd "$(dirname "$0")" || exit 1
command -v node >/dev/null || { echo "Node.js is missing. Install the LTS version from https://nodejs.org"; exit 1; }
exec node bin/discord-cli.js "$@"
