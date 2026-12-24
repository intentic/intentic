import type { SandboxSummary } from "@intentic/api-contract";
import { type HostedTierId, isHostedTierId } from "@intentic/constants";
import { t } from "@intentic/ui/i18n";
import type { DesktopSetupReport } from "../../../app/environments/desktopSetupReport";
import { ref, shallowRef, type Ref } from "vue";
import type { HistoryState, LocationQuery } from "vue-router";
import { z } from "zod";
import { ADD_SANDBOX_QUERY, ADD_SANDBOX_VALUE, newSandboxAsked } from "../../../models/sandbox/addSandbox";
import { AGAIN_QUERY, AGAIN_VALUE, FINISH_QUERY } from "../../../models/sandbox/finishOnHome";
import { unfinishedSandboxes } from "../../../models/sandbox/live/roster";
import { toTop } from "../../../lib/routes/links";
import type { AddSandboxHere } from "../../setup/add/useAddSandboxHere";
import { gaugePercent, type NewSandboxGauge } from "./newSandboxGauge";

// A NEW SANDBOX IS MADE ON HOME, IN A TILE OF ITS OWN (2026-10-26). The + on Home's rail, its first-run page, and every
// other "Add sandbox" on a desktop (the rail inside a sandbox, the palette, the OS bar) put a dialog up over the screen
// the reader is on, asking for a name and where it runs (NewSandboxDialog.vue); nobody is taken to Home for it
// (2026-12-09, the owner: a press inside a sandbox swapped the whole view for Home's). A link, a folder window of the
// app and a sign-in coming back ask by Home's address instead, and land there with the same dialog. Create closes it and leaves the
// reader on the chat they were in, with a tile at the end of the sandboxes wearing the rail's spinning mark: the sandbox
// it will be. Pressing the tile shows the run's progress in the chat's place (HomeNewSandbox.vue), and any other tile
// takes the reader back. Once it is ready, a reader watching is taken into it, onto its own first screen (the board,
// where its getting-started steps are), and one who is elsewhere finds the tile marked ready instead of being pulled
// off what they are doing. A first sandbox has no chat to go back to, so its reader is left on the progress, and then
// inside: left on Home's master view after Create, a first-run reader took it for a page about every sandbox
// (2026-11-16).
//
// (2026-10-26, the owner's) The first cut put the form in the chat's place too, behind a dashed tile already selected;
// the form is a dialog again so the press is one step over whatever was on screen, and nothing moves until it is made.
// Before both, a dialog over Home whose run, picked to happen on this computer, swapped the desktop app's window over to
// This device to watch a bar Home could already draw (desktop.ts `DesktopSetupArgs.stay`), and which, once closed, left
// the sandbox nowhere on screen until it reported in. A phone, with no rail, keeps the dialog that draws its run as well
// (models/sandbox/addSandbox.ts).
//
// The run outlives its dialog and its page: NewSandboxHost.vue holds it, mounted by the shell while Home asks for the new
// sandbox or a run is under way, and publishes it here for the dialog, the page and the tile (NewSandboxTile.vue) to draw.
//
// A SETUP LEFT UNFINISHED IS FINISHED THE SAME WAY (2026-10-26): Home's first run offers it by name, and its press asks
// Home to finish that row (`?finish=<id>`), which puts up its tile and its page with no dialog: a machine of ours already
// on it waited on, the app's run on this computer, or its command again. It used to go to /setup, which handed the install
// to the app, and the app swapped This computer in over the workspace for as long as it ran; /setup is gone since, and
// every address of it lands here (router/setupRoutes.ts).
//
// HOME'S ADDRESS FOR IT: `/home?add=sandbox` asks for the dialog; `finish=<id>` finishes that row instead, and `again=1`
// beside it runs the setup of one that has connected before (finishOnHome.ts `setUpAgainOnHome`); `machine=hosted`
// picks a machine of ours (`tier=<id>` names its tier, the pricing page's); `found=<ids>` names the AI tools the desktop app
// found signed in here, offered once the sandbox is open (lib/foundOnComputer.ts).

type HomeAddress = { readonly name?: unknown; readonly query: LocationQuery };

