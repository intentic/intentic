// "APPLY NOW", offered as the step on the Environment card's device lane (and an approved tool's chat card) where it can be: the daemon says the
// approved overlay only adds to the one running (its `liveApply`, the daemon's environment/live/live-apply.ts), and the machine that runs
// the sandbox says its agent and ic can put it in live (the `live-apply` feature). Anywhere else, or when either cannot
// tell, the card offers "Rebuild now" alone, as before. A live apply under way or refused keeps the step drawn, so its
// progress or its reason stays where it was pressed.

export interface LiveApplyFacts {
    // The daemon's verdict on the approved overlay waiting for a rebuild.
    readonly eligible: boolean;
    // The machine running this sandbox, when one is connected, and whether its agent advertises `live-apply`.
    readonly host: string | undefined;
    readonly able: boolean;
    // A live apply the sandbox holds: being applied, or refused and not yet dismissed.
    readonly underway: boolean;
}

/** Whether the card draws the live step. Pure. */
export const liveApplyOffered = (facts: LiveApplyFacts): boolean => facts.underway || (facts.eligible && facts.able && facts.host !== undefined);
