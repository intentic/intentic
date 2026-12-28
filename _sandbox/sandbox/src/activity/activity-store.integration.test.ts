import { mkdtempSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "@intentic/testing/bun";
import { subscribeRuntimeChanges } from "../system/runtime-watch.js";
import { fileActivityStore } from "./activity-store.js";

const storePath = (): string => join(mkdtempSync(join(tmpdir(), "activity-")), "activity.jsonl");

test("a list is newest first, narrowed by provider, an exclusive before and a limit", async () => {
    const store = fileActivityStore(storePath());
    await store.append({ provider: "discord", direction: "in", type: "message.received" });
    await store.append({ provider: "discord", direction: "out", type: "message.send" });
    await store.append({ direction: "system", type: "automation.run" });

    const all = await store.list({ limit: 10 });
    const typesOf = async (query: Parameters<typeof store.list>[0]) => (await store.list(query)).map(({ type }) => type);
    expect(all.map(({ type }) => type)).toEqual(["automation.run", "message.send", "message.received"]);
    expect(await typesOf({ provider: "discord", limit: 10 })).toEqual(["message.send", "message.received"]);
    // Appends of one millisecond still page apart.
    expect(await typesOf({ limit: 10, before: all[1]?.at })).toEqual(["message.received"]);
    expect(await typesOf({ limit: 1 })).toEqual(["automation.run"]);
});

test("past its byte cap the log keeps the newest entries, the same ones in the feed as on disk", async () => {
    const path = storePath();
    const filler = "x".repeat(2_500);
    const seeded = Array.from({ length: 2_100 }, (_, i) => JSON.stringify({ id: `seed-${i}`, at: i + 1, direction: "in", type: "message.received", content: filler }));
    await writeFile(path, `${seeded.join("\n")}\n`);
    const store = fileActivityStore(path);
    await store.append({ direction: "out", type: "message.send" });

    const kept = await store.list({ limit: 5_000 });
    expect(kept).toHaveLength(2_000);
    expect([kept[0]?.type, kept.at(-1)?.id]).toEqual(["message.send", "seed-101"]);
    expect(await fileActivityStore(path).list({ limit: 5_000 })).toEqual(kept);
});

test("an append announces itself on the runtime feed, so an open feed re-reads without a clock", async () => {
    const frames: string[][] = [];
    const unsubscribe = subscribeRuntimeChanges(async () => "", (domains) => frames.push(domains));
    try {
        await fileActivityStore(storePath()).append({ direction: "system", type: "turn.started" });
        await waitFor(() => expect(frames).toEqual([["activity"]]));
    } finally {
        unsubscribe();
    }
});

test("a deleted conversation's entries stay without its words, on disk and in the feed, and the others are untouched", async () => {
    const path = storePath();
    const store = fileActivityStore(path);
    await store.append({ direction: "system", type: "turn.started", conversationId: "gone", actor: "ann@example.com", title: "Resign", content: "my resignation letter", extra: { attachments: ["letter.docx"] } });
    await store.append({ direction: "system", type: "turn.started", conversationId: "stays", title: "Budget", content: "the budget" });
    await store.append({ provider: "discord", direction: "in", type: "message.received", content: "hello" });

    const appending = store.append({ direction: "system", type: "turn.completed", conversationId: "stays" });
    await store.forget(["gone"]);
    await appending;

    const words = (events: Awaited<ReturnType<typeof store.list>>) => events.map(({ type, actor, title, content, extra }) => [type, actor, title, content, extra]);
    const expected = [
        ["turn.completed", undefined, undefined, undefined, undefined],
        ["message.received", undefined, undefined, "hello", undefined],
        ["turn.started", undefined, "Budget", "the budget", undefined],
        ["turn.started", "ann@example.com", undefined, undefined, undefined],
    ];
    expect(words(await store.list({ limit: 10 }))).toEqual(expected);
    expect(words(await fileActivityStore(path).list({ limit: 10 }))).toEqual(expected);
    expect(await readFile(path, "utf8")).not.toContain("resignation");
});

test("entries from before an instant are deleted, and a line this build cannot read is left for the build that wrote it", async () => {
    const path = storePath();
    const seeded = [10, 20, 30].map((at) => JSON.stringify({ id: `at-${at}`, at, direction: "system", type: "turn.started" }));
    await writeFile(path, `${seeded.join("\n")}\n{"at":"from a later build"}\n`);
    const store = fileActivityStore(path);

    expect(await store.expire(20)).toBe(1);
    expect(await store.expire(20)).toBe(0);

    expect((await store.list({ limit: 10 })).map(({ id }) => id)).toEqual(["at-30", "at-20"]);
    expect((await readFile(path, "utf8")).trim().split("\n")).toEqual([...seeded.slice(1), `{"at":"from a later build"}`]);
});
