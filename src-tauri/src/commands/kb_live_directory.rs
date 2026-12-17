use super::{
    checked_source, files, forbidden_link, source_ref, stat_revision, DirectoryPage, Entry,
    MAX_PAGE, PAGE_BYTES,
};
use crate::{db, models::new_id};
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use rusqlite::Connection;
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};
use tauri::{Emitter, WebviewWindow};

const MAX_SNAPSHOT_BYTES: usize = 32 * 1024 * 1024;
const MAX_SNAPSHOTS: usize = 32;
const MAX_WATCHED: usize = 96;
const MAX_IDENTITIES: usize = 16_384;
const SNAPSHOT_AGE: Duration = Duration::from_secs(120);

type Scope = (String, String);
struct DirectoryEntry {
    uri: String,
    name: String,
    sort: String,
    dir: bool,
    size: u64,
    revision: String,
}
struct Listing {
    scope: Scope,
    source: String,
    parent: String,
    revision: String,
    entries: Vec<DirectoryEntry>,
    bytes: usize,
    touched: Instant,
}
#[derive(Default)]
struct Runtime {
    pages: HashMap<String, Listing>,
    watches: HashMap<Scope, WatchSet>,
    in_flight: HashMap<Scope, HashSet<String>>,
    identities: HashMap<String, HashMap<String, (String, String)>>,
}
struct WatchSet {
    token: String,
    root: PathBuf,
    paths: HashSet<PathBuf>,
    watcher: RecommendedWatcher,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Change {
    library_id: String,
    parents: Option<Vec<String>>,
}

fn runtime() -> &'static Mutex<Runtime> {
    static RUNTIME: OnceLock<Mutex<Runtime>> = OnceLock::new();
    RUNTIME.get_or_init(|| Mutex::new(Runtime::default()))
}

pub(in crate::commands::knowledge) fn resolve_visible(
    library: &str,
    source: &Path,
    id: &str,
) -> Option<String> {
    let state = runtime().lock().ok()?;
    let (root, uri) = state.identities.get(library)?.get(id)?;
    (Path::new(root) == source).then(|| uri.clone())
}

pub(super) fn close_window(owner: &str) {
    let watches = if let Ok(mut state) = runtime().lock() {
        state.pages.retain(|_, listing| listing.scope.0 != owner);
        let scopes: Vec<_> = state
            .watches
            .keys()
            .filter(|scope| scope.0 == owner)
            .cloned()
            .collect();
        scopes
            .into_iter()
            .filter_map(|scope| state.watches.remove(&scope))
            .collect::<Vec<_>>()
    } else {
        Vec::new()
    };
    drop(watches);
}

#[tauri::command]
pub fn kb_live_directory_close(window: WebviewWindow, library_id: String, session: String) {
    let scope = (window.label().to_owned(), library_id);
    let watch = runtime().lock().ok().and_then(|mut state| {
        if state
            .watches
            .get(&scope)
            .is_none_or(|watch| watch.token != session)
        {
            return None;
        }
        state.pages.retain(|_, listing| listing.scope != scope);
        state.watches.remove(&scope)
    });
    // Some watcher backends wait for their callbacks when dropped.
    drop(watch);
}

