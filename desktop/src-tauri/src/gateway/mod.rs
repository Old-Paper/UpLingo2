pub mod budget;
pub mod cdn;
pub mod lookup;
pub mod monid;
pub mod paging;
pub mod parser;
pub mod tikhub;
pub mod youtube_rss;

use crate::credentials::{CredentialError, CredentialStore, DataSourcePreference};
use crate::state::FollowerWork;
use budget::BudgetLedger;
use chrono::{DateTime, Utc};
use monid::MonidGateway;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fmt;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;
use thiserror::Error;
use tikhub::TikHubGateway;

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Platform {
    Bilibili,
    Xiaohongshu,
    Douyin,
    WeChatChannels,
    YouTube,
    TikTok,
    X,
    Instagram,
}

impl Platform {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Bilibili => "B站",
            Self::Xiaohongshu => "小红书",
            Self::Douyin => "抖音",
            Self::WeChatChannels => "视频号",
            Self::YouTube => "YouTube",
            Self::TikTok => "TikTok",
            Self::X => "X",
            Self::Instagram => "Instagram",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        let trimmed = raw.trim();
        match trimmed {
            "B站" | "b站" => Some(Self::Bilibili),
            "小红书" => Some(Self::Xiaohongshu),
            "抖音" => Some(Self::Douyin),
            "视频号" => Some(Self::WeChatChannels),
            "YouTube" => Some(Self::YouTube),
            "TikTok" => Some(Self::TikTok),
            "X" => Some(Self::X),
            "Instagram" => Some(Self::Instagram),
            _ => match trimmed.to_ascii_lowercase().as_str() {
                "bilibili" => Some(Self::Bilibili),
                "xiaohongshu" | "xhs" => Some(Self::Xiaohongshu),
                "douyin" => Some(Self::Douyin),
                "wechatchannels" | "wechat_channels" | "wechat" => Some(Self::WeChatChannels),
                "youtube" => Some(Self::YouTube),
                "tiktok" => Some(Self::TikTok),
                "x" | "twitter" => Some(Self::X),
                "instagram" | "ig" => Some(Self::Instagram),
                _ => None,
            },
        }
    }

    pub fn is_api_supported(self) -> bool {
        matches!(
            self,
            Self::Bilibili
                | Self::Xiaohongshu
                | Self::Douyin
                | Self::WeChatChannels
                | Self::YouTube
                | Self::TikTok
        )
    }
}

impl fmt::Display for Platform {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GatewaySource {
    Monid,
    TikHub,
}

impl GatewaySource {
    pub fn display_name(self) -> &'static str {
        match self {
            Self::Monid => "Monid",
            Self::TikHub => "TikHub",
        }
    }
}

