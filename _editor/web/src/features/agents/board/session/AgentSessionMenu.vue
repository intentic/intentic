<script setup lang="ts">
import type { TurnBreakPolicy } from "@intentic/sandbox-contract/schemas/turn-break";
import type { FreshKind } from "@intentic/sandbox-contract/schemas/agent";
import { FRESH_ICONS } from "../../../../models/fleet/freshKinds";
import { computed } from "vue";
import { effectiveAutoLand, endingByHand, limited, memoryHeld, unregistered, writingNow } from "../../../../models/agent-status/agentStatus-standing";
import { landedAway } from "../../fleet/agentStatus-land";
import AgentReactions from "../cards/AgentReactions.vue";
import { breakAnswers, breakLabel, effectivePolicy, sandboxPolicy } from "../../../../models/conversations/endings/turnBreak";
import type { useAgentChanges } from "../../review/useAgentChanges";
import { useAgents } from "../../../../models/fleet/useAgents";
import { useTier } from "../../../../client/sandbox/useTier";
import { useAccess } from "../../../../client/sandbox/access/useAccess";
import { useAuth } from "../../../../client/auth/useAuth";
import { agentWork, assignAgent, notifyFromAgent } from "../../../../models/fleet/agentActions";
import { notifyLevelOf, tookPart } from "@intentic/sandbox-contract/schemas/agent-people";
import type { NotifyLevel } from "@intentic/sandbox-contract/schemas/agents";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import { startOperation } from "../../../../workbench/operations/operations";
import { canScheduleFresh, canStartFresh, draftFreshSession, freshKindLabel, freshKindsOf } from "../../../../models/fleet/freshSession";
import { mayAssign, ownedBy } from "../../../../models/agent-status/ownership";
import { landsByDefault } from "../../../../models/sandbox/environment/rules";
import { useGuardrails } from "../../../../models/sandbox/guardrails/useGuardrails";
import { useSandboxSettings } from "../../../../models/sandbox/useSandboxSettings";
import { useT } from "@intentic/ui/i18n";
import { formatClock } from "@intentic/ui/format";
import { useVocabulary } from "../../../../workbench/views/vocabulary";
import { keptWarm, warmOffer } from "../../../../models/fleet/promptCache";
import { isRemote } from "../../../../models/fleet/fleetScope";
import { asksFirst, cleared } from "../../../../models/fleet/presses/foreignPress";
import { downloadBundle } from "./agentBundle";
import { askConversationShare } from "../../../../models/share-links/shareLinkAsk";
import { AUTO_APPROVE_ROUTE, pressAutoApprove } from "../../../../models/fleet/presses/agentMenu";

// Session-level actions (refresh, rename, land, hold, archive, discard), as opposed to diff actions; once-per-session
// decisions live behind one glyph rather than permanently cluttering the toolbar.
// Land stays in the header, on desktop, as the page's one primary press. Rename is here on both form factors: it is
// named once and never again, so it was buying a permanent glyph beside the title with a press nobody makes twice.
// The session name is the header's chip on desktop and this menu's row on a phone, where the row holds little else.

const t = useT();
// The land press in the audience's own word, as the card beside this menu says it.
const words = useVocabulary();

const { changes, agentId, phone, retryLand = false, renameable, sessionName, streaming } = defineProps<{
    agentId: string;
    // AgentDetail's one useAgentChanges instance; a second one here would desync the panel's busy/error state.
    changes: ReturnType<typeof useAgentChanges>;
    // The phone, whose header row dropped Land and the session chip: they lead this menu.
    phone: boolean;
    // A refused land turned the header's press into the fix, so landing again is offered here instead.
    retryLand?: boolean;
    // Whether this agent can be renamed at all (a local, named one).
    renameable: boolean;
    // The agent's branch, the session's pasteable name; absent for a draft.
    sessionName?: string | undefined;
    streaming: boolean;
}>();
// Goes up like `discard`: the warning is a modal, and modals live on the page, not inside a closing menu. `rename`
// and `identity` are the header's own presses, handed back to it.
const emit = defineEmits<{ selected: []; discard: []; forceLand: []; rename: []; identity: []; handOver: [] }>();

