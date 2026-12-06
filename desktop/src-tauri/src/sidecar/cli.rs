use crate::media::{ImageFolder, RemoteImageCache};
use crate::state::numeric::{format_iso_utc_seconds, ChineseNumberParser, MetricCeiling};
use crate::state::{
    is_platform_without_public_plays, local_civil_day, normalize_platform_name,
    parse_snapshot_payload, parse_snapshot_time, AccountCsvMapping, AccountRecord,
    AccountSnapshotRecord, AccountSnapshotStatus, CachedFollowerWork, DelimitedTable,
    RecordSnapshotParams, SnapshotPayloadOptions, WorkspaceStore,
};
use crate::AppPaths;
use chrono::{DateTime, Duration, Local, NaiveDate, Utc};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::ffi::OsString;
use std::path::Path;

const REMOVED_3_0_FLAGS: &[&str] = &[
    "--create-item",
    "--import-asset",
    "--import-content-dir",
    "--import-vk-episode",
    "--import-metrics",
    "--import-video-data",
    "--set-cover",
    "--lint-item",
    "--stage-release",
    "--bind-release",
    "--record-metric",
    "--approve",
    "--request-changes",
    "--complete-review",
    "--export-publish-bundle",
];

const VALUE_FLAGS: &[&str] = &[
    "--root",
    "--export",
    "--account",
    "--brand",
    "--platform",
    "--name",
    "--url",
    "--binding",
    "--date",
    "--followers",
    "--views",
    "--likes",
    "--works",
    "--source",
    "--file",
    "--mapping",
    "--status",
    "--captured-at",
];

/// Runs headless CLI commands (`--export`, `account snapshot add`, removed 3.0 flags) before
/// launching Tauri GUI. Returns `Some(exit_code)` if handled as CLI, `None` to launch GUI.
pub fn maybe_run_headless_cli<I, S>(args: I, paths: &AppPaths) -> Option<i32>
where
    I: IntoIterator<Item = S>,
    S: Into<OsString>,
{
    let str_args: Vec<String> = args
        .into_iter()
        .map(|s| s.into().to_string_lossy().into_owned())
        .collect();

    if let Some(removed) = str_args
        .iter()
        .skip(1)
        .find(|a| REMOVED_3_0_FLAGS.contains(&a.as_str()))
    {
        eprintln!(
            "{removed} 已在 3.0 移除：积微不再管理内容条目，作品数据从平台账号读取"
        );
        return Some(2);
    }

    if let Some(target_res) = parse_export_flag(&str_args) {
        let target = match target_res {
            Ok(t) => t,
            Err(err_msg) => {
                eprintln!("{err_msg}");
                return Some(2);
            }
        };

        let store = match WorkspaceStore::open_from_validated_paths(
            paths.root_dir.clone(),
            paths.is_isolated_root,
            true,
        ) {
            Ok(s) => s,
            Err(err) => {
                eprintln!("inchwise-desktop: {err}");
                return Some(1);
            }
        };

        let json_out = match target.as_str() {
            "accounts" => export_accounts_json(&store),
            "account-works" => export_account_works_json(&store),
            "widget-summary" => export_widget_summary_json(&store, &paths.root_dir, Utc::now()),
            _ => unreachable!("validated above"),
        };
        println!("{json_out}");
        return Some(0);
    }

    let positional = positional_tokens(&str_args);
    if positional.first().map(String::as_str) == Some("account") {
        let code = run_account_cli(&str_args, &positional, paths);
        return Some(code);
    }

    None
}

fn parse_export_flag(args: &[String]) -> Option<Result<String, &'static str>> {
    for (idx, arg) in args.iter().enumerate().skip(1) {
        if arg == "--export" {
            let val = args.get(idx + 1).map(String::as_str).unwrap_or("");
            if matches!(val, "accounts" | "account-works" | "widget-summary") {
                return Some(Ok(val.to_string()));
            }
            return Some(Err("--export 只支持 widget-summary、accounts、account-works"));
        }
        if let Some(val) = arg.strip_prefix("--export=") {
            if matches!(val, "accounts" | "account-works" | "widget-summary") {
                return Some(Ok(val.to_string()));
            }
            return Some(Err("--export 只支持 widget-summary、accounts、account-works"));
        }
    }
    None
}

fn positional_tokens(args: &[String]) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut i = 1usize;
    while i < args.len() {
        let arg = &args[i];
        if VALUE_FLAGS.contains(&arg.as_str()) {
            i += 2;
            continue;
        }
        if arg.starts_with('-') {
            i += 1;
            continue;
        }
        tokens.push(arg.clone());
        i += 1;
    }
    tokens
}

