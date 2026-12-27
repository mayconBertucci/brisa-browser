use std::{
    env,
    io::{Read, Write},
    os::windows::process::CommandExt,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::mpsc::{self, Receiver, TryRecvError},
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use whatlang::{Lang, Script};
use windows_webview::WebView;

type Failure = &'static str;
const CAPTURE_ERROR: Failure = "O Brisa não conseguiu ler o texto da página.";
const WORKER_ERROR: Failure =
    "A tradução local falhou. Verifique a conexão para baixar o modelo e tente novamente.";
const CAPTURE_LIMIT: usize = 160_000;
const RESULT_LIMIT: u64 = 640_000;

#[derive(Deserialize)]
pub struct Text {
    pub text: Vec<Phrase>,
    pub more: bool,
    pub overflow: bool,
}

#[derive(Deserialize)]
pub struct Phrase {
    pub language: String,
    pub text: String,
}

#[derive(Serialize)]
pub struct Task {
    pub source: Option<&'static str>,
    pub text: String,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Scope {
    Page,
    Selection,
}

pub struct Capture {
    pub context: i64,
    pub text: Text,
}

pub type CaptureResult = Receiver<Result<Capture, Failure>>;

fn value(response: windows_result::Result<String>) -> Result<Value, Failure> {
    let data = response.map_err(|_| CAPTURE_ERROR)?;
    if data.len() > CAPTURE_LIMIT {
        return Err(CAPTURE_ERROR);
    }
    serde_json::from_str(&data).map_err(|_| CAPTURE_ERROR)
}

fn captured(response: windows_result::Result<String>, context: i64) -> Result<Capture, Failure> {
    let mut data = value(response)?;
    let body = data
        .pointer_mut("/result/value")
        .ok_or(CAPTURE_ERROR)?
        .take();
    let text = serde_json::from_value(body).map_err(|_| CAPTURE_ERROR)?;
    Ok(Capture { context, text })
}

pub fn capture(web: &WebView, scope: Scope) -> windows_result::Result<CaptureResult> {
    let (send, receive) = mpsc::channel();
    document_world(web, "Brisa Local Translation", move |web, context| {
        let context = match context {
            Ok(context) => context,
            Err(error) => {
                let _ = send.send(Err(error));
                return;
            }
        };
        let expression = format!(
            "{}\nglobalThis.brisaPageTranslation.collect({})",
            include_str!("translate-document.js"),
            scope == Scope::Selection
        );
        let output = send.clone();
        if evaluate(&web, context, &expression, move |response| {
            let _ = output.send(captured(response, context));
        })
        .is_err()
        {
            let _ = send.send(Err(CAPTURE_ERROR));
        }
    })?;
    Ok(receive)
}

pub fn document_world(
    web: &WebView,
    name: &'static str,
    on_ready: impl FnOnce(WebView, Result<i64, Failure>) + 'static,
) -> windows_result::Result<()> {
    let source = web.clone();
    web.call_dev_tools_protocol_method("Page.getFrameTree", "{}", move |response| {
        let frame = value(response).ok().and_then(|data| {
            data.pointer("/frameTree/frame/id")?
                .as_str()
                .map(str::to_owned)
        });
        let Some(frame) = frame else {
            on_ready(source, Err(CAPTURE_ERROR));
            return;
        };
        let params = json!({ "frameId": frame, "worldName": name });
        let page = source.clone();
        let callback = std::rc::Rc::new(std::cell::Cell::new(Some(on_ready)));
        let result = callback.clone();
        if source
            .call_dev_tools_protocol_method(
                "Page.createIsolatedWorld",
                &params.to_string(),
                move |response| {
                    let context = value(response)
                        .and_then(|data| data["executionContextId"].as_i64().ok_or(CAPTURE_ERROR));
                    if let Some(on_ready) = result.take() {
                        on_ready(page, context);
                    }
                },
            )
            .is_err()
            && let Some(on_ready) = callback.take()
        {
            on_ready(source, Err(CAPTURE_ERROR));
        }
    })
}

pub fn collect(web: &WebView, context: i64, scope: Scope) -> windows_result::Result<CaptureResult> {
    let (send, receive) = mpsc::channel();
    evaluate(
        web,
        context,
        &format!(
            "globalThis.brisaPageTranslation?.collect({})",
            scope == Scope::Selection
        ),
        move |response| {
            let _ = send.send(captured(response, context));
        },
    )?;
    Ok(receive)
}

fn source_language(declared: &str, text: &str) -> Option<&'static str> {
    const COMMON_WORDS: [(&str, &[&str]); 6] = [
        (
            "pt",
            &[
                "uma", "não", "você", "são", "também", "dos", "das", "seu", "isso", "mais", "pela",
                "em",
            ],
        ),
        (
            "en",
            &[
                "the", "and", "this", "you", "that", "for", "with", "is", "are", "from", "not",
                "your", "of",
            ],
        ),
        (
            "es",
            &[
                "una", "los", "las", "del", "usted", "también", "son", "más", "el", "y", "hola",
                "gracias", "mañana", "buenos", "buenas", "días", "correo", "reunión", "puedes",
            ],
        ),
        (
            "fr",
            &[
                "les", "des", "dans", "une", "avec", "est", "vous", "pour", "sont", "pas", "sur",
                "nous", "et",
            ],
        ),
        (
            "it",
            &[
                "una", "gli", "della", "sono", "delle", "nella", "questo", "anche", "con", "per",
                "non", "che", "il",
            ],
        ),
        (
            "de",
            &[
                "der", "die", "das", "und", "ist", "sind", "für", "mit", "nicht", "den", "ich",
                "sie", "auf",
            ],
        ),
    ];
    let hint = COMMON_WORDS
        .iter()
        .find_map(|&(code, _)| (code == declared).then_some(code));
    let detect = whatlang::detect(text);
    if detect
        .as_ref()
        .is_some_and(|info| info.script() != Script::Latin)
    {
        return None;
    }
    let words = text
        .split(|character: char| !character.is_alphabetic())
        .filter(|word| !word.is_empty());
    if let Some(info) = detect
        && (info.is_reliable() || words.clone().take(4).count() == 4 && info.confidence() >= 0.72)
    {
        return match info.lang() {
            Lang::Por => Some("pt"),
            Lang::Eng => Some("en"),
            Lang::Spa => Some("es"),
            Lang::Fra => Some("fr"),
            Lang::Ita => Some("it"),
            Lang::Deu => Some("de"),
            _ => None,
        };
    }

    if text.contains(['ñ', 'Ñ', '¿', '¡'])
        || matches!(
            text.trim()
                .trim_end_matches(['!', '.'])
                .to_lowercase()
                .as_str(),
            "hola" | "gracias"
        )
    {
        return Some("es");
    }

    // A few representative words also help with short messages and controls.
    let mut scores = COMMON_WORDS.map(|(code, _)| (0, code));
    for word in words.take(1_000) {
        let word = word.to_lowercase();
        for (score, (_, common)) in scores.iter_mut().zip(COMMON_WORDS) {
            score.0 += usize::from(common.contains(&word.as_str()));
        }
    }
    scores.sort_unstable_by_key(|&(score, _)| std::cmp::Reverse(score));
    let [(best, code), (second, _), ..] = scores;
    (best >= 2 && best >= second + 2).then_some(code).or(hint)
}

pub fn tasks(phrases: Vec<Phrase>, target: &str) -> Vec<Task> {
    phrases
        .into_iter()
        .map(|phrase| Task {
            source: source_language(&phrase.language, &phrase.text)
                .filter(|source| *source != target),
            text: phrase.text,
        })
        .collect()
}

pub fn evaluate(
    web: &WebView,
    context: i64,
    expression: &str,
    on_result: impl FnOnce(windows_result::Result<String>) + 'static,
) -> windows_result::Result<()> {
    web.call_dev_tools_protocol_method(
        "Runtime.evaluate",
        &json!({
            "contextId": context, "expression": expression, "returnByValue": true,
        })
        .to_string(),
        on_result,
    )
}

fn locate_worker() -> Result<(PathBuf, PathBuf, Option<PathBuf>), Failure> {
    let executable = env::current_exe().map_err(|_| WORKER_ERROR)?;
    let installed = executable
        .with_file_name("translation")
        .join("translate.mjs");
    let (translator, models) = if installed.is_file() {
        let models = env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .map(|data| data.join("BrisaBrowser").join("TranslationModels"))
            .ok_or(WORKER_ERROR)?;
        (installed, Some(models))
    } else {
        let translator = executable
            .ancestors()
            .nth(3)
            .map(|root| root.join(".toolchain/translation/translate.mjs"))
            .filter(|path| path.is_file())
            .ok_or(
                "Instale o Brisa pelo instalador ou prepare a tradução com build.ps1 -Translation.",
            )?;
        (translator, None)
    };
    let node = env::var_os("ProgramFiles")
        .map(PathBuf::from)
        .map(|directory| directory.join("nodejs").join("node.exe"))
        .filter(|path| path.is_file())
        .ok_or("Instale o Node.js para usar a tradução local.")?;
    Ok((node, translator, models))
}

pub struct Worker {
    child: Child,
    pipe: Option<JoinHandle<()>>,
    result: Receiver<Result<Vec<String>, Failure>>,
    expires: Instant,
}

impl Worker {
    pub fn start(target: &str, text: Vec<Task>) -> Result<Self, Failure> {
        let (node, translator, models) = locate_worker()?;
        let length = text.len();
        let data = serde_json::to_vec(&json!({ "target": target, "text": text }))
            .map_err(|_| CAPTURE_ERROR)?;
        let mut command = Command::new(node);
        command.arg(translator).env_remove("NODE_OPTIONS");
        if let Some(models) = models {
            command.arg(models);
        }
        let mut child = command
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| WORKER_ERROR)?;
        let input = child.stdin.take();
        let output = child.stdout.take();
        let (send, result) = mpsc::channel();
        let pipe = thread::Builder::new()
            .name("brisa-translation".into())
            .spawn(move || {
                let read = || -> Result<Vec<String>, Failure> {
                    input
                        .ok_or(WORKER_ERROR)?
                        .write_all(&data)
                        .map_err(|_| WORKER_ERROR)?;
                    let mut bytes = Vec::new();
                    output
                        .ok_or(WORKER_ERROR)?
                        .take(RESULT_LIMIT + 1)
                        .read_to_end(&mut bytes)
                        .map_err(|_| WORKER_ERROR)?;
                    if bytes.len() as u64 > RESULT_LIMIT {
                        return Err(WORKER_ERROR);
                    }
                    let translated: Vec<String> =
                        serde_json::from_slice(&bytes).map_err(|_| WORKER_ERROR)?;
                    if translated.len() != length {
                        return Err(WORKER_ERROR);
                    }
                    Ok(translated)
                };
                let _ = send.send(read());
            });
        match pipe {
            Ok(pipe) => Ok(Self {
                child,
                pipe: Some(pipe),
                result,
                expires: Instant::now() + Duration::from_secs(95),
            }),
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                Err(WORKER_ERROR)
            }
        }
    }

    pub fn poll(&self) -> Option<Result<Vec<String>, Failure>> {
        match self.result.try_recv() {
            Ok(result) => Some(result),
            Err(TryRecvError::Empty) if Instant::now() < self.expires => None,
            Err(_) => Some(Err(WORKER_ERROR)),
        }
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        // The reaped process has closed both pipes, so the reader can finish.
        if let Some(pipe) = self.pipe.take() {
            let _ = pipe.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identifies_spanish_inside_a_portuguese_page() {
        assert_eq!(source_language("pt", "Caixa de entrada"), Some("pt"));
        assert_eq!(source_language("pt", "Como está?"), Some("pt"));
        assert_eq!(source_language("pt", "Buenos días"), Some("es"));
        assert_eq!(
            source_language(
                "pt",
                "Hola, escribo para confirmar que la reunión será mañana a las diez."
            ),
            Some("es"),
        );
        assert_eq!(source_language("pt", "Nos vemos mañana."), Some("es"));
        assert_eq!(
            source_language(
                "pt",
                "Você pode abrir as configurações desta página para alterar seu idioma."
            ),
            Some("pt"),
        );
    }
}
