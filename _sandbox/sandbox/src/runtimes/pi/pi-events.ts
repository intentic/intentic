import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { ToolCallContent } from "@intentic/sandbox-contract/events/requests";
import { displayNameOf } from "@intentic/agent-context/tool-calls";
import { diffContent, resultText, workspacePath } from "../../sessions/vocabulary/tool-calls.js";
import { toolCard, type TurnCapture, usageTotals, type VendorEventMapper } from "../decorators/vendor-events.js";
import { createThinkFilter, type ThinkSplit } from "./pi-think.js";

// Pure mapping of Pi RPC events onto AgentEvent frames (the opencode-agent streamTurn shape, rebuilt for a pull-per-event
// transport); events with no UI mapping are dropped. Stateful where the protocol is: tool args arrive on
// tool_execution_start and the diff is derived at _end, so the mapper keeps them; usage sums across assistant messages
// into one frame at settle.

const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const num = (value: unknown): number => (typeof value === "number" ? value : 0);

// Structured diffs from a Pi edit/write input, in Pi's own argument spelling (`edit`: {path, edits: [{oldText,
// newText}]}, `write`: {path, content}); the shared editDiffContent only reads the Claude/OpenCode spellings.
// Unrecognized shapes degrade to undefined, never throw.
const piEditDiffs = (name: string, args: unknown, cwd: string): ToolCallContent[] | undefined => {
    if (typeof args !== "object" || args === null) {
        return undefined;
    }
    const record = args as Record<string, unknown>;
    const rawPath = record["path"];
    if (typeof rawPath !== "string") {
        return undefined;
    }
    const path = workspacePath(rawPath, cwd) ?? rawPath;
    if (name === "Edit") {
        const edits = record["edits"];
        if (!Array.isArray(edits)) {
            return undefined;
        }
        const hunks = edits.flatMap((entry): ToolCallContent[] => {
            const edit = entry as Record<string, unknown>;
            const oldText = edit["oldText"];
            const newText = edit["newText"];
            return typeof oldText === "string" && typeof newText === "string" ? [diffContent(path, oldText, newText)] : [];
        });
        return hunks.length > 0 ? hunks : undefined;
    }
    if (name === "Write") {
        const content = record["content"];
        return typeof content === "string" ? [diffContent(path, undefined, content)] : undefined;
    }
    return undefined;
};

// The provider's sentence, as Pi's own client passes it on; read where every runtime's is (codedFailure).
const failureFrame = (message: string): AgentEvent => ({ kind: "error", message });

// The assistant's prose as frames: streamed, or accumulated into the capture while a plan phase holds text back (that
// text is the plan), with leaked reasoning streamed as thinking where `thinkTags` asks for it (pi-think.ts).
const createProse = (capture: TurnCapture, holdText: boolean, thinkTags: boolean) => {
    const think = thinkTags ? createThinkFilter() : undefined;
    const frames = ({ text, thinking }: ThinkSplit): AgentEvent[] => {
        const said: AgentEvent[] = thinking === "" ? [] : [{ kind: "thinking", text: thinking }];
        if (text === "") {
            return said;
        }
        if (holdText) {
            capture.planText = (capture.planText ?? "") + text;
            return said;
        }
        return [...said, { kind: "delta", text }];
    };
    return {
        delta: (text: string): AgentEvent[] => (text === "" ? [] : frames(think === undefined ? { text, thinking: "" } : think.push(text))),
        // The prose block is finished, the client retires its bubble here (see the contract's text_end note). Meaningless
        // while a plan phase is holding text back.
        end: (): AgentEvent[] => {
            const rest = think === undefined ? [] : frames(think.flush());
            return holdText ? rest : [...rest, { kind: "text_end" }];
        },
    };
};

