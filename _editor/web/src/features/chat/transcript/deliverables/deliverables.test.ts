// Which documents a turn lists under its answer, and in what order: what its edits wrote and what the daemon found its
// commands wrote, a delegation's included, a file written twice kept once where it was last written, a failed edit, a
// read and a deleted file left out, and source never counted.
import type { TranscriptTool } from "@intentic/sandbox-contract/events/transcript";
import { ARTIFACTS_DIR } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import type { ChatMessage, ChatTurn } from "../../../../models/conversations/transcript/transcript";
import { type ChatDeliverable, deliverablesByTurn, deliverablesOfTurn, headliners, markdownWritesOf } from "./deliverables";

let nextId = 0;
const row = (over: Partial<ChatMessage> & Pick<ChatMessage, "role">): ChatMessage => ({ id: (nextId += 1), text: ``, ...over });

const turnOf = (...messages: ChatMessage[]): ChatTurn => ({ id: messages[0]!.id, messages, folded: [] });

const write = (id: string, path: string, over: Partial<TranscriptTool> = {}): TranscriptTool => ({
    id,
    name: `Write`,
    category: `edit`,
    status: `completed`,
    locations: [{ path }],
    ...over,
});

// A command whose card the daemon named its documents on.
const command = (id: string, paths: readonly string[], over: Partial<TranscriptTool> = {}): TranscriptTool => ({
    id,
    name: `Bash`,
    category: `execute`,
    status: `completed`,
    target: `python build.py`,
    locations: paths.map((path) => ({ path })),
    ...over,
});

const wrote = (...tools: TranscriptTool[]): ChatMessage => row({ role: `assistant`, tools });
const paths = (...rows: ChatMessage[]): string[] => deliverablesOfTurn(turnOf(row({ role: `user`, text: `do it` }), ...rows)).map(({ path }) => path);

describe(`deliverablesOfTurn`, () => {
    it(`lists what edits and commands wrote, a delegation's own included, in the order they were written`, () => {
        const prompt = row({ role: `user`, text: `make the board pack` });
        const delegated: TranscriptTool = { id: `a1`, name: `Agent`, category: `other`, status: `completed`, children: [command(`b2`, [`out/figures.xlsx`])] };
        expect(deliverablesOfTurn(turnOf(prompt, wrote(write(`w1`, `site/index.html`), command(`b1`, [`out/q3.pdf`])), wrote(delegated)))).toEqual([
            { path: `site/index.html`, kind: `html`, turnId: prompt.id },
            { path: `out/q3.pdf`, kind: `pdf`, turnId: prompt.id },
            { path: `out/figures.xlsx`, kind: `xlsx`, turnId: prompt.id },
        ]);
    });

    it.each<[string, ChatMessage[], string[]]>([
        [
            `reads an edit's diff where the call carries no location, and folds a leading ./`,
            [wrote(write(`w1`, `x`, { locations: undefined, content: [{ type: `diff`, path: `reply.docx`, newText: `` }] }), command(`b1`, [`./reply.docx`]))],
            [`reply.docx`],
        ],
        [`keeps one written twice where it was last written`, [wrote(command(`b1`, [`deck.pptx`]), write(`w1`, `notes.html`)), wrote(command(`b2`, [`deck.pptx`]))], [`notes.html`, `deck.pptx`]],
        [
            `leaves out a failed edit, a read, one deleted afterwards, and source`,
            [
                wrote(
                    write(`w1`, `draft.docx`, { status: `failed` }),
                    { id: `r1`, name: `Read`, category: `read`, status: `completed`, locations: [{ path: `brief.pdf` }] },
                    command(`b1`, [`old.pdf`, `build.py`]),
                    write(`w2`, `README.md`),
                ),
                wrote({ id: `d1`, name: `Delete`, category: `delete`, status: `completed`, locations: [{ path: `old.pdf` }] }),
            ],
            [],
        ],
        [`counts a command that failed after writing its file, not one still running`, [wrote(command(`b1`, [`export.xlsx`], { status: `failed` }), command(`b2`, [`later.pdf`], { status: `in_progress` }))], [`export.xlsx`]],
    ])(`%s`, (_name, rows, listed) => {
        expect(paths(...rows)).toEqual(listed);
    });
});

