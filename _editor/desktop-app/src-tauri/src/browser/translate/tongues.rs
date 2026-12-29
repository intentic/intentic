//! WHICH LANGUAGE A PAGE IS WRITTEN IN, AND WHICH THE PERSON READS. A page says it of itself, and as often as not says what
//! the maker of its template said: its own words are looked at too, here, by the letters that go together in each language.
//! Where the two do not agree and the words do not settle it, nothing is known of it: a wrong offer is worse than none.

use super::super::blocker::languages;
use whatlang::Lang;

/// So many letters of a page say nothing yet, and so many settle it against what it says of itself. A sign of Chinese or
/// Korean is worth several.
const TOO_FEW: usize = 60;
const ENOUGH: usize = 200;
const SIGN: usize = 4;

/// How often the person went to a country's sites before its language is taken for one of theirs, where their system says
/// nothing.
const OFTEN: u32 = 30;

/// Languages who reads one reads the others of, near enough to need no translation.
const NEAR: &[&[&str]] = &[
    &["bs", "hr", "sr"],
    &["nb", "nn"],
    &["id", "ms"],
    &["zh-Hans", "zh-Hant"],
];
/// Pairs the letters alone do not always tell apart, where what the page says is believed.
const ALIKE: &[&[&str]] = &[
    &["bs", "hr", "sr"],
    &["da", "nb", "nn"],
    &["id", "ms"],
    &["es", "gl", "pt"],
    &["cs", "sk"],
    &["af", "nl"],
    &["zh-Hans", "zh-Hant"],
];

fn both(of: &[&[&str]], one: &str, other: &str) -> bool {
    one == other
        || of
            .iter()
            .any(|group| group.contains(&one) && group.contains(&other))
}

/// The language a tag names, as `models.json` has it: `de` of `de-AT` or `de_DE.UTF-8`; none for one that names none. Pure.
pub fn named(tag: &str) -> Option<String> {
    let tag = tag.trim().split(['.', '@']).next()?.to_ascii_lowercase();
    let mut parts = tag.split(['-', '_']);
    let first = parts.next()?;
    let is_language =
        (2..=3).contains(&first.len()) && first.bytes().all(|c| c.is_ascii_lowercase());
    if !is_language || ["und", "mul", "zxx", "mis"].contains(&first) {
        return None;
    }
    let rest: Vec<&str> = parts.collect();
    Some(match first {
        "zh" | "cmn" | "yue" => {
            let is_old = ["hant", "tw", "hk", "mo"]
                .iter()
                .any(|one| rest.contains(one));
            if is_old || first == "yue" {
                "zh-Hant".into()
            } else {
                "zh-Hans".into()
            }
        }
        "no" => "nb".into(),
        "iw" => "he".into(),
        "in" => "id".into(),
        "fil" => "tl".into(),
        "mo" => "ro".into(),
        "sh" => "sr".into(),
        _ => first.into(),
    })
}

/// What the words of a page go by here; none for a language that is known by nothing but its name.
fn told(lang: Lang, text: &str) -> Option<&'static str> {
    Some(match lang {
        Lang::Afr => "af",
        Lang::Ara => "ar",
        Lang::Aze => "az",
        Lang::Bel => "be",
        Lang::Ben => "bn",
        Lang::Bul => "bg",
        Lang::Cat => "ca",
        Lang::Ces => "cs",
        Lang::Cmn => written(text),
        Lang::Dan => "da",
        Lang::Deu => "de",
        Lang::Ell => "el",
        Lang::Eng => "en",
        Lang::Est => "et",
        Lang::Fin => "fi",
        Lang::Fra => "fr",
        Lang::Guj => "gu",
        Lang::Heb => "he",
        Lang::Hin => "hi",
        Lang::Hrv => "hr",
        Lang::Hun => "hu",
        Lang::Ind => "id",
        Lang::Ita => "it",
        Lang::Jpn => "ja",
        Lang::Kan => "kn",
        Lang::Kor => "ko",
        Lang::Lav => "lv",
        Lang::Lit => "lt",
        Lang::Mal => "ml",
        Lang::Mar => "mr",
        Lang::Nld => "nl",
        Lang::Nob => "nb",
        Lang::Pes => "fa",
        Lang::Pol => "pl",
        Lang::Por => "pt",
        Lang::Ron => "ro",
        Lang::Rus => "ru",
        Lang::Slk => "sk",
        Lang::Slv => "sl",
        Lang::Spa => "es",
        Lang::Srp => "sr",
        Lang::Swe => "sv",
        Lang::Tam => "ta",
        Lang::Tel => "te",
        Lang::Tgl => "tl",
        Lang::Tha => "th",
        Lang::Tur => "tr",
        Lang::Ukr => "uk",
        Lang::Urd => "ur",
        Lang::Vie => "vi",
        // There is no model of it, and it is told apart from others all the same: Latin, say.
        _ => return None,
    })
}

