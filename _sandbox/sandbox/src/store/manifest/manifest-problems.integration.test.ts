import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { HISTORY_ROOT, STATE_DIR } from "@intentic/constants";
import { z } from "zod";
import { sqliteAgentsStore } from "../../conversations/registry/agents-store.js";
import { conversationsDbPath, openConversationsDb } from "../conversations-db.js";
import { jsonFile } from "../json-file.js";
import { clearManifestProblems, manifestProblems, recordManifestProblems, recordStandingProblem, withSkewHint } from "./manifest-problems.js";
import { objectParse } from "./unknown-keys.js";

// End-to-end: a manifest breaks on disk, the daemon reads it, the problem is queryable, then fixing the file clears it.
// Unit-level behavior is tested next door.

const roots: string[] = [];
const workspace = async (): Promise<string> => {
    const root = await mkdtemp(join(tmpdir(), "intentic-manifest-"));
    roots.push(root);
    return root;
};
beforeEach(() => clearManifestProblems());
afterEach(async () => {
    clearManifestProblems();
    for (const root of roots.splice(0)) {
        await rm(root, { recursive: true, force: true });
    }
});

const Settings = z.object({ hashlineEdits: z.boolean().default(false), skills: z.array(z.string()).default([]) });
// settings.json and roles.json are hand-edited files, which is what makes them reportable; manifestProblems only
// surfaces paths the contract's table lists, so the name matters here, not the schema.
const manifestAt = (root: string, name: string) => {
    // Both live under state dir's config group, the hand-edited slice the notice is addressed to.
    const path = join(root, STATE_DIR, "config", name);
    return { path, file: jsonFile(path, { parse: objectParse(Settings), fallback: () => Settings.parse({}) }) };
};
const settingsFile = (root: string) => manifestAt(root, "settings.json");
const rolesFile = (root: string) => manifestAt(root, "roles.json");
const write = async (path: string, text: string): Promise<void> => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
};

test("a file that has never been written reports nothing: that is first boot, not a fault", async () => {
    const root = await workspace();
    const { file } = settingsFile(root);
    expect(await file.read()).toEqual({ hashlineEdits: false, skills: [] });
    expect(manifestProblems(root)).toEqual([]);
});

test("a healthy file reports nothing", async () => {
    const root = await workspace();
    const { path, file } = settingsFile(root);
    await write(path, `{"hashlineEdits": true}`);
    expect(await file.read()).toEqual({ hashlineEdits: true, skills: [] });
    expect(manifestProblems(root)).toEqual([]);
});

test("a file that is not JSON is reported, workspace-relative, as wholly ignored", async () => {
    const root = await workspace();
    const { path, file } = settingsFile(root);
    await write(path, `{"hashlineEdits": tru`);
    // The read still succeeds; the daemon boots on a broken file, just not silently.
    expect(await file.read()).toEqual({ hashlineEdits: false, skills: [] });
    expect(manifestProblems(root)).toEqual([
        { path: `${STATE_DIR}/config/settings.json`, problems: [{ kind: `unreadable`, reason: `not-json`, detail: `the file is not valid JSON` }] },
    ]);
});

test("a file the schema rejects outright is reported as wholly ignored", async () => {
    const root = await workspace();
    const { path, file } = settingsFile(root);
    await write(path, `{"hashlineEdits": "yes please"}`);
    expect(await file.read()).toEqual({ hashlineEdits: false, skills: [] });
    expect(manifestProblems(root)[0]?.problems[0]?.kind).toBe(`unreadable`);
});

test("a misspelled key is named, with what it was probably meant to be", async () => {
    const root = await workspace();
    const { path, file } = settingsFile(root);
    await write(path, `{"hashlineEdits": true, "skils": ["lsp"]}`);
    // The rest of the file still applies: a typo is reported, not a reason to refuse the whole file.
    expect(await file.read()).toEqual({ hashlineEdits: true, skills: [] });
    expect(manifestProblems(root)).toEqual([
        { path: `${STATE_DIR}/config/settings.json`, problems: [{ kind: `unknownKey`, detail: `skils`, suggestion: `skills` }] },
    ]);
});

