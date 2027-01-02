import { spawnSync } from "node:child_process";
import { existsSync, type BigIntStats } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { posix } from "node:path";
import { errnoCode } from "@intentic/base/errors";
import { execBounded, runBounded } from "@intentic/base/process";
import { STATE_DIR } from "@intentic/constants";
import { writeSecretFile } from "@intentic/local-agent";
import { wslPathOf } from "@intentic/sandbox-contract/schemas/hosts";
import { baseDir, machineConfigPath } from "../config.js";
import { registeredDistro, WINDOWS_SIDE } from "./wsl.js";
import { crossEnv } from "./crossing.js";

// A PC is one version and one supervisor tree: its Windows side is the root, and every distro with an agent is its child.

// Set by the Windows side on the agent it runs in a distro: that process has a supervisor, so it registers none.
export const SUPERVISOR_ENV = "INTENTIC_MACHINE_SUPERVISOR";
export const WINDOWS_SUPERVISOR = "windows";
export const supervisedByWindows = (): boolean => process.env[SUPERVISOR_ENV] === WINDOWS_SUPERVISOR;

// Absent switches are on, but for `sandboxBackups`, which is on only where written `true` (`dailyBackupsOn`); `children` names distros by WSL registration name; `upgradeFailure` paces retries of one target.
// `sandboxKeeper` is this environment's own (`intentic-machine sandbox keeper`), not the PC's: it acts on the sandboxes
// this environment's ic keeps records of, which no other environment of the PC can see.
// `skippedAgent` is a release whose agent kept stopping here and was rolled back from (agent-trial.ts): no upgrade
// moves this environment onto it again, only a newer one.
export interface MachineConfig {
    readonly children?: readonly string[];
    readonly agentUpdates?: boolean;
    readonly sandboxUpdates?: boolean;
    readonly sandboxBackups?: boolean;
    readonly sandboxTidy?: boolean;
    readonly sandboxKeeper?: boolean;
    // What nobody needs cleared by itself when the engine's disk or the drive under it runs short
    // (device/sandbox-rounds/host-reserve/host-reserve.ts); the Windows side's.
    readonly engineDiskRelief?: boolean;
    // GiB of the drive under the engine's disk kept free for this computer's owner and CI: runner sandboxes may use only
    // what is free above it (device/sandbox-rounds/host-reserve/host-reserve.ts). Absent is the default, a tenth of the drive and
    // 50 GiB at least (sandbox-contract schemas/host-reserve.ts); the Windows side's.
    readonly diskReserveGb?: number;
    // Minutes a sandbox this environment keeps goes unneeded before the keeper puts it to sleep (sandbox-rounds/sleep.ts);
    // absent is the default, 0 never.
    readonly sandboxSleepMinutes?: number;
    // A sandbox nobody has used for an hour put to sleep while the computer stays short of memory
    // (device/sandbox-rounds/memory-relief/memory-sleep.ts); the Windows side's or a Linux host's, which alone read the computer's memory.
    readonly memorySleep?: boolean;
    readonly upgradeFailure?: { readonly target: string; readonly count: number; readonly at: number };
    readonly skippedAgent?: { readonly version: string; readonly at: number };
}

// (2026-12-15) Whether the daily backup round runs (device/sandbox-rounds/auto-backup.ts): only where the owner turned it
// on. A machine.json from before, where absence meant on, reads as off. Pure.
export const dailyBackupsOn = (config: MachineConfig): boolean => config.sandboxBackups === true;

interface CachedMachineConfig {
    readonly dev: bigint;
    readonly ino: bigint;
    readonly size: bigint;
    readonly mtimeNs: bigint;
    readonly ctimeNs: bigint;
    readonly config: MachineConfig;
}

let cachedMachineConfig: CachedMachineConfig | undefined;

