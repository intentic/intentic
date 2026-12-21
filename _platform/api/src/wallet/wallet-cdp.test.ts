import { createHash, createPublicKey, generateKeyPairSync, type KeyObject, verify } from "node:crypto";
import { USDC_NETWORKS } from "@intentic/sandbox-contract/x402";
import { z } from "zod";
import type { Config } from "../config.js";
import { idempotencyKeyOf, requestHash, sortedJson } from "./wallet-cdp-auth.js";
import { cdpAccountName, cdpCustody, cdpOnrampUrl, eip1559Transaction, rlp, transferWithAuthorizationData } from "./wallet-cdp.js";
import { transferTypedData } from "./wallet-custody.js";
import { ADDRESS, PAY_TO, walletConfig } from "./wallet.testing.js";

/* THE CDP ADAPTER AGAINST A FAKE CDP: a local HTTP server that answers the Server Wallet v2 paths the adapter calls and,
 * on every request, checks both JWTs the way CDP does: the Bearer's header and claims and its signature under the API
 * key, and, on account writes, the X-Wallet-Auth's claims, its body hash and its signature under the Wallet Secret. No
 * call leaves this machine. */

const BASE = USDC_NETWORKS[0]!;
const RELAYER = `0x00000000000000000000000000000000000000aa`;
const SOLANA = `5pESZxM3GtU3msPbSQyKaP14u4tPDGdqqX5fLrTJ1jbu`;
const DEVNET = `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1`;
const ID_HEX = /^[0-9a-f]{32}$/;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

interface Seen {
    readonly method: string;
    readonly path: string;
    readonly body: unknown;
    readonly idempotencyKey: string | null;
    readonly walletAuth: boolean;
}

const JwtPartSchema = z.record(z.string(), z.unknown());
const decode = (segment: string): Record<string, unknown> => JwtPartSchema.parse(JSON.parse(Buffer.from(segment, `base64url`).toString(`utf8`)));
const CreateBodySchema = z.object({ name: z.string(), accountPolicy: z.string().optional() });
const PolicyBodySchema = z.object({ accountPolicy: z.string() });
const SignSolanaBodySchema = z.object({ transaction: z.string(), network: z.enum([`solana`, `solana-devnet`]) });

// The keys CDP would have issued: an API key (Ed25519 as CDP's base64 seed‖public, or an EC key as PEM) and a Wallet
// Secret (base64 PKCS#8 DER of a P-256 key). The fake verifies with their public halves.
const credentials = (kind: `ed25519` | `ec`) => {
    const api = kind === `ed25519` ? generateKeyPairSync(`ed25519`) : generateKeyPairSync(`ec`, { namedCurve: `P-256` });
    const wallet = generateKeyPairSync(`ec`, { namedCurve: `P-256` });
    const jwk = api.privateKey.export({ format: `jwk` });
    const apiKeySecret =
        kind === `ed25519`
            ? Buffer.concat([Buffer.from(jwk.d ?? ``, `base64url`), Buffer.from(jwk.x ?? ``, `base64url`)]).toString(`base64`)
            : String(api.privateKey.export({ format: `pem`, type: `sec1` }));
    return {
        apiKeySecret,
        walletSecret: wallet.privateKey.export({ format: `der`, type: `pkcs8` }).toString(`base64`),
        apiPublic: api.publicKey,
        walletPublic: createPublicKey(wallet.privateKey),
    };
};

const verifies = (alg: unknown, key: KeyObject, input: string, signature: string): boolean =>
    alg === `EdDSA`
        ? verify(null, Buffer.from(input), key, Buffer.from(signature, `base64url`))
        : verify(`sha256`, Buffer.from(input), { key, dsaEncoding: `ieee-p1363` }, Buffer.from(signature, `base64url`));

