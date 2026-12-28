import { initShowcase } from "./gallery";
import { propsFor, register } from "prop-for-that";
import { media } from "prop-for-that/plugins";

// Existing links into the previous single-page reference should keep working.
function routeReference(): void {
  if (/^#(tool-|cat-|tools$|prompts$|resources$)/.test(location.hash)) {
    location.replace(`./tools.html${location.search}${location.hash}`);
  }
}
routeReference();
window.addEventListener("hashchange", routeReference);

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
function transition(change: () => void): void {
  if (reducedMotion.matches || !document.startViewTransition) change();
  else document.startViewTransition(change);
}

const story = document.querySelector<HTMLElement>("#showcase")!;
const demo = story.querySelector<HTMLElement>("#intro")!;
const video = demo.querySelector("video")!;
const transport = story.querySelector<HTMLElement>(".transport")!;
const clock = transport.querySelector("output")!;
const play = story.querySelector<HTMLAnchorElement>(".play")!;
const toggle = transport.querySelector<HTMLButtonElement>(".toggle")!;
const seek = transport.querySelector("input")!;
const expand = transport.querySelector<HTMLButtonElement>(".expand")!;
const scenes = Array.from(story.querySelectorAll<HTMLElement>(".scene"));
const chapters = story.querySelectorAll<HTMLButtonElement>(".chapters button");
const nav = story.querySelector<HTMLElement>(".site-nav")!;
const rail = story.querySelector<HTMLElement>(".chapters")!;
const steps = story.querySelectorAll<HTMLButtonElement>("[data-step]");
const replay = story.querySelector<HTMLButtonElement>(".replay")!;

register(media);
propsFor(demo, ["media"]);
function closeFilm(): void {
  const returnFocus = transport.contains(document.activeElement);
  video.pause();
  if (document.fullscreenElement === video) void document.exitFullscreen();
  if (video.readyState) video.currentTime = 0;
  demo.classList.remove("watching");
  transport.hidden = true;
  if (returnFocus) play.focus({ preventScroll: true });
}
function startFilm(): void {
  demo.classList.add("watching");
  transport.hidden = false;
  toggle.focus({ preventScroll: true });
  void video.play().catch((error: DOMException) => {
    if (demo.classList.contains("watching") && error.name !== "AbortError") {
      closeFilm();
      play.textContent = "Open film ↗";
      play.removeEventListener("click", openFilm);
    }
  });
}
function openFilm(event: MouseEvent): void {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  startFilm();
}
play.addEventListener("click", openFilm);
toggle.addEventListener("click", () => video.paused ? startFilm() : video.pause());
transport.querySelector(".close")!.addEventListener("click", closeFilm);
video.addEventListener("play", () => toggle.setAttribute("aria-label", "Pause film"));
video.addEventListener("pause", () => toggle.setAttribute("aria-label", "Play film"));
video.addEventListener("ended", closeFilm);
video.addEventListener("loadedmetadata", () => { seek.max = String(video.duration); });
video.addEventListener("timeupdate", () => {
  seek.value = String(video.currentTime);
  seek.setAttribute("aria-valuetext", `${Math.floor(video.currentTime)} of ${Math.round(Number(seek.max))} seconds`);
  clock.value = [Math.floor(video.currentTime / 60), Math.floor(video.currentTime % 60)]
    .map(unit => String(unit).padStart(2, "0")).join(":");
});
seek.addEventListener("input", () => { video.currentTime = seek.valueAsNumber; });
// iPhone Safari can offer native video fullscreen without the document API.
const nativeVideo = video as HTMLVideoElement & { webkitEnterFullscreen?: () => void };
expand.hidden = !document.fullscreenEnabled && !nativeVideo.webkitEnterFullscreen;
expand.addEventListener("click", () => {
  if (document.fullscreenEnabled) {
    void video.requestFullscreen().catch(() => { expand.hidden = true; });
  } else {
    try { nativeVideo.webkitEnterFullscreen?.(); }
    catch { expand.hidden = true; }
  }
});
video.addEventListener("fullscreenchange", () => { video.controls = document.fullscreenElement === video; });
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !transport.hidden && !document.fullscreenElement) closeFilm();
});
new IntersectionObserver(([entry]) => {
  if (!entry.isIntersecting) video.pause();
}).observe(demo);

