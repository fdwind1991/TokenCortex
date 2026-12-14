# Immersive anatomy integration — 14 December 2026

## Result

The finer anatomical surface from **TokenCortex · Immersive Lab**, source commit
`2137061454d50e845c394f36ca13057e32e4d429`, now sits behind the existing measured
network. It adds short surface fibres, subtle points, normal-based shading and a
restrained rim. The coloured network and its existing pulses remain the activity
display. Mobile drawers and the desktop layout are preserved.

![Existing anatomy on the left; integrated detail on the right](brain-preview.jpg)

The preview contains actual Mac WebKit screenshots with synthetic data. The
desktop crop and emulated phone use the same data, camera and reduced-motion
setting on both sides. A static image does not demonstrate pulse timing.

## What was carried across

| Component | Integration |
| --- | --- |
| Original 9,800 surface points and normals | Reused byte-for-byte from `brain.points.json`. |
| 11,662 local surface triangles | Separate, neutral anatomical backdrop. |
| 18,151 short local fibres | Decorative surface detail, separate from usage edges. |
| Front-facing normals and soft rim | Static depth cues; no new oscillator or moving highlight. |
| Mobile detail budget | Every other complete surface edge on compact displays; slow frames retain the surface while omitting its extra fibres and points. |

Prototype synthetic regions, route anchors, projects and day fixtures were not
imported. No Three.js, camera controller, postprocessing dependency or runtime
package download was added.

The optional layer uses one vertex array, one static vertex buffer and one static
index buffer. It needs approximately 414 KB of buffer storage and at most three
additional draw calls. Geometry is prepared once, not rebuilt each frame. It uses
the existing camera/projection and premultiplied-alpha blend convention, then
restores the parent WebGL state. It fades away during chart and calendar
transitions. Its request is abortable and bounded to four seconds; an unavailable
topology or unsupported vertex-array extension leaves the original renderer
operational.

## Pulse preservation

The previous mobile commit is `0f27b3c5e53af81510b730af8ba21490237a49e5`.
It was merged into main as `c6ec9691c46daff78bd50e7fdda83604198c2c1d`; the two
commits have identical trees. This change is based on that merged main.

A one-time source comparison found **27 of 27 protected functions and shader
blocks byte-identical** to that baseline. This includes route/contact selection,
the pulse oscillator, wave propagation, branching energy, stream appearance,
route drawing and both complete main shaders. The original mesh/partition,
camera logic, frame timing and the mobile external-stream gate are unchanged.

The SHA-256 of the unchanged original point asset is:

```text
a25b5599d59890b38cda38acf14e20cdb2ad9fbe917efbd1ad456749dfd6e214
```

All 36,302 edge indices and 34,986 triangle indices exactly match the prototype.
Two independent preparations produced the same output bytes. The JSON topology
hash for `{edges,triangles}` is:

```text
b84ca3b111dd66e0306e1ffacefffd961907cc8e8e5ce7ee467478d653ee9d83
```

`scripts/prepare-brain-surface.py --check` reproduces the asset using the build-only
NumPy/SciPy versions documented in that script. The application and Node tests
do not need Python.

## Verification

Local verification on **macOS arm64, Node 26.7.0, WebKit 27.2**, using isolated
synthetic fixtures and fresh browser profiles:

| Check | Result |
| --- | --- |
| Node suite | **244 passed**, no failures or skips. |
| Packed installation, startup, asset content/MIME and lifecycle | **Passed**, including both new assets. |
| Browser suite | **28 passed**, no failures, skips or retries. |
| New renderer journey | Same canvas/context through drag, keyboard rotation, portrait/landscape/desktop resize, rankings and 2D/3D calendar transitions; no GL errors. |
| Missing topology | Original renderer stays ready; Tools and Projects remain usable. |
| Missing vertex-array extension | Only the optional anatomy falls back; original renderer stays ready. |
| Independent GPU-state probe | Shader compiles/links; program, VAO, buffers, attributes, blend state and viewport restored after full/compact/slow draws. Zero-opacity and disposed layers make no draw calls. |
| Final Home comparison | **2/2 exact UI pixel and layout-geometry matches** at 1280×800 and 390×844, excluding the intentionally changed visual canvas. |
| UI source comparison | HTML, desktop/mobile styles and `mobile-layout.mjs` unchanged. |

The browser suite includes all 25 existing flow/mobile checks plus three anatomy
checks. A separate Linux x64 / Node 24.24.0 packed-installation check also passed.
The geometry tests validate source binding, exact prototype indices, bounds,
anatomical groups, short tangential links, triangle winding/quality and at most
two faces per edge.

The final Home comparison hides the moving canvas, wires, rank overlays and
volatile timestamps for UI pixel comparison; canvas bounds and the complete
recorded UI geometry are compared separately. Six preliminary captures also
covered Home, rankings and the 3D calendar on desktop and phone, without route or
JavaScript errors.

Mobile sizes are emulation, not physical iPhone or Android runs. No new native
Windows run or Chromium GPU run is claimed. No GitHub Actions was used.

Reproduce the release check locally:

```sh
npm run verify -- --browser webkit
```

The adapted brain geometry and renders retain **CC BY-SA 3.0** attribution to
Anderson Winkler. See [third-party notices](../THIRD_PARTY.md).
