import { join } from "node:path";
import { sizeLabel } from "@intentic/base/format";
import { readTextIfExists } from "@intentic/base/fs";
import { parseJsonWith } from "@intentic/base/json";
import { execBounded } from "@intentic/base/process";
import { HOST_RESERVE_FILE, HOST_RESERVE_STALE_MS, type HostReserve, HostReserveSchema } from "@intentic/sandbox-contract/schemas/host-reserve";
import { explain, type Footnote, type Item, type Log } from "@intentic/local-agent";
import { buildRouteMap, type CommandContext } from "@stricli/core";
import { buildCommand, machineUi } from "../cli-ui.js";
import { ensureResident } from "../resident/resident.js";
import { listDistros, WINDOWS_SIDE } from "./wsl.js";
import { dailyBackupsOn, handToWindows, heldDistros, type MachineConfig, readMachineConfig, updateMachineConfig, windowsRoot, withChild } from "./machine.js";
import { hostHintDir, reserveGbOf, reserveSaid, runnerName, withReserveGb } from "../device/sandbox-rounds/host-reserve/host-reserve-plan.js";

// The commands that act on the PC as a whole rather than on this one environment of it.

const attach = buildCommand<Record<never, never>, [string]>({
    docs: { brief: "Keep a WSL distro's agent running from this PC's Windows side (the distro's own agent asks for this)" },
    parameters: {
        positional: { kind: "tuple", parameters: [{ brief: "The distro, as `wsl -l` names it", parse: String, placeholder: "distro" }] },
    },
    async func(this: CommandContext, _flags: Record<never, never>, distro: string) {
        const ui = machineUi(this.process);
        const failed = `${distro} is not kept running from here.`;
        if (!WINDOWS_SIDE) {
            throw new Error(explain(failed, "only the Windows side of a device keeps its WSL distros running."));
        }
        ui.act(`Keeping ${distro} running from this side`);
        const listed = await listDistros();
        if (listed === undefined) {
            throw new Error(explain(failed, "wsl.exe could not be asked which distros this device has."));
        }
        if (!listed.includes(distro)) {
            throw new Error(explain(failed, `WSL has no distro called ${distro}; it lists ${listed.join(", ") || "none"}.`));
        }
        const before = await heldDistros();
        await updateMachineConfig((config) => withChild(config, distro));
        await ensureResident(ui.note);
        ui.done(before.includes(distro) ? `${distro} is already kept running from here.` : `${distro}'s agent is kept running from here now.`);
    },
});

export const environmentRoutes = buildRouteMap({
    routes: { attach },
    docs: { brief: "How the environments of this PC (Windows and its WSL distros) run as one machine" },
});

// A distro running an agent is one the Windows side should hold up; its pidfile is the proof, read without booting it.
const HAS_RESIDENT_SH = `[ -x "$HOME/.intentic/machine/bin/intentic-machine" ] && [ -s "$HOME/.intentic/machine/machine.pid" ]`;

// Run by a Windows setup: distros whose agents started before this side existed are taken over, not left unsupervised.
export const adoptRunningDistros = async (log: Log): Promise<void> => {
    if (!WINDOWS_SIDE) {
        return;
    }
    const held = await heldDistros();
    const running = ((await listDistros({ running: true })) ?? []).filter((distro) => !held.includes(distro));
    for (const distro of running) {
        // one distro at a time; each is a wsl.exe round trip
        const has = await execBounded("wsl.exe", ["-d", distro, "--exec", "sh", "-c", HAS_RESIDENT_SH], { timeoutMs: 30_000 })
            .then(() => true)
            .catch(() => false);
        if (has) {
            // ditto
            await updateMachineConfig((config) => withChild(config, distro));
            log(`${distro} runs an agent too: it is kept running from this side now.`);
        }
    }
};

const onOff = (value: string): "on" | "off" => {
    if (value === "on" || value === "off") {
        return value;
    }
    throw new Error(`${value} is not on or off.`);
};

// The host reserve in GiB, or "default" for a tenth of the drive (sandbox-rounds/host-reserve/host-reserve-plan.ts).
const reserveGbWord = (value: string): number | "default" => {
    if (value === "default") {
        return value;
    }
    const gb = Number(value);
    if (value.trim() === "" || !Number.isFinite(gb) || gb < 0) {
        throw new Error(`${value} is not a number of GB, or default.`);
    }
    return gb;
};

export interface UpdatesFlags {
    readonly agent?: "on" | "off";
    readonly sandboxes?: "on" | "off";
    readonly backups?: "on" | "off";
    readonly tidy?: "on" | "off";
    readonly disk?: "on" | "off";
    readonly memory?: "on" | "off";
    readonly reserve?: number | "default";
}

