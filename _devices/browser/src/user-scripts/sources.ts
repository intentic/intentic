// WHAT RUNS AROUND A USER SCRIPT, as the source texts a browser puts into a world of the script's own: `intentic`, the
// little it is given, before it, and what notices that it did not parse after it. Three texts, one after another, because a
// script that does not parse takes the text it is in with it. The extension's own until 2026-12-23; Intentic Browser runs
// the same (_devices/host-agents for a try, _editor/desktop-app for an installed one).

// Values as a person reads them in a log line, in the page: strings as they are, errors with what they say and their stack
// (V8 opens the one with the other, WebKit leaves it out), the rest as JSON. Shared by both openings below.
const WORDS = `const failure = (error) => {
    if (!(error instanceof Error)) return String(error);
    const said = String(error), stack = String(error.stack || "").trim();
    return stack === "" || stack.includes(said) ? stack || said : said + "\\n" + stack;
};
const words = (values) => values.map((value) => {
    if (typeof value === "string") return value;
    if (value instanceof Error) return failure(value);
    try { const text = JSON.stringify(value); return text === undefined ? String(value) : text; } catch { return String(value); }
}).join(" ");`;

// Whether an error event is of the script's own world. Chromium tells a world of no other's; WebKitGTK tells it of the page's
// too, which name the page's file, or nothing at all where the file is another site's (measured on 2.54.3, 2026-12-23).
const OURS = `const ours = (event) => event.type === "error"
    ? event.error !== null && event.error !== undefined && !/^https?:/.test(event.filename || "")
    : event.promise instanceof Promise;`;

// What `intentic` asks of the browser around it, by the `say` it is given: a line for its log, or a value of its own store.
export interface ScriptMessage {
    readonly op: "log" | "get" | "set";
    readonly level?: "log" | "warn" | "error";
    readonly text?: string;
    readonly key?: string;
    readonly value?: unknown;
}

// First of an installed script's three sources: `intentic`, and the listeners that send what goes wrong to its log.
// `script` is the source of an object with its id, name and version; `say` that of a function taking a ScriptMessage and
// answering `{ ok, value?, message? }`, which is all the way out of its world the script has.
export const openingSource = (script: string, say: string): string => `(() => {
const { id, name, version } = ${script};
${WORDS}
${OURS}
const say = ${say};
// allow(silent-catch): a line the browser cannot take (it is reloading) has nowhere else to go, and must not throw in the page
const log = (level) => (...values) => { say({ op: "log", level, text: words(values).slice(0, 2000) }).catch(() => undefined); };
const ask = async (message) => {
    const answer = await say(message);
    if (!answer || answer.ok !== true) throw new Error((answer && answer.message) || "Intentic did not answer.");
    return answer.value;
};
globalThis.intentic = Object.freeze({
    script: Object.freeze({ id, name, version }),
    log: log("log"),
    warn: log("warn"),
    error: log("error"),
    storage: Object.freeze({
        get: (key) => ask({ op: "get", key: String(key) }),
        set: (key, value) => ask({ op: "set", key: String(key), value: value === undefined ? null : JSON.parse(JSON.stringify(value)) }),
        remove: (key) => ask({ op: "set", key: String(key) }),
    }),
});
addEventListener("error", (event) => { if (ours(event)) log("error")("Uncaught " + failure(event.error)); });
addEventListener("unhandledrejection", (event) => { if (ours(event)) log("error")("Unhandled rejection: " + words([event.reason])); });
globalThis.__intenticRan = false;
})();`;

// A script itself, inside an async function, so it may `await` and `return` at its top level as it would in Tampermonkey.
// The flag is set before its first line: a script that does not parse never sets it. All of that sits on the script's own
// first line, so a line number in an error's stack is the line in the agent's file.
const body = (source: string, flag: string, lead: string, tail: string): string => `${flag} = true; ${lead}(async () => {${source}
})()${tail};`;

/** An installed script's own text, run after `openingSource`; what it throws goes to its log. */
export const installedSource = (source: string): string =>
    body(source, "globalThis.__intenticRan", "", `.catch((error) => intentic.error("Uncaught", error))`);

/** Run last: a script that does not parse says so in its own log. */
export const PARSED_SOURCE = `if (globalThis.__intenticRan !== true) intentic.error("This script did not run: it does not parse. script_try shows why.");`;

