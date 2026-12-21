import { credentialFieldOf, mppChallengesOf, mppCredential, mppProblemOf, parseAuthChallenges, parseMppReceipt, usdcEvmNonce } from "./payment-auth.js";

/* The `Payment` scheme's wire, driven with the strings its own drafts print: https://paymentauth.org/draft-httpauth-payment-01.html
 * (Appendix B.1) and https://paymentauth.org/draft-usdc-charge-00.html (Appendix A.1). */

// draft-httpauth-payment-01 Appendix B.1, the one-time charge, as one header line.
const B1 = {
    header:
        'Payment id="qB3wErTyU7iOpAsD9fGhJk", realm="api.example.com", method="invoice", intent="charge", expires="2025-01-15T12:05:00Z", ' +
        'request="eyJhbW91bnQiOiIxMDAwIiwiY3VycmVuY3kiOiJ1c2QiLCJpbnZvaWNlIjoiaW52XzEyMzQ1In0"',
    credential:
        "Payment eyJjaGFsbGVuZ2UiOnsiZXhwaXJlcyI6IjIwMjUtMDEtMTVUMTI6MDU6MDBaIiwiaWQiOiJxQjN3RXJUeVU3aU9wQXNEOWZHaEprIiwiaW50ZW50IjoiY2hhcmdlIiwibWV0aG9kIjoiaW52b2ljZSIsInJlYWxtIjoiYXBpLmV4YW1wbGUuY29tIiwicmVxdWVzdCI6ImV5SmhiVzkxYm5RaU9pSXhNREF3SWl3aVkzVnljbVZ1WTNraU9pSjFjMlFpTENKcGJuWnZhV05sSWpvaWFXNTJYekV5TXpRMUluMCJ9LCJwYXlsb2FkIjp7InByZWltYWdlIjoiMHhhYmMxMjMuLi4ifX0",
    receipt: "eyJzdGF0dXMiOiJzdWNjZXNzIiwibWV0aG9kIjoiaW52b2ljZSIsInRpbWVzdGFtcCI6IjIwMjUtMDEtMTVUMTI6MDA6MDBaIiwicmVmZXJlbmNlIjoiaW52XzEyMzQ1In0",
};

it("lists every challenge of a WWW-Authenticate value, Payment or not, with quoted commas and escapes intact", () => {
    const value = `Bearer realm="api", error="invalid_token", Payment id="a,b", realm="api.example.com", method="usdc", intent="charge", request="e30", description="say \\"hi\\"", Basic dXNlcjpwYXNz==, Payment ID=c, realm=api.example.com, method=solana, intent=charge, request=e30`;
    const challenges = parseAuthChallenges(value);
    expect(challenges.map((challenge) => challenge.scheme)).toEqual(["Bearer", "Payment", "Basic", "Payment"]);
    expect(Object.fromEntries(challenges[1]!.params)).toEqual({ id: "a,b", realm: "api.example.com", method: "usdc", intent: "charge", request: "e30", description: 'say "hi"' });
    // Param names are case-insensitive; a token value needs no quotes.
    expect(challenges[3]!.params.get("id")).toBe("c");
    expect(challenges[3]!.params.get("method")).toBe("solana");
});

it("drops a challenge that repeats a param or never closes a quote, and keeps the ones after it", () => {
    const repeated = parseAuthChallenges(`Payment id="a", id="b", realm="x, y", Payment id="c", realm="r", method="usdc", intent="charge", request="e30"`);
    expect(repeated).toHaveLength(1);
    expect(repeated[0]!.params.get("id")).toBe("c");
    expect(parseAuthChallenges(`Payment id="a, realm=r`)).toEqual([]);
});

it("reads a Payment challenge's params and request, and says why one cannot be answered", () => {
    const [read] = mppChallengesOf(B1.header);
    expect(read).toMatchObject({
        ok: true,
        challenge: { id: "qB3wErTyU7iOpAsD9fGhJk", realm: "api.example.com", method: "invoice", intent: "charge", expires: "2025-01-15T12:05:00Z" },
        request: { amount: "1000", currency: "usd", invoice: "inv_12345" },
    });
    expect(mppChallengesOf(`Payment id="abc", realm="r", method="stripe", intent="charge"`)).toEqual([{ ok: false, method: "stripe", reason: "its challenge has no request" }]);
    expect(mppChallengesOf(`Payment id="abc", realm="r", method="Usdc", intent="charge", request="e30"`)[0]).toMatchObject({ ok: false });
    expect(mppChallengesOf(`Payment id="abc", realm="r", method="usdc", intent="charge", request="WzFd"`)[0]).toMatchObject({ ok: false, reason: "its request is not a base64url JSON object" });
    expect(mppChallengesOf(`Bearer realm="x"`)).toEqual([]);
    expect(mppChallengesOf(null)).toEqual([]);
});

