//! Optional Windows compatibility path. The page can supply bytes only.
//! A single bounded worker owns the temporary files and the FFmpeg child.
use super::LocalRoute;
use base64::Engine;
use serde_json::{Value, json};
use std::{
    cell::OnceCell,
    env,
    fs::{self, File},
    io::{Read, Seek, SeekFrom, Write},
    os::windows::process::CommandExt,
    path::PathBuf,
    process::{Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, SyncSender, TryRecvError, sync_channel},
    },
    thread,
    time::{Duration, Instant},
};

const LIMIT: u64 = 4 * 1024 * 1024 * 1024;
const BLOCK: u64 = 524288;
static BUSY: AtomicBool = AtomicBool::new(false);
type Result<T> = std::result::Result<T, &'static str>;

enum Event {
    Read(u64),
    Download(u64, u64),
    Running,
    Done(Result<(LocalRoute, crate::http::tv_relay::Prepared)>),
}

pub(super) struct Job {
    pub id: u32,
    cancel: Arc<AtomicBool>,
    events: Receiver<Event>,
    chunks: SyncSender<(u64, Vec<u8>)>,
    active: OnceCell<(LocalRoute, crate::http::tv_relay::Prepared)>,
}

impl Job {
    pub fn start_remote(id: u32, token: String, url: String, transcode: bool) -> Self {
        let (tx, events) = sync_channel(2);
        let (chunks, _rx) = sync_channel(1);
        let cancel = Arc::new(AtomicBool::new(false));
        let stopped = cancel.clone();
        let _ = thread::Builder::new()
            .name("brisa-remote-convert".into())
            .spawn(move || {
                let result = if BUSY.swap(true, Ordering::AcqRel) {
                    Err("busy")
                } else {
                    let result = prepare_remote(&token, &url, transcode, &stopped, &tx);
                    BUSY.store(false, Ordering::Release);
                    result
                };
                let _ = tx.send(Event::Done(result));
            });
        Self { id, cancel, events, chunks, active: OnceCell::new() }
    }

    pub fn prepared(&self) -> Option<crate::http::tv_relay::Prepared> {
        self.active.get().map(|(_, prepared)| prepared.clone())
    }

    pub fn start(id: u32, token: String, size: u64, transcode: bool) -> Self {
        let (tx, events) = sync_channel(2);
        let (chunks, rx) = sync_channel(1);
        let cancel = Arc::new(AtomicBool::new(false));
        let stopped = cancel.clone();
        let _ = thread::Builder::new()
            .name("brisa-convert".into())
            .spawn(move || {
                let result = if BUSY.swap(true, Ordering::AcqRel) {
                    Err("busy")
                } else {
                    let result = prepare(&token, size, transcode, &stopped, &tx, rx);
                    BUSY.store(false, Ordering::Release);
                    result
                };
                let _ = tx.send(Event::Done(result));
            });
        Self {
            id,
            cancel,
            events,
            chunks,
            active: OnceCell::new(),
        }
    }

    pub fn write(&self, data: &str) {
        #[derive(serde::Deserialize)]
        struct Chunk {
            id: u32,
            offset: u64,
            #[serde(rename = "localBytes")]
            bytes: String,
        }
        if let Ok(chunk) = serde_json::from_str::<Chunk>(data)
            && chunk.id == self.id
            && let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(chunk.bytes)
            && bytes.len() <= BLOCK as usize
        {
            let _ = self.chunks.try_send((chunk.offset, bytes));
        }
    }

    pub fn address(&self) -> Option<&str> {
        self.active.get().map(|(route, _)| route.1.as_str())
    }

    pub fn poll(&self) -> Value {
        if self.active.get().is_none() {
            match self.events.try_recv() {
                Ok(Event::Read(offset)) => return json!({"offset":offset}),
                Ok(Event::Download(offset, total)) => return json!({"download":offset,"total":total}),
                Ok(Event::Running) => return json!({"running":true}),
                Ok(Event::Done(Err(error))) => return json!({"error":error}),
                Ok(Event::Done(Ok(result))) => {
                    let _ = self.active.set(result);
                }
                Err(TryRecvError::Empty) => return Value::Null,
                Err(_) => return json!({"error":"worker"}),
            }
        }
        json!({"address":self.address()})
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::Release);
    }
}

struct Scratch(PathBuf);
impl Drop for Scratch {
    fn drop(&mut self) {
        for name in ["source.bin", "result.mp4"] {
            let _ = fs::remove_file(self.0.join(name));
        }
        let _ = fs::remove_dir(&self.0);
    }
}

fn executable() -> Result<PathBuf> {
    // Explicit absolute PATH entries only. Never search the working directory.
    env::split_paths(&env::var_os("PATH").unwrap_or_default())
        .filter(|dir| dir.is_absolute() && !dir.to_string_lossy().starts_with(r"\\"))
        .map(|dir| dir.join("ffmpeg.exe"))
        .find(|path| path.is_file())
        .ok_or("missing")
}

