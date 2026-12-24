use crate::library::write_atomic;
use crate::place::Place;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::path::Path;

const FILE: &str = "settings.json";
/// settings.json as it was before the last change.
const BACKUP: &str = "settings.bak.json";

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub enum Theme {
    #[default]
    System,
    Light,
    Dark,
}

/// `Unset` means the first-run question has not been answered yet (Plan 5).
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub enum FindSimilar {
    #[default]
    Unset,
    On,
    Off,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub last_library: Option<String>,
    pub theme: Theme,
    pub find_similar: FindSimilar,
    /// Paused by the artist: the next start waits too.
    pub find_similar_paused: bool,
    /// Plan 6 Task 4: the intro played once (or was skipped); "Play intro" never changes it.
    pub intro_seen: bool,
    /// Where the window was when Horus closed.
    pub window: Option<Place>,
}

/// What `set_settings` receives: only the present fields change, so a theme toggle never
/// wipes `lastLibrary`. A full `Settings` is a valid patch (`lastLibrary: null` = keep).
#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SettingsPatch {
    pub last_library: Option<String>,
    pub theme: Option<Theme>,
    pub find_similar: Option<FindSimilar>,
    pub find_similar_paused: Option<bool>,
    pub intro_seen: Option<bool>,
    pub window: Option<Place>,
}

impl Settings {
    pub fn merge(&mut self, p: SettingsPatch) {
        if p.last_library.is_some() {
            self.last_library = p.last_library;
        }
        if let Some(t) = p.theme {
            self.theme = t;
        }
        if let Some(f) = p.find_similar {
            self.find_similar = f;
        }
        if let Some(paused) = p.find_similar_paused {
            self.find_similar_paused = paused;
        }
        if let Some(seen) = p.intro_seen {
            self.intro_seen = seen;
        }
        if p.window.is_some() {
            self.window = p.window;
        }
    }
}

/// The settings of one file; `None` when it is damaged. Read one by one: a value Horus can't
/// use costs that setting only, and never the place of the library.
fn parse(json: &[u8]) -> Option<Settings> {
    let mut s = Settings::default();
    for (key, value) in serde_json::from_slice::<Map<String, Value>>(json).ok()? {
        let one = Value::Object(Map::from_iter([(key, value)]));
        if let Ok(patch) = serde_json::from_value(one) {
            s.merge(patch);
        }
    }
    Some(s)
}

/// Settings are never worth failing over: without the file (a first run) they are the defaults,
/// and in place of a damaged one stands the one before it.
pub fn load(dir: &Path) -> Settings {
    let read = |name: &str| std::fs::read(dir.join(name));
    let now = match read(FILE) {
        Ok(json) => parse(&json),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Settings::default(),
        Err(_) => None,
    };
    let before = || parse(&read(BACKUP).ok()?);
    now.or_else(before).unwrap_or_default()
}

/// Atomic. The file that was there is kept as the backup, unless it is damaged.
pub fn save(dir: &Path, s: &Settings) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let file = dir.join(FILE);
    if let Ok(old) = std::fs::read(&file)
        && parse(&old).is_some()
    {
        // The change matters more than the backup of what was there before.
        if let Err(e) = write_atomic(&dir.join(BACKUP), &old) {
            eprintln!("Horus: {BACKUP} was not updated: {e}");
        }
    }
    let json = serde_json::to_vec_pretty(s).map_err(std::io::Error::other)?;
    write_atomic(&file, &json)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn patch_without_intro_keeps_it() {
        let mut s = Settings {
            intro_seen: true,
            ..Settings::default()
        };
        s.merge(SettingsPatch {
            theme: Some(Theme::Dark),
            ..SettingsPatch::default()
        });
        assert!(s.intro_seen, "a patch without introSeen keeps it");
        let mut fresh = Settings::default();
        assert!(!fresh.intro_seen);
        let p: SettingsPatch = serde_json::from_str(r#"{"introSeen":true}"#).unwrap();
        fresh.merge(p);
        assert!(fresh.intro_seen);
        // An old settings.json without the key loads as not seen: the intro plays once.
        let old: Settings = serde_json::from_str(r#"{"theme":"light"}"#).unwrap();
        assert!(!old.intro_seen);
    }

    #[test]
    fn a_bad_value_costs_only_itself_and_a_damaged_file_only_the_last_change() {
        // E9-2: a theme of another version, or half a file, asked for the library again.
        let dir = tempfile::tempdir().unwrap();
        let write = |json: &str| std::fs::write(dir.path().join(FILE), json).unwrap();
        assert_eq!(load(dir.path()), Settings::default(), "a first run");
        write(r#"{"lastLibrary":"D:/art","theme":"sepia","introSeen":true,"window":{"x":1}}"#);
        let mut s = load(dir.path());
        assert_eq!(s.last_library.as_deref(), Some("D:/art"));
        assert_eq!(
            (s.theme, s.intro_seen, s.window),
            (Theme::System, true, None)
        );
        save(dir.path(), &s).unwrap();
        s.theme = Theme::Dark;
        save(dir.path(), &s).unwrap();
        assert_eq!(load(dir.path()), s);
        write("{\"lastLibrary\":\"D:/a");
        s.theme = Theme::System;
        assert_eq!(load(dir.path()), s, "the one before the last change");
        save(dir.path(), &s).unwrap(); // and the damaged one is not kept in its place
        write("");
        assert_eq!(load(dir.path()), s);
        // A backup that can't be written stops no change.
        let blocked = dir.path().join(format!("{BACKUP}.tmp"));
        std::fs::create_dir(&blocked).unwrap();
        save(dir.path(), &s).unwrap();
        s.theme = Theme::Dark;
        save(dir.path(), &s).unwrap();
        assert_eq!(load(dir.path()), s);
    }
}
