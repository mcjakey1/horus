// The window's close was stopped because the final save failed (B5, Review Focus 2). Rust
// keeps the window open; this asks what to do. Styled with the first-run sheet's classes.
import type { Api } from "./api";
import { askFirst } from "./confirm";
import { esc } from "./esc";
import { noticeIn } from "./importer";

type Field = HTMLInputElement | HTMLTextAreaElement;
const FIELDS = 'textarea, input[type="text"], input:not([type])';
/** They save when they lose the keyboard. */
const SAVES_ITSELF = ".insp-field, .bd-rename";
/** Fields with something typed in them that is saved nowhere yet. A search, or the name of a board
 * that is still to be made, is no loss. */
function typed(): Field[] {
  const plain = (s: string) => s.replace(/[\r\n]/g, ""); // a field rewrites line breaks by itself
  const all = [...document.querySelectorAll<Field>(FIELDS)];
  return all.filter((f) => plain(f.value) !== plain(f.defaultValue) && !f.matches(".le-q, .bm-name, .bd-new-name"));
}
/** The same, once the fields that save themselves have had the time to. */
export async function unsaved(): Promise<Field[]> {
  const at = document.activeElement as HTMLElement | null;
  if (at?.matches(FIELDS)) at.blur();
  for (let i = 0; i < 20 && typed().some((f) => f.matches(SAVES_ITSELF)); i++) await new Promise((r) => setTimeout(r, 50));
  return typed();
}
const WAITING = "Horus closes as soon as it has finished copying your pictures. If that takes too long, close the window again.";

/** A failed background save is shown at once, not only at close (SPEC §9, §11), above whatever the
 * notice says; the next good save takes it away again. A close that waits for a running import or
 * export says so (I1), in first run too (S1-2), and one that would lose typed words asks (E8-1). */
export function wireSaveStatus(root: HTMLElement, api: Api): () => void {
  const notice = root.querySelector<HTMLElement>("#import-notice")!;
  const body = notice.querySelector<HTMLElement>("[data-body]")!;
  const say = noticeIn(root);
  const offs: (() => void)[] = [];
  let gone = false;
  const keep = (u: () => void) => (gone ? u() : offs.push(u));
  let told = false; // what Rust knows about typed words
  const tell = (on: boolean) => ((told = on), void api.setTyping(on).catch(() => {}));
  // Only typing sets it. A field that went away is noticed at the close, before the question.
  const onInput = () => {
    const now = typed().length > 0;
    if (now !== told) tell(now);
  };
  document.addEventListener("input", onInput);
  offs.push(() => document.removeEventListener("input", onInput));
  let asking = false;
  async function onWaiting() {
    if (typed().length) tell(true); // at every close: Rust takes silence for a window that hangs
    if (asking) return;
    asking = true;
    const at = document.activeElement as HTMLElement | null;
    const close = !(await unsaved()).length || (await askFirst({ title: "Close Horus without saving what you typed?", body: "It is not saved yet.", ok: "Close without saving", no: "Keep writing", final: true }));
    asking = false;
    if (at?.isConnected) at.focus();
    if (!close) return void api.stayOpen().catch(() => {});
    for (const f of typed()) f.defaultValue = f.value; // given up: the next close doesn't ask again
    const first = root.querySelector<HTMLElement>("#fr-status");
    if (first) first.textContent = WAITING;
    else say(`<p data-close-waiting>${WAITING}</p>`);
    tell(false); // with nothing else to wait for, the window closes now
  }
  void api.onCloseWaiting(() => void onWaiting()).then(keep);
  void api
    .onSaveStatus((s) => {
      const line = body.querySelector("[data-save-failed]");
      if (!s.ok) {
        const reason = (s.message ?? "an unknown error").replace(/\.$/, "");
        const html = `<p data-save-failed>Couldn't save your last changes: ${esc(reason)}. Horus tries again every few seconds, and before it closes.</p>`;
        if (notice.hidden) return say(html);
        line?.remove();
        body.insertAdjacentHTML("afterbegin", html);
      } else if (line) {
        line.remove();
        notice.hidden ||= !body.firstChild;
      }
    })
    .then(keep);
  return () => {
    gone = true;
    offs.forEach((u) => u());
  };
}

export function mountSaveDialog(root: HTMLElement, api: Api): () => void {
  let el: HTMLElement | null = null;
  let shell: HTMLElement[] = [];
  let off: (() => void) | null = null;
  let gone = false;
  void api.onSaveFailed((message) => show(message)).then((u) => (gone ? u() : (off = u)));

  function show(reason: string) {
    if (!el) {
      shell = ([...root.children] as HTMLElement[]).filter((x) => !x.inert);
      shell.forEach((x) => (x.inert = true));
      el = document.createElement("div");
      el.className = "firstrun";
      el.setAttribute("role", "alertdialog");
      el.setAttribute("aria-modal", "true");
      el.setAttribute("aria-labelledby", "sd-title");
      el.setAttribute("aria-describedby", "sd-reason");
      el.innerHTML = `<div class="fr-sheet">
        <h1 class="fr-title" id="sd-title">Your changes are not saved</h1>
        <p class="fr-error" id="sd-reason"></p>
        <div class="fr-row">
          <button class="fr-go" data-retry>Try again</button>
          <button class="fr-btn" data-quit>Quit without saving</button>
        </div>
      </div>`;
      el.addEventListener("click", (e) => {
        const t = e.target as Element;
        if (t.closest("[data-retry]")) api.retrySave().catch((err) => show(String(err)));
        else if (t.closest("[data-quit]")) void api.exitWithoutSaving();
      });
      root.append(el);
    }
    el.querySelector("#sd-reason")!.innerHTML = `Couldn't save your last changes: ${esc(reason.replace(/\.$/, ""))}.`;
    el.querySelector<HTMLElement>("[data-retry]")!.focus();
  }

  return () => {
    gone = true;
    off?.();
    el?.remove();
    shell.forEach((x) => (x.inert = false));
  };
}
