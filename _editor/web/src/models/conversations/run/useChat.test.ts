import { resetSandboxScope } from "@intentic/extension-api";
import { STATE_DIR } from "@intentic/constants";
import { loopsOf } from "@intentic/sandbox-contract/models/agent-catalog";
import type { AttachFrame } from "@intentic/sandbox-contract/events/agent-events";
import { sandboxRouteName } from "@intentic/sandbox-contract";
import { nextTick, ref, toRaw, watch } from "vue";
import { waitFor, stubGlobal, unstubAllGlobals, advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import type { SandboxCallContext } from "../../../client/sandbox/sandboxRpc";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { chatRun } from "./chatRun";
import { runningTurn } from "../../../testing/runningTurn";

// How a call was aimed and paced, as the typed client hands it to a procedure.
interface CallOptions {
    readonly signal?: AbortSignal;
    readonly context?: SandboxCallContext;
}

// The daemon as this suite models it: one handler over each procedure's route name, handed exactly the arguments the
// call was made with. Its default is the connection reads below; a test driving a turn or a transcript answers those
// procedures itself (daemonAnswers).
const daemon = jest.fn<(procedure: string, input?: unknown, options?: CallOptions) => Promise<unknown>>();
// Each procedure the chat calls, served by the model above; the answer is the model's to shape, so the client's own
// answer type is waived here and nowhere else.
const procedureOf =
    (name: string) =>
    (...call: [input?: unknown, options?: CallOptions]): never =>
        daemon(name, ...call) as never;
jest.doMock("../../../client/sandbox/sandboxRpc", () => ({
    sandboxRpc: fakeSandboxRpc({
        accounts: {
            accounts: procedureOf(`accounts.accounts`),
            start: procedureOf(`accounts.start`),
            complete: procedureOf(`accounts.complete`),
            cancel: procedureOf(`accounts.cancel`),
            status: procedureOf(`accounts.status`),
            rename: procedureOf(`accounts.rename`),
            disconnect: procedureOf(`accounts.disconnect`),
        },
        translator: {
            accounts: procedureOf(`translator.accounts`),
            connect: procedureOf(`translator.connect`),
            status: procedureOf(`translator.status`),
            complete: procedureOf(`translator.complete`),
            disconnect: procedureOf(`translator.disconnect`),
        },
        usage: { refreshPlanLimits: procedureOf(`usage.refreshPlanLimits`) },
        system: { usage: procedureOf(`system.usage`) },
        agent: {
            refusals: procedureOf(`agent.refusals`),
            commands: procedureOf(`agent.commands`),
            run: procedureOf(`agent.run`),
            attach: procedureOf(`agent.attach`),
            reply: procedureOf(`agent.reply`),
            stop: procedureOf(`agent.stop`),
            resume: procedureOf(`agent.resume`),
            queueResume: procedureOf(`agent.queueResume`),
            switchAccount: procedureOf(`agent.switchAccount`),
        },
        providers: { list: procedureOf(`providers.list`), models: procedureOf(`providers.models`) },
        endpoints: { models: procedureOf(`endpoints.models`) },
        sessions: { list: procedureOf(`sessions.list`), get: procedureOf(`sessions.get`) },
        agents: { transcript: procedureOf(`agents.transcript`) },
    }),
}));
// A refusal, in the daemon's words: the status's own fallback when it said none.
const daemonRefusal = (status: number, message = `Request failed (${status}).`): SandboxHttpError => new SandboxHttpError(status, message);
// The field of a call's input a test answers by: which provider, which conversation.
const field = (input: unknown, name: string): unknown => (input as Record<string, unknown> | undefined)?.[name];
// Avoids the window.env chain; send() only needs track() mocked.
jest.doMock("../../../app/analytics", () => ({ track: jest.fn(), replaySessionId: () => undefined, noteTurnCompleted: jest.fn() }));
// Avoids the window.env chain; tab persistence only reads activeSandboxId + reachable. The id is the app's own one ref,
// as in the app, since the run view restores from it too.
activeSandboxId.value = `sb1`;
// Whether the sandbox reads as reachable; false unless a test says otherwise.
const sandboxReachable = ref(false);
jest.doMock("../../../client/sandbox/useSandbox", () => {
    // sandboxKey included: hydrate's transcript cache read is keyed by sandbox, and needs it defined. `active` and
    // `daemonUrl` too: an attach takes a stream slot, whose capacity useEndpoint reads from the sandbox's address.
    return {
        useSandbox: () => ({ activeSandboxId, reachable: sandboxReachable, active: ref(undefined), daemonUrl: ref(undefined) }),
        sandboxKey: (...parts: unknown[]) => [...parts, activeSandboxId],
    };
});

// Node has neither storage; tab snapshots need both (session for a window's tabs, local as the seed for a fresh one).
const store = (name: "localStorage" | "sessionStorage"): Map<string, string> => {
    const entries = new Map<string, string>();
    Object.defineProperty(globalThis, name, {
        configurable: true,
        value: {
            getItem: (key: string) => entries.get(key) ?? null,
            setItem: (key: string, value: string) => void entries.set(key, value),
            removeItem: (key: string) => void entries.delete(key),
            clear: () => entries.clear(),
        },
    });
    return entries;
};
const local = store(`localStorage`);
const session = store(`sessionStorage`);
const storage = {
    clear: (): void => {
        local.clear();
        session.clear();
    },
    set: (key: string, value: string): void => {
        local.set(key, value);
        session.set(key, value);
    },
};

// A model server of the reader's own: a provider with no sign-in, whose id carries a slash.
const KEYED = `endpoint/box`;

const { queryClient } = await import("../../../lib/queryPersistence");

// Both connection reads, as a reachable daemon answers them; a real failure throws rather than resolving empty (see
// refreshAccounts). `accounts` is keyed by provider.
type Subscriptions = Readonly<Record<`codex` | `grok` | `kimi` | `gemini`, readonly unknown[]>>;
const NO_SUBSCRIPTIONS: Subscriptions = { codex: [], grok: [], kimi: [], gemini: [] };
interface Connections {
    readonly subscriptions?: Subscriptions;
    readonly accounts?: (provider: string) => unknown[];
    // The loops the daemon says each provider runs on; left out as an older daemon leaves it.
    readonly loops?: Record<string, readonly string[]>;
}
// What a reachable daemon says to the reads a chat makes on arrival, around the connections a test names; it refuses
// anything else as unknown.
const connectionsOf =
    (connections: Connections) =>
    async (procedure: string, input?: unknown): Promise<unknown> => {
        switch (procedure) {
            case `translator.accounts`:
                return connections.subscriptions ?? NO_SUBSCRIPTIONS;
            case `accounts.accounts`:
                return { accounts: connections.accounts?.(String(field(input, `provider`))) ?? [] };
            case `usage.refreshPlanLimits`:
                return { ok: true, held: [] };
            case `agent.refusals`:
                return { refusals: {}, switchOffs: {} };
            case `agent.commands`:
                return { commands: [] };
            // Every supported daemon serves the runnable list; nothing beyond the fixed native list runs here.
            case `providers.list`:
                return { native: [], agents: [], endpoints: [], ...(connections.loops === undefined ? {} : { loops: connections.loops }) };
            default:
                throw daemonRefusal(404);
        }
    };
let connectionReads = connectionsOf({});
const mockConnections = (connections: Connections = {}): void => {
    connectionReads = connectionsOf(connections);
};
// A test's own answers for the procedures it drives (undefined for the rest), over the connection reads.
const daemonAnswers = (own: (procedure: string, input?: unknown, options?: CallOptions) => Promise<unknown> | undefined): void => {
    daemon.mockImplementation((procedure, input, options) => own(procedure, input, options) ?? connectionReads(procedure, input));
};
const { useChat } = await import("./useChat");
const { agentTabOf, draftConversation, openAgentConversation, reveal } = await import("../panel/useChat-reveal");
const { hydrateOnce, refreshAfterSleep, retryHydrate } = await import("./useChat-sessions");
const { addAccount, loadAccountStatus, refreshConnections } = await import("../accounts/useChat-accounts");
// The store half of "New agent", as the summons applies it (agentActions.startAgent): the fixture these
// suites open extra tabs with.
const newChat = () => {
    const conversation = draftConversation();
    reveal({ verb: `show`, entries: [conversation], focus: conversation.conversationId, caret: false });
    return conversation;
};

const { draftOf, heldDrafts, writeDraft } = await import("../drafts/composerDrafts");
// Asserts the projection the board reads (tabFacts.unasked, over a live conversation), not an internal flag.
const { unaskedDraft } = await import("../tabs/tabFacts");
const { usageByAccount } = await import("../../providers/providerAccounts");
const { Conversation } = await import("../session/conversation");
const { endpointProviders, endpointsLoaded } = await import("../../providers/providerCatalog");
const { turnDefaults } = await import("./turnDefaults");

beforeEach(() => {
    // Default: nothing to say beyond the connection reads unless a test overrides it.
    daemonAnswers(() => undefined);
    mockConnections();
});

afterEach(async () => {
    jest.useRealTimers();
    jest.clearAllMocks();
    endpointProviders.value = [];
    endpointsLoaded.value = false;
    turnDefaults.provider.value = `claude`;
    // Let the reconciliation and tab-snapshot watches settle before the next test clears their stores.
    await nextTick();
    // Transcript cache persists across tests; ids get reused with different mocks, so it must clear too.
    queryClient.clear();
});

// A device sign-in as the daemon starts one: a page to open, nothing to bring back.
const deviceStart = (handshake: string) => ({
    url: `https://vendor.test/device`,
    code: `WDJB-MJHT`,
    state: ``,
    flow: `device`,
    variant: ``,
    handshake,
    expiresAt: Date.now() + 600_000,
});

describe(`useChat provider reconciliation`, () => {
    it(`settles a repeated ChatGPT sign-in when the same account was replaced in place`, async () => {
        jest.useFakeTimers();
        resetSandboxScope();
        const chat = useChat();
        const existing = { codex: [{ name: `codex-user.json`, label: `user@example.com` }], grok: [], kimi: [], gemini: [] };
        chat.translatorAccounts.value = existing;
        mockConnections({ subscriptions: existing });
        daemonAnswers((procedure, input) => {
            if (procedure === `translator.connect` && field(input, `provider`) === `codex`) {
                return Promise.resolve({
                    url: `https://auth.openai.com/codex/device`,
                    code: `ABCD-EFGH`,
                    state: `codex-attempt-1`,
                    flow: `device`,
                });
            }
            if (procedure === `translator.status` && field(input, `provider`) === `codex` && field(input, `state`) === `codex-attempt-1`) {
                return Promise.resolve({ status: `ok` });
            }
            return undefined;
        });

        await chat.connectTranslator(`codex`);
        expect(chat.translatorConnectFlow.value?.state).toBe(`codex-attempt-1`);
        await advanceTimersByTimeAsync(3_000);

        expect(chat.translatorConnectFlow.value).toBeUndefined();
        expect(chat.translatorAccounts.value.codex).toEqual(existing.codex);
        expect(chat.error.value).toBeNull();
    });

    // One press from "Add account" to the provider's page (signInTab.ts): the tab the press held is sent the attempt's
    // address, with a device code to carry, and the panel learns the trip is made and whether the code went with it.
    it(`sends the tab the starting press held to the sign-in page, with the device code to carry`, async () => {
        resetSandboxScope();
        const chat = useChat();
        daemonAnswers((procedure, input) =>
            procedure === `translator.connect` && field(input, `provider`) === `codex`
                ? Promise.resolve({ url: `https://auth.openai.com/codex/device`, code: `ABCD-EFGH`, state: `codex-held`, flow: `device` })
                : undefined,
        );
        const send = jest.fn(async () => ({ sent: true, copied: true }));

        await chat.connectTranslator(`codex`, { send, release: jest.fn() });
        await waitFor(() => expect(chat.connectCodeCopied.value).toBe(true));

        expect(send).toHaveBeenCalledWith(`https://auth.openai.com/codex/device`, `ABCD-EFGH`);
        expect(chat.connectSent.value).toBe(true);
        chat.cancelTranslatorConnect();
        expect(chat.connectCodeCopied.value, `a copied note outlived its sign-in`).toBe(false);
    });

    it(`leaves the panel's own Open in place when the held tab was closed before the address came back`, async () => {
        resetSandboxScope();
        const chat = useChat();
        chat.setManagedProvider(`claude`);
        daemonAnswers((procedure) =>
            procedure === `accounts.start`
                ? Promise.resolve({
                      url: `https://claude.ai/oauth/authorize?state=hs-1`,
                      code: ``,
                      state: ``,
                      flow: `paste`,
                      variant: ``,
                      handshake: `hs-1`,
                      expiresAt: Date.now() + 900_000,
                  })
                : undefined,
        );
        let gone: ((answer: { sent: boolean; copied: boolean }) => void) | undefined;
        const send = jest.fn(() => new Promise<{ sent: boolean; copied: boolean }>((resolve) => (gone = resolve)));

        await chat.startConnect(undefined, { send, release: jest.fn() });
        expect(chat.connectSent.value, `the trip counts from the moment the address goes`).toBe(true);
        gone!({ sent: false, copied: false });
        await waitFor(() => expect(chat.connectSent.value).toBe(false));
        expect(send).toHaveBeenCalledWith(`https://claude.ai/oauth/authorize?state=hs-1`, ``);
        chat.cancelConnect();
    });

    it(`takes the Google sign-in down on the paste's own answer, not three seconds later on a poll tick`, async () => {
        jest.useFakeTimers();
        resetSandboxScope();
        const chat = useChat();
        const landed = { codex: [], grok: [], kimi: [], gemini: [{ name: `antigravity-user.json`, label: `user@example.com` }] };
        let subscriptions: Subscriptions = { ...NO_SUBSCRIPTIONS };
        daemonAnswers((procedure, input) => {
            if (procedure === `translator.connect` && field(input, `provider`) === `gemini`) {
                return Promise.resolve({
                    url: `https://accounts.google.com/o/oauth2/v2/auth`,
                    code: ``,
                    state: `gemini-attempt-1`,
                    flow: `redirect`,
                });
            }
            if (procedure === `translator.complete` && field(input, `provider`) === `gemini`) {
                subscriptions = landed;
                return Promise.resolve({ ok: true });
            }
            return procedure === `translator.accounts` ? Promise.resolve(subscriptions) : undefined;
        });

        await chat.connectTranslator(`gemini`);
        expect(chat.translatorConnectFlow.value?.state).toBe(`gemini-attempt-1`);

        expect(await chat.completeTranslator(`http://localhost:8317/?code=4/0AX4&state=gemini-attempt-1`)).toBe(true);

        // The panel comes down with the account, so the field it holds can't sit there asking for an address again.
        expect(chat.translatorConnectFlow.value).toBeUndefined();
        expect(chat.translatorAccounts.value.gemini).toEqual(landed.gemini);
        expect(chat.error.value).toBeNull();
        // And the poll armed for that attempt is retired with it, rather than reporting on a state already spent.
        await advanceTimersByTimeAsync(10_000);
        expect(daemon.mock.calls.filter(([procedure]) => procedure === `translator.status`)).toEqual([]);
    });

    it(`marks a redirect grant redeemed, and keeps the poll its credential still has to land through`, async () => {
        jest.useFakeTimers();
        resetSandboxScope();
        const chat = useChat();
        chat.setManagedProvider(`zai`);
        const minted = { id: `zai-1`, label: `Z.ai`, connectedAt: Date.now() };
        let accounts: unknown[] = [];
        daemonAnswers((procedure, input) => {
            if (procedure === `accounts.start` && field(input, `provider`) === `zai`) {
                return Promise.resolve({
                    url: `https://bigmodel.cn/login`,
                    code: ``,
                    state: `st-9`,
                    flow: `redirect`,
                    variant: `bigmodel`,
                    handshake: `h4`,
                    expiresAt: Date.now() + 900_000,
                });
            }
            if (procedure === `accounts.complete` && field(input, `provider`) === `zai`) {
                // BigModel's door accepts the address and mints afterwards: an accepted grant carries no account.
                accounts = [minted];
                return Promise.resolve({});
            }
            if (procedure === `accounts.status` && field(input, `handshake`) === `h4`) {
                return Promise.resolve(accounts.length > 0 ? { status: `ok`, account: minted } : { status: `wait` });
            }
            return undefined;
        });
        mockConnections({ accounts: (provider) => (provider === `zai` ? accounts : []) });

        await chat.startConnect(`bigmodel`);
        expect(chat.nativeConnectFlow.value?.redeemed).toBe(false);

        expect(await chat.completeConnect(`http://127.0.0.1:8317/callback?authCode=abc&state=st-9`)).toBe(true);
        // Accepted, not connected: the panel has nothing left to ask for and the account has yet to appear.
        expect(chat.nativeConnectFlow.value?.redeemed).toBe(true);

        // Re-stamping the attempt must not retire its own poll, which is the only thing that can land the mint.
        await advanceTimersByTimeAsync(3_000);
        expect(chat.nativeConnectFlow.value).toBeUndefined();
        expect(chat.managedAccounts.value).toEqual([minted]);
    });

    // A device of the owner's catches the landing, so nothing ever comes back through this tab: the attempt itself is
    // polled, and an account already on file is not mistaken for the new one arriving.
    it(`settles a sign-in caught on the owner's device when its attempt says so, not when any account exists`, async () => {
        jest.useFakeTimers();
        resetSandboxScope();
        const chat = useChat();
        chat.setManagedProvider(`claude`);
        const existing = { id: `claude-1`, label: `Work`, connectedAt: 1 };
        const added = { id: `claude-2`, label: `Home`, connectedAt: 2 };
        let accounts: unknown[] = [existing];
        let landed = false;
        daemonAnswers((procedure, input) => {
            if (procedure === `accounts.start` && field(input, `provider`) === `claude`) {
                return Promise.resolve({
                    url: `https://claude.ai/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A54321%2Fcallback`,
                    code: ``,
                    state: `st-c`,
                    flow: `redirect`,
                    variant: ``,
                    handshake: `st-c`,
                    expiresAt: Date.now() + 900_000,
                    catchers: [{ kind: `device`, label: `rog` }],
                });
            }
            if (procedure === `accounts.status` && field(input, `handshake`) === `st-c`) {
                return Promise.resolve(landed ? { status: `ok`, account: added } : { status: `wait` });
            }
            return undefined;
        });
        mockConnections({ accounts: (provider) => (provider === `claude` ? accounts : []) });

        await chat.startConnect();
        expect(chat.nativeConnectFlow.value?.catchers).toEqual([{ kind: `device`, label: `rog` }]);
        await advanceTimersByTimeAsync(3_000);
        expect(chat.nativeConnectFlow.value?.handshake, `settled on the account that was already there`).toBe(`st-c`);

        landed = true;
        accounts = [existing, added];
        await advanceTimersByTimeAsync(3_000);
        expect(chat.nativeConnectFlow.value).toBeUndefined();
        expect(chat.managedAccounts.value).toEqual([existing, added]);
        const reads = daemon.mock.calls.filter(([procedure]) => procedure === `accounts.status`);
        expect(reads.map(([procedure, input]) => [procedure, input])).toEqual([
            [`accounts.status`, { provider: `claude`, handshake: `st-c` }],
            [`accounts.status`, { provider: `claude`, handshake: `st-c` }],
        ]);
        // Each read rides the attempt's own signal, so a cancel can take back the one in flight.
        expect(reads.every(([, , options]) => options?.signal instanceof AbortSignal)).toBe(true);
    });

    // A device sign-in the vendor turned away once its page was approved: the daemon knows at once, and the card said
    // nothing until the attempt expired, for Meta ten minutes later.
    it(`says why a sign-in the vendor turned away failed, instead of waiting for it to expire`, async () => {
        jest.useFakeTimers();
        resetSandboxScope();
        const chat = useChat();
        chat.setManagedProvider(`meta`);
        const reason = `That Meta account has no active Muse Code plan: subscribe, then connect it here.`;
        daemonAnswers((procedure) => {
            if (procedure === `accounts.start`) {
                return Promise.resolve(deviceStart(`h-meta`));
            }
            return procedure === `accounts.status` ? Promise.resolve({ status: `error`, error: reason }) : undefined;
        });
        mockConnections({ accounts: () => [] });

        await chat.startConnect();
        await advanceTimersByTimeAsync(3_000);
        expect(chat.nativeConnectFlow.value).toBeUndefined();
        expect(chat.signInFailure.value).toMatchObject({ provider: `meta`, kind: `refused`, message: expect.stringContaining(reason) });
    });

    // An older sandbox's Cursor door answers a status read with a 412: its account list still lands the sign-in.
    it(`lands a sign-in off the account list where the sandbox keeps no status of it`, async () => {
        jest.useFakeTimers();
        resetSandboxScope();
        const chat = useChat();
        chat.setManagedProvider(`cursor`);
        const added = { id: `cursor-1`, label: `dev@example.com`, connectedAt: 2 };
        let accounts: unknown[] = [];
        daemonAnswers((procedure) => {
            if (procedure === `accounts.start`) {
                return Promise.resolve(deviceStart(`h-cursor`));
            }
            return procedure === `accounts.status` ? Promise.reject(daemonRefusal(412, `A cursor sign-in is watched through its account list.`)) : undefined;
        });
        mockConnections({ accounts: (provider) => (provider === `cursor` ? accounts : []) });

        await chat.startConnect();
        await advanceTimersByTimeAsync(3_000);
        expect(chat.nativeConnectFlow.value?.handshake).toBe(`h-cursor`);
        accounts = [added];
        await advanceTimersByTimeAsync(3_000);
        expect(chat.nativeConnectFlow.value).toBeUndefined();
        expect(chat.managedAccounts.value).toEqual([added]);
    });

    // A read still out when the sign-in is put down must not land it, or fail it, a moment later: it is cancelled.
    it(`cancels the status read in flight when a watched sign-in is put down`, async () => {
        jest.useFakeTimers();
        resetSandboxScope();
        const chat = useChat();
        chat.setManagedProvider(`claude`);
        let read: AbortSignal | undefined;
        daemonAnswers((procedure, _input, options) => {
            if (procedure === `accounts.start`) {
                return Promise.resolve({
                    url: `https://claude.ai/oauth/authorize`,
                    code: ``,
                    state: `st-d`,
                    flow: `redirect`,
                    variant: ``,
                    handshake: `st-d`,
                    expiresAt: Date.now() + 900_000,
                    catchers: [{ kind: `device`, label: `rog` }],
                });
            }
            if (procedure === `accounts.status`) {
                read = options?.signal;
                return new Promise<never>(() => undefined);
            }
            if (procedure === `accounts.cancel`) {
                return Promise.resolve({ ok: true });
            }
            return undefined;
        });
        mockConnections({ accounts: () => [] });

        await chat.startConnect();
        await advanceTimersByTimeAsync(3_000);
        expect(read?.aborted).toBe(false);
        chat.cancelConnect();
        expect(read?.aborted).toBe(true);
        expect(chat.nativeConnectFlow.value).toBeUndefined();
    });

    // The daemon's `expiresAt` is when the attempt dies, so that is when the card says so: not on the poll's next tick.
    it(`says a watched sign-in expired at its deadline, not on the poll tick after it`, async () => {
        jest.useFakeTimers();
        resetSandboxScope();
        const chat = useChat();
        chat.setManagedProvider(`claude`);
        daemonAnswers((procedure) => {
            if (procedure === `accounts.start`) {
                return Promise.resolve({
                    url: `https://claude.ai/oauth/authorize`,
                    code: ``,
                    state: `st-e`,
                    flow: `redirect`,
                    variant: ``,
                    handshake: `st-e`,
                    expiresAt: Date.now() + 4_000,
                    catchers: [{ kind: `device`, label: `rog` }],
                });
            }
            if (procedure === `accounts.status`) {
                return Promise.resolve({ status: `wait` });
            }
            if (procedure === `accounts.cancel`) {
                return Promise.resolve({ ok: true });
            }
            return undefined;
        });
        mockConnections({ accounts: () => [] });

        await chat.startConnect();
        await advanceTimersByTimeAsync(3_999);
        expect(chat.nativeConnectFlow.value?.handshake).toBe(`st-e`);
        await advanceTimersByTimeAsync(1);
        expect(chat.nativeConnectFlow.value).toBeUndefined();
        expect(chat.signInFailure.value?.provider).toBe(`claude`);
    });

    it(`leaves the Google sign-in up when the account read that should show the new row didn't answer`, async () => {
        jest.useFakeTimers();
        resetSandboxScope();
        const chat = useChat();
        daemonAnswers((procedure, input) => {
            if (procedure === `translator.connect` && field(input, `provider`) === `gemini`) {
                return Promise.resolve({
                    url: `https://accounts.google.com/o/oauth2/v2/auth`,
                    code: ``,
                    state: `gemini-attempt-2`,
                    flow: `redirect`,
                });
            }
            if (procedure === `translator.complete` && field(input, `provider`) === `gemini`) {
                return Promise.resolve({ ok: true });
            }
            // The listing is what the row is drawn from; unreachable, it leaves nothing to show the account by.
            return procedure === `translator.accounts` ? Promise.reject(new Error(`sandbox offline`)) : undefined;
        });

        await chat.connectTranslator(`gemini`);
        expect(await chat.completeTranslator(`http://localhost:8317/?code=4/0AX4&state=gemini-attempt-2`)).toBe(false);

        expect(chat.translatorConnectFlow.value?.state).toBe(`gemini-attempt-2`);
    });

    it(`points a GPT-only user's chat at Codex (served by the translator subscription) instead of gating on Claude`, async () => {
        const chat = useChat();
        expect(chat.provider.value).toBe(`claude`);
        expect(chat.connected.value).toBe(false);

        mockConnections({ subscriptions: { codex: [{ name: `codex-user.json`, label: `user@example.com` }], grok: [], kimi: [], gemini: [] } });
        await loadAccountStatus();
        await nextTick();

        expect(chat.provider.value).toBe(`codex`);
        expect(chat.connected.value).toBe(true);
    });

    it(`treats a Kimi Code translator subscription as Kimi's connection`, async () => {
        storage.clear();
        resetSandboxScope();
        const chat = useChat();
        mockConnections({ subscriptions: { codex: [], grok: [], kimi: [{ name: `kimi-user.json`, label: `Kimi User` }], gemini: [] } });

        await loadAccountStatus();
        chat.selectProvider(`kimi`);
        await nextTick();

        expect(chat.provider.value).toBe(`kimi`);
        expect(chat.connected.value).toBe(true);
    });

    it(`runs a Grok chat on Claude Code only once the translator holds a subscription, and on the signed-in loop until then`, async () => {
        storage.clear();
        resetSandboxScope();
        const chat = useChat();
        const accounts = (provider: string): unknown[] => (provider === `grok` ? [{ id: `xai`, label: `Grok`, connectedAt: 0 }] : []);
        mockConnections({ accounts });
        await loadAccountStatus();
        await nextTick();

        chat.selectProvider(`grok`);
        expect([chat.harness.value, chat.connected.value]).toEqual([`native`, true]);
        chat.active.value.selection.apply({ kind: `selectHarness`, harness: `claude-code` });
        expect([chat.harness.value, chat.connected.value]).toEqual([`native`, true]);

        mockConnections({ accounts, subscriptions: { codex: [], grok: [{ name: `xai-user.json`, label: `user@x.ai` }], kimi: [], gemini: [] } });
        await loadAccountStatus();
        expect([chat.harness.value, chat.connected.value]).toEqual([`claude-code`, true]);
    });

    it(`keeps a Claude user on Claude when the ChatGPT subscription answers first`, async () => {
        storage.clear();
        turnDefaults.provider.value = `claude`;
        resetSandboxScope();
        const chat = useChat();
        chat.active.value.selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `claude-opus-5` } });

        mockConnections({ subscriptions: { codex: [{ name: `codex-user.json`, label: `user@example.com` }], grok: [], kimi: [], gemini: [] } });
        daemonAnswers((procedure, input) =>
            procedure === `accounts.accounts` && field(input, `provider`) === `claude`
                ? new Promise((resolve) => setTimeout(() => resolve({ accounts: [{ id: `a1`, label: `Personal`, connectedAt: 0 }] }), 20))
                : undefined,
        );

        await loadAccountStatus();
        await nextTick();

        expect(chat.provider.value).toBe(`claude`);
        expect(chat.model.value).toBe(`claude-opus-5`);
    });

    it(`moves a GPT-only user's chat to Codex without rewriting the provider they picked`, async () => {
        storage.clear();
        turnDefaults.provider.value = `claude`;
        resetSandboxScope();
        const chat = useChat();
        mockConnections({ subscriptions: { codex: [{ name: `codex-user.json`, label: `user@example.com` }], grok: [], kimi: [], gemini: [] } });

        await loadAccountStatus();
        await nextTick();

        expect(chat.provider.value).toBe(`codex`);
        expect(chat.connected.value).toBe(true);
        expect(turnDefaults.provider.value).toBe(`claude`);
        expect(new Conversation().selection.provider.value).toBe(`codex`);
    });

    it(`returns an untouched fallback to Google once the connected account becomes available`, async () => {
        storage.clear();
        turnDefaults.provider.value = `gemini`;
        resetSandboxScope();
        const chat = useChat();

        // Account and endpoint reads land independently; the repoint pass waits for both (access.accessKnown).
        mockConnections();
        await refreshConnections(true);
        endpointProviders.value = [{ id: KEYED, label: `Box`, kind: `endpoint` }];
        endpointsLoaded.value = true;
        await nextTick();
        expect(chat.provider.value).toBe(KEYED);

        mockConnections({ subscriptions: { codex: [], grok: [], kimi: [], gemini: [{ name: `google.json`, label: `user@gmail.com` }] } });
        await refreshConnections(true);
        await nextTick();

        expect(chat.provider.value).toBe(`gemini`);
        expect(new Conversation().selection.provider.value).toBe(`gemini`);
    });

    // 2026-12-22: Grok was signed in through Grok Build, then under Claude Code, and each read of the accounts moved the
    // chat back to Claude, since Grok's own loop is OpenCode and held neither sign-in.
    it.each([
        [`Grok Build`, { accounts: (provider: string) => (provider === `grok` ? [{ id: `g1`, label: `Grok Build`, connectedAt: 0, variant: `grok-build` }] : []) }, `vendor`],
        [`Claude Code`, { subscriptions: { codex: [], grok: [{ name: `xai.json`, label: `user@example.com` }], kimi: [], gemini: [] } }, `claude-code`],
    ] as const)(`keeps a Grok chat on Grok when only its %s sign-in is connected, beside a Claude account`, async (_name, signIn, loop) => {
        storage.clear();
        turnDefaults.provider.value = `grok`;
        resetSandboxScope();
        const chat = useChat();
        const grokAccounts = `accounts` in signIn ? signIn.accounts : () => [];
        mockConnections({
            ...signIn,
            loops: { grok: loopsOf(`grok`) },
            accounts: (provider) => (provider === `claude` ? [{ id: `a1`, label: `Personal`, connectedAt: 0 }] : [...grokAccounts(provider)]),
        });

        await refreshConnections(true);
        endpointsLoaded.value = true;
        await nextTick();
        await refreshConnections(true);
        await nextTick();

        expect([chat.provider.value, chat.harness.value, chat.connected.value]).toEqual([`grok`, loop, true]);
    });
});

