import { PI_OUTPUT_SOURCE } from "./pi-output.js";

/* The weak-model repairs the daemon's Pi extension runs (pi-output.ts), driven the way Pi drives them: a finished
   assistant message to `message_end`, a turn's message and results to `turn_end`, stream deltas to `message_update`.
   The model outputs scripted here are the failure modes local models showed in the eval (qwen3.5:9b, gemma4:12b):
   a call to a misspelt or missing tool, a call written as text, leaked reasoning, an empty or stalled reply, the same
   failing `rg` over and over, a reply that loops on itself. */

type Block = Record<string, unknown>;
interface Message {
    readonly role: "assistant";
    readonly content: readonly Block[];
    readonly stopReason?: string;
}
interface Entry {
    readonly type: string;
    readonly [field: string]: unknown;
}
interface TurnEnd {
    readonly entries?: readonly Entry[];
    readonly continue?: boolean;
}
interface Repair {
    readonly reset: () => void;
    readonly started: (event: object) => void;
    readonly streamed: (event: object, ctx: object) => Promise<undefined>;
    readonly ended: (event: { readonly message: Message }, ctx: object) => Promise<{ readonly message: Message } | undefined>;
    readonly turnEnded: (event: object, ctx: object) => Promise<TurnEnd | undefined>;
}
interface RepairOptions {
    readonly repairs: object;
    readonly tools: () => readonly string[];
    readonly report: (kind: string) => Promise<object>;
    readonly notify: (ctx: object, text: string) => void;
}
interface Source {
    readonly REPAIRS: { readonly light: object; readonly full: object };
    readonly createRepair: (options: RepairOptions) => Repair;
    readonly resolveToolName: (name: string, allowed: readonly string[]) => string | undefined;
    readonly unknownToolText: (name: string, allowed: readonly string[]) => string;
    readonly textCalls: (text: string) => readonly { readonly name?: string; readonly args?: object; readonly tagged: boolean }[];
}

// The source as the extension holds it, read as a function body: plain declarations, no imports.
// SAFETY: the returned names are the declarations PI_OUTPUT_SOURCE makes, with the shapes `Source` gives them.
const source = new Function(`${PI_OUTPUT_SOURCE}\nreturn { REPAIRS, createRepair, resolveToolName, unknownToolText, textCalls };`)() as Source;

const TOOLS = ["read", "bash", "edit", "write", "ask_user"];

// One repair at a level, with what it reported and said.
const harness = (level: "light" | "full") => {
    const reported: string[] = [];
    const notices: string[] = [];
    const aborted: string[] = [];
    const repair = source.createRepair({
        repairs: source.REPAIRS[level],
        tools: () => TOOLS,
        report: async (kind) => {
            reported.push(kind);
            return {};
        },
        notify: (_ctx, text) => {
            notices.push(text);
        },
    });
    const ctx = { abort: () => aborted.push("abort") };
    let turn = 0;
    // A message through message_end; the message Pi keeps (the replacement, or the message as it came).
    const end = async (message: Message): Promise<Message> => (await repair.ended({ message }, ctx))?.message ?? message;
    // A turn's end with its results (each one id, error flag and text), as Pi hands it to turn_end.
    const turnEnd = (message: Message, results: readonly { readonly id: string; readonly name: string; readonly text: string; readonly isError?: boolean }[] = []) => {
        turn++;
        return repair.turnEnded(
            {
                message,
                outcome: "completed",
                entries: [],
                messageEntryId: `m${turn}`,
                toolResults: results.map((result) => ({
                    toolCallId: result.id,
                    toolName: result.name,
                    content: [{ type: "text", text: result.text }],
                    isError: result.isError === true,
                })),
                toolResultEntryIds: results.map((result) => `r-${result.id}`),
            },
            ctx,
        );
    };
    return { repair, reported, notices, aborted, ctx, end, turnEnd };
};

const said = (text: string, stopReason = "stop"): Message => ({ role: "assistant", content: [{ type: "text", text }], stopReason });
const calling = (...calls: readonly { readonly id: string; readonly name: string; readonly arguments: object }[]): Message => ({
    role: "assistant",
    content: calls.map((call) => ({ type: "toolCall", ...call })),
    stopReason: "toolUse",
});
const callsIn = (message: Message) => message.content.filter((block) => block["type"] === "toolCall");
const nudgeOf = (answer: TurnEnd | undefined) => answer?.entries?.find((entry) => entry.type === "custom_message")?.["content"];

