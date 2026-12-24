import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type SystemEvent, SystemEventSchema } from "@intentic/sandbox-contract/events/system-events";
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import type { RgRunner } from "@intentic/text-search";
import { type Grant, Grants } from "../grants.js";
import { HIDDEN } from "../paths.js";
import { ripgrepWith, searchToolsIn } from "../ripgrep.js";
import { APP, type Ask, askerOf, localServer } from "../testing.js";

// A document opened on its own from a home folder: its window reads the folder beside it, for the pictures and links a
// document points at, but nothing hidden there (`.ssh`, `.aws`, `.config`), by its name or through a link that leads
// there, the document itself excepted when it is a dotfile. A folder's window reads all of it, as before. Each read a
// window has is asked: a file's text and bytes, a document's rendering, a recording's ticket, the tree and a folder's
// listing, the lookup of a written path, both searches by both engines, and the event stream.

const FOLDER = `f`.repeat(64);
const NOTE = `d`.repeat(64);
const DOTFILE = `b`.repeat(64);

const onPath = searchToolsIn(undefined);
if (onPath.native === undefined) {
    throw new Error(`these cases need ripgrep (rg) on PATH`);
}
const ENGINES: { readonly engine: string; readonly rg: RgRunner | undefined }[] = [
    { engine: `ripgrep`, rg: ripgrepWith(onPath) },
    { engine: `read here`, rg: undefined },
];

let home: string;
const askOf = (rg?: RgRunner): ((path: string, init?: Ask) => Promise<Response>) => {
    const grants = new Grants();
    const folder: Grant = { token: FOLDER, id: `w1`, root: home, name: `home` };
    grants.add(folder);
    grants.add({ ...folder, token: NOTE, id: `w2`, file: `notes.md`, name: `notes.md` });
    grants.add({ ...folder, token: DOTFILE, id: `w3`, file: `.bashrc`, name: `.bashrc` });
    return askerOf(localServer(grants, rg === undefined ? {} : { rg }));
};
let ask: (path: string, init?: Ask) => Promise<Response>;
beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), `local-files-hidden-`)));
    const files = {
        "notes.md": `# Notes\nhello from the notes\n`,
        ".bashrc": `hello from bashrc\n`,
        ".ssh/id_rsa": `hello from a key\n`,
        "docs/a.md": `hello from docs\n`,
        "docs/.env": `hello from env\n`,
    };
    for (const [path, content] of Object.entries(files)) {
        mkdirSync(join(home, path, `..`), { recursive: true });
        writeFileSync(join(home, path), content);
    }
    // Names that hide nothing, leading to what is hidden: a file inside `.ssh`, and `.ssh` itself.
    symlinkSync(join(home, `.ssh`, `id_rsa`), join(home, `keys`));
    symlinkSync(join(home, `.ssh`), join(home, `sshdir`));
    ask = askOf();
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const query = (route: string, params: Readonly<Record<string, string>>): string => `${route}?${new URLSearchParams(params).toString()}`;

const answerOf = async (response: Response): Promise<[number, unknown]> => [response.status, await response.json()];

const fileOf = (path: string, token: string): Promise<[number, unknown]> => ask(query(`/workspace/file`, { path }), { token }).then(answerOf);

const rawOf = async (path: string, token: string): Promise<[number, string]> => {
    const answer = await ask(query(`/workspace/raw`, { path }), { token, origin: APP });
    return [answer.status, await answer.text()];
};

const post = (route: string, body: unknown, token: string): Promise<[number, unknown]> =>
    ask(route, { method: `POST`, token, origin: APP, body: JSON.stringify(body), headers: { "content-type": `application/json` } }).then(answerOf);

const treePaths = async (token: string): Promise<string[]> => {
    // SAFETY: the contract's WorkspaceTree, of which only the paths are read.
    const tree = (await (await ask(`/workspace/tree`, { token })).json()) as { tree: WorkspaceTreeEntry[] };
    const flat = (entries: readonly WorkspaceTreeEntry[]): string[] => entries.flatMap((entry) => [entry.path, ...flat(entry.children ?? [])]);
    return flat(tree.tree).toSorted();
};

