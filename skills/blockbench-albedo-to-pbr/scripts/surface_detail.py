#!/usr/bin/env python3
"""surface_detail.py — tileable noise, curvature masks and edge wear for PBR maps.

    python surface_detail.py noise     --size 64x64 --out grain.png [--type fbm --cells 4 ...]
    python surface_detail.py detail    --noise grain.png [--albedo a.png] [--mer m.png] [--height h.png] [amounts]
    python surface_detail.py curvature --normal n.png | --height h.png [--face-rects layout.json] --out c.png
    python surface_detail.py wear      --curvature c.png [--albedo a.png] [--mer m.png] [--height h.png] [edits]

noise      Periodic (seamless) grayscale noise: Perlin fBm, turbulence, ridged,
           Worley F1, Worley cells (F2 - F1) or white. The lattice wraps, so the
           output tiles at any integer ``--cells`` count.
detail     Add a zero-mean copy of a noise map to roughness (MER blue), height and
           albedo value. Mean levels are preserved; only variation is added.
curvature  Signed curvature PNG (128 = flat, light = convex, dark = concave) from a
           tangent-space normal (divergence of XY), a height map (negative
           Laplacian) and/or UV face rectangles (cube edges are rectangle borders).
wear       Edge-wear mask from the convex half and cavity mask from the concave
           half, each broken up by noise, then optional edits to albedo, MER and
           height. Only the edits whose flags are passed are applied.

``detail`` and ``wear`` write ``<name>.png`` (albedo), ``<name>_mer.png`` and
``<name>_height.png`` for every map passed in (unedited ones are copied through,
so passes chain), the naming ``albedo_to_normal.py`` reads, and never overwrite
an input. Texels whose albedo alpha is below ``--alpha-threshold`` are
off-island: they are left unchanged and never feed a neighbour.

Dependencies: numpy, Pillow. A JSON report is printed on stdout.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

EPSILON = 1e-9
MIN_CURVATURE_SCALE = 1e-3
FLAT_LEVEL = 128
SIGNED_SPAN = 127
SIXTEEN_BIT_MODES = ("I;16", "I;16B", "I;16L", "I")
FRACTAL_SHAPERS = {
    "fbm": lambda octave: octave,
    "turbulence": np.abs,
    "ridged": lambda octave: 1 - np.abs(octave),
}


def fail(message: str) -> None:
    sys.exit(f"error: {message}")


# ---------------------------------------------------------------------------
# Image I/O (float arrays in 0..1)
# ---------------------------------------------------------------------------


def load_gray(path: str) -> np.ndarray:
    """Grayscale field (H, W) from the red channel; 16-bit PNGs keep their range."""
    image = Image.open(path)
    if image.mode in SIXTEEN_BIT_MODES:
        return np.clip(np.asarray(image, dtype=np.float64) / 65535, 0, 1)
    if image.mode == "F":
        return np.clip(np.asarray(image, dtype=np.float64), 0, 1)
    return np.asarray(image.convert("RGBA"), dtype=np.float64)[..., 0] / 255


def load_image(path: str) -> tuple[np.ndarray, str]:
    """RGBA array (H, W, 4) plus the mode to write it back with (RGB or RGBA)."""
    image = Image.open(path)
    if image.mode in SIXTEEN_BIT_MODES or image.mode == "F":
        gray = load_gray(path)
        return np.stack([gray, gray, gray, np.ones_like(gray)], axis=-1), "RGB"
    mode = "RGBA" if "A" in image.getbands() or "transparency" in image.info else "RGB"
    return np.asarray(image.convert("RGBA"), dtype=np.float64) / 255, mode


def guard_outputs(outputs: list[Path], inputs: list[str | None]) -> None:
    """Refuse to write over any file the command reads; call before the first write."""
    sources = {Path(path).resolve() for path in inputs if path}
    clashes = [str(path) for path in outputs if path.resolve() in sources]
    if clashes:
        fail(f"output would overwrite an input ({', '.join(clashes)}); pass another --out or --name")


def to_bytes(field: np.ndarray) -> np.ndarray:
    return np.rint(np.clip(field, 0, 1) * 255).astype(np.uint8)


def save_gray(path: Path, field: np.ndarray) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(to_bytes(field)).save(path)
    return str(path)


def save_image(path: Path, rgba: np.ndarray, mode: str) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(to_bytes(rgba)).convert(mode).save(path)
    return str(path)


# ---------------------------------------------------------------------------
# Field helpers
# ---------------------------------------------------------------------------


def parse_floats(text: str, count: int | None, flag: str) -> list[float]:
    try:
        values = [float(part) for part in text.split(",")]
    except ValueError:
        fail(f"{flag} expects comma-separated numbers")
    if not all(np.isfinite(values)):
        fail(f"{flag} expects finite numbers")
    if count is not None and len(values) != count:
        fail(f"{flag} expects {count} values")
    return values


def parse_colour(text: str, flag: str) -> np.ndarray:
    digits = text.strip().lstrip("#")
    if len(digits) != 6:
        fail(f"{flag} expects #RRGGBB")
    try:
        return np.array([int(digits[i : i + 2], 16) for i in (0, 2, 4)], dtype=np.float64) / 255
    except ValueError:
        fail(f"{flag} expects #RRGGBB")


def smoothstep(edge0: float, edge1: float, field: np.ndarray) -> np.ndarray:
    t = np.clip((field - edge0) / max(edge1 - edge0, EPSILON), 0, 1)
    return t * t * (3 - 2 * t)


def apply_levels(field: np.ndarray, black: float, white: float, gamma: float) -> np.ndarray:
    span = max(white - black, 0.001)
    return (np.clip(field - black, 0, span) / span) ** (1 / max(gamma, 0.001))


def normalise(field: np.ndarray) -> np.ndarray:
    low, high = float(field.min()), float(field.max())
    return (field - low) / max(high - low, EPSILON)


def shift(field: np.ndarray, dx: int, dy: int, wrap: bool) -> np.ndarray:
    """Neighbour lookup: value at (x + dx, y + dy), wrapped or edge-clamped."""
    if wrap:
        return np.roll(field, shift=(-dy, -dx), axis=(0, 1))
    pad = max(abs(dx), abs(dy), 1)
    padded = np.pad(field, pad, mode="edge")
    height, width = field.shape
    return padded[pad + dy : pad + dy + height, pad + dx : pad + dx + width]


def island_tap(field: np.ndarray, island: np.ndarray, dx: int, dy: int, wrap: bool) -> np.ndarray:
    """Neighbour value, or the centre value when the neighbour is off-island."""
    return np.where(shift(island, dx, dy, wrap), shift(field, dx, dy, wrap), field)


def gaussian_blur(field: np.ndarray, sigma: float, wrap: bool) -> np.ndarray:
    if sigma <= 0:
        return field
    radius = max(1, int(np.ceil(sigma * 3)))
    taps = np.arange(-radius, radius + 1)
    weights = np.exp(-(taps**2) / (2 * sigma * sigma))
    weights = weights / weights.sum()
    rows = sum(weight * shift(field, int(tap), 0, wrap) for tap, weight in zip(taps, weights))
    return sum(weight * shift(rows, 0, int(tap), wrap) for tap, weight in zip(taps, weights))


def island_blur(field: np.ndarray, island: np.ndarray, sigma: float, wrap: bool) -> np.ndarray:
    """Gaussian blur that ignores off-island texels instead of bleeding them in."""
    if sigma <= 0:
        return field
    coverage = gaussian_blur(island.astype(np.float64), sigma, wrap)
    blurred = gaussian_blur(np.where(island, field, 0.0), sigma, wrap) / np.maximum(coverage, EPSILON)
    return np.where(island, blurred, field)


def fit(field: np.ndarray, shape: tuple[int, int], label: str) -> np.ndarray:
    """Match a mask or noise map to the target size; integer multiples are tiled."""
    if field.shape == shape:
        return field
    reps_y, rem_y = divmod(shape[0], field.shape[0])
    reps_x, rem_x = divmod(shape[1], field.shape[1])
    if rem_y or rem_x or reps_y < 1 or reps_x < 1:
        fail(f"{label} is {field.shape[1]}x{field.shape[0]}; expected {shape[1]}x{shape[0]} or a size that tiles into it")
    return np.tile(field, (reps_y, reps_x))


# ---------------------------------------------------------------------------
# Noise (periodic lattices, so every result tiles)
# ---------------------------------------------------------------------------


def lattice_cells(spec: str, width: int, height: int) -> tuple[int, int]:
    """'N' or 'NX,NY' feature cells across the image; one value keeps cells square."""
    parts = [int(round(value)) for value in parse_floats(spec, None, "--cells")]
    if len(parts) > 2 or min(parts) < 1:
        fail("--cells expects N or NX,NY with values >= 1")
    cells_y = parts[1] if len(parts) == 2 else max(1, round(parts[0] * height / width))
    return parts[0], cells_y


def usable_cells(cells: tuple[int, int], width: int, height: int) -> tuple[int, int]:
    """Cap the lattice at two texels per cell; finer lattices alias (Perlin collapses to zero)."""
    return max(1, min(cells[0], width // 2)), max(1, min(cells[1], height // 2))


def lattice_coordinates(width: int, height: int, cells_x: int, cells_y: int) -> tuple[np.ndarray, np.ndarray]:
    """Texel centres in lattice units."""
    return (np.arange(width) + 0.5) / width * cells_x, (np.arange(height) + 0.5) / height * cells_y


def gradient_noise(width: int, height: int, cells_x: int, cells_y: int, rng: np.random.Generator) -> np.ndarray:
    """One octave of periodic Perlin noise in about -1..1."""
    angles = rng.random((cells_y, cells_x)) * 2 * np.pi
    grad_x, grad_y = np.cos(angles), np.sin(angles)
    x, y = lattice_coordinates(width, height, cells_x, cells_y)
    x0, y0 = np.floor(x).astype(int), np.floor(y).astype(int)
    frac_x, frac_y = (x - x0)[None, :], (y - y0)[:, None]

    def corner(offset_x: int, offset_y: int) -> np.ndarray:
        index = np.ix_((y0 + offset_y) % cells_y, (x0 + offset_x) % cells_x)
        return grad_x[index] * (frac_x - offset_x) + grad_y[index] * (frac_y - offset_y)

    fade_x = frac_x**3 * (frac_x * (frac_x * 6 - 15) + 10)
    fade_y = frac_y**3 * (frac_y * (frac_y * 6 - 15) + 10)
    top = corner(0, 0) + (corner(1, 0) - corner(0, 0)) * fade_x
    bottom = corner(0, 1) + (corner(1, 1) - corner(0, 1)) * fade_x
    return (top + (bottom - top) * fade_y) * np.sqrt(2)


def fractal_noise(
    width: int,
    height: int,
    cells: tuple[int, int],
    octaves: int,
    persistence: float,
    lacunarity: float,
    kind: str,
    rng: np.random.Generator,
) -> tuple[np.ndarray, int]:
    """Summed octaves; octaves finer than two texels per cell are dropped (they alias)."""
    lattices = [(max(1, round(cells[0] * lacunarity**o)), max(1, round(cells[1] * lacunarity**o))) for o in range(max(1, octaves))]
    usable = [lattice for lattice in lattices if lattice[0] <= width / 2 and lattice[1] <= height / 2] or lattices[:1]
    layers = [
        FRACTAL_SHAPERS[kind](gradient_noise(width, height, cells_x, cells_y, rng)) * persistence**index
        for index, (cells_x, cells_y) in enumerate(usable)
    ]
    return sum(layers), len(usable)


def worley_noise(width: int, height: int, cells_x: int, cells_y: int, rng: np.random.Generator) -> tuple[np.ndarray, np.ndarray]:
    """Nearest (F1) and second-nearest (F2) feature-point distances on a wrapped jittered grid."""
    points = rng.random((cells_y, cells_x, 2))
    x, y = lattice_coordinates(width, height, cells_x, cells_y)
    cell_x, cell_y = np.floor(x).astype(int), np.floor(y).astype(int)

    def distance(offset_x: int, offset_y: int) -> np.ndarray:
        jitter = points[np.ix_((cell_y + offset_y) % cells_y, (cell_x + offset_x) % cells_x)]
        point_x = jitter[..., 0] + (cell_x + offset_x)[None, :]
        point_y = jitter[..., 1] + (cell_y + offset_y)[:, None]
        return np.hypot(x[None, :] - point_x, y[:, None] - point_y)

    ordered = np.sort(np.stack([distance(ox, oy) for oy in (-1, 0, 1) for ox in (-1, 0, 1)]), axis=0)
    return ordered[0], ordered[1]


def build_noise(kind: str, width: int, height: int, cells: tuple[int, int], args: argparse.Namespace, seed: int) -> tuple[np.ndarray, int]:
    """Noise of the requested type in 0..1 plus the octave count actually used."""
    rng = np.random.default_rng(seed)
    if kind == "white":
        return rng.random((height, width)), 1
    if kind in ("worley", "cells"):
        f1, f2 = worley_noise(width, height, cells[0], cells[1], rng)
        return normalise(f1 if kind == "worley" else f2 - f1), 1
    field, used = fractal_noise(width, height, cells, args.octaves, args.persistence, args.lacunarity, kind, rng)
    return normalise(field), used


def resolve_size(args: argparse.Namespace) -> tuple[int, int]:
    if args.like:
        return Image.open(args.like).size
    if not args.size:
        fail("pass --size WxH or --like IMAGE")
    try:
        width, height = (int(part) for part in args.size.lower().split("x"))
    except ValueError:
        fail("--size expects WxH")
    if width < 1 or height < 1:
        fail("--size expects positive WxH")
    return width, height


def cmd_noise(args: argparse.Namespace) -> dict:
    width, height = resolve_size(args)
    guard_outputs([Path(args.out)], [args.like])
    cells = lattice_cells(args.cells, width, height) if args.type == "white" else usable_cells(lattice_cells(args.cells, width, height), width, height)
    field, used = build_noise(args.type, width, height, cells, args, args.seed)
    field = 1 - field if args.invert else field
    field = apply_levels(field, *parse_floats(args.levels, 3, "--levels"))
    return {
        "command": "noise",
        "out": save_gray(Path(args.out), field),
        "size": [width, height],
        "type": args.type,
        "cells": list(cells),
        "octavesUsed": used,
        "seed": args.seed,
        "mean": round(float(field.mean()), 4),
        "std": round(float(field.std()), 4),
    }


# ---------------------------------------------------------------------------
# Map sets shared by detail and wear
# ---------------------------------------------------------------------------


def load_maps(args: argparse.Namespace) -> dict:
    """Load the maps to edit, check they share a size and derive the island mask."""
    albedo, albedo_mode = load_image(args.albedo) if args.albedo else (None, "RGBA")
    mer, mer_mode = load_image(args.mer) if args.mer else (None, "RGB")
    height = load_gray(args.height) if args.height else None
    shapes = {entry.shape[:2] for entry in (albedo, mer, height) if entry is not None}
    if not shapes:
        fail("pass at least one of --albedo, --mer, --height")
    if len(shapes) > 1:
        fail("--albedo, --mer and --height must share one size")
    shape = shapes.pop()
    island = albedo[..., 3] * 255 >= args.alpha_threshold if albedo is not None else np.ones(shape, dtype=bool)
    if not island.any():
        fail("--albedo has no texels at or above --alpha-threshold; nothing to edit")
    mask = fit(load_gray(args.mask), shape, "--mask") if args.mask else np.ones(shape)
    return {
        "albedo": albedo,
        "albedo_mode": albedo_mode,
        "mer": mer,
        "mer_mode": mer_mode,
        "height": height,
        "shape": shape,
        "island": island,
        "mask": np.where(island, mask, 0.0),
    }


def output_stem(args: argparse.Namespace, suffix: str) -> tuple[Path, str]:
    """Output folder and stem; defaults to '<albedo stem>_<suffix>' beside the first input."""
    first = Path(args.albedo or args.mer or args.height)
    base = first.stem if args.albedo else first.stem.removesuffix("_mer").removesuffix("_height")
    return Path(args.out) if args.out else first.parent, args.name or f"{base}_{suffix}"


def supplied_maps(maps: dict) -> dict:
    """Every map that was passed in; unedited ones are written through so chained passes find all three."""
    return {key: maps[key] for key in ("albedo", "mer", "height") if maps[key] is not None}


def map_targets(args: argparse.Namespace, edited: dict, suffix: str) -> dict[str, Path]:
    """Output path per edited map, under albedo_to_normal's naming."""
    folder, name = output_stem(args, suffix)
    paths = {"albedo": folder / f"{name}.png", "mer": folder / f"{name}_mer.png", "height": folder / f"{name}_height.png"}
    return {key: paths[key] for key in edited}


