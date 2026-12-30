import { parseJsonWith } from "@intentic/base/json";
import { type AgentHarness, AgentHarnessSchema, type AgentProvider, AgentProviderSchema,FRESH_KINDS } from "@intentic/sandbox-contract/schemas/agent";
import { z } from "zod";
import type { AgentStanding } from "../../agent-status/agentStatus-standing";
import type { Conversation } from "../session/conversation";
import type { TurnPick } from "../run/turnDefaults";
import type { BranchLink, ForkLink, FreshLink, SessionRef } from "../run/turnRequest";
import { RepoBranchSchema } from "@intentic/sandbox-contract/schemas/shared";
import type { ChatRunView } from "../run/chatRun";
import { forgetWindowState, readWindowState, writeWindowState } from "../../../workbench/window/windowStore";
import { chatTabsKey } from "../../../app/storage/browserStorage";

// Where a sandbox's open chat tabs persist between page loads: identity, title and picks (never the words, which are the
// conversation's draft, drafts/composerDrafts.ts), one JSON
// blob per sandbox, seeded from the last window's (windowStore has the store mechanics). Transcript content
// lives in IndexedDB instead (transcriptCache), so a restored tab paints from disk and useChat's rehydration
// then reconciles it with the daemon.

// One tab, as persisted; optional fields are values a tab can genuinely lack. A blob that doesn't fit is dropped, not migrated.
export interface StoredTab {
    // The daemon-side conversation identity and the tab's identity in the strip; an entry without one is dropped.
    readonly conversationId: string;
    // Whether the conversation runs in its own isolated worktree rather than on the shared /work tree.
    readonly isolated: boolean;
    // Which sandbox this runs in; it's the tab's address, so losing it misreads a live agent as stopped.
    readonly box?: string;
    // The runner it was placed on, client-only until its first message goes: lost, that message quietly runs here instead.
    readonly runner?: string;
    // Whether the fleet has registered this; avoids reload flashing tabs as drafts before the roster arrives.
    readonly registered: boolean;
    // The tab's turn selection; may differ from the session's provider while a switch is picked but not sent.
    readonly provider?: AgentProvider;
    // Pick the app moved this tab to because it couldn't send; outlives the window that made it.
    readonly movedFrom?: TurnPick;
    // The tab's loop selection (`native` for the provider's default); absent means the current default on restore.
    readonly harness?: AgentHarness;
    // Per-tab account pick; applying the remembered default to open tabs would silently move them.
    readonly account?: string;
    // Persisted per tab like `account`, so reload can't reseed an open tab's model from another tab's pick.
    readonly model?: string;
    // `model` was this tab's seed, not a pick (Selection.modelSeeded): a reload re-resolves it once a catalog answers,
    // rather than settling a model read off the pre-load floor as the tab's own.
    readonly modelSeeded?: boolean;
    // The pick a thin catalog moved this tab off, owed back when the model is offered again; without it a reload
    // settles the app's substitution as if the user had made it.
    readonly displacedModel?: string;
    readonly effort?: string;
    readonly thinking?: boolean;
    // Persisted per tab, not remembered globally: a reload keeps this chat's setting, but a new chat starts off.
    readonly fast?: boolean;
    // The stopped-turn offer itself isn't persisted: a cached copy can't know if the daemon still holds the turn,
    // and the daemon already answers that on every hydrate (AgentTranscriptSchema.ending).
    // Chat is on Auto with its model still unchosen. Per tab, since it describes this chat's unanswered question, and
    // a reload without it would show a model the owner never picked as though they had.
    readonly auto?: boolean;
    // Role this tab acts as, per tab only: a narrowing must never follow the user into their next chat.
    readonly actsAs?: string;
    // Session's full binding; may lag the tab's pick until the next send, so a reload can't fake the gap.
    readonly session?: SessionRef;
    // Fork source, client-only until acked; losing it before then rebuilds as an unrelated, unseeded turn.
    readonly forkOf?: ForkLink;
    // A fresh session's origin, client-only until acked, like a fork's source: lost, the turn opens on nobody's work.
    readonly freshOf?: FreshLink;
    // The branch a new conversation starts from, client-only until acked like the two above: lost, it opens on the main line.
    readonly fromBranch?: BranchLink;
    // What the reader answered for the message that opens it (Conversation.autoLandDraft, privateDraft), client-only until
    // that message goes: lost on a reload, a chat kept separate landed by itself, and one started private opened shared.
    readonly autoLand?: boolean;
    readonly private?: boolean;
    // Only being looked at (Conversation.peek); also read by the docked/popped-window handoff, not just reload.
    readonly peek?: boolean;
    // When focus last left the chat, so the tidy clock survives a reload (Conversation.leftAt).
    readonly leftAt?: number;
    // The panel's fallback blank; losing it on handoff boards a fresh, selected "New agent" card.
    readonly standIn?: boolean;
    // The daemon's account of the agent when its card opened this chat, so a window whose roster hasn't answered
    // still lanes it the way the board does (Conversation.standing).
    readonly standing?: AgentStanding;
    readonly title?: string;
    // A composer's words, as tabs stored them before the sandbox held drafts (drafts/composerDrafts.ts): read once into
    // the conversation's draft when such a tab is restored, and never written again.
    readonly draft?: string;
    readonly draftAt?: number;
    readonly attachments?: { name: string; path: string }[];
}

