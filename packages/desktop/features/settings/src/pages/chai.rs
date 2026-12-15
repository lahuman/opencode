//! Portable CHAI only. Catalog edits take effect on the next launcher bootstrap.
use super::{BODY, NAME, catalog, header, page};
use crate::host::SettingsHost;
use opencode_ui::{
    palette::{Pal, kit},
    widgets::button,
};
use rune::{El, TextEdit, Tx, col, row, spacer, text};
use rune_kit::{ButtonVariant, TextInput};
use serde_json::{Value, json};
use std::{
    io::{BufRead, Write},
    path::PathBuf,
    process::{Command, Stdio},
    thread::JoinHandle,
};

pub fn enabled() -> bool {
    cfg!(windows)
        && option_env!("OPENCODE_RUNE_WINDOW_TITLE") == Some("CHAI")
        && std::env::var("OPENCODE_ENTERPRISE_OFFLINE").as_deref() == Ok("1")
}

pub fn register_provider(host: &mut dyn SettingsHost, tx: &mut Tx) {
    crate::open_settings_tx(host, super::Page::Providers, tx);
    let state = &mut host.settings_pages_mut().chai;
    if state.pending.is_none()
        && let Some(providers) = state.data["providers"].as_array()
    {
        state.edit(providers.len(), None);
    }
}

fn root() -> PathBuf {
    std::env::current_exe()
        .unwrap_or_default()
        .parent()
        .unwrap_or(std::path::Path::new(""))
        .to_owned()
}

#[derive(Default)]
pub struct State {
    original: String,
    data: Value,
    editor: Option<Editor>,
    message: String,
    pending: Option<(String, JoinHandle<Result<Value, String>>)>,
}
struct Editor {
    provider: usize,
    model: Option<usize>,
    draft: Value,
    fields: Vec<TextEdit>,
    clear: bool,
    primary: bool,
    delete: bool,
}

fn val<'a>(v: &'a Value, key: &str) -> &'a str {
    v[key].as_str().unwrap_or("")
}

