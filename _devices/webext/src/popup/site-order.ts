// The part of a site's name that says whose it is, so the popup can keep one owner's sites together in a long list:
// api.intentic.dev and app.intentic.dev under intentic.dev, console.cloud.google.com under google.com, and
// shop.example.co.uk under example.co.uk. A short guess rather than the public suffix list, which is ~200 kB and only
// sorts a list here: a suffix it misses puts a site one place off, nothing more. An address or a bare name is its own.

// Second-level labels under a two-letter country code that are a suffix of their own (co.uk, com.au, ne.jp).
const UNDER_COUNTRY = new Set(["ac", "co", "com", "edu", "gov", "ne", "net", "or", "org"]);

export const domainOf = (site: string): string => {
    const host = site.replace(/:\d+$/, "");
    if (!host.includes(".") || /^[\d.]+$/.test(host) || host.startsWith("[")) {
        return host;
    }
    const labels = host.split(".");
    const country = (labels.at(-1) ?? "").length === 2;
    const keep = labels.length > 2 && country && UNDER_COUNTRY.has(labels.at(-2) ?? "") ? 3 : 2;
    return labels.slice(-keep).join(".");
};
