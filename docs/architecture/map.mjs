// A repository's map, drawn: groups of parts, one group, one part. Pure functions from repo.json to HTML, so the
// Documentation view and a website built from the same repository show the same picture. Nothing is measured and nothing
// runs in the browser: rows have fixed heights, so the wires between them are arithmetic.
//
// The source is `map/map.mjs` in intentic/extension-documentation. A repository that keeps a copy at
// docs/architecture/map.mjs gets it from `intentic-docs check --write`; edit it there, not in the copy.

// What keeps a map readable. `mapProblems` refuses anything past these.
/** @public */
export const LIMITS = { line: 12, asks: 6, verb: 5, facts: 3, fact: 16, parts: 7, groups: 7, columns: 3 };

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
        ...(PLACES.includes(group.place) ? [] : [`group ${group.id}: place is one of ${PLACES.join(`, `)}`]),
        ...(fits ? [] : [`group ${group.id} holds ${held} parts; a group a reader takes in at once holds 1 to ${LIMITS.parts}`]),
    ];
};

// Only a map with groups asks a part for its group and its line.
const placingProblems = (doc, part) => [
    ...lengthProblems(`part ${part.id}: oneLiner`, part.oneLiner, LIMITS.line),
    ...(groupOf(doc, part.group) === undefined ? [`part ${part.id} is in no group`] : []),
];

