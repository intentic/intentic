// The loop guards of the daemon's Pi output repair (pi-output.ts composes them into the extension): a failing call, or
// a cycle of up to four calls, that keeps coming back the same way, and a stream that keeps writing the same text.
// Pure JavaScript on plain values, run inside Pi; pi-output.test.ts loads it on its own.
export const PI_OUTPUT_LOOPS_SOURCE = String.raw`
// The repeat of an identical failing call (or of a cycle of up to four calls) that gets a note, and the one stopped.
const REPEAT_NOTE_AT = 3;
const REPEAT_STOP_AT = 6;
const REPEAT_PERIODS = 4;
const REPEAT_HISTORY = 64;
// Runaway repetition: the first check, then one every so many characters, over the stream's tail.
const RUNAWAY_FIRST_CHECK = 4000;
const RUNAWAY_EVERY = 2000;
const RUNAWAY_TAIL = 32000;
const RUNAWAY_WINDOW = 60;
const RUNAWAY_REPEATS = 5;
const RUNAWAY_MARK = "[Repetitive output stopped]";
const RUNAWAY_NOTICE = "Repetitive output stopped: the model kept writing the same text, so its reply was cut off.";

// ---- Repeated failing calls ----

const stable = (value) => {
    if (Array.isArray(value)) {
        return "[" + value.map(stable).join(",") + "]";
    }
    if (isObject(value)) {
        return "{" + Object.keys(value).sort().map((key) => JSON.stringify(key) + ":" + stable(value[key])).join(",") + "}";
    }
    return JSON.stringify(value) ?? "null";
};
const signatureOf = (name, args) => String(name) + "\u0000" + stable(args ?? {});
const resultTextOf = (content) =>
    (Array.isArray(content) ? content : [])
        .map((block) => (isObject(block) && typeof block.text === "string" ? block.text : JSON.stringify(block)))
        .join("\n")
        .slice(0, 4000);

// How many identical laps of this period the history ends on (the same calls with the same results), counting only a
// loop with a failure in it; a period over one counts only a cycle of different calls.
const lapsOf = (history, period) => {
    const n = history.length;
    if (n < period) {
        return 0;
    }
    const lap = history.slice(n - period);
    if (!lap.some((entry) => entry.failed) || (period > 1 && new Set(lap.map((entry) => entry.sig)).size === 1)) {
        return 0;
    }
    let laps = 1;
    for (;;) {
        const base = n - period * (laps + 1);
        if (base < 0) {
            break;
        }
        let equal = true;
        for (let i = 0; i < period; i++) {
            const a = history[base + i];
            const b = lap[i];
            if (a.sig !== b.sig || a.result !== b.result) {
                equal = false;
                break;
            }
        }
        if (!equal) {
            break;
        }
        laps++;
    }
    return laps;
};

// The loop the history now ends on, if it has come round often enough for a note.
const loopToNote = (history) => {
    for (let period = 1; period <= REPEAT_PERIODS; period++) {
        const laps = lapsOf(history, period);
        if (laps >= REPEAT_NOTE_AT) {
            return { period, laps };
        }
    }
    return undefined;
};

// Whether a call would go round a failing loop for the REPEAT_STOP_AT-th time.
const loopsTooOften = (history, signature) => {
    for (let period = 1; period <= REPEAT_PERIODS; period++) {
        const n = history.length;
        if (n >= period && history[n - period].sig === signature && lapsOf(history, period) >= REPEAT_STOP_AT - 1) {
            return true;
        }
    }
    return false;
};

const repeatNote = ({ period, laps }) =>
    period === 1
        ? "Stop repeating this call: it failed the same way " + laps + " times, so change the arguments or try another approach."
        : "Stop repeating these " + period + " calls: they came back the same way " + laps + " times, so change your approach.";

// ---- Runaway repetition ----

// The unit a text repeats, when repetition is most of it (a line, a 60-character window, or an exact period), else
// undefined. Distinct lines with a shared prefix are not a loop.
const repeatedUnit = (text) => {
    if (text.length < RUNAWAY_WINDOW * RUNAWAY_REPEATS) {
        return undefined;
    }
    const counts = new Map();
    let lines = 0;
    for (const line of text.split(/\r\n|[\r\n]/)) {
        const normalized = line.trim();
        if (normalized !== "") {
            counts.set(normalized, (counts.get(normalized) ?? 0) + 1);
            lines++;
        }
    }
    if (lines >= RUNAWAY_REPEATS && counts.size > lines / 2) {
        return undefined;
    }
    const half = text.length / 2;
    let best;
    let bestChars = 0;
    for (const [line, count] of counts) {
        if (count >= RUNAWAY_REPEATS && line.length * count > bestChars) {
            best = line;
            bestChars = line.length * count;
        }
    }
    if (best !== undefined && bestChars >= half) {
        return best;
    }
    const windows = new Map();
    const needed = Math.max(RUNAWAY_REPEATS, Math.ceil(half / RUNAWAY_WINDOW));
    for (let start = 0; start <= text.length - RUNAWAY_WINDOW; start++) {
        const window = text.slice(start, start + RUNAWAY_WINDOW);
        const previous = windows.get(window);
        if (previous !== undefined && start < previous.end) {
            continue;
        }
        const count = (previous === undefined ? 0 : previous.count) + 1;
        if (count >= needed) {
            return window;
        }
        windows.set(window, { count, end: start + RUNAWAY_WINDOW });
    }
    const lastStart = text.length - RUNAWAY_WINDOW;
    const step = Math.max(1, Math.ceil(lastStart / 31));
    for (let sample = 0; sample <= 31; sample++) {
        const start = Math.min(sample * step, lastStart);
        const anchor = text.slice(start, start + RUNAWAY_WINDOW);
        let match = start;
        for (let attempt = 0; attempt < 8; attempt++) {
            match = text.indexOf(anchor, match + 1);
            if (match < 0) {
                break;
            }
            const period = match - start;
            let left = start;
            let right = start + RUNAWAY_WINDOW;
            while (left > 0 && text[left - 1] === text[left - 1 + period]) {
                left--;
            }
            while (right + period < text.length && text[right] === text[right + period]) {
                right++;
            }
            const coverage = right + period - left;
            if (coverage >= RUNAWAY_REPEATS * period && coverage >= half) {
                return text.slice(left, left + period);
            }
        }
        if (start === lastStart) {
            break;
        }
    }
    return undefined;
};

// Watches one streamed block: true once its tail is runaway repetition.
const createWatch = () => {
    let tail = "";
    let seen = 0;
    let next = RUNAWAY_FIRST_CHECK;
    let stopped = false;
    return (delta) => {
        if (stopped) {
            return true;
        }
        tail = (tail + delta).slice(-RUNAWAY_TAIL);
        seen += delta.length;
        if (seen < next) {
            return false;
        }
        next = seen + RUNAWAY_EVERY;
        stopped = repeatedUnit(tail) !== undefined;
        return stopped;
    };
};

// A runaway text kept up to the start of its second lap, with the mark after it.
const cutRunawayText = (text) => {
    const unit = repeatedUnit(text.slice(-RUNAWAY_TAIL));
    let end = text.length;
    if (unit !== undefined && unit !== "") {
        const first = text.indexOf(unit);
        const second = first < 0 ? -1 : text.indexOf(unit, first + unit.length);
        if (second > 0) {
            end = second;
        }
    }
    return text.slice(0, end).trimEnd() + "\n\n" + RUNAWAY_MARK;
};

// The content with every runaway text or thinking block cut and the calls after one dropped, or undefined. A block the
// stream already flagged is cut; any other is checked whole, for a server that sent it in one piece.
const cutRunaway = (content, flagged) => {
    let cut = false;
    const out = [];
    for (const [index, block] of content.entries()) {
        const field = isObject(block) && block.type === "text" ? "text" : isObject(block) && block.type === "thinking" ? "thinking" : undefined;
        const text = field === undefined ? undefined : block[field];
        const runaway = typeof text === "string" && (flagged.has(index) || (text.length >= RUNAWAY_FIRST_CHECK && repeatedUnit(text.slice(-RUNAWAY_TAIL)) !== undefined));
        if (!runaway) {
            out.push(block);
            continue;
        }
        cut = true;
        out.push({ ...block, [field]: cutRunawayText(text) });
    }
    return cut ? out.filter((block) => !isCall(block)) : undefined;
};
`;
