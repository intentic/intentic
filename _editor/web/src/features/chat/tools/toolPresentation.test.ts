import { PLAN_DOCUMENTS_DIR } from "@intentic/sandbox-contract/state/workspace-state";
import type { TranscriptTool } from "@intentic/sandbox-contract/events/transcript";
import { delegates, present, readableToolName, TEXT_CAP } from "./toolPresentation";
import { numberedFileBody } from "./numberedText";

const tool = (name: string, over: Partial<TranscriptTool> = {}): TranscriptTool => ({ id: `t1`, name, category: `other`, status: `completed`, ...over });
const printed = (name: string, text: string, over: Partial<TranscriptTool> = {}): TranscriptTool => tool(name, { content: [{ type: `text`, text }], ...over });
const bash = (target: string, text: string, over: Partial<TranscriptTool> = {}): TranscriptTool => printed(`Bash`, text, { target, category: `execute`, ...over });

// The runtime's own tool, the sandbox's spawn tool as Claude and Cursor mount it, or a shell's `agents spawn`.
it(`knows a call that started a subagent, whichever door it came through`, () => {
    const names = [`Agent`, `task`, `mcp__subagents__spawn`, `mcp__custom-user-tools__spawn`, `mcp__subagents__wait`];
    expect(names.map((name) => delegates(tool(name)))).toEqual([true, true, true, true, false]);
    const shell = bash(`agents spawn 'port it'`, ``);
    expect([delegates(shell), delegates({ ...shell, subagent: { id: `sub-x`, kind: `spawned`, status: `running` } })]).toEqual([false, true]);
});

// The door answers the model in JSON; a reader is shown what it said, not the envelope.
it.each([
    [`{"ok":true,"child":"sub-x","note":"Started."}`, `Started.`],
    [`{"ok":false,"message":"A spawn needs a model."}`, `A spawn needs a model.`],
    [`not json`, `not json`],
])(`reads the spawn door's answer %s as its words`, (answer, text) => {
    expect(present(printed(`mcp__subagents__spawn`, answer)).body).toEqual({ kind: `text`, text });
});

it(`gives a call that printed nothing no body, except a command, whose line is the point`, () => {
    expect(present(tool(`Read`)).body).toBeUndefined();
    expect(present(bash(`rm -rf /tmp/x`, ``)).body?.kind).toBe(`command`);
});

it(`reads a command's whole output, past the cap a plain text body is cut at`, () => {
    const file = Array.from({ length: 400 }, (_, index) => `const line${index} = ${`x`.repeat(20)};`).join(`\n`);
    expect(present(bash(`sed -n 1,400p a.ts`, file)).body).toMatchObject({ shell: { sections: [{ kind: `code`, code: file }] } });
    expect(present(printed(`Read`, file))).toMatchObject({ body: { text: `${file.slice(0, TEXT_CAP)}\n… (truncated)` }, summary: `400 lines` });
});

it(`reads a listing as files to open, with the line a match was on, and counts what it leaves out`, () => {
    expect(present(printed(`Glob`, `src/a.ts\nREADME.md\n`)).body).toEqual({ kind: `files`, entries: [{ path: `src/a.ts` }, { path: `README.md` }], hidden: 0 });
    expect(present(printed(`grep`, `src/a.ts:42:const x = 1`)).body).toEqual({ kind: `files`, entries: [{ path: `src/a.ts`, line: 42 }], hidden: 0 });
    const many = present(printed(`Glob`, Array.from({ length: 60 }, (_, index) => `src/f${index}.ts`).join(`\n`)));
    expect(many).toMatchObject({ body: { hidden: 10 }, summary: `60 files` });
});

it.each([`No matches found\nTry a broader pattern`, `--include=*.ts\n--glob=!node_modules`])(`leaves search output that is no listing as text: %s`, (text) => {
    expect(present(printed(`Grep`, text)).body).toEqual({ kind: `text`, text });
});

it(`reads a file view as code in its path's language, numbered from its real first line`, () => {
    const view = `    40→def f():\n    41→    return 1`;
    const code = { kind: `code`, code: `def f():\n    return 1`, firstLine: 40 } as const;
    expect(present(printed(`Read`, view, { locations: [{ path: `app/main.py` }] })).body).toEqual({ ...code, lang: `python` });
    expect(present(printed(`Read`, view, { target: `app/main.py` })).body).toEqual({ ...code, lang: `python` });
    expect(present(printed(`Read`, view, { target: `notes.xyz` })).body).toEqual({ ...code, lang: undefined });
    expect(present(printed(`Read`, `[image]`, { target: `logo.png` })).body).toEqual({ kind: `text`, text: `[image]` });
});

