# pi-bb-tool-deferral

A [Pi](https://pi.dev) extension that keeps bb's large dynamic tool catalog out of every request until the model actually needs a tool.

Inside bb threads running the Pi provider, bb injects ~90 plugin/dynamic tools into Pi on every turn. Most turns use only a few, but every tool schema is declared to the model on every request. This extension hides the non-core bb tools and exposes a small `bb_search_tools` tool that activates matching tools for the next model call.

## Results

Measured on fresh bb threads with the Pi provider (pi 1.10, bb 0.52, first model request):

| Setup | Input tokens |
|---|---:|
| All bb tools declared (baseline) | ~50.5k |
| `pi-context-decisions` tool filter (classifier per prompt) | 24,459 |
| `pi-deferred-context-engine` (46 pinned tools) | 32,001 |
| `pi-deferred-context-engine` (minimal pins, hides all local tools) | 19,460 |
| **This extension** | **19,088** (plus ~1.3k after pinning `web_search`/`web_fetch`) |

The extension leaves all Pi-native and extension-registered tools active (memory, web-search vendor tools, sessions, codemode, skills, etc.) and only defers bb's dynamic tools. No classifier call per prompt and no extra dependency.

## Install

From GitHub (pinned tag):

```bash
pi install git:github.com/calionauta/pi-bb-tool-deferral@v0.1.0
```

Or from a local checkout:

```bash
pi install ./pi-bb-tool-deferral
```

Restart/new Pi sessions pick it up. Inside bb, new provider-pi threads receive it automatically; it is a no-op outside bb because it only activates when `PI_BB_TOOLS_FILE` is set.

## What it keeps active

- All Pi-native and extension-registered tools (everything not in `PI_BB_TOOLS_FILE`).
- bb tools marked `alwaysListed` in bb's generated `pi-tools-*.json` (currently `AskUserQuestion` and `update_environment_directory`).
- `web_search` and `web_fetch`, so web research works in a fresh thread without a discovery step.
- `bb_search_tools`, the discovery tool.

All other bb tools (web_*, flare, workflow, orchestrate, MCP, simulators, ...) are removed from the active set and can be loaded on demand:

1. The model calls `bb_search_tools` with a query.
2. The extension scores bb tool names and descriptions lexically and activates the top matches with `pi.setActiveTools()`.
3. The next model request declares the activated tools; promoted tools stay active for the rest of the session.

## Notes and limitations

- Only runs in bb provider-pi threads: it reads the `PI_BB_TOOLS_FILE` environment variable that bb sets. Without it the extension does nothing.
- Pinned tools are intentionally fixed to the two bb `alwaysListed` tools plus `web_search` and `web_fetch`. Pinning more tools costs their schema tokens on every request.
- Search is lexical (tool name/description keywords), not semantic. Use broad words (`web`, `workflow`, `orchestrate`, `schedule`, `mcp`, `browser`).
- Promotions are session-scoped. A new thread starts again with only the pinned tools.
- If bb changes `PI_BB_TOOLS_FILE` or Pi changes `setActiveTools` semantics, verify with a fresh bb thread.

## Development

```bash
npm test
```

The test uses a minimal fake Pi extension API and needs the `typebox` package Pi supplies (in a Pi checkout it is available through Pi's `node_modules` directory; link it locally if needed). No test dependencies are installed beyond that.

## Revert

```bash
pi remove git:github.com/calionauta/pi-bb-tool-deferral@v0.1.0
```

## License

MIT
