import { Resolver } from "node:dns/promises";

// Authoritative TXT lookup for a DNS-01 challenge: a recursive resolver would cache the pre-publish NXDOMAIN for the
// zone's SOA minimum. A failure never throws, since the caller is a poll with a deadline; it reads as no values, and
// `reached` says whether that was the zone answering or this host never getting through to it.

// A nameserver silent this long won't answer in one poll; tries: 1 since the poll is the retry.
const QUERY_TIMEOUT_MS = 3_000;

// The resolver codes that are a nameserver answering "no such record" rather than failing to answer at all.
const ANSWERED_EMPTY = new Set(["ENOTFOUND", "ENODATA"]);

export interface TxtLookup {
    // The values every one of the zone's nameservers serves; empty when any of them did not answer.
    readonly values: string[];
    // How many of the zone's nameservers answered, a TXT set or a definitive no: "none" also covers a zone whose
    // nameservers could not be found. A host whose network blocks or intercepts direct DNS sees "none" forever.
    readonly reached: "all" | "some" | "none";
}

const resolverFor = (servers?: readonly string[]): Resolver => {
    const resolver = new Resolver({ timeout: QUERY_TIMEOUT_MS, tries: 1 });
    if (servers !== undefined) {
        resolver.setServers([...servers]);
    }
    return resolver;
};

// Walks up from the full name to the zone it is in and that zone's nameservers; walking down would stop at the TLD, and
// a challenge record's own name never carries NS records.
export const zoneOf = async (name: string): Promise<{ readonly zone: string; readonly nameservers: string[] } | undefined> => {
    const resolver = resolverFor();
    const labels = name.split(".");
    // Stops before the last label: a TLD's nameservers know the delegation, not what's inside it.
    for (let index = 0; index < labels.length - 1; index += 1) {
        const zone = labels.slice(index).join(".");
        // Each answer decides whether the next query runs.
        // allow(silent-catch): nothing visible yet, since the caller is a poll with a deadline.
        const nameservers = await resolver.resolveNs(zone).catch(() => []);
        if (nameservers.length > 0) {
            return { zone, nameservers };
        }
    }
    return undefined;
};

// One nameserver's TXT values, or undefined when it never answered (its address unknown, a timeout, a refusal).
const askNameserver = async (nameserver: string, recordName: string): Promise<string[] | undefined> => {
    const addresses = await resolverFor()
        .resolve4(nameserver)
        // allow(silent-catch): an unresolvable nameserver is one this host cannot reach; the caller polls again.
        .catch(() => []);
    if (addresses.length === 0) {
        return undefined;
    }
    try {
        const records = await resolverFor(addresses).resolveTxt(recordName);
        // A TXT record arrives as 255-byte strings; the value is their concatenation.
        return records.map((chunks) => chunks.join(""));
    } catch (error) {
        return error instanceof Error && "code" in error && ANSWERED_EMPTY.has(String(error.code)) ? [] : undefined;
    }
};

// Intersects each nameserver's TXT values rather than taking the union: a value on one but not another means the zone
// is still propagating, not yet published.
export const resolveTxtAuthoritatively = async (recordName: string): Promise<TxtLookup> => {
    const nameservers = (await zoneOf(recordName))?.nameservers ?? [];
    const answers = await Promise.all(nameservers.map((nameserver) => askNameserver(nameserver, recordName)));
    const answered = answers.filter((values) => values !== undefined);
    const reached = answered.length === 0 ? "none" : answered.length === answers.length ? "all" : "some";
    const values = reached === "all" ? answered.reduce((shared, next) => shared.filter((value) => next.includes(value)), answered[0] ?? []) : [];
    return { values, reached };
};

// Where a name points, as its zone says now.
export interface NameLookup {
    // The name it is an alias of, lowercase and without the trailing dot.
    readonly cname?: string;
    // Its own addresses; an alias to another zone usually comes without any.
    readonly addresses: readonly string[];
}

const ask = async <T>(question: Promise<T[]>): Promise<T[] | undefined> => {
    try {
        return await question;
    } catch (error) {
        return error instanceof Error && "code" in error && ANSWERED_EMPTY.has(String(error.code)) ? [] : undefined;
    }
};

const lookWith = async (resolver: Resolver, name: string): Promise<NameLookup | undefined> => {
    const aliases = await ask(resolver.resolveCname(name));
    if (aliases === undefined) {
        return undefined;
    }
    const cname = aliases[0]?.toLowerCase().replace(/\.$/, "");
    if (cname !== undefined) {
        return { cname, addresses: [] };
    }
    const [four, six] = await Promise.all([ask(resolver.resolve4(name)), ask(resolver.resolve6(name))]);
    return four === undefined && six === undefined ? undefined : { addresses: [...(four ?? []), ...(six ?? [])] };
};

// Asks the zone's own nameservers, so a record made a moment ago is seen and one looked for too early is not cached as
// missing. A host that reaches none of them asks its own resolver instead. Undefined when nothing answered at all.
export const lookUpName = async (name: string, nameservers: readonly string[]): Promise<NameLookup | undefined> => {
    for (const nameserver of nameservers) {
        const addresses = await resolverFor()
            .resolve4(nameserver)
            // allow(silent-catch): an unresolvable nameserver is one this host cannot reach; the next one is asked
            .catch(() => []);
        const found = addresses.length === 0 ? undefined : await lookWith(resolverFor(addresses), name);
        if (found !== undefined) {
            return found;
        }
    }
    return lookWith(resolverFor(), name);
};
