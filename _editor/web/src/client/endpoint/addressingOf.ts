import type { SandboxSummary } from "@intentic/api-contract";
import { sandboxIdOfDaemonUrl } from "@intentic/sandbox-contract/ids/hostnames";
import { rememberedLocalId } from "../directory/deviceDirectory";
import { connectedByAddress } from "../sandbox/connectedByAddress";
import type { Addressing } from "./endpoint";

// What a listed row says of where its sandbox answers (endpoint.ts Addressing): the one place a row's fields become an
// address to probe and the id expected there.
export const addressingOf = (sandbox: SandboxSummary, publicUrl: string): Addressing => {
    // Connected by its address: the row's token and the loopback name made from it are not the sandbox's own, so the id
    // its address carries says who should answer. An address with no id in it leaves the row's own fields to try.
    const minted = connectedByAddress(sandbox) ? sandboxIdOfDaemonUrl(publicUrl) : undefined;
    if (minted !== undefined) {
        return { daemonUrl: publicUrl, token: undefined, localId: minted, hosted: sandbox.hosted, localHostname: null };
    }
    return {
        daemonUrl: publicUrl,
        // Null on a member's row: no id to derive a loopback candidate from, so the tunnel it is (endpoint.ts).
        token: sandbox.token ?? undefined,
        // Null too on a row opened directly while the platform is down (directMode.ts): the id this device remembered for it
        // stands in, so a sandbox on this computer is still dialled here.
        localId: sandbox.token === null ? rememberedLocalId(sandbox.id) : undefined,
        hosted: sandbox.hosted,
        // Forwarded, never recomputed: the platform owns the certificate zone (endpoint.ts Addressing).
        localHostname: sandbox.localHostname,
    };
};
