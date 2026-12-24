import { Departure, leavesFor } from "./departure.js";

const departing = (run: string) => {
    const told: string[] = [];
    return { told, departure: new Departure(run, (gone) => told.push(gone ? "sent" : "called back")) };
};

test("the request leaving is told once, and a stop after it calls nothing back", async () => {
    const { departure, told } = departing("r-left");
    expect(departure.here).toBe(true);
    expect(departure.leave()).toBe(true);
    expect(departure.leave()).toBe(true);
    expect(departure.callBack()).toBe(false);
    expect(told).toEqual(["sent"]);
    expect(await departure.gone).toBe(true);
});

test("called back first, the request may not leave, which is told once", async () => {
    const { departure, told } = departing("r-back");
    expect(departure.callBack()).toBe(true);
    expect(departure.leave()).toBe(false);
    expect(departure.calledBack).toBe(true);
    // Stop pressed again, or in a second window, finds it called back, and tells nobody a second time.
    expect(departure.callBack()).toBe(true);
    expect(told).toEqual(["called back"]);
    expect(await departure.gone).toBe(false);
});

test("a turn known to have left by its answer tells nobody again", () => {
    const { departure, told } = departing("r-answered");
    expect(departure.left()).toBe(true);
    expect(departure.here).toBe(false);
    expect(told).toEqual([]);
});

test("a turn over before anything left can no longer be called back, and what waited on it is let go", async () => {
    const { departure } = departing("r-over");
    departure.over();
    expect(departure.callBack()).toBe(false);
    expect(await departure.gone).toBe(false);
});

test("a call back undoes the newest change first, and one that fails keeps none of the others from it", async () => {
    const { departure } = departing("r-undo");
    const undone: string[] = [];
    const failed: unknown[] = [];
    departure.whenCalledBack(() => undone.push("first"));
    departure.whenCalledBack(() => {
        throw new Error("gone already");
    });
    departure.whenCalledBack(async () => undone.push("last"));
    departure.callBack();
    await departure.undo((error) => failed.push(error));
    expect(undone).toEqual(["last", "first"]);
    expect(failed).toEqual([new Error("gone already")]);
});

test("a late request of a turn called back does not go, whatever runs in its conversation by then", () => {
    const { departure } = departing("r-late");
    const next = departing("r-next");
    departure.callBack();
    expect(leavesFor("r-late", { id: "r-late", departure })).toBe(false);
    expect(leavesFor("r-late", { id: "r-next", departure: next.departure })).toBe(false);
    expect(leavesFor("r-late", undefined)).toBe(false);
    // And it is not the newer turn's leaving.
    expect(next.departure.here).toBe(true);
    expect(leavesFor("r-next", { id: "r-next", departure: next.departure })).toBe(true);
    expect(next.told).toEqual(["sent"]);
    // One this daemon never called back goes: a turn that ended normally still has its last requests out.
    expect(leavesFor("r-ended", undefined)).toBe(true);
});
