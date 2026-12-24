import { readdir, readFile, rm, rmdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { bytesToBase64Url, newLinkSecret, newShareId } from "@intentic/sandbox-contract/crypto";
import { SharePayloadSchema } from "@intentic/sandbox-contract/events/transcript";
import { SharedConversationSchema } from "@intentic/sandbox-contract/schemas/share";
import { SHARE_CONVERSATION_ENTRY } from "@intentic/sandbox-contract/schemas/share-link";
import { SHARE_DIR, SHARE_FILES_DIR, SHARE_ID, SHARE_VIEWER_DIR } from "@intentic/sandbox-contract/share-paths";
import { errorMessage } from "@intentic/base/errors";
import { z } from "zod";
import { contentTypeOf, publicRoot } from "../public/public-files.js";
import { defineDocument } from "../store/evolution/documents.js";
import { openDocument } from "../store/open-document.js";
import { masterOf } from "./share-links-keys.js";
import { type LinkContext, publish } from "./share-links-publish.js";
import type { Snapshot, SnapshotFile } from "./share-links-snapshot.js";
import type { ShareLinkStore, StoredLink } from "./share-links-store.js";
import { shareLinkOf } from "./share-links-view.js";

// compat(state<1.470.0): THE PAGES A CONVERSATION WAS SHARED AS before every shared conversation was a link: a plain page
// and its pictures in `public/conversations/<id>/`, listed in shares.json. Each becomes a link this sandbox keeps,
// sealed from the page as it was shared, so it is listed, updated, given a password and stopped like any other, and the
// address already sent leads to it. The page and its row stay where they are until the link is stopped, for an older
// build to find after a rollback; nothing here writes either.

const PageSchema = SharedConversationSchema.omit({ url: true });
type Page = z.infer<typeof PageSchema>;

export const sharesDocument = defineDocument({
    root: "history",
    path: "shares.json",
    // Index of published-page conversations; the pages travel with /work anyway, this makes one withdrawable.
    portability: "carry",
    schema: z.object({ shares: z.array(PageSchema) }),
});

// What a page shows, as a link carries it: the payload its script block holds, and the pictures and pages beside it.
const pageSnapshot = async (dir: string): Promise<Snapshot> => {
    const held = /<script id="intentic-conversation" type="application\/json">([^<]*)<\/script>/u.exec(await readFile(join(dir, "index.html"), "utf8"))?.[1];
    if (held === undefined) {
        throw new Error("it holds no conversation");
    }
    const payload = SharePayloadSchema.parse(JSON.parse(held));
    const files: SnapshotFile[] = [{ from: "bytes", path: SHARE_CONVERSATION_ENTRY, type: "application/json; charset=utf-8", bytes: Buffer.from(JSON.stringify(payload)) }];
    // allow(silent-catch): a page of words alone has no folder of pictures.
    for (const name of await readdir(join(dir, SHARE_FILES_DIR)).catch(() => [])) {
        files.push({ from: "bytes", path: `${SHARE_FILES_DIR}/${name}`, type: contentTypeOf(name).type, bytes: await readFile(join(dir, SHARE_FILES_DIR, name)) });
    }
    return { kind: "conversation", entry: SHARE_CONVERSATION_ENTRY, files };
};

const linkOf = (context: LinkContext, page: Page, origin: string): StoredLink => ({
    id: newShareId(context.random),
    title: page.title,
    source: { kind: "conversation", conversationId: page.conversationId, detail: page.detail, ...(page.turns === undefined ? {} : { turns: page.turns }) },
    keptBy: "sandbox",
    page: page.id,
    access: { kind: "link" },
    expiry: "never",
    expiresAt: null,
    notify: false,
    origin,
    version: 0,
    attempted: 0,
    state: "pending",
    createdAt: page.sharedAt,
    updatedAt: page.sharedAt,
    bytes: 0,
    views: 0,
    lastViewedAt: null,
    viewers: [],
    secret: bytesToBase64Url(newLinkSecret(context.random)),
});

const adopt = async (context: LinkContext, page: Page, dir: string, held: StoredLink | undefined): Promise<void> => {
    const { origin } = await context.keepers.sandbox.list([]);
    const link = held ?? linkOf(context, page, origin);
    if (held === undefined) {
        await context.keepers.sandbox.create({ id: link.id, access: { kind: "link" }, expiresAt: null, notifyLabel: null });
        await context.store.put(link);
    }
    try {
        await publish({ ...context, now: () => page.sharedAt }, link, await pageSnapshot(dir), masterOf(link));
    } catch (error) {
        // The page still opens where it always did; Update takes a new copy from the conversation.
        const why = `the page shared before could not be read (${errorMessage(error)}): update it to share the conversation as it stands now`;
        await context.store.patch(link.id, (current) => ({ ...current, state: "failed", error: why }));
    }
};

export interface OldPages {
    // Makes every page still standing a link, once. One whose page an older build withdrew since goes with it, and one an
    // older build updated since is sealed again.
    readonly adopt: (context: LinkContext) => Promise<void>;
    // A stopped link's page, and what it leaves empty: the viewer assets go once no page needs them, and an outbox with
    // nothing left stops existing.
    readonly withdraw: (id: string) => Promise<void>;
}

export const oldPages = (historyRoot: string, workspaceRoot: string): OldPages => {
    const file = openDocument(sharesDocument, join(historyRoot, sharesDocument.path), { fallback: () => ({ shares: [] }) });
    const root = join(publicRoot(workspaceRoot), SHARE_DIR);
    // allow(silent-catch): a page that cannot be looked at is not served either.
    const stands = async (id: string): Promise<boolean> => SHARE_ID.test(id) && (await stat(join(root, id, "index.html")).then(() => true, () => false));
    return {
        adopt: async (context) => {
            const links = new Map((await context.store.all()).flatMap((link) => (link.page === undefined ? [] : [[link.page, link] as const])));
            for (const [page, link] of links) {
                if (!(await stands(page))) {
                    await context.keepers.sandbox.remove(link.id);
                    await context.store.remove(link.id);
                }
            }
            // A sandbox with no address serves neither; its pages wait for one.
            const waiting = context.keepers.sandbox.registered() ? (await file.read()).shares : [];
            for (const page of waiting) {
                const held = links.get(page.id);
                if ((held === undefined || held.updatedAt < page.sharedAt) && (await stands(page.id))) {
                    await adopt(context, page, join(root, page.id), held);
                }
            }
        },
        withdraw: async (id) => {
            await rm(join(root, id), { recursive: true, force: true });
            // allow(silent-catch): the page is gone either way; what it left empty is tidied by the next one.
            const remaining = await readdir(root).catch(() => ["keep"]);
            if (remaining.every((entry) => entry === SHARE_VIEWER_DIR)) {
                await rm(root, { recursive: true, force: true });
                // allow(silent-catch): an outbox still holding a file stays.
                await rmdir(publicRoot(workspaceRoot)).catch(() => undefined);
            }
        },
    };
};

// Where a file of the outbox now leads: a page's own link, for the page and every file beside it, once there is one.
export const movedPages =
    (store: Pick<ShareLinkStore, "all">) =>
    async (relPath: string): Promise<string | undefined> => {
        const [folder, page] = relPath.split("/");
        const link = folder === SHARE_DIR ? (await store.all()).find((entry) => entry.page === page) : undefined;
        return link === undefined || link.version === 0 ? undefined : shareLinkOf(link).url;
    };
