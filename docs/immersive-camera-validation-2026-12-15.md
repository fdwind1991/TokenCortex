# Immersive brain and camera — 15 December 2026

## Result and scope

The sparse decorative triangle surface is replaced by a compact adaptation of the
original MRI-derived brain meshes. Smooth folds, real nearest-surface depth,
normal-based light, contact shading and a restrained rim reveal the form. The
existing measured emitters illuminate nearby anatomy. The wider background glow
is reduced so it no longer washes out the shape.

![Actual WebKit captures: overview, selected project, camera close-up and mobile](immersive-camera-preview.jpg)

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

## Geometry and invariants

All five original OBJ hashes match the source files recorded in the existing
point cloud. One proper rotation, global centering and uniform scale register
all 9,800 existing points to the original surfaces: maximum distance
`8.8658e-7` in the viewer's normalized coordinates. No per-component fitting or
movement of activity points is used.

| Display LOD | Vertices | Triangles | Point-to-surface distance, p95 |
| --- | ---: | ---: | ---: |
| High | 47,898 | 95,989 | 0.001582 |
| Low | 17,925 | 35,989 | 0.003622 |

The binary is **1,450,098 bytes**, with quantized positions, transferred smooth
normals, signed local curvature and Uint16 indices. Its SHA-256 is
`a605fa3893d3508b6f166d52e44ff3b8a3beb739e5ab228681d4c564cadf9ccf`.

The original `brain.points.json` is byte-identical:
`a25b5599d59890b38cda38acf14e20cdb2ad9fbe917efbd1ad456749dfd6e214`.
An independent source comparison also confirmed that the 14 core mesh, route,
pulse and timing functions remain identical to the base commit. `drawCurrents`
only adds the material callback; a pulse is still computed once per frame.

Both hemispheres are closed, manifold and consistently wound at both LODs. The
smaller reduced cerebellum/stem components retain localized simplification
defects: 21 boundary and 30 nonmanifold edges in high, 20 and 45 in low, plus
some locally inconsistent winding. These diagnostics are recorded rather than
hidden or repaired by filling folds. No triangle is degenerate; all component
volumes are positive. Rendering both sides through the nearest-depth pass avoids
extra missing faces from culling. This is display geometry, not a medical model
or a model of neural connectivity.

The preparation script verifies the source hashes and registration before
packing. Full regeneration and a separate `--check` reproduced the same binary.
VTK 9.3.1 and NumPy are build-only dependencies. Source archive URLs, checksums,
transformation, errors and CC BY-SA 3.0 attribution are in `brain.cortex.json`.

## Rendering and resource behavior

The depth prepass resolves the nearest surface; the material pass shares its
depth attachment and composites into the original canvas. Rear network geometry
is attenuated while active pulses remain legible. Project/model ribbons keep
their existing visible ports, including the vertical mobile routing.

Additional render targets are limited to approximately 7.2 MB on desktop or
3.2 MB in compact layouts. Small screens use the lower surface LOD and reveal
the high LOD on zoom; slow frames can retain the lower surface LOD. Neither
choice removes measured activity. Hidden mobile Menu and Activity drawers stop
actual GPU submissions; closing the drawer resumes the same renderer.

Invalid metadata, failed downloads or missing optional GPU support preserve the
original network fallback. A failed parallel asset request aborts its siblings.
Context recovery recreates the depth/material resources and camera on the
existing canvas.

## Verification

The complete local gate ran on **macOS arm64, Node 26.7.0, WebKit 27.2**:

```sh
npm run verify -- --browser webkit --report artifacts/immersive-verification.json
```

| Check | Result |
| --- | --- |
| Node suite | 270 / 270 passed, no skips. |
| Packed installation and startup | Passed. |
| WebKit journeys | 33 / 33 passed, no skips, flakes or browser errors. |
| Real depth pixels | Nearest-surface order, rotated and offset viewports passed. |
| Camera | Actual GL uniforms, zoom limits, orbit, pan and unchanged data selection passed. |
| Recovery and hidden views | Context loss/restore and real GPU pause/resume passed. |
| Mobile routing | Real top/bottom ribbon geometry retained through camera movement and resize. |

The seven binary asset/loader tests also passed independently on Linux Node
24.24. Browser tests and captures use synthetic data and fresh browser profiles.
No GitHub Actions workflow is required or added.

The final visual review captured 1440 × 900 desktop and 390 × 844 touch-enabled
mobile viewports. Anatomy and depth were ready in all five captures, with no
shader errors or GL errors. Four-second samples of actual submitted frames gave:

| View | Median frame interval | p95 frame interval |
| --- | ---: | ---: |
| Desktop, all projects | 17 ms | 19 ms |
| Desktop, selected project at about 202% zoom | 17 ms | 19 ms |
| Mobile viewport, selected project | 33 ms | 35 ms |

These are short observations from the Mac test host, not physical iPhone or
Windows performance claims. The compact view deliberately runs more slowly at
rest. Run `node scripts/review-brain.mjs <new-output-directory> [demo-url]` to
repeat the visual review with fresh contexts and real GPU diagnostics.
