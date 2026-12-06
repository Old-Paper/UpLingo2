mod keychain;
mod local_file;

use keychain::{KeychainBackend, KeychainLookupStatus, SystemKeychainBackend};
use local_file::{read_local_credentials, write_local_credentials, zeroize_string};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use thiserror::Error;

pub const DEFAULT_AI_BASE_URL: &str = "https://api.deepseek.com";
pub const DEFAULT_AI_MODEL: &str = "deepseek-flash";

pub const MAX_KEY_BYTES: usize = 1024;
pub const MAX_BASE_URL_BYTES: usize = 1024;
pub const MAX_MODEL_BYTES: usize = 128;
pub const LOCAL_FILE_NAME: &str = "credentials.json";
pub const MAX_LOCAL_PLAIN_BYTES: usize = 65_536;
#[cfg(windows)]
pub const MAX_WINDOWS_ENVELOPE_BYTES: usize = 131_072;

const ENV_MONID_API_KEY: &str = "MONID_API_KEY";
const ENV_TIKHUB_API_KEY: &str = "TIKHUB_API_KEY";
const ENV_DEEPSEEK_API_KEY: &str = "DEEPSEEK_API_KEY";
const ENV_OPENAI_API_KEY: &str = "OPENAI_API_KEY";
const ENV_AI_BASE_URL: &str = "INCHWISE_AI_BASE_URL";
const ENV_AI_MODEL: &str = "INCHWISE_AI_MODEL";
const ENV_DATA_SOURCE: &str = "INCHWISE_DATA_SOURCE";
const ENV_FEISHU_WEBHOOK: &str = "FEISHU_WEBHOOK";

const KEY_MONID: &str = "Monid";
const KEY_TIKHUB: &str = "TikHub";
const KEY_DEEPSEEK: &str = "DeepSeek";
const KEY_FEISHU_WEBHOOK: &str = "feishuWebhook";
const KEY_AI_BASE_URL: &str = "aiBaseUrl";
const KEY_AI_MODEL: &str = "aiModel";
const KEY_DATA_SOURCE: &str = "dataSource";

#[derive(Clone, PartialEq, Eq)]
pub struct SecretString(String);

impl SecretString {
    pub fn new(raw: String) -> Self {
        Self(raw)
    }

    pub fn expose_secret(&self) -> &str {
        &self.0
    }

    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

impl fmt::Debug for SecretString {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("[REDACTED]")
    }
}

impl fmt::Display for SecretString {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("[REDACTED]")
    }
}

impl Drop for SecretString {
    fn drop(&mut self) {
        zeroize_string(&mut self.0);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CredentialProvider {
    Monid,
    TikHub,
    DeepSeek,
    FeishuWebhook,
}

impl CredentialProvider {
    pub fn local_file_key(self) -> &'static str {
        match self {
            Self::Monid => KEY_MONID,
            Self::TikHub => KEY_TIKHUB,
            Self::DeepSeek => KEY_DEEPSEEK,
            Self::FeishuWebhook => KEY_FEISHU_WEBHOOK,
        }
    }

    pub fn keychain_account(self) -> &'static str {
        self.local_file_key()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CredentialSource {
    Environment,
    LocalFile,
    Keychain,
    Unconfigured,
    KeychainUnreadable,
    Isolated,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DataSourcePreference {
    #[default]
    Auto,
    Monid,
    TikHub,
}

impl DataSourcePreference {
    fn parse_opt(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "auto" => Some(Self::Auto),
            "monid" => Some(Self::Monid),
            "tikhub" => Some(Self::TikHub),
            _ => None,
        }
    }

    fn as_storage_str(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Monid => "monid",
            Self::TikHub => "tikhub",
        }
    }
}

#[derive(Clone)]
pub struct AiConfig {
    pub base_url: String,
    pub model: String,
    pub api_key: SecretString,
    pub key_source: CredentialSource,
}

impl fmt::Debug for AiConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AiConfig")
            .field("base_url", &self.base_url)
            .field("model", &self.model)
            .field("api_key", &self.api_key)
            .field("key_source", &self.key_source)
            .finish()
    }
}

#[derive(Clone)]
pub struct LoadedSecrets {
    pub monid_api_key: Option<SecretString>,
    pub tikhub_api_key: Option<SecretString>,
    pub ai_config: Option<AiConfig>,
    pub data_source: DataSourcePreference,
}

impl fmt::Debug for LoadedSecrets {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("LoadedSecrets")
            .field("monid_api_key", &self.monid_api_key)
            .field("tikhub_api_key", &self.tikhub_api_key)
            .field("ai_config", &self.ai_config)
            .field("data_source", &self.data_source)
            .finish()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCredentialStatus {
    pub configured: bool,
    pub source: CredentialSource,
    pub masked_preview: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiCredentialStatus {
    pub configured: bool,
    pub source: CredentialSource,
    pub masked_preview: Option<String>,
    pub base_url: String,
    pub base_url_from_env: bool,
    pub model: String,
    pub model_from_env: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialStatusSnapshot {
    pub monid: ProviderCredentialStatus,
    pub tikhub: ProviderCredentialStatus,
    pub ai: AiCredentialStatus,
    pub feishu: ProviderCredentialStatus,
    pub data_source: DataSourcePreference,
    pub data_source_from_env: bool,
    pub can_persist: bool,
    pub is_isolated_root: bool,
    pub uses_keychain: bool,
}

#[derive(Clone, Default, Deserialize)]
#[serde(tag = "action", content = "value", rename_all = "camelCase")]
pub enum SecretFieldUpdate {
    #[default]
    Unchanged,
    Set(String),
    Remove,
}

impl fmt::Debug for SecretFieldUpdate {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unchanged => f.write_str("Unchanged"),
            Self::Set(_) => f.write_str("Set([REDACTED])"),
            Self::Remove => f.write_str("Remove"),
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(tag = "action", content = "value", rename_all = "camelCase")]
pub enum TextFieldUpdate {
    #[default]
    Unchanged,
    Set(String),
    ResetDefault,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveCredentialsInput {
    pub monid_api_key: Option<SecretFieldUpdate>,
    pub tikhub_api_key: Option<SecretFieldUpdate>,
    pub ai_api_key: Option<SecretFieldUpdate>,
    #[serde(default)]
    pub feishu_webhook: Option<SecretFieldUpdate>,
    pub ai_base_url: Option<TextFieldUpdate>,
    pub ai_model: Option<TextFieldUpdate>,
    pub data_source: Option<DataSourcePreference>,
    pub prefer_local_file: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Error)]
#[serde(tag = "code", content = "detail", rename_all = "camelCase")]
pub enum CredentialError {
    #[error("missing API key for provider {0:?}")]
    MissingKey(CredentialProvider),
    #[error("invalid API key format for provider {0:?}")]
    InvalidKeyFormat(CredentialProvider),
    #[error("invalid AI configuration: {0}")]
    InvalidAiConfig(String),
    #[error("isolated credential store is read-only")]
    IsolatedReadOnly,
    #[error("refused to access symlinked credential path: {0}")]
    SymlinkRejected(String),
    #[error("insecure credential file permissions: {0}")]
    InsecurePermissions(String),
    #[error("keychain error: {0}")]
    Keychain(String),
    #[error("DPAPI error: {0}")]
    Dpapi(String),
    #[error("credential I/O error: {0}")]
    Io(String),
    #[error("invalid credential workspace root: {0}")]
    InvalidRoot(String),
}

#[derive(Clone)]
pub struct CredentialStoreOptions {
    pub root_dir: Option<PathBuf>,
    pub is_isolated_root: bool,
    pub allow_keychain: bool,
    pub env: BTreeMap<String, String>,
}

impl fmt::Debug for CredentialStoreOptions {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CredentialStoreOptions")
            .field("root_dir", &self.root_dir)
            .field("is_isolated_root", &self.is_isolated_root)
            .field("allow_keychain", &self.allow_keychain)
            .field("env_keys", &self.env.keys().collect::<Vec<_>>())
            .finish()
    }
}

pub struct CredentialStore {
    root_dir: Option<PathBuf>,
    is_isolated_root: bool,
    uses_keychain: bool,
    env: BTreeMap<String, String>,
    keychain: Arc<dyn KeychainBackend>,
    keychain_cache: Mutex<BTreeMap<CredentialProvider, SecretString>>,
}

impl fmt::Debug for CredentialStore {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CredentialStore")
            .field("root_dir", &self.root_dir)
            .field("is_isolated_root", &self.is_isolated_root)
            .field("uses_keychain", &self.uses_keychain)
            .field("env_keys", &self.env.keys().collect::<Vec<_>>())
            .field("keychain_cache", &"[REDACTED]")
            .finish()
    }
}

impl CredentialStore {
    pub fn for_app_paths(paths: &crate::AppPaths) -> Self {
        let mut env = BTreeMap::new();
        for var in [
            ENV_MONID_API_KEY,
            ENV_TIKHUB_API_KEY,
            ENV_DEEPSEEK_API_KEY,
            ENV_OPENAI_API_KEY,
            ENV_AI_BASE_URL,
            ENV_AI_MODEL,
            ENV_DATA_SOURCE,
            ENV_FEISHU_WEBHOOK,
        ] {
            if let Ok(val) = std::env::var(var) {
                env.insert(var.to_string(), val);
            }
        }
        Self::new(CredentialStoreOptions {
            root_dir: Some(paths.root_dir.clone()),
            is_isolated_root: paths.is_isolated_root,
            allow_keychain: !paths.is_isolated_root,
            env,
        })
    }

    pub fn with_env(
        root_dir: PathBuf,
        is_isolated_root: bool,
        allow_keychain: bool,
        env: BTreeMap<String, String>,
    ) -> Self {
        Self::new(CredentialStoreOptions {
            root_dir: Some(root_dir),
            is_isolated_root,
            allow_keychain,
            env,
        })
    }

    pub fn isolated_env_only(env: BTreeMap<String, String>) -> Self {
        Self::new(CredentialStoreOptions {
            root_dir: None,
            is_isolated_root: true,
            allow_keychain: false,
            env,
        })
    }

