#!/usr/bin/env bash
# Install the AttackTrail ↔ Claude Code native messaging host (Linux / macOS).
#
#   ./install.sh <extension-id>
#
# Find the extension id at chrome://extensions (Developer mode on).
set -euo pipefail

NAME="com.attacktrail.claude_code"
EXT_ID="${1:-}"
if [[ ! "$EXT_ID" =~ ^[a-p]{32}$ ]]; then
  echo "usage: $0 <extension-id>   (32 letters a-p, from chrome://extensions)" >&2
  exit 1
fi

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NODE_BIN="$(command -v node || true)"
CLAUDE_BIN="$(command -v claude || true)"
[[ -n "$NODE_BIN" ]] || { echo "node not found in PATH" >&2; exit 1; }
[[ -n "$CLAUDE_BIN" ]] || { echo "claude (Claude Code CLI) not found in PATH. Install it and run 'claude' once to log in." >&2; exit 1; }

case "$(uname -s)" in
  Darwin)
    DATA_DIR="$HOME/Library/Application Support/AttackTrail"
    TARGETS=(
      "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
      "$HOME/Library/Application Support/Chromium/NativeMessagingHosts"
      "$HOME/Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts"
    ) ;;
  Linux)
    DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/attacktrail"
    TARGETS=(
      "$HOME/.config/google-chrome/NativeMessagingHosts"
      "$HOME/.config/chromium/NativeMessagingHosts"
      "$HOME/.config/BraveSoftware/Brave-Browser/NativeMessagingHosts"
    ) ;;
  *) echo "Unsupported OS. On Windows, see README.md." >&2; exit 1 ;;
esac

mkdir -p "$DATA_DIR"
cp "$HERE/host.mjs" "$DATA_DIR/host.mjs"

# Chrome starts hosts with a minimal environment, so pin absolute paths.
# Values are single-quoted for sh so unusual characters can't break the launcher.
q() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }
LAUNCHER="$DATA_DIR/claude-code-host"
{
  echo '#!/bin/sh'
  echo "export ATTACKTRAIL_CLAUDE_BIN=$(q "$CLAUDE_BIN")"
  echo "export PATH=$(q "$(dirname "$CLAUDE_BIN"):$(dirname "$NODE_BIN"):/usr/local/bin:/usr/bin:/bin")"
  echo "exec $(q "$NODE_BIN") $(q "$DATA_DIR/host.mjs")"
} > "$LAUNCHER"
chmod 755 "$LAUNCHER"

# Build the manifest with node so paths are JSON-escaped correctly.
MANIFEST=$("$NODE_BIN" -e 'console.log(JSON.stringify({
  name: process.argv[1],
  description: "AttackTrail bridge to the local Claude Code CLI",
  path: process.argv[2],
  type: "stdio",
  allowed_origins: ["chrome-extension://" + process.argv[3] + "/"],
}, null, 2))' "$NAME" "$LAUNCHER" "$EXT_ID")

installed=0
for dir in "${TARGETS[@]}"; do
  parent="$(dirname "$dir")"
  if [[ -d "$parent" ]]; then
    mkdir -p "$dir"
    printf '%s\n' "$MANIFEST" > "$dir/$NAME.json"
    echo "✓ registered for $(basename "$parent")  →  $dir/$NAME.json"
    installed=1
  fi
done
[[ $installed -eq 1 ]] || { echo "No Chrome / Chromium / Brave profile directory found." >&2; exit 1; }

echo
echo "Host:   $LAUNCHER"
echo "Claude: $CLAUDE_BIN ($("$CLAUDE_BIN" --version 2>/dev/null || echo 'version unknown'))"
echo "Done. In AttackTrail → Settings pick 'Claude Code (local)', Save, then 'Test connection'."
