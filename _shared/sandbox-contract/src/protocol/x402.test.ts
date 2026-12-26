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
    usdcNetworkOf,
    usdToAtomic,
} from "./x402.js";

it.each<[string, bigint, string]>([
    ["1.00", 1_000_000n, "1.00"],
    ["0.1", 100_000n, "0.10"],
    ["5", 5_000_000n, "5.00"],
    [".5", 500_000n, "0.50"],
    ["01.500000", 1_500_000n, "1.50"],
    ["12.345670", 12_345_670n, "12.34567"],
    ["0.000001", 1n, "0.000001"],
    // Cut past the sixth decimal, never rounded up.
    ["0.0000019", 1n, "0.000001"],
    ["0", 0n, "0.00"],
])("reads $%s as %p atomic units, spelled back as %s", (usd, atomic, spelled) => {
    expect(usdToAtomic(usd)).toBe(atomic);
    expect(atomicToUsd(atomic)).toBe(spelled);
    expect(normalizeUsd(usd)).toBe(spelled);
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
