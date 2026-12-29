// Adding a device from the press to the device under its own name, over the hooks the daemon answers: which kind, the
// pairing on screen, and what becomes of the card made for it. The pairing's own drawing is HostConnectDialog's suite.
import "@intentic/testing/dom";
import type { AddCapabilityInput } from "@intentic/capability-catalog";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { waitFor } from "@intentic/testing/bun";
import { installI18n } from "@intentic/ui/i18n";
import PrimeVue from "primevue/config";
import { type App, computed, effectScope, h, nextTick, ref } from "vue";
import * as actualVueRouter from "vue-router";
import * as actualPeerConnect from "../../../../models/sandbox/devices/usePeerConnect";
import { mounting } from "../../../../testing/mounting";
import { RouterLinkStub } from "../../../../testing/routerLinkStub";

const UNPAIRED = `click Connect and run the one-liner on that device`;
const cards = ref<CapabilitySummary[]>([]);
const added: AddCapabilityInput[] = [];
const removed: string[] = [];
const renamed: { id: string; to: string }[] = [];
let refuseAdd: Error | undefined;
jest.doMock(`../../../../models/capabilities/useCapabilities`, () => ({
    useCapabilities: () => ({
        capabilities: cards,
        add: async (input: AddCapabilityInput) => {
            if (refuseAdd !== undefined) {
                throw refuseAdd;
            }
            added.push(input);
            const made: CapabilitySummary = { ...input, secrets: [], status: { state: `pending`, detail: UNPAIRED } };
            cards.value = [...cards.value.filter(({ id }) => id !== input.id), made];
        },
        remove: {
            mutateAsync: async (id: string) => {
                removed.push(id);
                cards.value = cards.value.filter((card) => card.id !== id);
            },
        },
        rename: {
            mutateAsync: async ({ id, to }: { id: string; to: string }) => {
                renamed.push({ id, to });
                cards.value = cards.value.map((card) => (card.id === id ? { ...card, id: to } : card));
                computers.value = computers.value.map((peer) => (peer.id === id ? { ...peer, id: to } : peer));
            },
        },
        refetch: async () => {},
    }),
}));
const tile = (id: string, name: string, kind: `device` | `phone`) => ({
    id,
    kind,
    catalog: { name, description: name, category: `devices` },
    fields: [],
    skill: `s.md`,
});
const extension = {
    manifest: { contributes: { capabilities: [tile(`windows`, `Windows PC`, `device`), tile(`android`, `Android phone`, `phone`)] } },
};
jest.doMock(`../../../../models/extensions/useExtensions`, () => ({
    useExtensions: () => ({ enabled: ref([extension]), contributionOf: () => undefined }),
}));
const comfort = ref(true);
jest.doMock(`../../../../models/sandbox/guardrails/useGuardrails`, () => ({
    useGuardrails: () => ({ decide: () => ({ rule: comfort.value ? `allow` : `ask` }) }),
}));
jest.doMock(`../../../../client/sandbox/access/useAccess`, () => ({ useAccess: () => ({ can: () => true }) }));
jest.doMock(`../../../../models/phone-rules/usePhoneRules`, () => ({ usePhoneDoors: () => ref([]) }));
jest.doMock(`../../../../client/sandbox/useSandbox`, () => ({
    useSandbox: () => ({ daemonUrl: ref(`https://sandbox-abc.intentic.dev`), reachable: ref(true) }),
}));
jest.doMock(`../../../../models/sandbox/devices/useDevices`, () => ({ useDevices: () => ({ devices: ref([]), refetch: () => {} }) }));
// The computers' door: a mint per card, and the roster the page is pushed as one connects.
const computers = ref<{ id: string; online: boolean; facts?: { hostname: string; intenticOs?: object } }[]>([]);
const minted: string[] = [];
const realPeerConnect = { ...actualPeerConnect };
jest.doMock(`../../../../models/sandbox/devices/usePeerConnect`, () => ({
    ...realPeerConnect,
    usePeerConnect: (door: { noun: string }) => {
        const pairToken = ref<string>();
        const peers = computed(() => (door.noun === `device` ? computers.value : []));
        return {
            peers,
            peerFor: (id: string) => peers.value.find((peer) => peer.id === id),
            rosterNotice: ref(undefined),
            pairToken,
            pairCode: ref(`AB12CD34`),
            pairExpiresAt: ref(Date.now() + 600_000),
            minting: ref(false),
            error: ref(undefined),
            connect: async (id: string) => {
                minted.push(id);
                pairToken.value = `pair_${id}`;
            },
            refresh: async () => {},
            close: () => (pairToken.value = undefined),
        };
    },
}));
const went: unknown[] = [];
const router = { ...actualVueRouter };
jest.doMock(`vue-router`, () => ({
    ...router,
    useRoute: () => ({ meta: {}, params: {}, query: {} }),
    useRouter: () => ({ push: (to: unknown) => went.push(to) }),
    RouterLink: RouterLinkStub,
}));

