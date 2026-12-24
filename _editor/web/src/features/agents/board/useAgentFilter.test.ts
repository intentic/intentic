import { resetSandboxScope } from "@intentic/extension-api";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { receivePreferenceChange } from "@intentic/ui/preference";
import * as actualVueQuery from "@tanstack/vue-query";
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
            };
        },
    };
});

import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { computed, effectScope, type EffectScope, nextTick, ref, type Ref, unref } from "vue";
import { Conversation } from "../../../models/conversations/session/conversation";
import { useChat } from "../../../models/conversations/run/useChat";
import { useAgentFilter } from "./useAgentFilter";
import { useAgents } from "../../../models/fleet/useAgents";
import type { FleetAgent } from "../../../models/fleet/useAgents-fleet";
import { setAgents } from "../../../models/fleet/useAgents-registry";

const none = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };
const agent = (id: string, extra: Partial<AgentSummary> = {}): AgentSummary => ({
    id,
    status: `idle`,
    provider: `claude`,
    harness: `native`,
    updatedAt: 1,
    attention: none,
    ...extra,
});

// The composable debounces its daemon tier by 150ms; the local tier answers on the tick. Waits out the timer so the
// stubbed answer is considered current.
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

// The composable runs inside an effect scope, as a component's setup would: it registers a debounce watcher and
// onScopeDispose, which a bare call would warn about and leak.
let scope: EffectScope | undefined;
let current: ReturnType<typeof useAgentFilter> | undefined;
const filterIn = (): ReturnType<typeof useAgentFilter> => {
    scope = effectScope();
    current = scope.run(() => useAgentFilter((job) => (job === `docs` ? `Documentation runs` : undefined))) as ReturnType<typeof useAgentFilter>;
    return current;
};

afterEach(() => {
    // `matchCase` is one preference behind every field, written through to storage, so a case left on leaks into the
    // next test.
    if (current !== undefined) {
        current.matchCase.value = false;
    }
    current = undefined;
    scope?.stop();
    scope = undefined;
});

beforeEach(() => {
    jest.useFakeTimers();
    resetSandboxScope();
    keys.length = 0;
    answers.agents = undefined;
    answers.sessions = undefined;
    useChat().conversations.value = [placeholder()];
    useAgents().archived.value = [];
});

