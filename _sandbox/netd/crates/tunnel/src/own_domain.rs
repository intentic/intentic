//! The names under a sandbox's own domain, as the contract's own-domain.ts reads them: `D` is the sandbox, `web.D` its
//! panel `web`, `port-<slot>.D` and `public-<slot>.D` what those labels say, and a minted label stays itself. Held to
//! the contract's shared fixture. The edge finds the sandbox by it and netd what answers. The Host sent on is always the
//! one that arrived, since an app compares it with the page's Origin.

/// One domain and the sandbox (its 12-hex id) it is attached to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OwnDomain {
    pub domain: String,
    pub sandbox_id: String,
}

const PREVIEW: &str = "preview-";
const KINDS: [&str; 3] = [PREVIEW, "port-", "public-"];

impl OwnDomain {
    /// The minted name a host under the domain stands for, without its port (`web.D` is `preview-web-<id>.D`). `None`
    /// for a host that is not the domain or one label below it, which is all its certificate covers.
    pub fn canonical(&self, host: &str) -> Option<String> {
        let name = host_name(host);
        let Self { domain, sandbox_id } = self;
        if name == *domain {
            return Some(format!("sandbox-{sandbox_id}.{domain}"));
        }
        let label = name.strip_suffix(domain.as_str())?.strip_suffix('.')?;
        if label.is_empty() || label.contains('.') {
            return None;
        }
        if label
            .strip_suffix(sandbox_id.as_str())
            .is_some_and(|stem| stem.ends_with('-'))
        {
            return Some(name);
        }
        let kind = if KINDS.iter().any(|kind| label.starts_with(kind)) {
            ""
        } else {
            PREVIEW
        };
        Some(format!("{kind}{label}-{sandbox_id}.{domain}"))
    }
}

/// A Host as DNS compares it: no port, lowercase.
pub fn host_name(host: &str) -> String {
    host.split(':').next().unwrap_or("").to_ascii_lowercase()
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;

    use super::*;
    use crate::host_owner_id;

    #[derive(Deserialize)]
    struct OwnCase {
        host: String,
        canonical: Option<String>,
    }

    #[test]
    fn the_shared_own_domain_cases_read_as_the_contract_reads_them() {
        let own = OwnDomain {
            domain: "dev.acme.test".to_owned(),
            sandbox_id: "abcdef012345".to_owned(),
        };
        let cases: Vec<OwnCase> = serde_json::from_str(include_str!(
            "../../../../../_shared/sandbox-contract/src/ids/own-domain.fixture.json"
        ))
        .unwrap();
        assert!(cases.len() > 10);
        for case in cases {
            let canonical = own.canonical(&case.host);
            assert_eq!(canonical, case.canonical, "{:?}", case.host);
            if let Some(name) = canonical {
                assert_eq!(host_owner_id(&name), Some("abcdef012345"), "{name}");
            }
        }
    }
}
