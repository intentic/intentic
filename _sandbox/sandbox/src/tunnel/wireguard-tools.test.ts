import { wireguardConfFor } from "./wireguard-tools.js";

// The engine's network takes 65520 bytes on a sandbox's interface, and wg-quick would size the tunnel after it.

const CONF = `[Interface]
PrivateKey = AAAA
Address = 10.2.0.2/32

[Peer]
PublicKey = BBBB
AllowedIPs = 0.0.0.0/0
Endpoint = 91.207.175.1:51820`;

test("a conf without an MTU gets the internet's on an interface that takes more", () => {
    expect(wireguardConfFor(CONF, 65520)).toBe(CONF.replace("[Interface]", "[Interface]\nMTU = 1420"));
    // wg-quick reads its section names in any case, and a comment may follow one.
    expect(wireguardConfFor("[interface] # home\nPrivateKey = AAAA", 65520)).toBe("[interface] # home\nMTU = 1420\nPrivateKey = AAAA");
});

test("an ordinary interface, and one that cannot be read, leave the conf to wg-quick", () => {
    expect(wireguardConfFor(CONF, 1500)).toBe(CONF);
    expect(wireguardConfFor(CONF, undefined)).toBe(CONF);
});

test("an MTU the conf names stays", () => {
    const named = CONF.replace("Address", "mtu = 1280\nAddress");
    expect(wireguardConfFor(named, 65520)).toBe(named);
});