// `holdText` ⇒ plan phase: the assistant's text is accumulated into the capture instead of streamed, since that text is
// the plan. `thinkTags` ⇒ a turn whose output is repaired in full (pi-output.ts): reasoning a server left in the prose,
// in think tags opening a text block, streams as thinking.
export const createPiEventMapper = (cwd: string, holdText = false, thinkTags = false): VendorEventMapper<Record<string, unknown>> => {
    // toolCallId → its (display) name and args from tool_execution_start, read back when the result lands.
    const calls = new Map<string, { name: string; args: unknown }>();
    const totals = usageTotals();
    const capture: TurnCapture = {};
    const prose = createProse(capture, holdText, thinkTags);

    const map = (event: Record<string, unknown>): AgentEvent[] => {
        switch (event["type"]) {
            case "message_update": {
                const delta = event["assistantMessageEvent"] as Record<string, unknown> | undefined;
                switch (delta?.["type"]) {
                    case "text_delta":
                        return prose.delta(str(delta["delta"]) ?? "");
                    case "text_end":
                        return prose.end();
                    case "thinking_delta": {
                        const text = str(delta["delta"]) ?? "";
                        return text === "" ? [] : [{ kind: "thinking", text }];
                    }
                    // toolcall_* deltas are argument streaming, the card renders from tool_execution_start.
                    default:
                        return [];
                }
            }
            case "message_end": {
                const message = event["message"] as Record<string, unknown> | undefined;
                if (message?.["role"] !== "assistant") {
                    return [];
                }
                const usage = message["usage"] as Record<string, unknown> | undefined;
                if (usage !== undefined) {
                    totals.add({
                        inputTokens: num(usage["input"]),
                        outputTokens: num(usage["output"]),
                        cacheReadTokens: num(usage["cacheRead"]),
                        cacheCreationTokens: num(usage["cacheWrite"]),
                        costUsd: num((usage["cost"] as Record<string, unknown> | undefined)?.["total"]),
                    });
                }
                if (message["stopReason"] === "error") {
                    capture.errored = true;
                    return [failureFrame(str(message["errorMessage"]) ?? "The model call failed.")];
                }
                return [];
            }
            case "tool_execution_start": {
                const id = str(event["toolCallId"]);
                if (id === undefined) {
                    return [];
                }
                const raw = str(event["toolName"]) ?? "tool";
                const args = event["args"];
                calls.set(id, { name: displayNameOf(raw), args });
                return [toolCard({ id, name: raw, input: args, cwd })];
            }
            case "tool_execution_update": {
                const id = str(event["toolCallId"]);
                if (id === undefined) {
                    return [];
                }
                // partialResult carries the accumulated output (snapshot semantics), matching the frame's
                // content-replace contract.
                const partial = resultText((event["partialResult"] as Record<string, unknown> | undefined)?.["content"]);
                return partial === "" ? [] : [{ kind: "tool_call_update", id, content: [{ type: "text", text: partial }] }];
            }
            case "tool_execution_end": {
                const id = str(event["toolCallId"]);
                if (id === undefined) {
                    return [];
                }
                const known = calls.get(id);
                const name = known?.name ?? displayNameOf(str(event["toolName"]) ?? "tool");
                const failed = event["isError"] === true;
                const output = resultText((event["result"] as Record<string, unknown> | undefined)?.["content"]);
                // An edit/write completion derives its diff from the (final) input, the authoritative content;
                // otherwise the tool's own text output (or error) is what the card shows.
                const diffs = failed ? undefined : piEditDiffs(name, known?.args, cwd);
                const content: ToolCallContent[] = diffs ?? [{ type: "text", text: output }];
                if (known === undefined) {
                    // A call first seen at its end (the start was missed) arrives as one whole tool_call; its args are
                    // gone with the start event, so the card is name + output alone.
                    return [toolCard({ id, name, status: failed ? "failed" : "completed", content })];
                }
                return [{ kind: "tool_call_update", id, status: failed ? "failed" : "completed", content }];
            }
            case "auto_retry_start": {
                // Pi is riding out a transient provider error inside the turn; the wait must be visible, with its own
                // next-attempt clock (the provider_retry frame's whole reason to exist).
                const delayMs = num(event["delayMs"]);
                return [
                    {
                        kind: "provider_retry",
                        attempt: num(event["attempt"]),
                        maxAttempts: num(event["maxAttempts"]),
                        ...(delayMs > 0 ? { nextAttemptAt: Date.now() + delayMs } : {}),
                    },
                ];
            }
            case "auto_retry_end": {
                if (event["success"] === true) {
                    return [];
                }
                capture.errored = true;
                // Pi rode the provider's errors out until its retries ran out; the last of them says why.
                return [failureFrame(str(event["finalError"]) ?? "The provider kept failing and Pi gave up retrying.")];
            }
            case "compaction_end": {
                const result = event["result"] as Record<string, unknown> | null | undefined;
                if (result === undefined || result === null) {
                    return []; // Aborted or failed compaction: nothing the transcript needs to say.
                }
                return [
                    {
                        kind: "compact",
                        trigger: str(event["reason"]) ?? "auto",
                        preTokens: num(result["tokensBefore"]),
                        postTokens: num(result["estimatedTokensAfter"]),
                    },
                ];
            }
            // agent_start/agent_end/turn_start/turn_end/message_start bracket what's already covered above;
            // queue_update mirrors our own steering queue; bash_execution_update follows a direct `bash` command this
            // adapter never sends; extension UI is answered in pi-agent, not rendered.
            default:
                return [];
        }
    };

    return {
        map,
        usage: totals.frame,
        capture: () => capture,
    };
};
