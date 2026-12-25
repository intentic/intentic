import { runningOutputs } from "./running-output.js";

test("a short output goes out at most four times a second, each time all of it", () => {
    const outputs = runningOutputs();
    expect(outputs.add("c", "one\n", 1_000)).toBe("one\n");
    expect(outputs.add("c", "two\n", 1_100)).toBeUndefined();
    // Another command keeps its own output and its own pace.
    expect(outputs.add("d", "d1", 1_100)).toBe("d1");
    expect(outputs.add("c", "three\n", 1_250)).toBe("one\ntwo\nthree\n");
});

// 2026-12-22: at a fixed four frames a second this log went out 240 times, 600 MB to every window following the turn.
test("a long log costs a few times its own length, not its length for every frame", () => {
    const outputs = runningOutputs();
    const piece = "x".repeat(8_000);
    let sent = 0;
    let frames = 0;
    let longestGap = 0;
    let gap = 0;
    for (let ms = 0; ms < 60_000; ms += 100) {
        const shown = outputs.add("c", piece, ms);
        sent += shown?.length ?? 0;
        frames += shown === undefined ? 0 : 1;
        gap = shown === undefined ? gap + 100 : 0;
        longestGap = Math.max(longestGap, gap);
    }
    const whole = 600 * piece.length;
    expect(sent).toBeLessThan(whole * 12);
    expect(frames).toBeGreaterThan(12);
    expect(longestGap).toBeLessThanOrEqual(5_000);
});

test("what a frame did not carry is answered when the command ends, and nothing is where it did", () => {
    const outputs = runningOutputs();
    outputs.add("held", "one\n", 1_000);
    outputs.add("held", "two\n", 1_001);
    outputs.add("shown", "one\n", 1_000);
    expect(outputs.end("held")).toBe("one\ntwo\n");
    expect(outputs.end("shown")).toBeUndefined();
    expect(outputs.end("held")).toBeUndefined();
    expect(outputs.end("never")).toBeUndefined();
});
