import { FileCode2, FilePlus2, FileMinus2, FilePenLine, FileSymlink, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { TaskConclusion, TaskFileChange } from '../types';
import { redactSensitiveText } from '../services/sensitive-text';

interface Props { conclusion: TaskConclusion; onClose: () => void }
type DiffLine = { kind: 'same' | 'added' | 'removed'; text: string; oldLine: number | null; newLine: number | null };

function linesOf(value: string | null): string[] { return value === null ? [] : value.split(/\r?\n/); }

function diffLines(before: string | null, after: string | null): DiffLine[] {
  const oldLines = linesOf(before); const newLines = linesOf(after);
  if ((oldLines.length + 1) * (newLines.length + 1) > 400_000) {
    return [...oldLines.map((text, index) => ({ kind: 'removed' as const, text, oldLine: index + 1, newLine: null })), ...newLines.map((text, index) => ({ kind: 'added' as const, text, oldLine: null, newLine: index + 1 }))];
  }
  const table = Array.from({ length: oldLines.length + 1 }, () => new Uint32Array(newLines.length + 1));
  for (let i = oldLines.length - 1; i >= 0; i--) for (let j = newLines.length - 1; j >= 0; j--) table[i]![j] = oldLines[i] === newLines[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
  const result: DiffLine[] = []; let i = 0; let j = 0;
  while (i < oldLines.length || j < newLines.length) {
    if (i < oldLines.length && j < newLines.length && oldLines[i] === newLines[j]) result.push({ kind: 'same', text: oldLines[i]!, oldLine: ++i, newLine: ++j });
    else if (j < newLines.length && (i === oldLines.length || table[i]![j + 1]! >= table[i + 1]![j]!)) result.push({ kind: 'added', text: newLines[j++]!, oldLine: null, newLine: j });
    else result.push({ kind: 'removed', text: oldLines[i++]!, oldLine: i, newLine: null });
  }
  return result;
}

function counts(change: TaskFileChange) {
  if (change.contentEncoding === 'base64') {
    return { added: change.after === null ? 0 : 1, removed: change.before === null ? 0 : 1 };
  }
  const diff = diffLines(change.before, change.after);
  return { added: diff.filter((line) => line.kind === 'added').length, removed: diff.filter((line) => line.kind === 'removed').length };
}

function isSensitivePath(path: string): boolean {
  const name = path.split(/[\\/]/).at(-1)?.toLowerCase() ?? '';
  return name.startsWith('.env') || /(^|\.)(pem|key|p12|pfx|cer|crt)$/.test(name)
    || /(credential|secret|password|token|auth|private[-_]?key)/i.test(name);
}

function FileKindIcon({ kind }: { kind: TaskFileChange['kind'] }) {
  if (kind === 'added') return <FilePlus2 size={14} />;
  if (kind === 'removed') return <FileMinus2 size={14} />;
  if (kind === 'renamed') return <FileSymlink size={14} />;
  return <FilePenLine size={14} />;
}

export function TaskChangesDialog({ conclusion, onClose }: Props) {
  const changes = (conclusion.changes ?? []).filter((change) => !isSensitivePath(change.path) && !(change.previousPath && isSensitivePath(change.previousPath)));
  const [selectedPath, setSelectedPath] = useState(changes[0]?.path ?? '');
  const selected = changes.find((change) => change.path === selectedPath) ?? changes[0];
  const diff = useMemo(() => selected && selected.contentEncoding !== 'base64' ? diffLines(selected.before, selected.after) : [], [selected]);
  const sorted = useMemo(() => [...changes].sort((a, b) => a.path.localeCompare(b.path)), [changes]);
  const emptyReason = conclusion.changesCapture?.reason ?? (conclusion.changesCapture?.status === 'noChanges'
    ? 'A captura dos snapshots inicial e final terminou, mas não encontrou diferenças elegíveis. Arquivos ignorados, binários, grandes ou filtrados por segurança não são incluídos.'
    : conclusion.changesCapture?.status === 'captured'
      ? 'O registro da captura foi carregado sem arquivos de diff.'
      : 'Não existe registro de captura associado a esta requisição. Ela pode ser anterior à captura local ou a captura/persistência pode ter falhado.');
  return <div className="task-changes-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="task-changes" role="dialog" aria-modal="true" aria-labelledby="task-changes-title">
      <header className="task-changes__header"><div><h2 id="task-changes-title">Alterações da tarefa</h2><span>{changes.length} {changes.length === 1 ? 'arquivo' : 'arquivos'}</span></div><button type="button" className="icon-button" onClick={onClose} aria-label="Fechar alterações"><X size={17} /></button></header>
      {!changes.length ? <div className="task-changes__empty" role="status">{emptyReason}</div> : <div className="task-changes__body">
        <nav className="task-changes__files" aria-label="Arquivos alterados"><h3>Arquivos</h3>{sorted.map((change) => { const count = counts(change); return <button type="button" key={change.path} aria-current={(selected?.path ?? selectedPath) === change.path ? 'true' : undefined} onClick={() => setSelectedPath(change.path)}>
          <FileKindIcon kind={change.kind} /><span className="task-changes__file-name"><strong>{change.path.split(/[\\/]/).at(-1)}</strong><small>{change.path}</small></span><span className="task-changes__counts"><i>+{count.added}</i><b>−{count.removed}</b></span>
        </button>; })}</nav>
        <article className="task-changes__diff">{selected && <><header><FileCode2 size={15} /><div><strong>{selected.path.split(/[\\/]/).at(-1)}</strong><small>{selected.kind === 'renamed' && selected.previousPath ? `${selected.previousPath} → ` : ''}{selected.path}</small></div><span>{selected.path.split('.').at(-1)?.toUpperCase() ?? 'ARQUIVO'}</span></header><div className="task-changes__code" role="list" aria-label={`Comparação de ${selected.path}`}>
          {diff.map((line, index) => <div role="listitem" className={`task-changes__line task-changes__line--${line.kind}`} key={`${index}-${line.kind}`}><span>{line.oldLine ?? ''}</span><span>{line.newLine ?? ''}</span><b>{line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ' '}</b><code>{redactSensitiveText(line.text) || ' '}</code></div>)}
          {!diff.length && <p className="task-changes__empty">{selected.contentEncoding === 'base64' ? 'Asset de imagem preservado byte a byte. Revise o resultado pela captura visual.' : 'Não há conteúdo textual para comparar.'}</p>}
        </div></>}</article>
      </div>}
    </section>
  </div>;
}
