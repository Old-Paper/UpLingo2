use chrono::{Duration as ChronoDuration, Utc};
use inchwise_desktop_lib::state::backups::{
    prune_backups_with_options, PruneReport,
};
use inchwise_desktop_lib::state::canonical::{CanonicalJson, StatePayload};
use inchwise_desktop_lib::state::lock::StateLock;
use inchwise_desktop_lib::state::model::{
    AccountRecord, BenchmarkVideoDownloadState, PublishScheduleRecord, PublishScheduleStatus,
    WorkspaceState,
};
use inchwise_desktop_lib::state::numeric::{ChineseNumberParser, MetricCeiling};
use inchwise_desktop_lib::state::{StateError, WorkspacePaths, WorkspaceStore};
use serde_json::{json, Map, Value};
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};

struct TempWorkspace {
    dir: PathBuf,
}

impl TempWorkspace {
    fn new(tag: &str) -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "inchwise_m02_it_{tag}_{}_{}",
            std::process::id(),
            nanos
        ));
        fs::create_dir_all(&dir).unwrap();
        Self { dir }
    }

    fn path(&self) -> &Path {
        &self.dir
    }
}

impl Drop for TempWorkspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

fn fixture_path(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join(name)
}

#[test]
fn canonical_golden_vectors_match_swift_byte_for_byte() {
    let raw = fs::read_to_string(fixture_path("canonical_golden_vectors.json")).unwrap();
    let vectors: Vec<Value> = serde_json::from_str(&raw).unwrap();
    assert!(vectors.len() >= 40, "expected >= 40 golden vectors");

    for entry in &vectors {
        let name = entry["name"].as_str().unwrap();
        let expected_canonical = entry["expectedCanonical"].as_str().unwrap();
        let expected_hash = entry["expectedHash"].as_str().unwrap();
        let input_map = entry["input"].as_object().unwrap();

        let actual_bytes = CanonicalJson::canonical_state_bytes(input_map);
        let actual_str = String::from_utf8(actual_bytes).unwrap();
        assert_eq!(
            actual_str, expected_canonical,
            "canonical bytes mismatch for vector '{name}'"
        );

        let actual_hash = CanonicalJson::state_hash(input_map);
        assert_eq!(
            actual_hash, expected_hash,
            "stateHash mismatch for vector '{name}'"
        );

        let payload = StatePayload::from_map(input_map);
        assert_eq!(
            payload.hash(),
            expected_hash,
            "StatePayload hash mismatch for vector '{name}'"
        );
    }
}

#[test]
fn canonical_non_finite_f64_formats_as_null() {
    assert_eq!(CanonicalJson::format_f64(f64::NAN), "null");
    assert_eq!(CanonicalJson::format_f64(f64::INFINITY), "null");
    assert_eq!(CanonicalJson::format_f64(f64::NEG_INFINITY), "null");
    assert_eq!(CanonicalJson::format_f64(-0.0), "0");
    assert_eq!(CanonicalJson::format_f64(0.0), "0");
}

#[test]
fn canonical_hash_is_invariant_to_key_order_and_crlf() {
    let raw = fs::read_to_string(fixture_path("state_v2_full.json")).unwrap();
    let parsed: Value = serde_json::from_str(&raw).unwrap();
    let expected_hash = parsed["coreMeta"]["stateHash"].as_str().unwrap().to_string();

    fn reverse_value(val: &Value) -> Value {
        match val {
            Value::Array(arr) => Value::Array(arr.iter().map(reverse_value).collect()),
            Value::Object(map) => {
                let mut out = Map::new();
                for (k, v) in map.iter().rev() {
                    out.insert(k.clone(), reverse_value(v));
                }
                Value::Object(out)
            }
            other => other.clone(),
        }
    }

    let reversed = reverse_value(&parsed);
    let crlf = serde_json::to_string_pretty(&reversed)
        .unwrap()
        .replace('\n', "\r\n");
    let reparsed = WorkspaceState::from_bytes(crlf.as_bytes()).unwrap();
    assert_eq!(reparsed.snapshot.hash, expected_hash);
}