/// Which way Chinese is written, by signs only one of the two has.
fn written(text: &str) -> &'static str {
    const NEW: &str = "这们国来时说对会为学业发现问个经关过还进动实点东车长";
    const OLD: &str = "這們國來時說對會為學業發現問個經關過還進動實點東車長";
    let count = |of: &str| text.chars().filter(|sign| of.contains(*sign)).count();
    // Of the signs both have, each counts for both.
    if count(OLD) > count(NEW) {
        "zh-Hant"
    } else {
        "zh-Hans"
    }
}

/// The languages the words can be told to be, as [`told`] has them.
fn is_told(language: &str) -> bool {
    Lang::all()
        .iter()
        .any(|lang| told(*lang, "") == Some(language))
        || language == "zh-Hant"
}

/// The language `text`, some of a page's, is in, where the page says `said` of itself.
pub fn found(text: &str, said: Option<&str>) -> Option<String> {
    let letters: usize = text
        .chars()
        .filter(|sign| sign.is_alphabetic())
        .map(|sign| if sign >= '\u{2e80}' { SIGN } else { 1 })
        .sum();
    if letters < TOO_FEW {
        return None;
    }
    let said = said.and_then(named);
    let info = whatlang::detect(text)?;
    let words = told(info.lang(), text);
    let Some(said) = said else {
        let words = words.filter(|_| info.is_reliable() && letters >= ENOUGH)?;
        return Some(words.into());
    };
    if words.is_some_and(|words| both(ALIKE, words, &said)) {
        // Which of the two Chinese it is, the page's own signs say best.
        let is_chinese = said.starts_with("zh-") && letters >= ENOUGH;
        return Some(words.filter(|_| is_chinese).map_or(said, Into::into));
    }
    if !is_told(&said) {
        // Words in English under another name are English. In any other language, what is told of them is a guess.
        let is_english = info.lang() == Lang::Eng && info.is_reliable();
        return (!is_english).then_some(said);
    }
    let words = words.filter(|_| info.is_reliable() && letters >= ENOUGH)?;
    Some(words.into())
}

/// Whether who reads `languages` reads `language`. Pure.
pub fn reads(languages: &[String], language: &str) -> bool {
    languages.iter().any(|one| both(NEAR, one, language))
}

/// The languages the person reads: what they told the system, and what is spoken where they live. Of a system that says
/// nothing, as Intentic OS, those of the countries they are on the sites of all the time.
pub fn of_person<'a>(visits: impl Iterator<Item = (&'a str, u32)>) -> Vec<String> {
    let told = known(languages::languages(&[]));
    if !told.is_empty() {
        return told;
    }
    let often: Vec<&str> = often(visits);
    known(languages::languages(&often))
}

fn known(tags: Vec<String>) -> Vec<String> {
    tags.iter().filter_map(|tag| named(tag)).collect()
}

