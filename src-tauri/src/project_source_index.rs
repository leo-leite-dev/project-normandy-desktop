use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::Manager;

const MAX_SOURCE_FILES: usize = 500;
const MAX_SOURCE_ENTRIES: usize = 20_000;
const MAX_SOURCE_DEPTH: usize = 16;
const MAX_SOURCE_FILE_BYTES: u64 = 512 * 1024;
const MAX_SOURCE_TOTAL_BYTES: u64 = 8 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectSourceFile {
    pub relative_path: String,
    pub size: u64,
    pub sha256: String,
    pub line_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectSourceIndex {
    pub root: String,
    pub files: Vec<ProjectSourceFile>,
    pub omitted_files: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectVisualCodeAssociations {
    pub schema_version: u32,
    pub project_id: String,
    pub worktree_id: String,
    pub session_id: String,
    pub analysis_id: String,
    pub created_at: u64,
    pub index: ProjectSourceIndex,
    pub regions: Vec<RegionCodeAssociation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rendered_page: Option<RenderedPageEvidence>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RegionCodeAssociation {
    pub region_id: String,
    pub status: AssociationStatus,
    pub candidates: Vec<CodeCandidateEvidence>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rendered_status: Option<RenderedAssociationStatus>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rendered_elements: Vec<RenderedElementEvidence>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum AssociationStatus {
    Matched,
    Ambiguous,
    Unmapped,
    Unsupported,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RenderedAssociationStatus {
    Confirmed,
    Probable,
    Ambiguous,
    Unmapped,
    Unsupported,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RenderedPageEvidence {
    pub origin: String,
    pub route: String,
    pub worktree_id: String,
    pub verified_for_worktree: bool,
    pub captured_at: u64,
    pub viewport_width: u32,
    pub viewport_height: u32,
    pub blocked_external_requests: usize,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RenderedElementEvidence {
    pub element_index: usize,
    pub parent_index: Option<usize>,
    pub tag_name: String,
    pub id: Option<String>,
    pub classes: Vec<String>,
    pub test_id: Option<String>,
    pub role: Option<String>,
    pub bounds: super::project_visual_analysis::NormalizedBounds,
    pub geometry_overlap: Option<f64>,
    pub computed_style: RenderedComputedStyle,
    pub selector: String,
    pub relative_path: String,
    pub line: usize,
    pub end_line: usize,
    pub file_sha256: String,
    pub evidence: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RenderedComputedStyle {
    pub display: String,
    pub position: String,
    pub flex_direction: String,
    pub gap: String,
    pub width: String,
    pub height: String,
    pub font_size: String,
    pub text_align: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DomSnapshot {
    schema_version: u32,
    origin: String,
    route: String,
    viewport_width: u32,
    viewport_height: u32,
    blocked_external_requests: usize,
    truncated: bool,
    elements: Vec<DomSnapshotElement>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DomSnapshotElement {
    index: usize,
    parent_index: Option<usize>,
    tag_name: String,
    id: Option<String>,
    classes: Vec<String>,
    test_id: Option<String>,
    role: Option<String>,
    bounds: super::project_visual_analysis::NormalizedBounds,
    computed_style: RenderedComputedStyle,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CodeCandidateEvidence {
    pub kind: String,
    pub name: String,
    pub relative_path: String,
    pub line: usize,
    pub end_line: usize,
    pub file_sha256: String,
    pub selector: Option<String>,
    pub style_declarations: Vec<String>,
    pub style_sources: Vec<CodeStyleEvidence>,
    pub bindings: Vec<String>,
    pub evidence: String,
    pub confidence: String,
    #[serde(skip)]
    tokens: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CodeStyleEvidence {
    pub relative_path: String,
    pub line: usize,
    pub end_line: usize,
    pub file_sha256: String,
    pub selector: String,
    pub declarations: Vec<String>,
}

fn supported_source(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|extension| extension.to_str())
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "html" | "css" | "scss" | "sass")
    )
}

fn blocked_directory(name: &str) -> bool {
    [
        ".git",
        ".normandy",
        ".opencode",
        "node_modules",
        "vendor",
        "target",
        "dist",
        "build",
        "coverage",
        ".next",
        ".nuxt",
        ".svelte-kit",
    ]
    .iter()
    .any(|blocked| name.eq_ignore_ascii_case(blocked))
}

fn source_file(root: &Path, path: &Path) -> Result<ProjectSourceFile, String> {
    let metadata = fs::symlink_metadata(path)
        .map_err(|_| "Um arquivo de fonte mudou durante o inventário.".to_string())?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err("O arquivo de fonte não é um arquivo regular.".into());
    }
    if metadata.len() > MAX_SOURCE_FILE_BYTES {
        return Err("O arquivo de fonte excede o limite de 512 KiB.".into());
    }
    let canonical = path
        .canonicalize()
        .map_err(|_| "O arquivo de fonte não pôde ser normalizado.".to_string())?;
    if !canonical.starts_with(root) {
        return Err("O arquivo de fonte saiu da raiz validada.".into());
    }
    let bytes =
        fs::read(&canonical).map_err(|_| "O arquivo de fonte não pôde ser lido.".to_string())?;
    let after = fs::symlink_metadata(&canonical)
        .map_err(|_| "O arquivo de fonte mudou durante a leitura.".to_string())?;
    if after.file_type().is_symlink() || !after.is_file() || after.len() != metadata.len() {
        return Err("O arquivo de fonte mudou durante a leitura.".into());
    }
    let source = std::str::from_utf8(&bytes)
        .map_err(|_| "O arquivo de fonte não contém texto UTF-8 válido.".to_string())?;
    let relative_path = canonical
        .strip_prefix(root)
        .map_err(|_| "O arquivo de fonte saiu da raiz validada.".to_string())?
        .to_string_lossy()
        .replace('\\', "/");
    Ok(ProjectSourceFile {
        relative_path,
        size: bytes.len() as u64,
        sha256: format!("{:x}", Sha256::digest(&bytes)),
        line_count: source.lines().count(),
    })
}

#[derive(Debug)]
struct VisualRegion {
    id: String,
    description: String,
    evidence: String,
    role: Option<String>,
}

fn identifier_tokens(value: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let chars = value.chars().collect::<Vec<_>>();
    for (index, character) in chars.iter().copied().enumerate() {
        if character.is_ascii_alphanumeric() {
            if character.is_ascii_uppercase()
                && !current.is_empty()
                && chars.get(index.wrapping_sub(1)).is_some_and(|previous| {
                    previous.is_ascii_lowercase() || previous.is_ascii_digit()
                })
            {
                tokens.push(current.to_ascii_lowercase());
                current.clear();
            }
            current.push(character);
        } else if !current.is_empty() {
            tokens.push(current.to_ascii_lowercase());
            current.clear();
        }
    }
    if !current.is_empty() {
        tokens.push(current.to_ascii_lowercase());
    }
    tokens.retain(|token| {
        token.len() > 2
            && !matches!(
                token.as_str(),
                "the"
                    | "and"
                    | "for"
                    | "with"
                    | "from"
                    | "this"
                    | "that"
                    | "element"
                    | "component"
                    | "panel"
                    | "region"
                    | "text"
                    | "label"
                    | "value"
                    | "button"
                    | "current"
                    | "target"
                    | "visual"
                    | "existing"
            )
    });
    tokens.sort();
    tokens.dedup();
    tokens
}

fn markup_attributes(tag: &str) -> (Option<String>, Vec<String>) {
    let mut selector = String::new();
    let mut bindings = Vec::new();
    if let Some(id) = quoted_attribute(tag, "id").filter(|value| simple_selector_value(value)) {
        selector.push_str(&format!("#{id}"));
    }
    if let Some(classes) =
        quoted_attribute(tag, "className").or_else(|| quoted_attribute(tag, "class"))
    {
        for class in classes
            .split_whitespace()
            .filter(|value| simple_selector_value(value))
        {
            selector.push_str(&format!(".{class}"));
        }
    }
    if let Some(test_id) =
        quoted_attribute(tag, "data-testid").filter(|value| simple_selector_value(value))
    {
        selector.push_str(&format!("[data-testid={test_id}]"));
    }
    for attribute in ["v-model", ":bind", "bind"] {
        if let Some(binding) =
            quoted_attribute(tag, attribute).filter(|value| simple_binding(value))
        {
            bindings.push(binding.to_string());
        }
    }
    let mut cursor = 0;
    while let Some(open) = tag[cursor..].find('{') {
        let start = cursor + open + 1;
        if let Some(end) = matching_brace(tag, start - 1) {
            let binding = tag[start..end].trim();
            if simple_binding(binding) {
                bindings.push(binding.to_string());
            }
            cursor = end + 1;
        } else {
            break;
        }
    }
    (
        if selector.is_empty() {
            None
        } else {
            Some(selector)
        },
        bindings,
    )
}

fn simple_selector_value(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 80
        && value.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '_' | '-' | '$')
        })
}

fn simple_binding(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '_' | '$' | '.')
        })
        && value.chars().next().is_some_and(|character| {
            character.is_ascii_alphabetic() || matches!(character, '_' | '$')
        })
}

fn matching_brace(source: &str, open_brace: usize) -> Option<usize> {
    let bytes = source.as_bytes();
    if bytes.get(open_brace) != Some(&b'{') {
        return None;
    }
    let mut depth = 1usize;
    let mut quote = None;
    let mut escaped = false;
    for (offset, byte) in bytes.iter().copied().enumerate().skip(open_brace + 1) {
        if let Some(active_quote) = quote {
            if escaped {
                escaped = false;
            } else if byte == b'\\' {
                escaped = true;
            } else if byte == active_quote {
                quote = None;
            }
            continue;
        }
        if matches!(byte, b'\'' | b'"' | b'`') {
            quote = Some(byte);
        } else if byte == b'{' {
            depth = depth.saturating_add(1);
        } else if byte == b'}' {
            depth -= 1;
            if depth == 0 {
                return Some(offset);
            }
        }
    }
    None
}

fn jsx_body_bindings(source: &str, tag_name: &str, tag_end: usize) -> Vec<String> {
    let closing = format!("</{tag_name}");
    let Some(close_start) = source[tag_end..]
        .find(&closing)
        .map(|offset| tag_end + offset)
    else {
        return Vec::new();
    };
    let body = &source[tag_end..close_start];
    let mut bindings = Vec::new();
    let mut cursor = 0;
    while let Some(open) = body[cursor..].find('{') {
        let start = cursor + open + 1;
        let open_brace = start - 1;
        let Some(end) = matching_brace(body, open_brace) else {
            break;
        };
        let binding = body[start..end].trim();
        if simple_binding(binding) {
            bindings.push(binding.to_string());
        }
        cursor = end + 1;
    }
    bindings.sort();
    bindings.dedup();
    bindings
}

fn quoted_attribute<'a>(tag: &'a str, attribute: &str) -> Option<&'a str> {
    let bytes = tag.as_bytes();
    let mut search_from = 0;
    while let Some(offset) = tag.get(search_from..)?.find(attribute) {
        let start = search_from + offset;
        let before_is_boundary = start == 0
            || bytes
                .get(start - 1)
                .is_some_and(|byte| byte.is_ascii_whitespace() || *byte == b'<');
        let mut cursor = start + attribute.len();
        while bytes.get(cursor).is_some_and(u8::is_ascii_whitespace) {
            cursor += 1;
        }
        if !before_is_boundary || bytes.get(cursor) != Some(&b'=') {
            search_from = cursor.max(start + attribute.len());
            continue;
        }
        cursor += 1;
        while bytes.get(cursor).is_some_and(u8::is_ascii_whitespace) {
            cursor += 1;
        }
        let quote = *bytes.get(cursor)?;
        if quote != b'\'' && quote != b'"' {
            return None;
        }
        let value_start = cursor + 1;
        let mut value_end = value_start;
        let mut escaped = false;
        while let Some(byte) = bytes.get(value_end).copied() {
            if escaped {
                escaped = false;
            } else if byte == b'\\' {
                escaped = true;
            } else if byte == quote {
                return tag.get(value_start..value_end);
            }
            value_end += 1;
        }
        return None;
    }
    None
}

