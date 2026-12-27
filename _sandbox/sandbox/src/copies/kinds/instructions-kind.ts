import { join } from "node:path";
import { MEMORY_FILE } from "@intentic/constants";
import { z } from "zod";
import type { Services } from "../../composition.js";
import { mergeFenced, PROJECT_NOTE_FENCE, withoutFenced } from "../../migrations/merge.js";
import { opt } from "../../opt.js";
import { statePath } from "../../state-paths.js";
import type { CopyKind } from "../kind.js";
import { type KeptDeps, keptAs } from "./kept.js";

// WHAT EVERY AGENT HERE IS TOLD, each a text the owner wrote: the workspace's AGENTS.md, the safety policy, and what their
// assistant does by itself. Left out: an AGENTS.md further down, which goes with its repository or folder; the commands
// allowed with Always on a card, which are this sandbox's own yes; the note about the project folder, which each sandbox
// writes for itself.

export type InstructionsKindDeps = KeptDeps & Pick<Services, "workspace" | "files" | "history">;

interface OwnersText {
    readonly path: (root: string) => string;
    readonly label: string;
    readonly detail: string;
}

const TEXTS: Readonly<Record<string, OwnersText>> = {
    [MEMORY_FILE]: { path: (root) => join(root, MEMORY_FILE), label: "Instructions for every agent", detail: MEMORY_FILE },
    safety: { path: (root) => statePath(root, ".intentic/config/safety.md"), label: "Safety policy", detail: "What agents have to ask about first" },
    assistant: {
        path: (root) => statePath(root, ".intentic/config/home.md"),
        label: "Your assistant's instructions",
        detail: "What it does by itself, and what it asks",
    },
};

const START = `<!-- ${PROJECT_NOTE_FENCE}:start -->`;
const END = `<!-- ${PROJECT_NOTE_FENCE}:end -->`;

// This sandbox's own note, taken from the text that is replaced and put into the one that arrives.
const ownNote = (text: string | undefined): string | undefined => {
    const [start, end] = [text?.indexOf(START) ?? -1, text?.indexOf(END) ?? -1];
    return start === -1 || end < start ? undefined : text?.slice(start + START.length, end);
};

const textOf = (id: string): OwnersText => {
    const text = TEXTS[id.slice("instructions:".length)];
    if (text === undefined) {
        throw new Error("This sandbox does not know these instructions; update it first.");
    }
    return text;
};

const DocumentSchema = z.object({ text: z.string().min(1) });
const BeforeSchema = z.object({ text: z.string().optional() });

export const instructionsKind = (deps: InstructionsKindDeps): CopyKind => {
    const kept = keptAs(deps, BeforeSchema);
    const { root } = deps.workspace;
    // As the owner wrote it; an empty file is one nobody wrote.
    const written = async (text: OwnersText): Promise<string | undefined> => {
        const own = withoutFenced((await deps.files.read(text.path(root))) ?? "", PROJECT_NOTE_FENCE).trim();
        return own === "" ? undefined : `${own}\n`;
    };
    return {
        kind: "instructions",
        list: async ({ fingerprint }) => {
            const texts = await Promise.all(Object.entries(TEXTS).map(async ([name, entry]) => ({ name, entry, text: await written(entry) })));
            return texts.flatMap(({ name, entry, text }) =>
                text === undefined
                    ? []
                    : [
                          {
                              id: `instructions:${name}`,
                              label: entry.label,
                              detail: entry.detail,
                              credentials: false,
                              bytes: Buffer.byteLength(text),
                              fingerprint: fingerprint(text),
                          },
                      ],
            );
        },
        pack: async (id) => {
            const text = await written(textOf(id));
            if (text === undefined) {
                throw new Error("These instructions are no longer there.");
            }
            return { document: { text }, trees: [] };
        },
        place: async (placing) => {
            const path = textOf(placing.id).path(root);
            const { text } = DocumentSchema.parse(placing.document);
            const { was, undo } = await kept.before(placing, async () => ({ ...opt("text", await deps.files.read(path)) }));
            const note = ownNote(was.text);
            await deps.files.write(path, note === undefined ? text : mergeFenced(text, PROJECT_NOTE_FENCE, note));
            deps.history.notifyUserWrite();
            return { undo };
        },
        undo: async (id, undo) => {
            const path = textOf(id).path(root);
            const { text } = await kept.open(id, undo);
            await (text === undefined ? deps.files.remove(path) : deps.files.write(path, text));
            deps.history.notifyUserWrite();
        },
    };
};
