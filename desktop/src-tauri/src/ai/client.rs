use super::AiError;
use crate::credentials::{
    normalize_base_url, normalize_key, normalize_model, AiConfig, CredentialStore, SecretString,
};
use crate::gateway::parser::redact_sensitive;
use reqwest::header::{AUTHORIZATION, CONTENT_TYPE};
use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fmt;
use std::time::Duration;
use url::Url;
use uuid::Uuid;

pub const TEST_CONNECTION_TIMEOUT: Duration = Duration::from_secs(30);
pub const CHAT_GENERATION_TIMEOUT: Duration = Duration::from_secs(90);
pub const ASR_UPLOAD_TIMEOUT: Duration = Duration::from_secs(120);
pub const MAX_WAV_BYTES: usize = 8 * 1024 * 1024;

pub struct DeepSeekClient {
    base_url: String,
    model: String,
    api_key: SecretString,
    client: reqwest::Client,
}

impl fmt::Debug for DeepSeekClient {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DeepSeekClient")
            .field("base_url", &self.base_url)
            .field("model", &self.model)
            .field("api_key", &self.api_key)
            .finish()
    }
}

impl DeepSeekClient {
    pub fn from_credential_store(store: &CredentialStore) -> Result<Self, AiError> {
        let cfg = store.resolve_ai_config()?;
        Self::from_ai_config(cfg)
    }

    pub fn from_ai_config(config: AiConfig) -> Result<Self, AiError> {
        Self::new(&config.base_url, &config.model, config.api_key)
    }

    pub fn new(base_url: &str, model: &str, api_key: SecretString) -> Result<Self, AiError> {
        let clean_base = validate_ai_base_url(base_url)?;
        let clean_model = normalize_model(model).map_err(|e| AiError::InvalidInput(e.to_string()))?;
        let clean_key = normalize_key(api_key.expose_secret())
            .ok_or_else(|| AiError::InvalidInput("AI API 密钥格式无效".into()))?;

        let client = reqwest::Client::builder()
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(15))
            .build()
            .map_err(|err| {
                AiError::Network(redact_sensitive(&err.to_string(), &[clean_key.expose_secret()]))
            })?;

        Ok(Self {
            base_url: clean_base,
            model: clean_model,
            api_key: clean_key,
            client,
        })
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    pub fn model(&self) -> &str {
        &self.model
    }

    pub fn endpoint_url(&self, path: &str) -> Result<Url, AiError> {
        let clean_path = if self.base_url.ends_with("/v1") && path.starts_with("/v1/") {
            path.strip_prefix("/v1").unwrap_or(path)
        } else {
            path
        };
        let joined = format!("{}{}", self.base_url, clean_path);
        Url::parse(&joined).map_err(|err| AiError::InvalidInput(format!("AI 接口地址无效：{err}")))
    }

    pub async fn test_connection(&self) -> Result<String, AiError> {
        let url = self.endpoint_url("/models")?;
        let secrets = [self.api_key.expose_secret()];
        let resp = self
            .client
            .get(url)
            .timeout(TEST_CONNECTION_TIMEOUT)
            .header(
                AUTHORIZATION,
                format!("Bearer {}", self.api_key.expose_secret()),
            )
            .send()
            .await
            .map_err(|err| map_reqwest_error(err, &secrets))?;

        let status = resp.status().as_u16();
        if !(200..=299).contains(&status) {
            return Err(map_http_status(status));
        }
        let bytes = resp
            .bytes()
            .await
            .map_err(|err| map_reqwest_error(err, &secrets))?;
        let val: Value = serde_json::from_slice(&bytes)
            .map_err(|_| AiError::MalformedResponse("AI /models 返回格式不是有效 JSON。".into()))?;
        let obj = val
            .as_object()
            .ok_or_else(|| AiError::MalformedResponse("AI /models 返回结果不是 JSON 对象。".into()))?;
        check_error_envelope(obj)?;
        let arr = obj
            .get("data")
            .and_then(|v| v.as_array())
            .ok_or_else(|| AiError::MalformedResponse("AI /models 缺少模型列表 data 数组。".into()))?;
        Ok(format!("连接正常（可用模型 {} 个）", arr.len()))
    }

