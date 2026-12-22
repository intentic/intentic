import { randomBytes } from "node:crypto";
import type { ApprovedAction, ApprovedActionOutcome } from "@intentic/extension-api";
import { approvalDigest, bodyDigest, canonicalJson, deletionOf, type Edge, edgesOf, type Json, keyOf, parseReference } from "@intentic/network-protocol";
import { verifyPasskeyCosign } from "@intentic/sandbox-contract/s2s";
import { z } from "zod";
import { EXTENSION_ID } from "../log/entry.js";
import type { ApprovalItem } from "../server/publisher.js";
import { CATALOG_KEY, catalogRecord, catalogTypes, recordUri } from "./build.js";
import { envelopeRef } from "./node-store.js";
import type { Choice, NodeDraft, NodeQueue } from "./node-queue.js";
import type { NodeStore } from "./node-store.js";
import { kindOf, type NodeSettings, routeOf } from "./policy.js";
import type { SelfAuthor } from "./self.js";
import type { EnvelopeChoice, Writer } from "./writer.js";

/* HOW A CHOICE BECOMES AN ENVELOPE (policy.ts says which way): written now, or filed in the approvals queue as a draft
   whose digest is the protocol's `approvalDigest` of exactly what will be signed (the author and the record's digest;
   the device adds its key, count and clock at signing), and written once a person's yes reaches `perform`: the passkey
   co-signature checked over that digest and carried in the head as its `cosign`. After every write each other author
   the envelope concerns (whom its record names, or whom the record it replaced or took down named) gets a delivery
   (outbox.ts), and the catalog is rewritten when the set of types this author holds changed. */

export interface PublishingDeps {
    readonly store: NodeStore;
    readonly queue: NodeQueue;
    readonly writer: Writer;
    readonly self: SelfAuthor;
    readonly settings: () => Promise<NodeSettings>;
    readonly fileApproval: (item: ApprovalItem) => Promise<void>;
    // Hands an envelope to the outbox for these authors.
    readonly deliver: (envelope: string, recipients: readonly string[]) => void;
    // Told after each write, so the shelters get what they lack (client/shelter-client.ts).
    readonly written?: (() => void) | undefined;
    readonly now: () => number;
    readonly log: (message: string) => void;
}

type Unchanged = { readonly kind: `unchanged`; readonly reason: string; readonly id?: string | undefined };
// What filing a choice came to: written now, filed for a yes, or nothing to do.
export type Filed = { readonly kind: `written`; readonly id: string; readonly uri: string } | { readonly kind: `filed`; readonly id: string; readonly digest: string } | Unchanged;

const asJson = <T>(value: T): Json => z.json().parse(JSON.parse(JSON.stringify(value)));
const refused = (error: string): ApprovedActionOutcome => ({ outcome: `refused`, error });

// What a person approves: the protocol's digest of what the device will sign for this author.
const choiceDigest = (author: string, choice: Choice): string => approvalDigest({ author, body: bodyDigest(choice.record) });

// The other authors a write concerns: whom its record names, and whom the version it replaced named.
const recipientsOf = (own: string, edges: readonly Edge[]): string[] => {
    const authors = new Set<string>();
    for (const edge of edges) {
        const ref = parseReference(edge.target);
        if (ref !== undefined && (ref.kind === `author` || ref.kind === `envelope` || ref.kind === `record`) && ref.author !== own) {
            authors.add(ref.author);
        }
    }
    return [...authors].toSorted();
};

// Why an approved draft may not be written, or undefined when it may: what was approved must be what it writes, and a
// passkey co-signature, required or not, must verify over that digest for this sandbox and item.
const approvalProblem = async (draft: NodeDraft, action: ApprovedAction, author: string, sandbox: string): Promise<string | undefined> => {
    const digest = choiceDigest(author, draft.choice);
    if (digest !== action.digest || digest !== draft.digest) {
        return `what was approved is not what this draft would write`;
    }
    if (action.cosign === undefined) {
        return draft.cosign === `required` ? `this needs approving with a passkey` : undefined;
    }
    const check = await verifyPasskeyCosign(action.cosign, { sandbox, digest, item: action.id });
    return check.ok ? undefined : `the passkey co-signature does not verify: ${check.reason}`;
};

// A choice that would change nothing: the same record already at its key, or a DeleteAction of what is gone already.
const unchangedBy = (store: NodeStore, author: string, choice: Choice): Unchanged | undefined => {
    const deletion = deletionOf(choice.record);
    if (deletion?.kind === `record`) {
        return store.currentRecord(author, deletion.key) === undefined ? { kind: `unchanged`, reason: `nothing is at ${deletion.key} any more` } : undefined;
    }
    if (deletion?.kind === `envelope`) {
        const held = store.held(deletion.id);
        return held === undefined || held.husk ? { kind: `unchanged`, reason: `envelope ${deletion.id} is not held any more` } : undefined;
    }
    const key = keyOf(choice.record);
    const current = key === undefined ? undefined : store.current(author, key);
    const same = current !== undefined && canonicalJson(current.envelope?.record) === canonicalJson(choice.record);
    return same ? { kind: `unchanged`, reason: `that is already published`, id: current.id } : undefined;
};

