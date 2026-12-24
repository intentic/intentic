//
// THE DEV REBUILD CARD. The build runs on another machine, detached, and ends by replacing the container this page is
// talking to — so what is pinned here is that the card keeps saying something the whole way through: while it builds,
// while the sandbox restarts underneath it, and after a remount that threw the component away mid-build.
import "@intentic/testing/dom";
import {
    DEV_REBUILD_CANCEL_MARK,
    DEV_REBUILD_EXIT_MARK,
    DEV_REBUILD_HOLD_MARK,
    DEV_REBUILD_QUIET_MARK,
    DEV_REBUILD_TASKS_MARK,
    DEV_REBUILD_WAITING_MARK,
    devRebuildLogPath,
} from "@intentic/sandbox-contract/schemas/devices";
import type { AutoUpdateHold } from "@intentic/sandbox-contract/schemas/updates";
import PrimeVue from "primevue/config";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { type App, createApp, effectScope, h, nextTick, ref } from "vue";
import { IconStub } from "@intentic/ui/testing";
import { hubWorkKey } from "../../../../workbench/operations/hubSection";
import { hubWorkRunning } from "../../../../workbench/hub/hubWork";
import { operationAt } from "../../../../workbench/operations/operations";
import { useNotifications } from "../../../../workbench/notifications/notifications";