describe(`account usage hydration`, () => {
    beforeEach(() => {
        storage.clear();
        resetSandboxScope();
        usageByAccount.value = {};
        mockConnections();
    });

    it(`seeds the usage map from the persisted snapshots on the account list`, async () => {
        mockConnections({
            accounts: (provider) =>
                provider === `claude`
                    ? [
                          {
                              id: `a1`,
                              label: `Personal`,
                              connectedAt: 0,
                              usage: {
                                  groups: [{ id: `plan`, gates: `all`, windows: [{ id: `plan:7d`, periodSeconds: 7 * 86_400, utilization: 12, gates: `all` }] }],
                                  measuredAt: 500,
                              },
                          },
                          { id: `a2`, label: `Work`, connectedAt: 1 },
                      ]
                    : [],
        });
        await loadAccountStatus();

        expect(toRaw(usageByAccount.value[`claude:a1`])).toMatchObject({
            groups: [{ id: `plan`, gates: `all`, windows: [{ id: `plan:7d`, periodSeconds: 7 * 86_400, utilization: 12, gates: `all` }] }],
            measuredAt: 500,
        });
        // Absent, not zero: an account with no persisted reading has no entry at all.
        expect(usageByAccount.value[`claude:a2`]).toBeUndefined();
    });

    it(`keeps a live streamed reading when the persisted one is older`, async () => {
        usageByAccount.value = {
            "claude:a1": {
                groups: [{ id: `plan`, gates: `all`, windows: [{ id: `plan:7d`, periodSeconds: 7 * 86_400, utilization: 80, gates: `all` }] }],
                measuredAt: 9_000,
            },
        };
        mockConnections({
            accounts: (provider) =>
                provider === `claude`
                    ? [
                          {
                              id: `a1`,
                              label: `Personal`,
                              connectedAt: 0,
                              usage: {
                                  groups: [{ id: `plan`, gates: `all`, windows: [{ id: `plan:7d`, periodSeconds: 7 * 86_400, utilization: 30, gates: `all` }] }],
                                  measuredAt: 500,
                              },
                          },
                      ]
                    : [],
        });
        await loadAccountStatus();

        expect(toRaw(usageByAccount.value[`claude:a1`])).toMatchObject({
            groups: [{ id: `plan`, gates: `all`, windows: [{ id: `plan:7d`, periodSeconds: 7 * 86_400, utilization: 80, gates: `all` }] }],
            measuredAt: 9_000,
        });
    });
});

describe(`native account connection`, () => {
    beforeEach(() => {
        storage.clear();
        resetSandboxScope();
    });

    it(`starts Cursor on its dedicated login route and preserves the daemon's failure`, async () => {
        const chat = useChat();
        const daemonMessage = `The Cursor SDK download failed: npm registry unavailable.`;
        chat.setManagedProvider(`cursor`);
        daemonAnswers((procedure) => (procedure === `accounts.start` ? Promise.reject(daemonRefusal(412, daemonMessage)) : undefined));

        await chat.startConnect();

        expect(daemon).toHaveBeenCalledWith(`accounts.start`, { provider: `cursor` });
        expect(chat.error.value).toBe(daemonMessage);
        expect(chat.accountBusy.value).toBeUndefined();
    });

    /* THE CARD FOLLOWS THE CHAT ONLY ONTO A PROVIDER IT CAN CONNECT, which a fresh sandbox is the whole reason for. */
    it(`keeps the account card on a connectable provider while the chat runs on an endpoint`, async () => {
        const chat = useChat();
        await refreshConnections(true);
        endpointProviders.value = [{ id: KEYED, label: `Box`, kind: `endpoint` }];
        endpointsLoaded.value = true;
        await nextTick();
        expect(chat.provider.value).toBe(KEYED);

        chat.showActiveProvider();

        expect(chat.managedProvider.value).toBe(turnDefaults.provider.value!);
        expect(chat.managedProvider.value).not.toBe(KEYED);
    });

    // The other way in: the picker writes whatever provider was chosen, an endpoint included, and a sandbox
    // switch re-seeds the card from that pick.
    it(`does not seed the account card from a remembered pick that has no sign-in`, () => {
        const chat = useChat();
        chat.setManagedProvider(`cursor`);
        turnDefaults.provider.value = KEYED;

        resetSandboxScope();

        expect(chat.managedProvider.value).toBe(`cursor`);
    });

    /* AND A CALL THAT IS MADE STAYS ON ITS ROUTE. */
    it(`keeps an account route on its route for a provider id carrying a slash`, async () => {
        const chat = useChat();
        chat.setManagedProvider(KEYED);

        await chat.startConnect();

        // Handed over whole, as the route's one parameter: the client encodes it into a single path segment, which the
        // contract's own table resolves back to the same route.
        expect(daemon.mock.calls.filter(([procedure]) => procedure === `accounts.start`)).toEqual([[`accounts.start`, { provider: KEYED }]]);
        expect(sandboxRouteName(`POST`, `/accounts/${encodeURIComponent(KEYED)}/login/start`)).toBe(`accounts.start`);
        // The ids that carry no slash are handed over as they are, which is what the Cursor call above asserts verbatim.
        expect(sandboxRouteName(`POST`, `/accounts/claude/login/start`)).toBe(`accounts.start`);
    });
});

