import { readFileSync } from "node:fs";

import { hostOwnerId, panelFromHost } from "./hostnames.js";
import { canonicalHost, ownAddress, ownHostname, parseOwnDomain } from "./own-domain.js";

interface OwnCase {
    readonly host: string;
    readonly canonical?: string;
    readonly label?: string;
}

const CASES = JSON.parse(readFileSync(new URL("./own-domain.fixture.json", import.meta.url), "utf8")) as OwnCase[];
const OWN = { domain: "dev.acme.test", sandboxId: "abcdef012345" };

describe("names under an own domain", () => {
    test.each(CASES)("$host", ({ host, canonical, label }) => {
        expect(canonicalHost(host, OWN)).toBe(canonical);
        if (label !== undefined) {
            expect(ownHostname(OWN.domain, label)).toBe(host);
        }
    });

    test("every name stands for the domain's own sandbox, whatever id its label carries", () => {
        for (const { canonical } of CASES) {
            if (canonical !== undefined) {
                expect(hostOwnerId(canonical)).toBe(OWN.sandboxId);
            }
        }
        expect(panelFromHost(canonicalHost("web.dev.acme.test", OWN), OWN.sandboxId)).toBe("web");
    });

    test("without a domain, or a host, there is nothing to read", () => {
        expect(canonicalHost("web.dev.acme.test", undefined)).toBeUndefined();
        expect(canonicalHost(undefined, OWN)).toBeUndefined();
        expect(ownHostname("dev.acme.test")).toBe("dev.acme.test");
    });
});

describe("a minted address under the domain", () => {
    test.each([
        ["https://preview-web-abcdef012345.sbx.example.dev/cart?step=2#top", "https://web.dev.acme.test/cart?step=2#top"],
        ["https://port-x7k2-abcdef012345.sbx.example.dev", "https://port-x7k2.dev.acme.test"],
        ["https://public-9f8e-abcdef012345.sbx.example.dev/s/abc", "https://public-9f8e.dev.acme.test/s/abc"],
        ["https://sandbox-abcdef012345.sbx.example.dev/", "https://dev.acme.test/"],
        // A panel whose own name reads as another kind keeps its prefix.
        ["https://preview-port-map-abcdef012345.sbx.example.dev/", "https://preview-port-map.dev.acme.test/"],
    ])("%s is %s", (minted, own) => {
        expect(ownAddress(minted, OWN)).toBe(own);
        expect(canonicalHost(new URL(own).host, OWN)?.split(".")[0]).toBe(new URL(minted).host.split(".")[0]);
    });

    test.each([
        "https://preview-web-000000000000.sbx.example.dev/",
        "https://other-abcdef012345.sbx.example.dev/",
        "https://share.example.dev/s/abcdef012345",
        "https://preview-web-abcdef012345.sbx.example.dev:8443/",
        "http://127.0.0.1:4000/",
        "http://preview-web-abcdef012345.sbx.example.dev/",
        "not an address",
    ])("%s stays as it is", (url) => {
        expect(ownAddress(url, OWN)).toBe(url);
    });

    test("without a domain nothing changes", () => {
        expect(ownAddress("https://preview-web-abcdef012345.sbx.example.dev/", undefined)).toBe("https://preview-web-abcdef012345.sbx.example.dev/");
    });
});

describe("the domain a person typed", () => {
    test.each([
        ["dev.acme.com", "dev.acme.com"],
        ["  https://Dev.Acme.com/some/path?x=1 ", "dev.acme.com"],
        ["dev.acme.com.", "dev.acme.com"],
        ["*.dev.acme.com", "dev.acme.com"],
        ["dev.acme.com:8443", "dev.acme.com"],
        ["münchen.example", "xn--mnchen-3ya.example"],
    ])("%s is %s", (typed, domain) => {
        expect(parseOwnDomain(typed)).toBe(domain);
    });

    test.each([
        "",
        "acme",
        "localhost",
        "10.0.0.1",
        "[::1]",
        "a b.com",
        "-a.com",
        "under_score.com",
        "a..com",
        `${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(63)}.example.com`,
    ])("%s is none", (typed) => {
        expect(parseOwnDomain(typed)).toBeUndefined();
    });
});
