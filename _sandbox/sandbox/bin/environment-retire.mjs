// `environment retire`: a hand-written block of the sandbox image, moved into the Nix profile (the environment skill's
// "Moving overlay blocks to Nix"). The profile is built first with `environment nix add`; this checks what each block
// gives against what the profile gives (GET /environment/nix-coverage, src/environment/nix/nix-coverage.ts) and asks the
// owner to take the block out, on a card like adding it was (or by their guardrails). The daemon refuses the ask while
// the block gives a command or a variable the profile does not, unless it is named in --without.

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { call, die, parseArgs, raise, refusalOf } from "./needs-cli.mjs";

const COMMAND = "environment retire";

// Where `--keep` records a block that stays in the image (src/environment/nix/nix-profile.ts nixKeptPath), beside the
// Nix declaration on the main tree, so it travels with the workspace like the declaration does.
const keptPath = (config) => join(config, "nix", "keep-in-image.json");

// `--by a,b --by c` as one list.
const listOf = (value) =>
    (Array.isArray(value) ? value : value === undefined ? [] : [value])
        .flatMap((entry) => String(entry).split(","))
        .map((entry) => entry.trim())
        .filter((entry) => entry !== "");

const coverage = async () => {
    const { status, text } = await call(COMMAND, "GET", "/environment/nix-coverage");
    if (status < 200 || status >= 300) {
        return die(COMMAND, `the coverage could not be read: ${refusalOf(text)}`);
    }
    return JSON.parse(text);
};

const names = (entries) => entries.map((entry) => (entry.at === undefined ? entry.name : `${entry.name} (${entry.at})`)).join(", ");

// One block, as the check reads it: what stays, what is missing from the profile, what the profile already gives.
const describe = (block) => {
    const lines = [];
    const missing = [...block.commands.filter((command) => !command.nix), ...block.variables.filter((variable) => !variable.nix)];
    const given = [...block.commands.filter((command) => command.nix), ...block.variables.filter((variable) => variable.nix)];
    const head =
        block.stays === undefined
            ? missing.length === 0
                ? given.length === 0
                    ? "no command or variable of its own found (libraries, or a metapackage): check what the workspace uses from it, then retire it"
                    : "everything it gives comes from the Nix profile: ready to retire"
                : `${missing.length} of ${missing.length + given.length} not from the Nix profile yet`
            : `${block.kept === true ? "kept in the image" : "reads as the image's"}: ${block.stays}`;
    lines.push(`${block.block}: ${head}`);
    if (missing.length > 0) {
        lines.push(`  not from Nix: ${names(missing)}`);
    }
    if (given.length > 0) {
        lines.push(`  from Nix:     ${given.map((entry) => entry.name).join(", ")}`);
    }
    return lines.join("\n");
};

const check = async (blocks) => {
    const answer = await coverage();
    const profile =
        answer.profile === undefined
            ? "Nix profile: none yet (`environment nix add` builds it)."
            : `Nix profile: generation ${answer.profile.generation ?? "?"}, built from ${answer.profile.packages.length === 0 ? "no packages" : answer.profile.packages.join(" ")}.`;
    const unknown = blocks.filter((name) => !answer.blocks.some((block) => block.block === name));
    if (unknown.length > 0) {
        return die(
            COMMAND,
            `no approved block named ${unknown.join(", ")}: the blocks are ${answer.blocks.map((block) => block.block).join(", ") || "none"}`,
        );
    }
    const shown = blocks.length === 0 ? answer.blocks : answer.blocks.filter((block) => blocks.includes(block.block));
    process.stdout.write(
        `${profile}\n${shown.length === 0 ? "The image has no hand-written blocks: nothing to move.\n" : `\n${shown.map(describe).join("\n\n")}\n`}`,
    );
};

// Recorded on the main tree, like the declaration it sits beside; written whole through a rename so a reader never sees half.
const keep = async (config, block, why) => {
    if (why === undefined || why.trim() === "") {
        return die(COMMAND, `say why ${block} stays in the image: --keep --why "…" (the Environment card shows it)`);
    }
    const answer = await coverage();
    if (!answer.blocks.some((entry) => entry.block === block)) {
        return die(COMMAND, `no approved block named ${block}: \`environment retire --check\` lists them`);
    }
    let kept = {};
    try {
        kept = JSON.parse(readFileSync(keptPath(config), "utf8"));
    } catch {
        // allow(silent-catch): no record yet, or one nobody could read: this one starts it again.
        kept = {};
    }
    const path = keptPath(config);
    const part = `${path}.${process.pid}`;
    mkdirSync(join(config, "nix"), { recursive: true });
    try {
        // allow(primitive-tiers): a standalone CLI in /usr/local/bin cannot import @intentic/base's writeFileAtomicSync; it removes its own staging file on failure.
        writeFileSync(part, `${JSON.stringify({ ...kept, [block]: why.trim() }, null, 4)}\n`);
        renameSync(part, path);
    } catch (error) {
        rmSync(part, { force: true });
        throw error;
    }
    process.stdout.write(`${block} stays in the image: recorded in ${path}, so the Environment card no longer offers to move it.\n`);
};

export const retireCommand = async (args, config) => {
    const { flags, rest } = parseArgs(COMMAND, args, { values: ["why", "wait"], repeated: ["by", "without"], switches: ["check", "keep"] });
    if (flags.check === true) {
        return check(rest);
    }
    const [block, ...extra] = rest;
    if (block === undefined || extra.length > 0) {
        return die(
            COMMAND,
            'name one block: `environment retire <block> --by <attr>[,<attr>] --why "…"`, `environment retire <block> --keep --why "…"`, or `environment retire --check` for all of them',
        );
    }
    if (flags.keep === true) {
        return keep(config, block, flags.why);
    }
    const replacedBy = listOf(flags.by);
    if (replacedBy.length === 0) {
        return die(
            COMMAND,
            `name the Nix profile's attributes that replace ${block}: --by <attr>[,<attr>] (\`environment nix list\` shows what it carries)`,
        );
    }
    const ask = { kind: "environment", tool: block, remove: true, replacedBy };
    const without = listOf(flags.without);
    if (without.length > 0) {
        ask.without = without;
    }
    await raise(COMMAND, ask, flags);
};