const hostId = ref<string | undefined>(`host-1`);
// The device list's own read: answered unless a test holds it back.
const devicesRead = ref<{ state: string }>({ state: `ready` });
// What the card asks the door rule about: its own checkout, since one PC answers for this container through several
// doors and only the checkout's path picks between them.
const askedAbout: (string | undefined)[] = [];
const runDeviceCommand = jest.fn();
jest.doMock(`../../../../models/sandbox/devices/useDevices`, () => ({
    useHostHolding: (_slug: () => string | undefined, path: () => string | undefined) => {
        askedAbout.push(path());
        return hostId;
    },
    useDevices: () => ({ devices: ref([]), loaded: devicesRead }),
    runDeviceCommand,
}));
// useEndpoint reads the daemon's address as it loads (its stream carrier), so the mock carries one.
jest.doMock(`../../../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ activeSandboxId: ref(`sbx-1`), daemonUrl: ref(undefined), active: ref(undefined) }) }));
// What the restart will interrupt, and whether it hands it back: both are read at the moment of asking, so both are
// driven from here. `turnInFlight` stays real — what counts as mid-turn is not this card's opinion.
const fleet = ref<{ status: string }[]>([]);
jest.doMock(`../../../../models/fleet/useAgents`, () => ({ useAgents: () => ({ fleet }) }));
const settings = ref<{ autoResumeOnRestart: boolean } | undefined>(undefined);
jest.doMock(`../../../../models/sandbox/useSandboxSettings`, () => ({ useSandboxSettings: () => ({ settings }) }));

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
const { OUT_OF_CONTACT_MS, useDevRebuild: followRebuild } = await import("./useDevRebuild");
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

const mount = (props: { slug: string; base: string; root?: string; recipePending?: boolean }): HTMLElement => {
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
// The silence ceiling that ends a follow for good: useDevRebuild.ts ABANDON_MS.
const ABANDON_MS = 15 * 60_000;
const settleUi = async (ms = 0): Promise<void> => {
    await advanceTimersByTimeAsync(ms);
    await nextTick();
};

beforeEach(() => {
    activeSandboxId.value = `sbx-1`;
    scope = effectScope();
    jest.useFakeTimers();
    askedAbout.length = 0;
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
    settings.value = undefined;
    // A run this test left in flight is module state like the run itself, and would be counted by the next test's
    // row.
    hostId.value = `host-1`;
    devicesRead.value = { state: `ready` };
    document.body.innerHTML = ``;
    jest.restoreAllMocks();
});

it(`renders button and reveals command overlay with cost on focus`, async () => {
    const root = `/home/radarsu/intentic/workspace-82789f4106b4/intentic`;
    const el = mount({ slug: nextSlug(), base: `intentic-sandbox:dev`, root });
    const button = el.querySelector(`button`);

    // The device it fires at is the one that holds this checkout: the Windows door onto the same PC reports the same
    // container and answers a `sh` line with a parse error.
    expect(askedAbout).toContain(root);
    expect(button).not.toBeNull();
    expect(el.textContent).not.toContain(`Runs intentic-sandbox:dev from your checkout`);

    const trigger = el.querySelector(`div.inline-flex`);
    expect(trigger).not.toBeNull();

    trigger?.dispatchEvent(new FocusEvent(`focusin`));
    await nextTick();

    const overlay = document.querySelector(`.ui-anchored-right`);
    expect(overlay).not.toBeNull();
    expect(overlay?.textContent).toContain(`Runs intentic-sandbox:dev from your checkout, not a published release.`);
    expect(overlay?.textContent).toContain(`pnpm rebuild:sandbox`);
    expect(overlay?.textContent).toContain(root);
    expect(overlay?.textContent).toContain(`Builds the image while you keep working`);
});

it(`renders rebuild command in fallback when device is absent`, () => {
    hostId.value = undefined;
    const el = mount({ slug: nextSlug(), base: `intentic-sandbox:dev`, root: `/home/radarsu/intentic` });
    expect(el.textContent).toContain(`Rebuild command`);
    expect(el.textContent).toContain(`pnpm rebuild:sandbox`);
    expect(el.textContent).not.toContain(`Runs intentic-sandbox:dev from your checkout, not a published release.`);
});

// The device list not having answered yet says nothing about the machine: a loaded sandbox takes seconds over its first
// read, and the command drawn for that wait made the offer flicker between a button and a paste.
it(`waits on a busy button, not the command, while the device list is still being read`, () => {
    hostId.value = undefined;
    devicesRead.value = { state: `waiting` };
    const el = mount({ slug: nextSlug(), base: `intentic-sandbox:dev`, root: `/home/radarsu/intentic` });
    expect(el.textContent).not.toContain(`Rebuild command`);
    expect(buttonSaying(`Rebuild from checkout`)?.disabled).toBe(true);
});

// THE OFFER IS A BUTTON, NOT A PARAGRAPH. This rebuild applies the waiting recipe too — it rebases the overlay onto
// the base it builds — and on a checkout-built sandbox it is the Environment card's only rebuild. The sentence that
// once sat above it to tell it apart from a second, quicker one is gone with that second button; the fact is said
// where it is weighed, in the dialog that asks.
it(`says it applies the waiting recipe at the confirmation, and nowhere on the card`, async () => {
    const el = mount({ slug: nextSlug(), base: `intentic-sandbox:dev`, root: `/home/ada/intentic`, recipePending: true });

    expect(el.textContent).not.toContain(`that applies this same recipe`);
    expect(el.textContent).not.toContain(`takes longer than the rebuild above`);
    expect(el.textContent).toBe(`Rebuild from checkout`);
    // A hammer, not the bolt a swap onto an existing image wears: this one builds the image first.
    expect(el.querySelector(`button [data-icon]`)?.getAttribute(`data-icon`)).toBe(`hammer`);

    buttonSaying(`Rebuild from checkout`)?.click();
    await nextTick();

    expect(document.body.textContent).toContain(`Your approved recipe is applied as part of this`);
    expect(document.body.textContent).toContain(`the pending rebuild clears once the sandbox is back`);
});

// The same offer is the step that finishes a pending recipe, and a tool kept to hand when nothing is waiting: the
// tier follows the recipe.
it(`draws the offer a tier down when nothing is waiting on it`, () => {
    const step = mount({ slug: nextSlug(), base: `intentic-sandbox:dev`, root: `/home/ada/intentic`, recipePending: true });
    expect(step.querySelector(`button`)?.classList.contains(`p-button-secondary`)).toBe(false);
    app?.unmount();
    document.body.innerHTML = ``;

    const offer = mount({ slug: nextSlug(), base: `intentic-sandbox:dev`, root: `/home/ada/intentic` });
    expect(offer.querySelector(`button`)?.classList.contains(`p-button-secondary`)).toBe(true);
});

// Nothing pending is the dev loop's ordinary state. Promising to apply a recipe there would be the same misdirection
// pointed the other way, so the offer keeps to what it does: picks up the code.
it(`promises no recipe when none is waiting`, async () => {
    const el = mount({ slug: nextSlug(), base: `intentic-sandbox:dev`, root: `/home/ada/intentic` });

    expect(el.textContent).not.toContain(`applies this same recipe`);

    buttonSaying(`Rebuild from checkout`)?.click();
    await nextTick();

    expect(document.body.textContent).toContain(`Rebuild from checkout?`);
    expect(document.body.textContent).not.toContain(`Your approved recipe is applied`);
});

it(`confirms first, then puts the run where the offer was`, async () => {
    const slug = nextSlug();
    const el = mount({ slug, base: `intentic-sandbox:dev`, root: `/home/ada/intentic` });
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`1`, `#1 [internal] load build definition`));

    buttonSaying(`Rebuild from checkout`)?.click();
    await nextTick();
    expect(document.body.textContent).toContain(`Rebuild from checkout?`);
    // The two costs are told apart rather than run through one sentence: the minutes that interrupt nothing, and the
    // half-minute that does.
    expect(document.body.textContent).toContain(`Builds the image`);
    expect(document.body.textContent).toContain(`Restarts the sandbox`);
    expect(document.body.textContent).toContain(`~30s`);
    // The checkout is named in full, split for reading, not summarised away.
    expect(document.body.textContent).toContain(`/home/ada/`);
    expect(document.body.textContent).toContain(`intentic`);
    // The header icon means this dialog draws its own title bar, which drops the one `aria-labelledby` points at: a
    // dangling reference leaves the box announced with no name at all.
    const named = document.querySelector(`[role="dialog"]`)?.getAttribute(`aria-labelledby`) ?? ``;
    expect(document.getElementById(named)?.textContent).toBe(`Rebuild from checkout?`);

    buttonSaying(`Rebuild now`)?.click();
    await settleUi();

    expect(runDeviceCommand).toHaveBeenCalledWith(`host-1`, `dev-rebuild`);
    // The group's badge already says "rebuilding": the run draws no heading of its own while it builds, and the bar
    // keeps it as its name.
    expect(el.textContent).not.toContain(`Rebuilding`);
    expect(el.querySelector(`[role="progressbar"]`)?.getAttribute(`aria-label`)).toBe(`Rebuilding`);
    // Asked to wait for the fleet by default, so nobody's turn is the price of not reading the picker.
    expect(askIdle).toHaveBeenCalledWith(`host-1`);
    // ONE WAIT, DRAWN ONCE. The offer leaves while its own run is on screen, so a disabled button can't sit there
    // spinning beside the card that already says the same thing — the single spinner is the running step's.
    expect(buttonSaying(`Rebuild from checkout`)).toBeUndefined();
    expect(el.querySelectorAll(`[data-spin]`)).toHaveLength(1);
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

it(`says the turns come back when this sandbox resumes them after a restart`, async () => {
    fleet.value = [{ status: `running` }];
    settings.value = { autoResumeOnRestart: true };
    mount({ slug: nextSlug(), base: `intentic-sandbox:dev`, root: `/home/ada/intentic` });

    buttonSaying(`Rebuild from checkout`)?.click();
    await nextTick();
    await pickStartPolicy(`As soon as it's built`);

    expect(document.body.textContent).toContain(`An agent is mid-turn`);
    expect(document.body.textContent).toContain(`picked up once the sandbox is back`);
});

it(`says nothing about interrupted work when there is none to interrupt`, async () => {
    mount({ slug: nextSlug(), base: `intentic-sandbox:dev`, root: `/home/ada/intentic` });

    buttonSaying(`Rebuild from checkout`)?.click();
    await nextTick();

    expect(document.body.textContent).toContain(`Rebuild from checkout?`);
    expect(document.body.textContent).not.toContain(`An agent is mid-turn`);
});

// The complaint this card is answering: a message, and nothing else, for minutes. What it answers it with is the
// build's own named steps and docker's own layer count — not the build output, which is the next test.
it(`names the step it is on, with a running clock and the layer docker is on`, async () => {
    const slug = nextSlug();
    const el = mount({ slug, base: `intentic-sandbox:dev`, root: `/home/ada/intentic` });
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`2`, `${DEV_REBUILD_HOLD_MARK} 0`, `#12 [builder 4/9] RUN pnpm install`));

    await useDevRebuild(slug).start(`host-1`);
    await settleUi();

    expect(el.textContent).toContain(`Building the image`);
    expect(el.textContent).toContain(`layer 4 of 9`);
    // Not held at its gate, so it restarts on its own.
    expect(el.textContent).toContain(`As soon as it's built`);
    // That the build outlives this page is said by the hub row, where leaving it can be seen.
    expect(el.textContent).not.toContain(`it keeps going even if you leave this page`);
    expect(hubWorkRunning(hubWorkKey(`sandbox`, `environment`))).toBe(`Rebuilding from your checkout`);

    await settleUi(POLL_MS * 16);
    expect(el.textContent).toMatch(/1m \d{1,2}s/);
});