it.each([
    [`     1→a\n     2→\n     3→c`, { code: `a\n\nc`, firstLine: 1 }],
    [`7\ta\n8\tb`, { code: `a\nb`, firstLine: 7 }],
    [`1→a\n2→b\n… (truncated)`, { code: `a\nb\n… (truncated)`, firstLine: 1 }],
    [``, undefined],
    [`just some prose\nmore prose`, undefined],
    [`1→first point\n3→third point`, undefined],
    [`1→one\nprose\nprose`, undefined],
])(`takes the gutter off %j`, (text, expected) => {
    expect(numberedFileBody(text)).toEqual(expected);
});

const edited = (oldText: string, newText: string): Partial<TranscriptTool> => ({ category: `edit`, content: [{ type: `diff`, path: `a.ts`, oldText, newText }] });
it.each<[string, TranscriptTool, string | undefined]>([
    [`a search`, printed(`Grep`, `a/b.ts\na/c.ts`), `2 matches`],
    [`an empty search`, printed(`Grep`, ``), `no matches`],
    [`an edit`, tool(`Edit`, edited(`one\ntwo`, `one\ntwo prime\nthree`)), `+2 −1`],
    [`an edit with no diff`, tool(`Edit`), undefined],
    [`a failed call`, printed(`Grep`, `a/b.ts`, { status: `failed` }), `failed`],
    [`an interrupted call`, bash(``, ``, { status: `interrupted` }), `interrupted`],
    [`a failed command by the code it printed`, bash(`pnpm test`, `Exit code 2\nboom`, { status: `failed` }), `exit 2`],
    [`a failed command by the code it carried`, bash(`pnpm test`, `boom`, { status: `failed`, exitCode: 3 }), `exit 3`],
    [`file slices`, bash(`sed -n 1,2p a.ts; echo ----; cat b.ts`, `a\nb\n----\nc\n`), `2 files · 3 lines`],
    [`a shell search`, bash(`rg -n x src`, `src/a.ts:1:x\nsrc/b.ts:2:x`), `2 matches · 2 files`],
    [`a git status`, bash(`git status --short`, ` M a.ts\n?? b.ts`), `2 changed`],
    [`a git log`, bash(`git log --oneline`, `abc1234 one`), `1 commit`],
    [`a silent command`, bash(`pnpm build`, ``), `no output`],
])(`sums up %s`, (_what, call, summary) => {
    expect(present(call).summary).toBe(summary);
});

it(`starts a call open while it runs or once it failed, and shut once it went well`, () => {
    const statuses = [`pending`, `in_progress`, `failed`, `completed`] as const;
    expect(statuses.map((status) => present(bash(`x`, `…`, { status })).defaultOpen)).toEqual([true, true, true, false]);
});

describe(`a markdown file written whole`, () => {
    const written = (path: string, over: Partial<TranscriptTool> = {}): TranscriptTool =>
        tool(`Write`, { category: `edit`, content: [{ type: `diff`, path, newText: `# Why it is slow\n\nThe poll.` }], ...over });

    it(`is drawn open as prose in place of its diff, a plan's under the plan's glyph`, () => {
        const shown = present(written(`docs/findings.md`));
        expect(shown).toMatchObject({ document: { path: `docs/findings.md`, title: `Why it is slow` }, diffs: [], defaultOpen: true });
        expect(present(written(`${PLAN_DOCUMENTS_DIR}/wiggly-spring.md`)).icon).not.toBe(shown.icon);
    });

    it(`stays a diff for code, for an edit, and for a write that did not happen`, () => {
        const edit = tool(`Edit`, { category: `edit`, content: [{ type: `diff`, path: `docs/findings.md`, oldText: `old`, newText: `new` }] });
        for (const call of [written(`src/app.ts`), edit, written(`docs/findings.md`, { status: `failed` }), written(`docs/findings.md`, { status: `interrupted` })]) {
            expect(present(call).document).toBeUndefined();
            expect(present(call).diffs).toHaveLength(1);
        }
    });
});

it.each([
    [`mcp__subagents__wait`, `Subagents · wait`],
    // A server's own capitals are its name; a tool may itself carry a double underscore.
    [`mcp__claude-ai_GitHub__list__repos`, `Claude ai GitHub · list repos`],
    [`Read`, undefined],
    [`mcp__subagents`, undefined],
    [`mcp____wait`, undefined],
])(`reads the wire name %s for a developer`, (name, words) => {
    expect(readableToolName(name)).toBe(words);
});
