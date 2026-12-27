import { resetSandboxScope } from "@intentic/extension-api";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { receivePreferenceChange } from "@intentic/ui/preference";
import * as actualVueQuery from "@tanstack/vue-query";
import { fleetAgent, idsOf } from "../../../testing/fleetAgent";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";

// Same module-eval cuts useAgents.test.ts makes: importing the fleet store pulls in the router, analytics and sandbox
// modules, which read environment.ts's `window.env` at import time.
jest.doMock("../../../router", () => ({ router: { push: jest.fn() } }));
jest.doMock("../../../app/analytics", () => ({ track: jest.fn(), replaySessionId: () => undefined, noteTurnCompleted: jest.fn() }));
// The roster's own report when it catches itself behind (auditRoster) posts through sandboxTarget, another of those
// import-time reads.
jest.doMock("../../../app/clientDiagnostics", () => ({ reportClient: jest.fn() }));
jest.doMock("../../../client/sandbox/useSandbox", () => {
    return {
        useSandbox: () => ({ activeSandboxId: ref<string | undefined>(`sbx-1`), reachable: ref(true) }),
        sandboxKey: (...parts: unknown[]) => [...parts, `sbx-1`],
    };
});
// The daemon tier never reaches the typed client here (its useQuery is stubbed below); anything else that asks says so.
jest.doMock("../../../client/sandbox/sandboxRpc", () => ({ sandboxRpc: fakeSandboxRpc() }));
// These cases run on fake timers, so useChat's hydrate watch actually runs here; the registered placeholder has an
// empty transcript and other requests answer 404, irrelevant to the filter but must not unlatch `registered`.
jest.doMock("../../../client/sandbox/sandboxClient", () => ({
    sandboxJson: jest.fn(async () => ({})),
    sandboxRequest: jest.fn(async (path: string) =>
        path === `/agents/blank/transcript`
            ? { ok: true, status: 200, body: null, json: async () => ({ messages: [] }) }
            : { ok: false, status: 404, body: null },
    ),
}));

// The daemon tier, stubbed at the useQuery seam: what's under test is the merge, which tier answers and what evidence
// it produces, not TanStack's fetching.
const answers = { agents: undefined as unknown, sessions: undefined as unknown };
// Whether what it hands back answers the query before this one, held until the new answer is in.
const older = ref(false);
// The keys the composable asked under, kept live, since re-asking on a match-case flip is part of what's tested.
const keys: Ref<unknown[]>[] = [];
jest.doMock("@tanstack/vue-query", () => {
    return {
        ...actualVueQuery,
        useQuery: (options: { queryKey: Ref<unknown[]> }) => {
            keys.push(options.queryKey);
            return {
                data: computed(() => (unref(options.queryKey)[0] === `agents.search` ? answers.agents : answers.sessions)),
                isFetching: ref(false),
                isPlaceholderData: older,
            };
        },
    };
});

import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { computed, effectScope, type EffectScope, nextTick, ref, type Ref, unref } from "vue";
import { Conversation } from "../../../models/conversations/session/conversation";
import { useChat } from "../../../models/conversations/run/useChat";
import { NO_ATTENTION } from "../../../models/agent-status/agentStatus-lanes";
import { discardDraft, heldDrafts, writeDraft } from "../../../models/conversations/drafts/composerDrafts";
import { useAgentFilter } from "./useAgentFilter";
import { useAgents } from "../../../models/fleet/useAgents";
import type { FleetAgent } from "../../../models/fleet/useAgents-fleet";
import { setAgents } from "../../../models/fleet/useAgents-registry";

const agent = (id: string, extra: Partial<AgentSummary> = {}): AgentSummary => ({
    id,
    status: `idle`,
    provider: `claude`,
    harness: `native`,
    updatedAt: 1,
    attention: NO_ATTENTION,
    ...extra,
});

