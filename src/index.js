import QRCode from 'qrcode';
import fs from 'fs';
import path from 'path';
import http from 'http';

import {
  extractInviteCodes,
  normalizePhoneNumber,
  extractContactsFromText
} from './utils.js';
import {
  initDb,
  addLinks,
  deleteAllLinks,
  getAllLinks,
  getStats
} from './database.js';
import { SyncManager } from './syncManager.js';
import {
  BotInstance,
  inferMimeAndType,
  parseMultipartBuffer,
  getMediaTypeLabel
} from './botInstance.js';
import { renderDashboardHtml } from './dashboardHtml.js';

// Carregar configuração
const CONFIG_PATH = path.resolve(process.cwd(), 'config.json');
let config = {
  prefix: '!entrar',
  minDelaySeconds: 10,
  maxDelaySeconds: 20,
  batchLimit: 0,
  rescheduleHours: 2,
  adminJids: [],
  allowAllAdmins: true
};

if (fs.existsSync(CONFIG_PATH)) {
  try {
    config = { ...config, ...JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8')) };
  } catch (e) {
    console.error('Erro ao ler config.json, usando valores padrão:', e.message);
  }
}

const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : process.cwd();
if (!fs.existsSync(DATA_DIR)) {
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (e) {}
}

const MAIN_AUTH_PATH = process.env.AUTH_DIR
  ? path.resolve(process.env.AUTH_DIR)
  : path.resolve(DATA_DIR, 'auth_info');

const syncManager = new SyncManager();

class MultiBotCoordinator {
  constructor() {
    this.bots = new Map();
    this.linkCursor = 0;

    // Cria instância do Bot Principal
    const mainBot = new BotInstance({
      id: 'main',
      name: 'Bot Principal',
      isMain: true,
      dataDir: DATA_DIR,
      authPath: MAIN_AUTH_PATH,
      ownerNumbers: [],
      creatorJid: null,
      config,
      syncManager,
      coordinator: this
    });
    this.bots.set('main', mainBot);

    // Recarrega bots secundários persistidos em bots_registry.json
    for (const entry of syncManager.registry.bots) {
      const botDir = path.join(DATA_DIR, 'bots', entry.id);
      const botAuth = path.join(botDir, 'auth_info');
      const secBot = new BotInstance({
        id: entry.id,
        name: entry.name,
        isMain: false,
        dataDir: botDir,
        authPath: botAuth,
        ownerNumbers: entry.ownerNumbers || [],
        creatorJid: entry.creatorJid || null,
        config,
        syncManager,
        coordinator: this
      });
      this.bots.set(entry.id, secBot);
    }
  }

  getMainBot() {
    return this.bots.get('main');
  }

  getBots() {
    return Array.from(this.bots.values());
  }

  getConnectedBots() {
    return this.getBots().filter((b) => b.isConnected && b.sock);
  }

  async startAll() {
    for (const bot of this.bots.values()) {
      await bot.start().catch((err) => {
        console.error(`❌ Erro ao iniciar ${bot.name}:`, err.message);
      });
    }
  }

  createSecondaryBot(creatorJid = null) {
    const entry = syncManager.allocateBotEntry(creatorJid);
    const botDir = path.join(DATA_DIR, 'bots', entry.id);
    const botAuth = path.join(botDir, 'auth_info');
    const secBot = new BotInstance({
      id: entry.id,
      name: entry.name,
      isMain: false,
      dataDir: botDir,
      authPath: botAuth,
      ownerNumbers: [],
      creatorJid,
      config,
      syncManager,
      coordinator: this
    });
    this.bots.set(entry.id, secBot);
    secBot.start().catch((err) => {
      console.error(`❌ Erro ao iniciar ${secBot.name}:`, err.message);
    });
    return secBot;
  }

  setBotOwner(botId, rawPhone) {
    const bot = this.bots.get(botId);
    if (!bot || bot.isMain) return null;
    const clean = String(rawPhone || '').replace(/\D/g, '').replace(/^00/, '');
    if (clean.length < 7) return null;
    bot.ownerNumbers = [clean];
    syncManager.updateBotEntry(botId, { ownerNumbers: [clean] });
    return bot;
  }

  async removeSecondaryBot(botId) {
    const bot = this.bots.get(botId);
    if (!bot || bot.isMain) return false;
    await bot.stop(true);
    this.bots.delete(botId);
    syncManager.removeBotEntry(botId);
    return true;
  }

  toggleMulti() {
    return syncManager.setMultiEnabled(!syncManager.isMultiEnabled());
  }

  async toggleSicro() {
    const next = syncManager.setSicroEnabled(!syncManager.isSicroEnabled());
    if (next) {
      const res = await syncManager.syncAllBots(this.getBots());
      return res;
    }
    return { sicroEnabled: false, ...syncManager.getSummary() };
  }

  applyAutoRespToAll({ mode, msg, mediaBuffer = null, mediaMeta = null }) {
    let count = 0;
    for (const bot of this.bots.values()) {
      bot.setAutoRespConfig({ mode, msg, mediaBuffer, mediaMeta });
      count++;
    }
    return count;
  }

  async distributeGroupLinks(uniqueLinks, fromJid = null) {
    const mainBot = this.getMainBot();
    const sicro = syncManager.isSicroEnabled();

    const filtered = [];
    let skippedCount = 0;
    for (const item of uniqueLinks) {
      if (sicro && syncManager.isGroupCodeClaimed(item.code)) {
        skippedCount++;
      } else {
        filtered.push(item);
      }
    }

    if (filtered.length === 0) {
      if (fromJid && mainBot?.isConnected && mainBot?.sock) {
        await mainBot.sock.sendMessage(fromJid, {
          text: `⏭️ Todos os *${skippedCount}* link(s) já possuem bot conectado segundo o modo *SICRO*.`
        });
      }
      return { addedCount: 0, skippedCount };
    }

    const connected = this.getConnectedBots();
    const targets = connected.length > 0 ? connected : [mainBot];

    // Se houver apenas 1 link, escolhe o próximo bot via round-robin para balancear grupos
    if (filtered.length === 1) {
      const bot = targets[this.linkCursor % targets.length];
      this.linkCursor = (this.linkCursor + 1) % targets.length;
      const single = filtered[0];

      if (fromJid && mainBot?.isConnected && mainBot?.sock) {
        await mainBot.sock.sendMessage(fromJid, {
          text: `⏳ *[Multi-Bot → ${bot.name}]* Entrando no grupo...\n🔗 ${single.url}`
        });
      }

      if (bot.isConnected && bot.sock) {
        const result = await bot.safeJoinWithSicro(single);
        if (fromJid && mainBot?.isConnected && mainBot?.sock) {
          if (result.skippedSicro) {
            await mainBot.sock.sendMessage(fromJid, { text: `⏭️ *[SICRO]* ${result.reason}` });
          } else if (result.success) {
            await mainBot.sock.sendMessage(fromJid, { text: `✅ *${bot.name} entrou!*\n• Grupo: *${result.groupName}*` });
          } else {
            await mainBot.sock.sendMessage(fromJid, { text: `❌ *${bot.name} falhou:* ${result.reason}` });
          }
        }
      }
      return { addedCount: 1, skippedCount };
    }

    // Distribui múltiplos links em fatias disjuntas para os bots conectados entrarem em paralelo em grupos diferentes
    const buckets = targets.map(() => []);
    filtered.forEach((item, idx) => {
      buckets[idx % targets.length].push(item);
    });

    let totalAdded = 0;
    const distSummary = [];
    for (let i = 0; i < targets.length; i++) {
      const bot = targets[i];
      const bucket = buckets[i];
      if (bucket.length === 0) continue;

      const localRes = bot.queueManager.addToQueue(bucket, fromJid || 'multi@system');
      let dbAdded = 0;
      try {
        const dbRes = await addLinks(bucket, bot.id);
        dbAdded = dbRes.addedCount;
      } catch (e) {}

      const added = dbAdded || localRes.addedCount;
      totalAdded += added;
      distSummary.push(`• *${bot.name}*: ${bucket.length} link(s)`);
    }

    if (fromJid && mainBot?.isConnected && mainBot?.sock) {
      await mainBot.sock.sendMessage(fromJid, {
        text: `🤖 *Links Distribuídos (Modo MULTI)*\n\n` +
              `${distSummary.join('\n')}` +
              (skippedCount > 0 ? `\n• ⏭️ Ignorados (SICRO): *${skippedCount}*` : '') +
              `\n\nIniciando entradas simultâneas em grupos diferentes...`
      });
    }

    for (let i = 0; i < targets.length; i++) {
      const bot = targets[i];
      if (buckets[i].length > 0 && bot.isConnected) {
        setImmediate(() => bot.processHybridQueue(fromJid));
      }
    }

    return { addedCount: totalAdded, skippedCount };
  }

  async runMultiGroupBroadcast({
    text = '',
    mediaBuffer = null,
    mediaType = null,
    mimeType = null,
    fileName = '',
    fromJid = null
  }) {
    const mainBot = this.getMainBot();
    const connected = this.getConnectedBots();

    if (connected.length === 0) {
      if (fromJid && mainBot?.sock) {
        await mainBot.sock.sendMessage(fromJid, { text: `⚠️ Nenhum bot conectado no momento.` });
      }
      return { success: false, error: 'Nenhum bot conectado' };
    }

    const mediaLabel = getMediaTypeLabel(mediaType);
    if (fromJid && mainBot?.isConnected && mainBot?.sock) {
      await mainBot.sock.sendMessage(fromJid, {
        text: `🤖 *Iniciando Divulgação Multi-Bot (\`!divgpbot\`)!*\n\n` +
              `• Bots ativos disparando: *${connected.length}*\n` +
              `• Tipo: *${mediaLabel}*\n` +
              `• SICRO anti-duplicação: *${syncManager.isSicroEnabled() ? 'ATIVADO' : 'Desativado'}*\n\n` +
              `_Cada bot está divulgando nos grupos abertos em que participa._`
      });
    }

    const sharedDispatchedGroupJids = new Set();
    const results = await Promise.all(
      connected.map(async (bot) => {
        const res = await bot.executeBroadcast({
          text,
          mediaBuffer,
          mediaType,
          mimeType,
          fileName,
          fromJid: null,
          sharedDispatchedGroupJids,
          silentStartEnd: true
        });
        return { bot, res };
      })
    );

    let totalGroups = 0;
    let totalSuccess = 0;
    let totalFailed = 0;
    let totalSkipped = 0;
    const perBotLines = results.map(({ bot, res }) => {
      totalGroups += res.total || 0;
      totalSuccess += res.sucessos || 0;
      totalFailed += res.falhas || 0;
      totalSkipped += res.skipped || 0;
      return `• *${bot.name}:* ${res.sucessos || 0}/${res.total || 0} enviados`;
    });

    if (fromJid && mainBot?.isConnected && mainBot?.sock) {
      try {
        await mainBot.sock.sendMessage(fromJid, {
          text: `✅ *Divulgação Multi-Bot (\`!divgpbot\`) Concluída!*\n\n` +
                `${perBotLines.join('\n')}\n\n` +
                `📊 *Totais:*\n` +
                `• ✅ Sucessos: *${totalSuccess}*\n` +
                `• ❌ Falhas: *${totalFailed}*\n` +
                (totalSkipped > 0 ? `• ⏭️ Ignorados (SICRO): *${totalSkipped}*\n` : '') +
                `• 📢 Grupos verificados: *${totalGroups}*`
        });
      } catch (e) {}
    }

    return { success: true, totalGroups, totalSuccess, totalFailed, totalSkipped };
  }

  async runMultiPvBroadcast({
    text = '',
    ddi = '',
    contacts = null,
    mediaBuffer = null,
    mediaType = null,
    mimeType = null,
    fileName = '',
    fromJid = null
  }) {
    const mainBot = this.getMainBot();
    const connected = this.getConnectedBots();

    if (connected.length === 0) {
      if (fromJid && mainBot?.sock) {
        await mainBot.sock.sendMessage(fromJid, { text: `⚠️ Nenhum bot conectado no momento.` });
      }
      return { success: false, error: 'Nenhum bot conectado' };
    }

    const chosenDdi = String(ddi || mainBot.pvContactsState.ddi || '258').replace(/\D/g, '') || '258';
    const rawList = Array.isArray(contacts) && contacts.length > 0
      ? contacts
      : mainBot.getNormalizedPvContacts(chosenDdi).contacts;

    const normalized = [];
    const seen = new Set();
    let skippedSicroPre = 0;

    for (const item of rawList) {
      const norm = normalizePhoneNumber(item, chosenDdi);
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      if (syncManager.isSicroEnabled() && syncManager.isPvPhoneSent(norm)) {
        skippedSicroPre++;
        continue;
      }
      normalized.push(norm);
    }

    if (normalized.length === 0) {
      if (fromJid && mainBot?.isConnected && mainBot?.sock) {
        await mainBot.sock.sendMessage(fromJid, {
          text: skippedSicroPre > 0
            ? `⏭️ Todos os *${skippedSicroPre}* contactos desta lista já receberam disparo (SICRO ativo).`
            : `⚠️ Nenhum contacto na lista PV. Carregue primeiro via \`!contatospv ${chosenDdi}\` ou na Dashboard.`
        });
      }
      return { success: false, error: 'Nenhum contacto disponível para envio' };
    }

    // Divide contactos em fatias disjuntas entre todos os bots conectados
    const shards = connected.map(() => []);
    normalized.forEach((phone, idx) => {
      shards[idx % connected.length].push(phone);
    });

    const mediaLabel = getMediaTypeLabel(mediaType);
    const shardLines = connected.map((b, i) => `• *${b.name}:* ${shards[i].length} contactos`).filter((_, i) => shards[i].length > 0);

    if (fromJid && mainBot?.isConnected && mainBot?.sock) {
      await mainBot.sock.sendMessage(fromJid, {
        text: `🚀 *Disparo PV Multi-Bot (\`!divpvbot\`) Iniciado!*\n\n` +
              `• Tipo: *${mediaLabel}*\n` +
              `• DDI aplicado: *+${chosenDdi}*\n` +
              `• Contactos a enviar: *${normalized.length}*\n` +
              (skippedSicroPre > 0 ? `• ⏭️ Já enviados (SICRO): *${skippedSicroPre}*\n` : '') +
              `• Pausa anti-ban: *10 minutos a cada 10 disparos por bot*\n\n` +
              `${shardLines.join('\n')}\n\n_Use \`!pararpv\` para cancelar._`
      });
    }

    const results = await Promise.all(
      connected.map(async (bot, idx) => {
        if (shards[idx].length === 0) {
          return { bot, res: { sucessos: 0, falhas: 0, skipped: 0, total: 0 } };
        }
        const res = await bot.executePvBroadcast({
          text,
          ddi: chosenDdi,
          contacts: shards[idx],
          mediaBuffer,
          mediaType,
          mimeType,
          fileName,
          fromJid: null,
          silentStartEnd: true
        });
        return { bot, res };
      })
    );

    let totalSuccess = 0;
    let totalFailed = 0;
    const perBotLines = results.map(({ bot, res }) => {
      totalSuccess += res.sucessos || 0;
      totalFailed += res.falhas || 0;
      return `• *${bot.name}:* ${res.sucessos || 0} ok / ${res.falhas || 0} falhas`;
    });

    if (fromJid && mainBot?.isConnected && mainBot?.sock) {
      try {
        await mainBot.sock.sendMessage(fromJid, {
          text: `✅ *Disparo PV Multi-Bot (\`!divpvbot\`) Concluído!*\n\n` +
                `${perBotLines.join('\n')}\n\n` +
                `📊 *Totais:*\n` +
                `• ✅ Sucessos: *${totalSuccess}*\n` +
                `• ❌ Falhas: *${totalFailed}*\n` +
                (skippedSicroPre > 0 ? `• ⏭️ Ignorados (SICRO): *${skippedSicroPre}*\n` : '')
        });
      } catch (e) {}
    }

    return { success: true, total: normalized.length, totalSuccess, totalFailed, skippedSicroPre };
  }
}

const coordinator = new MultiBotCoordinator();

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}