const childrenOf = async (path: string, token: string, depth = 1): Promise<{ paths: string[]; hidden: number }> => {
    // SAFETY: the contract's WorkspaceChildren.
    const listed = (await (await ask(query(`/workspace/children`, { path, depth: String(depth) }), { token })).json()) as {
        entries: WorkspaceTreeEntry[];
        hidden: number;
    };
    return { paths: listed.entries.map((entry) => entry.path).toSorted(), hidden: listed.hidden };
};

const REFUSED: [number, unknown] = [400, { error: HIDDEN }];
// Every way the fixture spells a hidden file: by its name, below a hidden folder, through a link to it or to its folder.
const HIDDEN_PATHS = [`.ssh/id_rsa`, `docs/.env`, `keys`, `sshdir/id_rsa`];

describe(`a document opened on its own`, () => {
    it(`reads a file beside it, and is refused a hidden one by its name and through a link, saying why`, async () => {
        expect(await fileOf(`docs/a.md`, NOTE)).toEqual([200, expect.objectContaining({ present: true, content: `hello from docs\n` })]);
        expect(await rawOf(`docs/a.md`, NOTE)).toEqual([200, `hello from docs\n`]);
        for (const path of HIDDEN_PATHS) {
            expect([path, await fileOf(path, NOTE)]).toEqual([path, REFUSED]);
            expect([path, await rawOf(path, NOTE)]).toEqual([path, [400, JSON.stringify({ error: HIDDEN })]]);
        }
        // A hidden path that is not there is refused as hidden, never told apart from one that is.
        expect(await fileOf(`.aws/credentials`, NOTE)).toEqual(REFUSED);
    });

    it(`is refused a hidden file's rendering and a ticket to stream one`, async () => {
        for (const path of HIDDEN_PATHS) {
            expect([path, await ask(query(`/workspace/derived`, { path }), { token: NOTE }).then(answerOf)]).toEqual([path, REFUSED]);
            expect([path, await post(`/workspace/derive`, { path }, NOTE)]).toEqual([path, REFUSED]);
            expect([path, await post(`/workspace/media-ticket`, { path }, NOTE)]).toEqual([path, REFUSED]);
        }
        expect((await post(`/workspace/media-ticket`, { path: `docs/a.md` }, NOTE))[0]).toBe(200);
    });

    it(`lists its folder without what is hidden, and lists nothing inside a hidden folder or a link to one`, async () => {
        expect(await treePaths(NOTE)).toEqual([`docs`, `docs/a.md`, `notes.md`]);
        expect(await childrenOf(`.`, NOTE, 3)).toEqual({ paths: [`docs`, `docs/a.md`, `notes.md`], hidden: 0 });
        expect(await childrenOf(`.ssh`, NOTE)).toEqual({ paths: [], hidden: 0 });
        expect(await childrenOf(`sshdir`, NOTE)).toEqual({ paths: [], hidden: 0 });
    });

    for (const { engine, rg } of ENGINES) {
        it(`${engine}: finds nothing hidden by a text search, quick-open or the lookup of a written path`, async () => {
            ask = askOf(rg);
            const found = async (params: Readonly<Record<string, string>>): Promise<string[]> => {
                // SAFETY: the contract's WorkspaceSearchResult, of which only the paths are read.
                const result = (await (await ask(query(`/workspace/search`, params), { token: NOTE })).json()) as { groups: { path: string }[] };
                return result.groups.map((group) => group.path).toSorted();
            };
            expect(await found({ query: `hello` })).toEqual([`docs/a.md`, `notes.md`]);
            expect(await found({ query: `hello`, includeIgnored: `true` })).toEqual([`docs/a.md`, `notes.md`]);
            expect(await found({ query: `hello`, dir: `.ssh` })).toEqual([]);
            expect(await found({ query: `hello`, dir: `sshdir` })).toEqual([]);
            for (const name of [`id_rsa`, `.env`, `bashrc`, `keys`]) {
                expect([name, await found({ query: name, mode: `files` })]).toEqual([name, []]);
            }
            // SAFETY: the contract's WorkspaceResolve.
            const resolved = async (path: string) =>
                (await (await ask(query(`/workspace/resolve`, { path }), { token: NOTE })).json()) as { path?: string };
            for (const path of [...HIDDEN_PATHS, `id_rsa`, `.bashrc`]) {
                expect([path, await resolved(path)]).toEqual([path, {}]);
            }
            expect(await resolved(`a.md`)).toEqual({ path: `docs/a.md` });
        });
    }

    it(`is not told what moves in a hidden folder`, async () => {
        const note = await framesWhile(NOTE, () => {
            writeFileSync(join(home, `.ssh`, `known_hosts`), `host`);
            writeFileSync(join(home, `docs`, `b.md`), `b`);
        });
        const folder = await framesWhile(FOLDER, () => writeFileSync(join(home, `.ssh`, `known_hosts`), `host again`));
        const moved = (frames: readonly SystemEvent[]): string[][] =>
            frames.flatMap((frame) => (frame.kind === `workspaceChanged` ? [frame.paths] : []));
        expect(moved(note).flat()).toContain(`docs/b.md`);
        expect(
            moved(note)
                .flat()
                .filter((path) => path.startsWith(`.ssh`)),
        ).toEqual([]);
        // A batch of only hidden paths is not told at all: an empty one would mean "everything moved".
        expect(moved(note).filter((paths) => paths.length === 0)).toEqual([]);
        expect(moved(folder).flat()).toContain(`.ssh/known_hosts`);
    });
});