impl State {
    pub(super) fn enter(&mut self) {
        if self.pending.is_none() {
            self.read();
        }
    }
    fn read(&mut self) {
        self.editor = None;
        self.original =
            std::fs::read_to_string(root().join("enterprise/providers.json")).unwrap_or_default();
        self.original = self.original.trim_start_matches('\u{feff}').to_owned();
        self.data = serde_json::from_str(&self.original).unwrap_or_default();
        self.message = if self.data["providers"].is_array() {
            "프로바이더와 모델은 저장 후 자동으로 반영됩니다."
        } else {
            "providers.json을 읽을 수 없습니다."
        }
        .into();
    }
    pub fn blur(&mut self) {
        if let Some(editor) = &mut self.editor {
            for f in &mut editor.fields {
                f.focused = false;
            }
        }
    }
    fn edit(&mut self, i: usize, model: Option<usize>) {
        let p = &self.data["providers"][i];
        let mut draft = match model {
            Some(j) => p["models"][j].clone(),
            None => p.clone(),
        };
        if draft.is_null() {
            draft = if model.is_some() {
                json!({})
            } else {
                json!({"kind":"LiteLLM","enabled":true,"models":[]})
            };
        }
        let names = if model.is_some() {
            ["id", "context", "output", "temperature"]
        } else {
            ["id", "baseURL", "apiKey", "headers"]
        };
        let fields = names
            .into_iter()
            .map(|key| {
                if draft[key].is_number() {
                    TextEdit::new(&draft[key].to_string())
                } else {
                    TextEdit::new(val(&draft, key))
                }
            })
            .collect();
        let default = &self.data["default"];
        let primary = model.is_some()
            && !draft["id"].is_null()
            && default["providerID"] == p["id"]
            && default["modelID"] == draft["id"];
        self.editor = Some(Editor {
            provider: i,
            model,
            draft,
            fields,
            primary,
            clear: false,
            delete: false,
        });
        self.message.clear();
    }
    fn prepare(&self, action: &str) -> Result<Value, String> {
        let mut data = self.data.clone();
        let mut request = json!({"original":self.original,"index":-1,"action":action});
        if action == "browse" {
            data["browse"] = json!(data["browse"] != true);
            request["action"] = json!("save");
        } else {
            let e = self.editor.as_ref().ok_or("편집할 항목을 선택하세요.")?;
            let i = e.provider;
            let mut draft = e.draft.clone();
            let field = |n: usize| e.fields[n].text.trim();
            let id = field(0);
            let mut default = data["default"].clone();
            let providers = data["providers"].as_array_mut().ok_or("잘못된 설정 파일")?;
            if !e.delete && id.is_empty() {
                return Err("ID를 입력하세요.".into());
            }
            draft["id"] = json!(id);
            draft["displayName"] = json!(id);
            if let Some(j) = e.model {
                let p = &mut providers[i];
                let pid = p["id"].clone();
                let models = p["models"].as_array_mut().ok_or("모델 목록 오류")?;
                if default["providerID"] == pid
                    && models.get(j).is_some_and(|m| m["id"] == default["modelID"])
                {
                    default = Value::Null;
                }
                if e.delete {
                    models.remove(j);
                } else {
                    if models
                        .iter()
                        .enumerate()
                        .any(|(k, m)| k != j && m["id"] == id)
                    {
                        return Err("중복된 모델 ID입니다.".into());
                    }
                    for (n, k) in [(1, "context"), (2, "output")] {
                        draft[k] = if field(n).is_empty() {
                            Value::Null
                        } else {
                            json!(
                                field(n)
                                    .parse::<u32>()
                                    .ok()
                                    .filter(|x| *x > 0)
                                    .ok_or("토큰 한도는 양의 정수입니다.")?
                            )
                        };
                    }
                    if let (Some(c), Some(o)) =
                        (draft["context"].as_u64(), draft["output"].as_u64())
                        && o >= c
                    {
                        return Err("출력은 컨텍스트보다 작아야 합니다.".into());
                    }
                    draft["temperature"] = if field(3).is_empty() {
                        Value::Null
                    } else {
                        json!(
                            field(3)
                                .parse::<f64>()
                                .ok()
                                .filter(|t| (0.0..=2.0).contains(t))
                                .ok_or("온도는 0~2 사이입니다.")?
                        )
                    };
                    if e.primary {
                        default = json!({"providerID":pid,"modelID":id});
                    }
                    if j == models.len() {
                        models.push(draft);
                    } else {
                        models[j] = draft;
                    }
                    if action != "save" {
                        request["index"] = json!(i);
                        request["model"] = json!(id);
                    }
                }
            } else if e.delete {
                if default["providerID"] == providers[i]["id"] {
                    default = Value::Null;
                }
                providers.remove(i);
            } else {
                if !id.as_bytes()[0].is_ascii_alphanumeric()
                    || !id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
                    || providers
                        .iter()
                        .enumerate()
                        .any(|(k, p)| k != i && p["id"] == id)
                {
                    return Err("다른 프로바이더와 겹치지 않는 영문·숫자 ID를 입력하세요. 예시 litellm".into());
                }
                let url = field(1).trim_end_matches('/');
                if url.is_empty() {
                    return Err("기본 URL을 입력하세요. 예시 https://proxy.company.local/v1".into());
                }
                draft["baseURL"] = json!(url);
                let changed = providers
                    .get(i)
                    .is_some_and(|p| p["baseURL"] != url || p["id"] != id);
                if changed || e.clear {
                    draft["secret"] = Value::Null;
                }
                if changed && e.draft["secret"].is_string() && !e.clear {
                    return Err(
                        "주소 또는 ID 변경 시 기존 인증 정보 삭제를 선택하고 새 키를 입력하세요."
                            .into(),
                    );
                }
                if providers
                    .get(i)
                    .is_some_and(|p| p["id"] == default["providerID"])
                {
                    if draft["enabled"] == false {
                        default = Value::Null;
                    } else {
                        default["providerID"] = json!(id);
                    }
                }
                request["index"] = json!(i);
                request["apiKey"] = json!(field(2));
                request["headers"] = json!(field(3));
                request["clear"] = json!(e.clear);
                if i == providers.len() {
                    providers.push(draft);
                } else {
                    providers[i] = draft;
                }
            }
            data["default"] = default;
        }
        request["catalog"] = data;
        Ok(request)
    }
    fn run(&mut self, action: &'static str) {
        if self.pending.is_some() {
            return;
        }
        let req = match self.prepare(action) {
            Ok(req) => req,
            Err(msg) => {
                self.message = msg;
                return;
            }
        };
        self.message = match action {
            "save" => "저장 중…",
            "list" | "import" => "모델 목록을 요청하는 중…",
            _ => "처리 중…",
        }.into();
        self.pending = Some((action.into(), std::thread::spawn(move || edit_catalog(req))));
    }
}
fn edit_catalog(req: Value) -> Result<Value, String> {
    let mut child = Command::new(root().join("chai-store.exe"))
        .arg("--edit")
        .env_remove("OPENCODE_SERVER_PASSWORD")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| "설정 저장 모듈을 시작할 수 없습니다.")?;
    child
        .stdin
        .take()
        .ok_or("입력 오류")?
        .write_all(req.to_string().as_bytes())
        .map_err(|_| "설정 전달 오류")?;
    let out = child.wait_with_output().map_err(|_| "응답 오류")?;
    let result: Value = serde_json::from_slice(&out.stdout)
        .map_err(|_| "설정과 서버 연결, Windows 인증 정보를 확인하세요.")?;
    if !out.status.success() {
        return Err(val(&result, "error").into());
    }
    Ok(result)
}

