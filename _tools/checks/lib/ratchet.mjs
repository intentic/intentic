import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isLinkedWorktree, root } from "./repo.mjs";

/* THE STANDING FINDINGS OF A CHECK THAT JUDGES THE WHOLE TREE (a cycle, a layer, dead code), which no single file answers
   for; a rule over one file keeps none, since the base commit holds them (file-rules.mjs). A check run reads its baseline
   and never writes it. Three explicit commands write one:
   - `--tighten` lowers every entry the tree has beaten to what the tree holds. CI runs it on main after each push
     (fixers.mjs `--only format`, ci.yml's autofix), so what a land shrank cannot grow back.
   - `--write-baseline --reason "<why>"` adopts the whole tree's findings, in the primary checkout only.
   - `layout.mjs --allow <dir> --reason "<why>"` records one key (`allowOne`).
   Growth is always declared: an entry raised by adoption or `--allow` carries its reason in the baseline. */

const argAfter = (flag) => {
    const at = process.argv.indexOf(flag);
    return at === -1 ? undefined : (process.argv[at + 1] ?? "");
};

// `--write-baseline` adopts the whole tree's findings; a caller exits 0 once every ratchet it runs has written.
export const ADOPTING = process.argv.includes("--write-baseline");

// The reason a deliberate growth is recorded with; required by every command that raises an entry.
const reasonGiven = () => {
    const reason = argAfter("--reason")?.trim();
    return reason === undefined || reason === "" || reason.startsWith("--") ? undefined : reason;
};

const fileOf = (name) => join(root, "_tools/checks/baselines", `${name}.json`);

const readBaseline = (name) => {
    const path = fileOf(name);
    return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
};

const sorted = (entries) => `${JSON.stringify(Object.fromEntries([...entries].sort(([a], [b]) => a.localeCompare(b))), null, 4)}\n`;

// A baseline with no entries is no file: a missing baseline reads as empty, so an empty one is only a file to keep.
const writeBaseline = (name, entries) => {
    const list = [...entries];
    if (list.length === 0) {
        rmSync(fileOf(name), { force: true });
        return;
    }
    writeFileSync(fileOf(name), sorted(list));
};

// An entry's allowance: a count; a reason alone, which allows one; or `{ count, why }`, a count raised on purpose.
export const allowanceOf = (value) => {
    if (value === undefined) {
        return 0;
    }
    if (typeof value === "number") {
        return value;
    }
    return typeof value === "string" ? 1 : value.count;
};

// The entry that allows `count` and keeps what `before` said about why; `reason` is recorded where the entry grows.
const entryOf = (before, count, reason) => {
    const why = typeof before === "string" ? before : typeof before === "object" ? before.why : undefined;
    const stated = count > allowanceOf(before) ? reason : why;
    if (stated === undefined) {
        return count;
    }
    return count === 1 ? stated : { count, why: stated };
};

// The baseline with every entry the tree has beaten lowered to what it holds, dropped at zero.
export const tightenedOf = (baseline, found) => {
    const next = { ...baseline };
    const lowered = [];
    for (const [key, value] of Object.entries(baseline)) {
        const now = found.get(key) ?? 0;
        if (now < allowanceOf(value)) {
            lowered.push(`${key}: ${allowanceOf(value)} → ${now}`);
            if (now === 0) {
                delete next[key];
            } else {
                next[key] = entryOf(value, now, undefined);
            }
        }
    }
    return { next, lowered };
};

// Adoption writes what the tree holds: an entry that grows takes the stated reason, one that did not keeps its own.
export const adoptedOf = (baseline, found, reason) => [...found].map(([key, count]) => [key, entryOf(baseline[key], count, reason)]);

const refuse = (message) => {
    console.error(message);
    process.exit(2);
};

const adopt = (check, name, found) => {
    // A worktree or CI runner holds somebody's unlanded work, and adopting it would pass that work off as the standing
    // backlog. Growth from a worktree is declared one key at a time, and rides the land that needs it.
    if (isLinkedWorktree() || process.env.CI !== undefined) {
        refuse(`${check}: --write-baseline adopts every finding in the tree, so it runs only in the primary checkout, not in a worktree or on CI`);
    }
    const reason = reasonGiven();
    if (reason === undefined) {
        refuse(`${check}: --write-baseline raises the baseline, so it needs --reason "<why this growth is right>"; the reason is recorded on every entry it raises`);
    }
    const before = readBaseline(name);
    const entries = adoptedOf(before, found, reason);
    writeBaseline(name, entries);
    const raised = entries.filter(([key, value]) => allowanceOf(value) > allowanceOf(before[key])).length;
    console.log(`${check}: baseline ${name}.json adopts ${found.size} entries, ${raised} of them raised because: ${reason}`);
};

/**
 * Findings per key in baselines/<name>.json may only shrink: growth is returned for the caller to refuse. Where the tree
 * beats the baseline a check run says so, and `--tighten` lowers it.
 */
export const ratchet = (check, name, found) => {
    if (ADOPTING) {
        adopt(check, name, found);
        return { grown: [] };
    }
    const baseline = readBaseline(name);
    const { next, lowered: beaten } = tightenedOf(baseline, found);
    if (beaten.length > 0 && process.argv.includes("--tighten")) {
        writeBaseline(name, Object.entries(next));
        console.log(`${check}: lowered baselines/${name}.json to what the tree holds (${beaten.join(", ")})`);
    } else if (beaten.length > 0) {
        console.log(`${check}: the tree beats baselines/${name}.json (${beaten.join(", ")}); CI lowers it on main after a push`);
    }
    const grown = [...found]
        .map(([key, count]) => ({ key, count, allowed: allowanceOf(baseline[key]) }))
        .filter(({ count, allowed }) => count > allowed);
    return { grown };
};

// Records one key at its current count, with the reason it may grow: the one deliberate growth, in a line a reviewer can
// see. Callable from a worktree, so the entry rides the land whose change needs it.
export const allowOne = (check, name, key, count) => {
    const reason = reasonGiven();
    if (reason === undefined) {
        refuse(`${check}: recording ${key} raises baselines/${name}.json, so it needs --reason "<why this growth is right>"`);
    }
    const baseline = readBaseline(name);
    writeBaseline(name, Object.entries({ ...baseline, [key]: entryOf(baseline[key], count, reason) }));
};
