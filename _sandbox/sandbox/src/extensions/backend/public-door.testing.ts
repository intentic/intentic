import { createHash } from "node:crypto";
import { PowChallengeSchema } from "@intentic/sandbox-contract/schemas/automations";

// A challenge a public door answered, solved as a browser's page does: `<salt>:<nonce>`.
export const solve = async (answer: Response): Promise<string> => {
    const { salt } = PowChallengeSchema.parse(await answer.json());
    for (let nonce = 0; ; nonce++) {
        if (createHash("sha256").update(`${salt}:${nonce}`).digest().readUInt16BE(0) === 0) {
            return `${salt}:${nonce}`;
        }
    }
};
