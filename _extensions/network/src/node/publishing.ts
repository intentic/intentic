import { randomBytes } from "node:crypto";
import type { ApprovedAction, ApprovedActionOutcome } from "@intentic/extension-api";
import { canonicalJson, edgesOf, type EntryChoice, entryDigest, type Json } from "@intentic/network-protocol";
import { verifyPasskeyCosign } from "@intentic/sandbox-contract/s2s";
import { z } from "zod";
import { EXTENSION_ID } from "../log/entry.js";
import type { ApprovalItem } from "../server/publisher.js";
import { CATALOG_KEY, catalogRecord, catalogTypes, entryUri } from "./build.js";
import type { NodeNet } from "./node-net.js";
import type { NodeDraft, NodeStore } from "./node-store.js";
import { notifyTargets, sendNotifies } from "./notify.js";
import { kindOf, type NodeSettings, routeOf } from "./policy.js";
import type { Choice, Writer } from "./writer.js";

/* HOW A CHOICE BECOMES AN ENTRY (policy.ts says which way): appended now, or filed in the approvals queue as a v2 draft
   whose digest is `entryDigest` of exactly what will be written, and appended once a person's yes reaches `perform`
   (the passkey co-signature checked over that digest, and carried in the entry as its `cosign`). After every append the
   authors the entry concerns are notified, in the background, and the catalog is rewritten when the set of types the
   log holds changed. */

export interface PublishingDeps {
    readonly store: NodeStore;
    readonly writer: Writer;
    readonly net: NodeNet;
    readonly settings: () => Promise<NodeSettings>;
    readonly fileApproval: (item: ApprovalItem) => Promise<void>;
    readonly ownAddresses: () => Promise<readonly string[]>;
    readonly sandbox: () => Promise<string>;
    readonly now: () => number;
    readonly log: (message: string) => void;
}

type Unchanged = { readonly kind: `unchanged`; readonly reason: string; readonly seq?: number | undefined };
// What filing a choice came to: written now, filed for a yes, or nothing to do.
export type Filed = { readonly kind: `written`; readonly seq: number; readonly uri: string } | { readonly kind: `filed`; readonly id: string; readonly digest: string } | Unchanged;

const asJson = <T>(value: T): Json => z.json().parse(JSON.parse(JSON.stringify(value)));
const refused = (error: string): ApprovedActionOutcome => ({ outcome: `refused`, error });

// Why an approved draft may not be written, or undefined when it may: what was approved must be what it writes, and a
// passkey co-signature, required or not, must verify over that digest for this sandbox and item.
const approvalProblem = async (draft: NodeDraft, action: ApprovedAction, sandbox: string): Promise<string | undefined> => {
    const digest = entryDigest(draft.choice);
    if (digest !== action.digest || digest !== draft.digest) {
        return `what was approved is not what this draft would write`;
    }
    if (action.cosign === undefined) {
        return draft.cosign === `required` ? `this needs approving with a passkey` : undefined;
    }
    const check = await verifyPasskeyCosign(action.cosign, { sandbox, digest, item: action.id });
    return check.ok ? undefined : `the passkey co-signature does not verify: ${check.reason}`;
};

// The catalog follows the types the log holds: written again only when that set changed.
const keepCatalog = async ({ store, writer, settings }: Pick<PublishingDeps, `store` | `writer` | `settings`>): Promise<void> => {
    const types = store.currentTypes();
    if (canonicalJson(types) === canonicalJson(catalogTypes(store.current(CATALOG_KEY)?.entry.record))) {
        return;
    }
    const current = await settings();
    await writer.append({ op: `put`, key: CATALOG_KEY, record: catalogRecord(types, current.catalogKeywords, current.catalogLanguages) });
};

// A choice that would change nothing: the same record already at its key, or nothing left to remove.
const unchangedBy = (store: NodeStore, choice: EntryChoice): Unchanged | undefined => {
    const current = store.current(choice.key);
    if (choice.op === `del`) {
        return current === undefined ? { kind: `unchanged`, reason: `nothing is at ${choice.key} any more` } : undefined;
    }
    const same = current !== undefined && canonicalJson(current.entry.record) === canonicalJson(choice.record);
    return same ? { kind: `unchanged`, reason: `that is already in the log`, seq: current.seq } : undefined;
};

