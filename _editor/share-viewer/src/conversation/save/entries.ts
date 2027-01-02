import type { TodoItem } from "@intentic/sandbox-contract/events/requests";
import type { TranscriptTool } from "@intentic/sandbox-contract/events/transcript";
import { t } from "@intentic/ui/i18n";
import { attachedPathsOf, shotsOfTurn, sortShots } from "@intentic/web/features/chat/transcript/shots/shots";
import type { ShotPictures } from "@intentic/web/features/chat/transcript/shots/shotPictures";
import { promptWords } from "@intentic/web/features/chat/transcript/prompt/promptWords";
import { errandLine, errandOf } from "@intentic/web/models/conversations/run/errands";
import { saidAtOf } from "@intentic/web/models/conversations/transcript/rowTimes";
import { askedWords, type ChatMessage, type ChatTurn, fromSandbox } from "@intentic/web/models/conversations/transcript/transcript";
import { fileName } from "../../renderers";
import { reviewWords } from "./reviewWords";
import { type SavedStep, stepsOf, thoughtOf } from "./steps";

/* THE CONVERSATION AS A DOCUMENT, before it is any one format's: who spoke, and what they said, in order. Every file a
   reader takes away and everything they copy is written from this, so none of them can leave out what another holds. */

export type SavedPart =
    // `typed`: a prompt, kept as the characters a person typed; anything else is Markdown.
    | { readonly kind: "words"; readonly text: string; readonly typed: boolean }
    | { readonly kind: "step"; readonly step: SavedStep }
    | { readonly kind: "pictures"; readonly paths: readonly string[] }
    | { readonly kind: "page"; readonly title: string; readonly path: string; readonly height: number | undefined }
    // What the app says between the words: a prompt it sent by itself, a reply a person wrote in the agent's voice.
    | { readonly kind: "aside"; readonly text: string };

export interface SavedEntry {
    readonly speaker: "user" | "agent" | "sandbox";
    readonly name: string;
    readonly at: number | undefined;
    // Which prompt of the conversation it is, counted from 1, where it is one: what the contents and a link to it say.
    readonly place: number | undefined;
    readonly parts: SavedPart[];
}

export interface EntryOptions {
    readonly pictures: ShotPictures;
    // Whether the agent's steps are in it: its calls, its reasoning, its checklist.
    readonly steps: boolean;
}

// Somebody's own words, where a turn opens on them: not a prompt the app sent by itself, which a copy may begin with.
const asks = (row: ChatMessage | undefined): boolean => row !== undefined && (fromSandbox(row) || (row.role === `user` && errandOf(row) === undefined));

/** The turns somebody's words opened, in order: a place in the conversation is a place in this list. */
export const askedTurns = (turns: readonly ChatTurn[]): readonly ChatTurn[] => turns.filter((turn) => asks(turn.messages[0]));

/** What a turn was asked, on one line, for a list of them. A prompt of pictures alone is named by them. */
export const askedLine = (turn: ChatTurn, pictures: ShotPictures): string => {
    const opener = turn.messages[0]!;
    const words = (opener.role === `user` ? promptWords(opener) : (askedWords(opener) ?? ``)).replaceAll(/\s+/gu, ` `).trim();
    return words === `` ? held(opener, pictures).map((path) => pictureName(path, pictures)).join(`, `) : words;
};

/** A picture's own name, which only a live chat may not know. */
export const pictureName = (path: string, pictures: ShotPictures): string => pictures.called?.(path) ?? fileName(path);

const held = (row: ChatMessage, pictures: ShotPictures): readonly string[] =>
    (row.attachments ?? []).filter((path) => pictures.picture(path, `view`)?.url !== undefined);

const picturesPart = (paths: readonly string[]): readonly SavedPart[] => (paths.length === 0 ? [] : [{ kind: `pictures`, paths }]);
const wordsPart = (text: string, typed: boolean): readonly SavedPart[] => (text.trim() === `` ? [] : [{ kind: `words`, text, typed }]);
const stepPart = (step: SavedStep): SavedPart => ({ kind: `step`, step });

