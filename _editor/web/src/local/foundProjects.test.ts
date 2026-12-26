import type { LocalFoundProject, LocalPlace } from "../app/environments/localHost";
import { type OfferedProject, offeredProjects, projectPlaces, whereOf } from "./foundProjects";

const place = (path: string, extra: Partial<LocalPlace> = {}): LocalPlace => ({
    path,
    folder: true,
    openedAt: 1_790_000_000,
    exists: true,
    sandbox: false,
    ...extra,
});

const found = (path: string, extra: Partial<LocalFoundProject> = {}): LocalFoundProject => ({
    path,
    shown: path,
    name: path.split(/[\\/]/u).at(-1) ?? path,
    sources: [`claude-code`],
    lastActive: 1_790_100_000,
    wsl: null,
    git: true,
    sandbox: false,
    ...extra,
});

it(`offers what was opened here first, then what the tools found, each folder once however it is spelled`, () => {
    const offered = offeredProjects(
        [
            place(`C:\\Users\\ada\\shop`),
            place(`C:\\Users\\ada\\notes.md`, { folder: false }),
            place(`C:\\Users\\ada\\gone`, { exists: false }),
            place(`C:\\local`),
        ],
        [
            found(`c:/users/ada/shop`, { sources: [`vscode`], sandbox: true }),
            found(`C:\\local\\`),
            found(`C:\\Users\\ada\\api`, { lastActive: null }),
        ],
        [`C:\\local`, ``],
    );
    expect(offered).toMatchObject([
        { name: `shop`, openedHere: true, sources: [`vscode`], sandbox: true, git: true, at: 1_790_100_000_000 },
        { name: `api`, openedHere: false, sources: [`claude-code`], at: undefined },
    ]);
});

// A Windows tool run in a distro's folder records only `\\wsl.localhost\…`, with no distro beside it.
it.each([
    [`\\\\wsl.localhost\\Ubuntu\\home\\ada\\api`, { shown: `/home/ada/api`, wsl: `Ubuntu` }, `/home/ada/api`, `Ubuntu`],
    [`\\\\wsl.localhost\\arch\\home\\ada\\api`, {}, `/home/ada/api`, `arch`],
    [`\\\\wsl$\\Debian\\home\\ada\\api`, {}, `/home/ada/api`, `Debian`],
    [`C:/Users/ada/api`, {}, `C:\\Users\\ada\\api`, undefined],
])(`opens %s by that path, and reads it as its own system spells it`, (path, extra, shown, wsl) => {
    expect(offeredProjects([], [found(path, extra)], [])).toMatchObject([{ path, shown, wsl }]);
    expect(offeredProjects([place(path)], [], [])).toMatchObject([{ path, shown, wsl }]);
});

it(`groups the folders by where they live, each newest first and the most recently used place on top`, () => {
    const offer = (name: string, at?: number, wsl?: string) => ({ name, at, wsl }) as OfferedProject;
    const places = projectPlaces([
        offer(`old`, 1),
        offer(`api`, 2, `Ubuntu`),
        offer(`undated`),
        offer(`new`, 3),
        offer(`site`, 5, `Ubuntu`),
        offer(`tool`, 4, `Debian`),
    ]);
    expect(places.map((group) => [group.wsl, group.projects.map((project) => project.name)])).toEqual([
        [`Ubuntu`, [`site`, `api`]],
        [`Debian`, [`tool`]],
        [undefined, [`new`, `old`, `undated`]],
    ]);
});

it.each([
    [`/home/ada/repositories/api`, `api`, `~/repositories`],
    [`/home/ada/api`, `api`, `~`],
    [`/Users/ada/code/api/`, `api`, `~/code`],
    [`C:\\Users\\ada\\repositories\\mig`, `mig`, `~\\repositories`],
    [`D:\\mig`, `mig`, `D:\\`],
    [`/api`, `api`, `/`],
    // A folder that goes by another name than its last part is shown whole.
    [`/home/ada/work/checkout-3`, `shop`, `~/work/checkout-3`],
])(`says %s sits in its parent, home as ~`, (shown, name, where) => {
    expect(whereOf({ shown, name })).toBe(where);
});

// An app too old to say whose a sandbox is means the signed-in account's.
it(`says whose a folder's sandbox is, from the list that knows`, () => {
    const offered = offeredProjects(
        [place(`/translate`, { sandbox: true, holder: `other`, owner: `ada@work.example` }), place(`/shop`, { sandbox: true })],
        [found(`/translate`, { sandbox: true }), found(`/api`, { sandbox: true, holder: `signedOut` }), found(`/notes`)],
        [],
    );
    expect(offered.map(({ name, holder, owner }) => [name, holder, owner])).toEqual([
        [`translate`, `other`, `ada@work.example`],
        [`shop`, `mine`, undefined],
        [`api`, `signedOut`, undefined],
        [`notes`, undefined, undefined],
    ]);
});
