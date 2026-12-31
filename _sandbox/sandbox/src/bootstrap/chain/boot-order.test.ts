import { BOOT_AREAS, type BootArea } from "@intentic/sandbox-contract/protocol/boot-areas";
import { areaWaits } from "../../system/boot/boot-areas.js";
import { BOOT_STEPS } from "../boot-chain.js";
import { type OrderedStep, runInOrder } from "./boot-order.js";

// A run whose steps end only when told to, noting each start and end.
const heldRun = () => {
    const said: string[] = [];
    const ends = new Map<string, { readonly done: () => void; readonly fail: (error: Error) => void }>();
    const run = ({ key }: OrderedStep): Promise<void> => {
        said.push(`${key} starts`);
        return new Promise<void>((resolve, reject) => {
            ends.set(key, { done: resolve, fail: reject });
        }).finally(() => said.push(`${key} ends`));
    };
    const settle = async (): Promise<void> => {
        for (let turn = 0; turn < 20; turn += 1) {
            await Promise.resolve();
        }
    };
    const end = async (key: string, error?: Error): Promise<void> => {
        const held = ends.get(key);
        if (held === undefined) {
            throw new Error(`${key} has not started`);
        }
        if (error === undefined) {
            held.done();
        } else {
            held.fail(error);
        }
        await settle();
    };
    return { said, run, settle, end };
};

test("steps with nothing to wait for run together, and one waits for each step it names", async () => {
    const { said, run, settle, end } = heldRun();
    const over = runInOrder(
        [
            { key: "a", after: [] },
            { key: "b", after: [] },
            { key: "c", after: ["a", "b"] },
        ],
        run,
    );
    await settle();
    expect(said).toEqual(["a starts", "b starts"]);
    await end("b");
    expect(said).not.toContain("c starts");
    await end("a");
    expect(said.at(-1)).toBe("c starts");
    await end("c");
    await over;
});

test("a step that names nothing waits for every step above it", async () => {
    const { said, run, settle, end } = heldRun();
    const over = runInOrder([{ key: "a", after: [] }, { key: "b", after: [] }, { key: "c" }], run);
    await settle();
    await end("a");
    expect(said).not.toContain("c starts");
    await end("b");
    expect(said).toContain("c starts");
    await end("c");
    await over;
});

test("a step that rejects stops the boot: nothing starts after it, and what is under way ends first", async () => {
    const { said, run, settle, end } = heldRun();
    let thrown: unknown;
    const over = runInOrder(
        [
            { key: "a", after: [] },
            { key: "b", after: [] },
            { key: "c", after: ["a"] },
            { key: "d", after: ["b"] },
        ],
        run,
    ).catch((error: unknown) => {
        thrown = error;
    });
    await settle();
    await end("a", new Error("no disk"));
    expect(thrown).toBeUndefined();
    await end("b");
    await over;
    expect(thrown).toEqual(new Error("no disk"));
    expect(said).toEqual(["a starts", "b starts", "a ends", "b ends"]);
});

test("a step that waits for one not above it is refused before anything runs", async () => {
    const { said, run } = heldRun();
    await expect(runInOrder([{ key: "a", after: [] }, { key: "b", after: ["c"] }, { key: "c" }], run)).rejects.toThrow("boot step 'b' waits for 'c'");
    expect(said).toEqual([]);
});

// Everything a step waits for, directly or through another.
const waitsOf = (key: string): ReadonlySet<string> => {
    const at = BOOT_STEPS.findIndex((step) => step.key === key);
    const direct = BOOT_STEPS[at]?.after ?? BOOT_STEPS.slice(0, at).map((step) => step.key);
    return new Set(direct.flatMap((name) => [name, ...waitsOf(name)]));
};

// The orders whose loss is a leaked credential or a lost conversation, held whatever else comes to overlap.
test.each([
    ["vaultSecrets", "deploySecrets", "the masking check would miss the values it copies"],
    ["vaultSecrets", "sshKeys", "both move credentials out of the agent's reach, before anything reads them"],
    ["rootRepo", "vaultSecrets", "a secret still in the tracked settings file would be committed"],
    ["baseline", "vaultSecrets", "a secret still in the tracked settings file would be committed"],
    ["pendingVersions", "vaultSecrets", "a secret still in the tracked settings file would be committed"],
    ["agentsRegistry", "staleSessions", "a kept job is taken back once the conversations load"],
    ["agentsRegistry", "repoGitDirs", "a worktree would be read through a git dir about to move"],
    ["pendingVersions", "agentsRegistry", "the lands owed are read off the loaded conversations"],
])("%s waits for %s: otherwise %s", (step, earlier) => {
    expect(waitsOf(step)).toContain(earlier);
});

// THE AREA TABLE, held as it is meant: what each area waits for on a boot with nothing to seed. A step that moves in or
// out of a line here changes what a stuck one holds.
const waits = areaWaits(BOOT_STEPS.map(({ key, label, after, opens }) => ({ key, label, opens, skipped: key === "definitionSeed", ...(after === undefined ? {} : { after }) })));
const REPOS = ["sshAgent", "sshHosts", "sshKeys", "deploySecrets", "vaultSecrets", "staleSessions", "rootRepo", "lostGitDirs", "projectRepo", "repoGitDirs"];
const TURNS = [
    ...REPOS,
    "appHomes",
    "claudeState",
    "referenceShelf",
    "definitionSeed",
    "agentsRegistry",
    "pendingVersions",
    "skills",
    "projectNote",
    "baseline",
    "agentToken",
    "scratch",
    "leftWork",
];
test.each<[BootArea, readonly string[]]>([
    ["files", ["referenceShelf"]],
    ["terminals", ["sshAgent", "claudeState", "sshHosts", "sshKeys", "staleSessions", "agentToken"]],
    ["settings", ["sshHosts", "sshKeys", "deploySecrets", "vaultSecrets"]],
    ["extensions", [...REPOS, "appHomes", "agentToken"]],
    ["agents", TURNS],
    ["automations", TURNS],
])("%s waits for its own steps", (area, steps) => {
    expect([...(waits.get(area) ?? [])].toSorted()).toEqual(steps.toSorted());
});

test("a sandbox being filled from a definition holds every area until it is", () => {
    const seeding = areaWaits(BOOT_STEPS.map(({ key, label, after, opens }) => ({ key, label, opens, ...(after === undefined ? {} : { after }) })));
    expect(BOOT_AREAS.filter((area) => seeding.get(area)?.has("definitionSeed") !== true)).toEqual([]);
});

// Every step that puts a repository or a store out of its place for a while: given up on, it may be at it still.
test.each(["appHomes", "claudeState", "vaultSecrets", "staleSessions", "rootRepo", "lostGitDirs", "projectRepo", "repoGitDirs", "definitionSeed", "pendingVersions", "baseline"])(
    "%s is never overtaken while it runs",
    (key) => {
        expect(BOOT_STEPS.find((step) => step.key === key)?.keepsClosed).toEqual(expect.any(String));
    },
);
