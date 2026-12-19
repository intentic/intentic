import { randomUUID } from "node:crypto";
import { HISTORY_ROOT, WORKSPACE_ROOT } from "@intentic/constants";
import { sleep } from "@intentic/base/async";
import { EXPERIMENTS, holdoutOf, HOLDOUTS_ENV, holdoutOverrides } from "../src/agent/run/decide/experiments.js";
import { opt } from "../src/opt.js";
import { envArgs } from "./ademark/arms.js";
import { overlayDev } from "./ademark/dev-overlay.js";
import type { Json } from "./ademark/score.js";
import { docker, dockerOk, exec, execLines, remove } from "./docker.js";

// A throwaway Intentic box: a container from the sandbox image as shipped (no account, no skills or devices added),
// driven through the daemon's own POST /agent and /agent/attach, the door the editor uses, with the body the editor sends
// for a new chat. The ADEMark arm (ademark/intentic-arm.ts) and the Harbor agent (harbor/intentic-turn.ts) both run one.

const DAEMON = "http://127.0.0.1:8787";
// The states in which a conversation, or a child it started, still has work under way.
const BUSY = new Set(["running", "stopping", "resuming", "landing"]);

export interface AgentSummary {
    readonly id: string;
    readonly status: string;
    readonly awaitingWake?: boolean;
    // What it has cost so far; a subagent's spend is its own, so the fleet's sum is the whole run's.
    readonly costUsd?: number;
    readonly inputTokens?: number;
    readonly outputTokens?: number;
    readonly cacheReadTokens?: number;
    readonly cacheCreationTokens?: number;
    // Why its last turn ended, when it failed: `safeguard-flagged` is a turn the provider's safety classifier held.
    readonly failureCode?: string;
}

// A JSON body for one of the daemon's routes: plain strings and flags is all a bench sends.
type RouteBody = Readonly<Record<string, string | boolean>>;

// A sandbox setting a run pins (`systemPromptMode=claude`), or an experiment's holdout (`toolHotSetHoldout=1` holds every
// conversation out of it; splitSettings carries it to the daemon as an environment variable, since it is no setting).
export type SettingValue = string | number | boolean;

/** `key=value` pairs as a bench's `--settings` names them; a value that reads as JSON (a number, true, false) is taken as
 *  that, anything else as text. Undefined for none. */
export const settingsOf = (pairs: readonly string[]): Record<string, SettingValue> | undefined => {
    if (pairs.length === 0) {
        return undefined;
    }
    const parsed = (text: string): SettingValue => (/^(true|false|-?\d+(\.\d+)?)$/.test(text) ? JSON.parse(text) : text);
    return Object.fromEntries(
        pairs.map((pair) => {
            const at = pair.indexOf("=");
            if (at <= 0) {
                throw new Error(`a setting is key=value, not ${pair}`);
            }
            return [pair.slice(0, at), parsed(pair.slice(at + 1))];
        }),
    );
};

export interface BoxOptions {
    readonly name: string;
    readonly image: string;
    readonly token: string;
    // The fresh volumes for /work, /history and /var/lib/docker are `<volumePrefix>-work` and so on.
    readonly volumePrefix: string;
    readonly network?: string | undefined;
    readonly env?: Readonly<Record<string, string>> | undefined;
    // `docker run -v` specs, for paths on the engine's own machine (a bench's /tmp; never this checkout's /work).
    readonly mounts?: readonly string[] | undefined;
    // Files copied into the created container before it starts: a CA certificate, a command for the agent's PATH.
    readonly files?: readonly { readonly from: string; readonly to: string }[] | undefined;
    // A dev snapshot (ademark/dev-overlay.ts) whose dists replace the image's own.
    readonly dev?: string | undefined;
    // Laid over the box's settings. A `<experiment>Holdout` key is no setting: it is the share of conversations held out
    // of that experiment (splitSettings), which a bench measuring one names here.
    readonly settings?: Readonly<Record<string, SettingValue>> | undefined;
    // A folder copied in as the workspace root, the way a folder opened in the desktop app is.
    readonly workspace?: string | undefined;
}

