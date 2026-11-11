use reqwest::header::ACCEPT;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Output};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};

const MAX_DIFF_BYTES: usize = 2 * 1024 * 1024;
const MAX_FILES: usize = 300;
const CHECK_INTERVAL: Duration = Duration::from_secs(5);
const CHECK_TIMEOUT: Duration = Duration::from_secs(10 * 60);
static PLAN_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct FinishStageFile {
    pub path: String,
    pub status: String,
    pub included_by_default: bool,
    pub reason: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct FinishStagePullRequest {
    pub number: u64,
    pub url: String,
    pub head_branch: String,
    pub base_branch: String,
    pub head_sha: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct FinishStagePlan {
    pub plan_id: String,
    pub branch: String,
    pub repository: String,
    pub pull_request: Option<FinishStagePullRequest>,
    pub proposed_message: String,
    pub files: Vec<FinishStageFile>,
    pub blockers: Vec<String>,
    pub authentication_available: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct FinishStageProgress {
    pub run_id: String,
    pub stage: String,
    pub state: String,
    pub detail: String,
    pub completed: usize,
    pub total: usize,
}

#[derive(Clone)]
struct PlannedFile {
    public: FinishStageFile,
    diff_hash: String,
}

#[derive(Clone)]
struct StoredPlan {
    directory: PathBuf,
    repository: GitHubRepository,
    branch: String,
    head: String,
    pr: Option<FinishStagePullRequest>,
    files: BTreeMap<String, PlannedFile>,
    public: FinishStagePlan,
}

#[derive(Default)]
pub(super) struct ProjectFinishStageService {
    running: AtomicBool,
    plans: Mutex<HashMap<String, StoredPlan>>,
}

impl ProjectFinishStageService {
    fn begin(&self) -> bool {
        self.running
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
    }
    fn finish(&self) {
        self.running.store(false, Ordering::Release);
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct GitHubRepository {
    owner: String,
    name: String,
}

impl GitHubRepository {
    fn slug(&self) -> String {
        format!("{}/{}", self.owner, self.name)
    }
}

#[derive(Clone, Debug)]
struct PullRequest {
    public: FinishStagePullRequest,
}

fn git_command(directory: &Path) -> Command {
    let mut command = Command::new("git");
    command
        .arg("-C")
        .arg(directory)
        .args(["-c", "core.fsmonitor=false"]);
    for name in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_COMMON_DIR",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        "GIT_INDEX_FILE",
        "GIT_CEILING_DIRECTORIES",
        "GIT_DISCOVERY_ACROSS_FILESYSTEM",
        "GIT_EXEC_PATH",
        "GIT_CONFIG_COUNT",
        "GIT_CONFIG_PARAMETERS",
        "GIT_SSH",
        "GIT_SSH_COMMAND",
        "GIT_ASKPASS",
        "SSH_ASKPASS",
        "GIT_PROXY_COMMAND",
        "GIT_TRACE",
        "GIT_TRACE_SETUP",
        "GIT_TRACE_PACKET",
        "GIT_TRACE_PERFORMANCE",
        "GIT_TRACE_CURL",
        "GIT_TRACE_CURL_NO_DATA",
        "GIT_TRACE2",
        "GIT_TRACE2_EVENT",
        "GIT_TRACE2_PERF",
    ] {
        command.env_remove(name);
    }
    for (name, _) in std::env::vars_os() {
        let key = name.to_string_lossy().to_ascii_uppercase();
        if key.starts_with("GIT_CONFIG_KEY_") || key.starts_with("GIT_CONFIG_VALUE_") {
            command.env_remove(name);
        }
    }
    super::configure_hidden_console(&mut command);
    command
}

fn git_output(directory: &Path, args: &[&str]) -> Result<Output, String> {
    git_command(directory)
        .args(args)
        .output()
        .map_err(|_| "Não foi possível iniciar o Git para preparar a etapa.".to_string())
}

fn git_text(directory: &Path, args: &[&str]) -> Result<String, String> {
    let output = git_output(directory, args)?;
    if !output.status.success() {
        return Err("O Git não conseguiu revisar o estado da worktree.".into());
    }
    if output.stdout.len() > MAX_DIFF_BYTES {
        return Err("A saída do Git excedeu o limite seguro de revisão.".into());
    }
    String::from_utf8(output.stdout)
        .map(|value| value.trim().to_string())
        .map_err(|_| "O Git retornou dados inválidos durante a revisão.".into())
}

fn safe_relative_path(path: &str) -> bool {
    let candidate = Path::new(path);
    !path.is_empty()
        && path.len() <= 32_768
        && !path.chars().any(char::is_control)
        && !candidate.is_absolute()
        && candidate
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
}

fn literal_pathspec(path: &str) -> String {
    format!(":(literal){path}")
}

fn hash_bytes(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(bytes))
}

fn changed_paths(directory: &Path) -> Result<BTreeSet<String>, String> {
    let tracked = git_output(
        directory,
        &["diff", "--name-only", "-z", "--relative", "HEAD", "--", "."],
    )?;
    if !tracked.status.success() {
        return Err("Não foi possível listar alterações versionadas.".into());
    }
    let untracked = git_output(
        directory,
        &[
            "ls-files",
            "--others",
            "--exclude-standard",
            "-z",
            "--",
            ".",
        ],
    )?;
    if !untracked.status.success() {
        return Err("Não foi possível listar arquivos novos não ignorados.".into());
    }
    let mut paths = BTreeSet::new();
    for bytes in [tracked.stdout, untracked.stdout] {
        for raw in bytes
            .split(|byte| *byte == 0)
            .filter(|part| !part.is_empty())
        {
            let path = std::str::from_utf8(raw).map_err(|_| {
                "Um caminho alterado não está em UTF-8 e foi bloqueado.".to_string()
            })?;
            if !safe_relative_path(path) {
                return Err(
                    "Um caminho alterado saiu do diretório do projeto; a revisão foi bloqueada."
                        .into(),
                );
            }
            paths.insert(path.to_string());
            if paths.len() > MAX_FILES {
                return Err("A revisão excede o limite de 300 arquivos.".into());
            }
        }
    }
    Ok(paths)
}

fn file_status(directory: &Path, path: &str) -> Result<String, String> {
    let pathspec = literal_pathspec(path);
    let output = git_output(directory, &["status", "--porcelain=v1", "--", &pathspec])?;
    if !output.status.success() {
        return Err("Não foi possível identificar o estado de um arquivo.".into());
    }
    let first = String::from_utf8_lossy(&output.stdout)
        .chars()
        .take(2)
        .collect::<String>();
    Ok(if first.contains('?') {
        "novo".into()
    } else if first.contains('D') {
        "excluído".into()
    } else if first.contains('A') {
        "adicionado".into()
    } else {
        "alterado".into()
    })
}

fn review_file(directory: &Path, path: &str) -> Result<(bool, Option<String>, String), String> {
    if crate::task_changes::sensitive_path(path) {
        return Ok((
            false,
            Some("caminho sensível; exige revisão manual".into()),
            String::new(),
        ));
    }
    let pathspec = literal_pathspec(path);
    let diff = git_output(
        directory,
        &["diff", "--binary", "--no-ext-diff", "HEAD", "--", &pathspec],
    )?;
    if !diff.status.success() {
        return Err("Não foi possível revisar o conteúdo alterado.".into());
    }
    if diff.stdout.len() > MAX_DIFF_BYTES {
        return Ok((
            false,
            Some("alteração maior que o limite de revisão automática".into()),
            String::new(),
        ));
    }
    let path_on_disk = directory.join(path);
    if has_symlink_component(directory, path)
        || path_on_disk
            .canonicalize()
            .is_ok_and(|canonical| !canonical.starts_with(directory))
    {
        return Ok((
            false,
            Some("caminho simbólico ou fora do projeto; exige revisão manual".into()),
            hash_bytes(&diff.stdout),
        ));
    }
    let content = if path_on_disk.is_file() {
        std::fs::read(&path_on_disk)
            .map_err(|_| "Não foi possível revisar um arquivo alterado.".to_string())?
    } else {
        Vec::new()
    };
    if content.len() > MAX_DIFF_BYTES {
        return Ok((
            false,
            Some("arquivo maior que o limite de revisão automática".into()),
            hash_bytes(&diff.stdout),
        ));
    }
    let mut reviewed_bytes = diff.stdout.clone();
    reviewed_bytes.extend_from_slice(&content);
    if content.contains(&0)
        || std::str::from_utf8(&content).is_err()
        || String::from_utf8_lossy(&diff.stdout).contains("GIT binary patch")
    {
        return Ok((
            false,
            Some("arquivo binário não incluído automaticamente".into()),
            hash_bytes(&reviewed_bytes),
        ));
    }
    let text = String::from_utf8_lossy(&diff.stdout);
    if crate::task_changes::contains_secret_marker(&text)
        || crate::task_changes::contains_secret_marker(&String::from_utf8_lossy(&content))
    {
        return Ok((
            false,
            Some("possível segredo detectado; exige revisão manual".into()),
            hash_bytes(&reviewed_bytes),
        ));
    }
    Ok((true, None, hash_bytes(&reviewed_bytes)))
}

fn has_symlink_component(directory: &Path, path: &str) -> bool {
    let mut current = directory.to_path_buf();
    for component in Path::new(path).components() {
        if let Component::Normal(part) = component {
            current.push(part);
            if std::fs::symlink_metadata(&current)
                .is_ok_and(|metadata| metadata.file_type().is_symlink())
            {
                return true;
            }
        }
    }
    false
}

fn conventional_message(files: &[FinishStageFile]) -> String {
    let paths: Vec<&str> = files
        .iter()
        .filter(|file| file.included_by_default)
        .map(|file| file.path.as_str())
        .collect();
    let kind = if !paths.is_empty() && paths.iter().all(|path| path.ends_with(".md")) {
        "docs"
    } else if !paths.is_empty()
        && paths
            .iter()
            .all(|path| path.contains("test") || path.contains("spec"))
    {
        "test"
    } else if !paths.is_empty()
        && paths
            .iter()
            .all(|path| path.ends_with(".scss") || path.ends_with(".css"))
    {
        "style"
    } else {
        "chore"
    };
    format!("{kind}: concluir etapa")
}

fn github_repository(remote: &str) -> Result<GitHubRepository, String> {
    let (host, path) = if let Some((user_host, path)) = remote
        .split_once(':')
        .filter(|(left, _)| left.contains('@') && !left.contains("//"))
    {
        let (user, host) = user_host
            .split_once('@')
            .ok_or("O remote SSH do GitHub está malformado.")?;
        if user != "git" {
            return Err("O remote SSH precisa usar a identidade padrão git@github.com.".into());
        }
        (
            host.to_ascii_lowercase(),
            path.trim_start_matches('/').to_string(),
        )
    } else {
        let url = url::Url::parse(remote)
            .map_err(|_| "O remote origin não é um endereço GitHub reconhecido.".to_string())?;
        if !matches!(url.scheme(), "https" | "ssh")
            || url.query().is_some()
            || url.fragment().is_some()
            || url.host_str().is_none()
        {
            return Err("O remote precisa usar HTTPS ou SSH oficial do GitHub.".into());
        }
        if url.port().is_some_and(|port| {
            !((url.scheme() == "https" && port == 443) || (url.scheme() == "ssh" && port == 22))
        }) {
            return Err("O remote usa uma porta não padrão e foi bloqueado.".into());
        }
        let standard_ssh_user = url.scheme() == "ssh" && url.username() == "git";
        if (!url.username().is_empty() && !standard_ssh_user) || url.password().is_some() {
            return Err(
                "O remote contém credenciais inesperadas e foi bloqueado; remova-as da URL do Git."
                    .into(),
            );
        }
        (
            url.host_str().unwrap_or_default().to_ascii_lowercase(),
            url.path().trim_start_matches('/').to_string(),
        )
    };
    if host != "github.com" {
        return Err("Finalizar etapa aceita somente remotes github.com.".into());
    }
    let mut parts = path.trim_end_matches('/').split('/');
    let owner = parts.next().unwrap_or_default();
    let name = parts.next().unwrap_or_default().trim_end_matches(".git");
    let valid = |part: &str| {
        !part.is_empty()
            && part.len() <= 100
            && part
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.'))
    };
    if !valid(owner) || !valid(name) || parts.next().is_some() {
        return Err("O remote origin não identifica um repositório GitHub válido.".into());
    }
    Ok(GitHubRepository {
        owner: owner.to_string(),
        name: name.to_string(),
    })
}

fn verify_push_remote(directory: &Path, expected: &GitHubRepository) -> Result<(), String> {
    let push_url = git_text(directory, &["remote", "get-url", "--push", "origin"])?;
    let actual = github_repository(&push_url)?;
    if actual != *expected {
        return Err("A URL de push do origin não corresponde ao repositório GitHub revisado; operação bloqueada.".into());
    }
    Ok(())
}

fn github_token() -> Option<String> {
    for name in ["GH_TOKEN", "GITHUB_TOKEN"] {
        if let Ok(token) = std::env::var(name) {
            let token = token.trim();
            if !token.is_empty() && token.len() <= 4096 {
                return Some(token.to_string());
            }
        }
    }
    let mut command = Command::new("gh");
    command.args(["auth", "token"]);
    super::configure_hidden_console(&mut command);
    let output = command.output().ok()?;
    if !output.status.success() || output.stdout.len() > 4096 {
        return None;
    }
    let token = String::from_utf8(output.stdout).ok()?.trim().to_string();
    (!token.is_empty()).then_some(token)
}

fn api_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .user_agent("Normandy-Desktop")
        .build()
        .map_err(|_| "Não foi possível preparar a conexão autenticada do GitHub.".to_string())
}

async fn github_json(
    client: &reqwest::Client,
    method: reqwest::Method,
    url: reqwest::Url,
    token: &str,
    body: Option<Value>,
) -> Result<Value, String> {
    let mut request = client
        .request(method, url)
        .bearer_auth(token)
        .header(ACCEPT, "application/vnd.github+json");
    if let Some(body) = body {
        request = request.json(&body);
    }
    let response = request.send().await.map_err(|_| {
        "Não foi possível consultar o GitHub; nenhuma etapa posterior foi executada.".to_string()
    })?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!(
            "GitHub retornou HTTP {status}; a operação foi interrompida sem contornar proteções."
        ));
    }
    response
        .json::<Value>()
        .await
        .map_err(|_| "O GitHub retornou uma resposta inválida.".into())
}

