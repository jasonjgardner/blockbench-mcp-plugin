#!/usr/bin/env node
// node sat_render.mjs material.sbsar --out DIR [--size 16x32] [--set Name=value ...]
import { spawnSync } from "node:child_process";
import { mkdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { defaultRoots, locate } from "./sat_locate.mjs";

export function log2Size(value) {
  const dimensions = value.split(/x/i);
  if (dimensions.length === 1) dimensions.push(dimensions[0]);
  if (dimensions.length !== 2 || dimensions.some(d => !/^\d+$/.test(d) || !Number.isInteger(Math.log2(Number(d))))) {
    throw new Error("--size requires powers of two, e.g. 16 or 16x32");
  }
  return dimensions.map(Number).map(Math.log2).join(",");
}

export function parseInfo(stdout) {
  const graphs = [];
  for (const line of stdout.split(/\r?\n/)) {
    const [kind, id, ...values] = line.trim().split(/\s+/);
    if (!id) continue;
    if (kind === "GRAPH-URL") graphs.push({ graph: id, inputs: Object.create(null), outputs: Object.create(null) });
    const current = graphs.at(-1);
    if (!current) continue;
    if (kind === "INPUT") current.inputs[id] = values[0];
    if (kind === "OUTPUT") current.outputs[id] = values;
  }
  return graphs;
}

export function extractReport(stdout) {
  // The report is an array surrounded by GPU log lines that also begin with "[".
  const report = stdout.match(/^[ \t]*\[[ \t]*\r?\n[\s\S]*^[ \t]*\][ \t]*\r?$/m);
  return report ? JSON.parse(report[0]) : [];
}

function execute(exe, args) {
  const result = spawnSync(exe, args, { encoding: "utf8", windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.signal) throw new Error(`sbsrender stopped with ${result.signal}`);
  return result;
}

function assignment(value) {
  if (!/^[^=@]+=/.test(value)) throw new Error(`Expected ID=VALUE, got ${value}`);
  return value.replace("=", "@");
}

function main() {
  const string = { type: "string" };
  const repeated = { ...string, multiple: true, default: [] };
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: string, size: { ...string, default: "512" }, seed: string, set: repeated, entry: repeated,
      "normal-format": string, graph: string, output: repeated, preset: string, sbsrender: string,
      name: { ...string, default: "{inputName}_{outputNodeName}" }, format: { ...string, default: "png" },
      "bit-depth": { ...string, default: "8" }, "dry-run": { type: "boolean" },
    },
  });
  const [input] = positionals;
  if (positionals.length !== 1 || !values.out) throw new Error("Expected a .sbsar and --out DIR");
  if (!statSync(input, { throwIfNoEntry: false })?.isFile()) throw new Error(`${input} not found`);
  const exe = values.sbsrender ? resolve(values.sbsrender) : locate("sbsrender", defaultRoots());
  if (!exe) throw new Error("sbsrender not found. Pass --sbsrender or run sat_locate.mjs.");
  const info = execute(exe, ["info", input]);
  const graphs = parseInfo(info.stdout);
  if (info.status || !graphs.length) throw new Error(`sbsrender info failed\n${info.stderr.slice(-2000)}`);
  const graph = values.graph ? graphs.find(g => g.graph === values.graph) : graphs[0];
  if (!graph) throw new Error(`Unknown graph ${values.graph}`);

  const warnings = [];
  const params = [`$outputsize@${log2Size(values.size)}`];
  if (values.seed !== undefined) {
    if (!/^-?\d+$/.test(values.seed)) throw new Error("--seed requires an integer");
    params.push(`$randomseed@${values.seed}`);
  }
  const normal = values["normal-format"];
  if (normal !== undefined) {
    if (!["directx", "opengl"].includes(normal)) throw new Error("--normal-format requires directx or opengl");
    if ("$normalformat" in graph.inputs) params.push(`$normalformat@${normal === "directx" ? 0 : 1}`);
    else warnings.push(`--normal-format ignored. ${graph.graph} does not expose $normalformat.`);
  }
  params.push(...values.set.map(assignment));
  const entries = values.entry.map(assignment);
  for (const parameter of [...params, ...entries]) {
    const [id] = parameter.split("@");
    if (!(id in graph.inputs) && !(id in graph.outputs)) {
      warnings.push(`'${id}' is not an input of ${graph.graph}. sbsrender will ignore it.`);
    }
  }

  const args = [
    "render", "--input", input, "--output-path", values.out, "--output-name", values.name,
    "--output-format", values.format, "--output-bit-depth", values["bit-depth"],
  ];
  if (values.graph) args.push("--input-graph", values.graph);
  for (const output of values.output) args.push("--input-graph-output", output);
  if (values.preset) args.push("--use-preset", values.preset);
  for (const param of params) args.push("--set-value", param);
  for (const entry of entries) args.push("--set-entry", entry);
  if (values["dry-run"]) return { command: [exe, ...args], warnings };

  // sbsrender fails with code 47 for missing output directories.
  mkdirSync(values.out, { recursive: true });
  const run = execute(exe, args);
  process.exitCode = run.status;
  return {
    exit_code: run.status,
    graph: graph.graph,
    inputs: graph.inputs,
    outputs: extractReport(run.stdout).flatMap(g => (g.outputs ?? []).map(output => ({
      identifier: output.identifier, usages: output.usages ?? [], file: output.value,
    }))),
    warnings,
    errors: (run.stdout + "\n" + run.stderr).split(/\r?\n/).filter(line => line.includes("[ERROR]")),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(main(), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
