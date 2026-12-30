import { RAW_ROUTE_NAMES, SANDBOX_ROUTE_NAMES, sandboxRoutePrints } from "@intentic/sandbox-contract";
import type { Hello } from "@intentic/sandbox-contract/events/system-events";
import {
    DEV_REBUILD_ALIVE_MARK,
    DEV_REBUILD_CANCEL_MARK,
    DEV_REBUILD_EXIT_MARK,
    DEV_REBUILD_HOLD_MARK,
    DEV_REBUILD_QUIET_MARK,
    DEV_REBUILD_SWAP_MARK,
    DEV_REBUILD_TASKS_MARK,
    DEV_REBUILD_WAITING_MARK,
    type Device,
    type DeviceCommandResult,
} from "@intentic/sandbox-contract/schemas/devices";
import type { CheckoutFreshness, EnvironmentLocalImage } from "@intentic/sandbox-contract/schemas/environment";
import { demoState, type DEMO_STATES } from "../../states";
import { DEMO_SANDBOX } from "../../world/account";

// A SANDBOX BUILT FROM ITS CHECKOUT, and the rebuild of it a developer starts from the Sandbox overview's "Built from your
// checkout" group (@intentic/web SandboxUpdateCard.vue: VersionDrift.vue and DevRebuild.vue). No mode shows it: every other
// demo sandbox runs a published image. `?checkout=<state>` serves it, sticky per tab like `?outage=` (outage.ts), and
// `?checkout=none` ends it:
//   idle      the checkout-built sandbox, the PC's distro holding the checkout, nothing rebuilding: "Rebuild from checkout"
//   drift     the same, with the sandbox behind this page: three parts it lacks ("Not available") and two it shapes a
//             little differently ("Small differences"), as a sandbox built before the checkout's last changes reads
//   strained  drift, a new image needed, and the PC's Docker too loaded to list its containers: the button stays, since no
//             other computer has gone unread, and says so beside it
//   unreached the same with a second computer that could not list either, which leaves two places it may be: the command
//   unconnected the same with the PC copying this sandbox's files and connected as no computer: the way to connect it
//   building  drift, and a rebuild already 28 s into compiling, which runs on at a real rebuild's pace: turbo's tasks,
//             then BuildKit's layers, then ic's swap narration, then exit 0 and the sandbox caught up
//   image     the same rebuild, met in its docker build
//   swap      the same rebuild, met past its gate, restarting the sandbox
//   held      the same rebuild built and waiting at its swap gate (the hold file set): "Restart now" lets it through
//   done      a rebuild that has just ended well (exit 0); the sandbox runs the new build, so nothing drifts
//   failed    drift, and a rebuild whose image build failed (exit 1) with the error in its log
// Every rebuild here answers the device commands the card sends (`dev-rebuild`, `dev-rebuild-log`, `-hold`, `-release`,
// `-cancel`) as the machine would, in the format dev-rebuild-log.ts in the sandbox contract reads. Its "swap" restarts
// nothing: the demo's daemon stays up, and the build ends at exit 0 half a minute after the gate let it through.

export type CheckoutState = (typeof DEMO_STATES.checkout.values)[number];

/** The checkout state this page load serves, resolved once before boot; undefined for a sandbox on a published image. */
const demoCheckout: CheckoutState | undefined = demoState(`checkout`);

// The slug the devices fixture lists the page's own container under (fixture/devices.ts `SANDBOXES`), so the PC's
// distro is the door holding the checkout (`hostHoldingPath`: the slug matches and the path is under its home).
const SLUG = `sandbox`;
const ROOT = `/home/ada/code/intentic`;
const BASE = `intentic-sandbox:dev`;
const ENV_IMAGE = `intentic-sandbox-dev-env-sandbox-5f0c2a91d7e3:9c41e07b2d58`;

// The states in which this page does not get through to the PC as it should.
const OUT_OF_REACH: ReadonlySet<CheckoutState> = new Set([`strained`, `unreached`, `unconnected`]);

const UNREAD = `ic could not list this device's sandboxes: error: The sandboxes on this device could not be listed. Docker did not answer within 20s.`;
const unread = ({ sandboxes: _listed, ...device }: Device): Device => ({ ...device, sandboxesUnread: UNREAD });

