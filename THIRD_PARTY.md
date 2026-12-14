# Attribution

The MIT license covers the original TokenCortex code. The following assets retain separate terms.

## Brain for Blender

[Anderson Winkler, *Brain for Blender*](https://brainder.org/research/brain-for-blender/), licensed under [Creative Commons Attribution-ShareAlike 3.0 Unported](https://creativecommons.org/licenses/by-sa/3.0/).

The registered hemispheres, cerebellum and brain stem were rotated, normalized and sampled into 9,800 surface points with normals in Blender. The adapted point cloud in [public/brain.points.json](assets/1a29ddae8190b2913a42818110977ffb326343c9b1f1a915f52fe807d0c93959/brain.points.json), its decorative surface topology in [public/brain.surface.json](assets/1a29ddae8190b2913a42818110977ffb326343c9b1f1a915f52fe807d0c93959/brain.surface.json), and the associated brain renders in [docs/network.png](https://github.com/fdwind1991/TokenCortex/blob/main/docs/network.png) and [docs/brain-preview.jpg](https://github.com/fdwind1991/TokenCortex/blob/main/docs/brain-preview.jpg) are distributed under the same CC BY-SA 3.0 license. Credit the author and retain the license when adapting or redistributing those assets. Activity regions are illustrative.

The surface topology contains short local links and tangent-plane display triangles from the TokenCortex Immersive Lab prototype at commit `2137061454d50e845c394f36ca13057e32e4d429`. It references the unchanged original points and normals; these links do not represent anatomical connectivity. [scripts/prepare-brain-surface.py](https://github.com/fdwind1991/TokenCortex/blob/main/scripts/prepare-brain-surface.py) reproduces the topology deterministically with build-only NumPy and SciPy dependencies. The viewer does not require those tools.

## Inter

Inter Regular and Bold, unmodified static fonts from [Inter v4.1](https://github.com/rsms/inter/releases/tag/v4.1). Copyright The Inter Project Authors. Distributed under the [SIL Open Font License 1.1](assets/1a29ddae8190b2913a42818110977ffb326343c9b1f1a915f52fe807d0c93959/Inter-LICENSE.txt).