// On is the resting state and is stored as the key's absence; only an explicit off is written down.
const switchedTo = (flag: "on" | "off" | undefined, stored: boolean | undefined): boolean | undefined =>
    flag === undefined ? stored : flag === "on" ? undefined : false;

// (2026-12-15) Off is the resting state of what takes disk the owner did not ask to give (daily backups): only an
// explicit on is written down, so a machine.json from before, where absence meant on, reads as off.
const switchedOnTo = (flag: "on" | "off" | undefined, stored: boolean | undefined): boolean | undefined =>
    flag === undefined ? (stored === true ? true : undefined) : flag === "on" ? true : undefined;

// The config with its switches set as asked, every other key as it was.
type SwitchedConfig = { -readonly [K in keyof MachineConfig]: MachineConfig[K] };

export const withSwitches = (config: MachineConfig, flags: UpdatesFlags): MachineConfig => {
    const { agentUpdates, sandboxUpdates, sandboxBackups, sandboxTidy, engineDiskRelief, memorySleep, ...rest } = config;
    const next: SwitchedConfig = rest;
    const agent = switchedTo(flags.agent, agentUpdates);
    const sandboxes = switchedTo(flags.sandboxes, sandboxUpdates);
    const backups = switchedOnTo(flags.backups, sandboxBackups);
    const tidy = switchedTo(flags.tidy, sandboxTidy);
    const disk = switchedTo(flags.disk, engineDiskRelief);
    const memory = switchedTo(flags.memory, memorySleep);
    if (agent !== undefined) {
        next.agentUpdates = agent;
    }
    if (sandboxes !== undefined) {
        next.sandboxUpdates = sandboxes;
    }
    if (backups !== undefined) {
        next.sandboxBackups = backups;
    }
    if (tidy !== undefined) {
        next.sandboxTidy = tidy;
    }
    if (disk !== undefined) {
        next.engineDiskRelief = disk;
    }
    if (memory !== undefined) {
        next.memorySleep = memory;
    }
    return flags.reserve === undefined ? next : withReserveGb(next, flags.reserve === "default" ? undefined : flags.reserve);
};

const updatesArgs = (flags: UpdatesFlags): string[] =>
    (["agent", "sandboxes", "backups", "tidy", "disk", "memory", "reserve"] as const).flatMap((flag) => {
        const value = flags[flag];
        return value === undefined ? [] : [`--${flag}`, String(value)];
    });

// Every switch is the PC's, kept on its root: a distro hands the command to its Windows side rather than keeping a copy.
export const updates = buildCommand<UpdatesFlags>({
    docs: {
        brief: "What this device does by itself: update its agent (the whole PC at once), download each sandbox's next image, back each sandbox up daily, tidy what swaps leave behind, clear the engine's disk when it runs short, keep a reserve of its drive free from runner sandboxes and put a sandbox nobody uses to sleep when memory runs short",
    },
    parameters: {
        flags: {
            agent: { kind: "parsed", parse: onOff, optional: true, brief: "Update the agent on this PC by itself when a release is published (on by default)" },
            sandboxes: {
                kind: "parsed",
                parse: onOff,
                optional: true,
                brief: "Download each sandbox's next update in the background, so applying it is a short restart (on by default)",
            },
            backups: {
                kind: "parsed",
                parse: onOff,
                optional: true,
                brief: "Back each sandbox up once a day onto this device's disk, one copy each, compressed and encrypted (off by default)",
            },
            tidy: {
                kind: "parsed",
                parse: onOff,
                optional: true,
                brief: "Once a day, clear the images, records and trash that swaps and removals leave behind; volumes are never deleted (on by default)",
            },
            disk: {
                kind: "parsed",
                parse: onOff,
                optional: true,
                brief: "When the engine's disk, or the drive under it, runs short, clear its build cache and dangling images, and when the disk is all but full its ballast; volumes are never touched, and the disk is watched and told either way (on by default)",
            },
            reserve: {
                kind: "parsed",
                parse: reserveGbWord,
                optional: true,
                brief: "GB of the drive under the engine's disk kept free for you and CI: runner sandboxes here take work only while it fits above it, and the heaviest is told to give back its disk when the drive falls under it (default: a tenth of the drive, 50 GB at least; Windows only for now)",
            },
            memory: {
                kind: "parsed",
                parse: onOff,
                optional: true,
                brief: "When this computer has been short of memory for ten minutes, put to sleep the sandbox nobody has used longest (an hour at least; never the only one running), one at a time while it stays short; opening it wakes it (on by default)",
            },
        },
    },
    async func(this: CommandContext, flags: UpdatesFlags) {
        const root = await windowsRoot();
        if (root !== undefined) {
            // The Windows side draws its own answer, and its own stop, on this terminal.
            if (handToWindows(root, ["updates", ...updatesArgs(flags)]) !== 0) {
                process.exitCode = 1;
            }
            return;
        }
        const ui = machineUi(this.process);
        if (updatesArgs(flags).length > 0) {
            ui.act("Changing what this device does by itself");
            await updateMachineConfig((config) => withSwitches(config, flags));
            ui.done("Saved. Each switch applies from the agent's next pass.");
        }
        const config = await readMachineConfig();
        ui.report("intentic · what this device does by itself");
        const rows = [...switchRows(config), reserveRow(config, await lastReserve(), Date.now())];
        ui.items(rows.map((row) => row.item));
        ui.later(rows.map((row) => row.later));
    },
});

