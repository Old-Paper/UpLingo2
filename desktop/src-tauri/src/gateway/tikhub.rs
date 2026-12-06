use super::budget::{BudgetLedger, MONTHLY_REQUEST_LIMIT};
use super::lookup::{
    effective_timeout, extract_envelope_fields, fetch_profile_via_invoker,
    fetch_work_detail_via_invoker, resolve_account_via_invoker, search_users_via_invoker,
    EndpointInvoker, EndpointMethod, EndpointRequest, EndpointResponse, TIMEOUT_FOLLOWER_REQUEST,
    TIMEOUT_WORKS_REQUEST,
};
use super::parser::{
    extract_author_avatar, extract_author_name, has_tikhub_inner_error, non_bool_f64, non_bool_i64,
    parse_next_works_cursor, parse_works, preserve_large_json_integers, redact_sensitive, text,
};
use super::{
    BoxFuture, ConnectivityStatus, DataGateway, GatewayCandidate, GatewayError, GatewayProfile,
    GatewaySource, GatewayWorkDetail, Platform, WorksCursor, WorksOperation, WorksPage,
};
use crate::credentials::{normalize_key, SecretString};
use chrono::{Local, Utc};
use reqwest::redirect::Policy;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fmt;
use std::sync::Arc;
use url::Url;

pub const DEFAULT_TIKHUB_BASE_URL: &str = "https://api.tikhub.io";

pub struct TikHubGateway {
    api_key: SecretString,
    base_url: Url,
    client: reqwest::Client,
    budget_ledger: Option<Arc<BudgetLedger>>,
}

impl fmt::Debug for TikHubGateway {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("TikHubGateway")
            .field("base_url", &self.base_url.as_str())
            .field("api_key", &self.api_key)
            .field("has_budget_ledger", &self.budget_ledger.is_some())
            .finish()
    }
}

impl TikHubGateway {
    pub fn new(
        api_key: SecretString,
        budget_ledger: Option<Arc<BudgetLedger>>,
    ) -> Result<Self, GatewayError> {
        Self::with_base_url(api_key, DEFAULT_TIKHUB_BASE_URL, budget_ledger)
    }

    pub fn with_base_url(
        api_key: SecretString,
        base_url: impl AsRef<str>,
        budget_ledger: Option<Arc<BudgetLedger>>,
    ) -> Result<Self, GatewayError> {
        let normalized =
            normalize_key(api_key.expose_secret()).ok_or_else(|| GatewayError::AuthFailed {
                gateway: GatewaySource::TikHub,
                detail: "invalid TikHub API key format".to_string(),
            })?;
        let parsed_base =
            Url::parse(base_url.as_ref().trim()).map_err(|err| GatewayError::InvalidInput {
                detail: format!("invalid TikHub base URL: {err}"),
            })?;
        let client = reqwest::Client::builder()
            .redirect(Policy::none())
            .build()
            .map_err(|err| GatewayError::Network {
                gateway: GatewaySource::TikHub,
                detail: err.to_string(),
            })?;
        Ok(Self {
            api_key: normalized,
            base_url: parsed_base,
            client,
            budget_ledger,
        })
    }

    pub fn budget_ledger(&self) -> Option<&BudgetLedger> {
        self.budget_ledger.as_deref()
    }

    fn build_url(&self, path: &str, query: &[(String, String)]) -> Result<Url, GatewayError> {
        let mut url = self
            .base_url
            .join(path.trim_start_matches('/'))
            .map_err(|err| GatewayError::InvalidInput {
                detail: format!("invalid TikHub endpoint path: {err}"),
            })?;
        if !query.is_empty() {
            let mut pairs = url.query_pairs_mut();
            for (k, v) in query {
                pairs.append_pair(k, v);
            }
        }
        Ok(url)
    }

