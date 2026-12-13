#!/usr/bin/env python3
"""ambient_occlusion.py — AO maps for Blockbench textures and models.

    python ambient_occlusion.py height --height h.png --out tex_ao.png [--depth 4 --radius 8 --wrap]
    python ambient_occlusion.py bake   model.bbmodel --out model_ao.png [--texture NAME --rays 48 --ground]
    python ambient_occlusion.py apply  --ao model_ao.png [--ao tex_ao.png] [--albedo a.png] [--mer m.png] [edits]

height  Texture-space AO from a height map: for every texel, the horizon is
        searched along several directions and the blocked share of a
        cosine-weighted sky is summed. Sees relief drawn in the texture only.
bake    Model-space AO ray cast from a .bbmodel in its rest pose: every texel of
        the chosen texture is placed on its cube or mesh face, and
        cosine-weighted rays are tested against all visible geometry. Sees how
        parts shade each other; knows nothing about relief in the texture.
apply   Multiplies several AO maps into one and applies it: darkens or tints the
        albedo, raises roughness in occluded areas, and packs glTF ORM or a
        LabPBR normal. Bedrock texture sets have no AO slot, so there the AO has
        to end up in the albedo and the MER.

AO maps are 8-bit grayscale, white = open, black = fully occluded.

Transforms mirror Blockbench (Euler ZYX about each node's origin, cube face UVs
as in Cube.preview_controller.updateUV, quad order as MeshFace.getSortedVertices).

Dependencies: numpy, Pillow, and surface_detail.py from this folder. A JSON
report is printed on stdout.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image

from surface_detail import (
    EPSILON,
    apply_levels,
    blend,
    fail,
    guard_outputs,
    island_blur,
    island_tap,
    load_gray,
    load_image,
    parse_colour,
    parse_floats,
    save_gray,
    save_image,
)

PAIR_BUDGET = 3_000_000
GOLDEN = 0.6180339887498949
# Corner order per cube face as three.js BoxGeometry builds it: top-left, top-right, bottom-left, bottom-right
# of the face's UV rectangle. Each entry picks lo (0) or hi (1) per axis.
CUBE_FACES = {
    "east": ((1, 1, 1), (1, 1, 0), (1, 0, 1), (1, 0, 0)),
    "west": ((0, 1, 0), (0, 1, 1), (0, 0, 0), (0, 0, 1)),
    "up": ((0, 1, 0), (1, 1, 0), (0, 1, 1), (1, 1, 1)),
    "down": ((0, 0, 1), (1, 0, 1), (0, 0, 0), (1, 0, 0)),
    "south": ((0, 1, 1), (1, 1, 1), (0, 0, 1), (1, 0, 1)),
    "north": ((1, 1, 0), (0, 1, 0), (1, 0, 0), (0, 0, 0)),
}
# Formats where a face's UV is measured against its texture's own UV size instead of the project resolution.
PER_TEXTURE_UV_FORMATS = {"free", "image", "optifine_entity", "optifine_part"}
FACE_NORMALS = {"east": (1, 0, 0), "west": (-1, 0, 0), "up": (0, 1, 0), "down": (0, -1, 0), "south": (0, 0, 1), "north": (0, 0, -1)}


# ---------------------------------------------------------------------------
# height: texture-space AO
# ---------------------------------------------------------------------------


def direction_steps(angle: float, radius: int) -> list[tuple[int, int]]:
    """Distinct integer texel offsets along one direction, nearest first."""
    offsets = [(round(np.cos(angle) * step), round(np.sin(angle) * step)) for step in range(1, radius + 1)]
    return list(dict.fromkeys(offset for offset in offsets if offset != (0, 0)))


def height_occlusion(height: np.ndarray, island: np.ndarray, radius: int, directions: int, depth: float, wrap: bool) -> np.ndarray:
    """Blocked share of a cosine-weighted sky: mean over directions of sin^2 of the horizon angle."""
    blocked = np.zeros_like(height)
    for index in range(directions):
        horizon = np.zeros_like(height)
        for dx, dy in direction_steps(2 * np.pi * index / directions, radius):
            rise = (island_tap(height, island, dx, dy, wrap) - height) * depth
            horizon = np.maximum(horizon, rise / np.hypot(dx, dy))
        blocked += horizon * horizon / (1 + horizon * horizon)
    return blocked / directions


def cmd_height(args: argparse.Namespace) -> dict:
    if args.radius < 1 or args.directions < 1:
        fail("--radius and --directions must be at least 1")
    guard_outputs([Path(args.out)], [args.height, args.albedo])
    height = load_gray(args.height)
    island = load_image(args.albedo)[0][..., 3] * 255 >= args.alpha_threshold if args.albedo else np.ones(height.shape, dtype=bool)
    if island.shape != height.shape:
        fail("--albedo must match the height map's size")
    blocked = height_occlusion(height, island, args.radius, args.directions, args.depth, args.wrap)
    ao = np.where(island, apply_levels(np.clip(1 - blocked * args.strength, 0, 1), *parse_floats(args.levels, 3, "--levels")), 1.0)
    return {
        "command": "height",
        "out": save_gray(Path(args.out), ao),
        "size": [height.shape[1], height.shape[0]],
        "radius": args.radius,
        "depth": args.depth,
        "aoMean": round(float(ao[island].mean()), 4) if island.any() else 1.0,
        "aoMin": round(float(ao[island].min()), 4) if island.any() else 1.0,
        "occludedPct": round(float((ao[island] < 0.9).mean()), 4) if island.any() else 0.0,
    }


# ---------------------------------------------------------------------------
# bake: .bbmodel geometry
# ---------------------------------------------------------------------------


def euler_zyx(degrees: list[float]) -> np.ndarray:
    """Blockbench node rotation: Rz · Ry · Rx, degrees."""
    x, y, z = np.radians(degrees)
    rx = np.array([[1, 0, 0], [0, np.cos(x), -np.sin(x)], [0, np.sin(x), np.cos(x)]])
    ry = np.array([[np.cos(y), 0, np.sin(y)], [0, 1, 0], [-np.sin(y), 0, np.cos(y)]])
    rz = np.array([[np.cos(z), -np.sin(z), 0], [np.sin(z), np.cos(z), 0], [0, 0, 1]])
    return rz @ ry @ rx


def about_pivot(node: dict) -> tuple[np.ndarray, np.ndarray]:
    """Affine (matrix, translation) rotating about the node's origin."""
    pivot = np.array(node.get("origin") or [0, 0, 0], dtype=np.float64)
    matrix = euler_zyx(node.get("rotation") or [0, 0, 0])
    return matrix, pivot - matrix @ pivot


