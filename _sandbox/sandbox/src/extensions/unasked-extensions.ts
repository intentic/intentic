import type { ExtensionManifest } from "@intentic/extension-manifest";
import { orgSectionRefusal } from "@intentic/sandbox-contract/policy/org-locks";
import { GUARDRAILS_APPROVER } from "@intentic/sandbox-contract/schemas/standing-grants";
import { type ExtensionHold, extensionHolds, holdExtensions } from "../capabilities/extension-inventory/extension-approvals.js";
import { extensionInventory, type PendingExtension } from "../capabilities/extension-inventory/installed-extensions.js";
import type { Services } from "../composition.js";
import { conversationTainted } from "../guard/turn-taint.js";
import { approveAndConverge } from "./extension-approve.js";
import { stopPendingExtensionProcesses } from "./extension-processes.js";

/* WORKSPACE EXTENSIONS THE OWNER'S GUARDRAILS APPROVE.

   An extension written into the workspace waits for the owner's Approve press, at the powers it declares, and runs
   nothing meanwhile. With `capabilities.extensions` allowed (Comfort), the guardrails give that yes instead: through the
   same door as the press and a land (extension-approve.ts), into the same ledger, recorded as theirs, so it stands in the
   list where the owner takes a yes back (needs/standing-grants.ts) and taking it back sends it to waiting again. Asked
   (Secure), what pending extensions left running is stopped and they wait for the press, as before. Settled as the
   daemon starts, whenever an extension's files change, and whenever the owner changes the guardrails.

   (2026-12-02, the guardrails audit) Three wait for the press under Comfort too, their processes stopped as under
   Secure. One that declares a daemon route (`permissions.daemon`): an agent can write the manifest, so the guardrails'
   yes would hand an agent's code whatever routes it listed. Every one found while a running turn has taken in outside
   content (guard/turn-taint.ts), as a proposal from such a turn waits on its card (needs/unasked.ts): the file-change
   settle runs within the watcher's quarter second of the write, while the turn that wrote it is still running, and the
   hold (extension-approvals.ts) keeps it waiting past that turn. And one the owner took back, held the same way. */

const HOLD_WORDS = {
    revoked: "the owner took its approval back",
    "outside-content": "it was found while a turn that had taken in outside content was running",
} as const satisfies Record<ExtensionHold, string>;

// Any `daemon:` power is enough: which route it names is beside the point, since the manifest is the agent's to write.
const declaresDaemonRoutes = (manifest: ExtensionManifest): boolean => (manifest.permissions?.daemon?.length ?? 0) > 0;

// Why one pending extension waits for a person's press despite Comfort, or undefined when the guardrails may approve it.
const heldBy = (extension: PendingExtension, holds: ReadonlyMap<string, ExtensionHold> | "all"): string | undefined => {
    if (holds === "all") {
        return "this build cannot read which extensions are held";
    }
    const hold = holds.get(extension.id);
    if (hold !== undefined) {
        return HOLD_WORDS[hold];
    }
    return declaresDaemonRoutes(extension.manifest) ? "it declares daemon routes" : undefined;
};

// The conversations with a turn running now: a port the boot wiring fills from the conversations it runs, which sit in a
// layer above this one.
export type LiveTurns = () => readonly string[];

const NO_LIVE_TURNS: LiveTurns = () => [];

/**
 * Approves every workspace extension waiting for a yes where the guardrails allow it; otherwise stops what they run.
 * `liveTurns` reads none when left out, which only a suite with no turns does: the daemon's callers always pass it.
 */
export const settlePendingExtensions = async (services: Services, liveTurns: LiveTurns = NO_LIVE_TURNS): Promise<void> => {
    // An organisation that holds Extensions has taken that yes from the owner's guardrails as from the owner.
    const held = orgSectionRefusal(await services.orgPolicy.current(), "extensions") !== undefined;
    if (held || services.guardrails.rule("capabilities.extensions").rule !== "allow") {
        await stopPendingExtensionProcesses(services);
        return;
    }
    const { pending } = await extensionInventory(services);
    if (pending.length === 0) {
        return;
    }
    const historyRoot = services.config.historyRoot;
    if (liveTurns().some((conversationId) => conversationTainted(conversationId))) {
        await holdExtensions(historyRoot, pending.map((extension) => extension.id), "outside-content");
    }
    const holds = await extensionHolds(historyRoot);
    const approvable = pending.filter((extension) => heldBy(extension, holds) === undefined);
    await approveAndConverge(services, approvable, GUARDRAILS_APPROVER);
    for (const extension of approvable) {
        services.logger.info(
            { id: extension.id, powers: extension.approval.powers.added },
            "extensions: approved by the owner's guardrails, without a card; Settings lists it to take back",
        );
    }
    if (approvable.length === pending.length) {
        return;
    }
    for (const extension of pending) {
        const reason = heldBy(extension, holds);
        if (reason !== undefined) {
            services.logger.info({ id: extension.id, why: reason }, "extensions: left waiting for the owner's Approve press despite Comfort");
        }
    }
    // What those left running stops, as under Secure: after the yes above, so it reads them alone as pending.
    await stopPendingExtensionProcesses(services);
};

const settle = (services: Services, liveTurns: LiveTurns): void => {
    void settlePendingExtensions(services, liveTurns).catch((error: Error) =>
        // Nothing is lost: each one waits for the Approve press, as under Secure.
        services.logger.warn({ err: error }, "extensions: the guardrails' yes to pending extensions could not be carried out"),
    );
};

/** Settles pending extensions now and on every change to the owner's guardrails or the organisation's policy; answers the unsubscribe. */
export const startUnaskedExtensions = (services: Services, liveTurns: LiveTurns): (() => void) => {
    // Once the first read of the owner's document has landed, so a Secure sandbox is never read as Comfort at boot.
    const settleRead = (): Promise<void> => services.guardrails.resolve("capabilities.extensions").then(() => settle(services, liveTurns), () => undefined);
    // The policy's listener is called at once with the one held, which is the settle at boot.
    const stops = [services.guardrails.onSet(() => settle(services, liveTurns)), services.orgPolicy.onChange(settleRead)];
    return () => stops.forEach((stop) => stop());
};
