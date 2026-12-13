# Surface detail noise and curvature edge wear

Contents: [Pipeline order](#pipeline-order) · [Noise](#noise) · [Applying detail](#applying-detail) · [Curvature](#curvature) · [Pixel art](#pixel-art) · [Wear masks](#wear-masks) · [Channel responses](#channel-responses) · [Layering several passes](#layering-several-passes) · [Worked example](#worked-example) · [Checks](#checks) · [Pitfalls](#pitfalls)

`scripts/surface_detail.py` adds the two things the derived maps lack: variation inside flat areas (noise) and history on the shape (wear on convex edges, deposits in cavities). It needs only `numpy` and `Pillow` (both arrive with `pypbr`), runs on the files `albedo_to_normal` wrote, and prints a JSON report. Python only; Node users run it next to the `.mjs` pipeline.

| Command | Produces |
|---|---|
| `noise` | A tileable grayscale noise PNG. |
| `detail` | Roughness, height and albedo with a zero-mean copy of a noise map added. |
| `curvature` | A signed curvature PNG: 128 flat, light convex, dark concave. |
| `wear` | `_edge_mask.png` and `_cavity_mask.png`, plus albedo, MER and height edited through them. |

`detail` and `wear` write `<name>.png`, `<name>_mer.png` and `<name>_height.png` (default name `<albedo stem>_detail` / `_worn`) for every map passed in, edited or not, so the next pass can always read all three from the previous `--name`; the report lists the untouched ones under `unchanged`. They leave texels whose albedo alpha is under `--alpha-threshold` untouched. Pass `--albedo` on atlases even when the albedo is not being edited, so the gutters are known. No command writes over a file it reads: a clashing `--out` or `--name` is refused before anything is written. Outputs are 8-bit; 16-bit inputs are read at full range.

## Pipeline order

```
albedo ─► albedo_to_normal ─► height, normal, MER
normal | height | face rects ─► curvature          (before any noise is added)
noise ─► detail ─► roughness, height, albedo with grain
curvature ─► wear ─► edge + cavity masks ─► albedo, MER, height
edited height ─► albedo_to_normal --height-source file --no-mer --no-height ─► final normal
```

1. Take the curvature from the clean normal or height. Grain in the height turns into false edges.
2. Add detail before wear, so bare worn edges override the grain instead of being textured by it.
3. Never edit normal pixels, and never add or interpolate two encoded normal maps. Put relief changes in the height and regenerate the normal from it last.
4. Edit the MER, do not re-infer it: MER inference on a worn albedo reads pale chips as metal by colour. Pass `--no-mer` on the final normal pass.

## Noise

```bash
python scripts/surface_detail.py noise --size 64x64 --type fbm --cells 8 --seed 3 --out pbr/grain.png
python scripts/surface_detail.py noise --like atlas.png --type ridged --cells 3,24 --out pbr/brushed.png
```

| `--type` | Looks like | Use for |
|---|---|---|
| `fbm` (default) | soft clouds | roughness breakup, stains, sun fade, mask breakup |
| `turbulence` | billows with dark creases | corrosion blotches, soot, marble veining |
| `ridged` | bright ridge lines | brushed metal and wood grain when stretched (`--cells 3,24`), scratches |
| `worley` | dark dots growing to light cell borders | pores, pits and hammered dimples in height; `--invert` for pebbles or studs |
| `cells` | flat plates split by dark lines | cracked paint or mud, leather, scales; breakup for flaking wear |
| `white` | per-texel speckle | grit at texel scale, 16× pixel-art dither |

| Flag | Default | Effect |
|---|---|---|
| `--size WxH` / `--like IMG` | required | Output size; make it the map's size, or a size that divides it evenly (`detail` and `wear` tile it). |
| `--cells N` or `NX,NY` | 4 | Features across the image. Integers, so the result always tiles. Unequal values stretch the grain. Capped at two texels per cell; the report's `cells` shows what was used. |
| `--octaves`, `--persistence`, `--lacunarity` | 4, 0.5, 2 | Fractal layers for `fbm`, `turbulence`, `ridged`. Octaves finer than two texels per cell are dropped; `octavesUsed` reports what ran. |
| `--seed` | 0 | Same seed, same image. Use a different seed for every independent cause. |
| `--invert`, `--levels B,W,G` | off, 0,1,1 | Flip, or reshape contrast after normalising to 0..1. |

Choose `--cells` from the feature size, not by eye: `cells = image texels / feature texels`. Three bands cover most surfaces, and each belongs on its own noise map:

| Band | Feature size | Carries | Channels |
|---|---|---|---|
| Broad | a third of a face or more | stains, fading, large discolouration | albedo, roughness |
| Medium | 4–12 texels (HD), 2–4 texels (16×) | blotches, worn patches, mask breakup | roughness, wear `--noise` |
| Fine | 2–3 texels | grain, pores, micro-scratches | roughness, height |

Noise lives in texture space: it does not continue across UV seams, and on an atlas a feature covers `cells × face size / atlas size` of each face. At the amounts below the seams do not read. Keep feature size consistent with the texel density rules in the [UV scale guidance](../../blockbench-texturing/references/uv-scale-and-distortion.md). Low-resolution pixel art has its own settings: see [Pixel art](#pixel-art).

## Applying detail

```bash
python scripts/surface_detail.py detail --noise pbr/grain.png --albedo block.png \
  --mer pbr/block_mer.png --height pbr/block_height.png \
  --roughness-amount 0.12 --height-amount 0.02 --albedo-amount 0.05 --out pbr
```

Each amount is the ± swing at the noise's extremes; a map with amount 0 is copied through unchanged. The noise is centred on its own mean first (taken inside `--mask` when one is given), so the material's average roughness, height and brightness stay where the MER and height passes put them.

| Flag | Subtle | Strong | Notes |
|---|---|---|---|
| `--roughness-amount` | 0.05 | 0.2 | The largest gain for the least risk: it breaks up the uniform highlight. Keep ≤ 0.08 on near-mirror metal. Base ± amount must stay inside 0..1 or it clips. |
| `--height-amount` | 0.01 | 0.08 | Becomes normal grain after regeneration and scales with `--strength`. |
| `--albedo-amount` | 0.03 | 0.1 | Multiplies RGB (value only, hue kept). Needed when the target reads colour only. |

- Link channels by cause, not by habit. One noise at full strength in every channel reads as television static. Pits that are also rougher share a map; unrelated effects get their own seed and scale.
- Light noise raises a channel and dark noise lowers it; a negative amount inverts that. `worley` is dark at its dots, so `--height-amount 0.04 --roughness-amount -0.1` in one call sinks the dots into pits and makes those pits matte.
- `--mask` (white = allow) confines detail to one material region of a shared atlas.
- Roughness reference levels for choosing the base: polished chrome 0.0–0.1, brushed metal 0.2–0.4, painted plastic 0.3–0.5, weathered wood 0.6–0.8, concrete 0.7–0.9, chalk or raw clay 0.9–1.0. Real surfaces rarely sit at exactly 0 or 1.

## Curvature

```bash
python scripts/surface_detail.py curvature --normal pbr/block_normal.png --wrap --radius 0,2 --out pbr/block_curvature.png
python scripts/surface_detail.py curvature --face-rects layout.json --albedo atlas.png --edge-width 2 --out pbr/atlas_curvature.png
```

| Source | Flag | Sees | Misses |
|---|---|---|---|
| Normal map | `--normal` (+ `--convention`) | relief drawn in the texture: bevels, planks, rivets, grooves | the model's own edges |
| Height map | `--height` | the same, for heightmap texture sets with no normal | the model's own edges |
| UV face rectangles | `--face-rects` (+ `--edge-width` texels) | cube edges: every cube face's UV rectangle border is an edge of that cube | whether the edge is exposed or buried against another cube; mesh faces (skipped) |
| Mesh bake | none: pass the baked file to `wear --curvature` | true geometric curvature, concave joins included | optional Substance pipeline; needs bevelled or merged geometry ([baker](../../blockbench-substance/references/baker.md)) |

A derived normal map knows nothing about the model: on a plain cube model with a flat texture it yields no convex edges at all. Combine `--normal` with `--face-rects` in one call to wear both the painted relief and the cube edges (the convex values are merged, concave relief is kept). `--face-rects` reads the JSON written by `node ../blockbench-gpt-image-textures/scripts/uv_layout_prompt.mjs inspection.json --atlas-size WxH` (its `regions[].texels`), or a plain `[[x1, y1, x2, y2], ...]` list in texels taken from `get_cube_uv`.

| Flag | Default | Effect |
|---|---|---|
| `--radius R[,R...]` | 0 | Gaussian sigma in texels before differentiating; several values are averaged. 16×–32×: `0`. 64×–128×: `0,2`. 256× and up: `1,4`. A wider radius gives a broader wear band; one-texel curvature on HD maps gives thin halos that flicker. |
| `--convention` | directx | Green convention of `--normal`; must match how it was generated. |
| `--wrap`, `--albedo`, `--alpha-threshold` | off, none, 8 | Same meaning as in `albedo_to_normal`: tile sampling and UV islands. |
| `--gain`, `--no-normalize` | 1, off | By default each scale is divided by the 95th percentile of its non-flat magnitudes, so thresholds mean the same on any texture. `--no-normalize` keeps absolute values. |

Read the report: on clean HD relief `convexPct` and `concavePct` sit around 0.05–0.15. Near 0.3 or above, the curvature is not isolating edges, for one of two reasons:

- `scales` under about 0.05: the source held only grain and normalisation turned it into edges. Use the pre-detail normal, raise `--radius`, or pass `--no-normalize`.
- `scales` well above that on a 16×–32× texture: every texel step is a ridge. Follow [Pixel art](#pixel-art).

### Pixel art

At 16×–32× most texels touch a luminance step, so texture-derived curvature marks a third or more of the surface and wear lands as whole texels, not as edges.

- Noise: `white`, or `fbm` with `--cells` between a quarter and half the size; `--roughness-amount` ≤ 0.1. Albedo noise creates colours outside the palette; leave it at 0 when the palette must hold.
- Cube edges: `curvature --face-rects layout.json --edge-width 1` on its own gives the one-texel border highlight that suits pixel art.
- Wear from the normal: raise `--edge-threshold` to 0.6–0.8 until `edgePct` drops to 0.02–0.05, set `--edge-softness 0.01` so texels are either worn or not, and keep `--edge-albedo` ≤ 0.25 (about one palette step).
- Grout, mortar and seams of a known colour: set their roughness with `--palette` in `albedo_to_normal` instead of the cavity mask; it is exact.

## Wear masks

```
edge   = smoothstep(T ± S,  convex  × (1 − B × (1 − noise)))
cavity = smoothstep(T ± S,  concave × (1 − B × (1 − noise)))
```

Noise only ever pulls the curvature down, so flat faces can never wear, whatever the threshold, and the sharpest features wear first.

| Flag | Default | Effect |
|---|---|---|
| `--edge-threshold`, `--cavity-threshold` | 0.35 | Curvature where the mask starts. Lower widens the band. |
| `--edge-softness`, `--cavity-softness` | 0.1, 0.15 | Half-width of the transition. Raise it on HD maps so the mask survives minification. |
| `--edge-breakup` | 1 | 0 = unbroken outline; 1 = chipped, roughly 40–70% of the unbroken mask survives, most on the sharpest edges; 2 = sparse nicks, roughly 20–30%. |
| `--cavity-breakup` | 0.5 | 0 = every cavity filled; higher makes deposits patchy. |
| `--noise FILE` | generated fBm | Breakup pattern: `cells` for flaking paint, stretched `ridged` for directional scuffs. |
| `--breakup-cells`, `--seed` | 6, 0 | Scale and seed of the generated breakup; the cavity mask uses `seed + 1`. |
| `--mask FILE` | none | White = wear allowed. The place for history: curvature describes shape, not use. |

Curvature gives every edge the same wear. Real objects wear where they are touched, dragged or rained on, so paint a `--mask` that removes wear from protected, buried or underside edges and keeps it on handles, corners and footings. Look at the two mask PNGs before applying anything: `edgePct` normally lands between 0.02 and 0.10; above 0.2 it is no longer edge wear.

## Channel responses

A wear layer is a different material, so it owns every channel. Changing only the colour gives steel-coloured paint. Only the flags that are passed are applied.

| Story | Albedo | MER | Height |
|---|---|---|---|
| Paint chipped to steel | `--edge-albedo 0.9 --edge-color "#b9bcc0"` | `--edge-metal 1 --edge-roughness 0.3` | `--edge-depth 0.03` |
| Bare metal, edges polished by handling | `--edge-albedo 0.15` | `--edge-roughness 0.15` | none |
| Paint or varnish worn to raw wood | `--edge-albedo 0.7 --edge-color <raw wood>` | `--edge-metal 0 --edge-roughness 0.8` | `--edge-depth 0.02` |
| Stone or brick, chipped arrises | `--edge-albedo 0.2` | `--edge-roughness 0.9` | `--edge-depth 0.05` |
| Glossy plastic, scuffed | `--edge-albedo 0.1` | `--edge-roughness 0.6` | none |
| Dirt packed into cavities | `--cavity-albedo 0.3 --cavity-color "#2b2118"` | `--cavity-roughness 0.9` | `--cavity-depth -0.02` |
| Rust creeping from seams of metal | `--cavity-albedo 0.6 --cavity-color "#6b3a1e"` | `--cavity-metal 0 --cavity-roughness 0.85` | none |

- Only the half whose flags are passed edits the maps: a pass with only `--cavity-*` flags leaves edges alone, and the reverse.
- `--edge-color` defaults to white and `--cavity-color` to black, so a bare `--edge-albedo 0.2` lightens and `--cavity-albedo 0.2` darkens.
- Roughness blends with mask coverage. Metalness switches where the mask passes 0.5: there are no half-metal borders. Emissive is never touched. Where both masks cover a texel, the edge wins.
- Depths are in height units (0..1); positive removes material, negative fills. Paint thickness is small: 0.02–0.05.
- PBR targets (Bedrock RTX / Vibrant Visuals, glTF, LabPBR): keep `--cavity-albedo` at or under 0.2 unless a real deposit is being added. Lighting already darkens recesses, and darkness baked into the albedo doubles it.
- Colour-only targets (Bedrock Classic, vanilla Java): the albedo is all there is. Use `--edge-albedo` 0.3–0.5 and `--cavity-albedo` 0.3–0.5, and skip the MER and height flags.

## Layering several passes

One `wear` call is one layer. Heavier weathering is several calls in physical order (chips, then seam deposits, then broad patches), each reading the previous `--name` and using its own mask, noise and seed. Tested on a 1024 px mech atlas at 9 px per unit:

```bash
# 1. paint chipped to steel on edges; mask_paint.png is white on painted faces only
python $S wear --curvature pbr/curv.png --albedo pbr/d.png --mer pbr/d_mer.png --height pbr/d_height.png   --mask mask_paint.png --noise pbr/flake.png --edge-albedo 0.9 --edge-color "#8c9094" --edge-metal 1   --edge-roughness 0.35 --edge-depth 0.03 --out pbr --name w1
# 2. rust bleeding out of seams: a second, wide curvature from the normal alone
python $S curvature --normal pbr/mech_normal.png --albedo mech.png --radius 2,5 --out pbr/curv_wide.png
python $S wear --curvature pbr/curv_wide.png --albedo pbr/w1.png --mer pbr/w1_mer.png --height pbr/w1_height.png   --noise pbr/turbulence.png --cavity-threshold 0.3 --cavity-softness 0.2 --cavity-breakup 0.9   --cavity-albedo 0.8 --cavity-color "#6b3a1e" --cavity-metal 0 --cavity-roughness 0.85 --out pbr --name w2
# 3. rust patches on open faces: a noise map as the driver
python $S noise --like mech.png --cells 9 --seed 31 --levels 0.15,0.85,1 --out pbr/patches.png
python $S wear --curvature pbr/patches.png --albedo pbr/w2.png --mer pbr/w2_mer.png --height pbr/w2_height.png   --noise pbr/grain.png --cavity-threshold 0.4 --cavity-softness 0.2 --cavity-albedo 0.75   --cavity-color "#7a4322" --cavity-metal 0 --cavity-roughness 0.9 --cavity-depth 0.02 --out pbr --name w3
```

- **Tight and wide curvature.** `--radius 0,1` with `--face-rects` gives thin lines for chips. Rust or dirt that spreads from a seam needs a wider band: derive a second curvature from the normal alone with `--radius 2,5` and lower the cavity threshold. With the tight map the deposit is a one-texel line.
- **Noise as the driver.** `wear --curvature` accepts any grayscale map with 128 as "nothing": values below it drive the cavity flags, values above it the edge flags. A noise map therefore places patches on flat faces, where curvature has nothing to say: rust blooms, mould, sun-bleached areas. Lower `--cavity-threshold` grows the patches (0.55 gave 5% cover, 0.4 gave 10%). Use this only for effects that are not tied to shape, and keep `--mask` on so glass, lights and rubber stay clean.
- **Occlusion as a mask.** Grime collects where the model is sheltered. `ambient_occlusion.py apply` writes an occlusion mask for exactly that; see [ambient-occlusion.md](ambient-occlusion.md).
- **Masks per layer.** Limit chips to painted faces and rust to anything that is not glass, rubber or a light. A model generator that already knows each face's material can write these masks along with the face rectangles.

## Worked example

Painted steel panel, 128× tile, chipped edges and grimy seams:

```bash
S=scripts
python $S/albedo_to_normal.py panel.png --out pbr --wrap --metal 0 --roughness 0.55
python $S/surface_detail.py curvature --normal pbr/panel_normal.png --wrap --radius 0,2 --out pbr/panel_curvature.png
python $S/surface_detail.py noise --like panel.png --cells 8 --seed 11 --out pbr/grain.png
python $S/surface_detail.py detail --noise pbr/grain.png --albedo panel.png --mer pbr/panel_mer.png \
  --height pbr/panel_height.png --roughness-amount 0.12 --height-amount 0.03 --albedo-amount 0.06 \
  --out pbr --name panel_detail
python $S/surface_detail.py wear --curvature pbr/panel_curvature.png --albedo pbr/panel_detail.png \
  --mer pbr/panel_detail_mer.png --height pbr/panel_detail_height.png --seed 5 \
  --edge-albedo 0.9 --edge-color "#b9bcc0" --edge-metal 1 --edge-roughness 0.3 --edge-depth 0.04 \
  --cavity-albedo 0.2 --cavity-color "#2b2118" --cavity-roughness 0.9 --out pbr --name panel_worn
python $S/albedo_to_normal.py pbr/panel_worn.png --out pbr --name panel_worn --wrap \
  --height-source file --height-file pbr/panel_worn_height.png --no-mer --no-height
```

Import `pbr/panel_worn.png`, `pbr/panel_worn_normal.png` and `pbr/panel_worn_mer.png` as the material's colour, normal and MER textures (SKILL.md, import step). The worn albedo replaces the original colour texture on the model; the masks and the curvature stay on disk.

## Checks

- View `_edge_mask.png` and `_cavity_mask.png` first: wear only on convex features, deposits only in recesses, flat faces black.
- No continuous outline of constant width unless the style wants one.
- Under a moving light, worn metal edges glint and cavities stay matte; nothing reads as steel-coloured paint.
- At the intended viewing distance the wear still reads and does not shimmer. Thin masks need more `--radius` or softness.
- Tiles: place several copies; curvature needs `--wrap`, noise tiles by construction.
- The MER's mean blue level is the same before and after `detail`; a shift means clipping.
- The Blockbench preview only proves Blockbench's shading; confirm in the target renderer.

## Pitfalls

| Symptom | Cause | Fix |
|---|---|---|
| Identical wear on every edge | raw convex mask, breakup 0 | raise `--edge-breakup`, add a `--mask` |
| Flat faces look worn or dirty | curvature taken after noise was added, or from a noisy normal | derive curvature from the clean normal; raise `--radius` |
| No convex edges found on a cube model | the normal only holds painted relief | add `--face-rects`, or bake curvature from the mesh |
| Wear on edges buried inside the model | face rectangles carry no exposure | drop those rectangles or paint them out with `--mask` |
| Rim of wear around every atlas island | gutters read as relief | pass `--albedo` to `curvature` and `wear` |
| Worn edge looks like grey paint | only the albedo was edited | add `--edge-metal` / `--edge-roughness` |
| Chips turn into false metal or glow | MER re-inferred from the worn albedo | keep the worn MER; final normal pass with `--no-mer` |
| Television-static surface | one noise in every channel, too fine, too strong | lower amounts, fewer cells, separate seeds per cause |
| Material brighter, darker or glossier after `detail` | values clipped at 0 or 1 | reduce the amount or move the base level first |
| Wear flickers at distance | mask thinner than a texel after minification | more `--radius`, more softness |
| `expected WxH or a size that tiles into it` | noise or mask size does not divide the map | regenerate with `--like <map>` |
| Normal is almost flat (`flatPct` near 1) and curvature `scales` is under 0.05 on an atlas | `--soften` in `albedo_to_normal`: its blur scales with the image size, which on a 1024 px atlas is 8 texels | drop `--soften` on atlases |
| Rust or dirt appears only as one-texel lines | cavity mask taken from a tight curvature | second curvature with `--radius 2,5`, lower `--cavity-threshold` |
