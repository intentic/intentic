//! WHAT THE APP DRAWS IN A SITE'S PLACE, in the reader's look: where no page came, and where one is known to do harm
//! (dangers.rs). Each is a document of its own, handed to the engine whole.

use super::page::host_of;
use crate::state::Worn;
use crate::windows::mode;

fn safe(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// A sheet called `title`, of `body`, which is markup. Pure.
fn sheet(title: &str, body: &str, worn: Worn) -> String {
    let mode::Palette {
        canvas,
        ink,
        muted,
        picked,
        main,
        on_main,
        ..
    } = mode::palette(worn);
    format!(
        "<!doctype html><meta charset=\"utf-8\"><meta name=\"color-scheme\" content=\"{scheme}\"><title>{title}</title>\
         <style>body{{font:15px/1.5 system-ui,sans-serif;max-width:32rem;margin:20vh auto;padding:0 1.5rem;background:#{canvas:06x};color:#{ink:06x}}}\
         h1{{font-size:1.25rem;font-weight:600;overflow-wrap:anywhere}}p,code{{color:#{muted:06x}}}code{{font-size:.8rem}}\
         button{{font:inherit;padding:.4rem 1rem;margin-right:.5rem;border-radius:.5rem;border:0;background:#{picked:06x};color:#{ink:06x};cursor:pointer}}\
         button.main{{background:#{main:06x};color:#{on_main:06x}}}button.quiet{{background:none;color:#{muted:06x}}}</style>{body}",
        scheme = worn.mode.id(),
        title = safe(title),
    )
}

/// What is shown where no page came: which one, and what the engine calls the reason. Pure.
pub fn nothing_came(url: &str, reason: &str, worn: Worn) -> String {
    let host = host_of(url).unwrap_or_else(|| url.to_string());
    let why = match reason {
        "ERR_NAME_NOT_RESOLVED" => "There is no site at that address.",
        "ERR_INTERNET_DISCONNECTED" => "This computer is not connected to the internet.",
        "ERR_CONNECTION_REFUSED" => "The site refused to connect.",
        "ERR_CONNECTION_TIMED_OUT" | "ERR_TIMED_OUT" => "The site took too long to answer.",
        reason if reason.starts_with("ERR_CERT_") || reason.starts_with("ERR_SSL_") => {
            "The site could not prove that it is what it says, so nothing was sent to it."
        }
        _ => "The page could not be opened.",
    };
    let body = format!(
        "<h1>{}</h1><p>{why}</p><p><button onclick=\"location.reload()\">Try again</button></p><code>{}</code>",
        safe(&host),
        safe(reason),
    );
    sheet(&host, &body, worn)
}

/// What is shown in the place of the dangerous `site`: who warns of it, and `way`, where on it the person goes on by, which
/// is the app's own to say. A tab's way back is the app's to know (page.rs `leave`), and a window a page opened (`popup`)
/// has its own. Pure.
pub fn warning(site: &str, who: &str, way: &str, popup: bool, worn: Worn) -> String {
    let leave = if popup {
        // In a button's own words a bare `close` is the document's.
        "history.length > 1 ? history.back() : window.close()".to_string()
    } else {
        format!("location.replace('{way}/leave')")
    };
    let body = format!(
        "<h1>Dangerous site</h1><p>{site} may take your passwords or money, or install something harmful.</p>\
         <p><button class=\"main\" autofocus onclick=\"{leave}\">Leave</button>\
         <button class=\"quiet\" onclick=\"location.replace('{way}')\">Continue anyway</button></p><code>Listed by {who}</code>",
        site = safe(site),
        who = safe(who),
    );
    sheet("Dangerous site", &body, worn)
}

/// Goes on to `url`, in the place of the warning. Pure.
pub fn on_to(url: &str) -> String {
    // As text within a script: what would end the script is written so that it cannot.
    let url = serde_json::Value::from(url)
        .to_string()
        .replace('<', "\\u003c");
    format!("<!doctype html><script>location.replace({url})</script>")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::{Look, Mode};

    const WORN: Worn = Worn {
        look: Look::Sunset,
        mode: Mode::Dark,
    };

    /// The address is a site's to choose, and so is the reason a page of its own might be made to read.
    #[test]
    fn nothing_of_an_address_is_read_as_a_page() {
        let page = nothing_came("https://a.test/<script>", "<b>", WORN);
        assert!(!page.contains("<script>") && !page.contains("<b>"));
        let odd = nothing_came("weird:<img src=x onerror=alert(1)>", "ERR_FAILED", WORN);
        assert!(!odd.contains("<img"), "{odd}");
        let warned = warning("a.test<img src=x>", "x<b>", "/way", false, WORN);
        assert!(!warned.contains("<img") && !warned.contains("x<b>"));
        let on = on_to("https://a.test/\"</script><script>alert(1)");
        assert_eq!(on.matches("<script>").count(), 1);
        assert_eq!(on.matches("</script>").count(), 1);
    }
}
