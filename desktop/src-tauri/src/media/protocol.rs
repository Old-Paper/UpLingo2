use super::{MediaError, ALLOWED_MEDIA_TOP_DIRS};
use percent_encoding::{percent_decode, utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use std::borrow::Cow;
use std::io::SeekFrom;
use std::path::{Path, PathBuf};
use tauri::http::{header, Method, Request, Response, StatusCode};
use tokio::io::{AsyncReadExt, AsyncSeekExt};

pub const MEDIA_SCHEME: &str = "inchwise-media";
pub const MAX_RANGE_CHUNK_BYTES: u64 = 2 * 1024 * 1024;
pub const MAX_FULL_RESPONSE_BYTES: u64 = 500 * 1024 * 1024;

// Keep ASCII alphanumerics, `.`, `_`, `-` unencoded in path segments; encode everything else.
const MEDIA_SEGMENT_ENCODE_SET: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'.')
    .remove(b'_')
    .remove(b'-');

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RangeReject {
    Unsatisfiable,
}

pub fn register_media_protocol<R: tauri::Runtime>(
    builder: tauri::Builder<R>,
    media_root: PathBuf,
) -> tauri::Builder<R> {
    builder.register_asynchronous_uri_scheme_protocol(
        MEDIA_SCHEME,
        move |_ctx, request, responder| {
            let root = media_root.clone();
            tauri::async_runtime::spawn(async move {
                let response = handle_media_request(&root, request).await;
                responder.respond(response);
            });
        },
    )
}

pub fn build_media_url(rel_path: &str, use_https_scheme: bool) -> Result<String, MediaError> {
    let is_windows_like = cfg!(any(target_os = "windows", target_os = "android"));
    build_media_url_for_platform(rel_path, is_windows_like, use_https_scheme)
}

pub fn build_media_url_for_platform(
    rel_path: &str,
    is_windows_like: bool,
    use_https_scheme: bool,
) -> Result<String, MediaError> {
    let segments = validate_relative_media_segments(rel_path)?;
    let encoded = segments
        .iter()
        .map(|seg| utf8_percent_encode(seg, MEDIA_SEGMENT_ENCODE_SET).to_string())
        .collect::<Vec<_>>()
        .join("/");

    if is_windows_like {
        let scheme = if use_https_scheme { "https" } else { "http" };
        Ok(format!("{scheme}://{MEDIA_SCHEME}.localhost/{encoded}"))
    } else {
        Ok(format!("{MEDIA_SCHEME}://localhost/{encoded}"))
    }
}

fn validate_relative_media_segments(rel_path: &str) -> Result<Vec<String>, MediaError> {
    if rel_path.is_empty() || rel_path.contains('\\') || rel_path.contains('\0') {
        return Err(MediaError::InvalidInput(
            "media relative path must not be empty or contain backslashes/null bytes".into(),
        ));
    }
    if rel_path.starts_with('/') || rel_path.ends_with('/') {
        return Err(MediaError::InvalidInput(
            "media relative path must not start or end with '/'".into(),
        ));
    }
    let segments: Vec<String> = rel_path.split('/').map(ToString::to_string).collect();
    validate_decoded_segments(&segments)?;
    Ok(segments)
}

fn validate_decoded_segments(segments: &[String]) -> Result<&'static str, MediaError> {
    if segments.len() < 2 {
        return Err(MediaError::NotAllowed(
            "media path must include a controlled subdirectory and filename".into(),
        ));
    }
    for seg in segments {
        if seg.is_empty()
            || seg == "."
            || seg == ".."
            || seg.starts_with('.')
            || seg.contains('/')
            || seg.contains('\\')
            || seg.contains('\0')
            || seg.contains(':')
        {
            return Err(MediaError::NotAllowed(format!(
                "unsafe media path segment '{seg}'"
            )));
        }
    }
    let top = segments[0].as_str();
    if !ALLOWED_MEDIA_TOP_DIRS.contains(&top) {
        return Err(MediaError::NotAllowed(format!(
            "directory '{top}' is outside controlled media folders"
        )));
    }
    let file_name = segments.last().expect("len >= 2");
    let (_, ext) = file_name.rsplit_once('.').ok_or_else(|| {
        MediaError::NotAllowed("media file must have an allowed extension".into())
    })?;
    let mime = mime_type_for_extension(ext).ok_or_else(|| {
        MediaError::NotAllowed(format!("disallowed media file extension '.{ext}'"))
    })?;
    Ok(mime)
}