fn api_url(repository: &GitHubRepository, path: &str) -> Result<reqwest::Url, String> {
    reqwest::Url::parse(&format!(
        "https://api.github.com/repos/{}/{}{}",
        repository.owner, repository.name, path
    ))
    .map_err(|_| "Não foi possível preparar o endpoint público do repositório GitHub.".into())
}

async fn find_pull_request(
    client: &reqwest::Client,
    token: &str,
    repository: &GitHubRepository,
    branch: &str,
) -> Result<Option<PullRequest>, String> {
    let mut url = api_url(repository, "/pulls")?;
    url.query_pairs_mut()
        .append_pair("state", "open")
        .append_pair("base", "main")
        .append_pair("head", &format!("{}:{branch}", repository.owner))
        .append_pair("per_page", "100");
    let value = github_json(client, reqwest::Method::GET, url, token, None).await?;
    let rows = value
        .as_array()
        .ok_or("A lista de Pull Requests retornada pelo GitHub é inválida.")?;
    if rows.len() == 100 {
        return Err(
            "A consulta de PRs atingiu o limite de paginação; revisão manual necessária.".into(),
        );
    }
    let matches: Vec<&Value> = rows
        .iter()
        .filter(|row| {
            row.pointer("/head/ref").and_then(Value::as_str) == Some(branch)
                && row.pointer("/base/ref").and_then(Value::as_str) == Some("main")
                && row["state"].as_str() == Some("open")
        })
        .collect();
    if matches.len() > 1 {
        return Err(
            "Há mais de um Pull Request aberto correspondente; revisão manual necessária.".into(),
        );
    }
    let Some(pr) = matches.first() else {
        return Ok(None);
    };
    let number = pr["number"]
        .as_u64()
        .ok_or("O GitHub retornou um número de PR inválido.")?;
    let head_sha = pr
        .pointer("/head/sha")
        .and_then(Value::as_str)
        .filter(|sha| {
            (sha.len() == 40 || sha.len() == 64) && sha.bytes().all(|byte| byte.is_ascii_hexdigit())
        })
        .ok_or("O PR não contém um commit HEAD válido.")?;
    let expected_url = format!(
        "https://github.com/{}/{}/pull/{number}",
        repository.owner, repository.name
    );
    if !pr["html_url"]
        .as_str()
        .is_some_and(|value| value.eq_ignore_ascii_case(&expected_url))
    {
        return Err("O GitHub retornou um link de PR inesperado.".into());
    }
    Ok(Some(PullRequest {
        public: FinishStagePullRequest {
            number,
            url: pr["html_url"].as_str().unwrap_or_default().to_string(),
            head_branch: branch.to_string(),
            base_branch: "main".into(),
            head_sha: head_sha.into(),
        },
    }))
}

