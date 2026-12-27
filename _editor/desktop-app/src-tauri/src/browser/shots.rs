//! WHAT A PICTURE OF THE SCREEN KNOWS OF THE PAGES ON IT (shell/capture.rs): where the tabs in front are, where the parts of a
//! page are, so that a frame lands on a picture or a table by itself, and a page as a picture from its top to its end.
//!
//! Of a page only places are read, none of what it says, and nothing is kept.

use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use super::stage::Place;
use super::view::View;
use super::{pages, view_of, Browser};

/// A tab in front on a strip.
#[derive(Debug, Clone, PartialEq)]
pub struct Pane {
    pub tab: u32,
    pub title: String,
    pub place: Place,
}

/// The tabs in front on the strip of `label`, left to right, in the pixels of its window, which is `width` of them wide.
pub fn panes(app: &AppHandle, label: &str, width: f64) -> Vec<Pane> {
    let browser = app.state::<Browser>();
    let hosts = browser.hosts();
    let Some(host) = hosts.get(label) else {
        return Vec::new();
    };
    let Some(place) = host.stage.place() else {
        return Vec::new();
    };
    let (tabs, shares): (Vec<u32>, Vec<f64>) = host.tabs.panes().into_iter().unzip();
    let places = place.over(width).panes(&shares);
    let pane = |(tab, place): (u32, Place)| Pane {
        tab,
        title: host
            .tabs
            .get(tab)
            .and_then(|tab| tab.title.clone())
            .unwrap_or_default(),
        place,
    };
    tabs.into_iter().zip(places).map(pane).collect()
}

/// The parts of a page a person would take a picture of, in the page's own pixels.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Parts {
    /// How wide the page is drawn.
    pub width: f64,
    /// It goes on past what is on the screen, and there is a picture of all of it to be had ([`whole`]).
    pub tall: bool,
    /// Each one's left, top, width and height.
    pub places: Vec<[f64; 4]>,
}

/// What draws something of its own (a picture, a table, a card with a ground or a line round it), is on the screen and is in
/// front there. Capped, so a page of a hundred thousand elements is no slower to answer than one of a few thousand.
const PARTS: &str = r#"
const [W, H] = [innerWidth, innerHeight];
const DRAWS = new Set("IMG PICTURE VIDEO CANVAS SVG TABLE PRE FIGURE BLOCKQUOTE ARTICLE SECTION ASIDE NAV HEADER FOOTER MAIN FORM DIALOG IFRAME BUTTON INPUT TEXTAREA SELECT H1 H2 H3 P LI UL OL TR".split(" "));
const found = new Map();
let left = 6000;
const isPlate = (style) =>
    (style.backgroundColor !== "rgba(0, 0, 0, 0)" && style.backgroundColor !== "transparent") ||
    style.backgroundImage !== "none" || style.boxShadow !== "none" || parseFloat(style.borderTopWidth) > 0;
const inFront = (root, at, x, y) => {
    let hit = root.elementFromPoint(x, y);
    return hit !== null && (at === hit || at.contains(hit) || hit.contains(at) && hit.tagName === "SVG");
};
const walk = (root) => {
    for (const at of root.querySelectorAll("*")) {
        if (left-- <= 0) return;
        if (at.shadowRoot) walk(at.shadowRoot);
        const box = at.getBoundingClientRect();
        if (box.width < 24 || box.height < 16 || box.right <= 0 || box.bottom <= 0 || box.left >= W || box.top >= H) continue;
        const tag = at.tagName.toUpperCase();
        if (at.ownerSVGElement) continue;
        const style = getComputedStyle(at);
        if (style.visibility !== "visible" || style.opacity === "0") continue;
        if (!DRAWS.has(tag) && !isPlate(style)) continue;
        const [x, y] = [Math.max(0, box.left), Math.max(0, box.top)];
        const [w, h] = [Math.min(W, box.right) - x, Math.min(H, box.bottom) - y];
        const key = [x, y, w, h].map(Math.round).join();
        if (found.has(key) || w < 24 || h < 16) continue;
        if (!inFront(root, at, x + w / 2, y + h / 2) && !inFront(root, at, x + 3, y + 3)) continue;
        found.set(key, [x, y, w, h]);
    }
};
walk(document);
const page = document.scrollingElement ?? document.documentElement;
return JSON.stringify({ width: W, tall: page.scrollHeight > H * 1.15, places: [...found.values()].slice(0, 900) });
"#;

