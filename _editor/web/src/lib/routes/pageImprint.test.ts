import { pageImprint } from "./pageImprint";

// A page is remembered by its path and the part of it open, never by the rest of its query.
test.each([
    [{}, ``],
    [{ section: `instructions` }, `?section=instructions`],
    [{ step: `test`, view: `installed` }, `?view=installed&step=test`],
    [{ provider: `openai` }, ``],
    [{ section: `` }, ``],
    [{ section: [`a`, `b`] }, ``],
])(`with %o it is remembered as the path and %j`, (query, part) => {
    expect(pageImprint({ path: `/sandbox/agent`, query })).toBe(`/sandbox/agent${part}`);
});
