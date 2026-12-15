# Attribution

The MIT license covers the original TokenCortex code. The following assets retain separate terms.

## Brain for Blender

[Anderson Winkler, *Brain for Blender*](https://brainder.org/research/brain-for-blender/), licensed under [Creative Commons Attribution-ShareAlike 3.0 Unported](https://creativecommons.org/licenses/by-sa/3.0/).

The registered hemispheres, cerebellum and brain stem were rotated, normalized and sampled into 9,800 surface points with normals in Blender. The adapted point cloud in [public/brain.points.json](assets/b0ead5452a8289a7ebc626b99167b0c76a6574832d3a9da66d3b802d5c486d87/brain.points.json), its decorative surface topology in [public/brain.surface.json](assets/b0ead5452a8289a7ebc626b99167b0c76a6574832d3a9da66d3b802d5c486d87/brain.surface.json), and the associated brain renders in [docs/network.png](https://github.com/fdwind1991/TokenCortex/blob/a96d9942e31517e96da44fdc25b4fa842b0e3a22/docs/network.png) and [docs/brain-preview.jpg](https://github.com/fdwind1991/TokenCortex/blob/a96d9942e31517e96da44fdc25b4fa842b0e3a22/docs/brain-preview.jpg) are distributed under the same CC BY-SA 3.0 license. Credit the author and retain the license when adapting or redistributing those assets. Activity regions are illustrative.

The surface topology contains short local links and tangent-plane display triangles from the TokenCortex Immersive Lab prototype at commit `2137061454d50e845c394f36ca13057e32e4d429`. It references the unchanged original points and normals; these links do not represent anatomical connectivity. [scripts/prepare-brain-surface.py](https://github.com/fdwind1991/TokenCortex/blob/a96d9942e31517e96da44fdc25b4fa842b0e3a22/scripts/prepare-brain-surface.py) reproduces the topology deterministically with build-only NumPy and SciPy dependencies. The viewer does not require those tools.

The detailed display surface in [public/brain.cortex.bin](assets/b0ead5452a8289a7ebc626b99167b0c76a6574832d3a9da66d3b802d5c486d87/brain.cortex.bin), its [metadata](assets/b0ead5452a8289a7ebc626b99167b0c76a6574832d3a9da66d3b802d5c486d87/brain.cortex.json) and the [camera preview renders](https://github.com/fdwind1991/TokenCortex/blob/a96d9942e31517e96da44fdc25b4fa842b0e3a22/docs/immersive-camera-preview.jpg) are also adaptations of Winkler's original pial hemispheres, cerebellum and brain stem, distributed under **CC BY-SA 3.0**. [scripts/prepare-real-brain.py](https://github.com/fdwind1991/TokenCortex/blob/a96d9942e31517e96da44fdc25b4fa842b0e3a22/scripts/prepare-real-brain.py) verifies the original source hashes, applies the existing point cloud's registration, simplifies the surface into two levels of detail, and packs positions, smooth normals and local curvature for the viewer. Source archives, transformation and geometry checks are recorded in the metadata. These display triangles do not add activity, change recorded routes or claim anatomical neural connectivity. The preparation tools are build-only; the application has no new runtime dependency.

## Inter

Inter Regular and Bold, unmodified static fonts from [Inter v4.1](https://github.com/rsms/inter/releases/tag/v4.1). Copyright The Inter Project Authors. Distributed under the [SIL Open Font License 1.1](assets/b0ead5452a8289a7ebc626b99167b0c76a6574832d3a9da66d3b802d5c486d87/Inter-LICENSE.txt).
