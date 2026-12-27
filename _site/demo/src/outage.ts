import type { HostReport, SandboxHosted } from "@intentic/api-contract";
import { EDGE_VERDICT_HEADER } from "@intentic/sandbox-contract/protocol/edge-verdict";
import type { SandboxVitals } from "@intentic/sandbox-contract/netd/generated/browser-wire";
import { VITALS_PATH } from "@intentic/sandbox-contract/protocol/vitals";
import { demoState, type DEMO_STATES } from "./states";
import { type DemoHandler, json } from "./transport";

// WHICH OUTAGE this page load acts out, from `?outage=`, sticky per tab like the mode: the way to look at the
// diagnosis and the recovery panel (`@intentic/web` features/sandbox/diagnosis/) without breaking a real sandbox.
// `?outage=none` ends it. Each one is what a real sandbox in that state answers, at the same seams:
//   busy        netd answers vitals (daemon up, CPU starved); everything else hangs until the caller gives up
//   stalls      it answers until STALLS_AFTER_MS after the page connected, then its daemon stands still for STALL_MS under a
//               workspace already on screen, as one under heavy load does: streams go silent, calls wait, netd goes on
//               answering vitals, and all of it carries on where it stopped
//   restarting  netd says its daemon is restarting, and keeps saying it
//   down        the edge holds no tunnel; nothing on the machine has reported
//   fixing      the edge holds no tunnel; the machine agent is starting Docker Desktop
//   needs-you   the edge holds no tunnel; the machine found what only its owner can fix
//   fixed       the edge holds no tunnel; the machine says it fixed it, and the sandbox has yet to dial in
//   hosted      a machine we run, which failed to start; the platform kept the image before its last update
//   asleep      its machine put it to sleep for want of use; the edge holds no tunnel until it wakes, WAKES_AFTER_MS
//               into the visit (the keeper's poll, a start, a boot), and from then on it answers as ever
//   hosted-asleep  a machine we run, stopped while nobody used it (Fly's `stopped`): the edge holds no tunnel until the page
//               asks the platform to wake it (sandbox.wake), and answers HOSTED_BOOT_MS after that ask. A visitor coming
//               back to their cloud sandbox days later meets exactly this.
//   others-asleep  this sandbox answers and every other one on the rail sleeps (world/sleepers.ts): pick one to watch its
//               whole wake. With `?mode=home` they are tiles on the rail, the first on a computer, the second in our cloud.

export type DemoOutage = (typeof DEMO_STATES.outage.values)[number];

/** The outage this page load acts out, resolved once before boot; undefined for a sandbox that answers. */
export const demoOutage: DemoOutage | undefined = demoState(`outage`);

const REPORTED_AT = new Date().toISOString();

const FIXING: HostReport = {
    source: `agent`,
    machine: `ada-laptop`,
    os: `windows`,
    stage: `fixing`,
    doing: `Starting Docker Desktop…`,
    checks: [
        { id: `docker-app`, label: `Docker Desktop`, state: `fixing`, problem: `Docker Desktop wasn't running after the restart.`, fix: `auto` },
        { id: `container`, label: `Sandbox container`, state: `skip` },
    ],
    at: REPORTED_AT,
};

const NEEDS_YOU: HostReport = {
    source: `agent`,
    machine: `ada-laptop`,
    os: `windows`,
    stage: `done`,
    outcome: `needs-you`,
    checks: [
        { id: `docker-app`, label: `Docker Desktop`, state: `ok` },
        {
            id: `docker`,
            label: `Docker's engine`,
            state: `fail`,
            problem: `Docker Desktop is running but its engine hasn't answered for 6 minutes.`,
            remedy: `Restarting Docker Desktop usually clears this. The fix command asks before it does.`,
            fix: `consent`,
        },
        {
            id: `disk`,
            label: `Free disk space`,
            state: `warn`,
            problem: `4.2 GB free on C:, where Docker keeps its data.`,
            remedy: `Free at least 5 GB; a full disk is a common reason Docker stops answering.`,
            fix: `you`,
        },
    ],
    at: REPORTED_AT,
};

const FIXED: HostReport = {
    source: `agent`,
    machine: `ada-laptop`,
    os: `windows`,
    stage: `done`,
    outcome: `fixed`,
    checks: [
        { id: `docker-app`, label: `Docker Desktop`, state: `ok` },
        { id: `container`, label: `Sandbox container`, state: `ok` },
        { id: `tunnel`, label: `Tunnel to Intentic`, state: `ok` },
    ],
    at: REPORTED_AT,
};

const ASLEEP: HostReport = {
    source: `agent`,
    machine: `ada-laptop`,
    os: `windows`,
    stage: `done`,
    outcome: `healthy`,
    checks: [],
    asleep: true,
    at: REPORTED_AT,
};

// How long the asleep outage lasts: about what a real wake takes, and long enough to look at what the page draws.
const WAKES_AFTER_MS = 20_000;
const WAKES_AT = Date.now() + WAKES_AFTER_MS;

/** What the machine reported, on the platform's row. */
export const outageReport = (): HostReport | null => {
    switch (demoOutage) {
        case `fixing`:
            return FIXING;
        case `needs-you`:
            return NEEDS_YOU;
        case `fixed`:
            return FIXED;
        case `asleep`:
            return ASLEEP;
        default:
            return null;
    }
};

// How long a stopped machine of ours takes to answer once the page asked for it: about what a warm machine's start and boot take.
const HOSTED_BOOT_MS = 20_000;
// When the page asked the platform to wake the stopped machine (`hosted-asleep`); undefined until it does.
// the one demo machine this page load acts out
let hostedWokenAt: number | undefined;

