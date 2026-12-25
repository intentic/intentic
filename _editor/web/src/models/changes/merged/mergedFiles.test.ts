import type { GitChange, WorkspaceModule } from "@intentic/sandbox-contract/schemas/git/git";
import { fileGroups, joinedDiff, type ListedFile, mergedFiles, twinNames } from "./mergedFiles";

const change = (path: string, status: GitChange["status"] = `modified`, additions = 1, deletions = 0): GitChange => ({ path, status, additions, deletions });

describe(`the files of several merges`, () => {
    // Newest first, as a row holds them.
    const merges = (...files: GitChange[][]) => files.map((held, index) => ({ repo: `app`, sha: `sha${String(files.length - index)}`, at: files.length - index, files: held }));

    test(`list each file once, with every merge's lines and the merges in the order they were made`, () => {
        const files = mergedFiles(merges([change(`a.ts`, `modified`, 3, 1), change(`b.ts`)], [change(`a.ts`, `modified`, 10, 4)]));

        expect(files.map((file) => file.path)).toEqual([`a.ts`, `b.ts`]);
        expect(files[0]).toMatchObject({ additions: 13, deletions: 5 });
        expect(files[0]?.touches.map(({ sha }) => sha)).toEqual([`sha1`, `sha2`]);
    });

    test.each<[string, GitChange["status"][], GitChange["status"] | undefined]>([
        [`made, then edited`, [`added`, `modified`], `added`],
        [`edited, then removed`, [`modified`, `deleted`], `deleted`],
        [`removed, then put back`, [`deleted`, `added`], `modified`],
        [`made, then removed`, [`added`, `deleted`], undefined],
    ])(`say what became of one %s`, (_, statuses, became) => {
        const oldestFirst = statuses.map((status) => [change(`a.ts`, status)]);

        expect(mergedFiles(merges(...oldestFirst.toReversed()))[0]?.status).toBe(became);
    });

    test(`count nothing for a binary, rather than zero`, () => {
        expect(mergedFiles(merges([{ path: `logo.png`, status: `modified` }]))[0]).not.toHaveProperty(`additions`);
    });
});

describe(`several merges of one file as one diff`, () => {
    test(`runs from before the first to after the last`, () => {
        expect(joinedDiff([{ after: `1` }, { before: `1`, after: `2` }])).toEqual({ after: `2` });
        expect(joinedDiff([{ before: `0`, after: `1` }, { before: `1` }])).toEqual({ before: `0` });
    });

    test(`is not drawn over somebody else's change in between, nor over sides that are not whole text`, () => {
        expect(joinedDiff([{ before: `0`, after: `1` }, { before: `theirs`, after: `2` }])).toBeUndefined();
        expect(joinedDiff([{ binary: true }, { binary: true }])).toBeUndefined();
        expect(joinedDiff([{ before: `0`, after: `1` }, { partial: { patch: `@@` } }])).toBeUndefined();
    });
});

describe(`files by module`, () => {
    const MODULES: readonly WorkspaceModule[] = [
        { dir: `_editor/web`, name: `@shop/web` },
        { dir: `_editor/ui`, name: `@shop/ui` },
        { dir: `_devices/desktop`, name: `desktop` },
    ];
    const listed = (repo: string, path: string, additions?: number): ListedFile => ({ key: `${repo}/${path}`, repo, path, status: `modified`, ...(additions === undefined ? {} : { additions }) });
    const grouped = (files: readonly ListedFile[]) =>
        fileGroups(files, (repo) => (repo === `app` ? MODULES : []), `Workspace`).map(({ name, where, packaged, files: held }) => [name, where, packaged, held.length]);

    test(`stand under their package's own name, the one most work went into first`, () => {
        const files = [listed(`app`, `_editor/ui/Row.vue`, 2), listed(`app`, `_editor/web/a.ts`, 5), listed(`app`, `_editor/web/b.ts`, 50)];

        expect(grouped(files)).toEqual([
            [`web`, `app/_editor/web`, true, 2],
            [`ui`, `app/_editor/ui`, true, 1],
        ]);
        expect(fileGroups(files, () => MODULES, ``)[0]?.files.map((file) => file.path)).toEqual([`_editor/web/b.ts`, `_editor/web/a.ts`]);
    });

    test(`no package claims stand under the folder beside the packages, or their repository`, () => {
        expect(
            grouped([
                listed(`app`, `_devices/android/app/src/main/kotlin/Shell.kt`, 4),
                listed(`app`, `docs/guide/start.md`, 3),
                listed(`app`, `README.md`, 2),
                listed(`root`, `AGENTS.md`, 1),
            ]),
        ).toEqual([
            [`android`, `app/_devices/android`, false, 1],
            [`docs`, `app/docs`, false, 1],
            [`app`, `app`, false, 1],
            [`Workspace`, ``, false, 1],
        ]);
    });

    test(`say which names a module holds twice`, () => {
        expect([...twinNames([listed(`app`, `client/mod.rs`), listed(`app`, `board/mod.rs`), listed(`app`, `board/row.rs`)])]).toEqual([`mod.rs`]);
    });

    test(`a lockfile neither ranks its module nor counts towards it`, () => {
        const [first, second] = fileGroups([listed(`app`, `pnpm-lock.yaml`, 9_000), listed(`app`, `_editor/web/a.ts`, 1)], () => MODULES, ``);

        expect(first?.name).toBe(`web`);
        expect(second).toMatchObject({ name: `app`, additions: 0 });
    });
});
