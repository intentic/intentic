import { askSites, type Internet, internetBackSince, internetNow, provideInternet } from "./internet.js";

/* A CONNECTION THAT IS GONE IS TOLD FROM ANYTHING LESS: a provider down, a blocked host, a name that does not resolve or a
   hotel's sign-in page each leave something that answers. Nothing here reaches the network. */

const NOW = Date.UTC(2026, 11, 28, 23);

// What a site did: an HTTP status, or the code of the error its request died of.
type Answer = number | string;

// A web whose hosts answer as `of` says, and what was asked of it.
const web = (of: (url: URL) => Answer) => {
    const asked: { readonly url: string; readonly init: RequestInit | undefined }[] = [];
    const get = async (url: string, init?: RequestInit): Promise<Response> => {
        asked.push({ url, init });
        const answer = of(new URL(url));
        if (typeof answer === "number") {
            return new Response(null, { status: answer });
        }
        throw new TypeError("fetch failed", { cause: Object.assign(new Error(answer), { code: answer }) });
    };
    // SAFETY: askSites only ever calls it, with an address and an init.
    return { asked, get: get as unknown as typeof fetch };
};

const well = (url: URL): number => (url.pathname === "/generate_204" ? 204 : 301);

describe("askSites", () => {
    test.each<[string, (url: URL) => Answer, Internet]>([
        ["every site answers", well, "online"],
        ["the cable is out: no name resolves", () => "EAI_AGAIN", "gone"],
        ["the router is up and its line is not: nothing answers", () => "UND_ERR_CONNECT_TIMEOUT", "gone"],
        ["no route out", () => "ENETUNREACH", "gone"],
        ["one provider is down", (url) => (url.host === "api.anthropic.com" ? 503 : well(url)), "online"],
        ["one provider's name does not resolve", (url) => (url.host === "api.anthropic.com" ? "ENOTFOUND" : well(url)), "online"],
        ["all but one host is blocked, and that one is a provider", (url) => (url.host === "api.openai.com" ? 421 : "ECONNREFUSED"), "online"],
        // It answers for every host: with its own certificate, and with its own page where nothing has one.
        ["a captive portal", (url) => (url.protocol === "http:" ? 302 : "ERR_TLS_CERT_ALTNAME_INVALID"), "unclear"],
        ["a captive portal that drops every secure connection", (url) => (url.protocol === "http:" ? 200 : "ECONNRESET"), "unclear"],
    ])("%s", async (_, of, said) => {
        expect(await askSites(web(of).get)).toBe(said);
    });

    test("tells the sites nothing but that somebody asked: no headers, no body, no query", async () => {
        const { asked, get } = web(() => "ENOTFOUND");
        await askSites(get);
        expect(asked).toHaveLength(6);
        for (const { url, init } of asked) {
            expect(new URL(url)).toMatchObject({ search: "", hash: "", username: "" });
            expect(Object.keys(init ?? {}).toSorted()).toEqual(["method", "redirect", "signal"]);
        }
    });
});

describe("internetNow", () => {
    let undo = (): void => {};
    afterEach(() => undo());

    // The sites and the link as a test sets them, and how often the sites were asked.
    const connection = (sites: Internet, linkUpSince?: number) => {
        const now = { sites, linkUpSince, asked: 0 };
        undo = provideInternet({
            ask: async () => {
                now.asked += 1;
                return now.sites;
            },
            linkUpSince: () => now.linkUpSince,
        });
        return now;
    };

    test("asks nobody until boot has said how, and says online", async () => {
        expect(await internetNow(NOW)).toBe("online");
    });

    test("asks once for everything that wants to know within ten seconds", async () => {
        const net = connection("gone");
        expect(await Promise.all([internetNow(NOW), internetNow(NOW), internetNow(NOW + 5)])).toEqual(["gone", "gone", "gone"]);
        expect(await internetNow(NOW + 9_000)).toBe("gone");
        expect(net.asked).toBe(1);
        net.sites = "online";
        expect(await internetNow(NOW + 10_000)).toBe("online");
        expect(net.asked).toBe(2);
    });

    test("dates its return by the first look that found it, and forgets that once it goes again", async () => {
        const net = connection("gone");
        await internetNow(NOW);
        expect(internetBackSince()).toBeUndefined();
        net.sites = "online";
        await internetNow(NOW + 15_000);
        await internetNow(NOW + 60_000);
        expect(internetBackSince()).toBe(NOW + 15_000);
        // A portal's page is no return, and a wait that spans one starts over.
        net.sites = "unclear";
        await internetNow(NOW + 90_000);
        expect(internetBackSince()).toBeUndefined();
    });

    test("takes this sandbox's link to its edge as proof where the network blocks every site, and only while it is up", async () => {
        const net = connection("gone", NOW - 60_000);
        expect(await internetNow(NOW)).toBe("online");
        net.linkUpSince = undefined;
        expect(await internetNow(NOW + 20_000)).toBe("gone");
        // Up again within the ten seconds a look is good for: that look is out of date, so nothing waits it out.
        net.linkUpSince = NOW + 21_000;
        expect(await internetNow(NOW + 21_000)).toBe("online");
    });
});
