import { SandboxConfigurationSchema } from "@intentic/api-contract/ingress";
import { GuardrailsSchema } from "@intentic/sandbox-contract/schemas/guardrails";
import { type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { type ConfigurationReadings, configurationOf, type MachineReadings, roundedGb } from "./configuration.js";

const GIB = 1024 ** 3;

const machine: MachineReadings = {
    platform: "linux",
    environment: "linux",
    engine: "native",
    kernelRelease: "6.18.0-arch1",
    cores: 16,
    quotaCores: undefined,
    kernelMemoryBytes: 62.6 * GIB,
    memoryCapBytes: undefined,
    diskBytes: 931 * GIB,
    gpu: false,
};

const settings = (chosen: Partial<Record<keyof SandboxSettings, unknown>> = {}): SandboxSettings => SandboxSettingsSchema.parse(chosen);

const readings = (over: Partial<ConfigurationReadings> = {}): ConfigurationReadings => ({
    version: "1.470.0",
    machine,
    pcMemoryGb: undefined,
    guardrails: GuardrailsSchema.parse({}),
    privacyShield: "on",
    settings: settings(),
    ...over,
});

const machineAs = (over: Partial<MachineReadings>) => configurationOf(readings({ machine: { ...machine, ...over } })).machine;

test("a size reads as the one its machine was sold with, never its own", () => {
    expect([15.5, 13.9, 7.65, 31.4, 22, 62.6, 931, 0.4, 100_000].map((gb) => roundedGb(gb * GIB))).toEqual([16, 16, 8, 32, 24, 64, 1024, 1, 16384]);
});

test("a machine says what the sandbox may use beside what is under it", () => {
    expect(machineAs({})).toEqual({ os: "linux", engine: "native", cores: 16, memoryGb: 64, kernelMemoryGb: 64, diskGb: 1024, gpu: false });
    expect(machineAs({ memoryCapBytes: 12 * GIB, quotaCores: 1.5, gpu: true })).toMatchObject({ cores: 2, memoryGb: 12, kernelMemoryGb: 64, gpu: true });
});

test("a Windows PC says its own memory and no disk, since the container sees only the engine's virtual machine", () => {
    const pc = { ...machine, platform: "windows", environment: "windows", engine: "dockerDesktop", kernelMemoryBytes: 15.5 * GIB };
    expect(configurationOf(readings({ machine: pc, pcMemoryGb: 32 })).machine).toEqual({
        os: "windows",
        engine: "dockerDesktop",
        cores: 16,
        memoryGb: 16,
        kernelMemoryGb: 16,
        pcMemoryGb: 32,
        gpu: false,
    });
});

test("a WSL distro is `wsl`, never the name its owner gave it, and an engine nobody listed is `other`", () => {
    expect(machineAs({ environment: "alices-arch", engine: "podman" })).toMatchObject({ os: "wsl", engine: "other" });
    expect(machineAs({ environment: "", kernelRelease: "6.18.58.1-microsoft-standard-WSL2" }).os).toBe("wsl");
    expect(machineAs({ environment: "macos" })).toMatchObject({ os: "macos" });
    expect(machineAs({ environment: "", platform: "" }).os).toBe("other");
});

test("a fresh sandbox changed nothing, and a choice says so", () => {
    const fresh = configurationOf(readings());
    expect(fresh.changed).toEqual([]);
    expect(fresh.settings).toMatchObject({ mode: "hands-on", sleepWhenUnused: true, "turnBreaks.limit": "by-mode", ownRules: 0 });

    const chosen = configurationOf(readings({ settings: settings({ mode: "hands-off", sleepWhenUnused: false, turnBreaks: { limit: "move" }, gpu: { shells: "all" } }) }));
    expect(chosen.settings).toMatchObject({ mode: "hands-off", sleepWhenUnused: false, "turnBreaks.limit": "move", "gpu.shells": "all" });
    expect(chosen.changed.toSorted()).toEqual(["gpu.shells", "mode", "sleepWhenUnused", "turnBreaks.limit"]);
});

test("guardrails say the posture and which use cases were answered apart, and only count single items", () => {
    const guardrails = GuardrailsSchema.parse({
        posture: "secure",
        useCases: { payments: "never" },
        items: { "secrets.newHost:ACME_TOKEN": "allow", "devices.commands:alices-laptop": "ask" },
        paymentCapUsd: "250",
    });
    expect(configurationOf(readings({ guardrails })).guardrails).toEqual({ posture: "secure", useCases: { payments: "never" }, items: 2 });
});

test("nothing anybody wrote leaves, and what does is what the platform takes", () => {
    const written = settings({
        timezone: "Europe/Warsaw",
        systemPromptMode: "custom",
        systemPrompt: "Answer as ACMEs lawyer",
        autoModelGuidance: "acme-only-cheap",
        changelogRepos: ["acme-billing"],
        outputCleaners: "acme-cleaner",
        modelSetups: [{ id: "acme-ladder", label: "acme-ladder", models: [] }],
        audit: { recordReads: true, forwardUrl: "https://siem.acme.test/in" },
        aiNotice: { show: true, text: "acme-notice" },
        whenAway: { carryOn: false, leftAt: 1_766_000_000_000 },
    });
    const sent = configurationOf(readings({ machine: { ...machine, environment: "alices-arch" }, settings: written }));
    expect(SandboxConfigurationSchema.parse(sent)).toEqual(sent);
    expect(sent.settings).toMatchObject({ systemPromptMode: "custom", modelGuidanceWritten: true, modelLadderEdited: true, "audit.recordReads": true });
    const text = JSON.stringify(sent).toLowerCase();
    for (const theirs of ["acme", "warsaw", "alice", "1766000000000"]) {
        expect(text).not.toContain(theirs);
    }
});