const { agentById, restore, busyIds, setBreakPolicy, setKeepWarm, setProceed, setAutoApprove } = useAgents();
const archived = computed(() => agentById(agentId)?.archivedAt !== undefined);
// The card, when a fresh session can be cut from its work (freshSession.canStartFresh), or a check booked for the end of
// its turn still at work (canScheduleFresh); with the kinds it takes, each said as it goes.
const freshable = computed(() => {
    const agent = agentById(agentId);
    return agent !== undefined && (canStartFresh(agent) || canScheduleFresh(agent)) ? agent : undefined;
});
const freshKinds = computed(() => (freshable.value === undefined ? [] : freshKindsOf(freshable.value)));
const startFresh = (kind: FreshKind): void => {
    if (freshable.value !== undefined) {
        void draftFreshSession(freshable.value, kind);
    }
};
// The session as its marks see it, or nothing for one the daemon has no entry for (a mark would answer 404).
const marked = computed(() => {
    const agent = agentById(agentId);
    return agent === undefined || unregistered(agent.status) ? undefined : agent;
});
// Whose the session is, and what that lets this reader do about it. Claim and take over both make it the reader's
// own; hand over goes up as a dialog, since it needs a name.
const { user } = useAuth();
const me = computed(() => user.value?.email);
const owner = computed(() => agentById(agentId)?.owner);
const ownedByMe = computed(() => ownedBy({ owner: owner.value }, me.value));
const assignable = computed(() => me.value !== undefined && mayAssign(owner.value, me.value, canShip.value));
const makeMine = (): void => {
    const to = me.value;
    if (to !== undefined) {
        run(() => assignAgent(agentId, to, agentById(agentId)?.sandboxId));
    }
};
// Work this session landed that the workspace no longer holds; the reason "Land now" stands down for it.
// Read off the roster, not the diff: the diff is the agent's own branch, which is exactly what hasn't changed.
const away = computed(() => {
    const agent = agentById(agentId);
    return agent === undefined || agent.archivedAt !== undefined ? undefined : landedAway(agent);
});
// Archive and restore share the same per-id busy counter, so one flag covers either direction.
const archiveBusy = computed(() => busyIds.value.includes(agentId));

// Reads the effective value (this agent's override, else the sandbox default) and flips it for this agent only.
// Flipping back to the sandbox's own value clears the override to null, rather than leaving a frozen copy of it; legal
// mid-turn, since the daemon reads it only at turn completion.
const { settings: sandboxSettings } = useSandboxSettings();
const sandboxLands = computed(() => landsByDefault(sandboxSettings.value?.rules ?? []));
const autoLandOn = computed(() => effectiveAutoLand(agentById(agentId), sandboxLands.value));
const toggleAutoLand = async (): Promise<void> => {
    const next = !autoLandOn.value;
    emit(`selected`);
    // Turning it on for somebody else's conversation is a land agreed to in advance, and asks like one (foreignPress).
    if (next && asksFirst(agentId, undefined) && !(await cleared(`autoLand`, agentId, undefined))) {
        return;
    }
    await changes.setAutoLand(next === sandboxLands.value ? null : next);
};

