import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { TRIAL_PROVIDER } from "@intentic/sandbox-contract/models/agent-catalog";
import type { HarnessProfile } from "@intentic/sandbox-contract/models/harness/harness-profile";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { unstubbed } from "@intentic/testing";
import type { TurnContext } from "../../agent/providers/adapter.js";
import type { Services } from "../../composition.js";
import { PI_CORE_TOOLS, PI_MISSING, type PiEndpointDeps, planPiEndpoint } from "./pi-endpoint-plan.js";

// What an endpoint turn's Pi is handed, or the refusal that names the fix: planPiEndpoint over a card, its catalog, the
// image's Pi and the workspace's skills, all stated as values.

const OLLAMA: Capability = { id: "ollama", kind: "endpoint", config: { baseUrl: "http://host.docker.internal:11434", protocol: "openai" } };

let root: string;

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "pi-endpoint-plan-"));
    const skills = { github: "Work with GitHub issues and pull requests through the gh CLI.", x: "Post to X as the owner." };
    for (const [name, description] of Object.entries(skills)) {
        mkdirSync(join(root, ".agents", "skills", name), { recursive: true });
        writeFileSync(join(root, ".agents", "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`);
    }
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

const depsOf = (facts: { readonly pi?: string; readonly window?: number } = {}): PiEndpointDeps => ({
    capabilities: unstubbed<Services["capabilities"]>("capabilities", { get: async (id: string) => (id === OLLAMA.id ? OLLAMA : undefined) }),
    config: unstubbed<Services["config"]>("config", { builtInSkillsDir: "" }),
    endpointModels: unstubbed<Services["endpointModels"]>("endpointModels", {
        models: async () => ({ models: [{ id: "qwen3.5:9b", label: "Qwen 3.5 9B", contextWindow: facts.window ?? 32_768, servedBy: "ollama" }], default: "qwen3.5:9b" }),
    }),
    piVersion: async () => facts.pi,
    wakeLocalModel: async () => true,
});

const contextOf = (profile: HarnessProfile, denied: readonly string[] = []) => ({
    localCwd: root,
    effectiveCwd: WORKSPACE_ROOT,
    harnessProfile: profile,
    base: unstubbed<TurnContext["base"]>("base", { policy: { disallowedTools: [...denied] }, spec: { prompt: "hi", cwd: WORKSPACE_ROOT, timeouts: "local" } }),
});

const ask = { agent: "endpoint/ollama", model: "qwen3.5:9b" };

test("a lean turn gets Pi's core tools, the endpoint's model pinned, and a names-only skill index less what is denied", async () => {
    const plan = await planPiEndpoint(depsOf({ pi: "1.7.0" }), "ollama", ask, contextOf("lean", ["Skill(x)"]), []);
    if (!plan.ok) {
        throw new Error(plan.message);
    }
    expect(plan.config).toEqual({ command: "pi" });
    expect(plan.endpoint.model).toEqual({ provider: "intentic", id: "qwen3.5:9b" });
    expect(plan.endpoint.tools).toEqual(PI_CORE_TOOLS);
    expect(plan.endpoint.agentDir.settings).toMatchObject({ defaultModel: "qwen3.5:9b", httpIdleTimeoutMs: 900_000 });
    expect(plan.endpoint.skillNote).toContain(`- **github** → \`${WORKSPACE_ROOT}/.agents/skills/github/SKILL.md\``);
    expect(plan.endpoint.skillNote).not.toContain("gh CLI");
    expect(plan.endpoint.skillNote).not.toContain("**x**");
});

test("the full profile leaves Pi its own tools and its own skill listing", async () => {
    const plan = await planPiEndpoint(depsOf({ pi: "1.7.0", window: 200_000 }), "ollama", ask, contextOf("strong"), []);
    expect(plan.ok && plan.endpoint.tools).toBeUndefined();
    expect(plan.ok && plan.endpoint.skillNote).toBeUndefined();
});

test("each refusal names its fix: the trial, a card that is gone, no Pi new enough, a window Pi cannot answer in", async () => {
    await expect(planPiEndpoint(depsOf({ pi: "1.7.0" }), "free-trial", { agent: TRIAL_PROVIDER, model: undefined }, contextOf("lean"), [])).resolves.toMatchObject({
        ok: false,
        message: expect.stringContaining("Claude Code only"),
    });
    await expect(planPiEndpoint(depsOf({ pi: "1.7.0" }), "gone", { agent: "endpoint/gone", model: undefined }, contextOf("lean"), [])).resolves.toMatchObject({
        ok: false,
        message: expect.stringContaining('Unknown model endpoint "gone"'),
    });
    await expect(planPiEndpoint(depsOf({}), "ollama", ask, contextOf("lean"), [])).resolves.toEqual({ ok: false, message: PI_MISSING });
    await expect(planPiEndpoint(depsOf({ pi: "1.7.0", window: 4_096 }), "ollama", ask, contextOf("strong"), [])).resolves.toMatchObject({
        ok: false,
        message: expect.stringContaining("4096-token window"),
    });
});
