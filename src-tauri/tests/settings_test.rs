//! Persisted settings: automation defaults off, survives restarts, and is
//! keyed by canonical root path rather than a transient root id.

mod fixtures;

use std::fs;

use fixtures::TestDir;
use foldgraph::core::settings::{
    AppSettings, SettingsData, SettingsPatch, SettingsStore, DEFAULT_DEPTH, MAX_DEFAULT_DEPTH,
    MIN_DEFAULT_DEPTH, SETTINGS_FILE,
};

fn save(store: &mut SettingsStore) {
    store
        .write_snapshot()
        .expect("settings snapshot")
        .write()
        .expect("write settings");
}

#[test]
fn missing_or_corrupt_settings_mean_automation_off() {
    let data = TestDir::new("settings-missing");
    let root = data.dir("root");

    let store = SettingsStore::load(data.path());
    assert!(!store.is_automation_enabled(&root));
    assert!(store.automation_roots().is_empty());

    fs::write(data.path().join(SETTINGS_FILE), b"{ not json").expect("corrupt settings");
    let store = SettingsStore::load(data.path());
    assert!(
        !store.is_automation_enabled(&root),
        "a corrupt file must fall back to off, never to on"
    );
}

#[test]
fn automation_opt_in_round_trips_through_the_file() {
    let data = TestDir::new("settings-roundtrip");
    let root = data.dir("root");
    let other = data.dir("other");

    let mut store = SettingsStore::load(data.path());
    store.set_automation(&root, true);
    save(&mut store);

    assert!(store.is_automation_enabled(&root));
    assert!(!store.is_automation_enabled(&other));

    let loaded = SettingsStore::load(data.path());
    assert!(loaded.is_automation_enabled(&root));
    assert!(!loaded.is_automation_enabled(&other));
    assert_eq!(loaded.automation_roots().len(), 1);

    let raw: SettingsData =
        serde_json::from_slice(&fs::read(data.path().join(SETTINGS_FILE)).expect("read settings"))
            .expect("settings JSON");
    assert_eq!(raw.automation_roots.len(), 1);
}

#[test]
fn disabling_removes_the_opt_in_and_persists() {
    let data = TestDir::new("settings-disable");
    let root = data.dir("root");

    let mut store = SettingsStore::load(data.path());
    store.set_automation(&root, true);
    save(&mut store);
    store.set_automation(&root, false);
    save(&mut store);

    assert!(!store.is_automation_enabled(&root));
    let loaded = SettingsStore::load(data.path());
    assert!(!loaded.is_automation_enabled(&root));
    assert!(loaded.automation_roots().is_empty());
}

#[test]
fn roots_are_keyed_by_canonical_path() {
    let data = TestDir::new("settings-keys");
    let root = data.dir("root");

    let mut store = SettingsStore::load(data.path());
    store.set_automation(&root, true);
    save(&mut store);

    // An equivalent path that still contains `..` keys to the same root.
    let indirect = root.join("..").join("root");
    assert_eq!(fs::canonicalize(&indirect).expect("canonical"), root);
    assert!(store.is_automation_enabled(&indirect));

    let loaded = SettingsStore::load(data.path());
    assert!(loaded.is_automation_enabled(&indirect));
}

#[test]
fn missing_fields_use_serde_defaults() {
    let parsed: SettingsData = serde_json::from_str("{}").expect("empty settings object");
    assert_eq!(parsed, SettingsData::default());
    assert!(parsed.automation_roots.is_empty());
}

#[test]
fn app_preferences_have_safe_defaults() {
    let data = TestDir::new("settings-preferences-default");
    let store = SettingsStore::load(data.path());
    assert_eq!(
        store.app_settings(),
        AppSettings {
            default_depth: DEFAULT_DEPTH,
            show_files: false,
            show_hidden: false,
            confirm_trash: true,
            animations: true,
            first_run_complete: false,
        }
    );
}

#[test]
fn a_legacy_file_with_only_automation_roots_still_loads() {
    let data = TestDir::new("settings-legacy");
    fs::write(
        data.path().join(SETTINGS_FILE),
        br#"{"automationRoots":["/tmp/example"]}"#,
    )
    .expect("legacy settings");

    let store = SettingsStore::load(data.path());
    let settings = store.app_settings();
    assert_eq!(settings.default_depth, DEFAULT_DEPTH);
    assert!(!settings.show_files);
    assert!(!settings.show_hidden);
    assert!(settings.confirm_trash);
    assert!(settings.animations);
    assert!(!settings.first_run_complete);
    assert_eq!(store.automation_roots(), vec!["/tmp/example".to_owned()]);
}

#[test]
fn preferences_round_trip_through_the_file() {
    let data = TestDir::new("settings-preferences-roundtrip");
    let mut store = SettingsStore::load(data.path());
    store
        .update(&SettingsPatch {
            default_depth: Some(5),
            show_files: Some(true),
            show_hidden: Some(true),
            confirm_trash: Some(false),
            animations: Some(false),
            first_run_complete: Some(true),
        })
        .expect("update settings");
    save(&mut store);

    let loaded = SettingsStore::load(data.path());
    assert_eq!(
        loaded.app_settings(),
        AppSettings {
            default_depth: 5,
            show_files: true,
            show_hidden: true,
            confirm_trash: false,
            animations: false,
            first_run_complete: true,
        }
    );
}

#[test]
fn partial_updates_keep_unmentioned_fields() {
    let data = TestDir::new("settings-partial");
    let mut store = SettingsStore::load(data.path());
    store
        .update(&SettingsPatch {
            show_files: Some(true),
            ..SettingsPatch::default()
        })
        .expect("partial update");
    let settings = store.app_settings();
    assert!(settings.show_files);
    assert_eq!(settings.default_depth, DEFAULT_DEPTH);
    assert!(settings.confirm_trash);
}

#[test]
fn an_out_of_range_depth_is_rejected_without_mutating() {
    let data = TestDir::new("settings-depth");
    let mut store = SettingsStore::load(data.path());

    for depth in [0, MIN_DEFAULT_DEPTH - 1, MAX_DEFAULT_DEPTH + 1, 99] {
        let error = store
            .update(&SettingsPatch {
                default_depth: Some(depth),
                show_files: Some(true),
                ..SettingsPatch::default()
            })
            .expect_err("invalid depth must fail");
        assert!(error.contains("between"), "unexpected error: {error}");
    }

    assert_eq!(
        store.app_settings(),
        AppSettings::from(&SettingsData::default())
    );
}

#[test]
fn an_out_of_range_depth_in_the_file_is_normalized() {
    let data = TestDir::new("settings-normalize");
    fs::write(
        data.path().join(SETTINGS_FILE),
        br#"{"defaultDepth":0,"showFiles":true}"#,
    )
    .expect("out-of-range settings");

    let store = SettingsStore::load(data.path());
    assert_eq!(store.app_settings().default_depth, MIN_DEFAULT_DEPTH);
    assert!(store.app_settings().show_files);

    fs::write(data.path().join(SETTINGS_FILE), br#"{"defaultDepth":42}"#)
        .expect("out-of-range settings");
    let store = SettingsStore::load(data.path());
    assert_eq!(store.app_settings().default_depth, MAX_DEFAULT_DEPTH);
}
