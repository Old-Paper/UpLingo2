use super::downloader::{is_blocked_host, is_blocked_ip, is_tun_fake_ip};
use super::{
    atomic_write_bytes, ensure_controlled_subdir_0700_sync, is_safe_cache_key_name, sha256_hex,
    MediaError, AVATARS_SUBDIR, WORK_COVERS_SUBDIR,
};
use crate::gateway::cdn::{normalize_remote_media_url, referer_for_cdn_host};
use chrono::Utc;
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};
use tokio::sync::watch;
use url::Url;

pub const MAX_IMAGE_BYTES: usize = 2 * 1024 * 1024;
pub const IMAGE_FETCH_TIMEOUT: Duration = Duration::from_secs(15);
pub const MAX_IMAGE_REDIRECTS: usize = 5;

const BROWSER_USER_AGENT: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const IMAGE_ACCEPT_HEADER: &str = "image/avif,image/webp,image/apng,image/*,*/*;q=0.8";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum ImageFolder {
    Avatars,
    WorkCovers,
}

impl ImageFolder {
    pub fn relative_path(self) -> &'static str {
        match self {
            Self::Avatars => AVATARS_SUBDIR,
            Self::WorkCovers => WORK_COVERS_SUBDIR,
        }
    }

    fn path_segments(self) -> &'static [&'static str] {
        match self {
            Self::Avatars => &["avatars"],
            Self::WorkCovers => &["covers", "works"],
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CachedRemoteImage {
    pub contents: Vec<u8>,
    pub file_extension: String,
    pub content_type: String,
    pub source_fingerprint: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarMeta {
    pub version: u32,
    pub source_fingerprint: String,
    pub extension: String,
    pub content_type: String,
    pub bytes: u64,
    pub updated_at: String,
}

#[derive(Debug, Clone, Default)]
pub struct TestImageTransportOverrides {
    pub host_addrs: HashMap<String, SocketAddr>,
    pub allow_http_for_overridden_hosts: bool,
}

struct ImageDnsResolver {
    overrides: HashMap<String, SocketAddr>,
}

impl Resolve for ImageDnsResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().trim().trim_end_matches('.').to_ascii_lowercase();
        let override_addr = self.overrides.get(&host).copied();
        Box::pin(async move {
            if is_blocked_host(&host) {
                return Err(Box::new(MediaError::NotAllowed(format!(
                    "blocked image host '{host}'"
                ))) as Box<dyn std::error::Error + Send + Sync>);
            }
            if let Some(addr) = override_addr {
                if is_blocked_ip(addr.ip()) && !is_tun_fake_ip(addr.ip()) {
                    return Err(Box::new(MediaError::NotAllowed(format!(
                        "DNS resolved '{host}' to blocked IP {}",
                        addr.ip()
                    ))) as Box<dyn std::error::Error + Send + Sync>);
                }
                let addrs: Addrs = Box::new(std::iter::once(addr));
                return Ok(addrs);
            }
            let resolved: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), 0))
                .await
                .map_err(|err| Box::new(err) as Box<dyn std::error::Error + Send + Sync>)?
                .collect();
            if resolved.is_empty() {
                return Err(Box::new(MediaError::Network(format!(
                    "DNS returned no addresses for '{host}'"
                )))
                    as Box<dyn std::error::Error + Send + Sync>);
            }
            for addr in &resolved {
                if is_blocked_ip(addr.ip()) && !is_tun_fake_ip(addr.ip()) {
                    return Err(Box::new(MediaError::NotAllowed(format!(
                        "DNS resolved '{host}' to blocked IP {}",
                        addr.ip()
                    )))
                        as Box<dyn std::error::Error + Send + Sync>);
                }
            }
            let addrs: Addrs = Box::new(resolved.into_iter());
            Ok(addrs)
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct PendingKey {
    folder: ImageFolder,
    name: String,
}

struct PendingEntry {
    generation: u64,
    source_fingerprint: String,
    cancel_tx: watch::Sender<bool>,
    result_rx: watch::Receiver<Option<Result<PathBuf, MediaError>>>,
}

pub struct RemoteImageCache {
    root: PathBuf,
    timeout: Duration,
    test_overrides: Option<TestImageTransportOverrides>,
    pending: Mutex<HashMap<PendingKey, PendingEntry>>,
    next_generation: AtomicU64,
    revision: AtomicU64,
}

impl RemoteImageCache {
    pub fn new(root: impl AsRef<Path>) -> Self {
        Self {
            root: root.as_ref().to_path_buf(),
            timeout: IMAGE_FETCH_TIMEOUT,
            test_overrides: None,
            pending: Mutex::new(HashMap::new()),
            next_generation: AtomicU64::new(1),
            revision: AtomicU64::new(0),
        }
    }

    #[doc(hidden)]
    pub fn with_test_overrides(
        root: impl AsRef<Path>,
        overrides: TestImageTransportOverrides,
        timeout: Option<Duration>,
    ) -> Self {
        Self {
            root: root.as_ref().to_path_buf(),
            timeout: timeout.unwrap_or(IMAGE_FETCH_TIMEOUT),
            test_overrides: Some(overrides),
            pending: Mutex::new(HashMap::new()),
            next_generation: AtomicU64::new(1),
            revision: AtomicU64::new(0),
        }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn revision(&self) -> u64 {
        self.revision.load(Ordering::Relaxed)
    }

    /// Matches Swift `RemoteImageCache.fileKey(_:)`, while additionally rejecting traversal/null/colon.
    pub fn file_key(id: &str) -> String {
        let is_safe = !id.is_empty()
            && id.len() <= 200
            && !id.starts_with('.')
            && !id.contains("..")
            && !id.contains('/')
            && !id.contains('\\')
            && !id.contains('\0')
            && !id.contains(':')
            && id
                .chars()
                .all(|c| c.is_alphanumeric() || matches!(c, '_' | '.' | '-'));
        if is_safe {
            id.to_string()
        } else {
            format!("~{}", sha256_hex(id.as_bytes()))
        }
    }

    pub fn work_cover_file_key(platform: &str, work_id: &str) -> String {
        Self::file_key(&format!("{platform}-{work_id}"))
    }

    pub fn directory_for(&self, folder: ImageFolder) -> PathBuf {
        self.root.join(folder.relative_path())
    }

    pub fn sidecar_meta_path(&self, folder: ImageFolder, name: &str) -> Option<PathBuf> {
        if !is_safe_cache_key_name(name) {
            return None;
        }
        Some(self.directory_for(folder).join(format!(".{name}.meta.json")))
    }

    pub fn read_meta(&self, folder: ImageFolder, name: &str) -> Option<SidecarMeta> {
        let path = self.sidecar_meta_path(folder, name)?;
        let meta_fs = std::fs::symlink_metadata(&path).ok()?;
        if meta_fs.file_type().is_symlink() || !meta_fs.is_file() || meta_fs.len() > 64 * 1024 {
            return None;
        }
        let bytes = std::fs::read(&path).ok()?;
        serde_json::from_slice::<SidecarMeta>(&bytes).ok()
    }

    pub fn files(&self, folder: ImageFolder) -> BTreeMap<String, PathBuf> {
        let dir = self.directory_for(folder);
        let Ok(dir_meta) = std::fs::symlink_metadata(&dir) else {
            return BTreeMap::new();
        };
        if dir_meta.file_type().is_symlink() || !dir_meta.is_dir() {
            return BTreeMap::new();
        }
        let Ok(entries) = std::fs::read_dir(&dir) else {
            return BTreeMap::new();
        };

        let mut found: BTreeMap<String, (SystemTime, PathBuf)> = BTreeMap::new();
        for entry in entries.flatten() {
            let file_name = entry.file_name();
            let Some(name_str) = file_name.to_str() else {
                continue;
            };
            if name_str.starts_with('.') {
                continue;
            }
            let path = entry.path();
            let Ok(meta) = std::fs::symlink_metadata(&path) else {
                continue;
            };
            if meta.file_type().is_symlink() || !meta.is_file() {
                continue;
            }
            let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
                continue;
            };
            let ext_lower = ext.to_ascii_lowercase();
            if !matches!(
                ext_lower.as_str(),
                "jpg" | "jpeg" | "png" | "gif" | "webp" | "avif" | "heic"
            ) {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            if !is_safe_cache_key_name(stem) {
                continue;
            }
            let mtime = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
            match found.get(stem) {
                Some((prev_mtime, _)) if *prev_mtime >= mtime => {}
                _ => {
                    found.insert(stem.to_string(), (mtime, path));
                }
            }
        }

        found.into_iter().map(|(k, (_, p))| (k, p)).collect()
    }

    pub fn file(&self, folder: ImageFolder, name: &str) -> Option<PathBuf> {
        if !is_safe_cache_key_name(name) {
            return None;
        }
        self.files(folder).remove(name)
    }

    pub fn install(
        &self,
        folder: ImageFolder,
        name: &str,
        image: &CachedRemoteImage,
    ) -> Result<PathBuf, MediaError> {
        if !is_safe_cache_key_name(name) {
            return Err(MediaError::InvalidInput(format!(
                "unsafe image cache key '{name}'"
            )));
        }
        let (validated_ext, validated_mime) = detect_and_validate_raster_image(
            &image.contents,
            Some(image.content_type.as_str()),
        )?;
        let ext = validated_ext;

        let dir = ensure_controlled_subdir_0700_sync(&self.root, folder.path_segments())?;
        let previous = self.file(folder, name);
        let destination = dir.join(format!("{name}.{ext}"));

        super::atomic_write_bytes_sync(&destination, ".img-", &image.contents)?;

        if let Some(ref fp) = image.source_fingerprint {
            let meta = SidecarMeta {
                version: 1,
                source_fingerprint: fp.clone(),
                extension: ext.to_string(),
                content_type: validated_mime.to_string(),
                bytes: image.contents.len() as u64,
                updated_at: Utc::now().to_rfc3339(),
            };
            let meta_bytes = serde_json::to_vec_pretty(&meta).map_err(|err| {
                MediaError::Io(format!("unable to serialize sidecar meta: {err}"))
            })?;
            let meta_path = dir.join(format!(".{name}.meta.json"));
            super::atomic_write_bytes_sync(&meta_path, ".meta-", &meta_bytes)?;
        }

        if let Some(prev) = previous {
            if prev != destination {
                let _ = std::fs::remove_file(prev);
            }
        }
        cleanup_old_extensions_sync(&dir, name, ext);
        self.revision.fetch_add(1, Ordering::Relaxed);
        Ok(destination)
    }

    pub async fn remove(
        &self,
        folder: ImageFolder,
        name: &str,
    ) -> Result<Option<CachedRemoteImage>, MediaError> {
        if !is_safe_cache_key_name(name) {
            return Err(MediaError::InvalidInput(format!(
                "unsafe image cache key '{name}'"
            )));
        }
        {
            let mut guard = self.pending.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(old) = guard.remove(&PendingKey {
                folder,
                name: name.to_string(),
            }) {
                let _ = old.cancel_tx.send(true);
            }
        }
        let Some(path) = self.file(folder, name) else {
            return Ok(None);
        };
        let meta = self.read_meta(folder, name);
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("jpg")
            .to_ascii_lowercase();
        let contents = tokio::fs::read(&path)
            .await
            .map_err(|err| MediaError::Io(format!("unable to read '{}': {err}", path.display())))?;
        let _ = tokio::fs::remove_file(&path).await;
        if let Some(meta_path) = self.sidecar_meta_path(folder, name) {
            let _ = tokio::fs::remove_file(meta_path).await;
        }
        self.revision.fetch_add(1, Ordering::Relaxed);
        Ok(Some(CachedRemoteImage {
            contents,
            file_extension: ext,
            content_type: meta
                .as_ref()
                .map(|m| m.content_type.clone())
                .unwrap_or_else(|| "image/jpeg".to_string()),
            source_fingerprint: meta.map(|m| m.source_fingerprint),
        }))
    }

    async fn ensure_cached_unchecked(
        &self,
        folder: ImageFolder,
        name: &str,
        raw_url: &str,
        restore_epoch: u64,
    ) -> Result<PathBuf, MediaError> {
        if !is_safe_cache_key_name(name) {
            return Err(MediaError::InvalidInput(format!(
                "unsafe image cache key '{name}'"
            )));
        }
        let normalized_url = normalize_remote_media_url(raw_url).ok_or_else(|| {
            MediaError::NotAllowed(format!(
                "image URL rejected by HTTPS/CDN allowlist: {}",
                raw_url
                    .split('?')
                    .next()
                    .unwrap_or("")
                    .chars()
                    .take(128)
                    .collect::<String>()
            ))
        })?;
        let source_fingerprint = sha256_hex(normalized_url.as_str().as_bytes());

        if let Some(existing_path) = self.file(folder, name) {
            if let Some(meta) = self.read_meta(folder, name) {
                if meta.source_fingerprint == source_fingerprint {
                    return Ok(existing_path);
                }
            }
        }

        let key = PendingKey {
            folder,
            name: name.to_string(),
        };

        enum Action {
            AwaitExisting(watch::Receiver<Option<Result<PathBuf, MediaError>>>),
            RunDownload {
                generation: u64,
                cancel_rx: watch::Receiver<bool>,
                result_tx: watch::Sender<Option<Result<PathBuf, MediaError>>>,
            },
        }

        struct PendingDownloadGuard<'a> {
            pending: &'a Mutex<HashMap<PendingKey, PendingEntry>>,
            key: PendingKey,
            generation: u64,
            result_tx: Option<watch::Sender<Option<Result<PathBuf, MediaError>>>>,
        }

        impl<'a> PendingDownloadGuard<'a> {
            fn finish(mut self, outcome: &Result<PathBuf, MediaError>) {
                {
                    let mut guard = self.pending.lock().unwrap_or_else(|e| e.into_inner());
                    if guard
                        .get(&self.key)
                        .is_some_and(|e| e.generation == self.generation)
                    {
                        guard.remove(&self.key);
                    }
                }
                if let Some(tx) = self.result_tx.take() {
                    let _ = tx.send(Some(outcome.clone()));
                }
            }
        }

        impl Drop for PendingDownloadGuard<'_> {
            fn drop(&mut self) {
                if let Some(tx) = self.result_tx.take() {
                    {
                        let mut guard = self.pending.lock().unwrap_or_else(|e| e.into_inner());
                        if guard
                            .get(&self.key)
                            .is_some_and(|e| e.generation == self.generation)
                        {
                            guard.remove(&self.key);
                        }
                    }
                    let _ = tx.send(Some(Err(MediaError::Cancelled)));
                }
            }
        }

        let action = {
            let mut guard = self.pending.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(existing) = guard.get(&key) {
                if existing.source_fingerprint == source_fingerprint {
                    Action::AwaitExisting(existing.result_rx.clone())
                } else {
                    let old = guard.remove(&key).expect("checked Some");
                    let _ = old.cancel_tx.send(true);
                    let generation = self.next_generation.fetch_add(1, Ordering::Relaxed);
                    let (cancel_tx, cancel_rx) = watch::channel(false);
                    let (result_tx, result_rx) = watch::channel(None);
                    guard.insert(
                        key.clone(),
                        PendingEntry {
                            generation,
                            source_fingerprint: source_fingerprint.clone(),
                            cancel_tx,
                            result_rx,
                        },
                    );
                    Action::RunDownload {
                        generation,
                        cancel_rx,
                        result_tx,
                    }
                }
            } else {
                let generation = self.next_generation.fetch_add(1, Ordering::Relaxed);
                let (cancel_tx, cancel_rx) = watch::channel(false);
                let (result_tx, result_rx) = watch::channel(None);
                guard.insert(
                    key.clone(),
                    PendingEntry {
                        generation,
                        source_fingerprint: source_fingerprint.clone(),
                        cancel_tx,
                        result_rx,
                    },
                );
                Action::RunDownload {
                    generation,
                    cancel_rx,
                    result_tx,
                }
            }
        };

        match action {
            Action::AwaitExisting(mut rx) => loop {
                if let Some(res) = rx.borrow().clone() {
                    return res;
                }
                if rx.changed().await.is_err() {
                    return Err(MediaError::Cancelled);
                }
            },
            Action::RunDownload {
                generation,
                mut cancel_rx,
                result_tx,
            } => {
                let guard = PendingDownloadGuard {
                    pending: &self.pending,
                    key,
                    generation,
                    result_tx: Some(result_tx),
                };
                let cancel_rx_inner = cancel_rx.clone();
                let outcome = tokio::select! {
                    changed = cancel_rx.changed() => {
                        let _ = changed;
                        Err(MediaError::Cancelled)
                    }
                    fetched = self.fetch_and_install(folder, name, &normalized_url, &source_fingerprint, &cancel_rx_inner, restore_epoch) => fetched
                };

                guard.finish(&outcome);
                outcome
            }
        }
    }

    pub async fn ensure_cached(
        &self,
        folder: ImageFolder,
        name: &str,
        raw_url: &str,
    ) -> Result<PathBuf, MediaError> {
        let restore_epoch = {
            let _workspace_guard = crate::commands::gateway::workspace_refresh_barrier()
                .read_owned()
                .await;
            crate::commands::gateway::workspace_restore_epoch()
        };
        self.ensure_cached_unchecked(folder, name, raw_url, restore_epoch)
            .await
    }

    /// Downloads an image without writing anything into the persistent cache.
    /// The caller owns the commit decision and should call `install` only while
    /// holding the workspace refresh barrier and after validating its epoch.
    pub async fn download_if_needed(
        &self,
        folder: ImageFolder,
        name: &str,
        raw_url: &str,
    ) -> Result<Option<CachedRemoteImage>, MediaError> {
        if !is_safe_cache_key_name(name) {
            return Err(MediaError::InvalidInput(format!(
                "unsafe image cache key '{name}'"
            )));
        }
        let normalized_url = normalize_remote_media_url(raw_url).ok_or_else(|| {
            MediaError::NotAllowed(format!(
                "image URL rejected by HTTPS/CDN allowlist: {}",
                raw_url
                    .split('?')
                    .next()
                    .unwrap_or("")
                    .chars()
                    .take(128)
                    .collect::<String>()
            ))
        })?;
        let source_fingerprint = sha256_hex(normalized_url.as_str().as_bytes());
        if let Some(existing_path) = self.file(folder, name) {
            if let Some(meta) = self.read_meta(folder, name) {
                if meta.source_fingerprint == source_fingerprint && existing_path.is_file() {
                    return Ok(None);
                }
            }
        }

        let (_cancel_tx, cancel_rx) = watch::channel(false);
        self.fetch_with_403_retry(&normalized_url, &source_fingerprint, &cancel_rx)
            .await
            .map(Some)
    }

    async fn fetch_and_install(
        &self,
        folder: ImageFolder,
        name: &str,
        normalized_url: &Url,
        source_fingerprint: &str,
        cancel_rx: &watch::Receiver<bool>,
        restore_epoch: u64,
    ) -> Result<PathBuf, MediaError> {
        let fetched = self
            .fetch_with_403_retry(normalized_url, source_fingerprint, cancel_rx)
            .await?;
        if *cancel_rx.borrow() {
            return Err(MediaError::Cancelled);
        }

        let _workspace_guard = crate::commands::gateway::workspace_refresh_barrier()
            .read_owned()
            .await;
        if crate::commands::gateway::workspace_restore_epoch() != restore_epoch {
            return Err(MediaError::Cancelled);
        }

        let dir = ensure_controlled_subdir_0700_sync(&self.root, folder.path_segments())?;
        let previous = self.file(folder, name);
        let destination = dir.join(format!("{name}.{}", fetched.file_extension));

        let contents_len = fetched.contents.len() as u64;
        atomic_write_bytes(destination.clone(), ".img-", fetched.contents).await?;

        let meta = SidecarMeta {
            version: 1,
            source_fingerprint: source_fingerprint.to_string(),
            extension: fetched.file_extension.clone(),
            content_type: fetched.content_type.clone(),
            bytes: contents_len,
            updated_at: Utc::now().to_rfc3339(),
        };
        let meta_bytes = serde_json::to_vec_pretty(&meta)
            .map_err(|err| MediaError::Io(format!("unable to serialize sidecar meta: {err}")))?;
        let meta_path = dir.join(format!(".{name}.meta.json"));
        atomic_write_bytes(meta_path, ".meta-", meta_bytes).await?;

        if let Some(prev) = previous {
            if prev != destination {
                let _ = tokio::fs::remove_file(prev).await;
            }
        }
        let dir_clone = dir.clone();
        let name_owned = name.to_string();
        let ext_owned = fetched.file_extension.clone();
        let _ = tokio::task::spawn_blocking(move || {
            cleanup_old_extensions_sync(&dir_clone, &name_owned, &ext_owned);
        })
        .await;

        self.revision.fetch_add(1, Ordering::Relaxed);
        Ok(destination)
    }

    fn build_client(&self) -> Result<reqwest::Client, MediaError> {
        let resolver = ImageDnsResolver {
            overrides: self
                .test_overrides
                .as_ref()
                .map(|o| o.host_addrs.clone())
                .unwrap_or_default(),
        };
        reqwest::Client::builder()
            .redirect(Policy::none())
            .timeout(self.timeout)
            .dns_resolver(Arc::new(resolver))
            .build()
            .map_err(|err| MediaError::Network(format!("failed to build image client: {err}")))
    }

    fn rewrite_url_for_transport(&self, logical_url: &Url) -> (Url, Option<String>) {
        if let Some(ref overrides) = self.test_overrides {
            if overrides.allow_http_for_overridden_hosts {
                if let Some(host) = logical_url.host_str() {
                    let host_lower = host.trim_end_matches('.').to_ascii_lowercase();
                    if let Some(addr) = overrides.host_addrs.get(&host_lower) {
                        let mut transport = logical_url.clone();
                        let _ = transport.set_scheme("http");
                        let _ = transport.set_host(Some(&addr.ip().to_string()));
                        let _ = transport.set_port(Some(addr.port()));
                        return (transport, Some(host_lower));
                    }
                }
            }
        }
        (logical_url.clone(), None)
    }

    async fn fetch_with_403_retry(
        &self,
        url: &Url,
        source_fingerprint: &str,
        cancel_rx: &watch::Receiver<bool>,
    ) -> Result<CachedRemoteImage, MediaError> {
        let client = self.build_client()?;
        match self
            .fetch_once_following_redirects(&client, url, None, source_fingerprint, cancel_rx)
            .await
        {
            Ok(img) => Ok(img),
            Err(MediaError::HttpStatus { status: 403, detail }) => {
                let referer = url
                    .host_str()
                    .and_then(referer_for_cdn_host)
                    .ok_or(MediaError::HttpStatus {
                        status: 403,
                        detail,
                    })?;
                self.fetch_once_following_redirects(
                    &client,
                    url,
                    Some(referer),
                    source_fingerprint,
                    cancel_rx,
                )
                .await
            }
            Err(err) => Err(err),
        }
    }

    async fn fetch_once_following_redirects(
        &self,
        client: &reqwest::Client,
        initial_url: &Url,
        referer: Option<&str>,
        source_fingerprint: &str,
        cancel_rx: &watch::Receiver<bool>,
    ) -> Result<CachedRemoteImage, MediaError> {
        let mut current_url = initial_url.clone();
        let mut redirects = 0usize;

        loop {
            if *cancel_rx.borrow() {
                return Err(MediaError::Cancelled);
            }
            let (transport_url, host_header) = self.rewrite_url_for_transport(&current_url);
            let mut req = client
                .get(transport_url)
                .header(reqwest::header::USER_AGENT, BROWSER_USER_AGENT)
                .header(reqwest::header::ACCEPT, IMAGE_ACCEPT_HEADER);
            if let Some(ref_val) = referer {
                req = req.header(reqwest::header::REFERER, ref_val);
            }
            if let Some(host) = host_header {
                req = req.header(reqwest::header::HOST, host);
            }

            let mut resp = req
                .send()
                .await
                .map_err(|err| MediaError::Network(err.to_string()))?;
            let status = resp.status();

            if matches!(status.as_u16(), 301 | 302 | 303 | 307 | 308) {
                redirects += 1;
                if redirects > MAX_IMAGE_REDIRECTS {
                    return Err(MediaError::NotAllowed(format!(
                        "exceeded maximum {MAX_IMAGE_REDIRECTS} image redirects"
                    )));
                }
                let loc = resp
                    .headers()
                    .get(reqwest::header::LOCATION)
                    .and_then(|v| v.to_str().ok())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| {
                        MediaError::Network("redirect response missing Location header".into())
                    })?;
                let joined = current_url
                    .join(loc)
                    .map_err(|err| MediaError::NotAllowed(format!("invalid redirect URL: {err}")))?;
                let next_url = normalize_remote_media_url(joined.as_str()).ok_or_else(|| {
                    MediaError::NotAllowed("redirect target rejected by CDN allowlist".into())
                })?;
                current_url = next_url;
                continue;
            }

            if !status.is_success() {
                return Err(MediaError::HttpStatus {
                    status: status.as_u16(),
                    detail: format!(
                        "{} HTTP {}",
                        current_url.host_str().unwrap_or("?"),
                        status.as_u16()
                    ),
                });
            }

            let content_type = resp
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string());

            if let Some(ct) = content_type.as_deref() {
                if is_rejected_image_content_type(ct) {
                    return Err(MediaError::InvalidMedia("not an image".into()));
                }
            }

            if let Some(len) = resp.content_length() {
                if len > MAX_IMAGE_BYTES as u64 {
                    return Err(MediaError::TooLarge {
                        max_bytes: MAX_IMAGE_BYTES as u64,
                        actual_bytes: Some(len),
                    });
                }
            }

            let mut data = Vec::new();
            if let Some(len) = resp.content_length() {
                data.reserve((len as usize).min(MAX_IMAGE_BYTES));
            }
            while let Some(chunk) = resp
                .chunk()
                .await
                .map_err(|err| MediaError::Network(err.to_string()))?
            {
                if *cancel_rx.borrow() {
                    return Err(MediaError::Cancelled);
                }
                if data.len().saturating_add(chunk.len()) > MAX_IMAGE_BYTES {
                    return Err(MediaError::TooLarge {
                        max_bytes: MAX_IMAGE_BYTES as u64,
                        actual_bytes: Some((data.len() + chunk.len()) as u64),
                    });
                }
                data.extend_from_slice(&chunk);
            }

            let (ext, canonical_mime) =
                detect_and_validate_raster_image(&data, content_type.as_deref())?;
            return Ok(CachedRemoteImage {
                contents: data,
                file_extension: ext.to_string(),
                content_type: canonical_mime.to_string(),
                source_fingerprint: Some(source_fingerprint.to_string()),
            });
        }
    }
}

