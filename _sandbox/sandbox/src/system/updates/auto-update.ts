import { serialLock } from "@intentic/base/async";
import type { AutoUpdate, AutoUpdateHold, AutoUpdateInput } from "@intentic/sandbox-contract/schemas/updates";
import type { DeviceFlowLine, DeviceSandboxFlow } from "@intentic/sandbox-contract/schemas/devices";
import type { StagedUpdate } from "@intentic/sandbox-contract/schemas/system";
import { isNewer } from "@intentic/sandbox-contract/state/versions";
import type { RestartResume } from "../restart-resume.js";
import { askedRestart } from "../restart-resume.js";
import { opt } from "../../opt.js";
import { pacedPoll, type QuietActivity, quietHolds, switchHolds } from "../../seams/restart/quiet-holds.js";
import type { RestartWaits, SwitchQuiet } from "../../seams/restart/switch-in-place.js";
import type { UpdatePolicy, UpdatePolicyFile } from "./update-policy.js";
import { errorMessage } from "@intentic/base/errors";

// Apply only an already-staged update after visible work is idle and a cancellable countdown has allowed queued turns to start.
// Use the normal Update action with restart-resume and record the automatic swap; reset the in-memory wait on other restarts.
// Exclude breaking, skipped, preflight-refused, rolled-back/restored or superseded releases: automation must not download during downtime.
// Under guardrails that ask before a restart (`sandbox.restart`), wait for the press. (2026-12-19) The machine is the
// connected device's `ic`, or for a hosted sandbox the platform (bootstrap/update-when-quiet.ts, hosted-self-change.ts).
// (2026-12-31) An update the machine puts in without a new container (`way: switch`) ends only this process, so it waits only for
// what that would cut. What such updates leave for the container's next restart is taken in one restart of its own, once it is due
// and nothing here would feel it. Off (seams/rebuilt-parts.ts `switch-in-place`), no update says it is one of those.

// How often the moment is looked for while an update waits. Turns end at their own pace; a few seconds more cost nothing.
// Only while one waits (2026-12-07): with nothing to take, a look comes from what can change that (the host's markers
// changing on /history, a release found, the owner's switch, presence), and an idle sandbox does not wake every 15 s.
const POLL_MS = 15_000;
// The countdown once nothing holds it: seen by a person still connected (an editor left open), and a settle for the
// sandbox nobody is connected to, so a turn queued behind the one that just ended starts and holds the update again.
const COUNTDOWN_SEEN_MS = 90_000;
const COUNTDOWN_UNSEEN_MS = 60_000;
// How long this process may outlive a machine stream that stopped without a word before that stop was not the cutover.
const CUTOVER_GRACE_MS = 3 * 60_000;
// A try that did not take is tried again later, each time later still: a machine refusing for a reason (low disk, a swap
// of its own under way) is not helped by being asked every minute.
const RETRY_MS = [60 * 60_000, 3 * 60 * 60_000, 6 * 60 * 60_000, 12 * 60 * 60_000, 24 * 60 * 60_000] as const;
// How often an unknown machine is asked after rather than read from what is held: a laptop asleep costs a round trip.
const MACHINE_LOOK_MS = 5 * 60_000;
// How early a countdown's own timer may fire and still be its moment.
const TIMER_SLACK_MS = 1_000;

const LOST = "Lost contact with the machine before this sandbox restarted. It may still have updated; if not, it is tried again later.";
const UNSAID = "The machine finished without restarting this sandbox.";

// A version as release versions are compared (version-check.ts): without the tag's `v`.
const bare = (version: string): string => version.replace(/^v/, "");

// What there is to take, as the daemon reads it: the host's staged marker and download, and the releases it knows.
export interface AutoUpdateOffer {
    // This build's version; undefined on a build that does not know it, which takes nothing.
    readonly running: string | undefined;
    readonly staged: StagedUpdate | undefined;
    // A download running on the machine right now: it is restaging, so what is staged may be about to be replaced.
    readonly preparing: boolean;
    readonly latest: string | undefined;
    readonly skipped: string | undefined;
    // The version the machine last tried and gave up on (its own outcome: restored, or rolled back by the probation
    // watch), as it named it. The staged marker survives a swap that is undone, and this process is the restored one,
    // with none of the last try's memory: without this it would hand the machine the same update again.
    readonly givenUp: string | undefined;
    // Whether any release in the gap takes something away from developers (release-notes.ts breakingNotes), on a sandbox
    // that something was built on (bootstrap/built-on-here.ts).
    readonly breaking: boolean;
    // What earlier updates left for the container's next restart (switch-in-place.ts restartWaits).
    readonly waits?: RestartWaits | undefined;
}

