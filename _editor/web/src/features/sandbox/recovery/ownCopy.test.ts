import type { RememberedSandbox } from "../../../client/directory/deviceDirectory";
import { ownCopyUrl, type OwnCopyHandoff } from "./ownCopy";

const SESSION = { token: `sess-tokén`, expiresAt: 4_102_444_800_000, email: `ada@example.com` };
const ENTRY: RememberedSandbox = {
    id: `sbx_platform`,
    name: `Lab Ω`,
    image: `data:image/png;base64,AA`,
    daemonUrl: `https://sandbox-example.test`,
    tier: `writer`,
    hosted: false,
    lastSeenAt: null,
};

// SAFETY: tests pass only the encoder's output, whose object shape is the expected handoff.
const decoded = (payload: string): OwnCopyHandoff => JSON.parse(Buffer.from(payload, `base64url`).toString(`utf8`)) as OwnCopyHandoff;

describe(`the sandbox's own-copy handoff`, () => {
    it(`opens /editor/ on the remembered daemon with only its session and public row facts`, () => {
        const url = ownCopyUrl({ ...ENTRY, daemonUrl: `${ENTRY.daemonUrl}/` }, SESSION);
        const prefix = `${ENTRY.daemonUrl}/editor/#handoff=`;
        expect(url.startsWith(prefix)).toBe(true);
        expect(url.slice(prefix.length)).not.toMatch(/[+/=]/u);
        expect(decoded(url.slice(prefix.length))).toEqual({
            v: 1,
            session: SESSION,
            sandbox: { id: `sbx_platform`, name: `Lab Ω`, tier: `writer` },
        });
    });
});
