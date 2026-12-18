//! Persisted settings: automation defaults off, survives restarts, and is
//! keyed by canonical root path rather than a transient root id.

mod fixtures;

use std::fs;

use fixtures::TestDir;
use foldgraph::core::settings::{
    AppSettings, SettingsData, SettingsPatch, SettingsStore, CURRENT_SETTINGS_VERSION,
    DEFAULT_DEPTH, DEFAULT_FOCUS_DEPTH, DEFAULT_LOAD_BATCH_SIZE, DENSITIES, DENSITY_COMFORTABLE,
    DENSITY_COMPACT, MAX_DEFAULT_DEPTH, MAX_FOCUS_DEPTH, MAX_LOAD_BATCH_SIZE, MIN_DEFAULT_DEPTH,
    MIN_FOCUS_DEPTH, MIN_LOAD_BATCH_SIZE, SETTINGS_FILE,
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
    assert_eq!(parsed.settings_version, 0, "an unversioned file is legacy");
    assert!(parsed.automation_roots.is_empty());
    // A fresh or corrupt profile starts at the current version, so it is never
    // mistaken for a legacy file and migrated.
    assert_eq!(
        SettingsData::default().settings_version,
        CURRENT_SETTINGS_VERSION
    );
}

#[test]
fn app_preferences_have_safe_defaults() {
    let data = TestDir::new("settings-preferences-default");
    let store = SettingsStore::load(data.path());
    assert_eq!(
        store.app_settings(),
        AppSettings {
            default_depth: DEFAULT_DEPTH,
            focus_depth: DEFAULT_FOCUS_DEPTH,
            load_batch_size: DEFAULT_LOAD_BATCH_SIZE,
            show_files: true,
            show_hidden: false,
            confirm_trash: true,
            animations: true,
            first_run_complete: false,
            tips_complete: false,
            reopen_last_root: false,
            minimap_visible: None,
            sort_by: "name".to_owned(),
            sort_dir: "asc".to_owned(),
            density: DENSITY_COMFORTABLE.to_owned(),
        }
    );
    assert_eq!(DEFAULT_DEPTH, 10);
    assert_eq!(DEFAULT_FOCUS_DEPTH, 4);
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
    assert_eq!(settings.focus_depth, DEFAULT_FOCUS_DEPTH);
    assert_eq!(settings.load_batch_size, DEFAULT_LOAD_BATCH_SIZE);
    assert!(settings.show_files);
    assert!(!settings.show_hidden);
    assert!(settings.confirm_trash);
    assert!(settings.animations);
    assert!(!settings.first_run_complete);
    assert!(!settings.tips_complete);
    assert!(!settings.reopen_last_root);
    assert_eq!(settings.minimap_visible, None);
    assert_eq!(store.automation_roots(), vec!["/tmp/example".to_owned()]);
}

#[test]
fn explicit_legacy_preferences_are_preserved() {
    let data = TestDir::new("settings-legacy-explicit");
    fs::write(
        data.path().join(SETTINGS_FILE),
        br#"{"defaultDepth":2,"showFiles":false}"#,
    )
    .expect("legacy settings");

    let store = SettingsStore::load(data.path());
    let settings = store.app_settings();
    assert_eq!(settings.default_depth, 2);
    // An unversioned profile counts as legacy, so RKS-46's show-files default
    // is applied once even though the file said false.
    assert!(settings.show_files);
    assert_eq!(settings.focus_depth, DEFAULT_FOCUS_DEPTH);
    assert_eq!(settings.load_batch_size, DEFAULT_LOAD_BATCH_SIZE);
}