    async fn send_raw(&self, req: EndpointRequest<'_>) -> Result<EndpointResponse, GatewayError> {
        if let Some(ref ledger) = self.budget_ledger {
            ledger.reserve(req.path, Local::now())?;
        }

        let url = self.build_url(req.path, &req.query)?;
        let mut builder = match req.method {
            EndpointMethod::Get => self.client.get(url),
            EndpointMethod::Post => self.client.post(url),
        };

        builder = builder
            .timeout(req.timeout)
            .bearer_auth(self.api_key.expose_secret());

        if let Some(body) = req.body {
            builder = builder
                .header(reqwest::header::CONTENT_TYPE, "application/json")
                .json(&body);
        }

        let resp = builder.send().await.map_err(|err| {
            if err.is_connect() {
                GatewayError::PreSendConnectError {
                    gateway: GatewaySource::TikHub,
                    detail: "connection refused or unreachable".to_string(),
                }
            } else if err.is_timeout() {
                GatewayError::HttpStatus {
                    gateway: GatewaySource::TikHub,
                    status: 408,
                    detail: "平台接口这次响应太慢，没有取到，可以稍后再试。".to_string(),
                }
            } else {
                GatewayError::Network {
                    gateway: GatewaySource::TikHub,
                    detail: "无法连接 TikHub。请检查网络连接。".to_string(),
                }
            }
        })?;

        let secrets = [self.api_key.expose_secret()];
        let status = resp.status().as_u16();
        let bytes = resp.bytes().await.map_err(|err| GatewayError::Network {
            gateway: GatewaySource::TikHub,
            detail: redact_sensitive(&format!("failed reading response body: {err}"), &secrets),
        })?;

        if (300..=399).contains(&status) {
            return Err(GatewayError::HttpStatus {
                gateway: GatewaySource::TikHub,
                status,
                detail: "出于安全考虑，未跟随接口重定向。".to_string(),
            });
        }

        let raw_str = std::str::from_utf8(&bytes).ok();
        let parsed = raw_str.and_then(|s| preserve_large_json_integers(s).ok());

        if !(200..=299).contains(&status) && !req.allow_http_error_body {
            return Err(map_tikhub_http_error(
                status,
                req.path,
                raw_str,
                parsed.as_ref(),
                &secrets,
            ));
        }

        let Some(envelope) = parsed else {
            if !(200..=299).contains(&status) {
                return Err(map_tikhub_http_error(
                    status, req.path, raw_str, None, &secrets,
                ));
            }
            return Err(GatewayError::MalformedResponse {
                gateway: GatewaySource::TikHub,
                detail: "TikHub 没有返回可读取的 JSON 结果。".to_string(),
            });
        };

        let (envelope_code, upstream_code, outer_message, inner_message, request_id, payload) =
            extract_envelope_fields(&envelope, req.is_homepage_resolve);

        Ok(EndpointResponse {
            http_status: status,
            envelope_code,
            upstream_code,
            outer_message,
            inner_message,
            request_id,
            payload,
        })
    }
}

fn readable_tikhub_error_detail(value: &Value) -> Option<String> {
    let object = value.as_object()?;
    for key in [
        "message_zh",
        "message",
        "status_msg",
        "statusMsg",
        "status_message",
    ] {
        if let Some(text) = object
            .get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|text| !text.is_empty())
        {
            return Some(text.to_string());
        }
    }
    for key in ["detail", "error"] {
        if let Some(text) = object
            .get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|text| !text.is_empty())
        {
            return Some(text.to_string());
        }
    }
    for key in ["detail", "error"] {
        if let Some(nested) = object.get(key).and_then(readable_tikhub_error_detail) {
            return Some(nested);
        }
    }
    non_bool_i64(object.get("code")).map(|code| code.to_string())
}

fn find_tikhub_request_id(value: &Value) -> Option<String> {
    let object = value.as_object()?;
    for key in ["request_id", "requestId"] {
        if let Some(id) = object
            .get(key)
            .and_then(|value| value.as_str().map(str::trim))
            .filter(|id| !id.is_empty())
        {
            return Some(id.to_string());
        }
    }
    for key in ["detail", "error"] {
        if let Some(id) = object.get(key).and_then(find_tikhub_request_id) {
            return Some(id);
        }
    }
    None
}

