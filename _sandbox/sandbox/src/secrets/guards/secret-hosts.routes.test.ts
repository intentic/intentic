import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { ManageRight } from "@intentic/sandbox-contract/schemas/members";
import { unstubbed } from "@intentic/testing";
import { call } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import { memoryCapabilitiesStore } from "../../capabilities/capabilities-slice.testing.js";
import { errorCode, proven } from "../../harness/route-client.testing.js";
import type { WidenRequest, WidenVerdict } from "../gates/host-guard-gate.js";
import { effectiveHostGuards } from "./host-guards.js";
import { createSecretHostRoutes, type SecretHostRoutesDeps } from "./secret-hosts.routes.js";
import { fakeDevices, fakeKeyring, type FakeKeyring, pointerOf } from "../device/keyring.testing.js";
import { secretsSliceFake } from "../secrets-slice.testing.js";
import { provenTurnHeaders } from "../../seams/workload-stamp.testing.js";

// Who may change a secret's host guard turns on the change, not a role: turning it on or taking hosts off it is open to
// every caller the route admits; turning it off or adding a host is the owner's, asked for on a card when the agent's
// CLI wants it and refused to anybody else. Driven through the handlers with the request context the middleware hands on.

const github: Capability = { id: "github", kind: "cli", config: { provider: "github", token: "gh-token" } };

interface Setup {
    readonly routes: ReturnType<typeof createSecretHostRoutes>;
    readonly slice: ReturnType<typeof secretsSliceFake>;
    readonly widened: WidenRequest[];
}

// `owner`: whether the caller holds the owner's bearer. `defaults`: a connector's own hosts per capability id.
const setup = (options: {
    readonly owner: boolean;
    // What the signed-in person who is not the owner was given: Secrets lets them loosen as the owner does.
    readonly manages?: readonly ManageRight[];
    readonly defaults?: ReadonlyMap<string, readonly string[]>;
    readonly widen?: WidenVerdict;
    readonly keyrings?: Readonly<Record<string, FakeKeyring>>;
}): Setup => {
    const slice = secretsSliceFake(fakeDevices(options.keyrings ?? {}));
    const widened: WidenRequest[] = [];
    const deps: SecretHostRoutesDeps = {
        auth: options.owner ? undefined : unstubbed<NonNullable<SecretHostRoutesDeps["auth"]>>("auth", { authorize: async () => ({ ...proven("cy@example.com", "collaborator"), manages: options.manages ?? [] }) }),
        capabilities: memoryCapabilitiesStore([github]),
        secretRegistry: async () => [{ name: "GITHUB_TOKEN", value: "ghp_value", source: "sandbox" }],
        secretHostGuards: slice.secretHostGuards,
        secretHostMode: slice.secretHostMode,
        deviceSecrets: slice.deviceSecrets,
        hostGuards: async () => effectiveHostGuards(await slice.secretHostGuards.list(), options.defaults ?? new Map()),
        hostGuardGate: unstubbed<SecretHostRoutesDeps["hostGuardGate"]>("hostGuardGate", {
            widen: async (request) => {
                widened.push(request);
                return options.widen ?? { refusal: "nobody was asked" };
            },
        }),
    };
    return { routes: createSecretHostRoutes(deps), slice, widened };
};

const signedIn: OrpcContext = { headers: new Headers(), method: "PUT", url: "/secrets/hosts/GITHUB_TOKEN" };
// The agent's CLI: the per-boot token the grant middleware already checked, and the conversation its shell belongs to.
const agentCli: OrpcContext = { ...signedIn, headers: new Headers({ "x-intentic-agent": "agent-token", ...provenTurnHeaders("conv-7") }) };

const GITHUB_ON = { subject: "GITHUB_TOKEN", kind: "secret" as const, guard: true, hosts: ["api.github.com"] };

test("anybody the route admits may turn a guard on, and take hosts off it down to none", async () => {
    const { routes, slice, widened } = setup({ owner: false });
    expect(
        await call(routes.setHosts, { subject: "GITHUB_TOKEN", guard: true, hosts: ["api.github.com", "github.com"] }, { context: signedIn }),
    ).toEqual({
        guard: true,
        hosts: ["api.github.com", "github.com"],
    });
    expect(await call(routes.setHosts, { subject: "GITHUB_TOKEN", guard: true, hosts: [] }, { context: signedIn })).toEqual({
        guard: true,
        hosts: [],
    });
    expect(await slice.secretHostGuards.list()).toEqual([{ subject: "GITHUB_TOKEN", kind: "secret", guard: true, hosts: [] }]);
    expect(widened).toEqual([]);
});