fn ignored_card_change(root: &Path, path: &Path) -> bool {
    path.strip_prefix(root).ok().is_some_and(|relative| relative.components().any(|part| {
        matches!(part, std::path::Component::Normal(name) if name.to_str().is_some_and(files::is_card_namespace_component))
    }))
}
fn ensure_watch(
    window: &WebviewWindow,
    scope: &Scope,
    session: &str,
    root: &Path,
    directory: &Path,
) {
    let mut state = match runtime().lock() {
        Ok(state) => state,
        Err(_) => return,
    };
    let replace = state
        .watches
        .get(scope)
        .is_some_and(|watch| watch.root != root || watch.token != session);
    if replace {
        let old = state.watches.remove(scope);
        drop(state);
        drop(old);
        state = match runtime().lock() {
            Ok(state) => state,
            Err(_) => return,
        };
    }
    if !state.watches.contains_key(scope) {
        let window = window.clone();
        let library_id = scope.1.clone();
        let source = root.to_owned();
        let Ok(watcher) =
            notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
                let parents = match event {
                    Ok(event) if !event.need_rescan() => {
                        if matches!(event.kind, EventKind::Access(_)) {
                            return;
                        }
                        let mut parents = HashSet::new();
                        for path in event.paths {
                            if ignored_card_change(&source, &path)
                                || path
                                    .file_name()
                                    .and_then(|name| name.to_str())
                                    .is_some_and(|name| name.starts_with(".nestcraft-kb-save-"))
                            {
                                continue;
                            }
                            // A directory may itself have been replaced or deleted.
                            if path == source {
                                let _ = window.emit(
                                    "kb-live-directory",
                                    Change {
                                        library_id: library_id.clone(),
                                        parents: None,
                                    },
                                );
                                return;
                            }
                            if let Some(parent) = path
                                .parent()
                                .and_then(|parent| parent.strip_prefix(&source).ok())
                            {
                                if let Some(uri) = parent.to_str() {
                                    parents.insert(uri.replace('\\', "/"));
                                }
                            }
                        }
                        if parents.is_empty() {
                            return;
                        }
                        Some(parents.into_iter().collect())
                    }
                    _ => None,
                };
                let _ = window.emit(
                    "kb-live-directory",
                    Change {
                        library_id: library_id.clone(),
                        parents,
                    },
                );
            })
        else {
            return;
        };
        state.watches.insert(
            scope.clone(),
            WatchSet {
                token: session.into(),
                root: root.into(),
                paths: HashSet::new(),
                watcher,
            },
        );
    }
    if let Some(watch) = state.watches.get_mut(scope) {
        if watch.paths.len() < MAX_WATCHED
            && !watch.paths.contains(directory)
            && watch
                .watcher
                .watch(directory, RecursiveMode::NonRecursive)
                .is_ok()
        {
            watch.paths.insert(directory.into());
        }
    }
}

