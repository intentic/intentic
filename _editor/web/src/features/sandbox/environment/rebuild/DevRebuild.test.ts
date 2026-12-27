// THE DEV REBUILD CARD. The build runs on another machine, detached, and ends by replacing the container this page is
// talking to — so what is pinned here is that the card keeps saying something the whole way through: while it builds,
// while the sandbox restarts underneath it, and after a remount that threw the component away mid-build.
import "@intentic/testing/dom";
import {
    DEV_REBUILD_CANCEL_MARK,
    DEV_REBUILD_EXIT_MARK,
    DEV_REBUILD_HOLD_MARK,
    DEV_REBUILD_QUIET_MARK,
    DEV_REBUILD_WAITING_MARK,
} from "@intentic/sandbox-contract/schemas/devices";
import type { CheckoutFreshness } from "@intentic/sandbox-contract/schemas/environment";
import type { AutoUpdateHold } from "@intentic/sandbox-contract/schemas/updates";
import PrimeVue from "primevue/config";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { type App, createApp, effectScope, h, nextTick, ref } from "vue";
import { IconStub } from "@intentic/ui/testing";
import { operationAt } from "../../../../workbench/operations/operations";
import { useNotifications } from "../../../../workbench/notifications/notifications";

const runDeviceCommand = jest.fn();
const holder = ref<string | undefined>(`host-1`);
jest.doMock(`../../../../models/sandbox/devices/useDevices`, () => ({
    useHostHolding: () => holder,
    useHostLabel: () => ref(`rog`),
    useDevices: () => ({ devices: ref([]), loaded: ref({ state: `ready` }) }),
    runDeviceCommand,
}));
// useEndpoint reads the daemon's address as it loads (its stream carrier), so the mock carries one.
jest.doMock(`../../../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ activeSandboxId: ref(`sbx-1`), daemonUrl: ref(undefined), active: ref(undefined) }) }));
// What the restart will interrupt, and whether it hands it back: both are read at the moment of asking, so both are
// driven from here. `turnInFlight` stays real — what counts as mid-turn is not this card's opinion.
const fleet = ref<{ status: string }[]>([]);
jest.doMock(`../../../../models/fleet/useAgents`, () => ({ useAgents: () => ({ fleet }) }));
jest.doMock(`../../../../models/sandbox/useSandboxSettings`, () => ({ useSandboxSettings: () => ({ settings: ref(undefined) }) }));

// The sandbox's own wait for an idle fleet, read off /environment: driven from here, so no query client is needed.
const idleWait = ref<{ phase: string; waitingOn: string[]; holds?: AutoUpdateHold[] } | undefined>(undefined);
const askIdle = jest.fn();
const withdrawIdle = jest.fn();
jest.doMock(`./useDevSwapWhenIdle`, () => ({
    useDevSwapWhenIdle: () => ({ wait: idleWait }),
    askSwapWhenIdle: askIdle,
    withdrawSwapWhenIdle: withdrawIdle,
    swapWhenIdleAsked: () => idleWait.value !== undefined,
}));

const { default: DevRebuild } = await import("./DevRebuild.vue");
// The same module instance the card uses, so a test can put a run in flight without driving the confirm dialog first.
const { useDevRebuild: followRebuild } = await import("./useDevRebuild");
const { activeSandboxId } = await import("../../../../app/storage/activeSandbox");
const { restartExpected, restartRunning } = await import("../../../../models/sandbox/live/sandboxRestart");
// Each test's own followers inside its own scope, stopped with the test, as a mounted card's are: the clock a follower
// counts by is the window's one shared clock, and one left running would tick on the timers of a test long over.
let scope = effectScope();
const useDevRebuild = (slug: string): ReturnType<typeof followRebuild> => {
    const made = scope.run(() => followRebuild(slug));
    if (made === undefined) {
        throw new Error(`the test's scope has already been stopped`);
    }
    return made;
};

let app: App | undefined;

const mount = (props: { slug: string; base: string; root?: string; need?: CheckoutFreshness }): HTMLElement => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(DevRebuild, props) });
    // The confirm dialog is PrimeVue's, and reads its config through inject; without the plugin it renders into a throw.
    app.use(PrimeVue);
    app.component(`Icon`, IconStub);
    app.mount(el);
    return el;
};

// A distinct sandbox per test: the run deliberately lives at module scope, longer than any component.
let counter = 0;
const nextSlug = (): string => `demo-${(counter += 1)}`;

// By its words, or by its name where it is a glyph (the log's toggle and the cancel at the head line's edge).
const buttonSaying = (words: string): HTMLButtonElement | undefined =>
    [...document.querySelectorAll(`button`)].find((button) => button.textContent?.includes(words) || button.getAttribute(`aria-label`)?.includes(words));

// The confirmation's restart picker, moved off its default ("At a quiet moment") onto another policy.
const pickStartPolicy = async (label: string): Promise<void> => {
    buttonSaying(`At a quiet moment`)?.click();
    await nextTick();
    [...document.querySelectorAll(`[role="option"], button`)]
        .findLast((option): option is HTMLElement => option instanceof HTMLElement && option.textContent?.includes(label) === true)
        ?.click();
    await nextTick();
};

