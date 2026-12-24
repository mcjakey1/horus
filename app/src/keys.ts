// Ctrl+Z undoes, Ctrl+Shift+Z or Ctrl+Y redoes (⌘ on macOS), SPEC §6.8. Inside a text field
// the browser's own text undo runs instead and the library is left alone (Review Focus 1).
import type { Api } from "./api";
import { esc } from "./esc";
import type { Store } from "./store";

const TEXT_TYPES = new Set(["text", "search", "url", "email", "number"]);

/** A field that takes typed text (and so owns its own text undo). A tick box or radio does not. */
export function isTextEntry(el: EventTarget | null): boolean {
  const e = (el as Element | null)?.closest?.("input, textarea, [contenteditable]");
  if (!e) return false;
  if (!(e instanceof HTMLInputElement)) return true;
  return TEXT_TYPES.has(e.type); // an absent or unknown type reads as "text"
}

/** The letter a key press means: `e.key` on a Latin layout (QWERTZ's KeyZ is "y"), else the
 * physical key, so Ctrl+Z still undoes on Cyrillic, Greek and other layouts (I2). */
export function letterOf(e: KeyboardEvent): string {
  if (/^[a-z]$/i.test(e.key)) return e.key.toLowerCase(); // Shift turns "z" into "Z"
  return /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : "";
}

/** The digit 1-9 a key press means: `e.key`, else the physical digit row, so AZERTY's unshifted
 * `&é"…` still count (M3). A shifted symbol (QWERTY's `!`) stays a symbol. */
export function digitOf(e: KeyboardEvent): number | null {
  if (/^[1-9]$/.test(e.key)) return +e.key;
  const m = !e.shiftKey && /^Digit([1-9])$/.exec(e.code);
  return m ? +m[1] : null;
}

/** What a click on `t` presses. */
const control = (t: EventTarget | null) => (t instanceof Element ? (t.closest<HTMLElement>("button, a, input, textarea, select, label, [tabindex]") ?? t) : null);
/** The same control, also when the click has it drawn anew. A technique's card then looks different: it
 * is known by its technique. */
const sameControl = (a: Element | null, b: Element | null) =>
  a === b ||
  (!!a && !!b && !a.isConnected &&
    ((a.tagName === b.tagName && a.className === b.className && a.textContent === b.textContent) ||
      (a.matches(".pk-card[data-tech]") && ["data-tech", "data-op"].every((k) => a.getAttribute(k) === b.getAttribute(k)))));

/** A double-click, and a held Enter, are one press (E10-1): when the first one changed something, the
 * next picture, or the next group, stands where it was; and what it opened may lie under the pointer
 * (E10-6). Two quick clicks that only look, as on Next, are two. */
export function guardRepeats(doc: Document, store: Store): () => void {
  let landed = false; // the press at hand changed the library
  let first: Element | null = null; // what the first click pressed
  const stop = (e: Event) => (e.preventDefault(), e.stopImmediatePropagation());
  const elsewhere = (e: MouseEvent) => e.detail > 1 && !sameControl(first, control(e.target));
  const onClick = (e: MouseEvent) => {
    if (e.detail <= 1) landed = false;
    if (e.detail === 1) first = control(e.target);
    else if (e.detail > 1 && (landed || elsewhere(e))) stop(e);
  };
  const onDown = (e: MouseEvent) => {
    if (elsewhere(e)) e.preventDefault(); // the keyboard stays where the first click put it
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Enter") return;
    if (!e.repeat) landed = false;
    else if (landed && !(e.target instanceof HTMLTextAreaElement)) stop(e);
  };
  const off = store.subscribe(() => (landed = true));
  doc.addEventListener("mousedown", onDown, true);
  doc.addEventListener("click", onClick, true);
  doc.addEventListener("keydown", onKey, true);
  return () => {
    off();
    doc.removeEventListener("mousedown", onDown, true);
    doc.removeEventListener("click", onClick, true);
    doc.removeEventListener("keydown", onKey, true);
  };
}

/** A picture's title or a board's name as a step has it (`quoted` in history.rs). */
const quoted = (s: string) => {
  const c = [...s];
  return `“${c.length > 40 ? `${c.slice(0, 40).join("")}…` : s}”`;
};
/** Under "Show only this board": does `step` name a picture or a board that is hidden (P10-6)? */
function namesHidden(store: Store, step: string): boolean {
  if (!store.scope) return false;
  const seen = new Set<string>(), hidden = new Set<string>();
  for (const r of store.refs.values()) (store.inScope(r.id) ? seen : hidden).add(quoted(r.title));
  for (const b of store.boards) (b.id === store.scope ? seen : hidden).add(quoted(b.name));
  return [...hidden].some((name) => !seen.has(name) && step.includes(name));
}

/** Ctrl+Z may change something in a view that is not showing: `#did`, in the status bar, says what
 * (O8-1), and so does the lightbox, which lies over the bar. */
export function wireUndoKeys(doc: Document, api: Api, store: Store, notice: (html: string) => void): () => void {
  // M4: a refusal is said in plain words, but never over a save-failed notice.
  const refused = (what: string) => (err: unknown) => {
    if (doc.querySelector("#import-notice:not([hidden]) [data-save-failed]")) return; // a dismissed one may go
    notice(`<p>Couldn't ${what}: ${esc(String(err).replace(/\.$/, ""))}.</p>`);
  };
  const say = (text: string) => {
    for (const did of doc.querySelectorAll("#did, .lightbox .lb-said")) did.textContent = text;
  };
  const off = store.subscribe(() => say("")); // true only until the next change
  const onKey = (e: KeyboardEvent) => {
    if (e.isComposing) return; // the IME owns the keys mid-composition
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = letterOf(e);
    const redo = k === "y" || (k === "z" && e.shiftKey);
    if (k !== "z" && !redo) return;
    if (isTextEntry(e.target)) return;
    if (doc.querySelector('[role="alertdialog"]')) return; // the save dialog is up: nothing changes behind it
    e.preventDefault();
    // "Nothing to undo" is an empty Change, not a refusal: only real errors reach `refused`.
    (redo ? api.redo() : api.undo()).then((c) => {
      const before = !!c.step && namesHidden(store, c.step); // an undone name is the one it had until now
      store.apply(c);
      const step = before || (c.step && namesHidden(store, c.step)) ? "a change outside this board" : c.step;
      say(step ? `${redo ? "Redone" : "Undone"}: ${step}` : `Nothing to ${redo ? "redo" : "undo"}.`);
    }, refused(redo ? "redo" : "undo"));
  };
  doc.addEventListener("keydown", onKey);
  return () => {
    off();
    doc.removeEventListener("keydown", onKey);
  };
}
