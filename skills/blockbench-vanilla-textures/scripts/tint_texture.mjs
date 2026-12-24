#!/usr/bin/env node
/** Tint, convert or tile PNG and TGA textures. Install pngjs, plus tga-js for TGA input. */
import { readFileSync, writeFileSync } from "node:fs";
import { extname } from "node:path";
import { parseArgs } from "node:util";
import { PNG } from "pngjs";

const usage = `Usage: node tint_texture.mjs <input> <output.png|output.tga> [options]
  --color "#91BD59"     Multiply RGB by a fixed tint, preserving transparency.
  --colormap grass.png  Sample a biome tint using --temperature 0.8 --downfall 0.4.
  --overlay             Treat alpha as a tint mask and make the result opaque.
  --tile 4x3            Repeat the image four columns wide and three rows tall.`;

async function readImage(path) {
  const bytes = readFileSync(path);
  if (extname(path).toLowerCase() !== ".tga") return PNG.sync.read(bytes);
  const { default: TGA } = await import("tga-js").catch(error => {
    if (error.code === "ERR_MODULE_NOT_FOUND") throw new Error("TGA input requires npm install tga-js");
    throw error;
  });
  const tga = new TGA();
  tga.load(bytes);
  const { width, height } = tga.header;
  return tga.getImageData({ width, height, data: Buffer.alloc(width * height * 4) });
}

function writeImage(path, { width, height, data }) {
  const extension = extname(path).toLowerCase();
  if (extension === ".png") return writeFileSync(path, PNG.sync.write({ width, height, data }));
  if (extension !== ".tga") throw new Error("output must be a .png or .tga file");
  // Uncompressed true-colour TGA, top-left origin and eight alpha bits.
  const bytes = Buffer.alloc(18 + data.length);
  bytes[2] = 2;
  bytes.writeUInt16LE(width, 12);
  bytes.writeUInt16LE(height, 14);
  bytes[16] = 32;
  bytes[17] = 0x28;
  for (let i = 0; i < data.length; i += 4) {
    bytes.set([data[i + 2], data[i + 1], data[i], data[i + 3]], 18 + i);
  }
  writeFileSync(path, bytes);
}

function parseColor(value) {
  if (!/^#?[0-9a-f]{6}$/i.test(value)) throw new Error(`expected #RRGGBB, got ${value}`);
  return Buffer.from(value.replace(/^#/, ""), "hex");
}

function biomeValue(text) {
  if (!text.trim() || !Number.isFinite(Number(text))) throw new Error("temperature and downfall must be finite numbers");
  return Math.max(0, Math.min(1, Number(text)));
}

// Match the original nearest-pixel convention, including ties to an even coordinate.
function nearest(x) {
  const lower = Math.floor(x);
  return x - lower === 0.5 ? lower + (lower % 2) : Math.round(x);
}

async function biomeColor({ colormap, temperature, downfall }) {
  const { width, height, data } = await readImage(colormap);
  const t = biomeValue(temperature);
  const x = nearest((1 - t) * (width - 1));
  const y = nearest((1 - biomeValue(downfall) * t) * (height - 1));
  const start = 4 * (x + width * y);
  return data.subarray(start, start + 3);
}

function tint(data, color, overlay) {
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3];
    for (let c = 0; c < 3; c++) {
      const base = data[i + c];
      const tinted = Math.floor(base * color[c] / 255);
      data[i + c] = overlay ? Math.round((tinted * alpha + base * (255 - alpha)) / 255) : tinted;
    }
    if (overlay) data[i + 3] = 255;
  }
}

function tile(image, spec) {
  if (!/^\d+x\d+$/i.test(spec)) throw new Error("--tile expects CxR");
  const [columns, rows] = spec.toLowerCase().split("x").map(Number);
  const width = columns * image.width, height = rows * image.height;
  if (!width || !height || !Number.isSafeInteger(width * height * 4)) throw new Error("--tile expects positive integer dimensions");
  const data = Buffer.alloc(width * height * 4);
  const stride = image.width * 4;
  for (let y = 0; y < height; y++) {
    const offset = (y % image.height) * stride;
    const row = image.data.subarray(offset, offset + stride);
    for (let x = 0; x < columns; x++) data.set(row, y * width * 4 + x * stride);
  }
  return { width, height, data };
}

async function main(argv) {
  // Accept negative biome values as separate arguments before clamping them.
  const args = [];
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (["--temperature", "--downfall"].includes(key) && /^-[.\d]/.test(argv[i + 1])) args.push(key + "=" + argv[++i]);
    else args.push(key);
  }
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: {
      color: { type: "string" }, colormap: { type: "string" }, overlay: { type: "boolean" }, tile: { type: "string" },
      temperature: { type: "string", default: "0.8" }, downfall: { type: "string", default: "0.4" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) return console.log(usage);
  if (positionals.length !== 2) throw new Error(usage);
  const [input, output] = positionals;
  const color = values.colormap ? await biomeColor(values) : values.color != null ? parseColor(values.color) : null;
  if (values.overlay && !color) throw new Error("--overlay needs --color or --colormap");
  const image = await readImage(input);
  if (color) tint(image.data, color, values.overlay);
  const result = values.tile == null ? image : tile(image, values.tile);
  writeImage(output, result);
  console.log(`${output} ${result.width}x${result.height}` + (color ? " tint #" + color.toString("hex") : ""));
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
