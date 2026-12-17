//! Sample workspace generator: shape, idempotence, clobber refusal, reset,
//! symlink/containment protection, and node caps.

mod fixtures;

use std::fs;
use std::path::{Path, PathBuf};

use fixtures::TestDir;
use foldgraph::core::sample::{
    create_sample_workspace, sample_directory, sample_entries, SampleError, SAMPLE_DIR_NAME,
    SAMPLE_NODE_CAP,
};
use foldgraph::state::AppState;

fn collect_entries(root: &Path) -> Vec<PathBuf> {
    fn walk(root: &Path, dir: &Path, out: &mut Vec<PathBuf>) {
        for entry in fs::read_dir(dir).expect("read sample dir") {
            let entry = entry.expect("sample entry");
            let path = entry.path();
            let metadata = fs::symlink_metadata(&path).expect("stat sample entry");
            assert!(
                !metadata.file_type().is_symlink(),
                "sample must not contain symlinks: {}",
                path.display()
            );
            assert!(
                path.starts_with(root),
                "sample entry escaped its root: {}",
                path.display()
            );
            out.push(path.clone());
            if metadata.is_dir() {
                walk(root, &path, out);
            }
        }
    }
    let mut entries = Vec::new();
    walk(root, root, &mut entries);
    entries
}

