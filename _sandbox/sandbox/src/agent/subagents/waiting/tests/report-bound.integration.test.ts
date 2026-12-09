import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import { MCP_RESULT_CHARS } from "../../../../guard/mcp-output.js";
import { memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";
import type { ChildSupervisor } from "../../children.js";
import { openSpawnedChild, settleSpawnedChild } from "../../subagents.js";
import { boundChildReport, fitWaitAnswer, HOME_REPORT_BOUND } from "../report-bound.js";
import { subagentTools } from "../subagent-wait.js";
import { turnResultCharsOf } from "../../../run/decide/profile-loop.js";

// How much of a child's report a wait hands its parent whole, the rest kept behind a retrieval handle.

let logsDir: string;
beforeEach(async () => {
    logsDir = await mkdtemp(join(tmpdir(), "report-bound-"));
});
afterEach(async () => {
    await rm(logsDir, { recursive: true, force: true });
});

const report = (length: number): string => Array.from({ length }, (_, at) => String.fromCodePoint(97 + (at % 26))).join("");

test("an ordinary parent sees the omission and cut count for a long report", () => {
    const bounded = boundChildReport(report(20_000), { logsDir }) ?? "";
    expect(bounded).toContain("… report middle omitted …");
    expect(bounded).toContain("9000 chars cut");
});

// A home keeps every report it reads in the one session it means to keep small (home-rollover.ts).
test("a home gets less of it whole, and the handle to all of it", async () => {
    const long = report(10_000);
    const bounded = boundChildReport(long, { logsDir }, HOME_REPORT_BOUND) ?? "";
    expect(bounded.startsWith(long.slice(0, HOME_REPORT_BOUND.head))).toBe(true);
    expect(bounded).toContain(`${10_000 - HOME_REPORT_BOUND.head - HOME_REPORT_BOUND.tail} chars cut · full: retrieve-output`);
    expect(bounded.length).toBeLessThan(HOME_REPORT_BOUND.whole);
    const path = /retrieve-output (\S+)/u.exec(bounded)?.[1] ?? "";
    expect(await readFile(path, "utf8")).toBe(long);
    expect(boundChildReport(report(HOME_REPORT_BOUND.whole), { logsDir }, HOME_REPORT_BOUND)).toBe(report(HOME_REPORT_BOUND.whole));
});

// A report with the lines, quotes and backslashes that JSON escapes, so its answer is longer than its characters.
const written = (child: string, length: number): string => {
    const line = `${child}: checked "src\\path" and moved on\n`;
    return `${child} head\n${line.repeat(Math.ceil(length / line.length)).slice(0, length)}\n${child} tail`;
};

/* A WAIT ON SEVERAL ANSWERS IN ONE TOOL RESULT. Each report was bounded on its own, but five at 12,000 characters each made
   one answer of 75,317 characters on one line (2026-12-08), which the Claude CLI saved to a file of its own instead of
   handing it over: the parent had to go read that file to learn that its children had finished. */
test("several long reports share what one result may carry, each with the handle to its whole, the fields untouched", async () => {
    const children = ["sub-a", "sub-b", "sub-c", "sub-d", "sub-e", "sub-f"];
    const rows = children.map((id) => ({
        id,
        status: "completed",
        verification: { verdict: "verified", checks: ["pnpm test"] },
        landing: `${id}'s work is in your checkout.`,
        report: written(id, 20_000),
    }));
    rows.push({ id: "sub-short", status: "completed", verification: { verdict: "no-code", checks: [] }, landing: "Nothing to land.", report: "Short and whole." });
    const answer = { outcome: "finished", agents: rows };
    const text = fitWaitAnswer(JSON.stringify(answer), { logsDir });
    expect(JSON.stringify(answer).length).toBeGreaterThan(MCP_RESULT_CHARS);
    expect(text.length).toBeLessThanOrEqual(MCP_RESULT_CHARS);
    // SAFETY: fitWaitAnswer hands back the JSON it was given, its reports cut.
    const fitted = JSON.parse(text) as typeof answer;
    expect(fitted.outcome).toBe("finished");
    for (const [at, row] of fitted.agents.entries()) {
        const { report: whole, ...fields } = rows[at]!;
        expect(row).toMatchObject(fields);
        if (row.id === "sub-short") {
            expect(row.report).toBe(whole);
            continue;
        }
        expect(row.report.startsWith(`${row.id} head`)).toBe(true);
        expect(row.report).toContain(`${row.id} tail\n--- `);
        const path = /retrieve-output (\S+)/u.exec(row.report)?.[1] ?? "";
        expect(await readFile(path, "utf8")).toBe(whole);
    }
});

test("an answer that fits keeps every report as its own bound leaves it", () => {
    const answer = JSON.stringify({ outcome: "finished", agent: { id: "sub-a", status: "completed" }, report: report(12_000), landing: "In your checkout." });
    expect(fitWaitAnswer(answer, { logsDir })).toBe(answer);
    // Each cut saves its own copy, so only the handle's file name differs.
    const handle = (text: string | undefined): string | undefined => text?.replace(/retrieve-output \S+/u, "retrieve-output <file>");
    const long = JSON.parse(fitWaitAnswer(JSON.stringify({ outcome: "finished", report: report(20_000) }), { logsDir })).report;
    expect(handle(long)).toBe(handle(boundChildReport(report(20_000), { logsDir })));
});

// Its fields are never cut: an answer too long without its reports keeps its short ones and names the whole.
test("an answer too long even without its reports keeps its short fields and the handle to all of it", async () => {
    const answer = {
        outcome: "finished",
        agent: { id: "sub-a", status: "completed", verification: { verdict: "verified" }, notes: "x".repeat(2_000) },
        result: { rows: Array.from({ length: 4_000 }, (_, at) => `row ${at} of the child's result`) },
        report: report(30_000),
        landing: "In your checkout.",
    };
    const text = fitWaitAnswer(JSON.stringify(answer), { logsDir });
    expect(text.length).toBeLessThanOrEqual(MCP_RESULT_CHARS);
    const fitted = JSON.parse(text);
    expect(fitted).toMatchObject({ outcome: "finished", landing: "In your checkout.", agent: { id: "sub-a", status: "completed", verification: { verdict: "verified" } } });
    expect(fitted.result).toBeUndefined();
    expect(fitted.cut).toContain("left out here: agent.notes, result.rows, report.");
    const path = /retrieve-output (\S+)/u.exec(fitted.cut)?.[1] ?? "";
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual(answer);
});

// A lean turn on a 32,768-token window: its CLI saves off an answer over 4,915 tokens, far under the default ceiling.
test("a small-window turn's wait shares its own smaller ceiling among the reports", () => {
    const resultChars = turnResultCharsOf({ harnessProfile: "lean", declaredWindow: 32_768 }) ?? 0;
    const answer = JSON.stringify({ outcome: "finished", agents: ["sub-a", "sub-b"].map((id) => ({ id, landing: "In your checkout.", report: written(id, 11_000) })) });
    expect(answer.length).toBeLessThan(MCP_RESULT_CHARS);
    // The default ceiling hands it over whole.
    expect(fitWaitAnswer(answer, { logsDir })).toBe(answer);
    const text = fitWaitAnswer(answer, { logsDir }, undefined, resultChars);
    expect(text.length).toBeLessThanOrEqual(resultChars);
    const said = JSON.parse(text);
    expect(said.agents.map((row: { landing: string }) => row.landing)).toEqual(["In your checkout.", "In your checkout."]);
    expect(said.agents[0].report).toContain("retrieve-output");
});

// Through the tool itself, as a parent calls it on its finished children.
test("the wait tool hands five finished children's long reports over in one result under the limit", async () => {
    const conversations = memoryFleet().conversations;
    const turn = { conversationId: "parent", conversations, subagentsDir: undefined };
    const ids = ["sub-a", "sub-b", "sub-c", "sub-d", "sub-e"];
    for (const id of ids) {
        openSpawnedChild(turn, { id, description: id });
        settleSpawnedChild(conversations, id, { status: "completed", report: written(id, 20_000) });
    }
    const children = unstubbed<ChildSupervisor>("children", {
        report: (id) => written(id, 20_000),
        landing: (id) => `${id}'s work is in your checkout.`,
        pendingQuestion: () => undefined,
        machine: () => undefined,
        result: () => undefined,
    });
    const tools = subagentTools({ conversationId: "parent", conversations, signal: new AbortController().signal, children, logsDir });
    const wait = tools.find((tool) => tool.name === "wait");
    const reply = await wait?.handler({ targets: ids, timeoutSeconds: 5 }, {});
    const text = reply?.content[0]?.type === "text" ? reply.content[0].text : "";
    expect(text.length).toBeLessThanOrEqual(MCP_RESULT_CHARS);
    const said = JSON.parse(text);
    expect(said.outcome).toBe("finished");
    expect(said.agents.map((row: { id: string; landing: string }) => [row.id, row.landing])).toEqual(ids.map((id) => [id, `${id}'s work is in your checkout.`]));
    for (const row of said.agents) {
        const path = /retrieve-output (\S+)/u.exec(row.report)?.[1] ?? "";
        expect(await readFile(path, "utf8")).toBe(written(row.id, 20_000));
    }
});
