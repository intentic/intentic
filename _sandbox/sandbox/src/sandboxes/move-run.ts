import { within } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import {
    type DeviceFlowLine,
    type DeviceMovePlan,
    type DeviceMoveStep,
    type DeviceSandboxMove,
    deviceMoveStepOf,
} from "@intentic/sandbox-contract/schemas/devices";
import { type CliAnswer, jsonAnswer } from "../http/cli-answer.js";
import { opt } from "../opt.js";
import { isRefusal, type MoveGateDeps, type MoveManager, type MoveRefusal, type MoveRoute, refusalCliAnswer, selfRelayRefusal } from "./move-gate.js";

/* THE MOVE ITSELF, after the consent (the owner's card for `sandboxes move`, the person's press for the editor; the gate
before it is move-gate.ts). Both ic runs started and watched, each one's public key carried to the other, their bytes
relayed when they cannot meet. Shared by both paths, which differ only in what they do with the progress and the outcome.

What happens after the source stops does not need this daemon, which is what lets the editor move the sandbox serving
it: the two ic runs already hold their connection (the source dials before `stopping`), each runs in a process group of
its own on its agent that nobody kills when the caller's stream goes (machine tools/sandboxes.ts runStreamed, ic's
device_move), and the target starts the sandbox and waits for its tunnel by itself. Two things here do need it: the relay,
which is why a move of this sandbox goes direct or not at all (`direct`), and starting the source again when it lost the
target's verdict and the target failed, which ic leaves stopped on purpose so two copies never run (`ambiguous`). */

// How long the target's prepare may take to say where it listens: an image pull and an overlay build on a home line.
const READY_LIMIT_MS = 2 * 60 * 60 * 1000;

// The steps that carry a key or an address: kept here, never relayed to the CLI or a page.
const PRIVATE_STEPS: ReadonlySet<string> = new Set(["ready", "key"]);

/** One progress line: which side said it, and either ic's step (with the fields it carries, keys never among them) or
 * its narration. */
export type MoveProgress = { readonly side: "source" | "target" } & (ShownStep | { readonly text: string });
// A step without the fields that carry keys (an Omit would also drop `step`, the type being loose).
type ShownStep = { readonly [K in keyof DeviceMoveStep as K extends "publicKey" | "plan" ? never : K]: DeviceMoveStep[K] };

/** What the move is, once consented to. `whenIdle` holds the stop until no turn runs (only for two `sandbox-move-warm`
 * computers: the caller checks). `direct` refuses the relay fallback: the source fails as `unreachable` rather than
 * listen, before it stops anything. */
export interface MoveStart {
    readonly id: string;
    readonly plan: DeviceMovePlan;
    readonly manager: MoveManager | undefined;
    readonly whenIdle?: boolean;
    readonly direct?: boolean;
}

/** A move that ended with the sandbox up on the target; `note` when the source's stopped copy kept its own name. */
export interface Moved {
    readonly route: MoveRoute;
    readonly manager: MoveManager;
    readonly note?: string;
}

export type MoveOutcome = Moved | MoveRefusal;

// The progress a CLI or a page may see of one flow line: private steps dropped, and any key a step carries left out.
export const progressOf = (side: "source" | "target", line: DeviceFlowLine): MoveProgress | undefined => {
    if (line.kind !== "line") {
        return undefined;
    }
    const step = deviceMoveStepOf(line.text);
    if (step === undefined) {
        return line.text.trim() === "" ? undefined : { side, text: line.text };
    }
    if (PRIVATE_STEPS.has(step.step)) {
        return undefined;
    }
    const { publicKey: _key, plan: _plan, ...rest } = step;
    return { side, ...rest };
};

// How one side's flow ended: whether it said `moved`, and why not.
interface Ended {
    readonly moved: boolean;
    readonly failure: string | undefined;
    // The source sent everything but never heard the target's verdict, and stayed stopped (see DeviceMoveStepSchema).
    readonly ambiguous?: boolean;
}

// One flow consumed in the background: its progress relayed, its steps handed to `onStep`, its ending kept.
interface Watched {
    readonly done: Promise<Ended>;
    readonly stop: () => void;
}

