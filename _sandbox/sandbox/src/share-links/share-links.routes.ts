import { shareLinksContract } from "@intentic/sandbox-contract/contracts/share-links.contract";
import type { ShareLinkSource } from "@intentic/sandbox-contract/schemas/share-link";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { noteAudit } from "../audit/audit-http.js";
import { conversationReader, registryProvenance } from "../auth/scope/conversation-reader.js";
import type { Services } from "../composition.js";
import { type LinkAct, type LinkCall, linkRefusal } from "./share-links-gate.js";
import { platformShareLinks } from "./share-links-platform.js";
import { ShareLinkError } from "./share-links-publish.js";
import { createShareLinksService, type ShareLinksService } from "./share-links-service.js";
import { takeSnapshot } from "./share-links-snapshot.js";
import type { StoredLink } from "./share-links-store.js";

// Shared links (share-links-service.ts): every route is a deliberate act on one link, answered with the link itself
// (`url`, its key in its fragment) and never with a key alone. A link's copy is a snapshot: nothing moves it but Update.
// Who may call them is the conversation share's rule: a read for the sandbox's people, a change for maintainers; the
// agent token reaches list, create, update and remove, for the agent's `share-links` command, and what a program asks
// to publish goes through the owner's guardrail first (share-links-gate.ts).

export type ShareLinksRoutesDeps = Pick<
    Services,
    "shareLinks" | "config" | "agents" | "transcripts" | "privacyShield" | "workspace" | "outwardGate" | "activity" | "logger"
>;

const asOrpc = (error: Error): Error => (error instanceof ShareLinkError ? new ORPCError(error.code, { message: error.message }) : error);

const answering = <T>(work: () => Promise<T>): Promise<T> =>
    work().catch((error: Error) => {
        throw asOrpc(error);
    });

// What the audit keeps of a link: which, of what kind, open to whom; never its title, key or link.
const auditOf = (link: { readonly id: string; readonly source: ShareLinkSource; readonly access: { readonly kind: string } }, extra: Record<string, string> = {}): void =>
    noteAudit({ target: link.id, details: { source: link.source.kind, access: link.access.kind, ...extra } });

export const createShareLinksRoutes = (services: ShareLinksRoutesDeps, service?: ShareLinksService) => {
    const i = implement(shareLinksContract).$context<OrpcContext>();
    const links =
        service ??
        createShareLinksService({
            store: services.shareLinks,
            platform: platformShareLinks(services.config),
            snapshot: (source, title, now) => takeSnapshot({ ...services, workspaceRoot: services.workspace.root }, source, title, now),
        });

    // A conversation's link is as visible as the conversation; a file's or folder's as the workspace.
    const readable = (context: OrpcContext) => {
        const reads = conversationReader(context.identity, registryProvenance(services.agents));
        return (source: ShareLinkSource): boolean => source.kind !== "conversation" || reads(source.conversationId);
    };

    const visible = async (context: OrpcContext, id: string): Promise<StoredLink> => {
        const link = await links.get(id);
        if (link === undefined || !readable(context)(link.source)) {
            throw new ORPCError("NOT_FOUND", { message: "this sandbox made no such link, or it was stopped" });
        }
        return link;
    };

    // A person's own press publishes; anything else asks the owner's guardrail first.
    const gated = async (context: OrpcContext, act: LinkAct, call: LinkCall): Promise<void> => {
        if (context.identity !== undefined) {
            return;
        }
        const refused = await linkRefusal(services, context.headers, act, call);
        if (refused !== undefined) {
            throw new ORPCError("FORBIDDEN", { message: refused });
        }
    };

    return {
        list: i.list.handler(async ({ context }) => {
            const listed = await links.list();
            const shows = readable(context);
            return { ...listed, links: listed.links.filter((link) => shows(link.source)) };
        }),

        create: i.create.handler(({ input, context }) =>
            answering(async () => {
                if (!readable(context)(input.source)) {
                    throw new ORPCError("NOT_FOUND", { message: "unknown conversation" });
                }
                await gated(context, "link.create", {
                    title: input.title,
                    source: input.source,
                    access: input.access.kind,
                    invitees: input.access.kind === "invite" ? input.access.emails : undefined,
                    expiry: input.expiry,
                    notify: input.notify,
                });
                const link = await links.create(input);
                auditOf(link, { expiry: input.expiry, notify: String(input.notify) });
                return link;
            }),
        ),

        update: i.update.handler(({ input, context }) =>
            answering(async () => {
                const existing = await visible(context, input.id);
                await gated(context, "link.update", { id: existing.id, title: existing.title, source: existing.source });
                const link = await links.update(existing.id);
                auditOf(link);
                return link;
            }),
        ),

        settings: i.settings.handler(({ input, context }) =>
            answering(async () => {
                await visible(context, input.id);
                const link = await links.settings(input);
                auditOf(link, { changed: Object.keys(input).filter((key) => key !== "id").join(",") });
                return link;
            }),
        ),

        remove: i.remove.handler(({ input, context }) =>
            answering(async () => {
                const existing = await visible(context, input.id);
                await links.remove(existing.id);
                auditOf(existing);
                return { ok: true } as const;
            }),
        ),
    };
};