it("encodes a credential exactly as the draft's own example: canonical JSON, base64url, no padding", () => {
    const [read] = mppChallengesOf(B1.header);
    if (read?.ok !== true) {
        throw new Error("expected the example challenge to read");
    }
    expect(mppCredential(read.challenge, { preimage: "0xabc123..." })).toBe(B1.credential);
});

it("echoes every optional param the challenge carried and none it did not", () => {
    const [read] = mppChallengesOf(`${B1.header}, digest="sha-256=:X48E9qOokqqrvdts8nOJRJN3OWDUoyWxBf7kbu9DBPE=:", header="Payment-Authorization", opaque="eyJwaSI6InBpXzEyMyJ9", future="ignored"`);
    if (read?.ok !== true) {
        throw new Error("expected the challenge to read");
    }
    const credential = mppCredential(read.challenge, { type: "transaction", transaction: "AQID" }, "did:pkh:eip155:8453:0x857b06519E91e3A54538791bDbb0E22373e36b66");
    const decoded = JSON.parse(Buffer.from(credential.replace(/^Payment /, ""), "base64url").toString("utf8"));
    expect(decoded).toEqual({
        challenge: {
            id: "qB3wErTyU7iOpAsD9fGhJk",
            realm: "api.example.com",
            method: "invoice",
            intent: "charge",
            request: "eyJhbW91bnQiOiIxMDAwIiwiY3VycmVuY3kiOiJ1c2QiLCJpbnZvaWNlIjoiaW52XzEyMzQ1In0",
            expires: "2025-01-15T12:05:00Z",
            digest: "sha-256=:X48E9qOokqqrvdts8nOJRJN3OWDUoyWxBf7kbu9DBPE=:",
            header: "Payment-Authorization",
            opaque: "eyJwaSI6InBpXzEyMyJ9",
        },
        payload: { type: "transaction", transaction: "AQID" },
        source: "did:pkh:eip155:8453:0x857b06519E91e3A54538791bDbb0E22373e36b66",
    });
    expect(credentialFieldOf(read.challenge)).toBe("Payment-Authorization");
    expect(credentialFieldOf({})).toBe("Authorization");
    expect(credentialFieldOf({ header: "X-Pay" })).toBeUndefined();
});

it("derives the usdc method's EVM nonce as its draft's example does", () => {
    // draft-usdc-charge-00 Appendix A.1: the challenge and request as printed, and the credential's nonce.
    const request =
        "eyJhbW91bnQiOiIxMDAwMDAwIiwiY3VycmVuY3kiOiIweDM2MDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAiLCJkZXNjcmlwdGlvbiI6IkFyYyBUZXN0bmV0IFVTREMgY2hhcmdlIiwiZXh0ZXJuYWxJZCI6Imludm9pY2UtZXZtLTAwMSIsIm1ldGhvZERldGFpbHMiOnsiZXZtIjp7ImNoYWluSWQiOjUwNDIwMDIsImNyZWRlbnRpYWxUeXBlcyI6WyJhdXRob3JpemF0aW9uIl0sImRlY2ltYWxzIjo2fSwidHlwZSI6ImV2bSJ9LCJyZWNpcGllbnQiOiIweGMwNDE5M0M1MGNEMkU2YTFDNzk1OTNlNDYzNjQ0OTZGZTVmY2Q5YjYifQ";
    const [read] = mppChallengesOf(`Payment realm="api.example.com", method="usdc", intent="charge", id="usdc_evm_direct_001", request="${request}", expires="2026-04-01T12:05:00Z"`);
    if (read?.ok !== true) {
        throw new Error("expected the example challenge to read");
    }
    expect(usdcEvmNonce(read.challenge, read.requestBytes)).toBe("0x03e1d1aa38e2c56a0bb12e2d4562082c1c26496553f838064f3e6b4c3db9d2c2");
    // Another challenge id, realm or request is another nonce: one authorization pays one challenge.
    expect(usdcEvmNonce({ ...read.challenge, id: "usdc_evm_direct_002" }, read.requestBytes)).not.toBe(usdcEvmNonce(read.challenge, read.requestBytes));
    expect(usdcEvmNonce({ ...read.challenge, realm: "evil.example.com" }, read.requestBytes)).not.toBe(usdcEvmNonce(read.challenge, read.requestBytes));
});

it("reads a receipt and a refusal's problem", () => {
    expect(parseMppReceipt(B1.receipt)).toEqual({ status: "success", method: "invoice", timestamp: "2025-01-15T12:00:00Z", reference: "inv_12345" });
    expect(parseMppReceipt(`${B1.receipt}==`)).toMatchObject({ status: "success" });
    expect(parseMppReceipt("bm90IGpzb24")).toBeUndefined();
    expect(parseMppReceipt(null)).toBeUndefined();
    expect(mppProblemOf(JSON.stringify({ type: "https://paymentauth.org/problems/verification-failed", title: "Payment Verification Failed", status: 402, detail: "Invalid payment proof." }))).toBe(
        "verification-failed: Invalid payment proof.",
    );
    expect(mppProblemOf("<html>")).toBeUndefined();
});