const { useAddDevice } = await import("./useAddDevice");
const { startDeviceAdds } = await import("./deviceAdds");
const { default: AddDeviceDialog } = await import("./AddDeviceDialog.vue");
type AddDevice = ReturnType<typeof useAddDevice>;

const mount = mounting();
let adding: AddDevice;
// The runner the shell keeps for the open sandbox, which no page going away stops (shell/editorRunners.ts).
let runner = effectScope(true);
const open = async (): Promise<void> => {
    let page: App | undefined;
    mount(
        {
            setup: () => {
                adding = useAddDevice();
                return () => h(AddDeviceDialog, { adding, rows: [] });
            },
        },
        {},
        { plugins: [(app: App) => app.use(PrimeVue), (app: App) => (page = app), installI18n] },
    );
    runner.run(() => startDeviceAdds({ app: page! }));
    adding.start();
    await nextTick();
};
const shown = (): string => document.body.textContent ?? ``;
const button = (label: string): HTMLButtonElement | undefined =>
    [...document.body.querySelectorAll(`button`)].find((each) => each.textContent?.trim() === label);
const press = async (label: string): Promise<void> => {
    await waitFor(() => expect(button(label)).toBeInstanceOf(HTMLButtonElement));
    button(label)?.click();
    await nextTick();
};
const connects = async (id: string, hostname: string, more: { intenticOs?: object } = {}): Promise<void> => {
    computers.value = [...computers.value, { id, online: true, facts: { hostname, ...more } }];
    await nextTick();
};

beforeEach(() => {
    runner.stop();
    runner = effectScope(true);
    cards.value = [];
    computers.value = [];
    comfort.value = true;
    refuseAdd = undefined;
    for (const log of [added, removed, renamed, minted, went]) {
        log.length = 0;
    }
});

it(`asks for a kind and nothing else, and hands over its command at once`, async () => {
    await open();
    expect([...document.body.querySelectorAll(`[data-device-kind]`)].map((each) => each.getAttribute(`data-device-kind`))).toEqual([
        `windows`,
        `android`,
    ]);
    // What the dialog used to open on: a folder to sync, and the computers that were already there.
    expect(shown()).not.toMatch(/sync|Set up on/iu);

    await press(`Windows PC`);
    await waitFor(() => expect(shown()).toMatch(/sandbox-abc\.intentic\.dev.*AB12CD34/u));
    expect(minted).toEqual([`windows`]);
    expect(added.map(({ id, kind }) => ({ id, kind }))).toEqual([{ id: `windows`, kind: `device` }]);
});

it(`names the computer for itself once it is in, and opens it`, async () => {
    await open();
    await press(`Windows PC`);
    await waitFor(() => expect(minted).toEqual([`windows`]));
    await connects(`windows`, `STUDIO-PC`);

    await waitFor(() => expect(renamed).toEqual([{ id: `windows`, to: `studio-pc` }]));
    expect(shown()).toContain(`Device connected`);
    await press(`Open studio-pc`);
    expect(went).toHaveLength(1);
    expect(adding.open.value).toBe(false);
    expect(removed).toEqual([]);
});

it(`takes the card away again when the add is given up, by Cancel or by Back`, async () => {
    await open();
    await press(`Windows PC`);
    await waitFor(() => expect(minted).toHaveLength(1));
    await press(`Back`);
    await waitFor(() => expect(removed).toEqual([`windows`]));

    await press(`Windows PC`);
    await waitFor(() => expect(minted).toHaveLength(2));
    await press(`Cancel`);
    await waitFor(() => expect(removed).toEqual([`windows`, `windows`]));
    expect(cards.value).toEqual([]);
});

