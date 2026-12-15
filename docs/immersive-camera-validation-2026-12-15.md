# Immersive brain and camera — 15 December 2026

## Result and scope

The visible brain consists entirely of transparent fibres and points. The
original MRI-derived meshes act as an invisible guide: connected strands follow
their curvature and folds, and existing graph connections receive curved display
paths where a suitable path exists. The former planar scan bands are replaced by
locally rounded fold contours. No filled cortical face or translucent surface
layer is shown. Perspective, fine foreground strands and softer rear strands
provide depth while keeping the other side visible.

An incoming pulse now gives its actual contact a brief bright core, followed by
a local front of colour across nearby contour fibres. The existing propagation
through the measured graph is also easier to see. Both effects read the same
incoming phase and gain; there is no added clock or pulse source. The contour
pass no longer receives the broad regional lamp field, keeping contact contrast
local. The original soft background reflection remains a separate effect.

![Brain camera preview: overview, selected project, camera close-up and mobile](immersive-camera-preview.jpg)

**Validation status:** this fold-contour and impact correction passed the final
local Node, packed-installation and scoped WebKit gate, followed by five native
camera captures and a separate continuous replay of the selected-model impact.
The preview comes from that final camera review. The results below apply to this
correction, including the final contact-light response.

This changes the WebGL brain and its camera controls. Dashboard layout, data
readers, metrics, filters and the calendar's data model are retained. The branch
starts at `95775a93d1c59126bf9930f4da4d17243e1e37e9`, carrying the mobile
top/bottom stream correction from PR #4.

## Camera

| Input | Result |
| --- | --- |
| One-pointer drag | Orbit with a drag threshold and damped release. |
| Wheel over the brain | Perspective zoom anchored under the pointer. |
| Camera − / + | Zoom from 65% to 400%; separate from data drill-down. |
| Shift-drag | Pan the camera. |
| Two touch contacts | Pinch and pan together. |
| Arrow keys / Shift-arrow keys | Rotate / pan the focused brain. |
| Home, camera reset or double tap | Restore the camera without clearing the selected data. |

CPU projection, marker placement, hit testing and the shaders share one pinhole
projection. User zoom and pan are applied after the existing data-framing rig.
Reduced motion removes momentum while keeping manual control. The original
canvas is reused through charts, drawers, calendar navigation and context restore.
The fold-contour and impact correction retains this camera behavior.

## Geometry and invariants

All five original OBJ hashes match the source files recorded in the existing
point cloud. One proper rotation, global centering and uniform scale register
all 9,800 existing points to the original surfaces: maximum distance
`8.8658e-7` in the viewer's normalized coordinates. No per-component fitting or
movement of activity points is used.

| MRI guide LOD | Vertices | Triangles | Point-to-surface distance, p95 |
| --- | ---: | ---: | ---: |
| High | 47,898 | 95,989 | 0.001582 |
| Low | 17,925 | 35,989 | 0.003622 |

The binary is **1,450,098 bytes**, with quantized positions, transferred smooth
normals, signed local curvature and Uint16 indices. Its SHA-256 is
`a605fa3893d3508b6f166d52e44ff3b8a3beb739e5ab228681d4c564cadf9ccf`.
These are reference-mesh counts from [the asset metadata](../public/brain.cortex.json),
not counts of visible filled faces. The current fibre builder and invisible
depth pass use the low guide LOD. Visible contour density is controlled separately.

The original [brain.points.json](../public/brain.points.json) is byte-identical:
`a25b5599d59890b38cda38acf14e20cdb2ad9fbe917efbd1ad456749dfd6e214`.
The original point identities, graph relationships, measurements and pulse clocks
are retained. Curve samples are display vertices only. The existing endpoint
colours and firing values are interpolated along each displayed path, and moving
highlights follow that same path using the existing time and phase. There is no
second pulse clock or new activity source. The contact-lighting layer receives
the existing incoming positions, colours, gains and phases through the draw
callback; a pulse is still computed once per frame.

