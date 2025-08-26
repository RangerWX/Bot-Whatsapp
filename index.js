let chatStates = {};
const makeWASocket = require("@whiskeysockets/baileys").default;
const { useMultiFileAuthState, DisconnectReason } = require("@whiskeysockets/baileys");
const fs = require("fs");
const qrcode = require("qrcode-terminal");
const moment = require("moment-timezone"); // <= npm i moment-timezone

// =============================
// BASE DE DATOS
// =============================
let db = {
  reglas: `❗️BIENVENID@ A VALHALLA ❗️
Leer las siguientes reglas

•Hacer minimo 150 placas los 3 dias de guerra de clanes.
•Tres dias de inactividad sin excusa valida, será expulsado.
•Tres semanas para ponerse las iniciales  ( |∆ ).
•Respetar a los miembros del clan, integrantes, lideres y decanos.
•Participar en las dinamicas del clan 
•Personal sin honor a fin de semana, tendrá suspensión.

⚠️ cualquier duda, o pregunta, escribirle a lideres o decanos⚠️`,
  comandos: {},
  alarmas: [], // {chat, hora:"HH:MM" (hora del grupo), mensaje, mentions}
  rangos: { lider: [], decanos: [], miembros: [], liderinterno: [] },
  timezone: "America/Mexico_City" // Zona horaria global del grupo (IANA). Cambiable con !setzona
};

function saveDB() { fs.writeFileSync("./db.json", JSON.stringify(db, null, 2)); }
function loadDB() {
  if (fs.existsSync("./db.json")) {
    db = JSON.parse(fs.readFileSync("./db.json"));
    // Backward-compat: si no existe timezone, asigna una por defecto
    if (!db.timezone) db.timezone = "America/Mexico_City";
  }
}
loadDB();