const factProblems = (part) => {
    const facts = list(part.facts);
    return [
        ...(facts.length > LIMITS.facts ? [`part ${part.id} has ${facts.length} facts, past ${LIMITS.facts}`] : []),
        ...facts.flatMap((fact, at) => lengthProblems(`part ${part.id}: fact ${at + 1}`, fact, LIMITS.fact)),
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

const wireProblems = (doc, ids, wire) => {
    const [from, says, to] = list(wire);
    return [
        ...lengthProblems(`wire ${from} → ${to}`, says, groupOf(doc, from) === undefined ? LIMITS.verb : LIMITS.line),
        ...[from, to].filter((end) => !ids.includes(end)).map((end) => `wire ${from} → ${to}: nothing is called "${end}"`),
    ];
};

/* Everything wrong with a map that can be read off the map alone. Whether its folders and pages exist is the caller's. */
export const mapProblems = (doc) => {
    const groups = groupsOf(doc);
    const parts = partsOf(doc);
    const ids = [...groups, ...parts].map(({ id }) => id);
    return [
        ...idProblems(ids),
        ...groups.flatMap((group) => groupProblems(doc, group)),
        ...(groups.length > LIMITS.groups ? [`${groups.length} groups, past ${LIMITS.groups}`] : []),
        ...(groups.length > 0 ? parts.flatMap((part) => placingProblems(doc, part)) : []),
        ...parts.flatMap(factProblems),
        ...homeProblems(parts),
        ...list(doc?.wires).flatMap((wire) => wireProblems(doc, ids, wire)),
    ];
};

// ---- drawing -----------------------------------------------------------------------------------------------------

// `href(kind, id)` answers where a link goes: kind is `group`, `part`, `task` or `code`. `data-to` carries the same as
// `kind:id`, for a surface that handles its own presses.
const link = (at, kind, id, cls, inner, style = ``) => `<a class="${cls}" href="${esc(at.href(kind, id))}" data-to="${kind}:${esc(id)}"${style}>${inner}</a>`;
const accent = (slot) => ` style="--acc:${slot === undefined || slot === `neutral` ? `var(--color-subtle)` : `var(--color-series-${slot})`}"`;
const accentOf = (doc, part) => accent(groupOf(doc, part.group)?.accent ?? part.accent);

const zone = (doc, at, group, cls = ``) =>
    `<section class="dm-zone ${cls}"${accent(group.accent)}>${link(at, `group`, group.id, `dm-head`, `<b>${esc(group.name)}</b><span>${esc(group.asks)}</span>`)}` +
    `<div class="dm-parts">${partsIn(doc, group.id)
        .map((part) => link(at, `part`, part.id, `dm-part`, esc(part.name)))
        .join(``)}</div></section>`;

/* What the arrow between two places says: the wire between a group in one and a group in the other. */
const between = (doc, from, to) => {
    const placed = (id, place) => groupOf(doc, id)?.place === place;
    return list(doc.wires).find(([a, , b]) => placed(a, from) && placed(b, to))?.[1];
};
const arrow = (says, cls) => (says === undefined ? `<div class="${cls}"></div>` : `<div class="${cls}"><span>${esc(says)}</span><i></i></div>`);

/* The whole map. With groups, each stands in its place; without, the components are one grid of tiles. */
export const overviewHtml = (doc, at) => {
    const groups = groupsOf(doc);
    if (groups.length === 0) {
        return `<div class="dm"><div class="dm-plain">${partsOf(doc)
            .map((part) => link(at, `part`, part.id, `dm-node`, `<b>${esc(part.name)}</b><span>${esc(part.oneLiner)}</span>`, accentOf(doc, part)))
            .join(``)}</div></div>`;
    }
    const placed = (place, cls) =>
        groups
            .filter((group) => group.place === place)
            .map((group) => zone(doc, at, group, cls))
            .join(``);
    const row = (place, cls = `dm-wide`) => placed(place, cls);
    const down = (from, to) => arrow(between(doc, from, to), `dm-down`);
    return (
        `<div class="dm"><div class="dm-map">${row(`top`)}${down(`top`, `center`)}` +
        `<div class="dm-col">${placed(`left`)}</div>${arrow(between(doc, `left`, `center`), `dm-across`)}<div class="dm-mid">${placed(`center`)}</div>` +
        `${arrow(between(doc, `center`, `right`), `dm-across`)}<div class="dm-col">${placed(`right`)}</div>` +
        `${down(`center`, `bottom`)}${row(`bottom`)}${row(`base`, `dm-wide dm-base`)}</div></div>`
    );
};

const height = (count, each, gap) => (count === 0 ? 0 : count * each + (count - 1) * gap);
/* The middle of the row at `index` in a column centred in a drawing `tall` high. */
const middle = (tall, count, index, each, gap) => (tall - height(count, each, gap)) / 2 + index * (each + gap) + each / 2;
const stack = (cls, items) => `<div class="dm-stack ${cls}">${items.join(``)}</div>`;

const NODE = 40;
const APART = 14;
const REACH = 128;
// An arrow turns within this much of the end it shares, then runs level under its words.
const BEND = 40;

const nameOf = (doc, end) => (partOf(doc, end) ?? groupOf(doc, end))?.name ?? end;

/* A group's own picture: columns read left to right, each arrow with its words over it, the group's own parts lit. The
   same thing in sentences goes with it, for a reader who cannot see it and for a width it does not fit. */
const pictureHtml = (doc, at, group) => {
    const columns = list(group.picture.columns);
    const wires = list(group.picture.wires);
    const tall = Math.max(...columns.map((column) => height(column.length, NODE, APART)));
    const y = (column, end) => middle(tall, column.length, column.indexOf(end), NODE, APART);
    const node = (end) => {
        const kind = partOf(doc, end) === undefined ? `group` : `part`;
        const cls = partOf(doc, end)?.group === group.id ? `dm-end dm-own` : `dm-end`;
        return knows(doc, end) ? link(at, kind, end, cls, esc(nameOf(doc, end)), ` tabindex="-1"`) : `<div class="${cls}">${esc(end)}</div>`;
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
    const across = columns.map((column, index) => (index === 0 ? `` : arrows(columns[index - 1], column)) + stack(``, column.map(node))).join(``);
    const said = wires.map(([from, says, to]) => `<li><b>${esc(nameOf(doc, from))}</b> ${esc(says)} <b>${esc(nameOf(doc, to))}</b></li>`).join(``);
    const tracks = columns.map(() => `minmax(0,1fr)`).join(` ${REACH}px `);
    return `<div class="dm-picture" aria-hidden="true" style="grid-template-columns:${tracks}">${across}</div><ul class="dm-said">${said}</ul>`;
};

/* One group: how its parts work together, then each of them with its sentence. */
export const groupHtml = (doc, at, id) => {
    const group = groupOf(doc, id);
    const parts = partsIn(doc, id).map((part) => `<li>${link(at, `part`, part.id, `dm-item`, `<b>${esc(part.name)}</b> <span>${esc(part.oneLiner)}</span>`)}</li>`);
    return `<div class="dm"${accent(group?.accent)}>${group?.picture === undefined ? `` : pictureHtml(doc, at, group)}<ul class="dm-list">${parts.join(``)}</ul></div>`;
};

const GAP = 8;
const SMALL = 32;
const BIG = 92;
const WIRE = 92;

/* One part between what points at it on the left and what it points at on the right, each wire with its verb. */
const around = (doc, at, part) => {
    const wires = list(doc.wires).filter(([a, , b]) => partOf(doc, a) !== undefined && partOf(doc, b) !== undefined && (a === part.id) !== (b === part.id));
    const left = [];
    const right = [];
    const said = new Map();
    for (const [a, verb, b] of wires) {
        const outer = a === part.id ? b : a;
        if (!said.has(outer)) {
            (a === part.id ? right : left).push(outer);
        }
        said.set(outer, [...new Set([...(said.get(outer) ?? []), verb])]);
    }
    const tall = Math.max(height(left.length, SMALL, GAP), height(right.length, SMALL, GAP), BIG);
    const y = (column, id) => middle(tall, column.length, column.indexOf(id), SMALL, GAP);
    const verbs = (id) => esc(said.get(id).join(`, `));
    const side = (column, isLeft) => {
        const paths = column.map((outer) => {
            const [from, to] = isLeft ? [y(column, outer), tall / 2] : [tall / 2, y(column, outer)];
            return `<path d="M0 ${from} C${WIRE / 2} ${from} ${WIRE / 2} ${to} ${WIRE} ${to}"/>`;
        });
        const words = column.map((outer) => `<span class="dm-verb" style="top:${y(column, outer)}px">${verbs(outer)}</span>`);
        return `<div class="dm-wires"><svg width="${WIRE}" height="${tall}" viewBox="0 0 ${WIRE} ${tall}" aria-hidden="true">${paths.join(``)}</svg>${words.join(``)}</div>`;
    };
    // The verb stands on the wire; where the drawing is too narrow for wires it stands beside the name instead.
    const small = (id) => {
        const outer = partOf(doc, id);
        return link(at, `part`, id, `dm-node dm-small`, `<b>${esc(outer.name)}</b><small aria-hidden="true">${verbs(id)}</small>`, accentOf(doc, outer));
    };
    const one = `<div class="dm-node dm-one"${accentOf(doc, part)}><b>${esc(part.name)}</b><span>${esc(part.oneLiner)}</span></div>`;
    return (
        `<div class="dm"><div class="dm-graph${left.length === 0 ? ` no-left` : ``}${right.length === 0 ? ` no-right` : ``}">` +
        `${stack(`dm-in`, left.map(small))}${side(left, true)}${stack(`dm-centre`, [one])}${side(right, false)}${stack(`dm-out`, right.map(small))}</div></div>`
    );
};

/* One part, what it is joined to and how, and the few facts worth knowing. */
export const partHtml = (doc, at, id) => {
    const part = partOf(doc, id);
    const facts = list(part?.facts);
    return (
        around(doc, at, part) +
        (facts.length === 0 ? `` : `<ul class="dm-facts"${accentOf(doc, part)}>${facts.map((fact) => `<li>${esc(fact)}</li>`).join(``)}</ul>`)
    );
};

/* The drawing's own styles, on the colour names the app and the website share. */
export const MAP_CSS = `
.dm{container-type:inline-size;font-size:13px;line-height:1.4;color:var(--color-content)}
.dm a{color:inherit;text-decoration:none}
.dm b{font-weight:600}
.dm a:focus-visible{outline:2px solid var(--color-link);outline-offset:1px}
.dm-map{display:grid;grid-template-columns:minmax(150px,1fr) 74px minmax(190px,1.5fr) 74px minmax(160px,1fr)}
.dm-zone{background:color-mix(in oklab,var(--acc) 9%,transparent);border-radius:12px;padding:10px 8px 8px;transition:background .15s}
.dm-zone:has(.dm-head:hover){background:color-mix(in oklab,var(--acc) 15%,transparent)}
.dm-head{display:block;padding:0 8px 6px}
.dm-head b{display:block;font-size:14.5px;color:color-mix(in oklab,var(--acc) 65%,var(--color-content))}
.dm-head span{display:block;font-size:12px;color:var(--color-muted)}
.dm-part{display:block;padding:4px 8px;border-radius:7px}
.dm-part:hover{background:var(--color-card)}
.dm-col{display:flex;flex-direction:column;gap:8px}
.dm-col .dm-zone{flex:1}
.dm-mid{display:flex;flex-direction:column;border-radius:14px;overflow:hidden;box-shadow:0 0 0 1px color-mix(in oklab,var(--color-series-2) 40%,transparent)}
.dm-mid .dm-zone{border-radius:0;flex:1}
.dm-mid .dm-zone+.dm-zone{background:color-mix(in oklab,var(--acc) 17%,transparent)}
.dm-wide{grid-column:1/-1;display:flex;align-items:center;gap:4px;padding:8px}
.dm-wide .dm-head{width:180px;flex:none;padding:0 8px}
.dm-wide .dm-parts{display:flex;flex-wrap:wrap;gap:4px}
.dm-base{margin-top:10px;background:none;box-shadow:inset 0 0 0 1px var(--color-line)}
.dm-across{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;padding:0 6px;font-size:11px;line-height:1.25;color:var(--color-muted);text-align:center}
.dm-across i{display:block;width:44px;height:1px;background:currentColor;position:relative;opacity:.7}
.dm-across i::after{content:"";position:absolute;right:0;top:-3px;width:6px;height:6px;border:solid;border-width:1px 1px 0 0;transform:rotate(45deg)}
.dm-down{grid-column:1/-1;display:flex;flex-direction:row-reverse;justify-content:center;align-items:center;gap:7px;height:34px;font-size:11px;color:var(--color-muted)}
.dm-down i{display:block;width:1px;height:20px;background:currentColor;position:relative;opacity:.7}
.dm-down i::after{content:"";position:absolute;left:-2.5px;bottom:0;width:6px;height:6px;border:solid;border-width:0 1px 1px 0;transform:rotate(45deg)}
.dm-picture{display:grid;align-items:center;margin-bottom:28px}
.dm-picture .dm-stack{gap:${APART}px}
.dm-end{box-sizing:border-box;display:flex;align-items:center;justify-content:center;height:${NODE}px;padding:0 10px;border-radius:10px;box-shadow:inset 0 0 0 1px color-mix(in oklab,var(--color-muted) 28%,transparent);font-size:14px;line-height:1.15;text-align:center;transition:box-shadow .15s}
.dm .dm-end{color:var(--color-muted)}
.dm .dm-own{background:var(--color-card);box-shadow:inset 0 0 0 1.5px color-mix(in oklab,var(--acc) 60%,transparent);font-weight:600;color:var(--color-content)}
.dm a.dm-end:hover{box-shadow:inset 0 0 0 1.5px var(--acc)}
.dm-arrows{position:relative}
.dm-arrows svg{display:block;opacity:.6}
.dm-arrows path{fill:none;stroke:var(--color-muted);stroke-width:1.2}
.dm-arrows span{position:absolute;box-sizing:border-box;padding:0 4px 4px;transform:translateY(-100%);font-size:12px;line-height:1.15;text-align:center;text-wrap:balance;color:var(--color-muted)}
.dm-said{position:absolute;width:1px;height:1px;margin:0;padding:0;overflow:hidden;clip-path:inset(50%);list-style:none;font-size:14px;line-height:1.5;color:var(--color-muted)}
.dm-said b{font-weight:600;color:var(--color-content)}
.dm-list{margin:0;padding:0;list-style:none}
.dm-list li{margin:0;border-top:1px solid var(--color-line)}
.dm-item{display:grid;grid-template-columns:minmax(150px,1fr) 3.4fr;gap:0 16px;padding:10px 8px;font-size:14px;transition:background .15s}
.dm-item:hover{background:color-mix(in oklab,var(--acc) 9%,transparent)}
.dm-item b{color:var(--color-content)}
.dm-item span{color:var(--color-muted)}
.dm-plain{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px}
.dm-graph{display:grid;grid-template-columns:minmax(120px,1fr) ${WIRE}px minmax(200px,1.7fr) ${WIRE}px minmax(120px,1fr);align-items:center}
.dm-graph.no-left{grid-template-columns:0 0 minmax(200px,1.7fr) ${WIRE}px minmax(120px,1fr)}
.dm-graph.no-right{grid-template-columns:minmax(120px,1fr) ${WIRE}px minmax(200px,1.7fr) 0 0}
.dm-graph.no-left.no-right{grid-template-columns:minmax(200px,420px)}
.no-left .dm-in,.no-left .dm-in+.dm-wires,.no-right .dm-out,.no-right .dm-centre+.dm-wires{overflow:hidden}
.no-left.no-right .dm-wires,.no-left.no-right .dm-in,.no-left.no-right .dm-out{display:none}
.dm-stack{display:flex;flex-direction:column;gap:${GAP}px;min-width:0}
.dm-node{display:block;box-sizing:border-box;background:var(--color-card);border-radius:10px;box-shadow:inset 0 0 0 1px var(--color-line);padding:9px 12px;overflow:hidden;transition:opacity .15s,box-shadow .15s}
a.dm-node:hover{box-shadow:inset 0 0 0 1.5px var(--acc)}
.dm-node b{display:flex;align-items:center;gap:8px;white-space:nowrap}
.dm-node b::before{content:"";flex:none;width:8px;height:8px;border-radius:50%;background:var(--acc)}
.dm-node span{display:block;margin-top:1px;font-size:12px;line-height:17px;color:var(--color-muted)}
.dm-small{height:${SMALL}px;padding:0 11px;box-shadow:none;background:color-mix(in oklab,var(--acc) 10%,transparent)}
.dm-small{display:flex;align-items:center;gap:7px}
.dm-small b{font-weight:500;font-size:12.5px}
.dm-small small{display:none;font-size:11.5px;color:var(--color-muted)}
.dm-out .dm-small small{order:-1}
.dm-one{height:${BIG}px;padding:0 16px;display:flex;flex-direction:column;justify-content:center;box-shadow:inset 0 0 0 1.5px var(--acc)}
.dm-one b{font-size:17px}
.dm-one span{margin-top:4px;font-size:13px;line-height:18px;color:var(--color-content)}
.dm-wires{position:relative}
.dm-wires svg{display:block}
.dm-wires path{fill:none;stroke:var(--color-muted);stroke-width:1.2;opacity:.45;transition:opacity .15s}
.dm-verb{position:absolute;left:50%;transform:translate(-50%,-50%);width:max-content;max-width:86px;padding:1px 4px;border-radius:6px;background:var(--dm-ground,var(--color-canvas));font-size:11px;line-height:1.15;text-align:center;color:var(--color-muted)}
.dm-facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:16px;margin:22px 0 0;padding:0;list-style:none;font-size:13px;line-height:1.45;color:var(--color-content)}
.dm-facts li{margin:0;padding:9px 0 0;border-top:2px solid var(--acc)}
@container (max-width:660px){
.dm-map{grid-template-columns:minmax(152px,1fr) 46px minmax(148px,1.1fr) 46px minmax(152px,1fr)}
.dm-map .dm-zone{padding-inline:4px}
.dm-map .dm-part,.dm-map .dm-head{padding-inline:7px}
.dm-map .dm-wide .dm-head{width:166px}
.dm-across{padding:0 2px;font-size:10.5px}
.dm-across i{width:34px}
}
@container (max-width:760px){
.dm-graph,.dm-graph.no-left,.dm-graph.no-right{grid-template-columns:1fr 1fr;gap:14px 10px;align-items:start}
.dm-graph .dm-wires,.dm-stack:empty{display:none}
.dm-graph .dm-centre,.no-left .dm-out,.no-right .dm-in{grid-column:1/-1}
.dm-centre{order:-1}
.dm-small small{display:block}
.dm-in::before,.dm-out::before{font-size:12px;color:var(--color-muted)}
.dm-in::before{content:"Comes from"}
.dm-out::before{content:"Goes to"}
}
@container (max-width:600px){
.dm-picture{display:none}
.dm-said{position:static;width:auto;height:auto;margin-bottom:20px;clip-path:none}
.dm-said li{margin:0;padding:3px 8px}
.dm-item{grid-template-columns:1fr}
}
@container (max-width:545px){
.dm-map{display:flex;flex-direction:column;gap:8px}
.dm-map .dm-zone{padding-inline:8px}
.dm-across,.dm-down{display:none}
.dm-base{margin-top:0}
.dm-wide{display:block}
.dm-map .dm-wide .dm-head{width:auto;padding-bottom:4px}
}
@container (max-width:460px){
.dm-graph .dm-stack{grid-column:1/-1}
}
`;