it(`waits for a computer whose command was taken, while another is added beside it`, async () => {
    await open();
    await press(`Windows PC`);
    await waitFor(() => expect(minted).toHaveLength(1));
    adding.handed(`pairing`);
    await press(`Close`);
    expect(removed).toEqual([]);

    adding.start();
    await press(`Windows PC`);
    await waitFor(() => expect(minted).toEqual([`windows`, `windows-2`]));

    await connects(`windows`, `ROG`);
    await waitFor(() => expect(renamed).toEqual([{ id: `windows`, to: `rog` }]));
    // The one on screen is still waited for.
    expect(button(`Cancel`)).toBeInstanceOf(HTMLButtonElement);
});

it(`opens a new computer in full where the guardrails say so, and sends the other answer before it connects`, async () => {
    await open();
    await press(`Windows PC`);
    await waitFor(() => expect(minted).toHaveLength(1));
    expect(added[0]?.config).toMatchObject({ platform: `windows`, shell: `on`, admin: `on`, destructive: `on` });

    adding.access.value = `observe`;
    await waitFor(() => expect(added).toHaveLength(2));
    expect(added[1]).toMatchObject({ id: `windows`, config: { shell: `off`, screen: `on`, admin: `off` } });
});

// The sandbox set its card to only looking as it connected (hosts/enrollment/first-meeting.ts), whatever it was made with.
it(`asks again what the agent may do on a PC that turns out to run Intentic OS`, async () => {
    await open();
    await press(`Windows PC`);
    await waitFor(() => expect(minted).toHaveLength(1));
    await connects(`windows`, `BOX`, { intenticOs: {} });
    await waitFor(() => expect(shown()).toContain(`It runs Intentic OS`));
    expect(shown()).not.toContain(`The agent can work on it`);
    expect(adding.access.value).toBe(`observe`);
    await waitFor(() => expect(renamed).toEqual([{ id: `windows`, to: `box` }]));

    adding.access.value = `full`;
    await waitFor(() => expect(added).toHaveLength(2));
    expect(added[1]).toMatchObject({ id: `box`, config: { shell: `on`, admin: `on` } });
});

it(`says why a device could not be added, and stays on the choice`, async () => {
    refuseAdd = new Error(`the sandbox is read-only`);
    await open();
    await press(`Windows PC`);
    await waitFor(() => expect(shown()).toContain(`the sandbox is read-only`));
    expect(document.body.querySelector(`[data-device-kinds]`)).not.toBeNull();
    expect(minted).toEqual([]);
});

it(`names a computer that connects after the page was left, and not before it is in`, async () => {
    await open();
    await press(`Windows PC`);
    await waitFor(() => expect(minted).toHaveLength(1));
    adding.handed(`pairing`);
    mount.unmount();
    await nextTick();
    expect(removed).toEqual([]);

    await connects(`windows`, `STUDIO-PC`);
    await waitFor(() => expect(renamed).toEqual([{ id: `windows`, to: `studio-pc` }]));
});

it(`takes a card away when its page is left before the command was`, async () => {
    await open();
    await press(`Windows PC`);
    await waitFor(() => expect(minted).toHaveLength(1));
    mount.unmount();
    await waitFor(() => expect(removed).toEqual([`windows`]));
});

it(`writes nothing to the sandbox switched to`, async () => {
    await open();
    await press(`Windows PC`);
    await waitFor(() => expect(minted).toHaveLength(1));
    adding.handed(`pairing`);
    // The switch stops the runner; the other sandbox has a computer under the same tile's name.
    runner.stop();
    await press(`Close`);
    await connects(`windows`, `ANOTHER-PC`);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(renamed).toEqual([]);
    expect(removed).toEqual([]);
});

it(`keeps an add off the card of one still being taken away`, async () => {
    await open();
    await press(`Windows PC`);
    await waitFor(() => expect(minted).toHaveLength(1));
    button(`Back`)?.click();
    adding.start(adding.kinds.value[0]);
    await waitFor(() => expect(minted).toEqual([`windows`, `windows-2`]));
    await waitFor(() => expect(removed).toEqual([`windows`]));
    expect(cards.value.map(({ id }) => id)).toEqual([`windows-2`]);
});
