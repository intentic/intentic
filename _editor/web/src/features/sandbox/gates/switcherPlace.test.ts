import "@intentic/testing/dom";
import type { SandboxSummary } from "@intentic/api-contract";
import { createApp, defineComponent, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { LINK_HOST, type LocalHost } from "../../../app/environments/localHost";

// Pins the one place the rail's top differs between the workspace and the desktop app's window on a folder: what a pick,
// the setup and the recently deleted do from each, that a folder's window asks the platform for the account's sandboxes
// once its rail is up and again each time it unrolls, and that its remove dialog's door is this computer, through the
// app, when this computer holds the sandbox.

const refreshed: string[] = [];
// The account's list as the platform answers the window's ask: at once, unless a test holds it.
let listing: Promise<SandboxSummary[]> | undefined;
const user = ref<{ email: string } | null>({ email: `ada@example.com` });
// The rows the account's list holds once it has answered: none until a test lists some.
let listed: readonly Pick<SandboxSummary, `id`>[] = [];
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({
    useSandbox: () => ({
        sandboxes: {
            get value() {
                return listed;
            },
        },
        refresh: () => {
            refreshed.push(`list`);
            return listing ?? Promise.resolve([]);
        },
    }),
}));
jest.doMock(`../../../client/auth/useAccount`, () => ({ useAccount: () => ({ user }) }));

const opened: string[] = [];
const signIns: string[] = [];
let refuse: string | undefined;
let held: readonly string[] = [];
let rosterIds: readonly string[] = [];
const removed: string[] = [];
const host: LocalHost = {
    ...LINK_HOST,
    openWorkspace: (path?: string) => {
        if (refuse !== undefined) {
            return Promise.reject(new Error(refuse));
        }
        opened.push(path ?? `/`);
        return Promise.resolve();
    },
    signIn: () => {
        signIns.push(`sign-in`);
        return Promise.resolve();
    },
    roster: () => Promise.resolve({ account: null, sandboxes: rosterIds.map((id) => ({ id, name: id, place: `cloud`, shared: false })) }),
    machine: {
        holds: (slug: string) => Promise.resolve(held.includes(slug)),
        remove: (slug: string) => {
            removed.push(slug);
            return Promise.resolve();
        },
    },
};

const { recordedUntilListed, resetFolderPlace, useFolderPlace } = await import("./switcherPlace");
const { readLocalRoster } = await import("./localRoster");
const { useNotifications } = await import("../../../workbench/notifications/notifications");
const { useRemovalDoor } = await import("./removal/useRemovalDoor");

const FACE = { daemonUrl: `http://127.0.0.1:47148`, token: `t`, id: `f1`, name: `Taxes`, path: `/home/ada/Taxes` };

interface Mounted<T> {
    readonly value: T;
    readonly unmount: () => void;
    readonly path: () => string;
}