// What the daemon hands back for `dev-rebuild-log`: the command's stdout, header line first.
const log = (quiet: string, ...lines: readonly string[]): { ok: true; message: string } => ({
    ok: true,
    message: [`${DEV_REBUILD_QUIET_MARK} ${quiet}`, ...lines].join(`\n`),
});
const started = { ok: true, message: `The rebuild is running on that device.` };

const POLL_MS = 4_000;
const settleUi = async (ms = 0): Promise<void> => {
    await advanceTimersByTimeAsync(ms);
    await nextTick();
};

beforeEach(() => {
    holder.value = `host-1`;
    activeSandboxId.value = `sbx-1`;
    scope = effectScope();
    jest.useFakeTimers();
    runDeviceCommand.mockReset();
    // Nothing has rebuilt anything yet: the card's own probe on mount finds no log.
    runDeviceCommand.mockResolvedValue(log(`-`));
    localStorage.clear();
    idleWait.value = undefined;
    askIdle.mockReset();
    withdrawIdle.mockReset();
    jest.spyOn(HTMLElement.prototype, `getBoundingClientRect`).mockReturnValue({
        top: 100,
        left: 100,
        width: 120,
        height: 36,
        right: 220,
        bottom: 136,
        x: 100,
        y: 100,
        toJSON: () => ({}),
    } as DOMRect);
});

afterEach(async () => {
    scope.stop();
    activeSandboxId.value = undefined;
    app?.unmount();
    app = undefined;
    // The device follow outlives the card. Give every pending follow an exit mark before restoring real timers.
    runDeviceCommand.mockReset();
    runDeviceCommand.mockResolvedValue(log(`0`, `${DEV_REBUILD_EXIT_MARK} 0`));
    await settleUi(POLL_MS + 1);
    jest.useRealTimers();
    fleet.value = [];
    // A run this test left in flight is module state like the run itself, and would be counted by the next test's
    // row.
    document.body.innerHTML = ``;
    jest.restoreAllMocks();
});

// LEAVING ENVIRONMENT BEFORE THE START ANSWERS. The card used to wait for the start and then ask the sandbox to hold
// the restart for an idle fleet itself: a reader who left in between had that ask sent from a component already gone,
// and its refusal written into it. The timing travels with the start now, which asks once the build is under way.
it(`asks for the idle wait picked in the confirmation after the card is gone, and tells a refusal to the reader`, async () => {
    const slug = nextSlug();
    mount({ slug, base: `intentic-sandbox:dev`, root: `/home/ada/intentic` });
    let answer: ((result: typeof started) => void) | undefined;
    runDeviceCommand.mockImplementation((_host: string, command: string) =>
        command === `dev-rebuild` ? new Promise((resolve) => (answer = resolve)) : Promise.resolve(log(`1`, `#12 [builder 4/9] RUN pnpm install`)),
    );
    askIdle.mockRejectedValueOnce(new Error(`the sandbox is not keeping waits`));
    buttonSaying(`Rebuild from checkout`)?.click();
    await nextTick();
    buttonSaying(`Rebuild now`)?.click();
    await nextTick();

    // The reader leaves Environment while the machine is still answering the start.
    app?.unmount();
    app = undefined;
    answer?.(started);
    await settleUi();

    expect(askIdle).toHaveBeenCalledWith(`host-1`);
    expect(operationAt(`environment/dev-rebuild/${slug}/policy`)?.state).toBe(`failed`);
    expect(useNotifications().receipt.value?.detail).toBe(`the sandbox is not keeping waits`);
    useNotifications().dismissReceipt();
});

// THE COST NOBODY CAN SEE FROM HERE. The build interrupts nothing, so the only moment this is worth saying is the
// one where it can still be avoided for free: before it starts, when waiting for the fleet to settle costs nothing.
it(`counts the turns the restart will interrupt before it is agreed to`, async () => {
    fleet.value = [{ status: `running` }, { status: `idle` }, { status: `starting` }];
    mount({ slug: nextSlug(), base: `intentic-sandbox:dev`, root: `/home/ada/intentic` });

    buttonSaying(`Rebuild from checkout`)?.click();
    await nextTick();
    // The default waits for them, and so costs none.
    expect(document.body.textContent).not.toContain(`agents are mid-turn`);
    await pickStartPolicy(`As soon as it's built`);

    expect(document.body.textContent).toContain(`2 agents are mid-turn`);
    expect(document.body.textContent).toContain(`would need sending again`);
});

