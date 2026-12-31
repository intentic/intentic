// Connecting what a person said yes to: which two are paired, what is left for later, and what a sandbox the assistant
// moved out of lets go of. The pairing itself is contactPairing's; here it either answers or does not.
import "@intentic/testing/dom";
import type { SandboxSummary } from "@intentic/api-contract";
import type { S2sContact, S2sGrants } from "@intentic/sandbox-contract/schemas/s2s";
import { S2sGrantsSchema } from "@intentic/sandbox-contract/schemas/s2s";
import { type EffectScope, effectScope, ref } from "vue";
import type { PairContactAsk } from "../../components/contactPairing";
import { CONTACT_PERSON, contactStub, DIRECTED } from "../../testing/contactStub";
import { fakeSandboxRpc } from "../../testing/sandboxRpcFake";
import { sandboxSummary } from "../../testing/sandboxSummary";

const sandboxes = ref<SandboxSummary[]>([]);
const activeSandboxId = ref(`home`);
jest.doMock(`../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ sandboxes, activeSandboxId }) }));
jest.doMock(`../../client/auth/useAuth`, () => ({ useAuth: () => ({ user: ref({ email: CONTACT_PERSON }) }) }));
const asleep = ref<ReadonlySet<string>>(new Set());
jest.doMock(`../../client/sandbox/wake/sandboxAnswer`, () => ({ sleepOfSandbox: (row: SandboxSummary) => (asleep.value.has(row.id) ? `asleep` : undefined) }));
// What the open sandbox's daemon pushes, and what any one answers when it is asked itself.
const pushed = ref<readonly string[]>();
jest.doMock(`../../client/sandbox/useSandboxQuery`, () => ({ useSandboxQuery: () => ({ query: { data: pushed } }) }));
const made: Record<string, readonly string[]> = {};
const contacts: Record<string, S2sContact[]> = {};
const served = ref(true);
jest.doMock(`../../client/sandbox/scope/sandboxScopeOf`, () => ({
    sandboxScopeOf: (id: string) => ({
        supportsRoute: () => served.value,
        rpc: fakeSandboxRpc({
            contacts: { list: async () => ({ contacts: contacts[id] ?? [] }), toConnect: async () => ({ sandboxes: [...(made[id] ?? [])] }) },
        }),
    }),
}));
const changed = jest.fn(async () => {});
jest.doMock(`../contacts/useMessages`, () => ({ contactsChanged: changed }));

// Each pairing asked for, as "from > to" with whether it directs; a sandbox in `silent` does not answer one.
const pairs: string[] = [];
const silent = new Set<string>();
const old = new Set<string>();
const pairing = await import(`../../components/contactPairing`);
jest.doMock(`../../components/contactPairing`, () => ({
    ...pairing,
    contactPairingApiAt: (id: string) => id,
    pairContact: async (from: unknown, ask: PairContactAsk): Promise<{ theirGrants: S2sGrants }> => {
        const directs = ask.there.task?.control === true;
        pairs.push(`${String(from)} > ${ask.far.id}${directs ? `` : ` off`}`);
        if (silent.has(ask.far.id)) {
            throw new Error(`no answer`);
        }
        const theirGrants = directs && !old.has(ask.far.id) ? DIRECTED : S2sGrantsSchema.parse({});
        const address = `${ask.far.id}.intentic.app`;
        contacts[String(from)] = [...(contacts[String(from)] ?? []).filter((held) => held.address !== address), contactStub(address, { theirGrants })];
        return { theirGrants };
    },
}));
const { assistantLivesIn, leaveAssistantUnsaid } = await import(`./assistantSandbox`);
const { homeIsLeft, homesLeft, joinLater, joinNoMore, joinsWaiting, moveAssistantTo } = await import(`./assistantJoins`);
const { isJoining, startAssistantJoining } = await import(`./assistantJoining`);

const up = (id: string, over: Partial<SandboxSummary> = {}): SandboxSummary =>
    sandboxSummary({ id, daemonUrl: `https://${id}.intentic.app`, lastSeenAt: `2026-12-27T00:00:00.000Z`, ...over });
const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

let scope: EffectScope | undefined;
const start = async (): Promise<void> => {
    scope = effectScope();
    scope.run(startAssistantJoining);
    await settled();
};

beforeEach(() => {
    sandboxes.value = [up(`home`), up(`shop`), up(`lab`)];
    joinsWaiting().forEach(joinNoMore);
    homesLeft().forEach(homeIsLeft);
    leaveAssistantUnsaid();
    asleep.value = new Set();
    pushed.value = undefined;
    served.value = true;
    changed.mockClear();
    pairs.length = 0;
    silent.clear();
    old.clear();
    for (const held of [made, contacts]) {
        for (const id of Object.keys(held)) {
            delete held[id];
        }
    }
});
afterEach(() => scope?.stop());

it(`connects each that waits from where the assistant lives, and says so once`, async () => {
    moveAssistantTo(`home`, sandboxes.value);
    await start();
    expect([pairs, joinsWaiting()]).toEqual([[`home > shop`, `home > lab`], []]);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(isJoining(`shop`)).toBe(false);
});

it(`pairs nothing nobody said yes to`, async () => {
    assistantLivesIn(`home`);
    await start();
    expect(pairs).toEqual([]);
});

it(`leaves one that is asleep asleep, and connects it once it is on`, async () => {
    asleep.value = new Set([`lab`]);
    moveAssistantTo(`home`, sandboxes.value);
    await start();
    expect([pairs, joinsWaiting()]).toEqual([[`home > shop`], [`lab`]]);
    asleep.value = new Set();
    await settled();
    expect([pairs, joinsWaiting()]).toEqual([[`home > shop`, `home > lab`], []]);
});

it(`keeps one that did not answer, or cannot be directed yet, for the next look`, async () => {
    silent.add(`shop`);
    old.add(`lab`);
    moveAssistantTo(`home`, sandboxes.value);
    await start();
    expect(joinsWaiting()).toEqual([`shop`, `lab`]);
});

it(`takes one it directs already off the list without pairing it again`, async () => {
    contacts[`home`] = [contactStub(`shop.intentic.app`, { theirGrants: DIRECTED })];
    assistantLivesIn(`home`);
    joinLater([`shop`]);
    await start();
    expect([pairs, joinsWaiting()]).toEqual([[], []]);
});

it(`connects what the assistant made itself, as soon as its daemon says so, and nobody else's`, async () => {
    assistantLivesIn(`home`);
    await start();
    sandboxes.value = [...sandboxes.value, up(`theirs`, { tier: `writer` })];
    made[`home`] = [`lab`, `theirs`];
    pushed.value = [`lab`, `theirs`];
    await settled();
    expect(pairs).toEqual([`home > lab`]);
});

it(`asks a sandbox from before it kept that list nothing of the kind`, async () => {
    served.value = false;
    made[`home`] = [`lab`];
    moveAssistantTo(`home`, sandboxes.value);
    joinNoMore(`lab`);
    await start();
    expect(pairs).toEqual([`home > shop`]);
});

it(`has the sandbox the assistant moved out of let go of the others, one asleep later`, async () => {
    contacts[`shop`] = [contactStub(`home.intentic.app`, { theirGrants: DIRECTED }), contactStub(`lab.intentic.app`, { theirGrants: DIRECTED })];
    assistantLivesIn(`shop`);
    moveAssistantTo(`home`, sandboxes.value);
    asleep.value = new Set([`lab`]);
    await start();
    expect([pairs, homesLeft()]).toEqual([[`home > shop`, `shop > home off`], [`shop`]]);
    asleep.value = new Set();
    await settled();
    expect([pairs.slice(2).toSorted(), homesLeft()]).toEqual([[`home > lab`, `shop > lab off`], []]);
});

it(`forgets a sandbox it moved out of that is gone`, async () => {
    assistantLivesIn(`shop`);
    moveAssistantTo(`home`, sandboxes.value);
    sandboxes.value = [up(`home`), up(`lab`)];
    await start();
    expect(homesLeft()).toEqual([]);
});
