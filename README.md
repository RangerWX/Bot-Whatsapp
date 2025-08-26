# Bot WhatsApp (Baileys) — Free Fire

## Ejecutar local
1) `npm install`
2) `npm start`
3) Escanea el QR que aparece en consola.
- La sesión queda en `auth/`. Si cambias de número o falla el login, borra `auth/` y vuelve a iniciar.

## Replit (24/7)
- Run command: `npm run start:replit`
- Crea un monitor en UptimeRobot a la URL pública.

## Comandos
- `!ping` — prueba de vida
- `!reglas` — muestra reglas
- `!setreglas <texto>` — (solo admin) cambia reglas
- `!addcmd <nombre> <respuesta>` — (solo admin) crea comando dinámico
- `!todos <mensaje>` — (solo admin) menciona a todos
- `!ban @usuario` — (solo admin) expulsa

## Notas
- Si no ves el QR: asegúrate de estar en terminal **no integrada** de algunos hostings. El QR se genera por el evento `connection.update`.
- Si la conexión se cierra con *loggedOut*, borra `auth/` y vuelve a escanear.
