# Ambient occlusion maps

Contents: [Two kinds of AO](#two-kinds-of-ao) · [Where AO goes](#where-ao-goes) · [Texture AO from height](#texture-ao-from-height) · [Model AO from the bbmodel](#model-ao-from-the-bbmodel) · [Combine and apply](#combine-and-apply) · [Worked example](#worked-example) · [Checks](#checks) · [Pitfalls](#pitfalls)

An AO map stores how much of the sky each texel can see: white is open, black is fully enclosed. `scripts/ambient_occlusion.mjs` makes one from a height map, bakes one from a `.bbmodel`, and puts the result where the target can use it. Run it in Node.js with `surface_detail.mjs` in the same directory. Install `pngjs` in the skill folder (`npm install pngjs`) or a parent project. Each command prints a JSON report.

| Command | Produces |
|---|---|
| `height` | Texture-space AO from a height map. |
| `bake` | Model-space AO ray cast from a `.bbmodel`, in the UV layout of one of its textures. |
| `apply` | The maps multiplied into one, applied to albedo and MER, and packed as glTF ORM or a LabPBR normal. |

## Two kinds of AO

| | Texture AO (`height`) | Model AO (`bake`) |
|---|---|---|
| Sees | relief drawn in the texture: grooves, rivets, mortar, plank gaps | how the model's parts shade each other: under ledges, between legs, where an arm meets the hull |
| Blind to | the model | relief in the texture |
| Works on | any texture with a height map, tiling or atlas | atlases where each face has its own texels |
| Scale | a few texels | a quarter of the model, by default |

They answer different questions and multiply together. A tiling block texture can only have texture AO: every face samples the same texels, so there is nowhere to store a shadow that belongs to one face.

## Where AO goes

AO should only dim ambient light. Renderers with an AO slot do that; baked into the albedo it also dims direct light, so the strength has to drop.

| Target | AO slot | Do |
|---|---|---|
| Bedrock RTX, Vibrant Visuals (texture set: colour, MER, normal or heightmap) | none | Multiply into the albedo at 0.2–0.4, add 0.1–0.2 roughness, and use the occlusion mask for dirt. RTX traces real occlusion, so stay at the low end there. |
| Bedrock Classic, vanilla Java | none, colour only | The albedo carries all form: `--albedo-strength` 0.5–0.8. |
| glTF, Blender, game engines | occlusion texture, red channel of ORM | `--orm`. Leave the albedo clean (`--albedo-strength 0`). Import as non-colour data. |
| LabPBR shader packs (Java) | blue channel of `_n` | `--normal` writes `<name>_n.png`: red and green normal (DirectX), blue AO, alpha height. |
| Blockbench preview | none | AO shows only once it is in the albedo. |

## Texture AO from height

```bash
node scripts/ambient_occlusion.mjs height --height pbr/panel_worn_height.png --wrap --out pbr/panel_ao.png
node scripts/ambient_occlusion.mjs height --height pbr/mech_height.png --albedo mech.png --radius 6 --out pbr/mech_texture_ao.png
```

For each texel the horizon is searched along `--directions`; the blocked share of a cosine-weighted sky (sin² of the horizon angle, averaged) is the occlusion.

| Flag | Default | Effect |
|---|---|---|
| `--height` | required | Use the height the final normal comes from (the worn one, when step 5 ran), so AO and normal agree. |
| `--radius` | 8 | Search distance in texels. 16×–32×: 2–3. 64×–128×: 4–8. 256× and up: 8–16. |
| `--depth` | 4 | Texels of relief that height 1.0 stands for. `8 × --strength` of the normal pass matches the normal (0.5 → 4, 1 → 8). |
| `--directions` | 8 | 16 removes star-shaped shadows around small deep holes. |
| `--strength`, `--levels B,W,G` | 1, 0,1,1 | Scale the occlusion, or reshape the result. |
| `--wrap`, `--albedo`, `--alpha-threshold` | off, none, 8 | Tile sampling and UV islands, as in the other scripts. Texels outside islands neither shade nor are shaded. |

Report: `occludedPct` is the share of texels under 0.9. Clean panel relief gives 0.05–0.15. A height taken from luminance treats painted shadows as pits, so its AO darkens what is already dark: keep `--strength` at or under 0.5 there.

## Model AO from the bbmodel

```bash
node scripts/ambient_occlusion.mjs bake mech.bbmodel --out pbr/mech_model_ao.png --ground
node scripts/ambient_occlusion.mjs bake mech.bbmodel --out pbr/preview_ao.png --ground --step 4 --rays 24   # quick look
```

The model is read in its rest pose. Every texel of the chosen texture is placed on its cube or mesh face, and cosine-weighted rays are tested against all visible cubes and meshes. Group and element rotations, inflate, face UV flips and rotations, per-texture UV sizes, and both the 5.0 and 4.x group layouts are handled the way Blockbench does. Face UVs are read as saved; a file edited by hand with stale box-UV rectangles bakes into those rectangles.

| Flag | Default | Effect |
|---|---|---|
| `--texture` | most used | Name, UUID or index of the texture whose UV layout is baked. Bake once per atlas. |
| `--size WxH` | texture's pixel size | Size of the AO map. A flipbook texture bakes one frame (`frames` in the report). |
| `--step N` | auto | Bake every Nth texel and upsample. Auto keeps the baked grid at 512 px or less; 1 bakes every texel. |
| `--rays` | 48 | Rays per texel. 24 for a preview, 64–96 for a final map. |
| `--distance` | quarter of the model's diagonal | How far an occluder can be, in model units. Small (2–4) keeps only tight contact shadows; large shades whole sides. |
| `--falloff` | 1 | 1 = nearer occluders count more; 0 = every hit within the distance counts fully (darker, harder). |
| `--strength` | 1 | Scale the occlusion. |
| `--ground` | off | Add a floor at the model's lowest point. On for anything that stands on the ground; off for held items and blocks placed anywhere. |
| `--exclude NAME` | none | Leave an element out: it neither shades nor is shaded. Repeatable. Hidden elements and groups are always left out. |
| `--blur` | 1 | Island-aware Gaussian sigma in baked texels; hides ray noise. |
| `--padding` | 4 | Texels the result is dilated past each UV island, against bleed when the map is filtered. |
| `--seed` | 0 | Seed for the random spin of each texel's rays. Keep it fixed for reproducible bakes. |

Read the report before using the map:

- `buriedPct`: texels that sit inside another cube (the contact face of two parts). They are black and never seen. 0.3–0.4 is normal for a model built from abutting cubes.
- `visibleMean`: mean AO of the rest. Around 0.7–0.85 for a character or machine with `--ground`. Under 0.6 means `--distance` is large for the model or parts are packed very tightly.
- `cubes`, `meshTriangles`, `seconds` report the scene size and elapsed bake time. Mesh faces are tested per triangle. For meshes with thousands of faces start with `--step 4 --rays 24`.

What the bake needs from the model:

- **One texel, one face.** Faces that share a UV rectangle (mirrored limbs, stacked islands, a tiling texture) share one AO value, taken from one of them. Shadows then appear in the wrong place on the others. `shared_regions` in the output of `uv_layout_prompt.mjs` lists shared rectangles. Give those faces their own rectangles, or bake with a short `--distance` so the shadows are symmetric contact shadows anyway.
- **Final geometry.** Moving or resizing a part afterwards leaves its shadow behind. Bake after the model passes validation.
- **Animated parts.** The shadow is baked for the rest pose and moves with the texture. A leg carries its own shading fine; the shadow it casts on the hull stays where the leg was. For animated models keep `--distance` short (2–4 units), and `--exclude` parts that travel far or detach.

Low-resolution pixel art: bake at the native atlas size (auto step is 1 there). The result is a smooth gradient, which adds shades outside a strict palette; keep `--albedo-strength` low or snap the result back to the palette by hand.

A licensed Substance install can also bake AO from an exported mesh, including from a sculpted high-poly; see [baker](../../blockbench-substance/references/baker.md). Either bake goes through `apply` the same way.

## Combine and apply

```bash
node scripts/ambient_occlusion.mjs apply --ao pbr/mech_model_ao.png --ao pbr/mech_texture_ao.png \
  --albedo pbr/mech_worn.png --mer pbr/mech_worn_mer.png --floor 0.2 \
  --albedo-strength 0.4 --tint "#2a211c" --roughness-amount 0.15 --out pbr --name mech_final
```

| Flag | Default | Effect |
|---|---|---|
| `--ao FILE` | required | Repeat to multiply several maps. Maps of another size are resampled. |
| `--floor` | 0 | Lowest AO after multiplying. 0.15–0.3 stops stacked maps from turning corners to charcoal. |
| `--albedo`, `--albedo-strength` | none, 0 | Share of the AO multiplied into the albedo. See the target table. |
| `--tint` | `#000000` | Colour the occluded albedo is multiplied toward. Black reads as shadow; a warm dark such as `#2a211c` reads as shadow plus grime. |
| `--mer`, `--roughness-amount` | none, 0 | Roughness added where fully occluded: sheltered areas are dusty, not polished. 0.1–0.2. |
| `--orm` | off | Write `<name>_orm.png`: red AO, green roughness, blue metalness (needs `--mer`). |
| `--normal`, `--height` | none | Write `<name>_n.png` for LabPBR: the normal's red and green, AO in blue, and the height in alpha when given. The normal must be DirectX. |
| `--mask-gain` | 2 | Gain on the inverted AO written as the occlusion mask. |
| `--out`, `--name` | beside the first input, `<albedo stem>_occluded` | Output folder and stem. Inputs are never overwritten. |

Always written: `<name>_ao.png` (the combined map) and `<name>_occlusion_mask.png` (white where occluded). Written when asked for: `<name>.png`, `<name>_mer.png`, `<name>_orm.png`, `<name>_n.png`. Texels outside the albedo's islands are left alone.

Order in the pipeline: after detail and wear, on the final albedo and MER, with texture AO taken from the final height. AO is the last edit before import.

The occlusion mask is also a cause for dirt: grime collects where rain and hands do not reach. Pass it as `--mask` to a noise-driven `wear` pass (see "Layering several passes" in [surface-detail-and-wear.md](surface-detail-and-wear.md)):

```bash
node scripts/surface_detail.mjs noise --like pbr/mech_final.png --cells 14 --seed 51 --out pbr/grime.png
node scripts/surface_detail.mjs wear --curvature pbr/grime.png --mask pbr/mech_final_occlusion_mask.png \
  --albedo pbr/mech_final.png --mer pbr/mech_final_mer.png --cavity-threshold 0.3 --cavity-softness 0.25 \
  --cavity-albedo 0.6 --cavity-color "#2b2118" --cavity-roughness 0.95 --out pbr --name mech_grimy
```

## Worked example

A 58-cube mech with one 1024 px atlas, Bedrock PBR target:

```bash
A=scripts/ambient_occlusion.mjs
node $A bake rusty_mech.bbmodel --out pbr/model_ao.png --ground          # buriedPct 0.38, visibleMean 0.75
node $A height --height pbr/mech_worn_height.png --albedo pbr/mech_worn.png --radius 6 --out pbr/texture_ao.png
node $A apply --ao pbr/model_ao.png --ao pbr/texture_ao.png --albedo pbr/mech_worn.png --mer pbr/mech_worn_mer.png \
  --floor 0.2 --albedo-strength 0.4 --tint "#2a211c" --roughness-amount 0.15 --out pbr --name mech_final
```

Import `pbr/mech_final.png` and `pbr/mech_final_mer.png` in place of the worn albedo and MER; the normal is unchanged. For a glTF hand-off add `--orm --albedo-strength 0` and wire `mech_final_orm.png` as the occlusion-roughness-metalness texture.

## Checks

- Look at the AO alone on the model first: put `<name>_ao.png` on the model as its only colour texture and render with flat lighting. It should look like an evenly lit clay model: darker where parts meet, under overhangs and near the ground, with no dark rectangle on an open face.
- Compare a lit render before and after `apply`. Lit faces must not look dirty or grey; if they do, lower `--albedo-strength`.
- Texture AO sits only in grooves and around raised detail, and is absent on flat panels.
- Animated models: play the clips. Shadows that stay behind when a part moves mean `--distance` is too long for that model.
- Tiles: place several copies; texture AO needs `--wrap` to continue across the border.
- The Blockbench preview only proves the albedo result. ORM and LabPBR outputs have to be checked in the renderer that reads them.

## Pitfalls

| Symptom | Cause | Fix |
|---|---|---|
| Dark rectangle on an open face | faces share UV texels (mirrored or stacked islands) | give each face its own rectangle, or shorten `--distance` |
| Whole model looks grey and flat | `--distance` too long, or strength too high for a PBR target | shorten `--distance`, lower `--albedo-strength` |
| Corners and joints go black | several AO maps multiplied with no floor | `--floor 0.2` |
| Shadow stays behind when a limb moves | rest-pose bake on an animated model | short `--distance`; `--exclude` far-moving parts |
| No shadow under the feet | no floor in the scene | `--ground` |
| Speckled AO | too few rays for the blur | more `--rays`, or `--blur 1.5` |
| Soft, smeared AO on small faces | auto step on a large atlas | `--step 1` (slower) |
| AO at island borders bleeds onto a neighbour | adjacent UV rectangles with no gutter, coarse step | `--step 1`, or leave 2–4 texels between islands |
| `no visible face uses texture` | `--texture` names a normal or MER texture | faces reference the colour texture; pass its name |
| Recesses look doubly dark under RTX | baked AO on top of traced occlusion | `--albedo-strength` 0.2 or less for RTX |
| AO has no effect in glTF viewer | AO left in a separate file | pack with `--orm` and wire the red channel as occlusion |
