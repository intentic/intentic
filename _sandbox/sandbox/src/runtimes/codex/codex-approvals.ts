import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { PermissionMode } from "@intentic/sandbox-contract/schemas/agent";
import type { Approval, CallAsk, Person } from "../../agent/person/person.js";
import type { CommandGuard } from "../../guard/command-guard.js";
import { answerVendorAsk, type VendorAnswer, yielding } from "../decorators/vendor-ask.js";
import type { CodexEvent, CodexFileChange } from "./codex-app-server.js";
import type { CodexGateRecord } from "./codex-hooks.js";

// How a Codex turn answers the approvals app-server raises, by the permission mode the turn was sent in. Every turn runs
// under approvalPolicy "untrusted" (the command gate always enforces), so Codex asks about every patch and every command
// off its own known-safe list. The turn's own PreToolUse hook has already put each call to the gate (codex-hooks.ts), so
// on the turn's own thread a request is answered from that record: a call the gate allowed is not asked about again, and
// one the gate never answered (its hook failed, and Codex ran on regardless) is refused. A subagent's thread has no
// connected gate (Codex leaves its MCP servers unconnected, so its hooks fail), so its requests are judged here as they
// always were, and its known-safe commands run unseen.
// - ask: `default` mode, the one that asks a person (agent/person/person.ts). Each command the gate lets through, each
//   patch and each widening of the sandbox is put to them.
// - auto: every other mode. The gate still judges commands; patches and permissions are granted, the container being
//   the isolation boundary.
// - plan: a planning phase. It runs read-only, so a patch is declined and a permission request keeps its network half
//   only; commands answer to the gate as ever.
export type CodexPosture = "ask" | "auto" | "plan";

export const codexPosture = (mode: PermissionMode | undefined, planning: boolean): CodexPosture => {
    if (planning) {
        return "plan";
    }
    return mode === "default" ? "ask" : "auto";
};

// What the turn's hooks recorded for the call an approval is about: absent where no hooks run (a test, a bench run), a
// lookup by Codex's item id where they do.
export type HookRecords = ((id: string) => CodexGateRecord | undefined) | undefined;

// The gate's answer to this request's call from the hook, or undefined when it must be judged here (no hooks, or a
// subagent's thread). A call the hooks never answered reads as refused: that hook failed open.
const hookedVerdict = (records: HookRecords, request: { readonly item_id?: string; readonly subagent?: true }): VendorAnswer | undefined => {
    if (records === undefined || request.subagent === true) {
        return undefined;
    }
    const record = request.item_id === undefined ? undefined : records(request.item_id);
    return record?.allowed === true
        ? { allow: true, lasting: false, asked: record.asked }
        : { allow: false, reason: "the policy gate never answered this call" };
};

// Codex's reply to an approval is a yes, a yes for the thread, or a no: what the person wrote beside a no has no field.
const approved = (person: Person, ask: CallAsk): AsyncGenerator<AgentEvent, Approval> => yielding((push) => person.approve({ ...ask, wordless: true }, { push }));

const UNGATED: VendorAnswer = { allow: true, lasting: false, asked: false };

// A command: the gate first, at every posture, since the owner's rules hold whatever the mode; then, in `ask`, the
// person, unless the gate's own card already put this very command to them. A refusal declines rather than cancels,
// since Codex's `cancel` interrupts the whole turn and a refused command should just make the agent try something else.
export async function* answerCommand(
    request: Extract<CodexEvent, { type: "command_approval.requested" }>,
    posture: CodexPosture,
    gate: CommandGuard | undefined,
    person: Person,
    records?: HookRecords,
): AsyncGenerator<AgentEvent> {
    // Codex's reply has room for a yes or a no only, so an allowed install's note reaches the chat as its notice alone.
    const judged =
        hookedVerdict(records, request) ??
        (gate === undefined
            ? UNGATED
            : yield* yielding((push) => answerVendorAsk({ gate, push }, { tool: "Bash", program: request.command, cwd: request.cwd, canRefuse: true })));
    if (!judged.allow || posture !== "ask" || judged.asked) {
        request.respond(judged.allow);
        return;
    }
    const answer = yield* approved(person, {
        toolName: "Bash",
        displayName: "Run command",
        title: "Run this command?",
        reason: request.reason,
        program: { text: request.command, language: "bash" },
    });
    request.respond(answer.allow, answer.allow && answer.always);
}

// A patch, put to the person by the files it touches; Codex named them on the item that opened before the request.
export async function* answerFileChange(
    request: Extract<CodexEvent, { type: "file_change_approval.requested" }>,
    posture: CodexPosture,
    changes: readonly CodexFileChange[] | undefined,
    person: Person,
    records?: HookRecords,
): AsyncGenerator<AgentEvent> {
    // A patch the gate never saw is refused, whatever the posture: its hook failed open.
    if (hookedVerdict(records, request)?.allow === false) {
        request.respond(false);
        return;
    }
    if (posture !== "ask") {
        request.respond(posture === "auto");
        return;
    }
    const files = (changes ?? []).map((change) => change.path);
    const answer = yield* approved(person, {
        toolName: "Edit",
        displayName: "Edit files",
        title: files.length === 0 ? "Apply this patch?" : `Apply this patch to ${files.join(", ")}?`,
        reason: request.reason,
        path: files.length === 1 ? files[0] : undefined,
    });
    request.respond(answer.allow, answer.allow && answer.always);
}

// A widening of the sandbox: the network or filesystem reach a command needs beyond the turn's sandbox policy.
export async function* answerPermissions(
    request: Extract<CodexEvent, { type: "permissions_approval.requested" }>,
    posture: CodexPosture,
    person: Person,
): AsyncGenerator<AgentEvent> {
    if (posture !== "ask") {
        request.respond(posture === "auto" ? "all" : "network");
        return;
    }
    const answer = yield* approved(person, {
        toolName: "Sandbox",
        displayName: "Widen the sandbox",
        title: request.writes ? "Let Codex write outside its sandbox for this turn?" : "Let Codex reach the network for this turn?",
        reason: request.reason,
    });
    request.respond(answer.allow ? "all" : "none");
}