    pub fn new(options: CredentialStoreOptions) -> Self {
        Self::with_backend(options, Arc::new(SystemKeychainBackend))
    }

    fn with_backend(
        options: CredentialStoreOptions,
        keychain: Arc<dyn KeychainBackend>,
    ) -> Self {
        let uses_keychain =
            cfg!(target_os = "macos") && !options.is_isolated_root && options.allow_keychain;
        Self {
            root_dir: options.root_dir,
            is_isolated_root: options.is_isolated_root,
            uses_keychain,
            env: options.env,
            keychain,
            keychain_cache: Mutex::new(BTreeMap::new()),
        }
    }

    #[cfg(test)]
    fn with_test_keychain(
        root_dir: Option<PathBuf>,
        is_isolated_root: bool,
        allow_keychain: bool,
        force_keychain_on_any_os_for_test: bool,
        env: BTreeMap<String, String>,
        keychain: Arc<dyn KeychainBackend>,
    ) -> Self {
        let uses_keychain = if force_keychain_on_any_os_for_test {
            allow_keychain
        } else {
            cfg!(target_os = "macos") && !is_isolated_root && allow_keychain
        };
        Self {
            root_dir,
            is_isolated_root,
            uses_keychain,
            env,
            keychain,
            keychain_cache: Mutex::new(BTreeMap::new()),
        }
    }

    pub fn is_isolated_root(&self) -> bool {
        self.is_isolated_root
    }

    pub fn uses_keychain(&self) -> bool {
        self.uses_keychain
    }

    pub fn can_persist(&self) -> bool {
        self.root_dir.is_some() || self.uses_keychain
    }

    pub fn local_file_path(&self) -> Option<PathBuf> {
        self.root_dir.as_ref().map(|dir| dir.join(LOCAL_FILE_NAME))
    }

    fn effective_local_and_keychain(
        &self,
        mode_root: Option<&Path>,
    ) -> Result<(Option<PathBuf>, bool, bool), CredentialError> {
        match mode_root {
            Some(dir) => {
                let same_root = self.root_dir.as_deref() == Some(dir);
                let allow_kc = self.uses_keychain && !self.is_isolated_root && same_root;
                let effective_isolated = self.is_isolated_root || !same_root;
                let clean_root = self.validate_mode_root(dir, effective_isolated)?;
                Ok((
                    Some(clean_root.join(LOCAL_FILE_NAME)),
                    allow_kc,
                    effective_isolated,
                ))
            }
            None => Ok((
                self.local_file_path(),
                self.uses_keychain,
                self.is_isolated_root,
            )),
        }
    }

    fn validate_mode_root(
        &self,
        dir: &Path,
        effective_isolated: bool,
    ) -> Result<PathBuf, CredentialError> {
        let (proc_home, proc_appdata, proc_userprofile, proc_xdg) =
            crate::state::paths::env_roots_from_process();
        let home_dir = self.env.get("HOME").cloned().or(proc_home);
        let appdata_dir = self.env.get("APPDATA").cloned().or(proc_appdata);
        let userprofile_dir = self.env.get("USERPROFILE").cloned().or(proc_userprofile);
        let xdg_data_home = self.env.get("XDG_DATA_HOME").cloned().or(proc_xdg);

        let env_roots = crate::state::EnvRoots {
            home_dir: home_dir.as_deref(),
            appdata_dir: appdata_dir.as_deref(),
            userprofile_dir: userprofile_dir.as_deref(),
            xdg_data_home: xdg_data_home.as_deref(),
        };

        let clean_root = crate::state::validate_workspace_root(dir, effective_isolated, &env_roots)
            .map_err(|err| CredentialError::InvalidRoot(err.to_string()))?;

        // Even when `effective_isolated` is false (`dir == self.root_dir` on a non-isolated store),
        // never treat a filesystem root (`/` or `C:\`) as a valid credential root.
        let resolved_for_root_check = if clean_root.exists() {
            std::fs::canonicalize(&clean_root).unwrap_or_else(|_| clean_root.clone())
        } else if clean_root.is_absolute() {
            clean_root.clone()
        } else if let Ok(cwd) = std::env::current_dir() {
            cwd.join(&clean_root)
        } else {
            clean_root.clone()
        };
        let has_normal_component = resolved_for_root_check
            .components()
            .any(|c| matches!(c, std::path::Component::Normal(_)));
        if !has_normal_component {
            return Err(CredentialError::InvalidRoot(
                "credential workspace root must not be a filesystem root".into(),
            ));
        }

        Ok(clean_root)
    }

    fn env_key(&self, provider: CredentialProvider) -> Result<Option<SecretString>, CredentialError> {
        let candidates: &[&str] = match provider {
            CredentialProvider::Monid => &[ENV_MONID_API_KEY],
            CredentialProvider::TikHub => &[ENV_TIKHUB_API_KEY],
            CredentialProvider::DeepSeek => &[ENV_DEEPSEEK_API_KEY, ENV_OPENAI_API_KEY],
            CredentialProvider::FeishuWebhook => &[ENV_FEISHU_WEBHOOK],
        };
        for var in candidates {
            if let Some(raw) = self.env.get(*var) {
                if raw.trim().is_empty() {
                    continue;
                }
                let secret = normalize_provider_secret(provider, raw)?;
                return Ok(Some(secret));
            }
        }
        Ok(None)
    }

    fn env_ai_base_url(&self) -> Result<Option<String>, CredentialError> {
        let Some(raw) = self.env.get(ENV_AI_BASE_URL) else {
            return Ok(None);
        };
        if raw.trim().is_empty() {
            return Ok(None);
        }
        normalize_base_url(raw).map(Some)
    }

    fn env_ai_model(&self) -> Result<Option<String>, CredentialError> {
        let Some(raw) = self.env.get(ENV_AI_MODEL) else {
            return Ok(None);
        };
        if raw.trim().is_empty() {
            return Ok(None);
        }
        normalize_model(raw).map(Some)
    }

    fn env_data_source(&self) -> Option<DataSourcePreference> {
        self.env
            .get(ENV_DATA_SOURCE)
            .filter(|raw| !raw.trim().is_empty())
            .and_then(|raw| DataSourcePreference::parse_opt(raw))
    }

    fn read_local_map(
        file_path: Option<&Path>,
        is_isolated_root: bool,
    ) -> Result<Option<BTreeMap<String, String>>, CredentialError> {
        match file_path {
            Some(path) => read_local_credentials(path, is_isolated_root),
            None => Ok(None),
        }
    }

    fn local_key(
        local_map: Option<&BTreeMap<String, String>>,
        provider: CredentialProvider,
    ) -> Result<Option<SecretString>, CredentialError> {
        let Some(map) = local_map else {
            return Ok(None);
        };
        let Some(raw) = map.get(provider.local_file_key()) else {
            return Ok(None);
        };
        if raw.trim().is_empty() {
            return Ok(None);
        }
        let secret = normalize_provider_secret(provider, raw)?;
        Ok(Some(secret))
    }

    fn try_migrate_single_keychain_secret(
        &self,
        provider: CredentialProvider,
        secret: &SecretString,
    ) -> bool {
        if self.is_isolated_root {
            return false;
        }
        let Some(local_path) = self.local_file_path() else {
            return false;
        };
        let mut stored = match read_local_credentials(&local_path, false) {
            Ok(Some(map)) => map,
            Ok(None) => BTreeMap::new(),
            Err(_) => return false,
        };
        let key_name = provider.local_file_key();
        if !stored
            .get(key_name)
            .is_some_and(|raw| normalize_key(raw).is_some())
        {
            stored.insert(key_name.to_string(), secret.expose_secret().to_string());
            if write_local_credentials(&local_path, &stored, false).is_err() {
                return false;
            }
        }
        let _ = self.keychain.delete(provider);
        true
    }

    fn resolve_keychain_cached(
        &self,
        provider: CredentialProvider,
    ) -> Result<Option<(SecretString, CredentialSource)>, CredentialError> {
        if !self.uses_keychain {
            return Ok(None);
        }
        let mut cache = self
            .keychain_cache
            .lock()
            .map_err(|_| CredentialError::Keychain("keychain cache mutex poisoned".into()))?;
        if let Some(cached) = cache.get(&provider) {
            return Ok(Some((cached.clone(), CredentialSource::Keychain)));
        }
        match self.keychain.read(provider)? {
            Some(secret) => {
                if self.try_migrate_single_keychain_secret(provider, &secret) {
                    cache.remove(&provider);
                    return Ok(Some((secret, CredentialSource::LocalFile)));
                }
                cache.insert(provider, secret.clone());
                Ok(Some((secret, CredentialSource::Keychain)))
            }
            None => Ok(None),
        }
    }

    fn resolve_provider_key_with_map(
        &self,
        provider: CredentialProvider,
        local_map: Option<&BTreeMap<String, String>>,
        allow_keychain: bool,
    ) -> Result<Option<(SecretString, CredentialSource)>, CredentialError> {
        if let Some(secret) = self.env_key(provider)? {
            return Ok(Some((secret, CredentialSource::Environment)));
        }
        if let Some(secret) = Self::local_key(local_map, provider)? {
            return Ok(Some((secret, CredentialSource::LocalFile)));
        }
        if allow_keychain {
            if let Some((secret, source)) = self.resolve_keychain_cached(provider)? {
                return Ok(Some((secret, source)));
            }
        }
        Ok(None)
    }

    fn resolve_ai_base_url_with_map(
        &self,
        local_map: Option<&BTreeMap<String, String>>,
    ) -> Result<(String, bool), CredentialError> {
        if let Some(url) = self.env_ai_base_url()? {
            return Ok((url, true));
        }
        if let Some(raw) = local_map.and_then(|m| m.get(KEY_AI_BASE_URL)) {
            if !raw.trim().is_empty() {
                return Ok((normalize_base_url(raw)?, false));
            }
        }
        Ok((DEFAULT_AI_BASE_URL.to_string(), false))
    }

