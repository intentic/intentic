import type { ExtensionManifest } from "@intentic/extension-manifest";
import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import { sandboxRef } from "@intentic/extension-api";
import type { ProcedureOutput } from "../../client/sandbox/sandboxRpc";
import { fakeSandboxRpc } from "../../testing/sandboxRpcFake";

// The switch, at the loader's grain: pointing the browser at another sandbox drops everything this host was holding on
// the last one's behalf, and a load pass overtaken by a switch cannot put any of it back.
//
// A pass is several awaits long (list, settings read, bundle fetch, activate() per extension), so a retire can land
// mid-pass; a pass that carried on would interleave two sandboxes' extensions instead of replacing one with the other.
// Timing-dependent by nature, hence pinned here.

const listing = (extensions: ProcedureOutput<`extensions.list`>[`extensions`]): ProcedureOutput<`extensions.list`> => ({
    extensions,
    invalid: [],
    pending: [],
    updateDefaults: { updates: `notify`, advisories: `auto-disable` },
});

const state = {
    activated: [] as string[],
    deactivatedAll: 0,
    // The compiled-in modules the loader finds. Populated per test, so an extension activates without the blob import a
    // bundle fetch would need, which no node test environment can perform.
    builtins: new Map<string, { manifest: ExtensionManifest; activate: () => void }>(),
    // The daemon's extension list, as a thunk so a test can hold the answer and stage a switch mid-pass.
    list: (): Promise<ProcedureOutput<`extensions.list`>> => Promise.resolve(listing([])),
    // What runActivate awaits before it registers: the seam the overtaking test squeezes into.
    settingsLoad: (_id: string): Promise<void> => Promise.resolve(),
};

jest.doMock(`../apiImpl`, () => ({
    createExtensionApi: (summary: { id: string }) => {
        state.activated.push(summary.id);
        return { api: {}, context: { extensionId: summary.id, subscriptions: [] } };
    },
    deactivateExtension: () => {},
    deactivateAllExtensions: () => void (state.deactivatedAll += 1),
}));
jest.doMock(`../builtins`, () => ({ builtinModules: state.builtins }));
jest.doMock(`../../features/extensions/useExtensionSettings`, () => ({
    extensionSettingsStore: (id: string) => ({ load: () => state.settingsLoad(id) }),
}));
jest.doMock(`../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: fakeSandboxRpc({ extensions: { list: () => state.list() } }) }));
jest.doMock(`../../client/sandbox/sandboxClient`, () => ({
    sandboxRequest: () => Promise.resolve(new Response(``)),
    sandboxError: (response: Response) => new Error(String(response.status)),
}));

// What the loader tells the daemon's client log about an extension whose code did not run.
const reported: { event: string; message: string; fields?: Record<string, unknown> }[] = [];
jest.doMock(`../../app/clientDiagnostics`, () => ({
    reportClient: (event: string, message: string, options: { fields?: Record<string, unknown> } = {}) =>
        reported.push({ event, message, fields: options.fields }),
}));

const { extensionsLoaded, loadExtensions, retireExtensions } = await import("../loader");
const { queryClient } = await import("../../lib/queryPersistence");
const { rpcKey } = await import("../../lib/queryKeys");
const { extensionStatuses } = await import("../../workbench/views/extensionStatuses");

const manifest = (name: string, settings = false): ExtensionManifest =>
    ({
        publisher: `intentic`,
        name,
        version: `1.0.0`,
        category: `workflow`,
        engines: { intentic: `^2.0.0` },
        contributes: { views: [{ id: name, label: name, surface: `rail` }], ...(settings ? { settings: [{ key: `a` }] } : {}) },
    }) as unknown as ExtensionManifest;

// A listed extension whose code is compiled in: the first-party shape, needing no bundle fetch.
const compiled = (name: string, settings = false): ExtensionSummary => {
    const declared = manifest(name, settings);
    state.builtins.set(`intentic.${name}`, { manifest: declared, activate: () => {} });
    return { id: name, manifest: declared, commit: `abc`, source: `builtin`, enabled: true };
};

const bindings = { repos: () => [], capabilities: () => [] };

beforeEach(() => {
    state.builtins.clear();
    state.list = () => Promise.resolve(listing([]));
    state.settingsLoad = () => Promise.resolve();
    retireExtensions();
    state.activated.length = 0;
    state.deactivatedAll = 0;
    reported.length = 0;
    queryClient.clear();
});

test(`an extension whose activate() throws is recorded with the code it ran, and reported beyond the Extensions tab`, async () => {
    const broken = compiled(`broken`);
    state.builtins.set(`intentic.broken`, {
        manifest: broken.manifest,
        activate: () => {
            throw new Error(`no such panel`);
        },
    });
    state.list = () => Promise.resolve(listing([broken]));

    await loadExtensions(bindings);

    expect(extensionStatuses.value).toEqual([
        expect.objectContaining({ id: `broken`, state: `error`, detail: `no such panel`, revision: `abc`, bundle: `compiled-in` }),
    ]);
    expect(reported).toEqual([
        expect.objectContaining({
            event: `extension.loadError`,
            fields: expect.objectContaining({
                extensionId: `intentic.broken`,
                state: `error`,
                revision: `abc`,
                bundle: `compiled-in`,
                listSource: `builtin`,
            }),
        }),
    ]);
});

test(`a compiled-in extension omitted by the sandbox activates without a settings request`, async () => {
    const listed = compiled(`maintenance`, true);
    compiled(`network`, true);
    state.list = () => Promise.resolve(listing([listed]));
    const loaded = jest.fn<(id: string) => Promise<void>>().mockResolvedValue(undefined);
    state.settingsLoad = loaded;

    await loadExtensions(bindings);

    expect(loaded.mock.calls).toEqual([[`maintenance`]]);
    expect(state.activated.toSorted()).toEqual([`intentic.network`, `maintenance`]);
    expect(extensionStatuses.value.map((status) => ({ id: status.id, state: status.state }))).toEqual([
        { id: `maintenance`, state: `active` },
        { id: `intentic.network`, state: `unlisted` },
    ]);
});

// A relocale retires too (useExtensionHost), so what the extensions hold for this sandbox is left to the switch itself
// (sandboxScope.ts): a language change must not blank a badge, a chat or an edit buffer.
test(`retiring drops the activations and the record of them, and leaves the extensions' own state as it was`, async () => {
    const badge = sandboxRef(() => 0);
    state.list = () => Promise.resolve(listing([compiled(`maintenance`)]));
    await loadExtensions(bindings);
    badge.value = 21;

    retireExtensions();

    expect(state.deactivatedAll).toBe(1);
    expect(badge.value).toBe(21);
    expect(extensionStatuses.value).toEqual([]);
    expect(extensionsLoaded.value).toBe(false);
});