fn cleanup_old_extensions_sync(dir: &Path, name: &str, keep_ext: &str) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let keep_name = format!("{name}.{keep_ext}");
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(fname) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if fname.starts_with('.') || fname == keep_name {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let Some(ext) = path.extension().and_then(|s| s.to_str()) else {
            continue;
        };
        if stem == name
            && matches!(
                ext.to_ascii_lowercase().as_str(),
                "jpg" | "jpeg" | "png" | "gif" | "webp" | "avif" | "heic"
            )
        {
            let _ = std::fs::remove_file(path);
        }
    }
}

fn is_rejected_image_content_type(ct: &str) -> bool {
    let lower = ct.trim().to_ascii_lowercase();
    lower.contains("image/svg")
        || lower.starts_with("text/")
        || lower.contains("application/json")
        || lower.contains("application/xml")
        || lower.contains("application/javascript")
        || lower.contains("application/xhtml")
}

pub fn detect_and_validate_raster_image(
    bytes: &[u8],
    content_type: Option<&str>,
) -> Result<(&'static str, &'static str), MediaError> {
    if bytes.is_empty() {
        return Err(MediaError::InvalidMedia("not an image: empty payload".into()));
    }
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err(MediaError::TooLarge {
            max_bytes: MAX_IMAGE_BYTES as u64,
            actual_bytes: Some(bytes.len() as u64),
        });
    }
    if let Some(ct) = content_type {
        if is_rejected_image_content_type(ct) {
            return Err(MediaError::InvalidMedia(format!(
                "not an image: rejected content-type '{ct}'"
            )));
        }
    }

    let head = &bytes[..bytes.len().min(128)];
    let stripped = strip_bom_and_ascii_ws(head);
    let lower_prefix: String = stripped
        .iter()
        .take(32)
        .map(|b| (*b as char).to_ascii_lowercase())
        .collect();
    if lower_prefix.starts_with("<svg")
        || lower_prefix.starts_with("<html")
        || lower_prefix.starts_with("<!doctype")
        || lower_prefix.starts_with("<?xml")
        || lower_prefix.starts_with('{')
        || lower_prefix.starts_with('[')
    {
        return Err(MediaError::InvalidMedia(
            "not an image: markup/JSON payload rejected".into(),
        ));
    }

    if bytes.len() >= 3 && bytes[0..3] == [0xFF, 0xD8, 0xFF] {
        return Ok(("jpg", "image/jpeg"));
    }
    if bytes.len() >= 8 && bytes[0..8] == [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A] {
        return Ok(("png", "image/png"));
    }
    if bytes.len() >= 6 && (&bytes[0..6] == b"GIF87a" || &bytes[0..6] == b"GIF89a") {
        return Ok(("gif", "image/gif"));
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Ok(("webp", "image/webp"));
    }
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" {
        let brand = &bytes[8..12];
        if brand == b"avif" || brand == b"avis" {
            return Ok(("avif", "image/avif"));
        }
        if brand == b"heic"
            || brand == b"heix"
            || brand == b"hevc"
            || brand == b"hevx"
            || (brand == b"mif1"
                && content_type.is_some_and(|ct| {
                    let l = ct.to_ascii_lowercase();
                    l.contains("heic") || l.contains("heif")
                }))
        {
            return Ok(("heic", "image/heic"));
        }
    }

    Err(MediaError::InvalidMedia(
        "not an image: unrecognized raster image signature".into(),
    ))
}