def write_maps(maps: dict, edited: dict, targets: dict[str, Path]) -> dict:
    writers = {
        "albedo": lambda path: save_image(path, edited["albedo"], maps["albedo_mode"]),
        "mer": lambda path: save_image(path, edited["mer"], maps["mer_mode"]),
        "height": lambda path: save_gray(path, edited["height"]),
    }
    return {key: writers[key](path) for key, path in targets.items()}


def blend(original: np.ndarray, target: np.ndarray | float, weight: np.ndarray) -> np.ndarray:
    return original + (target - original) * weight


# ---------------------------------------------------------------------------
# detail: noise as surface variation
# ---------------------------------------------------------------------------


def cmd_detail(args: argparse.Namespace) -> dict:
    maps = load_maps(args)
    island, mask = maps["island"], maps["mask"]
    noise = fit(load_gray(args.noise), maps["shape"], "--noise")
    weight = float(mask.sum())
    if weight <= 0:
        fail("--mask leaves no texels to edit")
    mean = float((noise * mask).sum()) / weight
    signed = (noise - mean) * 2 * mask
    edited = supplied_maps(maps)
    changed = []
    if maps["mer"] is not None and args.roughness_amount:
        mer = maps["mer"].copy()
        mer[..., 2] = np.clip(mer[..., 2] + signed * args.roughness_amount, 0, 1)
        edited["mer"] = mer
        changed.append("mer")
    if maps["height"] is not None and args.height_amount:
        edited["height"] = np.clip(maps["height"] + signed * args.height_amount, 0, 1)
        changed.append("height")
    if maps["albedo"] is not None and args.albedo_amount:
        albedo = maps["albedo"].copy()
        albedo[..., :3] = np.clip(albedo[..., :3] * (1 + signed * args.albedo_amount)[..., None], 0, 1)
        edited["albedo"] = albedo
        changed.append("albedo")
    if not changed:
        fail("nothing to do: pair --mer/--height/--albedo with --roughness-amount/--height-amount/--albedo-amount")
    targets = map_targets(args, edited, "detail")
    guard_outputs(list(targets.values()), [args.albedo, args.mer, args.height, args.noise, args.mask])
    return {
        "command": "detail",
        "outputs": write_maps(maps, edited, targets),
        "unchanged": [key for key in edited if key not in changed],
        "islandTexels": int(island.sum()),
        "noiseMean": round(mean, 4),
        "amounts": {"roughness": args.roughness_amount, "height": args.height_amount, "albedo": args.albedo_amount},
    }


