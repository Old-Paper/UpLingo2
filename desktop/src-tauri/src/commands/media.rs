use super::workspace::BenchmarkVideoDto;
use super::{emit_state_updated, MediaDownloadProgressEvent, EVENT_DOWNLOAD_PROGRESS};
use crate::media::protocol::build_media_url;
use crate::media::{
    BenchmarkVideoLink, CachedRemoteImage, DownloadCancelToken, ImageFolder, MediaError,
    RemoteImageCache,
};
use crate::state::BenchmarkVideoDownloadState;
use crate::{ManagedActiveDownloads, ManagedBenchmarkDownloader, ManagedImageCache, ManagedWorkspaceStore};
use base64::Engine as _;
use chrono::Utc;
use serde::Serialize;
use std::collections::HashMap;
use std::io::Write as _;
use std::path::Path;
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedImageDto {
    pub relative_path: String,
    pub playback_url: String,
}

struct DownloadTokenGuard {
    video_id: String,
    tokens: Arc<Mutex<HashMap<String, DownloadCancelToken>>>,
}

impl Drop for DownloadTokenGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.tokens.lock() {
            guard.remove(&self.video_id);
        }
    }
}

pub fn parse_image_folder(raw: &str) -> Result<ImageFolder, String> {
    match raw.trim() {
        "avatars" => Ok(ImageFolder::Avatars),
        "workCovers" | "work_covers" | "covers/works" => Ok(ImageFolder::WorkCovers),
        other => Err(format!("不支持的图片缓存目录：{other}")),
    }
}

pub fn get_media_playback_url_inner(relative_path: &str) -> Result<String, String> {
    build_media_url(relative_path, false).map_err(|e| e.to_string())
}

async fn install_cached_image_if_current(
    image_cache: &RemoteImageCache,
    folder: ImageFolder,
    key: &str,
    image: &CachedRemoteImage,
    restore_epoch: u64,
) -> Result<std::path::PathBuf, String> {
    let _workspace_guard = super::gateway::workspace_refresh_barrier()
        .read_owned()
        .await;
    if super::gateway::workspace_restore_epoch() != restore_epoch {
        return Err("工作区已恢复备份，已中止写入旧缓存图片。".into());
    }
    image_cache
        .install(folder, key, image)
        .map_err(|err| err.to_string())
}

async fn ensure_cached_image_with_cache(
    image_cache: &RemoteImageCache,
    folder: ImageFolder,
    key: &str,
    url: &str,
) -> Result<std::path::PathBuf, String> {
    let restore_epoch = {
        let _workspace_guard = super::gateway::workspace_refresh_barrier()
            .read_owned()
            .await;
        super::gateway::workspace_restore_epoch()
    };
    let downloaded = image_cache
        .download_if_needed(folder, key, url)
        .await
        .map_err(|err| err.to_string())?;
    if let Some(image) = downloaded {
        return install_cached_image_if_current(image_cache, folder, key, &image, restore_epoch)
            .await;
    }
    image_cache
        .file(folder, key)
        .ok_or_else(|| "缓存图片不存在。".to_string())
}

#[tauri::command]
pub async fn ensure_cached_image(
    image_cache: tauri::State<'_, ManagedImageCache>,
    folder: String,
    key: String,
    url: String,
) -> Result<CachedImageDto, String> {
    let folder_enum = parse_image_folder(&folder)?;
    let safe_key = RemoteImageCache::file_key(&key);
    let cache = Arc::clone(&image_cache.cache);
    let path = ensure_cached_image_with_cache(&cache, folder_enum, &safe_key, &url).await?;
    let fname = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "缓存图片文件名无效。".to_string())?;
    let relative_path = format!("{}/{fname}", folder_enum.relative_path());
    let playback_url = build_media_url(&relative_path, false).map_err(|e| e.to_string())?;
    Ok(CachedImageDto {
        relative_path,
        playback_url,
    })
}

#[tauri::command]
pub fn get_media_playback_url(relative_path: String) -> Result<String, String> {
    get_media_playback_url_inner(&relative_path)
}

#[tauri::command]
pub fn parse_benchmark_video_link(input: String) -> Result<BenchmarkVideoLink, String> {
    BenchmarkVideoLink::extract(&input).map_err(|e| e.to_string())
}

