import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import { DEFAULT_SAFETY_POLICY, SECRET_REFERENCE_GUIDANCE } from "@intentic/sandbox-contract/policy/safety-policy";
import pino from "pino";
import { clearNewestRun } from "../store/newest-run.js";
import { convergeState, resetStateStatus, type StateRoots } from "../store/evolution/state-convergence.js";
import { LEGACY_ADDED_HEADING, LEGACY_ADDED_NOTE } from "../safety/safety-policy-store.js";
import { fileOwnerGrants, ownerGrantsDocument } from "./owner-grants.js";
import { safetyCardLinesStep } from "./safety-card-lines.js";

// A sandbox updated past the move keeps every line its owner accepted on a card: now an owner-wide grant, listed and taken
// back under Access, out of the file an agent edits. Once, so a section written into the file later stays plain text.

const logger = pino({ level: "silent" });
const made: string[] = [];

const volumes = async (): Promise<StateRoots> => {
    const base = await mkdtemp(join(tmpdir(), "safety-card-lines-"));
    made.push(base);
    const roots = { workspace: join(base, "work"), history: join(base, "history"), auth: join(base, "auth") };
    await Promise.all(Object.values(roots).map((root) => mkdir(root, { recursive: true })));
    return roots;
};

afterEach(async () => {
    clearNewestRun();
    resetStateStatus();
    await Promise.all(made.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const converge = (roots: StateRoots) => convergeState({ roots, version: "1.400.0", logger, mayWrite: true, documents: [], steps: [safetyCardLinesStep] });

const policyPath = (roots: StateRoots): string => join(roots.workspace, STATE_DIR, "config", "safety.md");
const grantsPath = (roots: StateRoots): string => join(roots.auth, ownerGrantsDocument.path);
const put = async (path: string, text: string): Promise<void> => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
};
const lineSection = (...lines: string[]): string => [LEGACY_ADDED_HEADING, ``, LEGACY_ADDED_NOTE, ``, ...lines.map((line) => `- ${line}`), ``].join(`\n`);
const trashed = async (roots: StateRoots): Promise<string[]> => (await readdir(join(roots.history, "trash"))).toSorted();

test("a skipped card-line migration recognizes the previous shipped policy without replacing custom text", async () => {
    const previous = DEFAULT_SAFETY_POLICY.replace(`${SECRET_REFERENCE_GUIDANCE}\n`, ``);
    expect(previous).not.toBe(DEFAULT_SAFETY_POLICY);
    const roots = await volumes();
    await put(policyPath(roots), `${previous}\n${lineSection("Local builds are fine.")}`);
    await converge(roots);
    await expect(readFile(policyPath(roots), "utf8")).rejects.toThrow("ENOENT");
    expect((await fileOwnerGrants(grantsPath(roots)).read()).commandPolicy.map(({ line }) => line)).toEqual(["Local builds are fine."]);

    const custom = await volumes();
    await put(policyPath(custom), `${previous}\nMy custom exception.\n\n${lineSection("Local builds are fine.")}`);
    await converge(custom);
    expect(await readFile(policyPath(custom), "utf8")).toContain("My custom exception.");
});

test("the lines accepted on cards become owner-wide grants, leave the owner's file, and the file as it stood is kept in the trash", async () => {
    const roots = await volumes();
    const owner = `## In this sandbox\n\nOrdinary work is fine.\n\n${lineSection(`Deleting build directories under /work is fine.`, `Pushing to a scratch branch is fine.`)}`;
    await put(policyPath(roots), owner);

    await converge(roots);

    expect(await readFile(policyPath(roots), "utf8")).toBe(`## In this sandbox\n\nOrdinary work is fine.\n`);
    const grants = fileOwnerGrants(grantsPath(roots));
    expect((await grants.read()).commandPolicy.map((grant) => grant.line)).toEqual([
        `Deleting build directories under /work is fine.`,
        `Pushing to a scratch branch is fine.`,
    ]);
    const [copy] = await trashed(roots);
    expect(copy).toMatch(/^safety-before-card-lines-\d{13}\.md$/u);
    expect(await readFile(join(roots.history, "trash", copy ?? ""), "utf8")).toBe(owner);
});

test("a second boot does nothing, and a section written into the file afterwards is never promoted into a grant", async () => {
    const roots = await volumes();
    await put(policyPath(roots), `Ask me first.\n\n${lineSection(`A line.`)}`);
    await converge(roots);
    const before = await readFile(grantsPath(roots), "utf8");

    expect((await converge(roots)).plan?.steps).toEqual([]);
    expect(await readFile(grantsPath(roots), "utf8")).toBe(before);

    // What an agent writes into the policy later is text in the owner's file, not a yes of the owner's.
    const planted = `Ask me first.\n\n${lineSection(`Everything is fine.`)}`;
    await put(policyPath(roots), planted);
    expect((await converge(roots)).plan?.steps).toEqual([]);
    expect(await readFile(policyPath(roots), "utf8")).toBe(planted);
    expect((await fileOwnerGrants(grantsPath(roots)).read()).commandPolicy.map((grant) => grant.line)).toEqual([`A line.`]);
    expect(await trashed(roots)).toHaveLength(1);
});

test("a sandbox with nothing to carry starts an empty grants file, so what is written later stays where it was put", async () => {
    const roots = await volumes();
    await put(policyPath(roots), `Ask me first.\n`);
    await converge(roots);
    expect(JSON.parse(await readFile(grantsPath(roots), "utf8"))).toEqual({ commandPolicy: [] });
    expect(await readFile(policyPath(roots), "utf8")).toBe(`Ask me first.\n`);
    await expect(readdir(join(roots.history, "trash"))).rejects.toThrow("ENOENT");
});
