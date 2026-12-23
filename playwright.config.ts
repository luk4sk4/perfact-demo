import { defineConfig, devices } from '@playwright/test';

// Pruebas de humo de la interfaz en un navegador real, con la API simulada (no llaman a
// LanguageTool ni gastan cuota de Claude). Usan el navegador ya instalado en el equipo
// (Edge en Windows, Chrome en el resto); PW_CHANNEL=chromium usa el de Playwright.
const channel = process.env.PW_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : 'chrome');
const PORT = 4183;

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  workers: 5, // con uno por cada dos núcleos (diez) los Edge se estorban y tarda el doble
  reporter: [['list']],
  use: { baseURL: `http://localhost:${PORT}`, channel: channel === 'chromium' ? undefined : channel },
  projects: [
    { name: 'escritorio', use: { viewport: { width: 1280, height: 800 } } },
    { name: 'movil', use: { ...devices['Pixel 7'], channel: channel === 'chromium' ? undefined : channel } },
  ],
  webServer: {
    command: `npx vite preview --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    // A un puerto muerto: una llamada sin simular no puede llegar a tu PERFACT abierto ni a tus textos.
    env: { API_PORT: '9' },
    reuseExistingServer: false,
  },
});
