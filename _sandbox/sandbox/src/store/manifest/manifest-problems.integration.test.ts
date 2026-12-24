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
const workspace = (): Promise<string> => mkdtemp(join(tmpdir(), "intentic-manifest-"));
beforeEach(() => clearManifestProblems());

const Settings = z.object({ hashlineEdits: z.boolean().default(false), skills: z.array(z.string()).default([]) });
// settings.json is a hand-edited file, which is what makes it reportable: manifestProblems only surfaces what reads record
// of the paths the contract's table lists, so the name matters here, not the schema.
const settingsFile = (root: string) => {
    const path = join(root, STATE_DIR, "config", "settings.json");
    return { path, file: jsonFile(path, { parse: objectParse(Settings), fallback: () => Settings.parse({}) }) };
};
const write = async (path: string, text: string): Promise<void> => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
};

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

test("fixing a broken manifest clears its complaint on the next read, and so does deleting it", async () => {
    const root = await workspace();
    const { path, file } = settingsFile(root);
    const broken = async (): Promise<void> => {
        await write(path, `{"hashlineEdits": tru`);
        // The read still succeeds; the daemon boots on a broken file, just not silently.
        expect(await file.read()).toEqual({ hashlineEdits: false, skills: [] });
        expect(manifestProblems(root)).toEqual([
            { path: `${STATE_DIR}/config/settings.json`, problems: [{ kind: `unreadable`, reason: `not-json`, detail: `the file is not valid JSON` }] },
        ]);
    };
    await broken();
    await write(path, `{"skills": ["lsp"]}`);
    await file.read();
    expect(manifestProblems(root)).toEqual([]);
    await broken();
    await rm(path);
    await file.read();
    expect(manifestProblems(root)).toEqual([]);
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

test("after a rollback, what a newer build wrote is explained as newer rather than broken or misspelled", () => {
    const problems = [
        { kind: "unreadable" as const, reason: "rejected" as const, detail: "the file does not match" },
        { kind: "unknownKey" as const, detail: "hashlineEditz", suggestion: "hashlineEdits" },
        // A newer build would have written valid JSON: mangled, whatever the stamp says.
        { kind: "unreadable" as const, reason: "not-json" as const, detail: "the file is not valid JSON" },
    ];
    const [rejected, unknown, mangled] = withSkewHint(problems, "1.199.0", "1.200.0");
    expect(rejected?.detail).toContain("1.200.0");
    expect(unknown).not.toHaveProperty("suggestion");
    expect(mangled).toEqual(problems[2]);
    // A stamp that doesn't outrank the running build changes nothing.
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
