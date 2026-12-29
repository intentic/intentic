import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { APP_MODULE_MAX_BYTES } from "@intentic/sandbox-contract/text/app-module";
import { readApp } from "@intentic/sandbox-contract/text/document-app";
import { type DocumentPart, DocumentPartSchema, readDocument } from "@intentic/sandbox-contract/text/typed-document";
import { z } from "zod";
import { fileRefusalOf } from "../../roles/role-scope.js";
import { PARTS_DESCRIPTION, showDocumentTool } from "./document-tools.js";
import type { PageToolsDeps } from "./page-tools.js";

// The tool as the agent calls it, without a model: what reaches the chat, what is filed, and what the agent is told back.

const DOT = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

type Handler = (args: Record<string, unknown>, extra: unknown) => Promise<{ content: { type: string; text?: string }[]; isError?: boolean }>;

describe("a document the agent shows", () => {
    let root: string;
    let pushed: AgentEvent[];
    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), "document-tools-"));
        pushed = [];
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    const show = (args: Record<string, unknown>, over: Partial<PageToolsDeps> = {}) =>
        (
            showDocumentTool({
                workspaceRoot: root,
                cwd: root,
                conversationId: "conv-1",
                push: (event) => pushed.push(event),
                cards: {
                    create: () => {
                        throw new Error("a document asks nothing");
                    },
                },
                signal: new AbortController().signal,
                mediaKey: `${root}-page-media.key`,
                ...over,
            }) as unknown as { handler: Handler }
        ).handler(args, {});
    const page = () => {
        const last = pushed.at(-1);
        if (last?.kind !== "page") {
            throw new Error("nothing was shown");
        }
        return { ...last.page, html: readFileSync(join(root, last.page.path), "utf8") };
    };

    // 2026-12-29: a file that was not a document was quoted back in the refusal, and one that was, shown.
    it("is not made from a file outside the folders of the turn's role", async () => {
        const refusal = fileRefusalOf({ cwd: root, fence: ["support"], sandbox: true }, "Read");
        mkdirSync(join(root, "support"));
        const parts = JSON.stringify({ parts: [{ kind: "text", markdown: "ours" }] });
        writeFileSync(join(root, "support/doc.json"), parts);
        writeFileSync(join(root, "doc.json"), parts);
        writeFileSync(join(root, "pay.md"), "the pay is 10");
        writeFileSync(join(root, "app.wasm"), "the module");
        const withheld = [{ path: "doc.json" }, { path: "pay.md" }, { parts: [{ kind: "text", markdown: "x" }], app: { module: "app.wasm" } }];
        for (const args of withheld) {
            const { isError, content } = await show({ title: "T", ...args }, { refusal });
            expect(isError).toBe(true);
            expect(content[0]?.text).toContain("This role works inside support");
            expect(content[0]?.text).not.toContain("the pay is");
        }
        expect(pushed).toEqual([]);
        expect((await show({ title: "T", path: "support/doc.json" }, { refusal })).isError).toBeUndefined();
    });

    it("is filed as its parts and as a plain copy of them, and redrawn in its place", async () => {
        const parts: DocumentPart[] = [
            { kind: "text", markdown: "Three **do not** match." },
            { kind: "stats", items: [{ label: "Settled", value: "$186,340" }] },
            {
                kind: "table",
                columns: [{ name: "Customer" }, { name: "Amount" }],
                rows: [
                    ["Northwind", 2180],
                    ["Lumen", null],
                ],
            },
        ];
        const result = await show({ title: "Payouts", parts });
        expect(result.isError).toBeUndefined();
        expect(page()).toMatchObject({ title: "Payouts", document: true });
        expect(readDocument(page().html)).toEqual({ parts });
        for (const said of ["<strong>do not</strong>", "$186,340", "Northwind", "2,180"]) {
            expect(page().html).toContain(said);
        }
        const { id } = page();
        expect(result.content[0]?.text).toContain(`replaces: "${id}"`);

        await show({ title: "Payouts", parts: parts.slice(0, 1), replaces: id });
        expect(page()).toMatchObject({ id, revision: 1, document: true });
    });

    it("says every part there is in its description, with all that part takes", () => {
        const lines = PARTS_DESCRIPTION.split("\n").join(" ").split("{kind:");
        const namesIn = (schema: unknown): string[] =>
            typeof schema !== "object" || schema === null
                ? []
                : Object.entries(schema).flatMap(([key, held]) =>
                      key === "properties" ? Object.entries(held as object).flatMap(([name, inner]) => [name, ...namesIn(inner)]) : namesIn(held),
                  );
        for (const { shape } of DocumentPartSchema.options) {
            const kind = shape.kind.value;
            const said = lines.find((line) => new RegExp(`^${kind}\\b`, "u").test(line)) ?? "";
            // One that holds others is said by its own names alone: theirs are theirs.
            const names = kind === "columns" || kind === "fold" ? Object.keys(shape) : namesIn(z.toJSONSchema(z.object(shape)));
            expect({ kind, missing: names.filter((name) => name !== "kind" && !new RegExp(`\\b${name}\\b`, "u").test(said)) }).toEqual({
                kind,
                missing: [],
            });
        }
    });

    it("lets no markup of its writer's through, in its words or in its Markdown", async () => {
        const parts: DocumentPart[] = [
            {
                kind: "text",
                markdown: "Hi <img src=x onerror=alert(1)>\n\n<script>alert(2)</script>\n\n[here](javascript:alert(3)) ![x](https://a.test/x.png)",
            },
            { kind: "notice", tone: "bad", text: "</script><script>alert(4)</script>" },
        ];
        await show({ title: "<b>T</b>", parts });
        const written = page().html.replace(/<script>if\(window\.parent.*?<\/script>/su, "");
        // The data block is the one script element left, and it holds no tag of its own.
        expect(written.match(/<script/gu)).toHaveLength(1);
        expect(written).not.toMatch(/<img|<b>T|href="javascript/u);
        expect(readDocument(page().html)).toEqual({ parts });
    });

    it("carries its pictures inside it, and says which are not there", async () => {
        writeFileSync(join(root, "dot.png"), Buffer.from(DOT, "base64"));
        const result = await show({
            title: "Shots",
            parts: [
                {
                    kind: "columns",
                    columns: [[{ kind: "picture", src: "gone.png", alt: "Before" }], [{ kind: "picture", src: "dot.png", alt: "After" }]],
                },
                { kind: "picture", src: "dot.png", alt: "Again" },
            ],
        });
        expect(result.content[0]?.text).toContain("gone.png");
        const there = `data:image/png;base64,${DOT}`;
        expect(readDocument(page().html)).toEqual({
            parts: [
                { kind: "columns", columns: [[{ kind: "picture", src: "", alt: "Before" }], [{ kind: "picture", src: there, alt: "After" }]] },
                { kind: "picture", src: there, alt: "Again" },
            ],
        });
    });

    it("is read from a file, and refused with what is wrong with it", async () => {
        writeFileSync(join(root, "doc.json"), JSON.stringify({ parts: [{ kind: "facts", items: [{ name: "Owner", value: "Priya" }] }] }));
        expect((await show({ title: "Facts", path: "doc.json" })).isError).toBeUndefined();
        writeFileSync(join(root, "bad.json"), JSON.stringify({ parts: [{ kind: "html", html: "<p>" }] }));
        for (const [args, why] of [
            [{ title: "T", path: "bad.json" }, "is not a document"],
            [{ title: "T", path: "none.json" }, "no file"],
            [{ title: "T" }, "exactly one"],
            [
                { title: "T", parts: [{ kind: "table", columns: [{ name: "A" }], rows: [["a"], ["a", "b"]] }] },
                "Row 2 of the table has 2 cells for 1 columns",
            ],
            [
                { title: "T", parts: [{ kind: "lines", x: ["Mon", "Tue"], series: [{ name: "Opens", values: [1] }] }] },
                '"Opens" has 1 values for 2 places',
            ],
            [
                { title: "T", parts: [{ kind: "graph", nodes: [{ id: "a", label: "A" }], edges: [{ from: "a", to: "b" }] }] },
                "nodes it does not list: b",
            ],
        ] as const) {
            const result = await show(args);
            expect(result.isError).toBe(true);
            expect(result.content[0]?.text).toContain(why);
        }
        expect(pushed).toHaveLength(1);
    });

    describe("with an app", () => {
        const parts: DocumentPart[] = [{ kind: "text", markdown: "Wait" }];
        // By hand: one memory, two functions of (i32[, i32]) -> i32 answering 0, and `imported`, a function asked for from outside.
        const moduleOf = (names: readonly string[], imported = false): Buffer => {
            const section = (id: number, body: readonly number[]): number[] => [id, body.length, ...body];
            const text = (said: string): number[] => [said.length, ...Buffer.from(said)];
            const shift = imported ? 1 : 0;
            const kinds: Readonly<Record<string, readonly number[]>> = { memory: [2, 0], alloc: [0, shift], handle: [0, shift + 1] };
            return Buffer.from([
                0x00,
                0x61,
                0x73,
                0x6d,
                1,
                0,
                0,
                0,
                ...section(1, [2, 0x60, 1, 0x7f, 1, 0x7f, 0x60, 2, 0x7f, 0x7f, 1, 0x7f]),
                ...(imported ? section(2, [1, ...text("env"), ...text("now"), 0, 0]) : []),
                ...section(3, [2, 0, 1]),
                ...section(5, [1, 0, 1]),
                ...section(7, [names.length, ...names.flatMap((name) => [...text(name), ...(kinds[name] ?? [])])]),
                ...section(10, [2, 4, 0, 0x41, 0, 0x0b, 4, 0, 0x41, 0, 0x0b]),
            ]);
        };
        const ALL = ["memory", "alloc", "handle"];

        it("is filed with its module and what it needs, and draws its parts where nothing runs it", async () => {
            writeFileSync(join(root, "app.wasm"), moduleOf(ALL));
            const needs = [{ read: "reports/may.csv" }, { site: "https://api.example.com" }];
            const result = await show({ title: "App", parts, app: { module: "app.wasm", needs } });
            expect(result.content[0]?.text).toContain("Shown to the user");
            expect(readApp(page().html)).toEqual({ module: moduleOf(ALL).toString("base64"), needs });
            expect(readDocument(page().html)).toEqual({ parts });
        });

        it("is refused where its module is none, lacks an export, or asks for anything from outside", async () => {
            writeFileSync(join(root, "words.wasm"), "not one");
            writeFileSync(join(root, "short.wasm"), moduleOf(["memory", "alloc"]));
            writeFileSync(join(root, "reaching.wasm"), moduleOf(ALL, true));
            writeFileSync(join(root, "big.wasm"), Buffer.alloc(APP_MODULE_MAX_BYTES + 1));
            for (const [module, why] of [
                ["none.wasm", "no file"],
                ["words.wasm", "not a WebAssembly module"],
                ["short.wasm", 'does not export the function "handle"'],
                ["reaching.wasm", "imports env.now"],
                ["big.wasm", "at most 2048 KB"],
            ] as const) {
                const result = await show({ title: "App", parts, app: { module } });
                expect(result.isError).toBe(true);
                expect(result.content[0]?.text).toContain(why);
            }
            writeFileSync(join(root, "app.wasm"), moduleOf(ALL));
            const secret = await show({ title: "App", parts, app: { module: "app.wasm", needs: [{ read: ".env" }] } });
            expect(secret.content[0]?.text).toContain("not a plain path inside the workspace");
            expect(pushed).toHaveLength(0);
        });
    });
});
