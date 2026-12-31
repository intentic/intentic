import { checkField, clickRef, describeRef, focusField, pressEnterInField, selectRef, typeRich, typeValue } from "./in-page/index.js";
import { refIndex } from "./page.js";

// THE PAGE'S HALF OF EACH ACTION ON ONE ELEMENT (2026-11-30). An element is named the way the sandbox's browser tools name
// one, as a `target`: an [e…] reference from the last snapshot, or a CSS selector that matches exactly one element. A
// stale ref fails rather than acting on whatever sits in its slot now, and a selector matching several fails rather than
// picking one. Clicking, filling and selecting run the functions the owner's own browser runs (in-page/), as their source text; the
// scripts spelled here, for what only this driver does, are written without template literals, since each is embedded in one.

// Finds `el` from the target, or throws a sentence saying why not; `body` then acts on it.
const onTarget = (target: string, body: string): string => {
    const index = refIndex(target);
    const named = target.trim();
    const literal = JSON.stringify(named);
    const find =
        index >= 0
            ? `var refs = window.intenticPageRefs || [];
  var el = refs[${index}];
  if (!el || !el.isConnected) throw new Error(${JSON.stringify(`${named} is not on this page any more: take a new snapshot; the page has changed since the last one.`)});`
            : `var found;
  try { found = document.querySelectorAll(${literal}); }
  catch (error) { throw new Error(${JSON.stringify(`"${named}" is neither an [e…] reference from a snapshot nor a CSS selector this page can read.`)}); }
  if (found.length === 0) throw new Error(${JSON.stringify(`Nothing on this page matches "${named}": take a snapshot and use an [e…] reference from it.`)});
  if (found.length > 1) throw new Error(found.length + ${JSON.stringify(` elements match "${named}": make the selector match one, or use an [e…] reference from a snapshot.`)});
  var el = found[0];`;
    return `(function () {
  ${find}
  var name = ${literal};
  ${body}
})()`;
};

// Runs one of in-page's functions on the target: found as `el` above, given a ref of its own where it had none, and what the
// function refuses thrown under the name the caller used.
const onRef = (target: string, body: string): string =>
    onTarget(
        target,
        `var known = window.intenticPageRefs || (window.intenticPageRefs = []);
  var at = known.indexOf(el);
  var ref = 'e' + (at >= 0 ? at : known.push(el) - 1);
  var landed = function (result) { if (!result.ok) throw new Error(result.message.split(ref).join(name)); return result; };
  ${body}`,
    );

// One of in-page's functions called with values: an expression a driver runs in the page as it stands.
export const inPage = <Args extends unknown[]>(run: (...args: Args) => unknown, ...args: Args): string =>
    `(${run})(${args.map((arg) => JSON.stringify(arg) ?? `undefined`).join(`, `)})`;

export const describeScript = (target: string): string =>
    onRef(target, `var said = (${describeRef})(ref); return { name: said.name || name, sensitive: said.sensitive };`);

export const clickScript = (target: string): string => onRef(target, `landed((${clickRef})(ref));`);

// Focuses the field, puts the text in the way it takes one, reads it back, and presses Enter where asked; answers what the
// page made of the text, when it changed it. With `pin` (describeRef) it types into the element the person was asked about.
export const fillScript = (target: string, text: string, submit: boolean, pin?: string): string => {
    const literal = JSON.stringify(text);
    return onRef(
        target,
        `return (async function () {
    var field = landed(await (${focusField})(ref, ${JSON.stringify(pin) ?? `undefined`}));
    landed(field.rich ? (${typeRich})(${literal}) : (${typeValue})(${literal}));
    var held = landed(await (${checkField})(ref, ${literal}));
    ${submit ? `landed((${pressEnterInField})());` : ""}
    return held.note;
  })();`,
    );
};

