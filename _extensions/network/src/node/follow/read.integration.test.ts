import { ENVELOPES_PAGE_MAX, KEY_SET_MAX, KEYS_PAGE_MAX, type KeyStatement } from "@intentic/network-protocol";
import type { PeerAnswer } from "../../peers/net.js";
import { holderAt, keySetFrom } from "../authors.js";
import { fakeInternet, type Host } from "../fake-door.testing.js";
import { mergeKeySet } from "../key-sets.js";
import type { NodeNet } from "../node-net.js";
import { cleanUp, sandboxAt } from "../sandbox.testing.js";
import { readHolders } from "./read.js";

/* READING AN AUTHOR FROM HOLDERS THAT SERVE TOO MUCH.
   - A holder whose heads claim counts far past anything the author signed, and which serves none of them: the read asks
     it for one page, says the claim could not be backed, and goes on; it neither lays out a page for every claimed
     count nor keeps asking pages that bring nothing.
   - Holders that each serve as much of the key set as a holder keeps (KEY_SET_MAX): read all at once beside what this
     node holds, that is more than one reading takes, and the author could not be read at all. */

afterAll(cleanUp);

describe(`reading an author from its holders`, () => {
    it(`stops at the first page of claimed counts a holder backs with nothing`, async () => {
        const hosts = new Map<string, Host>();
        const internet = fakeInternet(hosts);
        const a = sandboxAt(`a.test`, hosts, internet.net);
        const self = await a.node.self.ensure();
        const claimed = ENVELOPES_PAGE_MAX * 50_000;
        let pages = 0;
        const net: Pick<NodeNet, `get`> = {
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

    it(`reads a key set from holders that each serve a full one, beside what this node holds`, async () => {
        const hosts = new Map<string, Host>();
        const internet = fakeInternet(hosts);
        const a = sandboxAt(`a.test`, hosts, internet.net);
        const b = sandboxAt(`b.test`, hosts, internet.net);
        const { author } = await a.node.self.ensure();
        const [inception] = a.node.store.statements(author);
        if (inception === undefined) {
            throw new Error(`a holds no inception`);
        }
        expect(mergeKeySet(b.node.store, author, [inception], Date.now()).ok).toBe(true);
        // Every holder pages KEY_SET_MAX statements (copies of the inception will do: a reading counts what it is handed).
        const page: KeyStatement[] = Array.from({ length: KEYS_PAGE_MAX }, () => inception);
        const last = KEY_SET_MAX / KEYS_PAGE_MAX - 1;
        const net: Pick<NodeNet, `get` | `resolve`> = {
            resolve: internet.net.resolve,
            get: async (_host, path): Promise<PeerAnswer> => {
                const at = Number(new URL(`https://x${path}`).searchParams.get(`cursor`) ?? `0`);
                return { status: 200, body: JSON.parse(JSON.stringify(at < last ? { author, statements: page, cursor: String(at + 1) } : { author, statements: page })) };
            },
        };
        const holders = [`h1.test`, `h2.test`, `h3.test`, `h4.test`].map(holderAt);
        const set = await keySetFrom({ store: b.node.store, net, now: Date.now }, author, holders, AbortSignal.timeout(60_000));
        expect(set.ok).toBe(true);
        // Parsing four holders' full sets, each read beside what this node holds, takes about five seconds, past the default.
    }, 30_000);
});