describe(`useAgentFilter`, () => {
    it(`leaves the board alone below the two-character floor`, async () => {
        setAgents([agent(`a1`, { title: `fix the login bug` })], 1);
        const filter = filterIn();
        filter.query.value = `f`;
        await settle();
        expect(filter.active.value).toBe(false);
        // Everything matches while inactive, so a single typed character can't empty the lanes.
        expect(filter.matches(useAgents().fleet.value[0] as FleetAgent)).toBe(true);
    });

    it(`matches the title locally and reports no snippet for it`, async () => {
        setAgents([agent(`a1`, { title: `fix the login bug` }), agent(`a2`, { title: `tidy the readme` })], 1);
        const filter = filterIn();
        filter.query.value = `login`;
        await nextTick();
        const [first, second] = useAgents().fleet.value as FleetAgent[];
        expect(filter.matches(first as FleetAgent)).toBe(true);
        expect(filter.matches(second as FleetAgent)).toBe(false);
        // The card already shows the title it matched on; repeating it as a snippet would be noise.
        expect(filter.snippetOf(first as FleetAgent)).toBeUndefined();
    });

    it(`keeps the spaces typed at the ends, so " ui " finds the word and not "build"`, async () => {
        setAgents([agent(`a1`, { title: `rebuild the panel` }), agent(`a2`, { title: `ui polish` }), agent(`a3`, { title: `make the ui calmer` })], 1);
        const filter = filterIn();
        const cards = (): boolean[] => useAgents().fleet.value.map((card) => filter.matches(card));
        filter.query.value = `ui`;
        await nextTick();
        expect(cards()).toEqual([true, true, true]);
        filter.query.value = ` ui `;
        await nextTick();
        expect(filter.needle.value).toBe(` ui `);
        expect(cards()).toEqual([false, true, true]);
        // Spaces alone never reach the floor.
        filter.query.value = ` u `;
        await nextTick();
        expect(filter.active.value).toBe(false);
    });

    // An id is how agents, the CLI and every link name a conversation, and nothing it says contains it.
    it(`finds a card by its pasted id on the keystroke and names it whole, and only it, among cards that mention it`, async () => {
        setAgents(
            [
                agent(`crisp-basin-z86j`, { title: `fix the login bug`, branch: `agent/crisp-basin-z86j` }),
                agent(`crisp-otter-a1b2`, { title: `tidy the readme` }),
                agent(`swift-reef-q0w9`, { title: `wait for crisp-basin-z86j` }),
            ],
            1,
        );
        const filter = filterIn();
        filter.query.value = `crisp-basin-z86j`;
        await nextTick();
        const cards = (): readonly FleetAgent[] => useAgents().fleet.value;
        expect(cards().map((card) => [filter.matches(card), filter.exact(card)])).toEqual([
            [true, true],
            [false, false],
            [true, false],
        ]);
        const named = cards().map((card) => filter.idMatchOf(card));
        expect(named).toEqual([{ text: `crisp-basin-z86j`, mark: `crisp-basin-z86j`, exact: true }, undefined, undefined]);
        // A roster frame that changed nothing hands back the same evidence, which the card's v-memo compares by identity.
        setAgents(
            cards().map((card) => agent(card.id, { title: card.title, branch: card.branch })),
            2,
        );
        await nextTick();
        expect(cards().map((card) => filter.idMatchOf(card))[0]).toBe(named[0]);
    });

    it(`finds every card holding a hyphenated piece of an id without naming any, and never reads a bare word as one`, async () => {
        setAgents([agent(`crisp-basin-z86j`, { title: `fix the login bug` }), agent(`crisp-otter-a1b2`, { title: `tidy the readme` })], 1);
        const filter = filterIn();
        filter.query.value = `crisp-`;
        await nextTick();
        const cards = useAgents().fleet.value;
        expect(cards.map((card) => [filter.matches(card), filter.exact(card)])).toEqual([
            [true, false],
            [true, false],
        ]);
        filter.query.value = `basin`;
        await nextTick();
        expect(cards.map((card) => filter.matches(card))).toEqual([false, false]);
    });

    // The point of the local tier: an open tab needs no round trip and answers on the keystroke.
    it(`matches a later prompt of an OPEN tab without the daemon, and quotes the line`, async () => {
        setAgents([agent(`a1`, { title: `fix the login bug` })], 1);
        const conversation = new Conversation(`a1`);
        conversation.transcript.restoreMessages([
            { role: `user`, text: `fix the login bug` },
            { role: `assistant`, text: `landAgent is defined in laneDrop.ts` },
            { role: `user`, text: `actually make it use landAgent instead` },
        ]);
        useChat().conversations.value = [placeholder(), conversation];

        const filter = filterIn();
        filter.query.value = `landagent`;
        await nextTick();
        const target = useAgents().fleet.value[0] as FleetAgent;
        expect(filter.matches(target)).toBe(true);
        // Both sides said "landAgent" here, and the line shown is the user's own, since a query is typed from memory of
        // one's own phrasing.
        expect(filter.snippetOf(target)).toEqual({ text: `actually make it use landAgent instead`, speaker: `user`, messages: 2 });
    });

    // A reply quoted under a card reads as the user's unless the row says whose words they were.
    it(`matches the agent's own reply in an open tab and names the speaker`, async () => {
        setAgents([agent(`a1`, { title: `fix the login bug` })], 1);
        const conversation = new Conversation(`a1`);
        conversation.transcript.restoreMessages([
            { role: `user`, text: `fix the login bug` },
            { role: `assistant`, text: `landAgent is defined in laneDrop.ts` },
        ]);
        useChat().conversations.value = [placeholder(), conversation];

        const filter = filterIn();
        filter.query.value = `landagent`;
        await nextTick();
        const target = useAgents().fleet.value[0] as FleetAgent;
        expect(filter.matches(target)).toBe(true);
        expect(filter.snippetOf(target)).toEqual({ text: `landAgent is defined in laneDrop.ts`, speaker: `agent`, messages: 1 });
    });

    // A notice is neither side speaking: something happened to the turn, so it's not searchable.
    it(`never matches a notice line`, async () => {
        setAgents([agent(`a1`, { title: `fix the login bug` })], 1);
        const conversation = new Conversation(`a1`);
        conversation.transcript.restoreMessages([
            { role: `user`, text: `fix the login bug` },
            { role: `notice`, text: `landAgent branch was rebased` },
        ]);
        useChat().conversations.value = [placeholder(), conversation];

        const filter = filterIn();
        filter.query.value = `landagent`;
        await nextTick();
        expect(filter.matches(useAgents().fleet.value[0] as FleetAgent)).toBe(false);
    });

    it(`falls through to the daemon for an agent this browser never opened`, async () => {
        setAgents([agent(`a1`, { title: `fix the login bug` })], 1);
        answers.agents = { matches: [{ id: `a1`, snippet: { text: `…use landAgent instead`, speaker: `user` } }], scanned: 1 };
        const filter = filterIn();
        filter.query.value = `landagent`;
        await settle();
        const target = useAgents().fleet.value[0] as FleetAgent;
        expect(filter.matches(target)).toBe(true);
        expect(filter.snippetOf(target)).toEqual({ text: `…use landAgent instead`, speaker: `user` });
    });

    // The tiers are a union over one agent, never two rows or two snippets: the local answer, being provable, wins.
    it(`prefers the local answer when both tiers hit the same agent`, async () => {
        setAgents([agent(`a1`, { title: `whatever` })], 1);
        const conversation = new Conversation(`a1`);
        conversation.transcript.restoreMessages([{ role: `user`, text: `the landAgent bug` }]);
        useChat().conversations.value = [placeholder(), conversation];
        answers.agents = { matches: [{ id: `a1`, snippet: { text: `stale daemon line`, speaker: `user` } }], scanned: 1 };

        const filter = filterIn();
        filter.query.value = `landagent`;
        await settle();
        expect(filter.snippetOf(useAgents().fleet.value[0] as FleetAgent)).toEqual({ text: `the landAgent bug`, speaker: `user`, messages: 1 });
    });

    // The Aa switch, on the tier that answers first: off, letters don't matter and both cards stay; on, the query
    // stands as typed.
    it(`keeps both casings by default and separates them under match case`, async () => {
        setAgents([agent(`a1`, { title: `FROM the top` }), agent(`a2`, { title: `from the top` })], 1);
        const filter = filterIn();
        filter.query.value = `FROM`;
        await nextTick();
        const [upper, lower] = useAgents().fleet.value as FleetAgent[];
        expect(filter.matches(upper as FleetAgent)).toBe(true);
        expect(filter.matches(lower as FleetAgent)).toBe(true);

        filter.matchCase.value = true;
        await nextTick();
        expect(filter.matches(upper as FleetAgent)).toBe(true);
        expect(filter.matches(lower as FleetAgent)).toBe(false);
    });

    // The daemon tier is asked under the same case rule, or the half of the fleet this browser never opened would be
    // matched under the other one.
    // It was written straight to storage, so a window popped out before the switch was flipped kept the old rule.
    it(`follows the case rule flipped in another window`, async () => {
        const filter = filterIn();
        receivePreferenceChange({ key: `ui-fleet-filter-case`, raw: `1` });
        await nextTick();
        expect(filter.matchCase.value).toBe(true);
    });

    it(`carries the case rule to the daemon, and re-asks the moment it is flipped`, async () => {
        setAgents([agent(`a1`, { title: `tidy the readme` })], 1);
        const filter = filterIn();
        filter.query.value = `FROM`;
        await settle();
        // Each key carries the read's own input: the term as folded, and no switch while the rule is off.
        expect(keys.map((key) => unref(key)[1])).toEqual([{ query: `from` }, { query: `from` }]);

        // Flipping the switch re-folds the term and re-asks; until it settles, the composable's own guard holds back
        // the daemon's older answer.
        filter.matchCase.value = true;
        await settle();
        // Both tiers' keys, the fleet's and the never-carded sessions', or rows found under the old rule would still be
        // listed.
        expect(keys.map((key) => unref(key)[0])).toEqual([`agents.search`, `sessions.list`]);
        expect(keys.map((key) => unref(key)[1])).toEqual([
            { query: `FROM`, caseSensitive: `true` },
            { query: `FROM`, caseSensitive: `true` },
        ]);
    });

    // The board memoises a card on this snippet (`v-memo`); an equal-but-new object every call would read as a change
    // and redraw every matched card on every roster frame.
    it(`reports one unchanged hit as the same object every time it is asked`, async () => {
        setAgents([agent(`a1`, { title: `whatever` })], 1);
        const conversation = new Conversation(`a1`);
        conversation.transcript.restoreMessages([{ role: `user`, text: `the landAgent bug` }]);
        useChat().conversations.value = [placeholder(), conversation];

        const filter = filterIn();
        filter.query.value = `landagent`;
        await nextTick();
        const target = useAgents().fleet.value[0] as FleetAgent;
        const first = filter.snippetOf(target);
        expect(first).toEqual({ text: `the landAgent bug`, speaker: `user`, messages: 1 });

        // The board asks about seven times per render; every one has to get the same answer, not a new object.
        expect(filter.snippetOf(target)).toBe(first);

        // ...and across a rebuild of the local index, which every streaming frame causes: the quoted line is untouched,
        // so the hit is the same hit.
        conversation.transcript.restoreMessages([
            { role: `user`, text: `the landAgent bug` },
            { role: `assistant`, text: `looking at it now` },
        ]);
        await nextTick();
        expect(filter.snippetOf(target)).toBe(first);
    });

    // ...but a rename is a real change of input, and the memo must not keep answering for the name it cached under.
    it(`matches the model a card runs on, by its id or the name the card shows, and says which`, async () => {
        setAgents(
            [
                agent(`a1`, { title: `fix the login bug`, model: `claude-opus-4-5` }),
                agent(`a2`, { title: `tidy the readme`, model: `claude-sonnet-4-5` }),
                agent(`a3`, { title: `port the parser`, provider: `codex` }),
            ],
            1,
        );
        const filter = filterIn();
        const matching = (): string[] => useAgents().fleet.value.filter((card) => filter.matches(card)).map((card) => card.id);
        filter.query.value = `opus`;
        await nextTick();
        expect(matching()).toEqual([`a1`]);
        expect(useAgents().fleet.value.map((card) => filter.snippetOf(card))).toEqual([undefined, undefined, undefined]);
        expect(filter.idMatchOf(useAgents().fleet.value[0] as FleetAgent)).toMatchObject({ mark: `opus`, exact: false });

        // No model recorded: the card names its provider, so that's what matches.
        filter.query.value = `codex`;
        await nextTick();
        expect(matching()).toEqual([`a3`]);
    });

    it(`knows a stack's card by the name it wears, which no run's title says, and tells a title's hit from a mention`, async () => {
        setAgents(
            [
                agent(`a1`, { title: `Execute the job`, extension: { id: `acme.docs`, job: `docs` } }),
                agent(`a2`, { title: `Documentation for the parser` }),
            ],
            1,
        );
        const filter = filterIn();
        const [run, own] = [useAgents().agentById(`a1`) as FleetAgent, useAgents().agentById(`a2`) as FleetAgent];
        expect(filter.wears(run)).toBe(false);
        filter.query.value = `Documentation`;
        await nextTick();
        expect([filter.matches(run), filter.wears(run), filter.titled(run)]).toEqual([false, true, false]);
        expect([filter.matches(own), filter.wears(own), filter.titled(own)]).toEqual([true, false, true]);
    });

    it(`stops matching a title the user has renamed away from the query`, async () => {
        setAgents([agent(`a1`, { title: `the landAgent rewrite` })], 1);
        const filter = filterIn();
        filter.query.value = `landagent`;
        await nextTick();
        const target = useAgents().fleet.value[0] as FleetAgent;
        expect(filter.matches(target)).toBe(true);

        setAgents([agent(`a1`, { title: `something else entirely` })], 2);
        await nextTick();
        expect(filter.matches(useAgents().fleet.value[0] as FleetAgent)).toBe(false);
    });

    it(`surfaces archived matches, which are off the roster entirely`, async () => {
        setAgents([agent(`a1`, { title: `tidy the readme` })], 1);
        useAgents().archived.value = [
            { ...agent(`old`, { title: `the landAgent rewrite`, archivedAt: 2 }), open: false, unread: false, unsent: false },
        ];
        const filter = filterIn();
        filter.query.value = `landagent`;
        await settle();
        expect(filter.archivedMatches.value.map((match) => match.id)).toEqual([`old`]);
    });

    // A conversation a fleet agent already carries must not be reported twice, once as its card and once as an
    // anonymous history row.
    it(`drops session matches that a fleet agent already carries`, async () => {
        setAgents([agent(`a1`, { title: `tidy the readme`, sessionId: `sess-1` })], 1);
        answers.sessions = {
            sessions: [
                { id: `sess-1`, title: `tidy the readme`, updatedAt: 1 },
                { id: `sess-9`, title: `an old plain chat`, updatedAt: 1, snippet: { text: `about landAgent`, speaker: `agent` } },
            ],
        };
        const filter = filterIn();
        filter.query.value = `landagent`;
        await settle();
        expect(filter.sessionMatches.value.map((session) => session.id)).toEqual([`sess-9`]);
    });

    it(`counts a review of a conversation once, under the name it repeats, and by what it said for itself`, async () => {
        const fresh = { of: `a1`, kind: `review` as const, at: 1 };
        setAgents([agent(`a1`, { title: `Draft the release notes` }), agent(`r1`, { title: `Code review: Draft the release notes`, fresh })], 1);
        const filter = filterIn();
        const [origin, review] = [`a1`, `r1`].map((id) => useAgents().agentById(id) as FleetAgent) as [FleetAgent, FleetAgent];

        filter.query.value = `release`;
        await settle();
        expect([filter.matches(origin), filter.matches(review)]).toEqual([true, false]);

        // The kind is what its row is named by, so asking for reviews finds it.
        filter.query.value = `code review`;
        await settle();
        expect([filter.matches(origin), filter.matches(review), filter.titled(review)]).toEqual([false, true, true]);

        answers.agents = { matches: [{ id: `r1`, snippet: { text: `The release date is wrong.`, speaker: `agent`, messages: 1 } }], indexing: false };
        filter.query.value = `release `;
        await settle();
        expect([filter.matches(review), filter.snippetOf(review)?.text]).toEqual([true, `The release date is wrong.`]);

        // Its origin renamed: the review is the one place the old name still stands.
        answers.agents = undefined;
        setAgents([agent(`a1`, { title: `Ship 2.4` }), agent(`r1`, { title: `Code review: Draft the release notes`, fresh })], 2);
        filter.query.value = `release`;
        await settle();
        expect(filter.matches(useAgents().agentById(`r1`) as FleetAgent)).toBe(true);
    });
});
