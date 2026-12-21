import type { RegistryEntry } from "@intentic/registry";
import { markArtUrl } from "../registry";

// A listing's mark in the gallery: the site's own drawing for it (src/assets/extensions/<registry id>.svg, one style
// across the set), else the art its author shipped in the manifest. Undefined draws the plain extensions glyph.

const DRAWN = import.meta.glob<string>("../../assets/extensions/*.svg", { query: "?url", import: "default", eager: true });

const byName = new Map(Object.entries(DRAWN).map(([path, url]) => [path.slice(path.lastIndexOf("/") + 1, -".svg".length), url]));

export const galleryMarkUrl = (entry: RegistryEntry): string | undefined => byName.get(entry.name) ?? markArtUrl(entry);
