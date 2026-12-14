#!/usr/bin/env python3
"""Rebuild the decorative surface topology without changing brain.points.json.

Usage:
    python3 scripts/prepare-brain-surface.py
    python3 scripts/prepare-brain-surface.py --check

Build-only dependencies, verified with NumPy 2.3.5 and SciPy 1.17.0:
    python3 -m pip install numpy==2.3.5 scipy==1.17.0

Neither the viewer nor its Node tests require Python, NumPy or SciPy. The
algorithm uses no randomness. The fixed source and topology hashes reject
changes in vertex order, input data or numerical-library output before writing.
Only short local surface links and tangent-plane display triangles are derived;
these do not represent anatomical connectivity or measured activity.
"""

from __future__ import annotations

import argparse
import hashlib
import json
from collections import Counter
from pathlib import Path

try:
    import numpy as np
    from scipy.spatial import Delaunay, QhullError, cKDTree
except ImportError as error:
    raise SystemExit(
        "Surface preparation requires build-only dependencies: "
        "python3 -m pip install numpy==2.3.5 scipy==1.17.0"
    ) from error


POINT_COUNT = 9_800
SOURCE_SHA256 = "a25b5599d59890b38cda38acf14e20cdb2ad9fbe917efbd1ad456749dfd6e214"
TOPOLOGY_SHA256 = "b84ca3b111dd66e0306e1ffacefffd961907cc8e8e5ce7ee467478d653ee9d83"
PROVENANCE_COMMIT = "2137061454d50e845c394f36ca13057e32e4d429"


def local_edges(points, normals, groups, distances, neighbours):
    """Six nearest candidates, restricted to short tangential surface links."""
    edges = set()
    for a in range(len(points)):
        for b, distance in zip(neighbours[a, 1:7], distances[a, 1:7]):
            b = int(b)
            if distance > 0.09 or groups[a] != groups[b]:
                continue
            if np.dot(normals[a], normals[b]) < 0.1:
                continue
            direction = (points[b] - points[a]) / distance
            if max(abs(np.dot(direction, normals[a])), abs(np.dot(direction, normals[b]))) > 0.82:
                continue
            edges.add((min(a, b), max(a, b)))
    return sorted(edges)


def surface_triangles(points, normals, groups, distances, neighbours):
    """Small tangent-plane Delaunay patches; no hull across anatomical folds.

    The final edge-incidence bound avoids excessive stacked transparent faces.
    Remaining holes preserve the point-cloud character of the source asset.
    """
    candidates = {}
    for centre in range(len(points)):
        normal = normals[centre]
        ids = [centre]
        for neighbour, distance in zip(neighbours[centre, 1:], distances[centre, 1:]):
            neighbour = int(neighbour)
            if distance > 0.115 or groups[centre] != groups[neighbour]:
                continue
            if np.dot(normal, normals[neighbour]) < 0.25:
                continue
            if abs(np.dot((points[neighbour] - points[centre]) / distance, normal)) > 0.72:
                continue
            ids.append(neighbour)
        if len(ids) < 3:
            continue

        basis_axis = np.array([0.0, 1.0, 0.0]) if abs(normal[1]) < 0.88 else np.array([1.0, 0.0, 0.0])
        tangent = np.cross(normal, basis_axis)
        tangent /= np.linalg.norm(tangent)
        bitangent = np.cross(normal, tangent)
        relative = points[ids] - points[centre]
        projected = np.column_stack((relative @ tangent, relative @ bitangent))
        if len(ids) == 3:
            simplices = [[0, 1, 2]]
        else:
            try:
                simplices = Delaunay(projected).simplices
            except QhullError:
                continue

        for simplex in simplices:
            if 0 not in simplex:
                continue
            key = tuple(sorted(ids[int(i)] for i in simplex))
            if key in candidates:
                continue
            a, b, c = key
            triangle = points[[a, b, c]]
            ab, ac, bc = triangle[1] - triangle[0], triangle[2] - triangle[0], triangle[2] - triangle[1]
            lengths = np.array([np.linalg.norm(ab), np.linalg.norm(ac), np.linalg.norm(bc)])
            if lengths.max() > 0.115 or lengths.min() < 0.006:
                continue
            if min(np.dot(normals[a], normals[b]), np.dot(normals[a], normals[c]), np.dot(normals[b], normals[c])) < 0.18:
                continue
            cross = np.cross(ab, ac)
            twice_area = np.linalg.norm(cross)
            if twice_area < 0.00006:
                continue
            mean_normal = normals[a] + normals[b] + normals[c]
            mean_normal /= np.linalg.norm(mean_normal)
            alignment = np.dot(cross / twice_area, mean_normal)
            if abs(alignment) < 0.72:
                continue
            # 1 is equilateral; degenerate triangles approach 0.
            quality = 2 * np.sqrt(3) * twice_area / np.sum(lengths ** 2)
            if quality < 0.24:
                continue
            oriented = (a, b, c) if alignment > 0 else (a, c, b)
            candidates[key] = (quality * abs(alignment), oriented)

    accepted = []
    incidence = Counter()
    for key, (_, oriented) in sorted(candidates.items(), key=lambda item: (-item[1][0], item[0])):
        a, b, c = key
        edges = ((a, b), (a, c), (b, c))
        if any(incidence[edge] >= 2 for edge in edges):
            continue
        accepted.append(oriented)
        incidence.update(edges)
        if len(accepted) == 30_000:
            break
    return sorted(accepted, key=lambda triangle: tuple(sorted(triangle)))


