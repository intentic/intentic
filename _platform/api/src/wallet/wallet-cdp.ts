import { createHash } from "node:crypto";
import { SOLANA_USDC_NETWORKS, type UsdcNetwork } from "@intentic/sandbox-contract/x402";
import { z } from "zod";
import type { Config } from "../config.js";
import { cdpSigner, idempotencyKeyOf, type JsonValue } from "./wallet-cdp-auth.js";
import type { CustodyGateway, TransferAuthorization, TypedData } from "./wallet-custody.js";

/* COINBASE CDP SERVER WALLET V2 AS THE CUSTODY PROVIDER (2026-12-21). Each member's wallet on a network is one CDP EVM
 * account (an EOA whose key CDP holds), found or made by a name derived from the platform's per-member reference; the
 * platform keeps its address as `providerWalletId`, the handle every CDP account call takes. Paths, bodies and answers
 * follow the cdp-sdk's openapi.yaml (server https://api.cdp.coinbase.com/platform):
 *
 *   GET  /v2/evm/accounts/by-name/{name}            200 EvmAccount | 404 not_found
 *   POST /v2/evm/accounts {name, accountPolicy?}    201 EvmAccount | 409 already_exists (a race: read it again)
 *   PUT  /v2/evm/accounts/{address} {accountPolicy} attaches CDP_ACCOUNT_POLICY_ID to an account made before it was set
 *   POST /v2/evm/accounts/{address}/sign/typed-data {domain, types (with EIP712Domain), primaryType, message} → {signature}
 *   POST /v2/evm/accounts/{address}/send/transaction {network, transaction: RLP EIP-1559 hex} → {transactionHash}
 *   POST /v2/onramp/sessions {destinationAddress, purchaseCurrency, destinationNetwork} → {session: {onrampUrl}}
 *
 * (2026-12-21) A member's wallet on a Solana network is a CDP Solana account, found or made the same way under the same
 * kind of name (`CDP_SOLANA_ACCOUNT_POLICY_ID` its policy), with its base58 address as `providerWalletId`:
 *
 *   GET  /v2/solana/accounts/by-name/{name}             200 SolanaAccount | 404 not_found
 *   POST /v2/solana/accounts {name, accountPolicy?}     201 SolanaAccount | 409 already_exists
 *   PUT  /v2/solana/accounts/{address} {accountPolicy}
 *   POST /v2/solana/accounts/{address}/sign/transaction {transaction: base64, network: "solana"|"solana-devnet"}
 *                                                       → {signedTransaction: base64}; "the API will not validate the
 *                                                       transaction", so the platform has (wallet-svm.ts)
 *
 * Every POST/PUT that can be retried carries X-Idempotency-Key, a UUID v4 derived from the act (wallet-cdp-auth.ts).
 *
 * MOVING MONEY OUT costs gas, and a member's account holds only USDC. The member's account signs an EIP-3009
 * transferWithAuthorization (the same typed data an x402 payment is), and the platform's own relayer account (CDP_RELAYER
 * _NAME, holding ETH) submits it to the USDC contract: the relayer can only carry out what the member's signature says,
 * the member's account never needs ETH, and CDP fills the relayer's nonce, gas and fees. CDP's paymaster sponsors gas
 * only for smart accounts (an EIP-7702 upgrade of every member EOA and an opened `signEvmHash`), and its x402
 * facilitator settles authorizations for x402 payments, not withdrawals, so neither is used.
 *
 * (2026-12-21) On Solana the platform's Solana relayer (CDP_SOLANA_RELAYER_NAME, holding SOL) is a withdrawal's fee
 * payer: the platform builds the transaction, the member's account and the relayer each sign it through
 * sign/transaction, and the platform sends it through its own RPC (wallet-withdraw.ts). CDP's
 *   POST /v2/solana/accounts/send/transaction {network, transaction} → {transactionSignature}
 * is not used: it signs and sends in one, managing "recent blockhash management and fee estimation" itself, so the
 * message sent may not be the one approved and recorded, and a member's account policy refuses sendSolTransaction. */

const HEX_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

// CDP's names for the Solana clusters its accounts sign for, which are x402 v1's ("solana", "solana-devnet").
const CDP_SOLANA_NETWORKS = new Map(SOLANA_USDC_NETWORKS.map(({ network, v1Network }) => [network, v1Network]));

// CDP's network names for the chains this platform signs on.
const CDP_NETWORKS = new Map([
    [`eip155:8453`, `base`],
    [`eip155:84532`, `base-sepolia`],
]);

const cdpNetworkOf = (network: string): string => {
    const name = CDP_NETWORKS.get(network);
    if (name === undefined) {
        throw new Error(`CDP relays on Base and Base Sepolia only, not on ${network}`);
    }
    return name;
};