// Whether its turns carry on with their own recommendation instead of stopping for a go-ahead (`proceedWithoutAsking`):
// its own answer, else the sandbox's, which is the guardrails' `agents.questions` (allow goes ahead). Same grammar as the
// land toggle: choosing the sandbox's value clears its own, so it follows the conversation that started it, or the
// sandbox, again. Read as each turn is planned, so legal mid-turn.
const guardrails = useGuardrails();
const sandboxProceeds = computed(() => guardrails.decide(`agents.questions`)?.rule === `allow`);
const proceedOn = computed(() => agentById(agentId)?.proceedWithoutAsking ?? sandboxProceeds.value);
const toggleProceed = (): void => {
    const next = !proceedOn.value;
    emit(`selected`);
    void startOperation(`${agentWork(agentId)}/proceed`, {
        what: t(`agents.agentSessionMenu.proceedLabel`),
        // The row's words flipping are the answer; only a refusal says anything.
        quiet: true,
        failed: t(`agents.agentSessionMenu.proceedFailed`),
        task: () => setProceed(agentId, next === sandboxProceeds.value ? null : next),
    });
};

// The auto-approve mark (sandbox-contract schemas/auto-approve.ts) on this one session, as its board card's menu puts it on
// one or several at once: every permission it or its subagents ask for goes without asking, until it is taken off.
const autoApproveOn = computed(() => agentById(agentId)?.autoApprove === `own`);
const autoApproveHint = computed(() => {
    if (autoApproveOn.value) {
        return t(`agents.autoApprove.unmarkHint`);
    }
    return agentById(agentId)?.autoApprove === `inherited` ? t(`agents.autoApprove.inheritedHint`) : t(`agents.autoApprove.markHint`);
});
const toggleAutoApprove = (): void => {
    emit(`selected`);
    pressAutoApprove(setAutoApprove, [agentId], !autoApproveOn.value);
};

// Shown only on a card actually held at a wall that takes a standing answer: a spent allowance, or a message held because
// memory was short. One question with one answer, exactly as the chat asks it (ChatContinueStrip, ChatHeldMessages), so
// a card and an open transcript cannot describe the same conversation differently. Same three-state grammar as the hold
// toggle: choosing the sandbox's own value clears the override rather than freezing a copy of it.
const heldWall = computed((): `limit` | `memory` | undefined => {
    const agent = agentById(agentId);
    if (agent === undefined) {
        return undefined;
    }
    if (limited(agent)) {
        return `limit`;
    }
    return memoryHeld(agent) ? `memory` : undefined;
});
const wallAnswer = computed(() => (heldWall.value === undefined ? undefined : effectivePolicy(heldWall.value, agentById(agentId), sandboxSettings.value)));
// Every row is a press, so the answers are rows: one per option, the current one marked. No `move` row without a named
// account to move to — the card cannot see the sibling with room, so the chat's own control owns that choice.
const wallRows = computed(() => (heldWall.value === undefined ? [] : breakAnswers(heldWall.value).filter((answer) => answer.value !== `move`)));
const chooseWall = async (policy: TurnBreakPolicy): Promise<void> => {
    const wall = heldWall.value;
    if (wall === undefined) {
        return;
    }
    emit(`selected`);
    await setBreakPolicy(agentId, wall, policy === sandboxPolicy(wall, sandboxSettings.value) ? null : policy);
};

// How much of this session reaches the reader (sandbox-contract schemas/agent-people.ts): their own answer, else
// everything for a session they took part in and nothing for one they did not. Three rows, the current one marked, as the
// wall's answers above; choosing the default clears the answer rather than freezing a copy of it. Only for a signed-in
// reader of a session the daemon knows, on a daemon that keeps the answer.
const NOTIFY_ROWS: readonly { readonly level: NotifyLevel; readonly icon: `volume-up` | `question-circle` | `volume-off`; readonly label: string; readonly note: string }[] = [
    { level: `all`, icon: `volume-up`, label: t(`agents.agentSessionMenu.notifyAll`), note: t(`agents.agentSessionMenu.notifyAllHint`) },
    { level: `asks`, icon: `question-circle`, label: t(`agents.agentSessionMenu.notifyAsks`), note: t(`agents.agentSessionMenu.notifyAsksHint`) },
    { level: `none`, icon: `volume-off`, label: t(`agents.agentSessionMenu.notifyNone`), note: t(`agents.agentSessionMenu.notifyNoneHint`) },
];
const notifyLevel = computed(() => (marked.value === undefined || me.value === undefined ? undefined : notifyLevelOf(marked.value, me.value)));
const chooseNotify = (level: NotifyLevel): void => {
    const agent = marked.value;
    const reader = me.value;
    emit(`selected`);
    if (agent === undefined || reader === undefined || level === notifyLevel.value) {
        return;
    }
    const fallback: NotifyLevel = tookPart(agent, reader) ? `all` : `none`;
    void startOperation(`${agentWork(agentId)}/notify`, {
        what: t(`agents.agentSessionMenu.notifyLabel`),
        // The check moving to the row is the answer; only a refusal says anything.
        quiet: true,
        failed: t(`agents.agentSessionMenu.notifyFailed`),
        task: () => notifyFromAgent(agentId, level === fallback ? null : level, agent.sandboxId),
    });
};

