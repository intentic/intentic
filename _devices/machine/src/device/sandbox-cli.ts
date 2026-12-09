import { buildRouteMap, type CommandContext, type FlagParametersForType } from "@stricli/core";
import type { Footnote, Item, Ui } from "@intentic/local-agent";
import { buildCommand, machineUi } from "../cli-ui.js";
import { runLogPath } from "../config.js";
import { type MachineConfig, readMachineConfig, updateMachineConfig } from "../environments/machine.js";
import { ensureResident } from "../resident/resident.js";
import { runIcAttached } from "./tools/sandboxes.js";
import { sleepMinutesOf, withSleepMinutes } from "./sandbox-rounds/sleep.js";

// `intentic-machine sandbox <verb> [slug]`: ic's own sandbox verbs, passed through, so a sandbox on this device can be
// looked at and repaired from the agent's CLI when no browser can reach it (the one it runs in is down, say). Nothing
// is decided here: ic prints what it prints, straight to this terminal, and its exit code is this command's.

// The flags each verb passes on, as stricli parsed them: a boolean is its bare flag, a value follows its flag.
type PassedFlags = Readonly<Record<string, boolean | string | undefined>>;

const kebab = (name: string): string => name.replaceAll(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

// The argv for one verb. Pure, so the spelling of every flag is asserted without an ic.
export const icPassArgs = (verb: string, slug: string | undefined, flags: PassedFlags): string[] => [
    "sandbox",
    verb,
    ...(slug === undefined ? [] : [slug]),
    ...Object.entries(flags).flatMap(([name, value]) => {
        if (value === undefined || value === false) {
            return [];
        }
        return value === true ? [`--${kebab(name)}`] : [`--${kebab(name)}`, value];
    }),
];

const pass = async (verb: string, slug: string | undefined, flags: PassedFlags): Promise<void> => {
    process.exitCode = await runIcAttached(icPassArgs(verb, slug, flags));
};

const SLUG = { brief: "The sandbox (omit when this device runs exactly one)", parse: String, optional: true, placeholder: "slug" } as const;

// One verb that takes an optional slug and the flags given, all passed through.
const verbCommand = <F extends PassedFlags>(verb: string, brief: string, flags: FlagParametersForType<F>) =>
    buildCommand<F, [string | undefined]>({
        docs: { brief },
        parameters: { flags, positional: { kind: "tuple", parameters: [SLUG] } },
        async func(this: CommandContext, given: F, slug: string | undefined) {
            await pass(verb, slug, given);
        },
    });

const json = { kind: "boolean", optional: true, brief: "Answer in JSON, as programs read it" } as const;
const skipPreflight = {
    kind: "boolean",
    optional: true,
    brief: "Swap without first running the target image's state conversions against read-only copies of its data",
} as const;

// A type rather than an interface: it is read as a record of flags (PassedFlags), which an interface never is.
type JsonFlags = {
    readonly json?: boolean;
};

const list = buildCommand<JsonFlags>({
    docs: { brief: "List the sandboxes on this device" },
    parameters: { flags: { json } },
    async func(this: CommandContext, given: JsonFlags) {
        await pass("list", undefined, given);
    },
});

type UpdateFlags = {
    readonly channel?: string;
    readonly force?: boolean;
    readonly recreate?: boolean;
    readonly skipPreflight?: boolean;
};

type RollbackFlags = {
    readonly to?: string;
    readonly skipPreflight?: boolean;
};

type LogsFlags = {
    readonly tail?: string;
};

type BackupFlags = {
    readonly auto?: boolean;
    readonly json?: boolean;
};

type FixFlags = {
    readonly code?: string;
    readonly auto?: boolean;
    readonly yes?: boolean;
    readonly accept?: string;
    readonly json?: boolean;
    readonly source?: string;
};

// A positive whole number, as ic's `--tail` takes it; anything else is refused here rather than by ic's usage text.
const lineCount = (value: string): string => {
    if (!/^\d+$/.test(value) || Number(value) === 0) {
        throw new Error(`${value} is not a number of lines.`);
    }
    return value;
};

/* THE KEEPER'S SWITCH (sandbox-rounds/keeper.ts), kept in this environment's machine.json: on is the resting state,
   stored as the key's absence, and only an explicit off is written down, as the `updates` switches are. It is this
   environment's own rather than the PC's, since the keeper acts on the sandboxes this environment's ic keeps. */

type KeeperWord = "on" | "off" | "status";

const keeperWord = (value: string): KeeperWord => {
    if (value === "on" || value === "off" || value === "status") {
        return value;
    }
    throw new Error(`${value} is not on, off or status.`);
};

// The config with the keeper switched as asked, every other key as it was. Pure, so what is written is asserted.
export const withKeeper = (config: MachineConfig, on: boolean): MachineConfig => {
    const { sandboxKeeper: _was, ...rest } = config;
    return on ? rest : { ...rest, sandboxKeeper: false };
};

// A switch's state as a report draws it: its row, the sentence the row is too short for, and what to type next.
export interface SwitchStatus {
    readonly item: Item;
    readonly said: string;
    readonly later: readonly Footnote[];
}

export const keeperStatus = (on: boolean): SwitchStatus =>
    on
        ? {
              item: { tone: "ok", name: "keeper", meta: "on" },
              said: `When a sandbox on this device stops answering, half a minute after this agent starts, and every five minutes, this agent runs ic's fix in its automatic mode: it starts Docker Desktop, starts a sandbox nobody stopped on purpose, restarts one whose registration gave up and tidies a full disk. A fix that needs your yes is only reported. What it did is in ${runLogPath}.`,
              later: [
                  ["answer the fixes that ask", "intentic-machine sandbox fix"],
                  ["turn it off", "intentic-machine sandbox keeper off"],
              ],
          }
        : {
              item: { tone: "skip", name: "keeper", meta: "off" },
              said: "Nothing brings this device's sandboxes back by itself.",
              later: [
                  ["fix them now", "intentic-machine sandbox fix"],
                  ["turn it back on", "intentic-machine sandbox keeper on"],
              ],
          };

// What a switch's report draws, after its header.
const drawSwitch = (ui: Ui, status: SwitchStatus): void => {
    ui.items([status.item]);
    ui.note(status.said);
    ui.later(status.later);
};

const keeper = buildCommand<Record<never, never>, [KeeperWord | undefined]>({
    docs: { brief: "Whether this agent brings this device's sandboxes back by itself (`ic sandbox fix --auto`): on, off, or status" },
    parameters: {
        positional: {
            kind: "tuple",
            parameters: [{ brief: "on, off or status (status unless given)", parse: keeperWord, optional: true, placeholder: "on|off|status" }],
        },
    },
    async func(this: CommandContext, _flags: Record<never, never>, word: KeeperWord | undefined) {
        const ui = machineUi(this.process);
        if (word === "on" || word === "off") {
            ui.act(word === "on" ? "Turning the keeper on" : "Turning the keeper off");
            await updateMachineConfig((config) => withKeeper(config, word === "on"));
            // The keeper is one reason the agent stays resident on a device with nothing linked: on starts it for the
            // sandboxes here, off lets it go when they were all it had (resident.ts, keptSandboxes).
            await ensureResident(ui.note);
            ui.done(word === "on" ? "The keeper is on." : "The keeper is off.");
            ui.later(keeperStatus(word === "on").later.slice(1));
            return;
        }
        ui.report("intentic · sandbox keeper");
        drawSwitch(ui, keeperStatus((await readMachineConfig()).sandboxKeeper !== false));
    },
});

export const sleepStatus = (minutes: number): SwitchStatus =>
    minutes === 0
        ? {
              item: { tone: "skip", name: "sleep", meta: "off" },
              said: "Every sandbox on this device stays up until somebody stops it.",
              later: [["turn it back on", "intentic-machine sandbox sleep-after 30"]],
          }
        : {
              item: { tone: "ok", name: "sleep", meta: `after ${minutes} min` },
              said: `A sandbox on this device that nobody has needed for that long (no editor open on it, no agent working, no terminal typed in, no app of it open) is stopped by the keeper, and starts again by itself when somebody opens it. One that nothing has run in since it started sleeps after half that (${Math.floor(minutes / 2)} min).`,
              later: [["keep them all up", "intentic-machine sandbox sleep-after off"]],
          };

/* HOW LONG AN UNNEEDED SANDBOX STAYS UP (sandbox-rounds/sleep.ts), in this environment's machine.json beside the
   keeper's switch: the default is stored as the key's absence, `off` as 0. */

type SleepWord = { readonly minutes: number } | "status";

// A whole number of minutes, `off`, or `status`; anything else is refused here rather than written.
export const sleepWord = (value: string): SleepWord => {
    if (value === "status") {
        return value;
    }
    if (value === "off") {
        return { minutes: 0 };
    }
    if (/^\d+$/.test(value) && Number(value) <= 7 * 24 * 60) {
        return { minutes: Number(value) };
    }
    throw new Error(`${value} is not a number of minutes, off or status.`);
};

const sleepAfter = buildCommand<Record<never, never>, [SleepWord | undefined]>({
    docs: { brief: "After how many minutes nobody needs a sandbox the keeper puts it to sleep (it wakes when opened): minutes, off, or status" },
    parameters: {
        positional: {
            kind: "tuple",
            parameters: [{ brief: "minutes, off or status (status unless given)", parse: sleepWord, optional: true, placeholder: "minutes|off|status" }],
        },
    },
    async func(this: CommandContext, _flags: Record<never, never>, word: SleepWord | undefined) {
        const ui = machineUi(this.process);
        if (word !== undefined && word !== "status") {
            ui.act(word.minutes === 0 ? "Turning sandbox sleep off" : `Setting sandbox sleep to ${word.minutes} min`);
            await updateMachineConfig((config) => withSleepMinutes(config, word.minutes));
            ui.done(word.minutes === 0 ? "Sandboxes on this device no longer sleep." : `A sandbox nobody needs sleeps after ${word.minutes} min.`);
            ui.later(sleepStatus(word.minutes).later);
            return;
        }
        ui.report("intentic · sandbox sleep");
        drawSwitch(ui, sleepStatus(sleepMinutesOf(await readMachineConfig())));
    },
});

export const sandboxRoutes = buildRouteMap({
    routes: {
        list,
        start: verbCommand<Record<never, never>>("start", "Start a sandbox and its tunnel (a parked one included), applying a shape saved for its next restart", {}),
        stop: verbCommand<Record<never, never>>("stop", "Stop a sandbox and its tunnel", {}),
        sleep: verbCommand<Record<never, never>>("sleep", "Put a sandbox to sleep now: stopped, and started again by itself when somebody opens it", {}),
        restart: verbCommand<Record<never, never>>("restart", "Restart a sandbox and its tunnel, applying a shape saved for its next restart", {}),
        update: verbCommand<UpdateFlags>(
            "update",
            "Update a sandbox onto the newest image of its release channel, keeping its files and history: a release that changes only Intentic's own code goes into the running sandbox and restarts its daemon, any other recreates the container",
            {
                channel: { kind: "parsed", parse: String, optional: true, brief: "Move onto a release channel and stay there (e.g. stable)" },
                force: { kind: "boolean", optional: true, brief: "Update a sandbox built from a checkout anyway, leaving its local image behind" },
                recreate: { kind: "boolean", optional: true, brief: "Recreate the container even when the release could go into the running sandbox" },
                skipPreflight,
            },
        ),
        rollback: verbCommand<RollbackFlags>("rollback", "Put a sandbox back on the version it ran before, or on an older one kept on this device", {
            to: { kind: "parsed", parse: String, optional: true, brief: "The version or image to go back to (`versions` lists them)" },
            skipPreflight,
        }),
        versions: verbCommand<JsonFlags>("versions", "The versions a sandbox can go back to on this device", { json }),
        logs: verbCommand<LogsFlags>("logs", "The tail of a sandbox's own log, both streams", {
            tail: { kind: "parsed", parse: lineCount, optional: true, brief: "How many of the last lines to print (200 unless given)" },
        }),
        doctor: verbCommand<Record<never, never>>("doctor", "Check every link of a sandbox's reachability chain and name what is broken, with its fix", {}),
        watch: verbCommand<JsonFlags>("watch", "Finish or undo an interrupted swap, and judge a new version on probation (every sandbox unless one is named)", {
            json,
        }),
        backup: verbCommand<BackupFlags>("backup", "Back a sandbox up now, encrypted, on this device", {
            auto: { kind: "boolean", optional: true, brief: "Skip it when one ran recently, the disk is low or a swap is in flight, as the daily backup does" },
            json,
        }),
        backups: verbCommand<JsonFlags>("backups", "The backups this device holds of a sandbox", { json }),
        fix: verbCommand<FixFlags>(
            "fix",
            "Check every layer a sandbox needs on this device, fix what is safe and ask before anything else (every sandbox unless one is named)",
            {
                code: { kind: "parsed", parse: String, optional: true, brief: "The fix code from the browser's recovery panel, so that page follows this run" },
                auto: { kind: "boolean", optional: true, brief: "Apply only the fixes that need no yes and report the rest, as the keeper does" },
                yes: { kind: "boolean", optional: true, brief: "Say yes to every fix that asks" },
                accept: { kind: "parsed", parse: String, optional: true, brief: "Say yes to these checks' fixes only, by id, comma-separated" },
                json,
                source: { kind: "parsed", parse: String, optional: true, brief: "Who the report names as asking: agent, command or app" },
            },
        ),
        keeper,
        "sleep-after": sleepAfter,
    },
    docs: { brief: "Look at and repair the sandboxes on this device without a browser: ic's own verbs, passed through" },
});