#[test]
fn the_show_files_migration_runs_once_and_respects_later_toggles() {
    let data = TestDir::new("settings-migration");
    fs::write(
        data.path().join(SETTINGS_FILE),
        br#"{"defaultDepth":2,"showFiles":false}"#,
    )
    .expect("legacy settings");

    let mut store = SettingsStore::load(data.path());
    assert!(
        store.app_settings().show_files,
        "legacy profiles show files"
    );

    // The upgrade is persisted with the current version, so it is one time.
    let raw: SettingsData =
        serde_json::from_slice(&fs::read(data.path().join(SETTINGS_FILE)).expect("read settings"))
            .expect("settings JSON");
    assert_eq!(raw.settings_version, CURRENT_SETTINGS_VERSION);
    assert!(raw.show_files);

    store
        .update(&SettingsPatch {
            show_files: Some(false),
            ..SettingsPatch::default()
        })
        .expect("toggle show files");
    save(&mut store);

    let loaded = SettingsStore::load(data.path());
    assert!(
        !loaded.app_settings().show_files,
        "a later toggle must not be undone by another migration"
    );
    let raw: SettingsData =
        serde_json::from_slice(&fs::read(data.path().join(SETTINGS_FILE)).expect("read settings"))
            .expect("settings JSON");
    assert_eq!(raw.settings_version, CURRENT_SETTINGS_VERSION);
    assert!(!raw.show_files);
}

#[test]
fn a_versioned_profile_keeps_its_show_files_value() {
    let data = TestDir::new("settings-versioned");
    fs::write(
        data.path().join(SETTINGS_FILE),
        br#"{"settingsVersion":1,"showFiles":false}"#,
    )
    .expect("versioned settings");

    let store = SettingsStore::load(data.path());
    assert!(!store.app_settings().show_files);
}

#[test]
fn preferences_round_trip_through_the_file() {
    let data = TestDir::new("settings-preferences-roundtrip");
    let mut store = SettingsStore::load(data.path());
    store
        .update(&SettingsPatch {
            default_depth: Some(20),
            focus_depth: Some(6),
            load_batch_size: Some(8),
            show_files: Some(false),
            show_hidden: Some(true),
            confirm_trash: Some(false),
            animations: Some(false),
            first_run_complete: Some(true),
            tips_complete: Some(true),
            reopen_last_root: Some(true),
            minimap_visible: Some(true),
            sort_by: Some("size".to_owned()),
            sort_dir: Some("desc".to_owned()),
            density: Some(DENSITY_COMPACT.to_owned()),
        })
        .expect("update settings");
    save(&mut store);

    let loaded = SettingsStore::load(data.path());
    assert_eq!(
        loaded.app_settings(),
        AppSettings {
            default_depth: 20,
            focus_depth: 6,
            load_batch_size: 8,
            show_files: false,
            show_hidden: true,
            confirm_trash: false,
            animations: false,
            first_run_complete: true,
            tips_complete: true,
            reopen_last_root: true,
            minimap_visible: Some(true),
            sort_by: "size".to_owned(),
            sort_dir: "desc".to_owned(),
            density: DENSITY_COMPACT.to_owned(),
        }
    );
    assert_eq!(loaded.app_settings().minimap_visible, Some(true));
}

