import { useState } from 'react';
import { countWords } from '../../../shared/text';
import { Dialog } from '../components/ui';
import type { Version } from './docs';

const when = (at: number) => new Date(at).toLocaleString('es-ES', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function Versions({ open, onClose, versions, onRestore }: { open: boolean; onClose: () => void; versions: Version[]; onRestore: (v: Version) => void }) {
  const [at, setAt] = useState<number | null>(null);
  const shown = versions.find((v) => v.at === at) ?? versions[0];
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title="Versiones anteriores"
      description="PERFACT guarda una cada diez minutos mientras escribes, y antes de vaciar o recuperar un texto."
    >
      {!shown ? (
        <p className="hint">Todavía no hay ninguna: aparecerá la primera cuando escribas un par de frases.</p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-[13rem_minmax(0,1fr)]">
          <ul className="max-h-[22dvh] overflow-auto sm:max-h-[50dvh]">
            {versions.map((v) => (
              <li key={v.at}>
                <button
                  className={`w-full rounded-sm px-2.5 py-2 text-left text-[0.9rem] hover:bg-wash ${v === shown ? 'bg-wash font-semibold' : ''}`}
                  aria-current={v === shown ? 'true' : undefined}
                  onClick={() => setAt(v.at)}
                >
                  {when(v.at)}
                  <span className="hint block">{countWords(v.text).toLocaleString('es')} palabras</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="flex min-w-0 flex-col gap-3">
            <div className="read max-h-[42dvh] overflow-auto border border-rule bg-paper p-3 whitespace-pre-wrap" tabIndex={0} aria-label="Contenido de la versión">
              {shown.text}
            </div>
            <button className="btn btn-primary self-end" onClick={() => onRestore(shown)}>
              Recuperar esta versión
            </button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
