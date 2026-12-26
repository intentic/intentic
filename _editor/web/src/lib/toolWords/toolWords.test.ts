import { plainToolWords } from "./toolWords";

// The words a maker sees for a call: the act, never the tool or the shell line.
it.each([
    [`cd /work/intentic/_editor/ui/src && cat components/countBadge.ts; rg -n "small|size=" -n components`, `Looking through the project`],
    [`cd /work && pnpm test src`, `Running checks`],
    [`pnpm add left-pad`, `Installing something`],
    // Past an `export` that only sets the PATH, and into a subshell.
    [
        `cd /work/intentic && export PATH=/opt/sandbox/heavy-shims:$PATH; (pnpm --filter @intentic/sandbox test registry 2>&1 | tail -5)`,
        `Running checks`,
    ],
    // Not guessed at, and never printed.
    [`./deploy.sh --prod && curl https://x.test`, `Running a task`],
    [undefined, `Running a task`],
])(`reads the shell line %j as "%s"`, (target, words) => {
    expect(plainToolWords({ name: `Bash`, target })).toBe(words);
});

it(`names a file by its own name only, never a target that is no file`, () => {
    expect(plainToolWords({ name: `Read`, target: `/work/app/src/main.ts` })).toBe(`Reading main.ts`);
    expect(plainToolWords({ name: `Edit`, target: `some words` })).toBe(`Editing a file`);
});
