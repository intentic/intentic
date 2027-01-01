import { readFile } from "node:fs/promises";
import { arch, hostname, platform, release, type } from "node:os";
import { execBounded } from "@intentic/base/process";
import { homeDir } from "@intentic/local-agent";
import {
    DEVICE_FEATURE_APP_FILES,
    DEVICE_FEATURE_APPS,
    DEVICE_FEATURE_FILE_BROWSE,
    DEVICE_FEATURE_FILE_COPY,
    DEVICE_FEATURE_KEYRING,
    DEVICE_FEATURE_LOOPBACK_CATCH,
    DEVICE_FEATURE_POWER,
    DEVICE_FEATURE_PROGRAMS,
    DEVICE_FEATURE_PROJECT_DELIVERY,
    DEVICE_FEATURE_REACH,
    DEVICE_FEATURE_REACH_NETWORK,
    DEVICE_FEATURE_REMOTE,
    DEVICE_FEATURE_REMOTE_ICE,
    DEVICE_FEATURE_REMOTE_SERVICE,
    DEVICE_FEATURE_ADMIN_RUN,
    DEVICE_FEATURE_AUDIO,
    DEVICE_FEATURE_CAMERA,
    DEVICE_FEATURE_STACKS,
    DEVICE_FEATURE_STACKS_MANAGED,
    DEVICE_FEATURE_STACKS_INSPECT,
    DEVICE_FEATURE_STACKS_OPERATIONS,
    DEVICE_FEATURE_HOST_STATS,
    DEVICE_FEATURE_PHONE_LEASE,
    DEVICE_FEATURE_ROOM_LEDGER,
    DEVICE_FEATURE_CI_RUNNERS,
    DEVICE_FEATURE_WSL_MEMORY,
    DEVICE_FEATURE_POWER_RESTART,
    type DeviceFacts,
    type DeviceFeature,
} from "@intentic/sandbox-contract/schemas/hosts";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { type LinkReading, readLinks, readLinkStates, unreachableIn } from "../config.js";
import { rootsOf, rootsText } from "../policy.js";
import { shellFor } from "./shell.js";
import { listDistros, WINDOWS_SIDE, wslEnvironment } from "../../environments/wsl.js";
import { errorMessage } from "@intentic/base/errors";
import { dailyBackupsOn, readMachineConfig } from "../../environments/machine.js";
import { machineId } from "../../machine-id.js";
import { deviceFeatures, icOutOfDate, icOverrides, installedIc } from "./ic-binary.js";
import { sharedReading } from "./listing/ic-readings.js";
import { previousExit, thisRun } from "../../resident/last-exit.js";
import { MACHINE_VERSION } from "../../version.js";
import { readUpkeepSummary } from "../../upkeep/reconcile.js";
import { readIntenticOs } from "./os/os.js";
import { NO_DESKTOP_YET, runningBeforeSignIn } from "../session.js";
import { keyringAdvertised } from "../../keyring/feature.js";
import { remotedAdvertised } from "../remote/remoted-binary.js";
import { hostSettingsFacts, ownsReachSettings } from "../../reach/host-reach.js";
import { wslMemoryFacts } from "../../environments/wsl-memory/wsl-memory-watch.js";
import { describeCuaDriver } from "../../cua-driver/cua-driver-describe.js";
import { adminReadiness, adminRunsLines } from "./admin/admin-ready.js";
import { calling } from "../indicator.js";
import { engineDisk, engineFacts, engineGpus, engineRoomLines, FACTS_HELD_MS } from "./engine/engine-facts.js";

// What this device IS: without it an agent guesses (apt-get on Fedora, bash on Windows, paths outside its own
// boundary) and reports the refusal as a bug. Sent unprompted in the hello frame and on the sandbox's
// capability card.

// (2026-11-24) The facts are asked at every hello and every two minutes on every link, and each ask was a PowerShell
// (0.34 s of CPU on rog), a `docker info`, a `wsl.exe` and an `ic --version`. What they read changes with an OS update
// (which restarts the agent), a resized engine or a distro added: the OS name is kept for the process, a caption Windows
// did not give is asked again, and the engine (engine/engine-facts.ts) and the distros are kept FACTS_HELD_MS.