// The composable debounces its daemon tier by 150ms; the local tier answers on the tick.
const settle = async (): Promise<void> => {
    await advanceTimersByTimeAsync(200);
    await nextTick();
};

// useChat always has an active conversation; each case gets one non-isolated placeholder to stand in for it, since an
// isolated one with no registry entry would be a draft card and skew every count here.
const placeholder = (): Conversation => {
    const blank = new Conversation(`blank`);
    blank.isolated.value = false;
    blank.registered.value = true;
    return blank;
};
const openTab = (id: string, ...messages: Parameters<Conversation[`transcript`][`restoreMessages`]>[0]): Conversation => {
    const conversation = new Conversation(id);
    conversation.transcript.restoreMessages(messages);
    useChat().conversations.value = [placeholder(), conversation];
    return conversation;
};
const cardOf = (id: string): FleetAgent => useAgents().agentById(id) as FleetAgent;

// The composable runs inside an effect scope, as a component's setup would: it registers a debounce watcher and
// onScopeDispose, which a bare call would warn about and leak.
let scope: EffectScope;
let filter: ReturnType<typeof useAgentFilter>;
// Types a query, has the board read it (its own moment to is queryPace.test.ts's) and waits for the tiers this browser
// answers itself; `settle` waits for the daemon's too.
const type = async (query: string): Promise<void> => {
    filter.query.value = query;
    filter.catchUp();
    await nextTick();
};
const matching = (): string[] => useAgents().fleet.value.filter((card) => filter.matches(card)).map((card) => card.id);

beforeEach(() => {
    jest.useFakeTimers();
    resetSandboxScope();
    for (const draft of heldDrafts.value) {
        discardDraft(draft.conversationId);
    }
    keys.length = 0;
    answers.agents = undefined;
    answers.sessions = undefined;
    useChat().conversations.value = [placeholder()];
    useAgents().archived.value = [];
    scope = effectScope();
    filter = scope.run(() => useAgentFilter((job) => (job === `docs` ? `Documentation runs` : undefined)))!;
});

afterEach(() => {
    // One preference behind every field, written through to storage, so a case left on leaks into the next test.
    filter.matchCase.value = false;
    scope.stop();
});

it(`matches titles once two characters are typed, keeping the spaces at the ends so " ui " is the word and not "build it"`, async () => {
    setAgents([agent(`a1`, { title: `rebuild the panel` }), agent(`a2`, { title: `ui polish` }), agent(`a3`, { title: `make the ui, calmer` })], 1);
    // Everything matches while inactive, so a single typed character can't empty the lanes; spaces never count.
    for (const short of [`u`, ` u `]) {
        await type(short);
        expect([filter.active.value, matching()]).toEqual([false, [`a1`, `a2`, `a3`]]);
    }
    await type(`uil`);
    expect(matching()).toEqual([`a1`]);
    // Two letters start a word.
    await type(`ui`);
    expect(matching()).toEqual([`a2`, `a3`]);
    // The card already shows the title it matched on; repeating it as a snippet would be noise.
    expect(filter.snippetOf(cardOf(`a2`))).toBeUndefined();
    await type(` ui `);
    expect(matching()).toEqual([`a2`, `a3`]);

    // A rename is a real change of input: nothing keeps answering for the old name.
    setAgents([agent(`a2`, { title: `polish` }), agent(`a3`, { title: `make the ui calmer` })], 2);
    await nextTick();
    expect(matching()).toEqual([`a3`]);
});

