use chrono::{Duration as ChronoDuration, Utc};
use inchwise_desktop_lib::ai::comments::load_work_comments;
use inchwise_desktop_lib::commands::sidecar::{
    build_widget_status_impl, run_collect_impl, run_doctor_impl, run_fetch_comments_impl,
    run_login_impl, run_widget_control_impl, SidecarBrandInput, SidecarCollectInput,
    SidecarCommentsInput, SidecarWidgetControlInput,
};
use inchwise_desktop_lib::sidecar::cli::{
    export_account_works_json, export_accounts_json, export_widget_summary_json,
    maybe_run_headless_cli,
};
use inchwise_desktop_lib::sidecar::{
    build_child_env, ensure_brand_profile, ensure_sidecar_config, locate_node, mask_token,
    parse_collect_report, parse_comments_report, ManagedSidecarState, NodeLocateOutcome,
    SidecarPaths,
};
use inchwise_desktop_lib::state::{
    AccountCsvMapping, AccountSnapshotStatus, FollowerWork, RecordSnapshotParams, WorksListState,
    WorkspaceStore,
};
use inchwise_desktop_lib::{AppConfig, AppPaths, ManagedWorkspaceStore};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use tempfile::TempDir;
use tokio::sync::Mutex as AsyncMutex;

static ENV_LOCK: AsyncMutex<()> = AsyncMutex::const_new(());

struct EnvRestore {
    saved: Vec<(String, Option<std::ffi::OsString>)>,
}

impl EnvRestore {
    fn set(pairs: &[(&str, Option<&std::ffi::OsStr>)]) -> Self {
        let mut saved = Vec::with_capacity(pairs.len());
        for (k, v) in pairs {
            saved.push(((*k).to_string(), std::env::var_os(k)));
            match v {
                Some(val) => std::env::set_var(k, val),
                None => std::env::remove_var(k),
            }
        }
        Self { saved }
    }
}

impl Drop for EnvRestore {
    fn drop(&mut self) {
        for (k, prev) in self.saved.drain(..).rev() {
            match prev {
                Some(v) => std::env::set_var(&k, v),
                None => std::env::remove_var(&k),
            }
        }
    }
}

fn make_isolated_config(root: &Path) -> AppConfig {
    AppConfig {
        paths: AppPaths {
            root_dir: root.to_path_buf(),
            state_file: root.join("state.json"),
            is_isolated_root: true,
        },
        version: "1.0.0-test",
    }
}

fn write_mock_sidecar_dir(dir: &Path) {
    let src = dir.join("src");
    fs::create_dir_all(&src).unwrap();
    fs::write(
        dir.join("config.example.json"),
        json!({
            "profiles": {
                "测试品牌": {
                    "key": "test-brand",
                    "chromePort": 9333,
                    "userDataDir": "~/Library/Application Support/Inchwise/sidecar/profiles/test-brand"
                }
            },
            "web": {
                "host": "127.0.0.1",
                "port": 18787,
                "widgetToken": "REPLACE_WITH_LONG_RANDOM_READONLY_TOKEN"
            }
        })
        .to_string(),
    )
    .unwrap();

    fs::write(
        src.join("hub.mjs"),
        r#"
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const cmd = args[0];
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const root = process.env.INCHWISE_ROOT || '';

// Record env hygiene probe so Rust tests verify strict secret scrubbing and --root isolation
const envProbe = {
  SIDECAR_CONFIG: process.env.SIDECAR_CONFIG || null,
  SIDECAR_DB: process.env.SIDECAR_DB || null,
  INCHWISE_SUPPORT: process.env.INCHWISE_SUPPORT || null,
  INCHWISE_ROOT: process.env.INCHWISE_ROOT || null,
  MONID_API_KEY: process.env.MONID_API_KEY ?? null,
  TIKHUB_API_KEY: process.env.TIKHUB_API_KEY ?? null,
  DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY ?? null,
  OPENAI_API_KEY: process.env.OPENAI_API_KEY ?? null,
  FEISHU_WEBHOOK: process.env.FEISHU_WEBHOOK ?? null,
  CUSTOM_SECRET: process.env.CUSTOM_SECRET ?? null,
  CUSTOM_TOKEN: process.env.CUSTOM_TOKEN ?? null,
};
if (root) {
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'last_sidecar_env.json'), JSON.stringify(envProbe, null, 2));
}