    fn resolve_ai_model_with_map(
        &self,
        local_map: Option<&BTreeMap<String, String>>,
    ) -> Result<(String, bool), CredentialError> {
        if let Some(model) = self.env_ai_model()? {
            return Ok((model, true));
        }
        if let Some(raw) = local_map.and_then(|m| m.get(KEY_AI_MODEL)) {
            if !raw.trim().is_empty() {
                return Ok((normalize_model(raw)?, false));
            }
        }
        Ok((DEFAULT_AI_MODEL.to_string(), false))
    }

    fn resolve_data_source_with_map(
        &self,
        local_map: Option<&BTreeMap<String, String>>,
    ) -> (DataSourcePreference, bool) {
        if let Some(pref) = self.env_data_source() {
            return (pref, true);
        }
        if let Some(pref) = local_map
            .and_then(|m| m.get(KEY_DATA_SOURCE))
            .filter(|raw| !raw.trim().is_empty())
            .and_then(|raw| DataSourcePreference::parse_opt(raw))
        {
            return (pref, false);
        }
        (DataSourcePreference::Auto, false)
    }

    pub fn load_secrets(&self, mode_root: Option<&Path>) -> Result<LoadedSecrets, CredentialError> {
        let (local_path, allow_keychain, effective_isolated) =
            self.effective_local_and_keychain(mode_root)?;
        let local_map = Self::read_local_map(local_path.as_deref(), effective_isolated)?;

        let monid_api_key = self
            .resolve_provider_key_with_map(
                CredentialProvider::Monid,
                local_map.as_ref(),
                allow_keychain,
            )?
            .map(|(s, _)| s);
        let tikhub_api_key = self
            .resolve_provider_key_with_map(
                CredentialProvider::TikHub,
                local_map.as_ref(),
                allow_keychain,
            )?
            .map(|(s, _)| s);

        let (base_url, _) = self.resolve_ai_base_url_with_map(local_map.as_ref())?;
        let (model, _) = self.resolve_ai_model_with_map(local_map.as_ref())?;
        let ai_config = self
            .resolve_provider_key_with_map(
                CredentialProvider::DeepSeek,
                local_map.as_ref(),
                allow_keychain,
            )?
            .map(|(api_key, key_source)| AiConfig {
                base_url,
                model,
                api_key,
                key_source,
            });

        let (data_source, _) = self.resolve_data_source_with_map(local_map.as_ref());
        Ok(LoadedSecrets {
            monid_api_key,
            tikhub_api_key,
            ai_config,
            data_source,
        })
    }

    pub fn resolve_tikhub_key(&self) -> Result<SecretString, CredentialError> {
        if let Some(secret) = self.env_key(CredentialProvider::TikHub)? {
            return Ok(secret);
        }
        let local_map =
            Self::read_local_map(self.local_file_path().as_deref(), self.is_isolated_root)?;
        self.resolve_provider_key_with_map(
            CredentialProvider::TikHub,
            local_map.as_ref(),
            self.uses_keychain,
        )?
        .map(|(secret, _)| secret)
        .ok_or(CredentialError::MissingKey(CredentialProvider::TikHub))
    }

    pub fn resolve_monid_key(&self) -> Result<SecretString, CredentialError> {
        if let Some(secret) = self.env_key(CredentialProvider::Monid)? {
            return Ok(secret);
        }
        let local_map =
            Self::read_local_map(self.local_file_path().as_deref(), self.is_isolated_root)?;
        self.resolve_provider_key_with_map(
            CredentialProvider::Monid,
            local_map.as_ref(),
            self.uses_keychain,
        )?
        .map(|(secret, _)| secret)
        .ok_or(CredentialError::MissingKey(CredentialProvider::Monid))
    }

    pub fn resolve_feishu_webhook(&self) -> Result<SecretString, CredentialError> {
        if let Some(secret) = self.env_key(CredentialProvider::FeishuWebhook)? {
            return Ok(secret);
        }
        let local_map =
            Self::read_local_map(self.local_file_path().as_deref(), self.is_isolated_root)?;
        self.resolve_provider_key_with_map(
            CredentialProvider::FeishuWebhook,
            local_map.as_ref(),
            self.uses_keychain,
        )?
        .map(|(secret, _)| secret)
        .ok_or(CredentialError::MissingKey(CredentialProvider::FeishuWebhook))
    }

    pub fn resolve_ai_config(&self) -> Result<AiConfig, CredentialError> {
        let local_map =
            Self::read_local_map(self.local_file_path().as_deref(), self.is_isolated_root)?;
        let (base_url, _) = self.resolve_ai_base_url_with_map(local_map.as_ref())?;
        let (model, _) = self.resolve_ai_model_with_map(local_map.as_ref())?;
        let (api_key, key_source) = self
            .resolve_provider_key_with_map(
                CredentialProvider::DeepSeek,
                local_map.as_ref(),
                self.uses_keychain,
            )?
            .ok_or(CredentialError::MissingKey(CredentialProvider::DeepSeek))?;
        Ok(AiConfig {
            base_url,
            model,
            api_key,
            key_source,
        })
    }

    pub fn resolve_data_source_preference(&self) -> DataSourcePreference {
        if let Some(pref) = self.env_data_source() {
            return pref;
        }
        let local_map =
            Self::read_local_map(self.local_file_path().as_deref(), self.is_isolated_root)
                .ok()
                .flatten();
        self.resolve_data_source_with_map(local_map.as_ref()).0
    }

    pub fn save_integration_credentials(
        &self,
        input: SaveCredentialsInput,
    ) -> Result<CredentialStatusSnapshot, CredentialError> {
        if !self.can_persist() {
            return Err(CredentialError::IsolatedReadOnly);
        }

        let validated_monid = validate_secret_update(
            input.monid_api_key.unwrap_or_default(),
            CredentialProvider::Monid,
        )?;
        let validated_tikhub = validate_secret_update(
            input.tikhub_api_key.unwrap_or_default(),
            CredentialProvider::TikHub,
        )?;
        let validated_ai_key = validate_secret_update(
            input.ai_api_key.unwrap_or_default(),
            CredentialProvider::DeepSeek,
        )?;
        let validated_feishu = validate_secret_update(
            input.feishu_webhook.unwrap_or_default(),
            CredentialProvider::FeishuWebhook,
        )?;
        let validated_base_url = match input.ai_base_url.unwrap_or_default() {
            TextFieldUpdate::Unchanged => ValidatedText::Unchanged,
            TextFieldUpdate::Set(raw) => ValidatedText::Set(normalize_base_url(&raw)?),
            TextFieldUpdate::ResetDefault => ValidatedText::ResetDefault,
        };
        let validated_model = match input.ai_model.unwrap_or_default() {
            TextFieldUpdate::Unchanged => ValidatedText::Unchanged,
            TextFieldUpdate::Set(raw) => ValidatedText::Set(normalize_model(&raw)?),
            TextFieldUpdate::ResetDefault => ValidatedText::ResetDefault,
        };

        let prefer_local = input.prefer_local_file.unwrap_or(true);
        if !prefer_local && !self.uses_keychain {
            return Err(CredentialError::IsolatedReadOnly);
        }

        let mut cache = self
            .keychain_cache
            .lock()
            .map_err(|_| CredentialError::Keychain("keychain cache mutex poisoned".into()))?;

        let local_path = self.local_file_path();
        let mut stored = match local_path.as_deref() {
            Some(path) => read_local_credentials(path, self.is_isolated_root)?.unwrap_or_default(),
            None => BTreeMap::new(),
        };

        let secret_updates = [
            (CredentialProvider::Monid, validated_monid),
            (CredentialProvider::TikHub, validated_tikhub),
            (CredentialProvider::DeepSeek, validated_ai_key),
            (CredentialProvider::FeishuWebhook, validated_feishu),
        ];

        for (provider, update) in &secret_updates {
            let key_name = provider.local_file_key().to_string();
            match update {
                ValidatedSecret::Unchanged => {}
                ValidatedSecret::Set(secret) => {
                    if prefer_local && local_path.is_some() {
                        stored.insert(key_name, secret.expose_secret().to_string());
                    } else {
                        stored.remove(&key_name);
                    }
                }
                ValidatedSecret::Remove => {
                    stored.remove(&key_name);
                }
            }
        }

        match validated_base_url {
            ValidatedText::Unchanged => {}
            ValidatedText::Set(url) => {
                stored.insert(KEY_AI_BASE_URL.to_string(), url);
            }
            ValidatedText::ResetDefault => {
                stored.remove(KEY_AI_BASE_URL);
            }
        }

        match validated_model {
            ValidatedText::Unchanged => {}
            ValidatedText::Set(model) => {
                stored.insert(KEY_AI_MODEL.to_string(), model);
            }
            ValidatedText::ResetDefault => {
                stored.remove(KEY_AI_MODEL);
            }
        }

        if let Some(pref) = input.data_source {
            match pref {
                DataSourcePreference::Auto => {
                    stored.remove(KEY_DATA_SOURCE);
                }
                DataSourcePreference::Monid | DataSourcePreference::TikHub => {
                    stored.insert(
                        KEY_DATA_SOURCE.to_string(),
                        pref.as_storage_str().to_string(),
                    );
                }
            }
        }

        if let Some(path) = local_path.as_deref() {
            write_local_credentials(path, &stored, self.is_isolated_root)?;
        }

        if self.uses_keychain {
            for (provider, update) in &secret_updates {
                match update {
                    ValidatedSecret::Unchanged => {}
                    ValidatedSecret::Set(secret) => {
                        if prefer_local && local_path.is_some() {
                            let _ = self.keychain.delete(*provider);
                            cache.remove(provider);
                        } else {
                            self.keychain.save(*provider, secret)?;
                            cache.insert(*provider, secret.clone());
                        }
                    }
                    ValidatedSecret::Remove => {
                        self.keychain.delete(*provider)?;
                        cache.remove(provider);
                    }
                }
            }
        }

        Ok(self.masked_status_with_map_and_cache(Some(&stored), &mut cache))
    }