// The one place a Conversation folds into its portable shape (StoredTab), read by both the tab-snapshot watch
// and the summons channel. JSON.stringify drops undefined keys, matching StoredTab's optional fields.
export const snapshotTab = (conversation: Conversation): StoredTab => ({
    conversationId: conversation.conversationId,
    isolated: conversation.isolated.value,
    // Where it was placed, not where its calls go: in the instant a switch takes, a tab's own sandbox already reads as
    // another box (Conversation.box), and a snapshot written then would bring the tab back as a stranger in its own home.
    box: conversation.placement.value,
    runner: conversation.runner.value,
    registered: conversation.registered.value,
    provider: conversation.selection.provider.value,
    movedFrom: conversation.selection.movedFrom.value,
    account: conversation.selection.account.value,
    model: conversation.selection.model.value,
    modelSeeded: conversation.selection.modelSeeded.value ? true : undefined,
    displacedModel: conversation.selection.displacedModel.value,
    effort: conversation.selection.effortPick.value,
    actsAs: conversation.selection.actsAs.value,
    thinking: conversation.selection.thinkingPick.value,
    fast: conversation.selection.fast.value,
    auto: conversation.selection.auto.value,
    harness: conversation.selection.harness.value,
    // Session ref verbatim, never rebuilt field by field: the two must match exactly until something is switched.
    session: conversation.session.value,
    forkOf: conversation.pendingForkOf.value,
    freshOf: conversation.pendingFreshOf.value,
    fromBranch: conversation.pendingFromBranch.value,
    autoLand: conversation.autoLandDraft.value,
    private: conversation.privateDraft.value,
    peek: conversation.peek.value,
    leftAt: conversation.leftAt.value,
    standIn: conversation.standIn.value,
    standing: conversation.standing.value,
    title: conversation.title.value ?? undefined,
});

// A sandbox's whole strip: open tabs, the focused one, and which are on screen (panes, column order). Coherent
// by construction: `active` and every pane name a tab in `tabs`, and `active` is always among the panes.
export interface TabSnapshot {
    readonly run?: ChatRunView;
    readonly active: string;
    readonly panes: readonly string[];
    readonly tabs: readonly StoredTab[];
}

// The account's, so sign-out takes every sandbox's strip with it (lib/browserStorage.ts).
const snapshotKey = chatTabsKey;

// A field that reads back unusable is absent, so the restore falls to that field's own default rather than failing the tab.
const maybe = <T extends z.ZodType>(schema: T) => schema.optional().catch(undefined);
const text = maybe(z.string().min(1));
const flag = maybe(z.boolean());

const AttachmentSchema = z.object({ name: z.string(), path: z.string() });
const SessionSchema = z
    .object({ id: z.string(), provider: AgentProviderSchema, harness: AgentHarnessSchema, account: text })
    .transform(({ id, provider, harness, account }): SessionRef => ({ id, provider, harness, account }));

