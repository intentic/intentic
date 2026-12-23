// A repository's map, drawn: the steps of one task, the groups of parts, one group, one part. Pure functions from
// repo.json to HTML, so the Documentation view and a website built from the same repository show the same picture.
// Nothing is measured and nothing runs in the browser: rows have fixed heights, so the wires between them are arithmetic.
//
// Every relation is written once, as a sentence: from, verb, to. A drawing shows it as an arrow with its verb, and the
// same sentences stand beside the drawing as text, which is what a screen reader, a phone and a Markdown copy get.
//
// The source is `map/map.mjs` in intentic/extension-documentation. A repository that keeps a copy at
// docs/architecture/map.mjs gets it from `intentic-docs check --write`; edit it there, not in the copy.

// What keeps a map readable. `mapProblems` refuses anything past these.
/** @public */
export const LIMITS = { line: 12, asks: 6, verb: 5, facts: 3, fact: 16, parts: 7, groups: 7, columns: 3, near: 6, steps: 6, words: 8 };

const PLACES = [`top`, `left`, `center`, `right`, `bottom`, `base`];
const SLUG = /^[a-z][a-z0-9-]*$/;
const words = (text) => text.trim().split(/\s+/).filter(Boolean).length;
const list = (value) => (Array.isArray(value) ? value : []);
const esc = (text) => String(text).replace(/&/g, `&amp;`).replace(/</g, `&lt;`).replace(/>/g, `&gt;`).replace(/"/g, `&quot;`);

/** @public */
export const groupsOf = (doc) => list(doc?.groups);
export const partsOf = (doc) => list(doc?.components);
/** @public */
export const partsIn = (doc, group) => partsOf(doc).filter((part) => part.group === group);
/** @public */
export const partOf = (doc, id) => partsOf(doc).find((part) => part.id === id);
/** @public */
export const groupOf = (doc, id) => groupsOf(doc).find((group) => group.id === id);

const lengthProblems = (what, text, limit) => {
    if (typeof text !== `string` || text.trim() === ``) {
        return [`${what} is missing`];
    }
    return words(text) > limit ? [`${what} is ${words(text)} words, past ${limit}: "${text}"`] : [];
};

const idProblems = (ids) =>
    ids.flatMap((id, at) => [
        ...(SLUG.test(id ?? ``) ? [] : [`"${id}" is not an id: lower-case letters, digits and dashes`]),
        ...(ids.indexOf(id) === at ? [] : [`"${id}" names two things`]),
    ]);

const knows = (doc, id) => partOf(doc, id) !== undefined || groupOf(doc, id) !== undefined;

// A group's picture is refused where it could not be read as sentences, or drawn without one arrow's words on another's.
const pictureProblems = (doc, group) => {
    if (group.picture === undefined) {
        return [];
    }
    const what = `group ${group.id}: picture`;
    const columns = list(group.picture.columns).map(list);
    const wires = list(group.picture.wires).map(list);
    const ends = columns.flat();
    const column = (end) => columns.findIndex((held) => held.includes(end));
    // How many arrows meet an end on the side this one is on.
    const leaving = (end) => wires.filter(([from]) => from === end).length;
    const arriving = (end) => wires.filter(([, , to]) => to === end).length;
    return [
        ...(columns.length >= 2 && columns.length <= LIMITS.columns ? [] : [`${what} has ${columns.length} columns; it reads across 2 or ${LIMITS.columns}`]),
        ...columns.filter((held) => held.length > LIMITS.parts).map((held) => `${what} stacks ${held.length} in one column, past ${LIMITS.parts}`),
        ...ends.filter((end, at) => ends.indexOf(end) !== at).map((end) => `${what} shows "${end}" twice`),
        ...ends.filter((end) => SLUG.test(end) && !knows(doc, end)).map((end) => `${what}: nothing is called "${end}"`),
        ...ends.filter((end) => leaving(end) + arriving(end) === 0).map((end) => `${what}: no arrow meets "${end}"`),
        ...wires.flatMap(([from, says, to]) => [
            ...lengthProblems(`${what}: ${from} → ${to}`, says, LIMITS.verb),
            ...(column(from) >= 0 && column(to) === column(from) + 1 ? [] : [`${what}: ${from} → ${to} does not lead from one column to the next`]),
            ...(leaving(from) > 1 && arriving(to) > 1 ? [`${what}: ${from} → ${to} shares both its ends with other arrows, so their words would meet`] : []),
        ]),
    ];
};

const groupProblems = (doc, group) => {
    const held = partsIn(doc, group.id).length;
    const fits = held > 0 && held <= LIMITS.parts;
    return [
        ...lengthProblems(`group ${group.id}: asks`, group.asks, LIMITS.asks),
        ...(group.oneLiner === undefined ? [] : lengthProblems(`group ${group.id}: oneLiner`, group.oneLiner, LIMITS.line)),
        ...pictureProblems(doc, group),
        ...factProblems(`group ${group.id}`, group.facts),
        ...(PLACES.includes(group.place) ? [] : [`group ${group.id}: place is one of ${PLACES.join(`, `)}`]),
        ...(fits ? [] : [`group ${group.id} holds ${held} parts; a group a reader takes in at once holds 1 to ${LIMITS.parts}`]),
    ];
};

// Only a map with groups asks a part for its group and its line.
const placingProblems = (doc, part) => [
    ...lengthProblems(`part ${part.id}: oneLiner`, part.oneLiner, LIMITS.line),
    ...(groupOf(doc, part.group) === undefined ? [`part ${part.id} is in no group`] : []),
];

const factProblems = (what, held) => {
    const facts = list(held);
    return [
        ...(facts.length > LIMITS.facts ? [`${what} has ${facts.length} facts, past ${LIMITS.facts}`] : []),
        ...facts.flatMap((fact, at) => lengthProblems(`${what}: fact ${at + 1}`, fact, LIMITS.fact)),
    ];
};

// A folder belongs to one part.
const homeProblems = (parts) => {
    const homes = new Map();
    return parts.flatMap((part) =>
        [...list(part.packages), ...list(part.areas)].flatMap((dir) => {
            const other = homes.get(dir);
            homes.set(dir, part.id);
            return other === undefined ? [] : [`${dir} is in both ${other} and ${part.id}`];
        }),
    );
};

const wireProblems = (doc, wire) => {
    const [from, says, to] = list(wire);
    const what = `wire ${from} → ${to}`;
    return [
        ...lengthProblems(what, says, LIMITS.verb),
        ...[from, to].filter((end) => SLUG.test(end) && !knows(doc, end)).map((end) => `${what}: nothing is called "${end}"`),
        ...(knows(doc, from) || knows(doc, to) ? [] : [`${what} joins nothing on the map`]),
    ];
};

/* What the wires say taken together: one sentence for a pair, and few enough around a part to take in at once. */
const wiringProblems = (doc) => {
    const wires = list(doc.wires).map(list);
    const pairs = wires.map(([from, , to]) => `${from} → ${to}`);
    const crowd = (part) =>
        [
            [`lead to`, wires.filter(([, , to]) => to === part.id).length],
            [`leave`, wires.filter(([from]) => from === part.id).length],
        ].filter(([, count]) => count > LIMITS.near);
    const loose = (part) => !wires.some(([from, , to]) => from === part.id || to === part.id);
    return [
        ...pairs.filter((pair, at) => pairs.indexOf(pair) !== at).map((pair) => `wire ${pair} is drawn twice`),
        ...partsOf(doc).flatMap((part) => crowd(part).map(([way, count]) => `${count} wires ${way} ${part.id}, past ${LIMITS.near}: join the lesser ones to its group`)),
        ...(wires.length === 0 ? [] : partsOf(doc).filter(loose).map((part) => `no wire meets part ${part.id}, so its page has no picture`)),
    ];
};

const entryProblems = (what, entries, limit) => [
    ...(entries.length > limit ? [`${entries.length} ${what}s, past ${limit}`] : []),
    ...entries.flatMap(({ name, says }) => [...lengthProblems(`${what} "${name}": its name`, name, 2), ...lengthProblems(`${what} "${name}"`, says, LIMITS.line)]),
];

/* The guides a map leads to, by id. Whether each exists is the caller's to check, as its folders are. */
export const guidesOf = (doc) => [
    ...new Set([
        ...list(doc?.start),
        ...partsOf(doc).flatMap((part) => list(part.tasks)),
        ...[...list(doc?.steps), ...list(doc?.words)].map(({ to }) => to).filter((to) => to !== undefined && !knows(doc, to)),
    ]),
];

/* Everything wrong with a map that can be read off the map alone. */
export const mapProblems = (doc) => {
    const groups = groupsOf(doc);
    const parts = partsOf(doc);
    const ids = [...groups, ...parts].map(({ id }) => id);
    return [
        ...idProblems(ids),
        ...groups.flatMap((group) => groupProblems(doc, group)),
        ...(groups.length > LIMITS.groups ? [`${groups.length} groups, past ${LIMITS.groups}`] : []),
        ...(groups.length > 0 ? parts.flatMap((part) => placingProblems(doc, part)) : []),
        ...parts.flatMap((part) => factProblems(`part ${part.id}`, part.facts)),
        ...homeProblems(parts),
        ...(doc?.oneLiner === undefined ? [] : lengthProblems(`the map's oneLiner`, doc.oneLiner, LIMITS.fact)),
        ...entryProblems(`step`, list(doc?.steps), LIMITS.steps),
        ...entryProblems(`word`, list(doc?.words), LIMITS.words),
        ...list(doc?.wires).flatMap((wire) => wireProblems(doc, wire)),
        ...wiringProblems(doc),
    ];
};

// ---- drawing -----------------------------------------------------------------------------------------------------

// `href(kind, id)` answers where a link goes: kind is `group`, `part`, `guide` or `code`. `data-to` carries the same as
// `kind:id`, for a surface that handles its own presses.
const link = (at, kind, id, cls, inner, attrs = ``) => `<a class="${cls}" href="${esc(at.href(kind, id))}" data-to="${kind}:${esc(id)}"${attrs}>${inner}</a>`;
const accent = (slot) => ` style="--acc:${slot === undefined || slot === `neutral` ? `var(--color-subtle)` : `var(--color-series-${slot})`}"`;
const accentOf = (doc, part) => accent(groupOf(doc, part.group)?.accent ?? part.accent);
const kindOf = (doc, id) => (partOf(doc, id) !== undefined ? `part` : groupOf(doc, id) !== undefined ? `group` : `guide`);
// An end that is plain words is written as it reads mid-sentence, and starts with a capital where it stands alone.
const nameOf = (doc, end) => (partOf(doc, end) ?? groupOf(doc, end))?.name ?? end.charAt(0).toUpperCase() + end.slice(1);

/* The wires as text. The drawing beside it is hidden from whoever reads this, so its links are here too; it stands out
   of sight until a keyboard reaches one, and in the drawing's place where that does not fit. */
const saidHtml = (doc, at, wires) => {
    const end = (id, plain) => (knows(doc, id) ? link(at, kindOf(doc, id), id, ``, `<b>${esc(nameOf(doc, id))}</b>`) : `<b>${esc(plain)}</b>`);
    return `<ul class="dm-said">${wires.map(([from, says, to]) => `<li>${end(from, nameOf(doc, from))} ${esc(says)} ${end(to, to)}</li>`).join(``)}</ul>`;
};

const rowsHtml = (rows) => `<ul class="dm-list">${rows.map((row) => `<li>${row}</li>`).join(``)}</ul>`;
// The colon is for whoever reads the row as text; the drawing sets the two apart by place.
const rowHtml = (name, says) => `<b>${esc(name)}</b><span class="dm-unseen">: </span><span>${esc(says)}</span>`;

/* One task from start to finish, each step a link to the page that owns it. */
export const stepsHtml = (doc, at) => {
    const steps = list(doc?.steps).map(({ name, says, to }) =>
        to === undefined ? `<div class="dm-step">${rowHtml(name, says)}</div>` : link(at, kindOf(doc, to), to, `dm-step`, rowHtml(name, says)),
    );
    return steps.length === 0 ? `` : `<div class="dm"${accent(`2`)}><ol class="dm-steps" style="--steps:${steps.length}">${steps.map((step) => `<li>${step}</li>`).join(``)}</ol></div>`;
};

/* The words a newcomer meets first, each with what it means. */
export const wordsHtml = (doc, at) => {
    const words = list(doc?.words).map(({ name, says, to }) =>
        to === undefined ? `<div class="dm-item">${rowHtml(name, says)}</div>` : link(at, kindOf(doc, to), to, `dm-item`, rowHtml(name, says)),
    );
    return words.length === 0 ? `` : `<div class="dm"${accent(`2`)}>${rowsHtml(words)}</div>`;
};

// The map shows names; what each part is goes with them out of sight, for whoever reads the page as text.
const zone = (doc, at, group, cls) =>
    `<section class="dm-zone ${cls}"${accent(group.accent)}>${link(at, `group`, group.id, `dm-head`, rowHtml(group.name, group.asks))}` +
    `<ul class="dm-parts">${partsIn(doc, group.id)
        .map((part) => `<li>${link(at, `part`, part.id, `dm-part`, esc(part.name))}<span class="dm-unseen">: ${esc(part.oneLiner)}</span></li>`)
        .join(``)}</ul></section>`;

/* The whole map. With groups, each stands in its place, in the order the map names them; without, the components are one
   grid of tiles. */
export const overviewHtml = (doc, at) => {
    const groups = groupsOf(doc);
    if (groups.length === 0) {
        return `<div class="dm"><div class="dm-plain">${partsOf(doc)
            .map((part) => link(at, `part`, part.id, `dm-node`, rowHtml(part.name, part.oneLiner), accentOf(doc, part)))
            .join(``)}</div></div>`;
    }
    const placeOf = (id) => groupOf(doc, id)?.place;
    const between = list(doc.wires).filter(([from, , to]) => placeOf(from) !== undefined && placeOf(to) !== undefined);
    const places = [...new Set(groups.map(({ place }) => place))].map((place) => {
        const cls = [`top`, `bottom`, `base`].includes(place) ? `dm-wide` : ``;
        const held = groups.filter((group) => group.place === place);
        return `<div class="dm-place dm-${place}">${held.map((group) => zone(doc, at, group, cls)).join(``)}</div>`;
    });
    const arrows = [
        [`top`, `center`, `dm-down dm-from-top`],
        [`left`, `center`, `dm-across dm-from-left`],
        [`center`, `right`, `dm-across dm-from-center`],
        [`center`, `bottom`, `dm-down dm-to-bottom`],
    ].flatMap(([from, to, cls]) => {
        const says = between.find(([a, , b]) => placeOf(a) === from && placeOf(b) === to)?.[1];
        return says === undefined ? [] : [`<div class="${cls}" aria-hidden="true"><span>${esc(says)}</span><i></i></div>`];
    });
    return `<div class="dm">${between.length === 0 ? `` : saidHtml(doc, at, between)}<div class="dm-map">${places.join(``)}${arrows.join(``)}</div></div>`;
};

const NODE = 40;
const APART = 14;
const REACH = 128;
// An arrow turns within this much of the end it shares, then runs level under its words.
const BEND = 40;

const height = (count) => count * NODE + (count - 1) * APART;
/* The middle of the row at `index` in a column centred in a drawing `tall` high. */
const middle = (tall, count, index) => (tall - height(count)) / 2 + index * (NODE + APART) + NODE / 2;

/* Sentences drawn: columns read left to right, each arrow with its verb over it, what the page is about lit. */
const pictureHtml = (doc, at, { columns, wires }, lit) => {
    const tall = Math.max(...columns.map((column) => height(column.length)));
    const y = (column, end) => middle(tall, column.length, column.indexOf(end));
    const node = (end) => {
        const cls = lit(end) ? `dm-end dm-own` : `dm-end`;
        return knows(doc, end) ? link(at, kindOf(doc, end), end, cls, esc(nameOf(doc, end)), ` tabindex="-1"`) : `<div class="${cls}">${esc(nameOf(doc, end))}</div>`;
    };
    const arrows = (from, to) => {
        const here = wires.filter(([a, , b]) => from.includes(a) && to.includes(b));
        const drawn = here.map(([a, says, b]) => {
            const [y1, y2] = [y(from, a), y(to, b)];
            // The words stand by the end this arrow has to itself.
            const fans = here.filter(([other]) => other === a).length > 1;
            const [bend, level, left] = fans ? [0, y2, BEND] : [REACH - BEND, y1, 0];
            const turn = `C${bend + BEND / 2} ${y1} ${bend + BEND / 2} ${y2} ${bend + BEND} ${y2}`;
            return {
                path: `<path d="M0 ${y1}H${bend}${turn}H${REACH}"/>`,
                words: `<span style="top:${level}px;left:${left}px;width:${REACH - BEND}px">${esc(says)}</span>`,
            };
        });
        const heads = [...new Set(here.map(([, , b]) => y(to, b)))].map((tip) => `<path d="M${REACH - 7} ${tip - 4}L${REACH - 1} ${tip}L${REACH - 7} ${tip + 4}"/>`);
        return (
            `<div class="dm-arrows"><svg width="${REACH}" height="${tall}" viewBox="0 0 ${REACH} ${tall}">${drawn.map(({ path }) => path).join(``)}${heads.join(``)}</svg>` +
            `${drawn.map(({ words: says }) => says).join(``)}</div>`
        );
    };
    const across = columns.map((column, index) => `${index === 0 ? `` : arrows(columns[index - 1], column)}<div class="dm-stack">${column.map(node).join(``)}</div>`);
    // As wide as in a picture of three columns, so a part looks the same on every page.
    const track = `calc((100% - ${(LIMITS.columns - 1) * REACH}px)/${LIMITS.columns})`;
    const tracks = columns.map(() => track).join(` ${REACH}px `);
    return `<div class="dm-picture" aria-hidden="true" style="grid-template-columns:${tracks}">${across.join(``)}</div>${saidHtml(doc, at, wires)}`;
};

/* One group: how its parts work together, then each of them with its sentence. */
export const groupHtml = (doc, at, id) => {
    const group = groupOf(doc, id);
    const parts = partsIn(doc, id);
    const picture = group?.picture === undefined ? `` : pictureHtml(doc, at, group.picture, (end) => partOf(doc, end)?.group === id);
    return `<div class="dm"${accent(group?.accent)}>${picture}${rowsHtml(parts.map((part) => link(at, `part`, part.id, `dm-item`, rowHtml(part.name, part.oneLiner))))}</div>`;
};

/* One part between what leads to it and what it leads to. A neighbour joined both ways stands on both sides, so no arrow
   says two things. */
export const partHtml = (doc, at, id) => {
    const into = list(doc.wires).filter(([, , to]) => to === id);
    const out = list(doc.wires).filter(([from]) => from === id);
    const columns = [into.map(([from]) => from), [id], out.map(([, , to]) => to)].filter((column) => column.length > 0);
    return columns.length === 1 ? `` : `<div class="dm"${accentOf(doc, partOf(doc, id))}>${pictureHtml(doc, at, { columns, wires: [...into, ...out] }, (end) => end === id)}</div>`;
};

/* The drawing's own styles, on the colour names the app and the website share. */
export const MAP_CSS = `
.dm{container-type:inline-size;font-size:14px;line-height:1.4;color:var(--color-content)}
.dm a{color:inherit;text-decoration:none}
.dm b{font-weight:600}
.dm a:focus-visible{outline:2px solid var(--color-link);outline-offset:1px}
.dm :is(ul,ol){margin:0;padding:0;list-style:none}
.dm li{position:relative;margin:0}
.dm-unseen,.dm-said:not(:focus-within){position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.dm .dm-said{margin-bottom:20px;color:var(--color-muted)}
.dm-said li{padding:3px 0}
.dm-said b{color:var(--color-content)}
.dm-steps{display:grid;grid-template-columns:repeat(var(--steps),minmax(0,1fr));gap:0 30px}
.dm-step{display:block}
.dm-step b,.dm-end{box-sizing:border-box;display:flex;align-items:center;justify-content:center;height:${NODE}px;padding:0 10px;border-radius:10px;font-size:14px;line-height:1.15;text-align:center;transition:box-shadow .15s}
.dm-step b,.dm .dm-own{background:var(--color-card);box-shadow:inset 0 0 0 1.5px color-mix(in oklab,var(--acc) 60%,transparent);font-weight:600;color:var(--color-content)}
.dm-step span{display:block;margin-top:8px;text-align:center;text-wrap:balance;color:var(--color-muted)}
.dm a.dm-step:hover b,.dm a.dm-end:hover{box-shadow:inset 0 0 0 1.5px var(--acc)}
.dm-steps li+li::before{content:"";position:absolute;right:calc(100% + 5px);top:19.5px;width:20px;height:1.2px;background:var(--color-muted);opacity:.6}
.dm-steps li+li::after{content:"";position:absolute;right:calc(100% + 5px);top:17px;width:6px;height:6px;border:solid var(--color-muted);border-width:1.2px 1.2px 0 0;opacity:.6;transform:rotate(45deg)}
.dm-map{display:grid;grid-template:"top top top top top" "t t t t t" "left l center r right" "b b b b b" "bottom bottom bottom bottom bottom" "base base base base base" / minmax(150px,1fr) 74px minmax(190px,1.5fr) 74px minmax(160px,1fr)}
.dm-place{display:flex;flex-direction:column;gap:8px}
.dm-top{grid-area:top}
.dm-left{grid-area:left}
.dm-center{grid-area:center}
.dm-right{grid-area:right}
.dm-bottom{grid-area:bottom}
.dm-base{grid-area:base;margin-top:10px}
.dm-zone{flex:1;background:color-mix(in oklab,var(--acc) 9%,transparent);border-radius:12px;padding:10px 8px 8px;transition:background .15s}
.dm-zone:has(.dm-head:hover){background:color-mix(in oklab,var(--acc) 15%,transparent)}
.dm-head{display:block;padding:0 8px 6px}
.dm-head b{display:block;font-size:14.5px;color:color-mix(in oklab,var(--acc) 65%,var(--color-content))}
.dm-head span{display:block;font-size:12px;color:var(--color-muted)}
.dm-part{display:block;padding:4px 8px;border-radius:7px;font-size:13px}
.dm-part:hover{background:var(--color-card)}
.dm-center{gap:0;border-radius:14px;overflow:hidden;box-shadow:0 0 0 1px color-mix(in oklab,var(--color-series-2) 40%,transparent)}
.dm-center .dm-zone{border-radius:0}
.dm-center .dm-zone+.dm-zone{background:color-mix(in oklab,var(--acc) 17%,transparent)}
.dm-wide{display:flex;align-items:center;gap:4px;padding:8px}
.dm-wide .dm-head{width:180px;flex:none;padding:0 8px}
.dm-wide .dm-parts{display:flex;flex-wrap:wrap;gap:4px}
.dm-base .dm-zone{background:none;box-shadow:inset 0 0 0 1px var(--color-line)}
.dm-across,.dm-down{display:flex;align-items:center;justify-content:center;font-size:12px;line-height:1.25;color:var(--color-muted)}
.dm-across{flex-direction:column;gap:4px;padding:0 6px;text-align:center}
.dm-from-left{grid-area:l}
.dm-from-center{grid-area:r}
.dm-across i{display:block;width:44px;height:1px;background:currentColor;position:relative;opacity:.7}
.dm-across i::after{content:"";position:absolute;right:0;top:-3px;width:6px;height:6px;border:solid;border-width:1px 1px 0 0;transform:rotate(45deg)}
.dm-down{flex-direction:row-reverse;gap:7px;height:34px}
.dm-from-top{grid-area:t}
.dm-to-bottom{grid-area:b}
.dm-down i{display:block;width:1px;height:20px;background:currentColor;position:relative;opacity:.7}
.dm-down i::after{content:"";position:absolute;left:-2.5px;bottom:0;width:6px;height:6px;border:solid;border-width:0 1px 1px 0;transform:rotate(45deg)}
.dm-picture{display:grid;align-items:center;padding-top:12px;margin-bottom:28px}
.dm-stack{display:flex;flex-direction:column;gap:${APART}px;min-width:0}
.dm-end{box-shadow:inset 0 0 0 1px color-mix(in oklab,var(--color-muted) 28%,transparent)}
.dm .dm-end:not(.dm-own){color:var(--color-muted)}
.dm-arrows{position:relative}
.dm-arrows svg{display:block;opacity:.6}
.dm-arrows path{fill:none;stroke:var(--color-muted);stroke-width:1.2}
.dm-arrows span{position:absolute;box-sizing:border-box;padding:0 4px 4px;transform:translateY(-100%);font-size:12px;line-height:1.15;text-align:center;text-wrap:balance;color:var(--color-muted)}
.dm-list li{border-top:1px solid var(--color-line)}
.dm-item{display:grid;grid-template-columns:minmax(150px,1fr) 3.4fr;gap:0 16px;padding:10px 8px;transition:background .15s}
a.dm-item:hover{background:color-mix(in oklab,var(--acc) 9%,transparent)}
.dm-item b{color:var(--color-content)}
.dm-item span{color:var(--color-muted)}
.dm-plain{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px}
.dm-node{display:block;box-sizing:border-box;background:var(--color-card);border-radius:10px;box-shadow:inset 0 0 0 1px var(--color-line);padding:9px 12px;transition:box-shadow .15s}
a.dm-node:hover{box-shadow:inset 0 0 0 1.5px var(--acc)}
.dm-node b{display:flex;align-items:center;gap:8px}
.dm-node b::before{content:"";flex:none;width:8px;height:8px;border-radius:50%;background:var(--acc)}
.dm-node span{display:block;margin-top:1px;color:var(--color-muted)}
@container (max-width:660px){
.dm-map{grid-template-columns:minmax(152px,1fr) 46px minmax(148px,1.1fr) 46px minmax(152px,1fr)}
.dm-map .dm-zone{padding-inline:4px}
.dm-map :is(.dm-part,.dm-head){padding-inline:7px}
.dm-map .dm-wide .dm-head{width:166px}
.dm-across{padding:0 2px;font-size:11px}
.dm-across i{width:34px}
.dm-steps{grid-template-columns:1fr;gap:12px}
.dm-step{display:grid;grid-template-columns:96px 1fr;align-items:center;gap:14px}
.dm-step span{margin:0;text-align:left}
.dm-steps li+li::before,.dm-steps li+li::after{display:none}
}
@container (max-width:600px){
.dm-picture{display:none}
.dm-picture+.dm-said{position:static;width:auto;height:auto;clip-path:none;white-space:normal}
.dm-item{grid-template-columns:1fr}
}
@container (max-width:545px){
.dm .dm-said:not(:focus-within){position:static;width:auto;height:auto;clip-path:none;white-space:normal}
.dm-map{display:flex;flex-direction:column;gap:8px}
.dm-map .dm-zone{padding-inline:8px}
.dm-across,.dm-down{display:none}
.dm-base{margin-top:0}
.dm-wide{display:block}
.dm-map .dm-wide .dm-head{width:auto;padding-bottom:4px}
}
`;