#[derive(Debug)]
struct SourceMarkupTag {
    name: String,
    start: usize,
    end: usize,
    line: usize,
    end_line: usize,
    self_closing: bool,
}

fn scan_markup_tags(source: &str, jsx: bool) -> Vec<SourceMarkupTag> {
    const VOID_TAGS: [&str; 14] = [
        "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param",
        "source", "track", "wbr",
    ];
    let bytes = source.as_bytes();
    let mut tags = Vec::new();
    let mut line_starts = vec![0usize];
    for (index, byte) in bytes.iter().enumerate() {
        if *byte == b'\n' {
            line_starts.push(index + 1);
        }
    }
    let line_for = |offset: usize| line_starts.partition_point(|start| *start <= offset);
    let mut cursor = 0usize;
    while cursor < bytes.len() {
        if bytes[cursor..].starts_with(b"<!--") {
            cursor = source[cursor + 4..]
                .find("-->")
                .map(|offset| cursor + 4 + offset + 3)
                .unwrap_or(bytes.len());
            continue;
        }
        if jsx && bytes[cursor..].starts_with(b"//") {
            cursor = source[cursor + 2..]
                .find('\n')
                .map(|offset| cursor + 2 + offset + 1)
                .unwrap_or(bytes.len());
            continue;
        }
        if bytes[cursor..].starts_with(b"/*") {
            cursor = source[cursor + 2..]
                .find("*/")
                .map(|offset| cursor + 2 + offset + 2)
                .unwrap_or(bytes.len());
            continue;
        }
        let byte = bytes[cursor];
        if matches!(byte, b'\'' | b'"' | b'`') {
            let quote = byte;
            cursor += 1;
            let mut escaped = false;
            while let Some(next) = bytes.get(cursor).copied() {
                cursor += 1;
                if escaped {
                    escaped = false;
                } else if next == b'\\' {
                    escaped = true;
                } else if next == quote {
                    break;
                }
            }
            continue;
        }
        if byte != b'<' {
            cursor += 1;
            continue;
        }
        let start = cursor;
        let name_start = start + 1;
        if bytes
            .get(name_start)
            .is_none_or(|next| !next.is_ascii_alphabetic() && *next != b'_')
        {
            cursor += 1;
            continue;
        }
        let mut name_end = name_start + 1;
        while bytes.get(name_end).is_some_and(|next| {
            next.is_ascii_alphanumeric() || matches!(*next, b'-' | b':' | b'.' | b'_')
        }) {
            name_end += 1;
        }
        let Some(name) = source.get(name_start..name_end) else {
            cursor += 1;
            continue;
        };
        let mut index = name_end;
        let mut quote = None;
        let mut escaped = false;
        let mut brace_depth = 0usize;
        while let Some(next) = bytes.get(index).copied() {
            if let Some(active_quote) = quote {
                if escaped {
                    escaped = false;
                } else if next == b'\\' {
                    escaped = true;
                } else if next == active_quote {
                    quote = None;
                }
            } else if matches!(next, b'\'' | b'"' | b'`') {
                quote = Some(next);
            } else if jsx && next == b'{' {
                brace_depth = brace_depth.saturating_add(1);
            } else if jsx && next == b'}' && brace_depth > 0 {
                brace_depth -= 1;
            } else if next == b'>' && brace_depth == 0 {
                break;
            }
            index += 1;
        }
        if bytes.get(index) != Some(&b'>') {
            cursor += 1;
            continue;
        }
        let end = index + 1;
        let raw = &source[start..end];
        let self_closing = raw.trim_end().ends_with("/>");
        let lower_name = name.to_ascii_lowercase();
        let has_close = source[end..]
            .to_ascii_lowercase()
            .contains(&format!("</{lower_name}"));
        if !self_closing && !VOID_TAGS.contains(&lower_name.as_str()) && !has_close {
            cursor = end;
            continue;
        }
        let line = line_for(start);
        let end_line = line_for(end.saturating_sub(1));
        tags.push(SourceMarkupTag {
            name: name.to_string(),
            start,
            end,
            line,
            end_line,
            self_closing,
        });
        if !jsx && matches!(lower_name.as_str(), "script" | "style") && !self_closing {
            let closing = format!("</{lower_name}");
            cursor = source[end..]
                .to_ascii_lowercase()
                .find(&closing)
                .map(|offset| end + offset + closing.len())
                .unwrap_or(bytes.len());
        } else {
            cursor = end;
        }
    }
    tags
}

fn source_candidates(file: &ProjectSourceFile, source: &str) -> Vec<CodeCandidateEvidence> {
    let mut candidates = Vec::new();
    let extension = Path::new(&file.relative_path)
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let mut css_selector: Option<(String, usize, Vec<String>)> = None;
    for (index, line) in source.lines().enumerate() {
        let line_number = index + 1;
        let trimmed = line.trim();
        if trimmed.is_empty()
            || trimmed.starts_with("//")
            || trimmed.starts_with("/*")
            || trimmed.starts_with('*')
        {
            continue;
        }
        if matches!(extension.as_str(), "css" | "scss" | "sass") {
            if let Some((selector, start_line, mut declarations)) = css_selector.take() {
                if let Some((property, value)) = trimmed.split_once(':') {
                    let property = property.trim();
                    let value = value.split([';', '}']).next().unwrap_or_default().trim();
                    if !property.is_empty()
                        && !value.is_empty()
                        && property.len() < 80
                        && value.len() < 160
                    {
                        declarations.push(format!("{property}: {value}"));
                    }
                }
                if trimmed.contains('}') {
                    candidates.push(make_candidate(
                        "style_selector",
                        selector.clone(),
                        file,
                        start_line,
                        line_number,
                        Some(selector.clone()),
                        declarations.clone(),
                        Vec::new(),
                        format!(
                            "Seletor e declarações CSS/SCSS nas linhas {start_line}–{line_number}."
                        ),
                    ));
                } else {
                    css_selector = Some((selector, start_line, declarations));
                }
                continue;
            }
            if let Some((selector, body)) = trimmed.split_once('{') {
                let selector = selector.trim();
                if !selector.is_empty() && !selector.starts_with('@') && selector.len() <= 240 {
                    let mut declarations = Vec::new();
                    if let Some((property, value)) = body.split_once(':') {
                        let property = property.trim();
                        let value = value.split([';', '}']).next().unwrap_or_default().trim();
                        if !property.is_empty() && !value.is_empty() {
                            declarations.push(format!("{property}: {value}"));
                        }
                    }
                    if trimmed.contains('}') {
                        let name = selector.to_string();
                        candidates.push(make_candidate(
                            "style_selector",
                            name,
                            file,
                            line_number,
                            line_number,
                            Some(selector.to_string()),
                            declarations,
                            Vec::new(),
                            format!("Seletor e declarações CSS/SCSS na linha {line_number}."),
                        ));
                    } else {
                        css_selector = Some((selector.to_string(), line_number, declarations));
                    }
                }
            }
            continue;
        }

        if matches!(
            extension.as_str(),
            "tsx" | "jsx" | "ts" | "js" | "mjs" | "cjs"
        ) {
            for marker in ["function ", "const ", "class "] {
                if let Some(position) = trimmed.find(marker) {
                    let start = position + marker.len();
                    let name = trimmed[start..]
                        .chars()
                        .take_while(|character| {
                            character.is_ascii_alphanumeric()
                                || *character == '_'
                                || *character == '$'
                        })
                        .collect::<String>();
                    let declaration_window = source
                        .lines()
                        .skip(index)
                        .take(16)
                        .collect::<Vec<_>>()
                        .join("\n");
                    let declaration_window = declaration_window.trim_start();
                    let tail = declaration_window
                        .get(start + name.len()..)
                        .unwrap_or_default()
                        .trim_start();
                    let component_like = match marker {
                        "function " => true,
                        "const " => {
                            tail.starts_with('=')
                                && (tail.contains("=>") || tail.contains("React.createElement"))
                        }
                        "class " => {
                            tail.contains("extends")
                                && (tail.contains("Component") || tail.contains("PureComponent"))
                        }
                        _ => false,
                    };
                    if component_like
                        && !name.is_empty()
                        && name.chars().next().is_some_and(char::is_uppercase)
                    {
                        candidates.push(make_candidate(
                            "component_definition",
                            name.clone(),
                            file,
                            line_number,
                            line_number,
                            None,
                            Vec::new(),
                            Vec::new(),
                            format!("Declaração de componente `{name}` na linha {line_number}."),
                        ));
                    }
                }
            }
        }

        if matches!(extension.as_str(), "html" | "tsx" | "jsx") {
            for expression in ["{{", ":bind=", "bind:", "v-model="] {
                if trimmed.contains(expression) {
                    let binding = trimmed
                        .split_once(expression)
                        .map(|(_, tail)| {
                            tail.trim_start_matches([' ', '\'', '"', '{'])
                                .chars()
                                .take_while(|character| {
                                    character.is_ascii_alphanumeric()
                                        || matches!(character, '_' | '$' | '.')
                                })
                                .collect::<String>()
                        })
                        .unwrap_or_default();
                    if simple_binding(&binding) {
                        candidates.push(make_candidate(
                            "binding", expression.trim_matches(['{', '}', ':', '=']).to_string(),
                            file, line_number, line_number, None, Vec::new(), vec![binding.clone()],
                            format!("Sintaxe de binding `{expression}` encontrada na linha {line_number}."),
                        ));
                    }
                }
            }
        }
    }
    if matches!(extension.as_str(), "html" | "tsx" | "jsx") {
        let jsx = matches!(extension.as_str(), "tsx" | "jsx");
        for tag in scan_markup_tags(source, jsx) {
            let raw = &source[tag.start..tag.end];
            let (selector, mut bindings) = markup_attributes(raw);
            if !tag.self_closing {
                bindings.extend(jsx_body_bindings(source, &tag.name, tag.end));
            }
            bindings.sort();
            bindings.dedup();
            let kind = if tag.name.chars().next().is_some_and(char::is_uppercase) {
                "component_instance"
            } else {
                "html_element"
            };
            candidates.push(make_candidate(
                kind,
                tag.name.clone(),
                file,
                tag.line,
                tag.end_line,
                selector,
                Vec::new(),
                bindings,
                format!(
                    "Elemento `{}` encontrado nas linhas {}–{}; atributos e bindings simples extraídos do nó.",
                    tag.name, tag.line, tag.end_line
                ),
            ));
        }
    }
    candidates
}

