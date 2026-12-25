// WHAT A SITE HAS ON THE BROWSER'S BAR, after its address: the shortcuts its web app manifest names, which is where a site
// already says what it is opened for ("New post", "Notifications"). Each is an address of its own and a name; the browser draws
// them (the app's browser/bar.rs), so a site puts nothing of its own there, and nothing of its own runs as one is pressed.

export interface Shortcut {
    readonly label: string;
    readonly url: string;
}

export interface Bar {
    readonly say: `bar`;
    readonly page: string;
    readonly items: readonly Shortcut[];
}

/** More than these are a menu, which a site draws itself. */
const MOST = 4;
const LONGEST = 60;

const wordOf = (value: unknown): string | undefined => {
    const word = typeof value === `string` ? value.replace(/\s+/gu, ` `).trim() : ``;
    return word === `` || word.length > LONGEST ? undefined : word;
};

const urlOf = (value: unknown, from: string, page: string): string | undefined => {
    if (typeof value !== `string` || !URL.canParse(value, from)) {
        return undefined;
    }
    const url = new URL(value, from);
    // A manifest may be kept anywhere; what it opens is the site's own.
    return url.origin === new URL(page).origin ? url.href : undefined;
};

/** The shortcuts `manifest` names, read at the address `from`, for the site `page` is of. */
export const shortcutsIn = (manifest: unknown, from: string, page: string): readonly Shortcut[] => {
    const named = (manifest as { readonly shortcuts?: unknown } | null | undefined)?.shortcuts;
    if (!Array.isArray(named)) {
        return [];
    }
    const found = new Map<string, Shortcut>();
    for (const one of named as readonly (Readonly<Record<string, unknown>> | null)[]) {
        const label = wordOf(one?.[`short_name`]) ?? wordOf(one?.[`name`]);
        const url = urlOf(one?.[`url`], from, page);
        if (label !== undefined && url !== undefined && !found.has(url)) {
            found.set(url, { label, url });
        }
    }
    return [...found.values()].slice(0, MOST);
};

const parsed = (text: string): unknown => {
    try {
        return JSON.parse(text) as unknown;
    } catch {
        // allow(silent-catch): a manifest that is none names nothing.
        return undefined;
    }
};

/** Says what the page's site has there, once for each document: nothing too, for the one before may have had some. */
export class Shortcuts {
    constructor(
        private readonly say: (word: Bar) => void,
        private readonly fetchManifest: (url: string) => Promise<string | undefined>,
    ) {}

    begin(): void {
        if (document.readyState === `loading`) {
            document.addEventListener(`DOMContentLoaded`, () => void this.look(), { once: true });
        } else {
            void this.look();
        }
    }

    private async look(): Promise<void> {
        const of = document;
        const page = location.href;
        const from = /^https?:$/u.test(location.protocol) ? of.querySelector<HTMLLinkElement>(`link[rel~="manifest" i][href]`)?.href : undefined;
        const text = from === undefined ? undefined : await this.fetchManifest(from);
        if (of === document) {
            this.say({ say: `bar`, page, items: from === undefined || text === undefined ? [] : shortcutsIn(parsed(text), from, page) });
        }
    }
}
