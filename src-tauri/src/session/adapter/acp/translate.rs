//! ACP `session/update` → `RuntimeEvent`, the pure half. Nothing here owns a
//! process or a session; the runtime feeds updates in and publishes what
//! comes out, in order.
//!
//! Shapes are the ones the spike captured live (`specs/research/
//! acp-transport.md` §4): `agent_message_chunk` / `agent_thought_chunk`
//! (one token per chunk), `tool_call` (pending) → `tool_call_update` (kind,
//! title, diff) → `tool_call_update` (`status`), and the turn's end on the
//! `session/prompt` response's `stopReason`.
use super::{Extensions, TurnUsage};
use crate::ids::now_ms;
use crate::session::application::RuntimeEvent;
use crate::session::{build_step_detail, FileTouchKind};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

/// ACP `ToolKind` → the Claude Code tool vocabulary every transcript card
/// and diff trigger keys off (the standing naming decision of
/// multi-provider-grok FR-15). Unmapped kinds fall back to the agent's own
/// name, never to a dropped card.
fn kind_to_tool(kind: &str) -> Option<&'static str> {
    match kind {
        "read" => Some("Read"),
        "edit" | "delete" | "move" => Some("Edit"),
        "search" => Some("Grep"),
        "execute" => Some("Bash"),
        "fetch" => Some("WebFetch"),
        _ => None,
    }
}

fn mutates_workspace(kind: Option<&str>) -> bool {
    matches!(kind, Some("edit" | "delete" | "move"))
}

#[derive(Default)]
struct Tool {
    block_id: Option<String>,
    kind: Option<String>,
    title: Option<String>,
    name: Option<String>,
    raw_input: Value,
    started_at: u64,
    output: String,
    touched: Vec<String>,
}

impl Tool {
    fn display_name(&self) -> String {
        if let Some(mapped) = self.kind.as_deref().and_then(kind_to_tool) {
            return mapped.to_string();
        }
        self.name
            .clone()
            .or_else(|| self.title.clone())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "Tool".into())
    }
    fn absorb(&mut self, update: &Value, extensions: &Extensions) {
        let text = |key: &str| {
            update
                .get(key)
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        };
        if let Some(kind) = text("kind") {
            self.kind = Some(kind);
        }
        if let Some(title) = text("title") {
            self.title = Some(title);
        }
        if self.name.is_none() {
            self.name = (extensions.tool_name)(update);
        }
        if let Some(input) = update.get("rawInput").filter(|v| !v.is_null()) {
            self.raw_input = input.clone();
        }
        for item in update
            .get("content")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            match item.get("type").and_then(Value::as_str) {
                Some("content") => {
                    if let Some(text) = item.pointer("/content/text").and_then(Value::as_str) {
                        self.output = text.to_string();
                    }
                }
                Some("diff") => {
                    if let Some(path) = item.get("path").and_then(Value::as_str) {
                        if !self.touched.iter().any(|p| p == path) {
                            self.touched.push(path.to_string());
                        }
                    }
                }
                _ => {}
            }
        }
    }
}

pub(crate) struct Translator<F: FnMut() -> String> {
    new_id: F,
    cwd: String,
    runtime: String,
    open_text: Option<(String, String)>,
    open_thought: Option<(String, String)>,
    tools: HashMap<String, Tool>,
    hidden: HashSet<String>,
}

impl<F: FnMut() -> String> Translator<F> {
    pub(crate) fn new(new_id: F, cwd: &str, runtime: &str) -> Self {
        Self {
            new_id,
            cwd: cwd.into(),
            runtime: runtime.into(),
            open_text: None,
            open_thought: None,
            tools: HashMap::new(),
            hidden: HashSet::new(),
        }
    }

    fn close_text(&mut self, out: &mut Vec<RuntimeEvent>) {
        if let Some((block_id, text)) = self.open_text.take() {
            out.push(RuntimeEvent::AssistantFinal { block_id, text });
        }
    }