pub async fn download_benchmark_video_with_store<FProg, FState>(
    managed: &ManagedWorkspaceStore,
    downloader: &Arc<crate::media::BenchmarkDownloader>,
    active_tokens: &Arc<Mutex<HashMap<String, DownloadCancelToken>>>,
    video_id: String,
    on_progress: FProg,
    on_state_updated: FState,
) -> Result<BenchmarkVideoDto, String>
where
    FProg: Fn(MediaDownloadProgressEvent) + Send + Sync + 'static,
    FState: Fn(&str, u64),
{
    let (restore_epoch, source_url, initial_local_filename, root_dir) = {
        let _workspace_guard = super::gateway::workspace_refresh_barrier().read_owned().await;
        let epoch = super::gateway::workspace_restore_epoch();
        let (url, local_fname, root) = managed.with_store(|store| {
            let video = store
                .state()
                .benchmark_videos()
                .into_iter()
                .find(|v| v.id == video_id)
                .ok_or_else(|| "找不到对标视频。".to_string())?;
            Ok((
                video.source_url,
                video.local_video_filename,
                store.paths().root_dir.clone(),
            ))
        })?;
        (epoch, url, local_fname, root)
    };

    let link = BenchmarkVideoLink::extract(&source_url).map_err(|e| e.to_string())?;
    let token = DownloadCancelToken::new();
    {
        let mut guard = active_tokens
            .lock()
            .map_err(|_| "download lock poisoned".to_string())?;
        if guard.contains_key(&video_id) {
            return Err("该视频正在下载中，请稍候。".into());
        }
        guard.insert(video_id.clone(), token.clone());
    }
    let _guard = DownloadTokenGuard {
        video_id: video_id.clone(),
        tokens: Arc::clone(active_tokens),
    };

    let rev_start = {
        let _workspace_guard = super::gateway::workspace_refresh_barrier().read_owned().await;
        if super::gateway::workspace_restore_epoch() != restore_epoch {
            return Err("工作区已恢复备份，已中止下载任务。".into());
        }
        managed.with_store_mut(|store| {
            store
                .update_benchmark_video(&video_id, Utc::now(), |v| {
                    v.download_state = BenchmarkVideoDownloadState::Downloading;
                    v.download_error = None;
                })
                .map_err(|e| e.to_string())?;
            Ok(store.snapshot().revision)
        })?
    };
    on_state_updated("benchmark_download_started", rev_start);
    let progress_cb = Arc::new(on_progress);
    progress_cb(MediaDownloadProgressEvent {
        video_id: video_id.clone(),
        fraction: None,
        stage_text: "准备下载…".into(),
        state: "downloading".into(),
        error: None,
    });

    let prog_for_dl = Arc::clone(&progress_cb);
    let vid_cb = video_id.clone();
    let dl = Arc::clone(downloader);
    let dl_res = dl
        .download_staged(&video_id, &link, &root_dir, &token, move |prog| {
            prog_for_dl(MediaDownloadProgressEvent {
                video_id: vid_cb.clone(),
                fraction: prog.fraction,
                stage_text: prog.stage_text,
                state: "downloading".into(),
                error: None,
            });
        })
        .await;

    match dl_res {
        Ok(staged) => {
            let (dto, rev) = {
                let _workspace_guard =
                    super::gateway::workspace_refresh_barrier().read_owned().await;
                if super::gateway::workspace_restore_epoch() != restore_epoch {
                    // Dropping `staged` automatically removes the staging dir without touching
                    // any restored files in `benchmarks/videos/`.
                    return Err("工作区已恢复备份，已中止写入旧下载结果。".into());
                }
                managed.with_store_mut(|store| {
                    let still_matches = store
                        .state()
                        .benchmark_videos()
                        .into_iter()
                        .find(|v| v.id == video_id)
                        .is_some_and(|v| {
                            v.source_url == source_url
                                && v.local_video_filename == initial_local_filename
                        });
                    if !still_matches {
                        return Err("对标视频已被替换或删除，已中止写入旧下载结果。".into());
                    }
                    let media = staged.commit().map_err(|e| e.to_string())?;
                    let updated = store
                        .update_benchmark_video(&video_id, Utc::now(), |item| {
                            item.local_video_filename = Some(media.video_filename.clone());
                            item.cover_filename = media.cover_filename.clone();
                            item.file_size_bytes = Some(media.file_size_bytes);
                            if let Some(dur) = media.duration_seconds {
                                item.duration_seconds = Some(dur);
                            }
                            item.download_state = BenchmarkVideoDownloadState::Ready;
                            item.download_error = None;
                            if item.title.is_empty() {
                                item.title = media.title.clone();
                            }
                            if item.author.is_empty() {
                                item.author = media.author.clone();
                            }
                            if item.summary_text.is_empty() {
                                item.summary_text = media.summary_text.clone();
                            }
                            if item.published_at.is_none() {
                                item.published_at = media.published_at;
                            }
                            if item.views.is_none() {
                                item.views = media.views;
                            }
                            if item.likes.is_none() {
                                item.likes = media.likes;
                            }
                            if item.comments.is_none() {
                                item.comments = media.comments;
                            }
                            if item.shares.is_none() {
                                item.shares = media.shares;
                            }
                            if item.collects.is_none() {
                                item.collects = media.collects;
                            }
                        })
                        .map_err(|e| e.to_string())?;
                    Ok((BenchmarkVideoDto::from(&updated), store.snapshot().revision))
                })?
            };
            progress_cb(MediaDownloadProgressEvent {
                video_id: video_id.clone(),
                fraction: Some(1.0),
                stage_text: "下载完成".into(),
                state: "ready".into(),
                error: None,
            });
            on_state_updated("benchmark_download_finished", rev);
            Ok(dto)
        }
        Err(MediaError::Cancelled) => {
            let rev_opt = {
                let _workspace_guard =
                    super::gateway::workspace_refresh_barrier().read_owned().await;
                if super::gateway::workspace_restore_epoch() != restore_epoch {
                    None
                } else {
                    let (_dto, rev) = managed.with_store_mut(|store| {
                        let videos_dir = store.paths().root_dir.join("benchmarks").join("videos");
                        let updated = store
                            .update_benchmark_video(&video_id, Utc::now(), |item| {
                                let has_file = item
                                    .local_video_filename
                                    .as_deref()
                                    .is_some_and(|n| videos_dir.join(n).is_file());
                                item.download_state = if has_file {
                                    BenchmarkVideoDownloadState::Ready
                                } else {
                                    BenchmarkVideoDownloadState::Pending
                                };
                                item.download_error = None;
                            })
                            .map_err(|e| e.to_string())?;
                        Ok((BenchmarkVideoDto::from(&updated), store.snapshot().revision))
                    })?;
                    Some(rev)
                }
            };
            if let Some(rev) = rev_opt {
                progress_cb(MediaDownloadProgressEvent {
                    video_id,
                    fraction: None,
                    stage_text: "已取消".into(),
                    state: "pending".into(),
                    error: None,
                });
                on_state_updated("benchmark_download_cancelled", rev);
            }
            Err(MediaError::Cancelled.to_string())
        }
        Err(err) => {
            let msg = err.to_string();
            let rev_opt = {
                let _workspace_guard =
                    super::gateway::workspace_refresh_barrier().read_owned().await;
                if super::gateway::workspace_restore_epoch() != restore_epoch {
                    None
                } else {
                    let rev = managed.with_store_mut(|store| {
                        store
                            .update_benchmark_video(&video_id, Utc::now(), |item| {
                                item.download_state = BenchmarkVideoDownloadState::Failed;
                                item.download_error = Some(msg.clone());
                            })
                            .map_err(|e| e.to_string())?;
                        Ok(store.snapshot().revision)
                    })?;
                    Some(rev)
                }
            };
            if let Some(rev) = rev_opt {
                progress_cb(MediaDownloadProgressEvent {
                    video_id,
                    fraction: None,
                    stage_text: "下载失败".into(),
                    state: "failed".into(),
                    error: Some(msg.clone()),
                });
                on_state_updated("benchmark_download_failed", rev);
            }
            Err(msg)
        }
    }
}