// What this would take now: a release, by a switch of the program or a new container, or the restart that has come due.
interface Taking {
    readonly way: "switch" | "replace" | "restart";
    // The version it ends on.
    readonly version: string;
}

/** The version a staged update would move this sandbox onto, when it is one to take by itself; undefined otherwise. */
export const takeableVersion = (offer: AutoUpdateOffer): string | undefined => {
    const { running, staged, latest } = offer;
    if (running === undefined || staged === undefined || offer.preparing || staged.plan?.ok === false) {
        return undefined;
    }
    // A staged build that did not say what it is is the release on offer, as the update card reads it.
    const named = staged.version ?? latest;
    if (named === undefined) {
        return undefined;
    }
    const version = bare(named);
    if (!isNewer(version, bare(running)) || version === offer.skipped) {
        return undefined;
    }
    // The machine just went back from it: the next try is a person's (the card's Try again), never a restart loop.
    if (offer.givenUp !== undefined && bare(offer.givenUp) === version) {
        return undefined;
    }
    // Overtaken by a newer release: the swap would pull the moved tag and download it, minutes instead of seconds.
    return latest !== undefined && isNewer(bare(latest), version) ? undefined : version;
};

/**
 * The update to take by itself, else the restart that is due. That one is asked for as an update too, which moves onto the newest
 * release there is: so only while that is the one that runs, and never onto one the owner skipped or the machine gave up on.
 */
export const takingOf = (offer: AutoUpdateOffer, now: number): Taking | undefined => {
    const version = takeableVersion(offer);
    if (version !== undefined) {
        return { version, way: offer.staged?.way === "switch" ? "switch" : "replace" };
    }
    const { waits, running, latest, preparing } = offer;
    const newest = running !== undefined && latest !== undefined && !isNewer(bare(latest), bare(running));
    return waits !== undefined && waits.dueAt <= now && newest && !preparing ? { version: bare(running), way: "restart" } : undefined;
};

// What is going on in this sandbox right now, as the moment is judged (seams/restart/quiet-holds.ts).
export interface AutoUpdateActivity extends QuietActivity {
    // What ending this process alone would cut, by name (quiet-now.ts switchWork); absent where that is never asked.
    readonly cut?: readonly string[];
    // Editor connections of any kind, on screen or not: whether a countdown has anyone to be seen by.
    readonly connected: number;
}

interface HoldFacts {
    readonly activity: AutoUpdateActivity;
    readonly breaking: boolean;
    // The owner's guardrails ask before this sandbox restarts (`sandbox.restart`, Secure): every update is their press.
    readonly asks?: boolean | undefined;
    readonly pausedUntil: number | undefined;
    readonly host: string | undefined;
    readonly retryAt: number | undefined;
    // When this update started waiting, which decides how long a busy terminal may still hold it.
    readonly waitingSince: number;
    readonly now: number;
    readonly way?: Taking["way"];
}

/** Everything keeping a staged update waiting, the one most likely to last first; empty means now is the moment. */
export const holdsOf = ({ activity, breaking, asks, pausedUntil, host, retryAt, waitingSince, now, way }: HoldFacts): AutoUpdateHold[] => {
    const holds: AutoUpdateHold[] = [];
    if (breaking) {
        holds.push({ kind: "consent" });
    }
    if (asks === true) {
        holds.push({ kind: "guardrails" });
    }
    if (pausedUntil !== undefined && pausedUntil > now) {
        holds.push({ kind: "paused", until: pausedUntil });
    }
    if (host === undefined) {
        holds.push({ kind: "machine" });
    }
    if (retryAt !== undefined && retryAt > now) {
        holds.push({ kind: "retry", until: retryAt });
    }
    return [
        ...holds,
        ...(way === "switch" ? switchHolds(activity.cut ?? activity.working, activity.dueAt, now) : quietHolds(activity, waitingSince, now)),
    ];
};

// What the machine is told is quiet. Nothing at all lets it make a restart that is due with the update; a new container has waited
// for that already, as long as anything holds it.
const quietOf = (taking: Taking, activity: AutoUpdateActivity, now: number): SwitchQuiet =>
    taking.way !== "switch" || quietHolds(activity, now, now).length === 0 ? "all" : "daemon";

