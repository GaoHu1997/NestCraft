//! Isolated memory SFTP peer used only by tests; no host filesystem is exposed.
use russh::server::{Auth, Msg, Server as _, Session};
use russh::{Channel, ChannelId};
use russh_sftp::protocol::{
    Attrs, Data, File, FileAttributes, Handle, Name, OpenFlags, Status, StatusCode,
};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

#[derive(Default, Clone, Debug, PartialEq, Eq)]
pub(crate) struct Memory {
    pub(crate) files: BTreeMap<String, Vec<u8>>,
    pub(crate) dirs: HashSet<String>,
    pub(crate) execs: Vec<String>,
    pub(crate) reads: usize,
    pub(crate) writes: usize,
    pub(crate) sftp_sessions: usize,
    pub(crate) metadata_paths: Vec<String>,
}
type RealpathHook = Arc<Mutex<Option<Box<dyn FnOnce() + Send>>>>;
pub(crate) struct Observation(Arc<Mutex<Memory>>, RealpathHook);
impl Observation {
    pub(crate) fn snapshot(&self) -> Memory {
        self.0.lock().unwrap().clone()
    }
    pub(crate) fn seed_file(&self, path: &str, bytes: Vec<u8>) {
        let mut memory = self.0.lock().unwrap();
        for (i, _) in path.match_indices('/').skip(1) {
            memory.dirs.insert(path[..i].into());
        }
        memory.files.insert(path.into(), bytes);
    }
    pub(crate) fn on_next_realpath(&self, f: impl FnOnce() + Send + 'static) {
        *self.1.lock().unwrap() = Some(Box::new(f));
    }
}
// Fault injection: both sessions are real; leave them open so the tested fence
// must detect registry replacement even if the old transport still works.
pub(crate) fn swap_live_slots(a: &str, b: &str) {
    let mut registry = super::CONNECTIONS.lock().unwrap();
    let a_conn = registry.get_mut(a).unwrap().connection.take().unwrap();
    let b_conn = registry
        .get_mut(b)
        .unwrap()
        .connection
        .replace(a_conn)
        .unwrap();
    registry.get_mut(a).unwrap().connection = Some(b_conn);
}
struct Peer {
    channels: HashMap<ChannelId, Channel<Msg>>,
    memory: Arc<Mutex<Memory>>,
    auth_started: Arc<AtomicUsize>,
    delay: Duration,
    realpath_hook: RealpathHook,
}
#[async_trait::async_trait]
impl russh::server::Handler for Peer {
    type Error = russh::Error;
    async fn auth_password(&mut self, user: &str, password: &str) -> Result<Auth, Self::Error> {
        self.auth_started.fetch_add(1, Ordering::SeqCst);
        tokio::time::sleep(self.delay).await;
        Ok(if user == "smoke" && password == "smoke-pass" {
            Auth::Accept
        } else {
            Auth::Reject {
                proceed_with_methods: None,
            }
        })
    }
    async fn channel_open_session(
        &mut self,
        channel: Channel<Msg>,
        _session: &mut Session,
    ) -> Result<bool, Self::Error> {
        self.channels.insert(channel.id(), channel);
        Ok(true)
    }
    async fn subsystem_request(
        &mut self,
        id: ChannelId,
        name: &str,
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        if name != "sftp" {
            session.channel_failure(id);
            return Ok(());
        }
        let channel = self.channels.remove(&id).unwrap();
        session.channel_success(id);
        self.memory.lock().unwrap().sftp_sessions += 1;
        let sftp = Sftp {
            memory: self.memory.clone(),
            read_dirs: HashSet::new(),
            realpath_hook: self.realpath_hook.clone(),
        };
        tokio::spawn(async move {
            russh_sftp::server::run(channel.into_stream(), sftp).await;
        });
        Ok(())
    }
    async fn exec_request(
        &mut self,
        id: ChannelId,
        data: &[u8],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        self.memory
            .lock()
            .unwrap()
            .execs
            .push(String::from_utf8_lossy(data).into_owned());
        session.data(
            id,
            russh::CryptoVec::from_slice(b"fixture release command accepted\n"),
        );
        session.exit_status_request(id, 0);
        session.close(id);
        Ok(())
    }
}
struct Server {
    memory: Arc<Mutex<Memory>>,
    auth_started: Arc<AtomicUsize>,
    delay: Duration,
    realpath_hook: RealpathHook,
}
impl russh::server::Server for Server {
    type Handler = Peer;
    fn new_client(&mut self, _peer: Option<std::net::SocketAddr>) -> Peer {
        Peer {
            channels: HashMap::new(),
            memory: self.memory.clone(),
            auth_started: self.auth_started.clone(),
            delay: self.delay,
            realpath_hook: self.realpath_hook.clone(),
        }
    }
}
pub async fn start(delay: Duration) -> (u16, Arc<AtomicUsize>) {
    let (port, counter, _) = start_observed(delay).await;
    (port, counter)
}
pub(crate) async fn start_observed(delay: Duration) -> (u16, Arc<AtomicUsize>, Observation) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let mut memory = Memory::default();
    memory
        .dirs
        .extend(["/".into(), "/srv".into(), "/srv/site".into()]);
    memory
        .files
        .insert("/srv/site/readme.txt".into(), b"fixture body".to_vec());
    let memory = Arc::new(Mutex::new(memory));
    let realpath_hook = RealpathHook::default();
    let observation = Observation(memory.clone(), realpath_hook.clone());
    let counter = Arc::new(AtomicUsize::new(0));
    let mut server = Server {
        memory,
        auth_started: counter.clone(),
        delay,
        realpath_hook,
    };
    let config = Arc::new(russh::server::Config {
        keys: vec![russh::keys::key::KeyPair::generate_ed25519().unwrap()],
        ..Default::default()
    });
    tokio::spawn(async move {
        let _ = server.run_on_socket(config, &listener).await;
    });
    (port, counter, observation)
}
fn status(id: u32) -> Status {
    Status {
        id,
        status_code: StatusCode::Ok,
        error_message: "ok".into(),
        language_tag: "en".into(),
    }
}
fn attrs(directory: bool, size: usize) -> FileAttributes {
    let mut a = FileAttributes::default();
    if directory {
        a.set_dir(true);
    } else {
        a.set_regular(true);
    }
    a.size = Some(size as u64);
    a
}
struct Sftp {
    memory: Arc<Mutex<Memory>>,
    read_dirs: HashSet<String>,
    realpath_hook: RealpathHook,
}
impl russh_sftp::server::Handler for Sftp {
    type Error = StatusCode;
    fn unimplemented(&self) -> StatusCode {
        StatusCode::OpUnsupported
    }
    async fn close(&mut self, id: u32, _handle: String) -> Result<Status, StatusCode> {
        self.read_dirs.remove(&_handle);
        Ok(status(id))
    }
    async fn opendir(&mut self, id: u32, path: String) -> Result<Handle, StatusCode> {
        if !self.memory.lock().unwrap().dirs.contains(&path) {
            return Err(StatusCode::NoSuchFile);
        }
        Ok(Handle { id, handle: path })
    }
    async fn readdir(&mut self, id: u32, path: String) -> Result<Name, StatusCode> {
        if !self.read_dirs.insert(path.clone()) {
            return Err(StatusCode::Eof);
        }
        let m = self.memory.lock().unwrap();
        let prefix = format!("{path}/");
        let mut files = Vec::new();
        for (p, b) in &m.files {
            if let Some(name) = p.strip_prefix(&prefix) {
                if !name.contains('/') {
                    files.push(File::new(name, attrs(false, b.len())));
                }
            }
        }
        for p in &m.dirs {
            if let Some(name) = p.strip_prefix(&prefix) {
                if !name.contains('/') {
                    files.push(File::new(name, attrs(true, 0)));
                }
            }
        }
        Ok(Name { id, files })
    }
    async fn realpath(&mut self, id: u32, path: String) -> Result<Name, StatusCode> {
        self.memory
            .lock()
            .unwrap()
            .metadata_paths
            .push(path.clone());
        let hook = self.realpath_hook.lock().unwrap().take();
        if let Some(hook) = hook {
            hook();
        }
        Ok(Name {
            id,
            files: vec![File::new(&path, FileAttributes::default())],
        })
    }
    async fn lstat(&mut self, id: u32, path: String) -> Result<Attrs, StatusCode> {
        let mut m = self.memory.lock().unwrap();
        m.metadata_paths.push(path.clone());
        let a = if m.dirs.contains(&path) {
            attrs(true, 0)
        } else if let Some(bytes) = m.files.get(&path) {
            attrs(false, bytes.len())
        } else {
            return Err(StatusCode::NoSuchFile);
        };
        Ok(Attrs { id, attrs: a })
    }
    async fn stat(&mut self, id: u32, path: String) -> Result<Attrs, StatusCode> {
        self.lstat(id, path).await
    }
    async fn open(
        &mut self,
        id: u32,
        path: String,
        flags: OpenFlags,
        _attrs: FileAttributes,
    ) -> Result<Handle, StatusCode> {
        let mut m = self.memory.lock().unwrap();
        if flags.contains(OpenFlags::CREATE) {
            if flags.contains(OpenFlags::EXCLUDE) && m.files.contains_key(&path) {
                return Err(StatusCode::Failure);
            }
            m.files.entry(path.clone()).or_default();
        }
        if !m.files.contains_key(&path) {
            return Err(StatusCode::NoSuchFile);
        }
        Ok(Handle { id, handle: path })
    }
    async fn read(
        &mut self,
        id: u32,
        path: String,
        offset: u64,
        len: u32,
    ) -> Result<Data, StatusCode> {
        let mut m = self.memory.lock().unwrap();
        m.reads += 1;
        let data = m.files.get(&path).ok_or(StatusCode::NoSuchFile)?;
        let start = offset as usize;
        if start >= data.len() {
            return Err(StatusCode::Eof);
        }
        Ok(Data {
            id,
            data: data[start..data.len().min(start + len as usize)].to_vec(),
        })
    }
    async fn write(
        &mut self,
        id: u32,
        path: String,
        offset: u64,
        data: Vec<u8>,
    ) -> Result<Status, StatusCode> {
        let mut m = self.memory.lock().unwrap();
        m.writes += 1;
        let bytes = m.files.get_mut(&path).ok_or(StatusCode::NoSuchFile)?;
        let end = offset as usize + data.len();
        if end > 1024 * 1024 {
            return Err(StatusCode::Failure);
        }
        bytes.resize(end, 0);
        bytes[offset as usize..end].copy_from_slice(&data);
        Ok(status(id))
    }
    async fn mkdir(
        &mut self,
        id: u32,
        path: String,
        _attrs: FileAttributes,
    ) -> Result<Status, StatusCode> {
        if !self.memory.lock().unwrap().dirs.insert(path) {
            return Err(StatusCode::Failure);
        }
        Ok(status(id))
    }
}
