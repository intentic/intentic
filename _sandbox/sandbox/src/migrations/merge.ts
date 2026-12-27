// Fenced merge a migration writes memory with, the daemon-side sibling of the web's memoryImport.ts. Generalized to one
// fence id per block, so independent pieces (SOUL, memory, notes) can each be re-imported or removed alone. Replace in
// place if the fence exists, append if not; an unterminated block is replaced to end of file.

// The daemon's own note about the project folder (bootstrap/projects/project-note.ts), a block in the owner's AGENTS.md
// that is about this sandbox alone.
export const PROJECT_NOTE_FENCE = "intentic:project";

const startMarker = (id: string): string => `<!-- ${id}:start -->`;
const endMarker = (id: string): string => `<!-- ${id}:end -->`;

// `id` is the fence's name; `body` is the finished markdown block (heading included) — this frames it, it does not
// compose the content.
export const mergeFenced = (existing: string, id: string, body: string): string => {
    const block = `${startMarker(id)}\n${body.trim()}\n${endMarker(id)}`;
    const start = existing.indexOf(startMarker(id));
    if (start === -1) {
        return existing.trim() === "" ? `${block}\n` : `${existing.trimEnd()}\n\n${block}\n`;
    }
    const endIdx = existing.indexOf(endMarker(id));
    const end = endIdx === -1 ? existing.length : endIdx + endMarker(id).length;
    return `${existing.slice(0, start)}${block}${existing.slice(end)}`;
};

// The text without that block and the blank lines it stood between; the text itself when it holds none.
export const withoutFenced = (existing: string, id: string): string => {
    const start = existing.indexOf(startMarker(id));
    const endAt = start === -1 ? -1 : existing.indexOf(endMarker(id), start);
    // A block whose end the owner deleted is left alone: what follows it is theirs.
    if (endAt === -1) {
        return existing;
    }
    const before = existing.slice(0, start).trimEnd();
    const after = existing.slice(endAt + endMarker(id).length).trimStart();
    if (before === "") {
        return after;
    }
    return after === "" ? `${before}\n` : `${before}\n\n${after}`;
};
