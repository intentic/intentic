import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import type { Config } from "../../../config.js";
import { digestIn, forgetHostedImage, resolveHostedImage } from "./hosted-image.js";

// The pool's whole value is that a warm machine already holds the image. A tag stops naming the same bytes the
// moment it is re-pushed, so these pin the one property the pool depends on: what this returns is a name that
// cannot change under a machine that is already holding it.

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as never;

const DIGEST = `sha256:a2efc11a3e6b517557ad0b46cbae6f2b6270b632d93e09cb8b816c7ad8487125`;

const config = (image: string): Config => ({ hosted: { image } }) as unknown as Config;

// A registry that answers the manifest HEAD straight away, with no auth challenge.
const stubRegistry = (digest: string | null) => {
    const calls: string[] = [];
    stubGlobal(`fetch`, (url: URL | string) => {
        calls.push(String(url));
        return Promise.resolve(new Response(null, { headers: digest === null ? {} : { "docker-content-digest": digest } }));
    });
    return calls;
};

afterEach(() => {
    unstubAllGlobals();
    forgetHostedImage();
});

describe(`digestIn`, () => {
    // Whether a base moved is a digest question; a tag has none to compare.
    it(`reads the digest a pinned reference names, with or without its tag, and none off a tag`, () => {
        expect(digestIn(`ghcr.io/intentic/sandbox@${DIGEST}`)).toBe(DIGEST);
        expect(digestIn(`ghcr.io/intentic/sandbox:stable@${DIGEST}`)).toBe(DIGEST);
        expect(digestIn(`ghcr.io/intentic/sandbox:stable`)).toBeUndefined();
        expect(digestIn(`registry:5000/sandbox@md5:abc`)).toBeUndefined();
    });
});

describe(`resolveHostedImage`, () => {
    // Every provision and every reconcile tick asks; the answer only changes on a push.
    it(`pins a tag to the digest the registry reports, asked once per window rather than once per caller`, async () => {
        const calls = stubRegistry(DIGEST);
        const image = config(`ghcr.io/intentic/sandbox:stable`);
        expect(await resolveHostedImage(image, logger)).toBe(`ghcr.io/intentic/sandbox@${DIGEST}`);
        expect(await resolveHostedImage(image, logger)).toBe(`ghcr.io/intentic/sandbox@${DIGEST}`);
        expect(calls).toEqual([`https://ghcr.io/v2/intentic/sandbox/manifests/stable`]);
    });

    // ghcr answers an anonymous manifest HEAD with a challenge; the realm it names is where the token comes from.
    it(`answers a bearer challenge and retries, rather than giving up on a registry that wants a token`, async () => {
        const seen: string[] = [];
        stubGlobal(`fetch`, (url: URL | string) => {
            const target = String(url);
            seen.push(target);
            if (target.startsWith(`https://ghcr.io/token`)) {
                return Promise.resolve(new Response(JSON.stringify({ token: `t0k3n` }), { status: 200 }));
            }
            if (seen.filter((entry) => entry.includes(`/manifests/`)).length === 1) {
                return Promise.resolve(
                    new Response(null, { status: 401, headers: { "www-authenticate": `Bearer realm="https://ghcr.io/token",service="ghcr.io"` } }),
                );
            }
            return Promise.resolve(new Response(null, { status: 200, headers: { "docker-content-digest": DIGEST } }));
        });
        expect(await resolveHostedImage(config(`ghcr.io/intentic/sandbox:stable`), logger)).toBe(`ghcr.io/intentic/sandbox@${DIGEST}`);
        expect(seen.some((entry) => entry.includes(`scope=repository%3Aintentic%2Fsandbox%3Apull`))).toBe(true);
    });

    it.each([
        [`cannot be reached`, () => stubGlobal(`fetch`, () => Promise.reject(new Error(`ENOTFOUND`)))],
        [`answers without a digest header`, () => stubRegistry(null)],
    ])(`falls back to the configured tag when the registry %s`, async (_, stub) => {
        stub();
        expect(await resolveHostedImage(config(`ghcr.io/intentic/sandbox:stable`), logger)).toBe(`ghcr.io/intentic/sandbox:stable`);
    });

    // A tag and a digest never compare equal, so falling back to the tag once a digest is known made every pinned
    // warm machine read as drifted: the pool destroyed and rebuilt its stock on each failed lookup.
    it(`keeps the last digest it resolved for this tag when a later lookup fails`, async () => {
        let clock = 0;
        const image = config(`ghcr.io/intentic/sandbox:stable`);
        stubRegistry(DIGEST);
        expect(await resolveHostedImage(image, logger, () => clock)).toBe(`ghcr.io/intentic/sandbox@${DIGEST}`);
        clock = 10 * 60_000;
        stubGlobal(`fetch`, () => Promise.reject(new Error(`The operation timed out.`)));
        expect(await resolveHostedImage(image, logger, () => clock)).toBe(`ghcr.io/intentic/sandbox@${DIGEST}`);
        // ...and only for the tag it was resolved for: another tag has no digest to lend it.
        expect(await resolveHostedImage(config(`ghcr.io/intentic/sandbox:next`), logger, () => clock)).toBe(`ghcr.io/intentic/sandbox:next`);
    });

    it(`returns an already-pinned ref untouched, and asks the registry nothing`, async () => {
        const calls = stubRegistry(DIGEST);
        expect(await resolveHostedImage(config(`ghcr.io/intentic/sandbox@${DIGEST}`), logger)).toBe(`ghcr.io/intentic/sandbox@${DIGEST}`);
        expect(calls).toEqual([]);
    });
});