    pub fn masked_status(&self) -> CredentialStatusSnapshot {
        let local_map =
            Self::read_local_map(self.local_file_path().as_deref(), self.is_isolated_root)
                .ok()
                .flatten();
        let mut cache = match self.keychain_cache.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        self.masked_status_with_map_and_cache(local_map.as_ref(), &mut cache)
    }

    fn masked_status_with_map_and_cache(
        &self,
        local_map: Option<&BTreeMap<String, String>>,
        cache: &mut BTreeMap<CredentialProvider, SecretString>,
    ) -> CredentialStatusSnapshot {
        let monid = self.provider_status(CredentialProvider::Monid, local_map, cache);
        let tikhub = self.provider_status(CredentialProvider::TikHub, local_map, cache);
        let ai_provider = self.provider_status(CredentialProvider::DeepSeek, local_map, cache);
        let feishu = self.provider_status(CredentialProvider::FeishuWebhook, local_map, cache);

        let (base_url, base_url_from_env) = self
            .resolve_ai_base_url_with_map(local_map)
            .unwrap_or_else(|_| (DEFAULT_AI_BASE_URL.to_string(), false));
        let (model, model_from_env) = self
            .resolve_ai_model_with_map(local_map)
            .unwrap_or_else(|_| (DEFAULT_AI_MODEL.to_string(), false));
        let (data_source, data_source_from_env) = self.resolve_data_source_with_map(local_map);

        CredentialStatusSnapshot {
            monid,
            tikhub,
            ai: AiCredentialStatus {
                configured: ai_provider.configured,
                source: ai_provider.source,
                masked_preview: ai_provider.masked_preview,
                base_url,
                base_url_from_env,
                model,
                model_from_env,
            },
            feishu,
            data_source,
            data_source_from_env,
            can_persist: self.can_persist(),
            is_isolated_root: self.is_isolated_root,
            uses_keychain: self.uses_keychain,
        }
    }

    fn provider_status(
        &self,
        provider: CredentialProvider,
        local_map: Option<&BTreeMap<String, String>>,
        cache: &mut BTreeMap<CredentialProvider, SecretString>,
    ) -> ProviderCredentialStatus {
        if let Ok(Some(secret)) = self.env_key(provider) {
            return ProviderCredentialStatus {
                configured: true,
                source: CredentialSource::Environment,
                masked_preview: Some(mask_secret(secret.expose_secret())),
            };
        }
        if let Ok(Some(secret)) = Self::local_key(local_map, provider) {
            return ProviderCredentialStatus {
                configured: true,
                source: CredentialSource::LocalFile,
                masked_preview: Some(mask_secret(secret.expose_secret())),
            };
        }
        if !self.uses_keychain {
            let source = if self.local_file_path().is_none() {
                CredentialSource::Isolated
            } else {
                CredentialSource::Unconfigured
            };
            return ProviderCredentialStatus {
                configured: false,
                source,
                masked_preview: None,
            };
        }

        // CRITICAL: Uses existence-only check (no kSecReturnData) so macOS never prompts here.
        match self.keychain.exists(provider) {
            KeychainLookupStatus::Present => ProviderCredentialStatus {
                configured: true,
                source: CredentialSource::Keychain,
                masked_preview: cache
                    .get(&provider)
                    .map(|s| mask_secret(s.expose_secret())),
            },
            KeychainLookupStatus::NotFound => {
                cache.remove(&provider);
                ProviderCredentialStatus {
                    configured: false,
                    source: CredentialSource::Unconfigured,
                    masked_preview: None,
                }
            }
            KeychainLookupStatus::Unreadable => ProviderCredentialStatus {
                configured: false,
                source: CredentialSource::KeychainUnreadable,
                masked_preview: None,
            },
        }
    }

    pub fn migrate_keychain_to_local_file(
        &self,
    ) -> Result<Vec<CredentialProvider>, CredentialError> {
        if !self.uses_keychain || self.local_file_path().is_none() {
            return Ok(Vec::new());
        }

        let mut cache = self
            .keychain_cache
            .lock()
            .map_err(|_| CredentialError::Keychain("keychain cache mutex poisoned".into()))?;
        let local_path = self
            .local_file_path()
            .ok_or(CredentialError::IsolatedReadOnly)?;
        let mut stored =
            read_local_credentials(&local_path, self.is_isolated_root)?.unwrap_or_default();
        let mut migrated = Vec::new();

        for provider in [
            CredentialProvider::Monid,
            CredentialProvider::TikHub,
            CredentialProvider::DeepSeek,
            CredentialProvider::FeishuWebhook,
        ] {
            let key_name = provider.local_file_key();
            if stored
                .get(key_name)
                .is_some_and(|raw| normalize_provider_secret(provider, raw).is_ok())
            {
                continue;
            }
            if self.keychain.exists(provider) != KeychainLookupStatus::Present {
                continue;
            }
            let secret = match cache.get(&provider).cloned() {
                Some(s) => s,
                None => match self.keychain.read(provider)? {
                    Some(s) => s,
                    None => continue,
                },
            };
            stored.insert(key_name.to_string(), secret.expose_secret().to_string());
            migrated.push(provider);
        }

        if !migrated.is_empty() {
            write_local_credentials(&local_path, &stored, self.is_isolated_root)?;
            for provider in &migrated {
                let _ = self.keychain.delete(*provider);
                cache.remove(provider);
            }
        }

        Ok(migrated)
    }
}

enum ValidatedSecret {
    Unchanged,
    Set(SecretString),
    Remove,
}

enum ValidatedText {
    Unchanged,
    Set(String),
    ResetDefault,
}

fn normalize_provider_secret(
    provider: CredentialProvider,
    raw: &str,
) -> Result<SecretString, CredentialError> {
    if provider == CredentialProvider::FeishuWebhook {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.len() > MAX_KEY_BYTES {
            return Err(CredentialError::InvalidKeyFormat(provider));
        }
        let parsed =
            reqwest::Url::parse(trimmed).map_err(|_| CredentialError::InvalidKeyFormat(provider))?;
        let is_loopback = parsed.host_str().is_some_and(|h| {
            h.eq_ignore_ascii_case("localhost")
                || h.trim_start_matches('[')
                    .trim_end_matches(']')
                    .parse::<std::net::IpAddr>()
                    .is_ok_and(|ip| ip.is_loopback())
        });
        let valid_scheme =
            parsed.scheme() == "https" || (parsed.scheme() == "http" && is_loopback);
        if !valid_scheme || parsed.host_str().is_none() || !parsed.username().is_empty() {
            return Err(CredentialError::InvalidKeyFormat(provider));
        }
        return Ok(SecretString::new(trimmed.to_string()));
    }
    normalize_key(raw).ok_or(CredentialError::InvalidKeyFormat(provider))
}

fn validate_secret_update(
    update: SecretFieldUpdate,
    provider: CredentialProvider,
) -> Result<ValidatedSecret, CredentialError> {
    match update {
        SecretFieldUpdate::Unchanged => Ok(ValidatedSecret::Unchanged),
        SecretFieldUpdate::Set(raw) => {
            let secret = normalize_provider_secret(provider, &raw)?;
            Ok(ValidatedSecret::Set(secret))
        }
        SecretFieldUpdate::Remove => Ok(ValidatedSecret::Remove),
    }
}

pub fn normalize_key(raw: &str) -> Option<SecretString> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_KEY_BYTES {
        return None;
    }
    if !trimmed.bytes().all(|b| (33..=126).contains(&b)) {
        return None;
    }
    Some(SecretString::new(trimmed.to_string()))
}

pub fn normalize_base_url(raw: &str) -> Result<String, CredentialError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_BASE_URL_BYTES {
        return Err(CredentialError::InvalidAiConfig(
            "base URL must be 1..=1024 characters".into(),
        ));
    }
    if trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(CredentialError::InvalidAiConfig(
            "base URL must not contain whitespace or control characters".into(),
        ));
    }

    let (scheme, rest) = if let Some(rest) = trimmed.strip_prefix("https://") {
        ("https://", rest)
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        ("http://", rest)
    } else if trimmed
        .get(..8)
        .is_some_and(|p| p.eq_ignore_ascii_case("https://"))
    {
        ("https://", &trimmed[8..])
    } else if trimmed
        .get(..7)
        .is_some_and(|p| p.eq_ignore_ascii_case("http://"))
    {
        ("http://", &trimmed[7..])
    } else {
        return Err(CredentialError::InvalidAiConfig(
            "base URL must use http:// or https://".into(),
        ));
    };

    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    if authority.is_empty() {
        return Err(CredentialError::InvalidAiConfig(
            "base URL must include a non-empty host".into(),
        ));
    }
    if authority.contains('@') {
        return Err(CredentialError::InvalidAiConfig(
            "base URL must not contain userinfo".into(),
        ));
    }

    let host_ok = if authority.starts_with('[') {
        if let Some(close) = authority.find(']') {
            let ipv6 = &authority[1..close];
            let suffix = &authority[close + 1..];
            !ipv6.is_empty()
                && (suffix.is_empty()
                    || suffix
                        .strip_prefix(':')
                        .is_some_and(|p| p.parse::<u16>().is_ok_and(|port| port > 0)))
        } else {
            false
        }
    } else if let Some((host, port)) = authority.rsplit_once(':') {
        !host.is_empty()
            && !host.contains(':')
            && port.parse::<u16>().is_ok_and(|p| p > 0)
    } else {
        !authority.is_empty()
    };

    if !host_ok {
        return Err(CredentialError::InvalidAiConfig(
            "base URL has an invalid host or port".into(),
        ));
    }

    let tail = &rest[authority_end..];
    if tail.contains('?') || tail.contains('#') {
        return Err(CredentialError::InvalidAiConfig(
            "base URL must not contain query parameters or fragments".into(),
        ));
    }

    let cleaned_tail = tail.trim_end_matches('/');
    Ok(format!("{scheme}{authority}{cleaned_tail}"))
}