fn flag_value(name: &str, args: &[String]) -> Option<String> {
    let eq_prefix = format!("{name}=");
    let mut iter = args.iter().skip(1);
    while let Some(arg) = iter.next() {
        if arg == name {
            return iter.next().cloned();
        }
        if let Some(rest) = arg.strip_prefix(&eq_prefix) {
            return Some(rest.to_string());
        }
    }
    None
}

fn cli_failure(message: &str) -> i32 {
    let payload = json!({
        "ok": false,
        "error": message,
    });
    if let Ok(text) = serde_json::to_string_pretty(&payload) {
        println!("{text}");
    } else {
        println!("{{\"ok\":false,\"error\":\"JSON serialization failed\"}}");
    }
    1
}

fn print_json_value(val: &Value) {
    match serde_json::to_string_pretty(val) {
        Ok(text) => println!("{text}"),
        Err(_) => println!("{{\"ok\":false,\"error\":\"JSON serialization failed\"}}"),
    }
}

fn account_owns_works(store: &WorkspaceStore, account: &AccountRecord) -> bool {
    let owners = store.state().follower_works_owners();
    let Some(owner) = owners.get(&account.id) else {
        return true;
    };
    let platform_norm = normalize_platform_name(&account.platform);
    let bindings = store.state().platform_bindings();
    let binding_id = bindings
        .get(&account.id)
        .map(|b| b.id.as_str())
        .unwrap_or("");
    let expected_norm = format!("{platform_norm}:{binding_id}");
    let expected_raw = format!("{}:{binding_id}", account.platform);
    owner == &expected_norm || owner == &expected_raw
}

pub fn export_accounts_json(store: &WorkspaceStore) -> String {
    let accounts: Vec<Value> = store
        .state()
        .accounts()
        .into_iter()
        .map(|acc| {
            json!({
                "id": acc.id,
                "brand": acc.brand,
                "platform": acc.platform,
                "displayName": acc.display_name,
                "url": acc.url,
                "enabled": acc.enabled,
                "notes": acc.notes,
            })
        })
        .collect();
    let payload = json!({
        "ok": true,
        "schemaVersion": "cutloom-accounts.v1",
        "accounts": accounts,
    });
    serde_json::to_string_pretty(&payload).unwrap_or_else(|_| "{}".to_string())
}

pub fn export_account_works_json(store: &WorkspaceStore) -> String {
    let mut seen_accounts = HashSet::new();
    let mut rows = Vec::new();
    for account in store.state().accounts().into_iter().filter(|a| a.enabled) {
        if !seen_accounts.insert(account.id.clone()) {
            continue;
        }
        if !account_owns_works(store, &account) {
            continue;
        }
        let works = store.state().follower_works(&account.id);
        if works.is_empty() {
            continue;
        }
        let hide_zero_plays = is_platform_without_public_plays(&account.platform);
        let work_rows: Vec<Value> = works
            .into_iter()
            .map(|cached| {
                let mut obj = Map::new();
                obj.insert("id".into(), Value::String(cached.work.id));
                obj.insert("title".into(), Value::String(cached.work.title));
                obj.insert("platform".into(), Value::String(account.platform.clone()));
                if let Some(url) = cached.work.url {
                    obj.insert("url".into(), Value::String(url));
                }
                let comments = cached.work.comments;
                if let Some(c) = comments {
                    obj.insert("comments".into(), json!(c));
                }
                if hide_zero_plays {
                    // preserved parity: comments/publishedAt only
                }
                if let Some(pub_at) = cached.work.published_at {
                    obj.insert(
                        "publishedAt".into(),
                        Value::String(format_iso_utc_seconds(pub_at)),
                    );
                }
                Value::Object(obj)
            })
            .collect();
        rows.push(json!({
            "accountId": account.id,
            "works": work_rows,
        }));
    }

    let payload = json!({
        "ok": true,
        "schemaVersion": "inchwise-account-works.v1",
        "accounts": rows,
    });
    serde_json::to_string_pretty(&payload).unwrap_or_else(|_| "{}".to_string())
}

fn shift_civil_day(day: &str, delta_days: i64) -> Option<String> {
    let parsed = NaiveDate::parse_from_str(day, "%Y-%m-%d").ok()?;
    let shifted = parsed.checked_add_signed(Duration::days(delta_days))?;
    Some(shifted.format("%Y-%m-%d").to_string())
}