if (cmd === 'doctor') {
  console.log(`[${opt('--brand')}:9335]\nB站：✅ 已登录`);
} else if (cmd === 'login') {
  const onlyArg = opt('--only');
  if (root) {
    fs.writeFileSync(
      path.join(root, 'last_login_args.json'),
      JSON.stringify({ args, only: onlyArg }, null, 2),
    );
  }
  const slugToCn = {
    bilibili: 'B站',
    xhs: '小红书',
    douyin: '抖音',
    channels: '视频号',
    youtube: 'YouTube',
    x: 'X',
    instagram: 'Instagram',
    tiktok: 'TikTok',
  };
  const names = onlyArg
    ? onlyArg.split(',').filter(Boolean).map((s) => slugToCn[s] || s).join('、')
    : 'B站、视频号';
  console.log(`已在品牌「${opt('--brand')}」专用 Chrome（端口 9335）打开 ${names} 的登录页`);
} else if (cmd === 'collect') {
  fs.writeFileSync(path.join(root, 'last_collect_args.json'), JSON.stringify({ only: opt('--only') }));
  // Simulate dropping an inbox file for scan_agent_inbox and updating state.json on disk
  const statePath = path.join(root, 'state.json');
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  const acc = (state.accounts || [])[0];
  if (acc) {
    const inboxDir = path.join(root, 'inbox', 'accounts');
    fs.mkdirSync(inboxDir, { recursive: true });
    fs.writeFileSync(path.join(inboxDir, 'drop.json'), JSON.stringify({
      accountId: acc.id,
      date: '2026-11-25',
      followers: 23456,
      source: 'agent:sidecar-test',
    }));
  }
  console.log(JSON.stringify({
    测试品牌: {
      brand: '测试品牌',
      accountBrand: '测试品牌',
      followers: {
        bilibili: {
          accountId: acc?.id || 'acct_1',
          total: 23456,
          queued: [{ date: '2026-11-25', followers: 23456, status: 'active' }]
        }
      }
    }
  }));
} else if (cmd === 'comments') {
  const commentsDir = path.join(root, 'comments', 'acct_mock');
  fs.mkdirSync(commentsDir, { recursive: true });
  fs.writeFileSync(path.join(commentsDir, 'BV1mock.json'), JSON.stringify({
    platform: 'B站',
    accountId: 'acct_mock',
    workId: 'BV1mock',
    fetchedAt: '2026-11-26T00:00:00Z',
    total: 1,
    truncated: false,
    comments: [{ id: 'c1', author: '读者A', text: '很实用', likes: 5 }]
  }));
  console.log(JSON.stringify({
    测试品牌: {
      brand: '测试品牌',
      accountBrand: '测试品牌',
      platforms: {
        bilibili: { accountId: 'acct_mock', works: 1, comments: 1, files: 1, truncated: 0, errors: [] }
      }
    }
  }));
}
"#,
    )
    .unwrap();

    fs::write(
        src.join("widget-server.mjs"),
        r#"
const cfgPath = process.env.SIDECAR_CONFIG;
import fs from 'node:fs';
import path from 'node:path';
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
if (!cfg?.web?.widgetToken || cfg.web.widgetToken.length < 24) {
  console.error('weak token');
  process.exit(1);
}
if (process.env.INCHWISE_ROOT) {
  fs.mkdirSync(process.env.INCHWISE_ROOT, { recursive: true });
  fs.writeFileSync(path.join(process.env.INCHWISE_ROOT, 'widget.pid'), String(process.pid));
}
console.log(`积微只读小组件网关已启动：http://127.0.0.1:${cfg.web.port}（安装地址在积微「账号」页复制）`);
setInterval(() => {}, 10000);
"#,
    )
    .unwrap();
}

#[test]
fn isolated_root_config_masks_token_enforces_0600_and_rewrites_profile_dirs() {
    let tmp = TempDir::new().unwrap();
    let root = tmp.path().join("isolated-root");
    let sidecar_dir = tmp.path().join("sidecar");
    write_mock_sidecar_dir(&sidecar_dir);

    let app_cfg = make_isolated_config(&root);
    let paths = SidecarPaths::resolve(&app_cfg.paths, &sidecar_dir);
    assert!(paths.is_isolated_root);
    assert!(paths.config_path.starts_with(&root));
    assert!(paths.db_path.starts_with(&root));
    assert!(paths.support_root.starts_with(&root));
    assert!(paths.profiles_dir.starts_with(&root));

    let outcome = ensure_sidecar_config(&paths, &sidecar_dir, Path::new("/bin/echo")).unwrap();
    assert!(outcome.widget_token.len() >= 64);
    assert!(outcome.widget_token.chars().all(|c| c.is_ascii_hexdigit()));
    assert!(!outcome.config_path.starts_with(&sidecar_dir));

    let raw: Value = serde_json::from_str(&fs::read_to_string(&outcome.config_path).unwrap()).unwrap();
    assert_eq!(raw["inchwiseRoot"], root.to_string_lossy().as_ref());
    let profile_dir = raw["profiles"]["测试品牌"]["userDataDir"].as_str().unwrap();
    assert!(
        Path::new(profile_dir).starts_with(&root),
        "isolated profile dir must live under --root, got: {profile_dir}"
    );
    assert!(!profile_dir.contains("Library/Application Support"));

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(&outcome.config_path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "sidecar config.json must be 0o600");
    }

    // Ensure brand provisioning keeps paths isolated inside root
    let added = ensure_brand_profile(&paths, &sidecar_dir, Path::new("/bin/echo"), "新品牌").unwrap();
    assert_eq!(added, "新品牌");
    let raw2: Value = serde_json::from_str(&fs::read_to_string(&outcome.config_path).unwrap()).unwrap();
    let new_dir = raw2["profiles"]["新品牌"]["userDataDir"].as_str().unwrap();
    assert!(Path::new(new_dir).starts_with(&root));
    assert!(raw2["profiles"]["新品牌"]["chromePort"].as_u64().unwrap() >= 9335);

    // Mask token check
    let masked = mask_token(&outcome.widget_token);
    assert!(masked.contains("..."));
    assert_ne!(masked, outcome.widget_token);
}

