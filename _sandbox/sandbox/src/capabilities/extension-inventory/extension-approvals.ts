import { createHash } from "node:crypto";
import { join } from "node:path";
import { diffPowerMaps, type ExtensionManifest, powerSentenceNow, powersOf, type PowersDiff } from "@intentic/extension-manifest";
import { z } from "zod";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import { defineDocument } from "../../store/evolution/documents.js";
import { openApprovalLedger, openDocument } from "../../store/open-document.js";
import { invalidateContributions } from "../contributions.js";
import { opt } from "../../opt.js";

/* The owner's yes to each workspace extension, pinned by its id and a digest of the powers it declared then: given by the
 * Approve press, or by a land that carried the extension (extensions/landed-extensions.ts). Kept under the history root:
 * an agent can write the extension's folder, so its approval must sit where no workspace write reaches. Code edited under
 * the same powers keeps the yes; a ledger this build cannot read approves nothing. */

const LedgerSchema = z.object({
    approved: z.record(
        z.string(),
        z.object({
            digest: z.string(),
            powers: z.record(z.string(), z.string()),
            approvedAt: z.number(),
            // Added 2026-12-02, optional: who approved it when it was not the owner's press or a land (GUARDRAILS_APPROVER).
            by: z.string().optional(),
        }),
    ),
});

export const extensionApprovalsDocument = defineDocument({
    root: "history",
    path: "extension-approvals.json",
    // The owner's yes to each workspace extension's declared powers, decided again by the target's owner.
    portability: "identity",
    note: "Approve the extensions written in this workspace again from Extensions.",
    schema: LedgerSchema,
});

// Keyed by extension id; the pin carries the digest, since one id is approved again for new powers.
const ledgerOf = (historyRoot: string) => openApprovalLedger(extensionApprovalsDocument, join(historyRoot, extensionApprovalsDocument.path));

/* The workspace extensions the owner's guardrails leave for a person's press whatever they allow
 * (extensions/unasked-extensions.ts), each until a person approves it or it is removed: `revoked`, one the owner took
 * back; `outside-content`, one found waiting while a turn that had taken in outside content was running. (2026-12-02,
 * the guardrails audit) Without it a yes taken back came straight back at Comfort's next settle, and an extension a
 * fetched page planted was approved by any settle after its turn ended. */

const HoldsSchema = z.object({
    held: z.record(z.string(), z.object({ at: z.number(), why: z.enum(["revoked", "outside-content"]) })),
});

export type ExtensionHold = z.infer<typeof HoldsSchema>["held"][string]["why"];

export const extensionHoldsDocument = defineDocument({
    root: "history",
    path: "extension-holds.json",
    // Only ever makes the target ask where it would not have: safe to carry, and the source's reasons still hold there.
    portability: "carry",
    schema: HoldsSchema,
});

// A file this build cannot read is refused, never set aside: written over, every hold in it would be lost unseen.
const holdsOf = (historyRoot: string) =>
    openDocument(extensionHoldsDocument, join(historyRoot, extensionHoldsDocument.path), { fallback: () => ({ held: {} }), onUnreadable: "refuse" });

/** The held extensions by id, or `all` when this build cannot read the file: then the guardrails approve none. */
export const extensionHolds = async (historyRoot: string): Promise<ReadonlyMap<string, ExtensionHold> | "all"> => {
    const holds = await holdsOf(historyRoot).state();
    return holds.unreadable ? "all" : new Map(Object.entries(holds.value.held).map(([id, hold]) => [id, hold.why]));
};

/** Holds these extensions back from the guardrails' yes; one already held keeps its first reason. */
export const holdExtensions = async (historyRoot: string, ids: readonly string[], why: ExtensionHold, now = Date.now()): Promise<void> => {
    if (ids.length === 0) {
        return;
    }
    await holdsOf(historyRoot).update((current) => {
        const fresh = ids.filter((id) => !Object.hasOwn(current.held, id));
        return fresh.length === 0 ? current : { held: { ...current.held, ...Object.fromEntries(fresh.map((id) => [id, { at: now, why }])) } };
    });
};

const releaseHold = async (historyRoot: string, id: string): Promise<void> => {
    const holds = holdsOf(historyRoot);
    // Unreadable, it holds every extension anyway (`extensionHolds`), and the yes this follows needs nothing lifted.
    if ((await holds.state()).unreadable) {
        return;
    }
    await holds.update((current) => {
        if (!Object.hasOwn(current.held, id)) {
            return current;
        }
        const { [id]: _released, ...rest } = current.held;
        return { held: rest };
    });
};

