import { mayReachSandbox, type OwnSandbox, SANDBOX_POWER_DOING, sandboxPowerCommands } from "@intentic/sandbox-contract/policy/sandbox-power";
import { ProgramArgumentsSchema, type ProgramReading } from "@intentic/sandbox-contract/policy/device-programs";
import { z } from "zod";
import type { Services } from "../composition.js";
import { askPerson, type Question } from "../guard/ask-person.js";
import { opt } from "../opt.js";
import { excerptProgram } from "../safety/safety-log.js";
import { CALL_BUDGET_MS, deviceScopesOf, type HostGateRefusal, refusal } from "./host-command-guard.js";
import { guardrailSourceWords } from "../guardrails/guardrail-gates.js";
import type { HostGuardDeps } from "./host-guard-deps.js";

// AN AGENT RESTARTING THE SANDBOX EVERY OTHER AGENT RUNS IN. swap_sandbox, manage_sandbox and reshape_sandbox reach the
// device's `ic` for a sandbox by its slug, and on this sandbox's own slug each ends by replacing or stopping the
// container every turn here runs in: an orchestrator's rebuild once cut the whole fleet mid-turn, and nobody had been
// asked. The device's "Manage sandboxes" switch says whether an agent may do this at all; this asks the owner whether
// now, on a card naming what it would stop, whenever anything else is in flight. What is in flight is the sandbox's one
// answer to that (HostGuardDeps.working: turns, lands, running subagents and workflow steps), with the caller's own
// turn left out: an agent restarting the ground under itself has chosen to. The same ask guards the same restart spelled
// as a shell command (`ic sandbox restart <slug>`, `docker stop <container>`) in run_command and the other doors that
// carry a program (restartInProgram). Matched by slug alone, so the same slug on another of the owner's devices is asked
// about too, which is the safe way to be wrong. So is a reboot of an Intentic OS machine (os_update apply, os_rollback
// apply, os_reboot, or `ic os reboot` typed), which names no sandbox and stops every one on it.

// The one MCP message this gate reads: a tools/call naming a device tool, and of its arguments only the fields that say
// which sandbox and which op. The rest is the machine's to validate. Every field is read loosely, a wrong type as absent:
// the device refuses such a call against its own schema, while a failed parse here refuses the call unjudged
// (host-call-gate.ts), which a stray type would turn into a refusal of a call the device could have run.
export const DeviceToolCallSchema = z.object({
    id: z.union([z.string(), z.number(), z.null()]),
    method: z.literal("tools/call"),
    params: z.object({
        name: z.string(),
        arguments: ProgramArgumentsSchema.extend({
            slug: z.string().optional().catch(undefined),
            op: z.string().optional().catch(undefined),
            when: z.string().optional().catch(undefined),
            // os_rollback's: whether it reboots into the previous deployment now.
            apply: z.boolean().optional().catch(undefined),
            // run_command's: run it as administrator (host-command-guard.ts asks the owner every time), and why. Read
            // loosely: a non-boolean `admin` is the machine's to refuse, never a reason to forward the call unjudged.
            admin: z.unknown().optional(),
            why: z.string().optional().catch(undefined),
        }).optional(),
    }),
});
export type DeviceToolCall = z.infer<typeof DeviceToolCallSchema>;
type ToolArguments = NonNullable<DeviceToolCall["params"]["arguments"]>;

/** A call that would restart or stop this sandbox: the device's tool, its op, and the owner's own word for it. */
export interface RestartCall {
    readonly tool: string;
    readonly op: string;
    readonly doing: string;
    // The command line, for a restart spelled as a shell command: the card shows it, and its answer is kept for it alone.
    readonly commandLine?: string;
}

// Which ops of which tools stop the container, in the words the owner's own buttons use. `prepare` builds beside it,
// `start` wakes one already down, and resources saved for the next restart restart nothing: none of them stops a turn.
const restartOf = (tool: string, args: ToolArguments): Omit<RestartCall, "tool"> | undefined => {
    const { op } = args;
    if (tool === "swap_sandbox" && (op === "update" || op === "rebuild" || op === "rollback")) {
        return { op, doing: SANDBOX_POWER_DOING[op] };
    }
    if (tool === "manage_sandbox" && (op === "restart" || op === "stop")) {
        return { op, doing: SANDBOX_POWER_DOING[op] };
    }
    if (tool === "reshape_sandbox" && args.when === "now") {
        return { op: "now", doing: SANDBOX_POWER_DOING.resize };
    }
    // Removing it stops the container as surely as stopping it does, and takes it off the listing besides.
    if (tool === "remove_sandbox") {
        return { op: "remove", doing: SANDBOX_POWER_DOING.remove };
    }
    return undefined;
};

