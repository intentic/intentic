import { isIP } from "node:net";
import { clientNetwork } from "@intentic/base/client-network";

type Asked = { readonly req: { header: (name: string) => string | undefined } };

// The caller's address, for rate keys and Turnstile's optional remoteip check: advisory, never an identity. Behind a
// tunnel the socket is the proxy's, so only a forwarded header carries the visitor's. Cloudflare writes the first over
// whatever the visitor sent, and since 2026-12-24 the edge writes the second the same way and drops the first
// (_platform/ingress/src/edge/admission/admission.blood). An edge from before that passes both on as the visitor wrote them, so a
// limit kept per caller always stands beside one over everybody, and what is no address is nobody's.
export const remoteIpOf = (c: Asked): string | undefined => {
    const said = c.req.header("cf-connecting-ip") ?? c.req.header("x-forwarded-for")?.split(",")[0];
    const address = said?.trim() ?? "";
    return isIP(address) === 0 ? undefined : address;
};

/** Who the caller counts as under a limit kept per caller. Undefined where no proxy said, which is everybody at once: a
 * limit that shuts must not be kept under that, or one stranger shuts it for all of them. */
export const callerOf = (c: Asked): string | undefined => {
    const address = remoteIpOf(c);
    return address === undefined ? undefined : clientNetwork(address);
};