export const createPublishing = (deps: PublishingDeps) => {
    const { store, writer } = deps;
    const pending = new Set<Promise<void>>();
    const track = (work: Promise<void>): void => {
        pending.add(work);
        void work.finally(() => pending.delete(work));
    };

    const commit = async (choice: Choice): Promise<Filed & { readonly kind: `written` }> => {
        const appended = await writer.append(choice);
        const own = await deps.ownAddresses();
        const record = appended.entry.op === `put` ? appended.entry.record : undefined;
        const targets = notifyTargets(own, [...(record === undefined ? [] : edgesOf(record)), ...appended.replaced]);
        if (targets.length > 0) {
            track(sendNotifies({ net: deps.net, log: deps.log }, own[0] ?? ``, targets, appended.entry.seq, appended.leaf));
        }
        if (kindOf(choice.key) !== `catalog`) {
            await keepCatalog(deps).catch((error: Error) => deps.log(`the v2 catalog was not rewritten: ${error.message}`));
        }
        return { kind: `written`, seq: appended.entry.seq, uri: entryUri(own[0] ?? ``, appended.entry.seq, appended.leaf) };
    };

    const fileDraft = async (choice: EntryChoice, settings: NodeSettings, summary: string, details: string): Promise<Filed> => {
        const digest = entryDigest(choice);
        const draft: NodeDraft = { id: `network2-${randomBytes(6).toString(`hex`)}`, choice, digest, cosign: settings.requirePasskey ? `required` : `offered`, createdAt: deps.now() };
        store.saveDraft(draft);
        await deps.fileApproval({
            id: draft.id,
            kind: `action`,
            summary: summary.slice(0, 200),
            details: `${details}\n\nDigest: \`${digest}\``,
            instructions: `Nothing for an agent to do: the Network extension writes this to its intentic-network/2 log itself once it is approved.`,
            performer: { extension: EXTENSION_ID, digest },
            cosign: draft.cosign,
            status: `proposed`,
            createdAt: draft.createdAt,
        });
        return { kind: `filed`, id: draft.id, digest };
    };

    return {
        // A choice through the policy: refused when it is the node's own to write, nothing when it changes nothing.
        file: async (choice: EntryChoice, summary: string, details: string): Promise<Filed> => {
            const settings = await deps.settings();
            const route = routeOf(choice, settings);
            if (route === `node-only`) {
                throw new Error(`${choice.key} is kept by the node itself`);
            }
            const unchanged = unchangedBy(store, choice);
            if (unchanged !== undefined) {
                return unchanged;
            }
            return route === `auto` ? commit(choice) : fileDraft(choice, settings, summary, details);
        },
        // The approvals queue's hand-over for a v2 draft, after a person's yes was matched and spent; undefined for an item
        // that is not one of the node's (a v1 publication).
        perform: async (action: ApprovedAction): Promise<ApprovedActionOutcome | undefined> => {
            const draft = store.draft(action.id);
            if (draft === undefined) {
                return undefined;
            }
            if (draft.doneSeq !== undefined) {
                return { outcome: `done`, result: `v2 entry ${draft.doneSeq}` };
            }
            const problem = await approvalProblem(draft, action, await deps.sandbox());
            if (problem !== undefined) {
                return refused(problem);
            }
            const unchanged = unchangedBy(store, draft.choice);
            if (unchanged !== undefined) {
                return { outcome: `done`, result: unchanged.reason };
            }
            // The writer writes nothing before its checkpoint is signed: a failure here left the log as it was.
            const written = await commit({ ...draft.choice, cosign: action.cosign === undefined ? undefined : asJson(action.cosign) }).catch((error: Error) => error);
            if (written instanceof Error) {
                return refused(written.message);
            }
            store.markDone(draft.id, written.seq);
            return { outcome: `done`, result: `v2 entry ${written.seq}` };
        },
        // Every outbound notify started so far, settled.
        idle: async (): Promise<void> => {
            while (pending.size > 0) {
                await Promise.allSettled(pending);
            }
        },
    };
};

export type Publishing = ReturnType<typeof createPublishing>;
