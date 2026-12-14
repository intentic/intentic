import type { ShareListAnswer, ShareSettingsBody } from "@intentic/api-contract/ingress";
import { bytesToBase64Url, newLinkSecret, newShareId, type RandomSource } from "@intentic/sandbox-contract/crypto";
import type { ShareLink, ShareLinkCreate, ShareLinkSettings, ShareLinksList, ShareLinkSource } from "@intentic/sandbox-contract/schemas/share-link";
import { opt } from "../opt.js";
import { accessKeys, inviteEmails, masterOf, secretOf } from "./share-links-keys.js";
import { checkLimits, expiresAtOf } from "./share-links-limits.js";
import { type ShareLinksPlatform, ShareLinksPlatformError } from "./share-links-platform.js";
import { type LinkContext, publish, refusing, resealManifest, ShareLinkError } from "./share-links-publish.js";
import type { Snapshot } from "./share-links-snapshot.js";
import type { ShareLinkStore, StoredLink } from "./share-links-store.js";
import { shareLinkOf, withStatus } from "./share-links-view.js";

// A LINK'S LIFE, between this sandbox's record of it (share-links-store.ts, keys included) and the platform's copy
// (share-links-platform.ts, ciphertext only): made, listed with the platform's counts, taken again, changed, stopped.

export interface ShareLinksDeps {
    readonly store: ShareLinkStore;
    readonly platform: ShareLinksPlatform;
    readonly snapshot: (source: ShareLinkSource, title: string, now: number) => Promise<Snapshot>;
    readonly now?: () => number;
    readonly random?: RandomSource;
}

export interface ShareLinksService {
    readonly list: () => Promise<ShareLinksList>;
    readonly get: (id: string) => Promise<StoredLink | undefined>;
    readonly create: (input: ShareLinkCreate) => Promise<ShareLink>;
    readonly update: (id: string) => Promise<ShareLink>;
    readonly settings: (input: ShareLinkSettings) => Promise<ShareLink>;
    readonly remove: (id: string) => Promise<void>;
}

// shareList takes at most this many ids a call.
const LIST_IDS_MAX = 500;

const existing = async (context: LinkContext, id: string): Promise<StoredLink> => {
    const link = await context.store.get(id);
    if (link === undefined) {
        throw new ShareLinkError("NOT_FOUND", "this sandbox made no such link, or it was stopped");
    }
    if (link.pending !== undefined) {
        const status = (await context.platform.list([id])).shares.find((row) => row.id === id);
        if (status !== undefined) {
            return (await context.store.patch(id, (current) => withStatus(current, status))) ?? link;
        }
    }
    return link;
};

// The copy a link would carry now, held to the platform's limits as they stand (for an update, `id` names the link).
const snapshotWithin = async (context: LinkContext, source: ShareLinkSource, title: string, id: string | undefined): Promise<Snapshot> => {
    const taken = context.now();
    const snapshot = await context.snapshot(source, title, taken);
    checkLimits((await context.platform.list(id === undefined ? [] : [id])).limits, snapshot, title, taken);
    return snapshot;
};

/* list */

// The platform's word on each record, kept on the record so a list while it cannot be reached still shows the counts.
const mergeStatuses = async (context: LinkContext, links: readonly StoredLink[], answers: readonly ShareListAnswer[]): Promise<StoredLink[]> => {
    const statuses = new Map(answers.flatMap((answer) => answer.shares).map((status) => [status.id, status]));
    const merged: StoredLink[] = [];
    for (const link of links) {
        const status = statuses.get(link.id);
        // A committed link the platform no longer knows has no copy left; one never committed may still be on its way.
        const next = status === undefined ? (link.version > 0 ? { ...link, state: "removed" as const } : link) : withStatus(link, status);
        if (JSON.stringify(next) !== JSON.stringify(link)) {
            await context.store.patch(link.id, (current) => status === undefined ? { ...current, state: next.state } : withStatus(current, status));
        }
        merged.push(next);
    }
    return merged;
};