export const createPublishing = (deps: PublishingDeps) => {
    const { store, queue, writer } = deps;

    // The catalog follows the types this author holds: written again only when that set changed.
    const keepCatalog = async (author: string): Promise<void> => {
        const types = store.currentTypes(author);
        if (canonicalJson(types) === canonicalJson(catalogTypes(store.currentRecord(author, CATALOG_KEY)?.record))) {
            return;
        }
        const current = await deps.settings();
        await writer.append({ record: catalogRecord(types, current.catalogKeywords, current.catalogLanguages) });
    };

    const commit = async (choice: EnvelopeChoice): Promise<Filed & { readonly kind: `written` }> => {
        const written = await writer.append(choice);
        const { head } = written.checked.envelope;
        const key = keyOf(choice.record);
        const recipients = recipientsOf(head.author, [...edgesOf(choice.record), ...written.replaced]);
        if (recipients.length > 0) {
            deps.deliver(written.checked.id, recipients);
        }
        if (kindOf(key) !== `catalog`) {
            await keepCatalog(head.author).catch((error: Error) => deps.log(`the catalog record was not rewritten: ${error.message}`));
        }
        deps.written?.();
        return { kind: `written`, id: written.checked.id, uri: key === undefined ? envelopeRef(head.author, written.checked.id) : recordUri(head.author, key) };
    };

    const fileDraft = async (author: string, choice: Choice, settings: NodeSettings, summary: string, details: string): Promise<Filed> => {
        const digest = choiceDigest(author, choice);
        const draft: NodeDraft = { id: `network4-${randomBytes(6).toString(`hex`)}`, choice, digest, cosign: settings.requirePasskey ? `required` : `offered`, createdAt: deps.now() };
        queue.saveDraft(draft);
        await deps.fileApproval({
            id: draft.id,
            kind: `action`,
            summary: summary.slice(0, 200),
            details: `${details}\n\nDigest: \`${digest}\``,
            instructions: `Nothing for an agent to do: the Network extension signs and publishes this as an intentic-network/4 envelope itself once it is approved.`,
            performer: { extension: EXTENSION_ID, digest },
            cosign: draft.cosign,
            status: `proposed`,
            createdAt: draft.createdAt,
        });
        return { kind: `filed`, id: draft.id, digest };
    };

    return {
        // A choice through the policy: refused when it is the node's own to write, nothing when it changes nothing.
        file: async (choice: Choice, summary: string, details: string): Promise<Filed> => {
            const settings = await deps.settings();
            const key = keyOf(choice.record);
            const route = routeOf(key, settings);
            if (route === `node-only`) {
                throw new Error(`${key ?? choice.record[`@type`]} is kept by the node itself`);
            }
            const { author } = await deps.self.ensure();
            const unchanged = unchangedBy(store, author, choice);
            if (unchanged !== undefined) {
                return unchanged;
            }
            return route === `auto` ? commit(choice) : fileDraft(author, choice, settings, summary, details);
        },
        // The approvals queue's hand-over for a draft, after a person's yes was matched and spent; undefined for an item
        // that is not one of the node's (a v1 publication).
        perform: async (action: ApprovedAction): Promise<ApprovedActionOutcome | undefined> => {
            const draft = queue.draft(action.id);
            if (draft === undefined) {
                return undefined;
            }
            if (draft.done !== undefined) {
                return { outcome: `done`, result: `envelope ${draft.done}` };
            }
            const self = await deps.self.ensure().catch((error: Error) => error);
            if (self instanceof Error) {
                return refused(self.message);
            }
            const problem = await approvalProblem(draft, action, self.author, self.document.sandbox);
            if (problem !== undefined) {
                return refused(problem);
            }
            const unchanged = unchangedBy(store, self.author, draft.choice);
            if (unchanged !== undefined) {
                return { outcome: `done`, result: unchanged.reason };
            }
            // The writer keeps nothing before the envelope is signed and verified: a failure here wrote nothing.
            const written = await commit({ ...draft.choice, cosign: action.cosign === undefined ? undefined : asJson(action.cosign) }).catch((error: Error) => error);
            if (written instanceof Error) {
                return refused(written.message);
            }
            queue.markDone(draft.id, written.id);
            return { outcome: `done`, result: `envelope ${written.id}` };
        },
    };
};

export type Publishing = ReturnType<typeof createPublishing>;