fn association_for_region(
    region: &VisualRegion,
    candidates: &[CodeCandidateEvidence],
) -> RegionCodeAssociation {
    if region.role.as_deref() == Some("unmatched") {
        return RegionCodeAssociation {
            region_id: region.id.clone(),
            status: AssociationStatus::Unmapped,
            candidates: Vec::new(),
            rendered_status: None,
            rendered_elements: Vec::new(),
        };
    }
    let mut visual_tokens = identifier_tokens(&format!(
        "{} {} {} {}",
        region.description,
        region.evidence,
        region
            .role
            .as_deref()
            .filter(|role| !matches!(*role, "ambiguous" | "unmatched"))
            .unwrap_or_default(),
        region.id
    ));
    visual_tokens.sort();
    visual_tokens.dedup();
    if visual_tokens.is_empty() {
        return RegionCodeAssociation {
            region_id: region.id.clone(),
            status: AssociationStatus::Unmapped,
            candidates: Vec::new(),
            rendered_status: None,
            rendered_elements: Vec::new(),
        };
    }
    let mut ranked = candidates
        .iter()
        .filter_map(|candidate| {
            let shared = visual_tokens
                .iter()
                .filter(|token| candidate.tokens.binary_search(token).is_ok())
                .count();
            (shared > 0).then(|| {
                let denominator = visual_tokens.len().min(candidate.tokens.len()).max(1);
                (
                    candidate.clone(),
                    shared,
                    shared as f64 / denominator as f64,
                )
            })
        })
        .collect::<Vec<_>>();
    ranked.sort_by(|left, right| {
        right
            .2
            .total_cmp(&left.2)
            .then_with(|| right.1.cmp(&left.1))
            .then_with(|| left.0.relative_path.cmp(&right.0.relative_path))
            .then_with(|| left.0.line.cmp(&right.0.line))
    });
    let Some((_, _, top_score)) = ranked.first() else {
        return RegionCodeAssociation {
            region_id: region.id.clone(),
            status: if region.role.as_deref() == Some("ambiguous") {
                AssociationStatus::Ambiguous
            } else if candidates.is_empty() {
                AssociationStatus::Unsupported
            } else {
                AssociationStatus::Unmapped
            },
            candidates: Vec::new(),
            rendered_status: None,
            rendered_elements: Vec::new(),
        };
    };
    let top_score = *top_score;
    let selector_only = ranked.len() == 1
        && ranked
            .first()
            .is_some_and(|(candidate, _, _)| candidate.kind == "style_selector");
    let ambiguous = region.role.as_deref() == Some("ambiguous")
        || selector_only
        || ranked
            .get(1)
            .is_some_and(|second| second.2 >= top_score - 0.08 && second.2 >= 0.25)
        || ranked.first().is_some_and(|(_, overlap, _)| *overlap < 2);
    let mut evidence = ranked
        .into_iter()
        .take(5)
        .map(|(mut candidate, overlap, score)| {
            candidate.confidence = if candidate.kind == "style_selector" {
                "low".into()
            } else if score >= 0.75 && overlap >= 2 {
                "high".into()
            } else if score >= 0.4 {
                "medium".into()
            } else {
                "low".into()
            };
            candidate
        })
        .collect::<Vec<_>>();
    let status = if ambiguous {
        AssociationStatus::Ambiguous
    } else if top_score >= 0.5
        && evidence
            .first()
            .is_some_and(|candidate| candidate.tokens.len() > 1)
    {
        AssociationStatus::Matched
    } else {
        AssociationStatus::Unmapped
    };
    if status == AssociationStatus::Unmapped {
        evidence.clear();
    }
    RegionCodeAssociation {
        region_id: region.id.clone(),
        status,
        candidates: evidence,
        rendered_status: None,
        rendered_elements: Vec::new(),
    }
}

fn indexed_source_candidates(
    index: &ProjectSourceIndex,
    root: &Path,
) -> Result<Vec<CodeCandidateEvidence>, String> {
    let mut candidates = Vec::new();
    for file in &index.files {
        let relative = Path::new(&file.relative_path);
        if relative.is_absolute()
            || relative
                .components()
                .any(|component| !matches!(component, std::path::Component::Normal(_)))
        {
            return Err("O índice contém um caminho de fonte inválido.".into());
        }
        let path = root.join(relative);
        let metadata = fs::symlink_metadata(&path)
            .map_err(|_| "Uma fonte mudou após a criação do inventário.".to_string())?;
        if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() != file.size {
            return Err("Uma fonte mudou após a criação do inventário.".into());
        }
        let canonical = path
            .canonicalize()
            .map_err(|_| "Uma fonte não pôde ser normalizada.".to_string())?;
        if !canonical.starts_with(root) {
            return Err("Uma fonte saiu da worktree validada.".into());
        }
        let bytes = fs::read(&canonical)
            .map_err(|_| "Uma fonte não pôde ser lida para associação.".to_string())?;
        if format!("{:x}", Sha256::digest(&bytes)) != file.sha256 || bytes.len() as u64 != file.size
        {
            return Err("Uma fonte mudou desde o inventário; atualize a associação visual.".into());
        }
        let source = std::str::from_utf8(&bytes)
            .map_err(|_| "Uma fonte deixou de conter texto UTF-8 válido.".to_string())?;
        candidates.extend(source_candidates(file, source));
    }
    Ok(link_styles_to_markup(candidates))
}

fn associations_for_map(
    map: &super::project_visual_analysis::ReferenceLayoutMap,
    index: &ProjectSourceIndex,
    root: &Path,
) -> Result<Vec<RegionCodeAssociation>, String> {
    let candidates = indexed_source_candidates(index, root)?;
    let regions = map
        .regions
        .iter()
        .map(|region| {
            let visual = VisualRegion {
                id: region.region_id.clone(),
                description: region
                    .existing_component_visual_description
                    .clone()
                    .unwrap_or_default(),
                evidence: region.evidence.clone(),
                role: match &region.correspondence {
                    super::project_visual_analysis::ReferenceCorrespondence::Matched => region
                        .component_role
                        .as_ref()
                        .map(|role| format!("{role:?}")),
                    super::project_visual_analysis::ReferenceCorrespondence::Ambiguous => {
                        Some("ambiguous".into())
                    }
                    super::project_visual_analysis::ReferenceCorrespondence::Unmatched => {
                        Some("unmatched".into())
                    }
                },
            };
            association_for_region(&visual, &candidates)
        })
        .collect();
    Ok(regions)
}

#[derive(Default)]
struct SelectorRequirements {
    tag: Option<String>,
    ids: Vec<String>,
    classes: Vec<String>,
    test_id: Option<String>,
}

fn selector_requirements(selector: &str) -> Option<SelectorRequirements> {
    let chars = selector.chars().collect::<Vec<_>>();
    if chars.is_empty() || chars.iter().any(|character| character.is_whitespace()) {
        return None;
    }
    let mut requirements = SelectorRequirements::default();
    let mut cursor = 0usize;
    if chars[0].is_ascii_alphabetic() || chars[0] == '*' {
        let name = chars
            .iter()
            .take_while(|character| {
                character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '*')
            })
            .collect::<String>();
        if !name.is_empty() && name != "*" {
            requirements.tag = Some(name.to_ascii_lowercase());
        }
        cursor = name.chars().count();
    }
    while cursor < chars.len() {
        match chars[cursor] {
            '.' | '#' => {
                let marker = chars[cursor];
                cursor += 1;
                let start = cursor;
                while cursor < chars.len()
                    && (chars[cursor].is_ascii_alphanumeric()
                        || matches!(chars[cursor], '-' | '_' | '$'))
                {
                    cursor += 1;
                }
                let value = chars[start..cursor].iter().collect::<String>();
                if !simple_selector_value(&value) {
                    return None;
                }
                if marker == '.' {
                    requirements.classes.push(value);
                } else {
                    requirements.ids.push(value);
                }
            }
            '[' => {
                let rest = chars[cursor + 1..].iter().collect::<String>();
                let close = rest.find(']')?;
                let attribute = &rest[..close];
                let value = attribute.strip_prefix("data-testid=")?;
                if !simple_selector_value(value) || requirements.test_id.is_some() {
                    return None;
                }
                requirements.test_id = Some(value.to_string());
                cursor += close + 2;
            }
            _ => return None,
        }
    }
    Some(requirements)
}

fn dom_element_matches_selector(selector: &str, element: &DomSnapshotElement) -> bool {
    let Some(requirements) = selector_requirements(selector) else {
        return false;
    };
    requirements
        .tag
        .as_deref()
        .is_none_or(|tag| tag.eq_ignore_ascii_case(&element.tag_name))
        && requirements
            .ids
            .iter()
            .all(|id| element.id.as_deref() == Some(id.as_str()))
        && requirements
            .classes
            .iter()
            .all(|class| element.classes.contains(class))
        && requirements
            .test_id
            .as_deref()
            .is_none_or(|test_id| element.test_id.as_deref() == Some(test_id))
}