/** The platform was asked to start the demo sandbox's machine (sandbox.wake, hostedRestart); answers whether it slept. */
export const wakeOutage = (): boolean => {
    if (demoOutage === `hosted-asleep` && hostedWokenAt === undefined) {
        hostedWokenAt = Date.now();
        return true;
    }
    return demoOutage === `asleep` && Date.now() < WAKES_AT;
};

/** What the provider says the demo sandbox's machine is doing, for the outages on a machine we run. */
export const outageMachine = (): `failed` | `stopped` | `started` =>
    demoOutage === `hosted` ? `failed` : demoOutage === `hosted-asleep` && hostedWokenAt === undefined ? `stopped` : `started`;

/** The hosted machine the row names, for the outages on a machine we run. */
export const outageHosted = (): SandboxHosted | null => {
    switch (demoOutage) {
        case `hosted`:
            return { region: `arn`, warm: true, canRollBack: true };
        case `hosted-asleep`:
            return { region: `arn`, warm: true, canRollBack: false, state: `asleep` };
        default:
            return null;
    }
};

const BUSY_VITALS: SandboxVitals = { node: `up`, lagMs: 14_200, restarts: 0, uptimeS: 7_260, pressure: { cpu: 97.4, memory: 31, io: 6 } };
const RESTARTING_VITALS: SandboxVitals = { node: `restarting`, lagMs: null, restarts: 1, uptimeS: 7_260, pressure: null };

// A request a stalled daemon never answers, given up the way the caller gives up: by its own signal.
const hang = (request: Request): Promise<Response> =>
    new Promise((_, reject) => {
        request.signal.addEventListener(`abort`, () => reject(new DOMException(`The operation was aborted.`, `AbortError`)), { once: true });
    });

// A DAEMON THAT STANDS STILL AND THEN CARRIES ON (`stalls`): long enough past the page's 10 s watchdog to see everything a
// reader is told of it, the sandbox's mark first and the card at a minute and a half.
const STALLS_AFTER_MS = 6_000;
const STALL_MS = 2 * 60_000;
// Counted from the page's first `/events`, since the page itself can take longer than that to load.
let stallsAt = Number.POSITIVE_INFINITY;
const stalled = (): boolean => demoOutage === `stalls` && Date.now() >= stallsAt && Date.now() < stallsAt + STALL_MS;
const carriedOn = async (): Promise<void> => {
    if (stalled()) {
        await new Promise((resolve) => setTimeout(resolve, stallsAt + STALL_MS - Date.now()));
    }
};

// The answer of a daemon that may stand still halfway through it: what it had yet to say waits with it.
const stalling = (answer: Response): Response =>
    answer.body === null
        ? answer
        : new Response(
              answer.body.pipeThrough(
                  new TransformStream<Uint8Array, Uint8Array>({
                      transform: async (chunk, out) => {
                          await carriedOn();
                          out.enqueue(chunk);
                      },
                  }),
              ),
              answer,
          );

/** What Intentic's edge answers for a sandbox that is not dialled in. */
export const noTunnel = (): Response =>
    new Response(`sandbox-demo is not connected right now.\n`, { status: 502, headers: { [EDGE_VERDICT_HEADER]: `no-tunnel`, "content-type": `text/plain` } });

// A MOVE OF THE SANDBOX SERVING THE PAGE (daemon/moves/sandboxMoves.handler.ts): from its handover until it starts on the
// other computer, the edge holds no tunnel for it, as a real one's does while it crosses. Whichever outage the page acts
// out, a move outranks it for its length.
// the one demo sandbox this page load moves
let movingUntil = 0;
// when the daemon answering started (/info `running`): this page load, then each move's landing
let bootedAt = Date.now();

/** The sandbox serving the page stopped for a move: it answers again `ms` from now, as a new boot. */
export const quietForMove = (ms: number): void => {
    movingUntil = Date.now() + ms;
    bootedAt = movingUntil;
};

/** When the daemon answering started, which a move of the sandbox serving the page replaces. */
export const demoBootedAt = (): number => bootedAt;

/** The daemon's handler, as this outage leaves it. */
export const withOutage =
    (daemon: DemoHandler): DemoHandler =>
    async (request, url) => {
        if (Date.now() < movingUntil) {
            return noTunnel();
        }
        switch (demoOutage) {
            case undefined:
            case `others-asleep`:
                return daemon(request, url);
            case `busy`:
                return url.pathname === VITALS_PATH ? json(BUSY_VITALS) : hang(request);
            case `stalls`:
                if (url.pathname === `/events` && stallsAt === Number.POSITIVE_INFINITY) {
                    stallsAt = Date.now() + STALLS_AFTER_MS;
                }
                if (!stalled()) {
                    return stalling(await daemon(request, url));
                }
                if (url.pathname === VITALS_PATH) {
                    return json(BUSY_VITALS);
                }
                await Promise.race([carriedOn(), hang(request)]);
                return stalling(await daemon(request, url));
            case `restarting`:
                return url.pathname === VITALS_PATH
                    ? json(RESTARTING_VITALS)
                    : new Response(`the sandbox daemon is restarting`, { status: 503, headers: { "retry-after": `1` } });
            case `down`:
            case `fixing`:
            case `needs-you`:
            case `fixed`:
            case `hosted`:
                return noTunnel();
            case `asleep`:
                return Date.now() < WAKES_AT ? noTunnel() : daemon(request, url);
            case `hosted-asleep`:
                return hostedWokenAt === undefined || Date.now() < hostedWokenAt + HOSTED_BOOT_MS ? noTunnel() : daemon(request, url);
        }
    };
