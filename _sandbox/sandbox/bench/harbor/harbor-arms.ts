import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { opt } from "../../src/opt.js";

// The arms harbor-bench.ts runs, and what each one's Harbor job is given: kept apart from the script so the job config
// each arm gets can be read and tested without starting a run.

export const HARBOR = "harbor==0.27.0";
const MODEL = "anthropic/claude-opus-5-5";
export const EFFORT = "high";
// Claude Code's version in the sandbox image the Intentic arm runs, so the Claude Code arms run the same harness underneath:
// the CLI this checkout's agent SDK bundles, read rather than pinned. A pin of 2.1.332 outlived the image's move to 2.1.346
// (2026-12-15), and the two part where a run shows it: on a safety stop 2.1.346 asks the refused model once more before
// it falls back, which Intentic paid and the Claude Code arms did not.
export const CLAUDE_VERSION: string = JSON.parse(
    readFileSync(join(dirname(fileURLToPath(import.meta.resolve("@anthropic-ai/claude-agent-sdk"))), "package.json"), "utf8"),
).claudeCodeVersion;
// FreeHand (github.com/microsoft/FreeHand, arXiv 2612.02442) at the commit the arm was built against. Its Harbor adapter
// imports Harbor, so it is installed beside the pinned Harbor (`uvx --with`), from the commit's archive.
export const FREEHAND_COMMIT = "1ac2ba45d915e765b5ad701dcc50dddd1ba31b7d";
export const FREEHAND = `freehand-ai @ https://github.com/microsoft/FreeHand/archive/${FREEHAND_COMMIT}.tar.gz`;

// The credential an arm's agent signs its model requests with, read from this process's environment and passed on with
// `--ae`, and what to say when it is missing.
const CREDENTIALS = {
    CLAUDE_CODE_OAUTH_TOKEN: "a Claude subscription token (claude setup-token prints one)",
    // providers.py hands the key to the anthropic SDK as api_key (x-api-key) and has no path for an OAuth token.
    ANTHROPIC_API_KEY: "an Anthropic API key: FreeHand's Anthropic provider signs its requests with one and has no way to use a subscription's OAuth token, so CLAUDE_CODE_OAUTH_TOKEN cannot stand in for it",
} as const;
type Credential = keyof typeof CREDENTIALS;

interface Arm {
    // A built-in agent by name, or one Harbor imports by path.
    readonly agent: { readonly name: string } | { readonly import_path: string };
    readonly kwargs: readonly string[];
    readonly env: Readonly<Record<string, string>>;
    readonly credential: Credential;
    // Works on the task through the bridge (bridge.py), from a container of its own, which joins the egress network on a
    // task without internet; the other arms run inside the task's container.
    readonly bridged: boolean;
    // Packages installed beside Harbor for this arm.
    readonly with?: readonly string[];
    // Hosts its agent must reach from inside the task's container on a task without internet. Harbor allows the model's
    // API there for the agents it installs itself, not for one it imports.
    readonly allowedHosts?: readonly string[];
}

// Harbor's own Claude Code installed in each task's container; Claude Code alone and Intentic as shipped through the
// bridge (intentic_harbor/agents.py); FreeHand through its own adapter, on Claude (intentic_harbor/freehand.py).
export const ARMS = {
    "claude-code": { agent: { name: "claude-code" }, kwargs: [`version=${CLAUDE_VERSION}`], env: { CLAUDE_FORCE_OAUTH: "1" }, credential: "CLAUDE_CODE_OAUTH_TOKEN", bridged: false },
    "claude-code-bridged": {
        agent: { import_path: "intentic_harbor.agents:BareClaudeBridgedAgent" },
        kwargs: [`image=ademark-bare-cli:${CLAUDE_VERSION}`],
        env: {},
        credential: "CLAUDE_CODE_OAUTH_TOKEN",
        bridged: true,
    },
    intentic: { agent: { import_path: "intentic_harbor.agents:IntenticAgent" }, kwargs: [], env: {}, credential: "CLAUDE_CODE_OAUTH_TOKEN", bridged: true },
    freehand: {
        agent: { import_path: "intentic_harbor.freehand:FreehandArm" },
        kwargs: [],
        env: {},
        credential: "ANTHROPIC_API_KEY",
        bridged: false,
        with: [FREEHAND],
        allowedHosts: ["api.anthropic.com"],
    },
} as const satisfies Record<string, Arm>;
export type ArmName = keyof typeof ARMS;
export const isArm = (name: string): name is ArmName => Object.hasOwn(ARMS, name);
// What a run without --arms runs: the arms a subscription token alone pays for. FreeHand bills an API key, so it runs
// when named.
export const DEFAULT_ARMS: readonly ArmName[] = ["claude-code", "claude-code-bridged", "intentic"];

/** Each arm with the credential it runs on, from `env`; throws naming the first missing one and the arms that need it. */
export const credentialsFor = (arms: readonly ArmName[], env: Readonly<Record<string, string | undefined>>): readonly (readonly [ArmName, string])[] =>
    arms.map((arm) => {
        const credential = ARMS[arm].credential;
        const value = env[credential];
        if (value === undefined || value === "") {
            const needing = arms.filter((other) => ARMS[other].credential === credential);
            throw new Error(`${credential} is not set; the ${needing.join(", ")} arm${needing.length > 1 ? "s need" : " needs"} ${CREDENTIALS[credential]}`);
        }
        return [arm, value] as const;
    });

/** An entry of a Harbor job config's `agents`, as far as the bench fills it (Harbor's AgentConfig). */
export type AgentConfig = Arm["agent"] & {
    readonly model_name: string;
    readonly override_timeout_sec?: number;
    readonly extra_allowed_hosts?: readonly string[];
};

/**
 * The arm's agent as a Harbor job config's `agents` entry: the one way to give it the suite's time limit
 * (`override_timeout_sec`), which Harbor's command line has no flag for and drops when `-a` names the agent.
 */
export const agentConfig = (arm: ArmName, agentTimeoutSec: number | undefined): AgentConfig => {
    const spec: Arm = ARMS[arm];
    return { ...spec.agent, model_name: MODEL, ...opt("override_timeout_sec", agentTimeoutSec), ...opt("extra_allowed_hosts", spec.allowedHosts) };
};

/** What the intentic arm alone is given (intentic_harbor/agents.py BridgedOptions). */
export interface IntenticOptions {
    readonly image?: string | undefined;
    readonly dev?: string | undefined;
    readonly captureCa?: string | undefined;
    // Sandbox settings the box pins before the turn, over every experiment held at its switch (intentic-box.ts).
    readonly settings?: Readonly<Record<string, string | number | boolean>> | undefined;
}

/** The intentic arm's `--ak` arguments for what is set; settings go as one JSON object, which Harbor's --ak parses whole. */
export const intenticKwargs = (options: IntenticOptions): string[] =>
    Object.entries({ image: options.image, dev: options.dev, capture_ca: options.captureCa, settings: options.settings === undefined ? undefined : JSON.stringify(options.settings) }).flatMap(
        ([key, value]) => (value === undefined ? [] : ["--ak", `${key}=${value}`]),
    );

/** `uvx` arguments up to and including the `harbor` command: the pinned Harbor and whatever the arm installs beside it. */
export const harborCommand = (arm: ArmName): string[] => {
    const spec: Arm = ARMS[arm];
    return ["-q", "--from", HARBOR, ...(spec.with ?? []).flatMap((pkg) => ["--with", pkg]), "harbor"];
};