fn map_tikhub_http_error(
    status: u16,
    path: &str,
    raw_body: Option<&str>,
    parsed_body: Option<&Value>,
    secrets: &[&str],
) -> GatewayError {
    let raw_detail = raw_body
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| parsed_body.map(ToString::to_string))
        .unwrap_or_else(|| format!("HTTP {status}"));
    let raw_detail = if status == 400
        && raw_detail
            .to_ascii_lowercase()
            .contains("request failed. please retry")
    {
        let base = "上游抓取节点临时失败（上游建议重试），请稍后单独重试该账号，或点顶部「用登录账号拉取」通过本地浏览器采集";
        parsed_body
            .and_then(find_tikhub_request_id)
            .map(|id| format!("{base}（request_id: {id}）"))
            .unwrap_or_else(|| base.to_string())
    } else {
        parsed_body
            .and_then(readable_tikhub_error_detail)
            .unwrap_or(raw_detail)
    };
    let detail = redact_sensitive(&raw_detail, secrets);

    match status {
        401 | 403 => GatewayError::AuthFailed {
            gateway: GatewaySource::TikHub,
            detail,
        },
        402 => GatewayError::InsufficientBalance {
            gateway: GatewaySource::TikHub,
            detail,
        },
        404 => GatewayError::EndpointNotFound {
            gateway: GatewaySource::TikHub,
            endpoint: path.to_string(),
        },
        429 => GatewayError::RateLimited {
            gateway: GatewaySource::TikHub,
            detail,
        },
        502..=504 => GatewayError::GatewayServerBeforeRun {
            gateway: GatewaySource::TikHub,
            status,
            detail,
        },
        _ => GatewayError::HttpStatus {
            gateway: GatewaySource::TikHub,
            status,
            detail,
        },
    }
}

impl EndpointInvoker for TikHubGateway {
    fn gateway_source(&self) -> GatewaySource {
        GatewaySource::TikHub
    }

    fn secret_terms(&self) -> Vec<String> {
        vec![self.api_key.expose_secret().to_string()]
    }

    fn invoke<'a>(
        &'a self,
        req: EndpointRequest<'a>,
    ) -> BoxFuture<'a, Result<EndpointResponse, GatewayError>> {
        Box::pin(self.send_raw(req))
    }
}

