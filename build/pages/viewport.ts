type Vec3 = [number, number, number];

export interface ExampleModel {
  cameraMarkings?: boolean;
  pose?: Pose;
  materials: Record<string, string>;
  parts: {
    group: string;
    name: string;
    shape: "box" | "cylinder";
    axis?: "x" | "y" | "z";
    position: Vec3;
    size: Vec3;
    rotation?: Vec3;
    material: string;
    bevel: number;
  }[];
}

export interface TexturedMesh {
  vertices: Float32Array;
  indices: Uint32Array;
  atlas: HTMLCanvasElement;
  pose?: Pose;
}

export interface Pose {
  yaw: number;
  pitch: number;
  scale: number;
}

export interface Viewport {
  setStep(step: number): void;
  setFinish(hex: string): void;
  setPose(pose: Pose): void;
  rotate(x: number, y: number): void;
  reset(): void;
  zoom(factor: number): void;
  destroy(): void;
}

// The same controls work with a single tap, a mouse or a keyboard.
export function bindControls(controls: HTMLElement, current: () => Viewport | undefined, signal?: AbortSignal): void {
  const menu = controls.querySelector("details")!;
  menu.open = false;
  function dismiss(event: Event): void {
    if (menu.open && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
  }
  document.addEventListener("click", dismiss, { signal });
  document.addEventListener("focusin", dismiss, { signal });
  controls.addEventListener("click", event => {
    const button = event.target instanceof Element && event.target.closest("button");
    const view = current();
    if (!view || !button) return;
    const { orbit, zoom } = button.dataset;
    if (orbit) {
      const x = orbit === "left" ? -.3 : orbit === "right" ? .3 : 0;
      const y = orbit === "up" ? -.3 : orbit === "down" ? .3 : 0;
      view.rotate(x, y);
    } else if (zoom) view.zoom(Number(zoom));
    else if (button.hasAttribute("data-reset")) view.reset();
  }, { signal });
  menu.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !menu.open) return;
    event.preventDefault();
    menu.open = false;
    menu.querySelector("summary")!.focus();
  }, { signal });
}

function rgb(hex: string): Vec3 {
  const n = parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255].map(c => c / 255) as Vec3;
}

// Use one mipmapped alpha mask for the same markings as the studio model.
function markings(camera: boolean): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  if (!camera) {
    canvas.width = canvas.height = 1;
    return canvas;
  }
  canvas.width = 1024;
  canvas.height = 512;
  const ctx = canvas.getContext("2d")!;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = "bold 37px Arial";
  ctx.fillText("M-35", 119, 60);
  ctx.font = "bold 14px Arial";
  ctx.fillText("AUTO", 912, 247);
  ctx.font = "11px monospace";
  ctx.fillText("35 / 2.0", 912, 267);
  ctx.translate(512, 256);
  ctx.font = "bold 17px Arial";
  for (const [text, angle] of [["MCP   OPTICS", -42], ["1:2.0   /   35mm", 44], ["ø50", 132], ["00192", 203]] as const) {
    Array.from(text).forEach((letter, i) => {
      ctx.save();
      ctx.rotate((angle + (i - (text.length - 1) / 2) * 5.4) * Math.PI / 180);
      ctx.fillText(letter, 0, -217);
      ctx.restore();
    });
  }
  return canvas;
}

