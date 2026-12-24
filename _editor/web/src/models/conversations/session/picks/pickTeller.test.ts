import { SANDBOX_ROUTE_NAMES } from "@intentic/sandbox-contract";
import type { ConversationQueue } from "@intentic/sandbox-contract/schemas/agent";
import type { ResumeRouting } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { waitFor } from "@intentic/testing/bun";
import { ref, shallowRef } from "vue";
import { SandboxHttpError } from "../../../../client/sandbox/sandboxHttpError";
import type { SandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import { setDaemonRoutes } from "../../../../client/sandbox/useDaemonRoutes";
import { fakeSandboxRpc } from "../../../../testing/sandboxRpcFake";
import type { SessionRef } from "../../run/turnRequest";
import { PickTeller } from "./pickTeller";

// How the sandbox hears a pick: whole and at once (agent.pick), a running turn being no reason to wait, and in the three
// pieces an older sandbox knows it by.

const pick = jest.fn<SandboxRpc["agent"]["pick"]>();
const switchAccount = jest.fn<SandboxRpc["agent"]["switchAccount"]>();
const queueReroute = jest.fn<SandboxRpc["agent"]["queueReroute"]>();
const rpc = fakeSandboxRpc({ agent: { pick, switchAccount, queueReroute } });

const ON_OPUS: ResumeRouting = { agent: `claude`, harness: `native`, model: `opus`, effort: `high`, account: `work` };
const ON_CODEX: ResumeRouting = { agent: `codex`, harness: `native`, model: `gpt-6` };
const OLDER = SANDBOX_ROUTE_NAMES.filter((name) => name !== `agent.pick`);

// A chat the sandbox holds, and the composer's routing as the teller reads it when it sends.
const chatOf = (queue?: ConversationQueue) => {
    const host = {
        conversationId: `c-1`,
        error: ref<string | null>(null),
        box: ref<string | undefined>(),
        queue: shallowRef<ConversationQueue | undefined>(queue),
        registered: ref(true),
        session: ref<SessionRef | undefined>({ id: `s-1`, provider: `claude`, account: `home`, harness: `native` }),
    };
    const composer = { routing: ON_OPUS };
    return { host, composer, teller: new PickTeller(host, () => composer.routing, rpc) };
};
const told = () => pick.mock.calls.map(([input]) => input);
const moves = () => switchAccount.mock.calls.map(([input]) => input);

beforeEach(() => {
    setDaemonRoutes([...SANDBOX_ROUTE_NAMES]);
    pick.mockImplementation(async ({ conversationId: _, ...picked }) => ({ picked }));
    switchAccount.mockImplementation(async () => ({}));
});
afterEach(() => {
    pick.mockReset();
    switchAccount.mockReset();
    queueReroute.mockReset();
    setDaemonRoutes(undefined);
});

describe(`a sandbox that takes a pick`, () => {
    it(`is told all of it in one call`, async () => {
        const { teller } = chatOf();
        teller.tell(`work`);
        expect(teller.telling.value).toBe(true);
        await waitFor(() => expect(teller.telling.value).toBe(false));

        expect(told()).toEqual([{ conversationId: `c-1`, ...ON_OPUS }]);
        expect(switchAccount).not.toHaveBeenCalled();
        expect(queueReroute).not.toHaveBeenCalled();
    });

    it(`ends on the last of several quick picks`, async () => {
        const { teller, composer } = chatOf();
        teller.tell(`work`);
        composer.routing = { ...ON_OPUS, model: `sonnet` };
        teller.tell(`work`);
        composer.routing = ON_CODEX;
        teller.tell(undefined);
        await waitFor(() => expect(teller.telling.value).toBe(false));

        expect(told()).toEqual([
            { conversationId: `c-1`, ...ON_OPUS },
            { conversationId: `c-1`, ...ON_CODEX },
        ]);
    });

    it(`hears nothing of a chat it does not hold yet, whose first turn names the pick`, () => {
        const { teller, host } = chatOf();
        host.registered.value = false;
        teller.tell(`work`);
        expect(pick).not.toHaveBeenCalled();
        expect(teller.telling.value).toBe(false);
    });

    it(`says a refusal on the error line, and nothing of a chat gone from the sandbox`, async () => {
        const { teller, host } = chatOf();
        pick.mockImplementationOnce(async () => {
            throw new SandboxHttpError(404, `no such conversation`);
        });
        teller.tell(`work`);
        await waitFor(() => expect(teller.telling.value).toBe(false));
        expect(host.error.value).toBeNull();

        pick.mockImplementationOnce(async () => {
            throw new SandboxHttpError(400, `that account cannot run Codex`);
        });
        teller.tell(`work`);
        await waitFor(() => expect(host.error.value).toBe(`that account cannot run Codex`));
    });

    it(`is told nothing again as a turn settles: it holds the pick itself`, () => {
        chatOf().teller.settled(`work`);
        expect(pick).not.toHaveBeenCalled();
        expect(switchAccount).not.toHaveBeenCalled();
    });
});

describe(`an older sandbox`, () => {
    beforeEach(() => {
        setDaemonRoutes(OLDER);
    });

    it(`is moved to the account, then its waiting words are`, async () => {
        const waiting = { id: `m1`, text: `and the docs`, voice: `person`, queuedAt: 0, revision: 1, serves: { agent: `claude`, harness: `native`, model: `haiku` } } as const;
        queueReroute.mockImplementation(async () => ({ items: [waiting], revision: 2 }));
        const { teller } = chatOf({ items: [waiting], revision: 1 });
        teller.tell(`work`);
        await waitFor(() => expect(queueReroute).toHaveBeenCalledTimes(1));

        expect(moves()).toEqual([{ conversationId: `c-1`, account: `work` }]);
        expect(queueReroute.mock.calls[0]?.[0]).toMatchObject({ conversationId: `c-1`, routing: ON_OPUS, ids: [`m1`] });
        expect(pick).not.toHaveBeenCalled();
    });

    // 2026-12-17: `switchAccount` keeps the held turn's provider, so a Claude account was pinned on a turn Gemini ran.
    it(`is never moved to an account of another provider than it holds the chat on`, async () => {
        const { teller, composer, host } = chatOf();
        host.session.value = { id: `s-g`, provider: `gemini`, account: undefined, harness: `native` };
        composer.routing = ON_OPUS;
        teller.tell(`work`);
        teller.settled(`work`);
        await new Promise((settled) => setTimeout(settled, 0));
        expect(switchAccount).not.toHaveBeenCalled();
    });

    it(`is asked again as a turn settles, since it refuses while that turn holds the chat`, async () => {
        const { teller, host } = chatOf();
        switchAccount.mockImplementationOnce(async () => {
            throw new SandboxHttpError(409, `a turn is running in that conversation: move it once the turn ends`);
        });
        teller.tell(`work`);
        await waitFor(() => expect(switchAccount).toHaveBeenCalledTimes(1));
        teller.settled(`work`);
        await waitFor(() => expect(switchAccount).toHaveBeenCalledTimes(2));
        expect(host.error.value).toBeNull();

        // No hand pick left once a turn ran on it, so nothing is asked.
        teller.settled(undefined);
        expect(switchAccount).toHaveBeenCalledTimes(2);
    });
});