// Throws, failing the request with 401 and the suite with the reason, unless both JWTs are what CDP checks.
const checkJwts = (request: Request, body: unknown, keys: ReturnType<typeof credentials>, apiKeyId: string): boolean => {
    const url = new URL(request.url);
    const uri = `${request.method} ${url.host}${url.pathname}`;
    const bearer = (request.headers.get(`authorization`) ?? ``).replace(/^Bearer /, ``).split(`.`);
    const [head = ``, payload = ``, signature = ``] = bearer;
    const header = decode(head);
    const claims = decode(payload);
    expect(header).toEqual({ alg: header[`alg`] === `EdDSA` ? `EdDSA` : `ES256`, kid: apiKeyId, typ: `JWT`, nonce: expect.stringMatching(ID_HEX) });
    expect(claims).toEqual({ sub: apiKeyId, iss: `cdp`, iat: expect.any(Number), nbf: claims[`iat`], exp: Number(claims[`iat`]) + 120, uris: [uri] });
    expect(verifies(header[`alg`], keys.apiPublic, `${head}.${payload}`, signature)).toBe(true);
    const walletAuth = request.headers.get(`x-wallet-auth`);
    const needs = /\/(evm|solana)\/accounts/.test(url.pathname) && request.method !== `GET`;
    expect(walletAuth !== null).toBe(needs);
    if (walletAuth !== null) {
        const [wHead = ``, wPayload = ``, wSignature = ``] = walletAuth.split(`.`);
        expect(decode(wHead)).toEqual({ alg: `ES256`, typ: `JWT` });
        const wClaims = decode(wPayload);
        // reqHash: SHA-256 of the body's JSON with keys sorted at every depth, compact (cdp-sdk generateWalletJwt).
        const reqHash = createHash(`sha256`).update(JSON.stringify(sortedJson(JSON.parse(JSON.stringify(body))))).digest(`hex`);
        expect(wClaims).toEqual({ iat: expect.any(Number), nbf: wClaims[`iat`], jti: expect.stringMatching(ID_HEX), uris: [uri], reqHash });
        expect(verifies(`ES256`, keys.walletPublic, `${wHead}.${wPayload}`, wSignature)).toBe(true);
    }
    return walletAuth !== null;
};

// A CDP with one project's accounts in memory; `taken` names an account a racing create made first.
const fakeCdp = (keys: ReturnType<typeof credentials>, apiKeyId: string, state: { accounts?: Map<string, { address: string; policies: string[] }>; raced?: boolean } = {}) => {
    const accounts = state.accounts ?? new Map<string, { address: string; policies: string[] }>();
    const seen: Seen[] = [];
    let made = 0;
    const answer = (status: number, body: unknown) => Response.json(body, { status });
    const server = Bun.serve({
        hostname: `127.0.0.1`,
        port: 0,
        fetch: async (request) => {
            const url = new URL(request.url);
            const text = await request.text();
            const body: unknown = text === `` ? undefined : JSON.parse(text);
            const walletAuth = checkJwts(request, body, keys, apiKeyId);
            seen.push({ method: request.method, path: url.pathname, body, idempotencyKey: request.headers.get(`x-idempotency-key`), walletAuth });
            const byName = url.pathname.match(/^\/platform\/v2\/evm\/accounts\/by-name\/([^/]+)$/);
            if (request.method === `GET` && byName !== null) {
                const account = accounts.get(byName[1] ?? ``);
                return account === undefined ? answer(404, { errorType: `not_found`, errorMessage: `EVM account with the given name not found.` }) : answer(200, account);
            }
            if (request.method === `POST` && url.pathname === `/platform/v2/evm/accounts`) {
                const { name, accountPolicy } = CreateBodySchema.parse(body);
                if (state.raced === true) {
                    accounts.set(name, { address: ADDRESS, policies: [] });
                    return answer(409, { errorType: `already_exists`, errorMessage: `EVM account with the given name already exists.` });
                }
                made += 1;
                const account = { address: name === `intentic-relayer` ? RELAYER : ADDRESS, name, policies: accountPolicy === undefined ? [] : [accountPolicy] };
                accounts.set(name, account);
                return answer(201, account);
            }
            if (request.method === `PUT` && url.pathname.startsWith(`/platform/v2/evm/accounts/0x`)) {
                return answer(200, { address: ADDRESS, policies: [PolicyBodySchema.parse(body).accountPolicy] });
            }
            const solanaByName = url.pathname.match(/^\/platform\/v2\/solana\/accounts\/by-name\/([^/]+)$/);
            if (request.method === `GET` && solanaByName !== null) {
                return answer(404, { errorType: `not_found`, errorMessage: `Solana account with the given name not found.` });
            }
            if (request.method === `POST` && url.pathname === `/platform/v2/solana/accounts`) {
                const { name, accountPolicy } = CreateBodySchema.parse(body);
                made += 1;
                return answer(201, { address: SOLANA, name, policies: accountPolicy === undefined ? [] : [accountPolicy] });
            }
            if (url.pathname.endsWith(`/sign/transaction`)) {
                return answer(200, { signedTransaction: `signed:${SignSolanaBodySchema.parse(body).transaction}` });
            }
            if (url.pathname.endsWith(`/sign/typed-data`)) {
                return answer(200, { signature: `0x${`12`.repeat(32)}${`34`.repeat(32)}1b` });
            }
            if (url.pathname.endsWith(`/send/transaction`)) {
                return answer(200, { transactionHash: `0x${`ef`.repeat(32)}` });
            }
            if (url.pathname === `/platform/v2/onramp/sessions`) {
                return answer(201, { session: { onrampUrl: `https://pay.coinbase.com/buy?sessionToken=tok` } });
            }
            return answer(404, { errorType: `not_found`, errorMessage: `no such path in the fake` });
        },
        error: (error) => Response.json({ errorType: `test_failed`, errorMessage: error.message }, { status: 401 }),
    });
    return { url: `http://127.0.0.1:${server.port}`, seen, accounts, made: () => made, stop: () => server.stop(true) };
};

