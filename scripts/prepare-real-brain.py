#!/usr/bin/env python3
"""Prepare registered cortical display LODs from the five original Winkler OBJs.

    python3 scripts/prepare-real-brain.py --source-dir /path/to/brain-originals
    python3 scripts/prepare-real-brain.py --source-dir /path/to/brain-originals --check

Build-only dependencies: VTK 9.3.1 and NumPy (verified with 2.3.5).
The originals must match all SHA-256 values in brain.points.json. No network,
random sampling, point-cloud edits, independent group transforms or hole filling
are used. All 9,800 retained samples are checked against the registered source
triangles before decimation. Binary layout is documented by brain.cortex.json.
"""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
import vtk
from vtk.util.numpy_support import numpy_to_vtk, numpy_to_vtkIdTypeArray, vtk_to_numpy


SOURCE_SHA256 = "a25b5599d59890b38cda38acf14e20cdb2ad9fbe917efbd1ad456749dfd6e214"
ROTATION = np.array([[0., -1., 0.], [0., 0., 1.], [-1., 0., 0.]])
POSITION_SCALE = 2 / 32767
CAVITY_LENGTH = .04
VERTEX_TYPE = np.dtype([("position", "<i2", (3,)), ("normal", "i1", (3,)), ("cavity", "i1")])
SOURCE_ARCHIVES = [
    {"file": "pial_Full_obj.tar.bz2",
     "url": "https://s3.us-east-2.amazonaws.com/brainder/software/brain4blender/smallfiles/pial_Full_obj.tar.bz2",
     "sha256": "b405015b9039bc0b0effb8947423b6c4ea9513406459fefd85e8f8b7c330ada2"},
    {"file": "subcortical_obj.tar.bz2",
     "url": "https://s3.us-east-2.amazonaws.com/brainder/software/brain4blender/smallfiles/subcortical_obj.tar.bz2",
     "sha256": "a489f40e11b1acfa4be8668d6cf4274c43934f5b4080ad8c2b2d80baf2aab2b2"},
]


def note(stage, **values):
    print(json.dumps({"stage": stage, **values}, separators=(",", ":")), flush=True)


def geometry(poly):
    points = vtk_to_numpy(poly.GetPoints().GetData()).astype(np.float64, copy=False)
    cells = poly.GetPolys()
    offsets = vtk_to_numpy(cells.GetOffsetsArray())
    if not np.all(np.diff(offsets) == 3):
        raise ValueError("Every cortical face must be a triangle")
    faces = vtk_to_numpy(cells.GetConnectivityArray()).reshape(-1, 3).astype(np.int64, copy=False)
    return points, faces


def polydata(points, faces):
    poly = vtk.vtkPolyData()
    vertices = vtk.vtkPoints()
    vertices.SetData(numpy_to_vtk(np.ascontiguousarray(points, dtype=np.float64), deep=True))
    cells = vtk.vtkCellArray()
    cells.SetData(
        numpy_to_vtkIdTypeArray(np.arange(len(faces) + 1, dtype=np.int64) * 3, deep=True),
        numpy_to_vtkIdTypeArray(np.ascontiguousarray(faces, dtype=np.int64).ravel(), deep=True),
    )
    poly.SetPoints(vertices)
    poly.SetPolys(cells)
    return poly


def smooth_normals(poly):
    operation = vtk.vtkPolyDataNormals()
    operation.SetInputData(poly)
    operation.SplittingOff()
    operation.ConsistencyOn()
    operation.AutoOrientNormalsOn()
    operation.ComputePointNormalsOn()
    operation.ComputeCellNormalsOff()
    operation.Update()
    result = vtk.vtkPolyData()
    result.DeepCopy(operation.GetOutput())
    return result


def edge_table(faces):
    edges = np.sort(np.stack((faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]), axis=1), axis=2)
    unique, inverse, counts = np.unique(edges.reshape(-1, 2), axis=0, return_inverse=True, return_counts=True)
    return unique, inverse.reshape(-1, 3), counts