const stepParts = (row: ChatMessage): readonly SavedPart[] => [
    ...thoughtOf(row.thinking).map(stepPart),
    ...(row.tools ?? []).flatMap((tool: TranscriptTool) => stepsOf(tool)).map(stepPart),
];

// The checklist as it stood when the turn ended: each row repeats the one before with a line or two moved.
const checklist = (todos: readonly TodoItem[] | undefined): readonly SavedPart[] =>
    todos === undefined || todos.length === 0
        ? []
        : [
              stepPart({
                  name: t(`viewer.save.tasks`),
                  about: undefined,
                  outcome: undefined,
                  depth: 0,
                  text: todos.map((todo) => `- [${todo.status === `completed` ? `x` : ` `}] ${todo.content}`).join(`\n`),
              }),
          ];

const answerParts = (row: ChatMessage, steps: boolean): readonly SavedPart[] => [
    ...(steps ? stepParts(row) : []),
    ...wordsPart(row.text, false),
    ...(row.placed === true ? [{ kind: `aside`, text: t(`viewer.conversation.placed`) } as const] : []),
    ...(row.page === undefined ? [] : [{ kind: `page`, title: row.page.title, path: row.page.path, height: row.page.measured ?? row.page.height } as const]),
    ...(row.review === undefined ? [] : wordsPart(reviewWords(row.review), false)),
];

/**
 * Everything said, as the page shows it. The machinery's own notices stay out, as they do of an answer being read: the
 * data holds them. Rows of one answer that only steps stood between are one entry.
 */
export const entriesOf = (turns: readonly ChatTurn[], { pictures, steps }: EntryOptions): readonly SavedEntry[] => {
    const entries: SavedEntry[] = [];
    const attached = attachedPathsOf(turns);
    let place = 0;
    const open = (speaker: SavedEntry["speaker"], name: string, row: ChatMessage, asked: boolean): SavedEntry => {
        place += asked ? 1 : 0;
        const entry: SavedEntry = { speaker, name, at: saidAtOf(row), place: asked ? place : undefined, parts: [] };
        entries.push(entry);
        return entry;
    };
    for (const turn of turns) {
        let answer: SavedEntry | undefined;
        const answering = (row: ChatMessage): SavedEntry => (answer ??= open(`agent`, t(`viewer.save.agent`), row, false));
        for (const [index, row] of turn.messages.entries()) {
            const errand = errandOf(row);
            if (fromSandbox(row)) {
                open(`sandbox`, row.agentWords?.title ?? row.agentWords?.from ?? ``, row, index === 0).parts.push(...wordsPart(askedWords(row) ?? ``, false));
                answer = undefined;
            } else if (errand !== undefined) {
                const { label, detail } = errandLine(errand, row);
                answering(row).parts.push({ kind: `aside`, text: detail === `` ? label : `${label} · ${detail}` });
            } else if (row.role === `user`) {
                open(`user`, t(`viewer.save.user`), row, index === 0).parts.push(...picturesPart(held(row, pictures)), ...wordsPart(promptWords(row), true));
                answer = undefined;
            } else if (row.role === `assistant`) {
                const parts = answerParts(row, steps);
                if (parts.length > 0) {
                    answering(row).parts.push(...parts);
                }
            }
        }
        // At the turn's end, as the page draws them: the ones it holds back as blank or repeated are held back here too.
        const closing = [
            ...(steps ? checklist(turn.messages.findLast((row) => row.todos !== undefined)?.todos) : []),
            ...picturesPart(sortShots(shotsOfTurn(turn, attached), (shot) => pictures.look(shot.path)).shown.map((shot) => shot.path)),
        ];
        const last = turn.messages.at(-1);
        if (closing.length > 0 && last !== undefined) {
            answering(last).parts.push(...closing);
        }
    }
    return entries.filter((entry) => entry.parts.length > 0);
};
