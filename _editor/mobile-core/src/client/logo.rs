//! A sandbox's logo, read from the data URL the platform keeps for it ([`SandboxSummary::image`]), as what the app can
//! draw: an uploaded picture's bytes, an uploaded SVG's source, or the icon and colour of a logo made with the editor's
//! Stylize logo. The web saves a styled logo as an SVG of the icon's paths, marked
//! `data-intentic-logo="<icon>:<#rrggbb>"` (ui `logoStyle.ts` `logoStyleImage`), whose light and shadow are SVG filters
//! the app's SVG reader has none of, so the app draws that icon from its own copy of the web's glyphs
//! (`scripts/glyphs.mjs`), in the colour. Any other SVG is the owner's own, drawn from its source.
//!
//! [`SandboxSummary::image`]: crate::wire::platform::SandboxSummary::image

use crate::bridge::SandboxLogo;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;

const SVG: &str = "image/svg+xml";
const MARKER: &str = "data-intentic-logo=\"";

/// What to draw for a sandbox whose platform row says `image`.
pub(super) fn logo(image: Option<&str>) -> Option<SandboxLogo> {
    let (header, data) = image?.trim().strip_prefix("data:")?.split_once(',')?;
    let mut params = header.split(';');
    let mime = params.next()?.trim().to_ascii_lowercase();
    let base64 = params.any(|param| param.trim().eq_ignore_ascii_case("base64"));
    if mime == SVG {
        let svg = if base64 {
            STANDARD.decode(clean(data)).ok()?
        } else {
            percent_decoded(data)
        };
        let svg = String::from_utf8_lossy(&svg).into_owned();
        return glyph(&svg).or_else(|| drawing(svg));
    }
    raster(&mime, base64, data).map(|data| SandboxLogo::Picture { data })
}

/// The bytes, in base64, of a data URL holding a picture the platform's image decoder reads (anything but SVG): an
/// account's uploaded picture, which the web's cropper saves as WebP.
pub(super) fn picture(image: &str) -> Option<String> {
    let (header, data) = image.trim().strip_prefix("data:")?.split_once(',')?;
    let mut params = header.split(';');
    let mime = params.next()?.trim().to_ascii_lowercase();
    let base64 = params.any(|param| param.trim().eq_ignore_ascii_case("base64"));
    if mime == SVG {
        return None;
    }
    raster(&mime, base64, data)
}

fn raster(mime: &str, base64: bool, data: &str) -> Option<String> {
    if !mime.starts_with("image/") || !base64 {
        return None;
    }
    // Checked here so the app is never handed bytes that are not base64. A logo is at most 150 kB (the api-contract's
    // `ImageDataUrlSchema`), decoded in well under a millisecond.
    let data = clean(data);
    STANDARD.decode(&data).ok()?;
    Some(data)
}

/// The icon and colour a styled logo's marker names. The web reads the same marker to reopen its picker
/// (`readLogoStyle`); the icon is checked against the app's own glyphs where it is drawn.
fn glyph(svg: &str) -> Option<SandboxLogo> {
    let start = svg.find(MARKER)? + MARKER.len();
    let value = &svg[start..];
    let (icon, color) = value[..value.find('"')?].split_once(':')?;
    let icon_ok = !icon.is_empty() && icon.bytes().all(|b| b.is_ascii_lowercase() || b == b'-');
    let color_ok = color.len() == 7
        && color.starts_with('#')
        && color[1..].bytes().all(|b| b.is_ascii_hexdigit());
    (icon_ok && color_ok).then(|| SandboxLogo::Glyph {
        icon: icon.to_owned(),
        color: color.to_ascii_lowercase(),
    })
}

/// An SVG of the owner's own, or a styled one whose marker is damaged, which the web shows as it was saved too.
fn drawing(svg: String) -> Option<SandboxLogo> {
    svg.contains("<svg").then_some(SandboxLogo::Drawing { svg })
}

/// Base64 without the whitespace a data URL may be wrapped with.
fn clean(data: &str) -> String {
    data.chars().filter(|c| !c.is_ascii_whitespace()).collect()
}

/// `encodeURIComponent` undone. A `%` not followed by two hex digits is kept as it is.
fn percent_decoded(text: &str) -> Vec<u8> {
    let bytes = text.as_bytes();
    let hex = |at: usize| bytes.get(at).and_then(|b| (*b as char).to_digit(16));
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] == b'%'
            && let (Some(high), Some(low)) = (hex(at + 1), hex(at + 2))
        {
            decoded.push((high * 16 + low) as u8);
            at += 3;
            continue;
        }
        decoded.push(bytes[at]);
        at += 1;
    }
    decoded
}

#[cfg(test)]
mod tests {
    use super::*;

