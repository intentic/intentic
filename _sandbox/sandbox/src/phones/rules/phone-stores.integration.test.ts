import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PhoneSignalRow } from "@intentic/sandbox-contract/schemas/phone-rules";
import { filePhoneRules, freshRecord } from "./phone-rules-store.js";
import { filePhoneSignals } from "./phone-signals-store.js";

// The files behind a phone's rules and its reports: private to the daemon, never read as empty when they cannot be read,
// and found under a phone's new name once it is renamed.

const temporary = (): Promise<string> => mkdtemp(join(tmpdir(), "phone-rules-"));

describe("the rules", () => {
    test("each phone's record is its own, in a file nobody else reads", async () => {
        const path = join(await temporary(), "phone-rules.json");
        const store = filePhoneRules(path);
        await store.update("pixel", () => ({ ...freshRecord(), revision: 3 }));
        await store.update("tablet", () => freshRecord());
        await store.rekey("pixel", "sam");
        expect(Object.keys(await store.all()).toSorted()).toEqual(["sam", "tablet"]);
        expect((await store.get("sam"))?.revision).toBe(3);
        await store.update("tablet", () => undefined);
        expect(await store.get("tablet")).toBeUndefined();
        expect((await stat(path)).mode & 0o777).toBe(0o600);
    });

    test("a file that cannot be read lets go of no phone: it is refused, and left as it is", async () => {
        const path = join(await temporary(), "phone-rules.json");
        await writeFile(path, "{ not json");
        const store = filePhoneRules(path);
        await expect(store.all()).rejects.toThrow();
        await expect(store.get("pixel")).rejects.toThrow();
        await expect(store.update("pixel", () => freshRecord())).rejects.toThrow();
        expect(await readFile(path, "utf8")).toBe("{ not json");
    });
});

describe("the reports", () => {
    const row = (seq: number, at: number): PhoneSignalRow => ({ seq, at, kind: "rule_met", key: `first:${String(seq)}` });

    test("pages newest first, once each, and never splits the signals of one moment", async () => {
        const signals = filePhoneSignals(await temporary());
        await signals.append("pixel", [row(1, 100), row(2, 200), row(3, 200), row(4, 300)]);
        // Kept again by a daemon that stopped before it wrote down how far it had read.
        await signals.append("pixel", [row(4, 300)]);
        const first = await signals.page("pixel", { limit: 2 });
        expect(first.signals.map((signal) => signal.seq)).toEqual([4, 3, 2]);
        const second = await signals.page("pixel", { limit: 2, before: first.next });
        expect(second).toEqual({ signals: [row(1, 100)] });
    });

    test("what was heard of a phone moves with its name, and goes with it", async () => {
        const signals = filePhoneSignals(await temporary());
        expect(await signals.heard("pixel")).toEqual({ after: 0 });
        await signals.hear("pixel", (heard) => ({ ...heard, epoch: "first", after: 9 }));
        await signals.append("pixel", [row(1, 100)]);
        await signals.rekey("pixel", "sam");
        expect(await signals.heard("sam")).toEqual({ epoch: "first", after: 9 });
        expect((await signals.page("sam", { limit: 5 })).signals).toHaveLength(1);
        await signals.forget("sam");
        expect(await signals.heard("sam")).toEqual({ after: 0 });
    });

    test("a name that is no card names no file", async () => {
        const signals = filePhoneSignals(await temporary());
        expect(() => signals.heard("../../etc")).toThrow("is not a phone's card");
    });
});
