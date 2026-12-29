import type {
    Environment,
    EnvironmentContents,
    EnvironmentDevSwapWait,
    EnvironmentRebuildWait,
    EnvironmentRuntimeDecision,
} from "@intentic/sandbox-contract/schemas/environment";
import { type EnvironmentHardware, hardwareLacks, type HardwareNeeds } from "@intentic/sandbox-contract/schemas/hardware-needs";
import { refuse } from "@intentic/contract-serve";
import { meetEnvironmentNeed } from "../../fixture/needs";
import { demoEnvironment, demoEnvironmentContents } from "../../fixture/sandbox";
import { demoQuiet } from "../../mode";
import { broadcastRoster, roster } from "../board/roster";
import { checkoutEnvironment, demoGateSettled, holdDemoRebuild, releaseDemoRebuild } from "../checkout/rebuild";

// The environment's image as the owner decides it (the daemon's environment/environment.routes.ts): the agent's
// proposal approved or rejected, a recurring install adopted or dismissed, and a rebuild or a checkout's restart held
// until a quiet moment. The fixture's environment is the opening position; every answer here is it after what
// the page did, so the card's next read and its Contents agree with the press.

// How long a held rebuild waits on the busy agents, and how long the device then builds before the sandbox is back.
const WAIT_MS = 6_000;
const BUILD_MS = 10_000;
// A checkout rebuild's gate is let through, and the restart it held is over, this long after.
const RELEASE_MS = 6_000;
const RESTART_MS = 5_000;

interface EnvironmentState {
    approved: boolean;
    rejected: boolean;
    built: boolean;
    readonly decisions: Map<string, EnvironmentRuntimeDecision[`decision`]>;
    rebuild: EnvironmentRebuildWait | undefined;
    devSwap: EnvironmentDevSwapWait | undefined;
    // A tool approved on its own chat card (fixture/needs.ts): its steps join the approved overlay, and go in with the next
    // apply or rebuild, which meets the card.
    tool: { name: string; steps: string; built: boolean } | undefined;
    // What the environment needs of a computer, as last said on the page.
    hardware: HardwareNeeds;
}
const state: EnvironmentState = {
    approved: false,
    rejected: false,
    // The approved overlay is what the running container was built from: the rebuild after approving ran.
    built: false,
    decisions: new Map<string, EnvironmentRuntimeDecision[`decision`]>(),
    rebuild: undefined,
    devSwap: undefined,
    tool: undefined,
    hardware: { memoryMb: 16_384 },
};

// Ada's PC as this sandbox has it (fixture/devices.ts): 32 GB of memory, and no GPU let in.
const DEMO_COMPUTER = { gpus: 0, memoryMb: 32_768, processor: `x64` };

// The proposal the fixture's agent wrote, read once: approving or rejecting it takes it off the fixture's answer.
const offered = demoEnvironment({ proposal: true }).proposal;

const proposalShown = (): boolean => !demoQuiet(`proposal`) && !state.approved && !state.rejected;

// Each runtime install with the owner's answer on it: adopted is drafted, dismissed is declined until restored, and an
// answered one is advised no further and no longer folded as stale, as the daemon does.
const withDecisions = (recurring: Environment[`recurring`]): Environment[`recurring`] =>
    recurring?.map((install) => {
        const decision = state.decisions.get(install.tool);
        const drafted = decision === `adopt` || install.drafted;
        const declined = decision === `dismiss` || undefined;
        if (drafted !== true && declined !== true) {
            return { ...install, drafted, declined };
        }
        const { advice: _advice, stale: _stale, ...answered } = install;
        return { ...answered, drafted, declined };
    });

// The approved overlay with an approved tool's steps on the end, and what the container runs: a tool's steps only add, so
// the change goes in live, as the device's `live-apply` (fixture/devices.ts) can.
const withTool = (approved: Environment[`approved`]): Environment[`approved`] =>
    state.tool === undefined || approved === undefined
        ? approved
        : { content: `${approved.content}\n# ---- ${state.tool.name} ----\n${state.tool.steps}\n`, hash: `${approved.hash}+${state.tool.name}` };

