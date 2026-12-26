import { agentSites, siteOf } from "./agentSites";

// No agent is let work on Intentic's own pages, nor on a paired sandbox's, nor on what is no site's.
it.each([
    [`https://github.com/intentic/intentic?tab=readme#top`, `https://github.com`],
    [`http://localhost:5173/a`, `http://localhost:5173`],
    [`https://notintentic.dev`, `https://notintentic.dev`],
    [`https://app.intentic.dev/`, undefined],
    [`https://intentic.dev`, undefined],
    [`https://a.sbx.example/files`, undefined],
    [`about:blank`, undefined],
    [``, undefined],
    [undefined, undefined],
])(`takes %s by its origin where agents may be let on it`, (url, site) => {
    expect(siteOf(url, [{ url: `https://a.sbx.example` }])).toBe(site);
});

it(`lists the page in front first, allowed or not, and the rest by name`, () => {
    const agents = { sites: { "https://b.test": `act`, "https://a.test": `read` } } as const;
    expect(agentSites(agents, `https://news.test`)).toEqual([
        { site: `https://news.test`, mode: `off` },
        { site: `https://a.test`, mode: `read` },
        { site: `https://b.test`, mode: `act` },
    ]);
    expect(agentSites(agents, `https://b.test`)[0]).toEqual({ site: `https://b.test`, mode: `act` });
});