pub fn mime_type_for_extension(ext: &str) -> Option<&'static str> {
    match ext.to_ascii_lowercase().as_str() {
        "mp4" | "m4v" => Some("video/mp4"),
        "mov" => Some("video/quicktime"),
        "webm" => Some("video/webm"),
        "mkv" => Some("video/x-matroska"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "png" => Some("image/png"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "avif" => Some("image/avif"),
        "heic" => Some("image/heic"),
        _ => None,
    }
}

fn has_valid_percent_escapes(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len()
                || !bytes[i + 1].is_ascii_hexdigit()
                || !bytes[i + 2].is_ascii_hexdigit()
            {
                return false;
            }
            i += 3;
        } else {
            i += 1;
        }
    }
    true
}

struct ResolvedMediaFile {
    file: tokio::fs::File,
    content_type: &'static str,
    total_len: u64,
}

async fn resolve_controlled_media_file(
    workspace_root: &Path,
    request: &Request<Vec<u8>>,
) -> Result<ResolvedMediaFile, (StatusCode, &'static str)> {
    let uri = request.uri();

    if let Some(scheme) = uri.scheme_str() {
        if !scheme.eq_ignore_ascii_case(MEDIA_SCHEME) {
            return Err((StatusCode::FORBIDDEN, "unsupported URI scheme"));
        }
    }
    match uri.host() {
        Some(h) if h.eq_ignore_ascii_case("localhost") => {}
        _ => return Err((StatusCode::FORBIDDEN, "invalid media URI host")),
    }

    let raw_path = uri.path();
    let Some(stripped) = raw_path.strip_prefix('/') else {
        return Err((StatusCode::FORBIDDEN, "invalid media path"));
    };
    if stripped.is_empty() || stripped.starts_with('/') || stripped.ends_with('/') {
        return Err((StatusCode::FORBIDDEN, "invalid media path"));
    }

    let mut decoded_segments = Vec::new();
    for raw_seg in stripped.split('/') {
        if raw_seg.is_empty() {
            return Err((StatusCode::FORBIDDEN, "empty media path segment"));
        }
        let lower_raw = raw_seg.to_ascii_lowercase();
        if lower_raw.contains("%2f") || lower_raw.contains("%5c") || lower_raw.contains("%00") {
            return Err((StatusCode::FORBIDDEN, "encoded separator or null byte rejected"));
        }
        if !has_valid_percent_escapes(raw_seg) {
            return Err((StatusCode::BAD_REQUEST, "malformed percent encoding"));
        }
        let decoded = percent_decode(raw_seg.as_bytes())
            .decode_utf8()
            .map_err(|_| (StatusCode::BAD_REQUEST, "non-UTF-8 percent encoding"))?;
        decoded_segments.push(decoded.into_owned());
    }

    let content_type = validate_decoded_segments(&decoded_segments)
        .map_err(|_| (StatusCode::FORBIDDEN, "unsafe or non-media path"))?;

    let top_segment = &decoded_segments[0];
    let allowed_dir = workspace_root.join(top_segment);
    let allowed_dir_meta = tokio::fs::symlink_metadata(&allowed_dir)
        .await
        .map_err(|err| {
            if err.kind() == std::io::ErrorKind::NotFound {
                (StatusCode::NOT_FOUND, "media directory not found")
            } else {
                (StatusCode::FORBIDDEN, "unable to access media directory")
            }
        })?;
    if allowed_dir_meta.file_type().is_symlink() || !allowed_dir_meta.is_dir() {
        return Err((StatusCode::FORBIDDEN, "controlled directory is symlink or invalid"));
    }

    let mut cursor = allowed_dir.clone();
    let mid_len = decoded_segments.len() - 1;
    for dir_seg in &decoded_segments[1..mid_len] {
        cursor.push(dir_seg);
        let dir_meta = tokio::fs::symlink_metadata(&cursor)
            .await
            .map_err(|err| {
                if err.kind() == std::io::ErrorKind::NotFound {
                    (StatusCode::NOT_FOUND, "media subdirectory not found")
                } else {
                    (StatusCode::FORBIDDEN, "unable to inspect media subdirectory")
                }
            })?;
        if dir_meta.file_type().is_symlink() || !dir_meta.is_dir() {
            return Err((StatusCode::FORBIDDEN, "symlinked subdirectory rejected"));
        }
    }

    let candidate = cursor.join(decoded_segments.last().expect("len >= 2"));
    let file_meta = tokio::fs::symlink_metadata(&candidate)
        .await
        .map_err(|err| {
            if err.kind() == std::io::ErrorKind::NotFound {
                (StatusCode::NOT_FOUND, "media file not found")
            } else {
                (StatusCode::FORBIDDEN, "unable to inspect media file")
            }
        })?;
    if file_meta.file_type().is_symlink() || !file_meta.is_file() {
        return Err((StatusCode::FORBIDDEN, "symlink or non-regular file rejected"));
    }

    let canon_allowed = tokio::fs::canonicalize(&allowed_dir)
        .await
        .map_err(|_| (StatusCode::FORBIDDEN, "unable to canonicalize media root"))?;
    let canon_target = tokio::fs::canonicalize(&candidate)
        .await
        .map_err(|_| (StatusCode::FORBIDDEN, "unable to canonicalize target file"))?;
    if !canon_target.starts_with(&canon_allowed) {
        return Err((StatusCode::FORBIDDEN, "path escapes controlled media directory"));
    }

    // [FORK-FIX]: Read metadata and content from the same handle across Windows file replacements.
    let file = tokio::fs::File::open(&canon_target).await.map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            (StatusCode::NOT_FOUND, "media file not found")
        } else {
            (StatusCode::FORBIDDEN, "unable to open media file")
        }
    })?;
    let open_meta = file
        .metadata()
        .await
        .map_err(|_| (StatusCode::FORBIDDEN, "unable to inspect open media file"))?;
    if !open_meta.is_file() {
        return Err((StatusCode::FORBIDDEN, "non-regular file rejected"));
    }
    Ok(ResolvedMediaFile {
        file,
        content_type,
        total_len: open_meta.len(),
    })
}

