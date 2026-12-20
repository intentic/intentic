import { vocabularyFor } from "../../../workbench/views/vocabulary";
import { landsOnto, landWord, startedFrom } from "./branchLanding";

// Pins what a conversation started from a branch says where its work goes: the branch's name in place of "Land", and to a
// maker (hands-off) only "Accept", the branch being a developer's word.

describe(`a branch start's land wording`, () => {
    it(`keeps the vocabulary's own word on the main line`, () => {
        const developer = vocabularyFor(`developer`);
        expect(landWord(undefined, developer)).toBe(`Land now`);
        expect(landWord([], developer)).toBe(`Land now`);
        expect(startedFrom(undefined)).toBeUndefined();
    });

    it(`says it commits to the branch, by the branch's own name`, () => {
        expect(landWord([{ repo: `apps/web`, branch: `feature/login` }], vocabularyFor(`developer`))).toBe(`Land to apps/web · feature/login`);
        expect(landsOnto([{ repo: `root`, branch: `release` }])).toBe(`release`);
    });

    it(`says only Accept to a maker, without the branch`, () => {
        expect(landWord([{ repo: `web`, branch: `feature/annual-copy` }], vocabularyFor(`maker`))).toBe(`Accept`);
    });

    it(`names where it started from, the repository first when it is not the workspace's own`, () => {
        expect(startedFrom([{ repo: `root`, branch: `release` }])).toBe(`from release`);
        expect(startedFrom([{ repo: `apps/web`, branch: `feature/login` }])).toBe(`from apps/web · feature/login`);
    });
});