interface AutoUpdateDeps {
    readonly offer: () => Promise<AutoUpdateOffer>;
    readonly activity: () => Promise<AutoUpdateActivity>;
    readonly policy: UpdatePolicyFile;
    // The connected machine running this sandbox: `fresh` asks the machines rather than reading what is held.
    readonly host: (fresh: boolean) => Promise<string | undefined>;
    // The swap relayed to the machine, as the Update button relays it (device-reports.ts manageDeviceSandbox).
    readonly relay: (host: string, flow: DeviceSandboxFlow) => AsyncIterable<DeviceFlowLine>;
    // Tells the machine's `ic` what is quiet, just before the update is handed over, and takes that back when it did not happen
    // (switch-in-place.ts offerSwitch). Absent where no program is switched.
    readonly tellQuiet?: (quiet: SwitchQuiet | undefined) => Promise<void>;
    readonly restartResume: RestartResume;
    // Whether the owner's guardrails ask before this sandbox restarts (`sandbox.restart`), read at each look: then the
    // update waits for a person's press however quiet the sandbox is (2026-12-19, "Secure keeps asking"). Absent, never.
    readonly asks?: () => boolean;
    // This sandbox's name on its machine.
    readonly slug: string;
    // The state moved: every page is told (the `update` runtime domain), wherever its reader is.
    readonly changed: () => void;
    // The owner switched it on, which is also asking whether a release is out: look for one now (version-check.ts
    // checkLatestNow), not at the next hourly refresh. A release found reaches it through its poke.
    readonly lookForRelease?: () => void;
    readonly logger: { readonly info: (fields: object, message: string) => void; readonly warn: (fields: object, message: string) => void };
    // Whether something pokes it when the host's markers change (update-when-quiet.ts watchUpdateMarkers): then nothing
    // is polled while there is nothing to take. Absent, the poll runs throughout, as before the watch.
    readonly markersWatched?: boolean;
}

// The owner's switch, kept; switching it on also looks for a release now.
const setSwitch = async (deps: AutoUpdateDeps, enabled: boolean | undefined): Promise<void> => {
    if (enabled === undefined) {
        return;
    }
    await deps.policy.setAuto(enabled);
    if (enabled) {
        deps.lookForRelease?.();
    }
};

export interface AutoUpdater {
    // Where it stands, as /info carries it.
    readonly state: () => Promise<AutoUpdate>;
    // The owner's say; answers with where it stands afterwards. Throws a sentence for an applyNow that cannot be.
    readonly configure: (input: AutoUpdateInput) => Promise<AutoUpdate>;
    // Something it judges by moved (presence): look now rather than at the next poll.
    readonly poke: () => void;
    readonly stop: () => void;
}

const appliedOf = (policy: UpdatePolicy, offer: AutoUpdateOffer): AutoUpdate["lastApplied"] =>
    policy.applied !== undefined && offer.running !== undefined && (policy.applied.to === undefined || bare(policy.applied.to) === bare(offer.running))
        ? policy.applied
        : undefined;

const updateTarget = async (deps: AutoUpdateDeps, stopped: () => boolean): Promise<{ taking: Taking; host: string } | undefined> => {
    const taking = takingOf(await deps.offer(), Date.now());
    if (stopped()) {
        return undefined;
    }
    if (taking === undefined) {
        throw new Error("There is no downloaded update to take right now.");
    }
    const host = await deps.host(true);
    if (stopped()) {
        return undefined;
    }
    if (host === undefined) {
        throw new Error("The machine that runs this sandbox is not connected, so nothing here can ask it to update.");
    }
    return { taking, host };
};

const reasonOf = ({ way, version }: Taking): string =>
    way === "restart"
        ? "the restart that brings what earlier updates left for one: nothing here would feel it"
        : `update when quiet, to ${version}: nothing here would feel the restart`;

type Phase = "idle" | "waiting" | "countdown" | "updating";