const cdpConfig = (url: string, keys: ReturnType<typeof credentials>, over: Partial<Config[`cdp`]> = {}): Config => {
    const base = walletConfig({ custodyProvider: `cdp` });
    return { ...base, cdp: { ...base.cdp, apiKeyId: `organizations/o/apiKeys/k`, apiKeySecret: keys.apiKeySecret, walletSecret: keys.walletSecret, url, ...over } };
};

describe.each([`ed25519`, `ec`] as const)(`against a fake CDP, with an %s API key`, (kind) => {
    let keys: ReturnType<typeof credentials>;
    let cdp: ReturnType<typeof fakeCdp>;
    beforeEach(() => {
        keys = credentials(kind);
        cdp = fakeCdp(keys, `organizations/o/apiKeys/k`);
    });
    afterEach(() => cdp.stop());

    it(`gets or makes the member's account by a name within CDP's rules, idempotently`, async () => {
        const custody = cdpCustody(cdpConfig(cdp.url, keys));
        const name = cdpAccountName(`user-1:eip155:8453`);
        expect(name).toMatch(/^[A-Za-z0-9][A-Za-z0-9-]{0,34}[A-Za-z0-9]$/);
        expect(await custody.wallet(`user-1:eip155:8453`, `eip155:8453`)).toEqual({ id: ADDRESS, address: ADDRESS });
        expect(cdp.seen.map((call) => `${call.method} ${call.path}`)).toEqual([`GET /platform/v2/evm/accounts/by-name/${name}`, `POST /platform/v2/evm/accounts`]);
        expect(cdp.seen[1]).toMatchObject({ body: { name }, walletAuth: true, idempotencyKey: expect.stringMatching(UUID_V4) });
        // The second ask finds it by name and makes nothing.
        await custody.wallet(`user-1:eip155:8453`, `eip155:8453`);
        expect(cdp.made()).toBe(1);
    });

    it(`signs the EIP-3009 typed data with the domain spelled out, keyed by the payment`, async () => {
        const custody = cdpCustody(cdpConfig(cdp.url, keys));
        const authorization = { from: ADDRESS, to: PAY_TO, value: `100000`, validAfter: `1`, validBefore: `2`, nonce: `0x${`f3`.repeat(32)}` };
        const signature = await custody.signTypedData(ADDRESS, transferTypedData(BASE, { name: `USD Coin`, version: `2` }, authorization), `pay-1`);
        expect(signature).toMatch(/^0x[0-9a-f]{130}$/);
        const call = cdp.seen.at(-1);
        expect(call).toMatchObject({ method: `POST`, path: `/platform/v2/evm/accounts/${ADDRESS}/sign/typed-data`, walletAuth: true, idempotencyKey: idempotencyKeyOf(`sign:pay-1`) });
        expect(call?.body).toEqual({
            domain: { name: `USD Coin`, version: `2`, chainId: 8453, verifyingContract: BASE.asset },
            types: {
                EIP712Domain: [
                    { name: `name`, type: `string` },
                    { name: `version`, type: `string` },
                    { name: `chainId`, type: `uint256` },
                    { name: `verifyingContract`, type: `address` },
                ],
                TransferWithAuthorization: [
                    { name: `from`, type: `address` },
                    { name: `to`, type: `address` },
                    { name: `value`, type: `uint256` },
                    { name: `validAfter`, type: `uint256` },
                    { name: `validBefore`, type: `uint256` },
                    { name: `nonce`, type: `bytes32` },
                ],
            },
            primaryType: `TransferWithAuthorization`,
            message: authorization,
        });
    });

    it(`relays a signed authorization from the platform's relayer account to the USDC contract on CDP's network name`, async () => {
        const custody = cdpCustody(cdpConfig(cdp.url, keys));
        const authorization = { from: ADDRESS, to: PAY_TO, value: `3000000`, validAfter: `1`, validBefore: `2`, nonce: `0x${`f3`.repeat(32)}` };
        const signature = `0x${`12`.repeat(32)}${`34`.repeat(32)}1b`;
        expect(await custody.submitAuthorization?.(BASE, authorization, signature, `pay-2`)).toBe(`0x${`ef`.repeat(32)}`);
        const send = cdp.seen.at(-1);
        expect(send).toMatchObject({ method: `POST`, path: `/platform/v2/evm/accounts/${RELAYER}/send/transaction`, walletAuth: true });
        expect(send?.body).toEqual({ network: `base`, transaction: eip1559Transaction(8453, BASE.asset, transferWithAuthorizationData(authorization, signature)) });
        // The relayer is found once a process.
        await custody.submitAuthorization?.(BASE, authorization, signature, `pay-3`);
        expect(cdp.seen.filter((call) => call.path.includes(`by-name/intentic-relayer`))).toHaveLength(1);
    });

    it(`makes a Solana network's wallet a CDP Solana account under the Solana policy, apart from the EVM one`, async () => {
        const custody = cdpCustody(cdpConfig(cdp.url, keys, { accountPolicyId: `evm-policy`, solanaAccountPolicyId: `solana-policy` }));
        const name = cdpAccountName(`user-1:${DEVNET}`);
        expect(await custody.wallet(`user-1:${DEVNET}`, DEVNET)).toEqual({ id: SOLANA, address: SOLANA });
        expect(cdp.seen.map((call) => `${call.method} ${call.path}`)).toEqual([`GET /platform/v2/solana/accounts/by-name/${name}`, `POST /platform/v2/solana/accounts`]);
        expect(cdp.seen[1]).toMatchObject({
            body: { name, accountPolicy: `solana-policy` },
            walletAuth: true,
            idempotencyKey: idempotencyKeyOf(`solana-account:${name}:solana-policy`),
        });
        expect(idempotencyKeyOf(`solana-account:${name}:solana-policy`)).not.toBe(idempotencyKeyOf(`account:${name}:solana-policy`));
    });

    it(`finds or makes the platform's Solana relayer by its name, under no member's policy, once a process`, async () => {
        const custody = cdpCustody(cdpConfig(cdp.url, keys, { solanaAccountPolicyId: `solana-policy` }));
        expect(await custody.solanaFeePayer?.()).toBe(SOLANA);
        expect(cdp.seen.map((call) => `${call.method} ${call.path}`)).toEqual([
            `GET /platform/v2/solana/accounts/by-name/intentic-solana-relayer`,
            `POST /platform/v2/solana/accounts`,
        ]);
        expect(cdp.seen[1]).toMatchObject({ body: { name: `intentic-solana-relayer` }, idempotencyKey: idempotencyKeyOf(`solana-account:intentic-solana-relayer:`) });
        await custody.solanaFeePayer?.();
        expect(cdp.seen).toHaveLength(2);
    });

    it(`signs a Solana transaction as it is, on CDP's cluster name, keyed by the payment`, async () => {
        const custody = cdpCustody(cdpConfig(cdp.url, keys));
        expect(await custody.signSolanaTransaction?.(SOLANA, DEVNET, `AQID`, `pay-9`)).toBe(`signed:AQID`);
        expect(cdp.seen.at(-1)).toMatchObject({
            method: `POST`,
            path: `/platform/v2/solana/accounts/${SOLANA}/sign/transaction`,
            body: { transaction: `AQID`, network: `solana-devnet` },
            walletAuth: true,
            idempotencyKey: idempotencyKeyOf(`solana-sign:pay-9`),
        });
        await expect(custody.signSolanaTransaction?.(ADDRESS, DEVNET, `AQID`)).rejects.toThrow(`by its address`);
        await expect(custody.signSolanaTransaction?.(SOLANA, BASE.network, `AQID`)).rejects.toThrow(`on Solana mainnet or devnet`);
    });

    it(`opens an onramp session for the address, buying USDC on Base`, async () => {
        expect(await cdpOnrampUrl(cdpConfig(cdp.url, keys), ADDRESS)).toBe(`https://pay.coinbase.com/buy?sessionToken=tok`);
        expect(cdp.seen.at(-1)).toMatchObject({
            path: `/platform/v2/onramp/sessions`,
            walletAuth: false,
            body: { destinationAddress: ADDRESS, purchaseCurrency: `USDC`, destinationNetwork: `base` },
        });
    });
});

