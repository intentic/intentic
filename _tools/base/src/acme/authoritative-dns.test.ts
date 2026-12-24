import { lookUpName, resolveTxtAuthoritatively, zoneOf } from "./authoritative-dns.js";

// Fake delegation: an apex with nameservers, names beneath it without, and per-nameserver TXT data — enough to exercise
// which zone gets asked and what counts as published.

const dns = {
    // Only the apex carries NS records, as in a real delegation.
    ns: new Map<string, string[]>(),
    addresses: new Map<string, string[]>(),
    // `<nameserver address> <name>`, or the name alone for the host's own resolver → what it is an alias of
    aliases: new Map<string, string>(),
    // nameserver address → record name → the TXT strings it serves
    txt: new Map<string, string[][]>(),
    // nameserver addresses that never answer, as behind a network that blocks direct DNS
    silent: new Set<string>(),
    nsQueries: [] as string[],
};

jest.doMock("node:dns/promises", () => {
    const notFound = (): never => {
        throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
    };
    const timedOut = (): never => {
        throw Object.assign(new Error("ETIMEOUT"), { code: "ETIMEOUT" });
    };
    class Resolver {
        private servers: string[] = [];
        setServers(servers: string[]): void {
            this.servers = servers;
        }
        async resolveNs(name: string): Promise<string[]> {
            dns.nsQueries.push(name);
            return dns.ns.get(name) ?? notFound();
        }
        async resolve4(name: string): Promise<string[]> {
            return dns.silent.has(this.servers[0] ?? "") ? timedOut() : (dns.addresses.get(name) ?? notFound());
        }
        async resolve6(): Promise<string[]> {
            return dns.silent.has(this.servers[0] ?? "") ? timedOut() : notFound();
        }
        async resolveCname(name: string): Promise<string[]> {
            const server = this.servers[0];
            if (server !== undefined && dns.silent.has(server)) {
                return timedOut();
            }
            const alias = dns.aliases.get(server === undefined ? name : `${server} ${name}`);
            return alias === undefined ? notFound() : [alias];
        }
        async resolveTxt(_name: string): Promise<string[][]> {
            const server = this.servers[0] ?? "";
            return dns.silent.has(server) ? timedOut() : (dns.txt.get(server) ?? notFound());
        }
    }
    return { Resolver };
});

const RECORD = "_acme-challenge.0f310c3c4db4.local.intentic.dev";

beforeEach(() => {
    dns.ns.clear();
    dns.addresses.clear();
    dns.aliases.clear();
    dns.txt.clear();
    dns.silent.clear();
    dns.nsQueries.length = 0;
    dns.ns.set("intentic.dev", ["one.ns.test", "two.ns.test"]);
    dns.addresses.set("one.ns.test", ["10.0.0.1"]);
    dns.addresses.set("two.ns.test", ["10.0.0.2"]);
});

it("asks the zone's own nameservers, found by walking up from the record", async () => {
    dns.txt.set("10.0.0.1", [["published"]]);
    dns.txt.set("10.0.0.2", [["published"]]);
    expect(await resolveTxtAuthoritatively(RECORD)).toEqual({ values: ["published"], reached: "all" });
    // Four steps, not three: the record carries an extra label (`<id>.local.<zone>`), the kind of change a walk
    // hardcoded to a fixed depth would break on.
    expect(dns.nsQueries).toEqual([RECORD, "0f310c3c4db4.local.intentic.dev", "local.intentic.dev", "intentic.dev"]);
});

it("reports only what EVERY nameserver serves, so a half-propagated zone reads as not yet published", async () => {
    dns.txt.set("10.0.0.1", [["published"]]);
    dns.txt.set("10.0.0.2", []);
    expect(await resolveTxtAuthoritatively(RECORD)).toEqual({ values: [], reached: "all" });
});

it("joins the strings a long TXT record arrives in", async () => {
    dns.txt.set("10.0.0.1", [["first", "second"]]);
    dns.txt.set("10.0.0.2", [["first", "second"]]);
    expect(await resolveTxtAuthoritatively(RECORD)).toEqual({ values: ["firstsecond"], reached: "all" });
});

it("reads a resolution failure as nothing published rather than an error", async () => {
    dns.ns.clear();
    expect(await resolveTxtAuthoritatively(RECORD)).toEqual({ values: [], reached: "none" });
});

it("tells a nameserver answering no such record apart from one that never answers", async () => {
    dns.txt.set("10.0.0.1", [["published"]]);
    expect(await resolveTxtAuthoritatively(RECORD)).toEqual({ values: [], reached: "all" });
    dns.silent.add("10.0.0.2");
    expect(await resolveTxtAuthoritatively(RECORD)).toEqual({ values: [], reached: "some" });
    dns.silent.add("10.0.0.1");
    expect(await resolveTxtAuthoritatively(RECORD)).toEqual({ values: [], reached: "none" });
});

describe("where a name points", () => {
    const NAME = "dev.intentic.dev";
    const SERVERS = ["one.ns.test", "two.ns.test"];

    it("finds the zone a name is in with its nameservers, and none for a name nobody delegated", async () => {
        expect(await zoneOf(NAME)).toEqual({ zone: "intentic.dev", nameservers: SERVERS });
        expect(await zoneOf("dev.nowhere.test")).toBeUndefined();
    });

    it("reads an alias as its zone serves it, however it is spelled", async () => {
        dns.aliases.set(`10.0.0.1 ${NAME}`, "Edge.Example.Test.");
        expect(await lookUpName(NAME, SERVERS)).toEqual({ cname: "edge.example.test", addresses: [] });
    });

    it("reads the addresses of a name that is no alias, and a name that is not there as pointing nowhere", async () => {
        expect(await lookUpName(NAME, SERVERS)).toEqual({ addresses: [] });
        dns.addresses.set(NAME, ["192.0.2.7"]);
        expect(await lookUpName(NAME, SERVERS)).toEqual({ addresses: ["192.0.2.7"] });
    });

    it("asks the next nameserver after a silent one, and this host's own resolver when none answers", async () => {
        dns.silent.add("10.0.0.1");
        dns.aliases.set(`10.0.0.2 ${NAME}`, "second.example.test");
        dns.aliases.set(NAME, "cached.example.test");
        expect(await lookUpName(NAME, SERVERS)).toEqual({ cname: "second.example.test", addresses: [] });
        dns.silent.add("10.0.0.2");
        expect(await lookUpName(NAME, SERVERS)).toEqual({ cname: "cached.example.test", addresses: [] });
    });
});