// One sign-in at a time, whichever mechanism holds it: the chat's strip and the connect view each draw ONE, so a second
// running behind it was a handshake nobody could see, still polling, able to land an account nobody asked for.
describe(`one sign-in at a time`, () => {
    const cursorStart = {
        url: `https://cursor.com/loginDeepControl`,
        code: `WXYZ-1234`,
        state: ``,
        flow: `device`,
        variant: ``,
        handshake: `cursor-h1`,
        expiresAt: Date.now() + 900_000,
    };
    const kimiStart = { url: `https://www.kimi.com/code/authorize`, code: ``, state: `kimi-attempt-1`, flow: `redirect` };

    beforeEach(() => {
        storage.clear();
        resetSandboxScope();
    });

    it(`replaces a live subscription sign-in with a provider-account one, and the other way round`, async () => {
        const chat = useChat();
        daemonAnswers((procedure) => {
            if (procedure === `translator.connect`) {
                return Promise.resolve(kimiStart);
            }
            return procedure === `accounts.start` ? Promise.resolve(cursorStart) : undefined;
        });

        await chat.connectTranslator(`kimi`);
        expect(chat.liveSignIn.value).toEqual({ kind: `routed`, provider: `kimi` });

        chat.setManagedProvider(`cursor`);
        await chat.startConnect();
        expect(chat.translatorConnectFlow.value).toBeUndefined();
        expect(chat.liveSignIn.value).toEqual({ kind: `native`, provider: `cursor` });

        await chat.connectTranslator(`kimi`);
        expect(chat.nativeConnectFlow.value).toBeUndefined();
        // The one it replaced is told to stop waiting, rather than left to expire on the daemon.
        expect(daemon).toHaveBeenCalledWith(`accounts.cancel`, { provider: `cursor`, handshake: `cursor-h1` });
        expect(chat.liveSignIn.value).toEqual({ kind: `routed`, provider: `kimi` });
    });

    it(`puts down whichever sign-in is live, from anywhere that shows one`, async () => {
        const chat = useChat();
        daemonAnswers((procedure) => (procedure === `translator.connect` ? Promise.resolve(kimiStart) : undefined));
        await chat.connectTranslator(`kimi`);

        chat.cancelSignIn();

        expect(chat.liveSignIn.value).toBeUndefined();
        expect(chat.signInFailure.value).toBeUndefined();
    });

    it(`remembers which provider failed to start and why, until the next start`, async () => {
        const chat = useChat();
        const daemonMessage = `The Cursor SDK download failed: npm registry unavailable.`;
        chat.setManagedProvider(`cursor`);
        daemonAnswers((procedure) => {
            if (procedure === `accounts.start`) {
                return Promise.reject(daemonRefusal(412, daemonMessage));
            }
            return procedure === `translator.connect` ? Promise.resolve(kimiStart) : undefined;
        });

        await chat.startConnect();
        expect(chat.signInFailure.value).toEqual({ provider: `cursor`, message: daemonMessage, kind: `unstarted`, connectedBefore: false });
        expect(chat.liveSignIn.value).toBeUndefined();

        await chat.connectTranslator(`kimi`);
        expect(chat.signInFailure.value).toBeUndefined();
    });

    it(`leaves nothing behind when a replacing start fails, rather than the old panel with its poll stopped`, async () => {
        const chat = useChat();
        let attempt = 0;
        daemonAnswers((procedure) => {
            if (procedure !== `translator.connect`) {
                return undefined;
            }
            attempt += 1;
            return attempt === 1 ? Promise.resolve(kimiStart) : Promise.reject(new Error(`sandbox offline`));
        });
        await chat.connectTranslator(`kimi`);

        await chat.connectTranslator(`gemini`);

        expect(chat.translatorConnectFlow.value).toBeUndefined();
        expect(chat.signInFailure.value?.provider).toBe(`gemini`);
    });

    // The reported shape: Google's sign-in failed, the reader added a Gemini key on the same card, and "Google didn't
    // connect · Try again" stayed over a chat and a card that could both run, sending them back through the failed sign-in.
    it(`lets a failure go once its provider connects another way, and keeps one that failed while already connected`, async () => {
        const chat = useChat();
        daemonAnswers((procedure) => (procedure === `translator.connect` ? Promise.reject(new Error(`sandbox offline`)) : undefined));
        await chat.connectTranslator(`gemini`);
        expect(chat.signInFailure.value?.provider).toBe(`gemini`);

        // The daemon files a vendor's key under the sign-in it is the alternative to.
        endpointProviders.value = [{ id: `endpoint/gemini`, label: `Gemini`, kind: `endpoint`, beside: `gemini` }];
        await nextTick();
        expect(chat.signInFailure.value).toBeUndefined();

        // A second sign-in that fails while the key already runs is news about that sign-in: it stays until dismissed.
        await chat.connectTranslator(`gemini`);
        await nextTick();
        expect(chat.signInFailure.value?.provider).toBe(`gemini`);
    });

    // The connect view's "Connected" banner reads this, not the panel going away: a Cancel pressed in the chat's strip
    // takes the panel down too.
    it(`says a sign-in landed only when an account arrived, never when it was put down`, async () => {
        jest.useFakeTimers();
        const chat = useChat();
        let approved = false;
        daemonAnswers((procedure) => {
            if (procedure === `translator.connect`) {
                return Promise.resolve(kimiStart);
            }
            return procedure === `translator.status` ? Promise.resolve({ status: approved ? `ok` : `wait` }) : undefined;
        });

        await chat.connectTranslator(`kimi`);
        chat.cancelSignIn();
        expect(chat.signInLanded.value).toBeUndefined();

        await chat.connectTranslator(`kimi`);
        approved = true;
        await advanceTimersByTimeAsync(3_000);

        expect(chat.liveSignIn.value).toBeUndefined();
        expect(chat.signInLanded.value?.provider).toBe(`kimi`);
        expect(chat.signInFailure.value).toBeUndefined();
    });

    // The reported shape: "Add another account" on a provider that already held one came down on its first tick, and
    // "Connected" was announced over a sign-in nobody had finished, because the list it polled was simply not empty.
    it(`waits for a second account to land, rather than reading the first as this sign-in finishing`, async () => {
        jest.useFakeTimers();
        const chat = useChat();
        const first = { id: `first`, label: `Work`, connectedAt: 1000 };
        const second = { id: `second`, label: `Home`, connectedAt: 2000 };
        let accounts: unknown[] = [first];
        mockConnections({ accounts: (provider) => (provider === `grok` ? accounts : []) });
        daemonAnswers((procedure) =>
            procedure === `accounts.start`
                ? Promise.resolve({ url: `https://accounts.x.ai/device`, code: `ABCD`, state: ``, flow: `device`, variant: ``, handshake: `h2`, expiresAt: Date.now() + 900_000 })
                : undefined,
        );
        await refreshConnections(true);
        chat.setManagedProvider(`grok`);

        await chat.startConnect();
        await advanceTimersByTimeAsync(3_000);
        expect(chat.liveSignIn.value).toEqual({ kind: `native`, provider: `grok` });
        expect(chat.signInLanded.value).toBeUndefined();

        accounts = [first, second];
        await advanceTimersByTimeAsync(3_000);
        expect(chat.liveSignIn.value).toBeUndefined();
        expect(chat.signInLanded.value?.provider).toBe(`grok`);
    });

    it(`counts a reconnect as landed when the account that needed it serves again, on the same id`, async () => {
        jest.useFakeTimers();
        const chat = useChat();
        const signedOut = { id: `only`, label: `Work`, connectedAt: 1000, needsReauth: true };
        let accounts: unknown[] = [signedOut];
        mockConnections({ accounts: (provider) => (provider === `grok` ? accounts : []) });
        daemonAnswers((procedure) =>
            procedure === `accounts.start`
                ? Promise.resolve({ url: `https://accounts.x.ai/device`, code: `ABCD`, state: ``, flow: `device`, variant: ``, handshake: `h3`, expiresAt: Date.now() + 900_000 })
                : undefined,
        );
        await refreshConnections(true);
        chat.setManagedProvider(`grok`);

        await chat.startConnect();
        await advanceTimersByTimeAsync(3_000);
        expect(chat.liveSignIn.value).toEqual({ kind: `native`, provider: `grok` });

        accounts = [{ ...signedOut, needsReauth: false }];
        await advanceTimersByTimeAsync(3_000);
        expect(chat.liveSignIn.value).toBeUndefined();
        expect(chat.signInLanded.value?.provider).toBe(`grok`);
    });

    it(`records a sign-in the provider refused, with the provider's reason`, async () => {
        jest.useFakeTimers();
        const chat = useChat();
        daemonAnswers((procedure) => {
            if (procedure === `translator.connect`) {
                return Promise.resolve(kimiStart);
            }
            return procedure === `translator.status` ? Promise.resolve({ status: `error`, error: `access_denied` }) : undefined;
        });

        await chat.connectTranslator(`kimi`);
        await advanceTimersByTimeAsync(3_000);

        expect(chat.liveSignIn.value).toBeUndefined();
        expect(chat.signInFailure.value?.provider).toBe(`kimi`);
        expect(chat.signInFailure.value?.message).toContain(`access_denied`);

        chat.dismissSignInFailure();
        expect(chat.signInFailure.value).toBeUndefined();
    });
});

// Account choice persists per sandbox (ids name credential files in one sandbox's store); an already-open chat keeps
// the account it ran on.
describe(`the remembered account`, () => {
    const TWO = (provider: string): unknown[] =>
        provider === `claude`
            ? [
                  { id: `first`, label: `Claude`, connectedAt: 1 },
                  { id: `second`, label: `Claude`, connectedAt: 2 },
              ]
            : [];

    // A page load, as the singleton sees it: re-reads its own stores, then the daemon answers.
    const reload = async (): Promise<void> => {
        await nextTick(); // let the snapshot / preference watches land before the stores are re-read
        resetSandboxScope();
        await loadAccountStatus();
    };

    beforeEach(async () => {
        storage.clear();
        mockConnections({ accounts: TWO });
        resetSandboxScope();
        await loadAccountStatus();
    });

    // An open chat keeps its pick through a reload; a new one is not seeded from it: its first turn is the daemon's to
    // place by serviceability, and a remembered pick would be a guess standing in for that.
    it(`keeps an open chat's pick through a reload, and opens a new chat on auto`, async () => {
        const chat = useChat();
        chat.active.value.selection.apply({ kind: `selectAccount`, account: `second` });

        await reload();
        expect(chat.account.value).toBe(`second`);

        newChat();
        expect(chat.account.value).toBeUndefined();
    });

    it(`holds the pick through the window where the daemon hasn't answered yet`, async () => {
        const chat = useChat();
        chat.active.value.selection.apply({ kind: `selectAccount`, account: `second` });
        await nextTick();

        resetSandboxScope();
        expect(chat.account.value).toBe(`second`);

        await loadAccountStatus();
        expect(chat.account.value).toBe(`second`);
    });

    it(`leaves an open chat on the account it was running on when another tab switches`, async () => {
        const chat = useChat();
        const first = chat.active.value.conversationId;
        chat.active.value.selection.apply({ kind: `selectAccount`, account: `first` });
        chat.draft.value = `keep this tab real`;

        const other = newChat();
        chat.active.value.selection.apply({ kind: `selectAccount`, account: `second` });
        other.draft.value = `and this one`;

        await reload();
        const restored = (id: string): string | undefined =>
            chat.conversations.value.find((conversation) => conversation.conversationId === id)?.selection.account.value;
        expect(restored(first)).toBe(`first`);
        expect(restored(other.conversationId)).toBe(`second`);
    });

    it(`moves a chat off an account that was disconnected while the window was away, back to auto`, async () => {
        const chat = useChat();
        chat.active.value.selection.apply({ kind: `selectAccount`, account: `second` });

        await nextTick();
        mockConnections({ accounts: (provider) => (provider === `claude` ? [{ id: `first`, label: `Claude`, connectedAt: 1 }] : []) });
        resetSandboxScope();
        await loadAccountStatus();

        expect(chat.account.value).toBeUndefined();
    });

    // A conversation that has run is on an account its person chose; which one it goes on once that account is gone is
    // theirs to say, and its next turn is refused saying so. Moving it to the list's first account was a switch unasked.
    it(`keeps a chat that has run on its account when that account goes while the window was away`, async () => {
        const chat = useChat();
        chat.active.value.selection.apply({ kind: `selectAccount`, account: `second` });
        chat.active.value.registered.value = true;

        await nextTick();
        mockConnections({ accounts: (provider) => (provider === `claude` ? [{ id: `first`, label: `Claude`, connectedAt: 1 }] : []) });
        await loadAccountStatus();

        expect(chat.account.value).toBe(`second`);
    });

    // A reconnect lands on the same account id (the daemon's one connect rule, account-identity.ts), so a chat on that
    // account needs no moving; a different person's sign-in, connected while one account waits for reauth, moves nothing.
    it(`keeps a chat that has run on its account through a reconnect, and through someone else's sign-in`, async () => {
        mockConnections({
            accounts: (provider) =>
                provider === `claude` ? [{ id: `first`, label: `Work`, email: `me@work.test`, connectedAt: 1, needsReauth: true }] : [],
        });
        await loadAccountStatus();
        // A connect lets every held queue on the provider go; nothing is held here.
        daemonAnswers((procedure) => (procedure === `agent.queueResume` ? Promise.resolve({}) : undefined));
        const chat = useChat();
        chat.active.value.selection.apply({ kind: `selectAccount`, account: `first` });
        chat.active.value.registered.value = true;

        addAccount(`claude`, { id: `someone-else`, label: `Home`, email: `me@home.test`, connectedAt: 2 });
        expect(chat.account.value).toBe(`first`);

        addAccount(`claude`, { id: `first`, label: `Work`, email: `me@work.test`, connectedAt: 1 });
        expect(chat.account.value).toBe(`first`);
        expect(daemon.mock.calls.filter(([procedure]) => procedure === `agent.queueResume`)).toHaveLength(2);
    });

    it(`keeps each sandbox's pick to itself: an account id names a credential in one sandbox's store`, async () => {
        const chat = useChat();
        chat.active.value.selection.apply({ kind: `selectAccount`, account: `second` });
        await nextTick();

        activeSandboxId.value = `sb2`;
        resetSandboxScope();
        await loadAccountStatus();
        expect(chat.account.value).toBeUndefined();

        activeSandboxId.value = `sb1`;
        await reload();
        expect(chat.account.value).toBe(`second`);
    });

    it(`survives an account read that comes back EMPTY: a list is not a verdict on the user's choice`, async () => {
        const chat = useChat();
        chat.active.value.selection.apply({ kind: `selectAccount`, account: `second` });
        await nextTick();

        mockConnections({ accounts: () => [] });
        resetSandboxScope();
        await loadAccountStatus();
        expect(chat.account.value).toBe(`second`);

        mockConnections({ accounts: TWO });
        resetSandboxScope();
        await loadAccountStatus();
        expect(chat.account.value).toBe(`second`);
        chat.draft.value = `this tab is in use`;
        newChat();
        expect(chat.account.value).toBeUndefined();
    });

    it(`drops a disconnected account from the list, and keeps one the daemon refused to disconnect, saying why`, async () => {
        const chat = useChat();
        chat.setManagedProvider(`claude`);
        daemonAnswers((procedure, input) => {
            if (procedure !== `accounts.disconnect`) {
                return undefined;
            }
            return field(input, `id`) === `first` ? Promise.reject(daemonRefusal(500, `The credential store is read-only.`)) : Promise.resolve({ ok: true });
        });

        await chat.disconnect(`first`);
        expect(chat.managedAccounts.value.map((account) => account.id)).toEqual([`first`, `second`]);
        expect(chat.error.value).toBe(`The credential store is read-only.`);
        expect(chat.accountBusy.value).toBeUndefined();

        await chat.disconnect(`second`);
        expect(chat.managedAccounts.value.map((account) => account.id)).toEqual([`first`]);
        expect(chat.error.value).toBeNull();
    });

    it(`holds usage unread when its read fails, rather than reading every account as never used`, async () => {
        const chat = useChat();
        daemonAnswers((procedure) => (procedure === `system.usage` ? Promise.reject(new TypeError(`Failed to fetch`)) : undefined));
        await chat.loadUsage();
        expect(chat.usageLoaded.value).toBe(false);

        daemonAnswers((procedure) => (procedure === `system.usage` ? Promise.resolve({ accounts: [] }) : undefined));
        await chat.loadUsage();
        expect(chat.usageLoaded.value).toBe(true);
    });

    it(`moves an open chat off a pick the list no longer has back to auto, and remembers no pick for the next`, async () => {
        const chat = useChat();
        chat.active.value.selection.apply({ kind: `selectAccount`, account: `second` });
        await nextTick();

        mockConnections({ accounts: (provider) => (provider === `claude` ? [{ id: `first`, label: `Claude`, connectedAt: 1 }] : []) });
        resetSandboxScope();
        await loadAccountStatus();
        expect(chat.account.value).toBeUndefined();

        mockConnections({ accounts: TWO });
        resetSandboxScope();
        await loadAccountStatus();
        chat.draft.value = `this tab is in use`;
        newChat();
        expect(chat.account.value).toBeUndefined();
    });
});

