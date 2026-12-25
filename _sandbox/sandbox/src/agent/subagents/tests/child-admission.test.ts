import { admitMove, type ChildGate, PASS, seatLine } from "../child-admission.js";

describe("a move through its gates", () => {
    const verdictOf = async (...answers: readonly ReturnType<ChildGate<null>["judge"]>[]) => {
        const ran: number[] = [];
        const gates = answers.map((answer, nth): ChildGate<null> => ({ name: nth === 0 ? "depth" : "rules", judge: () => {
            ran.push(nth);
            return answer;
        } }));
        return { verdict: await admitMove(gates, null, { kind: "spawn", parent: "p" }, { info: () => undefined }), ran };
    };

    it("goes where every gate passes, and stops at the first refusal, asking no gate after it", async () => {
        expect(await verdictOf(PASS, PASS)).toEqual({ verdict: { kind: "proceed" }, ran: [0, 1] });
        expect(await verdictOf({ refuse: "Too deep." }, { hold: "asks first" })).toEqual({ verdict: { kind: "refuse", gate: "depth", message: "Too deep." }, ran: [0] });
    });

    it("holds for the owner only where no later gate refuses, since their yes cannot make a refused move go", async () => {
        expect((await verdictOf({ hold: "asks first" }, PASS)).verdict).toEqual({ kind: "hold", gate: "depth", reason: "asks first" });
        expect((await verdictOf({ hold: "asks first" }, { refuse: "Spent." })).verdict).toEqual({ kind: "refuse", gate: "rules", message: "Spent." });
    });
});

describe("starts waiting for a seat", () => {
    const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

    it("go oldest first, as many as find a freed seat, per parent, one that finds none staying at the head", async () => {
        const line = seatLine();
        const started: string[] = [];
        const seats = new Map<string, number>();
        for (const [parent, childId] of [["p", "a"], ["p", "b"], ["p", "c"], ["q", "x"]] as const) {
            line.wait(parent, {
                childId,
                start: async () => {
                    const free = seats.get(parent) ?? 0;
                    seats.set(parent, Math.max(0, free - 1));
                    return free > 0 && started.push(childId) > 0;
                },
            });
        }
        const free = async (parent: string, count: number): Promise<void> => {
            seats.set(parent, count);
            // Two seats freeing together release the line once, not one waiter twice.
            line.freed(parent);
            line.freed(parent);
            await settled();
        };
        await free("p", 0);
        expect(started).toEqual([]);
        await free("p", 1);
        await free("q", 1);
        expect(started).toEqual(["a", "x"]);
        await free("p", 2);
        expect(started).toEqual(["a", "x", "b", "c"]);
    });

    it("lets a cancelled start off its line", () => {
        const line = seatLine();
        line.wait("p", { childId: "a", start: async () => true });
        expect([line.withdraw("p", "a"), line.withdraw("p", "a")]).toEqual([true, false]);
    });
});
