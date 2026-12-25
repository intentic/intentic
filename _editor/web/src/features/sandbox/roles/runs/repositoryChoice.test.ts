// The answer a role's checkout is cut by: every repository, later ones included, is stored as nothing, so the picker must
// come back to nothing when the last one is ticked, and what the row draws of it must stay a glance at any count.
import { copyBytes, EVERY_CHIP, repositoryChips, splitRepositories, withRepository } from "./repositoryChoice";

const REPOS = [`api`, `docs`, `web`];
const many = (count: number): string[] => Array.from({ length: count }, (_, at) => `repo-${at}`);

describe(`one repository put in or left out`, () => {
    it(`names the rest when one is left out of every repository`, () => {
        expect(withRepository(REPOS, undefined, `docs`, false)).toEqual([`api`, `web`]);
    });

    it(`is every repository again once the last one is put back`, () => {
        expect(withRepository(REPOS, [`api`, `web`], `docs`, true)).toBeUndefined();
    });

    it(`is an empty list, not every repository, once the last one is left out`, () => {
        expect(withRepository(REPOS, [`api`], `api`, false)).toEqual([]);
    });

    it(`keeps a name on the list that is no repository now, and counts it nowhere`, () => {
        expect(withRepository(REPOS, [`gone`], `api`, true)).toEqual([`gone`, `api`]);
        expect(splitRepositories(REPOS, [`gone`, `api`])).toEqual({ held: [`api`], left: [`docs`, `web`] });
    });
});

describe(`what the row draws of a narrowed answer`, () => {
    const drawn = (total: number, held: number) => {
        const repos = many(total);
        const { chips, moreHeld, moreLeft } = repositoryChips(splitRepositories(repos, repos.slice(0, held)));
        return { lit: chips.filter((chip) => chip.on).length, dimmed: chips.filter((chip) => !chip.on).length, moreHeld, moreLeft };
    };

    it(`is every repository while they fit, the ones in first`, () => {
        expect(repositoryChips(splitRepositories(REPOS, [`web`])).chips.map((chip) => [chip.word, chip.on])).toEqual([
            [`web`, true],
            [`api`, false],
            [`docs`, false],
        ]);
        expect(drawn(EVERY_CHIP, 5)).toEqual({ lit: 5, dimmed: 7, moreHeld: 0, moreLeft: 0 });
    });

    it(`is only the exception past that: the few in, or the few left out`, () => {
        expect(drawn(23, 4)).toEqual({ lit: 4, dimmed: 0, moreHeld: 0, moreLeft: 0 });
        expect(drawn(23, 20)).toEqual({ lit: 0, dimmed: 3, moreHeld: 0, moreLeft: 0 });
    });

    it(`counts what is past the exception's own share`, () => {
        expect(drawn(23, 11)).toEqual({ lit: 8, dimmed: 0, moreHeld: 3, moreLeft: 0 });
        expect(drawn(23, 13)).toEqual({ lit: 0, dimmed: 8, moreHeld: 0, moreLeft: 2 });
    });
});

it(`sums one conversation's copy with the workspace's own, and says nothing while a repository in it is unmeasured`, () => {
    const bytes = new Map([
        [`root`, 10],
        [`api`, 100],
        [`docs`, 1000],
    ]);
    expect(copyBytes([], bytes)).toBe(10);
    expect(copyBytes([`api`, `docs`], bytes)).toBe(1110);
    expect(copyBytes([`api`, `web`], bytes)).toBeUndefined();
});
