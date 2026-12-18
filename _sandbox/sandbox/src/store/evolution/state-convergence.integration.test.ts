import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import pino from "pino";
import { z } from "zod";
import { rename, retype } from "./conversions.js";
import { conversionDigest, defineDocument } from "./documents.js";
import { clearNewestRun, newestRunDocument } from "../newest-run.js";
import { clearManifestProblems, manifestProblems } from "../manifest/manifest-problems.js";
import { commitState, convergeState, planState, resetStateStatus, type StateRoots, stateStatus } from "./state-convergence.js";
import { GRACE_MS, readJournal, writeJournal } from "./state-journal.js";
import type { StructuralStep } from "./state-steps.js";

const logger = pino({ level: "silent" });
const made: string[] = [];

const volumes = async (): Promise<StateRoots> => {
    const base = await mkdtemp(join(tmpdir(), "state-convergence-"));
    made.push(base);
    const roots = { workspace: join(base, "work"), history: join(base, "history"), auth: join(base, "work", "auth") };
    await Promise.all(Object.values(roots).map((root) => mkdir(root, { recursive: true })));
    return roots;
};

const put = async (path: string, value: unknown): Promise<void> => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `${JSON.stringify(value, undefined, 2)}\n`);
};

const json = async (path: string): Promise<unknown> => JSON.parse(await readFile(path, "utf8"));

