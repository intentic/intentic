import type { InvokeArgs } from "@tauri-apps/api/core";
import { installUi } from "@intentic/ui";
import { createApp, h, type App } from "vue";
import FilePicker from "../src/picker/FilePicker.vue";
import type { PickCard, PickerEntry, PickerListing, PickerPlace, PickerRefusal, Want } from "../src/picker/picker";

// THE APP'S OWN FILE PICKER, STOOD IN FOR (devDesktop.ts): on Intentic OS every pick is a card the app draws
// (src-tauri/src/picker.rs, src/picker/FilePicker.vue); here the same card is laid over the page, on a small made-up
// Linux disk, so it can be looked at in a browser. `?picker=system` answers at once instead, as the stand-in for the
// system's dialog, which a browser cannot show, always did.

const HOME = `/home/ada`;
const NOW = Date.now();
const DAY = 86_400_000;

/** An entry of the made-up disk: a folder of entries, or a file of so many bytes. `.`-names are hidden. */
type Node = { readonly kind: `folder`; readonly entries: Readonly<Record<string, Node>> } | { readonly kind: `file`; readonly size: number };

const dir = (entries: Readonly<Record<string, Node>> = {}): Node => ({ kind: `folder`, entries });
const file = (size: number): Node => ({ kind: `file`, size });

const DISK: Node = dir({
    home: dir({
        ada: dir({
            ".config": dir({ intentic: dir({ "settings.json": file(1_204) }) }),
            ".bashrc": file(3_771),
            code: dir({
                intentic: dir({ "README.md": file(13_700), "package.json": file(5_800), src: dir(), docs: dir() }),
                shop: dir({ "index.html": file(2_048), "checkout.ts": file(9_310) }),
                "my-app": dir({ "main.py": file(640) }),
                "notes-2026": dir(),
            }),
            Documents: dir({ "Taxes 2026": dir({ "receipts.pdf": file(812_000) }), "thesis.docx": file(2_400_000), "plan.md": file(4_200) }),
            Downloads: dir({
                "urlopy-2026-12.xlsx": file(48_300),
                "intentic-os.iso": file(2_147_483_648),
                "photo 2.jpg": file(3_100_000),
                "photo 10.jpg": file(2_900_000),
            }),
            Desktop: dir(),
            Pictures: dir({ holidays: dir() }),
            "todo.txt": file(312),
        }),
    }),
    run: dir({ media: dir({ ada: dir({ KINGSTON: dir({ DCIM: dir({ "IMG_0001.JPG": file(4_100_000) }), "backup.zip": file(640_000_000) }) }) }) }),
    etc: dir({ hostname: file(12), "os-release": file(400) }),
    root: dir(),
    usr: dir({ bin: dir(), lib: dir() }),
    var: dir(),
});

const PLACES: readonly PickerPlace[] = [
    { kind: `home`, name: ``, path: HOME },
    { kind: `drive`, name: `KINGSTON`, path: `/run/media/ada/KINGSTON` },
    { kind: `computer`, name: ``, path: `/` },
];

/** A path as picker.rs `resolve` reads it: `~`, relative to `from`, `.` and `..` undone by name. */
const resolvePath = (typed: string, from: string | null): string => {
    const text = typed.trim();
    let raw = text.startsWith(`/`) ? text : `${from ?? HOME}/${text}`;
    if (text === `~` || text.startsWith(`~/`)) {
        raw = `${HOME}/${text.slice(1)}`;
    }
    const parts: string[] = [];
    for (const part of raw.split(`/`)) {
        if (part === `..`) {
            parts.pop();
        } else if (part !== `` && part !== `.`) {
            parts.push(part);
        }
    }
    return `/${parts.join(`/`)}`;
};

const refused = (kind: PickerRefusal[`kind`], path: string): PickerRefusal => ({ kind, path, detail: `the dev stand-in's disk` });

/** What lies at `path` on the made-up disk. */
const nodeAt = (path: string): Node | undefined =>
    path
        .split(`/`)
        .filter((part) => part !== ``)
        .reduce<Node | undefined>((here, part) => (here?.kind === `folder` ? here.entries[part] : undefined), DISK);

const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: `base` });

const listingOf = (path: string, hidden: boolean): PickerListing => {
    // `/root` is not this user's to read, as on any Linux.
    if (path === `/root`) {
        throw refused(`denied`, path);
    }
    const here = nodeAt(path);
    if (here === undefined) {
        throw refused(`missing`, path);
    }
    if (here.kind === `file`) {
        throw refused(`notFolder`, path);
    }
    const all = Object.entries(here.entries);
    const shown = all.filter(([name]) => hidden || !name.startsWith(`.`));
    const entries = shown.map(([name, node], index): PickerEntry => ({
        name,
        kind: node.kind,
        size: node.kind === `file` ? node.size : null,
        modified: NOW - ((index * 7 + name.length) % 40) * DAY - index * 3_600_000,
        link: false,
        broken: false,
    }));
    entries.sort((one, other) => Number(one.kind !== `folder`) - Number(other.kind !== `folder`) || natural.compare(one.name, other.name));
    return { path, parent: path === `/` ? null : resolvePath(`..`, path), entries, hidden: all.length - shown.length, truncated: false };
};

