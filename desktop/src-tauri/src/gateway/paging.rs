use super::youtube_rss::{merge_youtube_works, YouTubeRss, YOUTUBE_RSS_BASE_URL};
use super::{
    DataGateway, GatewayError, GatewayRouter, GatewayWork, Platform, WorksCursor, WorksOperation,
};
use crate::state::WorksListState;
use chrono::{DateTime, Duration, Utc};
use std::collections::{BTreeMap, HashSet};

pub const WORKS_PAGE_LIMIT: usize = 30;
pub const FOLLOWER_WORKS_KEPT: usize = 500;
pub const WORKS_SEEN_LIMIT: usize = 3_000;
pub const RETRY_AFTER_COOLDOWN_SECS: i64 = 86_400;

#[derive(Debug, Clone)]
pub struct WorksListFetchResult {
    pub works: Vec<GatewayWork>,
    pub state: WorksListState,
    pub author_name: Option<String>,
    pub author_avatar_url: Option<String>,
    pub pages: usize,
    pub stopped: Option<String>,
}

#[derive(Debug, Clone)]
pub struct YouTubeWorksBundleResult {
    pub works: Vec<GatewayWork>,
    pub videos_state: WorksListState,
    pub shorts_state: WorksListState,
    pub author_name: Option<String>,
    pub author_avatar_url: Option<String>,
    pub pages: usize,
    pub stopped: Option<String>,
}

fn cursor_to_btree(cursor: &WorksCursor) -> BTreeMap<String, String> {
    cursor.0.clone()
}

fn btree_to_cursor(map: &BTreeMap<String, String>) -> WorksCursor {
    WorksCursor(map.clone())
}

fn refused_cursor(err: &GatewayError) -> bool {
    matches!(err.http_status_code(), Some(400 | 404 | 410 | 422))
}

fn remember_ids(state: &mut WorksListState, ids: &[String]) {
    let mut known: HashSet<String> = state.seen.iter().cloned().collect();
    for id in ids {
        if known.insert(id.clone()) {
            state.seen.push(id.clone());
        }
    }
    if state.seen.len() > WORKS_SEEN_LIMIT {
        let excess = state.seen.len() - WORKS_SEEN_LIMIT;
        state.seen.drain(0..excess);
    }
}

enum PageSource<'a> {
    Gateway(&'a dyn DataGateway),
    Router(&'a GatewayRouter),
}

impl PageSource<'_> {
    async fn fetch(
        &self,
        platform: Platform,
        account_id: &str,
        op: WorksOperation,
        cursor: Option<&WorksCursor>,
    ) -> Result<super::WorksPage, GatewayError> {
        match self {
            Self::Gateway(gw) => {
                gw.fetch_account_works(platform, account_id, op, cursor)
                    .await
            }
            Self::Router(router) => {
                router
                    .fetch_account_works(platform, account_id, op, cursor)
                    .await
            }
        }
    }
}

pub async fn fetch_works_list(
    gateway: &dyn DataGateway,
    platform: Platform,
    account_id: &str,
    operation: WorksOperation,
    initial: WorksListState,
    keep: usize,
    now: DateTime<Utc>,
) -> Result<WorksListFetchResult, GatewayError> {
    fetch_works_list_impl(
        PageSource::Gateway(gateway),
        platform,
        account_id,
        operation,
        initial,
        keep,
        now,
    )
    .await
}

pub async fn fetch_works_list_via_router(
    router: &GatewayRouter,
    platform: Platform,
    account_id: &str,
    operation: WorksOperation,
    initial: WorksListState,
    keep: usize,
    now: DateTime<Utc>,
) -> Result<WorksListFetchResult, GatewayError> {
    fetch_works_list_impl(
        PageSource::Router(router),
        platform,
        account_id,
        operation,
        initial,
        keep,
        now,
    )
    .await
}

