import { unstubbed } from "@intentic/testing";
import type { SandboxRpc } from "../client/sandbox/sandboxRpc";

// The one fake of the typed daemon client, for every suite; type-checked with them, never bundled (nothing the app loads
// imports it).

// What a suite answers for, per contract group: the procedures its code under test calls, typed as the client has them.
export type SandboxRpcStubs = { readonly [G in keyof SandboxRpc]?: Partial<SandboxRpc[G]> };

// The typed daemon client a suite installs over sandboxRpc's: a stubbed procedure answers as stubbed, and any other
// throws naming itself (`sandboxRpc.git.log was called…`), so a call the suite did not expect says which one it was.
export const fakeSandboxRpc = (stubs: SandboxRpcStubs = {}): SandboxRpc =>
    unstubbed<SandboxRpc>(
        `sandboxRpc`,
        Object.fromEntries(Object.entries(stubs).map(([group, procedures]) => [group, unstubbed(`sandboxRpc.${group}`, procedures ?? {})])),
    );

// The same client answered by one function told the procedure by name (`members.list`), for a suite whose page calls many
// and that asserts on what was sent.
export const namedSandboxRpc = (answer: (procedure: string, input?: unknown) => Promise<unknown>): SandboxRpc =>
    // SAFETY: every group and procedure reads as a function forwarding to `answer`, which is all the client's callers use.
    new Proxy({} as SandboxRpc, {
        get: (_client, group) =>
            new Proxy({}, { get: (_group, procedure) => (input?: unknown) => answer(`${String(group)}.${String(procedure)}`, input) }),
    });
