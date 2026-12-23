import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import ReactMarkdown from 'react-markdown';

/**
 * El artículo listo para imprimir o guardar como PDF. Usa la impresión del navegador: el PDF sale con
 * texto seleccionable y enlaces, sin otra librería. En pantalla no se ve; al imprimir, solo se ve esto (index.css).
 */
export function PrintArticle({ markdown, name, onDone }: { markdown: string; name: string; onDone: () => void }) {
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    // El navegador propone como nombre del PDF el título de la página.
    const before = document.title;
    document.title = name;
    const t = setTimeout(() => {
      window.print();
      done.current();
    }, 60);
    return () => {
      clearTimeout(t);
      document.title = before;
    };
  }, [name]);
  return createPortal(
    <article className={`print-article${/^## (Referencias|References)$/m.test(markdown) ? ' has-refs' : ''}`}>
      <ReactMarkdown>{markdown}</ReactMarkdown>
    </article>,
    document.body,
  );
}