def compose(outer: tuple[np.ndarray, np.ndarray], inner: tuple[np.ndarray, np.ndarray]) -> tuple[np.ndarray, np.ndarray]:
    return outer[0] @ inner[0], outer[0] @ inner[1] + outer[1]


def element_transforms(doc: dict) -> dict[str, tuple[np.ndarray, np.ndarray]]:
    """World transform per element UUID; groups come from groups[] (5.0) or inline outliner nodes (4.x)."""
    groups = {group["uuid"]: group for group in doc.get("groups", [])}
    elements = {element["uuid"]: element for element in doc.get("elements", [])}
    identity = (np.eye(3), np.zeros(3))
    transforms: dict[str, tuple[np.ndarray, np.ndarray]] = {}
    listed: set[str] = set()

    def walk(nodes: list, parent: tuple[np.ndarray, np.ndarray], visible: bool) -> None:
        for node in nodes:
            if isinstance(node, str):
                element = elements.get(node)
                listed.add(node)
                if element is not None and visible:
                    transforms[node] = compose(parent, about_pivot(element))
                continue
            group = {**node, **groups.get(node.get("uuid"), {})}
            walk(node.get("children", []), compose(parent, about_pivot(group)), visible and group.get("visibility") is not False)

    walk(doc.get("outliner", []), identity, True)
    # Blockbench places elements that the outliner does not list at the root.
    unlisted = {uuid: compose(identity, about_pivot(element)) for uuid, element in elements.items() if uuid not in listed}
    return {**transforms, **unlisted}


def texture_matches(reference: object, index: int, texture: dict) -> bool:
    if isinstance(reference, bool):
        return False
    return reference == index or (isinstance(reference, str) and reference in (texture.get("uuid"), str(index)))


def cube_bounds(cube: dict) -> np.ndarray:
    """Local [from, to] corners with inflate and stretch (adjustFromAndToForInflateAndStretch).

    The size keeps its sign, as in Blockbench: with from > to or a negative
    stretch the "from" corner is the larger one and the faces swap sides.
    """
    inflate = cube.get("inflate") or 0
    stretch = np.array(cube.get("stretch") or [1, 1, 1], dtype=np.float64)
    start, end = np.array(cube["from"], dtype=np.float64), np.array(cube["to"], dtype=np.float64)
    centre, half = (start + end) / 2, ((end - start) / 2 + inflate) * stretch
    return np.stack([centre - half, centre + half])


def cube_triangles(cube: dict, transform: tuple[np.ndarray, np.ndarray], texture_index: int, texture: dict, uv_scale: np.ndarray) -> list[dict]:
    """Twelve world-space triangles; faces on the chosen texture carry pixel UVs. The cube occludes as a box."""
    matrix, offset = transform
    bounds = cube_bounds(cube)
    triangles = []
    for name, corners in CUBE_FACES.items():
        points = np.array([[bounds[pick[axis], axis] for axis in range(3)] for pick in corners]) @ matrix.T + offset
        # A face named "east" sits at the "to" corner; when that corner is the smaller one it faces the other way.
        normal = matrix @ (np.array(FACE_NORMALS[name], dtype=np.float64) * np.where(bounds[1] >= bounds[0], 1.0, -1.0))
        face = cube.get("faces", {}).get(name) or {}
        receives = "uv" in face and face.get("texture") is not None and texture_matches(face.get("texture"), texture_index, texture)
        uvs = face_corner_uvs(face) * uv_scale if receives else None
        for a, b, c in ((0, 1, 2), (1, 3, 2)):
            triangles.append({"points": points[[a, b, c]], "normal": normal, "uv": uvs[[a, b, c]] if receives else None, "solid": True})
    return triangles


