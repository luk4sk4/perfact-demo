# Abrir PERFACT desde otro equipo

PERFACT escucha solo en `127.0.0.1`: nadie más lo ve. Si lo dejas en un equipo siempre encendido, puedes abrirlo desde el móvil o desde otro ordenador por una red privada como [Tailscale](https://tailscale.com), con contraseña.

En el equipo donde está PERFACT:

1. Pon una contraseña: `npm run password`.
2. Copia `.env.example` a `.env` y escribe el nombre con el que lo vas a abrir: `PERFACT_PUBLIC_HOST=mi-equipo.mi-red.ts.net:8443`.
3. Publícalo solo dentro de tu red, con https: `tailscale serve --bg --https=8443 http://127.0.0.1:8787`.
4. Arranca PERFACT y ábrelo en `https://mi-equipo.mi-red.ts.net:8443`.

No uses `tailscale funnel` ni abras el puerto en el router: eso lo saca a internet, y PERFACT gasta la cuota de tu sesión de Claude.

## Cómo está protegido

- Solo atiende al nombre de `PERFACT_PUBLIC_HOST`. Con él puesto y sin contraseña no deja entrar a nadie.
- De la contraseña se guarda el resumen (scrypt) en `data/password.json`. La sesión es una cookie firmada de 90 días. A los diez fallos hay que esperar un cuarto de hora. Cambiar la contraseña cierra todas las sesiones.

## Textos en varios navegadores

Cada navegador trabaja con su copia y la iguala con la base: sube lo tuyo a los tres segundos y mira lo de otros cada quince, o al volver a la pestaña. Sin conexión sigues escribiendo y se sube después. Si un texto cambia en dos sitios a la vez, se queda el que tienes delante y el otro va a *Versiones anteriores*.

## Zotero sin Zotero

Si en ese equipo no hay Zotero, pon en Ajustes → Zotero una clave de tu cuenta de zotero.org. Solo llegan los PDF subidos a su almacenamiento.
