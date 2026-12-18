// Node.js application SDK. Keep one admission per authenticated connection and protected action.
import { HSIG_SUITE, hsigPublicFromBytes, hsigSigFromBytes, hsigVerify, type HsigPublicKey } from "@intentic/sandbox-contract/crypto";
import { createHash, createPublicKey, type KeyObject, randomBytes, verify } from "node:crypto";
import { createConnection, type Socket } from "node:net";
import { performance } from "node:perf_hooks";
import type { TLSSocket } from "node:tls";
import * as z from "zod/mini";

const domain = "intentic-os/integrity-v1";
const policy = "intentic.verified-boot.v1";
const lifetime = 60;
const recipient = z.string().check(z.regex(/^[a-z0-9][a-z0-9._-]{0,127}$/));
const digest = z.string().check(z.regex(/^[0-9a-f]{64}$/));
const challengeFields = { v: z.literal(1), aud: recipient, nonce: digest, sid: digest };
const challengeSchema = z.strictObject(challengeFields);
const tokenSchema = z.string().check(z.maxLength(8192));
const signatureSchema = z.string().check(z.maxLength(100));
const replySchema = z.union([
    z.strictObject({ token: tokenSchema }),
    z.strictObject({ proof: signatureSchema }),
    z.strictObject({ error: z.enum(["denied", "invalid_request", "unavailable"]) }),
]);
const verdictSchema = z.strictObject({
    ...challengeFields,
    exp: z.int(),
    iat: z.int(),
    key: z.string(),
    policy: z.literal(policy),
    verdict: z.literal("pass"),
});

export interface Challenge {
    readonly v: 1;
    readonly aud: string;
    readonly nonce: string;
    readonly sid: string;
}

export class IntegrityError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "IntegrityError";
    }
}

function ensure(condition: boolean, reason = "denied"): asserts condition {
    if (!condition) {
        throw new IntegrityError(reason);
    }
}

function hash(data: string): string {
    return createHash("sha256").update(data).digest("hex");
}

/** Call separately on each endpoint of an authenticated TLS connection. */
export function tlsBinding(connection: TLSSocket): Buffer {
    ensure(connection.getProtocol() === "TLSv1.3", "invalid_channel");
    return connection.exportKeyingMaterial(32, "EXPORTER-Intentic-Integrity-v1", Buffer.alloc(0));
}

function bind(channel: Uint8Array) {
    ensure(channel instanceof Uint8Array && channel.byteLength === 32, "invalid_channel");
    const id = Buffer.from(channel).toString("hex");
    return (nonce: string) => hash(`intentic-integrity-channel-v1 ${nonce} ${id}`);
}

function decode(value: string): Buffer {
    const bytes = Buffer.from(value, "base64url");
    ensure(bytes.toString("base64url") === value);
    return bytes;
}

function readVerdict(token: string, verifier: HsigPublicKey, expected: Challenge) {
    ensure(tokenSchema.safeParse(token).success);
    const parts = token.split(".");
    const [type, payload = "", signature = ""] = parts;
    ensure(parts.length === 3 && type === HSIG_SUITE);
    const signed = hsigSigFromBytes(HSIG_SUITE, decode(signature));
    ensure(signed !== undefined && hsigVerify(HSIG_SUITE, domain, Buffer.from(`${type}.${payload}`), signed, verifier));
    const data = decode(payload).toString("utf8");
    const { iat, exp, key } = verdictSchema.parse(JSON.parse(data));
    ensure(exp === iat + lifetime);
    // Match the exact v1 payload, including the absence of extra or duplicate claims.
    const { aud, nonce, sid, v } = expected;
    ensure(data === JSON.stringify({ aud, exp, iat, key, nonce, policy, sid, v, verdict: "pass" }));
    const der = decode(key);
    const sessionKey = createPublicKey({ format: "der", type: "spki", key: der });
    ensure(sessionKey.asymmetricKeyType === "ec" && sessionKey.asymmetricKeyDetails?.namedCurve === "prime256v1");
    ensure(sessionKey.export({ format: "der", type: "spki" }).equals(der));
    return { iat, exp, sessionKey };
}