// Each stage is a prefix of a single indexed mesh. Swapping finishes only
// changes one uniform, so neither operation needs to rebuild the geometry.
function mesh(model: ExampleModel) {
  const vertices: number[] = [], indices: number[] = [], counts: number[] = [];
  const stride = 12;
  const stage = (group: string) => group === "Body" ? 1 : group === "Lens" ? 2 : 3;
  for (const part of model.parts.toSorted((a, b) => stage(a.group) - stage(b.group))) {
    const { group, size, rotation = [0, 0, 0], position, material } = part;
    const color = rgb(model.materials[material]);
    const optics = model.cameraMarkings && ["Glass", "Inner glass", "Inner element", "Iris"].includes(part.name);
    const kind = optics ? 6 : model.cameraMarkings && part.name === "Lens bezel" ? 7 :
      ["paint", "alloy", "steel", "rubber", "glass"].indexOf(material) + 1;
    const [sx, sy, sz] = rotation.map(a => Math.sin(a * Math.PI / 180));
    const [cx, cy, cz] = rotation.map(a => Math.cos(a * Math.PI / 180));
    const rotate = ([x, y, z]: Vec3, [a, b, c]: Vec3): void => {
      [y, z] = [cx * y - sx * z, sx * y + cx * z];
      [x, z] = [cy * x + sy * z, cy * z - sy * x];
      vertices.push(a + cz * x - sz * y, b + sz * x + cz * y, c + z);
    };
    const half = size.map(n => n * .5);
    const bevel = Math.min(part.bevel, ...half);
    const steps = bevel > .1 ? 3 : bevel > .015 ? 2 : 1;
    const vertex = (p: Vec3, n: Vec3, u = 0, v = 0): void => {
      rotate(p, position);
      rotate(n, [0, 0, 0]);
      vertices.push(...color, kind, u, v);
    };
    const grid = (width: number, height: number, emit: (i: number, j: number) => void): void => {
      for (let j = 0; j <= height; j++) {
        for (let i = 0; i <= width; i++) {
          const k = vertices.length / stride;
          if (i && j) indices.push(k - width - 2, k - width - 1, k, k, k - 1, k - width - 2);
          emit(i, j);
        }
      }
    };
    if (part.shape === "box") {
      // Round each edge by projecting its strip onto the inset box's sphere.
      const end = bevel ? 2 * steps + 1 : 1;
      function edge(i: number, h: number): number {
        const offset = h - bevel * Math.min(i, end - i) / steps;
        return i < end / 2 ? -offset : offset;
      }
      for (let axis = 0; axis < 3; axis++) {
        const u = (axis + 1) % 3, v = (axis + 2) % 3;
        for (const side of [-1, 1]) grid(end, end, (i, j) => {
          const p: Vec3 = [0, 0, 0], n: Vec3 = [0, 0, 0];
          p[axis] = side * half[axis];
          p[u] = side * edge(i, half[u]);
          p[v] = edge(j, half[v]);
          n[axis] = side;
          if (bevel) {
            for (const k of [u, v]) {
              n[k] = Math.sign(p[k]) * Math.max(0, Math.abs(p[k]) - half[k] + bevel) / bevel;
            }
            const length = Math.hypot(...n);
            for (let k = 0; k < 3; k++) {
              p[k] += bevel * (n[k] / length - n[k]);
              n[k] /= length;
            }
          }
          vertex(p, n, (p[0] + position[0]) / 14, (p[1] + position[1]) / 8);
        });
      }
    } else {
      const axis = "xyz".indexOf(part.axis ?? "z"), u = (axis + 1) % 3, v = (axis + 2) % 3;
      const teeth = !model.cameraMarkings ? 0 : part.name === "Wind dial" ? 68 : part.name === "Focus grip" ? 160 : 0;
      const segments = teeth * 4 || Math.min(96, Math.max(16, Math.ceil(34 * half[u])));
      const end = 2 * steps + 3;
      grid(segments, end, (i, j) => {
        const p: Vec3 = [0, 0, 0], n: Vec3 = [0, 0, 0];
        const angle = i * Math.PI * 2 / segments;
        const row = Math.min(j, end - j);
        const arc = Math.min(steps, steps + 1 - row) * Math.PI / (2 * steps);
        const side = j < end / 2 ? -1 : 1;
        p[axis] = side * (half[axis] - bevel + bevel * Math.sin(arc));
        n[axis] = side * Math.sin(arc);
        const ridge = teeth && row > 1 ? Math.sin(teeth * angle) : 0;
        for (const k of [u, v]) {
          const radial = k === u ? Math.cos(angle) : Math.sin(angle);
          p[k] = row ? radial * (half[k] - bevel + bevel * Math.cos(arc) + ridge * .018) : 0;
          n[k] = row ? radial * Math.cos(arc) : 0;
        }
        if (teeth && row > 1) {
          const slope = .42 * Math.cos(teeth * angle);
          n[u] += slope * Math.sin(angle);
          n[v] -= slope * Math.cos(angle);
        }
        vertex(p, n, p[u] / (optics ? 1.82 : half[u]), p[v] / (optics ? 1.82 : half[v]));
      });
    }
    counts[stage(group)] = indices.length;
  }
  counts[3] = indices.length;
  return { vertices: new Float32Array(vertices), indices: new Uint32Array(indices), counts, stride };
}

