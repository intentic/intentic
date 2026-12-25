import type { LiveRun } from "../../../../conversations/actor/conversation-holdings.js";
import type { Services } from "../../../../composition.js";
import { opt } from "../../../../opt.js";
import type { RoutedTurn } from "../../../../seams/turn-starter.js";
import type { AgentRequest } from "../../../providers/agent-request.js";
import { beginPulse } from "../turn-pulse.js";
import { dropSession, markSession } from "./session-mark.js";

// A turn on its way out of the sandbox: what waits until its request has left, and the last steps before its runtime
// takes over (conversations/departure/departure.ts).

/** The turn does now what a call back could not undo (a request of its own, words handed to another machine); throws for one stopped by now. */
export const goesOut = (run: LiveRun | undefined, signal: AbortSignal | undefined): void => {
    run?.departure?.leave();
    signal?.throwIfAborted();
};

/** The ending a stop pressed before the turn began is recorded as, once it has. */
export const earlyStopOf = (run: LiveRun | undefined): "stopped" | "unsent" => (run?.departure?.calledBack === true ? "unsent" : "stopped");

/** Runs `act` once the turn's request has left, and never for one that does not; at once where no run carries the turn. */
export const onceSent = async <T>(run: LiveRun | undefined, act: () => T | Promise<T>): Promise<T | undefined> =>
    run?.departure === undefined || (await run.departure.gone) ? act() : undefined;

// The gateway stands in front of this turn's requests, so it is what sees the first one go (privacy/gateway).
const watched = ({ credential }: AgentRequest): boolean =>
    ("gateway" in credential && credential.gateway !== undefined) || ("relay" in credential && credential.relay !== undefined);

/**
 * The step before the runtime starts. Where the gateway will see the first request go, the turn can still be called back
 * until it does, so its session is kept as it was; anywhere else, handing the turn to its runtime is its leaving. `minted`
 * reads the session the runtime names once it has started.
 */
export const setOut = async (run: LiveRun | undefined, request: AgentRequest, minted: () => string | undefined): Promise<void> => {
    const departure = run?.departure;
    const { sessionStore: store, sessionId } = request.spec;
    if (departure !== undefined && watched(request) && departure.here) {
        const restore = store === undefined || sessionId === undefined ? undefined : await markSession(store, sessionId);
        departure.whenCalledBack(async () => {
            await restore?.();
            const opened = minted();
            if (store !== undefined && opened !== undefined && opened !== sessionId) {
                await dropSession(store, opened);
            }
        });
    } else {
        departure?.leave();
    }
};

// What the line below says of a turn: the turn as asked, the ids it runs under, and who serves it.
interface AnnouncedTurn {
    readonly input: RoutedTurn;
    readonly turnId: string;
    readonly provider: string;
    readonly account: string | undefined;
    readonly request: AgentRequest;
}

// The line joining a turn's two ids (its run, which the transcript carries, and the turn id the activity log and the
// failure lines carry), said as its runtime starts, with how long the run took to get here: worktree, preflight, plan.
export const announceRuntime = (services: Pick<Services, "logger">, turn: AnnouncedTurn, run: LiveRun | undefined, startedAt: number): void => {
    const { input } = turn;
    const said = {
        conversationId: input.conversationId,
        turnId: turn.turnId,
        ...opt("run", run?.id),
        provider: turn.provider,
        harness: input.harness,
        ...opt("model", turn.request.spec.model),
        ...opt("account", turn.account),
    };
    beginPulse({ ...said, ...(turn.request.spec.sessionId === undefined ? { opening: true } : {}), startedAt });
    services.logger.info(
        {
            ...said,
            ...opt("sessionId", input.sessionId),
            ...opt("resume", input.resume),
            ...opt("setupMs", run === undefined ? undefined : Math.max(0, startedAt - run.startedAt)),
        },
        "turn running: its runtime started",
    );
};
