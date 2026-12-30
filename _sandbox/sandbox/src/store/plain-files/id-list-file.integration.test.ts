import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { rename } from "../evolution/conversions.js";
import { defineDocument } from "../evolution/documents.js";
import { idListFile } from "./id-list-file.js";
import { revisionOf, StaleRevision } from "../record-revision.js";
const listAt = async (content: unknown): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "intentic-id-list-"));
    await mkdir(dir, { recursive: true });
    const path = join(dir, "list.json");
    await writeFile(path, JSON.stringify(content));
    return path;
};

const Card = z.object({ id: z.string(), name: z.string() });

test("an upsert keeps the replaced entry's place and its keys this build does not know, and leaves unreadable entries alone", async () => {
    const path = await listAt([
        { id: "a", name: "Ada", accounts: ["gh"] },
        { id: "b", name: 7 },
    ]);
    const store = idListFile(path, Card);
    expect(await store.list()).toEqual([{ id: "a", name: "Ada" }]);
    await store.upsert({ id: "a", name: "Ada L." });
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual([
        { id: "a", name: "Ada L.", accounts: ["gh"] },
        { id: "b", name: 7 },
    ]);
});

test("a file never written holds what it starts with, which its first write keeps and a removal ends", async () => {
    const starts = [{ id: "a", name: "Ada" }];
    const at = async () => join(dirname(await listAt([])), "never-written.json");
    const added = idListFile(await at(), Card, undefined, undefined, starts);
    expect(await added.list()).toEqual(starts);
    await added.upsert({ id: "b", name: "Bo" });
    expect(await added.list()).toEqual([...starts, { id: "b", name: "Bo" }]);

    const removed = idListFile(await at(), Card, undefined, undefined, starts);
    expect(await removed.remove("a")).toBe(true);
    expect(await removed.list()).toEqual([]);
});

test("the document's conversions run per entry before validation", async () => {
    const path = await listAt([{ id: "a", title: "Ada" }]);
    const document = defineDocument({ path: "evolution/cards.json", schema: Card, granularity: "entries", history: [rename("title", "name")] });
    expect(await idListFile(path, Card, undefined, document).list()).toEqual([{ id: "a", name: "Ada" }]);
});

// The refusal a write met when it was refused as made from a revision since moved; none when it was written.
const refusalOf = (write: Promise<string>): Promise<StaleRevision<unknown> | undefined> =>
    write.then(
        () => undefined,
        (error: unknown) => {
            if (error instanceof StaleRevision) {
                return error;
            }
            throw error;
        },
    );

describe("a write checked against the revision it was made from", () => {
    test("goes through while the entry is still at it, and answers the revision a read then gives", async () => {
        const store = idListFile(await listAt([{ id: "a", name: "Ada" }]), Card);
        const read = revisionOf((await store.get("a")) ?? {});
        const written = await store.upsertAt({ id: "a", name: "Ada L." }, read);
        expect(written).toBe(revisionOf((await store.get("a")) ?? {}));
        expect(written).not.toBe(read);
        expect(await store.list()).toEqual([{ id: "a", name: "Ada L." }]);
    });

    test("is refused with the entry as it stands once a hand edit moved or removed it, and writes nothing", async () => {
        const path = await listAt([{ id: "a", name: "Ada" }]);
        const store = idListFile(path, Card);
        const read = revisionOf((await store.get("a")) ?? {});
        await writeFile(path, JSON.stringify([{ id: "a", name: "Ada Lovelace" }]));
        const refused = await refusalOf(store.upsertAt({ id: "a", name: "Ada L." }, read));
        expect(refused).toBeInstanceOf(StaleRevision);
        expect(refused?.current).toEqual({ id: "a", name: "Ada Lovelace" });
        expect(JSON.parse(await readFile(path, "utf8"))).toEqual([{ id: "a", name: "Ada Lovelace" }]);
        // Nor is it written back into being once the entry was removed.
        await store.remove("a");
        expect((await refusalOf(store.upsertAt({ id: "a", name: "Ada L." }, read)))?.current).toBeUndefined();
        expect(await store.list()).toEqual([]);
    });

    test("one revision for one entry, whatever order its keys were written in", () => {
        expect(revisionOf({ id: "a", name: "Ada", tags: [{ b: 1, a: 2 }] })).toBe(revisionOf({ tags: [{ a: 2, b: 1 }], name: "Ada", id: "a" }));
        expect(revisionOf({ id: "a", name: undefined })).toBe(revisionOf({ id: "a" }));
        expect(revisionOf({ id: "a", name: "Ada" })).not.toBe(revisionOf({ id: "a", name: "Ada L." }));
    });
});