/** Whether an address of Home asks for the new sandbox: `/home?add=sandbox`, its dialog or its run's page. */
export const newSandboxShownBy = (route: HomeAddress): boolean => route.name === `home` && route.query[ADD_SANDBOX_QUERY] === ADD_SANDBOX_VALUE;

const RowId = z.string().min(1);
const BackPath = z.string().startsWith(`/`);

/** The row an address of Home asks to finish (`/home?add=sandbox&finish=<id>`), or undefined when it asks for a new one. */
export const finishAskedBy = (route: HomeAddress): string | undefined => {
    const asked = RowId.safeParse(route.query[FINISH_QUERY]);
    return newSandboxShownBy(route) && asked.success ? asked.data : undefined;
};

/**
 * Whether closing the dialog may step Back to the entry before it. Not onto a sign-in page: a returning reader is signed in
 * again there without a press and sent on to the same ask, so the dialog came straight back, for as long as it was
 * closed (2026-10-27). Not onto an address that is itself the ask (Home's, or an old setup address that lands on it).
 */
export const closesBackTo = (back: HistoryState[`back`]): boolean => {
    const read = BackPath.safeParse(back);
    if (!read.success) {
        return false;
    }
    const [path = ``, search = ``] = read.data.split(`?`, 2);
    if (path.startsWith(toTop(`login`)) || path === toTop(`setup`) || path === toTop(`startHosted`)) {
        return false;
    }
    return new URLSearchParams(search).get(ADD_SANDBOX_QUERY) !== ADD_SANDBOX_VALUE;
};

/** Whether the row to finish may be one that has connected before: the reader pressed to run its setup again. */
export const againAskedBy = (route: HomeAddress): boolean => route.query[AGAIN_QUERY] === AGAIN_VALUE;

/** The rung Home's address asks for (`machine=hosted`), and the tier asked of it (`tier=`); undefined where none is named. */
export const machineAskedBy = (route: HomeAddress): `hosted` | undefined => (route.query[`machine`] === `hosted` ? `hosted` : undefined);
export const tierAskedBy = (route: HomeAddress): HostedTierId | undefined => {
    const tier = route.query[`tier`];
    return isHostedTierId(tier) ? tier : undefined;
};
/** Whether Stripe sent the browser back from selling that tier (`plan=welcome`), so the plan is waited on, not sold again. */
export const paidAskedBy = (route: HomeAddress): boolean => route.query[`plan`] === `welcome`;


/** The new sandbox as its host publishes it. */
export interface NewSandboxRun {
    readonly here: AddSandboxHere;
    /** Create was pressed: from then the tile stands until the run ends or is put away, page or no page. */
    readonly pressed: Readonly<Ref<boolean>>;
    /** The row reported in and was selected: what is left is its first start. */
    readonly opening: Readonly<Ref<boolean>>;
    /** A setup left unfinished is what this run finishes, rather than a sandbox it makes: there is no form to go back to. */
    readonly resumed: Readonly<Ref<boolean>>;
    /** A first cloud sandbox made without the form (setup/add/firstCloud.ts), from the arrival until it started or was refused. */
    readonly atOnce: Readonly<Ref<boolean>>;
    /** How far it has got, whichever way it runs (newSandboxGauge.ts); undefined before the press went somewhere. */
    readonly gauge: Readonly<Ref<NewSandboxGauge | undefined>>;
    /** The press, so the tile stands from it. */
    readonly create: () => Promise<void>;
    /** The press on a setup left unfinished, finished in place (on a machine of ours where `asked`); the tile stands from it as from Create. */
    readonly resume: (row: SandboxSummary, asked?: `hosted`) => Promise<void>;
    /** The same press again after it failed: a code the platform would not give, or a run on a machine that stopped. */
    readonly retry: () => void;
    /** Its first start is on screen: the page gives way to the sandbox itself (landingAfterSetup). */
    readonly opened: () => void;
    /** Put away: a form never pressed, a refusal, or a run that failed and was let go. */
    readonly dismiss: () => void;
}

// allow(module-state): the one new sandbox this window is making, published by its host while it lives
export const newSandbox = shallowRef<NewSandboxRun | undefined>();