// (2026-10-13) On Intentic OS, the device's own OS: these reboot the whole machine and every sandbox on it, so none names
// a slug. Staging an update, queueing a rollback and switching channel restart nothing.
const machineReboot = (tool: string, args: ToolArguments): "os-update" | "os-rollback" | "os-reboot" | undefined => {
    if (tool === "os_reboot") {
        return "os-reboot";
    }
    if (tool === "os_update" && args.op === "apply") {
        return "os-update";
    }
    return tool === "os_rollback" && args.apply === true ? "os-rollback" : undefined;
};

/**
 * The restart a device tool call would make of the sandbox named `ownSlug`; undefined for anything else. A reboot of
 * the machine is read generously, as a command naming no sandbox is: this sandbox may be one of those it stops.
 */
export const restartInCall = (call: DeviceToolCall, ownSlug: string | undefined): RestartCall | undefined => {
    const args = call.params.arguments ?? {};
    const reboot = machineReboot(call.params.name, args);
    if (reboot !== undefined) {
        return ownSlug === undefined ? undefined : { tool: call.params.name, op: reboot, doing: SANDBOX_POWER_DOING[reboot] };
    }
    const restart = restartOf(call.params.name, args);
    return restart === undefined || ownSlug === undefined || args.slug !== ownSlug ? undefined : { tool: call.params.name, ...restart };
};

/**
 * The restart a command carried by a device tool would make of `own` (`ic sandbox restart work`, `docker stop
 * <its container>`); undefined for anything else. Read generously: a command that names no sandbox, or one worked out
 * as it runs, may be this one, and asking the owner once costs less than cutting the fleet unasked. A phone's shell is
 * another computer's, and a start or a download ends nothing.
 */
export const restartInProgram = (reading: ProgramReading, own: OwnSandbox | undefined): RestartCall | undefined => {
    if (own === undefined || reading.kind === "phone-command") {
        return undefined;
    }
    // Not only where a shell would run it: a heredoc piped into `sh` is inert text to the reader and a command to the shell.
    const hit = sandboxPowerCommands(reading.commandLine).find((found) => found.stops && mayReachSandbox(found, own));
    return hit === undefined ? undefined : { tool: reading.tool, op: hit.op, doing: SANDBOX_POWER_DOING[hit.op], commandLine: reading.commandLine };
};

// What the agent reads when the device's own "Manage sandboxes on this device" switch is off: the device refuses every one
// of these however the owner answers, so no card is raised for a yes that cannot work.
const switchedOff = (machine: string, call: RestartCall): string =>
    `Refused: this would ${call.doing.toLowerCase()} the sandbox you run in on "${machine}", and its "Manage sandboxes on this device" switch is off, ` +
    `so the device would refuse it even if the owner approved. Only the owner can turn it on, on ${machine}'s card on the Connections page. ` +
    `Do not look for another spelling that gets past it.`;

interface RestartAsk {
    readonly machine: string;
    readonly call: RestartCall;
    // What is in flight here besides the caller, by the name the board or the run shows it under.
    readonly stopping: readonly string[];
    // Whether a turn a restart killed runs again by itself (the owner's autoResumeOnRestart), which the card says.
    readonly resumes: boolean;
}

// Who the card says it stops, and what becomes of them, in the count's own grammar.
const stoppingSaid = (ask: RestartAsk): string => {
    const one = ask.stopping.length === 1;
    const who = one ? "the agent" : `the ${ask.stopping.length} agents`;
    const after = ask.resumes
        ? one
            ? "It picks up again by itself once the sandbox is back."
            : "They pick up again by themselves once the sandbox is back."
        : one
          ? "Its work is kept, and it waits to be continued once the sandbox is back."
          : "Their work is kept, and each waits to be continued once the sandbox is back.";
    return `It restarts the sandbox on ${ask.machine}, which stops ${who} working in it now: ${ask.stopping.join(", ")}. ${after}`;
};

