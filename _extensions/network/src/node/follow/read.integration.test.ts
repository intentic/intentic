import { ENVELOPES_PAGE_MAX } from "@intentic/network-protocol";
import { holderAt } from "../authors.js";
import type { PeerAnswer, PeerNet } from "../../peers/net.js";
import { internetOf } from "../sandbox.testing.js";
import { readHolders } from "./read.js";

/* A holder whose heads claim counts far past anything the author signed, and which serves none of them: the read asks it
   for one page, says the claim could not be backed, and goes on; it neither lays out a page for every claimed count nor
   keeps asking pages that bring nothing. */

describe(`reading an author from its holders`, () => {
    it(`stops at the first page of claimed counts a holder backs with nothing`, async () => {
        const a = internetOf().at(`a.test`);
        const self = await a.node.self.ensure();
        const claimed = ENVELOPES_PAGE_MAX * 50_000;
        let pages = 0;
        const net: Pick<PeerNet, `get`> = {
            get: async (_host, path): Promise<PeerAnswer> => {
                if (path.includes(`/heads?`)) {
                    return { status: 200, body: { heads: [{ author: self.author, keys: [{ key: self.signer, max: claimed, held: [[1, claimed]] }] }] } };
                }
                pages += 1;
                return { status: 200, body: { envelopes: [] } };
            },
        };
        const read = await readHolders({ node: a.node.store, net, now: Date.now }, self.author, self.state, [holderAt(`liar.test`)], AbortSignal.timeout(30_000));
        expect(pages).toBe(1);
        expect(read.taken).toBe(0);
        expect(read.problems).toEqual([expect.stringContaining(`served none of them`)]);
    });
});