describe("tool names", () => {
    test("a garbled spelling of an allowed tool is put right, and nothing merely similar is", () => {
        expect(source.resolveToolName("Read", TOOLS)).toBe("read");
        expect(source.resolveToolName("functions.bash", TOOLS)).toBe("bash");
        expect(source.resolveToolName("tools/write", TOOLS)).toBe("write");
        expect(source.resolveToolName("edit_tool", TOOLS)).toBe("edit");
        expect(source.resolveToolName("AskUser", TOOLS)).toBe("ask_user");
        expect(source.resolveToolName("<tool_call>read</tool_call>", TOOLS)).toBe("read");
        expect(source.resolveToolName('bash" parameter="command"', TOOLS)).toBe("bash");
        expect(source.resolveToolName("mcp_files_list", ["mcp__files__list"])).toBe("mcp__files__list");
        expect(source.resolveToolName("grep", TOOLS)).toBeUndefined();
        expect(source.resolveToolName("reed", TOOLS)).toBeUndefined();
    });

    test("a call to a tool that does not exist is told what it may have meant and what there is", () => {
        expect(source.unknownToolText("grep", TOOLS)).toBe('There is no tool "grep". Did you mean "bash"? Call one of these instead: read, bash, edit, write, ask_user.');
        expect(source.unknownToolText("reed", TOOLS)).toContain('Did you mean "read"?');
        expect(source.unknownToolText("frobnicate", TOOLS)).not.toContain("Did you mean");
    });

    test("a misspelt call runs under the real name, at either level", async () => {
        for (const level of ["light", "full"] as const) {
            const { end, reported } = harness(level);
            const kept = await end(calling({ id: "c1", name: "Bash", arguments: { command: "ls" } }));
            expect(callsIn(kept)).toEqual([{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "ls" } }]);
            expect(reported).toEqual(["toolNameFixed"]);
        }
    });

    test("an unknown tool's result lists the real ones, and the third unknown call ends the run with a notice", async () => {
        const { end, turnEnd, reported, notices } = harness("full");
        for (const id of ["u1", "u2"]) {
            const message = await end(calling({ id, name: "search_files", arguments: { pattern: "x" } }));
            expect(callsIn(message)).toHaveLength(1);
            const answer = await turnEnd(message, [{ id, name: "search_files", text: "Tool search_files not found", isError: true }]);
            expect(answer?.entries).toEqual([
                {
                    type: "context_edit",
                    targetId: `r-${id}`,
                    replacement: { content: [{ type: "text", text: source.unknownToolText("search_files", TOOLS) }] },
                },
            ]);
        }
        const third = await end(calling({ id: "u3", name: "search_files", arguments: { pattern: "y" } }));
        expect(callsIn(third)).toEqual([]);
        expect(third.stopReason).toBe("stop");
        expect(notices).toEqual(["Stopped: the model called tools that do not exist 3 times (search_files, search_files, search_files). Send a message to continue"]);
        expect(reported).toEqual(["toolNameUnknown", "toolNameUnknown", "toolNameUnknown", "toolNameStop"]);
        // A stopped run is not nudged to go on.
        expect(await turnEnd(third)).toBeUndefined();
    });
});