/** Server side. Only a successful admit() authorizes the pending action. All times are Unix seconds. */
export function beginAdmission(options: { audience: string; session: string; verifier: Uint8Array; channel: Uint8Array }) {
    const { audience, session, verifier } = options;
    ensure(verifier instanceof Uint8Array, "invalid_verifier");
    const trusted = hsigPublicFromBytes(HSIG_SUITE, verifier);
    ensure(trusted !== undefined, "invalid_verifier");
    ensure(recipient.safeParse(audience).success && z.string().check(z.minLength(1)).safeParse(session).success, "invalid_context");
    const bindProof = bind(options.channel);
    const started = Math.floor(Date.now() / 1000);
    const deadline = performance.now() + lifetime * 1000;
    const nonce = randomBytes(32).toString("hex");
    const challenge: Challenge = Object.freeze({ v: 1, aud: audience, nonce, sid: hash(JSON.stringify([nonce, session])) });
    let pending = true;
    let proof: { message: Buffer; key: KeyObject; issued: number; expires: number } | undefined;

    function fresh(issued: number, expires: number) {
        const now = Math.floor(Date.now() / 1000);
        ensure(started <= issued && issued <= now && now < expires && now < started + lifetime && performance.now() < deadline, "expired");
    }

    return {
        challenge,
        requestProof(token: string): string {
            ensure(pending, "already_used");
            pending = false;
            try {
                const { iat, exp, sessionKey } = readVerdict(token, trusted, challenge);
                fresh(iat, exp);
                const second = randomBytes(32).toString("hex");
                const binding = hash(`${token}.${bindProof(second)}`);
                const message = Buffer.from(`intentic-integrity-proof-v1 ${binding}`);
                proof = { message, key: sessionKey, issued: iat, expires: exp };
                return second;
            } catch (error) {
                if (error instanceof IntegrityError) {
                    throw error;
                }
                throw new IntegrityError("denied");
            }
        },
        admit(signature: string) {
            const attempt = proof;
            proof = undefined;
            pending = false;
            ensure(attempt !== undefined, "no_pending_proof");
            fresh(attempt.issued, attempt.expires);
            // allow(crypto-primitives): tpm2_sign returns an ECDSA proof from the TPM's P-256 session key pinned by the hsig/1 verdict.
            ensure(signatureSchema.safeParse(signature).success && verify("sha256", attempt.message, attempt.key, decode(signature)));
            return { policy, expiresAt: attempt.expires };
        },
    };
}

async function* responses(socket: Socket) {
    let line = "";
    for await (const chunk of socket) {
        line += chunk.toString("utf8");
        ensure(line.length <= 8448, "invalid_response");
        if (!line.includes("\n")) {
            continue;
        }
        ensure(line.indexOf("\n") === line.length - 1, "invalid_response");
        const reply = replySchema.safeParse(JSON.parse(line));
        ensure(reply.success && `${JSON.stringify(reply.data)}\n` === line, "invalid_response");
        const data = reply.data;
        if ("error" in data) {
            throw new IntegrityError(data.error);
        }
        yield data;
        line = "";
    }
    throw new IntegrityError("unavailable");
}

/** Client side. Send the token to the backend and return its fresh proof challenge on the same connection. */
export async function presentIntegrity(options: {
    socketPath: string;
    channel: Uint8Array;
    challenge: Challenge;
    requestProof: (token: string) => Promise<string> | string;
}): Promise<string> {
    const { socketPath, requestProof } = options;
    const challenge = challengeSchema.safeParse(options.challenge);
    ensure(challenge.success, "invalid_request");
    ensure(z.string().check(z.startsWith("/")).safeParse(socketPath).success && !socketPath.includes("\0"), "invalid_request");
    const bindProof = bind(options.channel);
    const socket = createConnection(socketPath);
    const replies = responses(socket);
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new IntegrityError("expired")), lifetime * 1000);
    });
    try {
        socket.write(`${JSON.stringify(challenge.data)}\n`);
        const first = await Promise.race([replies.next(), timeout]);
        ensure(!first.done && "token" in first.value, "invalid_response");
        const prove = await Promise.race([requestProof(first.value.token), timeout]);
        ensure(digest.safeParse(prove).success, "invalid_request");
        socket.write(`${JSON.stringify({ prove: bindProof(prove) })}\n`);
        const second = await Promise.race([replies.next(), timeout]);
        ensure(!second.done && "proof" in second.value, "invalid_response");
        return second.value.proof;
    } catch (error) {
        if (error instanceof IntegrityError) {
            throw error;
        }
        throw new IntegrityError("unavailable");
    } finally {
        clearTimeout(timer);
        socket.destroy();
    }
}