// A missing file is a machine that has never been configured; one that will not parse is a fault and propagates.
export const readMachineConfig = async (): Promise<MachineConfig> => {
    let info: BigIntStats;
    try {
        info = await stat(machineConfigPath, { bigint: true });
    } catch (error) {
        cachedMachineConfig = undefined;
        if (errnoCode(error) === "ENOENT") {
            return {};
        }
        throw error;
    }
    if (
        cachedMachineConfig !== undefined &&
        cachedMachineConfig.dev === info.dev &&
        cachedMachineConfig.ino === info.ino &&
        cachedMachineConfig.size === info.size &&
        cachedMachineConfig.mtimeNs === info.mtimeNs &&
        cachedMachineConfig.ctimeNs === info.ctimeNs
    ) {
        return cachedMachineConfig.config;
    }
    let raw: string;
    try {
        raw = await readFile(machineConfigPath, "utf8");
    } catch (error) {
        cachedMachineConfig = undefined;
        if (errnoCode(error) === "ENOENT") {
            return {};
        }
        throw error;
    }
    let config: MachineConfig;
    try {
        // SAFETY: `machine.json` is written by `updateMachineConfig` as serialized `MachineConfig` JSON.
        config = JSON.parse(raw) as MachineConfig;
    } catch (error) {
        cachedMachineConfig = undefined;
        throw error;
    }
    cachedMachineConfig = { dev: info.dev, ino: info.ino, size: info.size, mtimeNs: info.mtimeNs, ctimeNs: info.ctimeNs, config };
    return config;
};

export const updateMachineConfig = async (mutate: (config: MachineConfig) => MachineConfig): Promise<MachineConfig> => {
    const next = mutate(await readMachineConfig());
    await writeSecretFile(machineConfigPath, baseDir, JSON.stringify(next, undefined, 2));
    cachedMachineConfig = undefined;
    return next;
};

export const childrenOf = (config: MachineConfig): readonly string[] => config.children ?? [];

// The distros this environment keeps running; anywhere but the Windows side that is none, and the config is not read.
export const heldDistros = async (): Promise<readonly string[]> => (WINDOWS_SIDE ? childrenOf(await readMachineConfig()) : []);

export const withChild = (config: MachineConfig, distro: string): MachineConfig =>
    childrenOf(config).includes(distro) ? config : { ...config, children: [...childrenOf(config), distro].toSorted() };

export const withoutChild = (config: MachineConfig, distro: string): MachineConfig => {
    const children = childrenOf(config).filter((held) => held !== distro);
    const { children: _gone, ...rest } = config;
    return children.length === 0 ? rest : { ...rest, children };
};

// interop runs a Windows program with the WSL cwd translated; a drive folder spares cmd.exe its UNC-path complaint.
const INTEROP_CWD = "/mnt/c";
const interopCwd = (): string | undefined => (existsSync(INTEROP_CWD) ? INTEROP_CWD : undefined);

// The profile out of PowerShell's answer (PROFILE_ASKS), undefined for anything that is not base64 of one. Pure.
export const profileFromBase64 = (stdout: string): string | undefined => {
    const encoded = stdout.trim();
    return /^[A-Za-z0-9+/]+={0,2}$/.test(encoded) ? Buffer.from(encoded, "base64").toString("utf8") : undefined;
};

// The Windows profile asked of PowerShell, as base64 of its UTF-8: cmd's `echo %USERPROFILE%` prints in the console's
// OEM code page (852 on a Polish Windows), so a profile with a Polish letter in its name came back with U+FFFD in it,
// `wslpath` mapped a folder that is not there, and this distro acted as though the PC had no Windows agent. Base64 is
// ASCII in every code page, so the answer needs neither a `chcp 65001` in the interop's console nor an encoding pin.
// cmd stays as the fallback where PowerShell may not run: right for an ASCII profile, as it always was.
const POWERSHELL_EXE = ["powershell.exe", "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe"];
const CMD_EXE = ["cmd.exe", "/mnt/c/Windows/System32/cmd.exe"];
const PROFILE_BASE64 = "[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($env:USERPROFILE))";
const PROFILE_ASKS: readonly { readonly command: string; readonly args: readonly string[]; readonly read: (stdout: string) => string | undefined }[] =
    [
        ...POWERSHELL_EXE.map((command) => ({
            command,
            args: ["-NoProfile", "-NonInteractive", "-Command", PROFILE_BASE64],
            read: profileFromBase64,
        })),
        ...CMD_EXE.map((command) => ({ command, args: ["/c", "echo %USERPROFILE%"], read: (stdout: string) => stdout.trim() })),
    ];

