import { examples, type Example, type Run } from "./examples";
import { importModel, type ImportedModel } from "./import-model";
import { bindControls, createViewport, type Pose, type TexturedMesh, type Viewport } from "./viewport";

// Keep the selected files in memory for this tab only. Each brief has its own pair.
interface Slot {
  name?: string;
  source?: File | Run;
}
const pairs = new Map<string, Slot[]>();

async function readModel(source: File | Run, signal: AbortSignal): Promise<ImportedModel> {
  let blob: Blob;
  if (source instanceof File) {
    if (!source.name.toLowerCase().endsWith(".bbmodel")) throw new Error("Choose a .bbmodel file.");
    blob = source;
  } else {
    const response = await fetch("./media/" + encodeURIComponent(source.file), { signal });
    if (!response.ok) throw new Error("Could not load this run.");
    blob = await response.blob();
  }
  if (blob.size > 16 * 1024 ** 2) throw new Error("Choose a file under 16 MB.");
  const text = await blob.text();
  signal.throwIfAborted();
  return importModel(text);
}

// Fit embedded PNGs into a bounded atlas so each view needs just one draw call per pass.
async function texturedMesh({ vertices, indices, textures }: ImportedModel): Promise<TexturedMesh> {
  const images = await Promise.all(textures.map(async src => {
    const image = new Image();
    image.src = src;
    await image.decode();
    return image;
  }));
  const columns = Math.max(1, Math.ceil(Math.sqrt(images.length)));
  const rows = Math.max(1, Math.ceil(images.length / columns));
  const size = Math.min(Math.floor(2048 / columns), Math.max(1, ...images.flatMap(i => [i.width, i.height])));
  const atlas = document.createElement("canvas");
  atlas.width = columns * size;
  atlas.height = rows * size;
  const context = atlas.getContext("2d")!;
  context.imageSmoothingEnabled = false;
  images.forEach((image, i) => context.drawImage(image, i % columns * size, Math.floor(i / columns) * size, size, size));
  const clamp = (n: number): number => Math.min(.99999, Math.max(0, n));
  for (let i = 0; i < vertices.length; i += 12) {
    const image = vertices[i + 9] - 8;
    if (image < 0) continue;
    vertices[i + 9] = 8;
    vertices[i + 10] = (image % columns + clamp(vertices[i + 10])) / columns;
    vertices[i + 11] = (Math.floor(image / columns) + clamp(vertices[i + 11])) / rows;
  }
  return { vertices, indices, atlas };
}

const page = document.querySelector<HTMLElement>("#compare")!;
const picker = page.querySelector<HTMLSelectElement>("#example")!;
const viewer = page.querySelector<HTMLAnchorElement>(".viewer-link")!;
const details = page.querySelector<HTMLDetailsElement>(".brief details")!;
const brief = page.querySelector<HTMLElement>("#run-prompt")!;
const status = page.querySelector<HTMLElement>(".prompt-status")!;
page.querySelector(".copy-prompt")!.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(brief.textContent);
    status.textContent = "Prompt copied.";
  } catch {
    details.open = true;
    window.getSelection()?.selectAllChildren(brief);
    status.textContent = "Prompt selected. Use your device’s Copy command.";
  }
});