# ---------------------------------------------------------------------------
# curvature
# ---------------------------------------------------------------------------


def normal_curvature(path: str, island: np.ndarray, sigma: float, convention: str, wrap: bool) -> np.ndarray:
    """Divergence of the normal's XY: positive on convex ridges, negative in grooves."""
    rgba, _ = load_image(path)
    nx = island_blur(rgba[..., 0] * 2 - 1, island, sigma, wrap)
    ny = island_blur(rgba[..., 1] * 2 - 1, island, sigma, wrap)
    ysign = -1.0 if convention == "opengl" else 1.0
    ddx = island_tap(nx, island, 1, 0, wrap) - island_tap(nx, island, -1, 0, wrap)
    ddy = island_tap(ny, island, 0, 1, wrap) - island_tap(ny, island, 0, -1, wrap)
    return 0.5 * (ddx + ysign * ddy)


def height_curvature(path: str, island: np.ndarray, sigma: float, wrap: bool) -> np.ndarray:
    """Negative Laplacian of the height: positive on convex ridges, negative in grooves."""
    height = island_blur(load_gray(path), island, sigma, wrap)
    neighbours = sum(island_tap(height, island, dx, dy, wrap) for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)))
    return 4 * height - neighbours


def normalise_signed(field: np.ndarray, island: np.ndarray) -> tuple[np.ndarray, float]:
    """Scale so the 95th percentile of the non-flat magnitudes reaches +-1."""
    magnitude = np.abs(field[island])
    active = magnitude[magnitude > 1e-6]
    scale = float(np.percentile(active, 95)) if active.size else 0.0
    if scale < MIN_CURVATURE_SCALE:
        return np.zeros_like(field), scale
    return np.clip(field / scale, -1, 1), scale