def topology_report(points, faces):
    edges, _, counts = edge_table(faces)
    cross = np.cross(points[faces[:, 1]] - points[faces[:, 0]], points[faces[:, 2]] - points[faces[:, 0]])
    volume = np.einsum("ij,ij->i", points[faces[:, 0]], cross).sum() / 6
    return {
        "vertices": len(points), "triangles": len(faces), "edges": len(edges),
        "euler": len(points) - len(edges) + len(faces),
        "boundaryEdges": int(np.sum(counts == 1)), "nonManifoldEdges": int(np.sum(counts > 2)),
        "degenerateFaces": int(np.sum(np.linalg.norm(cross, axis=1) < 1e-12)),
        "signedVolume": float(volume),
    }


def require_closed(report):
    if report["boundaryEdges"] or report["nonManifoldEdges"] or report["degenerateFaces"] or report["signedVolume"] <= 0:
        raise ValueError("Cortex must be closed, nondegenerate and outward-wound: " + json.dumps(report))


def remove_single_face_fins(points, faces):
    """Remove only zero-volume flaps observed in QEM; never fill a hole.

    A removable face has two boundary edges and one triply shared attachment
    edge. Its free vertex belongs to that face alone; attachments must be unique.
    Every other face is retained, followed by a separate closed-manifold gate.
    """
    _, edge_ids, counts = edge_table(faces)
    face_counts = counts[edge_ids]
    candidates = (np.sum(face_counts == 1, axis=1) == 2) & (np.sum(face_counts == 3, axis=1) == 1)
    degree = np.bincount(faces.ravel(), minlength=len(points))
    attachment_position = np.argmax(face_counts, axis=1)
    apex_position = np.array([2, 0, 1])[attachment_position]
    apex = faces[np.arange(len(faces)), apex_position]
    candidates &= degree[apex] == 1
    ids = np.flatnonzero(candidates)
    if len(ids):
        attachments = edge_ids[ids, attachment_position[ids]]
        _, reverse, multiplicity = np.unique(attachments, return_inverse=True, return_counts=True)
        candidates[ids] &= multiplicity[reverse] == 1
    kept = faces[~candidates]
    used, inverse = np.unique(kept.ravel(), return_inverse=True)
    return points[used], inverse.reshape(-1, 3), int(candidates.sum())


def nearest(poly, queries, locator=None):
    if locator is None:
        locator = vtk.vtkStaticCellLocator()
        locator.SetDataSet(poly)
        locator.BuildLocator()
    distances = np.empty(len(queries))
    closest = np.empty((len(queries), 3))
    cells = np.empty(len(queries), dtype=np.int64)
    cell_id, sub_id, squared = vtk.mutable(0), vtk.mutable(0), vtk.mutable(0.)
    hit = [0., 0., 0.]
    for i, point in enumerate(queries):
        locator.FindClosestPoint(point, hit, cell_id, sub_id, squared)
        distances[i] = np.sqrt(float(squared))
        closest[i] = hit
        cells[i] = int(cell_id)
    return distances, closest, cells


def statistics(values):
    return {"count": len(values), "rms": float(np.sqrt(np.mean(values ** 2))),
            "median": float(np.median(values)), "p95": float(np.quantile(values, .95)), "max": float(values.max())}


def source_cavity(points, faces, normals):
    # A fixed world-space scale makes the field independent of the chosen LOD.
    edges, _, _ = edge_table(faces)
    a, b = edges.T
    delta = points[b] - points[a]
    squared = np.maximum(1e-12, np.einsum("ij,ij->i", delta, delta))
    degree = np.bincount(edges.ravel(), minlength=len(points))
    sums = np.bincount(a, weights=np.einsum("ij,ij->i", delta, normals[a]) / squared, minlength=len(points))
    sums += np.bincount(b, weights=-np.einsum("ij,ij->i", delta, normals[b]) / squared, minlength=len(points))
    cavity = np.clip(CAVITY_LENGTH * sums / np.maximum(1, degree), -1, 1)
    adjacent = np.bincount(a, weights=cavity[b], minlength=len(points)) + np.bincount(b, weights=cavity[a], minlength=len(points))
    return .75 * cavity + .25 * adjacent / np.maximum(1, degree)


