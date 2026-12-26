import type { ApprovedAction } from "@intentic/extension-api";
import { EnvelopesPageSchema } from "@intentic/network-protocol";
import { z } from "zod";
import { testIdentity } from "../server/identity.testing.js";
import type { ApprovalItem } from "../server/publisher.js";
import { NetworkStore } from "../server/store.js";
import type { Source } from "../wire.js";
import type { Holder } from "./authors.js";
import { fakeInternet, type Host, type Override } from "./fake-door.testing.js";
import { followAuthor, type FollowRead } from "./follow/follow.js";
import { FollowStore } from "./follow/follow-store.js";
import type { PeerNet } from "../peers/net.js";
import { createNode, type Node } from "./node.js";
import { nodeSettingsOf } from "./policy.js";
import type { Filed } from "./publishing.js";

/* SANDBOXES FOR THE MULTI-NODE SUITES: each a store, a node and a follower as the backend builds them, answering at its
   own host on a fake internet (fake-door.testing.ts), on one shared clock that moves a second each time it is read. */

export const clock = { at: Date.parse(`2026-12-05T09:00:00Z`) };
const now = (): number => (clock.at += 1000);

export interface Sandbox {
    readonly host: string;
    readonly identity: ReturnType<typeof testIdentity>;
    readonly store: NetworkStore;
    readonly node: Node;
    readonly follows: FollowStore;
    readonly filed: Map<string, ApprovalItem>;
    readonly logs: string[];
    // Its settings, which a suite may change as the owner would.
    readonly settings: Record<string, string | boolean>;
}

// A sandbox at `host`, its doors answering on the fake internet. Deliveries and announcements ask 8 bits of work, so a
// suite stays quick. With `recovery`, its identity publishes a recovery key it can `recover` with (testIdentity).
export const sandboxAt = (
    host: string,
    hosts: Map<string, Host>,
    net: PeerNet,
    settings: Record<string, string | boolean> = {},
    options: { readonly recovery?: boolean } = {},
): Sandbox => {
    const values = { ...settings };
    const store = new NetworkStore(`:memory:`);
    const identity = testIdentity(host, host.split(`.`)[0], options);
    const filed = new Map<string, ApprovalItem>();
    const logs: string[] = [];
    const node = createNode({
        db: store.db,
        fullText: store.fullText,
        identity,
        settings: async () => nodeSettingsOf(values),
        fileApproval: async (item) => {
            filed.set(item.id, item);
        },
        net,
        now,
        log: (message) => logs.push(message),
        deliverBits: 8,
        announceBits: 8,
    });
    hosts.set(host, { identity, handler: node.door });
    return { host, identity, store, node, follows: new FollowStore(store.db), filed, logs, settings: values };
};

// A fake internet of its own, and sandboxes set up at hosts on it.
export const internetOf = () => {
    const hosts = new Map<string, Host>();
    const internet = fakeInternet(hosts);
    return {
        hosts,
        internet,
        net: internet.net,
        at: (host: string, settings: Record<string, string | boolean> = {}) => sandboxAt(host, hosts, internet.net, settings),
    };
};

export const authorOf = (sandbox: Sandbox): string => sandbox.node.self.author() ?? ``;
// The device key a sandbox signs with now, as it last checked.
export const signerOf = (sandbox: Sandbox): string => sandbox.node.self.known()?.signer ?? ``;

// A node's own doors, but with one count of its author left out of every page of envelopes it serves.
export const withholding =
    (sandbox: Sandbox, n: number): Override =>
    async (request) => {
        if (new URL(request.url).pathname !== `/v4/envelopes`) {
            return undefined;
        }
        const answer = await sandbox.node.door(request, { route: `v4/envelopes`, at: Date.now(), proofOfWork: undefined });
        const page = EnvelopesPageSchema.parse(await answer?.json());
        return Response.json({ envelopes: page.envelopes.filter((each) => each.head.n !== n) });
    };

// A person's yes on a filed draft, carried out as the approvals queue hands it over; the envelope it wrote.
export const approve = async (at: Sandbox, filed: Filed): Promise<string> => {
    if (filed.kind !== `filed`) {
        throw new Error(`expected a draft filed for approval, got ${JSON.stringify(filed)}`);
    }
    const yes: ApprovedAction = { id: filed.id, digest: filed.digest, summary: ``, details: ``, approvedAt: clock.at, actionRules: {} };
    const outcome = await at.node.perform(yes);
    if (outcome?.outcome !== `done`) {
        throw new Error(`the yes was not carried out: ${JSON.stringify(outcome)}`);
    }
    return outcome.result?.replace(/^envelope /u, ``) ?? ``;
};

// A source of kind `intentic4` the reader follows, and one read of it with the follower.
export const followIn = (reader: Sandbox, address: string): Source => reader.store.add({ kind: `intentic4`, address, label: address }, clock.at);
export const readSource = (reader: Sandbox, net: PeerNet, source: Source, extra: readonly Holder[] = []): Promise<FollowRead> =>
    followAuthor(
        {
            store: reader.store,
            follows: reader.follows,
            node: reader.node.store,
            net,
            extraHolders: () => extra,
            finder: reader.node.roles.finder,
            roles: reader.node.roles.roles,
            now,
        },
        source,
        AbortSignal.timeout(20_000),
    );

// The feed items a source holds now, with their proofs and originals.
const ItemRowSchema = z.object({ id: z.string(), nativeId: z.string(), record: z.string(), proof: z.string(), original: z.string().nullable() });
export const itemsOf = (reader: Sandbox, sourceId: string) =>
    reader.store.db
        .prepare(`SELECT id, nativeId, record, proof, original FROM items WHERE sourceId = ? ORDER BY nativeId`)
        .all(sourceId)
        .map((raw) => {
            const row = ItemRowSchema.parse(raw);
            return { id: row.id, nativeId: row.nativeId, record: z.looseObject({}).parse(JSON.parse(row.record)), proof: z.looseObject({}).parse(JSON.parse(row.proof)), original: row.original === null ? null : z.json().parse(JSON.parse(row.original)) };
        });
