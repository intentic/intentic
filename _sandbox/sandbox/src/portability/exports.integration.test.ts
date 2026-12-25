import { readdir } from "node:fs/promises";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import type { Services } from "../composition.js";
import { testConfig } from "../env.config.testing.js";
import { ExportBusyError, exportsDir, listExports, openExport, removeExport, startExport, sweepStaleExports } from "./exports.js";
import { fill, makeRoots, PACKED_AT, removeRoots, type Volumes, volumeServices } from "./portability.testing.js";

// An export outlives the request that made it: its state lives in the directory, readable by any later reader. The UI
// trusts only what the directory says.

afterEach(removeRoots);

const start = (source: Volumes, options: Partial<Parameters<typeof startExport>[1]> = {}, overrides: Partial<Services> = {}): Promise<string> =>
    startExport(
        volumeServices(source, {
            config: {
                ...testConfig,
                workspaceRoot: source.work,
                historyRoot: source.history,
                sandbox: { ...testConfig.sandbox, name: "intentic-sandbox-demo" },
            },
            ...overrides,
        }),
        { secrets: false, now: PACKED_AT, ...options },
    );

// Polls the directory for the named export's status, since the pack runs detached; checking the named entry, not the
// whole list, avoids a false idle read.
const settled = async (history: string, name: string): Promise<void> => {
    await waitFor(async () => {
        const found = (await listExports(history)).find((entry) => entry.name === name);
        expect(found?.status ?? "packing").not.toBe("packing");
    }, SETTLES);
};

test("an export survives the request that started it: named at once, finished on its own, and only it can be downloaded", async () => {
    const source = await makeRoots();
    await fill(source.history, { "session-secret": "signing-key" });
    const name = await start(source);
    // Named and listed before a byte is packed, so the card can render a packing row right away.
    expect(name).toBe("intentic-demo-2023-11-14-22-13-20.tar.gz");
    expect((await listExports(source.history)).map((entry) => entry.name)).toEqual([name]);

    await settled(source.history, name);
    expect(await listExports(source.history)).toEqual([{ name, status: "ready", bytes: expect.any(Number), createdAt: expect.any(Number), secrets: false }]);
    const opened = await openExport(source.history, name);
    const bytes = new Uint8Array(await new Response(opened?.body).arrayBuffer());
    expect(bytes.length).toBe(opened?.size as number);
    expect([...bytes.subarray(0, 2)]).toEqual([0x1f, 0x8b]);
    // Neither a traversal nor a real file outside the export directory is reachable by naming it.
    expect(await openExport(source.history, "../session-secret")).toBeUndefined();
    expect(await openExport(source.history, "session-secret")).toBeUndefined();
});

test("status is the filename, so any reader derives the same answer, a daemon that died mid-pack leaves a failure, and a delete takes every trace", async () => {
    const { history } = await makeRoots();
    const statuses = async () => (await listExports(history)).map(({ name, status, error }) => [name, status, error]).toSorted();
    await fill(exportsDir(history), {
        "a.tar.gz": "done",
        "b.tar.gz.part": "half",
        "c.tar.gz.failed": "the disk filled up\n",
        "notes.txt": "not an export",
    });
    expect(await statuses()).toEqual([
        ["a.tar.gz", "ready", undefined],
        ["b.tar.gz", "packing", undefined],
        ["c.tar.gz", "failed", "the disk filled up\n"],
    ]);

    // A .part alone can't tell a live pack from a dead one; the boot sweep is what catches a stale one.
    await sweepStaleExports(history);
    expect(await statuses()).toContainEqual(["b.tar.gz", "failed", expect.stringContaining("restarted")]);

    for (const name of ["a.tar.gz", "b.tar.gz", "c.tar.gz"]) {
        expect(await removeExport(history, name)).toBe(true);
    }
    expect(await readdir(exportsDir(history))).toEqual(["notes.txt"]);
    // A missing name answers false, letting the route 404 rather than claim a delete.
    expect(await removeExport(history, "a.tar.gz")).toBe(false);
});

// A secrets-off export would hold whatever the sweep could not move out; one with secrets carries every vault anyway.
test("an export whose credential sweep fails ends failed and says why, unless it carries the secrets and says so in its name", async () => {
    const refused = { vaultManifestSecrets: () => Promise.reject(new Error("the vault could not be written")) };
    const source = await makeRoots();
    const without = await start(source, {}, refused);
    await settled(source.history, without);
    expect(await listExports(source.history)).toMatchObject([{ status: "failed", secrets: false, error: "the vault could not be written\n" }]);

    const withSecrets = await start(source, { secrets: true, now: PACKED_AT + 60_000 }, refused);
    expect(withSecrets).toContain("-with-secrets");
    await settled(source.history, withSecrets);
    expect(await listExports(source.history)).toContainEqual(expect.objectContaining({ name: withSecrets, status: "ready", secrets: true }));
});

test("one export packs at a time: a second is refused, even one started in the same instant", async () => {
    const source = await makeRoots();
    const starts = await Promise.allSettled([start(source), start(source)]);
    expect(starts.map((started) => started.status).toSorted()).toEqual(["fulfilled", "rejected"]);
    expect(starts.find((started) => started.status === "rejected")?.reason).toBeInstanceOf(ExportBusyError);
    const [name] = starts.flatMap((started) => (started.status === "fulfilled" ? [started.value] : []));
    await settled(source.history, name as string);

    await fill(exportsDir(source.history), { "intentic-busy.tar.gz.part": "half" });
    await expect(start(source, { now: PACKED_AT + 60_000 })).rejects.toThrow(ExportBusyError);
});