describe("tool calls written as text", () => {
    test("each form is read with its name and arguments, and code is never read as a call", () => {
        const forms = [
            '<tool_call>\n{"name": "read", "arguments": {"path": "src/sum.js"}}\n</tool_call>',
            "<tool_call>\n<function=read>\n<parameter=path>\nsrc/sum.js\n</parameter>\n</function>\n</tool_call>",
            '[TOOL_REQUEST]{"name": "read", "arguments": {"path": "src/sum.js"}}[END_TOOL_REQUEST]',
            '{"name": "read", "arguments": {"path": "src/sum.js"}}',
        ];
        for (const form of forms) {
            expect(source.textCalls(`I will read it.\n${form}`)).toEqual([expect.objectContaining({ name: "read", args: { path: "src/sum.js" } })]);
        }
        expect(source.textCalls('Call it like this:\n```json\n{"name": "read", "arguments": {"path": "a"}}\n```')).toEqual([]);
        expect(source.textCalls('Use `<tool_call>{"name":"read","arguments":{}}</tool_call>` to call one.')).toEqual([]);
        expect(source.textCalls('{"name": "Ada", "age": 36}')).toEqual([]);
        expect(source.textCalls('<tool_call>{"name": "read", "arguments": {"path": </tool_call>')).toEqual([expect.objectContaining({ name: undefined, tagged: true })]);
    });

    test("on a lean turn a well-formed call to an exact tool runs as a real call, the rest of the text kept", async () => {
        const { end, reported } = harness("full");
        const kept = await end(said('Creating it now.\n<tool_call>{"name": "write", "arguments": {"path": "notes/todo.md", "content": "- buy milk"}}</tool_call>'));
        expect(kept.stopReason).toBe("toolUse");
        expect(kept.content).toEqual([
            { type: "text", text: "Creating it now." },
            { type: "toolCall", id: expect.stringMatching(/^call_/u), name: "write", arguments: { path: "notes/todo.md", content: "- buy milk" } },
        ]);
        expect(reported).toEqual(["textCallPromoted"]);
    });

    test("a text call that cannot run, or any text call on a standard turn, is nudged, twice at most", async () => {
        const broken = said('<tool_call>{"name": "write", "arguments": {"path": </tool_call>');
        const full = harness("full");
        expect(callsIn(await full.end(broken))).toEqual([]);
        expect(nudgeOf(await full.turnEnd(broken))).toBe("You wrote a tool call as text; call the tool instead.");

        const light = harness("light");
        const wellFormed = said('<tool_call>{"name": "read", "arguments": {"path": "a"}}</tool_call>');
        expect(await light.end(wellFormed)).toBe(wellFormed);
        const answer = await light.turnEnd(wellFormed);
        expect(answer?.continue).toBe(true);
        expect(nudgeOf(answer)).toBe("You wrote a tool call as text; call the tool instead.");
        await light.end(wellFormed);
        await light.turnEnd(wellFormed);
        await light.end(wellFormed);
        expect(await light.turnEnd(wellFormed)).toBeUndefined();
        expect(light.reported).toEqual(["textCallNudged", "textCallNudged"]);
    });
});

describe("replies", () => {
    test("leaked reasoning leaves the visible text for a thinking block, on a lean turn only", async () => {
        const reply = said("<think>The config says 8123.</think>\n\n8123");
        const full = harness("full");
        expect((await full.end(reply)).content).toEqual([
            { type: "thinking", thinking: "The config says 8123." },
            { type: "text", text: "8123" },
        ]);
        expect(full.reported).toEqual(["thinkStripped"]);
        expect(await harness("light").end(reply)).toBe(reply);
        // A tag the model only mentions, in code, stays.
        const mention = said("Wrap it in `<think>` tags.");
        expect(await full.end(mention)).toBe(mention);
    });

    test("an empty or reasoning-only reply leaves the context and is nudged, twice at most", async () => {
        const { end, turnEnd, reported } = harness("full");
        const empty: Message = { role: "assistant", content: [{ type: "thinking", thinking: "done?" }], stopReason: "stop" };
        for (let attempt = 1; attempt <= 2; attempt++) {
            const answer = await turnEnd(await end(empty));
            expect(answer).toEqual({
                entries: [
                    { type: "context_edit", targetId: `m${attempt}`, replacement: null },
                    { type: "custom_message", customType: "intentic-nudge", content: "Answer the person now, or call the next tool.", display: false },
                ],
                continue: true,
            });
        }
        expect(await turnEnd(await end(empty))).toBeUndefined();
        expect(reported).toEqual(["emptyNudged", "emptyNudged"]);
    });

    test("a reply that announces an action or breaks off without a call is told to go on; an answer is left alone", async () => {
        const { end, turnEnd } = harness("full");
        for (const text of ["I'll now edit src/sum.js to fix the loop.", "Here is the fix:"]) {
            expect(nudgeOf(await turnEnd(await end(said(text))))).toBe("Continue now: call the tool.");
        }
        const answers = harness("full");
        for (const text of ["8123", "Fixed the bug in `src/sum.js`. The test now passes.", "Let me know if you need anything else.", "Which file should I change?"]) {
            expect(await answers.turnEnd(await answers.end(said(text)))).toBeUndefined();
        }
        // A standard turn leaves a stalled reply to the model.
        const light = harness("light");
        expect(await light.turnEnd(await light.end(said("I'll now edit src/sum.js.")))).toBeUndefined();
    });
});

