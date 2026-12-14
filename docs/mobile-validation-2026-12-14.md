# Mobile flow correction — 14 December 2026

Baseline: `ae71007ab0b019573093cfff3bec94d4a704fec7` on `main` (version 1.3.8).
The change is on `fix/mobile-flow-20261214`. No GitHub Actions workflow was added or used.

## Page-by-page changes

| Page | Mobile behavior |
| --- | --- |
| Home | Compact navigation, date, one primary reading and a larger unobstructed network. Cost/selection qualifications and incomplete-source warnings remain visible. |
| Explore menu | Projects, models, agent roles, token mix, tools, calendar, views, details, overview and Copy date are reachable from one drawer. |
| Projects / Models / Roles / Token mix | Full-width, scrollable rankings with readable names and larger rows. Project micro-breakdowns move out of the list; the existing report contains their detail. |
| Project / Model report | Full-width report with its own scrolling, compact metric cards and wrapping names. Back restores the invoking ranking, selected row and scroll position. |
| Filters | One-column facets, wrapping choices, visible source selection and a sticky View selection action. Selections survive navigation and source history. |
| Calendar | Opens in 2D with 44 px day cells and horizontal panning inside the calendar. 3D remains available. The date preview stays below the grid. |
| Tools | Full-width list with wrapping names and both period/all-time count columns. Provider and family filters use the existing data and handlers. |
| Views & compare | Two-column metric choices, followed by readable comparison controls and date inputs. |
| Overview / Details | Full-width scrolling pages. Source failures, scan/version information, qualifications and recorded connections remain available. |
| Activity | A dedicated drawer holds the existing timeline, playback, period controls and secondary totals. Date editing is inline instead of a clipped popover. |

![Mobile Home, Projects and Tools](mobile-preview.jpg)

## Desktop boundary and shared state

`public/mobile.css` is the last stylesheet. Its layout rules apply at `max-width:760px`, plus touch-oriented landscape windows up to 960 px wide and 500 px high. A short 844 × 390 fine-pointer desktop retains the desktop controls. Outside those media queries, only the new mobile-only components are hidden.

`public/mobile-layout.mjs` delegates routes and readings to the existing application. It does not duplicate the renderer, data aggregation or timeline. The same timeline node moves into Activity and returns to its original position when closed, when the viewport widens or when a source is replaced. The empty-selection recovery controls and copy feedback likewise return to their original desktop locations.

Drawers make the background inert, maintain keyboard focus and restore the actual opener. Source replacement releases bindings through the existing AbortSignal lifecycle. Resizing preserves the current report or page. The visible mobile status opens the existing source diagnostics; failed clipboard access gives visible feedback.

The live WebGL canvas and hit plane stay attached. Hidden mobile orbit labels no longer supply screen-edge endpoints to the renderer. The original desktop CSS files are unchanged.

## Executed validation

| Check | Environment / scope | Result |
| --- | --- | --- |
| Node suite | macOS arm64, Node 26.7.0 | 241 passed; no failures or skips |
| Packed installation and startup | Installed package with isolated synthetic source data; includes both new static assets | Passed |
| Browser journeys | macOS WebKit 27.2: 12 existing journeys and 13 mobile journeys | 25 passed; no failures, skips or retries |
| Desktop visual comparison | 17 states at 1280 × 800 and 1440 × 900 | 34/34 exact UI pixel matches and exact geometry matches |
| Mobile captures | 17 states at 375 × 667, 390 × 844, 430 × 932 and 844 × 390 | 68 captures; no route or JavaScript errors; renderer ready |

Mobile browser contexts use touch input and emulated viewport sizes. These results are not a physical iPhone test or a Windows/Android execution result. The host's existing Chromium graphics limitation is documented in [the reliability validation record](validation-1.3.8.md); it is not counted as passed here.

The 13 mobile journeys cover the four viewport sizes, fullscreen drawers, page/viewport overflow, ranking → report → Back, all menu pages, keyboard focus and Escape, date editing, desktop/mobile resize, WebGL fallback, source switching with browser history, incomplete scans, and Copy date including denied clipboard access and expired-date cancellation.

### How the desktop comparison works

The frozen baseline and candidate use the same synthetic demo, WebKit build, fonts, locale, timezone and reduced-motion setting. Each capture records an unmodified screenshot, a stable UI screenshot, the canvas/core/page rectangles and visible-control geometry.

Only the moving canvas, wires, rank overlays and build/scan labels are hidden for the UI pixel comparison. Their surrounding geometry is still checked. `scripts/compare-layout.mjs` compares decoded pixels, so PNG compression differences do not count as visual changes. It uses no pixel-difference tolerance. Both the unmodified screenshots and geometry are retained for review; a matching UI screenshot alone is not treated as proof that the canvas geometry stayed unchanged.

## Reproduce locally

```sh
npm ci
npx playwright install webkit
npm run verify -- --browser webkit
```

Capture the baseline in a checkout of the baseline commit and the candidate in its own checkout. Copy only the candidate’s `scripts/capture-layout.mjs` test utility into the baseline checkout as an untracked file. Use separate, new output directories outside the repository:

```sh
node scripts/capture-layout.mjs --output /path/to/baseline-captures
node scripts/capture-layout.mjs --output /path/to/candidate-captures
node scripts/compare-layout.mjs --baseline /path/to/baseline-captures --candidate /path/to/candidate-captures --report /path/to/desktop-comparison.json
```

To include the additional larger phone and landscape captures, pass:

```sh
--profiles desktop-1280x800,desktop-1440x900,mobile-390x844,mobile-375x667,mobile-430x932,mobile-844x390
```

The scripts create fresh test browser contexts and synthetic fixtures. They do not read user activity stores or reuse signed-in browser profiles.