const unavailableOf = (error: ShareLinksPlatformError): NonNullable<ShareLinksList["unavailable"]> =>
    error.failure === "not-offered" || error.failure === "no-platform" ? error.failure : "unreachable";

// Asks the platform each time it is asked, never on a timer (docs/architecture/topology.md, "When nothing happens").
const listLinks = async (context: LinkContext): Promise<ShareLinksList> => {
    const links = await context.store.all();
    const shown = (all: readonly StoredLink[]): ShareLink[] => all.filter((link) => link.state !== "removed").map(shareLinkOf);
    if (!context.platform.registered()) {
        return { available: false, unavailable: "no-platform", links: shown(links) };
    }
    const ids = links.map((link) => link.id);
    const answers: ShareListAnswer[] = [];
    try {
        for (let start = 0; start === 0 || start < ids.length; start += LIST_IDS_MAX) {
            answers.push(await context.platform.list(ids.slice(start, start + LIST_IDS_MAX)));
        }
    } catch (error) {
        if (error instanceof ShareLinksPlatformError) {
            return { available: false, unavailable: unavailableOf(error), links: shown(links) };
        }
        throw error;
    }
    const limits = answers[0]?.limits;
    return { available: true, ...opt("usage", limits === undefined ? undefined : { ...limits }), links: shown(await mergeStatuses(context, links, answers)) };
};

/* create */

const createLink = async (context: LinkContext, input: ShareLinkCreate, serially: Serial): Promise<ShareLink> => {
    const created = context.now();
    const id = newShareId(context.random);
    // Refusals first (a path, a size), before anything is made on the platform.
    const snapshot = await snapshotWithin(context, input.source, input.title, undefined);
    const secret = newLinkSecret(context.random);
    const keys = await accessKeys(id, secret, input.access, context.random);
    const expiresAt = expiresAtOf(input.expiry, created);
    const answer = await context.platform.create({ id, access: keys.platform, expiresAt, notifyLabel: input.notify ? input.title : null });
    const link: StoredLink = {
        id,
        title: input.title,
        source: input.source,
        access: keys.stored,
        expiry: input.expiry,
        expiresAt,
        notify: input.notify,
        origin: answer.origin,
        version: 0,
        attempted: 0,
        state: "pending",
        createdAt: created,
        updatedAt: created,
        bytes: 0,
        views: 0,
        lastViewedAt: null,
        viewers: [],
        secret: bytesToBase64Url(secret),
        ...opt("masterKey", keys.masterKey),
    };
    await context.store.put(link);
    return shareLinkOf(await serially(id, () => publish(context, link, snapshot, keys.master)));
};

/* update */

const updateLink = async (context: LinkContext, id: string): Promise<ShareLink> => {
    const link = await existing(context, id);
    if (link.state === "expired" || link.state === "removed") {
        throw new ShareLinkError("CONFLICT", "this link no longer opens; share it again for a new one");
    }
    if (link.state === "held") {
        throw new ShareLinkError("CONFLICT", "the platform took this link down after a report; it cannot be updated until its people have looked");
    }
    const snapshot = await snapshotWithin(context, link.source, link.title, link.id);
    return shareLinkOf(await publish(context, link, snapshot, masterOf(link)));
};

/* settings */

// Into, out of or within a password changes the master, so it rides a commit of the manifest re-sealed over the same
// files; any other change of who may open it is the platform's setting alone.
const rekeys = (link: StoredLink, input: ShareLinkSettings): boolean =>
    input.access !== undefined && (input.access.kind === "password" || link.access.kind === "password");

// What changes on the platform without a new copy: invitees or link access, the expiry, the notify label.
const settingsBody = (link: StoredLink, input: ShareLinkSettings, now: number): ShareSettingsBody => {
    const body: ShareSettingsBody = {};
    if (input.access !== undefined && !rekeys(link, input)) {
        body.access = input.access.kind === "invite" ? { kind: "invite", emails: inviteEmails(input.access.emails) } : { kind: "link" };
    }
    if (input.expiry !== undefined) {
        body.expiresAt = expiresAtOf(input.expiry, now);
    }
    const title = input.title ?? link.title;
    const notify = input.notify ?? link.notify;
    // The label is the title: a retitled link that emails its owner tells the platform the new one.
    if (input.notify !== undefined || (title !== link.title && notify)) {
        body.notifyLabel = notify ? title : null;
    }
    return body;
};