impl fmt::Display for GatewaySource {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.display_name())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayCandidate {
    pub id: String,
    pub name: String,
    pub handle: String,
    pub avatar_url: Option<String>,
    pub followers: Option<i64>,
    pub profile_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayProfile {
    pub account_id: String,
    pub name: Option<String>,
    pub handle: Option<String>,
    pub avatar_url: Option<String>,
    pub followers: Option<i64>,
    pub followers_hidden: bool,
    pub source: GatewaySource,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WorksOperation {
    Videos,
    Shorts,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct WorksCursor(pub BTreeMap<String, String>);

impl WorksCursor {
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayWork {
    pub id: String,
    pub title: String,
    pub url: Option<String>,
    pub published_at: Option<DateTime<Utc>>,
    pub views: Option<i64>,
    pub likes: Option<i64>,
    pub comments: Option<i64>,
    pub shares: Option<i64>,
    pub collects: Option<i64>,
    pub cover_url: Option<String>,
}

impl GatewayWork {
    pub fn into_follower_work(self) -> FollowerWork {
        FollowerWork {
            id: self.id,
            title: self.title,
            url: self.url,
            published_at: self.published_at,
            views: self.views,
            likes: self.likes,
            comments: self.comments,
            shares: self.shares,
            collects: self.collects,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorksPage {
    pub works: Vec<GatewayWork>,
    pub next_cursor: Option<WorksCursor>,
    pub author_name: Option<String>,
    pub author_avatar_url: Option<String>,
    pub source: GatewaySource,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkDetailMetrics {
    pub views: Option<i64>,
    pub likes: Option<i64>,
    pub comments: Option<i64>,
    pub shares: Option<i64>,
    pub collects: Option<i64>,
    pub coins: Option<i64>,
    pub danmaku: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayWorkDetail {
    pub platform: Platform,
    pub source_url: String,
    pub title: String,
    pub author: Option<String>,
    pub author_id: Option<String>,
    pub author_handle: Option<String>,
    pub author_avatar_url: Option<String>,
    pub description: Option<String>,
    pub published_at: Option<DateTime<Utc>>,
    pub cover_url: Option<String>,
    pub no_watermark_video_url: Option<String>,
    pub video_stream_urls: Vec<String>,
    pub metrics: WorkDetailMetrics,
    pub source: GatewaySource,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectivityStatus {
    pub source: GatewaySource,
    pub ok: bool,
    pub balance_usd: Option<f64>,
    pub held_usd: Option<f64>,
    pub free_credit_usd: Option<f64>,
    pub currency: String,
    pub account_label: Option<String>,
    pub topup_url: Option<String>,
    pub monthly_quota_used: Option<u32>,
    pub monthly_quota_limit: Option<u32>,
    pub summary: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Error)]
#[serde(tag = "code", content = "detail", rename_all = "camelCase")]
pub enum GatewayError {
    #[error("请先在服务设置中配置 {0} API 密钥。")]
    NotConfigured(GatewaySource),
    #[error("{gateway} 连接失败（请求未发出）：{detail}")]
    PreSendConnectError {
        #[serde(rename = "source")]
        gateway: GatewaySource,
        detail: String,
    },
    #[error("{gateway} 达到调用频率或并发限制，请稍后再试。")]
    RateLimited {
        #[serde(rename = "source")]
        gateway: GatewaySource,
        detail: String,
    },
    #[error("{gateway} 账户余额不足。")]
    InsufficientBalance {
        #[serde(rename = "source")]
        gateway: GatewaySource,
        detail: String,
    },
    #[error("本月 50 美元预算已用完，未发送请求。")]
    QuotaExhausted {
        #[serde(rename = "source")]
        gateway: GatewaySource,
        detail: String,
    },
    #[error("{gateway} 密钥无效或已过期，请在服务设置中更换。")]
    AuthFailed {
        #[serde(rename = "source")]
        gateway: GatewaySource,
        detail: String,
    },
    #[error("{gateway} 不支持该接口路径：{endpoint}")]
    EndpointNotFound {
        #[serde(rename = "source")]
        gateway: GatewaySource,
        endpoint: String,
    },
    #[error("{gateway} 网关暂时不可用（HTTP {status}）：{detail}")]
    GatewayServerBeforeRun {
        #[serde(rename = "source")]
        gateway: GatewaySource,
        status: u16,
        detail: String,
    },
    #[error("{gateway} 非幂等任务执行超时，为避免重复扣费已停止重试与自动切换：{detail}")]
    RunTimeoutNoRetry {
        #[serde(rename = "source")]
        gateway: GatewaySource,
        run_id: Option<String>,
        detail: String,
    },
    #[error("{gateway} 任务执行失败（{status}）：{detail}")]
    RunTerminalFailure {
        #[serde(rename = "source")]
        gateway: GatewaySource,
        status: String,
        run_id: Option<String>,
        cost_usd: Option<f64>,
        detail: String,
    },
    #[error("{gateway} 上游平台返回错误（HTTP {status}）：{detail}")]
    UpstreamHttpError {
        #[serde(rename = "source")]
        gateway: GatewaySource,
        status: u16,
        cost_usd: Option<f64>,
        detail: String,
    },
    #[error("未找到内容或账号：{detail}")]
    NotFound {
        #[serde(rename = "source")]
        gateway: GatewaySource,
        detail: String,
    },
    #[error("输入无效：{detail}")]
    InvalidInput { detail: String },
    #[error("视频号公开主页隐藏粉丝数，请点「扫码采粉丝…」用浏览器助手采集或手动录入；作品列表仍自动更新。")]
    WeChatFollowersHidden,
    #[error("平台「{0}」暂不支持通过数据网关直接采集。")]
    UnsupportedPlatform(Platform),
    #[error("{gateway} 返回格式异常：{detail}")]
    MalformedResponse {
        #[serde(rename = "source")]
        gateway: GatewaySource,
        detail: String,
    },
    #[error("{gateway} HTTP {status}：{detail}")]
    HttpStatus {
        #[serde(rename = "source")]
        gateway: GatewaySource,
        status: u16,
        detail: String,
    },
    #[error("无法连接 {gateway}：{detail}")]
    Network {
        #[serde(rename = "source")]
        gateway: GatewaySource,
        detail: String,
    },
    #[error("{0}")]
    Message(String),
}

impl GatewayError {
    /// Returns `true` when an error occurred after dispatching a non-idempotent request (such as
    /// `POST /v1/run`) where retrying or falling back to a backup gateway could cause double billing.
    pub fn is_ambiguous_charge(&self) -> bool {
        matches!(self, Self::RunTimeoutNoRetry { .. })
    }

    /// Returns `true` only when switching to a backup gateway in `Auto` mode is safe (zero risk of
    /// duplicate billing and not a domain-level result like `NotFound` / `InvalidInput`).
    pub fn is_safe_to_fallback(&self) -> bool {
        if self.is_ambiguous_charge() {
            return false;
        }
        match self {
            Self::NotConfigured(_)
            | Self::PreSendConnectError { .. }
            | Self::RateLimited { .. }
            | Self::InsufficientBalance { .. }
            | Self::QuotaExhausted { .. }
            | Self::AuthFailed { .. }
            | Self::EndpointNotFound { .. }
            | Self::GatewayServerBeforeRun { .. }
            | Self::Network { .. } => true,
            Self::HttpStatus { status, .. } => {
                matches!(*status, 401 | 402 | 403 | 404 | 429 | 500..=599)
            }
            Self::RunTerminalFailure {
                status, cost_usd, ..
            } => {
                let zero_cost = cost_usd.is_some_and(|cost| cost.is_finite() && cost <= 0.0);
                zero_cost && matches!(status.as_str(), "FAILED" | "TIMED_OUT")
            }
            Self::UpstreamHttpError {
                status, cost_usd, ..
            } => {
                let zero_cost = cost_usd.is_some_and(|cost| cost.is_finite() && cost <= 0.0);
                zero_cost && (*status == 408 || (500..=599).contains(status))
            }
            Self::RunTimeoutNoRetry { .. }
            | Self::NotFound { .. }
            | Self::InvalidInput { .. }
            | Self::WeChatFollowersHidden
            | Self::UnsupportedPlatform(_)
            | Self::MalformedResponse { .. }
            | Self::Message(_) => false,
        }
    }

    pub fn http_status_code(&self) -> Option<u16> {
        match self {
            Self::HttpStatus { status, .. }
            | Self::UpstreamHttpError { status, .. }
            | Self::GatewayServerBeforeRun { status, .. } => Some(*status),
            Self::RateLimited { .. } => Some(429),
            Self::InsufficientBalance { .. } => Some(402),
            Self::AuthFailed { .. } => Some(401),
            Self::EndpointNotFound { .. } => Some(404),
            _ => None,
        }
    }
}

pub trait DataGateway: Send + Sync {
    fn source(&self) -> GatewaySource;

    fn search_users<'a>(
        &'a self,
        platform: Platform,
        keyword: &'a str,
        cursor: Option<&'a WorksCursor>,
    ) -> BoxFuture<'a, Result<Vec<GatewayCandidate>, GatewayError>>;

    fn resolve_account<'a>(
        &'a self,
        platform: Platform,
        input: &'a str,
    ) -> BoxFuture<'a, Result<Vec<GatewayCandidate>, GatewayError>>;

    fn fetch_account_profile<'a>(
        &'a self,
        platform: Platform,
        account_id: &'a str,
        include_avatar_backfill: bool,
    ) -> BoxFuture<'a, Result<GatewayProfile, GatewayError>>;

    fn fetch_account_works<'a>(
        &'a self,
        platform: Platform,
        account_id: &'a str,
        operation: WorksOperation,
        cursor: Option<&'a WorksCursor>,
    ) -> BoxFuture<'a, Result<WorksPage, GatewayError>>;

    fn fetch_work_detail<'a>(
        &'a self,
        platform: Platform,
        share_url_or_id: &'a str,
    ) -> BoxFuture<'a, Result<GatewayWorkDetail, GatewayError>>;

    fn check_connectivity_and_balance<'a>(
        &'a self,
    ) -> BoxFuture<'a, Result<ConnectivityStatus, GatewayError>>;
}

type GatewayRoutePlan = (Arc<dyn DataGateway>, Option<Arc<dyn DataGateway>>);

pub struct GatewayRouter {
    preference: DataSourcePreference,
    credential_store: Option<Arc<CredentialStore>>,
    budget_ledger: Option<Arc<BudgetLedger>>,
    monid_override: Option<Arc<dyn DataGateway>>,
    tikhub_override: Option<Arc<dyn DataGateway>>,
    monid_base_url: Option<String>,
    tikhub_base_url: Option<String>,
    youtube_rss_base_url: Option<String>,
}

impl fmt::Debug for GatewayRouter {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("GatewayRouter")
            .field("preference", &self.preference)
            .field("has_credential_store", &self.credential_store.is_some())
            .field("has_budget_ledger", &self.budget_ledger.is_some())
            .field("has_monid_override", &self.monid_override.is_some())
            .field("has_tikhub_override", &self.tikhub_override.is_some())
            .finish()
    }
}

macro_rules! route_rpc {
    ($self:expr, |$gw:ident| $call:expr) => {{
        let (primary, backup) = $self.route_plan()?;
        match {
            let $gw = primary.as_ref();
            $call.await
        } {
            Ok(val) => Ok(val),
            Err(err) => {
                if !err.is_ambiguous_charge() && err.is_safe_to_fallback() {
                    if let Some(backup_gw) = backup {
                        let $gw = backup_gw.as_ref();
                        return $call.await;
                    }
                }
                Err(err)
            }
        }
    }};
}

impl GatewayRouter {
    pub fn new(
        preference: DataSourcePreference,
        monid: Option<Arc<dyn DataGateway>>,
        tikhub: Option<Arc<dyn DataGateway>>,
    ) -> Self {
        Self {
            preference,
            credential_store: None,
            budget_ledger: None,
            monid_override: monid,
            tikhub_override: tikhub,
            monid_base_url: None,
            tikhub_base_url: None,
            youtube_rss_base_url: None,
        }
    }

    pub fn from_credential_store(
        store: Arc<CredentialStore>,
        budget_root: Option<PathBuf>,
    ) -> Self {
        let preference = store.resolve_data_source_preference();
        Self {
            preference,
            credential_store: Some(store),
            budget_ledger: budget_root.map(|root| Arc::new(BudgetLedger::new(root))),
            monid_override: None,
            tikhub_override: None,
            monid_base_url: None,
            tikhub_base_url: None,
            youtube_rss_base_url: None,
        }
    }

    pub fn with_base_urls(
        mut self,
        monid_base_url: Option<String>,
        tikhub_base_url: Option<String>,
    ) -> Self {
        self.monid_base_url = monid_base_url;
        self.tikhub_base_url = tikhub_base_url;
        self
    }

    #[doc(hidden)]
    pub fn with_youtube_rss_base_url(mut self, youtube_rss_base_url: Option<String>) -> Self {
        self.youtube_rss_base_url = youtube_rss_base_url;
        self
    }

    pub fn youtube_rss_base_url(&self) -> Option<&str> {
        self.youtube_rss_base_url.as_deref()
    }

    pub fn is_golden_probe_allowed(&self) -> bool {
        let has_gateway = self.monid_override.is_some()
            || self.tikhub_override.is_some()
            || self.route_plan().is_ok();
        if !has_gateway {
            return false;
        }
        if let Some(ref ledger) = self.budget_ledger {
            let allow_monid_bypass = self.preference() != DataSourcePreference::TikHub
                && (self.monid_override.is_some()
                    || matches!(self.resolve_monid_gateway(), Ok(Some(_))));
            if !allow_monid_bypass {
                match ledger.monthly_usage(chrono::Local::now()) {
                    Ok((used, limit))
                        if limit > 0 && used.saturating_mul(10) >= limit.saturating_mul(9) =>
                    {
                        return false;
                    }
                    Err(_) => return false,
                    _ => {}
                }
            }
        }
        true
    }

    pub fn preference(&self) -> DataSourcePreference {
        self.credential_store
            .as_ref()
            .map(|s| s.resolve_data_source_preference())
            .unwrap_or(self.preference)
    }

    fn resolve_monid_gateway(&self) -> Result<Option<Arc<dyn DataGateway>>, GatewayError> {
        if let Some(ref gw) = self.monid_override {
            return Ok(Some(Arc::clone(gw)));
        }
        let Some(ref store) = self.credential_store else {
            return Ok(None);
        };
        match store.resolve_monid_key() {
            Ok(key) => {
                let gw = match &self.monid_base_url {
                    Some(url) => MonidGateway::with_base_url(key, url.clone())?,
                    None => MonidGateway::new(key)?,
                };
                Ok(Some(Arc::new(gw)))
            }
            Err(CredentialError::MissingKey(_)) => Ok(None),
            Err(err) => Err(GatewayError::AuthFailed {
                gateway: GatewaySource::Monid,
                detail: err.to_string(),
            }),
        }
    }

    fn resolve_tikhub_gateway(&self) -> Result<Option<Arc<dyn DataGateway>>, GatewayError> {
        if let Some(ref gw) = self.tikhub_override {
            return Ok(Some(Arc::clone(gw)));
        }
        let Some(ref store) = self.credential_store else {
            return Ok(None);
        };
        match store.resolve_tikhub_key() {
            Ok(key) => {
                let gw = match &self.tikhub_base_url {
                    Some(url) => {
                        TikHubGateway::with_base_url(key, url.clone(), self.budget_ledger.clone())?
                    }
                    None => TikHubGateway::new(key, self.budget_ledger.clone())?,
                };
                Ok(Some(Arc::new(gw)))
            }
            Err(CredentialError::MissingKey(_)) => Ok(None),
            Err(err) => Err(GatewayError::AuthFailed {
                gateway: GatewaySource::TikHub,
                detail: err.to_string(),
            }),
        }
    }

    fn route_plan(&self) -> Result<GatewayRoutePlan, GatewayError> {
        let pref = self.preference();
        match pref {
            DataSourcePreference::Monid => {
                let monid = self
                    .resolve_monid_gateway()?
                    .ok_or(GatewayError::NotConfigured(GatewaySource::Monid))?;
                Ok((monid, None))
            }
            DataSourcePreference::TikHub => {
                let tikhub = self
                    .resolve_tikhub_gateway()?
                    .ok_or(GatewayError::NotConfigured(GatewaySource::TikHub))?;
                Ok((tikhub, None))
            }
            DataSourcePreference::Auto => {
                let monid_res = self.resolve_monid_gateway();
                let tikhub_res = self.resolve_tikhub_gateway();
                match (monid_res, tikhub_res) {
                    (Ok(Some(m)), Ok(Some(t))) => Ok((m, Some(t))),
                    (Ok(Some(m)), Ok(None)) => Ok((m, None)),
                    (Ok(None), Ok(Some(t))) => Ok((t, None)),
                    (Ok(None), Ok(None)) => Err(GatewayError::NotConfigured(GatewaySource::Monid)),
                    (Err(e), Ok(Some(t))) if e.is_safe_to_fallback() => Ok((t, None)),
                    (Ok(Some(m)), Err(_)) => Ok((m, None)),
                    (Err(e), _) => Err(e),
                    (Ok(None), Err(e)) => Err(e),
                }
            }
        }
    }

    pub async fn search_users(
        &self,
        platform: Platform,
        keyword: &str,
        cursor: Option<&WorksCursor>,
    ) -> Result<Vec<GatewayCandidate>, GatewayError> {
        route_rpc!(self, |gw| gw.search_users(platform, keyword, cursor))
    }

    pub async fn resolve_account(
        &self,
        platform: Platform,
        input: &str,
    ) -> Result<Vec<GatewayCandidate>, GatewayError> {
        route_rpc!(self, |gw| gw.resolve_account(platform, input))
    }

    pub async fn fetch_account_profile(
        &self,
        platform: Platform,
        account_id: &str,
        include_avatar_backfill: bool,
    ) -> Result<GatewayProfile, GatewayError> {
        route_rpc!(self, |gw| gw.fetch_account_profile(
            platform,
            account_id,
            include_avatar_backfill
        ))
    }

    pub async fn fetch_account_works(
        &self,
        platform: Platform,
        account_id: &str,
        operation: WorksOperation,
        cursor: Option<&WorksCursor>,
    ) -> Result<WorksPage, GatewayError> {
        route_rpc!(self, |gw| gw.fetch_account_works(
            platform, account_id, operation, cursor
        ))
    }

    pub async fn fetch_work_detail(
        &self,
        platform: Platform,
        share_url_or_id: &str,
    ) -> Result<GatewayWorkDetail, GatewayError> {
        route_rpc!(self, |gw| gw.fetch_work_detail(platform, share_url_or_id))
    }

    pub async fn check_connectivity_and_balance(&self) -> Result<ConnectivityStatus, GatewayError> {
        route_rpc!(self, |gw| gw.check_connectivity_and_balance())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unknown_terminal_failure_cost_is_not_safe_to_fallback() {
        let error = GatewayError::RunTerminalFailure {
            gateway: GatewaySource::Monid,
            status: "FAILED".into(),
            run_id: Some("run-1".into()),
            cost_usd: None,
            detail: "unknown".into(),
        };
        assert!(!error.is_safe_to_fallback());
    }

    #[test]
    fn unknown_upstream_http_cost_is_not_safe_to_fallback() {
        let error = GatewayError::UpstreamHttpError {
            gateway: GatewaySource::Monid,
            status: 502,
            cost_usd: None,
            detail: "unknown".into(),
        };
        assert!(!error.is_safe_to_fallback());
    }

    #[test]
    fn only_finite_non_positive_cost_is_safe_to_fallback() {
        let make_error = |cost_usd| GatewayError::UpstreamHttpError {
            gateway: GatewaySource::Monid,
            status: 502,
            cost_usd,
            detail: "test".into(),
        };
        assert!(make_error(Some(0.0)).is_safe_to_fallback());
        assert!(make_error(Some(-0.1)).is_safe_to_fallback());
        assert!(!make_error(Some(f64::NAN)).is_safe_to_fallback());
        assert!(!make_error(Some(0.1)).is_safe_to_fallback());
    }

    #[test]
    fn is_golden_probe_allowed_enforces_gateway_and_budget_guardrail() {
        use crate::credentials::CredentialStore;
        use std::sync::Arc;
        let dir = tempfile::tempdir().unwrap();
        let cred_store = Arc::new(CredentialStore::with_env(
            dir.path().to_path_buf(),
            true,
            false,
            std::collections::BTreeMap::from([(
                "TIKHUB_API_KEY".to_string(),
                "tikhub_test_key_0001".to_string(),
            )]),
        ));
        let budget_dir = dir.path().join("budget");
        std::fs::create_dir_all(&budget_dir).unwrap();
        let month_key = chrono::Local::now().format("%Y-%m").to_string();
        let month_file = budget_dir.join(format!("{month_key}.json"));

        std::fs::write(&month_file, b"1000").unwrap();
        let router_ok = GatewayRouter::from_credential_store(
            Arc::clone(&cred_store),
            Some(budget_dir.clone()),
        );
        assert!(router_ok.is_golden_probe_allowed());

        // >= 90% (4500/5000) without Monid configured blocks automatic golden probing
        std::fs::write(&month_file, b"4500").unwrap();
        assert!(!router_ok.is_golden_probe_allowed());

        // With Monid ALSO configured, explicit TikHub preference still enforces < 90% TikHub guardrail,
        // whereas Auto falls back to Monid.
        let cred_tikhub_store = CredentialStore::with_env(
            dir.path().to_path_buf(),
            true,
            false,
            std::collections::BTreeMap::from([
                ("MONID_API_KEY".to_string(), "monid_test_key_0001".to_string()),
                ("TIKHUB_API_KEY".to_string(), "tikhub_test_key_0001".to_string()),
            ]),
        );
        cred_tikhub_store
            .save_integration_credentials(crate::credentials::SaveCredentialsInput {
                data_source: Some(DataSourcePreference::TikHub),
                prefer_local_file: Some(true),
                ..Default::default()
            })
            .unwrap();
        let router_tikhub_locked = GatewayRouter::from_credential_store(
            Arc::new(cred_tikhub_store),
            Some(budget_dir.clone()),
        );
        assert!(!router_tikhub_locked.is_golden_probe_allowed());

        let dir_auto = tempfile::tempdir().unwrap();
        let cred_auto = Arc::new(CredentialStore::with_env(
            dir_auto.path().to_path_buf(),
            true,
            false,
            std::collections::BTreeMap::from([
                ("MONID_API_KEY".to_string(), "monid_test_key_0001".to_string()),
                ("TIKHUB_API_KEY".to_string(), "tikhub_test_key_0001".to_string()),
            ]),
        ));
        let router_auto = GatewayRouter::from_credential_store(cred_auto, Some(budget_dir));
        assert!(router_auto.is_golden_probe_allowed());

        // Empty router with no gateways also disallows probing
        let router_empty = GatewayRouter::new(DataSourcePreference::Auto, None, None);
        assert!(!router_empty.is_golden_probe_allowed());
    }
}