// The PC as desktop sync alone knows it: a folder of this sandbox's files, and no door.
const copiesOnly = ({ hostId: _door, card: _card, sandboxes: _listed, report, ...device }: Device): Device => ({
    ...device,
    label: `ada-pc`,
    ...(report === undefined ? {} : { report: { ...report, pairings: [{ sandboxId: SLUG, mode: `sync`, localDir: `/home/ada/intentic/acme-shop` }] } }),
});

/** The owner's computers as the checkout's state has them: which could not list, or is not connected. */
export const checkoutDevices = (devices: Device[]): Device[] => {
    if (demoCheckout === undefined || !OUT_OF_REACH.has(demoCheckout)) {
        return devices;
    }
    if (demoCheckout === `unconnected`) {
        return devices
            .filter((device) => device.key !== `ada-pc`)
            .map((device) => (device.hostId === `ada-pc::wsl:archlinux` ? copiesOnly(device) : device));
    }
    const silent = new Set([`ada-pc`, `ada-pc::wsl:archlinux`, ...(demoCheckout === `unreached` ? [`mini-server`] : [])]);
    return devices.map((device) => (device.hostId !== undefined && silent.has(device.hostId) ? unread(device) : device));
};

const freshnessOf = (state: CheckoutState): CheckoutFreshness => {
    if (state === `restart`) {
        return { state: `restart`, changes: [`dist`, `netd`], devMounts: true, head: `05ed31da` };
    }
    if (state === `rebuild`) {
        return { state: `rebuild`, changes: [`bins`, `source`], devMounts: true, head: `194e7811` };
    }
    if (OUT_OF_REACH.has(state)) {
        const missingDeps = [`zod 4.6.6 → 4.6.7`, `mediaplex 1.0.0`];
        return { state: `rebuild`, changes: [`dependencies`, `bins`, `skills`, `source`], missingDeps, devMounts: true, head: `d43c3fbe` };
    }
    return { state: `current`, changes: [], devMounts: true, head: `05ed31da` };
};

let checkoutFreshness: CheckoutFreshness | undefined = demoCheckout === undefined ? undefined : freshnessOf(demoCheckout);

/** What GET /environment says of a checkout-built sandbox: the image the checkout built, and the checkout. */
export const checkoutEnvironment = (): { readonly localImage: EnvironmentLocalImage; readonly container: string } | undefined => {
    if (demoCheckout === undefined) {
        return undefined;
    }
    const localImage: EnvironmentLocalImage = checkoutFreshness === undefined ? { base: BASE, root: ROOT } : { base: BASE, root: ROOT, checkout: checkoutFreshness };
    return { localImage, container: `intentic-sandbox-${SLUG}` };
};

/* ---- the rebuild's log, as `pnpm rebuild:sandbox` writes it ---- */

interface Printed {
    readonly at: number;
    readonly text: string;
}
type Step = Printed | { readonly at: number; readonly gate: true } | { readonly at: number; readonly exit: number };

const SECOND = 1_000;
// A rebuild of this repo on a warm cache: the compile, the image, and the swap after the gate, each as long as the past
// run seeded below says, so "~1m 20s" beside a step is what that step then takes here.
const COMPILE_MS = 80 * SECOND;
const GATE_AT = 150 * SECOND;
const SWAP_MS = 30 * SECOND;

const PACKAGES = [
    `base`, `constants`, `tsconfig`, `json`, `sandbox-contract`, `api-contract`, `contract-serve`, `extension-manifest`,
    `extension-api`, `capability-catalog`, `network-protocol`, `keyring`, `output-cleaners`, `privacy-detect`, `code-read`,
    `acp-events`, `agent-context`, `connector-runtime`, `sandbox-run`, `issue-sdk`, `fileq`, `ocr`, `lsp`, `browser`,
    `machine`, `local-files`, `host-agents`, `entry-css`, `ui`, `extension-ui`, `ext-activity`, `ext-approvals`,
    `ext-automations`, `ext-browsers`, `ext-connectors`, `ext-devices`, `ext-git-history`, `ext-passwords`, `ext-phones`,
    `ext-pipelines`, `ext-preview`, `ext-viewers`, `acp-bridge`, `agent-cli`, `cli`, `web`, `sandbox-openapi`, `sandbox`,
].map((name) => `@intentic/${name}`);
// Turbo replays the leaves from its cache and rebuilds what the change reached.
const CACHED = 29;
const hashOf = (index: number): string => ((index + 7) * 0x9e3779b1).toString(16).padStart(8, `0`).slice(-8).repeat(2);

