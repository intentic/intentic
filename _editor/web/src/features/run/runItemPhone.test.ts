import "@intentic/testing/dom";
import type { DeviceRun } from "@intentic/sandbox-contract/schemas/run-targets";
import { installI18n } from "@intentic/ui/i18n";
import { defineComponent, h, ref } from "vue";
import { mounting } from "../../testing/mounting";
import { RUN_ACTIONS, type RunActions } from "./runActions";
import RunItemPhone from "./RunItemPhone.vue";
import type { RunBlock, RunItem } from "./runLanes";
import { type RunRow, SANDBOX } from "./runRows";
import { useRunItem } from "./useRunItem";

// A phone's row has room for one press, so which one it is decides what the row is for: what its app is there for now.

const ROW: RunRow = {
    key: `web`,
    name: `web`,
    description: undefined,
    found: undefined,
    sandboxId: `app:shop/web`,
    sandbox: undefined,
    computers: true,
    device: undefined,
    job: false,
    isolated: false,
    command: `pnpm dev`,
    build: `pnpm build`,
};
const item = (state: RunItem[`state`], run?: Partial<DeviceRun>): RunItem => ({
    key: `shop/web`,
    repo: `shop`,
    row: ROW,
    // SAFETY: the row reads only what each case names, and when it started.
    run: run === undefined ? undefined : ({ id: `r1`, name: `web`, state: `running`, ports: [], startedAt: `2026-12-25T10:00:00Z`, ...run } as DeviceRun),
    terminal: undefined,
    state,
});
const JOB: RunRow = { ...ROW, sandboxId: undefined, computers: false, device: `pc`, job: true };
const jobItem = (state: RunItem[`state`], run?: Partial<DeviceRun>): RunItem => ({
    ...item(state, run),
    row: JOB,
    terminal: state === `running` ? { repo: `shop`, target: `web`, session: `job-run` } : undefined,
});
const BUILT = { commit: `a91c3e2f00`, changed: 0, at: `2026-12-25T09:00:00Z` } as DeviceRun[`builtFrom`];

const mount = mounting();
const presses = (place: string, of: RunItem, block?: RunBlock): string[] => {
    // SAFETY: what a closed row reads of the view's presses.
    const actions = {
        pressing: () => false,
        pending: () => false,
        stopping: () => false,
        isOpen: () => false,
        setOpen: () => undefined,
        logRun: ref(undefined),
        log: { lines: ref([]), failure: ref(undefined) },
    } as unknown as RunActions;
    const row = defineComponent(() => {
        const it = useRunItem({ place: () => place, item: () => of }, actions);
        return () => h(RunItemPhone, { of: it, block, showRepo: false });
    });
    const element = mount(row, {}, { plugins: [installI18n], provides: [{ key: RUN_ACTIONS, value: actions }] });
    return [...element.querySelectorAll(`button`)].map((button) => button.textContent.trim() || (button.getAttribute(`aria-label`) ?? ``)).slice(1);
};

it.each<[string, string[], string, RunItem, RunBlock | undefined]>([
    [`Preview while the sandbox serves it`, [`Preview`, `More actions`], SANDBOX, item(`running`), undefined],
    [`Run on a computer where it is down`, [`Run`, `More actions`], `pc`, item(`idle`), undefined],
    [`the screen it shows on while it runs there`, [`Screen`, `More actions`], `pc`, item(`running`, {}), undefined],
    [`Restart once work landed after its build`, [`Restart`, `More actions`], `pc`, item(`running`, { builtFrom: BUILT, landsSince: 3 }), undefined],
    [`a job's terminal while it works, though its computer is asleep`, [`Terminal`, `More actions`], `pc`, jobItem(`running`, {}), `offline`],
    [`Run once a job failed, though its computer is asleep`, [`Run`, `More actions`], `pc`, jobItem(`failed`, { state: `ended`, said: `no answer`, exitCode: 1 }), `offline`],
    [`nothing on a computer that takes no press now`, [`More actions`], `pc`, item(`running`, {}), `offline`],
])(`offers %s`, (_what, expected, place, of, block) => {
    expect(presses(place, of, block)).toEqual(expected);
});