fn inspect_plan(
    directory: PathBuf,
    plan_id: String,
    repository: GitHubRepository,
    pr: Option<PullRequest>,
    auth_available: bool,
) -> Result<StoredPlan, String> {
    let branch = git_text(&directory, &["branch", "--show-current"])?;
    let head = git_text(&directory, &["rev-parse", "HEAD"])?;
    let paths = changed_paths(&directory)?;
    let mut files = BTreeMap::new();
    let mut public_files = Vec::new();
    for path in paths {
        let (included, reason, diff_hash) = review_file(&directory, &path)?;
        let file = FinishStageFile {
            path: path.clone(),
            status: file_status(&directory, &path)?,
            included_by_default: included,
            reason,
        };
        public_files.push(file.clone());
        files.insert(
            path,
            PlannedFile {
                public: file,
                diff_hash,
            },
        );
    }
    public_files.sort_by(|left, right| left.path.to_lowercase().cmp(&right.path.to_lowercase()));
    let public_pr = pr.as_ref().map(|item| item.public.clone());
    let mut blockers = Vec::new();
    if branch.eq_ignore_ascii_case("main") {
        blockers
            .push("A worktree ativa está na main; finalizar etapa é proibido nessa branch.".into());
    }
    if branch.is_empty() {
        blockers.push("A worktree está em HEAD destacado ou sem branch de desenvolvimento.".into());
    }
    if !auth_available {
        blockers.push(
            "Autenticação GitHub indisponível; configure gh auth login ou GH_TOKEN/GITHUB_TOKEN."
                .into(),
        );
    }
    if pr.is_none() {
        blockers.push(
            "Não foi encontrado um Pull Request aberto da branch atual com destino à main.".into(),
        );
    }
    match verify_push_remote(&directory, &repository) {
        Ok(()) => {}
        Err(_) => blockers
            .push("A URL de push de origin não corresponde ao repositório GitHub revisado.".into()),
    }
    match hooks_present(&directory) {
        Ok(true) => blockers.push("Há hooks Git ativos; revise-os manualmente antes de habilitar a finalização automática.".into()),
        Err(_) => blockers.push("Não foi possível verificar os hooks Git; a finalização automática fica bloqueada.".into()),
        Ok(false) => {},
    }
    match external_filters_present(&directory) {
        Ok(true) => blockers.push("Filtros, transporte SSH ou helper de credenciais Git personalizados estão configurados; revise-os manualmente antes de finalizar.".into()),
        Err(_) => blockers.push("Não foi possível verificar filtros Git externos; a finalização automática fica bloqueada.".into()),
        Ok(false) => {},
    }
    if public_files.iter().all(|file| !file.included_by_default) {
        blockers.push(
            "Não há arquivos elegíveis para incluir no commit após as exclusões de segurança."
                .into(),
        );
    }
    let included: Vec<FinishStageFile> = public_files
        .iter()
        .filter(|file| file.included_by_default)
        .cloned()
        .collect();
    let public = FinishStagePlan {
        plan_id,
        branch: branch.clone(),
        repository: repository.slug(),
        pull_request: public_pr.clone(),
        proposed_message: conventional_message(&included),
        files: public_files,
        blockers,
        authentication_available: auth_available,
    };
    let pr = pr.map(|item| item.public);
    Ok(StoredPlan {
        directory,
        repository,
        branch,
        head,
        pr,
        files,
        public,
    })
}