test(`a pass whose list arrives after a switch activates nothing`, async () => {
    const only = compiled(`maintenance`);
    let answer = (): void => {};
    state.list = () =>
        new Promise((resolve) => {
            answer = () => resolve(listing([only]));
        });

    const pass = loadExtensions(bindings);
    retireExtensions();
    answer();
    await pass;

    expect(state.activated).toEqual([]);
    expect(extensionsLoaded.value).toBe(false);
});

test(`a pass overtaken while activating registers nothing and publishes nothing`, async () => {
    // A settings read is the pass's own await inside runActivate; holding it puts the switch exactly where the race
    // lives, after the list has been believed but before anything reaches the rail.
    let release = (): void => {};
    const held = new Promise<void>((resolve) => {
        release = resolve;
    });
    state.settingsLoad = () => held;
    state.list = () => Promise.resolve(listing([compiled(`maintenance`, true)]));

    const pass = loadExtensions(bindings);
    // Let the list resolve and the activation reach its held read.
    await Promise.resolve();
    await Promise.resolve();
    retireExtensions();
    release();
    await pass;

    expect(state.activated).toEqual([]);
    expect(extensionsLoaded.value).toBe(false);
});

test(`the pass after a switch is the one that counts: its writes land`, async () => {
    const badge = sandboxRef(() => 0);
    badge.value = 21;

    retireExtensions();
    state.list = () => Promise.resolve(listing([compiled(`maintenance`)]));
    await loadExtensions(bindings);
    badge.value = 3;

    expect(state.activated).toEqual([`maintenance`]);
    expect(badge.value).toBe(3);
    expect(extensionsLoaded.value).toBe(true);
});

// The host's watch and its loader both ask as the sandbox answers, and a phone waited out two reads of one list there.
test(`a start reads the list once for everyone who asks, and a later pass reads it anew`, async () => {
    const list = jest.fn(async () => listing([compiled(`maintenance`)]));
    state.list = list;
    const [watched] = await Promise.all([queryClient.fetchQuery({ queryKey: rpcKey(`extensions.list`), queryFn: list }), loadExtensions(bindings)]);

    expect(watched.extensions.map(({ id }) => id)).toEqual(state.activated);
    expect(list).toHaveBeenCalledTimes(1);

    await loadExtensions(bindings);
    expect(list).toHaveBeenCalledTimes(2);
});