#[test]
fn build_child_env_strips_all_api_keys_and_tokens() {
    let _guard = ENV_LOCK.blocking_lock();
    let _restore = EnvRestore::set(&[
        ("MONID_API_KEY", Some("monid_secret_123".as_ref())),
        ("TIKHUB_API_KEY", Some("tikhub_secret_456".as_ref())),
        ("DEEPSEEK_API_KEY", Some("ds_secret_789".as_ref())),
        ("OPENAI_API_KEY", Some("oa_secret_abc".as_ref())),
        ("CUSTOM_SECRET", Some("hidden_secret".as_ref())),
        ("SOME_TOKEN", Some("hidden_token".as_ref())),
        ("FEISHU_WEBHOOK", Some("https://hook.invalid".as_ref())),
    ]);

    let tmp = TempDir::new().unwrap();
    let root = tmp.path().join("root");
    let sidecar_dir = tmp.path().join("sidecar");
    let app_cfg = make_isolated_config(&root);
    let paths = SidecarPaths::resolve(&app_cfg.paths, &sidecar_dir);

    let child_env = build_child_env(Path::new("/usr/local/bin/node"), &paths, Path::new("/usr/bin/inchwise"));
    let keys: Vec<String> = child_env
        .iter()
        .map(|(k, _)| k.to_string_lossy().into_owned())
        .collect();
    for forbidden in [
        "MONID_API_KEY",
        "TIKHUB_API_KEY",
        "DEEPSEEK_API_KEY",
        "OPENAI_API_KEY",
        "CUSTOM_SECRET",
        "SOME_TOKEN",
        "FEISHU_WEBHOOK",
    ] {
        assert!(!keys.iter().any(|k| k.eq_ignore_ascii_case(forbidden)), "{forbidden} leaked into child env");
    }
    assert!(keys.iter().any(|k| k == "SIDECAR_CONFIG"));
    assert!(keys.iter().any(|k| k == "SIDECAR_DB"));
    assert!(keys.iter().any(|k| k == "INCHWISE_SUPPORT"));
    assert!(keys.iter().any(|k| k == "INCHWISE_ROOT"));
}

#[test]
fn headless_cli_handles_exports_snapshot_add_and_removed_flags() {
    let tmp = TempDir::new().unwrap();
    let root = tmp.path().join("cli-root");
    let mut store = WorkspaceStore::open(&root, true).unwrap();
    let acc = store
        .create_account("品牌甲", "B站", "B站主号", None, None, Some("1001"))
        .unwrap();
    let today = Utc::now().format("%Y-%m-%d").to_string();

    // Active snapshot + Pending snapshot (pending MUST be excluded from widget-summary)
    store
        .record_account_snapshot(
            RecordSnapshotParams {
                account_id: acc.id.clone(),
                date: today.clone(),
                followers: 1500,
                views: None,
                likes: None,
                works: None,
                source: "manual".into(),
                captured_at: None,
                status_override: Some(AccountSnapshotStatus::Active),
                submitted_by: None,
                submitted_at: None,
            replace_snapshot_id: None,
            },
            Utc::now(),
        )
        .unwrap();
    store
        .record_account_snapshot(
            RecordSnapshotParams {
                account_id: acc.id.clone(),
                date: today.clone(),
                followers: 99999,
                views: None,
                likes: None,
                works: None,
                source: "agent:test-bot".into(),
                captured_at: None,
                status_override: Some(AccountSnapshotStatus::Pending),
                submitted_by: None,
                submitted_at: None,
            replace_snapshot_id: None,
            },
            Utc::now(),
        )
        .unwrap();

    // Seed followerWorks + cover under covers/works
    let pub_at = Utc::now() - ChronoDuration::hours(2);
    store.state_mut().merge_follower_works(
        &acc.id,
        "B站",
        "1001",
        None,
        vec![FollowerWork {
            id: "BV1cli".into(),
            title: "CLI 测试视频".into(),
            url: Some("https://www.bilibili.com/video/BV1cli".into()),
            published_at: Some(pub_at),
            views: Some(8800),
            likes: Some(420),
            comments: Some(15),
            shares: None,
            collects: None,
        }],
        WorksListState {
            binding: "1001".into(),
            seen: vec!["BV1cli".into()],
            seen_count_hint: None,
            complete: true,
            resume: None,
            retry_after: None,
        },
        Utc::now(),
    );
    store.persist("seed_cli_test").unwrap();
    let covers_dir = root.join("covers").join("works");
    fs::create_dir_all(&covers_dir).unwrap();
    fs::write(covers_dir.join("B站-BV1cli.png"), b"fake-png").unwrap();

    // 1. Exports
    let accounts_val: Value = serde_json::from_str(&export_accounts_json(&store)).unwrap();
    assert_eq!(accounts_val["schemaVersion"], "cutloom-accounts.v1");
    assert_eq!(accounts_val["accounts"].as_array().unwrap().len(), 1);

    let works_val: Value = serde_json::from_str(&export_account_works_json(&store)).unwrap();
    assert_eq!(works_val["schemaVersion"], "inchwise-account-works.v1");
    assert_eq!(works_val["accounts"][0]["works"][0]["id"], "BV1cli");

    let widget_val: Value =
        serde_json::from_str(&export_widget_summary_json(&store, &root, Utc::now())).unwrap();
    assert_eq!(widget_val["schemaVersion"], "cutloom-widget.v1");
    assert_eq!(widget_val["activeOnly"], true);
    assert_eq!(widget_val["totalFollowers"], 1500);
    assert_eq!(widget_val["latestEpisode"]["title"], "CLI 测试视频");
    assert!(widget_val["latestEpisode"]["coverPath"].as_str().unwrap().ends_with("B站-BV1cli.png"));

    // 2. Removed 3.0 flags -> exit 2
    let paths = AppPaths {
        root_dir: root.clone(),
        state_file: root.join("state.json"),
        is_isolated_root: true,
    };
    assert_eq!(
        maybe_run_headless_cli(["inchwise-desktop", "--create-item"], &paths),
        Some(2)
    );
    assert_eq!(
        maybe_run_headless_cli(["inchwise-desktop", "--export", "invalid"], &paths),
        Some(2)
    );
    assert_eq!(
        maybe_run_headless_cli(["inchwise-desktop", "--export", "accounts"], &paths),
        Some(0)
    );

    // 3. `account snapshot add` via CLI dispatcher (Chinese number + browser: & agent:)
    let next_day = "2026-11-24";
    let code = maybe_run_headless_cli(
        [
            "inchwise-desktop",
            "account",
            "snapshot",
            "add",
            "--account",
            &acc.id,
            "--date",
            next_day,
            "--followers",
            "1.2万",
            "--source",
            "browser:test-brand",
        ],
        &paths,
    );
    assert_eq!(code, Some(0));

    // Invalid browser source rejected cleanly with exit 1
    let bad_code = maybe_run_headless_cli(
        [
            "inchwise-desktop",
            "account",
            "snapshot",
            "add",
            "--account",
            &acc.id,
            "--date",
            next_day,
            "--followers",
            "12000",
            "--source",
            "browser:INVALID_UPPER",
        ],
        &paths,
    );
    assert_eq!(bad_code, Some(1));

    // Reload store and confirm 12000 active snapshot persisted
    store.reload().unwrap();
    let snaps = store.state().account_snapshots();
    assert!(snaps.iter().any(|s| s.date == next_day && s.followers == 12000 && s.status == AccountSnapshotStatus::Active));
}