#[test]
fn state_v2_full_fixture_lossless_load_typed_views_and_roundtrip() {
    let ws = TempWorkspace::new("v2_full_roundtrip");
    let raw_bytes = fs::read(fixture_path("state_v2_full.json")).unwrap();
    let original_val: Value = serde_json::from_slice(&raw_bytes).unwrap();
    let original_hash = original_val["coreMeta"]["stateHash"]
        .as_str()
        .unwrap()
        .to_string();

    let paths = WorkspacePaths::new(ws.path());
    fs::write(&paths.state_file, &raw_bytes).unwrap();

    // Read-only open must preserve exact hash and parse all domain entities cleanly
    let ro_store = WorkspaceStore::open_read_only(ws.path(), true).unwrap();
    assert_eq!(ro_store.snapshot().hash, original_hash);
    assert_eq!(ro_store.snapshot().revision, 7);
    assert!(ro_store.is_isolated_root());
    assert!(!ro_store.uses_keychain());

    let state = ro_store.state();
    state.validate_v2_envelope().unwrap();
    assert_eq!(state.accounts().len(), 8);
    assert_eq!(state.platform_bindings().len(), 2);
    assert_eq!(state.account_snapshots().len(), 1);
    assert!(state.account_snapshots()[0].likes.is_none());
    assert_eq!(state.account_csv_mappings().len(), 1);
    assert_eq!(state.follower_attempt_days().len(), 1);
    let works = state.follower_works("acc_mock_bili");
    assert_eq!(works.len(), 2);
    assert_eq!(works[0].work.id, "BV1mock000001");
    assert_eq!(works[1].work.id, "BV1legacy0002");
    assert_eq!(works[1].work.title, "历史元组作品");
    assert_eq!(state.follower_works_owners().len(), 1);
    let lists = state.follower_works_lists();
    assert_eq!(lists.len(), 2);
    assert_eq!(lists["acc_mock_bili"].seen_count_hint, Some(1));
    assert_eq!(lists["acc_mock_yt#shorts"].seen.len(), 2);
    assert_eq!(state.follower_work_history()["acc_mock_bili"]["BV1mock000001"].len(), 1);
    assert_eq!(state.follower_review_notes().len(), 1);
    assert_eq!(state.work_reviews().len(), 1);
    let schedules = state.publish_schedules();
    assert_eq!(schedules.len(), 2);
    assert_eq!(schedules[0].status, PublishScheduleStatus::Scheduled);
    assert_eq!(schedules[1].status, PublishScheduleStatus::Drafting);
    assert_eq!(state.benchmark_accounts().len(), 1);
    assert_eq!(state.benchmark_snapshots()["bench_mock00000001"].len(), 1);
    assert_eq!(state.benchmark_works()["bench_mock00000001"].works.len(), 1);
    let bvideos = state.benchmark_videos();
    assert_eq!(bvideos.len(), 1);
    assert_eq!(
        bvideos[0].download_state,
        BenchmarkVideoDownloadState::Other("idle".into())
    );

    // Writable open + typed mutation preserving unknown fields and null-vs-omitted
    let mut store = WorkspaceStore::open(ws.path(), true).unwrap();
    assert_eq!(store.snapshot().hash, original_hash);
    assert_eq!(store.snapshot().revision, 7);

    let mut acct = store.state().accounts()[0].clone();
    acct.notes = "updated-note".into();
    store.state_mut().upsert_account(&acct);

    let sched_new = PublishScheduleRecord {
        id: "sched_mock00000003".into(),
        title: "新增排期".into(),
        brand: "示例品牌A".into(),
        platforms: vec!["TikTok".into()],
        scheduled_day: "2026-12-01".into(),
        status: PublishScheduleStatus::Producing,
        notes: "".into(),
        benchmark_video_id: None,
        linked_work_id: None,
        origin_type: None,
        benchmark_clip_range: None,
        hook_archetype: None,
        platform_variants: None,
        triage_state: None,
        created_at: "2026-11-26T00:00:00Z".into(),
        updated_at: "2026-11-26T00:00:00Z".into(),
    };
    store.state_mut().upsert_publish_schedule(&sched_new);
    store.persist("update_account_and_schedule").unwrap();
    assert_eq!(store.snapshot().revision, 8);

    let reloaded = WorkspaceStore::open_read_only(ws.path(), true).unwrap();
    assert_eq!(reloaded.snapshot().revision, 8);
    assert_eq!(reloaded.snapshot().hash, store.snapshot().hash);

    // Unknown nested fields, customTag, scheduleSlots, null vs omitted must all survive intact
    let disk_val: Value = serde_json::from_slice(&fs::read(&paths.state_file).unwrap()).unwrap();
    assert_eq!(disk_val["accounts"][0]["customTag"], "keep-me");
    assert_eq!(
        disk_val["scheduleSlots"],
        original_val["scheduleSlots"]
    );
    assert_eq!(
        disk_val["extraCompatField"],
        original_val["extraCompatField"]
    );
    assert_eq!(
        disk_val["publishSchedules"][0]["linkedWorkID"],
        Value::Null
    );
    assert!(disk_val["publishSchedules"][1]
        .as_object()
        .unwrap()
        .get("linkedWorkID")
        .is_none());
    assert_eq!(disk_val["benchmarkVideos"][0]["downloadState"], "idle");
    assert_eq!(disk_val["accountSnapshots"][0]["likes"], Value::Null);
}

