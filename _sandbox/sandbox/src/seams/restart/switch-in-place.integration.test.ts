import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lastingToken, offerSwitch, outcomeWithNetd, reportSwitchedBack, restartWaits, switchesHere } from "./switch-in-place.js";

const dirs: string[] = [];
const temp = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "switch-in-place-"));
    dirs.push(dir);
    return dir;
};
afterEach(() => {
    delete process.env["INTENTIC_REBUILT_PARTS"];
    for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});

const HERE = { sandbox: { vm: false, manager: undefined } };

describe("whether the program may be switched", () => {
    test("only where the part is on, netd can, and the container is its own", () => {
        process.env["INTENTIC_REBUILT_PARTS"] = "-switch-in-place";
        expect(switchesHere(HERE, true)).toBe(false);
        process.env["INTENTIC_REBUILT_PARTS"] = "switch-in-place";
        expect(switchesHere(HERE, true)).toBe(true);
        expect(switchesHere(HERE, false)).toBe(false);
        // A hosted machine's file system is its image's at every start.
        expect(switchesHere({ sandbox: { vm: true, manager: undefined } }, true)).toBe(false);
        expect(switchesHere({ sandbox: { vm: false, manager: "compose" } }, true)).toBe(false);
    });

    test("the word is what ic and netd read, with what is quiet only while it is asked for", async () => {
        const path = join(temp(), "run", "switch.json");
        await offerSwitch(undefined, path);
        expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ format: 1 });
        const at = Date.now();
        await offerSwitch("daemon", path);
        const said: unknown = JSON.parse(readFileSync(path, "utf8"));
        expect(said).toMatchObject({ format: 1, quiet: "daemon" });
        expect((said as { quietAt: number }).quietAt).toBeGreaterThanOrEqual(at);
    });
});

describe("the program after this one was given up", () => {
    const back = JSON.stringify({ at: 2_000, from: "1.6.0", to: "1.5.0", why: "it ended 3 times before it was ready" });

    test("is the last word on the version until the machine has written its own", () => {
        expect(outcomeWithNetd(undefined, back)).toEqual({
            result: "rolled-back",
            verb: "update",
            at: 2_000,
            from: "1.5.0",
            to: "1.6.0",
            reason: "it ended 3 times before it was ready",
        });
        // The update before this one.
        const older = { result: "updated" as const, at: 1_000, to: "1.5.0" };
        expect(outcomeWithNetd(older, back)?.to).toBe("1.6.0");
        const newer = { result: "restored" as const, at: 3_000, to: "1.6.0", reason: "from the machine" };
        expect(outcomeWithNetd(newer, back)).toBe(newer);
    });

    test("says nothing where nothing was given up, or netd's word cannot be read", () => {
        const older = { result: "updated" as const, at: 1_000 };
        expect(outcomeWithNetd(older, undefined)).toBe(older);
        expect(outcomeWithNetd(older, "{")).toBe(older);
        const lines: string[] = [];
        const logger = { error: (_: object, message: string) => void lines.push(message) };
        reportSwitchedBack(logger as never, undefined);
        expect(lines).toEqual([]);
        reportSwitchedBack(logger as never, back);
        expect(lines).toHaveLength(1);
    });
});

test("what waits for the container's next restart is read off what the program was started with", () => {
    expect(restartWaits(undefined)).toBeUndefined();
    expect(restartWaits("no")).toBeUndefined();
    expect(restartWaits(`{"what":"2 changes","dueAt":5}`)).toEqual({ what: "2 changes", dueAt: 5 });
});

test("a secret the dev servers hold is the same for the daemon after this one, and root's alone", () => {
    const path = join(temp(), "panel-token");
    const token = lastingToken(path);
    expect(token).toMatch(/^[0-9a-f]{64}$/u);
    expect(lastingToken(path)).toBe(token);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    // Nowhere to keep it: this process's alone, never a failed start.
    expect(lastingToken(join(temp(), "missing", "panel-token"))).toMatch(/^[0-9a-f]{64}$/u);
});