test("fixing the file clears the complaint on the next read, with nothing to dismiss", async () => {
    const root = await workspace();
    const { path, file } = settingsFile(root);
    await write(path, `{"skils": ["lsp"]}`);
    await file.read();
    expect(manifestProblems(root)).toHaveLength(1);

    await write(path, `{"skills": ["lsp"]}`);
    await file.read();
    expect(manifestProblems(root)).toEqual([]);
});

test("deleting a broken manifest clears it too, not just fixing it", async () => {
    const root = await workspace();
    const { path, file } = settingsFile(root);
    await write(path, `{"hashlineEdits": tru`);
    await file.read();
    expect(manifestProblems(root)).toHaveLength(1);

    // Absent counts as nothing wrong, so it must clear the previous complaint rather than leave it standing.
    await rm(path);
    expect(await file.read()).toEqual({ hashlineEdits: false, skills: [] });
    expect(manifestProblems(root)).toEqual([]);
});

test("one broken manifest does not implicate the others", async () => {
    const root = await workspace();
    const broken = settingsFile(root);
    const healthy = rolesFile(root);

    await write(broken.path, `{"skils": []}`);
    await write(healthy.path, `{"hashlineEdits": true}`);
    await broken.file.read();
    await healthy.file.read();

    expect(manifestProblems(root).map((report) => report.path)).toEqual([`${STATE_DIR}/config/settings.json`]);
});

test("a broken DAEMON-WRITTEN file is not put in front of the owner", async () => {
    const root = await workspace();
    const hand = settingsFile(root);
    // A daemon-written ledger, not hand-edited; nobody would see "fix the file" advice, so it must recover by being
    // rewritten instead of being surfaced.
    const ledgerPath = join(root, STATE_DIR, "records", "workflow-runs.json");
    const ledger = jsonFile<z.infer<typeof Settings>[]>(ledgerPath, {
        parse: (raw) => z.array(Settings).safeParse(raw).data,
        fallback: () => [],
    });

    await write(hand.path, `{"skils": []}`);
    await write(ledgerPath, `[{"hashlineEdits": "not a boolean"}]`);
    // Both fall back and the daemon boots either way; only the audience differs.
    expect(await ledger.read()).toEqual([]);
    await hand.file.read();

    expect(manifestProblems(root).map((report) => report.path)).toEqual([`${STATE_DIR}/config/settings.json`]);
});

test("after a rollback, a schema-rejected file is explained as newer rather than broken", async () => {
    const root = await workspace();
    const settings = settingsFile(root);
    // A shape only a newer schema would accept; this build rejects it outright.
    await write(settings.path, `{"hashlineEdits": {"level": 2}}`);
    await settings.file.read();

    // Without a newer-run stamp, the plain sentence: the file does not match, fix it.
    const plain = manifestProblems(root)[0]?.problems[0];
    expect(plain?.kind).toBe("unreadable");
    const plainDetail = plain?.detail ?? "";
    expect(plainDetail.length).toBeGreaterThan(0);

    // Stamped by a newer run, the same record reads as recognition; decoration happens on the way out only.
    const decorated = withSkewHint(manifestProblems(root)[0]?.problems ?? [], "1.199.0", "1.200.0")[0];
    expect(decorated?.detail).toContain("1.200.0");
    expect(decorated?.detail).toContain("1.199.0");
    expect(decorated?.detail).not.toBe(plainDetail);

    // A stamp that doesn't outrank the running build decorates nothing.
    expect(withSkewHint(manifestProblems(root)[0]?.problems ?? [], "1.200.0", "1.200.0")[0]?.detail).toBe(plainDetail);
    // Nor does a mangled-JSON file, whatever the stamp says: a newer build would have written valid JSON.
    await write(settings.path, `not json`);
    await settings.file.read();
    expect(withSkewHint(manifestProblems(root)[0]?.problems ?? [], "1.199.0", "1.200.0")[0]?.detail).toMatch(/JSON/i);
});

test("after a newer build ran, a key it added is explained as its, not guessed at as a typo", () => {
    const problems = [{ kind: "unknownKey" as const, detail: "hashlineEditz", suggestion: "hashlineEdits" }];
    expect(withSkewHint(problems, "1.199.0", "1.200.0")).toEqual([
        {
            kind: "unknownKey",
            detail: "hashlineEditz",
            fix: "Probably from intentic 1.200.0, newer than this sandbox (1.199.0): it is kept as it is, and read again once you update.",
        },
    ]);
    // With no newer build on record, the guess stands.
    expect(withSkewHint(problems, "1.200.0", "1.200.0")).toEqual(problems);
});