const compileSteps = (): Printed[] => {
    const steps: Printed[] = [
        { at: 0, text: `> intentic@0.0.0 rebuild:sandbox ${ROOT}` },
        { at: 0, text: `> pnpm build:sandbox && sh _sandbox/sandbox/scripts/dev-sandbox.sh ${SLUG}` },
        { at: 0, text: `` },
        { at: 900, text: `> intentic@0.0.0 build:sandbox ${ROOT}` },
        { at: 900, text: `> turbo run build --filter=@intentic/sandbox... && sh _tools/scripts/image/prepare-image-trees.sh` },
        { at: 900, text: `` },
        { at: 2_400, text: `• Packages in scope: @intentic/cli, @intentic/sandbox, @intentic/web` },
        { at: 2_400, text: `• Running build in 12 packages` },
        { at: 2_400, text: `• Remote caching disabled` },
    ];
    PACKAGES.forEach((name, index) => {
        if (index < CACHED) {
            const at = 3_000 + index * 600;
            steps.push({ at, text: `${name}:build: cache hit, replaying logs ${hashOf(index)}` });
            steps.push({ at, text: `${name}:build: > tsc -b` });
            return;
        }
        const at = 21_000 + (index - CACHED) * 2_950;
        steps.push({ at, text: `${name}:build: cache miss, executing ${hashOf(index)}` });
        if (name === `@intentic/web`) {
            steps.push({ at: at + 900, text: `${name}:build: vite v7.1.4 building for production...` });
            steps.push({ at: at + 2_400, text: `${name}:build: ✓ 2841 modules transformed.` });
            return;
        }
        steps.push({ at: at + 1_200, text: `${name}:build: > tsc -b` });
    });
    steps.push(
        { at: 78_200, text: `` },
        { at: 78_200, text: ` Tasks:    ${PACKAGES.length} successful, ${PACKAGES.length} total` },
        { at: 78_200, text: `Cached:    ${CACHED} cached, ${PACKAGES.length} total` },
        { at: 78_200, text: `  Time:    1m17.904s` },
        { at: 78_200, text: `` },
        { at: 79_400, text: `image trees ready in .image-out/` },
    );
    return steps;
};

// The base image's thirty steps: the first eleven from the layer cache, the rest run again from the change's layer on.
const LAYERS = [
    `FROM docker.io/library/node:24-bookworm-slim@sha256:3c1f…`,
    `RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git openssh-client`,
    `RUN curl -fsSL https://download.docker.com/linux/debian/gpg | gpg --dearmor -o /etc/apt/keyrings/docker.gpg`,
    `RUN apt-get update && apt-get install -y --no-install-recommends docker-ce-cli docker-buildx-plugin`,
    `RUN corepack enable && corepack prepare pnpm@10.15.0 --activate`,
    `COPY _tools/image/rootfs/ /`,
    `RUN useradd --create-home --shell /bin/bash agent`,
    `RUN install-chromium.sh`,
    `RUN install-desktop.sh`,
    `COPY .image-out/lockfile/ /opt/intentic/`,
    `RUN pnpm fetch --prod`,
    `COPY .image-out/sandbox/ /opt/intentic/sandbox/`,
    `COPY .image-out/cli/ /opt/intentic/cli/`,
    `RUN pnpm --filter @intentic/sandbox --prod deploy /opt/intentic/sandbox`,
    `COPY .image-out/web/ /opt/intentic/web/`,
    `COPY .image-out/extensions/ /opt/intentic/extensions/`,
    `RUN node /opt/intentic/sandbox/dist/bin/prepare-extensions.js`,
    `COPY _sandbox/sandbox/skills/ /opt/intentic/skills/`,
    `RUN /opt/intentic/cli/bin/intentic --version`,
    `COPY _sandbox/sandbox/scripts/entrypoint.sh /usr/local/bin/`,
    `RUN chmod +x /usr/local/bin/entrypoint.sh`,
    `COPY _sandbox/sandbox/config/ /etc/intentic/`,
    `RUN ln -s /opt/intentic/cli/bin/intentic /usr/local/bin/intentic`,
    `RUN mkdir -p /work /history && chown agent:agent /work /history`,
    `COPY _tools/image/profile.d/ /etc/profile.d/`,
    `RUN /opt/intentic/sandbox/dist/bin/selftest.js --image`,
    `ENV INTENTIC_IMAGE=dev`,
    `WORKDIR /work`,
    `USER agent`,
    `ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]`,
] as const;
const FROM_CACHE = 11;
const LAYER_STEP = 1;
const layerStartAt = (index: number): number =>
    index < FROM_CACHE ? 85_000 + index * 400 : 90_000 + (index - FROM_CACHE) * Math.floor(49_000 / (LAYERS.length - FROM_CACHE));
