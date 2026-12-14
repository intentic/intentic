import type { AgentCapabilities } from "@intentic/sandbox-contract/models/agent-runtimes";
import { type CommandJudgeMode, DEFAULT_SAFETY_POLICY } from "@intentic/sandbox-contract/policy/safety-policy";
import { type CommandGuard, type CommandGuardOptions, createCommandGuard } from "./command-guard.js";
import { opt } from "../opt.js";
import { createTurnTaint, publishTurnTaint, settleTurnTaint, type TurnTaint } from "./turn-taint.js";

// One place every vendor runtime mints a gate and publishes a taint bit, instead of copying it into Codex, OpenCode,
// ACP and Pi. The gate itself is the one Claude Code's hook builds too, install rule included (command-guard.ts). Claude Code builds its own, since only its PostToolUse hook can mark taint mid-turn. Publishing matters
// even where nothing marks: the wallet reads `conversationTainted` from outside the turn generator.

export interface TurnGateInput {
    // The owner's safety policy this turn was planned with; absent gets the shipped default.
    readonly safetyPolicy?: string;
    // How much of the gate is on; absent means `on`, so a request built by hand still judges something.
    readonly judging?: CommandJudgeMode;
    // Ask the judge. Absent ⇒ every triage hit takes the judge-unavailable path; see CommandGuardOptions.judge.
    readonly judge?: CommandGuardOptions["judge"];
    // Record, amend and remember verdicts; all three absent for a turn with no workspace to write to.
    readonly log?: CommandGuardOptions["log"];
    readonly answered?: CommandGuardOptions["answered"];
    readonly remember?: CommandGuardOptions["remember"];
    readonly rememberFailed?: CommandGuardOptions["rememberFailed"];
    // Nobody is at a composer; told to the judge, while a card still waits for the owner.
    readonly unattended?: boolean;
    // Whether a person has since steered this turn, read per command: somebody typing into it can be asked after all.
    readonly steered?: () => boolean;
    // The turn's project-install rule and image-install ledger, the same ones Claude Code's gate is built with.
    readonly installs?: CommandGuardOptions["installs"];
    readonly onImageInstall?: CommandGuardOptions["onImageInstall"];
    // What caused this wake when the owner didn't write it (a listener, a webchat visitor); taint's birth half.
    readonly outsideWake?: string;
    // Which conversation to publish the bit under; absent means nothing is published (a bench turn, a one-shot).
    readonly conversationId?: string;
    // This runtime's rulebook capability; the gate's shape derives from it, absent defaulting to "hooks".
    readonly rulebook?: AgentCapabilities["rulebook"];
    // The owner's guardrail on outward actions, asked on every command (command-guard.ts) the declared outward commands
    // recognise.
    readonly outward?: CommandGuardOptions["outward"];
    readonly outwardCommands?: CommandGuardOptions["outwardCommands"];
    // Where this turn's commands run, so the gate can check a credential-shaped path against the real file.
    readonly cwd?: string;
    // Whether that cwd is a copy of this conversation's own. Absent reads as the owner's shared tree, the fail-safe
    // side: a runtime that doesn't set it gets the guard rather than a hole.
    readonly ownCheckout?: boolean;
    // The sandbox runs hands-off: with `ownCheckout`, a `git push` is refused (CommandGuardOptions.handsOff).
    readonly handsOff?: boolean;
    readonly signal: AbortSignal;
    // Where a held command's card is parked.
    readonly cards: CommandGuardOptions["cards"];
}

export interface TurnGate {
    readonly gate: CommandGuard;
    readonly taint: TurnTaint;
    // Drop the conversation's published bit, keeping what it had taken in for the next turn (turn-taint.ts settleTurnTaint);
    // every caller owes this once its turn settles, in a finally.
    readonly release: () => void;
}

// Whether anything could refuse this turn; always true, since the standing hard rule applies to every turn regardless
// of policy. Runtimes read this at turn start to decide whether to enable their approval channel.
export const turnIsGated = (): boolean => true;

// Gate shape derives from the runtime's declared rulebook, never passed in separately:
// none: blind, taint born set and never clears (no consult seam to act on it).
// refuse-only: a hold can't park (the vendor's own inactivity clock), so it refuses instead.
// approval / hooks: the full shape, a hold parks on a card.
const blindFor = (rulebook: TurnGateInput["rulebook"]): boolean => rulebook === "none";
const canParkFor = (rulebook: TurnGateInput["rulebook"]): boolean => rulebook !== "refuse-only" && rulebook !== "none";

export const createTurnGate = (turn: TurnGateInput): TurnGate => {
    const blind = blindFor(turn.rulebook);
    const taint = createTurnTaint(turn.outsideWake ?? (blind ? "a runtime with no command gate" : undefined));
    if (turn.conversationId !== undefined) {
        publishTurnTaint(turn.conversationId, taint, turn.unattended === true);
    }
    return {
        taint,
        gate: createCommandGuard({
            policy: turn.safetyPolicy ?? DEFAULT_SAFETY_POLICY,
            judging: turn.judging ?? "on",
            unattended: turn.unattended === true,
            steered: turn.steered,
            ...(canParkFor(turn.rulebook) ? {} : { canPark: false }),
            outward: turn.outward,
            outwardCommands: turn.outwardCommands,
            ...(turn.cwd === undefined ? {} : { cwd: turn.cwd }),
            ...(turn.ownCheckout === true ? { ownCheckout: true } : {}),
            ...opt("handsOff", turn.handsOff),
            signal: turn.signal,
            cards: turn.cards,
            taint,
            judge: turn.judge,
            log: turn.log,
            answered: turn.answered,
            remember: turn.remember,
            rememberFailed: turn.rememberFailed,
            installs: turn.installs,
            onImageInstall: turn.onImageInstall,
        }),
        release: () => {
            if (turn.conversationId !== undefined) {
                settleTurnTaint(turn.conversationId);
            }
        },
    };
};
