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

// A conn's settings by key, as charon reads the file.
const settingsOf = (over: Partial<IpsecVpnConfig> = {}): Record<string, string> =>
    Object.fromEntries(
        ipsecConnConfig("systemeg", { ...systemEg, ...over })
            .split("\n")
            .map((line) => line.trim().split(/=(.*)/su))
            .flatMap(([key, value]) => (key !== undefined && value !== undefined ? [[key, value]] : [])),
    );

test("an IKEv1 aggressive tunnel asks for a virtual IP, answers XAuth, and never dials by itself", () => {
    expect(settingsOf()).toMatchObject({
        keyexchange: "ikev1",
        aggressive: "yes",
        right: "systemeg.float-zone.com",
        leftid: "extNET",
        leftsourceip: "%config",
        leftauth2: "xauth",
        xauth_identity: "someone",
        auto: "add",
        rightsubnet: "0.0.0.0/0",
        // IKEv1 quick mode derives its KE group from the IKE SA: a mismatch is refused with NO_PROPOSAL_CHOSEN.
        ike: expect.stringContaining("aes128-sha256-modp2048"),
        esp: expect.stringContaining("aes128-sha256-modp2048"),
    });
});

test.each<[string, Partial<IpsecVpnConfig>, string, string | undefined]>([
    ["a split tunnel routes only its networks", { routedNetworks: "192.168.0.0/16" }, "rightsubnet", "192.168.0.0/16"],
    // strongSwan reads the file literally, so a person's spaces are stripped.
    ["networks typed with spaces", { routedNetworks: "10.0.0.0/8, 192.168.0.0/16" }, "rightsubnet", "10.0.0.0/8,192.168.0.0/16"],
    // An empty rightsubnet would make charon reject the whole included config, taking every other tunnel down with it.
    ["blank networks still load", { routedNetworks: " , " }, "rightsubnet", "0.0.0.0/0"],
    ["IKEv2", { ikeVersion: "2" }, "keyexchange", "ikev2"],
    ["IKEv2 has no aggressive mode", { ikeVersion: "2" }, "aggressive", undefined],
    ["aggressive mode turned off", { aggressive: "off" }, "aggressive", undefined],
    ["a PSK-only tunnel answers no XAuth", { username: undefined, password: undefined }, "leftauth2", undefined],
])("%s", (_name, over, key, expected) => {
    expect(settingsOf(over)[key]).toBe(expected);
});

test("one DH group is pinned across both phases, and quick mode offers none without PFS", () => {
    const { ike, esp } = settingsOf({ dhGroup: "19" });
    expect([ike, esp]).toEqual([expect.stringContaining("aes128-sha256-ecp256"), expect.stringContaining("aes128-sha256-ecp256")]);
    // A non-PFS gateway rejects any DH-bearing proposal.
    expect(settingsOf({ pfs: "off" })["esp"]).not.toMatch(/modp|ecp/);
});

test("a tunnel MTU hooks an updown script into the conn, and no MTU leaves charon with none", () => {
    // strongSwan runs no updown unless one is named, so an unset MTU must not name one: that is the old behaviour.
    expect(ipsecConnConfig("systemeg", systemEg)).not.toContain("leftupdown");
    expect(ipsecConnConfig("systemeg", { ...systemEg, mtu: 1190 })).toContain(`leftupdown=${ipsecUpdownPath("systemeg")}`);
});

test("the updown script caps TCP both ways, never below IPv6's floor", () => {
    const script = ipsecUpdownScript("systemeg", 1190);
    // The route MTU bounds what TCP sends; advmss (MTU minus the 40-byte IPv4+TCP headers) what comes back.
    expect(script).toContain("family=-4 mtu=1190 advmss=1150");
    // The kernel refuses an IPv6 MTU under 1280.
    expect(script).toContain("family=-6 mtu=1280 advmss=1220");
    expect(ipsecUpdownScript("x", 1400)).toContain("family=-6 mtu=1400 advmss=1340");
});

test("caps the tunnel's networks where the sandbox's interface takes more than the internet does", () => {
    expect(ipsecSizedFor(systemEg, 1500).mtu).toBeUndefined();
    expect(ipsecSizedFor(systemEg, undefined).mtu).toBeUndefined();
    expect(ipsecSizedFor(systemEg, 65520).mtu).toBe(1400);
    // One the person named is theirs, larger or smaller.
    expect(ipsecSizedFor({ ...systemEg, mtu: 1190 }, 65520).mtu).toBe(1190);
});

// What strongSwan reads back out of a `0s` secret: its base64, decoded.
const secretOf = (secrets: string, type: "PSK" | "XAUTH"): string => {
    const encoded = new RegExp(` : ${type} 0s(\\S+)$`, "m").exec(secrets)?.[1];
    return Buffer.from(encoded ?? "", "base64").toString("utf8");
};

test("both secrets are keyed by the identities charon looks them up under, a tunnel without XAuth writing only its PSK", () => {
    expect(ipsecSecretsConfig(systemEg)).toContain("extNET systemeg.float-zone.com : PSK 0s");
    expect(ipsecSecretsConfig(systemEg)).toContain("someone : XAUTH 0s");
    expect(ipsecSecretsConfig({ ...systemEg, localId: undefined })).toContain("%any systemeg.float-zone.com : PSK 0s");
    expect(ipsecSecretsConfig({ ...systemEg, username: undefined, password: undefined })).not.toContain("XAUTH");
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

// `ipsec statusall` output: IKE_SA carries ESTABLISHED; CHILD_SA carries the virtual IP and routes.
const STATUSALL = `Security Associations (1 up, 0 connecting):
      systemeg[1]: ESTABLISHED 5 minutes ago, 192.168.1.10[extNET]...203.0.113.5[203.0.113.5]
      systemeg[1]: IKEv1 SPIs: a1b2c3d4e5f60718_i* 1807f6e5d4c3b2a1_r, pre-shared key+XAuth reauthentication in 11 hours
      systemeg{1}:  INSTALLED, TUNNEL, reqid 1, ESP in UDP SPIs: c1234567_i 89abcdef_o
      systemeg{1}:   10.212.134.200/32 === 0.0.0.0/0
`;

test("only an installed CHILD_SA is connected: phase 1 alone routes nothing and is still negotiating", () => {
    expect(parseIpsecStatus("systemeg", STATUSALL)).toEqual({
        established: true,
        negotiating: false,
        address: "10.212.134.200/32",
        routes: ["0.0.0.0/0"],
    });
    const phaseOne = STATUSALL.split("\n").slice(0, 3).join("\n");
    expect(parseIpsecStatus("systemeg", phaseOne)).toEqual({ established: false, negotiating: true, routes: [] });
    expect(parseIpsecStatus("systemeg", "Security Associations (0 up, 1 connecting):\n")).toEqual({ established: false, negotiating: false, routes: [] });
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

// Charon's own words for a wrong key are IKE internals; the most specific cause wins over the lines around it.
test.each([
    ["calculated HASH does not match HASH payload\ngenerating INFORMATIONAL_V1 request 749021581 [ HASH N(AUTH_FAILED) ]", "pre-shared key"],
    ["no shared key found for 'extNET'", "Local ID"],
    ["received NO_PROPOSAL_CHOSEN error notify", "aggressive mode"],
    ["retransmit 5 of request with message ID 0", "did not answer"],
    ["XAuth authentication of 'someone' failed", "XAuth"],
])("%s names what to change", (output, named) => {
    expect(ipsecFailureHint(output)).toContain(named);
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