def transfer_shading(source, points, lod_normals):
    _, closest, ids = nearest(source["poly"], points, source["locator"])
    faces = source["faces"][ids]
    corners = source["points"][faces]
    u, v, q = corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0], closest - corners[:, 0]
    d00 = np.einsum("ij,ij->i", u, u)
    d01 = np.einsum("ij,ij->i", u, v)
    d11 = np.einsum("ij,ij->i", v, v)
    d20 = np.einsum("ij,ij->i", q, u)
    d21 = np.einsum("ij,ij->i", q, v)
    denominator = np.maximum(1e-30, d00 * d11 - d01 * d01)
    wb, wc = (d11 * d20 - d01 * d21) / denominator, (d00 * d21 - d01 * d20) / denominator
    weights = np.clip(np.column_stack((1 - wb - wc, wb, wc)), 0, 1)
    weights /= weights.sum(axis=1, keepdims=True)
    normals = np.einsum("ij,ijk->ik", weights, source["normals"][faces])
    normals /= np.maximum(1e-12, np.linalg.norm(normals, axis=1, keepdims=True))
    # A collapsed fold can be nearer its opposite wall. Keep the LOD's outward
    # smooth normal in that case instead of transferring an inverted highlight.
    fallback = np.einsum("ij,ij->i", normals, lod_normals) < .25
    normals[fallback] = lod_normals[fallback]
    cavity = np.einsum("ij,ij->i", weights, source["cavity"][faces])
    return normals, cavity, int(fallback.sum())


def quotas(total, counts):
    raw = total * np.asarray(counts) / sum(counts)
    allocated = np.floor(raw).astype(int)
    order = np.argsort(-(raw - allocated), kind="stable")
    allocated[order[:total - int(allocated.sum())]] += 1
    return allocated