// An id is how agents, the CLI and every link name a conversation, and nothing it says contains it.
it(`finds a card by its pasted id and names it whole, and only it, among cards that mention it`, async () => {
    const roster = [
        agent(`crisp-basin-z86j`, { title: `fix the login bug`, branch: `agent/crisp-basin-z86j` }),
        agent(`crisp-otter-a1b2`, { title: `tidy the readme` }),
        agent(`swift-reef-q0w9`, { title: `wait for crisp-basin-z86j` }),
    ];
    setAgents(roster, 1);
    await type(`crisp-basin-z86j`);
    const read = () => useAgents().fleet.value.map((card) => [filter.matches(card), filter.exact(card)]);
    expect(read()).toEqual([
        [true, true],
        [false, false],
        [true, false],
    ]);
    const named = filter.idMatchOf(cardOf(`crisp-basin-z86j`));
    expect(named).toEqual({ text: `crisp-basin-z86j`, mark: `crisp-basin-z86j`, exact: true });
    // A roster frame that changed nothing hands back the same evidence, which the card's v-memo compares by identity.
    setAgents(roster.map((entry) => ({ ...entry })), 2);
    await nextTick();
    expect(filter.idMatchOf(cardOf(`crisp-basin-z86j`))).toBe(named);

    // A hyphenated piece finds every card holding it without naming any; a bare word is never read as an id.
    await type(`crisp-`);
    expect(read()).toEqual([
        [true, false],
        [true, false],
        [true, false],
    ]);
    await type(`otter`);
    expect(matching()).toEqual([]);
});

// The point of the local tier: an open tab needs no round trip and answers on the keystroke.
it(`matches what an open tab says without the daemon, and quotes the line under its speaker`, async () => {
    setAgents([agent(`a1`, { title: `fix the login bug` })], 1);
    const conversation = openTab(`a1`, { role: `assistant`, text: `landAgent is defined in laneDrop.ts` }, { role: `notice`, text: `the branch was rebased` });
    await type(`landagent`);
    expect(filter.snippetOf(cardOf(`a1`))).toEqual({ text: `landAgent is defined in laneDrop.ts`, speaker: `agent`, messages: 1 });

    // Both sides said it, and the line shown is the user's own: a query is typed from memory of one's own phrasing.
    const said = [
        { role: `assistant`, text: `landAgent is defined in laneDrop.ts` },
        { role: `user`, text: `actually make it use landAgent instead` },
    ] as const;
    conversation.transcript.restoreMessages(said);
    await nextTick();
    const quoted = filter.snippetOf(cardOf(`a1`));
    expect(quoted).toEqual({ text: `actually make it use landAgent instead`, speaker: `user`, messages: 2 });
    // The board memoises a card on this snippet (`v-memo`): a streaming frame that leaves the line alone hands back the
    // same object, or every matched card would redraw on every frame.
    conversation.transcript.restoreMessages([...said, { role: `assistant`, text: `looking at it now` }]);
    await nextTick();
    expect(filter.snippetOf(cardOf(`a1`))).toBe(quoted);

    // A notice is neither side speaking: something happened to the turn.
    await type(`rebased`);
    expect(matching()).toEqual([]);
});

it(`is no filter yet at one letter, and marks nothing for it`, async () => {
    await type(`s`);
    expect([filter.active.value, filter.needle.value]).toEqual([false, ``]);
    await type(`se`);
    expect([filter.active.value, filter.needle.value]).toEqual([true, `se`]);
    filter.clear();
    expect([filter.query.value, filter.active.value]).toEqual([``, false]);
});

it(`hears a reply still being written, and drops the card once it no longer says the words`, async () => {
    setAgents([agent(`a1`)], 1);
    const conversation = openTab(`a1`, { role: `assistant`, text: `The webhook is` });
    await type(`webhook`);
    expect(filter.snippetOf(cardOf(`a1`))?.text).toBe(`The webhook is`);
    conversation.transcript.restoreMessages([{ role: `assistant`, text: `The webhook is retried five times.` }]);
    await nextTick();
    expect(filter.snippetOf(cardOf(`a1`))?.text).toBe(`The webhook is retried five times.`);
    conversation.transcript.restoreMessages([{ role: `assistant`, text: `Never mind.` }]);
    await nextTick();
    expect(matching()).toEqual([]);
});