afterEach(async () => {
    clearNewestRun();
    resetStateStatus();
    clearManifestProblems();
    await Promise.all(made.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const Settings = z.object({ theme: z.string(), density: z.number().optional() });
const colour = rename("colour", "theme");
const numbered = retype("density", (value): value is string => typeof value === "string", Number, "turns density into a number");
const settingsAt = (history: readonly (typeof colour | typeof numbered)[]) =>
    defineDocument({ path: "evolution/settings.json", schema: Settings, history: [...history] });

// A structural step that rewrites one file while it still holds a key: what drives an episode, since a document's own
// conversions are no longer written back at boot.
const renameIn = (id: string, relative: string, from: string, to: string): StructuralStep => ({
    id,
    describe: `renames ${from} to ${to} in ${relative}`,
    plan: async ({ roots, read }) => {
        const path = join(roots.workspace, relative);
        const text = await read(path);
        const value = text === undefined ? undefined : (JSON.parse(text) as Record<string, unknown>);
        if (value === undefined || !Object.hasOwn(value, from)) {
            return undefined;
        }
        const { [from]: moved, ...rest } = value;
        return { changes: [`renames ${from} to ${to}`], writes: new Map([[path, `${JSON.stringify({ ...rest, [to]: moved }, undefined, 2)}\n`]]) };
    },
});

test("a document's conversions are reported and left to its store; a step's writes land under an open journal, committed after boot", async () => {
    const roots = await volumes();
    const path = join(roots.workspace, "evolution/settings.json");
    const flat = join(roots.workspace, "evolution/flat.json");
    await put(path, { colour: "dark", density: "2", fromNewerBuild: true });
    await put(flat, { colour: "light" });

    const documents = [settingsAt([colour, numbered])];
    const steps = [renameIn("flat-colour", "evolution/flat.json", "colour", "theme")];
    const digest = conversionDigest(documents, steps);
    const outcome = await convergeState({ roots, version: "1.400.0", logger, mayWrite: true, documents, steps });

    expect(outcome.plan?.digest).toBe(digest);
    expect(outcome.plan?.converts).toEqual([
        { document: "evolution/settings.json", change: "renames colour to theme" },
        { document: "evolution/settings.json", change: "turns density into a number" },
    ]);
    // Read as today's shape by its store; its bytes wait for the store's next write.
    expect(await json(path)).toEqual({ colour: "dark", density: "2", fromNewerBuild: true });
    expect(outcome.plan?.steps).toEqual([{ document: "flat-colour", change: "renames colour to theme" }]);
    expect(await json(flat)).toEqual({ theme: "light" });
    expect(stateStatus()).toEqual({ journal: "open", engine: 3 });
    const [episode] = (await readJournal(roots.history)).episodes;
    expect(episode).toMatchObject({ state: "open", engine: 3, digest, version: "1.400.0" });
    expect(episode?.entries.map((entry) => entry.path)).toEqual([flat]);
    expect(await json(episode?.entries[0]?.preImage ?? "")).toEqual({ colour: "light" });
    expect(await json(join(roots.workspace, ".intentic/records/conversions.json"))).toEqual([
        { at: expect.any(Number), version: "1.400.0", engine: 3, digest, steps: outcome.plan?.steps },
    ]);

    await commitState(roots);
    expect(stateStatus()).toEqual({ journal: "none", engine: 3 });
    expect((await readJournal(roots.history)).episodes.map(({ state }) => state)).toEqual(["committed"]);
});

test("a second boot of the same build finds nothing to do and opens no episode", async () => {
    const roots = await volumes();
    const path = join(roots.workspace, "evolution/settings.json");
    await put(path, { theme: "dark" });
    const outcome = await convergeState({ roots, version: "1.400.0", logger, mayWrite: true, documents: [settingsAt([colour])], steps: [] });
    expect(outcome.plan?.writes.size).toBe(0);
    expect(stateStatus().journal).toBe("none");
    expect((await readJournal(roots.history)).episodes).toEqual([]);
});

test("a rolled-back build puts back what a newer one changed and never committed", async () => {
    const roots = await volumes();
    const path = join(roots.workspace, "evolution/settings.json");
    await put(path, { colour: "dark" });
    // The newer build runs a step and dies before its boot finishes, leaving the episode open.
    await convergeState({ roots, version: "1.401.0", logger, mayWrite: true, documents: [], steps: [renameIn("colour", "evolution/settings.json", "colour", "theme")] });
    expect(await json(path)).toEqual({ theme: "dark" });
    clearNewestRun();
    resetStateStatus();

    // The older build knows no such step.
    const outcome = await convergeState({ roots, version: "1.400.0", logger, mayWrite: true, documents: [], steps: [] });
    expect(outcome.restored).toBe(1);
    expect(await json(path)).toEqual({ colour: "dark" });
    // The newer build never booted all the way, so it never stamped itself the newest run: this is no downgrade.
    expect(outcome.plan?.downgrade).toBe(false);
    expect((await readJournal(roots.history)).episodes).toEqual([]);
    expect(await readdir(join(roots.workspace, ".intentic/secrets/converting"))).toEqual([]);
});

test("a build stamps itself the newest run when it commits, not when it converges, so only one that booted makes a downgrade", async () => {
    const roots = await volumes();
    const stamp = join(roots.workspace, newestRunDocument.path);
    await put(join(roots.workspace, "evolution/settings.json"), { colour: "dark" });
    const steps = [renameIn("colour", "evolution/settings.json", "colour", "theme")];
    await convergeState({ roots, version: "1.401.0", logger, mayWrite: true, documents: [], steps });
    await expect(readFile(stamp, "utf8")).rejects.toThrow("ENOENT");

    await commitState(roots);
    expect(await json(stamp)).toEqual({ version: "1.401.0", engine: 1, digest: conversionDigest([], steps) });
    clearNewestRun();
    resetStateStatus();

    const rolledBack = await convergeState({ roots, version: "1.400.0", logger, mayWrite: true, documents: [], steps: [] });
    expect(rolledBack.plan?.downgrade).toBe(true);
});

// A structural step whose effect throws after its writes landed: the shape of a conversion that fails partway.
const failingAfterWrite = (relative: string): StructuralStep => ({
    id: "evolution-failing",
    describe: "rewrites a file, then fails",
    plan: async ({ roots, read }) => {
        const path = join(roots.workspace, relative);
        if ((await read(path)) === undefined) {
            return undefined;
        }
        return {
            changes: ["rewrites it"],
            writes: new Map([[path, `${JSON.stringify({ rewritten: true })}\n`]]),
            effect: () => Promise.reject(new Error("the effect broke")),
        };
    },
});

test("a step that fails partway is put back at once: no open episode stays, the journal reads failed, and nothing commits", async () => {
    const roots = await volumes();
    const path = join(roots.workspace, "evolution/settings.json");
    await put(path, { colour: "dark" });

    await expect(convergeState({ roots, version: "1.401.0", logger, mayWrite: true, documents: [], steps: [failingAfterWrite("evolution/settings.json")] })).rejects.toThrow(
        "the effect broke",
    );

    expect(await json(path)).toEqual({ colour: "dark" });
    expect((await readJournal(roots.history)).episodes).toEqual([]);
    expect(await readdir(join(roots.workspace, ".intentic/secrets/converting"))).toEqual([]);
    expect(stateStatus()).toEqual({ journal: "failed", engine: 1 });
    // The rest of the boot changes nothing of that: the status stays failed, and no stamp names the build newest.
    expect(await commitState(roots)).toBeUndefined();
    expect(stateStatus().journal).toBe("failed");
    await expect(readFile(join(roots.workspace, newestRunDocument.path), "utf8")).rejects.toThrow("ENOENT");
});

test("the drill's fail-conversion fault opens an episode even with nothing to convert, then puts it back", async () => {
    const roots = await volumes();
    const path = join(roots.workspace, "evolution/settings.json");
    await put(path, { colour: "dark" });
    const steps = [renameIn("colour", "evolution/settings.json", "colour", "theme")];

    await expect(convergeState({ roots, version: "1.401.0", logger, mayWrite: true, documents: [], steps, failConversion: true })).rejects.toThrow(
        "INTENTIC_FAULT=fail-conversion",
    );
    expect(await json(path)).toEqual({ colour: "dark" });
    expect((await readJournal(roots.history)).episodes).toEqual([]);
    expect(stateStatus().journal).toBe("failed");

    // With nothing to convert the episode is empty, and it is still opened and put back.
    resetStateStatus();
    await put(path, { theme: "dark" });
    await expect(convergeState({ roots, version: "1.401.0", logger, mayWrite: true, documents: [], steps, failConversion: true })).rejects.toThrow(
        "INTENTIC_FAULT=fail-conversion",
    );
    expect((await readJournal(roots.history)).episodes).toEqual([]);
    expect(stateStatus().journal).toBe("failed");
});

test("a daemon that did not converge the files commits nothing, whatever episode it finds open", async () => {
    const roots = await volumes();
    await put(join(roots.workspace, "evolution/settings.json"), { colour: "dark" });
    // The claim holder converts and has not booted all the way yet.
    await convergeState({ roots, version: "1.401.0", logger, mayWrite: true, documents: [], steps: [renameIn("colour", "evolution/settings.json", "colour", "theme")] });
    resetStateStatus();

    // A guest sharing the volumes reaches the end of its own boot first.
    await convergeState({ roots, version: "1.401.0", logger, mayWrite: false, documents: [], steps: [] });
    expect(await commitState(roots)).toBeUndefined();
    expect((await readJournal(roots.history)).episodes.map(({ state }) => state)).toEqual(["open"]);
});

test("a newer release that retired a conversion's document is an update, not a downgrade", async () => {
    const roots = await volumes();
    await put(join(roots.workspace, "evolution/settings.json"), { theme: "dark" });
    await put(join(roots.workspace, "evolution/other.json"), { theme: "light" });
    const other = defineDocument({ path: "evolution/other.json", schema: Settings, history: [colour] });
    await convergeState({ roots, version: "1.400.0", logger, mayWrite: true, documents: [settingsAt([colour, numbered]), other], steps: [] });
    await commitState(roots);
    clearNewestRun();

    // The newer release knows fewer conversions than the one before it: a count would call it the older build.
    const outcome = await convergeState({ roots, version: "1.401.0", logger, mayWrite: true, documents: [settingsAt([colour])], steps: [] });
    expect(outcome.plan?.downgrade).toBe(false);
    expect(outcome.plan?.engine).toBe(1);
});

test("an open episode opened before the conversion digest existed is put back, whatever its count", async () => {
    const roots = await volumes();
    const path = join(roots.workspace, "evolution/settings.json");
    await put(path, { colour: "dark" });
    const steps = [renameIn("colour", "evolution/settings.json", "colour", "theme")];
    await convergeState({ roots, version: "1.400.0", logger, mayWrite: true, documents: [], steps });
    // As a build before the digest wrote it: the same count as this one's, and no digest.
    const journal = await readJournal(roots.history);
    await writeJournal(roots.history, { ...journal, episodes: journal.episodes.map(({ digest: _digest, ...episode }) => episode) });
    clearNewestRun();

    const outcome = await convergeState({ roots, version: "1.400.0", logger, mayWrite: true, documents: [], steps });
    expect(outcome.restored).toBe(1);
    // Put back, then changed again by this build under an episode of its own.
    expect(await json(path)).toEqual({ theme: "dark" });
    expect((await readJournal(roots.history)).episodes).toMatchObject([{ state: "open", digest: conversionDigest([], steps) }]);
});

test("another release with the same conversion set resumes the interrupted episode instead of undoing it", async () => {
    const roots = await volumes();
    const path = join(roots.workspace, "evolution/settings.json");
    await put(path, { colour: "dark" });
    const steps = [renameIn("colour", "evolution/settings.json", "colour", "theme")];
    await convergeState({ roots, version: "1.400.0", logger, mayWrite: true, documents: [], steps });
    const [opened] = (await readJournal(roots.history)).episodes;
    clearNewestRun();

    const outcome = await convergeState({ roots, version: "1.401.0", logger, mayWrite: true, documents: [], steps });
    expect(outcome.restored).toBe(0);
    expect((await readJournal(roots.history)).episodes.map(({ id, state }) => `${id} ${state}`)).toEqual([`${opened?.id ?? "no episode"} open`]);
    expect(await json(path)).toEqual({ theme: "dark" });
});

test("an interrupted episode of the same build resumes: it keeps the original pre-images and adds new ones", async () => {
    const roots = await volumes();
    const path = join(roots.workspace, "evolution/settings.json");
    const other = join(roots.workspace, "evolution/other.json");
    const steps = [renameIn("settings-colour", "evolution/settings.json", "colour", "theme"), renameIn("other-colour", "evolution/other.json", "colour", "theme")];
    await put(path, { colour: "dark" });
    // The build changes settings.json and dies before its boot finishes; then a second file needing it lands.
    await convergeState({ roots, version: "1.400.0", logger, mayWrite: true, documents: [], steps });
    await put(other, { colour: "light" });
    await convergeState({ roots, version: "1.400.0", logger, mayWrite: true, documents: [], steps });

    const [episode] = (await readJournal(roots.history)).episodes;
    expect(episode?.entries.map((entry) => entry.path)).toEqual([path, other]);
    expect(await json(episode?.entries[0]?.preImage ?? "")).toEqual({ colour: "dark" });
    expect(await json(episode?.entries[1]?.preImage ?? "")).toEqual({ colour: "light" });
    expect(await json(other)).toEqual({ theme: "light" });
});

test("a moved document is copied into place, and the earlier copy is removed only after the grace window", async () => {
    const roots = await volumes();
    const moved = defineDocument({ path: "evolution/roles.json", schema: z.array(z.unknown()), movedFrom: ["evolution/identities.json"] });
    const old = join(roots.workspace, "evolution/identities.json");
    await put(old, [{ id: "a" }]);
    const start = 1_000_000;

    const first = await convergeState({ roots, version: "1.400.0", logger, mayWrite: true, documents: [moved], steps: [], now: () => start });
    expect(first.plan?.steps).toEqual([{ document: "evolution/roles.json", change: "moves it from evolution/identities.json" }]);
    expect(await json(join(roots.workspace, "evolution/roles.json"))).toEqual([{ id: "a" }]);
    expect(await json(old)).toEqual([{ id: "a" }]);
    await commitState(roots, start);

    const early = await convergeState({ roots, version: "1.400.0", logger, mayWrite: true, documents: [moved], steps: [], now: () => start + 1000 });
    expect(early.plan?.writes.size).toBe(0);
    const late = await convergeState({ roots, version: "1.400.0", logger, mayWrite: true, documents: [moved], steps: [], now: () => start + GRACE_MS + 2000 });
    expect(late.plan?.steps).toEqual([{ document: "evolution/roles.json", change: "removes the copy left at evolution/identities.json" }]);
    await expect(readFile(old, "utf8")).rejects.toThrow("ENOENT");
});

test("a directory document moves every entry file", async () => {
    const roots = await volumes();
    const approvals = defineDocument({ path: "evolution/approvals", directory: true, schema: z.object({}), movedFrom: ["evolution/drafts"] });
    await put(join(roots.workspace, "evolution/drafts/one.json"), { a: 1 });
    await put(join(roots.workspace, "evolution/drafts/two.json"), { b: 2 });
    await convergeState({ roots, version: "1.400.0", logger, mayWrite: true, documents: [approvals], steps: [] });
    expect((await readdir(join(roots.workspace, "evolution/approvals"))).toSorted()).toEqual(["one.json", "two.json"]);
});

test("a failing conversion is reported, and neither it nor any other document's conversions are written", async () => {
    const roots = await volumes();
    const failing = retype(
        "theme",
        (value): value is number => typeof value === "number",
        () => {
            throw new Error("no such theme");
        },
        "converts numbered themes",
    );
    await put(join(roots.workspace, "evolution/bad.json"), { theme: 3 });
    await put(join(roots.workspace, "evolution/settings.json"), { colour: "dark" });
    const outcome = await convergeState({
        roots,
        version: "1.400.0",
        logger,
        mayWrite: true,
        documents: [defineDocument({ path: "evolution/bad.json", schema: Settings, history: [failing] }), settingsAt([colour])],
        steps: [],
    });
    expect(outcome.plan?.failures).toEqual([
        { document: "evolution/bad.json", detail: 'conversion "converts numbered themes" failed: no such theme' },
    ]);
    expect(outcome.plan?.converts).toEqual([{ document: "evolution/settings.json", change: "renames colour to theme" }]);
    expect(outcome.plan?.writes.size).toBe(0);
    expect(await json(join(roots.workspace, "evolution/settings.json"))).toEqual({ colour: "dark" });
    expect(await json(join(roots.workspace, "evolution/bad.json"))).toEqual({ theme: 3 });
    expect((await readJournal(roots.history)).episodes).toEqual([]);
});

test("a stored file whose conversion fails is put in front of the owner, whatever file it is, and the others are not", async () => {
    const roots = await volumes();
    const failing = retype(
        "theme",
        (value): value is number => typeof value === "number",
        () => {
            throw new Error("no such theme");
        },
        "converts numbered themes",
    );
    // A daemon-written record nobody hand-edits, a ledger of entries on the daemon's own volume, and a healthy file.
    await put(join(roots.workspace, "evolution/bad.json"), { theme: 3 });
    await put(join(roots.history, "evolution/runs.json"), [{ theme: "dark" }, { theme: 4 }]);
    await put(join(roots.workspace, "evolution/settings.json"), { colour: "dark" });
    await convergeState({
        roots,
        version: "1.400.0",
        logger,
        mayWrite: true,
        documents: [
            defineDocument({ path: "evolution/bad.json", schema: Settings, history: [failing] }),
            defineDocument({ root: "history", path: "evolution/runs.json", portability: "identity", schema: Settings, granularity: "entries", history: [failing] }),
            settingsAt([colour]),
        ],
        steps: [],
    });
    const fix = "Roll the sandbox back to the version before, or update it once a newer version is out: the file is probably fine, and it is this version's conversion that failed.";
    expect(manifestProblems(roots.workspace, roots.history)).toEqual([
        {
            path: "/history/evolution/runs.json",
            problems: [
                {
                    kind: "invalidEntry",
                    reason: "conversion-failed",
                    detail: 'intentic 1.400.0 could not convert an entry in it to its own shape when it started (conversion "converts numbered themes" failed: no such theme); that entry is skipped and kept as written',
                    fix,
                },
            ],
        },
        {
            path: "evolution/bad.json",
            problems: [
                {
                    kind: "unreadable",
                    reason: "conversion-failed",
                    detail: 'intentic 1.400.0 could not convert it to its own shape when it started (conversion "converts numbered themes" failed: no such theme)',
                    fix,
                },
            ],
        },
    ]);
});

test("a guest daemon, which converts nothing, reports nothing either", async () => {
    const roots = await volumes();
    const failing = retype("theme", (value): value is number => typeof value === "number", () => { throw new Error("no such theme"); }, "converts numbered themes");
    await put(join(roots.workspace, "evolution/bad.json"), { theme: 3 });
    await convergeState({ roots, version: "1.400.0", logger, mayWrite: false, documents: [defineDocument({ path: "evolution/bad.json", schema: Settings, history: [failing] })], steps: [] });
    expect(manifestProblems(roots.workspace, roots.history)).toEqual([]);
});

test("a structural step's writes and effect run under the same journal", async () => {
    const roots = await volumes();
    const effects: string[] = [];
    const split: StructuralStep = {
        id: "evolution-split",
        describe: "splits runs out of the manifest",
        plan: async ({ read }) => {
            const manifest = join(roots.workspace, "evolution/manifest.json");
            const text = await read(manifest);
            const parsed = text === undefined ? undefined : (JSON.parse(text) as { runs?: unknown });
            if (parsed?.runs === undefined) {
                return undefined;
            }
            return {
                changes: ["moves runs into their own ledger"],
                writes: new Map([
                    [manifest, `${JSON.stringify({})}\n`],
                    [join(roots.workspace, "evolution/runs.json"), `${JSON.stringify(parsed.runs)}\n`],
                ]),
                effect: () => {
                    effects.push("ran");
                    return Promise.resolve();
                },
            };
        },
    };
    await put(join(roots.workspace, "evolution/manifest.json"), { runs: [1, 2] });
    const outcome = await convergeState({ roots, version: "1.400.0", logger, mayWrite: true, documents: [], steps: [split] });
    expect(outcome.plan?.steps).toEqual([{ document: "evolution-split", change: "moves runs into their own ledger" }]);
    expect(await json(join(roots.workspace, "evolution/runs.json"))).toEqual([1, 2]);
    expect(effects).toEqual(["ran"]);
    const [episode] = (await readJournal(roots.history)).episodes;
    expect(episode?.entries.map(({ preImage }) => preImage === null)).toEqual([false, true]);
});

test("a guest daemon converts nothing and writes nothing", async () => {
    const roots = await volumes();
    const path = join(roots.workspace, "evolution/settings.json");
    await put(path, { colour: "dark" });
    const outcome = await convergeState({ roots, version: "1.400.0", logger, mayWrite: false, documents: [settingsAt([colour])], steps: [] });
    expect(outcome.plan).toBeUndefined();
    expect(await json(path)).toEqual({ colour: "dark" });
});

test("planning alone writes nothing, so the pre-flight can run it over read-only mounts", async () => {
    const roots = await volumes();
    const path = join(roots.workspace, "evolution/settings.json");
    await put(path, { colour: "dark" });
    const plan = await planState({ roots, documents: [settingsAt([colour])], steps: [renameIn("colour", "evolution/settings.json", "colour", "theme")] });
    expect([...plan.writes.keys()]).toEqual([path]);
    expect(await json(path)).toEqual({ colour: "dark" });
    expect(await readdir(roots.history)).toEqual([]);
});

test("a layout step's rename and a content step's write inside the renamed tree both come back on a rollback", async () => {
    const roots = await volumes();
    const layout: StructuralStep = {
        id: "evolution-layout",
        describe: "moves the flat tree into its group",
        phase: "layout",
        plan: async ({ list }) => {
            const old = join(roots.workspace, "flat");
            if ((await list(old)).length === 0) {
                return undefined;
            }
            return { changes: ["moves flat into grouped"], writes: new Map(), renames: new Map([[old, join(roots.workspace, "grouped")]]) };
        },
    };
    const inside = renameIn("grouped-colour", "grouped/settings.json", "colour", "theme");
    await put(join(roots.workspace, "flat/settings.json"), { colour: "dark" });
    await writeFile(join(roots.workspace, "flat/asset.bin"), Buffer.from([0, 255, 1]));

    await convergeState({ roots, version: "1.401.0", logger, mayWrite: true, documents: [], steps: [layout, inside] });
    expect(await json(join(roots.workspace, "grouped/settings.json"))).toEqual({ theme: "dark" });
    expect([...(await readFile(join(roots.workspace, "grouped/asset.bin")))]).toEqual([0, 255, 1]);
    await expect(readdir(join(roots.workspace, "flat"))).rejects.toThrow("ENOENT");
    clearNewestRun();

    // A build that knows neither step finds the episode open and undoes it, newest first.
    await convergeState({ roots, version: "1.400.0", logger, mayWrite: true, documents: [], steps: [] });
    expect(await json(join(roots.workspace, "flat/settings.json"))).toEqual({ colour: "dark" });
    expect([...(await readFile(join(roots.workspace, "flat/asset.bin")))]).toEqual([0, 255, 1]);
    await expect(readdir(join(roots.workspace, "grouped"))).rejects.toThrow("ENOENT");
});
