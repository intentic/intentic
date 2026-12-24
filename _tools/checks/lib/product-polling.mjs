// What product-polling.mjs reads a product source file for, kept callable on bare text so its suite can feed it some: a
// timer that wakes the program to look whether something changed. Four shapes, each read by pattern:
//
// - interval: a repeating timer: `setInterval(`, a call of the editor's `usePoll`/`usePollWhile` or of VueUse's
//   interval helpers, Rust's `tokio::time::interval(`.
// - sleep-loop: a loop whose own body waits on a timer before it looks again: `await sleep(`/`delay(`/`wait(<ms>)`, a
//   `new Promise((r) => setTimeout(r, …))`, timers/promises' `setTimeout`, Rust's and Blood's `sleep(`, a shell `sleep` inside a
//   `while`/`until`/`for` loop. Anchored to the loop's line, once per loop.
// - rearming-timeout: a named function that hands itself to `setTimeout` (`setTimeout(tick, …)`,
//   `setTimeout(() => this.poll(), …)`), which is setInterval spelled by hand.
// - refetch-interval: a data-fetching option that refetches on a clock (`refetchInterval`, `pollInterval`,
//   `pollingInterval`) set to a number, a constant or a ternary of them.
//
// What is not read as a poll, to keep a finding worth reading:
// - one `setTimeout` outside a loop, which is a deadline;
// - a zero wait (`sleep(0)`, `setTimeout(r, 0)`), which yields to the event loop;
// - a wait inside a loop driven by events: a `for await` over a stream, a Rust `while let … .await`, a shell
//   `while read`, a timer raced against something else (`Promise.race`, a Rust `select!`), which is a deadline or a pace
//   tied to that event;
// - a wait in a loop over a collection (`for (const x of items)`, Rust's `for x in items` but not over a range), which
//   paces work that ends with the collection;
// - a re-arm whose delay is reckoned from a deadline (`Math.max`, `Date.now()`, a subtraction, a `remaining`), which
//   fires when something is due, or whose call passes a literal (`markCopied(undefined)`), which is the function's
//   other step rather than the same one again;
// - a function or computed handed to `refetchInterval`, which decides per state.
//
// Read line by line with braces counted, as lib/timing-hazards.mjs reads a test, so a wait is placed in the loop or
// function around it. A JS file is read with its comments and literals blanked first (lib/code-mask.mjs), which keeps a
// page script embedded in a template, or a doc comment quoting `setInterval`, from reading as code; a Rust or Blood file
// through lib/rust-mask.mjs (they write comments and literals alike); a shell file line by line with timing-hazards' codeOf, here-documents skipped.
import { codeOf as maskedJs } from "./code-mask.mjs";
import { maskedRust } from "./rust-mask.mjs";
import { codeOf } from "./timing-hazards.mjs";

export const RULE_WHY = {
    interval: "a repeating timer wakes the program whether or not anything changed; react to the event that changes the data",
    "sleep-loop": "a loop that sleeps between looks is a poll; wait on the event, the watcher or the child's exit instead",
    "rearming-timeout": "a function that re-arms its own timeout is an interval by hand; react to the event that changes the data",
    "refetch-interval": "a query refetched on a clock asks the server whether anything changed; push the change, or refetch on the event that makes new data likely",
};

/* WHICH FILES ARE PRODUCT. */

// The parts that ship: the daemon, the editor and apps, the host CLIs, the device agents, the shared libraries, the
// extensions, the platform, the agent tools. `_tools` (CI, checks, harnesses) and `_site` (the website) do not run on a
// user's machine.
const PRODUCT_AREAS = ["_sandbox", "_editor", "_hosts", "_devices", "_shared", "_extensions", "_platform", "_agent-tools"];

