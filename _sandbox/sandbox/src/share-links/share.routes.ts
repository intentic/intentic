import { shareContract } from "@intentic/sandbox-contract/contracts/share.contract";
import type { SharedConversation } from "@intentic/sandbox-contract/schemas/share";
import type { ShareLink } from "@intentic/sandbox-contract/schemas/share-link";
import { pickTurns, turnOutline } from "@intentic/sandbox-contract/share/turns";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { type ConversationReader, conversationReader, registryProvenance } from "../auth/scope/conversation-reader.js";
import type { Services } from "../composition.js";
import { opt } from "../opt.js";
import { answering } from "./share-links.routes.js";
import type { ShareLinksService } from "./share-links-service.js";

// `turns` is the Share dialog's list of a conversation's turns. The rest is kept for editors from before 1.470.0, whose
// dialog knows a conversation shared from this sandbox's own address as a page of its own: each call is a shared link this
// sandbox keeps (share-links-service.ts), open to anyone holding it, with no date, in the words those editors read.

export type ShareRoutesDeps = Pick<Services, "agents" | "transcripts">;

export const createShareRoutes = (services: ShareRoutesDeps, links: ShareLinksService) => {
    const i = implement(shareContract).$context<OrpcContext>();

    // What this caller may read, which is what they may publish, refresh or withdraw too: neither the owner nor a maintainer
    // reads past a private conversation's seal (conversation-reader.ts).
    const readerOf = (context: OrpcContext): ConversationReader => conversationReader(context.actor.reach, registryProvenance(services.agents));
    const rowsOf = async (conversationId: string) => {
        const agent = services.agents.entry(conversationId);
        return agent === undefined ? [] : services.transcripts.read(agent);
    };

    const pageOf = async (link: ShareLink): Promise<SharedConversation[]> => {
        const { source } = link;
        if (source.kind !== "conversation" || link.keptBy !== "sandbox") {
            return [];
        }
        const { conversationId, detail, turns } = source;
        const messages = pickTurns(await rowsOf(conversationId), turns).length;
        return [{ id: link.id, conversationId, title: link.title, detail, sharedAt: link.updatedAt, messages, url: link.url, ...opt("turns", turns) }];
    };
    const answered = async (link: ShareLink): Promise<SharedConversation> => {
        const [page] = await pageOf(link);
        if (page === undefined || link.state === "failed") {
            throw new ORPCError("INTERNAL_SERVER_ERROR", { message: link.error ?? "this conversation could not be shared" });
        }
        return page;
    };
    const known = async (context: OrpcContext, conversationId: string): Promise<void> => {
        if (services.agents.entry(conversationId) === undefined || !readerOf(context)(conversationId)) {
            throw new ORPCError("NOT_FOUND", { message: "unknown conversation" });
        }
    };
    const listed = async (context: OrpcContext): Promise<SharedConversation[]> => {
        const reads = readerOf(context);
        const pages = await Promise.all((await links.list()).links.map(pageOf));
        return pages.flat().filter((page) => reads(page.conversationId));
    };
    const shown = async (context: OrpcContext, id: string): Promise<SharedConversation> => {
        const page = (await listed(context)).find((entry) => entry.id === id);
        if (page === undefined) {
            throw new ORPCError("NOT_FOUND", { message: "unknown share" });
        }
        return page;
    };

    return {
        // Their prompts are the conversation's own words, so they are read only by those who may read the conversation itself.
        turns: i.turns.handler(async ({ input, context }) => {
            await known(context, input.id);
            return { turns: turnOutline(await rowsOf(input.id)) };
        }),
        list: i.list.handler(async ({ context }) => ({ shares: await listed(context) })),
        create: i.create.handler(({ input, context }) =>
            answering(async () => {
                await known(context, input.conversationId);
                const { title, conversationId, detail, turns } = input;
                const source = { kind: "conversation" as const, conversationId, detail, ...opt("turns", turns) };
                return answered(await links.create({ source, keptBy: "sandbox", title, access: { kind: "link" }, expiry: "never", notify: false }));
            }),
        ),
        update: i.update.handler(({ input, context }) => answering(async () => answered(await links.update((await shown(context, input.id)).id)))),
        remove: i.remove.handler(({ input, context }) =>
            answering(async () => {
                await links.remove((await shown(context, input.id)).id);
                return { ok: true } as const;
            }),
        ),
    };
};
