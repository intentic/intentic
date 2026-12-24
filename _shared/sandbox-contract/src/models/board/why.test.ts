import type { BoardWhy } from "../../schemas/agent-board.js";
import type { AgentStanding } from "../agent-standing.js";
import { NO_ATTENTION } from "../agent-lanes.js";
import { whyOf } from "./why.js";

const standing = (over: Partial<AgentStanding> = {}): AgentStanding => ({ status: "idle", attention: NO_ATTENTION, ...over });
const asking = (...flags: (keyof AgentStanding["attention"])[]): Pick<AgentStanding, "attention"> => ({
    attention: { ...NO_ATTENTION, ...Object.fromEntries(flags.map((flag) => [flag, true])) },
});

describe("whyOf", () => {
    it("names what holds a card, the most pressing first", () => {
        const cases: [Partial<AgentStanding>, BoardWhy][] = [
            [{}, "none"],
            [{ status: "error", failureCode: "rate_limit", ...asking("question") }, "limit"],
            [{ status: "error", failureCode: "sandbox-memory-low" }, "held"],
            [{ status: "awaiting", ...asking("question", "plan") }, "plan"],
            [asking("need", "leftOpen"), "need"],
            [{ status: "landed", ...asking("leftOpen") }, "leftOpen"],
            [{ status: "conflict" }, "conflict"],
            [{ status: "conflict", conflictCauses: ["workspace"] }, "edits"],
            [{ status: "ready", landFailure: { reason: "Command failed: git apply", at: 1 } }, "couldntLand"],
            [{ status: "error", failureCode: "provider-outage" }, "failure"],
            [{ status: "error", failureCode: "a-code-from-next-year" }, "error"],
            [{ status: "stopped" }, "stopped"],
            [{ status: "awaiting" }, "waitingOn"],
        ];
        expect(cases.map(([over]) => whyOf(standing(over)))).toEqual(cases.map(([, why]) => why));
    });

    it("names nothing for an ending something carries on, but a Stop still unwinding", () => {
        const next = { kind: "send", at: 9, count: 1 } as const;
        expect(["error", "stopped", "stopping"].map((status) => whyOf(standing({ status: status as "error", next })))).toEqual(["none", "none", "stopping"]);
    });

    it("keeps the daemon's word where the card carries one", () => {
        expect(whyOf(standing({ status: "stopped", board: { lane: "attention", why: "leftOpen" } }))).toBe("leftOpen");
        // A daemon from before the reason said the lane alone.
        expect(whyOf(standing({ status: "stopped", board: { lane: "attention" } }))).toBe("stopped");
    });
});