/// A page that is busy is not waited for: the frame snaps to the tab as a whole.
const SAYS_WITHIN: Duration = Duration::from_millis(700);

pub async fn parts(app: &AppHandle, tab: u32) -> Option<Parts> {
    let page = view_of(app, tab)?;
    let (say, heard) = tokio::sync::oneshot::channel();
    pages::run(&page, PARTS.to_string(), say);
    let said = tokio::time::timeout(SAYS_WITHIN, heard).await.ok()?.ok()?;
    let mut parts = read(&said.ok()?)?;
    parts.tall &= matches!(page, View::Engine(_));
    Some(parts)
}

/// What the page answered, which is a site's to say anything in: only places that are numbers, on the page. Pure.
fn read(said: &str) -> Option<Parts> {
    let mut parts: Parts = serde_json::from_str(said).ok()?;
    if !parts.width.is_finite() || parts.width < 1.0 {
        return None;
    }
    parts
        .places
        .retain(|[_, _, width, height]| *width >= 1.0 && *height >= 1.0);
    parts.places.truncate(900);
    Some(parts)
}

/// The tallest picture taken of a page, in the screen's own pixels: past it the engine has no surface to draw one on.
const TALLEST: f64 = 16_000.0;
const DRAWS_WITHIN: Duration = Duration::from_secs(8);

/// The whole page as a PNG, from its top to its end. Only of a page our own engine draws.
pub async fn whole(app: &AppHandle, tab: u32) -> Result<Vec<u8>, String> {
    use base64::Engine;
    let Some(View::Engine(sheet)) = view_of(app, tab) else {
        return Err("That page has no picture of all of it.".into());
    };
    let metrics = sheet.call("Page.getLayoutMetrics", json!({})).await?;
    let given = clip(&metrics).ok_or("The page did not say how long it is.")?;
    let taken = tokio::time::timeout(DRAWS_WITHIN, sheet.call("Page.captureScreenshot", given))
        .await
        .map_err(|_| "The page took too long to draw.")??;
    let data = taken["data"].as_str().ok_or("The page gave no picture.")?;
    base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|error| error.to_string())
}

/// What the engine is asked for a picture of all of a page. Pure.
fn clip(metrics: &Value) -> Option<Value> {
    let side = |of: &str, side: &str| metrics[of][side].as_f64().filter(|size| *size >= 1.0);
    let width = side("cssContentSize", "width")?;
    let height = side("cssContentSize", "height")?;
    let dense = match (
        side("layoutViewport", "clientWidth"),
        side("cssLayoutViewport", "clientWidth"),
    ) {
        (Some(pixels), Some(css)) => (pixels / css).max(1.0),
        _ => 1.0,
    };
    Some(json!({
        "format": "png",
        "captureBeyondViewport": true,
        "clip": { "x": 0, "y": 0, "width": width, "height": height.min((TALLEST / dense).floor()), "scale": 1 },
    }))
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub fn place(x: f64, y: f64, width: f64, height: f64) -> Place {
        Place {
            x,
            y,
            width,
            height,
            viewport: 0.0,
            tall: 0.0,
        }
    }

    #[test]
    fn what_a_page_says_is_taken_only_as_places() {
        let read = |said: &str| read(said);
        let parts = read(r#"{"width":800,"tall":true,"places":[[0,0,10,10],[5,5,0,9]]}"#).unwrap();
        assert_eq!((parts.places.len(), parts.tall), (1, true));
        for bad in [
            "",
            "null",
            r#"{"width":0,"tall":false,"places":[]}"#,
            r#"{"width":800,"tall":false,"places":[["a",0,1,1]]}"#,
        ] {
            assert_eq!(read(bad), None, "{bad}");
        }
    }

    #[test]
    fn a_page_longer_than_the_engine_can_draw_is_drawn_to_there() {
        let of = |height: f64, dense: f64| {
            clip(&json!({
                "cssContentSize": { "width": 1000, "height": height },
                "layoutViewport": { "clientWidth": 1000.0 * dense },
                "cssLayoutViewport": { "clientWidth": 1000 },
            }))
            .unwrap()["clip"]["height"]
                .as_f64()
                .unwrap()
        };
        assert_eq!(of(4000.0, 1.0), 4000.0);
        assert_eq!(of(40_000.0, 1.0), 16_000.0);
        assert_eq!(of(40_000.0, 2.0), 8000.0);
        assert_eq!(clip(&json!({})), None);
    }
}
