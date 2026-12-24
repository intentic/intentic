import { mintConnectToken, mintSetupCode } from "./mint-sandbox.js";

// Both travel as argv (`ic sandbox connect <code>`), and base64url's `-` once put one setup code in 64 in front of an
// argument parser as a flag, mid-install. Seen downstream that is a flake; asserted on the generator it is a fact.
const SAMPLE = 4_000;

it.each([
    { name: `mintSetupCode`, mint: mintSetupCode, length: 11 },
    { name: `mintConnectToken`, mint: mintConnectToken, length: 22 },
])(`$name draws distinct secrets on the whole base62 alphabet, which no argument parser can read as a flag`, ({ mint, length }) => {
    const minted = Array.from({ length: SAMPLE }, () => mint());
    expect(minted.every((secret) => /^[0-9A-Za-z]+$/.test(secret) && secret.length === length)).toBe(true);
    expect(new Set(minted.join(``)).size).toBe(62);
    expect(new Set(minted).size).toBe(SAMPLE);
});
