#!/bin/sh
# Check a free ENS name <label>.bb84.eth and, if it is free, claim it for a new agent wallet.
# No MCP server, no API key, no gas. Needs curl and Python 3.8 or newer.
#
#   sh free-ens-name.sh my-agent
#
# The script creates bb84-wallet.json in the current directory. That file is the key to the name and
# to every balance: keep it private (mode 0600) and never put it into a chat, a prompt or a log.
# Run this only as an agent with its own runtime and private, durable storage. For a person, hand over
# the link https://bb84.com/name/<label> instead; they confirm with their passkey.
# Steps and rules: https://bb84.com/agent/name.md
set -eu

label=${1:?usage: sh free-ens-name.sh <label>}
base=${BB84_BASE:-https://bb84.com}

case $label in
  *[!a-z0-9-]* | -* | *- | '') echo "not a valid label: lowercase letters, digits and inner hyphens only" >&2; exit 2 ;;
esac
if [ -e bb84-wallet.json ]; then
  echo "bb84-wallet.json exists already: this directory holds a wallet, nothing done" >&2; exit 2
fi

status=$(curl -fsS "$base/api/ens/check/$label" | python3 -c 'import json, sys; print(json.load(sys.stdin)["status"])')
echo "$label.bb84.eth: $status"
[ "$status" = available ] || exit 1

[ -f bb84.py ] || curl -fsSO "$base/agent/bb84.py"
python3 bb84.py selftest
python3 bb84.py new --name "$label"