// A CDP account name: 2 to 36 letters, digits and inner hyphens, unique in the CDP project. The platform's reference
// ("<user id>:<network>") is longer and has colons, so the name is a hash of it: "w-" and 34 hex digits (136 bits).
export const cdpAccountName = (reference: string): string => `w-${createHash(`sha256`).update(reference).digest(`hex`).slice(0, 34)}`;

const EvmAccountSchema = z.object({ address: z.string().regex(HEX_ADDRESS), policies: z.array(z.string()).optional() });
const SolanaAccountSchema = z.object({ address: z.string().regex(SOLANA_ADDRESS), policies: z.array(z.string()).optional() });
// What either family answers for an account: its address and the policies on it.
type CdpAccount = z.infer<typeof EvmAccountSchema>;
const SignedSolanaSchema = z.object({ signedTransaction: z.string().min(1) });

// The two account families CDP keeps apart: their path and the address each answers.
const ACCOUNT_KINDS = {
    evm: { path: `/v2/evm/accounts`, schema: EvmAccountSchema },
    solana: { path: `/v2/solana/accounts`, schema: SolanaAccountSchema },
} as const;
const SignatureSchema = z.object({ signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/) });
const TransactionSchema = z.object({ transactionHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/) });
const OnrampSchema = z.object({ session: z.object({ onrampUrl: z.url() }) });
const CdpErrorSchema = z.object({ errorType: z.string().optional(), errorMessage: z.string().optional() });

interface CdpAnswer {
    readonly status: number;
    readonly text: string;
}

class CdpRefused extends Error {
    constructor(
        readonly status: number,
        text: string,
    ) {
        let said = text.slice(0, 300);
        try {
            const parsed = CdpErrorSchema.safeParse(JSON.parse(text));
            if (parsed.success && parsed.data.errorMessage !== undefined) {
                said = `${parsed.data.errorType ?? `error`}: ${parsed.data.errorMessage}`;
            }
        } catch {
            // allow(silent-catch): a body that is not JSON is quoted as it came, bounded
        }
        super(`Coinbase CDP refused (${status}): ${said}`);
        this.name = `CdpRefused`;
    }
}

// The answer read against what this call needs; a body that is not that is one sentence naming what was missing.
const parsedAnswer = <T>(schema: z.ZodType<T>, answer: CdpAnswer, what: string): T => {
    let parsed: z.ZodSafeParseResult<T>;
    try {
        parsed = schema.safeParse(JSON.parse(answer.text));
    } catch {
        throw new Error(`Coinbase CDP's answer was not JSON`);
    }
    if (!parsed.success) {
        throw new Error(`Coinbase CDP returned no usable ${what}`);
    }
    return parsed.data;
};

export interface CdpClient {
    // One call to CDP's API, signed; answers every status, for the caller to read.
    readonly request: (method: `GET` | `POST` | `PUT`, path: string, body?: JsonValue, idempotencyKey?: string) => Promise<CdpAnswer>;
}

const cdpClient = (config: Config, fetchFn: typeof fetch = fetch, now: () => Date = () => new Date()): CdpClient => {
    const signer = cdpSigner(config.cdp, now);
    return {
        request: async (method, path, body, idempotencyKey) => {
            const url = new URL(`/platform${path}`, config.cdp.url);
            const headers = signer.headers({ method, url, body });
            headers.set(`accept`, `application/json`);
            if (body !== undefined) {
                headers.set(`content-type`, `application/json`);
            }
            if (idempotencyKey !== undefined) {
                headers.set(`x-idempotency-key`, idempotencyKey);
            }
            const response = await fetchFn(url, {
                method,
                headers,
                body: body === undefined ? undefined : JSON.stringify(body),
                signal: AbortSignal.timeout(20_000),
            });
            return { status: response.status, text: await response.text() };
        },
    };
};

const ok = (answer: CdpAnswer): CdpAnswer => {
    if (answer.status < 200 || answer.status >= 300) {
        throw new CdpRefused(answer.status, answer.text);
    }
    return answer;
};

