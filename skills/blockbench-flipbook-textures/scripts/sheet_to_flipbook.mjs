#!/usr/bin/env node
/** Repack measured PNG cells into a vertical RGBA strip. Requires Node 22.2+ and pngjs. */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { crc32 } from "node:zlib";
import { PNG } from "pngjs";

const usage = `node sheet_to_flipbook.mjs source.png strip.png --frame-width W --frame-height H
  (--grid C R [--crop X Y W H] [--gap X Y] | --rects cells.json)
  [--count N | --indices 0,1,2,1] [--resample nearest|lanczos] [--alpha-threshold 0..255]
  [--ticks-per-frame N] [--preview loop.apng] [--overwrite]`;
const maxPixels = 89_478_485;

function positive(value, flag) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error(flag + " must be a positive integer");
  return n;
}

function parseCLI() {
  // Keep the existing space-separated multi-value flags, including signed coordinates.
  const args = process.argv.slice(2);
  const arity = new Map([["--grid", 2], ["--crop", 4], ["--gap", 2]]);
  for (let i = 0; i < args.length; i++) {
    const count = arity.get(args[i]);
    if (!count) continue;
    const parts = args.splice(i + 1, count);
    if (parts.length !== count || parts.some(part => !/^-?\d+$/.test(part))) {
      throw new Error(args[i] + " requires " + count + " integers");
    }
    args[i] += "=" + parts.join(",");
  }
  const { positionals, values } = parseArgs({
    args, allowPositionals: true,
    options: {
      grid: { type: "string" }, rects: { type: "string" }, gap: { type: "string" }, crop: { type: "string" },
      count: { type: "string" }, indices: { type: "string" }, resample: { type: "string", default: "nearest" },
      "frame-width": { type: "string" }, "frame-height": { type: "string" },
      "ticks-per-frame": { type: "string", default: "2" }, "alpha-threshold": { type: "string" },
      preview: { type: "string" }, overwrite: { type: "boolean" }, help: { type: "boolean" },
    },
  });
  if (values.help) { console.log(usage); process.exit(0); }
  if (positionals.length !== 2 || !!values.grid === !!values.rects) throw new Error(usage);
  if (values.count !== undefined && values.indices !== undefined) throw new Error("--indices not allowed with argument --count");
  if (!["nearest", "lanczos"].includes(values.resample)) throw new Error("Use --resample nearest or lanczos");
  const threshold = Number(values["alpha-threshold"]);
  if (values["alpha-threshold"] !== undefined && (!Number.isInteger(threshold) || threshold < 0 || threshold > 255)) {
    throw new Error("--alpha-threshold must be an integer from 0 to 255");
  }
  const [source, output] = positionals.map(path => resolve(path));
  const preview = values.preview && resolve(values.preview);
  const ticks = positive(values["ticks-per-frame"], "--ticks-per-frame");
  if (preview && ticks > 65535) throw new Error("APNG timing exceeds 65535 ticks per frame");
  return { ...values, source, output, preview, ticks, threshold,
    width: positive(values["frame-width"], "--frame-width"), height: positive(values["frame-height"], "--frame-height") };
}

function validatePaths(opts) {
  if (extname(opts.output).toLowerCase() !== ".png") throw new Error("Use .png for the flipbook output");
  if (opts.preview && extname(opts.preview).toLowerCase() !== ".apng") throw new Error("Use .apng for the preview");
  const inputs = [opts.source, opts.rects].filter(Boolean).map(path => statSync(path));
  for (const path of [opts.output, opts.preview].filter(Boolean)) {
    if (!existsSync(path)) continue;
    const file = statSync(path);
    if (!file.isFile()) throw new Error("Output paths must be files");
    if (inputs.some(input => input.dev === file.dev && input.ino === file.ino)) {
      throw new Error("Source, rectangle manifest, output and preview must have distinct paths");
    }
    if (!opts.overwrite) throw new Error("Output already exists, use --overwrite to replace " + path);
    inputs.push(file);
  }
}

