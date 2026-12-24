import { derivedDiffSource, type DiffRawSource, diffRawUrls } from "./diffRaw";

// The URLs a review surface hands its diff viewer, and the source read back out of them: the derived-text route takes the
// same query, so the two must round-trip for every source.
it.each<[DiffRawSource, string, `added` | `modified` | `deleted`]>([
    [{ source: `working`, repo: `root`, side: `unstaged` }, `Specyfikacja Warunków & Zamówienia.docx`, `modified`],
    [{ source: `working`, repo: `app`, side: `staged`, view: { repo: `app`, branch: `feature/a-b` } }, `a.docx`, `modified`],
    [{ source: `working`, repo: `app`, side: `staged`, view: { agent: `session-1` } }, `a.docx`, `modified`],
    [{ source: `agent`, agent: `abc123`, repo: `web` }, `docs/spec.pdf`, `added`],
    [{ source: `commit`, sha: `a`.repeat(40), repo: `web` }, `docs/landed.pdf`, `modified`],
    [{ source: `checkpoint`, snapshot: `s-9`, scope: `root` }, `deck.pptx`, `deleted`],
])(`reads %o back out of the side URLs built for it`, (source, path, status) => {
    const urls = diffRawUrls(source, path, status);
    expect(derivedDiffSource(urls)).toEqual({ ...source, path } as never);
    // A side that does not exist is never asked for.
    expect([urls.beforeRaw === undefined, urls.afterRaw === undefined]).toEqual([status === `added`, status === `deleted`]);
});

it(`answers nothing for a diff with no sides, or one built by something else`, () => {
    expect(derivedDiffSource({})).toBeUndefined();
    expect(derivedDiffSource({ afterRaw: `/somewhere/else?x=1` })).toBeUndefined();
});
