// Why an answer to a need, or a change to one, was turned down: thrown by the needs (needs/needs.ts), read by whoever passes an
// answer on (its own route, the reply to a gate's card).
export class NeedRefusal extends Error {
    override name = "NeedRefusal";
    constructor(
        readonly code: "not_found" | "not_yours" | "closed" | "invalid" | "forbidden",
        message: string,
    ) {
        super(message);
    }
}