pub fn parse_byte_range(header_val: &str, total: u64) -> Result<(u64, u64), RangeReject> {
    if total == 0 {
        return Err(RangeReject::Unsatisfiable);
    }
    let trimmed = header_val.trim();
    if trimmed.contains(',') {
        return Err(RangeReject::Unsatisfiable);
    }
    let Some(spec) = trimmed
        .strip_prefix("bytes=")
        .or_else(|| {
            if trimmed.len() >= 6 && trimmed[..6].eq_ignore_ascii_case("bytes=") {
                Some(&trimmed[6..])
            } else {
                None
            }
        })
    else {
        return Err(RangeReject::Unsatisfiable);
    };
    let spec = spec.trim();
    let Some((start_str, end_str)) = spec.split_once('-') else {
        return Err(RangeReject::Unsatisfiable);
    };
    if end_str.contains('-') {
        return Err(RangeReject::Unsatisfiable);
    }
    let start_str = start_str.trim();
    let end_str = end_str.trim();

    let (start, raw_end) = if start_str.is_empty() && !end_str.is_empty() {
        let suffix = end_str
            .parse::<u64>()
            .map_err(|_| RangeReject::Unsatisfiable)?;
        if suffix == 0 {
            return Err(RangeReject::Unsatisfiable);
        }
        let start = total.saturating_sub(suffix);
        (start, total - 1)
    } else if !start_str.is_empty() && end_str.is_empty() {
        let start = start_str
            .parse::<u64>()
            .map_err(|_| RangeReject::Unsatisfiable)?;
        if start >= total {
            return Err(RangeReject::Unsatisfiable);
        }
        (start, total - 1)
    } else if !start_str.is_empty() && !end_str.is_empty() {
        let start = start_str
            .parse::<u64>()
            .map_err(|_| RangeReject::Unsatisfiable)?;
        let end = end_str
            .parse::<u64>()
            .map_err(|_| RangeReject::Unsatisfiable)?;
        if start >= total || start > end {
            return Err(RangeReject::Unsatisfiable);
        }
        (start, end.min(total - 1))
    } else {
        return Err(RangeReject::Unsatisfiable);
    };

    let capped_end = raw_end.min(start.saturating_add(MAX_RANGE_CHUNK_BYTES - 1));
    Ok((start, capped_end))
}

fn empty_response(status: StatusCode) -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .status(status)
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(Cow::Borrowed(&[][..]))
        .expect("valid empty response")
}

