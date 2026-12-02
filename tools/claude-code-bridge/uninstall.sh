#!/usr/bin/env bash
# Remove the AttackTrail ↔ Claude Code native messaging host.
set -euo pipefail
NAME="com.attacktrail.claude_code"
for f in \
  "$HOME/.config/google-chrome/NativeMessagingHosts/$NAME.json" \
  "$HOME/.config/chromium/NativeMessagingHosts/$NAME.json" \
  "$HOME/.config/BraveSoftware/Brave-Browser/NativeMessagingHosts/$NAME.json" \
  "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts/$NAME.json" \
  "$HOME/Library/Application Support/Chromium/NativeMessagingHosts/$NAME.json" \
  "$HOME/Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts/$NAME.json"; do
  [[ -f "$f" ]] && rm -f "$f" && echo "removed $f"
done
rm -rf "${XDG_DATA_HOME:-$HOME/.local/share}/attacktrail" "$HOME/Library/Application Support/AttackTrail"
echo "Done."
