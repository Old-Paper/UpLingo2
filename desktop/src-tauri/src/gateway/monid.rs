use super::lookup::{
    fetch_profile_via_invoker, fetch_work_detail_via_invoker, resolve_account_via_invoker,
    search_users_via_invoker, EndpointInvoker, EndpointRequest, EndpointResponse,
};
use super::parser::{
    non_bool_f64, non_bool_i64, preserve_large_json_integers, redact_sensitive, text,
};
use super::tikhub::fetch_account_works_via_invoker;
use super::{
    BoxFuture, ConnectivityStatus, DataGateway, GatewayCandidate, GatewayError, GatewayProfile,
    GatewaySource, GatewayWorkDetail, Platform, WorksCursor, WorksOperation, WorksPage,
};
use crate::credentials::{normalize_key, SecretString};
use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use serde_json::{json, Map, Value};
use std::fmt;
use std::time::{Duration, Instant};
use url::Url;

pub const DEFAULT_MONID_BASE_URL: &str = "https://api.monid.ai";
const DEFAULT_RUN_HTTP_TIMEOUT: Duration = Duration::from_secs(45);
const DEFAULT_POLL_DEADLINE: Duration = Duration::from_secs(120);
const DEFAULT_INITIAL_POLL_DELAY: Duration = Duration::from_millis(1000);
const DEFAULT_ZERO_COST_RETRY_DELAY: Duration = Duration::from_millis(1200);
const MAX_POLL_DELAY: Duration = Duration::from_secs(10);
const FREE_GET_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonidRunInput {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub query_params: Option<Map<String, Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path_params: Option<Map<String, Value>>,
}

