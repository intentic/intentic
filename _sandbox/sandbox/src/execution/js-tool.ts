import { tmpdir } from "node:os";
import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { insideRel } from "@intentic/base/contained";
import { sdk } from "../engines/claude-sdk.js";
import { toolAnnotations } from "@intentic/sandbox-contract/peer-mcp-server";
import { z } from "zod";
import { JS_SERVER_NAME, JS_TOOL_NAME } from "../seams/js-tool-names.js";
import { resolveCommandSecrets, type SecretAccess } from "../secrets/secret-access.js";
import { handoffDirOf, type TurnPlacement } from "../conversations/worktrees/isolation.js";
import type { GuardOutcome } from "../guard/command-guard.js";
import { loadedTools, type ToolLoading } from "../engines/tool-loading.js";
import { JS_TIMEOUT_DEFAULT_S, JS_TIMEOUT_MAX_S, type JsExecutionPlan, type JsRunResult, runJs } from "./js-runtime.js";

// One tool, a peer of Bash, mounted by agent.ts from the request's own `jsExecution` field; the SDK server is only the
// wire. Planning lives in turn-plan, fencing in js-runtime, gated by the same command gate and secret exit Bash rides.

export interface JsToolDeps {
    readonly plan: JsExecutionPlan;
    // Where this turn's tree actually stands (conversations/isolation.ts); the runner enters or maps it, see placedPlan.
    readonly placement: TurnPlacement | undefined;
    // The turn's own signal: a script still running when the user stops the turn dies with it.
    readonly signal: AbortSignal;
    // Secret-reference resolution, when this sandbox stores any; absent, references pass through as literal text.
    readonly secrets?: SecretAccess;
    // The owner's command rules, asked about the script before it runs, where no hook sits in front of the tool to ask
    // (a runtime that reaches this server through the MCP door: daemon-servers.ts). Absent, the Claude loop's PreToolUse
    // gate already asked.
    readonly consult?: (code: string) => Promise<GuardOutcome>;
}

// What the run looked like, to a model that has to act on it: output first, status last, nothing wrapped in JSON to
// unwrap. An undefined exit code is a run that didn't end on its own; each road below says which.
export const formatJsResult = (result: JsRunResult, timeoutSeconds: number): string => {
    const parts = [...(result.stdout === "" ? [] : [result.stdout]), ...(result.stderr === "" ? [] : [`--- stderr ---\n${result.stderr}`])];
    const status = result.timedOut
        ? `killed: still running at the ${timeoutSeconds}s timeout`
        : result.exitCode === undefined
          ? `killed before exiting (turn stopped, output flooded, or the process could not start)`
          : `exit ${result.exitCode}`;
    return `${parts.length === 0 ? "(no output)" : parts.join("\n")}\n${status}`;
};

// A root as the description names it: the turn's own tree and the folders in it relative to it, the rest (tmp, the
// records) as they are. The description is a tool definition, and the tools open every request's cached prefix: with
// the checkout's path in it, each conversation not checked out at /work wrote its whole opening prompt to the cache
// afresh (2026-12-15, Harbor on a host without mount namespaces: about 19K tokens a conversation, read 0; at /work the
// same opening read 14K), and each refused attempt of a safety fallback paid it again.
const rootName = (root: string, plan: JsExecutionPlan): string => {
    if (plan.root === undefined) {
        return root;
    }
    const inside = insideRel(plan.root, root);
    if (inside === undefined) {
        return root;
    }
    return inside === "" ? "the workspace" : `the workspace's ${inside}/`;
};

const rootsNamed = (roots: readonly string[], plan: JsExecutionPlan): string => roots.map((root) => rootName(root, plan)).join(", ");

// Exported for the tests that pin its honesty: what a scoped plan promises must be what js-runtime enforces.
export const jsToolDescription = (plan: JsExecutionPlan): string =>
    `Run a JavaScript program in the workspace: the code execution mode, a peer of the shell. ` +
    `An ES module (top-level \`await\`) on Node 24, with \`fetch\`, every \`node:\` builtin and the workspace's own node_modules. ` +
    `${
        plan.readRoots.length === 0
            ? "This session's scripts have NO filesystem access. "
            : `Reads are allowed under ${rootsNamed(plan.readRoots, plan)}; ${
                  plan.writeRoots.length === 0
                      ? "nothing on disk may be changed: writes are refused by the runtime itself. "
                      : `writes under ${rootsNamed(plan.writeRoots, plan)}. `
              }`
    }${
        plan.allowSpawn
            ? "Starting other programs (child_process) works. "
            : "Starting other programs is refused by the runtime; this session has no shell. "
    }A \`{{secret:name}}\` reference in the script resolves on the way in. Answers stdout and stderr, tail-capped, with the exit status.`;

// `loading` says which tools ride every request (engines/tool-loading.ts); `run` does under either.
export const jsExecutionServer = (deps: JsToolDeps, loading?: ToolLoading): McpSdkServerConfigWithInstance =>
    sdk().createSdkMcpServer({
        name: JS_SERVER_NAME,
        // In the prompt, not behind tool search, under either loading (engines/tool-loading.ts): a mode the model must
        // go looking for gets replaced by its shell habit.
        ...loadedTools(
            JS_SERVER_NAME,
            [
                sdk().tool(
                    "run",
                    jsToolDescription(deps.plan),
                    {
                        code: z.string().describe("The ES module to run. Top-level await allowed; print what you need back."),
                        // Bounds are clamped in the handler, not refused here: a refused call costs the model a retry.
                        timeoutSeconds: z
                            .number()
                            .optional()
                            .describe(`Seconds before the run is killed. Default ${JS_TIMEOUT_DEFAULT_S}; clamped to 1..${JS_TIMEOUT_MAX_S}.`),
                    },
                    async (args) => ({ content: [{ type: "text" as const, text: await runJsTool(deps, args) }] }),
                    // A script can delete what it may write, and send anything it can reach.
                    { annotations: toolAnnotations("destructive") },
                ),
            ],
            loading,
        ),
    });

// The handler itself, what a `run` call does once the SDK delivers it; the piece the tests drive (the server wrapper
// above is only registration).
export const runJsTool = async (deps: JsToolDeps, args: { code: string; timeoutSeconds?: number | undefined }): Promise<string> => {
    const asked = args.timeoutSeconds;
    const timeoutSeconds =
        asked === undefined || !Number.isFinite(asked) ? JS_TIMEOUT_DEFAULT_S : Math.min(Math.max(1, Math.round(asked)), JS_TIMEOUT_MAX_S);
    // The secret exit lives in the handler, not a hook: Bash must compose its resolution inside the tmux rewrite since
    // two hooks order themselves, but a JS run has only this one pipeline, after the command gate has read the script.
    if (deps.consult !== undefined) {
        const verdict = await deps.consult(args.code);
        if (!verdict.allow) {
            return verdict.reason;
        }
    }
    let code = args.code;
    if (deps.secrets !== undefined) {
        const resolved = await resolveCommandSecrets(args.code, deps.secrets, "code", JS_TOOL_NAME, handoffDirOf(deps.placement?.anchor) ?? tmpdir());
        if ("refusal" in resolved) {
            return resolved.refusal;
        }
        code = resolved.command;
    }
    const result = await runJs(deps.plan, code, {
        timeoutMs: timeoutSeconds * 1000,
        signal: deps.signal,
        placement: deps.placement,
    });
    return formatJsResult(result, timeoutSeconds);
};
