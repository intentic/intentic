import { TailscaleVpnConfigSchema } from "@intentic/sandbox-contract/schemas/vpn";
import { TAILSCALE_SOCKET, tailnetName, tailscaleProbe, upArgs, upLineReader } from "./tailscale.js";

// What the add form submits for a tailnet with nothing filled in: every default, no key.
const plain = TailscaleVpnConfigSchema.parse({ provider: "tailscale" });

test("a tailnet with nothing filled in signs in by link, shields up, with the tailnet's DNS and nobody's subnets", () => {
    expect(upArgs("tailnet", plain, undefined)).toEqual([
        `--socket=${TAILSCALE_SOCKET}`,
        "up",
        "--reset",
        "--hostname=intentic-tailnet",
        "--accept-routes=false",
        "--accept-dns=true",
        "--shields-up=true",
        "--netfilter-mode=off",
    ]);
});

test("every setting reaches `tailscale up`, the key as a file so it never shows in ps", () => {
    const all = TailscaleVpnConfigSchema.parse({
        provider: "tailscale",
        authKey: "tskey-auth-secret",
        hostname: "build-box",
        loginServer: "https://headscale.example.com",
        acceptRoutes: "on",
        acceptDns: "off",
        allowIncoming: "on",
        exitNode: "home-router",
        tags: "tag:intentic-sandbox, tag:ci",
    });
    const args = upArgs("tailnet", all, "/state/tailnet/auth-key");

    expect(args).toContain("--hostname=build-box");
    expect(args).toContain("--accept-routes=true");
    expect(args).toContain("--accept-dns=false");
    expect(args).toContain("--shields-up=false");
    expect(args).toContain("--login-server=https://headscale.example.com");
    expect(args).toContain("--exit-node=home-router");
    expect(args).toContain("--exit-node-allow-lan-access");
    expect(args).toContain("--advertise-tags=tag:intentic-sandbox,tag:ci");
    expect(args).toContain("--auth-key=file:/state/tailnet/auth-key");
    expect(args.join(" ")).not.toContain("tskey-auth-secret");
});

test("an unnamed connection is called after its id, as a DNS label", () => {
    expect(tailnetName("work_tailnet", plain)).toBe("intentic-work-tailnet");
    expect(tailnetName("x".repeat(60), plain)).toHaveLength(63);
    expect(tailnetName("tailnet", { ...plain, hostname: "build-box" })).toBe("build-box");
});

test("`tailscale up`'s sign-in prompt becomes one line with its link; other lines pass, blanks and the netfilter note do not", () => {
    const read = upLineReader();
    const said = ["", "To authenticate, visit:", "", "\thttps://login.tailscale.com/a/1f2e3d4c", "", "Warning: netfilter=off; configure iptables yourself.", "Success."].map(
        (line) => read(line),
    );

    expect(said.filter((line) => line !== undefined)).toEqual([
        { kind: "link", url: "https://login.tailscale.com/a/1f2e3d4c", message: "To authenticate, visit: https://login.tailscale.com/a/1f2e3d4c" },
        { kind: "text", message: "Success." },
    ]);
});

test("an admin's approval link and a Headscale registration link are links too; a bare URL without the ask is text", () => {
    const read = upLineReader();
    read("To approve your machine, visit (as admin):");
    expect(read("https://login.tailscale.com/admin/machines")).toMatchObject({ kind: "link", url: "https://login.tailscale.com/admin/machines" });
    read("To authenticate, visit:");
    expect(read("https://headscale.example.com/register/nodekey:abc")).toMatchObject({ kind: "link" });
    expect(read("https://tailscale.com/s/ethtool-config-udp-gro")).toEqual({ kind: "text", message: "https://tailscale.com/s/ethtool-config-udp-gro" });
});

test("a running tailnet reads connected with its MagicDNS name; a sign-in waits, a signed-out one has failed", () => {
    expect(
        tailscaleProbe(
            { BackendState: "Running", TailscaleIPs: ["fd7a:115c:a1e0::1", "100.101.102.103"], Self: { DNSName: "intentic-tailnet.tail1234.ts.net." } },
            "tailnet",
            { address: "100.101.102.103/32", routes: ["100.64.0.0/10"], dns: ["100.100.100.100"] },
        ),
    ).toEqual({
        state: "connected",
        interface: "tailnet",
        address: "100.101.102.103/32",
        routes: ["100.64.0.0/10"],
        dns: ["100.100.100.100"],
        detail: "On the tailnet as intentic-tailnet.tail1234.ts.net.",
    });
    expect(tailscaleProbe({ BackendState: "Running", TailscaleIPs: ["fd7a:115c:a1e0::1", "100.101.102.103"] }, "tailnet").address).toBe("100.101.102.103");
    expect(tailscaleProbe({ BackendState: "NeedsLogin", AuthURL: "https://login.tailscale.com/a/1" }, "tailnet")).toEqual({
        state: "connecting",
        detail: "Waiting for the sign-in at https://login.tailscale.com/a/1",
    });
    expect(tailscaleProbe({ BackendState: "NeedsLogin", AuthURL: "" }, "tailnet").state).toBe("failed");
    expect(tailscaleProbe({ BackendState: "NeedsMachineAuth" }, "tailnet").state).toBe("connecting");
    expect(tailscaleProbe({ BackendState: "Stopped" }, "tailnet").state).toBe("disconnected");
    expect(tailscaleProbe(undefined, "tailnet")).toEqual({ state: "connecting", interface: "tailnet" });
});
