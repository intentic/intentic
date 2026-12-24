import { NO_ATTENTION } from "../../../models/agent-status/agentStatus-lanes";
import type { FleetAgent } from "../../../models/fleet/useAgents-fleet";
import { fleetAgent } from "../../../testing/fleetAgent";
import { dropActionFor, dropHint, type DropAction, type DropTarget, pendingOf } from "./laneDrop";

// A drop can't assign a status; it runs the action that causes one. Most drops have no action behind them at all.
const card = (over: Partial<FleetAgent>): FleetAgent => fleetAgent(`a1`, { status: `idle`, branch: `agent/a1`, ...over });
const flag = (raised: keyof typeof NO_ATTENTION): Pick<FleetAgent, `attention`> => ({ attention: { ...NO_ATTENTION, [raised]: true } });
const armed: Partial<FleetAgent> = { watches: [{ id: `watch-1`, note: `CI run 316`, intervalSeconds: 60, deadlineAt: 2 }], awaitingWake: true };
const TARGETS = [`attention`, `active`, `finished`, `discard`] as const satisfies readonly DropTarget[];

// Each card, what a drop on Finished runs, and what a drop on the discard zone runs.
const CASES: readonly [string, Partial<FleetAgent>, DropAction | undefined, DropAction | undefined][] = [
    [`a running turn`, { status: `running` }, `stop`, undefined],
    // The daemon refuses a second land, and discarding would delete the worktree being read.
    [`work that is landing`, { status: `landing` }, undefined, undefined],
    // None of these three reached its auto-land, so the drop is a first attempt.
    [`a turn that errored`, { status: `error` }, `land`, `discard`],
    [`a turn the daemon's death cut off`, { status: `interrupted` }, `land`, `discard`],
    [`a turn the user stopped`, { status: `stopped` }, `land`, `discard`],
    [`a turn still ending by the user's Stop`, { status: `stopping` }, undefined, undefined],
    [`a turn still ending by the user's dismissal`, { status: `dismissing` }, undefined, undefined],
    // Its land was refused already, and check mode is atomic, so landing again would fail the same way.
    [`a conflict`, { status: `conflict` }, `resolve`, `discard`],
    [`a conflict raised as a flag alone`, flag(`conflict`), `resolve`, `discard`],
    [`a conflict a rebase reaches in part`, { status: `conflict`, conflictCauses: [`workspace`, `diverged`] }, `resolve`, `discard`],
    [`a conflict only the user can clear`, { status: `conflict`, conflictCauses: [`workspace`] }, undefined, `discard`],
    [`a card waiting on an answer`, { status: `awaiting` }, undefined, `discard`],
    [`a card waiting on its plan`, flag(`plan`), undefined, `discard`],
    [`a card already finished`, { status: `landed` }, undefined, `discard`],
    [`an armed watch`, armed, `unwatch`, `discard`],
    [`an armed watch under an errored turn`, { ...armed, status: `error` }, `land`, `discard`],
    [`an armed watch under a conflict`, { ...armed, status: `conflict` }, `resolve`, `discard`],
    [`an armed watch under a question`, { ...armed, ...flag(`question`) }, undefined, `discard`],
    [`an armed watch under a running turn`, { ...armed, status: `running` }, `stop`, undefined],
    [`an armed watch under a turn picking itself back up`, { ...armed, status: `resuming` }, undefined, undefined],
    // No registry entry, no worktree, no turn.
    [`a draft`, { status: `draft` }, undefined, undefined],
    [`a refused send`, { status: `failed` }, undefined, undefined],
    // No branch, so nothing to land, resolve or discard; a watch is a timer and ends all the same.
    [`a workspace conversation`, { status: `error`, branch: undefined }, undefined, undefined],
    [`a workspace conversation in conflict`, { status: `conflict`, branch: undefined }, undefined, undefined],
    [`a workspace conversation's watch`, { ...armed, branch: undefined }, `unwatch`, undefined],
    // Another sandbox's card: calls addressed by id cross intact, the two that need this browser's store do not.
    [`another sandbox's running turn`, { status: `running`, sandboxId: `box-2` }, `stop`, undefined],
    [`another sandbox's errored turn`, { status: `error`, sandboxId: `box-2` }, `land`, `discard`],
    [`another sandbox's conflict`, { status: `conflict`, sandboxId: `box-2` }, undefined, `discard`],
    [`another sandbox's watch`, { ...armed, sandboxId: `box-2` }, undefined, `discard`],
];

it.each(CASES)(`drops %s on Finished and on the discard zone`, (_what, over, finished, discard) => {
    const dropped = card(over);
    expect([dropActionFor(dropped, `finished`), dropActionFor(dropped, `discard`)]).toEqual([finished, discard]);
    // Nothing a user does assigns either of the other two lanes.
    expect([dropActionFor(dropped, `attention`), dropActionFor(dropped, `active`)]).toEqual([undefined, undefined]);
});

// The hint is the only thing that teaches the board's rules: a verb over a drop that acts, a reason over one that does not.
it(`says over every target what the drop would do, or why it does nothing`, () => {
    const hint = (over: Partial<FleetAgent>, target: DropTarget): string | undefined => dropHint(dropActionFor(card(over), target), card(over), target);
    for (const [, over] of CASES) {
        for (const target of TARGETS) {
            expect(hint(over, target)).toEqual(expect.any(String));
        }
    }
    // The refusals whose reason is what to do next.
    expect(hint({ status: `conflict`, conflictCauses: [`workspace`] }, `finished`)).toBe(`Commit your own edits first`);
    expect(hint({ status: `conflict`, sandboxId: `box-2` }, `finished`)).toContain(`sandbox`);
    expect(hint({ ...armed, sandboxId: `box-2` }, `finished`)).toContain(`sandbox`);
    // The box is the reason only where the drop would otherwise have worked.
    expect(hint({ sandboxId: `box-2` }, `active`)).toBe(hint({}, `active`));
});

// A card is busy with its own press first; an archive or restore batch names ids alone, so it busies this box's card only.
it(`reads what a card is waiting on from its own press, then from a batch of this box's`, () => {
    expect(pendingOf({ id: `a1` }, `land`, [`a1`])).toBe(`land`);
    expect(pendingOf({ id: `a1` }, undefined, [`a1`])).toBe(`archive`);
    expect(pendingOf({ id: `a1`, archivedAt: 5 }, undefined, [`a1`])).toBe(`restore`);
    expect(pendingOf({ id: `a1` }, undefined, [`a2`])).toBeUndefined();
    expect(pendingOf({ id: `a1`, sandboxId: `laptop` }, undefined, [`a1`])).toBeUndefined();
});