// Composite fields read back whole or not at all: a partial session, fork or displaced pick names nothing usable.
const StoredTabSchema: z.ZodType<StoredTab> = z.object({
    conversationId: z.string().min(1),
    draft: maybe(z.string()),
    // No worktree named means isolated, the default a fresh tab gets; registered waits for a roster frame.
    isolated: z
        .unknown()
        .optional()
        .transform((raw) => raw !== false),
    registered: z
        .unknown()
        .optional()
        .transform((raw) => raw === true),
    attachments: z
        .array(z.unknown())
        .optional()
        .catch(undefined)
        .transform((entries) => entries?.flatMap((entry) => AttachmentSchema.safeParse(entry).data ?? [])),
    box: text,
    runner: text,
    provider: maybe(AgentProviderSchema),
    movedFrom: maybe(z.object({ provider: AgentProviderSchema, value: z.string() })),
    // A loop a newer build stored, one this build has no name for, reads as the provider's own rather than costing the
    // tab its other fields or taking the remembered pick, which was made for another chat.
    harness: AgentHarnessSchema.optional().catch(`native`),
    account: text,
    model: text,
    modelSeeded: flag,
    displacedModel: text,
    effort: text,
    thinking: flag,
    fast: flag,
    auto: flag,
    actsAs: text,
    session: maybe(SessionSchema),
    forkOf: maybe(z.object({ conversationId: z.string().min(1), keep: z.number().int().nonnegative(), files: z.enum([`then`, `now`]) })),
    freshOf: maybe(z.object({ conversationId: z.string().min(1), kind: z.enum(FRESH_KINDS) })),
    fromBranch: maybe(RepoBranchSchema),
    autoLand: flag,
    private: flag,
    peek: flag,
    leftAt: maybe(z.number()),
    standIn: flag,
    // A status and the whole attention block, since `laneOf` reads every flag; the rest rides along as stored.
    standing: maybe(z.looseObject({ status: z.string().min(1), attention: z.looseObject({}) }).transform((raw) => raw as unknown as AgentStanding)),
    title: text,
    draftAt: maybe(z.number()),
});
const StoredStripSchema = z.object({
    tabs: z.array(z.unknown()),
    active: z.unknown().optional(),
    panes: z.array(z.unknown()).catch([]),
    run: maybe(z.object({ runId: z.string(), mode: z.enum([`graph`, `live`, `pinned`]) })),
});

// Readable tabs only, each conversation once: a duplicate id renders as two tabs sharing one key, mixing up
// names and closes. Also how composerDrafts.ts reads, once, the set of closed chats drafts used to be kept in.
export const readStoredTabs = (raw: string): StoredTab[] => readableTabs(parseJsonWith(raw, StoredStripSchema)?.tabs ?? []);
const readableTabs = (entries: readonly unknown[]): StoredTab[] => {
    const seen = new Set<string>();
    return entries.flatMap((entry) => {
        // An entry with no usable identity is skipped: one bad tab must not cost every other open chat.
        const tab = StoredTabSchema.safeParse(entry).data;
        if (tab === undefined || seen.has(tab.conversationId)) {
            return [];
        }
        seen.add(tab.conversationId);
        return [tab];
    });
};

// Parses a stored blob into a coherent snapshot: readable tabs, plus a focus and panes that name them.
const parse = (raw: string): TabSnapshot | undefined => {
    // An unparseable stored strip reads as none, and the window opens on a fresh tab.
    const stored = parseJsonWith(raw, StoredStripSchema);
    const tabs = readableTabs(stored?.tabs ?? []);
    const first = tabs[0];
    if (stored === undefined || first === undefined) {
        return undefined;
    }
    const seen = new Set(tabs.map((tab) => tab.conversationId));
    const active = typeof stored.active === `string` && seen.has(stored.active) ? stored.active : first.conversationId;
    // Keeps only panes naming a readable tab; none stored means the single-pane panel, focus shown alone.
    const panes = stored.panes.filter((id): id is string => typeof id === `string` && seen.has(id));
    return { active, panes: panes.includes(active) ? panes : [...panes, active], tabs, run: stored.run };
};

// This window's tabs for a sandbox, else the last window's (the seed) if this one never opened it.
export const readTabSnapshot = (sandboxId: string | undefined): TabSnapshot | undefined =>
    sandboxId === undefined ? undefined : readWindowState(snapshotKey(sandboxId), parse);

// Persists this window's strip. Takes the serialized string because the store watches it, making "did any
// field change" one cheap comparison; re-serializing here would repeat that.
export const writeTabSnapshot = (sandboxId: string, json: string): void => {
    writeWindowState(snapshotKey(sandboxId), json);
};

// Stops claiming this sandbox's strip while another window draws the chat. The next read falls to the seed,
// so taking the panel back resumes where that window left it.
export const forgetTabSnapshot = (sandboxId: string | undefined): void => {
    if (sandboxId !== undefined) {
        forgetWindowState(snapshotKey(sandboxId));
    }
};
