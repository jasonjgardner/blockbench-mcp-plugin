#!/usr/bin/env node
// node prep_maps.mjs convert IN.png [IN2.png ...] --out DIR [--size 16] [--flip-green] [--invert]
// node prep_maps.mjs pack-mer --metallic M --emissive E --roughness R --out name_mer.png [--size 16]
// node prep_maps.mjs texture-set --color name --mer name_mer --normal name_normal --out name.texture_set.json
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, parse } from "node:path";
import { parseArgs } from "node:util";
import { PNG } from "pngjs";

const isFile = path => statSync(path, { throwIfNoEntry: false })?.isFile();
const byte = value => Math.min(255, Math.max(0, Math.round(value)));

function load(file) {
  let data = readFileSync(file);
  // pngjs scales the full range of 16-bit samples to 0..255 on decode.
  // The less common SAT formats need ImageMagick only when used.
  const ext = extname(file).slice(1).toLowerCase();
  if (["tga", "tif", "tiff", "jpg", "jpeg"].includes(ext)) {
    const decoded = spawnSync("magick", [ext + ":-", "-depth", "8", "png:-"], {
      input: data, maxBuffer: 512 * 1024 * 1024, windowsHide: true,
    });
    if (decoded.error) throw new Error(`Use PNG or install ImageMagick for ${ext} files. ${decoded.error.message}`);
    if (decoded.status !== 0) throw new Error(decoded.stderr.toString());
    data = decoded.stdout;
  }
  return PNG.sync.read(data);
}

function save(file, image) {
  const colorType = image.alpha ? 6 : image.colorType === 0 ? 0 : 2;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, PNG.sync.write(image, { colorType }));
  return { file, size: [image.width, image.height], mode: { 0: "L", 2: "RGB", 6: "RGBA" }[colorType] };
}

function parseSize(text) {
  if (text === undefined) return null;
  if (!/^\d+(x\d+)?$/i.test(text)) throw new Error("Expected --size N or WxH");
  const [width, height = width] = text.split(/x/i).map(Number);
  if (!width || !height || !Number.isSafeInteger(width * height * 4)) throw new Error(`Invalid size ${text}`);
  return { width, height };
}

const sinc = x => x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);

// Precompute the source texels and normalized filter weights for each output coordinate.
function samples(src, dst, filter) {
  const scale = src / dst;
  const stretch = Math.max(1, scale);
  const radius = filter === "lanczos" ? 3 * stretch : 0.5 * stretch;
  return Array.from({ length: dst }, (_, index) => {
    const center = (index + 0.5) * scale;
    if (filter === "nearest" || src === dst) return [[Math.floor(center), 1]];
    const taps = [];
    let sum = 0;
    const first = Math.max(0, Math.round(center - radius));
    const last = Math.min(src, Math.round(center + radius));
    for (let i = first; i < last; i++) {
      const dx = (i + 0.5 - center) / stretch;
      const weight = filter === "box" ? 1 : sinc(dx) * sinc(dx / 3);
      taps.push([i, weight]);
      sum += weight;
    }
    return taps.map(([i, weight]) => [i, weight / sum]);
  });
}

function resize(image, size, filter) {
  if (!size || (size.width === image.width && size.height === image.height)) return image;
  const { width, height } = size;
  const xs = samples(image.width, width, filter);
  const ys = samples(image.height, height, filter);
  const src = image.data;
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      if (filter === "nearest") {
        const i = (ys[y][0][0] * image.width + xs[x][0][0]) * 4;
        data.set(src.subarray(i, i + 4), offset);
        continue;
      }
      // Premultiply before filtering so transparent gutters do not tint the image.
      let red = 0, green = 0, blue = 0, alpha = 0;
      for (const [sy, wy] of ys[y]) {
        for (const [sx, wx] of xs[x]) {
          const i = (sy * image.width + sx) * 4;
          const weight = src[i + 3] * wy * wx;
          red += src[i] * weight;
          green += src[i + 1] * weight;
          blue += src[i + 2] * weight;
          alpha += weight;
        }
      }
      if (alpha > 0) {
        data[offset] = byte(red / alpha);
        data[offset + 1] = byte(green / alpha);
        data[offset + 2] = byte(blue / alpha);
        data[offset + 3] = byte(alpha);
      }
    }
  }
  return { ...image, width, height, data };
}

