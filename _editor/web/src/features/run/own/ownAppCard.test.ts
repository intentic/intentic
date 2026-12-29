import "@intentic/testing/dom";
import type { DeviceRun } from "@intentic/sandbox-contract/schemas/run-targets";
import { installI18n } from "@intentic/ui/i18n";
import { ref } from "vue";
import { mounting } from "../../../testing/mounting";
import { RUN_ACTIONS, type RunActions } from "../runActions";
import type { RunBlock, RunItem } from "../runLanes";
import { type RunRow, SANDBOX } from "../runRows";
import OwnAppCard from "./OwnAppCard.vue";
import type { AppSpot } from "./ownApps";

// What an app's card offers, in order: what can be done with it where it is up, the press it is there for first, then a
// press for every machine it could be started on.

const ROW: RunRow = {
    key: `web`,
    name: `web`,
    description: undefined,
    found: undefined,
    sandboxId: `app:shop/web`,
    // SAFETY: only that it is listed is read here, so a Run is not still waiting for it.
    sandbox: { id: `app:shop/web`, servers: [] } as unknown as RunRow[`sandbox`],
    computers: true,
    device: undefined,
    job: false,
    isolated: false,
    command: undefined,
    build: undefined,
};
const item = (state: RunItem[`state`], run?: Partial<DeviceRun>): RunItem => ({
    key: `shop/web`,
    repo: `shop`,
    row: ROW,
    // SAFETY: the card reads only what each case names, and when it started.
    run: run === undefined ? undefined : ({ id: `r1`, name: `web`, state: `running`, ports: [], startedAt: `2026-12-25T10:00:00Z`, ...run } as DeviceRun),
    terminal: undefined,
    state,
});
const jobItem = (state: RunItem[`state`], run?: Partial<DeviceRun>): RunItem => ({
    ...item(state, run),
    row: { ...ROW, sandboxId: undefined, sandbox: undefined, computers: false, device: `pc`, job: true },
    terminal: state === `running` ? { repo: `shop`, target: `web`, session: `job-run` } : undefined,
});
const BUILT = { commit: `a91c3e2f00`, changed: 0, at: `2026-12-25T09:00:00Z` } as DeviceRun[`builtFrom`];
const spot = (place: string, of: RunItem, block?: RunBlock): AppSpot => ({ place, block, item: of, home: true });

const mount = mounting();
const pressed: unknown[][] = [];
beforeEach(() => pressed.splice(0));
const card = (...spots: [AppSpot, ...AppSpot[]]): HTMLElement => {
    // SAFETY: what a card reads of the view's presses.
    const actions = {
        pressing: () => false,
        pending: () => false,
        stopping: () => false,
        isOpen: () => false,
        setOpen: () => undefined,
        run: (...said: unknown[]) => pressed.push(said),
        logRun: ref(undefined),
        log: { lines: ref([]), failure: ref(undefined) },
    } as unknown as RunActions;
    return mount(OwnAppCard, { app: { key: `shop/web`, spots }, titled: true }, { plugins: [installI18n], provides: [{ key: RUN_ACTIONS, value: actions }] });
};
const buttons = (element: HTMLElement): HTMLButtonElement[] => [...element.querySelectorAll(`button`)].filter((button) => button.textContent.trim() !== `Details`);
const labels = (element: HTMLElement): string[] => buttons(element).map((button) => button.textContent.trim());

it.each<[string, string[], AppSpot]>([
    [`its preview while the sandbox serves it`, [`Preview`], spot(SANDBOX, item(`running`))],
    [`one press for the one place it can run`, [`Run on pc`], spot(`pc`, item(`idle`))],
    [`the screen it shows on while it runs there`, [`Screen`, `Terminal`, `Restart`, `Stop`], spot(`pc`, item(`running`, {}))],
    [`Restart first once work landed after its build`, [`Restart`, `Screen`, `Terminal`, `Stop`], spot(`pc`, item(`running`, { builtFrom: BUILT, landsSince: 3 }))],
    [`a job's terminal while it works, though its computer is asleep`, [`Terminal`, `Stop`], spot(`pc`, jobItem(`running`, {}), `offline`)],
    [`Run once a job failed, though its computer is asleep`, [`Run`], spot(`pc`, jobItem(`failed`, { state: `ended`, said: `no answer`, exitCode: 1 }), `offline`)],
    [`nothing on a computer that takes no press now`, [], spot(`pc`, item(`running`, {}), `offline`)],
])(`offers %s`, (_what, expected, at) => {
    expect(labels(card(at))).toEqual(expected);
});

it(`offers every machine it is not on by name, beside what it does where it is`, () => {
    const element = card(spot(`pc`, item(`running`, {})), spot(SANDBOX, item(`idle`)), spot(`rog`, item(`idle`)), spot(`mac`, item(`idle`), `offline`));
    expect(labels(element)).toEqual([`Screen`, `Terminal`, `Restart`, `Stop`, `Sandbox`, `rog`]);
    // One asleep is named with why, and takes no press.
    expect(element.textContent).toContain(`Asleep or offline`);
    buttons(element).at(-1)?.click();
    expect(pressed).toEqual([[`shop`, `web`, `rog`]]);
});