    fn close_thought(&mut self, out: &mut Vec<RuntimeEvent>) {
        if let Some((block_id, text)) = self.open_thought.take() {
            out.push(RuntimeEvent::ThinkingFinal { block_id, text });
        }
    }

    fn close_prose(&mut self, out: &mut Vec<RuntimeEvent>) {
        self.close_text(out);
        self.close_thought(out);
    }

    /// Close the streaming text/thought before a card that is not a tool's
    /// (a question).
    pub(crate) fn interject(&mut self) -> Vec<RuntimeEvent> {
        let mut out = Vec::new();
        self.close_prose(&mut out);
        out
    }

    /// One `session/update` notification's `update` object.
    pub(crate) fn update(&mut self, update: &Value, extensions: &Extensions) -> Vec<RuntimeEvent> {
        let mut out = Vec::new();
        let kind = update
            .get("sessionUpdate")
            .and_then(Value::as_str)
            .unwrap_or_default();
        match kind {
            "agent_message_chunk" => {
                let Some(text) = chunk_text(update) else {
                    return out;
                };
                self.close_thought(&mut out);
                let (block_id, mut buffer) = self
                    .open_text
                    .take()
                    .unwrap_or_else(|| ((self.new_id)(), String::new()));
                let offset = buffer.encode_utf16().count();
                buffer.push_str(text);
                out.push(RuntimeEvent::AssistantAppend {
                    block_id: block_id.clone(),
                    text: text.into(),
                });
                out.push(RuntimeEvent::AssistantChunk {
                    block_id: block_id.clone(),
                    text: text.into(),
                    offset,
                });
                self.open_text = Some((block_id, buffer));
            }
            "agent_thought_chunk" => {
                let Some(text) = chunk_text(update) else {
                    return out;
                };
                self.close_text(&mut out);
                let (block_id, mut buffer) = match self.open_thought.take() {
                    Some(open) => open,
                    None => {
                        let block_id = (self.new_id)();
                        out.push(RuntimeEvent::ThinkingStarted {
                            block_id: block_id.clone(),
                        });
                        (block_id, String::new())
                    }
                };
                buffer.push_str(text);
                self.open_thought = Some((block_id, buffer));
            }
            "tool_call" | "tool_call_update" => {
                let Some(id) = update.get("toolCallId").and_then(Value::as_str) else {
                    return out;
                };
                if self.hidden.contains(id) || (extensions.hides_tool)(update) {
                    self.hidden.insert(id.to_string());
                    return out;
                }
                self.close_prose(&mut out);
                let tool = self.tools.entry(id.to_string()).or_insert_with(|| Tool {
                    started_at: now_ms(),
                    ..Tool::default()
                });
                tool.absorb(update, extensions);
                // A bare `tool_call` with no ACP kind yet (Grok states it on
                // the first update) waits one update, so its card opens with
                // its real name rather than the agent's internal id.
                let ready = kind == "tool_call_update" || tool.kind.is_some();
                if ready {
                    self.start(id, &mut out);
                }
                match update.get("status").and_then(Value::as_str) {
                    Some("completed") => self.finish(id, false, &mut out),
                    Some("failed") => self.finish(id, true, &mut out),
                    _ => {}
                }
            }
            // usage_update is ACP's own (newer) occupancy report; Grok sends
            // none, other agents may.
            "usage_update" => {
                if let Some(used) = update.get("used").and_then(Value::as_u64) {
                    out.push(RuntimeEvent::Usage {
                        context_used_tokens: Some(used),
                        input_tokens: None,
                        output_tokens: None,
                        cost: None,
                    });
                }
            }
            // Recognized, nothing to render: the replayed user message, the
            // agent's plan, slash commands, mode echoes.
            "user_message_chunk"
            | "plan"
            | "available_commands_update"
            | "current_mode_update"
            | "config_option_update" => {}
            other => {
                if !other.is_empty() {
                    crate::session::stream::log_unrecognised_once("acp", other);
                }
            }
        }
        out
    }