pub fn export_widget_summary_json(
    store: &WorkspaceStore,
    root_dir: &Path,
    now: DateTime<Utc>,
) -> String {
    let today = local_civil_day(now);
    let yesterday = shift_civil_day(&today, -1).unwrap_or_default();
    let enabled_accounts: Vec<AccountRecord> = store
        .state()
        .accounts()
        .into_iter()
        .filter(|a| a.enabled)
        .collect();

    let all_active_snaps: Vec<AccountSnapshotRecord> = store
        .state()
        .account_snapshots()
        .into_iter()
        .filter(|s| s.status == AccountSnapshotStatus::Active)
        .collect();

    let mut snaps_by_account: HashMap<String, Vec<AccountSnapshotRecord>> = HashMap::new();
    for snap in all_active_snaps {
        snaps_by_account
            .entry(snap.account_id.clone())
            .or_default()
            .push(snap);
    }
    for list in snaps_by_account.values_mut() {
        list.sort_by(|a, b| {
            a.date
                .cmp(&b.date)
                .then_with(|| a.captured_at.cmp(&b.captured_at))
                .then_with(|| a.id.cmp(&b.id))
        });
    }

    let mut brand_order: Vec<String> = Vec::new();
    let mut by_brand: HashMap<String, Vec<AccountRecord>> = HashMap::new();
    for acc in &enabled_accounts {
        if !by_brand.contains_key(&acc.brand) {
            brand_order.push(acc.brand.clone());
        }
        by_brand
            .entry(acc.brand.clone())
            .or_default()
            .push(acc.clone());
    }

    let mut combined_total_followers: i64 = 0;
    let mut brands_payload: Vec<Value> = Vec::new();

    for brand_name in brand_order {
        let brand_accounts = by_brand.get(&brand_name).cloned().unwrap_or_default();
        let mut total_followers: i64 = 0;
        let mut total_today_delta: i64 = 0;
        let mut total_week_delta: i64 = 0;
        let mut has_today_delta = false;
        let mut has_week_delta = false;
        let mut platform_rows: Vec<Value> = Vec::new();

        for acc in brand_accounts {
            let active_snaps = snaps_by_account
                .get(&acc.id)
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            let latest = active_snaps.last();
            if let Some(l) = latest {
                total_followers += l.followers;
            }
            let today_delta: Option<i64> = latest.and_then(|l| {
                if l.date != today {
                    return None;
                }
                let prev = active_snaps.iter().rfind(|s| s.date == yesterday)?;
                Some(l.followers - prev.followers)
            });
            if let Some(d) = today_delta {
                total_today_delta += d;
                has_today_delta = true;
            }

            let week_delta: Option<i64> = latest.and_then(|l| {
                let cutoff = shift_civil_day(&l.date, -7)?;
                let baseline = active_snaps
                    .iter()
                    .rfind(|s| s.date <= cutoff && s.id != l.id)?;
                Some(l.followers - baseline.followers)
            });
            if let Some(w) = week_delta {
                total_week_delta += w;
                has_week_delta = true;
            }

            platform_rows.push(json!({
                "accountId": acc.id,
                "platform": acc.platform,
                "displayName": acc.display_name,
                "followers": latest.map(|s| s.followers),
                "todayDelta": today_delta,
                "weekDelta": week_delta,
                "date": latest.map(|s| s.date.clone()),
            }));
        }

        combined_total_followers += total_followers;
        brands_payload.push(json!({
            "brand": brand_name,
            "totalFollowers": total_followers,
            "todayDelta": if has_today_delta { Some(total_today_delta) } else { None },
            "weekDelta": if has_week_delta { Some(total_week_delta) } else { None },
            "platforms": platform_rows,
        }));
    }

    let latest_episode = build_widget_latest_episode(store, &enabled_accounts, root_dir);
    let payload = json!({
        "schemaVersion": "cutloom-widget.v1",
        "generatedAt": format_iso_utc_seconds(now),
        "activeOnly": true,
        "totalFollowers": combined_total_followers,
        "brands": brands_payload,
        "latestEpisode": latest_episode,
        "siteConversion": Value::Null,
    });
    serde_json::to_string_pretty(&payload).unwrap_or_else(|_| "{}".to_string())
}

