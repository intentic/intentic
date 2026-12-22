import type { IpsecVpnConfig } from "@intentic/sandbox-contract/schemas/vpn";
import { ipsecConnConfig, ipsecFailureHint, ipsecSecretsConfig, ipsecSizedFor, ipsecUpdownScript, parseIpsecLoaded, parseIpsecStatus } from "./ipsec.js";
import { ipsecUpdownPath } from "./vpn-paths.js";

// FortiClient <ipsecvpn> shape: IKEv1 aggressive, a group PSK, a phase-1 local ID, and per-user XAuth.
const systemEg: IpsecVpnConfig = {
    provider: "ipsec",
    server: "systemeg.float-zone.com",
    presharedKey: "group-secret",
    localId: "extNET",
    username: "someone",
    password: "user-secret",
    ikeVersion: "1",
    aggressive: "on",
    pfs: "on",
    dhGroup: "14",
    routedNetworks: "0.0.0.0/0",
    autoConnect: "on",
};

test("generates an IKEv1 aggressive-mode conn with mode-config and XAuth", () => {
    const conf = ipsecConnConfig("systemeg", systemEg);
    expect(conf).toContain("conn systemeg");
    expect(conf).toContain("keyexchange=ikev1");
    expect(conf).toContain("aggressive=yes");
    expect(conf).toContain("right=systemeg.float-zone.com");
    expect(conf).toContain("leftid=extNET");
    // `%config` is what makes the gateway hand out a virtual IP.
    expect(conf).toContain("leftsourceip=%config");
    expect(conf).toContain("leftauth2=xauth");
    expect(conf).toContain("xauth_identity=someone");
    // `auto=add` loads the config without dialling; connecting stays a separate explicit action.
    expect(conf).toContain("auto=add");
    // One DH group across both phases: IKEv1 quick mode derives its KE group from the IKE SA; a mismatch is refused
    // with NO_PROPOSAL_CHOSEN.
    expect(conf).toContain("ike=aes128-sha256-modp2048");
    expect(conf).toContain("esp=aes128-sha256-modp2048");
    expect(conf).not.toContain("modp1536");
});

test("the routed networks are what the tunnel asks the gateway to route, not a fixed catch-all", () => {
    expect(ipsecConnConfig("x", systemEg)).toContain("rightsubnet=0.0.0.0/0");
    const split = ipsecConnConfig("x", { ...systemEg, routedNetworks: "192.168.0.0/16" });
    expect(split).toContain("rightsubnet=192.168.0.0/16");
    expect(split).not.toContain("0.0.0.0/0");
    // Typed with spaces like a person would; strongSwan reads the file literally, so spaces are stripped.
    expect(ipsecConnConfig("x", { ...systemEg, routedNetworks: "10.0.0.0/8, 192.168.0.0/16" })).toContain("rightsubnet=10.0.0.0/8,192.168.0.0/16");
});

test("a blank routed-networks value still produces a loadable file", () => {
    // An empty rightsubnet would make charon reject the whole included config, taking every other tunnel down with it.
    expect(ipsecConnConfig("x", { ...systemEg, routedNetworks: " , " })).toContain("rightsubnet=0.0.0.0/0");
});

test("a tunnel MTU hooks an updown script into the conn, and no MTU leaves charon with none", () => {
    // strongSwan runs no updown unless one is named, so an unset MTU must not name one: that is the old behaviour.
    expect(ipsecConnConfig("systemeg", systemEg)).not.toContain("leftupdown");
    expect(ipsecConnConfig("systemeg", { ...systemEg, mtu: 1190 })).toContain(`leftupdown=${ipsecUpdownPath("systemeg")}`);
});

test("the updown script caps the network's own table-220 route, both families, and ignores every other verb", () => {
    const script = ipsecUpdownScript("systemeg", 1190);
    expect(script.startsWith("#!/bin/sh\n")).toBe(true);
    // A locked route MTU bounds what TCP sends; advmss (MTU minus the 40-byte IPv4+TCP headers) what comes back.
    expect(script).toContain("up-client | up-host) family=-4 mtu=1190 advmss=1150");
    // IPv6 has a 1280 floor, so a lower cap is raised to it rather than refused by the kernel.
    expect(script).toContain("up-client-v6 | up-host-v6) family=-6 mtu=1280 advmss=1220");
    expect(script).toContain('ip "$family" route show table 220 exact "$PLUTO_PEER_CLIENT"');
    expect(script).toContain('route replace $route table 220 mtu lock "$mtu" advmss "$advmss"');
    // down-client and the rest: charon removes the route itself.
    expect(script).toContain("*) exit 0 ;;");
    // An earlier cap is stripped before the new one, so a rerun on a surviving route does not stack two.
    expect(script).toContain("s/ mtu lock [0-9]*//");
    expect(ipsecUpdownScript("x", 1400)).toContain("family=-6 mtu=1400 advmss=1340");
});