// Not product: tests and what only they run (suites, `*.testing.*` harnesses, Rust's `tests.rs` modules, fixtures,
// stand-ins, `e2e-*` drivers, benches, examples, stories), build output and vendored trees, and a package's own build
// and dev tooling (a `scripts/` folder outside its `src/`, a bundler, test-runner or tool config, a `dev*` harness, a
// `.d.ts`). A poll there costs a developer's or CI's machine, never a user's, and the timing-hazards check already reads
// test code. A folder named `harness/`, `build/` or `public/` is not left out: the agent harness, the hosted build and
// the daemon's public files are product.
const NOT_PRODUCT = [
    /\.(?:test|spec|testing|bench|stories|story|fixture)\.[^/]+$/u,
    /(?:^|\/)(?:tests?|[\w-]+_tests?)\.(?:rs|blood)$/u,
    /(?:^|\/)(?:tests?|__tests__|__mocks__|e2e|testing|fixtures?|mocks?|[\w-]*bench(?:es)?|cast-win-programs|examples?|stories|\.storybook)\//u,
    /(?:^|\/)e2e[-.][^/]*$/u,
    /(?:^|\/)(?:node_modules|dist|target|\.turbo|\.cache|generated|vendor)\//u,
    /^(?:[^/]+\/)*refs\//u,
    /^(?:(?!\/src\/).)*\/scripts\//u,
    /(?:^|\/)(?:[^/]*\.config|vite|vitest|playwright|tailwind|postcss|webpack|rollup|tsup)\.[^/]*$/u,
    /(?:^|\/)dev(?:[A-Z]|-)[^/]*\.[cm]?[jt]s$/u,
    /\.d\.[cm]?ts$/u,
    /\.min\.js$/u,
];

// A shell script ships only from a filesystem tree an image is built from, a `bin/` folder, the desktop app's bundle or
// an image's entrypoint; every other one in these parts builds, tests, deploys or boots something for a developer
// (`_hosts/os-image/view.sh`, `_hosts/ic/engine/build.sh`).
const SHIPPED_SHELL = /(?:^|\/)(?:rootfs|bin|src-tauri)\/|(?:^|\/)[\w-]*entrypoint[\w-]*(?:\.sh)?$/u;

const JS_SOURCE = /\.(?:[cm]?[jt]sx?|vue|svelte)$/u;
const SHELL_SOURCE = /\.(?:sh|bash)$/u;
const SHELL_SHEBANG = /^#!\s*\S*\b(?:env\s+)?(?:ba|da|z)?sh\b/u;
const extensionless = (path) => !path.slice(path.lastIndexOf("/") + 1).includes(".");
const shellNamed = (path) => SHELL_SOURCE.test(path) || extensionless(path);

/** Whether `path` sits where product code lives and is not a test, a build script or output. */
export const isProductPath = (path) =>
    PRODUCT_AREAS.some((area) => path.startsWith(`${area}/`)) && !NOT_PRODUCT.some((pattern) => pattern.test(path)) && (!shellNamed(path) || SHIPPED_SHELL.test(path));

/** Whether the name alone may hold a language this reads: a JS, Rust, Blood or shell source, or an extensionless script. */
export const mayHoldSource = (path) => JS_SOURCE.test(path) || path.endsWith(".rs") || path.endsWith(".blood") || shellNamed(path);

/** The language of one file, `"js"`, `"rust"`, `"blood"` or `"shell"`, or undefined for any other. */
export const languageOf = (path, text) => {
    if (JS_SOURCE.test(path)) {
        return "js";
    }
    if (path.endsWith(".rs")) {
        return "rust";
    }
    if (path.endsWith(".blood")) {
        return "blood";
    }
    return SHELL_SOURCE.test(path) || (extensionless(path) && SHELL_SHEBANG.test(text)) ? "shell" : undefined;
};

/* WHAT EVERY LANGUAGE SHARES: a stack of open frames, `{ kind, at }`, and the loop a wait belongs to. */

const countBraces = (stack, code, frame) => {
    for (const char of code) {
        if (char === "{") {
            stack.push(frame);
        } else if (char === "}") {
            stack.pop();
        }
    }
};

// The loop whose own step a wait is, read from the top of the stack down past plain blocks: none when a function, an
// event-driven loop, a `select!`, a promise's executor or a test is met first.
const loopAround = (stack, from = stack.length) => {
    for (let at = from - 1; at >= 0; at--) {
        const { kind } = stack[at];
        if (kind === "loop") {
            return stack[at];
        }
        if (kind !== "block") {
            return undefined;
        }
    }
    return undefined;
};

const escape = (name) => name.replace(/\$/gu, String.raw`\$`);

/* JS, TS, VUE, SVELTE. */

// A Vue or Svelte file's script blocks, every other line emptied so a line is still its line.
const scriptsOf = (text) => {
    let inside = false;
    return text
        .split("\n")
        .map((line) => {
            const opens = !inside && /^\s*<script\b[^>]*>\s*$/u.test(line);
            const closes = inside && /^\s*<\/script>/u.test(line);
            const kept = inside && !closes ? line : "";
            inside = opens || (inside && !closes);
            return kept;
        })
        .join("\n");
};

