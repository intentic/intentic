import "@intentic/testing/dom";
import { refusalWords } from "./landPress";

// A refused land names what stopped it: a press answered only with "hit a conflict", on a card that then looked as it had
// before, was pressed again and again (2026-12-22).

const blocked = (path: string, reason: `workspace` | `diverged`) => ({ path, reason });

it.each([
    [`the reader's own edits before the agent's clashes`, { repo: `app`, paths: [blocked(`src/a.ts`, `diverged`), blocked(`src/b.ts`, `workspace`)] }, `app/src/b.ts`],
    [`two clashing files and a count of the rest`, { repo: `root`, paths: [`a.ts`, `b.ts`, `c.ts`, `d.ts`].map((path) => blocked(path, `diverged`)) }, `a.ts, b.ts, and 2 more files`],
    [`the repository it could not reach`, { repo: `api`, paths: [] }, `api`],
])(`names %s`, (_case, conflict, words) => {
    expect(refusalWords([{ ...conflict, clean: 0 }])).toContain(words);
});
