import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { advanceTimersByTimeAsync, SETTLES, waitFor } from "@intentic/testing/bun";
import { untilFileAppears, whenFileAppears } from "./file-appears.js";

let dir = "";
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "file-appears-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// The way tmux-run publishes a status.
const publish = (name: string, text = "0\n"): void => {
    writeFileSync(join(dir, `${name}.part`), text);
    renameSync(join(dir, `${name}.part`), join(dir, name));
};

test("fires once for its own file, whether it is there already or renamed into place, and never once stopped", async () => {
    const seen: string[] = [];
    const watch = (name: string, as = name) => whenFileAppears(join(dir, name), () => seen.push(as));
    publish("there");
    watch("there");
    await waitFor(() => expect(seen).toEqual(["there"]));
    watch("status");
    watch("status", "stopped")?.();
    watch("last");
    writeFileSync(join(dir, "other"), "x");
    publish("status");
    publish("status", "1\n");
    // Heard after everything written before it, so what is not on its way by now never will be.
    publish("last");
    await waitFor(() => expect(seen).toHaveLength(3));
    await untilFileAppears(join(dir, "last"), 1_000);
    expect(seen.toSorted()).toEqual(["last", "status", "there"]);
});

test("answers undefined for a directory it cannot watch, leaving the caller's clock to notice", () => {
    expect(whenFileAppears(join(dir, "missing", "status"), () => undefined)).toBeUndefined();
});

test("a wait ends as the file is published, with its timeout frozen, or at the timeout exactly", async () => {
    jest.useFakeTimers();
    try {
        const finished: string[] = [];
        const until = (name: string) => untilFileAppears(join(dir, name), 2_000).then(() => finished.push(name));
        const published = until("status");
        const absent = until("absent");
        publish("status");
        await waitFor(() => expect(finished).toEqual(["status"]), SETTLES);
        await published;
        await advanceTimersByTimeAsync(1_999);
        expect(finished).toEqual(["status"]);
        await advanceTimersByTimeAsync(1);
        await absent;
        expect(finished).toEqual(["status", "absent"]);
    } finally {
        jest.useRealTimers();
    }
});
