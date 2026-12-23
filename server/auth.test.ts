import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { Attempts, checkPassword, loginPage, newSession, safeNext, SESSION_SECONDS, setPassword, stored, validSession } from './auth';
import { knownHost } from './research';

const dir = mkdtempSync(join(tmpdir(), 'perfact-auth-'));
beforeAll(() => {
  process.env.PERFACT_DATA = dir;
});

describe('contraseña', () => {
  it('sin archivo no hay; corta no vale; la buena entra y otra no', async () => {
    expect(stored()).toBeNull();
    expect(() => setPassword('corta')).toThrow();
    setPassword('una frase de prueba');
    const s = stored()!;
    expect(JSON.stringify(s)).not.toContain('frase');
    expect(await checkPassword('una frase de prueba', s)).toBe(true);
    expect(await checkPassword('una frase de pruebo', s)).toBe(false);
  });
  it('la sesión caduca, no se falsifica y muere al cambiar la contraseña', () => {
    const s = stored()!;
    const cookie = newSession(s, 0);
    expect(validSession(cookie, s, 1)).toBe(true);
    expect(validSession(cookie, s, SESSION_SECONDS * 1000 + 1)).toBe(false);
    expect(validSession(cookie.replace(/^\d+/, '99999999999999'), s, 1)).toBe(false);
    for (const bad of [undefined, '', '.', 'x.y']) expect(validSession(bad, s, 1)).toBe(false);
    setPassword('otra frase distinta');
    expect(validSession(cookie, stored()!, 1)).toBe(false);
  });
  it('un archivo roto no abre la puerta', () => {
    writeFileSync(join(dir, 'password.json'), '{}');
    expect(() => stored()).toThrow();
  });
});

it('diez intentos cada cuarto de hora', () => {
  const a = new Attempts();
  for (let i = 0; i < 10; i++) expect(a.take(i)).toBe(true);
  expect(a.take(20)).toBe(false);
  expect(a.take(16 * 60_000)).toBe(true);
});

it('después de entrar solo se vuelve a rutas de aquí, y nada se cuela en la página', () => {
  expect(safeNext('/paper/3?p=2')).toBe('/paper/3?p=2');
  for (const bad of ['//evil.example', '/\\evil.example', 'https://evil.example', '', undefined]) expect(safeNext(bad)).toBe('/');
  expect(loginPage('/"><script>')).not.toContain('<script>');
});

it('solo atiende por sus nombres', () => {
  const pub = 'casa.red.ts.net:8443';
  expect(knownHost('127.0.0.1:8787', pub) && knownHost('CASA.red.ts.net:8443', pub)).toBe(true);
  for (const h of ['casa.red.ts.net', 'evil.example:8443', 'casa.red.ts.net:8443.evil.example', '']) expect(knownHost(h, pub)).toBe(false);
  expect(knownHost('', '')).toBe(false);
});
