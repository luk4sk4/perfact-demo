// Al pasar por una frase marcada se señala su nota, y al revés.
for (const m of document.querySelectorAll('.m')) {
  const nota = document.getElementById(`nota-${m.dataset.nota}`);
  for (const el of [m, nota]) {
    el.addEventListener('pointerenter', () => [m, nota].forEach((x) => x.classList.add('vista')));
    el.addEventListener('pointerleave', () => [m, nota].forEach((x) => x.classList.remove('vista')));
  }
}

for (const b of document.querySelectorAll('[data-copia]')) {
  b.addEventListener('click', async () => {
    const orden = document.getElementById(b.dataset.copia);
    try {
      await navigator.clipboard.writeText(orden.textContent);
      b.textContent = 'Copiado';
    } catch {
      getSelection().selectAllChildren(orden); // sin permiso para copiar: queda seleccionado
      b.textContent = 'Seleccionado';
    }
    setTimeout(() => (b.textContent = 'Copiar'), 2000);
  });
}
