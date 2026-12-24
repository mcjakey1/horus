// A yes or no question that must be read: what happens, in one or two plain sentences.
import { esc } from "./esc";
import { holdModal } from "./modal";

/** `no`: Cancel's own words. `final`: it can't be undone, so Cancel has the focus. Focus returns to the opener. */
export function askFirst(o: { title: string; body: string; ok: string; no?: string; final?: boolean }): Promise<boolean> {
  const opener = document.activeElement as HTMLElement | null;
  const el = document.createElement("div");
  el.className = "tx-dialog";
  el.setAttribute("role", "alertdialog");
  el.setAttribute("aria-modal", "true");
  el.setAttribute("aria-labelledby", "ask-title");
  el.setAttribute("aria-describedby", "ask-body");
  el.innerHTML = `<div class="tx-sheet"><h2 class="tx-title" id="ask-title">${esc(o.title)}</h2><p class="ask-body" id="ask-body">${esc(o.body)}</p>
    <div class="tx-actions"><button type="button" class="fr-btn" data-yes>${esc(o.ok)}</button><button type="button" class="text-btn" data-no>${esc(o.no ?? "Cancel")}</button></div></div>`;
  document.body.append(el);
  return new Promise((resolve) => {
    const release = holdModal(el, () => close(false));
    const close = (yes: boolean) => {
      release();
      el.remove();
      if (opener?.isConnected) opener.focus();
      resolve(yes);
    };
    el.addEventListener("keydown", (e) => {
      e.stopPropagation(); // the view behind never hears it
      if (e.key === "Escape") return (e.preventDefault(), close(false));
    });
    el.querySelector("[data-yes]")!.addEventListener("click", () => close(true));
    el.querySelector("[data-no]")!.addEventListener("click", () => close(false));
    el.querySelector<HTMLElement>(o.final ? "[data-no]" : "[data-yes]")!.focus();
  });
}
