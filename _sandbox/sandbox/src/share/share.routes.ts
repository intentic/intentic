import { conversationReader, registryProvenance } from "../auth/scope/conversation-reader.js";
import { randomBytes } from "node:crypto";
import type { SharedConversation, ShareDetail, ShareTurn } from "@intentic/sandbox-contract/schemas/share";
import { shareContract } from "@intentic/sandbox-contract/contracts/share.contract";
import { SHARE_DIR, SHARE_ID, shareId } from "@intentic/sandbox-contract/share-paths";
import { implement, ORPCError } from "@orpc/server";
import type { Services } from "../composition.js";
import type { OrpcContext } from "../app-env.js";
import { publishShare, unpublishShare, viewerDist } from "./share-publish.js";
import { pickTurns, turnOutline } from "@intentic/sandbox-contract/share/turns";
import { nothingToShare, redactSecrets, shareTranscript } from "./share-payload.js";
import type { StoredShare } from "./share-store.js";
import { publicAddressOf } from "../env.config.js";
import { redactStrings } from "../privacy/privacy-shield.js";

// Turns a conversation into a page anyone with the link can read, and takes it back; every route is a deliberate act on
// one named conversation, and nothing about the live conversation changes when it's shared. A share is frozen: `create`
// and `update` snapshot under the same id and link, and nothing else moves a published page, so the next turn stays
// private until asked.

export type ShareRoutesDeps = Pick<Services, "agents" | "config" | "privacyShield" | "shares" | "transcripts" | "workspace">;

// 64 bits of the share address, the only thing between a stranger and the conversation (share-paths.ts).
const RANDOM_BYTES = 8;

// The Share dialog's list of a conversation's turns. Their prompts are the conversation's own words, so they are read only by
// those who may read the conversation itself.
const turnsOf = async (services: ShareRoutesDeps, id: string, caller: OrpcContext["identity"]): Promise<ShareTurn[]> => {
    const agent = services.agents.entry(id);
    if (agent === undefined || !conversationReader(caller, registryProvenance(services.agents))(id)) {
        throw new ORPCError("NOT_FOUND", { message: "unknown conversation" });
    }
    return turnOutline(await services.transcripts.read(agent));
};

export const createShareRoutes = (services: ShareRoutesDeps) => {
    const i = implement(shareContract).$context<OrpcContext>();
    const { outboxUrl: base } = publicAddressOf(services.config);

    // Trailing slash, since the page is `<id>/index.html`, and the outbox serves a directory's index; the link names
    // the conversation, not a file.
    const urlOf = (id: string): string | undefined => (base === undefined ? undefined : `${base}/${SHARE_DIR}/${encodeURIComponent(id)}/`);
    const withUrl = (share: StoredShare): SharedConversation => {
        const url = urlOf(share.id);
        return url === undefined ? share : { ...share, url };
    };

    // Takes the snapshot and writes the page; the one path both create and update run, differing only in where the id
    // comes from.
    const snapshot = async (id: string, conversationId: string, title: string, detail: ShareDetail, turns: readonly string[] | undefined): Promise<SharedConversation> => {
        const agent = services.agents.entry(conversationId);
        if (agent === undefined) {
            throw new ORPCError("NOT_FOUND", { message: "unknown conversation" });
        }
        // A public page leaves this machine whole: while the privacy shield is on, its personal data is replaced by what
        // kind it was, as a native push notification's is, its pictures are painted over the same way (or not published
        // where they cannot be read), and no file name goes with them.
        const shielded = (await services.privacyShield.policy()).mode === "on";
        const { messages, pictures, pages } = shareTranscript(pickTurns(await services.transcripts.read(agent), turns), detail, { keepNames: !shielded });
        if (messages.length === 0) {
            throw new ORPCError("BAD_REQUEST", { message: nothingToShare(turns) });
        }
        const sharedAt = Date.now();
        // Resolved per share, not at route build time, so a sandbox image missing the page bundle fails one call with a
        // message instead of failing to boot.
        let viewer: string;
        try {
            viewer = viewerDist();
        } catch {
            throw new ORPCError("INTERNAL_SERVER_ERROR", { message: "this sandbox image is missing the shared-conversation page" });
        }
        const redact = services.privacyShield.redactForDisplay;
        const shown = {
            // Masked like every string of the payload: the title rides the same published page the outbox sniffs.
            title: await redact(redactSecrets(title)),
            // SAFETY: redactStrings returns the same shape it was given, only its strings changed.
            messages: (await redactStrings(messages, redact)) as typeof messages,
        };
        await publishShare(
            services.workspace.root,
            viewer,
            id,
            { title: shown.title, sharedAt, detail, messages: shown.messages },
            pictures,
            shielded ? services.privacyShield.redactPictureForDisplay : undefined,
            pages,
        );
        const stored: StoredShare = { id, conversationId, title, detail, sharedAt, messages: messages.length, ...(turns === undefined ? {} : { turns: [...turns] }) };
        await services.shares.put(stored);
        return withUrl(stored);
    };

    return {
        turns: i.turns.handler(async ({ input, context }) => ({ turns: await turnsOf(services, input.id, context.identity) })),

        // A link opens the frozen transcript to anyone, so it is listed only to those who may read the conversation.
        list: i.list.handler(async ({ context }) => {
            const reads = conversationReader(context.identity, registryProvenance(services.agents));
            return { shares: (await services.shares.all()).filter((share) => reads(share.conversationId)).map(withUrl) };
        }),

        create: i.create.handler(async ({ input }) => {
            const title = input.title.trim();
            if (title === "") {
                throw new ORPCError("BAD_REQUEST", { message: "a shared conversation needs a title" });
            }
            const id = shareId(title, randomBytes(RANDOM_BYTES).toString("hex"));
            // Not ceremony: a title surviving shareStem's alphabet can't fail this, so a failure here is a minting bug.
            if (!SHARE_ID.test(id)) {
                throw new ORPCError("BAD_REQUEST", { message: "that title can't be used as a link name" });
            }
            return snapshot(id, input.conversationId, title, input.detail, input.turns);
        }),

        update: i.update.handler(async ({ input }) => {
            const existing = await services.shares.get(input.id);
            if (existing === undefined) {
                throw new ORPCError("NOT_FOUND", { message: "unknown share" });
            }
            // Title, detail and the turns picked are the share's own; update means the same link and terms, later state.
            return snapshot(existing.id, existing.conversationId, existing.title, existing.detail, existing.turns);
        }),

        remove: i.remove.handler(async ({ input }) => {
            // Checked before being joined into a path, even though it can only ever be this daemon's own minted id.
            if (!SHARE_ID.test(input.id)) {
                throw new ORPCError("BAD_REQUEST", { message: "not a share" });
            }
            // Page removed first: a crash after leaves a dangling row, not a live page nothing can withdraw.
            await unpublishShare(services.workspace.root, input.id);
            await services.shares.remove(input.id);
            return { ok: true } as const;
        }),
    };
};