async fn fetch_works_list_impl(
    source: PageSource<'_>,
    platform: Platform,
    account_id: &str,
    operation: WorksOperation,
    initial: WorksListState,
    keep: usize,
    now: DateTime<Utc>,
) -> Result<WorksListFetchResult, GatewayError> {
    let mut state = initial;
    let seen_before: HashSet<String> = state.seen.iter().cloned().collect();
    let mut works: Vec<GatewayWork> = Vec::new();
    let mut taken: HashSet<String> = HashSet::new();
    let mut pages: usize = 0;
    let mut author_name: Option<String> = None;
    let mut author_avatar_url: Option<String> = None;

    macro_rules! finish {
        ($stopped:expr) => {
            WorksListFetchResult {
                works,
                state,
                author_name,
                author_avatar_url,
                pages,
                stopped: $stopped,
            }
        };
    }

    // Phase 1: Catch up (only when we already have seen IDs from an earlier refresh).
    let mut below: Option<WorksCursor> = None;
    let mut catch_up_unbridged_at_limit = false;
    if !seen_before.is_empty() {
        let mut cursor: Option<WorksCursor> = None;
        loop {
            let page_res = source
                .fetch(platform, account_id, operation, cursor.as_ref())
                .await;
            let page = match page_res {
                Ok(p) => p,
                Err(err) => {
                    if pages == 0 {
                        return Err(err);
                    }
                    // Catch-up aborted mid-way: do NOT remember partial IDs so next refresh retries.
                    return Ok(finish!(Some(err.to_string())));
                }
            };
            pages += 1;
            if author_name.is_none() {
                author_name = page.author_name;
            }
            if author_avatar_url.is_none() {
                author_avatar_url = page.author_avatar_url;
            }
            let page_ids: Vec<String> = page.works.iter().map(|w| w.id.clone()).collect();
            for w in page.works {
                if taken.insert(w.id.clone()) {
                    works.push(w);
                }
            }
            let next = page.next_cursor;
            let reached_seen = page_ids.iter().any(|id| seen_before.contains(id));
            if reached_seen || next.is_none() || pages >= WORKS_PAGE_LIMIT {
                if next.is_none() {
                    state.complete = true;
                    state.resume = None;
                } else if !reached_seen && pages >= WORKS_PAGE_LIMIT {
                    // CE-05 fix: hit page cap before bridging to `seen_before`.
                    // Persist `next` as `state.resume` (strictly newer than any prior resume)
                    // and mark `complete = false` so the next refresh continues from page 31
                    // instead of silently losing works in the unbridged gap.
                    catch_up_unbridged_at_limit = true;
                    state.complete = false;
                    state.resume = next.as_ref().map(cursor_to_btree);
                }
                below = next;
                break;
            }
            cursor = next;
        }
        let catch_up_ids: Vec<String> = works.iter().map(|w| w.id.clone()).collect();
        remember_ids(&mut state, &catch_up_ids);
    }

    if catch_up_unbridged_at_limit {
        return Ok(finish!(Some(
            "达到单次翻页上限，下次刷新将继续补齐更早作品。".to_string()
        )));
    }

    if state.complete {
        return Ok(finish!(None));
    }

    // Phase 2: Fill in older pages.
    let mut cursor: Option<WorksCursor> = if seen_before.is_empty() {
        None
    } else {
        state.resume.as_ref().map(btree_to_cursor).or(below.clone())
    };
    let mut resuming = !seen_before.is_empty() && state.resume.is_some();
    let mut previous_page: Option<Vec<String>> = None;
    let mut budget_pages =
        WORKS_PAGE_LIMIT.saturating_sub(if seen_before.is_empty() { 0 } else { pages });

    if !seen_before.is_empty() && cursor.is_none() {
        state.complete = true;
        state.resume = None;
        return Ok(finish!(None));
    }

    while budget_pages > 0 {
        budget_pages -= 1;
        let page_res = source
            .fetch(platform, account_id, operation, cursor.as_ref())
            .await;
        let page = match page_res {
            Ok(p) => p,
            Err(err) => {
                if cursor.is_none() && pages == 0 {
                    return Err(err);
                }
                if resuming && refused_cursor(&err) {
                    resuming = false;
                    state.resume = None;
                    match below {
                        Some(ref b) if cursor.as_ref() != Some(b) => {
                            cursor = Some(b.clone());
                            continue;
                        }
                        _ => {
                            state.complete = true;
                            return Ok(finish!(None));
                        }
                    }
                }
                if refused_cursor(&err) {
                    state.complete = true;
                    state.resume = None;
                    return Ok(finish!(None));
                }
                state.resume = cursor.as_ref().map(cursor_to_btree);
                return Ok(finish!(Some(err.to_string())));
            }
        };

        pages += 1;
        resuming = false;
        if author_name.is_none() {
            author_name = page.author_name;
        }
        if author_avatar_url.is_none() {
            author_avatar_url = page.author_avatar_url;
        }
        let ids: Vec<String> = page.works.iter().map(|w| w.id.clone()).collect();
        for w in page.works {
            if taken.insert(w.id.clone()) {
                works.push(w);
            }
        }
        remember_ids(&mut state, &ids);

        if seen_before.is_empty() && pages == 1 && ids.is_empty() {
            state.retry_after = Some(now + Duration::seconds(RETRY_AFTER_COOLDOWN_SECS));
            return Ok(finish!(None));
        }

        let next = page.next_cursor;
        if next.is_none()
            || next == cursor
            || previous_page.as_ref() == Some(&ids)
            || state.seen.len() >= keep
        {
            state.complete = true;
            state.resume = None;
            return Ok(finish!(None));
        }
        previous_page = Some(ids);
        cursor = next;
    }

    state.resume = cursor.as_ref().map(cursor_to_btree);
    Ok(finish!(None))
}