const vertexShader = `#version 300 es
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
layout(location=2) in vec4 surface;
layout(location=3) in vec2 lens;
uniform mat3 view;
uniform vec2 resolution;
uniform float focal;
out vec3 P, N;
out vec2 uv;
flat out vec4 material;
void main(){
  P = view * (position - vec3(0.,0.,1.)) - vec3(0.,0.,32.);
  N = view * normal;
  uv = lens;
  material = surface;
  gl_Position = vec4(P.xy * 2. * focal / resolution, -2. * P.z - 48., -P.z);
}`;

const fragmentShader = `#version 300 es
precision highp float;
uniform highp sampler2D depths;
uniform sampler2D ink;
uniform mat3 view;
uniform bool depthPass;
uniform vec2 resolution;
uniform float focal;
uniform vec3 paint;
in vec3 P, N;
in vec2 uv;
flat in vec4 material;
out vec4 color;

// Reconstruct neighboring view-space points from the depth prepass.
float contact(vec3 n){
  float seed = 6.28 * fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(.06711, .00584))));
  vec2 ray = vec2(cos(seed),sin(seed));
  float occlusion = 0.;
  for(int i=1; i<=12; i++){
    ray = mat2(-.737,.676,-.676,-.737) * ray;
    vec2 px = floor(gl_FragCoord.xy + ray * float(i) * (.085 * focal / -P.z)) + .5;
    float z = 24. / (1.5 - texture(depths, px / resolution).r);
    vec3 delta = vec3((px - resolution * .5) * z / focal, -z) - P;
    float d = max(length(delta),.001);
    occlusion += max(dot(delta, n) / d - .09, 0.) * (1. - smoothstep(.15,1.4,d));
  }
  return max(.36,1. - .11 * occlusion);
}

void main(){
  int kind = int(material.a);
  vec4 texel = kind == 8 ? texture(ink, uv) : vec4(1.);
  if(texel.a < .5) discard;
  if(depthPass){ color = vec4(0.); return; }
  bool metal = kind == 2 || kind == 3;
  bool glass = kind == 5 || kind == 6;
  vec3 albedo = kind == 1 ? paint : kind == 8 ? texel.rgb : material.rgb;
  vec3 n = normalize(N), eye = normalize(-P);
  vec3 r = reflect(-eye, n);
  float edge = pow(1. - clamp(dot(n,eye),0.,1.), 4.);
  float roughness = kind == 4 ? .68 : metal ? .18 : .36;
  vec3 local = transpose(view)*n;
  if((kind == 1 || kind == 7) && local.z > .99) {
    vec2 st = uv * (kind == 1 ? vec2(1.,-1.) : vec2(.235,-.47)) + .5;
    float alpha = texture(ink, st).a;
    // Body marks and bezel lettering occupy disjoint areas of the atlas.
    if(kind == 7 || abs(uv.x) > .3) albedo = mix(albedo, vec3(kind == 7 ? .96 : .045), alpha);
  }
  vec3 keyDir = normalize(vec3(-.44,.73,1.) - P * .012);
  vec3 lit = albedo * max(.18,.43 + .76 * dot(n,keyDir)) +
             albedo * vec3(.16,.18,.22) * max(0.,dot(n,normalize(vec3(.8,-.6,.2))));
  if(kind == 6){
    // A curved front coating with a recessed darker iris and a second reflection.
    float radius = length(uv);
    r = reflect(-eye, normalize(n + view * vec3(uv * .56,0.)));
    vec2 glint = uv - .55 * (transpose(view)*eye).xy - vec2(-.2,.2);
    lit = albedo * .27 + vec3(.02,.11,.13) * smoothstep(.48,.54,radius) +
          vec3(.19,.04,.28) * pow(max(0.,dot(r,normalize(vec3(.45,-.5,1.)))),16.);
    lit *= 1. - .67 * smoothstep(.66,.92,radius);
    lit += vec3(.36,.84,.97) * exp(-20. * length(glint * vec2(.55,1.4)));
    roughness = .055;
  }
  // Two strip lights and a broad overhead softbox in reflection space.
  vec2 strip = abs(r.xy - vec2(-.64,.36)) - vec2(.095,.36);
  float key = 1. - smoothstep(-roughness,roughness,max(strip.x,strip.y));
  float rim = 1. - smoothstep(.0,roughness+.03,abs(r.x-.78));
  vec3 reflected = vec3(1.,.97,.9) * key + vec3(.75,.86,1.) * rim +
                   smoothstep(.48,.76,r.y) * vec3(.83,.89,1.);
  float spec = glass ? .37 : metal ? .49 : kind == 4 ? .075 : .19;
  lit += reflected * spec * (.21 + .79 * max(0.,r.z)) + edge * .39;
  lit += vec3(1.,.58,.29) * (.11 * exp(-28.*abs(r.y+.75)));
  color = vec4(lit * contact(n),1.);
}`;

