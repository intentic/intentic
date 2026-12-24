import { ARTIFACTS_DIR } from "@intentic/sandbox-contract/text/files/artifacts-dir";

// What a page is called where a chat lists it, and where it is. Most pages are an `index.html` or a `page.html` in a
// folder named for what they are about, so a turn that made three listed three alike: the page's own title names it,
// else its folder, and the file's name only where it says something.

const SAYS_NOTHING = /^(?:index|page|main|home|default|app|new|untitled)$/iu;

export interface PageName {
    readonly name: string;
    /** Where it lies, for the line under the name. */
    readonly place: string | undefined;
    /** The same where there is only room for the part that tells it from the page beside it. */
    readonly short: string | undefined;
}

/** The path a reader knows a file by: from the artifacts folder for one left there, whose way in is the sandbox's own. */
export const placeOf = (path: string): string => (path.startsWith(ARTIFACTS_DIR) ? path.slice(ARTIFACTS_DIR.length) : path);

export const pageNameOf = (path: string, heading: string | undefined): PageName => {
    const segments = placeOf(path).split(`/`);
    const file = segments.at(-1) ?? path;
    const folder = segments.at(-2);
    const plain = SAYS_NOTHING.test(file.replace(/\.[^.]+$/u, ``)) && folder !== undefined;
    // Its name says the folder or the file already, so the line under it says what it left out, or nothing.
    if (heading === undefined) {
        const place = segments.length > 1 ? segments.join(`/`) : undefined;
        return { name: plain ? folder : file, place, short: plain ? file : folder };
    }
    const lies = plain ? segments.slice(0, -1) : segments;
    return { name: heading, place: lies.join(`/`), short: lies.at(-1) };
};