pub async fn fetch_youtube_works_with_shorts_and_rss(
    gateway: &dyn DataGateway,
    channel_id: &str,
    videos_state: WorksListState,
    shorts_state: WorksListState,
    keep: usize,
    now: DateTime<Utc>,
    rss_base_url: Option<&str>,
) -> Result<YouTubeWorksBundleResult, GatewayError> {
    fetch_youtube_works_bundle_impl(
        PageSource::Gateway(gateway),
        channel_id,
        videos_state,
        shorts_state,
        keep,
        now,
        rss_base_url,
    )
    .await
}

pub async fn fetch_youtube_works_with_shorts_and_rss_via_router(
    router: &GatewayRouter,
    channel_id: &str,
    videos_state: WorksListState,
    shorts_state: WorksListState,
    keep: usize,
    now: DateTime<Utc>,
    rss_base_url: Option<&str>,
) -> Result<YouTubeWorksBundleResult, GatewayError> {
    fetch_youtube_works_bundle_impl(
        PageSource::Router(router),
        channel_id,
        videos_state,
        shorts_state,
        keep,
        now,
        rss_base_url,
    )
    .await
}

async fn fetch_youtube_works_bundle_impl(
    source: PageSource<'_>,
    channel_id: &str,
    videos_state: WorksListState,
    mut shorts_state: WorksListState,
    keep: usize,
    now: DateTime<Utc>,
    rss_base_url: Option<&str>,
) -> Result<YouTubeWorksBundleResult, GatewayError> {
    let videos_res = fetch_works_list_impl(
        match source {
            PageSource::Gateway(gw) => PageSource::Gateway(gw),
            PageSource::Router(r) => PageSource::Router(r),
        },
        Platform::YouTube,
        channel_id,
        WorksOperation::Videos,
        videos_state,
        keep,
        now,
    )
    .await?;

    let mut total_pages = videos_res.pages;
    let mut stopped = videos_res.stopped;
    let mut author_name = videos_res.author_name;
    let mut author_avatar_url = videos_res.author_avatar_url;

    let shorts_works = if shorts_state
        .retry_after
        .is_some_and(|retry_at| now < retry_at)
    {
        Vec::new()
    } else {
        match fetch_works_list_impl(
            source,
            Platform::YouTube,
            channel_id,
            WorksOperation::Shorts,
            shorts_state.clone(),
            keep,
            now,
        )
        .await
        {
            Ok(sr) => {
                total_pages += sr.pages;
                if stopped.is_none() {
                    stopped = sr.stopped;
                }
                if author_name.is_none() {
                    author_name = sr.author_name;
                }
                if author_avatar_url.is_none() {
                    author_avatar_url = sr.author_avatar_url;
                }
                shorts_state = sr.state;
                sr.works
            }
            Err(_) => {
                shorts_state.retry_after = Some(now + Duration::seconds(RETRY_AFTER_COOLDOWN_SECS));
                Vec::new()
            }
        }
    };

    let rss_works =
        YouTubeRss::fetch_works_from_base(rss_base_url.unwrap_or(YOUTUBE_RSS_BASE_URL), channel_id)
            .await
            .unwrap_or_default();

    let merged = merge_youtube_works(videos_res.works, shorts_works, rss_works);

    Ok(YouTubeWorksBundleResult {
        works: merged,
        videos_state: videos_res.state,
        shorts_state,
        author_name,
        author_avatar_url,
        pages: total_pages,
        stopped,
    })
}