fn build_widget_latest_episode(
    store: &WorkspaceStore,
    enabled_accounts: &[AccountRecord],
    root_dir: &Path,
) -> Value {
    struct Candidate<'a> {
        account: &'a AccountRecord,
        cached: CachedFollowerWork,
        pub_at: DateTime<Utc>,
        compound_id: String,
    }

    let mut best: Option<Candidate<'_>> = None;
    for account in enabled_accounts {
        if !account_owns_works(store, account) {
            continue;
        }
        for cached in store.state().follower_works(&account.id) {
            let Some(pub_at) = cached.work.published_at else {
                continue;
            };
            let compound_id = format!("{}:{}", account.platform, cached.work.id);
            let is_better = match &best {
                None => true,
                Some(prev) => (pub_at, compound_id.as_str()) > (prev.pub_at, prev.compound_id.as_str()),
            };
            if is_better {
                best = Some(Candidate {
                    account,
                    cached,
                    pub_at,
                    compound_id,
                });
            }
        }
    }

    let Some(picked) = best else {
        return Value::Null;
    };

    let image_cache = RemoteImageCache::new(root_dir);
    let cover_key = RemoteImageCache::work_cover_file_key(
        &normalize_platform_name(&picked.account.platform),
        &picked.cached.work.id,
    );
    let covers_root = root_dir.join("covers").join("works");
    let cover_path: Option<String> = image_cache
        .file(ImageFolder::WorkCovers, &cover_key)
        .and_then(|path| {
            let canon_root = std::fs::canonicalize(&covers_root).ok()?;
            let canon_file = std::fs::canonicalize(&path).ok()?;
            if canon_file.starts_with(&canon_root) && canon_file.is_file() {
                let clean = crate::sidecar::strip_windows_verbatim(&canon_file);
                Some(clean.to_string_lossy().into_owned())
            } else {
                None
            }
        });

    let hide_zero_plays = is_platform_without_public_plays(&picked.account.platform);
    let views = if hide_zero_plays && picked.cached.work.views == Some(0) {
        0
    } else {
        picked.cached.work.views.unwrap_or(0)
    };
    let likes = picked.cached.work.likes.unwrap_or(0);

    json!({
        "itemId": picked.compound_id,
        "issueCode": Value::Null,
        "title": picked.cached.work.title,
        "brand": picked.account.brand,
        "coverPath": cover_path,
        "totalViews": views,
        "totalLikes": likes,
        "platforms": [{
            "platform": picked.account.platform,
            "views": views,
            "likes": likes,
        }],
        "cohortHeadline": Value::Null,
    })
}

fn validate_browser_source(source: &str) -> Result<(), String> {
    let rest = source
        .strip_prefix("browser:")
        .ok_or_else(|| "source missing browser: prefix".to_string())?;
    let valid = !rest.is_empty()
        && rest.len() <= 40
        && rest
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    if !valid {
        return Err("--source browser:<名字> 只能用小写字母、数字和 -".to_string());
    }
    Ok(())
}

fn validate_agent_source(source: &str) -> Result<(), String> {
    let trimmed = source.trim();
    let Some(rest) = trimmed.strip_prefix("agent:") else {
        return Err(format!(
            "source 必须以 agent: 开头（例如 agent:analytics-bot），当前为「{trimmed}」"
        ));
    };
    if rest.is_empty()
        || rest.len() > 80
        || rest.contains("..")
        || !rest
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'-'))
    {
        return Err(format!(
            "--source agent:<名字> 只能使用字母、数字和 . _ : -，且不能包含 ..（当前为「{trimmed}」）"
        ));
    }
    Ok(())
}

fn run_account_cli(args: &[String], positional: &[String], paths: &AppPaths) -> i32 {
    let is_dry_run = args.iter().any(|a| a == "--dry-run");
    let Some(action) = positional.get(1).map(String::as_str) else {
        return cli_failure("缺少 account 子命令，支持：list / snapshot add / export");
    };

    let read_only = is_dry_run || action == "list" || action == "export";
    let mut store = match WorkspaceStore::open_from_validated_paths(
        paths.root_dir.clone(),
        paths.is_isolated_root,
        read_only,
    ) {
        Ok(s) => s,
        Err(err) => return cli_failure(&format!("打开工作台失败：{err}")),
    };

    match action {
        "list" => {
            let accounts: Vec<Value> = store
                .state()
                .accounts()
                .into_iter()
                .map(|a| a.to_value_preserving(None))
                .collect();
            let mut payload = json!({
                "ok": true,
                "count": accounts.len(),
                "accounts": accounts,
            });
            if is_dry_run {
                payload["dryRun"] = json!(true);
                payload["willInsert"] = json!([]);
                payload["willOverwrite"] = json!([]);
            }
            print_json_value(&payload);
            0
        }
        "export" => {
            let status_filter = flag_value("--status", args);
            let all_snaps = store.state().account_snapshots();
            let filtered: Vec<Value> = if let Some(ref sf) = status_filter {
                if !matches!(sf.as_str(), "active" | "pending" | "rejected") {
                    return cli_failure(&format!(
                        "无效的 --status 值：{sf}（可选 active / pending / rejected）"
                    ));
                }
                all_snaps
                    .into_iter()
                    .filter(|s| s.status.as_str() == sf)
                    .map(|s| s.to_value_preserving(None))
                    .collect()
            } else {
                all_snaps
                    .into_iter()
                    .map(|s| s.to_value_preserving(None))
                    .collect()
            };
            let accounts: Vec<Value> = store
                .state()
                .accounts()
                .into_iter()
                .map(|a| a.to_value_preserving(None))
                .collect();
            let mut payload = json!({
                "ok": true,
                "exportedAt": format_iso_utc_seconds(Utc::now()),
                "accountCount": accounts.len(),
                "snapshotCount": filtered.len(),
                "accounts": accounts,
                "snapshots": filtered,
            });
            if is_dry_run {
                payload["dryRun"] = json!(true);
                payload["willInsert"] = json!([]);
                payload["willOverwrite"] = json!([]);
            }
            print_json_value(&payload);
            0
        }
        "create" => run_account_create(args, is_dry_run, &mut store),
        "import" => run_account_import(args, is_dry_run, &mut store),
        "snapshot" => {
            let sub_action = positional.get(2).map(String::as_str);
            if sub_action != Some("add") {
                return cli_failure(&format!(
                    "未知 account snapshot 子命令：{}，仅支持 add",
                    sub_action.unwrap_or("<空>")
                ));
            }
            run_snapshot_add(args, is_dry_run, &mut store)
        }
        other => cli_failure(&format!(
            "未知 account 子命令：{other}，支持：list / create / import / snapshot add / export"
        )),
    }
}

