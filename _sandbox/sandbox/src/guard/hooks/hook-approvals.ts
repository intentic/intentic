import { join } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import {
    HookMarketplaceSchema,
    type HookPlugin,
    HookPluginSchema,
    type HookRequests,
    HookScriptSchema,
    type SettingsHook,
    SettingsHookSchema,
} from "@intentic/sandbox-contract/schemas/approvals";
import type { TurnNote } from "@intentic/sandbox-contract/events/transcript";
import { z } from "zod";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import { at, mapValue } from "../../store/evolution/conversions.js";
import { defineDocument } from "../../store/evolution/documents.js";
import { openApprovalLedger, openDocument } from "../../store/open-document.js";
import type { ModuleReader } from "./plugin-modules.js";
import { type HookPlace, type HookSet, settingsHookSet } from "./settings-hooks.js";
import { GUARDRAILS_APPROVER } from "@intentic/sandbox-contract/schemas/needs";
import { opt } from "../../opt.js";

/* The owner's yes to a set of Claude Code hooks (settings-hooks.ts), pinned by its digest, and the sets turns found still
 * waiting for one. Both files sit under the history root: an agent writes the hooks, so their approval must live where no
 * workspace write reaches. A ledger this build cannot read approves nothing. */

const LedgerSchema = z.object({
    approved: z.record(
        z.string(),
        z.object({
            approvedAt: z.number(),
            hooks: z.array(SettingsHookSchema),
            // Added 2026-12-02, optional: who approved it when it was not the owner's own press (GUARDRAILS_APPROVER).
            by: z.string().optional(),
        }),
    ),
});

export const hookApprovalsDocument = defineDocument({
    root: "history",
    path: "hook-approvals.json",
    // The owner's yes to a workspace's hooks, pinned to their bytes: a trust decision the target's owner makes again.
    portability: "identity",
    note: "Approve the workspace's Claude Code hooks again from Approvals.",
    schema: LedgerSchema,
});

const StoredRequestSchema = z.object({
    seenAt: z.number(),
    conversationId: z.string().optional(),
    hooks: z.array(SettingsHookSchema),
    scripts: z.array(HookScriptSchema),
    // Added 2026-10-04, optional so a request filed before plugins counted still reads.
    plugins: z.array(HookPluginSchema).optional(),
    marketplaces: z.array(HookMarketplaceSchema).optional(),
    dismissed: z.boolean().optional(),
});
const RequestsSchema = z.object({ requests: z.record(z.string(), StoredRequestSchema) });
type Requests = z.infer<typeof RequestsSchema>;

export const hookRequestsDocument = defineDocument({
    root: "history",
    path: "hook-requests.json",
    // The hook sets waiting for the owner's yes; the next turn that finds them lists them again.
    portability: "derived",
    schema: RequestsSchema,
    // 2026-11-18: personas were renamed roles; a plugin a role's kit brought was `from: "persona"`.
    history: [at("requests.*.plugins.*", mapValue("from", { persona: "role" }))],
});

// Newest kept: an older set nobody answered is one the workspace has since moved past.
const REQUESTS_KEPT = 20;

// Keyed by the set's digest, which is the whole pin: a set changed in any way is a new key, unapproved.
const ledgerOf = (historyRoot: string) => openApprovalLedger(hookApprovalsDocument, join(historyRoot, hookApprovalsDocument.path));

// Every handle on one path shares its write queue (queueOnFile), so a handle per call is enough.
const requestsOf = (historyRoot: string) =>
    openDocument(hookRequestsDocument, join(historyRoot, hookRequestsDocument.path), { fallback: (): Requests => ({ requests: {} }) });

const approved = async (historyRoot: string, digest: string): Promise<boolean> => (await ledgerOf(historyRoot).read()).approved[digest] !== undefined;

// The set's plugins as the card lists them, each module with what Claude Code reads it to do. A reader that fails says
// so on the card and holds nothing up.
const describePlugins = (set: HookSet, readModule: ModuleReader): Promise<HookPlugin[]> =>
    Promise.all(
        set.plugins.map(async ({ plugin, module, readDir }): Promise<HookPlugin> => {
            if (module === undefined || readDir === undefined) {
                return plugin;
            }
            const summary = await readModule(readDir, module).catch((error: unknown) => ({
                hooks: [],
                calls: [],
                unreadable: `it could not be read (${errorMessage(error)})`,
            }));
            return { ...plugin, module: { path: module, ...summary } };
        }),
    );

