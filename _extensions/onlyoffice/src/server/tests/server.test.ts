import { parseOpen, workspacePath } from "../server.js";

describe(`an open request`, () => {
    it(`carries what it is told, on defaults for what it is not`, () => {
        const asked = { path: `brief.docx`, mode: `edit`, theme: `dark`, engine: `server`, resume: `tok`, lang: `de`, origin: `https://app.example` } as const;
        expect(parseOpen(asked)).toEqual(asked);
        expect(parseOpen({ path: `a/../brief.docx`, agent: `conv-1`, mode: `view`, engine: `docker` })).toEqual({
            path: `brief.docx`,
            agent: `conv-1`,
            mode: `view`,
            theme: `light`,
            engine: `browser`,
        });
    });

    it(`refuses a path out of the workspace, a mode it does not know, and a resume that is not a token`, () => {
        expect(parseOpen({ path: `../etc/passwd`, mode: `edit` })).toBeUndefined();
        expect(parseOpen({ path: `brief.docx`, mode: `write` })).toBeUndefined();
        expect(parseOpen({ path: `brief.docx`, mode: `edit`, resume: 7 })).toBeUndefined();
        expect(parseOpen(undefined)).toBeUndefined();
        expect(workspacePath(`/abs.docx`)).toBeUndefined();
    });
});
