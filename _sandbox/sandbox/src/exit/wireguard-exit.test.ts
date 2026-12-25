import { countryOfConf, neutralisedConf, parseWireguardConfigs } from "./wireguard-exit.js";

// Pins the shapes real providers write into .conf files, and the shapes that must not be read as a country, so a pasted
// file needs no annotation.

const PROTON = `[Interface]
# Key for exit-nl
PrivateKey = AAAA
Address = 10.2.0.2/32
DNS = 10.2.0.1

[Peer]
# NL-FREE#1
PublicKey = BBBB
AllowedIPs = 0.0.0.0/0
Endpoint = 91.207.175.1:51820`;

const MULLVAD = `[Interface]
PrivateKey = CCCC
Address = 10.64.1.2/32
DNS = 10.64.0.1

[Peer]
PublicKey = DDDD
AllowedIPs = 0.0.0.0/0,::0/0
Endpoint = de-ber-wg-001.relays.mullvad.net:51820`;

const peer = (endpoint: string, comment = ""): string => `[Interface]\n${comment}\nPrivateKey = X\n[Peer]\nEndpoint = ${endpoint}:51820`;

test.each([
    ["Proton's peer label", PROTON, "NL"],
    ["Mullvad's relay hostname", MULLVAD, "DE"],
    ["an explicit line over every other signal", `# country: FR\n${MULLVAD}`, "FR"],
    ["an explicit line written `=`, lowercase", `# country = fr\n${MULLVAD}`, "FR"],
    ["an ordinary comment", peer("1.2.3.4", "# my-server-1"), undefined],
    ["a comment that starts like a country", peer("1.2.3.4", "# in-progress, do not use"), undefined],
    ["a two-part hostname", peer("my-vpn.example.com"), undefined],
    ["a bare address", peer("203.0.113.9"), undefined],
])("the country of %s", (_name, conf, country) => {
    expect(countryOfConf(conf)).toBe(country);
});

test("configs pasted back to back become one pool", () => {
    const pool = parseWireguardConfigs(`${PROTON}\n\n${MULLVAD}`);
    expect(pool).toHaveLength(2);
    expect(pool.map((profile) => profile.country)).toEqual(["NL", "DE"]);
    expect(pool[1]?.endpoint).toBe("de-ber-wg-001.relays.mullvad.net:51820");
    expect(pool.map((profile) => profile.name)).toEqual(["NL-1", "DE-2"]);
});

test("noise around and between configs is ignored", () => {
    expect(parseWireguardConfigs("")).toEqual([]);
    expect(parseWireguardConfigs("not a config at all")).toEqual([]);
    expect(parseWireguardConfigs(`  \n${PROTON}\n   \n`)).toHaveLength(1);
});

test("a pasted config is neutralised before it is ever brought up", () => {
    const safe = neutralisedConf(PROTON);
    // DNS surviving rewrites the whole container's resolver; a missing Table=off lets the pushed route hijack main.
    expect(safe).not.toMatch(/^\s*DNS\s*=/im);
    expect(safe).toMatch(/^Table = off$/im);
    expect(safe).toContain("PrivateKey = AAAA");
    expect(safe).toContain("Endpoint = 91.207.175.1:51820");
    expect(safe).toContain("AllowedIPs = 0.0.0.0/0");
    // Table = off goes inside [Interface]; anywhere else wg-quick ignores it.
    const lines = safe.split("\n");
    expect(lines[lines.findIndex((line) => /\[Interface\]/.test(line)) + 1]).toBe("Table = off");
});

test("a config that already sets Table is overridden, not doubled", () => {
    const safe = neutralisedConf("[Interface]\nTable = 51820\nPrivateKey = X\n\n[Peer]\nEndpoint = 1.2.3.4:1");
    expect(safe.match(/^Table\s*=/gim)).toHaveLength(1);
    expect(safe).toMatch(/^Table = off$/im);
});