// A DOCKER BUILD'S OUTPUT IS NOT PROGRESS, it is the material for the one minute in twenty where something is wrong.
// So it is out of the way by default, and one click brings it back verbatim.
it(`keeps the machine's output behind a toggle while the build is healthy`, async () => {
    const slug = nextSlug();
    const el = mount({ slug, base: `intentic-sandbox:dev`, root: `/home/ada/intentic` });
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`2`, `#12 [builder 4/9] RUN pnpm install`));

    await useDevRebuild(slug).start(`host-1`);
    await settleUi();

    expect(el.textContent).not.toContain(`#12 [builder 4/9] RUN pnpm install`);

    buttonSaying(`Show the build log`)?.click();
    await nextTick();

    expect(el.textContent).toContain(`#12 [builder 4/9] RUN pnpm install`);
    expect(el.textContent).toContain(devRebuildLogPath(slug));
});

// A build inside a slow docker layer prints nothing for minutes. A still pane is not a stuck build, and after a while
// the card has to be the one to say which it is.
it(`explains a log that has gone quiet instead of leaving it to be read as stuck`, async () => {
    const slug = nextSlug();
    const el = mount({ slug, base: `intentic-sandbox:dev`, root: `/home/ada/intentic` });
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`240`, `#9 [builder 5/9] RUN cargo build --release`));

    await useDevRebuild(slug).start(`host-1`);
    await settleUi();

    expect(el.textContent).toContain(`no output for 4m`);
});