export interface TurnOptions {
    readonly model: string;
    readonly effort: string;
    // Nobody is watching (AgentTurn.unattended): a bench run, like a headless CLI's, has no person to answer a card.
    readonly unattended?: boolean;
    // A safety stop goes on with the CLI's fallback model rather than holding for a person (AgentTurn.safeguardFallback).
    readonly safeguardFallback?: boolean;
    readonly capMs: number;
    // How long nothing in the fleet may move after the turn ends before it counts as done.
    readonly quietMs: number;
}

export interface BoxTurn {
    // The turn ended and every child it started settled before the cap.
    readonly done: boolean;
    // The conversation's last assistant text.
    readonly answer: string | undefined;
    readonly wallMs: number;
}

export interface IntenticBox {
    readonly name: string;
    // Each per-conversation experiment's holdout share as the box runs it (`<name>Holdout`), for a bench's receipt.
    readonly experiments: Readonly<Record<string, Json>>;
    readonly daemon: (method: "GET" | "POST", path: string, body?: RouteBody) => Promise<string>;
    readonly fleet: () => Promise<AgentSummary[]>;
    // One prompt in a new chat, until the turn and everything it started have ended (or the cap).
    readonly sendTurn: (conversationId: string, prompt: string, options: TurnOptions) => Promise<BoxTurn>;
    readonly stop: () => Promise<void>;
}

const HOLDOUT = "Holdout";

// The experiments' names as a setting spelt them before 2026-12-19, when the engine took them over: only the stable
// prompt's differs from its name in the registry (src/agent/run/decide/experiments.ts).
const RENAMED: Readonly<Record<string, string>> = { stableSystemPrompt: "stablePrompt" };

/**
 * A run's `--settings`, split into what the daemon's settings take and the experiments' holdout shares, which are no
 * setting since 2026-12-19: the engine owns them, and INTENTIC_EXPERIMENT_HOLDOUTS (`holdoutOverrides`) is the lever.
 *
 * Every experiment is held at 0 unless named, which draws no arm (experiments.ts armOf), so every conversation in the box
 * runs the treatment rather than the arm its id hashes to: until 2026-12-02 each bench run was a new conversation in a
 * random mix of them (six LHTB trials ran at least three different system prompts), which no comparison between arms can
 * tell from the arm itself. `toolHotSetHoldout=1` holds every conversation out of one instead, the control the old
 * `toolHotSet=false` switch gave. `outputHoldout` is the share of commands left untrimmed. A holdout of an experiment the
 * engine does not have stays a setting, which pinSettings refuses.
 */
export const splitSettings = (
    settings: Readonly<Record<string, SettingValue>>,
): { readonly env: string; readonly settings: Record<string, SettingValue> } => {
    const shares = new Map<string, number>();
    const rest: Record<string, SettingValue> = {};
    for (const [key, value] of Object.entries(settings)) {
        const held = key.endsWith(HOLDOUT) ? key.slice(0, -HOLDOUT.length) : undefined;
        const name = held === undefined ? undefined : (RENAMED[held] ?? held);
        if (name === undefined || !(Object.hasOwn(EXPERIMENTS, name) || name === "output")) {
            rest[key] = value;
            continue;
        }
        const share = Number(value);
        if (typeof value === "string" || !(share >= 0 && share <= 1)) {
            throw new Error(`${key} is the share of conversations held out, from 0 to 1, not ${String(value)}`);
        }
        shares.set(name, share);
    }
    const env = ["*=0", ...[...shares].map(([name, share]) => `${name}=${String(share)}`)].join(",");
    return { env, settings: rest };
};

// Each experiment's holdout share as the box runs it, in the `<name>Holdout` keys a bench's manifest has always read.
const receiptOf = (env: string): Readonly<Record<string, Json>> => {
    const overrides = holdoutOverrides(env);
    return Object.fromEntries((Object.keys(EXPERIMENTS) as (keyof typeof EXPERIMENTS)[]).map((name) => [`${name}${HOLDOUT}`, holdoutOf(name, overrides)]));
};

