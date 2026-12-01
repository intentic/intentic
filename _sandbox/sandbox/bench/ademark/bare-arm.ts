import { type Arm, type ArmInput, EFFORT, envArgs, MODEL, type TurnResult } from "./arms.js";
import { PROXY_ENV } from "./capture.js";
import { docker, dockerOk, exec, execWithInput, remove } from "../docker.js";
import { NETWORK } from "./network.js";
import { sleep } from "@intentic/base/async";

// Claude Code alone, interactive in tmux: ADEMark's control is interactive Claude Code, whose system prompt is not `-p`'s.
// It runs as an ordinary user because Claude Code refuses --dangerously-skip-permissions as root, as ADEMark runs it in a
// macOS user of its own.

const HOME = "/home/node";
// Onboarding, the folder trust prompt and the bypass-permissions warning already answered, as in ADEMark's clean
// agent-config snapshot: none of them sends a model request, and a first-run screen would swallow the prompt.
const CLAUDE_JSON = JSON.stringify({
    hasCompletedOnboarding: true,
    bypassPermissionsModeAccepted: true,
    theme: "dark",
    projects: { "/arena": { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } },
});

interface SessionState {
    // The newest main session log ends on an assistant message that stopped with end_turn.
    readonly endTurn: boolean;
    // When any session log, subagents' included, was last written (epoch ms).
    readonly changedAt: number;
    readonly answer: string | undefined;
}

// Read inside the container, where the logs are: Claude Code writes one JSONL per session under ~/.claude/projects.
const SESSION_STATE = `
const fs = require("fs"), path = require("path");
const files = [];
const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith(".jsonl")) files.push(p); } };
if (fs.existsSync("${HOME}/.claude/projects")) walk("${HOME}/.claude/projects");
const changedAt = Math.max(0, ...files.map((f) => fs.statSync(f).mtimeMs));
const main = files.filter((f) => !f.includes("/subagents/")).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
let endTurn = false, answer;
if (main) {
  // The last line may be half written while the CLI appends it; only whole JSON lines are records.
  const records = fs.readFileSync(main, "utf8").split("\\n").filter((l) => l.startsWith("{") && l.endsWith("}")).map((l) => JSON.parse(l));
  const last = records.filter((r) => r.type === "assistant").at(-1);
  endTurn = last?.message?.stop_reason === "end_turn";
  answer = (last?.message?.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\\n") || undefined;
}
process.stdout.write(JSON.stringify({ endTurn, changedAt, answer }));`;

export const bareArm = (input: ArmInput & { readonly version: string }): Arm => {
    const container = `ademark-bare-${input.version}`;
    const tmux = (args: readonly string[]): Promise<string> => exec(container, ["tmux", ...args], { user: "node" });
    const sessionState = async (): Promise<SessionState> => JSON.parse(await exec(container, ["node", "-e", SESSION_STATE], { user: "node" }));
    return {
        name: `bare-cli-${input.version}`,
        version: async () => (await exec(container, ["claude", "--version"], { user: "node" })).trim(),
        start: async () => {
            await remove(container);
            const image = `ademark-bare-cli:${input.version}`;
            await docker(["build", "-q", "--build-arg", `CLAUDE_CODE_VERSION=${input.version}`, "-t", image, "-f", `${import.meta.dirname}/bare-cli.Dockerfile`, import.meta.dirname]);
            const env = { CLAUDE_CODE_OAUTH_TOKEN: input.token, ...PROXY_ENV, NODE_EXTRA_CA_CERTS: `${HOME}/ademark-mitm.crt` };
            await docker(["create", "--name", container, "--network", NETWORK, "--init", "-u", "node", "-w", "/arena", ...envArgs(env), image]);
            await docker(["cp", input.caPath, `${container}:${HOME}/ademark-mitm.crt`]);
            await docker(["cp", `${input.arena}/.`, `${container}:/arena/`]);
            await docker(["start", container]);
            await execWithInput(container, ["sh", "-c", `cat > ${HOME}/.claude.json`], CLAUDE_JSON, "0");
            await exec(container, ["chown", "-R", "node:node", "/arena", HOME], { user: "0" });
        },
        send: async (prompt, { capMs, quietMs }): Promise<TurnResult> => {
            const started = Date.now();
            // A new thread is a new `claude` process, as ADEMark opens a new terminal tab for one.
            await dockerOk(["exec", "-u", "node", container, "tmux", "kill-server"]);
            await tmux(["new-session", "-d", "-s", "bench", "-x", "200", "-y", "50", "-c", "/arena", `claude --model ${MODEL} --effort ${EFFORT} --dangerously-skip-permissions`]);
            for (let attempt = 0; attempt < 60; attempt += 1) {
                // allow(silent-catch): the tmux server may not be up yet in the first half second; the loop retries.
                if ((await tmux(["capture-pane", "-p", "-t", "bench"]).catch(() => "")).includes("bypass permissions on")) {
                    break;
                }
                await sleep(500);
            }
            // Pasted as a bracketed paste, so the C1 prompt's newlines stay inside the message, then Enter.
            await execWithInput(container, ["tmux", "load-buffer", "-"], prompt, "node");
            await tmux(["paste-buffer", "-p", "-t", "bench"]);
            await sleep(500);
            await tmux(["send-keys", "-t", "bench", "Enter"]);
            let state: SessionState = { endTurn: false, changedAt: 0, answer: undefined };
            while (Date.now() - started < capMs) {
                await sleep(2000);
                // allow(silent-catch): a log mid-write can fail one read; the previous state stands until the next poll.
                state = await sessionState().catch(() => state);
                // ADEMark's waitDone: the end of turn in the session log, then no log written for `quietMs`.
                if (state.endTurn && Date.now() - state.changedAt >= quietMs) {
                    return { done: true, answer: state.answer, wallMs: Date.now() - started };
                }
            }
            return { done: false, answer: state.answer, wallMs: Date.now() - started };
        },
        exportMain: async (dest) => {
            await docker(["cp", `${container}:/arena/.`, dest]);
        },
        stop: () => remove(container),
    };
};