const layerLine = (index: number): string => `#${index + 5} [base ${index + LAYER_STEP}/${LAYERS.length}] ${LAYERS[index] ?? ``}`;

const imageSteps = (): Printed[] => {
    const steps: Printed[] = [
        { at: 80_300, text: `#0 building with "default" instance using docker driver` },
        { at: 80_300, text: `` },
        { at: 80_400, text: `#1 [internal] load build definition from Dockerfile` },
        { at: 80_500, text: `#1 transferring dockerfile: 11.42kB done` },
        { at: 80_500, text: `#1 DONE 0.0s` },
        { at: 81_000, text: `#2 [internal] load metadata for docker.io/library/node:24-bookworm-slim` },
        { at: 82_200, text: `#2 DONE 1.2s` },
        { at: 82_300, text: `#3 [internal] load .dockerignore` },
        { at: 82_300, text: `#3 DONE 0.0s` },
        { at: 82_400, text: `#4 [internal] load build context` },
        { at: 84_400, text: `#4 transferring context: 48.31MB 1.9s done` },
        { at: 84_400, text: `#4 DONE 2.0s` },
    ];
    LAYERS.forEach((_, index) => {
        const at = layerStartAt(index);
        steps.push({ at, text: layerLine(index) });
        if (index < FROM_CACHE) {
            steps.push({ at: at + 100, text: `#${index + 5} CACHED` });
            return;
        }
        const took = (layerStartAt(index + 1) - at - 200) / SECOND;
        steps.push({ at: at + 1_000, text: `#${index + 5} ${(1 + (index % 3) * 0.37).toFixed(3)} …` });
        steps.push({ at: at + 2_300, text: `#${index + 5} DONE ${took.toFixed(1)}s` });
    });
    steps.push(
        { at: 140_500, text: `#35 exporting to image` },
        { at: 143_800, text: `#35 exporting layers 3.9s done` },
        { at: 144_000, text: `#35 writing image sha256:5c0f2a91d7e39c41e07b2d58aa4f61b7c2e0d93ab1f7e6c3d8a24b5f9e0c1d27 done` },
        { at: 144_000, text: `#35 naming to docker.io/library/${BASE} done` },
        { at: 144_000, text: `#35 DONE 4.1s` },
        // dev-sandbox.sh, then ic's overlay on the image: the image step's tail, which ic narrates without being the swap.
        { at: 144_500, text: `intentic: mounting 9 compiled tree(s) from the working tree — daemon edits restart with dev-restart.sh.` },
        { at: 145_000, text: `intentic: building the checkout's ic CLI…` },
        { at: 145_200, text: `   Compiling ic v1.0.0 (${ROOT}/_hosts/ic)` },
        { at: 147_100, text: `    Finished \`release\` profile [optimized] target(s) in 1.94s` },
        { at: 147_300, text: `intentic: building the environment from its current recipe, since ${BASE} did not write its own. The Environment card may ask for one more rebuild afterwards.` },
        { at: 147_400, text: `intentic: building ${ENV_IMAGE} — the overlay's tooling on top of ${BASE}…` },
        { at: 147_600, text: `#1 [internal] load build definition from environment.Dockerfile` },
        { at: 147_700, text: `#1 DONE 0.0s` },
        { at: 147_900, text: `#5 [1/3] FROM docker.io/library/${BASE}` },
        { at: 148_200, text: `#6 [2/3] RUN apt-get update && apt-get install -y --no-install-recommends postgresql-client` },
        { at: 148_200, text: `#6 CACHED` },
        { at: 148_500, text: `#7 [3/3] RUN npx playwright install --with-deps chromium` },
        { at: 148_500, text: `#7 CACHED` },
        { at: 148_900, text: `#8 exporting to image` },
        { at: 149_400, text: `#8 naming to docker.io/library/${ENV_IMAGE} done` },
        { at: 149_500, text: `#8 DONE 0.4s` },
    );
    return steps;
};

