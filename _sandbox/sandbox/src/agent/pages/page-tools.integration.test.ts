import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { ParkedCards } from "../../conversations/actor/parked-cards.js";
import { fileRefusalOf } from "../../roles/role-scope.js";
import { type PageToolsDeps, pageTools } from "./page-tools.js";

// The two tools as the agent calls them, without a model: what reaches the chat (the frames pushed), what is filed, and
// what the agent is told back.

type Handler = (args: Record<string, unknown>, extra: unknown) => Promise<{ content: { type: string; text?: string }[]; isError?: boolean }>;
const handlerOf = (tools: ReturnType<typeof pageTools>, name: string): Handler =>
    (tools as unknown as { name: string; handler: Handler }[]).find((tool) => tool.name === name)!.handler;

// A card registry that answers every card with `reply` at once.
const answering = (reply: Omit<Extract<AgentReply, { kind: "page_ask" }>, "requestId">): Pick<ParkedCards, "create"> => ({
    create: ((_kind: string) => ({
        id: "card-1",
        wait: async () => ({ reply: { ...reply, requestId: "card-1" }, resolved: { kind: "resolved", requestId: "card-1", reply: { ...reply, requestId: "card-1" } } }),
    })) as unknown as ParkedCards["create"],
});

describe("the page tools", () => {
    let root: string;
    let pushed: AgentEvent[];
    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), "page-tools-"));
        pushed = [];
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    const tools = (cards: Pick<ParkedCards, "create"> = answering({ kind: "page_ask", cancelled: true }), over: Partial<PageToolsDeps> = {}) =>
        pageTools({
            workspaceRoot: root,
            cwd: root,
            conversationId: "conv-1",
            push: (event) => pushed.push(event),
            cards,
            signal: new AbortController().signal,
            // Beside the workspace in this test; the daemon keeps it under its own history root.
            mediaKey: `${root}-page-media.key`,
            ...over,
        });

    it("shows a page written inline, files it, and tells the agent how to redraw it", async () => {
        const show = handlerOf(tools(), "show_page");
        const result = await show({ title: "Q3", html: "<p>q3</p>" }, {});
        expect(result.isError).toBeUndefined();
        expect(pushed).toHaveLength(1);
        const page = (pushed[0] as Extract<AgentEvent, { kind: "page" }>).page;
        expect(page).toMatchObject({ title: "Q3" });
        expect(readFileSync(join(root, page.path), "utf8")).toContain("<p>q3</p>");
        expect(result.content[0]?.text).toContain(`replaces: "${page.id}"`);

        const again = await show({ title: "Q3", html: "<p>q3 v2</p>", replaces: page.id }, {});
        expect(again.isError).toBeUndefined();
        expect((pushed[1] as Extract<AgentEvent, { kind: "page" }>).page).toMatchObject({ id: page.id, revision: 1 });
    });

    it("shows a page from a file, as it is now, and says what it left out", async () => {
        mkdirSync(join(root, "reports"));
        writeFileSync(join(root, "reports", "q3.html"), `<img src="gone.png"><script src="https://evil.example.com/x.js"></script>`);
        const result = await handlerOf(tools(), "show_page")({ title: "Q3", path: "reports/q3.html" }, {});
        expect((pushed[0] as Extract<AgentEvent, { kind: "page" }>).page.source).toBe("reports/q3.html");
        expect(result.content[0]?.text).toContain("gone.png");
        expect(result.content[0]?.text).toContain("https://evil.example.com/x.js");
    });

    it("refuses a page given both ways, or neither, and one that redraws a page never shown", async () => {
        const show = handlerOf(tools(), "show_page");
        expect((await show({ title: "x", html: "<p>", path: "a.html" }, {})).isError).toBe(true);
        expect((await show({ title: "x" }, {})).isError).toBe(true);
        expect((await show({ title: "x", html: "<p>", replaces: "0123456789" }, {})).isError).toBe(true);
        expect(pushed).toEqual([]);
    });

    it("asks on a page and hands the agent what the page sent, or that it was dismissed", async () => {
        const ask = handlerOf(tools(answering({ kind: "page_ask", value: `{"pick":"B"}` })), "ask_page");
        const result = await ask({ title: "Pick one", html: "<button>B</button>" }, {});
        expect(pushed.map((event) => event.kind)).toEqual(["page_ask", "resolved"]);
        expect(result.content[0]?.text).toContain(`{"pick":"B"}`);

        const dismissed = await handlerOf(tools(), "ask_page")({ title: "Pick one", html: "<button>B</button>" }, {});
        expect(dismissed.content[0]?.text).toContain("dismissed");
    });

    // 2026-12-29: the daemon read these for the turn with no regard to its role, so a role kept to `support` was shown any
    // file of the workspace as a page, its picture handed back by `check`.
    describe("for a role kept to its folders", () => {
        const DOT = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
        const WITHHELD = "This role works inside support, that path is outside it.";
        const put = (path: string, content: string | Buffer): void => {
            mkdirSync(join(root, path, ".."), { recursive: true });
            writeFileSync(join(root, path), content);
        };
        const held = (name: string): Handler =>
            handlerOf(
                tools(undefined, {
                    cwd: join(root, "support"),
                    refusal: fileRefusalOf({ cwd: root, start: join(root, "support"), fence: ["support"], sandbox: true }, "Read"),
                }),
                name,
            );
        const shown = (): string => readFileSync(join(root, (pushed.at(-1) as Extract<AgentEvent, { kind: "page" }>).page.path), "utf8");

        it.each(["show_page", "ask_page"])("%s refuses a page from a file outside them", async (tool) => {
            put("finance/pay.html", "<p>the pay</p>");
            put("support/a.html", "<p>ours</p>");
            for (const path of ["../finance/pay.html", join(root, "finance/pay.html")]) {
                const refused = await held(tool)({ title: "Pay", path }, {});
                expect(refused).toMatchObject({ isError: true, content: [{ text: expect.stringContaining(WITHHELD) }] });
            }
            expect(pushed).toEqual([]);
            expect((await held(tool)({ title: "Ours", path: "a.html" }, {})).isError).toBeUndefined();
        });

        it("carries a file the page names from inside them, and none from outside", async () => {
            put("finance/pay.css", ".pay { color: red }");
            put("finance/chart.png", DOT);
            put("support/ours.css", ".ours { color: green }");
            put("finance/take.mp4", Buffer.from("\0\0\0\x18ftypisom\0\0\x02\0isommp41", "latin1"));
            const html = `<link rel="stylesheet" href="../finance/pay.css"><link rel="stylesheet" href="ours.css"><img src="${join(root, "finance/chart.png")}"><video src="../finance/take.mp4"></video>`;
            const said = (await held("show_page")({ title: "Mixed", html }, {})).content[0]?.text;
            expect(said).toContain("missing from the page: ../finance/pay.css");
            expect(said).toContain("../finance/take.mp4 (outside the folders your role works in)");
            expect(shown()).toContain(".ours");
            expect(shown()).not.toContain(".pay");
            expect(shown()).not.toContain("data:image/png");
        });

        it("still carries a picture drawn for the chat, though not through a link from there", async () => {
            const drawn = ".intentic/records/artifacts/imagegen";
            put(`${drawn}/fox.png`, DOT);
            put("finance/chart.png", DOT);
            symlinkSync(join(root, "finance/chart.png"), join(root, drawn, "link.png"));
            const said = (
                await held("show_page")(
                    { title: "Fox", html: `<img src="${join(root, drawn, "fox.png")}"><img src="${join(root, drawn, "link.png")}">` },
                    {},
                )
            ).content[0]?.text;
            expect(shown()).toContain("data:image/png");
            expect(said).toContain("link.png");
            expect(said).not.toContain("fox.png");
        });
    });
});
