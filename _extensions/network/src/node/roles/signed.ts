import { checkRequest, fail, type Json, type KeySet, type KeyStatement, pass, REQUEST_WINDOW_MS, type Request, SignedRequestSchema, type Verdict } from "@intentic/network-protocol";
import { heldKeySet } from "../key-sets.js";
import type { NodeStore } from "../node-store.js";
import { suiteVerify } from "../suite-verify.js";
import type { RoleStore } from "./role-store.js";

/* WHO IS ASKING, at the two doors only an author may use (`push` to its shelter, `inbox` to pull what waits there). The
   request rides in the body, signed by one of the author's device keys in force (doors/request.ts in the protocol). This
   holder checks, in order:
   - that there is a signed request at all;
   - the author's key set, from what it holds and the statements the body carries (a push may bring the key that signed);
   - the request: this door, this holder, within five minutes of its clock, over exactly the rest of the body as it was
     sent (no default filled in first), by a key in force, with a signature that verifies;
   - that its nonce was not taken before within the window (kept on disk, so a restart does not reopen it).
   Every refusal here is 401. */

export interface SignedDeps {
    readonly node: NodeStore;
    readonly roles: RoleStore;
    readonly now: () => number;
}

export interface Signed {
    readonly request: Request;
    readonly set: KeySet;
}

// The body as sent, without its request: what the request's `body` digest is over.
const restOf = (raw: Readonly<Record<string, Json>>): Json => Object.fromEntries(Object.entries(raw).filter(([field]) => field !== `request`));

// A request checked for this door at this holder, with the author's key set it was checked against.
export const checkSigned = (deps: SignedDeps, input: { readonly raw: Readonly<Record<string, Json>>; readonly path: string; readonly holder: string; readonly carried?: readonly KeyStatement[] | undefined }): Verdict<Signed> => {
    const signed = SignedRequestSchema.safeParse(input.raw[`request`]);
    if (!signed.success) {
        return fail(`this door takes only a request its author signed`);
    }
    const { author } = signed.data.request;
    const set = heldKeySet(deps.node, author, input.carried ?? []);
    if (!set.ok) {
        return fail(`${author}'s key set does not verify here: ${set.reason}`);
    }
    const now = deps.now();
    const checked = checkRequest(signed.data, { method: `POST`, path: input.path, holder: input.holder, rest: restOf(input.raw), now }, set.value.state, suiteVerify);
    if (!checked.ok) {
        return checked;
    }
    if (!deps.roles.takeNonce(checked.value.nonce, now, REQUEST_WINDOW_MS)) {
        return fail(`this request was taken before: sign a new one`);
    }
    return pass({ request: checked.value, set: set.value });
};