// What ic says once the gate lets it through, as recreate.blood prints it in a log (ui.blood: `intentic: ` narration).
const swapSteps = (): Step[] => [
    { at: GATE_AT, gate: true },
    { at: GATE_AT + 400, text: `intentic: pre-flighting the state conversions of ${ENV_IMAGE} on this sandbox's data (read-only)…` },
    { at: GATE_AT + 5_000, text: `intentic: backed up ${SLUG}'s state before the swap (snapshot 479bdfba).` },
    { at: GATE_AT + 8_000, text: `intentic: recreating the sandbox from ${ENV_IMAGE}…` },
    { at: GATE_AT + 12_000, text: `intentic: waiting for the sandbox daemon to come up…` },
    { at: GATE_AT + 28_000, text: `intentic: sandbox is live on ${ENV_IMAGE} — docker logs -f intentic-sandbox-${SLUG}` },
    { at: GATE_AT + SWAP_MS, exit: 0 },
];

const SUCCESS: readonly Step[] = [...compileSteps(), ...imageSteps(), ...swapSteps()];

// The image build failing in its fourteenth layer, the way a lockfile out of step with a package.json does.
const FAILING_LAYER = 13;
const FAIL_AT = layerStartAt(FAILING_LAYER) + 1_400;
const DEPLOY = `pnpm --filter @intentic/sandbox --prod deploy /opt/intentic/sandbox`;
const OUTDATED = `ERR_PNPM_OUTDATED_LOCKFILE  Cannot install with "frozen-lockfile" because pnpm-lock.yaml is not up to date with <ROOT>/_sandbox/sandbox/package.json`;
const FAILURE: readonly Step[] = [
    ...[...compileSteps(), ...imageSteps()].filter((step) => step.at < layerStartAt(FAILING_LAYER)),
    { at: layerStartAt(FAILING_LAYER), text: layerLine(FAILING_LAYER) },
    { at: FAIL_AT - 400, text: `#18 0.912 Lockfile is up to date, resolution step is skipped` },
    { at: FAIL_AT, text: `#18 1.204 ${OUTDATED}` },
    { at: FAIL_AT, text: `#18 1.205 ` },
    { at: FAIL_AT, text: `#18 1.205 Note that in CI environments this setting is true by default. If you still need to run install in such cases, use "pnpm install --no-frozen-lockfile"` },
    { at: FAIL_AT + 200, text: `#18 ERROR: process "/bin/sh -c ${DEPLOY}" did not complete successfully: exit code: 1` },
    { at: FAIL_AT + 300, text: `------` },
    { at: FAIL_AT + 300, text: ` > [base 14/30] RUN ${DEPLOY}:` },
    { at: FAIL_AT + 300, text: `1.204 ${OUTDATED}` },
    { at: FAIL_AT + 300, text: `------` },
    { at: FAIL_AT + 300, text: `Dockerfile:91` },
    { at: FAIL_AT + 300, text: `ERROR: failed to solve: process "/bin/sh -c ${DEPLOY}" did not complete successfully: exit code: 1` },
    { at: FAIL_AT + 500, text: ` ELIFECYCLE  Command failed with exit code 1.` },
    { at: FAIL_AT + 600, exit: 1 },
];

const TASK_STARTED = /:build: cache (?:hit|miss|bypass)/;
const TASKS_SUMMARY = /Tasks: +\d+ successful, +(\d+) total/;
// `dev-rebuild-log` reads `tail -c 12000 | tail -n 80`.
const TAIL_LINES = 80;

/** The hold file beside the log: `dev-rebuild-hold` makes it, `-release` removes it, and `dev-rebuild` clears it first. */
let holdFile = false;

// One rebuild's log, written as the clock reaches each step: read, held, let through or stopped by the commands below. Its
// clock starts when it is first asked about, at `offset` into its script, so a state met on page load is the same state
// however long the page took to open the overview.
class Rebuild {
    private readonly printed: string[] = [];
    private next = 0;
    private origin: number | undefined;
    private pausedMs = 0;
    private heldSince: number | undefined;
    private grewAt = 0;
    private swapped = false;
    exit: number | undefined;

    constructor(
        private readonly script: readonly Step[],
        private readonly offset: number,
        private readonly ended: (rebuild: Rebuild) => void = () => undefined,
    ) {}

    get alive(): boolean {
        return this.exit === undefined;
    }

    get pastGate(): boolean {
        return this.swapped;
    }

