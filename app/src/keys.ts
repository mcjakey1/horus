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
/** The same control, also when the click has it drawn anew. */
const sameControl = (a: Element | null, b: Element | null) =>
  a === b || (!!a && !!b && !a.isConnected && a.tagName === b.tagName && a.className === b.className && a.textContent === b.textContent);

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
      store.apply(c);
      say(c.step ? `${redo ? "Redone" : "Undone"}: ${c.step}` : `Nothing to ${redo ? "redo" : "undo"}.`);
    }, refused(redo ? "redo" : "undo"));
  };
  doc.addEventListener("keydown", onKey);
  return () => {
    off();
    doc.removeEventListener("keydown", onKey);
  };
}
