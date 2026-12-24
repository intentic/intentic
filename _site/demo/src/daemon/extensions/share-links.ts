import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import type {
    ShareLink,
    ShareLinkAccess,
    ShareLinkAccessInput,
    ShareLinkCreate,
    ShareLinkExpiry,
    ShareLinkKeeper,
    ShareLinkSettings,
    ShareLinkSource,
    ShareLinksList,
    ShareLinksUnavailable,
} from "@intentic/sandbox-contract/schemas/share-link";
import { refuse } from "@intentic/contract-serve";
import { REVIEW_AGENT_ID } from "../../fixture/fleet";
import { HANDOVER_PATH } from "../../fixture/document";
import { PAGE_FILES } from "../../fixture/pages";
import { pickTurns } from "@intentic/sandbox-contract/share/turns";
import { transcriptFor } from "../../fixture/transcripts";
import { workspaceTree } from "../../fixture/workspace";
import { demoQuiet, deskEdition, freshEdition } from "../../mode";

// Shared links: a file, folder or conversation copied, sealed, to Intentic's platform, so its link opens while the
// sandbox is off, or kept by the sandbox itself and served from its own address while it runs. Listed here by id, so a new link is in the next list, a stopped one is gone, and a change of who may open
// it shows at once. The platform's own answers (usage, views, who opened an invite link) are made up once, at the seed.
//
// `sessionStorage['intentic.demo.shareLinks']` acts out a sandbox whose platform keeps no link for it: `no-platform` (set up without
// Intentic's platform), `not-offered` (a platform that keeps no shares) or `unreachable` (the platform does not answer
// now, and the links already made stay listed). Read on every call, so setting it from the console shows on the next list;
// `?shareLinks=` sets it from the address.

const ORIGIN = { platform: `https://share.intentic.dev`, sandbox: `https://public-h3k9w2-demo.intentic.run` } satisfies Record<ShareLinkKeeper, string>;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MB = 1_000_000;

// The platform's answer takes a moment: long enough for the Share dialog's busy state to show.
const PLATFORM_MS = 700;
const platformPause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, PLATFORM_MS));

const STORAGE_KEY = `intentic.demo.shareLinks`;
const UNAVAILABLE = [`no-platform`, `not-offered`, `unreachable`] as const satisfies readonly ShareLinksUnavailable[];

// `?shareLinks=<reason>` sets the key for the tab and `?shareLinks=none` clears it, the way `?outage=` sticks (outage.ts).
const takeAsked = (): void => {
    const url = new URL(window.location.href);
    const asked = url.searchParams.get(`shareLinks`);
    if (asked === null) {
        return;
    }
    url.searchParams.delete(`shareLinks`);
    window.history.replaceState(window.history.state, ``, url);
    const reason = UNAVAILABLE.find((candidate) => candidate === asked);
    if (reason === undefined) {
        window.sessionStorage.removeItem(STORAGE_KEY);
    } else {
        window.sessionStorage.setItem(STORAGE_KEY, reason);
    }
};
takeAsked();

// Only the three reasons count: any other value in the key is a platform that keeps links.
const unavailable = (): ShareLinksUnavailable | undefined => {
    const asked = window.sessionStorage.getItem(STORAGE_KEY);
    return UNAVAILABLE.find((reason) => reason === asked);
};

const WHY_NOT = {
    "no-platform": { sentence: `This sandbox is not connected to Intentic's platform, so it cannot make shared links.`, status: 409 },
    "not-offered": { sentence: `The platform this sandbox is connected to does not keep shared links.`, status: 409 },
    unreachable: { sentence: `Intentic's platform does not answer right now. Try again in a minute.`, status: 503 },
} satisfies Record<ShareLinksUnavailable, { readonly sentence: string; readonly status: number }>;

// Every change to a link the platform keeps goes through it: refused, in words, when this page load acts out a sandbox
// without one.
const needPlatform = (): void => {
    const reason = unavailable();
    if (reason !== undefined) {
        refuse(WHY_NOT[reason].sentence, WHY_NOT[reason].status);
    }
};

// The plan's limits, as the platform last said. The account's links from its other sandboxes hold most of what is used.
const LIMITS = { accountMaxBytes: 1_000 * MB, fileMaxBytes: 25 * MB, shareMaxBytes: 100 * MB };
const ELSEWHERE_BYTES = 3_350_000;

