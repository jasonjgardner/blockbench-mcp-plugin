#!/usr/bin/env node
// node sat_locate.mjs [--root DIR ...] — check PATH, then extra roots, then Adobe defaults.
import { spawnSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const tools = ["sbsrender", "sbscooker", "sbsupdater", "sbsmutator", "substance3d_baker", "sbsbaker"];
const painterNames = {
  win32: ["Adobe Substance 3D Painter.exe"],
  darwin: ["Adobe Substance 3D Painter.app/Contents/MacOS/Adobe Substance 3D Painter"],
  linux: ["Adobe Substance 3D Painter", "substance3dpainter"],
};

export function defaultRoots() {
  if (process.platform === "win32") {
    return [
      "Adobe/Adobe Substance 3D Designer",
      "Adobe/Adobe Substance 3D Painter",
      "Adobe/Substance Automation Toolkit",
      "Allegorithmic/Substance Automation Toolkit",
      "Allegorithmic/Substance Designer",
      "Allegorithmic/Substance Painter",
    ].map(folder => join(process.env.ProgramFiles || "C:\\Program Files", folder));
  }
  if (process.platform === "darwin") {
    return ["/Applications/Adobe Substance 3D Designer.app/Contents/MacOS", "/Applications", "/Applications/Substance Automation Toolkit"];
  }
  return ["/opt/Adobe/Adobe_Substance_3D_Designer", "/opt/Adobe/Adobe_Substance_3D_Painter", "/opt/Allegorithmic/Substance_Automation_Toolkit"];
}

export function locate(tool, roots, platform = process.platform, paths = (process.env.PATH || "").split(delimiter)) {
  const names = tool === "painter" ? painterNames[platform] ?? [] : [platform === "win32" ? tool + ".exe" : tool];
  for (const name of names) {
    for (const directory of paths.filter(Boolean)) {
      const file = resolve(directory, basename(name));
      try {
        accessSync(file, constants.X_OK);
        if (statSync(file).isFile()) return file;
      } catch {
        // Ignore PATH entries we cannot execute.
      }
    }
  }
  for (const root of roots) {
    for (const name of names) {
      const file = resolve(root, name);
      if (statSync(file, { throwIfNoEntry: false })?.isFile()) return file;
    }
  }
  return null;
}

function describe(tool, roots) {
  const path = locate(tool, roots);
  if (!path) return { path, version: null };
  const run = spawnSync(path, ["--version"], { encoding: "utf8", timeout: 30_000, windowsHide: true });
  const version = (run.stdout + "\n" + run.stderr).split(/\r?\n/).find(line => /version/i.test(line))?.trim();
  return { path, version: run.error ? null : version ?? null };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { root: { type: "string", multiple: true, default: [] } } });
  const roots = [...values.root, ...defaultRoots()];
  const found = Object.fromEntries(tools.map(tool => [tool, describe(tool, roots)]));
  // Never probe Painter with --help or --version. Either starts the full application.
  const path = locate("painter", roots);
  const docs = path && join(dirname(path), "resources/python-doc/index.html");
  const notes = [];
  if (!found.sbsmutator.path) notes.push("sbsmutator needs the standalone Substance Automation Toolkit");
  if (!found.substance3d_baker.path) notes.push("Older installs ship sbsbaker with different subcommands");
  if (!found.sbsrender.path) notes.push("No sbsrender found. Install Substance 3D Designer or the Automation Toolkit.");
  console.log(JSON.stringify({
    platform: { win32: "Windows", darwin: "Darwin", linux: "Linux" }[process.platform] ?? process.platform,
    tools: found,
    painter: { path, python_docs: docs && statSync(docs, { throwIfNoEntry: false })?.isFile() ? docs : null },
    notes,
  }, null, 2));
}
