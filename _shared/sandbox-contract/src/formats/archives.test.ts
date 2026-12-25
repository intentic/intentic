import { type ArchiveFormat, archiveFormat, archivePrefixOf, archiveRootOf, archiveStem, isBrowsableArchive, wrapsItsOwnName } from "./archives.js";

it.each([
    // A compressed tar is a tar, not its compression; one compressed file holds no directory to enter.
    [`site.tar.gz`, `tar`, `site`, true],
    [`site.tgz`, `tar`, `site`, true],
    [`SITE.ZIP`, `zip`, `SITE`, true],
    [`notes.txt.gz`, `gzip`, `notes.txt`, false],
    // No tool for it, a zip that is a document or a package, and a dotfile.
    [`bundle.7z`, undefined, undefined, false],
    [`report.docx`, undefined, undefined, false],
    [`.zip`, undefined, undefined, false],
] satisfies [string, ArchiveFormat | undefined, string | undefined, boolean][])(
    `reads %s as %s, unpacking to %s, browsable %s`,
    (name, format, stem, browsable) => {
        expect(archiveFormat(name)).toBe(format);
        expect(archiveStem(name)).toBe(stem);
        expect(isBrowsableArchive(name)).toBe(browsable);
    },
);

it(`counts a folder as the archive itself past a browser's copy marker`, () => {
    expect(wrapsItsOwnName(`landing-page`, `landing-page`)).toBe(true);
    expect(wrapsItsOwnName(`landing-page`, `landing-page (2)`)).toBe(true);
    expect(wrapsItsOwnName(`src`, `landing-page`)).toBe(false);
});

describe(`reading a path through an archive`, () => {
    const anyArchive = (): boolean => true;

    it.each([
        [`drop/photos.zip/holiday/a.jpg`, { archive: `drop/photos.zip`, inside: `holiday/a.jpg` }],
        // The inner one is a file in the outer one's unpacked copy, split again there.
        [`outer.zip/inner.zip/a.txt`, { archive: `outer.zip`, inside: `inner.zip/a.txt` }],
        [`.\\drop\\photos.zip\\a.jpg`, { archive: `drop/photos.zip`, inside: `a.jpg` }],
        [`drop/photos.zip`, undefined],
        [`drop/notes/a.md`, undefined],
    ])(`splits %s`, (path, split) => {
        expect(archivePrefixOf(path, anyArchive)).toEqual(split);
    });

    it(`counts the archive itself as archive contents, which reading through it does not`, () => {
        expect(archiveRootOf(`drop/photos.zip`, anyArchive)).toEqual({ archive: `drop/photos.zip`, inside: `` });
        expect(archiveRootOf(`drop/notes`, anyArchive)).toBeUndefined();
    });

    it(`takes the probe's word over the name, so a folder called photos.zip is just a folder`, () => {
        expect(archivePrefixOf(`photos.zip/a.zip/b.jpg`, (path) => path === `photos.zip/a.zip`)).toEqual({
            archive: `photos.zip/a.zip`,
            inside: `b.jpg`,
        });
        expect(archivePrefixOf(`drop/photos.zip/a.jpg`, () => false)).toBeUndefined();
    });
});