function renderer(gl: WebGL2RenderingContext, model: ExampleModel | TexturedMesh) {
  const program = gl.createProgram();
  const buffer = gl.createBuffer(), indices = gl.createBuffer();
  const frame = gl.createFramebuffer(), depth = gl.createTexture(), ink = gl.createTexture();
  function dispose(): void {
    gl.deleteBuffer(buffer);
    gl.deleteBuffer(indices);
    gl.deleteTexture(depth);
    gl.deleteTexture(ink);
    gl.deleteFramebuffer(frame);
    gl.deleteProgram(program);
  }
  for (const type of [gl.VERTEX_SHADER, gl.FRAGMENT_SHADER]) {
    const shader = gl.createShader(type);
    if (!shader) return dispose();
    gl.shaderSource(shader, type === gl.VERTEX_SHADER ? vertexShader : fragmentShader);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return dispose();
  gl.useProgram(program);
  const geometry = "parts" in model ? mesh(model) : {
    ...model, stride: 12, counts: [0, 0, 0, model.indices.length],
  };
  const counts = geometry.counts;
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, geometry.vertices, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, geometry.indices, gl.STATIC_DRAW);
  const uniform = (name: string) => gl.getUniformLocation(program, name);
  const view = uniform("view"), focal = uniform("focal"), paint = uniform("paint");
  const resolution = uniform("resolution"), depthPass = uniform("depthPass");
  let offset = 0;
  [3, 3, 4, 2].forEach((size, index) => {
    gl.enableVertexAttribArray(index);
    gl.vertexAttribPointer(index, size, gl.FLOAT, false, geometry.stride * 4, offset * 4);
    offset += size;
  });
  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.CULL_FACE);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, ink);
  const surface = "atlas" in model ? model.atlas : markings(!!model.cameraMarkings);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, surface);
  if ("atlas" in model) {
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  } else gl.generateMipmap(gl.TEXTURE_2D);
  gl.uniform1i(uniform("ink"), 1);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, depth);
  for (const key of [gl.TEXTURE_MAG_FILTER, gl.TEXTURE_MIN_FILTER]) {
    gl.texParameteri(gl.TEXTURE_2D, key, gl.NEAREST);
  }
  for (const key of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) {
    gl.texParameteri(gl.TEXTURE_2D, key, gl.CLAMP_TO_EDGE);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
  gl.drawBuffers([gl.NONE]);
  gl.readBuffer(gl.NONE);
  let width = 0, height = 0;

  function draw(yaw: number, pitch: number, zoom: number, finish: Vec3, step: number): void {
    const { drawingBufferWidth: w, drawingBufferHeight: h } = gl;
    if (width !== w || height !== h) {
      width = w;
      height = h;
      gl.viewport(0, 0, w, h);
      gl.uniform2f(resolution, w, h);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, w, h, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    }
    const s = Math.sin(yaw), c = Math.cos(yaw), v = Math.sin(pitch), u = Math.cos(pitch);
    gl.uniformMatrix3fv(view, false, [c, -s * v, s * u, 0, u, v, -s, -c * v, c * u]);
    const fit = "atlas" in model ? Math.min(w / 14.5, h / 13.5) : Math.min(w / 18.5, h / 13.5);
    gl.uniform1f(focal, 32 * zoom * fit);
    gl.uniform3fv(paint, finish);
    for (const prepass of [true, false]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, prepass ? frame : null);
      gl.bindTexture(gl.TEXTURE_2D, prepass ? null : depth);
      gl.uniform1i(depthPass, +prepass);
      gl.clear(gl.DEPTH_BUFFER_BIT | gl.COLOR_BUFFER_BIT);
      gl.drawElements(gl.TRIANGLES, counts[step], gl.UNSIGNED_INT, 0);
    }
  }
  return { draw, dispose };
}