    pub async fn generate_script(&self, system: &str, user: &str) -> Result<String, AiError> {
        let mut messages = Vec::new();
        if !system.trim().is_empty() {
            messages.push(json!({ "role": "system", "content": system }));
        }
        messages.push(json!({ "role": "user", "content": user }));
        self.post_chat_completions_messages(messages).await
    }

    pub async fn generate_script_with_images(
        &self,
        system: &str,
        user: &str,
        image_data_urls: &[String],
    ) -> Result<String, AiError> {
        if image_data_urls.is_empty() {
            return self.generate_script(system, user).await;
        }
        let mut content_parts = vec![json!({ "type": "text", "text": user })];
        for url in image_data_urls {
            if !url.trim().is_empty() {
                content_parts.push(json!({
                    "type": "image_url",
                    "image_url": { "url": url }
                }));
            }
        }
        if content_parts.len() == 1 {
            return self.generate_script(system, user).await;
        }

        let mut messages = Vec::new();
        if !system.trim().is_empty() {
            messages.push(json!({ "role": "system", "content": system }));
        }
        messages.push(json!({ "role": "user", "content": Value::Array(content_parts) }));

        match self.post_chat_completions_messages(messages).await {
            Ok(text) => Ok(text),
            Err(AiError::HttpStatus {
                status: 400 | 404 | 415 | 422 | 500,
                ..
            }) => self.generate_script(system, user).await,
            Err(AiError::MalformedResponse(_)) => self.generate_script(system, user).await,
            Err(other) => Err(other),
        }
    }

    async fn post_chat_completions_messages(&self, messages: Vec<Value>) -> Result<String, AiError> {
        let url = self.endpoint_url("/chat/completions")?;
        let secrets = [self.api_key.expose_secret()];

        let first_payload = json!({
            "model": self.model,
            "messages": messages,
            "thinking": { "type": "disabled" },
            "safety_check": { "level": "high" },
            "stream": false,
            "max_tokens": 4096
        });

        let (status, bytes) = self
            .post_json(&url, &first_payload, CHAT_GENERATION_TIMEOUT, &secrets)
            .await?;

        let bytes = if matches!(status, 400 | 422) {
            let fallback_payload = json!({
                "model": self.model,
                "messages": messages,
                "stream": false,
                "max_tokens": 4096
            });
            let (fb_status, fb_bytes) = self
                .post_json(&url, &fallback_payload, CHAT_GENERATION_TIMEOUT, &secrets)
                .await?;
            if !(200..=299).contains(&fb_status) {
                return Err(map_http_status(fb_status));
            }
            fb_bytes
        } else if !(200..=299).contains(&status) {
            return Err(map_http_status(status));
        } else {
            bytes
        };

        let val: Value = serde_json::from_slice(&bytes)
            .map_err(|_| AiError::MalformedResponse("AI 对话返回格式不是有效 JSON。".into()))?;
        if let Some(obj) = val.as_object() {
            check_error_envelope(obj)?;
        }

        let parsed: ChatCompletionResponse = serde_json::from_value(val)
            .map_err(|_| AiError::MalformedResponse("AI 对话返回结构不完整。".into()))?;
        let choice = parsed
            .choices
            .into_iter()
            .next()
            .ok_or_else(|| AiError::MalformedResponse("AI 未返回任何候选内容。".into()))?;

        let finish_reason = choice.finish_reason.as_deref().unwrap_or("");
        if finish_reason == "content_filter" {
            return Err(AiError::ContentFiltered(
                "AI 内容审核未通过，未返回结果。".into(),
            ));
        }
        if finish_reason == "length" {
            return Err(AiError::Truncated("AI 草稿被截断，未写入。".into()));
        }
        if finish_reason != "stop" {
            return Err(AiError::MalformedResponse(
                "AI 返回的结束状态异常。".into(),
            ));
        }

        let content = choice
            .message
            .content
            .ok_or_else(|| AiError::MalformedResponse("AI 返回文本为空。".into()))?;
        if content.trim().is_empty() {
            return Err(AiError::MalformedResponse("AI 返回文本为空。".into()));
        }
        Ok(content)
    }