fn run_account_create(args: &[String], is_dry_run: bool, store: &mut WorkspaceStore) -> i32 {
    if is_dry_run {
        return cli_failure("account create 不支持 --dry-run");
    }
    let Some(brand) = flag_value("--brand", args).filter(|s| !s.trim().is_empty()) else {
        return cli_failure("缺少必填参数 --brand <品牌>");
    };
    let Some(platform) = flag_value("--platform", args).filter(|s| !s.trim().is_empty()) else {
        return cli_failure("缺少必填参数 --platform <平台>");
    };
    let Some(name) = flag_value("--name", args).filter(|s| !s.trim().is_empty()) else {
        return cli_failure("缺少必填参数 --name <显示名称>");
    };
    let url = flag_value("--url", args);
    let binding = flag_value("--binding", args);

    match store.create_account(
        &brand,
        &platform,
        &name,
        url.as_deref(),
        None,
        binding.as_deref(),
    ) {
        Ok(acct) => {
            let payload = json!({
                "ok": true,
                "account": acct.to_value_preserving(None),
            });
            print_json_value(&payload);
            0
        }
        Err(err) => cli_failure(&err.to_string()),
    }
}

fn match_header_alias(headers: &[String], aliases: &[&str]) -> Option<String> {
    for h in headers {
        let lower = h.to_lowercase();
        if aliases.iter().any(|a| lower == *a || lower.contains(a)) {
            return Some(h.clone());
        }
    }
    None
}

