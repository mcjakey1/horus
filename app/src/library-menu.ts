// The "Library" menu at the left of the top bar: open another library, or make a new one.
// Rust flushes the current library first and refuses the switch if that fails (Task 5), so on an
// error the current library simply stays open. A picture still queued in intake lands in the
// current library first (`thenSwitch`, I3).
import type { Api, LibraryView } from "./api";
import { askFirst } from "./confirm";
import { esc } from "./esc";
import { fileName } from "./importer";
import type { Intake } from "./intake";
import { holdModal } from "./modal";
import { unsaved } from "./save-dialog";
import type { Store } from "./store";

export const SEEDING = "Creating the library and importing the demo set. This can take a minute.";

/** A folder with other files in it gets a library folder of its own inside. Only Rust looks into the
 * folder, so this is said afterwards (S2-1). `picked`: what the artist chose. */
export const ownFolder = (picked: string, root: string) =>
  root.length > picked.length + 1 ? `<p>“${esc(fileName(picked))}” has other files in it, so your library is in a folder of its own inside it: “${esc(fileName(root))}”.</p>` : "";

export function mountLibraryMenu(
  button: HTMLButtonElement,
  api: Api,
  store: Store,
  notice: (html: string) => void,
  intake: Pick<Intake, "busy" | "thenSwitch"> = { busy: () => false, thenSwitch: (job) => job() },
): { destroy(): void } {
  const menu = document.createElement("div");
  menu.className = "lib-menu";
  menu.hidden = true;
  menu.innerHTML = `<div role="menu" aria-label="Library">
      <button type="button" role="menuitem" data-lib="open">Open library…</button>
      <button type="button" role="menuitem" data-lib="new">New library…</button>
    </div>
    <form class="lib-new" hidden>
      <p>New library in <span class="mono" data-lib-path></span></p>
      <label class="toggle"><input type="checkbox" name="demo"> <span>Start with the demo set</span></label>
      <div class="lib-new-actions"><button type="submit" class="text-btn">Create library</button><button type="button" class="text-btn" data-lib="cancel">Cancel</button></div>
    </form>
    <p class="lib-busy" role="status"></p>`;
  button.after(menu);
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");
  const form = menu.querySelector<HTMLFormElement>(".lib-new")!;
  const items = menu.querySelector<HTMLElement>('[role="menu"]')!;
  const status = menu.querySelector<HTMLElement>(".lib-busy")!;
  let newPath: string | null = null;
  let busy = false;

  const show = (on: boolean) => {
    if (busy) return; // a library being made can't be cancelled: its form stays until it is there
    menu.hidden = !on;
    button.setAttribute("aria-expanded", String(on));
    if (!on) {
      form.hidden = true;
      items.hidden = false;
      newPath = null;
    }
  };

  const lock = (on: boolean) => {
    busy = on;
    button.disabled = on;
    form.inert = on;
    if (!on) status.textContent = "";
  };
  let given = ""; // typed words that the artist lets go
  /** Words typed in the views go with them: asks first. An import's note is saved with its pictures
   * (`thenSwitch`). */
  async function mayGo() {
    const words = (await unsaved()).filter((f) => !f.closest("[data-intake-note]")).map((f) => f.value).join("\n");
    if (words === given) return true;
    const go = await askFirst({ title: "Open the other library without saving what you typed?", body: "It is not saved yet.", ok: "Open without saving", no: "Keep writing", final: true });
    if (go) given = words;
    return go;
  }
  /** `say(false)` while an import still runs, `say(true)` once the switch itself does. `made`: the
   * folder chosen for a new library. */
  async function switchTo(open: () => Promise<LibraryView>, say: (now: boolean) => void, made?: string) {
    if (busy) return;
    lock(true);
    given = "";
    let done = false;
    if (await mayGo()) {
      say(!intake.busy());
      await intake.thenSwitch(async () => {
        try {
          if (!(await mayGo())) throw "The other library was not opened."; // typed during the wait
          say(true);
          const release = holdModal(menu, () => {}); // what is typed or chosen from now on would go with the old library
          const [view, tax] = await open().then(async (v) => [v, await api.getTaxonomy()] as const).finally(release);
          document.querySelectorAll<HTMLElement>(".tx-dialog [data-no]").forEach((b) => b.click()); // a question about the old library's pictures or techniques
          store.reset(view, tax); // the views show view.warning, if any
          const own = made && ownFolder(made, view.root);
          if (own) notice(own);
          done = true;
        } catch (err) {
          notice(`<p>${esc(String(err))}</p>`);
        }
      });
    }
    lock(false);
    if (done) show(false);
    if (document.activeElement === document.body) button.focus(); // locking took the keyboard away
  }

  const onButton = (e: MouseEvent) => {
    if (e.detail > 1) return; // a double-click opens it, and leaves it open (E10-6)
    show(menu.hidden !== false); // closed (hidden may also read "until-found")
    if (!menu.hidden) items.querySelector<HTMLElement>("button")?.focus();
  };
  const onClick = async (e: Event) => {
    const k = (e.target as Element).closest<HTMLElement>("[data-lib]")?.dataset.lib;
    if (k === "cancel") return show(false);
    if (k === "open") {
      show(false);
      const path = await api.pickFolder("Open a Horus library");
      const name = esc(fileName(path ?? ""));
      if (path) await switchTo(() => api.openLibrary(path), (now) => notice(`<p>${now ? `Opening “${name}”…` : `“${name}” opens when the import is done.`}</p>`));
    } else if (k === "new") {
      const path = await api.pickFolder("Choose a folder for the new library");
      if (!path) return show(false);
      newPath = path;
      menu.querySelector("[data-lib-path]")!.textContent = path;
      form.querySelector<HTMLInputElement>('input[name="demo"]')!.checked = false; // unticked by default
      items.hidden = true;
      form.hidden = false;
      show(true);
      form.querySelector<HTMLInputElement>('input[name="demo"]')!.focus();
    }
  };
  const onSubmit = (e: Event) => {
    e.preventDefault();
    const path = newPath;
    const demo = form.querySelector<HTMLInputElement>('input[name="demo"]')!.checked;
    if (!path) return;
    void switchTo(() => api.createLibrary(path, demo), (now) => {
      status.textContent = !now ? "The new library is made when the import is done." : demo ? SEEDING : "Creating the library…";
    }, path);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      show(false);
      return button.focus();
    }
    const all = [...items.querySelectorAll<HTMLElement>("button")], i = all.indexOf(e.target as HTMLElement);
    const to = ({ ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: all.length - 1 } as Record<string, number>)[e.key];
    if (i < 0 || to === undefined) return;
    e.preventDefault();
    all[(to + all.length) % all.length].focus();
  };
  /** It covers the page, so it closes once the keyboard is on something else (E1-2). */
  const onLeave = (e: FocusEvent) => {
    const to = e.relatedTarget as Node | null;
    if (to && to !== button && !menu.contains(to)) show(false);
  };
  const onOutside = (e: Event) => {
    if (!menu.hidden && !menu.contains(e.target as Node) && !button.contains(e.target as Node)) show(false);
  };

  button.addEventListener("click", onButton);
  menu.addEventListener("click", onClick);
  form.addEventListener("submit", onSubmit);
  menu.addEventListener("keydown", onKey);
  menu.addEventListener("focusout", onLeave);
  document.addEventListener("pointerdown", onOutside);
  return {
    destroy() {
      button.removeEventListener("click", onButton);
      document.removeEventListener("pointerdown", onOutside);
      menu.remove();
    },
  };
}