fn strip_bom_and_ascii_ws(mut slice: &[u8]) -> &[u8] {
    loop {
        if slice.starts_with(&[0xEF, 0xBB, 0xBF]) {
            slice = &slice[3..];
        } else if let Some((first, rest)) = slice.split_first() {
            if first.is_ascii_whitespace() {
                slice = rest;
            } else {
                break;
            }
        } else {
            break;
        }
    }
    slice
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::IpAddr;

    #[tokio::test]
    async fn image_dns_allows_tun_fake_ip_and_rejects_real_private_ip() {
        let mut overrides = HashMap::new();
        overrides.insert(
            "i0.hdslb.com".into(),
            SocketAddr::new("198.18.1.246".parse().unwrap(), 443),
        );
        let resolver = ImageDnsResolver { overrides };
        let mut addrs = resolver
            .resolve("i0.hdslb.com".parse().unwrap())
            .await
            .unwrap();
        assert_eq!(addrs.next().unwrap().ip(), "198.18.1.246".parse::<IpAddr>().unwrap());

        for ip in ["127.0.0.1", "169.254.169.254"] {
            let mut overrides = HashMap::new();
            overrides.insert(
                "i0.hdslb.com".into(),
                SocketAddr::new(ip.parse().unwrap(), 443),
            );
            let resolver = ImageDnsResolver { overrides };
            assert!(resolver.resolve("i0.hdslb.com".parse().unwrap()).await.is_err());
        }
    }
}