    /** Milliseconds the gate has held the restart, or undefined while it is not holding. */
    heldFor(now: number): number | undefined {
        return this.heldSince === undefined ? undefined : now - this.heldSince;
    }

    tick(now: number): void {
        this.origin ??= now - this.offset;
        while (this.exit === undefined && this.heldSince === undefined) {
            const step = this.script[this.next];
            const due = step === undefined ? undefined : this.origin + this.pausedMs + step.at;
            if (step === undefined || due === undefined || due > now) {
                return;
            }
            this.next += 1;
            if (`gate` in step) {
                if (holdFile) {
                    this.heldSince = due;
                    this.print(DEV_REBUILD_WAITING_MARK, due);
                    return;
                }
                this.passGate(due);
            } else if (`exit` in step) {
                this.end(step.exit, due);
            } else {
                this.print(step.text, due);
            }
        }
    }

    release(now: number): void {
        this.tick(now);
        if (this.heldSince !== undefined) {
            this.pausedMs += now - this.heldSince;
            this.heldSince = undefined;
            this.passGate(now);
            this.tick(now);
        }
    }

    cancel(now: number): DeviceCommandResult {
        this.tick(now);
        if (this.swapped && this.alive) {
            return said(
                false,
                `The rebuild is already restarting the sandbox onto its new image, and that can't be stopped halfway. It reconnects on its own when it is done.`,
            );
        }
        if (!this.alive) {
            return said(true, `That rebuild had already ended.`);
        }
        this.print(``, now);
        this.print(DEV_REBUILD_CANCEL_MARK, now);
        this.end(130, now);
        return said(true, `Cancelled. The sandbox keeps running the image it had.`);
    }

    /** `dev-rebuild-log`'s stdout: the marks it prints first, then the log's tail. */
    read(now: number): string {
        this.tick(now);
        const counted = this.printed.filter((line) => TASK_STARTED.test(line)).length;
        const total = this.printed.map((line) => TASKS_SUMMARY.exec(line)?.[1]).findLast((found) => found !== undefined);
        return [
            `${DEV_REBUILD_ALIVE_MARK} ${this.alive ? 1 : 0}`,
            `${DEV_REBUILD_QUIET_MARK} ${Math.max(0, Math.round((now - this.grewAt) / SECOND))}`,
            `${DEV_REBUILD_HOLD_MARK} ${holdFile ? 1 : 0}`,
            `${DEV_REBUILD_TASKS_MARK} ${counted} ${total ?? `-`}`,
            ...this.printed.slice(-TAIL_LINES),
        ].join(`\n`);
    }

    private print(text: string, at: number): void {
        this.printed.push(text);
        this.grewAt = at;
    }

    private passGate(at: number): void {
        this.swapped = true;
        this.print(DEV_REBUILD_SWAP_MARK, at);
    }

    // The build's own shell writes the exit mark after a blank line; a cancel writes it after its own mark.
    private end(code: number, at: number): void {
        if (code !== 130) {
            this.print(``, at);
        }
        this.print(`${DEV_REBUILD_EXIT_MARK} ${code}`, at);
        this.exit = code;
        holdFile = false;
        this.ended(this);
    }
}

const said = (ok: boolean, message: string): DeviceCommandResult => ({ ok, refused: false, message });

/* ---- the sandbox catching up with the page ---- */

// Whether the sandbox is behind this page: every state but a fresh one and a finished rebuild, until a rebuild swaps it
// onto the checkout's build or the drift row's own restart runs.
const DRIFTING: ReadonlySet<CheckoutState> = new Set([`drift`, ...OUT_OF_REACH, `building`, `image`, `swap`, `held`, `failed`]);
let drifting = demoCheckout !== undefined && DRIFTING.has(demoCheckout);

const resurfaced = new Set<() => void>();
/** Called when the sandbox's routes change under an open stream (a swap or restart), which a new hello frame says. */
export const onCheckoutResurfaced = (listener: () => void): void => void resurfaced.add(listener);

const catchUp = (): void => {
    const stale = checkoutFreshness !== undefined && checkoutFreshness.state !== `current`;
    if (!drifting && !stale) {
        return;
    }
    drifting = false;
    if (checkoutFreshness !== undefined) {
        checkoutFreshness = { state: `current`, changes: [], devMounts: true, head: checkoutFreshness.head };
    }
    for (const listener of resurfaced) {
        listener();
    }
};

