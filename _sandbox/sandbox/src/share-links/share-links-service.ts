import type { ShareListAnswer, ShareSettingsBody } from "@intentic/api-contract/ingress";
import { bytesToBase64Url, newLinkSecret, newShareId, type RandomSource } from "@intentic/sandbox-contract/crypto";
import type {
    ShareLink,
    ShareLinkCreate,
    ShareLinkKeeper,
    ShareLinkSettings,
    ShareLinksList,
    ShareLinkSource,
} from "@intentic/sandbox-contract/schemas/share-link";
import { opt } from "../opt.js";
import { LinkKeeperError } from "./link-keeper.js";
import { accessKeys, inviteEmails, masterOf, secretOf } from "./share-links-keys.js";
import { checkLimits, expiresAtOf } from "./share-links-limits.js";
import { keeperOf, type LinkContext, publish, refusing, resealManifest, ShareLinkError } from "./share-links-publish.js";
import type { Snapshot } from "./share-links-snapshot.js";
import type { ShareLinkStore, StoredLink } from "./share-links-store.js";
import { shareLinkOf, withStatus } from "./share-links-view.js";
import type { OldPages } from "./share-old-pages.js";

// A LINK'S LIFE, between this sandbox's record of it (share-links-store.ts, keys included) and its keeper's copy
// (link-keeper.ts, ciphertext only): made, listed with its keeper's counts, taken again, changed, stopped.

export interface ShareLinksDeps extends Pick<LinkContext, "store" | "keepers" | "snapshot"> {
    // The pages an older build shared conversations as, taken over before each list and withdrawn with their link.
    readonly pages?: OldPages;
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
        const status = (await keeperOf(context, link).list([id])).shares.find((row) => row.id === id);
        if (status !== undefined) {
            return (await context.store.patch(id, (current) => withStatus(current, status))) ?? link;
        }
    }
    return link;
};

// The copy a link would carry now, held to its keeper's limits as they stand (for an update, `id` names the link).
const snapshotWithin = async (
    context: LinkContext,
    link: { readonly source: ShareLinkSource; readonly keptBy?: ShareLinkKeeper | undefined; readonly id?: string },
    title: string,
): Promise<Snapshot> => {
    const taken = context.now();
    const snapshot = await context.snapshot(link.source, title, taken);
    checkLimits((await context.keepers[link.keptBy ?? "platform"].list(link.id === undefined ? [] : [link.id])).limits, snapshot, title, taken);
    return snapshot;
};

/* list */

// The keeper's word on each record, kept on the record so a list while it cannot be reached still shows the counts. The
// sandbox's own address is its word too: under a new one, every link it serves is made there.
const mergeStatuses = async (context: LinkContext, links: readonly StoredLink[], answers: readonly ShareListAnswer[]): Promise<StoredLink[]> => {
    const statuses = new Map(answers.flatMap((answer) => answer.shares).map((status) => [status.id, status]));
    const merged: StoredLink[] = [];
    for (const link of links) {
        const status = statuses.get(link.id);
        const said = (current: StoredLink): StoredLink => {
            if (status === undefined) {
                // A committed link its keeper no longer knows has no copy left; one never committed may still be on its way.
                return current.version > 0 ? { ...current, state: "removed" } : current;
            }
            const origin = link.keptBy === "sandbox" ? answers[0]?.origin : undefined;
            return withStatus(origin === undefined || origin === "" ? current : { ...current, origin }, status);
        };
        const next = said(link);
        if (JSON.stringify(next) !== JSON.stringify(link)) {
            await context.store.patch(link.id, said);
        }
        merged.push(next);
    }
    return merged;
};

const unavailableOf = (error: LinkKeeperError): NonNullable<ShareLinksList["unavailable"]> =>
    error.failure === "not-offered" || error.failure === "no-platform" ? error.failure : "unreachable";