// A history read that fails must say so: an empty menu reads as "you have no past chats".
describe(`the past-chats list`, () => {
    const PAST = [{ id: `s1`, title: `Yesterday's refactor`, updatedAt: 1 }];

    beforeEach(() => {
        resetSandboxScope();
    });

    it(`says why a read failed instead of listing nothing, and clears it once a read lands`, async () => {
        const chat = useChat();
        daemonAnswers((procedure) => (procedure === `sessions.list` ? Promise.resolve({ sessions: PAST }) : undefined));
        await chat.loadSessions();
        expect([chat.sessions.value, chat.sessionsFailure.value]).toEqual([PAST, undefined]);

        daemonAnswers((procedure) => (procedure === `sessions.list` ? Promise.reject(daemonRefusal(500, `The session store is unreadable.`)) : undefined));
        await chat.loadSessions(`refactor`);
        expect(chat.sessionsFailure.value).toBe(`The session store is unreadable.`);

        daemonAnswers((procedure) => (procedure === `sessions.list` ? Promise.resolve({ sessions: [] }) : undefined));
        await chat.loadSessions();
        expect([chat.sessions.value, chat.sessionsFailure.value]).toEqual([[], undefined]);
    });

    it(`says nothing about a read a newer one replaced`, async () => {
        const chat = useChat();
        daemonAnswers((procedure, _input, options) =>
            procedure === `sessions.list`
                ? new Promise((_answer, refuse) => options?.signal?.addEventListener(`abort`, () => refuse(new DOMException(`aborted`, `AbortError`))))
                : undefined,
        );
        const replaced = chat.loadSessions(`ref`);
        daemonAnswers((procedure) => (procedure === `sessions.list` ? Promise.resolve({ sessions: PAST }) : undefined));
        await Promise.all([replaced, chat.loadSessions(`refactor`)]);
        expect([chat.sessions.value, chat.sessionsFailure.value]).toEqual([PAST, undefined]);
    });
});

describe(`per-tab drafts`, () => {
    beforeEach(() => {
        storage.clear();
        resetSandboxScope();
    });

    it(`keeps each tab's draft through new-tab and switching back`, () => {
        const chat = useChat();
        const first = chat.active.value.conversationId;
        chat.draft.value = `hello A`;

        newChat();
        expect(chat.draft.value).toBe(``);

        chat.setActive(first);
        expect(chat.draft.value).toBe(`hello A`);
    });

    // Two windows of one browser bind the same chats. Words typed in the other one are shown here and left that
    // window's to write: taking them as an edit made here (this window's picks differ from the draft's) made both
    // windows write one draft, and the loser's conflict doubled the message.
    it(`shows words typed in another window without taking them as an edit made here`, async () => {
        const { receiveChatNote } = await import("./chatChannel");
        const chat = useChat();
        const id = chat.active.value.conversationId;
        chat.draft.value = `hello`;
        const editedAt = draftOf(id)!.editedAt + 1_000;

        receiveChatNote({
            sandbox: `sb1`,
            note: { kind: `drafts`, changed: [{ conversationId: id, text: `hello world`, attachments: [], since: 1, editedAt, pending: true }], gone: [] },
        });
        await nextTick();

        expect(chat.draft.value).toBe(`hello world`);
        expect(draftOf(id)).toMatchObject({ text: `hello world`, editedAt });
    });

    it(`restores tabs, drafts, attachment metadata, and the active tab from the persisted snapshot`, async () => {
        const chat = useChat();
        chat.draft.value = `draft one`;
        chat.attachments.value = [
            { id: `a1`, name: `pic.png`, path: `${STATE_DIR}/records/artifacts/attachments/u1/pic.png`, status: `done`, progress: 1 },
        ];
        newChat();
        chat.draft.value = `draft two`;
        await nextTick(); // flush the persistence watch

        resetSandboxScope(); // same restore path as a page refresh / sandbox switch-back
        const tabs = chat.conversations.value;
        expect(tabs).toHaveLength(2);
        expect(tabs[0]!.draft.value).toBe(`draft one`);
        expect(toRaw(tabs[0]!.attachments.value)).toMatchObject([
            { name: `pic.png`, path: `.intentic/records/artifacts/attachments/u1/pic.png`, status: `done` },
        ]);
        expect(tabs[1]!.draft.value).toBe(`draft two`);
        expect(chat.active.value).toBe(tabs[1]!);
    });

    it(`degrades a corrupt snapshot to a single fresh tab`, () => {
        storage.set(`intentic.chatTabs.sb1`, `not json`);
        resetSandboxScope();
        expect(useChat().conversations.value).toHaveLength(1);
        expect(useChat().draft.value).toBe(``);
    });

    it(`stamps a composer the first time it holds something unsent, and clears it when that goes`, async () => {
        const clock = jest.spyOn(Date, `now`).mockReturnValue(1_000);
        try {
            const chat = useChat();
            expect(chat.active.value.draftAt.value).toBeUndefined();

            chat.draft.value = `half a sentence`;
            await nextTick();
            expect(chat.active.value.draftAt.value).toBe(1_000);

            // Stamp doesn't move as the draft grows; a moving stamp would also churn draftEcho's publish key.
            clock.mockReturnValue(5_000);
            chat.draft.value = `half a sentence, then the other half`;
            await nextTick();
            expect(chat.active.value.draftAt.value).toBe(1_000);

            chat.draft.value = ``;
            await nextTick();
            expect(chat.active.value.draftAt.value).toBeUndefined();
        } finally {
            clock.mockRestore();
        }
    });

    it(`restores the age of a draft rather than re-stamping it as freshly written`, async () => {
        const clock = jest.spyOn(Date, `now`).mockReturnValue(1_000);
        try {
            useChat().draft.value = `half a sentence`;
            await nextTick(); // flush the stamp and the persistence watch

            clock.mockReturnValue(9_000);
            resetSandboxScope(); // same restore path as a page refresh
            await nextTick();

            expect(useChat().conversations.value[0]!.draftAt.value).toBe(1_000);
        } finally {
            clock.mockRestore();
        }
    });
});

// Composer pills (model/effort/thinking) belong to the chat they sit under. turnDefaults seeds a new conversation only;
// it never re-seeds an open one.
describe(`per-tab turn settings`, () => {
    beforeEach(() => {
        storage.clear();
        resetSandboxScope();
    });

    it(`gives each tab back the settings it was showing, not the last pick made anywhere`, async () => {
        const chat = useChat();
        chat.draft.value = `keep me`; // Content, so the focus-leave sweep doesn't reap this draft.
        chat.selectModel({ provider: `claude`, value: `claude-sonnet-4-5-20250929` });
        chat.effort.value = `medium`;
        chat.thinking.value = false;

        newChat();
        chat.draft.value = `and me`;
        chat.selectModel({ provider: `claude`, value: `claude-opus-4-1-20250805` });
        await nextTick(); // flush the persistence watch

        resetSandboxScope(); // the same restore path as a page refresh
        const tabs = chat.conversations.value;
        expect(tabs[0]!.selection.model.value).toBe(`claude-sonnet-4-5-20250929`);
        expect(tabs[0]!.selection.effort.value).toBe(`medium`);
        expect(tabs[0]!.selection.thinking.value).toBe(false);
        expect(tabs[1]!.selection.model.value).toBe(`claude-opus-4-1-20250805`);
    });

    // `max` effort requires thinking on; restore clamps invalid pairs the same way the constructor does.
    it(`clamps a restored effort the tab's provider can no longer run`, () => {
        storage.set(
            `intentic.chatTabs.sb1`,
            JSON.stringify({
                active: `t1`,
                tabs: [
                    {
                        conversationId: `t1`,
                        isolated: true,
                        draft: `x`,
                        provider: `claude`,
                        effort: `max`,
                        thinking: false,
                        fast: false,
                        attachments: [],
                    },
                ],
            }),
        );

        resetSandboxScope();

        expect(useChat().effort.value).toBe(`xhigh`);
    });
});

// Tab set belongs to the window it's open in (the daemon multiplexes per connection). Last-writer-wins on a shared key
// would leak one window's tabs into another's.
describe(`tab snapshots across windows and sandboxes`, () => {
    it(`restores workflow selection with the tab snapshot and clears it for an empty sandbox`, async () => {
        const chat = useChat();
        chat.draft.value = `keep this tab`;
        const focused = chat.activeId.value;
        chatRun.value = { runId: `run-1`, mode: `graph` };
        await nextTick();

        resetSandboxScope();

        expect(chat.activeId.value).toBe(focused);
        expect(chatRun.value).toEqual({ runId: `run-1`, mode: `graph` });
        storage.clear();
        resetSandboxScope();
        expect(chatRun.value).toBeUndefined();
    });
    // Simulates what another window would write: a snapshot naming conversations by id; each tab carries composer text
    // so it counts as real, not an untouched draft.
    const foreignSnapshot = (active: string, ids: readonly string[]): string =>
        JSON.stringify({
            active,
            tabs: ids.map((conversationId) => ({ conversationId, isolated: true, draft: `typed in another window`, attachments: [] })),
        });

    beforeEach(() => {
        storage.clear();
        resetSandboxScope();
    });

    it(`keeps a tab this window closed closed, whatever another window writes afterwards`, async () => {
        const chat = useChat();
        const kept = chat.active.value.conversationId;
        chat.draft.value = `keep me`; // Content, so the sweep doesn't reap this tab when focus moves to `closed`.
        const closed = newChat().conversationId;
        await nextTick();

        chat.closeTabs(new Set([closed]));
        await nextTick();

        // The other window is still on the pre-close set and persists it on its next change.
        local.set(`intentic.chatTabs.sb1`, foreignSnapshot(closed, [kept, closed]));

        resetSandboxScope(); // A reload (live-reload's or the user's).
        expect(chat.conversations.value.map((conversation) => conversation.conversationId)).toEqual([kept]);
    });

    it(`seeds a window with no tabs of its own from the last session's snapshot`, () => {
        session.clear();
        local.set(`intentic.chatTabs.sb1`, foreignSnapshot(`conv-b`, [`conv-a`, `conv-b`]));

        resetSandboxScope();
        const chat = useChat();
        expect(chat.conversations.value.map((conversation) => conversation.conversationId)).toEqual([`conv-a`, `conv-b`]);
        expect(chat.activeId.value).toBe(`conv-b`);
    });

    // The one-untouched-draft rule holds across a restore too: an empty isolated tab not holding focus doesn't come
    // back.
    it(`drops a restored "New agent" tab that isn't the one holding the focus`, () => {
        session.clear();
        local.set(
            `intentic.chatTabs.sb1`,
            JSON.stringify({
                active: `conv-real`,
                tabs: [
                    { conversationId: `conv-empty`, isolated: true, draft: ``, attachments: [] },
                    { conversationId: `conv-real`, isolated: true, draft: `carry on`, attachments: [] },
                ],
            }),
        );

        resetSandboxScope();
        const chat = useChat();
        expect(chat.conversations.value.map((conversation) => conversation.conversationId)).toEqual([`conv-real`]);
        expect(chat.activeId.value).toBe(`conv-real`);
    });

    // activeSandboxId flips a beat before sandboxScope's watch re-scopes the chat; anything written in between must
    // persist under the outgoing sandbox's key.
    it(`writes a tab snapshot under the sandbox its tabs came from, never the one being switched to`, async () => {
        const chat = useChat();
        chat.draft.value = `still typing in sandbox one`;
        await nextTick();

        activeSandboxId.value = `sb2`;
        chat.draft.value = `still typing in sandbox one, mid-switch`;
        await nextTick();

        resetSandboxScope(); // sandboxScope's watch, one flush later
        expect(chat.conversations.value).toHaveLength(1);
        expect(chat.draft.value).toBe(``);

        activeSandboxId.value = `sb1`;
        resetSandboxScope();
        expect(chat.draft.value).toBe(`still typing in sandbox one, mid-switch`);
    });
});

// All strip close actions (the tab x, Close Others/Right/All) land here. Invariant: the strip is never empty, and focus
// moves only when the focused tab is among those closed.
describe(`closing tabs`, () => {
    beforeEach(() => {
        storage.clear();
        resetSandboxScope();
    });

    // Four tabs, third active, each holding text so an untouched draft doesn't collapse them into one (setConversations
    // allows only one).
    const openFour = (): readonly [string, string, string, string] => {
        const chat = useChat();
        const ids: string[] = [];
        for (let at = 0; at < 4; at++) {
            const conversation = at === 0 ? chat.active.value : newChat();
            conversation.draft.value = `tab ${at}`;
            ids.push(conversation.conversationId);
        }
        chat.setActive(ids[2]!);
        return ids as [string, string, string, string];
    };

    it(`closes one tab and leaves the active one alone`, () => {
        const chat = useChat();
        const ids = openFour();

        chat.closeTabs(new Set([ids[0]!]));

        expect(chat.conversations.value.map((c) => c.conversationId)).toEqual([ids[1], ids[2], ids[3]]);
        expect(chat.activeId.value).toBe(ids[2]);
    });

    it(`closes every other tab and moves focus to the survivor`, () => {
        const chat = useChat();
        const ids = openFour();
        // Simulates Close Others from a right-click on the first tab, not the active one.
        chat.closeTabs(new Set([ids[1]!, ids[2]!, ids[3]!]));

        expect(chat.conversations.value.map((c) => c.conversationId)).toEqual([ids[0]]);
        expect(chat.activeId.value).toBe(ids[0]);
    });

    it(`closes the tabs to the right of the right-clicked one`, () => {
        const chat = useChat();
        const ids = openFour();

        chat.closeTabs(new Set([ids[2]!, ids[3]!])); // to the right of the second tab

        expect(chat.conversations.value.map((c) => c.conversationId)).toEqual([ids[0], ids[1]]);
        expect(chat.activeId.value).toBe(ids[1]);
    });

    // Focus returns to the tab held before this one, not the last in strip order (the rail sorts by lane).
    it(`hands the focus back to the most recently focused survivor when the focused tab closes`, () => {
        const chat = useChat();
        const ids = openFour(); // Focus history: visited in order, ending on the third.
        chat.setActive(ids[0]!);
        chat.setActive(ids[3]!);

        chat.closeTabs(new Set([ids[3]!]));

        expect(chat.activeId.value).toBe(ids[0]);
    });

    it(`replaces the strip with one fresh conversation when everything closes`, () => {
        const chat = useChat();
        const ids = openFour();

        chat.closeTabs(new Set(ids));

        expect(chat.conversations.value).toHaveLength(1);
        expect(chat.conversations.value[0]!.conversationId).not.toBeOneOf([...ids]);
        expect(chat.activeId.value).toBe(chat.conversations.value[0]!.conversationId);
        expect(chat.draft.value).toBe(``);
    });

    // A closed tab's unsent text is its conversation's draft, before and after the close: nothing moves, so the board
    // keeps a card for it and reopening finds the words where they were.
    it(`keeps a closing chat's unsent message as its draft, and shows it again when the chat is opened again`, async () => {
        const chat = useChat();
        const ids = openFour();
        const closing = chat.conversations.value.find((c) => c.conversationId === ids[1]!)!;
        closing.draft.value = `the half-written message`;
        await nextTick(); // the stamp that dates the message (the unsent-edge watch)

        chat.closeTabs(new Set([ids[1]!]));

        expect(chat.conversations.value.map((c) => c.conversationId)).toEqual([ids[0], ids[2], ids[3]]);
        expect(draftOf(ids[1]!)?.text).toBe(`the half-written message`);

        const back = openAgentConversation({ id: ids[1]!, provider: `claude`, harness: `native`, registered: false });

        expect(back.draft.value).toBe(`the half-written message`);
        expect(back.draftAt.value).toBe(draftOf(ids[1]!)?.since);
        // One draft, whatever the tab did: a second copy is how words went stale on the board, or came back sent.
        expect(heldDrafts.value.filter((draft) => draft.conversationId === ids[1]!)).toHaveLength(1);
    });

    it(`keeps no draft for a chat closed with an empty composer`, async () => {
        const chat = useChat();
        const ids = openFour();
        const closing = chat.conversations.value.find((c) => c.conversationId === ids[1]!)!;
        closing.draft.value = ``;
        await nextTick();

        chat.closeTabs(new Set([ids[1]!]));

        expect(draftOf(ids[1]!)).toBeUndefined();
    });

    it(`ignores ids that aren't open`, () => {
        const chat = useChat();
        const ids = openFour();

        chat.closeTabs(new Set([`c999`]));

        expect(chat.conversations.value.map((c) => c.conversationId)).toEqual([...ids]);
        expect(chat.activeId.value).toBe(ids[2]);
    });

    it(`ignores a click on a tab that is no longer open`, () => {
        const chat = useChat();
        const ids = openFour();
        chat.closeTabs(new Set([ids[0]!]));

        chat.setActive(ids[0]!);

        expect(chat.activeId.value).toBe(ids[2]);
        expect(chat.active.value.conversationId).toBe(ids[2]);
    });
});

