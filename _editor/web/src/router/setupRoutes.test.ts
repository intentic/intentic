import { homeForSetup, setupRoutes } from "./setupRoutes";

// The setup page's old addresses land on Home's ask for the same thing (features/home/newSandbox/).
describe(`an old setup address`, () => {
    it(`asks Home for a new sandbox`, () => {
        expect(homeForSetup(`/setup`, {})).toEqual({ path: `/home`, query: { add: `sandbox` } });
    });

    it(`finishes the row it named, on a machine of ours where it asked for one (the failure mail's second link)`, () => {
        expect(homeForSetup(`/setup`, { sandbox: `sbx_7` })).toEqual({ path: `/home`, query: { add: `sandbox`, finish: `sbx_7` } });
        expect(homeForSetup(`/setup`, { sandbox: `sbx_7`, machine: `hosted` })).toEqual({
            path: `/home`,
            query: { add: `sandbox`, finish: `sbx_7`, machine: `hosted` },
        });
    });

    it(`picks a machine of ours where it asked for one, an older app's "elsewhere" included, with the tier it named`, () => {
        expect(homeForSetup(`/setup`, { elsewhere: `1`, machine: `hosted` })).toEqual({ path: `/home`, query: { add: `sandbox`, machine: `hosted` } });
        expect(homeForSetup(`/start/hosted`, { tier: `standard` })).toEqual({
            path: `/home`,
            query: { add: `sandbox`, machine: `hosted`, tier: `standard` },
        });
        expect(homeForSetup(`/start/hosted`, { tier: `not-a-tier` })).toEqual({ path: `/home`, query: { add: `sandbox`, machine: `hosted` } });
    });

    // Checkout's way back: the dialog must know a payment was just made, or it offers the same payment again.
    it(`carries checkout's "plan=welcome" with the tier it sold`, () => {
        expect(homeForSetup(`/start/hosted`, { tier: `standard`, plan: `welcome` })).toEqual({
            path: `/home`,
            query: { add: `sandbox`, machine: `hosted`, tier: `standard`, plan: `welcome` },
        });
        expect(homeForSetup(`/start/hosted`, { plan: `welcome` })).toEqual({ path: `/home`, query: { add: `sandbox`, machine: `hosted` } });
    });

    it(`carries the site's "Get the command", which asks for a machine of the reader's own`, () => {
        expect(homeForSetup(`/setup`, { machine: `mine` })).toEqual({ path: `/home`, query: { add: `sandbox`, machine: `mine` } });
        expect(homeForSetup(`/setup`, { machine: `something-else` })).toEqual({ path: `/home`, query: { add: `sandbox` } });
    });

    it(`carries what the desktop app found signed in on this computer`, () => {
        expect(homeForSetup(`/setup`, { found: `claude,codex` })).toEqual({ path: `/home`, query: { add: `sandbox`, found: `claude,codex` } });
    });

    it(`keeps the setup page's name, so a link naming it still lands`, () => {
        expect(setupRoutes.map((route) => [route.path, route.name, `redirect` in route])).toEqual([[`/setup`, `setup`, true]]);
    });
});