const base64Url = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replaceAll(`+`, `-`).replaceAll(`/`, `_`).replace(/=+$/u, ``);
const randomBase64Url = (length: number): string => base64Url(crypto.getRandomValues(new Uint8Array(length)));

// The link carries its key after the `#`, which a browser never sends: whoever keeps the copy cannot open it.
const urlOf = (id: string, secret: string, keptBy: ShareLinkKeeper = `platform`): string => `${ORIGIN[keptBy]}/s/${id}#${secret}`;

const EXPIRY_DAYS = { "7d": 7, "30d": 30, "90d": 90 } satisfies Record<Exclude<ShareLinkExpiry, `never`>, number>;
const expiresAtOf = (expiry: ShareLinkExpiry, from: number): number | null => (expiry === `never` ? null : from + EXPIRY_DAYS[expiry] * DAY);

// Who may open it, as listed: a password is never kept, only the fact that one is asked.
const accessOf = (access: ShareLinkAccessInput): ShareLinkAccess => (access.kind === `invite` ? { kind: `invite`, emails: [...access.emails] } : { kind: access.kind });

// Sealing adds a header to each file and a tag to each chunk, and the copy carries its sealed list of names besides.
const sealed = (plain: number, files: number): number => plain + files * 48 + 320;

// One entry of the workspace's tree by its path, or undefined when the fixture holds nothing there.
const entryAt = (path: string): WorkspaceTreeEntry | undefined => {
    let level: readonly WorkspaceTreeEntry[] | undefined = workspaceTree().tree;
    let found: WorkspaceTreeEntry | undefined;
    for (const name of path.split(`/`).filter((part) => part !== ``)) {
        found = level?.find((entry) => entry.name === name);
        level = found?.children;
    }
    return found;
};

// Every file a copy of the entry takes, by size: the file itself, or everything under the folder.
const filesOf = (entry: WorkspaceTreeEntry): number[] => (entry.type === `file` ? [entry.size ?? 0] : (entry.children ?? []).flatMap(filesOf));

// What a copy of the source holds, from the fixture's own files; something the fixture never recorded is given a size.
const sizeOf = (source: ShareLinkSource) => {
    if (source.kind === `conversation`) {
        const messages = pickTurns(transcriptFor(source.conversationId, `shop`).messages, source.turns);
        const kept = source.detail === `everything` ? messages : messages.filter((message) => message.role === `user` || message.role === `assistant`);
        return { bytes: sealed(Math.max(JSON.stringify(kept).length, 2_400), 1), files: 1 };
    }
    const page = PAGE_FILES.get(source.path);
    const entry = entryAt(source.path);
    let files: number[] = [];
    if (page !== undefined) {
        files = [new TextEncoder().encode(page).length];
    } else if (entry !== undefined) {
        files = filesOf(entry);
    }
    if (files.length === 0) {
        return source.kind === `file` ? { bytes: sealed(184_320, 1), files: 1 } : { bytes: sealed(1_240_000, 14), files: 14 };
    }
    return { bytes: sealed(files.reduce((sum, size) => sum + size, 0), files.length), files: files.length };
};