pub fn normalize_model(raw: &str) -> Result<String, CredentialError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_MODEL_BYTES {
        return Err(CredentialError::InvalidAiConfig(
            "AI model must be 1..=128 characters".into(),
        ));
    }
    if trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(CredentialError::InvalidAiConfig(
            "AI model must not contain whitespace or control characters".into(),
        ));
    }
    Ok(trimmed.to_string())
}

pub fn mask_secret(raw: &str) -> String {
    if !raw.is_ascii() {
        return "****".to_string();
    }
    let len = raw.len();
    if len <= 8 {
        return "****".to_string();
    }
    if len <= 12 {
        return format!("****{}", &raw[len - 2..]);
    }
    const KNOWN_PREFIXES: &[&str] = &["monid_live_", "monid_test_", "sk-proj-", "sk-", "tk_"];
    for prefix in KNOWN_PREFIXES {
        if raw.starts_with(prefix) && len >= prefix.len() + 9 {
            return format!("{prefix}...{}", &raw[len - 4..]);
        }
    }
    format!("{}...{}", &raw[..3], &raw[len - 4..])
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_test_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "inchwise_cred_test_{tag}_{}_{}",
            std::process::id(),
            nanos
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[derive(Default)]
    struct MockKeychain {
        items: Mutex<BTreeMap<CredentialProvider, String>>,
        unreadable: Mutex<bool>,
        exists_calls: AtomicUsize,
        read_calls: AtomicUsize,
        save_calls: AtomicUsize,
        delete_calls: AtomicUsize,
    }

    impl MockKeychain {
        fn with_items(items: Vec<(CredentialProvider, &str)>) -> Arc<Self> {
            let mut map = BTreeMap::new();
            for (k, v) in items {
                map.insert(k, v.to_string());
            }
            Arc::new(Self {
                items: Mutex::new(map),
                ..Self::default()
            })
        }

        fn total_calls(&self) -> usize {
            self.exists_calls.load(Ordering::SeqCst)
                + self.read_calls.load(Ordering::SeqCst)
                + self.save_calls.load(Ordering::SeqCst)
                + self.delete_calls.load(Ordering::SeqCst)
        }
    }

    impl KeychainBackend for MockKeychain {
        fn exists(&self, provider: CredentialProvider) -> KeychainLookupStatus {
            self.exists_calls.fetch_add(1, Ordering::SeqCst);
            if *self.unreadable.lock().unwrap() {
                return KeychainLookupStatus::Unreadable;
            }
            if self.items.lock().unwrap().contains_key(&provider) {
                KeychainLookupStatus::Present
            } else {
                KeychainLookupStatus::NotFound
            }
        }

        fn read(
            &self,
            provider: CredentialProvider,
        ) -> Result<Option<SecretString>, CredentialError> {
            self.read_calls.fetch_add(1, Ordering::SeqCst);
            if *self.unreadable.lock().unwrap() {
                return Err(CredentialError::Keychain("mock locked".into()));
            }
            let guard = self.items.lock().unwrap();
            match guard.get(&provider) {
                Some(raw) => Ok(Some(
                    normalize_key(raw).ok_or(CredentialError::InvalidKeyFormat(provider))?,
                )),
                None => Ok(None),
            }
        }

        fn save(
            &self,
            provider: CredentialProvider,
            secret: &SecretString,
        ) -> Result<(), CredentialError> {
            self.save_calls.fetch_add(1, Ordering::SeqCst);
            self.items
                .lock()
                .unwrap()
                .insert(provider, secret.expose_secret().to_string());
            Ok(())
        }

        fn delete(&self, provider: CredentialProvider) -> Result<(), CredentialError> {
            self.delete_calls.fetch_add(1, Ordering::SeqCst);
            self.items.lock().unwrap().remove(&provider);
            Ok(())
        }
    }

    #[test]
    fn key_normalization_and_validation_rules() {
        assert_eq!(
            normalize_key("  monid_live_mock_placeholder_0123  ")
                .unwrap()
                .expose_secret(),
            "monid_live_mock_placeholder_0123"
        );
        assert!(normalize_key("").is_none());
        assert!(normalize_key("   \t\n  ").is_none());
        assert!(normalize_key("Bearer sk-1234567890").is_none());
        assert!(normalize_key("abc def").is_none());
        assert!(normalize_key("abc\0def").is_none());
        assert!(normalize_key("密钥123").is_none());
        assert!(normalize_key(&"a".repeat(1024)).is_some());
        assert!(normalize_key(&"a".repeat(1025)).is_none());

        assert_eq!(
            normalize_base_url(" https://api.openai.com/v1/ ").unwrap(),
            "https://api.openai.com/v1"
        );
        assert_eq!(
            normalize_base_url("http://127.0.0.1:8080/").unwrap(),
            "http://127.0.0.1:8080"
        );
        assert_eq!(
            normalize_base_url("http://[::1]:11434/v1/").unwrap(),
            "http://[::1]:11434/v1"
        );
        assert!(normalize_base_url("").is_err());
        assert!(normalize_base_url("ftp://example.com").is_err());
        assert!(normalize_base_url("https://").is_err());
        assert!(normalize_base_url("https://user:pass@api.deepseek.com").is_err());
        assert!(normalize_base_url("https://api.deepseek.com/a b").is_err());
        assert!(normalize_base_url("https://api.deepseek.com?x=1").is_err());

        assert_eq!(normalize_model(" gpt-4o-mini ").unwrap(), "gpt-4o-mini");
        assert!(normalize_model("").is_err());
        assert!(normalize_model("gpt 4o").is_err());
        assert!(normalize_model(&"m".repeat(129)).is_err());
    }

    #[test]
    fn mask_secret_and_zero_leak_debug_display() {
        assert_eq!(mask_secret("12345678"), "****");
        assert_eq!(mask_secret("123456789"), "****89");
        assert_eq!(mask_secret("123456789012"), "****12");
        assert_eq!(
            mask_secret("monid_live_mock_placeholder_6666"),
            "monid_live_...6666"
        );
        assert_eq!(mask_secret("sk-proj-mock-placeholder-0001"), "sk-proj-...0001");
        assert_eq!(mask_secret("sk-1234567890abcd"), "sk-...abcd");
        assert_eq!(mask_secret("abcdefghijklm"), "abc...jklm");

        let secret_val = "monid_live_mock_placeholder_9901";
        let secret = SecretString::new(secret_val.to_string());
        assert_eq!(format!("{secret:?}"), "[REDACTED]");
        assert_eq!(format!("{secret}"), "[REDACTED]");

        let loaded = LoadedSecrets {
            monid_api_key: Some(SecretString::new(secret_val.to_string())),
            tikhub_api_key: Some(SecretString::new("tk_SECRET_TIKHUB_KEY_XYZ".to_string())),
            ai_config: Some(AiConfig {
                base_url: "https://api.deepseek.com".into(),
                model: "deepseek-flash".into(),
                api_key: SecretString::new("sk-SECRET_AI_KEY_12345".into()),
                key_source: CredentialSource::LocalFile,
            }),
            data_source: DataSourcePreference::Monid,
        };
        let dbg = format!("{loaded:?}");
        assert!(dbg.contains("[REDACTED]"));
        assert!(!dbg.contains("mock_placeholder_9901"));
        assert!(!dbg.contains("SECRET_TIKHUB"));
        assert!(!dbg.contains("SECRET_AI_KEY"));

        let err = CredentialError::InvalidKeyFormat(CredentialProvider::Monid);
        assert!(!format!("{err:?}").contains(secret_val));
    }

    #[test]
    fn precedence_env_over_local_over_keychain_and_partial_ai_overrides() {
        let tmp = make_temp_test_dir("precedence");
        let root = tmp.join("ws");

        let keychain = MockKeychain::with_items(vec![
            (CredentialProvider::Monid, "monid_live_mock_placeholder_1111"),
            (CredentialProvider::TikHub, "tikhub_keychain_2222"),
            (CredentialProvider::DeepSeek, "sk-keychain-33334444"),
        ]);

        // 1. Seed local file with TikHub + DeepSeek + custom base_url
        // On Windows OpenSSH S4U sessions, CurrentUser DPAPI lacks LSA password credentials,
        // so use isolated local-storage mode for this mock-keychain precedence test.
        let use_isolated_storage_for_test = cfg!(windows);
        let writer = CredentialStore::with_test_keychain(
            Some(root.clone()),
            use_isolated_storage_for_test,
            true,
            true,
            BTreeMap::new(),
            keychain.clone(),
        );
        writer
            .save_integration_credentials(SaveCredentialsInput {
                tikhub_api_key: Some(SecretFieldUpdate::Set("tikhub_local_55556666".into())),
                ai_api_key: Some(SecretFieldUpdate::Set("sk-local-77778888".into())),
                ai_base_url: Some(TextFieldUpdate::Set("https://proxy.example.com/v1/".into())),
                data_source: Some(DataSourcePreference::TikHub),
                prefer_local_file: Some(true),
                ..Default::default()
            })
            .unwrap();

        // Check status without env: Monid -> Keychain (no read_calls triggered!), TikHub -> LocalFile, AI -> LocalFile
        let status_no_env = writer.masked_status();
        assert_eq!(status_no_env.monid.source, CredentialSource::Keychain);
        assert!(status_no_env.monid.configured);
        assert_eq!(status_no_env.monid.masked_preview, None);
        assert_eq!(keychain.read_calls.load(Ordering::SeqCst), 0);
        assert_eq!(status_no_env.tikhub.source, CredentialSource::LocalFile);
        assert_eq!(
            status_no_env.tikhub.masked_preview.as_deref(),
            Some("tik...6666")
        );
        assert_eq!(status_no_env.ai.base_url, "https://proxy.example.com/v1");
        assert_eq!(status_no_env.ai.model, DEFAULT_AI_MODEL);
        assert_eq!(status_no_env.data_source, DataSourcePreference::TikHub);

        // 2. Env overrides + blank DEEPSEEK_API_KEY falling through to OPENAI_API_KEY + partial INCHWISE_AI_MODEL
        let mut env = BTreeMap::new();
        env.insert("MONID_API_KEY".into(), "  monid_live_mock_placeholder_9900  ".into());
        env.insert("DEEPSEEK_API_KEY".into(), "   \n ".into());
        env.insert("OPENAI_API_KEY".into(), "sk-openai-env-123456".into());
        env.insert("INCHWISE_AI_MODEL".into(), "custom-model-v4".into());

        let reader = CredentialStore::with_test_keychain(
            Some(root.clone()),
            use_isolated_storage_for_test,
            true,
            true,
            env,
            keychain.clone(),
        );
        let loaded = reader.load_secrets(None).unwrap();
        assert_eq!(
            loaded.monid_api_key.as_ref().unwrap().expose_secret(),
            "monid_live_mock_placeholder_9900"
        );
        assert_eq!(
            loaded.tikhub_api_key.as_ref().unwrap().expose_secret(),
            "tikhub_local_55556666"
        );
        let ai = loaded.ai_config.as_ref().unwrap();
        assert_eq!(ai.api_key.expose_secret(), "sk-openai-env-123456");
        assert_eq!(ai.key_source, CredentialSource::Environment);
        assert_eq!(ai.base_url, "https://proxy.example.com/v1");
        assert_eq!(ai.model, "custom-model-v4");

        // Monid key from Keychain is resolved when Env & Local are absent, and cached in-process
        let kc_only = CredentialStore::with_test_keychain(
            Some(tmp.join("empty_ws")),
            false,
            true,
            true,
            BTreeMap::new(),
            keychain.clone(),
        );
        assert_eq!(
            kc_only.resolve_monid_key().unwrap().expose_secret(),
            "monid_live_mock_placeholder_1111"
        );
        assert_eq!(
            kc_only.resolve_monid_key().unwrap().expose_secret(),
            "monid_live_mock_placeholder_1111"
        );
        assert_eq!(keychain.read_calls.load(Ordering::SeqCst), 1);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn isolated_root_disables_keychain_and_preserves_swift_flat_json_compat() {
        let tmp = make_temp_test_dir("isolation_and_compat");
        // [FORK-FIX]: exercise native Unicode paths during DPAPI round trips.
        let isolated = tmp.join("积微 测试隔离区");
        let keychain = MockKeychain::with_items(vec![
            (CredentialProvider::Monid, "monid_live_mock_placeholder_9902"),
            (CredentialProvider::TikHub, "tikhub_should_never_read"),
        ]);

        let store = CredentialStore::with_test_keychain(
            Some(isolated.clone()),
            true,
            true, // even if caller asks for allow_keychain=true, is_isolated_root=true forces false!
            false,
            BTreeMap::new(),
            keychain.clone(),
        );
        assert!(!store.uses_keychain());
        assert!(
            !CredentialStore::with_env(isolated.clone(), true, true, BTreeMap::new())
                .uses_keychain()
        );
        assert!(store.is_isolated_root());
        assert!(store.can_persist());
        assert_eq!(
            store.resolve_monid_key(),
            Err(CredentialError::MissingKey(CredentialProvider::Monid))
        );
        assert_eq!(keychain.total_calls(), 0);

        // Save in isolated root writes <isolated>/credentials.json without touching keychain
        store
            .save_integration_credentials(SaveCredentialsInput {
                tikhub_api_key: Some(SecretFieldUpdate::Set("tikhub_iso_123456789".into())),
                ai_api_key: Some(SecretFieldUpdate::Set("sk-iso-1234567890".into())),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(keychain.total_calls(), 0);
        assert!(isolated.join("credentials.json").exists());

        // On Unix, verify flat [String: String] JSON compatible with Swift IntegrationCredentials.swift
        // and unknown string key preservation; on Windows verify DPAPI envelope format!
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let meta = std::fs::metadata(isolated.join("credentials.json")).unwrap();
            assert_eq!(meta.permissions().mode() & 0o777, 0o600);

            let raw = std::fs::read_to_string(isolated.join("credentials.json")).unwrap();
            let mut decoded: BTreeMap<String, String> = serde_json::from_str(&raw).unwrap();
            assert_eq!(decoded.get("TikHub").unwrap(), "tikhub_iso_123456789");
            assert_eq!(decoded.get("DeepSeek").unwrap(), "sk-iso-1234567890");
            decoded.insert("LegacyExtra".into(), "keep-me".into());
            let mut updated = serde_json::to_vec_pretty(&decoded).unwrap();
            updated.push(b'\n');
            std::fs::write(isolated.join("credentials.json"), updated).unwrap();
            std::fs::set_permissions(
                isolated.join("credentials.json"),
                std::fs::Permissions::from_mode(0o600),
            )
            .unwrap();

            // Remove TikHub & AI, verify LegacyExtra stays and file remains valid [String: String]
            store
                .save_integration_credentials(SaveCredentialsInput {
                    tikhub_api_key: Some(SecretFieldUpdate::Remove),
                    ai_api_key: Some(SecretFieldUpdate::Remove),
                    ..Default::default()
                })
                .unwrap();
            let after: BTreeMap<String, String> = serde_json::from_str(
                &std::fs::read_to_string(isolated.join("credentials.json")).unwrap(),
            )
            .unwrap();
            assert_eq!(after.get("LegacyExtra").map(String::as_str), Some("keep-me"));
            assert!(!after.contains_key("TikHub"));

            // Remove LegacyExtra manually & save empty -> unlinks file
            write_local_credentials(&isolated.join("credentials.json"), &BTreeMap::new(), true)
                .unwrap();
            assert!(!isolated.join("credentials.json").exists());
        }

        #[cfg(windows)]
        {
            let raw = std::fs::read_to_string(isolated.join("credentials.json")).unwrap();
            assert!(!raw.contains("tikhub_iso_123456789"));
            assert!(!raw.contains("sk-iso-1234567890"));
            assert!(
                raw.contains("\"dpapi-user-v1\"") || raw.contains("\"dpapi-machine-isolated-v1\"")
            );

            // Reload fresh store from disk to verify real DPAPI CryptUnprotectData round-trip
            let reloaded = CredentialStore::with_env(isolated.clone(), true, false, BTreeMap::new());
            assert_eq!(
                reloaded.resolve_tikhub_key().unwrap().expose_secret(),
                "tikhub_iso_123456789"
            );
            assert_eq!(
                reloaded.resolve_ai_config().unwrap().api_key.expose_secret(),
                "sk-iso-1234567890"
            );

            // Anti-downgrade check: non-isolated store (is_isolated_root == false) MUST reject
            // any dpapi-machine-isolated-v1 envelope.
            if raw.contains("\"dpapi-machine-isolated-v1\"") {
                let prod_store =
                    CredentialStore::with_env(isolated.clone(), false, false, BTreeMap::new());
                assert!(matches!(
                    prod_store.resolve_tikhub_key(),
                    Err(CredentialError::Dpapi(_))
                ));
            }

            // Production path (is_isolated_root == false) must NEVER downgrade to LocalMachine
            // when CurrentUser fails (e.g. under OpenSSH S4U).
            let mut synthetic_isolated_env: serde_json::Value =
                serde_json::from_str(&raw).unwrap();
            synthetic_isolated_env["scheme"] =
                serde_json::Value::String("dpapi-machine-isolated-v1".into());
            let anti_downgrade_dir = tmp.join("anti_downgrade");
            std::fs::create_dir_all(&anti_downgrade_dir).unwrap();
            std::fs::write(
                anti_downgrade_dir.join("credentials.json"),
                serde_json::to_vec(&synthetic_isolated_env).unwrap(),
            )
            .unwrap();
            let prod_anti_downgrade =
                CredentialStore::with_env(anti_downgrade_dir, false, false, BTreeMap::new());
            assert!(matches!(
                prod_anti_downgrade.resolve_tikhub_key(),
                Err(CredentialError::Dpapi(_))
            ));

            // Tamper DPAPI ciphertext -> fails cleanly without leaking secrets
            let mut env_json: serde_json::Value = serde_json::from_str(&raw).unwrap();
            env_json["ciphertext"] = serde_json::Value::String("AAAA".into());
            std::fs::write(
                isolated.join("credentials.json"),
                serde_json::to_vec(&env_json).unwrap(),
            )
            .unwrap();
            assert!(matches!(
                reloaded.resolve_tikhub_key(),
                Err(CredentialError::Dpapi(_))
            ));
        }

        // Env-only isolated store rejects persistence
        let env_only = CredentialStore::isolated_env_only(BTreeMap::new());
        assert_eq!(
            env_only.save_integration_credentials(SaveCredentialsInput::default()),
            Err(CredentialError::IsolatedReadOnly)
        );
        assert_eq!(
            env_only.masked_status().monid.source,
            CredentialSource::Isolated
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn local_file_security_rejects_symlinks_oversize_and_bad_permissions() {
        let tmp = make_temp_test_dir("security_checks");
        let root = tmp.join("ws");
        std::fs::create_dir_all(&root).unwrap();
        let store = CredentialStore::with_env(root.clone(), true, false, BTreeMap::new());

        // Oversize file rejected
        let cred_file = root.join("credentials.json");
        std::fs::write(&cred_file, vec![b'a'; 140_000]).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&cred_file, std::fs::Permissions::from_mode(0o600)).unwrap();
        }
        assert!(matches!(
            store.resolve_tikhub_key(),
            Err(CredentialError::Io(_))
        ));
        let _ = std::fs::remove_file(&cred_file);

        // Unix 0644 permission check
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::write(&cred_file, b"{\"TikHub\":\"tikhub_insecure_123\"}\n").unwrap();
            std::fs::set_permissions(&cred_file, std::fs::Permissions::from_mode(0o644)).unwrap();
            assert!(matches!(
                store.resolve_tikhub_key(),
                Err(CredentialError::InsecurePermissions(_))
            ));
            let _ = std::fs::remove_file(&cred_file);

            // Symlinked credentials.json rejected on read & write
            let target = tmp.join("real_elsewhere.json");
            std::fs::write(&target, b"{\"TikHub\":\"tikhub_sym_123\"}\n").unwrap();
            std::os::unix::fs::symlink(&target, &cred_file).unwrap();
            assert!(matches!(
                store.resolve_tikhub_key(),
                Err(CredentialError::SymlinkRejected(_))
            ));
            assert!(matches!(
                store.save_integration_credentials(SaveCredentialsInput {
                    tikhub_api_key: Some(SecretFieldUpdate::Set("tikhub_new_123456".into())),
                    ..Default::default()
                }),
                Err(CredentialError::SymlinkRejected(_))
            ));
            let _ = std::fs::remove_file(&cred_file);

            // Symlinked parent directory rejected
            let sym_dir = tmp.join("sym_dir");
            std::os::unix::fs::symlink(&root, &sym_dir).unwrap();
            let sym_store = CredentialStore::with_env(sym_dir, true, false, BTreeMap::new());
            assert!(matches!(
                sym_store.save_integration_credentials(SaveCredentialsInput {
                    tikhub_api_key: Some(SecretFieldUpdate::Set("tikhub_new_123456".into())),
                    ..Default::default()
                }),
                Err(CredentialError::SymlinkRejected(_))
            ));
        }

        // Empty removal unlinks credentials.json on both Unix and Windows
        store
            .save_integration_credentials(SaveCredentialsInput {
                monid_api_key: Some(SecretFieldUpdate::Set("monid_live_mock_placeholder_6789".into())),
                ..Default::default()
            })
            .unwrap();
        assert!(cred_file.exists());
        store
            .save_integration_credentials(SaveCredentialsInput {
                monid_api_key: Some(SecretFieldUpdate::Remove),
                ..Default::default()
            })
            .unwrap();
        assert!(!cred_file.exists());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn migrate_keychain_to_local_file_moves_keys_and_clears_keychain() {
        let tmp = make_temp_test_dir("migrate_kc");
        let root = tmp.join("ws");
        let keychain = MockKeychain::with_items(vec![
            (CredentialProvider::Monid, "monid_live_mock_placeholder_1234"),
            (CredentialProvider::DeepSeek, "sk-migrate-56789012"),
        ]);
        let use_isolated_storage_for_test = cfg!(windows);
        let store = CredentialStore::with_test_keychain(
            Some(root.clone()),
            use_isolated_storage_for_test,
            true,
            true,
            BTreeMap::new(),
            keychain.clone(),
        );

        let migrated = store.migrate_keychain_to_local_file().unwrap();
        assert_eq!(
            migrated,
            vec![CredentialProvider::Monid, CredentialProvider::DeepSeek]
        );
        assert!(root.join("credentials.json").exists());
        assert_eq!(
            keychain.exists(CredentialProvider::Monid),
            KeychainLookupStatus::NotFound
        );
        assert_eq!(
            keychain.exists(CredentialProvider::DeepSeek),
            KeychainLookupStatus::NotFound
        );

        let reloaded = CredentialStore::with_test_keychain(
            Some(root),
            use_isolated_storage_for_test,
            true,
            true,
            BTreeMap::new(),
            keychain,
        );
        assert_eq!(
            reloaded.masked_status().monid.source,
            CredentialSource::LocalFile
        );
        assert_eq!(
            reloaded.resolve_monid_key().unwrap().expose_secret(),
            "monid_live_mock_placeholder_1234"
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn mode_root_override_invalid_inputs_and_json_contract() {
        let tmp = make_temp_test_dir("mode_root_and_errors");
        let root_a = tmp.join("root_a");
        let root_b = tmp.join("root_b");
        let keychain = MockKeychain::with_items(vec![(
            CredentialProvider::Monid,
            "monid_live_mock_placeholder_9903",
        )]);

        let store_a = CredentialStore::with_test_keychain(
            Some(root_a.clone()),
            false,
            true,
            true,
            BTreeMap::new(),
            keychain.clone(),
        );
        let store_b = CredentialStore::with_env(root_b.clone(), true, false, BTreeMap::new());
        store_b
            .save_integration_credentials(SaveCredentialsInput {
                tikhub_api_key: Some(SecretFieldUpdate::Set("tikhub_root_b_123456".into())),
                ai_api_key: Some(SecretFieldUpdate::Set("sk-root-b-abcdef12".into())),
                ai_base_url: Some(TextFieldUpdate::Set("https://ai.example.org/v1/".into())),
                ai_model: Some(TextFieldUpdate::Set("qwen-plus".into())),
                data_source: Some(DataSourcePreference::Monid),
                ..Default::default()
            })
            .unwrap();

        // Explicit mode_root reads root_b and skips keychain from store_a
        let loaded_b = store_a.load_secrets(Some(&root_b)).unwrap();
        assert_eq!(loaded_b.monid_api_key, None);
        assert_eq!(
            loaded_b.tikhub_api_key.as_ref().unwrap().expose_secret(),
            "tikhub_root_b_123456"
        );
        let ai_b = loaded_b.ai_config.as_ref().unwrap();
        assert_eq!(ai_b.base_url, "https://ai.example.org/v1");
        assert_eq!(ai_b.model, "qwen-plus");
        assert_eq!(loaded_b.data_source, DataSourcePreference::Monid);
        assert_eq!(keychain.total_calls(), 0);

        // Save validation rejects Bearer prefix and invalid AI config without mutating files
        assert_eq!(
            store_b.save_integration_credentials(SaveCredentialsInput {
                monid_api_key: Some(SecretFieldUpdate::Set("Bearer monid_live_mock_placeholder_6789".into())),
                ..Default::default()
            }),
            Err(CredentialError::InvalidKeyFormat(CredentialProvider::Monid))
        );
        assert!(matches!(
            store_b.save_integration_credentials(SaveCredentialsInput {
                ai_base_url: Some(TextFieldUpdate::Set("ftp://bad-scheme.example.com".into())),
                ..Default::default()
            }),
            Err(CredentialError::InvalidAiConfig(_))
        ));
        assert!(matches!(
            store_b.save_integration_credentials(SaveCredentialsInput {
                ai_model: Some(TextFieldUpdate::Set("bad model".into())),
                ..Default::default()
            }),
            Err(CredentialError::InvalidAiConfig(_))
        ));
        assert_eq!(
            store_b.save_integration_credentials(SaveCredentialsInput {
                tikhub_api_key: Some(SecretFieldUpdate::Set("tikhub_should_fail".into())),
                prefer_local_file: Some(false),
                ..Default::default()
            }),
            Err(CredentialError::IsolatedReadOnly)
        );

        // Invalid non-empty env key returns InvalidKeyFormat without leaking input
        let mut bad_env = BTreeMap::new();
        bad_env.insert("TIKHUB_API_KEY".into(), "Bearer secret_bearer_val".into());
        let bad_env_store = CredentialStore::isolated_env_only(bad_env);
        let env_err = bad_env_store.resolve_tikhub_key().unwrap_err();
        assert_eq!(
            env_err,
            CredentialError::InvalidKeyFormat(CredentialProvider::TikHub)
        );
        assert!(!format!("{env_err:?}").contains("secret_bearer_val"));

        // Verify JSON camelCase contract for CredentialStatusSnapshot
        let snapshot_json = serde_json::to_value(store_b.masked_status()).unwrap();
        assert!(snapshot_json.get("canPersist").is_some());
        assert!(snapshot_json.get("isIsolatedRoot").is_some());
        assert!(snapshot_json.get("usesKeychain").is_some());
        assert!(snapshot_json["ai"].get("baseUrl").is_some());
        assert!(snapshot_json["ai"].get("baseUrlFromEnv").is_some());
        assert!(snapshot_json["ai"].get("modelFromEnv").is_some());
        assert!(snapshot_json["tikhub"].get("maskedPreview").is_some());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn load_secrets_mode_root_rejects_invalid_roots_and_protected_dirs() {
        let tmp = make_temp_test_dir("mode_root_validation");
        let isolated_ws = tmp.join("isolated_ws");
        std::fs::create_dir_all(&isolated_ws).unwrap();

        let isolated_store =
            CredentialStore::with_env(isolated_ws.clone(), true, false, BTreeMap::new());
        let non_isolated_ws = tmp.join("non_isolated_ws");
        std::fs::create_dir_all(&non_isolated_ws).unwrap();
        let non_isolated_store =
            CredentialStore::with_env(non_isolated_ws, false, false, BTreeMap::new());

        let fs_root = if cfg!(windows) {
            Path::new(r"C:\")
        } else {
            Path::new("/")
        };

        for store in [&isolated_store, &non_isolated_store] {
            assert!(matches!(
                store.load_secrets(Some(fs_root)),
                Err(CredentialError::InvalidRoot(_))
            ));
            assert!(matches!(
                store.load_secrets(Some(Path::new(""))),
                Err(CredentialError::InvalidRoot(_))
            ));
            assert!(matches!(
                store.load_secrets(Some(Path::new("   "))),
                Err(CredentialError::InvalidRoot(_))
            ));
            assert!(matches!(
                store.load_secrets(Some(Path::new("--bad-root"))),
                Err(CredentialError::InvalidRoot(_))
            ));
        }

        // Even a non-isolated store configured at a filesystem root must reject `mode_root == fs_root`.
        let fs_root_store =
            CredentialStore::with_env(fs_root.to_path_buf(), false, false, BTreeMap::new());
        assert!(matches!(
            fs_root_store.load_secrets(Some(fs_root)),
            Err(CredentialError::InvalidRoot(_))
        ));

        // Simulated protected user directory (without touching any real user directory).
        let fake_home = tmp.join("fake_home");
        let simulated_protected_dir = if cfg!(target_os = "macos") {
            fake_home
                .join("Library")
                .join("Application Support")
                .join("Inchwise")
        } else if cfg!(target_os = "windows") {
            fake_home.join("AppData").join("Roaming").join("Inchwise")
        } else {
            fake_home.join(".local").join("share").join("Inchwise")
        };
        std::fs::create_dir_all(&simulated_protected_dir).unwrap();

        let mut seeded = BTreeMap::new();
        seeded.insert(
            KEY_MONID.to_string(),
            "monid_live_mock_placeholder_9999".to_string(),
        );
        write_local_credentials(
            &simulated_protected_dir.join(LOCAL_FILE_NAME),
            &seeded,
            true,
        )
        .unwrap();

        let mut env = BTreeMap::new();
        env.insert(
            "HOME".to_string(),
            fake_home.to_string_lossy().into_owned(),
        );
        if cfg!(target_os = "windows") {
            let fake_appdata = fake_home.join("AppData").join("Roaming");
            env.insert(
                "APPDATA".to_string(),
                fake_appdata.to_string_lossy().into_owned(),
            );
            env.insert(
                "USERPROFILE".to_string(),
                fake_home.to_string_lossy().into_owned(),
            );
        }

        let isolated_with_fake_env =
            CredentialStore::with_env(isolated_ws, true, false, env.clone());
        let err = isolated_with_fake_env
            .load_secrets(Some(&simulated_protected_dir))
            .unwrap_err();
        assert!(matches!(err, CredentialError::InvalidRoot(_)));
        assert!(!format!("{err:?}").contains("mock_placeholder_9999"));

        // Non-isolated store querying a DIFFERENT protected directory is also isolated for that lookup.
        let other_non_isolated =
            CredentialStore::with_env(tmp.join("other_ws"), false, false, env);
        assert!(matches!(
            other_non_isolated.load_secrets(Some(&simulated_protected_dir)),
            Err(CredentialError::InvalidRoot(_))
        ));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn save_prefer_local_clears_keychain_cache_and_stays_in_sync_with_status() {
        let tmp = make_temp_test_dir("keychain_cache_sync");
        let root = tmp.join("ws");
        let keychain = MockKeychain::with_items(vec![(
            CredentialProvider::Monid,
            "monid_live_mock_placeholder_1111",
        )]);
        let use_isolated_storage_for_test = cfg!(windows);
        let store = CredentialStore::with_test_keychain(
            Some(root.clone()),
            use_isolated_storage_for_test,
            true,
            true,
            BTreeMap::new(),
            keychain.clone(),
        );

        // Warm keychain_cache with the pre-existing Keychain item.
        assert_eq!(
            store.resolve_monid_key().unwrap().expose_secret(),
            "monid_live_mock_placeholder_1111"
        );

        // Save with prefer_local_file = Some(true) -> writes credentials.json, deletes Keychain,
        // and MUST evict the Keychain cache entry rather than poisoning it.
        let status_after_save = store
            .save_integration_credentials(SaveCredentialsInput {
                monid_api_key: Some(SecretFieldUpdate::Set("monid_live_mock_placeholder_2222".into())),
                prefer_local_file: Some(true),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(status_after_save.monid.source, CredentialSource::LocalFile);
        assert_eq!(
            keychain.exists(CredentialProvider::Monid),
            KeychainLookupStatus::NotFound
        );
        assert!(root.join(LOCAL_FILE_NAME).exists());

        // Remove credentials.json externally; both masked_status and resolve/load_secrets must agree.
        std::fs::remove_file(root.join(LOCAL_FILE_NAME)).unwrap();

        let status_after_delete = store.masked_status();
        assert!(!status_after_delete.monid.configured);
        assert_eq!(
            status_after_delete.monid.source,
            CredentialSource::Unconfigured
        );
        assert_eq!(
            store.resolve_monid_key(),
            Err(CredentialError::MissingKey(CredentialProvider::Monid))
        );
        assert_eq!(store.load_secrets(None).unwrap().monid_api_key, None);

        // Now save with prefer_local_file = Some(false) -> saves to Keychain and populates cache.
        let status_kc = store
            .save_integration_credentials(SaveCredentialsInput {
                monid_api_key: Some(SecretFieldUpdate::Set("monid_live_mock_placeholder_3333".into())),
                prefer_local_file: Some(false),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(status_kc.monid.source, CredentialSource::Keychain);
        assert_eq!(
            store.resolve_monid_key().unwrap().expose_secret(),
            "monid_live_mock_placeholder_3333"
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[test]
    fn write_local_credentials_rejects_symlink_parent_without_mutating_target_perms() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = make_temp_test_dir("symlink_parent_perms");
        let target_dir = tmp.join("target_dir");
        std::fs::create_dir_all(&target_dir).unwrap();
        std::fs::set_permissions(&target_dir, std::fs::Permissions::from_mode(0o755)).unwrap();

        let sym_parent = tmp.join("sym_parent");
        std::os::unix::fs::symlink(&target_dir, &sym_parent).unwrap();

        let mut map = BTreeMap::new();
        map.insert(KEY_TIKHUB.to_string(), "tikhub_sym_parent_123".to_string());

        let err = write_local_credentials(&sym_parent.join(LOCAL_FILE_NAME), &map, true)
            .unwrap_err();
        assert!(matches!(err, CredentialError::SymlinkRejected(_)));

        let target_mode = std::fs::metadata(&target_dir)
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(target_mode, 0o755);
        assert!(!target_dir.join(LOCAL_FILE_NAME).exists());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[test]
    fn resolve_legacy_keychain_auto_migrates_to_local_file_once() {
        let tmp = make_temp_test_dir("auto_migrate_kc");
        let root = tmp.join("ws");
        let keychain = MockKeychain::with_items(vec![
            (CredentialProvider::TikHub, "tikhub_legacy_auto_migrate_99"),
            (CredentialProvider::DeepSeek, "sk-legacy-auto-migrate-88"),
        ]);

        let store = CredentialStore::with_test_keychain(
            Some(root.clone()),
            false,
            true,
            true,
            BTreeMap::new(),
            keychain.clone(),
        );

        // Before first resolve, masked_status checks Keychain without reading data or migrating.
        let before = store.masked_status();
        assert_eq!(before.tikhub.source, CredentialSource::Keychain);
        assert_eq!(before.ai.source, CredentialSource::Keychain);
        assert!(!root.join(LOCAL_FILE_NAME).exists());

        // First resolve of TikHub migrates TikHub to 0600 credentials.json and removes it from Keychain.
        assert_eq!(
            store.resolve_tikhub_key().unwrap().expose_secret(),
            "tikhub_legacy_auto_migrate_99"
        );
        assert!(root.join(LOCAL_FILE_NAME).exists());
        assert_eq!(
            keychain.exists(CredentialProvider::TikHub),
            KeychainLookupStatus::NotFound
        );
        // DeepSeek wasn't resolved yet, so it remains in Keychain until resolved.
        assert_eq!(
            keychain.exists(CredentialProvider::DeepSeek),
            KeychainLookupStatus::Present
        );

        let mid = store.masked_status();
        assert_eq!(mid.tikhub.source, CredentialSource::LocalFile);
        assert_eq!(mid.ai.source, CredentialSource::Keychain);

        // First resolve of AI migrates DeepSeek too, preserving TikHub in credentials.json.
        let ai_cfg = store.resolve_ai_config().unwrap();
        assert_eq!(ai_cfg.api_key.expose_secret(), "sk-legacy-auto-migrate-88");
        assert_eq!(ai_cfg.key_source, CredentialSource::LocalFile);
        assert_eq!(
            keychain.exists(CredentialProvider::DeepSeek),
            KeychainLookupStatus::NotFound
        );

        // A brand-new store instance (simulating app restart/rebuild) reads both from LocalFile with empty Keychain.
        let reloaded = CredentialStore::with_test_keychain(
            Some(root),
            false,
            true,
            true,
            BTreeMap::new(),
            keychain,
        );
        let after = reloaded.masked_status();
        assert_eq!(after.tikhub.source, CredentialSource::LocalFile);
        assert_eq!(after.ai.source, CredentialSource::LocalFile);
        assert_eq!(
            reloaded.resolve_tikhub_key().unwrap().expose_secret(),
            "tikhub_legacy_auto_migrate_99"
        );
        assert_eq!(
            reloaded.resolve_ai_config().unwrap().api_key.expose_secret(),
            "sk-legacy-auto-migrate-88"
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn feishu_webhook_validation_masking_and_resolution() {
        let tmp = make_temp_test_dir("feishu_webhook");
        let root = tmp.join("ws");
        let store = CredentialStore::with_test_keychain(
            Some(root),
            false,
            true,
            false,
            BTreeMap::new(),
            Arc::new(MockKeychain::default()),
        );

        let invalid = store.save_integration_credentials(SaveCredentialsInput {
            feishu_webhook: Some(SecretFieldUpdate::Set(
                "http://example.com/hook/not-https".to_string(),
            )),
            ..Default::default()
        });
        assert!(matches!(
            invalid,
            Err(CredentialError::InvalidKeyFormat(CredentialProvider::FeishuWebhook))
        ));

        let hook_url = "https://open.feishu.cn/open-apis/bot/v2/hook/secret-token-xyz1234";
        let snapshot = store
            .save_integration_credentials(SaveCredentialsInput {
                feishu_webhook: Some(SecretFieldUpdate::Set(hook_url.to_string())),
                prefer_local_file: Some(true),
                ..Default::default()
            })
            .unwrap();
        assert!(snapshot.feishu.configured);
        assert_eq!(snapshot.feishu.source, CredentialSource::LocalFile);
        let preview = snapshot.feishu.masked_preview.as_deref().unwrap_or("");
        assert!(!preview.contains("secret-token-xyz1234"));

        let resolved = store.resolve_feishu_webhook().unwrap();
        assert_eq!(resolved.expose_secret(), hook_url);

        // Local IPv6 bracketed loopback [::1] and ::1 HTTP webhook accepted
        let v6_hook = "http://[::1]:3980/feishu-hook";
        store
            .save_integration_credentials(SaveCredentialsInput {
                feishu_webhook: Some(SecretFieldUpdate::Set(v6_hook.to_string())),
                prefer_local_file: Some(true),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(store.resolve_feishu_webhook().unwrap().expose_secret(), v6_hook);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
