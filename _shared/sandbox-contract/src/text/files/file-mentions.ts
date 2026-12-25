// How a message names a file: the one grammar the browser links by and the daemon binds by (a row's `artifacts`), so
// what is drawn as a link and what was looked up when the message settled are the same words.

// Needs a dir segment plus extension (bare words never match), optional line[:col] tail; avoids mid-URL match.
// The extension must hold a letter: without that, `ratio 3/4.5` and `v1.2/3.4` are references, and prose carrying a
// fraction or a version range renders as a link that opens nothing. `.7z` still is one.
export const FILE_REF = /(?<![\w./:@-])(?:[~.]{0,2}\/)?(?:[\w.@+-]+\/)+[\w.@+-]+\.[A-Za-z0-9]*[A-Za-z][A-Za-z0-9]*(?::\d+(?::\d+)?|\(\d+,\d+\))?/;

// A bare file name with no folder (`shot-apply.png`), which FILE_REF leaves alone: too like any other word.
const BARE_NAME = /^[\w@+-][\w.@+-]*\.[A-Za-z0-9]*[A-Za-z][A-Za-z0-9]*$/;
const BARE_FOLDER = /^[\w@+.-]*\w\/$/;

// Splits a reference into path and 1-based line: `:12:3` (tsc/eslint/traces), `(12,3)` (MSBuild-style), or
// `#L12`/`#L12-L20` (GitHub anchor). Unparsed, the anchor form takes the fragment into the path and opens nothing.
export const parseRef = (ref: string): { readonly path: string; readonly line?: number } => {
    const anchor = /^(.*?)#L(\d+)(?:-L?\d+)?$/.exec(ref);
    if (anchor?.[1] !== undefined) {
        return { path: anchor[1], line: Number(anchor[2]) };
    }
    const colon = /^(.*?):(\d+)(?::\d+)?$/.exec(ref);
    if (colon?.[1] !== undefined) {
        return { path: colon[1], line: Number(colon[2]) };
    }
    const paren = /^(.*?)\((\d+),\d+\)$/.exec(ref);
    if (paren?.[1] !== undefined) {
        return { path: paren[1], line: Number(paren[2]) };
    }
    return { path: ref };
};

// Schemes agents put in front of a path in this container: a `file:` URL, and the `sandbox:` some models were taught.
// Neither is an address a reader's browser can follow.
const LOCAL_SCHEME = /^(?:file:(?:\/\/(?:localhost)?)?|sandbox:)(?=\/)/i;

/** A link's target with a container scheme taken off (`file:///work/a.md` is `/work/a.md`); any other as written. */
export const withoutLocalScheme = (href: string): string => href.replace(LOCAL_SCHEME, ``);

// Leaves the app: any scheme (http:, mailto:, vscode:) or protocol-relative `//host`; else it's a path.
const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

/** Whether a link's target is an address of its own rather than a file. */
export const isExternalHref = (href: string): boolean => EXTERNAL.test(withoutLocalScheme(href));

/**
 * The file a link's target names, percent-escapes read back (markdown writes a space as `%20`); undefined for an
 * address of its own and for a place on the same page.
 */
export const fileOfHref = (href: string): string | undefined => {
    const target = withoutLocalScheme(href);
    if (target === `` || target.startsWith(`#`) || EXTERNAL.test(target)) {
        return undefined;
    }
    try {
        return decodeURIComponent(target);
    } catch {
        // allow(silent-catch): a stray `%` is part of the name, not an escape.
        return target;
    }
};

/** What a mention is looked up by: its path without a line, a folder's closing slash or the spaces around it. */
export const mentionKey = (written: string): string => {
    const { path } = parseRef(written.trim());
    return path.length > 1 ? path.replace(/\/+$/, ``) : path;
};

// The most bytes a disk takes for one name (Linux's NAME_MAX).
const MAX_NAME_BYTES = 255;
const utf8 = new TextEncoder();

// Whether a disk could hold a path at all: prose quoted as code that has a slash in it is one endless name, and a link's
// `%00` reads back as a NUL. Asking the disk about either is an error, not a "no".
const canBeOnDisk = (path: string): boolean => !path.includes(`\0`) && path.split(`/`).every((name) => utf8.encode(name).length <= MAX_NAME_BYTES);

/**
 * Whether a whole run of inline code can be a file or folder: a path, a bare name with an extension, or a bare folder
 * closed by a slash (`reports/`). A name with spaces or no extension is one only when it has a folder in front, and a
 * command (`cat a/b.md | head`) reads as one too; whoever asks looks it up, so a wrong guess finds nothing.
 */
export const namesFile = (code: string): boolean => {
    const key = mentionKey(code);
    const shaped = key.includes(`/`) || BARE_NAME.test(key) || BARE_FOLDER.test(code.trim());
    return shaped && !key.includes(`\n`) && !EXTERNAL.test(key) && canBeOnDisk(key);
};

const FENCE = /^[\s>]*(?:(?:[-*+]|\d+[.)])\s+)*(`{3,}|~{3,})/;

// Fenced code is quoted, not said: what it names is never a link. Left out line by line, an unclosed fence to the end.
const withoutFences = (markdown: string): string => {
    const said: string[] = [];
    let fence: string | undefined;
    for (const line of markdown.split(`\n`)) {
        const mark = FENCE.exec(line)?.[1];
        if (fence === undefined) {
            if (mark === undefined) {
                said.push(line);
            } else {
                fence = mark;
            }
            continue;
        }
        if (mark !== undefined && mark[0] === fence[0] && mark.length >= fence.length && line.trimEnd().endsWith(mark)) {
            fence = undefined;
        }
    }
    return said.join(`\n`);
};

// A link's or picture's target, bare or in angle brackets, a title after it left out.
const LINK_TARGET = /\]\(\s*(?:<([^<>\n]+)>|((?:[^\s()]|\([^\s()]*\))+))/g;
const INLINE_CODE = /(?<!`)(`+)(?!`)([^\n]*?[^`\n])\1(?!`)/g;
const URL_WORD = /\b[a-z][a-z0-9+.-]*:\/\/[^\s<>)]+/gi;
const FILE_REFS = new RegExp(FILE_REF.source, `g`);

/**
 * Every file or folder a message names, each once, as the key it is looked up by (mentionKey): its links' and pictures'
 * targets, whole runs of inline code that could be one, and paths in the prose. Generous on purpose: a word that is no
 * file costs a lookup that finds nothing.
 */
export const fileMentions = (markdown: string): readonly string[] => {
    const found = new Set<string>();
    const note = (written: string | undefined): void => {
        const key = written === undefined ? `` : mentionKey(written);
        if (key !== `` && canBeOnDisk(key)) {
            found.add(key);
        }
    };
    const said = withoutFences(markdown);
    for (const [, angled, bare] of said.matchAll(LINK_TARGET)) {
        note(fileOfHref(angled ?? bare ?? ``));
    }
    for (const [, , code = ``] of said.matchAll(INLINE_CODE)) {
        note(namesFile(code) ? code : undefined);
    }
    // Code included: `cat a/b.md` is no file's name, the path in it is.
    for (const [ref] of said.replace(URL_WORD, ` `).matchAll(FILE_REFS)) {
        note(ref);
    }
    return [...found];
};
