// A PRESS THAT STARTS AN AGENT SAYS WHICH MODEL IT RUNS ON, AND LETS IT BE ANOTHER. That is the run button's job
// (AgentRunButton, and StartAgentButton over it in the editor): the model on the button, the caret to change it, and the
// choice handed on to the run. A plain button on `startAgent(prompt)` runs the same turn and says neither; a dozen of them
// had grown before 2026-12-26. A press that only opens or fills a composer is not one: the model is read there.
//
// 1. In the editor, `startAgent` handed words and no run, and `startFix` handed no run.
// 2. An extension that opens the launch card (`chat.launchAgent`) and draws no AgentRunButton anywhere.
//
// A start that is no button's (a voice command, words another window sent) says so with `// allow(agent-runs): <reason>`.
import { closeOf, codeOf } from "./lib/code-mask.mjs";
import { TEST_FILE } from "./lib/repo.mjs";

const EDITOR = /^_editor\/web\/src\/.*\.(?:ts|vue)$/u;
const EXTENSION = /^(_extensions\/[^/]+\/)src\/.*\.(?:ts|vue)$/u;
// A bare call, not a member of that name (`seams.startAgent`) nor its own definition.
const STARTS = /(?<![.\w$])(startAgent|startFix)\(/gu;
const LAUNCHES = /\.launchAgent\(/gu;
const RUN_BUTTON = /<AgentRunButton\b/u;
// Where each takes the run it is started on.
const RUN_AT = { startAgent: 2, startFix: 1 };

// A bound attribute's own quotes would mask the call inside it, so a component is read with them blanked.
const readable = (path, text) => codeOf(path.endsWith(`.vue`) ? text.replaceAll(`"`, ` `) : text);

// The arguments of the call whose `(` is at `open`, split at its own commas in masked code.
const argsOf = (code, open) => {
    const close = closeOf(code, open);
    const inside = close === -1 ? `` : code.slice(open + 1, close);
    const args = [];
    let from = 0;
    for (let at = 0; at < inside.length; at++) {
        if (`([{`.includes(inside[at])) {
            at = Math.max(at, closeOf(inside, at));
        } else if (inside[at] === `,`) {
            args.push(inside.slice(from, at));
            from = at + 1;
        }
    }
    return [...args, inside.slice(from)].map((arg) => arg.trim()).filter((arg, index, all) => arg !== `` || index < all.length - 1);
};

const unsaid = (arg) => arg === undefined || arg === `undefined`;

const startsIn = (path, text) => {
    const code = readable(path, text);
    return [...code.matchAll(STARTS)].flatMap((match) => {
        const [, name] = match;
        const args = argsOf(code, match.index + match[0].length - 1);
        // Handed no words it opens a composer, which says the model itself.
        const runs = name === `startFix` ? args.length > 0 : !unsaid(args[0]);
        return runs && unsaid(args[RUN_AT[name]]) ? [{ index: match.index, why: `${name}() is handed no run, so nobody is told which model it starts on` }] : [];
    });
};

const launchesIn = (path, text, tree) => {
    const [, home] = EXTENSION.exec(path);
    const calls = [...readable(path, text).matchAll(LAUNCHES)];
    const drawn = () => tree.paths().some((other) => other.startsWith(home) && other.endsWith(`.vue`) && RUN_BUTTON.test(tree.read(other) ?? ``));
    return calls.length === 0 || drawn() ? [] : calls.map(({ index }) => ({ index, why: `launchAgent() in an extension that draws no AgentRunButton` }));
};

export const rules = [
    {
        id: `agent-runs`,
        subjects: (path) => (EDITOR.test(path) || EXTENSION.test(path)) && !TEST_FILE.test(path),
        crossFile: true,
        find: (text, path, { tree }) => (EDITOR.test(path) ? startsIn(path, text) : launchesIn(path, text, tree)),
        heading: `an agent started without saying which model it runs on: draw the press as <StartAgentButton> (<AgentRunButton> in an extension) and hand on the run it gives, or say why none can be picked with \`// allow(agent-runs): <reason>\``,
    },
];
