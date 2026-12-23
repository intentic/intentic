// A repository's map, drawn: groups of parts, one group, one part. Pure functions from repo.json to HTML, so the
// Documentation view and a website built from the same repository show the same picture. Nothing is measured and nothing
// runs in the browser: rows have fixed heights, so the wires between them are arithmetic, and pointing at a part lights
// its wires with CSS alone.
//
// The source is `map/map.mjs` in intentic/extension-documentation. A repository that keeps a copy at
// docs/architecture/map.mjs gets it from `intentic-docs check --write`; edit it there, not in the copy.

// What keeps a map readable. `mapProblems` refuses anything past these.
/** @public */
export const LIMITS = { line: 12, asks: 6, verb: 5, facts: 3, fact: 16, parts: 7, groups: 7 };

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

const groupProblems = (doc, group) => {
    const held = partsIn(doc, group.id).length;
    const fits = held > 0 && held <= LIMITS.parts;
    return [
        ...lengthProblems(`group ${group.id}: asks`, group.asks, LIMITS.asks),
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

const GAP = 8;
const SMALL = 32;
const ROW = 68;
const WIRE = 92;

const height = (count, each) => (count === 0 ? 0 : count * each + (count - 1) * GAP);

/* Parts in the middle, what points at them on the left, what they point at on the right. */
const graph = (doc, at, ids, one) => {
    const inside = new Set(ids);
    const wires = list(doc.wires).filter(([a, , b]) => partOf(doc, a) !== undefined && partOf(doc, b) !== undefined && inside.has(a) !== inside.has(b));
    const left = [];
    const right = [];
    for (const [a, , b] of wires) {
        const outer = inside.has(a) ? b : a;
        if (!left.includes(outer) && !right.includes(outer)) {
            (inside.has(a) ? right : left).push(outer);
        }
    }
    const mid = one ? 92 : ROW;
    const tall = Math.max(height(left.length, SMALL), height(right.length, SMALL), height(ids.length, mid));
    const y = (column, id, each) => (tall - height(column.length, each)) / 2 + column.indexOf(id) * (each + GAP) + each / 2;
    const near = new Map();
    const said = new Map();
    const touch = (a, b) => near.set(a, [...(near.get(a) ?? []), b]);
    const side = (column, isLeft) => {
        const paths = wires.flatMap(([a, verb, b]) => {
            const [inner, outer] = inside.has(a) ? [a, b] : [b, a];
            if (!column.includes(outer)) {
                return [];
            }
            touch(inner, outer);
            touch(outer, inner);
            said.set(outer, [...new Set([...(said.get(outer) ?? []), verb])]);
            const [from, to] = isLeft ? [y(column, outer, SMALL), y(ids, inner, mid)] : [y(ids, inner, mid), y(column, outer, SMALL)];
            return [`<path class="w-${inner} w-${outer}" d="M0 ${from} C${WIRE / 2} ${from} ${WIRE / 2} ${to} ${WIRE} ${to}"/>`];
        });
        const verbs = one ? column.map((outer) => `<span class="dm-verb" style="top:${y(column, outer, SMALL)}px">${esc(said.get(outer).join(`, `))}</span>`) : [];
        return `<div class="dm-wires"><svg width="${WIRE}" height="${tall}" viewBox="0 0 ${WIRE} ${tall}" aria-hidden="true">${paths.join(``)}</svg>${verbs.join(``)}</div>`;
    };
    const [into, out] = [side(left, true), side(right, false)];
    const beside = (id) => (near.get(id) ?? []).map((other) => ` by-${other}`).join(``);
    // The verb stands on the wire; where the drawing is too narrow for wires it stands beside the name instead.
    const small = (id) => {
        const part = partOf(doc, id);
        const verb = one ? `<small aria-hidden="true">${esc(said.get(id).join(`, `))}</small>` : ``;
        return link(at, `part`, id, `dm-node dm-small n-${id}${beside(id)}`, `<b>${esc(part.name)}</b>${verb}`, accentOf(doc, part));
    };
    const big = (id) => {
        const part = partOf(doc, id);
        const inner = `<b>${esc(part.name)}</b><span>${esc(part.oneLiner)}</span>`;
        return one
            ? `<div class="dm-node dm-one n-${id}"${accentOf(doc, part)}>${inner}</div>`
            : link(at, `part`, id, `dm-node dm-row n-${id}${beside(id)}`, inner, accentOf(doc, part));
    };
    // Pointing at a part leaves its own wires and neighbours lit and lets the rest recede.
    const lit = [...left, ...ids, ...right]
        .map((id) => `.dm-graph:has(.n-${id}:hover) path:not(.w-${id}),.dm-graph:has(.n-${id}:hover) .dm-node:not(.n-${id}):not(.by-${id}){opacity:.22}`)
        .join(``);
    const column = (cls, items) => `<div class="dm-stack ${cls}">${items.join(``)}</div>`;
    return (
        `<div class="dm"><div class="dm-graph${left.length === 0 ? ` no-left` : ``}${right.length === 0 ? ` no-right` : ``}">` +
        `${column(`dm-in`, left.map(small))}${into}${column(`dm-centre`, ids.map(big))}${out}${column(`dm-out`, right.map(small))}</div>${one ? `` : `<style>${lit}</style>`}</div>`
    );
};

/* One group: its parts, each with its sentence, between what they are joined to. */
export const groupHtml = (doc, at, id) =>
    graph(
        doc,
        at,
        partsIn(doc, id).map((part) => part.id),
        false,
    );

/* One part, what it is joined to and how, and the few facts worth knowing. */
export const partHtml = (doc, at, id) => {
    const part = partOf(doc, id);
    const facts = list(part?.facts);
    return (
        graph(doc, at, [id], true) +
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
.dm-row{height:${ROW}px;padding:0 12px;display:flex;flex-direction:column;justify-content:center}
.dm-small{height:${SMALL}px;padding:0 11px;box-shadow:none;background:color-mix(in oklab,var(--acc) 10%,transparent)}
.dm-small{display:flex;align-items:center;gap:7px}
.dm-small b{font-weight:500;font-size:12.5px}
.dm-small small{display:none;font-size:11.5px;color:var(--color-muted)}
.dm-out .dm-small small{order:-1}
.dm-one{height:92px;padding:0 16px;display:flex;flex-direction:column;justify-content:center;box-shadow:inset 0 0 0 1.5px var(--acc)}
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
.dm-row{height:auto;padding:10px 12px}
.dm-small small{display:block}
.dm-in::before,.dm-out::before{font-size:12px;color:var(--color-muted)}
.dm-in::before{content:"Comes from"}
.dm-out::before{content:"Goes to"}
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