#[tauri::command]
pub(super) async fn project_finish_stage_plan(
    directory: String,
    service: State<'_, ProjectFinishStageService>,
) -> Result<FinishStagePlan, String> {
    let directory = PathBuf::from(super::project_catalog_directory(Some(directory))?)
        .canonicalize()
        .map_err(|_| "O diretório ativo do projeto não pôde ser normalizado.".to_string())?;
    let remote = git_text(&directory, &["remote", "get-url", "origin"])?;
    let repository = github_repository(&remote)?;
    let token = github_token();
    let pr = if let Some(token) = token.as_deref() {
        let client = api_client()?;
        find_pull_request(
            &client,
            token,
            &repository,
            &git_text(&directory, &["branch", "--show-current"])?,
        )
        .await?
    } else {
        None
    };
    let plan_id = format!(
        "finish-{}-{}",
        std::process::id(),
        PLAN_COUNTER.fetch_add(1, Ordering::Relaxed)
    );
    let stored = inspect_plan(directory, plan_id.clone(), repository, pr, token.is_some())?;
    let public = stored.public.clone();
    let mut plans = service
        .plans
        .lock()
        .map_err(|_| "O armazenamento temporário do plano está indisponível.".to_string())?;
    if plans.len() >= 16 {
        if let Some(key) = plans.keys().next().cloned() {
            plans.remove(&key);
        }
    }
    plans.insert(plan_id, stored);
    Ok(public)
}

fn emit_progress(app: &AppHandle, progress: FinishStageProgress) {
    let _ = app.emit("project-finish-stage-progress", progress);
}

fn progress(
    run_id: &str,
    stage: &str,
    state: &str,
    detail: impl Into<String>,
    completed: usize,
) -> FinishStageProgress {
    FinishStageProgress {
        run_id: run_id.into(),
        stage: stage.into(),
        state: state.into(),
        detail: detail.into(),
        completed,
        total: 6,
    }
}

fn validate_commit_message(message: &str) -> Result<(), String> {
    let message = message.trim();
    let conventional = message
        .split_once(": ")
        .is_some_and(|(header, description)| {
            let header = header.strip_suffix('!').unwrap_or(header);
            let (kind, scope) = if let Some((kind, scoped)) = header.split_once('(') {
                let scope = scoped.strip_suffix(')');
                (
                    kind,
                    scope.filter(|scope| !scope.is_empty() && !scope.contains(['(', ')'])),
                )
            } else {
                (header, Some(""))
            };
            [
                "feat", "fix", "docs", "style", "refactor", "perf", "test", "build", "ci", "chore",
                "revert",
            ]
            .contains(&kind)
                && scope.is_some()
                && !description.trim().is_empty()
        });
    if message.len() < 8
        || message.len() > 120
        || message.contains('\n')
        || message.chars().any(char::is_control)
        || !conventional
    {
        return Err("A mensagem precisa seguir Conventional Commits, ter uma linha e no máximo 120 caracteres.".into());
    }
    Ok(())
}

fn current_diff_hash(directory: &Path, path: &str) -> Result<String, String> {
    let pathspec = literal_pathspec(path);
    let output = git_output(
        directory,
        &["diff", "--binary", "--no-ext-diff", "HEAD", "--", &pathspec],
    )?;
    if !output.status.success() || output.stdout.len() > MAX_DIFF_BYTES {
        return Err("O estado de uma alteração mudou desde a revisão.".into());
    }
    let mut reviewed_bytes = output.stdout;
    let path_on_disk = directory.join(path);
    if !has_symlink_component(directory, path)
        && path_on_disk
            .canonicalize()
            .is_ok_and(|canonical| canonical.starts_with(directory))
        && path_on_disk.is_file()
    {
        let content = std::fs::read(path_on_disk)
            .map_err(|_| "Não foi possível revalidar um arquivo selecionado.".to_string())?;
        reviewed_bytes.extend_from_slice(&content);
    }
    Ok(hash_bytes(&reviewed_bytes))
}

fn hooks_present(directory: &Path) -> Result<bool, String> {
    let hooks = git_text(directory, &["rev-parse", "--git-path", "hooks"])?;
    let hooks = if Path::new(&hooks).is_absolute() {
        PathBuf::from(hooks)
    } else {
        directory.join(hooks)
    };
    let configured = git_output(directory, &["config", "--path", "--get", "core.hooksPath"])?;
    if configured.status.success()
        && !String::from_utf8_lossy(&configured.stdout)
            .trim()
            .is_empty()
    {
        return Ok(true);
    }
    let directories = vec![hooks];
    let active = [
        "pre-commit",
        "prepare-commit-msg",
        "commit-msg",
        "post-commit",
        "pre-push",
        "post-index-change",
        "reference-transaction",
    ];
    for root in directories {
        for name in active {
            for extension in ["", ".exe", ".bat", ".cmd", ".ps1", ".sh"] {
                let path = root.join(format!("{name}{extension}"));
                if std::fs::symlink_metadata(&path).is_ok() {
                    return Ok(true);
                }
            }
        }
    }
    Ok(false)
}

