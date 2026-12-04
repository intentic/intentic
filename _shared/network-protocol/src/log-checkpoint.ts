import { z } from "zod";
import { type Json, fromBase64, toBase64 } from "./bytes.js";
import type { Hash } from "./merkle.js";
import { fail, pass, type Verdict } from "./verdict.js";

/* A LOG'S CHECKPOINT: the C2SP tlog-checkpoint note body (the origin naming the log, the tree size in decimal, the root
   in standard base64, then extension lines, each ending in a newline), so a witness that speaks tlog-checkpoint reads the
   same three facts, and the author's signature over `{ body }` beside it as JSON, since C2SP note signatures are
   Ed25519 only and this signature is hybrid.

   The signature itself is the host's: this package never holds a key nor reads a key format. A sandbox signs `{ body }`
   as an s2s/2 extension payload of `intentic.network` for the purpose `log.checkpoint` (hsig/1 under the sandbox's
   identity key set, `fingerprint` naming the set), and a reader verifies it against the identity document it pinned for
   the author's address. Hosts hand that in as a `CheckpointSigner` and a `CheckpointVerifier`. The origin names the
   protocol's version, so a version 1 checkpoint (`<address>/intentic.network`) can never be read as one of these. */

export const LOG_NAME = "intentic.network/2";
export const SIGNING = { extension: "intentic.network", purpose: "log.checkpoint" } as const;

// The origin an author's log answers to.
export const originOf = (address: string): string => `${address}/${LOG_NAME}`;

export const CheckpointSchema = z.object({
    body: z.string().max(4096).describe("The C2SP tlog-checkpoint body."),
    sig: z.json().describe("The author's signature over { body }, in the form its identity's suite makes."),
    fingerprint: z.string().min(1).max(512).describe("The key set that signed, as the author's identity document names it."),
});
export type Checkpoint = z.infer<typeof CheckpointSchema>;

// Whether the author of the log at `address` signed this checkpoint: the host's check against the identity it pinned.
export type CheckpointVerifier = (checkpoint: Checkpoint) => boolean | Promise<boolean>;
// The host signing `{ body }` as the author.
export type CheckpointSigner = (payload: { readonly body: string }) => Promise<{ readonly sig: Json; readonly fingerprint: string }>;

export interface CheckpointFacts {
    readonly origin: string;
    readonly size: number;
    readonly root: Hash;
    // When the author signed it, as the extension line `published <ISO time>`.
    readonly publishedAt: string;
}

export const checkpointBody = ({ origin, size, root, publishedAt }: CheckpointFacts): string => `${origin}\n${size}\n${toBase64(root)}\npublished ${publishedAt}\n`;

// The body's facts, or undefined for a body that is not a checkpoint of this shape.
export const parseCheckpointBody = (body: string): CheckpointFacts | undefined => {
    if (!body.endsWith("\n")) {
        return undefined;
    }
    const [origin, sizeLine, rootLine, ...extensions] = body.slice(0, -1).split("\n");
    const size = Number(sizeLine);
    const root = rootLine === undefined ? undefined : fromBase64(rootLine);
    const published = extensions.find((line) => line.startsWith("published "))?.slice("published ".length);
    if (origin === undefined || origin === "" || !/^(?:0|[1-9]\d*)$/u.test(sizeLine ?? "") || !Number.isSafeInteger(size) || root?.length !== 32 || published === undefined) {
        return undefined;
    }
    return { origin, size, root, publishedAt: published };
};

export const signCheckpoint = async (facts: CheckpointFacts, sign: CheckpointSigner): Promise<Checkpoint> => {
    const body = checkpointBody(facts);
    const { sig, fingerprint } = await sign({ body });
    return { body, sig, fingerprint };
};

// The facts of a checkpoint the author at one of `addresses` signed for its own log.
export const checkCheckpoint = async (addresses: readonly string[], checkpoint: Checkpoint, verify: CheckpointVerifier): Promise<Verdict<CheckpointFacts>> => {
    if (!(await verify(checkpoint))) {
        return fail("the checkpoint's signature does not verify against the author's identity");
    }
    const facts = parseCheckpointBody(checkpoint.body);
    if (facts === undefined) {
        return fail("the checkpoint's body is not a tlog checkpoint");
    }
    return addresses.some((address) => originOf(address) === facts.origin) ? pass(facts) : fail(`the checkpoint names another log (${facts.origin})`);
};