impl MonidRunInput {
    pub fn is_empty(&self) -> bool {
        self.query_params.as_ref().is_none_or(Map::is_empty)
            && self.body.is_none()
            && self.path_params.as_ref().is_none_or(Map::is_empty)
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonidWhoami {
    #[serde(default)]
    pub authenticated: Option<bool>,
    #[serde(default)]
    pub account_id: Option<String>,
    #[serde(default)]
    pub user_id: Option<String>,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub key_name: Option<String>,
}

#[derive(Debug, Clone)]
pub struct MonidWalletBalance {
    pub balance_usd: f64,
    pub held_usd: Option<f64>,
    pub currency: String,
    pub account_label: Option<String>,
    pub topup_url: Option<String>,
}

#[derive(Debug, Clone)]
pub struct MonidRunOutcome {
    pub run_id: String,
    pub status: String,
    pub provider_http_status: u16,
    pub cost_usd: Option<f64>,
    pub envelope_code: Option<i64>,
    pub upstream_code: Option<i64>,
    pub outer_message: Option<String>,
    pub inner_message: Option<String>,
    /// 上游错误体里的 `request_id`，客服排查用。
    pub request_id: Option<String>,
    pub payload: Value,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MonidMoney {
    value: Option<f64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MonidProviderResponseRaw {
    http_status: Option<u16>,
    data: Option<Box<RawValue>>,
    error: Option<Box<RawValue>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MonidRunEnvelopeRaw {
    run_id: Option<String>,
    status: Option<String>,
    cost: Option<MonidMoney>,
    provider_response: Option<MonidProviderResponseRaw>,
    output: Option<Box<RawValue>>,
    error: Option<Value>,
}

async fn sleep_retry_backoff(attempt: u32, deadline: Option<Instant>) -> bool {
    let backoff = Duration::from_millis(250 * (1u64 << attempt));
    if let Some(dl) = deadline {
        let rem = dl.saturating_duration_since(Instant::now());
        if rem.is_zero() {
            return false;
        }
        tokio::time::sleep(backoff.min(rem)).await;
        !dl.saturating_duration_since(Instant::now()).is_zero()
    } else {
        tokio::time::sleep(backoff).await;
        true
    }
}

pub struct MonidGateway {
    api_key: SecretString,
    base_url: Url,
    client: reqwest::Client,
    run_http_timeout: Option<Duration>,
    poll_deadline: Duration,
    initial_poll_delay: Duration,
    zero_cost_retry_delay: Duration,
}

impl fmt::Debug for MonidGateway {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("MonidGateway")
            .field("base_url", &self.base_url.as_str())
            .field("api_key", &self.api_key)
            .field("poll_deadline", &self.poll_deadline)
            .field("zero_cost_retry_delay", &self.zero_cost_retry_delay)
            .finish()
    }
}

impl MonidGateway {
    pub fn new(api_key: SecretString) -> Result<Self, GatewayError> {
        Self::with_base_url(api_key, DEFAULT_MONID_BASE_URL)
    }

    pub fn with_base_url(
        api_key: SecretString,
        base_url: impl AsRef<str>,
    ) -> Result<Self, GatewayError> {
        let normalized =
            normalize_key(api_key.expose_secret()).ok_or_else(|| GatewayError::AuthFailed {
                gateway: GatewaySource::Monid,
                detail: "invalid Monid API key format".to_string(),
            })?;
        let parsed_base =
            Url::parse(base_url.as_ref().trim()).map_err(|err| GatewayError::InvalidInput {
                detail: format!("invalid Monid base URL: {err}"),
            })?;
        let client = reqwest::Client::builder()
            .redirect(Policy::none())
            .build()
            .map_err(|err| GatewayError::Network {
                gateway: GatewaySource::Monid,
                detail: err.to_string(),
            })?;
        Ok(Self {
            api_key: normalized,
            base_url: parsed_base,
            client,
            run_http_timeout: None,
            poll_deadline: DEFAULT_POLL_DEADLINE,
            initial_poll_delay: DEFAULT_INITIAL_POLL_DELAY,
            zero_cost_retry_delay: DEFAULT_ZERO_COST_RETRY_DELAY,
        })
    }

    pub fn with_timeouts(
        mut self,
        run_http_timeout: Option<Duration>,
        poll_deadline: Duration,
        initial_poll_delay: Duration,
    ) -> Self {
        self.run_http_timeout = run_http_timeout;
        self.poll_deadline = poll_deadline;
        self.initial_poll_delay = initial_poll_delay;
        self
    }

    pub fn with_zero_cost_retry_delay(mut self, delay: Duration) -> Self {
        self.zero_cost_retry_delay = delay;
        self
    }

    fn build_url(&self, path: &str) -> Result<Url, GatewayError> {
        self.base_url
            .join(path.trim_start_matches('/'))
            .map_err(|err| GatewayError::InvalidInput {
                detail: format!("invalid Monid endpoint path: {err}"),
            })
    }

    fn client_header_value() -> String {
        format!("inchwise/{}", env!("CARGO_PKG_VERSION"))
    }

    async fn get_idempotent_raw(
        &self,
        path: &str,
        deadline: Option<Instant>,
    ) -> Result<Vec<u8>, GatewayError> {
        let url = self.build_url(path)?;
        let secrets = [self.api_key.expose_secret()];
        let mut last_err = None;
        for attempt in 0..3 {
            let req_timeout = match deadline {
                Some(dl) => {
                    let rem = dl.saturating_duration_since(Instant::now());
                    if rem.is_zero() {
                        return Err(last_err.unwrap_or_else(|| GatewayError::Network {
                            gateway: GatewaySource::Monid,
                            detail: "polling deadline exceeded".to_string(),
                        }));
                    }
                    FREE_GET_TIMEOUT.min(rem)
                }
                None => FREE_GET_TIMEOUT,
            };

            let res = self
                .client
                .get(url.clone())
                .timeout(req_timeout)
                .bearer_auth(self.api_key.expose_secret())
                .header("X-Monid-Client", Self::client_header_value())
                .send()
                .await;

            match res {
                Ok(resp) => {
                    let status = resp.status().as_u16();
                    if (300..=399).contains(&status) {
                        return Err(GatewayError::HttpStatus {
                            gateway: GatewaySource::Monid,
                            status,
                            detail: "出于安全考虑，未跟随接口重定向。".to_string(),
                        });
                    }
                    let bytes = resp.bytes().await.map_err(|err| GatewayError::Network {
                        gateway: GatewaySource::Monid,
                        detail: redact_sensitive(&err.to_string(), &secrets),
                    })?;
                    if !(200..=299).contains(&status) {
                        let raw_str = std::str::from_utf8(&bytes).ok();
                        let parsed = raw_str.and_then(|s| serde_json::from_str::<Value>(s).ok());
                        let err =
                            map_monid_http_error(status, path, raw_str, parsed.as_ref(), &secrets);
                        if matches!(status, 502..=504) && attempt < 2 {
                            if !sleep_retry_backoff(attempt, deadline).await {
                                return Err(err);
                            }
                            last_err = Some(err);
                            continue;
                        }
                        return Err(err);
                    }
                    return Ok(bytes.to_vec());
                }
                Err(err) => {
                    let timed_out_at_deadline =
                        err.is_timeout() && deadline.is_some() && req_timeout < FREE_GET_TIMEOUT;
                    let mapped = if err.is_connect() {
                        GatewayError::PreSendConnectError {
                            gateway: GatewaySource::Monid,
                            detail: "connection refused or unreachable".to_string(),
                        }
                    } else {
                        GatewayError::Network {
                            gateway: GatewaySource::Monid,
                            detail: redact_sensitive(&err.to_string(), &secrets),
                        }
                    };
                    if timed_out_at_deadline {
                        return Err(mapped);
                    }
                    if attempt < 2 {
                        if !sleep_retry_backoff(attempt, deadline).await {
                            return Err(mapped);
                        }
                        last_err = Some(mapped);
                        continue;
                    }
                    return Err(mapped);
                }
            }
        }
        Err(last_err.unwrap_or_else(|| GatewayError::Network {
            gateway: GatewaySource::Monid,
            detail: "Monid GET failed".to_string(),
        }))
    }

    async fn get_idempotent_json(&self, path: &str) -> Result<Value, GatewayError> {
        let bytes = self.get_idempotent_raw(path, None).await?;
        serde_json::from_slice::<Value>(&bytes).map_err(|_| GatewayError::MalformedResponse {
            gateway: GatewaySource::Monid,
            detail: format!("Monid {path} returned invalid JSON"),
        })
    }

    pub async fn whoami(&self) -> Result<MonidWhoami, GatewayError> {
        let val = self.get_idempotent_json("/v1/auth/whoami").await?;
        let who: MonidWhoami =
            serde_json::from_value(val).map_err(|err| GatewayError::MalformedResponse {
                gateway: GatewaySource::Monid,
                detail: format!("invalid whoami payload: {err}"),
            })?;
        if who.authenticated == Some(false) {
            return Err(GatewayError::AuthFailed {
                gateway: GatewaySource::Monid,
                detail: "Monid key not authenticated".to_string(),
            });
        }
        Ok(who)
    }

    pub async fn wallet_balance(&self) -> Result<MonidWalletBalance, GatewayError> {
        let val = self.get_idempotent_json("/v1/wallet/balance").await?;
        let obj = val
            .as_object()
            .ok_or_else(|| GatewayError::MalformedResponse {
                gateway: GatewaySource::Monid,
                detail: "wallet balance payload is not an object".to_string(),
            })?;

        let balance_usd = obj
            .get("balance")
            .and_then(|b| b.as_object())
            .and_then(|b| non_bool_f64(b.get("value")))
            .or_else(|| non_bool_f64(obj.get("balanceUsd")))
            .or_else(|| non_bool_f64(obj.get("balance")))
            .ok_or_else(|| GatewayError::MalformedResponse {
                gateway: GatewaySource::Monid,
                detail: "missing wallet balance value".to_string(),
            })?;

        let held_usd = obj
            .get("held")
            .and_then(|h| h.as_object())
            .and_then(|h| non_bool_f64(h.get("value")))
            .or_else(|| non_bool_f64(obj.get("heldUsd")));

        let currency = obj
            .get("balance")
            .and_then(|b| b.as_object())
            .and_then(|b| text(b, &["currency"]))
            .or_else(|| text(obj, &["currency"]))
            .unwrap_or_else(|| "USD".to_string());

        let account_label = text(obj, &["accountId", "userId", "email"]);
        let topup_url = obj
            .get("topup")
            .and_then(|t| t.as_object())
            .and_then(|t| text(t, &["dashboard", "stripe", "docs"]));

        Ok(MonidWalletBalance {
            balance_usd,
            held_usd,
            currency,
            account_label,
            topup_url,
        })
    }

    pub async fn discover(&self, query: &str, limit: Option<u32>) -> Result<Value, GatewayError> {
        let url = self.build_url("/v1/discover")?;
        let mut body = Map::new();
        if !query.trim().is_empty() {
            body.insert("query".to_string(), json!(query.trim()));
        }
        if let Some(lim) = limit {
            body.insert("limit".to_string(), json!(lim));
        }

        let secrets = [self.api_key.expose_secret()];
        let resp = self
            .client
            .post(url)
            .timeout(FREE_GET_TIMEOUT)
            .bearer_auth(self.api_key.expose_secret())
            .header("X-Monid-Client", Self::client_header_value())
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .json(&Value::Object(body))
            .send()
            .await
            .map_err(|err| {
                let detail = redact_sensitive(&err.to_string(), &secrets);
                if err.is_connect() {
                    GatewayError::PreSendConnectError {
                        gateway: GatewaySource::Monid,
                        detail,
                    }
                } else {
                    GatewayError::Network {
                        gateway: GatewaySource::Monid,
                        detail,
                    }
                }
            })?;

        let status = resp.status().as_u16();
        let bytes = resp.bytes().await.map_err(|err| GatewayError::Network {
            gateway: GatewaySource::Monid,
            detail: redact_sensitive(&err.to_string(), &secrets),
        })?;
        let raw_str = std::str::from_utf8(&bytes).ok();
        let parsed = raw_str.and_then(|s| serde_json::from_str::<Value>(s).ok());
        if !(200..=299).contains(&status) {
            return Err(map_monid_http_error(
                status,
                "/v1/discover",
                raw_str,
                parsed.as_ref(),
                &secrets,
            ));
        }
        parsed.ok_or_else(|| GatewayError::MalformedResponse {
            gateway: GatewaySource::Monid,
            detail: "discover returned invalid JSON".to_string(),
        })
    }

    pub async fn inspect(&self, provider: &str, endpoint: &str) -> Result<Value, GatewayError> {
        let url = self.build_url("/v1/inspect")?;
        let secrets = [self.api_key.expose_secret()];
        let body = json!({
            "provider": provider,
            "endpoint": endpoint,
        });

        let resp = self
            .client
            .post(url)
            .timeout(FREE_GET_TIMEOUT)
            .bearer_auth(self.api_key.expose_secret())
            .header("X-Monid-Client", Self::client_header_value())
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|err| {
                let detail = redact_sensitive(&err.to_string(), &secrets);
                if err.is_connect() {
                    GatewayError::PreSendConnectError {
                        gateway: GatewaySource::Monid,
                        detail,
                    }
                } else {
                    GatewayError::Network {
                        gateway: GatewaySource::Monid,
                        detail,
                    }
                }
            })?;

        let status = resp.status().as_u16();
        let bytes = resp.bytes().await.map_err(|err| GatewayError::Network {
            gateway: GatewaySource::Monid,
            detail: redact_sensitive(&err.to_string(), &secrets),
        })?;
        let raw_str = std::str::from_utf8(&bytes).ok();
        let parsed = raw_str.and_then(|s| serde_json::from_str::<Value>(s).ok());
        if !(200..=299).contains(&status) {
            return Err(map_monid_http_error(
                status,
                "/v1/inspect",
                raw_str,
                parsed.as_ref(),
                &secrets,
            ));
        }
        parsed.ok_or_else(|| GatewayError::MalformedResponse {
            gateway: GatewaySource::Monid,
            detail: "inspect returned invalid JSON".to_string(),
        })
    }

    pub async fn stop_run(&self, run_id: &str) -> Result<Value, GatewayError> {
        let path = format!("/v1/runs/{run_id}/stop");
        let url = self.build_url(&path)?;
        let secrets = [self.api_key.expose_secret()];
        let resp = self
            .client
            .post(url)
            .timeout(FREE_GET_TIMEOUT)
            .bearer_auth(self.api_key.expose_secret())
            .header("X-Monid-Client", Self::client_header_value())
            .send()
            .await
            .map_err(|err| GatewayError::Network {
                gateway: GatewaySource::Monid,
                detail: redact_sensitive(&err.to_string(), &secrets),
            })?;
        let status = resp.status().as_u16();
        let bytes = resp.bytes().await.map_err(|err| GatewayError::Network {
            gateway: GatewaySource::Monid,
            detail: redact_sensitive(&err.to_string(), &secrets),
        })?;
        let raw_str = std::str::from_utf8(&bytes).ok();
        let parsed = raw_str.and_then(|s| serde_json::from_str::<Value>(s).ok());
        if !(200..=299).contains(&status) {
            return Err(map_monid_http_error(
                status,
                &path,
                raw_str,
                parsed.as_ref(),
                &secrets,
            ));
        }
        parsed.ok_or_else(|| GatewayError::MalformedResponse {
            gateway: GatewaySource::Monid,
            detail: "stop_run returned invalid JSON".to_string(),
        })
    }

    /// Executes a non-idempotent `POST /v1/run` and polls `GET /v1/runs/{runId}` if needed.
    /// Timeout and post-send disconnect errors remain non-retryable. Only a zero-cost upstream
    /// HTTP 400 that explicitly asks for a retry gets one additional attempt.
    pub async fn run_endpoint(
        &self,
        endpoint: &str,
        input: MonidRunInput,
        requested_timeout: Duration,
        allow_http_error_body: bool,
    ) -> Result<MonidRunOutcome, GatewayError> {
        let mut retried = false;
        loop {
            match self
                .run_endpoint_once(
                    endpoint,
                    input.clone(),
                    requested_timeout,
                    allow_http_error_body,
                )
                .await
            {
                Err(err) if !retried && is_zero_cost_retryable_error(&err) => {
                    retried = true;
                    tokio::time::sleep(self.zero_cost_retry_delay).await;
                }
                Ok(outcome) if !retried && should_retry_zero_cost_outcome(&outcome) => {
                    retried = true;
                    tokio::time::sleep(self.zero_cost_retry_delay).await;
                }
                result => return result,
            }
        }
    }

    async fn run_endpoint_once(
        &self,
        endpoint: &str,
        input: MonidRunInput,
        requested_timeout: Duration,
        allow_http_error_body: bool,
    ) -> Result<MonidRunOutcome, GatewayError> {
        let url = self.build_url("/v1/run")?;
        let mut req_body = Map::new();
        req_body.insert("provider".to_string(), json!("tikhub"));
        req_body.insert("endpoint".to_string(), json!(endpoint));
        if !input.is_empty() {
            req_body.insert(
                "input".to_string(),
                serde_json::to_value(&input).map_err(|err| GatewayError::InvalidInput {
                    detail: format!("failed to serialize Monid run input: {err}"),
                })?,
            );
        }

        let secrets = [self.api_key.expose_secret()];
        let http_timeout = self
            .run_http_timeout
            .unwrap_or_else(|| requested_timeout.max(DEFAULT_RUN_HTTP_TIMEOUT));
        let started = Instant::now();
        let poll_deadline_at = started + self.poll_deadline;

        // Each attempt contains one non-idempotent POST /v1/run. The caller only retries
        // the narrowly defined zero-cost upstream 400 transient failure.
        let resp = self
            .client
            .post(url)
            .timeout(http_timeout)
            .bearer_auth(self.api_key.expose_secret())
            .header("X-Monid-Client", Self::client_header_value())
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .json(&Value::Object(req_body))
            .send()
            .await
            .map_err(|err| {
                if err.is_connect() {
                    GatewayError::PreSendConnectError {
                        gateway: GatewaySource::Monid,
                        detail: "connection refused before sending /v1/run".to_string(),
                    }
                } else {
                    // Timeout, reset, or post-send failure: NEVER retry or auto-fallback!
                    GatewayError::RunTimeoutNoRetry {
                        gateway: GatewaySource::Monid,
                        run_id: None,
                        detail: redact_sensitive(
                            &format!("POST /v1/run did not complete safely: {err}"),
                            &secrets,
                        ),
                    }
                }
            })?;

        let http_status = resp.status().as_u16();
        if (300..=399).contains(&http_status) {
            return Err(GatewayError::HttpStatus {
                gateway: GatewaySource::Monid,
                status: http_status,
                detail: "出于安全考虑，未跟随接口重定向。".to_string(),
            });
        }

        let bytes = resp
            .bytes()
            .await
            .map_err(|err| GatewayError::RunTimeoutNoRetry {
                gateway: GatewaySource::Monid,
                run_id: None,
                detail: redact_sensitive(
                    &format!("failed reading /v1/run response body: {err}"),
                    &secrets,
                ),
            })?;

        let raw_str = std::str::from_utf8(&bytes).map_err(|_| GatewayError::MalformedResponse {
            gateway: GatewaySource::Monid,
            detail: "Monid /v1/run response is not valid UTF-8".to_string(),
        })?;

        // Check `acceptRunBody`: object with both `runId` and `status` is parsed even on non-2xx.
        let run_env_opt = serde_json::from_str::<MonidRunEnvelopeRaw>(raw_str).ok();
        let is_run_body = run_env_opt.as_ref().is_some_and(|r| {
            r.run_id.as_deref().is_some_and(|s| !s.is_empty()) && r.status.is_some()
        });

        if !(200..=299).contains(&http_status) && !is_run_body {
            let parsed_val = serde_json::from_str::<Value>(raw_str).ok();
            return Err(map_monid_http_error(
                http_status,
                endpoint,
                Some(raw_str),
                parsed_val.as_ref(),
                &secrets,
            ));
        }

        let mut run_env = run_env_opt.ok_or_else(|| GatewayError::MalformedResponse {
            gateway: GatewaySource::Monid,
            detail: "Monid /v1/run response is not a valid run object".to_string(),
        })?;

        let run_id = run_env
            .run_id
            .clone()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| GatewayError::MalformedResponse {
                gateway: GatewaySource::Monid,
                detail: "Monid /v1/run missing runId".to_string(),
            })?;

        let mut delay = self.initial_poll_delay;
        loop {
            let status_str = run_env.status.as_deref().unwrap_or("").to_ascii_uppercase();
            if is_terminal_run_status(&status_str) {
                return decode_terminal_run(run_env, &run_id, allow_http_error_body, &secrets);
            }

            let remaining = poll_deadline_at.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(GatewayError::RunTimeoutNoRetry {
                    gateway: GatewaySource::Monid,
                    run_id: Some(run_id),
                    detail: format!(
                        "Monid run polling exceeded {:?} deadline",
                        self.poll_deadline
                    ),
                });
            }

            tokio::time::sleep(delay.min(remaining)).await;
            if poll_deadline_at
                .saturating_duration_since(Instant::now())
                .is_zero()
            {
                return Err(GatewayError::RunTimeoutNoRetry {
                    gateway: GatewaySource::Monid,
                    run_id: Some(run_id),
                    detail: format!(
                        "Monid run polling exceeded {:?} deadline",
                        self.poll_deadline
                    ),
                });
            }
            let next_ms = ((delay.as_millis() as f64) * 1.5).round() as u64;
            delay = Duration::from_millis(next_ms).min(MAX_POLL_DELAY);

            let poll_path = format!("/v1/runs/{run_id}");
            let poll_bytes = match self
                .get_idempotent_raw(&poll_path, Some(poll_deadline_at))
                .await
            {
                Ok(b) => b,
                Err(err) => {
                    return Err(GatewayError::RunTimeoutNoRetry {
                        gateway: GatewaySource::Monid,
                        run_id: Some(run_id),
                        detail: redact_sensitive(
                            &format!("polling GET {poll_path} failed: {err}"),
                            &secrets,
                        ),
                    });
                }
            };
            let poll_raw =
                std::str::from_utf8(&poll_bytes).map_err(|_| GatewayError::MalformedResponse {
                    gateway: GatewaySource::Monid,
                    detail: "Monid run poll response is not valid UTF-8".to_string(),
                })?;
            run_env = serde_json::from_str::<MonidRunEnvelopeRaw>(poll_raw).map_err(|err| {
                GatewayError::MalformedResponse {
                    gateway: GatewaySource::Monid,
                    detail: redact_sensitive(
                        &format!("invalid run poll response: {err}"),
                        &secrets,
                    ),
                }
            })?;
        }
    }
}

fn is_terminal_run_status(status: &str) -> bool {
    matches!(
        status,
        "COMPLETED" | "FAILED" | "BLOCKED" | "STOPPED" | "TIMED_OUT"
    )
}

fn is_zero_cost_retryable_error(error: &GatewayError) -> bool {
    match error {
        GatewayError::UpstreamHttpError {
            status: 400,
            cost_usd: Some(cost),
            detail,
            ..
        } if *cost <= 0.0 => {
            let lowered = detail.to_ascii_lowercase();
            lowered.contains("please retry")
                || detail.starts_with("上游抓取节点临时失败（上游建议重试）")
        }
        _ => false,
    }
}

fn outcome_contains_retry_text(outcome: &MonidRunOutcome) -> bool {
    let contains = |text: &str| text.to_ascii_lowercase().contains("please retry");
    outcome.outer_message.as_deref().is_some_and(contains)
        || outcome.inner_message.as_deref().is_some_and(contains)
        || value_contains_retry_text(&outcome.payload)
        || outcome
            .outer_message
            .as_deref()
            .is_some_and(|text| text.starts_with("上游抓取节点临时失败（上游建议重试）"))
}

fn value_contains_retry_text(value: &Value) -> bool {
    match value {
        Value::String(text) => text.to_ascii_lowercase().contains("please retry"),
        Value::Array(items) => items.iter().any(value_contains_retry_text),
        Value::Object(object) => object.values().any(value_contains_retry_text),
        _ => false,
    }
}

fn should_retry_zero_cost_outcome(outcome: &MonidRunOutcome) -> bool {
    outcome.provider_http_status == 400
        && outcome
            .cost_usd
            .is_some_and(|cost| cost.is_finite() && cost <= 0.0)
        && outcome_contains_retry_text(outcome)
}

fn readable_error_detail(value: &Value) -> Option<String> {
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
            .and_then(|value| super::parser::text_val(Some(value)))
        {
            return Some(text);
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
        if let Some(nested) = object.get(key).and_then(readable_error_detail) {
            return Some(nested);
        }
    }
    object
        .get("code")
        .and_then(|value| super::parser::text_val(Some(value)))
}

fn find_request_id(value: &Value) -> Option<String> {
    let object = value.as_object()?;
    for key in ["request_id", "requestId"] {
        if let Some(id) = object
            .get(key)
            .and_then(|value| super::parser::text_val(Some(value)))
        {
            if !id.trim().is_empty() {
                return Some(id);
            }
        }
    }
    for key in ["detail", "error"] {
        if let Some(id) = object.get(key).and_then(find_request_id) {
            return Some(id);
        }
    }
    None
}

fn format_upstream_http_detail(status: u16, raw_detail: &str) -> String {
    let parsed = serde_json::from_str::<Value>(raw_detail).ok();
    if status == 400
        && raw_detail
            .to_ascii_lowercase()
            .contains("request failed. please retry")
    {
        let base = "上游抓取节点临时失败（上游建议重试），请稍后单独重试该账号，或点顶部「用登录账号拉取」通过本地浏览器采集";
        return parsed
            .as_ref()
            .and_then(find_request_id)
            .map(|id| format!("{base}（request_id: {id}）"))
            .unwrap_or_else(|| base.to_string());
    }
    parsed
        .as_ref()
        .and_then(readable_error_detail)
        .unwrap_or_else(|| raw_detail.trim().to_string())
}

fn decode_terminal_run(
    run_env: MonidRunEnvelopeRaw,
    run_id: &str,
    allow_http_error_body: bool,
    secrets: &[&str],
) -> Result<MonidRunOutcome, GatewayError> {
    let status = run_env.status.unwrap_or_default().to_ascii_uppercase();
    let cost_usd = run_env.cost.and_then(|c| c.value);

    if status != "COMPLETED" {
        let raw_detail = run_env
            .error
            .as_ref()
            .and_then(|e| {
                e.as_object()
                    .and_then(|o| text(o, &["message", "detail", "error", "code"]))
                    .or_else(|| e.as_str().map(str::to_string))
                    .or_else(|| (!e.is_null()).then(|| e.to_string()))
            })
            .unwrap_or_else(|| format!("run terminated with status {status}"));
        let detail = redact_sensitive(&raw_detail, secrets);
        return Err(GatewayError::RunTerminalFailure {
            gateway: GatewaySource::Monid,
            status,
            run_id: Some(run_id.to_string()),
            cost_usd,
            detail,
        });
    }

    let provider_http_status = run_env
        .provider_response
        .as_ref()
        .and_then(|p| p.http_status)
        .ok_or_else(|| GatewayError::MalformedResponse {
            gateway: GatewaySource::Monid,
            detail: "Monid COMPLETED run missing providerResponse.httpStatus".to_string(),
        })?;

    let raw_data = run_env
        .provider_response
        .as_ref()
        .and_then(|p| p.data.as_deref())
        .filter(|r| r.get().trim() != "null")
        .or_else(|| {
            run_env
                .output
                .as_deref()
                .filter(|r| r.get().trim() != "null")
        });

    let raw_error = run_env
        .provider_response
        .as_ref()
        .and_then(|p| p.error.as_deref())
        .filter(|r| r.get().trim() != "null");

    if provider_http_status >= 400 {
        if allow_http_error_body {
            if let Some(raw_err_or_data) = raw_data.or(raw_error) {
                if let Ok(parsed) = preserve_large_json_integers(raw_err_or_data.get()) {
                    let friendly_detail = if provider_http_status == 400
                        && raw_err_or_data
                            .get()
                            .to_ascii_lowercase()
                            .contains("request failed. please retry")
                    {
                        Some(redact_sensitive(
                            &format_upstream_http_detail(
                                provider_http_status,
                                raw_err_or_data.get(),
                            ),
                            secrets,
                        ))
                    } else {
                        None
                    };
                    let (envelope_code, upstream_code, outer_msg, inner_msg, unwrapped) =
                        unwrap_monid_payload(parsed);
                    let request_id = find_request_id(&unwrapped);
                    let outer_msg = friendly_detail.or(outer_msg);
                    let inner_msg = if outer_msg.is_none() && inner_msg.is_none() {
                        readable_error_detail(&unwrapped).or(inner_msg)
                    } else {
                        inner_msg
                    };
                    return Ok(MonidRunOutcome {
                        run_id: run_id.to_string(),
                        status,
                        provider_http_status,
                        cost_usd,
                        envelope_code,
                        upstream_code,
                        outer_message: outer_msg,
                        inner_message: inner_msg,
                        request_id,
                        payload: unwrapped,
                    });
                }
            }
        }
        let raw_detail = raw_error
            .map(|r| r.get().to_string())
            .unwrap_or_else(|| format!("providerResponse.httpStatus={provider_http_status}"));
        let detail = redact_sensitive(
            &format_upstream_http_detail(provider_http_status, &raw_detail),
            secrets,
        );
        return Err(GatewayError::UpstreamHttpError {
            gateway: GatewaySource::Monid,
            status: provider_http_status,
            cost_usd,
            detail,
        });
    }

    let raw_payload = raw_data.ok_or_else(|| GatewayError::MalformedResponse {
        gateway: GatewaySource::Monid,
        detail: "Monid COMPLETED run has null output and providerResponse.data".to_string(),
    })?;

    let parsed = preserve_large_json_integers(raw_payload.get()).map_err(|err| {
        GatewayError::MalformedResponse {
            gateway: GatewaySource::Monid,
            detail: format!("failed to parse Monid output JSON: {err}"),
        }
    })?;

    if parsed.is_null() {
        return Err(GatewayError::MalformedResponse {
            gateway: GatewaySource::Monid,
            detail: "Monid COMPLETED run output is null".to_string(),
        });
    }

    let (envelope_code, upstream_code, outer_message, inner_message, unwrapped) =
        unwrap_monid_payload(parsed);

    Ok(MonidRunOutcome {
        run_id: run_id.to_string(),
        status,
        provider_http_status,
        cost_usd,
        envelope_code,
        upstream_code,
        outer_message,
        inner_message,
        request_id: None,
        payload: unwrapped,
    })
}

/// Unwraps both direct business JSON in Monid `output` AND `{"code": 200, "data": ...}` wrappers.
pub fn unwrap_monid_payload(
    parsed: Value,
) -> (
    Option<i64>,
    Option<i64>,
    Option<String>,
    Option<String>,
    Value,
) {
    let msg_keys = [
        "message_zh",
        "message",
        "status_msg",
        "statusMsg",
        "status_message",
        "detail",
    ];
    let Some(obj) = parsed.as_object() else {
        return (None, None, None, None, parsed);
    };

    if obj.contains_key("code") && obj.contains_key("data") {
        let code_val = non_bool_i64(obj.get("code"));
        if code_val == Some(200) {
            let outer_msg = text(obj, &msg_keys);
            let data = obj.get("data").cloned().unwrap_or(Value::Null);
            let upstream_obj = data.as_object();
            let upstream_code = upstream_obj.and_then(|u| {
                non_bool_i64(u.get("status_code"))
                    .or_else(|| non_bool_i64(u.get("statusCode")))
                    .or_else(|| non_bool_i64(u.get("code")))
                    .or_else(|| {
                        u.get("baseResponse")
                            .and_then(|b| b.as_object())
                            .and_then(|b| non_bool_i64(b.get("ret")))
                    })
            });
            let inner_msg = upstream_obj.and_then(|u| text(u, &msg_keys));
            return (Some(200), upstream_code, outer_msg, inner_msg, data);
        }
        if code_val == Some(0) {
            // Already unwrapped upstream payload (e.g. Bilibili / Douyin native `{ "code": 0, "data": ... }`).
            let inner_msg = text(obj, &msg_keys);
            return (Some(200), Some(0), None, inner_msg, parsed);
        }
        let outer_msg = text(obj, &msg_keys);
        let data = obj.get("data").cloned().unwrap_or(Value::Null);
        return (code_val, code_val, outer_msg, None, data);
    }

    let upstream_code = non_bool_i64(obj.get("status_code"))
        .or_else(|| non_bool_i64(obj.get("statusCode")))
        .or_else(|| non_bool_i64(obj.get("code")))
        .or_else(|| {
            obj.get("baseResponse")
                .and_then(|b| b.as_object())
                .and_then(|b| non_bool_i64(b.get("ret")))
        });
    let inner_msg = text(obj, &msg_keys);
    (Some(200), upstream_code, None, inner_msg, parsed)
}

fn map_monid_http_error(
    status: u16,
    endpoint: &str,
    raw_body: Option<&str>,
    body: Option<&Value>,
    secrets: &[&str],
) -> GatewayError {
    let raw_detail = body
        .and_then(|v| {
            v.get("error")
                .and_then(|e| {
                    e.as_object()
                        .and_then(|o| text(o, &["message", "detail", "error", "code"]))
                        .or_else(|| e.as_str().map(str::to_string))
                })
                .or_else(|| {
                    v.as_object()
                        .and_then(|o| text(o, &["message", "detail", "error"]))
                })
        })
        .or_else(|| {
            raw_body
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        })
        .unwrap_or_else(|| format!("HTTP {status}"));
    let detail = redact_sensitive(&raw_detail, secrets);

    match status {
        400 => GatewayError::InvalidInput { detail },
        401 | 403 => GatewayError::AuthFailed {
            gateway: GatewaySource::Monid,
            detail,
        },
        402 => GatewayError::InsufficientBalance {
            gateway: GatewaySource::Monid,
            detail,
        },
        404 => GatewayError::EndpointNotFound {
            gateway: GatewaySource::Monid,
            endpoint: endpoint.to_string(),
        },
        429 => GatewayError::RateLimited {
            gateway: GatewaySource::Monid,
            detail,
        },
        502..=504 => GatewayError::GatewayServerBeforeRun {
            gateway: GatewaySource::Monid,
            status,
            detail,
        },
        _ => GatewayError::HttpStatus {
            gateway: GatewaySource::Monid,
            status,
            detail,
        },
    }
}

impl EndpointInvoker for MonidGateway {
    fn gateway_source(&self) -> GatewaySource {
        GatewaySource::Monid
    }