    /// Open the card for `id` if it is not open yet.
    fn start(&mut self, id: &str, out: &mut Vec<RuntimeEvent>) {
        let opened = self.tools.get(id).map(|tool| tool.block_id.is_some());
        if opened != Some(false) {
            return;
        }
        let block = (self.new_id)();
        let Some(tool) = self.tools.get_mut(id) else {
            return;
        };
        tool.block_id = Some(block.clone());
        out.push(RuntimeEvent::ToolStarted {
            block_id: block,
            tool: tool.display_name(),
            summary: tool.title.clone().unwrap_or_default(),
        });
    }

    /// A permission request names its tool call: make sure its card is open
    /// first, so the approval card lands under it.
    pub(crate) fn ensure_tool(
        &mut self,
        tool_call: &Value,
        extensions: &Extensions,
    ) -> (Vec<RuntimeEvent>, String) {
        let mut out = Vec::new();
        let Some(id) = tool_call.get("toolCallId").and_then(Value::as_str) else {
            return (out, "Tool".into());
        };
        self.close_prose(&mut out);
        let tool = self.tools.entry(id.to_string()).or_insert_with(|| Tool {
            started_at: now_ms(),
            ..Tool::default()
        });
        tool.absorb(tool_call, extensions);
        let name = tool.display_name();
        self.start(id, &mut out);
        (out, name)
    }

    fn finish(&mut self, id: &str, is_error: bool, out: &mut Vec<RuntimeEvent>) {
        self.start(id, out);
        let Some(tool) = self.tools.remove(id) else {
            return;
        };
        let Some(block_id) = tool.block_id.clone() else {
            return;
        };
        let name = tool.display_name();
        let touch = match tool.kind.as_deref() {
            Some("delete") => FileTouchKind::Delete,
            _ => FileTouchKind::Edit,
        };
        for path in &tool.touched {
            out.push(RuntimeEvent::FileTouched {
                block_id: block_id.clone(),
                path: path.clone(),
                kind: touch,
            });
        }
        let detail = build_step_detail(
            &block_id,
            &name,
            &self.cwd,
            &self.runtime,
            tool.started_at,
            now_ms(),
            is_error,
            None,
            &tool.raw_input,
            &tool.output,
            None,
        );
        out.push(RuntimeEvent::ToolCompleted {
            block_id,
            meta: if is_error { "failed" } else { "done" }.into(),
            detail: Some(detail),
            affects_workspace: mutates_workspace(tool.kind.as_deref()),
            tone: None,
            images: Vec::new(),
        });
    }

    /// The turn ended (`stopReason`, a stop, a lost connection): close what
    /// is still streaming, and settle every open card as interrupted.
    pub(crate) fn close(&mut self) -> Vec<RuntimeEvent> {
        let mut out = Vec::new();
        self.close_prose(&mut out);
        let mut open: Vec<(u64, String)> = self
            .tools
            .drain()
            .filter_map(|(_, tool)| Some((tool.started_at, tool.block_id?)))
            .collect();
        open.sort();
        for (_, block_id) in open {
            out.push(RuntimeEvent::ToolCompleted {
                block_id,
                meta: "interrupted".into(),
                detail: None,
                affects_workspace: false,
                tone: None,
                images: Vec::new(),
            });
        }
        self.hidden.clear();
        out
    }
}

fn chunk_text(update: &Value) -> Option<&str> {
    update
        .pointer("/content/text")
        .and_then(Value::as_str)
        .filter(|t| !t.is_empty())
}