// The files a turn wrote that may be notes (ChatTurnNotes asks the sandbox which are): markdown alone, read off the same
// writes as the documents, so a note a command wrote counts and a failed edit does not.
describe(`markdownWritesOf`, () => {
    it(`lists the markdown a turn left behind, last written last, apart from its documents`, () => {
        const turn = turnOf(
            row({ role: `user`, text: `write it down` }),
            row({
                role: `assistant`,
                tools: [
                    write(`w1`, `./knowledge/tea.md`),
                    command(`b1`, [`knowledge/decision/failover.md`, `report.pdf`]),
                    write(`w2`, `knowledge/old.md`),
                    write(`w3`, `knowledge/refused.md`, { status: `failed` }),
                    write(`w4`, `src/app.ts`),
                    write(`w5`, `knowledge/tea.md`),
                    { id: `d1`, name: `Delete`, category: `delete`, status: `completed`, locations: [{ path: `knowledge/old.md` }] },
                ],
            }),
        );
        expect(markdownWritesOf(turn)).toEqual([`knowledge/decision/failover.md`, `knowledge/tea.md`]);
        expect(markdownWritesOf(turn)).toBe(markdownWritesOf(turn));
        expect(deliverablesOfTurn(turn).map((entry) => entry.path)).toEqual([`report.pdf`]);
    });

    it(`leaves out what else a turn left in the artifacts folder`, () => {
        const turn = turnOf(row({ role: `assistant`, tools: [write(`w1`, `${ARTIFACTS_DIR}demo.mp4`), write(`w2`, `${ARTIFACTS_DIR}shot.png`), write(`w3`, `knowledge/tea.md`)] }));
        expect(markdownWritesOf(turn)).toEqual([`knowledge/tea.md`]);
    });
});

describe(`deliverablesByTurn`, () => {
    it(`hands a turn whose documents did not change the array it had, and a changed one a new array`, () => {
        const first = turnOf(row({ role: `user`, text: `a` }), row({ role: `assistant`, tools: [write(`w1`, `a.html`)] }));
        // Left in the artifacts folder until a call is seen to write it, which makes it a result the conversation serves.
        const served = row({ role: `assistant`, made: [`${ARTIFACTS_DIR}r.pdf`] });
        const second = turnOf(row({ role: `user`, text: `b` }), served);
        const before = deliverablesByTurn([first, second], undefined);
        const grown = turnOf(...second.messages, wrote(write(`w2`, `${ARTIFACTS_DIR}r.pdf`)));
        const after = deliverablesByTurn([first, grown], before);
        expect(after.get(first.id)).toBe(before.get(first.id));
        expect([before, after].map((turns) => turns.get(second.id)?.map(({ left }) => left))).toEqual([[true], [undefined]]);
    });
});

// The artifacts folder: a file there was put there to be looked at, whatever wrote it and whatever the answer says.
describe(`files left in the artifacts folder`, () => {
    const left = (path: string): string => `${ARTIFACTS_DIR}${path}`;

    it(`lists what the disk says the turn left there, a Markdown report and a video among it, pictures aside`, () => {
        const prompt = row({ role: `user`, text: `audit the links` });
        const turn = turnOf(prompt, row({ role: `assistant`, text: `Done.`, made: [left(`audit/report.md`), left(`audit/before.png`), left(`audit/demo.mp4`)] }));
        expect(deliverablesOfTurn(turn)).toEqual([
            { path: left(`audit/report.md`), kind: `markdown`, left: true, turnId: prompt.id },
            { path: left(`audit/demo.mp4`), kind: `video`, left: true, turnId: prompt.id },
        ]);
    });

    it(`an edit there counts from the moment it is written, from whichever copy its path is spelled, and once`, () => {
        const turn = turnOf(
            row({ role: `user`, text: `audit the links` }),
            row({ role: `assistant`, tools: [write(`w1`, `/history/worktrees/a/${left(`audit/report.md`)}`), write(`w2`, `docs/notes.md`), write(`w3`, left(`audit/deck.pptx`))] }),
            row({ role: `assistant`, text: `Done.`, made: [left(`audit/report.md`), left(`audit/deck.pptx`)] }),
        );
        // The deck is a recorded result, which the conversation serves on its own; the report is only there.
        expect(deliverablesOfTurn(turn).map(({ path, left: only }) => [path, only])).toEqual([
            [left(`audit/report.md`), true],
            [left(`audit/deck.pptx`), undefined],
        ]);
    });

    it(`keeps them under the turn when an answer to a check follows the one they were left by`, () => {
        const turn = turnOf(
            row({ role: `user`, text: `audit the links` }),
            row({ role: `assistant`, text: `The report is ready.`, made: [left(`audit/report.md`)] }),
            row({ role: `assistant`, text: `I split the file.` }),
        );
        expect(deliverablesOfTurn(turn).map(({ path }) => path)).toEqual([left(`audit/report.md`)]);
    });
});

it(`a list too long to stand whole keeps what is read over what is only taken, the last written over the rest, in the turn's order`, () => {
    const files: ChatDeliverable[] = [
        { path: `report.md`, kind: `markdown`, turnId: 1 },
        { path: `draft.pdf`, kind: `pdf`, turnId: 1 },
        { path: `rows.csv`, kind: `table`, turnId: 1 },
        { path: `final.pdf`, kind: `pdf`, turnId: 1 },
        { path: `raw.zip`, kind: `archive`, turnId: 1 },
    ];
    const kept = (limit: number): string[] => headliners(files, limit).map(({ path }) => path);
    expect(kept(2)).toEqual([`draft.pdf`, `final.pdf`]);
    expect(kept(4)).toEqual([`report.md`, `draft.pdf`, `final.pdf`, `raw.zip`]);
    expect(headliners(files, 5)).toBe(files);
});