Both hemispheres are closed, manifold and consistently wound at both guide LODs.
The smaller reduced cerebellum/stem components retain localized simplification
defects: 21 boundary and 30 nonmanifold edges in high, 20 and 45 in low, plus
some locally inconsistent winding. These diagnostics are recorded rather than
hidden or repaired by filling folds. No triangle is degenerate; all component
volumes are positive. Both sides participate in the off-screen nearest-depth
pass; the visible fibre layer stays transparent. The guide and derived lines are
illustrative geometry, not a medical model or a reconstruction of neural connectivity.

The preparation script verifies the source hashes and registration before
packing. Full regeneration and a separate `--check` reproduced the same binary.
VTK 9.3.1 and NumPy are build-only dependencies. Source archive URLs, checksums,
transformation, errors and CC BY-SA 3.0 attribution are in `brain.cortex.json`.

## Rendering and resource behavior

The depth prepass resolves the nearest guide surface into a private framebuffer.
Its triangles never write colour or opacity into the visible canvas. The visible
pass draws only narrow contour ribbons with soft pixel edges. It uses no depth
test, so rear fibres remain visible. The depth map supplies a weak relative-depth
cue to the measured network rather than an opaque occluder. There is no cortical
material pass, surface-colour texture or whole-surface composite.

[brain-fibres.mjs](../public/brain-fibres.mjs) smooths the MRI guide's signed
curvature field locally, then stitches crossings at two levels into continuous
fold contours. Uniform arc sampling, bounded local fairing and shared Hermite
tangents round those strands without global plane slices. The final spline is
not forced back onto individual flat triangles: 45 independent distance probes
across all five components were within 0.012 normalized units of their own guide.
Curvature-free synthetic fixtures retain an explicit planar fallback for the
independent framebuffer tests. The same module caches paths between existing
graph endpoints, with up to 32 display samples per measured connection and exact
original endpoints.
[brain-network-fibres.mjs](../public/brain-network-fibres.mjs) turns those paths
into display ribbons while keeping the original edges and pulse inputs. A route
that cannot safely follow the guide retains its original connection. Project and
model streams keep their existing ports, including the top/bottom mobile routing.

The single off-screen colour-depth texture plus its depth attachment use
approximately 4.3 MB at the desktop cap or 1.9 MB at the compact cap. Contour
buffers are capped at 24,000 segments for the fuller profile and 15,000 for the
compact profile. The current guide produces 23,659 segments in 103 strands for
the fuller profile and 14,996 segments in 62 strands for the compact profile.
Spatial selection spreads whole strands across the brain, preserving continuous
curves. The shared candidate cache is capped at 180,000 segments, approximately
6.5 MB for its packed centreline data at the cap. Zoom can select the fuller
contour profile; slower frames can retain the compact profile. Neither choice
changes recorded activity. Hidden mobile Menu and Activity views stop actual GPU
submissions; closing them resumes the same renderer. The browser suite checks
this behavior directly.

### Contact impact

[brain-impact.mjs](../public/brain-impact.mjs) collects a bounded set of up to
four current incoming contacts. It uses each existing contact's exact position,
route colour and eligible gain, with age derived from
`pulse.clock - waveArrival(0, 0, 1)`. The landing phase remains **0.272**; only
ages from **0** up to **0.22** participate. The outgoing phase at 0.694 does not
create a second impact. The display field is cleared on every draw, and the
caller gates it with the existing activity, reveal and focus state.

Impact accumulation precedes the existing 0.004 propagation cutoff. A targeted
model review found valid arrivals with raw gain around 0.00181; that graph cutoff
had prevented their contact flash as well. The graph's propagation threshold and
timing remain unchanged. The impact shaders apply the monotonic optical response
`1 - exp(-12 * sqrt(rawGain))` to make small real arrivals visible. Zero gain stays
zero, and the original gain sent to the renderer and all numeric readings remain
unchanged.