// The assistant text a frame of the attach stream carries, if any: a patched row, or the transcript an attach opens with.
const assistantText = (frame: string): string | undefined => {
    const parsed: { kind?: string; patch?: { row?: { role?: string; text?: string } }; rows?: { role?: string; text?: string }[] } = JSON.parse(frame);
    if (parsed.kind === "patch" && parsed.patch?.row?.role === "assistant") {
        return parsed.patch.row.text;
    }
    return parsed.rows?.findLast((row) => row.role === "assistant")?.text;
};

const volumesOf = (prefix: string) => ({
    // The canonical run's volumes (sandbox-run): /work and /history on a real filesystem, not the container's overlay
    // root, which is what lets each turn's checkout be mounted at /work. Fresh per box, removed with it.
    [`${prefix}-work`]: WORKSPACE_ROOT,
    [`${prefix}-history`]: HISTORY_ROOT,
    [`${prefix}-docker`]: "/var/lib/docker",
});

/**
 * `docker create` for a box: the canonical run's capabilities and volumes (sandbox-run), otherwise as `ic` starts one.
 * AppArmor is left unconfined. Docker's default profile refuses every mount, CAP_SYS_ADMIN or not, so on a host that
 * enforces it (Debian, Ubuntu) the daemon's isolation probe failed and no turn's checkout was mounted at /work
 * (conversations/worktrees/isolation.ts). Each conversation then ran in /history/worktrees/<id>, which the code tool's
 * description names, so no two conversations' tools matched and none read another's prompt cache (z440, 2026-12-15).
 */
export const boxCreateArgs = (options: BoxOptions): string[] => {
    const env = { SANDBOX_NAME: options.name, CLAUDE_CODE_OAUTH_TOKEN: options.token, ...options.env };
    const volumes = Object.entries(volumesOf(options.volumePrefix)).flatMap(([volume, path]) => ["-v", `${volume}:${path}`]);
    const mounts = (options.mounts ?? []).flatMap((spec) => ["-v", spec]);
    const network = options.network === undefined ? [] : ["--network", options.network];
    const security = ["--cap-add=SYS_ADMIN", "--cap-add=SYS_PTRACE", "--security-opt", "apparmor=unconfined"];
    return ["create", "--name", options.name, ...network, "--init", "--memory", "7g", ...security, ...volumes, ...mounts, ...envArgs(env), options.image];
};

export const removeBox = async (name: string, volumePrefix: string): Promise<void> => {
    await remove(name);
    for (const volume of Object.keys(volumesOf(volumePrefix))) {
        await dockerOk(["volume", "rm", "-f", volume]);
    }
};

