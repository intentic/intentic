import { waitFor } from "@intentic/testing/bun";
import { CALL, fakeHarness, said, type Watched, watch, type World, world } from "./world.js";

// What a turn asks the reader and what each answer does, over a real harness process: a call, everything from now on, a
// plan, and words said while it works.

const ID = `otter-k7mq`;
let at: World;
afterEach(() => at.dispose());

const procedures = () => at.agents.proceduresFor(at.folder);
const say = async (prompt: string, permissionMode?: `default` | `plan` | `bypassPermissions`) =>
    procedures().agent.run?.({ conversationId: ID, prompt, ...(permissionMode === undefined ? {} : { permissionMode }) }, CALL);
const card = async () => (await procedures().agents.list?.(undefined, CALL))?.agents.find((agent) => agent.id === ID);
const follow = (until?: (watched: Watched) => boolean) => watch(at.agents, at.folder, ID, until);
const asksOf = (watched: Watched) => watched.rows.flatMap((row) => (row.permission === undefined ? [] : [row.permission]));
const pendingIn = (watched: Watched) => asksOf(watched).filter((ask) => ask.status === `pending`);
const modesOf = (watched: Watched) => watched.facts.flatMap((fact) => (fact.kind === `mode` ? [fact.mode] : []));

describe(`a call the agent asks about`, () => {
    it(`says what it is for and what would run, and names its own step`, async () => {
        at = await world();
        await say(`steps`);
        const watched = await follow((now) => pendingIn(now).length > 0);
        expect(asksOf(watched)[0]).toMatchObject({
            toolName: `Bash`,
            title: `Run the tests`,
            program: { text: `npm test`, language: `bash` },
            alwaysLabel: `Don't ask again for npm test commands`,
            call: `s1`,
        });
        expect(asksOf(watched)[0]?.reason).toBeUndefined();
        // The step the card is about, named by its tool and its command rather than the stand-in it opened on.
        expect(watched.rows.flatMap((row) => row.tools ?? [])[0]).toMatchObject({ id: `s1`, name: `Bash`, target: `npm test`, description: `Run the tests` });
    });
});

describe(`the board's card of a running turn`, () => {
    it(`names the step it is on, and carries what it asks so the board can answer it there`, async () => {
        at = await world();
        await say(`steps`);
        const parked = await follow((now) => pendingIn(now).length > 0);
        const waiting = await card();
        expect(waiting).toMatchObject({
            status: `awaiting`,
            attention: { permission: true },
            activity: { tool: `Bash`, target: `npm test` },
            permissionAsk: { ask: `Run the tests`, program: { text: `npm test` } },
        });
        expect(waiting?.permissionAsk?.requestId).toBe(pendingIn(parked)[0]?.requestId);

        await procedures().agent.reply?.({ kind: `permission`, requestId: waiting?.permissionAsk?.requestId ?? ``, decision: `once` }, CALL);
        await follow((now) => asksOf(now).length === 2);
        expect(await card()).toMatchObject({ activity: { tool: `Bash`, target: `git status` }, permissionAsk: { ask: `See what changed` } });

        const ended = follow();
        await procedures().agent.reply?.({ kind: `permission`, requestId: (await card())?.permissionAsk?.requestId ?? ``, decision: `once` }, CALL);
        await ended;
        await waitFor(async () => expect((await card())?.status).toBe(`idle`));
        expect(Object.keys((await card()) ?? {})).not.toContain(`activity`);
    });
});

describe(`yes to everything`, () => {
    it(`said on a card, lets the rest of the turn and the next one run without asking, until it is taken back`, async () => {
        at = await world();
        await say(`steps`);
        const parked = await follow((now) => pendingIn(now).length > 0);
        expect(modesOf(parked)).toEqual([`default`]);
        const ended = follow();
        await procedures().agent.reply?.({ kind: `permission`, requestId: pendingIn(parked)[0]?.requestId ?? ``, decision: `everything` }, CALL);
        const watched = await ended;
        expect(said(watched.rows)).toBe(`steps:allow,allow`);
        // One card: the second call never asked. The window's posture moved with the answer.
        expect(asksOf(watched).map((ask) => ask.status)).toEqual([`everything`]);
        expect(modesOf(watched)).toEqual([`default`, `bypassPermissions`]);
        expect((await card())?.autoApprove).toBe(`own`);

        // A message from a window still showing "ask first" does not take it back: only the reader's own press does.
        await say(`steps which`, `default`);
        const next = await follow();
        expect(asksOf(next)).toEqual([]);
        expect(modesOf(next)).toEqual([`bypassPermissions`]);

        expect((await procedures().agents.autoApprove?.({ ids: [ID], on: false }, CALL))?.agents[0]?.autoApprove).toBeUndefined();
        await say(`which`);
        expect(said((await follow()).rows)).toContain(`mode:default`);
    });

    it(`is kept across the app quitting`, async () => {
        at = await world();
        await say(`which`, `bypassPermissions`);
        expect(said((await follow()).rows)).toContain(`mode:bypassPermissions`);
        at.restarted();
        expect((await card())?.autoApprove).toBe(`own`);
    });

    it(`put on from the board, answers every card already waiting and moves the running agent's own mode`, async () => {
        at = await world();
        await say(`together`);
        await follow((now) => pendingIn(now).length === 2);
        const ended = follow();
        expect((await procedures().agents.autoApprove?.({ ids: [ID, `nobody-here`], on: true }, CALL))?.agents).toHaveLength(1);
        const watched = await ended;
        expect(said(watched.rows)).toBe(`together:allow,allow mode:bypassPermissions`);
        expect(asksOf(watched).map((ask) => ask.status)).toEqual([`everything`, `everything`]);
        expect(await card()).toMatchObject({ status: `idle`, attention: { permission: false } });
    });

    it(`holds for an agent that refuses its own mode for it`, async () => {
        at = await world(fakeHarness(`--no-bypass`));
        await say(`which`, `bypassPermissions`);
        expect(said((await follow()).rows)).toContain(`mode:acceptEdits`);
        await say(`steps`);
        const watched = await follow();
        expect(said(watched.rows)).toBe(`steps:allow,allow`);
        expect(asksOf(watched)).toEqual([]);
    });
});

