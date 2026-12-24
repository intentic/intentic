/* WHO AN ADDRESS COUNTS AS, for a limit kept per caller. An IPv4 address is one caller. An IPv6 one is not: a customer is
given a /64 at least and may use any address in it, so a limit kept per address is no limit to them. The edge counts the
same way (_platform/ingress/src/rules/clients.blood). */

const MAPPED = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/iu;

const groupsIn = (part: string | undefined): string[] => (part === undefined || part === "" ? [] : part.split(":"));

// How much of the eight a run of groups takes: an IPv4 tail stands for two.
const widthOf = (groups: readonly string[]): number => groups.reduce((sum, group) => sum + (group.includes(".") ? 2 : 1), 0);

/** The network one caller at `ip`, a valid address, has to itself: the address itself for IPv4, its /64 for IPv6. */
export const clientNetwork = (ip: string): string => {
    const address = ip.split("%", 1)[0] ?? "";
    if (!address.includes(":")) {
        return address;
    }
    const mapped = MAPPED.exec(address)?.[1];
    if (mapped !== undefined) {
        return mapped;
    }
    const [head, tail] = address.split("::");
    const [left, right] = [groupsIn(head), groupsIn(tail)];
    const groups =
        tail === undefined ? left : [...left, ...Array.from({ length: Math.max(0, 8 - widthOf(left) - widthOf(right)) }, () => "0"), ...right];
    const network = groups.slice(0, 4).map((group) => Number.parseInt(group, 16).toString(16));
    return `${network.join(":")}::/64`;
};
