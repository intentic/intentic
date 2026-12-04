import { Terminal } from "@xterm/headless";
import { swallowAnsweredQueries } from "./terminalQueryReplies";

// What a viewer sends back when a pane program asks its terminal something: nothing for what tmux already answered,
// xterm's own reply for the rest. @xterm/headless is xterm's real parser and reply logic without a renderer.

// What netd's probe finds tmux 3.5a answering of the queries xterm answers too.
const TMUX_3_5A = new Set([`da1`, `da2`, `dsr:5`, `dsr:6`, `osc:10`, `osc:11`]);

const written = async (term: Terminal, data: string): Promise<void> => {
    await new Promise<void>((resolve) => term.write(data, resolve));
};

const viewer = (answered: ReadonlySet<string>) => {
    const term = new Terminal({ allowProposedApi: true });
    let current = answered;
    swallowAnsweredQueries(term, () => current);
    const sent: string[] = [];
    term.onData((data) => sent.push(data));
    const setAnswered = (next: ReadonlySet<string>): void => {
        current = next;
    };
    return { term, sent, setAnswered };
};

// What the viewer sends back once the pane has written `output`.
const repliesTo = async (output: string, answered: ReadonlySet<string>): Promise<string[]> => {
    const { term, sent } = viewer(answered);
    await written(term, output);
    term.dispose();
    return sent;
};

// The OSC payloads that get past the swallowing to xterm's own colour handler. A headless xterm reports no colours, so
// a handler registered before the swallowing stands in for it: it runs only when the swallowing passes a query on.
const oscReachingXterm = async (code: number, payloads: readonly string[], answered: ReadonlySet<string>): Promise<string[]> => {
    const term = new Terminal({ allowProposedApi: true });
    const reached: string[] = [];
    term.parser.registerOscHandler(code, (data) => {
        reached.push(data);
        return true;
    });
    swallowAnsweredQueries(term, () => answered);
    await written(term, payloads.map((payload) => `\x1b]${code};${payload}\x07`).join(``));
    term.dispose();
    return reached;
};

describe(`swallowAnsweredQueries`, () => {
    it.each([
        [`primary device attributes`, `\x1b[c`],
        [`primary device attributes, zero spelled out`, `\x1b[0c`],
        [`secondary device attributes`, `\x1b[>c`],
        [`device status`, `\x1b[5n`],
        [`cursor position`, `\x1b[6n`],
    ])(`sends nothing back for the %s tmux already answered, and xterm's reply where it did not`, async (_name, query) => {
        expect(await repliesTo(query, TMUX_3_5A)).toEqual([]);
        expect(await repliesTo(query, new Set())).not.toEqual([]);
    });

    it(`still answers what tmux leaves unanswered, once`, async () => {
        expect(await repliesTo(`\x1b[?6n`, TMUX_3_5A)).toEqual([`\x1b[?1;1R`]);
        expect(await repliesTo(`\x1b[?25$p`, TMUX_3_5A)).toEqual([`\x1b[?25;1$y`]);
        expect(await repliesTo(`\x1b[4$p`, TMUX_3_5A)).toEqual([`\x1b[4;2$y`]);
        expect(await repliesTo(`\x1bP$qm\x1b\\`, TMUX_3_5A)).toEqual([`\x1bP1$r0m\x1b\\`]);
    });

    it(`answers everything on a socket that named nothing, as a connected computer's shell needs`, async () => {
        expect(await repliesTo(`\x1b[c\x1b[6n`, new Set())).toEqual([`\x1b[?1;2c`, `\x1b[1;1R`]);
    });

    it.each([
        [`DEC mode`, `decrqm:?*`, `\x1b[?2004$p`],
        [`ANSI mode`, `decrqm:*`, `\x1b[20$p`],
        [`status string`, `decrqss:*`, `\x1bP$q"p\x1b\\`],
    ])(`reads a wildcard as every %s request`, async (_kind, wildcard, query) => {
        expect(await repliesTo(query, new Set([wildcard]))).toEqual([]);
        expect(await repliesTo(query, new Set())).not.toEqual([]);
    });

    it(`leaves a device attributes request xterm would not answer alone`, async () => {
        expect(await repliesTo(`\x1b[1c`, TMUX_3_5A)).toEqual([]);
    });

    it.each([10, 11])(`swallows an OSC %i colour query tmux answered, and passes a colour change on`, async (code) => {
        expect(await oscReachingXterm(code, [`?`, `#123456`], TMUX_3_5A)).toEqual([`#123456`]);
        expect(await oscReachingXterm(code, [`?`], new Set())).toEqual([`?`]);
    });

    it(`passes on the colour queries tmux leaves to xterm: the cursor colour, a palette entry, a combined ask`, async () => {
        expect(await oscReachingXterm(12, [`?`], TMUX_3_5A)).toEqual([`?`]);
        expect(await oscReachingXterm(4, [`1;?`], TMUX_3_5A)).toEqual([`1;?`]);
        expect(await oscReachingXterm(10, [`?;?`], TMUX_3_5A)).toEqual([`?;?`]);
        expect(await oscReachingXterm(4, [`1;?;2;?`], new Set([`osc:4`]))).toEqual([`1;?;2;?`]);
    });

    it(`draws the output around a swallowed query`, async () => {
        const { term, sent } = viewer(TMUX_3_5A);
        await written(term, `before\x1b[6nafter`);
        expect({ sent, line: term.buffer.active.getLine(0)?.translateToString(true) }).toEqual({ sent: [], line: `beforeafter` });
        term.dispose();
    });

    it(`reads the socket's latest word at each query`, async () => {
        const { term, sent, setAnswered } = viewer(new Set());
        await written(term, `\x1b[6n`);
        setAnswered(TMUX_3_5A);
        await written(term, `\x1b[6n`);
        setAnswered(new Set());
        await written(term, `\x1b[6n`);
        expect(sent).toEqual([`\x1b[1;1R`, `\x1b[1;1R`]);
        term.dispose();
    });

    // A cursor report on row 1 and Shift+F3 are the same bytes: input is never filtered, only the parser's replies.
    it(`leaves typing and pasting untouched, even input that looks like a reply`, async () => {
        const { term, sent } = viewer(TMUX_3_5A);
        term.input(`ls -la\r`, true);
        term.input(`\x1b[1;2R`, true);
        term.input(`\x1b[?1;2c`, true);
        await written(term, `\x1b[?2004h`);
        term.input(`\x1b[200~pasted\x1b[201~`, true);
        expect(sent).toEqual([`ls -la\r`, `\x1b[1;2R`, `\x1b[?1;2c`, `\x1b[200~pasted\x1b[201~`]);
        term.dispose();
    });
});