def main():
    root = Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-dir", type=Path, required=True)
    parser.add_argument("--points", type=Path, default=root / "public/brain.points.json")
    parser.add_argument("--output", type=Path, default=root / "public/brain.cortex.bin")
    parser.add_argument("--metadata", type=Path, default=root / "public/brain.cortex.json")
    parser.add_argument("--high-triangles", type=int, default=96000)
    parser.add_argument("--low-triangles", type=int, default=36000)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    if vtk.vtkVersion.GetVTKVersion() != "9.3.1":
        parser.error("Reproducible preparation requires VTK 9.3.1")
    if not 12000 <= args.low_triangles < args.high_triangles <= 120000:
        parser.error("Require 12000 <= low triangles < high triangles <= 120000")
    if len({args.points.resolve(), args.output.resolve(), args.metadata.resolve()}) != 3:
        parser.error("Inputs and outputs must be different files")
    vtk.vtkMultiThreader.SetGlobalMaximumNumberOfThreads(1)
    vtk.vtkMultiThreader.SetGlobalDefaultNumberOfThreads(1)
    vtk.vtkSMPTools.SetBackend("Sequential")
    point_bytes = args.points.read_bytes()
    if hashlib.sha256(point_bytes).hexdigest() != SOURCE_SHA256:
        raise ValueError("Preserved point cloud differs from the verified baseline")
    cloud = json.loads(point_bytes)
    samples = np.asarray(cloud["positions"]).reshape(-1, 3)
    sample_normals = np.asarray(cloud["normals"]).reshape(-1, 3)
    sample_normals /= np.linalg.norm(sample_normals, axis=1, keepdims=True)
    sample_groups = np.asarray(cloud["groups"])
    sources = []
    for group, entry in enumerate(cloud["source_files"]):
        path = args.source_dir / entry["file"]
        if hashlib.sha256(path.read_bytes()).hexdigest() != entry["sha256"]:
            raise ValueError("Original OBJ checksum mismatch: " + entry["file"])
        reader = vtk.vtkOBJReader()
        reader.SetFileName(str(path)); reader.Update()
        points, faces = geometry(reader.GetOutput())
        sources.append({"group": group, **entry, "points": points.copy(), "faces": faces.copy()})
    low = np.min([source["points"].min(axis=0) for source in sources], axis=0)
    high = np.max([source["points"].max(axis=0) for source in sources], axis=0)
    center, scale = (low + high) / 2, 2 / (high - low).max()
    matrix = np.eye(4)
    matrix[:3, :3] = ROTATION * scale
    matrix[:3, 3] = -scale * ROTATION @ center
    alignment_groups, all_distances, source_metadata = [], [], []
    for source in sources:
        source["points"] = (source["points"] - center) @ ROTATION.T * scale
        raw_points, raw_faces = source["points"], source["faces"]
        registered = polydata(raw_points, raw_faces)
        source["poly"] = smooth_normals(registered)
        source["points"], source["faces"] = geometry(source["poly"])
        source["normals"] = vtk_to_numpy(source["poly"].GetPointData().GetNormals()).astype(np.float64)
        source["normals"] /= np.linalg.norm(source["normals"], axis=1, keepdims=True)
        topology = topology_report(source["points"], source["faces"])
        require_closed(topology)
        source["locator"] = vtk.vtkStaticCellLocator()
        source["locator"].SetDataSet(source["poly"]); source["locator"].BuildLocator()
        selected = sample_groups == source["group"]
        # The retained normals came from the original faces, including any
        # local winding inconsistency that the smooth rendering mesh corrects.
        distances, _, cells = nearest(registered, samples[selected])
        all_distances.append(distances)
        corners = raw_points[raw_faces[cells]]
        face_normals = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])
        face_normals /= np.linalg.norm(face_normals, axis=1, keepdims=True)
        agreement = np.einsum("ij,ij->i", face_normals, sample_normals[selected])
        proof = {"group": source["group"], "file": source["file"], **statistics(distances),
                 "minimumNormalDot": float(agreement.min()), "reversedNormals": int(np.sum(agreement < 0))}
        if proof["max"] > 1.5e-6 or proof["reversedNormals"]:
            raise ValueError("Original surface does not register to preserved samples: " + json.dumps(proof))
        alignment_groups.append(proof)
        source_metadata.append({"group": source["group"], "file": source["file"], "sha256": source["sha256"], "topology": topology,
                                "correctedFaceWinding": int(np.sum(np.any(raw_faces != source["faces"], axis=1)))})
        source["cavity"] = source_cavity(source["points"], source["faces"], source["normals"])
        note("registered-source", **proof)
    alignment = {"method": "Fixed proper rotation plus global original-bounds centering and uniform scale; all retained samples checked against source triangles",
                 "matrixOrder": "row-major", "matrix": matrix.ravel().tolist(), "sourceCenter": center.tolist(),
                 "rotation": ROTATION.astype(int).tolist(), "scale": float(scale),
                 "pointToSurface": statistics(np.concatenate(all_distances)), "groups": alignment_groups}
    note("alignment-proven", **alignment["pointToSurface"])
    chunks, lods, byte_offset = [], {}, 0
    for name, target in [("high", args.high_triangles), ("low", args.low_triangles)]:
        vertex_chunks, index_chunks, groups, lod_distances = [], [], [], []
        vertex_count = index_count = 0
        targets = quotas(target, [len(source["faces"]) for source in sources])
        for source, requested in zip(sources, targets):
            decimator = vtk.vtkQuadricDecimation()
            decimator.SetInputData(source["poly"])
            decimator.SetTargetReduction(1 - int(requested) / len(source["faces"]))
            decimator.AttributeErrorMetricOff(); decimator.NormalsAttributeOff(); decimator.VolumePreservationOn()
            decimator.Update()
            points, faces = geometry(decimator.GetOutput())
            points, faces, fins = remove_single_face_fins(points, faces)
            lod = smooth_normals(polydata(points, faces))
            points, faces = geometry(lod)
            lod_normals = vtk_to_numpy(lod.GetPointData().GetNormals()).astype(np.float64)
            normals, cavity, normal_fallbacks = transfer_shading(source, points, lod_normals)
            packed = np.zeros(len(points), dtype=VERTEX_TYPE)
            if not np.isfinite(points).all() or np.max(np.abs(points)) > 2:
                raise ValueError("LOD coordinates exceed the packed position range")
            packed["position"] = np.rint(points / POSITION_SCALE).astype("<i2")
            packed["normal"] = np.rint(np.clip(normals, -1, 1) * 127).astype(np.int8)
            packed["cavity"] = np.rint(np.clip(cavity, -1, 1) * 127).astype(np.int8)
            decoded = packed["position"].astype(np.float64) * POSITION_SCALE
            topology = topology_report(decoded, faces)
            # QEM can leave a few local edge defects in the small, high-genus
            # cerebellum/stem components. Preserve the measured result for this
            # display mesh; do not silently weld folds or fill anatomical gaps.
            # All original surfaces must still pass require_closed above.
            if topology["degenerateFaces"] or topology["signedVolume"] <= 0:
                raise ValueError("Invalid display surface: " + json.dumps(topology))
            if vertex_count + len(points) > 65535:
                raise ValueError("LOD does not fit Uint16 vertex indices")
            selected = sample_groups == source["group"]
            distances, _, _ = nearest(polydata(decoded, faces), samples[selected])
            lod_distances.append(distances)
            group = {"id": source["group"], "source": source["file"], "vertexStart": vertex_count,
                     "vertexCount": len(points), "indexStart": index_count, "indexCount": int(faces.size),
                     "triangleCount": len(faces), "removedSingleFaceFins": fins, "normalFallbacks": normal_fallbacks,
                     "topology": topology, "pointToSurface": statistics(distances)}
            groups.append(group)
            vertex_chunks.append(packed.tobytes())
            index_chunks.append((faces + vertex_count).astype("<u2").tobytes())
            vertex_count += len(points); index_count += int(faces.size)
            note("lod-group", lod=name, **group)
        vertex_bytes, index_bytes = b"".join(vertex_chunks), b"".join(index_chunks)
        for group in groups:
            group["vertexOffset"] = byte_offset + group.pop("vertexStart") * 10
            group["indexOffset"] = byte_offset + len(vertex_bytes) + group.pop("indexStart") * 2
        lods[name] = {"vertexOffset": byte_offset, "vertexCount": vertex_count,
                      "indexOffset": byte_offset + len(vertex_bytes), "indexCount": index_count,
                      "triangleCount": index_count // 3, "targetTriangles": target,
                      "pointToSurface": statistics(np.concatenate(lod_distances)), "groups": groups}
        chunks.extend((vertex_bytes, index_bytes)); byte_offset += len(vertex_bytes) + len(index_bytes)
    binary = b"".join(chunks)
    attribution = dict(cloud["attribution"])
    attribution["changes"] = ("Original registered meshes rotated, centered and uniformly normalized to the preserved TokenCortex point-cloud frame. "
                              "Display surface LODs use volume-preserving quadric decimation with isolated zero-volume fins removed. "
                              "Smooth normals and signed cavity are transferred from the original surfaces; positions, normals and cavity are quantized.")
    metadata = {"version": 1, "sourceSha256": SOURCE_SHA256, "binary": args.output.name,
                "binarySha256": hashlib.sha256(binary).hexdigest(), "byteOrder": "little", "byteLength": len(binary),
                "vertexStride": 10, "positionScale": POSITION_SCALE, "normalScale": 1 / 127, "cavityScale": 1 / 127,
                "lods": lods, "alignment": alignment, "sources": source_metadata, "sourceArchives": SOURCE_ARCHIVES, "attribution": attribution,
                "limitations": "The original sources are closed. Simplified display LODs can retain local boundary/non-manifold edges in high-genus anatomy; exact counts are recorded per group. No hole filling or vertex welding is applied.",
                "generator": {"script": "scripts/prepare-real-brain.py", "vtk": vtk.vtkVersion.GetVTKVersion(), "numpy": np.__version__,
                              "method": "vtkQuadricDecimation; AttributeErrorMetricOff; VolumePreservationOn; exact isolated-fin cleanup",
                              "cavityWorldScale": CAVITY_LENGTH, "positionErrorBound": float(np.sqrt(3) * POSITION_SCALE / 2)}}
    text = (json.dumps(metadata, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    if args.check:
        if not args.output.is_file() or args.output.read_bytes() != binary or not args.metadata.is_file() or args.metadata.read_bytes() != text:
            raise SystemExit("Cortex asset differs from deterministic preparation")
    else:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.metadata.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_bytes(binary)
        args.metadata.write_bytes(text)
    if args.points.read_bytes() != point_bytes:
        raise RuntimeError("The preserved point cloud changed during preparation")
    note("complete", checked=args.check, bytes=len(binary), binarySha256=metadata["binarySha256"],
         lods={name: {key: value for key, value in data.items() if key != "groups"} for name, data in lods.items()})


if __name__ == "__main__":
    main()