// The sandbox's own length, not a choice here: the chat's status bar and the card's corner offer the finer one.
const warmHold = computed(() => {
    const agent = agentById(agentId);
    return agent === undefined ? undefined : keptWarm(agent);
});
const warmable = computed(() => {
    const agent = agentById(agentId);
    return agent !== undefined && warmOffer(agent, Date.now());
});
const warmHours = computed(() => sandboxSettings.value?.keepWarm.hours ?? 4);
// The menu closes on the press, so the hold goes through the ledger under the card (the same press KeepWarmPanel
// makes): a refusal is said as a receipt rather than swallowed, and the panel opened meanwhile shows it held.
const toggleWarm = async (): Promise<void> => {
    emit(`selected`);
    const until = warmHold.value === undefined ? Date.now() + warmHours.value * 3_600_000 : null;
    await startOperation(`${agentWork(agentId)}/keep-warm`, {
        what: until === null ? t(`agents.keepWarm.stopping`) : t(`agents.keepWarm.arming`),
        done: () => (until === null ? t(`agents.keepWarm.stopped`) : undefined),
        failed: until === null ? t(`agents.keepWarm.couldntStop`) : t(`agents.keepWarm.couldntKeep`),
        task: () => setKeepWarm(agentId, until),
    });
};

// Ship-tier items are hidden below maintainer, not shown disabled: a collaborator's request lives on the card instead.
// A menu of grey rows reads as broken, not as tiered.
const { canShip } = useTier();
// Each of the rest is offered only to a reader the daemon would take it from, asked of the same check (useAccess): a
// viewer's menu is the reads and nothing that would only be refused.
const { can } = useAccess();

const run = (action: () => void): void => {
    action();
    emit(`selected`);
};

// The conversation for a person to read, as a link or a page in the chat's own look (the Share panel); this sandbox's own
// conversations, since the panel speaks to it.
const shareOffered = computed(() => marked.value !== undefined && !isRemote(marked.value));
const share = (): void => {
    const title = marked.value?.title;
    run(() => void askConversationShare(agentId, title));
};

// One file holding this conversation's record and the sandbox's log lines about it, to look into it from elsewhere
// (agentBundle.ts). It carries the daemon's log, so it is offered at the floor the logs are read at, asked of the route
// itself (useAccess), and only on a daemon that serves it and a conversation it has an entry for. The menu closes on the
// press, so the read goes through the ledger under the card: the file arriving is the answer, a refusal a receipt.
const bundleOffered = computed(() => marked.value !== undefined && supportsRoute(`GET /fleet/{handle}/bundle`) && can(`GET /fleet/{handle}/bundle`));
const saveBundle = (): void => {
    const agent = marked.value;
    emit(`selected`);
    if (agent === undefined) {
        return;
    }
    const at = isRemote(agent) ? agent.sandboxId : undefined;
    void startOperation(`${agentWork(agentId, at)}/bundle`, {
        what: t(`agents.agentSessionMenu.bundleGathering`),
        done: (name) => t(`agents.agentSessionMenu.bundleSaved`, { name }),
        failed: t(`agents.agentSessionMenu.bundleFailed`),
        task: () => downloadBundle(agentId, at),
    });
};

