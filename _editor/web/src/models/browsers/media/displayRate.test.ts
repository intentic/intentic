// The display's refresh rate as castd is told it: the median of a run of requestAnimationFrame intervals as whole Hz,
// measured once per window, on a fake window whose frames the test steps itself.
import { rateOf } from "./displayRate";

it("reads whole Hz off the median interval between frames", () => {
    const at = (everyMs: number, count: number) => Array.from({ length: count }, (_, index) => index * everyMs);
    expect(rateOf(at(1000 / 60, 31))).toBe(60);
    expect(rateOf(at(1000 / 144, 31))).toBe(144);
    expect(rateOf(at(1000 / 59.94, 31))).toBe(60);
});

it("is not moved by a frame the page missed, nor by two callbacks in one frame", () => {
    // 50 Hz, with one frame missed (40 ms) and one callback run twice in a frame (0 ms).
    const times = [0, 20, 40, 60, 100, 120, 120, 140];
    expect(rateOf(times)).toBe(50);
});
