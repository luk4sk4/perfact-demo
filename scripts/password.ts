// Pone o cambia la contraseña de PERFACT (`npm run password`). Al cambiarla se cierran las sesiones abiertas.
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { MIN_LENGTH, setPassword } from '../server/auth';

const silent = new Writable({ write: (_chunk, _enc, done) => done() });
const rl = createInterface({ input: process.stdin, output: silent, terminal: process.stdin.isTTY });
const lines = rl[Symbol.asyncIterator](); // y no rl.question: con la entrada por tubería pierde líneas
const ask = async (label: string) => {
  process.stdout.write(label);
  const { value, done } = await lines.next();
  process.stdout.write('\n');
  if (done) process.exit(1);
  return value;
};
rl.on('SIGINT', () => process.exit(130));

for (;;) {
  const one = await ask(`Contraseña nueva (mínimo ${MIN_LENGTH} caracteres; no se ve al escribir): `);
  if (one.length < MIN_LENGTH) console.log('Demasiado corta.');
  else if ((await ask('Otra vez: ')) !== one) console.log('No coinciden.');
  else {
    setPassword(one);
    console.log('Contraseña guardada.');
    break;
  }
}
rl.close();
