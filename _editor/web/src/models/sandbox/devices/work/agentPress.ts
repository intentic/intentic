import { agentBuildSkew, agentStalled, type Device, type DeviceAgentOp } from "@intentic/sandbox-contract/schemas/devices";
import type { NoticeModel } from "@intentic/ui";
import { QueryObserver } from "@tanstack/vue-query";
import { unref } from "vue";
import { activeSandboxId } from "../../../../app/storage/activeSandbox";
import { rpcQuery } from "../../../../client/sandbox/rpcQuery";
import { sandboxScopeOf } from "../../../../client/sandbox/scope/sandboxScopeOf";
import { rpcKey } from "../../../../lib/queryKeys";
import { queryClient } from "../../../../lib/queryPersistence";
import { dismissOperation, type MachineWork, type Operation, operationKey, type OperationReport, operationsUnder, runOperation } from "../../../../workbench/operations/operations";
import { type AgentRun, agentRunLive, type AgentRunState, agentRunTitle, type LinksAsked } from "../agentRun";

// ONE PRESS OF AN AGENT VERB, FOLLOWED PAST ITS CALL. An agent update detaches on the machine and its call returns in
// seconds, while the agent coming back on the new build is the rest of the wait. Kept on the page, all of that ended the
// moment the reader went back to the board: no row turned, and coming back offered Update again over an update still
// running. So a press is one run of the operations ledger, over when each side it moved has its agent back: the machine
// said how it went, it refused, or a reading of the machine shows the agent returned. The board's cards, the rail and
// the page read it there (deviceWork.ts, `agentRunOf`), and the page's strip is there again when the page is.

/** A refusal as the strip draws it: the machine's own words, and the same act as a line to type there. */
export interface AgentFailure {
    readonly notice: NoticeModel;
    readonly command?: string | undefined;
}

/** Where a press is: whether its call is still open, and the sides whose agent has not come back from it. */
export interface AgentProgress {
    /** The environment the press went through, whose strip says how the run went; the others are only waited for. */
    readonly door: string;
    readonly calling: boolean;
    readonly awaited: readonly string[];
    /** What the strip waits on once the call has ended without the machine's answer. */
    readonly waiting: string;
    readonly links: LinksAsked | undefined;
    // Past its deadline the wait stops counting as work in flight: an agent that has not come back by then is a machine
    // problem its own state badge names (offline, reconnecting), not a run to advertise on every row. The strip still says
    // it is waiting, since it still is, and a reading that shows it back still answers it.
    readonly expired: boolean;
    /** The door's strip was put away while another side still waits. */
    readonly away: boolean;
}

const SCOPE = `device-agents`;
const PRESS = operationKey<string | undefined, AgentFailure, AgentProgress>()((machine: string, door: string) => `${SCOPE}/${machine}/${door}`);

// Long enough for a slow download and an install, short enough that a machine that never came back stops turning rows.
export const AGENT_RETURN_DEADLINE_MS = 5 * 60_000;
// Tighter than the Devices tab's own thirty seconds: a restarted loop redials within a second or two, and the row's
// turning mark should stop close to when it does. The `devices` push already re-reads this list the moment a fresh
// reading lands; the timer stays because the daemon pulls a machine's reading on read, behind a cache, so a read is what
// starts the pull the push then announces (2026-10-20).
const RETURN_POLL_MS = 5_000;

// The ops that leave the agent's process as it was: a new pid never comes, so a reading taken after the press is the
// answer when the machine's own sentence did not arrive.
const KEEPS_PROCESS: ReadonlySet<DeviceAgentOp> = new Set([`power-stay-on`, `wsl-memory`, `update-pause`, `before-sign-in`]);

/** The process a press was made against: that same process answering is not the answer. */
export interface AgentBefore {
    readonly op?: DeviceAgentOp | undefined;
    readonly pid: number | undefined;
    readonly installed: string | undefined;
    readonly askedAt: number;
}