// allow(module-state): a run under way, which keeps its host mounted once its page is left
export const newSandboxBusy = ref(false);

// allow(module-state): bumped as a run ends, so the shell mounts a fresh host for the next one rather than reusing a spent one
export const newSandboxGeneration = ref(0);

// allow(module-state): sandboxes that became ready while their reader was elsewhere, marked on their tiles until opened
export const readySandboxes = ref<ReadonlySet<string>>(new Set());

// allow(module-state): the rows a run in this window has followed, made or finished; one let go is not taken up again
export const followedSetups = ref<ReadonlySet<string>>(new Set());

/** A run of this window's ended on this row: it is not taken up again by itself (`setupToTakeUp`). */
export const followedSetup = (sandboxId: string): void => {
    if (!followedSetups.value.has(sandboxId)) {
        followedSetups.value = new Set([...followedSetups.value, sandboxId]);
    }
};

/**
 * A SETUP STILL UNDER WAY AS THE PAGE LOADS (2026-12-17). Its run lived in the page that pressed it, so a reload left
 * the sandbox nowhere but the checklist's "Finish setting up". A machine of ours coming up for a row of the reader's own
 * is the platform's to say (`hosted.state`, read live from the provider), and waiting on it starts nothing, so its run
 * is taken up again as Finish would take it up. Asleep, down or unread, nothing is coming up, and the row stays a
 * setup to finish. No other lane is taken up: finishing one mints a fresh code, which would cut off a run still going on
 * its machine (the app's own runs are its process tiles already). Pure.
 */
export const setupToTakeUp = (rows: readonly SandboxSummary[], followed: ReadonlySet<string>): SandboxSummary | undefined =>
    unfinishedSandboxes(rows).find((row) => !followed.has(row.id) && (row.hosted?.state === `starting` || row.hosted?.state === `awake`));

/** A sandbox made ready while nobody watched: its tile says so until it is opened. */
export const markReady = (sandboxId: string): void => {
    readySandboxes.value = new Set([...readySandboxes.value, sandboxId]);
};

/** Opened: the tile's mark goes. */
export const seenReady = (sandboxId: string): void => {
    if (readySandboxes.value.has(sandboxId)) {
        readySandboxes.value = new Set([...readySandboxes.value].filter((id) => id !== sandboxId));
    }
};

/** What the dialog, the page and the tile decide on: whether Create was pressed, and whether the press went somewhere. */
type RunOnScreen = {
    readonly pressed: Readonly<Ref<boolean>>;
    readonly resumed: Readonly<Ref<boolean>>;
    readonly atOnce: Readonly<Ref<boolean>>;
    readonly here: { readonly add: { readonly started: Readonly<Ref<unknown>> } };
};

/** A run with nothing to ask: a setup left unfinished being finished, or a first cloud sandbox. It has a page from the start, and never a dialog. */
const asksNothing = (route: HomeAddress, run: RunOnScreen): boolean => run.resumed.value || run.atOnce.value || finishAskedBy(route) !== undefined;

/**
 * Asked for, by Home's address or in place over the reader's screen (models/sandbox/addSandbox.ts `askNewSandbox`), and
 * nothing started yet (a press still in flight, or one the platform refused): the dialog takes the name.
 */
export const newSandboxDialogShown = (route: HomeAddress, run: RunOnScreen | undefined): boolean =>
    (newSandboxShownBy(route) || newSandboxAsked.value) && run !== undefined && run.here.add.started.value === undefined && !asksNothing(route, run);

/** Asked for once the press went somewhere: the run's progress stands in the chat's place, and its tile is the selected one. */
export const newSandboxPageShown = (route: HomeAddress, run: RunOnScreen | undefined): boolean =>
    newSandboxShownBy(route) && run !== undefined && (run.here.add.started.value !== undefined || asksNothing(route, run));

/** The tile stands from the press, except while the dialog still holds it (in flight, or refused and shown again). */
export const newSandboxTileShown = (route: HomeAddress, run: RunOnScreen | undefined): boolean =>
    run !== undefined && run.pressed.value && !newSandboxDialogShown(route, run);

