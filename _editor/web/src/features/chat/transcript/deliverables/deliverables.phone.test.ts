import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import type { ChatMessage, ChatTurn } from "../../../../models/conversations/transcript/transcript";
import { attachedPathsOf, shotsOfTurn } from "../shots/shots";
import { deliverablesOfTurn, isAside, markdownWritesOf } from "./deliverables";

// The phone app lists a turn's files, notes and pictures in its own core, twice (`_editor/mobile-core/src/conversation/files.rs`
// and `.blood`). `fixtures/turn-files.json` there holds what the web reads of the same rows, which all three are tested against.
interface Case {
    readonly name: string;
    readonly rows: readonly TranscriptRow[];
    readonly documents: readonly string[];
    readonly markdown: readonly string[];
    readonly pictures: readonly string[];
}

const FILE = resolve(import.meta.dirname, `../../../../../../mobile-core/fixtures/turn-files.json`);
const { cases } = JSON.parse(readFileSync(FILE, `utf8`)) as { readonly cases: readonly Case[] };

const turnOf = (rows: readonly TranscriptRow[]): ChatTurn => {
    const messages = rows.map((row, id) => ({ ...row, id }) as unknown as ChatMessage);
    return { id: 0, messages, folded: [] };
};

it.each(cases)(`the phone lists $name`, ({ rows, documents, markdown, pictures }) => {
    const turn = turnOf(rows);
    expect(
        deliverablesOfTurn(turn)
            .filter((deliverable) => !isAside(deliverable, false))
            .map(({ path }) => path),
    ).toEqual([...documents]);
    expect(markdownWritesOf(turn)).toEqual([...markdown]);
    expect(shotsOfTurn(turn, attachedPathsOf([turn])).map(({ path }) => path)).toEqual([...pictures]);
});