// What one line says about how the flow is going: whether it reached `moved`, and a failure if it names one.
const verdictOf = (line: DeviceFlowLine, step: DeviceMoveStep | undefined): Ended => {
    if (line.kind === "error") {
        return { moved: false, failure: line.message };
    }
    const failed = step?.step === "failed" || step?.step === "unreachable";
    return { moved: step?.step === "moved", failure: failed ? (step.reason ?? step.step) : undefined };
};

const watch = (
    flow: AsyncGenerator<DeviceFlowLine>,
    side: "source" | "target",
    onProgress: (progress: MoveProgress) => void,
    onStep: (step: DeviceMoveStep) => void,
): Watched => {
    let stopped = false;
    const done = (async (): Promise<Ended> => {
        let moved = false;
        let ambiguous = false;
        let failure: string | undefined;
        try {
            for await (const line of flow) {
                const step = line.kind === "line" ? deviceMoveStepOf(line.text) : undefined;
                const said = verdictOf(line, step);
                moved ||= said.moved;
                ambiguous ||= step?.ambiguous === true;
                failure ??= said.failure;
                if (step !== undefined) {
                    onStep(step);
                }
                const progress = progressOf(side, line);
                if (progress !== undefined && !stopped) {
                    onProgress(progress);
                }
            }
        } catch (error) {
            failure ??= errorMessage(error);
        }
        return { moved: moved && failure === undefined, failure, ambiguous };
    })();
    return {
        done,
        stop: () => {
            stopped = true;
            void flow.return(undefined);
        },
    };
};

// Where the target listens and the key it holds, as its `ready` line said.
interface Ready {
    readonly publicKey: string;
    readonly listen: readonly string[];
    readonly port: number;
}

// The target's prepare, started and watched until it is ready to take the sandbox (or has stopped trying).
const prepareTarget = async (
    deps: Pick<MoveGateDeps, "runFlow">,
    route: MoveRoute,
    move: MoveStart,
    onProgress: (progress: MoveProgress) => void,
): Promise<{ readonly target: Watched; readonly ready: { readonly ok: Ready } | { readonly failure: string } }> => {
    let resolveReady: (ready: Ready) => void = () => undefined;
    const readied = new Promise<Ready>((resolve) => {
        resolveReady = resolve;
    });
    const flowMove: DeviceSandboxMove = { id: move.id, plan: move.plan };
    if (move.manager !== undefined) {
        flowMove.manager = move.manager;
    }
    const target = watch(deps.runFlow(route.target, { op: "move-prepare", slug: route.slug, move: flowMove }), "target", onProgress, (step) => {
        if (step.step === "ready" && step.publicKey !== undefined && step.port !== undefined) {
            resolveReady({ publicKey: step.publicKey, listen: step.listen ?? [], port: step.port });
        }
    });
    const first = await within(
        Promise.race([readied.then((ok) => ({ ok })), target.done.then((ended) => ({ failure: ended.failure ?? "it stopped before it was ready" }))]),
        READY_LIMIT_MS,
        { failure: "it did not get ready within two hours" },
        { unref: true },
    );
    return { target, ready: first };
};

