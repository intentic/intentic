import { randomUUID } from "node:crypto";
import { readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { errorMessage, undefinedIfMissing } from "@intentic/base/errors";
import { HISTORY_ROOT, WORKSPACE_ROOT } from "@intentic/constants";
import { type Arm, type ArmInput, EFFORT, envArgs, MODEL, type SendOptions, type TurnResult } from "./arms.js";
import { PROXY_ENV } from "./capture.js";
import { overlayDev } from "./dev-overlay.js";
import type { Json } from "./score.js";
import { docker, dockerOk, exec, execLines, NETWORK, remove } from "./docker.js";
import { sleep } from "@intentic/base/async";

// The sandbox image as shipped (no account, no skills or devices added), driven through the daemon's own POST /agent and
// /agent/attach, the door the editor uses, with the body the editor sends for a new chat.

const INTENTIC = "ademark-intentic";
const DAEMON = "http://127.0.0.1:8787";
const CA_PATH = "/usr/local/share/ca-certificates/ademark-mitm.crt";
// The canonical run's volumes (sandbox-run): /work and /history on a real filesystem, not the container's overlay root,
// which is what lets each turn's checkout be mounted at /work. Fresh per run, removed with the container.
const VOLUMES = { "ademark-work": WORKSPACE_ROOT, "ademark-history": HISTORY_ROOT, "ademark-docker": "/var/lib/docker" } as const;
// The states in which a conversation, or a child it started, still has work under way.
const BUSY = new Set(["running", "stopping", "resuming", "landing"]);

interface AgentSummary {
    readonly id: string;
    readonly status: string;
    readonly awaitingWake?: boolean;
}

// A JSON body for one of the daemon's routes: plain strings and flags is all the bench sends.
type RouteBody = Readonly<Record<string, string | boolean>>;

const daemon = async (method: "GET" | "POST", path: string, body?: RouteBody): Promise<string> =>
    exec(INTENTIC, ["curl", "-sf", "-X", method, `${DAEMON}${path}`, "-H", "content-type: application/json", ...(body === undefined ? [] : ["-d", JSON.stringify(body)])]);

const fleet = async (): Promise<AgentSummary[]> => {
    const parsed: { agents?: AgentSummary[] } = JSON.parse(await daemon("GET", "/agents"));
    return parsed.agents ?? [];
};

// The assistant text a frame of the attach stream carries, if any: a patched row, or the transcript an attach opens with.
const assistantText = (frame: string): string | undefined => {
    const parsed: { kind?: string; patch?: { row?: { role?: string; text?: string } }; rows?: { role?: string; text?: string }[] } = JSON.parse(frame);
    if (parsed.kind === "patch" && parsed.patch?.row?.role === "assistant") {
        return parsed.patch.row.text;
    }
    return parsed.rows?.findLast((row) => row.role === "assistant")?.text;
};

// Follows a conversation's attach stream until `until` matches a frame or the deadline, keeping the last assistant text.
const attach = async (conversationId: string, until: (frame: string) => boolean, timeoutMs: number): Promise<{ ended: boolean; answer: string | undefined }> => {
    let answer: string | undefined;
    const body = JSON.stringify({ conversationId });
    const how = await execLines(
        INTENTIC,
        ["curl", "-sN", "-X", "POST", `${DAEMON}/agent/attach`, "-H", "content-type: application/json", "-H", "accept: text/event-stream", "-d", body],
        (line) => {
            if (!line.startsWith("data: ")) {
                return false;
            }
            const frame = line.slice("data: ".length);
            answer = assistantText(frame) ?? answer;
            return until(frame);
        },
        timeoutMs,
    );
    return { ended: how !== "timeout", answer };
};

// A turn's end is not the work's: children it spawned keep going and wake it again. Settled once nothing in the fleet is
// busy or waiting on a child for `quietMs` in a row.
const settle = async (deadline: number, quietMs: number): Promise<boolean> => {
    let quietSince = Date.now();
    while (Date.now() < deadline) {
        // allow(silent-catch): one missed poll of a busy daemon is retried two seconds on; the cap bounds the wait.
        const agents = await fleet().catch((): AgentSummary[] => []);
        if (agents.some((agent) => BUSY.has(agent.status) || agent.awaitingWake === true)) {
            quietSince = Date.now();
        } else if (Date.now() - quietSince >= quietMs) {
            return true;
        }
        await sleep(2000);
    }
    return false;
};

const dropVolumes = async (): Promise<void> => {
    for (const volume of Object.keys(VOLUMES)) {
        await dockerOk(["volume", "rm", "-f", volume]);
    }
};

// A sandbox setting the run pins, e.g. an experiment's holdout (`toolHotSetHoldout: 0` puts every conversation in its arm).
export type SettingValue = string | number | boolean;

// The arm's input: the image, optionally a dev snapshot (dev-overlay.ts) whose dists replace the image's own, and the
// settings to pin before the first turn.
type IntenticInput = ArmInput & {
    readonly image: string;
    readonly dev?: string | undefined;
    readonly settings?: Readonly<Record<string, SettingValue>> | undefined;
};

// POST /settings writes the settings whole, so the current ones are read, the pinned keys laid over, and all written back.
const pinSettings = async (settings: Readonly<Record<string, SettingValue>>): Promise<void> => {
    const current: Readonly<Record<string, Json>> = JSON.parse(await exec(INTENTIC, ["curl", "-sf", `${DAEMON}/settings`]));
    const body = JSON.stringify({ ...current, ...settings });
    await exec(INTENTIC, ["curl", "-sf", "-X", "POST", `${DAEMON}/settings`, "-H", "content-type: application/json", "-d", body]);
};

const boot = async (input: IntenticInput): Promise<void> => {
    await remove(INTENTIC);
    await dropVolumes();
    // The canonical run's capabilities and volumes (sandbox-run): a throwaway box, otherwise as `ic` starts one.
    const env = { SANDBOX_NAME: INTENTIC, CLAUDE_CODE_OAUTH_TOKEN: input.token, ...PROXY_ENV, NODE_USE_ENV_PROXY: "1", NODE_EXTRA_CA_CERTS: CA_PATH };
    const volumes = Object.entries(VOLUMES).flatMap(([volume, path]) => ["-v", `${volume}:${path}`]);
    await docker(["create", "--name", INTENTIC, "--network", NETWORK, "--init", "--memory", "7g", "--cap-add=SYS_ADMIN", "--cap-add=SYS_PTRACE", ...volumes, ...envArgs(env), input.image]);
    await docker(["cp", input.caPath, `${INTENTIC}:${CA_PATH}`]);
    if (input.dev !== undefined) {
        await overlayDev(INTENTIC, input.dev);
    }
    // The arena as the workspace root, the way a folder opened in the desktop app is: a repository deeper in keeps its
    // AGENTS.md to itself, which would measure where we put the arena rather than the product.
    await docker(["cp", `${input.arena}/.`, `${INTENTIC}:${WORKSPACE_ROOT}/`]);
    await docker(["start", INTENTIC]);
    for (let attempt = 0; attempt < 240; attempt += 1) {
        // allow(silent-catch): the daemon refuses connections until it listens; the loop's own deadline is the failure.
        if ((await daemon("GET", "/health").catch(() => "")).includes('"ready":true')) {
            if (input.settings !== undefined) {
                await pinSettings(input.settings);
            }
            return;
        }
        await sleep(1000);
    }
    throw new Error("the Intentic daemon never reported ready");
};

const sendTurn = async (conversationId: string, prompt: string, { capMs, quietMs }: SendOptions): Promise<TurnResult> => {
    const started = Date.now();
    // The body messageRequestBody composes for a new chat: a new conversation, isolated (a sandbox's default), the pinned
    // model and effort, and bypassPermissions for ADEMark's full access.
    await daemon("POST", "/agent", { messageId: randomUUID(), prompt, agent: "claude", conversationId, isolated: true, model: MODEL, effort: EFFORT, permissionMode: "bypassPermissions" });
    const first = await attach(conversationId, (frame) => frame.includes('"kind":"end"'), capMs);
    const settled = await settle(started + capMs, quietMs);
    // The conversation's last assistant words, read whole from its transcript once everything has settled.
    const last = await attach(conversationId, (frame) => frame.includes('"kind":"attached"') || frame.includes('"kind":"end"'), 30_000);
    return { done: first.ended && settled, answer: last.answer ?? first.answer, wallMs: Date.now() - started };
};

export const intenticArm = (input: IntenticInput): Arm => {
    let turn = 0;
    return {
        name: "intentic",
        version: async () => {
            const digest = (await docker(["image", "inspect", input.image, "--format", "{{index .RepoDigests 0}}"])).trim();
            return input.dev === undefined ? digest : `${digest} + dev dists from ${input.dev}`;
        },
        start: () => boot(input),
        send: (prompt, options) => {
            turn += 1;
            return sendTurn(`ademark-${Date.now().toString(36)}-${turn}`, prompt, options);
        },
        exportMain: async (dest) => {
            // A conversation's work reaches main when a person presses Land; the bench presses it for every conversation
            // that has work waiting, the click a user would make.
            for (const agent of await fleet()) {
                if (agent.status === "ready" || agent.status === "idle") {
                    // A refused land (nothing to merge, a conflict) is reported and the grade shows what main holds.
                    await daemon("POST", `/agents/${agent.id}/land`, { id: agent.id }).catch((error) => {
                        process.stderr.write(`land ${agent.id} refused: ${errorMessage(error)}\n`);
                    });
                }
            }
            await sleep(5000);
            await docker(["cp", `${INTENTIC}:${WORKSPACE_ROOT}/.`, dest]);
            // On a volume /work/.git is the git dir itself. Where the daemon keeps it elsewhere it is a `gitdir:` pointer
            // (no core.worktree set), and the real one replaces it, so the copy is an ordinary checkout the grader can
            // diff against arena-v1.
            const pointerFile = (await stat(join(dest, ".git")).catch(undefinedIfMissing))?.isFile() === true;
            const pointer = pointerFile ? /^gitdir: (.+)$/m.exec(await readFile(join(dest, ".git"), "utf8"))?.[1]?.trim() : undefined;
            if (pointer !== undefined) {
                await rm(join(dest, ".git"), { force: true });
                await docker(["cp", `${INTENTIC}:${pointer}/.`, join(dest, ".git")]);
            }
        },
        stop: async () => {
            await remove(INTENTIC);
            await dropVolumes();
        },
    };
};
