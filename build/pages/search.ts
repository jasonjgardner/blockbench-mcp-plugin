const search = document.querySelector<HTMLInputElement>("#search")!;
const categories = document.querySelector<HTMLDetailsElement>("#categories")!;
const index = document.querySelector<HTMLElement>(".reference-index")!;
const sections = document.querySelector<HTMLElement>(".reference-sections")!;
const tools = document.getElementById("tools")!;
const results = document.getElementById("tool-results")!;
const summary = results.textContent;
const clearSearch = document.getElementById("clear-search")!;

// Index the rendered reference once, including parameter descriptions and badges.
const groups = Array.from(categories.querySelectorAll("a"), (link) => {
  const section = document.getElementById(link.hash.slice(1))!;
  const title = section.querySelector("h2")!.textContent;
  const cards = Array.from(section.querySelectorAll<HTMLElement>(".tool-card"), (card) => ({
    card,
    text: `${title} ${card.textContent}`.toLowerCase(),
  }));
  return { section, link, count: link.querySelector("span")!, cards };
});

function filterTools(): void {
  const terms = search.value.toLowerCase().split(/\s+/).filter(Boolean);
  let total = 0;
  for (const { section, link, count, cards } of groups) {
    let matches = 0;
    for (const { card, text } of cards) {
      card.hidden = !terms.every((term) => text.includes(term));
      if (!card.hidden) matches++;
    }
    section.hidden = link.hidden = matches === 0;
    count.textContent = String(matches);
    total += matches;
  }
  categories.hidden = total === 0;
  clearSearch.hidden = total > 0;
  results.textContent = terms.length === 0 ? summary
    : total === 0 ? "No matching tools"
    : `${total} matching ${total === 1 ? "tool" : "tools"}`;
}

const compact = matchMedia("(max-width: 56rem)");
// Keep focused links and fragment targets clear of the sticky index, including
// when larger text wraps the links or the categories list is expanded.
function measureIndex(): void {
  if (compact.matches) sections.style.setProperty("--index-height", `${index.offsetHeight}px`);
}
function setCategories(open: boolean): void {
  categories.open = open;
  measureIndex();
}
setCategories(!compact.matches);
new ResizeObserver(measureIndex).observe(index);
compact.addEventListener("change", () => setCategories(!compact.matches));
index.addEventListener("click", event => {
  if (!compact.matches || !categories.open || !(event.target instanceof Element)) return;
  // Collapse before the browser scrolls to the fragment, including Prompts and Resources.
  if (event.target.closest("a")) setCategories(false);
});
categories.addEventListener("keydown", event => {
  if (event.key !== "Escape" || !compact.matches || !categories.open) return;
  setCategories(false);
  categories.querySelector("summary")!.focus();
});

search.addEventListener("input", () => {
  if (compact.matches && categories.open) setCategories(false);
  filterTools();
  // Typing in the sticky search box from deep in the reference should reveal the first match.
  const top = compact.matches ? index.getBoundingClientRect().bottom : 0;
  if (tools.getBoundingClientRect().top < top) tools.scrollIntoView({ behavior: "instant" });
});
clearSearch.addEventListener("click", () => {
  search.value = "";
  filterTools();
  search.focus();
});
if (search.value) filterTools();