function handleMediaUploadRequest(req, res, targetPath, metaPath, onSaved) {
  const contentType = req.headers['content-type'] || '';
  if (!contentType.includes('multipart/form-data')) {
    sendJson(res, 400, { success: false, error: 'Envie o arquivo como multipart/form-data' });
    return;
  }

  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end', () => {
    try {
      const body = Buffer.concat(chunks);
      const parsed = parseMultipartBuffer(body, contentType);
      if (!parsed || !parsed.fileData || parsed.fileData.length === 0) {
        sendJson(res, 400, { success: false, error: 'Nenhum arquivo válido encontrado no envio' });
        return;
      }
      const { mimeType, mediaType } = inferMimeAndType(parsed.filename, parsed.mimeType);
      fs.writeFileSync(targetPath, parsed.fileData);
      const meta = {
        hasMedia: true,
        fileName: parsed.filename,
        mimeType,
        mediaType,
        size: parsed.fileData.length
      };
      fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
      onSaved(meta, parsed.fileData);
      sendJson(res, 200, { success: true, size: parsed.fileData.length, meta });
    } catch (err) {
      sendJson(res, 500, { success: false, error: err.message });
    }
  });
}

function handleMediaDeleteRequest(res, targetPath, metaPath, onCleared) {
  try {
    if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
    if (fs.existsSync(metaPath)) fs.unlinkSync(metaPath);
    const empty = { hasMedia: false, fileName: '', mimeType: '', mediaType: '', size: 0 };
    onCleared(empty);
    sendJson(res, 200, { success: true, message: 'Mídia removida com sucesso' });
  } catch (err) {
    sendJson(res, 500, { success: false, error: err.message });
  }
}

