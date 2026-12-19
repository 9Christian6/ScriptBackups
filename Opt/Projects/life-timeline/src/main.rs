mod foldersync;
mod index;
mod location_tracker;

use axum::{
    Json, Router,
    extract::{Path as RequestPath, Request, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use chrono::NaiveDate;
use index::{Index, Sources};
use serde::Serialize;
use serde_json::json;
use std::{
    env, fs,
    os::unix::fs::DirBuilderExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        Arc, RwLock,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};
use tokio::sync::Semaphore;
use tower_http::services::ServeFile;

#[derive(Clone)]
struct App {
    index: Arc<RwLock<Option<Index>>>,
    cache: PathBuf,
    renders: Arc<Semaphore>,
    sync: Arc<Semaphore>,
    sync_config: PathBuf,
    port: u16,
}

#[derive(Serialize)]
struct DaySummary {
    date: NaiveDate,
    photos: usize,
    journal: usize,
    routes: usize,
}

fn asset(body: &'static str, content_type: &'static str) -> Response {
    ([(header::CONTENT_TYPE, content_type)], body).into_response()
}

async fn private_http(State(app): State<App>, request: Request, next: Next) -> Response {
    let host = format!("127.0.0.1:{}", app.port);
    let valid_host = request
        .headers()
        .get(header::HOST)
        .is_some_and(|value| value == host.as_str());
    if !valid_host {
        return StatusCode::MISDIRECTED_REQUEST.into_response();
    }
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    for (name, value) in [
        ("cache-control", "no-store"),
        ("referrer-policy", "no-referrer"),
        ("x-content-type-options", "nosniff"),
        ("cross-origin-resource-policy", "same-origin"),
        (
            "content-security-policy",
            "default-src 'self'; img-src 'self' data: https://tile.openstreetmap.org; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
        ),
    ] {
        headers.insert(name, HeaderValue::from_static(value));
    }
    response
}

async fn summary(State(app): State<App>) -> Json<serde_json::Value> {
    let state = app.index.read().unwrap();
    let Some(index) = state.as_ref() else {
        return Json(json!({ "loading": true }));
    };
    let days: Vec<_> = index
        .days
        .iter()
        .rev()
        .map(|(&date, day)| DaySummary {
            date,
            photos: day.photos.len(),
            journal: day.journal.len(),
            routes: day.routes.len(),
        })
        .collect();
    Json(json!({
        "days": days,
        "media": index.media.len(),
        "journals": index.days.values().map(|day| day.journal.len()).sum::<usize>(),
        "routes": index.routes.len(),
        "undated": index.undated.iter().map(|id| &index.routes[id]).map(route_link).collect::<Vec<_>>(),
        "warnings": index.warnings,
    }))
}

async fn sync_photos(State(app): State<App>, headers: HeaderMap) -> Response {
    let origin = format!("http://127.0.0.1:{}", app.port);
    if headers
        .get(header::ORIGIN)
        .is_none_or(|value| value != origin.as_str())
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Ok(permit) = app.sync.try_acquire_owned() else {
        return (
            StatusCode::CONFLICT,
            Json(json!({ "message": "A sync request is being sent." })),
        )
            .into_response();
    };
    let result = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        foldersync::send(&app.sync_config)
    })
    .await;
    let (status, message) = match result {
        Ok(Ok(())) => (
            StatusCode::ACCEPTED,
            "Sync requested. Check FolderSync on the Pixel for progress.",
        ),
        Ok(Err(message)) => (StatusCode::SERVICE_UNAVAILABLE, message),
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            "Could not send the sync request.",
        ),
    };
    (status, Json(json!({ "message": message }))).into_response()
}

fn route_link(route: &index::Route) -> serde_json::Value {
    json!({ "id": route.id, "name": route.name })
}