const edits = [
  "Block out the metal body, film door, and ribbed grip. Add the tripod socket.",
  "Fit a 35 mm lens with separate aperture and focus rings. Mark the distance scale.",
  "Add the viewfinder, flash, shutter button, and two winding dials.",
];
let timer: number | undefined;
let step = 1;
const updateBuild = initShowcase(() => step);

function stopReplay(paused = false): void {
  window.clearInterval(timer);
  timer = undefined;
  replay.textContent = paused ? "Resume build" : "Replay build";
  replay.toggleAttribute("data-paused", paused);
}
function showStep(n: number): void {
  step = n;
  steps.forEach((button, i) => button.setAttribute("aria-pressed", String(n === i + 1)));
  story.querySelector(".instruction")!.textContent = edits[n - 1];
  updateBuild(n);
}
function runReplay(): void {
  if (timer !== undefined) return stopReplay(true);
  if (!replay.hasAttribute("data-paused")) showStep(1);
  replay.textContent = "Pause build";
  timer = window.setInterval(() => {
    showStep(step + 1);
    if (step === edits.length) stopReplay();
  }, 2400);
}
replay.addEventListener("click", runReplay);
steps.forEach((button, i) => button.addEventListener("click", () => {
  stopReplay();
  showStep(i + 1);
}));

showStep(1);

// Native scrolling also covers touch, keyboard, history restoration and direct links.
function syncChapter(): void {
  const center = window.innerHeight / 2;
  // Each sticky bar crosses the dark film boundary at a different time.
  const edge = demo.getBoundingClientRect().bottom;
  const lightNav = edge < nav.offsetHeight / 2;
  const lightRail = edge < window.innerHeight - rail.offsetHeight / 2;
  const current = scenes.find(scene => scene.getBoundingClientRect().bottom > center) ?? scenes.at(-1)!;
  nav.toggleAttribute("data-light", lightNav);
  rail.toggleAttribute("data-light", lightRail);
  const name = current.dataset.scene!;
  if (story.dataset.scene === name) return;
  story.dataset.scene = name;
  chapters.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.scene === name)));
  if (name !== "film" && !transport.hidden) closeFilm();
  if (name !== "build" && timer !== undefined) stopReplay(true);
}
chapters.forEach(button => {
  const scene = document.getElementById(button.getAttribute("aria-controls")!)!;
  button.addEventListener("click", event => {
    if (event.detail === 0) scene.focus({ preventScroll: true });
    scene.scrollIntoView({ block: "start" });
  });
});
window.addEventListener("scroll", syncChapter, { passive: true });
window.addEventListener("resize", syncChapter);
syncChapter();

const audiences = document.querySelectorAll<HTMLButtonElement>(".audience button");
function showGuide(id: string): void {
  for (const button of audiences) {
    const panel = button.getAttribute("aria-controls")!;
    button.setAttribute("aria-pressed", String(id === panel));
    document.getElementById(panel)!.hidden = id !== panel;
  }
}
showGuide("human");
for (const button of audiences) {
  button.addEventListener("click", () => {
    if (button.getAttribute("aria-pressed") === "true") return;
    transition(() => showGuide(button.getAttribute("aria-controls")!));
  });
}

const status = document.querySelector(".copy-status")!;
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-copy]")) {
  const source = document.getElementById(button.dataset.copy!)!;
  const label = button.textContent;
  let reset: number;
  button.addEventListener("click", async () => {
    window.clearTimeout(reset);
    try {
      await navigator.clipboard.writeText(source.textContent);
      button.textContent = "Copied!";
      status.textContent = "Copied to clipboard.";
    } catch {
      window.getSelection()?.selectAllChildren(source);
      status.textContent = "Text selected. Use your device’s Copy command.";
    }
    reset = window.setTimeout(() => {
      button.textContent = label;
      status.textContent = "";
    }, 2500);
  });
}
