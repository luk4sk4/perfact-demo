import { memo } from 'react';
import type { Issue } from '../../../shared/types';
import { categoryLabel } from './lib';

export interface IssueActions {
  onApply: (issue: Issue, value: string) => void;
  onDismiss: (issue: Issue) => void;
  onAddWord: (issue: Issue) => void;
  onDisableRule: (issue: Issue) => void;
}

interface Props extends IssueActions {
  issue: Issue;
  /** El tramo del texto que señala la sugerencia. */
  original: string;
  expanded: boolean;
  /** Es la sugerencia abierta en el editor (se resalta en la lista sin desplegarla). */
  current?: boolean;
  /** En la tarjeta flotante se enseñan los atajos de teclado. */
  hints?: boolean;
  onSelect?: (issue: Issue) => void;
  onHover?: (id: string | null) => void;
}

/** Los espacios y saltos no se ven: los nombramos para que el cambio se entienda. */
function show(v: string) {
  if (v === '') return '(quitar)';
  if (/^\s+$/.test(v)) return v.includes('\n') ? '(salto de línea)' : v.length > 1 ? '(espacios)' : '(espacio)';
  return v.length > 48 ? v.slice(0, 46) + '…' : v;
}

export const IssueCard = memo(function IssueCard(props: Props) {
  const { issue, original, expanded, current, hints, onSelect, onHover, onApply, onDismiss, onAddWord, onDisableRule } = props;
  const first = issue.replacements[0];
  const cls = `card card-${issue.category}`;

  if (!expanded) {
    return (
      <button
        type="button"
        className={current ? `${cls} is-current` : cls}
        aria-current={current || undefined}
        onClick={() => onSelect?.(issue)}
        onMouseEnter={() => onHover?.(issue.id)}
        onMouseLeave={() => onHover?.(null)}
      >
        <span className="card-dot" aria-hidden="true" />
        <span className="card-summary">
          {first !== undefined ? (
            <>
              <s className="card-old">{show(original)}</s> <strong>{show(first)}</strong>
            </>
          ) : (
            <strong>{show(original)}</strong>
          )}
        </span>
        <span className="card-kind">
          {issue.title}
          {issue.source === 'ai' && ' · IA'}
          <span className="visually-hidden"> ({categoryLabel(issue.category)})</span>
        </span>
      </button>
    );
  }

  return (
    <div className={`${cls} is-expanded`}>
      <div className="card-head">
        <span className="card-dot" aria-hidden="true" />
        <span className="card-cat">
          {categoryLabel(issue.category)} · {issue.title}
        </span>
        {issue.source === 'ai' && (
          <span className="card-tag" title="Encontrada por la revisión a fondo con IA">
            IA
          </span>
        )}
      </div>
      {first !== undefined && (
        <p className="card-change">
          <s className="card-old">{show(original)}</s> <strong>{show(first)}</strong>
        </p>
      )}
      <p className="card-msg" lang={issue.source === 'ai' ? 'es' : issue.lang}>
        {issue.message}
      </p>
      {issue.replacements.length > 0 && (
        <div className="card-fixes">
          {issue.replacements.slice(0, 4).map((r, i) => (
            <button
              key={i}
              type="button"
              className={i === 0 ? 'fix fix-primary' : 'fix'}
              onClick={() => onApply(issue, r)}
              aria-label={`Cambiar «${original}» por «${show(r)}»`}
            >
              {i === 0 ? `Aceptar${issue.replacements.length > 1 ? ` «${show(r)}»` : ''}` : show(r)}
            </button>
          ))}
        </div>
      )}
      <div className="card-actions">
        <button type="button" className="link" onClick={() => onDismiss(issue)}>
          Ignorar
        </button>
        {issue.issueType === 'misspelling' && issue.source === 'lt' && !/\s/.test(original) && (
          <button type="button" className="link" onClick={() => onAddWord(issue)}>
            Añadir al diccionario
          </button>
        )}
        {issue.source === 'lt' && issue.issueType !== 'misspelling' && (
          <button type="button" className="link" onClick={() => onDisableRule(issue)} title="No volver a avisar de esta regla en ningún texto">
            Desactivar regla
          </button>
        )}
        {issue.url && (
          <a className="link" href={issue.url} target="_blank" rel="noreferrer">
            Saber más
          </a>
        )}
      </div>
      {hints && first !== undefined && (
        <p className="card-keys">
          <kbd>Ctrl</kbd>+<kbd>Intro</kbd> aceptar · <kbd>F8</kbd> siguiente · <kbd>Esc</kbd> cerrar
        </p>
      )}
    </div>
  );
});
