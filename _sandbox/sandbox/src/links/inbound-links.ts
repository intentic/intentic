import { randomBytes, randomUUID } from "node:crypto";
import {
    LINK_TOKEN_PREFIX,
    type LinkPeer,
    LinkPeerSchema,
    type LinkTerms,
    LinkTermsSchema,
    type InboundLinkSummary,
} from "@intentic/sandbox-contract/schemas/links";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { z } from "zod";
import { tokenEquals } from "../auth/auth.js";
import { at as under, drop, isJsonObject, type JsonObject, nested, retireEntries } from "../store/evolution/conversions.js";
import { defineDocument } from "../store/evolution/documents.js";
import { openDocument } from "../store/open-document.js";
import { opt } from "../opt.js";
import { wakeLinkTaskStatus } from "./link-task-status-wait.js";
import { type StoredLinkTask, StoredLinkTaskSchema, type TaskBook, taskBookOf } from "./task-book.js";

// compat(daemon<1.437.0): the whole of a link; a sandbox with contacts is one (s2s/contacts/).
// INBOUND LINKS: another of the owner's sandboxes allowed to hand this one tasks. The owner mints one (from their editor,
// usually while pairing the two sandboxes), the asking sandbox keeps its token on a `link` card, and every task it hands
// over runs here under the terms written on the link, which only this sandbox's owner changes. The token is hashed at
// rest like a control token's and shown once.
//
// A link reaches only the conversations it opened: each one is filed on the link as a task, and the link doors answer
// for nothing else (links.routes.ts). That list is the whole of a link's reach, which is why it lives with the
// credential rather than in the conversation registry.
//
// Once both sandboxes have contacts a link is upgraded into one (links/upgrade/, 2026-11-27): its tasks move to the
// contact's book and its token resolves at no door any more. The record stays, marked with the contact it became, so the
// owner still reads where the link went, and its hash answers only a repeat of the upgrade itself (the same contact).

const StoredLinkSchema = z.object({
    id: z.string(),
    label: z.string(),
    hash: z.string(),
    from: LinkPeerSchema.optional(),
    terms: LinkTermsSchema,
    createdAt: z.number(),
    createdBy: z.string().optional(),
    lastUsedAt: z.number().optional(),
    tasks: z.array(StoredLinkTaskSchema),
    // Set once it became a contact (links/upgrade/): the contact's id here, when, and the key the token vouched for, which a
    // repeat of the upgrade must post again (absent on a link upgraded before it was kept: such a token answers no repeat).
    upgraded: z.object({ contact: z.string(), at: z.number(), fingerprint: z.string().optional() }).optional(),
});
type StoredLink = z.infer<typeof StoredLinkSchema>;
const StoredLinksSchema = z.object({ links: z.array(StoredLinkSchema) });
type StoredLinks = z.infer<typeof StoredLinksSchema>;

// On the history volume beside the control tokens: a file in the workspace would let a turn plant a link of its own.
export const inboundLinksDocument = defineDocument({
    root: "history",
    path: "identity/links.json",
    // The links other sandboxes hand this one tasks through: hashed tokens like the control
    // tokens, each minted here, and the tasks filed under them; elsewhere they would let the paired sandboxes reach the
    // target in this one's name.
    portability: "identity",
    note: "Pair the sandboxes that hand this one tasks again from its Access tab: their links name the source sandbox.",
    schema: StoredLinksSchema,
    history: [
        // 2026-11-11: accounts links were withdrawn (links.md). One minted only to lend model accounts (no tasks, no
        // records, no operating) is left allowing nothing, so it is retired; every other link loses its `accounts` term.
        ...nested("links", [
            retireEntries(
                "retires a link minted only to lend model accounts, withdrawn in favour of the connections hub",
                (entry): entry is JsonObject =>
                    isJsonObject(entry) &&
                    isJsonObject(entry["terms"]) &&
                    entry["terms"]["tasks"] === false &&
                    entry["terms"]["records"] !== true &&
                    entry["terms"]["operate"] !== true,
            ),
        ]),
        under("links.*.terms", drop("accounts")),
    ],
});

// How often lastUsedAt is written, so a busy link does not make its file a hot path.
const TOUCH_INTERVAL_MS = 60_000;

