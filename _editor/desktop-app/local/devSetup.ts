import { emit } from "@tauri-apps/api/event";
import { sleep as pause } from "@intentic/base/async";
import type { HandedSetup } from "../src/desktop";

// A SETUP HANDED OVER FROM THE WORKSPACE, STOOD IN FOR (devDesktop.ts, `?machine=setup`).

// The phases the setup scripts print (src/setupPlan.ts), as far as a download of the sandbox's image.
const SETUP_STEPS = [
    [`fetching-ic`, `Fetching the installer`],
    [`checking-docker`, `Docker is running`],
    [`preflight`, `This device can run a sandbox`],
    [`claiming-code`, `Setup code redeemed`],
    [`pulling-image`, `Downloading ghcr.io/intentic/sandbox:stable`],
] as const;

// allow(module-state): the setup handed over to the stand-in, as the app keeps the one it runs
let handed: HandedSetup | null = null;
const HANDED: HandedSetup = {
    id: `sandbox-setup:dev`,
    name: `shop`,
    sandboxId: `sbx_dev`,
    slug: null,
    state: `running`,
    away: false,
    parked: false,
    expired: false,
    resuming: false,
    resumedHow: null,
    stopping: false,
    wasStopped: false,
    error: null,
    requirements: [],
    rows: [],
    requirementsShown: false,
    awaitingConsent: false,
    bar: null,
    dockerReady: true,
    log: null,
};

// A setup handed over from the workspace, as the app runs and tells it (src-tauri/src/handed_setup.rs): a step every few
// seconds, then held mid-run, so the page can be looked at.
const runSetup = async (setup: HandedSetup): Promise<void> => {
    await emit(`desktop://run`, { kind: `started`, run: `setup`, log: setup.log });
    for (const [at, [phase, said]] of SETUP_STEPS.entries()) {
        const steps = SETUP_STEPS.map(
            ([step], index) =>
                ({ phase: step, state: index < at ? `done` : index === at ? `running` : `waiting`, share: 1 / SETUP_STEPS.length }) as const,
        );
        handed = { ...setup, bar: { steps, percent: Math.round((100 * at) / SETUP_STEPS.length), detail: said } };
        await emit(`desktop://handed-setup`, handed);
        await emit(`desktop://run`, { kind: `line`, run: `setup`, stream: `stdout`, text: `intentic: [${phase}] ${said}` });
        await pause(3000);
    }
};

/** What `handed_setup` answers: a setup begun with the first ask where one was handed over, its transcript under `home`. */
export const handedSetupAnswer = (handedOver: boolean, home: string): { view: HandedSetup | null; lines: [] } => {
    if (handedOver && handed === null) {
        handed = { ...HANDED, log: `${home}\\AppData\\Local\\intentic\\setup.log` };
        void runSetup(handed);
    }
    return { view: handed, lines: [] };
};
