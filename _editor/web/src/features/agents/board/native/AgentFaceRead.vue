<!-- One agent's card read for the Android app (agentFace.ts): the readings AgentCard takes, and the presses it makes, with
     nothing drawn. A component of its own as a card is, so each agent's readings live and stop with it. -->
<script setup lang="ts">
import { shortModelLabel } from "@intentic/sandbox-contract/models/model-label";
import { legacyPathOf, page } from "@intentic/sandbox-contract/app-routes";
import type { AgentScriptRun } from "@intentic/sandbox-contract/schemas/agents";
import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import { t } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, watch } from "vue";
import type { LiveFace, LivePress } from "../../../../app/environments/nativeCardPresses";
import { useAuth } from "../../../../client/auth/useAuth";
import { sandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import { useTier } from "../../../../client/sandbox/useTier";
import { AGENT_VIEW, CHANGES_VIEW, WHOLE_VIEW } from "../../../../lib/routes/phoneScreens";
import { retryLand, workspaceOverlap } from "../../../../models/agent-status/agentStatus-attention";
import { promptLine, selfStart, watchLine } from "../../../../models/agent-status/agentStatus-clock";
import { loopMeta, originMeta } from "../../../../models/agent-status/agentStatus-meta";
import { goesBySelf, limited, turnWorking } from "../../../../models/agent-status/agentStatus-standing";
import { useOriginSources } from "../../../../models/agent-status/originSources";
import { sessionMark } from "../../../../models/agent-status/ownership";
import { fullName, isSealed, sealAuthor, sealedTitle } from "../../../../models/agent-status/sealView";
import { sandboxNow } from "../../../../models/agent-status/sandboxClock";
import { blockersOf, userBlockers } from "../../../../models/conversations/review/conflictResolution";
import { ownerHoldLine } from "../../../../models/conversations/review/ownerHold";
import { useCardRequests } from "../../../../models/fleet/presses/cardRequests";
import { boardReader } from "../../../../models/fleet/boardReader";
import { runLook } from "../../../../models/fleet/board/childLook";
import { endingNews } from "../../../../models/fleet/endingNews";
import { asksFirst } from "../../../../models/fleet/presses/foreignPress";
import { useAgents } from "../../../../models/fleet/useAgents";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { accountName } from "../../../../models/providers/accountName";
import { presenceOthers } from "../../../../workbench/presence/usePresence";
import { useVocabulary } from "../../../../workbench/views/vocabulary";
import { landedDelivery } from "../../fleet/agentStatus-land";
import { useStandingWords } from "../batches/standingWords";
import { useCardReading } from "../cards/cardReading";
import { useCloneSettlement } from "../cards/useCloneSettlement";
import { dropActionFor } from "../laneDrop";
import { cardSetup } from "../session/repeatedSetup";
import { useParentTitle } from "../session/parentTitle";
import { useAgentDrag } from "../useAgentDrag";
import { agentFace, type FaceLine, goesLine, runWords, trayRows } from "./agentFace";

const { agent, now, riding, news, subagents } = defineProps<{
    agent: FleetAgent;
    // The app's clock for this page: out of sight, a page's own stand still (NativeBoardFeed).
    now: number;
    // It is a row under another card, which names what started it; a child with a card of its own says that itself.
    riding: boolean;
    // How the endings under it that came since the reader opened it are said in its corner (agentStatus-chips familyNews).
    news: string | undefined;
    // What its card's tray holds that is no conversation, or not one yet (subagentRoster.ts).
    subagents: readonly SubagentSession[];
}>();
const emit = defineEmits<{
    read: [agent: string, face: LiveFace | undefined];
    // One of its presses, run by whoever says on the card what came of it (NativeBoardFeed's ledger).
    press: [agent: string, task: () => Promise<unknown>];
}>();

const { user } = useAuth();
const { canReview, canShip } = useTier();
const words = useVocabulary();
const agents = useAgents();
const { resolveNow, keepDeletedNow, restoreDeletedNow, pressLand, unwatchNow } = useAgentDrag();
const { away, reach, stamps, stack, title, failure, yoursToClear, workspaceRefusal, settingsPages, ownerHold, parent } = useCardReading(
    () => agent,
    () => undefined,
);
const { goesAt } = useStandingWords();
const sources = useOriginSources();
const parentTitle = useParentTitle(() => parent.value, () => undefined);
const { settle } = useCloneSettlement(() => agent.id, agents.refresh);
const resendable = computed(() => limited(agent) && agent.limitHeld === true && !goesBySelf(agent));
const { requestLand, landAsk, resend, atReset, resendRests } = useCardRequests(() => agent, () => title.value, () => resendable.value);

const pageOf = (view: string): string => legacyPathOf(page.agent(agent.id, { query: { [AGENT_VIEW]: view } }));
const run = (id: string, label: string, task: () => Promise<unknown>, over: Partial<LivePress> = {}): LivePress => ({ id, label, run: () => emit(`press`, agent.id, task), ...over });
// Landing somebody else's work asks first, in this page's own words (foreignPress.ts), so that press leads to the page.
const lands = (id: string, label: string, task: () => Promise<unknown>, asks: string): LivePress =>
    asksFirst(agent.id, undefined)
        ? { id, label, main: true, path: pageOf(CHANGES_VIEW) }
        : run(id, label, task, { main: true, asks: { title: t(`agents.agentsView.landConfirmTitle`), words: asks } });

const goes = computed(() =>
    selfStart(agent, sandboxNow(now), { titleOf: (id) => agents.agentById(id)?.title, accountOf: (id) => accountName(agent.provider, id) }),
);
const working = computed(() => turnWorking(agent));

const loopLine = computed((): FaceLine | undefined => {
    const loop = agent.loop === undefined ? undefined : loopMeta(agent.loop);
    return loop === undefined ? undefined : { id: `loop`, icon: `repeat`, ink: loop.class, text: loop.text };
});
const awayLine = computed((): FaceLine | undefined => {
    const gone = away.value;
    if (gone === undefined) {
        return undefined;
    }
    const again = lands(`reland`, words.value.landAgain, () => pressLand(agent, `reland`, false), t(`agents.agentsView.relandConfirmBody`, { agent: title.value }));
    return {
        id: `away`,
        icon: gone.icon,
        ink: gone.offerReland && gone.undone !== true ? `text-warning` : undefined,
        text: gone.hint === undefined ? gone.text : `${gone.text} (${gone.hint})`,
        presses: gone.offerReland && canShip.value ? [again] : [],
    };
});
// Where its last turn's work went when nobody lands it there, and the two ways out for a clone of its own (CardStrandedClones).
const reachLines = computed((): readonly FaceLine[] => {
    const line = reach.value;
    if (line === undefined || line.tone !== `warning`) {
        return [];
    }
    const clones = canShip.value && !working.value ? (agent.reach?.stranded ?? []) : [];
    const [only] = clones;
    if (clones.length !== 1 || only === undefined) {
        return [{ id: `reach`, icon: `exclamation-triangle`, ink: `text-warning`, text: line.text }];
    }
    const commits = only.commits ?? 0;
    const parentRepo = only.parent ?? `root`;
    const fold = commits > 0 ? t(`agents.cardReach.foldDropping`, { parent: parentRepo, count: commits }, commits) : t(`agents.cardReach.fold`, { parent: parentRepo });
    const adopt = t(`agents.cardReach.adopt`);
    return [
        {
            id: `reach`,
            icon: `exclamation-triangle`,
            ink: `text-warning`,
            text: line.text,
            presses: [
                run(`adopt`, adopt, async () => settle(only.dir, `adopt`, undefined, adopt)),
                run(`fold`, fold, async () => settle(only.dir, `fold`, only.commits, fold)),
            ],
        },
    ];
});
const deliveryLine = computed((): FaceLine | undefined => {
    const delivery = landedDelivery(agent);
    return delivery === undefined ? undefined : { id: `delivery`, icon: delivery.icon, ink: delivery.warm ? `text-warning` : undefined, text: delivery.text };
});
const watchLines = computed((): FaceLine | undefined => {
    if (working.value) {
        return undefined;
    }
    const at = sandboxNow(now);
    const stop = t(`ui.action.stop`);
    const prompt = promptLine(agent, at);
    if (prompt !== undefined) {
        return {
            id: `prompt`,
            icon: `terminal`,
            ink: `text-warning`,
            text: t(`agents.agentStatus.waitingForInput`),
            presses: [run(`stopJob`, stop, () => agents.stopJob(agent.id, prompt.jobId))],
        };
    }
    const watching = watchLine(agent, at);
    const soonest = Math.min(...(agent.watches ?? []).map(({ deadlineAt }) => deadlineAt));
    return watching === undefined
        ? undefined
        : { id: `watch`, icon: `eye`, ink: `text-link`, text: watching.text, end: goesAt(soonest, now), presses: [run(`unwatch`, stop, () => unwatchNow(agent.id))] };
});
// A refused land the agent can redo, or the one only its owner can clear (CardOwnerHold).
const conflictLine = computed((): FaceLine | undefined => {
    if (dropActionFor(agent, `finished`) === `resolve`) {
        return {
            id: `resolve`,
            icon: `sparkles`,
            text: words.value.resolveConflictHint,
            presses: [run(`resolve`, words.value.resolveConflict, () => resolveNow(agent.id), { main: true })],
        };
    }
    if (!yoursToClear.value) {
        return undefined;
    }
    const overlap = workspaceOverlap(userBlockers(blockersOf(workspaceRefusal.value)).length);
    const owner = ownerHold.value;
    const deleted = overlap === undefined && settingsPages.value === undefined && owner?.kind === `deleted` ? owner : undefined;
    const main = workspaceRefusal.value?.find((conflict) => conflict.mainBranch !== undefined)?.mainBranch;
    const pages = settingsPages.value;
    return {
        id: `hold`,
        icon: deleted === undefined ? `file-edit` : `trash`,
        ink: `text-warning`,
        text: overlap ?? (pages !== undefined ? t(`agents.agentCard.settingsNotSaved`, { pages }) : owner === undefined ? words.value.clearYoursHint : ownerHoldLine(owner)),
        presses:
            deleted === undefined
                ? []
                : [
                      run(`restoreDeleted`, t(`agents.agentCard.restoreAndLand`), () => restoreDeletedNow(agent.id, deleted)),
                      run(`keepDeleted`, t(`agents.agentCard.keepDeleted`), () => keepDeletedNow(agent.id, deleted, main), { main: true }),
                  ],
    };
});
// A collaborator's Request land, and the ask it leaves for whoever lands (CardLandPresses).
const landAskLine = computed((): FaceLine | undefined => {
    const asked = landAsk.value;
    if (asked === undefined) {
        return undefined;
    }
    return canShip.value
        ? { id: `landAsk`, icon: `clock`, ink: `text-warning`, text: asked }
        : { id: `landAsk`, icon: `clock`, text: t(`agents.agentCard.waitingMaintainer`, { landAsk: asked }) };
});
// What opened it, when that is not a person: who wrote in from outside, and the agent that started one standing apart from it.
const fromLine = computed((): FaceLine | undefined => {
    if (!riding && parent.value !== undefined) {
        return { id: `from`, icon: `subagents`, text: t(`agents.parentMark.startedBy`, { title: parentTitle.value ?? parent.value }) };
    }
    const origin = agent.origin?.author === undefined ? undefined : originMeta(agent.origin, sources.value);
    return origin === undefined ? undefined : { id: `from`, icon: origin.icon, text: origin.detail === undefined ? origin.label : `${origin.label} · ${origin.detail}` };
});
const movedLine = computed((): FaceLine | undefined =>
    failure.value?.moved === true ? { id: `moved`, icon: failure.value.icon, text: failure.value.gist } : undefined,
);

const facts = computed((): readonly (string | undefined)[] => {
    const owner = sessionMark(agent, user.value?.email, presenceOthers.value);
    const whose = owner === undefined ? undefined : owner.kind === `person` ? owner.look.short : owner.label;
    // A stack's card says no model or login, which its setup picked and every run repeats (CardFacts).
    const setup = stack.value === undefined ? cardSetup(agent, owner) : undefined;
    return [whose, setup === undefined ? undefined : shortModelLabel(setup.model), setup?.account?.label, agent.runner];
});

const stopRun = (script: AgentScriptRun): void => emit(`press`, agent.id, async () => sandboxRpc.agents.stopFamily({ id: agent.id, run: script.id }));
// Its row under another card (ChildRow): what it runs on, which a tray of children says for each, and when it goes again.
const rides = computed(() => {
    if (!riding) {
        return undefined;
    }
    const says = [runWords(runLook(agent.provider, agent.model, agent.effort)), agent.runner].filter(Boolean).join(` · `);
    return {
        ...(says === `` ? {} : { says }),
        ...(goes.value === undefined || working.value ? {} : { end: goes.value.text }),
        ...(endingNews(agent, boardReader.value, () => true) ? { news: true as const } : {}),
    };
});

const face = computed((): LiveFace | undefined => {
    if (isSealed(agent)) {
        return agentFace({ agent: agent.id, title: sealedTitle(), facts: [fullName(sealAuthor(agent.seal))], stamps: [], lines: [], presses: [], path: pageOf(WHOLE_VIEW) });
    }
    const retry = canShip.value && retryLand(agent);
    const asksLand = !canShip.value && canReview.value && agent.status === `ready` && landAsk.value === undefined;
    return agentFace({
        agent: agent.id,
        title: stack.value,
        facts: facts.value,
        stamps: stamps.value,
        lines: [
            fromLine.value,
            movedLine.value,
            awayLine.value,
            ...reachLines.value,
            deliveryLine.value,
            loopLine.value,
            goesLine(goes.value, sandboxNow(now), agent.provider),
            watchLines.value,
            conflictLine.value,
            landAskLine.value,
        ],
        presses: [
            retry ? lands(`retry`, t(`ui.action.retry`), () => pressLand(agent, `land`, false), t(`agents.agentsView.landConfirmBody`, { agent: title.value })) : undefined,
            resendable.value && !resendRests.value ? run(`resend`, atReset.value ? t(`agents.agentCard.sendAtReset`) : t(`agents.words.sendAgain`), resend, { main: true }) : undefined,
            asksLand ? run(`requestLand`, words.value.requestLand, requestLand) : undefined,
        ],
        news,
        tray: trayRows(agent.provider, agent.scriptRuns ?? [], subagents, stopRun),
        rides: rides.value,
        past: failure.value?.moved === true,
    });
});
watch(face, (read) => emit(`read`, agent.id, read), { immediate: true });
onBeforeUnmount(() => emit(`read`, agent.id, undefined));
</script>

<template></template>
