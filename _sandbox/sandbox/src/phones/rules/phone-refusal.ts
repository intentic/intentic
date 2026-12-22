// Why a phone's rules were not read or changed, in words for whoever asked.
export type PhoneRefusal = "missing" | "invalid" | "stale" | "forbidden";

export class PhoneRulesRefused extends Error {
    constructor(
        readonly reason: PhoneRefusal,
        message: string,
    ) {
        super(message);
        this.name = "PhoneRulesRefused";
    }
}