fn run_account_import(args: &[String], is_dry_run: bool, store: &mut WorkspaceStore) -> i32 {
    let Some(file_path) = flag_value("--file", args).filter(|s| !s.trim().is_empty()) else {
        return cli_failure("缺少必填参数 --file <路径>");
    };
    let raw_text = match std::fs::read_to_string(&file_path) {
        Ok(s) => s,
        Err(err) => return cli_failure(&format!("读取导入文件失败：{err}")),
    };

    // `--source` is documented as an override for both formats; validate it once up front so a
    // typo fails before anything is written.
    let source_override = match flag_value("--source", args)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    {
        Some(src) => {
            let check = if src.starts_with("browser:") {
                validate_browser_source(&src)
            } else if src.starts_with("agent:") {
                validate_agent_source(&src)
            } else {
                Err(format!(
                    "--source 必须以 browser: 或 agent: 开头，当前为「{src}」"
                ))
            };
            if let Err(err) = check {
                return cli_failure(&err);
            }
            Some(src)
        }
        None => None,
    };

    let default_account = flag_value("--account", args).filter(|s| !s.trim().is_empty());

    if is_json_import_file(&file_path, &raw_text) {
        return run_account_import_json(
            &raw_text,
            default_account.as_deref(),
            source_override.as_deref(),
            is_dry_run,
            store,
        );
    }

    let Some(account_id) = default_account else {
        return cli_failure("导入 CSV 时缺少必填参数 --account <id>");
    };
    let Some(account) = store.state().find_account(&account_id) else {
        return cli_failure(&format!("账号不存在：{account_id}"));
    };

    let mapping = if let Some(raw_mapping) = flag_value("--mapping", args) {
        match resolve_csv_mapping(&raw_mapping, &account.platform, store) {
            Ok(m) => m,
            Err(err) => return cli_failure(&err),
        }
    } else {
        let table = match DelimitedTable::parse(&raw_text, None) {
            Ok(t) => t,
            Err(err) => return cli_failure(&err),
        };
        let date_col = match_header_alias(&table.headers, &["date", "日期", "统计日期", "快照日期", "时间"])
            .or_else(|| table.headers.first().cloned())
            .unwrap_or_default();
        let followers_col = match_header_alias(&table.headers, &["followers", "粉丝", "粉丝数", "粉丝总数", "累计粉丝数"])
            .or_else(|| table.headers.get(1).cloned())
            .unwrap_or_default();
        let views_col = match_header_alias(&table.headers, &["views", "播放", "播放量", "阅读", "阅读量"])
            .unwrap_or_default();
        let likes_col = match_header_alias(&table.headers, &["likes", "赞", "获赞", "点赞", "点赞数"])
            .unwrap_or_default();
        let works_col = match_header_alias(&table.headers, &["works", "作品", "作品数", "视频数"])
            .unwrap_or_default();
        AccountCsvMapping {
            name: "cli-auto".to_string(),
            platform: account.platform,
            date_column: date_col,
            followers_column: followers_col,
            views_column: views_col,
            likes_column: likes_col,
            works_column: works_col,
        }
    };

    let preview = match store.preview_csv_import(&raw_text, &account_id, &mapping) {
        Ok(p) => p,
        Err(err) => return cli_failure(&err.to_string()),
    };

    let imported_count = if is_dry_run {
        0
    } else {
        let file_name = Path::new(&file_path)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("import.csv");
        match store.commit_csv_import(
            &raw_text,
            &account_id,
            &mapping,
            file_name,
            source_override.as_deref(),
            None,
            Utc::now(),
        ) {
            Ok(c) => c,
            Err(err) => return cli_failure(&err.to_string()),
        }
    };

    let payload = json!({
        "ok": true,
        "dryRun": is_dry_run,
        "headers": preview.headers,
        "importedCount": imported_count,
        "willInsertCount": preview.will_insert_count,
        "willOverwriteCount": preview.will_overwrite_count,
        "invalidRowsCount": preview.invalid_rows.len(),
    });
    print_json_value(&payload);
    0
}

/// JSON payloads are recognised by extension, falling back to the first non-blank character so a
/// `.txt` holding the documented payload still imports instead of being parsed as a one-column CSV.
fn is_json_import_file(file_path: &str, raw_text: &str) -> bool {
    let ext = Path::new(file_path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase());
    if matches!(ext.as_deref(), Some("json")) {
        return true;
    }
    if matches!(ext.as_deref(), Some("csv" | "tsv")) {
        return false;
    }
    matches!(
        raw_text.trim_start_matches('\u{FEFF}').trim_start().chars().next(),
        Some('{') | Some('[')
    )
}

fn run_account_import_json(
    raw_text: &str,
    default_account_id: Option<&str>,
    source_override: Option<&str>,
    is_dry_run: bool,
    store: &mut WorkspaceStore,
) -> i32 {
    let val: Value = match serde_json::from_str(raw_text) {
        Ok(v) => v,
        Err(err) => return cli_failure(&format!("JSON 解析失败：{err}")),
    };

    let opts = SnapshotPayloadOptions {
        default_account_id,
        source_override,
        // The CLI may write browser: captures too, mirroring `account snapshot add`.
        require_agent_source: false,
        // Let `record_account_snapshot` infer pending (agent:) vs active (browser:) so an override
        // cannot silently promote an agent payload into live data.
        status_override: None,
    };
    let items = match parse_snapshot_payload(store.state(), &val, &opts) {
        Ok(items) => items,
        Err(err) => return cli_failure(&err),
    };

    let mut will_insert = Vec::new();
    let mut will_overwrite = Vec::new();
    for item in &items {
        let entry = json!({
            "accountId": item.account_id,
            "date": item.date,
            "followers": item.followers,
            "views": item.views,
            "likes": item.likes,
            "works": item.works,
            "source": item.source,
        });
        if find_active_snapshot(store, &item.account_id, &item.date).is_some() {
            will_overwrite.push(entry);
        } else {
            will_insert.push(entry);
        }
    }

    if is_dry_run {
        let payload = json!({
            "ok": true,
            "dryRun": true,
            "format": "json",
            "importedCount": 0,
            "willInsert": will_insert,
            "willOverwrite": will_overwrite,
        });
        print_json_value(&payload);
        return 0;
    }

    let mut imported = 0usize;
    for item in items {
        match store.record_account_snapshot(item, Utc::now()) {
            Ok(_) => imported += 1,
            Err(err) => return cli_failure(&err.to_string()),
        }
    }

    let payload = json!({
        "ok": true,
        "dryRun": false,
        "format": "json",
        "importedCount": imported,
        "willInsert": will_insert,
        "willOverwrite": will_overwrite,
    });
    print_json_value(&payload);
    0
}