fn command(exe: PathBuf, transcode: bool) -> Command {
    let mut cmd = Command::new(exe);
    cmd.creation_flags(0x08000000) // CREATE_NO_WINDOW
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .env_remove("FFREPORT")
        .args([
            "-nostdin",
            "-n",
            "-v",
            "error",
            "-xerror",
            "-max_alloc",
            "268435456",
            "-filter_threads",
            "2",
            "-threads",
            "2",
            "-protocol_whitelist",
            "file",
            "-format_whitelist",
            "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,mpegts,mpeg,avi,asf,flv,ogg",
            "-i",
            "source.bin",
            "-map",
            "0:V:0",
            "-map",
            "0:a:0?",
            "-map_metadata",
            "-1",
            "-map_chapters",
            "-1",
            "-sn",
            "-dn",
        ]);
    if transcode {
        cmd.args([
            "-c:v",
            "libx264",
            "-threads",
            "2",
            "-preset",
            "medium",
            "-crf",
            "18",
            "-vf",
            "pad=ceil(iw/2)*2:ceil(ih/2)*2",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-ac",
            "2",
            "-b:a",
            "192k",
        ]);
    } else {
        cmd.args(["-c", "copy"]);
    }
    cmd.arg("-fs")
        .arg(LIMIT.to_string())
        // Put the MP4 index at the beginning so a TV can start playback
        // without downloading the complete converted file first.
        .args(["-movflags", "+faststart", "-f", "mp4", "result.mp4"]);
    cmd
}

fn prepare(
    token: &str,
    size: u64,
    transcode: bool,
    cancel: &AtomicBool,
    tx: &SyncSender<Event>,
    rx: Receiver<(u64, Vec<u8>)>,
) -> Result<(LocalRoute, crate::http::tv_relay::Prepared)> {
    if token.len() != 48
        || !token.bytes().all(|c| c.is_ascii_hexdigit())
        || !(1..=LIMIT).contains(&size)
    {
        return Err("limit");
    }
    let _exe = executable()?;
    let path = env::temp_dir().join(format!("brisa-media-{token}"));
    fs::create_dir(&path).map_err(|_| "disk")?;
    let scratch = Scratch(path);
    let mut source = File::create_new(scratch.0.join("source.bin")).map_err(|_| "disk")?;
    let mut offset = 0;
    let start = Instant::now();
    while offset < size {
        if cancel.load(Ordering::Acquire) || start.elapsed() > Duration::from_secs(1800) {
            return Err("timeout");
        }
        tx.send(Event::Read(offset)).map_err(|_| "cancel")?;
        let (at, bytes) = rx
            .recv_timeout(Duration::from_secs(30))
            .map_err(|_| "read")?;
        if at != offset || bytes.len() as u64 != BLOCK.min(size - offset) {
            return Err("read");
        }
        source.write_all(&bytes).map_err(|_| "disk")?;
        offset += bytes.len() as u64;
    }
    drop(source);
    finish_conversion(token, scratch, transcode, cancel, tx)
}

fn prepare_remote(
    token: &str,
    raw_url: &str,
    transcode: bool,
    cancel: &AtomicBool,
    tx: &SyncSender<Event>,
) -> Result<(LocalRoute, crate::http::tv_relay::Prepared)> {
    if token.len() != 48 || !token.bytes().all(|c| c.is_ascii_hexdigit())
        || raw_url.len() > 8192 {
        return Err("limit");
    }
    let url = url::Url::parse(raw_url).map_err(|_| "invalid")?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some()
        || url.fragment().is_some() {
        return Err("unsupported");
    }
    let exe = executable()?;
    let path = env::temp_dir().join(format!("brisa-media-{token}"));
    fs::create_dir(&path).map_err(|_| "disk")?;
    let scratch = Scratch(path);
    let mut source = File::create_new(scratch.0.join("source.bin")).map_err(|_| "disk")?;
    let started = Instant::now();
    let downloaded = crate::http::tv_relay::download_for_conversion(
        url, &mut source, LIMIT, cancel, |offset, total| {
            let _ = tx.try_send(Event::Download(offset, total));
        },
    ).map_err(|error| match error.kind() {
        std::io::ErrorKind::Interrupted => "cancel",
        std::io::ErrorKind::Unsupported => "unsupported",
        std::io::ErrorKind::InvalidData | std::io::ErrorKind::UnexpectedEof => "invalid",
        std::io::ErrorKind::TimedOut => "timeout",
        _ => "network",
    })?;
    if downloaded == 0 || downloaded > LIMIT || started.elapsed() > Duration::from_secs(1800) {
        return Err("limit");
    }
    drop(source);
    finish_conversion(token, scratch, transcode, cancel, tx)
}