// The daemon's routes in a box, reached by `docker exec` and curl on the box's own loopback.
const boxClient = (name: string) => {
    const daemon = async (method: "GET" | "POST", path: string, body?: RouteBody): Promise<string> =>
        exec(name, ["curl", "-sf", "-X", method, `${DAEMON}${path}`, "-H", "content-type: application/json", ...(body === undefined ? [] : ["-d", JSON.stringify(body)])]);
    const fleet = async (): Promise<AgentSummary[]> => {
        const parsed: { agents?: AgentSummary[] } = JSON.parse(await daemon("GET", "/agents"));
        return parsed.agents ?? [];
    };

    // Follows a conversation's attach stream until `until` matches a frame or the deadline, keeping the last assistant text.
    const attach = async (conversationId: string, until: (frame: string) => boolean, timeoutMs: number): Promise<{ ended: boolean; answer: string | undefined }> => {
        let answer: string | undefined;
        const body = JSON.stringify({ conversationId });
        const how = await execLines(
            name,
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

    // A turn's end is not the work's: children it spawned keep going and wake it again. Settled once nothing in the fleet
    // is busy or waiting on a child for `quietMs` in a row.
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

    // POST /settings writes the settings whole, so the current ones are read, the pinned keys laid over, and all written
    // back. A key the daemon does not know would be dropped without a word, and the run would measure something other
    // than what it says: refused, naming the way a retired one is spelt now.
    const pinSettings = async (settings: Readonly<Record<string, SettingValue>>): Promise<void> => {
        const current: Readonly<Record<string, Json>> = JSON.parse(await exec(name, ["curl", "-sf", `${DAEMON}/settings`]));
        const unknown = Object.keys(settings).filter((key) => !(key in current));
        if (unknown.length > 0) {
            throw new Error(
                `--settings ${unknown.join(", ")}: no such sandbox setting (a retired one is dropped on read). An experiment is held out with <name>${HOLDOUT}=<share>, from 0 to 1: ${Object.keys(EXPERIMENTS).join(", ")}.`,
            );
        }
        await exec(name, ["curl", "-sf", "-X", "POST", `${DAEMON}/settings`, "-H", "content-type: application/json", "-d", JSON.stringify({ ...current, ...settings })]);
    };

    return { daemon, fleet, attach, settle, pinSettings };
};

export const startBox = async (options: BoxOptions): Promise<IntenticBox> => {
    const { name } = options;
    const { daemon, fleet, attach, settle, pinSettings } = boxClient(name);
    const held = splitSettings(options.settings ?? {});
    await removeBox(name, options.volumePrefix);
    // The canonical run's capabilities and volumes (sandbox-run): a throwaway box, otherwise as `ic` starts one.
    await docker(boxCreateArgs({ ...options, env: { ...options.env, [HOLDOUTS_ENV]: held.env } }));
    for (const file of options.files ?? []) {
        await docker(["cp", file.from, `${name}:${file.to}`]);
    }
    if (options.dev !== undefined) {
        await overlayDev(name, options.dev);
    }
    if (options.workspace !== undefined) {
        // The workspace root, not a repository deeper in: a repository keeps its AGENTS.md to itself, which would measure
        // where the bench put the folder rather than the product.
        await docker(["cp", `${options.workspace}/.`, `${name}:${WORKSPACE_ROOT}/`]);
    }
    await docker(["start", name]);
    let ready = false;
    for (let attempt = 0; attempt < 240 && !ready; attempt += 1) {
        // allow(silent-catch): the daemon refuses connections until it listens; the loop's own deadline is the failure.
        ready = (await daemon("GET", "/health").catch(() => "")).includes('"ready":true');
        if (!ready) {
            await sleep(1000);
        }
    }
    if (!ready) {
        throw new Error(`the Intentic daemon in ${name} never reported ready`);
    }
    await pinSettings(held.settings);
    const experiments = receiptOf(held.env);

    const sendTurn = async (conversationId: string, prompt: string, { model, effort, capMs, quietMs, ...flags }: TurnOptions): Promise<BoxTurn> => {
        const started = Date.now();
        // The body messageRequestBody composes for a new chat: a new conversation, isolated (a sandbox's default), the
        // pinned model and effort, and bypassPermissions for full access.
        await daemon("POST", "/agent", {
            messageId: randomUUID(),
            prompt,
            agent: "claude",
            conversationId,
            isolated: true,
            model,
            effort,
            permissionMode: "bypassPermissions",
            ...opt("unattended", flags.unattended === true ? true : undefined),
            ...opt("safeguardFallback", flags.safeguardFallback === true ? true : undefined),
        });
        const first = await attach(conversationId, (frame) => frame.includes('"kind":"end"'), capMs);
        const settled = await settle(started + capMs, quietMs);
        // The conversation's last assistant words, read whole from its transcript once everything has settled.
        const last = await attach(conversationId, (frame) => frame.includes('"kind":"attached"') || frame.includes('"kind":"end"'), 30_000);
        return { done: first.ended && settled, answer: last.answer ?? first.answer, wallMs: Date.now() - started };
    };

    return { name, experiments, daemon, fleet, sendTurn, stop: () => removeBox(name, options.volumePrefix) };
};
