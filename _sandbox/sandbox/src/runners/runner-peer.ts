import type { runnerContract } from "@intentic/sandbox-contract/contracts/runner.contract";
import type { NeedsAction } from "@intentic/sandbox-contract/policy/needs-action";
import {
    lacksRunnerCapability,
    type RunnerFacts,
    RUNNER_HEARTBEAT_MS,
    type RunnerHello,
    RunnerHelloSchema,
    type RunnerSummary,
} from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { HardwareNeeds } from "@intentic/sandbox-contract/schemas/hardware-needs";
import { buildParity, type SandboxBuild } from "@intentic/sandbox-contract/state/sandbox-build";
import type { ContractRouterClient } from "@orpc/contract";
import { z } from "zod";
import type { Services } from "../composition.js";
import { comparableBuild } from "../environment/overlay.js";
import { opt } from "../opt.js";
import type { PeerDoor } from "../peers/peer.js";
import type { PeerHub } from "../peers/peer-hub.js";
import { createPeerRoutes } from "../peers/peer-routes.js";
import type { PeerStore } from "../peers/peer-store.js";
import { parseDefinitionToml, settingsDefinition, settingsDrift } from "../definition/definition.js";
import { refreshRunnerFacts } from "./fleet-facts.js";
import { hardwareDriftLine, readHardwareNeeds } from "../environment/hardware/hardware-needs.js";
import { nixDriftLine, type ParentNix, parentNixPackages } from "../environment/nix/nix-runner-gap.js";
import { runnerEnrollmentsDocument, runnerPairConsumedDocument } from "../peers/enrollment.js";
import { pushRunnerPresentation } from "./naming/runner-label.js";
import { followRunnerFeed } from "./live/runner-feed.js";
import { tellMainLines } from "./runner-follow.js";
import { pushNixDeclaration } from "./runner-nix.js";
import { sendRunnerRules } from "./runner-rules.js";
import { ownLinkDown } from "../system/listeners/own-link.js";

// A runner is a peer door (peers/): this sandbox's own execution container elsewhere, dialling in with its durable
// token and serving runnerContract. Every pairing is minted replayable, since it ends up immortal once burned into a
// container's env; the enrollment also records which device asked for it, the only way back to stop that container.

export type RunnerClient = ContractRouterClient<typeof runnerContract>;
// What a runner's hello asserts about its build and declared shape, kept beside the live socket for the parity card.
// `definitionToml` is replaced in place after a successful settings push (peers/peers.routes.ts).
export type RunnerAnnounced = Pick<RunnerHello, "version" | "image" | "baseImage" | "baseDigest" | "channel" | "overlayHash" | "definitionToml" | "capabilities">;
export type RunnerHub = PeerHub<RunnerClient, RunnerAnnounced, RunnerFacts, never>;
export type RunnerStore = PeerStore<{ readonly host?: string | undefined; readonly label?: string | undefined }>;

// A runner redeems its pairing only when its container first boots, after `ic` has pulled a multi-gigabyte image and
// built the overlay on it; the relayed flow's own ceiling (hosts/device-reports.ts) bounds that wait.
const RUNNER_PAIR_TTL_MS = 60 * 60 * 1000;

export const RUNNER_PEER: PeerDoor<RunnerHello, RunnerAnnounced, { host: z.ZodOptional<z.ZodString>; label: z.ZodOptional<z.ZodString> }> = {
    slug: "runners",
    noun: "runner",
    store: {
        documents: { enrollments: runnerEnrollmentsDocument, consumed: runnerPairConsumedDocument },
        key: "runners",
        prefix: "irt_",
        extra: { host: z.string().optional(), label: z.string().optional() },
        replayable: true,
        pairTtlMs: RUNNER_PAIR_TTL_MS,
    },
    hub: {
        domain: "runners",
        // The runner's own watchdog is timed off the same number, which is why it lives in the contract both
        // sides read (runner-protocol.ts) rather than here.
        heartbeatMs: RUNNER_HEARTBEAT_MS,
        callTimeoutMs: 15 * 60 * 1000,
        // A runner serves runnerContract, which has no `mcp`: asking it for tools on every connect was a NOT_FOUND each time.
        listsTools: false,
        offline: (id) => ownLinkDown() ?? `The runner "${id}" is offline — its machine is asleep, or the runner container is down.`,
    },
    hello: {
        schema: RunnerHelloSchema,
        announced: ({ version, image, baseImage, baseDigest, channel, overlayHash, definitionToml, capabilities }) => ({
            version,
            image,
            ...opt("baseImage", baseImage),
            ...opt("baseDigest", baseDigest),
            ...opt("channel", channel),
            ...opt("overlayHash", overlayHash),
            ...opt("definitionToml", definitionToml),
            ...opt("capabilities", capabilities),
        }),
    },
    expired: "pairing expired or already used, mint a fresh one from the parent sandbox.",
};

// The build a runner's hello claims. A runner from before the hello named its base is its own image's base; "dev" is
// what a runner started by hand, with no image named, says (runner-link.ts), which names no base at all.
const announcedBuild = (announced: RunnerAnnounced | undefined): SandboxBuild | undefined =>
    announced === undefined
        ? undefined
        : {
              base: announced.baseImage ?? (announced.image === "dev" ? "" : announced.image),
              ...opt("baseDigest", announced.baseDigest),
              ...opt("overlay", announced.overlayHash),
          };

