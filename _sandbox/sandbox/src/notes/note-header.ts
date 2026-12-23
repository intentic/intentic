/* What the list and the clean-up read of a note: its title, its kind, and whether its owner keeps it. Read line by line
   rather than by a YAML parser, on purpose: a header one line of which does not parse still names its note, and `keep`
   must be found in it, since missing it would remove a note its owner said to keep. */

const HEADER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u;

const unquote = (value: string): string => /^(["'])(.*)\1$/u.exec(value)?.[2] ?? value;

const field = (header: string, name: string): string | undefined => {
    const value = new RegExp(String.raw`^${name}:[ \t]*(.+?)[ \t]*$`, "mu").exec(header)?.[1];
    return value === undefined ? undefined : unquote(value);
};

const inWords = (path: string): string => {
    const words = path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/iu, "").replace(/[-_]+/gu, " ").trim();
    return words.charAt(0).toUpperCase() + words.slice(1);
};

export interface NoteHeader {
    readonly title: string;
    readonly type?: string;
    readonly keep: boolean;
}

export const noteHeader = (path: string, text: string): NoteHeader => {
    const found = HEADER.exec(text);
    const header = found?.[1] ?? "";
    const body = found === null ? text : text.slice(found[0].length);
    const type = field(header, "type");
    return {
        title: field(header, "title") ?? /^#+[ \t]+(.+?)[ \t]*$/mu.exec(body)?.[1] ?? inWords(path),
        ...(type === undefined ? {} : { type }),
        keep: /^(?:true|yes|on)$/iu.test(field(header, "keep") ?? ""),
    };
};
