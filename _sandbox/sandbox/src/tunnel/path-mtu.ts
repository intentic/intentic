import { readFile } from "node:fs/promises";
import { undefinedIfMissing } from "@intentic/base/errors";
import { interfaceOfDefaultRoute } from "./net-probe.js";

// THE SIZE A TUNNEL'S OWN PACKETS MAY HAVE. The Intentic engine gives a sandbox's interface packets of 65520 bytes (its
// keeper's `MTU`), because everything a sandbox sends goes through a user-space network whose speed is its packet size.
// TCP is cut to the real network's size on the way out. A tunnel's packets are UDP datagrams and are sent on in the size
// they were made, and every tunnel client sizes them after the interface: a 64 KB datagram leaves in 45 fragments, and one
// lost loses them all. So where the interface takes more than the internet does, the tunnel is told what the internet takes.
const INTERNET_MTU = 1500;

// `named` when the connection names its own; `fallback` where the interface would mislead the client; otherwise undefined,
// which leaves the client to work it out as it always has.
export const tunnelMtu = (named: number | undefined, interfaceMtu: number | undefined, fallback: number): number | undefined =>
    named ?? (interfaceMtu !== undefined && interfaceMtu > INTERNET_MTU ? fallback : undefined);

// MTU of the interface the default route leaves by; undefined when there is none to read.
export const outwardMtu = async (): Promise<number | undefined> => {
    const name = await interfaceOfDefaultRoute();
    if (name === undefined) {
        return undefined;
    }
    // Gone between the two reads: there is no interface to size a tunnel after.
    const text = await readFile(`/sys/class/net/${name}/mtu`, "utf8").catch(undefinedIfMissing);
    return text === undefined ? undefined : Number(text);
};