describe(`CDP accounts`, () => {
    it(`reads the account again when a racing create took the name (409)`, async () => {
        const keys = credentials(`ed25519`);
        const cdp = fakeCdp(keys, `organizations/o/apiKeys/k`, { raced: true });
        try {
            expect(await cdpCustody(cdpConfig(cdp.url, keys)).wallet(`user-1:eip155:8453`, `eip155:8453`)).toEqual({ id: ADDRESS, address: ADDRESS });
            expect(cdp.seen.map((call) => call.method)).toEqual([`GET`, `POST`, `GET`]);
        } finally {
            cdp.stop();
        }
    });

    it(`attaches the configured account policy on create, and to an account found without it`, async () => {
        const keys = credentials(`ed25519`);
        const name = cdpAccountName(`user-1:eip155:8453`);
        const none: string[] = [];
        const accounts = new Map([[name, { address: ADDRESS, policies: none }]]);
        const cdp = fakeCdp(keys, `organizations/o/apiKeys/k`, { accounts });
        try {
            const custody = cdpCustody(cdpConfig(cdp.url, keys, { accountPolicyId: `0b1c5e1e-a2d5-4b6e-9f1e-2d5a3c4b5a6f` }));
            await custody.wallet(`user-1:eip155:8453`, `eip155:8453`);
            expect(cdp.seen.at(-1)).toMatchObject({ method: `PUT`, path: `/platform/v2/evm/accounts/${ADDRESS}`, body: { accountPolicy: `0b1c5e1e-a2d5-4b6e-9f1e-2d5a3c4b5a6f` } });
            await custody.wallet(`user-2:eip155:8453`, `eip155:8453`);
            expect(cdp.seen.at(-1)).toMatchObject({ method: `POST`, body: { name: cdpAccountName(`user-2:eip155:8453`), accountPolicy: `0b1c5e1e-a2d5-4b6e-9f1e-2d5a3c4b5a6f` } });
        } finally {
            cdp.stop();
        }
    });

    it(`says CDP's own refusal`, async () => {
        const keys = credentials(`ed25519`);
        const cdp = fakeCdp(keys, `organizations/o/apiKeys/k`);
        try {
            await expect(cdpCustody(cdpConfig(cdp.url, keys)).signTypedData(`not-an-address`, transferTypedData(BASE, { name: `USD Coin`, version: `2` }, {
                from: ADDRESS, to: PAY_TO, value: `1`, validAfter: `1`, validBefore: `2`, nonce: `0x${`f3`.repeat(32)}`,
            }))).rejects.toThrow(`named by its address`);
        } finally {
            cdp.stop();
        }
    });

    it(`has no relayer when CDP_RELAYER_NAME is empty, which refuses withdrawals upstream`, () => {
        const keys = credentials(`ed25519`);
        expect(cdpCustody(cdpConfig(`http://127.0.0.1:1`, keys, { relayerName: `` })).submitAuthorization).toBeUndefined();
    });

    it(`switches Solana's relayer apart from Base's: CDP_SOLANA_RELAYER_NAME empty refuses Solana withdrawals only`, () => {
        const keys = credentials(`ed25519`);
        const solanaOff = cdpCustody(cdpConfig(`http://127.0.0.1:1`, keys, { solanaRelayerName: `` }));
        expect(solanaOff.solanaFeePayer).toBeUndefined();
        expect(solanaOff.submitAuthorization).toBeInstanceOf(Function);
        const baseOff = cdpCustody(cdpConfig(`http://127.0.0.1:1`, keys, { relayerName: `` }));
        expect(baseOff.solanaFeePayer).toBeInstanceOf(Function);
        expect(baseOff.submitAuthorization).toBeUndefined();
    });
});