it(`falls through to the daemon for an agent this browser never opened, and prefers its own answer for one it has`, async () => {
    setAgents([agent(`a1`, { title: `fix the login bug` }), agent(`a2`, { title: `whatever` })], 1);
    openTab(`a2`, { role: `user`, text: `the landAgent bug` });
    const snippet = { text: `…use landAgent instead`, speaker: `user` };
    answers.agents = { matches: [`a1`, `a2`].map((id) => ({ id, snippet })), scanned: 2 };
    await type(`landagent`);
    await settle();
    expect(matching()).toEqual([`a1`, `a2`]);
    expect(filter.snippetOf(cardOf(`a1`))).toEqual(snippet as never);
    expect(filter.snippetOf(cardOf(`a2`))).toEqual({ text: `the landAgent bug`, speaker: `user`, messages: 1 });
});

// "ic" then " ic ": the old answer used to stand, whole, until the new one was in, and the spaces read as ignored.
it(`keeps of an older answer only what holds the words as they now read, until the new one is in`, async () => {
    setAgents([agent(`a1`, { title: `one` }), agent(`a2`, { title: `two` })], 1);
    answers.agents = {
        matches: [
            { id: `a1`, snippet: { text: `the icon is off`, speaker: `user` } },
            { id: `a2`, snippet: { text: `redraw the IC, please`, speaker: `user` } },
        ],
    };
    await type(`ic`);
    await settle();
    expect(matching()).toEqual([`a1`, `a2`]);
    older.value = true;
    await type(` ic `);
    expect(matching()).toEqual([`a2`]);
    await settle();
    expect(matching()).toEqual([`a2`]);
    older.value = false;
});

// A common word is in thousands of filed conversations: the daemon quotes the first of them, and more as the list is paged.
it(`asks for more quotes before a paged list runs out of them, keeps what it has meanwhile, and starts over with other words`, async () => {
    await type(`rail`);
    await settle();
    const asked = (): unknown => keys[0]?.value;
    const first = asked();
    filter.quoteAhead(40);
    expect(asked()).toEqual(first);
    filter.quoteAhead(80);
    expect(asked()).toEqual([`agents.search`, { query: `rail`, quotes: 280 }, ...(first as unknown[]).slice(2)]);

    useAgents().archived.value = [fleetAgent(`filed`, { title: `Something else`, archivedAt: 5 })];
    answers.agents = { matches: [{ id: `filed`, snippet: { text: ``, speaker: `user`, messages: 3 } }], scanned: 1, indexing: false, words: { query: `rail` } };
    older.value = true;
    await type(`rail `);
    await type(`rail`);
    expect(idsOf(filter.archivedMatches.value)).toEqual([`filed`]);

    await type(`rails`);
    await settle();
    // Nothing says whether an unquoted match still holds the words, so it stands down until the answer to these is in.
    expect(filter.archivedMatches.value).toEqual([]);
    expect(asked()).toEqual([`agents.search`, { query: `rails` }, ...(first as unknown[]).slice(2)]);
    older.value = false;
});

it(`finds words said apart in one message, and ranks them under the ones said together`, async () => {
    setAgents([agent(`a1`, { title: `one` }), agent(`a2`, { title: `two` })], 1);
    openTab(`a1`, { role: `user`, text: `the chat beside a sidebar of any width` });
    answers.agents = { matches: [{ id: `a2`, snippet: { text: `the sidebar width`, speaker: `agent` } }] };
    await type(`sidebar width`);
    await settle();
    expect(matching()).toEqual([`a1`, `a2`]);
    expect([`a1`, `a2`].map((id) => [filter.mentions(cardOf(id)), filter.apart(cardOf(id))])).toEqual([
        [false, true],
        [true, false],
    ]);
});