pub fn poll(host: &mut dyn SettingsHost, tx: &mut Tx) -> bool {
    if !enabled() {
        return false;
    }
    let state = &host.settings_pages().chai;
    if state.pending.is_none() && (!host.settings_open() || !state.original.is_empty() || !state.message.is_empty()) {
        return false;
    }
    let st = &mut host.settings_pages_mut().chai;
    if st.original.is_empty() && st.message.is_empty() {
        st.read();
        return true;
    }
    let Some((_, job)) = &st.pending else {
        return false;
    };
    if !job.is_finished() {
        tx.wake_after(std::time::Duration::from_millis(100));
        return false;
    }
    let Some((action, job)) = st.pending.take() else {
        return false;
    };
    match job.join() {
        Ok(Ok(_)) if action == "save" || action == "browse" => {
            st.read();
            st.message = if action == "browse" {
                "브라우저 설정을 저장했습니다. CHAI를 다시 실행하세요."
            } else {
                "저장했습니다. 모델 목록을 갱신합니다."
            }.into();
        }
        Ok(Ok(v)) if action == "list" || action == "import" => {
            let ids = v["ids"].as_array().cloned().unwrap_or_default();
            st.message = format!("연결 성공 · 모델 {}개", ids.len());
            if action == "import"
                && let Some(e) = &mut st.editor
                && let Some(models) = e.draft["models"].as_array_mut()
            {
                for id in ids {
                    if !models.iter().any(|m| m["id"] == id) {
                        models.push(json!({"id":id}));
                    }
                }
                st.message.push_str(" · 저장 후 모델 탭에서 관리하세요.");
            }
        }
        Ok(Ok(v)) => st.message = v["message"].as_str().unwrap_or("진단 성공").to_owned(),
        Ok(Err(msg)) => {
            let operation = match action.as_str() {
                "save" => "저장",
                "list" => "연결 테스트",
                "import" => "모델 가져오기",
                _ => "요청",
            };
            st.message = format!("{operation} 실패 · {msg}");
        }
        Err(_) => st.message = "요청 실패".into(),
    }
    true
}

