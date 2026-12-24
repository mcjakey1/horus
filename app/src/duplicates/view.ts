// "Find duplicates…" (p12, A13): pictures that look the same, side by side. Nothing happens by
// itself: the artist picks which one stays and which merge into it, or keeps them all. A merge is
// one undo step, and an undo brings its group back here too.
import type { Api, DupGroup, Reference } from "../api";
import { esc } from "../esc";
import { badgeHTML, midHTML, tipOf } from "../grid/label";
import { nameAmong } from "../importer";
import { holdModal } from "../modal";
import type { Store } from "../store";

const SURE: Record<DupGroup["certainty"], [head: string, line: string]> = {
  same: ["The same picture", "Every pixel matches."],
  likely: ["Very likely the same picture", "Saved again, or at another size."],
  maybe: ["Maybe the same picture", "Look closely: these can be different shots or versions."],
};
const s = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** `known`: groups found already (an import's look-alikes); without it every picture is compared. */
export function openDuplicates(api: Api, store: Store, known?: DupGroup[]): { close(): void } {
  const opener = document.activeElement as HTMLElement | null;
  const el = document.createElement("div");
  el.className = "settings dups";
  el.setAttribute("role", "dialog"); // not an alertdialog: Ctrl+Z works in here
  el.setAttribute("aria-modal", "true");
  el.setAttribute("aria-labelledby", "dup-title");
  el.tabIndex = -1;
  el.innerHTML = `<div class="st-sheet dup-sheet">
    <div class="st-head"><h1 class="st-title" id="dup-title">Duplicates</h1><button type="button" class="text-btn" data-close>Close</button></div>
    <p class="dup-said" role="status"></p>
    <div class="dup-list"></div>
  </div>`;
  document.body.append(el);
  const list = el.querySelector<HTMLElement>(".dup-list")!;
  const say = (t: string) => (el.querySelector(".dup-said")!.textContent = t);
  let groups: DupGroup[] = known ?? [];
  let found = !!known;
  const kept = new Set<DupGroup>(); // "Keep all", for this visit
  const keep = new Map<DupGroup, string>(); // the picture that stays, once the artist picked
  const ticks = new Map<DupGroup, Set<string>>(); // the pictures that merge, once the artist changed them
  let busy = false;
  let open = true;

  /** Still in the library, and on the board under "Show only this board" (P10-6). An import's new
   * picture, the first of its pair, is on no board yet and shows all the same. */
  const alive = (g: DupGroup) => g.ids.flatMap((id, k) => ((store.inScope(id) || (known && !k)) && store.refs.get(id)) || []);
  const shown = () => groups.filter((g) => !kept.has(g) && alive(g).length > 1);
  /** Offered first: the one with the most work in it, then the largest. */
  const best = (refs: Reference[]) => [...refs].sort((a, b) => b.tags.length - a.tags.length || b.width * b.height - a.width * a.height)[0].id;
  const picked = (g: DupGroup) => {
    const refs = alive(g), id = keep.get(g);
    return id && refs.some((r) => r.id === id) ? id : best(refs);
  };
  /** All of them at first, unless Horus only thinks they may be the same. */
  const ticked = (g: DupGroup) => ticks.get(g) ?? new Set(g.certainty === "maybe" ? [] : g.ids);
  const dropping = (g: DupGroup) => alive(g).map((r) => r.id).filter((id) => id !== picked(g) && ticked(g).has(id));

  function render() {
    const gs = shown();
    list.innerHTML = gs
      .map((g) => {
        const i = groups.indexOf(g), [head, line] = SURE[g.certainty];
        const tiles = alive(g)
          .map((r) => {
            const boards = store.boards.filter((b) => b.referenceIds.includes(r.id)).length;
            const name = nameAmong(r, alive(g));
            return `<div class="dup-pic"><label class="dup-one" title="${esc(tipOf(r))}"><span class="dup-plate"><img src="${esc(api.assetUrl(r.thumb256))}" alt="${esc(name)}" loading="lazy" decoding="async">${badgeHTML(r)}</span>
              <span class="dup-name"><input type="radio" name="dup-${i}" value="${esc(r.id)}"${r.id === picked(g) ? " checked" : ""}> ${midHTML(name)}</span>
              <span class="dup-line">${r.folder ? midHTML(r.folder) : ""}<span class="mono">${r.width} × ${r.height}</span> · ${s(r.tags.length, "tag")}, ${s(boards, "board")}</span></label>
              <label class="dup-tick"><input type="checkbox" data-tick="${esc(r.id)}" aria-label="Merge this one: ${esc(name)}"${ticked(g).has(r.id) ? " checked" : ""}> Merge this one</label></div>`;
          })
          .join("");
        return `<section class="dup-group" data-g="${i}" aria-label="${head}"><h2 class="dup-head">${head}</h2><p class="dup-why">${line} Choose the one to keep, and tick the ones to merge into it.</p>
          <div class="dup-pics" role="radiogroup" aria-label="Keep">${tiles}</div>
          <div class="dup-acts"><button type="button" class="fr-btn" data-merge${dropping(g).length ? "" : " disabled"}>Merge the ticked ones into the chosen one</button><button type="button" class="text-btn" data-keep>Keep all</button></div></section>`;
      })
      .join("");
  }
  const count = () => {
    const n = shown().length;
    return n ? `${s(n, "group")} to look at. Merging keeps all tags, notes, links and boards, and moves the ones you merge to the Trash.` : "Nothing left to look at.";
  };
  /** The group that took the place of the one just dealt with, or Close. */
  const focusAt = (k: number) => {
    const gs = list.querySelectorAll<HTMLElement>(".dup-group");
    (gs[Math.min(k, gs.length - 1)]?.querySelector<HTMLElement>("[type=radio]:checked") ?? el.querySelector<HTMLElement>("[data-close]"))!.focus();
  };

  el.addEventListener("change", (e) => {
    const r = e.target as HTMLInputElement, box = r.closest<HTMLElement>("[data-g]");
    const g = groups[Number(box?.dataset.g)];
    if (!g) return;
    const id = r.dataset.tick;
    if (id === undefined) keep.set(g, r.value);
    else {
      const on = new Set(ticked(g));
      if (r.checked) on.add(id);
      else on.delete(id);
      ticks.set(g, on);
    }
    box!.querySelector<HTMLButtonElement>("[data-merge]")!.disabled = !dropping(g).length;
  });
  el.addEventListener("click", (e) => {
    const t = e.target as Element;
    if (t.closest("[data-close]")) return close();
    const g = groups[Number(t.closest<HTMLElement>("[data-g]")?.dataset.g)];
    if (!g || busy) return;
    const k = shown().indexOf(g);
    if (t.closest("[data-keep]")) {
      kept.add(g);
      render();
      say(count());
      focusAt(k);
    } else if (t.closest("[data-merge]")) {
      const id = picked(g), drop = dropping(g);
      if (!drop.length) return;
      busy = true;
      api.mergeReferences(id, drop).then(
        (c) => {
          busy = false;
          store.apply(c);
          if (!open) return;
          say(`Merged ${s(drop.length + 1, "picture")} into ${store.refs.get(id)?.title ?? "one"}. Ctrl+Z undoes it.`);
          focusAt(k);
        },
        () => {
          busy = false;
          say("That merge didn't save. Try again.");
        },
      );
    }
  });
  el.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return; // the undo keys go on to the document
    e.preventDefault();
    e.stopPropagation();
    close();
  });

  const unsubscribe = store.subscribe((c) => {
    if (c.reset) return close();
    const g = (document.activeElement as Element | null)?.closest<HTMLElement>(".dups [data-g]");
    const at = g ? [...list.children].indexOf(g) : -1;
    render(); // a merge takes its group away; an undo brings it back
    if (at >= 0) focusAt(at);
    if (found) say(count());
  });
  function close() {
    if (!open) return;
    open = false;
    unsubscribe();
    release();
    el.remove();
    if (opener?.isConnected) opener.focus();
  }
  const release = holdModal(el, close);
  el.querySelector<HTMLElement>("[data-close]")!.focus();
  if (known) {
    render();
    say(count());
    focusAt(0);
  } else {
    say("Comparing every picture. This can take a moment.");
    api.findDuplicates().then(
      (gs) => {
        if (!open) return;
        groups = gs;
        found = true;
        render();
        say(shown().length ? count() : `No duplicates found${store.scope === null ? "" : " on this board"}.`);
        if (shown().length) focusAt(0);
      },
      () => open && say("Horus couldn't compare the pictures. Close this and try again."),
    );
  }
  return { close };
}
