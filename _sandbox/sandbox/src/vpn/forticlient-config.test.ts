import { parseForticlientConfig } from "./forticlient-config.js";

// FortiClient 7.4 export shapes: EncX username/PSK, empty <username/>, CDATA, accented name, IKE endpoint.
const XML = `<?xml version="1.0" encoding="UTF-8" ?>
<forticlient_configuration generatedby="FCT-7.4.3.4726">
    <vpn>
        <sslvpn>
            <connections>
                <connection>
                    <name>safety-hab</name>
                    <description><![CDATA[serwer ubuntu-vm]]></description>
                    <server>91.234.246.82:10444</server>
                    <username>EncX FE7B405B4349479FD5BB0B8780B0C85B37141BC9E3E2FED3F15928C706CAD3C58</username>
                </connection>
                <connection>
                    <name>ZTM Warszawa</name>
                    <description />
                    <server>theta.ztm.waw.pl:10443</server>
                    <username />
                </connection>
                <connection>
                    <name>Łódź</name>
                    <server>89.171.20.82:31443</server>
                    <username>plain.user</username>
                </connection>
            </connections>
        </sslvpn>
        <ipsecvpn>
            <connections>
                <connection>
                    <name>SystemEG</name>
                    <ike_settings>
                        <version>1</version>
                        <server>systemeg.float-zone.com</server>
                        <authentication_method>Preshared Key</authentication_method>
                        <auth_data><preshared_key>EncX 54BC0C4D3D08B6AECEBD3BC38CC9FA4BE6C6B947</preshared_key></auth_data>
                        <mode>aggressive</mode>
                        <localid>extNET</localid>
                        <peerid />
                        <xauth>
                            <enabled>1</enabled>
                            <username>EncX 308A395F506B449823DAB1F1F099B1F902825FF41BFB9BEB</username>
                            <password />
                        </xauth>
                    </ike_settings>
                    <ipsec_settings>
                        <remote_networks><network><addr>0.0.0.0</addr></network></remote_networks>
                        <dhgroup>14</dhgroup>
                        <key_life_type>seconds</key_life_type>
                        <pfs>1</pfs>
                    </ipsec_settings>
                </connection>
            </connections>
        </ipsecvpn>
    </vpn>
</forticlient_configuration>`;

test("reads every SSL-VPN connection with its endpoint split into host and port", () => {
    const connections = parseForticlientConfig(XML);
    const ssl = connections.filter((connection) => connection.provider === "fortinet");
    expect(ssl.map((connection) => [connection.id, connection.server, connection.port])).toEqual([
        ["safety-hab", "91.234.246.82", 10444],
        ["ztm-warszawa", "theta.ztm.waw.pl", 10443],
        ["lodz", "89.171.20.82", 31443],
    ]);
    // The original name survives as `label` even when `id` is slugged.
    expect(ssl.map((connection) => connection.label)).toEqual(["safety-hab", "ZTM Warszawa", "Łódź"]);
    expect(ssl[0]?.description).toBe("serwer ubuntu-vm");
});

test("drops FortiClient-encrypted usernames and asks for them, but keeps a plaintext one", () => {
    const ssl = parseForticlientConfig(XML).filter((connection) => connection.provider === "fortinet");
    expect(ssl[0]?.username).toBeUndefined();
    expect(ssl[0]?.needs).toEqual(["username", "password"]);
    // An empty <username/> counts as not supplied too.
    expect(ssl[1]?.username).toBeUndefined();
    expect(ssl[2]?.username).toBe("plain.user");
    expect(ssl[2]?.needs).toEqual(["password"]);
});

test("reads the IPsec connection's phase-1 endpoint, local id and aggressive mode", () => {
    const ipsec = parseForticlientConfig(XML).find((connection) => connection.provider === "ipsec");
    expect(ipsec).toMatchObject({
        id: "systemeg",
        label: "SystemEG",
        server: "systemeg.float-zone.com",
        // No port on the IKE endpoint falls back to the IKE default (500), not SSL-VPN's.
        port: 500,
        localId: "extNET",
        aggressive: true,
        // pfs and dhGroup come from <ipsec_settings>, not <ike_settings>, which lists multiple groups without saying
        // which applies.
        pfs: true,
        dhGroup: "14",
    });
    // The PSK is always encrypted; XAuth is enabled with an encrypted username, so both need typing.
    expect(ipsec?.needs).toEqual(["presharedKey", "username", "password"]);
    expect(ipsec?.username).toBeUndefined();
});

test("a file with no connections imports as nothing rather than throwing", () => {
    expect(parseForticlientConfig("<forticlient_configuration><system /></forticlient_configuration>")).toEqual([]);
    expect(parseForticlientConfig("not xml at all")).toEqual([]);
});

// <ike_settings> offers several groups; only <ipsec_settings> says which one quick mode must use.
test.each([
    ["the phase-2 group, not the ones phase 1 offers", "<dhgroup>14</dhgroup><pfs>1</pfs>", { dhGroup: "14", pfs: true }],
    ["PFS turned off", "<pfs>0</pfs>", { dhGroup: undefined, pfs: false }],
    ["PFS left out, which is how FortiClient writes it on", "", { dhGroup: undefined, pfs: true }],
    ["a group the capability cannot express, dropped rather than imported wrong", "<dhgroup>31</dhgroup>", { dhGroup: undefined, pfs: true }],
])("reads %s", (_name, phase2, expected) => {
    const [read] = parseForticlientConfig(`<forticlient_configuration><vpn><ipsecvpn><connections><connection><name>gw</name>
        <ike_settings><server>gw.example.com</server><mode>aggressive</mode><dhgroup>5;14;</dhgroup></ike_settings>
        <ipsec_settings>${phase2}</ipsec_settings></connection></connections></ipsecvpn></vpn></forticlient_configuration>`);
    expect({ dhGroup: read?.dhGroup, pfs: read?.pfs }).toEqual(expected);
});

test.each([
    ["--weird--", "host.example.com", { id: "weird", server: "host.example.com", port: 443 }],
    // A name with nothing an id may hold is numbered; an IPv6 literal's colons are no port.
    ["!!", "[2001:db8::1]", { id: "vpn-1", server: "[2001:db8::1]", port: 443 }],
])("an SSL connection named %j at %s", (name, server, expected) => {
    const xml = `<forticlient_configuration><vpn><sslvpn><connections><connection><name>${name}</name><server>${server}</server></connection></connections></sslvpn></vpn></forticlient_configuration>`;
    expect(parseForticlientConfig(xml)[0]).toMatchObject(expected);
});