fn external_filters_present(directory: &Path) -> Result<bool, String> {
    let filters = git_output(
        directory,
        &["config", "--get-regexp", r"^filter\..*\.(clean|process)$"],
    )?;
    let ssh = git_output(directory, &["config", "--get", "core.sshCommand"])?;
    let helpers = git_output(
        directory,
        &["config", "--get-regexp", r"^credential\..*helper$"],
    )?;
    let known_helpers = [
        "manager",
        "manager-core",
        "wincred",
        "wincredman",
        "store",
        "cache",
        "!gh auth git-credential",
    ];
    let custom_helper = helpers.status.success()
        && String::from_utf8_lossy(&helpers.stdout)
            .lines()
            .any(|line| {
                line.split_once(' ').is_some_and(|(_, value)| {
                    let value = value.trim().to_ascii_lowercase();
                    !value.is_empty() && !known_helpers.contains(&value.as_str())
                })
            });
    let environment_transport = [
        "GIT_SSH",
        "GIT_SSH_COMMAND",
        "GIT_ASKPASS",
        "SSH_ASKPASS",
        "GIT_PROXY_COMMAND",
    ]
    .iter()
    .any(|name| std::env::var_os(name).is_some());
    Ok(environment_transport
        || custom_helper
        || (filters.status.success() && !filters.stdout.is_empty())
        || (ssh.status.success() && !ssh.stdout.is_empty()))
}

fn make_isolated_index(directory: &Path, paths: &[String], message: &str) -> Result<(), String> {
    let temp = std::env::temp_dir().join(format!(
        "normandy-finish-stage-{}-{}.index",
        std::process::id(),
        PLAN_COUNTER.fetch_add(1, Ordering::Relaxed)
    ));
    let created = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp)
        .map_err(|_| "Não foi possível criar um índice Git temporário seguro.".to_string())?;
    drop(created);
    std::fs::remove_file(&temp)
        .map_err(|_| "Não foi possível preparar o índice Git temporário.".to_string())?;
    let result = (|| {
        let index = temp.to_string_lossy().to_string();
        let pathspecs: Vec<String> = paths.iter().map(|path| literal_pathspec(path)).collect();
        let mut read_tree = git_command(directory);
        read_tree
            .args(["read-tree", "HEAD"])
            .env("GIT_INDEX_FILE", &index);
        if !read_tree
            .output()
            .map_err(|_| "Não foi possível preparar o índice temporário.".to_string())?
            .status
            .success()
        {
            return Err("Não foi possível preparar o índice temporário a partir do HEAD.".into());
        }
        let mut add = git_command(directory);
        add.args(["add", "--"])
            .args(pathspecs)
            .env("GIT_INDEX_FILE", &index);
        if !add
            .output()
            .map_err(|_| "Não foi possível incluir os arquivos revisados.".to_string())?
            .status
            .success()
        {
            return Err("O Git não conseguiu preparar somente os arquivos confirmados.".into());
        }
        let mut commit = git_command(directory);
        commit
            .args(["commit", "-m", message])
            .env("GIT_INDEX_FILE", &index);
        let output = commit
            .output()
            .map_err(|_| "Não foi possível iniciar o commit local.".to_string())?;
        if !output.status.success() {
            return Err("O commit local falhou; push, checks e merge não foram executados.".into());
        }
        Ok(())
    })();
    let _ = std::fs::remove_file(temp);
    result
}

async fn ensure_approved_and_checks(
    client: &reqwest::Client,
    token: &str,
    repository: &GitHubRepository,
    pr: &FinishStagePullRequest,
    head_sha: &str,
    app: &AppHandle,
    run_id: &str,
) -> Result<(), String> {
    let deadline = tokio::time::Instant::now() + CHECK_TIMEOUT;
    let completed = 4usize;
    loop {
        let pr_path = format!("/pulls/{}", pr.number);
        let current = github_json(
            client,
            reqwest::Method::GET,
            api_url(repository, &pr_path)?,
            token,
            None,
        )
        .await?;
        if current["state"].as_str() != Some("open")
            || current.pointer("/base/ref").and_then(Value::as_str) != Some("main")
            || current.pointer("/head/ref").and_then(Value::as_str) != Some(pr.head_branch.as_str())
            || current.pointer("/head/sha").and_then(Value::as_str) != Some(head_sha)
        {
            return Err("O PR mudou, foi fechado ou não tem mais destino main; checks e merge foram interrompidos.".into());
        }
        let mergeable = current["mergeable"].as_bool();
        let mergeable_state = current["mergeable_state"].as_str().unwrap_or("unknown");
        if mergeable == Some(false) || mergeable_state == "dirty" {
            return Err(
                "O PR tem conflitos de merge; nenhuma tentativa de resolução automática foi feita."
                    .into(),
            );
        }
        let reviews = github_json(
            client,
            reqwest::Method::GET,
            api_url(
                repository,
                &format!("/pulls/{}/reviews?per_page=100", pr.number),
            )?,
            token,
            None,
        )
        .await?;
        let reviews = reviews
            .as_array()
            .ok_or("A lista de aprovações do PR é inválida.")?;
        if reviews.len() == 100 {
            return Err("A consulta de aprovações atingiu o limite de paginação; revisão manual necessária.".into());
        }
        let mut latest_by_user: HashMap<String, (&str, &str, &str)> = HashMap::new();
        for review in reviews {
            if let (Some(user), Some(state), Some(sha), Some(submitted)) = (
                review.pointer("/user/login").and_then(Value::as_str),
                review["state"].as_str(),
                review["commit_id"].as_str(),
                review["submitted_at"].as_str(),
            ) {
                if latest_by_user
                    .get(user)
                    .is_none_or(|(_, _, previous)| submitted >= *previous)
                {
                    latest_by_user.insert(user.to_string(), (state, sha, submitted));
                }
            }
        }
        let approved = latest_by_user
            .values()
            .any(|(state, sha, _)| *state == "APPROVED" && *sha == head_sha);
        let changes_requested = latest_by_user
            .values()
            .any(|(state, sha, _)| *state == "CHANGES_REQUESTED" && *sha == head_sha);
        if changes_requested {
            return Err(
                "Há uma revisão solicitando alterações no HEAD enviado; o merge foi cancelado."
                    .into(),
            );
        }
        let checks = github_json(
            client,
            reqwest::Method::GET,
            api_url(
                repository,
                &format!("/commits/{head_sha}/check-runs?per_page=100"),
            )?,
            token,
            None,
        )
        .await?;
        let check_runs = checks["check_runs"]
            .as_array()
            .ok_or("A lista de checks do GitHub é inválida.")?;
        if checks["total_count"]
            .as_u64()
            .is_some_and(|count| count > check_runs.len() as u64)
        {
            return Err(
                "A consulta de checks atingiu o limite de paginação; revisão manual necessária."
                    .into(),
            );
        }
        let status = github_json(
            client,
            reqwest::Method::GET,
            api_url(repository, &format!("/commits/{head_sha}/status"))?,
            token,
            None,
        )
        .await?;
        let status_state = status["state"].as_str().unwrap_or("pending");
        let all_checks_done = check_runs
            .iter()
            .all(|check| check["status"].as_str() == Some("completed"));
        let checks_passed = check_runs.iter().all(|check| {
            matches!(
                check["conclusion"].as_str(),
                Some("success" | "neutral" | "skipped")
            )
        });
        if mergeable == Some(true)
            && approved
            && all_checks_done
            && checks_passed
            && status_state == "success"
        {
            emit_progress(
                app,
                progress(
                    run_id,
                    "checks",
                    "completed",
                    "PR aprovado e todos os checks reportados concluíram sem falhas.",
                    5,
                ),
            );
            return Ok(());
        }
        if check_runs.iter().any(|check| {
            check["status"].as_str() == Some("completed")
                && !matches!(
                    check["conclusion"].as_str(),
                    Some("success" | "neutral" | "skipped")
                )
        }) || status_state == "failure"
            || status_state == "error"
        {
            return Err("Um check do PR falhou; o merge foi cancelado.".into());
        }
        if tokio::time::Instant::now() >= deadline {
            return Err("Tempo limite aguardando aprovação, checks obrigatórios ou estado de merge limpo; o PR permanece sem merge.".into());
        }
        emit_progress(
            app,
            progress(
                run_id,
                "checks",
                "running",
                format!(
                    "Aguardando aprovação e checks ({}/{})…",
                    check_runs
                        .iter()
                        .filter(|check| check["status"].as_str() == Some("completed"))
                        .count(),
                    check_runs.len()
                ),
                completed,
            ),
        );
        tokio::time::sleep(CHECK_INTERVAL).await;
    }
}

