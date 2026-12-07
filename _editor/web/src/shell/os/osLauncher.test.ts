import type { SandboxSummary } from "@intentic/api-contract";
import type { ScreenApp, ScreenApps } from "@intentic/sandbox-contract/schemas/screen-apps";
import {
    type LauncherApp,
    type LauncherCalls,
    type LauncherReading,
    type LauncherSandbox,
    launcherMatches,
    launcherSandboxes,
    launcherView,
    spaceAfterLaunch,
    useOsLauncher,
} from "./osLauncher";

/* The launcher's view logic: which sandboxes it asks, how their apps come together on one list, what it says when the
   list is empty, and where the screen goes after a start. */

const row = (id: string, more: Partial<SandboxSummary> = {}): SandboxSummary =>
    // SAFETY: the launcher reads only these fields of a row; the rest of a platform row is not this test's.
    ({ id, name: id.toUpperCase(), image: null, tier: `owner`, daemonUrl: `https://${id}.example`, token: `t`, setupCodeClaimedAt: `2026-12-01`, ...more }) as SandboxSummary;
const app = (id: string, name: string, more: Partial<ScreenApp> = {}): ScreenApp => ({ id, name, note: null, icon: null, drivable: false, ...more });
const answered = (drawing: boolean, apps: readonly ScreenApp[]): LauncherReading => ({
    state: `answered`,
    answer: { drawing, reason: drawing ? null : `may not draw`, apps: [...apps] },
});

const work: LauncherSandbox = { id: `work`, name: `Work`, image: null };
const lab: LauncherSandbox = { id: `lab`, name: `Lab`, image: `data:image/png;base64,AA==` };
const home: LauncherSandbox = { id: `home`, name: `Home`, image: null };

describe(`launcherSandboxes`, () => {
    it(`asks only the reader's own sandboxes that run on this computer, in the bar's order`, () => {
        const rows = [row(`work`), row(`lab`), row(`away`), row(`shared`, { tier: `viewer` }), row(`kept`, { tier: `maintainer` })];
        const here = new Set([`work`, `lab`, `shared`, `kept`]);
        expect(launcherSandboxes(rows, (id) => here.has(id), [`lab`, `kept`, `work`]).map((sandbox) => sandbox.id)).toEqual([`lab`, `kept`, `work`]);
    });
});

describe(`launcherView`, () => {
    it(`puts every drawing sandbox's apps on one list by name, the same app in two sandboxes as two tiles in the bar's order`, () => {
        const readings = new Map<string, LauncherReading>([
            [`work`, answered(true, [app(`_browser`, `Chromium`, { drivable: true }), app(`org.gimp.GIMP`, `GIMP`)])],
            [`lab`, answered(true, [app(`_browser`, `Chromium`, { drivable: true }), app(`calc`, `Calculator`)])],
            [`home`, answered(false, [app(`writer`, `Writer`)])],
        ]);
        const view = launcherView([work, lab, home], readings, ``);
        expect(view.apps.map((entry) => entry.key)).toEqual([`lab/calc`, `work/_browser`, `lab/_browser`, `work/org.gimp.GIMP`]);
        expect(view.apps.find((entry) => entry.key === `lab/calc`)?.sandbox).toEqual(lab);
        expect(view).toMatchObject({ asking: false, empty: undefined });
    });

    it(`leaves out a sandbox that may not draw or did not answer, and says it is still asking while one has not`, () => {
        const readings = new Map<string, LauncherReading>([
            [`work`, answered(true, [app(`calc`, `Calculator`)])],
            [`lab`, { state: `failed`, message: `The sandbox is asleep` }],
        ]);
        expect(launcherView([work, lab], readings, ``)).toMatchObject({ asking: false, empty: undefined, apps: [{ key: `work/calc` }] });
        expect(launcherView([work, lab, home], readings, ``)).toMatchObject({ asking: true, apps: [{ key: `work/calc` }] });
    });

    it(`says which empty it is: no sandbox may draw, none that may has an app, or nothing matches`, () => {
        expect(launcherView([], new Map(), ``)).toEqual({ apps: [], asking: false, empty: `noneMayDraw` });
        expect(launcherView([work], new Map([[`work`, answered(false, [app(`calc`, `Calculator`)])]]), ``).empty).toBe(`noneMayDraw`);
        expect(launcherView([work], new Map([[`work`, answered(true, [])]]), ``).empty).toBe(`noApps`);
        expect(launcherView([work], new Map([[`work`, answered(true, [app(`calc`, `Calculator`)])]]), `browser`).empty).toBe(`noMatch`);
        // Nothing is said to be missing while a sandbox may still bring it.
        expect(launcherView([work], new Map(), ``)).toEqual({ apps: [], asking: true, empty: undefined });
    });
});

describe(`launcherMatches`, () => {
    const entry: LauncherApp = { key: `lab/firefox`, sandbox: lab, app: app(`firefox`, `Firefox Écran`, { note: `Web Browser` }) };

    it(`finds an app by every word of the search in its name, what it is, or its sandbox, whatever the case and accents`, () => {
        for (const query of [``, `fire`, `FIREFOX`, `web brow`, `lab fire`, `ecran`, `  firefox  `]) {
            expect({ query, found: launcherMatches(entry, query) }).toEqual({ query, found: true });
        }
        for (const query of [`chromium`, `work firefox`, `firefoxx`]) {
            expect({ query, found: launcherMatches(entry, query) }).toEqual({ query, found: false });
        }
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
        const calls = lists({ work: { drawing: true, reason: null, apps: [app(`calc`, `Calculator`)] }, lab: new Error(`asleep`) });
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
        const started = launcher.launch(calc, `work`);
        expect(launcher.starting.value).toBe(`lab/calc`);
        // One start at a time: a second press while the first is answered starts nothing.
        expect(await launcher.launch({ ...calc, key: `lab/other` }, `work`)).toBe(false);
        expect(await started).toBe(true);
        expect({ launched: calls.launched, moved, starting: launcher.starting.value }).toEqual({ launched: [`lab/calc`], moved: [`lab`], starting: undefined });

        expect(await launcher.launch({ key: `work/refused`, sandbox: work, app: app(`refused`, `Refused`) }, `work`)).toBe(false);
        expect(launcher.failure.value).toBe(`This sandbox can't show windows on this computer's screen now`);
        expect(moved).toEqual([`lab`]);
        // Started from the sandbox's own Space, the screen stays where it is.
        expect(await launcher.launch(calc, `lab`)).toBe(true);
        expect(moved).toEqual([`lab`]);
        expect(launcher.failure.value).toBeUndefined();
    });
});
