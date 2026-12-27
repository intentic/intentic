import { mkdir, readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import type { AppMark } from "@intentic/sandbox-contract/schemas/native-apps";
import { z } from "zod";
import type { AppStateRootSpec } from "../../app-state/app-state-roots.js";
import { steadyCopy } from "../../app-state/steady-copy.js";
import { bookmarksPath } from "../../browser/bookmarks/bookmarks-store.js";
import { browsingPath } from "../../browser/history/browsing-store.js";
import { permissionsPath } from "../../browser/permissions/permission-store.js";
import { browserDevice, BrowserDeviceSchema, keepBrowserDevice } from "../../browser/sessions/fingerprint.js";
import { OWN_BROWSER_SERVER } from "../../browser/sessions/own-browser.js";
import { clearMarker, devicePath, isProfileOpen, markConnected, passkeyPath, sessionDir } from "../../browser/sessions/session-store.js";
import { opt } from "../../opt.js";
import { statePath } from "../../state-paths.js";
import type { CopyKind, ListedItem, PackedTree, Placed } from "../kind.js";
import type { PackingRoom } from "./app-kind.js";
import { type Part, putParts, putPartsBack, refuseUnasked } from "./apps/parts.js";
import { inUse, leftBehind, measured } from "./apps/travelling.js";
import { type AccountCard, type AccountCards, AccountCardsSchema } from "./browsers/account-cards.js";
import { exists } from "./folders.js";
import type { Kept } from "./kept.js";

/* ONE BROWSER PROFILE WITH ITS SIGN-INS: an identity's or an account's, with its cards; the owner's own window; a browser
 * they opened on their screen. Chromium here encrypts cookies with a fixed key, no keyring running in a sandbox, so a copy
 * of the folder is signed in where the first one is. It keeps the machine its sites know (fingerprint.ts), its passkeys and
 * what each site may do. An open profile is copied as it stood at one moment, and one here is closed before it is replaced. */

export interface BrowserKindDeps {
    readonly workspaceRoot: string;
    readonly packing: PackingRoom;
    readonly cards: AccountCards;
    // Closes the profile's browser and keeps another from starting until the answer is called; undefined when it stays open.
    readonly take: (owner: string) => Promise<(() => void) | undefined>;
    readonly kept: Kept<BrowserBefore>;
}

const SCREEN = /^_on-screen-([a-z0-9-]{1,40})$/u;
const OWNER = /^(?:[A-Za-z0-9][A-Za-z0-9._-]{0,99}|_own|_on-screen-[a-z0-9-]{1,40})$/u;

const SCREEN_NAMES: Readonly<Record<string, string>> = {
    chromium: "Chromium",
    "google-chrome": "Google Chrome",
    brave: "Brave",
    "microsoft-edge": "Microsoft Edge",
};
const PLAIN_MARK: AppMark = { color: "#4F6D7A" };
const GOOGLE_MARK: AppMark = { color: "#4285F4", slug: "googlechrome" };

// Sites whose sign-in is one device's keys: used from two browsers, one of them is signed out, or both. WhatsApp keeps
// them in a store of its own, which stays behind; Telegram's cannot be told from the rest.
const WHATSAPP = "https_web.whatsapp.com_0.";
const TELEGRAM = "https_web.telegram.org_0.";
const STAYS = "WhatsApp Web stays signed in on the other sandbox: link it here from your phone.";
const MAY_END = "Telegram Web may sign out one of the two.";

// What Chromium fetches again for itself, beside the profile in its folder.
const COMPONENTS: ReadonlySet<string> = new Set([
    "WidevineCdm",
    "WasmTtsEngine",
    "Subresource Filter",
    "hyphen-data",
    "ZxcvbnData",
    "CertificateRevocation",
    "PKIMetadata",
    "FileTypePolicies",
    "OriginTrials",
    "MEIPreload",
    "SSLErrorAssistant",
    "TrustTokenKeyCommitments",
    "optimization_guide_hint_cache_store",
]);

const staysBehind = (path: string, isDirectory: boolean): boolean => {
    const parts = path.split("/");
    return (
        leftBehind("browser", path, isDirectory) ||
        (parts.length === 1 && COMPONENTS.has(path)) ||
        (parts.at(-2) === "IndexedDB" && parts.at(-1)?.startsWith(WHATSAPP) === true)
    );
};

// The files beside a profile that are its own, by the tree each travels in. `fills` is one a daemon that already read its
// own would write over, so it goes only where there is none.
const BESIDE = {
    passkeys: { path: passkeyPath, fills: false },
    permissions: { path: permissionsPath, fills: false },
    bookmarks: { path: bookmarksPath, fills: true },
    history: { path: browsingPath, fills: true },
    tabs: { path: (root: string, owner: string): string => statePath(root, ".intentic/local/browser/", `${owner}.tabs.json`), fills: false },
} as const;
type Beside = keyof typeof BESIDE;
const BESIDES = Object.keys(BESIDE) as Beside[];

const DocumentSchema = z.object({
    owner: z.string().regex(OWNER),
    label: z.string().min(1).max(200),
    // Whether a profile comes with it: an account nobody opened a browser for yet has none.
    profile: z.boolean(),
    // The files beside it that come.
    beside: z.array(z.enum(["passkeys", "permissions", "bookmarks", "history", "tabs"])),
    device: BrowserDeviceSchema.optional(),
    cards: AccountCardsSchema,
    notes: z.array(z.string().max(300)).max(5),
});

export const BrowserBeforeSchema = z.object({
    // Its folder is here, and Chromium has opened it.
    profile: z.boolean(),
    opened: z.boolean(),
    beside: z.record(z.string(), z.boolean()),
    device: BrowserDeviceSchema.optional(),
    cards: AccountCardsSchema,
});
export type BrowserBefore = z.infer<typeof BrowserBeforeSchema>;
const UndoSchema = z.object({ aside: z.string(), label: z.string(), cards: z.array(z.string()) });

const ownerOf = (id: string): string => {
    const owner = id.slice("browser:".length);
    if (!OWNER.test(owner)) {
        throw new Error("There is no such browser.");
    }
    return owner;
};

const listing = (names: readonly string[]): string =>
    names.length > 3 ? `${names.slice(0, 2).join(", ")} and ${String(names.length - 2)} more` : names.join(", ");

export const browserKind = (deps: BrowserKindDeps): CopyKind => {
    const { workspaceRoot: root, cards } = deps;

    const rootOf = (owner: string): AppStateRootSpec => ({ id: "profile", path: sessionDir(root, owner), about: owner, skip: staysBehind });
    const isProfile = async (owner: string): Promise<boolean> => await exists(join(sessionDir(root, owner), "Local State"));

    // Which of the sites that allow one device were opened in the profile.
    const notesOf = async (owner: string): Promise<string[]> => {
        const stores = (await readdir(join(sessionDir(root, owner), "Default/IndexedDB")).catch(undefinedIfMissing)) ?? [];
        const opened = (site: string): boolean => stores.some((name) => name.startsWith(site));
        return [...(opened(WHATSAPP) ? [STAYS] : []), ...(opened(TELEGRAM) ? [MAY_END] : [])];
    };

    // The owner's own window and those on their screen, which have no card.
    const ownWindows = async (): Promise<readonly string[]> => {
        const names = (await readdir(dirname(sessionDir(root, OWN_BROWSER_SERVER))).catch(undefinedIfMissing)) ?? [];
        const windows = names.filter((name) => name === OWN_BROWSER_SERVER || SCREEN.test(name));
        const opened = await Promise.all(windows.map(isProfile));
        return windows.filter((_, at) => opened[at] === true);
    };

    const labelled = async (owner: string, held: readonly AccountCard[]): Promise<Pick<ListedItem, "label" | "detail" | "mark">> => {
        if (owner === OWN_BROWSER_SERVER) {
            return { label: "Your browser", detail: "Your own window, with its tabs and sign-ins", mark: GOOGLE_MARK };
        }
        const screen = SCREEN.exec(owner)?.[1];
        if (screen !== undefined) {
            return { label: SCREEN_NAMES[screen] ?? screen, detail: "As you opened it on your screen", mark: GOOGLE_MARK };
        }
        const identity = held.find(({ entry }) => entry.kind === "identity")?.entry;
        const sites = await Promise.all(held.filter(({ entry }) => entry.kind === "browser").map(async (card) => await cards.siteOf(card)));
        const email = identity?.kind === "identity" ? identity.config.email : undefined;
        return {
            label: email ?? owner,
            ...opt("detail", sites.length === 0 ? undefined : listing([...new Set(sites)]).slice(0, 300)),
            mark: PLAIN_MARK,
        };
    };

    const heldBy = async (owner: string): Promise<readonly AccountCard[]> => (await cards.byOwner()).get(owner) ?? [];

    const besideHere = async (owner: string): Promise<Beside[]> => {
        const there = await Promise.all(BESIDES.map(async (name) => await exists(BESIDE[name].path(root, owner))));
        return BESIDES.filter((_, at) => there[at] === true);
    };

    const profileTree = async (owner: string, scratch: string, signal: AbortSignal): Promise<readonly PackedTree[]> => {
        if (!(await isProfile(owner))) {
            return [];
        }
        const from = sessionDir(root, owner);
        if (!(await inUse([from]))) {
            return [{ name: "profile", from, onto: "workspace", skip: staysBehind }];
        }
        const still = join(scratch, "profile");
        await mkdir(still, { mode: 0o700 });
        await steadyCopy(rootOf(owner), still, signal);
        return [{ name: "profile", from: still, onto: "workspace" }];
    };

    // Where each part goes and where what was there is kept. One that only fills a gap leaves what is here alone.
    const profilePart = (owner: string, kept: string, was: BrowserBefore): Part => ({
        to: sessionDir(root, owner),
        aside: join(kept, "profile"),
        had: was.profile,
    });
    const besideParts = (owner: string, kept: string, was: BrowserBefore): (Part & { readonly name: Beside })[] =>
        BESIDES.filter((name) => !(BESIDE[name].fills && was.beside[name] === true)).map((name) => ({
            name,
            to: BESIDE[name].path(root, owner),
            aside: join(kept, name),
            had: was.beside[name] === true,
        }));

    const stillOpen = (label: string): Error => new Error(`${label} is open in a window here. Close it, then copy it again.`);

    const putBack = async (owner: string, kept: string, was: BrowserBefore): Promise<void> => {
        await putPartsBack([profilePart(owner, kept, was), ...besideParts(owner, kept, was)]);
        if (was.device === undefined) {
            await rm(devicePath(root, owner), { force: true });
        } else {
            await keepBrowserDevice(root, owner, was.device);
        }
    };

    return {
        kind: "browser",
        // They share the accounts' list agents read, and a profile is the largest thing here after a repository.
        oneAtATime: true,
        list: async ({ fingerprint }) => {
            const byOwner = await cards.byOwner();
            const owners = [...(await ownWindows()), ...byOwner.keys()].filter((owner) => OWNER.test(owner));
            return await Promise.all(
                owners.map(async (owner): Promise<ListedItem> => {
                    const [named, notes, opened] = await Promise.all([labelled(owner, byOwner.get(owner) ?? []), notesOf(owner), isProfile(owner)]);
                    return {
                        id: `browser:${owner}`,
                        ...named,
                        ...opt(
                            "detail",
                            [named.detail, ...notes]
                                .filter((part) => part !== undefined)
                                .join(". ")
                                .slice(0, 300) || undefined,
                        ),
                        credentials: true,
                        ...(opened ? {} : { bytes: 0, fingerprint: fingerprint(owner, JSON.stringify(byOwner.get(owner) ?? [])) }),
                        ...(isProfileOpen(owner) ? { held: "It is open in a window here. Close it first." } : {}),
                    };
                }),
            );
        },
        measure: async (id, { fingerprint }) => {
            const owner = ownerOf(id);
            return await measured([rootOf(owner)], fingerprint, owner, JSON.stringify(await heldBy(owner)));
        },
        pack: async (id, { credentials, signal }) => {
            const owner = ownerOf(id);
            if (!credentials) {
                throw new Error("A browser is its sign-ins, so it goes only when they may.");
            }
            const { path: scratch, clear } = await deps.packing.room();
            try {
                const held = await heldBy(owner);
                const { label } = await labelled(owner, held);
                const profile = await profileTree(owner, scratch, signal);
                if (profile.length === 0 && held.length === 0) {
                    throw new Error("This browser is no longer there.");
                }
                const beside = await besideHere(owner);
                const document = {
                    owner,
                    label,
                    profile: profile.length > 0,
                    beside,
                    ...opt("device", profile.length === 0 ? undefined : await browserDevice(root, owner)),
                    cards: [...held],
                    notes: await notesOf(owner),
                } satisfies z.infer<typeof DocumentSchema>;
                const files = beside.map((name): PackedTree => ({ name, from: BESIDE[name].path(root, owner), onto: "workspace" }));
                return { document, trees: [...profile, ...files], release: clear };
            } catch (error) {
                await clear();
                throw error;
            }
        },
        place: async (placing): Promise<Placed> => {
            const document = DocumentSchema.parse(placing.document);
            const { label } = document;
            const owner = ownerOf(placing.id);
            const ids = document.cards.map(({ entry }) => entry.id);
            placing.say({ detail: `Closing ${label} here` });
            const release = await deps.take(owner);
            if (release === undefined) {
                throw stillOpen(label);
            }
            try {
                const { was, undo } = await deps.kept.before(placing, async () => {
                    const here = new Set(await besideHere(owner));
                    return {
                        profile: await exists(sessionDir(root, owner)),
                        opened: await isProfile(owner),
                        beside: Object.fromEntries(BESIDES.map((name) => [name, here.has(name)])),
                        ...opt("device", (await exists(devicePath(root, owner))) ? await browserDevice(root, owner) : undefined),
                        cards: await cards.standing(ids),
                    };
                });
                refuseUnasked(label, was.opened || was.cards.length > 0, placing.replaces);
                placing.signal.throwIfAborted();
                placing.say({ detail: `Putting ${label} in place` });
                const kept = await placing.keep("workspace");
                const problems: string[] = [];
                try {
                    // Its cards first: an account whose extension is not here is refused before anything is replaced.
                    problems.push(...(await cards.place(document.cards)));
                    await putParts([
                        { ...profilePart(owner, kept, was), staged: placing.tree("profile"), comes: document.profile },
                        ...besideParts(owner, kept, was).map(({ name, ...part }) => ({
                            ...part,
                            staged: placing.tree(name),
                            comes: document.beside.includes(name),
                        })),
                    ]);
                    if (document.device !== undefined) {
                        await keepBrowserDevice(root, owner, document.device);
                    }
                } catch (error) {
                    await cards.unplace(ids, was.cards);
                    await putBack(owner, kept, was);
                    throw error;
                }
                for (const { entry, connected } of document.cards) {
                    await (connected ? markConnected(root, entry.id) : clearMarker(root, entry.id));
                }
                const notes = [...document.notes, ...problems];
                return {
                    undo: { ...undo, aside: kept, label, cards: ids },
                    ...(notes.length === 0
                        ? {}
                        : {
                              next: {
                                  kind: document.notes.includes(STAYS) ? ("sign-in" as const) : ("turn-on" as const),
                                  note: notes.join(" ").slice(0, 300),
                              },
                          }),
                };
            } finally {
                release();
            }
        },
        undo: async (id, payload) => {
            const owner = ownerOf(id);
            const { aside, label, cards: ids } = UndoSchema.parse(payload);
            const was = await deps.kept.open(id, payload);
            const release = await deps.take(owner);
            if (release === undefined) {
                throw stillOpen(label);
            }
            try {
                // Taking a card out takes its profile with it, so the profile that was here comes after.
                await cards.unplace(ids, was.cards);
                await putBack(owner, aside, was);
                for (const { entry, connected } of was.cards) {
                    await (connected ? markConnected(root, entry.id) : clearMarker(root, entry.id));
                }
            } finally {
                release();
            }
        },
    };
};
