import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Dialog, Loading, Notice } from '../components/ui';
import { api } from '../lib/api';
import { cardRef } from './refs';
import { research, type PaperCard, type Ref } from './research';

const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Citar un paper de la biblioteca en el sitio del cursor. */
export function CitePicker({ open, onClose, lang, onPick }: { open: boolean; onClose: () => void; lang: string; onPick: (card: PaperCard, ref: Ref) => void }) {
  const [q, setQ] = useState('');
  const [error, setError] = useState<string | null>(null);
  const papers = useQuery({ queryKey: ['papers', 'library'], queryFn: () => api.papers(), enabled: open });
  const found = useMemo(() => {
    const words = plain(q).split(/\s+/).filter(Boolean);
    return (papers.data ?? []).filter((p) => {
      const hay = plain(`${p.title} ${p.authors.join(' ')} ${p.year ?? ''}`);
      return words.every((w) => hay.includes(w));
    });
  }, [papers.data, q]);

  async function pick(id: number) {
    setError(null);
    try {
      const [card] = await research.cards([id], lang);
      if (card) onPick(card, cardRef(card));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()} title="Citar un paper de tu biblioteca" description="La cita entra donde tienes el cursor y su referencia, en la lista.">
      <input
        className="field w-full"
        type="search"
        autoFocus
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Título, autor o año"
        aria-label="Buscar en tu biblioteca"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && found[0]) void pick(found[0].id);
        }}
      />
      {error && <Notice tone="error">{error}</Notice>}
      {papers.isPending ? (
        <Loading />
      ) : papers.isError ? (
        <Notice tone="error">{(papers.error as Error).message}</Notice>
      ) : !found.length ? (
        <p className="hint py-4">
          {papers.data.length ? 'Ningún paper de tu biblioteca coincide.' : 'Tu biblioteca está vacía.'}{' '}
          <Link className="link" to={`/buscar?q=${encodeURIComponent(q)}`}>
            Buscar papers nuevos
          </Link>
        </p>
      ) : (
        <ul className="rule-t mt-3 max-h-[50dvh] overflow-auto">
          {found.slice(0, 60).map((p) => (
            <li key={p.id} className="rule-b">
              <button className="w-full px-1 py-2.5 text-left hover:bg-wash" onClick={() => void pick(p.id)}>
                <span className="read block leading-snug">{p.title}</span>
                <span className="hint">{p.label}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