fn often<'a>(visits: impl Iterator<Item = (&'a str, u32)>) -> Vec<&'static str> {
    let mut each = std::collections::BTreeMap::new();
    for (url, times) in visits {
        if let Some(country) = languages::country_at(url) {
            *each.entry(country).or_insert(0) += times;
        }
    }
    each.retain(|_, times| *times >= OFTEN);
    each.into_keys().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const GERMAN: &str = "Der Bundestag hat gestern nach langer Debatte ein neues Gesetz über das Wohnen beschlossen. Die Ministerin sagte, es werde jungen Leuten helfen, ihre erste Wohnung zu kaufen. Die Opposition hielt den Entwurf für zu schwach und kündigte an, im Herbst einen eigenen vorzulegen.";
    const ENGLISH: &str = "The parliament passed a new law on housing yesterday after a long debate. The minister said that it would help young people to buy their first home. The opposition called the bill too weak, and said that it would put forward one of its own in the autumn.";

    #[test]
    fn a_page_is_in_the_language_it_says_where_its_words_agree() {
        let is = |text, said| found(text, said);
        assert_eq!(is(GERMAN, Some("de-AT")).as_deref(), Some("de"));
        assert_eq!(is(GERMAN, None).as_deref(), Some("de"));
        // A template's word for it, which nobody changed.
        assert_eq!(is(GERMAN, Some("en")).as_deref(), Some("de"));
        assert_eq!(is(ENGLISH, Some("gl")), None);
    }

    #[test]
    fn a_few_words_against_what_the_page_says_say_nothing() {
        let few = "Der Bundestag hat gestern nach langer Debatte ein neues Gesetz beschlossen.";
        assert_eq!(found(few, Some("de")).as_deref(), Some("de"));
        assert_eq!(found(few, Some("fr")), None);
        assert_eq!(found(few, None), None);
        assert_eq!(found("Anmelden Suche Menü", Some("de")), None);
    }

    #[test]
    fn one_of_two_much_alike_is_the_one_the_page_says() {
        let text = "Stortinget vedtok i går etter lange debatter en ny lov om boliger. Statsministeren sa at loven vil hjelpe unge med å kjøpe sin første bolig.";
        for said in ["no", "nb-NO"] {
            assert_eq!(found(text, Some(said)).as_deref(), Some("nb"));
        }
        assert_eq!(found(text, Some("da")).as_deref(), Some("da"));
    }

    #[test]
    fn chinese_is_the_one_it_is_written_in() {
        let new = "议会昨天经过长时间的辩论通过了一项新的住房法。部长说,这项法律会帮助年轻人买到他们的第一套房子。反对党说,这个法案还不够,他们会在秋天提出自己的方案。";
        let old = "議會昨天經過長時間的辯論通過了一項新的住房法。部長說,這項法律會幫助年輕人買到他們的第一套房子。反對黨說,這個法案還不夠,他們會在秋天提出自己的方案。";
        assert_eq!(found(new, Some("zh")).as_deref(), Some("zh-Hans"));
        assert_eq!(found(old, Some("zh")).as_deref(), Some("zh-Hant"));
        assert_eq!(found(old, None).as_deref(), Some("zh-Hant"));
    }

    #[test]
    fn tags_are_the_names_the_models_go_by() {
        let is = |tag| named(tag);
        assert_eq!(is("pl_PL.UTF-8").as_deref(), Some("pl"));
        assert_eq!(is("zh-Hant-HK").as_deref(), Some("zh-Hant"));
        assert_eq!(is("zh_CN").as_deref(), Some("zh-Hans"));
        assert_eq!(is("no").as_deref(), Some("nb"));
        for none in [
            "",
            "C",
            "C.UTF-8",
            "POSIX",
            "x-default",
            "und",
            "javascript",
        ] {
            assert_eq!(is(none), None, "{none}");
        }
    }

    #[test]
    fn who_reads_a_language_reads_those_much_like_it() {
        let person = ["en".to_string(), "hr".to_string()];
        assert!(reads(&person, "en"));
        assert!(reads(&person, "bs"));
        assert!(!reads(&person, "de"));
    }

    #[test]
    fn a_language_of_sites_somebody_is_on_all_the_time_is_theirs() {
        let visits = [
            ("https://a.pl/", 20),
            ("https://b.pl/", 15),
            ("https://a.de/", 3),
        ];
        assert_eq!(often(visits.into_iter()), ["PL"]);
    }
}