it(`separates casings under match case, and re-asks the daemon under the same rule the moment it is flipped`, async () => {
    setAgents([agent(`a1`, { title: `FROM the top` }), agent(`a2`, { title: `from the top` })], 1);
    await type(`FROM`);
    await settle();
    expect(matching()).toEqual([`a1`, `a2`]);
    expect(keys.map((key) => unref(key)[1])).toEqual([{ query: `from` }, { query: `from` }]);

    // Flipped in another window: written straight to storage, a window popped out before it kept the old rule.
    receivePreferenceChange({ key: `ui-fleet-filter-case`, raw: `1` });
    await settle();
    expect(matching()).toEqual([`a1`]);
    // Both tiers' keys, the fleet's and the never-carded sessions', or rows found under the old rule would still be listed.
    expect(keys.map((key) => unref(key))).toEqual([
        [`agents.search`, { query: `FROM`, caseSensitive: `true` }],
        [`sessions.list`, { query: `FROM`, caseSensitive: `true` }],
    ].map((key) => expect.arrayContaining(key)));
});

it(`matches the model a card runs on, by its id or the name the card shows, and says which`, async () => {
    setAgents(
        [
            agent(`a1`, { title: `fix the login bug`, model: `claude-opus-4-5` }),
            agent(`a2`, { title: `tidy the readme`, model: `claude-sonnet-4-5` }),
            agent(`a3`, { title: `port the parser`, provider: `codex` }),
        ],
        1,
    );
    await type(`opus`);
    expect(matching()).toEqual([`a1`]);
    expect(filter.idMatchOf(cardOf(`a1`))).toMatchObject({ mark: `opus`, exact: false });
    // No model recorded: the card names its provider, so that's what matches.
    await type(`codex`);
    expect(matching()).toEqual([`a3`]);
});

it(`knows a stack's card by the name it wears, which no run's title says, and tells a title's hit from a mention`, async () => {
    setAgents([agent(`a1`, { title: `Execute the job`, extension: { id: `acme.docs`, job: `docs` } }), agent(`a2`, { title: `Documentation for the parser` })], 1);
    const [run, own] = [cardOf(`a1`), cardOf(`a2`)];
    expect(filter.wears(run)).toBe(false);
    await type(`Documentation`);
    expect([filter.matches(run), filter.wears(run), filter.titled(run)]).toEqual([false, true, false]);
    expect([filter.matches(own), filter.wears(own), filter.titled(own)]).toEqual([true, false, true]);
});

it(`lists what matched off the board: archived cards, and history rows no fleet agent already carries`, async () => {
    setAgents([agent(`a1`, { title: `tidy the readme`, sessionId: `sess-1` })], 1);
    useAgents().archived.value = [fleetAgent(`old`, { title: `the landAgent rewrite`, archivedAt: 2 }), fleetAgent(`else`, { title: `other`, archivedAt: 2 })];
    answers.sessions = {
        sessions: [
            { id: `sess-1`, title: `tidy the readme`, updatedAt: 1 },
            { id: `sess-9`, title: `an old plain chat`, updatedAt: 1, snippet: { text: `about landAgent`, speaker: `agent` } },
        ],
    };
    await type(`landagent`);
    await settle();
    expect([idsOf(filter.archivedMatches.value), idsOf(filter.sessionMatches.value)]).toEqual([[`old`], [`sess-9`]]);
});

it(`counts a review of a conversation once, under the name it repeats, and by what it said for itself`, async () => {
    const review = agent(`r1`, { title: `Code review: Draft the release notes`, fresh: { of: `a1`, kind: `review`, at: 1 } });
    setAgents([agent(`a1`, { title: `Draft the release notes` }), review], 1);
    await type(`release`);
    expect(matching()).toEqual([`a1`]);

    // The kind is what its row is named by, so asking for reviews finds it.
    await type(`code review`);
    expect([matching(), filter.titled(cardOf(`r1`))]).toEqual([[`r1`], true]);

    answers.agents = { matches: [{ id: `r1`, snippet: { text: `The release date is wrong.`, speaker: `agent`, messages: 1 } }], indexing: false };
    await type(`release `);
    await settle();
    expect([filter.matches(cardOf(`r1`)), filter.snippetOf(cardOf(`r1`))?.text]).toEqual([true, `The release date is wrong.`]);

    // Its origin renamed: the review is the one place the old name still stands.
    answers.agents = undefined;
    setAgents([agent(`a1`, { title: `Ship 2.4` }), review], 2);
    await type(`release`);
    await settle();
    expect(matching()).toEqual([`r1`]);
});

