// The one route what the model writes takes through the daemon's Pi extension (pi-extension.ts includes this source):
// the repairs and guards a weak model needs, written as the JavaScript the extension runs inside Pi, on Pi's own hooks.
// How much runs is the turn's harness profile's `outputRepair` (contract models/harness/harness-profile.ts), handed over
// in the turn's file: `loop` leaves the model's output to Pi; `light` (a standard turn) puts a misspelt tool name right
// and nudges a tool call written as text; `full` (a lean turn) also runs that call, strips leaked reasoning tags,
// retries an empty or stalled reply, notes and then stops a loop of failing calls, and cuts runaway repetition. Pi's own
// JSON repair and argument coercion stay Pi's.
//
// Where each one acts, and why there (Pi 1.7's extension events, the extensions page of the pi-coding-agent docs):
// - `message_end` answers with a replacement for the finished assistant message, and Pi runs the tool calls of the
//   message it hands back: names are mended there, a call written as text is promoted, reasoning tags are stripped, and
//   a run that has to stop drops its calls so nothing more runs. It is also the only place a call to an unknown tool can
//   be seen, since Pi answers one itself without asking `tool_call`.
// - `turn_end` appends entries and can ask for one more request: a nudge is a hidden user-role message and
//   `continue: true`; a tool result is rewritten with a `context_edit` (the unknown tool's list of real ones, the note on
//   a repeated failure); an empty reply is taken out of the context before the nudge.
// - `message_update` sees the stream: runaway repetition aborts the request there, and `message_end` cuts it.
// - `before_agent_start` opens each prompt, which is what every limit here counts within.
// Every intervention is posted to the turn's hook socket as `/repair` (pi-hooks.ts), which the daemon adds to the
// turn's usage row (contract schemas/providers/usage.ts `outputRepairs`); a stop is also said to the person as a notice.
//
// The person's view of streamed text is mended in pi-events.ts (reasoning tags shown as thinking), since what streamed
// has already left by the time a message ends here.
import { PI_OUTPUT_LOOPS_SOURCE } from "./pi-output-loops.js";
import { PI_OUTPUT_TEXT_SOURCE } from "./pi-output-text.js";

