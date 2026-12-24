import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { chosenConnection, offeredConnections, ownToken } from "./gitConnection";

// The install form names the GitHub or GitLab card that will read a private repository, and sends it by id: the first
// for the host unless the reader picked another, and none once a token of the install's own stands in for them all.

const card = (id: string, config: CapabilitySummary["config"]): CapabilitySummary => ({ id, kind: `cli`, status: { state: `active` }, config, secrets: [`token`] });
const CARDS = [
    card(`github-zed`, { provider: `github`, git: `on` }),
    card(`github-ada`, { provider: `github`, git: `on` }),
    card(`work`, { provider: `gitlab`, url: `https://git.example.test`, git: `on` }),
];

test(`the choice sent: the reader's pick while it is offered, else the first; nothing beside a token of its own`, () => {
    const offered = offeredConnections(CARDS, `https://github.com/o/plugin`);
    expect(chosenConnection(offered, undefined, false)).toBe(`github-ada`);
    expect(chosenConnection(offered, `github-zed`, false)).toBe(`github-zed`);
    // A card removed since, or one for another host, falls back to the first rather than naming nothing that exists.
    expect(chosenConnection(offered, `work`, false)).toBe(`github-ada`);
    expect(chosenConnection(offered, `github-zed`, true)).toBe(``);
    expect(chosenConnection([], `github-zed`, false)).toBe(``);
});

test(`a token of the install's own is one typed, or one an edit keeps`, () => {
    expect(ownToken({ token: `  ` }, new Set())).toBe(false);
    expect(ownToken({ token: `ghp_x` }, new Set())).toBe(true);
    expect(ownToken({}, new Set([`token`]))).toBe(true);
});
