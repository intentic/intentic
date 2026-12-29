import { sandboxSummary } from "../../testing/sandboxSummary";
import { addressingOf } from "./addressingOf";
import { selectEndpoint } from "./endpoint";

// Which address and id a listed row is probed by. A row that only points at a sandbox from elsewhere carries a token that
// sandbox never had, so its id must come off the address, or no address of it ever counts as answering.

const MINTED = `aaaaaaaaaaaa`;
const ADDRESS = `https://sandbox-${MINTED}.elsewhere.test`;

describe(`addressingOf`, () => {
    it(`takes a sandbox set up here at its token and its loopback name`, () => {
        const row = sandboxSummary({ id: `s1`, daemonUrl: ADDRESS, daemonVersion: `1.2.3`, localHostname: `${MINTED}.local.here.test` });
        expect(addressingOf(row, ADDRESS)).toEqual({
            daemonUrl: ADDRESS,
            token: `token-s1`,
            localId: undefined,
            hosted: null,
            localHostname: `${MINTED}.local.here.test`,
        });
    });

    it(`takes one connected by its address at the id that address carries, and neither of the row's own`, () => {
        const row = sandboxSummary({ id: `s1`, daemonUrl: ADDRESS, localHostname: `bbbbbbbbbbbb.local.here.test` });
        expect(addressingOf(row, ADDRESS)).toEqual({ daemonUrl: ADDRESS, token: undefined, localId: MINTED, hosted: null, localHostname: null });
    });

    // Marked `unanswered`, the tunnel was asked about again every ten seconds for as long as the page was open.
    it(`settles on that sandbox's tunnel once it answers there`, async () => {
        const row = sandboxSummary({ id: `s1`, daemonUrl: ADDRESS, localHostname: `bbbbbbbbbbbb.local.here.test` });
        const tunnelAlone = async (input: RequestInfo | URL): Promise<Response> => {
            if (!String(input).startsWith(ADDRESS)) {
                throw new TypeError(`Failed to fetch`);
            }
            return new Response(JSON.stringify({ ok: true, sandboxId: MINTED }), { status: 200 });
        };
        expect(await selectEndpoint(addressingOf(row, ADDRESS), tunnelAlone)).toEqual({ kind: `public`, base: ADDRESS });
    });
});