const PI_OUTPUT_HOOKS_SOURCE = String.raw`
// What the model writes, mended before Pi acts on it (src/runtimes/pi/pi-output.ts).

// What each outputRepair level runs.
const REPAIRS = {
    light: { names: true, promote: false, think: false, empty: false, stall: false, repeats: false, runaway: false },
    full: { names: true, promote: true, think: true, empty: true, stall: true, repeats: true, runaway: true },
};

// The nudges, each one short imperative sentence, and the counter each one bumps.
const NUDGES = {
    textCall: "You wrote a tool call as text; call the tool instead.",
    empty: "Answer the person now, or call the next tool.",
    stall: "Continue now: call the tool.",
};
const NUDGE_COUNTERS = { textCall: "textCallNudged", empty: "emptyNudged", stall: "continueNudged" };
// Per prompt, for each kind of nudge.
const NUDGE_LIMIT = 2;
// Calls to tools that do not exist, per prompt, before the run is stopped.
const UNKNOWN_STRIKES = 3;


const freshPrompt = () => ({
    strikes: 0,
    unknownNames: [],
    // Each call to an unknown tool, by its id, with what its result says in place of Pi's "not found".
    unknown: new Map(),
    history: [],
    nudges: { textCall: 0, empty: 0, stall: 0 },
    pendingNudge: undefined,
    halted: false,
    watches: new Map(),
    flagged: new Set(),
});

// The repairs one level runs, as handlers for Pi's hooks. tools() names the tools the model may call; report(kind)
// counts an intervention; notify(ctx, text) says a stop to the person.
const createRepair = ({ repairs, tools, report, notify }) => {
    let prompt = freshPrompt();
    let reports = [];
    const count = (kind) => {
        reports.push(
            Promise.resolve()
                .then(() => report(kind))
                .catch(
                    // allow(silent-catch): a count the daemon could not take loses one figure from the usage row, never the turn
                    () => undefined,
                ),
        );
    };
    // Every count reaches the daemon before Pi moves on, so the turn's usage frame has them all.
    const settle = async () => {
        const pending = reports;
        reports = [];
        await Promise.all(pending);
    };
    const allowedTools = () => {
        try {
            const names = tools();
            return Array.isArray(names) ? names.filter((name) => typeof name === "string") : [];
        } catch {
            // allow(silent-catch): a Pi that cannot list its tools gets no name repair, which is Pi's own behaviour
            return [];
        }
    };
    const stop = (ctx, content, sentence) => {
        prompt.halted = true;
        notify(ctx, sentence);
        return [...content.filter((block) => !isCall(block)), { type: "text", text: "[" + sentence + "]" }];
    };

    const mend = (message, ctx) => {
        const allowed = allowedTools();
        let content = message.content;
        let stopReason = message.stopReason;
        prompt.pendingNudge = undefined;
        if (repairs.runaway) {
            const cut = cutRunaway(content, prompt.flagged);
            if (cut !== undefined) {
                content = cut;
                count("repetitionCut");
                if (!prompt.halted) {
                    prompt.halted = true;
                    notify(ctx, RUNAWAY_NOTICE);
                }
            }
        }
        if (stopReason === "error" || stopReason === "aborted" || prompt.halted) {
            return { content, stopReason };
        }
        if (repairs.think) {
            const stripped = stripThinkBlocks(content);
            if (stripped !== undefined) {
                content = stripped;
                count("thinkStripped");
            }
        }
        if (repairs.names && allowed.length > 0) {
            let renamed = false;
            const named = content.map((block) => {
                if (!isCall(block) || allowed.includes(block.name)) {
                    return block;
                }
                const fixed = resolveToolName(block.name, allowed);
                if (fixed !== undefined) {
                    count("toolNameFixed");
                    renamed = true;
                    return { ...block, name: fixed };
                }
                count("toolNameUnknown");
                prompt.strikes++;
                prompt.unknownNames.push(String(block.name).slice(0, 40));
                prompt.unknown.set(block.id, unknownToolText(block.name, allowed));
                return block;
            });
            content = renamed ? named : content;
        }
        // A call written as text, in a message that makes none (and was not cut off by the token limit).
        if (allowed.length > 0 && !content.some(isCall) && stopReason !== "length") {
            const found = new Map();
            for (const [index, block] of content.entries()) {
                const calls = isObject(block) && block.type === "text" && typeof block.text === "string" ? textCalls(block.text) : [];
                if (calls.length > 0) {
                    found.set(index, calls);
                }
            }
            const all = [...found.values()].flat();
            if (all.length > 0) {
                if (repairs.promote && all.every((call) => allowed.includes(call.name) && isObject(call.args))) {
                    content = promoteCalls(content, found);
                    stopReason = "toolUse";
                    for (const _call of all) {
                        count("textCallPromoted");
                    }
                } else if (all.some((call) => call.tagged || resolveToolName(call.name, allowed) !== undefined)) {
                    prompt.pendingNudge = "textCall";
                }
            }
        }
        const calls = content.filter(isCall);
        if (prompt.strikes >= UNKNOWN_STRIKES && calls.some((call) => prompt.unknown.has(call.id))) {
            count("toolNameStop");
            content = stop(
                ctx,
                content,
                "Stopped: the model called tools that do not exist " + prompt.strikes + " times (" + prompt.unknownNames.join(", ") + "). Send a message to continue",
            );
            return { content, stopReason: "stop" };
        }
        const looping = repairs.repeats ? calls.find((call) => loopsTooOften(prompt.history, signatureOf(call.name, call.arguments))) : undefined;
        if (looping !== undefined) {
            count("repeatStop");
            content = stop(ctx, content, "Stopped: the model kept repeating a call that failed the same way (" + String(looping.name).slice(0, 40) + "). Send a message to continue");
            return { content, stopReason: "stop" };
        }
        return { content, stopReason };
    };

    // The nudge a reply that makes no call earns, if any is left this prompt.
    const nudgeFor = (message) => {
        const left = (kind) => (prompt.nudges[kind] < NUDGE_LIMIT ? kind : undefined);
        if (prompt.pendingNudge === "textCall") {
            return left("textCall");
        }
        const text = visibleText(message);
        if (repairs.empty && text === "") {
            return left("empty");
        }
        if (repairs.stall && message.stopReason === "stop" && stalls(text)) {
            return left("stall");
        }
        return undefined;
    };

    return {
        reset: () => {
            prompt = freshPrompt();
        },
        started: (event) => {
            if (event && event.message && event.message.role === "assistant") {
                prompt.watches = new Map();
                prompt.flagged = new Set();
            }
        },
        streamed: async (event, ctx) => {
            const update = event && event.assistantMessageEvent;
            if (!repairs.runaway || prompt.halted || !update || (update.type !== "text_delta" && update.type !== "thinking_delta") || typeof update.delta !== "string") {
                return undefined;
            }
            const index = typeof update.contentIndex === "number" ? update.contentIndex : -1;
            let watch = prompt.watches.get(index);
            if (watch === undefined) {
                watch = createWatch();
                prompt.watches.set(index, watch);
            }
            if (watch(update.delta)) {
                prompt.flagged.add(index);
                prompt.halted = true;
                notify(ctx, RUNAWAY_NOTICE);
                if (ctx && typeof ctx.abort === "function") {
                    ctx.abort();
                }
            }
            return undefined;
        },
        ended: async (event, ctx) => {
            const message = event && event.message;
            if (!message || message.role !== "assistant" || !Array.isArray(message.content)) {
                return undefined;
            }
            const mended = mend(message, ctx);
            await settle();
            if (mended.content === message.content && mended.stopReason === message.stopReason) {
                return undefined;
            }
            return { message: { ...message, content: mended.content, stopReason: mended.stopReason } };
        },
        turnEnded: async (event) => {
            const message = event && event.message;
            if (!message || message.role !== "assistant") {
                return undefined;
            }
            const added = [];
            const results = Array.isArray(event.toolResults) ? event.toolResults : [];
            const ids = Array.isArray(event.toolResultEntryIds) && event.toolResultEntryIds.length === results.length ? event.toolResultEntryIds : undefined;
            const calls = new Map(callsOf(message).map((call) => [call.id, call]));
            for (const [index, result] of results.entries()) {
                if (!isObject(result)) {
                    continue;
                }
                const before = Array.isArray(result.content) ? result.content : [];
                let content = before;
                const unknown = prompt.unknown.get(result.toolCallId);
                if (unknown !== undefined) {
                    content = [{ type: "text", text: unknown }];
                }
                if (repairs.repeats) {
                    const call = calls.get(result.toolCallId);
                    prompt.history.push({
                        sig: signatureOf(call ? call.name : result.toolName, call ? call.arguments : undefined),
                        result: resultTextOf(before),
                        failed: result.isError === true,
                    });
                    prompt.history = prompt.history.slice(-REPEAT_HISTORY);
                    const loop = loopToNote(prompt.history);
                    if (loop !== undefined) {
                        content = [...content, { type: "text", text: repeatNote(loop) }];
                        count("repeatNoted");
                    }
                }
                if (content !== before && ids !== undefined) {
                    added.push({ type: "context_edit", targetId: ids[index], replacement: { content } });
                }
            }
            const nudge = !prompt.halted && event.outcome === "completed" && results.length === 0 && callsOf(message).length === 0 ? nudgeFor(message) : undefined;
            if (nudge !== undefined) {
                prompt.nudges[nudge]++;
                count(NUDGE_COUNTERS[nudge]);
                // An empty reply leaves the context, so the model answers the nudge rather than its own silence.
                if (nudge === "empty" && typeof event.messageEntryId === "string") {
                    added.push({ type: "context_edit", targetId: event.messageEntryId, replacement: null });
                }
                added.push({ type: "custom_message", customType: "intentic-nudge", content: NUDGES[nudge], display: false });
            }
            await settle();
            if (added.length === 0) {
                return undefined;
            }
            const entries = [...(Array.isArray(event.entries) ? event.entries : []), ...added];
            return nudge === undefined ? { entries } : { entries, continue: true };
        },
    };
};

// Every finished assistant message and every turn through the repairs, on a turn whose profile asks for them.
const mendOutput = (pi) => {
    const repairs = Object.hasOwn(REPAIRS, String(turn.outputRepair)) ? REPAIRS[turn.outputRepair] : undefined;
    if (typeof pi.on !== "function" || repairs === undefined) {
        return;
    }
    const repair = createRepair({
        repairs,
        tools: () => (typeof pi.getActiveTools === "function" ? pi.getActiveTools() : []),
        report: (kind) => ask("/repair", { kind }),
        notify: (ctx, text) => {
            if (ctx && ctx.ui && typeof ctx.ui.notify === "function") {
                ctx.ui.notify(text, "warning");
            }
        },
    });
    pi.on("before_agent_start", () => {
        repair.reset();
        return undefined;
    });
    pi.on("message_start", (event) => {
        repair.started(event);
        return undefined;
    });
    pi.on("message_update", repair.streamed);
    pi.on("message_end", repair.ended);
    pi.on("turn_end", repair.turnEnded);
};
`;

// The whole repair layer, as the extension includes it: what it reads, its loop guards, then its hooks.
export const PI_OUTPUT_SOURCE = [PI_OUTPUT_TEXT_SOURCE, PI_OUTPUT_LOOPS_SOURCE, PI_OUTPUT_HOOKS_SOURCE].join("\n");
