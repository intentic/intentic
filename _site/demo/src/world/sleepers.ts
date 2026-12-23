import type { HostReport, SandboxSummary } from "@intentic/api-contract";
import type { BootProgress, BootStep } from "@intentic/sandbox-contract/events/system-events";
import { demoOutage, noTunnel } from "../outage";
import type { DemoHandler } from "../transport";

// THE RAIL'S OTHER SANDBOXES, ASLEEP (`?outage=others-asleep`): what a person meets when they pick one that sleeps. The
// first other one sleeps on the owner's own computer, every later one on a machine of ours. A pick wakes it (sandbox.wake),
// and from there it answers as a real one does, seam by seam: the edge holds no tunnel until its container is up, then its
// netd answers 503 while the daemon starts, then the stream opens on a daemon that runs its boot chain and holds every
// other route until the chain is through.

interface WakePace {
    // From the wake to the edge holding a tunnel for it.
    readonly tunnelMs: number;
    // From the tunnel to a daemon that answers /events.
    readonly daemonMs: number;
}

// About what each takes for real: a container started on a computer that is on, and a stopped machine of ours.
const OWN: WakePace = { tunnelMs: 2_600, daemonMs: 1_400 };
const HOSTED: WakePace = { tunnelMs: 14_000, daemonMs: 2_000 };

// The daemon's own chain (`_sandbox/sandbox/src/bootstrap/boot-chain.ts`), each step as long as it took on a real boot of
// a workspace with many repositories: most of them over before a reader could find them, one or two holding all the rest.
const CHAIN: readonly (readonly [label: string, ms: number])[] = [
    [`Restoring desktop enrollments`, 12],
    [`Linking conversation state`, 20],
    [`Linking ssh hosts`, 8],
    [`Moving ssh keys into the key store`, 15],
    [`Moving deploy secrets into the sandbox's store`, 10],
    [`Securing stored credentials`, 620],
    [`Sweeping stale sessions`, 240],
    [`Preparing the workspace repo`, 130],
    [`Making your project folder a repo`, 1],
    [`Ensuring the reference shelf`, 3],
    [`Sweeping interrupted exports and arrivals`, 9],
    [`Healing repository git dirs`, 210],
    [`Seeding the sandbox definition`, 1],
    [`Loading conversations`, 180],
    [`Committing lands a restart cut`, 30],
    [`Repairing scripts stored without their executable bit`, 1],
    [`Repairing conversations that lost a submodule with their checkout`, 1],
    [`Converging agent skills`, 1_480],
    [`Telling agents about your project folder`, 4],
    [`Taking the workspace baseline`, 1],
    [`Writing the agent token`, 3],
];
const CHAIN_MS = CHAIN.reduce((sum, [, ms]) => sum + ms, 0);

interface Sleeper {
    readonly pace: WakePace;
    wokenAt: number | undefined;
}

// allow(module-state): the sandboxes this page load put to sleep, by the address each answers at
const sleepers = new Map<string, Sleeper>();
const addressOf = new Map<string, string>();

const ASLEEP_AT = new Date(Date.now() - 3 * 3_600_000).toISOString();
const ASLEEP: HostReport = { source: `agent`, machine: `ada-laptop`, os: `windows`, stage: `done`, outcome: `healthy`, checks: [], asleep: true, at: ASLEEP_AT };

/** The rows as this outage leaves them: every sandbox but the first asleep. */
export const asleepRows = (rows: readonly SandboxSummary[]): SandboxSummary[] => {
    if (demoOutage !== `others-asleep`) {
        return [...rows];
    }
    return rows.map((row, at) => {
        if (at === 0 || row.daemonUrl === null) {
            return row;
        }
        const origin = new URL(row.daemonUrl).origin;
        const own = at === 1;
        sleepers.set(origin, { pace: own ? OWN : HOSTED, wokenAt: undefined });
        addressOf.set(row.id, origin);
        return own
            ? { ...row, hosted: null, sleep: { heardAt: ASLEEP_AT, wakeable: true }, hostReport: ASLEEP }
            : { ...row, hosted: { region: `arn`, warm: true, canRollBack: false, state: `asleep` as const }, hostReport: null };
    });
};

