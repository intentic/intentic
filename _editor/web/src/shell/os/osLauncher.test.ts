import type { SandboxSummary } from "@intentic/api-contract";
import type { ScreenApp, ScreenApps } from "@intentic/sandbox-contract/schemas/screen-apps";
import { useNotifications } from "../../workbench/notifications/notifications";
import { forgetOperations } from "../../workbench/operations/operations";
import { type LauncherApp, type LauncherCalls, type LauncherSandbox, mayLaunch, spaceAfterLaunch, useOsLauncher } from "./osLauncher";

/* Starting a sandbox's apps: who may, the answers kept per sandbox, and where the screen goes after a start. */

const app = (id: string, name: string, more: Partial<ScreenApp> = {}): ScreenApp => ({ id, name, note: null, icon: null, drivable: false, ...more });

const work: LauncherSandbox = { id: `work`, name: `Work`, image: null };
const lab: LauncherSandbox = { id: `lab`, name: `Lab`, image: `data:image/png;base64,AA==` };
describe(`mayLaunch`, () => {
    it(`lets the owner and a maintainer start a sandbox's apps, and nobody below`, () => {
        const tiers: SandboxSummary[`tier`][] = [`owner`, `maintainer`, `writer`, `collaborator`, `viewer`, `guest`];
        expect(tiers.filter(mayLaunch)).toEqual([`owner`, `maintainer`]);
    });
});

describe(`spaceAfterLaunch`, () => {
    it(`goes to the app's sandbox's Space, where its window opens, unless the screen is there already`, () => {
        expect(spaceAfterLaunch(`lab`, `work`)).toBe(`lab`);
        expect(spaceAfterLaunch(`lab`, undefined)).toBe(`lab`);
        expect(spaceAfterLaunch(`lab`, `lab`)).toBeUndefined();
    });
});

describe(`useOsLauncher`, () => {
    afterEach(() => {
        forgetOperations();
        useNotifications().dismissReceipt();
    });

    const lists = (answers: Record<string, ScreenApps | Error>): LauncherCalls & { launched: string[] } => {
        const launched: string[] = [];
        return {
            launched,
            list: async (sandbox) => {
                const answer = answers[sandbox];
                if (answer === undefined || answer instanceof Error) {
                    throw answer ?? new Error(`no answer`);
                }
                return answer;
            },
            launch: async (sandbox, id) => {
                if (id === `refused`) {
                    throw new Error(`This sandbox can't show windows on this computer's screen now`);
                }
                launched.push(`${sandbox}/${id}`);
                return { ok: true };
            },
        };
    };

    it(`asks every sandbox, keeps each answer, and says a sandbox that could not answer failed`, async () => {
        const calls = lists({ work: { drawing: true, reason: null, apps: [app(`calc`, `Calculator`)], browser: null }, lab: new Error(`asleep`) });
        const launcher = useOsLauncher(calls, () => {});
        launcher.refresh([work, lab]);
        expect(launcher.readings.value.get(`work`)).toEqual({ state: `asking` });
        await Promise.resolve();
        await Promise.resolve();
        expect(launcher.readings.value.get(`work`)).toMatchObject({ state: `answered`, answer: { drawing: true } });
        expect(launcher.readings.value.get(`lab`)).toEqual({ state: `failed`, message: `asleep` });
    });

    it(`starts an app in its sandbox and then moves the screen to that sandbox's Space; a refused start says why and stays`, async () => {
        const calls = lists({});
        const moved: string[] = [];
        const launcher = useOsLauncher(calls, (sandbox) => moved.push(sandbox));
        const calc: LauncherApp = { key: `lab/calc`, sandbox: lab, app: app(`calc`, `Calculator`) };
        const started = launcher.launch(calc, () => `work`);
        expect(launcher.starting.value).toBe(`lab/calc`);
        // One start at a time: a second press while the first is answered starts nothing.
        expect(await launcher.launch({ ...calc, key: `lab/other` }, () => `work`)).toBe(false);
        expect(await started).toBe(true);
        expect({ launched: calls.launched, moved, starting: launcher.starting.value }).toEqual({ launched: [`lab/calc`], moved: [`lab`], starting: undefined });

        expect(await launcher.launch({ key: `work/refused`, sandbox: work, app: app(`refused`, `Refused`) }, () => `work`)).toBe(false);
        expect(launcher.failure.value).toBe(`This sandbox can't show windows on this computer's screen now`);
        expect(moved).toEqual([`lab`]);
        // Started from the sandbox's own Space, the screen stays where it is.
        expect(await launcher.launch(calc, () => `lab`)).toBe(true);
        expect(moved).toEqual([`lab`]);
        expect(launcher.failure.value).toBeUndefined();
    });

    // The reader moved to another Space while the daemon started the app: the screen is not taken from under them.
    it(`leaves a reader who moved on where they are, and says the app started with a way to its Space`, async () => {
        let answer: (() => void) | undefined;
        const calls: LauncherCalls = {
            list: async () => ({ drawing: true, reason: null, apps: [], browser: null }),
            launch: () =>
                new Promise((resolve) => {
                    answer = () => resolve({ ok: true });
                }),
        };
        const moved: string[] = [];
        const pressedIn = useOsLauncher(calls, (sandbox) => moved.push(sandbox));
        let space: string | undefined = `work`;
        const calc: LauncherApp = { key: `lab/calc`, sandbox: lab, app: app(`calc`, `Calculator`) };
        const started = pressedIn.launch(calc, () => space);
        // Another surface drawing the dock (the bar drawn again) sees the same start, and cannot press a second one.
        const elsewhere = useOsLauncher(calls, (sandbox) => moved.push(sandbox));
        expect(elsewhere.starting.value).toBe(`lab/calc`);
        expect(await elsewhere.launch({ ...calc, key: `lab/other` }, () => space)).toBe(false);

        space = `notes`;
        answer?.();
        expect(await started).toBe(true);
        expect(moved).toEqual([]);
        const receipt = useNotifications().receipt.value;
        expect({ title: receipt?.title, actions: receipt?.actions?.map((action) => action.label) }).toEqual({ title: `Calculator started`, actions: [`Show`] });
        receipt?.actions?.[0]?.run();
        expect(moved).toEqual([`lab`]);
    });

    it(`says a start that failed as a receipt, whoever pressed it and whatever they have opened since`, async () => {
        const launcher = useOsLauncher(lists({}), () => {});
        expect(await launcher.launch({ key: `work/refused`, sandbox: work, app: app(`refused`, `Refused`) }, () => `work`)).toBe(false);
        expect(useNotifications().receipt.value).toMatchObject({ tone: `problem`, title: `Refused didn't start`, detail: `This sandbox can't show windows on this computer's screen now` });
    });
});