async fn day(
    State(app): State<App>,
    RequestPath(date): RequestPath<NaiveDate>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    let state = app.index.read().unwrap();
    let index = state.as_ref().ok_or(StatusCode::SERVICE_UNAVAILABLE)?;
    let day = index.days.get(&date).ok_or(StatusCode::NOT_FOUND)?;
    Ok(Json(json!({
        "photos": day.photos.iter().map(|id| &index.media[id]).collect::<Vec<_>>(),
        "journal": day.journal,
        "routes": day.routes.iter().map(|id| route_link(&index.routes[id])).collect::<Vec<_>>(),
    })))
}

async fn route(
    State(app): State<App>,
    RequestPath(id): RequestPath<String>,
) -> Result<Json<index::Route>, StatusCode> {
    let state = app.index.read().unwrap();
    let index = state.as_ref().ok_or(StatusCode::SERVICE_UNAVAILABLE)?;
    Ok(Json(
        index.routes.get(&id).ok_or(StatusCode::NOT_FOUND)?.clone(),
    ))
}

async fn serve(path: &Path, request: Request) -> Response {
    ServeFile::new(path).try_call(request).await.map_or_else(
        |_| StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        IntoResponse::into_response,
    )
}

async fn route_file(
    State(app): State<App>,
    RequestPath(id): RequestPath<String>,
    request: Request,
) -> Result<Response, StatusCode> {
    let path = {
        let state = app.index.read().unwrap();
        let index = state.as_ref().ok_or(StatusCode::SERVICE_UNAVAILABLE)?;
        index
            .routes
            .get(&id)
            .ok_or(StatusCode::NOT_FOUND)?
            .path
            .clone()
    };
    let mut response = serve(&path, request).await;
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
    response.headers_mut().insert(
        header::CONTENT_DISPOSITION,
        HeaderValue::from_static("attachment"),
    );
    Ok(response)
}

fn find_media(app: &App, id: &str) -> Result<index::Media, StatusCode> {
    let state = app.index.read().unwrap();
    let index = state.as_ref().ok_or(StatusCode::SERVICE_UNAVAILABLE)?;
    index.media.get(id).cloned().ok_or(StatusCode::NOT_FOUND)
}

async fn original(
    State(app): State<App>,
    RequestPath(id): RequestPath<String>,
    request: Request,
) -> Result<Response, StatusCode> {
    Ok(serve(&find_media(&app, &id)?.path, request).await)
}

async fn thumbnail(
    State(app): State<App>,
    RequestPath(id): RequestPath<String>,
    request: Request,
) -> Result<Response, StatusCode> {
    render(app, id, request, 440).await
}

async fn preview(
    State(app): State<App>,
    RequestPath(id): RequestPath<String>,
    request: Request,
) -> Result<Response, StatusCode> {
    render(app, id, request, 2000).await
}

async fn render(
    app: App,
    id: String,
    request: Request,
    size: usize,
) -> Result<Response, StatusCode> {
    let media = find_media(&app, &id)?;
    let output = app.cache.join(format!("v1-{id}-{size}.jpg"));
    if !output.is_file() {
        let permit = app
            .renders
            .acquire_owned()
            .await
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
        let output = output.clone();
        let valid = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            output.is_file() || create_thumbnail(&media, &output, size)
        })
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        if !valid {
            return Err(StatusCode::UNPROCESSABLE_ENTITY);
        }
    }
    Ok(serve(&output, request).await)
}

fn create_thumbnail(media: &index::Media, output: &Path, size: usize) -> bool {
    static SEQUENCE: AtomicU64 = AtomicU64::new(0);
    let number = SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let temporary = output.with_extension(format!("{}-{number}.tmp.jpg", std::process::id()));
    let status = if media.video {
        Command::new("ffmpeg")
            .args(["-nostdin", "-v", "error", "-threads", "1", "-i"])
            .arg(&media.path)
            .args(["-vf", &format!("scale=w='min({size},iw)':h='min({size},ih)':force_original_aspect_ratio=decrease"),
                "-frames:v", "1", "-threads", "1", "-q:v", "3"])
            .arg(&temporary).stderr(Stdio::null()).status()
    } else {
        let mut frame = media.path.as_os_str().to_os_string();
        frame.push("[0]");
        Command::new("convert")
            .args(["-limit", "thread", "1"])
            .arg(frame)
            .args([
                "-auto-orient",
                "-thumbnail",
                &format!("{size}x{size}>"),
                "-strip",
                "-quality",
                "84",
            ])
            .arg(&temporary)
            .stderr(Stdio::null())
            .status()
    };
    if status.is_ok_and(|status| status.success()) && fs::rename(&temporary, output).is_ok() {
        return true;
    }
    let _ = fs::remove_file(temporary);
    false
}