// Parts this sandbox lacks (network disks, a terminal's scrollback) and two it shapes with an optional part fewer: the
// same core print, a different wire one (useDaemonRoutes.ts `additive`), which the card lists as small differences. The
// two usage reads are left out too, and not only for the picture: the editor asks them only of a daemon that names them
// (`advertisesRoute`), and the demo serves neither, so naming them would trade a chip for a stream of 404s.
const NOT_YET = new Set([`system.terminalScrollback`, `usage.capacity`, `usage.placement`]);
const MISSING = (name: string): boolean => name.startsWith(`netdisk.`) || NOT_YET.has(name);
const ADDITIVE_IN = [`ports.`, `settings.`];

type RouteSurface = Pick<Hello, `routes` | `rawRoutes` | `prints`>;
let behind: RouteSurface | undefined;
const behindSurface = (): RouteSurface => {
    if (behind !== undefined) {
        return behind;
    }
    const prints = sandboxRoutePrints();
    const additive = new Set(
        ADDITIVE_IN.map((prefix) => Object.keys(prints).find((name) => name.startsWith(prefix) && !MISSING(name))).filter((name) => name !== undefined),
    );
    behind = {
        routes: SANDBOX_ROUTE_NAMES.filter((name) => !MISSING(name)),
        rawRoutes: [...RAW_ROUTE_NAMES],
        prints: Object.fromEntries(
            Object.entries(prints)
                .filter(([name]) => !MISSING(name))
                .map(([name, [wire, core]]) => [name, [additive.has(name) ? `${wire}+` : wire, core]]),
        ),
    };
    return behind;
};

/** The route surface the hello frame advertises: a sandbox behind this page while it drifts, nothing said otherwise. */
export const checkoutRouteSurface = (): Partial<RouteSurface> => (drifting ? behindSurface() : {});

/** The drift row's own "Restart sandbox" (`dev-restart`): the sandbox comes back on the checkout's code a moment later. */
const RESTART_MS = 4_000;
export const restartDemoCheckout = (): void => {
    if (demoCheckout !== undefined) {
        setTimeout(catchUp, RESTART_MS);
    }
};

/* ---- the rebuilds this page load knows of ---- */

const HOUR = 3_600_000;
// Where each state meets its rebuild, by the script's own clock.
interface Preset {
    readonly script: readonly Step[];
    readonly offset: number;
    readonly held?: true;
}
const PRESETS = new Map<CheckoutState, Preset>([
    [`building`, { script: SUCCESS, offset: 28 * SECOND }],
    [`image`, { script: SUCCESS, offset: 112 * SECOND }],
    [`swap`, { script: SUCCESS, offset: GATE_AT + 6 * SECOND }],
    [`held`, { script: SUCCESS, offset: GATE_AT + 4 * SECOND, held: true }],
    // One read while it is still going, and the next one finds it ended: the card follows it to its end as it would one
    // it watched, rather than meeting an exit mark it never saw coming.
    [`done`, { script: SUCCESS, offset: GATE_AT + SWAP_MS - 2_500 }],
    [`failed`, { script: FAILURE, offset: FAIL_AT - 2_500 }],
]);

// A rebuild that swapped the sandbox has caught it up with the checkout.
const onEnded = (rebuild: Rebuild): void => {
    if (rebuild.exit === 0 && rebuild.pastGate) {
        catchUp();
    }
};

const preset = demoCheckout === undefined ? undefined : PRESETS.get(demoCheckout);
// The last rebuild, three hours ago, which a fresh state's log still holds: ended, so the card offers a new one.
const lastRun = (): Rebuild => {
    const old = new Rebuild(SUCCESS, GATE_AT + SWAP_MS + 3 * HOUR);
    old.tick(Date.now());
    return old;
};
let current: Rebuild | undefined = demoCheckout === undefined ? undefined : preset === undefined ? lastRun() : new Rebuild(preset.script, preset.offset, onEnded);
holdFile = preset?.held === true;

/** Whether the sandbox's "at a quiet moment" wait may let the gate through now: the build is held there, past `settleMs`. */
export const demoGateSettled = (settleMs: number): boolean => {
    const now = Date.now();
    current?.tick(now);
    if (current === undefined || !current.alive || current.pastGate) {
        return true;
    }
    return (current.heldFor(now) ?? -1) >= settleMs;
};

export const holdDemoRebuild = (): void => {
    current?.tick(Date.now());
    holdFile = true;
};