    /// JavaScript's `encodeURIComponent`, which the web saves a styled logo through.
    fn encode_uri_component(text: &str) -> String {
        text.bytes()
            .map(|b| {
                if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
                    (b as char).to_string()
                } else {
                    format!("%{b:02X}")
                }
            })
            .collect()
    }

    /// A styled logo as `logoStyleImage` writes it, with the robot's real paths shortened.
    fn styled(icon_color: &str, backing: bool) -> String {
        let square = if backing {
            r##"<rect width="64" height="64" rx="14" fill="#2b8fd9" fill-opacity=".14"/>"##
        } else {
            ""
        };
        let svg = format!(
            r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" data-intentic-logo="{icon_color}">
        {square}<g transform="translate(12 12) scale(1.666667)" color="{}"><g fill="none" stroke="currentColor"><path d="M4 7h16v12H4z"/></g></g>
    </svg>"#,
            icon_color.split(':').nth(1).unwrap_or_default()
        );
        format!("data:image/svg+xml,{}", encode_uri_component(&svg))
    }

    #[test]
    fn an_uploaded_picture_is_its_bytes() {
        let webp = "UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=";
        assert_eq!(
            logo(Some(&format!("data:image/webp;base64,{webp}"))),
            Some(SandboxLogo::Picture {
                data: webp.to_owned()
            })
        );
        // One from before the cropper, wrapped as some encoders wrap base64.
        assert_eq!(
            logo(Some("data:image/png;base64,iVBO\nRw0K\r\nGgo=")),
            Some(SandboxLogo::Picture {
                data: "iVBORw0KGgo=".to_owned()
            })
        );
    }

    #[test]
    fn a_styled_logo_is_its_icon_and_colour() {
        let robot = Some(SandboxLogo::Glyph {
            icon: "robot".to_owned(),
            color: "#2b8fd9".to_owned(),
        });
        assert_eq!(logo(Some(&styled("robot:#2b8fd9", false))), robot);
        // Saved before the tinted square was dropped from new logos.
        assert_eq!(logo(Some(&styled("robot:#2B8FD9", true))), robot);
        // The same SVG unencoded, or in base64.
        let svg = r##"<svg data-intentic-logo="robot:#2b8fd9"></svg>"##;
        assert_eq!(logo(Some(&format!("data:image/svg+xml;utf8,{svg}"))), robot);
        assert_eq!(
            logo(Some(&format!(
                "data:image/svg+xml;base64,{}",
                STANDARD.encode(svg)
            ))),
            robot
        );
        assert_eq!(
            logo(Some(&styled("sliders-h:#123abc", false))),
            Some(SandboxLogo::Glyph {
                icon: "sliders-h".to_owned(),
                color: "#123abc".to_owned()
            })
        );
    }

    #[test]
    fn an_svg_of_the_owners_own_is_its_source() {
        let svg = "<svg viewBox=\"0 0 8 8\"><style>.lit { fill: #ffab63 }</style><path class=\"lit\" d=\"M0 0h8v8z\"/></svg>\n";
        let own = Some(SandboxLogo::Drawing {
            svg: svg.to_owned(),
        });
        let encoded = format!("data:image/svg+xml,{}", encode_uri_component(svg));
        assert_eq!(logo(Some(&encoded)), own);
        assert_eq!(
            logo(Some(&format!(
                "data:image/svg+xml;base64,{}",
                STANDARD.encode(svg)
            ))),
            own
        );
        // Styled ones whose marker is damaged are drawn as they were saved, as the web shows them.
        for marker in ["box:red", "Box:#123456", ":#123456"] {
            assert!(matches!(
                logo(Some(&styled(marker, false))),
                Some(SandboxLogo::Drawing { .. })
            ));
        }
    }

    #[test]
    fn nothing_the_app_cannot_draw_is_a_logo() {
        assert_eq!(logo(None), None);
        assert_eq!(logo(Some("")), None);
        assert_eq!(logo(Some("https://example.com/logo.png")), None);
        assert_eq!(logo(Some("data:image/svg+xml,%")), None);
        // Not base64, or not a picture.
        assert_eq!(logo(Some("data:image/png;base64,***")), None);
        assert_eq!(logo(Some("data:image/png,rawbytes")), None);
        assert_eq!(logo(Some("data:text/plain;base64,aGk=")), None);
    }

    #[test]
    fn percent_escapes_decode_and_strays_stay() {
        assert_eq!(percent_decoded("a%20b%3D%22c%22"), b"a b=\"c\"");
        assert_eq!(percent_decoded("100%"), b"100%");
        assert_eq!(percent_decoded("%zz%4"), b"%zz%4");
        assert_eq!(percent_decoded("%C3%A9"), "é".as_bytes());
    }
}