const parsePrettyName = (osRelease: string): string => {
    const line = osRelease.split(/\r?\n/).find((entry) => entry.startsWith("PRETTY_NAME="));
    if (line === undefined) {
        return "";
    }
    const raw = line.slice("PRETTY_NAME=".length).trim();
    if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
        return raw.slice(1, -1).replace(/\\(["$`\\])/g, "$1");
    }
    if (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2) {
        return raw.slice(1, -1);
    }
    return raw;
};

const readOsName = async (): Promise<{ readonly name: string; readonly sure: boolean }> => {
    if (platform() === "win32") {
        const { stdout } = await execBounded(
            "powershell.exe",
            ["-NoProfile", "-NonInteractive", "-Command", "(Get-CimInstance Win32_OperatingSystem).Caption"],
            // The agent that calls this has no console (see tools/sandboxes.ts); the runner asks for a windowless one
            // rather than being given a visible console by Windows. A WMI that does not answer must not hold the report.
            { timeoutMs: 30_000 },
        ).catch(() => ({ stdout: "" }));
        const caption = stdout.trim();
        return caption === "" ? { name: `Windows (${release()})`, sure: false } : { name: `${caption} (build ${release()})`, sure: true };
    }
    // /etc/os-release is the one file every modern distribution has, and PRETTY_NAME is the line humans use. Read
    // directly in-process instead of spawning a shell.
    const osRelease = await readFile("/etc/os-release", "utf8").catch(() => "");
    const pretty = parsePrettyName(osRelease).trim();
    return { name: pretty === "" ? `${type()} ${release()}` : `${pretty} (kernel ${release()})`, sure: pretty !== "" };
};

let osNamed: string | undefined;
let osNameInFlight: Promise<string> | undefined;
const osName = async (): Promise<string> => {
    if (osNamed !== undefined) {
        return osNamed;
    }
    osNameInFlight ??= readOsName()
        .then(({ name, sure }) => {
            if (sure) {
                osNamed = name;
            }
            return name;
        })
        .finally(() => {
            osNameInFlight = undefined;
        });
    return await osNameInFlight;
};

// Windows only: the distros `run_command`'s `in: "wsl:<name>"` can reach; absent, never guessed, where the listing fails.
const distrosReading = sharedReading(
    async () => {
        const distros = WINDOWS_SIDE ? await listDistros() : undefined;
        return distros === undefined || distros.length === 0 ? undefined : distros;
    },
    { heldMs: FACTS_HELD_MS, dropOnIcChange: false },
);
const wslDistros = async (): Promise<string[] | undefined> => await distrosReading.get();

// This machine's links as a count, from the stamp the resident agent keeps (device/config.ts) rather than from the
// sockets, since `describe` is answered on one of them and knows only its own. Which links count as unreachable is
// `unreachableIn`'s to say, so this and the drop that acts on it can never disagree about what is gone.
// Takes the reading rather than fetching it: the decision is what is worth pinning, and a pure one is pinnable without
// a filesystem. No stamp at all answers undefined rather than zero — an agent that has not stamped is not a tidy one.
// `held` is the sandboxes device.json still links to, when it could be read: a link a drop has just removed stays in the
// stamp until the agent's next pass, and counted, the card kept offering "Unlink them" for the links it had just
// dropped (2026-12-16, rog: 12-20 s).
export const linkFacts = (stamped: Readonly<Record<string, LinkReading>> | undefined, held?: ReadonlySet<string>): DeviceFacts["links"] => {
    if (stamped === undefined) {
        return undefined;
    }
    const kept = held === undefined ? stamped : Object.fromEntries(Object.entries(stamped).filter(([url]) => held.has(url)));
    const gone = unreachableIn(kept);
    const since = gone.map((link) => link.since);
    return {
        total: Object.keys(kept).length,
        unreachable: gone.length,
        ...(since.length === 0 ? {} : { unreachableSince: Math.min(...since) }),
    };
};

// What an intentic-remoted brings, where one can be had (remote/remoted-binary.ts): people's remote access, its
// lock-screen service and administrator runs on Windows alone (remote/remoted-service.ts), and the sandbox hearing this
// computer where remoted has a capture backend: Windows (WASAPI) and Linux (PulseAudio or PipeWire, a WSL distro's WSLg
// included). (2026-12-02) Its cameras under the same rule: remoted has a backend on Windows (Media Foundation) and Linux
// (V4L2); a computer with no camera lists none.
const remotedFeatures = (): DeviceFeature[] => {
    if (!remotedAdvertised()) {
        return [];
    }
    const os = platform();
    return [
        DEVICE_FEATURE_REMOTE,
        DEVICE_FEATURE_REMOTE_ICE,
        ...(os === "win32" ? [DEVICE_FEATURE_REMOTE_SERVICE, DEVICE_FEATURE_ADMIN_RUN] : []),
        ...(os === "win32" || os === "linux" ? [DEVICE_FEATURE_AUDIO, DEVICE_FEATURE_CAMERA] : []),
    ];
};

// Where administrator runs are advertised (remotedFeatures), what would stop one for the sandbox at `sandboxUrl`.
const adminRunsFor = async (sandboxUrl: string | undefined, log: (message: string) => void): Promise<DeviceFacts["adminRuns"]> =>
    platform() === "win32" && remotedAdvertised() ? await adminReadiness(sandboxUrl, log) : undefined;

// (2026-12-21) The platforms whose installed apps the apps tools read and install (tools/native-apps/).
const APPS_PLATFORMS: ReadonlySet<NodeJS.Platform> = new Set(["win32", "linux", "darwin"]);

// The tool sets this platform has: the CI runner tools on Linux alone (a WSL distro included), where runners are
// systemd units (tools/ci-runners/); the apps tools wherever they read the installed apps (tools/native-apps/), and an
// installer run from a file where one brings its own wizard, on Windows.
const platformToolFeatures = (): DeviceFeature[] => [
    ...(platform() === "linux" ? [DEVICE_FEATURE_CI_RUNNERS] : []),
    ...(APPS_PLATFORMS.has(platform()) ? [DEVICE_FEATURE_APPS] : []),
    ...(platform() === "win32" ? [DEVICE_FEATURE_APP_FILES] : []),
];

// `log` hears a failed read of the power settings, once until one works again (power/host-power.ts). `sandboxUrl` is the
// link's, whose key an administrator run must be signed with (admin/admin-ready.ts).
export const hostFacts = async (scopes: DeviceScopes, log: (message: string) => void = () => undefined, sandboxUrl?: string): Promise<DeviceFacts> => {
    // allow(silent-catch): an unreadable device.json is its own fault, said wherever it is written; the stamp alone answers here
    const holding = readLinks().then(
        (links) => new Set(links.map((link) => link.sandboxUrl)),
        () => undefined,
    );
    const [
        os,
        engine,
        disk,
        inventory,
        wsl,
        distros,
        stamped,
        features,
        upkeep,
        ic,
        intenticOs,
        keyring,
        settings,
        reachSupported,
        adminRuns,
        dailyBackups,
    ] = await Promise.all([
        osName(),
        engineFacts(),
        engineDisk(),
        engineGpus(),
        wslEnvironment(),
        wslDistros(),
        readLinkStates(),
        deviceFeatures(),
        readUpkeepSummary(),
        installedIc(),
        readIntenticOs(),
        keyringAdvertised(),
        hostSettingsFacts(log),
        ownsReachSettings(),
        adminRunsFor(sandboxUrl, log),
        dailyBackupsSwitch(log),
    ]);
    const links = linkFacts(stamped, await holding);
    // Read after deviceFeatures, which fetched (or failed to fetch) the current ic first.
    const stale = icOutOfDate();
    const facts: DeviceFacts = {
        machineId: machineId(),
        featuresAt: Date.now(),
        os,
        arch: arch(),
        shell: shellFor(platform()).label,
        home: homeDir(),
        roots: rootsOf(scopes),
        hostname: hostname(),
        ...(engine === undefined ? {} : { engine }),
        ...(wsl === undefined ? {} : { wsl }),
        ...(distros === undefined ? {} : { wslDistros: distros }),
        ...(links === undefined ? {} : { links }),
        // The installed ic reports its own features. This agent always advertises its compose stack tools, including
        // managed deploys, whole deploys it finishes by itself (stacks/operations/), stack_inspect and host_stats. A machine without Docker answers with Docker's own error.
        // The keyring is advertised only while it answers (keyring/feature.ts), remoted where it can be had
        // (remotedFeatures). The `power-stay-on` op on Windows' own side alone, the one environment whose power
        // plans the agent changes (power/apply.ts): a Linux or macOS fix needs root, and a WSL distro's are Windows'; so are the
        // `update-pause` and `before-sign-in` ops (power-restart), which answer Windows Update's restarts. The CI
        // runner and apps tools where their platform has them (platformToolFeatures). The ledger of what the sandboxes on
        // this computer share (sandbox-rounds/room-ledger/) on every side: a sandbox asks the card's own side first.
        features: [
            ...features,
            DEVICE_FEATURE_LOOPBACK_CATCH,
            DEVICE_FEATURE_PROJECT_DELIVERY,
            DEVICE_FEATURE_PROGRAMS,
            DEVICE_FEATURE_REACH_NETWORK,
            ...(reachSupported ? [DEVICE_FEATURE_REACH] : []),
            DEVICE_FEATURE_FILE_COPY,
            DEVICE_FEATURE_FILE_BROWSE,
            DEVICE_FEATURE_STACKS,
            DEVICE_FEATURE_STACKS_MANAGED,
            DEVICE_FEATURE_STACKS_INSPECT,
            DEVICE_FEATURE_STACKS_OPERATIONS,
            DEVICE_FEATURE_HOST_STATS,
            DEVICE_FEATURE_ROOM_LEDGER,
            DEVICE_FEATURE_PHONE_LEASE,
            ...(keyring ? [DEVICE_FEATURE_KEYRING] : []),
            ...remotedFeatures(),
            ...(WINDOWS_SIDE ? [DEVICE_FEATURE_POWER, DEVICE_FEATURE_WSL_MEMORY, DEVICE_FEATURE_POWER_RESTART] : []),
            ...platformToolFeatures(),
        ],
    };
    // (2026-12-09) The engine's disk and the GPUs it can hand a container, for the placement board's "does it fit"
    // (engine/engine-facts.ts says which environment of a computer reads which).
    if (disk !== undefined) {
        facts.disk = disk;
    }
    facts.gpusAt = inventory.at;
    if (inventory.gpus !== undefined) {
        facts.gpus = inventory.gpus;
    }
    // Why that list is short, when the ic under it could not be brought up to date.
    if (stale !== undefined) {
        facts.icOutOfDate = stale;
    }
    // What the last upkeep pass here found, put right and left (upkeep/reconcile.ts): counts and the first lines only.
    if (upkeep !== undefined) {
        facts.upkeep = upkeep;
    }
    // The same lines describe prints (agentLines), on the card the sandbox caches, so a reconnect says why it dropped.
    const previous = previousExit();
    if (previous !== undefined) {
        facts.previousExit = previous;
    }
    if (ic !== undefined) {
        facts.ic = { path: ic.path, version: ic.version, ...(ic.modified === undefined ? {} : { modified: ic.modified }) };
    }
    const overrides = icOverrides(process.env);
    if (overrides.length > 0) {
        facts.icOverrides = overrides;
    }
    // On Intentic OS, which edition, version and channel it boots (release.json): what tells the sandbox this box's OS is
    // its to manage, through the os_* tools.
    if (intenticOs !== undefined) {
        facts.intenticOs = intenticOs;
    }
    // (2026-12-08) Whether an administrator run could happen here for this link's sandbox, which refuses one that cannot
    // before asking the owner (admin/admin-ready.ts).
    if (adminRuns !== undefined) {
        facts.adminRuns = adminRuns;
    }
    return withHostReadings(facts, settings, wslMemoryFacts(), dailyBackups);
};

// (2026-12-15) The daily backup round's switch (sandbox-rounds/auto-backup.ts), for the editor's Backups section; unsaid
// when machine.json does not read, which `log` hears.
const dailyBackupsSwitch = (log: (message: string) => void): Promise<boolean | undefined> =>
    readMachineConfig().then(
        (config) => dailyBackupsOn(config),
        (error: unknown) => {
            log(`machine.json did not read, so whether daily backups are on is not said: ${errorMessage(error)}`);
            return undefined;
        },
    );

// What the computer's own settings say of it, where they were read.
const withHostReadings = (
    facts: DeviceFacts,
    settings: Awaited<ReturnType<typeof hostSettingsFacts>>,
    wslMemory: DeviceFacts["wslMemory"],
    dailyBackups: boolean | undefined,
): DeviceFacts => {
    if (settings?.reach !== undefined) {
        facts.reach = settings.reach;
    }
    const power = settings === undefined || !("power" in settings.here) ? undefined : settings.here.power;
    // (2026-11-22) What this computer's own power settings would do to work left running on it, said only by the
    // environment that owns them (Windows' own side, a Linux host, a Mac); absent in a WSL distro and until a read works.
    if (power !== undefined) {
        facts.power = power;
    }
    // (2026-11-26) The WSL VM's memory= and, when it is too big for this PC, the size proposed (environments/wsl-memory/wsl-memory-watch.ts):
    // Windows' own side's resident agent alone, once it has read .wslconfig.
    if (wslMemory !== undefined) {
        facts.wslMemory = wslMemory;
    }
    if (dailyBackups !== undefined) {
        facts.sandboxBackups = dailyBackups;
    }
    return facts;
};

const GIB = 1024 ** 3;

// The line describe adds about the WSL VM's size: too big for this PC (what was measured and proposed, and that it is the
// owner's to change on a card), or a new memory= not yet in force (the VM runs with what it started with until WSL
// restarts). Nothing where neither. Pure.
export const wslMemoryLines = (facts: Pick<DeviceFacts, "wslMemory" | "engine">): string[] => {
    const memory = facts.wslMemory;
    if (memory === undefined) {
        return [];
    }
    if (memory.fit !== undefined) {
        return [
            `WSL VM memory: ${memory.fit.text} Changing it is the owner's: the sandbox asks them on a card, and it takes effect only when WSL restarts, which restarts every sandbox on this PC, so do not edit ${memory.configPath} or run wsl --shutdown yourself.`,
        ];
    }
    // The engine runs a little under what memory= gives the VM (its kernel's own): only a gap past a GB is a size not yet in force.
    const running = facts.engine?.memoryBytes;
    if (memory.configuredGb !== undefined && running !== undefined && running / GIB - memory.configuredGb > 1) {
        return [
            `WSL VM memory: ${memory.configPath} sets memory=${memory.configuredGb}GB, but the VM still runs with ${(running / GIB).toFixed(1)} GiB: the new size takes effect when WSL restarts (wsl --shutdown), which restarts every sandbox on this PC. That is the owner's to do.`,
        ];
    }
    return [];
};

// The line describe adds where the power settings were read: what would stop work left running, in the agent's own
// sentences, and that they are the owner's to change (2026-11-22: the owner's decision; the sandbox asks on a card
// when booked work would be slept through), so a model that reads them does not reach for powercfg. Pure.
const powerLines = (facts: Pick<DeviceFacts, "power">): string[] => {
    if (facts.power === undefined) {
        return [];
    }
    if (facts.power.findings.length === 0) {
        return ["Power settings: nothing in this computer's own settings would put it to sleep or cut it off while work is left running."];
    }
    return [
        `Power settings (what this computer's own OS would do to work left running on it): ${facts.power.findings.map((finding) => finding.text).join(" ")} They are the owner's to change: the sandbox asks them on a card when work booked here would be slept through, so do not change them yourself.`,
    ];
};

// The line describe adds on Intentic OS, so the os_* tools are found. Pure.
const intenticOsLine = (facts: Pick<DeviceFacts, "intenticOs">): string[] =>
    facts.intenticOs === undefined
        ? []
        : [
              `Intentic OS: the ${facts.intenticOs.edition} edition, ${facts.intenticOs.version}, on the ${facts.intenticOs.channel} channel. os_status says what is staged and how this boot's health checks went; os_update, os_rollback, os_reboot and os_channel manage it through ic.`,
          ];

// The other environments of this same computer, and how a command crosses into them: the one fact about a Windows
// PC an agent cannot see from the tool list.
const environmentLines = (facts: DeviceFacts): string[] => {
    if (facts.wsl !== undefined) {
        return [
            `Environment: the WSL distro "${facts.wsl.distro}" on the Windows PC ${facts.hostname ?? hostname()}. The screen, the GUI and the clipboard are the Windows side's; run_command with in: "windows" runs PowerShell there (a Windows path as cwd, e.g. C:\\Users\\you). Windows drives are under /mnt here (C:\\ is /mnt/c).`,
        ];
    }
    if (facts.wslDistros !== undefined) {
        return [
            `WSL distros on this PC: ${facts.wslDistros.join(", ")}. run_command with in: "wsl:<name>" runs a command inside one through sh -lc, with no PowerShell quoting in the way; a distro's files are under \\\\wsl.localhost\\<name>\\ from here, and this PC's drives are under /mnt there. One Docker engine serves this PC and every distro on it.`,
        ];
    }
    return [];
};

// Which ic answers here and what steers it, and this agent's own run: the lines an agent otherwise hunts for with
// run_command (where is ic.exe, which version, is an IC_URL left over, why did the agent restart). Pure.
const agentLines = (
    ic: DeviceFacts["ic"],
    overrides: readonly string[],
    run: { readonly version: string; readonly startedAt?: string | undefined; readonly previous?: string | undefined },
): string[] => [
    `Agent: intentic-machine ${run.version}${run.startedAt === undefined ? "" : `, running since ${run.startedAt}`}; its own logs are read with device_logs`,
    ...(run.previous === undefined ? [] : [`Before it: ${run.previous}`]),
    ic === undefined
        ? "ic: none answers here (looked in ~/.intentic/ic/bin, /usr/local/bin and PATH)"
        : `ic: ${ic.version} at ${ic.path}${ic.modified === undefined ? "" : ` (written ${ic.modified})`}`,
    ...(overrides.length === 0 ? [] : [`Overrides in the agent's environment: ${overrides.join(", ")}`]),
];

// The agent-facing rendering. Includes the session type on Linux (Wayland vs X11 decides clipboard, screenshot
// and input idioms) and the machine's own name.
export const describeText = async (scopes: DeviceScopes): Promise<string> => {
    const [facts, cuaDriver] = await Promise.all([hostFacts(scopes, undefined, calling.getStore()?.sandboxUrl), describeCuaDriver()]);
    const session = platform() === "linux" ? `\nGraphical session: ${process.env["XDG_SESSION_TYPE"] ?? "none detected (headless)"}` : "";
    return (
        [
            `Device: ${hostname()}`,
            `OS: ${facts.os}`,
            `Architecture: ${facts.arch}`,
            `Shell for run_command: ${facts.shell}`,
            `Home: ${facts.home}`,
            `Folders you may read and write: ${rootsText(facts.roots)}`,
            ...environmentLines(facts),
            ...intenticOsLine(facts),
            `Permissions: run commands ${scopes.shell}, run destructive commands ${scopes.destructive}, write files ${scopes.write}, see the screen ${scopes.screen}, use the mouse and keyboard ${scopes.control}, manage sandboxes ${scopes.sandboxes}, run programs this sandbox sends ${scopes.programs}${platform() === "win32" ? `, run commands as administrator ${scopes.admin}` : ""}`,
            ...adminRunsLines(facts.adminRuns),
            ...agentLines(facts.ic, facts.icOverrides ?? [], { version: MACHINE_VERSION, startedAt: thisRun()?.startedAt, previous: facts.previousExit }),
            ...(runningBeforeSignIn() ? [`Session: none yet. ${NO_DESKTOP_YET}`] : []),
            ...cuaDriver,
            ...powerLines(facts),
            ...wslMemoryLines(facts),
            ...(facts.icOutOfDate === undefined ? [] : [facts.icOutOfDate]),
            // All a sandbox can use, so a reshape is asked for in numbers this engine has.
            ...(facts.engine === undefined
                ? []
                : [
                      `Docker engine: ${(facts.engine.memoryBytes / 1024 ** 3).toFixed(1)} GiB of memory, ${facts.engine.cpus} CPUs (all a sandbox can use: a CPU cap stops at the cores, and a memory cap past the memory is no cap)`,
                  ]),
            ...engineRoomLines(facts),
        ].join("\n") + session
    );
};
