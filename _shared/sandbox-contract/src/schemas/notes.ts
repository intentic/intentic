import { z } from "zod";
import { ResultsBesideSchema } from "./results.js";

// The notes agents look up when they need one, as Agent > Instructions lists them beside the instruction files every turn
// reads (2026-12-23). Which folders hold them is declared by an extension (`contributes.notes`); what is known of each is
// the daemon's: which conversations opened it, and how long it stays if none does again.

// One conversation that opened a note. An open says an agent chose the note over the others it could have read, never that
// the note helped: that is for whoever reads the conversation to judge, which is why it is named rather than only counted.
// (2026-12-30) Since then a model judges how each conversation turned out for its person (schemas/results.ts), and a note
// says that of the ones that opened it.
export const NoteOpenSchema = z.object({
    conversation: z.string().describe("The conversation that opened it."),
    title: z.string().optional().describe("What that conversation is called, where it has a name."),
    at: z.string().describe("When it last did, as an ISO time."),
});
export type NoteOpen = z.infer<typeof NoteOpenSchema>;

export const NoteSummarySchema = z.object({
    path: z.string().describe("Where the note is, as a workspace path."),
    title: z.string().describe("Its header's title, else its first heading, else its file name in words."),
    type: z.string().optional().describe("The kind its header names (`decision`, `person`), where it names one."),
    bytes: z.number().int().nonnegative().describe("How big its file is."),
    conversations: z
        .number()
        .int()
        .nonnegative()
        .describe("How many conversations opened it, counted since this sandbox began counting. The one that wrote it is not among them."),
    opens: z.array(NoteOpenSchema).describe("The latest of those conversations, newest first, leaving out the ones you may not see."),
    results: ResultsBesideSchema.optional().describe("How the conversations that opened it turned out for the people who started them. Absent until one has been judged."),
    keep: z.boolean().describe("Whether its header says `keep: true`, so it stays however long nobody opens it."),
    leaves: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe("How many more days of work without anybody opening it until it is moved to the trash. Absent for a note that never leaves by itself."),
});
export type NoteSummary = z.infer<typeof NoteSummarySchema>;

export const NotesFolderSchema = z.object({
    folder: z.string().describe("The folder, as a workspace path."),
    extension: z.string().describe("The extension whose notes these are (`publisher.name`)."),
    managed: z
        .boolean()
        .describe("Whether notes nobody opens leave this folder. False for a folder the owner pointed the extension at, where nothing is ever removed."),
    keepDays: z
        .number()
        .int()
        .positive()
        .describe("How many days of work a note stays without being opened. Fewer once the folder holds more than it has room for."),
    notes: z.array(NoteSummarySchema),
});
export type NotesFolder = z.infer<typeof NotesFolderSchema>;

export const NotesListSchema = z.object({ folders: z.array(NotesFolderSchema) });
export type NotesList = z.infer<typeof NotesListSchema>;
