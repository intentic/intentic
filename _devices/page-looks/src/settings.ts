import type { Bar } from "./bar/shortcuts.js";
import type { Look } from "./dark/engine.js";
import type { Taken } from "./hidden/picker.js";
import type { Reads } from "./reading/readable.js";
import type { Stands } from "./stands/standing.js";
import type { Words } from "./translate/parts.js";
import type { Written } from "./translate/written.js";

/** What the person chose, as the app hands it to every page (`looks.rs`). */
export interface Settings {
    readonly dark: {
        /** Whether light pages are shown in the dark, for a site they said nothing of. */
        readonly on: boolean;
        /** The sites they did say it of, by host without `www.`. */
        readonly sites: Readonly<Record<string, boolean>>;
    };
}

/** What a page asks the app, which answers by the number it came with. */
export type Asked =
    /** A stylesheet, a picture or its site's manifest, which it may name and not read. */
    | { readonly say: `fetch`; readonly what: `style` | `picture` | `manifest`; readonly url: string }
    /** What to hide at `url`, its own address. */
    | { readonly say: `hide`; readonly url: string }
    /** Which of these classes and ids it met are adverts wherever they are. */
    | { readonly say: `classes`; readonly url: string; readonly classes: readonly string[]; readonly ids: readonly string[] }
    /** Which of the pictures and frames it has nothing to show for it was not let have. */
    | { readonly say: `stopped`; readonly url: string; readonly pictures: readonly string[]; readonly frames: readonly string[] }
    /** How to tell the site no where it asks about cookies at `url`: the page itself, or a frame of it. */
    | { readonly say: `cookies`; readonly url: string; readonly top: boolean }
    /** What the person took out of this site's pages by hand (hidden/hidden.ts), and whether they are at it. */
    | { readonly say: `hidden`; readonly url: string }
    /** What `code` comes to in the page's own world. */
    | { readonly say: `run`; readonly code: string; readonly top: boolean }
    /** These words in the person's language, since they asked for that the `turn`th time. */
    | { readonly say: `translate`; readonly turn: number; readonly texts: readonly Words[] };

/** What a page says to the app. */
export type Word =
    | { readonly say: `look`; readonly look: Look }
    | { readonly say: `open`; readonly url: string; readonly front: boolean }
    | { readonly say: `toward`; readonly url: string }
    /** A press takes it on without loading, and what comes next is on its way, or is there (moves.ts). */
    | { readonly say: `moves`; readonly on: boolean }
    /** A site that asked about cookies was told no. */
    | { readonly say: `refused` }
    /** The person pointed at this to have it out (hidden/picker.ts), or pressed Escape. */
    | ({ readonly say: `hides` } & Taken)
    | { readonly say: `picked` }
    | Stands
    | Reads
    | Written
    | Bar
    | (Asked & { readonly id: number });

/** The site whose page this is, for a frame its page's: what is chosen for a site holds for all that it shows. */
export const siteOf = ({
    hostname,
    ancestorOrigins,
}: {
    readonly hostname: string;
    readonly ancestorOrigins?: DOMStringList | undefined;
}): string => {
    const top = ancestorOrigins?.item((ancestorOrigins.length ?? 0) - 1);
    const host = top === undefined || top === null || !URL.canParse(top) ? hostname : new URL(top).hostname;
    return host.replace(/^www\./, ``);
};

export const darkFor = ({ dark }: Settings, at: Parameters<typeof siteOf>[0]): boolean => dark.sites[siteOf(at)] ?? dark.on;