// An untouched New agent tab (no text/attachment/queue/turn/name) exists only while focused; anything in it makes it
// real. Enforced synchronously in setConversations, not by a later reaper.
describe(`abandoned drafts`, () => {
    beforeEach(async () => {
        storage.clear();
        resetSandboxScope();
        await nextTick();
    });

    it(`closes an untouched New agent tab when focus leaves it: whitespace alone isn't text`, () => {
        const chat = useChat();
        const first = chat.active.value.conversationId;
        chat.draft.value = `real work`;
        const abandoned = newChat();
        abandoned.draft.value = `   `;

        chat.setActive(first);

        expect(chat.conversations.value.map((c) => c.conversationId)).toEqual([first]);
        expect(chat.activeId.value).toBe(first);
    });

    it(`keeps the tab once anything is in it: a half-typed draft is not abandoned`, async () => {
        const chat = useChat();
        const first = chat.active.value.conversationId;
        chat.draft.value = `real work`;
        const kept = newChat();
        kept.draft.value = `half a thought`;
        await nextTick();

        chat.setActive(first);
        await nextTick();

        expect(chat.conversations.value.map((c) => c.conversationId)).toEqual([first, kept.conversationId]);
    });

    // Caret still moves even though the tab is reused; startAgent asks for it regardless.
    it(`hands back the untouched draft already open instead of minting a second`, () => {
        const chat = useChat();
        chat.draft.value = `real work`;
        const first = newChat();

        const again = newChat();

        expect(again).toBe(first);
        expect(chat.conversations.value).toHaveLength(2);
        expect(chat.activeId.value).toBe(first.conversationId);
    });

    it(`focuses an untouched draft the press finds on another tab`, () => {
        const chat = useChat();
        const first = chat.active.value.conversationId;
        chat.draft.value = `real work`;
        const draft = newChat();
        // A conversation opened alongside it (fleet card, history row) takes focus but not the draft.
        const opened = openAgentConversation({ id: `agent-1`, provider: `claude`, harness: `native`, title: `Someone else's work` });
        expect(chat.conversations.value.map((c) => c.conversationId)).toEqual([first, opened.conversationId]);

        const pressed = newChat();

        expect(pressed).not.toBe(draft);
        expect(chat.activeId.value).toBe(pressed.conversationId);
    });

    // chatStrip answers from whichever window draws the chat: this window's own state while docked, the popped-out
    // window's echo while it isn't, never a blend.
    it(`answers for the strip from whichever window draws the chat`, async () => {
        const { chatStrip, previewOf } = await import("../panel/useChat-strip");
        const { receiveChatNote } = await import("./chatChannel");
        const { receiveFloatingNote } = await import("../../../workbench/window/floating");
        const chat = useChat();
        const own = chat.active.value.conversationId;
        chat.draft.value = `real work`;
        await nextTick();

        expect(chatStrip.value.active).toBe(own);
        expect(chatStrip.value.tabs.map((tab) => ({ id: tab.id, unsent: tab.unsent }))).toEqual([{ id: own, unsent: true }]);
        // The words follow the same window, on the channel of their own that keeps typing out of the strip.
        expect(previewOf(own)).toBe(`real work`);

        receiveFloatingNote({ kind: `here`, panel: `chat`, id: `w1`, since: 1 });
        receiveChatNote({
            sandbox: `sb1`,
            note: {
                kind: `strip`,
                owner: `w1`,
                revision: 1,
                strip: {
                    active: `far`,
                    panes: [`far`],
                    tabs: [
                        {
                            id: `far`,
                            registered: false,
                            standing: `draft`,
                            peek: false,
                            standIn: false,
                            serves: { agent: `claude`, harness: `native`, model: `` },
                            unsent: true,
                        },
                    ],
                },
            },
        });
        expect(chatStrip.value.active).toBe(`far`);
        expect(chatStrip.value.tabs.map((tab) => tab.id)).toEqual([`far`]);

        receiveFloatingNote({ kind: `gone`, panel: `chat`, id: `w1` });
        expect(chatStrip.value.active).toBe(own);
    });

    // A window not drawing the chat can't tell its shadow copy is empty vs. being typed into elsewhere, so it mints
    // fresh instead of reusing the shadow.
    it(`mints a fresh draft from a window that is not drawing the chat: its copy cannot tell empty from being typed into`, async () => {
        const { receiveFloatingNote } = await import("../../../workbench/window/floating");
        const chat = useChat();
        chat.draft.value = `real work`;
        const shadow = newChat();
        expect(draftConversation()).toBe(shadow);

        receiveFloatingNote({ kind: `here`, panel: `chat`, id: `w1`, since: 1 });
        try {
            const pressed = draftConversation();
            expect(pressed).not.toBe(shadow);
            expect(chat.conversations.value.map((c) => c.conversationId)).toContain(shadow.conversationId);
        } finally {
            receiveFloatingNote({ kind: `gone`, panel: `chat`, id: `w1` });
        }
    });

    it(`leaves a draft the fleet has registered alone: that tab is a real agent now`, async () => {
        const chat = useChat();
        const first = chat.active.value.conversationId;
        chat.draft.value = `real work`;
        const registered = newChat();
        registered.registered.value = true;
        await nextTick();

        chat.setActive(first);
        await nextTick();

        expect(chat.conversations.value.map((c) => c.conversationId)).toEqual([first, registered.conversationId]);
    });
});

// Conversation.peek: a look opened by a plain click (fleet card/history row); swept when focus moves on unless the
// reader claims it.
describe(`chats opened for a look`, () => {
    beforeEach(async () => {
        storage.clear();
        resetSandboxScope();
        await nextTick();
    });

    // The board's plain click, as every window's summons applies it (useAgents.open with `peek`).
    const peekAgent = (id: string) =>
        reveal({
            verb: `show`,
            entries: [agentTabOf({ id, provider: `claude`, harness: `native`, title: `Agent ${id}` })],
            focus: id,
            caret: false,
            peek: true,
        })!;

    // First tab, holding text so the focus-leave sweep has no claim on it.
    const working = (): string => {
        const chat = useChat();
        chat.draft.value = `real work`;
        return chat.active.value.conversationId;
    };

    it(`sweeps the looked-at chat when the next card takes the focus`, () => {
        const chat = useChat();
        const first = working();
        peekAgent(`agent-a`);

        peekAgent(`agent-b`);

        expect(chat.conversations.value.map((conversation) => conversation.conversationId)).toEqual([first, `agent-b`]);
        expect(chat.activeId.value).toBe(`agent-b`);
    });

    it(`keeps it the moment words land in its composer`, async () => {
        const chat = useChat();
        const first = working();
        const looked = peekAgent(`agent-a`);

        looked.draft.value = `while I'm here`;
        await nextTick();

        expect(looked.peek.value).toBe(false);
        chat.setActive(first);
        expect(chat.conversations.value.map((conversation) => conversation.conversationId)).toEqual([first, `agent-a`]);
    });

    // A stored draft shown on opening is the chat as it was left, not the reader acting on it: the look still goes, and
    // the words stay the sandbox's draft for the next time it opens.
    it(`still sweeps a looked-at chat whose only words are the draft it opened on`, async () => {
        const chat = useChat();
        const first = working();
        writeDraft(`agent-a`, { text: `left for later`, attachments: [] });
        const looked = peekAgent(`agent-a`);
        await nextTick();

        expect(looked.draft.value).toBe(`left for later`);
        expect(looked.peek.value).toBe(true);
        chat.setActive(first);
        expect(chat.conversations.value.map((conversation) => conversation.conversationId)).toEqual([first]);
        expect(draftOf(`agent-a`)?.text).toBe(`left for later`);
    });

    it(`keeps it when a pick is made in it: acting on a chat is not looking at one`, () => {
        const chat = useChat();
        const first = working();
        const looked = peekAgent(`agent-a`);

        looked.selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `claude-sonnet-4-5` } });

        expect(looked.peek.value).toBe(false);
        chat.setActive(first);
        expect(chat.conversations.value.map((conversation) => conversation.conversationId)).toEqual([first, `agent-a`]);
    });

    // Same verb behind the board card's pin and the right-click's Keep Open row (summon.ts's `keep`).
    it(`keeps it when the pin is pressed`, () => {
        const chat = useChat();
        const first = working();
        peekAgent(`agent-a`);

        chat.keepChat(`agent-a`);

        chat.setActive(first);
        expect(chat.conversations.value.map((conversation) => conversation.conversationId)).toEqual([first, `agent-a`]);
    });

    it(`keeps it when it is given a column of its own`, () => {
        const chat = useChat();
        const first = working();
        const looked = peekAgent(`agent-a`);

        chat.openBeside(`agent-a`);

        expect(looked.peek.value).toBe(false);
        chat.setActive(first);
        expect(chat.conversations.value.map((conversation) => conversation.conversationId)).toEqual([first, `agent-a`]);
    });

    it(`leaves a kept chat kept, however often it is looked at`, () => {
        const chat = useChat();
        const first = working();
        const opened = openAgentConversation({ id: `agent-a`, provider: `claude`, harness: `native`, title: `Someone's work` });

        peekAgent(`agent-a`);

        expect(opened.peek.value).toBe(false);
        chat.setActive(first);
        expect(chat.conversations.value.map((conversation) => conversation.conversationId)).toEqual([first, `agent-a`]);
    });

    // Same snapshot a reload uses (useChat-tabs): the peek flag rides along when the panel moves windows.
    it(`carries the mark through the snapshot the panel is handed off with`, async () => {
        const chat = useChat();
        const first = working();
        peekAgent(`agent-a`);
        await nextTick();

        resetSandboxScope();

        expect(chat.conversations.value.map((conversation) => conversation.conversationId)).toEqual([first, `agent-a`]);
        expect(chat.active.value.peek.value).toBe(true);
    });
});

// The other way into the peek slot: a chat the roster has finished with is released back into it, so the sweep the
// suite above pins takes it with no press at all. The rail is a working set; the board keeps the card either way.
describe(`chats the roster has finished with`, () => {
    beforeEach(async () => {
        storage.clear();
        resetSandboxScope();
        await nextTick();
    });

    // First tab, holding text so the focus-leave sweep has no claim on it.
    const working = (): string => {
        const chat = useChat();
        chat.draft.value = `real work`;
        return chat.active.value.conversationId;
    };

    const finishedChat = (id: string) => openAgentConversation({ id, provider: `claude`, harness: `native`, title: `Shipped it` });

    it(`releases a kept chat, and the next focus move sweeps it`, () => {
        const chat = useChat();
        const first = working();
        const done = finishedChat(`agent-a`);

        chat.releaseDone(new Set([`agent-a`]));

        expect(done.peek.value).toBe(true);
        chat.setActive(first);
        expect(chat.conversations.value.map((conversation) => conversation.conversationId)).toEqual([first]);
    });

    // The two-stage fade: the card goes italic under the reader rather than vanishing from under them.
    it(`leaves it in place while it is the chat being read`, () => {
        const chat = useChat();
        working();
        const done = finishedChat(`agent-a`);

        chat.releaseDone(new Set([`agent-a`]));
        chat.setActive(`agent-a`);

        expect(chat.conversations.value.map((conversation) => conversation.conversationId)).toContain(`agent-a`);
        expect(done.peek.value).toBe(true);
    });

    it(`never takes one with words still unsent`, async () => {
        const chat = useChat();
        const first = working();
        const done = finishedChat(`agent-a`);
        done.draft.value = `half an answer`;
        await nextTick();

        chat.releaseDone(new Set([`agent-a`]));

        expect(done.peek.value).toBe(false);
        chat.setActive(first);
        expect(chat.conversations.value.map((conversation) => conversation.conversationId)).toEqual([first, `agent-a`]);
    });

    it(`stops leaving once the pin is pressed`, () => {
        const chat = useChat();
        const first = working();
        finishedChat(`agent-a`);
        chat.releaseDone(new Set([`agent-a`]));

        chat.keepChat(`agent-a`);

        chat.setActive(first);
        expect(chat.conversations.value.map((conversation) => conversation.conversationId)).toEqual([first, `agent-a`]);
    });

    // The roster repeats its whole verdict every frame; only the first telling may act on a chat.
    it(`does not undo that pin when the roster says the same thing again`, () => {
        const chat = useChat();
        const first = working();
        const done = finishedChat(`agent-a`);
        chat.releaseDone(new Set([`agent-a`]));
        chat.keepChat(`agent-a`);

        chat.releaseDone(new Set([`agent-a`]));

        expect(done.peek.value).toBe(false);
        chat.setActive(first);
        expect(chat.conversations.value.map((conversation) => conversation.conversationId)).toEqual([first, `agent-a`]);
    });

    // A split is a deliberate "keep both of these up": releasing one would close it the moment the focus crossed.
    it(`never releases one the reader has put in a column beside another`, () => {
        const chat = useChat();
        const first = working();
        const done = finishedChat(`agent-a`);
        chat.setPanes([first, `agent-a`]);

        chat.releaseDone(new Set([`agent-a`]));

        expect(done.peek.value).toBe(false);
        chat.setActive(first);
        expect(chat.conversations.value.map((conversation) => conversation.conversationId)).toEqual([first, `agent-a`]);
    });

    it(`lets it go with the column it was being read in`, () => {
        const chat = useChat();
        const first = working();
        finishedChat(`agent-a`);
        chat.setPanes([first, `agent-a`]);
        chat.setActive(`agent-a`);
        chat.releaseDone(new Set([`agent-a`]));

        chat.closePane(`agent-a`);

        expect(chat.conversations.value.map((conversation) => conversation.conversationId)).toEqual([first]);
    });
});

// Conversation.standIn: the empty composer a panel always shows when nothing else is open.
describe(`the blank left when the last chat closes`, () => {
    beforeEach(async () => {
        storage.clear();
        resetSandboxScope();
        await nextTick();
    });

    it(`is what a window with no tabs to restore opens on`, () => {
        expect(unaskedDraft(useChat().active.value)).toBe(true);
    });

    it(`is what a close that takes the last card leaves behind`, () => {
        const chat = useChat();
        // Opens a kept chat first so the initial blank is swept, making this close genuinely the last card.
        const kept = openAgentConversation({ id: `agent-a`, provider: `claude`, harness: `native`, title: `Someone's work` });

        chat.closeTabs(new Set([kept.conversationId]));

        const left = chat.active.value;
        expect(chat.conversations.value.map((conversation) => conversation.conversationId)).toEqual([left.conversationId]);
        expect(left.conversationId).not.toBe(kept.conversationId);
        expect(unaskedDraft(left)).toBe(true);
    });

    it(`stops being one the moment something is typed in it`, async () => {
        const blank = useChat().active.value;

        blank.draft.value = `fix the login redirect`;
        await nextTick();

        expect(unaskedDraft(blank)).toBe(false);
    });

    it(`becomes a chat the user started when New agent is pressed on it`, () => {
        const blank = useChat().active.value;

        expect(draftConversation().conversationId).toBe(blank.conversationId);
        expect(unaskedDraft(blank)).toBe(false);
    });

    it(`comes back a blank through the snapshot the panel is handed off with`, async () => {
        const chat = useChat();
        const blank = chat.active.value.conversationId;
        await nextTick();

        resetSandboxScope();

        expect(chat.conversations.value.map((conversation) => conversation.conversationId)).toEqual([blank]);
        expect(unaskedDraft(chat.active.value)).toBe(true);
    });
});

// Opens by durable conversation/worktree identity, not session id. No provider gate: the daemon records what it
// streams, so every provider's session is readable the same way.
// What each fixture agent's session is bound to, keyed by conversation id to mirror the route.
const SESSION_BINDINGS: Record<string, { provider: string; harness: string; account?: string }> = {
    a1: { provider: `gemini`, harness: `native`, account: `acct-work` },
    a2: { provider: `codex`, harness: `claude-code`, account: `acct-work` },
    a3: { provider: `codex`, harness: `native`, account: `acct-work` },
    a4: { provider: `claude`, harness: `native`, account: `acct-work` },
    // The chat somebody switched accounts in: minted on `acct-work`, regardless of the tab's own pick.
    a6: { provider: `claude`, harness: `native`, account: `acct-work` },
};

