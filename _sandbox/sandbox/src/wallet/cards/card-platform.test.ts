import { WalletCardRowSchema } from "@intentic/api-contract/ingress";
import { answerOf } from "./card-platform.js";

const json = (status: number, body: unknown) => ({ status, body: JSON.stringify(body), contentType: "application/json" });

test("a platform that did not answer for what it did is unreached, whatever its 5xx; its own no is a refusal in its words", () => {
    for (const status of [500, 502, 503, 504]) {
        expect(answerOf(json(status, { error: "the purchase kept conflicting" }), WalletCardRowSchema)).toMatchObject({ kind: "unreached" });
    }
    expect(answerOf(json(428, { error: "approval_required: spent" }), WalletCardRowSchema)).toEqual({ kind: "refused", status: 428, message: "approval_required: spent" });
    expect(answerOf(json(409, { error: { message: "no cardholder" } }), WalletCardRowSchema)).toEqual({ kind: "refused", status: 409, message: "no cardholder" });
    // A 200 that does not read as the answer is not believed: nothing is known from it.
    expect(answerOf(json(200, { id: 1 }), WalletCardRowSchema)).toMatchObject({ kind: "unreached" });
});
