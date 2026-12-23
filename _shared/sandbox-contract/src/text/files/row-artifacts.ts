import { z } from "zod";

// A transcript row's side of the artifacts folder: what its words name there, and what its turn left there.

// What a message calls an artifact, and which one that is. Only the artifacts folder: a file of the code is found again
// in the copy it was written about, wherever that has moved it since (`workspace.resolve`).
export const NamedArtifactSchema = z.object({
    name: z.string().describe("The file or folder as the message writes it, without a line number or a closing slash (text/files/file-mentions.ts mentionKey)."),
    path: z.string().describe("Its workspace path."),
});
export type NamedArtifact = z.infer<typeof NamedArtifactSchema>;

/** The row's fields (TranscriptRowSchema), both written once, as the turn settles. */
export const ROW_ARTIFACTS = {
    // Looked up once, as the turn settles, while the words' own context says which file a bare name means; what a row
    // names here is what keeps that file from the sandbox's own clean-up (sandbox: sessions/record/named-artifacts.ts).
    artifacts: z
        .array(NamedArtifactSchema)
        .optional()
        .describe(
            "The files and folders in the artifacts folder these words name, as they were found when the turn ended. A reader links a name to its path without having to guess which file was meant. Absent while the turn runs, when nothing there is named, and on rows written before the sandbox looked.",
        ),
    // Found from the disk as the turn settles (sandbox: sessions/record/made-artifacts.ts), so what a turn made is on its
    // record whatever its words say, and is kept from the clean-up as a named one is.
    made: z
        .array(z.string())
        .optional()
        .describe(
            "Files the turn made or changed in the artifacts folder for a person to open, by workspace path, the last written last. On the turn's closing message, whether or not its words name them. Absent while the turn runs, when it left nothing there, and on rows written before the sandbox looked.",
        ),
};