fn list(root: &mut files::SafeRoot, parent: &str) -> Result<(Vec<DirectoryEntry>, usize), String> {
    files::relative(parent)?;
    if parent.split('/').any(files::is_card_namespace_component) {
        return Ok((Vec::new(), 0));
    }
    let path = root
        .parent(parent)
        .map_err(|error| format!("DIRECTORY_UNAVAILABLE: {error}"))?;
    let before = fs::symlink_metadata(&path).and_then(|m| m.modified()).ok();
    let mut entries = Vec::new();
    let mut bytes: usize = 0;
    for item in fs::read_dir(&path).map_err(|error| format!("DIRECTORY_UNAVAILABLE: {error}"))? {
        let item = item.map_err(|error| format!("DIRECTORY_READ_FAILED: {error}"))?;
        let Ok(name) = item.file_name().into_string() else {
            continue;
        };
        if name == ".git"
            || name == "node_modules"
            || name.starts_with(".nestcraft-kb-save-")
            || files::is_card_namespace_component(&name)
        {
            continue;
        }
        let Ok(uri) = files::child_uri(parent, &name) else {
            continue;
        };
        let metadata = match item.metadata() {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => continue,
        };
        if forbidden_link(&metadata) || (!metadata.is_dir() && !metadata.is_file()) {
            continue;
        }
        let sort = name.to_lowercase();
        bytes += uri.len() + name.len() + sort.len() + 256;
        if bytes > MAX_SNAPSHOT_BYTES {
            return Err("DIRECTORY_BUDGET: 单层目录快照超出内存预算".into());
        }
        entries.push(DirectoryEntry {
            uri,
            name,
            sort,
            dir: metadata.is_dir(),
            size: if metadata.is_file() {
                metadata.len()
            } else {
                0
            },
            revision: stat_revision(&metadata),
        });
    }
    root.verify()
        .map_err(|error| format!("DIRECTORY_CHANGED: {error}"))?;
    if fs::symlink_metadata(&path).and_then(|m| m.modified()).ok() != before {
        return Err("DIRECTORY_CHANGED".into());
    }
    entries.sort_unstable_by(|a, b| (!a.dir, &a.sort, &a.uri).cmp(&(!b.dir, &b.sort, &b.uri)));
    Ok((entries, bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cr142_card_namespace_is_hidden_and_does_not_trigger_original_changes() {
        let directory = std::env::temp_dir().join(new_id("kb-live-cards"));
        fs::create_dir_all(directory.join(".cards/nested")).unwrap();
        fs::write(directory.join("original.md"), "original").unwrap();
        fs::write(directory.join(".cards-note.md"), "similar original name").unwrap();
        fs::write(directory.join(".cards/authority.card.md"), "derived").unwrap();
        fs::write(directory.join(".cards/.card-write.pending"), "uncommitted").unwrap();
        let mut root = files::SafeRoot::new(&directory).unwrap();
        let (entries, _) = list(&mut root, "").unwrap();
        assert_eq!(entries.len(), 2);
        assert!(!entries
            .iter()
            .any(|entry| files::is_card_namespace_component(&entry.name)));
        assert!(list(&mut root, ".cards/nested").unwrap().0.is_empty());
        assert!(ignored_card_change(
            &directory,
            &directory.join(".cards/authority.card.md")
        ));
        assert!(ignored_card_change(
            &directory,
            &directory.join("notes/.cards/.card-write.pending")
        ));
        assert!(!ignored_card_change(
            &directory,
            &directory.join(".cards-note.md")
        ));
        assert!(!ignored_card_change(
            &directory,
            &directory.join("notes/original.md")
        ));
        #[cfg(windows)]
        assert!(ignored_card_change(
            &directory,
            &directory.join(".CARDS/authority.card.md")
        ));
        drop(root);
        fs::remove_dir_all(directory).unwrap();
    }
    #[test]
    fn directory_pages_follow_disk_and_keep_existing_identity() {
        let directory = std::env::temp_dir().join(new_id("kb-live-test"));
        fs::create_dir(&directory).unwrap();
        struct Fixture(PathBuf);
        impl Drop for Fixture {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }
        let fixture = Fixture(directory);
        fs::create_dir(fixture.0.join("child")).unwrap();
        for index in 0..404 {
            fs::write(fixture.0.join(format!("note-{index:03}.md")), "# 本地").unwrap();
        }
        fs::write(fixture.0.join(".nestcraft-kb-save-temp"), "incomplete").unwrap();
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE kb_perf_file(libraryId TEXT,id TEXT,noteId TEXT,relativeUri TEXT,isDir INTEGER,UNIQUE(libraryId,relativeUri)); CREATE TABLE knowledge_note_index(libraryId TEXT,noteId TEXT,relativeUri TEXT); INSERT INTO kb_perf_file VALUES('library','legacy-tree','legacy-note','note-000.md',0);").unwrap();
        let mut root = files::SafeRoot::new(&fixture.0).unwrap();
        let (entries, bytes) = list(&mut root, "").unwrap();
        let scope = ("window".to_owned(), "library".to_owned());
        let listing = Listing {
            entries,
            bytes,
            scope: scope.clone(),
            source: String::new(),
            parent: String::new(),
            revision: "generation".into(),
            touched: Instant::now(),
        };
        let first = visible_page(&conn, &scope, &listing, 0, 200).unwrap();
        assert_eq!(first.items[0].title, "child");
        assert_eq!(
            (&*first.items[1].id, &*first.items[1].note_id),
            ("legacy-tree", "legacy-note")
        );
        assert_eq!(first.next_cursor.as_deref(), Some("generation:200"));
        let last = visible_page(&conn, &scope, &listing, 400, 200).unwrap();
        assert!(last.complete);
        assert_eq!(last.items.len(), 5);
        assert!(list(&mut root, "child").unwrap().0.is_empty());
        fs::rename(fixture.0.join("note-000.md"), fixture.0.join("renamed.md")).unwrap();
        let (updated, _) = list(&mut root, "").unwrap();
        assert!(updated.iter().any(|entry| entry.name == "renamed.md"));
        assert!(!updated.iter().any(|entry| entry.name == "note-000.md"));
    }
}

fn visible_page(
    conn: &Connection,
    scope: &Scope,
    listing: &Listing,
    offset: usize,
    limit: usize,
) -> Result<DirectoryPage, String> {
    let library = &scope.1;
    let candidates: Vec<_> = listing.entries.iter().skip(offset).take(limit).collect();
    let mut registered = HashMap::new();
    let mut indexed = HashMap::new();
    if !candidates.is_empty() {
        let slots = (0..candidates.len())
            .map(|_| "?")
            .collect::<Vec<_>>()
            .join(",");
        let values: Vec<&str> = std::iter::once(library.as_str())
            .chain(candidates.iter().map(|entry| entry.uri.as_str()))
            .collect();
        let mut statement = conn.prepare(&format!("SELECT relativeUri,id,noteId,isDir FROM kb_perf_file WHERE libraryId=? AND relativeUri IN ({slots})")).map_err(|e| e.to_string())?;
        let rows = statement
            .query_map(rusqlite::params_from_iter(values.iter()), |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    (
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, bool>(3)?,
                    ),
                ))
            })
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (uri, identity) = row.map_err(|e| e.to_string())?;
            registered.insert(uri, identity);
        }
        let mut statement = conn.prepare(&format!("SELECT relativeUri,noteId FROM knowledge_note_index WHERE libraryId=? AND relativeUri IN ({slots})")).map_err(|e| e.to_string())?;
        let rows = statement
            .query_map(rusqlite::params_from_iter(values.iter()), |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (uri, identity) = row.map_err(|e| e.to_string())?;
            indexed.insert(uri, identity);
        }
    }
    let mut items = Vec::new();
    let mut bytes = 512;
    for entry in candidates {
        let (id, note_id) = if let Some((id, note_id, _)) = registered
            .remove(&entry.uri)
            .filter(|row| row.2 == entry.dir)
        {
            (id, note_id)
        } else {
            let note_id = if entry.dir {
                files::dir_id(&entry.uri)
            } else {
                indexed
                    .remove(&entry.uri)
                    .unwrap_or_else(|| files::file_id(&entry.uri))
            };
            (note_id.clone(), note_id)
        };
        let row = Entry {
            id,
            note_id,
            title: entry.name.clone(),
            relative_uri: entry.uri.clone(),
            is_dir: entry.dir,
            size_bytes: entry.size.to_string(),
            source_revision: entry.revision.clone(),
            has_children: entry.dir,
        };
        bytes += serde_json::to_vec(&row)
            .map_err(|error| error.to_string())?
            .len()
            + 1;
        if bytes > PAGE_BYTES {
            break;
        }
        items.push(row);
    }
    if items.is_empty() && offset < listing.entries.len() {
        return Err("FIELD_TOO_LARGE".into());
    }
    let end = offset + items.len();
    let complete = end >= listing.entries.len();
    Ok(DirectoryPage {
        items,
        directory_revision: listing.revision.clone(),
        next_cursor: (!complete).then(|| format!("{}:{end}", listing.revision)),
        complete,
        scan_state: "ready".into(),
        task_id: None,
        error: None,
    })
}