const sleeperOf = (sandboxId: string): Sleeper | undefined => {
    const origin = addressOf.get(sandboxId);
    return origin === undefined ? undefined : sleepers.get(origin);
};

/** Whether this outage put the sandbox to sleep, so its wake is played here rather than by world/machines.ts. */
export const isSleeper = (sandboxId: string): boolean => sleeperOf(sandboxId) !== undefined;

/** The platform was asked to wake it (sandbox.wake). A second ask while it wakes changes nothing. */
export const wakeSleeper = (sandboxId: string): void => {
    const sleeper = sleeperOf(sandboxId);
    if (sleeper !== undefined) {
        sleeper.wokenAt ??= Date.now();
    }
};

// When its daemon began its boot chain, or undefined while it sleeps or was never asleep.
const bootedAt = ({ pace, wokenAt }: Sleeper): number | undefined => (wokenAt === undefined ? undefined : wokenAt + pace.tunnelMs + pace.daemonMs);

/** Where the daemon at this address stands in its boot; undefined for one that never slept. */
export const sleeperBoot = (origin: string, now = Date.now()): BootProgress | undefined => {
    const sleeper = sleepers.get(origin);
    const startedAt = sleeper === undefined ? undefined : bootedAt(sleeper);
    if (startedAt === undefined) {
        return undefined;
    }
    let left = now - startedAt;
    const steps = CHAIN.map(([label, ms]): BootStep => {
        const state = left >= ms ? `done` : left >= 0 ? `running` : `pending`;
        left -= ms;
        return state === `done` ? { key: label, label, state, ms } : { key: label, label, state };
    });
    return { ready: now >= startedAt + CHAIN_MS, startedAt, steps };
};

/** Whether its chain has loaded the conversations: until then its stream opens on an empty roster. */
export const sleeperRosterReady = (origin: string): boolean => {
    const boot = sleeperBoot(origin);
    return boot === undefined || boot.steps.some(({ label, state }) => label === `Loading conversations` && state === `done`);
};

/** Calls `step` at every transition of the chain still ahead, the last one ready; returns what stops it. */
export const onSleeperBoot = (origin: string, step: (boot: BootProgress) => void): (() => void) => {
    const from = sleeperBoot(origin);
    if (from === undefined || from.ready) {
        return () => undefined;
    }
    let at = from.startedAt;
    const timers = CHAIN.map(([, ms]) => {
        at += ms;
        return setTimeout(() => {
            const boot = sleeperBoot(origin);
            if (boot !== undefined) {
                step(boot);
            }
        }, Math.max(0, at - Date.now()));
    });
    return () => timers.forEach(clearTimeout);
};

const later = (ms: number, signal: AbortSignal): Promise<void> =>
    new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, ms);
        signal.addEventListener(
            `abort`,
            () => {
                clearTimeout(timer);
                reject(new DOMException(`The operation was aborted.`, `AbortError`));
            },
            { once: true },
        );
    });

// The two routes a booting daemon answers before its chain is through.
const UNGATED = new Set([`/events`, `/health`]);

/** The daemon's handler, with the sandboxes this outage put to sleep answering as far as each has woken. */
export const withSleepers =
    (daemon: DemoHandler): DemoHandler =>
    async (request, url) => {
        const sleeper = sleepers.get(url.origin);
        if (sleeper === undefined) {
            return daemon(request, url);
        }
        const now = Date.now();
        const { wokenAt, pace } = sleeper;
        if (wokenAt === undefined || now < wokenAt + pace.tunnelMs) {
            return noTunnel();
        }
        const startedAt = wokenAt + pace.tunnelMs + pace.daemonMs;
        if (now < startedAt) {
            return new Response(`the sandbox daemon is restarting`, { status: 503, headers: { "retry-after": `1` } });
        }
        const ready = startedAt + CHAIN_MS;
        if (now < ready && !UNGATED.has(url.pathname)) {
            await later(ready - now, request.signal);
        }
        return daemon(request, url);
    };
