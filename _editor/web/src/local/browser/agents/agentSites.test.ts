import { agentSites, shownAddress, shownSite, siteOf } from "./agentSites";

describe(`the sites agents may work on`, () => {
    it(`lists the page in front first, allowed or not, and the rest by name`, () => {
        const agents = { paused: false, sites: { "https://b.test": `act`, "https://a.test": `read`, "http://localhost:5173": `act` } } as const;
        expect(agentSites(agents, `https://news.test`)).toEqual([
            { site: `https://news.test`, mode: `off` },
            { site: `https://a.test`, mode: `read` },
            { site: `https://b.test`, mode: `act` },
            { site: `http://localhost:5173`, mode: `act` },
        ]);
        expect(agentSites(agents, `https://b.test`)[0]).toEqual({ site: `https://b.test`, mode: `act` });
        expect(agentSites({ sites: {} }, undefined)).toEqual([]);
    });

    it(`takes an address by its origin, and none of Intentic's own pages`, () => {
        expect(siteOf(`https://github.com/intentic/intentic?tab=readme#top`)).toBe(`https://github.com`);
        expect(siteOf(`http://localhost:5173/a`)).toBe(`http://localhost:5173`);
        expect([siteOf(undefined), siteOf(``), siteOf(`about:blank`), siteOf(`https://app.intentic.dev/`), siteOf(`https://intentic.dev`)]).toEqual([
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
        ]);
        expect(siteOf(`https://notintentic.dev`)).toBe(`https://notintentic.dev`);
    });

    it(`says a scheme only where it is not the usual one`, () => {
        expect([shownSite(`https://github.com`), shownSite(`http://localhost:5173`)]).toEqual([`github.com`, `http://localhost:5173`]);
        expect([`https://github.com/`, `http://localhost:5173/`, `https://github.com/intentic/`].map(shownAddress)).toEqual([
            `github.com`,
            `http://localhost:5173`,
            `github.com/intentic/`,
        ]);
    });
});