fn remember_visible(scope: &Scope, source: &Path, items: &[Entry]) -> Result<(), String> {
    let Some(source) = source.to_str() else {
        return Ok(());
    };
    let mut state = runtime().lock().map_err(|_| "目录身份缓存不可用")?;
    if !state.identities.contains_key(&scope.1) && state.identities.len() >= 32 {
        state.identities.clear();
    }
    let identities = state.identities.entry(scope.1.clone()).or_default();
    if identities.len() + items.len() > MAX_IDENTITIES {
        identities.clear();
    }
    for item in items.iter().filter(|item| !item.is_dir) {
        if let Some((root, uri)) = identities.get(&item.note_id) {
            if root == source && uri != &item.relative_uri {
                return Err("IDENTITY_CONFLICT".into());
            }
        }
        identities.insert(
            item.note_id.clone(),
            (source.to_owned(), item.relative_uri.clone()),
        );
    }
    Ok(())
}

fn store_listing(listing: Listing) -> Result<(), String> {
    let mut state = runtime().lock().map_err(|_| "目录缓存不可用")?;
    state
        .pages
        .retain(|_, row| row.touched.elapsed() < SNAPSHOT_AGE);
    while state.pages.len() >= MAX_SNAPSHOTS
        || state.pages.values().map(|row| row.bytes).sum::<usize>() + listing.bytes
            > 64 * 1024 * 1024
    {
        let Some(oldest) = state
            .pages
            .iter()
            .min_by_key(|(_, row)| row.touched)
            .map(|(id, _)| id.clone())
        else {
            break;
        };
        state.pages.remove(&oldest);
    }
    state.pages.insert(listing.revision.clone(), listing);
    Ok(())
}

