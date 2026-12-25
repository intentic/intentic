import { emailIn } from "./vendor-cli-identity.js";

/* Who a sign-in belongs to, read off the token file the CLI wrote. */

const jwt = (claims: object): string => `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;

test.each([
    ["an email the file states outright", { user: { email: "dev@example.com" }, access_token: "opaque" }, "dev@example.com"],
    ["an ID token's claim, wherever the file keeps it", { "https://auth.x.ai::client": [{ key: "opaque", id_token: jwt({ sub: "1", email: "grok@example.com" }) }] }, "grok@example.com"],
    ["a file naming nobody", { access_token: jwt({ sub: "1" }), refresh_token: "a.b.c", email: "not an address" }, undefined],
])("%s", (_title, file, email) => {
    expect(emailIn(file)).toBe(email);
});
