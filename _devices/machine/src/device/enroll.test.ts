import { stubGlobal } from "@intentic/testing/bun";
import { enroll } from "./commands.js";

const SANDBOX = "https://sandbox-abc.example.dev/";
const answering = (status: number, body: unknown) => {
    const fetched = jest.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
    stubGlobal("fetch", fetched);
    return fetched;
};

// The identity rides the redeem, so the sandbox writes the enrollment with this computer's real id rather than learning
// it at the first connect, which left a freshly paired machine as two cards until then.
test("a redeemed pairing answers the durable token, and carries which computer is enrolling beside the pairing header", async () => {
    const fetched = answering(200, { id: "omen", token: "ihost_durable" });
    const identity = { machineId: "m-0123456789", environment: "wsl:Ubuntu" };
    expect(await enroll(SANDBOX, "pair-token", { identity })).toEqual({ id: "omen", token: "ihost_durable" });
    const init = fetched.mock.calls[0]?.[1];
    expect(init?.headers).toMatchObject({ "x-intentic-pair": "pair-token" });
    expect(JSON.parse(String(init?.body))).toEqual(identity);
});

// The answer was once cast unchecked: a body without a token came back as `token: undefined` and was written into the
// device's config, to fail every later dial as unauthorized.
test("an answer without a token is refused rather than stored", async () => {
    answering(200, { id: "omen" });
    await expect(enroll(SANDBOX, "pair-token")).rejects.toThrow("the sandbox's answer is not an enrollment");
});

test("a 401 is the expired pairing, said once and not retried", async () => {
    const fetched = answering(401, { error: "expired" });
    await expect(enroll(SANDBOX, "pair-token")).rejects.toThrow("that pairing has expired");
    expect(fetched).toHaveBeenCalledTimes(1);
});
