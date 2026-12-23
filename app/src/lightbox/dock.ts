// The lightbox with the technique picker docked in its side slot (Plan 4 Task 7, R23): lifted out
// of the Reference view so the Reference view and Compare share one copy. It owns its docked
// picker, never nulls a newer one, and closes it when the lightbox closes.
import type { Api } from "../api";
import type { Store } from "../store";
import { mountPicker } from "../tagging/picker";
import { openLightbox, type Steps } from "./view";

export function openLightboxWithPicker(
  api: Api,
  store: Store,
  refId: string,
  /** `list`: the pictures Previous and Next step through (a board's); without one there are no buttons.
   * `onClose` gets the picture that was showing. */
  deps: { beforePicker?(): void; onClose?(last: string): void; open?(id: string): void; list?: string[] },
): { close(): void } {
  let stepping = false; // the caller's onClose waits for the last picture
  let cur = openOne(refId);
  return { close: () => cur.close() };

  function openOne(id: string) {
    const list = deps.list?.filter((x) => x === id || store.refs.has(x));
    const at = list?.indexOf(id) ?? -1;
    const go = (to: string | undefined) =>
      to === undefined ? undefined : () => {
        stepping = true;
        cur.close(); // focus goes back to the opener, which the next one then takes over
        stepping = false;
        cur = openOne(to);
      };
    return dockOne(api, store, id, {
      ...deps,
      steps: list && at >= 0 ? { prev: go(list[at - 1]), next: go(list[at + 1]) } : undefined,
      onClose: () => void (stepping || deps.onClose?.(id)),
    });
  }
}

function dockOne(
  api: Api,
  store: Store,
  refId: string,
  deps: { beforePicker?(): void; onClose?(): void; open?(id: string): void; steps?: Steps },
): { close(): void } {
  let picker: ReturnType<typeof mountPicker> | null = null;
  const closePicker = () => {
    picker?.close();
    picker = null;
  };
  return openLightbox(api, store, refId, {
    open: deps.open,
    steps: deps.steps,
    closePicker,
    openPicker: (opts) => {
      deps.beforePicker?.(); // e.g. the Reference view's margin picker closes first
      closePicker();
      // Docked inside the modal so it can be reached and focus stays trapped.
      const slot = document.querySelector<HTMLElement>(".lightbox .lb-side");
      if (!slot) return;
      const mine = mountPicker(slot, api, store, {
        ...opts,
        onDone: closePicker,
        onClose: () => void (picker === mine && (picker = null)), // never null a newer picker
      });
      picker = mine;
    },
    // The docked picker left with the lightbox's DOM: close it so it unsubscribes.
    onClose: () => {
      closePicker();
      deps.onClose?.();
    },
  });
}