/** Where the new sandbox stands, as its tile wears it. */
export type NewSandboxPhase = `draft` | `running` | `asking` | `failed` | `opening`;

/** What a reading is made of: the run's own refs, read flat. */
export interface NewSandboxFacts {
    readonly pressed: boolean;
    readonly opening: boolean;
    readonly started: `here` | `machine` | `hosted` | `command` | `attach` | undefined;
    readonly refused: boolean;
    readonly machineFailed: boolean;
    readonly hostedFailed: boolean;
    /** The machine running the command said what broke. */
    readonly commandFailed?: boolean;
    readonly report: Pick<DesktopSetupReport, `state` | `percent` | `waitingFor`> | undefined;
    /** How full the run is by its own gauge (newSandboxGauge.ts), whichever way it runs; the app's report stands in without one. */
    readonly percent?: number | undefined;
}

/**
 * Where the new sandbox stands. A refusal, a run on a machine that failed, a machine of ours that could not start, and
 * the app's run failing or being stopped are all `failed`; the app waiting on its own question (a consent, a restart, a
 * sign-out) is `asking`, since it waits on the reader; this PC's own setup coming first is not, it carries on by itself.
 */
export const newSandboxPhase = (facts: NewSandboxFacts): NewSandboxPhase => {
    if (!facts.pressed) {
        return `draft`;
    }
    if (facts.opening) {
        return `opening`;
    }
    if (
        facts.refused ||
        (facts.started === `machine` && facts.machineFailed) ||
        (facts.started === `hosted` && facts.hostedFailed) ||
        (facts.started === `command` && facts.commandFailed === true)
    ) {
        return `failed`;
    }
    const report = facts.report;
    if (facts.started === `here` && report !== undefined) {
        if (report.state === `failed` || report.state === `stopped`) {
            return `failed`;
        }
        if (report.state === `waiting` && report.waitingFor !== `pcSetup`) {
            return `asking`;
        }
    }
    return `running`;
};

/** The tile's line under its name, in the hover and its accessible name; the run's own percent while it gives one. */
export const newSandboxNote = (phase: NewSandboxPhase, facts: Pick<NewSandboxFacts, `started` | `report` | `percent`>): string => {
    switch (phase) {
        case `draft`:
            return t(`home.newSandbox.tile.draft`);
        case `opening`:
            return t(`home.newSandbox.tile.opening`);
        case `asking`:
            return t(`home.newSandbox.tile.asking`);
        case `failed`:
            return facts.started === undefined ? t(`home.newSandbox.tile.refused`) : t(`home.newSandbox.tile.failed`);
        default: {
            const fromApp = facts.started === `here` && facts.report?.state === `running` ? Math.round(facts.report.percent) : undefined;
            const percent = facts.percent ?? fromApp;
            return percent === undefined || percent <= 0
                ? t(`home.newSandbox.tile.running`)
                : t(`home.newSandbox.tile.runningPercent`, { percent });
        }
    }
};

/** What the new sandbox's page and tile draw: where it stands, said in a line, under the name it has or will have. */
export interface NewSandboxReading {
    readonly phase: NewSandboxPhase;
    readonly note: string;
    readonly name: string;
    readonly gauge: NewSandboxGauge | undefined;
}

/** The published run read flat, as its page and its tile both read it; undefined while there is none. */
export const readNewSandbox = (run: NewSandboxRun | undefined): NewSandboxReading | undefined => {
    if (run === undefined) {
        return undefined;
    }
    const { add, desktopReport } = run.here;
    const started = add.started.value?.kind;
    const facts: NewSandboxFacts = {
        pressed: run.pressed.value,
        opening: run.opening.value,
        started,
        refused: add.error.value !== null && started === undefined,
        machineFailed: add.onMachine.run.failure.value !== undefined,
        hostedFailed: add.hostedRow.value !== null && add.hostedWait.value.failure !== undefined,
        commandFailed: add.command.wait.reportFailures.value !== null,
        report: desktopReport.value,
        percent: gaugePercent(run.gauge.value),
    };
    const phase = newSandboxPhase(facts);
    return { phase, note: newSandboxNote(phase, facts), name: add.created.value?.name ?? add.name.value.trim(), gauge: run.gauge.value };
};
