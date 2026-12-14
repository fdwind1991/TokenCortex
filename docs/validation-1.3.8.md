# 1.3.8 validation record

Date: 14 December 2026. This is the reliability candidate after the flow audit; v1.3.7 remains the published tag until a release is explicitly made. No GitHub Actions workflow was added or used for these checks.

## Corrections

| Audit finding | Change | Evidence |
| --- | --- | --- |
| Home reset left old MCP/Skills rows and totals visible | Reset through the provider/family setters, including the selected tool | Browser journeys cover MCP, Skills and combined-provider reset |
| Failed providers disappeared from usable scans | Add a versioned source snapshot retaining statuses and diagnostic counts, including empty results | Reader, HTTP and partial/broken/empty browser tests |
| Valid records could be skipped after byte 512 | Check the complete bounded record before parsing | Regression checks tokens, duration and tool calls after long metadata |
| Windows signal test assumed POSIX semantics | Separate graceful POSIX SIGINT from Windows termination, endpoint closure and port reuse | CLI and packed-installation tests; native Windows execution still outstanding |
| Windows link tests assumed symlink privileges | Use directory junctions on Windows; isolate file-link capability in explicitly reported subtests | Directory boundary tests remain required; unavailable file-link privileges produce a named skip |
| Selected tokens appeared beside globally scoped work metrics | Visible Selection/All projects labels and project-scoped reports | Browser project-report and filter journey |
| Scan quality and support metadata were difficult to find | Header status, source reasons, scan timestamp, version, bundled-rate date, rescan actions | Browser and API assertions; no paths or log contents in diagnostics |
| Failed graphics could not reliably recover | Renderer owner with cancellation/disposal, explicit retry, context restoration | Direct lifecycle tests plus actual WebKit mesh-failure and context-loss journeys |
| Tests did not exercise complete browser navigation | Add deterministic multi-provider fixtures and 12 browser journeys | WebKit run: 12 passed, 0 skipped |
| Large single frontend file complicated state checks | Extract status, calendar validation and renderer ownership into dashboard-core.mjs | Direct imports in the new core tests; no framework or runtime package introduced |
| Performance and cache behavior lacked reproducible measurements | Local cold/warm/appended benchmark at configurable archive sizes | Correct totals at 1,000, 12,000 and 50,000 synthetic files |
| Release checks depended on an Actions proposal | Local verification, package smoke, browser and benchmark commands with JSON reports | Executed outside Actions; reports distinguish pass, failure and explicit skips |

## Executed environments

| Host | Node.js | Scope | Result |
| --- | --- | --- | --- |
| Linux x64 | 22.15.0 | All 241 Node tests, fresh tarball install, npm-exec, assets, local HTTP boundaries, shutdown/restart | Passed; browser stage explicitly omitted on this host |
| Linux x64 | 24.24.0 | All 241 Node tests; packed installation checked during implementation | Passed |
| macOS arm64 | 26.7.0 | Node tests and fresh packed-installation smoke | Passed; full final count recorded by the local gate |
| macOS arm64 / WebKit 27.2 | 26.7.0 | All 12 browser journeys, including WebGL fallback, retry and context restoration | Passed, no skips |
| macOS arm64 / Chromium | 26.7.0 | Headless browser attempt and isolated graphics diagnostics | Blocked by this host's native graphics initialization; not counted as passed |
| Windows | — | Platform-specific test paths and argument handling reviewed | Not executed on a Windows machine |

The Mac also resolved and installed the candidate directly from GitHub using a fresh npx cache and returned version **1.3.8**. The packed smoke test exercises startup using the installed package, not the repository's entry point. Test homes, providers and usage files are synthetic and isolated.

### Chromium limitation

On the Mac test host, a bare page with no TokenCortex code stalled at `canvas.getContext('webgl')`. Both the installed Chromium 160 build and the older Chromium 156 build reproduced it. Explicit software-rendering flags did not resolve it. The same bare operation and the full TokenCortex journeys worked in WebKit. This is evidence of a test-host/Chromium graphics limitation; its underlying cause is not established.

The default verification command still requires both browser projects. To obtain an accurately scoped result on this Mac, use:

```sh
npm run verify -- --browser webkit
```

An explicit browser choice is written to the report. Missing browsers fail the default check. GPU-dependent tests may report a capability skip when a context is unavailable; the mandatory no-WebGL navigation test still runs. Node capability skips are also reported as `passed_with_skips`, not a complete pass.

### Windows validation still required

The implementation avoids shell interpolation and invokes npm through Node and separate arguments. Paths containing spaces are included in the package smoke check. Necessary Windows environment fields, including SystemRoot, are retained while provider homes are isolated. Directory junctions avoid unnecessary Administrator or Developer Mode requirements in the directory-boundary tests.

Run the local gate on Windows with a supported Node version. Its automated process test verifies termination, endpoint closure and reuse of the listening port. A real console Ctrl+C check is separate because Node's Windows `child.kill('SIGINT')` uses process termination rather than generating a console keyboard event. These changes do not constitute an executed Windows result.

## Benchmark observations

Linux x64, Node 24.24.0, deterministic short synthetic logs. Append changes 100 files. Measurements are host observations, not release thresholds.

| Files | Initial scan | Cached scan | After append |
| ---: | ---: | ---: | ---: |
| 1,000 | 0.524 s | 0.074 s | 0.121 s |
| 12,000 | 4.379 s | 0.911 s | 0.968 s |
| 50,000 | 16.456 s | 12.142 s | 11.302 s |

All three runs returned the expected totals. The 50,000-file fixture contained approximately 21.8 MB of input; its highest sampled RSS across the phases was 393.8 MiB. RSS is sampled every 25 ms and at scan boundaries, without forced garbage collection. It is not a byte-accurate peak or a measurement of a large real transcript archive.

The parser cache remains capped at 12,000 files per provider. A larger archive still requires parsing uncached files during a rescan, which explains the smaller warm-scan benefit at 50,000 files. An additional byte limit or persistent index remains a future optimization to consider with representative real-log measurements; this audit did not establish a need for a database or renderer rewrite.

## Reproduce locally

```sh
npm ci
npx playwright install chromium webkit
npm run verify
npm run benchmark -- --files 12000
```

No production data, publishing or Actions minutes are involved. `artifacts/verification.json` records the operating system, Node version, selected browsers, counts and skipped checks; separate logs and package/browser reports retain the detail. Generated reports stay outside version control.