pub(crate) async fn fetch_account_works_via_invoker(
    invoker: &dyn EndpointInvoker,
    platform: Platform,
    account_id: &str,
    operation: WorksOperation,
    cursor: Option<&WorksCursor>,
) -> Result<WorksPage, GatewayError> {
    if !platform.is_api_supported() {
        return Err(GatewayError::UnsupportedPlatform(platform));
    }
    if operation == WorksOperation::Shorts && platform != Platform::YouTube {
        return Err(GatewayError::InvalidInput {
            detail: "仅 YouTube 支持 Shorts 作品列表。".to_string(),
        });
    }
    let clean_id = account_id.trim();
    if clean_id.is_empty() {
        return Err(GatewayError::InvalidInput {
            detail: "账号 ID 不能为空。".to_string(),
        });
    }

    let page: BTreeMap<String, String> = cursor.map(|c| c.0.clone()).unwrap_or_default();
    let timeout = effective_timeout(TIMEOUT_WORKS_REQUEST, Some(platform));

    let (path, method, query, body): (&str, EndpointMethod, Vec<(String, String)>, Option<Value>) =
        match platform {
            Platform::WeChatChannels => {
                let last_buffer = page.get("last_buffer").cloned().unwrap_or_default();
                (
                    "/api/v1/wechat_channels/v2/fetch_user_videos",
                    EndpointMethod::Post,
                    Vec::new(),
                    Some(json!({
                        "username": clean_id,
                        "last_buffer": last_buffer,
                        "raw": false
                    })),
                )
            }
            Platform::TikTok => {
                let mut params = BTreeMap::new();
                let field = if clean_id.starts_with("MS4") {
                    "sec_user_id"
                } else {
                    "unique_id"
                };
                let normalized = clean_id.strip_prefix('@').unwrap_or(clean_id);
                params.insert(field.to_string(), normalized.to_string());
                params.insert("max_cursor".to_string(), "0".to_string());
                params.insert("count".to_string(), "20".to_string());
                for (k, v) in &page {
                    params.insert(k.clone(), v.clone());
                }
                (
                    "/api/v1/tiktok/app/v3/fetch_user_post_videos",
                    EndpointMethod::Get,
                    params.into_iter().collect(),
                    None,
                )
            }
            Platform::Bilibili => {
                let mut params = BTreeMap::new();
                params.insert("uid".to_string(), clean_id.to_string());
                params.insert("pn".to_string(), "1".to_string());
                params.insert("ps".to_string(), "50".to_string());
                params.insert("order".to_string(), "pubdate".to_string());
                for (k, v) in &page {
                    params.insert(k.clone(), v.clone());
                }
                (
                    "/api/v1/bilibili/web/fetch_user_post_videos",
                    EndpointMethod::Get,
                    params.into_iter().collect(),
                    None,
                )
            }
            Platform::Xiaohongshu => {
                let mut params = BTreeMap::new();
                params.insert("user_id".to_string(), clean_id.to_string());
                for (k, v) in &page {
                    params.insert(k.clone(), v.clone());
                }
                (
                    "/api/v1/xiaohongshu/app_v2/get_user_posted_notes",
                    EndpointMethod::Get,
                    params.into_iter().collect(),
                    None,
                )
            }
            Platform::Douyin => {
                let mut params = BTreeMap::new();
                params.insert("sec_user_id".to_string(), clean_id.to_string());
                params.insert("max_cursor".to_string(), "0".to_string());
                params.insert("count".to_string(), "20".to_string());
                params.insert("sort_type".to_string(), "0".to_string());
                params.insert("channel".to_string(), "normal".to_string());
                for (k, v) in &page {
                    params.insert(k.clone(), v.clone());
                }
                (
                    "/api/v1/douyin/app/v3/fetch_user_post_videos",
                    EndpointMethod::Get,
                    params.into_iter().collect(),
                    None,
                )
            }
            Platform::YouTube => {
                let mut params = BTreeMap::new();
                params.insert("channel_id".to_string(), clean_id.to_string());
                if operation != WorksOperation::Shorts {
                    params.insert("need_format".to_string(), "true".to_string());
                }
                for (k, v) in &page {
                    params.insert(k.clone(), v.clone());
                }
                let path = if operation == WorksOperation::Shorts {
                    "/api/v1/youtube/web/get_channel_short_videos"
                } else {
                    "/api/v1/youtube/web_v2/get_channel_videos"
                };
                (
                    path,
                    EndpointMethod::Get,
                    params.into_iter().collect(),
                    None,
                )
            }
            Platform::X | Platform::Instagram => {
                return Err(GatewayError::UnsupportedPlatform(platform));
            }
        };

    let source = invoker.gateway_source();
    let resp = invoker
        .invoke(EndpointRequest {
            path,
            method,
            query,
            body,
            timeout,
            platform: Some(platform),
            allow_http_error_body: false,
            is_homepage_resolve: false,
        })
        .await?;

    if let Some(code) = resp.envelope_code {
        if code != 200 {
            let secrets = invoker.secret_terms();
            let secret_refs: Vec<&str> = secrets.iter().map(String::as_str).collect();
            let raw_detail = resp
                .outer_message
                .or(resp.inner_message)
                .unwrap_or_else(|| format!("gateway code {code}"));
            return Err(GatewayError::HttpStatus {
                gateway: source,
                status: u16::try_from(code).unwrap_or(502),
                detail: redact_sensitive(&raw_detail, &secret_refs),
            });
        }
    }

    let payload = resp
        .payload
        .ok_or_else(|| GatewayError::MalformedResponse {
            gateway: source,
            detail: "missing works payload".to_string(),
        })?;

    if let Some(obj) = payload.as_object() {
        if has_tikhub_inner_error(Some(platform), obj) {
            return Err(GatewayError::MalformedResponse {
                gateway: source,
                detail: format!("{} upstream rejected works request", source.display_name()),
            });
        }
    }

    let works = parse_works(platform, &payload, Utc::now());
    let next_cursor = parse_next_works_cursor(platform, &payload);
    let author_name = extract_author_name(&payload);
    let author_avatar_url = extract_author_avatar(&payload).map(|u| u.to_string());

    Ok(WorksPage {
        works,
        next_cursor,
        author_name,
        author_avatar_url,
        source,
    })
}

