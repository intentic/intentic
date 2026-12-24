import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import { stripAttachmentNote, withAttachmentNote } from "./attachment-note.js";

const paths = [
    `${WORKSPACE_ROOT}/${STATE_DIR}/records/artifacts/attachments/uuid-1/image.png`,
    `${WORKSPACE_ROOT}/${STATE_DIR}/records/artifacts/attachments/uuid-2/notes.pdf`,
];

// A resumed attachment-only turn is sent as `<re-run note>\n\n` and then the note, so peeling the re-run note leaves the
// blank line; a prompt of its own dashes and blank lines is not the note's list.
test.each(["fix the bug", "", "intro\n\n- not an attachment\n\noutro"])("strip is the builder's inverse for %j", (prompt) => {
    expect(stripAttachmentNote(withAttachmentNote(prompt, paths))).toEqual({ text: prompt, attachments: paths });
    expect(stripAttachmentNote(`\n\n${withAttachmentNote("", paths)}`)).toEqual({ text: "", attachments: paths });
});

test.each([
    ["an ordinary message", "fix the bug"],
    ["the note's wording quoted mid-message", `${withAttachmentNote("look at this", paths)}\n\nDoes that text mean anything?`],
    ["a tail that looks like a list", "todo:\n- one\n- two"],
])("%s is left alone: only the injected header at the end anchors", (_what, text) => {
    expect(stripAttachmentNote(text)).toEqual({ text, attachments: [] });
});
