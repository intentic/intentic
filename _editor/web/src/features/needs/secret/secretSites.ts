// The hosts an agent says a secret goes to, as a person reads them: a site and its www address are one site, kept or
// dropped together, so "www.netflix.com, netflix.com" is one name on the card. Nothing else is folded or cut: a host
// left out of what the card shows is a host nobody agreed to.

/** One site a card offers, and every host the guard is given for it. */
export interface SecretSite {
    readonly label: string;
    readonly hosts: readonly string[];
}

const WWW = `www.`;

export const secretSites = (hosts: readonly string[]): readonly SecretSite[] =>
    hosts.flatMap((host) => {
        if (host.startsWith(WWW) && hosts.includes(host.slice(WWW.length))) {
            return [];
        }
        const www = `${WWW}${host}`;
        return [{ label: host, hosts: hosts.includes(www) ? [host, www] : [host] }];
    });
