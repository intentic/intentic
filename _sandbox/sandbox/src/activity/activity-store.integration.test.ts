import { mkdtempSync } from "node:fs";
import { appendFile, link, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "@intentic/testing/bun";
import { subscribeRuntimeChanges } from "../system/runtime-watch.js";
import { fileActivityStore } from "./activity-store.js";

const storePath = (): string => join(mkdtempSync(join(tmpdir(), "activity-")), "activity.jsonl");

test("append fills id and at; list returns newest first with provider, before, and limit applied", async () => {
    const path = storePath();
    const store = fileActivityStore(path);
    await store.append({ provider: "discord", direction: "in", type: "message.received", content: "first" });
    await store.append({ provider: "discord", direction: "out", type: "message.send", content: "second" });
    await store.append({ direction: "system", type: "automation.run" });

    const all = await store.list({ limit: 10 });
    expect(all).toHaveLength(3);
    expect(all.map(({ type }) => type)).toEqual(["automation.run", "message.send", "message.received"]);
    expect(all[0]?.id).not.toBe("");
    expect(all[0]?.at).toBeGreaterThan(0);

    const discordOnly = await store.list({ provider: "discord", limit: 10 });
    expect(discordOnly.map(({ type }) => type)).toEqual(["message.send", "message.received"]);

    const paged = await store.list({ limit: 10, before: all[1]?.at });
    expect(paged.map(({ type }) => type)).toEqual(["message.received"]);

    expect(await store.list({ limit: 1 })).toHaveLength(1);
});

test("a corrupt line is skipped, never the log", async () => {
    const path = storePath();
    const store = fileActivityStore(path);
    await store.append({ provider: "discord", direction: "in", type: "message.received" });
    await appendFile(path, "{torn line\n");
    await store.append({ provider: "discord", direction: "out", type: "message.send" });
    expect((await store.list({ limit: 10 })).map(({ type }) => type)).toEqual(["message.send", "message.received"]);
});

test("passing the byte cap prunes to the newest lines", async () => {
    const path = storePath();
    // Pre-seed past 5MB directly (sequential appends would prune on every write past the cap).
    const filler = "x".repeat(2_500);
    const lines = Array.from({ length: 2_100 }, (_, i) =>
        JSON.stringify({ id: `seed-${i}`, at: i + 1, provider: "discord", direction: "in", type: "message.received", content: filler }),
    );
    await writeFile(path, `${lines.join("\n")}\n`);
    // A second name for the log as it was: a prune that rewrote it in place would show through this link too.
    await link(path, `${path}.before`);

    const store = fileActivityStore(path);
    await store.append({ provider: "discord", direction: "out", type: "message.send" });

    const kept = (await readFile(path, "utf8")).split("\n").filter((line) => line !== "");
    expect(kept).toHaveLength(2_000);
    // Newest survive: the fresh append plus the tail of the seeds; the oldest seeds are gone.
    expect(kept.at(-1)).toContain("message.send");
    expect(kept[0]).toContain("seed-101");
    // Replaced whole by a rename, so a crash mid-prune leaves the old trail intact rather than a truncated one: the
    // seeds and the append that tipped it over the cap, which went to the old file before the prune.
    expect((await readFile(`${path}.before`, "utf8")).split("\n").filter((line) => line !== "")).toHaveLength(2_101);
});

test("an append announces itself on the runtime feed, so an open feed re-reads without a clock", async () => {
    const frames: string[][] = [];
    const unsubscribe = subscribeRuntimeChanges((domains) => frames.push(domains));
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
