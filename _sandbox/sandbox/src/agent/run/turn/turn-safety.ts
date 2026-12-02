import { roleLadder, type SetupLadder } from "@intentic/sandbox-contract/models/model-setups";
import type { SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import type { Services } from "../../../composition.js";
import type { CommandGuardOptions } from "../../../guard/command-guard.js";
import { secretJudgeFacts } from "../../../secrets/secret-judge-facts.js";
import { fileCommandPeaks } from "../../../system/resources/queue/command-peaks.js";
import { opt } from "../../../opt.js";
import type { AgentExecutionContext } from "../../../workload/agent-execution.js";
import type { TurnBase } from "../../providers/agent-request.js";
import { installGrantsOf, installPlacementOf, PROJECT_INSTALL_RULE } from "../../providers/project-installs.js";
import { installModeOf, judgeModeOf } from "../../../guardrails/guardrail-gates.js";
import { commandReads } from "../../../guard/outbound-guard.js";
import { carriedTaintSource } from "../../../guard/turn-taint.js";
import type { TurnSpeaker } from "@intentic/sandbox-contract/schemas/speaker";
import type { ResumeReason } from "@intentic/sandbox-contract/events/resume";

// What every runtime's command gate is built with, set once above the provider split so Claude Code, Codex and Cursor
// are judged alike: the owner's safety policy and its judge, what caused the turn, the install rule with the
// conversation's kept "allow installs", the ledger an image install feeds, and the heavy table a shell's programs are
// queued by. Before 2026-09-29 only the Claude Code plan set these, and a vendor turn ran on the shipped policy with no
// judge and no install rule.

export type TurnSafetyDeps = Pick<
    Services,
    "secretRegistry" | "hostGuardsInForce" | "credentialGates" | "keyringLink" | "conversationGrants" | "guardrails" | "heavyCommands" | "judgeCommand" | "logger" | "outwardActions" | "outwardGate" | "ownerGrants" | "runtimeInstalls" | "safetyLog" | "safetyPolicy" | "workspace" | "config"
>;

// A closure over the judge, the policy text and the judge's setup rather than any of them directly, because the seam it
// fills lives in guard/.
const judgeFor =
    (deps: TurnSafetyDeps, execution: AgentExecutionContext, policy: string, ladder: SetupLadder): CommandGuardOptions["judge"] =>
    Object.assign<NonNullable<CommandGuardOptions["judge"]>, Pick<NonNullable<CommandGuardOptions["judge"]>, "secretFacts">>(
        // A setup emptied at turn start stays off; its snapshot must not substitute a different model.
        (program, facts, signal) => deps.judgeCommand(execution, { policy, program, facts, ladder }, signal),
        { secretFacts: (program, signal) => secretJudgeFacts(deps, program, signal) },
    );

// How much of a command an outward action's card shows, the command gate's own measure.
const SHOWN = 400;

// The owner's guardrail on a declared outward command, asked through the one outward gate (guard/outbound-guard.ts) so a
// card it raises is held like every other gate's, and the same command again finds it.
const outwardFor =
    (deps: TurnSafetyDeps, conversationId: string | undefined): NonNullable<CommandGuardOptions["outward"]> =>
    async ({ call, program, canWait, signal }) => {
        const answer = await deps.outwardGate.check({
            provider: call.provider,
            type: call.type,
            conversationId,
            call: program,
            reads: commandReads(call),
            program: { text: program.slice(0, SHOWN), language: "bash", truncated: program.length > SHOWN, spans: [] },
            canWait,
            signal,
        });
        return answer.allow ? undefined : answer.reason;
    };

// The turn as the safety layers read it: which conversation, what woke it when the owner did not, who spoke it and
// whether it is a re-run of an earlier request.
export interface TurnSafetyInput {
    readonly conversationId?: string | undefined;
    readonly outsideWake?: string | undefined;
    readonly speaker?: TurnSpeaker | undefined;
    readonly resume?: ResumeReason | undefined;
}

/**
 * The source the turn's taint is born with: its own outside wake, else what the conversation's last turn had taken in
 * (turn-taint.ts carriedTaintSource), unless a person's own message starts it, which starts clean as it always has. A
 * re-run is the request it repeats, whoever spoke that, so it carries on too. Read into the turn's policy only, never
 * into its `outsideWake`, so a turn that carries taint on keeps the children door a turn tainted mid-way has, under the
 * owner's guardrail after outside content (stream-agent.ts maySpawn).
 */
const bornTaint = (input: TurnSafetyInput): string | undefined => {
    if (input.outsideWake !== undefined || input.conversationId === undefined) {
        return input.outsideWake;
    }
    return input.speaker?.kind === "person" && input.resume === undefined ? undefined : carriedTaintSource(input.conversationId);
};

export const withTurnSafety = async (deps: TurnSafetyDeps, input: TurnSafetyInput, base: TurnBase, settings: SandboxSettings): Promise<TurnBase> => {
    // Read once here and carried on the request, so a turn is judged against one snapshot rather than three versions of a
    // policy someone is mid-edit on.
    const safetyPolicy = await deps.safetyPolicy.text();
    const { conversationId } = input;
    // The outward commands the enabled extensions declare, which every runtime's command guard asks the owner's guardrail
    // about before one runs (`outward.actions`). Always carried where any is declared: Secure queues them, and so does a
    // turn that took in outside content under Comfort.
    const declared = (await deps.outwardActions()).commands;
    const outwardCommands = declared.length > 0 ? declared : undefined;
    return {
        ...base,
        policy: {
            ...base.policy,
            safetyPolicy,
            // The owner's guardrails, snapshotted for the turn like the policy: `sandbox.commands` (allow: the judge is
            // off, ask: on) and, below, `sandbox.installs`. The hard rule asks at either.
            judging: judgeModeOf((await deps.guardrails.resolve("sandbox.commands")).rule),
            // Whether outside content caused this turn, the same distinction the admission floor draws, or the turn
            // continues a session that took some in (bornTaint), read for the taint.
            ...opt("outsideWake", bornTaint(input)),
            ...opt("outwardCommands", outwardCommands),
        },
        tools: {
            ...base.tools,
            // Read per command where the runtime runs its own shell line (Claude Code), per turn where it doesn't.
            heavyCommands: () => deps.heavyCommands.read(),
            learnedPeaks: fileCommandPeaks(deps.config.historyRoot),
        },
        hooks: {
            ...base.hooks,
            judge: judgeFor(deps, base.execution, safetyPolicy, roleLadder(settings, `safety-judge`)),
            ...opt("outward", outwardCommands === undefined ? undefined : outwardFor(deps, conversationId)),
            // The safety log is the owner's record of what the judge decided; a line it could not keep is said out loud.
            logSafety: (entry) => {
                void deps.safetyLog.record(entry).catch((error: unknown) => deps.logger.warn({ err: error }, "safety log: a judged command was not recorded"));
            },
            safetyAnswered: (at, answer, outcome) => {
                void deps.safetyLog
                    .answered(at, answer, outcome)
                    .catch((error: unknown) => deps.logger.warn({ err: error }, "safety log: the owner's answer was not recorded"));
            },
            // "Always" on a command card is an owner-wide grant, kept off the workspace and listed under Access: it joins the
            // judge's policy from the next turn on, in every conversation, until the owner takes it back.
            rememberSafety: async (line, by) => {
                await deps.ownerGrants.allowCommandPolicy(line, by);
            },
            // The command already ran on the owner's yes; the line that did not stick is said, naming it.
            rememberSafetyFailed: (line, reason) =>
                deps.logger.warn({ line, reason }, "owner grants: a line allowed with Always on a command card was not kept, so the judge will ask again"),
            // Every image-scoped install attempt, appended best-effort to the runtime-install ledger; a second distinct
            // session installing the same tool is what earns an auto-drafted overlay step.
            onImageInstall: (installs, command) => {
                void deps.runtimeInstalls
                    .record(installs, command, conversationId, Date.now())
                    .catch((error: unknown) => deps.logger.warn({ err: error }, "runtime-install ledger append failed"));
            },
            projectInstalls: {
                placement: installPlacementOf(base.spec.isolation),
                root: deps.workspace.root,
                mode: installModeOf((await deps.guardrails.resolve("sandbox.installs")).rule),
                canInstall: base.policy.dependencyInstallAllowed === true,
                grants: conversationId === undefined ? undefined : installGrantsOf(deps.conversationGrants, conversationId),
                rule: PROJECT_INSTALL_RULE,
            },
        },
    };
};