    pub async fn transcribe_wav(&self, wav_bytes: &[u8]) -> Result<String, AiError> {
        let timed = self.transcribe_wav_timed(wav_bytes).await?;
        Ok(timed.text)
    }

    pub async fn transcribe_wav_timed(&self, wav_bytes: &[u8]) -> Result<AsrTranscription, AiError> {
        validate_wav_container(wav_bytes)?;
        let url = self.endpoint_url("/v1/tools/asr")?;
        let secrets = [self.api_key.expose_secret()];

        let boundary = format!("Inchwise-{}", Uuid::new_v4().simple());
        let mut body = Vec::with_capacity(wav_bytes.len() + 256);
        body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
        body.extend_from_slice(
            b"Content-Disposition: form-data; name=\"file\"; filename=\"speech.wav\"\r\n",
        );
        body.extend_from_slice(b"Content-Type: audio/wav\r\n\r\n");
        body.extend_from_slice(wav_bytes);
        body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

        let resp = self
            .client
            .post(url)
            .timeout(ASR_UPLOAD_TIMEOUT)
            .header(
                AUTHORIZATION,
                format!("Bearer {}", self.api_key.expose_secret()),
            )
            .header(
                CONTENT_TYPE,
                format!("multipart/form-data; boundary={boundary}"),
            )
            .body(body)
            .send()
            .await
            .map_err(|err| map_reqwest_error(err, &secrets))?;

        let status = resp.status().as_u16();
        if !(200..=299).contains(&status) {
            return Err(map_http_status(status));
        }
        let bytes = resp
            .bytes()
            .await
            .map_err(|err| map_reqwest_error(err, &secrets))?;
        let val: Value = serde_json::from_slice(&bytes)
            .map_err(|_| AiError::MalformedResponse("语音转写接口返回格式不是有效 JSON。".into()))?;
        if let Some(obj) = val.as_object() {
            check_error_envelope(obj)?;
        }
        parse_asr_transcription_value(&val)
    }

    async fn post_json(
        &self,
        url: &Url,
        payload: &Value,
        timeout: Duration,
        secrets: &[&str],
    ) -> Result<(u16, Vec<u8>), AiError> {
        let resp = self
            .client
            .post(url.clone())
            .timeout(timeout)
            .header(
                AUTHORIZATION,
                format!("Bearer {}", self.api_key.expose_secret()),
            )
            .json(payload)
            .send()
            .await
            .map_err(|err| map_reqwest_error(err, secrets))?;

        let status = resp.status().as_u16();
        if (300..=399).contains(&status) {
            return Err(map_http_status(status));
        }
        let bytes = resp
            .bytes()
            .await
            .map_err(|err| map_reqwest_error(err, secrets))?;
        Ok((status, bytes.to_vec()))
    }
}

pub fn validate_ai_base_url(raw: &str) -> Result<String, AiError> {
    let normalized =
        normalize_base_url(raw).map_err(|e| AiError::InvalidInput(e.to_string()))?;
    let parsed = Url::parse(&normalized)
        .map_err(|err| AiError::InvalidInput(format!("AI Base URL 无效：{err}")))?;
    let scheme = parsed.scheme().to_ascii_lowercase();
    if scheme == "https" {
        return Ok(normalized);
    }
    if scheme == "http" {
        let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
        let clean_host = host.trim_start_matches('[').trim_end_matches(']');
        if matches!(clean_host, "localhost" | "127.0.0.1" | "::1") {
            return Ok(normalized);
        }
        return Err(AiError::InvalidInput(
            "远程 AI 接口必须使用 https://（仅本机回环地址允许 http://）。".into(),
        ));
    }
    Err(AiError::InvalidInput(
        "AI Base URL 仅支持 https:// 或本机 http://。".into(),
    ))
}

