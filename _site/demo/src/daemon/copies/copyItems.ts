import type { AppMark } from "@intentic/sandbox-contract/schemas/native-apps";
import type { CopyItem, CopyItemKind } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { DEMO_LISTINGS } from "../apps/appsCatalog";

// WHAT ada-laptop HAS, as the copy page lists it: an ordinary person's sandbox after a few months of work. Every kind the
// daemon knows is here once at least, and each of the four ways an item can stand beside what is here already: new, the
// same, different, and one that cannot be copied.

const MB = 1_048_576;
const GB = 1024 * MB;
const DAY = 86_400_000;
const AT = Date.UTC(2026, 11, 27, 9, 0);

const markOf = (listing: string): AppMark => DEMO_LISTINGS.find((entry) => entry.id === listing)?.mark ?? { color: `#64748B` };

type More = Partial<Omit<CopyItem, `id` | `kind` | `label`>>;

const item = (kind: CopyItemKind, name: string, label: string, bytes: number, more: More = {}): CopyItem => ({
    id: `${kind}:${name}`,
    kind,
    label,
    // Whole bytes, as the wire takes them.
    bytes: Math.round(bytes),
    credentials: false,
    state: `new`,
    recommended: (more.state ?? `new`) === `new`,
    signInAgain: false,
    expandable: false,
    ...more,
});

const app = (listing: string, label: string, bytes: number, more: More = {}): CopyItem =>
    item(`app`, listing, label, bytes, { credentials: true, mark: markOf(listing), ...more });

const folder = (path: string, bytes: number, more: More = {}): CopyItem =>
    item(`files`, path, path.split(`/`).at(-1) ?? path, bytes, { expandable: true, ...more });

export const LAPTOP_ITEMS: readonly CopyItem[] = [
    app(`discord`, `Discord`, 412 * MB),
    app(`obsidian`, `Obsidian`, 188 * MB),
    app(`telegram`, `Telegram`, 96 * MB, { signInAgain: true }),
    app(`thunderbird`, `Thunderbird`, 1.3 * GB),
    app(`gimp`, `GIMP`, 415 * MB, { credentials: false, state: `same` }),
    app(`libreoffice`, `LibreOffice`, 702 * MB, { credentials: false, state: `same` }),
    app(`steam`, `Steam`, 0, {
        bytes: undefined,
        state: `blocked`,
        recommended: false,
        reason: `Steam signs in one computer at a time and downloads its games again. Install it here from Apps, then sign in.`,
    }),

    item(`browser`, `personal`, `Your browser`, 640 * MB, { credentials: true, detail: `23 sites signed in` }),
    item(`browser`, `shop-social`, `Shop on Instagram`, 84 * MB, { credentials: true, detail: `instagram.com` }),
    item(`ai-account`, `claude`, `Claude`, 4096, {
        credentials: true,
        detail: `Max plan`,
        mark: { color: `#D97757`, slug: `claude` },
        signInAgain: true,
    }),
    item(`connection`, `github`, `GitHub`, 2048, { credentials: true, mark: { color: `#181717`, slug: `github`, dark: true } }),
    item(`connection`, `slack`, `Slack`, 2048, { credentials: true, state: `same`, mark: { color: `#4A154B` } }),
    item(`secret`, `STRIPE_KEY`, `STRIPE_KEY`, 64, { credentials: true }),
    item(`secret`, `SMTP_PASSWORD`, `SMTP_PASSWORD`, 64, {
        credentials: true,
        state: `changed`,
        here: { changedAt: AT - 40 * DAY },
        changedAt: AT - 2 * DAY,
    }),

    item(`repo`, `bakery-site`, `bakery-site`, 340 * MB, { detail: `main, 3 files not committed` }),
    item(`repo`, `invoices`, `invoices`, 58 * MB, { detail: `main` }),
    item(`repo`, `shop`, `shop`, 212 * MB, {
        detail: `main`,
        state: `changed`,
        changedAt: AT - 9 * DAY,
        here: { bytes: 236 * MB, changedAt: AT - DAY },
    }),
    folder(`Documents`, 1.8 * GB),
    folder(`Pictures`, 6.2 * GB),
    folder(`notes`, 24 * MB, { state: `changed`, changedAt: AT - DAY, here: { bytes: 9 * MB, changedAt: AT - 30 * DAY } }),
    folder(`public`, 310 * MB, { recommended: false, reason: `Anyone with a link can read it` }),

    item(`instructions`, `AGENTS.md`, `Instructions for every agent`, 9 * 1024, { detail: `AGENTS.md` }),
    item(`settings`, `models`, `Models for each job`, 1024),
    item(`settings`, `safety`, `Safety policy`, 1024, { state: `same` }),
    item(`role`, `bookkeeper`, `Bookkeeper`, 6 * 1024, { detail: `Sorts receipts and drafts invoices` }),
    item(`role`, `copywriter`, `Copywriter`, 5 * 1024),
    item(`skill`, `price-list`, `price-list`, 18 * 1024),
    item(`skill`, `product-photos`, `product-photos`, 1.2 * MB),
    item(`automation`, `morning-orders`, `Morning orders`, 4096, { detail: `Every day at 7:00` }),
    item(`workflow`, `new-product`, `New product`, 7 * 1024),

    item(`environment`, `overlay`, `Installed tools`, 3 * 1024, { detail: `ffmpeg, imagemagick, python3 and 4 more` }),
    item(`extension`, `intentic.pipelines`, `Pipelines`, 2 * MB, { state: `same` }),
    item(`extension`, `acme.stock-count`, `Stock count`, 900 * 1024),

    item(`conversations`, `all`, `Conversations`, 268 * MB, { detail: `184 of them` }),
];

