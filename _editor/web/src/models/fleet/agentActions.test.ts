import type { AgentSpan, AgentSummary, LandConflict, LandMode } from "@intentic/sandbox-contract/schemas/agents";
import type { SandboxMode } from "@intentic/sandbox-contract/schemas/sandbox-mode";
import { waitFor, stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import type { AccountState } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { PickAction } from "../conversations/session/selectionReducer";
import type { Summons } from "../conversations/run/summon";
import { type AgentFix, fixBase, fixNudge, fixPrompt } from "../fixes/agentFix";
import { NO_ATTENTION } from "../agent-status/agentStatus-lanes";
import { sandboxIs } from "../../testing/sandboxAnswering";
import { ref } from "vue";

// A tab's selection as this suite reads it back: its picks, and the one write that sets them and records any model worn.
const pickable = <P extends Record<string, { value: string | undefined }>>(picks: P, worn: unknown[] = []) => ({
    ...picks,
    apply: (action: PickAction): void => {
        if (action.kind === `wearModel`) {
            worn.push(action.pin);
        }
        if (action.kind === `set`) {
            for (const [pick, value] of Object.entries(action.picks)) {
                picks[pick]!.value = value as string | undefined;
            }
        }
    },
});

// The chat tabs agentActions sends through, swappable per test.
const chat = {
    conversations: {
        value: [] as {
            conversationId: string;
            isolated: { value: boolean };
            turn: {
                say: (prompt: string) => void;
                startErrand: (opening: string, compose: (signal: AbortSignal) => Promise<string | undefined>) => Promise<boolean>;
            };
            // Only the errand path touches these, so the tabs the other tests build leave them off.
            selection?: { apply: (action: PickAction) => void; account: { value: string | undefined } };
        }[],
    },
    // Every prompt that reached a conversation: the assertion for "a turn was actually spent".
    enqueued: [] as string[],
    booked: [] as { prompt: string; booking: unknown }[],
    // Every errand turn a conversation opened, by its opening: the row the chat draws before the words exist.
    opened: [] as string[],
};
// A registered tab: `isolated: false` keeps the fleet's draft join from carding it, so the empty roster here leaves
// askAgentToResolve nothing to open. `unsent` is read of every tab regardless of the latch.
const tab = (id: string) => ({
    conversationId: id,
    isolated: { value: false },
    registered: { value: true },
    unsent: { value: false },
    turn: {
        say: (prompt: string) => chat.enqueued.push(prompt),
        // The chat's half of an errand as TurnClient.startErrand keeps it: the turn opens under its opening at once,
        // only a composed prompt is sent, and every send here is one the daemon takes.
        startErrand: async (opening: string, compose: (signal: AbortSignal) => Promise<string | undefined>): Promise<boolean> => {
            chat.opened.push(opening);
            const prompt = await compose(new AbortController().signal);
            if (prompt === undefined) {
                return false;
            }
            chat.enqueued.push(prompt);
            return true;
        },
    },
});

// When the tab being opened has its transcript on screen; held open by the one case about what happens meanwhile.
const painting = { until: undefined as Promise<void> | undefined };
jest.doMock("../conversations/run/useChat-sessions", () => ({ transcriptShown: () => painting.until ?? Promise.resolve() }));

// The daemon clients stay real, the typed one included: the bug under test lived in the gap between agentActions and the
// actual request. Everything else mocked here is what agentActions's other actions need for a browser (device,
// sandbox).
jest.doMock("@intentic/ui", () => ({ useDevice: () => ({ mobile: { value: false } }) }));
jest.doMock("../conversations/run/useChat", () => ({
    // `active` and `releaseDone` are both reached by module-scope watchers in useAgents the moment that module loads.
    useChat: () => ({
        conversations: chat.conversations,
        active: { value: { conversationId: undefined } },
        releaseDone: () => {},
    }),
}));
// The strip the fleet reads at module load; empty so no draft card competes with the registry rows under test.
jest.doMock("../conversations/panel/useChat-strip", () => ({
    chatStrip: { value: { active: undefined, panes: [], tabs: [] } },
    draftsInTransit: { value: [] },
    chatPreviews: { value: {} },
    previewOf: () => undefined,
}));
// The draft startAgent pins and summons, one per test so its pins can be read back. `servingState` is the verdict its
// composer's Send would read (runServing.ts): unset, the opening words go now.
const draftSelection = (servingState?: AccountState) => ({
    ...pickable<{ actsAs: { value: string | undefined }; startIn: { value: string | undefined } }>({ actsAs: { value: undefined }, startIn: { value: undefined } }),
    servingState: { value: servingState },
});
const draft = { value: { conversationId: `c1`, selection: draftSelection() } };
jest.doMock("../conversations/panel/useChat-reveal", () => ({
    // `actsAs` is on the stub since startAgent pins the draft before summoning it, including to `undefined` when
    // pressing Anyone un-pins a role.
    draftConversation: (id?: string) => ({
        ...draft.value,
        ...(id === undefined ? {} : { conversationId: id }),
        turn: {
            say: (prompt: string) => chat.enqueued.push(prompt),
            schedule: (prompt: string, booking: unknown) => chat.booked.push({ prompt, booking }),
        },
    }),
    agentTabOf: () => ({}),
    composingConversation: () => undefined,
}));
// The summons channel is the seam startAgent shows the new tab through; this suite has no second window to receive it,
// so a summoned turn runs here, as summonTurn does in any window drawing the chat.
// Every summons a press made, in order: what the other windows would have heard.
const summoned: Summons[] = [];
jest.doMock("../conversations/run/summon", () => ({
    summonChat: (summons: Summons) => summoned.push(summons),
    summonTurn: (
        conversation: { turn: { say: (prompt: string) => void; schedule: (prompt: string, booking: unknown) => void } },
        prompt: string,
        _files?: unknown,
        booking?: unknown,
    ) => (booking === undefined ? conversation.turn.say(prompt) : conversation.turn.schedule(prompt, booking)),
}));
jest.doMock("../../lib/queryPersistence", () => ({
    queryClient: { invalidateQueries: async () => undefined },
    UNPERSISTED: `unpersisted`,
    // The sandbox client registers how a refused read is told from a failure (client/sandbox/access/accessReason.ts).
    readRefusalsWith: () => undefined,
}));
jest.doMock("../../client/sandbox/useSandbox", () => ({
    useSandbox: () => ({
        active: { value: { token: `connect` } },
        activeSandboxId: { value: `s1` },
        daemonUrl: { value: `https://daemon.test` },
    }),
    sandboxKey: (...parts: unknown[]) => parts,
}));
// The rail's Attention count asks whether the reader runs the sandbox (useAgents-fleet.ts); an owner hears every card.
jest.doMock("../../client/sandbox/access/useAccess", () => ({
    useAccess: () => ({ known: { value: true }, tier: { value: `owner` }, can: () => true, refusal: () => undefined, holds: () => true }),
}));
jest.doMock("../../client/session/sandboxSession", () => ({
    useSandboxSession: () => ({ getSessionToken: async () => ({ token: `session-token`, kind: `session` }) }),
}));

const { askAgentToResolve, landAgent, settleAgentClone, startAgent, startFix } = await import("./agentActions");
const { HeldPress } = await import("../conversations/session/heldPress");
const { adoptSandboxMode } = await import("../../app/useAudience");
const { setProjectScope } = await import("../../app/projectScope");
// The board's own roster, which the errand reads the agent's settings off; written per test, cleared with the tabs.
const { registry } = await import("./useAgents-registry");
const { useAgents } = await import("./useAgents");
const { claim } = await import("./useAgents-provisional");
const { errands } = await import("../conversations/run/errands");

const card = (id: string, over: Partial<AgentSummary> = {}): AgentSummary => ({
    id,
    status: `ready`,
    provider: `claude`,
    harness: `native`,
    updatedAt: 0,
    attention: NO_ATTENTION,
    ...over,
});
// A card refusing to land, as the roster reports one.
const conflicted = (over: Partial<AgentSummary> = {}): AgentSummary => card(`a1`, { status: `conflict`, attention: { ...NO_ATTENTION, conflict: true }, ...over });
const laneOfA1 = (): string[] =>
    Object.entries(useAgents().lanes.value).flatMap(([lane, cards]) => (cards.some((held) => held.id === `a1`) ? [lane] : []));

// Every request fetch was handed, as the Request the daemon would have received.
const sent: Request[] = [];
// Those on one of the agent's routes: opening its card marks it seen besides.
const to = (route: string): Request[] => sent.filter((request) => request.url.endsWith(`/agents/a1/${route}`));
// The daemon, route by route (`METHOD /path`): each answers a body its contract output accepts, since the typed client
// parses every answer; a route not named here is one the daemon does not know.
const stubDaemon = (routes: Readonly<Record<string, unknown>>): void => {
    stubGlobal(`fetch`, (url: string, init?: RequestInit) => {
        const request = new Request(url, init);
        sent.push(request);
        const answer = routes[`${request.method} ${new URL(request.url).pathname}`];
        return Promise.resolve(answer === undefined ? Response.json({ message: `Not Found` }, { status: 404 }) : Response.json(answer));
    });
};

// A land that carried work, as the daemon answers one.
const LANDED = { landed: true, changed: true };

// GET /agents/{id}/conflicts as the daemon would answer it for a refused land; one path a rebase reaches unless told.
const REACHABLE: LandConflict = { repo: `root`, clean: 0, paths: [{ path: `src/app.ts`, reason: `diverged` }] };
const stubConflicts = (...conflicts: readonly LandConflict[]): void => stubDaemon({ [`GET /agents/a1/conflicts`]: { conflicts } });

afterEach(() => {
    sent.length = 0;
    summoned.length = 0;
    chat.conversations.value = [];
    chat.enqueued.length = 0;
    chat.opened.length = 0;
    painting.until = undefined;
    registry.value = [];
    draft.value = { conversationId: `c1`, selection: draftSelection() };
    chat.booked.length = 0;
    setProjectScope(undefined);
    sandboxIs(`idle`);
    unstubAllGlobals();
});

// A missing content-type is invisible from this side and fatal on the daemon's: a string body is labelled text/plain, and
// its oRPC handler drops the `{id}` it took from the path.
it("sends the land body as JSON to the agent's own path", async () => {
    stubDaemon({ [`POST /agents/a1/land`]: LANDED });
    expect(await landAgent(`a1`)).toEqual(LANDED);
    expect(sent[0]?.url).toBe(`https://daemon.test/agents/a1/land`);
    expect(sent[0]?.headers.get(`content-type`)).toBe(`application/json`);
    expect(await sent[0]?.json()).toEqual({ mode: `check`, span: `outstanding`, force: false });
});

// Each is a different request to the daemon: a land into a running turn is refused without `force`, a re-land after a
// discard sees nothing on the default span, and only a reader in plain words gets the documents git ignores.
it.each<[string, [mode?: LandMode, span?: AgentSpan, force?: boolean], SandboxMode, object]>([
    [`a warned land into a running turn`, [`check`, `outstanding`, true], `hands-on`, { mode: `check`, span: `outstanding`, force: true }],
    [`the conflict report's Merge`, [`merge`], `hands-on`, { mode: `merge`, span: `outstanding`, force: false }],
    [`a re-land`, [`check`, `cumulative`], `hands-on`, { mode: `check`, span: `cumulative`, force: false }],
    [`a press made in plain words`, [], `hands-off`, { mode: `check`, span: `outstanding`, force: false, includeDocuments: true }],
])("says in the land body what %s asks for", async (_case, args, audience, body) => {
    stubDaemon({ [`POST /agents/a1/land`]: LANDED });
    adoptSandboxMode(audience);
    try {
        await landAgent(`a1`, ...args);
    } finally {
        adoptSandboxMode(`hands-on`);
    }
    expect(await sent[0]?.json()).toEqual(body);
});

// Accepting the work is the reader's "done with this chat", so a pressed land lets it go in every window; every other case
// leaves work to resolve, settled nothing, a conversation mid-work, or a card this browser cannot vouch for.
it.each([
    [`lets go`, `a land that carried work`, card(`a1`), `check`, LANDED],
    [`keeps`, `a land that moved nothing`, card(`a1`), `check`, { landed: true, changed: false }],
    [`keeps`, `a refused land`, card(`a1`), `check`, { landed: false, changed: false }],
    [`keeps`, `a merge, which leaves conflict markers`, card(`a1`), `merge`, LANDED],
    [`keeps`, `a forced land into a running turn`, card(`a1`, { status: `running` }), `check`, LANDED],
    [`keeps`, `a land beside a waiting question`, card(`a1`, { status: `idle`, attention: { ...NO_ATTENTION, question: true } }), `check`, LANDED],
    [`keeps`, `a land on a card not in the roster`, card(`another`), `check`, LANDED],
] as const)("%s the chat after %s", async (outcome, _case, held, mode, answer) => {
    registry.value = [held];
    stubDaemon({ [`POST /agents/a1/land`]: answer });
    await landAgent(`a1`, mode);
    expect(summoned.filter((summons) => summons.kind === `release`)).toEqual(outcome === `keeps` ? [] : [{ kind: `release`, conversationIds: [`a1`] }]);
});

// Decided against the freshly-read report, not the card, and before a turn is spent on a prompt with nothing in it. The
// refusal still stands, so nothing is re-judged and the card goes back to its own lane.
it.each([
    [`every blocked path is the user's own uncommitted work`, { repo: `root`, clean: 4, paths: [{ path: `src/app.ts`, reason: `workspace` }] }, `Commit them, then apply again`],
    [`the land could not reach a repository`, { repo: `docs`, clean: 0, paths: [] }, `couldn't reach your workspace's copy of docs`],
] as const)("refuses the ask when %s", async (_case, conflict, why) => {
    chat.conversations.value = [tab(`a1`)];
    registry.value = [conflicted()];
    stubConflicts({ ...conflict, paths: [...conflict.paths] });
    expect(await askAgentToResolve(`a1`)).toEqual({ kind: `refused`, why: expect.stringContaining(why) });
    expect(chat.enqueued).toEqual([]);
    expect(to(`land`)).toEqual([]);
    expect(laneOfA1()).toEqual([`attention`]);
});

// A card whose conversation is gone has nothing to send to; inventing one would start a turn on the wrong agent.
it("refuses the ask, reading nothing, when the agent has no conversation left", async () => {
    stubConflicts(REACHABLE);
    expect(await askAgentToResolve(`a1`)).toMatchObject({ kind: `refused` });
    expect(sent).toEqual([]);
});

// The stored refusal holds the card in Attention and only a land retires it (agents-registry.recordLanded), so one whose
// cause has since cleared left the board stuck on a clash that no longer existed. It re-judges, through the one land mode
// that writes to no tree.
it("re-judges when the refusal it was pressed about has evaporated", async () => {
    chat.conversations.value = [tab(`a1`)];
    stubDaemon({ [`GET /agents/a1/conflicts`]: {}, [`POST /agents/a1/land`]: { landed: false, changed: false, held: true } });
    expect(await askAgentToResolve(`a1`)).toMatchObject({ kind: `settled` });
    expect(chat.enqueued).toEqual([]);
    expect(await to(`land`)[0]?.json()).toEqual({ mode: `measure`, span: `outstanding`, force: false });
});

it("sends one prompt with the agent's half as work, and fences off the user's half", async () => {
    chat.conversations.value = [tab(`a1`)];
    stubConflicts(
        { ...REACHABLE, paths: [...REACHABLE.paths, { path: `logo.png`, reason: `binary` }] },
        { repo: `docs`, clean: 0, paths: [{ path: `README.md`, reason: `workspace` }] },
    );
    expect(await askAgentToResolve(`a1`)).toEqual({ kind: `sent` });
    expect(chat.enqueued).toHaveLength(1);
    for (const words of [`src/app.ts`, `logo.png`, `Leave these alone`]) {
        expect(chat.enqueued[0]).toContain(words);
    }
});

// The app composed this turn, so it runs on what this agent's own turns ran on, not on the last pick made in this window:
// that spent against a model nobody chose for it, and with no account named the daemon picks by headroom, which reads an
// account idle BECAUSE it is refusing as the emptiest. An agent that names no account leaves the tab's pick alone.
it.each([
    [`the agent's own model and account`, `the-account-that-ran-it`, `the-account-that-ran-it`],
    [`the tab's account when the agent has none`, undefined, `the-tab-pick`],
])("runs the errand on %s", async (_case, account, expected) => {
    const worn: unknown[] = [];
    const picked = { value: `the-tab-pick` };
    chat.conversations.value = [{ ...tab(`a1`), selection: pickable({ account: picked }, worn) }];
    registry.value = [conflicted({ model: `claude-opus-5`, effort: `xhigh`, thinking: true, account })];
    stubConflicts(REACHABLE);
    expect(await askAgentToResolve(`a1`)).toEqual({ kind: `sent` });
    expect(worn).toEqual([{ provider: `claude`, model: `claude-opus-5`, harness: `native`, effort: `xhigh`, thinking: true }]);
    expect(picked.value).toBe(expected);
});

// The report the prompt is composed from took seconds and sometimes tens of them, and the press used to wait for it before
// anything moved.
it("moves the card to Active and opens the errand on the press, before the report has answered", async () => {
    chat.conversations.value = [tab(`a1`)];
    registry.value = [conflicted()];
    const report = Promise.withResolvers<Response>();
    stubGlobal(`fetch`, async () => (await report.promise).clone());
    const asking = askAgentToResolve(`a1`);
    expect(laneOfA1()).toEqual([`active`]);
    await waitFor(() => expect(chat.opened).toEqual([errands().landConflict.opening]));
    expect(chat.enqueued).toEqual([]);
    report.resolve(Response.json({ conflicts: [REACHABLE] }));
    expect(await asking).toEqual({ kind: `sent` });
    expect(chat.enqueued).toEqual([expect.stringContaining(`src/app.ts`)]);
});

// A Stop pressed on the already-moved card while its chat still paints is the press that counts.
it("never opens the errand, and lets its report read go, when a later press replaced it", async () => {
    chat.conversations.value = [tab(`a1`)];
    registry.value = [conflicted()];
    stubConflicts(REACHABLE);
    const painted = Promise.withResolvers<void>();
    painting.until = painted.promise;
    const asking = askAgentToResolve(`a1`);
    claim(`a1`, undefined, `stop`);
    await waitFor(() => expect(to(`conflicts`)).toHaveLength(1));
    painted.resolve();
    expect(await asking).toEqual({ kind: `dropped` });
    expect(chat.opened).toEqual([]);
    expect(to(`conflicts`)[0]?.signal.aborted).toBe(true);
});

// The daemon folds a clone holding commits only with the count the press showed, and is asked plainly for one with none.
it("settles a clone of its own with the count of commits the press showed", async () => {
    stubDaemon({ [`POST /agents/a1/clones/settle`]: { ok: true } });
    await settleAgentClone(`a1`, `integra`, `fold`, 3);
    await settleAgentClone(`a1`, `integra`, `fold`, 0);
    expect(await Promise.all(sent.map((request) => request.json()))).toEqual([
        { dir: `integra`, action: `fold`, dropCommits: 3 },
        { dir: `integra`, action: `fold` },
    ]);
});

describe(`startAgent`, () => {
    it("opens a fresh agent already running the task it was handed", () => {
        startAgent(`Refactor src/app.ts.`);
        expect(chat.enqueued).toEqual([`Refactor src/app.ts.`]);
    });

    // As the new chat's own Send would: how a run picked on a spent model is scheduled for later.
    it("books the task for the reopen when the model it opens on has no allowance left", () => {
        const reopens = Math.round(Date.now() / 1_000) + 3_600;
        draft.value = { conversationId: `c1`, selection: draftSelection({ kind: `spent`, reopensAt: reopens }) };
        startAgent(`Refactor src/app.ts.`);
        expect(chat.enqueued).toEqual([]);
        expect(chat.booked).toEqual([{ prompt: `Refactor src/app.ts.`, booking: { sendAt: reopens * 1_000, sendAtReopen: true } }]);
    });

    // The prompt goes only once the role exists, or the daemon would answer an unknown role with an ordinary, unfenced chat.
    it("wears the open project's own role, made first if missing", async () => {
        setProjectScope(`web`);
        stubDaemon({ [`GET /personas`]: { roles: [], connected: [] }, [`POST /personas`]: { ok: true } });
        startAgent(`Fix the footer.`);
        expect(draft.value.selection.actsAs.value).toBe(`project-web`);
        expect(draft.value.selection.startIn.value).toBe(`web`);
        expect(chat.enqueued).toEqual([]);
        await waitFor(() => expect(chat.enqueued).toEqual([`Fix the footer.`]));
        const posted = sent.find((request) => request.method === `POST`);
        expect(await posted?.json()).toMatchObject({ id: `project-web`, workspace: { startIn: `web` }, context: { repos: [`web`] } });
    });

    // Nothing can make the card while the sandbox is away, so the words wait in the new agent's box rather than go unfenced.
    it("holds the task in the new agent's box until the sandbox can make the project's role", async () => {
        const box = { box: ref(undefined), draft: ref(``), attachments: ref([]) };
        const held = new HeldPress({ ...box, transcript: { editing: ref() } });
        draft.value = Object.assign({ conversationId: `c1`, selection: draftSelection() }, box, { held });
        setProjectScope(`web`);
        stubDaemon({ [`GET /personas`]: { roles: [], connected: [] }, [`POST /personas`]: { ok: true } });
        sandboxIs(`away`);
        startAgent(`Fix the footer.`);
        expect([box.draft.value, held.standing.value, sent, chat.enqueued]).toEqual([`Fix the footer.`, true, [], []]);

        sandboxIs(`online`);
        await waitFor(() => expect(chat.enqueued).toEqual([`Fix the footer.`]));
        expect(box.draft.value).toBe(``);
        expect(sent.some((request) => request.method === `POST`)).toBe(true);
    });

    it("keeps the role a press named over the project's own", () => {
        setProjectScope(`web`);
        stubDaemon({});
        startAgent(undefined, `maya-support`);
        expect(draft.value.selection.actsAs.value).toBe(`maya-support`);
        expect(sent).toEqual([]);
    });
});

describe(`startFix: one agent per failure`, () => {
    const push: AgentFix = { title: `Push failed in web`, repo: `web`, reason: `rejected: fetch first`, goal: `Get it pushed.`, tree: `own` };
    const id = fixBase(push);

    it(`opens a failure nobody is on under an id the failure names`, () => {
        expect(startFix(push)).toBe(id);
        expect(chat.enqueued).toEqual([fixPrompt(push)]);
        expect(startFix({ ...push, reason: `hook declined` })).not.toBe(id);
    });

    it.each([
        [`opens the agent already on it instead of a second one`, `running`, id, []],
        [`carries on in the attempt that ended with the failure standing`, `idle`, id, [fixNudge(push)]],
        [`starts the next attempt once the last one landed`, `landed`, `${id}_2`, [fixPrompt(push)]],
    ] as const)(`%s`, (_case, status, opened, said) => {
        registry.value = [card(id, { status })];
        chat.conversations.value = [{ ...tab(id), selection: { ...draftSelection(), account: { value: undefined } } }];
        expect(startFix(push)).toBe(opened);
        expect(chat.enqueued).toEqual([...said]);
    });
});
