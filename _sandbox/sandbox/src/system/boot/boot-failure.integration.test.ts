import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DisposableStore } from "@intentic/base/lifecycle";
import { pino } from "pino";
import { version } from "../../version.js";
import { createBootTracker } from "./boot.js";
import { type BootAttempt, bootFailureDocument, clearBootFailure, failBoot } from "./boot-failure.js";

// A boot that fails before its gate opens leaves the host a record of why, stops what it had started and exits
// non-zero; the next boot that gets all the way removes the record.

// Stands in for process.exit, which a test must not reach: throws, so nothing after the exit runs either.
const exit = (code: number): never => {
    throw new Error(`exited ${String(code)}`);
};
const logger = pino({ level: "silent" });
const historyRoot = (): string => mkdtempSync(join(tmpdir(), "boot-failure-"));
const recordPath = (root: string): string => join(root, bootFailureDocument.path);
// Read back through the document's own schema, as a reader of the record would: a shape it does not fit fails here.
const recordIn = (root: string) => bootFailureDocument.schema.parse(JSON.parse(readFileSync(recordPath(root), "utf8")));
const fail = (attempt: Partial<BootAttempt> & { readonly historyRoot: string }, error = new Error("no")) =>
    expect(failBoot({ stage: "Running the boot chain", logger, role: { container: true }, ...attempt }, error, exit)).rejects.toThrow("exited 1");
// A chain whose second step fails without stopping it, as steps overlap, and whose first fails as `secrets` says.
const chain = async (secrets?: Error) => {
    const boot = createBootTracker(logger);
    boot.declare([
        { key: "secrets", label: "Securing stored credentials" },
        { key: "note", label: "Writing the note" },
    ]);
    await boot.step("secrets", async () => {
        if (secrets !== undefined) {
            throw secrets;
        }
    }).catch(() => undefined);
    await boot.tolerate("note", () => Promise.reject(new Error("no room")), () => undefined);
    return { boot };
};

test("the record names the step that stopped the boot, what had started is stopped, and the next good boot removes it", async () => {
    const root = historyRoot();
    const stopped: string[] = [];
    const shutdown = new DisposableStore();
    shutdown.push(() => void stopped.push("everything"));
    const error = new Error("the vault is locked");
    await fail({ historyRoot: root, services: await chain(error), shutdown }, error);
    expect(recordIn(root)).toEqual({ at: expect.any(Number), version, error: expect.stringMatching(/^Error: the vault is locked\n/), step: "Securing stored credentials" });
    expect(stopped).toEqual(["everything"]);
    await clearBootFailure(root, logger);
    expect(existsSync(recordPath(root))).toBe(false);
    await clearBootFailure(root, logger);
});

test("a boot that fails outside its steps names its stage, not a step it had gone on without", async () => {
    const root = historyRoot();
    await fail({ historyRoot: root, services: await chain() });
    expect(recordIn(root).step).toBe("Running the boot chain");
});

test("neither a stop that fails nor a volume that cannot take the record keeps the daemon from exiting", async () => {
    const shutdown = new DisposableStore();
    shutdown.push(() => {
        throw new Error("socket already closed");
    });
    const root = join(historyRoot(), "no-such-volume");
    await fail({ historyRoot: root, shutdown });
    expect(existsSync(root)).toBe(false);
});

test("a second daemon sharing the volume records nothing: the host did not start it", async () => {
    const root = historyRoot();
    await fail({ historyRoot: root, role: { container: false } });
    expect(existsSync(recordPath(root))).toBe(false);
});