describe(`a document that is itself a dotfile`, () => {
    it(`opens, reads and saves, and still reads nothing else hidden`, async () => {
        expect(await fileOf(`.bashrc`, DOTFILE)).toEqual([200, expect.objectContaining({ present: true, content: `hello from bashrc\n` })]);
        expect(await rawOf(`.bashrc`, DOTFILE)).toEqual([200, `hello from bashrc\n`]);
        expect((await ask(query(`/workspace/derived`, { path: `.bashrc` }), { token: DOTFILE })).status).toBe(200);
        expect((await post(`/workspace/media-ticket`, { path: `.bashrc` }, DOTFILE))[0]).toBe(200);
        const saved = await ask(query(`/workspace/upload`, { path: `.bashrc` }), { method: `POST`, token: DOTFILE, origin: APP, body: `saved\n` });
        expect(saved.status).toBe(200);
        expect(readFileSync(join(home, `.bashrc`), `utf8`)).toBe(`saved\n`);
        for (const path of HIDDEN_PATHS) {
            expect([path, await fileOf(path, DOTFILE)]).toEqual([path, REFUSED]);
        }
    });

    it(`is listed in its own folder, alone of what is hidden there`, async () => {
        expect(await treePaths(DOTFILE)).toEqual([`.bashrc`, `docs`, `docs/a.md`, `notes.md`]);
        expect(await childrenOf(`.`, DOTFILE)).toEqual({ paths: [`.bashrc`, `docs`, `notes.md`], hidden: 0 });
    });

    for (const { engine, rg } of ENGINES) {
        it(`${engine}: is found by a text search, quick-open and the lookup of its path`, async () => {
            ask = askOf(rg);
            const found = async (params: Readonly<Record<string, string>>): Promise<string[]> => {
                // SAFETY: the contract's WorkspaceSearchResult, of which only the paths are read.
                const result = (await (await ask(query(`/workspace/search`, params), { token: DOTFILE })).json()) as { groups: { path: string }[] };
                return result.groups.map((group) => group.path).toSorted();
            };
            expect(await found({ query: `hello` })).toEqual([`.bashrc`, `docs/a.md`, `notes.md`]);
            expect(await found({ query: `bashrc`, mode: `files` })).toEqual([`.bashrc`]);
            expect(await found({ query: `id_rsa`, mode: `files` })).toEqual([]);
            expect(await (await ask(query(`/workspace/resolve`, { path: `.bashrc` }), { token: DOTFILE })).json()).toEqual({ path: `.bashrc` });
        });
    }
});