test("turning a guard off or adding a host, from a signed-in person who does not run secrets, is refused, and the guard stays", async () => {
    const { routes, slice, widened } = setup({ owner: false });
    await slice.secretHostGuards.set(GITHUB_ON);
    expect(
        await errorCode(
            call(routes.setHosts, { subject: "GITHUB_TOKEN", guard: true, hosts: ["api.github.com", "evil.example"] }, { context: signedIn }),
        ),
    ).toBe("FORBIDDEN");
    expect(await errorCode(call(routes.setHosts, { subject: "GITHUB_TOKEN", guard: false, hosts: ["api.github.com"] }, { context: signedIn }))).toBe(
        "FORBIDDEN",
    );
    expect(await slice.secretHostGuards.list()).toEqual([GITHUB_ON]);
    expect(widened).toEqual([]);
});

test("a loosening from the agent's CLI asks the owner in its conversation, and is stored only on their yes", async () => {
    const approved = setup({ owner: false, widen: { approvedBy: "owner@corp.com" } });
    await approved.slice.secretHostGuards.set(GITHUB_ON);
    expect(
        await call(
            approved.routes.setHosts,
            { subject: "GITHUB_TOKEN", guard: true, hosts: ["api.github.com", "uploads.github.com"] },
            { context: agentCli },
        ),
    ).toEqual({ guard: true, hosts: ["api.github.com", "uploads.github.com"], approvedBy: "owner@corp.com" });
    expect(approved.widened).toEqual([
        {
            subject: "GITHUB_TOKEN",
            from: { guard: true, hosts: ["api.github.com"] },
            to: { guard: true, hosts: ["api.github.com", "uploads.github.com"] },
            conversationId: "conv-7",
            signal: expect.any(AbortSignal),
        },
    ]);

    const declined = setup({ owner: false, widen: { refusal: "The owner kept GITHUB_TOKEN's host guard on." } });
    await declined.slice.secretHostGuards.set(GITHUB_ON);
    expect(
        await errorCode(call(declined.routes.setHosts, { subject: "GITHUB_TOKEN", guard: false, hosts: ["api.github.com"] }, { context: agentCli })),
    ).toBe("FORBIDDEN");
    expect(await declined.slice.secretHostGuards.list()).toEqual([GITHUB_ON]);

    // Every turn presents the same agent token: a conversation named without its proof, in the header or the body, has
    // its card raised nowhere and the guard left as it was.
    const forged = setup({ owner: false, widen: { approvedBy: "owner@example.com" } });
    await forged.slice.secretHostGuards.set(GITHUB_ON);
    const bare: OrpcContext = { ...signedIn, headers: new Headers({ "x-intentic-agent": "agent-token", "x-intentic-conversation": "conv-7" }) };
    const loosen = { subject: "GITHUB_TOKEN", guard: false, hosts: ["api.github.com"] };
    expect(await errorCode(call(forged.routes.setHosts, loosen, { context: bare }))).toBe("FORBIDDEN");
    expect(await errorCode(call(forged.routes.setHosts, { ...loosen, conversationId: "conv-other" }, { context: agentCli }))).toBe("FORBIDDEN");
    expect(forged.widened).toEqual([]);
    expect(await forged.slice.secretHostGuards.list()).toEqual([GITHUB_ON]);
});

test("the owner turns a guard off and back on without a card, and the list is kept between", async () => {
    const { routes, slice, widened } = setup({ owner: true });
    await slice.secretHostGuards.set(GITHUB_ON);
    expect(await call(routes.setHosts, { subject: "GITHUB_TOKEN", guard: false, hosts: ["api.github.com"] }, { context: signedIn })).toEqual({
        guard: false,
        hosts: ["api.github.com"],
    });
    expect(await slice.secretHostGuards.list()).toEqual([{ ...GITHUB_ON, guard: false }]);
    await call(routes.setHosts, { subject: "GITHUB_TOKEN", guard: true, hosts: ["api.github.com"] }, { context: signedIn });
    expect(await slice.secretHostGuards.list()).toEqual([GITHUB_ON]);
    // Off with nothing to keep, and no connector's default beneath it, is no setting at all.
    await call(routes.setHosts, { subject: "GITHUB_TOKEN", guard: false, hosts: [] }, { context: signedIn });
    expect(await slice.secretHostGuards.list()).toEqual([]);
    expect(widened).toEqual([]);
});