fn find_active_snapshot(
    store: &WorkspaceStore,
    account_id: &str,
    date: &str,
) -> Option<AccountSnapshotRecord> {
    store.state().account_snapshots().into_iter().find(|s| {
        s.account_id == account_id
            && s.date == date
            && s.status == AccountSnapshotStatus::Active
    })
}

/// Resolves the `--mapping` argument into a concrete CSV column mapping.
///
/// The documented form is the *name* of a mapping template saved from the workspace
/// ("导入账号数据 CSV…"), e.g. `--mapping "B站导出默认映射"`. Inline JSON is also accepted so
/// one-off automation does not need to save a template first. A bare name is matched
/// case-insensitively against `accountCsvMappings`; when several templates share the name the
/// one whose platform matches the target account wins, otherwise it is reported as ambiguous
/// instead of silently importing with someone else's columns.
fn resolve_csv_mapping(
    raw: &str,
    account_platform: &str,
    store: &WorkspaceStore,
) -> Result<AccountCsvMapping, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("--mapping 不能为空：请给出已保存的映射名称，或一段 JSON 映射".into());
    }

    if trimmed.starts_with('{') {
        let parsed: Value = serde_json::from_str(trimmed)
            .map_err(|err| format!("解析 --mapping JSON 失败：{err}"))?;
        if !parsed.is_object() {
            return Err("--mapping JSON 必须是一个对象".into());
        }
        let get_str = |camel: &str, snake: &str| -> String {
            parsed
                .get(camel)
                .or_else(|| parsed.get(snake))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string()
        };
        let name = get_str("name", "name");
        let platform = get_str("platform", "platform");
        return Ok(AccountCsvMapping {
            name: if name.is_empty() { "cli-custom".to_string() } else { name },
            platform: if platform.is_empty() {
                account_platform.to_string()
            } else {
                platform
            },
            date_column: get_str("dateColumn", "date_column"),
            followers_column: get_str("followersColumn", "followers_column"),
            views_column: get_str("viewsColumn", "views_column"),
            likes_column: get_str("likesColumn", "likes_column"),
            works_column: get_str("worksColumn", "works_column"),
        });
    }

    let wanted = trimmed.to_lowercase();
    let platform_norm = normalize_platform_name(account_platform);
    let matches: Vec<AccountCsvMapping> = store
        .state()
        .account_csv_mappings()
        .into_iter()
        .filter(|m| m.name.trim().to_lowercase() == wanted)
        .collect();

    if matches.is_empty() {
        let saved: Vec<String> = store
            .state()
            .account_csv_mappings()
            .into_iter()
            .map(|m| format!("{}（{}）", m.name, m.platform))
            .collect();
        let hint = if saved.is_empty() {
            "当前还没有保存任何映射模板，请先在工作台「导入账号数据 CSV…」里保存一套".to_string()
        } else {
            format!("已保存的映射：{}", saved.join("、"))
        };
        return Err(format!("找不到名为「{trimmed}」的 CSV 映射模板。{hint}"));
    }

    if let Some(exact) = matches
        .iter()
        .find(|m| normalize_platform_name(&m.platform) == platform_norm)
    {
        return Ok(exact.clone());
    }
    if matches.len() == 1 {
        return Ok(matches[0].clone());
    }
    let platforms: Vec<&str> = matches.iter().map(|m| m.platform.as_str()).collect();
    Err(format!(
        "映射模板「{trimmed}」在多个平台下都存在（{}），请先用 --mapping 指定平台或改用 JSON 映射",
        platforms.join("、")
    ))
}