describe(`a folder's window`, () => {
    it(`reads, renders, streams and lists hidden files as before`, async () => {
        for (const path of HIDDEN_PATHS) {
            expect([path, (await fileOf(path, FOLDER))[0]]).toEqual([path, 200]);
            expect([path, (await rawOf(path, FOLDER))[0]]).toEqual([path, 200]);
            expect([path, (await ask(query(`/workspace/derived`, { path }), { token: FOLDER })).status]).toEqual([path, 200]);
            expect([path, (await post(`/workspace/media-ticket`, { path }, FOLDER))[0]]).toEqual([path, 200]);
        }
        expect(await rawOf(`keys`, FOLDER)).toEqual([200, `hello from a key\n`]);
        expect(await treePaths(FOLDER)).toEqual(expect.arrayContaining([`.bashrc`, `.ssh`, `.ssh/id_rsa`, `docs/.env`, `keys`, `sshdir`]));
        expect((await childrenOf(`sshdir`, FOLDER)).paths).toEqual([`sshdir/id_rsa`]);
    });

    for (const { engine, rg } of ENGINES) {
        it(`${engine}: finds hidden files by a text search, quick-open and the lookup of a written path`, async () => {
            ask = askOf(rg);
            // SAFETY: the contract's WorkspaceSearchResult, of which only the paths are read.
            const result = (await (await ask(query(`/workspace/search`, { query: `hello` }), { token: FOLDER })).json()) as {
                groups: { path: string }[];
            };
            expect(result.groups.map((group) => group.path)).toEqual(expect.arrayContaining([`.bashrc`, `.ssh/id_rsa`, `docs/.env`]));
            // SAFETY: the same, for quick-open.
            const files = (await (await ask(query(`/workspace/search`, { query: `id_rsa`, mode: `files` }), { token: FOLDER })).json()) as {
                groups: { path: string }[];
            };
            expect(files.groups.map((group) => group.path)).toEqual([`.ssh/id_rsa`]);
            expect(await (await ask(query(`/workspace/resolve`, { path: `.ssh/id_rsa` }), { token: FOLDER })).json()).toEqual({
                path: `.ssh/id_rsa`,
            });
        });
    }
});

// Far above the 250 ms batch: a hang bound, not a latency measurement.
const settled = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// Every frame a window's event stream says, from once it is watching until well after `change` runs.
const framesWhile = async (token: string, change: () => void): Promise<SystemEvent[]> => {
    const stop = new AbortController();
    const response = await ask(`/events`, { token, signal: stop.signal });
    const frames: SystemEvent[] = [];
    const reading = (async () => {
        const reader = response.body?.getReader();
        const decoder = new TextDecoder();
        let text = ``;
        try {
            for (let read = await reader?.read(); read !== undefined && !read.done; read = await reader?.read()) {
                text += decoder.decode(read.value, { stream: true });
                for (let end = text.indexOf(`\n\n`); end !== -1; end = text.indexOf(`\n\n`)) {
                    const data = /^data: (.*)$/m.exec(text.slice(0, end))?.[1];
                    text = text.slice(end + 2);
                    if (data !== undefined) {
                        frames.push(SystemEventSchema.parse(JSON.parse(data)));
                    }
                }
            }
        } catch {
            // allow(silent-catch): the abort below ends the read; what arrived before it is the answer.
        }
    })();
    await settled(300);
    change();
    await settled(1500);
    stop.abort();
    await reading;
    return frames;
};