const mount = <T>(use: () => T): Mounted<T> => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:any(.*)*`, component: { render: () => null } }] });
    let value: T | undefined;
    const app = createApp(
        defineComponent({
            setup: () => {
                value = use();
                return () => null;
            },
        }),
    );
    app.use(router);
    app.mount(document.createElement(`div`));
    if (value === undefined) {
        throw new Error(`setup did not run`);
    }
    return { value, unmount: () => app.unmount(), path: () => router.currentRoute.value.fullPath };
};

beforeEach(() => {
    refreshed.length = 0;
    opened.length = 0;
    signIns.length = 0;
    resetFolderPlace();
    useNotifications().dismissReceipt();
    removed.length = 0;
    refuse = undefined;
    held = [];
    rosterIds = [];
    listed = [];
    listing = undefined;
    user.value = { email: `ada@example.com` };
    window.__INTENTIC_LOCAL_HOST__ = host;
});
afterEach(() => {
    delete window.__INTENTIC_LOCAL__;
    delete window.__INTENTIC_LOCAL_HOST__;
});

describe(`in a local window`, () => {
    beforeEach(() => {
        window.__INTENTIC_LOCAL__ = FACE;
    });

    // The window boots on its folder alone, so the list answers before the account's sandboxes are in it: the rail draws
    // the app's record until the window's own ask for them comes back, and the list from then.
    it(`draws the app's record of the sandboxes until the account's own list is in`, async () => {
        rosterIds = [`b`, `a`];
        let answer: (() => void) | undefined;
        listing = new Promise<SandboxSummary[]>((resolve) => (answer = () => resolve([])));
        const rail = mount(() => useFolderPlace());
        await new Promise((resolve) => setTimeout(resolve, 0));
        const before = recordedUntilListed()?.map((entry) => entry.id);
        listed = [{ id: `local-f1` }, { id: `a` }];
        answer?.();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect({ before, after: recordedUntilListed() }).toEqual({ before: [`b`, `a`], after: undefined });
        rail.unmount();
    });

    // The platform out of reach, the list answers the folder and the last list this window kept, which is nothing where no
    // window kept one: the record stays drawn rather than every sandbox going from the rail (2026-12-18, rog in the z440
    // outage). Nothing recorded draws the list, the folder alone.
    it(`keeps drawing the record while the list holds none of the account's sandboxes`, async () => {
        rosterIds = [`b`];
        listed = [{ id: `local-f1` }];
        const rail = mount(() => useFolderPlace());
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(recordedUntilListed()?.map((entry) => entry.id)).toEqual([`b`]);
        rosterIds = [];
        await readLocalRoster();
        expect(recordedUntilListed()).toBeUndefined();
        rail.unmount();
    });

    it(`opens a sandbox and the add as the workspace, through the app`, async () => {
        const mounted = mount(() => useFolderPlace());
        await mounted.value.openFromFolder(`sbx-work`);
        mounted.value.addSandbox();
        await nextTick();
        expect({ opened, stayed: mounted.path() }).toEqual({ opened: [`/?sandbox=sbx-work`, `/?add=sandbox`], stayed: `/` });
        mounted.unmount();
    });

    it(`says why a sandbox did not open in the window's notification lane, in the app's own words`, async () => {
        refuse = `The workspace window could not be opened.`;
        const mounted = mount(() => useFolderPlace());
        await mounted.value.openFromFolder(`sbx-work`);
        const said = useNotifications().receipt.value;
        expect({ tone: said?.tone, detail: said?.detail, opened }).toEqual({ tone: `problem`, detail: `The workspace window could not be opened.`, opened: [] });
        mounted.unmount();
    });

    it(`signs in first when Add sandbox is pressed while nobody is signed in`, async () => {
        user.value = null;
        const mounted = mount(() => useFolderPlace());
        mounted.value.addSandbox();
        await nextTick();
        expect({ signedOut: mounted.value.signedOut.value, signIns, opened }).toEqual({ signedOut: true, signIns: [`sign-in`], opened: [] });
        mounted.unmount();
    });

    it(`removes a sandbox this computer holds through the app, and names this computer as looked at when it holds none`, async () => {
        const row: SandboxSummary = {
            id: `sbx-work`,
            name: `work`,
            image: null,
            daemonUrl: `https://work.intentic.dev`,
            lastSeenAt: `2026-10-21T12:00:00.000Z`,
            setupCodeClaimedAt: null,
            setupReport: null,
            bootReport: null,
            announceRefusal: null,
            removedAt: null,
            removedBy: null,
            token: null,
            tier: `owner`,
            providedAddress: false,
            localHostname: null,
            hosted: null,
        };
        held = [`work`];
        const holding = mount(() =>
            useRemovalDoor(
                () => row,
                () => `work`,
            ),
        );
        await new Promise((settle) => setTimeout(settle, 0));
        await holding.value.door.value?.carry?.(`work`);
        const elsewhere = mount(() =>
            useRemovalDoor(
                () => row,
                () => `other`,
            ),
        );
        await new Promise((settle) => setTimeout(settle, 0));
        expect({
            door: holding.value.door.value?.machineLabel,
            removed,
            elsewhere: elsewhere.value.door.value,
            looked: elsewhere.value.looked.value.length,
            looking: elsewhere.value.looking.value,
        }).toEqual({ door: `This computer`, removed: [`work`], elsewhere: undefined, looked: 1, looking: false });
        holding.unmount();
        elsewhere.unmount();
    });
});