// What acme-shop has shared already: the checkout handover sent to the client, the soft-deletes conversation for two
// reviewers, the user stories behind a password for sign-off, and, unless quiet, the brand kit whose copy did not finish
// and the soft-deletes conversation again for the team, live from this sandbox.
// Ids and keys are fixed, so every visit lists the same links.
const seeded = (): ShareLink[] => {
    if (freshEdition || deskEdition) {
        return [];
    }
    const now = Date.now();
    const handover: ShareLink = {
        id: `Hq7XbN2rVt0LmKc4sWe9Ja`,
        title: `Checkout handover`,
        source: { kind: `file`, path: HANDOVER_PATH },
        access: { kind: `link` },
        url: urlOf(`Hq7XbN2rVt0LmKc4sWe9Ja`, `pR3vK8nQe2LxW5tYb7MzA0cJ4hU6gF1sD9oVkN2iT3a`),
        state: `live`,
        createdAt: now - DAY - 4 * HOUR,
        updatedAt: now - DAY - 4 * HOUR,
        expiresAt: now - DAY - 4 * HOUR + 30 * DAY,
        notify: true,
        ...sizeOf({ kind: `file`, path: HANDOVER_PATH }),
        views: 6,
        lastViewedAt: now - 3 * HOUR,
        viewers: [],
    };
    const conversation: ShareLink = {
        id: `c5TzR8mQwY1nE4kVb0XsLg`,
        title: `Soft-delete the users table`,
        source: { kind: `conversation`, conversationId: REVIEW_AGENT_ID, detail: `messages` },
        access: { kind: `invite`, emails: [`maria@example.com`, `tom@example.com`] },
        url: urlOf(`c5TzR8mQwY1nE4kVb0XsLg`, `Xa9LmT4wQ7cR2vN8kE5sB1yH6uJ3pZ0dF7gK4nV2qW8`),
        state: `live`,
        createdAt: now - 3 * DAY - 2 * HOUR,
        updatedAt: now - 3 * DAY - 2 * HOUR,
        expiresAt: null,
        notify: false,
        ...sizeOf({ kind: `conversation`, conversationId: REVIEW_AGENT_ID, detail: `messages` }),
        views: 2,
        lastViewedAt: now - 2 * DAY - 5 * HOUR,
        viewers: [{ email: `maria@example.com`, views: 2, lastAt: now - 2 * DAY - 5 * HOUR }],
    };
    const stories: ShareLink = {
        id: `S2fWk9JpLx3QvB7nYt5MdR`,
        title: `Checkout and account stories`,
        source: { kind: `folder`, path: `web/docs/user-stories` },
        access: { kind: `password` },
        url: urlOf(`S2fWk9JpLx3QvB7nYt5MdR`, `mN6bV2cX8zL4kJ1hG7fD3sA9qW5eR0tY2uI8oP4aS6d`),
        state: `live`,
        createdAt: now - 5 * DAY - 7 * HOUR,
        updatedAt: now - 5 * DAY - 7 * HOUR,
        expiresAt: now - 5 * DAY - 7 * HOUR + 7 * DAY,
        notify: false,
        ...sizeOf({ kind: `folder`, path: `web/docs/user-stories` }),
        views: 0,
        lastViewedAt: null,
        viewers: [],
    };
    const links = [handover, conversation, stories];
    if (!demoQuiet()) {
        links.unshift({
            id: `B8gHn3TqZ6wLp1VxK4cYe0`,
            title: `Brand kit`,
            source: { kind: `file`, path: `drop/brand-kit.zip` },
            access: { kind: `link` },
            url: urlOf(`B8gHn3TqZ6wLp1VxK4cYe0`, `Lq3W9eR5tY1uI7oP2aS8dF4gH0jK6lZ3xC9vB5nM1qE`),
            state: `failed`,
            error: `The connection to Intentic's platform dropped before the copy was finished. Update tries again.`,
            createdAt: now - 40 * MINUTE,
            updatedAt: now - 40 * MINUTE,
            expiresAt: now - 40 * MINUTE + 30 * DAY,
            notify: false,
            ...sizeOf({ kind: `file`, path: `drop/brand-kit.zip` }),
            views: 0,
            lastViewedAt: null,
            viewers: [],
        });
        links.push({
            id: `f0PvD6sWm2RyKq8ZtB5hUg`,
            title: `Soft deletes for users`,
            source: { kind: `conversation`, conversationId: REVIEW_AGENT_ID, detail: `messages` },
            keptBy: `sandbox`,
            access: { kind: `password` },
            url: urlOf(`f0PvD6sWm2RyKq8ZtB5hUg`, `Yb4KjS9tC1fQ7xM3wZ8nR5vL2dG6hP0aE9uT4iW7oB1`, `sandbox`),
            state: `live`,
            createdAt: now - DAY,
            updatedAt: now - DAY,
            expiresAt: now + 6 * DAY,
            notify: false,
            ...sizeOf({ kind: `conversation`, conversationId: REVIEW_AGENT_ID, detail: `messages` }),
            views: 3,
            lastViewedAt: now - 2 * HOUR,
            viewers: [],
        });
    }
    return links;
};

let links: ShareLink[] | undefined;
const linksNow = (): ShareLink[] => (links ??= seeded());

// A live link past its date reads as expired: the platform has deleted its copy by then.
const asListed = (link: ShareLink, now: number): ShareLink =>
    link.state === `live` && link.expiresAt !== null && link.expiresAt <= now ? { ...link, state: `expired` } : link;

const linkOf = (id: string): ShareLink => linksNow().find((link) => link.id === id) ?? refuse(`There is no shared link ${id}.`, 404);

