// The reading half of the daemon's Pi output repair (pi-output.ts composes it into the extension): helpers on Pi's
// message shapes, the tool name a garbled one spells, the tool calls a text holds outside code (tagged, Qwen's XML,
// the [TOOL_REQUEST] form, a bare call object), the reasoning a text leaked, and a reply that stops short. Pure
// JavaScript on plain values, run inside Pi; pi-output.test.ts loads it on its own.
export const PI_OUTPUT_TEXT_SOURCE = String.raw`
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const parseJson = (text) => {
    try {
        return JSON.parse(text);
    } catch {
        // allow(silent-catch): text that is not JSON is not a call's arguments, which is the answer
        return undefined;
    }
};
const blocksOf = (message) => (message && Array.isArray(message.content) ? message.content : []);
const isCall = (block) => isObject(block) && block.type === "toolCall";
const callsOf = (message) => blocksOf(message).filter(isCall);
const visibleText = (message) =>
    blocksOf(message)
        .filter((block) => isObject(block) && block.type === "text" && typeof block.text === "string")
        .map((block) => block.text)
        .join("")
        .trim();
const shown = (name) => JSON.stringify(String(name).slice(0, 80));
const toolList = (allowed) => (allowed.length <= 30 ? allowed.join(", ") : allowed.slice(0, 30).join(", ") + " and " + (allowed.length - 30) + " more");

// ---- Tool names ----

// Letters and digits alone, lower case: how two spellings of one name compare.
const squash = (name) => String(name).toLowerCase().replace(/[^a-z0-9]/g, "");

// The spellings a garbled name may stand for, the name as written first: without XML around or after it, without a
// functions./tools. prefix or a path before it, without a _tool suffix.
const nameCandidates = (raw) => {
    const out = [];
    const add = (value) => {
        const name = String(value).trim();
        if (name !== "" && !out.includes(name)) {
            out.push(name);
        }
    };
    const name = String(raw).trim();
    add(name);
    const untagged = name.replace(/<\/?[^>]*>/g, " ").trim();
    add(untagged);
    add(untagged.split(/["'<>\s(){}\[\],=]+/).find((part) => part !== "") ?? "");
    for (const seed of [...out]) {
        const unprefixed = seed.replace(/^(?:functions?|tools?|default_api|api)[.:/]+/i, "");
        add(unprefixed);
        add(unprefixed.split(/[.:/]+/).filter((part) => part !== "").pop() ?? "");
    }
    for (const seed of [...out]) {
        add(seed.replace(/[-_ ]?tool$/i, ""));
    }
    return out;
};

// The allowed tool a name spells, or undefined: the same name in another case or with other separators, never a
// merely similar one, and never a guess between two.
const resolveToolName = (raw, allowed) => {
    if (typeof raw !== "string") {
        return undefined;
    }
    if (allowed.includes(raw)) {
        return raw;
    }
    const candidates = nameCandidates(raw);
    const exact = candidates.find((candidate) => allowed.includes(candidate));
    if (exact !== undefined) {
        return exact;
    }
    for (const candidate of candidates) {
        const key = squash(candidate);
        const matches = key === "" ? [] : allowed.filter((name) => squash(name) === key);
        if (matches.length === 1) {
            return matches[0];
        }
    }
    return undefined;
};

// Names other tools go by, for the "Did you mean" of a call that matched none.
const ALIASES = [
    [/^(?:grep|rg|ripgrep|find|ls|glob|search|search_files|list_files|list_dir|list_directory|shell|terminal|run|exec|execute|run_command|run_shell|command|cmd|sh|python)$/, "bash"],
    [/^(?:view|open|cat|read_file|open_file|view_file|get_file|file_read)$/, "read"],
    [/^(?:create|create_file|write_file|save|save_file|new_file|file_write)$/, "write"],
    [/^(?:replace|str_replace|str_replace_editor|patch|apply_patch|edit_file|modify|modify_file|update_file|file_edit)$/, "edit"],
    [/^(?:ask|question|ask_question|ask_human|human)$/, "ask_user"],
];

const editDistance = (a, b) => {
    let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
    for (let i = 1; i <= a.length; i++) {
        const current = [i];
        for (let j = 1; j <= b.length; j++) {
            current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        }
        previous = current;
    }
    return previous[b.length];
};

// The allowed tool a name most likely meant: a known alias, else the nearest spelling within a third of its length.
const suggestTool = (raw, allowed) => {
    const candidates = nameCandidates(raw).map((candidate) => candidate.toLowerCase().replace(/[-\s]+/g, "_"));
    for (const [pattern, tool] of ALIASES) {
        if (allowed.includes(tool) && candidates.some((candidate) => pattern.test(candidate))) {
            return tool;
        }
    }
    let best;
    let bestDistance = Infinity;
    for (const candidate of candidates) {
        const key = squash(candidate);
        for (const name of allowed) {
            const distance = editDistance(key, squash(name));
            if (distance < bestDistance && distance <= Math.max(1, Math.floor(squash(name).length / 3))) {
                best = name;
                bestDistance = distance;
            }
        }
    }
    return best;
};

// What a call to a tool that does not exist gets back in place of Pi's "not found".
const unknownToolText = (name, allowed) => {
    const guess = suggestTool(name, allowed);
    return "There is no tool " + shown(name) + "." + (guess === undefined ? "" : " Did you mean " + shown(guess) + "?") + " Call one of these instead: " + toolList(allowed) + ".";
};

// ---- Tool calls written as text ----

// Spans of a text the model wrote as code (fenced blocks and inline code), which are never read as calls.
const codeRanges = (text) => {
    const ranges = [];
    let open;
    for (const match of text.matchAll(/^[ \t]*(\x60{3,}|~{3,})/gm)) {
        const marker = match[1];
        if (open === undefined) {
            open = { start: match.index, marker };
        } else if (marker[0] === open.marker[0] && marker.length >= open.marker.length) {
            ranges.push([open.start, match.index + match[0].length]);
            open = undefined;
        }
    }
    if (open !== undefined) {
        ranges.push([open.start, text.length]);
    }
    for (const match of text.matchAll(/\x60[^\x60\n]+\x60/g)) {
        ranges.push([match.index, match.index + match[0].length]);
    }
    return ranges;
};
const inRanges = (ranges, index) => ranges.some(([start, end]) => index >= start && index < end);

// One past the brace that closes the JSON object opening at start, or -1 when it never closes.
const objectEnd = (text, start) => {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = start; index < text.length; index++) {
        const char = text[index];
        if (inString) {
            if (escaped) {
                escaped = false;
            } else if (char === "\\") {
                escaped = true;
            } else if (char === '"') {
                inString = false;
            }
            continue;
        }
        if (char === '"') {
            inString = true;
        } else if (char === "{") {
            depth++;
        } else if (char === "}") {
            depth--;
            if (depth === 0) {
                return index + 1;
            }
        }
    }
    return -1;
};

// A parsed object as a call, in the shapes models write one in ({name, arguments}, {name, parameters}, {tool, args},
// OpenAI's {function: {name, arguments}}, arguments as JSON text); undefined for an object that is not one. A bare
// object must name its arguments to count, since plain JSON with a "name" is common.
const callOf = (value, requireArguments) => {
    if (!isObject(value)) {
        return undefined;
    }
    const inner = isObject(value.function) ? value.function : value;
    const name = [inner.name, inner.tool, inner.tool_name].find((field) => typeof field === "string" && field.trim() !== "");
    const key = ["arguments", "parameters", "args", "input"].find((field) => inner[field] !== undefined);
    if (name === undefined || (requireArguments && key === undefined)) {
        return undefined;
    }
    let args = key === undefined ? {} : inner[key];
    if (typeof args === "string") {
        args = parseJson(args);
    }
    return { name: name.trim(), args: isObject(args) ? args : undefined };
};

const parameterValue = (raw) => {
    const value = raw.replace(/^\r?\n/, "").replace(/\r?\n$/, "");
    const trimmed = value.trim();
    if (/^[\[{]/.test(trimmed)) {
        const parsed = parseJson(trimmed);
        if (parsed !== undefined) {
            return parsed;
        }
    }
    return value;
};

// <function=NAME> with <parameter=KEY>VALUE</parameter> pairs or a JSON body, up to </function>.
const functionTag = (text, start, bodyStart, rawName) => {
    const closeAt = text.toLowerCase().indexOf("</function>", bodyStart);
    const body = text.slice(bodyStart, closeAt < 0 ? text.length : closeAt);
    const end = closeAt < 0 ? text.length : closeAt + "</function>".length;
    const trimmed = body.trim();
    if (trimmed.startsWith("{")) {
        const value = parseJson(trimmed);
        return { start, end, name: rawName, args: isObject(value) ? value : undefined, tagged: true };
    }
    const args = {};
    const rest = body.replace(/<parameter=([^>\s]{1,120})>([\s\S]*?)<\/parameter>/gi, (_whole, key, value) => {
        args[key] = parameterValue(value);
        return "";
    });
    return { start, end, name: rawName, args: rest.trim() === "" ? args : undefined, tagged: true };
};

// <tool_call>{json}</tool_call> (and <tool_use>, <function_call>, [TOOL_REQUEST]…[END_TOOL_REQUEST]); a closing tag may
// be missing at the end of the text, and Qwen's <tool_call><function=…>…</function></tool_call> is read as its function.
const jsonTag = (text, start, bodyStart, close) => {
    const lowered = text.toLowerCase();
    const closeAt = lowered.indexOf(close, bodyStart);
    const closedEnd = closeAt < 0 ? text.length : closeAt + close.length;
    const pastClose = (end) => {
        const gap = /^\s*/.exec(text.slice(end))[0].length;
        return lowered.startsWith(close, end + gap) ? end + gap + close.length : end;
    };
    const inner = /^\s*<function=([^>\s]{1,120})>/i.exec(text.slice(bodyStart));
    if (inner !== null) {
        const call = functionTag(text, start, bodyStart + inner[0].length, inner[1]);
        return { ...call, end: pastClose(call.end) };
    }
    const brace = text.indexOf("{", bodyStart);
    if (brace < 0 || (closeAt >= 0 && brace > closeAt) || text.slice(bodyStart, brace).trim() !== "") {
        return { start, end: closedEnd, name: undefined, args: undefined, tagged: true };
    }
    const end = objectEnd(text, brace);
    if (end < 0) {
        return { start, end: closedEnd, name: undefined, args: undefined, tagged: true };
    }
    const call = callOf(parseJson(text.slice(brace, end)), false);
    return { start, end: pastClose(end), name: call && call.name, args: call && call.args, tagged: true };
};

// The calls a text holds outside code: tagged ones, and a bare call object on lines of its own. Each with its span,
// the name as written and its arguments (undefined where they do not parse).
const textCalls = (text) => {
    const guarded = codeRanges(text);
    const found = [];
    const taken = (index) => found.some((call) => index >= call.start && index < call.end);
    for (const match of text.matchAll(/<(tool_call|tool_use|function_call)>|<function=([^>\s]{1,120})>|\[TOOL_REQUEST\]/gi)) {
        const start = match.index;
        if (inRanges(guarded, start) || taken(start)) {
            continue;
        }
        const bodyStart = start + match[0].length;
        if (match[2] !== undefined) {
            found.push(functionTag(text, start, bodyStart, match[2]));
        } else {
            found.push(jsonTag(text, start, bodyStart, match[1] === undefined ? "[end_tool_request]" : "</" + match[1].toLowerCase() + ">"));
        }
    }
    for (const match of text.matchAll(/^[ \t]*\{/gm)) {
        const brace = match.index + match[0].length - 1;
        if (inRanges(guarded, brace) || taken(brace)) {
            continue;
        }
        const end = objectEnd(text, brace);
        if (end < 0 || !/^[ \t]*(?:\r?\n|$)/.test(text.slice(end))) {
            continue;
        }
        const call = callOf(parseJson(text.slice(brace, end)), true);
        if (call !== undefined) {
            found.push({ start: match.index, end, name: call.name, args: call.args, tagged: false });
        }
    }
    return found.sort((a, b) => a.start - b.start);
};

const newCallId = () => "call_" + (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function" ? globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 24) : String(Math.random()).slice(2));

// A message's content with the text calls cut out of its text and run as calls after it.
const promoteCalls = (content, found) => {
    const out = [];
    const calls = [];
    for (const [index, block] of content.entries()) {
        const spans = found.get(index);
        if (spans === undefined) {
            out.push(block);
            continue;
        }
        let text = block.text;
        for (const span of [...spans].reverse()) {
            text = text.slice(0, span.start) + text.slice(span.end);
            calls.push({ type: "toolCall", id: newCallId(), name: span.name, arguments: span.args });
        }
        text = text.trim();
        if (text !== "") {
            out.push({ ...block, text });
        }
    }
    return [...out, ...calls.reverse()];
};

// ---- Leaked reasoning ----

// A text's leaked reasoning (paired think tags, one opening the text and never closed, one closed that the server's
// template opened) apart from what it says, or undefined when it has none. Tags inside code are left alone.
const stripThink = (text) => {
    const thoughts = [];
    const guarded = codeRanges(text);
    let visible = text.replace(/<(think|thinking|reasoning|thought)>([\s\S]*?)<\/\1>/gi, (whole, _tag, inner, offset) => {
        if (inRanges(guarded, offset)) {
            return whole;
        }
        thoughts.push(inner);
        return "";
    });
    const open = /<(think|thinking|reasoning|thought)>/i.exec(visible);
    if (open !== null && visible.slice(0, open.index).trim() === "" && !inRanges(codeRanges(visible), open.index)) {
        thoughts.push(visible.slice(open.index + open[0].length));
        visible = visible.slice(0, open.index);
    }
    const orphan = /<\/(think|thinking|reasoning|thought)>/i.exec(visible);
    if (orphan !== null && !inRanges(codeRanges(visible), orphan.index)) {
        thoughts.push(visible.slice(0, orphan.index));
        visible = visible.slice(orphan.index + orphan[0].length);
    }
    if (thoughts.length === 0) {
        return undefined;
    }
    return {
        visible: visible.trim(),
        thinking: thoughts
            .map((thought) => thought.trim())
            .filter((thought) => thought !== "")
            .join("\n\n"),
    };
};

// The content with every text block's leaked reasoning moved into a thinking block before it, or undefined.
const stripThinkBlocks = (content) => {
    let changed = false;
    const out = [];
    for (const block of content) {
        const split = isObject(block) && block.type === "text" && typeof block.text === "string" ? stripThink(block.text) : undefined;
        if (split === undefined) {
            out.push(block);
            continue;
        }
        changed = true;
        if (split.thinking !== "") {
            out.push({ type: "thinking", thinking: split.thinking });
        }
        if (split.visible !== "") {
            out.push({ ...block, text: split.visible });
        }
    }
    return changed ? out : undefined;
};

// ---- A reply that stops short ----

// Ends on a first-person announcement of an action ("I'll now edit src/sum.js.", "Let me check the config:"); a dot
// inside a word (a file name) does not end the sentence.
const ANNOUNCES = /(?:^|[.!?:\n]\s*)(?:(?:ok(?:ay)?|alright|great|good|now|next|first|then|so)[,!.]?\s+)*(?:let me|let's|let us|i['’]ll|i will|i['’]m going to|i am going to|i['’]m about to|i need to|going to)\s+(?:now\s+|first\s+|next\s+|go ahead and\s+|quickly\s+)*(?:check|look|read|open|view|inspect|examine|explore|investigate|search|find|grep|list|locate|scan|run|execute|test|try|edit|update|fix|change|modify|patch|replace|rename|create|write|add|remove|delete|install|implement|apply|make|start|begin|set up|verify|review|call|use|fetch|move|copy|refactor|build|compile)\b(?:[^.!?\n]|[.!?](?=\S)){0,160}[.:…]*\s*$/i;
// Ends mid-sentence: on a colon, a comma, an opening bracket, or a word that cannot end one.
const FRAGMENT = /(?:[:,;(\[{]|\b(?:and|or|but|the|a|an|to|of|with|for|in|on|by|from|into|then|so|because|that|which|is|are)\b)\s*$/i;
const STALL_MAX_CHARS = 1500;

const stalls = (text) => text.length <= STALL_MAX_CHARS && !text.endsWith("?") && (ANNOUNCES.test(text) || FRAGMENT.test(text));
`;