// Whether a reading shows this side's agent back from the press: a live, unstalled loop serving the build on disk, run
// by a different process than the one the press was made against. A pid on both sides decides it; without one, an
// install that moved does, and failing that a reading the machine took after the press.
export const agentReturned = (device: Device, before: AgentBefore): boolean => {
    const report = device.report;
    const agent = report?.agent;
    if (device.online !== true || report === undefined || agent === undefined || !agent.running) {
        return false;
    }
    if (agentStalled(agent, report.capturedAt) || agentBuildSkew(agent) !== undefined) {
        return false;
    }
    if (before.op !== undefined && KEEPS_PROCESS.has(before.op)) {
        return report.capturedAt > before.askedAt;
    }
    if (before.pid !== undefined && agent.pid !== undefined) {
        return agent.pid !== before.pid;
    }
    if (before.installed !== undefined && agent.installed !== undefined && agent.installed !== before.installed) {
        return true;
    }
    return report.capturedAt > before.askedAt;
};

export interface AgentAsk {
    readonly machine: string;
    /** Said away from the machine's card, so it names the machine. */
    readonly what: string;
    readonly op: DeviceAgentOp;
    /** The environment the press went through. */
    readonly door: Device;
    /** Every environment it moves, the door included: an update moves every side, the other verbs only their own. */
    readonly moved: readonly Device[];
    readonly waiting: string;
    readonly links?: LinksAsked | undefined;
    /** Makes the call, answering the machine's own sentence where it managed to send one; a refusal throws. */
    readonly call: (onLine: (line: string) => void) => Promise<string | undefined>;
    readonly refused: (error: unknown) => AgentFailure;
}

// allow(module-state): how each press still waiting lets one of its sides go, by its run's key, for the strip's Dismiss
const letGo = new Map<string, (device: string) => void>();

// Every side the press moved, until its agent is back or the reader stops waiting for it. A machine's reading is the
// answer whoever asked for it (this poll, the Devices tab's, the `devices` push), so the shared read is what is watched.
const untilBack = async (
    key: string,
    ask: AgentAsk,
    askedAt: number,
    report: Pick<OperationReport<AgentProgress>, `facts`>,
    step: (patch: Partial<AgentProgress>) => void,
): Promise<void> => {
    // The press is the sandbox's on screen, whose machines it was made on, so a switch leaves the wait on that one.
    const id = activeSandboxId.value;
    const scope = id === undefined ? undefined : sandboxScopeOf(id);
    const over = Promise.withResolvers<void>();
    let awaited = ask.moved;
    const settle = (back: (side: Device) => boolean): void => {
        const left = awaited.filter((side) => !back(side));
        if (left.length < awaited.length) {
            awaited = left;
            step({ awaited: left.map((side) => side.key) });
        }
        if (left.length === 0) {
            over.resolve();
        }
    };
    const read = {
        queryKey: (scope?.key ?? rpcKey)(`system.devices`).map(unref),
        queryFn: (scope?.query ?? rpcQuery)(`system.devices`).queryFn,
        retry: false as const,
    };
    const observer = new QueryObserver(queryClient, {
        ...read,
        // allow(product-polling): the daemon pulls a machine's reading on read, which the `devices` push then announces; only while a return is awaited, bounded by its deadline
        refetchInterval: RETURN_POLL_MS,
    });
    const stop = observer.subscribe(({ data }) =>
        settle((side) => {
            const now = data?.devices.find((device) => device.key === side.key);
            const agent = side.report?.agent;
            return now !== undefined && agentReturned(now, { op: ask.op, pid: agent?.pid, installed: agent?.installed, askedAt });
        }),
    );
    const deadline = setTimeout(
        () => {
            observer.setOptions({ ...read, refetchInterval: false });
            step({ expired: true });
            report.facts({ machines: undefined });
        },
        askedAt + AGENT_RETURN_DEADLINE_MS - Date.now(),
    );
    letGo.set(key, (device) => {
        if (device === ask.door.key) {
            step({ away: true });
        }
        settle((side) => side.key === device);
    });
    try {
        await over.promise;
    } finally {
        clearTimeout(deadline);
        stop();
        letGo.delete(key);
    }
};

