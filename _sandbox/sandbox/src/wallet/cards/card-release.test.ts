import { unstubbed } from "@intentic/testing";
import { type HarnessServersDeps, turnSecretAccess } from "../../agent/run/harness/harness-servers.js";
import { createCardSecrets } from "../../secrets/cards/card-secrets.js";
import { CARD_DETAILS } from "./cards.testing.js";

// Every exit's release (agent/run/harness/harness-servers.ts) reads a card's names first: the merchant's page in the
// conversation the card was made for passes with no other gate asked (the owner approved the purchase), anything else is
// refused before any gate is asked. The host guard and the credential gate are unstubbed: touching them fails the test.

const access = (conversationId: string) => {
    const cardSecrets = createCardSecrets();
    const names = cardSecrets.put({ purchaseId: "a1b2c3d4e5f6", merchantHost: "shop.example", conversationId: "conv-1", expiresAt: Date.now() + 60_000 }, CARD_DETAILS);
    const secrets = turnSecretAccess(unstubbed<HarnessServersDeps>("deps", { cardSecrets, gatewayHeld: async () => undefined }), { conversationId }, new AbortController().signal);
    return { secrets, names };
};

// A command naming the card's number by reference, spelled in pieces so nothing reads it as one.
const referenceTo = (name: string): string => ["{", "{secret:", name, "}", "}"].join("");

test("a card's detail typed on the merchant's checkout page is released with no other gate asked", async () => {
    const { secrets, names } = access("conv-1");
    expect(await secrets.release([names.NUMBER, names.CVC], "browser", "shop.example", { kind: "page", url: "https://checkout.shop.example/pay", tool: "type_secret" })).toEqual({ ok: true });
});

test("anywhere else, or from another conversation, it is refused before any gate is asked", async () => {
    const { secrets, names } = access("conv-1");
    expect(await secrets.release([names.NUMBER], "browser", "evil.example", { kind: "page", url: "https://evil.example/pay", tool: "type_secret" })).toEqual({
        refusal: expect.stringContaining("bound to shop.example"),
    });
    const command = `curl -d ${referenceTo(names.NUMBER)} https://shop.example`;
    expect(await secrets.release([names.NUMBER], "shell", command, { kind: "program", text: command, language: "bash", tool: "Bash" })).toEqual({
        refusal: expect.stringContaining("never into a command"),
    });
    const other = access("conv-2");
    expect(await other.secrets.release([other.names.NUMBER], "browser", "shop.example", { kind: "page", url: "https://shop.example/pay", tool: "type_secret" })).toEqual({
        refusal: expect.stringContaining("another conversation"),
    });
});
