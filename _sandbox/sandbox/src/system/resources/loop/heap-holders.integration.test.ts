import { mkdtempSync, readFileSync } from "node:fs";
import type { HeapProfiler } from "node:inspector";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "@intentic/testing/bun";
import { HEAP_HOLDERS_FILE, type HeapSampler, holdersOf, startHeapHolders } from "./heap-holders.js";

type Node = HeapProfiler.SamplingHeapProfileNode;

const node = (functionName: string, url: string, selfSize: number, children: Node[] = []): Node => ({
    callFrame: { functionName, url, scriptId: "1", lineNumber: 9, columnNumber: 0 },
    selfSize,
    children,
});

const root = (...children: Node[]): Node => node("(root)", "", 0, children);

const CHANGES = "file:///opt/sandbox/dist/git/changes/changes.js";

describe("what the heap holds", () => {
    test("adds up each stack's live bytes, largest first, nearest frame first, without the install's own paths", () => {
        const split = (bytes: number) => node("toString", "node:buffer", bytes);
        const { sampledBytes, holders } = holdersOf(
            root(
                node("readChanges", CHANGES, 0, [split(300), split(200)]),
                node("", "file:///opt/sandbox/node_modules/.pnpm/zod@4/node_modules/zod/v4/core.js", 700),
            ),
        );
        expect(sampledBytes).toBe(1_200);
        expect(holders).toEqual([
            { bytes: 700, stack: ["(anonymous) zod/v4/core.js:10"] },
            { bytes: 500, stack: ["toString node:buffer:10", "readChanges dist/git/changes/changes.js:10"] },
        ]);
    });

    test("keeps the eight frames nearest an allocation and the forty largest stacks", () => {
        const deep = Array.from({ length: 12 }).reduce<Node>((inner, _, depth) => node(`f${depth}`, CHANGES, 0, [inner]), node("leaf", CHANGES, 5));
        expect(holdersOf(root(deep)).holders[0]?.stack.map((frame) => frame.split(" ")[0])).toEqual(["leaf", "f0", "f1", "f2", "f3", "f4", "f5", "f6"]);
        const many = holdersOf(root(...Array.from({ length: 60 }, (_, at) => node(`g${at}`, CHANGES, at + 1))));
        expect(many.holders).toHaveLength(40);
        expect(many.holders[0]?.bytes).toBe(60);
        expect(many.sampledBytes).toBe(1_830);
    });

    test("writes a line each interval until it is stopped, and says when it cannot start", async () => {
        const historyRoot = mkdtempSync(join(tmpdir(), "heap-holders-"));
        const warned: string[] = [];
        const logger = { warn: (_: unknown, message?: string) => void warned.push(message ?? "") };
        let ended = 0;
        const sampler: HeapSampler = { start: async () => undefined, read: async () => root(node("keep", CHANGES, 42)), stop: () => void (ended += 1) };
        const running = startHeapHolders(logger, historyRoot, { sampler, everyMs: 10 });
        const lines = await waitFor(() => {
            const read = readFileSync(join(historyRoot, "logs", HEAP_HOLDERS_FILE), "utf8").trim().split("\n");
            expect(read.length).toBeGreaterThan(1);
            return read;
        });
        running.stop();
        expect(ended).toBe(1);
        expect(JSON.parse(lines[0] ?? "")).toMatchObject({ sampledBytes: 42, holders: [{ bytes: 42, stack: ["keep dist/git/changes/changes.js:10"] }] });
        startHeapHolders(logger, historyRoot, { sampler: { ...sampler, start: () => Promise.reject(new Error("no inspector")) } });
        await waitFor(() => expect(warned).toEqual([expect.stringContaining("could not start")]));
    });
});
