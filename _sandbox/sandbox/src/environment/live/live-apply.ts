import type { EnvironmentComposition, EnvironmentLiveApply } from "@intentic/sandbox-contract/schemas/environment";
import { rebuildPending } from "@intentic/sandbox-contract/state/sandbox-build";
import { OVERLAY_RUNTIME_ENV, runtimeDirectivesOf, sandboxSlugOf } from "@intentic/sandbox-run";
import type { Services } from "../../composition.js";
import { startedEnv } from "../../seams/sealed-env.js";
import { composeEnvironment, runningBuild } from "../overlay.js";

/* WHETHER THE APPROVED OVERLAY CAN GO INTO THIS CONTAINER WITHOUT A RESTART (`ic sandbox apply`), as far as the overlays
alone can tell. The Environment card (and an approved tool's card in the chat) offers "Apply now" when this says yes, "Rebuild now" otherwise;
a yes the owner's guardrails gave applies it live too (needs/rebuild-unasked.ts).

A live apply puts the layers the new build adds into the running container, so the new overlay must only ADD to the one
running: every block the running build carries (its composition record, overlay.ts listedSteps), in the same
order, then the new ones, which is how a wanted overlay that only adds is laid out (block-order.ts), an extension's steps
no less than an app's. A block taken out or edited builds a different chain from that point, and only a new container
takes that. Nor can a running container be given
a privilege (`# intentic:runtime`), which docker grants only when it creates one. A hosted machine rebuilds as it always
has (`SANDBOX_VM=1`), and so does a container Docker Compose owns, or one no device runs by name.

The device's ic has the last word: it builds the overlay and compares the two builds' layers, refusing with its reason
what the overlays cannot show (the base image moved since the container was made, a start setting changed). Cheap by
design, since /environment is read on every change: two reads of state already held, no process spawned. */

const REASONS = {
    vm: "This sandbox runs on a hosted machine, which rebuilds to take a new environment.",
    compose: "Docker Compose runs this sandbox: its Compose file is what changes.",
    unnamed: "No device runs this sandbox by name.",
    unrecorded: "The build this sandbox runs is no longer on record here, so only a rebuild can tell what changed.",
    capability: "A capability's own steps changed, not just steps added at the end: that takes a rebuild.",
    changed: "A step this sandbox already has was changed or taken out: that takes a rebuild.",
    runtime: "It changes the privileges the container is started with (`# intentic:runtime`), which only a new container gets.",
} as const;

export interface LiveApplyFacts {
    readonly vm: boolean;
    readonly composeManaged: boolean;
    readonly named: boolean;
    // The overlay this sandbox wants now, and the one it runs (live applies counted).
    readonly composed: { readonly hash: string; readonly content: string } | undefined;
    readonly running: string | undefined;
    readonly compositions: readonly EnvironmentComposition[];
    // The runtime tokens the container was created with for its overlay (OVERLAY_RUNTIME_ENV), space-joined.
    readonly grantedRuntime: string;
}

const sameSet = (left: readonly string[], right: readonly string[]): boolean => {
    const a = new Set(left);
    const b = new Set(right);
    return a.size === b.size && [...a].every((token) => b.has(token));
};

const runtimeOf = (content: string): string[] | undefined => {
    try {
        return runtimeDirectivesOf(content);
    } catch {
        // a token off the allowlist is ic's to refuse loudly; here it only means "not live".
        return undefined;
    }
};

/** Whether the overlay this sandbox wants could be applied live; undefined when nothing waits for a rebuild. Pure. */
export const liveApplyVerdict = (facts: LiveApplyFacts): EnvironmentLiveApply | undefined => {
    if (facts.composed === undefined || !rebuildPending(facts.composed.hash, facts.running)) {
        return undefined;
    }
    const no = (reason: string): EnvironmentLiveApply => ({ eligible: false, reason });
    if (facts.vm) {
        return no(REASONS.vm);
    }
    if (facts.composeManaged) {
        return no(REASONS.compose);
    }
    if (!facts.named) {
        return no(REASONS.unnamed);
    }
    const asks = runtimeOf(facts.composed.content);
    if (asks === undefined || !sameSet(asks, facts.grantedRuntime.trim().split(/\s+/u).filter((token) => token !== ""))) {
        return no(REASONS.runtime);
    }
    const record = (hash: string | undefined): EnvironmentComposition | undefined => facts.compositions.find((entry) => entry.hash === hash);
    const wanted = record(facts.composed.hash);
    // A stock container carries no block; one built from an overlay carries what that overlay's record says.
    const carried = facts.running === undefined ? [] : record(facts.running)?.blocks;
    if (wanted === undefined || carried === undefined) {
        return no(REASONS.unrecorded);
    }
    const differs = carried.findIndex((block, index) => wanted.blocks[index]?.hash !== block.hash);
    if (differs !== -1) {
        const capability = carried[differs]?.name === "" || wanted.blocks[differs]?.name === "";
        return no(capability ? REASONS.capability : REASONS.changed);
    }
    return { eligible: true };
};

/** The live-apply verdict for the overlay `composed` (what composeEnvironment answered, read once already by the caller). */
export const liveApplyAgainst = async (
    services: Services,
    composed: { readonly hash: string; readonly content: string } | undefined,
): Promise<EnvironmentLiveApply | undefined> => {
    const { sandbox } = services.config;
    return liveApplyVerdict({
        vm: sandbox.vm,
        composeManaged: sandbox.manager !== undefined,
        named: sandboxSlugOf(sandbox.name) !== undefined,
        composed,
        running: runningBuild(sandbox).overlay,
        compositions: (await services.runtimeInstalls.read()).compositions ?? [],
        grantedRuntime: startedEnv()[OVERLAY_RUNTIME_ENV] ?? "",
    });
};

/** The live-apply verdict for this sandbox now. */
export const liveApplyOf = async (services: Services): Promise<EnvironmentLiveApply | undefined> =>
    await liveApplyAgainst(services, await composeEnvironment(services));
