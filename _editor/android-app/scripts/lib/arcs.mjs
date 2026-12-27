// An SVG arc's two flags are single digits, so a minifier packs them against what follows (`a7.8 7.8 0 00-1.8-1`).
// Android's path parser reads `00` as one number, finds six where an arc takes seven, and throws as the drawable loads,
// which takes the screen drawing it down. This writes each flag apart; every other command is left as it was.
const NUMBER = String.raw`[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?`;
const GAP = String.raw`[\s,]*`;
const ARC = new RegExp(`(${NUMBER})${GAP}(${NUMBER})${GAP}(${NUMBER})${GAP}([01])${GAP}([01])${GAP}(${NUMBER})${GAP}(${NUMBER})${GAP}`, `uy`);

const arcs = (run) => {
    const out = [];
    ARC.lastIndex = 0;
    let read = 0;
    for (let match = ARC.exec(run); match !== null; match = ARC.exec(run)) {
        out.push(match.slice(1).join(` `));
        read = ARC.lastIndex;
    }
    if (out.length === 0 || read !== run.length) {
        throw new Error(`not an arc's numbers: "${run}"`);
    }
    return out.join(` `);
};

/** `path` with every arc's flags written apart, as Android's parser needs them. */
export const spaceArcFlags = (path) => path.replace(/([aA])[\s,]*([^a-df-zA-DF-Z]*)/gu, (_, command, run) => `${command}${arcs(run)}`);