def face_corner_uvs(face: dict) -> np.ndarray:
    """UV per corner (top-left, top-right, bottom-left, bottom-right), with Blockbench's face rotation applied."""
    u1, v1, u2, v2 = face["uv"]
    corners = [[u1, v1], [u2, v1], [u1, v2], [u2, v2]]
    for _ in range(int(face.get("rotation") or 0) // 90 % 4):
        corners = [corners[2], corners[0], corners[3], corners[1]]
    return np.array(corners, dtype=np.float64)


def sorted_quad(keys: list[str], vertices: dict) -> list[str]:
    """Perimeter order of a quad's corners (MeshFace.getSortedVertices)."""

    def other_side(base1: np.ndarray, base2: np.ndarray, top: np.ndarray, check: np.ndarray) -> bool:
        line = base2 - base1
        closest = base1 + line * (np.dot(top - base1, line) / max(np.dot(line, line), EPSILON))
        return float(np.dot(closest - top, check - base2)) > 0

    a, b, c, d = (np.array(vertices[key], dtype=np.float64) for key in keys)
    if other_side(b, c, a, d):
        return [keys[2], keys[0], keys[1], keys[3]]
    if other_side(a, b, c, d):
        return [keys[0], keys[2], keys[1], keys[3]]
    return keys


def mesh_triangles(mesh: dict, transform: tuple[np.ndarray, np.ndarray], texture_index: int, texture: dict, uv_scale: np.ndarray) -> list[dict]:
    """World-space triangles of a mesh; quads are split along their sorted diagonal."""
    matrix, offset = transform
    origin = np.array(mesh.get("origin") or [0, 0, 0], dtype=np.float64)
    local = mesh.get("vertices", {})
    world = {key: matrix @ (origin + np.array(value, dtype=np.float64)) + offset for key, value in local.items()}
    triangles = []
    for face in mesh.get("faces", {}).values():
        keys = [key for key in face.get("vertices", []) if key in world]
        if len(keys) not in (3, 4):
            continue
        keys = sorted_quad(keys, local) if len(keys) == 4 else keys
        normal = np.cross(world[keys[1]] - world[keys[0]], world[keys[2]] - world[keys[0]])
        length = np.linalg.norm(normal)
        if length < EPSILON:
            continue
        uv = face.get("uv") or {}
        receives = face.get("texture") is not None and texture_matches(face.get("texture"), texture_index, texture) and all(key in uv for key in keys)
        for corner in ((0, 1, 2), (0, 2, 3))[: len(keys) - 2]:
            picked = [keys[i] for i in corner]
            triangles.append({
                "points": np.array([world[key] for key in picked]),
                "normal": normal / length,
                "uv": np.array([uv[key] for key in picked], dtype=np.float64) * uv_scale if receives else None,
            })
    return triangles


def pick_texture(doc: dict, wanted: str | None) -> int:
    """Index of the texture to bake for: the named one, or the one most faces use."""
    textures = doc.get("textures", [])
    if not textures:
        fail("the model has no textures; assign one before baking, the AO shares its UV layout")
    if wanted is not None:
        matches = [index for index, texture in enumerate(textures) if wanted in (texture.get("name"), texture.get("uuid"), str(index))]
        if not matches:
            fail(f'no texture named "{wanted}"; available: {", ".join(texture.get("name", "?") for texture in textures)}')
        return matches[0]
    references = [face.get("texture") for element in doc.get("elements", []) for face in element.get("faces", {}).values()]
    counts = [sum(texture_matches(reference, index, texture) for reference in references) for index, texture in enumerate(textures)]
    return int(np.argmax(counts))


def model_geometry(doc: dict, texture_index: int, uv_scale: np.ndarray, skip: set[str]) -> tuple[list[dict], list[dict]]:
    """Triangles of every visible cube and mesh, plus one oriented box per cube."""
    texture = doc["textures"][texture_index]
    transforms = element_transforms(doc)
    builders = {"cube": cube_triangles, "mesh": mesh_triangles}
    elements = [
        element
        for element in doc.get("elements", [])
        if element["uuid"] in transforms and element.get("visibility") is not False and element.get("name") not in skip
        and element.get("type", "cube") in builders
    ]
    triangles = [
        triangle
        for element in elements
        for triangle in builders[element.get("type", "cube")](element, transforms[element["uuid"]], texture_index, texture, uv_scale)
    ]
    boxes = [{"bounds": cube_bounds(element), "transform": transforms[element["uuid"]]} for element in elements if element.get("type", "cube") == "cube"]
    return triangles, boxes


def nearest_on_triangle(points: np.ndarray, uv: np.ndarray, edge1: np.ndarray, edge2: np.ndarray, det: float) -> np.ndarray:
    """Point of a UV triangle nearest each query point: the point itself when inside, else the nearest edge point."""
    dx, dy = points[..., 0] - uv[0, 0], points[..., 1] - uv[0, 1]
    b1 = (dx * edge2[1] - dy * edge2[0]) / det
    b2 = (dy * edge1[0] - dx * edge1[1]) / det
    inside = (b1 >= 0) & (b2 >= 0) & (b1 + b2 <= 1)
    candidates = []
    for a, b in ((uv[0], uv[1]), (uv[1], uv[2]), (uv[2], uv[0])):
        span = b - a
        along = np.clip(((points - a) @ span) / max(float(span @ span), EPSILON), 0, 1)
        candidates.append(a + along[..., None] * span)
    stacked = np.stack(candidates)
    nearest = np.argmin(np.linalg.norm(stacked - points, axis=-1), axis=0)
    on_edge = np.take_along_axis(stacked, nearest[None, ..., None], axis=0)[0]
    return np.where(inside[..., None], points, on_edge)


def rasterize(triangles: list[dict], width: int, height: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Per-texel world position, normal and owner triangle (-1 = empty).

    Conservative: a texel is claimed by any triangle that overlaps it, sampled at
    the point of the triangle nearest the texel centre, so faces thinner than a
    texel still bake. The triangle whose sample is nearest the centre wins.
    """
    position, normal = np.zeros((height, width, 3)), np.zeros((height, width, 3))
    owner, best = np.full((height, width), -1), np.full((height, width), np.inf)
    for index, triangle in enumerate(triangles):
        uv = triangle["uv"]
        if uv is None:
            continue
        edge1, edge2 = uv[1] - uv[0], uv[2] - uv[0]
        det = edge1[0] * edge2[1] - edge1[1] * edge2[0]
        x0, x1 = max(0, int(np.floor(uv[:, 0].min()))), min(width, int(np.ceil(uv[:, 0].max())))
        y0, y1 = max(0, int(np.floor(uv[:, 1].min()))), min(height, int(np.ceil(uv[:, 1].max())))
        if abs(det) < EPSILON or x1 <= x0 or y1 <= y0:
            continue
        centres = np.stack(np.meshgrid(np.arange(x0, x1) + 0.5, np.arange(y0, y1) + 0.5), axis=-1)
        sample = nearest_on_triangle(centres, uv, edge1, edge2, det)
        dx, dy = sample[..., 0] - uv[0, 0], sample[..., 1] - uv[0, 1]
        b1 = (dx * edge2[1] - dy * edge2[0]) / det
        b2 = (dy * edge1[0] - dx * edge1[1]) / det
        weights = np.clip(np.stack([1 - b1 - b2, b1, b2], axis=-1), 0, 1)
        offset = np.abs(sample - centres)
        miss = np.hypot(offset[..., 0], offset[..., 1])
        window = (slice(y0, y1), slice(x0, x1))
        take = (offset.max(axis=-1) <= 0.5 + 1e-9) & (miss < best[window])
        position[window][take] = (weights @ triangle["points"])[take]
        normal[window][take] = triangle["normal"]
        owner[window][take] = index
        best[window][take] = miss[take]
    return position, normal, owner


def hemisphere(rays: int) -> np.ndarray:
    """Cosine-weighted unit directions about +Z, on a golden-ratio spiral."""
    index = np.arange(rays)
    radius, angle = np.sqrt((index + 0.5) / rays), 2 * np.pi * ((index * GOLDEN) % 1)
    return np.stack([radius * np.cos(angle), radius * np.sin(angle), np.sqrt(1 - radius * radius)], axis=-1)


def ray_directions(normals: np.ndarray, local: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    """Hemisphere directions per sample (S, K, 3), each set spun by a random angle about its normal."""
    helper = np.where(np.abs(normals[:, :1]) < 0.9, np.array([1.0, 0, 0]), np.array([0, 1.0, 0]))
    tangent = np.cross(helper, normals)
    tangent /= np.linalg.norm(tangent, axis=1, keepdims=True)
    bitangent = np.cross(normals, tangent)
    spin = rng.random(len(normals)) * 2 * np.pi
    cos, sin = np.cos(spin)[:, None], np.sin(spin)[:, None]
    x, y = local[None, :, 0] * cos - local[None, :, 1] * sin, local[None, :, 0] * sin + local[None, :, 1] * cos
    return x[..., None] * tangent[:, None] + y[..., None] * bitangent[:, None] + local[None, :, 2, None] * normals[:, None]


def box_occluders(boxes: list[dict]) -> dict | None:
    """World-to-local rotation, local bounds and world AABB per cube."""
    if not boxes:
        return None
    inverse = np.array([box["transform"][0].T for box in boxes])
    shift = np.array([box["transform"][0].T @ box["transform"][1] for box in boxes])
    bounds = np.sort(np.array([box["bounds"] for box in boxes]), axis=1)
    picks = np.array([[(index >> axis) & 1 for axis in range(3)] for index in range(8)])
    corners = np.array([
        np.array([[box["bounds"][pick[axis], axis] for axis in range(3)] for pick in picks]) @ box["transform"][0].T + box["transform"][1]
        for box in boxes
    ])
    return {"inverse": inverse, "shift": shift, "lo": bounds[:, 0], "hi": bounds[:, 1], "low": corners.min(axis=1), "high": corners.max(axis=1)}


def triangle_occluders(triangles: list[dict]) -> dict | None:
    """Plane and barycentric coefficients per triangle, so ray tests are matrix products."""
    if not triangles:
        return None
    points = np.array([triangle["points"] for triangle in triangles])
    v0, e1, e2 = points[:, 0], points[:, 1] - points[:, 0], points[:, 2] - points[:, 0]
    normal = np.cross(e1, e2)
    keep = np.linalg.norm(normal, axis=1) > EPSILON
    v0, e1, e2, normal, points = v0[keep], e1[keep], e2[keep], normal[keep], points[keep]
    side_u, side_v = np.cross(e2, normal), np.cross(normal, e1)
    bu = side_u / np.sum(e1 * side_u, axis=1, keepdims=True)
    bv = side_v / np.sum(e2 * side_v, axis=1, keepdims=True)
    return {
        "normal": normal, "plane": np.sum(normal * v0, axis=1),
        "bu": bu, "cu": -np.sum(v0 * bu, axis=1), "bv": bv, "cv": -np.sum(v0 * bv, axis=1),
        "low": points.min(axis=1), "high": points.max(axis=1),
    }


def within_reach(group: dict | None, origins: np.ndarray, distance: float) -> np.ndarray:
    """Occluders whose bounds come within the ray length of this batch of origins."""
    if group is None:
        return np.zeros(0, dtype=bool)
    return np.all(group["high"] >= origins.min(axis=0) - distance, axis=1) & np.all(group["low"] <= origins.max(axis=0) + distance, axis=1)


def box_hits(origins: np.ndarray, flat: np.ndarray, rays: int, boxes: dict | None, distance: float) -> np.ndarray:
    """Nearest box entry per ray (slab test in each cube's own frame); 0 when the origin is inside a cube."""
    near = within_reach(boxes, origins, distance)
    if not near.any():
        return np.full(len(flat), np.inf)
    inverse = boxes["inverse"][near]
    local_origin = np.repeat(np.einsum("sk,bjk->sbj", origins, inverse) - boxes["shift"][near], rays, axis=0)
    local_direction = np.einsum("rk,bjk->rbj", flat, inverse)
    safe = np.where(np.abs(local_direction) > 1e-12, local_direction, 1e-12)
    t1, t2 = (boxes["lo"][near] - local_origin) / safe, (boxes["hi"][near] - local_origin) / safe
    enter, leave = np.minimum(t1, t2).max(axis=2), np.maximum(t1, t2).min(axis=2)
    return np.where(leave >= np.maximum(enter, 0), np.maximum(enter, 0), np.inf).min(axis=1)


def triangle_hits(origins: np.ndarray, flat: np.ndarray, rays: int, scene: dict | None, distance: float) -> np.ndarray:
    """Nearest triangle hit per ray."""
    near = within_reach(scene, origins, distance)
    if not near.any():
        return np.full(len(flat), np.inf)
    normal, bu, bv = scene["normal"][near].T, scene["bu"][near].T, scene["bv"][near].T
    denom = flat @ normal
    safe = np.where(np.abs(denom) > 1e-12, denom, 1.0)
    t = np.repeat(scene["plane"][near] - origins @ normal, rays, axis=0) / safe
    u = np.repeat(origins @ bu + scene["cu"][near], rays, axis=0) + t * (flat @ bu)
    v = np.repeat(origins @ bv + scene["cv"][near], rays, axis=0) + t * (flat @ bv)
    hit = (np.abs(denom) > 1e-12) & (t > 1e-7) & (u >= -1e-9) & (v >= -1e-9) & (u + v <= 1 + 1e-9)
    return np.where(hit, t, np.inf).min(axis=1)


def cast(origins: np.ndarray, directions: np.ndarray, scene: dict, distance: float, falloff: float) -> np.ndarray:
    """Open-sky share per sample (S,) for origins (S, 3) and directions (S, K, 3)."""
    samples, rays = directions.shape[:2]
    flat = directions.reshape(-1, 3)
    nearest = np.minimum(box_hits(origins, flat, rays, scene["boxes"], distance), triangle_hits(origins, flat, rays, scene["triangles"], distance))
    blocked = np.where(nearest < distance, (1 - np.minimum(nearest, distance) / distance) ** falloff, 0.0)
    return 1 - blocked.reshape(samples, rays).mean(axis=1)


def trace(position: np.ndarray, normal: np.ndarray, owner: np.ndarray, scene: dict, args: argparse.Namespace, distance: float, bias: float) -> np.ndarray:
    """AO per texel; samples are grouped by owning face so each chunk only meets nearby triangles."""
    ys, xs = np.nonzero(owner >= 0)
    order = np.argsort(owner[ys, xs], kind="stable")
    ys, xs = ys[order], xs[order]
    local, rng = hemisphere(args.rays), np.random.default_rng(args.seed)
    chunk = max(1, PAIR_BUDGET // (scene["cost"] * args.rays))
    ao = np.ones(owner.shape)
    for start in range(0, len(ys), chunk):
        rows, cols = ys[start : start + chunk], xs[start : start + chunk]
        normals = normal[rows, cols]
        origins = position[rows, cols] + normals * bias
        ao[rows, cols] = cast(origins, ray_directions(normals, local, rng), scene, distance, args.falloff)
    return ao


def dilate(field: np.ndarray, valid: np.ndarray, iterations: int) -> np.ndarray:
    """Grow valid values outward into empty texels (UV padding), one texel per iteration."""
    field, valid = field.copy(), valid.copy()
    for _ in range(iterations):
        if valid.all():
            break
        padded_field, padded_valid = np.pad(np.where(valid, field, 0.0), 1), np.pad(valid, 1).astype(np.float64)
        windows = [(slice(1 + dy, padded_field.shape[0] - 1 + dy), slice(1 + dx, padded_field.shape[1] - 1 + dx)) for dy in (-1, 0, 1) for dx in (-1, 0, 1)]
        total, count = sum(padded_field[w] for w in windows), sum(padded_valid[w] for w in windows)
        grow = ~valid & (count > 0)
        field[grow] = total[grow] / count[grow]
        valid = valid | grow
    return np.where(valid, field, 1.0)


def ground_triangles(points: np.ndarray, margin: float) -> list[dict]:
    """Two large triangles at the model's lowest point, facing up."""
    low, high = points.min(axis=0), points.max(axis=0)
    y, x0, x1, z0, z1 = low[1], low[0] - margin, high[0] + margin, low[2] - margin, high[2] + margin
    corners = np.array([[x0, y, z0], [x1, y, z0], [x0, y, z1], [x1, y, z1]])
    return [{"points": corners[list(pick)], "normal": np.array([0.0, 1, 0]), "uv": None} for pick in ((0, 2, 1), (1, 2, 3))]


def uv_size_of(doc: dict, texture: dict) -> np.ndarray:
    """UV units the texture spans: its own UV size in per-texture formats, else the project resolution."""
    resolution = doc.get("resolution", {})
    per_texture = (doc.get("meta") or {}).get("model_format") in PER_TEXTURE_UV_FORMATS
    width = (per_texture and texture.get("uv_width")) or resolution.get("width") or texture.get("width") or 16
    height = (per_texture and texture.get("uv_height")) or resolution.get("height") or texture.get("height") or 16
    return np.array([width, height], dtype=np.float64)


def frame_count(texture: dict, uv_size: np.ndarray) -> int:
    """Flipbook frames stacked vertically in the image (Texture.frameCount); 1 for a still."""
    width, height = texture.get("width"), texture.get("height")
    if not width or not height:
        return 1
    return max(1, int(np.ceil((uv_size[0] / uv_size[1]) / (width / height) - 0.05)))


def bake_size(args: argparse.Namespace, texture: dict, resolution: dict, frames: int) -> tuple[int, int]:
    if args.size:
        try:
            width, height = (int(part) for part in args.size.lower().split("x"))
        except ValueError:
            fail("--size expects WxH")
        if width < 1 or height < 1:
            fail("--size expects positive WxH")
        return width, height
    return int(texture.get("width") or resolution.get("width") or 16), int((texture.get("height") or resolution.get("height") or 16) // frames)


def cmd_bake(args: argparse.Namespace) -> dict:
    started = time.time()
    if args.rays < 1 or args.step < 0 or args.padding < 0:
        fail("--rays must be at least 1; --step and --padding cannot be negative")
    guard_outputs([Path(args.out)], [args.model])
    doc = json.loads(Path(args.model).read_text(encoding="utf-8"))
    texture_index = pick_texture(doc, args.texture)
    texture, resolution = doc["textures"][texture_index], doc.get("resolution", {})
    uv_size = uv_size_of(doc, texture)
    frames = frame_count(texture, uv_size)
    width, height = bake_size(args, texture, resolution, frames)
    step = args.step or max(1, int(np.ceil(max(width, height) / 512)))
    grid = (max(1, width // step), max(1, height // step))
    triangles, boxes = model_geometry(doc, texture_index, np.array(grid) / uv_size, set(args.exclude))
    if not any(triangle["uv"] is not None for triangle in triangles):
        fail(f'no visible face uses texture "{texture.get("name")}"')
    points = np.concatenate([triangle["points"] for triangle in triangles])
    diagonal = float(np.linalg.norm(points.max(axis=0) - points.min(axis=0)))
    distance = args.distance or diagonal * 0.25
    loose = [triangle for triangle in triangles if not triangle.get("solid")] + (ground_triangles(points, distance) if args.ground else [])
    scene = {"boxes": box_occluders(boxes), "triangles": triangle_occluders(loose), "cost": max(1, len(loose) + 3 * len(boxes))}
    position, normal, owner = rasterize(triangles, *grid)
    covered = owner >= 0
    ao = trace(position, normal, owner, scene, args, distance, diagonal * 1e-4)
    # Texels inside another cube are never seen; keep them out of the blur so it does not smear them onto visible ones.
    buried = covered & (ao <= 1e-6)
    seen = covered & ~buried
    ao = np.where(buried, 0.0, np.clip(1 - (1 - island_blur(ao, seen, args.blur, False)) * args.strength, 0, 1))
    padded = dilate(ao, covered, int(np.ceil(args.padding / step)) + 1)
    full = np.asarray(Image.fromarray(padded.astype(np.float32)).resize((width, height), Image.BILINEAR), dtype=np.float64) if step > 1 else padded
    return {
        "command": "bake",
        "out": save_gray(Path(args.out), full),
        "texture": texture.get("name"),
        "size": [width, height],
        "frames": frames,
        "step": step,
        "rays": args.rays,
        "distance": round(distance, 3),
        "ground": bool(args.ground),
        "cubes": len(boxes),
        "meshTriangles": len(loose) - (2 if args.ground else 0),
        "bakedTexels": int(covered.sum()),
        "aoMean": round(float(ao[covered].mean()), 4),
        "visibleMean": round(float(ao[seen].mean()), 4) if seen.any() else 0.0,
        "occludedPct": round(float((ao[seen] < 0.9).mean()), 4) if seen.any() else 0.0,
        "buriedPct": round(float(buried.sum()) / max(int(covered.sum()), 1), 4),
        "seconds": round(time.time() - started, 1),
    }


# ---------------------------------------------------------------------------
# apply: combine and use
# ---------------------------------------------------------------------------


def load_ao(path: str, shape: tuple[int, int]) -> np.ndarray:
    """AO map at the target size; other sizes are resampled bilinearly."""
    field = load_gray(path)
    if field.shape == shape:
        return field
    return np.asarray(Image.fromarray(field.astype(np.float32)).resize((shape[1], shape[0]), Image.BILINEAR), dtype=np.float64)


def apply_targets(args: argparse.Namespace, has: dict[str, bool]) -> dict[str, Path]:
    first = Path(args.albedo or args.mer or args.normal or args.ao[0])
    base = first.stem if args.albedo else first.stem.removesuffix("_mer").removesuffix("_normal").removesuffix("_ao")
    folder, name = Path(args.out) if args.out else first.parent, args.name or f"{base}_occluded"
    paths = {
        "ao": folder / f"{name}_ao.png", "mask": folder / f"{name}_occlusion_mask.png", "albedo": folder / f"{name}.png",
        "mer": folder / f"{name}_mer.png", "orm": folder / f"{name}_orm.png", "labpbr": folder / f"{name}_n.png",
    }
    return {key: path for key, path in paths.items() if has[key]}


def cmd_apply(args: argparse.Namespace) -> dict:
    albedo, albedo_mode = load_image(args.albedo) if args.albedo else (None, "RGBA")
    mer, mer_mode = load_image(args.mer) if args.mer else (None, "RGB")
    normal = load_image(args.normal)[0] if args.normal else None
    shapes = {entry.shape[:2] for entry in (albedo, mer, normal) if entry is not None}
    if len(shapes) > 1:
        fail("--albedo, --mer and --normal must share one size")
    shape = shapes.pop() if shapes else load_gray(args.ao[0]).shape
    if args.orm and mer is None:
        fail("--orm needs --mer for roughness and metalness")
    island = albedo[..., 3] * 255 >= args.alpha_threshold if albedo is not None else np.ones(shape, dtype=bool)
    if not island.any():
        fail("--albedo has no texels at or above --alpha-threshold; nothing to shade")
    combined = np.prod([load_ao(path, shape) for path in args.ao], axis=0)
    ao = np.where(island, np.maximum(combined, args.floor), 1.0)
    shade = 1 - ao
    has = {
        "ao": True, "mask": True, "albedo": albedo is not None and args.albedo_strength > 0, "mer": mer is not None and args.roughness_amount != 0,
        "orm": bool(args.orm), "labpbr": normal is not None,
    }
    targets = apply_targets(args, has)
    guard_outputs(list(targets.values()), [args.albedo, args.mer, args.normal, args.height, *args.ao])
    worn_mer = mer.copy() if mer is not None else None
    if has["mer"]:
        worn_mer[..., 2] = np.clip(mer[..., 2] + shade * args.roughness_amount, 0, 1)
    outputs = {"ao": save_gray(targets["ao"], ao), "mask": save_gray(targets["mask"], np.clip(shade * args.mask_gain, 0, 1))}
    if has["albedo"]:
        tinted = albedo.copy()
        tinted[..., :3] = blend(albedo[..., :3], albedo[..., :3] * parse_colour(args.tint, "--tint"), (shade * args.albedo_strength)[..., None])
        outputs["albedo"] = save_image(targets["albedo"], tinted, albedo_mode)
    if has["mer"]:
        outputs["mer"] = save_image(targets["mer"], worn_mer, mer_mode)
    if has["orm"]:
        orm = np.stack([ao, worn_mer[..., 2], worn_mer[..., 0], np.ones(shape)], axis=-1)
        outputs["orm"] = save_image(targets["orm"], orm, "RGB")
    if has["labpbr"]:
        depth = load_ao(args.height, shape) if args.height else np.ones(shape)
        outputs["labpbr"] = save_image(targets["labpbr"], np.stack([normal[..., 0], normal[..., 1], ao, depth], axis=-1), "RGBA" if args.height else "RGB")
    return {
        "command": "apply",
        "outputs": outputs,
        "maps": len(args.ao),
        "aoMean": round(float(ao[island].mean()), 4),
        "aoMin": round(float(ao[island].min()), 4),
        "occludedPct": round(float((ao[island] < 0.9).mean()), 4),
    }


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)

    height = commands.add_parser("height", help="texture-space AO from a height map")
    height.add_argument("--height", required=True, help="grayscale height PNG (light = high)")
    height.add_argument("--out", required=True)
    height.add_argument("--albedo", help="albedo whose alpha defines the UV islands")
    height.add_argument("--alpha-threshold", type=int, default=8)
    height.add_argument("--radius", type=int, default=8, help="search distance in texels")
    height.add_argument("--directions", type=int, default=8)
    height.add_argument("--depth", type=float, default=4.0, help="texels of relief that height 1.0 stands for (8 x the normal --strength)")
    height.add_argument("--strength", type=float, default=1.0)
    height.add_argument("--levels", default="0,1,1", help="BLACK,WHITE,GAMMA on the result")
    height.add_argument("--wrap", action="store_true", help="tiling texture: sample across the border")

    bake = commands.add_parser("bake", help="model-space AO ray cast from a .bbmodel")
    bake.add_argument("model", help=".bbmodel file (rest pose)")
    bake.add_argument("--out", required=True)
    bake.add_argument("--texture", help="texture name, UUID or index whose UV layout is baked (default: the most used)")
    bake.add_argument("--size", help="WxH of the AO map (default: the texture's pixel size)")
    bake.add_argument("--step", type=int, default=0, help="bake every Nth texel and upsample; 0 = auto (512 px bake), 1 = every texel")
    bake.add_argument("--rays", type=int, default=48, help="rays per texel")
    bake.add_argument("--distance", type=float, default=0.0, help="max occluder distance in model units; 0 = a quarter of the model's diagonal")
    bake.add_argument("--falloff", type=float, default=1.0, help="0 = every hit counts fully, 1 = nearer hits count more")
    bake.add_argument("--strength", type=float, default=1.0)
    bake.add_argument("--ground", action="store_true", help="add a floor at the model's lowest point")
    bake.add_argument("--exclude", action="append", default=[], help="element name to leave out of the scene; repeatable")
    bake.add_argument("--blur", type=float, default=1.0, help="island-aware gaussian sigma in baked texels (hides ray noise)")
    bake.add_argument("--padding", type=int, default=4, help="texels the result is dilated past each UV island")
    bake.add_argument("--seed", type=int, default=0)

    apply = commands.add_parser("apply", help="combine AO maps and put them in albedo, MER, ORM or a LabPBR normal")
    apply.add_argument("--ao", action="append", required=True, help="AO PNG; repeat to multiply several (model x texture)")
    apply.add_argument("--albedo", help="albedo PNG to shade; its alpha defines the UV islands")
    apply.add_argument("--mer", help="packed MER PNG (R metalness, G emissive, B roughness)")
    apply.add_argument("--normal", help="DirectX normal PNG: writes <name>_n.png with AO in blue (LabPBR)")
    apply.add_argument("--height", help="with --normal: height PNG stored in the LabPBR alpha")
    apply.add_argument("--alpha-threshold", type=int, default=8)
    apply.add_argument("--floor", type=float, default=0.0, help="lowest AO allowed after multiplying")
    apply.add_argument("--albedo-strength", type=float, default=0.0, help="0..1 share of the AO multiplied into the albedo")
    apply.add_argument("--tint", default="#000000", help="colour occluded albedo is multiplied toward")
    apply.add_argument("--roughness-amount", type=float, default=0.0, help="roughness added where fully occluded")
    apply.add_argument("--orm", action="store_true", help="write <name>_orm.png (R AO, G roughness, B metalness) for glTF")
    apply.add_argument("--mask-gain", type=float, default=2.0, help="gain on the inverted AO written as <name>_occlusion_mask.png")
    apply.add_argument("--out", help="output directory (default: next to the first input)")
    apply.add_argument("--name", help="output stem (default: <albedo stem>_occluded)")
    return parser.parse_args()


COMMANDS = {"height": cmd_height, "bake": cmd_bake, "apply": cmd_apply}


def main() -> None:
    args = parse_args()
    try:
        report = COMMANDS[args.command](args)
    except FileNotFoundError as error:
        fail(f"file not found: {error.filename}")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
