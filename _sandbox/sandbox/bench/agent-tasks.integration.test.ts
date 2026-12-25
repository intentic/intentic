import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ARC_CACHE, countWord, stripComments, taskFor } from "./agent-tasks.js";

// The bench's grading must be right, since a wrong scorer turns every printed number into a lie; nothing here spawns an
// agent or touches the network (ARC is served from its on-disk cache).

test("the comment scanner keeps strings and drops comments: the distinction the sweep task is built on", () => {
    expect(stripComments(`const a = 1; // sessionId here\n`)).toBe(`const a = 1; \n`);
    expect(stripComments(`/* sessionId */ const a = 1;`)).toBe(` const a = 1;`);
    // URL text, a template literal, and an escaped quote: three shapes a naive regex would break on.
    expect(stripComments(`const url = "http://x/sessionId";`)).toBe(`const url = "http://x/sessionId";`);
    expect(stripComments("const t = `a /* sessionId */ b`;")).toBe("const t = `a /* sessionId */ b`;");
    expect(stripComments(`const s = "he said \\"// sessionId\\"";`)).toBe(`const s = "he said \\"// sessionId\\"";`);
    // An unterminated block comment swallows the rest, matching what a compiler does.
    expect(stripComments(`const a = 1; /* sessionId`)).toBe(`const a = 1; `);
});

test("counting is whole-word and case-sensitive", () => {
    expect(countWord(`sessionId sessionId`, `sessionId`)).toBe(2);
    expect(countWord(`sessionIds mySessionId SessionId`, `sessionId`)).toBe(0);
    expect(countWord(`request.sessionId ?? sessionId`, `sessionId`)).toBe(2);
    expect(countWord(``, `sessionId`)).toBe(0);
});

test("arc hides the expected grid from the workspace and grades an exact match", async () => {
    // Served from the cache fetchArcTask checks first, so this never reaches the network.
    const id = `benchtest0`;
    await mkdir(ARC_CACHE, { recursive: true });
    await writeFile(
        join(ARC_CACHE, `${id}.json`),
        JSON.stringify({
            train: [{ input: [[1, 0]], output: [[0, 1]] }],
            test: [{ input: [[2, 0]], output: [[0, 2]] }],
        }),
    );
    const dir = await mkdtemp(join(tmpdir(), "agent-bench-test-"));
    try {
        const prepared = await taskFor(`arc:${id}`).prepare(dir);
        const fixture = JSON.parse(await readFile(join(dir, `task.json`), `utf8`)) as { test: { output?: unknown }[] };
        expect(fixture.test[0]?.output).toBeUndefined();
        expect(prepared.prompt).toContain(`answer.json`);

        await writeFile(join(dir, `answer.json`), JSON.stringify({ output: [[0, 2]] }));
        expect(await prepared.grade()).toMatchObject({ solved: true, score: 1 });

        // One wrong cell: half credit, not zero.
        await writeFile(join(dir, `answer.json`), JSON.stringify({ output: [[0, 9]] }));
        expect(await prepared.grade()).toMatchObject({ solved: false, score: 0.5 });

        // Wrong shape has no cell-wise correspondence at all.
        await writeFile(join(dir, `answer.json`), JSON.stringify({ output: [[0], [2]] }));
        expect(await prepared.grade()).toMatchObject({ solved: false, score: 0 });
    } finally {
        await rm(dir, { recursive: true, force: true });
        await rm(join(ARC_CACHE, `${id}.json`), { force: true });
    }
});