// =============================
// BOT PRINCIPAL
// =============================
async function startBot() {
  const { state, saveCreds } = await useMultiFileAuthState("auth");
  const sock = makeWASocket({ auth: state });

  sock.ev.on("creds.update", saveCreds);

  // QR
  sock.ev.on("connection.update", (update) => {
    const { connection, lastDisconnect, qr } = update;
    if (qr) qrcode.generate(qr, { small: true });

    if (connection === "close") {
      const shouldReconnect = lastDisconnect.error?.output?.statusCode !== DisconnectReason.loggedOut;
      if (shouldReconnect) startBot();
      else console.log("❌ Sesión cerrada. Borra la carpeta 'auth' si quieres iniciar una nueva.");
    } else if (connection === "open") {
      console.log("✅ Bot conectado");
    }
  });

  // Bienvenida y eliminación automática de rangos
  sock.ev.on("group-participants.update", async (m) => {
    const action = m.action;
    const participant = m.participants[0];

    if (action === "add") {
      const text = `❗️BIENVENID@ A VALHALLA ❗️\n${db.reglas}`;
      await sock.sendMessage(m.id, { text, mentions: [participant] });
    }

    if (action === "remove") {
      for (let numero of m.participants) {
        let eliminado = false;
        for (let r in db.rangos) {
          const antes = db.rangos[r].length;
          db.rangos[r] = db.rangos[r].filter(u => u.numero !== numero);
          if (db.rangos[r].length < antes) eliminado = true;
        }
        if (eliminado) saveDB();
      }
    }
  });

  // =============================
  // FUNCIONES AUXILIARES
  // =============================
  function isGroupJid(jid) { return jid?.endsWith("@g.us"); }

  function formatNumberForMention(number) {
    number = number.replace(/\D/g, "");
    return `${number}@s.whatsapp.net`;
  }

  function formatMention(u) {
    return u.mentionId || `${u.numero}@s.whatsapp.net`;
  }

  async function isNumberInGroup(sock, chatId, numero) {
    const mentionId = formatNumberForMention(numero);
    try {
      const groupMeta = await sock.groupMetadata(chatId);
      return groupMeta.participants.some(p => p.id === mentionId);
    } catch {
      return false;
    }
  }

  // -------- PERMISOS POR RANGO --------
  async function getUserRank(sock, chatId, senderId) {
    // Valores posibles: 'admin' | 'mod' | 'miembro'
    const senderNum = (senderId || '').split('@')[0];
    let rank = 'miembro';
    try {
      if (isGroupJid(chatId)) {
        const groupMeta = await sock.groupMetadata(chatId);
        const participant = groupMeta.participants.find(p => p.id === senderId);
        if (participant?.admin === 'admin' || participant?.admin === 'superadmin') {
          return 'admin';
        }
      }
      // Admin por RANGO interno (lider = admin)
      if ((db.rangos.lider || []).some(u => u.numero === senderNum || u.mentionId === senderId)) {
        return 'admin';
      }
      // Moderadores internos: decanos y/o líder interno
      if ((db.rangos.decanos || []).some(u => u.numero === senderNum || u.mentionId === senderId)
        || (db.rangos.liderinterno || []).some(u => u.numero === senderNum || u.mentionId === senderId)) {
        return 'mod';
      }
    } catch (e) {
      console.error('getUserRank error:', e);
    }
    return rank;
  }

  function requiredLevelFor(command) {
    if (["!menu", "!reglas", "!rangos", "!all", "!todos", "!zona"].includes(command)) return "miembro";
    if (["!alarma", "!alarmlist", "!delalarma", "!cerrar", "!abrir"].includes(command)) return "mod"; // <- mods también pueden abrir/cerrar
    if (["!addrango", "!delmiembro", "!delrango", "!setzona"].includes(command)) return "admin";
    // Cualquier comando no listado → solo admin por seguridad
    return "admin";
  }

  function hasPermission(userRank, required) {
    if (required === 'miembro') return true;
    if (required === 'mod') return userRank === 'mod' || userRank === 'admin';
    if (required === 'admin') return userRank === 'admin';
    return false;
  }

  async function enforcePermission(command, from, m) {
    const senderId = m.key.participant || m.key.remoteJid;
    const userRank = await getUserRank(sock, from, senderId);
    const required = requiredLevelFor(command);
    if (!hasPermission(userRank, required)) {
      await sock.sendMessage(from, { text: `🚫 No tienes permiso para *${command}*.\nTu rango: *${userRank.toUpperCase()}* | Requiere: *${required.toUpperCase()}*.` });
      return false;
    }
    return true;
  }

  // =============================
  // MENSAJES Y COMANDOS
  // =============================
  sock.ev.on("messages.upsert", async ({ messages }) => {
    const m = messages[0];
    if (!m.message) return;

    const from = m.key.remoteJid;
    const body = m.message.conversation || m.message.extendedTextMessage?.text || "";
    if (!body.startsWith("!")) return;

    const args = body.trim().split(/ +/);
    const command = args.shift().toLowerCase();

    const state = chatStates[from];

    // ----------------------------
    // CERRAR Y ABRIR GRUPO (mod+)
    // ----------------------------
    if (command === "!cerrar") {
      if (!(await enforcePermission(command, from, m))) return;
      if (!isGroupJid(from)) return sock.sendMessage(from, { text: "⚠️ Este comando solo funciona en grupos." });

      try {
        await sock.groupSettingUpdate(from, "announcement");
        await sock.sendMessage(from, { text: "🔒 *El grupo ha sido cerrado*. Solo los administradores pueden enviar mensajes." });
      } catch (e) {
        console.error("Error al cerrar el grupo:", e);
        await sock.sendMessage(from, { text: "❌ No pude cerrar el grupo." });
      }
      return;
    }

    if (command === "!abrir") {
      if (!(await enforcePermission(command, from, m))) return;
      if (!isGroupJid(from)) return sock.sendMessage(from, { text: "⚠️ Este comando solo funciona en grupos." });

      try {
        await sock.groupSettingUpdate(from, "not_announcement");
        await sock.sendMessage(from, { text: "🔓 *El grupo ha sido abierto*. Todos pueden enviar mensajes." });
      } catch (e) {
        console.error("Error al abrir el grupo:", e);
        await sock.sendMessage(from, { text: "❌ No pude abrir el grupo." });
      }
      return;
    }

    // ----------------------------
    // COMANDO PARA MENCIONAR A TODOS (miembro+)
    // ----------------------------
    if (command === "!all" || command === "!todos") {
      if (!(await enforcePermission(command, from, m))) return;
      if (!isGroupJid(from)) return sock.sendMessage(from, { text: "⚠️ Este comando solo funciona en grupos." });

      try {
        const groupMeta = await sock.groupMetadata(from);
        const participants = groupMeta.participants;

        if (!participants.length) {
          return sock.sendMessage(from, { text: "⚠️ No hay miembros en el grupo." });
        }

        let texto = "📢 *MENCIÓN A TODOS*\n\n";
        const mentions = [];

        for (let p of participants) {
          const numero = p.id.split("@")[0];
          texto += `@${numero}\n`;
          mentions.push(p.id);
        }

        await sock.sendMessage(from, { text: texto, mentions });
      } catch (e) {
        console.error("Error en !all:", e);
        await sock.sendMessage(from, { text: "❌ Ocurrió un error al mencionar a todos." });
      }
      return;
    }

    // ----------------------------
    // COMANDOS BÁSICOS (miembro)
    // ----------------------------
    if (command === "!menu") {
      if (!(await enforcePermission(command, from, m))) return;
      await sock.sendMessage(from, {
        text:
`🌌 *VALHALLA BOT* 🌌
━━━━━━━━━━━━━━━━━━━
✨ *Comandos disponibles* ✨

📖 *Información* (todos)
- !menu → Muestra este menú
- !reglas → Reglas del clan
- !rangos → Rangos y permisos
- !zona → Ver zona horaria del grupo
- !all / !todos → Mencionar a todos

⏰ *Alarmas* (moderadores+)
- !alarma HH:MM mensaje → Programa una alarma (hora del grupo)
- !alarmlist → Ver alarmas activas
- !delalarma N → Eliminar alarma por número

🛡️ *Moderación* (moderadores+)
- !cerrar → Cerrar grupo (solo admins pueden escribir)
- !abrir → Abrir grupo

🏅 *Gestión de rangos* (admins)
- !addrango → Flujo interactivo para asignar rango
- !delmiembro → Quitar de todos los rangos
- !setzona Area/Ciudad → Establecer zona horaria del grupo (IANA)

⚙️ *Notas*
- La *hora del grupo* controla las alarmas para todos (independiente de dónde estén).
- Ejemplos de zona: America/Mexico_City, America/Bogota, America/Lima
━━━━━━━━━━━━━━━━━━━
💠 *VALHALLA* 💠`
      });
      return;
    }

    if (command === "!reglas") {
      if (!(await enforcePermission(command, from, m))) return;
      await sock.sendMessage(from, { text: db.reglas });
      return;
    }

    if (command === "!rangos") {
      if (!(await enforcePermission(command, from, m))) return;
      let texto = "👑 *Rangos del clan*:\n\n";
      const printRango = (arr) => arr.length === 0 ? "• (Vacío)\n" : arr.map(u => `- ${u.nombre}`).join("\n");
      texto += "👑 Líder:\n" + printRango(db.rangos.lider) + "\n\n";
      texto += "📝 Líder Interno:\n" + printRango(db.rangos.liderinterno) + "\n\n";
      texto += "⚔️ Decanos:\n" + printRango(db.rangos.decanos) + "\n\n";
      const mentions = [...db.rangos.lider, ...db.rangos.liderinterno, ...db.rangos.decanos, ...db.rangos.miembros].map(formatMention);
      await sock.sendMessage(from, { text: texto, mentions });
      return;
    }

    // ----------------------------
    // INFO ZONA HORARIA (miembro)
    // ----------------------------
    if (command === "!zona") {
      if (!(await enforcePermission(command, from, m))) return;
      const ahoraGrupo = moment().tz(db.timezone).format("HH:mm");
      await sock.sendMessage(from, { text: `🌎 Zona horaria del grupo: *${db.timezone}*\n🕒 Hora actual del grupo: *${ahoraGrupo}*` });
      return;
    }

    // ----------------------------
    // SET ZONA HORARIA (admin)
    // ----------------------------
    if (command === "!setzona") {
      if (!(await enforcePermission(command, from, m))) return;
      const tz = (args[0] || "").trim();
      if (!tz) return sock.sendMessage(from, { text: "⚠️ Uso: *!setzona Area/Ciudad*\nEj: *!setzona America/Bogota*" });

      const valid = moment.tz.names().includes(tz);
      if (!valid) {
        return sock.sendMessage(from, { text: "❌ Zona inválida. Ejemplos válidos:\n- America/Mexico_City\n- America/Bogota\n- America/Lima" });
      }

      db.timezone = tz;
      saveDB();
      const ahoraGrupo = moment().tz(db.timezone).format("HH:mm");
      await sock.sendMessage(from, { text: `✅ Zona horaria actualizada a *${db.timezone}*.\n🕒 Hora del grupo ahora: *${ahoraGrupo}*` });
      return;
    }

    // ----------------------------
    // ADD RANGO INTERACTIVO (admin)
    // ----------------------------
    if (command === "!addrango") {
      if (!(await enforcePermission(command, from, m))) return;
      if (!isGroupJid(from)) return sock.sendMessage(from, { text: "⚠️ Solo en grupos." });

      const groupMeta = await sock.groupMetadata(from);
      const participants = (groupMeta.participants || []).map((p, index) => ({
        index: index + 1,
        numero: p.id.split("@")[0],
        mentionId: p.id
      }));
      if (!participants.length) return sock.sendMessage(from, { text: "⚠️ No se encontraron miembros." });

      const senderId = m.key.participant || m.key.remoteJid;
      chatStates[from] = { step: "seleccionMiembro", membersList: participants, by: senderId };
      let listText = "📋 *Lista de miembros activos:*\n";
      participants.forEach(p => listText += `${p.index}. @${p.numero}\n`);
      listText += "\nEscribe el *número de la persona* que quieres agregar al rango.";
      return sock.sendMessage(from, { text: listText, mentions: participants.map(p => p.mentionId) });
    }

    // ----------------------------
    // ELIMINAR MIEMBRO INTERACTIVO (admin)
    // ----------------------------
    if (command === "!delmiembro") {
      if (!(await enforcePermission(command, from, m))) return;
      if (!isGroupJid(from)) return sock.sendMessage(from, { text: "⚠️ Solo en grupos." });

      const groupMeta = await sock.groupMetadata(from);
      const participants = (groupMeta.participants || []).map((p, index) => ({
        index: index + 1,
        numero: p.id.split("@")[0],
        mentionId: p.id
      }));
      if (!participants.length) return sock.sendMessage(from, { text: "⚠️ No se encontraron miembros." });

      const senderId = m.key.participant || m.key.remoteJid;
      chatStates[from] = { step: "seleccionMiembroEliminar", membersList: participants, by: senderId };
      let listText = "📋 *Lista de miembros activos:*\n";
      participants.forEach(p => listText += `${p.index}. @${p.numero}\n`);
      listText += "\nEscribe el *número de la persona* que quieres eliminar de todos los rangos.";
      return sock.sendMessage(from, { text: listText, mentions: participants.map(p => p.mentionId) });
    }

    // ----------------------------
    // GESTIÓN DE ESTADOS INTERACTIVOS (respetando permisos y autor)
    // ----------------------------
    if (state) {
      const senderId = m.key.participant || m.key.remoteJid;

      // Solo quien inició el flujo puede continuarlo
      if (state.by && state.by !== senderId) {
        return sock.sendMessage(from, { text: "⚠️ Este flujo lo está realizando otro usuario." });
      }

      // Verificamos que tenga todavía permisos (por si cambiaron)
      const neededForStep = state.step?.includes('Eliminar') ? '!delmiembro' : '!addrango';
      if (!(await enforcePermission(neededForStep, from, m))) return;

      // Selección de miembro para ADD
      if (state.step === "seleccionMiembro") {
        const index = parseInt(body.replace(/\D/g, ""));
        if (isNaN(index) || index < 1 || index > state.membersList.length)
          return sock.sendMessage(from, { text: "⚠️ Número inválido." });

        state.selectedMember = state.membersList[index - 1];
        state.step = "seleccionRango";
        const rangos = ["lider", "liderinterno", "decanos", "miembros"];
        let rangosText = `Seleccionaste a @${state.selectedMember.numero}.\n\n📋 *Lista de rangos:*\n`;
        rangos.forEach((r, i) => rangosText += `${i + 1}. ${r}\n`);
        rangosText += "\nEscribe el *número del rango*.";
        return sock.sendMessage(from, { text: rangosText, mentions: [state.selectedMember.mentionId] });
      }

      if (state.step === "seleccionRango") {
        const rangoIndex = parseInt(body.replace(/\D/g, "")) - 1;
        const rangos = ["lider", "liderinterno", "decanos", "miembros"];
        if (isNaN(rangoIndex) || rangoIndex < 0 || rangoIndex >= rangos.length)
          return sock.sendMessage(from, { text: "⚠️ Número inválido." });

        state.selectedRango = rangos[rangoIndex];
        state.step = "ingresoNombre";
        return sock.sendMessage(from, { text: `Escribe el nombre para @${state.selectedMember.numero}`, mentions: [state.selectedMember.mentionId] });
      }

      if (state.step === "ingresoNombre") {
        let nombre = body.trim().replace(/^!+/, "").replace(/[^a-zA-Z0-9 ]/g, "");
        if (!nombre) return sock.sendMessage(from, { text: "⚠️ Nombre inválido." });

        const numero = state.selectedMember.numero.replace(/\D/g, "");
        const mentionId = state.selectedMember.mentionId;
        const rango = state.selectedRango;

        for (let r in db.rangos) db.rangos[r] = db.rangos[r].filter(u => u.numero !== numero);
        db.rangos[rango].push({ numero, nombre, mentionId });
        saveDB();
        delete chatStates[from];

        return sock.sendMessage(from, { text: `✅ Usuario @${nombre} agregado a *${rango}* correctamente.`, mentions: [mentionId] });
      }

      // Selección de miembro para DEL
      if (state.step === "seleccionMiembroEliminar") {
        const index = parseInt(body.replace(/\D/g, ""));
        if (isNaN(index) || index < 1 || index > state.membersList.length)
          return sock.sendMessage(from, { text: "⚠️ Número inválido." });

        const member = state.membersList[index - 1];
        const numero = member.numero.replace(/\D/g, "");
        const mentionId = member.mentionId;

        let eliminado = false;
        for (let r in db.rangos) {
          const antes = db.rangos[r].length;
          db.rangos[r] = db.rangos[r].filter(u => u.numero !== numero);
          if (db.rangos[r].length < antes) eliminado = true;
        }
        saveDB();
        delete chatStates[from];

        return sock.sendMessage(from, { text: eliminado ? `🗑️ Usuario eliminado de todos los rangos.` : `⚠️ No se encontró al usuario.`, mentions: eliminado ? [mentionId] : [] });
      }
    }

    // ----------------------------
    // !delrango clásico (admin)
    // ----------------------------
    if (command === "!delrango") {
      if (!(await enforcePermission(command, from, m))) return;

      const rango = args.shift()?.toLowerCase();
      const numeroRaw = args.shift();
      if (!["lider", "liderinterno", "decanos", "miembros"].includes(rango) || !numeroRaw)
        return sock.sendMessage(from, { text: "⚠️ Uso: !delrango [rango] numero" });

      const numero = numeroRaw.replace(/\D/g, "");
      const mentionId = formatNumberForMention(numero);

      const antes = db.rangos[rango].length;
      db.rangos[rango] = db.rangos[rango].filter(u => u.numero !== numero);
      saveDB();

      if (db.rangos[rango].length < antes) {
        const enGrupo = await isNumberInGroup(sock, from, numero);
        await sock.sendMessage(from, { text: `🗑️ Usuario eliminado de *${rango}*.`, mentions: enGrupo ? [mentionId] : [] });
      } else await sock.sendMessage(from, { text: `⚠️ No se encontró el número en *${rango}*.` });
      return;
    }

    // ----------------------------
    // ALARMAS (mod+)
    // ----------------------------
    if (command === "!alarma") {
      if (!(await enforcePermission(command, from, m))) return;
      const hora = args.shift();
      if (!hora || /^\d{2}:\d{2}$/.test(hora) === false) return sock.sendMessage(from, { text: "⚠️ Formato: !alarma HH:MM mensaje (24H, hora del grupo)" });
      const mensaje = args.join(" ").trim();
      if (!mensaje) return sock.sendMessage(from, { text: "⚠️ Debes poner un mensaje para la alarma." });

      const mentions = m.message.extendedTextMessage?.contextInfo?.mentionedJid || [];
      db.alarmas.push({ chat: from, hora, mensaje, mentions });
      saveDB();
      return sock.sendMessage(from, { text: `⏰ Alarma programada para *${hora}* (hora del grupo *${db.timezone}*).` });
    }

    if (command === "!alarmlist") {
      if (!(await enforcePermission(command, from, m))) return;
      const alarmasGrupo = db.alarmas.filter(a => a.chat === from);
      if (!alarmasGrupo.length) return sock.sendMessage(from, { text: "📭 No hay alarmas." });
      let text = `🌎 Zona horaria del grupo: *${db.timezone}*\n📅 *Alarmas activas:*\n`;
      alarmasGrupo.forEach((a, i) => text += `\n${i + 1}. ⏰ ${a.hora} - ${a.mensaje}`);
      return sock.sendMessage(from, { text });
    }

    if (command === "!delalarma") {
      if (!(await enforcePermission(command, from, m))) return;
      const index = parseInt(args[0]) - 1;
      const alarmasGrupo = db.alarmas.filter(a => a.chat === from);
      if (isNaN(index) || index < 0 || index >= alarmasGrupo.length) return sock.sendMessage(from, { text: "⚠️ Número inválido." });

      // eliminar por índice relativo a ese chat
      const realIndex = db.alarmas.findIndex((a, k) => a.chat === from && db.alarmas.filter(x => x.chat === from).indexOf(a) === index);
      db.alarmas.splice(realIndex, 1);
      saveDB();
      return sock.sendMessage(from, { text: "✅ Alarma eliminada." });
    }
  });

  // RECORDATORIOS AUTOMÁTICOS (basados en hora del grupo)
  setInterval(async () => {
    try {
      const horaGrupo = moment().tz(db.timezone).format("HH:mm"); // Hora actual en la zona del grupo
      for (let i = db.alarmas.length - 1; i >= 0; i--) {
        const alarma = db.alarmas[i];
        if (alarma.hora === horaGrupo) {
          await sock.sendMessage(alarma.chat, { text: `⏰ Recordatorio (${db.timezone}):\n${alarma.mensaje}`, mentions: alarma.mentions });
          db.alarmas.splice(i, 1);
          saveDB();
        }
      }
    } catch (e) {
      console.error("Error en recordatorios:", e);
    }
  }, 60 * 1000);
}

startBot();
