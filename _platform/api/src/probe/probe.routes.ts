import { errorMessage } from "@intentic/base/errors";
import { Hono } from "hono";
import { FAVICON_ICO_BASE64 } from "./favicon.generated.js";

// The lotus in the api's blue (_site/site/scripts/backend-icons.mjs), so a tab on this address reads apart from the
// site's and a sandbox's.
const FAVICON = Buffer.from(FAVICON_ICO_BASE64, `base64`);

// The two unauthenticated GETs that are not the platform's business: a liveness probe, and the icon a browser asks for
// by convention when a tab is opened on this address. `ping` is one round trip to the database. `build` is the image's
// own (API_BUILD), said on a healthy answer so a deploy can tell the api it pushed from the one it replaced.
// Whoever asks within a second of another is answered by the same round trip: the route is anybody's, and one connection
// of the pool per request would let them take it from the people signed in.
const ANSWERS_FOR_MS = 1000;

export const probeRoutes = ({ ping, build }: { readonly ping: () => Promise<void>; readonly build: string }) => {
    const app = new Hono();
    let asked: { readonly at: number; readonly answer: Promise<void> } | undefined;
    const pinged = (): Promise<void> => {
        const at = performance.now();
        if (asked === undefined || at - asked.at >= ANSWERS_FOR_MS) {
            asked = { at, answer: ping() };
        }
        return asked.answer;
    };
    app.get(`/health`, async (c) => {
        try {
            await pinged();
            return c.json({ status: `ok`, build });
        } catch (error) {
            return c.json({ status: `error`, message: errorMessage(error) }, 503);
        }
    });
    app.get(`/favicon.ico`, (c) => c.body(FAVICON, 200, { "Content-Type": `image/x-icon`, "Cache-Control": `public, max-age=604800, immutable` }));
    return app;
};