fn normalized_bounds_iou(
    left: &super::project_visual_analysis::NormalizedBounds,
    right: &super::project_visual_analysis::NormalizedBounds,
) -> Option<f64> {
    let intersection_width = (left.x + left.width).min(right.x + right.width) - left.x.max(right.x);
    let intersection_height =
        (left.y + left.height).min(right.y + right.height) - left.y.max(right.y);
    let intersection = intersection_width.max(0.0) * intersection_height.max(0.0);
    let left_area = left.width * left.height;
    let right_area = right.width * right.height;
    let union = left_area + right_area - intersection;
    (union > 0.0).then_some(intersection / union)
}

fn rendered_status_for_region(
    region: &super::project_visual_analysis::ReferenceLayoutRegion,
    association: &RegionCodeAssociation,
    dom: &DomSnapshot,
) -> (RenderedAssociationStatus, Vec<RenderedElementEvidence>) {
    if matches!(
        region.correspondence,
        super::project_visual_analysis::ReferenceCorrespondence::Unmatched
    ) {
        return (RenderedAssociationStatus::Unmapped, Vec::new());
    }
    if association.status == AssociationStatus::Unsupported {
        return (RenderedAssociationStatus::Unsupported, Vec::new());
    }
    let mut evidence = Vec::new();
    for candidate in &association.candidates {
        if !matches!(
            candidate.kind.as_str(),
            "html_element" | "component_instance"
        ) {
            continue;
        }
        let Some(selector) = candidate.selector.as_deref() else {
            continue;
        };
        for element in &dom.elements {
            if !dom_element_matches_selector(selector, element) {
                continue;
            }
            evidence.push(RenderedElementEvidence {
                element_index: element.index,
                parent_index: element.parent_index,
                tag_name: element.tag_name.clone(),
                id: element.id.clone(),
                classes: element.classes.clone(),
                test_id: element.test_id.clone(),
                role: element.role.clone(),
                bounds: element.bounds.clone(),
                geometry_overlap: region
                    .current_bounds
                    .as_ref()
                    .and_then(|bounds| normalized_bounds_iou(bounds, &element.bounds)),
                computed_style: element.computed_style.clone(),
                selector: selector.to_string(),
                relative_path: candidate.relative_path.clone(),
                line: candidate.line,
                end_line: candidate.end_line,
                file_sha256: candidate.file_sha256.clone(),
                evidence: format!(
                    "Seletor do fonte encontrou elemento DOM visível `<{}>` na rota {}.",
                    element.tag_name, dom.route
                ),
            });
        }
    }
    evidence.sort_by(|left, right| {
        left.relative_path
            .cmp(&right.relative_path)
            .then_with(|| left.line.cmp(&right.line))
            .then_with(|| left.element_index.cmp(&right.element_index))
    });
    evidence.dedup_by(|left, right| {
        left.relative_path == right.relative_path
            && left.line == right.line
            && left.element_index == right.element_index
            && left.selector == right.selector
    });
    if region.current_bounds.is_some() {
        evidence.retain(|element| {
            element
                .geometry_overlap
                .is_some_and(|overlap| overlap > 0.0)
        });
    }
    if evidence.is_empty() {
        return (
            if association.status == AssociationStatus::Ambiguous {
                RenderedAssociationStatus::Ambiguous
            } else {
                RenderedAssociationStatus::Unmapped
            },
            evidence,
        );
    }
    if evidence.len() > 1 || association.status == AssociationStatus::Ambiguous {
        return (
            RenderedAssociationStatus::Ambiguous,
            evidence.into_iter().take(8).collect(),
        );
    }
    let sole = &evidence[0];
    let stable_selector = selector_requirements(&sole.selector)
        .is_some_and(|requirements| !requirements.ids.is_empty() || requirements.test_id.is_some());
    let bounds_confirmed = sole.geometry_overlap.is_some_and(|overlap| overlap >= 0.5);
    let status = if stable_selector
        && bounds_confirmed
        && dom.blocked_external_requests == 0
        && !dom.truncated
    {
        RenderedAssociationStatus::Confirmed
    } else {
        RenderedAssociationStatus::Probable
    };
    (status, evidence)
}

fn hash_text(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}

fn store_associations(
    storage_root: &Path,
    record: &ProjectVisualCodeAssociations,
) -> Result<(), String> {
    const MAX_RECORDS_PER_SESSION: usize = 100;
    let base = storage_root.join("project-visual-code-associations");
    fs::create_dir_all(&base).map_err(|_| {
        "Não foi possível preparar o armazenamento das associações visuais.".to_string()
    })?;
    let canonical_storage = storage_root
        .canonicalize()
        .map_err(|_| "O armazenamento local não pôde ser normalizado.".to_string())?;
    let base_metadata = fs::symlink_metadata(&base).map_err(|_| {
        "Não foi possível validar o armazenamento das associações visuais.".to_string()
    })?;
    if !base_metadata.is_dir() || base_metadata.file_type().is_symlink() {
        return Err("O armazenamento das associações visuais não é um diretório regular.".into());
    }
    let base = base.canonicalize().map_err(|_| {
        "O armazenamento das associações visuais não pôde ser normalizado.".to_string()
    })?;
    if !base.starts_with(&canonical_storage) {
        return Err("O armazenamento das associações visuais saiu do diretório Normandy.".into());
    }
    let mut canonical_directory = base.clone();
    for component in [
        hash_text(&record.project_id),
        hash_text(&record.worktree_id),
        hash_text(&record.session_id),
    ] {
        let child = canonical_directory.join(component);
        match fs::symlink_metadata(&child) {
            Ok(metadata) if !metadata.is_dir() || metadata.file_type().is_symlink() => {
                return Err(
                    "Um diretório do armazenamento isolado não é uma pasta regular.".into(),
                );
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                fs::create_dir(&child).map_err(|_| {
                    "Não foi possível criar o diretório isolado da associação visual.".to_string()
                })?;
            }
            Err(_) => {
                return Err(
                    "Não foi possível validar o diretório isolado da associação visual.".into(),
                )
            }
        }
        canonical_directory = child.canonicalize().map_err(|_| {
            "O diretório da associação visual não pôde ser normalizado.".to_string()
        })?;
        if !canonical_directory.starts_with(&base) {
            return Err("O diretório da associação visual saiu do armazenamento isolado.".into());
        }
    }
    let mut stable_record = record.clone();
    stable_record.created_at = 0;
    let stable_bytes = serde_json::to_vec(&stable_record)
        .map_err(|_| "Não foi possível calcular a revisão da associação visual.".to_string())?;
    let revision = format!("{:x}", Sha256::digest(&stable_bytes));
    let filename = format!("{}.{}.json", hash_text(&record.analysis_id), revision);
    let path = canonical_directory.join(filename);
    let mut records = 0;
    for entry in fs::read_dir(&canonical_directory)
        .map_err(|_| "Não foi possível consultar associações visuais anteriores.".to_string())?
    {
        let entry =
            entry.map_err(|_| "Uma associação visual mudou durante a consulta.".to_string())?;
        let metadata = fs::symlink_metadata(entry.path())
            .map_err(|_| "Uma associação visual mudou durante a consulta.".to_string())?;
        if metadata.is_file()
            && !metadata.file_type().is_symlink()
            && entry.path().extension().is_some_and(|ext| ext == "json")
        {
            records += 1;
        }
    }
    let bytes = serde_json::to_vec_pretty(record)
        .map_err(|_| "Não foi possível serializar a associação visual.".to_string())?;
    if bytes.len() > 4 * 1024 * 1024 {
        return Err("O registro de associação visual excede 4 MiB.".into());
    }
    match fs::OpenOptions::new().write(true).create_new(true).open(&path) {
        Ok(mut output) => {
            use std::io::Write;
            if output.write_all(&bytes).is_err() || output.sync_all().is_err() {
                drop(output);
                let _ = fs::remove_file(&path);
                return Err("Não foi possível persistir a associação visual.".into());
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            let metadata = fs::symlink_metadata(&path)
                .map_err(|_| "A associação visual existente não pôde ser validada.".to_string())?;
            if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() != bytes.len() as u64 {
                return Err("A associação visual existente não corresponde à versão calculada.".into());
            }
            let existing = fs::read(&path)
                .map_err(|_| "A associação visual existente não pôde ser relida.".to_string())?;
            let mut expected = record.clone();
            if let Ok(saved) = serde_json::from_slice::<ProjectVisualCodeAssociations>(&existing) {
                expected.created_at = saved.created_at;
            }
            if serde_json::to_vec_pretty(&expected).ok().as_deref() != Some(existing.as_slice()) {
                return Err("A associação visual existente diverge da versão calculada.".into());
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::Other => {
            return Err("Não foi possível criar o registro de associação visual.".into())
        }
        Err(_) if records >= MAX_RECORDS_PER_SESSION => {
            return Err("O armazenamento desta sessão atingiu 100 versões de associações; nenhuma versão foi removida.".into())
        }
        Err(_) => return Err("Não foi possível criar o registro de associação visual.".into()),
    }
    Ok(())
}

fn association_directory(
    storage_root: &Path,
    project_id: &str,
    worktree_id: &str,
    session_id: &str,
) -> Result<Option<PathBuf>, String> {
    let base = storage_root.join("project-visual-code-associations");
    let metadata = match fs::symlink_metadata(&base) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => {
            return Err("Não foi possível validar o armazenamento de associações visuais.".into())
        }
    };
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err("O armazenamento de associações visuais não é um diretório regular.".into());
    }
    let storage_root = storage_root
        .canonicalize()
        .map_err(|_| "O armazenamento local da Normandy não pôde ser normalizado.".to_string())?;
    let base = base.canonicalize().map_err(|_| {
        "O armazenamento de associações visuais não pôde ser normalizado.".to_string()
    })?;
    if !base.starts_with(&storage_root) {
        return Err(
            "O armazenamento de associações visuais saiu do diretório local da Normandy.".into(),
        );
    }
    let mut directory = base.clone();
    for component in [
        hash_text(project_id),
        hash_text(worktree_id),
        hash_text(session_id),
    ] {
        let child = directory.join(component);
        let metadata = match fs::symlink_metadata(&child) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => {
                return Err("Não foi possível validar o escopo de associações visuais.".into())
            }
        };
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            return Err("Um diretório do escopo de associações não é uma pasta regular.".into());
        }
        directory = child.canonicalize().map_err(|_| {
            "Um diretório do escopo de associações não pôde ser normalizado.".to_string()
        })?;
        if !directory.starts_with(&base) {
            return Err("O escopo de associações saiu do armazenamento local da Normandy.".into());
        }
    }
    Ok(Some(directory))
}

