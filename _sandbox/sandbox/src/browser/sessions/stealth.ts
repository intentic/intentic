import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { CAST_SCREEN_HEIGHT, CAST_SCREEN_WIDTH } from "../cast/display.js";
import type { BrowserFingerprint } from "./fingerprint.js";
import { statePath } from "../../state-paths.js";

// Stops WebRTC from bypassing a profile's SOCKS5 proxy over UDP STUN and leaking the sandbox's real public IP.
// Note: Chromium 156 ignores `--force-webrtc-ip-handling-policy`; `--webrtc-ip-handling-policy` is the effective flag.
export const WEBRTC_NO_LEAK_ARG = "--webrtc-ip-handling-policy=disable_non_proxied_udp";

// Init script run before a page's own scripts; patches the residual tells of a GPU-less container (WebGL vendor/renderer,
// hardwareConcurrency, deviceMemory, navigator.webdriver, unresized cast screen, 2D canvas and offline audio hashes)
// using the per-owner device from fingerprint.ts.
// Hand-written, no puppeteer-extra: every patched value must be one a real machine could produce, since an impossible
// value or detectable hook is a stronger tell than an unusual one.
// Shared by both launch paths (the owner's own login window and @playwright/mcp), which use one profile and must agree.
export const stealthInit = (fingerprint: BrowserFingerprint): string => `(() => {
  // Single WeakMap-backed Function.prototype.toString hook so patched methods have no own toString property and still
  // report [native code] through Function.prototype.toString.call(fn) and fn.toString.toString().
  const nativeSources = new WeakMap();
  const origFnToString = Function.prototype.toString;
  const asNative = (fn, name, length) => {
    try { Object.defineProperty(fn, 'name', { value: name, configurable: true }); } catch {}
    if (length !== undefined) {
      try { Object.defineProperty(fn, 'length', { value: length, configurable: true }); } catch {}
    }
    nativeSources.set(fn, 'function ' + name + '() { [native code] }');
    return fn;
  };
  const fnToString = asNative(function toString() {
    if (typeof this !== 'function') return origFnToString.call(this);
    const masked = nativeSources.get(this);
    return masked !== undefined ? masked : origFnToString.call(this);
  }, 'toString', 0);
  try {
    Object.defineProperty(Function.prototype, 'toString', {
      value: fnToString,
      writable: true,
      enumerable: false,
      configurable: true,
    });
  } catch {}

  const defineGetter = (proto, prop, getter) => {
    if (!proto) return;
    try {
      const desc = Object.getOwnPropertyDescriptor(proto, prop);
      Object.defineProperty(proto, prop, {
        get: asNative(getter, 'get ' + prop, 0),
        set: desc && desc.set,
        enumerable: desc ? desc.enumerable : true,
        configurable: true,
      });
    } catch {}
  };

  // Define on Navigator.prototype (never as own properties on navigator) so Object.getOwnPropertyNames(navigator) stays [].
  const navProto = typeof Navigator !== 'undefined' ? Navigator.prototype : null;
  if (navigator.webdriver !== false) {
    defineGetter(navProto, 'webdriver', function () { return false; });
  }
  // The container sees the HOST's cores, routinely 24-64; no laptop reports that.
  const cores = ${String(fingerprint.hardwareConcurrency)};
  defineGetter(navProto, 'hardwareConcurrency', function () { return cores; });
  const memory = ${String(fingerprint.deviceMemory)};
  defineGetter(navProto, 'deviceMemory', function () { return memory; });
  // Matches the context's own locale (both come from the same fingerprint); same frozen reference per call as Chromium.
  const languages = Object.freeze(${JSON.stringify(fingerprint.languages)});
  defineGetter(navProto, 'languages', function () { return languages; });
  try { if (!window.chrome) window.chrome = { runtime: {} }; } catch {}

  // WebGL vendor/renderer. Xvfb has no GPU, so Chromium reports SwiftShader, which is a server tell no desktop
  // shares. The replacement is an ANGLE-formatted pair as Chromium on Linux actually spells it.
  const glVendor = ${JSON.stringify(fingerprint.webglVendor)};
  const glRenderer = ${JSON.stringify(fingerprint.webglRenderer)};
  const debugExtContexts = new WeakSet();
  const patchGL = (proto) => {
    if (!proto || (!glVendor && !glRenderer)) return;
    const origGetExtension = proto.getExtension;
    if (typeof origGetExtension === 'function') {
      proto.getExtension = asNative(function getExtension(name) {
        const ext = origGetExtension.apply(this, arguments);
        if (ext && name === 'WEBGL_debug_renderer_info') debugExtContexts.add(this);
        return ext;
      }, 'getExtension', 1);
    }
    const origGetParameter = proto.getParameter;
    if (typeof origGetParameter === 'function') {
      proto.getParameter = asNative(function getParameter(param) {
        if (param === 37445 && glVendor && debugExtContexts.has(this)) return glVendor;
        if (param === 37446 && glRenderer && debugExtContexts.has(this)) return glRenderer;
        return origGetParameter.apply(this, arguments);
      }, 'getParameter', 1);
    }
  };
  try { patchGL(typeof WebGLRenderingContext !== 'undefined' ? WebGLRenderingContext.prototype : null); } catch {}
  try { patchGL(typeof WebGL2RenderingContext !== 'undefined' ? WebGL2RenderingContext.prototype : null); } catch {}

  // Screen & matchMedia. An unwatched Xvfb starts at the cast ceiling (3840x2400) with no panel, which stands out and
  // makes every profile report the same monitor. Only override while Xvfb is still at that sentinel and the window fits
  // inside the claimed screen, so viewer-resized screens and phone emulation stay untouched.
  const castW = ${String(CAST_SCREEN_WIDTH)};
  const castH = ${String(CAST_SCREEN_HEIGHT)};
  const fpScreen = ${JSON.stringify(fingerprint.screen)};
  const screenProto = typeof Screen !== 'undefined' ? Screen.prototype : null;
  const origScreenW = screenProto && Object.getOwnPropertyDescriptor(screenProto, 'width')?.get;
  const origScreenH = screenProto && Object.getOwnPropertyDescriptor(screenProto, 'height')?.get;
  const origAvailW = screenProto && Object.getOwnPropertyDescriptor(screenProto, 'availWidth')?.get;
  const origAvailH = screenProto && Object.getOwnPropertyDescriptor(screenProto, 'availHeight')?.get;
  const isUnresizedCast = () =>
    Boolean(origScreenW && origScreenH) &&
    origScreenW.call(window.screen) === castW &&
    origScreenH.call(window.screen) === castH &&
    window.outerWidth <= fpScreen.width &&
    window.outerHeight <= fpScreen.height;
  if (origScreenW && origScreenH && origAvailW && origAvailH) {
    defineGetter(screenProto, 'width', function () { return isUnresizedCast() ? fpScreen.width : origScreenW.call(this); });
    defineGetter(screenProto, 'height', function () { return isUnresizedCast() ? fpScreen.height : origScreenH.call(this); });
    defineGetter(screenProto, 'availWidth', function () { return isUnresizedCast() ? fpScreen.width : origAvailW.call(this); });
    defineGetter(screenProto, 'availHeight', function () { return isUnresizedCast() ? fpScreen.availHeight : origAvailH.call(this); });
  }
  if (typeof window.matchMedia === 'function') {
    const origMatchMedia = window.matchMedia;
    const deviceSizeRe = /\\(\\s*(?:(min|max)-)?device-(width|height)\\s*:\\s*([0-9.]+)px\\s*\\)/gi;
    window.matchMedia = asNative(function matchMedia(query) {
      if (typeof query !== 'string' || !isUnresizedCast()) return origMatchMedia.call(this, query);
      let changed = false;
      const rewritten = query.replace(deviceSizeRe, (_full, bound, axis, rawValue) => {
        changed = true;
        const target = Number(rawValue);
        const actual = axis.toLowerCase() === 'width' ? fpScreen.width : fpScreen.height;
        const mode = bound ? bound.toLowerCase() : '';
        const ok = mode === 'min' ? actual >= target : mode === 'max' ? actual <= target : actual === target;
        return ok ? '(min-width: 0px)' : '(min-width: 99999px)';
      });
      const mql = origMatchMedia.call(this, rewritten);
      if (!changed) return mql;
      try { Object.defineProperty(mql, 'media', { get: asNative(function () { return query; }, 'get media', 0), configurable: true }); } catch {}
      return mql;
    }, 'matchMedia', 1);
  }

  // Deterministic edge-only 2D canvas perturbation (per-profile color LUT, ±1 on a single RGB channel of ~50% of
  // opaque edge pixels). Solid fills, pure black/white, non-opaque pixels, alpha, and putImageData round-trips
  // stay exact; a 1px halo keeps sub-rect getImageData in agreement with full reads, toDataURL, toBlob and convertToBlob.
  const canvasSeed = ${String(fingerprint.canvasSeed >>> 0)};
  const MAX_CANVAS_PIXELS = 4000000;
  const MAX_PUT_RECTS = 64;
  const vectorCanvases = new WeakSet();
  const canvasContexts = new WeakMap();
  const putRects = new WeakMap();

  const pixelAdjustment = (r, g, b, a) => {
    // Only perturb opaque edge pixels: changing straight RGB when alpha < 255 can be rounded back by premultiplied-alpha
    // storage in putImageData/toDataURL, making toDataURL() and getImageData() disagree.
    if (a !== 255 || (r === 0 && g === 0 && b === 0) || (r === 255 && g === 255 && b === 255)) return null;
    let h = canvasSeed ^ Math.imul(r, 0x9e3779b1) ^ Math.imul(g, 0x85ebca6b) ^ Math.imul(b, 0xc2b2ae35) ^ Math.imul(a, 0x27d4eb2f);
    h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
    h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
    h = (h ^ (h >>> 16)) >>> 0;
    const mode = h & 3;
    if (mode > 1) return null;
    return [((h >>> 2) % 3), mode === 0 ? -1 : 1];
  };

  const isEdge = (raw, rw, rh, lx, ly) => {
    const idx = (ly * rw + lx) * 4;
    const r = raw[idx], g = raw[idx + 1], b = raw[idx + 2], a = raw[idx + 3];
    const diff = (nx, ny) => {
      const ni = (ny * rw + nx) * 4;
      return raw[ni] !== r || raw[ni + 1] !== g || raw[ni + 2] !== b || raw[ni + 3] !== a;
    };
    return (lx > 0 && diff(lx - 1, ly)) || (lx + 1 < rw && diff(lx + 1, ly)) || (ly > 0 && diff(lx, ly - 1)) || (ly + 1 < rh && diff(lx, ly + 1));
  };
  const inPutRect = (rects, cx, cy) => {
    if (!rects) return false;
    for (let i = 0; i < rects.length; i++) {
      const rc = rects[i];
      if (cx >= rc.x && cx < rc.x + rc.w && cy >= rc.y && cy < rc.y + rc.h) return true;
    }
    return false;
  };
  const perturbRegion = (dst, dstW, dstOx, dstOy, raw, rawX, rawY, rawW, rawH, ix0, iy0, ix1, iy1, rects) => {
    for (let cy = iy0; cy < iy1; cy++) {
      const ly = cy - rawY;
      const dy = cy - dstOy;
      for (let cx = ix0; cx < ix1; cx++) {
        if (inPutRect(rects, cx, cy)) continue;
        const lx = cx - rawX;
        if (!isEdge(raw, rawW, rawH, lx, ly)) continue;
        const ri = (ly * rawW + lx) * 4;
        const adj = pixelAdjustment(raw[ri], raw[ri + 1], raw[ri + 2], raw[ri + 3]);
        if (!adj) continue;
        const di = (dy * dstW + (cx - dstOx)) * 4 + adj[0];
        const next = dst[di] + adj[1];
        dst[di] = next < 0 ? 0 : next > 255 ? 255 : next;
      }
    }
  };
  const markVector = (ctx) => {
    const canvas = ctx && ctx.canvas;
    if (!canvas) return;
    vectorCanvases.add(canvas);
    canvasContexts.set(canvas, ctx);
    putRects.delete(canvas);
  };
  const recordPut = (canvas, x, y, w, h) => {
    if (!canvas || w <= 0 || h <= 0) return;
    if (x <= 0 && y <= 0 && x + w >= canvas.width && y + h >= canvas.height) {
      vectorCanvases.delete(canvas);
      putRects.delete(canvas);
      return;
    }
    let rects = putRects.get(canvas);
    if (!rects) { rects = []; putRects.set(canvas, rects); }
    if (rects.length >= MAX_PUT_RECTS) rects.shift();
    rects.push({ x, y, w, h });
  };
  const clonePerturbed = (canvas, makeCanvas, origGetImageData, origPutImageData) => {
    if (!vectorCanvases.has(canvas)) return null;
    const w = canvas.width, h = canvas.height;
    if (w <= 0 || h <= 0 || w * h > MAX_CANVAS_PIXELS) return null;
    const ctx = canvasContexts.get(canvas);
    if (!ctx) return null;
    const img = origGetImageData.call(ctx, 0, 0, w, h);
    const copy = new Uint8ClampedArray(img.data);
    perturbRegion(img.data, w, 0, 0, copy, 0, 0, w, h, 0, 0, w, h, putRects.get(canvas));
    const temp = makeCanvas(w, h);
    const tempCtx = temp.getContext('2d');
    if (!tempCtx) return null;
    origPutImageData.call(tempCtx, img, 0, 0);
    return temp;
  };

  const hook2D = (proto) => {
    if (!proto) return null;
    const origGet = proto.getImageData;
    const origPut = proto.putImageData;
    if (typeof origGet !== 'function' || typeof origPut !== 'function') return null;
    for (const method of ['fillText', 'strokeText', 'arc', 'arcTo', 'ellipse', 'bezierCurveTo', 'quadraticCurveTo', 'stroke', 'fill', 'drawImage']) {
      const orig = proto[method];
      if (typeof orig !== 'function') continue;
      proto[method] = asNative(function () {
        markVector(this);
        return orig.apply(this, arguments);
      }, method, orig.length);
    }
    const origFillRect = proto.fillRect;
    if (typeof origFillRect === 'function') {
      proto.fillRect = asNative(function fillRect() {
        if (typeof this.fillStyle !== 'string') markVector(this);
        return origFillRect.apply(this, arguments);
      }, 'fillRect', origFillRect.length);
    }
    const origClearRect = proto.clearRect;
    if (typeof origClearRect === 'function') {
      proto.clearRect = asNative(function clearRect(x, y, w, h) {
        const canvas = this && this.canvas;
        if (canvas && x <= 0 && y <= 0 && x + w >= canvas.width && y + h >= canvas.height) {
          vectorCanvases.delete(canvas);
          putRects.delete(canvas);
        }
        return origClearRect.apply(this, arguments);
      }, 'clearRect', origClearRect.length);
    }
    proto.putImageData = asNative(function putImageData(imageData, dx, dy, dirtyX, dirtyY, dirtyW, dirtyH) {
      const canvas = this && this.canvas;
      if (canvas && imageData) {
        if (arguments.length >= 7) {
          let rx = Math.trunc(dirtyX), ry = Math.trunc(dirtyY), rw = Math.trunc(dirtyW), rh = Math.trunc(dirtyH);
          if (rw < 0) { rx += rw; rw = -rw; }
          if (rh < 0) { ry += rh; rh = -rh; }
          const cx0 = Math.max(0, rx), cy0 = Math.max(0, ry);
          const cx1 = Math.min(imageData.width, rx + rw), cy1 = Math.min(imageData.height, ry + rh);
          recordPut(canvas, Math.trunc(dx) + cx0, Math.trunc(dy) + cy0, cx1 - cx0, cy1 - cy0);
        } else {
          recordPut(canvas, Math.trunc(dx), Math.trunc(dy), imageData.width, imageData.height);
        }
      }
      return origPut.apply(this, arguments);
    }, 'putImageData', origPut.length);
    proto.getImageData = asNative(function getImageData(sx, sy, sw, sh, settings) {
      const img = origGet.apply(this, arguments);
      const canvas = this && this.canvas;
      if (!canvas || !vectorCanvases.has(canvas)) return img;
      const cw = canvas.width, ch = canvas.height;
      if (cw <= 0 || ch <= 0 || cw * ch > MAX_CANVAS_PIXELS) return img;
      let nx = Math.trunc(sx), ny = Math.trunc(sy), nw = Math.trunc(sw), nh = Math.trunc(sh);
      if (nw < 0) { nx += nw; nw = -nw; }
      if (nh < 0) { ny += nh; nh = -nh; }
      const ix0 = Math.max(0, nx), iy0 = Math.max(0, ny);
      const ix1 = Math.min(cw, nx + nw), iy1 = Math.min(ch, ny + nh);
      if (ix0 >= ix1 || iy0 >= iy1) return img;
      const rects = putRects.get(canvas);
      if (nx === 0 && ny === 0 && nw === cw && nh === ch) {
        const copy = new Uint8ClampedArray(img.data);
        perturbRegion(img.data, cw, 0, 0, copy, 0, 0, cw, ch, 0, 0, cw, ch, rects);
        return img;
      }
      const rx0 = Math.max(0, ix0 - 1), ry0 = Math.max(0, iy0 - 1);
      const rx1 = Math.min(cw, ix1 + 1), ry1 = Math.min(ch, iy1 + 1);
      const raw = settings !== undefined
        ? origGet.call(this, rx0, ry0, rx1 - rx0, ry1 - ry0, settings)
        : origGet.call(this, rx0, ry0, rx1 - rx0, ry1 - ry0);
      perturbRegion(img.data, img.width, nx, ny, raw.data, rx0, ry0, raw.width, raw.height, ix0, iy0, ix1, iy1, rects);
      return img;
    }, 'getImageData', origGet.length);
    return { origGet, origPut };
  };
  let html2D = null;
  let offscreen2D = null;
  try { html2D = hook2D(typeof CanvasRenderingContext2D !== 'undefined' ? CanvasRenderingContext2D.prototype : null); } catch {}
  try { offscreen2D = hook2D(typeof OffscreenCanvasRenderingContext2D !== 'undefined' ? OffscreenCanvasRenderingContext2D.prototype : null); } catch {}

  const makeHtmlCanvas = (w, h) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  };
  if (typeof HTMLCanvasElement !== 'undefined' && html2D) {
    const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
    if (typeof origToDataURL === 'function') {
      HTMLCanvasElement.prototype.toDataURL = asNative(function toDataURL() {
        const temp = clonePerturbed(this, makeHtmlCanvas, html2D.origGet, html2D.origPut);
        return origToDataURL.apply(temp || this, arguments);
      }, 'toDataURL', origToDataURL.length);
    }
    const origToBlob = HTMLCanvasElement.prototype.toBlob;
    if (typeof origToBlob === 'function') {
      HTMLCanvasElement.prototype.toBlob = asNative(function toBlob() {
        const temp = clonePerturbed(this, makeHtmlCanvas, html2D.origGet, html2D.origPut);
        return origToBlob.apply(temp || this, arguments);
      }, 'toBlob', origToBlob.length);
    }
  }
  if (typeof OffscreenCanvas !== 'undefined' && offscreen2D) {
    const origConvert = OffscreenCanvas.prototype.convertToBlob;
    if (typeof origConvert === 'function') {
      OffscreenCanvas.prototype.convertToBlob = asNative(function convertToBlob() {
        const temp = clonePerturbed(this, (w, h) => new OffscreenCanvas(w, h), offscreen2D.origGet, offscreen2D.origPut);
        return origConvert.apply(temp || this, arguments);
      }, 'convertToBlob', origConvert.length);
    }
  }

  // Deterministic OfflineAudioContext perturbation: applies a tiny per-profile scale factor (2e-7..9e-7, below -120 dB)
  // once to rendered non-zero samples. Silent samples remain exact 0, user-created AudioBuffers stay untouched, and
  // startRendering(), oncomplete and addEventListener('complete') agree via WeakSet guarding.
  const audioSeed = ${String(fingerprint.audioSeed >>> 0)};
  const audioScale = 1 + ((audioSeed & 1) === 0 ? 1 : -1) * (2e-7 + ((audioSeed >>> 1) / 0x80000000) * 7e-7);
  const perturbedAudio = new WeakSet();
  const perturbAudioBuffer = (buffer) => {
    if (!buffer || perturbedAudio.has(buffer)) return;
    perturbedAudio.add(buffer);
    try {
      const channels = buffer.numberOfChannels;
      for (let c = 0; c < channels; c++) {
        const data = buffer.getChannelData(c);
        for (let i = 0; i < data.length; i++) {
          if (data[i] !== 0) data[i] *= audioScale;
        }
      }
    } catch {}
  };
  if (typeof OfflineAudioContext !== 'undefined') {
    const oacProto = OfflineAudioContext.prototype;
    const origStart = oacProto.startRendering;
    if (typeof origStart === 'function') {
      oacProto.startRendering = asNative(function startRendering() {
        const result = origStart.apply(this, arguments);
        return result && typeof result.then === 'function'
          ? result.then((buffer) => { perturbAudioBuffer(buffer); return buffer; })
          : result;
      }, 'startRendering', 0);
    }
    const oncompleteDesc = Object.getOwnPropertyDescriptor(oacProto, 'oncomplete');
    if (oncompleteDesc && oncompleteDesc.get && oncompleteDesc.set) {
      const origOnGet = oncompleteDesc.get;
      const origOnSet = oncompleteDesc.set;
      const rawHandlers = new WeakMap();
      Object.defineProperty(oacProto, 'oncomplete', {
        get: asNative(function getOncomplete() {
          return rawHandlers.has(this) ? rawHandlers.get(this) : origOnGet.call(this);
        }, 'get oncomplete', 0),
        set: asNative(function setOncomplete(handler) {
          if (typeof handler !== 'function') {
            rawHandlers.delete(this);
            return origOnSet.call(this, handler);
          }
          rawHandlers.set(this, handler);
          return origOnSet.call(this, function (event) {
            if (event && event.renderedBuffer) perturbAudioBuffer(event.renderedBuffer);
            return handler.call(this, event);
          });
        }, 'set oncomplete', 1),
        enumerable: oncompleteDesc.enumerable,
        configurable: true,
      });
    }
    const origAdd = EventTarget.prototype.addEventListener;
    const origRemove = EventTarget.prototype.removeEventListener;
    const wrappedComplete = new WeakMap();
    if (typeof origAdd === 'function' && typeof origRemove === 'function') {
      oacProto.addEventListener = asNative(function addEventListener(type, listener, options) {
        if (type !== 'complete' || !listener) return origAdd.apply(this, arguments);
        let map = wrappedComplete.get(this);
        if (!map) { map = new WeakMap(); wrappedComplete.set(this, map); }
        let wrapper = map.get(listener);
        if (!wrapper) {
          wrapper = function (event) {
            if (event && event.renderedBuffer) perturbAudioBuffer(event.renderedBuffer);
            return typeof listener === 'function' ? listener.call(this, event) : listener.handleEvent(event);
          };
          map.set(listener, wrapper);
        }
        return origAdd.call(this, type, wrapper, options);
      }, 'addEventListener', 2);
      oacProto.removeEventListener = asNative(function removeEventListener(type, listener, options) {
        const map = type === 'complete' && listener ? wrappedComplete.get(this) : undefined;
        const wrapper = map ? map.get(listener) : undefined;
        return origRemove.call(this, type, wrapper || listener, options);
      }, 'removeEventListener', 2);
    }
  }
})();
`;

// One script per profile owner, matching the profile dir; a shared file would leak one browser's device to all.
const stealthScriptPath = (root: string, owner: string): string => statePath(root, ".intentic/local/browser/", `${owner}.stealth.js`);

// Rewrites the owner's script to disk on every launch, so a derivation change lands without clearing state; returns the
// path for --init-script.
export const ensureStealthScript = async (root: string, owner: string, fingerprint: BrowserFingerprint): Promise<string> => {
    const path = stealthScriptPath(root, owner);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, stealthInit(fingerprint), { mode: 0o600 });
    return path;
};