#[tokio::test]
async fn end_to_end_sidecar_commands_collect_reload_comments_and_widget_lifecycle() {
    let _guard = ENV_LOCK.lock().await;
    if !matches!(locate_node(None), NodeLocateOutcome::Found { .. }) {
        // Real Node >= 22.5 is installed on both macOS and win5090; skip only if absent in minimal container.
        return;
    }

    let tmp = TempDir::new().unwrap();
    let root = tmp.path().join("isolated-ws");
    let sidecar_dir = tmp.path().join("mock-sidecar");
    write_mock_sidecar_dir(&sidecar_dir);

    let _restore = EnvRestore::set(&[
        ("INCHWISE_SIDECAR_DIR", Some(sidecar_dir.as_os_str())),
        ("MONID_API_KEY", Some("monid_must_be_stripped".as_ref())),
        ("TIKHUB_API_KEY", Some("tikhub_must_be_stripped".as_ref())),
        ("DEEPSEEK_API_KEY", Some("deepseek_must_be_stripped".as_ref())),
        ("OPENAI_API_KEY", Some("openai_must_be_stripped".as_ref())),
    ]);

    let mut store = WorkspaceStore::open(&root, true).unwrap();
    let acc = store
        .create_account("测试品牌", "B站", "测试B站", None, None, None)
        .unwrap();
    let initial_rev = store.snapshot().revision;

    let app_config = make_isolated_config(&root);
    let managed_store = ManagedWorkspaceStore::from_open_result(Ok(store));
    let sidecar_state = ManagedSidecarState::new();

    // 1. Doctor & Login
    let doc = run_doctor_impl(
        &sidecar_state,
        &app_config,
        None,
        SidecarBrandInput {
            brand: "测试品牌".into(),
            target_brand: None,
            only: None,
        },
    )
    .await
    .unwrap();
    assert!(doc.ok);
    assert!(doc.summary.contains("B站：已登录"));

    let login = run_login_impl(
        &sidecar_state,
        &app_config,
        None,
        SidecarBrandInput {
            brand: "测试品牌".into(),
            target_brand: None,
            only: None,
        },
    )
    .await
    .unwrap();
    assert!(login.ok);
    let login_all_probe: Value = serde_json::from_str(
        &fs::read_to_string(root.join("last_login_args.json")).unwrap(),
    )
    .unwrap();
    assert!(login_all_probe["only"].is_null());

    // Single-platform login forwards `--only channels` and reports only 视频号
    let login_channels = run_login_impl(
        &sidecar_state,
        &app_config,
        None,
        SidecarBrandInput {
            brand: "测试品牌".into(),
            target_brand: None,
            only: Some(vec!["channels".into()]),
        },
    )
    .await
    .unwrap();
    assert!(login_channels.ok);
    assert!(
        login_channels.message.contains("视频号"),
        "expected 视频号 in login message, got: {}",
        login_channels.message
    );
    assert!(
        !login_channels.message.contains("B站"),
        "single-platform login must not mention other platforms, got: {}",
        login_channels.message
    );
    let login_only_probe: Value = serde_json::from_str(
        &fs::read_to_string(root.join("last_login_args.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(login_only_probe["only"], "channels");
    let raw_args: Vec<&str> = login_only_probe["args"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|v| v.as_str())
        .collect();
    let only_pos = raw_args
        .iter()
        .position(|&a| a == "--only")
        .expect("--only flag must be passed to hub.mjs");
    assert_eq!(raw_args.get(only_pos + 1), Some(&"channels"));

    // 2. Collect -> reloads store + scans inbox/accounts -> pending snapshot imported!
    let collect = run_collect_impl(
        &sidecar_state,
        &managed_store,
        &app_config,
        None,
        SidecarCollectInput {
            brand: Some("测试品牌".into()),
            target_brand: None,
            only: Some(vec!["bilibili".into()]),
        },
    )
    .await
    .unwrap();
    let collect_args: Value = serde_json::from_str(
        &fs::read_to_string(root.join("last_collect_args.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(collect_args["only"], "bilibili");
    assert!(collect.ok);
    assert_eq!(collect.updated_days, 1);
    assert_eq!(collect.inbox_imported, 1);
    assert!(collect.revision > initial_rev);

    // Verify child env inside mock hub.mjs was strictly isolated and scrubbed
    let env_probe: Value = serde_json::from_str(
        &fs::read_to_string(root.join("last_sidecar_env.json")).unwrap(),
    )
    .unwrap();
    assert!(PathBuf::from(env_probe["SIDECAR_CONFIG"].as_str().unwrap()).starts_with(&root));
    assert!(PathBuf::from(env_probe["SIDECAR_DB"].as_str().unwrap()).starts_with(&root));
    assert!(PathBuf::from(env_probe["INCHWISE_SUPPORT"].as_str().unwrap()).starts_with(&root));
    assert!(env_probe["MONID_API_KEY"].is_null());
    assert!(env_probe["TIKHUB_API_KEY"].is_null());
    assert!(env_probe["DEEPSEEK_API_KEY"].is_null());
    assert!(env_probe["OPENAI_API_KEY"].is_null());

    // Confirm scanned inbox snapshot is visible in reloaded store
    let pending = managed_store
        .with_store(|s| Ok(s.list_pending_snapshots(Some(&acc.id))))
        .unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].snapshot.followers, 23456);

    // 3. Fetch comments -> written inside isolated <root>/comments/acct_mock/BV1mock.json
    let comments = run_fetch_comments_impl(
        &sidecar_state,
        &app_config,
        None,
        SidecarCommentsInput {
            brand: "测试品牌".into(),
            target_brand: None,
            work: None,
            only: None,
        },
    )
    .await
    .unwrap();
    assert!(comments.ok);
    assert_eq!(comments.files, 1);
    assert_eq!(comments.comments, 1);
    let loaded_comments = load_work_comments(&root, "acct_mock", "BV1mock")
        .unwrap()
        .expect("comments file written under isolated root");
    assert_eq!(loaded_comments.comments.len(), 1);

    // 4. Widget lifecycle: status (not running, token masked) -> start -> status (running) -> copyInstallUrl -> stop
    let st_before = build_widget_status_impl(&sidecar_state, &app_config, None).await;
    assert!(!st_before.running);
    assert!(st_before.token_configured);
    assert!(st_before.masked_token.contains("..."));
    let cfg_raw: Value = serde_json::from_str(
        &fs::read_to_string(st_before.config_path.as_ref().unwrap()).unwrap(),
    )
    .unwrap();
    let raw_token = cfg_raw["web"]["widgetToken"].as_str().unwrap().to_string();
    assert!(!st_before.base_url.contains(&raw_token));
    assert!(!st_before.masked_token.contains(&raw_token));

    let started = run_widget_control_impl(
        &sidecar_state,
        &app_config,
        None,
        SidecarWidgetControlInput {
            action: "start".into(),
        },
    )
    .await
    .unwrap();
    assert!(started.running);
    assert!(started.install_url.is_none());
    assert!(!started.message.contains(&raw_token));

    let copied = run_widget_control_impl(
        &sidecar_state,
        &app_config,
        None,
        SidecarWidgetControlInput {
            action: "copyInstallUrl".into(),
        },
    )
    .await
    .unwrap();
    let install_url = copied.install_url.expect("installUrl returned on copyInstallUrl");
    assert!(install_url.contains(&format!("?t={raw_token}")));
    assert!(!copied.message.contains(&raw_token));

    let stopped = run_widget_control_impl(
        &sidecar_state,
        &app_config,
        None,
        SidecarWidgetControlInput {
            action: "stop".into(),
        },
    )
    .await
    .unwrap();
    assert!(!stopped.running);
    assert!(!build_widget_status_impl(&sidecar_state, &app_config, None).await.running);
}

#[test]
fn report_parsers_summarize_collect_and_comments_outputs() {
    let collect_raw = r#"{"b1":{"accountBrand":"品牌A","followers":{"bilibili":{"queued":[{"date":"2026-11-26","followers":100,"status":"active"}]},"tiktok":{"skippedReason":"no_matching_cutloom_account"}}}}"#;
    let c_rep = parse_collect_report(collect_raw).unwrap();
    assert_eq!(c_rep.updated_days, 1);
    assert!(c_rep.summary.contains("1 天的粉丝数已更新"));
    assert_eq!(c_rep.problems.len(), 1);

    let comments_raw = r#"{"b1":{"accountBrand":"品牌A","platforms":{"bilibili":{"files":2,"comments":18,"truncated":1,"errors":[]}}}}"#;
    let cm_rep = parse_comments_report(comments_raw).unwrap();
    assert_eq!(cm_rep.files, 2);
    assert_eq!(cm_rep.comments, 18);
    assert_eq!(cm_rep.truncated, 1);
    assert!(cm_rep.summary.contains("拉到 2 条作品的 18 条评论"));
}

#[test]
fn headless_cli_rejects_unprefixed_and_traversal_sources_without_modifying_state() {
    let tmp = TempDir::new().unwrap();
    let root = tmp.path().join("cli-sec-root");
    let mut store = WorkspaceStore::open(&root, true).unwrap();
    let acc = store
        .create_account("安全品牌", "B站", "安全主号", None, None, Some("2001"))
        .unwrap();
    store.persist("seed_source_validation").unwrap();

    let state_path = root.join("state.json");
    let before_bytes = fs::read(&state_path).unwrap();
    let paths = AppPaths {
        root_dir: root.clone(),
        state_file: state_path.clone(),
        is_isolated_root: true,
    };

    for bad_source in [
        "evil-unprefixed",
        "manual",
        "agent:../../evil",
        "agent:..\\evil",
        "agent:",
        "agent:bad space",
        "agent:bad\nline",
        "browser:INVALID_UPPER",
    ] {
        let code = maybe_run_headless_cli(
            [
                "inchwise-desktop",
                "account",
                "snapshot",
                "add",
                "--account",
                &acc.id,
                "--date",
                "2026-11-24",
                "--followers",
                "77777",
                "--source",
                bad_source,
            ],
            &paths,
        );
        assert_eq!(code, Some(1), "source {bad_source:?} must be rejected");
        assert_eq!(
            fs::read(&state_path).unwrap(),
            before_bytes,
            "state.json must stay unmodified after rejected source {bad_source:?}"
        );
    }

    // Valid agent source is accepted and marked pending
    let ok_code = maybe_run_headless_cli(
        [
            "inchwise-desktop",
            "account",
            "snapshot",
            "add",
            "--account",
            &acc.id,
            "--date",
            "2026-11-24",
            "--followers",
            "1234",
            "--source",
            "agent:maitian-chrome",
        ],
        &paths,
    );
    assert_eq!(ok_code, Some(0));
    store.reload().unwrap();
    assert!(store
        .state()
        .account_snapshots()
        .iter()
        .any(|s| s.source == "agent:maitian-chrome" && s.status == AccountSnapshotStatus::Pending));
}

// [FORK-FIX]: `account import` used to ignore the documented JSON path, reject a mapping *name*
// and drop `--source`. Both formats must honour the flags the docs promise.
#[test]
fn headless_cli_account_import_honours_json_csv_mapping_name_and_source() {
    let tmp = TempDir::new().unwrap();
    let root = tmp.path().join("cli-import-root");
    let mut store = WorkspaceStore::open(&root, true).unwrap();
    let acc = store
        .create_account("导入品牌", "B站", "导入主号", None, None, Some("3001"))
        .unwrap();
    let other = store
        .create_account("另一品牌", "小红书", "另一主号", None, None, None)
        .unwrap();
    store
        .save_csv_mapping(AccountCsvMapping {
            name: "B站导出默认映射".into(),
            platform: "B站".into(),
            date_column: "日期".into(),
            followers_column: "粉丝数".into(),
            views_column: "播放量".into(),
            likes_column: "点赞数".into(),
            works_column: "作品数".into(),
        })
        .unwrap();
    store.persist("seed_import_test").unwrap();

    let paths = AppPaths {
        root_dir: root.clone(),
        state_file: root.join("state.json"),
        is_isolated_root: true,
    };

    // --- 1. JSON batch payload, `--source` overrides the per-entry source. ---
    let json_path = root.join("payload.json");
    fs::write(
        &json_path,
        r#"{
            "snapshots": [
                {"accountId": "ACC_ID", "date": "2026-11-25", "followers": "1.2万", "views": "3.4万"},
                {"accountId": "ACC_ID", "date": "2026-11-26", "followers": 13000}
            ]
        }"#
        .replace("ACC_ID", &acc.id),
    )
    .unwrap();

    // Dry run must not touch state.json at all.
    let before_bytes = fs::read(root.join("state.json")).unwrap();
    let dry = maybe_run_headless_cli(
        [
            "inchwise-desktop",
            "account",
            "import",
            "--file",
            json_path.to_str().unwrap(),
            "--source",
            "agent:batch-sync",
            "--dry-run",
        ],
        &paths,
    );
    assert_eq!(dry, Some(0));
    assert_eq!(
        fs::read(root.join("state.json")).unwrap(),
        before_bytes,
        "--dry-run must not modify state.json"
    );

    let code = maybe_run_headless_cli(
        [
            "inchwise-desktop",
            "account",
            "import",
            "--file",
            json_path.to_str().unwrap(),
            "--source",
            "agent:batch-sync",
        ],
        &paths,
    );
    assert_eq!(code, Some(0));

    store.reload().unwrap();
    let snaps = store.state().account_snapshots();
    assert!(
        snaps
            .iter()
            .any(|s| s.date == "2026-11-25" && s.followers == 12000 && s.source == "agent:batch-sync"),
        "JSON import must apply the --source override, got {snaps:?}"
    );
    assert!(
        snaps.iter().any(|s| s.date == "2026-11-26" && s.followers == 13000),
        "second batch entry must be imported"
    );
    assert!(
        snaps
            .iter()
            .filter(|s| s.date.starts_with("2026-11-2"))
            .all(|s| s.status == AccountSnapshotStatus::Pending),
        "agent: imports must stay pending for review"
    );

    // --- 2. Single-object JSON with `--account` as the default account. ---
    let single_path = root.join("single.json");
    fs::write(
        &single_path,
        r#"{"date": "2026-11-27", "followers": 14000, "source": "agent:single-shot"}"#,
    )
    .unwrap();
    let single = maybe_run_headless_cli(
        [
            "inchwise-desktop",
            "account",
            "import",
            "--file",
            single_path.to_str().unwrap(),
            "--account",
            &other.id,
        ],
        &paths,
    );
    assert_eq!(single, Some(0));
    store.reload().unwrap();
    assert!(
        store
            .state()
            .account_snapshots()
            .iter()
            .any(|s| s.account_id == other.id && s.date == "2026-11-27" && s.followers == 14000),
        "--account must act as the default account for a single-object payload"
    );

    // --- 3. CSV import resolving `--mapping` by its saved *name*. ---
    let csv_path = root.join("bilibili.csv");
    fs::write(
        &csv_path,
        "日期,粉丝数,播放量,点赞数,作品数\n2026-11-28,\"12,345\",40000,900,12\n",
    )
    .unwrap();
    let csv_code = maybe_run_headless_cli(
        [
            "inchwise-desktop",
            "account",
            "import",
            "--file",
            csv_path.to_str().unwrap(),
            "--account",
            &acc.id,
            "--mapping",
            "B站导出默认映射",
            "--source",
            "agent:csv-watcher",
        ],
        &paths,
    );
    assert_eq!(
        csv_code,
        Some(0),
        "--mapping must resolve a saved mapping by name"
    );
    store.reload().unwrap();
    assert!(
        store.state().account_snapshots().iter().any(|s| {
            s.date == "2026-11-28" && s.followers == 12345 && s.source == "agent:csv-watcher"
        }),
        "CSV import must use the saved mapping columns and the --source override"
    );

    // --- 4. Unknown mapping name fails instead of silently guessing columns. ---
    let unknown = maybe_run_headless_cli(
        [
            "inchwise-desktop",
            "account",
            "import",
            "--file",
            csv_path.to_str().unwrap(),
            "--account",
            &acc.id,
            "--mapping",
            "并不存在的映射",
        ],
        &paths,
    );
    assert_eq!(unknown, Some(1));

    // --- 5. An unprefixed `--source` is rejected before any write. ---
    let before_bad = fs::read(root.join("state.json")).unwrap();
    let bad_source = maybe_run_headless_cli(
        [
            "inchwise-desktop",
            "account",
            "import",
            "--file",
            json_path.to_str().unwrap(),
            "--source",
            "evil-unprefixed",
        ],
        &paths,
    );
    assert_eq!(bad_source, Some(1));
    assert_eq!(
        fs::read(root.join("state.json")).unwrap(),
        before_bad,
        "a rejected --source must not modify state.json"
    );
}

// [FORK-FIX]: overlapping starts share one process and stop cancels startup before readiness.
#[cfg(windows)]
#[tokio::test]
async fn widget_serializes_start_and_cancels_before_ready() {
    use std::time::Duration;

    let _env_guard = ENV_LOCK.lock().await;
    let NodeLocateOutcome::Found { path: node, .. } = locate_node(None) else { return; };
    let tmp = TempDir::new().unwrap();
    let root = tmp.path().join("widget-lifecycle");
    let dir = tmp.path().join("mock-sidecar");
    write_mock_sidecar_dir(&dir);
    let paths = SidecarPaths::resolve(&make_isolated_config(&root).paths, &dir);
    let cli = tmp.path().join("unused-cli.exe");
    let cfg = ensure_sidecar_config(&paths, &dir, &cli).unwrap();
    let script = dir.join("src/widget-server.mjs");
    let marker = root.join("starts.txt");
    fs::write(&script, r#"
import fs from 'node:fs';
import path from 'node:path';
const root = process.env.INCHWISE_ROOT;
fs.appendFileSync(path.join(root, 'starts.txt'), process.pid + '\n');
if (!fs.existsSync(path.join(root, 'hold-start'))) {
  setTimeout(() => console.log('小组件网关已启动'), 300);
}
setInterval(() => {}, 1000);
"#).unwrap();

    let state = ManagedSidecarState::new();
    let start = || state.start_widget_server(&node, &dir, &paths, &cfg, &cli);
    let (first, second) = tokio::join!(start(), start());
    assert_eq!(first.unwrap(), second.unwrap());
    assert_eq!(fs::read_to_string(&marker).unwrap().lines().count(), 1);
    assert!(state.stop_widget_server().await);
    fs::remove_file(&marker).unwrap();
    fs::write(root.join("hold-start"), "").unwrap();

    let (starting, _) = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(start(), async {
            while !marker.is_file() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            state.stop_widget_server().await;
        })
    }).await.expect("stop should interrupt readiness wait");
    assert!(starting.is_err());
    assert!(state.widget_runtime_info().await.is_none());
}

// [FORK-FIX]: Login descendants survive a Node failure, while collection descendants are reaped.
#[cfg(windows)]
#[tokio::test]
async fn windows_login_child_outlives_hub_failure_but_collection_child_does_not() {
    use inchwise_desktop_lib::sidecar::run_hub_command;
    use std::time::Duration;

    let _env_guard = ENV_LOCK.lock().await;
    let NodeLocateOutcome::Found { path: node, .. } = locate_node(None) else {
        return;
    };
    let tmp = TempDir::new().unwrap();
    let src = tmp.path().join("src");
    fs::create_dir(&src).unwrap();
    let paths = SidecarPaths::resolve(&make_isolated_config(tmp.path()).paths, tmp.path());
    let cli = tmp.path().join("unused-cli.exe");
    fs::write(
        src.join("hub.mjs"),
        r#"
import { spawn } from 'node:child_process';
const child = spawn(process.execPath, ['-e', `
  const fs = require('node:fs');
  const deadline = Date.now() + 5000;
  const timer = setInterval(() => {
    if (fs.existsSync('continue')) {
      fs.writeFileSync(process.argv[1] + '.alive', '');
      clearInterval(timer);
    } else if (Date.now() > deadline) {
      clearInterval(timer);
    }
  }, 20);
`, process.argv[2]], { detached: true, stdio: 'ignore', windowsHide: true });
child.unref();
if (!child.pid) throw new Error('mock browser failed to spawn');
console.log('spawned child');
process.exitCode = 1;
"#,
    )
    .unwrap();

    for command in ["login", "collect"] {
        let result = run_hub_command(
            &node, tmp.path(), &paths, &cli, &[command.into()], Duration::from_secs(5), "",
        )
        .await
        .unwrap();
        assert_eq!(result.exit_code, 1);
        assert_eq!(result.stdout, "spawned child");
    }
    fs::write(tmp.path().join("continue"), "").unwrap();
    tokio::time::timeout(Duration::from_secs(2), async {
        while !tmp.path().join("login.alive").is_file() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("login child must run after the hub command ends");
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!tmp.path().join("collect.alive").exists());
}

#[test]
fn stop_widget_server_blocking_from_plain_os_thread_terminates_widget() {
    let _guard = ENV_LOCK.blocking_lock();
    if !matches!(locate_node(None), NodeLocateOutcome::Found { .. }) {
        return;
    }

    let tmp = TempDir::new().unwrap();
    let root = tmp.path().join("exit-cleanup-ws");
    let sidecar_dir = tmp.path().join("mock-sidecar");
    write_mock_sidecar_dir(&sidecar_dir);

    let _restore = EnvRestore::set(&[("INCHWISE_SIDECAR_DIR", Some(sidecar_dir.as_os_str()))]);
    let app_config = make_isolated_config(&root);
    let sidecar_state = std::sync::Arc::new(ManagedSidecarState::new());

    let started = tauri::async_runtime::block_on(run_widget_control_impl(
        &sidecar_state,
        &app_config,
        None,
        SidecarWidgetControlInput {
            action: "start".into(),
        },
    ))
    .unwrap();
    assert!(started.running);

    let pid_str = fs::read_to_string(root.join("widget.pid")).unwrap();
    let pid: i32 = pid_str.trim().parse().unwrap();
    assert!(pid > 0);

    // Call stop_widget_server_blocking from a plain OS thread outside any Tokio runtime,
    // mirroring Tauri RunEvent::Exit on the main UI thread.
    let state_for_exit = std::sync::Arc::clone(&sidecar_state);
    std::thread::spawn(move || {
        assert!(
            tokio::runtime::Handle::try_current().is_err(),
            "must run outside Tokio runtime"
        );
        state_for_exit.stop_widget_server_blocking();
    })
    .join()
    .unwrap();

    let status_after = tauri::async_runtime::block_on(build_widget_status_impl(
        &sidecar_state,
        &app_config,
        None,
    ));
    assert!(!status_after.running);

    #[cfg(unix)]
    {
        let alive = std::process::Command::new("kill")
            .args(["-0", &pid.to_string()])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        assert!(!alive, "widget process {pid} must be terminated after stop_widget_server_blocking");
    }
}
