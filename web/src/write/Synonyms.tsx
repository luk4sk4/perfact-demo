import { useEffect, useState } from 'react';
import type { Lang, SynonymsResponse } from '../../../shared/types';

// Sinónimos de la palabra seleccionada, como el panel de LanguageTool: salen del tesauro
// local (al instante, sin cuota) y un clic sustituye la palabra.

const cache = new Map<string, SynonymsResponse>();

function useSynonyms(word: string, lang: Lang) {
  const key = `${lang}|${word}`;
  const [data, setData] = useState<SynonymsResponse | null>(() => cache.get(key) ?? null);
  useEffect(() => {
    const hit = cache.get(key);
    if (hit) return setData(hit);
    setData(null);
    const ac = new AbortController();
    fetch('/api/synonyms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ word, lang }),
      signal: ac.signal,
    })
      .then((r) => (r.ok ? (r.json() as Promise<SynonymsResponse>) : null))
      .then((res) => {
        if (!res) return;
        cache.set(key, res);
        setData(res);
      })
      .catch(() => {});
    return () => ac.abort();
  }, [key, word, lang]);
  return data;
}

interface Props {
  word: string;
  lang: Lang;
  onPick: (synonym: string) => void;
  /** Botones de la IA para la selección (si está disponible). */
  children?: React.ReactNode;
}

export function Synonyms({ word, lang, onPick, children }: Props) {
  const data = useSynonyms(word, lang);
  const groups = data?.groups ?? [];
  return (
    <div className="synonyms" role="dialog" aria-label={`Sinónimos de ${word}`}>
      <p className="synonyms-head">
        Sinónimos de <b>{data?.lemma && data.lemma !== word.toLowerCase() ? data.lemma : word}</b>
      </p>
      {!data ? (
        <p className="synonyms-empty">Buscando…</p>
      ) : !data.available ? (
        <p className="synonyms-empty">Falta el tesauro: ejecuta npm run thesaurus.</p>
      ) : groups.length === 0 ? (
        <p className="synonyms-empty">No hay sinónimos para esta palabra.</p>
      ) : (
        <div className="synonyms-groups">
          {groups.map((g, i) => (
            <div key={i} className="synonyms-group">
              {g.pos && <small>{g.pos}</small>}
              {g.words.slice(0, 8).map((w) => (
                <button
                  key={w}
                  type="button"
                  className="synonym"
                  onMouseDown={(e) => e.preventDefault()} // no robar la selección al editor
                  onClick={() => onPick(w)}
                >
                  {w}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
      {children && <div className="synonyms-ai">{children}</div>}
      <p className="synonyms-source">Fuente: tesauro de LibreOffice ({lang === 'es' ? 'OpenThesaurus-ES' : 'WordNet'})</p>
    </div>
  );
}