/// The turn's usage event, if the agent stated any.
pub(crate) fn usage_event(usage: Option<TurnUsage>) -> Option<RuntimeEvent> {
    let usage = usage?;
    if usage == TurnUsage::default() {
        return None;
    }
    Some(RuntimeEvent::Usage {
        context_used_tokens: usage.context_used,
        input_tokens: usage.input_tokens,
        output_tokens: usage.output_tokens,
        cost: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn translator() -> Translator<impl FnMut() -> String> {
        let mut n = 0;
        Translator::new(
            move || {
                n += 1;
                format!("b{n}")
            },
            "/repo",
            "native",
        )
    }

    fn names(events: &[RuntimeEvent]) -> Vec<String> {
        events
            .iter()
            .map(|e| match e {
                RuntimeEvent::AssistantAppend { block_id, text } => {
                    format!("append {block_id} {text}")
                }
                RuntimeEvent::AssistantChunk {
                    block_id, offset, ..
                } => format!("chunk {block_id} @{offset}"),
                RuntimeEvent::AssistantFinal { block_id, text } => {
                    format!("final {block_id} {text}")
                }
                RuntimeEvent::ThinkingStarted { block_id } => format!("think {block_id}"),
                RuntimeEvent::ThinkingFinal { block_id, text } => {
                    format!("thought {block_id} {text}")
                }
                RuntimeEvent::ToolStarted {
                    block_id,
                    tool,
                    summary,
                } => format!("tool {block_id} {tool} {summary}"),
                RuntimeEvent::ToolCompleted {
                    block_id,
                    meta,
                    affects_workspace,
                    ..
                } => format!("done {block_id} {meta} {affects_workspace}"),
                RuntimeEvent::FileTouched { path, .. } => format!("touched {path}"),
                RuntimeEvent::Usage {
                    context_used_tokens,
                    ..
                } => format!("usage {context_used_tokens:?}"),
                _ => "other".into(),
            })
            .collect()
    }

    fn text(kind: &str, t: &str) -> Value {
        json!({"sessionUpdate": kind, "content": {"type": "text", "text": t}})
    }

    #[test]
    fn message_chunks_stream_into_one_block_with_utf16_offsets() {
        let mut t = translator();
        let ext = &Extensions::NONE;
        let mut events = t.update(&text("agent_message_chunk", "é"), ext);
        events.extend(t.update(&text("agent_message_chunk", "ok"), ext));
        events.extend(t.close());
        assert_eq!(
            names(&events),
            [
                "append b1 é",
                "chunk b1 @0",
                "append b1 ok",
                "chunk b1 @1",
                "final b1 éok"
            ]
        );
    }

    #[test]
    fn thoughts_are_a_thinking_block_closed_by_the_first_answer_token() {
        let mut t = translator();
        let ext = &Extensions::NONE;
        let mut events = t.update(&text("agent_thought_chunk", "The"), ext);
        events.extend(t.update(&text("agent_thought_chunk", " user"), ext));
        events.extend(t.update(&text("agent_message_chunk", "Hi"), ext));
        assert_eq!(
            names(&events)[..3],
            ["think b1", "thought b1 The user", "append b2 Hi"]
        );
    }

    #[test]
    fn a_tool_opens_on_its_first_update_and_settles_on_its_status() {
        // The spike's t1 edit, shape for shape.
        let mut t = translator();
        let ext = &Extensions::NONE;
        let mut events = t.update(&json!({"sessionUpdate":"tool_call","toolCallId":"c1","title":"search_replace","rawInput":{}}), ext);
        assert!(events.is_empty(), "no ACP kind yet: the card waits");
        events.extend(t.update(&json!({"sessionUpdate":"tool_call_update","toolCallId":"c1","kind":"edit","title":"Edit `notes.txt`","content":[{"type":"diff","path":"/repo/notes.txt","oldText":"beta","newText":"BETA"}]}), ext));
        events.extend(t.update(
            &json!({"sessionUpdate":"tool_call_update","toolCallId":"c1","status":"completed"}),
            ext,
        ));
        assert_eq!(
            names(&events),
            [
                "tool b1 Edit Edit `notes.txt`",
                "touched /repo/notes.txt",
                "done b1 done true"
            ]
        );
    }

    #[test]
    fn a_tool_with_a_standard_kind_opens_at_once_and_a_failure_is_failed() {
        let mut t = translator();
        let ext = &Extensions::NONE;
        let mut events = t.update(&json!({"sessionUpdate":"tool_call","toolCallId":"c1","kind":"execute","title":"echo hi","status":"pending"}), ext);
        events.extend(t.update(&json!({"sessionUpdate":"tool_call_update","toolCallId":"c1","status":"failed","content":[{"type":"content","content":{"type":"text","text":"User rejected the execution"}}]}), ext));
        assert_eq!(
            names(&events),
            ["tool b1 Bash echo hi", "done b1 failed false"]
        );
        match &events[1] {
            RuntimeEvent::ToolCompleted {
                detail: Some(detail),
                ..
            } => {
                let json = serde_json::to_string(detail).unwrap();
                assert!(json.contains("User rejected the execution"), "{json}");
            }
            _ => panic!("completion carries its detail"),
        }
    }

    #[test]
    fn an_update_for_an_unknown_call_still_renders_a_card() {
        let mut t = translator();
        let events = t.update(
            &json!({"sessionUpdate":"tool_call_update","toolCallId":"zz","status":"completed"}),
            &Extensions::NONE,
        );
        assert_eq!(names(&events), ["tool b1 Tool ", "done b1 done false"]);
    }

    #[test]
    fn hidden_tools_never_render_nor_do_their_updates() {
        fn hide(update: &Value) -> bool {
            update
                .pointer("/_meta/x.ai~1tool/kind")
                .and_then(Value::as_str)
                == Some("ask_user")
        }
        let ext = Extensions {
            hides_tool: hide,
            ..Extensions::NONE
        };
        let mut t = translator();
        let mut events = t.update(&json!({"sessionUpdate":"tool_call","toolCallId":"q","title":"ask_user_question","_meta":{"x.ai/tool":{"kind":"ask_user"}}}), &ext);
        events.extend(t.update(&json!({"sessionUpdate":"tool_call_update","toolCallId":"q","kind":"other","status":"completed"}), &ext));
        assert!(events.is_empty());
    }

    #[test]
    fn closing_settles_open_cards_as_interrupted_and_closes_prose() {
        let mut t = translator();
        let ext = &Extensions::NONE;
        t.update(
            &json!({"sessionUpdate":"tool_call","toolCallId":"c1","kind":"read","title":"read"}),
            ext,
        );
        t.update(&text("agent_thought_chunk", "hm"), ext);
        assert_eq!(
            names(&t.close()),
            ["thought b2 hm", "done b1 interrupted false"]
        );
        assert!(t.close().is_empty());
    }

    #[test]
    fn a_permission_opens_the_card_it_is_about() {
        let mut t = translator();
        let (events, name) = t.ensure_tool(
            &json!({"toolCallId":"c9","kind":"edit","title":"Edit `a`"}),
            &Extensions::NONE,
        );
        assert_eq!(name, "Edit");
        assert_eq!(names(&events), ["tool b1 Edit Edit `a`"]);
        let (again, _) = t.ensure_tool(&json!({"toolCallId":"c9"}), &Extensions::NONE);
        assert!(again.is_empty(), "never a second card");
    }

    #[test]
    fn usage_update_and_unknown_updates() {
        let mut t = translator();
        let ext = &Extensions::NONE;
        assert_eq!(
            names(&t.update(
                &json!({"sessionUpdate":"usage_update","used":42,"size":100}),
                ext
            )),
            ["usage Some(42)"]
        );
        assert!(t
            .update(&json!({"sessionUpdate":"available_commands_update"}), ext)
            .is_empty());
        assert!(t
            .update(&json!({"sessionUpdate":"something_new"}), ext)
            .is_empty());
        assert!(usage_event(Some(TurnUsage::default())).is_none());
        assert!(usage_event(None).is_none());
    }
}