fn run_snapshot_add(args: &[String], is_dry_run: bool, store: &mut WorkspaceStore) -> i32 {
    let Some(account_id) = flag_value("--account", args).filter(|s| !s.trim().is_empty()) else {
        return cli_failure("缺少必填参数 --account <id>");
    };
    if store.state().find_account(&account_id).is_none() {
        return cli_failure(&format!("账号不存在：{account_id}"));
    }
    let Some(raw_date) = flag_value("--date", args).filter(|s| !s.trim().is_empty()) else {
        return cli_failure("缺少必填参数 --date YYYY-MM-DD");
    };
    let normalized_date = match ChineseNumberParser::normalize_date(&raw_date) {
        Ok(d) => d,
        Err(err) => return cli_failure(&err),
    };
    let Some(raw_followers) = flag_value("--followers", args).filter(|s| !s.trim().is_empty()) else {
        return cli_failure("缺少必填参数 --followers N");
    };
    let followers = match ChineseNumberParser::parse_int(&raw_followers, "粉丝数(--followers)") {
        Ok(v) => MetricCeiling::clamp(v),
        Err(err) => return cli_failure(&err),
    };

    let views = match ChineseNumberParser::parse_optional_int(
        flag_value("--views", args).as_deref().unwrap_or(""),
        "累计播放(--views)",
    ) {
        Ok(v) => MetricCeiling::clamp_opt(v),
        Err(err) => return cli_failure(&err),
    };
    let likes = match ChineseNumberParser::parse_optional_int(
        flag_value("--likes", args).as_deref().unwrap_or(""),
        "累计获赞(--likes)",
    ) {
        Ok(v) => MetricCeiling::clamp_opt(v),
        Err(err) => return cli_failure(&err),
    };
    let works = match ChineseNumberParser::parse_optional_int(
        flag_value("--works", args).as_deref().unwrap_or(""),
        "作品数(--works)",
    ) {
        Ok(v) => MetricCeiling::clamp_opt(v),
        Err(err) => return cli_failure(&err),
    };

    let Some(source) = flag_value("--source", args)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    else {
        return cli_failure("缺少必填参数 --source agent:<名字>");
    };
    if source.starts_with("browser:") {
        if let Err(err) = validate_browser_source(&source) {
            return cli_failure(&err);
        }
    } else if source.starts_with("agent:") {
        if let Err(err) = validate_agent_source(&source) {
            return cli_failure(&err);
        }
    } else {
        return cli_failure(&format!(
            "--source 必须以 browser: 或 agent: 开头，当前为「{source}」"
        ));
    }

    let now = Utc::now();
    let observed_at: Option<String> = match flag_value("--captured-at", args)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    {
        Some(raw_at) => {
            let Some(dt) = parse_snapshot_time(&raw_at) else {
                return cli_failure(
                    "--captured-at 需要 ISO 8601 时间（如 2026-11-21T08:00:00Z），且不能晚于现在",
                );
            };
            if dt > now + Duration::seconds(300) {
                return cli_failure(
                    "--captured-at 需要 ISO 8601 时间（如 2026-11-21T08:00:00Z），且不能晚于现在",
                );
            }
            Some(format_iso_utc_seconds(dt))
        }
        None => None,
    };

    if is_dry_run {
        let initial_status = if source.starts_with("agent:") {
            AccountSnapshotStatus::Pending
        } else {
            AccountSnapshotStatus::Active
        };
        let mut guarded = store.state().status_guarding_zero(
            initial_status,
            followers,
            &account_id,
            &source,
            &normalized_date,
        );
        let today = local_civil_day(now);
        let cap_str = observed_at
            .clone()
            .unwrap_or_else(|| format_iso_utc_seconds(now));
        let unchanged = store
            .state()
            .browser_capture_keeps(
                &source,
                &account_id,
                &normalized_date,
                followers,
                &cap_str,
                &mut guarded,
                &today,
            )
            .is_some();
        let payload = json!({
            "ok": true,
            "dryRun": true,
            "status": guarded.as_str(),
            "unchanged": unchanged,
            "source": source,
            "willInsert": [],
            "willOverwrite": [],
        });
        print_json_value(&payload);
        return 0;
    }

    let params = RecordSnapshotParams {
        account_id,
        date: normalized_date,
        followers,
        views,
        likes,
        works,
        source,
        captured_at: observed_at,
        status_override: None,
        submitted_by: None,
        submitted_at: None,
    replace_snapshot_id: None,
    };

    match store.record_account_snapshot(params, now) {
        Ok(outcome) => {
            let status_str = outcome
                .snapshot
                .as_ref()
                .map(|s| s.status.as_str())
                .unwrap_or("active");
            let snap_val = outcome
                .snapshot
                .as_ref()
                .map(|s| s.to_value_preserving(None))
                .unwrap_or(Value::Null);
            let payload = json!({
                "ok": true,
                "dryRun": false,
                "status": status_str,
                "unchanged": outcome.kept_existing,
                "willInsert": [],
                "willOverwrite": [],
                "snapshot": snap_val,
            });
            print_json_value(&payload);
            0
        }
        Err(err) => cli_failure(&err.to_string()),
    }
}

#[allow(dead_code)]
fn _local_today_check() -> String {
    Local::now().format("%Y-%m-%d").to_string()
}
