//! The sandbox a pairing code offers (`intentic://browser-pair`), whose agents would work in Intentic Browser. The browser
//! keeps the ones the person says yes to (browser/sandboxes.rs).

use serde::{Deserialize, Serialize};
use tauri::Url;

/// One sandbox this browser is paired with; before that, what its code offered, the token being the code's own.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Paired {
    /// Its address, as the code carried it.
    pub url: String,
    pub token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// What the workspace calls it in its own addresses (`/s/<id>/…`), where the app's own window paired it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
}

impl std::fmt::Debug for Paired {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(out, "Paired({})", self.url)
    }
}

impl Paired {
    pub fn host(&self) -> String {
        Url::parse(&self.url)
            .ok()
            .and_then(|url| {
                let host = url.host_str()?;
                Some(match url.port() {
                    Some(port) => format!("{host}:{port}"),
                    None => host.to_string(),
                })
            })
            .unwrap_or_else(|| self.url.clone())
    }

    /// What the person knows it by.
    pub fn called(&self) -> String {
        self.name.clone().unwrap_or_else(|| self.host())
    }

    pub fn origin(&self) -> Option<String> {
        Url::parse(&self.url)
            .ok()
            .map(|url| url.origin().ascii_serialization())
    }
}

const CODE: &str = "ixb1_";

/// The longest name a code may give its sandbox (webext-links.ts `NAME_LIMIT`).
const NAME_LIMIT: usize = 80;

/// What a pairing code offers (the contract's webext-links.ts `webextPairingCode`): an address a sandbox can be at and a
/// token, or nothing. Pure.
pub fn offered(code: &str, id: Option<String>) -> Option<Paired> {
    use base64::Engine;
    #[derive(Deserialize)]
    struct Carried {
        url: String,
        token: String,
        name: Option<String>,
    }
    let packed = code.strip_prefix(CODE).filter(|code| code.len() <= 4096)?;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(packed)
        .ok()?;
    let Carried { url, token, name } = serde_json::from_slice(&bytes).ok()?;
    let url = url.trim_end_matches('/').to_string();
    if !crate::device_pair::is_sandbox_url(&url) || !crate::device_pair::is_pair_token(&token) {
        return None;
    }
    let name = name
        .map(|name| {
            let shown = name.chars().filter(|char| !char.is_control());
            shown
                .take(NAME_LIMIT)
                .collect::<String>()
                .trim()
                .to_string()
        })
        .filter(|name| !name.is_empty());
    Some(Paired {
        url,
        token,
        name,
        id,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const TOKEN: &str = "pK3_x9-Qa7Zr2LmN4tYv";

    fn code(carried: &serde_json::Value) -> String {
        use base64::Engine;
        format!(
            "{CODE}{}",
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(carried.to_string())
        )
    }

    #[test]
    fn reads_a_code_as_the_workspace_makes_one() {
        // `webextPairingCode({ url: "https://sandbox-1.sbx.intentic.dev", token, name: "Zażółć" })`, made by the contract.
        let made = "ixb1_eyJ1cmwiOiJodHRwczovL3NhbmRib3gtMS5zYnguaW50ZW50aWMuZGV2IiwidG9rZW4iOiJwSzNfeDktUWE3WnIyTG1ONHRZdiIsIm5hbWUiOiJaYcW8w7PFgsSHIn0";
        assert_eq!(
            offered(made, Some("box_1".into())),
            Some(Paired {
                name: Some("Zażółć".into()),
                id: Some("box_1".into()),
                url: "https://sandbox-1.sbx.intentic.dev".into(),
                token: TOKEN.into(),
            })
        );
    }

    #[test]
    fn a_code_that_is_not_a_sandboxs_offers_nothing() {
        for carried in [
            json!({ "url": "http://evil.test", "token": TOKEN }),
            json!({ "url": "https://x.test/?a=b", "token": TOKEN }),
            json!({ "url": "https://x.test", "token": "short" }),
            json!({ "url": "https://x.test", "token": "a token with spaces in it" }),
            json!({ "url": "https://x.test" }),
            json!([1]),
        ] {
            assert_eq!(offered(&code(&carried), None), None, "{carried}");
        }
        assert_eq!(offered("ixb1_!!!", None), None);
        assert_eq!(offered("ixb2_e30", None), None);
        let long = json!({ "url": "https://x.test/", "token": TOKEN, "name": format!("\u{7}{}", "n".repeat(400)) });
        let read = offered(&code(&long), None).unwrap();
        assert_eq!(read.url, "https://x.test");
        assert_eq!(read.name.unwrap().len(), NAME_LIMIT);
    }
}
