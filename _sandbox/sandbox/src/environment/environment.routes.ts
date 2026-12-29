import { SingleFlight } from "@intentic/base/async";
import { environmentContract } from "@intentic/sandbox-contract/contracts/environment.contract";
import type { Environment } from "@intentic/sandbox-contract/schemas/environment";
import { implement, ORPCError } from "@orpc/server";
import { callerEmail, ensureMaintainer } from "../auth/owner-gates.js";
import type { Services } from "../composition.js";
import type { OrpcContext } from "../app-env.js";
import type { RebuildWhenIdle } from "../hosts/idle/rebuild-when-idle.js";
import { createDevSwapWhenIdle, type DevSwapWhenIdle } from "../hosts/idle/dev-swap-when-idle.js";
import { runDeviceCommand } from "../hosts/device-commands.js";
import { type EnvironmentHardware, hardwareLacks } from "@intentic/sandbox-contract/schemas/hardware-needs";
import { readEnvironmentContents } from "./contents.js";
import { hardwareHere } from "../hosts/hardware-here.js";
import { readHardwareNeeds, writeHardwareNeeds } from "./hardware/hardware-needs.js";
import { liveApplyAgainst, liveApplyOf } from "./live/live-apply.js";
import { migratableBlocks, parseKept, readNixCoverage } from "./nix/nix-coverage.js";
import { nixKeptPath, nixProfileState } from "./nix/nix-profile.js";
import { nixStoreHere } from "./nix/nix-store-volume.js";
import { approveEnvironment, decideRuntimeInstall, readEnvironment, rejectEnvironment, removeFromEnvironment } from "./environment.js";
import { checkoutFreshnessNow } from "./checkout-freshness.js";
import { clearVersionCache } from "./version-probe.js";
import { opt } from "../opt.js";
import { sandboxSlugOf } from "@intentic/sandbox-run";
import { quietHoldsNow } from "../bootstrap/restart/quiet-now.js";
import { heldSandboxes, manageDeviceSandbox } from "../hosts/device-reports.js";
import { nixVolumeRefusalFor } from "../hosts/flows/nix-volume-gate.js";
import { createRebuildWhenIdle } from "../hosts/idle/rebuild-when-idle.js";
import { fileRestartResume } from "../system/restart-resume.js";
import { sharedRebuildWaiter } from "./rebuild-waiter.js";
import { HOSTED_MACHINE, hostedSelfChange, hostedSelfChangeable, platformSelfDoor } from "../system/updates/hosted-self-change.js";
import type { DeviceFlowLine } from "@intentic/sandbox-contract/schemas/devices";

// The agent-proposed overlay Dockerfile (.intentic/config/environment.Dockerfile): members read it, only the owner
// approves (copies it to the approved file) or rejects (deletes the proposal). The rebuild itself runs outside the
// container, pinned to the approved hash, so approval here never mutates the running sandbox.

// `waiter` is the one rebuild waiting for a quiet moment here; every answer below carries it, so the card
// that asked, or any other page, sees it waiting, starting, or refused. Built by app.ts from the hosts' own verbs, since
// hosts reach environment and importing them here would close a cycle.
// `swapWaiter` is its counterpart for a rebuild from the checkout: that build's restart, held at its gate until a quiet
// moment (dev-swap-when-idle.ts), carried on every answer the same way.
const environmentReader =
    (services: Services, waiter: RebuildWhenIdle, swapWaiter: DevSwapWhenIdle) =>
    async (): Promise<Environment> => {
        const environment = await readEnvironment(services);
        const { localImage } = environment;
        const migrationOf = async (nix: Awaited<ReturnType<typeof nixProfileState>>) => ({
            nix,
            migration: await nixMigrationOf(services, environment.custom?.content, nix !== undefined),
        });
        const [liveApply, { nix, migration }, checkout, hardware] = await Promise.all([
            // Whether the approved overlay waiting for a rebuild could go in without a restart (live/live-apply.ts).
            liveApplyAgainst(services, environment.approved),
            nixProfileState().then(migrationOf),
            // A row for a developer; a checkout that could not be looked at leaves it out, never the environment with it.
            localImage === undefined
                ? undefined
                : checkoutFreshnessNow().catch((error: unknown) => {
                      services.logger.warn({ err: error }, "environment: the checkout this sandbox was built from could not be compared with it");
                      return undefined;
                  }),
            hardwareOf(services),
        ]);
        return {
            ...environment,
            waitsForAgents: true,
            ...opt("liveApply", liveApply),
            ...opt("nixProfile", nix),
            ...opt("nixMigration", migration),
            hardware,
            ...opt("rebuildWhenIdle", waiter.state()),
            ...opt("devSwapWhenIdle", swapWaiter.state()),
            ...(localImage === undefined ? {} : { localImage: { ...localImage, ...opt("checkout", checkout) } }),
        };
    };