// The stored link a presented token was minted as, upgraded or not.
const presentedAs = (stored: StoredLinks, presented: string): StoredLink | undefined => {
    if (!presented.startsWith(LINK_TOKEN_PREFIX)) {
        return undefined;
    }
    const hash = sha256Hex(presented);
    // Fixed-length hex digests, so the comparison is timing-safe whatever was presented.
    return stored.links.find((candidate) => tokenEquals(candidate.hash, hash));
};

// A presented token, resolved: which link it is, what that link is held to, and the sandbox it was minted for.
export interface ResolvedLink {
    readonly id: string;
    readonly label: string;
    readonly terms: LinkTerms;
    readonly from?: LinkPeer | undefined;
}

// New terms as a request carries them: any field left out (or undefined) keeps what the link has.
export type LinkTermsPatch = { readonly [K in keyof LinkTerms]?: LinkTerms[K] | undefined };
// An update may also take the role or the service off, with null.
export type LinkTermsChange = Omit<LinkTermsPatch, "actsAs" | "runAs"> & {
    readonly actsAs?: string | null | undefined;
    readonly runAs?: string | null | undefined;
};

export interface MintedLink {
    readonly id: string;
    readonly token: string;
}

// What a retired link keeps of the contact it became.
export type UpgradedLink = NonNullable<StoredLink["upgraded"]>;

// `addTask` answers undefined for a link revoked meanwhile.
export interface InboundLinks extends TaskBook {
    readonly mint: (
        label: string,
        options: { readonly from?: LinkPeer | undefined; readonly terms?: LinkTermsPatch | undefined; readonly createdBy?: string | undefined },
    ) => Promise<MintedLink>;
    readonly resolve: (presented: string) => Promise<ResolvedLink | undefined>;
    readonly touch: (id: string, now?: number) => Promise<void>;
    readonly list: () => Promise<InboundLinkSummary[]>;
    readonly summary: (id: string) => Promise<InboundLinkSummary | undefined>;
    readonly update: (id: string, change: LinkTermsChange & { readonly label?: string | undefined }) => Promise<InboundLinkSummary | undefined>;
    readonly revoke: (id: string) => Promise<boolean>;
    // The link a presented token was minted as, once it was upgraded into a contact: what a repeat of the upgrade reads.
    readonly resolveUpgraded: (presented: string) => Promise<(ResolvedLink & { readonly upgraded: UpgradedLink }) | undefined>;
    // Marks the link upgraded into `contact` for the key `fingerprint` and takes every task it filed out of it, answered
    // for the contact's book; undefined when it was upgraded already, which an upgrade never does twice.
    readonly upgrade: (id: string, contact: string, fingerprint: string, now?: number) => Promise<readonly StoredLinkTask[] | undefined>;
}

const summaryOf = (link: StoredLink): InboundLinkSummary => ({
    id: link.id,
    label: link.label,
    ...opt("from", link.from),
    terms: link.terms,
    createdAt: link.createdAt,
    ...opt("createdBy", link.createdBy),
    ...opt("lastUsedAt", link.lastUsedAt),
    conversations: link.tasks.filter((task) => task.state !== "held" && task.state !== "declined").length,
    ...opt("upgraded", link.upgraded === undefined ? undefined : { contact: link.upgraded.contact, at: link.upgraded.at }),
    requests: link.tasks
        .filter((task) => task.state === "held")
        .toSorted((left, right) => left.askedAt - right.askedAt)
        .map((task) => ({
            id: task.requestId,
            conversationId: task.conversationId,
            task: (task.task ?? "").slice(0, 2_000),
            ...opt("title", task.title),
            askedAt: task.askedAt,
        })),
});

// A patch's named fields only: one left undefined keeps what is there rather than clearing it.
const definedOf = (patch: LinkTermsPatch): LinkTermsPatch => Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));