// The account by this name, made when there is none (the SDK's getOrCreateAccount: read, create on 404, read again on a
// 409 from a racing create), and given the configured account policy when it lacks it.
const accountNamed = async (client: CdpClient, name: string, policyId: string, kind: keyof typeof ACCOUNT_KINDS = `evm`): Promise<CdpAccount> => {
    const { path, schema } = ACCOUNT_KINDS[kind];
    const read = async (): Promise<CdpAnswer> => client.request(`GET`, `${path}/by-name/${encodeURIComponent(name)}`);
    let answer = await read();
    if (answer.status === 404) {
        const body: JsonValue = policyId === `` ? { name } : { name, accountPolicy: policyId };
        // An EVM account's key stays as it was; a Solana one's is told apart, so the two can never share one.
        const act = kind === `evm` ? `account:${name}:${policyId}` : `${kind}-account:${name}:${policyId}`;
        answer = await client.request(`POST`, path, body, idempotencyKeyOf(act));
        if (answer.status === 409) {
            answer = await read();
        }
    }
    const account = parsedAnswer(schema, ok(answer), `account`);
    if (policyId !== `` && !(account.policies ?? []).includes(policyId)) {
        const act = kind === `evm` ? `policy:${name}:${policyId}` : `${kind}-policy:${name}:${policyId}`;
        ok(await client.request(`PUT`, `${path}/${account.address}`, { accountPolicy: policyId }, idempotencyKeyOf(act)));
    }
    return account;
};

// What CDP's sign/typed-data takes: the message's own types with the domain's spelled out, as the SDK always sends them.
const typedDataBody = (typedData: TypedData) => ({
    domain: { ...typedData.domain },
    types: {
        EIP712Domain: [
            { name: `name`, type: `string` },
            { name: `version`, type: `string` },
            { name: `chainId`, type: `uint256` },
            { name: `verifyingContract`, type: `address` },
        ],
        TransferWithAuthorization: typedData.types.TransferWithAuthorization.map((field) => ({ name: field.name, type: field.type })),
    },
    primaryType: typedData.primaryType,
    message: { ...typedData.message },
});

/* THE RELAYED CALL: USDC's transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter,
 * uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s), selector 0xe3ee160e (keccak-256 of that signature;
 * FiatTokenV2). Nine static words after the selector. */
const TRANSFER_WITH_AUTHORIZATION_SELECTOR = `e3ee160e`;

const word = (hex: string): string => hex.replace(/^0x/, ``).toLowerCase().padStart(64, `0`);
const uintWord = (decimal: string | number | bigint): string => BigInt(decimal).toString(16).padStart(64, `0`);

export const transferWithAuthorizationData = (authorization: TransferAuthorization, signature: string): string => {
    const bytes = signature.replace(/^0x/, ``);
    if (!/^[0-9a-fA-F]{130}$/.test(bytes)) {
        throw new Error(`a transferWithAuthorization needs a 65-byte signature`);
    }
    const v = Number.parseInt(bytes.slice(128, 130), 16);
    return `0x${TRANSFER_WITH_AUTHORIZATION_SELECTOR}${[
        word(authorization.from),
        word(authorization.to),
        uintWord(authorization.value),
        uintWord(authorization.validAfter),
        uintWord(authorization.validBefore),
        word(authorization.nonce),
        uintWord(v < 27 ? v + 27 : v),
        bytes.slice(0, 64).toLowerCase(),
        bytes.slice(64, 128).toLowerCase(),
    ].join(``)}`;
};

/* RLP (Ethereum's yellow paper, appendix B), enough of it for one EIP-1559 transaction: byte strings and lists. */
const lengthPrefix = (length: number, short: number, long: number): Buffer => {
    if (length <= 55) {
        return Buffer.from([short + length]);
    }
    const size = Buffer.from(length.toString(16).padStart(length.toString(16).length + (length.toString(16).length % 2), `0`), `hex`);
    return Buffer.concat([Buffer.from([long + size.length]), size]);
};
type RlpItem = Buffer | readonly RlpItem[];
export const rlp = (item: RlpItem): Buffer => {
    if (Buffer.isBuffer(item)) {
        return item.length === 1 && (item[0] ?? 0) < 0x80 ? item : Buffer.concat([lengthPrefix(item.length, 0x80, 0xb7), item]);
    }
    const payload = Buffer.concat(item.map(rlp));
    return Buffer.concat([lengthPrefix(payload.length, 0xc0, 0xf7), payload]);
};
const rlpUint = (value: number | bigint): Buffer => {
    const hex = BigInt(value).toString(16);
    return value === 0 || value === 0n ? Buffer.alloc(0) : Buffer.from(hex.padStart(hex.length + (hex.length % 2), `0`), `hex`);
};
const hexBytes = (hex: string): Buffer => Buffer.from(hex.replace(/^0x/, ``), `hex`);

// An unsigned EIP-1559 transaction (type 2) calling `to` with `data`: 0x02 ‖ rlp([chainId, nonce, maxPriorityFeePerGas,
// maxFeePerGas, gasLimit, to, value, data, accessList]). Nonce, fees and gas are left empty for CDP to assign and
// estimate, as the SDK does; CDP ignores the chain id for the `network` the request names.
export const eip1559Transaction = (chainId: number, to: string, data: string): string =>
    `0x02${rlp([rlpUint(chainId), Buffer.alloc(0), Buffer.alloc(0), Buffer.alloc(0), Buffer.alloc(0), hexBytes(to), Buffer.alloc(0), hexBytes(data), []]).toString(`hex`)}`;