// Over the power KEYS, sorted: a relabelled view keeps its approval, a newly declared power does not.
const digestOf = (powers: ReadonlyMap<string, string>): string => createHash("sha256").update(JSON.stringify([...powers.keys()].toSorted())).digest("hex");

export const powersDigest = (manifest: ExtensionManifest): string => digestOf(powersOf(manifest));

export interface ExtensionApproval {
    // Approved for exactly the powers it declares now; only then does anything of it run.
    readonly approved: boolean;
    readonly digest: string;
    // What saying yes allows, against the powers approved before when there were any.
    readonly powers: PowersDiff;
    readonly approvedBefore: boolean;
}

// One read of the ledger, then a verdict per extension; an enumeration judges every workspace extension against it.
export const extensionApprovals = async (historyRoot: string): Promise<(id: string, manifest: ExtensionManifest) => ExtensionApproval> => {
    const { approved } = await ledgerOf(historyRoot).read();
    return (id, manifest) => {
        const pin = approved[id];
        const powers = powersOf(manifest);
        const digest = digestOf(powers);
        return {
            approved: pin?.digest === digest,
            digest,
            powers: diffPowerMaps(new Map(Object.entries(pin?.powers ?? {}).map(([key, kept]) => [key, powerSentenceNow(key, kept)])), powers),
            approvedBefore: pin !== undefined,
        };
    };
};

// `by`: who approved it, when not the owner's own press or a land (the owner's guardrails, extensions/unasked-extensions.ts).
// A person's yes (no `by`) also lifts any hold on it, so the guardrails answer for it again from then on.
export const approveExtension = async (historyRoot: string, id: string, manifest: ExtensionManifest, now = Date.now(), by?: string): Promise<void> => {
    const powers = powersOf(manifest);
    const pin = { digest: digestOf(powers), powers: Object.fromEntries(powers), approvedAt: now, ...opt("by", by) };
    try {
        await ledgerOf(historyRoot).update((approved) => ({ ...approved, [id]: pin }));
        if (by === undefined) {
            await releaseHold(historyRoot, id);
        }
    } finally {
        // The ledger lives on the history root, which no watcher reads: only its writers can move the cached inventory.
        invalidateContributions();
    }
    // It now stands among the yeses the owner can take back (needs/standing-grants.ts).
    publishRuntimeChange("grants");
};

// A removed extension written again later asks again, whatever it declares; a hold on it goes with it.
export const forgetExtensionApproval = async (historyRoot: string, id: string): Promise<void> => {
    try {
        await ledgerOf(historyRoot).update((approved) => {
            if (!(id in approved)) {
                return approved;
            }
            const { [id]: _forgotten, ...rest } = approved;
            return rest;
        });
        await releaseHold(historyRoot, id);
    } finally {
        invalidateContributions();
    }
    publishRuntimeChange("grants");
};

// The extensions the owner approved and that still stand, newest first, for the list where a yes is taken back (the Access
// tab's Sandbox-wide permissions): each with the powers it was approved for, in the sentences the approval card showed, or
// today's where a power has since been given words of its own (`powerSentenceNow`). An unreadable ledger approves
// nothing, so it reads as no extensions, and `unreadable` says why.
export const approvedExtensions = async (
    historyRoot: string,
): Promise<{
    readonly extensions: readonly { readonly id: string; readonly powers: readonly string[]; readonly approvedAt: number; readonly by?: string }[];
    readonly unreadable: boolean;
}> => {
    const { approved, unreadable } = await ledgerOf(historyRoot).read();
    const extensions = Object.entries(approved)
        .map(([id, pin]) => ({
            id,
            powers: Object.entries(pin.powers).map(([key, kept]) => powerSentenceNow(key, kept)),
            approvedAt: pin.approvedAt,
            ...opt("by", pin.by),
        }))
        .toSorted((left, right) => right.approvedAt - left.approvedAt);
    return { extensions, unreadable };
};

// Whether there was an approval to take back. The extension's folder is untouched: it goes back to waiting for a yes,
// exactly as it stood before it was approved, and for a person's: held, so the owner's guardrails never give it again.
export const revokeExtensionApproval = async (historyRoot: string, id: string, now = Date.now()): Promise<boolean> => {
    let found = false;
    try {
        await ledgerOf(historyRoot).update((approved) => {
            if (!Object.hasOwn(approved, id)) {
                return approved;
            }
            found = true;
            return Object.fromEntries(Object.entries(approved).filter(([pinned]) => pinned !== id));
        });
        if (found) {
            await holdExtensions(historyRoot, [id], "revoked", now);
        }
    } finally {
        invalidateContributions();
    }
    if (found) {
        publishRuntimeChange("grants");
    }
    return found;
};
