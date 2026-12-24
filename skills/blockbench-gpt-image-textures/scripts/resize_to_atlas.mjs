#!/usr/bin/env node
/** Crop a generated PNG and reduce it to atlas resolution. Requires pngjs. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { PNG } from "pngjs";

const usage = `node resize_to_atlas.mjs generated.png atlas.png --width W --height H
  [--crop X Y W H] [--alpha-threshold 0..255] [--sample center|average]

Use center for crisp pixel art or average for an alpha-weighted box filter.
Crop coordinates are in source pixels. Alpha is snapped after resampling.`;

function dimensions(width, height, label) {
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0)) {
    throw new Error(label + " width and height must be positive integers");
  }
  if (width * height > 89_478_485) throw new Error(label + " exceeds the pixel limit");
}

function parseCLI() {
  const args = process.argv.slice(2);
  // Preserve the four separate --crop arguments, including negative origins.
  const index = args.indexOf("--crop");
  if (index !== -1) {
    const rect = args.splice(index + 1, 4);
    if (rect.length !== 4 || rect.some(n => !/^-?\d+$/.test(n))) throw new Error("--crop requires X Y W H");
    args[index] = "--crop=" + rect.join(",");
  }
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: {
      width: { type: "string" }, height: { type: "string" }, crop: { type: "string" },
      sample: { type: "string", default: "center" }, "alpha-threshold": { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) { console.log(usage); process.exit(0); }
  if (positionals.length !== 2) throw new Error(usage);
  const width = Number(values.width), height = Number(values.height);
  dimensions(width, height, "Atlas");
  const crop = values.crop?.split(",").map(Number);
  if (crop) {
    if (crop.length !== 4 || !crop.every(Number.isSafeInteger)) throw new Error("--crop requires X Y W H");
    dimensions(crop[2], crop[3], "Crop");
  }
  if (!["center", "average"].includes(values.sample)) throw new Error("--sample expects center or average");
  const threshold = Number(values["alpha-threshold"]);
  if (values["alpha-threshold"] !== undefined && (!Number.isInteger(threshold) || threshold < 0 || threshold > 255)) {
    throw new Error("--alpha-threshold expects an integer from 0 to 255");
  }
  return { source: positionals[0], destination: positionals[1], width, height, crop, sample: values.sample, threshold };
}

// A box includes source pixels whose centres fall in the target texel. For
// nearest-neighbour sampling or magnification, take just the centre pixel.
function span(index, scale, average, offset) {
  if (average && scale > 1) {
    return [offset + Math.round(index * scale), offset + Math.round((index + 1) * scale)];
  }
  const start = offset + Math.floor((index + 0.5) * scale);
  return [start, start + 1];
}

function resize(image, { width, height, crop, sample, threshold }) {
  const [left, top, w, h] = crop ?? [0, 0, image.width, image.height];
  const average = sample === "average";
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const [y0, y1] = span(y, h / height, average, top);
    for (let x = 0; x < width; x++) {
      const [x0, x1] = span(x, w / width, average, left);
      const dst = 4 * (y * width + x);
      const count = (x1 - x0) * (y1 - y0);
      if (count === 1) {
        if (x0 >= 0 && x0 < image.width && y0 >= 0 && y0 < image.height) {
          const src = 4 * (y0 * image.width + x0);
          image.data.copy(data, dst, src, src + 4);
        }
      } else {
        // Premultiplied sampling prevents invisible RGB from tinting edge pixels.
        // Count the area outside the source as transparent padding.
        let red = 0, green = 0, blue = 0, alpha = 0;
        for (let sy = Math.max(y0, 0); sy < Math.min(y1, image.height); sy++) {
          for (let sx = Math.max(x0, 0); sx < Math.min(x1, image.width); sx++) {
            const src = 4 * (sy * image.width + sx);
            const a = image.data[src + 3];
            red += image.data[src] * a;
            green += image.data[src + 1] * a;
            blue += image.data[src + 2] * a;
            alpha += a;
          }
        }
        if (alpha) {
          data[dst] = Math.round(red / alpha);
          data[dst + 1] = Math.round(green / alpha);
          data[dst + 2] = Math.round(blue / alpha);
          data[dst + 3] = Math.round(alpha / count);
        }
      }
      if (Number.isInteger(threshold)) data[dst + 3] = data[dst + 3] >= threshold ? 255 : 0;
    }
  }
  return { width, height, data };
}

try {
  const opts = parseCLI();
  const image = PNG.sync.read(readFileSync(opts.source));
  const atlas = resize(image, opts);
  mkdirSync(dirname(resolve(opts.destination)), { recursive: true });
  writeFileSync(opts.destination, PNG.sync.write(atlas));
  console.log(`Saved ${opts.destination} (${atlas.width}x${atlas.height})`);
} catch (error) {
  console.error("error:", error.message);
  process.exitCode = 1;
}
