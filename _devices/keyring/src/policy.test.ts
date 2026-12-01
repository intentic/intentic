import { signPqPublicKey } from "@intentic/sandbox-contract/keyring-seal";
import { acceptGrant, NonceBook } from "./policy.js";
import { fakeSandbox } from "./testing.js";
import type { SandboxPin } from "./vault.js";

// acceptGrant against a sandbox's pin, as core.ts hands it the facts: whose key checks the grant, and whether the
// sandbox's hsig/1 key is pinned beside it (policy/keyring-seal.ts, the no-downgrade rule's (d)).

const target = { kind: "sandbox", lane: "shell" } as const;

const pinFor = (sandbox: ReturnType<typeof fakeSandbox>, withSignPq: boolean): SandboxPin => {
    const signPq = signPqPublicKey(sandbox.sign);
    const pin: SandboxPin = { sign: sandbox.sign.publicKey, seal: sandbox.seal.publicKey, fetchedAt: 0 };
    if (withSignPq && signPq !== undefined) {
        pin.signPq = signPq;
    }
    return pin;
};

const accept = (sandbox: ReturnType<typeof fakeSandbox>, pin: SandboxPin) =>
    acceptGrant(sandbox.grant("VPN_FORTI", target).signed, { pinOf: (url) => (url === sandbox.url ? pin : undefined), nonces: new NonceBook(), now: Date.now() });

test("a pin without the sandbox's hsig/1 key takes a grant with or without an hsig/1 signature", () => {
    const sandbox = fakeSandbox();
    expect(accept(sandbox, pinFor(sandbox, false))).toMatchObject({ ok: true });
    sandbox.signsPq = true;
    expect(accept(sandbox, pinFor(sandbox, false))).toMatchObject({ ok: true });
});

test("a pin with the sandbox's hsig/1 key takes only a grant signed with it", () => {
    const sandbox = fakeSandbox();
    expect(accept(sandbox, pinFor(sandbox, true))).toEqual({
        ok: false,
        code: "bad-grant",
        reason: "The grant carries no post-quantum signature, though this keyring holds the sandbox's post-quantum key.",
    });
    sandbox.signsPq = true;
    expect(accept(sandbox, pinFor(sandbox, true))).toMatchObject({ ok: true, grant: { secret: "VPN_FORTI" } });
    // Another sandbox's hsig/1 key pinned in its place: the signature is real, and not by the key pinned.
    const other = fakeSandbox();
    expect(accept(sandbox, { ...pinFor(sandbox, true), signPq: signPqPublicKey(other.sign) })).toMatchObject({ ok: false, code: "bad-grant" });
});
