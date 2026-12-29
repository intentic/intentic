import { score } from "./suite.js";

test("the score is Speedometer's own formula, on the middle of each application's times", () => {
    // 100 and 400 ms: a geometric mean of 200, and a thousand divided by that.
    const steady = [100, 400];
    expect(score([steady, steady, steady])).toBeCloseTo(5, 10);
    expect(score([steady, [900, 400], [100, 2000]])).toBeCloseTo(5, 10);
});