const applySettings = async (context: LinkContext, link: StoredLink, input: ShareLinkSettings, body: ShareSettingsBody): Promise<StoredLink> => {
    if (Object.keys(body).length === 0) {
        return link;
    }
    const status = await context.platform.settings(link.id, body);
    const changed = (current: StoredLink): StoredLink => {
        const next: StoredLink = { ...current, notify: input.notify ?? current.notify };
        if (body.access !== undefined) {
            next.access = body.access.kind === "invite" ? { kind: "invite", emails: body.access.emails } : { kind: "link" };
        }
        if (input.expiry !== undefined && body.expiresAt !== undefined) {
            next.expiry = input.expiry;
            next.expiresAt = body.expiresAt;
        }
        return withStatus(next, status);
    };
    return (await context.store.patch(link.id, changed)) ?? link;
};

const changeSettings = async (context: LinkContext, input: ShareLinkSettings): Promise<ShareLink> => {
    let link = await existing(context, input.id);
    const title = input.title ?? link.title;
    const body = settingsBody(link, input, context.now());
    if (input.access !== undefined && rekeys(link, input)) {
        const keys = await accessKeys(link.id, secretOf(link), input.access, context.random);
        if (link.manifest !== undefined && link.version > 0) {
            // The copy already shared, under the new key: an edit made since is not published until Update says so.
            link = await resealManifest(context, link, title, keys);
        } else {
            // Nothing was ever committed, so nothing shared could change: the copy is taken now.
            const snapshot = await snapshotWithin(context, link.source, title, link.id);
            link = await publish(context, { ...link, title }, snapshot, keys.master, keys);
        }
        // Never extend a still-unprotected link if the upload establishing the password fails.
        link = await applySettings(context, link, input, body);
    } else {
        link = await applySettings(context, link, input, body);
        if (title !== link.title) {
            link = await resealManifest(context, link, title);
        }
    }
    return shareLinkOf((await context.store.patch(link.id, (current) => ({ ...current, title }))) ?? link);
};

/* remove */

const removeLink = async (context: LinkContext, id: string): Promise<void> => {
    await existing(context, id);
    // Keep the only local record until the platform confirms the copy is gone, even after disconnection.
    try {
        await context.platform.remove(id);
    } catch (error) {
        const gone = error instanceof ShareLinksPlatformError && (error.failure === "unknown" || error.failure === "gone");
        if (!gone) {
            throw error;
        }
    }
    await context.store.remove(id);
};

/* the service */

type Serial = <T>(id: string, work: () => Promise<T>) => Promise<T>;

// One change at a time per link: two at once would take the same version, and the second's blobs would be refused.
const serialPerLink = (): Serial => {
    const running = new Map<string, Promise<unknown>>();
    return <T>(id: string, work: () => Promise<T>): Promise<T> => {
        const next = (running.get(id) ?? Promise.resolve()).then(work, work);
        const settled = next.then(
            () => undefined,
            () => undefined,
        );
        running.set(id, settled);
        void settled.then(() => {
            if (running.get(id) === settled) {
                running.delete(id);
            }
        });
        return next;
    };
};

export const createShareLinksService = (deps: ShareLinksDeps): ShareLinksService => {
    const context: LinkContext = { store: deps.store, platform: deps.platform, snapshot: deps.snapshot, now: deps.now ?? Date.now, random: deps.random };
    const serially = serialPerLink();
    return {
        get: (id) => deps.store.get(id),
        list: () => listLinks(context),
        create: (input) => refusing(() => createLink(context, input, serially)),
        update: (id) => serially(id, () => refusing(() => updateLink(context, id))),
        settings: (input) => serially(input.id, () => refusing(() => changeSettings(context, input))),
        remove: (id) => serially(id, () => refusing(() => removeLink(context, id))),
    };
};