fn assert_sample_shape(root: &Path) {
    assert_eq!(
        root.file_name().and_then(|name| name.to_str()),
        Some(SAMPLE_DIR_NAME)
    );
    let entries = collect_entries(root);
    assert!(
        (60..=90).contains(&entries.len()),
        "expected 60–90 sample nodes, found {}",
        entries.len()
    );
    assert!(
        entries.len() <= SAMPLE_NODE_CAP,
        "sample exceeded the node cap: {} > {SAMPLE_NODE_CAP}",
        entries.len()
    );

    let root_children: Vec<String> = fs::read_dir(root)
        .expect("read sample root")
        .map(|entry| {
            entry
                .expect("root entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    for expected in [
        "Projects",
        "Documents",
        "Media",
        "Downloads",
        "node_modules",
        "Empty",
        "Deep",
    ] {
        assert!(
            root_children.iter().any(|name| name == expected),
            "missing sample folder {expected}"
        );
    }

    // Downloads: exactly 14 children for the 5-row preview + "+9 more".
    let downloads = root.join("Downloads");
    assert_eq!(
        fs::read_dir(&downloads).expect("read Downloads").count(),
        14,
        "Downloads must have exactly 14 children"
    );

    // node_modules: heavy-name folder with at least 20 direct entries.
    let node_modules = root.join("node_modules");
    let heavy_children = fs::read_dir(&node_modules)
        .expect("read node_modules")
        .count();
    assert!(
        heavy_children >= 20,
        "node_modules should be a heavy folder, found {heavy_children} entries"
    );

    // Empty folder: truly empty.
    let empty = root.join("Empty");
    assert_eq!(
        fs::read_dir(&empty).expect("read Empty").count(),
        0,
        "Empty must have no children"
    );

    // Deep chain: six folders below the root ending in a file.
    let deep_dir = root
        .join("Deep")
        .join("Level 2")
        .join("Level 3")
        .join("Level 4")
        .join("Level 5")
        .join("Level 6");
    let deep_file = deep_dir.join("treasure.md");
    assert!(deep_dir.is_dir(), "deep chain folder missing");
    assert!(deep_file.is_file(), "deep chain file missing");
    let relative_depth = deep_dir
        .strip_prefix(root)
        .expect("deep chain inside root")
        .components()
        .count();
    assert!(
        relative_depth >= 6,
        "deep chain is only {relative_depth} deep"
    );

    // Nested project folders with markdown, JSON, code, and image files.
    for file in [
        "Projects/README.md",
        "Projects/Analysis/metrics.json",
        "Projects/Website/app.js",
        "Projects/Website/assets/logo.svg",
        "Projects/Website/assets/hero.png",
        "Documents/Plan.md",
        "Media/Photos/sunset.jpg",
    ] {
        let path = root.join(file);
        assert!(path.is_file(), "missing sample file {file}");
        assert!(
            fs::metadata(&path).expect("stat file").len() > 0,
            "sample file {file} must have content"
        );
    }
}

#[test]
fn creates_the_documented_sample_shape_and_stays_under_the_cap() {
    let data = TestDir::new("sample-shape");
    let target = create_sample_workspace(data.path(), false).expect("create sample");
    assert_eq!(target, sample_directory(data.path()));
    assert_eq!(
        target.file_name().and_then(|name| name.to_str()),
        Some(SAMPLE_DIR_NAME)
    );
    assert_sample_shape(&target);

    // The sample plan itself is deterministic, safe, and within the cap.
    assert_eq!(SAMPLE_NODE_CAP, 90);
    let entries = sample_entries();
    assert!(
        (60..=90).contains(&entries.len()),
        "sample plan has {} entries",
        entries.len()
    );
    assert!(entries.len() <= SAMPLE_NODE_CAP);
    let mut seen = std::collections::HashSet::new();
    for entry in &entries {
        assert!(
            seen.insert(entry.path),
            "duplicate sample entry {}",
            entry.path
        );
        assert!(!entry.path.starts_with('/'), "absolute sample entry");
        assert!(
            !entry
                .path
                .split('/')
                .any(|part| part == ".." || part.is_empty()),
            "unsafe sample entry {}",
            entry.path
        );
    }
    assert_eq!(collect_entries(&target).len(), entries.len());

    // Nothing is written outside the sample folder under app data.
    let data_children: Vec<String> = fs::read_dir(data.path())
        .expect("read app data")
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(data_children, vec![SAMPLE_DIR_NAME.to_owned()]);
}

#[test]
fn second_call_is_idempotent_and_never_clobbers_a_sentinel() {
    let data = TestDir::new("sample-idempotent");
    let target = create_sample_workspace(data.path(), false).expect("first create");
    let initial_count = collect_entries(&target).len();

    let sentinel = target.join("my-edit.txt");
    fs::write(&sentinel, b"keep me").expect("write sentinel");
    let readme = target.join("README.md");
    fs::write(&readme, b"edited by the user").expect("edit sample README");

    let again = create_sample_workspace(data.path(), false).expect("second create");
    assert_eq!(again, target);
    assert_eq!(fs::read(&sentinel).expect("sentinel survives"), b"keep me");
    assert_eq!(
        fs::read(&readme).expect("edited README survives"),
        b"edited by the user"
    );
    assert_eq!(
        collect_entries(&target).len(),
        initial_count + 1,
        "second call must not rewrite the existing sample"
    );
}

#[test]
fn refuses_to_clobber_a_non_empty_existing_directory() {
    let data = TestDir::new("sample-clobber");
    let target = sample_directory(data.path());
    fs::create_dir_all(&target).expect("existing sample dir");
    fs::write(target.join("keep.txt"), b"precious").expect("sentinel");

    let returned = create_sample_workspace(data.path(), false).expect("returns existing");
    assert_eq!(returned, target);
    assert_eq!(
        fs::read(target.join("keep.txt")).expect("sentinel intact"),
        b"precious"
    );
    assert!(
        !target.join("Projects").exists(),
        "a non-empty target must be returned untouched"
    );
}

#[test]
fn reset_replaces_the_sample_and_removes_edits() {
    let data = TestDir::new("sample-reset");
    let target = create_sample_workspace(data.path(), false).expect("create");
    let sentinel = target.join("sentinel.txt");
    fs::write(&sentinel, b"remove me").expect("sentinel");
    fs::write(target.join("README.md"), b"changed").expect("edit README");

    let reset = create_sample_workspace(data.path(), true).expect("reset sample");
    assert_eq!(reset, target);
    assert!(
        !sentinel.exists(),
        "reset must remove user edits in the sample"
    );
    assert!(
        String::from_utf8_lossy(&fs::read(target.join("README.md")).expect("README"))
            .contains("FoldGraph Sample Workspace"),
        "reset must restore the original sample files"
    );
    assert_sample_shape(&target);
}

#[test]
fn reset_recreates_a_previously_empty_directory() {
    let data = TestDir::new("sample-reset-empty");
    let target = sample_directory(data.path());
    fs::create_dir_all(&target).expect("empty sample dir");
    let reset = create_sample_workspace(data.path(), true).expect("reset empty");
    assert_eq!(reset, target);
    assert_sample_shape(&target);
}

#[cfg(unix)]
#[test]
fn refuses_a_symlink_target_even_with_reset() {
    use std::os::unix::fs::symlink;

    let data = TestDir::new("sample-symlink");
    let outside = TestDir::new("sample-symlink-outside");
    let precious = outside.file("precious.txt", b"do not touch");
    let target = sample_directory(data.path());
    symlink(outside.path(), &target).expect("symlink sample target");

    for reset in [false, true] {
        let error = create_sample_workspace(data.path(), reset)
            .expect_err("symlink target must be refused");
        assert!(
            matches!(error, SampleError::Symlink(_)),
            "unexpected error for reset={reset}: {error}"
        );
        assert!(
            precious.exists() && fs::read(&precious).expect("precious") == b"do not touch",
            "refusal must never follow or delete through the symlink"
        );
        assert_eq!(
            fs::read_dir(outside.path()).expect("outside dir").count(),
            1,
            "no sample files may be written through the symlink"
        );
    }
}

#[test]
fn state_opens_the_sample_and_records_it_as_a_recent() {
    let data = TestDir::new("sample-state");
    let state = AppState::new(data.path());

    let info = state.create_sample_workspace(false).expect("open sample");
    assert_eq!(info.name, SAMPLE_DIR_NAME);
    assert_eq!(info.path, sample_directory(data.path()).to_string_lossy());
    assert_eq!(state.recents().len(), 1);
    assert_eq!(state.recents()[0].root_id, info.root_id);

    let listing = state
        .list_children(&info.root_id, "")
        .expect("list sample root");
    assert!(listing.nodes.iter().any(|node| node.name == "Downloads"));
    assert!(listing
        .nodes
        .iter()
        .any(|node| node.name == "node_modules" && node.heavy));
    assert!(listing.nodes.iter().any(|node| node.name == "Empty"));

    let downloads = listing
        .nodes
        .iter()
        .find(|node| node.name == "Downloads")
        .expect("Downloads row");
    let listing = state
        .list_children(&info.root_id, &downloads.path)
        .expect("list Downloads");
    assert_eq!(listing.total, 14);
    assert_eq!(listing.nodes.len(), 14);

    // Idempotent second call keeps the same root id and preserves edits.
    let sentinel = sample_directory(data.path()).join("sentinel.txt");
    fs::write(&sentinel, b"kept").expect("sentinel");
    let second = state.create_sample_workspace(false).expect("second open");
    assert_eq!(second.root_id, info.root_id);
    assert_eq!(fs::read(&sentinel).expect("sentinel"), b"kept");
    assert_eq!(state.recents().len(), 1);

    // Explicit reset replaces the directory while keeping the root open.
    let reset = state.create_sample_workspace(true).expect("reset open");
    assert_eq!(reset.root_id, info.root_id);
    assert!(!sentinel.exists());
    state
        .list_children(&info.root_id, "")
        .expect("root still attached after reset");
}