def compact_json(value):
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def main():
    root = Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=root / "public/brain.points.json")
    parser.add_argument("--output", type=Path, default=root / "public/brain.surface.json")
    parser.add_argument("--check", action="store_true", help="compare generated bytes without writing")
    args = parser.parse_args()
    if args.source.resolve() == args.output.resolve():
        parser.error("The output must not overwrite the source point cloud.")

    raw_source = args.source.read_bytes()
    source_sha256 = hashlib.sha256(raw_source).hexdigest()
    if source_sha256 != SOURCE_SHA256:
        raise SystemExit("The source point-cloud bytes differ from the preserved baseline.")
    source = json.loads(raw_source)
    points = np.asarray(source["positions"], dtype=np.float64).reshape(-1, 3)
    normals = np.asarray(source["normals"], dtype=np.float64).reshape(-1, 3)
    groups = np.asarray(source["groups"], dtype=np.int16)
    if not (source["count"] == len(points) == len(normals) == len(groups) == POINT_COUNT):
        raise SystemExit("The source must contain exactly 9,800 aligned positions, normals and groups.")
    if not (np.isfinite(points).all() and np.isfinite(normals).all()):
        raise SystemExit("The source geometry must contain finite values.")

    distances, neighbours = cKDTree(points).query(points, k=15, workers=1)
    edges = local_edges(points, normals, groups, distances, neighbours)
    triangles = surface_triangles(points, normals, groups, distances, neighbours)
    topology = {
        "edges": [index for edge in edges for index in edge],
        "triangles": [index for triangle in triangles for index in triangle],
    }
    if hashlib.sha256(compact_json(topology)).hexdigest() != TOPOLOGY_SHA256:
        raise SystemExit(
            "Generated topology differs from the verified prototype. "
            "Use NumPy 2.3.5 and SciPy 1.17.0; do not replace the asset without reviewing the difference."
        )

    attribution = dict(source["attribution"])
    attribution["changes"] += (
        " Surface links and tangent-plane display triangles from the TokenCortex Immersive Lab"
        " index these unchanged 9,800 positions and normals."
        " These links are display geometry, not anatomical connectivity."
    )
    attribution["adaptation_source"] = (
        "https://github.com/fdwind1991/TokenCortex/blob/ae71007/public/brain.points.json"
    )
    surface = {
        "version": 1,
        "pointCount": POINT_COUNT,
        "sourceSha256": source_sha256,
        **topology,
        "attribution": attribution,
        "provenanceCommit": PROVENANCE_COMMIT,
    }
    output = compact_json(surface) + b"\n"
    if args.check:
        if not args.output.is_file() or args.output.read_bytes() != output:
            raise SystemExit("The surface asset is missing or differs from its deterministic preparation.")
    else:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_bytes(output)
    print(json.dumps({
        "checked": args.check,
        "pointCount": POINT_COUNT,
        "edges": len(edges),
        "triangles": len(triangles),
        "bytes": len(output),
        "sourceSha256": source_sha256,
        "topologySha256": TOPOLOGY_SHA256,
    }))


if __name__ == "__main__":
    main()
