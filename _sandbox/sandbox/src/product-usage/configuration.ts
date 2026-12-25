import { CONFIGURATION_SIZES_GB, type SandboxConfiguration } from "@intentic/api-contract/ingress";
import type { Guardrails } from "@intentic/sandbox-contract/schemas/guardrails";
import type { PrivacyShieldPolicy } from "@intentic/sandbox-contract/schemas/privacy";
import { MANAGED_RULE_IDS } from "@intentic/sandbox-contract/schemas/sandbox-mode";
import { type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { opt } from "../opt.js";

/* HOW THIS SANDBOX IS SET UP, AS THE PLATFORM HEARS IT (api-contract configuration-schemas.ts). Pure: everything it reads
   is handed in (configuration-report.ts reads it), so what can reach the platform is decided here and nowhere else. A
   setting is sent only when SETTINGS names it, so a new one is not until somebody adds it. Never add one that holds
   words, a name, an address or a time of day: say that it was written, as `modelGuidanceWritten` does. */

export interface MachineReadings {
    // `ic`'s stamps on the container (HOST_PLATFORM, HOST_ENV, HOST_ENGINE), empty where it made none.
    readonly platform: string;
    readonly environment: string;
    readonly engine: string;
    // uname's release, which says so when the kernel is WSL's.
    readonly kernelRelease: string;
    readonly cores: number;
    readonly quotaCores: number | undefined;
    readonly kernelMemoryBytes: number;
    readonly memoryCapBytes: number | undefined;
    readonly diskBytes: number | undefined;
    readonly gpu: boolean;
}

export interface ConfigurationReadings {
    readonly version: string;
    readonly machine: MachineReadings;
    // Windows' own memory, rounded: read from the connected PC, or as it last said (configuration-report.ts).
    readonly pcMemoryGb: number | undefined;
    readonly guardrails: Guardrails;
    readonly privacyShield: PrivacyShieldPolicy["mode"];
    readonly settings: SandboxSettings;
}

const GIB = 1024 ** 3;

/** The size a machine is sold with that is nearest to `bytes`: 15.5 GiB, what a 16 GB machine has left, reads 16. */
export const roundedGb = (bytes: number): number => {
    const distance = (size: number): number => Math.abs(Math.log((size * GIB) / bytes));
    return CONFIGURATION_SIZES_GB.reduce<number>((nearest, size) => (distance(size) < distance(nearest) ? size : nearest), CONFIGURATION_SIZES_GB[0]);
};

const SIDES: ReadonlySet<string> = new Set(["windows", "macos", "linux"]);
const ENGINES: readonly string[] = ["dockerDesktop", "intentic", "own", "native"];

// Inside WSL the environment is the distro's name, which its owner may have chosen: said as `wsl`, never by that name.
const osOf = ({ platform, environment, kernelRelease }: MachineReadings): string => {
    if (SIDES.has(environment)) {
        return environment;
    }
    if (platform !== "linux") {
        return SIDES.has(platform) ? platform : "other";
    }
    return environment !== "" || /microsoft/iu.test(kernelRelease) ? "wsl" : "linux";
};

const machineOf = (machine: MachineReadings, pcMemoryGb: number | undefined): SandboxConfiguration["machine"] => {
    const os = osOf(machine);
    // On those a container's disk is a file that grows inside the real one, up to a size nobody chose.
    const virtualDisk = os === "windows" || os === "macos" || os === "wsl";
    return {
        os,
        engine: ENGINES.includes(machine.engine) ? machine.engine : "other",
        cores: Math.max(1, Math.round(Math.min(machine.quotaCores ?? Number.POSITIVE_INFINITY, machine.cores))),
        memoryGb: roundedGb(Math.min(machine.memoryCapBytes ?? Number.POSITIVE_INFINITY, machine.kernelMemoryBytes)),
        kernelMemoryGb: roundedGb(machine.kernelMemoryBytes),
        ...opt("pcMemoryGb", pcMemoryGb),
        ...opt("diskGb", virtualDisk || machine.diskBytes === undefined ? undefined : roundedGb(machine.diskBytes)),
        gpu: machine.gpu,
    };
};

const guardrailsOf = ({ posture, useCases, items }: Guardrails): SandboxConfiguration["guardrails"] => ({
    posture,
    useCases: Object.fromEntries(Object.entries(useCases).filter(([, rule]) => rule !== undefined)),
    items: Object.keys(items).length,
});

const MANAGED_RULES: ReadonlySet<string> = new Set(Object.values(MANAGED_RULE_IDS));
// What an ending answers when its owner set nothing apart from how the sandbox runs.
const BY_MODE = "by-mode";

// `workspaceMap` is left out on purpose: a sandbox from before 2026-11 had its old default written down for it
// (settings/earlier-defaults-step.ts), which would read here as its owner's choice.
const SETTINGS: Readonly<Record<string, (settings: SandboxSettings) => boolean | number | string>> = {
    mode: (settings) => settings.mode,
    // What happens to finished and broken-off work.
    followOrigin: (settings) => settings.followOrigin,
    backupDestination: (settings) => settings.backupDestination,
    commitAttribution: (settings) => settings.commitAttribution,
    ownRules: (settings) => settings.rules.filter((rule) => !MANAGED_RULES.has(rule.id)).length,
    "turnBreaks.limit": (settings) => settings.turnBreaks.limit ?? BY_MODE,
    "turnBreaks.outage": (settings) => settings.turnBreaks.outage ?? BY_MODE,
    "turnBreaks.stopped": (settings) => settings.turnBreaks.stopped ?? BY_MODE,
    memoryPolicy: (settings) => settings.memoryPolicy,
    memoryKillPolicy: (settings) => settings.memoryKillPolicy,
    limitHandoff: (settings) => settings.limitHandoff,
    contextContinues: (settings) => settings.contextContinues,
    continueWhenNeedMet: (settings) => settings.continueWhenNeedMet,
    autoResumeOnRestart: (settings) => settings.autoResumeOnRestart,
    automationFailureLimit: (settings) => settings.automationFailureLimit,
    "whenAway.carryOn": (settings) => settings.whenAway.carryOn,
    "whenAway.afterMinutes": (settings) => settings.whenAway.afterMinutes,
    // How agents work.
    systemPromptMode: (settings) => settings.systemPromptMode,
    roleRouting: (settings) => settings.roleRouting,
    chatPages: (settings) => settings.chatPages,
    documentSearch: (settings) => settings.documentSearch,
    modelLadderEdited: (settings) => settings.modelSetups.length > 0,
    modelJobsPlaced: (settings) => settings.roleSetups !== undefined,
    modelGuidanceWritten: (settings) => settings.autoModelGuidance.trim() !== "",
    searchEngine: (settings) => settings.searchEngine,
    recordAgentBrowsing: (settings) => settings.recordAgentBrowsing,
    // What it takes of its machine, and what it keeps.
    sleepWhenUnused: (settings) => settings.sleepWhenUnused,
    "offload.sessions": (settings) => settings.offload.sessions,
    "gpu.shells": (settings) => settings.gpu.shells,
    "audio.engine": (settings) => settings.audio.engine,
    agentRetentionDays: (settings) => settings.agentRetentionDays,
    heldCheckoutDays: (settings) => settings.heldCheckoutDays,
    "audit.recordReads": (settings) => settings.audit.recordReads,
    "aiNotice.show": (settings) => settings.aiNotice.show,
};

const settingsOf = (settings: SandboxSettings): Pick<SandboxConfiguration, "settings" | "changed"> => {
    const defaults = SandboxSettingsSchema.parse({});
    const whole = (value: boolean | number | string): boolean | number | string => (typeof value === "number" ? Math.round(value) : value);
    const read = Object.entries(SETTINGS).map(([name, of]) => ({ name, value: whole(of(settings)), usual: whole(of(defaults)) }));
    return {
        settings: Object.fromEntries(read.map(({ name, value }) => [name, value])),
        changed: read.filter(({ value, usual }) => value !== usual).map(({ name }) => name),
    };
};

/** The sandbox's setup as the platform hears it. */
export const configurationOf = (readings: ConfigurationReadings): SandboxConfiguration => ({
    version: readings.version.slice(0, 80),
    machine: machineOf(readings.machine, readings.pcMemoryGb),
    guardrails: guardrailsOf(readings.guardrails),
    privacyShield: readings.privacyShield,
    ...settingsOf(readings.settings),
});
