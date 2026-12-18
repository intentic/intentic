import { appOpenUrlFor, decodeCopyHandoff, machineFaceForCopy, parseCopyHandoff, type CopyHandoff } from "./copyHandoff";
import { rowsOf, sandboxKeyOf } from "./machineFace";

// The wire format is shared with app.intentic.dev's outage screen and ic's Rust encoder: unpadded base64url of UTF-8
// JSON, one unexpired daemon session and the one sandbox it opens.

const NOW = 1_800_000_000_000;
const HANDOFF: CopyHandoff = {
    v: 1,
    session: { token: `sess-tokén`, expiresAt: NOW + 60_000, email: `ada@example.com` },
    sandbox: { id: `sbx_platform`, name: `Lab`, tier: `writer` },
};
const encode = (value: CopyHandoff | Record<string, unknown>): string => Buffer.from(JSON.stringify(value), `utf8`).toString(`base64url`);

describe(`the copy handoff`, () => {
    it(`decodes unpadded base64url UTF-8 and ignores fields the contract does not name`, () => {
        const withExtras = {
            ...HANDOFF,
            ignored: `top`,
            session: { ...HANDOFF.session, ignored: `session` },
            sandbox: { ...HANDOFF.sandbox, ignored: `sandbox` },
        };
        expect(decodeCopyHandoff(encode(withExtras), NOW)).toEqual(HANDOFF);
    });

    it(`accepts optional sandbox fields only when present, never as null`, () => {
        const without: CopyHandoff = { v: 1, session: HANDOFF.session, sandbox: {} };
        expect(decodeCopyHandoff(encode(without), NOW)).toEqual(without);
        expect(parseCopyHandoff(JSON.stringify({ ...without, sandbox: { id: null } }), NOW)).toBeUndefined();
        expect(parseCopyHandoff(JSON.stringify({ ...without, sandbox: { name: null } }), NOW)).toBeUndefined();
        expect(parseCopyHandoff(JSON.stringify({ ...without, sandbox: { tier: null } }), NOW)).toBeUndefined();
    });

    it(`drops malformed base64url, JSON, versions and missing required fields without throwing`, () => {
        const missing = [
            { v: 1, sandbox: {} },
            { v: 1, session: { ...HANDOFF.session, token: `` }, sandbox: {} },
            { v: 1, session: { ...HANDOFF.session, expiresAt: `later` }, sandbox: {} },
            { v: 1, session: { ...HANDOFF.session, email: `` }, sandbox: {} },
            { v: 1, session: HANDOFF.session },
            { v: 2, session: HANDOFF.session, sandbox: {} },
            { v: 1, session: HANDOFF.session, sandbox: { tier: `root` } },
        ];
        for (const value of [``, `not+base64`, `abcde`, `Zg`, `${encode(HANDOFF)}=`, ...missing.map(encode)]) {
            expect(decodeCopyHandoff(value, NOW)).toBeUndefined();
        }
        expect(parseCopyHandoff(`not json`, NOW)).toBeUndefined();
    });

    it(`drops an expired session, including one expiring at this instant`, () => {
        expect(parseCopyHandoff(JSON.stringify({ ...HANDOFF, session: { ...HANDOFF.session, expiresAt: NOW - 1 } }), NOW)).toBeUndefined();
        expect(parseCopyHandoff(JSON.stringify({ ...HANDOFF, session: { ...HANDOFF.session, expiresAt: NOW } }), NOW)).toBeUndefined();
    });
});

describe(`the one-sandbox face`, () => {
    it(`points the row at the origin serving the copy and carries the platform id, name and tier`, () => {
        const face = machineFaceForCopy(HANDOFF, `https://sandbox-example.test/editor/`);
        const sandbox = face.sandboxes[0];
        if (sandbox === undefined) {
            throw new Error(`the copy has one sandbox`);
        }
        expect(sandboxKeyOf(sandbox)).toBe(`sbx_platform`);
        expect(rowsOf(face, new Date(NOW))[0]).toMatchObject({
            id: `sbx_platform`,
            name: `Lab`,
            daemonUrl: `https://sandbox-example.test`,
            tier: `writer`,
            token: null,
        });
        expect(face.account?.email).toBe(`ada@example.com`);
    });

    it(`uses a stable host key and owner tier when the handoff omits them`, () => {
        const face = machineFaceForCopy({ v: 1, session: HANDOFF.session, sandbox: {} }, `http://127.0.0.1:47147`);
        const row = rowsOf(face, new Date(NOW))[0];
        expect(row).toMatchObject({ id: `machine-127.0.0.1:47147`, name: `127.0.0.1:47147`, daemonUrl: `http://127.0.0.1:47147`, tier: `owner` });
    });
});

describe(`the way back to the app`, () => {
    it(`is the app's /open on this sandbox's own origin, which its cached outage screen carries a session over from`, () => {
        expect(appOpenUrlFor(`https://sandbox-82789f4106b4.sbx.intentic.dev/editor/`)).toBe(
            `https://app.intentic.dev/open?url=https%3A%2F%2Fsandbox-82789f4106b4.sbx.intentic.dev`,
        );
    });
});