describe("loops", () => {
    // gemma4:12b's loop in the eval: the same search, the same exit, round and round.
    const search = { name: "bash", arguments: { command: 'rg -l "parseInvoice"' } };
    const failed = "\n\nCommand exited with code 1";

    test("the third identical failing call gets a note, and the sixth is stopped before it runs", async () => {
        const { end, turnEnd, reported, notices } = harness("full");
        for (let round = 1; round <= 5; round++) {
            const message = await end(calling({ id: `s${round}`, ...search }));
            expect(callsIn(message)).toHaveLength(1);
            const answer = await turnEnd(message, [{ id: `s${round}`, name: "bash", text: failed, isError: true }]);
            const edit = answer?.entries?.find((entry) => entry.type === "context_edit");
            expect(edit === undefined).toBe(round < 3);
        }
        const sixth = await end(calling({ id: "s6", ...search }));
        expect(callsIn(sixth)).toEqual([]);
        expect(notices).toEqual(["Stopped: the model kept repeating a call that failed the same way (bash). Send a message to continue"]);
        expect(reported).toEqual(["repeatNoted", "repeatNoted", "repeatNoted", "repeatStop"]);
    });

    test("the note says what to do, and a call that succeeds or changes is no loop", async () => {
        const { end, turnEnd } = harness("full");
        let answer: TurnEnd | undefined;
        for (let round = 1; round <= 3; round++) {
            answer = await turnEnd(await end(calling({ id: `s${round}`, ...search })), [{ id: `s${round}`, name: "bash", text: failed, isError: true }]);
        }
        expect(answer?.entries).toEqual([
            {
                type: "context_edit",
                targetId: "r-s3",
                replacement: {
                    content: [
                        { type: "text", text: failed },
                        { type: "text", text: "Stop repeating this call: it failed the same way 3 times, so change the arguments or try another approach." },
                    ],
                },
            },
        ]);
        const reads = harness("full");
        for (let round = 1; round <= 6; round++) {
            const read = calling({ id: `r${round}`, name: "read", arguments: { path: "remotion.config.ts" } });
            expect(callsIn(await reads.end(read))).toHaveLength(1);
            expect(await reads.turnEnd(read, [{ id: `r${round}`, name: "read", text: "import { Config }" }])).toBeUndefined();
        }
    });

    test("a cycle of two failing calls is noted at its third lap and stopped at its sixth", async () => {
        const { end, turnEnd, reported } = harness("full");
        const pair = [
            { name: "read", arguments: { path: "/work/video/package.json" } },
            { name: "bash", arguments: { command: "cat /work/video/package.json | grep -i port" } },
        ];
        let id = 0;
        for (let lap = 1; lap <= 5; lap++) {
            for (const call of pair) {
                id++;
                const message = await end(calling({ id: `c${id}`, ...call }));
                expect(callsIn(message)).toHaveLength(1);
                await turnEnd(message, [{ id: `c${id}`, name: call.name, text: "Error: path outside the workspace", isError: true }]);
            }
        }
        expect(reported.filter((kind) => kind === "repeatNoted").length).toBeGreaterThan(0);
        expect(callsIn(await end(calling({ id: "c11", ...pair[0]! })))).toEqual([]);
        expect(reported.at(-1)).toBe("repeatStop");
    });

    test("runaway repetition is aborted as it streams and cut with a mark", async () => {
        const { repair, end, reported, notices, aborted, ctx } = harness("full");
        repair.started({ message: { role: "assistant" } });
        const line = "I will check the file again to make sure it is right.\n";
        for (let chunk = 0; chunk < 120 && aborted.length === 0; chunk++) {
            await repair.streamed({ assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: line } }, ctx);
        }
        expect(aborted).toEqual(["abort"]);
        expect(notices).toEqual(["Repetitive output stopped: the model kept writing the same text, so its reply was cut off."]);
        const kept = await end(said(`Checking.\n${line.repeat(90)}`, "aborted"));
        expect(kept.content).toEqual([{ type: "text", text: `Checking.\n${line}\n[Repetitive output stopped]` }]);
        expect(reported).toEqual(["repetitionCut"]);
    });

    test("distinct lines with a shared shape are not runaway repetition", async () => {
        const { end } = harness("full");
        const listing = said(Array.from({ length: 200 }, (_, index) => `src/billing/invoices/file-${String(index)}.js: export const parse${String(index)} = () => {};`).join("\n"));
        // The message comes back as it was, untouched.
        expect((await end(listing)) === listing).toBe(true);
    });
});