// What the environment needs of a computer, and which of it this sandbox does not have where it runs now.
const hardwareOf = async (services: Services): Promise<EnvironmentHardware> => {
    const needs = await readHardwareNeeds(services.workspace.root);
    return { needs: needs ?? {}, lacks: needs === undefined ? [] : hardwareLacks(needs, await hardwareHere(services)) };
};

// The card's "Move to Nix" offer: the approved blocks that could leave the image, where there is a store to take them.
// Read off the section's text and one mount table, no probe, since GET /environment is polled.
const nixMigrationOf = async (services: Services, custom: string | undefined, profile: boolean): Promise<Environment["nixMigration"]> => {
    if (custom === undefined || custom.trim() === "" || !(profile || (await nixStoreHere()))) {
        return undefined;
    }
    const [first, ...rest] = migratableBlocks(custom, parseKept(await services.files.read(nixKeptPath(services.workspace.root))));
    return first === undefined ? undefined : { blocks: [first, ...rest] };
};

// A hosted sandbox's rebuild of the approved overlay `hash`, asked of the platform with the recipe this sandbox holds
// approved, which the platform re-hashes against it (system/updates/hosted-self-change.ts). A recipe approved again since the ask
// is not built in its place: the wait says so, and the next ask builds the new one.
async function* hostedRebuild(services: Services, hash: string | undefined): AsyncGenerator<DeviceFlowLine> {
    const approved = (await readEnvironment(services)).approved;
    if (hash === undefined || approved?.hash !== hash) {
        yield { kind: "error", message: "The approved environment changed since this rebuild was asked for: ask for it again." };
        return;
    }
    yield* hostedSelfChange(platformSelfDoor(services.config), { op: "rebuild", hash, content: approved.content });
}