fn list_associations(
    storage_root: &Path,
    project_id: &str,
    worktree_id: &str,
    session_id: &str,
) -> Result<Vec<ProjectVisualCodeAssociations>, String> {
    const MAX_RECORDS_PER_SESSION: usize = 100;
    let Some(directory) = association_directory(storage_root, project_id, worktree_id, session_id)?
    else {
        return Ok(Vec::new());
    };
    let mut records = Vec::new();
    for entry in fs::read_dir(directory)
        .map_err(|_| "Não foi possível consultar o histórico de associações visuais.".to_string())?
    {
        let entry =
            entry.map_err(|_| "Um registro de associação mudou durante a consulta.".to_string())?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.ends_with(".json") {
            continue;
        }
        let parts = name
            .trim_end_matches(".json")
            .split('.')
            .collect::<Vec<_>>();
        if parts.len() != 2
            || parts
                .iter()
                .any(|part| part.len() != 64 || !part.bytes().all(|byte| byte.is_ascii_hexdigit()))
        {
            continue;
        }
        let path = entry.path();
        let metadata = fs::symlink_metadata(&path)
            .map_err(|_| "Um registro de associação mudou durante a consulta.".to_string())?;
        if !metadata.is_file()
            || metadata.file_type().is_symlink()
            || metadata.len() > 4 * 1024 * 1024
        {
            return Err("Um registro de associação não passou na validação local.".into());
        }
        let bytes = fs::read(&path)
            .map_err(|_| "Um registro de associação não pôde ser lido.".to_string())?;
        let record: ProjectVisualCodeAssociations = serde_json::from_slice(&bytes)
            .map_err(|_| "Um registro de associação está malformado.".to_string())?;
        if !matches!(record.schema_version, 1 | 2)
            || record.project_id != project_id
            || record.worktree_id != worktree_id
            || record.session_id != session_id
            || !super::project_visual_analysis::is_valid_analysis_id(&record.analysis_id)
            || hash_text(&record.analysis_id) != parts[0]
        {
            return Err(
                "Um registro de associação não corresponde ao contexto selecionado.".into(),
            );
        }
        records.push(record);
        if records.len() > MAX_RECORDS_PER_SESSION {
            return Err("O histórico excedeu o limite de 100 registros desta sessão.".into());
        }
    }
    records.sort_by(|left, right| {
        left.created_at
            .cmp(&right.created_at)
            .then_with(|| left.analysis_id.cmp(&right.analysis_id))
    });
    Ok(records)
}

fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(u64::MAX as u128) as u64
}

struct TemporaryDomSnapshotDirectory(PathBuf);

impl TemporaryDomSnapshotDirectory {
    fn create() -> Result<Self, String> {
        let root = std::env::temp_dir();
        for attempt in 0..8 {
            let nonce = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let directory = root.join(format!(
                "normandy-dom-snapshot-{}-{nonce}-{attempt}",
                std::process::id()
            ));
            match fs::create_dir(&directory) {
                Ok(()) => return Ok(Self(directory)),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(_) => {
                    return Err("Não foi possível criar a pasta temporária do snapshot DOM.".into())
                }
            }
        }
        Err("Não foi possível reservar um caminho temporário único para o snapshot DOM.".into())
    }
}

impl Drop for TemporaryDomSnapshotDirectory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn valid_dom_snapshot(
    snapshot: &DomSnapshot,
    expected_origin: &str,
    expected_route: &str,
) -> Result<(), String> {
    if snapshot.schema_version != 1
        || snapshot.origin != expected_origin
        || snapshot.route != expected_route
        || snapshot.viewport_width == 0
        || snapshot.viewport_width > 8_192
        || snapshot.viewport_height == 0
        || snapshot.viewport_height > 8_192
        || snapshot.blocked_external_requests > 10_000
        || snapshot.elements.len() > 1_000
    {
        return Err(
            "O snapshot DOM não corresponde à origem, rota ou limites da prévia autorizada.".into(),
        );
    }
    let mut indices = HashSet::new();
    for element in &snapshot.elements {
        if !indices.insert(element.index)
            || element.index >= 1_000
            || element
                .parent_index
                .is_some_and(|parent| parent >= element.index)
            || element.tag_name.is_empty()
            || element.tag_name.len() > 32
            || !element
                .tag_name
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
            || element
                .id
                .as_deref()
                .is_some_and(|value| !simple_selector_value(value))
            || element
                .test_id
                .as_deref()
                .is_some_and(|value| !simple_selector_value(value))
            || element
                .role
                .as_deref()
                .is_some_and(|value| !simple_selector_value(value))
            || element.classes.len() > 16
            || element
                .classes
                .iter()
                .any(|class| !simple_selector_value(class))
            || [
                element.bounds.x,
                element.bounds.y,
                element.bounds.width,
                element.bounds.height,
            ]
            .iter()
            .any(|value| !value.is_finite() || *value < 0.0 || *value > 1.0)
        {
            return Err("Um elemento do snapshot DOM excedeu o contrato de dados limitado.".into());
        }
        for style in [
            &element.computed_style.display,
            &element.computed_style.position,
            &element.computed_style.flex_direction,
            &element.computed_style.gap,
            &element.computed_style.width,
            &element.computed_style.height,
            &element.computed_style.font_size,
            &element.computed_style.text_align,
        ] {
            if style.len() > 32 || style.chars().any(char::is_control) {
                return Err(
                    "O snapshot DOM contém uma declaração computada fora do limite.".into(),
                );
            }
        }
    }
    Ok(())
}

fn attach_rendered_evidence(
    map: &super::project_visual_analysis::ReferenceLayoutMap,
    associations: &mut [RegionCodeAssociation],
    snapshot: &DomSnapshot,
) {
    for association in associations {
        let Some(region) = map
            .regions
            .iter()
            .find(|region| region.region_id == association.region_id)
        else {
            association.rendered_status = Some(RenderedAssociationStatus::Unmapped);
            continue;
        };
        let (status, elements) = rendered_status_for_region(region, association, snapshot);
        association.rendered_status = Some(status);
        association.rendered_elements = elements;
    }
}

async fn verified_preview_server(
    app: &tauri::AppHandle,
    directory: &str,
    expected_worktree: &Path,
) -> Result<super::project_environment::ProjectDevServerInfo, String> {
    let server = super::project_environment::project_dev_server_status(
        directory.to_string(),
        None,
        app.state::<super::project_environment::ProjectEnvironmentService>(),
    )
    .await?;
    if !server.verified_for_worktree || !matches!(server.state.as_str(), "connected" | "running") {
        return Err("A inspeção DOM exige um frontend localhost ativo e verificado para a worktree selecionada. Conecte-o no Ambiente do Projeto.".into());
    }
    let server_worktree = server
        .worktree_path
        .as_deref()
        .ok_or("O frontend localhost verificado não informou sua worktree de origem.")?;
    let server_worktree = PathBuf::from(server_worktree)
        .canonicalize()
        .map_err(|_| "A worktree do servidor local não pôde ser normalizada.".to_string())?;
    if server_worktree != expected_worktree {
        return Err("O servidor local verificado pertence a outra worktree.".into());
    }
    let url = server
        .url
        .as_deref()
        .ok_or("O frontend localhost verificado não informou uma URL ativa.")?;
    super::project_environment::validate_localhost_url(url)?;
    Ok(server)
}

fn build_association_record(
    storage_root: &Path,
    directory: String,
    analysis_project_id: &str,
    project_id: String,
    worktree_id: String,
    session_id: String,
    analysis_id: String,
) -> Result<
    (
        ProjectVisualCodeAssociations,
        super::project_visual_analysis::ReferenceLayoutMap,
    ),
    String,
> {
    let analysis = super::project_visual_analysis::load(
        storage_root,
        analysis_project_id,
        &session_id,
        &analysis_id,
    )?;
    let map = analysis
        .reference_layout_map
        .clone()
        .ok_or("A análise selecionada não contém um mapa visual v2.")?;
    if map.schema_version != 2 {
        return Err("A associação de código exige um mapa visual v2 validado.".into());
    }
    let index = index_sync(directory)?;
    let root = PathBuf::from(&index.root)
        .canonicalize()
        .map_err(|_| "A raiz do inventário não pôde ser normalizada.".to_string())?;
    let regions = associations_for_map(&map, &index, &root)?;
    Ok((
        ProjectVisualCodeAssociations {
            schema_version: 1,
            project_id,
            worktree_id,
            session_id,
            analysis_id,
            created_at: now_millis(),
            index,
            regions,
            rendered_page: None,
        },
        map,
    ))
}

#[tauri::command]
pub(crate) async fn project_visual_code_associations(
    project_id: String,
    worktree_id: String,
    session_id: String,
    analysis_id: String,
    directory: String,
    app: tauri::AppHandle,
    registry: tauri::State<'_, super::project_registry::ProjectRegistryService>,
) -> Result<ProjectVisualCodeAssociations, String> {
    let canonical_directory = registry.validate_selected_visual_context(
        &app,
        &project_id,
        &worktree_id,
        &session_id,
        &directory,
    )?;
    let analysis_project_id = super::task_changes::project_id(Path::new(&canonical_directory))
        .ok_or("Não foi possível identificar a worktree para carregar o mapa visual.")?;
    let storage_root = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "O armazenamento local da Normandy não está disponível.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let (record, _) = build_association_record(
            &storage_root,
            canonical_directory,
            &analysis_project_id,
            project_id,
            worktree_id,
            session_id,
            analysis_id,
        )?;
        store_associations(&storage_root, &record)?;
        Ok::<ProjectVisualCodeAssociations, String>(record)
    })
    .await
    .map_err(|_| "A associação das regiões visuais ao código foi interrompida.".to_string())?
}