// The build's last act replaces this container, so the daemon answering these reads dies mid-build. That is the swap.
it(`says the sandbox is restarting when the daemon goes quiet mid-build`, async () => {
    const slug = nextSlug();
    const el = mount({ slug, base: `intentic-sandbox:dev`, root: `/home/ada/intentic` });
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`1`, `#18 exporting to image`));
    await useDevRebuild(slug).start(`host-1`);
    await settleUi();

    runDeviceCommand.mockRejectedValue(new TypeError(`Failed to fetch`));
    await settleUi(POLL_MS);

    expect(el.textContent).toContain(`Restarting onto the new image`);
    // What it printed before the connection went is still there: the restart is not a reason to forget it.
    buttonSaying(`Show the build log`)?.click();
    await nextTick();
    expect(el.textContent).toContain(`#18 exporting to image`);
});

it(`reports a finished rebuild with how long it took`, async () => {
    const slug = nextSlug();
    const el = mount({ slug, base: `intentic-sandbox:dev`, root: `/home/ada/intentic` });
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`1`, `#20 naming to intentic-sandbox:dev`));
    await useDevRebuild(slug).start(`host-1`);
    await settleUi(POLL_MS * 30);

    runDeviceCommand.mockResolvedValue(log(`0`, `#20 naming to intentic-sandbox:dev`, `${DEV_REBUILD_EXIT_MARK} 0`));
    await settleUi(POLL_MS);

    expect(el.textContent).toMatch(/Rebuilt\s*2m \d{1,2}s/);
    expect(buttonSaying(`Rebuild from checkout`)).toBeInstanceOf(HTMLButtonElement);
    // And the hub row stops turning with it: a mark left over a finished build is worse than none.
    expect(hubWorkRunning(hubWorkKey(`sandbox`, `environment`))).toBeUndefined();
});