// One switch of `updates`: its row, and the command that flips it.
interface SwitchRow {
    readonly item: Item;
    readonly later: Footnote;
}

const switchRow = (name: keyof UpdatesFlags, on: boolean, saidOn: string, saidOff: string): SwitchRow => ({
    item: { tone: on ? "ok" : "skip", name, meta: on ? saidOn : saidOff },
    later: [`turn ${name} ${on ? "off" : "on"}`, `intentic-machine updates --${name} ${on ? "off" : "on"}`],
});

// The reserve's last file, as the keeper wrote it; undefined where there is none (not Windows, or not written yet).
const lastReserve = async (): Promise<HostReserve | undefined> => {
    // a file that will not read leaves the report with the setting alone, which is all it then has.
    const text = await readTextIfExists(join(hostHintDir(), HOST_RESERVE_FILE)).catch(() => undefined);
    return text === undefined ? undefined : parseJsonWith(text, HostReserveSchema);
};

// The reserve's row: how much of the drive is kept, and by the keeper's last file, the runners' room and who is rejected.
// A file older than the contract's staleness is no reading. Pure.
export const reserveRow = (config: MachineConfig, file: HostReserve | undefined, now: number): SwitchRow => {
    const gb = reserveGbOf(config);
    const fresh = file !== undefined && now - file.at <= HOST_RESERVE_STALE_MS ? file : undefined;
    const { amount, how } = reserveSaid(gb, fresh?.driveTotalBytes);
    const kept = `${amount} of ${fresh?.drive ?? "the drive under the engine's disk"} kept free for you and CI (${how})`;
    const state =
        fresh === undefined
            ? "; runner sandboxes use only what is above it"
            : `; ${sizeLabel(fresh.driveFreeBytes)} free now, room for runners ${sizeLabel(fresh.allocation?.poolBytes ?? fresh.roomBytes)}${
                  fresh.rejected.length === 0 ? "" : `; rejected: ${fresh.rejected.map((rejection) => runnerName(rejection.slug)).join(", ")}`
              }`;
    return {
        item: { tone: fresh !== undefined && fresh.driveFreeBytes < fresh.reserveBytes ? "warn" : "ok", name: "reserve", meta: `${kept}${state}` },
        later: ["set the drive's reserve", "intentic-machine updates --reserve <GB|default>"],
    };
};

// Every switch, in the words of what it does while on and what happens instead while off. Pure.
export const switchRows = (config: MachineConfig): readonly SwitchRow[] => [
    switchRow("agent", config.agentUpdates !== false, "updated by itself, the whole device at once", "updated only when asked"),
    switchRow("sandboxes", config.sandboxUpdates !== false, "each next update downloads in the background", "each update downloads when it is taken"),
    switchRow(
        "backups",
        dailyBackupsOn(config),
        "each sandbox daily (a stopped one once after it ran), one copy each on this device, compressed and encrypted, never below 10% of its disk free",
        "none taken by themselves",
    ),
    switchRow("tidy", config.sandboxTidy !== false, "daily: old images, removed sandboxes' records, week-old trash", "left until tidied by hand"),
    switchRow("disk", config.engineDiskRelief !== false, "the engine's build cache and dangling images cleared when its disk runs short", "the engine's disk watched and told, never cleared by itself"),
    switchRow(
        "memory",
        config.memorySleep !== false,
        "a sandbox nobody has used for an hour put to sleep while this computer stays short of memory; opening it wakes it",
        "sandboxes kept up however short of memory this computer is",
    ),
];
