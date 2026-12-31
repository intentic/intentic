import type { EnvironmentComposition } from "@intentic/sandbox-contract/schemas/environment";

/* THE ORDER AN OVERLAY'S STEPS ARE BUILT IN.

The listed order is the plain one: every contributed fragment, sorted, then the owner's section as it is written. It
depends on what is installed and on nothing else, so it is what a new container is built in (a stock one, a runner).

A container that runs already cannot take it as it is. Docker reuses a layer only while everything under it is the same,
and a live apply only adds layers on top (live/live-apply.ts), so an extension installed after one app, listed above that
app, ran every step below it again and restarted the sandbox. So steps added to a build follow the ones it has, in the
order it has them.

That order holds only while it saves something. Once a step the build has is gone or changed, the layers above it are built
again whatever the order, and the overlay goes back to the listed one: what is installed one press at a time does not pile
up into an order nobody chose. The owner's section is never reordered: a step there may need the one written before it. */

export interface OverlayStep {
    /** The owner's section, as against a fragment an extension, connection or provider contributes. */
    readonly custom: boolean;
    /** The block's tool in the owner's section; empty for a fragment and for steps written under no name. */
    readonly name: string;
    readonly body: string;
    /** Of the trimmed steps, as a composition record keeps it. */
    readonly hash: string;
}

/** `listed` laid out after the blocks of `built`, or as listed where that build has a step this overlay does not. Pure. */
export const orderAfter = (built: EnvironmentComposition["blocks"], listed: readonly OverlayStep[]): readonly OverlayStep[] => {
    const added = [...listed];
    const kept: OverlayStep[] = [];
    for (const block of built) {
        const at = added.findIndex((step) => step.hash === block.hash);
        if (at === -1) {
            return listed;
        }
        kept.push(...added.splice(at, 1));
    }
    const laid = [...kept, ...added];
    const custom = listed.filter((step) => step.custom);
    return laid.filter((step) => step.custom).every((step, index) => step === custom[index]) ? laid : listed;
};