/** The move itself, after the consent: both ic runs started and watched, relayed when they cannot meet directly. */
export const runMove = async (
    deps: Pick<MoveGateDeps, "runFlow" | "relay" | "ledger">,
    route: MoveRoute,
    move: MoveStart,
    onProgress: (progress: MoveProgress) => void,
): Promise<MoveOutcome> => {
    const prepared = await prepareTarget(deps, route, move, onProgress);
    const { target } = prepared;
    if ("failure" in prepared.ready) {
        target.stop();
        return {
            refused: "target_failed",
            status: 502,
            message: `${route.target} could not get ready to take "${route.label}": ${prepared.ready.failure}. The sandbox was never stopped on ${route.source}.`,
        };
    }
    const ready = prepared.ready.ok;
    const handOffs: Promise<string | undefined>[] = [];
    let relay: { readonly close: () => Promise<void> } | undefined;
    let unreachable = false;
    const sendMove: DeviceSandboxMove = { id: move.id, stage: "send", peer: ready.publicKey, connect: [...ready.listen] };
    if (move.direct !== true) {
        sendMove.listen = true;
    }
    if (move.whenIdle === true) {
        sendMove.whenIdle = true;
    }
    const source = watch(deps.runFlow(route.source, { op: "move-out", slug: route.slug, move: sendMove }), "source", onProgress, (step) => {
        if (step.step === "key" && step.publicKey !== undefined) {
            handOffs.push(drain(deps.runFlow(route.target, { op: "move-in", slug: route.slug, move: { id: move.id, peer: step.publicKey } }), "handing over the key"));
        } else if (step.step === "connected") {
            deps.ledger.noteReach(route, step["via"] !== "relay");
        } else if (step.step === "unreachable") {
            unreachable = true;
            deps.ledger.noteReach(route, false);
        } else if (step.step === "listening" && step.port !== undefined) {
            deps.ledger.noteReach(route, false);
            onProgress({ side: "source", step: "relay" });
            const opened = deps.relay({ device: route.source, port: step.port }, { device: route.target, port: ready.port });
            handOffs.push(
                opened.then(
                    (pump) => {
                        relay = pump;
                        return undefined;
                    },
                    (error: Error) => `the relay between them: ${error.message}`,
                ),
            );
        }
    });
    const sent = await source.done;
    // A source that failed or never met the target leaves the target waiting for nobody: it gives up by itself and
    // removes what it made, so this side stops watching it rather than holding the CLI for its timeout. A source that
    // sent everything and lost the verdict (`ambiguous`) stayed stopped on purpose: the target's own ending decides, and
    // only a target that failed gets the sandbox started again where it was.
    const awaitTarget = sent.moved || sent.ambiguous === true;
    if (!awaitTarget) {
        target.stop();
    }
    const received: Ended = awaitTarget ? await target.done : { moved: false, failure: undefined };
    if (sent.ambiguous === true && !received.moved) {
        handOffs.push(drain(deps.runFlow(route.source, { op: "start", slug: route.slug }), `starting it again on ${route.source}`));
    }
    const handOffFailures = (await Promise.all(handOffs)).filter((failure): failure is string => failure !== undefined);
    await relay?.close();
    // A direct-only move whose source found no way to the target never stopped it: said as the relay it could not use.
    if (move.direct === true && unreachable && !sent.moved) {
        return selfRelayRefusal(route, false);
    }
    return outcomeOf(route, move, sent, received, handOffFailures);
};

// The outcome from how both sides ended.
const outcomeOf = (route: MoveRoute, move: MoveStart, sent: Ended, received: Ended, handOffFailures: readonly string[]): MoveOutcome => {
    if (received.moved && (sent.moved || sent.ambiguous === true)) {
        // An ambiguous source never set its copy aside as `.moved`: it stays stopped under its own name until removed.
        const note = sent.moved ? undefined : `${route.source} did not hear that it arrived, so its stopped copy keeps its own name there; remove it once you are sure.`;
        return { route, manager: move.manager ?? "ic", ...opt("note", note) };
    }
    const reasons = [
        sent.failure === undefined ? undefined : `${route.source}: ${sent.failure}`,
        received.failure === undefined ? undefined : `${route.target}: ${received.failure}`,
        ...handOffFailures,
    ].filter((reason): reason is string => reason !== undefined);
    const where =
        sent.ambiguous === true
            ? `It did not come up on ${route.target}, which removes what it made; ${route.source} was asked to start it again where it was.`
            : `It is back on ${route.source} as it was; ${route.target} removes whatever it had made.`;
    return { refused: "move_failed", status: 502, message: `"${route.label}" was not moved. ${where} ${reasons.join("; ") || "Neither side said why."}` };
};

// A short flow run to its end: its failure, named by what it was doing, or undefined.
const drain = async (flow: AsyncGenerator<DeviceFlowLine>, doing: string): Promise<string | undefined> => {
    let failure: string | undefined;
    try {
        for await (const line of flow) {
            if (line.kind === "error") {
                failure = `${doing}: ${line.message}`;
            }
        }
    } catch (error) {
        failure = `${doing}: ${errorMessage(error)}`;
    }
    return failure;
};

/** The sentence a page shows for a move that arrived. */
export const movedSentence = (moved: Moved): string =>
    `"${moved.route.label}" now runs on ${moved.route.target}.${moved.note === undefined ? "" : ` ${moved.note}`}`;

/** The CLI's answer from how the move ended. */
export const moveCliAnswer = (outcome: MoveOutcome): CliAnswer => {
    if (isRefusal(outcome)) {
        return refusalCliAnswer(outcome);
    }
    const { route } = outcome;
    return jsonAnswer(200, { moved: route.label, slug: route.slug, from: route.source, to: route.target, manager: outcome.manager, ...opt("note", outcome.note) });
};