// A full rebuild on the machine this repo is developed on has taken two hours. A card that gave up at 45 minutes
// called a healthy build lost, with its log still growing on screen.
it(`keeps following a build that runs for hours while its log keeps growing`, async () => {
    const slug = nextSlug();
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`3`, `#10 [builder 6/9] RUN cargo install cargo-xwin`));
    await useDevRebuild(slug).start(`host-1`);

    // A second past the ninety-five minutes: a timer due exactly at a window's edge is left for the next advance. The
    // follow is module state and outlives any card, so the hours pass with none drawn: a card re-rendering every second
    // of them is thousands of renders, which on a loaded CI runner outran the unit budget. Drawn once they are up, the
    // card reads the same run.
    await settleUi(95 * 60_000 + 1_000);
    const el = mount({ slug, base: `intentic-sandbox:dev`, root: `/home/ada/intentic` });
    await settleUi();

    expect(el.textContent).toContain(`Building the image`);
    expect(el.textContent).toContain(`layer 6 of 9`);
    expect(el.textContent).not.toContain(`stopped reporting`);
    expect(el.textContent).toMatch(/1h 35m/);
});

it(`gives a failed rebuild its exit status and points at the whole log`, async () => {
    const slug = nextSlug();
    const el = mount({ slug, base: `intentic-sandbox:dev`, root: `/home/ada/intentic` });
    runDeviceCommand
        .mockResolvedValueOnce(started)
        .mockResolvedValue(log(`0`, `ERROR: failed to solve: process did not complete`, `${DEV_REBUILD_EXIT_MARK} 1`));

    await useDevRebuild(slug).start(`host-1`);
    await settleUi();

    expect(el.textContent).toContain(`Rebuild failed (exit 1)`);
    expect(el.textContent).toContain(`ERROR: failed to solve: process did not complete`);
    expect(el.textContent).toContain(devRebuildLogPath(slug));
});

// Switching views unmounts this card. The build carries on; so must what the reader is told about it.
it(`picks a running build back up after the card has been thrown away and redrawn`, async () => {
    const slug = nextSlug();
    const first = mount({ slug, base: `intentic-sandbox:dev`, root: `/home/ada/intentic` });
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`3`, `#7 [builder 3/9] COPY . .`));
    await useDevRebuild(slug).start(`host-1`);
    await settleUi();
    expect(first.textContent).toContain(`layer 3 of 9`);

    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;

    const second = mount({ slug, base: `intentic-sandbox:dev`, root: `/home/ada/intentic` });
    await settleUi();
    expect(second.textContent).toContain(`Building the image`);
    expect(second.textContent).toContain(`layer 3 of 9`);
    // The lines survive the remount too, one click away — the toggle is the card's, not the run's.
    buttonSaying(`Show the build log`)?.click();
    await nextTick();
    expect(second.textContent).toContain(`#7 [builder 3/9] COPY . .`);
    // One build, not two: remounting the card must never fire a second rebuild.
    expect(runDeviceCommand.mock.calls.filter(([, command]) => command === `dev-rebuild`)).toHaveLength(1);
});

// Reloading, and the restart itself, wipe the page's memory; the marker plus the machine's log are what bring the
// answer back.
it(`reports how a rebuild ended to a page that was reloaded while it ran`, async () => {
    const slug = nextSlug();
    localStorage.setItem(`intentic.devRebuild.${slug}`, String(Date.now() - 420_000));
    runDeviceCommand.mockResolvedValue(log(`2`, `#20 naming to intentic-sandbox:dev`, `${DEV_REBUILD_EXIT_MARK} 0`));

    const el = mount({ slug, base: `intentic-sandbox:dev`, root: `/home/ada/intentic` });
    await settleUi();

    expect(el.textContent).toMatch(/Rebuilt\s*7m/);
});

