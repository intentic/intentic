// The apps whose own maker packages them for Debian, where Debian does not: Discord, Slack, Spotify. Each by the name of
// the package it installs, with where its maker keeps the current one. Read by `environment install` here, and by the
// daemon (src/environment/apps/apps.ts writes the image's step from it, src/native-apps/debian installs from it), so an
// app installed by either comes back the same way after a rebuild.
//
// Always the maker's current release, over https from the maker's own address: these apps refuse to run once they are
// too old (Discord), so a version pinned here would stop working on its own. Every package was installed and opened in
// ghcr.io/intentic/sandbox:stable on 2026-12-27. They are built for amd64 alone.
//
// One of:
//   deb                 the current .deb, at an address that never changes
//   deb + github        the .deb of a repository's latest release, `{version}` its tag without the leading v
//   page + link         the first address on the page the extended regular expression matches
//   key + source        an apt repository, and the key it signs with
//
// `also` names Debian packages it needs to open and does not ask apt for: without them it installs and never starts.
// `folder` is one its installer writes its launcher entry through and this image lacks: without it the entry is skipped.

export const VENDOR_ARCH = "amd64";

export const VENDOR_PACKAGES = {
    discord: { deb: "https://discord.com/api/download?platform=linux&format=deb" },
    "slack-desktop": {
        page: "https://slack.com/downloads/instructions/linux?ddl=1&build=deb",
        link: 'https://downloads[.]slack-edge[.]com/[^"]+[.]deb',
    },
    zoom: { deb: "https://zoom.us/client/latest/zoom_amd64.deb" },
    "signal-desktop": { key: "https://updates.signal.org/desktop/apt/keys.asc", source: "https://updates.signal.org/desktop/apt xenial main" },
    "element-desktop": { key: "https://packages.element.io/debian/element-io-archive-keyring.gpg", source: "https://packages.element.io/debian default main" },
    "onlyoffice-desktopeditors": { deb: "https://github.com/ONLYOFFICE/DesktopEditors/releases/latest/download/onlyoffice-desktopeditors_amd64.deb" },
    obsidian: {
        github: "obsidianmd/obsidian-releases",
        deb: "https://github.com/obsidianmd/obsidian-releases/releases/download/v{version}/obsidian_{version}_amd64.deb",
    },
    joplin: { github: "laurent22/joplin", deb: "https://github.com/laurent22/joplin/releases/download/v{version}/Joplin-{version}.deb" },
    "spotify-client": { key: "https://download.spotify.com/debian/pubkey_5384CE82BA52C83A.gpg", source: "https://repository.spotify.com stable non-free", folder: "/usr/share/desktop-directories" },
    xnview: { deb: "https://download.xnview.com/XnViewMP-linux-x64.deb", also: ["libxcb-icccm4", "libxcb-keysyms1"] },
    code: { deb: "https://code.visualstudio.com/sha/download?build=stable&os=linux-deb-x64" },
    codium: { github: "VSCodium/vscodium", deb: "https://github.com/VSCodium/vscodium/releases/download/{version}/codium_{version}_amd64.deb" },
    "dbeaver-ce": { deb: "https://dbeaver.io/files/dbeaver-ce_latest_amd64.deb", also: ["libgtk-3-0t64"] },
    bitwarden: { deb: "https://vault.bitwarden.com/download/?app=desktop&platform=linux&variant=deb", also: ["libgtk-3-0t64"] },
};

const CURL = "curl -fsSL --retry 3";

export const vendorOf = (name) => (Object.hasOwn(VENDOR_PACKAGES, name) ? VENDOR_PACKAGES[name] : undefined);

/** What a vendor's apt repository leaves in this container, for a removal to take out again. */
export const vendorFiles = (name) =>
    vendorOf(name)?.key === undefined ? [] : [`/etc/apt/keyrings/intentic-${name}.key`, `/etc/apt/keyrings/intentic-${name}.asc`, `/etc/apt/keyrings/intentic-${name}.gpg`, `/etc/apt/sources.list.d/intentic-${name}.list`];

/** Shell lines, joined by `&&`, that leave the address of the package's current .deb in `$url`; none for an apt repository. */
export const urlSteps = (name) => {
    const vendor = vendorOf(name);
    if (vendor === undefined || vendor.key !== undefined) {
        return [];
    }
    if (vendor.page !== undefined) {
        return [`url="$(${CURL} '${vendor.page}' | grep -oE '${vendor.link}' | head -n 1)"`, `[ -n "$url" ]`];
    }
    if (vendor.github !== undefined) {
        return [
            `tag="$(${CURL} -o /dev/null -w '%{url_effective}' https://github.com/${vendor.github}/releases/latest)"`,
            `version="\${tag##*/}"`,
            `version="\${version#v}"`,
            `url="${vendor.deb.replaceAll("{version}", "${version}")}"`,
        ];
    }
    return [`url='${vendor.deb}'`];
};

/** Shell lines that tell apt about the vendor's repository; none for one that offers a .deb. apt reads a key by its
 *  name's ending: `.asc` for one in text, `.gpg` for one in binary, which only the file itself says. */
export const repositorySteps = (name) => {
    const vendor = vendorOf(name);
    if (vendor?.key === undefined) {
        return [];
    }
    const key = `/etc/apt/keyrings/intentic-${name}`;
    return [
        `install -d -m 0755 /etc/apt/keyrings${vendor.folder === undefined ? "" : ` ${vendor.folder}`}`,
        `${CURL} -o ${key}.key '${vendor.key}'`,
        `if grep -q 'BEGIN PGP' ${key}.key; then form=asc; else form=gpg; fi`,
        `mv ${key}.key "${key}.$form"`,
        `chmod 0644 "${key}.$form"`,
        `echo "deb [arch=${VENDOR_ARCH} signed-by=${key}.$form] ${vendor.source}" > /etc/apt/sources.list.d/intentic-${name}.list`,
    ];
};

/** Where the .deb is put while apt installs it. */
export const debPath = (name) => `/tmp/intentic-${name}.deb`;

/** What apt-get install is given once `fetchSteps` ran: the .deb, or the package's name where a repository has it, and
 *  what it needs beside it. */
export const installTargets = (name) => [urlSteps(name).length > 0 ? debPath(name) : name, ...(vendorOf(name)?.also ?? [])];

/** Everything before `apt-get update`: the .deb fetched, or the repository added. */
export const fetchSteps = (name) => {
    const url = urlSteps(name);
    return url.length > 0 ? [...url, `${CURL} -o ${debPath(name)} "$url"`] : repositorySteps(name);
};
