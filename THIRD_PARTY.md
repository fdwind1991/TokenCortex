# Attribution

The MIT license covers the original TokenCortex code. The following assets retain separate terms.

## Brain for Blender

[Anderson Winkler, *Brain for Blender*](https://brainder.org/research/brain-for-blender/), licensed under [Creative Commons Attribution-ShareAlike 3.0 Unported](https://creativecommons.org/licenses/by-sa/3.0/).

The registered hemispheres, cerebellum and brain stem were rotated, normalized and sampled into 9,800 surface points with normals in Blender. The adapted point cloud in [public/brain.points.json](public/brain.points.json), its decorative surface topology in [public/brain.surface.json](public/brain.surface.json), and the associated brain renders in [docs/network.png](docs/network.png) and [docs/brain-preview.jpg](docs/brain-preview.jpg) are distributed under the same CC BY-SA 3.0 license. Credit the author and retain the license when adapting or redistributing those assets. Activity regions are illustrative.

The sampled topology contains short local links and tangent-plane triangles from the TokenCortex Immersive Lab prototype at commit `2137061454d50e845c394f36ca13057e32e4d429`. It references the unchanged original points and normals; these links do not represent anatomical connectivity. [scripts/prepare-brain-surface.py](scripts/prepare-brain-surface.py) reproduces the topology deterministically with build-only NumPy and SciPy dependencies. The current brain view draws lines and points rather than filled cortical faces. The viewer does not require the preparation tools.

The MRI guide geometry in [public/brain.cortex.bin](public/brain.cortex.bin), its [metadata](public/brain.cortex.json), the wire geometry derived from it, the [camera preview renders](docs/immersive-camera-preview.jpg) and the [contact-phase renders](docs/brain-impact-preview.jpg) are also adaptations of Winkler's original pial hemispheres, cerebellum and brain stem, distributed under **CC BY-SA 3.0**. [scripts/prepare-real-brain.py](scripts/prepare-real-brain.py) verifies the original source hashes, applies the existing point cloud's registration, simplifies the guide into two levels of detail, and packs positions, smooth normals and local curvature. Source archives, transformation and geometry checks are recorded in the metadata.

[public/brain-fibres.mjs](public/brain-fibres.mjs) derives connected, locally rounded contour strands from the guide's registered curvature field, plus surface-following display paths between existing graph endpoints. The reference triangles also provide an off-screen depth cue; no filled cortex is shown. Display subdivisions retain the original graph endpoints and do not add recorded activity or new graph connections. The brief contact lighting uses existing incoming pulse positions, colours and phases; it introduces no anatomical measurements. These illustrative fibres are not a reconstruction of biological neural tracts. The preparation tools are build-only; the application has no new runtime dependency. The original implementation code remains covered by MIT; adapted geometry and renders retain CC BY-SA 3.0.

## Inter

Inter Regular and Bold, unmodified static fonts from [Inter v4.1](https://github.com/rsms/inter/releases/tag/v4.1). Copyright The Inter Project Authors. Distributed under the [SIL Open Font License 1.1](public/Inter-LICENSE.txt).