export const releaseDemoRebuild = (): void => {
    holdFile = false;
    current?.release(Date.now());
};

// THE CARD'S DEVICE COMMANDS, answered as the machine answers them (_sandbox/sandbox/src/hosts/device-commands.ts): the
// sentence each prints, and for the log its marks and tail. Undefined for any other command.
export const devRebuildCommand = (command: string): DeviceCommandResult | undefined => {
    const now = Date.now();
    switch (command) {
        case `dev-rebuild`: {
            current?.tick(now);
            if (current?.alive === true) {
                return said(false, `A rebuild of this sandbox is already running on that device. Let it finish, or cancel it before starting another.`);
            }
            holdFile = false;
            current = new Rebuild(SUCCESS, 0, onEnded);
            current.tick(now);
            return said(
                true,
                `The rebuild is running on that device. Your sandbox restarts on the new image when it is built, and this page reconnects on its own.`,
            );
        }
        case `dev-rebuild-log`:
            return said(true, current?.read(now) ?? `${DEV_REBUILD_ALIVE_MARK} 0\n${DEV_REBUILD_QUIET_MARK} -`);
        case `dev-rebuild-hold`:
            holdDemoRebuild();
            return said(true, `The restart is held: the rebuild stops when its image is built, and waits for you before it touches the sandbox.`);
        case `dev-rebuild-release`:
            releaseDemoRebuild();
            return said(true, `The restart is let through: the sandbox restarts onto the new image as soon as it is built.`);
        case `dev-rebuild-cancel`:
            return current?.cancel(now) ?? said(false, `This rebuild left no record of its process, so it can't be stopped from here. Stop it on that device, or let it finish.`);
        default:
            return undefined;
    }
};

/* ---- what this browser remembers of the last rebuild ---- */

// The card times each step against the last run this browser watched end to end (@intentic/web rebuildHistory.ts), and
// follows a run it started before a reload from what that page kept with its restart (useDevRebuild.ts `KeptSchema`).
// Both seeded for the state: a past run of this repo's usual lengths, and a run dated where the state's rebuild began,
// so its clock counts from there.
//
// A page dates each step when it first sees it, so a state met on load is the card of a page reloaded mid-run: whatever
// ran before its first read counts to the step it last knew of. Two seeds keep that from reading as nonsense. A state
// still before the swap gets a start one usual compile back, so the compile reads its usual length and the step the
// state is on counts from the load. A state past the gate gets the restart step as a page keeps it across the reload the
// swap usually causes, so every step reads as the page saw it. `building`
// is the one run met from its start: wait on it for a card that watched every step (the gate is about two minutes on).
const TOOK_KEY = `intentic.devRebuild.${SLUG}.took`;
const RUN = `sandbox/${SLUG}/checkout-rebuild`;
const KEPT_KEY = `intentic.restart.${DEMO_SANDBOX.id}.${RUN}`;
const seedBrowser = (): void => {
    if (demoCheckout === undefined) {
        return;
    }
    const now = Date.now();
    window.localStorage.setItem(
        TOOK_KEY,
        JSON.stringify({ v: 3, ms: { compile: COMPILE_MS, image: GATE_AT - COMPILE_MS, swap: SWAP_MS }, tasks: PACKAGES.length, at: now - 3 * HOUR }),
    );
    if (preset === undefined) {
        window.localStorage.removeItem(KEPT_KEY);
        return;
    }
    const pastGate = preset.held !== true && preset.offset > GATE_AT;
    const startedAt = now - (pastGate ? preset.offset : Math.min(preset.offset, COMPILE_MS));
    const stageAt = { compile: startedAt, image: startedAt + COMPILE_MS, swap: startedAt + GATE_AT };
    window.localStorage.setItem(
        KEPT_KEY,
        JSON.stringify({
            sandbox: DEMO_SANDBOX.id,
            id: RUN,
            what: `Rebuilding from your checkout`,
            quiet: { title: `Restarting onto your new build`, detail: `About half a minute, then this page reconnects.` },
            startedAt: now,
            follow: { startedAt, restart: pastGate ? { heardAt: now, stageAt, assumed: false } : undefined },
        }),
    );
};
seedBrowser();

export const checkoutNote = (): string | undefined =>
    demoCheckout === undefined ? undefined : `[demo] a sandbox built from its checkout, rebuild state "${demoCheckout}" (?checkout=none ends it)`;