// THE RESTART THAT NEVER CAME BACK. On 2026-10-06 the new daemon crash-looped, and this card said "Restarting onto it /
// reconnects on its own" for eighteen minutes while the machine that ran the rebuild already held the answer in its
// log. Nothing else can reach that machine from here — its agent rides the same daemon — so the card names the lines
// that read the answer there.
const LOST_CONTACT = `This page lost contact with your sandbox while it was restarting.`;
const STILL_TRYING = `How the rebuild ended is recorded on the machine that runs it. This page keeps trying, and picks the rebuild back up if your sandbox answers.`;
const STOPPED_TRYING = `This page has stopped trying. How the rebuild ended is recorded on the machine that ran it.`;
const RESTARTING = `Restarting onto the new image`;
const READ_THERE = `Read it on the machine that runs the rebuild`;

const outcomeLines = (slug: string): string => `tail -n 40 ${devRebuildLogPath(slug)}\nic sandbox logs ${slug}\nic sandbox doctor ${slug}`;
// The code block under a label, read as the text it would copy.
const codeUnder = (label: string): string | undefined =>
    [...document.querySelectorAll(`.ui-code`)].find((block) => block.textContent?.startsWith(label))?.querySelector(`pre`)?.textContent ?? undefined;

// Into the restart step, then the daemon goes: the last read that lands is the one the follow starts with.
const severedMidSwap = async (slug: string): Promise<HTMLElement> => {
    const el = mount({ slug, base: `intentic-sandbox:dev`, root: `/home/ada/intentic` });
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`1`, `#18 exporting to image`));
    await useDevRebuild(slug).start(`host-1`);
    await settleUi();
    runDeviceCommand.mockRejectedValue(new TypeError(`Failed to fetch`));
    return el;
};

it(`stops promising a reconnect once the restart has gone unheard for two minutes, and says where the ending is`, async () => {
    const slug = nextSlug();
    const el = await severedMidSwap(slug);

    // A poll short of the patience: still the swap a healthy restart is.
    await settleUi(OUT_OF_CONTACT_MS - POLL_MS);
    expect(el.textContent).toContain(`Restarting onto it`);
    expect(el.textContent).toContain(RESTARTING);
    expect(el.textContent).not.toContain(LOST_CONTACT);
    expect(codeUnder(READ_THERE)).toBeUndefined();

    await settleUi(2 * POLL_MS);
    expect(el.textContent).toContain(LOST_CONTACT);
    expect(el.textContent).toContain(STILL_TRYING);
    expect(codeUnder(READ_THERE)).toBe(outcomeLines(slug));
    // No spinner claims the step is still going; the step this page lost sight of says it does not know.
    expect(el.querySelectorAll(`[data-spin]`)).toHaveLength(0);
    expect(el.querySelectorAll(`[data-icon="question-circle"]`)).toHaveLength(1);
    // Not a failure yet, so the log stays where the reader left it.
    expect(el.textContent).not.toContain(`#18 exporting to image`);

    // And the follow goes on underneath.
    const asked = runDeviceCommand.mock.calls.length;
    await settleUi(3 * POLL_MS);
    expect(runDeviceCommand.mock.calls.length).toBeGreaterThanOrEqual(asked + 3);
});

it(`picks the rebuild back up when the sandbox answers again`, async () => {
    const slug = nextSlug();
    const el = await severedMidSwap(slug);
    await settleUi(OUT_OF_CONTACT_MS + POLL_MS);
    expect(el.textContent).toContain(LOST_CONTACT);

    runDeviceCommand.mockResolvedValue(log(`2`, `#18 exporting to image`, `intentic: waiting for the sandbox daemon to come up…`));
    await settleUi(POLL_MS);
    expect(el.textContent).not.toContain(LOST_CONTACT);
    expect(codeUnder(READ_THERE)).toBeUndefined();
    expect(el.textContent).toContain(RESTARTING);
    // Its words stay in the log: the heading already says what the sandbox is doing.
    expect(el.textContent).not.toContain(`waiting for the sandbox daemon`);
    expect(el.querySelectorAll(`[data-spin]`)).toHaveLength(1);

    runDeviceCommand.mockResolvedValue(log(`1`, `intentic: sandbox is live on intentic-sandbox:dev — docker logs -f intentic-sandbox-box`, `${DEV_REBUILD_EXIT_MARK} 0`));
    await settleUi(POLL_MS);
    expect(el.textContent).toMatch(/Rebuilt\s*\d/);
    expect(el.textContent).not.toContain(LOST_CONTACT);
});

