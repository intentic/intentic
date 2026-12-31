import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { writeFileAtomic, writeFileAtomicSync } from "@intentic/base/fs";
import { parseJsonWith } from "@intentic/base/json";
import type { UpdateOutcome } from "@intentic/sandbox-contract/schemas/updates";
import type { Logger } from "pino";
import { z } from "zod";
import { opt } from "../../opt.js";
import { rebuilt } from "../rebuilt-parts.js";

// A RELEASE TAKEN WITHOUT A NEW CONTAINER (2026-12-31): the machine's `ic` puts the new program beside this one, and netd ends this
// process alone and starts that one (_hosts/ic/src/sandbox/switching.blood, _sandbox/netd/crates/netd/src/switching.blood). Neither
// does so unless the daemon that runs has said that it may, which is this file: its word, what netd and ic told it at its start, and
// what it keeps for the daemon after it. Off, nothing here is written and every release is a new container, as before.
//
// A hosted machine's file system is made from its image at every start, so what was put beside the image would be gone at the next
// one: it goes on with a new image. So does a container Docker Compose runs, whose image is the Compose file's.

const NETD_SWITCHES_ENV = "INTENTIC_NETD_SWITCHES";
const SWITCHED_BACK_ENV = "INTENTIC_SWITCHED_BACK";
const RESTART_WAITS_ENV = "INTENTIC_RESTART_WAITS";

// Read when this module loads, before the netd door forgets the daemon-only variables (bootstrap/daemon-env.ts).
const told = {
    switches: process.env[NETD_SWITCHES_ENV] === "1",
    back: process.env[SWITCHED_BACK_ENV],
    waits: process.env[RESTART_WAITS_ENV],
};

/** What a daemon ends with that another program takes the place of. Never 0: that ends netd, and the container with it. */
export const SWITCH_EXIT = 75;

/** Whether this daemon's program may be switched without a new container. */
export const switchesHere = (
    { sandbox }: { readonly sandbox: { readonly vm: boolean; readonly manager?: string | undefined } },
    netdSwitches: boolean = told.switches,
): boolean => netdSwitches && rebuilt("switch-in-place") && !sandbox.vm && sandbox.manager === undefined;

/**
 * What is quiet as the daemon asks for an update by itself: `daemon`, only what ending this process would cut, so never a new
 * container; `all`, everything, so a restart of the container that is due may happen too. A person's press says neither.
 */
export type SwitchQuiet = "daemon" | "all";

const WORD_PATH = "/run/intentic/switch.json";

/** Says that this daemon's program may be switched, and what is quiet now. */
export const offerSwitch = async (quiet?: SwitchQuiet, path: string = WORD_PATH): Promise<void> => {
    await mkdir(dirname(path), { recursive: true });
    await writeFileAtomic(
        path,
        `${JSON.stringify({ format: 1, ...opt("quiet", quiet), ...opt("quietAt", quiet === undefined ? undefined : Date.now()) })}\n`,
    );
};

/* WHAT WAITS FOR THE CONTAINER'S NEXT RESTART. The release this program is from changed the image's system part too, and its program
 * does without. ic says so in what the program is started with, and from when the sandbox may make that restart by itself. */

const RestartWaitsSchema = z.object({ what: z.string(), dueAt: z.number() });
export type RestartWaits = z.infer<typeof RestartWaitsSchema>;

export const restartWaits = (raw: string | undefined = told.waits): RestartWaits | undefined =>
    raw === undefined ? undefined : parseJsonWith(raw, RestartWaitsSchema);

/* THE PROGRAM AFTER THIS ONE WAS GIVEN UP. netd went back to this one, and says which it was and why. */

const SwitchedBackSchema = z.object({ at: z.number(), from: z.string().optional(), to: z.string().optional(), why: z.string() });
type SwitchedBack = z.infer<typeof SwitchedBackSchema>;

const switchedBack = (raw: string | undefined): SwitchedBack | undefined => (raw === undefined ? undefined : parseJsonWith(raw, SwitchedBackSchema));

/**
 * The host's last word on this sandbox's version, or netd's where that is newer: ic writes the same down once it looks, which may be
 * long after when the machine is asleep, and until then this daemon would be offered the program it was given back for.
 */
export const outcomeWithNetd = (said: UpdateOutcome | undefined, raw: string | undefined = told.back): UpdateOutcome | undefined => {
    const back = switchedBack(raw);
    if (back === undefined || (said !== undefined && said.at >= back.at)) {
        return said;
    }
    return { result: "rolled-back", verb: "update", at: back.at, ...opt("from", back.to), ...opt("to", back.from), reason: back.why };
};

/** One line of the log for a daemon that runs because the program after it was given up. */
export const reportSwitchedBack = (logger: Pick<Logger, "error">, raw: string | undefined = told.back): void => {
    const back = switchedBack(raw);
    if (back !== undefined) {
        logger.error(
            { gaveUp: back.from, running: back.to, why: back.why },
            "boot: running the program from before the last update, because the new one did not start or kept crashing",
        );
    }
};

/** The same for the restart record (system/boot/restarts/post-mortem.ts), off netd's own line. */
export const switchedBackText = (from: string, to: string | undefined, error: string | undefined): string =>
    `netd went back from the program ${from}${to === undefined ? "" : ` to ${to}`}${error === undefined ? "" : ` (${error})`}`;

/* A SECRET THE DEV SERVERS HOLD. They outlive this process, and call the daemon after it with what this one gave them, so where the
 * program may be switched the secret is the container's rather than the process's: readable by root alone, gone with the container. */

const TOKEN = /^[0-9a-f]{64}$/u;

export const lastingToken = (path: string): string => {
    const token = randomBytes(32).toString("hex");
    try {
        // allow(daemon-sync-io): boot-only, as the services are built, before the daemon serves anything
        const kept = readFileSync(path, "utf8").trim();
        if (TOKEN.test(kept)) {
            return kept;
        }
    } catch {
        // None kept yet, or none that can be read: a new one.
    }
    try {
        // allow(daemon-sync-io): boot-only, the same call
        writeFileAtomicSync(path, `${token}\n`, 0o600);
    } catch {
        // Nowhere to keep it, so it is this process's alone, as where nothing is switched.
    }
    return token;
};
export const PANEL_TOKEN_PATH = "/run/intentic/panel-token";
