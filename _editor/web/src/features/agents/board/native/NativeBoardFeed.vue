<!-- THE BOARD'S OTHER CARDS, TOLD TO THE ANDROID APP (nativeCards.ts). The app's board is up before any page of this one is, and
     this page stays loaded behind it (WebHost.kt), so it says what the web's board would draw beside the agents: whole, again
     whenever a word of it moves. Out of sight a page's clocks stand still, so this one asks for a clock that does not, and the
     app asks again as its board comes back into sight. Draws nothing. -->
<script setup lang="ts">
import type { BacklogItem } from "@intentic/sandbox-contract/schemas/backlogs";
import { legacyPathOf, page, type PageLink } from "@intentic/sandbox-contract/app-routes";
import { messageOr, useNow } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, reactive, ref, shallowReactive, watch } from "vue";
import { useRouter } from "vue-router";
import { nativeAsks, tellNative } from "../../../../app/environments/nativeApp";
import {
    answerMenus,
    bareCard,
    bareFace,
    cardsAskedAt,
    faceOf,
    keepCards,
    type LiveCard,
    type LiveFace,
    searchAsked,
} from "../../../../app/environments/nativeCardPresses";
import { sandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import { useAccessRequests } from "../../../../client/sandbox/access/accessRequest";
import { useAccess } from "../../../../client/sandbox/access/useAccess";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { useAuth } from "../../../../client/auth/useAuth";
import { AGENT_VIEW, WHOLE_VIEW } from "../../../../lib/routes/phoneScreens";
import { liveSessions } from "../../../../models/conversations/run/chatRun";
import { EMPTY_STRIP } from "../../../../models/conversations/tabs/tabFacts";
import { sandboxNow } from "../../../../models/agent-status/sandboxClock";
import { boardOwners } from "../../../../models/agent-status/ownership";
import { familyNews } from "../../../../models/agent-status/agentStatus-chips";
import { unregistered } from "../../../../models/agent-status/agentStatus-standing";
import { cardKey, foldChildren } from "../../../../models/fleet/board/childFold";
import { SOON_MS, standingOf } from "../../../../models/fleet/batches/backlogStanding";
import type { ScheduledRun } from "../../../../models/fleet/batches/upcoming";
import { answerBacklog } from "../../../../models/fleet/batches/useBacklogs";
import { dismissLaunch, launches, standingLaunches } from "../../../../models/fleet/launches/agentLaunches";
import { assignAgent, tellWhenDone } from "../../../../models/fleet/agentActions";
import { useAgentMenu } from "../../../../models/fleet/presses/useAgentMenu";
import { useAgents } from "../../../../models/fleet/useAgents";
import { useStarters } from "../../../../models/starters/starters";
import { boardReader } from "../../../../models/fleet/boardReader";
import { endedSinceOpened, endingNews } from "../../../../models/fleet/endingNews";
import { useSubagentRoster } from "../../../../models/fleet/subagentRoster";
import { FINISHED_WINDOW, type FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { pendingOn } from "../../../../models/fleet/useAgents-provisional";
import { insideRun, runIdsInLedger, runsInLane, runsNeedingYou, useWorkflowRuns } from "../../../../models/fleet/useWorkflowRuns";
import { useOperations } from "../../../../workbench/operations/operations";
import { presenceOthers } from "../../../../workbench/presence/usePresence";
import { listedViewMissing, WORKFLOWS } from "../../../../workbench/views/listedViews";
import { INBOX_VIEW_ID } from "../../../../workbench/views/registry";
import { asksAtRest, askLink, type BoardAsk } from "../../../asks/boardAsks";
import { useBoardAsks } from "../../../asks/useBoardAsks";
import { INBOX_FIXES, type InboxRow } from "../../../inbox/inboxSources";
import { finishFinding, fixFinding } from "../../../inbox/useFindingPresses";
import { useBoardFindings } from "../../../inbox/useOwedFindings";
import { uncarded } from "../useAgentFilter";
import { useStandingWords } from "../batches/standingWords";
import { useBoardBatches } from "../view/boardBatches";
import { LANE_ORDER } from "../view/laneGroups";
import { useBoardPresses } from "../view/boardPresses";
import AgentFaceRead from "./AgentFaceRead.vue";
import BacklogReads from "./BacklogReads.vue";
import { AGENT_ACT, SESSION_ACT, useNativeActs } from "./nativeActs";
import { earlierCard } from "./nativeEarlier";
import { nativeMenuRows } from "./nativeMenu";
import { aheadCard, askCard, backlogAskCard, backlogCard, heldCard, launchCard, owedCard, runCard, scheduledCard, settledCard, tonightCard, waitCard } from "./nativeCards";

// How close two tellings of the board may follow each other, in ms.
const TELL_APART_MS = 200;

const { activeSandboxId } = useSandbox();
const { can } = useAccess();
const agents = useAgents();
const workflows = useWorkflowRuns();

// The app narrows its own board, by the words its cards carry.
const whole = { archive: () => false, filter: { active: ref(false), needle: ref(``), matchCase: ref(false) } };
const batches = useBoardBatches(ref(false), useBoardAsks(whole), useBoardFindings(whole));
const { goesAt, standingWords } = useStandingWords();

const beat = useNow(true, 30_000, { whileHidden: true });
const now = computed(() => Math.max(beat.value, cardsAskedAt.value));

// A page of this editor as the app opens one: in the form addresses had before frames, the sandbox the app's own to add.
const pathOf = (link: PageLink): string => legacyPathOf(link);
const cardPage = (card: string, row?: string): string => pathOf(page.boardCard(card, { query: { row } }));

const reads = shallowReactive(new Map<string, { readonly next: readonly BacklogItem[]; readonly asks: readonly BacklogItem[] }>());
const heard = (id: string, items: { readonly next: readonly BacklogItem[]; readonly asks: readonly BacklogItem[] } | undefined): void => {
    if (items === undefined) {
        reads.delete(id);
    } else {
        reads.set(id, items);
    }
};
const lists = computed(() => [...new Set([...batches.waiting.value, ...batches.asking.value])]);

// What a press on a card came to, where the store it presses keeps none: under way, or why it was refused.
const presses = reactive(new Map<string, { busy: boolean; failure?: string }>());
const pressing = async (card: string, refused: string, task: () => Promise<unknown>): Promise<void> => {
    if (presses.get(card)?.busy === true) {
        return;
    }
    presses.set(card, { busy: true });
    try {
        await task();
        presses.delete(card);
    } catch (error) {
        presses.set(card, { busy: false, failure: messageOr(error, refused) });
    }
};
const withPress = (card: LiveCard): LiveCard => {
    const press = presses.get(card.id);
    return press === undefined ? card : { ...card, ...(press.busy ? { busy: true as const } : {}), ...(press.failure === undefined ? {} : { failure: press.failure }) };
};

// The board's notice is a page's, which the app's reader never sees: a refused press on a run is said on the run's card.
const refused = ref<string>();
const { stoppingRuns, stopRun, archiveRun, releaseWake } = useBoardPresses({
    workflows,
    agents: { releaseHeld: agents.releaseHeld, refresh: agents.refresh, notice: refused },
    router: useRouter(),
    workflowsPage: computed(() => !listedViewMissing(WORKFLOWS.view)),
    // No press told of here reaches the chat.
    chat: { strip: ref(EMPTY_STRIP), diagram: ref(false), mobile: ref(true), follow: () => undefined, point: () => undefined },
});
const runPressed = (runId: string, press: () => Promise<void>): void =>
    void pressing(`run:${runId}`, t(`agents.asks.pressFailed`), async () => {
        refused.value = undefined;
        await press();
        if (refused.value !== undefined) {
            throw new Error(refused.value);
        }
    });
const needing = computed(() => runsNeedingYou(agents.fleet.value));
// The run drawn as its graph; where no page draws one, its step at work.
const runPath = (run: (typeof workflows.runs.value)[number]): string => {
    const step = liveSessions(run)[0]?.conversationId ?? run.steps.find(({ conversationId }) => conversationId !== undefined)?.conversationId;
    return pathOf(listedViewMissing(WORKFLOWS.view) && step !== undefined ? page.agent(step) : page.extension(WORKFLOWS.view, undefined, { query: { run: run.runId } }));
};
const runs = computed(() => {
    const live = workflows.runs.value.filter((run) => run.archivedAt === undefined);
    return LANE_ORDER.flatMap((lane) => runsInLane(live, lane, FINISHED_WINDOW, needing.value));
});

const { dismiss } = useAccessRequests(false);
// A person's request and an extension's powers are answered on their own pages; the rest open as the card they are.
const askPath = (ask: BoardAsk): string => {
    const link = askLink(ask);
    return link === undefined ? cardPage(`ask:${ask.key}`) : pathOf(link);
};
const askDismiss = (ask: BoardAsk): (() => void) | undefined =>
    ask.source === `access` ? () => void pressing(`ask:${ask.key}`, t(`agents.asks.pressFailed`), () => dismiss(ask.request.email)) : undefined;

const fixes = useOperations(INBOX_FIXES);
const goes = ({ at, checks }: ScheduledRun): string => {
    const when = goesAt(at, now.value);
    return checks && at - sandboxNow(now.value) > SOON_MS ? t(`agents.batches.checks`, { when }) : when;
};
const inbox = pathOf(page.extension(INBOX_VIEW_ID));

const findingsHost = computed(() => ({
    now: now.value,
    inbox,
    pressed: ({ key }: InboxRow) => {
        const run = fixes.at(key);
        return { busy: run?.state === `running`, failure: run?.failure?.detail ?? run?.failure?.title };
    },
    fix: (row: InboxRow) => fixFinding(fixes, row),
    finish: (row: InboxRow) => finishFinding(fixes, row),
}));

// In the order LaneBatches.vue and the lanes draw them.
const cards = computed((): readonly LiveCard[] => {
    const { asks, owed, wait, asking, running, waiting, findings, scheduled, ahead, settled } = batches;
    const standing = (id: string) => reads.get(id) ?? { next: [], asks: [] };
    const listCard = (underWay: boolean) => (backlog: (typeof running.value)[number]) =>
        backlogCard(backlog, { words: standingWords(standingOf(backlog, sandboxNow(now.value)), now.value), underWay, next: standing(backlog.id).next }, cardPage);
    const starting = standingLaunches(launches.value, (id) => agents.agentById(id) !== undefined);
    return [
        ...agents.heldWakes.value.map((entry) => heldCard(entry, now.value, (verb) => void releaseWake(entry.id, verb), cardPage)),
        ...running.value.map(listCard(true)),
        ...starting.map((launch) => launchCard(launch, () => dismissLaunch(launch.key))),
        ...runs.value.map((run) =>
            runCard(
                run,
                { needsYou: needing.value.has(run.runId), stopping: stoppingRuns.value.has(run.runId), path: runPath(run) },
                { stop: () => runPressed(run.runId, () => stopRun(run)), archive: () => runPressed(run.runId, () => archiveRun(run)) },
            ),
        ),
        ...(owed.value.length === 0 ? [] : [owedCard(owed.value, findingsHost.value, cardPage)]),
        ...asks.value.map((ask, place) => askCard(ask, now.value, { path: askPath(ask), past: place >= asksAtRest(asks.value.length), dismiss: askDismiss(ask) })),
        ...asking.value.map((backlog) =>
            backlogAskCard(
                backlog,
                standing(backlog.id).asks,
                can(`backlogs.answer`)
                    ? (items, go) => void pressing(`list-asks:${backlog.id}`, t(`agents.batches.notAnswered`), () => answerBacklog(backlog.id, items, go))
                    : undefined,
                cardPage,
            ),
        ),
        ...(wait.value.length === 0 ? [] : [waitCard(wait.value, findingsHost.value, cardPage)]),
        ...(ahead.value.length === 0 ? [] : [aheadCard(ahead.value, (at) => goesAt(at, now.value), cardPage)]),
        ...(findings.value === undefined ? [] : [tonightCard(findings.value, (at) => goesAt(at, now.value), cardPage)]),
        ...waiting.value.map(listCard(false)),
        ...(scheduled.value.length === 0 ? [] : [scheduledCard(scheduled.value, goes, (at) => goesAt(at, now.value), cardPage)]),
        ...(settled.value.length === 0 ? [] : [settledCard(settled.value, now.value, cardPage)]),
    ].map(withPress);
});

// The chats a card stands for: a running list's, and a run's steps, which are read on the run.
const stands = computed(() => {
    const ledger = runIdsInLedger(workflows.runs.value);
    return [...batches.chats.value, ...agents.fleet.value.filter((agent) => insideRun(agent, ledger)).map(({ id }) => id)];
});

// What the web's cards of the agents say beyond the app's own. The drag's refusals are the page's notice, never seen here,
// so one left by a press is taken for that press's failure.
const faced = computed(() => {
    const inside = new Set(stands.value);
    return agents.fleet.value.filter(({ id, status, archivedAt }) => archivedAt === undefined && !unregistered(status) && !inside.has(id));
});
const family = computed(() => foldChildren(agents.lanes.value));
const roster = useSubagentRoster();
// What the corner of a card says of the endings under it, as the web's card does (boardTrays.ts `news`).
const newsOf = (agent: FleetAgent): string | undefined =>
    familyNews((family.value.children.get(cardKey(agent)) ?? []).filter((child) => endingNews(child, boardReader.value, () => true) && endedSinceOpened(agent, child)))?.label;
const faces = shallowReactive(new Map<string, LiveFace>());
const heardFace = (agent: string, face: LiveFace | undefined): void => {
    if (face === undefined) {
        faces.delete(agent);
    } else {
        faces.set(agent, face);
    }
};
const facePressed = (agent: string, task: () => Promise<unknown>): void =>
    void pressing(faceOf(agent), t(`agents.asks.pressFailed`), async () => {
        agents.notice.value = undefined;
        await task();
        const why = agents.notice.value;
        if (why !== undefined) {
            agents.dismissNotice();
            throw new Error(why);
        }
    });
const facesNow = computed((): readonly LiveFace[] =>
    faced.value.flatMap(({ id }) => {
        const face = faces.get(id);
        const press = presses.get(faceOf(id));
        if (face === undefined && press === undefined) {
            return [];
        }
        const busy = press?.busy === true || pendingOn(id) !== undefined;
        return [{ agent: id, ...face, ...(busy ? { busy: true as const } : {}), ...(press?.failure === undefined ? {} : { failure: press.failure }) }];
    }),
);
// What the Agents tile counts of them, as the web's does (useAgents-fleet `attention`): what this reader is asked.
const count = computed(() => batches.asks.value.length + (batches.owed.value.length > 0 ? 1 : 0) + (can(`backlogs.answer`) ? batches.asking.value.length : 0));
// The tasks a first run can press. Whether the archive holds anything the app knows itself, having read it.
const starters = useStarters();
const untouched = computed(() => agents.fleet.value.every(({ status }) => status === `draft`) && workflows.runs.value.length === 0 && agents.heldWakes.value.length === 0);

const { user } = useAuth();
const owners = computed(() => boardOwners(agents.fleet.value, user.value?.email, presenceOthers.value));

const told = computed(() => {
    const sandbox = activeSandboxId.value;
    // Not before the roster is known: the lanes these stand in are not either.
    return sandbox === undefined || !agents.rosterKnown.value
        ? undefined
        : {
              sandbox,
              cards: cards.value.map(bareCard),
              count: count.value,
              stands: stands.value,
              faces: facesNow.value.map(bareFace),
              ...(untouched.value ? { starters: starters.value } : {}),
              ...(owners.value.length > 0 ? { owners: owners.value.map(({ email, short }) => ({ email, label: short })) } : {}),
          };
});
watch([cards, facesNow], ([held, worn]) => keepCards(held, worn), { immediate: true });
// At once, and what follows closely as one: a page coming up reads its lists one after another, and every telling redraws the
// app's board.
let toldAt = 0;
let owedTelling: ReturnType<typeof setTimeout> | undefined;
const tell = (): void => {
    clearTimeout(owedTelling);
    owedTelling = undefined;
    toldAt = Date.now();
    if (told.value !== undefined) {
        tellNative({ kind: `board`, ...told.value });
    }
};
watch(
    [() => JSON.stringify(told.value), cardsAskedAt],
    () => {
        const wait = toldAt + TELL_APART_MS - Date.now();
        if (wait <= 0) {
            tell();
        } else {
            owedTelling ??= setTimeout(tell, wait);
        }
    },
    { immediate: true },
);

// The rest of an agent's menu, answered as the app opens it.
const menu = useAgentMenu(() => undefined);
const actPage = (agent: string, act: string): string => pathOf(page.agent(agent, { query: { [AGENT_VIEW]: WHOLE_VIEW, [AGENT_ACT]: act } }));
answerMenus((id) => {
    const agent = agents.agentById(id);
    const me = user.value?.email;
    return agent === undefined
        ? []
        : nativeMenuRows(
              agent,
              { ...menu.facts.value, here: true, selected: [] },
              {
                  asks: nativeAsks(),
                  page: (act) => actPage(id, act),
                  tellWhenDone: (on) => facePressed(id, () => tellWhenDone(id, on)),
                  claim: () => (me === undefined ? undefined : facePressed(id, () => assignAgent(id, me))),
              },
          );
});
useNativeActs(agents.rosterKnown);

// The earlier chats a search in the app finds, which no card stands for.
watch(searchAsked, async (asked, _before, stale) => {
    const sandbox = activeSandboxId.value;
    if (asked === undefined || sandbox === undefined) {
        return;
    }
    let over = false;
    stale(() => (over = true));
    const { query, matchCase } = asked;
    const { sessions } = await sandboxRpc.sessions.list(matchCase ? { query, caseSensitive: `true` } : { query }).catch(() => ({ sessions: [] }));
    if (over) {
        return;
    }
    const card = earlierCard(uncarded(sessions, [...agents.fleet.value, ...agents.archived.value]), now.value, (id) => actPage(id, SESSION_ACT));
    tellNative({ kind: `earlier`, sandbox, query, ...(card === undefined ? {} : { card }) });
});

onBeforeUnmount(() => {
    clearTimeout(owedTelling);
    keepCards([]);
    answerMenus(undefined);
});
</script>

<template>
    <BacklogReads
        v-for="{ id, counts } in lists"
        :key="id"
        :id="id"
        :takes="batches.waiting.value.some((backlog) => backlog.id === id)"
        :asking="counts.ask > 0"
        @read="heard"
    />
    <AgentFaceRead
        v-for="agent in faced"
        :key="agent.id"
        :agent="agent"
        :now="now"
        :riding="family.hosts.has(cardKey(agent))"
        :news="newsOf(agent)"
        :subagents="roster.rowsOf(agent.id)"
        @read="heardFace"
        @press="facePressed"
    />
</template>
