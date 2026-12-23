import { z } from "zod";
import type { ContributionPoint } from "../contribution-point.js";

// (2026-12-23) A folder of notes agents look up when they need one, as opposed to an instruction file, which every turn
// carries whether it needs it or not. The host lists the notes beside the instruction files, counts which conversations
// opened each one, shows a note a turn wrote under its answer, and removes one nobody opened in a long while, through the
// workspace trash. All of that is one mechanism over markdown files, so an extension with notes of its own declares the
// folder and keeps only what is its own: the command that searches them, the skill, the importer.
export const NotesContributionSchema = z
    .object({
        // Workspace-root-relative, forward-slash; the only folder the host ever removes a note from.
        folder: z
            .string()
            .min(1)
            .refine((value) => !value.startsWith("/") && !value.split("/").some((segment) => segment === ".." || segment === "." || segment === ""), {
                message: "folder must be a workspace-root-relative folder with no trailing slash",
            })
            .describe(
                "The folder your notes live in, workspace-root-relative and forward-slash (`knowledge`). Every markdown file under it is a note. The host removes notes nobody opens from this folder, and from no other.",
            ),
        // The owner may point the extension at notes that are theirs, a vault on their disk: listed and counted, never removed.
        setting: z
            .string()
            .min(1)
            .optional()
            .describe(
                "The key of your own string setting that points at another folder, when you have one. Notes there are listed and counted like yours, and the host never removes one: a folder the owner pointed at is the owner's.",
            ),
        // How a command of the extension's own opens a note, so opening one that way counts as reading the file does.
        reader: z
            .string()
            .min(1)
            .optional()
            .describe(
                "The command that prints one note (`kb read`), when you ship one. A run of it counts as opening every note whose path it prints alone on a line, so print the path that way there and nowhere else: a search that lists paths alone would count as opening each.",
            ),
    })
    .meta({ power: { key: "notes:${folder}", sentence: "keeps notes agents look up in ${folder}/, and has the ones nobody opens removed" } });
export type NotesContribution = z.infer<typeof NotesContributionSchema>;

export const notesPoint = {
    name: "notes",
    description:
        "A folder of markdown notes agents look up when they need one. The host lists them under Agent > Instructions > Memory with how many conversations opened each, shows a note a turn wrote under its answer, and removes the ones nobody has opened in a long while through the workspace trash, so the folder cannot only grow. A note whose header says `keep: true` stays.",
    schema: NotesContributionSchema,
} as const satisfies ContributionPoint;
