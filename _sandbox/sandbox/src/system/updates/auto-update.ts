import { serialLock } from "@intentic/base/async";
import type { AutoUpdate, AutoUpdateHold, AutoUpdateInput } from "@intentic/sandbox-contract/schemas/updates";
import type { DeviceFlowLine, DeviceSandboxFlow } from "@intentic/sandbox-contract/schemas/devices";
import type { StagedUpdate } from "@intentic/sandbox-contract/schemas/system";
import { isNewer } from "@intentic/sandbox-contract/state/versions";
import type { RestartResume } from "../restart-resume.js";
import { askedRestart } from "../restart-resume.js";
import { opt } from "../../opt.js";
import type { UpdatePolicy, UpdatePolicyFile } from "./update-policy.js";
import { errorMessage } from "@intentic/base/errors";

// Apply only an already-staged update after visible work is idle and a cancellable countdown has allowed queued turns to start.
// Use the normal Update action with restart-resume and record the automatic swap; reset the in-memory wait on other restarts.
// Exclude breaking, skipped, preflight-refused, rolled-back/restored or superseded releases: automation must not download during downtime.
// Under guardrails that ask before a restart (`sandbox.restart`), wait for the press. (2026-12-19) The machine is the
// connected device's `ic`, or for a hosted sandbox the platform (bootstrap/update-when-quiet.ts, hosted-self-change.ts).

// How often the moment is looked for while an update waits. Turns end at their own pace; a few seconds more cost nothing.
// Only while one waits (2026-12-07): with nothing to take, a look comes from what can change that (the host's markers
// changing on /history, a release found, the owner's switch, presence), and an idle sandbox does not wake every 15 s.
const POLL_MS = 15_000;
// The countdown once nothing holds it: seen by a person still connected (an editor left open), and a settle for the
// sandbox nobody is connected to, so a turn queued behind the one that just ended starts and holds the update again.
const COUNTDOWN_SEEN_MS = 90_000;
const COUNTDOWN_UNSEEN_MS = 60_000;
// A terminal that printed within this window is somebody's work still going (a build, a test run, a person typing).
export const TERMINAL_QUIET_MS = 10 * 60_000;
// ...until the update has waited this long: a dev server that logs every few minutes must not hold a release forever.
// Agents and people never stop holding it, since cutting either is exactly what this exists not to do.
export const TERMINAL_PATIENCE_MS = 24 * 60 * 60_000;
// An automation or a scheduled message due this soon would land in the restart; it goes first.
export const SCHEDULE_LEAD_MS = 10 * 60_000;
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
    // Whether any release in the gap takes something away from developers (release-notes.ts breakingNotes).
    readonly breaking: boolean;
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

// What is going on in this sandbox right now, as the moment is judged.
export interface AutoUpdateActivity {
    // Agents mid-turn or landing, subagents and workflows running, by name.
    readonly working: readonly string[];
    // People with the editor on screen and in use, by name.
    readonly people: readonly string[];
    // Editor connections of any kind, on screen or not: whether a countdown has anyone to be seen by.
    readonly connected: number;
    // The latest terminal output, in ms; 0 for none.
    readonly terminalAt: number;
    // The soonest scheduled moment (an automation's run, a scheduled message), in ms; 0 for none.
    readonly dueAt: number;
}

export interface HoldFacts {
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
}

/** Everything keeping a staged update waiting, the one most likely to last first; empty means now is the moment. */
export const holdsOf = ({ activity, breaking, asks, pausedUntil, host, retryAt, waitingSince, now }: HoldFacts): AutoUpdateHold[] => {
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
    if (activity.working.length > 0) {
        holds.push({ kind: "agents", names: [...activity.working] });
    }
    if (activity.people.length > 0) {
        holds.push({ kind: "people", names: [...activity.people] });
    }
    if (activity.dueAt > 0 && activity.dueAt - now <= SCHEDULE_LEAD_MS) {
        holds.push({ kind: "schedule", until: activity.dueAt });
    }
    const terminalBusy = activity.terminalAt > 0 && now - activity.terminalAt < TERMINAL_QUIET_MS;
    if (terminalBusy && now - waitingSince < TERMINAL_PATIENCE_MS) {
        holds.push({ kind: "terminal", until: activity.terminalAt + TERMINAL_QUIET_MS });
    }
    return holds;
};

