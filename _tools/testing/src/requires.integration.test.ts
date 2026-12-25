import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CI_LANE, STOOD_DOWN_FILE } from "../../constants/src/test-suites.mjs";
import { requirementOf } from "./requires.js";

const LANE = { lane: "machine" };
const ABSENT = { absentOnCi: "the image carries none" };

// What a requirement answers for one test, and the failing tests it registered in its place.
const asked = (met: boolean, env: Record<string, string>, options?: Parameters<typeof requirementOf>[4]) => {
    const failing: (() => void)[] = [];
    const needs = requirementOf(met, "a browser", env, (_title, body) => failing.push(body), options);
    return { runs: needs.runs, title: needs.title("renders"), failing };
};

test.each([
    ["met", true, { CI: "true" }, undefined, "renders"],
    ["met, though CI is said to lack it", true, { CI: "true" }, ABSENT, "renders"],
    ["unmet on a developer's machine", false, { CI: "0" }, undefined, "renders (stood down: needs a browser)"],
    ["unmet there, a lane being a CI word", false, { [CI_LANE]: "machine" }, LANE, "renders (stood down: needs a browser)"],
    ["unmet on CI, which lacks it on purpose", false, { CI: "true" }, ABSENT, "renders (stood down: needs a browser, which CI lacks: the image carries none)"],
    ["unmet in a CI job of no lane", false, { CI: "true" }, LANE, "renders (stood down: needs a browser, which CI provides in its machine lane)"],
    ["unmet in another lane", false, { CI: "true", [CI_LANE]: "netd" }, LANE, "renders (stood down: needs a browser, which CI provides in its machine lane)"],
] as const)("%s: runs or stands down, saying why", (_what, met, env, options, title) => {
    expect(asked(met, env, options)).toEqual({ runs: met, title, failing: [] });
});

test.each([
    ["CI", { CI: "true" }, undefined, "this machine lacks a browser, which CI provides on purpose"],
    ["the lane that provides it", { CI: "true", [CI_LANE]: "machine" }, LANE, "in this job, its machine lane"],
] as const)("unmet on %s: a failing test stands in for the skipped ones", (_what, env, options, message) => {
    const { runs, failing } = asked(false, env, options);
    expect(runs).toBe(false);
    expect(failing).toHaveLength(1);
    expect(failing[0]).toThrow(message);
});

test("each test that stands down is written for suites to count", () => {
    const dir = mkdtempSync(join(tmpdir(), "requires-"));
    try {
        const file = join(dir, "stood-down");
        asked(false, { [STOOD_DOWN_FILE]: file });
        asked(false, { [STOOD_DOWN_FILE]: file });
        expect(readFileSync(file, "utf8")).toBe("a browser\trenders\na browser\trenders\n");
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
