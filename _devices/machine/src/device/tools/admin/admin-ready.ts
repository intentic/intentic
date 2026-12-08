import { errorMessage } from "@intentic/base/errors";
import { cachedAsync } from "@intentic/base/held";
import type { AdminRunsFacts } from "@intentic/sandbox-contract/schemas/hosts";
import { type AdminService, fetchSignKeys, machineRemotedService } from "../../remote/remoted-service.js";
import { type AdminOwnerStepReason, adminOwnerStep } from "./admin-run.js";

/* WHETHER AN ADMINISTRATOR RUN COULD HAPPEN HERE, SAID BEFORE ANYONE IS ASKED (2026-12-08). An admin run goes through
   remoted's lock screen and admin prompts service (admin-run.ts), and the sandbox asks the owner on a card for every one
   (host-command-guard.ts). Where that service was not set up, the owner said yes and the run was refused a minute later
   ("Not run: … not set up on this computer"): six conversations in two weeks, on jurek, rog and omen. So this agent
   reads the service's status (`intentic-remoted service status`, unelevated) and says in its facts, per link, what
   would stop a run whatever the owner answered: no service, one installed before administrator runs, or one that
   pins no key of the sandbox on this link. The sandbox refuses on it before raising a card (`adminBarred`), and describe
   says it up front. What only a run can find out (the helper not running in this session, nobody signed in, a protocol
   moved on) is left to the run.

   The status is read for every link at once and held STATUS_HELD_MS, and dropped when the service is changed through
   this agent (`forgetAdminReadiness`, router.ts), since the sandbox asks for the facts again right after. The sandbox's
   key is fetched from its own address, as an install fetches the key it pins (remoted-service.ts), and held KEY_HELD_MS.
   Anything not read is left out rather than guessed: no reading says nothing, and the run is the device's to refuse, as
   before. */

const STATUS_HELD_MS = 60_000;
const KEY_HELD_MS = 10 * 60_000;

/**
 * What stops an administrator run here for the sandbox whose signing key is `sandboxKey` (undefined: not known), from
 * the service's status; undefined where the status says nothing to go on. Pure.
 */
export const adminRunsFacts = (service: AdminService | undefined, sandboxKey: string | undefined): AdminRunsFacts | undefined => {
    if (service === undefined) {
        return undefined;
    }
    const barred = (reason: AdminOwnerStepReason): AdminRunsFacts => ({ available: false, reason, text: adminOwnerStep(reason) });
    if (!service.installed) {
        return barred("not-installed");
    }
    // A remoted that does not say is older than administrator runs itself; the run finds out.
    if (service.adminRuns === false) {
        return barred("outdated");
    }
    if (service.pinnedKeys === undefined ? service.keys === 0 : service.pinnedKeys.length === 0) {
        return barred("untrusted");
    }
    if (service.pinnedKeys !== undefined && sandboxKey !== undefined && !service.pinnedKeys.includes(sandboxKey)) {
        return barred("untrusted");
    }
    return { available: true };
};

const statusReading = cachedAsync<"", AdminService | undefined>({ ttlMs: STATUS_HELD_MS, maxEntries: 1 });
const keyReading = cachedAsync<string, string | undefined>({ ttlMs: KEY_HELD_MS, maxEntries: 32 });

// Held as an answer when it fails too, so a computer with no remoted to ask is not asked again on every facts call; said
// once until a read works again.
let failing = false;
const readService = async (log: (message: string) => void): Promise<AdminService | undefined> => {
    try {
        const service = await machineRemotedService().admin(log);
        failing = false;
        return service;
    } catch (error) {
        if (!failing) {
            log(`Could not read whether the lock screen and admin prompts service is set up: ${errorMessage(error).split("\n")[0] ?? ""}`);
        }
        failing = true;
        return undefined;
    }
};

const readSandboxKey = async (sandboxUrl: string): Promise<string | undefined> => {
    try {
        return (await fetchSignKeys(sandboxUrl)).sign;
    } catch {
        // allow(silent-catch): an unknown key leaves trust unjudged, so the run is the device's to refuse as before
        return undefined;
    }
};

// A link's address the sandbox's keys can be fetched from; the local MCP's stand-in ("local") is none.
const fetchable = (sandboxUrl: string | undefined): sandboxUrl is string => sandboxUrl !== undefined && URL.canParse(sandboxUrl);

/** What would stop an administrator run here for the sandbox at `sandboxUrl`, for the facts and describe. */
export const adminReadiness = async (sandboxUrl: string | undefined, log: (message: string) => void): Promise<AdminRunsFacts | undefined> => {
    const service = await statusReading.get("", async () => await readService(log));
    const pinned = service?.pinnedKeys;
    const key = pinned === undefined || pinned.length === 0 || !fetchable(sandboxUrl) ? undefined : await keyReading.get(sandboxUrl, async () => await readSandboxKey(sandboxUrl));
    return adminRunsFacts(service, key);
};

/** Forgets the held status: the service was just set up or removed through this agent. */
export const forgetAdminReadiness = (): void => statusReading.clear();

/** The line describe adds where an administrator run cannot happen here whatever the owner answers. Pure. */
export const adminRunsLines = (facts: AdminRunsFacts | undefined): string[] =>
    facts === undefined || facts.available
        ? []
        : [
              `Running commands as administrator (run_command's admin): not possible on this computer yet, so a call is refused before the owner is asked. ${facts.text ?? ""}`.trimEnd(),
          ];