fn action<H: SettingsHost + 'static>(p: &Pal, label: &str, f: impl Fn(&mut State) + 'static) -> El {
    button(
        label.to_owned(),
        if label == "삭제" || label == "삭제 확인" {
            ButtonVariant::Danger
        } else {
            ButtonVariant::Neutral
        },
    )
    .on_press(move |s: &mut H, tx: &mut Tx| {
        let st = &mut s.settings_pages_mut().chai;
        if st.pending.is_none() {
            f(st);
        }
        tx.instant();
        tx.wake_after(std::time::Duration::from_millis(60));
    })
    .build(&kit(p))
}

fn field<H: SettingsHost + 'static>(p: &Pal, e: &Editor, n: usize, label: &'static str) -> El {
    let input = TextInput::new(&e.fields[n])
        .label(label)
        .width(Some(300.0))
        .spellcheck(false)
        .selection_style(p.field_selection)
        .on_edit_opt(move |s: &mut H| {
            let state = &mut s.settings_pages_mut().chai;
            if state.pending.is_some() {
                return None;
            }
            state.editor
                .as_mut()?
                .fields
                .get_mut(n)
        });
    let input = if e.model.is_none() && n >= 2 {
        input.secure()
    } else {
        input
    };
    row()
        .w_full()
        .center_y()
        .py(6.0)
        .child(text(label).font(BODY).color(p.text))
        .child(spacer())
        .child(input.build(&kit(p)))
}

fn cycle<H: SettingsHost + 'static>(
    p: &Pal,
    e: &Editor,
    k: &'static str,
    title: &str,
    opts: Vec<(Value, &'static str)>,
) -> El {
    let index = opts.iter().position(|(v, _)| *v == e.draft[k]).unwrap_or(0);
    let label = format!("{title} · {}", opts[index].1);
    let next = opts[(index + 1) % opts.len()].0.clone();
    action::<H>(p, &label, move |s| {
        if let Some(e) = &mut s.editor {
            e.draft[k] = next.clone();
        }
    })
}