export function createViewport(
  canvas: HTMLCanvasElement,
  model: ExampleModel | TexturedMesh,
  onPose?: (pose: Pose) => void,
): Viewport | null {
  const gl = canvas.getContext("webgl2", { antialias: true, alpha: true });
  if (!gl) return null;
  let gpu = renderer(gl, model);
  if (!gpu) return null;
  const initial = model.pose ?? { yaw: -.48, pitch: .29, scale: 1 };
  let { yaw, pitch, scale } = initial;
  let step = 3;
  let finish = rgb("parts" in model ? model.materials.paint : "#ffffff");
  let frame = 0, drag: PointerEvent | null = null;
  const events = new AbortController();
  const opts = { signal: events.signal };
  // All motion directly follows input. No autoplay, damping, or idle loop.
  function redraw(): void {
    if (!frame) frame = requestAnimationFrame(() => {
      frame = 0;
      gpu?.draw(yaw, pitch, scale, finish, step);
    });
  }
  function resize(): void {
    const { clientWidth: w, clientHeight: h } = canvas;
    if (!w || !h) return;
    const ratio = Math.min(devicePixelRatio, 2, 2048 / Math.max(w, h));
    const width = Math.round(w * ratio), height = Math.round(h * ratio);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    redraw();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  canvas.addEventListener("webglcontextlost", event => {
    event.preventDefault();
    canvas.style.visibility = "hidden";
    gpu = undefined;
  }, opts);
  canvas.addEventListener("webglcontextrestored", () => {
    gpu = renderer(gl, model);
    if (gpu) {
      canvas.style.visibility = "";
      redraw();
    }
  }, opts);
  function orbit(x: number, y: number): void {
    yaw -= x;
    pitch = Math.max(-1.55, Math.min(1.55, pitch + y));
    onPose?.({ yaw, pitch, scale });
    redraw();
  }
  canvas.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0) return;
    canvas.setPointerCapture(event.pointerId);
    drag = event;
  }, opts);
  canvas.addEventListener("pointermove", event => {
    if (event.pointerId !== drag?.pointerId) return;
    const sensitivity = 5 / canvas.clientWidth;
    orbit((event.clientX - drag.clientX) * sensitivity, (event.clientY - drag.clientY) * sensitivity);
    drag = event;
  }, opts);
  canvas.addEventListener("lostpointercapture", () => { drag = null; }, opts);
  canvas.addEventListener("keydown", event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    switch (event.key) {
      case "ArrowLeft": orbit(-.18, 0); break;
      case "ArrowRight": orbit(.18, 0); break;
      case "ArrowUp": orbit(0, -.18); break;
      case "ArrowDown": orbit(0, .18); break;
      case "Home": api.reset(); break;
      case "+": case "=": api.zoom(1.2); break;
      case "-": api.zoom(1 / 1.2); break;
      default: return;
    }
    event.preventDefault();
  }, opts);
  const api: Viewport = {
    rotate: orbit,
    setStep(n) { step = n; redraw(); },
    setFinish(hex) { finish = rgb(hex); redraw(); },
    setPose(pose) { ({ yaw, pitch, scale } = pose); redraw(); },
    reset() {
      ({ yaw, pitch, scale } = initial);
      onPose?.({ yaw, pitch, scale });
      redraw();
    },
    zoom(factor) {
      scale = Math.min(2.4, Math.max(.55, scale * factor));
      onPose?.({ yaw, pitch, scale });
      redraw();
    },
    destroy() {
      events.abort();
      cancelAnimationFrame(frame);
      observer.disconnect();
      gpu?.dispose();
    },
  };
  return api;
}
