# <img src="public/mark.svg" width="32" alt=""> TokenCortex

Explore local **Codex**, **Claude Code** and **Ollama** activity in one viewer. The app and browser demo always open in dark mode, regardless of your system theme. Rotate the WebGL brain, select a project or a model, follow its token mix and agent roles, then replay the timeline or compare days in the 3D calendar.

The brain is an open, see-through network of curved fibres. Continuous strands follow the folds in the original MRI-derived geometry, and existing activity connections bend along the same guide; no cortical surface is filled. Perspective, crisp foreground strands and softer rear strands reveal depth while keeping the other side visible. A brief contact flash and local wave of colour mark incoming pulses across nearby fibres. The contact, colour and timing come from the existing activity flow. Contour detail adapts to small screens and slower frames, and fades out for the chart and calendar.

[Camera and depth preview](docs/immersive-camera-preview.jpg) · [Pulse contact: quiet, strike and wake](docs/brain-impact-preview.jpg) · [Validation notes](docs/immersive-camera-validation-2026-12-15.md)

[**Try the interactive demo ↗**](https://fdwind1991.github.io/TokenCortex/) · Explore a year with 191.95B tokens, 176 anonymous project labels and 22 model channels. The token total and mix are calibrated to aggregate usage. Model volumes and the biggest project totals use rounded figures. The calendar, relationships, agent activity, tools and work measurements are simulated. The last 30 days have continuous activity. The demo has no access to your local sessions.

![TokenCortex showing synthetic activity in the interactive network](docs/network.png)

## Start

```sh
npx -y github:fdwind1991/TokenCortex
```

This downloads the ready-to-run application from GitHub and opens a local URL in your default browser. Keep the terminal open. Reload the page to rescan, and press **Ctrl+C** in the terminal to stop. If the browser does not open, use the printed URL on the same computer.

The last published release is **v1.3.7**. To pin that release, use

```sh
npx -y github:fdwind1991/TokenCortex#v1.3.7
```

To explore without scanning local activity, use

```sh
npx -y github:fdwind1991/TokenCortex --demo
```

**Requirements** — Node.js 22.15+ on the 22 line or 23.8+ for [built-in Zstandard support](https://nodejs.org/api/zlib.html#zlibcreatezstddecompressoptions), npm 10+ with npx, Git 2.x on PATH for GitHub package resolution, and a modern browser. WebGL enables the 3D network. A text breakdown remains available without it. GitHub access is needed for the download. No build, third-party runtime packages, API key, Python or PHP required.

**Platforms** — The same start command works in macOS Terminal and Windows PowerShell or Command Prompt. Put paths containing spaces in quotes. The local verification command below checks the current machine and records its operating system and Node.js version. Windows process cleanup is tested separately from POSIX signal handling: Node's `child.kill('SIGINT')` on Windows does not simulate pressing Ctrl+C in a console. An actual Windows run is still required before claiming Windows has been verified.

| Option | Effect |
| --- | --- |
| `--source <id>` | Limit discovery to `codex`, `claude` or `ollama`. Repeat to choose multiple sources. |
| `--data <directory>` | Use a Codex home or a directory named `sessions` or `archived_sessions`. Repeat for more homes. |
| `--claude <directory>` | Use a Claude Code configuration directory or its `projects` directory. Repeatable. |
| `--ollama <directory>` | Use an Ollama home, logs directory or folder containing usage exports. Repeatable. |
| `--anonymous` | Omit project names from the data sent to your local browser. Useful for screen sharing. |
| `--no-open` | Print the private URL without launching a browser. |
| `--port 4321` | Prefer port 4321. A busy port falls back to a free port. |
| `--demo` | Use the built-in synthetic year. Incompatible with source or directory options. |
| `--version`, `-v` | Print the installed application version without scanning or starting a server. |
| `--help` | Show CLI usage. |

Directory flags restrict the scan to the supplied stores. To add another provider’s defaults, list every enabled provider with `--source`. For example, to combine two Codex homes and include automatic Claude Code discovery, run

```sh
npx -y github:fdwind1991/TokenCortex --data "$HOME/.codex" --data "/path/to/second/home" --source codex --source claude
```

**All models** opens automatically when two or more sources have readings. With one recorded source, the app opens that source directly. Use **Filters → Sources** to switch between the combined 365-day window and individual sources. Source changes reuse the scan and the WebGL canvas. Reloading a link to a specific source respects that choice.

The combined total adds recorded readings. A client and its inference server may both record the same request. Hover over, focus or tap the **ⓘ** beside Tokens to see the overlap warning and any unclassified amount. Choose an individual source for available roles, time, tasks and price estimates. In **All models**, Tools keeps each source’s call history separate.

During longer scans, the brain assembles and rotates once every 30 seconds. Drag it or use the arrow keys to adjust the angle as it turns. Press Home to reset the view. The network opens at the current angle as soon as the scan finishes. The progress bar tracks files processed. With reduced motion enabled, you can still rotate the brain manually. If the reader finds no usable activity, it explains what to check. Demo data appears only when requested. The browser demo and `--demo` show the rotating brain assembling for about five seconds while the sample data loads. With reduced motion or without WebGL, the demo skips the timed introduction.

The status beside **TokenCortex** opens **Overview** with the last completed scan, application version and source-by-source results. An unreadable provider remains visible even when another provider has usable activity. Empty or failed scans show diagnostic counts and **Try again**. These details contain no file paths or log contents. **Retry 3D** recovers from a failed mesh load or unavailable rendering context; the text views remain available.

## Reading the network

- **Home** returns to the token network for the full year, clears date comparisons and filters, and resets the tool provider, MCP/Skills group, selected tool, rows and totals together. It keeps your choice of project or model colors.
- **Camera** changes only your viewpoint. Drag to rotate; scroll over the brain or use the camera's **− / +** controls to zoom from 65% to 400%. Shift-drag to pan. On touch screens, drag with one finger to rotate or use two fingers to pinch and pan. The arrow keys rotate, Shift-arrow keys pan, and **Home**, the camera's reset button or a double tap restores the camera. Camera gestures keep your selected data and date.
- **Read the timeline** using the coverage count and the highest measured day above the curve. Select the peak to jump to that day. The three figures below the line reflect the current scope.
- **Models ↗** opens the full list. When space is tight the network keeps all model connections and shows fewer labels. Use **×** to return directly to the brain from a panel or breakdown. **Back** or **Escape** retraces one step, including an open chart and its scroll position. Changing sources through **Filters** also supports browser Back and Forward.
- **Projects ⇄ Models** beside **+** changes which labels and colors explain the same network. Projects are the default. Model focus can show the same color in several projects. Both views use the entire brain and keep every active point and connection in place. Selecting a subset keeps the original points, and the timeline continues to play during a switch. The browser remembers this one preference for the current origin when local storage is available.
- **Shift-click** project, model or agent role labels, ranking rows or filter options to add or remove individual choices. In **Filters** you can also tap the individual options to combine them. Two projects include activity from either. Two agent roles include both roles once. Adding models narrows the result to those models in the selected projects. Remove individual chips or clear the selection in **Details** or the calendar without leaving the view.
- **Projects ↗** opens the ranking with the leading models and agent roles. Click a project name in the network or a row in either ranking for its day or period report. Review recorded hours, tasks, connected projects or models, roles and token mix. **Back** restores the previous view. **Focus in brain** keeps the selection.
- **+** opens the relevant project or model report directly. With multiple selections or a comparison it opens **Details**, where you can also follow a recorded connection. Drag the network to rotate it. The upper-left menu changes the measure.
- **All roles** opens the agent breakdown. Hover over a role or focus its row with the keyboard to preview its activity in the chart and timeline. Move away to restore the previous selection. Click, tap or press Enter to return to the brain with the role applied alongside your other filters. Global measurements such as hours stay at their original scope.
- **Tools** (the terminal icon) colors the brain by recorded calls. Choose a tool in the list or on the brain to highlight its region. The timeline, calendar and peak show that tool’s calls. **Call share** gives the percentage of recorded calls for that tool in the current day or period. **Copy date** copies only the date. Return to the token network to see your existing filters.
- **Follow the flow** from projects through coloured activity points to models. Each branch has its own rhythm. An incoming pulse briefly flashes at its actual contact, lights the connected fibres and travels out from the same point toward a model. A short colour front reveals nearby folds without filling the space between the lines. After discharge, that branch fades into its next contact while the others keep moving. Keep a selection steady to see every mapped point receive a direct connection. Hover over a label or focus it with the keyboard to highlight its recorded relationships and dim unrelated channels.
- **Read the strength** of a flow by its width, brightness and packet frequency. Larger flows reach more points. The volume-dependent part of packet frequency and pulse energy scales with the volume fraction raised to 0.86. A small moving highlight keeps even low-volume paths legible. Stroke width levels off on busy routes. The stem fans out continuously, and retiring strands fade as the next pulses arrive. Branches share the available brightness at each junction, with a lighter touch for grouped projects. The reference is the peak day in range or the total in period view. The background picks up a soft glow from active contacts. Neutral contour fibres stay subdued and dim further when you hover. Labels give exact amounts. Pulse timing illustrates aggregate usage. It does not reconstruct individual requests. Within a project–model route, measured fibres grow from the same nucleus in either view.
- **Track a project** by its fixed centre in the brain. A softer tint shows the full territory of each project and model pair with activity in the selection. Home includes the full history. Lines between territories blend the two colours. Those boundaries carry no usage. The brighter points, pulses and measured lines show usage within those territories. The loaded history reserves space for each project and its recorded models using peak and cumulative shares. Tokens, completed tasks and durations use the same positions. Switching focus keeps these positions and the scale. Each pair grows from its own fixed point, even when daily rankings change. As daily volume rises, new connections light up from that centre outwards. Lower volume retracts them in reverse order. Each route uses its connected area at its peak for the selected window, down to one token, task or millisecond per line. Each selected role or token type uses its own peak within the same territory. A combination can only light points from its parent selections. Details shows the average per visible line for the current selection. The line count is rounded per pair and limited by its available mesh edges. Very small pairs can have a contact point without a full line. If there are more pairs than points, some share a contact. Use the numeric readings for exact totals. A gap leaves the area dark. Circulating pulses visit different points inside the active area. Changing the source or loading an updated history can change the layout.
- **Select one model** to expand its reasoning effort. Colored rows show recorded settings, including Low, Medium, High, Extra high and Ultra when present. Each share uses the model's measured reasoning tokens for the selected projects, role and day or period before token-type filtering. **Unlabelled** covers measured reasoning without a known setting. **Set** means a setting was recorded without a positive token count for that level. Use **Filter** to see each level in its row color inside the original project and model area. Reasoning uses its own peak for the date range and stays inside its parent routes. Each measured level gets a distinct point on a matching route when space allows. If there are too few points, larger readings have priority. The rows still show every recorded level. No private reasoning text is displayed.
- **Explore time** with the day arrows and interactive line chart. Play or pause on the left. Change playback speed on the right (1×, 2×, 0.5×). Select a metric below the graph to switch the chart and network together. In All models, the Views menu offers **Codex hours on timeline** when a Codex duration is recorded. The curved scrubber is available in the mode menu. Tap the date to open the activity calendar. Remove individual filter chips or reset them all in 2D or 3D while keeping the preview date. The 365-day window ends on the latest usage reading or confirmed tool call in the local time zone. Tool-only days do not add token measurements. The overview includes all recorded sessions with usable evidence.
- **Switch the network** by selecting **Agent hours** or **Tasks** below the graph in Codex or the demo. Project and model flows show the duration or count of completed tasks. Agent roles show their share of that measure. Project, model and role filters narrow the network and the reading above it. The time and task KPIs and their timelines still cover all projects, as their **All projects** labels indicate. The token KPI marks an active **Selection**. Project reports show the selected project's own hours and tasks. Token-type filters only affect token readings.
- **Interpret the numbers** using the on-screen legend. Agent time sums recorded task durations, including parallel work. A task belongs to the day it finishes. If its model cannot be identified, it uses an unknown model label. A missing duration leaves the day’s hours unavailable, while the task still counts. Project and model reports show **≥** for the measured part of an incomplete duration total. Conflicting attribution can leave tokens without a role or effort label. A dash means unavailable. Missing days stay distinct from measured zeroes.

## Local discovery and limits

- **Codex** searches `sessions/` and `archived_sessions/` in `CODEX_HOME`, `~/.codex`, the XDG configuration and data roots under `codex/` (by default `~/.config/codex` and `~/.local/share/codex`), and the platform’s `Codex` and `com.openai.codex` application data directories. Discovery also checks sibling homes such as `~/.codex-work` and `~/.codex_personal` plus one level of `profiles/<name>/` within the detected homes. Only their session stores are read. Reopen TokenCortex after adding a new profile directory. A rollout needs a `session_meta` ID and structured usage or task events. Only local records are visible. Point `--data` at additional profiles, backups or mounted homes.
- **Claude Code** reads [project transcripts](https://code.claude.com/docs/en/how-claude-code-works) in `projects/` under [CLAUDE_CONFIG_DIR](https://code.claude.com/docs/en/settings), `~/.claude` and the XDG configuration root under `claude/`. Assistant usage is reconciled by message ID or an unambiguous request ID. Input, cache reads, cache creation and output are counted once. This does not read Claude web chats.
- **Ollama** checks `~/.ollama` and the platform’s `Ollama` application data directory, including their `logs/` and `usage/` subdirectories. It reads timestamped [final API responses](https://docs.ollama.com/api/generate) with `done: true`, `prompt_eval_count` and `eval_count` in `usage.jsonl`, `responses.jsonl`, `ollama.jsonl` or `ollama-usage.jsonl` (optional numeric date suffix). Where present, [server logs](https://docs.ollama.com/troubleshooting) named `server.log` or `server-N.log` can provide partial history. Only paired prompt and generation timings bounded by same-day timestamps and a successful generation request are used. Response files take precedence for the whole day to avoid overlaps. Logs can rotate and omit counts. Installing a model or seeing a request status alone contributes no tokens. No system journal access, daemon or automatic request logging is required.
- The application directories checked are `~/Library/Application Support` on macOS and `APPDATA` and `LOCALAPPDATA` on Windows. The viewer never crawls a disk or enumerates other users. Root links to relocated stores are supported. Nested links are skipped. JSONL and logs can also be compressed with gzip (`.gz`) or Zstandard (`.zst`). A large archive may take a while on first load. Reloading reuses up to 12,000 unchanged files per provider in memory. Stopping the process clears that cache.
- **Scope** — Claude Code and Ollama show input and output in place of Codex task and duration metrics. Input includes reported cache activity. Ollama server timings do not identify a model, project, session or agent. Missing evidence is never inferred from chat text.

### Tool coverage

Open **Tools** from the toolbar or **Overview**. In **All models**, switch between available providers in the panel. Tool counts span all projects in that source. The records do not reliably connect individual calls to project or model token costs. A region’s size reflects its share of recorded calls. The selection highlights that region and dims the others. **Active tools** counts distinct tools across the selected day or period. Drag the timeline, use the arrow keys or jump to the highest daily count. **Show period** compares the current range against the complete archive.

The viewer collects structured Codex calls and Claude Code assistant tool blocks with a stable call ID and timestamp. Each attempted call counts once, regardless of its outcome. Duplicate records and tool results do not add calls. A source must also have usable usage readings. Older calls can contribute to the all-time column outside the 365-day network window. A dash means no calls were found. No reliable call history is available from the supported Ollama records.

Use **MCP** and **Skills** to narrow the list, network, timeline and totals when those calls are present. Named MCP services use a prefix such as **MCP · GitHub**. Codex MCP lifecycle events and direct calls with the same ID in a session count once. Numbered Codex item IDs require a session ID. Conflicting service labels for a single call are excluded and mark the count as partial. Direct skill calls include **List skills**, **Read skill** and **Skill installations**. A skill mentioned in a prompt is not a recorded call.

TokenCortex uses a fixed list of display names. Unrecognized services and tools appear as **MCP** or **Other tool**. **Functions Exec** counts wrapper invocations only. The reader never infers nested tools by analyzing scripts or tool arguments. Missing IDs, ambiguous fork history and incomplete logs can lead to lower counts. Names of tools and aggregate counts are the only tool data sent to the local page.

## Data and privacy

The server binds to `127.0.0.1` on a free port. Keep the random per-run URL private. The local browser receives static application files, aggregate usage and, by default, project names. The reader opens logs read-only, ignores conversational content, and uses hashed identifiers for grouping. No telemetry, uploads, private services, account requests or external font loads. **Copy date** copies only the selected date.

- Repeated cumulative Codex `token_count` readings are differenced. Session IDs, file identity and matching structured histories suppress duplicate imports. The largest observed session counter wins across copies. Ambiguous decreases are ignored and mark the series partial. Inherited history, missing metadata, oversized records and interrupted or changing files can leave gaps.
- Codex and Claude Code show the repository name from the recorded Git remote or the final working directory name. Standard HTTPS and Git SSH forms of the same host and repository share an identity. Distinct hosts, owners, path casing and nonstandard ports stay separate. Equal names get a distinguishing letter. Full paths and remote URLs are never sent. Missing or unsupported names use aliases. Run with `--anonymous` before screen sharing. Unknown roles, missing model associations and incomplete token splits are kept distinct. Aliases can change after a fresh scan. The reader does not crawl repositories or infer codebase sizes. Model and role names use a fixed vocabulary.
- Completed turns count once per turn ID within a session. Time requires a recorded duration or a start and completion pair. Cloud-only activity and the ChatGPT profile total are outside this dataset.
- **API equivalent** is an estimate in USD for supported Codex models only. The [bundled rate table](public/codex-pricing.js) gives short-context rates per million tokens for fresh input, cache reads, output including reasoning, and applicable 30-minute cache writes. Overview shows its date and currency; the estimate shows price coverage where available. Each component is counted once. Unpriced models and uncertain components are excluded. Subscription fees, discounts and actual invoices can differ.

## Development and credits

The distributable source lives directly in `bin/`, `lib/` and `public/`. Run `node bin/tokencortex.mjs --demo` to preview a checkout. No compilation or runtime dependency installation is needed. The shared `public/dashboard-core.mjs` owns independently testable loading, status and renderer lifecycle rules.

### Local verification on macOS and Windows

No GitHub Actions workflow or Actions minutes are required. From a checkout, install the development-only browser runner once:

```sh
npm ci
npx playwright install chromium webkit
```

Then run the complete local gate:

```sh
npm run verify
```

This runs the Node.js suite, packs the distributable, installs that tarball in a fresh cache, starts it with synthetic data, checks every public asset and the local HTTP boundaries, tests shutdown and port reuse, then runs the browser journeys in Chromium and WebKit. All activity sources and configuration homes are isolated. It does not open your browser, read your real session history or publish anything. Results and logs are saved under `artifacts/`, including the platform, Node.js version and explicit browser scope.

| Command | Scope |
| --- | --- |
| `npm test` | Reader, CLI, server, demo export and visualization rules. |
| `npm run smoke:package` | Fresh tarball installation, launch, assets, local boundaries, shutdown and restart. |
| `npm run test:browser` | Real browser journeys with synthetic fixtures: Home/tool filters, providers, history, reports, missing/partial data and renderer recovery. |
| `npm run verify -- --browser chromium` | The complete gate with Chromium explicitly selected; the report records the narrower scope. |
| `npm run verify -- --skip-browser` | Node and package checks only; records `passed_with_skips`, never a full browser pass. |
| `npm run benchmark -- --files 1000` | Reproducible cold, cached and appended scans, with sampled memory. |

The verification and package commands accept `--report <path>`. The benchmark also accepts `--append <count>` and larger fixture sets such as `--files 12000` or `--files 50000`; these measure the local host, not a promised performance budget. Its records are synthetic, so large or heavily compressed real archives may behave differently. Reports are not committed. To test another supported Node.js version, select it using your normal version manager and rerun `npm run verify` on each target operating system.

Browser binaries are installed development tools, never user profiles. `TOKENCORTEX_CHROMIUM_PATH` can explicitly select an existing Chromium executable for constrained test hosts. Missing browsers fail verification; they are not silently skipped. The Windows automated shutdown check proves process termination, closed HTTP endpoints and port reuse. Pressing Ctrl+C in a real Windows console remains a separate manual check.

For an explicitly scoped Safari-engine check on macOS, use `npm run verify -- --browser webkit`. See [the 1.3.8 validation record](docs/validation-1.3.8.md) for executed environments, browser limitations and benchmark observations. A passing run on one operating system is not a Windows certification.

The [mobile flow validation](docs/mobile-validation-2026-12-14.md) records the page-by-page changes, phone viewport coverage and exact desktop comparison. `scripts/capture-layout.mjs` and `scripts/compare-layout.mjs` reproduce the visual checks locally.

To build the GitHub Pages demo from a checkout, run `node scripts/build-demo.mjs demo-site` with a new output directory. Copy its contents into the root of `gh-pages`, preserving earlier `assets/<hash>/` directories and any existing legacy root assets. Each new HTML page points to one complete immutable asset release, so cached imports and styles cannot mix versions. The export uses the built-in synthetic generator and a fixed list of browser assets. It requires no scan or server. The public snapshot is updated separately from local releases.

[MIT](LICENSE) for original code. The adapted brain geometry and its render are based on [Brain for Blender by Anderson Winkler](https://brainder.org/research/brain-for-blender/) under [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/). Inter is distributed under SIL OFL 1.1. See [third-party notices](THIRD_PARTY.md).
