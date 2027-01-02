import { useT } from "@intentic/ui/i18n";
import { countdownTo } from "../../../../models/agent-status/agentStatus-clock";
import { sandboxNow } from "../../../../models/agent-status/sandboxClock";
import { type BacklogStanding, SOON_MS } from "../../../../models/fleet/batches/backlogStanding";

// The few words a card of the board's batches says at its right: when the next one goes, as the lane's other cards count to a
// time, or how far the one running is.
export const useStandingWords = () => {
    const t = useT();
    const goesAt = (at: number, now: number): string => {
        const clock = at - sandboxNow(now) > SOON_MS ? countdownTo(at, sandboxNow(now), true) : undefined;
        return clock === undefined ? t(`agents.batches.soon`) : clock.wait ? t(`agents.batches.goesIn`, { when: clock.text }) : clock.text;
    };
    const standingWords = (standing: BacklogStanding, now: number): string => {
        switch (standing.kind) {
            case `running`:
                return standing.last ? t(`agents.batches.lastRunning`, { settled: standing.settled, of: standing.of }) : t(`agents.batches.running`, { settled: standing.settled, of: standing.of });
            case `waits`:
                return goesAt(standing.at, now);
            case `held`: {
                const next = standing.next;
                // A turn held for its re-run names its instant from AgentNext (a limit's reopen, an outage's retry); a person books the rest.
                if (next?.kind === `rerun` || next?.kind === `send`) {
                    return goesAt(next.at, now);
                }
                return t(`agents.batches.heldForYou`);
            }
            case `soon`:
                return t(`agents.batches.soon`);
            case `caughtUp`:
                return t(`agents.batches.caughtUp`);
            case `off`:
                return t(`agents.batches.off`);
        }
    };
    return { goesAt, standingWords };
};