async fn wait_for_pull_request_head(
    client: &reqwest::Client,
    token: &str,
    repository: &GitHubRepository,
    pr: &FinishStagePullRequest,
    head_sha: &str,
    app: &AppHandle,
    run_id: &str,
) -> Result<(), String> {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(120);
    loop {
        let current = github_json(
            client,
            reqwest::Method::GET,
            api_url(repository, &format!("/pulls/{}", pr.number))?,
            token,
            None,
        )
        .await?;
        if current["state"].as_str() != Some("open")
            || current.pointer("/base/ref").and_then(Value::as_str) != Some("main")
            || current.pointer("/head/ref").and_then(Value::as_str) != Some(pr.head_branch.as_str())
        {
            return Err("O PR foi fechado ou deixou de apontar para main após o push; checks e merge foram interrompidos.".into());
        }
        if current.pointer("/head/sha").and_then(Value::as_str) == Some(head_sha) {
            return Ok(());
        }
        if tokio::time::Instant::now() >= deadline {
            return Err("O GitHub não atualizou o HEAD do PR após o push; checks e merge não foram executados.".into());
        }
        emit_progress(
            app,
            progress(
                run_id,
                "pr",
                "running",
                "Aguardando o PR remoto refletir o commit enviado…",
                3,
            ),
        );
        tokio::time::sleep(CHECK_INTERVAL).await;
    }
}

type FlowFuture<'a> =
    std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), String>> + Send + 'a>>;

trait FinishStageOperations: Send {
    fn review(&mut self) -> FlowFuture<'_>;
    fn commit(&mut self) -> FlowFuture<'_>;
    fn push(&mut self) -> FlowFuture<'_>;
    fn update_pr(&mut self) -> FlowFuture<'_>;
    fn checks(&mut self) -> FlowFuture<'_>;
    fn merge(&mut self) -> FlowFuture<'_>;
    fn failed(&mut self, stage: &str, detail: &str);
}

async fn run_finish_stage_flow(operations: &mut dyn FinishStageOperations) -> Result<(), String> {
    if let Err(error) = operations.review().await {
        operations.failed("review", &error);
        return Err(error);
    }
    if let Err(error) = operations.commit().await {
        operations.failed("commit", &error);
        return Err(error);
    }
    if let Err(error) = operations.push().await {
        operations.failed("push", &error);
        return Err(error);
    }
    if let Err(error) = operations.update_pr().await {
        operations.failed("pr", &error);
        return Err(error);
    }
    if let Err(error) = operations.checks().await {
        operations.failed("checks", &error);
        return Err(error);
    }
    if let Err(error) = operations.merge().await {
        operations.failed("merge", &error);
        return Err(error);
    }
    Ok(())
}

struct RealFinishStageOperations {
    stored: StoredPlan,
    token: String,
    client: reqwest::Client,
    app: AppHandle,
    run_id: String,
    message: String,
    selected_files: Vec<String>,
    branch: String,
    committed_head: Option<String>,
    pull_request: Option<FinishStagePullRequest>,
}

