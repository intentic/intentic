import { clientNetwork } from "./client-network.js";

describe("the network one caller has to itself", () => {
    it("is the address for IPv4, however it is written", () => {
        expect(clientNetwork("203.0.113.7")).toBe("203.0.113.7");
        expect(clientNetwork("::ffff:203.0.113.7")).toBe("203.0.113.7");
        expect(clientNetwork("::FFFF:203.0.113.7")).toBe("203.0.113.7");
    });

    it("is the /64 for IPv6, one spelling for every address in it", () => {
        const same = [
            "2001:db8:1:2::7",
            "2001:0DB8:0001:0002:ffff:ffff:ffff:ffff",
            "2001:db8:1:2:3:4:5:6",
            "2001:db8:1:2::",
            "2001:db8:1:2:3:4:203.0.113.7",
            "2001:db8:1:2::7%eth0",
        ];
        expect(new Set(same.map(clientNetwork))).toEqual(new Set(["2001:db8:1:2::/64"]));
        expect(clientNetwork("2001:db8:1:3::7")).not.toBe(clientNetwork("2001:db8:1:2::7"));
    });

    it("fills the zeros an address leaves out", () => {
        expect(clientNetwork("::1")).toBe("0:0:0:0::/64");
        expect(clientNetwork("2001:db8::1")).toBe("2001:db8:0:0::/64");
        expect(clientNetwork("2001::1:2:3:4:5")).toBe("2001:0:0:1::/64");
        expect(clientNetwork("fe80::")).toBe("fe80:0:0:0::/64");
    });
});
