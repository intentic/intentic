// `environment install | remove | list`: an app by its Debian package name, installed into the running container at
// once and declared in the sandbox's image through the same proposal `environment propose` files, so a rebuild or a
// recreate brings it back. An app Debian does not carry but its maker packages for it (Discord, Slack) installs by its
// package's name the same way, from its maker (vendor-packages.mjs). The steps are the daemon's to write (src/environment/apps/apps.ts); this side runs apt, which
// only a shell in the container can, and reads the environment's files for `list`.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { die, raise } from "./needs-cli.mjs";
import { debPath, fetchSteps, installTargets, vendorBuildsFor, vendorFiles, vendorOf } from "./vendor-packages.mjs";

const COMMAND = "environment";

// Overridable so a suite can stand in for apt and dpkg and point at a workspace of its own; the image sets none.
const APT_GET = process.env.INTENTIC_APT_GET ?? "apt-get";
const DPKG_QUERY = process.env.INTENTIC_DPKG_QUERY ?? "dpkg-query";
const DPKG_LOG = process.env.INTENTIC_DPKG_LOG ?? "/var/log/dpkg.log";

// The first line of every block `environment install` declares (src/environment/apps/apps.ts APP_MARKER).
const APP_MARKER = /^#\s*intentic:app\s+(\S+)\s+(\S+)\s*$/;
const BLOCK_MARKER = /^#\s*----\s*(.+?)\s*----\s*$/;
// Debian's rule for a package name, as the daemon checks it.
const DEBIAN_PACKAGE = /^[a-z0-9][a-z0-9+.-]+$/;

const packageOf = (name) => {
    if (name === undefined) {
        return die(COMMAND, "name the app's Debian package: `environment install <package>` (`apt-cache search <words>` finds it)");
    }
    if (!DEBIAN_PACKAGE.test(name) || name.length > 64) {
        return die(COMMAND, `"${name}" is not a Debian package name: lowercase letters, digits, "+", "-" and "." only`);
    }
    return name;
};

// When PID 1 started, as src/environment/drift.ts reads it; undefined where /proc cannot say.
const containerBornAt = () => {
    try {
        const stat = readFileSync("/proc/1/stat", "utf8");
        const fields = stat.slice(stat.lastIndexOf(")") + 2).trim().split(" ");
        const uptime = Number(readFileSync("/proc/uptime", "utf8").split(" ")[0]);
        const born = Date.now() - Math.round((uptime - Number(fields[19]) / 100) * 1000);
        return Number.isFinite(born) ? born : undefined;
    } catch {
        // no /proc to read means no birth to compare with, which reads as "not from the image".
        return undefined;
    }
};

// Whether dpkg.log has this package installed since the container started and not removed after.
const installedSinceBirth = (name) => {
    const born = containerBornAt();
    if (born === undefined || !existsSync(DPKG_LOG)) {
        return born === undefined;
    }
    let installed = false;
    for (const line of readFileSync(DPKG_LOG, "utf8").split("\n")) {
        const match = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) (install|remove|purge) ([^\s:]+)/.exec(line);
        if (match?.[3] === name && Date.parse(match[1].replace(" ", "T")) > born) {
            installed = match[2] === "install";
        }
    }
    return installed;
};

// absent: not installed. runtime: installed since this container started. image: it came with the image.
const packageState = (name) => {
    const query = spawnSync(DPKG_QUERY, ["-W", "-f=${db:Status-Status}", name], { encoding: "utf8" });
    if (query.status !== 0 || query.stdout.trim() !== "installed") {
        return "absent";
    }
    return installedSinceBirth(name) ? "runtime" : "image";
};

// One apt-get call, its output streamed to stderr for a person watching and its tail kept for the error an agent reads.
const apt = (args) =>
    new Promise((resolve) => {
        const child = spawn(APT_GET, ["-q", ...args], { env: { ...process.env, DEBIAN_FRONTEND: "noninteractive" }, stdio: ["ignore", "pipe", "pipe"] });
        let tail = "";
        const keep = (chunk) => {
            process.stderr.write(chunk);
            tail = `${tail}${chunk.toString()}`.slice(-4000);
        };
        child.stdout.on("data", keep);
        child.stderr.on("data", keep);
        child.on("error", (error) => resolve({ code: 127, tail: error.message }));
        child.on("close", (code) => resolve({ code: code ?? 1, tail }));
    });

const aptOrDie = async (args, consequence) => {
    const { code, tail } = await apt(args);
    if (code !== 0) {
        const last = tail.trim().split("\n").slice(-12).join("\n");
        return die(COMMAND, `apt-get ${args.join(" ")} failed (exit ${code}); ${consequence}:\n${last}`);
    }
};