test("caps the tunnel's networks where the sandbox's interface takes more than the internet does", () => {
    expect(ipsecSizedFor(systemEg, 1500).mtu).toBeUndefined();
    expect(ipsecSizedFor(systemEg, undefined).mtu).toBeUndefined();
    expect(ipsecSizedFor(systemEg, 65520).mtu).toBe(1400);
    // One the person named is theirs, larger or smaller.
    expect(ipsecSizedFor({ ...systemEg, mtu: 1190 }, 65520).mtu).toBe(1190);
});

test("omits aggressive mode for IKEv2 and for an explicitly disabled IKEv1 tunnel", () => {
    expect(ipsecConnConfig("x", { ...systemEg, ikeVersion: "2" })).not.toContain("aggressive=yes");
    expect(ipsecConnConfig("x", { ...systemEg, aggressive: "off" })).not.toContain("aggressive=yes");
    expect(ipsecConnConfig("x", { ...systemEg, ikeVersion: "2" })).toContain("keyexchange=ikev2");
});

test("omits the XAuth stanza for a PSK-only tunnel", () => {
    const conf = ipsecConnConfig("psk-only", { ...systemEg, username: undefined, password: undefined });
    expect(conf).not.toContain("xauth");
    expect(conf).toContain("leftauth=psk");
});

// What strongSwan reads back out of a `0s` secret: its base64, decoded.
const secretOf = (secrets: string, type: "PSK" | "XAUTH"): string => {
    const encoded = new RegExp(` : ${type} 0s(\\S+)$`, "m").exec(secrets)?.[1];
    return Buffer.from(encoded ?? "", "base64").toString("utf8");
};

test("writes both secrets in strongSwan's ipsec.secrets format", () => {
    const secrets = ipsecSecretsConfig(systemEg);
    expect(secrets).toContain(`extNET systemeg.float-zone.com : PSK 0s`);
    expect(secrets).toContain(`someone : XAUTH 0s`);
    expect(secretOf(secrets, "PSK")).toBe("group-secret");
    expect(secretOf(secrets, "XAUTH")).toBe("user-secret");
});

test("a secret survives byte for byte whatever it contains", () => {
    // ipsec.secrets has no escapes: `"has \"quotes\""` reads as `has \`, and an unquoted 0x… reads as hex. Base64 is
    // the one form charon takes literally.
    const awkward = String.raw`has "quotes", a \backslash, 'single' ones # and 0xdead`;
    const secrets = ipsecSecretsConfig({ ...systemEg, presharedKey: awkward, password: awkward });
    expect(secretOf(secrets, "PSK")).toBe(awkward);
    expect(secretOf(secrets, "XAUTH")).toBe(awkward);
});

test("a DOMAIN\\user XAuth identity is written the same way in both files", () => {
    // charon finds the XAuth secret by comparing the two; JSON-escaping the secrets side doubled the backslash, and the
    // gateway's XAuth challenge then found no password (2026-11-18, a FortiClient import).
    const domainUser = { ...systemEg, username: String.raw`systemeg.internal\artur.kurowski` };
    expect(ipsecConnConfig("x", domainUser)).toContain(String.raw`xauth_identity=systemeg.internal\artur.kurowski`);
    expect(ipsecSecretsConfig(domainUser)).toContain(String.raw`systemeg.internal\artur.kurowski : XAUTH 0s`);
});

test("an identity with spaces is quoted in each file the way that file reads quotes", () => {
    const spaced = { ...systemEg, username: String.raw`Jane "JD" Doe\x` };
    // ipsec.conf honours backslash escapes inside double quotes.
    expect(ipsecConnConfig("x", spaced)).toContain(String.raw`xauth_identity="Jane \"JD\" Doe\\x"`);
    // ipsec.secrets honours none, so the value goes inside the quote it does not contain.
    expect(ipsecSecretsConfig(spaced)).toContain(String.raw`'Jane "JD" Doe\x' : XAUTH 0s`);
    expect(ipsecSecretsConfig({ ...systemEg, localId: "my office" })).toContain(`"my office" systemeg.float-zone.com : PSK 0s`);
});

