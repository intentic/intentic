// Pins the windows a connection is finished in: which one a pending add opens at once (a device's command, a browser's
// code, a hand-driven sign-in) and on what, what each dialog is told, and the rosters and list re-read after each.
import "@intentic/testing/dom";
import type { CapabilityCatalogEntry } from "@intentic/capability-catalog";
import type { CapabilityContribution } from "@intentic/extension-manifest";
import type { CapabilityKind, CapabilityStatus, CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import type { HostSummary } from "@intentic/sandbox-contract/schemas/hosts";
import type { WebExtSummary } from "@intentic/sandbox-contract/schemas/webext";
import type { NoticeModel } from "@intentic/ui";
import { effectScope, type EffectScope, ref } from "vue";
import * as actualSandboxRpc from "../../client/sandbox/sandboxRpc";
import type { ProcedureInput } from "../../client/sandbox/sandboxRpc";
import { fakeSandboxRpc } from "../../testing/sandboxRpcFake";
import { useTerminalPanel } from "../../models/terminal/useTerminalPanel";

// The one daemon call here: an ACP agent's sign-in, which answers with the job session to watch.
const login = jest.fn<(input: ProcedureInput<`capabilities.login`>) => Promise<{ session: string }>>();
// Snapshotted before the mock replaces the module: a namespace is a live binding.
const realSandboxRpc = { ...actualSandboxRpc };
jest.doMock(`../../client/sandbox/sandboxRpc`, () => ({ ...realSandboxRpc, sandboxRpc: fakeSandboxRpc({ capabilities: { login } }) }));

const { useCapabilityPairing } = await import("./capabilityPairing");
const connection = (
    id: string,
    kind: CapabilityKind,
    config: Record<string, string>,
    status: CapabilityStatus = { state: `pending` },
): CapabilitySummary => ({
    id,
    kind,
    status,
    config,
    secrets: [],
});

const DEVICE: CapabilityCatalogEntry = {
    id: `linux`,
    name: `Linux PC`,
    kind: `device`,
    category: `devices`,
    description: `Your Linux PC.`,
    fields: [{ key: `platform`, label: ``, value: `linux` }],
};
const CHROME: CapabilityCatalogEntry = {
    ...DEVICE,
    id: `chrome`,
    name: `Chrome`,
    kind: `webext`,
    fields: [{ key: `platform`, label: ``, value: `chrome` }],
};
const REDDIT: CapabilityCatalogEntry = {
    ...DEVICE,
    id: `reddit`,
    name: `Reddit`,
    kind: `browser`,
    fields: [{ key: `platform`, label: ``, value: `reddit` }],
};
// The Chrome family's card, carrying the store listing its connect dialog links to.
const STORE = `https://chromewebstore.google.com/detail/intentic`;
const CHROME_CARD: CapabilityContribution = {
    id: `chrome`,
    kind: `webext`,
    catalog: { name: `Chrome`, category: `devices`, description: `Your own Chrome.` },
    fields: [],
    install: STORE,
    skill: `skills/chrome/SKILL.md`,
};
const ANDROID_INSTALL = `https://example.test/intentic.apk`;
const ANDROID_CARD: CapabilityContribution = {
    id: `android`,
    kind: `phone`,
    catalog: { name: `Android phone`, category: `devices`, description: `Your Android phone.` },
    fields: [],
    install: ANDROID_INSTALL,
    skill: `skills/android/SKILL.md`,
};

const scopes: EffectScope[] = [];
afterEach(() => {
    for (const scope of scopes.splice(0)) {
        scope.stop();
    }
    login.mockReset();
});

const pairing = (rosters: { hosts?: readonly HostSummary[]; browsers?: readonly WebExtSummary[] } = {}) => {
    const state = {
        hosts: {
            peerFor: (id: string) => rosters.hosts?.find((found) => found.id === id),
            revoke: jest.fn<(id: string) => Promise<void>>(async () => {}),
            refresh: jest.fn(async () => {}),
        },
        browsers: {
            peerFor: (id: string) => rosters.browsers?.find((found) => found.id === id),
            revoke: jest.fn<(id: string) => Promise<void>>(async () => {}),
            refresh: jest.fn(async () => {}),
        },
        phones: {
            peerFor: (_id: string) => undefined,
            revoke: jest.fn<(id: string) => Promise<void>>(async () => {}),
            refresh: jest.fn(async () => {}),
        },
        contributionOf: (kind: CapabilityKind, id: string) => [CHROME_CARD, ANDROID_CARD].find((card) => card.kind === kind && card.id === id),
        refetch: jest.fn(),
        error: ref<NoticeModel | null>(null),
    };
    const scope = effectScope();
    scopes.push(scope);
    const { hosts, browsers, phones, ...rest } = state;
    return { state, pair: scope.run(() => useCapabilityPairing({ ...rest, peers: { device: hosts, webext: browsers, phone: phones } }))! };
};

describe(`the device dialog`, () => {
    it(`follows a machine renamed to its hostname, and re-reads the roster and the list`, () => {
        const { state, pair } = pairing();
        pair.openPairing(DEVICE, connection(`linux`, `device`, { platform: `linux` }));

        pair.renamed(`radarsu-rog`);
        expect(pair.pairing.value).toMatchObject({ id: `radarsu-rog`, props: { unnamed: false, renamed: true } });
        expect(pair.dialog.value).toMatchObject({ id: `radarsu-rog`, props: { id: `radarsu-rog`, visible: true, inline: true, renamed: true } });
        pair.paired();
        expect([state.hosts.refresh.mock.calls.length, state.refetch.mock.calls.length]).toEqual([2, 2]);
    });
});

describe(`a paired machine or browser`, () => {
    it(`loses its access through its own door, and the list is re-read after`, async () => {
        const { state, pair } = pairing();

        await pair.removePairedAccess(CHROME, `chrome`);
        await pair.removePairedAccess(DEVICE, `linux`);
        expect([state.browsers.revoke.mock.calls, state.hosts.revoke.mock.calls, state.refetch.mock.calls.length]).toEqual([
            [[`chrome`]],
            [[`linux`]],
            2,
        ]);
    });

    it(`says so when the revoke is refused, and still re-reads the list`, async () => {
        const { state, pair } = pairing();
        state.hosts.revoke.mockRejectedValueOnce(new Error(`that machine is offline`));

        await pair.removePairedAccess(DEVICE, `linux`);
        expect([state.error.value, state.refetch.mock.calls.length]).toEqual([
            { tone: `danger`, title: `Access could not be removed.`, detail: `that machine is offline` },
            1,
        ]);
    });
});

describe(`the sign-in windows`, () => {
    it(`starts an agent's own sign-in and opens its terminal, or says it could not`, async () => {
        const { state, pair } = pairing();
        login.mockResolvedValueOnce({ session: `job-claude-login` });

        await pair.startAgentLogin(`claude`);
        expect(login.mock.calls).toEqual([[{ id: `claude` }]]);
        expect(useTerminalPanel().requested.value).toEqual({ name: `job-claude-login` });

        login.mockRejectedValueOnce(new Error(`no login command`));
        await pair.startAgentLogin(`claude`);
        expect(state.error.value).toEqual({ tone: `danger`, title: `Sign-in could not start.`, detail: `no login command` });
    });
});

describe(`a pending add`, () => {
    it(`hands over the device command, the browser code or the sign-in window, on the connection just added`, () => {
        const device = pairing();
        device.pair.handOff(DEVICE, connection(`linux`, `device`, { platform: `linux` }));
        expect(device.pair.pairing.value).toMatchObject({ kind: `device`, id: `linux` });

        const own = pairing();
        own.pair.handOff(CHROME, connection(`chrome`, `webext`, { platform: `chrome` }));
        expect(own.pair.pairing.value).toMatchObject({ kind: `webext`, id: `chrome` });

        const account = pairing();
        account.pair.handOff(REDDIT, connection(`reddit-2`, `browser`, { platform: `reddit` }, { state: `pending`, detail: `log in` }));
        expect([account.pair.profileVisible.value, account.pair.profileCapability.value, account.pair.profileMode.value]).toEqual([
            true,
            `reddit-2`,
            `login`,
        ]);
    });
});

it(`a phone's Connect opens the phone dialog with its install link and grants, and its revoke reaches the phone roster`, async () => {
    const { state, pair } = pairing();
    const pixel = connection(`pixel`, `phone`, { platform: `android`, screen: `on`, control: `on`, apps: `on`, files: `off` });
    const ANDROID: CapabilityCatalogEntry = {
        id: `android`,
        name: `Android phone`,
        kind: `phone`,
        category: `devices`,
        description: ``,
        fields: [],
    };
    pair.openPairing(ANDROID, pixel);
    expect(pair.pairing.value).toEqual({
        kind: `phone`,
        id: `pixel`,
        props: {
            install: ANDROID_INSTALL,
            platform: `android`,
            grants: [
                expect.objectContaining({ key: `screen`, on: true }),
                expect.objectContaining({ key: `control`, on: true }),
                expect.objectContaining({ key: `files`, on: false }),
                expect.objectContaining({ key: `write`, on: false }),
                expect.objectContaining({ key: `notifications`, on: false }),
                expect.objectContaining({ key: `apps`, on: true }),
                expect.objectContaining({ key: `debug`, on: false }),
            ],
        },
    });
    await pair.removePairedAccess(ANDROID, `pixel`);
    expect(state.phones.revoke).toHaveBeenCalledWith(`pixel`);
    expect(state.hosts.revoke).not.toHaveBeenCalled();
});