export interface AutoUpdateDeps {
    readonly offer: () => Promise<AutoUpdateOffer>;
    readonly activity: () => Promise<AutoUpdateActivity>;
    readonly policy: UpdatePolicyFile;
    // The connected machine running this sandbox: `fresh` asks the machines rather than reading what is held.
    readonly host: (fresh: boolean) => Promise<string | undefined>;
    // The swap relayed to the machine, as the Update button relays it (device-reports.ts manageDeviceSandbox).
    readonly relay: (host: string, flow: DeviceSandboxFlow) => AsyncIterable<DeviceFlowLine>;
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
    readonly now?: () => number;
    readonly pollMs?: number;
    // Whether something pokes it when the host's markers change (update-when-quiet.ts watchUpdateMarkers): then nothing
    // is polled while there is nothing to take. Absent, the poll runs throughout, as before the watch.
    readonly markersWatched?: boolean;
    readonly countdownMs?: { readonly seen: number; readonly unseen: number };
    readonly cutoverGraceMs?: number;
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

const updateTarget = async (deps: AutoUpdateDeps, stopped: () => boolean): Promise<{ version: string; host: string } | undefined> => {
    const version = takeableVersion(await deps.offer());
    if (stopped()) {return undefined;}
    if (version === undefined) {throw new Error("There is no downloaded update to take right now.");}
    const host = await deps.host(true);
    if (stopped()) {return undefined;}
    if (host === undefined) {throw new Error("The machine that runs this sandbox is not connected, so nothing here can ask it to update.");}
    return { version, host };
};

type Phase = "idle" | "waiting" | "countdown" | "updating";

// A poll that runs only while the last look wanted it: a waiting update's holds (a terminal going quiet, a schedule's
// lead running out, a machine connecting) lapse unannounced, and a download's marker can stop beating with no change.
const pacedPoll = (look: () => void, everyMs: number) => {
    let poller: ReturnType<typeof setInterval> | undefined;
    return {
        pace: (wanted: boolean): void => {
            if (wanted && poller === undefined) {
                // allow(product-polling): the holds a waiting update judges lapse with no event (see above).
                poller = setInterval(look, everyMs);
                poller.unref?.();
            } else if (!wanted && poller !== undefined) {
                clearInterval(poller);
                poller = undefined;
            }
        },
    };
};

export const createAutoUpdater = (deps: AutoUpdateDeps): AutoUpdater => {
    const now = deps.now ?? Date.now;
    const countdown = deps.countdownMs ?? { seen: COUNTDOWN_SEEN_MS, unseen: COUNTDOWN_UNSEEN_MS };
    let phase: Phase = "idle";
    let enabled = true;
    let version: string | undefined;
    let waitingSince = 0;
    let holds: AutoUpdateHold[] = [];
    let startsAt: number | undefined;
    // How early the countdown's own timer may fire and still be its moment: a sliver of the countdown, never more.
    let slack = 0;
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
        await deps.policy.applied(undefined);
        if (stopped) {return;}
        phase = "waiting";
        publish();
    };

    // Hands the machine the update, as the Update button would. A stream that just stops is the cutover: this process is
    // about to be stopped, and the next boot resumes what the restart cut. One that answers in words did not restart.
    const apply = async (target: string | undefined, host: string): Promise<void> => {
        if (stopped) {return;}
        clearCountdown();
        phase = "updating";
        holds = [];
        publish();
        const at = now();
        await deps.policy.applied({ at, ...opt("to", target) });
        if (stopped) {return;}
        deps.logger.info({ host, version: target }, "auto-update: nothing here would feel the restart, the machine updates this sandbox now");
        deps.restartResume.announce?.({ by: "daemon", host, action: "update", reason: `update when quiet, to ${target ?? "the newest version"}: nothing here would feel the restart` });
        let answered = false;
        let words: string | undefined;
        try {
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
        graceTimer = setTimeout(() => void serialize(() => (phase === "updating" ? fail(LOST) : Promise.resolve())), deps.cutoverGraceMs ?? CUTOVER_GRACE_MS);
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
        const target = enabled ? takeableVersion(offer) : undefined;
        if (target === undefined) {
            clearCountdown();
            phase = "idle";
            version = undefined;
            holds = [];
            publish();
            return;
        }
        // A new release is a fresh start: its own wait, and none of the last one's failures.
        if (target !== version) {
            version = target;
            waitingSince = now();
            failure = undefined;
        }
        const [activity, host] = await Promise.all([deps.activity(), hostNow()]);
        if (stopped) {return;}
        holds = holdsOf({ activity, breaking: offer.breaking, asks: deps.asks?.(), pausedUntil, host, retryAt: failure?.retryAt, waitingSince, now: now() });
        if (holds.length > 0 || host === undefined) {
            clearCountdown();
            phase = "waiting";
            publish();
            return;
        }
        if (phase !== "countdown" || startsAt === undefined) {
            phase = "countdown";
            const wait = activity.connected > 0 ? countdown.seen : countdown.unseen;
            startsAt = now() + wait;
            slack = Math.min(TIMER_SLACK_MS, wait / 20);
            countdownTimer = setTimeout(lookSoon, wait);
            countdownTimer.unref?.();
            publish();
            return;
        }
        // A timer may fire a hair early; the moment is the moment.
        if (now() >= startsAt - slack) {
            void apply(version, host).catch((error: unknown) => deps.logger.warn({ err: error }, "auto-update: handing the update to the machine failed"));
            return;
        }
        publish();
    }

    // Polled while an update waits or counts down, or the machine downloads; idle, the pokes are the looks.
    const poll = pacedPoll(lookSoon, deps.pollMs ?? POLL_MS);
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
                    version = target.version;
                    failure = undefined;
                    void apply(target.version, target.host).catch((error: unknown) => deps.logger.warn({ err: error }, "auto-update: taking the update now failed"));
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
