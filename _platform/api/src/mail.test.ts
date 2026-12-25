import { pino } from "pino";
import { configSchema } from "./config.js";
import { sendInviteEmail } from "./invite/email.js";
import { sendMail } from "./mail.js";

const config = configSchema.parse({
    database: { url: "postgres://test" },
    betterAuth: { secret: "test" },
    webOrigin: "https://app.test",
    email: { apiKey: "mail-key", from: "sender@example.test" },
});
const logger = pino({ level: "silent" });
const mail = { to: "recipient@example.test", subject: "Test", html: "<p>Test</p>", link: "https://app.test/invite" };

afterEach(() => jest.restoreAllMocks());

test("a refusal cannot paste a whole upstream error page into logs", async () => {
    jest.spyOn(globalThis, "fetch").mockResolvedValue(new Response("x".repeat(20_000), { status: 503 }));
    const error: unknown = await sendMail(config, logger, mail).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ message: `Resend rejected the email (503): ${"x".repeat(300)}…` });
});

test("a successful status with a malformed acknowledgement is still a sent mail", async () => {
    const response = new Response("not JSON");
    jest.spyOn(globalThis, "fetch").mockResolvedValue(response);
    expect(await sendMail(config, logger, mail)).toBe("sent");
    expect(response.bodyUsed).toBe(true);
});

test("an inviter's and a sandbox's name reach the invited person's mail as text, never as markup", async () => {
    const sent = jest.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ id: "mail-1" }));
    const name = `<a href="https://evil.example">Sign in</a>`;
    await sendInviteEmail(config, logger, { to: mail.to, link: mail.link, sandboxName: name, inviterName: name });
    const { html } = JSON.parse(String(sent.mock.calls[0]?.[1]?.body)) as { html: string };
    expect(html).toContain("&lt;a href=");
    expect(html).not.toContain("evil.example\">");
});
