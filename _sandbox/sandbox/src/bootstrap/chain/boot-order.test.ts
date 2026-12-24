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

// What the chain's comments say must hold, whatever else comes to overlap: each names what would go wrong otherwise.
test.each([
    ["sshKeys", "sshHosts", "the keys an older build left are read through the link"],
    ["vaultSecrets", "deploySecrets", "the masking check would miss the values it copies"],
    ["vaultSecrets", "sshKeys", "both move credentials out of the agent's reach, before anything reads them"],
    ["rootRepo", "vaultSecrets", "a secret still in the tracked settings file would be committed"],
    ["baseline", "vaultSecrets", "a secret still in the tracked settings file would be committed"],
    ["pendingVersions", "vaultSecrets", "a secret still in the tracked settings file would be committed"],
    ["rootRepo", "staleSessions", "the sweep ends what an earlier daemon left, not what this one starts"],
    ["repoGitDirs", "staleSessions", "the sweep ends what an earlier daemon left, not what this one starts"],
    ["definitionSeed", "staleSessions", "the sweep ends what an earlier daemon left, not what this one starts"],
    ["agentsRegistry", "staleSessions", "a kept job is taken back once the conversations load"],
    ["projectRepo", "rootRepo", "its excludes are written into the root repository"],
    ["projectRepo", "lostGitDirs", "its git would run through a pointer that leads nowhere"],
    ["repoGitDirs", "lostGitDirs", "every repository's config is written through its git dir"],
    ["repoGitDirs", "projectRepo", "the project folder's git dir is converged with the others"],
    ["agentsRegistry", "repoGitDirs", "a worktree would be read through a git dir about to move"],
    ["pendingVersions", "agentsRegistry", "the lands owed are read off the loaded conversations"],
    ["skills", "rootRepo", "both converge the same links and excludes"],
    ["skills", "definitionSeed", "the seed's settings name the skills switched on"],
    ["baseline", "skills", "a fresh root's first commit holds them"],
    ["baseline", "projectNote", "a fresh root's first commit holds it"],
    ["baseline", "rootRepo", "it commits the repository rootRepo made"],
])("%s waits for %s: otherwise %s", (step, earlier) => {
    expect(waitsOf(step)).toContain(earlier);
});

test("the seed and the baseline wait for every step above them", () => {
    for (const key of ["definitionSeed", "baseline"]) {
        const above = BOOT_STEPS.slice(
            0,
            BOOT_STEPS.findIndex((step) => step.key === key),
        ).map((step) => step.key);
        expect([...waitsOf(key)].toSorted()).toEqual(above.toSorted());
    }
});
