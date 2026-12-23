import { mkdtemp, mkdir, readdir, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import { ARTIFACTS_DIR } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import { pino } from "pino";
import { sweepAgedState, sweepStateAtBoot } from "./state-janitor.js";

const log = pino({ enabled: false });

const workspace = async (): Promise<string> => {
    const root = await mkdtemp(join(tmpdir(), "janitor-"));
    await mkdir(join(root, ".intentic"), { recursive: true });
    return root;
};

const exists = async (path: string): Promise<boolean> => (await stat(path).catch(() => undefined)) !== undefined;

test("boot sweep empties tmp/ but keeps the directory for the next writer", async () => {
    const root = await workspace();
    await mkdir(join(root, ".intentic/local/tmp/demo"), { recursive: true });
    await writeFile(join(root, ".intentic/local/tmp/build.log"), "…");

    await sweepStateAtBoot(root, log);

    expect(await exists(join(root, ".intentic/local/tmp"))).toBe(true);
    expect(await readdir(join(root, ".intentic/local/tmp"))).toEqual([]);
});

// iq was removed (2026-11-18); its index, churn folds and vector cache take about 1.2 GB that nothing reads any more.
test("boot sweep deletes the retired iq caches and leaves the cache folder's other tenants alone", async () => {
    const root = await workspace();
    const cache = join(root, STATE_DIR, "local", "cache");
    await mkdir(join(cache, "iq/spool"), { recursive: true });
    await writeFile(join(cache, "iq/index.db"), "index");
    await mkdir(join(cache, "iq-churn"), { recursive: true });
    for (const name of ["iq-vectors.db", "iq-vectors.db-wal", "iq-vectors.db-shm", "code-counts.db"]) {
        await writeFile(join(cache, name), "bytes");
    }
    await mkdir(join(cache, "iqtool"), { recursive: true });

    await sweepStateAtBoot(root, log);

    expect((await readdir(cache)).toSorted()).toEqual(["code-counts.db", "iqtool"]);
});

/* THE SWEEP DELETES WHAT THE TABLE CLASSES AS DISPOSABLE, AND NOTHING ELSE. */
test("boot sweep leaves declared state and undeclared trees alike alone", async () => {
    const root = await workspace();
    await mkdir(join(root, ".intentic/local/tmp"), { recursive: true });
    // Declared, and not disposable: credentials, config and the live browser profiles.
    await mkdir(join(root, ".intentic/secrets/auth/claude"), { recursive: true });
    await mkdir(join(root, ".intentic/records/artifacts/attachments"), { recursive: true });
    await mkdir(join(root, ".intentic/local/browser/reddit"), { recursive: true });
    // Undeclared: a tree at the state root that no entry in the table claims.
    await mkdir(join(root, ".intentic/some-future-store"), { recursive: true });
    await writeFile(join(root, ".intentic/some-future-store/state.bin"), "bytes");

    await sweepStateAtBoot(root, log);

    expect(await exists(join(root, ".intentic/secrets/auth/claude"))).toBe(true);
    expect(await exists(join(root, ".intentic/records/artifacts/attachments"))).toBe(true);
    expect(await exists(join(root, ".intentic/local/browser/reddit"))).toBe(true);
    expect(await exists(join(root, ".intentic/some-future-store/state.bin"))).toBe(true);
});

test("aged sweep deletes month-old captures and keeps fresh ones, those a message names, and everything else in artifacts/", async () => {
    const root = await workspace();
    const captures = join(root, ARTIFACTS_DIR, "browser");
    await mkdir(captures, { recursive: true });
    const monthsAgo = (Date.now() - 40 * 24 * 60 * 60 * 1000) / 1000;
    for (const name of ["old.png", "named.png"]) {
        await writeFile(join(captures, name), "png");
        await utimes(join(captures, name), monthsAgo, monthsAgo);
    }
    await writeFile(join(captures, "fresh.png"), "png");
    // An attachment older than the window: not a capture, not this sweep's to age out.
    await mkdir(join(root, ".intentic/records/artifacts/attachments"), { recursive: true });
    await writeFile(join(root, ".intentic/records/artifacts/attachments/report.pdf"), "pdf");
    await utimes(join(root, ".intentic/records/artifacts/attachments/report.pdf"), monthsAgo, monthsAgo);

    await sweepAgedState(root, Date.now(), log, async () => new Set([`${ARTIFACTS_DIR}browser/named.png`]));

    expect(await exists(join(captures, "old.png"))).toBe(false);
    expect(await exists(join(captures, "named.png"))).toBe(true);
    expect(await exists(join(captures, "fresh.png"))).toBe(true);
    expect(await exists(join(root, ".intentic/records/artifacts/attachments/report.pdf"))).toBe(true);
});

test("aged sweep reads no conversation's record while nothing is old enough to go", async () => {
    const root = await workspace();
    await mkdir(join(root, ARTIFACTS_DIR, "browser"), { recursive: true });
    await writeFile(join(root, ARTIFACTS_DIR, "browser/fresh.png"), "png");
    const named = jest.fn(async () => new Set<string>());
    await sweepAgedState(root, Date.now(), log, named);
    expect(named).not.toHaveBeenCalled();
});