// The link asked for, where whoever keeps it answers now.
const reachable = (id: string): ShareLink => {
    const link = linkOf(id);
    if (link.keptBy !== `sandbox`) {
        needPlatform();
    }
    return link;
};

const replace = (next: ShareLink): ShareLink => {
    links = linksNow().map((link) => (link.id === next.id ? next : link));
    return asListed(next, Date.now());
};

export const shareLinksList = (): ShareLinksList => {
    const reason = unavailable();
    const now = Date.now();
    const listed = linksNow()
        .filter((link) => link.keptBy === `sandbox` || reason === undefined || reason === `unreachable`)
        .map((link) => asListed(link, now))
        .toSorted((left, right) => right.createdAt - left.createdAt);
    if (reason !== undefined) {
        return { available: false, unavailable: reason, keepsHere: true, links: listed };
    }
    const kept = listed.filter((link) => link.state === `live` && link.keptBy !== `sandbox`).reduce((sum, link) => sum + link.bytes, 0);
    return { available: true, keepsHere: true, usage: { usedBytes: ELSEWHERE_BYTES + kept, ...LIMITS }, links: listed };
};

// What only the platform can do for a link, refused for one this sandbox keeps in the daemon's own words.
const canKeepHere = (access: ShareLinkAccessInput | undefined, notify: boolean | undefined): void => {
    if (access?.kind === `invite`) {
        refuse(`a link this sandbox serves itself cannot be kept to invited people: only the platform can check who they are`, 400);
    }
    if (notify === true) {
        refuse(`a link this sandbox serves itself cannot email you when it is opened: only the platform can`, 400);
    }
};

export const shareLinkCreate = async ({ source, keptBy = `platform`, title, access, expiry, notify }: ShareLinkCreate): Promise<ShareLink> => {
    if (keptBy === `sandbox`) {
        canKeepHere(access, notify);
    } else {
        needPlatform();
    }
    await platformPause();
    const now = Date.now();
    const id = randomBase64Url(16);
    const link: ShareLink = {
        id,
        title,
        source,
        keptBy,
        access: accessOf(access),
        url: urlOf(id, randomBase64Url(32), keptBy),
        state: `live`,
        createdAt: now,
        updatedAt: now,
        expiresAt: expiresAtOf(expiry, now),
        notify,
        ...sizeOf(source),
        views: 0,
        lastViewedAt: null,
        viewers: [],
    };
    links = [link, ...linksNow()];
    return link;
};

// Taken again from its source: same address, newer contents. A copy that failed is whole again.
export const shareLinkUpdate = async (id: string): Promise<ShareLink> => {
    const link = reachable(id);
    const now = Date.now();
    if (asListed(link, now).state === `expired`) {
        refuse(`This link has expired and its copy is gone. Share it again for a new link.`, 409);
    }
    if (link.state === `held`) {
        refuse(`This link is held after a report until Intentic's people have looked at it.`, 409);
    }
    await platformPause();
    const { error: _error, ...rest } = link;
    return replace({ ...rest, ...sizeOf(link.source), state: link.state === `failed` || link.state === `pending` ? `live` : link.state, updatedAt: Date.now() });
};

// Who may open it, until when, its title, and whether its owner hears when it is opened. The address stays.
export const shareLinkSettings = async ({ id, title, access, expiry, notify }: ShareLinkSettings): Promise<ShareLink> => {
    const link = reachable(id);
    if (link.keptBy === `sandbox`) {
        canKeepHere(access, notify);
    }
    await platformPause();
    const next: ShareLink = { ...link };
    if (title !== undefined) {
        next.title = title;
    }
    if (notify !== undefined) {
        next.notify = notify;
    }
    if (expiry !== undefined) {
        next.expiresAt = expiresAtOf(expiry, Date.now());
    }
    if (access !== undefined) {
        next.access = accessOf(access);
    }
    // Only an invite link keeps who opened it, and only for the addresses still invited.
    const invited = next.access.kind === `invite` ? new Set(next.access.emails) : new Set<string>();
    next.viewers = link.viewers.filter((viewer) => invited.has(viewer.email));
    return replace(next);
};

// Taken down and its copy deleted: gone from the list.
export const shareLinkRemove = (id: string): void => {
    reachable(id);
    links = linksNow().filter((link) => link.id !== id);
};
