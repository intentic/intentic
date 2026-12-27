import { lstat, mkdir, readdir, realpath, rename, rmdir } from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { readTextIfExists, writeFileAtomic } from "@intentic/base/fs";

/* ONE THING PUT WHERE ANOTHER IS, by renames on one volume, so it is there whole or not at all. What was there goes aside
 * and comes back the same way. A folder may hold repositories that are nobody's to move (`stays`): it is then entered and
 * its other parts are exchanged one by one. Which parts is written down before the first is moved, so a run after a crash
 * goes on with the same ones, and running it again when it is done changes nothing. */

export interface Exchange {
    // What goes in; it may not be there, and then what stands at `at` is only taken away.
    readonly from: string;
    readonly at: string;
    // Where what stood at `at` goes, by the same paths.
    readonly aside: string;
    // Folders below `at` that are left where they are, by their paths in it.
    readonly stays: readonly string[];
    // The file the parts are written down in.
    readonly journal: string;
}

interface Part {
    readonly path: string;
    // Something goes in there; otherwise what stands there only goes away.
    readonly brings: boolean;
}

// As git lists paths: each ended by a NUL, after a sign for whether it brings something.
const partsText = (parts: readonly Part[]): string => parts.map(({ path, brings }) => `${brings ? "+" : "-"}${path}\0`).join("");
const partsRead = (text: string): Part[] =>
    text
        .split("\0")
        .slice(0, -1)
        .map((line) => ({ path: line.slice(1), brings: line.startsWith("+") }));

export const isThere = async (path: string): Promise<boolean> => (await lstat(path).catch(undefinedIfMissing)) !== undefined;

const namesIn = async (folder: string): Promise<string[]> => {
    const stat = await lstat(folder).catch(undefinedIfMissing);
    return stat?.isDirectory() === true ? await readdir(folder) : [];
};

const partsOf = async ({ from, at, stays }: Exchange): Promise<Part[]> => {
    const parts: Part[] = [];
    const enter = async (path: string): Promise<void> => {
        if (stays.includes(path)) {
            return;
        }
        if (!stays.some((held) => path === "" || held.startsWith(`${path}/`))) {
            parts.push({ path, brings: await isThere(join(from, path)) });
            return;
        }
        for (const name of new Set([...(await namesIn(join(from, path))), ...(await namesIn(join(at, path)))])) {
            await enter(path === "" ? name : `${path}/${name}`);
        }
    };
    await enter("");
    return parts;
};

export const exchange = async (given: Exchange): Promise<void> => {
    const { from, at, aside, journal } = given;
    const known = await readTextIfExists(journal);
    const parts = known === undefined ? await partsOf(given) : partsRead(known);
    if (known === undefined) {
        await mkdir(dirname(journal), { recursive: true, mode: 0o700 });
        await writeFileAtomic(journal, partsText(parts), 0o600);
    }
    for (const { path, brings } of parts) {
        const [source, place, old] = [join(from, path), join(at, path), join(aside, path)];
        if (brings && !(await isThere(source))) {
            // In already.
            continue;
        }
        if (await isThere(place)) {
            if (await isThere(old)) {
                if (!brings) {
                    // It went before; this is something that came since.
                    continue;
                }
                await rename(place, `${old}.since-${Date.now()}`);
            } else {
                await mkdir(dirname(old), { recursive: true, mode: 0o700 });
                await rename(place, old);
            }
        }
        if (brings) {
            await mkdir(dirname(place), { recursive: true });
            await rename(source, place);
        }
    }
};

/** Makes the folders a thing lands in, refusing a way that leads out of `root` through a link. Answers those it made, the outermost first. */
export const wayTo = async (root: string, at: string): Promise<string[]> => {
    const made: string[] = [];
    for (let folder = dirname(at); folder !== root && folder.startsWith(`${root}${sep}`) && !(await isThere(folder)); folder = dirname(folder)) {
        made.unshift(folder);
    }
    await mkdir(dirname(at), { recursive: true });
    const [inside, whole] = [await realpath(dirname(at)), await realpath(root)];
    if (inside !== whole && !inside.startsWith(`${whole}${sep}`)) {
        throw new Error(`${basename(dirname(at))} is a link to somewhere outside this workspace.`);
    }
    return made;
};

/** Takes away the folders `wayTo` made, those that nothing else came to since. */
export const wayBack = async (made: readonly string[]): Promise<void> => {
    for (const folder of made.toReversed()) {
        // not empty, or gone already: somebody's now.
        await rmdir(folder).catch(() => undefined);
    }
};