#[tauri::command]
pub async fn download_benchmark_video<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    managed: tauri::State<'_, ManagedWorkspaceStore>,
    downloader: tauri::State<'_, ManagedBenchmarkDownloader>,
    active_downloads: tauri::State<'_, ManagedActiveDownloads>,
    video_id: String,
) -> Result<BenchmarkVideoDto, String> {
    let app_prog = app.clone();
    download_benchmark_video_with_store(
        &managed,
        &downloader.downloader,
        &active_downloads.tokens,
        video_id,
        move |evt| {
            let _ = app_prog.emit(EVENT_DOWNLOAD_PROGRESS, evt);
        },
        |reason, rev| emit_state_updated(&app, reason, rev),
    )
    .await
}

#[tauri::command]
pub fn cancel_benchmark_download(
    active_downloads: tauri::State<'_, ManagedActiveDownloads>,
    video_id: String,
) -> Result<bool, String> {
    let guard = active_downloads
        .tokens
        .lock()
        .map_err(|_| "download lock poisoned".to_string())?;
    if let Some(token) = guard.get(&video_id) {
        token.cancel();
        Ok(true)
    } else {
        Ok(false)
    }
}

const MAX_EXPORT_PNG_BYTES: usize = 20 * 1024 * 1024;
const PNG_MAGIC_BYTES: &[u8; 8] = b"\x89PNG\r\n\x1a\n";

