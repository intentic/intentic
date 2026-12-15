import { domainOf } from "./site-order.js";

test("a site's domain keeps one owner's sites together", () => {
    expect(domainOf("api.intentic.dev")).toBe("intentic.dev");
    expect(domainOf("console.cloud.google.com")).toBe("google.com");
    expect(domainOf("github.com")).toBe("github.com");
    expect(domainOf("shop.example.co.uk")).toBe("example.co.uk");
    expect(domainOf("news.bbc.co.uk:8443")).toBe("bbc.co.uk");
});

test("an address or a bare name is its own domain", () => {
    expect(domainOf("192.168.0.103:9120")).toBe("192.168.0.103");
    expect(domainOf("localhost:5173")).toBe("localhost");
    expect(domainOf("[::1]:3000")).toBe("[::1]");
});
