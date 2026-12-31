import { sandboxValue } from "@intentic/extension-api";
import type { SystemEvent } from "@intentic/sandbox-contract/events/system-events";
import { areaReady } from "../../../client/sandbox/useDaemonBoot";
import { applyRosterChanges, setAgents } from "../../../models/fleet/useAgents-registry";

// THE ROSTER OF A DAEMON STILL BOOTING IS NOT THE SANDBOX'S YET (2026-12-23). It answers `/events` before it has read its
// conversations, so the first roster of every wake is an empty one. Applied as it came, it wiped the board a returning
// reader was looking at (the cached one), which took the page away and stood the gate in front of it for the rest of the
// boot; and the full one, a second later but still mid-boot, lifted a first visit's gate onto a page nothing could be read
// for yet. So what a booting daemon says of its roster is kept, and applied in the moment its conversations are open. A
// daemon that says nothing of its boot counts as ready (useDaemonBoot.ts), and nothing is kept for it.

type RosterFrame = Extract<SystemEvent, { kind: `agents` | `agentsChanged` }>;

const kept = sandboxValue<RosterFrame[]>(() => []);

const apply = (frame: RosterFrame): void => {
    if (frame.kind === `agents`) {
        setAgents(frame.agents, frame.rev, true);
        return;
    }
    // Only the cards running turns moved, onto the roster this connection was sent at `since`; a gap is read back.
    applyRosterChanges(frame.agents, frame.rev, frame.since);
};

/** One roster frame of the stream: applied, or kept until the daemon has its conversations. A whole roster replaces what was kept. */
export const rosterFrame = (frame: RosterFrame): void => {
    if (areaReady(`agents`)) {
        apply(frame);
        return;
    }
    kept.value = frame.kind === `agents` ? [frame] : [...kept.value, frame];
};

/** The daemon's boot moved: once its conversations are open, what was kept is the roster. */
export const rosterAfterBoot = (): void => {
    if (!areaReady(`agents`) || kept.value.length === 0) {
        return;
    }
    const frames = kept.value;
    kept.value = [];
    for (const frame of frames) {
        apply(frame);
    }
};

/** A new connection sends its own roster: what the last one left behind is not this one's. */
export const dropKeptRoster = (): void => {
    kept.value = [];
};