test("an identity neither strongSwan file can hold is refused by name, not written broken", () => {
    expect(() => ipsecSecretsConfig({ ...systemEg, username: `both " and '` })).toThrow(/XAuth username/);
    expect(() => ipsecSecretsConfig({ ...systemEg, localId: "a : b" })).toThrow(/local ID/);
    expect(() => ipsecConnConfig("x", { ...systemEg, username: "two\nlines" })).toThrow(/XAuth username/);
});

test("a PSK-only tunnel writes no XAUTH line", () => {
    const secrets = ipsecSecretsConfig({ ...systemEg, username: undefined, password: undefined });
    expect(secrets).not.toContain("XAUTH");
    expect(secrets).toContain("PSK");
});

test("falls back to %any as the PSK selector when no local id is configured", () => {
    expect(ipsecSecretsConfig({ ...systemEg, localId: undefined })).toContain("%any systemeg.float-zone.com : PSK");
});

// `ipsec statusall` output: IKE_SA carries ESTABLISHED; CHILD_SA carries the virtual IP and routes.
const STATUSALL = `Security Associations (1 up, 0 connecting):
      systemeg[1]: ESTABLISHED 5 minutes ago, 192.168.1.10[extNET]...203.0.113.5[203.0.113.5]
      systemeg[1]: IKEv1 SPIs: a1b2c3d4e5f60718_i* 1807f6e5d4c3b2a1_r, pre-shared key+XAuth reauthentication in 11 hours
      systemeg{1}:  INSTALLED, TUNNEL, reqid 1, ESP in UDP SPIs: c1234567_i 89abcdef_o
      systemeg{1}:   10.212.134.200/32 === 0.0.0.0/0
`;

test("reads the established flag, the virtual IP and the routed networks out of statusall", () => {
    expect(parseIpsecStatus("systemeg", STATUSALL)).toEqual({
        established: true,
        negotiating: false,
        address: "10.212.134.200/32",
        routes: ["0.0.0.0/0"],
    });
});

test("a connecting or absent tunnel reads as not established", () => {
    expect(parseIpsecStatus("systemeg", "Security Associations (0 up, 1 connecting):\n")).toEqual({
        established: false,
        negotiating: false,
        routes: [],
    });
    expect(parseIpsecStatus("systemeg", "")).toEqual({ established: false, negotiating: false, routes: [] });
});

test("one connection's status is never read from another's lines", () => {
    // Two tunnels in one dump: asking about the down one must not pick up the other's SA.
    const both = `${STATUSALL}      other[2]: ESTABLISHED 1 minute ago, 192.168.1.10[x]...198.51.100.9[198.51.100.9]\n`;
    // `other` has an IKE_SA but no CHILD_SA, so it reads as negotiating, not connected, and must not inherit systemeg's
    // child SA.
    expect(parseIpsecStatus("other", both)).toEqual({ established: false, negotiating: true, routes: [] });
    expect(parseIpsecStatus("missing", both)).toEqual({ established: false, negotiating: false, routes: [] });
    expect(parseIpsecStatus("systemeg", both).established).toBe(true);
});

// Charon output: proposal accepted, key rejected; opaque IKE internals unless translated.
const WRONG_PSK = `initiating Aggressive Mode IKE_SA systemeg[1] to 83.14.172.242
selected proposal: IKE:AES_CBC_128/HMAC_SHA2_256_128/PRF_HMAC_SHA2_256/MODP_1536
calculated HASH does not match HASH payload
generating INFORMATIONAL_V1 request 749021581 [ HASH N(AUTH_FAILED) ]
establishing connection 'systemeg' failed`;

test("a hash mismatch is reported as the wrong pre-shared key, not as raw IKE internals", () => {
    const hint = ipsecFailureHint(WRONG_PSK);
    expect(hint).toContain("pre-shared key");
    expect(hint).toContain("Local ID");
});