// What the lane, the gate and the recovery panel ask when the sandbox goes quiet, wherever the reader is: whether that is
// this rebuild's restart. Every drop of a tunnel used to be, for as long as the rebuild ran or was held.
it(`explains a silence only once the restart can land, and not while the build runs or its gate is held`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`1`, `${DEV_REBUILD_HOLD_MARK} 1`, `@intentic/sandbox:build: cache miss, executing 1a`));
    const follower = useDevRebuild(slug);
    await follower.start(`host-1`);
    await settleUi(POLL_MS);
    expect(restartRunning(`sbx-1`)).toBe(`Rebuilding from your checkout`);
    expect(restartExpected(`sbx-1`)).toBeUndefined();

    const held = log(`1`, `${DEV_REBUILD_HOLD_MARK} 1`, `#27 naming to intentic-sandbox:dev`, DEV_REBUILD_WAITING_MARK);
    runDeviceCommand.mockResolvedValue(held);
    await settleUi(POLL_MS);
    expect(restartExpected(`sbx-1`)).toBeUndefined();
    runDeviceCommand.mockRejectedValue(new TypeError(`Failed to fetch`));
    await settleUi(POLL_MS);
    expect(restartExpected(`sbx-1`)).toBeUndefined();

    // Let through from another window: the hold file is gone, and ic looks for it within two seconds.
    runDeviceCommand.mockResolvedValue(log(`1`, `${DEV_REBUILD_HOLD_MARK} 0`, `#27 naming to intentic-sandbox:dev`, DEV_REBUILD_WAITING_MARK));
    await settleUi(POLL_MS);
    expect(restartExpected(`sbx-1`)?.quiet.title).toBe(`Restarting onto your new build`);

    runDeviceCommand.mockResolvedValue(log(`0`, `${DEV_REBUILD_EXIT_MARK} 0`));
    await settleUi(POLL_MS);
    expect(restartExpected(`sbx-1`)).toBeUndefined();
    expect(restartRunning(`sbx-1`)).toBeUndefined();
});

it(`says the restart from the moment the sandbox lets its own held gate through, before it drops`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`1`, `${DEV_REBUILD_HOLD_MARK} 1`, `#27 naming to intentic-sandbox:dev`, DEV_REBUILD_WAITING_MARK));
    const follower = useDevRebuild(slug);
    await follower.start(`host-1`);
    await settleUi(POLL_MS);
    expect(restartExpected(`sbx-1`)).toBeUndefined();

    follower.letThrough();
    await nextTick();
    expect(restartExpected(`sbx-1`)).toMatchObject({ fromPress: true, quiet: { title: `Restarting onto your new build` } });
});

it(`cancels after asking, and says the rebuild was cancelled`, async () => {
    const slug = nextSlug();
    const el = mount({ slug, base: `intentic-sandbox:dev`, root: `/home/ada/intentic` });
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`1`, `#12 [builder 4/9] RUN pnpm install`));
    await useDevRebuild(slug).start(`host-1`);
    await settleUi(POLL_MS);

    buttonSaying(`Cancel rebuild`)?.click();
    await nextTick();
    expect(document.body.textContent).toContain(`Cancel the rebuild?`);

    runDeviceCommand.mockResolvedValueOnce({ ok: true, message: `Cancelled.` });
    runDeviceCommand.mockResolvedValue(log(`0`, DEV_REBUILD_CANCEL_MARK, `${DEV_REBUILD_EXIT_MARK} 130`));
    const confirm = [...document.querySelectorAll(`[role="dialog"] button`)].find(
        (button): button is HTMLButtonElement => button instanceof HTMLButtonElement && button.textContent?.includes(`Cancel rebuild`) === true,
    );
    confirm?.click();
    await settleUi();
    await settleUi();

    expect(runDeviceCommand).toHaveBeenCalledWith(`host-1`, `dev-rebuild-cancel`);
    expect(el.textContent).toContain(`Rebuild cancelled`);
});

// The build is what loads the machine: rog stopped listing its sandboxes under one, and the card following it gave way to
// a command to paste, over a rebuild that was still running (2026-12-27).
it(`keeps following a rebuild whose computer stops listing its sandboxes`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValue(log(`2`, `@intentic/web:build: cache miss, executing 1234`));
    const { start } = useDevRebuild(slug);
    void start(`host-1`);
    await settleUi();
    const el = mount({ slug, base: `intentic-sandbox:dev`, root: `/home/ada/intentic` });
    await settleUi();
    expect(buttonSaying(`Cancel`)?.disabled).toBe(false);
    holder.value = undefined;
    await settleUi();
    expect(buttonSaying(`Cancel`)?.disabled).toBe(false);
    expect(el.textContent).not.toContain(`Copy command`);
});

it(`names why a rebuild is needed beside its button, and the command to copy where no computer here holds the checkout`, async () => {
    const need = { state: `rebuild` as const, changes: [`bins` as const, `source` as const], devMounts: true };
    const el = mount({ slug: nextSlug(), base: `intentic-sandbox:dev`, root: `/home/ada/intentic`, need });
    await settleUi();
    expect(el.querySelector(`[data-checkout-freshness="rebuild"]`)?.textContent).toContain(`Rebuild from checkout`);
    expect(el.querySelector(`[data-checkout-changes]`)?.textContent).toContain(`CLI scripts`);
    holder.value = undefined;
    await settleUi();
    expect(el.querySelector(`[data-door="nobody"]`)?.textContent).toContain(`Copy command`);
    expect(buttonSaying(`Rebuild from checkout`)).toBeUndefined();
});