#[tauri::command]
pub(crate) async fn project_visual_code_associations_rendered(
    project_id: String,
    worktree_id: String,
    session_id: String,
    analysis_id: String,
    directory: String,
    route: String,
    app: tauri::AppHandle,
    registry: tauri::State<'_, super::project_registry::ProjectRegistryService>,
) -> Result<ProjectVisualCodeAssociations, String> {
    let canonical_directory = registry.validate_selected_visual_context(
        &app,
        &project_id,
        &worktree_id,
        &session_id,
        &directory,
    )?;
    let canonical_root = PathBuf::from(&canonical_directory)
        .canonicalize()
        .map_err(|_| "A worktree selecionada não pôde ser normalizada.".to_string())?;
    let server = verified_preview_server(&app, &canonical_directory, &canonical_root).await?;
    let selected_url = server
        .url
        .as_deref()
        .ok_or("O frontend localhost verificado não informou uma URL ativa.")?;
    let base_url = super::project_environment::validate_localhost_url(selected_url)?;
    let route = super::visual_preview::validate_screenshot_route(&route)?;
    let target_url = base_url.join(&route).map_err(|_| {
        "A rota do preview não pôde ser resolvida no servidor selecionado.".to_string()
    })?;
    if target_url.origin() != base_url.origin() {
        return Err("A rota do preview tentou sair da origem localhost verificada.".into());
    }
    let expected_origin = base_url.origin().ascii_serialization();
    let expected_route = target_url.path().to_string();
    let target_url = target_url.to_string();
    let analysis_project_id = super::task_changes::project_id(&canonical_root)
        .ok_or("Não foi possível identificar o projeto para carregar o mapa visual.")?;
    let storage_root = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "O armazenamento local da Normandy não está disponível.".to_string())?;
    let record_project_id = project_id.clone();
    let record_worktree_id = worktree_id.clone();
    let record_session_id = session_id.clone();
    let record_analysis_id = analysis_id.clone();
    let directory_for_capture = canonical_directory.clone();
    let app_for_capture = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || -> Result<ProjectVisualCodeAssociations, String> {
        let (mut record, map) = build_association_record(
            &storage_root,
            directory_for_capture,
            &analysis_project_id,
            record_project_id,
            record_worktree_id.clone(),
            record_session_id,
            record_analysis_id,
        )?;
        let temporary = TemporaryDomSnapshotDirectory::create()?;
        let output_path = temporary.0.join("dom-snapshot.json");
        let output = output_path.to_string_lossy().into_owned();
        if super::project_environment::run_project_screenshot_script(&app_for_capture, &[
            "capture-visual-preview.mjs",
            "--url",
            &target_url,
            "--route",
            &route,
            "--dom-output",
            &output,
            "--dom-only",
        ])
        .is_err()
        {
            return Err("O navegador local não conseguiu carregar a rota ou gerar um DOM válido; nenhum snapshot foi persistido.".into());
        }
        let metadata = fs::symlink_metadata(&output_path)
            .map_err(|_| "O snapshot DOM não foi produzido pelo navegador local.".to_string())?;
        if !metadata.is_file()
            || metadata.file_type().is_symlink()
            || metadata.len() == 0
            || metadata.len() > 1024 * 1024
        {
            return Err("O snapshot DOM não passou nos limites locais de tamanho/tipo.".into());
        }
        let bytes = fs::read(&output_path)
            .map_err(|_| "O snapshot DOM temporário não pôde ser lido.".to_string())?;
        let snapshot: DomSnapshot = serde_json::from_slice(&bytes)
            .map_err(|_| "O snapshot DOM temporário está malformado.".to_string())?;
        valid_dom_snapshot(&snapshot, &expected_origin, &expected_route)?;
        let source_root = PathBuf::from(&record.index.root)
            .canonicalize()
            .map_err(|_| "A raiz dos fontes não pôde ser normalizada após a inspeção DOM.".to_string())?;
        indexed_source_candidates(&record.index, &source_root)?;
        attach_rendered_evidence(&map, &mut record.regions, &snapshot);
        record.schema_version = 2;
        record.rendered_page = Some(RenderedPageEvidence {
            origin: snapshot.origin,
            route: snapshot.route,
            worktree_id: record_worktree_id,
            verified_for_worktree: true,
            captured_at: now_millis(),
            viewport_width: snapshot.viewport_width,
            viewport_height: snapshot.viewport_height,
            blocked_external_requests: snapshot.blocked_external_requests,
            truncated: snapshot.truncated,
        });
        Ok(record)
    })
    .await
    .map_err(|_| "A inspeção DOM do preview foi interrompida.".to_string())??;
    let server_after = verified_preview_server(&app, &canonical_directory, &canonical_root).await?;
    let server_url_after = server_after
        .url
        .as_deref()
        .ok_or("O frontend verificado encerrou durante a inspeção DOM.")?;
    if super::project_environment::validate_localhost_url(server_url_after)?.origin()
        != base_url.origin()
    {
        return Err(
            "A origem localhost mudou durante a inspeção DOM; nenhum registro foi persistido."
                .into(),
        );
    }
    let revalidated = registry.validate_selected_visual_context(
        &app,
        &project_id,
        &worktree_id,
        &session_id,
        &directory,
    )?;
    if PathBuf::from(&revalidated)
        .canonicalize()
        .map_err(|_| "A worktree selecionada mudou durante a inspeção DOM.".to_string())?
        != canonical_root
    {
        return Err(
            "A worktree selecionada mudou durante a inspeção DOM; o registro não foi persistido."
                .into(),
        );
    }
    let storage_root = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "O armazenamento local da Normandy não está disponível.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        store_associations(&storage_root, &result)?;
        Ok(result)
    })
    .await
    .map_err(|_| "A persistência da inspeção DOM foi interrompida.".to_string())?
}

#[tauri::command]
pub(crate) async fn project_visual_code_associations_list(
    project_id: String,
    worktree_id: String,
    session_id: String,
    directory: String,
    app: tauri::AppHandle,
    registry: tauri::State<'_, super::project_registry::ProjectRegistryService>,
) -> Result<Vec<ProjectVisualCodeAssociations>, String> {
    registry.validate_selected_visual_context(
        &app,
        &project_id,
        &worktree_id,
        &session_id,
        &directory,
    )?;
    let storage_root = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "O armazenamento local da Normandy não está disponível.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        list_associations(&storage_root, &project_id, &worktree_id, &session_id)
    })
    .await
    .map_err(|_| "A consulta do histórico de associações foi interrompida.".to_string())?
}

fn make_candidate(
    kind: &str,
    name: String,
    file: &ProjectSourceFile,
    line: usize,
    end_line: usize,
    selector: Option<String>,
    style_declarations: Vec<String>,
    bindings: Vec<String>,
    evidence: String,
) -> CodeCandidateEvidence {
    let mut searchable = name.clone();
    if let Some(selector) = &selector {
        searchable.push_str(selector);
    }
    for style in &style_declarations {
        searchable.push_str(style);
    }
    for binding in &bindings {
        searchable.push_str(binding);
    }
    CodeCandidateEvidence {
        kind: kind.into(),
        name,
        relative_path: file.relative_path.clone(),
        line,
        end_line,
        file_sha256: file.sha256.clone(),
        selector,
        style_declarations,
        style_sources: Vec::new(),
        bindings,
        evidence,
        confidence: String::new(),
        tokens: identifier_tokens(&searchable),
    }
}

fn selector_names(selector: &str) -> Vec<String> {
    let chars = selector.chars().collect::<Vec<_>>();
    let mut names = Vec::new();
    for (index, character) in chars.iter().enumerate() {
        if matches!(character, '.' | '#') {
            let value = chars[index + 1..]
                .iter()
                .take_while(|next| next.is_ascii_alphanumeric() || matches!(next, '-' | '_' | '$'))
                .collect::<String>();
            if !value.is_empty() {
                names.push(value);
            }
        }
    }
    names.sort();
    names.dedup();
    names
}

fn link_styles_to_markup(candidates: Vec<CodeCandidateEvidence>) -> Vec<CodeCandidateEvidence> {
    let styles = candidates
        .iter()
        .filter(|candidate| candidate.kind == "style_selector")
        .cloned()
        .collect::<Vec<_>>();
    let mut linked_styles = vec![false; styles.len()];
    let mut output = candidates
        .into_iter()
        .filter(|candidate| candidate.kind != "style_selector")
        .collect::<Vec<_>>();
    for candidate in &mut output {
        if !matches!(
            candidate.kind.as_str(),
            "html_element" | "component_instance"
        ) {
            continue;
        }
        let Some(selector) = candidate.selector.as_deref() else {
            continue;
        };
        let markup_names = selector_names(selector);
        for (index, style) in styles.iter().enumerate() {
            let Some(style_selector) = style.selector.as_deref() else {
                continue;
            };
            let style_names = selector_names(style_selector);
            if !markup_names.iter().any(|name| style_names.contains(name)) {
                continue;
            }
            linked_styles[index] = true;
            candidate.style_sources.push(CodeStyleEvidence {
                relative_path: style.relative_path.clone(),
                line: style.line,
                end_line: style.end_line,
                file_sha256: style.file_sha256.clone(),
                selector: style_selector.to_string(),
                declarations: style.style_declarations.clone(),
            });
            candidate
                .style_declarations
                .extend(style.style_declarations.clone());
            candidate.style_declarations.sort();
            candidate.style_declarations.dedup();
        }
    }
    output.extend(
        styles
            .into_iter()
            .enumerate()
            .filter_map(|(index, candidate)| (!linked_styles[index]).then_some(candidate)),
    );
    output
}