The contour shaders replace broad lamp illumination with a brief near-white
core, a coloured front that expands locally across existing fibres, and a short
decay. They also modestly widen nearby strands during the strike. No new halo
quad or filled geometry is added: the space between those fibres stays
transparent. The two four-element impact arrays replace the previous two lamp
arrays, keeping the contour fragment uniform budget unchanged. The main network
uses the same impact field to emphasize its existing contact points; propagation
still follows the original measured graph.

Invalid metadata, failed downloads or missing optional GPU support preserve the
original wire-network fallback. A failed parallel asset request aborts its
siblings. Context recovery recreates the depth/fibre resources and camera on the
existing canvas.

## Verification

The final local gate passed on **macOS arm64, Node 26.7.0 and WebKit 27.2**.
The command was:

```sh
npm run verify -- --browser webkit --report artifacts/organic-impact-verification.json
```

| Current candidate check | Recorded result |
| --- | --- |
| Node suite | 285 / 285 passed; no failures or skips. |
| Packed installation and startup | Passed. |
| Complete WebKit journeys | 35 / 35 passed; no skips, flakes or browser errors. |
| Overall gate | Passed. |

The report is
`/tmp/tokencortex-contour-impact-adb8f35fd53d/artifacts/organic-impact-verification.json`
on the test host.

The suite covers camera/data invariants, GPU context recovery, drawer
pause/resume and top/bottom mobile routing. Production-framebuffer tests check
visible front and rear contour strokes with transparent spaces between them.
The passing impact checks establish that incoming arrivals use the existing
clock and contact, have no outgoing duplicate, remain bounded and clear when inactive.
Tests use synthetic data and fresh browser profiles; no GitHub Actions workflow
is required or added.

### Native visual review

The final five-view camera review ran in **Mac WebKit 27.2** against the same
renderer code as the passing gate. The report at
`/tmp/tokencortex-impact-release-review-adb8f35fd53d/report.json` records desktop
overview, selected project, camera close-up, mobile selected project and mobile
overview. Every view reported the renderer, anatomy, curved fibres and depth as
ready, with no JavaScript, shader or GL errors.

Short samples of actual submitted frames gave:

| View | Median frame interval | p95 frame interval |
| --- | ---: | ---: |
| Desktop, all projects | 19 ms | 26 ms |
| Desktop, selected project close-up | 20 ms | 23 ms |
| Mobile viewport, selected project | 40 ms | 42 ms |

The separate **gpt-6-astra** replay checked the selected-model case that exposed
the suppressed small impacts. The report at
`/tmp/tokencortex-impact-release-motion-adb8f35fd53d/report.json` records ten
seconds of continuous motion and captures: 364 sampled frames, 189 carrying an
impact, 39 strike-phase frames and 78 wake-phase frames. The same-arrival check
passed. The strike was captured at age 0.0221059 and its wake at age 0.1075776,
at the same contact with raw gain approximately 0.0018104 in both. The maximum
raw gain observed in the sequence was 0.0221122. No JavaScript, shader or GL errors
were recorded. This replay checks temporal behavior; its instrumented frame
counts are not a separate performance benchmark.

![Actual gpt-6-astra frames: quiet contours, contact strike and its wake](brain-impact-preview.jpg)

Quiet contours, then the strike and wake of the same small incoming contact.
These are completed renderer frames; no pulse event or phase was injected.

Run `node scripts/review-brain.mjs <new-output-directory> [demo-url]` to repeat
the standard camera review with fresh contexts and real GPU diagnostics. These
are short observations from the Mac test host, not physical iPhone or Windows
performance claims. The compact view deliberately runs more slowly at rest.

To repeat the contact-phase review on the public preview with Models grouping:

```sh
node scripts/review-brain-impact.mjs artifacts/impact-public-review https://fdwind1991.github.io/TokenCortex/immersive/ --group-models
```

Use a new output directory. Add `--video` to request a recording; the report
records whether video support was available. Omitting the URL uses the local
synthetic fixture.