impl FinishStageOperations for RealFinishStageOperations {
    fn review(&mut self) -> FlowFuture<'_> {
        Box::pin(async move {
            if !self.stored.public.blockers.is_empty() {
                return Err("O plano contém bloqueios e não pode ser executado.".into());
            }
            self.branch = git_text(&self.stored.directory, &["branch", "--show-current"])?;
            let head = git_text(&self.stored.directory, &["rev-parse", "HEAD"])?;
            if self.branch != self.stored.branch || head != self.stored.head {
                return Err(
                    "A branch ou o HEAD mudou desde a confirmação; nenhum commit foi criado."
                        .into(),
                );
            }
            let ref_check = git_output(
                &self.stored.directory,
                &["check-ref-format", "--branch", &self.branch],
            )?;
            if !ref_check.status.success() || self.branch.eq_ignore_ascii_case("main") {
                return Err("A branch não é uma branch de desenvolvimento válida; nenhum commit foi criado.".into());
            }
            verify_push_remote(&self.stored.directory, &self.stored.repository)?;
            if hooks_present(&self.stored.directory)? {
                return Err("Há hooks Git ativos no projeto. Para evitar efeitos externos não revisados, a finalização automática foi bloqueada; revise os hooks manualmente.".into());
            }
            if external_filters_present(&self.stored.directory)? {
                return Err("Há filtros, transporte SSH ou helper de credenciais Git personalizados; nenhum commit ou push foi iniciado.".into());
            }
            let expected_pr = self
                .stored
                .pr
                .as_ref()
                .ok_or("O plano não contém um PR validado; nenhum commit foi criado.")?;
            let pr = find_pull_request(
                &self.client,
                &self.token,
                &self.stored.repository,
                &self.branch,
            )
            .await?
            .ok_or("O PR não está mais aberto para main; nenhum commit foi criado.")?;
            if pr.public.number != expected_pr.number {
                return Err(
                    "O PR correspondente mudou desde a confirmação; nenhum commit foi criado."
                        .into(),
                );
            }
            for path in &self.selected_files {
                let file = self
                    .stored
                    .files
                    .get(path)
                    .ok_or("A seleção contém arquivo não revisado pelo plano.")?;
                if !file.public.included_by_default {
                    return Err(
                        "A seleção inclui arquivo bloqueado pela revisão de segurança.".into(),
                    );
                }
                if current_diff_hash(&self.stored.directory, path)? != file.diff_hash {
                    return Err(
                        "Uma alteração mudou desde a confirmação; nenhum commit foi criado.".into(),
                    );
                }
            }
            emit_progress(
                &self.app,
                progress(
                    &self.run_id,
                    "review",
                    "completed",
                    "Branch, PR, arquivos e conteúdo foram revalidados.",
                    1,
                ),
            );
            Ok(())
        })
    }

    fn commit(&mut self) -> FlowFuture<'_> {
        Box::pin(async move {
            emit_progress(
                &self.app,
                progress(
                    &self.run_id,
                    "commit",
                    "running",
                    format!(
                        "Criando commit local com {} arquivo(s)…",
                        self.selected_files.len()
                    ),
                    1,
                ),
            );
            make_isolated_index(&self.stored.directory, &self.selected_files, &self.message)?;
            emit_progress(
                &self.app,
                progress(
                    &self.run_id,
                    "commit",
                    "completed",
                    "Commit local criado; o índice Git original foi preservado.",
                    2,
                ),
            );
            self.committed_head = Some(git_text(&self.stored.directory, &["rev-parse", "HEAD"])?);
            Ok(())
        })
    }

    fn push(&mut self) -> FlowFuture<'_> {
        Box::pin(async move {
            emit_progress(
                &self.app,
                progress(
                    &self.run_id,
                    "push",
                    "running",
                    format!("Enviando {} ao origin sem force push…", self.branch),
                    2,
                ),
            );
            let refspec = format!("refs/heads/{}:refs/heads/{}", self.branch, self.branch);
            let pushed = git_output(
                &self.stored.directory,
                &[
                    "-c",
                    "push.autoSetupRemote=false",
                    "push",
                    "origin",
                    &refspec,
                ],
            )?;
            if !pushed.status.success() {
                return Err(
                    "Push falhou; commit local criado. PR, checks e merge não foram executados."
                        .into(),
                );
            }
            emit_progress(
                &self.app,
                progress(
                    &self.run_id,
                    "push",
                    "completed",
                    "Push concluído sem force push.",
                    3,
                ),
            );
            Ok(())
        })
    }

    fn update_pr(&mut self) -> FlowFuture<'_> {
        Box::pin(async move {
            let pr = self
                .stored
                .pr
                .as_ref()
                .ok_or("O plano não contém um PR validado.")?;
            let head = self
                .committed_head
                .as_deref()
                .ok_or("O commit local não foi confirmado; PR não atualizado.")?;
            emit_progress(
                &self.app,
                progress(
                    &self.run_id,
                    "pr",
                    "running",
                    format!("Atualizando estado do PR #{}…", pr.number),
                    3,
                ),
            );
            wait_for_pull_request_head(
                &self.client,
                &self.token,
                &self.stored.repository,
                pr,
                head,
                &self.app,
                &self.run_id,
            )
            .await?;
            emit_progress(
                &self.app,
                progress(
                    &self.run_id,
                    "pr",
                    "completed",
                    format!("PR #{} atualizado com o commit enviado.", pr.number),
                    4,
                ),
            );
            self.pull_request = Some(pr.clone());
            Ok(())
        })
    }

    fn checks(&mut self) -> FlowFuture<'_> {
        Box::pin(async move {
            let pr = self
                .pull_request
                .as_ref()
                .ok_or("O estado do PR não foi atualizado; checks não executados.")?;
            let head = self
                .committed_head
                .as_deref()
                .ok_or("O commit local não foi confirmado; checks não executados.")?;
            emit_progress(
                &self.app,
                progress(
                    &self.run_id,
                    "checks",
                    "running",
                    "Aguardando aprovação e checks obrigatórios…",
                    4,
                ),
            );
            ensure_approved_and_checks(
                &self.client,
                &self.token,
                &self.stored.repository,
                pr,
                head,
                &self.app,
                &self.run_id,
            )
            .await
        })
    }

    fn merge(&mut self) -> FlowFuture<'_> {
        Box::pin(async move {
            let pr = self
                .pull_request
                .as_ref()
                .ok_or("O estado do PR não foi atualizado; merge não executado.")?;
            let head = self
                .committed_head
                .as_deref()
                .ok_or("O commit local não foi confirmado; merge não executado.")?;
            emit_progress(
                &self.app,
                progress(
                    &self.run_id,
                    "merge",
                    "running",
                    "Checks aprovados; solicitando merge sem contornar regras do GitHub…",
                    5,
                ),
            );
            let merge_body = serde_json::json!({ "sha": head, "merge_method": "merge" });
            let merged = github_json(
                &self.client,
                reqwest::Method::PUT,
                api_url(
                    &self.stored.repository,
                    &format!("/pulls/{}/merge", pr.number),
                )?,
                &self.token,
                Some(merge_body),
            )
            .await?;
            if merged["merged"].as_bool() != Some(true) {
                return Err(
                    "O GitHub não confirmou o merge; nenhuma tentativa alternativa foi executada."
                        .into(),
                );
            }
            emit_progress(
                &self.app,
                progress(
                    &self.run_id,
                    "merge",
                    "completed",
                    format!("PR #{} mesclado em main.", pr.number),
                    6,
                ),
            );
            Ok(())
        })
    }

    fn failed(&mut self, stage: &str, detail: &str) {
        let completed = match stage {
            "review" => 0,
            "commit" => 1,
            "push" => 2,
            "pr" => 3,
            "checks" => 4,
            _ => 5,
        };
        emit_progress(
            &self.app,
            progress(&self.run_id, stage, "failed", detail.to_string(), completed),
        );
    }
}