pub fn validate_wav_container(bytes: &[u8]) -> Result<(u32, usize), AiError> {
    if bytes.len() > MAX_WAV_BYTES {
        return Err(AiError::InvalidInput(
            "识别需要有效的 WAV 音频，单段不超过 8 MiB。".into(),
        ));
    }
    if bytes.len() < 46 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err(AiError::InvalidInput(
            "识别需要有效的 WAV 音频（缺少 RIFF/WAVE 头）。".into(),
        ));
    }
    let riff_size = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]) as usize;
    if riff_size != bytes.len() - 8 {
        return Err(AiError::InvalidInput("WAV 文件大小头信息不匹配。".into()));
    }

    let mut offset = 12usize;
    let mut has_format = false;
    let mut sample_rate = 0u32;

    while offset <= bytes.len().saturating_sub(8) {
        let chunk = &bytes[offset..offset + 4];
        let declared_size = u32::from_le_bytes([
            bytes[offset + 4],
            bytes[offset + 5],
            bytes[offset + 6],
            bytes[offset + 7],
        ]) as usize;
        let payload = offset + 8;
        if declared_size > bytes.len() - payload {
            return Err(AiError::InvalidInput("WAV 数据块越界。".into()));
        }
        if chunk == b"fmt " {
            if declared_size < 16 {
                return Err(AiError::InvalidInput("WAV fmt 块不完整。".into()));
            }
            let audio_format = u16::from_le_bytes([bytes[payload], bytes[payload + 1]]);
            let channels = u16::from_le_bytes([bytes[payload + 2], bytes[payload + 3]]);
            sample_rate = u32::from_le_bytes([
                bytes[payload + 4],
                bytes[payload + 5],
                bytes[payload + 6],
                bytes[payload + 7],
            ]);
            let bits_per_sample = u16::from_le_bytes([bytes[payload + 14], bytes[payload + 15]]);
            if audio_format != 1 || channels != 1 || bits_per_sample != 16 {
                return Err(AiError::InvalidInput(
                    "WAV 音频必须为单声道 PCM 16-bit 格式。".into(),
                ));
            }
            has_format = true;
        } else if chunk == b"data" {
            if !has_format || declared_size == 0 || !declared_size.is_multiple_of(2) {
                return Err(AiError::InvalidInput(
                    "WAV 音频缺少有效 fmt 块或 PCM data 块。".into(),
                ));
            }
            let samples = declared_size / 2;
            return Ok((sample_rate, samples));
        }

        let padding = declared_size % 2;
        offset = payload
            .checked_add(declared_size)
            .and_then(|v| v.checked_add(padding))
            .ok_or_else(|| AiError::InvalidInput("WAV 偏移溢出。".into()))?;
    }

    Err(AiError::InvalidInput("WAV 缺少 data 块。".into()))
}

fn check_error_envelope(obj: &serde_json::Map<String, Value>) -> Result<(), AiError> {
    if let Some(err_val) = obj.get("error") {
        if !err_val.is_null() {
            if err_val
                .get("code")
                .and_then(|v| v.as_str())
                .is_some_and(|code| code == "gateway_timeout_error")
            {
                return Err(AiError::Timeout("请求超时。请尝试更短的内容。".into()));
            }
            return Err(AiError::HttpStatus {
                status: 502,
                detail: "AI 服务返回错误响应。".into(),
            });
        }
    }
    Ok(())
}

fn map_http_status(status: u16) -> AiError {
    match status {
        300..=399 => AiError::HttpStatus {
            status,
            detail: "出于安全考虑，未跟随接口重定向。".into(),
        },
        400 | 422 => AiError::HttpStatus {
            status,
            detail: "服务未接受输入。请检查文件格式、链接或文本。".into(),
        },
        401 => AiError::HttpStatus {
            status,
            detail: "密钥无效或已过期，请在服务设置中更换。".into(),
        },
        402 => AiError::HttpStatus {
            status,
            detail: "账户余额不足。".into(),
        },
        403 => AiError::HttpStatus {
            status,
            detail: "服务拒绝访问。请检查接口权限或输入内容。".into(),
        },
        404 => AiError::HttpStatus {
            status,
            detail: "未找到内容或接口路径。".into(),
        },
        408 | 504 => AiError::Timeout("请求超时。请尝试更短的内容。".into()),
        413 => AiError::HttpStatus {
            status,
            detail: "输入超过服务大小限制。".into(),
        },
        429 => AiError::HttpStatus {
            status,
            detail: "达到调用频率或并发限制，请稍后再试。".into(),
        },
        500..=599 => AiError::HttpStatus {
            status,
            detail: "服务或上游平台暂不可用，请稍后再试。".into(),
        },
        _ => AiError::HttpStatus {
            status,
            detail: "请求未成功。".into(),
        },
    }
}