fn editor<H: SettingsHost + 'static>(p: &Pal, e: &Editor, message: &str) -> El {
    if e.delete {
        return col()
            .gap(14.0)
            .child(
                text(format!(
                    "{} 삭제 · 저장된 설정에서 제거할까요?",
                    val(&e.draft, "id")
                ))
                .font(NAME)
                .color(p.text),
            )
            .child(
                row()
                    .gap(8.0)
                    .child(action::<H>(p, "취소", |s| s.editor = None))
                    .child(action::<H>(p, "삭제 확인", |s| s.run("save"))),
            );
    }
    let model = e.model.is_some();
    let labels = if model {
        [
            "모델 ID",
            "컨텍스트",
            "최대 출력",
            "온도 (0~2)",
        ]
    } else {
        [
            "프로바이더 ID (예시 litellm)",
            "기본 URL",
            "API Key",
            "추가 헤더 (JSON)",
        ]
    };
    let fields = labels
        .into_iter()
        .enumerate()
        .map(|(i, label)| field::<H>(p, e, i, label))
        .collect();
    let mut body = col()
        .w_full()
        .gap(12.0)
        .child(catalog(p, "chai-fields", fields));
    if model {
        let opts = vec![
            (Value::Null, "자동"),
            (json!(true), "사용"),
            (json!(false), "끔"),
        ];
        body = body
            .child(
                row()
                    .gap(8.0)
                    .child(cycle::<H>(p, e, "tools", "도구", opts.clone()))
                    .child(cycle::<H>(p, e, "vision", "이미지", opts))
                    .child(cycle::<H>(
                        p,
                        e,
                        "reasoning",
                        "추론",
                        vec![
                            (Value::Null, "자동"),
                            (json!("low"), "low"),
                            (json!("medium"), "medium"),
                            (json!("high"), "high"),
                        ],
                    ))
                    .child(action::<H>(
                        p,
                        if e.primary {
                            "기본 모델 ✓"
                        } else {
                            "기본 모델 지정"
                        },
                        |s| {
                            if let Some(e) = &mut s.editor {
                                e.primary = !e.primary;
                            }
                        },
                    )),
            )
            .child(
                row()
                    .gap(8.0)
                    .child(action::<H>(p, "응답 테스트", |s| s.run("chat")))
                    .child(action::<H>(p, "스트리밍", |s| s.run("stream")))
                    .child(action::<H>(p, "도구 호출", |s| s.run("tool"))),
            );
    } else {
        body = body
            .child(
                text("기본 URL 예시  https://proxy.company.local/v1")
                    .font(BODY)
                    .color(p.muted),
            )
            .child(
                text("키와 헤더는 비워 두면 기존 값을 유지합니다.")
                    .font(BODY)
                    .color(p.muted),
            )
            .child(
                row()
                    .gap(8.0)
                    .child(cycle::<H>(
                        p,
                        e,
                        "kind",
                        "유형",
                        vec![
                            (json!("LiteLLM"), "LiteLLM"),
                            (json!("OpenAI"), "OpenAI 호환"),
                        ],
                    ))
                    .child(cycle::<H>(
                        p,
                        e,
                        "enabled",
                        "상태",
                        vec![(json!(true), "사용"), (json!(false), "중지")],
                    ))
                    .child(action::<H>(
                        p,
                        if e.clear {
                            "인증 정보 삭제 ✓"
                        } else {
                            "인증 정보 삭제"
                        },
                        |s| {
                            if let Some(e) = &mut s.editor {
                                e.clear = !e.clear;
                            }
                        },
                    )),
            )
            .child(
                row()
                    .gap(8.0)
                    .child(action::<H>(p, "연결 테스트", |s| s.run("list")))
                    .child(action::<H>(p, "모델 가져오기", |s| s.run("import"))),
            );
    }
    body.children((!message.is_empty()).then(|| {
        text(message.to_owned()).font(BODY).color(p.text).w_full().wrap()
    })).child(
        row()
            .gap(8.0)
            .child(action::<H>(p, "저장", |s| s.run("save")))
            .child(action::<H>(p, "취소", |s| {
                s.editor = None;
                s.message.clear();
            })),
    )
}

fn item<H: SettingsHost + 'static>(
    p: &Pal,
    i: usize,
    j: Option<usize>,
    v: &Value,
    suffix: &str,
) -> El {
    let id = val(v, "id");
    row()
        .w_full()
        .center_y()
        .gap(8.0)
        .py(10.0)
        .child(text(format!("{id}{suffix}")).font(NAME).color(p.text))
        .child(spacer())
        .child(action::<H>(p, if j.is_some() { "응답 테스트" } else { "연결 테스트" }, move |s| {
            s.edit(i, j);
            s.run(if j.is_some() { "chat" } else { "list" });
        }))
        .child(action::<H>(p, "수정", move |s| s.edit(i, j)))
        .child(action::<H>(p, "삭제", move |s| {
            s.edit(i, j);
            if let Some(e) = &mut s.editor {
                e.delete = true;
            }
        }))
}

