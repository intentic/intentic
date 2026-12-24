import type { NameLookup } from "@intentic/base/acme";
import { allThere, challengeName, type DomainDns, lookAtDomain, recordsOf } from "./domain-dns.js";

// The owner's three records, as their zone answers for them. Each way DNS says "at the edge" counts: a CNAME by the
// edge's name, and an ALIAS, a flattened CNAME or an A by its addresses alone.

const EDGE = `198.51.100.9`;
const target = { domain: `dev.acme.test`, sandboxId: `abcdef012345`, edgeHost: `ingress.sbx.test`, zone: `sbx.test` };

// A zone holding `records`; a name under the domain it does not list answers as `*`.
const zoneWith = (records: Record<string, NameLookup>, zone = `acme.test`, elsewhere: Record<string, string[]> = {}): DomainDns => ({
    zoneOf: async () => ({ zone, nameservers: [`ns.acme.test`] }),
    lookUp: async (name, nameservers) => {
        expect(nameservers).toEqual([`ns.acme.test`]);
        return records[name] ?? (name.startsWith(`check-`) ? records[`*`] : undefined);
    },
    addresses: async (name) => (name === target.edgeHost ? [EDGE, `2001:db8::9`] : (elsewhere[name] ?? [])),
});

const alias = (cname: string): NameLookup => ({ cname, addresses: [] });
const proof = { "_acme-challenge.dev.acme.test": alias(challengeName(target)) };

it(`finds the three records in place, and says which are the owner's to make`, async () => {
    const look = await lookAtDomain(target, zoneWith({ "dev.acme.test": alias(target.edgeHost), "*": alias(target.edgeHost), ...proof }));
    expect(allThere(look)).toBe(true);
    expect(recordsOf(target, look)).toEqual([
        { kind: `sandbox`, type: `CNAME`, name: `dev.acme.test`, value: `ingress.sbx.test`, state: `ok` },
        { kind: `apps`, type: `CNAME`, name: `*.dev.acme.test`, value: `ingress.sbx.test`, state: `ok` },
        { kind: `proof`, type: `CNAME`, name: `_acme-challenge.dev.acme.test`, value: `_acme-challenge.abcdef012345.sbx.test`, state: `ok` },
    ]);
});

it(`takes the edge's own addresses, or an alias that ends at them, for the record`, async () => {
    const look = await lookAtDomain(
        target,
        zoneWith({ "dev.acme.test": { addresses: [EDGE] }, "*": alias(`edge.acme.test`), ...proof }, `acme.test`, {
            "edge.acme.test": [EDGE, `2001:db8::9`],
        }),
    );
    expect(allThere(look)).toBe(true);
});

it(`asks for an A record where the domain is a zone of its own`, async () => {
    const look = await lookAtDomain(target, zoneWith({}, `dev.acme.test`));
    expect(recordsOf(target, look)[0]).toEqual({ kind: `sandbox`, type: `A`, name: `dev.acme.test`, value: EDGE, state: `missing` });
});

it(`says a record is missing, points elsewhere, or is behind Cloudflare's proxy`, async () => {
    const look = await lookAtDomain(
        target,
        zoneWith({ "dev.acme.test": { addresses: [`104.21.3.4`, `2606:4700:3030::1`] }, "*": alias(`old.host.test`) }, `acme.test`, {
            "old.host.test": [`203.0.113.4`],
        }),
    );
    expect(look).toEqual({ sandbox: { state: `proxied` }, apps: { state: `elsewhere`, found: `old.host.test` }, proof: { state: `missing` } });
    expect(allThere(look)).toBe(false);
});

it(`is no proof when the challenge names another sandbox`, async () => {
    const other = challengeName({ sandboxId: `0123456789ab`, zone: target.zone });
    const look = await lookAtDomain(target, zoneWith({ "_acme-challenge.dev.acme.test": alias(other) }));
    expect(look.proof).toEqual({ state: `elsewhere`, found: other });
});

it(`does not take one stray address beside the edge's for the edge`, async () => {
    const look = await lookAtDomain(target, zoneWith({ "dev.acme.test": { addresses: [EDGE, `203.0.113.4`] } }));
    expect(look.sandbox.state).toBe(`elsewhere`);
});
