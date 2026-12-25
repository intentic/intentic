import { GUARDRAIL_RULES, GUARDRAIL_USE_CASES } from "@intentic/sandbox-contract/schemas/guardrails";
import { type SandboxConfiguration, SandboxConfigurationSchema } from "./configuration-schemas.js";
import { PLATFORM_INGRESS } from "./routes.js";

const plain = {
    version: "1.470.0",
    machine: { os: "linux", engine: "native", cores: 8, memoryGb: 16, kernelMemoryGb: 32, diskGb: 512, gpu: false },
    guardrails: { posture: "comfort", useCases: {}, items: 0 },
    privacyShield: "on",
    settings: { mode: "hands-on", sleepWhenUnused: true, agentRetentionDays: 3, "gpu.shells": "on-request" },
    changed: [],
} satisfies SandboxConfiguration;

test("a setup parses, on a connect-token route of its own", () => {
    expect(SandboxConfigurationSchema.parse(plain)).toEqual(plain);
    expect(PLATFORM_INGRESS.sandboxConfiguration).toMatchObject({ method: "POST", path: "/sandbox/configuration", auth: "connect" });
});

test("every guardrail use case and answer is a name and a word the platform reads", () => {
    for (const rule of GUARDRAIL_RULES) {
        const useCases = Object.fromEntries(GUARDRAIL_USE_CASES.map((useCase) => [useCase, rule]));
        expect(SandboxConfigurationSchema.safeParse({ ...plain, guardrails: { ...plain.guardrails, useCases } }).success).toBe(true);
    }
});

test("words of anybody's own are refused wherever they could ride", () => {
    const written = [
        { ...plain, settings: { ...plain.settings, systemPrompt: "Answer as ACME's lawyer" } },
        { ...plain, settings: { ...plain.settings, timezone: "Europe/Warsaw" } },
        { ...plain, settings: { ...plain.settings, "secrets.newHost:GITHUB_TOKEN": "ask" } },
        { ...plain, guardrails: { ...plain.guardrails, useCases: { "outward.actions:slack.post": "ask" } } },
        { ...plain, machine: { ...plain.machine, os: "alice's distro" } },
        { ...plain, machine: { ...plain.machine, host: "alice-pc" } },
        { ...plain, machine: { ...plain.machine, memoryGb: 15.52 } },
        { ...plain, changed: ["Invoice reminders"] },
        { ...plain, owner: "alice@acme.test" },
    ];
    for (const body of written) {
        expect(SandboxConfigurationSchema.safeParse(body).success, JSON.stringify(body)).toBe(false);
    }
});
