import type { SandboxHosted } from "@intentic/api-contract";
import { ref } from "vue";
import { askNewSandbox, closeNewSandbox } from "../../../models/sandbox/addSandbox";
import { finishOnHome, setUpAgainOnHome } from "../../../models/sandbox/finishOnHome";
import { sandboxSummary } from "../../../testing/sandboxSummary";
import {
    againAskedBy,
    closesBackTo,
    finishAskedBy,
    followedSetup,
    followedSetups,
    machineAskedBy,
    newSandboxDialogShown,
    newSandboxPageShown,
    newSandboxPhase,
    newSandboxTileShown,
    setupToTakeUp,
    tierAskedBy,
} from "./newSandbox";

const home = (query: Record<string, string> = {}) => ({ name: `home`, query });
const chat = home();
const asked = home({ add: `sandbox` });
const finish = home(finishOnHome(`row1`).query);

// A run as its host publishes it, as much of it as the dialog, the page and the tile decide on.
const runOf = (state: { pressed?: boolean; started?: boolean; resumed?: boolean; atOnce?: boolean }) => ({
    pressed: ref(state.pressed ?? false),
    resumed: ref(state.resumed ?? false),
    atOnce: ref(state.atOnce ?? false),
    here: { add: { started: ref(state.started === true ? { kind: `here` as const } : undefined) } },
});

describe(`what is on screen of the new sandbox`, () => {
    afterEach(() => closeNewSandbox());

    it.each([
        [`asked for on Home`, asked, {}, [`dialog`]],
        [`pressed, the answer still out`, asked, { pressed: true }, [`dialog`]],
        [`not pressed, the reader on the chat`, chat, {}, []],
        [`refused after the reader left`, chat, { pressed: true }, [`tile`]],
        [`started, the reader on the chat`, chat, { pressed: true, started: true }, [`tile`]],
        [`started, its tile pressed`, asked, { pressed: true, started: true }, [`page`, `tile`]],
        // A setup left unfinished has no form: its page before its code is minted and after it was refused.
        [`a setup finished on Home`, finish, {}, [`page`]],
        [`a setup finished on Home, gone back to from its tile`, asked, { pressed: true, resumed: true }, [`page`, `tile`]],
        // The site's "Start in your browser" shows no form either, until the platform refused.
        [`a first cloud sandbox, on arrival`, asked, { atOnce: true }, [`page`]],
        [`a first cloud sandbox, on its way`, asked, { pressed: true, atOnce: true }, [`page`, `tile`]],
    ] as const)(`%s`, (_name, route, state, shown) => {
        const run = runOf(state);
        const drawn = { dialog: newSandboxDialogShown, page: newSandboxPageShown, tile: newSandboxTileShown };
        expect(Object.entries(drawn).flatMap(([name, up]) => (up(route, run) ? [name] : []))).toEqual([...shown]);
    });

    // A press inside a sandbox used to take the reader to Home before the dialog came up (2026-12-09, the owner).
    it(`stands the dialog over whatever screen asked for it, until the press has gone somewhere`, () => {
        const inSandbox = { name: `agents`, query: {} };
        expect(newSandboxDialogShown(inSandbox, runOf({}))).toBe(false);
        askNewSandbox();
        expect(newSandboxDialogShown(inSandbox, runOf({}))).toBe(true);
        expect(newSandboxDialogShown(inSandbox, runOf({ pressed: true, started: true }))).toBe(false);
    });
});

it(`reads what Home's address asks for: a row to finish, one to set up again, a machine of ours and its tier`, () => {
    expect([finish, asked, home({ finish: `row1` }), home({ add: `sandbox`, finish: `` })].map(finishAskedBy)).toEqual([`row1`, undefined, undefined, undefined]);
    // The setup mail's link, opened once its sandbox came up, must not run a working sandbox's setup.
    expect([home(setUpAgainOnHome(`row1`).query), finish].map(againAskedBy)).toEqual([true, false]);
    expect([`hosted`, `mine`].map((machine) => machineAskedBy(home({ add: `sandbox`, machine })))).toEqual([`hosted`, undefined]);
    expect([`standard`, `gold`].map((tier) => tierAskedBy(home({ tier })))).toEqual([`standard`, undefined]);
});

describe(`a setup still under way as the page loads`, () => {
    const machine = (state: SandboxHosted[`state`]): SandboxHosted => ({ region: `ams`, warm: true, state });

    it(`takes up a machine of ours coming up for a row of the reader's own, once`, () => {
        const row = sandboxSummary({ id: `row-followed`, hosted: machine(`starting`) });
        expect(setupToTakeUp([row], followedSetups.value)).toBe(row);
        followedSetup(row.id);
        expect(setupToTakeUp([row], followedSetups.value)).toBeUndefined();
    });

    it.each([
        [`nothing coming up`, { hosted: machine(`asleep`) }],
        [`one that checked in`, { hosted: machine(`awake`), lastSeenAt: `2026-12-17T10:00:00Z` }],
        [`somebody else's`, { hosted: machine(`starting`), tier: `writer` as const }],
        // Finishing it would mint a fresh code under the run still going.
        [`a run on a machine of the reader's`, { setupCodeClaimedAt: `2026-12-17T10:00:00Z` }],
    ])(`leaves %s alone`, (_name, over) => {
        expect(setupToTakeUp([sandboxSummary({ id: `row`, ...over })], new Set())).toBeUndefined();
    });
});

type Facts = Parameters<typeof newSandboxPhase>[0];
it.each<[Facts[`started`] | `none`, Partial<Facts>, ReturnType<typeof newSandboxPhase>]>([
    [`here`, { pressed: false, refused: true }, `draft`],
    [`none`, {}, `running`],
    [`none`, { refused: true }, `failed`],
    [`here`, { report: { state: `running`, percent: 40 } }, `running`],
    // This PC's own setup coming first carries on by itself; a consent or a restart waits on the reader.
    [`here`, { report: { state: `waiting`, percent: 0, waitingFor: `pcSetup` } }, `running`],
    [`here`, { report: { state: `waiting`, percent: 30, waitingFor: `consent` } }, `asking`],
    [`here`, { report: { state: `stopped`, percent: 60 } }, `failed`],
    [`machine`, { machineFailed: true }, `failed`],
    [`hosted`, { hostedFailed: true }, `failed`],
    [`command`, { commandFailed: true }, `failed`],
    // A failure is read only off the run that was started.
    [`hosted`, { machineFailed: true }, `running`],
    [`machine`, { report: { state: `failed`, percent: 0 } }, `running`],
    [`here`, { opening: true, report: { state: `failed`, percent: 100 } }, `opening`],
])(`a run on %p with %p stands as %p`, (started, over, phase) => {
    const facts = { pressed: true, opening: false, refused: false, machineFailed: false, hostedFailed: false, report: undefined };
    expect(newSandboxPhase({ ...facts, started: started === `none` ? undefined : started, ...over })).toBe(phase);
});

it(`steps Back only to a screen that neither signs the reader in again nor asks for the dialog once more`, () => {
    const back = [`/home`, `/sandbox/models?tab=keys`, `/login?returnTo=/home?add=sandbox`, `/login/confirm?email=a`, `/home?add=sandbox`, `/setup`, `/start/hosted`, undefined];
    expect(back.map(closesBackTo)).toEqual([true, true, false, false, false, false, false, false]);
});