// Whether a file can hold any shape at all, so most files cost one regex.
const JS_MAY_POLL = /setTimeout|setInterval|use(?:Interval|TimeoutPoll|Poll)|[sS]leep|[dD]elay|wait\s*\(|pause\s*\(|Interval\s*:/u;
const JS_INTERVAL = /(?<![\w$])(?:setInterval|useIntervalFn|useInterval|useTimeoutPoll|usePollWhile|usePoll)\s*\(/u;
// A loop's header at the start of a line, labelled or not, after the `}` that closes a block before it.
const JS_LOOP = /^\s*(?:\}\s*)?(?:[\w$]+\s*:\s*)?(?:while\s*\(|for\s*\(|do\s*(?:\{|$))/u;
const JS_EVENT_LOOP = /^\s*(?:\}\s*)?(?:[\w$]+\s*:\s*)?for\s+await\s*\(/u;
const JS_COLLECTION_LOOP = /^\s*(?:\}\s*)?(?:[\w$]+\s*:\s*)?for\s*\(\s*(?:const|let|var)\s[^;]*?\s(?:of|in)\s/u;
// One wait on a timer, awaited: a sleep or delay helper (`sleep`, `Bun.sleep`, `abortableSleep`, `delay`), a `wait` or
// `pause` given a number or a constant, timers/promises' `setTimeout`, and a promise a timer resolves.
const JS_WAIT = new RegExp(
    [
        String.raw`\bawait\s+(?:[\w$]+\.)*(?:sleep(?:Ms|For|Until)?|[\w$]*Sleep|delay|[\w$]+Delay|setTimeoutPromise|setTimeout)\s*\(`,
        String.raw`\bawait\s+(?:[\w$]+\.)*(?:wait|pause)\(\s*(?:\d|[A-Z][A-Z0-9_]*\b)`,
        String.raw`\bnew Promise\s*(?:<[^>]*>)?\(\s*\(?\s*([\w$]+)[^)=]*\)?\s*=>\s*\{?\s*(?:[\w$.]+\s*=\s*)?(?:globalThis\.|window\.)?setTimeout\(\s*(?:\1\b|\(\)\s*=>\s*\{?\s*\1\()`,
    ].join("|"),
    "u",
);
const JS_ZERO_WAIT = /(?:[sS]leep|[dD]elay|setTimeout)\(\s*(?:[\w$]+\s*,\s*)?0\s*[,)]/u;
// A promise's executor opened on its own line, so a `setTimeout(resolve, …)` on a later one is that promise's wait.
const JS_PROMISE = /\bnew Promise\s*(?:<[^>]*>)?\(\s*(?:async\s*)?\(?\s*([\w$]+)[^)=]*\)?\s*=>\s*\{\s*$/u;
// A wait raced against something else is a deadline on that thing.
const JS_RACE = /\b(?:race|any)\s*\(/u;
const REFETCH =
    /(?<![\w$])(?:refetchInterval|pollInterval|pollingInterval)\s*:\s*(?!false\b|undefined\b|null\b|0\s*[,}]|\(|async\b|function\b|computed\s*\(|ref\s*\(|toRef\s*\(|number\b|[\w$]+\s*=>)\S/u;

const KEYWORDS = new Set(["if", "for", "while", "switch", "catch", "function", "return", "with", "else", "do", "try", "finally", "constructor", "super"]);

// The name of the function a line opens, or undefined: `function tick(`, `const tick = async () =>`, a class field
// arrow, an object's `tick: () =>`, a method `tick() {`.
const FUNCTION_NAMES = [
    /\bfunction\s*\*?\s*([\w$]+)\s*[<(]/u,
    /^\s*(?:export\s+)?(?:(?:const|let|var)\s+|(?:(?:public|private|protected|static|readonly|override)\s+)*)#?([\w$]+)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:\([^)]*\)|[\w$]+)\s*(?::\s*[^=]+)?=>/u,
    /^\s*#?([\w$]+)\s*:\s*(?:async\s+)?(?:\([^)]*\)|[\w$]+)\s*=>/u,
    /^\s*(?:(?:public|private|protected|static|async|override|get|set)\s+)*#?([\w$]+)\s*(?:<[^>]*>)?\([^)]*\)\s*(?::\s*[^{]+)?\{\s*$/u,
];

const namedFunctionOf = (code) => {
    const name = FUNCTION_NAMES.reduce((found, pattern) => found ?? pattern.exec(code)?.[1], undefined);
    return name === undefined || KEYWORDS.has(name) ? undefined : name;
};

// A re-arm that is not a poll: its delay reckoned from a deadline, or its call given a literal.
const DEADLINE_DELAY = /\bMath\.(?:max|min)\(|\.now\(\)|\s-\s|\b(?:remaining|left|due|wait)\b/u;
const LITERAL_ARGUMENT = /^\s*(?:undefined|null|true|false|\d|["'`])/u;

// Whether a line hands function `name` back to setTimeout at a fixed delay: `setTimeout(name, …)`,
// `setTimeout(this.name, …)`, `setTimeout(() => name(…), …)`, `setTimeout(() => void this.#name(), …)`.
const rearms = (code, name) => {
    const self = String.raw`(?:this\.)?#?${escape(name)}`;
    const call = new RegExp(String.raw`(?<![\w$])setTimeout\(\s*(?:${self}\b(?!\s*\()|(?:async\s*)?\(\s*\)\s*=>\s*\{?\s*(?:void\s+|await\s+)*${self}\s*\(([^)]*)\))`, "u").exec(code);
    return call !== null && !LITERAL_ARGUMENT.test(call[1] ?? "") && !DEADLINE_DELAY.test(code.slice(call.index + call[0].length));
};

// The loop a wait on this line polls in, if any: this line's own loop, or the one around the line (around the promise
// a `setTimeout(resolve, …)` settles, for a promise opened above).
const jsPolledLoop = (code, at, stack) => {
    const promise = stack.findLastIndex((frame) => frame.kind === "promise");
    const settles = promise !== -1 && new RegExp(String.raw`(?<![\w$])setTimeout\(\s*${escape(stack[promise].resolver)}\b`, "u").test(code);
    if ((!JS_WAIT.test(code) && !settles) || JS_RACE.test(code) || JS_ZERO_WAIT.test(code)) {
        return undefined;
    }
    return JS_LOOP.test(code) && !JS_COLLECTION_LOOP.test(code) && !JS_EVENT_LOOP.test(code) ? { at } : loopAround(stack, settles ? promise : stack.length);
};

// What the braces this line opens are: a loop's body (a collection's loop paces, a `for await` waits on events), a
// promise's executor, a function's, or a plain block.
const jsFrameOf = (code, at, name) => {
    if (JS_EVENT_LOOP.test(code)) {
        return { kind: "event-loop", at };
    }
    if (JS_LOOP.test(code)) {
        return { kind: JS_COLLECTION_LOOP.test(code) ? "block" : "loop", at };
    }
    const resolver = JS_PROMISE.exec(code)?.[1];
    if (resolver !== undefined) {
        return { kind: "promise", at, resolver };
    }
    return name !== undefined || /=>\s*\{|\bfunction\b[^{]*\{/u.test(code) ? { kind: "function", at, name } : { kind: "block", at };
};

const jsFindings = (path, text, add) => {
    if (!JS_MAY_POLL.test(text)) {
        return;
    }
    const stack = [];
    maskedJs(/\.(?:vue|svelte)$/u.test(path) ? scriptsOf(text) : text)
        .split("\n")
        .forEach((code, at) => {
            const name = namedFunctionOf(code);
            if (JS_INTERVAL.test(code)) {
                add("interval", at);
            }
            if (REFETCH.test(code)) {
                add("refetch-interval", at);
            }
            const loop = jsPolledLoop(code, at, stack);
            if (loop !== undefined) {
                add("sleep-loop", loop.at);
            }
            const around = stack.findLast((frame) => frame.name !== undefined)?.name;
            if (code.includes("setTimeout(") && [name, around].some((candidate) => candidate !== undefined && rearms(code, candidate))) {
                add("rearming-timeout", at);
            }
            countBraces(stack, code, jsFrameOf(code, at, name));
        });
};

/* RUST. */

const RUST_MAY_POLL = /interval|sleep/u;
const RUST_INTERVAL = /(?<![\w$])(?:tokio::)?time::interval(?:_at)?\s*\(/u;
const RUST_BARE_INTERVAL = /(?<![\w$.:])interval(?:_at)?\s*\(/u;
const RUST_USES_INTERVAL = /\buse\s+tokio::time::(?:\{[^}]*\binterval(?:_at)?\b|interval(?:_at)?\b)/u;
const RUST_SLEEP = /(?<![\w$.])(?:\w+::)*sleep(?:_until)?\s*\(/u;
// `loop` is an expression too, so its value may be bound (`let x = loop {`, `events = loop {`) or returned.
const RUST_LOOP = /^\s*(?:'\w+:\s*)?(?:(?:(?:let\s+(?:mut\s+)?)?[\w.]+(?:\s*:\s*[^=]+)?\s*=\s*|break\s+|return\s+)?loop\s*\{|while\b|for\b[^{]*\bin\b)/u;
const RUST_EVENT_LOOP = /^\s*(?:'\w+:\s*)?while\s+let\b.*\.await\b/u;
// A `for` over a collection paces it; over a range (`0..TRIES`) it is a retry.
const RUST_COLLECTION_LOOP = /^\s*(?:'\w+:\s*)?for\b(?:(?!\.\.)[^{])*\{/u;
const RUST_SELECT = /\bselect!\s*\{/u;
// A closure, an async block or a function: its body runs elsewhere or later, not as the loop's own step.
const RUST_FUNCTION = /\|[^|]*\|\s*(?:->\s*[^{]+)?\{|\basync\s+(?:move\s+)?\{|\bfn\s+\w+/u;
const RUST_TEST_ATTRIBUTE = /^\s*#\[(?:cfg\(test\)|test\b|tokio::test\b|[\w:]*::test\b)/u;

const rustFrameOf = (code, at) => {
    if (RUST_EVENT_LOOP.test(code)) {
        return { kind: "event-loop", at };
    }
    if (RUST_LOOP.test(code)) {
        return { kind: RUST_COLLECTION_LOOP.test(code) ? "block" : "loop", at };
    }
    if (RUST_SELECT.test(code)) {
        return { kind: "select", at };
    }
    return { kind: RUST_FUNCTION.test(code) ? "function" : "block", at };
};

const rustLine = (code, at, stack, usesInterval, add) => {
    if (RUST_INTERVAL.test(code) || (usesInterval && RUST_BARE_INTERVAL.test(code) && !/\bfn\s+interval/u.test(code))) {
        add("interval", at);
    }
    if (RUST_SLEEP.test(code) && !/\bfn\s+sleep/u.test(code)) {
        const here = RUST_LOOP.test(code) && code.includes("{") && rustFrameOf(code, at).kind === "loop";
        const loop = here ? { at } : loopAround(stack);
        if (loop !== undefined) {
            add("sleep-loop", loop.at);
        }
    }
};

const rustFindings = (text, add) => {
    if (!RUST_MAY_POLL.test(text)) {
        return;
    }
    const lines = maskedRust(text).split("\n");
    const usesInterval = RUST_USES_INTERVAL.test(text);
    const stack = [];
    // A test attribute marks the next item, whose braces hold test code to the item's end.
    let testNext = false;
    lines.forEach((code, at) => {
        if (RUST_TEST_ATTRIBUTE.test(code)) {
            testNext = true;
            return;
        }
        const inTest = testNext || stack.some((frame) => frame.kind === "test");
        if (!inTest) {
            rustLine(code, at, stack, usesInterval, add);
        }
        const opens = code.includes("{");
        countBraces(stack, code, testNext && opens ? { kind: "test", at } : rustFrameOf(code, at));
        testNext = testNext && !opens && !/;\s*$/u.test(code);
    });
};

/* BLOOD. */

// Every sleep is called on what grants it (`std.sys.Clock.sleep(`, `std.time.sleep(`, a test clock's `Kernel.sleep(`); a
// local function of the name is not one.
const BLOOD_SLEEP = /\b(?:Clock|time|Kernel)\.sleep\s*\(/u;
const BLOOD_LOOP = /\bloop\s*\{|\bwhile\b[^{]*\{|\bfor\b[^{]*\bin\b[^{]*\{/u;
// `while (try answers.recv()) is .Ok(answer)` waits on what it is told, as `while netd.wait.left(until) > 0` does not.
const BLOOD_EVENT_LOOP = /\bwhile\b[^{]*\.(?:recv|accept|read_line)\w*\(/u;
const BLOOD_COLLECTION_LOOP = /\bfor\b(?:(?!\.\.)[^{])*\{/u;
// A function, or a closure's block (`{ job => …`, `{ mut _ => …`): its body runs elsewhere or later.
const BLOOD_FUNCTION = /\bfn\s+[\w.]+|\{\s*(?:(?:mut|move)\s+)?(?:\w+|\([\w\s,]*\))\s*=>/u;

const bloodFrameOf = (code, at) => {
    if (BLOOD_EVENT_LOOP.test(code)) {
        return { kind: "event-loop", at };
    }
    if (BLOOD_LOOP.test(code)) {
        return { kind: BLOOD_COLLECTION_LOOP.test(code) ? "block" : "loop", at };
    }
    return { kind: BLOOD_FUNCTION.test(code) ? "function" : "block", at };
};

const bloodFindings = (text, add) => {
    if (!text.includes("sleep")) {
        return;
    }
    const stack = [];
    maskedRust(text)
        .split("\n")
        .forEach((code, at) => {
            if (BLOOD_SLEEP.test(code)) {
                const here = bloodFrameOf(code, at).kind === "loop";
                const loop = here ? { at } : loopAround(stack);
                if (loop !== undefined) {
                    add("sleep-loop", loop.at);
                }
            }
            countBraces(stack, code, bloodFrameOf(code, at));
        });
};

/* SHELL. */

// A word at a command's position: the line's start, or after `;`, `&`, `|`, `(`, `{`, `!`, `then`, `do` or `else`.
const atCommand = (code, index) => /(?:^|[;&|({!]|\b(?:then|do|else|elif)\b)\s*$/u.test(code.slice(0, index));
const SHELL_WORDS = /(?<![\w$./-])(while|until|for|select|do|done|sleep)(?![\w./=-])/gu;
const HEREDOC = /<<-?\s*["']?([A-Za-z_][\w-]*)["']?/u;

// One keyword at a command's position moves the loops: a loop's keyword waits for its `do`, which opens it, and `done`
// closes it; a `sleep` inside one polls it. `while read …` is fed by a stream: it waits on lines, not on a clock.
const shellWord = (word, rest, at, loops, add) => {
    if (word === "do") {
        loops.open.push(loops.pending.pop() ?? { kind: "loop", at });
    } else if (word === "done") {
        loops.open.pop();
    } else if (word === "sleep") {
        const loop = loops.open.at(-1);
        if (loop?.kind === "loop") {
            add("sleep-loop", loop.at);
        }
    } else {
        loops.pending.push({ kind: word === "while" && /^\s*(?:IFS=\S*\s+)?read\b/u.test(rest) ? "event-loop" : "loop", at });
    }
};

const shellFindings = (text, add) => {
    if (!/\bsleep\b/u.test(text)) {
        return;
    }
    const loops = { pending: [], open: [] };
    let heredoc;
    text.split("\n").forEach((line, at) => {
        if (heredoc !== undefined) {
            heredoc = line.replace(/^\t+/u, "") === heredoc ? undefined : heredoc;
            return;
        }
        heredoc = HEREDOC.exec(line)?.[1];
        const code = codeOf(line).replace(/(?:^|\s)#.*$/u, "");
        for (const found of code.matchAll(SHELL_WORDS)) {
            if (atCommand(code, found.index)) {
                shellWord(found[1], code.slice(found.index + found[1].length), at, loops, add);
            }
        }
    });
};

/**
 * Every polling site in one product file's text: `{ rule, line, text }`, lines counted from 1, in line order, each
 * anchor once per rule (a loop of three sleeps is one sleep-loop). Empty for a language this does not read.
 */
export const pollingIn = (path, text) => {
    const lines = text.split("\n");
    const found = new Map();
    const add = (rule, at) => found.set(`${rule}@${at}`, { rule, line: at + 1, text: (lines[at] ?? "").trim().slice(0, 160) });
    const read = { js: () => jsFindings(path, text, add), rust: () => rustFindings(text, add), blood: () => bloodFindings(text, add), shell: () => shellFindings(text, add) }[languageOf(path, text)];
    read?.();
    return [...found.values()].toSorted((a, b) => a.line - b.line || a.rule.localeCompare(b.rule));
};