fn index_sync(directory: String) -> Result<ProjectSourceIndex, String> {
    let (worktree, selected) =
        super::project_environment::project_worktree_or_plain_directory(&directory)?;
    let worktree = PathBuf::from(worktree)
        .canonicalize()
        .map_err(|_| "A raiz da worktree não pôde ser normalizada.".to_string())?;
    let selected = PathBuf::from(selected)
        .canonicalize()
        .map_err(|_| "A pasta selecionada não pôde ser normalizada.".to_string())?;
    if !selected.starts_with(&worktree) {
        return Err("A pasta selecionada saiu dos limites da worktree.".into());
    }

    let mut pending = vec![(selected.clone(), 0usize)];
    let mut files = Vec::new();
    let mut entries_seen = 0usize;
    let mut total_bytes = 0u64;
    let mut omitted_files = 0usize;
    while let Some((folder, depth)) = pending.pop() {
        let mut entries = fs::read_dir(&folder)
            .map_err(|_| "Não foi possível listar arquivos da worktree.".to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| "Uma entrada mudou durante o inventário.".to_string())?;
        entries.sort_by_key(|entry| entry.file_name().to_string_lossy().to_ascii_lowercase());
        for entry in entries {
            entries_seen += 1;
            if entries_seen > MAX_SOURCE_ENTRIES {
                return Err("O projeto excede o limite de 20.000 entradas para indexação.".into());
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.is_empty() || name.starts_with('.') || name.chars().any(char::is_control) {
                continue;
            }
            let path = entry.path();
            let metadata = fs::symlink_metadata(&path)
                .map_err(|_| "Uma entrada mudou durante o inventário.".to_string())?;
            if metadata.file_type().is_symlink() {
                continue;
            }
            if metadata.is_dir() {
                if depth < MAX_SOURCE_DEPTH && !blocked_directory(&name) {
                    let canonical = path.canonicalize().map_err(|_| {
                        "Uma pasta da worktree não pôde ser normalizada.".to_string()
                    })?;
                    if !canonical.starts_with(&selected) || !canonical.starts_with(&worktree) {
                        return Err("Uma pasta saiu dos limites da worktree validada.".into());
                    }
                    pending.push((canonical, depth + 1));
                }
                continue;
            }
            if !metadata.is_file() || !supported_source(&path) {
                continue;
            }
            if metadata.len() > MAX_SOURCE_FILE_BYTES
                || total_bytes.saturating_add(metadata.len()) > MAX_SOURCE_TOTAL_BYTES
                || files.len() >= MAX_SOURCE_FILES
            {
                omitted_files += 1;
                continue;
            }
            let file = source_file(&selected, &path)?;
            total_bytes = total_bytes.saturating_add(file.size);
            files.push(file);
        }
    }
    files.sort_by(|left, right| left.relative_path.cmp(&right.relative_path));
    Ok(ProjectSourceIndex {
        root: selected.to_string_lossy().into_owned(),
        files,
        omitted_files,
    })
}

#[tauri::command]
pub(crate) async fn project_source_index(
    project_id: String,
    worktree_id: String,
    session_id: String,
    directory: String,
    app: tauri::AppHandle,
    registry: tauri::State<'_, super::project_registry::ProjectRegistryService>,
) -> Result<ProjectSourceIndex, String> {
    let directory = registry.validate_selected_visual_context(
        &app,
        &project_id,
        &worktree_id,
        &session_id,
        &directory,
    )?;
    tauri::async_runtime::spawn_blocking(move || index_sync(directory))
        .await
        .map_err(|_| "A indexação de fontes foi interrompida.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let nonce = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("clock after epoch")
                .as_nanos();
            let path = std::env::temp_dir().join(format!("normandy-source-index-{nonce}"));
            fs::create_dir(&path).expect("create fixture root");
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn indexes_utf8_sources_with_hash_and_skips_generated_and_hidden_folders() {
        let fixture = TempDir::new();
        fs::create_dir_all(fixture.0.join("src")).expect("create source folder");
        fs::create_dir_all(fixture.0.join("node_modules")).expect("create generated folder");
        fs::create_dir_all(fixture.0.join(".hidden")).expect("create hidden folder");
        fs::write(
            fixture.0.join("src/App.tsx"),
            "export const App = () => <main />;\n",
        )
        .expect("write source");
        fs::write(fixture.0.join("node_modules/dep.js"), "ignored").expect("write excluded source");
        fs::write(fixture.0.join(".hidden/secret.ts"), "ignored").expect("write hidden source");

        let index = index_sync(fixture.0.to_string_lossy().into_owned()).expect("index fixture");

        assert_eq!(index.files.len(), 1);
        assert_eq!(index.files[0].relative_path, "src/App.tsx");
        assert_eq!(index.files[0].size, 35);
        assert_eq!(index.files[0].line_count, 1);
        assert_eq!(index.files[0].sha256.len(), 64);
        assert_eq!(index.omitted_files, 0);
    }

    #[test]
    fn oversized_source_is_reported_as_omitted_without_reading_it() {
        let fixture = TempDir::new();
        fs::write(
            fixture.0.join("large.ts"),
            vec![b'x'; MAX_SOURCE_FILE_BYTES as usize + 1],
        )
        .expect("write oversized source");

        let index = index_sync(fixture.0.to_string_lossy().into_owned()).expect("index fixture");

        assert!(index.files.is_empty());
        assert_eq!(index.omitted_files, 1);
    }

    #[test]
    fn indexes_a_git_worktree_without_changing_repository_state() {
        let fixture = TempDir::new();
        let init = std::process::Command::new("git")
            .args(["init", "--quiet"])
            .current_dir(&fixture.0)
            .output()
            .expect("start git");
        assert!(init.status.success(), "git init should succeed");
        fs::write(fixture.0.join("view.html"), "<main>view</main>").expect("write source fixture");

        let index = index_sync(fixture.0.to_string_lossy().into_owned()).expect("index fixture");

        assert_eq!(index.files.len(), 1);
        assert_eq!(index.files[0].relative_path, "view.html");
        let status = std::process::Command::new("git")
            .args(["status", "--short"])
            .current_dir(&fixture.0)
            .output()
            .expect("query git status");
        assert!(status.status.success());
        assert_eq!(
            String::from_utf8_lossy(&status.stdout).trim(),
            "?? view.html"
        );
    }

    #[test]
    fn react_html_and_css_adapters_extract_symbols_selectors_styles_and_bindings() {
        let tsx = ProjectSourceFile {
            relative_path: "src/LayoutHeader.tsx".into(),
            size: 0,
            sha256: "a".repeat(64),
            line_count: 1,
        };
        let react = source_candidates(
            &tsx,
            "const LayoutHeader = () => <header className=\"layout-header\" onClick={handleHeader}>{headerTitle}</header>;",
        );
        let element = react
            .iter()
            .find(|candidate| candidate.kind == "html_element")
            .expect("React DOM element");
        assert_eq!(element.name, "header");
        assert_eq!(element.selector.as_deref(), Some(".layout-header"));
        assert!(element
            .bindings
            .iter()
            .any(|binding| binding == "handleHeader"));
        assert!(element
            .bindings
            .iter()
            .any(|binding| binding == "headerTitle"));
        assert!(react.iter().any(|candidate| {
            candidate.kind == "component_definition" && candidate.name == "LayoutHeader"
        }));

        let html = ProjectSourceFile {
            relative_path: "templates/profile.html".into(),
            size: 0,
            sha256: "b".repeat(64),
            line_count: 1,
        };
        let html_candidates = source_candidates(
            &html,
            "<section id=\"profile-card\" class=\"profile-card compact\"><h2>{{profile.title}}</h2></section>",
        );
        let section = html_candidates
            .iter()
            .find(|candidate| candidate.kind == "html_element")
            .expect("HTML element");
        assert!(section
            .selector
            .as_deref()
            .unwrap_or_default()
            .contains("#profile-card"));
        assert!(html_candidates.iter().any(|candidate| {
            candidate.kind == "binding"
                && candidate
                    .bindings
                    .iter()
                    .any(|binding| binding == "profile.title")
        }));

        let css = ProjectSourceFile {
            relative_path: "styles/layout.scss".into(),
            size: 0,
            sha256: "c".repeat(64),
            line_count: 3,
        };
        let styles = source_candidates(&css, ".layout-header {\n  display: flex;\n  gap: 12px;\n}");
        let rule = styles.first().expect("SCSS rule");
        assert_eq!(rule.selector.as_deref(), Some(".layout-header"));
        assert!(rule
            .style_declarations
            .iter()
            .any(|declaration| declaration == "display: flex"));
        assert!(rule
            .style_declarations
            .iter()
            .any(|declaration| declaration == "gap: 12px"));
        let linked = link_styles_to_markup(react.into_iter().chain(styles).collect());
        let header = linked
            .iter()
            .find(|candidate| candidate.kind == "html_element" && candidate.name == "header")
            .expect("header with attached selector evidence");
        assert_eq!(header.style_sources.len(), 1);
        assert_eq!(header.style_sources[0].relative_path, "styles/layout.scss");
        assert!(header
            .style_declarations
            .iter()
            .any(|declaration| declaration == "display: flex"));
    }

    #[test]
    fn tsx_adapter_scans_multiline_tags_and_nested_rendered_markup() {
        let file = ProjectSourceFile {
            relative_path: "src/AccountSummary.tsx".into(),
            size: 0,
            sha256: "f".repeat(64),
            line_count: 12,
        };
        let source = "export const AccountSummary = (props: Props) => (\n  <section\n    className = \"account-summary\"\n    onClick = {handleSummary}\n  >\n    {accountName}\n    <div className=\"account-details\">\n      <span>{accountOwner}</span>\n    </div>\n  </section>\n);\n";
        let candidates = source_candidates(&file, source);

        assert!(candidates.iter().any(|candidate| {
            candidate.kind == "component_definition" && candidate.name == "AccountSummary"
        }));
        let section = candidates
            .iter()
            .find(|candidate| candidate.name == "section")
            .expect("multiline JSX section");
        assert_eq!((section.line, section.end_line), (2, 5));
        assert_eq!(section.selector.as_deref(), Some(".account-summary"));
        assert!(section.bindings.contains(&"handleSummary".to_string()));
        assert!(section.bindings.contains(&"accountName".to_string()));
        assert!(section.bindings.contains(&"accountOwner".to_string()));
        assert!(candidates.iter().any(|candidate| {
            candidate.name == "div" && candidate.selector.as_deref() == Some(".account-details")
        }));
        assert!(candidates.iter().any(|candidate| candidate.name == "span"));
    }

    #[test]
    fn lexical_matching_keeps_ties_ambiguous_and_missing_evidence_unmapped() {
        let source = ProjectSourceFile {
            relative_path: "ui/header.html".into(),
            size: 0,
            sha256: "d".repeat(64),
            line_count: 1,
        };
        let candidate = make_candidate(
            "html_element",
            "workspace-header".into(),
            &source,
            7,
            7,
            Some(".workspace-header".into()),
            Vec::new(),
            Vec::new(),
            "Elemento com classe workspace-header na linha 7.".into(),
        );
        let region = VisualRegion {
            id: "region-header".into(),
            description: "Workspace header".into(),
            evidence: "Workspace header visível".into(),
            role: None,
        };
        let ambiguous = association_for_region(&region, &[candidate.clone(), candidate.clone()]);
        assert_eq!(ambiguous.status, AssociationStatus::Ambiguous);
        assert_eq!(ambiguous.candidates.len(), 2);

        let unmatched = association_for_region(
            &VisualRegion {
                id: "region-unknown".into(),
                description: "Telemetry controls".into(),
                evidence: "Um bloco sem texto legível".into(),
                role: None,
            },
            &[candidate],
        );
        assert_eq!(unmatched.status, AssociationStatus::Unmapped);
        assert!(unmatched.candidates.is_empty());

        let selector = make_candidate(
            "style_selector",
            ".workspace-header".into(),
            &source,
            12,
            14,
            Some(".workspace-header".into()),
            vec!["display: flex".into()],
            Vec::new(),
            "Seletor CSS sem nó markup ligado, linhas 12–14.".into(),
        );
        let selector_only = association_for_region(&region, &[selector]);
        assert_eq!(selector_only.status, AssociationStatus::Ambiguous);
        assert_eq!(selector_only.candidates[0].confidence, "low");
    }

    #[test]
    fn rendered_matching_distinguishes_confirmed_probable_ambiguous_and_unmapped() {
        let source = ProjectSourceFile {
            relative_path: "src/AccountSummary.tsx".into(),
            size: 80,
            sha256: "a".repeat(64),
            line_count: 4,
        };
        let bounds = super::super::project_visual_analysis::NormalizedBounds {
            x: 0.1,
            y: 0.12,
            width: 0.32,
            height: 0.09,
        };
        let region = super::super::project_visual_analysis::ReferenceLayoutRegion {
            region_id: "region-account-summary".into(),
            component_role: Some(
                super::super::project_visual_analysis::ReferenceComponentRole::Title,
            ),
            parent_region_id: None,
            target_bounds: bounds.clone(),
            correspondence: super::super::project_visual_analysis::ReferenceCorrespondence::Matched,
            existing_component_visual_description: Some("Account Summary".into()),
            current_bounds: Some(bounds.clone()),
            evidence: "Account Summary appears in the current screenshot.".into(),
            confidence: super::super::project_visual_analysis::ReferenceConfidence::High,
            visual_differences: None,
            geometry_delta: None,
        };
        let candidate = make_candidate(
            "html_element",
            "section".into(),
            &source,
            2,
            5,
            Some("#account-summary.account-summary[data-testid=account-summary]".into()),
            vec!["display: flex".into()],
            vec!["accountName".into()],
            "Elemento section e atributos simples na linha 2.".into(),
        );
        let mut association = RegionCodeAssociation {
            region_id: region.region_id.clone(),
            status: AssociationStatus::Matched,
            candidates: vec![candidate],
            rendered_status: None,
            rendered_elements: Vec::new(),
        };
        association.candidates.push(make_candidate(
            "html_element",
            "div".into(),
            &source,
            6,
            8,
            Some(".account-details".into()),
            vec!["display: block".into()],
            vec!["accountOwner".into()],
            "Elemento secundário fora dos bounds do mapa.".into(),
        ));
        let element = DomSnapshotElement {
            index: 1,
            parent_index: Some(0),
            tag_name: "section".into(),
            id: Some("account-summary".into()),
            classes: vec!["account-summary".into()],
            test_id: Some("account-summary".into()),
            role: None,
            bounds: bounds.clone(),
            computed_style: RenderedComputedStyle {
                display: "flex".into(),
                position: "absolute".into(),
                flex_direction: "row".into(),
                gap: "8px".into(),
                width: "460px".into(),
                height: "81px".into(),
                font_size: "16px".into(),
                text_align: "start".into(),
            },
        };
        let snapshot = DomSnapshot {
            schema_version: 1,
            origin: "http://127.0.0.1:5173".into(),
            route: "/dashboard".into(),
            viewport_width: 1440,
            viewport_height: 900,
            blocked_external_requests: 0,
            truncated: false,
            elements: vec![
                DomSnapshotElement {
                    index: 0,
                    parent_index: None,
                    tag_name: "main".into(),
                    id: None,
                    classes: Vec::new(),
                    test_id: None,
                    role: None,
                    bounds: bounds.clone(),
                    computed_style: element.computed_style.clone(),
                },
                element.clone(),
                DomSnapshotElement {
                    index: 2,
                    parent_index: Some(1),
                    tag_name: "div".into(),
                    id: None,
                    classes: vec!["account-details".into()],
                    test_id: None,
                    role: None,
                    bounds: super::super::project_visual_analysis::NormalizedBounds {
                        x: 0.1,
                        y: 0.3,
                        width: 0.32,
                        height: 0.02,
                    },
                    computed_style: element.computed_style.clone(),
                },
            ],
        };
        valid_dom_snapshot(&snapshot, "http://127.0.0.1:5173", "/dashboard")
            .expect("DOM snapshot is bounded and matches the verified local origin and route");
        assert!(valid_dom_snapshot(&snapshot, "http://localhost:5173", "/dashboard").is_err());

        let (confirmed, confirmed_elements) =
            rendered_status_for_region(&region, &association, &snapshot);
        assert_eq!(confirmed, RenderedAssociationStatus::Confirmed);
        assert_eq!(confirmed_elements.len(), 1);
        assert!(confirmed_elements[0].geometry_overlap.unwrap_or_default() > 0.99);

        let mut duplicate_snapshot = snapshot.clone();
        duplicate_snapshot.elements.push(DomSnapshotElement {
            index: 2,
            parent_index: Some(0),
            ..element.clone()
        });
        let (ambiguous, ambiguous_elements) =
            rendered_status_for_region(&region, &association, &duplicate_snapshot);
        assert_eq!(ambiguous, RenderedAssociationStatus::Ambiguous);
        assert_eq!(ambiguous_elements.len(), 2);

        let mut probable_association = association.clone();
        probable_association.candidates[0].selector = Some(".account-summary".into());
        let (probable, _) = rendered_status_for_region(&region, &probable_association, &snapshot);
        assert_eq!(probable, RenderedAssociationStatus::Probable);

        let mut missing_snapshot = snapshot;
        missing_snapshot.elements[1].id = Some("other-id".into());
        missing_snapshot.elements[1].test_id = Some("other-test".into());
        missing_snapshot.elements[1].classes = vec!["other-class".into()];
        let (unmapped, missing) =
            rendered_status_for_region(&region, &association, &missing_snapshot);
        assert_eq!(unmapped, RenderedAssociationStatus::Unmapped);
        assert!(missing.is_empty());
    }

    #[test]
    fn source_hash_is_revalidated_before_association_and_gitless_fixture_is_read_only() {
        let fixture = TempDir::new();
        fs::create_dir_all(fixture.0.join("src")).expect("create source folder");
        let file_path = fixture.0.join("src/AccountCard.html");
        fs::write(
            &file_path,
            "<article class=\"account-card\">Account card</article>",
        )
        .expect("write fixture source");
        let index =
            index_sync(fixture.0.to_string_lossy().into_owned()).expect("index gitless fixture");
        let map = super::super::project_visual_analysis::ReferenceLayoutMap {
            schema_version: 2,
            coordinate_space: "normalized_image_bounds".into(),
            regions: vec![super::super::project_visual_analysis::ReferenceLayoutRegion {
                region_id: "region-account-card".into(),
                component_role: Some(super::super::project_visual_analysis::ReferenceComponentRole::Panel),
                parent_region_id: None,
                target_bounds: super::super::project_visual_analysis::NormalizedBounds {
                    x: 0.1,
                    y: 0.1,
                    width: 0.5,
                    height: 0.5,
                },
                correspondence: super::super::project_visual_analysis::ReferenceCorrespondence::Matched,
                existing_component_visual_description: Some("Account card".into()),
                current_bounds: None,
                evidence: "The account card is visible.".into(),
                confidence: super::super::project_visual_analysis::ReferenceConfidence::High,
                visual_differences: None,
                geometry_delta: None,
            }],
            unmatched_current_components: Vec::new(),
            observations: Vec::new(),
            estimates: Vec::new(),
            uncertainties: Vec::new(),
            project_identity_status: super::super::project_visual_analysis::ProjectIdentityStatus::PendingProjectInspection,
        };
        let root = fixture.0.canonicalize().expect("canonicalize root");
        let associations =
            associations_for_map(&map, &index, &root).expect("associate current sources");
        assert_eq!(associations.len(), 1);
        assert_eq!(associations[0].region_id, "region-account-card");
        assert!(matches!(
            associations[0].status,
            AssociationStatus::Matched | AssociationStatus::Ambiguous
        ));

        fs::write(
            &file_path,
            "<article class=\"changed-card\">Changed</article>",
        )
        .expect("change source after indexing");
        assert!(associations_for_map(&map, &index, &root).is_err());
        assert_eq!(
            fs::read_dir(&fixture.0).expect("list project root").count(),
            1
        );
    }

    #[test]
    fn persisted_associations_are_idempotent_and_code_revisions_are_kept_separately() {
        let storage = TempDir::new();
        let mut record = ProjectVisualCodeAssociations {
            schema_version: 1,
            project_id: "project-fixture".into(),
            worktree_id: "worktree-fixture".into(),
            session_id: "ses_fixture".into(),
            analysis_id: "visual-fixture".into(),
            created_at: 10,
            index: ProjectSourceIndex {
                root: "C:/fixture".into(),
                files: vec![ProjectSourceFile {
                    relative_path: "src/App.tsx".into(),
                    size: 4,
                    sha256: "a".repeat(64),
                    line_count: 1,
                }],
                omitted_files: 0,
            },
            regions: vec![RegionCodeAssociation {
                region_id: "region-one".into(),
                status: AssociationStatus::Unsupported,
                candidates: Vec::new(),
                rendered_status: None,
                rendered_elements: Vec::new(),
            }],
            rendered_page: None,
        };
        store_associations(&storage.0, &record).expect("store first association");
        store_associations(&storage.0, &record).expect("repeat identical association");
        let session_directory = storage
            .0
            .join("project-visual-code-associations")
            .join(hash_text(&record.project_id))
            .join(hash_text(&record.worktree_id))
            .join(hash_text(&record.session_id));
        assert_eq!(
            fs::read_dir(&session_directory)
                .expect("list records")
                .count(),
            1
        );

        record.created_at = 11;
        record.index.files[0].sha256 = "b".repeat(64);
        store_associations(&storage.0, &record).expect("store updated source revision");
        assert_eq!(
            fs::read_dir(&session_directory)
                .expect("list revisions")
                .count(),
            2
        );
        let history = list_associations(
            &storage.0,
            &record.project_id,
            &record.worktree_id,
            &record.session_id,
        )
        .expect("list scoped association history");
        assert_eq!(history.len(), 2);
        assert!(list_associations(
            &storage.0,
            &record.project_id,
            "other-worktree",
            &record.session_id,
        )
        .expect("other worktree has no history")
        .is_empty());
        assert!(list_associations(
            &storage.0,
            &record.project_id,
            &record.worktree_id,
            "ses_other",
        )
        .expect("other session has no history")
        .is_empty());
    }
}