function layout(source, opts) {
  function check(rect) {
    if (!Array.isArray(rect) || rect.length !== 4 || !rect.every(Number.isSafeInteger)) {
      throw new Error("Each rectangle must contain four integers [x, y, width, height]");
    }
    const [x, y, w, h] = rect;
    if (x < 0 || y < 0 || w <= 0 || h <= 0) throw new Error("Use nonnegative origins and positive dimensions");
    if (x + w > source.width || y + h > source.height) throw new Error("Rectangle exceeds source image");
    return rect;
  }
  if (opts.rects) {
    if (opts.crop || opts.gap) throw new Error("--crop and --gap apply only to --grid");
    const rects = JSON.parse(readFileSync(opts.rects, "utf8").replace(/^\uFEFF/, ""));
    if (!Array.isArray(rects) || !rects.length) throw new Error("--rects needs a nonempty array");
    for (const rect of rects) {
      const [, , w, h] = check(rect);
      if (w !== rects[0][2] || h !== rects[0][3]) throw new Error("All frames must have the same dimensions");
    }
    return { length: rects.length, at: i => rects[i] };
  }
  const [cols, rows] = opts.grid.split(",").map(n => positive(n, "--grid"));
  const [x, y, w, h] = check(opts.crop?.split(",").map(Number) ?? [0, 0, source.width, source.height]);
  const [gx, gy] = opts.gap?.split(",").map(Number) ?? [0, 0];
  if (gx < 0 || gy < 0) throw new Error("Grid gaps must be nonnegative");
  const cw = (w - (cols - 1) * gx) / cols, ch = (h - (rows - 1) * gy) / rows;
  if (cw <= 0 || ch <= 0 || !Number.isInteger(cw) || !Number.isInteger(ch)) {
    throw new Error("Grid must divide into whole pixels. Measure --crop and --gap or use --rects");
  }
  return { length: cols * rows, at: i => [x + (i % cols) * (cw + gx), y + Math.floor(i / cols) * (ch + gy), cw, ch] };
}

// Limit filter support to a single cell. Premultiply while filtering to avoid colored fringes.
function taps(size, target, lanczos) {
  const scale = size / target, radius = Math.max(1, scale);
  const sinc = x => x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
  return Array.from({ length: target }, (_, i) => {
    const center = (i + 0.5) * scale;
    if (!lanczos || scale === 1) return [[Math.floor(center), 1]];
    const samples = [];
    for (let j = Math.max(0, Math.ceil(center - 0.5 - 3 * radius)); j < Math.min(size, center - 0.5 + 3 * radius); j++) {
      const d = (j + 0.5 - center) / radius;
      samples.push([j, sinc(d) * sinc(d / 3)]);
    }
    return samples;
  });
}

function drawFrame(source, [left, top], frame, xs, ys, threshold) {
  const byte = n => Math.max(0, Math.min(255, Math.round(n)));
  let dst = 0;
  for (const row of ys) for (const col of xs) {
    if (row.length === 1 && col.length === 1) {
      const pos = 4 * ((top + row[0][0]) * source.width + left + col[0][0]);
      frame.writeUInt32LE(source.data.readUInt32LE(pos), dst);
    } else {
      let r = 0, g = 0, b = 0, a = 0, weight = 0;
      for (const [y, wy] of row) for (const [x, wx] of col) {
        const pos = 4 * ((top + y) * source.width + left + x);
        const w = wx * wy, alpha = w * source.data[pos + 3];
        weight += w;
        a += alpha;
        r += source.data[pos] * alpha;
        g += source.data[pos + 1] * alpha;
        b += source.data[pos + 2] * alpha;
      }
      frame.set(a > 0 ? [byte(r / a), byte(g / a), byte(b / a), byte(a / weight)] : [0, 0, 0, 0], dst);
    }
    if (Number.isInteger(threshold)) frame[dst + 3] = frame[dst + 3] >= threshold ? 255 : 0;
    dst += 4;
  }
}

function* chunks(bytes) {
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const end = offset + 12 + bytes.readUInt32BE(offset);
    if (end > bytes.length) throw new Error("Truncated PNG chunk");
    yield { type: bytes.toString("ascii", offset + 4, offset + 8), data: bytes.subarray(offset + 8, end - 4) };
    offset = end;
  }
}

