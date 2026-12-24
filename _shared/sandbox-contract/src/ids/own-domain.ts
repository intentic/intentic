// A sandbox's OWN DOMAIN: one domain its owner points at it (`dev.acme.com`), whose names stand beside the minted ones.
// `D` is the sandbox, `web.D` its panel `web`, `port-<slot>.D` a forwarded port, `public-<slot>.D` its outbox, and a
// minted label (`preview-web-<id>.D`) works there too. The edge and netd read a name the same way
// (`tunnel::own_domain`), held to own-domain.fixture.json. The minted address stays the sandbox's identity: a domain
// whose DNS breaks takes nothing with it.
import { previewLabel, sandboxSubdomain } from "./hostnames.js";

export interface OwnDomain {
    readonly domain: string;
    // The 12-hex id minted into the sandbox's other names.
    readonly sandboxId: string;
}

// A panel's own name drops `preview-`, unless what is left would read as one of these.
const PREVIEW = previewLabel("");
const KINDS = [PREVIEW, "port-", "public-"];
const readsAsKind = (label: string): boolean => KINDS.some((kind) => label.startsWith(kind));

// The hostname a label (`previewLabel`, `portLabel`, `publicLabel`) has under the domain; with none, the sandbox itself.
export const ownHostname = (domain: string, label?: string): string => {
    if (label === undefined) {
        return domain;
    }
    const bare = label.startsWith(PREVIEW) ? label.slice(PREVIEW.length) : label;
    return `${bare === "" || readsAsKind(bare) ? label : bare}.${domain}`;
};

// The minted name a host under the domain stands for (`web.D` is `preview-web-<id>.D`), without its port. Undefined for
// a host that is not the domain or one label below it, which is all its certificate covers.
export const canonicalHost = (host: string | undefined, own: OwnDomain | undefined): string | undefined => {
    if (host === undefined || own === undefined) {
        return undefined;
    }
    const name = (host.split(":")[0] ?? "").toLowerCase();
    if (name === own.domain) {
        return `${sandboxSubdomain(own.sandboxId)}.${own.domain}`;
    }
    const label = name.endsWith(`.${own.domain}`) ? name.slice(0, -own.domain.length - 1) : "";
    if (label === "" || label.includes(".")) {
        return undefined;
    }
    if (label.endsWith(`-${own.sandboxId}`)) {
        return name;
    }
    return `${readsAsKind(label) ? label : previewLabel(label)}-${own.sandboxId}.${own.domain}`;
};

// A minted address as it reads under the domain, its path as it was written; the address itself for anything else (another
// sandbox's, a page elsewhere) and without a domain.
export const ownAddress = (url: string, own: OwnDomain | undefined): string => {
    const label = own === undefined ? undefined : /^https:\/\/([^./:?#]+)\.[^/:?#]+(?=[/?#]|$)/i.exec(url)?.[1]?.toLowerCase();
    if (own === undefined || label === undefined || !label.endsWith(`-${own.sandboxId}`)) {
        return url;
    }
    const kind = label.slice(0, -own.sandboxId.length - 1);
    if (label !== sandboxSubdomain(own.sandboxId) && !readsAsKind(kind)) {
        return url;
    }
    const host = label === sandboxSubdomain(own.sandboxId) ? ownHostname(own.domain) : ownHostname(own.domain, kind);
    return url.replace(/^https:\/\/[^/?#]+/i, `https://${host}`);
};

// The longest a domain may be, so the longest name below it (a 63-character label) still fits in DNS's 253.
const DOMAIN_ROOM = 189;
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

// The domain a person typed or pasted, as DNS spells it: scheme, path, port, trailing dot and a leading `*.` dropped,
// other scripts in punycode. Undefined for what is no domain.
export const parseOwnDomain = (typed: string): string | undefined => {
    const bare = typed
        .trim()
        .replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
        .replace(/^\*\./, "");
    let name: string;
    try {
        name = new URL(`https://${bare}`).hostname.replace(/\.$/, "");
    } catch {
        // allow(silent-catch): what is no URL is no domain, which is the answer asked for
        return undefined;
    }
    const labels = name.split(".");
    const top = labels.at(-1) ?? "";
    // A number at the end is an IP address, never a name.
    return labels.length >= 2 && labels.every((label) => LABEL.test(label)) && !/^[0-9]+$/.test(top) && name.length <= DOMAIN_ROOM ? name : undefined;
};