let dispose: (() => void) | undefined;
function showComparison(example: Example): void {
  if (!example.comparison) return;
  dispose?.();
  const { prompt, runs } = example.comparison;
  const slots = pairs.get(example.id) ?? [0, 1].map(i => ({ source: runs?.[i] }));
  pairs.set(example.id, slots);
  picker.value = example.id;
  const selection = new URLSearchParams({ example: example.id });
  const finish = new URLSearchParams(location.search).get("finish");
  if (finish) selection.set("finish", finish);
  viewer.href = `./?${selection}#inspect`;
  brief.textContent = prompt;
  status.textContent = "";

  const session = new AbortController();
  const opts = { signal: session.signal };
  const views = new Map<Slot, Viewport>();
  let pose: Pose | undefined;
  const toolbar = page.querySelector<HTMLElement>(".compare-tools")!;
  const rotate = toolbar.querySelector("details")!;
  bindControls(toolbar, () => views.values().next().value, session.signal);
  function updateToolbar(): void {
    toolbar.querySelectorAll("button").forEach(button => button.disabled = !views.size);
    rotate.hidden = !views.size;
    if (!views.size) pose = undefined;
  }
  updateToolbar();
  dispose = () => {
    session.abort();
    views.forEach(view => view.destroy());
  };

  page.querySelectorAll<HTMLElement>(".run").forEach((run, index) => {
    const slot: Slot = slots[index];
    const name = run.querySelector<HTMLInputElement>(".run-heading input")!;
    const attribution = run.querySelector<HTMLElement>(".run-agents")!;
    const preview = run.querySelector<HTMLElement>(".preview")!;
    const input = preview.querySelector("input")!;
    const canvas = preview.querySelector("canvas")!;
    const open = preview.querySelector<HTMLButtonElement>(".open-model")!;
    const replace = run.querySelector<HTMLButtonElement>(".replace-model")!;
    const remove = run.querySelector<HTMLButtonElement>(".remove-model")!;
    const info = run.querySelector(".run-info")!;
    const error = run.querySelector(".run-error")!;
    let revision = 0;
    let agents = "";
    function showAttribution(): void {
      // A client name need not identify a specific model. Keep the file's
      // attribution visible when the user supplies a more precise label.
      attribution.hidden = !agents || name.value === agents;
      attribution.textContent = attribution.hidden ? "" : `Recorded in project · ${agents}`;
    }
    name.addEventListener("input", () => {
      slot.name = name.value;
      showAttribution();
    }, opts);

    function display(loaded: boolean): void {
      canvas.hidden = replace.hidden = remove.hidden = name.hidden = !loaded;
      open.hidden = loaded;
      if (!loaded) agents = name.value = info.textContent = "";
      name.title = agents;
      showAttribution();
      error.textContent = "";
      updateToolbar();
    }
    async function load(source: File | Run): Promise<void> {
      const request = ++revision;
      error.textContent = "";
      preview.setAttribute("aria-busy", "true");
      try {
        const data = await readModel(source, session.signal);
        const mesh = await texturedMesh(data);
        if (session.signal.aborted || request !== revision) return;
        views.get(slot)?.destroy();
        views.delete(slot);
        const view = createViewport(canvas, { ...mesh, pose: example.pose }, next => {
          pose = next;
          views.forEach((other, key) => { if (key !== slot) other.setPose(next); });
        });
        if (!view) {
          display(false);
          throw new Error("This browser needs WebGL 2 to preview models.");
        }
        if (pose) view.setPose(pose);
        views.set(slot, view);
        // Commit the file and label together. An invalid replacement leaves both intact.
        agents = data.agents;
        if (slot.source !== source) slot.name = undefined;
        name.value = slot.name ?? (source instanceof File ? undefined : source.label) ?? agents;
        slot.source = source;
        const restoreFocus = document.activeElement === open;
        display(true);
        if (restoreFocus) canvas.focus({ preventScroll: true });
        const file = source instanceof File ? source.name : source.file;
        const cubes = data.cubes === 1 ? "1 cube" : `${data.cubes} cubes`;
        const meshes = data.meshes === 1 ? "1 mesh" : `${data.meshes} meshes`;
        info.textContent = `${file} · ${cubes} · ${meshes}`;
      } catch (e) {
        if (session.signal.aborted || request !== revision) return;
        error.textContent = e instanceof Error ? e.message : "Could not open this model.";
      } finally {
        if (!session.signal.aborted && request === revision) preview.removeAttribute("aria-busy");
      }
    }
    display(false);
    preview.removeAttribute("aria-busy");
    preview.classList.remove("dropping");
    if (slot.source) void load(slot.source);
    for (const button of [open, replace]) button.addEventListener("click", () => input.click(), opts);
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (file) void load(file);
      input.value = "";
    }, opts);
    preview.addEventListener("dragover", event => {
      event.preventDefault();
      preview.classList.add("dropping");
    }, opts);
    preview.addEventListener("dragleave", () => preview.classList.remove("dropping"), opts);
    preview.addEventListener("drop", event => {
      event.preventDefault();
      preview.classList.remove("dropping");
      const file = event.dataTransfer?.files[0];
      if (file) void load(file);
    }, opts);
    remove.addEventListener("click", () => {
      revision++;
      views.get(slot)?.destroy();
      views.delete(slot);
      slot.source = undefined;
      slot.name = undefined;
      preview.removeAttribute("aria-busy");
      display(false);
      open.focus();
    }, opts);
  });
}

const available = examples.filter(example => example.comparison);
const id = new URLSearchParams(location.search).get("example");
const initial = available.find(example => example.id === id) ?? available[0];
if (initial) showComparison(initial);

picker.addEventListener("change", () => {
  const next = available.find(example => example.id === picker.value);
  if (!next) return;
  const url = new URL(location.href);
  url.searchParams.set("example", next.id);
  history.replaceState(history.state, "", url);
  showComparison(next);
});