    fn secret_terms(&self) -> Vec<String> {
        vec![self.api_key.expose_secret().to_string()]
    }

    fn invoke<'a>(
        &'a self,
        req: EndpointRequest<'a>,
    ) -> BoxFuture<'a, Result<EndpointResponse, GatewayError>> {
        Box::pin(async move {
            let mut query_map = Map::new();
            for (k, v) in req.query {
                let json_val = if matches!(k.as_str(), "count" | "page" | "offset" | "pn" | "ps")
                    || (req.path == "/api/v1/douyin/app/v3/fetch_user_post_videos"
                        && matches!(k.as_str(), "max_cursor" | "sort_type"))
                {
                    if let Ok(n) = v.parse::<i64>() {
                        Value::Number(n.into())
                    } else {
                        Value::String(v)
                    }
                } else {
                    Value::String(v)
                };
                query_map.insert(k, json_val);
            }
            let input = MonidRunInput {
                query_params: (!query_map.is_empty()).then_some(query_map),
                body: req.body,
                path_params: None,
            };
            let outcome = self
                .run_endpoint(req.path, input, req.timeout, req.allow_http_error_body)
                .await?;
            Ok(EndpointResponse {
                http_status: outcome.provider_http_status,
                envelope_code: outcome.envelope_code,
                upstream_code: outcome.upstream_code,
                outer_message: outcome.outer_message,
                inner_message: outcome.inner_message,
                request_id: outcome.request_id,
                payload: Some(outcome.payload),
            })
        })
    }
}

impl DataGateway for MonidGateway {
    fn source(&self) -> GatewaySource {
        GatewaySource::Monid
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
            let who = self.whoami().await?;
            let bal = self.wallet_balance().await?;
            let account_label = who
                .key_name
                .or(who.email)
                .or(who.name)
                .or(who.account_id)
                .or(who.user_id)
                .or(bal.account_label);
            let summary = format!("连接正常 · 余额 ${:.2} {}", bal.balance_usd, bal.currency);
            Ok(ConnectivityStatus {
                source: GatewaySource::Monid,
                ok: true,
                balance_usd: Some(bal.balance_usd),
                held_usd: bal.held_usd,
                free_credit_usd: None,
                currency: bal.currency,
                account_label,
                topup_url: bal.topup_url,
                monthly_quota_used: None,
                monthly_quota_limit: None,
                summary,
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::readable_error_detail;
    use serde_json::json;

    #[test]
    fn readable_error_detail_prefers_nested_message_over_code() {
        let value = json!({
            "code": 400,
            "detail": {"message": "invalid sec_user_id"}
        });
        assert_eq!(
            readable_error_detail(&value).as_deref(),
            Some("invalid sec_user_id")
        );
    }
}