#[tauri::command]
pub(super) async fn project_finish_stage_run(
    plan_id: String,
    message: String,
    selected_files: Vec<String>,
    acknowledge_remote_workflows: bool,
    service: State<'_, ProjectFinishStageService>,
    app: AppHandle,
) -> Result<(), String> {
    if !acknowledge_remote_workflows {
        return Err("Confirme a revisão das automações externas antes de iniciar.".into());
    }
    validate_commit_message(&message)?;
    if selected_files.is_empty() || selected_files.len() > MAX_FILES {
        return Err("Selecione ao menos um arquivo elegível para o commit.".into());
    }
    if !service.begin() {
        return Err("Já existe uma finalização de etapa em andamento.".into());
    }
    let stored = match service
        .plans
        .lock()
        .ok()
        .and_then(|mut plans| plans.remove(&plan_id))
    {
        Some(stored) => stored,
        None => {
            service.finish();
            return Err(
                "O plano expirou; atualize o Ambiente do Projeto e revise novamente.".into(),
            );
        }
    };
    let run_id = plan_id;
    let result: Result<(), String> = async {
        if !stored.public.blockers.is_empty() {
            return Err("O plano contém bloqueios e não pode ser executado.".into());
        }
        let token =
            github_token().ok_or("Autenticação GitHub indisponível; nenhum commit foi criado.")?;
        let client = api_client()?;
        let mut operations = RealFinishStageOperations {
            stored,
            token,
            client,
            app: app.clone(),
            run_id: run_id.clone(),
            message: message.trim().to_string(),
            selected_files,
            branch: String::new(),
            committed_head: None,
            pull_request: None,
        };
        run_finish_stage_flow(&mut operations).await
    }
    .await;
    service.finish();
    result
}

#[cfg(test)]
mod tests {
    use super::{
        conventional_message, github_repository, literal_pathspec, run_finish_stage_flow,
        safe_relative_path, validate_commit_message, FinishStageFile, FinishStageOperations,
        FlowFuture, ProjectFinishStageService,
    };

    #[test]
    fn github_remote_parser_accepts_https_and_ssh_without_exposing_credentials() {
        assert_eq!(
            github_repository("https://github.com/owner/repo.git")
                .unwrap()
                .slug(),
            "owner/repo"
        );
        assert_eq!(
            github_repository("git@github.com:owner/repo.git")
                .unwrap()
                .slug(),
            "owner/repo"
        );
        assert_eq!(
            github_repository("ssh://git@github.com/owner/repo.git")
                .unwrap()
                .slug(),
            "owner/repo"
        );
        assert!(github_repository("https://user:secret@github.com/owner/repo.git").is_err());
        assert!(github_repository("http://github.com/owner/repo.git").is_err());
        assert!(github_repository("https://example.com/owner/repo.git").is_err());
    }

    #[test]
    fn file_scope_rejects_parent_absolute_and_control_paths() {
        assert!(safe_relative_path("src/main.rs"));
        assert!(!safe_relative_path("../other-project/file.rs"));
        assert!(!safe_relative_path("C:\\other-project\\file.rs"));
        assert!(!safe_relative_path("line\nfeed"));
        assert_eq!(
            literal_pathspec(":(top)outside.txt"),
            ":(literal):(top)outside.txt"
        );
    }

    #[test]
    fn conventional_message_uses_category_from_reviewed_files() {
        let markdown = FinishStageFile {
            path: "README.md".into(),
            status: "alterado".into(),
            included_by_default: true,
            reason: None,
        };
        assert_eq!(conventional_message(&[markdown]), "docs: concluir etapa");
        let code = FinishStageFile {
            path: "src/main.rs".into(),
            status: "alterado".into(),
            included_by_default: true,
            reason: None,
        };
        assert_eq!(conventional_message(&[code]), "chore: concluir etapa");
    }

    #[test]
    fn commit_message_must_be_one_line_conventional_commit() {
        assert!(validate_commit_message("feat(ui): concluir etapa").is_ok());
        assert!(validate_commit_message("feat(ui)!: quebrar compatibilidade").is_ok());
        assert!(validate_commit_message("mensagem livre").is_err());
        assert!(validate_commit_message("feat(foo) lixo): mensagem").is_err());
        assert!(validate_commit_message("feat: primeira linha\nsegunda linha").is_err());
    }

    #[test]
    fn known_sensitive_paths_are_not_eligible_for_automatic_commit() {
        assert!(crate::task_changes::sensitive_path(".env.local"));
        assert!(crate::task_changes::sensitive_path(
            "certificates/private.key"
        ));
        assert!(!crate::task_changes::sensitive_path(
            "src/settings-panel.tsx"
        ));
    }

    struct SimulatedOperations {
        fail_at: Option<&'static str>,
        reached: Vec<&'static str>,
    }
    impl SimulatedOperations {
        fn step(&mut self, name: &'static str) -> Result<(), String> {
            self.reached.push(name);
            if self.fail_at == Some(name) {
                Err(format!("simulated {name} failure"))
            } else {
                Ok(())
            }
        }
    }
    impl FinishStageOperations for SimulatedOperations {
        fn review(&mut self) -> FlowFuture<'_> {
            Box::pin(async move { self.step("review") })
        }
        fn commit(&mut self) -> FlowFuture<'_> {
            Box::pin(async move { self.step("commit") })
        }
        fn push(&mut self) -> FlowFuture<'_> {
            Box::pin(async move { self.step("push") })
        }
        fn update_pr(&mut self) -> FlowFuture<'_> {
            Box::pin(async move { self.step("pr") })
        }
        fn checks(&mut self) -> FlowFuture<'_> {
            Box::pin(async move { self.step("checks") })
        }
        fn merge(&mut self) -> FlowFuture<'_> {
            Box::pin(async move { self.step("merge") })
        }
        fn failed(&mut self, _stage: &str, _detail: &str) {}
    }

    #[tokio::test]
    async fn simulated_failures_stop_the_shared_pipeline_before_later_operations() {
        let ordered = ["review", "commit", "push", "pr", "checks", "merge"];
        for (index, fail_at) in ordered.iter().enumerate() {
            let mut simulation = SimulatedOperations {
                fail_at: Some(fail_at),
                reached: Vec::new(),
            };
            assert!(run_finish_stage_flow(&mut simulation).await.is_err());
            assert_eq!(simulation.reached, ordered[..=index]);
        }
        let mut success = SimulatedOperations {
            fail_at: None,
            reached: Vec::new(),
        };
        assert!(run_finish_stage_flow(&mut success).await.is_ok());
        assert_eq!(success.reached, ordered);
    }

    #[test]
    fn service_rejects_duplicate_runs_until_the_current_run_finishes() {
        let service = ProjectFinishStageService::default();
        assert!(service.begin());
        assert!(!service.begin());
        service.finish();
        assert!(service.begin());
        service.finish();
    }
}