describe(`a plan`, () => {
    const planIn = (watched: Watched) => watched.rows.find((row) => row.plan !== undefined)?.plan;

    it(`is shown on the plan card, and a yes goes on asking about each step`, async () => {
        at = await world();
        await say(`propose`, `plan`);
        const parked = await follow((now) => planIn(now) !== undefined);
        expect(planIn(parked)).toMatchObject({ status: `pending`, text: expect.stringContaining(`# Add a discount`) });
        expect(await card()).toMatchObject({ status: `awaiting`, attention: { plan: true, permission: false } });
        const ended = follow();
        await procedures().agent.reply?.({ kind: `plan`, requestId: planIn(parked)?.requestId ?? ``, approve: true }, CALL);
        const watched = await ended;
        expect(said(watched.rows)).toBe(`plan:exit-plan-default`);
        expect(planIn(watched)?.status).toBe(`approved`);
        expect(modesOf(watched)).toEqual([`plan`, `default`]);
    });

    it(`sent back with words is planned again from them, and is not a stopped turn`, async () => {
        at = await world();
        await say(`propose`, `plan`);
        const parked = await follow((now) => planIn(now) !== undefined);
        await procedures().agent.reply?.({ kind: `plan`, requestId: planIn(parked)?.requestId ?? ``, approve: false, feedback: `which mode` }, CALL);
        await waitFor(async () => expect((await card())?.turns).toBe(2));
        const page = await procedures().agents.transcript?.({ id: ID }, CALL);
        expect(page?.messages.find((row) => row.plan !== undefined)?.plan?.status).toBe(`rejected`);
        expect(page?.messages.filter((row) => row.role === `user`).map((row) => row.text)).toEqual([`propose`, `which mode`]);
        expect(page?.messages.some((row) => row.role === `notice`)).toBe(false);
        expect(page?.messages.at(-1)?.text).toContain(`mode:plan`);
    });
});

describe(`words said while a turn runs`, () => {
    it(`are said into it where the agent takes them, and drawn in its rows`, async () => {
        at = await world(fakeHarness(`--steers`));
        const started = await say(`listen`);
        await follow((now) => said(now.rows).includes(`listening`));
        const ended = follow();
        expect(await procedures().agent.run?.({ conversationId: ID, prompt: `mind the open port`, messageId: `m-2` }, CALL)).toEqual({ delivered: `steered`, run: started?.run });
        const watched = await ended;
        expect(watched.rows.find((row) => row.messageId === `m-2`)).toMatchObject({ role: `user`, text: `mind the open port` });
        expect(said(watched.rows)).toContain(`heard:mind the open port`);
        expect((await card())?.turns).toBe(1);
    });

    it(`wait for the next turn where it does not, and can be taken back meanwhile`, async () => {
        at = await world();
        const started = await say(`wait`);
        await follow((now) => said(now.rows) === `waiting`);
        expect(await say(`never mind`)).toEqual({ delivered: `queued` });
        const [waiting] = (await card())?.queue?.items ?? [];
        const stale = await Promise.resolve(procedures().agent.queueRemove?.({ conversationId: ID, id: waiting?.id ?? ``, revision: 99 }, CALL)).catch((error: Error) => error.message);
        expect(stale).toBe(`That message changed since you read it.`);
        expect(await procedures().agent.queueRemove?.({ conversationId: ID, id: waiting?.id ?? ``, revision: waiting?.revision ?? 0 }, CALL)).toMatchObject({ items: [] });
        const ended = follow();
        await procedures().agent.stop?.({ conversationId: ID, run: started?.run ?? `` }, CALL);
        await ended;
        await waitFor(async () => expect(await card()).toMatchObject({ status: `stopped`, turns: 1 }));
    });
});
