import { homeForSetup } from "./setupRoutes";

// The setup page's old addresses land on Home's ask for the same thing (features/home/newSandbox/).
it.each<[string, Parameters<typeof homeForSetup>[1], object]>([
    [`/setup`, {}, {}],
    [`/setup`, { sandbox: `sbx_7`, machine: `hosted` }, { finish: `sbx_7`, machine: `hosted` }],
    [`/setup`, { elsewhere: `1`, machine: `hosted` }, { machine: `hosted` }],
    [`/start/hosted`, { tier: `not-a-tier` }, { machine: `hosted` }],
    // Checkout's way back: the dialog must know a payment was just made, or it offers the same payment again.
    [`/start/hosted`, { tier: `standard`, plan: `welcome` }, { machine: `hosted`, tier: `standard`, plan: `welcome` }],
    [`/start/hosted`, { plan: `welcome` }, { machine: `hosted` }],
    [`/setup`, { machine: `mine` }, { machine: `mine` }],
    [`/setup`, { machine: `something-else` }, {}],
    [`/setup`, { found: `claude,codex` }, { found: `claude,codex` }],
])(`%s with %j asks Home for a sandbox with %j`, (path, query, asked) => {
    expect(homeForSetup(path, query)).toEqual({ path: `/home`, query: { add: `sandbox`, ...asked } });
});