def is_rect(value: object) -> bool:
    return isinstance(value, list) and len(value) == 4 and all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in value)


def load_face_rects(path: str) -> list[list[float]]:
    """[x1, y1, x2, y2] texel rectangles from uv_layout_prompt.mjs output or a plain list."""
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    regions = data.get("regions") if isinstance(data, dict) else data
    if not isinstance(regions, list):
        fail('--face-rects expects a list of rectangles or an object with a "regions" list (uv_layout_prompt.mjs output)')
    boxes = [region for region in regions if not (isinstance(region, dict) and region.get("polygon"))]
    rects = [region.get("texels") if isinstance(region, dict) else region for region in boxes]
    if not all(is_rect(rect) for rect in rects):
        fail("--face-rects expects [x1, y1, x2, y2] rectangles in texels")
    return rects


def face_edge_field(rects: list[list[float]], shape: tuple[int, int], edge_width: float) -> np.ndarray:
    """Convexity ramp inward from each face rectangle's border (a cube face's border is a cube edge)."""
    field = np.zeros(shape)
    for rect in rects:
        left, top, right, bottom = (int(np.floor(value + 0.5)) for value in (min(rect[0], rect[2]), min(rect[1], rect[3]), max(rect[0], rect[2]), max(rect[1], rect[3])))
        x1, y1, x2, y2 = max(0, left), max(0, top), min(shape[1], right), min(shape[0], bottom)
        if x2 <= x1 or y2 <= y1:
            continue
        xs, ys = np.arange(x1, x2), np.arange(y1, y2)
        # Depth is measured from the rectangle's own border, so a side clipped by the image is not an edge.
        depth = np.minimum(np.minimum(xs - left, right - 1 - xs)[None, :], np.minimum(ys - top, bottom - 1 - ys)[:, None])
        ramp = np.clip(1 - depth / max(edge_width, EPSILON), 0, 1)
        field[y1:y2, x1:x2] = np.maximum(field[y1:y2, x1:x2], ramp)
    return field


