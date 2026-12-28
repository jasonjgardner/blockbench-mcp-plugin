import { expect, test } from "bun:test";
import { importModel } from "./import-model";

const cube = { uuid: "cube", from: [0, 0, 0], to: [2, 1, 1] };
const triangle = {
  type: "mesh",
  origin: [5, 0, 0],
  vertices: { a: [0, 0, 0], b: [1, 0, 0], c: [0, 1, 0] },
  faces: { front: { vertices: ["a", "b", "c"], texture: 0, uv: { a: [0, 0], b: [4, 0], c: [0, 4] } } },
};
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGElEQVR4nGP4FchJEmIY1TAaSpzDNmkAALKXVBD9nL40AAAAAElFTkSuQmCC";
const preview = (doc: object) => importModel(JSON.stringify({ ai_used: true, ...doc }));

test("comparison requires a top-level boolean AI disclosure, even with client names", () => {
  for (const ai_used of [false, undefined, null, 1, "true", "false"]) {
    expect(() => preview({ elements: [cube], ai_used, ai_agents: "Client", meta: { ai_used: true } }))
      .toThrow("ai_used");
  }
});

test("comparison credits distinct project agents in order and sanitizes each name", () => {
  const ai_agents = "  First Client , , Second\u0000 Client, First Client, " + "X".repeat(70);
  expect(preview({ elements: [cube], ai_agents }).agents).toBe("First Client, Second Client, " + "X".repeat(64));
});

test("disclosed projects without usable client names do not infer them from other fields", () => {
  for (const ai_agents of [undefined, null, false, ["Agent"], {}, " , \u0000, "]) {
    expect(preview({ elements: [cube], ai_agents, name: "Project" }).agents).toBe("Unknown MCP client");
  }
});

test("a plain cube is centered on the viewer pivot with outward normals", () => {
  const { cubes, meshes, vertices, indices } = preview({ elements: [cube] });
  expect([cubes, meshes, indices.length]).toEqual([1, 0, 36]);
  expect([...vertices.slice(0, 6)]).toEqual([-5.25, 2.625, 3.625, 0, 0, 1]);
  for (let i = 0; i < vertices.length; i += 12) {
    const [x, y, z, nx, ny, nz] = vertices.slice(i, i + 6);
    expect(nx * x + ny * y + nz * (z - 1)).toBeGreaterThan(0);
    expect(vertices[i + 9]).toBe(0);
  }
});

test("group transformations use either inline or top-level definitions and hide invisible children", () => {
  const group = { uuid: "root", rotation: [0, 0, 90] };
  const children = ["cube", { uuid: "hidden", visibility: false, children: ["other"] }];
  const elements = [cube, { ...cube, uuid: "other" }];
  const inline = preview({ elements, outliner: [{ ...group, children }] });
  const linked = preview({ elements, groups: [group], outliner: [{ uuid: "root", children }] });
  expect(inline.cubes).toBe(1);
  expect(linked.vertices).toEqual(inline.vertices);
  expect(linked.vertices[0]).toBeCloseTo(-2.625);
  expect(linked.vertices[1]).toBeCloseTo(-5.25);
});

test("mesh coordinates are relative to origin and UVs use texture resolution", () => {
  const { vertices, textures, meshes } = preview({
    elements: [triangle, cube],
    textures: [{ source: png, uv_width: 8, uv_height: 16 }],
  });
  expect(meshes).toBe(1);
  expect(textures).toEqual([png]);
  expect(vertices[0]).toBeCloseTo(3.5);
  expect([...vertices.slice(21, 24)]).toEqual([8, .5, 0]);
  expect([...vertices.slice(33, 36)]).toEqual([8, 0, .25]);
});

test("embedded images keep their remapped indices and external references are ignored", () => {
  const { textures, vertices } = preview({
    textures: [{ source: "https://example.org/ignore.png" }, { uuid: "ink", source: png }],
    elements: [{ ...cube, faces: {
      south: { texture: "ink", rotation: 90, uv: [0, 0, 8, 4] },
      north: { texture: 0 }, east: { texture: 1 },
    } }],
  });
  expect(textures).toEqual([png]);
  expect([...vertices.slice(9, 12)]).toEqual([8, 0, .25]);
  expect(vertices[4 * 12 + 9]).toBe(0);
  expect(vertices[8 * 12 + 9]).toBe(8);
});

test("malformed, empty and excessive projects return an actionable error", () => {
  expect(() => importModel("invalid")).toThrow("uncompressed");
  expect(() => preview({})).toThrow("elements");
  expect(() => preview({ elements: [{ ...cube, visibility: false }] })).toThrow("No visible");
  expect(() => preview({ elements: [{ ...triangle, vertices: {} }] })).toThrow("Missing mesh vertex");
  expect(() => preview({ elements: [{ ...cube, to: [0, "bad", 0] }] })).toThrow("coordinates");
  expect(() => preview({ elements: Array(8193).fill(cube) })).toThrow("8,192");
  expect(() => preview({ elements: [cube], textures: Array(33).fill({ source: png }) })).toThrow("32 embedded");
});

test("the downloadable M-35 loads with its embedded materials", async () => {
  const model = importModel(await Bun.file(`${import.meta.dir}/../../docs/media/camera.bbmodel`).text());
  expect(model.agents).toBe("headless-call");
  expect([model.cubes, model.meshes]).toEqual([97, 70]);
  expect(model.textures.length).toBeGreaterThan(0);
  expect(model.vertices.every(Number.isFinite)).toBeTrue();
  expect(model.indices.every(i => i < model.vertices.length / 12)).toBeTrue();
});