// What the third of a try's sources answers.
export interface TryOutcome {
    // Whether the script parsed; nothing of one that did not has run.
    readonly parsed: boolean;
    readonly ok?: boolean | undefined;
    // Still going when it was reported.
    readonly pending?: boolean | undefined;
    readonly value?: string | undefined;
    readonly error?: string | undefined;
    readonly logs: readonly { readonly level: string; readonly text: string }[];
}

// The sources a try runs once, in a world of its own: the same `intentic` as an installed script, but its log comes back
// in the answer and its storage starts empty and is thrown away. The third source reports from inside the page, since a
// browser answers a script that threw or did not parse with next to nothing.
export const trySources = (code: string, waitMs: number, settleMs: number): readonly string[] => [
    `(() => {
${WORDS}
${OURS}
const logs = [];
const log = (level) => (...values) => { if (logs.length < 200) logs.push({ level, text: words(values).slice(0, 1000) }); };
const memory = new Map();
globalThis.intentic = Object.freeze({
    script: Object.freeze({ id: "try", name: "(being tried)", version: "" }),
    log: log("log"),
    warn: log("warn"),
    error: log("error"),
    storage: Object.freeze({
        get: async (key) => (memory.has(String(key)) ? memory.get(String(key)) : null),
        set: async (key, value) => { memory.set(String(key), JSON.parse(JSON.stringify(value === undefined ? null : value))); },
        remove: async (key) => { memory.delete(String(key)); },
    }),
});
globalThis.__intenticTry = { logs, failure, started: false, run: undefined };
if (!globalThis.__intenticTryListening) {
    globalThis.__intenticTryListening = true;
    const note = (text) => { const tried = globalThis.__intenticTry; if (tried && tried.logs.length < 200) tried.logs.push({ level: "error", text: text.slice(0, 1000) }); };
    addEventListener("error", (event) => { if (ours(event)) note("Uncaught " + failure(event.error)); });
    addEventListener("unhandledrejection", (event) => { if (ours(event)) note("Unhandled rejection: " + words([event.reason])); });
}
})();`,
    body(code, "globalThis.__intenticTry.started", "globalThis.__intenticTry.run = ", ""),
    `(async () => {
const tried = globalThis.__intenticTry;
if (!tried || !tried.started) return { parsed: false, logs: tried ? tried.logs : [] };
const pending = Symbol("pending");
const text = (value) => {
    if (value === undefined) return undefined;
    if (typeof Node !== "undefined" && value instanceof Node) return "<" + String(value.nodeName).toLowerCase() + ">";
    try { const json = JSON.stringify(value); return json === undefined ? String(value) : json; } catch { return String(value); }
};
try {
    // allow(primitive-tiers): this runs in the page, where no import reaches, and a timer left over there holds nothing.
    const value = await Promise.race([tried.run, new Promise((resolve) => setTimeout(() => resolve(pending), ${waitMs}))]);
    // allow(primitive-tiers): this runs in the page, where no import reaches; the settle is a fixed pause.
    await new Promise((resolve) => setTimeout(resolve, ${settleMs}));
    if (value === pending) return { parsed: true, ok: true, pending: true, logs: tried.logs };
    const shown = text(value);
    return { parsed: true, ok: true, value: shown === undefined ? undefined : shown.slice(0, 8000), logs: tried.logs };
} catch (error) {
    return { parsed: true, ok: false, error: tried.failure(error).slice(0, 4000), logs: tried.logs };
}
})()`,
];

/** What a try came to, as the agent reads it: where it ran, how it ended, and what it logged. */
export const triedWords = (outcome: TryOutcome, where: string, runMs: number): string => {
    const said = outcome.logs.map((line) => `  ${line.level.padEnd(5)} ${line.text}`);
    const head = !outcome.parsed
        ? `The script does not parse, so none of it ran.${said.length === 0 ? " Check its brackets and quotes around where you last changed it." : ""}`
        : outcome.pending === true
          ? `It ran on ${where} and was still going after ${runMs / 1000}s.`
          : outcome.ok === true
            ? `It ran on ${where}${outcome.value === undefined ? "." : ` and returned ${outcome.value}`}`
            : `It threw on ${where}:\n${outcome.error ?? ""}`;
    return [head, ...(said.length === 0 ? [] : ["What it logged:", ...said])].join("\n");
};