def curvature_shape(args: argparse.Namespace) -> tuple[int, int]:
    reference = args.normal or args.height or args.albedo
    if reference:
        width, height = Image.open(reference).size
        return height, width
    if not args.size:
        fail("--face-rects alone needs --size WxH or --albedo for the atlas size")
    width, height = resolve_size(argparse.Namespace(like=None, size=args.size))
    return height, width


def cmd_curvature(args: argparse.Namespace) -> dict:
    if args.normal and args.height:
        fail("pass --normal or --height, not both")
    if not (args.normal or args.height or args.face_rects):
        fail("pass --normal, --height and/or --face-rects")
    guard_outputs([Path(args.out)], [args.normal, args.height, args.albedo, args.face_rects])
    shape = curvature_shape(args)
    island = load_image(args.albedo)[0][..., 3] * 255 >= args.alpha_threshold if args.albedo else np.ones(shape, dtype=bool)
    if island.shape != shape:
        fail("--albedo must match the source map's size")
    radii = parse_floats(args.radius, None, "--radius") if (args.normal or args.height) else []
    raw = [
        normal_curvature(args.normal, island, sigma, args.convention, args.wrap) if args.normal else height_curvature(args.height, island, sigma, args.wrap)
        for sigma in radii
    ]
    scaled = [(field, 1.0) for field in raw] if args.no_normalize else [normalise_signed(field, island) for field in raw]
    relief = np.clip(sum(field for field, _ in scaled) / max(len(scaled), 1) * args.gain, -1, 1) if scaled else np.zeros(shape)
    rects = load_face_rects(args.face_rects) if args.face_rects else []
    geometric = face_edge_field(rects, shape, args.edge_width)
    signed = np.where(island, np.where(geometric > 0, np.maximum(relief, geometric), relief), 0.0)
    texels = max(int(island.sum()), 1)
    return {
        "command": "curvature",
        "out": save_gray(Path(args.out), (FLAT_LEVEL + signed * SIGNED_SPAN) / 255),
        "source": "normal" if args.normal else "height" if args.height else "face-rects",
        "radii": radii,
        "scales": [round(scale, 5) for _, scale in scaled],
        "faceRects": len(rects),
        "islandTexels": int(island.sum()),
        "convexPct": round(float((signed[island] > 0.25).sum()) / texels, 4),
        "concavePct": round(float((signed[island] < -0.25).sum()) / texels, 4),
    }