pub fn view<H: SettingsHost + 'static>(s: &H, p: &Pal, models: bool) -> El {
    let st = &s.settings_pages().chai;
    let title = if models {
        "CHAI 모델"
    } else {
        "CHAI 프로바이더"
    };
    let mut body = col().w_full().gap(14.0);
    if let Some(e) = &st.editor
        && e.model.is_some() == models
    {
        body = body.child(editor::<H>(p, e, &st.message));
    } else if st.pending.is_some() {
        body = body.child(text("요청 처리 중…").font(BODY).color(p.text));
    } else if let Some(providers) = st.data["providers"].as_array() {
        let mut top = row().gap(8.0);
        if !models {
            let count = providers.len();
            top = top.child(action::<H>(p, "프로바이더 등록", move |s| {
                s.edit(count, None)
            }));
        }
        body = body.child(top.child(action::<H>(p, "새로고침", State::read)));
        if providers.is_empty() {
            body = body.child(
                text("프로바이더 탭에서 사내 서버를 먼저 등록하세요.")
                    .font(BODY)
                    .color(p.muted),
            );
        }
        for (i, pv) in providers.iter().enumerate() {
            let mut rows = Vec::new();
            let entries = pv["models"]
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or_default();
            if models {
                let count = entries.len();
                rows.push(
                    row()
                        .w_full()
                        .center_y()
                        .py(10.0)
                        .child(text(val(pv, "id").to_owned()).font(NAME).color(p.text))
                        .child(spacer())
                        .child(action::<H>(p, "모델 등록", move |s| {
                            s.edit(i, Some(count))
                        })),
                );
                for (j, m) in entries.iter().enumerate() {
                    let selected = st.data["default"]["providerID"] == pv["id"]
                        && st.data["default"]["modelID"] == m["id"];
                    rows.push(item::<H>(
                        p,
                        i,
                        Some(j),
                        m,
                        if selected { " · 기본" } else { "" },
                    ));
                }
            } else {
                rows.push(item::<H>(
                    p,
                    i,
                    None,
                    pv,
                    if pv["enabled"] == false {
                        " · 중지"
                    } else {
                        ""
                    },
                ));
                rows.push(
                    text(format!(
                        "{}   ·   모델 {}개",
                        val(pv, "baseURL"),
                        entries.len()
                    ))
                    .font(BODY)
                    .color(p.muted)
                    .py(8.0),
                );
            }
            body = body.child(catalog(p, &format!("chai-provider-{i}"), rows));
        }
        if !models {
            body = body
                .child(text("브라우저 MCP").font(NAME).color(p.text))
                .child(
                    row()
                        .gap(8.0)
                        .child(action::<H>(
                            p,
                            if st.data["browse"] == true {
                                "사용 중 · 끄기"
                            } else {
                                "사용하기"
                            },
                            |s| s.run("browse"),
                        ))
                        .child(action::<H>(p, "확장 폴더", |_| {
                            let _ = Command::new("explorer.exe")
                                .arg(root().join("browse/extension"))
                                .spawn();
                        }))
                        .child(action::<H>(p, "페어링 코드", |s| s.browser("pair")))
                        .child(action::<H>(p, "연결 확인", |s| s.browser("status"))),
                );
        }
    }
    page(p, "chai-management", header(p, title, &st.message), body)
}

impl State {
    fn browser(&mut self, action: &'static str) {
        self.pending = Some((
            action.into(),
            std::thread::spawn(move || {
                let mut cmd = Command::new(root().join("browse/browse.exe"));
                #[cfg(windows)]
                {
                    use std::os::windows::process::CommandExt;
                    cmd.creation_flags(0x08000000);
                }
                cmd.env_remove("OPENCODE_SERVER_PASSWORD")
                    .arg(action)
                    .stdout(Stdio::piped())
                    .stderr(Stdio::null());
                if action == "status" {
                    let out = cmd.arg("--json").output().map_err(|_| "Browse 실행 실패")?;
                    let status: Value = serde_json::from_slice(&out.stdout)
                        .map_err(|_| "연결 정보를 읽을 수 없습니다.")?;
                    return Ok(
                        json!({"message":if status["extension"]["connected"]==true{"확장 연결됨"}else{"확장 연결 안 됨"}}),
                    );
                }
                let mut child = cmd.spawn().map_err(|_| "Browse 실행 실패")?;
                let stdout = child.stdout.take().ok_or("페어링 출력 오류")?;
                let mut lines = std::io::BufReader::new(stdout).lines();
                let line = lines.next().and_then(Result::ok).ok_or("코드 발급 실패")?;
                std::thread::spawn(move || {
                    for _ in lines {}
                    let _ = child.wait();
                });
                Ok(json!({"message":line}))
            }),
        ));
    }
}
