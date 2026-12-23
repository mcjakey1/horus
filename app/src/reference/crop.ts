// "Use this region on its own" (artist update t11), from a callout and from the lightbox: the
// region saved as a new picture linked to its source, one undo step.
import type { Api, Reference, Region } from "../api";
import type { Store } from "../store";

/** The new picture's id (null if Rust named none) and title. Rejects with Rust's own words. */
export async function cropRegion(api: Api, store: Pick<Store, "apply">, ref: Reference, region: Region): Promise<{ id: string | null; title: string }> {
  const title = `${ref.title.slice(0, 190)}, detail`; // titles are capped at 200
  const c = await api.cropReference(ref.id, region, title);
  store.apply(c);
  return { id: c.created ?? null, title };
}
