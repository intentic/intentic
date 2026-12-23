import type { AddCapabilityInput, CapabilityCatalogEntry } from "@intentic/capability-catalog";
import type { CapabilityContribution } from "@intentic/extension-manifest";
import type { CapabilityProbe } from "@intentic/sandbox-contract/schemas/capabilities";
import type { OperationReport } from "../../../workbench/operations/operationRun";
import { entryName } from "../catalogCopy";

// CONNECTING SOMETHING, AS THE STEPS A READER WATCHES (2026-12-23). One press asks the service whether it takes what was
// typed, then sets it up in the sandbox; the operations ledger holds which of the two it is on, so the form that pressed,
// a page opened again mid-way and a need's card all draw the same steps (parts/capabilities/ConnectRunSteps.vue). Before
// this a save showed a clock, a wrong token was stored and read "ready", and a Test beside it was the only way to know.

export interface ConnectRun {
    /** The name it is written under. */
    readonly id: string;
    /** A connection that does not exist yet; false over an edit. */
    readonly adding: boolean;
    /** Whom the check asks: the tile's service, or the address the form points at. */
    readonly service: string;
    /** Whether the service is asked first; false where nothing can be asked (a computer, a browser profile). */
    readonly checks: boolean;
    readonly step: `check` | `apply`;
    /** Who the service said the credential belongs to. */
    readonly who?: string | undefined;
    /** The terminal tab the setup's own commands run in, where it runs any. */
    readonly session?: string | undefined;
}

/** Whether a ledger entry's progress is a connection being made; an entry from another window's older build may hold none. */
export const isAdding = (run: ConnectRun | undefined): run is ConnectRun => run?.adding === true;

export type ConnectStepState = `todo` | `now` | `done`;
export interface ConnectStep {
    readonly key: ConnectRun[`step`];
    readonly state: ConnectStepState;
}

const stateOf = (key: ConnectRun[`step`], run: ConnectRun): ConnectStepState => {
    if (key === run.step) {
        return `now`;
    }
    return key === `check` ? `done` : `todo`;
};

/** A run under way as its steps, the check only where there is one to make. How it ended is said where it was started. */
export const connectSteps = (run: ConnectRun): readonly ConnectStep[] =>
    (run.checks ? ([`check`, `apply`] as const) : ([`apply`] as const)).map((key) => ({ key, state: stateOf(key, run) }));

// The kinds the daemon asks by speaking their own protocol (capabilities/probe.ts `coreProbe`).
const ASKED_BY_PROTOCOL = new Set([`endpoint`, `mcp`]);

/**
 * Whether the daemon can ask this tile's service about a form's answers. A connector declares how in its manifest.
 * A delegated sign-in is left out: its check trades the refresh token, and a provider that hands out a new one with
 * each trade would leave the connection holding the spent one. Its sign-in is the proof.
 */
export const checksFirst = (kind: CapabilityCatalogEntry[`kind`], contribution: CapabilityContribution | undefined): boolean => {
    if (ASKED_BY_PROTOCOL.has(kind)) {
        return true;
    }
    const probe = contribution?.kind === `cli` ? contribution.probe : undefined;
    return probe !== undefined && ("connect" in probe || probe.oauth?.form[`grant_type`] !== `refresh_token`);
};

/** Whom a check asks, in the reader's words: the address the form points at where that is the whole service, else the tile. */
export const askedService = (entry: CapabilityCatalogEntry, values: Readonly<Record<string, string>>): string => {
    const host = ASKED_BY_PROTOCOL.has(entry.kind) ? URL.parse(values[`url`] ?? values[`baseUrl`] ?? ``)?.host : undefined;
    return host === undefined || host === `` ? entryName(entry) : host;
};

/** The service was asked and said no: nothing was saved. Its message is the service's answer, already worded by the daemon. */
export class CheckRefused extends Error {
    constructor(said: CapabilityProbe) {
        super(said.message);
    }
}

// A check that has not answered by now is no reason to hold the save: the daemon's own dial gives up after ten seconds.
const CHECK_PATIENCE_MS = 15_000;

/**
 * Asks the service, throwing CheckRefused when it says no. Undefined where there was no answer to have: nothing to ask,
 * a sandbox that could not ask, or one still asking when the patience ran out. The save then goes on and is judged itself.
 */
export const askService = async (
    input: AddCapabilityInput,
    ask: (input: AddCapabilityInput) => Promise<CapabilityProbe>,
): Promise<CapabilityProbe | undefined> => {
    let patience: ReturnType<typeof setTimeout> | undefined;
    const silent = new Promise<undefined>((resolve) => {
        patience = setTimeout(() => resolve(undefined), CHECK_PATIENCE_MS);
    });
    // allow(silent-catch): a check that could not be made says nothing about the connection; the save speaks for itself.
    const said = await Promise.race([ask(input).catch(() => undefined), silent]);
    clearTimeout(patience);
    if (said?.checked !== true) {
        return undefined;
    }
    if (!said.ok) {
        throw new CheckRefused(said);
    }
    return said;
};

/** Follows the daemon's streamed apply: its words into the run's log, and the terminal its commands run in, offered rather than opened. */
export const followApply =
    (report: Pick<OperationReport<ConnectRun>, `line` | `progress`>, run: ConnectRun) =>
    (frame: Record<string, unknown>): void => {
        const { kind, session, message } = frame;
        if (kind === `terminal` && typeof session === `string`) {
            report.progress((last) => ({ ...(last ?? run), session }));
        } else if (kind !== `error` && typeof message === `string`) {
            report.line(message);
        }
    };
