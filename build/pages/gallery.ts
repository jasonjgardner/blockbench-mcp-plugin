import { examples, type Example } from "./examples";
import { bindControls, createViewport, type ExampleModel, type Viewport } from "./viewport";

const models = new Map<string, Promise<ExampleModel>>();

async function load(example: Example): Promise<ExampleModel> {
  const response = await fetch(`./media/${example.id}.json`);
  if (!response.ok) throw new Error("Missing geometry");
  return { ...await response.json(), cameraMarkings: example.id === "camera", pose: example.pose };
}

// The build replay and the gallery share one camera request, but independent views.
function attachViewer(scene: HTMLElement) {
  const canvas = scene.querySelector("canvas")!;
  const controls = scene.querySelector<HTMLElement>(".camera-controls")!;
  const still = scene.querySelector("img")!;
  const fallback = scene.querySelector<HTMLElement>(".fallback")!;
  const colors = scene.querySelector<HTMLElement>(".finishes");
  let view: Viewport | undefined;
  let revision = 0;
  bindControls(controls, () => view);
  return {
    get current() { return view; },
    async show(example: Example, ready: (view: Viewport) => void): Promise<void> {
      const request = ++revision;
      view?.destroy();
      view = undefined;
      controls.hidden = canvas.hidden = fallback.hidden = true;
      still.src = `./media/${example.id === "camera" ? "m35" : example.id}-still.webp`;
      still.alt = example.description;
      canvas.setAttribute("aria-label", `${example.name} ${example.subject}. Drag or use arrow keys to rotate. Use plus and minus to zoom, Home to reset.`);
      canvas.parentElement!.setAttribute("aria-busy", "true");
      try {
        if (!models.has(example.id)) models.set(example.id, load(example));
        const model = await models.get(example.id)!;
        if (revision !== request) return;
        view = createViewport(canvas, model) ?? undefined;
        if (!view) throw new Error("WebGL2 unavailable");
        ready(view);
        controls.hidden = canvas.hidden = false;
        still.hidden = true;
        if (colors) colors.hidden = false;
      } catch {
        if (revision !== request) return;
        models.delete(example.id);
        still.hidden = fallback.hidden = false;
        if (colors) colors.hidden = true;
      } finally {
        if (revision === request) canvas.parentElement!.removeAttribute("aria-busy");
      }
    },
  };
}

function initGallery(scene: HTMLElement): void {
  const viewer = attachViewer(scene);
  const choices = scene.querySelectorAll<HTMLButtonElement>("[data-example]");
  const finishes = Array.from(scene.querySelectorAll<HTMLButtonElement>("[data-color]"));
  const download = scene.querySelector<HTMLAnchorElement>("a[download]")!;
  const compare = scene.querySelector<HTMLAnchorElement>(".compare-link")!;
  const params = new URLSearchParams(location.search);
  let selected = examples.find(example => example.id === params.get("example")) ?? examples[0];
  let finish = finishes.find(button => button.dataset.finish === params.get("finish")) ?? finishes[0];

  function updateLinks(remember: boolean): void {
    const selection = new URLSearchParams({ example: selected.id });
    if (finish !== finishes[0]) selection.set("finish", finish.dataset.finish!);
    compare.href = `./compare.html?${selection}`;
    if (remember) {
      // Restore the selected model on Back even when the browser reloads this page.
      const url = new URL(location.href);
      url.searchParams.delete("finish");
      selection.forEach((value, key) => url.searchParams.set(key, value));
      url.hash = "inspect";
      history.replaceState(history.state, "", url);
    }
  }

  function select(example: Example, remember = true): void {
    selected = example;
    choices.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.example === example.id)));
    scene.querySelector("h2")!.textContent = example.name;
    scene.querySelector(".model-description")!.textContent = example.description;
    download.href = `./media/${example.id}.bbmodel`;
    download.download = example.name + ".bbmodel";
    download.title = `Download the original ${example.name} model in signal orange`;
    compare.hidden = !example.comparison;
    updateLinks(remember);
    void viewer.show(example, view => view.setFinish(finish.dataset.color!));
  }
  choices.forEach((button, index) => button.addEventListener("click", () => {
    if (selected !== examples[index]) select(examples[index]);
  }));
  function setFinish(button: HTMLButtonElement): void {
    finish = button;
    finishes.forEach(option => option.setAttribute("aria-pressed", String(option === button)));
    scene.style.setProperty("--stock", ["#dedebf", "#b5c7ba", "#c9c4e0", "#e3b394"][finishes.indexOf(button)]);
    viewer.current?.setFinish(button.dataset.color!);
  }
  finishes.forEach(button => {
    const color = button.dataset.color!;
    button.style.setProperty("--finish", color);
    button.title = button.getAttribute("aria-label")!;
    button.addEventListener("click", () => {
      setFinish(button);
      updateLinks(true);
    });
  });
  setFinish(finish);
  select(selected, false);
}

export function initShowcase(getStep: () => number): (step: number) => void {
  const process = document.getElementById("process")!;
  const replay = attachViewer(process);
  const upcoming = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      upcoming.unobserve(entry.target);
      if (entry.target === process) {
        void replay.show(examples[0], view => {
          view.setStep(getStep());
          view.setFinish("#3262aa");
        });
      } else initGallery(entry.target as HTMLElement);
    }
  }, { rootMargin: "180px 0px" });
  upcoming.observe(process);
  upcoming.observe(document.getElementById("inspect")!);
  return step => replay.current?.setStep(step);
}