// One line per environment/settings difference. Overlay drift needs a rebuild and is surfaced, not enforced; settings are
// sent by themselves (runner-rules.ts), so a line of theirs stands only for a runner that has not taken them. A Nix profile that
// lacks this sandbox's packages, or a computer without its hardware, by the runner's last facts, is enforced too: no work
// nobody placed goes there while it does (runner-gap.ts). A bad claim costs its own line, not the list; undefined means never connected.
const runnerDriftLines = (
    parentBuild: SandboxBuild,
    parent: Awaited<ReturnType<typeof settingsDefinition>>,
    parentNix: ParentNix,
    hardware: HardwareNeeds | undefined,
    announced: RunnerAnnounced | undefined,
    facts: RunnerFacts | undefined,
): NeedsAction[] | undefined => {
    if (announced === undefined) {
        return undefined;
    }
    const lines: NeedsAction[] = [];
    const parentHash = parentBuild.overlay ?? "";
    const runnerHash = announced.overlayHash ?? "";
    if (parentHash !== runnerHash) {
        lines.push({
            subject: "Environment overlay",
            detail:
                runnerHash === ""
                    ? "This sandbox runs an environment overlay; the runner runs the bare image. Remove and re-add it to rebuild with the overlay."
                    : parentHash === ""
                      ? "The runner was built with an environment overlay this sandbox no longer runs. Remove and re-add it to rebuild bare."
                      : "The runner was built from a different overlay than this sandbox runs. Remove and re-add it to rebuild from the current one.",
        });
    }
    const nix = nixDriftLine(parentNix, facts);
    if (nix !== undefined) {
        lines.push(nix);
    }
    const lack = hardwareDriftLine(hardware, facts);
    if (lack !== undefined) {
        lines.push(lack);
    }
    if (announced.capabilities?.includes("parent-rules") !== true) {
        lines.push({
            subject: "Privacy shield and guardrails",
            detail: "The runner's build keeps its own, set as in a new sandbox, and does not hear of this sandbox's. Update the runner.",
        });
    }
    if (announced.definitionToml !== undefined) {
        try {
            lines.push(...settingsDrift(parent, parseDefinitionToml(announced.definitionToml)));
        } catch {
            lines.push({ subject: "Declared settings", detail: "The runner's declared settings could not be read; update the runner to a build both sides understand." });
        }
    }
    return lines;
};

// Every enrolled runner with whatever the hub knows right now; "enrolled but never connected" must read differently
// from "connected but asleep".
export const runnerSummaries = async (services: Services): Promise<RunnerSummary[]> => {
    const runners = await services.runners.list();
    if (runners.length === 0) {
        return [];
    }
    // Read once for the whole list, so every row's badge and drift lines are measured against the same build.
    const [parentBuild, parent, parentNix, hardware] = await Promise.all([
        comparableBuild(services),
        settingsDefinition(services),
        parentNixPackages(),
        readHardwareNeeds(services.workspace.root),
    ]);
    return runners.map((runner) => {
        const state = services.runnerHub.state(runner.id);
        const drift = runnerDriftLines(parentBuild, parent, parentNix, hardware, state.announced, state.facts);
        return {
            id: runner.id,
            ...opt("label", runner.label),
            ...opt("host", runner.host),
            online: state.online,
            ...opt("version", state.announced?.version),
            ...opt("image", state.announced?.image),
            ...opt("channel", state.announced?.channel),
            ...opt("overlayHash", state.announced?.overlayHash),
            ...opt("facts", state.facts),
            ...opt("lastSeen", state.lastSeen),
            // A checkout-built parent names no image to compare, so the guarantees it has and the runner lacks speak first.
            parity: state.announced !== undefined && lacksRunnerCapability(state.announced.capabilities) ? "outdated" : buildParity(parentBuild, announcedBuild(state.announced)),
            ...opt("drift", drift),
        };
    });
};

// The same list with every online runner's facts re-asked first (fleet-facts.ts), for a caller about to place work by
// how full each machine is: the hub otherwise still holds what a runner said when it connected.
export const freshRunnerSummaries = async (services: Services): Promise<RunnerSummary[]> => {
    await refreshRunnerFacts(
        services.runnerHub,
        (await services.runners.list()).map((runner) => runner.id),
    );
    return await runnerSummaries(services);
};

export const runnerPeerRoutes = (services: Services) =>
    createPeerRoutes(services, RUNNER_PEER, {
        store: services.runners,
        hub: services.runnerHub,
        // Fire-and-forget by the door's contract: a connect never waits on a name, or on the packages it is to build.
        onConnected: (id) => {
            void pushRunnerPresentation(services, id);
            void sendRunnerRules(services, id);
            void pushNixDeclaration(services, id);
            void tellMainLines(services, id);
            // Its conversations' jobs and watches, and word of its browsers and desktop, for as long as this socket holds.
            const client = services.runnerHub.client(id);
            if (client !== undefined) {
                void followRunnerFeed(services, id, client);
            }
        },
    });