fn map_reqwest_error(err: reqwest::Error, secrets: &[&str]) -> AiError {
    if err.is_timeout() {
        return AiError::Timeout("请求超时。请尝试更短的内容。".into());
    }
    if err.is_redirect() {
        return AiError::HttpStatus {
            status: 302,
            detail: "出于安全考虑，未跟随接口重定向。".into(),
        };
    }
    let clean = redact_sensitive(&err.to_string(), secrets);
    AiError::Network(format!("无法连接 AI 服务：{clean}"))
}

#[derive(Debug, Deserialize)]
struct ChatCompletionResponse {
    choices: Vec<ChatChoice>,
}

#[derive(Debug, Deserialize)]
struct ChatChoice {
    message: ChatMessage,
    finish_reason: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ChatMessage {
    content: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AsrSegment {
    pub start: f64,
    pub end: Option<f64>,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AsrTranscription {
    pub text: String,
    pub segments: Vec<AsrSegment>,
}

fn parse_asr_time_seconds(obj: &serde_json::Map<String, Value>, ms_keys: &[&str], sec_keys: &[&str]) -> Option<f64> {
    for key in ms_keys {
        if let Some(v) = obj.get(*key).and_then(|v| v.as_f64()) {
            if v.is_finite() && v >= 0.0 {
                return Some(v / 1000.0);
            }
        }
    }
    for key in sec_keys {
        if let Some(val) = obj.get(*key) {
            if let Some(v) = val.as_f64() {
                if v.is_finite() && v >= 0.0 {
                    // Integer-heavy Chinese ASR gateways (e.g. Ali/Volcano) often put ms in begin_time/start_time
                    if (*key == "begin_time" || *key == "end_time") && val.is_i64() && v >= 1000.0 {
                        return Some(v / 1000.0);
                    }
                    return Some(v);
                }
            }
        }
    }
    None
}

fn parse_asr_transcription_value(val: &Value) -> Result<AsrTranscription, AiError> {
    let decoded: AsrResponse = serde_json::from_value(val.clone())
        .map_err(|_| AiError::MalformedResponse("语音转写响应缺少 text 字段。".into()))?;
    let mut segments = Vec::new();
    if let Some(obj) = val.as_object() {
        let arr = obj
            .get("segments")
            .or_else(|| obj.get("utterances"))
            .or_else(|| obj.get("sentences"))
            .and_then(|v| v.as_array());
        if let Some(items) = arr {
            for item in items {
                let Some(seg_obj) = item.as_object() else {
                    continue;
                };
                let seg_text = seg_obj
                    .get("text")
                    .or_else(|| seg_obj.get("utterance"))
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .unwrap_or("");
                if seg_text.is_empty() {
                    continue;
                }
                let Some(start) = parse_asr_time_seconds(
                    seg_obj,
                    &["start_ms", "begin_ms", "startTimeMs", "beginTimeMs"],
                    &["start", "start_time", "begin_time", "offset"],
                ) else {
                    continue;
                };
                let end = parse_asr_time_seconds(
                    seg_obj,
                    &["end_ms", "endTimeMs"],
                    &["end", "end_time"],
                );
                segments.push(AsrSegment {
                    start,
                    end: end.filter(|e| *e > start),
                    text: seg_text.to_string(),
                });
            }
        }
    }
    Ok(AsrTranscription {
        text: decoded.text.trim().to_string(),
        segments,
    })
}

#[derive(Debug, Deserialize)]
struct AsrResponse {
    text: String,
}
