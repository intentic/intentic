import { STATE_DIR } from "@intentic/constants";
import type { AttachFrame } from "@intentic/sandbox-contract/events/agent-events";
import type { ConversationQueue, MessageReceipt } from "@intentic/sandbox-contract/schemas/agent";
import { deriveTitle } from "@intentic/sandbox-contract/text/title";
import { LAND_CONFLICT_OPENING } from "@intentic/sandbox-contract/events/land-conflict";
import { SANDBOX_ROUTE_NAMES } from "@intentic/sandbox-contract";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { userRow } from "@intentic/sandbox-contract/transcript-fold";
import { unstubbed } from "@intentic/testing";
import { AsyncIteratorClass } from "@orpc/client";
import { stubGlobal, unstubAllGlobals, waitFor } from "@intentic/testing/bun";
import { computed, ref, shallowRef, watch } from "vue";
import { NO_ATTENTION } from "../../agent-status/agentStatus-lanes";
import type { AgentStanding } from "../../agent-status/agentStatus-standing";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import type { SandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";
import { runningTurn } from "../../../testing/runningTurn";
import type { PendingAttachment } from "../../../features/chat/drafts/useChatAttachments";
import type { PickUp } from "../endings/pickUp";
import { reopenBooking, type SendLater } from "../drafts/sendLater";
import type { TurnFailures } from "../endings/turnFailures";
import type { BranchLink, ForkLink, FreshLink, SessionRef, TurnSettings } from "../run/turnRequest";
import type { ChatMessage } from "../transcript/transcript";
import type { ComposerSelection } from "./composerSelection";
import { IDLE } from "./runPhase";
import type { PickAction, Selection } from "./selectionReducer";
import { setDaemonRoutes } from "../../../client/sandbox/useDaemonRoutes";
import { setLocale } from "@intentic/ui/i18n";

// One conversation's runs through their phases (runPhase.ts), and the doors into the daemon's queue they share, against
// a host that is nothing but the refs a run reads and writes and a daemon that is the procedures a run calls. Whole
// conversations against a modelled daemon are conversation.test.ts's.

const run = jest.fn<SandboxRpc["agent"]["run"]>();
const attach = jest.fn<SandboxRpc["agent"]["attach"]>();
const stop = jest.fn<SandboxRpc["agent"]["stop"]>();
const resume = jest.fn<SandboxRpc["agent"]["resume"]>();
const queueResume = jest.fn<SandboxRpc["agent"]["queueResume"]>();
const queueRemove = jest.fn<SandboxRpc["agent"]["queueRemove"]>();
const switchAccount = jest.fn<SandboxRpc["agent"]["switchAccount"]>();
const queueSchedule = jest.fn<SandboxRpc["agent"]["queueSchedule"]>();
const queueContinue = jest.fn<SandboxRpc["agent"]["queueContinue"]>();
jest.doMock("../../../client/sandbox/sandboxRpc", () => ({
    sandboxRpc: fakeSandboxRpc({ agent: { run, attach, stop, resume, queueResume, queueRemove, switchAccount, queueSchedule, queueContinue } }),
}));
// Reading a chat again (useChat-sessions.hydrateOnce), and the open chats it is found among, by the client it holds.
const hydrateOnce = jest.fn();
const openChats = shallowRef<readonly { readonly turn: unknown }[]>([]);
jest.doMock("../run/useChat-sessions", () => ({ hydrateOnce }));
jest.doMock("../tabs/useChat-tabs", () => ({ conversations: openChats }));

const { TurnClient } = await import("./turnClient");
const { TranscriptView } = await import("./transcriptView");

const SETTINGS: TurnSettings = {
    agent: `claude`,
    harness: `native`,
    account: undefined,
    actsAs: undefined,
    startIn: undefined,
    model: `opus`,
    effort: `high`,
    thinking: false,
    fast: false,
};
const FILE = { name: `shot.png`, path: `${STATE_DIR}/a/shot.png` };
const REFUSAL = `The free allowance is spent.`;

// A run the daemon took, as its attach stream carries it: the head naming the run and its rows, then the end.
const attached = (runId: string, startedAt: number, prompt: string): AsyncIteratorClass<AttachFrame, unknown, void> => {
    const rows: TranscriptRow[] = [{ ...userRow(prompt, startedAt, []), run: runId }];
    const frames: AttachFrame[] = [{ kind: `attached`, run: runId, startedAt, seq: 0, rows }, { kind: `end` }];
    return new AsyncIteratorClass<AttachFrame, unknown, void>(
        async () => {
            const frame = frames.shift();
            return frame === undefined ? { done: true, value: undefined } : { done: false, value: frame };
        },
        async () => undefined,
    );
};

// The same stream held open after its head until `closed` resolves: a turn still unwinding after a Stop.
const unwinding = (runId: string, startedAt: number, prompt: string, closed: Promise<void>): AsyncIteratorClass<AttachFrame, unknown, void> => {
    const rows: TranscriptRow[] = [{ ...userRow(prompt, startedAt, []), run: runId }];
    const frames: (() => Promise<AttachFrame>)[] = [async () => ({ kind: `attached`, run: runId, startedAt, seq: 0, rows }), async () => {
        await closed;
        return { kind: `end` };
    }];
    return new AsyncIteratorClass<AttachFrame, unknown, void>(
        async () => {
            const frame = frames.shift();
            return frame === undefined ? { done: true, value: undefined } : { done: false, value: await frame() };
        },
        async () => undefined,
    );
};

// A run another window started, as its attach stream carries it: the head with its rows whole, then the end.
const headOf = (runId: string, rows: readonly TranscriptRow[]): AsyncIteratorClass<AttachFrame, unknown, void> => {
    const frames: AttachFrame[] = [{ kind: `attached`, run: runId, startedAt: 3_000, seq: 0, rows: rows.map((row) => ({ ...row, run: runId })) }, { kind: `end` }];
    return new AsyncIteratorClass<AttachFrame, unknown, void>(
        async () => {
            const frame = frames.shift();
            return frame === undefined ? { done: true, value: undefined } : { done: false, value: frame };
        },
        async () => undefined,
    );
};

// A message waiting in the daemon's queue, as the card shows it.
const WAITING: ConversationQueue = {
    items: [{ id: `m-wait`, text: `and the docs`, voice: `person`, queuedAt: 1_000, revision: 1 }],
    revision: 1,
};

// Every client a test made. Words left waiting keep their outbox's retry timer, which would fire in a later test and send
// them through that test's `run`; emptied after each test, a late flush finds nothing to send.
const clients: InstanceType<typeof TurnClient>[] = [];

// A TurnClient over a conversation that is only its refs: the transcript is a real one, since a run's rows are drawn
// there; the selection and the failure policy answer only what a run asks of them.
const clientOf = (settings: TurnSettings = SETTINGS, selection: Partial<ComposerSelection> = {}) => {
    const error = ref<string | null>(null);
    const session = ref<SessionRef | undefined>();
    const box = ref<string | undefined>();
    const draft = ref(``);
    const attachments = ref<PendingAttachment[]>([]);
    const host = {
        conversationId: `c1`,
        // Drawn over this client, so handed over once both exist.
        get transcript(): InstanceType<typeof TranscriptView> {
            return transcript;
        },
        selection: unstubbed<ComposerSelection>(`selection`, {
            turnSettings: () => settings,
            apply: jest.fn(),
            mode: computed(() => `default` as const),
            provider: computed(() => `claude` as const),
            account: computed(() => undefined),
            harness: computed(() => `native` as const),
            routingPicked: shallowRef(false),
            ...selection,
        }),
        failures: unstubbed<TurnFailures>(`failures`, { cancelProbe: jest.fn(), clear: jest.fn(), armRenewalProbe: jest.fn(), settled: jest.fn(), failedTurn: false }),
        title: ref<string | null>(null),
        isolated: ref(true),
        runner: ref<string | undefined>(),
        box,
        registered: ref(false),
        standing: ref<AgentStanding | undefined>(),
        pendingForkOf: ref<ForkLink | undefined>(),
        pendingFreshOf: ref<FreshLink | undefined>(),
        pendingFromBranch: ref<BranchLink | undefined>(),
        error,
        pickUp: ref<PickUp | undefined>(),
        session,
        agentTerminal: ref<string | undefined>(),
        agentBrowser: ref<string | undefined>(),
        peek: ref(true),
        draft,
        attachments,
        queue: shallowRef<ConversationQueue | undefined>(),
        sendLater: shallowRef<SendLater | undefined>(),
        startFresh: ref(false),
        autoLandDraft: ref<boolean | undefined>(),
        privateDraft: ref<boolean | undefined>(),
    };
    const client = new TurnClient(host);
    clients.push(client);
    const transcript = new TranscriptView(() => undefined, {
        conversationId: `c1`,
        box,
        draft,
        attachments,
        error,
        session,
        turn: client,
        failures: { crashed: ref(false) },
    });
    // Every phase the run moves through, in order, as the sync watcher sees each write.
    const phases: string[] = [];
    watch(
        () => client.phase.value,
        (phase) => void phases.push(phase.kind),
        { flush: `sync` },
    );
    return { client, host, phases };
};

// A client whose turn is live and parked on a permission card: words said now go to the daemon, which holds them.
const parked = () => {
    const made = clientOf();
    const rows: ChatMessage[] = [
        { id: 1, role: `user`, text: `clean the sandbox` },
        { id: 2, role: `assistant`, text: ``, permission: { requestId: `p1`, toolName: `Bash`, status: `pending` } },
    ];
    made.host.transcript.adopt(rows);
    runningTurn(made.client);
    return made;
};

// The receipts the daemon answers sends with.
const answers = (...receipts: MessageReceipt[]): void => {
    for (const receipt of receipts) {
        run.mockImplementationOnce(async () => receipt);
    }
};

beforeEach(() => {
    run.mockImplementation(async () => {
        throw new SandboxHttpError(402, REFUSAL);
    });
    stubGlobal(`requestAnimationFrame`, (callback: FrameRequestCallback): number => {
        callback(0);
        return 0;
    });
    stubGlobal(`cancelAnimationFrame`, () => {});
});

afterEach(() => {
    for (const client of clients.splice(0)) {
        client.outbox.entries.value = [];
    }
    unstubAllGlobals();
    hydrateOnce.mockReset();
    openChats.value = [];
    for (const procedure of [run, attach, stop, resume, queueResume, queueRemove, queueSchedule, queueContinue]) {
        procedure.mockReset();
    }
});

describe(`a run's lifecycle`, () => {
    it(`opens a send, is taken at the daemon's ack, and settles as a run the daemon had`, async () => {
        const { client, host, phases } = clientOf();
        answers({ delivered: `started`, run: `r1` });
        attach.mockImplementation(async () => attached(`r1`, 4_000, `tidy the docs`));
        // Started by this window's own press, on this browser's clock: counted on it, never on the sandbox's.
        const onSandbox: boolean[] = [];
        watch(client.turnOnSandboxClock, (on) => void onSandbox.push(on), { flush: `sync` });

        await client.send(`tidy the docs`, SETTINGS);

        expect(onSandbox).toEqual([]);
        expect(client.turnOnSandboxClock.value).toBe(false);

        expect(phases).toEqual([`sending`, `running`, `idle`]);
        expect(client.phase.value).toEqual({ kind: `idle`, accepted: true });
        expect(client.streaming.value).toBe(false);
        expect(client.turnStartedAt.value).toBeUndefined();
        // Named after its first message, as the daemon's own record names it.
        expect(host.title.value).toBe(deriveTitle(`tidy the docs`));
        expect(host.transcript.messages.value.map((message) => message.text)).toEqual([`tidy the docs`]);
    });

    it(`settles a send the door refused as never taken, with its words back in the composer`, async () => {
        const { client, host, phases } = clientOf();
        host.draft.value = `typed since`;

        await client.send(`tidy the docs`, SETTINGS, [FILE]);

        expect(phases).toEqual([`sending`, `idle`]);
        expect(client.phase.value).toEqual(IDLE);
        expect(host.draft.value).toBe(`tidy the docs\n\ntyped since`);
        expect(host.attachments.value).toEqual([{ id: expect.any(String), name: FILE.name, path: FILE.path, status: `done`, progress: 100 }]);
        expect(host.transcript.messages.value).toEqual([]);
        expect(host.error.value).toBe(`${REFUSAL} Your message is back in the composer.`);
    });

    // The composer's Start fresh belongs to one message: it leaves with the words and comes back with them, so the next
    // message does not leave the session this one opened.
    it(`carries the composer's Start fresh on the one message it was pressed for`, async () => {
        const { client, host } = parked();
        answers({ delivered: `queued` }, { delivered: `queued` });
        host.startFresh.value = true;

        const first = client.say(`carry on with the lexer`);
        const second = client.say(`and its tests`);
        await Promise.all([first, second]);

        expect(run.mock.calls.map(([sent]) => [sent.prompt, sent.startFresh])).toEqual([
            [`carry on with the lexer`, true],
            [`and its tests`, undefined],
        ]);
        expect(host.startFresh.value).toBe(false);
    });

    it(`hands the ask for a fresh session back with the words the door refused`, async () => {
        const { client, host } = clientOf();
        host.startFresh.value = true;

        await client.send(`carry on with the lexer`, SETTINGS);

        expect(run.mock.calls[0]?.[0].startFresh).toBe(true);
        expect(host.draft.value).toBe(`carry on with the lexer`);
        expect(host.startFresh.value).toBe(true);
    });

    // An older sandbox refused a message to a busy conversation in English; the reader gets it in their own language.
    it(`says a refusal it knows in the reader's language, and hands the words back all the same`, async () => {
        run.mockImplementation(async () => {
            throw new SandboxHttpError(409, `a turn is already running for this conversation`);
        });
        const { client, host } = clientOf();
        await setLocale(`pl`);
        try {
            await client.send(`tidy the docs`, SETTINGS);
            expect(host.draft.value).toBe(`tidy the docs`);
            expect(host.error.value).toBe(`W tej rozmowie trwa już tura. Twoja wiadomość wróciła do pola wpisywania.`);
        } finally {
            await setLocale(`en`);
        }
    });

    it(`ends an errand stopped while its words are composed here, sending nothing and arming no way back`, async () => {
        const { client, host, phases } = clientOf();
        const started = client.startErrand(
            `Resolving the conflict`,
            (signal) => new Promise<string>((_, reject) => signal.addEventListener(`abort`, () => reject(new DOMException(`aborted`, `AbortError`)))),
        );
        expect(client.phase.value.kind).toBe(`composing`);

        client.stop();

        expect(await started).toBe(false);
        // The second write is the press marking it ended, in the same frame, before the abort settles it.
        expect(phases).toEqual([`composing`, `composing`, `idle`]);
        expect(run).not.toHaveBeenCalled();
        expect(stop).not.toHaveBeenCalled();
        expect(host.transcript.messages.value).toEqual([]);
        expect(host.pickUp.value).toBeUndefined();
    });

    it(`sends an errand's words once composed, through the same phases as any send`, async () => {
        const { client, phases } = clientOf();
        answers({ delivered: `started`, run: `r2` });
        attach.mockImplementation(async () => attached(`r2`, 5_000, `Resolve the conflict in docs/a.md`));

        expect(await client.startErrand(`Resolving the conflict`, async () => `Resolve the conflict in docs/a.md`)).toBe(true);

        expect(phases.slice(0, 3)).toEqual([`composing`, `sending`, `running`]);
        expect(run.mock.calls[0]?.[0]).toMatchObject({ conversationId: `c1`, prompt: `Resolve the conflict in docs/a.md` });
    });

    // The row it opens names the errand, so it reads as the app's words and not the owner's, whatever the text says later.
    it(`names the errand its composed words are, by the contract's own reader`, async () => {
        const { client } = clientOf();
        answers({ delivered: `started`, run: `r3` });
        const prompt = `${LAND_CONFLICT_OPENING}\n\nroot: docs/a.md`;
        attach.mockImplementation(async () => attached(`r3`, 5_000, prompt));

        expect(await client.startErrand(`Resolving the conflict`, async () => prompt)).toBe(true);

        expect(run.mock.calls[0]?.[0]).toMatchObject({ prompt, errand: `land-conflict` });
    });

    it(`adopts a run the daemon already took, from its own start, and settles it as taken`, async () => {
        const { client, phases } = clientOf();
        const startedAt: (number | undefined)[] = [];
        watch(client.turnStartedAt, (at) => void startedAt.push(at), { flush: `sync` });
        // Its start is the daemon's own stamp: an elapsed count runs on the sandbox's clock, not this browser's.
        const onSandbox: boolean[] = [];
        watch(client.turnOnSandboxClock, (on) => void onSandbox.push(on), { flush: `sync` });
        attach.mockImplementation(async () => attached(`r7`, 9_000, `carry on`));

        expect(await client.reattach()).toBe(true);

        expect(phases).toEqual([`running`, `idle`]);
        expect(startedAt).toEqual([9_000, undefined]);
        expect(onSandbox).toEqual([true, false]);
        expect(client.phase.value).toEqual({ kind: `idle`, accepted: true });
    });

    // A swept peek or a closed tab cuts the stream of a run that goes on: what it drew is not the run's last word.
    it(`names the run it stopped following, and none for a run that ended, when the transcript is mirrored`, async () => {
        const { client, host } = clientOf();
        const persisted: unknown[][] = [];
        host.transcript.persist = (...args: unknown[]) => void persisted.push(args);
        // The fake stream does not hear the abort the way a cut fetch does; it closes right after, as one would.
        const { promise: cut, resolve: closed } = Promise.withResolvers<void>();
        attach.mockImplementation(async () => unwinding(`r7`, 9_000, `carry on`, cut));
        const following = client.reattach();
        await waitFor(() => client.phase.value.kind === `running`);
        client.abort();
        closed();
        await following;
        attach.mockImplementation(async () => attached(`r8`, 9_500, `and then`));
        await client.reattach();

        expect(persisted).toEqual([
            [false, `r7`],
            [false, undefined],
        ]);
    });

    it(`stays idle when the daemon has no run to attach to`, async () => {
        const { client, phases } = clientOf();
        attach.mockImplementation(async () => {
            throw new SandboxHttpError(404, `Nothing is running.`);
        });

        expect(await client.reattach()).toBe(false);

        expect(phases).toEqual([]);
        expect(client.phase.value).toBe(IDLE);
    });

    // Looking for the turn the queue starts next, a head naming the run this window just saw end is not it.
    it(`stands down for a head naming a run it has already seen to its end`, async () => {
        const { client, phases } = clientOf();
        attach.mockImplementation(async () => attached(`r7`, 9_000, `carry on`));

        expect(await client.reattach(`r7`)).toBe(false);

        expect(phases).toEqual([]);
    });

    it(`arms the way back when the reader stops a run the daemon took, and asks the daemon to stop that run`, () => {
        const { client, host } = clientOf();
        stop.mockImplementation(async () => ({ stopped: true }));
        runningTurn(client, 4_000, `r4`);

        client.stop();

        expect(host.pickUp.value).toEqual({ reason: `stopped` });
        expect(stop.mock.calls[0]?.[0]).toEqual({ conversationId: `c1`, run: `r4` });
    });

    // Stopping a parked turn takes its card with it, as the daemon records it: nothing may still offer an answer to it.
    it(`freezes the card a stopped turn was parked on at the press`, () => {
        const { client, host } = parked();
        stop.mockImplementation(async () => ({ stopped: true }));

        client.stop();

        expect(host.transcript.awaitingDecision.value).toBe(false);
        expect(host.transcript.messages.value[1]?.permission?.status).not.toBe(`pending`);
    });

    // The press is the ending, for everyone looking: the turn reads as ended in the frame it was pressed, long before
    // the daemon has unwound it and its stream closes. Words typed meanwhile are the next turn's, never said into the
    // one ending (the daemon would hold them behind the stop), so they wait for it to close and go as a turn of their own.
    it(`reads a stopped turn as ended from the press, and sends words typed after it as the next turn once it closes`, async () => {
        const { client, phases } = clientOf();
        let close: () => void = () => undefined;
        const closed = new Promise<void>((settle) => (close = settle));
        answers({ delivered: `started`, run: `r1` }, { delivered: `started`, run: `r2` });
        attach.mockImplementationOnce(async () => unwinding(`r1`, 4_000, `clean the sandbox`, closed));
        attach.mockImplementation(async () => attached(`r2`, 5_000, `try again`));
        stop.mockImplementation(async () => ({ stopped: true }));
        const first = client.send(`clean the sandbox`, SETTINGS);
        await waitFor(() => expect(client.phase.value.kind).toBe(`running`));

        client.stop();
        expect(client.ending.value).toBe(`stop`);
        expect(client.streaming.value).toBe(true);
        expect(client.generating.value).toBe(false);
        // Pressed again while it unwinds, it asks the daemon nothing more.
        client.stop();
        expect(stop).toHaveBeenCalledTimes(1);

        const next = client.say(`try again`);
        await new Promise((settle) => setTimeout(settle, 0));
        expect(run).toHaveBeenCalledTimes(1);

        close();
        await first;
        await next;
        expect(run.mock.calls.map(([body]) => body.prompt)).toEqual([`clean the sandbox`, `try again`]);
        expect(phases).toEqual([`sending`, `running`, `running`, `idle`, `sending`, `running`, `idle`]);
        expect(client.ending.value).toBeUndefined();
    });

    // A send not yet answered has no run to name, only its message; one the daemon has not made a turn of yet is
    // stopped once the ack names its run, and never by a stop that could land on a turn another window started.
    it(`names the message of a send not yet answered, and its run once the ack brings one`, async () => {
        const { client } = clientOf();
        let ack: ((receipt: MessageReceipt) => void) | undefined;
        run.mockImplementation(() => new Promise((resolve) => (ack = resolve)));
        stop.mockImplementation(async () => ({ stopped: false }));
        attach.mockImplementation(async () => attached(`r5`, 5_000, `tidy the docs`));
        const sending = client.send(`tidy the docs`, SETTINGS);
        await Promise.resolve();

        client.stop();
        await new Promise((settle) => setTimeout(settle, 0));
        ack?.({ delivered: `started`, run: `r5` });
        await sending;

        const messageId = run.mock.calls[0]?.[0].messageId ?? `none sent`;
        expect(messageId).toEqual(expect.any(String));
        expect(stop.mock.calls.map(([body]) => body)).toEqual([
            { conversationId: `c1`, messageId },
            { conversationId: `c1`, run: `r5` },
        ]);
    });

    // A first turn's ack can take a while (its worktree is made first): a Stop pressed before it still leaves a way back
    // once the ack says the daemon took the turn.
    it(`arms the way back for a send stopped before its ack, once the ack says the daemon took it`, async () => {
        const { client, host } = clientOf();
        let ack: ((receipt: MessageReceipt) => void) | undefined;
        run.mockImplementation(() => new Promise((resolve) => (ack = resolve)));
        stop.mockImplementation(async () => ({ stopped: true }));
        attach.mockImplementation(async () => attached(`r6`, 6_000, `explore android`));
        const sending = client.send(`explore android`, SETTINGS);
        await Promise.resolve();

        client.stop();
        expect(host.pickUp.value).toBeUndefined();
        ack?.({ delivered: `started`, run: `r6` });
        await sending;

        expect(host.pickUp.value).toEqual({ reason: `stopped` });
    });

    it(`stops nothing when nothing runs, and arms no way back for a turn the daemon never took`, () => {
        const { client, host } = clientOf();

        client.stop();
        expect(host.pickUp.value).toBeUndefined();

        client.endedByReader(`dismiss`);
        expect(host.pickUp.value).toBeUndefined();
    });

    it(`sees each tool card first once per turn`, () => {
        const { client } = clientOf();

        expect(client.firstSight(`t1`)).toBe(true);
        expect(client.firstSight(`t1`)).toBe(false);
        expect(client.firstSight(`t2`)).toBe(true);
    });

    it(`acknowledges Continue immediately and sends a held turn only once while resume is pending`, async () => {
        const { client, host } = clientOf();
        host.pickUp.value = { reason: `limit`, held: { ran: true } };
        const answer = Promise.withResolvers<{ run: string }>();
        resume.mockImplementationOnce(() => answer.promise);
        attach.mockImplementation(async () => attached(`r-continue`, 4_000, `clean the sandbox`));

        const first = client.continueTurn();
        const second = client.continueTurn();
        expect(client.continuing.value).toBe(true);
        expect(client.streaming.value).toBe(false);
        expect(resume).toHaveBeenCalledTimes(1);

        answer.resolve({ run: `r-continue` });
        await Promise.all([first, second]);
        expect(client.continuing.value).toBe(false);
        expect(resume).toHaveBeenCalledTimes(1);
        expect(run).not.toHaveBeenCalled();
    });

    it(`deduplicates Continue while starting a turn the daemon no longer holds`, async () => {
        const { client, host } = clientOf();
        host.pickUp.value = { reason: `stopped` };
        const answer = Promise.withResolvers<MessageReceipt>();
        run.mockImplementationOnce(() => answer.promise);
        attach.mockImplementation(async () => attached(`r-continue`, 4_000, `clean the sandbox`));

        const first = client.continueTurn();
        const second = client.continueTurn();
        await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
        expect(client.continuing.value).toBe(true);
        answer.resolve({ delivered: `started`, run: `r-continue` });
        await Promise.all([first, second]);
        expect(run).toHaveBeenCalledTimes(1);
        expect(client.continuing.value).toBe(false);
    });

    it(`shows a continuation error and releases the press for a later retry`, async () => {
        const { client, host } = clientOf();
        host.pickUp.value = { reason: `limit`, held: { ran: true } };
        const resuming = jest.spyOn(client, `resumeHeldTurn`).mockRejectedValueOnce(new Error(`Connection lost`));
        await client.continueTurn();
        expect(host.error.value).toBe(`Connection lost`);
        expect(client.continuing.value).toBe(false);

        resuming.mockRestore();
        resume.mockImplementationOnce(async () => ({ run: `r-retry` }));
        attach.mockImplementation(async () => attached(`r-retry`, 4_000, `clean the sandbox`));
        await client.continueTurn();
        expect(resume).toHaveBeenCalledTimes(1);
        expect(client.continuing.value).toBe(false);
        expect(host.error.value).toBeNull();
    });

    for (const status of [400, 403, 500]) {
        it(`keeps a held turn and shows the resume refusal (${status}) without starting another turn`, async () => {
            const { client, host } = clientOf();
            host.pickUp.value = { reason: `stopped`, held: { ran: true } };
            resume.mockRejectedValueOnce(new SandboxHttpError(status, `The held turn could not be resumed.`));

            await client.continueTurn();

            expect(host.error.value).toBe(`The held turn could not be resumed.`);
            expect(host.pickUp.value).toEqual({ reason: `stopped`, held: { ran: true } });
            expect(client.continuing.value).toBe(false);
            expect(run).not.toHaveBeenCalled();
            expect(attach).not.toHaveBeenCalled();
        });
    }

    it(`leaves a kept message held when its resume is refused`, async () => {
        const { client, host } = clientOf();
        resume.mockRejectedValueOnce(new SandboxHttpError(500, `Could not read the held turn.`));

        await client.resendKept({ text: `clean the sandbox`, attachments: [] });

        expect(host.error.value).toBe(`Could not read the held turn.`);
        expect(run).not.toHaveBeenCalled();
        expect(attach).not.toHaveBeenCalled();
    });

    // The composer's account follows the daemon's session (bindSession), so a plain Continue on it names none and keeps
    // the session. One that differs is a pick the daemon has not taken yet (refused while a turn ran), and the press
    // names it, as intent, like a send would.
    it(`presses Continue naming no account on the one the conversation runs on, and a pick that leaves it`, async () => {
        const session: SessionRef = { id: `s-1`, provider: `claude`, account: `acct-now`, harness: `native` };
        resume.mockImplementation(async () => ({ run: `r-press` }));
        attach.mockImplementation(async () => attached(`r-press`, 4_000, `clean the sandbox`));

        const bound = clientOf({ ...SETTINGS, account: `acct-now` });
        bound.host.session.value = session;
        bound.host.pickUp.value = { reason: `limit`, held: { ran: true } };
        expect(await bound.client.resumeHeldTurn()).toBe(true);
        expect(resume.mock.calls.at(-1)?.[0]).toEqual({
            conversationId: `c1`,
            routing: { agent: `claude`, harness: `native`, model: `opus`, effort: `high` },
        });
        expect(bound.host.session.value).toEqual(session);

        const picked = clientOf({ ...SETTINGS, account: `acct-other` });
        picked.host.session.value = session;
        picked.host.pickUp.value = { reason: `limit`, held: { ran: true } };
        expect(await picked.client.resumeHeldTurn({ carry: true })).toBe(true);
        expect(resume.mock.calls.at(-1)?.[0]).toEqual({
            conversationId: `c1`,
            routing: { agent: `claude`, harness: `native`, account: `acct-other`, model: `opus`, effort: `high`, carry: true },
        });
    });

    // A pick on a conversation the daemon holds is a move (switchAccount). A sandbox too old for the route is asked
    // nothing: no request that would 404, and the picker's notice says it needs an update.
    it(`moves a conversation the daemon holds, and asks a sandbox too old for the move nothing`, () => {
        switchAccount.mockReset();
        switchAccount.mockImplementation(async () => ({}));
        const { client, host } = clientOf();
        host.registered.value = true;

        setDaemonRoutes(SANDBOX_ROUTE_NAMES.filter((name) => name !== `agent.switchAccount`));
        client.moveAccount(`acct-other`);
        expect(switchAccount).not.toHaveBeenCalled();

        setDaemonRoutes([...SANDBOX_ROUTE_NAMES]);
        client.moveAccount(`acct-other`);
        expect(switchAccount.mock.calls.map(([input]) => input)).toEqual([{ conversationId: `c1`, account: `acct-other` }]);
        setDaemonRoutes(undefined);
    });

    // A chat held on a spent account, moved to another one from its card, with the moves the window made of it in order.
    const movedChat = () => {
        switchAccount.mockReset();
        const applied: string[] = [];
        const made = clientOf(SETTINGS, { apply: jest.fn((action: PickAction) => void applied.push(action.kind)) });
        watch(made.client.streaming, (live) => void applied.push(live ? `opened` : `closed`), { flush: `sync` });
        made.host.registered.value = true;
        made.host.pickUp.value = { reason: `limit`, held: { ran: true } };
        made.host.session.value = { id: `s-left`, provider: `claude`, account: `acct-spent`, harness: `native` };
        return { ...made, applied };
    };

    // The card stands until the moved turn opens here. On the new account from the press on, it read that account as the
    // one to leave and offered the next one along (2026-12-24).
    it(`takes the account a held turn moved to as its turn opens here, and moves it once however often it is pressed`, async () => {
        const { client, host, applied } = movedChat();
        const answer = Promise.withResolvers<{ run: string }>();
        switchAccount.mockImplementationOnce(() => answer.promise);
        attach.mockImplementation(async () => attached(`r-moved`, 4_000, `clean the sandbox`));

        const first = client.continueOn(`acct-room`, false);
        expect(client.continuing.value).toBe(true);
        expect(await client.continueOn(`acct-third`, false)).toBe(true);
        expect(applied).toEqual([]);
        expect(host.session.value?.id).toBe(`s-left`);

        answer.resolve({ run: `r-moved` });
        expect(await first).toBe(true);
        expect(applied.slice(0, 3)).toEqual([`accountMoved`, `rerun`, `opened`]);
        expect(applied.filter((kind) => kind === `accountMoved`)).toHaveLength(1);
        expect(host.session.value).toBeUndefined();
        expect(client.continuing.value).toBe(false);
        expect(switchAccount.mock.calls.map(([input]) => input)).toEqual([{ conversationId: `c1`, account: `acct-room`, run: true, carry: false }]);
    });

    it(`stays on its account and session when the move is refused, saying why`, async () => {
        const { client, host, applied } = movedChat();
        switchAccount.mockRejectedValueOnce(new SandboxHttpError(409, `A turn is running in that conversation.`));

        expect(await client.continueOn(`acct-room`, false)).toBe(true);
        expect(applied).toEqual([]);
        expect(host.session.value?.id).toBe(`s-left`);
        expect(host.pickUp.value).toEqual({ reason: `limit`, held: { ran: true } });
        expect(host.error.value).toBe(`A turn is running in that conversation.`);
        expect(client.continuing.value).toBe(false);
    });

    // The roster can say the turn runs before the move is answered, and the pane then attaches to it first.
    it(`keeps the session the moved turn opened when another attach drew it before the move was answered`, async () => {
        const { client, host, applied } = movedChat();
        const answer = Promise.withResolvers<{ run: string }>();
        switchAccount.mockImplementationOnce(() => answer.promise);
        const closed = Promise.withResolvers<void>();
        attach.mockImplementation(async () => unwinding(`r-moved`, 4_000, `clean the sandbox`, closed.promise));

        const moving = client.continueOn(`acct-room`, false);
        const seen = client.reattach();
        await waitFor(() => expect(client.streaming.value).toBe(true));
        host.session.value = { id: `s-moved`, provider: `claude`, account: `acct-room`, harness: `native` };
        answer.resolve({ run: `r-moved` });
        await moving;

        expect(applied).toEqual([`opened`, `accountMoved`, `rerun`]);
        expect(host.session.value.id).toBe(`s-moved`);
        closed.resolve();
        await seen;
    });

    // The press goes on the pick-up the pane shows, the card's where it says (useChat-view pickUpView): a window reloaded
    // after the refusal never saw the frame, and its own reading holds nothing, so it carried the session on beside a
    // turn the daemon held, instead of re-running it.
    it(`re-runs the held turn the pane's pick-up names, though this window saw no frame of it`, async () => {
        const { client, host } = clientOf();
        resume.mockImplementation(async () => ({ run: `r-card` }));
        attach.mockImplementation(async () => attached(`r-card`, 4_000, `clean the sandbox`));
        expect(host.pickUp.value).toBeUndefined();

        await client.continueTurn({}, { pickUp: { reason: `limit`, held: { ran: true } } });

        expect(resume.mock.calls.map(([input]) => input.conversationId)).toEqual([`c1`]);
        expect(run).not.toHaveBeenCalled();
    });

    // And the other way: a card saying nothing is held is the word, whatever this window's own reading still holds.
    it(`carries the session on where the pane's pick-up holds nothing, over a hold this window still remembers`, async () => {
        const { client, host } = clientOf();
        host.pickUp.value = { reason: `limit`, held: { ran: true } };
        answers({ delivered: `started`, run: `r-carry` });
        attach.mockImplementation(async () => attached(`r-carry`, 4_000, `clean the sandbox`));

        await client.continueTurn({}, { pickUp: { reason: `stopped` } });

        expect(resume).not.toHaveBeenCalled();
        expect(run).toHaveBeenCalledTimes(1);
        expect(await client.resumeHeldTurn({}, { pickUp: undefined })).toBe(false);
        expect(resume).not.toHaveBeenCalled();
    });

    it(`re-runs nothing the daemon is not holding, and nothing while a turn is live`, async () => {
        const idle = clientOf();
        idle.host.pickUp.value = { reason: `stopped` };
        expect(await idle.client.resumeHeldTurn()).toBe(false);

        const live = parked();
        live.host.pickUp.value = { reason: `outage`, held: { ran: true } };
        expect(await live.client.resumeHeldTurn()).toBe(false);
        expect(resume).not.toHaveBeenCalled();
    });
});

describe(`saying something`, () => {
    it(`hands words said while a turn runs to the daemon, drawing nothing: its steer row or its queue shows them`, async () => {
        const { client, host } = parked();
        answers({ delivered: `queued` }, { delivered: `steered`, run: `run-1` });

        await client.say(`and the docs too`, [FILE]);
        await client.say(`skip the changelog`);

        expect(run.mock.calls.map(([body]) => ({ prompt: body.prompt, attachments: body.attachments }))).toEqual([
            { prompt: `and the docs too`, attachments: [FILE.path] },
            { prompt: `skip the changelog`, attachments: undefined },
        ]);
        expect(host.transcript.messages.value.map((message) => message.text)).toEqual([`clean the sandbox`, ``]);
        expect(host.draft.value).toBe(``);
        expect(host.error.value).toBeNull();
    });

    /* WORDS ON THEIR WAY (sendingWords.ts). On a loaded sandbox the answer to a send into a running turn took seconds, and
       the words were gone from the composer with nothing on screen until the daemon's row came: they stand as sending
       from the press until the queue or the transcript has them under their id. */
    it(`shows words said into a running turn as sending until the daemon's queue lists them`, async () => {
        const { client, host } = parked();
        let answer!: (receipt: MessageReceipt) => void;
        run.mockImplementationOnce(() => new Promise<MessageReceipt>((settle) => (answer = settle)));

        const said = client.say(`and the docs too`, [FILE]);
        expect(client.sending.shown.value.map(({ text, attachments }) => ({ text, attachments }))).toEqual([{ text: `and the docs too`, attachments: [FILE.path] }]);

        await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
        const id = run.mock.calls[0]?.[0].messageId;
        answer({ delivered: `queued` });
        await said;
        // Taken, but nothing here shows it yet: still on its way.
        expect(client.sending.shown.value).toHaveLength(1);

        host.queue.value = { items: [{ id: id!, text: `and the docs too`, voice: `person`, revision: 1, queuedAt: 1 }], revision: 1 };
        expect(client.sending.shown.value).toEqual([]);
        host.queue.value = undefined;
        // Gone for good once seen: the queue letting it go as a turn does not bring it back.
        expect(client.sending.shown.value).toEqual([]);
    });

    it(`shows words steered into a running turn as sending until its row under their id is drawn`, async () => {
        const { client, host } = parked();
        answers({ delivered: `steered`, run: `run-1` });

        await client.say(`skip the changelog`);
        expect(client.sending.shown.value.map(({ text }) => text)).toEqual([`skip the changelog`]);

        const id = run.mock.calls[0]?.[0].messageId;
        host.transcript.adopt([...host.transcript.messages.value, { id: 3, role: `user`, text: `skip the changelog`, messageId: id }]);
        expect(client.sending.shown.value).toEqual([]);
    });

    it(`stops showing words as sending once the door refuses them, handing them back`, async () => {
        const { client, host } = parked();

        await client.say(`and the docs too`);

        expect(client.sending.shown.value).toEqual([]);
        expect(host.draft.value).toBe(`and the docs too`);
    });

    it(`hands words no answer came back for to the outbox's waiting bubble rather than showing them twice`, async () => {
        const { client } = parked();
        run.mockImplementation(async () => {
            throw new TypeError(`Failed to fetch`);
        });

        await client.say(`and the docs too`);

        expect(client.sending.shown.value).toEqual([]);
        expect(client.outbox.entries.value.map(({ text }) => text)).toEqual([`and the docs too`]);
    });

    it(`shows nothing as sending for a send that opens its own turn, whose bubble draws it`, async () => {
        const { client, host } = clientOf();
        answers({ delivered: `queued` });
        attach.mockImplementation(async () => attached(`r-other`, 3_000, `the other window's ask`));

        const said = client.say(`and the docs too`);
        expect(client.sending.shown.value).toEqual([]);
        expect(host.transcript.messages.value.map(({ text }) => text)).toEqual([`and the docs too`]);
        await said;
    });

    // Another window's turn holds the conversation: the words went to the daemon, so the bubble drawn here goes, and
    // this window follows the turn that will carry them.
    it(`drops its own bubble for a send the daemon queued behind another turn, and follows that turn`, async () => {
        const { client, host } = clientOf();
        answers({ delivered: `queued` });
        attach.mockImplementation(async () => attached(`r-other`, 3_000, `the other window's ask`));

        await client.say(`and the docs too`);

        expect(attach).toHaveBeenCalledTimes(1);
        expect(host.transcript.messages.value.map((message) => message.text)).toEqual([`the other window's ask`]);
    });

    // Queued words are the queue's to show, the same in every window: the bubble goes at the answer, nothing is read again.
    it(`asks nothing again for a send the daemon queued`, async () => {
        const { client, host } = clientOf();
        openChats.value = [{ turn: client }];
        answers({ delivered: `queued` });
        attach.mockImplementation(async () => {
            throw new SandboxHttpError(404, `Nothing is running.`);
        });

        await client.say(`and the docs too`);

        expect(host.transcript.messages.value).toEqual([]);
        await new Promise((settle) => setTimeout(settle, 0));
        expect(hydrateOnce).not.toHaveBeenCalled();
    });

    /* WORDS SAID INTO A TURN THIS WINDOW DOES NOT FOLLOW (steeredWords.ts). Regression 2026-10-28 (snug-condor-4nbi):
       the card said running, this chat was idle, the bubble went 83 ms after the press, before this window attached to
       the turn that carried the words, and the person sent them again. */
    it(`keeps words said into another window's turn on screen until attached to it, then draws them as the daemon's row`, async () => {
        const { client, host } = clientOf();
        answers({ delivered: `steered`, run: `r-other` });
        const shownAtAttach: string[][] = [];
        attach.mockImplementation(async () => {
            shownAtAttach.push(host.transcript.messages.value.map((message) => message.text));
            const messageId = run.mock.calls[0]?.[0].messageId;
            return headOf(`r-other`, [userRow(`the other window's ask`, 2_000, []), userRow(`and the docs too`, 3_500, [], messageId)]);
        });

        await client.say(`and the docs too`);

        expect(shownAtAttach).toEqual([[`and the docs too`]]);
        // Drawn once, as the daemon's own row, never beside the bubble.
        expect(host.transcript.messages.value.map((message) => ({ text: message.text, run: message.run }))).toEqual([
            { text: `the other window's ask`, run: `r-other` },
            { text: `and the docs too`, run: `r-other` },
        ]);
        expect(hydrateOnce).not.toHaveBeenCalled();
    });

    it(`keeps them when there is nothing to attach to, reads the chat again, and lets the bubble go for the record's row`, async () => {
        const { client, host } = clientOf();
        openChats.value = [{ turn: {} }, { turn: client }];
        answers({ delivered: `steered`, run: `r-other` });
        attach.mockImplementation(async () => {
            throw new SandboxHttpError(404, `Nothing is running.`);
        });

        await client.say(`and the docs too`);

        expect(host.transcript.messages.value.map((message) => message.text)).toEqual([`and the docs too`]);
        await waitFor(() => expect(hydrateOnce).toHaveBeenCalledTimes(1));
        expect(hydrateOnce.mock.calls[0]?.[0]).toBe(openChats.value[1]);

        // The read brings the record's row for the same message: the words are drawn once, as the record has them.
        const [bubble] = host.transcript.messages.value;
        const messageId = run.mock.calls[0]?.[0].messageId;
        host.transcript.adopt([bubble!, { ...userRow(`and the docs too`, 3_500, [], messageId), id: 9, run: `r-other`, rowId: `row-9` }]);
        await waitFor(() => expect(host.transcript.messages.value.map((message) => message.id)).toEqual([9]));
    });

    it(`keeps them when the sandbox could not be asked whether anything runs`, async () => {
        const { client, host } = clientOf();
        openChats.value = [{ turn: client }];
        answers({ delivered: `steered`, run: `r-other` });
        attach.mockImplementation(async () => {
            throw new TypeError(`Failed to fetch`);
        });

        await client.say(`and the docs too`);

        expect(host.transcript.messages.value.map((message) => message.text)).toEqual([`and the docs too`]);
        await waitFor(() => expect(hydrateOnce).toHaveBeenCalledTimes(1));
    });

    // Words that waited for the sandbox to answer go the same way once it does.
    it(`keeps waited words the sandbox then said into a turn on screen, and reads the chat again`, async () => {
        const { client, host } = clientOf();
        openChats.value = [{ turn: client }];
        run.mockImplementation(async () => {
            throw new TypeError(`Failed to fetch`);
        });
        await client.say(`and the docs too`);
        expect(client.outbox.entries.value).toHaveLength(1);

        run.mockReset();
        answers({ delivered: `steered`, run: `r-other` });
        attach.mockImplementation(async () => {
            throw new SandboxHttpError(404, `Nothing is running.`);
        });
        await client.outbox.flush();

        await waitFor(() => expect(hydrateOnce).toHaveBeenCalledTimes(1));
        expect(host.transcript.messages.value.map(({ text, unsent }) => ({ text, unsent }))).toEqual([{ text: `and the docs too`, unsent: undefined }]);
    });

    // A scheduled send opens no turn: no bubble, no working line, nothing followed. The words are the queue's, drawn at
    // the ack as scheduled, until the daemon's own queue (the same revision) replaces them.
    it(`books a scheduled send into the queue, drawing no turn`, async () => {
        const { client, host } = clientOf();
        host.registered.value = true;
        answers({ delivered: `queued` });
        const at = Date.now() + 60 * 60 * 1_000;

        await client.schedule(`ship it`, { sendAt: at }, [FILE]);

        expect(run.mock.calls.map(([body]) => ({ prompt: body.prompt, sendAt: body.sendAt }))).toEqual([{ prompt: `ship it`, sendAt: at }]);
        expect(attach).not.toHaveBeenCalled();
        expect(client.streaming.value).toBe(false);
        expect(host.transcript.messages.value).toEqual([]);
        expect(host.queue.value).toMatchObject({
            items: [{ text: `ship it`, attachments: [FILE.path], voice: `person`, revision: 1, until: at }],
            revision: 1,
            paused: `scheduled`,
            until: at,
        });
    });

    // A fork's first message booked for later (a picked time, or a spent allowance's reopen) names the fork it opens, so
    // the daemon copies the source's rows when it runs; without it the fork opened blank. The link stays pending, so a
    // message sent now meanwhile still opens the fork (the daemon's copy happens once, whichever runs first).
    it(`names a fork's origin on its booked first message, and keeps it for a send meanwhile`, async () => {
        const { client, host } = clientOf();
        const fork: ForkLink = { conversationId: `source`, keep: 4, files: `now` };
        host.pendingForkOf.value = fork;
        answers({ delivered: `queued` });

        await client.schedule(`carry on from here`, { sendAt: Date.now() + 60_000 });

        expect(run.mock.calls.map(([body]) => body.forkOf)).toEqual([fork]);
        expect(host.pendingForkOf.value).toEqual(fork);
    });

    // A spent allowance's reopen is said as one, so the sandbox keeps the reason with the booking (`reopenOf`); a time the
    // reader chose says nothing of the kind.
    it(`says a booking is a spent allowance's reopen only when it is one`, async () => {
        const { client, host } = clientOf();
        host.registered.value = true;
        answers({ delivered: `queued` });
        const at = Date.now() + 60 * 60 * 1_000;

        await client.schedule(`ship it`, reopenBooking(at));
        await client.schedule(`and the docs`, { sendAt: at });

        expect(run.mock.calls.map(([body]) => body.sendAtReopen)).toEqual([true, undefined]);
    });

    // The booking opens a chat the daemon has no record of yet: it comes back on the board as scheduled, named after its
    // words, with its own answer to whether its work lands by itself; nothing starts here.
    it(`books a message that opens its chat, carrying the chat's own landing answer, drawing no turn`, async () => {
        const { client, host } = clientOf();
        host.autoLandDraft.value = true;
        answers({ delivered: `queued` });

        await client.schedule(`ship it after the auth refactor`, { sendAfter: `brave-otter` });

        expect(run.mock.calls.map(([body]) => ({ sendAt: body.sendAt, sendAfter: body.sendAfter, conversationAutoLand: body.conversationAutoLand }))).toEqual([
            { sendAt: undefined, sendAfter: `brave-otter`, conversationAutoLand: true },
        ]);
        expect(attach).not.toHaveBeenCalled();
        expect(host.title.value).toBe(deriveTitle(`ship it after the auth refactor`));
        expect(host.queue.value).toMatchObject({ items: [{ text: `ship it after the auth refactor`, after: `brave-otter` }], paused: `scheduled`, after: `brave-otter` });
        expect(host.queue.value).not.toHaveProperty(`until`);
        expect(host.queue.value?.items[0]).not.toHaveProperty(`until`);
    });

    // The composer's pill, pressed before the first message (ComposerSealPill): the message that opens the chat carries it.
    it(`carries whether the chat starts private on the message that opens it`, async () => {
        const { client, host } = clientOf();
        host.privateDraft.value = true;
        answers({ delivered: `queued` });

        await client.schedule(`a note only I read`, { sendAfter: `brave-otter` });

        expect(run.mock.calls.map(([body]) => body.private)).toEqual([true]);
    });

    // A sandbox from before bookings could open a chat has nothing to hold one on: it goes the ordinary way, drawn as any send is.
    it(`sends a scheduled message the ordinary way to a sandbox that cannot hold it`, async () => {
        const { client } = clientOf();
        answers({ delivered: `queued` });
        setDaemonRoutes(SANDBOX_ROUTE_NAMES.filter((name) => name !== `agent.queueSchedule`));

        await client.schedule(`ship it`, { sendAt: Date.now() + 60_000 });
        setDaemonRoutes(undefined);

        expect(run.mock.calls.map(([body]) => body.sendAt)).toEqual([undefined]);
    });

    // A queue booked as a whole: what a sandbox older than per-message bookings holds, re-timed whole as it always was.
    it(`re-times what waits through the queue's own door, and follows a turn it let go at once`, async () => {
        const { client, host } = clientOf();
        host.queue.value = { ...WAITING, paused: `scheduled`, until: Date.now() + 60_000 };
        queueSchedule.mockImplementationOnce(async () => ({ ...WAITING, revision: 2, paused: `scheduled` as const, after: `brave-otter` }));

        expect(await client.reschedule({ sendAfter: `brave-otter` })).toBe(true);
        expect(queueSchedule.mock.calls.map(([input]) => input)).toEqual([{ conversationId: `c1`, sendAfter: `brave-otter` }]);
        expect(host.queue.value).toMatchObject({ revision: 2, paused: `scheduled`, after: `brave-otter` });
        expect(attach).not.toHaveBeenCalled();

        // What it waited for had already come: the queue comes back empty and the turn it started is followed.
        queueSchedule.mockImplementationOnce(async () => ({ items: [], revision: 3 }));
        attach.mockImplementation(async () => attached(`r9`, 6_000, `and the docs`));
        expect(await client.reschedule({ sendAt: Date.now() - 1 })).toBe(true);
        expect(attach).toHaveBeenCalledTimes(1);
    });

    // Each message carries its own booking (2026-10-06): the queue once held one, so a second booking re-timed the first.
    // This window's mirror at the ack books the new message alone, as the daemon does, and reads the soonest for the queue.
    it(`books a second scheduled send on its own time, leaving the first on its own`, async () => {
        const { client, host } = clientOf();
        host.registered.value = true;
        answers({ delivered: `queued` }, { delivered: `queued` });
        const soon = Date.now() + 60 * 60 * 1_000;
        const late = soon + 24 * 60 * 60 * 1_000;

        await client.schedule(`do the thing`, { sendAt: soon });
        await client.schedule(`second thing`, { sendAt: late });

        expect(host.queue.value?.items.map(({ text, until }) => ({ text, until }))).toEqual([
            { text: `do the thing`, until: soon },
            { text: `second thing`, until: late },
        ]);
        expect(host.queue.value).toMatchObject({ paused: `scheduled`, until: soon });
    });

    // A sandbox that books each message names them in Change and Send now; an older one would act on the whole queue
    // whatever it was sent, so it is sent no ids, and nothing it did not do is promised.
    it(`names the messages a re-time or a release acts on, only to a sandbox that books each message on its own`, async () => {
        const { client, host } = clientOf();
        const at = Date.now() + 60 * 60 * 1_000;
        const perMessage: ConversationQueue = {
            items: [
                { id: `m-a`, text: `write the guide`, voice: `person`, queuedAt: 1_000, revision: 1, until: at },
                { id: `m-b`, text: `then tag it`, voice: `person`, queuedAt: 1_000, revision: 2, until: at + 1_000 },
            ],
            revision: 2,
            paused: `scheduled`,
            until: at,
        };
        host.queue.value = perMessage;
        queueSchedule.mockImplementation(async () => ({ ...perMessage, revision: 3 }));
        queueResume.mockImplementation(async () => ({}));

        await client.reschedule({ sendAt: at + 5_000 }, [`m-a`]);
        await client.resume([`m-b`]);

        expect(queueSchedule.mock.calls.map(([input]) => input)).toEqual([{ conversationId: `c1`, sendAt: at + 5_000, ids: [`m-a`] }]);
        expect(queueResume.mock.calls.map(([input]) => input.ids)).toEqual([[`m-b`]]);

        queueSchedule.mockClear();
        queueResume.mockClear();
        const legacy: ConversationQueue = { ...WAITING, paused: `scheduled`, until: at };
        host.queue.value = legacy;
        queueSchedule.mockImplementation(async () => ({ ...legacy, revision: 2, until: at + 5_000 }));
        await client.reschedule({ sendAt: at + 5_000 }, [`m-wait`]);
        await client.resume([`m-wait`]);

        expect(queueSchedule.mock.calls.map(([input]) => input)).toEqual([{ conversationId: `c1`, sendAt: at + 5_000 }]);
        expect(queueResume.mock.calls.map(([input]) => Object.keys(input).toSorted())).toEqual([[`conversationId`, `routing`]]);
    });

    // Resume answers a Stop or a refusal: what it held goes, and a message booked for later stays on its time.
    it(`lets a stop's hold go without the bookings beside it, naming only the messages it held`, async () => {
        const { client, host } = clientOf();
        const at = Date.now() + 60 * 60 * 1_000;
        host.queue.value = {
            items: [
                { id: `m-held`, text: `and the docs`, voice: `person`, queuedAt: 1_000, revision: 1 },
                { id: `m-later`, text: `then tag it`, voice: `person`, queuedAt: 1_000, revision: 2, until: at },
            ],
            revision: 3,
            paused: `stopped`,
        };
        queueResume.mockImplementation(async () => ({}));

        await client.resume();

        expect(queueResume.mock.calls.map(([input]) => input.ids)).toEqual([[`m-held`]]);
    });

    // A Send now the sandbox held used to change nothing on screen; the reason it answers with is said.
    it(`says why a press let nothing go, and clears it on the next press`, async () => {
        const { client, host } = clientOf();
        host.queue.value = WAITING;
        const reason = `the queue is still paused (stopped)`;
        queueResume.mockImplementation(async () => ({ reason }));

        await client.resume();
        expect(host.error.value).toBe(reason);

        queueResume.mockImplementation(async () => ({}));
        await client.resume();
        expect(host.error.value).toBeNull();
    });

    it(`sends a nudge behind a waiting nudge nowhere, and anything else as ever`, async () => {
        const { client, host } = parked();
        host.queue.value = { items: [{ id: `m-go`, text: `Continue`, voice: `person`, queuedAt: 1_000, revision: 1 }], revision: 1 };
        answers({ delivered: `queued` }, { delivered: `queued` });

        await client.say(`continue.`);
        await client.say(`Continue`, [FILE]);
        await client.say(`and the docs too`);

        expect(run.mock.calls.map(([body]) => body.prompt)).toEqual([`Continue`, `and the docs too`]);
    });

    it(`lets a held queue go when the nudge it holds is pressed again, rather than saying it twice`, async () => {
        const { client, host } = clientOf();
        host.queue.value = {
            items: [{ id: `m-go`, text: `Continue`, voice: `person`, queuedAt: 1_000, revision: 1 }],
            revision: 2,
            paused: `refused`,
        };
        queueResume.mockImplementation(async () => ({ run: `r8` }));
        attach.mockImplementation(async () => attached(`r8`, 5_000, `Continue`));

        await client.say(`Continue`);

        expect(run).not.toHaveBeenCalled();
        expect(queueResume).toHaveBeenCalledTimes(1);
        expect(attach).toHaveBeenCalledTimes(1);
    });

    // A busy sandbox's roster frames can lag the turn's own stream by many seconds. The press's answer says what the queue
    // left, so this window never draws the message it just sent as still held beneath the turn that is running it.
    it(`takes the queue the press left from its answer, not from a roster that has not caught up`, async () => {
        const { client, host } = clientOf();
        host.queue.value = {
            items: [{ id: `m-held`, text: `look at this`, voice: `person`, queuedAt: 1_000, revision: 1 }],
            revision: 2,
            paused: `refused`,
        };
        queueResume.mockImplementation(async () => ({ run: `r10`, queue: { items: [], revision: 4 } }));
        attach.mockImplementation(async () => attached(`r10`, 7_000, `look at this`));

        await client.resume();

        expect(host.queue.value).toEqual({ items: [], revision: 4 });
    });

    it(`lets the held queue go when nothing is typed, on the pick the composer holds now`, async () => {
        const { client, host } = clientOf();
        host.error.value = `The credential was revoked.`;
        queueResume.mockImplementation(async () => ({ run: `r9` }));
        attach.mockImplementation(async () => attached(`r9`, 6_000, `send me later`));

        await client.say(``);

        expect(queueResume.mock.calls).toEqual([
            [
                { conversationId: `c1`, routing: { agent: `claude`, harness: `native`, model: `opus`, effort: `high` } },
                { context: { at: undefined } },
            ],
        ]);
        expect(host.error.value).toBeNull();
        // The turn the queue started is followed here.
        expect(attach).toHaveBeenCalledTimes(1);
        expect(run).not.toHaveBeenCalled();
    });

    it(`tries a send nobody answered again under the same id, which the daemon answers rather than delivering twice`, async () => {
        const { client } = clientOf();
        run.mockImplementationOnce(async () => {
            throw new TypeError(`Failed to fetch`);
        });
        answers({ delivered: `started`, run: `r3`, duplicate: true });
        attach.mockImplementation(async () => attached(`r3`, 7_000, `tidy the docs`));

        await client.say(`tidy the docs`);

        const [first, second] = run.mock.calls.map(([body]) => body.messageId);
        expect(first).toEqual(expect.any(String));
        expect(second).toBe(first);
        expect(attach).toHaveBeenCalledTimes(1);
    });

    // A daemon that took the words after all while no answer came back recognises them when they are sent again unchanged.
    it(`keeps words no answer came back for waiting under the id they went out with, and sends them again under it`, async () => {
        const { client, host } = clientOf();
        run.mockImplementation(async () => {
            throw new TypeError(`Failed to fetch`);
        });

        await client.say(`tidy the docs`);
        // Nothing is the person's to redo: no error line and no words handed back, only the bubble, waiting.
        expect(host.draft.value).toBe(``);
        expect(host.error.value).toBeNull();
        expect(client.outbox.entries.value.map(({ text }) => text)).toEqual([`tidy the docs`]);
        expect(host.transcript.messages.value.map(({ role, text, unsent }) => ({ role, text, unsent }))).toEqual([{ role: `user`, text: `tidy the docs`, unsent: true }]);
        const sentAs = run.mock.calls.map(([body]) => body.messageId);
        expect(sentAs).toEqual([sentAs[0], sentAs[0], sentAs[0]]);

        // Words written meanwhile go behind them, never ahead.
        await client.say(`and the changelog`);
        expect(client.outbox.entries.value.map(({ text }) => text)).toEqual([`tidy the docs`, `and the changelog`]);

        run.mockReset();
        answers({ delivered: `queued` }, { delivered: `queued` });
        await client.outbox.flush();

        expect(run.mock.calls.map(([body]) => body.prompt)).toEqual([`tidy the docs`, `and the changelog`]);
        expect(run.mock.calls[0]?.[0].messageId).toBe(sentAs[0]);
        expect(client.outbox.entries.value).toEqual([]);
        // Queued at the daemon: its own queue shows them now, so the waiting bubbles go.
        expect(host.transcript.messages.value.filter(({ unsent }) => unsent === true)).toEqual([]);
    });
});

// A hand pick of an account is this window's until a turn runs on it: the daemon refuses to move a conversation a turn
// holds (one parked on a card included), and every press after the pick has to name it until one of them runs there.
describe(`an account picked by hand`, () => {
    const PICKED: TurnSettings = { ...SETTINGS, account: `acct-b`, accountPicked: true };
    const ON_A: SessionRef = { id: `s-1`, provider: `claude`, account: `acct-a`, harness: `native` };
    // A client over a selection whose picks it records, and what it told that selection about the pick: that a turn
    // naming it ran.
    const pickedClient = (settings: TurnSettings, selection: Partial<ComposerSelection> = {}) => {
        const apply = jest.fn<(action: PickAction) => void>();
        const made = clientOf(settings, { apply, ...selection });
        const taken = (): PickAction[] => apply.mock.calls.map(([action]) => action).filter((action) => action.kind === `accountTaken`);
        return { ...made, taken };
    };

    // Words queued behind a card go into the parked turn once it is answered, on that turn's account: nothing ran there.
    it(`is spent by a turn that starts naming it, never by words that only wait behind another`, async () => {
        const queued = pickedClient(PICKED);
        answers({ delivered: `queued` });
        attach.mockImplementation(async () => attached(`r-other`, 3_000, `the parked ask`));
        await queued.client.say(`and the docs too`);
        expect(run.mock.calls.at(-1)?.[0].account).toBe(`acct-b`);
        expect(queued.taken()).toEqual([]);

        const started = pickedClient(PICKED);
        answers({ delivered: `started`, run: `r1` });
        attach.mockImplementation(async () => attached(`r1`, 4_000, `tidy the docs`));
        await started.client.say(`tidy the docs`);
        expect(started.taken()).toEqual([{ kind: `accountTaken`, account: `acct-b` }]);
    });

    // A kept turn re-runs on the account it was started on, which wins over a move (turn-resume.ts), so the press names
    // the pick, as Continue does for a held turn. Without one, it runs as it was started.
    it(`sends a kept turn again on a pick no turn has run on, and as it was started otherwise`, async () => {
        resume.mockImplementation(async () => ({ run: `r-kept` }));
        attach.mockImplementation(async () => attached(`r-kept`, 4_000, `fix the pipeline`));

        const picked = pickedClient(PICKED);
        picked.host.session.value = ON_A;
        await picked.client.resendKept({ text: `fix the pipeline`, attachments: [] });
        // Said as a hand pick, so the daemon sends it there even onto an account its records call spent.
        expect(resume.mock.calls.at(-1)?.[0]).toEqual({
            conversationId: `c1`,
            routing: { agent: `claude`, harness: `native`, account: `acct-b`, accountPicked: true, model: `opus`, effort: `high` },
        });
        expect(picked.taken()).toEqual([{ kind: `accountTaken`, account: `acct-b` }]);

        const unpicked = clientOf({ ...SETTINGS, account: `acct-a` });
        unpicked.host.session.value = ON_A;
        await unpicked.client.resendKept({ text: `fix the pipeline`, attachments: [] });
        expect(resume.mock.calls.at(-1)?.[0]).toEqual({ conversationId: `c1` });
        expect(run).not.toHaveBeenCalled();
    });

    it(`sends a kept turn again on a model and effort picked by hand on the same account`, async () => {
        resume.mockImplementation(async () => ({ run: `r-picked` }));
        attach.mockImplementation(async () => attached(`r-picked`, 4_000, `fix the pipeline`));
        const { client, host } = clientOf({ ...SETTINGS, account: `acct-a`, model: `sonnet`, effort: `low` }, { routingPicked: shallowRef(true) });
        host.session.value = ON_A;

        await client.resendKept({ text: `fix the pipeline`, attachments: [] });

        expect(resume.mock.calls.at(-1)?.[0]).toEqual({
            conversationId: `c1`,
            routing: { agent: `claude`, harness: `native`, model: `sonnet`, effort: `low` },
        });
        expect(run).not.toHaveBeenCalled();
    });

    // A re-run another press already started (409) went out on that press's routing, not this one's.
    it(`is not spent by a Continue whose held turn somebody else already re-ran`, async () => {
        resume.mockImplementation(async () => {
            throw new SandboxHttpError(409, `a turn is already running in that conversation`);
        });
        attach.mockImplementation(async () => attached(`r-theirs`, 4_000, `clean the sandbox`));
        const { client, host, taken } = pickedClient(PICKED);
        host.pickUp.value = { reason: `limit`, held: { ran: true } };

        expect(await client.resumeHeldTurn()).toBe(true);
        expect(taken()).toEqual([]);
    });

    // Refused while a card held the conversation, the move is asked again as that turn settles, so what the daemon does
    // by itself from then on (a booked re-run, a wake) goes to the pick too, not only this window's presses.
    it(`asks the daemon again for a move it refused while a turn held the conversation, once that turn settles`, async () => {
        switchAccount.mockReset();
        switchAccount.mockImplementationOnce(async () => {
            throw new SandboxHttpError(409, `a turn is running in that conversation: move it once the turn ends`);
        });
        switchAccount.mockImplementation(async () => ({}));
        const { client, host } = clientOf(PICKED, {
            state: shallowRef({ accountPicked: true } as Selection),
            account: computed(() => `acct-b`),
        });
        host.registered.value = true;

        client.moveAccount(`acct-b`);
        await waitFor(() => expect(switchAccount).toHaveBeenCalledTimes(1));
        await new Promise((settled) => setTimeout(settled, 0));
        attach.mockImplementation(async () => attached(`r-parked`, 4_000, `clean the sandbox`));
        await client.reattach();

        expect(switchAccount.mock.calls.map(([input]) => input)).toEqual([
            { conversationId: `c1`, account: `acct-b` },
            { conversationId: `c1`, account: `acct-b` },
        ]);
        // Taken the second time: the settle after asks nothing more.
        attach.mockImplementation(async () => attached(`r-next`, 5_000, `and then`));
        await client.reattach();
        expect(switchAccount).toHaveBeenCalledTimes(2);
    });
});

describe(`the queue's doors`, () => {
    // "Continue at 03:01" is read off the pick the composer holds: a chat moved off a key whose credit ran out onto a
    // spent Claude sign-in waits for that sign-in's reopen. Booked on the daemon's record instead, it waited for the
    // sign-in and would have gone on the spent key (2026-11-07): the booking names the pick, as a press now does.
    it(`books a Continue on the pick the composer holds, the account it picked named`, async () => {
        const picked: TurnSettings = { ...SETTINGS, agent: `claude`, account: `acct-1`, accountPicked: true };
        const { client } = clientOf(picked);
        const at = Date.now() + 60 * 60 * 1000;
        queueContinue.mockImplementation(async () => ({ items: [{ id: `c-1`, text: ``, voice: `person`, queuedAt: 1_000, revision: 1, continues: true, until: at }], revision: 1 }));

        expect(await client.scheduleContinue(reopenBooking(at))).toBe(true);
        expect(queueContinue.mock.calls[0]?.[0]).toMatchObject({
            conversationId: `c1`,
            sendAt: at,
            sendAtReopen: true,
            routing: { agent: `claude`, harness: `native`, model: `opus`, effort: `high`, account: `acct-1` },
        });
    });

    it(`takes a waiting message out as this window read it, and keeps the queue the daemon answered with`, async () => {
        const { client, host } = clientOf();
        host.queue.value = WAITING;
        const [waiting] = WAITING.items;
        queueRemove.mockImplementation(async () => ({ items: [], revision: 3 }));

        expect(await client.unqueue(waiting!)).toBe(true);
        expect(queueRemove.mock.calls[0]?.[0]).toEqual({ conversationId: `c1`, id: `m-wait`, revision: 1 });
        expect(host.queue.value).toEqual({ items: [], revision: 3 });
    });

    // Edit is the inverse of the press that sent it: the words were the person's, so they come back to the box
    // they were written in rather than vanishing, ahead of whatever was typed since, with their files.
    it(`puts a person's words and files back into the composer, ahead of what was typed since`, async () => {
        const { client, host } = clientOf();
        const message = { id: `m-wait`, text: `and the docs`, attachments: [FILE.path], voice: `person` as const, queuedAt: 1_000, revision: 1 };
        host.queue.value = { items: [message], revision: 1 };
        host.draft.value = `also the readme`;
        host.attachments.value = [{ id: `own`, name: `own.png`, path: `own.png`, status: `done`, progress: 100 }];
        queueRemove.mockImplementation(async () => ({ items: [], revision: 2 }));

        expect(await client.unqueue(message)).toBe(true);
        expect(host.draft.value).toBe(`and the docs\n\nalso the readme`);
        expect(host.attachments.value.map((chip) => [chip.name, chip.path, chip.status])).toEqual([
            [`shot.png`, FILE.path, `done`],
            [`own.png`, `own.png`, `done`],
        ]);
        // Nothing waited by a booking, so nothing is booked for the box.
        expect(host.sendLater.value).toBeUndefined();
    });

    it(`leaves the box alone for words nobody here wrote`, async () => {
        const { client, host } = clientOf();
        const message = { id: `m-agent`, text: `the build passes`, voice: `agent` as const, queuedAt: 1_000, revision: 1 };
        host.queue.value = { items: [message], revision: 1 };
        queueRemove.mockImplementation(async () => ({ items: [], revision: 2 }));

        expect(await client.unqueue(message)).toBe(true);
        expect(host.draft.value).toBe(``);
    });

    // A scheduled message taken back to fix a word must not go out NOW at the next Enter: the box gets its booking back,
    // so pressing again books it as it was. A box already holding something of its own keeps its own say.
    it(`gives an empty box the booking the message waited by, and a box with words of its own none`, async () => {
        const at = Date.now() + 60 * 60 * 1000;
        const booked = { id: `m-at`, text: `write the guide`, voice: `person` as const, queuedAt: 1_000, revision: 1, until: at };
        queueRemove.mockImplementation(async () => ({ items: [], revision: 2 }));

        const empty = clientOf();
        empty.host.queue.value = { items: [booked], revision: 1, paused: `scheduled`, until: at };
        expect(await empty.client.unqueue(booked)).toBe(true);
        expect(empty.host.draft.value).toBe(`write the guide`);
        expect(empty.host.sendLater.value).toEqual({ kind: `at`, at });

        const typing = clientOf();
        typing.host.queue.value = { items: [booked], revision: 1, paused: `scheduled`, until: at };
        typing.host.draft.value = `now, please`;
        expect(await typing.client.unqueue(booked)).toBe(true);
        expect(typing.host.draft.value).toBe(`write the guide\n\nnow, please`);
        expect(typing.host.sendLater.value).toBeUndefined();
    });

    // The message was all the conversation ever held, so the sandbox let the conversation go with it: this chat is a
    // new one again, with the words in its box, rather than a card named after a message that is nowhere in it.
    it(`makes the chat a new one again when the conversation went with the message that opened it`, async () => {
        const { client, host } = clientOf();
        const at = Date.now() + 60 * 60 * 1000;
        const opening = { id: `m-open`, text: `analyse the transcripts`, voice: `person` as const, queuedAt: 1_000, revision: 1, until: at };
        host.queue.value = { items: [opening], revision: 1, paused: `scheduled`, until: at };
        host.registered.value = true;
        host.title.value = `Analyse the transcripts`;
        host.standing.value = { status: `idle`, attention: NO_ATTENTION };
        queueRemove.mockImplementation(async () => ({ items: [], revision: 2, unopened: true }));

        expect(await client.unqueue(opening)).toBe(true);
        expect(host.draft.value).toBe(`analyse the transcripts`);
        expect(host.sendLater.value).toEqual({ kind: `at`, at });
        expect(host.registered.value).toBe(false);
        expect(host.title.value).toBeNull();
        expect(host.standing.value).toBeUndefined();
        // The conversation it opens next counts its queue afresh, which a kept revision would read as older.
        expect(host.queue.value).toBeUndefined();
        // Still leaving until the roster stops listing the old conversation (latchRegistered), or this chat sends again.
        expect(client.takingBack.value).toBe(`m-open`);
    });

    // Forgetting the conversation a message opened takes the sandbox seconds before it answers; the words are in the
    // box and out of the chat's queue from the press, not from the answer.
    it(`puts the words back and takes the message out of line at the press, before the sandbox answers`, async () => {
        const { client, host } = clientOf();
        const at = Date.now() + 60 * 60 * 1000;
        const opening = { id: `m-open`, text: `analyse the transcripts`, voice: `person` as const, queuedAt: 1_000, revision: 1, until: at };
        host.queue.value = { items: [opening], revision: 1, paused: `scheduled`, until: at };
        host.registered.value = true;
        let answer: (left: { items: never[]; revision: number; unopened?: true }) => void = () => {};
        queueRemove.mockImplementation(() => new Promise((resolve) => (answer = resolve)));

        const taking = client.unqueue(opening);
        expect(host.draft.value).toBe(`analyse the transcripts`);
        expect(host.sendLater.value).toEqual({ kind: `at`, at });
        expect(client.takingBack.value).toBe(`m-open`);

        answer({ items: [], revision: 2 });
        expect(await taking).toBe(true);
        // The conversation stayed (it had more than the message), so nothing is leaving.
        expect(client.takingBack.value).toBeUndefined();
        expect(host.registered.value).toBe(true);
    });

    // A refused take-back puts back what the press moved, unless the person has already made the words their own: then
    // they stay, under the error line, rather than vanish from under the caret.
    it(`puts the box back as it was when the take-back is refused, unless the words were already changed`, async () => {
        const message = { id: `m-wait`, text: `and the docs`, voice: `person` as const, queuedAt: 1_000, revision: 1 };
        const untouched = clientOf();
        untouched.host.queue.value = { items: [message], revision: 1 };
        untouched.host.draft.value = `also the readme`;
        queueRemove.mockImplementationOnce(async () => {
            throw new SandboxHttpError(412, `Changed since.`);
        });
        expect(await untouched.client.unqueue(message)).toBe(false);
        expect(untouched.host.draft.value).toBe(`also the readme`);
        expect(untouched.client.takingBack.value).toBeUndefined();

        const edited = clientOf();
        edited.host.queue.value = { items: [message], revision: 1 };
        let refuse: (error: Error) => void = () => {};
        queueRemove.mockImplementationOnce(() => new Promise((_, reject) => (refuse = reject)));
        const taking = edited.client.unqueue(message);
        edited.host.draft.value = `and the docs, briefly`;
        refuse(new SandboxHttpError(404, `Gone.`));
        expect(await taking).toBe(false);
        expect(edited.host.draft.value).toBe(`and the docs, briefly`);
    });

    it(`says a change against an older copy was refused, and one to a message already gone`, async () => {
        const { client, host } = clientOf();
        host.queue.value = WAITING;
        const [waiting] = WAITING.items;
        queueRemove.mockImplementationOnce(async () => {
            throw new SandboxHttpError(412, `Changed since.`);
        });
        queueRemove.mockImplementationOnce(async () => {
            throw new SandboxHttpError(404, `Gone.`);
        });

        expect(await client.unqueue(waiting!)).toBe(false);
        expect(host.error.value).toBe(`That waiting message was changed in another window since you saw it: look again before changing it.`);
        expect(await client.unqueue(waiting!)).toBe(false);
        expect(host.error.value).toBe(`That message is no longer waiting: it has gone out, or somebody took it back.`);
        expect(host.queue.value).toBe(WAITING);
    });
});