export const cdpCustody = (config: Config, fetchFn: typeof fetch = fetch): CustodyGateway => {
    const client = cdpClient(config, fetchFn);
    // A relayer's address, found once per process; a failed lookup is tried again at the next withdrawal.
    const foundOnce = (name: string, kind: keyof typeof ACCOUNT_KINDS): (() => Promise<CdpAccount>) => {
        let relayer: Promise<CdpAccount> | undefined;
        return () => {
            if (relayer === undefined) {
                const pending = accountNamed(client, name, ``, kind);
                relayer = pending;
                void pending.catch(() => {
                    relayer = undefined;
                });
                return pending;
            }
            return relayer;
        };
    };
    const relayerAccount = foundOnce(config.cdp.relayerName, `evm`);
    const solanaRelayerAccount = foundOnce(config.cdp.solanaRelayerName, `solana`);
    const gateway: CustodyGateway = {
        provider: `cdp`,
        wallet: async (reference, network) => {
            const account = CDP_SOLANA_NETWORKS.has(network)
                ? await accountNamed(client, cdpAccountName(reference), config.cdp.solanaAccountPolicyId, `solana`)
                : await accountNamed(client, cdpAccountName(reference), config.cdp.accountPolicyId);
            return { id: account.address, address: account.address };
        },
        signSolanaTransaction: async (walletId, network, transaction, idempotencyKey) => {
            const cluster = CDP_SOLANA_NETWORKS.get(network);
            if (cluster === undefined || !SOLANA_ADDRESS.test(walletId)) {
                throw new Error(`a CDP Solana account signs on Solana mainnet or devnet, by its address; not ${walletId} on ${network}`);
            }
            const answer = await client.request(
                `POST`,
                `/v2/solana/accounts/${walletId}/sign/transaction`,
                { transaction, network: cluster },
                idempotencyKey === undefined ? undefined : idempotencyKeyOf(`solana-sign:${idempotencyKey}`),
            );
            return parsedAnswer(SignedSolanaSchema, ok(answer), `signed transaction`).signedTransaction;
        },
        signTypedData: async (walletId, typedData, idempotencyKey) => {
            if (!HEX_ADDRESS.test(walletId)) {
                throw new Error(`a CDP wallet is named by its address, and ${walletId} is none`);
            }
            const answer = await client.request(
                `POST`,
                `/v2/evm/accounts/${walletId}/sign/typed-data`,
                typedDataBody(typedData),
                idempotencyKey === undefined ? undefined : idempotencyKeyOf(`sign:${idempotencyKey}`),
            );
            return parsedAnswer(SignatureSchema, ok(answer), `signature`).signature;
        },
    };
    // (2026-12-21) The Solana relayer pays a Solana withdrawal's fee by signing it as its fee payer, through the same
    // sign/transaction call a member's account signs with (wallet-withdraw.ts).
    const paying: CustodyGateway =
        config.cdp.solanaRelayerName === `` ? gateway : { ...gateway, solanaFeePayer: async () => (await solanaRelayerAccount()).address };
    if (config.cdp.relayerName === ``) {
        return paying;
    }
    return {
        ...paying,
        submitAuthorization: async (network: UsdcNetwork, authorization, signature, idempotencyKey) => {
            const from = await relayerAccount();
            const transaction = eip1559Transaction(network.chainId, network.asset, transferWithAuthorizationData(authorization, signature));
            const answer = await client.request(
                `POST`,
                `/v2/evm/accounts/${from.address}/send/transaction`,
                { network: cdpNetworkOf(network.network), transaction },
                idempotencyKeyOf(`relay:${idempotencyKey}`),
            );
            return parsedAnswer(TransactionSchema, ok(answer), `transaction hash`).transactionHash;
        },
    };
};

// A Coinbase Onramp page buying USDC on Base into `address`: a one-use session CDP mints for this platform's API key
// (docs.cdp.coinbase.com onramp, "session token" required on every onramp URL since 2025).
export const cdpOnrampUrl = async (config: Config, address: string, fetchFn: typeof fetch = fetch): Promise<string> => {
    const answer = await cdpClient(config, fetchFn).request(`POST`, `/v2/onramp/sessions`, {
        destinationAddress: address,
        purchaseCurrency: `USDC`,
        destinationNetwork: `base`,
    });
    return parsedAnswer(OnrampSchema, ok(answer), `onramp session`).session.onrampUrl;
};