#[test]
fn empty_workspace_init_and_v1_migration_without_personal_presets() {
    let ws_init = TempWorkspace::new("empty_init");
    let store = WorkspaceStore::open(ws_init.path(), true).unwrap();
    assert_eq!(store.snapshot().revision, 0);
    store.state().validate_v2_envelope().unwrap();
    assert!(store.state().accounts().is_empty());

    let disk_text = fs::read_to_string(store.paths().state_file.clone()).unwrap();
    assert!(!disk_text.contains("墨点实验室"));
    assert!(!disk_text.contains("莫扬"));
    assert!(!disk_text.contains("monid_live_"));

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let dir_mode = fs::metadata(ws_init.path()).unwrap().permissions().mode() & 0o777;
        let file_mode = fs::metadata(&store.paths().state_file)
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(dir_mode, 0o700);
        assert_eq!(file_mode, 0o600);
    }

    // v1 -> v2 migration
    let ws_v1 = TempWorkspace::new("v1_migrate");
    let v1_json = json!({
        "version": 1,
        "accounts": [{ "id": "acc_v1", "platform": "B站", "handle": "old_creator" }],
        "items": [{ "id": "item_v1", "title": "Legacy Item", "status": "published", "platform": "B站" }],
        "metrics": [{ "id": "m_v1", "itemId": "item_v1", "views": 100 }]
    });
    fs::write(
        ws_v1.path().join("state.json"),
        serde_json::to_vec_pretty(&v1_json).unwrap(),
    )
    .unwrap();
    let migrated = WorkspaceStore::open(ws_v1.path(), true).unwrap();
    migrated.state().validate_v2_envelope().unwrap();
    assert_eq!(migrated.state().raw["items"].as_array().unwrap().len(), 1);
    assert_eq!(migrated.state().raw["metrics"].as_array().unwrap().len(), 1);
    assert_eq!(migrated.state().raw["episodes"].as_array().unwrap().len(), 1);
    assert_eq!(migrated.state().raw["releases"].as_array().unwrap().len(), 1);
    assert_eq!(
        migrated.state().raw["metricSnapshots"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn read_only_open_creates_nothing_and_rejects_mutations() {
    let ws = TempWorkspace::new("read_only_zero_write");
    let uncreated_root = ws.path().join("never_created_subdir");

    let mut store = WorkspaceStore::open_read_only(&uncreated_root, true).unwrap();
    assert!(!uncreated_root.exists());
    assert!(store.is_read_only());
    assert!(store.persist("should_fail").is_err());
    assert!(store.create_backup().is_err());
    assert!(store.prune_backups().is_err());
    assert!(!uncreated_root.exists());
}

#[test]
fn optimistic_concurrency_rejects_stale_initialize_and_stale_revision() {
    let ws = TempWorkspace::new("optimistic_stale");
    let mut store1 = WorkspaceStore::open(ws.path(), true).unwrap();
    let mut store2 = WorkspaceStore::open(ws.path(), true).unwrap();

    store1.state_mut().upsert_account(&AccountRecord {
        id: "acc_race_1".into(),
        brand: "B".into(),
        platform: "B站".into(),
        display_name: "Writer1".into(),
        url: String::new(),
        enabled: true,
        notes: String::new(),
    });
    store1.persist("writer1").unwrap();
    assert_eq!(store1.snapshot().revision, 1);

    store2.state_mut().upsert_account(&AccountRecord {
        id: "acc_race_2".into(),
        brand: "B".into(),
        platform: "B站".into(),
        display_name: "Writer2".into(),
        url: String::new(),
        enabled: true,
        notes: String::new(),
    });
    let err = store2.persist("writer2").unwrap_err();
    assert!(matches!(
        err,
        StateError::StaleState {
            expected_revision: 0,
            actual_revision: 1
        }
    ));

    // Disk state must still belong to writer1
    let disk_store = WorkspaceStore::open_read_only(ws.path(), true).unwrap();
    assert_eq!(disk_store.snapshot().revision, 1);
    assert_eq!(disk_store.state().accounts().len(), 1);
    assert_eq!(disk_store.state().accounts()[0].id, "acc_race_1");
}

#[test]
fn pending_commit_directory_aborts_without_mutating_state_json() {
    let ws = TempWorkspace::new("pending_commit_dir_abort");
    let mut store = WorkspaceStore::open(ws.path(), true).unwrap();
    let before_bytes = fs::read(&store.paths().state_file).unwrap();
    let before_rev = store.snapshot().revision;

    // Sabotage pending-commit.json by making it a directory
    fs::create_dir_all(&store.paths().pending_commit_file).unwrap();
    store.state_mut().upsert_account(&AccountRecord {
        id: "acc_abort".into(),
        brand: "B".into(),
        platform: "B站".into(),
        display_name: "ShouldAbort".into(),
        url: String::new(),
        enabled: true,
        notes: String::new(),
    });
    let err = store.persist("blocked_by_dir").unwrap_err();
    assert!(matches!(err, StateError::Io(_)));

    assert_eq!(fs::read(&store.paths().state_file).unwrap(), before_bytes);
    assert_eq!(store.snapshot().revision, before_rev);
}

#[test]
fn pending_commit_and_pending_event_replay_idempotently() {
    let ws = TempWorkspace::new("pending_replay");
    let mut store = WorkspaceStore::open(ws.path(), true).unwrap();
    store.state_mut().upsert_account(&AccountRecord {
        id: "acc_journal".into(),
        brand: "Brand".into(),
        platform: "YouTube".into(),
        display_name: "JournalUser".into(),
        url: String::new(),
        enabled: true,
        notes: String::new(),
    });
    let mut receipt = Map::new();
    receipt.insert("id".into(), json!("rcpt_1"));
    receipt.insert("idempotencyKey".into(), json!("idem_1"));
    store.persist_with_receipt("journal_test", Some(receipt)).unwrap();

    let current_hash = store.snapshot().hash.clone();
    let current_rev = store.snapshot().revision;

    // Seed pending-event.json + pending-commit.json (with previousCommits + duplicate event/receipt)
    let pending_event = json!({
        "id": "evt_legacy_pending",
        "type": "state.mutated",
        "afterHash": current_hash,
    });
    fs::write(
        &store.paths().pending_event_file,
        serde_json::to_vec(&pending_event).unwrap(),
    )
    .unwrap();

    let pending_commit = json!({
        "afterHash": current_hash,
        "event": {
            "id": "evt_replay_1",
            "type": "state.mutated",
            "revision": current_rev,
            "afterHash": current_hash,
        },
        "receipt": {
            "id": "rcpt_replay_dup",
            "idempotencyKey": "idem_1",
        },
        "previousCommits": [
            {
                "event": {
                    "id": "evt_prev_chain",
                    "type": "state.mutated",
                },
                "receipt": {
                    "id": "rcpt_prev_chain",
                    "idempotencyKey": "idem_prev_chain",
                }
            }
        ]
    });
    fs::write(
        &store.paths().pending_commit_file,
        serde_json::to_vec(&pending_commit).unwrap(),
    )
    .unwrap();

    // First open replays & cleans pending journals
    let _reopened = WorkspaceStore::open(ws.path(), true).unwrap();
    assert!(!store.paths().pending_commit_file.exists());
    assert!(!store.paths().pending_event_file.exists());

    let events_text = fs::read_to_string(&store.paths().events_file).unwrap();
    assert!(events_text.contains("evt_legacy_pending"));
    assert!(events_text.contains("evt_replay_1"));
    assert!(events_text.contains("evt_prev_chain"));

    let receipts_text = fs::read_to_string(&store.paths().receipts_file).unwrap();
    // idem_1 already existed, so rcpt_replay_dup must NOT be duplicated!
    assert_eq!(receipts_text.matches("idem_1").count(), 1);
    assert!(!receipts_text.contains("rcpt_replay_dup"));
    assert_eq!(receipts_text.matches("rcpt_prev_chain").count(), 1);
}

#[test]
fn backup_rotation_respects_20_count_14_days_byte_cap_and_24h_staging_cleanup() {
    let ws = TempWorkspace::new("backup_rotation");
    let paths = WorkspacePaths::new(ws.path());
    fs::create_dir_all(&paths.backups_dir).unwrap();

    let now = Utc::now();
    let payload = fs::read(fixture_path("state_v2_full.json")).unwrap();

    // 20 recent backups (hours apart) + 5 older (10, 13, 14, 15, 20 days ago)
    for i in 0..20 {
        let p = paths
            .backups_dir
            .join(format!("state-recent-{i:02}.json"));
        fs::write(&p, &payload).unwrap();
        let ts: SystemTime = (now - ChronoDuration::hours(i)).into();
        fs::File::options()
            .write(true)
            .open(&p)
            .unwrap()
            .set_modified(ts)
            .unwrap();
    }
    for days_ago in [10_i64, 13, 14, 15, 20] {
        let p = paths
            .backups_dir
            .join(format!("state-old-{days_ago}d.json"));
        fs::write(&p, &payload).unwrap();
        let ts: SystemTime = (now - ChronoDuration::days(days_ago)).into();
        fs::File::options()
            .write(true)
            .open(&p)
            .unwrap()
            .set_modified(ts)
            .unwrap();
    }

    // Stale (>24h) vs fresh (<24h) staging files in root & backups
    let stale_root_state = paths.root_dir.join(".state-123-old.tmp");
    let stale_root_recovery = paths.root_dir.join(".recovery-old.tmp");
    let fresh_root_state = paths.root_dir.join(".state-123-fresh.tmp");
    let stale_backup_stage = paths
        .backups_dir
        .join(format!(".{}-state-old.json", now.timestamp() - 90_000));
    let fresh_backup_stage = paths
        .backups_dir
        .join(format!(".{}-state-fresh.json", now.timestamp() - 3_600));
    for p in [
        &stale_root_state,
        &stale_root_recovery,
        &fresh_root_state,
        &stale_backup_stage,
        &fresh_backup_stage,
    ] {
        fs::write(p, b"{}").unwrap();
    }
    let old_sys: SystemTime = (now - ChronoDuration::hours(25)).into();
    let new_sys: SystemTime = (now - ChronoDuration::hours(1)).into();
    for p in [&stale_root_state, &stale_root_recovery] {
        fs::File::options()
            .write(true)
            .open(p)
            .unwrap()
            .set_modified(old_sys)
            .unwrap();
    }
    fs::File::options()
        .write(true)
        .open(&fresh_root_state)
        .unwrap()
        .set_modified(new_sys)
        .unwrap();

    let report: PruneReport =
        prune_backups_with_options(&paths, now, 20, 14, 200_000_000).unwrap();
    assert_eq!(report.kept.len(), 22);
    assert!(report.kept.contains(&"state-old-10d.json".to_string()));
    assert!(report.kept.contains(&"state-old-13d.json".to_string()));
    let mut deleted_sorted = report.deleted.clone();
    deleted_sorted.sort();
    assert_eq!(
        deleted_sorted,
        vec![
            "state-old-14d.json",
            "state-old-15d.json",
            "state-old-20d.json"
        ]
    );
    assert!(!stale_root_state.exists());
    assert!(!stale_root_recovery.exists());
    assert!(!stale_backup_stage.exists());
    assert!(fresh_root_state.exists());
    assert!(fresh_backup_stage.exists());

    // Byte budget eviction test without writing 200MB
    let ws_cap = TempWorkspace::new("backup_byte_cap");
    let cap_paths = WorkspacePaths::new(ws_cap.path());
    fs::create_dir_all(&cap_paths.backups_dir).unwrap();
    let chunk = vec![b'x'; 1000];
    for i in 0..5 {
        let p = cap_paths.backups_dir.join(format!("state-b-{i}.json"));
        fs::write(&p, &chunk).unwrap();
        let ts: SystemTime = (now - ChronoDuration::minutes(i)).into();
        fs::File::options()
            .write(true)
            .open(&p)
            .unwrap()
            .set_modified(ts)
            .unwrap();
    }
    let cap_report = prune_backups_with_options(&cap_paths, now, 20, 14, 2500).unwrap();
    assert_eq!(
        cap_report.kept,
        vec!["state-b-0.json", "state-b-1.json"]
    );
    assert_eq!(cap_report.total_bytes, 2000);
}

#[test]
fn corrupt_recovery_selects_highest_valid_backup_traces_lost_and_refuses_when_none_valid() {
    let fixture: Value =
        serde_json::from_str(&fs::read_to_string(fixture_path("recovery_and_journal_cases.json")).unwrap())
            .unwrap();

    // Case 1: valid recovery-checkpoint (rev 6) + valid backup (rev 7) + mismatch backup (rev 99/88)
    let ws = TempWorkspace::new("recover_valid");
    let paths = WorkspacePaths::new(ws.path());
    fs::create_dir_all(&paths.backups_dir).unwrap();

    let truncated = fixture["truncatedJson"].as_str().unwrap();
    fs::write(&paths.state_file, truncated).unwrap();
    fs::write(
        &paths.recovery_checkpoint_file,
        serde_json::to_vec(&fixture["checkpointRev6"]).unwrap(),
    )
    .unwrap();
    fs::write(
        paths.backups_dir.join("state-r7.json"),
        serde_json::to_vec(&fixture["backupRev7"]).unwrap(),
    )
    .unwrap();
    fs::write(
        paths.backups_dir.join("state-mismatch.json"),
        serde_json::to_vec(&fixture["backupRevMismatch"]).unwrap(),
    )
    .unwrap();

    let h7 = fixture["hashes"]["h7"].as_str().unwrap();
    let h8 = fixture["hashes"]["h8"].as_str().unwrap();
    let h9 = fixture["hashes"]["h9"].as_str().unwrap();
    let events_ndjson = format!(
        "{}\n{}\n",
        json!({"id":"e8","beforeHash":h7,"revision":8,"afterHash":h8}),
        json!({"id":"e9","beforeHash":h8,"revision":9,"afterHash":h9}),
    );
    fs::write(&paths.events_file, events_ndjson).unwrap();

    let store = WorkspaceStore::open(ws.path(), true).unwrap();
    assert_eq!(store.snapshot().revision, 7);
    assert!(store.status_message().contains("r7"));
    assert!(store.status_message().contains("2 次"));

    let quarantine_files: Vec<_> = fs::read_dir(ws.path())
        .unwrap()
        .flatten()
        .filter(|e| {
            e.file_name()
                .to_str()
                .is_some_and(|n| n.starts_with("corrupt-"))
        })
        .collect();
    assert_eq!(quarantine_files.len(), 1);
    assert_eq!(
        fs::read_to_string(quarantine_files[0].path()).unwrap(),
        truncated
    );

    // Case 2: NO valid candidate -> must return CorruptState and NEVER alter state.json or create corrupt-*
    let ws_bad = TempWorkspace::new("recover_none_valid");
    let bad_paths = WorkspacePaths::new(ws_bad.path());
    fs::create_dir_all(&bad_paths.backups_dir).unwrap();
    fs::write(&bad_paths.state_file, truncated).unwrap();
    fs::write(
        bad_paths.backups_dir.join("bad-mismatch.json"),
        serde_json::to_vec(&fixture["backupRevMismatch"]).unwrap(),
    )
    .unwrap();
    let mut bad_hash = fixture["backupRev7"].clone();
    bad_hash["coreMeta"]["stateHash"] = json!("sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff");
    fs::write(
        bad_paths.backups_dir.join("bad-hash.json"),
        serde_json::to_vec(&bad_hash).unwrap(),
    )
    .unwrap();

    let err = WorkspaceStore::open(ws_bad.path(), true).unwrap_err();
    assert!(matches!(err, StateError::CorruptState(_)));
    assert_eq!(fs::read_to_string(&bad_paths.state_file).unwrap(), truncated);
    assert!(!fs::read_dir(ws_bad.path())
        .unwrap()
        .flatten()
        .any(|e| e.file_name().to_str().is_some_and(|n| n.starts_with("corrupt-"))));
}

#[test]
fn lock_helper_child() {
    let Ok(dir) = std::env::var("INCHWISE_LOCK_HELPER_DIR") else {
        return;
    };
    let paths = WorkspacePaths::new(dir);
    let _lock = StateLock::acquire(&paths).unwrap();
    println!("LOCKED");
    let _ = std::io::stdout().flush();

    let mut line = String::new();
    let _ = std::io::stdin().read_line(&mut line);
}

#[test]
fn lock_contention_missing_start_non_preemption_pid_reuse_and_stale_reclamation() {
    let ws = TempWorkspace::new("lock_suite");
    let paths = WorkspacePaths::new(ws.path());

    // 1. Live child process holds StateLock -> parent receives LockConflict with child PID
    let exe = std::env::current_exe().unwrap();
    let mut child = Command::new(&exe)
        .args(["--exact", "lock_helper_child", "--nocapture"])
        .env("INCHWISE_LOCK_HELPER_DIR", ws.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let child_pid = child.id();

    let mut stdout = BufReader::new(child.stdout.take().unwrap());
    let mut ready_line = String::new();
    loop {
        ready_line.clear();
        let n = stdout.read_line(&mut ready_line).unwrap();
        assert!(n > 0, "lock helper exited before printing LOCKED");
        if ready_line.contains("LOCKED") {
            break;
        }
    }

    let err = StateLock::acquire(&paths).unwrap_err();
    match &err {
        StateError::LockConflict(msg) => {
            assert!(
                msg.contains(&format!("PID {child_pid}")),
                "expected LockConflict mentioning PID {child_pid}, got: {msg}"
            );
        }
        other => panic!("expected LockConflict, got {other:?}"),
    }

    // 2. Kill child abruptly (leaving stale state.lock) -> parent reclaims it!
    let _ = child.kill();
    let _ = child.wait();
    let reclaimed = StateLock::acquire(&paths).unwrap();
    drop(reclaimed);
    assert!(!paths.lock_file.exists());

    // 3. Critical boundary: alive PID without `start=` line MUST NOT be preempted!
    let alive_pid = std::process::id();
    // Spawn a second helper just to have another alive PID (different from self on Windows too)
    let ws_other = TempWorkspace::new("lock_other_alive");
    let mut sleeper = Command::new(&exe)
        .args(["--exact", "lock_helper_child", "--nocapture"])
        .env("INCHWISE_LOCK_HELPER_DIR", ws_other.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let other_pid = sleeper.id();
    let mut sleeper_out = BufReader::new(sleeper.stdout.take().unwrap());
    loop {
        ready_line.clear();
        if sleeper_out.read_line(&mut ready_line).unwrap() == 0 || ready_line.contains("LOCKED") {
            break;
        }
    }

    fs::write(&paths.lock_file, format!("pid={other_pid}\n")).unwrap();
    let no_start_err = StateLock::acquire(&paths).unwrap_err();
    assert!(matches!(no_start_err, StateError::LockConflict(_)));

    // 4. PID reuse: alive PID with mismatched `start=0:999999` MUST be reclaimed!
    fs::write(&paths.lock_file, format!("pid={other_pid}\nstart=0:999999\n")).unwrap();
    let reused_lock = StateLock::acquire(&paths).unwrap();
    drop(reused_lock);

    let _ = sleeper.kill();
    let _ = sleeper.wait();
    let _ = alive_pid;

    // 5. Corrupt non-PID lock file: fresh (<=60s) -> LockConflict; stale (>60s) -> reclaimed!
    fs::write(&paths.lock_file, "corrupt-lock-no-pid\n").unwrap();
    assert!(matches!(
        StateLock::acquire(&paths),
        Err(StateError::LockConflict(_))
    ));
    let old_mtime = SystemTime::now() - std::time::Duration::from_secs(120);
    fs::File::options()
        .write(true)
        .open(&paths.lock_file)
        .unwrap()
        .set_modified(old_mtime)
        .unwrap();
    let stale_corrupt_lock = StateLock::acquire(&paths).unwrap();
    drop(stale_corrupt_lock);
}

#[test]
fn numeric_parser_and_metric_ceiling_edge_cases() {
    assert_eq!(MetricCeiling::clamp(2_000_000_000_000), MetricCeiling::VALUE);
    assert_eq!(ChineseNumberParser::parse_int("9.84万", "粉丝数"), Ok(98_400));
    assert_eq!(ChineseNumberParser::parse_int("12,345", "粉丝数"), Ok(12_345));
    assert_eq!(ChineseNumberParser::parse_int("2.5k", "粉丝数"), Ok(2_500));
}

#[test]
fn recovery_checkpoint_wins_tie_over_backup_and_manual_restore_validates() {
    let fixture: Value = serde_json::from_str(
        &fs::read_to_string(fixture_path("recovery_and_journal_cases.json")).unwrap(),
    )
    .unwrap();

    // Tie-break: checkpoint at rev 6 with extra marker vs backup at rev 6 -> checkpoint wins!
    let ws = TempWorkspace::new("recover_tie_checkpoint");
    let paths = WorkspacePaths::new(ws.path());
    fs::create_dir_all(&paths.backups_dir).unwrap();
    fs::write(&paths.state_file, fixture["truncatedJson"].as_str().unwrap()).unwrap();

    let mut ckpt_tie = fixture["checkpointRev6"].clone();
    ckpt_tie["episodes"] = json!([{"id": "ep_ckpt_winner", "title": "ckpt", "body": "", "kind": "note", "status": "ready", "tags": [], "createdAt": "2026-11-26T02:00:00Z", "updatedAt": "2026-11-26T02:00:00Z", "sourceRefs": []}]);
    ckpt_tie["coreMeta"]["stateHash"] = json!(CanonicalJson::state_hash(ckpt_tie.as_object().unwrap()));
    fs::write(
        &paths.recovery_checkpoint_file,
        serde_json::to_vec(&ckpt_tie).unwrap(),
    )
    .unwrap();
    fs::write(
        paths.backups_dir.join("state-r6.json"),
        serde_json::to_vec(&fixture["checkpointRev6"]).unwrap(),
    )
    .unwrap();

    let mut store = WorkspaceStore::open(ws.path(), true).unwrap();
    assert_eq!(store.snapshot().revision, 6);
    assert_eq!(
        store.state().raw["episodes"][0]["id"],
        "ep_ckpt_winner"
    );

    // Manual restore_backup rejects missing episodes/items and mismatched hash, accepts valid rev7
    let bad_empty_path = paths.backups_dir.join("not-workspace.json");
    fs::write(&bad_empty_path, br#"{"protocol":"media-workbench/core","schemaVersion":2}"#).unwrap();
    assert!(matches!(
        store.restore_backup(&bad_empty_path),
        Err(StateError::CorruptState(_))
    ));

    let valid_r7_path = paths.backups_dir.join("valid-r7.json");
    fs::write(
        &valid_r7_path,
        serde_json::to_vec(&fixture["backupRev7"]).unwrap(),
    )
    .unwrap();
    let msg = store.restore_backup(&valid_r7_path).unwrap();
    assert!(msg.contains("valid-r7.json"));
    assert_eq!(store.snapshot().revision, 8); // max(6+1, 7+1) = 8
}
