import { liveStepOf } from "./liveStep";

describe(`liveStepOf`, () => {
    it(`says a command past the cd it leads with, and keeps the whole of it to copy`, () => {
        const command = `cd /work/intentic; sed -n 60,110p src/cli.ts; rg -n "registry" _tools`;
        const step = liveStepOf(`Bash`, command)!;
        expect(step.line).toBe(`sed -n 60,110p src/cli.ts; rg -n "registry" _tools`);
        expect(step.target).toBe(command);
        expect(step.shell?.cwd).toBe(`/work/intentic`);
        expect(step.shell?.rows.map((row) => row.map((token) => token.text).join(``))).toEqual([`sed -n 60,110p src/cli.ts;`, `rg -n "registry" _tools`]);
    });

    it(`keeps a line that is only a cd`, () => {
        expect(liveStepOf(`Bash`, `cd /work`)?.line).toBe(`cd /work`);
    });

    it(`leaves any other tool's target as it was written`, () => {
        expect(liveStepOf(`Read`, `src/a.ts`)).toEqual({ tool: `Read`, target: `src/a.ts`, line: `src/a.ts`, shell: undefined });
    });

    it(`is no step without a target`, () => {
        expect(liveStepOf(`Bash`, undefined)).toBeUndefined();
        expect(liveStepOf(`Bash`, ` `)).toBeUndefined();
        expect(liveStepOf(undefined, `src/a.ts`)).toBeUndefined();
    });
});