const answerFits = (want: Want, path: string): void => {
    const here = nodeAt(path);
    if (here === undefined) {
        throw refused(`missing`, path);
    }
    if (here.kind !== want) {
        throw refused(`wrongKind`, path);
    }
};

/* THE CARD LAID OVER THE PAGE. */

interface Open {
    readonly card: PickCard;
    readonly app: App;
    readonly host: HTMLElement;
    readonly done: (path: string | null) => void;
}

let shown: Open | undefined;

const close = (path: string | null): void => {
    const open = shown;
    shown = undefined;
    if (open !== undefined) {
        open.app.unmount();
        open.host.remove();
        open.done(path);
    }
};

/** Whether picks draw the app's card here (`?picker=app`, the default) or answer at once as the system's dialog did. */
export const PICKER_CASES = [`app`, `system`] as const;
export type PickerCase = (typeof PICKER_CASES)[number];

/** The card over the page, answering once with the path chosen or null. A second pick while one is up answers null. */
const devPick = (want: Want, title: string | null = null): Promise<string | null> => {
    if (shown !== undefined) {
        return Promise.resolve(null);
    }
    return new Promise((settle) => {
        const card: PickCard = { want, many: false, title, start: HOME };
        const host = document.createElement(`div`);
        // The page's own stylesheet may not carry arbitrary sizes, so the overlay is laid out inline.
        host.setAttribute(`style`, `position:fixed;inset:0;z-index:2147483000;display:grid;place-items:center;background:rgb(0 0 0 / 0.35)`);
        host.dataset[`test`] = `dev-picker`;
        const frame = document.createElement(`div`);
        frame.setAttribute(`style`, `width:min(760px,calc(100vw - 32px));height:min(520px,calc(100vh - 32px))`);
        host.append(frame);
        document.body.append(host);
        const app = createApp({ render: () => h(FilePicker, { card }) });
        installUi(app);
        app.mount(frame);
        shown = { card, app, host, done: settle };
    });
};

/** The path the page sent, and the folder it is relative to; null for one not sent. */
const sentPath = (args: InvokeArgs | undefined): string | null =>
    args !== undefined && `path` in args && args[`path`] !== null ? String(args[`path`]) : null;
const sentFrom = (args: InvokeArgs | undefined): string | null =>
    args !== undefined && `from` in args && args[`from`] !== null ? String(args[`from`]) : null;

let pickerCase: PickerCase = `app`;
/** The folder `?picker=system` answers the first task's pick with, at once. */
let systemFolder = HOME;

/** How picks are answered for this tab (devDesktop.ts reads `?picker=` at install). */
export const choosePicker = (chosen: PickerCase, folder: string): void => {
    pickerCase = chosen;
    systemFolder = folder;
};

/** An answer of nothing that is still an answer: a bare null would fall through devDesktop.ts's `??` chain of verbs. */
const NOTHING: Promise<null> = Promise.resolve(null);

const sentFolder = (args: InvokeArgs | undefined): boolean => args !== undefined && `folder` in args && args[`folder`] === true;
const sentTitle = (args: InvokeArgs | undefined): string | null =>
    args !== undefined && `title` in args && args[`title`] !== null ? String(args[`title`]) : null;

const sentPaths = (args: InvokeArgs | undefined): readonly string[] =>
    args !== undefined && `paths` in args && Array.isArray(args[`paths`]) ? args[`paths`].map(String) : [];

/** Every pick the page asks the app for, and the card's own three commands answered from the made-up disk; undefined
 *  for any other command. */
export const pickVerb = (
    command: string,
    args: InvokeArgs | undefined,
): readonly PickerPlace[] | PickerListing | Promise<string | null> | string | undefined => {
    const card = pickerCase === `app`;
    switch (command) {
        case `first_task_pick_folder`:
            return card ? devPick(`folder`) : systemFolder;
        case `pick_path`:
            return card ? devPick(sentFolder(args) ? `folder` : `file`, sentTitle(args)) : NOTHING;
        case `local_pick`:
            // The app answers at once and shows what was chosen later; here it is said on the console.
            if (!card) {
                return undefined;
            }
            void devPick(sentFolder(args) ? `folder` : `file`).then((path) => console.warn(`[dev desktop] picked`, path));
            return NOTHING;
        case `picker_places`:
            return PLACES;
        case `picker_list`:
            return listingOf(resolvePath(sentPath(args) ?? ``, sentFrom(args)), args !== undefined && `hidden` in args && args[`hidden`] === true);
        case `picker_answer`: {
            const asked = sentPaths(args)[0];
            const path = asked === undefined ? null : resolvePath(asked, null);
            if (path !== null && shown !== undefined) {
                answerFits(shown.card.want, path);
            }
            close(path);
            return NOTHING;
        }
        default:
            return undefined;
    }
};