fn sanitize_png_file_stem(raw: &str) -> String {
    let trimmed = raw.trim();
    let without_ext = trimmed
        .strip_suffix(".png")
        .or_else(|| trimmed.strip_suffix(".PNG"))
        .unwrap_or(trimmed);
    let cleaned: String = without_ext
        .chars()
        .map(|ch| {
            if ch.is_control()
                || matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
            {
                '-'
            } else {
                ch
            }
        })
        .collect();
    let compact = cleaned
        .trim_matches(|c: char| c == '.' || c == '-' || c.is_whitespace())
        .chars()
        .take(96)
        .collect::<String>();
    if compact.is_empty() {
        format!("inchwise-card-{}", Utc::now().format("%Y%m%d-%H%M%S"))
    } else {
        compact
    }
}

pub fn export_png_to_dir(
    dir: &Path,
    file_name: &str,
    png_base64: &str,
) -> Result<String, String> {
    let raw_b64 = png_base64
        .trim()
        .strip_prefix("data:image/png;base64,")
        .unwrap_or(png_base64.trim());
    if raw_b64.is_empty() {
        return Err("PNG 图像内容为空，无法导出。".to_string());
    }
    if raw_b64.len() > (MAX_EXPORT_PNG_BYTES * 4) / 3 + 64 {
        return Err("PNG 图像超过 20MB 导出上限。".to_string());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(raw_b64)
        .map_err(|e| format!("PNG Base64 解码失败：{e}"))?;
    if bytes.len() > MAX_EXPORT_PNG_BYTES {
        return Err("PNG 图像超过 20MB 导出上限。".to_string());
    }
    if bytes.len() < PNG_MAGIC_BYTES.len() || &bytes[..PNG_MAGIC_BYTES.len()] != PNG_MAGIC_BYTES {
        return Err("无效的 PNG 图像数据。".to_string());
    }

    std::fs::create_dir_all(dir).map_err(|e| format!("无法创建导出目录：{e}"))?;
    let stem = sanitize_png_file_stem(file_name);

    for attempt in 0..100_u32 {
        let candidate_name = if attempt == 0 {
            format!("{stem}.png")
        } else {
            format!("{stem}-{attempt}.png")
        };
        let target = dir.join(&candidate_name);
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target)
        {
            Ok(mut file) => {
                file.write_all(&bytes)
                    .map_err(|e| format!("写入 PNG 文件失败：{e}"))?;
                file.sync_all().ok();
                return Ok(target.to_string_lossy().to_string());
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(format!("创建导出文件失败：{err}")),
        }
    }

    Err("下载目录同名 PNG 文件过多，请重命名后重试。".to_string())
}

#[tauri::command]
pub fn export_png_to_downloads<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    file_name: String,
    png_base64: String,
) -> Result<String, String> {
    let dir = app
        .path()
        .download_dir()
        .or_else(|_| app.path().desktop_dir())
        .unwrap_or_else(|_| std::env::temp_dir());
    export_png_to_dir(&dir, &file_name, &png_base64)
}

#[cfg(test)]
mod tests {
    use super::{
        ensure_cached_image_with_cache, export_png_to_dir, install_cached_image_if_current,
    };
    use base64::Engine as _;
    use crate::commands::gateway::{
        bump_workspace_restore_epoch, workspace_refresh_barrier, workspace_restore_epoch,
    };
    use crate::media::image_cache::TestImageTransportOverrides;
    use crate::media::{
        CachedRemoteImage, ImageFolder, MediaError, RemoteImageCache,
    };
    use std::collections::HashMap;
    use std::net::SocketAddr;
    use std::sync::Arc;
    use std::time::Duration;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tokio::sync::Notify;