// The ceiling still ends the follow, and what it leaves on the card is the same way to the answer — not the sentence
// for a log that went quiet, which is not what happened.
it(`settles a restart that never answered as lost contact, with the same way to the ending`, async () => {
    const slug = nextSlug();
    const el = await severedMidSwap(slug);
    await settleUi(ABANDON_MS + 2 * POLL_MS);

    expect(el.textContent).toContain(LOST_CONTACT);
    expect(el.textContent).toContain(STOPPED_TRYING);
    expect(el.textContent).not.toContain(STILL_TRYING);
    expect(el.textContent).not.toContain(`That rebuild stopped reporting`);
    expect(el.textContent).not.toContain(`Nothing has been written to its log`);
    expect(codeUnder(READ_THERE)).toBe(outcomeLines(slug));
    expect(buttonSaying(`Dismiss`)).toBeInstanceOf(HTMLButtonElement);

    const asked = runDeviceCommand.mock.calls.length;
    await settleUi(3 * POLL_MS);
    expect(runDeviceCommand).toHaveBeenCalledTimes(asked);
});

// A reload mid-swap wipes the page's memory and keeps this browser's storage. A second sandbox handed the first one's
// storage is that page exactly: a run nothing here remembers, beside the record the follow left.
it(`paints a reload in the restart step as the silence it already was, not a fresh restart`, async () => {
    const slug = nextSlug();
    await severedMidSwap(slug);
    await settleUi(3 * 60_000);
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;

    const reloadedAs = nextSlug();
    const own = `intentic.restart.sbx-1.sandbox/${slug}/checkout-rebuild`;
    localStorage.setItem(own.replace(slug, reloadedAs), localStorage.getItem(own)?.replaceAll(slug, reloadedAs) ?? ``);
    const el = mount({ slug: reloadedAs, base: `intentic-sandbox:dev`, root: `/home/ada/intentic` });
    await nextTick();

    // From the first paint, before any read has had the chance to fail again.
    expect(el.textContent).toContain(LOST_CONTACT);
    expect(codeUnder(READ_THERE)).toBe(outcomeLines(reloadedAs));
});

// WHAT IS LEFT, said only from a run that was measured: the last rebuild this browser watched end to end.
it(`says how long is left from the last run's own lengths, and how far turbo has got against its last total`, async () => {
    const slug = nextSlug();
    localStorage.setItem(`intentic.devRebuild.${slug}.took`, JSON.stringify({ v: 3, ms: { compile: 60_000, image: 240_000, swap: 30_000 }, tasks: 48, at: 1 }));
    const el = mount({ slug, base: `intentic-sandbox:dev`, root: `/home/ada/intentic` });
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(
        log(`1`, `${DEV_REBUILD_HOLD_MARK} 0`, `${DEV_REBUILD_TASKS_MARK} 12 -`, `@intentic/sandbox:build: cache miss, executing 1a`),
    );
    await useDevRebuild(slug).start(`host-1`);
    await settleUi(POLL_MS);

    expect(el.textContent).toMatch(/about \d+ minutes? left/);
    expect(el.textContent).toContain(`12 of ~48 packages`);
    // A step still to come says what it took last time, beside its own name rather than a card's width away.
    expect(el.textContent).toContain(`~4m`);
    expect(el.querySelector(`[role="progressbar"]`)?.getAttribute(`aria-valuetext`)).toContain(`Compiling your packages`);
});

it(`says nothing about time left before any run was measured, only how long it has been going`, async () => {
    const slug = nextSlug();
    const el = mount({ slug, base: `intentic-sandbox:dev`, root: `/home/ada/intentic` });
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`1`, `#12 [builder 4/9] RUN pnpm install`));
    await useDevRebuild(slug).start(`host-1`);
    await settleUi(POLL_MS);

    expect(el.textContent).not.toMatch(/left/);
});