const windowsProfile = async (): Promise<string | undefined> => {
    for (const { command, args, read } of PROFILE_ASKS) {
        // candidates in order, the first that answers wins; PowerShell starts cold through interop, seconds rather than
        // cmd's milliseconds.
        const answer = await execBounded(command, args, { timeoutMs: 20_000, cwd: interopCwd() }).catch(() => undefined);
        const profile = answer === undefined ? undefined : read(answer.stdout);
        if (profile !== undefined && /^[A-Za-z]:\\/.test(profile)) {
            return profile;
        }
    }
    return undefined;
};

const linuxPathOf = async (windowsPath: string): Promise<string | undefined> => {
    const answer = await execBounded("wslpath", ["-u", windowsPath], { timeoutMs: 5_000 }).catch(() => undefined);
    const mapped = answer?.stdout.trim();
    return mapped === undefined || mapped === "" ? wslPathOf(windowsPath) : mapped;
};

// From a distro: the Windows side's installed agent through interop, or undefined where there is none to reach.
let root: Promise<string | undefined> | undefined;
export const windowsRoot = (): Promise<string | undefined> =>
    (root ??= (async () => {
        if ((await registeredDistro()) === undefined) {
            return undefined;
        }
        const profile = await windowsProfile();
        const home = profile === undefined ? undefined : await linuxPathOf(profile);
        const agent = home === undefined ? undefined : posix.join(home, STATE_DIR, "machine", "bin", "intentic-machine.exe");
        return agent !== undefined && existsSync(agent) ? agent : undefined;
    })());

// How long the Windows side's agent may take to answer a question from a distro (its version, whether it takes this
// distro over). WSL interop starts it cold, which on a loaded laptop takes seconds, not a minute; past that it is
// wedged, and this side carries on as though there were no Windows agent rather than waiting on it.
const WINDOWS_ASK_TIMEOUT_MS = 60_000;

// What a command handed this terminal may take. The longest is the Windows side's upgrade of every environment on the
// PC, downloads included; the bound is there so a wedged one ends rather than holding the terminal for good.
const WINDOWS_HANDOFF_TIMEOUT_MS = 30 * 60_000;

// Asks the Windows side's agent from a distro and reads its answer; `vars` cross by WSLENV. Not blocking, and the
// deadline ends what the interop started with it, so a Windows agent that never answers costs this side a minute.
export const runOnWindows = async (agent: string, args: readonly string[]): Promise<{ readonly status: number; readonly output: string }> => {
    const result = await runBounded(agent, args, { cwd: interopCwd(), env: crossEnv({}, "w"), timeoutMs: WINDOWS_ASK_TIMEOUT_MS });
    return { status: result.exitCode ?? 1, output: `${result.stdout.text}${result.stderr.text}`.trim() };
};

// Hands this terminal to the Windows side's agent, which draws its own answer and its own stop on it, and answers its
// exit code. Blocking, and in this process's own group, so the person's Ctrl-C reaches it; with the terminal as its
// output nothing it leaves behind can hold a pipe open.
export const handToWindows = (agent: string, args: readonly string[]): number =>
    spawnSync(agent, [...args], {
        cwd: interopCwd(),
        env: crossEnv({}, "w"),
        stdio: "inherit",
        windowsHide: true,
        timeout: WINDOWS_HANDOFF_TIMEOUT_MS,
    }).status ?? 1;

const attachArgs = (distro: string): readonly string[] => ["environment", "attach", distro];

// Hands this distro to the Windows side's supervisor. False where there is no Windows agent, or one too old to take it.
export const attachToWindows = async (log: (message: string) => void): Promise<boolean> => {
    const [agent, distro] = await Promise.all([windowsRoot(), registeredDistro()]);
    if (agent === undefined || distro === undefined) {
        return false;
    }
    const attached = await runOnWindows(agent, attachArgs(distro));
    if (attached.status !== 0) {
        log(
            `The Windows side's agent would not take this distro over (${attached.output.split("\n")[0] ?? "no reason given"}); this distro starts its own.`,
        );
        return false;
    }
    return true;
};