// Same split as the header button (AgentDetail); made independently here since either one can be the press.
// Discard below still gates on `streaming`, Archive on `archiveWaits`; the land items follow `writing` instead, since a
// turn parked on a question isn't writing.
const writing = computed(() => {
    const agent = agentById(agentId);
    return agent !== undefined && writingNow(agent);
});
// Archive waits for the turn, but not for one a person already stopped: the sandbox files that once the stop has wound
// down (canArchive), where a runtime that ignores the stop would otherwise hold the press greyed out for seconds.
const archiveWaits = computed(() => {
    const agent = agentById(agentId);
    return streaming && !(agent !== undefined && endingByHand(agent));
});
// Every land in this menu goes through here: warns while the agent writes, otherwise lands directly.
const pressLand = (land: () => void): void => {
    if (writing.value) {
        emit(`forceLand`);
        emit(`selected`);
        return;
    }
    run(land);
};
// Land again (see `away`): the span isn't decided here, but read from the same landed-presence reading, so this and the
// header button never disagree.
// Goes through `run`, like every other item, so the menu closes and the panel's own busy/error line owns the round
// trip.
// Puts back what left the workspace, whoever took it out: the whole output, never just the remainder.
const relandNow = (): void => pressLand(() => changes.land(`check`, `cumulative`));

const ITEM = `flex w-full items-start gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-overlay disabled:opacity-40 disabled:hover:bg-transparent max-md:py-3`;
</script>

