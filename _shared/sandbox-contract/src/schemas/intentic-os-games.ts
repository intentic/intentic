import { z } from "zod";
import { IntenticOsDisplayNameSchema } from "./intentic-os.js";

// WHAT A GAME IN FRONT GETS on Intentic OS (2026-12-28), one of its own settings (intentic-os.ts): what `ic os games` prints
// and is asked, held to the same golden (golden/intentic-os.json). All settings start off.
// HDMI and Bluetooth apply across the desktop after restart. The other options follow the foreground window.

/** Whose window makes its sandbox come first for the processors, the disk and memory: `fullscreen`, one that fills the
 *  screen. `front` also covers the focused window. `off` (default) leaves priority alone. */
export const IntenticOsComesFirstSchema = z.enum(["off", "fullscreen", "front"]);
export type IntenticOsComesFirst = z.infer<typeof IntenticOsComesFirstSchema>;

const offered = z.object({ available: z.boolean(), on: z.boolean() });

// `ic os games status --json`. `available` is whether this machine, or that screen, has it at all.
export const IntenticOsGamesScreenSchema = z.object({
    name: z.string().min(1),
    /** The screen waits for each picture; some flicker then. */
    adaptiveSync: offered,
    /** A picture is shown the moment it is ready, half over the one before. */
    tearing: z.boolean(),
});
export type IntenticOsGamesScreen = z.infer<typeof IntenticOsGamesScreenSchema>;
export const IntenticOsGamesSchema = z.object({
    first: IntenticOsComesFirstSchema,
    /** The machine's own fastest profile, on mains only: louder and warmer. */
    fullPower: offered,
    /** NVIDIA's power service in a laptop: the card gets the watts the processor leaves over. */
    nvidiaBoost: offered,
    relaxSplitLocks: z.boolean(),
    stopHung: z.boolean(),
    hdmiAwake: z.boolean(),
    fastBluetooth: z.boolean(),
    disableErtm: z.boolean(),
    screens: z.array(IntenticOsGamesScreenSchema),
    /** The sandbox that comes first now. */
    sandbox: z.string().nullable(),
});
export type IntenticOsGames = z.infer<typeof IntenticOsGamesSchema>;

/** What to change; at least one. The last two are about `screen`. */
export interface IntenticOsGamesChange {
    readonly first?: IntenticOsComesFirst | undefined;
    readonly fullPower?: boolean | undefined;
    readonly nvidiaBoost?: boolean | undefined;
    readonly relaxSplitLocks?: boolean | undefined;
    readonly stopHung?: boolean | undefined;
    readonly hdmiAwake?: boolean | undefined;
    readonly fastBluetooth?: boolean | undefined;
    readonly disableErtm?: boolean | undefined;
    readonly screen?: string | undefined;
    readonly adaptiveSync?: boolean | undefined;
    readonly tearing?: boolean | undefined;
}

export const icOsGamesStatusArgs = (): string[] => ["os", "games", "status", "--json"];
// Answers with the status after (`--json`).
export const icOsGamesSetArgs = (change: IntenticOsGamesChange): string[] => {
    const { first, screen, adaptiveSync, tearing } = change;
    const args = ["os", "games", "set"];
    const say = (flag: string, on: boolean | undefined): void => {
        if (on !== undefined) {
            args.push(flag, on ? "on" : "off");
        }
    };
    if (first !== undefined) {
        args.push("--first", IntenticOsComesFirstSchema.parse(first));
    }
    say("--full-power", change.fullPower);
    say("--nvidia-boost", change.nvidiaBoost);
    say("--relax-split-locks", change.relaxSplitLocks);
    say("--stop-hung", change.stopHung);
    say("--hdmi-awake", change.hdmiAwake);
    say("--fast-bluetooth", change.fastBluetooth);
    say("--disable-ertm", change.disableErtm);
    if ((screen === undefined) !== (adaptiveSync === undefined && tearing === undefined)) {
        throw new Error("variable refresh and tearing are about one screen, and a screen is named for one of them");
    }
    if (screen !== undefined) {
        args.push("--screen", IntenticOsDisplayNameSchema.parse(screen));
        say("--adaptive-sync", adaptiveSync);
        say("--tearing", tearing);
    }
    if (args.length === 3) {
        throw new Error("a change to what a game gets names at least one thing");
    }
    return [...args, "--json"];
};