// WHEN THE RESTART LANDS is decided where it is read, and changeable until the build gets to its gate.
it(`holds the restart when the owner picks "When I say", and lets it through from the head line once it is built`, async () => {
    const slug = nextSlug();
    const el = mount({ slug, base: `intentic-sandbox:dev`, root: `/home/ada/intentic` });
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`1`, `${DEV_REBUILD_HOLD_MARK} 0`, `#12 [builder 4/9] RUN pnpm install`));
    await useDevRebuild(slug).start(`host-1`);
    await settleUi(POLL_MS);
    expect(el.textContent).toContain(`As soon as it's built`);

    runDeviceCommand.mockResolvedValue(log(`1`, `${DEV_REBUILD_HOLD_MARK} 1`, `#27 naming to intentic-sandbox:dev`, DEV_REBUILD_WAITING_MARK));
    await settleUi(POLL_MS);
    expect(el.textContent).toContain(`Built, waiting to restart`);

    runDeviceCommand.mockClear();
    // The machine answers slowly: what the card says before it does is the press's own doing.
    runDeviceCommand.mockImplementation(() => new Promise(() => undefined));
    buttonSaying(`Restart now`)?.click();
    await nextTick();
    expect(runDeviceCommand).toHaveBeenCalledWith(`host-1`, `dev-rebuild-release`);
    expect(buttonSaying(`Restart now`)).toBeUndefined();
    expect(el.textContent).toContain(`Restarting onto the new image`);
    // Every surface says the sandbox is restarting from the press, not from when it goes quiet seconds later.
    expect(restartExpected(`sbx-1`)).toMatchObject({ fromPress: true, quiet: { title: `Restarting onto your new build` } });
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

it(`hands an idle-wait to the sandbox, and says what it is waiting on once it is built`, async () => {
    const slug = nextSlug();
    const el = mount({ slug, base: `intentic-sandbox:dev`, root: `/home/ada/intentic` });
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`1`, `${DEV_REBUILD_HOLD_MARK} 1`, DEV_REBUILD_WAITING_MARK));
    const names = [`Fix the login bug`, `Audit the fence`, `Read the logs`];
    idleWait.value = { phase: `waiting`, waitingOn: names, holds: [{ kind: `agents`, names }, { kind: `schedule` }] };
    await useDevRebuild(slug).start(`host-1`);
    await settleUi(POLL_MS);

    expect(el.textContent).toContain(`Built, restarts at a quiet moment`);
    // The first by name and a count of the rest: a list of turn titles is not read inline.
    expect(el.textContent).toContain(`Fix the login bug and 2 more are working`);
    expect(el.textContent).toContain(`Something scheduled runs in a few minutes`);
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

// ic's caution about the environment's recipe comes before minutes of docker (rog, 2026-12-24). Read as the restart, it
// took away both levers of a build that had not restarted anything, and put its own cut-off words under the step.
it(`keeps the cancel and the choice of when to restart through a caution ic prints while it still builds`, async () => {
    const slug = nextSlug();
    const el = mount({ slug, base: `intentic-sandbox:dev`, root: `/home/ada/intentic` });
    runDeviceCommand
        .mockResolvedValueOnce(started)
        .mockResolvedValue(
            log(`1`, `${DEV_REBUILD_HOLD_MARK} 0`, `#24 naming to docker.io/library/intentic-sandbox:dev`, `intentic: intentic-sandbox:dev could not compose this sandbox's environment`),
        );
    await useDevRebuild(slug).start(`host-1`);
    await settleUi(POLL_MS);

    expect(el.textContent).not.toContain(`Restarting onto the new image`);
    expect(el.textContent).not.toContain(`could not compose`);
    expect(buttonSaying(`Cancel rebuild`)?.disabled).toBe(false);
    expect(el.textContent).toContain(`As soon as it's built`);
});

it(`offers no cancel once the restart has begun`, async () => {
    const slug = nextSlug();
    const el = mount({ slug, base: `intentic-sandbox:dev`, root: `/home/ada/intentic` });
    runDeviceCommand.mockResolvedValueOnce(started).mockResolvedValue(log(`1`, `intentic: recreating the sandbox from intentic-sandbox:dev…`));
    await useDevRebuild(slug).start(`host-1`);
    await settleUi(POLL_MS);

    expect(el.textContent).toContain(`Restarting onto the new image`);
    expect(buttonSaying(`Cancel rebuild`)).toBeUndefined();
});