describe(`opening a fleet agent`, () => {
    beforeEach(() => {
        storage.clear();
        resetSandboxScope();
        // No run in flight: the attach probe stands down and the stored transcript paints.
        daemonAnswers((procedure, input) =>
            procedure === `agents.transcript`
                ? Promise.resolve({
                      sessionId: `current-sdk-session`,
                      // Session binding rides with the id; taken as given, not filled from the tab.
                      ...SESSION_BINDINGS[String(field(input, `id`))],
                      messages: [
                          { role: `user`, text: `What model are you?` },
                          { role: `assistant`, text: `Gemini.` },
                      ],
                      from: 0,
                      more: false,
                  })
                : undefined,
        );
    });

    it(`replays a finished Gemini agent's transcript, no native runtime means its session is the SDK store's`, async () => {
        const conversation = openAgentConversation({ id: `a1`, sessionId: `sess-g`, provider: `gemini`, harness: `native` });

        await waitFor(() => expect(conversation.transcript.messages.value).toHaveLength(2));
        expect(daemon).toHaveBeenCalledWith(`agents.transcript`, { id: `a1` }, { context: { at: undefined } });
        expect(conversation.transcript.messages.value[1]).toMatchObject({ role: `assistant`, text: `Gemini.` });
        expect(conversation.session.value?.id).toBe(`current-sdk-session`);
    });

    it(`replays a Codex agent routed under the Claude Code harness`, async () => {
        const conversation = openAgentConversation({ id: `a2`, sessionId: `sess-c`, provider: `codex`, harness: `claude-code` });

        await waitFor(() => expect(conversation.transcript.messages.value).toHaveLength(2));
        expect(daemon).toHaveBeenCalledWith(`agents.transcript`, { id: `a2` }, { context: { at: undefined } });
        expect(conversation.session.value?.id).toBe(`current-sdk-session`);
    });

    it(`reconciles an already-open tab to a workspace conversation's registered placement`, () => {
        const existing = useChat().active.value;
        expect(existing.isolated.value).toBe(true);

        const opened = openAgentConversation({ id: existing.conversationId, provider: `claude`, harness: `native` });

        expect(opened).toBe(existing);
        expect(opened.registered.value).toBe(true);
        expect(opened.isolated.value).toBe(false);
    });

    it(`opens on the settings the agent ran with, leaving the tab that made the picks alone`, () => {
        const chat = useChat();
        chat.draft.value = `mine`; // Content, so this tab survives losing the focus to the agent.
        chat.selectModel({ provider: `claude`, value: `claude-fable-5` });
        chat.thinking.value = true;

        const conversation = openAgentConversation({
            id: `a4`,
            sessionId: `sess-s`,
            provider: `claude`,
            harness: `native`,
            model: `claude-sonnet-4-5-20250929`,
            effort: `medium`,
            thinking: false,
            fast: false,
        });

        expect(conversation.selection.model.value).toBe(`claude-sonnet-4-5-20250929`);
        expect(conversation.selection.effort.value).toBe(`medium`);
        expect(conversation.selection.thinking.value).toBe(false);
        expect(chat.conversations.value[0]!.selection.model.value).toBe(`claude-fable-5`);
    });

    it(`falls back to the remembered picks for an agent that has run nothing to describe`, () => {
        const chat = useChat();
        chat.selectModel({ provider: `claude`, value: `claude-fable-5` });

        expect(openAgentConversation({ id: `a5`, provider: `claude`, harness: `native`, registered: false }).selection.model.value).toBe(
            `claude-fable-5`,
        );
    });

    it(`replays a NATIVE Codex agent: the daemon holds what it streamed, whatever ran the turn`, async () => {
        const conversation = openAgentConversation({ id: `a3`, sessionId: `sess-n`, provider: `codex`, harness: `native` });

        await waitFor(() => expect(conversation.transcript.messages.value).toHaveLength(2));
        expect(daemon).toHaveBeenCalledWith(`agents.transcript`, { id: `a3` }, { context: { at: undefined } });
    });

    // A tab's account pick and its session's account can differ, most commonly after switching accounts mid-chat (e.g.
    // following a spent allowance).
    // An unpinned tab takes the account the daemon says served the session (Conversation.bindSession), so the picker
    // and the chip agree and the next send can resume.
    it(`pins a tab that opened unpinned to the account the daemon says its session ran on`, async () => {
        // A tab opened unpinned is on auto: nothing seeds it.
        const conversation = openAgentConversation({ id: `a4`, sessionId: `sess-s`, provider: `claude`, harness: `native` });
        expect(conversation.selection.account.value).toBeUndefined();

        await waitFor(() => expect(conversation.session.value?.account).toBe(`acct-work`));

        expect(conversation.selection.account.value).toBe(`acct-work`);
    });

    // The tab's account is this window's memory of where the conversation ran, and the daemon's session says where it
    // runs now. Left on the tab's, the next message went out on it, retiring the session for an account nobody picked.
    it(`binds a reopened session to the account the daemon recorded, not to the tab's pick`, async () => {
        const conversation = openAgentConversation({
            id: `a6`,
            sessionId: `sess-b`,
            provider: `claude`,
            harness: `native`,
            // The pick this tab was left on, which is NOT what its last turn ran under.
            account: `acct-personal`,
        });

        await waitFor(() => expect(conversation.session.value?.id).toBe(`current-sdk-session`));
        expect(conversation.session.value?.account).toBe(`acct-work`);
        expect(conversation.selection.account.value).toBe(`acct-work`);

        // Onto the account that holds the session: nothing is retired, so there is nothing to announce.
        conversation.selection.apply({ kind: `selectAccount`, account: `acct-work` });
        expect(conversation.transcript.messages.value.some((message) => message.role === `notice`)).toBe(false);

        // Away from it again: that genuinely costs a fresh session, so it says so.
        conversation.selection.apply({ kind: `selectAccount`, account: `acct-personal` });
        expect(
            conversation.transcript.messages.value.some((message) => message.role === `notice` && message.text.startsWith(`Switched to Claude`)),
        ).toBe(true);
    });
});

// `registered` outlives an archive or a dropped roster; it must not outlive the daemon truly discarding the entry, or
// the tab becomes an unreachable ghost draft.
describe(`a tab whose agent the fleet no longer has`, () => {
    beforeEach(() => {
        storage.clear();
        resetSandboxScope();
        // 404 on this exact id, unlike an archive (entry kept) or an unreachable daemon (throw).
        daemonAnswers((procedure) => (procedure === `agents.transcript` ? Promise.reject(daemonRefusal(404)) : undefined));
    });

    it(`stops claiming the agent, so an empty one leaves the strip with the focus`, async () => {
        const chat = useChat();
        const first = chat.active.value.conversationId;
        chat.draft.value = `real work`;
        const ghost = openAgentConversation({ id: `discarded-agent`, provider: `claude`, harness: `claude-code` });

        await waitFor(() => expect(ghost.registered.value).toBe(false));
        chat.setActive(first);

        expect(chat.conversations.value.map((c) => c.conversationId)).toEqual([first]);
    });

    it(`keeps one that has a transcript: the work is still readable, the fleet claim is not`, async () => {
        const chat = useChat();
        const kept = openAgentConversation({ id: `discarded-with-work`, provider: `claude`, harness: `claude-code`, title: `Ship the thing` });
        kept.transcript.restoreMessages([{ role: `user`, text: `do the thing` }]);

        await waitFor(() => expect(kept.registered.value).toBe(false));

        expect(chat.conversations.value).toContain(kept);
        expect(kept.transcript.messages.value).toHaveLength(1);
    });
});

// Claude's API rejects `max` effort with thinking off (a 400 surfaced only as `unknown`). Both fields persist into
// turnDefaults, so the toggle is where the pair gets repaired.
describe(`effort/thinking pairing`, () => {
    beforeEach(() => {
        storage.clear();
        resetSandboxScope();
    });

    it(`clamps a 'max' effort down when extended thinking is switched off, and persists the clamp`, () => {
        const chat = useChat();
        chat.effort.value = `max`;

        chat.thinking.value = false;
        expect(chat.effort.value).toBe(`xhigh`);

        // The next new conversation seeds from turnDefaults; it must not inherit the pair the API rejects.
        newChat();
        expect(chat.effort.value).toBe(`xhigh`);
    });

    it(`leaves 'max' alone while thinking stays on`, () => {
        const chat = useChat();
        chat.effort.value = `max`;
        chat.thinking.value = true;
        expect(chat.effort.value).toBe(`max`);
    });
});

// Which open chats are on screen, and in which columns (ChatPanel renders one pane per id). Switching is not opening:
// everything that moves focus swaps the focused column and leaves the rest.
describe(`chat panes`, () => {
    beforeEach(() => {
        storage.clear();
        resetSandboxScope();
    });

    // Three tabs with content, so none is the untouched draft the strip would reap; the first is focused.
    const openThree = (): readonly [string, string, string] => {
        const chat = useChat();
        const ids: string[] = [];
        for (let at = 0; at < 3; at++) {
            const conversation = at === 0 ? chat.active.value : newChat();
            conversation.draft.value = `tab ${at}`;
            ids.push(conversation.conversationId);
        }
        chat.setActive(ids[0]!);
        return ids as [string, string, string];
    };

    it(`starts as one pane, holding the focused chat`, () => {
        const chat = useChat();
        expect(chat.panes.value).toEqual([chat.activeId.value]);
    });

    it(`gives a chat a column of its own beside the focused one, and the focus with it`, () => {
        const chat = useChat();
        const ids = openThree();

        chat.openBeside(ids[1]!);

        expect(chat.panes.value).toEqual([ids[0], ids[1]]);
        expect(chat.activeId.value).toBe(ids[1]);
    });

    it(`swaps the focused pane rather than adding one when a chat is merely selected`, () => {
        const chat = useChat();
        const ids = openThree();
        chat.openBeside(ids[1]!); // panes [0, 1], focus on 1

        chat.setActive(ids[2]!);

        expect(chat.panes.value).toEqual([ids[0], ids[2]]);
        expect(chat.activeId.value).toBe(ids[2]);
    });

    it(`only moves the focus when the selected chat already has a pane`, () => {
        const chat = useChat();
        const ids = openThree();
        chat.openBeside(ids[1]!);

        chat.setActive(ids[0]!);

        expect(chat.panes.value).toEqual([ids[0], ids[1]]);
        expect(chat.activeId.value).toBe(ids[0]);
    });

    it(`takes a chat's column back without closing the chat`, () => {
        const chat = useChat();
        const ids = openThree();
        chat.openBeside(ids[1]!);

        chat.closePane(ids[1]!);

        expect(chat.panes.value).toEqual([ids[0]]);
        expect(chat.conversations.value.map((c) => c.conversationId)).toEqual([...ids]);
        expect(chat.activeId.value).toBe(ids[0]);
    });

    it(`refuses to close the last pane`, () => {
        const chat = useChat();
        const ids = openThree();

        chat.closePane(ids[0]!);

        expect(chat.panes.value).toEqual([ids[0]]);
    });

    it(`drops a pane whose tab is closed`, () => {
        const chat = useChat();
        const ids = openThree();
        chat.openBeside(ids[1]!);

        chat.closeTabs(new Set([ids[1]!]));

        expect(chat.panes.value).toEqual([ids[0]]);
        expect(chat.activeId.value).toBe(ids[0]);
    });

    // Keeps the focused chat, since the click already moved focus there; every other pane's column is given back,
    // nothing closed.
    it(`collapses to the focused chat alone`, () => {
        const chat = useChat();
        const ids = openThree();
        chat.openBeside(ids[1]!);
        chat.openBeside(ids[2]!); // panes [0, 1, 2], focus on 2

        chat.setActive(ids[0]!); // the plain click: focus moves, the columns are still up
        chat.collapsePanes();

        expect(chat.panes.value).toEqual([ids[0]]);
        expect(chat.activeId.value).toBe(ids[0]);
        expect(chat.conversations.value.map((c) => c.conversationId)).toEqual([...ids]);
    });

    it(`leaves a single pane alone`, () => {
        const chat = useChat();
        const ids = openThree();

        chat.collapsePanes();

        expect(chat.panes.value).toEqual([ids[0]]);
    });

    // A multi-selection is a set: chats already on screen keep their columns; pane order is insertion order, not the
    // rail's.
    it(`keeps existing columns and appends the newcomers when a selection lands`, () => {
        const chat = useChat();
        const ids = openThree();
        chat.openBeside(ids[2]!); // panes [0, 2]

        chat.setPanes([ids[2]!, ids[1]!, ids[0]!]); // the same three, named in a different order

        expect(chat.panes.value).toEqual([ids[0], ids[2], ids[1]]);
    });

    // Claim the column before opening the chat, or opening would take the focused pane's column first.
    it(`keeps the chat being read when a not-yet-open chat claims a column first`, () => {
        const chat = useChat();
        const ids = openThree();
        const arriving = `agent-from-the-board`;

        chat.openBeside(arriving);
        openAgentConversation({ id: arriving, provider: `claude`, harness: `native` });

        expect(chat.panes.value).toEqual([ids[0], arriving]);
        expect(chat.activeId.value).toBe(arriving);
    });

    it(`gives the whole panel to a new chat rather than one column of a split`, () => {
        const chat = useChat();
        const ids = openThree();
        chat.openBeside(ids[1]!);
        expect(chat.panes.value).toEqual([ids[0], ids[1]]);

        const fresh = newChat();

        expect(chat.panes.value).toEqual([fresh.conversationId]);
        expect(chat.activeId.value).toBe(fresh.conversationId);
        expect(chat.conversations.value.map((conversation) => conversation.conversationId)).toEqual([...ids, fresh.conversationId]);
    });

    it(`gives the whole panel back when New agent hands over the draft it already opened`, () => {
        const chat = useChat();
        const ids = openThree();
        const fresh = newChat();
        // Simulates a Shift-range on the rail, focus on the draft: its one way to survive a second pane.
        chat.setPanes([fresh.conversationId, ids[1]!]);
        expect(chat.panes.value).toEqual([fresh.conversationId, ids[1]]);

        const again = newChat();

        expect(again.conversationId).toBe(fresh.conversationId);
        expect(chat.panes.value).toEqual([fresh.conversationId]);
    });

    it(`comes back from a reload with its columns, in the order they were left`, async () => {
        const chat = useChat();
        const ids = openThree();
        chat.openBeside(ids[2]!);
        await nextTick();

        resetSandboxScope();

        expect(useChat().panes.value).toEqual([ids[0], ids[2]]);
    });

    it(`reconciles a restored pane set against the tabs that actually restored`, () => {
        session.clear();
        local.set(
            `intentic.chatTabs.sb1`,
            JSON.stringify({
                active: `conv-a`,
                panes: [`conv-a`, `conv-gone`, `conv-b`],
                tabs: [
                    { conversationId: `conv-a`, isolated: true, draft: `one`, attachments: [] },
                    { conversationId: `conv-b`, isolated: true, draft: `two`, attachments: [] },
                ],
            }),
        );

        resetSandboxScope();

        expect(useChat().panes.value).toEqual([`conv-a`, `conv-b`]);
    });

    it(`restores a snapshot that names no panes as the focused chat alone`, () => {
        session.clear();
        local.set(
            `intentic.chatTabs.sb1`,
            JSON.stringify({
                active: `conv-b`,
                tabs: [
                    { conversationId: `conv-a`, isolated: true, draft: `one`, attachments: [] },
                    { conversationId: `conv-b`, isolated: true, draft: `two`, attachments: [] },
                ],
            }),
        );

        resetSandboxScope();

        expect(useChat().panes.value).toEqual([`conv-b`]);
    });
});

// A running turn isn't in the daemon's record (only settled turns are); a record-based redraw must not overwrite it.
// Pinned below: hydration runs one pass at a time, and a replay stands down for a live turn.
describe(`hydrating a conversation whose turn is still running`, () => {
    // The record: the turn before the live one, which is all a settling-time record can hold.
    const RECORDED = {
        sessionId: `sess-live`,
        messages: [
            { role: `user`, text: `reword the notice` },
            { role: `assistant`, text: `Reworded and verified.` },
        ],
        from: 0,
        more: false,
    } as const;

    // A run parked on its plan card: head, one patch, no `end`; the stream stays open as long as the agent waits on the
    // user.
    const parkedRun = (): ReadableStream<AttachFrame> =>
        new ReadableStream<AttachFrame>({
            start(controller) {
                controller.enqueue({
                    kind: `attached`,
                    run: `r1`,
                    startedAt: 1000,
                    seq: 0,
                    rows: [{ role: `user`, text: `add the reconcile engine`, sentAt: 1000 }],
                });
                controller.enqueue({
                    kind: `patch`,
                    seq: 1,
                    patch: {
                        op: `append`,
                        row: { role: `assistant`, text: ``, plan: { requestId: `p1`, text: `# Reconcile engine\n\nStep 1`, status: `pending` } },
                    },
                });
            },
        });

    // The typewriter and frame buffer drain via requestAnimationFrame; run it synchronously so a landed frame is
    // visible before an assertion reads the transcript.
    beforeEach(() => {
        stubGlobal(`requestAnimationFrame`, (callback: FrameRequestCallback): number => {
            callback(0);
            return 0;
        });
        stubGlobal(`cancelAnimationFrame`, () => {});
        storage.clear();
        resetSandboxScope();
    });

    afterEach(() => {
        unstubAllGlobals();
    });

    it(`asks the daemon nothing for a draft it never filed, so the pane shows no loading state`, async () => {
        const procedures: string[] = [];
        daemonAnswers((procedure) => {
            procedures.push(procedure);
            return undefined;
        });
        const conversation = useChat().active.value;
        const loadingSeen: boolean[] = [];
        const stop = watch(conversation.transcript.loading, (loading) => loadingSeen.push(loading));

        hydrateOnce(conversation);
        await new Promise((resolve) => setTimeout(resolve, 0));
        stop();

        expect(loadingSeen).not.toContain(true);
        expect(procedures.filter((procedure) => procedure.startsWith(`agent`) || procedure.startsWith(`sessions`))).toEqual([]);
    });

    it(`runs one pass at a time, so a second trigger cannot answer about a tab the first has moved on`, async () => {
        let reads = 0;
        daemonAnswers((procedure) => {
            if (procedure === `agents.transcript`) {
                reads += 1;
                return Promise.resolve(RECORDED);
            }
            return undefined;
        });

        const conversation = openAgentConversation({ id: `hydrated-twice`, provider: `claude`, harness: `native` });
        hydrateOnce(conversation);

        await waitFor(() => expect(conversation.transcript.messages.value).toHaveLength(2));
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(reads).toBe(1);
    });

    // "Still fetching this conversation…" stood for minutes over a read that never answered: Retry asks again rather
    // than waiting on the hung pass, which a plain trigger would.
    it(`asks again on Retry while the first read still hangs, and paints what the second answers`, async () => {
        let reads = 0;
        daemonAnswers((procedure) => {
            if (procedure === `agents.transcript`) {
                reads += 1;
                return reads === 1 ? new Promise<never>(() => undefined) : Promise.resolve(RECORDED);
            }
            return undefined;
        });

        const conversation = openAgentConversation({ id: `hung-read`, provider: `claude`, harness: `native` });
        hydrateOnce(conversation);
        await waitFor(() => expect(reads).toBe(1));
        hydrateOnce(conversation);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(reads).toBe(1);

        retryHydrate(conversation);
        await waitFor(() => expect(conversation.transcript.messages.value).toHaveLength(2));
        expect(reads).toBe(2);
    });

    // The first read gives up only after Retry's answered: it speaks for a pass no longer the tab's, so it must not mark
    // the transcript the second one painted as unreadable, which nothing would clear.
    it(`lets a replaced read that fails late say nothing over what the retry painted`, async () => {
        let reads = 0;
        let giveUp = (): void => undefined;
        daemonAnswers((procedure) => {
            if (procedure === `agents.transcript`) {
                reads += 1;
                return reads === 1
                    ? new Promise<never>((_resolve, reject) => {
                          giveUp = () => reject(new Error(`Your sandbox didn't answer in time.`));
                      })
                    : Promise.resolve(RECORDED);
            }
            return undefined;
        });

        const conversation = openAgentConversation({ id: `late-failure`, provider: `claude`, harness: `native` });
        hydrateOnce(conversation);
        await waitFor(() => expect(reads).toBe(1));
        retryHydrate(conversation);
        await waitFor(() => expect(conversation.transcript.messages.value).toHaveLength(2));

        giveUp();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(conversation.transcript.refresh.value).toBeUndefined();
        expect(conversation.transcript.messages.value).toHaveLength(2);
    });

    // A probe that finds the turn already owned elsewhere reports "not attached", not "nothing running"; the fallback
    // replay must not treat that as nothing running.
    it(`leaves a live turn alone when the stored replay lands after another stream engaged`, async () => {
        const conversation = useChat().active.value;
        // A tab with a transcript already on it: the record is only re-read on the fall-back path.
        conversation.registered.value = true;
        conversation.transcript.restoreMessages(RECORDED.messages);

        // Attaches first, resolves last: by then the stream below owns the turn, so this probe stands down.
        let releaseProbe = (): void => undefined;
        const probed = new Promise<void>((resolve) => {
            releaseProbe = resolve;
        });
        let attaches = 0;
        daemonAnswers((procedure) => {
            if (procedure === `agents.transcript`) {
                return Promise.resolve(RECORDED);
            }
            if (procedure !== `agent.attach`) {
                return undefined;
            }
            attaches += 1;
            return attaches === 1 ? probed.then(parkedRun) : Promise.resolve(parkedRun());
        });

        hydrateOnce(conversation);
        await waitFor(() => expect(attaches).toBe(1));
        void conversation.turn.reattach();
        await waitFor(() => expect(conversation.transcript.messages.value.some((message) => message.plan !== undefined)).toBe(true));

        releaseProbe();
        // Mock resolving isn't the redraw; that's a further microtask, so assert after both awaits.
        await new Promise((resolve) => setTimeout(resolve, 0));
        await nextTick();

        expect(conversation.turn.streaming.value).toBe(true);
        expect(conversation.transcript.messages.value.map((message) => message.text)).toContain(`add the reconcile engine`);
        expect(conversation.transcript.messages.value.find((message) => message.plan !== undefined)?.plan?.status).toBe(`pending`);
    });
});