// What a folder opens onto. Any folder answers, so a press on one three levels down still shows something.
const INSIDE: Readonly<Record<string, readonly CopyItem[]>> = {
    Documents: [
        folder(`Documents/Taxes`, 420 * MB),
        folder(`Documents/Suppliers`, 96 * MB),
        folder(`Documents/Recipes`, 1.2 * GB),
        item(`files`, `Documents/opening-hours.pdf`, `opening-hours.pdf`, 220 * 1024),
        item(`files`, `Documents/lease-2026.pdf`, `lease-2026.pdf`, 3.4 * MB),
    ],
    Pictures: [folder(`Pictures/Shop front`, 1.4 * GB), folder(`Pictures/Products`, 4.1 * GB), folder(`Pictures/Team`, 700 * MB)],
    notes: [
        item(`files`, `notes/ideas.md`, `ideas.md`, 14 * 1024, {
            state: `changed`,
            changedAt: AT - DAY,
            here: { bytes: 9 * 1024, changedAt: AT - 30 * DAY },
        }),
        item(`files`, `notes/menu-winter.md`, `menu-winter.md`, 6 * 1024),
        item(`files`, `notes/phone-numbers.md`, `phone-numbers.md`, 3 * 1024, { state: `same` }),
        folder(`notes/2026`, 15 * MB),
    ],
};

export const childrenOf = (id: string): CopyItem[] => {
    const path = id.slice(id.indexOf(`:`) + 1);
    return [
        ...(INSIDE[path] ?? [
            item(`files`, `${path}/first.jpg`, `first.jpg`, 4.2 * MB),
            item(`files`, `${path}/second.jpg`, `second.jpg`, 3.9 * MB),
            item(`files`, `${path}/third.jpg`, `third.jpg`, 5.1 * MB),
        ]),
    ];
};

/** Everything the laptop has is here: what the page says once a copy is done and nothing moved since. */
export const ALIKE_ITEMS: readonly CopyItem[] = LAPTOP_ITEMS.map((each) =>
    each.state === `blocked` ? each : { ...each, state: `same` as const, recommended: false, here: undefined },
);

const WORDS = [`atlas`, `birch`, `cedar`, `delta`, `ember`, `fjord`, `grove`, `harbor`, `iris`, `juniper`];

/** A sandbox somebody has worked in for years: hundreds of rows in a group. */
export const VAST_ITEMS: readonly CopyItem[] = [
    ...LAPTOP_ITEMS,
    // From a file rather than a store, so it is built into the image by steps of its own.
    item(`app`, `label-printer`, `Label Printer`, 64 * MB, { buildSteps: true }),
    ...Array.from({ length: 320 }, (_, at) => {
        const name = `${WORDS[at % 10]}-${WORDS[Math.floor(at / 10) % 10]}-${at}`;
        return item(`repo`, name, name, (12 + ((at * 37) % 900)) * MB, {
            detail: `main`,
            ...(at % 9 === 0 ? { state: `same` as const, recommended: false } : {}),
        });
    }),
    ...Array.from({ length: 140 }, (_, at) => {
        const name = `${WORDS[(at * 3) % 10]}-${WORDS[Math.floor(at / 10) % 10]}-skill-${at}`;
        return item(`skill`, name, name, (4 + (at % 20)) * 1024);
    }),
    ...Array.from({ length: 46 }, (_, at) => item(`secret`, `SERVICE_${at}_KEY`, `SERVICE_${at}_KEY`, 64, { credentials: true })),
];
