# Claude Code bridge

Use your **Claude Code** login (Pro / Max plan) as AttackTrail's model provider, with no API key.

```
AttackTrail side panel ──connectNative──► host.mjs ──stdin──► claude -p (no tools)
        (only when "Claude Code (local)" is the provider and you click Analyze)
```

- **Starts on demand.** This is a Chrome [native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) host. Chrome launches it only when AttackTrail sends a request, and it exits when the request ends or you click Cancel. It opens no ports and keeps no background process.
- **Only AttackTrail can call it.** The host manifest's `allowed_origins` lists your extension ID.
- **No tools.** `claude` runs with `--tools ""`, `--strict-mcp-config` (none of your MCP servers), no session persistence, and an empty temporary working directory. A prompt injection in an article can change the text Claude writes, but it can't run commands or read files.
- **Usage.** Requests count toward your Claude plan's normal usage limits.

## Install (Linux / macOS)

Requirements: Node 18+ and Claude Code installed and logged in. Run `claude` once and complete the login.

1. Load AttackTrail in Chrome and copy its ID from `chrome://extensions`.
2. From the repository root:

   ```bash
   ./tools/claude-code-bridge/install.sh <extension-id>
   ```

   This copies `host.mjs` to `~/.local/share/attacktrail/` (on macOS, `~/Library/Application Support/AttackTrail/`). It then registers the host for Chrome, Chromium and Brave.
3. Restart the browser.
4. In AttackTrail, open **Settings**, pick **Claude Code (local)**, click **Save** and allow the permission prompt, then click **Test connection**.

The model field takes `sonnet` (the default), `opus`, `haiku` or a full model ID.

The extension ID of an unpacked extension depends on the folder you loaded it from. If you move the folder or reinstall from somewhere else, re-run `install.sh` with the new ID. The Settings panel shows the exact command with the current ID.

## Uninstall

```bash
./tools/claude-code-bridge/uninstall.sh
```

## Test

```bash
npm run test:host                    # 10 tests against a fake claude (no model calls)
node test/host-smoke.mjs             # ping the real claude CLI
node test/host-smoke.mjs --analyze   # one small real haiku call
npm run build && node test/e2e-claude-code.mjs haiku   # full browser run (uses your plan)
```

## Windows

```powershell
powershell -ExecutionPolicy Bypass -File tools\claude-code-bridge\install.ps1 -ExtensionId <extension-id>
# remove:
powershell -ExecutionPolicy Bypass -File tools\claude-code-bridge\uninstall.ps1
```

This registers the host under `HKCU` for Chrome, Chromium, Edge and Brave, and installs it to `%LOCALAPPDATA%\AttackTrail`. If Claude Code was installed with npm (`claude.cmd`), the launcher runs Claude Code's `cli.js` with `node` directly. User text never passes through `cmd.exe`. Cancelling ends the whole process tree with `taskkill /T`. CI runs a real install and ping on `windows-latest`.