# ---------------------------------------------------------------------------
# wear
# ---------------------------------------------------------------------------


def breakup_noise(args: argparse.Namespace, shape: tuple[int, int], seed: int) -> np.ndarray:
    """Noise that breaks a mask's perfection: a supplied map, or generated fBm."""
    if args.noise:
        return fit(load_gray(args.noise), shape, "--noise")
    height, width = shape
    cells = usable_cells(lattice_cells(args.breakup_cells, width, height), width, height)
    octaves = argparse.Namespace(octaves=4, persistence=0.5, lacunarity=2.0)
    return build_noise("fbm", width, height, cells, octaves, seed)[0]


def stretch(noise: np.ndarray) -> np.ndarray:
    """Spread a noise map's 5th..95th percentiles over 0..1 so breakup acts alike on any noise."""
    low, high = np.percentile(noise, (5, 95))
    if high - low < 1e-6:
        return np.ones_like(noise)
    return np.clip((noise - low) / (high - low), 0, 1)


def wear_mask(drive: np.ndarray, noise: np.ndarray, threshold: float, softness: float, breakup: float) -> np.ndarray:
    """Threshold the curvature half after noise pulls it down; the sharpest features wear first, flat areas never."""
    broken = drive * (1 - breakup * (1 - stretch(noise)))
    # The ramp never starts below zero, so a threshold under its softness cannot wear flat texels.
    return smoothstep(max(threshold - softness, 0.0), max(threshold + softness, EPSILON), broken) * (broken > 0)


def wear_albedo(albedo: np.ndarray, edge: np.ndarray, cavity: np.ndarray, args: argparse.Namespace) -> np.ndarray:
    out = albedo.copy()
    rgb = blend(out[..., :3], parse_colour(args.edge_color, "--edge-color"), (edge * args.edge_albedo)[..., None])
    out[..., :3] = blend(rgb, parse_colour(args.cavity_color, "--cavity-color"), (cavity * args.cavity_albedo)[..., None])
    return out


