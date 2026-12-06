import { createHash } from "node:crypto";
import { EXTENSION_SUITE_DOMAIN, type SuiteCheck, type SuiteVerifier, toBase64Url, VOUCH_SUITE_DOMAIN } from "@intentic/network-protocol";
import { type ExtensionSignDomain, extensionSignDomain, extensionSignDomainParts, rootVerify, type SignDomain, s2sVerify } from "@intentic/sandbox-contract/s2s";
import type { S2sRecoveryKeysV2, S2sRootSig } from "@intentic/sandbox-contract/schemas/s2s";

/* THE SIGNATURE SUITE intentic-network/4 HANDS ITS CHECKS TO, built from what an extension may import of the contract
   (`@intentic/sandbox-contract/s2s`; its `crypto` subpath is not part of the extension wire). The protocol asks for raw
   bytes under a suite domain:
   - `s2s/2:ext`: the message is `ext:intentic.network/<purpose>\n` and the payload's canonical JSON, exactly what
     `api.identity.sign` signs; s2sVerify (hsig/1) and rootVerify (hsig-root/1, a recovery key) take the extension's
     domain and the payload and put the same line back in front, so the line is split off here;
   - `s2s/2:identity-prev`: an s2s key set's or recovery key's vouch for its successor, which s2s's own `identity-prev`
     domain verifies as it is.
   Anything else is false.

   A check that passed is remembered (`rememberingVerifier`): every delivery, push and read checks its author's whole key set
   again, and each hsig/1 check costs milliseconds, so without it a sender holding a large key set here could make each
   request it pays a few milliseconds of work for cost this node a second. */

const NEWLINE = 10;
const decoder = new TextDecoder(`utf-8`, { fatal: true });

// The extension domain line and the payload after it, or undefined for a message that does not open with one.
const extMessage = (message: Uint8Array): { readonly domain: ExtensionSignDomain; readonly payload: Uint8Array } | undefined => {
    const end = message.indexOf(NEWLINE);
    if (end < 0) {
        return undefined;
    }
    let line: string;
    try {
        line = decoder.decode(message.subarray(0, end));
    } catch {
        // allow(silent-catch): a domain line that is not UTF-8 was never signed by a sandbox, so it verifies nothing
        return undefined;
    }
    const parts = extensionSignDomainParts(line);
    const domain = parts === undefined ? undefined : extensionSignDomain(parts.extension, parts.purpose);
    // The domain spelled back from its parts must be the line itself, or the payload would be read under another one.
    return domain === undefined || domain !== line ? undefined : { domain, payload: message.subarray(end + 1) };
};

// rootVerify, typed for an extension's domain too. Its type names only the core's own domains, while at run time it puts
// an extension's domain line in front exactly as s2sVerify does (sign.ts `suiteMessage`), which is how a recovery key
// signs an intentic-network/4 statement. A method signature takes it without a cast.
interface RootVerifier {
    verify(domain: SignDomain | ExtensionSignDomain, message: Uint8Array, sig: S2sRootSig, keys: S2sRecoveryKeysV2): boolean;
}
const root: RootVerifier = { verify: rootVerify };

const VERIFIED_KEPT = 20_000;

// The same verify, remembering the checks that passed (keyed by the SHA-256 of everything a check covers, each part's
// length first so no two checks spell the same bytes), the `kept` latest of them. A check that failed is asked again.
export const rememberingVerifier = (verify: SuiteVerifier, kept = VERIFIED_KEPT): SuiteVerifier => {
    const passed = new Set<string>();
    const keyOf = (check: SuiteCheck): string =>
        createHash(`sha256`)
            .update(`${check.suite}\n${check.domain}\n${check.publicKey.length}\n${check.signature.length}\n${check.message.length}\n`)
            .update(check.publicKey)
            .update(check.signature)
            .update(check.message)
            .digest(`hex`);
    return (check) => {
        const key = keyOf(check);
        if (passed.has(key)) {
            return true;
        }
        const ok = verify(check);
        if (ok) {
            passed.add(key);
            for (const oldest of passed) {
                if (passed.size <= kept) {
                    break;
                }
                passed.delete(oldest);
            }
        }
        return ok;
    };
};

const verifyOnce: SuiteVerifier = ({ suite, domain, message, signature, publicKey }) => {
    const sig = toBase64Url(signature);
    const key = toBase64Url(publicKey);
    if (domain === VOUCH_SUITE_DOMAIN) {
        return suite === `hsig/1` ? s2sVerify(`identity-prev`, message, { hsig: sig }, { hsig: key }) : rootVerify(`identity-prev`, message, { hsigRoot: sig }, { hsigRoot: key });
    }
    if (domain !== EXTENSION_SUITE_DOMAIN) {
        return false;
    }
    const ext = extMessage(message);
    if (ext === undefined) {
        return false;
    }
    if (suite === `hsig/1`) {
        return s2sVerify(ext.domain, ext.payload, { hsig: sig }, { hsig: key });
    }
    return root.verify(ext.domain, ext.payload, { hsigRoot: sig }, { hsigRoot: key });
};

export const suiteVerify: SuiteVerifier = rememberingVerifier(verifyOnce);