fn configured_path(key: &str, fallback: PathBuf) -> PathBuf {
    env::var_os(key).map_or(fallback, PathBuf::from)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let home = PathBuf::from(env::var_os("HOME").ok_or("HOME is unset")?);
    let cache_home = configured_path("XDG_CACHE_HOME", home.join(".cache"));
    let data_home = configured_path("XDG_DATA_HOME", home.join(".local/share"));
    let config_home = configured_path("XDG_CONFIG_HOME", home.join(".config"));
    let sources = Sources {
        photos: configured_path("TIMELINE_PHOTOS", home.join("Pictures/Pixel")),
        journal: configured_path("TIMELINE_JOURNAL", home.join("Documents/Tagebuch.txt")),
        routes: configured_path("TIMELINE_ROUTES", data_home.join("life-timeline/routes")),
    };
    let cache = configured_path("TIMELINE_CACHE", cache_home.join("life-timeline"));
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&cache)?;
    let port = env::var("TIMELINE_PORT")
        .unwrap_or_else(|_| "4001".to_owned())
        .parse()?;
    let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)).await?;
    let app = App {
        index: Arc::default(),
        cache,
        renders: Arc::new(Semaphore::new(3)),
        sync: Arc::new(Semaphore::new(1)),
        sync_config: config_home.join("life-timeline/foldersync-url"),
        port: listener.local_addr()?.port(),
    };
    let index = Arc::clone(&app.index);
    std::thread::spawn(move || {
        loop {
            let previous = index
                .read()
                .unwrap()
                .as_ref()
                .map(|index| index.media.clone())
                .unwrap_or_default();
            let scanned = index::scan(&sources, &previous);
            if previous.is_empty() {
                eprintln!(
                    "Indexed {} media items and {} walking routes",
                    scanned.media.len(),
                    scanned.routes.len()
                );
            }
            *index.write().unwrap() = Some(scanned);
            std::thread::sleep(Duration::from_secs(60));
        }
    });
    let router = Router::new()
        .route(
            "/",
            get(|| async {
                asset(
                    include_str!("../web/index.html"),
                    "text/html; charset=utf-8",
                )
            }),
        )
        .route(
            "/style.css",
            get(|| async { asset(include_str!("../web/style.css"), "text/css; charset=utf-8") }),
        )
        .route(
            "/app.js",
            get(|| async {
                asset(
                    include_str!("../web/app.js"),
                    "text/javascript; charset=utf-8",
                )
            }),
        )
        .route(
            "/vendor/leaflet/leaflet.css",
            get(|| async {
                asset(
                    include_str!("../web/vendor/leaflet/leaflet.css"),
                    "text/css; charset=utf-8",
                )
            }),
        )
        .route(
            "/vendor/leaflet/leaflet.js",
            get(|| async {
                asset(
                    include_str!("../web/vendor/leaflet/leaflet.js"),
                    "text/javascript; charset=utf-8",
                )
            }),
        )
        .route("/ping", get(|| async { StatusCode::NO_CONTENT }))
        .route("/api/summary", get(summary))
        .route("/api/sync-photos", post(sync_photos))
        .route("/api/day/{date}", get(day))
        .route("/api/route/{id}", get(route))
        .route("/route-file/{id}", get(route_file))
        .route("/media/{id}", get(original))
        .route("/thumb/{id}", get(thumbnail))
        .route("/preview/{id}", get(preview))
        .layer(middleware::from_fn_with_state(app.clone(), private_http))
        .with_state(app);
    eprintln!(
        "Life Timeline listening at http://127.0.0.1:{}",
        listener.local_addr()?.port()
    );
    axum::serve(listener, router).await?;
    Ok(())
}
