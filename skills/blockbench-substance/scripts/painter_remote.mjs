#!/usr/bin/env node
// node painter_remote.mjs --ping [--wait 240]
// node painter_remote.mjs --js "alg.version.painter"
// node painter_remote.mjs --python-file painter_new_project.py --result --set MESH=... ...
// Painter runs the supplied source in its own interpreter. Node only talks to /run.json.
import { existsSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

function decode(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export function substitute(source, settings, resultPath) {
  const params = new Map();
  for (const setting of settings) {
    const match = /^([A-Z_][A-Z0-9_]*)=([\s\S]*)$/.exec(setting);
    if (!match) throw new Error(`Expected --set KEY=VALUE, got ${setting}`);
    params.set(match[1], match[2]);
  }
  // Tokens occur inside double-quoted strings in the bundled scripts. Encode as
  // string contents so paths, quotes and newlines cannot change the program.
  return source.replace(/PAINTER_RESULT|\{\{([A-Z_][A-Z0-9_]*)\}\}/g, (token, key) => {
    if (!key && !resultPath) return token;
    if (key && !params.has(key)) throw new Error(`Missing --set for ${key}`);
    const value = key ? params.get(key) : resultPath.replaceAll("\\", "/");
    return JSON.stringify(value).slice(1, -1);
  });
}

async function post(url, kind, source, timeoutMs) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ [kind]: Buffer.from(source, "utf8").toString("base64") }),
    signal: AbortSignal.timeout(timeoutMs),
    redirect: "error",
  });
  const payload = decode(await response.text());
  const ok = response.status === 200 && !(payload && typeof payload === "object" && "error" in payload);
  return { ok, status: response.status, response: payload };
}

async function waitReady(url, waitMs) {
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    try {
      if ((await post(url, "js", "alg.version.painter", Math.min(10_000, deadline - Date.now()))).ok) return;
    } catch {
      // Startup can briefly refuse connections.
    }
    await delay(Math.max(0, Math.min(3_000, deadline - Date.now())));
  }
  throw new Error("Painter did not become ready");
}

async function main() {
  const string = { type: "string" };
  const flag = { type: "boolean" };
  const { values } = parseArgs({ args: process.argv.slice(2), options: {
    ping: flag, js: string, "js-file": string, python: string, "python-file": string, result: flag,
    set: { ...string, multiple: true, default: [] }, host: { ...string, default: "localhost" },
    port: { ...string, default: "60041" }, wait: { ...string, default: "0" }, timeout: { ...string, default: "3600" },
  } });
  const sources = ["ping", "js", "js-file", "python", "python-file"].filter(key => values[key] !== undefined);
  if (sources.length !== 1) throw new Error("Choose one of --ping, --js, --js-file, --python or --python-file");
  const [option] = sources;
  const kind = option.startsWith("python") ? "python" : "js";
  const source = option === "ping" ? "alg.version.painter"
    : option.endsWith("-file") ? readFileSync(values[option], "utf8") : values[option];
  const timeout = Math.round(Number(values.timeout) * 1000);
  const wait = Math.round(Number(values.wait) * 1000);
  if (!(timeout > 0 && timeout <= 2_147_483_647) || !(wait >= 0 && wait <= 2_147_483_647)) {
    throw new Error("Expected positive --timeout and nonnegative --wait in seconds");
  }
  if (values.result && !source.includes("PAINTER_RESULT")) throw new Error("--result requires a PAINTER_RESULT placeholder");
  const url = new URL(`http://${values.host}:${values.port}/run.json`);
  const folder = values.result ? mkdtempSync(join(tmpdir(), "painter-")) : null;
  const resultPath = folder && join(folder, "result.json");
  try {
    const code = substitute(source, values.set, resultPath);
    let report;
    try {
      if (wait) await waitReady(url, wait);
      report = await post(url, kind, code, timeout);
    } catch (error) {
      process.exitCode = 2;
      throw new Error(`Cannot reach Painter (${error.message}). Start it with --enable-remote-scripting.`);
    }
    if (resultPath && existsSync(resultPath)) {
      report.result = decode(readFileSync(resultPath, "utf8"));
      if (report.result?.ok === false) report.ok = false;
    } else if (resultPath && report.ok) {
      throw new Error("Painter returned no result file. Run this command on the Painter machine.");
    }
    if (!report.ok) process.exitCode = 1;
    return report;
  } finally {
    if (resultPath && existsSync(resultPath)) unlinkSync(resultPath);
    if (folder) rmdirSync(folder);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(await main(), null, 2));
  } catch (error) {
    console.log(JSON.stringify({ ok: false, error: error.message }));
    process.exitCode ||= 1;
  }
}
