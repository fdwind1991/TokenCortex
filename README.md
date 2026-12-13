# TokenCortex

See where your Codex activity goes. Rotate the WebGL brain, select a project or a model, follow its token mix and agent roles, then replay the timeline or compare days in the 3D calendar.

![TokenCortex showing synthetic activity in the interactive network](docs/network.png)

## Start

```sh
npx -y github:fdwind1991/TokenCortex
```

This downloads the ready-to-run application from GitHub and opens a local URL in your default browser. Keep the terminal open. Reload the page to rescan, and press **Ctrl+C** in the terminal to stop. If the browser does not open, use the printed URL on the same computer.

To pin the release, use

```sh
npx -y github:fdwind1991/TokenCortex#v1.0.0
```

To explore without reading any files from your Codex home, use

```sh
npx -y github:fdwind1991/TokenCortex --demo
```

**Requirements** — Node.js 22.15+ on the 22 line or 23.8+ for [built-in Zstandard support](https://nodejs.org/api/zlib.html#zlibcreatezstddecompressoptions), npm 10+ with npx, Git 2.x on PATH for GitHub package resolution, and a modern browser. WebGL enables the 3D network. A text breakdown remains available without it. GitHub access is needed for the download. No build, third-party runtime packages, API key, Python or PHP required.

**Checked environment** — macOS on Apple silicon, Node.js 24.19.0 and 26.7.0, npm 11.17.0 and 11.19.0, Git 2.54.0. Browser testing used Chromium and WebKit, including emulated mobile viewports. No physical phone or other operating system was tested.

| Option | Effect |
| --- | --- |
| `--data <directory>` | Read this Codex home instead of `CODEX_HOME` or the default `~/.codex`. Point to the parent of `sessions/`. |
| `--no-open` | Print the private URL without launching a browser. |
| `--port 4321` | Prefer port 4321. A busy port falls back to a free port. |
| `--demo` | Use the built-in synthetic year. Incompatible with `--data`. |
| `--help` | Show CLI usage. |

For a different home, run `npx -y github:fdwind1991/TokenCortex --data "/path/to/codex-home"`. If the reader finds no usable activity, it explains what to check. Demo data appears only when requested.

## Reading the network

- **Select** a project, model, role or token type to trace its contribution. Drag the network to rotate it. Open **Details** for the selected breakdown and estimate coverage. The mode menu below the title changes the measure.
- **Explore time** with the day arrows, play button and curved scrubber. Tap the date to open the activity calendar. The 365-day window ends on the most recent reading, in the local time zone. The overview includes all recorded sessions with usable evidence.
- **Interpret the numbers** using the on-screen legend. Agent time sums observed task durations, including work in parallel. Tasks and time refer to all projects. A dash means unavailable. Missing days stay distinct from measured zeroes.

## Data and privacy

The reader scans `sessions/` and `archived_sessions/` under your chosen home for `.jsonl`, `.jsonl.gz` and `.jsonl.zst` rollouts. Relocated root folders are supported. Links nested inside them are skipped. The reader needs a `session_meta` ID and structured usage or task events. A first scan of a large archive can take time. Reloading reuses an in-memory cache of up to 12,000 unchanged files. Stopping the process clears that cache.

The server binds to `127.0.0.1` on a free port. Keep the random per-run URL private. Only aggregate usage and static application files are served. The reader opens logs read-only, ignores conversational content, and uses hashed identifiers for grouping. No telemetry, uploads, private services, account requests or external font loads. **Copy date** copies only the selected date.

- Repeated cumulative `token_count` readings are differenced. Session IDs, file identity and matching structured histories suppress duplicate imports. The largest observed session counter wins across copies. Ambiguous decreases are ignored and mark the series partial. Inherited history, missing metadata, oversized records and interrupted or changing files can leave gaps.
- Projects use anonymous repository or workspace aliases from session metadata. Unknown roles, missing model associations and incomplete token splits are kept distinct. Aliases can change after a fresh scan. The reader does not crawl repositories or infer codebase sizes. Model and role names use a fixed vocabulary.
- Completed turns count once per turn ID within a session. Time requires a recorded duration or a start and completion pair. Cloud-only activity and the ChatGPT profile total are outside this dataset.
- **API equivalent** is an estimate in USD. The [bundled rate table](public/codex-pricing.js) gives short-context rates per million tokens for fresh input, cache reads, output including reasoning, and applicable 30-minute cache writes. Each component is counted once. Unpriced models and uncertain components are excluded. Subscription fees, discounts and actual invoices can differ.

## Development and credits

The distributable source lives directly in `bin/`, `lib/` and `public/`. Run `node --test` for the CLI, reader, server and visualization tests. Run `node bin/tokencortex.mjs --demo` to preview a checkout. No compilation or installation step is needed.

[MIT](LICENSE) for original code. The adapted brain geometry and its render are based on [Brain for Blender by Anderson Winkler](https://brainder.org/research/brain-for-blender/) under [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/). Inter is distributed under SIL OFL 1.1. See [third-party notices](THIRD_PARTY.md).