test("the owner turns a connector's default guard off and back on, and a vault name edits its capability's guard", async () => {
    const { routes } = setup({ owner: true, defaults: new Map([["github", ["api.github.com", "github.com"]]]) });
    expect(await call(routes.hosts, undefined, { context: signedIn })).toEqual({
        guards: [{ subject: "github", kind: "capability", guard: true, hosts: ["api.github.com", "github.com"], source: "connector" }],
        mode: "each",
    });
    await call(routes.setHosts, { subject: "github/token", guard: false, hosts: [] }, { context: signedIn });
    expect(await call(routes.hosts, undefined, { context: signedIn })).toEqual({
        guards: [{ subject: "github", kind: "capability", guard: false, hosts: [], source: "owner" }],
        mode: "each",
    });
    await call(routes.setHosts, { subject: "github", guard: true, hosts: ["api.github.com", "github.com"] }, { context: signedIn });
    expect(await call(routes.hosts, undefined, { context: signedIn })).toEqual({
        guards: [{ subject: "github", kind: "capability", guard: true, hosts: ["api.github.com", "github.com"], source: "owner" }],
        mode: "each",
    });
});

test("taking a host off a connector's default is a tightening anybody may make, and becomes the owner's setting", async () => {
    const { routes } = setup({ owner: false, defaults: new Map([["github", ["api.github.com", "github.com"]]]) });
    await call(routes.setHosts, { subject: "github", guard: true, hosts: ["api.github.com"] }, { context: signedIn });
    expect(await call(routes.hosts, undefined, { context: signedIn })).toEqual({
        guards: [{ subject: "github", kind: "capability", guard: true, hosts: ["api.github.com"], source: "owner" }],
        mode: "each",
    });
});

// (2026-12-02) The owner's mode over every guard: read beside them, and written whole. Each secret's own setting stays as
// it was under it, so turning the guards back on restores every list.
test("turning every guard off is read beside the guards, and leaves each one's own setting as it was", async () => {
    const { routes, slice } = setup({ owner: true });
    await slice.secretHostGuards.set(GITHUB_ON);
    expect(await call(routes.setHostMode, { mode: "off" }, { context: signedIn })).toEqual({ mode: "off" });
    expect(await call(routes.hosts, undefined, { context: signedIn })).toEqual({ guards: [{ ...GITHUB_ON, source: "owner" }], mode: "off" });
    expect(await slice.hostGuardsInForce()).toEqual([{ ...GITHUB_ON, guard: false, source: "owner" }]);
    expect(await call(routes.setHostMode, { mode: "each" }, { context: signedIn })).toEqual({ mode: "each" });
    expect(await slice.hostGuardsInForce()).toEqual([{ ...GITHUB_ON, source: "owner" }]);
});

test("a name that is neither a stored secret nor a connected account is not found", async () => {
    const { routes } = setup({ owner: true });
    expect(await errorCode(call(routes.setHosts, { subject: "NOPE", guard: true, hosts: ["api.example.com"] }, { context: signedIn }))).toBe(
        "NOT_FOUND",
    );
    expect(
        await errorCode(
            call(routes.setHosts, { subject: "GITHUB_TOKEN", kind: "capability", guard: true, hosts: ["api.example.com"] }, { context: signedIn }),
        ),
    ).toBe("NOT_FOUND");
});

test("a name only a computer's keyring holds keeps its hosts there, and is refused here with where to change them", async () => {
    const { routes, slice } = setup({ owner: true, keyrings: { rog: fakeKeyring([pointerOf("VPN_PASSWORD", { hosts: ["vpn.example.com"] })]) } });
    await slice.keyringLink.refresh();
    await expect(call(routes.setHosts, { subject: "VPN_PASSWORD", guard: false, hosts: [] }, { context: signedIn })).rejects.toThrow(
        "VPN_PASSWORD is kept in the keyring on rog, which keeps its host list: change it on rog: intentic-machine keyring edit VPN_PASSWORD",
    );
    expect(await slice.secretHostGuards.list()).toEqual([]);
});

test("a member given Secrets loosens a host guard as the owner does, asking nobody", async () => {
    const { routes, slice, widened } = setup({ owner: false, manages: ["secrets"] });
    await slice.secretHostGuards.set(GITHUB_ON);
    expect(await call(routes.setHosts, { subject: "GITHUB_TOKEN", guard: false, hosts: [] }, { context: signedIn })).toEqual({ guard: false, hosts: [] });
    expect(widened).toEqual([]);
});