impl DataGateway for TikHubGateway {
    fn source(&self) -> GatewaySource {
        GatewaySource::TikHub
    }

    fn search_users<'a>(
        &'a self,
        platform: Platform,
        keyword: &'a str,
        cursor: Option<&'a WorksCursor>,
    ) -> BoxFuture<'a, Result<Vec<GatewayCandidate>, GatewayError>> {
        Box::pin(search_users_via_invoker(self, platform, keyword, cursor))
    }

    fn resolve_account<'a>(
        &'a self,
        platform: Platform,
        input: &'a str,
    ) -> BoxFuture<'a, Result<Vec<GatewayCandidate>, GatewayError>> {
        Box::pin(resolve_account_via_invoker(self, platform, input))
    }

    fn fetch_account_profile<'a>(
        &'a self,
        platform: Platform,
        account_id: &'a str,
        include_avatar_backfill: bool,
    ) -> BoxFuture<'a, Result<GatewayProfile, GatewayError>> {
        Box::pin(fetch_profile_via_invoker(
            self,
            platform,
            account_id,
            include_avatar_backfill,
        ))
    }

    fn fetch_account_works<'a>(
        &'a self,
        platform: Platform,
        account_id: &'a str,
        operation: WorksOperation,
        cursor: Option<&'a WorksCursor>,
    ) -> BoxFuture<'a, Result<WorksPage, GatewayError>> {
        Box::pin(fetch_account_works_via_invoker(
            self, platform, account_id, operation, cursor,
        ))
    }

    fn fetch_work_detail<'a>(
        &'a self,
        platform: Platform,
        share_url_or_id: &'a str,
    ) -> BoxFuture<'a, Result<GatewayWorkDetail, GatewayError>> {
        Box::pin(fetch_work_detail_via_invoker(
            self,
            platform,
            share_url_or_id,
        ))
    }

    fn check_connectivity_and_balance<'a>(
        &'a self,
    ) -> BoxFuture<'a, Result<ConnectivityStatus, GatewayError>> {
        Box::pin(async move {
            let path = "/api/v1/tikhub/user/get_user_info";
            if let Some(ref ledger) = self.budget_ledger {
                ledger.reserve(path, Local::now())?;
            }
            let url = self.build_url(path, &[])?;
            let resp = self
                .client
                .get(url)
                .timeout(TIMEOUT_FOLLOWER_REQUEST)
                .bearer_auth(self.api_key.expose_secret())
                .send()
                .await
                .map_err(|err| {
                    if err.is_connect() {
                        GatewayError::PreSendConnectError {
                            gateway: GatewaySource::TikHub,
                            detail: "无法连接 TikHub".to_string(),
                        }
                    } else if err.is_timeout() {
                        GatewayError::HttpStatus {
                            gateway: GatewaySource::TikHub,
                            status: 408,
                            detail: "TikHub 连接超时".to_string(),
                        }
                    } else {
                        GatewayError::Network {
                            gateway: GatewaySource::TikHub,
                            detail: "无法连接 TikHub".to_string(),
                        }
                    }
                })?;

            let secrets = [self.api_key.expose_secret()];
            let status = resp.status().as_u16();
            if (300..=399).contains(&status) {
                return Err(GatewayError::HttpStatus {
                    gateway: GatewaySource::TikHub,
                    status,
                    detail: "出于安全考虑，未跟随接口重定向。".to_string(),
                });
            }
            let bytes = resp.bytes().await.map_err(|err| GatewayError::Network {
                gateway: GatewaySource::TikHub,
                detail: redact_sensitive(&err.to_string(), &secrets),
            })?;
            let raw_str = std::str::from_utf8(&bytes).ok();
            if !(200..=299).contains(&status) {
                let parsed = raw_str.and_then(|s| serde_json::from_str::<Value>(s).ok());
                return Err(map_tikhub_http_error(
                    status,
                    path,
                    raw_str,
                    parsed.as_ref(),
                    &secrets,
                ));
            }
            let envelope: Value =
                serde_json::from_slice(&bytes).map_err(|_| GatewayError::MalformedResponse {
                    gateway: GatewaySource::TikHub,
                    detail: "TikHub user info JSON parse error".to_string(),
                })?;
            let env_obj = envelope
                .as_object()
                .ok_or_else(|| GatewayError::MalformedResponse {
                    gateway: GatewaySource::TikHub,
                    detail: "TikHub user info not an object".to_string(),
                })?;
            let code = non_bool_i64(env_obj.get("code")).ok_or_else(|| {
                GatewayError::MalformedResponse {
                    gateway: GatewaySource::TikHub,
                    detail: "missing code".to_string(),
                }
            })?;
            if code != 200 {
                if (400..=599).contains(&code) {
                    return Err(map_tikhub_http_error(
                        code as u16,
                        path,
                        raw_str,
                        Some(&envelope),
                        &secrets,
                    ));
                }
                return Err(GatewayError::HttpStatus {
                    gateway: GatewaySource::TikHub,
                    status: 502,
                    detail: format!("TikHub returned code {code}"),
                });
            }

            let inner = env_obj
                .get("data")
                .and_then(|v| v.as_object())
                .unwrap_or(env_obj);
            let user_data = inner
                .get("user_data")
                .or_else(|| env_obj.get("user_data"))
                .and_then(|v| v.as_object());
            let key_data = inner
                .get("api_key_data")
                .or_else(|| env_obj.get("api_key_data"))
                .and_then(|v| v.as_object());
            if user_data.is_none() && key_data.is_none() {
                return Err(GatewayError::MalformedResponse {
                    gateway: GatewaySource::TikHub,
                    detail: "missing user_data and api_key_data".to_string(),
                });
            }
            if user_data
                .and_then(|u| u.get("account_disabled"))
                .and_then(|v| v.as_bool())
                == Some(true)
            {
                return Err(GatewayError::AuthFailed {
                    gateway: GatewaySource::TikHub,
                    detail: "TikHub 账户已被停用。".to_string(),
                });
            }

            let balance = user_data.and_then(|u| non_bool_f64(u.get("balance")));
            let free_credit = user_data.and_then(|u| non_bool_f64(u.get("free_credit")));
            let key_name = key_data
                .and_then(|k| text(k, &["api_key_name", "name"]))
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());

            let (monthly_quota_used, monthly_quota_limit) =
                if let Some(ref ledger) = self.budget_ledger {
                    let (used, limit) = ledger.monthly_usage(Local::now())?;
                    (Some(used), Some(limit))
                } else {
                    (None, Some(MONTHLY_REQUEST_LIMIT))
                };

            let summary = if let Some(b) = balance {
                format!("连接正常 · 余额 ${b:.2}")
            } else if let Some(fc) = free_credit {
                format!("连接正常 · 赠送额度 ${fc:.2}")
            } else {
                "连接正常".to_string()
            };

            Ok(ConnectivityStatus {
                source: GatewaySource::TikHub,
                ok: true,
                balance_usd: balance,
                held_usd: None,
                free_credit_usd: free_credit,
                currency: "USD".to_string(),
                account_label: key_name,
                topup_url: None,
                monthly_quota_used,
                monthly_quota_limit,
                summary,
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::readable_tikhub_error_detail;
    use serde_json::json;

    #[test]
    fn readable_error_detail_prefers_nested_message_over_code() {
        let value = json!({
            "code": 400,
            "detail": {"message": "invalid sec_user_id"}
        });
        assert_eq!(
            readable_tikhub_error_detail(&value).as_deref(),
            Some("invalid sec_user_id")
        );
    }
}
