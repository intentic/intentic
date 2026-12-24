import type { BlockAuthor } from "@intentic/sandbox-contract/schemas/blocks";
import { opt } from "../opt.js";

/** Who asks for a change: a person, or an agent's turn, and whether that turn has read anything from outside. */
export type BlockCaller = { readonly kind: "person"; readonly email?: string | undefined } | { readonly kind: "agent"; readonly conversationId: string; readonly outside: boolean };

export const authorOf = (caller: BlockCaller): BlockAuthor =>
    caller.kind === "person" ? { kind: "person", ...opt("email", caller.email) } : { kind: "agent", conversationId: caller.conversationId };

/** Why a change was not made, in words for whoever asked. */
export class BlockRefused extends Error {
    constructor(
        readonly reason: "missing" | "refused",
        message: string,
    ) {
        super(message);
        this.name = "BlockRefused";
    }
}