export const createAutoUpdater = (deps: AutoUpdateDeps): AutoUpdater => {
    const now = Date.now;
    let phase: Phase = "idle";
    let enabled = true;
    let version: string | undefined;
    let way: Taking["way"] | undefined;
    let waits: RestartWaits | undefined;
    let waitingSince = 0;
    let holds: AutoUpdateHold[] = [];
    let startsAt: number | undefined;
    let pausedUntil: number | undefined;
    let lastApplied: AutoUpdate["lastApplied"];
    // The last try that did not take: its words, when it is tried again, and how many in a row for this version.
    let failure: { readonly message: string; readonly retryAt: number; readonly count: number } | undefined;
    let hostLookedAt = 0;
    let said = "";
    let stopped = false;
    let looked = false;
    let preparing = false;

    const snapshot = (): AutoUpdate => ({
        enabled,
        phase,
        ...opt("version", version),
        holds,
        ...opt("startsAt", startsAt),
        ...opt("pausedUntil", pausedUntil),
        ...opt("failure", failure?.message),
        ...opt("lastApplied", lastApplied),
        ...opt("way", deps.tellQuiet === undefined ? undefined : way),
        ...opt("waits", waits),
    });
    const publish = (): void => {
        const next = JSON.stringify(snapshot());
        if (next !== said) {
            said = next;
            deps.changed();
        }
    };

    // One look at a time, and an owner's press queued behind the look in flight rather than racing it. The swap itself
    // runs beside the chain, never in it: it lasts until this process is stopped, and nothing may queue behind that.
    const serialize = serialLock();
    const lookSoon = (): void => {
        void serialize(look).catch((error: unknown) => deps.logger.warn({ err: error }, "auto-update look failed")).finally(() => pace());
    };

    let countdownTimer: ReturnType<typeof setTimeout> | undefined;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const clearCountdown = (): void => {
        clearTimeout(countdownTimer);
        countdownTimer = undefined;
        startsAt = undefined;
    };

    // The machine running this sandbox, from what is held; asked after now and then while unknown, never every look.
    const hostNow = async (): Promise<string | undefined> => {
        const held = await deps.host(false);
        if (held !== undefined || now() - hostLookedAt < MACHINE_LOOK_MS) {
            return held;
        }
        hostLookedAt = now();
        return await deps.host(true);
    };

    const fail = async (message: string): Promise<void> => {
        if (stopped) {return;}
        const count = (failure?.count ?? 0) + 1;
        const retryAt = now() + RETRY_MS[Math.min(count, RETRY_MS.length) - 1]!;
        failure = { message, retryAt, count };
        deps.logger.warn({ version, failure: message, retryAt }, "auto-update: the machine did not update this sandbox, trying again later");
        phase = "waiting";
        publish();
        // The retry lapses with no event, and the look that handed the update over left the poll off.
        pace();
        await deps.policy
            .applied(undefined)
            .catch((error: unknown) => deps.logger.warn({ err: error }, "auto-update: the update that did not happen could not be forgotten"));
        await deps
            .tellQuiet?.(undefined)
            .catch((error: unknown) => deps.logger.warn({ err: error }, "auto-update: the machine could not be told that the moment has passed"));
    };

    // Hands the machine the update, as the Update button would. A stream that just stops is the cutover: this process is
    // about to be stopped, and the next boot resumes what the restart cut. One that answers in words did not restart.
    const apply = async (taking: Taking, host: string, quiet: SwitchQuiet | undefined): Promise<void> => {
        if (stopped) {
            return;
        }
        clearCountdown();
        phase = "updating";
        holds = [];
        publish();
        const at = now();
        let answered = false;
        let words: string | undefined;
        try {
            await deps.policy.applied(taking.way === "restart" ? undefined : { at, to: taking.version });
            await deps.tellQuiet?.(quiet);
            if (stopped) {
                return;
            }
            deps.logger.info(
                { host, version: taking.version, way: taking.way, quiet },
                "auto-update: nothing here would feel the restart, the machine updates this sandbox now",
            );
            await deps.restartResume.announce?.({ by: "daemon", host, action: "update", reason: reasonOf(taking) });
            for await (const line of askedRestart(deps.restartResume, at, deps.relay(host, { op: "update", slug: deps.slug }))) {
                if (line.kind !== "line") {
                    answered = true;
                    words = line.message;
                }
            }
        } catch (error) {
            answered = true;
            words = errorMessage(error);
        }
        if (stopped) {return;}
        if (answered) {
            await fail(words ?? UNSAID);
            return;
        }
        graceTimer = setTimeout(() => void serialize(() => (phase === "updating" ? fail(LOST) : Promise.resolve())), CUTOVER_GRACE_MS);
        graceTimer.unref?.();
    };

    // One look: what there is to take, what holds it, and whether the countdown has run out.
    async function look(): Promise<void> {
        if (stopped || phase === "updating") {
            return;
        }
        const [policy, offer] = await Promise.all([deps.policy.read(), deps.offer()]);
        if (stopped) {return;}
        looked = true;
        preparing = offer.preparing;
        enabled = policy.auto !== false;
        pausedUntil = policy.pausedUntil !== undefined && policy.pausedUntil > now() ? policy.pausedUntil : undefined;
        // Read back only once it is the version that runs: an update that never came up says so through the host's own
        // outcome, and must not read as one taken by itself.
        lastApplied = appliedOf(policy, offer);
        waits = offer.waits;
        const taking = enabled ? takingOf(offer, now()) : undefined;
        if (taking === undefined) {
            clearCountdown();
            phase = "idle";
            version = undefined;
            way = undefined;
            holds = [];
            publish();
            return;
        }
        // A new release is a fresh start: its own wait, and none of the last one's failures.
        if (taking.version !== version || taking.way !== way) {
            // A release that turned out to take a new container is still the same release, and waits from when it came.
            if (taking.version !== version) {
                waitingSince = now();
                failure = undefined;
            }
            ({ version, way } = taking);
        }
        const [activity, host] = await Promise.all([deps.activity(), hostNow()]);
        if (stopped) {
            return;
        }
        holds = holdsOf({
            activity,
            breaking: offer.breaking,
            asks: deps.asks?.(),
            pausedUntil,
            host,
            retryAt: failure?.retryAt,
            waitingSince,
            now: now(),
            way: taking.way,
        });
        if (holds.length > 0 || host === undefined) {
            clearCountdown();
            phase = "waiting";
            publish();
            return;
        }
        if (phase !== "countdown" || startsAt === undefined) {
            phase = "countdown";
            const wait = activity.connected > 0 ? COUNTDOWN_SEEN_MS : COUNTDOWN_UNSEEN_MS;
            startsAt = now() + wait;
            countdownTimer = setTimeout(lookSoon, wait);
            countdownTimer.unref?.();
            publish();
            return;
        }
        // A timer may fire a hair early; the moment is the moment.
        if (now() >= startsAt - TIMER_SLACK_MS) {
            void apply(taking, host, quietOf(taking, activity, now())).catch((error: unknown) =>
                deps.logger.warn({ err: error }, "auto-update: handing the update to the machine failed"),
            );
            return;
        }
        publish();
    }

    // Polled while an update waits or counts down, or the machine downloads; idle, the pokes are the looks.
    const poll = pacedPoll(lookSoon, POLL_MS);
    const pace = (): void => poll.pace(!stopped && (deps.markersWatched !== true || phase === "waiting" || phase === "countdown" || preparing));
    lookSoon();

    let pokeTimer: ReturnType<typeof setTimeout> | undefined;

    return {
        // Never waits on a look, which may be asking a machine on the other side of the world: before the first one
        // lands, the owner's own switch and pause are read straight from the file, so the card never draws the wrong one.
        state: async () => {
            if (!looked) {
                const policy = await deps.policy.read();
                enabled = policy.auto !== false;
                pausedUntil = policy.pausedUntil !== undefined && policy.pausedUntil > now() ? policy.pausedUntil : undefined;
            }
            return snapshot();
        },
        configure: (input) =>
            serialize(async () => {
                if (stopped) {return snapshot();}
                await setSwitch(deps, input.enabled);
                if (input.pausedUntil !== undefined) {
                    await deps.policy.pause(input.pausedUntil === null || input.pausedUntil <= now() ? undefined : input.pausedUntil);
                }
                if (input.applyNow === true) {
                    if (phase === "updating") {
                        return snapshot();
                    }
                    const target = await updateTarget(deps, () => stopped);
                    if (target === undefined) {return snapshot();}
                    // A person asked: no countdown, no hold, and none of the last try's wait.
                    ({ version, way } = target.taking);
                    failure = undefined;
                    // Nothing is said to be quiet: a person's press takes whatever the update takes.
                    void apply(target.taking, target.host, undefined).catch((error: unknown) =>
                        deps.logger.warn({ err: error }, "auto-update: taking the update now failed"),
                    );
                    return snapshot();
                }
                await look().finally(pace);
                return snapshot();
            }),
        // Coalesced: a roster that churns while tabs reconnect is one look, not one per frame.
        poke: () => {
            if (stopped || pokeTimer !== undefined) {
                return;
            }
            pokeTimer = setTimeout(() => {
                pokeTimer = undefined;
                lookSoon();
            }, 1_000);
            pokeTimer.unref?.();
        },
        stop: () => {
            stopped = true;
            pace();
            clearCountdown();
            clearTimeout(graceTimer);
            clearTimeout(pokeTimer);
        },
    };
};

// The one running in this daemon, for the routes that read and steer it; undefined wherever it does not run. Held here,
// below every subsystem, so a route reaches it without importing the boot wiring that starts it (bootstrap/update-when-quiet.ts).
let running: AutoUpdater | undefined;
export const autoUpdater = (): AutoUpdater | undefined => running;
// Installs the started one; the returned release forgets it, unless another has been installed since.
export const holdAutoUpdater = (updater: AutoUpdater): (() => void) => {
    running = updater;
    return () => {
        if (running === updater) {
            running = undefined;
        }
    };
};
