import { createHmac } from "node:crypto";
import { isIPv4 } from "node:net";
import { join } from "node:path";
import { keptKey } from "../auth/signed-payload.js";
import { loadOrMintKey } from "../store/plain-files/minted-key.js";

/* THE NETWORK AN ANONYMOUS CALLER CAME FROM (2026-12-24), as a public door hands it to an extension's backend: a keyed
   hash, equal for one network on every door here and telling nothing of the address to whoever holds it. IPv4 goes whole,
   since a wider range is strangers; IPv6 by its /64, which is one household's or one server's, and which it can write any
   address of. */

// An IPv6 address's first four groups, however its zeros are shortened.
const firstGroups = (ip: string): string => {
    const [head = "", tail] = ip.toLowerCase().split("%")[0]?.split("::") ?? [];
    const before = head === "" ? [] : head.split(":");
    const after = tail === undefined || tail === "" ? [] : tail.split(":");
    const zeros = tail === undefined ? [] : Array.from({ length: Math.max(0, 8 - before.length - after.length) }, () => "0");
    return [...before, ...zeros, ...after].slice(0, 4).map((group) => group.replace(/^0+(?=.)/u, "")).join(":");
};

/** What one network's addresses have in common: the address itself for IPv4, the /64 for IPv6. */
export const networkOf = (ip: string): string => {
    const plain = ip.replace(/^::ffff:(?=\d+\.)/iu, "");
    return isIPv4(plain) ? plain : `${firstGroups(plain)}::/64`;
};

export type NetworkMark = (ip: string) => Promise<string>;

export const networkMarks = (historyRoot: string): NetworkMark => {
    const key = keptKey(() => loadOrMintKey(join(historyRoot, "caller-network.key")));
    return async (ip) => createHmac("sha256", await key()).update(`caller-network:${networkOf(ip)}`).digest("hex").slice(0, 32);
};
