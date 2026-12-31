// The apps whose own maker packages them for Debian, where Debian does not: Discord, Slack, Spotify. Each by the name of
// the package it installs, with where its maker keeps the current one, as the app's recipe says it (../app-recipes, the
// `vendor` of its Linux build). Read by `environment install` here, and by the daemon (src/environment/apps/apps.ts writes
// the image's step from it, src/native-apps/debian installs from it), so an app installed by either comes back the same way
// after a rebuild.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Beside this folder in the package; in the image this file is copied alone into /usr/local/bin, and the recipes ride the
// sandbox package's tree at /opt/sandbox instead, under the same folder as this file (src/seams/program-root.ts).
const BESIDE = fileURLToPath(new URL("../app-recipes", import.meta.url));
const INSTALLED = fileURLToPath(new URL("../../../opt/sandbox/app-recipes", import.meta.url));
const RECIPES = [BESIDE, INSTALLED].find((place) => existsSync(place)) ?? "/opt/sandbox/app-recipes";

let packages;
const vendorPackages = () => {
    packages ??= new Map(
        (existsSync(RECIPES) ? readdirSync(RECIPES) : [])
            .filter((name) => name.endsWith(".json"))
            .map((name) => JSON.parse(readFileSync(join(RECIPES, name), "utf8")).builds.linux?.vendor)
            .filter((vendor) => vendor !== undefined)
            .map((vendor) => [vendor.package, vendor]),
    );
    return packages;
};

// The processor nearly every maker builds for, and the only one where a recipe names none.
const AMD64 = ["amd64"];
const CURL = "curl -fsSL --retry 3";

export const vendorOf = (name) => vendorPackages().get(name);

/** Whether the package's maker builds it for this processor, as Debian names it (amd64, arm64). */
export const vendorBuildsFor = (name, arch) => (vendorOf(name)?.arch ?? AMD64).includes(arch);

/** What a vendor's apt repository, or its package's own installer, leaves in this container, for a removal to take out
 *  again. */
export const vendorFiles = (name) =>
    vendorOf(name)?.from.kind !== "apt" ? (vendorOf(name)?.leaves ?? []) : [`/etc/apt/keyrings/intentic-${name}.key`, `/etc/apt/keyrings/intentic-${name}.asc`, `/etc/apt/keyrings/intentic-${name}.gpg`, `/etc/apt/sources.list.d/intentic-${name}.list`];

/** Shell lines, joined by `&&`, that leave the address of the package's current .deb in `$url`; none for an apt repository. */
export const urlSteps = (name) => {
    const from = vendorOf(name)?.from;
    if (from === undefined || from.kind === "apt") {
        return [];
    }
    if (from.kind === "page") {
        return [`url="$(${CURL} '${from.page}' | grep -oE '${from.link}' | head -n 1)"`, `[ -n "$url" ]`];
    }
    if (from.kind === "github") {
        return [
            `tag="$(${CURL} -o /dev/null -w '%{url_effective}' https://github.com/${from.repository}/releases/latest)"`,
            `version="\${tag##*/}"`,
            `version="\${version#v}"`,
            `url="${from.url.replaceAll("{version}", "${version}").replaceAll("{machine}", "$(uname -m)")}"`,
        ];
    }
    return [`url='${from.url}'`];
};

/** Shell lines that tell apt about the vendor's repository; none for one that offers a .deb. apt reads a key by its
 *  name's ending: `.asc` for one in text, `.gpg` for one in binary, which only the file itself says. */
export const repositorySteps = (name) => {
    const { from, arch = AMD64 } = vendorOf(name) ?? {};
    if (from?.kind !== "apt") {
        return [];
    }
    const key = `/etc/apt/keyrings/intentic-${name}`;
    return [
        `install -d -m 0755 /etc/apt/keyrings${from.folder === undefined ? "" : ` ${from.folder}`}`,
        `${CURL} -o ${key}.key '${from.key}'`,
        `if grep -q 'BEGIN PGP' ${key}.key; then form=asc; else form=gpg; fi`,
        `mv ${key}.key "${key}.$form"`,
        `chmod 0644 "${key}.$form"`,
        `echo "deb [arch=${arch.join(",")} signed-by=${key}.$form] ${from.source}" > /etc/apt/sources.list.d/intentic-${name}.list`,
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
