import "@intentic/testing/dom";
import { refusalWords } from "./landPress";

// Pins what a refused Land now says for itself: which files stopped it and whose they are to clear, since the card it was
// pressed on can look exactly as it did before.

const blocked = (path: string, reason: `workspace` | `diverged` | `binary`) => ({ path, reason });

describe(`what a refused land says`, () => {
    it(`names the reader's own uncommitted edits first, since only they can move them`, () => {
        const words = refusalWords([{ repo: `app`, paths: [blocked(`src/a.ts`, `diverged`), blocked(`src/b.ts`, `workspace`)], clean: 3 }]);
        expect(words).toBe(`Your own uncommitted edits to app/src/b.ts are in the way, so nothing was applied. Commit them, then try again.`);
    });

    it(`names the clashing files for the agent to resolve, counting past the second`, () => {
        const paths = [`a.ts`, `b.ts`, `c.ts`, `d.ts`].map((path) => blocked(path, `diverged`));
        expect(refusalWords([{ repo: `root`, paths: paths.slice(0, 1), clean: 0 }])).toBe(`It conflicts on a.ts, so nothing was applied. Open the agent to resolve it.`);
        expect(refusalWords([{ repo: `root`, paths, clean: 0 }])).toContain(`a.ts, b.ts, and 2 more files`);
    });

    it(`names the repository a land could not reach, which has no file to name`, () => {
        expect(refusalWords([{ repo: `api`, paths: [], clean: 0 }])).toContain(`api`);
    });
});
