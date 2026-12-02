import { commandActionGate } from "@intentic/extension-manifest";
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

// What every runtime's command gate is built with, set once above the provider split so Claude Code, Codex and Cursor
// are judged alike: the owner's safety policy and its judge, what caused the turn, the install rule with the
// conversation's kept "allow installs", the ledger an image install feeds, and the heavy table a shell's programs are
// queued by. Before 2026-09-29 only the Claude Code plan set these, and a vendor turn ran on the shipped policy with no
// judge and no install rule.

export type TurnSafetyDeps = Pick<
    Services,
    "secretRegistry" | "hostGuardsInForce" | "credentialGates" | "keyringLink" | "conversationGrants" | "heavyCommands" | "judgeCommand" | "logger" | "outwardActions" | "ownerGrants" | "runtimeInstalls" | "safetyLog" | "safetyPolicy" | "workspace" | "config"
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

// The turn as the safety layers read it: which conversation, and what woke it when the owner did not.
export interface TurnSafetyInput {
    readonly conversationId?: string | undefined;
    readonly outsideWake?: string | undefined;
}

export const withTurnSafety = async (deps: TurnSafetyDeps, input: TurnSafetyInput, base: TurnBase, settings: SandboxSettings): Promise<TurnBase> => {
    // Read once here and carried on the request, so a turn is judged against one snapshot rather than three versions of a
    // policy someone is mid-edit on.
    const safetyPolicy = await deps.safetyPolicy.text();
    const { conversationId } = input;
    // The owner's action rules, which every runtime's command guard checks before a command runs, read against the outward
    // commands the enabled extensions declare. Neither is carried when there is no rule to apply: no rule written, and no
    // command the shell gates that holds while unruled (`unruled: "hold"`).
    const declared = (await deps.outwardActions()).commands;
    const ruled =
        Object.keys(settings.actionRules).length > 0 ||
        declared.some((entry) => commandActionGate(entry).gatedBy === "sandbox" && commandActionGate(entry).unruled === "hold");
    const outwardCommands = ruled ? declared : undefined;
    return {
        ...base,
        policy: {
            ...base.policy,
            safetyPolicy,
            judging: settings.commandJudge,
            // Whether outside content caused this turn, the same distinction the admission floor draws, read for the taint.
            ...opt("outsideWake", input.outsideWake),
            ...opt("actionRules", ruled ? settings.actionRules : undefined),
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
                mode: settings.projectInstalls,
                canInstall: base.policy.dependencyInstallAllowed === true,
                grants: conversationId === undefined ? undefined : installGrantsOf(deps.conversationGrants, conversationId),
                rule: PROJECT_INSTALL_RULE,
            },
        },
    };
};