export const hardwareNow = (): EnvironmentHardware => ({ needs: state.hardware, lacks: hardwareLacks(state.hardware, DEMO_COMPUTER) });

/** What a computer must have, said anew: the whole list replaces the one before. */
export const setHardware = (needs: HardwareNeeds): Environment => {
    state.hardware = needs;
    return environmentNow();
};

export const environmentNow = (): Environment => {
    const base = demoEnvironment({ proposal: proposalShown() });
    const decided = state.approved && offered !== undefined ? offered : base.approved;
    const approved = withTool(decided);
    const decidedApplied = state.built ? decided?.hash : base.appliedHash;
    const appliedHash = state.tool?.built === true && decidedApplied === decided?.hash ? approved?.hash : decidedApplied;
    return {
        ...base,
        approved,
        custom: state.approved || state.tool !== undefined ? approved : base.custom,
        appliedHash,
        ...(approved !== undefined && approved.hash !== appliedHash ? { liveApply: { eligible: true } } : {}),
        recurring: withDecisions(base.recurring),
        rebuildWhenIdle: state.rebuild,
        devSwapWhenIdle: state.devSwap,
        waitsForAgents: true,
        hardware: hardwareNow(),
        // The blocks Nix could carry instead, which the card offers to move once no proposal waits on the owner.
        nixMigration: { blocks: [`postgresql-client`, `imagemagick`] },
        // A sandbox built from its checkout under `?checkout=`: the image the checkout built, and the checkout.
        ...checkoutEnvironment(),
    };
};

// The proposal's own block, as Contents lists it: waiting on the owner, then on a rebuild, then in the image.
const IMAGEMAGICK = `imagemagick`;
export const environmentContentsNow = (): EnvironmentContents => {
    const { items } = demoEnvironmentContents({ settled: demoQuiet(`proposal`) });
    return {
        items: items.flatMap((item) => {
            if (item.block !== IMAGEMAGICK) {
                return [item];
            }
            if (state.rejected) {
                return [];
            }
            if (state.built) {
                return [{ ...item, state: `active` as const, tools: [{ name: `magick`, version: `7.1.1-43` }, { name: `convert`, version: `7.1.1-43` }] }];
            }
            return [state.approved ? { ...item, state: `after-rebuild` as const } : item];
        }),
    };
};

/** The owner's yes to the proposal, by the hash they reviewed; refused as the daemon refuses a stale or missing one. */
export const approveProposal = (hash: string): Environment => {
    if (!proposalShown() || offered === undefined) {
        return refuse(`no proposal to approve`, 404);
    }
    if (hash !== offered.hash) {
        return refuse(`the proposal changed since it was reviewed, refresh and re-approve`, 409);
    }
    state.approved = true;
    return environmentNow();
};

export const rejectProposal = (): Environment => {
    state.rejected = true;
    return environmentNow();
};

/** One recurring install: adopt drafts its step, dismiss declines it, restore takes the no back. */
export const decideRuntimeInstall = ({ tool, decision }: EnvironmentRuntimeDecision): Environment => {
    const install = demoEnvironment({ proposal: true }).recurring?.find((entry) => entry.tool === tool);
    if (install === undefined || (decision === `adopt` && install.step === undefined)) {
        return refuse(`no runtime install by that name has a mechanical overlay step`, 404);
    }
    if (decision === `restore`) {
        state.decisions.delete(tool);
    } else {
        state.decisions.set(tool, decision);
    }
    return environmentNow();
};

// Who a restart would cut now: the board's cards mid-turn, by the title the board shows them under.
const busyTitles = (): string[] =>
    roster.agents.filter((agent) => agent.status === `running`).map((agent) => agent.title ?? agent.id).slice(0, 3);
