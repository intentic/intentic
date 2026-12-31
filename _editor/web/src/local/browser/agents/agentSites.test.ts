import { agentSites, shownSite, siteOf } from "./agentSites";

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

it(`takes a site signed in to with another account for another site, and says which`, () => {
    const site = siteOf(`https://github.com/a`, [], { id: 3, name: `Work` });
    // As the app calls it (its browser/accounts.rs `said`).
    expect(site).toBe(`https://github.com #3 Work`);
    expect(siteOf(`https://app.intentic.dev/`, [], { id: 3, name: `Work` })).toBeUndefined();
    expect([`https://github.com`, site ?? ``, `http://a.test #12 Mia #2 (old)`].map(shownSite)).toEqual([
        `github.com`,
        `github.com (Work)`,
        `http://a.test (Mia #2 (old))`,
    ]);
    expect(agentSites({ sites: { "https://github.com": `act` } }, site)[0]).toEqual({ site: `https://github.com #3 Work`, mode: `off` });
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

// This computer's own agents ask for no site first, so calling one off that nobody turned off would be untrue.
it(`calls the page in front off on Intentic OS only once it was turned off`, () => {
    const agents = { sites: { "https://b.test": `act` }, device: true, off: [`https://a.test`] } as const;
    const modeOf = (site: string) => agentSites(agents, site)[0]?.mode;
    expect([`https://a.test`, `https://b.test`, `https://news.test`].map(modeOf)).toEqual([`off`, `act`, `unsaid`]);
});