function chunk(type, data) {
  const buf = Buffer.alloc(data.length + 12);
  buf.writeUInt32BE(data.length);
  buf.write(type, 4);
  data.copy(buf, 8);
  buf.writeUInt32BE(crc32(buf.subarray(4, -4)), buf.length - 4);
  return buf;
}

// Reuse pngjs's compressed frame data. Every frame replaces the full canvas, including its alpha.
function previewPNG(strip, { width, height, ticks }) {
  const count = strip.height / height, stride = width * height * 4;
  const animation = Buffer.alloc(8);
  animation.writeUInt32BE(count); // zero plays means loop forever
  const parts = [];
  let seq = 0;
  for (let i = 0; i < count; i++) {
    const png = PNG.sync.write({ width, height, data: strip.data.subarray(i * stride, (i + 1) * stride) });
    if (i === 0) parts.push(png.subarray(0, 33), chunk("acTL", animation));
    const control = Buffer.alloc(26);
    control.writeUInt32BE(seq++);
    control.writeUInt32BE(width, 4);
    control.writeUInt32BE(height, 8);
    control.writeUInt16BE(ticks, 20);
    control.writeUInt16BE(20, 22);
    parts.push(chunk("fcTL", control));
    for (const { type, data } of chunks(png)) {
      if (type !== "IDAT") continue;
      if (i === 0) parts.push(chunk("IDAT", data));
      else {
        const number = Buffer.alloc(4);
        number.writeUInt32BE(seq++);
        parts.push(chunk("fdAT", Buffer.concat([number, data])));
      }
    }
  }
  parts.push(chunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(parts);
}

function convert(opts) {
  validatePaths(opts);
  const raw = readFileSync(opts.source);
  if (raw.length < 33 || raw.toString("ascii", 1, 4) !== "PNG") throw new Error("Expected a PNG sprite sheet");
  if (raw.readUInt32BE(16) * raw.readUInt32BE(20) > maxPixels) throw new Error("Source exceeds pixel safety limit");
  for (const { type } of chunks(raw)) if (type === "acTL") throw new Error("Expected a static sprite sheet");
  const source = PNG.sync.read(raw);
  const cells = layout(source, opts);
  const indices = opts.indices?.split(",").map(part => {
    if (!/^\d+$/.test(part.trim()) || Number(part) >= cells.length) throw new Error("Index outside the sheet");
    return Number(part);
  });
  const count = indices?.length ?? positive(opts.count ?? cells.length, "--count");
  if (!indices && count > cells.length) throw new Error("--count exceeds the number of source cells");
  const { width, height, ticks, resample } = opts;
  if (width * height * count > maxPixels) throw new Error("Output exceeds pixel safety limit");
  const [, , w, h] = cells.at(0);
  if (w * height !== h * width) throw new Error("Source and target aspect ratios differ");
  const xs = taps(w, width, resample === "lanczos"), ys = taps(h, height, resample === "lanczos");
  const order = indices ?? Array.from({ length: count }, (_, i) => i);
  const rects = order.map(cells.at);
  const strip = new PNG({ width, height: height * count });
  const stride = width * height * 4;
  rects.forEach((rect, i) => drawFrame(source, rect, strip.data.subarray(i * stride, (i + 1) * stride), xs, ys, opts.threshold));
  let min = 255, max = 0;
  for (let i = 3; i < strip.data.length; i += 4) {
    min = Math.min(min, strip.data[i]);
    max = Math.max(max, strip.data[i]);
  }
  function save(path, bytes) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes, { flag: opts.overwrite ? "w" : "wx" });
  }
  save(opts.output, PNG.sync.write(strip));
  if (opts.preview) save(opts.preview, previewPNG(strip, opts));
  return {
    source: opts.source, source_size: [source.width, source.height], output: opts.output,
    output_size: [width, strip.height], frame_size: [width, height], frame_count: count,
    source_indices: order, source_rectangles: rects, resample, alpha_extrema: [min, max],
    ticks_per_frame: ticks, fps: 20 / ticks, duration_seconds: count * ticks / 20, runtime_metadata_written: false,
  };
}

try {
  console.log(JSON.stringify(convert(parseCLI()), null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