async function getQrDataUrlCached(bot) {
  if (!bot.latestQR || bot.isConnected) return null;
  if (bot._cachedQrSrc === bot.latestQR && bot._cachedQrDataUrl) {
    return bot._cachedQrDataUrl;
  }
  try {
    const url = await QRCode.toDataURL(bot.latestQR);
    bot._cachedQrSrc = bot.latestQR;
    bot._cachedQrDataUrl = url;
    return url;
  } catch (e) {
    return null;
  }
}

const PORT = process.env.PORT || 3000;

const server = http.createServer(async (req, res) => {
  try {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;
    const method = req.method;
    const mainBot = coordinator.getMainBot();

    if (pathname === '/health') {
      sendJson(res, 200, {
        status: 'ok',
        connected: mainBot.isConnected,
        rdbMode: mainBot.rdbModeEnabled,
        isBroadcasting: mainBot.isBroadcasting,
        multiEnabled: syncManager.isMultiEnabled(),
        sicroEnabled: syncManager.isSicroEnabled(),
        botsCount: coordinator.getBots().length,
        connectedBotsCount: coordinator.getConnectedBots().length
      });
      return;
    }

    // POST /api/links
    if (pathname === '/api/links' && method === 'POST') {
      let bodyText = '';
      req.on('data', (chunk) => { bodyText += chunk; });
      req.on('end', async () => {
        try {
          let textToParse = bodyText;
          if (req.headers['content-type']?.includes('application/json')) {
            const json = JSON.parse(bodyText || '{}');
            if (Array.isArray(json.links)) textToParse = json.links.join('\n');
            else if (json.text) textToParse = json.text;
            else if (json.url) textToParse = json.url;
          }
          const extracted = extractInviteCodes(textToParse);

          if (syncManager.isMultiEnabled()) {
            const distRes = await coordinator.distributeGroupLinks(extracted, mainBot.rdbTargetJid || null);
            sendJson(res, 200, {
              success: true,
              extractedCount: extracted.length,
              addedCount: distRes.addedCount,
              skippedSicro: distRes.skippedCount,
              multiDistributed: true
            });
            return;
          }

          const sicroFiltered = syncManager.isSicroEnabled()
            ? extracted.filter((item) => !syncManager.isGroupCodeClaimed(item.code))
            : extracted;

          const localRes = mainBot.queueManager.addToQueue(sicroFiltered, mainBot.rdbTargetJid || 'api@system');
          let dbAddedCount = 0;
          let dbTotalPending = 0;
          try {
            const dbRes = await addLinks(sicroFiltered, 'main');
            dbAddedCount = dbRes.addedCount;
            dbTotalPending = dbRes.totalPending;
          } catch (dbErr) {}

          const addedCount = dbAddedCount || localRes.addedCount;
          const totalPending = dbTotalPending || localRes.totalPending;

          if (mainBot.rdbModeEnabled && addedCount > 0 && mainBot.isConnected && !mainBot.queueManager.isScheduledWaitActive()) {
            setImmediate(() => mainBot.processHybridQueue(mainBot.rdbTargetJid));
          }

          sendJson(res, 200, {
            success: true,
            extractedCount: extracted.length,
            addedCount,
            totalPending,
            rdbTriggered: mainBot.rdbModeEnabled
          });
        } catch (err) {
          sendJson(res, 400, { success: false, error: err.message });
        }
      });
      return;
    }

    // GET /api/links
    if (pathname === '/api/links' && method === 'GET') {
      const addParam = urlObj.searchParams.get('add') || urlObj.searchParams.get('text') || urlObj.searchParams.get('link');
      const botIdFilter = urlObj.searchParams.get('botId') || 'main';
      const targetBot = coordinator.bots.get(botIdFilter) || mainBot;

      if (addParam) {
        const extracted = extractInviteCodes(addParam);
        const sicroFiltered = syncManager.isSicroEnabled()
          ? extracted.filter((item) => !syncManager.isGroupCodeClaimed(item.code))
          : extracted;

        const localRes = targetBot.queueManager.addToQueue(sicroFiltered, targetBot.rdbTargetJid || 'api@system');
        let dbAddedCount = 0;
        let dbTotalPending = 0;
        try {
          const dbRes = await addLinks(sicroFiltered, targetBot.id);
          dbAddedCount = dbRes.addedCount;
          dbTotalPending = dbRes.totalPending;
        } catch (e) {}

        const addedCount = dbAddedCount || localRes.addedCount;
        const totalPending = dbTotalPending || localRes.totalPending;

        if (targetBot.rdbModeEnabled && addedCount > 0 && targetBot.isConnected && !targetBot.queueManager.isScheduledWaitActive()) {
          setImmediate(() => targetBot.processHybridQueue(targetBot.rdbTargetJid));
        }

        sendJson(res, 200, { success: true, addedCount, totalPending });
        return;
      }

      const statusFilter = urlObj.searchParams.get('status');
      let links = [];
      let stats = { total: 0, pending: 0, success: 0, failed: 0, rate_limited: 0 };
      try {
        links = await getAllLinks(statusFilter, targetBot.id);
        stats = await getStats(targetBot.id);
      } catch (err) {
        links = targetBot.queueManager.getPendingItems();
        stats = { total: links.length, pending: links.length, success: 0, failed: 0, rate_limited: 0 };
      }
      sendJson(res, 200, { success: true, stats, count: links.length, data: links });
      return;
    }

    // DELETE /api/links
    if (pathname === '/api/links' && method === 'DELETE') {
      const botsTarget = syncManager.isMultiEnabled() ? coordinator.getBots() : [mainBot];
      let deletedCount = 0;
      for (const b of botsTarget) {
        b.abortProcessing = true;
        b.isProcessing = false;
        b.queueManager.clearSchedule();
        try { deletedCount += await deleteAllLinks(b.id); } catch (e) {}
        b.queueManager.clearAll();
      }
      sendJson(res, 200, { success: true, deletedCount });
      return;
    }

    // GET /api/status
    if (pathname === '/api/status' && method === 'GET') {
      const bots = coordinator.getBots();
      const botsPayload = await Promise.all(
        bots.map(async (b) => {
          let bStats = { total: 0, pending: 0, success: 0, failed: 0, rate_limited: 0 };
          try { bStats = await getStats(b.id); } catch (e) {
            const p = b.queueManager.getPendingItems().length;
            bStats = { total: p, pending: p, success: 0, failed: 0, rate_limited: 0 };
          }
          const qrUrl = await getQrDataUrlCached(b);
          return {
            id: b.id,
            name: b.name,
            isMain: b.isMain,
            isConnected: b.isConnected,
            phoneNumber: b.phoneNumber,
            ownerNumbers: b.ownerNumbers,
            autoRespMode: b.autoRespMode,
            rdbModeEnabled: b.rdbModeEnabled,
            isBroadcasting: b.isBroadcasting,
            isPvBroadcasting: b.isPvBroadcasting,
            latestQR: qrUrl,
            stats: bStats
          };
        })
      );

      const mainPayload = botsPayload.find((b) => b.id === 'main') || botsPayload[0];
      const pvNorm = mainBot.getNormalizedPvContacts();
      const anyGroupBroadcast = bots.some((b) => b.isBroadcasting);
      const anyPvBroadcast = bots.some((b) => b.isPvBroadcasting);
      const activePvProg = bots.find((b) => b.pvBroadcastProgress?.active)?.pvBroadcastProgress || mainBot.pvBroadcastProgress;
      const activeGroupProg = bots.find((b) => b.broadcastProgress?.active)?.broadcastProgress || mainBot.broadcastProgress;

      sendJson(res, 200, {
        success: true,
        isConnected: mainBot.isConnected,
        rdbModeEnabled: mainBot.rdbModeEnabled,
        autoRespMode: mainBot.autoRespMode,
        autoRespMsg: mainBot.autoRespMsg,
        autoRespHasVideo: mainBot.autoRespMediaMeta.hasMedia,
        autoRespMedia: mainBot.autoRespMediaMeta,
        autoRespCooldownCount: mainBot.autoRespCooldowns.size,
        isBroadcasting: anyGroupBroadcast,
        broadcastProgress: activeGroupProg,
        divulgarMedia: mainBot.divulgarMediaMeta,
        isPvBroadcasting: anyPvBroadcast,
        pvBroadcastProgress: activePvProg,
        pvMedia: mainBot.pvMediaMeta,
        pvContacts: {
          ddi: pvNorm.ddi,
          total: pvNorm.contacts.length,
          fileName: mainBot.pvContactsState.fileName || '',
          preview: pvNorm.contacts.slice(0, 5),
          updatedAt: mainBot.pvContactsState.updatedAt || null
        },
        isProcessing: mainBot.isProcessing,
        isScheduledWaitActive: mainBot.queueManager.isScheduledWaitActive(),
        nextScheduledRun: mainBot.queueManager.getNextScheduledRun(),
        latestQR: mainPayload?.latestQR || null,
        pairingCode: mainBot.latestPairingCode,
        pairingCodeError: mainBot.pairingCodeError,
        isRequestingPairing: mainBot.isRequestingPairing,
        stats: mainPayload?.stats || { total: 0, pending: 0, success: 0, failed: 0, rate_limited: 0 },
        multiEnabled: syncManager.isMultiEnabled(),
        sicroEnabled: syncManager.isSicroEnabled(),
        syncSummary: syncManager.getSummary(),
        bots: botsPayload
      });
      return;
    }

    // Uploads de mídia (AutoResp / Divulgar / PV)
    if ((pathname === '/api/autoresp/media' || pathname === '/api/autoresp/video') && method === 'POST') {
      handleMediaUploadRequest(req, res, mainBot.autoRespMediaPath, mainBot.autoRespMetaPath, (meta, buf) => {
        mainBot.autoRespMediaMeta = meta;
        if (syncManager.isMultiEnabled()) {
          coordinator.applyAutoRespToAll({ mediaBuffer: buf, mediaMeta: meta });
        }
      });
      return;
    }

    if ((pathname === '/api/autoresp/media' || pathname === '/api/autoresp/video') && method === 'DELETE') {
      handleMediaDeleteRequest(res, mainBot.autoRespMediaPath, mainBot.autoRespMetaPath, (empty) => {
        mainBot.autoRespMediaMeta = empty;
        if (syncManager.isMultiEnabled()) {
          for (const b of coordinator.getBots()) {
            try { if (fs.existsSync(b.autoRespMediaPath)) fs.unlinkSync(b.autoRespMediaPath); } catch (e) {}
            try { if (fs.existsSync(b.autoRespMetaPath)) fs.unlinkSync(b.autoRespMetaPath); } catch (e) {}
            b.autoRespMediaMeta = { ...empty };
          }
        }
      });
      return;
    }

    if ((pathname === '/api/divulgar/media' || pathname === '/api/broadcast/media') && method === 'POST') {
      handleMediaUploadRequest(req, res, mainBot.divulgarMediaPath, mainBot.divulgarMetaPath, (meta) => {
        mainBot.divulgarMediaMeta = meta;
      });
      return;
    }

    if ((pathname === '/api/divulgar/media' || pathname === '/api/broadcast/media') && method === 'DELETE') {
      handleMediaDeleteRequest(res, mainBot.divulgarMediaPath, mainBot.divulgarMetaPath, (empty) => {
        mainBot.divulgarMediaMeta = empty;
      });
      return;
    }

    if (pathname === '/api/pv/media' && method === 'POST') {
      handleMediaUploadRequest(req, res, mainBot.pvMediaPath, mainBot.pvMetaPath, (meta) => {
        mainBot.pvMediaMeta = meta;
      });
      return;
    }

    if (pathname === '/api/pv/media' && method === 'DELETE') {
      handleMediaDeleteRequest(res, mainBot.pvMediaPath, mainBot.pvMetaPath, (empty) => {
        mainBot.pvMediaMeta = empty;
      });
      return;
    }

    // Contactos PV
    if (pathname === '/api/pv/contacts' && method === 'POST') {
      const contentType = req.headers['content-type'] || '';
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        try {
          const body = Buffer.concat(chunks);
          let rawText = '';
          let fileName = 'contatos.txt';
          let ddi = mainBot.pvContactsState.ddi || '258';

          if (contentType.includes('multipart/form-data')) {
            const parsed = parseMultipartBuffer(body, contentType);
            if (!parsed || !parsed.fileData || parsed.fileData.length === 0) {
              sendJson(res, 400, { success: false, error: 'Nenhum arquivo válido encontrado.' });
              return;
            }
            rawText = parsed.fileData.toString('utf-8');
            fileName = parsed.filename || 'contatos.txt';
            if (parsed.fields?.ddi) ddi = String(parsed.fields.ddi).replace(/\D/g, '') || ddi;
          } else {
            const json = JSON.parse(body.toString('utf-8') || '{}');
            rawText = String(json.text || '');
            if (json.fileName) fileName = json.fileName;
            if (json.ddi) ddi = String(json.ddi).replace(/\D/g, '') || ddi;
          }

          const { rawTokens, contacts } = extractContactsFromText(rawText, ddi);
          if (contacts.length === 0) {
            sendJson(res, 400, { success: false, error: 'Nenhum número de contacto válido encontrado.' });
            return;
          }

          const botsTarget = syncManager.isMultiEnabled() ? coordinator.getBots() : [mainBot];
          for (const b of botsTarget) {
            b.pvContactsState = { ddi, fileName, rawTokens, contacts, updatedAt: new Date().toISOString() };
            b.savePvContactsState();
          }

          sendJson(res, 200, { success: true, ddi, total: contacts.length, fileName, preview: contacts.slice(0, 5) });
        } catch (err) {
          sendJson(res, 500, { success: false, error: err.message });
        }
      });
      return;
    }

    if (pathname === '/api/pv/contacts/ddi' && method === 'POST') {
      let bodyText = '';
      req.on('data', chunk => { bodyText += chunk.toString(); });
      req.on('end', () => {
        try {
          const json = JSON.parse(bodyText || '{}');
          const newDdi = String(json.ddi || '').replace(/\D/g, '');
          if (!newDdi || newDdi.length > 4) {
            sendJson(res, 400, { success: false, error: 'DDI inválido (ex: 258, 55, 351).' });
            return;
          }
          const updated = mainBot.getNormalizedPvContacts(newDdi);
          mainBot.pvContactsState.ddi = updated.ddi;
          mainBot.pvContactsState.contacts = updated.contacts;
          mainBot.pvContactsState.updatedAt = new Date().toISOString();
          mainBot.savePvContactsState();
          sendJson(res, 200, { success: true, ddi: updated.ddi, total: updated.contacts.length, preview: updated.contacts.slice(0, 5) });
        } catch (err) {
          sendJson(res, 500, { success: false, error: err.message });
        }
      });
      return;
    }

    if (pathname === '/api/pv/contacts' && method === 'DELETE') {
      const botsTarget = syncManager.isMultiEnabled() ? coordinator.getBots() : [mainBot];
      for (const b of botsTarget) {
        try { if (fs.existsSync(b.pvContactsPath)) fs.unlinkSync(b.pvContactsPath); } catch (e) {}
        b.pvContactsState = { ddi: b.pvContactsState.ddi || '258', fileName: '', rawTokens: [], contacts: [], updatedAt: null };
      }
      sendJson(res, 200, { success: true, message: 'Lista de contactos PV removida.' });
      return;
    }

    // POST /api/trigger
    if (pathname === '/api/trigger' && method === 'POST') {
      let bodyText = '';
      req.on('data', chunk => { bodyText += chunk.toString(); });
      req.on('end', async () => {
        try {
          const body = JSON.parse(bodyText || '{}');

          if (body.action === 'setAutoResp') {
            if (syncManager.isMultiEnabled()) {
              coordinator.applyAutoRespToAll({ mode: body.mode, msg: body.msg });
            } else {
              mainBot.setAutoRespConfig({ mode: body.mode, msg: body.msg });
            }
            sendJson(res, 200, { success: true, autoRespMode: mainBot.autoRespMode, autoRespMsg: mainBot.autoRespMsg });
            return;
          }

          if (body.action === 'toggleRdb') {
            const next = !mainBot.rdbModeEnabled;
            const targets = syncManager.isMultiEnabled() ? coordinator.getBots() : [mainBot];
            for (const b of targets) {
              b.rdbModeEnabled = next;
              b.saveBotState();
            }
            sendJson(res, 200, { success: true, rdbModeEnabled: next });
            return;
          }

          if (body.action === 'process') {
            const targets = syncManager.isMultiEnabled() ? coordinator.getConnectedBots() : [mainBot];
            for (const b of targets) {
              setImmediate(() => b.processHybridQueue(b.rdbTargetJid || 'web@system'));
            }
            sendJson(res, 200, { success: true, message: 'Processamento iniciado' });
            return;
          }

          if (body.action === 'stop') {
            for (const b of coordinator.getBots()) {
              b.abortProcessing = true;
              b.isProcessing = false;
              b.queueManager.clearSchedule();
            }
            sendJson(res, 200, { success: true, message: 'Processamento interrompido' });
            return;
          }

          if (body.action === 'toggleMulti') {
            const multiEnabled = coordinator.toggleMulti();
            sendJson(res, 200, { success: true, multiEnabled });
            return;
          }

          if (body.action === 'toggleSicro') {
            const sicroRes = await coordinator.toggleSicro();
            sendJson(res, 200, { success: true, ...sicroRes });
            return;
          }

          if (body.action === 'syncNow') {
            const syncRes = await syncManager.syncAllBots(coordinator.getBots());
            sendJson(res, 200, { success: true, ...syncRes });
            return;
          }

          if (body.action === 'createBot') {
            const created = coordinator.createSecondaryBot(null);
            sendJson(res, 200, { success: true, botId: created.id, name: created.name });
            return;
          }

          if (body.action === 'setBotOwner') {
            const rawDigits = String(body.phoneNumber || '').replace(/\D/g, '').replace(/^00/, '');
            if (!body.botId || rawDigits.length < 7) {
              sendJson(res, 400, { success: false, error: 'Informe botId e número de telefone válido.' });
              return;
            }
            const normOwner = rawDigits.length <= 9
              ? normalizePhoneNumber(rawDigits, mainBot.pvContactsState.ddi || '258')
              : rawDigits;
            const updated = coordinator.setBotOwner(body.botId, normOwner);
            if (!updated) {
              sendJson(res, 404, { success: false, error: 'Bot secundário não encontrado.' });
              return;
            }
            sendJson(res, 200, { success: true, botId: updated.id, ownerNumbers: updated.ownerNumbers });
            return;
          }

          if (body.action === 'removeBot') {
            const removed = await coordinator.removeSecondaryBot(body.botId);
            sendJson(res, removed ? 200 : 404, removed
              ? { success: true, message: 'Bot removido com sucesso' }
              : { success: false, error: 'Bot não encontrado' });
            return;
          }

          if (body.action === 'broadcast' || body.action === 'broadcastAllBots') {
            const useAll = body.action === 'broadcastAllBots' || syncManager.isMultiEnabled();
            const msgTexto = (body.msg || '').trim();
            let mediaBuf = null;
            if (mainBot.divulgarMediaMeta.hasMedia && fs.existsSync(mainBot.divulgarMediaPath)) {
              mediaBuf = fs.readFileSync(mainBot.divulgarMediaPath);
            }
            if (!msgTexto && !mediaBuf) {
              sendJson(res, 400, { success: false, error: 'Insira uma mensagem ou anexe uma mídia.' });
              return;
            }

            if (useAll) {
              if (coordinator.getConnectedBots().length === 0) {
                sendJson(res, 400, { success: false, error: 'Nenhum bot conectado' });
                return;
              }
              setImmediate(() => {
                coordinator.runMultiGroupBroadcast({
                  text: msgTexto,
                  mediaBuffer: mediaBuf,
                  mediaType: mainBot.divulgarMediaMeta.mediaType,
                  mimeType: mainBot.divulgarMediaMeta.mimeType,
                  fileName: mainBot.divulgarMediaMeta.fileName
                });
              });
              sendJson(res, 200, { success: true, message: 'Divulgação Multi-Bot iniciada!' });
            } else {
              if (!mainBot.isConnected) {
                sendJson(res, 400, { success: false, error: 'Bot Principal desconectado' });
                return;
              }
              setImmediate(() => {
                mainBot.executeBroadcast({
                  text: msgTexto,
                  mediaBuffer: mediaBuf,
                  mediaType: mainBot.divulgarMediaMeta.mediaType,
                  mimeType: mainBot.divulgarMediaMeta.mimeType,
                  fileName: mainBot.divulgarMediaMeta.fileName
                });
              });
              sendJson(res, 200, { success: true, message: 'Divulgação iniciada no Bot Principal!' });
            }
            return;
          }

          if (body.action === 'stopBroadcast' || body.action === 'stopAllBroadcasts') {
            for (const b of coordinator.getBots()) {
              b.abortBroadcast = true;
              b.isBroadcasting = false;
              b.broadcastProgress.active = false;
            }
            sendJson(res, 200, { success: true, message: 'Divulgação cancelada' });
            return;
          }

          if (body.action === 'broadcastPv' || body.action === 'broadcastPvAllBots') {
            const useAll = body.action === 'broadcastPvAllBots' || syncManager.isMultiEnabled();
            const chosenDdi = String(body.ddi || mainBot.pvContactsState.ddi || '258').replace(/\D/g, '') || '258';
            const norm = mainBot.getNormalizedPvContacts(chosenDdi);
            if (norm.contacts.length === 0) {
              sendJson(res, 400, { success: false, error: 'Carregue primeiro um arquivo de contactos (.txt ou .csv).' });
              return;
            }

            const msgTexto = (body.msg || '').trim();
            let mediaBuf = null;
            if (mainBot.pvMediaMeta.hasMedia && fs.existsSync(mainBot.pvMediaPath)) {
              mediaBuf = fs.readFileSync(mainBot.pvMediaPath);
            }
            if (!msgTexto && !mediaBuf) {
              sendJson(res, 400, { success: false, error: 'Insira uma mensagem ou anexe uma mídia para disparar no PV.' });
              return;
            }

            mainBot.pvContactsState.ddi = chosenDdi;
            mainBot.pvContactsState.contacts = norm.contacts;
            mainBot.savePvContactsState();

            if (useAll) {
              if (coordinator.getConnectedBots().length === 0) {
                sendJson(res, 400, { success: false, error: 'Nenhum bot conectado' });
                return;
              }
              setImmediate(() => {
                coordinator.runMultiPvBroadcast({
                  text: msgTexto,
                  ddi: chosenDdi,
                  contacts: norm.contacts,
                  mediaBuffer: mediaBuf,
                  mediaType: mainBot.pvMediaMeta.mediaType,
                  mimeType: mainBot.pvMediaMeta.mimeType,
                  fileName: mainBot.pvMediaMeta.fileName
                });
              });
              sendJson(res, 200, { success: true, message: `Disparo PV Multi-Bot iniciado para ${norm.contacts.length} contactos!` });
            } else {
              if (!mainBot.isConnected) {
                sendJson(res, 400, { success: false, error: 'Bot Principal desconectado' });
                return;
              }
              setImmediate(() => {
                mainBot.executePvBroadcast({
                  text: msgTexto,
                  ddi: chosenDdi,
                  contacts: norm.contacts,
                  mediaBuffer: mediaBuf,
                  mediaType: mainBot.pvMediaMeta.mediaType,
                  mimeType: mainBot.pvMediaMeta.mimeType,
                  fileName: mainBot.pvMediaMeta.fileName
                });
              });
              sendJson(res, 200, { success: true, message: `Disparo PV iniciado para ${norm.contacts.length} contactos!` });
            }
            return;
          }

          if (body.action === 'stopPvBroadcast' || body.action === 'stopAllPvBroadcasts') {
            for (const b of coordinator.getBots()) {
              b.abortPvBroadcast = true;
              b.isPvBroadcasting = false;
              b.pvBroadcastProgress.active = false;
              b.pvBroadcastProgress.isPaused = false;
              b.pvBroadcastProgress.pauseRemainingSeconds = 0;
            }
            sendJson(res, 200, { success: true, message: 'Disparo PV cancelado' });
            return;
          }

          if (body.action === 'resetSession') {
            const targetBot = coordinator.bots.get(body.botId || 'main') || mainBot;
            await targetBot.resetSession();
            sendJson(res, 200, { success: true, message: `Sessão de ${targetBot.name} reiniciada!` });
            return;
          }

          if (body.action === 'requestPairingCode') {
            const targetBot = coordinator.bots.get(body.botId || 'main') || mainBot;
            const rawPhone = (body.phoneNumber || '').toString().replace(/\D/g, '');
            if (!rawPhone || rawPhone.length < 9) {
              sendJson(res, 400, { success: false, error: 'Número de telefone inválido com DDI.' });
              return;
            }
            if (targetBot.isConnected) {
              sendJson(res, 400, { success: false, error: 'Este bot já está conectado!' });
              return;
            }
            if (!targetBot.sock) {
              sendJson(res, 400, { success: false, error: 'Socket ainda iniciando. Tente em instantes.' });
              return;
            }

            try {
              targetBot.isRequestingPairing = true;
              targetBot.pairingCodeError = null;
              const code = await targetBot.sock.requestPairingCode(rawPhone);
              targetBot.latestPairingCode = code;
              targetBot.isRequestingPairing = false;
              sendJson(res, 200, { success: true, pairingCode: code });
            } catch (pErr) {
              targetBot.isRequestingPairing = false;
              targetBot.pairingCodeError = pErr.message;
              sendJson(res, 500, { success: false, error: pErr.message });
            }
            return;
          }

          sendJson(res, 400, { success: false, error: 'Ação inválida' });
        } catch (e) {
          sendJson(res, 500, { success: false, error: e.message });
        }
      });
      return;
    }

    // Dashboard HTML
    let stats = { total: 0, pending: 0, success: 0, failed: 0, rate_limited: 0 };
    try {
      stats = await getStats('main');
    } catch (e) {
      const p = mainBot.queueManager.getPendingItems().length;
      stats = { total: p, pending: p, success: 0, failed: 0, rate_limited: 0 };
    }

    const initialQrUrl = await getQrDataUrlCached(mainBot);
    const html = renderDashboardHtml({
      mainBot,
      stats,
      initialQrUrl,
      syncSummary: syncManager.getSummary()
    });
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  } catch (serverErr) {
    console.error('❌ Erro HTTP:', serverErr);
    try { sendJson(res, 500, { success: false, error: serverErr.message }); } catch (e) {}
  }
});

server.listen(PORT, '0.0.0.0', async () => {
  console.log(`🌐 Servidor Web & API REST rodando na porta ${PORT} (0.0.0.0)`);
  try {
    await initDb();
  } catch (err) {
    console.warn('⚠️ PostgreSQL offline na inicialização, usando fila local:', err.message);
  }
  await coordinator.startAll();
});

process.on('uncaughtException', (err) => {
  console.error('⚠️ [Process] Exceção não capturada interceptada:', err);
});

process.on('unhandledRejection', (reason) => {
  console.error('⚠️ [Process] Rejeição de Promise não tratada interceptada:', reason);
});