// A maker's own package made ready for apt: its .deb fetched, or its repository added.
const fetchVendor = (name) => {
    const arch = process.arch === "x64" ? "amd64" : process.arch;
    if (!vendorBuildsFor(name, arch)) {
        return die(COMMAND, `${name} comes from its maker, who does not build it for ${arch}, which this sandbox runs on; nothing was installed or declared`);
    }
    process.stderr.write(`Fetching ${name} from its maker\n`);
    const fetched = spawnSync("sh", ["-c", fetchSteps(name).join(" && ")], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    if (fetched.status !== 0) {
        return die(COMMAND, `${name}'s maker did not answer with its package (exit ${fetched.status}); nothing was installed or declared:\n${fetched.stderr.trim().slice(-1000)}`);
    }
};

// Every app `environment install` declared: approved into the custom section, or a draft still waiting. `config` is the
// main tree's config folder, where the daemon keeps both (bin/environment finds it).
export const declaredApps = (config) => {
    const apps = new Map();
    const read = (body, standing) => {
        const first = body.trim().split("\n", 1)[0] ?? "";
        const match = APP_MARKER.exec(first);
        if (match !== null && !apps.has(match[2])) {
            apps.set(match[2], { name: match[2], manager: match[1], standing });
        }
    };
    const custom = join(config, "environment.custom.Dockerfile");
    if (existsSync(custom)) {
        let block = [];
        for (const line of readFileSync(custom, "utf8").split("\n")) {
            if (BLOCK_MARKER.test(line)) {
                read(block.join("\n"), "approved");
                block = [];
            } else {
                block.push(line);
            }
        }
        read(block.join("\n"), "approved");
    }
    const drafts = join(config, "environment.d");
    for (const file of existsSync(drafts) ? readdirSync(drafts).filter((entry) => entry.endsWith(".Dockerfile")).toSorted() : []) {
        read(readFileSync(join(drafts, file), "utf8"), "proposed");
    }
    return [...apps.values()];
};

// The proposal is filed and answered by the daemon; waiting on its card would hold an app that already works, so the
// call returns at once unless asked to wait.
const asked = (flags) => ({ ...flags, wait: flags.wait ?? "0" });

export const install = async (name, flags) => {
    const pkg = packageOf(name);
    const state = packageState(pkg);
    if (state === "image") {
        process.stdout.write(`${pkg} is already in this sandbox's image: nothing to install, and nothing to declare.\n`);
        process.exit(0);
    }
    if (state === "absent") {
        const vendor = vendorOf(pkg) !== undefined;
        if (vendor) {
            fetchVendor(pkg);
        }
        await aptOrDie(["update"], "nothing was installed or declared");
        await aptOrDie(["install", "-y", "--no-install-recommends", ...(vendor ? installTargets(pkg) : [pkg])], "nothing was installed or declared");
        if (vendor) {
            rmSync(debPath(pkg), { force: true });
        }
    }
    await raise(COMMAND, { kind: "environment", tool: pkg, app: "apt" }, asked(flags), (answer) =>
        answer.state === "refused"
            ? `${pkg} is installed in this container now, but only until it is recreated: nothing declares it in the image.`
            : `${pkg} is installed and works in this container now; the steps above are what bring it back after a rebuild.`,
    );
};

export const remove = async (name, flags, config) => {
    const pkg = packageOf(name);
    const declared = declaredApps(config).some((app) => app.name === pkg);
    const state = packageState(pkg);
    // Never uninstall what the image itself is made of: only what `environment install` put there.
    if (state === "image" && !declared) {
        process.stdout.write(`${pkg} came with this sandbox's image, not with \`environment install\`: nothing was removed.\n`);
        process.exit(1);
    }
    if (state !== "absent") {
        await aptOrDie(["remove", "-y", pkg], "it is still installed, and still declared");
        for (const file of vendorFiles(pkg)) {
            rmSync(file, { force: true });
        }
    }
    await raise(COMMAND, { kind: "environment", tool: pkg, app: "apt", remove: true }, asked(flags), () => `${pkg} is uninstalled from this container now.`);
};

export const list = (config) => {
    const apps = declaredApps(config);
    if (apps.length === 0) {
        process.stdout.write("No app is declared with `environment install` in this sandbox's image.\n");
        return;
    }
    const width = Math.max(...apps.map((app) => app.name.length));
    for (const app of apps) {
        const standing = app.standing === "approved" ? "approved" : "proposed, waiting for approval";
        const here = packageState(app.name) === "absent" ? "not installed in this container" : "installed here";
        process.stdout.write(`${app.name.padEnd(width)}  ${app.manager}  ${standing} · ${here}\n`);
    }
};
