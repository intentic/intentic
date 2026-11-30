// Why a browser or computer-use call failed, read off the text it answered. The classes come from the failures in the
// sandbox's own transcripts (bench:browser-corpus): each names a cause a tool change could act on, and the first rule
// that matches wins, so a click that timed out BECAUSE something covered its element reads as covered, not as a
// timeout.

export const FAILURE_CLASSES = [
    "covered",
    "owner-driving",
    "refused",
    "unavailable",
    "input",
    "stale",
    "ambiguous",
    "not-found",
    "page-changed",
    "navigation",
    "webmcp",
    "timeout",
    "script-error",
    "other",
] as const;
export type FailureClass = (typeof FAILURE_CLASSES)[number];

// What each class means, for the report's legend.
export const FAILURE_MEANING = {
    covered: "another element sits over the target and takes the click",
    "owner-driving": "refused because the owner is driving that screen right now",
    refused: "refused by a permission, a switch, or a file root",
    unavailable: "the browser, screen or machine was not there (closed, asleep, exited mid-call)",
    input: "the arguments did not fit the tool (schema or argument validation)",
    stale: "a ref, frame or element from an earlier look that the page no longer has",
    ambiguous: "the target matched several elements (strict mode)",
    "not-found": "the selector or text matched nothing",
    "page-changed": "the page navigated away under a running script",
    navigation: "the page could not be loaded (connection refused, aborted, bad URL)",
    webmcp: "a page's WebMCP tool was missing or answered an error",
    timeout: "the call ran out of time waiting for something",
    "script-error": "the agent's own page script threw",
    other: "none of the above",
} as const satisfies Readonly<Record<FailureClass, string>>;

// Ordered: specific causes before the generic ones a message also carries (a covered element's click ends in a timeout;
// a stale ref's message also says "not found"). Matched against the message's first line before the whole text, since
// what follows it (a strict-mode violation's list of elements, a call log) quotes the page, and the page says anything.
const RULES: readonly (readonly [FailureClass, RegExp])[] = [
    ["covered", /intercepts pointer events|element is (?:covered|obscured)|is covered by|another element would receive the click/i],
    ["owner-driving", /owner is (?:using|driving) this (?:desktop|screen|device)|owner is driving/i],
    [
        "refused",
        /\bRefused\b|is switched off|permission (?:was )?denied|not (?:allowed|permitted)|access denied|outside allowed roots|declined|requires approval|user (?:rejected|denied)/i,
    ],
    [
        "unavailable",
        /not connected right now|no graphical session|exited mid-call|browser (?:has been )?closed|target (?:page, context or browser )?(?:has been )?closed|no page open yet|is not running|could not be started|no browser is installed|ECONNRESET/i,
    ],
    [
        "input",
        /InputValidationError|invalid_type|invalid arguments|Invalid input|Provide either|is required: pass|is empty: pass|expected (?:string|number|boolean|object|array)|Invalid url|is outside screenshot|outside the screenshot|Pass window or region|unrecognized key/i,
    ],
    ["stale", /Ref \S+ not found|ref .* (?:is )?stale|not attached to the DOM|is out of date: the screen was captured again|There is no screenshot \S+ on this device|no such (?:ref|element)/i],
    ["ambiguous", /strict mode violation|resolved to \d+ elements/i],
    ["not-found", /does not match any elements|no element(?:s)? (?:found|matches)|not found on the page|Unknown engine|could not find (?:an |the )?element/i],
    ["page-changed", /Execution context was destroyed|frame (?:was )?detached|navigat(?:ed|ion) (?:away|interrupted)/i],
    ["navigation", /net::ERR_|chrome-error:\/\/|page\.goto|NS_ERROR_|ERR_NAME_NOT_RESOLVED/i],
    ["webmcp", /WebMCP tool|document\.modelContext/i],
    ["timeout", /TimeoutError|Timeout \d+(?:\.\d+)?ms exceeded|timed out after|\btimeout\b/i],
    ["script-error", /\b(?:TypeError|ReferenceError|RangeError|SyntaxError|SecurityError|EvalError|DOMException)\b|is not a function|Cannot read properties|Failed to execute|ERR_VM_|Expected options\./],
];

// The message's own first line, past Playwright's `### Error` heading and the wrapper outside content arrives in.
const headOf = (text: string): string =>
    text
        .replace(/^\s*### Error\s*/, "")
        .replace(/^\s*<untrusted-content[^>]*>\s*/, "")
        .split("\n")
        .find((line) => line.trim() !== "") ?? "";

const firstMatch = (text: string): FailureClass | undefined => RULES.find(([, rule]) => rule.test(text))?.[0];

/** The class of one failed call, from the text it answered. A covering element is named only in the call log. */
export const classifyFailure = (text: string): FailureClass => {
    if (RULES[0]![1].test(text)) {
        return "covered";
    }
    return firstMatch(headOf(text)) ?? firstMatch(text) ?? "other";
};