export const fileInboundLinks = (path: string): InboundLinks => {
    // Refused rather than set aside when this build cannot read it, as the control tokens are: setting it aside would
    // revoke every link at once.
    const file = openDocument<typeof inboundLinksDocument, StoredLinks>(inboundLinksDocument, path, {
        unknownKeys: true,
        fallback: () => ({ links: [] }),
        onUnreadable: "refuse",
    });
    const changeLink = async (id: string, change: (link: StoredLink) => StoredLink): Promise<StoredLink | undefined> => {
        let changed: StoredLink | undefined;
        await file.update((stored) => {
            const at = stored.links.findIndex((link) => link.id === id);
            const link = stored.links[at];
            if (link === undefined) {
                return stored;
            }
            changed = change(link);
            return { links: stored.links.map((candidate, index) => (index === at ? (changed ?? candidate) : candidate)) };
        });
        return changed;
    };
    return {
        ...taskBookOf({
            lists: async () => (await file.read()).links.map((link) => ({ id: link.id, label: link.label, tasks: link.tasks })),
            change: async ({ id }, edit) => void (await changeLink(id, (link) => ({ ...link, tasks: [...edit(link.tasks)] }))),
        }),
        mint: async (label, options) => {
            const token = `${LINK_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
            const id = `lnk-${randomUUID()}`;
            await file.update((stored) => ({
                links: [
                    ...stored.links,
                    {
                        id,
                        label,
                        hash: sha256Hex(token),
                        ...opt("from", options.from),
                        terms: LinkTermsSchema.parse(definedOf(options.terms ?? {})),
                        createdAt: Date.now(),
                        ...opt("createdBy", options.createdBy),
                        tasks: [],
                    },
                ],
            }));
            return { id, token };
        },
        resolve: async (presented) => {
            const link = presentedAs(await file.read(), presented);
            return link === undefined || link.upgraded !== undefined ? undefined : { id: link.id, label: link.label, terms: link.terms, ...opt("from", link.from) };
        },
        resolveUpgraded: async (presented) => {
            const link = presentedAs(await file.read(), presented);
            return link?.upgraded === undefined ? undefined : { id: link.id, label: link.label, terms: link.terms, ...opt("from", link.from), upgraded: link.upgraded };
        },
        upgrade: async (id, contact, fingerprint, now = Date.now()) => {
            let taken: readonly StoredLinkTask[] | undefined;
            await changeLink(id, (link) => {
                if (link.upgraded !== undefined) {
                    return link;
                }
                taken = link.tasks;
                return { ...link, tasks: [], upgraded: { contact, at: now, fingerprint } };
            });
            return taken;
        },
        touch: async (id, now = Date.now()) => {
            await file.update((stored) => {
                const link = stored.links.find((candidate) => candidate.id === id);
                if (link === undefined || (link.lastUsedAt !== undefined && now - link.lastUsedAt < TOUCH_INTERVAL_MS)) {
                    return stored;
                }
                return { links: stored.links.map((candidate) => (candidate.id === id ? { ...candidate, lastUsedAt: now } : candidate)) };
            });
        },
        list: async () => (await file.read()).links.map(summaryOf),
        summary: async (id) => {
            const link = (await file.read()).links.find((candidate) => candidate.id === id);
            return link === undefined ? undefined : summaryOf(link);
        },
        update: async (id, change) => {
            const { label, actsAs, runAs, ...terms } = change;
            const link = await changeLink(id, (current) => {
                // null takes the field off; absence keeps it.
                const { actsAs: wornBefore, runAs: ranBefore, ...kept } = current.terms;
                const worn = actsAs === null ? undefined : (actsAs ?? wornBefore);
                const ran = runAs === null ? undefined : (runAs ?? ranBefore);
                return {
                    ...current,
                    ...opt("label", label),
                    terms: LinkTermsSchema.parse({ ...kept, ...definedOf(terms), ...opt("actsAs", worn), ...opt("runAs", ran) }),
                };
            });
            return link === undefined ? undefined : summaryOf(link);
        },
        revoke: async (id) => {
            let gone: StoredLink | undefined;
            await file.update((stored) => {
                gone = stored.links.find((link) => link.id === id);
                return gone === undefined ? stored : { links: stored.links.filter((link) => link.id !== id) };
            });
            // A status read held on one of its tasks answers now that the task is gone, not on its next timed look.
            for (const task of gone?.tasks ?? []) {
                wakeLinkTaskStatus(task.conversationId);
            }
            return gone !== undefined;
        },
    };
};
