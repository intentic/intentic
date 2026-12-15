import { shallowReactive } from "vue";

// The pictures a conversation's tools showed it, by file name, so its prose can name one bare: an agent lists the folder
// once and then `shot-apply.png`, `shot-failed.png`, which no path grammar can tell from any other word. A name its own
// tools showed is not a guess, so markdownFileLinks links it to that picture. Kept per conversation copy (`agent`,
// empty for the shared tree), the last picture shown under a name winning, as the strip's own dedupe does.

const byCopy = shallowReactive(new Map<string, ReadonlyMap<string, string>>());

const nameOf = (path: string): string => path.slice(path.lastIndexOf(`/`) + 1);

/** Every picture the conversation has shown, in the order shown. A render reading a name redraws once the set changes. */
export const nameShownPictures = (agent: string | undefined, paths: Iterable<string>): void => {
    const names = new Map<string, string>();
    for (const path of paths) {
        names.set(nameOf(path), path);
    }
    const held = byCopy.get(agent ?? ``);
    if (held !== undefined && held.size === names.size && [...names].every(([name, path]) => held.get(name) === path)) {
        return;
    }
    byCopy.set(agent ?? ``, names);
};

/** The workspace path of the picture the conversation showed under this bare file name, if any. */
export const namedPicture = (agent: string | undefined, name: string): string | undefined => byCopy.get(agent ?? ``)?.get(name);

/** What a parse of this copy's prose linked against, for a cache to tell when it is stale. */
export const namedPicturesOf = (agent: string | undefined): unknown => byCopy.get(agent ?? ``);