test("a conversation record this build cannot read is reported by the registry's path on the daemon's volume", async () => {
    const root = await workspace();
    const history = await workspace();
    const db = openConversationsDb(conversationsDbPath(history));
    const store = sqliteAgentsStore(db);
    db.db.prepare("INSERT INTO conversation(id, record) VALUES (?, ?)").run("unreadable", JSON.stringify({ placement: { kind: "main" } }));
    expect(store.load()).toEqual([]);
    expect(manifestProblems(root, history)).toEqual([
        {
            path: `${HISTORY_ROOT}/conversations.db`,
            problems: [{ kind: "invalidEntry", reason: "rejected", detail: "conversation unreadable: its record does not match what this build expects (identity); it is kept as written" }],
        },
    ]);
    db.db.close();
});

test("a problem with the whole registry is reported ahead of its rows', and no read of the rows clears it", async () => {
    const root = await workspace();
    const history = await workspace();
    const path = conversationsDbPath(history);
    const whole = { kind: "unreadable", reason: "io", detail: "It was damaged, so it was set aside.", fix: "The damaged file is kept beside it." } as const;
    recordStandingProblem(path, whole);
    const row = { kind: "invalidEntry", reason: "rejected", detail: "conversation c1: its record does not match what this build expects" } as const;
    recordManifestProblems(path, [row]);
    expect(manifestProblems(root, history)).toEqual([{ path: `${HISTORY_ROOT}/conversations.db`, problems: [whole, row] }]);

    // The rows read clean again: the whole-file problem is about the file that was there before, and stays.
    recordManifestProblems(path, []);
    expect(manifestProblems(root, history)).toEqual([{ path: `${HISTORY_ROOT}/conversations.db`, problems: [whole] }]);
});

test("a standing problem is reported whatever the file, while what reads record stays limited to the listed ones", async () => {
    const root = await workspace();
    const history = await workspace();
    const elsewhere = await workspace();
    const converted = { kind: "unreadable", reason: "conversion-failed", detail: "intentic 1.400.0 could not convert it when it started.", fix: "Roll back." } as const;
    const records = join(root, STATE_DIR, "records", "workflow-runs.json");
    recordStandingProblem(records, converted);
    recordStandingProblem(join(history, "push.json"), converted);
    // An AI provider's home moved off the workspace (AGENT_AUTH_DIR) is named by its absolute path, never a climb out.
    recordStandingProblem(join(elsewhere, "keyring-needs.json"), converted);
    // A read of a daemon-written file recording its own complaint is still not put in front of the owner.
    recordManifestProblems(join(root, STATE_DIR, "records", "loops.json"), [{ kind: "unreadable", reason: "rejected", detail: "no" }]);

    expect(manifestProblems(root, history)).toEqual(
        [
            { path: `${STATE_DIR}/records/workflow-runs.json`, problems: [converted] },
            { path: `${HISTORY_ROOT}/push.json`, problems: [converted] },
            { path: join(elsewhere, "keyring-needs.json"), problems: [converted] },
        ].toSorted((a, b) => a.path.localeCompare(b.path)),
    );
});

test("a conversion the boot reported failing is said once, not again by every read that fails the same way", async () => {
    const root = await workspace();
    const { path } = settingsFile(root);
    const atBoot = { kind: "unreadable", reason: "conversion-failed", detail: "intentic 1.400.0 could not convert it when it started.", fix: "Roll back." } as const;
    recordStandingProblem(path, atBoot);
    recordManifestProblems(path, [
        { kind: "unreadable", reason: "conversion-failed", detail: "a conversion to this build's shape failed (no such theme)" },
        { kind: "unknownKey", detail: "skils", suggestion: "skills" },
    ]);
    expect(manifestProblems(root)).toEqual([
        { path: `${STATE_DIR}/config/settings.json`, problems: [atBoot, { kind: "unknownKey", detail: "skils", suggestion: "skills" }] },
    ]);
});
