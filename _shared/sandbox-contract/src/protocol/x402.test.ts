import { keccak_256 } from "@noble/hashes/sha3.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import {
    AUTHORIZATION_STATE_SELECTOR,
    atomicToUsd,
    authorizationStateCallData,
    BALANCE_OF_SELECTOR,
    normalizeUsd,
    readAuthorizationUsed,
    readUsdcBalance,
    USDC_NETWORKS,
    usdcNetworkOf,
    usdToAtomic,
} from "./x402.js";

it("converts USD and atomic units without floats, in both directions", () => {
    expect(usdToAtomic("1.00")).toBe(1_000_000n);
    expect(usdToAtomic("0.1")).toBe(100_000n);
    expect(usdToAtomic("0.000001")).toBe(1n);
    // The classic float trap: 0.1 + 0.2 in binary floating point is not 0.3, and money must not care.
    expect(usdToAtomic("0.1") + usdToAtomic("0.2")).toBe(usdToAtomic("0.3"));
    expect(atomicToUsd(1_000_000n)).toBe("1.00");
    expect(atomicToUsd(100_000n)).toBe("0.10");
    expect(atomicToUsd(1n)).toBe("0.000001");
});

it("reads a bare whole or fraction, cuts past the sixth decimal, and writes zero as cents", () => {
    expect(usdToAtomic("5")).toBe(5_000_000n);
    expect(usdToAtomic(".5")).toBe(500_000n);
    expect(usdToAtomic("0.0000019")).toBe(1n);
    expect(atomicToUsd(0n)).toBe("0.00");
    expect(atomicToUsd(12_345_670n)).toBe("12.34567");
});

it("knows USDC on Base and Base Sepolia by CAIP-2 id, and nothing else", () => {
    expect(USDC_NETWORKS.map(({ network, chainId, asset }) => [network, chainId, asset])).toEqual([
        ["eip155:8453", 8453, "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"],
        ["eip155:84532", 84532, "0x036CbD53842c5426634e7929541eC2318f3dCF7e"],
    ]);
    expect(usdcNetworkOf("eip155:84532")?.v1Network).toBe("base-sepolia");
    expect(usdcNetworkOf("base")).toBeUndefined();
});

it("names the USDC read functions by their real selectors", () => {
    const selector = (signature: string) => `0x${bytesToHex(keccak_256(utf8ToBytes(signature))).slice(0, 8)}`;
    expect(AUTHORIZATION_STATE_SELECTOR).toBe(selector("authorizationState(address,bytes32)"));
    expect(BALANCE_OF_SELECTOR).toBe(selector("balanceOf(address)"));
});

it("asks the token contract whether a nonce is spent, and reads a balance", async () => {
    const base = usdcNetworkOf("eip155:84532");
    if (base === undefined) {
        throw new Error("Base Sepolia is listed");
    }
    const from = "0x1111111111111111111111111111111111111111";
    const nonce = `0x${"ab".repeat(32)}`;
    const calls: unknown[] = [];
    const answering = (result: string): typeof fetch =>
        Object.assign(
            async (_url: string | URL | Request, init?: RequestInit) => {
                calls.push(JSON.parse(String(init?.body)));
                return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
            },
            { preconnect: () => undefined },
        );
    expect(await readAuthorizationUsed(base, from, nonce, answering(`0x${"0".repeat(63)}1`))).toBe(true);
    expect(await readAuthorizationUsed(base, from, nonce, answering(`0x${"0".repeat(64)}`))).toBe(false);
    expect(calls[0]).toMatchObject({
        method: "eth_call",
        params: [{ to: base.asset, data: authorizationStateCallData(from, nonce) }, "latest"],
    });
    expect(authorizationStateCallData(from, nonce)).toBe(`0xe94a0102${"0".repeat(24)}${"1".repeat(40)}${"ab".repeat(32)}`);
    expect(await readUsdcBalance(base, from, answering("0x0f4240"))).toBe(1_000_000n);
    await expect(readUsdcBalance(base, from, answering("nope"))).rejects.toThrow("no result");
});

it("spells a USD amount one way", () => {
    expect(normalizeUsd("1.5")).toBe("1.50");
    expect(normalizeUsd("01.500000")).toBe("1.50");
    expect(normalizeUsd("0.000001")).toBe("0.000001");
});
