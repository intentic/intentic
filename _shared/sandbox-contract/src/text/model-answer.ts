// Four callers ask a model for a one-line answer and always strip what wraps it (a code fence, a label prefix, a list
// bullet) rather than reject it. The label pattern isn't shared, since each caller strips a different word. Lives here,
// not beside a caller, since the callers span two daemon subsystems that can't import each other.

// A fenced block's open (with/without a language) and close; `.replace` only, `g` makes test/exec stateful.
export const FENCE = /^```[\w-]*\n?|\n?```$/gu;

// A leading list marker, for the answer returned as a list of one.
export const BULLET = /^[-*]\s+/u;

// What a model leaks after its answer when its own markup escapes it: "…to standing-pick</think>I need to give you exactly
// what you", "…as files removed</arg_value>". Only the tags the engines' formats close with, since a real subject may name
// one of HTML's.
export const LEAKED_TAIL = /<\/(?:think|thinking|arg_value|arg_key|tool_call|function|parameter|invoke|answer|response)>.*$/su;
