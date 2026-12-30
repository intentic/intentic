import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join, resolve } from "node:path";
import { insideRel } from "@intentic/base/contained";
import { errnoCode } from "@intentic/base/errors";
import type { ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import type { AutomationApproval } from "@intentic/sandbox-contract/schemas/automations";
import type { Need } from "@intentic/sandbox-contract/schemas/needs";
import { type GateNeed, GateNeedSchema } from "@intentic/sandbox-contract/schemas/queued-need";
import { type PasskeyCosign, PasskeyCosignSchema } from "@intentic/sandbox-contract/protocol/s2s/passkey-cosign";
import { z } from "zod";
import { opt } from "../opt.js";
import { defineDocument } from "../store/evolution/documents.js";
import { type ApprovalLedger, openApprovalLedger } from "../store/open-document.js";

/* The owner's yes to each item in the approvals queue, pinned by a digest of what the item will do. The queue is a
 * workspace directory every turn writes, so an item's own `status` cannot be what lets it run: a turn could write
 * `approved` itself, or change an approved item before it comes due. The yes lives on the history volume instead,
 * written only by the owner's approve route and spent by the executor as it starts acting, so one yes runs once. A
 * ledger this build cannot read approves nothing. */

const LedgerSchema = z.object({
    approved: z.record(
        z.string(),
        z.object({
            digest: z.string(),
            approvedAt: z.number(),
            approver: z.string().optional(),
            // (2026-11-28) The person's passkey assertion over what they approved (protocol/s2s/passkey-cosign.ts), when
            // they approved it with one; handed to the performer with the yes. Optional, so a pin from before reads as is.
            cosign: PasskeyCosignSchema.optional(),
        }),
    ),
});

export const approvalDecisionsDocument = defineDocument({
    root: "history",
    path: "approval-decisions.json",
    // The owner's yes to each item in the approvals queue, pinned to what it will do: the queue travels with /work, and
    // an item that arrives approved without its yes is not carried out until the target's owner gives it again.
    portability: "identity",
    note: "Approve again from Approvals anything that was approved and had not run yet.",
    schema: LedgerSchema,
});

export interface ApprovalRoots {
    readonly historyRoot: string;
    // Where an item's media paths are read from, as the turn that posts them reads them.
    readonly workspaceRoot: string;
}

type Ledger = ApprovalLedger<z.infer<typeof LedgerSchema>["approved"][string]>;

/** Keyed by the item's id; the pin carries the digest, since an item approved, edited and approved again keeps its id. */
export const ledgerOf = (historyRoot: string): Ledger => openApprovalLedger(approvalDecisionsDocument, join(historyRoot, approvalDecisionsDocument.path));

// The queue's own bookkeeping, which the executor and the turn carrying an item out write as they go. Everything else
// in an item is what gets done, so a field the executor learns to act on later is covered without being listed here.
const BOOKKEEPING: ReadonlySet<string> = new Set(["id", "status", "createdAt", "startedAt", "conversationId", "finishedAt", "result", "error", "report", "earlier"]);

// A media file as its bytes, since a post attaches whatever the path holds when it runs: a picture swapped after the
// yes is a change like an edited word. Only a regular file inside the workspace is read, and opened without blocking,
// so a path an agent wrote can neither lead outside nor park the daemon on a pipe. A file that cannot be read is
// pinned as that state, which the same file still unreadable later matches and anything else does not.
const mediaFingerprint = async (workspaceRoot: string, path: string): Promise<string> => {
    const full = resolve(workspaceRoot, path);
    if ((insideRel(workspaceRoot, full) ?? "") === "") {
        return "outside the workspace";
    }
    const handle = await open(full, constants.O_RDONLY | constants.O_NONBLOCK).catch((error: unknown) => {
        const code = errnoCode(error);
        if (code === undefined) {
            throw error;
        }
        return code;
    });
    if (typeof handle === "string") {
        return `unreadable (${handle})`;
    }
    try {
        if (!(await handle.stat()).isFile()) {
            return "not a file";
        }
        const hash = createHash("sha256");
        for await (const chunk of handle.createReadStream({ autoClose: false })) {
            hash.update(chunk as Buffer);
        }
        return hash.digest("hex");
    } finally {
        await handle.close();
    }
};

// A call a gate asked about, as its yes covers it: whose conversation, and the call as its need carries it.
type AskedCall = GateNeed & { readonly conversationId: string };

// What a thing will do, as one digest: its fields but the ones named in `skip`, keys sorted and absent ones dropped (an
// undefined key is an absent one once written), and any media file's bytes in the order they are listed. One spelling for
// every kind of yes that pins itself to what it covers, so two kinds cannot disagree about what "changed" means.
export const fieldsDigest = (item: ApprovalSummary | AutomationApproval | AskedCall, skip: ReadonlySet<string>, media: readonly string[] = []): string => {
    const fields = Object.entries(item)
        .filter(([key, value]) => !skip.has(key) && value !== undefined)
        .toSorted(([left], [right]) => (left < right ? -1 : 1));
    return createHash("sha256").update(JSON.stringify({ fields, media })).digest("hex");
};

// What the item will do, as one digest: its fields but the bookkeeping, keys sorted and absent ones dropped, and each
// media file's bytes in the order the post lists them.
export const approvalDigest = async (workspaceRoot: string, item: ApprovalSummary): Promise<string> =>
    fieldsDigest(item, BOOKKEEPING, item.kind === "post" ? await Promise.all((item.media ?? []).map((path) => mediaFingerprint(workspaceRoot, path))) : []);

// Pins the owner's yes to `key` as it stands, whatever kind of thing the key names (an item in the queue by its id, a held
// wake by `wake:<id>`). Written only by a route that has already checked a person gave it.
export const recordDecision = async (
    historyRoot: string,
    key: string,
    digest: string,
    approver: string | undefined,
    now = Date.now(),
    cosign?: PasskeyCosign,
): Promise<void> => {
    const pin = { digest, approvedAt: now, ...opt("approver", approver), ...opt("cosign", cosign) };
    await ledgerOf(historyRoot).update((approved) => ({ ...approved, [key]: pin }));
};

// Pins the owner's yes to the item exactly as it is about to be written. The route records it before writing the
// file, so whoever reads the file as approved already finds its yes.
// (2026-11-28) A yes given with a passkey keeps the passkey's co-signature beside it.
export const recordApproval = async (roots: ApprovalRoots, item: ApprovalSummary, approver: string | undefined, now = Date.now(), cosign?: PasskeyCosign): Promise<void> =>
    recordDecision(roots.historyRoot, item.id, await approvalDigest(roots.workspaceRoot, item), approver, now, cosign);

// One yes, as it was spent: who gave it and when, and (2026-11-28) the passkey's co-signature when they gave it with one.
// A yes given again (a retry) has a later `approvedAt`.
export interface SpentApproval {
    readonly approver: string | undefined;
    readonly approvedAt: number;
    readonly cosign?: PasskeyCosign | undefined;
}

// Spends every yes whose digest is still its key's, in ONE serialized read-change-write of the ledger, and answers the ones
// this call spent. A yes is removed only if its digest is that of the thing as it stands now, so whoever acts on the answer
// acts on exactly what was approved, and two callers racing for one cannot both get it: the second finds the pin gone.
// One whose yes is absent or no longer matches is left alone; its standing says why.
const spendDecisions = async (
    ledger: Pick<Ledger, "update">,
    wanted: readonly { readonly key: string; readonly digest: string }[],
): Promise<ReadonlyMap<string, SpentApproval>> => {
    const spent = new Map<string, SpentApproval>();
    await ledger.update((approved) => {
        spent.clear();
        for (const { key, digest } of wanted) {
            const pin = Object.hasOwn(approved, key) ? approved[key] : undefined;
            if (pin?.digest === digest) {
                spent.set(key, { approver: pin.approver, approvedAt: pin.approvedAt, cosign: pin.cosign });
            }
        }
        return spent.size === 0 ? approved : Object.fromEntries(Object.entries(approved).filter(([key]) => !spent.has(key)));
    });
    return spent;
};

// The same for items in the approvals queue, each by its id and what it will do as it stands now.
export const spendApprovals = async (roots: ApprovalRoots, items: readonly ApprovalSummary[]): Promise<ReadonlyMap<string, SpentApproval>> =>
    spendDecisions(
        ledgerOf(roots.historyRoot),
        await Promise.all(items.map(async (item) => ({ key: item.id, digest: await approvalDigest(roots.workspaceRoot, item) }))),
    );

// Drops the yes for these keys: a rejection, an item put back in review, or whoever acts on it spending it as it starts.
export const forgetApprovals = async (historyRoot: string, ids: readonly string[]): Promise<void> => forgetIn(ledgerOf(historyRoot), ids);

const forgetIn = async (ledger: Pick<Ledger, "update">, ids: readonly string[]): Promise<void> => {
    await ledger.update((approved) => {
        if (!ids.some((id) => Object.hasOwn(approved, id))) {
            return approved;
        }
        return Object.fromEntries(Object.entries(approved).filter(([id]) => !ids.includes(id)));
    });
};

// Where a thing marked approved stands against the ledger: approved as it is now, never approved, changed since its
// yes, or not knowable because the ledger cannot be read.
export type ApprovalStanding = "approved" | "unapproved" | "changed" | "unreadable";

// One read of the ledger, then a standing per item.
export const approvalStandings = async (roots: ApprovalRoots): Promise<(item: ApprovalSummary) => Promise<ApprovalStanding>> => {
    const { approved, unreadable } = await ledgerOf(roots.historyRoot).read();
    return async (item) => {
        if (unreadable) {
            return "unreadable";
        }
        if (!Object.hasOwn(approved, item.id)) {
            return "unapproved";
        }
        return approved[item.id]?.digest === (await approvalDigest(roots.workspaceRoot, item)) ? "approved" : "changed";
    };
};

// The standing of one key against the digest of what it covers now: the same three answers, for a yes that is not an item
// in the queue.
export const decisionStanding = async (historyRoot: string, key: string, digest: string): Promise<ApprovalStanding> => {
    const { approved, unreadable } = await ledgerOf(historyRoot).read();
    if (unreadable) {
        return "unreadable";
    }
    if (!Object.hasOwn(approved, key)) {
        return "unapproved";
    }
    return approved[key]?.digest === digest ? "approved" : "changed";
};

// What a need's own record moves without changing what was allowed: that its yes was spent. And without changing what was
// asked: what came with the yes.
const SPENT_FIELDS: ReadonlySet<string> = new Set(["usedAt"]);
const ANSWER_FIELDS: ReadonlySet<string> = new Set([...SPENT_FIELDS, "approvalId", "reach"]);

type AskedNeed = Pick<Need, "id" | "conversationId"> & { readonly subject: GateNeed };

/** What a gate asks a person about a call (needs/queued/queued-need.ts), pinned from the moment it is raised, and then their
 *  yes. The needs file is a workspace file every turn writes, so a need marked met there lets nothing run by itself, and
 *  one changed since it was raised (another call behind the card, another approver on it) cannot be answered yes at all. */
export interface GateYeses {
    // Pins what is asked, before anybody can see it.
    readonly asked: (need: AskedNeed) => Promise<void>;
    // Whether the need still reads as it was asked.
    readonly stands: (need: AskedNeed) => Promise<boolean>;
    // The person's yes to exactly what was asked; false where the need no longer reads as it did.
    readonly record: (need: AskedNeed, approver: string | undefined) => Promise<boolean>;
    // The yes this call spent, or undefined where none stands for the need as it reads now.
    readonly spend: (need: AskedNeed) => Promise<SpentApproval | undefined>;
    // Lets go of an ask that ended without a yes.
    readonly forget: (id: string) => Promise<void>;
    // compat(state<1.468.0): the asks left open by a build that pinned nothing as it raised them, pinned as they stand, once.
    readonly adopt: (open: () => Promise<readonly AskedNeed[]>) => Promise<void>;
}

// Marks a ledger whose open asks were pinned by `adopt`. No need is named by an empty id.
const ADOPTED = "need:";

export const gateYeses = (ledger: Ledger): GateYeses => {
    const keyOf = (id: string): string => `need:${id}`;
    // One pin per need: what was asked, until a yes takes its place. Parsed, so the fields come in the schema's order
    // however the subject was put together.
    const digestOf = (need: AskedNeed, skip: ReadonlySet<string>): string => fieldsDigest({ ...GateNeedSchema.parse(need.subject), conversationId: need.conversationId }, skip);
    const askedOf = (need: AskedNeed): string => `asked:${digestOf(need, ANSWER_FIELDS)}`;
    const askedPin = (need: AskedNeed) => ({ digest: askedOf(need), approvedAt: Date.now() });
    return {
        asked: async (need) => {
            const pin = askedPin(need);
            await ledger.update((approved) => ({ ...approved, [keyOf(need.id)]: pin }));
        },
        stands: async (need) => (await ledger.read()).approved[keyOf(need.id)]?.digest === askedOf(need),
        record: async (need, approver) => {
            const key = keyOf(need.id);
            const pin = { digest: digestOf(need, SPENT_FIELDS), approvedAt: Date.now(), ...opt("approver", approver) };
            let stands = false;
            await ledger.update((approved) => {
                stands = approved[key]?.digest === askedOf(need);
                return stands ? { ...approved, [key]: pin } : approved;
            });
            return stands;
        },
        spend: async (need) => {
            const key = keyOf(need.id);
            return (await spendDecisions(ledger, [{ key, digest: digestOf(need, SPENT_FIELDS) }])).get(key);
        },
        forget: (id) => forgetIn(ledger, [keyOf(id)]),
        adopt: async (open) => {
            if (Object.hasOwn((await ledger.read()).approved, ADOPTED)) {
                return;
            }
            const pins = (await open()).map((need) => [keyOf(need.id), askedPin(need)] as const);
            await ledger.update((approved) => ({ ...Object.fromEntries(pins), ...approved, [ADOPTED]: { digest: "", approvedAt: Date.now() } }));
        },
    };
};