it(`matches unsent drafts on both draft cards and existing agents, without repeating a draft card's own preview`, async () => {
    setAgents([agent(`a1`, { title: `fix the login bug` }), agent(`a2`, { title: `tidy the readme` })], 1);
    const words = (text: string) => ({ text, attachments: [] });
    // Closed draft card whose opening preview holds the first phrase and whose later text holds the second.
    writeDraft(`d1`, words(`rewrite the onboarding flow for new workspaces today and mention oauth redirect URI handling in the notes`));
    // Registered agent with unsent text sitting in its composer.
    writeDraft(`a1`, words(`also check the webhook signature expiry`));
    // Archived agent with a kept draft (BeyondResults doesn't show the draft preview as its title).
    useAgents().archived.value = [fleetAgent(`old`, { title: `older work`, archivedAt: 2 })];
    writeDraft(`old`, words(`revisit the oauth retry logic`));
    await nextTick();

    // Opening words are already shown as the draft card's title on the board: no duplicate snippet.
    await type(`onboarding`);
    expect(matching()).toEqual([`d1`]);
    expect([filter.titled(cardOf(`d1`)), filter.snippetOf(cardOf(`d1`))]).toEqual([true, undefined]);

    // Later words past the 48-char preview still match and quote as Draft.
    await type(`oauth`);
    expect(matching()).toEqual([`d1`]);
    expect(filter.snippetOf(cardOf(`d1`))).toEqual({
        text: `…new workspaces today and mention oauth redirect URI handling in the notes`,
        speaker: `user`,
        draft: true,
    });
    expect(filter.snippetOf(useAgents().archived.value[0]!)).toEqual({
        text: `revisit the oauth retry logic`,
        speaker: `user`,
        draft: true,
    });

    // Updating the draft updates the match immediately without hitting the daemon.
    await type(`webhook`);
    expect(matching()).toEqual([`a1`]);
    expect(filter.snippetOf(cardOf(`a1`))).toEqual({
        text: `also check the webhook signature expiry`,
        speaker: `user`,
        draft: true,
    });
    writeDraft(`a1`, words(`also check something else`));
    await nextTick();
    expect(matching()).toEqual([]);

    // A draft match beats an apart transcript match, while a together transcript match still leads.
    openTab(`a1`, { role: `user`, text: `check the oauth flow for the header` });
    writeDraft(`a1`, words(`check the oauth header`));
    await type(`oauth header`);
    expect(filter.snippetOf(cardOf(`a1`))).toEqual({ text: `check the oauth header`, speaker: `user`, draft: true });
    openTab(`a1`, { role: `user`, text: `already sent oauth header` });
    await nextTick();
    expect(filter.snippetOf(cardOf(`a1`))).toEqual({ text: `already sent oauth header`, speaker: `user`, messages: 1 });

    // Match case applies to drafts too, and a draft on another sandbox does not match this sandbox's card.
    useChat().conversations.value = [placeholder()];
    writeDraft(`a1`, words(`Check the OAuth header`));
    receivePreferenceChange({ key: `ui-fleet-filter-case`, raw: `1` });
    await type(`oauth`);
    expect(matching()).toEqual([`d1`]);
    await type(`OAuth`);
    expect(matching()).toEqual([`a1`]);
    filter.matchCase.value = false;

    writeDraft(`a2`, words(`secret draft elsewhere`), { box: `sbx-2` });
    await type(`elsewhere`);
    expect(matching()).toEqual([]);
});