def wear_mer(mer: np.ndarray, edge: np.ndarray, cavity: np.ndarray, args: argparse.Namespace) -> np.ndarray:
    """Roughness blends by coverage; metalness switches (no half-metal borders). Edge wear wins over cavity fill."""
    out = mer.copy()
    if args.cavity_roughness is not None:
        out[..., 2] = blend(out[..., 2], args.cavity_roughness, cavity)
    if args.cavity_metal is not None:
        out[..., 0] = np.where(cavity >= 0.5, args.cavity_metal, out[..., 0])
    if args.edge_roughness is not None:
        out[..., 2] = blend(out[..., 2], args.edge_roughness, edge)
    if args.edge_metal is not None:
        out[..., 0] = np.where(edge >= 0.5, args.edge_metal, out[..., 0])
    return out


def cmd_wear(args: argparse.Namespace) -> dict:
    maps = load_maps(args)
    island, mask, shape = maps["island"], maps["mask"], maps["shape"]
    signed = np.clip((fit(load_gray(args.curvature), shape, "--curvature") * 255 - FLAT_LEVEL) / SIGNED_SPAN, -1, 1)
    edge = wear_mask(np.clip(signed, 0, 1), breakup_noise(args, shape, args.seed), args.edge_threshold, args.edge_softness, args.edge_breakup) * mask
    cavity = wear_mask(np.clip(-signed, 0, 1), breakup_noise(args, shape, args.seed + 1), args.cavity_threshold, args.cavity_softness, args.cavity_breakup) * mask
    passed = supplied_maps(maps)
    edited = {}
    if maps["albedo"] is not None and (args.edge_albedo or args.cavity_albedo):
        edited["albedo"] = wear_albedo(maps["albedo"], edge, cavity, args)
    if maps["mer"] is not None and any(value is not None for value in (args.edge_roughness, args.edge_metal, args.cavity_roughness, args.cavity_metal)):
        edited["mer"] = wear_mer(maps["mer"], edge, cavity, args)
    if maps["height"] is not None and (args.edge_depth or args.cavity_depth):
        edited["height"] = np.clip(maps["height"] - edge * args.edge_depth - cavity * args.cavity_depth, 0, 1)
    folder, name = output_stem(args, "worn")
    mask_paths = {"edge": folder / f"{name}_edge_mask.png", "cavity": folder / f"{name}_cavity_mask.png"}
    changed = list(edited)
    edited = {**passed, **edited}
    targets = map_targets(args, edited, "worn")
    guard_outputs([*mask_paths.values(), *targets.values()], [args.albedo, args.mer, args.height, args.curvature, args.noise, args.mask])
    texels = max(int(island.sum()), 1)
    return {
        "command": "wear",
        "masks": {"edge": save_gray(mask_paths["edge"], edge), "cavity": save_gray(mask_paths["cavity"], cavity)},
        "outputs": write_maps(maps, edited, targets),
        "unchanged": [key for key in edited if key not in changed],
        "islandTexels": int(island.sum()),
        "edgePct": round(float((edge[island] >= 0.5).sum()) / texels, 4),
        "cavityPct": round(float((cavity[island] >= 0.5).sum()) / texels, 4),
    }


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def add_map_arguments(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--albedo", help="albedo PNG to edit; its alpha defines the UV islands")
    parser.add_argument("--mer", help="packed MER PNG to edit (R metalness, G emissive, B roughness)")
    parser.add_argument("--height", help="grayscale height PNG to edit (light = high)")
    parser.add_argument("--mask", help="grayscale limit mask, white = allow edits (hand-painted exclusions)")
    parser.add_argument("--alpha-threshold", type=int, default=8, help="0..255; albedo alpha below this is off-island")
    parser.add_argument("--out", help="output directory (default: next to the first input)")
    parser.add_argument("--name", help="output stem (default: <albedo stem>_detail or _worn)")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)

    noise = commands.add_parser("noise", help="write a tileable grayscale noise PNG")
    noise.add_argument("--size", help="WxH in texels")
    noise.add_argument("--like", help="take the size from this image instead of --size")
    noise.add_argument("--out", required=True)
    noise.add_argument("--type", choices=(*FRACTAL_SHAPERS, "worley", "cells", "white"), default="fbm")
    noise.add_argument("--cells", default="4", help="feature cells across the image: N or NX,NY (unequal = stretched grain)")
    noise.add_argument("--octaves", type=int, default=4)
    noise.add_argument("--persistence", type=float, default=0.5, help="amplitude falloff per octave")
    noise.add_argument("--lacunarity", type=float, default=2.0, help="frequency multiplier per octave")
    noise.add_argument("--seed", type=int, default=0)
    noise.add_argument("--invert", action="store_true")
    noise.add_argument("--levels", default="0,1,1", help="BLACK,WHITE,GAMMA applied after normalising to 0..1")

    detail = commands.add_parser("detail", help="add zero-mean noise to roughness, height and albedo")
    add_map_arguments(detail)
    detail.add_argument("--noise", required=True, help="noise PNG at the map size, or a size that tiles into it")
    detail.add_argument("--roughness-amount", type=float, default=0.0, help="+- roughness swing (MER blue), 0..1")
    detail.add_argument("--height-amount", type=float, default=0.0, help="+- height swing, 0..1")
    detail.add_argument("--albedo-amount", type=float, default=0.0, help="+- fractional albedo value swing")

    curvature = commands.add_parser("curvature", help="signed curvature PNG: 128 flat, light convex, dark concave")
    curvature.add_argument("--normal", help="tangent-space normal PNG")
    curvature.add_argument("--height", help="grayscale height PNG (light = high)")
    curvature.add_argument("--face-rects", help="JSON face rectangles: uv_layout_prompt.mjs output or [[x1, y1, x2, y2], ...] in texels")
    curvature.add_argument("--edge-width", type=float, default=1.0, help="texels the face-rect convexity ramps inward")
    curvature.add_argument("--albedo", help="albedo whose alpha defines the UV islands")
    curvature.add_argument("--alpha-threshold", type=int, default=8)
    curvature.add_argument("--size", help="WxH, only for --face-rects without any image")
    curvature.add_argument("--radius", default="0", help="gaussian sigma(s) in texels before differentiating, e.g. 0 or 1,4")
    curvature.add_argument("--gain", type=float, default=1.0)
    curvature.add_argument("--no-normalize", action="store_true", help="keep absolute curvature instead of scaling by its 95th percentile")
    curvature.add_argument("--convention", choices=("directx", "opengl"), default="directx", help="green convention of --normal")
    curvature.add_argument("--wrap", action="store_true", help="tiling texture: sample across the border")
    curvature.add_argument("--out", required=True)

    wear = commands.add_parser("wear", help="edge-wear and cavity masks from curvature, with optional map edits")
    add_map_arguments(wear)
    wear.add_argument("--curvature", required=True, help="curvature PNG (128 = flat), from the curvature command or a mesh bake")
    wear.add_argument("--noise", help="breakup noise PNG (default: generated fBm)")
    wear.add_argument("--breakup-cells", default="6", help="cells of the generated breakup noise")
    wear.add_argument("--seed", type=int, default=0)
    wear.add_argument("--edge-threshold", type=float, default=0.35, help="convexity where wear starts; lower = wider wear")
    wear.add_argument("--edge-softness", type=float, default=0.1)
    wear.add_argument("--edge-breakup", type=float, default=1.0, help="0 = unbroken edge line, 1 = chipped, up to 2 = sparse nicks")
    wear.add_argument("--cavity-threshold", type=float, default=0.35)
    wear.add_argument("--cavity-softness", type=float, default=0.15)
    wear.add_argument("--cavity-breakup", type=float, default=0.5, help="0 = every cavity filled, higher = patchy deposits")
    wear.add_argument("--edge-albedo", type=float, default=0.0, help="0..1 mix of --edge-color on worn edges")
    wear.add_argument("--edge-color", default="#ffffff", help="exposed substrate or highlight colour")
    wear.add_argument("--cavity-albedo", type=float, default=0.0, help="0..1 mix of --cavity-color in cavities")
    wear.add_argument("--cavity-color", default="#000000", help="dirt or grime colour")
    wear.add_argument("--edge-roughness", type=float, help="0..1 roughness of the worn edge")
    wear.add_argument("--edge-metal", type=float, help="0 or 1 metalness of the worn edge")
    wear.add_argument("--cavity-roughness", type=float, help="0..1 roughness of filled cavities")
    wear.add_argument("--cavity-metal", type=float, help="0 or 1 metalness of filled cavities (0 for rust or dirt over metal)")
    wear.add_argument("--edge-depth", type=float, default=0.0, help="height removed on worn edges (negative raises)")
    wear.add_argument("--cavity-depth", type=float, default=0.0, help="height removed in cavities (negative fills)")
    return parser.parse_args()


COMMANDS = {"noise": cmd_noise, "detail": cmd_detail, "curvature": cmd_curvature, "wear": cmd_wear}


def main() -> None:
    args = parse_args()
    try:
        report = COMMANDS[args.command](args)
    except FileNotFoundError as error:
        fail(f"file not found: {error.filename}")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
