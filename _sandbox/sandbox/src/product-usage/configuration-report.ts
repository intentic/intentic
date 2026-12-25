import { createHash } from "node:crypto";
import { statfs } from "node:fs/promises";
import { availableParallelism, release, totalmem } from "node:os";
import type { SandboxConfiguration } from "@intentic/api-contract/ingress";
import type { Services } from "../composition.js";
import { gpuHere } from "../hosts/gpu/gpu-state.js";
import { readCgroup } from "../system/resources/cgroup.js";
import { version } from "../version.js";
import { configurationOf, type MachineReadings, roundedGb } from "./configuration.js";
import type { Delivery } from "./usage-report.js";
import { type ConfigurationSent, forgetConfiguration, keepConfiguration, readUsageTally } from "./usage-tally.js";

/* HOW THIS SANDBOX IS SET UP, SENT (`POST /sandbox/configuration`, 2026-12-25). Beside the daily usage summary and under
   the same switch: nothing goes while the owner has `productAnalytics` off, and switching it off forgets what was sent.

   Sent once it is registered, not a day later as the summary is, since many sandboxes are used for a single day; then
   only when it reads differently from what the platform last took, looked at on every accepted announce and on every
   save of the settings or the guardrails. A new version alone sends nothing. Anything but a 2xx leaves it unsent, to be
   asked again at the next look: a platform from before the route answers 404 until it is updated. */

/** Off until the privacy policy that describes it is published (_site/site-content/src/legal.ts): the one published today
    says a sandbox sends counts of what it used, so nothing about its setup leaves before then. */
export const CONFIGURATION_REPORTED: boolean = false;

export interface ConfigurationReportDeps {
    readonly historyRoot: string;
    readonly allowed: () => Promise<boolean>;
    readonly registered: () => boolean;
    // The setup now, the PC's memory as it last said standing in while that PC is not connected; undefined when part of it
    // cannot be read.
    readonly take: (last: ConfigurationSent | undefined) => Promise<SandboxConfiguration | undefined>;
    readonly deliver: (configuration: SandboxConfiguration) => Promise<Delivery>;
}

const digestOf = ({ version: _version, ...configuration }: SandboxConfiguration): string =>
    createHash("sha256").update(JSON.stringify(configuration)).digest("hex").slice(0, 16);

/** One look: whether the setup was sent. */
export const reportConfiguration = async (deps: ConfigurationReportDeps): Promise<boolean> => {
    const { configuration: last } = await readUsageTally(deps.historyRoot);
    if (!(await deps.allowed())) {
        if (last !== undefined) {
            await forgetConfiguration(deps.historyRoot);
        }
        return false;
    }
    if (!deps.registered()) {
        return false;
    }
    const now = await deps.take(last);
    if (now === undefined) {
        return false;
    }
    const digest = digestOf(now);
    if (digest === last?.digest || (await deps.deliver(now)) !== "sent") {
        return false;
    }
    await keepConfiguration(deps.historyRoot, { digest, pcMemoryGb: now.machine.pcMemoryGb });
    return true;
};

const readMachine = async (services: Pick<Services, "config" | "workspace">, env: NodeJS.ProcessEnv = process.env): Promise<MachineReadings> => {
    const [cgroup, diskBytes] = await Promise.all([
        readCgroup(),
        statfs(services.workspace.root)
            .then((volume) => volume.blocks * volume.bsize)
            // allow(silent-catch): a disk that cannot be read is left out of what is sent.
            .catch(() => undefined),
    ]);
    return {
        platform: services.config.hostPlatform.trim(),
        environment: (env["HOST_ENV"] ?? "").trim(),
        engine: (env["HOST_ENGINE"] ?? "").trim(),
        kernelRelease: release(),
        cores: availableParallelism(),
        quotaCores: cgroup.cpuQuotaCores,
        kernelMemoryBytes: totalmem(),
        memoryCapBytes: cgroup.memoryLimitBytes,
        diskBytes,
        gpu: gpuHere(),
    };
};

/** This sandbox's setup, read where it keeps each part; undefined while the guardrails cannot be read. */
export const takeConfiguration = async (
    services: Pick<Services, "config" | "workspace" | "resources" | "guardrails" | "privacyShield" | "sandboxSettings">,
    last: ConfigurationSent | undefined,
): Promise<SandboxConfiguration | undefined> => {
    const [machine, room, guardrails, privacy, settings] = await Promise.all([
        readMachine(services),
        services.resources.snapshot(),
        services.guardrails.read(),
        services.privacyShield.policy(),
        services.sandboxSettings.get(),
    ]);
    if (guardrails.unreadable) {
        return undefined;
    }
    const pcBytes = room.reading.host?.totalBytes;
    return configurationOf({
        version,
        machine,
        pcMemoryGb: pcBytes === undefined ? last?.pcMemoryGb : roundedGb(pcBytes),
        guardrails: guardrails.guardrails,
        privacyShield: privacy.mode,
        settings,
    });
};
