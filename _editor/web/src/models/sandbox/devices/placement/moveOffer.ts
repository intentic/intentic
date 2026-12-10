import { t } from "@intentic/ui/i18n";
import { blockerWords, type MoveTarget, moveTargets, type Placement, type PlacementColumn, type PlacedSandbox, seatOf, takes } from "./devicePlacement";

// WHETHER ONE SANDBOX OFFERS "MOVE TO…" (2026-12-10), wherever it is offered apart from the placement board: a machine's
// page puts it in the sandbox's ⋯, the Overview makes "Runs on <computer>" its press. Absent where no move could be
// asked of this board at all (no other computer, a runner, a sandbox no computer lists); held, with why, where one could
// and cannot now (its computer moves nothing, a move of it is already running, no other computer takes it); offered,
// with every other computer and its verdict, only where at least one takes it. Pure (moveOffer.test.ts).

export type MoveOffer =
    | { readonly kind: `absent` }
    | { readonly kind: `held`; readonly why: string }
    | { readonly kind: `offered`; readonly from: PlacementColumn; readonly sandbox: PlacedSandbox; readonly targets: readonly MoveTarget[] };

const ABSENT: MoveOffer = { kind: `absent` };

// The folded computer that lists this sandbox, when its computer is one that takes no sandbox from here.
const foldedHolder = (placement: Placement, slug: string) =>
    placement.folded.find((computer) =>
        computer.machine.environments.some((side) => (side.device.sandboxes ?? []).some((listed) => listed.slug === slug && (listed.runnerOf ?? null) === null)),
    );

/**
 * What "Move to…" is for `slug` on this board. `moving` names the computer a move of it is already heading to, from the
 * operations ledger, so a second surface cannot start the same sandbox's move twice.
 */
export const moveOffer = (placement: Placement, slug: string | undefined, moving?: string): MoveOffer => {
    if (slug === undefined) {
        return ABSENT;
    }
    const seat = seatOf(placement, slug);
    if (seat === undefined) {
        const holder = foldedHolder(placement, slug);
        // Its computer could take a move once fixed, but only if there is somewhere for it to go.
        if (holder === undefined || placement.columns.length === 0) {
            return ABSENT;
        }
        return { kind: `held`, why: t(`sandbox.placement.offer.from`, { name: holder.label, why: blockerWords(holder.blocker) }) };
    }
    const targets = moveTargets(placement, seat.sandbox, seat.column);
    if (targets.length === 0) {
        return ABSENT;
    }
    if (moving !== undefined) {
        return { kind: `held`, why: t(`sandbox.placement.offer.moving`, { to: moving }) };
    }
    if (!targets.some((target) => takes(target.verdict))) {
        return { kind: `held`, why: t(`sandbox.placement.offer.nowhere`) };
    }
    return { kind: `offered`, from: seat.column, sandbox: seat.sandbox, targets };
};