describe(`the encodings the relay sends`, () => {
    it(`encodes RLP as the yellow paper's examples do`, () => {
        expect(rlp(Buffer.from(`dog`)).toString(`hex`)).toBe(`83646f67`);
        expect(rlp([Buffer.from(`cat`), Buffer.from(`dog`)]).toString(`hex`)).toBe(`c88363617483646f67`);
        expect(rlp(Buffer.alloc(0)).toString(`hex`)).toBe(`80`);
        expect(rlp([]).toString(`hex`)).toBe(`c0`);
        expect(rlp(Buffer.from([0x0f])).toString(`hex`)).toBe(`0f`);
        expect(rlp(Buffer.from([0x04, 0x00])).toString(`hex`)).toBe(`820400`);
        const lorem = Buffer.from(`Lorem ipsum dolor sit amet, consectetur adipisicing elit`);
        expect(rlp(lorem).toString(`hex`)).toBe(`b838${lorem.toString(`hex`)}`);
    });

    it(`calls transferWithAuthorization(from,to,value,validAfter,validBefore,nonce,v,r,s), v as 27 or 28`, () => {
        const data = transferWithAuthorizationData(
            { from: ADDRESS, to: PAY_TO, value: `3000000`, validAfter: `0`, validBefore: `1755604800`, nonce: `0x${`f3`.repeat(32)}` },
            `0x${`12`.repeat(32)}${`34`.repeat(32)}00`,
        );
        const words = data.slice(10).match(/.{64}/g) ?? [];
        expect(data.slice(0, 10)).toBe(`0xe3ee160e`);
        expect(words).toHaveLength(9);
        expect(words[0]).toBe(ADDRESS.slice(2).toLowerCase().padStart(64, `0`));
        expect(BigInt(`0x${words[2]}`)).toBe(3_000_000n);
        expect(BigInt(`0x${words[4]}`)).toBe(1_755_604_800n);
        expect(BigInt(`0x${words[6]}`)).toBe(27n);
        expect(words[7]).toBe(`12`.repeat(32));
        expect(words[8]).toBe(`34`.repeat(32));
    });

    it(`leaves nonce, fees and gas empty in the EIP-1559 transaction for CDP to fill`, () => {
        const data = `0x${`ab`.repeat(292)}`;
        expect(eip1559Transaction(8453, BASE.asset, data)).toBe(
            `0x02f90145822105808080809${`4`}${BASE.asset.slice(2).toLowerCase()}80b90124${`ab`.repeat(292)}c0`,
        );
    });

    it(`derives a UUID v4 idempotency key per act, the same for a retry`, () => {
        expect(idempotencyKeyOf(`sign:pay-1`)).toMatch(UUID_V4);
        expect(idempotencyKeyOf(`sign:pay-1`)).toBe(idempotencyKeyOf(`sign:pay-1`));
        expect(idempotencyKeyOf(`sign:pay-2`)).not.toBe(idempotencyKeyOf(`sign:pay-1`));
    });

    it(`hashes a body with its keys sorted at every depth, arrays in order`, () => {
        expect(JSON.stringify(sortedJson({ b: 1, a: { d: [{ z: 1, y: 2 }], c: null } }))).toBe(`{"a":{"c":null,"d":[{"y":2,"z":1}]},"b":1}`);
        expect(requestHash({ b: 1, a: 2 })).toBe(createHash(`sha256`).update(`{"a":2,"b":1}`).digest(`hex`));
    });
});
