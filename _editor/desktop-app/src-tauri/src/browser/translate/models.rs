//! WHAT PAGES ARE TRANSLATED WITH, by name: Mozilla's engine and a model for each pair of languages Firefox has one for, all
//! under the Mozilla Public License 2.0 (`models.json`, which scripts/translation-models.mjs writes). Each file goes by the
//! hash of what is in it, so what is on the disk under that name is what was meant.

use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::sync::LazyLock;

/// The language every model goes from or to. Two others are translated between by way of it.
const BETWEEN: &str = "en";

#[derive(Debug, Deserialize)]
struct Listed {
    engine: Engine,
    /// Where the models' files are, each under its path.
    bucket: String,
    models: Vec<Model>,
}

#[derive(Debug, Deserialize)]
struct Engine {
    script: Packed,
    wasm: Packed,
}

#[derive(Debug, Deserialize)]
struct Packed {
    url: String,
    /// Of what is fetched, which is packed.
    size: u64,
    /// Of what is in it.
    sha256: String,
}

#[derive(Debug, Deserialize)]
struct Model {
    from: String,
    to: String,
    model: Kept,
    lex: Kept,
    /// The words of both languages, or of each apart.
    vocab: Option<Kept>,
    srcvocab: Option<Kept>,
    trgvocab: Option<Kept>,
}

#[derive(Debug, Deserialize)]
struct Kept {
    path: String,
    size: u64,
    sha256: String,
}

static LISTED: LazyLock<Listed> = LazyLock::new(|| {
    serde_json::from_str(include_str!("models.json")).expect("the list of models is ours")
});

/// A file to fetch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Part {
    /// Its name here, and the hash of what is in it.
    pub name: &'static str,
    pub url: String,
    pub size: u64,
}

/// What the page that translates asks the app for, by the names of the files.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct With {
    script: &'static str,
    wasm: &'static str,
    /// The model, or the two one after the other.
    models: Vec<Files>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
struct Files {
    from: &'static str,
    to: &'static str,
    model: &'static str,
    lex: &'static str,
    vocabs: Vec<&'static str>,
}

impl Model {
    fn kept(&self) -> impl Iterator<Item = &Kept> {
        let vocabs = [&self.vocab, &self.srcvocab, &self.trgvocab];
        [&self.model, &self.lex]
            .into_iter()
            .chain(vocabs.into_iter().flatten())
    }
}

fn model(from: &str, to: &str) -> Option<&'static Model> {
    let mut models = LISTED.models.iter();
    models.find(|model| model.from == from && model.to == to)
}

/// The models `from` is made `to` with, in turn; none where that cannot be.
fn way(from: &str, to: &str) -> Option<Vec<&'static Model>> {
    if from == to {
        return None;
    }
    if let Some(model) = model(from, to) {
        return Some(vec![model]);
    }
    Some(vec![model(from, BETWEEN)?, model(BETWEEN, to)?])
}

pub fn can(from: &str, to: &str) -> bool {
    way(from, to).is_some()
}

/// Every file it takes.
pub fn parts(from: &str, to: &str) -> Vec<Part> {
    let engine = [&LISTED.engine.script, &LISTED.engine.wasm].map(|packed| Part {
        name: &packed.sha256,
        url: packed.url.clone(),
        size: packed.size,
    });
    let models = way(from, to).unwrap_or_default();
    let files = models
        .iter()
        .flat_map(|model| model.kept())
        .map(|kept| Part {
            name: &kept.sha256,
            url: format!("{}{}", LISTED.bucket, kept.path),
            size: kept.size,
        });
    engine.into_iter().chain(files).collect()
}

pub fn with(from: &str, to: &str) -> Option<With> {
    let models = way(from, to)?.into_iter().map(|model| Files {
        from: &model.from,
        to: &model.to,
        model: &model.model.sha256,
        lex: &model.lex.sha256,
        vocabs: model.kept().skip(2).map(|kept| &*kept.sha256).collect(),
    });
    Some(With {
        script: &LISTED.engine.script.sha256,
        wasm: &LISTED.engine.wasm.sha256,
        models: models.collect(),
    })
}

/// Whether this version of the app has a use for a file called `name`.
pub fn is_named(name: &str) -> bool {
    let engine = &LISTED.engine;
    let mut models = LISTED.models.iter().flat_map(Model::kept);
    [&engine.script, &engine.wasm]
        .iter()
        .any(|packed| packed.sha256 == name)
        || models.any(|kept| kept.sha256 == name)
}

/// The languages a page can be in, and the ones it can be put into.
#[derive(Debug, Serialize)]
pub struct Languages {
    from: BTreeSet<&'static str>,
    to: BTreeSet<&'static str>,
}

pub fn languages() -> Languages {
    let models = || LISTED.models.iter();
    Languages {
        from: models().map(|model| &*model.from).collect(),
        to: models().map(|model| &*model.to).collect(),
    }
}

/// Whether a page in `language` can be put into another at all.
pub fn knows(language: &str) -> bool {
    LISTED.models.iter().any(|model| model.from == language)
}

/// Whether one in another can be put into `language`.
pub fn makes(language: &str) -> bool {
    LISTED.models.iter().any(|model| model.to == language)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn two_languages_without_a_model_of_their_own_go_by_way_of_english() {
        let pairs = |from, to| -> Option<Vec<(&str, &str)>> {
            let models = way(from, to)?;
            Some(
                models
                    .iter()
                    .map(|model| (&*model.from, &*model.to))
                    .collect(),
            )
        };
        assert_eq!(pairs("de", "en"), Some(vec![("de", "en")]));
        assert_eq!(pairs("en", "pl"), Some(vec![("en", "pl")]));
        assert_eq!(pairs("de", "pl"), Some(vec![("de", "en"), ("en", "pl")]));
        assert_eq!(pairs("de", "de"), None);
        assert_eq!(pairs("la", "pl"), None, "there is no model of Latin");
        assert!(!can("de", "tlh"));
        assert!(knows("de") && !knows("la"));
    }

    #[test]
    fn everything_is_fetched_from_mozilla_and_goes_by_its_hash() {
        let languages = languages();
        for from in &languages.from {
            for part in parts(from, "en").into_iter().chain(parts("en", from)) {
                assert!(
                    [
                        "https://storage.googleapis.com/moz-fx-translations-data--",
                        "https://firefox-settings-attachments.cdn.mozilla.net/",
                        "https://raw.githubusercontent.com/mozilla-firefox/firefox/",
                    ]
                    .iter()
                    .any(|maker| part.url.starts_with(maker)),
                    "{}",
                    part.url
                );
                assert_eq!(part.name.len(), 64);
                assert!(part.name.bytes().all(|byte| byte.is_ascii_hexdigit()));
                assert!(part.size > 0 && is_named(part.name));
            }
        }
        assert!(!is_named("../../browser/history.json"));
    }

    #[test]
    fn a_model_with_words_for_each_language_names_both() {
        let one = with("en", "ja").unwrap();
        assert_eq!(one.models[0].vocabs.len(), 2);
        let both = with("de", "pl").unwrap();
        assert_eq!(both.models.len(), 2);
        assert!(both.models.iter().all(|model| model.vocabs.len() == 1));
    }
}