/** Starts one press: its call, then every side it moves until that side's own agent is back. Resolves once it is over. */
export const pressAgent = async (ask: AgentAsk): Promise<void> => {
    const { op, links } = ask;
    const key = PRESS(ask.machine, ask.door.key);
    const askedAt = Date.now();
    // The strip's own headline, so the card and the page say the same thing about the same run.
    const doing = (state: AgentRunState): MachineWork => ({ on: [ask.machine], doing: agentRunTitle({ op, state, lines: [], links }) });
    const progress: AgentProgress = {
        door: ask.door.key,
        calling: true,
        awaited: ask.moved.map((side) => side.key),
        waiting: ask.waiting,
        links,
        expired: false,
        away: false,
    };
    // An older press still waiting for one of these sides, past its deadline, gives it up: this one answers for it.
    for (const giveUp of letGo.values()) {
        ask.moved.forEach((side) => giveUp(side.key));
    }
    const started = await runOperation(key, {
        what: ask.what,
        tag: op,
        // Its strip says how it went until it is put away, and there is no receipt beside it.
        keep: true,
        quiet: true,
        busy: `queue`,
        machines: doing(`running`),
        progress,
        failed: ask.refused,
        task: async (report) => {
            // A sentence that did arrive answers every side's wait. The usual ending is none: the process carrying the
            // reply is the one being replaced, and nothing comes back but a version, later.
            const said = await ask.call(report.line);
            if (said === undefined) {
                const step = (patch: Partial<AgentProgress>): void => report.progress((was) => ({ ...progress, ...was, ...patch }));
                step({ calling: false });
                report.facts({ machines: { ...doing(`waiting`), returning: true } });
                await untilBack(key.key, ask, askedAt, report, step);
            }
            return said;
        },
    });
    if (started.kind !== `refused` && started.run.progress?.away === true) {
        dismissOperation(key);
    }
};

type AgentPress = Operation<string | undefined, AgentFailure, AgentProgress>;

// The newest press this environment is in, and how it stands there: its door's until put away, a side it only moved for
// as long as that side waits.
const pressOf = (device: string): { readonly run: AgentPress; readonly at: AgentProgress; readonly state: AgentRunState } | undefined => {
    for (const run of operationsUnder<string | undefined, AgentFailure, AgentProgress>(SCOPE).toReversed()) {
        const at = run.progress;
        const waits = at !== undefined && run.state === `running` && at.awaited.includes(device);
        if (at !== undefined && at.door === device && !at.away) {
            const going = at.calling ? `running` : waits ? `waiting` : `done`;
            return { run, at, state: run.state === `running` ? going : run.state };
        }
        if (at !== undefined && waits) {
            return { run, at, state: `waiting` };
        }
    }
    return undefined;
};

/** The last press on this environment's agent as the strip draws it; a moved side only while it waits. */
export const agentRunOf = (device: string): AgentRun | undefined => {
    const press = pressOf(device);
    if (press === undefined) {
        return undefined;
    }
    const { run, at, state } = press;
    const door = at.door === device;
    return {
        // SAFETY: a press's tag is the op it was made with (pressAgent).
        op: run.tag as DeviceAgentOp,
        state,
        lines: door ? run.lines : [],
        said: door ? run.value : undefined,
        waiting: state === `running` || state === `waiting` ? at.waiting : undefined,
        links: door ? at.links : undefined,
        failure: door ? run.failure : undefined,
        startedAt: run.startedAt,
        expired: at.expired,
    };
};

/**
 * The op this environment's agent is in the middle of, from this mount or one before it: its call is open, or it has
 * not come back from it yet. Its buttons stay down for both, since a second update over one still installing is a race.
 */
export const agentInFlight = (device: string): DeviceAgentOp | undefined => {
    const run = agentRunOf(device);
    return agentRunLive(run) ? run?.op : undefined;
};

/** Puts a finished run away, or stops waiting for this environment's agent; a call still open stays, since it is the only thing saying so. */
export const dismissAgentRun = (device: string): void => {
    const press = pressOf(device);
    if (press?.run.state === `running` && !press.at.calling) {
        letGo.get(press.run.key)?.(device);
    } else if (press !== undefined) {
        dismissOperation(press.run.key);
    }
};