function convert(source, options, size) {
  const image = load(source);
  const { data } = image;
  for (let i = 0; i < data.length; i += 4) {
    if (options.invert && data[i + 3] !== 0) {
      for (let c = 0; c < 3; c++) data[i + c] = 255 - data[i + c];
    }
    if (options["flip-green"] && image.colorType !== 0) data[i + 1] = 255 - data[i + 1];
  }
  const file = join(options.out, parse(source).name + options.suffix + ".png");
  return { ...save(file, resize(image, size, options.filter)), source };
}

function packMer(options, size) {
  const sources = [options.metallic ?? "0", options.emissive ?? "0", options.roughness ?? options.glossiness ?? "255"];
  const channels = sources.map(source => {
    if (isFile(source)) return load(source);
    const value = Number(source);
    if (!source.trim() || !(value >= 0 && value <= 255)) throw new Error(`Expected a file or a 0-255 value, got '${source}'`);
    return value;
  });
  const dims = size ?? channels.find(channel => typeof channel !== "number");
  if (!dims) throw new Error("Pass --size when all channels are constants");
  const { width, height } = dims;
  const data = Buffer.alloc(width * height * 4, 255);
  channels.forEach((channel, index) => {
    if (typeof channel !== "number") {
      // Convert to luminance before filtering. A source map's alpha is not a MER channel.
      const src = channel.data;
      for (let i = 0; i < src.length; i += 4) {
        src[i] = byte(0.2126 * src[i] + 0.7152 * src[i + 1] + 0.0722 * src[i + 2]);
        src[i + 3] = 255;
      }
      channel = resize(channel, dims, options.filter).data;
    }
    for (let i = 0; i < data.length; i += 4) {
      const value = typeof channel === "number" ? channel : channel[i];
      data[i + index] = byte(index === 2 && options.glossiness !== undefined ? 255 - value : value);
    }
  });
  return save(options.out, { width, height, data });
}

function textureSet(options) {
  if (!options.color) throw new Error("Missing --color");
  if (options.normal && options.height) throw new Error("Choose either --normal or --height");
  const layers = { color: options.color };
  if (options.mer) layers.metalness_emissive_roughness = options.mer;
  if (options.normal) layers.normal = options.normal;
  if (options.height) layers.heightmap = options.height;
  const doc = { format_version: "1.16.100", "minecraft:texture_set": layers };
  const dir = dirname(options.out);
  mkdirSync(dir, { recursive: true });
  writeFileSync(options.out, JSON.stringify(doc, null, 2) + "\n");
  const missing = Object.values(layers).filter(name => ![".png", ".tga", ".jpg"].some(ext => isFile(join(dir, name + ext))));
  return { file: options.out, texture_set: doc, missing_layer_files: missing };
}

function run(command, args) {
  const string = { type: "string" };
  const flag = { type: "boolean" };
  const scaling = { size: string, filter: { ...string, default: "box" } };
  const options = {
    convert: { ...scaling, "flip-green": flag, invert: flag, suffix: { ...string, default: "" } },
    "pack-mer": { ...scaling, metallic: string, emissive: string, roughness: string, glossiness: string },
    "texture-set": { color: string, mer: string, normal: string, height: string },
  };
  if (!Object.hasOwn(options, command)) throw new Error("Expected convert, pack-mer or texture-set");
  const { values, positionals } = parseArgs({
    args, options: { ...options[command], out: string }, allowPositionals: command === "convert",
  });
  if (!values.out) throw new Error("Missing --out");
  if (command === "texture-set") return [textureSet(values)];
  if (!["box", "nearest", "lanczos"].includes(values.filter)) throw new Error("Expected --filter box, nearest or lanczos");
  const size = parseSize(values.size);
  if (command === "convert") {
    if (!positionals.length) throw new Error("Pass at least one image");
    return positionals.map(input => convert(input, values, size));
  }
  if (values.roughness !== undefined && values.glossiness !== undefined) throw new Error("Choose either --roughness or --glossiness");
  return [packMer(values, size)];
}

try {
  const command = process.argv[2];
  console.log(JSON.stringify({ command, written: run(command, process.argv.slice(3)) }, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