test("distinguishes the failure modes a user can actually act on", () => {
    expect(ipsecFailureHint("no shared key found for 'extNET'")).toContain("Local ID");
    expect(ipsecFailureHint("received NO_PROPOSAL_CHOSEN error notify")).toContain("aggressive mode");
    expect(ipsecFailureHint("retransmit 5 of request with message ID 0")).toContain("did not answer");
    expect(ipsecFailureHint("XAuth authentication of 'someone' failed")).toContain("XAuth");
    // An unrecognized failure returns undefined rather than inventing an explanation.
    expect(ipsecFailureHint("something entirely new")).toBeUndefined();
});

// A loaded connection is `<name>:` under "Connections:"; live SAs use `<name>[n]:` and `<name>{n}:`.
test("parseIpsecLoaded distinguishes a loaded connection from its SAs and from nothing", () => {
    const loaded = `Connections:
    systemeg:  %any...systemeg.float-zone.com  IKEv1 Aggressive, dpddelay=30s
    systemeg:   local:  [extNET] uses pre-shared key authentication
Security Associations (0 up, 0 connecting):
  none`;
    expect(parseIpsecLoaded("systemeg", loaded)).toBe(true);
    // Charon is up but the connection is not loaded yet.
    expect(parseIpsecLoaded("systemeg", "Connections:\nSecurity Associations (0 up, 0 connecting):\n  none")).toBe(false);
    expect(parseIpsecLoaded("systemeg", "")).toBe(false);
    // An SA line alone must not read as "loaded", nor may another connection's name.
    expect(parseIpsecLoaded("systemeg", "      systemeg[1]: ESTABLISHED 5 minutes ago")).toBe(false);
    expect(parseIpsecLoaded("systemeg", "    other:  %any...vpn.example.com  IKEv1 Aggressive")).toBe(false);
});

// Phase 1 up, quick mode failed; reporting this as connected would claim a tunnel that routes nothing.
const IKE_ONLY = `Security Associations (1 up, 0 connecting):
      e2e[1]: ESTABLISHED 17 seconds ago, 10.77.0.20[extNET]...10.77.0.10[10.77.0.10]
      e2e[1]: IKEv1 SPIs: d57c3af1a0913198_i* 2ff7fc14da47e16d_r, pre-shared key+XAuth reauthentication in 2 hours`;

test("phase 1 without a CHILD_SA is negotiating, never connected", () => {
    const status = parseIpsecStatus("e2e", IKE_ONLY);
    expect(status.established).toBe(false);
    expect(status.negotiating).toBe(true);
});

test("an installed CHILD_SA is what counts as connected", () => {
    const full = `${IKE_ONLY}\n      e2e{1}:  INSTALLED, TUNNEL, reqid 1, ESP in UDP SPIs: c1_i 89_o\n      e2e{1}:   10.88.0.1/32 === 0.0.0.0/0`;
    const status = parseIpsecStatus("e2e", full);
    expect(status.established).toBe(true);
    expect(status.negotiating).toBe(false);
    expect(status.address).toBe("10.88.0.1/32");
    expect(status.routes).toEqual(["0.0.0.0/0"]);
});

test("PFS decides whether quick mode offers a DH group at all", () => {
    // A non-PFS gateway rejects any DH-bearing proposal; only the esp= line matters, since phase 1's ike= line always
    // carries a DH group regardless.
    const espLine = (conf: string): string => conf.split("\n").find((line) => line.trim().startsWith("esp=")) ?? "";
    expect(espLine(ipsecConnConfig("x", { ...systemEg, pfs: "on" }))).toContain("modp2048");
    expect(espLine(ipsecConnConfig("x", { ...systemEg, pfs: "off" }))).not.toContain("modp");
    expect(espLine(ipsecConnConfig("x", { ...systemEg, pfs: "off" }))).toContain("aes128-sha256");
});

test("the DH group is pinned identically in both phases, and never emits an unmapped literal", () => {
    for (const [group, name] of [
        ["5", "modp1536"],
        ["2", "modp1024"],
        ["19", "ecp256"],
    ] as const) {
        const conf = ipsecConnConfig("x", { ...systemEg, dhGroup: group });
        expect(conf).toContain(`ike=aes128-sha256-${name}`);
        expect(conf).toContain(`esp=aes128-sha256-${name}`);
    }
    // An unmapped DH group must still produce a loadable file, not `...-undefined`.
    const broken = ipsecConnConfig("x", { ...systemEg, dhGroup: "99" as unknown as IpsecVpnConfig["dhGroup"] });
    expect(broken).not.toContain("undefined");
    expect(broken).toContain("modp2048");
});
