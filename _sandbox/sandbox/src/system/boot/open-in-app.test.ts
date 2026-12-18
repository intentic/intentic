import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { appAnswersAt, appProbe, type Landing, landingFor, openInAppTarget } from "./open-in-app.js";

// A person who opens the sandbox's own address lands in the app on it; nothing else is redirected.
describe("openInAppTarget", () => {
    const config = { webOrigin: "https://app.intentic.dev", sandbox: { publicUrl: "https://sandbox-82789f4106b4.sbx.intentic.dev" } } as const;
    const navigation = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

    it("sends a browser's navigation to the app's /open on this sandbox", () => {
        expect(openInAppTarget(config, navigation)).toBe("https://app.intentic.dev/open?url=https%3A%2F%2Fsandbox-82789f4106b4.sbx.intentic.dev");
    });

    it("names the first origin the app is served to when several are allowed", () => {
        expect(openInAppTarget({ ...config, webOrigin: " https://localhost:47145 , https://app.intentic.dev" }, navigation)).toBe(
            "https://localhost:47145/open?url=https%3A%2F%2Fsandbox-82789f4106b4.sbx.intentic.dev",
        );
    });

    it("redirects nothing but a navigation: an API client keeps its 401", () => {
        expect(openInAppTarget(config, "application/json")).toBeUndefined();
        expect(openInAppTarget(config, undefined)).toBeUndefined();
    });

    it("redirects nowhere for a sandbox with no public address", () => {
        expect(openInAppTarget({ ...config, sandbox: { publicUrl: "" } }, navigation)).toBeUndefined();
    });
});

// The platform down (2026-12-18): a navigation the app cannot serve goes to the copy this image carries, if it has one.
describe("landingFor", () => {
    const config = { webOrigin: "https://app.intentic.dev", sandbox: { publicUrl: "https://sandbox-82789f4106b4.sbx.intentic.dev" } } as const;
    const navigation = "text/html,application/xhtml+xml";
    const open = "https://app.intentic.dev/open?url=https%3A%2F%2Fsandbox-82789f4106b4.sbx.intentic.dev";
    const landing = (copy: boolean, app: boolean): Landing & { readonly asked: string[] } => {
        const asked: string[] = [];
        return {
            asked,
            copyReady: async () => copy,
            probe: {
                answers: async (origin) => {
                    asked.push(origin);
                    return app;
                },
            },
        };
    };

    it("goes to the app while it answers", async () => {
        expect(await landingFor(config, navigation, landing(true, true))).toBe(open);
    });

    it("goes to the copy when the app does not answer", async () => {
        const down = landing(true, false);
        expect(await landingFor(config, navigation, down)).toBe("/editor/");
        expect(down.asked).toEqual(["https://app.intentic.dev"]);
    });

    it("asks nothing and changes nothing without a copy", async () => {
        const none = landing(false, false);
        expect(await landingFor(config, navigation, none)).toBe(open);
        expect(none.asked).toEqual([]);
    });

    it("opens the copy for a sandbox with no public address to hand the app", async () => {
        expect(await landingFor({ ...config, sandbox: { publicUrl: "" } }, navigation, landing(true, true))).toBe("/editor/");
    });

    it("keeps an API client's 401 whatever the app's state", async () => {
        expect(await landingFor(config, "application/json", landing(true, false))).toBeUndefined();
    });
});

describe("appProbe", () => {
    it("asks once for every navigation waiting, and again once its answer is old", async () => {
        let clock = 0;
        let asks = 0;
        const probe = appProbe(
            async () => {
                asks += 1;
                return false;
            },
            () => clock,
        );
        await Promise.all([probe.answers("https://app.intentic.dev"), probe.answers("https://app.intentic.dev")]);
        clock = 29_000;
        expect(await probe.answers("https://app.intentic.dev")).toBe(false);
        expect(asks).toBe(1);
        clock = 30_000;
        await probe.answers("https://app.intentic.dev");
        expect(asks).toBe(2);
    });
});

describe("appAnswersAt", () => {
    // An app origin answering with a fixed status, as the edge does for an origin that is down (530).
    const serving = async (status: number): Promise<{ readonly origin: string; readonly close: () => void }> => {
        const server = createServer((_req, res) => {
            res.writeHead(status).end("x");
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
    };

    it("takes a page or a redirect as an answer, and a 5xx or a refused connection as none", async () => {
        for (const [status, answers] of [
            [200, true],
            [302, true],
            [530, false],
            [502, false],
        ] as const) {
            const app = await serving(status);
            expect(await appAnswersAt(app.origin)).toBe(answers);
            app.close();
        }
        const gone = await serving(200);
        gone.close();
        expect(await appAnswersAt(gone.origin)).toBe(false);
    });
});