pub async fn handle_media_request(
    workspace_root: &Path,
    request: Request<Vec<u8>>,
) -> Response<Cow<'static, [u8]>> {
    let method = request.method().clone();
    if method == Method::OPTIONS {
        return Response::builder()
            .status(StatusCode::NO_CONTENT)
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
            .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "Range")
            .header(
                header::ACCESS_CONTROL_EXPOSE_HEADERS,
                "Content-Range, Content-Length, Accept-Ranges",
            )
            .header(header::CACHE_CONTROL, "no-store")
            .body(Cow::Borrowed(&[][..]))
            .expect("valid OPTIONS response");
    }

    if method != Method::GET && method != Method::HEAD {
        return Response::builder()
            .status(StatusCode::METHOD_NOT_ALLOWED)
            .header(header::ALLOW, "GET, HEAD, OPTIONS")
            .header(header::CACHE_CONTROL, "no-store")
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .body(Cow::Borrowed(&[][..]))
            .expect("valid 405 response");
    }

    let mut resolved = match resolve_controlled_media_file(workspace_root, &request).await {
        Ok(r) => r,
        Err((status, _msg)) => return empty_response(status),
    };

    let is_head = method == Method::HEAD;

    if let Some(range_header) = request.headers().get(header::RANGE) {
        let Ok(range_str) = range_header.to_str() else {
            return build_416(resolved.total_len);
        };
        let (start, end) = match parse_byte_range(range_str, resolved.total_len) {
            Ok(bounds) => bounds,
            Err(RangeReject::Unsatisfiable) => return build_416(resolved.total_len),
        };
        let chunk_len = end - start + 1;

        if is_head {
            return Response::builder()
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_TYPE, resolved.content_type)
                .header(header::ACCEPT_RANGES, "bytes")
                .header(
                    header::CONTENT_RANGE,
                    format!("bytes {start}-{end}/{}", resolved.total_len),
                )
                .header(header::CONTENT_LENGTH, chunk_len.to_string())
                .header(header::CACHE_CONTROL, "no-store")
                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                .header(
                    header::ACCESS_CONTROL_EXPOSE_HEADERS,
                    "Content-Range, Content-Length, Accept-Ranges",
                )
                .body(Cow::Borrowed(&[][..]))
                .expect("valid 206 HEAD response");
        }

        if resolved.file.seek(SeekFrom::Start(start)).await.is_err() {
            return empty_response(StatusCode::INTERNAL_SERVER_ERROR);
        }
        let mut buf = Vec::with_capacity((chunk_len as usize).min(MAX_RANGE_CHUNK_BYTES as usize));
        if (&mut resolved.file)
            .take(chunk_len)
            .read_to_end(&mut buf)
            .await
            .is_err()
        {
            return empty_response(StatusCode::INTERNAL_SERVER_ERROR);
        }
        if buf.is_empty() {
            return build_416(resolved.total_len);
        }
        let actual_end = start + buf.len() as u64 - 1;
        return Response::builder()
            .status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_TYPE, resolved.content_type)
            .header(header::ACCEPT_RANGES, "bytes")
            .header(
                header::CONTENT_RANGE,
                format!("bytes {start}-{actual_end}/{}", resolved.total_len),
            )
            .header(header::CONTENT_LENGTH, buf.len().to_string())
            .header(header::CACHE_CONTROL, "no-store")
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(
                header::ACCESS_CONTROL_EXPOSE_HEADERS,
                "Content-Range, Content-Length, Accept-Ranges",
            )
            .body(Cow::Owned(buf))
            .expect("valid 206 response");
    }

    // No Range header -> 200 OK (with large file OOM protection)
    if resolved.total_len > MAX_FULL_RESPONSE_BYTES {
        return Response::builder()
            .status(StatusCode::PAYLOAD_TOO_LARGE)
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CACHE_CONTROL, "no-store")
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .body(Cow::Borrowed(&[][..]))
            .expect("valid 413 response");
    }

    if is_head {
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, resolved.content_type)
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CONTENT_LENGTH, resolved.total_len.to_string())
            .header(header::CACHE_CONTROL, "no-store")
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(
                header::ACCESS_CONTROL_EXPOSE_HEADERS,
                "Content-Range, Content-Length, Accept-Ranges",
            )
            .body(Cow::Borrowed(&[][..]))
            .expect("valid 200 HEAD response");
    }

    let mut buf = Vec::with_capacity(resolved.total_len as usize);
    if resolved
        .file
        .take(resolved.total_len)
        .read_to_end(&mut buf)
        .await
        .is_err()
    {
        return empty_response(StatusCode::INTERNAL_SERVER_ERROR);
    }

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, resolved.content_type)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, buf.len().to_string())
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            "Content-Range, Content-Length, Accept-Ranges",
        )
        .body(Cow::Owned(buf))
        .expect("valid 200 response")
}

fn build_416(total: u64) -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .status(StatusCode::RANGE_NOT_SATISFIABLE)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_RANGE, format!("bytes */{total}"))
        .header(header::CONTENT_LENGTH, "0")
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            "Content-Range, Content-Length, Accept-Ranges",
        )
        .body(Cow::Borrowed(&[][..]))
        .expect("valid 416 response")
}
