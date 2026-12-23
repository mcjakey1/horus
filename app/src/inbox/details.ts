// Creator, year, credit, source and note for every selected picture at once (p11). A field the
// pictures disagree on starts empty and says so; only a field the artist typed in is sent, so
// nothing else is ever overwritten. One `setField` call: one undo step.
import type { Api, FieldPatch, Reference } from "../api";
import { esc } from "../esc";
import { holdModal } from "../modal";
import type { Store } from "../store";

type Key = "creator" | "year" | "credit" | "sourceUrl" | "note";
/** Label, and the cap Rust enforces (`Field::cap` in edit.rs). */
const FIELDS: [Key, string, number?][] = [
  ["creator", "Creator", 120],
  ["year", "Year", 40],
  ["credit", "Credit", 400],
  ["sourceUrl", "Source link"],
  ["note", "Note"],
];

/** The value every picture has (absent counts as empty), or null when they differ. */
export function shared(refs: Reference[], k: Key): string | null {
  const first = refs[0]?.[k] ?? "";
  return refs.every((r) => (r[k] ?? "") === first) ? first : null;
}

export function openBulkDetails(refs: Reference[], api: Api, store: Pick<Store, "apply">, onClose: () => void): { close(): void } {
  const was = Object.fromEntries(FIELDS.map(([k]) => [k, shared(refs, k)])) as Record<Key, string | null>;
  const many = refs.length > 1;
  const el = document.createElement("div");
  el.className = "settings details";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-modal", "true");
  el.setAttribute("aria-labelledby", "bd-heading");
  el.tabIndex = -1;
  el.innerHTML = `<div class="st-sheet dt-sheet">
    <div class="st-head"><h1 class="st-title" id="bd-heading">${many ? `Details of ${refs.length} pictures` : `Details of ${esc(refs[0].title)}`}</h1></div>
    <div class="st-section dt-body">
      ${many ? `<p class="dt-hint">Only the fields you change are saved, on all ${refs.length}.</p>` : ""}
      ${FIELDS.map(([k, label, max]) => {
        const attrs = `id="bd-${k}" name="${k}"${max ? ` maxlength="${max}"` : ""}${was[k] === null ? ` placeholder="Several values"` : ""}`;
        const input = k === "note" || k === "credit" ? `<textarea ${attrs} rows="3">${esc(was[k] ?? "")}</textarea>` : `<input ${attrs} type="text" value="${esc(was[k] ?? "")}">`;
        return `<div class="dt-row"><label for="bd-${k}">${label}</label>${input}</div>`;
      }).join("")}
      <p class="dt-err" role="status" hidden></p>
      <div class="dt-actions"><button type="button" class="fr-btn" data-save>Save</button><button type="button" class="text-btn" data-cancel>Cancel</button></div>
    </div>
  </div>`;
  document.body.append(el);
  const field = (k: Key) => el.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${k}"]`)!;
  // As the field shows it: a control rewrites line breaks, and that is not the artist's change.
  const start = Object.fromEntries(FIELDS.map(([k]) => [k, field(k).value])) as Record<Key, string>;
  const err = el.querySelector<HTMLElement>(".dt-err")!;
  let open = true;
  let saving = false;
  const close = () => {
    if (!open) return;
    open = false;
    release();
    el.remove();
    onClose();
  };
  const release = holdModal(el, close);

  async function save() {
    if (saving) return;
    const patch: FieldPatch = {};
    for (const [k] of FIELDS) {
      const v = field(k).value;
      if (v !== start[k]) patch[k] = v.trim() ? v : null; // a mixed field left empty is not a change
    }
    if (!Object.keys(patch).length) return close();
    saving = true;
    err.hidden = true;
    try {
      store.apply(await api.setField(refs.map((r) => r.id), patch));
      close();
    } catch (e) {
      err.textContent = String(e); // Rust's copy; what was typed stays
      err.hidden = false;
    } finally {
      saving = false;
    }
  }

  el.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.key === "Escape") return (e.preventDefault(), close());
    if (e.key === "Enter" && (e.target as Element).tagName === "INPUT") return (e.preventDefault(), void save());
  });
  el.addEventListener("click", (e) => {
    const t = e.target as Element;
    if (t.closest("[data-save]")) return void save();
    if (t.closest("[data-cancel]")) close();
  });
  field("creator").focus();
  return { close };
}
