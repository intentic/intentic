import type { AgentCapabilities } from "@intentic/sandbox-contract/models/agent-runtimes";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentRequest } from "../../agent/providers/agent-request.js";
import { withFileNote } from "../../sessions/vocabulary/attachment-note.js";
import type { CommandGuard } from "../../guard/command-guard.js";
import type { TurnTaint } from "../../guard/turn-taint.js";
import { type AttachedImage, loadAttachments } from "../../agent/prompt/attachment-images.js";
import { PLAN_PREAMBLE, type PlanPhaseResult, planMode } from "./plan-mode.js";
import { vendorTurnGate } from "./vendor-gate.js";

// A vendor loop that opens something to run its turn on, a connection or a process, and serves the turn there.
export interface VendorTurn<S> {
    // A throw ends the turn with its message, or `unopened` when it carries none.
    readonly open: () => Promise<S> | S;
    readonly unopened: string;
    // A throw from `open` the loop has a frame of its own for; undefined leaves it to the sentence above.
    readonly unopenedFrame?: (error: unknown) => Extract<AgentEvent, { kind: "error" }> | undefined;
    // The turn itself, under the one rulebook gate minted for it, and the taint bit that gate reads: what the loop hands
    // the daemon's own tools (turn-relay.ts) so a result that brought the outside in marks the turn.
    readonly serve: (handle: S, gate: CommandGuard, taint: TurnTaint) => AsyncGenerator<AgentEvent>;
    // A throw from `serve` as the sentence its error frame carries; a throwing turn surfaces, never swallows.
    readonly failure: (error: unknown, handle: S) => string | Promise<string>;
    // Runs once the turn is over, before its gate is released.
    readonly close?: (handle: S) => void;
}

// Opens the turn's handle, then serves it under one gate; every way out, a failure to open included, ends in one `done`.
export async function* vendorTurn<S>(
    request: Pick<AgentRequest, "spec" | "policy" | "hooks" | "signal">,
    turn: VendorTurn<S>,
): AsyncGenerator<AgentEvent> {
    let handle: S;
    try {
        handle = await turn.open();
    } catch (error) {
        yield turn.unopenedFrame?.(error) ?? { kind: "error", message: error instanceof Error ? error.message : turn.unopened };
        yield { kind: "done" };
        return;
    }
    // Released as the turn ends, which settles any card its asks left open.
    const { gate, taint, release } = vendorTurnGate(request);
    try {
        yield* turn.serve(handle, gate, taint);
    } catch (error) {
        yield { kind: "error", message: await turn.failure(error, handle) };
    } finally {
        turn.close?.(handle);
        release();
    }
    yield { kind: "done" };
}

// One phase of a text-plan turn: `text` with `images` sent natively on `sessionId`, its text held back when planning.
export type TextPlanPhase = (
    text: string,
    images: readonly AttachedImage[],
    sessionId: string | undefined,
    planning: boolean,
) => AsyncGenerator<AgentEvent, PlanPhaseResult>;

// A text-only plan flow: planning names every attachment in the note, a direct run sends the pictures it read natively.
// What the checks found as the turn ends rides one more phase on the session the run ended on (ending-checks.ts).
export async function* textPlanTurn(
    capabilities: Pick<AgentCapabilities, "permissions" | "editChecks">,
    request: Pick<AgentRequest, "spec" | "policy" | "hooks" | "signal">,
    native: boolean,
    phase: TextPlanPhase,
): AsyncGenerator<AgentEvent> {
    const attached = await loadAttachments(request.spec, native);
    yield* planMode(
        capabilities,
        request,
        () => ({
            prompt: PLAN_PREAMBLE + withFileNote(request.spec.prompt, [...attached.files, ...attached.pictures]),
            plan: (prompt, sessionId) => phase(prompt, [], sessionId, true),
            execute: (sessionId, prompt) => phase(prompt, [], sessionId, false),
        }),
        () => phase(withFileNote(request.spec.prompt, [...attached.files, ...attached.unread]), attached.images, request.spec.sessionId, false),
        { followUp: (note, sessionId) => phase(note, [], sessionId, false), editChecks: capabilities.editChecks },
    );
}
