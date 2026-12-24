import { randomBytes } from "node:crypto";
import { resolve4, resolve6 } from "node:dns/promises";
import { BlockList, isIPv6 } from "node:net";
import type { DomainRecord } from "@intentic/api-contract";
import { lookUpName, type NameLookup, zoneOf } from "@intentic/base/acme";
import { z } from "zod";

// What the DNS of a sandbox's own domain must say, and what it says now. Three records: the domain and every name under
// it at the edge, and the certificate's challenge at a name of ours, which is where the CA's proof is then written
// without anybody touching the owner's DNS again. That last one names one sandbox by its id, so it is also the proof of
// whose domain it is: nobody can claim a domain whose DNS does not name their sandbox.

export interface DomainTarget {
    readonly domain: string;
    // The sandbox's 12-hex id, and the edge's own hostname and zone.
    readonly sandboxId: string;
    readonly edgeHost: string;
    readonly zone: string;
}

// Where the CA's challenge for a sandbox's domain is answered, for as long as one order takes.
export const challengeName = (target: Pick<DomainTarget, `sandboxId` | `zone`>): string => `_acme-challenge.${target.sandboxId}.${target.zone}`;

const RecordLookSchema = z.object({ state: z.enum([`ok`, `missing`, `elsewhere`, `proxied`]), found: z.string().optional() });
export const DomainLookSchema = z.object({
    sandbox: RecordLookSchema,
    apps: RecordLookSchema,
    proof: RecordLookSchema,
    // The edge's IPv4 when the domain is a zone of its own, where DNS allows no CNAME: that record is then an A.
    apexAddress: z.string().optional(),
});
type RecordLook = z.infer<typeof RecordLookSchema>;
export type DomainLook = z.infer<typeof DomainLookSchema>;

export interface DomainDns {
    readonly zoneOf: typeof zoneOf;
    readonly lookUp: typeof lookUpName;
    // A name's addresses as anybody resolves them, its aliases followed; empty for none.
    readonly addresses: (name: string) => Promise<readonly string[]>;
}

const systemDns: DomainDns = {
    zoneOf,
    lookUp: lookUpName,
    addresses: async (name) =>
        // allow(silent-catch): a name that resolves to nothing has no addresses, which is the answer.
        (await Promise.all([resolve4(name).catch((): string[] => []), resolve6(name).catch((): string[] => [])])).flat(),
};

// Cloudflare's published ranges (cloudflare.com/ips): a record behind its proxy answers with one of these.
const CLOUDFLARE = new BlockList();
for (const range of [
    `173.245.48.0/20`,
    `103.21.244.0/22`,
    `103.22.200.0/22`,
    `103.31.4.0/22`,
    `141.101.64.0/18`,
    `108.162.192.0/18`,
    `190.93.240.0/20`,
    `188.114.96.0/20`,
    `197.234.240.0/22`,
    `198.41.128.0/17`,
    `162.158.0.0/15`,
    `104.16.0.0/13`,
    `104.24.0.0/14`,
    `172.64.0.0/13`,
    `131.0.72.0/22`,
    `2400:cb00::/32`,
    `2606:4700::/32`,
    `2803:f800::/32`,
    `2405:b500::/32`,
    `2405:8100::/32`,
    `2a06:98c0::/29`,
    `2c0f:f248::/32`,
]) {
    const [network = ``, prefix = ``] = range.split(`/`);
    CLOUDFLARE.addSubnet(network, Number(prefix), isIPv6(network) ? `ipv6` : `ipv4`);
}
const isCloudflare = (address: string): boolean => CLOUDFLARE.check(address, isIPv6(address) ? `ipv6` : `ipv4`);

const elsewhere = (found: NameLookup, addresses: readonly string[]): RecordLook => {
    if (addresses.some(isCloudflare)) {
        return { state: `proxied` };
    }
    const at = found.cname ?? addresses[0];
    return at === undefined ? { state: `missing` } : { state: `elsewhere`, found: at };
};

export const lookAtDomain = async (target: DomainTarget, dns: DomainDns = systemDns): Promise<DomainLook> => {
    const { domain, edgeHost } = target;
    const [zone, edge] = await Promise.all([dns.zoneOf(domain), dns.addresses(edgeHost)]);
    const lookUp = (name: string): Promise<NameLookup | undefined> => dns.lookUp(name, zone?.nameservers ?? []);
    // At the edge by its name, or by nothing but its addresses, which is what an ALIAS, a flattened CNAME or an A gives.
    const atEdge = async (name: string): Promise<RecordLook> => {
        const found = await lookUp(name);
        if (found === undefined || found.cname === edgeHost) {
            return { state: found === undefined ? `missing` : `ok` };
        }
        const addresses = found.cname === undefined ? found.addresses : await dns.addresses(found.cname);
        return addresses.length > 0 && addresses.every((address) => edge.includes(address)) ? { state: `ok` } : elsewhere(found, addresses);
    };
    const proof = async (): Promise<RecordLook> => {
        const found = await lookUp(`_acme-challenge.${domain}`);
        return found === undefined
            ? { state: `missing` }
            : found.cname === challengeName(target)
              ? { state: `ok` }
              : elsewhere(found, found.addresses);
    };
    const [sandbox, apps, proven] = await Promise.all([
        atEdge(domain),
        // A name nobody has asked for before, so no resolver on the way holds a miss for it.
        atEdge(`check-${randomBytes(6).toString(`hex`)}.${domain}`),
        proof(),
    ]);
    const four = edge.find((address) => !isIPv6(address));
    return { sandbox, apps, proof: proven, ...(zone?.zone === domain && four !== undefined ? { apexAddress: four } : {}) };
};

export const allThere = (look: DomainLook): boolean => [look.sandbox, look.apps, look.proof].every(({ state }) => state === `ok`);

// The records as the owner is asked for them, each with what was last found.
export const recordsOf = (target: DomainTarget, look: DomainLook): DomainRecord[] => {
    const { domain, edgeHost } = target;
    return [
        look.apexAddress === undefined
            ? { kind: `sandbox`, type: `CNAME`, name: domain, value: edgeHost, ...look.sandbox }
            : { kind: `sandbox`, type: `A`, name: domain, value: look.apexAddress, ...look.sandbox },
        { kind: `apps`, type: `CNAME`, name: `*.${domain}`, value: edgeHost, ...look.apps },
        { kind: `proof`, type: `CNAME`, name: `_acme-challenge.${domain}`, value: challengeName(target), ...look.proof },
    ];
};
