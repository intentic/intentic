// The apps whose own maker packages them for Debian, where Debian does not: Discord, Slack, Spotify. Each by the name of
// the package it installs, with where its maker keeps the current one. Read by `environment install` here, and by the
// daemon (src/environment/apps/apps.ts writes the image's step from it, src/native-apps/debian installs from it), so an
// app installed by either comes back the same way after a rebuild.
//
// Always the maker's current release, over https from the maker's own address: these apps refuse to run once they are
// too old (Discord), so a version pinned here would stop working on its own. Every package was installed and opened in
// ghcr.io/intentic/sandbox:stable on 2026-12-27. They are built for amd64 alone, but where an entry says `arm64`.
//
// One of:
//   deb                 the current .deb, at an address that never changes
//   deb + github        the .deb of a repository's latest release, `{version}` its tag without the leading v, and
//                       `{machine}` this processor as `uname -m` names it (x86_64, aarch64)
//   page + link         the first address on the page the extended regular expression matches
//   key + source        an apt repository, and the key it signs with
//
// `also` names Debian packages it needs to open and does not ask apt for: without them it installs and never starts.
// `folder` is one its installer writes its launcher entry through and this image lacks: without it the entry is skipped.
// `arm64` says its maker builds it for ARM too. `leaves` names what the package itself writes outside dpkg's knowledge.

export const VENDOR_ARCH = "amd64";

// ArtCraft's Craft apps, each a repository and a package of its own name. ArtCraft also runs one signed apt repository for
// all of them, which is not used here: a repository above gets a key file per app, and apt refuses every source it has
// once two of them name one repository with different keys (tried 2026-12-27). Their newer packages add that repository
// themselves, the same two files whichever app it is.
const craft = (name) => ({
    github: `storytold/${name}`,
    deb: `https://github.com/storytold/${name}/releases/download/v{version}/${name}-{version}-linux-{machine}.deb`,
    arm64: true,
    leaves: ["/etc/apt/sources.list.d/artcraft.sources", "/etc/apt/keyrings/artcraft.gpg"],
});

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
    wordcraft: craft("wordcraft"),
    gridcraft: craft("gridcraft"),
    deckcraft: craft("deckcraft"),
    pdfcraft: craft("pdfcraft"),
    photocraft: craft("photocraft"),
    lightcraft: craft("lightcraft"),
    vectorcraft: craft("vectorcraft"),
    designcraft: craft("designcraft"),
    figcraft: craft("figcraft"),
    anicraft: craft("anicraft"),
    texturecraft: craft("texturecraft"),
    materialcraft: craft("materialcraft"),
    cadcraft: craft("cadcraft"),
    stencilcraft: craft("stencilcraft"),
    filmcraft: craft("filmcraft"),
    effectcraft: craft("effectcraft"),
    soundcraft: craft("soundcraft"),
    "craft-anything": craft("craft-anything"),
};

const CURL = "curl -fsSL --retry 3";

export const vendorOf = (name) => (Object.hasOwn(VENDOR_PACKAGES, name) ? VENDOR_PACKAGES[name] : undefined);

/** Whether the package's maker builds it for this processor, as Debian names it (amd64, arm64). */
export const vendorBuildsFor = (name, arch) => arch === VENDOR_ARCH || (arch === "arm64" && vendorOf(name)?.arm64 === true);

/** What a vendor's apt repository, or its package's own installer, leaves in this container, for a removal to take out
 *  again. */
export const vendorFiles = (name) =>
    vendorOf(name)?.key === undefined ? (vendorOf(name)?.leaves ?? []) : [`/etc/apt/keyrings/intentic-${name}.key`, `/etc/apt/keyrings/intentic-${name}.asc`, `/etc/apt/keyrings/intentic-${name}.gpg`, `/etc/apt/sources.list.d/intentic-${name}.list`];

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
            `url="${vendor.deb.replaceAll("{version}", "${version}").replaceAll("{machine}", "$(uname -m)")}"`,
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