fn directory_page(
    window: &WebviewWindow,
    scope: &Scope,
    parent: String,
    cursor: Option<String>,
    limit: usize,
    session: &str,
) -> Result<DirectoryPage, String> {
    let conn = db::knowledge_connection()?;
    let source = source_ref(&conn, &scope.1)?;
    let mut root = files::SafeRoot::new(Path::new(&source))
        .map_err(|error| format!("SOURCE_UNAVAILABLE: {error}"))?;
    let path = root
        .parent(&parent)
        .map_err(|error| format!("DIRECTORY_UNAVAILABLE: {error}"))?;
    if cursor.is_none() {
        if let Ok(mut state) = runtime().lock() {
            state
                .pages
                .retain(|_, listing| listing.scope != *scope || listing.parent != parent);
        }
    }
    ensure_watch(window, scope, session, &root.path, &path);
    if let Some(cursor) = cursor {
        let (revision, offset) = cursor.split_once(':').ok_or("CURSOR_EXPIRED")?;
        let offset: usize = offset.parse().map_err(|_| "CURSOR_EXPIRED")?;
        let mut state = runtime().lock().map_err(|_| "目录缓存不可用")?;
        let listing = state.pages.get(revision).ok_or("CURSOR_EXPIRED")?;
        if listing.scope != *scope
            || listing.parent != parent
            || listing.source != source
            || listing.touched.elapsed() >= SNAPSHOT_AGE
            || offset >= listing.entries.len()
        {
            return Err("CURSOR_EXPIRED".into());
        }
        let listing = state.pages.remove(revision).expect("快照已核验");
        drop(state);
        root.verify()?;
        checked_source(&conn, &scope.1, &source)?;
        let result = visible_page(&conn, scope, &listing, offset, limit)?;
        remember_visible(scope, &root.path, &result.items)?;
        if !result.complete {
            store_listing(Listing {
                touched: Instant::now(),
                ..listing
            })?;
        }
        return Ok(result);
    }
    let (entries, bytes) = list(&mut root, &parent)?;
    checked_source(&conn, &scope.1, &source)?;
    let listing = Listing {
        scope: scope.clone(),
        source,
        parent,
        revision: new_id("kbdir"),
        entries,
        bytes,
        touched: Instant::now(),
    };
    let result = visible_page(&conn, scope, &listing, 0, limit)?;
    remember_visible(scope, &root.path, &result.items)?;
    if !result.complete {
        store_listing(listing)?;
    }
    Ok(result)
}

#[tauri::command]
pub async fn kb_live_directory_page(
    window: WebviewWindow,
    library_id: String,
    parent_uri: String,
    cursor: Option<String>,
    limit: Option<usize>,
    session: String,
) -> Result<DirectoryPage, String> {
    files::relative(&parent_uri)?;
    if session.len() > 64 || cursor.as_ref().is_some_and(|cursor| cursor.len() > 128) {
        return Err("REQUEST_ID_INVALID".into());
    }
    let scope = (window.label().to_owned(), library_id);
    {
        let mut state = runtime().lock().map_err(|_| "目录队列不可用")?;
        let active = state.in_flight.entry(scope.clone()).or_default();
        if active.len() >= 8 || !active.insert(parent_uri.clone()) {
            return Err("BUSY_RETRY".into());
        }
    }
    tokio::task::spawn_blocking(move || {
        struct Release<'a>(&'a Scope, &'a str);
        impl Drop for Release<'_> {
            fn drop(&mut self) {
                if let Ok(mut state) = runtime().lock() {
                    if let Some(active) = state.in_flight.get_mut(self.0) {
                        active.remove(self.1);
                        if active.is_empty() {
                            state.in_flight.remove(self.0);
                        }
                    }
                }
            }
        }
        static SLOTS: OnceLock<Arc<tokio::sync::Semaphore>> = OnceLock::new();
        let _release = Release(&scope, &parent_uri);
        let _permit = SLOTS
            .get_or_init(|| Arc::new(tokio::sync::Semaphore::new(6)))
            .clone()
            .try_acquire_owned()
            .map_err(|_| "BUSY_RETRY")?;
        directory_page(
            &window,
            &scope,
            parent_uri.clone(),
            cursor,
            limit.unwrap_or(MAX_PAGE).clamp(1, MAX_PAGE),
            &session,
        )
    })
    .await
    .map_err(|_| "目录读取已中断".to_owned())?
}