// ONE WAY BACK TO THE SANDBOX. Where the rows name themselves, a tab keeps a cursor (where its copy of the record ends)
// and every catch-up reads only what the record gained since, adds it where it belongs, and attaches only to a run the
// sandbox says is live, instead of reading the latest page whole and probing for a run on every look.
describe(`catching a conversation up from where its copy of the record ends`, () => {
    const page = (rows: { role: `user` | `assistant`; text: string; rowId: string }[], extra: Record<string, unknown>) => ({ messages: rows, ...extra });
    const OPENING = page(
        [
            { role: `user`, text: `reword the notice`, rowId: `u1` },
            { role: `assistant`, text: `Reworded.`, rowId: `a1` },
        ],
        { from: 0, more: false, through: 2 },
    );

    beforeEach(() => {
        stubGlobal(`requestAnimationFrame`, (callback: FrameRequestCallback): number => {
            callback(0);
            return 0;
        });
        stubGlobal(`cancelAnimationFrame`, () => {});
        storage.clear();
        resetSandboxScope();
    });

    afterEach(() => {
        unstubAllGlobals();
    });

    it(`reads only what the record gained since, adds it, and attaches only to a run the sandbox says is live`, async () => {
        const reads: unknown[] = [];
        let attaches = 0;
        daemonAnswers((procedure, input) => {
            if (procedure === `agents.transcript`) {
                reads.push(input);
                if (reads.length === 1) {
                    return Promise.resolve(OPENING);
                }
                // Another window ran a turn meanwhile; a third is running now. Read again once that one ended (the run's
                // end asks), the record has nothing new and nothing runs.
                if (reads.length > 2) {
                    return Promise.resolve(page([], { from: 4, more: true, through: 4, continuous: true }));
                }
                return Promise.resolve(
                    page(
                        [
                            { role: `user`, text: `and the docs`, rowId: `u2` },
                            { role: `assistant`, text: `Done.`, rowId: `a2` },
                        ],
                        { from: 2, more: true, through: 4, continuous: true, live: `r3` },
                    ),
                );
            }
            if (procedure === `agent.attach`) {
                attaches += 1;
                return Promise.resolve(
                    new ReadableStream<AttachFrame>({
                        start(controller) {
                            controller.enqueue({ kind: `attached`, run: `r3`, startedAt: 1000, seq: 0, rows: [{ role: `user`, text: `now the tests`, rowId: `u3`, run: `r3` }] });
                            controller.enqueue({ kind: `end` });
                            controller.close();
                        },
                    }),
                );
            }
            return undefined;
        });

        const conversation = openAgentConversation({ id: `cursor-read`, provider: `claude`, harness: `native` });
        hydrateOnce(conversation);
        await waitFor(() => expect(conversation.transcript.messages.value).toHaveLength(2));
        await new Promise((resolve) => setTimeout(resolve, 0));
        // The sandbox said nothing runs: nothing was asked to attach.
        expect(attaches).toBe(0);
        const drawn = conversation.transcript.messages.value;

        hydrateOnce(conversation);
        await waitFor(() => expect(conversation.transcript.messages.value.map((message) => message.text)).toEqual([`reword the notice`, `Reworded.`, `and the docs`, `Done.`, `now the tests`]));
        expect(reads[1]).toEqual({ id: `cursor-read`, after: 2, afterRow: `a1` });
        expect(attaches).toBe(1);
        // The followed run's end asks the record once more, which carries on from where the merge left the cursor.
        await waitFor(() => expect(reads).toHaveLength(3));
        expect(reads[2]).toEqual({ id: `cursor-read`, after: 4, afterRow: `a2` });
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(attaches).toBe(1);
        // What was already drawn stayed drawn: the same rows, not a redraw of the record.
        expect(conversation.transcript.messages.value[0]).toBe(drawn[0]);
        expect(conversation.transcript.messages.value[1]).toBe(drawn[1]);
        expect(conversation.transcript.cursor()).toEqual({ after: 4, afterRow: `a2` });
    });

    it(`redraws whole when the record no longer runs through the cursor, a rewind elsewhere`, async () => {
        let reads = 0;
        daemonAnswers((procedure) => {
            if (procedure !== `agents.transcript`) {
                return undefined;
            }
            reads += 1;
            return Promise.resolve(
                reads === 1 ? OPENING : page([{ role: `user`, text: `reword it again`, rowId: `u9` }], { from: 0, more: false, through: 1, continuous: false }),
            );
        });

        const conversation = openAgentConversation({ id: `rewound-elsewhere`, provider: `claude`, harness: `native` });
        hydrateOnce(conversation);
        await waitFor(() => expect(conversation.transcript.messages.value).toHaveLength(2));
        await new Promise((resolve) => setTimeout(resolve, 0));
        hydrateOnce(conversation);
        await waitFor(() => expect(conversation.transcript.messages.value.map((message) => message.text)).toEqual([`reword it again`]));
        expect(conversation.transcript.cursor()).toEqual({ after: 1, afterRow: `u9` });
    });

    it(`looks once more after a pass in flight, for what was asked about while it was out`, async () => {
        const answers: ((value: unknown) => void)[] = [];
        let reads = 0;
        daemonAnswers((procedure) => {
            if (procedure !== `agents.transcript`) {
                return undefined;
            }
            reads += 1;
            if (reads === 1) {
                return Promise.resolve(OPENING);
            }
            return new Promise((resolve) => answers.push(resolve));
        });

        const conversation = openAgentConversation({ id: `asked-again`, provider: `claude`, harness: `native` });
        hydrateOnce(conversation);
        await waitFor(() => expect(conversation.transcript.messages.value).toHaveLength(2));
        await new Promise((resolve) => setTimeout(resolve, 0));
        hydrateOnce(conversation);
        await waitFor(() => expect(reads).toBe(2));
        // Asked twice more while that read is out: one more pass once it lands, not two, and not none.
        hydrateOnce(conversation);
        hydrateOnce(conversation);
        answers[0]!(page([], { from: 2, more: true, through: 2, continuous: true }));
        await waitFor(() => expect(reads).toBe(3));
        answers[1]!(page([], { from: 2, more: true, through: 2, continuous: true }));
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(reads).toBe(3);
    });
});

// pickUp used to arm only in the window that watched the turn stop; every other path got nothing. The daemon now
// records how the last turn ended (ending), and hydration adopts it.
describe(`opening a session whose last turn stopped short`, () => {
    const STOPPED = {
        sessionId: `sess-stopped`,
        ending: { reason: `stopped` },
        messages: [
            { role: `user`, text: `rewrite the reconcile engine` },
            { role: `assistant`, text: `Started on the reducer.` },
        ],
        from: 0,
        more: false,
    } as const;

    // The record answers the transcript read; nothing is running, so the attach probe finds no turn.
    const daemonReads = (body: unknown): void => {
        daemonAnswers((procedure) => (procedure === `agents.transcript` ? Promise.resolve(body) : undefined));
    };

    beforeEach(() => {
        storage.clear();
        resetSandboxScope();
    });

    it(`offers the continuation on a tab that never watched the turn stop`, async () => {
        daemonReads(STOPPED);

        const conversation = openAgentConversation({ id: `stopped-elsewhere`, provider: `claude`, harness: `native` });
        hydrateOnce(conversation);

        await waitFor(() => expect(conversation.transcript.messages.value).toHaveLength(2));
        // `stopped` and nothing more: a bare record says the turn didn't finish and nothing else.
        await waitFor(() => expect(conversation.pickUp.value).toEqual({ reason: `stopped` }));
    });

    // A spent-allowance ending is a wait, not a crash: the daemon holds the turn, so the offer must read as a held
    // re-run, not a fresh "Continue" message, and needs the reset instant.
    it(`offers the held re-run on a chat reopened after a spent allowance`, async () => {
        daemonReads({ ...STOPPED, ending: { reason: `limit`, resetsAt: 4_200, held: { ran: false } } });

        const conversation = openAgentConversation({ id: `spent-overnight`, provider: `claude`, harness: `native` });
        hydrateOnce(conversation);

        await waitFor(() => expect(conversation.transcript.messages.value).toHaveLength(2));
        // Seconds on the wire, milliseconds here: pick-up compares every instant against Date.now().
        await waitFor(() => expect(conversation.pickUp.value).toEqual({ reason: `limit`, readyAt: 4_200_000, held: { ran: false } }));
    });

    // A booking the daemon already made rides the record as its own instant, so a tab reopened hours later counts down
    // to what will actually happen rather than re-deriving it from the allowance.
    it(`carries the daemon's own booking on a chat reopened after it was armed`, async () => {
        daemonReads({ ...STOPPED, ending: { reason: `limit`, resetsAt: 9_000, nextAt: 9_000, held: { ran: true }, scheduled: true } });

        const conversation = openAgentConversation({ id: `booked-for-the-reset`, provider: `claude`, harness: `native` });
        hydrateOnce(conversation);

        await waitFor(() => expect(conversation.transcript.messages.value).toHaveLength(2));
        await waitFor(() =>
            expect(conversation.pickUp.value).toEqual({
                reason: `limit`,
                readyAt: 9_000_000,
                nextAt: 9_000_000,
                booked: true,
                held: { ran: true },
            }),
        );
    });

    it(`says nothing about a conversation whose last turn ended on its own`, async () => {
        daemonReads({ sessionId: `sess-done`, messages: STOPPED.messages, from: 0, more: false });

        const conversation = openAgentConversation({ id: `finished-cleanly`, provider: `claude`, harness: `native` });
        hydrateOnce(conversation);

        await waitFor(() => expect(conversation.transcript.messages.value).toHaveLength(2));
        expect(conversation.pickUp.value).toBeUndefined();
    });

    for (const forward of [false, true]) {
        it(`clears the limit offer after a scheduled continuation finished unseen, reading ${forward ? `forward` : `the whole page`}`, async () => {
            const heldRows = STOPPED.messages.map((row, index) => ({ ...row, rowId: `held-${index}` }));
            const finishedRows = [{ role: `assistant`, text: `Reconcile engine finished and verified.`, rowId: `finished` }];
            let finished = false;
            daemonAnswers((procedure) => {
                if (procedure !== `agents.transcript`) {
                    return undefined;
                }
                if (finished) {
                    const page = { messages: forward ? finishedRows : [...heldRows, ...finishedRows], from: forward ? 2 : 0, more: forward };
                    return Promise.resolve(forward ? { ...page, through: 3, continuous: true } : page);
                }
                const page = {
                    messages: forward ? heldRows : STOPPED.messages,
                    from: 0,
                    more: false,
                    ending: { reason: `limit`, resetsAt: 9_000, nextAt: 9_000, held: { ran: true }, scheduled: true },
                };
                return Promise.resolve(forward ? { ...page, through: 2 } : page);
            });

            const conversation = openAgentConversation({ id: `finished-after-limit-${forward}`, provider: `codex`, harness: `native` });
            hydrateOnce(conversation);
            await waitFor(() => expect(conversation.pickUp.value).toEqual({ reason: `limit`, readyAt: 9_000_000, nextAt: 9_000_000, booked: true, held: { ran: true } }));
            await new Promise((resolve) => setTimeout(resolve, 0));

            // The browser slept through the entire resumed run: no attach ever cleared the old offer.
            finished = true;
            refreshAfterSleep(conversation);
            await waitFor(() => expect(conversation.transcript.messages.value.map((message) => message.text)).toEqual([...STOPPED.messages.map((row) => row.text), finishedRows[0]!.text]));
            expect(conversation.pickUp.value).toBeUndefined();
            expect(conversation.turn.streaming.value).toBe(false);
            expect(daemon.mock.calls.filter(([procedure]) => procedure === `agent.resume` || procedure === `agent.run`)).toEqual([]);
        });

        it(`keeps a newer local turn's limit when an older ${forward ? `forward read` : `page read`} answers without an ending`, async () => {
            const rows = STOPPED.messages.map((row, index) => ({ ...row, rowId: `row-${index}` }));
            const answer = Promise.withResolvers<unknown>();
            let reads = 0;
            daemonAnswers((procedure) => {
                if (procedure !== `agents.transcript`) {
                    return undefined;
                }
                reads += 1;
                if (reads > 1) {
                    return answer.promise;
                }
                const page = { ...STOPPED, messages: forward ? rows : STOPPED.messages };
                return Promise.resolve(forward ? { ...page, through: 2 } : page);
            });
            const conversation = openAgentConversation({ id: `newer-limit-${forward}`, provider: `codex`, harness: `native` });
            hydrateOnce(conversation);
            await waitFor(() => expect(conversation.pickUp.value).toEqual({ reason: `stopped` }));
            await new Promise((resolve) => setTimeout(resolve, 0));

            refreshAfterSleep(conversation);
            await waitFor(() => expect(reads).toBe(2));
            runningTurn(conversation.turn);
            conversation.failures.apply({ kind: `error`, code: `rate_limit`, message: `Usage limit reached.`, resetsAt: 12_000, held: { ran: true } });
            conversation.turn.phase.value = { kind: `idle`, accepted: true };
            const page = { messages: forward ? [] : rows, from: forward ? 2 : 0, more: forward };
            answer.resolve(forward ? { ...page, through: 2, continuous: true } : page);

            await waitFor(() => expect(conversation.transcript.refresh.value).toBeUndefined());
            expect(conversation.pickUp.value).toEqual({ reason: `limit`, readyAt: 12_000_000, held: { ran: true } });
        });
    }

    it(`keeps the limit offer when only the SDK session store answered`, async () => {
        daemonAnswers((procedure) => (procedure === `sessions.get` ? Promise.resolve({ messages: STOPPED.messages }) : undefined));
        const conversation = openAgentConversation({ id: `sdk-session-fallback`, provider: `codex`, harness: `native` });
        conversation.session.value = { id: `sdk-session`, provider: `codex`, harness: `native`, account: undefined };
        conversation.pickUp.value = { reason: `limit`, held: { ran: true } };

        hydrateOnce(conversation);
        await waitFor(() => expect(conversation.transcript.messages.value).toHaveLength(2));
        expect(conversation.pickUp.value).toEqual({ reason: `limit`, held: { ran: true } });
    });

    // A pickUp the stream already armed outranks the record: it knows the turn is held and the reset instant, which a
    // flattened `stopped` would lose.
    it(`keeps what the stream armed instead of flattening it to a bare stop`, async () => {
        daemonReads(STOPPED);

        const conversation = openAgentConversation({ id: `stopped-on-a-limit`, provider: `claude`, harness: `native` });
        const spent = { reason: `limit`, readyAt: 4_000, held: { ran: true } } as const;
        conversation.pickUp.value = spent;
        hydrateOnce(conversation);

        await waitFor(() => expect(conversation.transcript.messages.value).toHaveLength(2));
        expect(conversation.pickUp.value).toEqual(spent);
    });

    it(`refuses to offer a continuation over a transcript that never painted`, async () => {
        daemonReads({ ...STOPPED, messages: [] });

        const conversation = openAgentConversation({ id: `stopped-but-empty`, provider: `claude`, harness: `native` });
        hydrateOnce(conversation);

        await waitFor(() => expect(daemon.mock.calls.some(([procedure]) => procedure === `agents.transcript`)).toBe(true));
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(conversation.transcript.messages.value).toHaveLength(0);
        expect(conversation.pickUp.value).toBeUndefined();
    });
});