    async fn spawn_paused_image_transport() -> (SocketAddr, Arc<Notify>, Arc<Notify>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let entered = Arc::new(Notify::new());
        let release = Arc::new(Notify::new());
        let entered_server = Arc::clone(&entered);
        let release_server = Arc::clone(&release);

        tokio::spawn(async move {
            let Ok((mut stream, _)) = listener.accept().await else {
                return;
            };
            let mut request = vec![0_u8; 4096];
            let mut total = 0;
            while total < request.len() {
                let Ok(read) = stream.read(&mut request[total..]).await else {
                    return;
                };
                if read == 0 {
                    return;
                }
                total += read;
                if request[..total].windows(4).any(|part| part == b"\r\n\r\n") {
                    break;
                }
            }

            let first = b"\x89PNG\r\n\x1a\n";
            let second = b"\x00\x00\x00\x0d";
            let header = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nContent-Type: image/png\r\nConnection: close\r\n\r\n",
                first.len() + second.len()
            );
            if stream.write_all(header.as_bytes()).await.is_err()
                || stream.write_all(first).await.is_err()
            {
                return;
            }
            entered_server.notify_one();
            release_server.notified().await;
            let _ = stream.write_all(second).await;
            let _ = stream.shutdown().await;
        });

        (addr, entered, release)
    }

    async fn acquire_restore_write_lock_after_download_starts(
        entered: &Notify,
        release: &Notify,
    ) {
        entered.notified().await;
        let barrier = workspace_refresh_barrier();
        let write_guard = tokio::time::timeout(Duration::from_secs(1), barrier.write())
            .await
            .expect("workspace restore must not wait for image network I/O");
        bump_workspace_restore_epoch();
        release.notify_one();
        drop(write_guard);
    }

    fn test_cache(root: &std::path::Path, addr: SocketAddr) -> RemoteImageCache {
        let mut host_addrs = HashMap::new();
        host_addrs.insert("i0.hdslb.com".to_string(), addr);
        RemoteImageCache::with_test_overrides(
            root,
            TestImageTransportOverrides {
                host_addrs,
                allow_http_for_overridden_hosts: true,
            },
            Some(Duration::from_secs(5)),
        )
    }

    #[tokio::test]
    async fn stale_image_downloads_release_barrier_and_skip_cache_commits() {
        let dir = tempfile::tempdir().unwrap();
        let (helper_addr, helper_entered, helper_release) = spawn_paused_image_transport().await;
        let cache = Arc::new(test_cache(dir.path(), helper_addr));
        let old = CachedRemoteImage {
            contents: b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0d".to_vec(),
            file_extension: "png".into(),
            content_type: "image/png".into(),
            source_fingerprint: Some("old-fingerprint".into()),
        };
        cache.install(ImageFolder::Avatars, "existing", &old).unwrap();
        let existing_path = cache.file(ImageFolder::Avatars, "existing").unwrap();

        let helper_cache = Arc::clone(&cache);
        let helper = tokio::spawn(async move {
            ensure_cached_image_with_cache(
                &helper_cache,
                ImageFolder::Avatars,
                "existing",
                "https://i0.hdslb.com/helper.png",
            )
            .await
        });
        acquire_restore_write_lock_after_download_starts(&helper_entered, &helper_release).await;
        assert_eq!(
            helper.await.unwrap().unwrap_err(),
            "工作区已恢复备份，已中止写入旧缓存图片。"
        );
        assert_eq!(std::fs::read(&existing_path).unwrap(), old.contents);

        let (cache_addr, cache_entered, cache_release) = spawn_paused_image_transport().await;
        let direct_cache = Arc::new(test_cache(dir.path(), cache_addr));
        let direct_cache_task = Arc::clone(&direct_cache);
        let direct = tokio::spawn(async move {
            direct_cache_task
                .ensure_cached(
                    ImageFolder::Avatars,
                    "new-image",
                    "https://i0.hdslb.com/direct.png",
                )
                .await
        });
        acquire_restore_write_lock_after_download_starts(&cache_entered, &cache_release).await;
        assert!(matches!(direct.await.unwrap(), Err(MediaError::Cancelled)));
        assert!(!dir.path().join("avatars/new-image.png").exists());
        assert_eq!(cache.files(ImageFolder::Avatars).len(), 1);
    }

    #[tokio::test]
    async fn stale_epoch_rejects_image_cache_commit_without_writing_or_overwriting() {
        let dir = tempfile::tempdir().unwrap();
        let cache = RemoteImageCache::new(dir.path());
        let old = CachedRemoteImage {
            contents: b"\x89PNG\r\n\x1a\nold".to_vec(),
            file_extension: "png".into(),
            content_type: "image/png".into(),
            source_fingerprint: Some("old".into()),
        };
        let new = CachedRemoteImage {
            contents: b"\x89PNG\r\n\x1a\nnew".to_vec(),
            file_extension: "png".into(),
            content_type: "image/png".into(),
            source_fingerprint: Some("new".into()),
        };
        cache
            .install(ImageFolder::Avatars, "existing", &old)
            .unwrap();
        let restore_epoch = workspace_restore_epoch();
        bump_workspace_restore_epoch();

        let new_result = install_cached_image_if_current(
            &cache,
            ImageFolder::Avatars,
            "new",
            &new,
            restore_epoch,
        )
        .await;
        assert_eq!(
            new_result.unwrap_err(),
            "工作区已恢复备份，已中止写入旧缓存图片。"
        );
        assert!(!cache
            .directory_for(ImageFolder::Avatars)
            .join("new.png")
            .exists());

        let overwrite_result = install_cached_image_if_current(
            &cache,
            ImageFolder::Avatars,
            "existing",
            &new,
            restore_epoch,
        )
        .await;
        assert_eq!(
            overwrite_result.unwrap_err(),
            "工作区已恢复备份，已中止写入旧缓存图片。"
        );
        let existing_path = cache.file(ImageFolder::Avatars, "existing").unwrap();
        assert_eq!(std::fs::read(existing_path).unwrap(), old.contents);
    }

    #[tokio::test]
    async fn ensure_cached_image_helper_returns_existing_cached_file() {
        let dir = tempfile::tempdir().unwrap();
        let cache = RemoteImageCache::new(dir.path());
        let image = CachedRemoteImage {
            contents: b"\x89PNG\r\n\x1a\nexisting".to_vec(),
            file_extension: "png".into(),
            content_type: "image/png".into(),
            source_fingerprint: Some(crate::media::sha256_hex(
                "https://i0.hdslb.com/example.png".as_bytes(),
            )),
        };
        cache
            .install(ImageFolder::Avatars, "cached", &image)
            .unwrap();
        let path = ensure_cached_image_with_cache(
            &cache,
            ImageFolder::Avatars,
            "cached",
            "https://i0.hdslb.com/example.png",
        )
        .await
        .unwrap();
        assert_eq!(path, cache.file(ImageFolder::Avatars, "cached").unwrap());
    }

    #[test]
    fn export_png_to_dir_validates_magic_sanitizes_name_and_avoids_overwrite() {
        let dir = tempfile::tempdir().unwrap();
        let valid_png = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDRtest";
        let b64 = base64::engine::general_purpose::STANDARD.encode(valid_png);

        // Traversal characters are sanitized and never leave target dir
        let saved1 = export_png_to_dir(
            dir.path(),
            "../../evil/inchwise-card.png",
            &format!("data:image/png;base64,{b64}"),
        )
        .unwrap();
        let p1 = std::path::PathBuf::from(&saved1);
        assert_eq!(p1.parent().unwrap(), dir.path());
        assert_eq!(std::fs::read(&p1).unwrap(), valid_png);

        // Second export with same name suffixes -1 instead of overwriting
        let saved2 = export_png_to_dir(dir.path(), "../../evil/inchwise-card.png", &b64).unwrap();
        let p2 = std::path::PathBuf::from(&saved2);
        assert_ne!(p1, p2);
        assert!(p2.file_name().unwrap().to_string_lossy().ends_with("-1.png"));
        assert_eq!(std::fs::read(&p2).unwrap(), valid_png);

        // Non-PNG bytes rejected
        let not_png = base64::engine::general_purpose::STANDARD.encode(b"<html>not png</html>");
        assert!(export_png_to_dir(dir.path(), "bad.png", &not_png).is_err());
    }
}
