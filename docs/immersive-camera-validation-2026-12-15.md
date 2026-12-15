# Immersive brain and camera — 15 December 2026

## Result and scope

The visible brain consists entirely of transparent fibres and points. The
original MRI-derived meshes act as an invisible guide: neutral contour lines
follow their folds, and existing graph connections receive curved display paths
where a suitable path exists. No filled cortical face or translucent surface
layer is shown. Perspective, fine foreground strands and softer rear strands
provide depth while keeping the other side visible. The existing measured
emitters illuminate nearby fibres. The wider background glow is reduced so the
individual strands remain readable.

![Brain camera preview: overview, selected project, camera close-up and mobile](immersive-camera-preview.jpg)

**Validation status:** the wire-only candidate passed the complete local Node,
packed-installation and scoped WebKit gate, followed by a final five-view capture
of the same renderer code. The preview above comes from that final capture;
earlier filled-surface captures are not evidence for this implementation.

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
The wire-only correction retains this camera behavior.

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
second pulse clock or new activity source. The contour layer receives the existing
emitters through the draw callback; a pulse is still computed once per frame.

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

[brain-fibres.mjs](../public/brain-fibres.mjs) generates complete plane contours
from the MRI guide and caches paths between existing graph endpoints.
[brain-network-fibres.mjs](../public/brain-network-fibres.mjs) turns those paths
into display ribbons while keeping the original edges and pulse inputs. A route
that cannot safely follow the guide retains its original connection. Project and
model streams keep their existing ports, including the top/bottom mobile routing.

The single off-screen colour-depth texture plus its depth attachment use
approximately 4.3 MB at the desktop cap or 1.9 MB at the compact cap. Contour
buffers are capped at 24,000 segments for the fuller profile and 15,000 for the
compact profile. Compact mode removes complete cutting planes rather than
alternating segments, preserving continuous curves. Zoom can select the fuller
contour profile; slower frames can retain the compact profile. Neither choice
changes recorded activity. Hidden mobile Menu and Activity views stop actual GPU
submissions; closing them resumes the same renderer. The current gate checks
this behavior directly.

Invalid metadata, failed downloads or missing optional GPU support preserve the
original wire-network fallback. A failed parallel asset request aborts its
siblings. Context recovery recreates the depth/fibre resources and camera on the
existing canvas.

## Verification

The complete local gate passed for this wire-only candidate on **macOS
arm64, Node 26.7.0**, with WebKit explicitly selected. A prior gate for the
superseded filled-surface implementation is not counted as current verification.
The command is:

```sh
npm run verify -- --browser webkit --report artifacts/wire-verification.json
```

The current report is
`/tmp/tokencortex-immersive-candidate-adb8f35fd53d/artifacts/wire-verification.json`
on the test host. It records:

| Current candidate check | Recorded result |
| --- | --- |
| Node suite | 279 / 279 passed; no failures, cancellations, skips or todo cases. |
| Packed installation and startup | Passed. |
| Complete WebKit journeys | 33 / 33 passed; no skips, flakes or browser errors. |
| Overall gate | Passed. |

The passing journeys cover camera/data invariants, GPU context recovery,
drawer pause/resume and top/bottom mobile routing. The production-framebuffer
test verifies visible contour strokes, rear strokes behind the front guide and
transparent spaces between strokes, including camera changes. Tests use
synthetic data and fresh browser profiles; no GitHub Actions workflow is required
or added.

### Final native visual review

The final wire-only review ran in **Mac WebKit 27.2** against the same renderer
code as the passing gate. Its report is
`/tmp/tokencortex-wire-review-final-adb8f35fd53d/report.json` on the test host;
raw reports remain outside the repository. It captured 1440 × 900 desktop and
390 × 844 touch-enabled mobile viewports. All five views reported the renderer,
anatomy, curved fibres and depth as ready, with no JavaScript, shader or GL errors.
The overview recorded 2,204 original edges, including 1,987 surface-following
display paths; these are observations of the synthetic fixture, not fixed counts
for every dataset.

The same final report contains four-second samples of actual submitted
frames:

| View | Median frame interval | p95 frame interval |
| --- | ---: | ---: |
| Desktop, all projects | 17 ms | 18 ms |
| Desktop, selected project at about 202% zoom | 17 ms | 18 ms |
| Mobile viewport, selected project | 33 ms | 35 ms |

These are short observations from the Mac test host, not physical iPhone or
Windows performance claims. The compact view deliberately runs more slowly at rest.
Run `node scripts/review-brain.mjs <new-output-directory> [demo-url]` to repeat
the visual review with fresh contexts and real GPU diagnostics.
