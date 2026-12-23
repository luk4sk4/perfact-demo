import { useLayoutEffect, useRef } from 'react';

/**
 * El hilo de lápiz que une una frase del texto con su nota en el margen. Se mide en pantalla y
 * se redibuja al desplazarse; si la frase o la nota no están a la vista, no hay hilo.
 */
export function Thread({ claim }: { claim: string | null }) {
  const pathRef = useRef<SVGPathElement>(null);

  useLayoutEffect(() => {
    const path = pathRef.current;
    if (!path || !claim) return;
    const root = path.closest<HTMLElement>('.write')!;
    let frame = 0;
    const draw = () => {
      frame = 0;
      const text = root.querySelector('.cm-content');
      const note = document.getElementById(`claim-${claim}`)?.querySelector('.claim-status');
      const line = [...root.querySelectorAll(`.cm-content [data-claim="${claim}"]`)].at(-1)?.getClientRects();
      const from = line?.[line.length - 1];
      const to = note?.getBoundingClientRect();
      const tools = root.querySelector('.tools')?.getBoundingClientRect().bottom ?? 0;
      const tabs = root.querySelector('.tabs')?.getBoundingClientRect().bottom ?? 0;
      const y1 = from ? from.bottom + 4 : 0;
      const y2 = to ? to.top + to.height / 2 : 0;
      const seen = text && from && to?.width && y1 > tools && y1 < innerHeight && y2 > tabs + 4 && y2 < innerHeight - 4;
      if (!seen) return path.removeAttribute('d');
      // Sale del final de la caja de texto, no de la frase: así no tacha lo que venga detrás.
      const x1 = text.getBoundingClientRect().right - parseFloat(getComputedStyle(text).paddingRight) + 4;
      const x2 = to.left - 5;
      const mid = (x1 + x2) / 2;
      path.setAttribute('d', `M${x1} ${y1}C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`);
    };
    const ask = () => (frame ||= requestAnimationFrame(draw));
    draw();
    // El tamaño cambia al escribir, al abrir «Ver más» y al cambiar de pestaña.
    const size = new ResizeObserver(ask);
    for (const el of root.querySelectorAll('.cm-content, .sources')) size.observe(el);
    addEventListener('scroll', ask, { capture: true, passive: true });
    addEventListener('resize', ask);
    return () => {
      cancelAnimationFrame(frame);
      size.disconnect();
      removeEventListener('scroll', ask, { capture: true });
      removeEventListener('resize', ask);
    };
  });

  return (
    <svg className="thread" aria-hidden="true">
      <path key={claim} ref={pathRef} pathLength={1} />
    </svg>
  );
}
