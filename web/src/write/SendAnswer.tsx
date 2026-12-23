import { useMutation } from '@tanstack/react-query';
import { PenLine } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { detectLang } from '../../../shared/text';
import { Spinner } from '../components/ui';
import type { RunResult } from '../lib/api';
import { appendToCurrent } from './docs';
import { firstSync } from './sync';
import { cardRef } from './refs';
import { citationEdit, research } from './research';

/** Lleva una respuesta al texto que estás escribiendo, con sus citas autor-año y sus referencias. */
export function SendAnswer({ result }: { result: RunResult }) {
  const navigate = useNavigate();
  const weak = result.answer.filter((s) => s.support !== 'supported').length;
  const send = useMutation({
    mutationFn: async () => {
      const lang = detectLang(result.answer.map((s) => s.text).join(' ')) ?? 'es';
      const idsOf = (evidence: string[]) => [...new Set(evidence.flatMap((e) => result.evidence[e]?.paper_id ?? []))];
      const cards = await research.cards([...new Set(result.answer.flatMap((s) => idsOf(s.evidence)))], lang);
      const paragraph = result.answer
        .map(({ text, evidence }) => {
          const cited = idsOf(evidence).flatMap((id) => cards.find((c) => c.id === id)?.intext.slice(1, -1) ?? []);
          const edit = cited.length ? citationEdit(text, { from: 0, to: text.length }, `(${cited.join('; ')})`) : null;
          return edit ? text.slice(0, edit.from) + edit.insert + text.slice(edit.to) : text;
        })
        .join(' ');
      await firstSync(); // el texto abierto puede haber cambiado en otro sitio
      return appendToCurrent(paragraph, cards.map(cardRef));
    },
    onSuccess: (name) =>
      toast.success(`Añadida al final de «${name}», con sus citas.`, {
        description: weak ? (weak === 1 ? 'Revisa una frase: sus citas no la sostienen del todo.' : `Revisa ${weak} frases: sus citas no las sostienen del todo.`) : undefined,
        action: { label: 'Ir al texto', onClick: () => navigate('/') },
      }),
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <button className="btn btn-sm" disabled={send.isPending} onClick={() => send.mutate()}>
      {send.isPending ? <Spinner /> : <PenLine />}
      Llevar a mi texto
    </button>
  );
}
