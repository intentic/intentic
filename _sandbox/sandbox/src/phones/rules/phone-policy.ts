import { pbkdf2, randomBytes, randomInt } from "node:crypto";
import { promisify } from "node:util";
import type { OrgPolicy } from "@intentic/sandbox-contract/schemas/organisation";
import { ORG_PHONE_RULE_PREFIX, PHONE_RULES_MAX, type PhonePolicy, type PhoneRule } from "@intentic/sandbox-contract/schemas/phone-rules";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { opt } from "../../opt.js";
import { standingClosures } from "./phone-closures.js";
import type { PhoneRecord } from "./phone-rules-store.js";

// What a phone is sent, from what is kept of it: pure, but for the code that is made once.

const RULE_ID_MAX = 64;

/** The organisation's rules as a phone's own list holds them: under ids no phone's own rule may take. */
const orgRulesOf = (policy: Pick<OrgPolicy, "phoneRules"> | undefined): PhoneRule[] =>
    (policy?.phoneRules ?? []).map((rule) => ({ ...rule, id: `${ORG_PHONE_RULE_PREFIX}${rule.id}`.slice(0, RULE_ID_MAX) }));

/** The same rules, as the organisation's policy stands now. */
export const organisationRules = async ({ orgPolicy }: { readonly orgPolicy: () => Promise<Pick<OrgPolicy, "phoneRules"> | undefined> }): Promise<PhoneRule[]> => orgRulesOf(await orgPolicy());

export const isOrgRule = (id: string): boolean => id.startsWith(ORG_PHONE_RULE_PREFIX);

/** Everything the phone is told but the number it is told under. The organisation's rules come first, so a full list never drops one. */
const policyBody = (record: PhoneRecord, organisation: readonly PhoneRule[], now: number): Omit<PhonePolicy, "revision"> => {
    const { managed, rules, report } = record.config;
    const { recovery } = record;
    return {
        managed,
        ...opt("manager", managed ? record.manager : undefined),
        rules: [...organisation, ...rules].slice(0, PHONE_RULES_MAX),
        exceptions: record.exceptions.filter((exception) => exception.until > now),
        closures: standingClosures(record, now),
        report,
        ...opt("recovery", managed && recovery !== undefined ? { salt: recovery.salt, iterations: recovery.iterations, hash: recovery.hash } : undefined),
    };
};

export const policyOf = (record: PhoneRecord, organisation: readonly PhoneRule[], now: number): PhonePolicy => ({
    revision: record.revision,
    ...policyBody(record, organisation, now),
});

/**
 * The record under the number its policy goes by: the next one when what the phone would be told differs from what the
 * last number stood for, when a person changed the rules, or when the phone already holds a later one (this sandbox was
 * restored from an older copy). The same record otherwise.
 */
export const numbered = (
    record: PhoneRecord,
    { organisation, now, held, edited }: { readonly organisation: readonly PhoneRule[]; readonly now: number; readonly held: number; readonly edited: boolean },
): PhoneRecord => {
    const digest = sha256Hex(JSON.stringify(policyBody(record, organisation, now)));
    if (!edited && digest === record.digest && held <= record.revision) {
        return record;
    }
    const revision = Math.max(record.revision, held) + 1;
    return { ...record, revision, digest, configAt: edited ? revision : record.configAt };
};

const CODE_DIGITS = 12;
const HASH_BYTES = 32;
const SALT_BYTES = 16;
const RECOVERY_ITERATIONS = 210_000;

/** A code to release a phone by hand, and the hash of it the phone keeps. */
export const mintRecovery = async (): Promise<NonNullable<PhoneRecord["recovery"]>> => {
    const code = Array.from({ length: CODE_DIGITS }, () => String(randomInt(10))).join("");
    const salt = randomBytes(SALT_BYTES);
    const hash = await promisify(pbkdf2)(code, salt, RECOVERY_ITERATIONS, HASH_BYTES, "sha256");
    return { code, salt: salt.toString("base64"), iterations: RECOVERY_ITERATIONS, hash: hash.toString("base64") };
};

/** The record of a phone that needs no code any more: nothing holds it. */
export const withoutRecovery = ({ recovery: _spent, ...record }: PhoneRecord): PhoneRecord => record;