// Files the set once, so a set found by every turn raises one request; a dismissed one stays dismissed. What its
// modules do is read only then: the request, keyed by the digest, is that reading's cache.
const requestApproval = async (historyRoot: string, set: HookSet, conversationId: string | undefined, readModule: ModuleReader, now: number): Promise<void> => {
    if ((await requestsOf(historyRoot).read()).requests[set.digest] !== undefined) {
        return;
    }
    const plugins = await describePlugins(set, readModule);
    let raised = false;
    await requestsOf(historyRoot).update((current) => {
        if (current.requests[set.digest] !== undefined) {
            return current;
        }
        raised = true;
        const request = {
            seenAt: now,
            ...(conversationId === undefined ? {} : { conversationId }),
            hooks: [...set.hooks],
            scripts: [...set.scripts],
            ...(plugins.length === 0 ? {} : { plugins }),
            ...(set.marketplaces.length === 0 ? {} : { marketplaces: [...set.marketplaces] }),
        };
        const newest = Object.entries({ ...current.requests, [set.digest]: request })
            .toSorted(([, left], [, right]) => right.seenAt - left.seenAt)
            .slice(0, REQUESTS_KEPT);
        return { requests: Object.fromEntries(newest) };
    });
    if (raised) {
        publishRuntimeChange("approvals");
    }
};

export interface HookGate {
    // Hooks exist and this exact set is not approved: the turn runs with every hook off.
    readonly held: boolean;
    readonly set: HookSet | undefined;
}

// The owner's guardrails approving a set a turn found (`capabilities.extensions` allowed; docs/architecture/guardrails.md):
// pinned at once in the same ledger, recorded as theirs, so it stands among the yeses the owner can take back. Never a set
// the owner dismissed, which stays off as they left it. Whether it was approved.
const approveUnasked = async (historyRoot: string, digest: string, now: number): Promise<boolean> =>
    (await requestsOf(historyRoot).read()).requests[digest]?.dismissed !== true && approveHookSet(historyRoot, digest, now, GUARDRAILS_APPROVER);

// `unasked`: the owner's guardrails answer for the set in place of the owner's press (capabilities.extensions allowed).
export const gateSettingsHooks = async (
    historyRoot: string,
    place: HookPlace,
    conversationId: string | undefined,
    readModule: ModuleReader,
    now = Date.now(),
    unasked = false,
): Promise<HookGate> => {
    const set = await settingsHookSet(place);
    if (set === undefined || (await approved(historyRoot, set.digest))) {
        return { held: false, set };
    }
    await requestApproval(historyRoot, set, conversationId, readModule, now);
    return { held: !(unasked && (await approveUnasked(historyRoot, set.digest, now))), set };
};

// A set read by something other than Claude Code's own gate (a repository's checkout hooks, conversations/worktrees/
// checkout-hooks.ts, which the daemon runs itself; the project hooks Cursor loads, cursor-project-hooks.ts): whether the
// owner approved it in this exact form, filing it under Approvals beside the settings hook sets when not, so it is
// approved, dismissed and revoked through the same cards and the same ledger. `unasked`: the owner's guardrails answer
// for it as they do for a Claude Code set (capabilities.extensions allowed).
export const hookSetApproved = async (historyRoot: string, set: HookSet, conversationId: string | undefined, now = Date.now(), unasked = false): Promise<boolean> => {
    if (await approved(historyRoot, set.digest)) {
        return true;
    }
    // No plugins in such a set, so no module is ever read.
    await requestApproval(historyRoot, set, conversationId, () => Promise.reject(new Error("no module to read")), now);
    return unasked && (await approveUnasked(historyRoot, set.digest, now));
};

// Said to the model and shown on the message, so neither reads a hook that did not fire as a broken one.
export const HOOKS_HELD_NOTE: TurnNote = {
    title: "Workspace hooks are off this turn",
    text: "Claude Code's settings or skills here (.claude/ or ~/.claude/), or a plugin this turn loads, declare hooks or a hooks module the owner has not approved in their current form, so this turn runs with every hook switched off. The owner approves them under Approvals, and they run from the turn after that.",
};

