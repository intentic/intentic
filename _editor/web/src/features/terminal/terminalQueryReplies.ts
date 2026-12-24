import type { IDisposable, Terminal } from "@xterm/xterm";

// THE QUERIES TMUX ANSWERS, LEFT UNANSWERED HERE. A program asks its terminal things (where the cursor is, what the
// terminal is, its colours) by writing an escape sequence and reading the reply as input. tmux, the pane's real terminal,
// answers some of them itself and still forwards the raw query in the pane's bytes, so xterm answering it too reaches the
// program a second time, late, as if typed: a stray `1;1R` at a prompt, a TUI misreading its cursor, once more for every
// viewer. netd names the queries its tmux answers on each socket (browser-wire's `answers`, from its probe in netd's
// term/answers.blood); each of those is consumed in xterm's parser before xterm's own handler can reply, and every other query
// falls through to xterm, so a program gets exactly one reply to whatever it asks. A socket that names none (a connected
// computer's shell, which has no tmux in front of it, or an older netd) leaves xterm answering everything. In the parser
// rather than filtered out of onData, since a cursor report on row 1 and Shift+F3 are the same bytes.

// CSI parameters as xterm hands them to a handler, each one's sub-parameters as a list after it.
type CsiParams = (number | number[])[];

// The first parameter; an omitted one reads as 0, as xterm reads it.
const first = (params: CsiParams): number => {
    const [head = 0] = params;
    return Array.isArray(head) ? 0 : head;
};

// One palette entry asked for (`4;1;?`). tmux leaves a combined ask (`4;1;?;2;?`) and an ask mixed with a change to
// xterm, so only the single form is consumed.
const PALETTE_QUERY = /^\d+;\?$/;

/**
 * Consumes, in `term`'s parser, every query `answered()` names, before xterm can reply to it. Read at each query, so
 * the set may change as sockets come and go.
 */
export const swallowAnsweredQueries = (term: Pick<Terminal, "parser">, answered: () => ReadonlySet<string>): IDisposable => {
    const has = (query: string): boolean => answered().has(query);
    // A mode request, by its mode or for every mode at once.
    const mode = (kind: string, params: CsiParams): boolean => has(`${kind}*`) || has(`${kind}${first(params)}`);
    const { parser } = term;
    const handlers = [
        // Device attributes: xterm answers only an omitted or zero parameter, so only that is consumed.
        parser.registerCsiHandler({ final: `c` }, (params) => first(params) === 0 && has(`da1`)),
        parser.registerCsiHandler({ prefix: `>`, final: `c` }, (params) => first(params) === 0 && has(`da2`)),
        // Device status: `5n` (are you there) and `6n` (cursor position), and DEC's `?6n`.
        parser.registerCsiHandler({ final: `n` }, (params) => has(`dsr:${first(params)}`)),
        parser.registerCsiHandler({ prefix: `?`, final: `n` }, (params) => has(`dsr:?${first(params)}`)),
        // Mode reports, ANSI and DEC.
        parser.registerCsiHandler({ intermediates: `$`, final: `p` }, (params) => mode(`decrqm:`, params)),
        parser.registerCsiHandler({ prefix: `?`, intermediates: `$`, final: `p` }, (params) => mode(`decrqm:?`, params)),
        // Status strings (DECRQSS).
        parser.registerDcsHandler({ intermediates: `$`, final: `q` }, (data) => has(`decrqss:*`) || has(`decrqss:${data}`)),
        // Colours: a palette entry, and the foreground, background and cursor.
        parser.registerOscHandler(4, (data) => PALETTE_QUERY.test(data) && has(`osc:4`)),
        ...[10, 11, 12].map((code) => parser.registerOscHandler(code, (data) => data === `?` && has(`osc:${code}`))),
    ];
    return {
        dispose: () => {
            for (const handler of handlers) {
                handler.dispose();
            }
        },
    };
};
