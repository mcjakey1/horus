// Plan 6 Task 3c (R27, user ruling): edit a reference's title, creator, year and credit. A modal
// on holdModal; Enter in a one-line field saves, Esc cancels. Only changed fields are sent, as one
// `setField` call: one undo step. Rust trims, checks the caps and returns artist copy on a refusal:
// a maxlength here would cut a pasted text without a word (O4-2).
// Artist update t9 d10: the note and the source too; the folder and the size are only read.
import type { Api, FieldPatch, Reference } from "../api";
import { askFirst } from "../confirm";
import { esc } from "../esc";
import { holdModal } from "../modal";
import type { Store } from "../store";

type Key = "title" | "creator" | "year" | "credit" | "note" | "sourceUrl";
const FIELDS: [Key, string][] = [
  ["title", "Title"],
  ["creator", "Creator"],
  ["year", "Year"],
  ["credit", "Credit"],
  ["note", "Note"],
  ["sourceUrl", "Source"],
];
const HINTS: Partial<Record<Key, string>> = {
  year: "As the source gives it, such as c. 1906 or 1892–95.", // free text: museums give ranges and circa dates (Task 3c)
  sourceUrl: "The web address the picture came from.",
};
/** The only sources Horus treats as addresses: never `javascript:`, `file:` or bare text. */
export const isWebUrl = (s: string) => /^https?:\/\/[^\s/]/i.test(s.trim());

/** Escape asks before it drops what was typed (O4-1). Cancel drops it at once: it says so. */
export const dropTyped = () =>
  askFirst({ title: "Throw away what you typed?", body: "It is not saved yet.", ok: "Throw away", no: "Keep writing", final: true });

export function openDetails(root: HTMLElement, ref: Reference, api: Api, store: Pick<Store, "apply">): { close(): void } {
  const opener = document.activeElement as HTMLElement | null;
  const was: Record<Key, string> = { title: ref.title, creator: ref.creator ?? "", year: ref.year ?? "", credit: ref.credit ?? "", note: ref.note ?? "", sourceUrl: ref.sourceUrl ?? "" };
  const el = document.createElement("div");
  el.className = "settings details";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-modal", "true");
  el.setAttribute("aria-labelledby", "dt-heading");
  el.tabIndex = -1;
  const row = ([k, label]: [Key, string]) => {
    const id = `dt-${k}`;
    const input =
      k === "credit" || k === "note"
        ? `<textarea id="${id}" name="${k}" rows="${k === "note" ? 4 : 3}">\n${esc(was[k])}</textarea>`
        : `<input id="${id}" name="${k}" type="text" value="${esc(was[k])}"${HINTS[k] ? ` aria-describedby="${id}-hint"` : ""}>`;
    const hint = HINTS[k] ? `<p class="dt-hint" id="${id}-hint">${HINTS[k]}</p>` : "";
    return `<div class="dt-row"><label for="${id}">${label}</label>${input}${hint}</div>`;
  };
  el.innerHTML = `<div class="st-sheet dt-sheet">
    <div class="st-head"><h1 class="st-title" id="dt-heading">Details</h1></div>
    <div class="st-section dt-body">
      ${FIELDS.map(row).join("")}
      <p class="dt-facts dt-hint">${ref.folder ? `<span>Folder: ${esc(ref.folder)}</span>` : ""}<span>Size: ${ref.width} × ${ref.height} pixels</span></p>
      <p class="dt-err" role="status" hidden></p>
      <div class="dt-actions"><button type="button" class="fr-btn" data-save>Save</button><button type="button" class="text-btn" data-cancel>Cancel</button></div>
    </div>
  </div>`;
  root.append(el);
  const value = (k: Key) => el.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${k}"]`)!.value;
  // As the field shows it: a control rewrites line breaks, and that is not the artist's change.
  const start = Object.fromEntries(FIELDS.map(([k]) => [k, value(k)])) as Record<Key, string>;
  const err = el.querySelector<HTMLElement>(".dt-err")!;
  let open = true;
  let saving = false;
  const close = () => {
    if (!open) return;
    open = false;
    release();
    el.remove();
    if (opener?.isConnected) opener.focus();
  };
  const leave = async () => {
    if (!FIELDS.some(([k]) => value(k) !== start[k]) || (await dropTyped())) close();
  };
  const release = holdModal(el, () => void leave());

  async function save() {
    if (saving) return;
    const patch: FieldPatch = {};
    for (const [k] of FIELDS) {
      const v = value(k);
      if (v !== start[k]) patch[k] = k === "title" || v.trim() ? v : null; // an emptied optional field clears
    }
    if (patch.sourceUrl && !isWebUrl(patch.sourceUrl)) {
      err.textContent = "A source is a web address, starting with https or http.";
      err.hidden = false;
      return el.querySelector<HTMLElement>('[name="sourceUrl"]')!.focus();
    }
    if (!Object.keys(patch).length) return close();
    saving = true;
    err.hidden = true;
    try {
      store.apply(await api.setField([ref.id], patch));
      close();
    } catch (e) {
      // Rust's copy ("A title can't be empty.", "That credit is too long: …"); what was typed stays.
      err.textContent = String(e);
      err.hidden = false;
    } finally {
      saving = false;
    }
  }

  el.addEventListener("keydown", (e) => {
    e.stopPropagation(); // the Reference view's keys never fire while it is open
    if (e.isComposing) return; // an IME's Enter and Esc are its own
    if (e.key === "Escape") return (e.preventDefault(), void leave());
    if (e.key === "Enter" && (e.target as Element).tagName === "INPUT") return (e.preventDefault(), void save());
  });
  el.addEventListener("click", (e) => {
    const t = e.target as Element;
    if (t.closest("[data-save]")) return void save();
    if (t.closest("[data-cancel]")) close(); // never on a backdrop click: it would drop what was typed
  });
  el.querySelector<HTMLInputElement>('[name="title"]')!.focus();
  return { close };
}