// The agent-proposed overlay Dockerfile: members read, the owner approves, rejects, runtime-installs a line, takes
// one tool out, or has the rebuild wait for a quiet moment.
export const createEnvironmentRoutes = (services: Services) => {
    const i = implement(environmentContract).$context<OrpcContext>();
    // Shared with a yes the owner's guardrails gave (needs/rebuild-unasked.ts), so the card shows and cancels either's wait.
    // (2026-12-19) On a hosted sandbox the platform builds it instead of a device (hostedRebuild), named HOSTED_MACHINE.
    const hosted = hostedSelfChangeable(services.config);
    const waiter = sharedRebuildWaiter(services, () =>
        createRebuildWhenIdle({
            holds: (since, askedBy) => quietHoldsNow(services, since, askedBy),
            relay: (host, flow) => (hosted ? hostedRebuild(services, flow.hash) : manageDeviceSandbox(services, host, flow)),
            refusal: async (host, flow) => (hosted ? undefined : await nixVolumeRefusalFor(services, host, flow, heldSandboxes(host))),
            restartResume: fileRestartResume(services.config.historyRoot),
            slug: () => sandboxSlugOf(services.config.sandbox.name) ?? (hosted ? HOSTED_MACHINE : undefined),
            logger: services.logger,
        }),
    );
    const swapWaiter = createDevSwapWhenIdle({
        holds: (since, askedBy) => quietHoldsNow(services, since, askedBy),
        run: (host, command) => runDeviceCommand(services, { id: host, command }),
        restartResume: fileRestartResume(services.config.historyRoot),
        logger: services.logger,
    });
    const environmentNow = environmentReader(services, waiter, swapWaiter);
    // Coalesces concurrent GET /environment reads (multiple tabs + GET /system/needs-you) into one pass with no stale TTL.
    const viewFlight = new SingleFlight<string, Environment>();
    return {
        view: i.view.handler(() => viewFlight.run("view", environmentNow)),
        // The same sandbox read as contents, versions read back from the tool, rather than the recipe; split out since
        // /environment is polled constantly and version probes would tax every tab. `refresh` avoids caching a mid-session
        // install as missing.
        contents: i.contents.handler(({ input }) => {
            if (input.refresh !== undefined) {
                clearVersionCache();
                // Not awaited: the sweep persists its own snapshot and the watcher refetches when the answer lands.
                void services.driftSweep.refresh();
            }
            return readEnvironmentContents(services);
        }),
        // What each custom block gives and whether the Nix profile does too (nix/nix-coverage.ts): `environment retire --check`.
        nixCoverage: i.nixCoverage.handler(() => readNixCoverage(services)),
        approve: i.approve.handler(async ({ input, context }) => {
            await ensureMaintainer(services, context.headers);
            const failure = await approveEnvironment(services, input.hash);
            if (failure === "missing") {
                throw new ORPCError("NOT_FOUND", { message: "no proposal to approve" });
            }
            if (failure === "mismatch") {
                throw new ORPCError("CONFLICT", { message: "the proposal changed since it was reviewed, refresh and re-approve" });
            }
            if (failure === "invalid") {
                throw new ORPCError("BAD_REQUEST", {
                    message: "the proposal must contain only RUN/ENV content, no FROM (the daemon owns the base image) and no intentic:runtime lines",
                });
            }
            return environmentNow();
        }),
        reject: i.reject.handler(async ({ context }) => {
            await ensureMaintainer(services, context.headers);
            await rejectEnvironment(services);
            return environmentNow();
        }),
        // Owner decision on one recurring install: `adopt` writes its draft immediately, bypassing the sweep's gates since
        // the owner asked; `dismiss` tombstones it and its auto-draft, `restore` undoes that. Owner-gated, like approve.
        decideRuntimeInstall: i.decideRuntimeInstall.handler(async ({ input, context }) => {
            await ensureMaintainer(services, context.headers);
            if ((await decideRuntimeInstall(services, input)) === "unavailable") {
                throw new ORPCError("NOT_FOUND", { message: "no runtime install by that name has a mechanical overlay step" });
            }
            return environmentNow();
        }),
        // Takes one tool out: its approved block (the overlay then waits for a rebuild), its pending draft, or both, and a
        // copy an agent's branch still carries does not bring it back. Owner-gated, like approve.
        remove: i.remove.handler(async ({ input, context }) => {
            await ensureMaintainer(services, context.headers);
            if ((await removeFromEnvironment(services, input.block)) === "missing") {
                throw new ORPCError("NOT_FOUND", { message: "nothing by that name is in the environment or waiting to join it" });
            }
            return environmentNow();
        }),
        // Rebuild at a quiet moment, by the device named, as its Rebuild button would; at once when it is one now.
        // The same floor as that button's door (the device routes).
        rebuildWhenIdle: i.rebuildWhenIdle.handler(async ({ input, context }) => {
            await ensureMaintainer(services, context.headers);
            // Applied live only when the overlays say it can be (the device's ic still has the last word).
            const live = input.live === true ? await liveApplyOf(services) : undefined;
            if (input.live === true && live?.eligible !== true) {
                throw new ORPCError("CONFLICT", { message: live?.reason ?? "nothing waits to be applied" });
            }
            if ((await waiter.ask({ ...input, askedBy: await callerEmail(services, context.headers) })) === "unnamed") {
                throw new ORPCError("CONFLICT", { message: "this sandbox has no name a device could rebuild it by" });
            }
            return environmentNow();
        }),
        cancelRebuildWhenIdle: i.cancelRebuildWhenIdle.handler(async ({ context }) => {
            await ensureMaintainer(services, context.headers);
            if (waiter.cancel() === "started") {
                throw new ORPCError("CONFLICT", { message: "the rebuild has already started on the device, and restarts this sandbox when it is built" });
            }
            return environmentNow();
        }),
        // A checkout rebuild's restart, held at its gate and let through at a quiet moment, by this sandbox. The
        // same owner floor as the device commands that hold and release it by hand. A device that would not take the
        // hold is said in the answer's own `devSwapWhenIdle` (failed, in its words), not as an error: the ask was heard.
        devSwapWhenIdle: i.devSwapWhenIdle.handler(async ({ input, context }) => {
            await ensureMaintainer(services, context.headers);
            await swapWaiter.ask({ ...input, askedBy: await callerEmail(services, context.headers) });
            return environmentNow();
        }),
        hardware: i.hardware.handler(async () => ({ hardware: await hardwareOf(services) })),
        // Who may is the route's floor and its `agent` reach: it withholds work from machines and builds nothing.
        setHardware: i.setHardware.handler(async ({ input }) => {
            await writeHardwareNeeds(services.workspace.root, input);
            services.history.notifyUserWrite();
            return environmentNow();
        }),
        // Stops waiting; the hold itself is left for the page's next choice.
        cancelDevSwapWhenIdle: i.cancelDevSwapWhenIdle.handler(async ({ context }) => {
            await ensureMaintainer(services, context.headers);
            swapWaiter.cancel();
            return environmentNow();
        }),
    };
};