const questionOf = (ask: RestartAsk): Pick<Question, "explain" | "card"> => {
    const { doing, commandLine, tool } = ask.call;
    const said = stoppingSaid(ask);
    return {
        explain: said,
        card: {
            kind: "permission",
            toolName: `${ask.machine}__${tool}`,
            title: `${doing} this sandbox now?`,
            displayName: `${doing} this sandbox`,
            description: said,
            // A restart spelled as a command shows the command, since the tool's name alone does not say which.
            ...opt("program", commandLine === undefined ? undefined : { text: excerptProgram(commandLine), language: "bash" as const, truncated: false, spans: [] }),
        },
    };
};

// A restart the guardrails let through: the next boot is asked to resume what it cuts, and the log says who it stops and
// why nobody was asked. A resume ask that could not be written is said; the restart goes ahead either way.
const resumeAfter = async (
    services: Pick<Services, "logger">,
    guards: Pick<HostGuardDeps, "resumeAfterRestart">,
    restart: { readonly machine: string; readonly call: RestartCall; readonly stopping: readonly string[]; readonly source: string },
): Promise<void> => {
    const { machine, call, stopping, source } = restart;
    await guards.resumeAfterRestart(Date.now()).catch((err: Error) =>
        services.logger.warn({ err, machine }, "sandbox restart: the ask to resume the turns it cuts was not written, so they go by autoResumeOnRestart"),
    );
    services.logger.info(
        { machine, tool: call.tool, op: call.op, stopping },
        `sandbox restart: allowed without asking, ${source} (sandbox.restart); the turns it cuts resume after it`,
    );
};

/**
 * Holds an agent's restart of this sandbox for the owner while anything else is in flight in it, as the owner's
 * guardrails say; undefined forwards the call to the device, whose own switch still decides. Asked whoever started the
 * turn: an unattended one's card waits for the owner like any other's (2026-12-21: this gate alone refused there).
 */
export const judgeHostRestart = async (
    services: Pick<Services, "capabilities" | "guardrails" | "hosts" | "logger" | "sandboxSettings">,
    guards: HostGuardDeps,
    input: { readonly machine: string; readonly call: RestartCall; readonly conversationId: string | undefined },
    budgetMs: number = CALL_BUDGET_MS,
): Promise<HostGateRefusal | undefined> => {
    const arrivedAt = Date.now();
    const { conversationId, machine, call } = input;
    const asked = await askPerson(guards.asks, {
        gate: "restart",
        conversationId,
        onlyNamed: true,
        key: `${machine}\u0000${call.tool}\u0000${call.op}\u0000${call.commandLine ?? ""}`,
        words: {
            doing: `${call.tool} ${call.op} of this sandbox on "${machine}"`,
            ...opt("call", call.commandLine),
            notYet: "Nothing has run yet",
            again: "Make the same call now, with the same arguments.",
            declinedSo: "the sandbox was not restarted",
            another: "restart the sandbox another way",
        },
        // Other conversations' turns stop with it, so nothing standing in this conversation answers it, not even its
        // auto-approve mark.
        standing: "none",
        wait: { budgetMs, arrivedAt },
        // The owner's guardrail for `sandbox.restart` (docs/architecture/guardrails.md).
        rule: () => services.guardrails.rule("sandbox.restart"),
        judge: async () => {
            const stopping = guards.working(conversationId);
            if (stopping.length === 0) {
                return { run: true };
            }
            // What the device refuses without its "Manage sandboxes" switch, asked first for the reason the command gate asks
            // about its destructive one: a card here could only end in a yes followed by the device refusing anyway.
            if ((await deviceScopesOf(services, machine))?.sandboxes === "off") {
                return { refuse: switchedOff(machine, call) };
            }
            const { autoResumeOnRestart } = await services.sandboxSettings.get();
            return {
                ...questionOf({ machine, call, stopping, resumes: autoResumeOnRestart }),
                // Allowed, it goes ahead with no card, and the turns it cuts run again after it, whatever autoResumeOnRestart says.
                decided: async (how) => {
                    if (how === "allowed") {
                        await resumeAfter(services, guards, { machine, call, stopping, source: guardrailSourceWords(services.guardrails.rule("sandbox.restart")) });
                    }
                },
            };
        },
    });
    return asked.yes ? undefined : refusal(asked.text);
};
