import { COLD_GRACE_MS, HANDOFF_MODES, type HandoffMode, type HandoffOffer } from "@intentic/sandbox-contract/schemas/providers/handoff";
import type { IconName, Tip } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { formatTokens } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import { computed, type Ref } from "vue";
import { rpcKey } from "../../../../lib/queryKeys";
import { sandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../../../client/sandbox/useSandboxQuery";
import { type ChatCard, chatOf } from "../../../../models/agent-status/chatOf";
import { handoffIcon, handoffLabel } from "../../../../models/conversations/endings/handoffChoice";
import type { ConversationView } from "../../../../models/conversations/panel/useChat-view";
import { readsAsContinuing } from "../../../../models/conversations/run/turnRequest";
import { cacheGone, freshPaysNow } from "../../../../models/fleet/promptCache";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";

// WHAT THE NEXT MESSAGE STARTS FROM (agent.nextMessage), said on the composer before it is sent: a large chat gone cold
// reads its whole context again, so the sandbox clears old tool output from it by itself, and the pill says so and at what
// size. Its press opens the other ways: everything as it is, or a fresh session. It took the place of a Start fresh switch
// that showed only over words already typed (until 2026-12-29), which 216 cold messages in 60 days never pressed.
//
// A fresh session is the reader's to ask for, or Carry on's (leftOpen/ChatLeftOpen.vue): what it forgets is never given up
// for them.

/**
 * Whether a message to this conversation may be offered a fresh session: one that pays now, and no held turn asking
 * already how the conversation goes on (carry, trim or summary), which is the same question.
 */
export const freshOffered = (card: (Pick<FleetAgent, "freshPays" | "promptCache" | "updatedAt"> & ChatCard) | undefined, now: number): boolean =>
    card !== undefined && chatOf(card).ending?.held?.handoff === undefined && freshPaysNow(card, now);

export interface NextRow {
    readonly value: HandoffMode;
    readonly title: string;
    readonly note: string;
    readonly tag?: string | undefined;
    // Absent until the sandbox has measured it.
    readonly tokens: number | undefined;
    // Of the largest of them, 0 to 1.
    readonly share: number;
}

// The ways as the sandbox measured them; what the card alone says while it has not.
type Size = { readonly tokens?: number | undefined; readonly reads?: number | undefined };
type Ways = Pick<HandoffOffer, "suggested" | "trim"> & { readonly carry?: Size | undefined; readonly summary?: Size | undefined };

const NOTES: Readonly<Record<HandoffMode, (ways: Ways) => string>> = {
    carry: () => t(`chat.nextMessage.carryNote`),
    trim: ({ trim }) => t(`chat.nextMessage.trimNote`, { cleared: trim?.cleared ?? 0 }),
    summary: ({ summary }) => t(summary?.reads === undefined ? `chat.nextMessage.recentNote` : `chat.nextMessage.summaryNote`),
};

/** The ways as rows, in one order whatever is suggested, each with its size beside the largest. */
export const nextRows = (ways: Ways): readonly NextRow[] => {
    const most = Math.max(1, ...HANDOFF_MODES.map((mode) => ways[mode]?.tokens ?? 0));
    return HANDOFF_MODES.filter((mode) => ways[mode] !== undefined).map((mode) => ({
        value: mode,
        title: handoffLabel(mode),
        note: NOTES[mode](ways),
        tag: mode === ways.suggested ? t(`chat.handoffChoice.suggested`) : undefined,
        tokens: ways[mode]?.tokens,
        share: (ways[mode]?.tokens ?? 0) / most,
    }));
};

// What the pane's own view says of its composer (useChat-view.ts).
type ComposerView = Pick<ConversationView, "conversation" | "draft" | "staged" | "streaming" | "editing" | "provider" | "account">;

/**
 * One pane's pill. `claimed` is whether something else already settles what Send does, beside the turn running and the
 * armed edit the view tells of: a workflow or a loop, a composer with no such choices.
 */
export const useComposerNext = (view: ComposerView, card: Readonly<Ref<FleetAgent | undefined>>, claimed: () => boolean) => {
    const { conversation, draft, staged, streaming, editing, provider, account } = view;
    // Only a cache still warm is waited on, and it goes cold on the clock alone.
    const now = useNow(() => card.value?.freshPays !== undefined && !cacheGone(card.value, Date.now() - COLD_GRACE_MS), 30_000);
    const cold = computed(() => card.value !== undefined && cacheGone(card.value, now.value - COLD_GRACE_MS));
    // Another provider, account or loop picked opens a session of its own, whatever this one holds.
    const continuing = computed(() => {
        const session = conversation.value.session.value;
        return (
            session === undefined ||
            readsAsContinuing(session, { agent: provider.value, account: account.value, harness: conversation.value.selection.harness.value })
        );
    });
    const asked = computed(() => conversation.value.nextWay.value);
    // A command is the harness's, and says nothing about where the conversation goes on from.
    const command = computed(() => draft.value.trimStart().startsWith(`/`));
    const settled = computed(() => streaming.value || editing.value !== undefined || claimed() || !continuing.value || command.value);
    const offered = computed(() => !settled.value && freshOffered(card.value, now.value));

    const { query } = useSandboxQuery({
        // Asked again once a turn has moved the chat on, or its cache has gone cold.
        queryKey: computed(() => rpcKey(`agent.nextMessage`, { conversationId: conversation.value.conversationId }, card.value?.updatedAt, cold.value)),
        queryFn: () => sandboxRpc.agent.nextMessage({ conversationId: conversation.value.conversationId }),
        enabled: computed(() => offered.value && supportsRoute(`agent.nextMessage`)),
        staleTime: Infinity,
    });
    const measured = computed(() => query.data.value?.offer);
    const ways = computed(
        (): Ways => measured.value ?? { suggested: `carry`, carry: { tokens: card.value?.contextTokens }, summary: {} },
    );
    const way = computed((): HandoffMode => asked.value ?? ways.value.suggested);
    const tokens = computed(() => ways.value[way.value]?.tokens);

    return {
        way,
        tokens,
        /** Whether it differs from what the sandbox would do by itself. */
        on: computed(() => asked.value !== undefined),
        rows: computed(() => nextRows(ways.value)),
        // A cold chat says it before a word is typed, so the reader knows what coming back takes; a warm one, where reading it
        // again is cheap, only over words. A way asked for stays whatever changes around it: it is what the next Send does.
        shown: computed(() => asked.value !== undefined || (offered.value && (staged.value || (cold.value && measured.value !== undefined)))),
        icon: computed((): IconName => handoffIcon(way.value)),
        label: computed(() => handoffLabel(way.value)),
        size: computed(() => (tokens.value === undefined ? undefined : formatTokens(tokens.value))),
        // Every way's size, so the hover answers what the press would.
        hint: (plain: boolean): Tip => ({
            title: t(`chat.nextMessage.title`),
            rows: plain
                ? undefined
                : nextRows(ways.value).flatMap((row) => (row.tokens === undefined ? [] : [{ label: row.title, value: t(`agents.promptCache.tokens`, { tokens: formatTokens(row.tokens) }) }])),
        }),
        pick: (next: HandoffMode): void => {
            // The sandbox's own way asks for nothing, and only that one can be the trimmed copy.
            conversation.value.nextWay.value = next === ways.value.suggested || next === `trim` ? undefined : next;
        },
    };
};

export type ComposerNext = ReturnType<typeof useComposerNext>;