// What a hover aims at: the element's centre in CSS pixels of the viewport once it is scrolled into view, and what is
// really on top there, since a hover lands on whatever covers the element, not on the element.
export interface HoverPoint {
    readonly x: number;
    readonly y: number;
    // The covering element, "div.cookie-banner", when something else is on top at that point.
    readonly covered: string | undefined;
}

export const hoverPointScript = (target: string): string =>
    onTarget(
        target,
        `el.scrollIntoView({block: 'center', inline: 'center'});
  var r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) throw new Error(name + ' takes up no space on the page (hidden or empty), so there is nothing to hover over.');
  var x = r.left + r.width / 2, y = r.top + r.height / 2;
  var top = document.elementFromPoint(x, y);
  var covered;
  if (top && top !== el && !el.contains(top) && !top.contains(el)) {
    covered = top.tagName.toLowerCase() + (top.id ? '#' + top.id : '') + (typeof top.className === 'string' && top.className.trim() ? '.' + top.className.trim().split(/\\s+/)[0] : '');
  }
  return { x: x, y: y, covered: covered };`,
    );

// The options picked, by what the dropdown shows for each.
export interface Selected {
    readonly picked: readonly string[];
}

export const selectScript = (target: string, values: readonly string[]): string =>
    onRef(target, `return { picked: landed((${selectRef})(ref, ${JSON.stringify(values)})).picked };`);

// The element itself, to be handed to DOM.setFileInputFiles by object id, once it is known to be a file input that takes
// `count` files.
export const fileInputScript = (target: string, count: number): string =>
    onTarget(
        target,
        `if (el.tagName !== 'INPUT' || el.type !== 'file') throw new Error(name + ' is a ' + el.tagName.toLowerCase() + ', not a file input: click it, and once the page asks for a file, answer that.');
  if (el.disabled) throw new Error(name + ' is disabled.');
  if (!el.multiple && ${count} > 1) throw new Error(name + ' takes one file, not ${count}.');
  return el;`,
    );

// What a wait found when it ended: whether each condition asked for held at that moment (null for one not asked).
export interface TextWait {
    readonly met: boolean;
    readonly textShown: boolean | null;
    readonly textGoneShown: boolean | null;
}

// Resolves once `text` is on the page and `textGone` is off it, or at `capMs` with how things stood. The page's text is
// what a person can read (innerText), matched without case and with runs of whitespace as one space, as Playwright's
// getByText does. Rechecked when the DOM changes, at most every 100 ms, and every 500 ms regardless, for a change that
// is only style.
export const textWaitScript = (text: string | undefined, textGone: string | undefined, capMs: number): string => `(function () {
  var norm = function (s) { return String(s).replace(/\\s+/g, ' ').trim().toLowerCase(); };
  var want = ${text === undefined ? "null" : `norm(${JSON.stringify(text)})`};
  var gone = ${textGone === undefined ? "null" : `norm(${JSON.stringify(textGone)})`};
  var check = function () {
    var page = norm(document.body ? document.body.innerText : '');
    var shown = want === null ? null : page.indexOf(want) >= 0;
    var goneShown = gone === null ? null : page.indexOf(gone) >= 0;
    return { met: shown !== false && goneShown !== true, textShown: shown, textGoneShown: goneShown };
  };
  var first = check();
  if (first.met) return first;
  return new Promise(function (resolve) {
    var done = false, pending = false;
    var finish = function (answer) {
      if (done) return;
      done = true;
      observer.disconnect();
      clearInterval(poll);
      clearTimeout(cap);
      resolve(answer);
    };
    var look = function () { pending = false; var now = check(); if (now.met) finish(now); };
    var observer = new MutationObserver(function () { if (!pending) { pending = true; setTimeout(look, 100); } });
    if (document.documentElement) observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
    // allow(product-polling): innerText also moves with what no mutation reports (a stylesheet arriving, layout); bounded by the caller's cap
    var poll = setInterval(look, 500);
    var cap = setTimeout(function () { finish(check()); }, ${Math.max(0, Math.round(capMs))});
  });
})()`;