#[test]
fn startup_and_tips_preferences_default_off_and_round_trip() {
    let data = TestDir::new("settings-startup-tips");

    // An older file that predates both fields reads them as off.
    fs::write(
        data.path().join(SETTINGS_FILE),
        br#"{"settingsVersion":1,"firstRunComplete":true}"#,
    )
    .expect("older settings");
    let legacy = SettingsStore::load(data.path());
    assert!(!legacy.app_settings().tips_complete);
    assert!(!legacy.app_settings().reopen_last_root);

    let mut store = SettingsStore::load(data.path());
    store
        .update(&SettingsPatch {
            tips_complete: Some(true),
            reopen_last_root: Some(true),
            ..SettingsPatch::default()
        })
        .expect("enable startup and tips");
    save(&mut store);

    let loaded = SettingsStore::load(data.path());
    assert!(loaded.app_settings().tips_complete);
    assert!(loaded.app_settings().reopen_last_root);

    // An unrelated patch keeps both preferences.
    let mut store = loaded;
    store
        .update(&SettingsPatch {
            animations: Some(false),
            ..SettingsPatch::default()
        })
        .expect("unrelated update");
    assert!(store.app_settings().tips_complete);
    assert!(store.app_settings().reopen_last_root);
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
    assert_eq!(settings.focus_depth, DEFAULT_FOCUS_DEPTH);
    assert_eq!(settings.load_batch_size, DEFAULT_LOAD_BATCH_SIZE);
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

    for depth in [0, MIN_FOCUS_DEPTH - 1, MAX_FOCUS_DEPTH + 1, 99] {
        let error = store
            .update(&SettingsPatch {
                focus_depth: Some(depth),
                show_files: Some(true),
                ..SettingsPatch::default()
            })
            .expect_err("invalid focus depth must fail");
        assert!(error.contains("between"), "unexpected error: {error}");
    }

    for size in [0, MIN_LOAD_BATCH_SIZE - 1, MAX_LOAD_BATCH_SIZE + 1, 99] {
        let error = store
            .update(&SettingsPatch {
                load_batch_size: Some(size),
                show_files: Some(true),
                ..SettingsPatch::default()
            })
            .expect_err("invalid batch size must fail");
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
        br#"{"defaultDepth":0,"focusDepth":42,"loadBatchSize":0,"showFiles":true}"#,
    )
    .expect("out-of-range settings");

    let store = SettingsStore::load(data.path());
    assert_eq!(store.app_settings().default_depth, MIN_DEFAULT_DEPTH);
    assert_eq!(store.app_settings().focus_depth, MAX_FOCUS_DEPTH);
    assert_eq!(store.app_settings().load_batch_size, MIN_LOAD_BATCH_SIZE);
    assert!(store.app_settings().show_files);

    fs::write(
        data.path().join(SETTINGS_FILE),
        br#"{"defaultDepth":42,"focusDepth":0,"loadBatchSize":42}"#,
    )
    .expect("out-of-range settings");
    let store = SettingsStore::load(data.path());
    assert_eq!(store.app_settings().default_depth, MAX_DEFAULT_DEPTH);
    assert_eq!(store.app_settings().focus_depth, MIN_FOCUS_DEPTH);
    assert_eq!(store.app_settings().load_batch_size, MAX_LOAD_BATCH_SIZE);
}

