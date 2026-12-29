import { type AccountReader, connectWays, mayChangeAccount, type WayFacts } from "./accountRows";

// One account's row in a provider's panel: who connected it, which presses the reader gets on it, and the ways in they may
// take. Full access keeps every press; someone given AI accounts of their own changes only the accounts they connected and
// never sees a way the sandbox would refuse them.

const FULL: AccountReader = { full: true, ownAccounts: false, email: `ada@acme.dev` };
const OWN: AccountReader = { full: false, ownAccounts: true, email: `jo@acme.dev` };
const NEITHER: AccountReader = { full: false, ownAccounts: false, email: `jo@acme.dev` };

describe(`mayChangeAccount`, () => {
    it(`lets Full access change every account, recorded or not`, () => {
        expect(mayChangeAccount({ connectedBy: `jo@acme.dev` }, FULL)).toBe(true);
        expect(mayChangeAccount({}, FULL)).toBe(true);
    });

    it(`lets someone with AI accounts of their own change only the ones they connected`, () => {
        expect(mayChangeAccount({ connectedBy: `JO@acme.dev` }, OWN)).toBe(true);
        expect(mayChangeAccount({ connectedBy: `ada@acme.dev` }, OWN)).toBe(false);
        // Connected before anybody was recorded: nobody's but Full access's.
        expect(mayChangeAccount({}, OWN)).toBe(false);
    });

    it(`lets nobody else change any, their own address or not`, () => {
        expect(mayChangeAccount({ connectedBy: `jo@acme.dev` }, NEITHER)).toBe(false);
        expect(mayChangeAccount({ connectedBy: `jo@acme.dev` }, { ...OWN, email: undefined })).toBe(false);
    });
});

describe(`connectWays`, () => {
    // Grok's three ways in: its own xAI account, Grok Build's sign-in, and SuperGrok under Claude Code.
    const grok = (may: WayFacts[`may`]): WayFacts => ({
        native: { name: `xAI account`, addable: true },
        doors: [{ door: `build`, name: `Grok Build sign-in` }],
        routed: `SuperGrok`,
        may,
    });

    it(`draws no translator way for someone who may only start a provider's own sign-in`, () => {
        const ways = connectWays(grok({ native: true, routed: false }));
        expect(ways.map((way) => way.via)).toEqual([`native`, `native`]);
        expect(ways.some((way) => way.via === `routed`)).toBe(false);
    });

    it(`leads with the provider's default sign-in, and names each so a menu of them can be read`, () => {
        const ways = connectWays(grok({ native: true, routed: true }));
        expect(ways.map((way) => way.name)).toEqual([`xAI account`, `Grok Build sign-in`, `SuperGrok`]);
        // OpenCode holds the one xAI credential, so once it is in the next way leads.
        expect(connectWays({ ...grok({ native: true, routed: true }), native: { name: `xAI account`, addable: false } })[0]?.variant).toBe(`build`);
    });

    it(`draws nothing at all where the reader may start no sign-in`, () => {
        expect(connectWays(grok({ native: false, routed: false }))).toEqual([]);
        expect(connectWays({ doors: [], routed: `ChatGPT subscription`, may: { native: true, routed: false } })).toEqual([]);
    });
});
