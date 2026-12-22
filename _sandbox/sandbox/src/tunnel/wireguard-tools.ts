import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { promisify } from "node:util";
import { errorMessage } from "@intentic/base/errors";
import { toolMissing } from "./net-probe.js";
import { outwardMtu, tunnelMtu } from "./path-mtu.js";

// wg-quick, shared by both tunnel kinds. A dial is synchronous, so no client process to supervise: the interface is the
// tunnel, `wg show` answers liveness, and the conf is dialled by PATH, never written to /etc/wireguard.

const exec = promisify(execFile);

// `wg show <if>` succeeds only for an existing WireGuard interface.
export const wireguardUp = async (name: string): Promise<boolean> =>
    exec("wg", ["show", name]).then(
        () => true,
        () => false,
    );

// wg-quick must exist to dial; it arrives with the capability's image fragment, and until then a link reads
// "unavailable" rather than failing.
export const wireguardMissing = async (): Promise<string | undefined> => ((await toolMissing("wg-quick", ["--help"])) ? "wg-quick" : undefined);

// [Peer] Endpoint for display; parsed leniently since a conf with no endpoint (dial-in only peer) is legal.
export const wireguardEndpoint = (conf: string): string | undefined => /^\s*Endpoint\s*=\s*(\S+)/im.exec(conf)?.[1];

// What wg-quick works out for itself on a 1500-byte interface: 80 bytes less, the most its own headers take over IPv6.
const WIREGUARD_MTU = 1420;

// The conf with an MTU for its interface where wg-quick would read a wrong one off the sandbox's (path-mtu.ts). One the
// conf names is the person's, and stays.
export const wireguardConfFor = (conf: string, interfaceMtu: number | undefined): string => {
    const named = /^\s*MTU\s*=\s*(\d+)/im.exec(conf)?.[1];
    const mtu = tunnelMtu(named === undefined ? undefined : Number(named), interfaceMtu, WIREGUARD_MTU);
    return named !== undefined || mtu === undefined ? conf : conf.replace(/^\s*\[Interface\].*$/im, (header) => `${header}\nMTU = ${mtu}`);
};

// Conf holds the interface's private key: written 0600 in a 0700 dir, and only its path ever reaches a command line,
// never the key itself.
export const writeWireguardConf = async (path: string, conf: string): Promise<void> => {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const sized = wireguardConfFor(conf, await outwardMtu());
    await writeFile(path, sized.endsWith("\n") ? sized : `${sized}\n`, { mode: 0o600 });
};

export const wireguardDial = async (confPath: string): Promise<void> => {
    await exec("wg-quick", ["up", confPath]);
};

// Already down, no conf, no wg-quick: all reduce to "not up", the goal state. A failure that leaves the interface up
// throws, since every caller goes on to act as if the tunnel were gone (wg-quick names it after the conf file).
export const wireguardDrop = async (confPath: string): Promise<void> => {
    await exec("wg-quick", ["down", confPath]).catch(async (error: unknown) => {
        const name = basename(confPath, ".conf");
        if (await wireguardUp(name)) {
            throw new Error(`wg-quick could not take ${name} down: ${errorMessage(error)}`, { cause: error });
        }
    });
};