<template>
    <div class="flex flex-col p-1">
        <!-- What people have made of this session, and the press that adds a mark: on a phone the header gives its width to the title, so the marks lead this menu instead. -->
        <div v-if="phone && marked !== undefined" class="px-2.5 pb-2 pt-1">
            <AgentReactions :agent-id="agentId" :reactions="marked.reactions" :sandbox-id="marked.sandboxId" />
        </div>
        <button
            v-if="(phone || retryLand) && (away === undefined || !away.offerReland) && canShip"
            type="button"
            :class="ITEM"
            :disabled="changes.actionBusy.value || changes.pending.value.length === 0"
            @click="pressLand(() => changes.land())"
        >
            <Icon name="check" class="text-xs text-success" />
            <span class="flex min-w-0 flex-col">
                <span class="text-sm text-content md:text-xs">{{ retryLand ? t(`agents.agentSessionMenu.tryLandAgain`) : words.land }}</span>
                <span class="text-2xs text-subtle">
                    {{
                        writing
                            ? t(`agents.agentSessionMenu.agentStillWritingYoull`)
                            : changes.pending.value.length === 0
                              ? t(`agents.agentSessionMenu.alreadyInWorkspace`)
                              : retryLand
                                ? t(`agents.agentSessionMenu.landsIfConflictsGone`)
                                : streaming
                                  ? t(`agents.agentSessionMenu.appliesWhatAgentWritten`)
                                  : t(`agents.agentSessionMenu.appliesChangeSTo`, { count: changes.pending.value.length })
                    }}
                </span>
            </span>
        </button>
        <!-- Replaces "Land now" rather than joining it: with landed work missing, a plain land would leave that part exactly as missing. -->
        <button v-if="away !== undefined && canShip" type="button" :class="ITEM" :disabled="changes.actionBusy.value" @click="relandNow">
            <Icon name="undo" class="text-xs text-warning" />
            <span class="flex min-w-0 flex-col">
                <span class="text-sm text-content md:text-xs">{{ t(`agents.words.landAgain`) }}</span>
                <span class="text-2xs text-subtle">{{ writing ? t(`agents.agentSessionMenu.agentStillWritingYoull2`) : away.text }}</span>
            </span>
        </button>
        <!-- Ownership: one of claim / take over, then hand over; none for a session that is the reader's own to keep, or that they may not touch. -->
        <button v-if="assignable && owner === undefined" type="button" :class="ITEM" @click="makeMine">
            <Icon name="user" class="shrink-0 text-xs text-muted" />
            <span class="flex min-w-0 flex-col">
                <span class="text-sm text-content md:text-xs">{{ t(`agents.agentSessionMenu.claim`) }}</span>
                <span class="text-2xs text-subtle">{{ t(`agents.agentSessionMenu.claimHint`) }}</span>
            </span>
        </button>
        <button v-else-if="assignable && !ownedByMe && owner !== undefined" type="button" :class="ITEM" @click="makeMine">
            <Icon name="user" class="shrink-0 text-xs text-muted" />
            <span class="flex min-w-0 flex-col">
                <span class="text-sm text-content md:text-xs">{{ t(`agents.agentSessionMenu.takeOver`) }}</span>
                <span class="text-2xs text-subtle">{{ t(`agents.agentSessionMenu.takeOverHint`, { name: owner.name ?? owner.email }) }}</span>
            </span>
        </button>
        <button v-if="assignable" type="button" :class="ITEM" @click="run(() => emit(`handOver`))">
            <Icon name="users" class="shrink-0 text-xs text-muted" />
            <span class="flex min-w-0 flex-col">
                <span class="text-sm text-content md:text-xs">{{ t(`agents.agentSessionMenu.handOver`) }}</span>
                <span class="text-2xs text-subtle">{{ t(`agents.agentSessionMenu.handOverHint`) }}</span>
            </span>
        </button>
        <button v-if="renameable && can(`agents.rename`)" type="button" :class="ITEM" @click="run(() => emit(`rename`))">
            <Icon name="pencil" class="text-xs text-subtle" />
            <span class="text-sm text-content md:text-xs">{{ t(`ui.action.rename`) }}</span>
        </button>
        <button v-if="phone && sessionName !== undefined" type="button" :class="ITEM" @click="run(() => emit(`identity`))">
            <Icon name="code" class="text-xs text-subtle" />
            <span class="flex min-w-0 flex-col">
                <span class="text-sm text-content md:text-xs">{{ t(`agents.words.sessionName`) }}</span>
                <span class="truncate font-mono text-2xs text-subtle">{{ sessionName }}</span>
            </span>
        </button>
        <!-- A second look at this work by a session that never read how it was made (freshSession.ts), one row per kind of
             check and the reader's own ask, none of them first or required. The ask goes into its composer, for a model,
             a level or words first. -->
        <template v-if="freshable && can(`agent.run`)">
            <button v-for="kind in freshKinds" :key="kind" type="button" :class="ITEM" @click="run(() => startFresh(kind))">
                <Icon :name="FRESH_ICONS[kind]" class="text-xs text-subtle" />
                <span class="text-sm text-content md:text-xs">{{ t(`agents.freshSession.menuItem`, { kind: freshKindLabel(freshable, kind) }) }}</span>
            </button>
        </template>
        <button type="button" :class="ITEM" @click="run(() => changes.refresh())">
            <Icon name="refresh" class="text-xs text-subtle" :spin="changes.fetching.value" />
            <span class="text-sm text-content md:text-xs">{{ t(`ui.action.refresh`) }}</span>
        </button>
        <button v-if="shareOffered" type="button" :class="ITEM" @click="share">
            <Icon name="send" class="text-xs text-subtle" />
            <span class="text-sm text-content md:text-xs">{{ t(`chat.chatTabList.share`) }}</span>
        </button>
        <!-- A read, not a change: what the sandbox recorded about this conversation, as one file to hand to whoever looks into it. -->
        <button v-if="bundleOffered" type="button" :class="ITEM" @click="saveBundle">
            <Icon name="download" class="text-xs text-subtle" />
            <span class="flex min-w-0 flex-col">
                <span class="text-sm text-content md:text-xs">{{ t(`agents.agentSessionMenu.bundle`) }}</span>
                <span class="text-2xs text-subtle">{{ t(`agents.agentSessionMenu.bundleHint`) }}</span>
            </span>
        </button>
        <button v-if="canShip" type="button" :class="ITEM" :disabled="changes.actionBusy.value || archived" @click="toggleAutoLand">
            <Icon :name="autoLandOn ? 'lock' : 'unlock'" class="text-xs" :class="autoLandOn ? 'text-subtle' : 'text-link'" />
            <span class="flex min-w-0 flex-col">
                <span class="text-sm text-content md:text-xs">{{
                    autoLandOn ? t(`agents.agentSessionMenu.holdWorkOnBranch`) : t(`agents.agentSessionMenu.landAutomatically`)
                }}</span>
                <span class="text-2xs text-subtle">
                    {{ autoLandOn ? t(`agents.agentSessionMenu.finishedTurnsLandInto`) : t(`agents.agentSessionMenu.holdingFinishedWorkWaits`) }}
                </span>
            </span>
        </button>
        <button v-if="marked && supportsRoute(`agents.proceed`) && can(`agents.proceed`)" type="button" :class="ITEM" :disabled="archived" @click="toggleProceed">
            <Icon :name="proceedOn ? 'pause' : 'play'" class="text-xs" :class="proceedOn ? 'text-subtle' : 'text-link'" />
            <span class="flex min-w-0 flex-col">
                <span class="text-sm text-content md:text-xs">{{
                    proceedOn ? t(`agents.agentSessionMenu.askBeforeGoingAhead`) : t(`agents.agentSessionMenu.proceedWithoutAsking`)
                }}</span>
                <span class="text-2xs text-subtle">{{ proceedOn ? t(`agents.agentSessionMenu.proceedingHint`) : t(`agents.agentSessionMenu.proceedHint`) }}</span>
            </span>
        </button>
        <button
            v-if="marked && supportsRoute(AUTO_APPROVE_ROUTE) && can(AUTO_APPROVE_ROUTE)"
            type="button"
            :class="ITEM"
            :disabled="archived"
            data-auto-approve-row
            @click="toggleAutoApprove"
        >
            <Icon :name="autoApproveOn ? 'shield' : 'bolt'" class="text-xs" :class="autoApproveOn ? 'text-subtle' : 'text-warning'" />
            <span class="flex min-w-0 flex-col">
                <span class="text-sm text-content md:text-xs">{{ autoApproveOn ? t(`agents.autoApprove.unmark`) : t(`agents.autoApprove.mark`) }}</span>
                <span class="text-2xs text-subtle">{{ autoApproveHint }}</span>
            </span>
        </button>
        <!-- Only where a hold can be kept or is running: a cold cache or one this sandbox cannot replay has nothing to offer. -->
        <button v-if="(warmHold !== undefined || warmable) && can(`agents.keepWarm`)" type="button" :class="ITEM" :disabled="archived" @click="toggleWarm">
            <Icon :name="warmHold === undefined ? 'sun' : 'moon'" class="text-xs" :class="warmHold === undefined ? 'text-link' : 'text-subtle'" />
            <span class="flex min-w-0 flex-col">
                <span class="text-sm text-content md:text-xs">{{
                    warmHold === undefined ? t(`agents.agentSessionMenu.keepWarm`) : t(`agents.agentSessionMenu.stopKeepingWarm`)
                }}</span>
                <span class="text-2xs text-subtle">{{
                    warmHold === undefined
                        ? t(`agents.agentSessionMenu.keepWarmHint`, { hours: warmHours })
                        : t(`agents.agentSessionMenu.stopKeepingWarmHint`, { time: formatClock(warmHold.until) })
                }}</span>
            </span>
        </button>
        <!-- What happens next at the wall this card is held at, shown only on a card actually waiting on one: one question,
             one answer, the same words the chat uses. -->
        <template v-if="heldWall !== undefined && can(`agents.breakPolicy`)">
            <span class="px-2.5 pt-2 pb-1 text-2xs text-subtle">{{ breakLabel(heldWall) }}</span>
            <button
                v-for="row in wallRows"
                :key="row.value"
                type="button"
                :class="ITEM"
                :disabled="archived"
                :aria-pressed="wallAnswer === row.value"
                @click="chooseWall(row.value)"
            >
                <Icon
                    :name="wallAnswer === row.value ? 'check' : row.icon"
                    class="text-xs"
                    :class="wallAnswer === row.value ? 'text-link' : 'text-subtle'"
                />
                <span class="flex min-w-0 flex-col">
                    <span class="text-sm md:text-xs" :class="wallAnswer === row.value ? 'text-link' : 'text-content'">{{ row.label }}</span>
                    <span class="text-2xs text-subtle">{{ row.note }}</span>
                </span>
            </button>
        </template>
        <!-- What of this session reaches the reader's devices, tab and sounds: one answer of three, the current one marked. -->
        <template v-if="notifyLevel !== undefined && supportsRoute(`agents.notify`)">
            <span class="px-2.5 pt-2 pb-1 text-2xs text-subtle">{{ t(`agents.agentSessionMenu.notifyLabel`) }}</span>
            <button
                v-for="row in NOTIFY_ROWS"
                :key="row.level"
                type="button"
                :class="ITEM"
                :aria-pressed="notifyLevel === row.level"
                @click="chooseNotify(row.level)"
            >
                <Icon :name="notifyLevel === row.level ? 'check' : row.icon" class="text-xs" :class="notifyLevel === row.level ? 'text-link' : 'text-subtle'" />
                <span class="flex min-w-0 flex-col">
                    <span class="text-sm md:text-xs" :class="notifyLevel === row.level ? 'text-link' : 'text-content'">{{ row.label }}</span>
                    <span class="text-2xs text-subtle">{{ row.note }}</span>
                </span>
            </button>
        </template>
        <!-- Archive keeps everything and only removes the agent from the board; discard actually throws work away. -->
        <button
            v-if="!archived && can(`agents.archive`)"
            type="button"
            :class="ITEM"
            :disabled="changes.actionBusy.value || archiveBusy || archiveWaits"
            @click="run(() => changes.archive())"
        >
            <Icon name="box" class="text-xs text-subtle" />
            <span class="flex min-w-0 flex-col">
                <span class="text-sm text-content md:text-xs">{{ t(`agents.agentSessionMenu.archive`) }}</span>
                <span class="text-2xs text-subtle">
                    {{ archiveWaits ? t(`agents.words.waitAgentTurnTo`) : t(`agents.agentSessionMenu.branchDiffConversationKept`) }}
                </span>
            </span>
        </button>
        <button v-else-if="archived && can(`agents.unarchive`)" type="button" :class="ITEM" :disabled="archiveBusy" @click="run(() => restore([agentId]))">
            <Icon name="history" class="text-xs text-link" />
            <span class="flex min-w-0 flex-col">
                <span class="text-sm text-link md:text-xs">{{ t(`ui.action.restore`) }}</span>
                <span class="text-2xs text-subtle">{{ t(`agents.agentSessionMenu.putsBackOnBoard`) }}</span>
            </span>
        </button>
        <button v-if="canShip" type="button" :class="ITEM" :disabled="changes.actionBusy.value || streaming" @click="run(() => emit(`discard`))">
            <Icon name="trash" class="text-xs text-danger" />
            <span class="flex min-w-0 flex-col">
                <span class="text-sm text-danger md:text-xs">{{ t(`ui.action.discard`) }}</span>
                <span class="text-2xs text-subtle">
                    {{ streaming ? t(`agents.words.waitAgentTurnTo`) : t(`agents.agentSessionMenu.dropsAgentsBranchWorktree`) }}
                </span>
            </span>
        </button>
    </div>
</template>
