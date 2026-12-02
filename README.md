# AttackTrail

If you read like I do, going through tens of bug bounty and offensive security reports every day, you've probably thought about summarizing each one into a clean mind map. But if you're also lazy like me, you don't want to leave the tab to do it. You want it right there in the page you're reading, so I built this small browser extension.

I got the idea while reading [Depi's research on backdooring Codex](https://depi.security/blog/20261111-backdooring-codex/). The post has an attack graph, and clicking it expands into the full attack path. Going through the whole blog was easy after that, because I already had a model of the issue in my head before I read the details. I wanted that on every write-up I open, so I built AttackTrail.

Shoutout to Lupin and Depi Security. All design credit goes to them.

![AttackTrail showing the attack graph over a write-up](store/screenshot-1-on-page.png)

## What it does

Open a write-up, click the extension, and click **Analyze**. AttackTrail reads the article and gives you:

- **An attack graph over the page.** Every stage of the attack from entry point to impact, with branches when the attack splits into more than one path. Hover a node to see what happens at that step. Click it to jump to the paragraph that explains it.
- **A side panel** with the same path as a list, a table of contents, and progress that fills in as you scroll.
- **Exports** as a PNG card, Mermaid (for GitHub, Notion or Obsidian) or JSON.

Results are saved per page, so opening the same write-up again costs nothing.

## Install

AttackTrail isn't on the Chrome Web Store yet. Build it from source:

```bash
git clone https://github.com/ff-sec-here/AttackTrail.git
cd AttackTrail
npm install
npm run build
```

Then in Chrome go to `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and pick the `dist/` folder. It works in Chromium, Brave and Edge too.

## Pick a model

Open the side panel, click the gear icon, and choose one:

| Provider | What you need |
|---|---|
| Anthropic (Claude) | API key |
| OpenAI | API key |
| Google Gemini | API key |
| OpenRouter | API key |
| Custom | Any OpenAI-compatible endpoint (Ollama, LM Studio, vLLM, LiteLLM) |
| Claude Code (local) | Claude Code installed and logged in, plus a one-time bridge install. Uses your Claude plan, no API key. |

For Claude Code, run this from the repo after loading the extension, using the extension ID shown at `chrome://extensions`:

```bash
./tools/claude-code-bridge/install.sh <extension-id>     # Linux / macOS
```

On Windows, use `tools\claude-code-bridge\install.ps1`. More detail is in [tools/claude-code-bridge/README.md](tools/claude-code-bridge/README.md).

## Use it

1. Open a write-up.
2. Click the AttackTrail icon, or press `Alt+Shift+K`, or right-click and pick *Map attack path with AttackTrail*.
3. Click **Analyze**. The graph opens over the article when it's done.

In the graph: drag to pan, Ctrl+scroll or `+`/`−` to zoom, `0` to fit, `Esc` to close. **Steps** switches to a card view. The floating **Attack Path** button in the corner reopens it.

## Privacy

There's no server and no tracking. The article text goes straight from your browser to the provider you picked, and only when you click Analyze. API keys stay in your browser profile. AttackTrail only reads a page after you open it on that tab. Text hidden on the page is skipped, so hidden prompt injections never reach the model.

## Development

```bash
npm run dev            # rebuild on change
npm test               # unit and bridge tests
npm run test:e2e       # extension in Chromium against a mocked API
npm run verify         # everything, then build the release zip
```

## Credits

- Design inspired by the attack path graph on [Depi Security's blog](https://depi.security/blog/20261111-backdooring-codex/). Thanks to Lupin and the Depi team.
- Fonts: [Titillium Web](https://fonts.google.com/specimen/Titillium+Web) and [JetBrains Mono](https://www.jetbrains.com/lp/mono/). Icons: [Phosphor](https://phosphoricons.com/).