// Asks each keeper each time it is asked, never on a timer.
const listLinks = async (context: LinkContext): Promise<ShareLinksList> => {
    const { platform, sandbox } = context.keepers;
    const links = await context.store.all();
    const here = links.filter((link) => link.keptBy === "sandbox");
    const kept = await sandbox.list(here.map((link) => link.id));
    const merged = await mergeStatuses(context, here, [kept]);
    const elsewhere = links.filter((link) => link.keptBy !== "sandbox");
    const answer = (standing: Pick<ShareLinksList, "available" | "unavailable" | "usage">, rest: readonly StoredLink[]): ShareLinksList => ({
        ...standing,
        keepsHere: sandbox.registered(),
        links: [...merged, ...rest]
            .filter((link) => link.state !== "removed")
            .toSorted((left, right) => right.createdAt - left.createdAt)
            .map(shareLinkOf),
    });
    if (!platform.registered()) {
        return answer({ available: false, unavailable: "no-platform" }, elsewhere);
    }
    const ids = elsewhere.map((link) => link.id);
    const answers: ShareListAnswer[] = [];
    try {
        for (let start = 0; start === 0 || start < ids.length; start += LIST_IDS_MAX) {
            answers.push(await platform.list(ids.slice(start, start + LIST_IDS_MAX)));
        }
    } catch (error) {
        if (error instanceof LinkKeeperError) {
            return answer({ available: false, unavailable: unavailableOf(error) }, elsewhere);
        }
        throw error;
    }
    const limits = answers[0]?.limits;
    return answer({ available: true, ...opt("usage", limits === undefined ? undefined : { ...limits }) }, await mergeStatuses(context, elsewhere, answers));
};

/* create */

// Who keeps a link whose maker named nobody (the agent's command, an older editor): the platform, or this sandbox where
// there is none, or one that keeps no shared links.
const keeperFor = async ({ keepers }: LinkContext, input: ShareLinkCreate): Promise<ShareLinkKeeper> => {
    if (input.keptBy !== undefined) {
        return input.keptBy;
    }
    try {
        await keepers.platform.list([]);
        return "platform";
    } catch (error) {
        const none = error instanceof LinkKeeperError && (error.failure === "no-platform" || error.failure === "not-offered");
        if (none && keepers.sandbox.registered()) {
            return "sandbox";
        }
        throw error;
    }
};

const createLink = async (context: LinkContext, input: ShareLinkCreate, serially: Serial): Promise<ShareLink> => {
    const created = context.now();
    const id = newShareId(context.random);
    const keptBy = await keeperFor(context, input);
    // Refusals first (a path, a size), before anything is made at the keeper.
    const snapshot = await snapshotWithin(context, { source: input.source, keptBy }, input.title);
    const secret = newLinkSecret(context.random);
    const keys = await accessKeys(id, secret, input.access, context.random);
    const expiresAt = expiresAtOf(input.expiry, created);
    const answer = await context.keepers[keptBy].create({ id, access: keys.enforced, expiresAt, notifyLabel: input.notify ? input.title : null });
    const link: StoredLink = {
        id,
        title: input.title,
        source: input.source,
        ...opt("keptBy", keptBy === "sandbox" ? keptBy : undefined),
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
    const snapshot = await snapshotWithin(context, link, link.title);
    return shareLinkOf(await publish(context, link, snapshot, masterOf(link)));
};

/* settings */

// Into, out of or within a password changes the master, so it rides a commit of the manifest re-sealed over the same
// files; any other change of who may open it is the keeper's setting alone.
const rekeys = (link: StoredLink, input: ShareLinkSettings): boolean =>
    input.access !== undefined && (input.access.kind === "password" || link.access.kind === "password");

// What changes at the keeper without a new copy: invitees or link access, the expiry, the notify label.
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
    const status = await keeperOf(context, link).settings(link.id, body);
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
            const snapshot = await snapshotWithin(context, link, title);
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

const removeLink = async (context: LinkContext, id: string, pages: OldPages | undefined): Promise<void> => {
    const link = await existing(context, id);
    // The page first: a crash after it leaves a link whose page is gone, which the next list takes away.
    if (link.page !== undefined) {
        await pages?.withdraw(link.page);
    }
    // Keep the only local record until its keeper confirms the copy is gone, even after disconnection.
    try {
        await keeperOf(context, link).remove(id);
    } catch (error) {
        const gone = error instanceof LinkKeeperError && (error.failure === "unknown" || error.failure === "gone");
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
    const context: LinkContext = { store: deps.store, keepers: deps.keepers, snapshot: deps.snapshot, now: deps.now ?? Date.now, random: deps.random };
    const serially = serialPerLink();
    return {
        get: (id) => deps.store.get(id),
        list: async () => {
            await serially("pages", async () => deps.pages?.adopt(context));
            return listLinks(context);
        },
        create: (input) => refusing(() => createLink(context, input, serially)),
        update: (id) => serially(id, () => refusing(() => updateLink(context, id))),
        settings: (input) => serially(input.id, () => refusing(() => changeSettings(context, input))),
        remove: (id) => serially(id, () => refusing(() => removeLink(context, id, deps.pages))),
    };
};