fn finish_conversion(
    token: &str,
    scratch: Scratch,
    transcode: bool,
    cancel: &AtomicBool,
    tx: &SyncSender<Event>,
) -> Result<(LocalRoute, crate::http::tv_relay::Prepared)> {
    let exe = executable()?;
    tx.send(Event::Running).map_err(|_| "cancel")?;
    let mut child = command(exe, transcode)
        .current_dir(&scratch.0)
        .spawn()
        .map_err(|_| "spawn")?;
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if !status.success() {
                    return Err(if transcode { "transcode" } else { "remux" });
                }
                break;
            }
            Ok(None) if !cancel.load(Ordering::Acquire)
                && started.elapsed() < Duration::from_secs(7200) => {
                thread::sleep(Duration::from_millis(180));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("timeout");
            }
        }
    }
    let _ = fs::remove_file(scratch.0.join("source.bin"));
    let file = File::open(scratch.0.join("result.mp4")).map_err(|_| "disk")?;
    let total = file.metadata().map_err(|_| "disk")?.len();
    if !(1..LIMIT).contains(&total) { return Err("limit"); }
    let reader = Arc::new(Mutex::new((file, scratch)));
    let read: crate::http::tv_relay::BrowserRead = {
        let reader = reader.clone();
        Arc::new(move |begin, end| {
            let mut reader = reader.lock().map_err(|_| std::io::ErrorKind::Other)?;
            let length = usize::try_from(end.checked_sub(begin).ok_or(std::io::ErrorKind::InvalidInput)? + 1)
                .map_err(|_| std::io::ErrorKind::InvalidInput)?;
            let mut data = vec![0; length];
            reader.0.seek(SeekFrom::Start(begin))?;
            reader.0.read_exact(&mut data)?;
            Ok((data, total))
        })
    };
    let prepared = crate::http::tv_relay::Prepared::from_reader(total, read.clone()).map_err(|_| "relay")?;
    let route = crate::http::tv_relay::desktop_file(token, total, read).map_err(|_| "relay")?;
    Ok((route, prepared))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mp4_output_is_faststart_for_network_playback() {
        let args: Vec<_> = command(PathBuf::from("ffmpeg.exe"), true)
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        assert!(args.windows(2).any(|pair| pair.len() == 2 && pair[0] == "-movflags" && pair[1] == "+faststart"));
        assert!(args.windows(2).any(|pair| pair.len() == 2 && pair[0] == "-f" && pair[1] == "mp4"));
    }

    #[test]
    #[ignore = "requires FFmpeg with libx264 on PATH"]
    fn real_mp4_remux_and_transcode() {
        let ffmpeg = executable().unwrap();
        for transcode in [false, true] {
            let path =
                env::temp_dir().join(format!("brisa-ffmpeg-{}-{transcode}", std::process::id()));
            fs::create_dir(&path).unwrap();
            let dir = Scratch(path);
            let run = |cmd: &mut Command| {
                assert!(cmd.current_dir(&dir.0).status().unwrap().success());
            };
            run(Command::new(&ffmpeg).args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=128x72:duration=1",
                "-f",
                "lavfi",
                "-i",
                "sine=duration=1",
                "-c:v",
                "libx264",
                "-c:a",
                "aac",
                "-f",
                "matroska",
                "source.bin",
            ]));
            run(&mut command(ffmpeg.clone(), transcode));
            run(Command::new(&ffmpeg).args([
                "-v",
                "error",
                "-xerror",
                "-i",
                "result.mp4",
                "-map",
                "0:v",
                "-map",
                "0:a",
                "-f",
                "null",
                "-",
            ]));
        }
    }

    #[test]
    fn both_modes_use_only_fixed_local_inputs() {
        for transcode in [false, true] {
            let cmd = command(PathBuf::from("ffmpeg.exe"), transcode);
            let args: Vec<_> = cmd.get_args().map(|arg| arg.to_str().unwrap()).collect();
            assert!(
                args.windows(2)
                    .any(|a| a == ["-protocol_whitelist", "file"])
            );
            assert!(args.windows(2).any(|a| a == ["-i", "source.bin"]));
            assert!(args.windows(2).any(|a| a == ["-fs", "4294967296"]));
            assert_eq!(args.last(), Some(&"result.mp4"));
            assert_eq!(args.contains(&"copy"), !transcode);
            assert_eq!(args.contains(&"libx264"), transcode);
            assert_eq!(args.contains(&"aac"), transcode);
        }
    }

    #[test]
    fn invalid_remote_urls_fail_before_accessing_the_network() {
        let (tx, _) = sync_channel(2);
        let result = prepare_remote(
            &"a".repeat(48),
            "http://cdn.example/video.mp4",
            true,
            &AtomicBool::new(false),
            &tx,
        );
        assert!(matches!(result, Err("unsupported")));
    }

    #[test]
    fn invalid_jobs_fail_before_accessing_the_disk() {
        for (token, size) in [
            ("../file".to_owned(), 1),
            ("a".repeat(48), 0),
            ("a".repeat(48), LIMIT + 1),
        ] {
            let (tx, _) = sync_channel(1);
            let (_, rx) = sync_channel(1);
            let result = prepare(&token, size, false, &AtomicBool::new(false), &tx, rx);
            assert!(matches!(result, Err("limit")));
        }
    }
}
