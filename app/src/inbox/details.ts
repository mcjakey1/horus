// Creator, year, credit, source and note for every selected picture at once (p11). A field the
// pictures disagree on starts empty and says so; only a field the artist typed in is sent, so
// nothing else is ever overwritten. One `setField` call: one undo step.
import type { Api, FieldPatch, Reference } from "../api";
import { dropTyped } from "../confirm";
import { esc } from "../esc";
import { holdModal } from "../modal";
import { isWebUrl } from "../reference/details";
import type { Store } from "../store";

type Key = "creator" | "year" | "credit" | "sourceUrl" | "note";
const FIELDS: [Key, string][] = [
  ["creator", "Creator"],
  ["year", "Year"],
  ["credit", "Credit"],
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
      ${FIELDS.map(([k, label]) => {
        const attrs = `id="bd-${k}" name="${k}"${was[k] === null ? ` placeholder="Several values"` : ""}`;
        const input = k === "note" || k === "credit" ? `<textarea ${attrs} rows="3">${esc(was[k] ?? "")}</textarea>` : `<input ${attrs} type="text" value="${esc(was[k] ?? "")}">`;
        const clear = was[k] === null ? `<button type="button" class="text-btn dt-clear" data-clear="${k}" aria-pressed="false" aria-label="Clear on all ${refs.length}: ${label}">Clear on all ${refs.length}</button>` : "";
        return `<div class="dt-row"><label for="bd-${k}">${label}</label>${input}${clear}</div>`;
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
  /** The button of a field with several values: pressed, Save empties the field on every picture. */
  const clearBtn = (k: string) => el.querySelector<HTMLElement>(`[data-clear="${k}"]`);
  const cleared = (k: string) => clearBtn(k)?.getAttribute("aria-pressed") === "true";
  function setCleared(k: Key, on: boolean) {
    clearBtn(k)!.setAttribute("aria-pressed", String(on));
    field(k).placeholder = on ? `Will be empty on all ${refs.length}` : "Several values";
  }
  let open = true;
  let saving = false;
  const close = () => {
    if (!open) return;
    open = false;
    release();
    el.remove();
    onClose();
  };
  const changed = (k: Key) => field(k).value !== start[k] || cleared(k); // a mixed field left empty is not a change
  const leave = async () => {
    if (!FIELDS.some(([k]) => changed(k)) || (await dropTyped())) close();
  };
  const release = holdModal(el, () => void leave());

  async function save() {
    if (saving) return;
    const patch: FieldPatch = {};
    for (const [k] of FIELDS) {
      const v = field(k).value;
      if (changed(k)) patch[k] = v.trim() ? v : null;
    }
    if (patch.sourceUrl && !isWebUrl(patch.sourceUrl)) {
      err.textContent = "A source is a web address, starting with https or http.";
      err.hidden = false;
      return field("sourceUrl").focus();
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
    if (e.key === "Escape") return (e.preventDefault(), void leave());
    if (e.key === "Enter" && (e.target as Element).tagName === "INPUT") return (e.preventDefault(), void save());
  });
  el.addEventListener("input", (e) => {
    const k = (e.target as HTMLInputElement).name as Key;
    if (cleared(k)) setCleared(k, false); // typed over
  });
  el.addEventListener("click", (e) => {
    const t = e.target as Element;
    const k = t.closest<HTMLElement>("[data-clear]")?.dataset.clear as Key | undefined;
    if (k) return (field(k).value = ""), setCleared(k, !cleared(k));
    if (t.closest("[data-save]")) return void save();
    if (t.closest("[data-cancel]")) close();
  });
  field("creator").focus();
  return { close };
}