#[test]
fn minimap_visibility_is_tri_state_and_persists() {
    let data = TestDir::new("settings-minimap");
    let mut store = SettingsStore::load(data.path());
    // Automatic by default: the renderer picks on/off from the graph size.
    assert_eq!(store.app_settings().minimap_visible, None);

    // Missing field in an older profile reads as automatic.
    fs::write(data.path().join(SETTINGS_FILE), br#"{"showFiles":true}"#).expect("legacy settings");
    let legacy = SettingsStore::load(data.path());
    assert_eq!(legacy.app_settings().minimap_visible, None);

    store
        .update(&SettingsPatch {
            minimap_visible: Some(false),
            ..SettingsPatch::default()
        })
        .expect("hide minimap");
    save(&mut store);
    assert_eq!(
        SettingsStore::load(data.path())
            .app_settings()
            .minimap_visible,
        Some(false)
    );

    store
        .update(&SettingsPatch {
            minimap_visible: Some(true),
            ..SettingsPatch::default()
        })
        .expect("show minimap");
    save(&mut store);
    assert_eq!(
        SettingsStore::load(data.path())
            .app_settings()
            .minimap_visible,
        Some(true)
    );

    // An unrelated patch keeps the explicit preference.
    store
        .update(&SettingsPatch {
            animations: Some(false),
            ..SettingsPatch::default()
        })
        .expect("unrelated update");
    assert_eq!(store.app_settings().minimap_visible, Some(true));
    let raw: SettingsData =
        serde_json::from_slice(&fs::read(data.path().join(SETTINGS_FILE)).expect("read settings"))
            .expect("settings JSON");
    assert_eq!(raw.minimap_visible, Some(true));
}

#[test]
fn sort_preferences_default_validate_and_round_trip() {
    let data = TestDir::new("settings-sort");
    let store = SettingsStore::load(data.path());
    assert_eq!(store.app_settings().sort_by, "name");
    assert_eq!(store.app_settings().sort_dir, "asc");

    // Older profiles without the fields take the defaults.
    fs::write(
        data.path().join(SETTINGS_FILE),
        br#"{"settingsVersion":1,"showFiles":true}"#,
    )
    .expect("older settings");
    let legacy = SettingsStore::load(data.path());
    assert_eq!(legacy.app_settings().sort_by, "name");
    assert_eq!(legacy.app_settings().sort_dir, "asc");

    let mut store = legacy;
    for (sort_by, sort_dir) in [
        ("name", "desc"),
        ("size", "asc"),
        ("modified", "desc"),
        ("kind", "asc"),
    ] {
        store
            .update(&SettingsPatch {
                sort_by: Some(sort_by.to_owned()),
                sort_dir: Some(sort_dir.to_owned()),
                ..SettingsPatch::default()
            })
            .expect("valid sort preferences");
        save(&mut store);
        let loaded = SettingsStore::load(data.path());
        assert_eq!(loaded.app_settings().sort_by, sort_by);
        assert_eq!(loaded.app_settings().sort_dir, sort_dir);
    }

    for invalid in ["", "date", "Size", "largest"] {
        let error = store
            .update(&SettingsPatch {
                sort_by: Some(invalid.to_owned()),
                animations: Some(false),
                ..SettingsPatch::default()
            })
            .expect_err("unknown sort field must be rejected");
        assert!(error.contains("sortBy"), "unexpected error: {error}");
    }
    for invalid in ["", "ascending", "DESC", "up"] {
        let error = store
            .update(&SettingsPatch {
                sort_dir: Some(invalid.to_owned()),
                animations: Some(false),
                ..SettingsPatch::default()
            })
            .expect_err("unknown sort direction must be rejected");
        assert!(error.contains("sortDir"), "unexpected error: {error}");
    }
    // Rejected patches left every preference untouched.
    assert_eq!(store.app_settings().sort_by, "kind");
    assert_eq!(store.app_settings().sort_dir, "asc");
    assert!(store.app_settings().animations);

    // An unknown value in a hand-edited file is normalized to the defaults.
    fs::write(
        data.path().join(SETTINGS_FILE),
        br#"{"settingsVersion":1,"sortBy":"bogus","sortDir":"sideways"}"#,
    )
    .expect("invalid sort settings");
    let normalized = SettingsStore::load(data.path());
    assert_eq!(normalized.app_settings().sort_by, "name");
    assert_eq!(normalized.app_settings().sort_dir, "asc");
}

#[test]
fn density_defaults_to_comfortable_and_round_trips() {
    let data = TestDir::new("settings-density");
    let store = SettingsStore::load(data.path());
    assert_eq!(
        store.app_settings().density,
        DENSITY_COMFORTABLE,
        "a fresh profile is comfortable"
    );
    assert_eq!(DENSITIES, &[DENSITY_COMFORTABLE, DENSITY_COMPACT]);

    // An older file without the field reads the default.
    fs::write(
        data.path().join(SETTINGS_FILE),
        br#"{"settingsVersion":1,"sortDir":"desc"}"#,
    )
    .expect("older settings");
    assert_eq!(
        SettingsStore::load(data.path()).app_settings().density,
        DENSITY_COMFORTABLE
    );

    let mut store = SettingsStore::load(data.path());
    store
        .update(&SettingsPatch {
            density: Some(DENSITY_COMPACT.to_owned()),
            ..SettingsPatch::default()
        })
        .expect("set compact density");
    save(&mut store);
    assert_eq!(
        SettingsStore::load(data.path()).app_settings().density,
        DENSITY_COMPACT
    );
}

#[test]
fn density_rejects_unknown_values_and_normalizes_hand_edits() {
    let data = TestDir::new("settings-density-invalid");
    let mut store = SettingsStore::load(data.path());
    let before = store.app_settings();
    let error = store
        .update(&SettingsPatch {
            density: Some("cozy".to_owned()),
            ..SettingsPatch::default()
        })
        .expect_err("unknown density must be rejected");
    assert!(error.contains("density"));
    assert_eq!(store.app_settings(), before, "a bad patch changes nothing");

    fs::write(
        data.path().join(SETTINGS_FILE),
        br#"{"settingsVersion":1,"density":"cozy"}"#,
    )
    .expect("hand-edited settings");
    assert_eq!(
        SettingsStore::load(data.path()).app_settings().density,
        DENSITY_COMFORTABLE,
        "load normalizes an unknown value to the default"
    );
}