// The owner's list: unanswered sets newest first, dismissed ones after them, none the ledger already approves.
export const hookRequests = async (historyRoot: string): Promise<HookRequests> => {
    const [stored, ledger] = await Promise.all([requestsOf(historyRoot).read(), ledgerOf(historyRoot).read()]);
    const requests = Object.entries(stored.requests)
        .filter(([digest]) => ledger.approved[digest] === undefined)
        .map(([digest, request]) => ({ digest, ...request }))
        .toSorted((left, right) => Number(left.dismissed ?? false) - Number(right.dismissed ?? false) || right.seenAt - left.seenAt);
    return { requests, ...(ledger.unreadable ? { ledgerUnreadable: true } : {}) };
};

// The sets the owner approved and that still stand, newest first, for the list where a yes is taken back (the Access tab's
// Sandbox-wide permissions). An unreadable ledger approves nothing, so it reads as no sets, and `unreadable` says why.
export const approvedHookSets = async (
    historyRoot: string,
): Promise<{
    readonly sets: readonly { readonly digest: string; readonly approvedAt: number; readonly hooks: readonly SettingsHook[]; readonly by?: string }[];
    readonly unreadable: boolean;
}> => {
    const { approved: pins, unreadable } = await ledgerOf(historyRoot).read();
    const sets = Object.entries(pins)
        .map(([digest, pin]) => ({ digest, approvedAt: pin.approvedAt, hooks: pin.hooks, ...opt("by", pin.by) }))
        .toSorted((left, right) => right.approvedAt - left.approvedAt);
    return { sets, unreadable };
};

// Takes the approval back: from the next turn this exact set is held off again, filed dismissed, so neither a card nor
// the owner's guardrails bring it back; it waits under Approvals, after the unanswered sets, for the owner's own press.
// (2026-12-02, the guardrails audit) Filed as waiting instead, Comfort approved it again at the next turn that found it.
// Whether there was a set approved by that digest to take back.
export const revokeHookSet = async (historyRoot: string, digest: string, now = Date.now()): Promise<boolean> => {
    const { approved: pins } = await ledgerOf(historyRoot).read();
    const pin = Object.hasOwn(pins, digest) ? pins[digest] : undefined;
    if (pin === undefined) {
        return false;
    }
    await ledgerOf(historyRoot).update((current) => Object.fromEntries(Object.entries(current).filter(([pinned]) => pinned !== digest)));
    // Approving it took its request away, so the pin's commands stand in for one; the card lists those alone.
    await requestsOf(historyRoot).update((current) => {
        const request = (Object.hasOwn(current.requests, digest) ? current.requests[digest] : undefined) ?? {
            seenAt: now,
            hooks: [...pin.hooks],
            scripts: [],
        };
        return { requests: { ...current.requests, [digest]: { ...request, dismissed: true } } };
    });
    publishRuntimeChange("approvals", "grants");
    return true;
};

// Pins a set a turn found; false when no turn found one by that digest, so a digest is never approved unseen. `by`: who
// approved it, when not the owner's own press.
export const approveHookSet = async (historyRoot: string, digest: string, now = Date.now(), by?: string): Promise<boolean> => {
    const request = (await requestsOf(historyRoot).read()).requests[digest];
    if (request === undefined) {
        return false;
    }
    await ledgerOf(historyRoot).update((pins) => ({ ...pins, [digest]: { approvedAt: now, hooks: request.hooks, ...opt("by", by) } }));
    await requestsOf(historyRoot).update(({ requests: { [digest]: _approved, ...rest } }) => ({ requests: rest }));
    // The set now stands among the yeses the owner can take back as well.
    publishRuntimeChange("approvals", "grants");
    return true;
};

// Keeps a set off without asking again; false when no turn found one by that digest.
export const dismissHookSet = async (historyRoot: string, digest: string): Promise<boolean> => {
    let found = false;
    await requestsOf(historyRoot).update((current) => {
        const request = current.requests[digest];
        if (request === undefined || request.dismissed === true) {
            found = request !== undefined;
            return current;
        }
        found = true;
        return { requests: { ...current.requests, [digest]: { ...request, dismissed: true } } };
    });
    if (found) {
        publishRuntimeChange("approvals");
    }
    return found;
};