// The cut gesture is the transcript's; what tab the user lands in, what it holds, and whether anything ran live here.
describe(`forking at a cut`, () => {
    beforeEach(() => {
        storage.clear();
        resetSandboxScope();
        daemon.mockClear();
    });

    // Four bubbles, two of them prompts the daemon still holds a state for: a conversation reopened from history.
    const seed = (): ReturnType<typeof useChat> => {
        const chat = useChat();
        chat.active.value.transcript.restoreMessages([
            { role: `user`, text: `first`, checkpointId: `snap-1` },
            { role: `assistant`, text: `one` },
            { role: `user`, text: `second`, checkpointId: `snap-2` },
            { role: `assistant`, text: `two` },
        ]);
        return chat;
    };

    it(`opens a new tab holding the prompt below the cut, and sends nothing`, () => {
        const chat = seed();
        const source = chat.active.value;

        chat.forkAt(2, `now`);

        expect(chat.conversations.value).toHaveLength(2);
        const fork = chat.active.value;
        expect(fork).not.toBe(source);
        expect(fork.transcript.messages.value.map((message) => message.text)).toEqual([`first`, `one`]);
        expect(fork.draft.value).toBe(`second`);
        expect(daemon).not.toHaveBeenCalled();
        expect(source.transcript.messages.value.map((message) => message.text)).toEqual([`first`, `one`, `second`, `two`]);
    });

    it(`forks the whole conversation with an empty composer`, () => {
        const chat = seed();

        chat.forkAt(4, `now`);

        const fork = chat.active.value;
        expect(fork.transcript.messages.value.map((message) => message.text)).toEqual([`first`, `one`, `second`, `two`]);
        expect(fork.draft.value).toBe(``);
    });

    it(`isolates a fork that asks for the files as they were`, () => {
        const chat = seed();
        chat.active.value.isolated.value = false;

        chat.forkAt(2, `then`);

        expect(chat.active.value.isolated.value).toBe(true);
    });

    it(`leaves a fork asking for today's files where its source was working`, () => {
        const chat = seed();
        chat.active.value.isolated.value = false;

        chat.forkAt(2, `now`);
        expect(chat.active.value.isolated.value).toBe(false);

        chat.setActive(chat.conversations.value[0]!.conversationId);
        chat.active.value.isolated.value = true;
        chat.forkAt(2, `now`);
        expect(chat.active.value.isolated.value).toBe(true);
    });

    it(`refuses a cut out of range`, () => {
        const chat = seed();

        chat.forkAt(9, `now`);
        expect(chat.conversations.value).toHaveLength(1);
    });

    // Turns above the cut are settled, so forking mid-turn is safe; moving files under a live agent is not, so that
    // combination is refused until the turn ends.
    it(`forks the chat while a turn runs, and refuses to move files under it`, () => {
        const chat = seed();
        runningTurn(chat.active.value.turn);

        chat.forkAt(2, `then`);
        expect(chat.conversations.value).toHaveLength(1);

        chat.forkAt(2, `now`);
        expect(chat.conversations.value).toHaveLength(2);
    });
});

// Picking a model in one draft is a statement about that draft and the next new chat's default, never about other open
// drafts.
describe(`unsent drafts keep their own picks`, () => {
    beforeEach(() => {
        storage.clear();
        resetSandboxScope();
    });

    const bothConnected = (): void => {
        mockConnections({
            accounts: (provider) =>
                provider === `claude` || provider === `cursor` ? [{ id: `a-${provider}`, label: `Personal`, connectedAt: 0 }] : [],
        });
    };

    it(`leaves the other drafts alone when one of them picks a different model`, async () => {
        bothConnected();
        const chat = useChat();
        await loadAccountStatus();
        endpointsLoaded.value = true;
        await nextTick();

        const first = chat.active.value;
        first.draft.value = `first task`;
        first.selection.apply({ kind: `selectModel`, pick: { provider: `cursor`, value: `composer-2.5` } });

        const second = newChat();
        second.draft.value = `second task`;
        second.selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `claude-opus-5` } });
        await nextTick();

        expect([first.selection.provider.value, first.selection.model.value]).toEqual([`cursor`, `composer-2.5`]);

        // A routine connection refresh (runs on a timer) must not drag the first draft onto the last pick.
        await refreshConnections(true);
        await nextTick();
        expect([first.selection.provider.value, first.selection.model.value]).toEqual([`cursor`, `composer-2.5`]);
    });

    it(`gives every draft its own pick back after a reload`, async () => {
        bothConnected();
        const chat = useChat();
        await loadAccountStatus();
        endpointsLoaded.value = true;
        await nextTick();

        chat.active.value.draft.value = `first task`;
        chat.active.value.selection.apply({ kind: `selectModel`, pick: { provider: `cursor`, value: `composer-2.5` } });
        const second = newChat();
        second.draft.value = `second task`;
        second.selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `claude-opus-5` } });
        await nextTick();

        resetSandboxScope(); // the same restore path as a page refresh
        await loadAccountStatus();
        endpointsLoaded.value = true;
        await nextTick();

        expect(chat.conversations.value.map((tab) => [tab.selection.provider.value, tab.selection.model.value])).toEqual([
            [`cursor`, `composer-2.5`],
            [`claude`, `claude-opus-5`],
        ]);
    });

    // Choosing a different model while staying on the same provider is still a pick; it must move the
    // remembered-provider pointer too, not just a provider switch.
    it(`opens a new agent on the last model picked, even when that pick kept the provider`, async () => {
        bothConnected();
        const chat = useChat();
        await loadAccountStatus();
        endpointsLoaded.value = true;
        await nextTick();

        const prepared = chat.active.value;
        prepared.draft.value = `first task`;
        prepared.selection.apply({ kind: `selectModel`, pick: { provider: `cursor`, value: `composer-2.5` } });

        // A second draft, switched to Claude: what leaves the remembered provider pointing elsewhere.
        const second = newChat();
        second.draft.value = `second task`;
        second.selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `claude-opus-5` } });

        chat.setActive(prepared.conversationId);
        prepared.selection.apply({ kind: `selectModel`, pick: { provider: `cursor`, value: `composer-2.5-fast` } });
        await nextTick();

        const fresh = new Conversation();
        expect([fresh.selection.provider.value, fresh.selection.model.value]).toEqual([`cursor`, `composer-2.5-fast`]);
    });

    // A chat the app moved off an unreachable provider returns to its own provider once reachable again, not to
    // whatever was picked elsewhere meanwhile.
    it(`returns only the chat the app moved, and only to the provider it was moved off`, async () => {
        const chat = useChat();
        const stranded = chat.active.value;
        stranded.draft.value = `written while Claude was down`;
        stranded.selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `claude-opus-5` } });

        const beside = newChat();
        beside.draft.value = `prepared on Cursor`;
        beside.selection.apply({ kind: `selectModel`, pick: { provider: `cursor`, value: `composer-2.5` } });

        // Only Cursor answers: the Claude draft cannot send, so the app parks it there.
        mockConnections({ accounts: (provider) => (provider === `cursor` ? [{ id: `cur`, label: `Cursor`, connectedAt: 0 }] : []) });
        await loadAccountStatus();
        endpointsLoaded.value = true;
        await nextTick();
        expect(stranded.selection.provider.value).toBe(`cursor`);
        expect([beside.selection.provider.value, beside.selection.model.value]).toEqual([`cursor`, `composer-2.5`]);

        bothConnected();
        await refreshConnections(true);
        await nextTick();
        expect([stranded.selection.provider.value, stranded.selection.model.value]).toEqual([`claude`, `claude-opus-5`]);
        expect([beside.selection.provider.value, beside.selection.model.value]).toEqual([`cursor`, `composer-2.5`]);
    });

    // New agent hands back an untouched draft rather than minting a twin, and re-seeds it from the latest pick so it
    // isn't stuck on stale defaults.
    it(`re-seeds the empty draft New agent hands back, so it opens on the latest pick`, async () => {
        bothConnected();
        const chat = useChat();
        await loadAccountStatus();
        endpointsLoaded.value = true;
        await nextTick();

        const prepared = chat.active.value;
        prepared.draft.value = `first task`;
        prepared.selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `claude-opus-5` } });

        // The empty draft the strip keeps, minted while Claude was the remembered pick.
        const empty = newChat();
        expect([empty.selection.provider.value, empty.selection.model.value]).toEqual([`claude`, `claude-opus-5`]);

        // A pick made since, in the other chat; focus stays on the empty draft so it isn't swept meanwhile.
        prepared.selection.apply({ kind: `selectModel`, pick: { provider: `cursor`, value: `composer-2.5` } });

        const started = draftConversation();
        expect(started.conversationId).toBe(empty.conversationId);
        expect([started.selection.provider.value, started.selection.model.value]).toEqual([`cursor`, `composer-2.5`]);
    });

    // Two Claude drafts parked on Cursor by one outage each return to the model they were moved off, not the provider's
    // most-recently-picked one.
    it(`gives each displaced draft back the model it was moved off, not the provider's latest`, async () => {
        const chat = useChat();
        const opus = chat.active.value;
        opus.draft.value = `the opus task`;
        opus.selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `claude-opus-5` } });

        const sonnet = newChat();
        sonnet.draft.value = `the sonnet task`;
        sonnet.selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `claude-sonnet-4-5-20250929` } });

        mockConnections({ accounts: (provider) => (provider === `cursor` ? [{ id: `cur`, label: `Cursor`, connectedAt: 0 }] : []) });
        await loadAccountStatus();
        endpointsLoaded.value = true;
        await nextTick();
        expect([opus.selection.provider.value, sonnet.selection.provider.value]).toEqual([`cursor`, `cursor`]);

        bothConnected();
        await refreshConnections(true);
        await nextTick();
        expect(opus.selection.model.value).toBe(`claude-opus-5`);
        expect(sonnet.selection.model.value).toBe(`claude-sonnet-4-5-20250929`);
    });

    // A chat opened while its own provider is down is born on a substitute (rememberedProviderFor); that's the same
    // displacement, owed the same return.
    it(`returns a chat that OPENED on a substitute once its own provider is back`, async () => {
        const chat = useChat();
        chat.active.value.selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `claude-opus-5` } });
        mockConnections({ accounts: (provider) => (provider === `cursor` ? [{ id: `cur`, label: `Cursor`, connectedAt: 0 }] : []) });
        await loadAccountStatus();
        endpointsLoaded.value = true;
        await nextTick();

        // Opened during the outage: Claude is the pick, Cursor is what can answer.
        const born = newChat();
        born.draft.value = `written during the outage`;
        expect(born.selection.provider.value).toBe(`cursor`);

        bothConnected();
        await refreshConnections(true);
        await nextTick();
        expect([born.selection.provider.value, born.selection.model.value]).toEqual([`claude`, `claude-opus-5`]);
    });
});

// After a sleep the app's reads die in flight while it still believes the sandbox is reachable: a PC's chats would not
// open for minutes ("Could not open that conversation." in red under a painted transcript), and a phone's running chats
// opened on "Start a conversation" until a relaunch. What a read that did not answer leaves behind is pinned here.
describe(`a read of a chat that does not answer`, () => {
    const reachable = sandboxReachable;
    const SAVED = [
        { role: `user`, text: `map the bonus maps` },
        { role: `assistant`, text: `Mapped three of five.` },
    ] as const;
    // A first turn still running: the settled record has nothing yet, and everything shown comes over the attach.
    const EMPTY_RECORD = { messages: [], from: 0, more: false } as const;
    const liveRun = (): ReadableStream<AttachFrame> =>
        new ReadableStream<AttachFrame>({
            start(controller) {
                controller.enqueue({ kind: `attached`, run: `r1`, startedAt: 1000, seq: 0, rows: [{ role: `user`, text: `plan the migration`, sentAt: 1000 }] });
            },
        });
    // The network giving way under a request, as a fetch reports it: no status, nothing the daemon said.
    const dropped = (): Promise<never> => Promise.reject(new TypeError(`Failed to fetch`));

    beforeEach(() => {
        stubGlobal(`requestAnimationFrame`, (callback: FrameRequestCallback): number => {
            callback(0);
            return 0;
        });
        stubGlobal(`cancelAnimationFrame`, () => {});
        storage.clear();
        resetSandboxScope();
    });
    afterEach(() => {
        reachable.value = false;
        unstubAllGlobals();
    });

    it(`reads a running first turn it could not attach to as not loaded, never as an empty chat`, async () => {
        let attaches = 0;
        daemonAnswers((procedure) => {
            if (procedure === `agents.transcript`) {
                return Promise.resolve(EMPTY_RECORD);
            }
            if (procedure === `agent.attach`) {
                attaches += 1;
                return attaches === 1 ? dropped() : Promise.resolve(liveRun());
            }
            return undefined;
        });
        const conversation = openAgentConversation({ id: `first-turn`, provider: `claude`, harness: `native` });
        hydrateOnce(conversation);

        await waitFor(() => expect(conversation.transcript.refresh.value).toEqual({ kind: `failed` }));
        expect(conversation.transcript.messages.value).toEqual([]);
        expect(conversation.error.value).toBeNull();
        // Offline as far as this window knows, so nothing asks again by itself: the pane says the read failed.
        expect(conversation.transcript.loading.value).toBe(false);

        retryHydrate(conversation);
        await waitFor(() => expect(conversation.transcript.messages.value.map((message) => message.text)).toEqual([`plan the migration`]));
        expect(conversation.transcript.refresh.value).toBeUndefined();
        conversation.turn.abort();
    });

    it(`asks again by itself on a climbing wait, still loading meanwhile, when the sandbox reads as reachable`, async () => {
        jest.useFakeTimers();
        reachable.value = true;
        let attaches = 0;
        daemonAnswers((procedure) => {
            if (procedure === `agents.transcript`) {
                return Promise.resolve(EMPTY_RECORD);
            }
            if (procedure === `agent.attach`) {
                attaches += 1;
                return attaches === 1 ? dropped() : Promise.resolve(liveRun());
            }
            return undefined;
        });
        // The ladder draws each wait between its floor and the next rung; a draw of 0 is the floor.
        const draw = jest.spyOn(Math, `random`).mockReturnValue(0);
        try {
            const conversation = openAgentConversation({ id: `first-turn-retried`, provider: `claude`, harness: `native` });
            hydrateOnce(conversation);
            await waitFor(() => expect(conversation.transcript.refresh.value).toEqual({ kind: `failed` }));
            expect(conversation.transcript.loading.value).toBe(true);
            expect(attaches).toBe(1);

            await advanceTimersByTimeAsync(2_000);
            await waitFor(() => expect(conversation.transcript.messages.value.map((message) => message.text)).toEqual([`plan the migration`]));
            expect(attaches).toBe(2);
            expect(conversation.transcript.refresh.value).toBeUndefined();
            conversation.turn.abort();
        } finally {
            draw.mockRestore();
        }
    });

    it(`keeps a painted transcript and says it is the saved copy, with the read's own reason, not the red error line`, async () => {
        let reads = 0;
        daemonAnswers((procedure) => {
            if (procedure === `agents.transcript`) {
                reads += 1;
                return reads === 1 ? Promise.reject(new Error(`Your sandbox didn't answer in time.`)) : Promise.resolve({ ...EMPTY_RECORD, messages: SAVED });
            }
            return undefined;
        });
        const conversation = openAgentConversation({ id: `painted`, provider: `claude`, harness: `native` });
        conversation.transcript.restoreMessages([{ role: `user`, text: `map the bonus maps` }]);
        hydrateOnce(conversation);

        await waitFor(() => expect(conversation.transcript.refresh.value).toEqual({ kind: `failed`, reason: `Your sandbox didn't answer in time.` }));
        expect(conversation.error.value).toBeNull();
        expect(conversation.transcript.messages.value.map((message) => message.text)).toEqual([`map the bonus maps`]);

        retryHydrate(conversation);
        await waitFor(() => expect(conversation.transcript.messages.value.map((message) => message.text)).toEqual(SAVED.map((row) => row.text)));
        expect(conversation.transcript.refresh.value).toBeUndefined();
    });

    it(`says it is reconnecting over what is painted after a long sleep, until the sandbox answers`, async () => {
        let answer = (): void => undefined;
        daemonAnswers((procedure) => {
            if (procedure === `agents.transcript`) {
                return new Promise((resolve) => {
                    answer = () => resolve({ ...EMPTY_RECORD, messages: SAVED });
                });
            }
            return undefined;
        });
        const conversation = openAgentConversation({ id: `slept`, provider: `claude`, harness: `native` });
        conversation.transcript.restoreMessages([{ role: `user`, text: `map the bonus maps` }]);

        refreshAfterSleep(conversation);
        expect(conversation.transcript.refresh.value).toEqual({ kind: `reconnecting` });
        await waitFor(() => expect(daemon.mock.calls.some(([procedure]) => procedure === `agents.transcript`)).toBe(true));
        answer();

        await waitFor(() => expect(conversation.transcript.refresh.value).toBeUndefined());
        expect(conversation.transcript.messages.value.map((message) => message.text)).toEqual(SAVED.map((row) => row.text));
    });
});
