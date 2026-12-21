import { cardNamesOf, createCardSecrets } from "./card-secrets.js";

const CREDENTIALS = { number: "4242424242424242", cvc: "123", expMonth: 3, expYear: 2029, name: "Ada Lovelace" };
const page = (url: string) => ({ kind: "page" as const, url, tool: "type_secret" });

const holding = (now = 1_000) => {
    let clock = now;
    const secrets = createCardSecrets(() => clock);
    const names = secrets.put({ purchaseId: "a1b2c3d4e5f6", merchantHost: "shop.example", conversationId: "conv-1", expiresAt: now + 60_000 }, CREDENTIALS);
    return { secrets, names, tick: (ms: number) => void (clock += ms) };
};

it("holds a card's details under its purchase's names, as a checkout's fields want them", () => {
    const { secrets, names } = holding();
    expect(names).toEqual(cardNamesOf("a1b2c3d4e5f6"));
    expect(names.NUMBER).toBe("CARD_A1B2C3D4E5F6_NUMBER");
    expect(secrets.values()).toEqual({
        CARD_A1B2C3D4E5F6_NUMBER: "4242424242424242",
        CARD_A1B2C3D4E5F6_CVC: "123",
        CARD_A1B2C3D4E5F6_EXP: "03/29",
        CARD_A1B2C3D4E5F6_EXP_MONTH: "03",
        CARD_A1B2C3D4E5F6_EXP_YEAR: "2029",
        CARD_A1B2C3D4E5F6_NAME: "Ada Lovelace",
    });
    expect(secrets.isCard(names.CVC)).toBe(true);
    expect(secrets.isCard("GITHUB_TOKEN")).toBe(false);
});

it("releases them only to the merchant's own https pages, in the conversation the card was made for", () => {
    const { secrets, names } = holding();
    expect(secrets.refusal([names.NUMBER], "browser", page("https://shop.example/checkout"), "conv-1")).toBeUndefined();
    expect(secrets.refusal([names.NUMBER], "browser", page("https://pay.shop.example/session/9"), "conv-1")).toBeUndefined();
    expect(secrets.refusal([names.NUMBER], "browser", page("https://evil.example/shop.example"), "conv-1")).toContain("bound to shop.example");
    expect(secrets.refusal([names.NUMBER], "browser", page("https://notshop.example/"), "conv-1")).toContain("bound to shop.example");
    expect(secrets.refusal([names.NUMBER], "browser", page("http://shop.example/checkout"), "conv-1")).toContain("bound to shop.example");
    expect(secrets.refusal([names.CVC], "browser", page("https://shop.example/"), "conv-2")).toContain("another conversation");
    expect(secrets.refusal([names.NUMBER], "shell", { kind: "program", text: "echo {{secret:X}}", language: "bash", tool: "Bash" }, "conv-1")).toContain("never into a command");
    expect(secrets.refusal([names.NUMBER], "desktop", { kind: "window", machine: "sandbox", tool: "type_secret" }, "conv-1")).toContain("never into a command");
    // A name that is no card's is none of this guard's business.
    expect(secrets.refusal(["GITHUB_TOKEN"], "shell", { kind: "program", text: "x", language: "bash", tool: "Bash" }, "conv-1")).toBeUndefined();
});

it("refuses them once the card's life ran out, and forgets them when dropped", () => {
    const { secrets, names, tick } = holding();
    tick(60_001);
    expect(secrets.refusal([names.NUMBER], "browser", page("https://shop.example/checkout"), "conv-1")).toContain("life ran out");
    expect(secrets.drop("a1b2c3d4e5f6")).toBe(true);
    expect(secrets.values()).toEqual({});
    expect(secrets.isCard(names.NUMBER)).toBe(false);
    expect(secrets.holds("a1b2c3d4e5f6")).toBe(false);
    expect(secrets.drop("a1b2c3d4e5f6")).toBe(false);
});