const heldNow = (): Pick<EnvironmentRebuildWait, `waitingOn` | `holds`> => {
    const names = busyTitles();
    return { waitingOn: names, holds: names.length === 0 ? [] : [{ kind: `agents`, names }] };
};

type Timer = ReturnType<typeof setTimeout> | undefined;
// The two waits' pending steps, so asking again or withdrawing replaces the step rather than racing it.
interface WaitTimers {
    rebuild: Timer;
    devSwap: Timer;
}
const timers: WaitTimers = { rebuild: undefined, devSwap: undefined };

// What the approved overlay holds is now what the container runs, and an approved tool's card is met by it.
const landed = (): void => {
    state.built = state.approved ? true : state.built;
    if (state.tool !== undefined && !state.tool.built) {
        state.tool = { ...state.tool, built: true };
        meetEnvironmentNeed(state.tool.name);
        broadcastRoster();
    }
    state.rebuild = undefined;
};

// The device builds, then restarts the sandbox onto the approved overlay (or, live, puts it into the running one): the
// card reads it applied once it is done.
const startBuilding = (wait: EnvironmentRebuildWait): void => {
    state.rebuild = { ...wait, phase: `rebuilding`, waitingOn: [] };
    timers.rebuild = setTimeout(landed, BUILD_MS);
};

/** The machine replaced the container with one built from the approved overlay (daemon/machine/deviceFlows.ts). */
export const environmentLanded = (): void => {
    clearTimeout(timers.rebuild);
    landed();
};

/** A tool's steps, approved on its chat card: they wait in the approved overlay for the next apply or rebuild. */
export const approveTool = (name: string, steps: string): void => {
    state.tool = { name, steps, built: false };
};

/** A rebuild that starts by itself at a quiet moment, or at once when it is one now; `live`, applied at once. */
export const rebuildWhenIdle = (host: string, hash: string, live = false): Environment => {
    clearTimeout(timers.rebuild);
    if (live) {
        startBuilding({ host, hash, requestedAt: Date.now(), phase: `rebuilding`, waitingOn: [], live: true });
        return environmentNow();
    }
    const wait: EnvironmentRebuildWait = { host, hash, requestedAt: Date.now(), phase: `waiting`, ...heldNow() };
    if (wait.waitingOn.length === 0) {
        startBuilding(wait);
    } else {
        state.rebuild = wait;
        timers.rebuild = setTimeout(() => startBuilding(wait), WAIT_MS);
    }
    return environmentNow();
};

export const cancelRebuildWhenIdle = (): Environment => {
    if (state.rebuild?.phase === `rebuilding`) {
        return refuse(`the rebuild has already started on the device, and restarts this sandbox when it is built`, 409);
    }
    clearTimeout(timers.rebuild);
    state.rebuild = undefined;
    return environmentNow();
};

/**
 * A checkout rebuild's restart, held at its gate and let through at a quiet moment: the agents settle RELEASE_MS
 * after the build reaches the gate (at once for a build already past it, or none). The restart itself is over a few
 * seconds later.
 */
const GATE_CHECK_MS = 1_000;
export const devSwapWhenIdle = (host: string): Environment => {
    clearTimeout(timers.devSwap);
    holdDemoRebuild();
    state.devSwap = { host, requestedAt: Date.now(), phase: `waiting`, ...heldNow() };
    const letThrough = (): void => {
        if (!demoGateSettled(RELEASE_MS)) {
            timers.devSwap = setTimeout(letThrough, GATE_CHECK_MS);
            return;
        }
        releaseDemoRebuild();
        state.devSwap = { host, requestedAt: Date.now(), phase: `released`, waitingOn: [] };
        timers.devSwap = setTimeout(() => (state.devSwap = undefined), RESTART_MS);
    };
    timers.devSwap = setTimeout(letThrough, RELEASE_MS);
    return environmentNow();
};

export const cancelDevSwapWhenIdle = (): Environment => {
    clearTimeout(timers.devSwap);
    state.devSwap = undefined;
    return environmentNow();
};
