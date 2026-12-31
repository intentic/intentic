import { gapsIn } from "./gaps.js";

// One ask a second, each answered in 100 ms: "1" up, "0" down.
const asked = (answers: string) => [...answers].map((answer, index) => ({ at: index * 1_000, ms: 100, status: answer === "1" ? 200 : 503 }));
const gaps = (answers: string, tailMs = 0) => gapsIn(asked(answers), ({ status }) => status === 200, tailMs);

it("counts an outage from the last good answer to the next one", () => {
    expect(gaps("1111")).toEqual({ down: 0, longestMs: 0, settled: true });
    expect(gaps("11001101")).toEqual({ down: 3 / 8, longestMs: 3_000, settled: true });
});

it("counts one that began before the first ask, and one that is not over", () => {
    expect(gaps("0011")).toMatchObject({ longestMs: 2_100 });
    expect(gaps("1100")).toMatchObject({ longestMs: 2_000, settled: false });
});

it("is settled only when up in all of the tail", () => {
    expect(gaps("110111", 2_000).settled).toBe(true);
    expect(gaps("110111", 3_000).settled).toBe(false);
});

it("says nothing of a route nobody asked", () => {
    expect(() => gaps("")).toThrow("nothing was sampled");
});
