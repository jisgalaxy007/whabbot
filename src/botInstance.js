import {
  makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  downloadMediaMessage,
  Browsers,
  fetchLatestBaileysVersion,
  getUrlInfo,
  extractUrlFromText
} from '@whiskeysockets/baileys';
import qrcodeTerminal from 'qrcode-terminal';
import QRCode from 'qrcode';
import pino from 'pino';
import fs from 'fs';
import path from 'path';
import cron from 'node-cron';

import { QueueManager } from './queueManager.js';
import { joinGroup } from './groupManager.js';
import { generateReport } from './reportManager.js';
import {
  extractInviteCodes,
  normalizePhoneNumber,
  extractContactsFromText,
  getRandomDelay,
  sleep,
  formatDate
} from './utils.js';
import {
  addLinks,
  getPendingLinks,
  getPendingCount,
  updateLinkStatus,
  deleteAllLinks,
  getStats
} from './database.js';

export const PV_BATCH_SIZE = 10;
export const PV_PAUSE_MS = 10 * 60 * 1000; // 10 minutos a cada 10 disparos
const AUTO_RESP_COOLDOWN_MS = 60 * 60 * 1000;

export function inferMimeAndType(filename, rawMime) {
  let mimeType = (rawMime || '').trim().toLowerCase();
  const ext = path.extname(filename || '').toLowerCase();

  if (!mimeType || mimeType === 'application/octet-stream') {
    if (['.mp4', '.mkv', '.webm', '.avi', '.mov', '.3gp'].includes(ext)) mimeType = 'video/mp4';
    else if (['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp'].includes(ext)) mimeType = 'image/jpeg';
    else if (['.mp3', '.ogg', '.wav', '.m4a', '.aac', '.opus'].includes(ext)) mimeType = 'audio/mp4';
    else if (ext === '.pdf') mimeType = 'application/pdf';
    else if (['.doc', '.docx'].includes(ext)) mimeType = 'application/msword';
    else if (['.xls', '.xlsx'].includes(ext)) mimeType = 'application/vnd.ms-excel';
    else if (['.zip', '.rar', '.7z'].includes(ext)) mimeType = 'application/zip';
    else if (['.txt'].includes(ext)) mimeType = 'text/plain';
    else mimeType = 'application/octet-stream';
  }

  let mediaType = 'document';
  if (mimeType.startsWith('image/')) mediaType = 'image';
  else if (mimeType.startsWith('video/')) mediaType = 'video';
  else if (mimeType.startsWith('audio/')) mediaType = 'audio';

  return { mimeType, mediaType };
}

export function parseMultipartBuffer(body, contentType) {
  const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  const boundary = boundaryMatch ? (boundaryMatch[1] || boundaryMatch[2]) : null;
  if (!boundary) return null;

  const boundaryBuf = Buffer.from('--' + boundary);
  let fileData = null;
  let filename = 'arquivo';
  let mimeType = 'application/octet-stream';
  const fields = {};

  let start = 0;
  while (start < body.length) {
    const idx = body.indexOf(boundaryBuf, start);
    if (idx === -1) break;
    const nextStart = idx + boundaryBuf.length;
    if (body[nextStart] === 45 && body[nextStart + 1] === 45) break;
    const headerEnd = body.indexOf(Buffer.from('\r\n\r\n'), nextStart);
    if (headerEnd === -1) break;
    const header = body.slice(nextStart + 2, headerEnd).toString();
    const dataStart = headerEnd + 4;
    const nextBoundary = body.indexOf(boundaryBuf, dataStart);
    const dataEnd = nextBoundary === -1 ? body.length : nextBoundary - 2;

    const nameMatch = header.match(/name=["']?([^"';\r\n]+)["']?/i);
    const fieldName = nameMatch ? nameMatch[1] : null;

    if (header.includes('filename=')) {
      fileData = body.slice(dataStart, dataEnd);
      const fnMatch = header.match(/filename=["']?([^"';\r\n]+)["']?/i);
      if (fnMatch && fnMatch[1]) filename = fnMatch[1].trim();
      const ctMatch = header.match(/Content-Type:\s*([^\r\n]+)/i);
      if (ctMatch && ctMatch[1]) mimeType = ctMatch[1].trim();
    } else if (fieldName) {
      fields[fieldName] = body.slice(dataStart, dataEnd).toString('utf-8');
    }

    start = nextBoundary === -1 ? body.length : nextBoundary;
  }

  return { fileData, filename, mimeType, fields };
}

export async function prepareTextMessageWithPreview(text, mentions = []) {
  const msgPayload = {
    text: text || '',
    mentions: mentions || []
  };

  try {
    const foundUrl = extractUrlFromText(text || '');
    if (foundUrl) {
      const urlInfo = await getUrlInfo(foundUrl);
      if (urlInfo && (urlInfo.title || urlInfo.description || urlInfo.jpegThumbnail)) {
        msgPayload.matchedText = urlInfo['matched-text'] || foundUrl;
        msgPayload.canonicalUrl = urlInfo['canonical-url'] || foundUrl;
        msgPayload.title = urlInfo.title || 'Link';
        msgPayload.description = urlInfo.description || '';
        if (urlInfo.jpegThumbnail) {
          msgPayload.jpegThumbnail = urlInfo.jpegThumbnail;
        }
      }
    }
  } catch (err) {}

  return msgPayload;
}

export async function sendUniversalMessage(sock, targetJid, {
  text = '',
  mediaBuffer = null,
  mediaType = null,
  mimeType = null,
  fileName = '',
  mentions = [],
  quoted = null,
  urlPreviewPayload = null
}) {
  const sendOpts = quoted ? { quoted } : {};

  if (mediaBuffer && mediaType === 'image') {
    await sock.sendMessage(targetJid, {
      image: mediaBuffer,
      caption: text || '',
      mentions,
      mimetype: mimeType || 'image/jpeg'
    }, sendOpts);
  } else if (mediaBuffer && mediaType === 'video') {
    await sock.sendMessage(targetJid, {
      video: mediaBuffer,
      caption: text || '',
      mentions,
      mimetype: mimeType || 'video/mp4'
    }, sendOpts);
  } else if (mediaBuffer && mediaType === 'audio') {
    await sock.sendMessage(targetJid, {
      audio: mediaBuffer,
      mimetype: mimeType || 'audio/mp4',
      ptt: true,
      mentions
    }, sendOpts);
    if (text) {
      const basePayload = urlPreviewPayload
        ? { ...urlPreviewPayload, mentions }
        : await prepareTextMessageWithPreview(text, mentions);
      await sock.sendMessage(targetJid, basePayload, sendOpts);
    }
  } else if (mediaBuffer && mediaType === 'document') {
    await sock.sendMessage(targetJid, {
      document: mediaBuffer,
      caption: text || '',
      fileName: fileName || 'documento.pdf',
      mimetype: mimeType || 'application/pdf',
      mentions
    }, sendOpts);
  } else {
    const basePayload = urlPreviewPayload
      ? { ...urlPreviewPayload, mentions }
      : await prepareTextMessageWithPreview(text, mentions);
    await sock.sendMessage(targetJid, basePayload, sendOpts);
  }
}

export function getMediaTypeLabel(mediaType) {
  if (mediaType === 'image') return '🖼️ Imagem';
  if (mediaType === 'video') return '📹 Vídeo';
  if (mediaType === 'audio') return '🎵 Áudio';
  if (mediaType === 'document') return '📄 Documento/PDF';
  return '📝 Texto';
}

export function inspectMessageMedia(msgContent) {
  if (!msgContent) return null;

  const img = msgContent.imageMessage || msgContent.viewOnceMessage?.message?.imageMessage || msgContent.viewOnceMessageV2?.message?.imageMessage;
  if (img) {
    return { mediaType: 'image', mimeType: img.mimetype || 'image/jpeg', fileName: 'imagem.jpg', dlMsg: { message: { imageMessage: img } } };
  }

  const vid = msgContent.videoMessage || msgContent.viewOnceMessage?.message?.videoMessage || msgContent.viewOnceMessageV2?.message?.videoMessage;
  if (vid) {
    return { mediaType: 'video', mimeType: vid.mimetype || 'video/mp4', fileName: 'video.mp4', dlMsg: { message: { videoMessage: vid } } };
  }

  const aud = msgContent.audioMessage;
  if (aud) {
    return { mediaType: 'audio', mimeType: aud.mimetype || 'audio/mp4', fileName: 'audio.ogg', dlMsg: { message: { audioMessage: aud } } };
  }

  const doc = msgContent.documentMessage || msgContent.documentWithCaptionMessage?.message?.documentMessage;
  if (doc) {
    const fn = doc.fileName || 'documento.pdf';
    const mt = doc.mimetype || 'application/pdf';
    const isTextContactDoc = mt.includes('text/plain') || mt.includes('text/csv') || fn.toLowerCase().endsWith('.txt') || fn.toLowerCase().endsWith('.csv');
    return { mediaType: 'document', mimeType: mt, fileName: fn, isTextContactDoc, dlMsg: { message: { documentMessage: doc } } };
  }

  return null;
}

function gerarMensagemAutoResposta(msgBase) {
  const emojis = ['✨', '🔥', '📌', '🚀', '📍', '⭐', '⚡', '💡', '✅', '📲', '🎯', '🛒', '💬', '🎁', '🔔', '📢'];
  const e1 = emojis[Math.floor(Math.random() * emojis.length)];
  const e2 = emojis[Math.floor(Math.random() * emojis.length)];
  const e3 = emojis[Math.floor(Math.random() * emojis.length)];

  const variacoes = [
    `${e1} ${msgBase}\n\n${e2} _Resposta automática_ ${e3}`,
    `${e2} ${msgBase}\n\n${e1} _Atendimento automático_`,
    `${msgBase}\n\n${e1}${e2} _Mensagem enviada automaticamente_ ${e3}`,
    `${e3} *Aviso:* ${msgBase}\n\n${e1} _Canal oficial_`
  ];

  return variacoes[Math.floor(Math.random() * variacoes.length)];
}

export class BotInstance {
  constructor({
    id,
    name,
    isMain = false,
    dataDir,
    authPath,
    ownerNumbers = [],
    creatorJid = null,
    config,
    syncManager,
    coordinator
  }) {
    this.id = id;
    this.name = name || id;
    this.isMain = Boolean(isMain);
    this.dataDir = path.resolve(dataDir);
    this.authPath = path.resolve(authPath);
    this.ownerNumbers = Array.isArray(ownerNumbers) ? [...ownerNumbers] : [];
    this.creatorJid = creatorJid || null;
    this.config = config;
    this.syncManager = syncManager;
    this.coordinator = coordinator;

    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }
    if (!fs.existsSync(this.authPath)) {
      fs.mkdirSync(this.authPath, { recursive: true });
    }

    this.queueManager = new QueueManager(path.join(this.dataDir, 'queue.json'));

    this.sock = null;
    this.isConnected = false;
    this.latestQR = null;
    this.latestPairingCode = null;
    this.pairingCodeError = null;
    this.isRequestingPairing = false;
    this.phoneNumber = '';
    this.destroyed = false;
    this.reconnectTimer = null;
    this.cronTask = null;

    this.qrSentCount = 0;
    this.qrCycleCount = 0;
    this.maxQrCycles = 2;
    this.qrStopped = false;
    this.isRegistered = false;
    this.pendingPairingPhone = null;
    this.awaitingOwnerNotified = false;
    this.pendingOwnerPrompts = new Map(); // Apenas no bot principal: creatorJid -> secondaryBotId

    this.isProcessing = false;
    this.abortProcessing = false;
    this.deletePendingMap = new Map();

    // Estado persistente do bot
    this.stateFilePath = path.join(this.dataDir, 'bot_state.json');
    const savedState = this.loadBotState();

    this.rdbModeEnabled = Boolean(savedState.rdbModeEnabled);
    this.rdbTargetJid = savedState.rdbTargetJid || null;

    // Auto-Responder
    this.autoRespMode = savedState.autoRespMode || 'off';
    this.autoRespMsg = savedState.autoRespMsg || 'Olá! Para mais informações, ofertas e catálogo completo de produtos, acesse o nosso grupo oficial do WhatsApp.';
    this.autoRespCooldowns = new Map();
    this.autoRespProcessing = false;
    this.autoRespQueue = [];

    this.autoRespMediaPath = path.join(this.dataDir, 'autoresp_media');
    this.autoRespMetaPath = path.join(this.dataDir, 'autoresp_media_meta.json');
    this.autoRespMediaMeta = this.loadMediaMeta(this.autoRespMetaPath, this.autoRespMediaPath);

    // Legado vídeo
    if (!this.autoRespMediaMeta.hasMedia && fs.existsSync(path.join(this.dataDir, 'autoresp_video.mp4'))) {
      try {
        fs.renameSync(path.join(this.dataDir, 'autoresp_video.mp4'), this.autoRespMediaPath);
        const size = fs.statSync(this.autoRespMediaPath).size;
        this.autoRespMediaMeta = { hasMedia: true, fileName: 'autoresp_video.mp4', mimeType: 'video/mp4', mediaType: 'video', size };
        fs.writeFileSync(this.autoRespMetaPath, JSON.stringify(this.autoRespMediaMeta, null, 2));
      } catch (e) {}
    }

    // Divulgação em Grupos
    this.divulgarMediaPath = path.join(this.dataDir, 'divulgar_media');
    this.divulgarMetaPath = path.join(this.dataDir, 'divulgar_media_meta.json');
    this.divulgarMediaMeta = this.loadMediaMeta(this.divulgarMetaPath, this.divulgarMediaPath);
    this.isBroadcasting = false;
    this.abortBroadcast = false;
    this.broadcastProgress = {
      active: false, total: 0, current: 0, success: 0, failed: 0,
      mediaType: 'text', message: '', startedAt: null
    };

    // Disparo em Massa PV
    this.pvContactsPath = path.join(this.dataDir, 'pv_contacts.json');
    this.pvContactsState = this.loadPvContactsState();
    this.pvMediaPath = path.join(this.dataDir, 'pv_media');
    this.pvMetaPath = path.join(this.dataDir, 'pv_media_meta.json');
    this.pvMediaMeta = this.loadMediaMeta(this.pvMetaPath, this.pvMediaPath);
    this.isPvBroadcasting = false;
    this.abortPvBroadcast = false;
    this.pvBroadcastProgress = {
      active: false, total: 0, current: 0, success: 0, failed: 0,
      ddi: '258', mediaType: 'text', message: '', isPaused: false,
      pauseRemainingSeconds: 0, startedAt: null
    };
  }

  loadBotState() {
    try {
      if (fs.existsSync(this.stateFilePath)) {
        return JSON.parse(fs.readFileSync(this.stateFilePath, 'utf-8'));
      }
    } catch (e) {}
    return {};
  }

  saveBotState() {
    try {
      fs.writeFileSync(this.stateFilePath, JSON.stringify({
        rdbModeEnabled: this.rdbModeEnabled,
        rdbTargetJid: this.rdbTargetJid,
        autoRespMode: this.autoRespMode,
        autoRespMsg: this.autoRespMsg
      }, null, 2), 'utf-8');
    } catch (e) {}
  }

  loadMediaMeta(metaPath, mediaPath) {
    const fallback = { hasMedia: false, fileName: '', mimeType: '', mediaType: '', size: 0 };
    try {
      if (fs.existsSync(metaPath)) {
        const parsed = { ...fallback, ...JSON.parse(fs.readFileSync(metaPath, 'utf-8')) };
        parsed.hasMedia = fs.existsSync(mediaPath);
        return parsed;
      }
    } catch (e) {}
    return fallback;
  }

  loadPvContactsState() {
    try {
      if (fs.existsSync(this.pvContactsPath)) {
        return { ddi: '258', fileName: '', rawTokens: [], contacts: [], updatedAt: null, ...JSON.parse(fs.readFileSync(this.pvContactsPath, 'utf-8')) };
      }
    } catch (e) {}
    return { ddi: '258', fileName: '', rawTokens: [], contacts: [], updatedAt: null };
  }

  savePvContactsState() {
    try {
      fs.writeFileSync(this.pvContactsPath, JSON.stringify(this.pvContactsState, null, 2), 'utf-8');
    } catch (e) {
      console.error(`❌ [${this.id}] Erro ao salvar contactos PV:`, e.message);
    }
  }

  getNormalizedPvContacts(ddiOverride = null) {
    const chosenDdi = String(ddiOverride || this.pvContactsState.ddi || '258').replace(/\D/g, '') || '258';
    const sourceList = (this.pvContactsState.rawTokens && this.pvContactsState.rawTokens.length > 0)
      ? this.pvContactsState.rawTokens
      : this.pvContactsState.contacts;
    const seen = new Set();
    const result = [];
    for (const token of sourceList || []) {
      const norm = normalizePhoneNumber(token, chosenDdi);
      if (norm && !seen.has(norm)) {
        seen.add(norm);
        result.push(norm);
      }
    }
    return { ddi: chosenDdi, contacts: result };
  }

  setAutoRespConfig({ mode, msg, mediaBuffer, mediaMeta }) {
    if (mode) this.autoRespMode = mode;
    if (msg !== undefined && msg !== '') this.autoRespMsg = msg;
    if (mediaBuffer && mediaMeta) {
      fs.writeFileSync(this.autoRespMediaPath, mediaBuffer);
      this.autoRespMediaMeta = { ...mediaMeta, hasMedia: true };
      fs.writeFileSync(this.autoRespMetaPath, JSON.stringify(this.autoRespMediaMeta, null, 2));
    }
    this.saveBotState();
  }

  isAuthorizedOwner(senderDigits) {
    if (!senderDigits) return false;
    if (this.ownerNumbers.length === 0) return false;
    return this.ownerNumbers.some((owner) => {
      const cleanOwner = String(owner).replace(/\D/g, '');
      if (!cleanOwner) return false;
      if (senderDigits === cleanOwner) return true;
      if (senderDigits.length >= 9 && cleanOwner.length >= 9) {
        return senderDigits.endsWith(cleanOwner) || cleanOwner.endsWith(senderDigits);
      }
      return false;
    });
  }

  async resolveSenderDigits(msg, senderJid) {
    let rawCandidate = msg.key?.participantAlt || msg.key?.remoteJidAlt || senderJid;
    if (String(rawCandidate).endsWith('@lid') && this.sock?.signalRepository?.lidMapping?.getPNForLID) {
      try {
        const pn = await this.sock.signalRepository.lidMapping.getPNForLID(rawCandidate);
        if (pn) rawCandidate = pn;
      } catch (e) {}
    }
    return String(rawCandidate || '').split('@')[0].split(':')[0].replace(/\D/g, '');
  }

  getDashboardUrl() {
    if (process.env.DASHBOARD_URL) return process.env.DASHBOARD_URL.replace(/\/+$/, '');
    const host = process.env.PUBLIC_HOST || '13.140.211.75';
    const port = process.env.PORT || 3005;
    return `http://${host}:${port}/`;
  }

  async notifyCreatorText(message) {
    const mainBot = this.coordinator?.getMainBot?.();
    if (!this.creatorJid || !mainBot?.isConnected || !mainBot?.sock) return false;
    try {
      await mainBot.sock.sendMessage(this.creatorJid, { text: message });
      return true;
    } catch (err) {
      console.error(`❌ Erro ao notificar criador no WhatsApp (${this.name}):`, err.message);
      return false;
    }
  }

  async sendQrToCreatorWithFallback(qr) {
    const mainBot = this.coordinator?.getMainBot?.();
    if (!this.creatorJid || !mainBot?.isConnected || !mainBot?.sock) return;
    if (this.qrSentCount >= 3) return;

    this.qrSentCount++;
    const attemptNum = this.qrSentCount;
    const caption =
      `📲 *QR Code — ${this.name}* (\`${this.id}\`) [${attemptNum}/3]\n\n` +
      `Escaneie com o WhatsApp secundário:\n*Aparelhos Conectados > Conectar um Aparelho*\n\n` +
      `💡 _Sem conseguir ler o QR? Envie \`/codigobot ${this.id} 258XXXXXXXXX\` para conectar por código de 8 dígitos._\n` +
      `_Após conectar, irei solicitar o número do dono autorizado deste bot._`;

    let qrBuffer = null;
    try {
      qrBuffer = await QRCode.toBuffer(qr, { width: 420, margin: 2 });
    } catch (bufErr) {
      console.error(`❌ Erro ao gerar buffer do QR para ${this.name}:`, bufErr.message);
    }

    if (qrBuffer) {
      for (let sendTry = 0; sendTry < 2; sendTry++) {
        try {
          await mainBot.sock.sendMessage(this.creatorJid, { image: qrBuffer, caption });
          return;
        } catch (qrErr) {
          console.error(`❌ Erro ao enviar QR no WhatsApp para ${this.name} (tentativa ${sendTry + 1}):`, qrErr.message);
          if (sendTry === 0) await sleep(1200);
        }
      }
    }

    // Fallback em texto quando o upload de mídia falhar no WhatsApp
    await this.notifyCreatorText(
      `⚠️ *${this.name}* (\`${this.id}\`): o QR Code foi gerado, mas o WhatsApp falhou temporariamente ao enviar a imagem [${attemptNum}/3].\n\n` +
      `• 🌐 Veja e escaneie pelo painel: ${this.getDashboardUrl()}\n` +
      `• 🔐 Ou conecte sem QR digitando:\n  \`/codigobot ${this.id} 258XXXXXXXXX\``
    );
  }

  async triggerPairingCodeDelivery(phoneDigits) {
    const cleanPhone = String(phoneDigits || '').replace(/\D/g, '').replace(/^00/, '');
    if (!cleanPhone || cleanPhone.length < 8) {
      return { success: false, error: 'Número inválido' };
    }
    if (this.isConnected) {
      return { success: false, error: 'Bot já conectado' };
    }
    if (!this.sock) {
      this.pendingPairingPhone = cleanPhone;
      return { success: true, queued: true };
    }

    try {
      this.isRequestingPairing = true;
      this.pairingCodeError = null;
      const code = await this.sock.requestPairingCode(cleanPhone);
      this.latestPairingCode = code;
      this.isRequestingPairing = false;

      if (!this.isMain) {
        await this.notifyCreatorText(
          `🔐 *Código de Pareamento — ${this.name}* (\`${this.id}\`)\n\n` +
          `• 📱 Número: *+${cleanPhone}*\n` +
          `• 🔑 Código: *\`${code}\`*\n\n` +
          `No WhatsApp secundário vá em:\n*Aparelhos Conectados > Conectar um Aparelho > Conectar com número de telefone* e digite o código acima.\n\n` +
          `_Após conectar, irei solicitar o número do dono autorizado deste bot._`
        );
      }
      return { success: true, pairingCode: code };
    } catch (err) {
      this.isRequestingPairing = false;
      this.pairingCodeError = err.message;
      if (!this.isMain) {
        await this.notifyCreatorText(
          `❌ Falha ao gerar código de pareamento para *${this.name}* (\`${this.id}\`): ${err.message}\n` +
          `Tente \`/reconectar ${this.id}\` ou acesse: ${this.getDashboardUrl()}`
        );
      }
      return { success: false, error: err.message };
    }
  }

  async start() {
    if (this.destroyed) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    console.log(`--------------------------------------------------`);
    console.log(`🚀 [${this.name}] Inicializando socket WhatsApp (${this.id})...`);

    if (!fs.existsSync(this.authPath)) {
      fs.mkdirSync(this.authPath, { recursive: true });
    }

    this.qrStopped = false;
    const { state, saveCreds } = await useMultiFileAuthState(this.authPath);
    this.isRegistered = Boolean(state.creds?.registered);

    let waVersion;
    try {
      const verInfo = await fetchLatestBaileysVersion();
      waVersion = verInfo?.version;
      if (waVersion && this.isMain) {
        console.log(`📡 Usando versão WhatsApp Web: ${waVersion.join('.')}`);
      }
    } catch (e) {}

    const sock = makeWASocket({
      logger: pino({ level: 'silent' }),
      printQRInTerminal: false,
      auth: state,
      ...(waVersion ? { version: waVersion } : {}),
      browser: Browsers.ubuntu('Chrome'),
      getUrlInfo: getUrlInfo
    });

    this.sock = sock;
    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
      if (this.destroyed) return;
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        this.latestQR = qr;
        this.isConnected = false;

        if (this.isMain) {
          console.log('\n📲 [Bot Principal] QR CODE DISPONÍVEL (Conecte na Dashboard ou via Pairing Code):\n');
          qrcodeTerminal.generate(qr, { small: true });
        } else if (this.pendingPairingPhone) {
          const phoneForCode = this.pendingPairingPhone;
          this.pendingPairingPhone = null;
          console.log(`🔐 [${this.name}] Solicitando código de pareamento para +${phoneForCode}...`);
          await this.triggerPairingCodeDelivery(phoneForCode);
        } else {
          console.log(`📲 [${this.name}] QR Code gerado para conexão secundária.`);
          await this.sendQrToCreatorWithFallback(qr);
        }
      }

      if (connection === 'close') {
        this.isConnected = false;
        this.latestQR = null;
        this.latestPairingCode = null;
        if (this.cronTask) {
          try { this.cronTask.stop(); } catch (e) {}
          this.cronTask = null;
        }

        if (this.destroyed) return;

        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const isLoggedOut = statusCode === DisconnectReason.loggedOut;

        console.log(`⚠️ [${this.name}] Conexão fechada. Motivo: ${lastDisconnect?.error?.message || 'Desconhecido'} [StatusCode: ${statusCode}]`);

        // Para bots secundários ainda NÃO pareados, limita a geração de QR para economizar recursos
        if (!this.isMain && !this.isRegistered) {
          this.qrCycleCount++;
          const stopNow =
            isLoggedOut ||
            statusCode === 401 ||
            statusCode === 403 ||
            this.qrCycleCount >= this.maxQrCycles;

          if (stopNow) {
            this.qrStopped = true;
            this.reconnectTimer = null;
            try {
              if (fs.existsSync(this.authPath)) {
                fs.rmSync(this.authPath, { recursive: true, force: true });
              }
            } catch (e) {}
            console.log(`🛑 [${this.name}] Limite de ciclos QR atingido (${this.qrCycleCount}/${this.maxQrCycles}). Geração pausada.`);
            await this.notifyCreatorText(
              `⏸️ *${this.name}* (\`${this.id}\`) pausado: o QR Code expirou sem leitura após *${this.qrCycleCount}* ciclo(s).\n\n` +
              `• 🔄 Para gerar novo QR: \`/reconectar ${this.id}\`\n` +
              `• 🔐 Para conectar com código de 8 dígitos: \`/codigobot ${this.id} 258XXXXXXXXX\`\n` +
              `• 🗑️ Para apagar este bot: \`/removerbot ${this.id}\``
            );
            return;
          }

          this.reconnectTimer = setTimeout(() => this.start(), 3000);
          return;
        }

        if (isLoggedOut || statusCode === 401 || statusCode === 403) {
          console.log(`🗑️ [${this.name}] Sessão encerrada. Limpando credenciais antigas...`);
          this.isRegistered = false;
          this.qrCycleCount = 0;
          this.qrSentCount = 0;
          try {
            if (fs.existsSync(this.authPath)) {
              fs.rmSync(this.authPath, { recursive: true, force: true });
            }
          } catch (e) {}
          this.reconnectTimer = setTimeout(() => this.start(), 2500);
        } else {
          this.reconnectTimer = setTimeout(() => this.start(), 4000);
        }
      } else if (connection === 'open') {
        this.isConnected = true;
        this.isRegistered = true;
        this.qrStopped = false;
        this.qrCycleCount = 0;
        this.latestQR = null;
        this.latestPairingCode = null;
        this.qrSentCount = 0;
        this.pendingPairingPhone = null;
        this.phoneNumber = sock.user?.id?.split(':')[0]?.split('@')[0] || '';

        console.log(`✅ [${this.name}] Conectado com sucesso! Número: +${this.phoneNumber || 'desconhecido'}`);

        // Se for bot secundário sem dono definido ainda, pede o número do dono no chat criador do Bot Principal
        if (!this.isMain && this.ownerNumbers.length === 0 && !this.awaitingOwnerNotified) {
          this.awaitingOwnerNotified = true;
          const mainBot = this.coordinator?.getMainBot?.();
          if (this.creatorJid && mainBot?.isConnected && mainBot?.sock) {
            mainBot.pendingOwnerPrompts.set(this.creatorJid, this.id);
            try {
              await mainBot.sock.sendMessage(this.creatorJid, {
                text: `✅ *${this.name} (+${this.phoneNumber}) conectado com sucesso!*\n\n👤 *Agora envie aqui o número do dono* que terá permissão para usar este bot no privado (com DDI, ex: \`258841234567\`):`
              });
            } catch (e) {}
          }
        }

        if (this.cronTask) {
          try { this.cronTask.stop(); } catch (e) {}
        }
        this.cronTask = cron.schedule('*/3 * * * *', () => {
          this.checkScheduledHybridQueue();
        });
      }
    });

    sock.ev.on('messages.upsert', async (m) => {
      await this.handleMessagesUpsert(m);
    });
  }

  async stop(deleteAllFiles = false) {
    this.destroyed = true;
    this.abortProcessing = true;
    this.abortBroadcast = true;
    this.abortPvBroadcast = true;
    this.isConnected = false;
    this.latestQR = null;

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.cronTask) {
      try { this.cronTask.stop(); } catch (e) {}
      this.cronTask = null;
    }
    if (this.sock) {
      try { this.sock.end(new Error('Bot encerrado')); } catch (e) {}
      this.sock = null;
    }
    if (deleteAllFiles && !this.isMain) {
      try {
        if (fs.existsSync(this.dataDir)) {
          fs.rmSync(this.dataDir, { recursive: true, force: true });
        }
      } catch (e) {}
    }
  }

  async resetSession(pairingPhone = null) {
    this.isConnected = false;
    this.isRegistered = false;
    this.qrStopped = false;
    this.qrCycleCount = 0;
    this.latestQR = null;
    this.latestPairingCode = null;
    this.qrSentCount = 0;
    this.pendingPairingPhone = pairingPhone ? String(pairingPhone).replace(/\D/g, '').replace(/^00/, '') : null;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.sock) {
      try { this.sock.end(new Error('Reset manual de sessão')); } catch (e) {}
    }
    try {
      if (fs.existsSync(this.authPath)) {
        fs.rmSync(this.authPath, { recursive: true, force: true });
      }
    } catch (e) {}
    this.destroyed = false;
    setTimeout(() => this.start(), 1500);
  }

  async processAutoRespQueue() {
    if (this.autoRespProcessing || this.autoRespQueue.length === 0) return;
    this.autoRespProcessing = true;

    while (this.autoRespQueue.length > 0) {
      const item = this.autoRespQueue.shift();
      if (!this.sock || !this.isConnected) continue;

      try {
        const { fromJid, isGroup, msgObj } = item;
        const textoUnico = gerarMensagemAutoResposta(this.autoRespMsg);
        let mentions = [];

        if (isGroup) {
          try {
            const metadata = await this.sock.groupMetadata(fromJid);
            mentions = metadata.participants ? metadata.participants.map(p => p.id) : [];
          } catch (e) {}
        }

        if (this.autoRespMediaMeta.hasMedia && fs.existsSync(this.autoRespMediaPath)) {
          const mediaBuffer = fs.readFileSync(this.autoRespMediaPath);
          const mime = (this.autoRespMediaMeta.mimeType || '').toLowerCase();
          const mType = mime.startsWith('video/') ? 'video'
                      : mime.startsWith('image/') ? 'image'
                      : mime.startsWith('audio/') ? 'audio'
                      : 'document';

          await sendUniversalMessage(this.sock, fromJid, {
            text: textoUnico,
            mediaBuffer,
            mediaType: mType,
            mimeType: mime,
            fileName: this.autoRespMediaMeta.fileName || 'arquivo',
            mentions: isGroup ? mentions : [],
            quoted: msgObj
          });
        } else {
          const textPayload = await prepareTextMessageWithPreview(textoUnico, isGroup ? mentions : []);
          await this.sock.sendMessage(fromJid, textPayload, { quoted: msgObj });
        }

        console.log(`🤖 [${this.name} Auto-Responder] Resposta enviada para ${fromJid} (${isGroup ? 'GP' : 'PV'})`);
      } catch (err) {
        console.error(`❌ [${this.name}] Erro Auto-Responder:`, err.message);
      }

      await sleep(Math.floor(Math.random() * 3000) + 5000);
    }

    this.autoRespProcessing = false;
  }

  async executeBroadcast({
    text = '',
    mediaBuffer = null,
    mediaType = null,
    mimeType = null,
    fileName = '',
    fromJid = null,
    sharedDispatchedGroupJids = null,
    silentStartEnd = false
  }) {
    if (this.isBroadcasting) {
      if (fromJid && !silentStartEnd) {
        await this.sock.sendMessage(fromJid, {
          text: `⚠️ [${this.name}] Já existe uma divulgação em andamento (${this.broadcastProgress.current}/${this.broadcastProgress.total}).`
        });
      }
      return { success: false, error: 'Divulgação já em andamento', total: 0, sucessos: 0, falhas: 0, skipped: 0 };
    }

    if (!this.sock || !this.isConnected) {
      if (fromJid && !silentStartEnd) {
        await this.sock.sendMessage(fromJid, { text: `⚠️ [${this.name}] WhatsApp não está conectado.` });
      }
      return { success: false, error: 'WhatsApp desconectado', total: 0, sucessos: 0, falhas: 0, skipped: 0 };
    }

    this.isBroadcasting = true;
    this.abortBroadcast = false;

    let allGroups = [];
    let openGroups = [];
    try {
      const groupsDict = await this.sock.groupFetchAllParticipating();
      allGroups = Object.values(groupsDict || {});
      openGroups = allGroups.filter(g => !g.announce);
    } catch (err) {
      console.error(`❌ [${this.name}] Erro ao buscar grupos:`, err.message);
      this.isBroadcasting = false;
      if (fromJid && !silentStartEnd) {
        await this.sock.sendMessage(fromJid, { text: `❌ Erro ao buscar lista de grupos: ${err.message}` });
      }
      return { success: false, error: err.message, total: 0, sucessos: 0, falhas: 0, skipped: 0 };
    }

    if (openGroups.length === 0) {
      this.isBroadcasting = false;
      if (fromJid && !silentStartEnd) {
        await this.sock.sendMessage(fromJid, {
          text: `⚠️ [${this.name}] Nenhum grupo com chat aberto encontrado (${allGroups.length} grupos no total).`
        });
      }
      return { success: false, error: 'Nenhum grupo aberto', total: 0, sucessos: 0, falhas: 0, skipped: 0 };
    }

    const mediaLabel = getMediaTypeLabel(mediaType);
    const urlPreviewPayload = text ? await prepareTextMessageWithPreview(text, []) : null;

    this.broadcastProgress = {
      active: true,
      total: openGroups.length,
      current: 0,
      success: 0,
      failed: 0,
      mediaType: mediaType || 'text',
      message: text || '',
      startedAt: new Date().toISOString()
    };

    if (fromJid && !silentStartEnd) {
      await this.sock.sendMessage(fromJid, {
        text: `🚀 *Iniciando Disparo de Divulgação (${this.name})!*\n\n` +
              `• Tipo: *${mediaLabel}*\n` +
              `• Grupos Abertos: *${openGroups.length}*\n` +
              `• Menção Invisível: *Ativada*\n` +
              `• Delay seguro: *3 segundos por grupo*\n\n` +
              `_O bot enviará um relatório final assim que concluir._`
      });
    }

    let sucessos = 0;
    let falhas = 0;
    let skipped = 0;

    for (let i = 0; i < openGroups.length; i++) {
      if (this.abortBroadcast) break;

      const group = openGroups[i];
      this.broadcastProgress.current = i + 1;

      // Se /sicro ativo e sharedDispatchedGroupJids passado (divgpbot), evita 2 bots postarem no mesmo grupo JID
      if (sharedDispatchedGroupJids && this.syncManager.isSicroEnabled()) {
        if (sharedDispatchedGroupJids.has(group.id)) {
          skipped++;
          console.log(`⏭️ [SICRO Divulgar - ${this.name}] Grupo "${group.subject || group.id}" já divulgado por outro bot.`);
          continue;
        }
        sharedDispatchedGroupJids.add(group.id);
      }

      try {
        const participants = group.participants ? group.participants.map(p => p.id) : [];
        await sendUniversalMessage(this.sock, group.id, {
          text,
          mediaBuffer,
          mediaType,
          mimeType,
          fileName,
          mentions: participants,
          urlPreviewPayload
        });

        sucessos++;
        this.broadcastProgress.success = sucessos;
        console.log(`📢 [${this.name}] (${i + 1}/${openGroups.length}) Enviado para "${group.subject || group.id}"`);
      } catch (e) {
        falhas++;
        this.broadcastProgress.failed = falhas;
        console.error(`❌ [${this.name}] Falha no grupo "${group.subject || group.id}": ${e.message}`);
      }

      if (i < openGroups.length - 1 && !this.abortBroadcast) {
        await sleep(3000);
      }
    }

    this.isBroadcasting = false;
    this.broadcastProgress.active = false;

    if (fromJid && !silentStartEnd) {
      try {
        await this.sock.sendMessage(fromJid, {
          text: `✅ *Divulgação Concluída (${this.name})!*\n\n` +
                `• Tipo: *${mediaLabel}*\n` +
                `• ✅ Sucessos: *${sucessos}*\n` +
                `• ❌ Falhas: *${falhas}*\n` +
                `• 📊 Total grupos abertos: *${openGroups.length}*`
        });
      } catch (e) {}
    }

    return { success: true, total: openGroups.length, sucessos, falhas, skipped };
  }

  async sendSinglePvContact({
    phone,
    text = '',
    mediaBuffer = null,
    mediaType = null,
    mimeType = null,
    fileName = '',
    urlPreviewPayload = null
  }) {
    if (this.syncManager.isSicroEnabled() && this.syncManager.isPvPhoneSent(phone)) {
      return { status: 'skipped' };
    }

    let targetJid = `${phone}@s.whatsapp.net`;
    try {
      let isRegistered = true;
      try {
        const waCheck = await this.sock.onWhatsApp(targetJid);
        if (Array.isArray(waCheck) && waCheck.length > 0) {
          if (waCheck[0].exists === false) {
            isRegistered = false;
          } else if (waCheck[0].jid) {
            targetJid = waCheck[0].jid;
          }
        }
      } catch (e) {}

      if (!isRegistered) {
        return { status: 'failed', reason: 'Sem WhatsApp' };
      }

      if (this.syncManager.isSicroEnabled()) {
        this.syncManager.markPvPhoneSent(phone, this.id);
      }

      await sendUniversalMessage(this.sock, targetJid, {
        text,
        mediaBuffer,
        mediaType,
        mimeType,
        fileName,
        mentions: [],
        urlPreviewPayload
      });

      return { status: 'success' };
    } catch (e) {
      return { status: 'failed', reason: e.message };
    }
  }

  async executePvBroadcast({
    text = '',
    ddi = '',
    contacts = null,
    mediaBuffer = null,
    mediaType = null,
    mimeType = null,
    fileName = '',
    fromJid = null,
    silentStartEnd = false
  }) {
    if (this.isPvBroadcasting) {
      if (fromJid && !silentStartEnd) {
        await this.sock.sendMessage(fromJid, {
          text: `⚠️ [${this.name}] Já existe um disparo PV em andamento (${this.pvBroadcastProgress.current}/${this.pvBroadcastProgress.total}). Use \`!pararpv\` para cancelar.`
        });
      }
      return { success: false, error: 'Disparo PV já em andamento', total: 0, sucessos: 0, falhas: 0, skipped: 0 };
    }

    if (!this.sock || !this.isConnected) {
      if (fromJid && !silentStartEnd) {
        await this.sock.sendMessage(fromJid, { text: `⚠️ [${this.name}] WhatsApp não está conectado.` });
      }
      return { success: false, error: 'WhatsApp desconectado', total: 0, sucessos: 0, falhas: 0, skipped: 0 };
    }

    const chosenDdi = String(ddi || this.pvContactsState.ddi || '258').replace(/\D/g, '') || '258';
    const rawList = Array.isArray(contacts) && contacts.length > 0
      ? contacts
      : this.getNormalizedPvContacts(chosenDdi).contacts;

    const normalizedContacts = [];
    const seen = new Set();
    for (const item of rawList) {
      const norm = normalizePhoneNumber(item, chosenDdi);
      if (norm && !seen.has(norm)) {
        seen.add(norm);
        normalizedContacts.push(norm);
      }
    }

    if (normalizedContacts.length === 0) {
      if (fromJid && !silentStartEnd) {
        await this.sock.sendMessage(fromJid, {
          text: `⚠️ [${this.name}] Nenhum contacto válido encontrado.\nEnvie \`.txt\` ou \`.csv\` com legenda \`!contatospv ${chosenDdi}\`.`
        });
      }
      return { success: false, error: 'Nenhum contacto na lista PV', total: 0, sucessos: 0, falhas: 0, skipped: 0 };
    }

    this.isPvBroadcasting = true;
    this.abortPvBroadcast = false;

    const mediaLabel = getMediaTypeLabel(mediaType);
    const urlPreviewPayload = text ? await prepareTextMessageWithPreview(text, []) : null;

    this.pvBroadcastProgress = {
      active: true,
      total: normalizedContacts.length,
      current: 0,
      success: 0,
      failed: 0,
      ddi: chosenDdi,
      mediaType: mediaType || 'text',
      message: text || '',
      isPaused: false,
      pauseRemainingSeconds: 0,
      startedAt: new Date().toISOString()
    };

    if (fromJid && !silentStartEnd) {
      await this.sock.sendMessage(fromJid, {
        text: `🚀 *Iniciando Disparo em Massa no Privado (${this.name})!*\n\n` +
              `• Tipo: *${mediaLabel}*\n` +
              `• DDI aplicado: *+${chosenDdi}*\n` +
              `• Total de contactos: *${normalizedContacts.length}*\n` +
              `• Regra Anti-Ban: *10 minutos de espera a cada ${PV_BATCH_SIZE} disparos*\n\n` +
              `_Use \`!pararpv\` caso deseje interromper._`
      });
    }

    let sucessos = 0;
    let falhas = 0;
    let skipped = 0;
    let sentSincePause = 0;

    for (let i = 0; i < normalizedContacts.length; i++) {
      if (this.abortPvBroadcast) break;

      const phone = normalizedContacts[i];
      this.pvBroadcastProgress.current = i + 1;

      // Se /sicro estiver ativo, ignora contacto que já recebeu disparo de algum bot
      if (this.syncManager.isSicroEnabled() && this.syncManager.isPvPhoneSent(phone)) {
        skipped++;
        console.log(`⏭️ [SICRO PV - ${this.name}] +${phone} já recebeu mensagem por outro bot. Ignorando.`);
        continue;
      }

      let targetJid = `${phone}@s.whatsapp.net`;
      let sentOk = false;

      try {
        let isRegistered = true;
        try {
          const waCheck = await this.sock.onWhatsApp(targetJid);
          if (Array.isArray(waCheck) && waCheck.length > 0) {
            if (waCheck[0].exists === false) {
              isRegistered = false;
            } else if (waCheck[0].jid) {
              targetJid = waCheck[0].jid;
            }
          }
        } catch (e) {}

        if (!isRegistered) {
          falhas++;
          this.pvBroadcastProgress.failed = falhas;
          console.log(`⏭️ [${this.name} PV] (${i + 1}/${normalizedContacts.length}) +${phone} sem WhatsApp.`);
        } else {
          // Marca no /sicro antes/ao enviar para evitar condição de corrida entre múltiplos bots
          if (this.syncManager.isSicroEnabled()) {
            this.syncManager.markPvPhoneSent(phone, this.id);
          }

          await sendUniversalMessage(this.sock, targetJid, {
            text,
            mediaBuffer,
            mediaType,
            mimeType,
            fileName,
            mentions: [],
            urlPreviewPayload
          });

          sucessos++;
          sentSincePause++;
          sentOk = true;
          this.pvBroadcastProgress.success = sucessos;
          console.log(`👤 [${this.name} PV] (${i + 1}/${normalizedContacts.length}) Enviado para +${phone}`);
        }
      } catch (e) {
        falhas++;
        this.pvBroadcastProgress.failed = falhas;
        console.error(`❌ [${this.name} PV] Falha ao enviar para +${phone}: ${e.message}`);
      }

      if (i < normalizedContacts.length - 1 && !this.abortPvBroadcast && sentOk) {
        if (sentSincePause >= PV_BATCH_SIZE) {
          sentSincePause = 0;
          const totalWaitSec = Math.floor(PV_PAUSE_MS / 1000);
          this.pvBroadcastProgress.isPaused = true;
          this.pvBroadcastProgress.pauseRemainingSeconds = totalWaitSec;

          console.log(`⏸️ [${this.name} PV] ${PV_BATCH_SIZE} disparos atingidos. Pausando 10 minutos...`);
          if (fromJid && !silentStartEnd) {
            try {
              await this.sock.sendMessage(fromJid, {
                text: `⏸️ *Pausa Anti-Ban de 10 minutos (${this.name})*\n\n• Progresso: *${i + 1}/${normalizedContacts.length}* (${sucessos} enviados, ${falhas} falhas)\n• Retomando em 10 minutos...`
              });
            } catch (e) {}
          }

          for (let sec = totalWaitSec; sec > 0; sec--) {
            if (this.abortPvBroadcast) break;
            this.pvBroadcastProgress.pauseRemainingSeconds = sec;
            await sleep(1000);
          }

          this.pvBroadcastProgress.isPaused = false;
          this.pvBroadcastProgress.pauseRemainingSeconds = 0;
        } else {
          const innerDelay = Math.floor(Math.random() * 3000) + 4000;
          for (let ms = 0; ms < innerDelay && !this.abortPvBroadcast; ms += 500) {
            await sleep(500);
          }
        }
      }
    }

    this.isPvBroadcasting = false;
    this.pvBroadcastProgress.active = false;
    this.pvBroadcastProgress.isPaused = false;
    this.pvBroadcastProgress.pauseRemainingSeconds = 0;

    if (fromJid && !silentStartEnd) {
      try {
        await this.sock.sendMessage(fromJid, {
          text: `${this.abortPvBroadcast ? '🛑 *Disparo PV Cancelado*' : '✅ *Disparo PV Concluído!*'}\n\n` +
                `• Bot: *${this.name}*\n` +
                `• Tipo: *${mediaLabel}*\n` +
                `• DDI: *+${chosenDdi}*\n` +
                `• ✅ Sucessos: *${sucessos}*\n` +
                `• ❌ Falhas: *${falhas}*\n` +
                (skipped > 0 ? `• ⏭️ Ignorados (SICRO): *${skipped}*\n` : '') +
                `• 📊 Total da lista: *${normalizedContacts.length}*`
        });
      } catch (e) {}
    }

    return { success: true, total: normalizedContacts.length, sucessos, falhas, skipped };
  }

  /**
   * Entra em um único link respeitando a trava /sicro caso ativada.
   */
  async safeJoinWithSicro(item) {
    if (this.syncManager.isSicroEnabled()) {
      if (this.syncManager.isGroupCodeClaimed(item.code)) {
        const owner = this.syncManager.getGroupCodeOwner(item.code);
        return {
          success: false,
          skippedSicro: true,
          reason: `Ignorado pelo SICRO (já atribuído a ${owner?.botId || 'outro bot'})`
        };
      }
      // Reivindica atomicamente antes de tentar
      this.syncManager.claimGroupCode(item.code, this.id, '', '');
    }

    const result = await joinGroup(this.sock, item.code);

    if (result.success) {
      if (this.syncManager.isSicroEnabled()) {
        this.syncManager.claimGroupCode(item.code, this.id, result.groupName, result.groupJid || '');
        if (result.groupJid) {
          this.syncManager.recordGroupJid(result.groupJid, this.id, result.groupName);
          this.syncManager.saveSyncState();
        }
      }
    } else if (this.syncManager.isSicroEnabled()) {
      // Libera caso não tenha entrado (ex: rate limit ou falha temporária)
      this.syncManager.releaseGroupCode(item.code);
    }

    return result;
  }

  async processHybridQueue(targetJid = null) {
    if (this.isProcessing || !this.sock || !this.isConnected) return;

    if (this.queueManager.isScheduledWaitActive()) {
      if (targetJid) {
        const nextRunStr = formatDate(this.queueManager.getNextScheduledRun());
        try {
          await this.sock.sendMessage(targetJid, {
            text: `⏳ *[${this.name}] Limite Temporário Ativo*\n\n• Próxima tentativa: *${nextRunStr}*`
          });
        } catch (e) {}
      }
      return;
    }

    let pendingLinks = [];
    let isUsingLocalFallback = false;

    try {
      pendingLinks = await getPendingLinks(this.id);
    } catch (err) {
      isUsingLocalFallback = true;
    }

    if (pendingLinks.length === 0) {
      const localItems = this.queueManager.getPendingItems();
      if (localItems.length > 0) {
        pendingLinks = localItems;
        isUsingLocalFallback = true;
      }
    }

    if (pendingLinks.length === 0) return;

    this.isProcessing = true;
    this.abortProcessing = false;
    console.log(`\n⚡ [${this.name}] Processando ${pendingLinks.length} links pendentes (${isUsingLocalFallback ? 'Local' : 'PostgreSQL'})...`);

    const batchResults = [];
    let limitReached = false;
    let scheduledNextRun = null;

    let lastJoinedOk = false;
    for (let i = 0; i < pendingLinks.length; i++) {
      if (this.abortProcessing || this.destroyed) {
        this.isProcessing = false;
        break;
      }

      const item = pendingLinks[i];

      if (i > 0 && lastJoinedOk) {
        const delayMs = getRandomDelay(this.config.minDelaySeconds, this.config.maxDelaySeconds);
        await sleep(delayMs);
      }
      lastJoinedOk = false;

      if (this.abortProcessing || this.destroyed) {
        this.isProcessing = false;
        break;
      }

      const result = await this.safeJoinWithSicro(item);

      if (result.skippedSicro) {
        try { await updateLinkStatus(item.code, 'success', 'SICRO (Outro Bot)', result.reason, this.id); } catch (e) {}
        this.queueManager.markProcessed(item.code, 'success', result.reason, 'SICRO (Outro Bot)');
        batchResults.push({ code: item.code, url: item.url, status: 'success', reason: result.reason, groupName: 'SICRO (Outro Bot)' });
        continue;
      }

      if (result.success) {
        lastJoinedOk = true;
        console.log(`   ✅ [${this.name}] Entrou: "${result.groupName}"`);
        try { await updateLinkStatus(item.code, 'success', result.groupName, result.reason || 'Entrada efetuada', this.id); } catch (e) {}
        this.queueManager.markProcessed(item.code, 'success', result.reason, result.groupName);
        batchResults.push({ code: item.code, url: item.url, status: 'success', reason: result.reason, groupName: result.groupName });
      } else if (result.isRateLimited) {
        console.log(`   ⚠️ [${this.name}] Rate Limit detectado. Pausando fila...`);
        try { await updateLinkStatus(item.code, 'rate_limited', result.groupName, result.reason, this.id); } catch (e) {}
        batchResults.push({ code: item.code, url: item.url, status: 'failed', reason: result.reason, groupName: result.groupName });
        limitReached = true;
        scheduledNextRun = this.queueManager.scheduleNextBatch(this.config.rescheduleHours);
        break;
      } else {
        try { await updateLinkStatus(item.code, 'failed', result.groupName, result.reason, this.id); } catch (e) {}
        this.queueManager.markProcessed(item.code, 'failed', result.reason, result.groupName);
        batchResults.push({ code: item.code, url: item.url, status: 'failed', reason: result.reason, groupName: result.groupName });
      }
    }

    let remainingPending = 0;
    try {
      remainingPending = await getPendingCount(this.id);
    } catch (e) {
      remainingPending = this.queueManager.getPendingItems().length;
    }

    if (targetJid && this.sock && this.isConnected) {
      const reportText = generateReport({
        results: batchResults,
        totalPending: remainingPending,
        nextRunTime: scheduledNextRun,
        limitReached: limitReached
      });
      try {
        await this.sock.sendMessage(targetJid, { text: `🤖 *Bot:* ${this.name}\n\n${reportText}` });
      } catch (e) {}
    }

    this.isProcessing = false;
  }

  async checkScheduledHybridQueue() {
    if (!this.rdbModeEnabled || !this.isConnected) return;

    // No Bot Principal com SICRO ou MULTI ativo, retoma a fila compartilhada mesmo sem rdbTargetJid (ex: envio via web/API)
    if (this.isMain && (this.syncManager.isSicroEnabled() || this.syncManager.isMultiEnabled())) {
      if (this.coordinator?.sharedGroupProcessing) return;
      let pendingCount = 0;
      try {
        pendingCount = await getPendingCount('main');
      } catch (e) {
        pendingCount = this.queueManager.getPendingItems().length;
      }
      if (pendingCount === 0) return;

      const hasAvailableBot = this.coordinator
        .getConnectedBots()
        .some((b) => !b.queueManager.isScheduledWaitActive());

      if (hasAvailableBot) {
        await this.coordinator.runSharedGroupQueueFromDb(this.rdbTargetJid || null);
      }
      return;
    }

    if (this.isProcessing) return;
    let pendingCount = 0;
    try {
      pendingCount = await getPendingCount(this.id);
    } catch (e) {
      pendingCount = this.queueManager.getPendingItems().length;
    }

    if (pendingCount > 0 && !this.queueManager.isScheduledWaitActive() && this.rdbTargetJid) {
      await this.processHybridQueue(this.rdbTargetJid);
    }
  }

  async handleMessagesUpsert(m) {
    try {
      if (m.type !== 'notify') return;
      const sock = this.sock;
      if (!sock) return;

      for (const msg of m.messages) {
        if (!msg.message) continue;
        if (msg.key.fromMe) continue;

        const fromJid = msg.key.remoteJid;
        const senderJid = msg.key.participant || msg.key.remoteJid;
        const isGroup = fromJid.endsWith('@g.us');

        const textContent =
          msg.message.conversation ||
          msg.message.extendedTextMessage?.text ||
          msg.message.documentMessage?.caption ||
          msg.message.documentWithCaptionMessage?.message?.documentMessage?.caption ||
          msg.message.imageMessage?.caption ||
          msg.message.videoMessage?.caption ||
          msg.message.buttonsResponseMessage?.selectedDisplayText ||
          msg.message.listResponseMessage?.title ||
          '';

        const trimmedText = textContent.trim();
        const lowerText = trimmedText.toLowerCase();
        const isAnyCommand = trimmedText.startsWith('!') || trimmedText.startsWith('.') || trimmedText.startsWith('/');

        // 0. Captura de resposta com número do dono após /criarbot (apenas no Bot Principal)
        if (this.isMain && !isGroup && this.pendingOwnerPrompts.has(fromJid) && !isAnyCommand) {
          let rawInput = trimmedText;
          if (!rawInput && msg.message.contactMessage?.vcard) {
            const telMatch = msg.message.contactMessage.vcard.match(/TEL[^:]*:([^\r\n]+)/i);
            if (telMatch) rawInput = telMatch[1];
          }
          const onlyDigits = String(rawInput || '').replace(/\D/g, '').replace(/^00/, '');
          if (onlyDigits.length >= 8 && onlyDigits.length <= 15) {
            const targetBotId = this.pendingOwnerPrompts.get(fromJid);
            const normalizedOwner = onlyDigits.length <= 9
              ? normalizePhoneNumber(onlyDigits, this.pvContactsState.ddi || '258')
              : onlyDigits;

            const updatedBot = this.coordinator?.setBotOwner?.(targetBotId, normalizedOwner);
            this.pendingOwnerPrompts.delete(fromJid);

            if (updatedBot) {
              await sock.sendMessage(fromJid, {
                text: `✅ *Dono configurado para ${updatedBot.name}!*\n\n` +
                      `• 👤 Número autorizado no PV: *+${normalizedOwner}*\n` +
                      `• 🤖 Bot conectado: *+${updatedBot.phoneNumber || 'conectado'}*\n\n` +
                      `Agora *+${normalizedOwner}* pode enviar qualquer comando (\`!menu\`, \`!entrar\`, \`!divulgar\`, \`!autoresp\`, etc.) no privado deste bot.`
              });
            } else {
              await sock.sendMessage(fromJid, { text: `⚠️ Bot secundário \`${targetBotId}\` não foi encontrado.` });
            }
            continue;
          }
        }

        // 🔥 AUTO-CAPTURA DE LINKS DE GRUPO EM MENSAGENS NORMAIS
        if (!isAnyCommand) {
          const autoLinks = extractInviteCodes(trimmedText);
          if (autoLinks.length > 0) {
            for (const item of autoLinks) {
              if (this.syncManager.isSicroEnabled() && this.syncManager.isGroupCodeClaimed(item.code)) {
                console.log(`   ⏭️ [SICRO Auto-Captura - ${this.name}] Grupo já atendido por outro bot: ${item.url}`);
                continue;
              }

              let jaExiste = false;
              try {
                const { addedCount } = await addLinks([item], this.id);
                if (addedCount === 0) jaExiste = true;
              } catch (e) {
                const localRes = this.queueManager.addToQueue([item], fromJid);
                if (localRes.addedCount === 0) jaExiste = true;
              }

              if (jaExiste) continue;

              const result = await this.safeJoinWithSicro(item);
              if (result.skippedSicro) {
                try { await updateLinkStatus(item.code, 'success', 'SICRO (Outro Bot)', result.reason, this.id); } catch (e) {}
                this.queueManager.markProcessed(item.code, 'success', result.reason, 'SICRO (Outro Bot)');
                continue;
              }

              if (result.success) {
                try { await updateLinkStatus(item.code, 'success', result.groupName, 'Auto-captura', this.id); } catch (e) {}
                this.queueManager.markProcessed(item.code, 'success', 'Auto-captura', result.groupName);
                if (!isGroup) {
                  await sock.sendMessage(fromJid, {
                    text: `✅ *[${this.name}] Entrei no Grupo!*\n\n• Grupo: *${result.groupName}*\n• Link: ${item.url}`
                  });
                }
              } else if (result.isRateLimited) {
                try { await updateLinkStatus(item.code, 'rate_limited', '', result.reason, this.id); } catch (e) {}
              } else {
                try { await updateLinkStatus(item.code, 'failed', '', result.reason, this.id); } catch (e) {}
                this.queueManager.markProcessed(item.code, 'failed', result.reason, '');
              }

              if (autoLinks.length > 1) {
                await sleep(getRandomDelay(this.config.minDelaySeconds, this.config.maxDelaySeconds));
              }
            }
          }
        }

        // 🤖 AUTO-RESPONDER INTELIGENTE (PV / GP / ALL)
        if (this.autoRespMode !== 'off' && !isAnyCommand) {
          const responder =
            this.autoRespMode === 'all' ||
            (this.autoRespMode === 'gp' && isGroup) ||
            (this.autoRespMode === 'pv' && !isGroup);

          if (responder) {
            const ultimoEnvio = this.autoRespCooldowns.get(fromJid) || 0;
            if (Date.now() - ultimoEnvio >= AUTO_RESP_COOLDOWN_MS) {
              this.autoRespCooldowns.set(fromJid, Date.now());
              this.autoRespQueue.push({ fromJid, isGroup, msgObj: msg });
              setImmediate(() => this.processAutoRespQueue());
            }
          }
        }

        // Filtro de permissões para comandos
        if (!isAnyCommand) continue;

        const senderDigits = await this.resolveSenderDigits(msg, senderJid);
        if (this.isMain) {
          const isMainAdmin =
            this.config.allowAllAdmins ||
            !this.config.adminJids ||
            this.config.adminJids.length === 0 ||
            this.config.adminJids.includes(senderDigits) ||
            this.config.adminJids.includes(senderJid);
          if (!isMainAdmin) continue;
        } else {
          // Bots secundários exigem que o comando venha do dono autorizado no privado (ou cadastrado no bot)
          if (this.ownerNumbers.length === 0) {
            if (!isGroup) {
              await sock.sendMessage(fromJid, {
                text: `⏳ *${this.name}* ainda aguarda que o dono autorizado seja definido no Bot Principal.`
              });
            }
            continue;
          }
          if (!this.isAuthorizedOwner(senderDigits)) {
            continue;
          }
        }

        // ---------------------------------------------------------
        // COMANDOS EXCLUSIVOS DO BOT PRINCIPAL (MULTI-BOT MANAGER)
        // ---------------------------------------------------------
        if (/^[!/.](criarbot)(?:\s|$)/i.test(lowerText)) {
          if (!this.isMain) {
            await sock.sendMessage(fromJid, {
              text: `⛔ *Apenas o Bot Principal* pode criar novos bots secundários.`
            });
            continue;
          }
          const rawArg = trimmedText.replace(/^[!/.]criarbot\s*/i, '').replace(/\D/g, '').replace(/^00/, '');
          const normPhone = rawArg.length >= 8
            ? (rawArg.length <= 9 ? normalizePhoneNumber(rawArg, this.pvContactsState.ddi || '258') : rawArg)
            : null;
          const created = this.coordinator.createSecondaryBot(fromJid, normPhone);
          await sock.sendMessage(fromJid, {
            text: normPhone
              ? `⏳ Criando *${created.name}* (\`${created.id}\`)...\n🔐 Gerando código de pareamento de 8 dígitos para *+${normPhone}*, aguarde alguns segundos!`
              : `⏳ Criando *${created.name}* (\`${created.id}\`)...\n📲 Gerando QR Code (máx. *2 ciclos / 3 envios*), aguarde alguns segundos!\n\n💡 _Se preferir parear por número sem QR, envie \`/codigobot ${created.id} 258XXXXXXXXX\`_`
          });
          continue;
        }

        if (/^[!/.](codigobot)(?:\s|$)/i.test(lowerText)) {
          if (!this.isMain) {
            await sock.sendMessage(fromJid, { text: `⛔ Apenas o Bot Principal pode parear bots secundários.` });
            continue;
          }
          const parts = trimmedText.replace(/^[!/.]codigobot\s*/i, '').trim().split(/\s+/);
          const targetId = parts[0];
          const rawPhone = (parts[1] || '').replace(/\D/g, '').replace(/^00/, '');
          if (!targetId || rawPhone.length < 8) {
            await sock.sendMessage(fromJid, { text: `⚠️ Uso: \`/codigobot bot_2 258841234567\`` });
            continue;
          }
          const targetBot = this.coordinator.bots.get(targetId);
          if (!targetBot || targetBot.isMain) {
            await sock.sendMessage(fromJid, { text: `❌ Bot secundário \`${targetId}\` não encontrado.` });
            continue;
          }
          if (targetBot.isConnected) {
            await sock.sendMessage(fromJid, { text: `✅ *${targetBot.name}* (\`${targetId}\`) já está conectado.` });
            continue;
          }
          const normPhone = rawPhone.length <= 9 ? normalizePhoneNumber(rawPhone, this.pvContactsState.ddi || '258') : rawPhone;
          targetBot.creatorJid = fromJid;
          this.syncManager.updateBotEntry(targetId, { creatorJid: fromJid });

          await sock.sendMessage(fromJid, {
            text: `🔐 Solicitando código de pareamento de 8 dígitos para *${targetBot.name}* (\`${targetId}\`) no número *+${normPhone}*...`
          });

          if (targetBot.sock && !targetBot.qrStopped) {
            await targetBot.triggerPairingCodeDelivery(normPhone);
          } else {
            await targetBot.resetSession(normPhone);
          }
          continue;
        }

        if (/^[!/.](reconectar|qr)(?:\s|$)/i.test(lowerText)) {
          if (!this.isMain) {
            await sock.sendMessage(fromJid, { text: `⛔ Apenas o Bot Principal pode reconectar bots secundários.` });
            continue;
          }
          const targetId = trimmedText.replace(/^[!/.](reconectar|qr)\s*/i, '').trim();
          if (!targetId || targetId === 'main') {
            await sock.sendMessage(fromJid, { text: `⚠️ Uso: \`/reconectar bot_2\`` });
            continue;
          }
          const targetBot = this.coordinator.bots.get(targetId);
          if (!targetBot || targetBot.isMain) {
            await sock.sendMessage(fromJid, { text: `❌ Bot secundário \`${targetId}\` não encontrado.` });
            continue;
          }
          if (targetBot.isConnected) {
            await sock.sendMessage(fromJid, { text: `✅ *${targetBot.name}* (\`${targetId}\`) já está conectado.` });
            continue;
          }
          targetBot.creatorJid = fromJid;
          this.syncManager.updateBotEntry(targetId, { creatorJid: fromJid });
          await sock.sendMessage(fromJid, {
            text: `🔄 Reiniciando conexão QR de *${targetBot.name}* (\`${targetId}\`)... Aguarde alguns segundos!`
          });
          await targetBot.resetSession();
          continue;
        }

        if (/^[!/.](bots|listarbots)(?:\s|$)/i.test(lowerText)) {
          if (!this.isMain) {
            await sock.sendMessage(fromJid, { text: `⛔ Comando disponível apenas no Bot Principal.` });
            continue;
          }
          const bots = this.coordinator.getBots();
          const syncSum = this.syncManager.getSummary();
          const lines = bots.map((b, idx) => {
            const st = b.isConnected
              ? `🟢 +${b.phoneNumber || 'online'}`
              : (b.qrStopped ? '⏸️ QR Pausado (`/reconectar`)' : (b.latestQR ? '🟡 Aguardando QR' : '🔴 Offline'));
            const owner = b.isMain ? 'Bot Mãe (Admin)' : (b.ownerNumbers.length > 0 ? `+${b.ownerNumbers.join(', +')}` : '⚠️ Sem dono');
            return `${idx + 1}. *${b.name}* (\`${b.id}\`)\n   • Status: ${st}\n   • Dono PV: ${owner}\n   • AutoResp: *${b.autoRespMode.toUpperCase()}*`;
          }).join('\n\n');

          await sock.sendMessage(fromJid, {
            text: `🤖 *LISTA DE BOTS (${bots.length})*\n\n${lines}\n\n` +
                  `⚡ Modo Multi-Bot (\`/multi\`): *${syncSum.multiEnabled ? 'ATIVADO' : 'DESATIVADO'}*\n` +
                  `🔄 Modo SICRO (\`/sicro\`): *${syncSum.sicroEnabled ? 'ATIVADO' : 'DESATIVADO'}*`
          });
          continue;
        }

        if (/^[!/.](donobot)(?:\s|$)/i.test(lowerText)) {
          if (!this.isMain) {
            await sock.sendMessage(fromJid, { text: `⛔ Apenas o Bot Principal pode alterar o dono de bots.` });
            continue;
          }
          const parts = trimmedText.replace(/^[!/.]donobot\s*/i, '').trim().split(/\s+/);
          const targetId = parts[0];
          const rawPhone = (parts[1] || '').replace(/\D/g, '').replace(/^00/, '');
          if (!targetId || rawPhone.length < 8) {
            await sock.sendMessage(fromJid, { text: `⚠️ Uso: \`/donobot bot_2 258841234567\`` });
            continue;
          }
          const normPhone = rawPhone.length <= 9 ? normalizePhoneNumber(rawPhone, this.pvContactsState.ddi || '258') : rawPhone;
          const updated = this.coordinator.setBotOwner(targetId, normPhone);
          if (!updated) {
            await sock.sendMessage(fromJid, { text: `❌ Bot \`${targetId}\` não encontrado.` });
          } else {
            await sock.sendMessage(fromJid, { text: `✅ Dono do *${updated.name}* atualizado para *+${normPhone}*!` });
          }
          continue;
        }

        if (/^[!/.](removerbot|deletarbot)(?:\s|$)/i.test(lowerText)) {
          if (!this.isMain) {
            await sock.sendMessage(fromJid, { text: `⛔ Apenas o Bot Principal pode remover bots secundários.` });
            continue;
          }
          const targetId = trimmedText.replace(/^[!/.](removerbot|deletarbot)\s*/i, '').trim();
          if (!targetId || targetId === 'main') {
            await sock.sendMessage(fromJid, { text: `⚠️ Informe o ID do bot secundário (ex: \`/removerbot bot_2\`).` });
            continue;
          }
          const removed = await this.coordinator.removeSecondaryBot(targetId);
          await sock.sendMessage(fromJid, {
            text: removed ? `🗑️ Bot \`${targetId}\` desconectado e removido com sucesso!` : `❌ Bot \`${targetId}\` não encontrado.`
          });
          continue;
        }

        if (/^[!/.](sicro)(?:\s|$)/i.test(lowerText)) {
          if (!this.isMain) {
            await sock.sendMessage(fromJid, { text: `⛔ Apenas o Bot Principal controla o modo \`/sicro\`.` });
            continue;
          }
          const result = await this.coordinator.toggleSicro(fromJid);
          if (result.sicroEnabled) {
            await sock.sendMessage(fromJid, {
              text: `🔄 *Modo SICRO ATIVADO!*\n\n` +
                    `• 🤖 Bots verificados: *${result.botsScanned}*\n` +
                    `• 🔗 Links sincronizados: *${result.syncedGroupCodesCount}*\n` +
                    `• 👥 Grupos sincronizados: *${result.syncedGroupJidsCount}*\n` +
                    `• 👤 Contactos PV já disparados: *${result.syncedPvPhonesCount}*\n\n` +
                    `_Se qualquer bot já tiver entrado em um grupo ou enviado PV para um contacto, os demais bots irão ignorar automaticamente para evitar duplicação._`
            });
          } else {
            await sock.sendMessage(fromJid, {
              text: `⏹️ *Modo SICRO DESATIVADO.*\nOs bots voltaram a operar listas de forma independente.`
            });
          }
          continue;
        }

        if (/^[!/.](multi)(?:\s|$)/i.test(lowerText)) {
          if (!this.isMain) {
            await sock.sendMessage(fromJid, { text: `⛔ Apenas o Bot Principal controla o modo \`/multi\`.` });
            continue;
          }
          const state = this.coordinator.toggleMulti();
          const connectedCount = this.coordinator.getConnectedBots().length;
          await sock.sendMessage(fromJid, {
            text: state
              ? `⚡ *Modo MULTI-BOT ATIVADO!*\n\n• Bots conectados agora: *${connectedCount}*\n_Qualquer comando de configuração/ação enviado aqui (ex: \`!autoresgp\`, \`!autoresp\`, \`!entrar\`, \`!divulgar\`, \`!contatospv\`, \`!divulgarpv\`, \`!delete\`) será aplicado em TODOS os bots simultaneamente!_`
              : `⏹️ *Modo MULTI-BOT DESATIVADO.*\n_Os comandos enviados aqui voltam a atuar apenas no Bot Principal._`
          });
          continue;
        }

        if (/^[!/.](divgpbot)(?:\s|$)/i.test(lowerText)) {
          if (!this.isMain) {
            await sock.sendMessage(fromJid, { text: `⛔ Use \`!divulgar\` no bot secundário ou \`!divgpbot\` no Bot Principal.` });
            continue;
          }
          const directInfo = inspectMessageMedia(msg.message);
          const quotedMsg = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
          const mediaInfo = directInfo || inspectMessageMedia(quotedMsg);
          const msgTexto = trimmedText.replace(/^[!/.]divgpbot\s*/i, '').trim();

          if (!msgTexto && !mediaInfo) {
            await sock.sendMessage(fromJid, {
              text: `⚠️ *Uso do Multi-Bot Grupos (\`!divgpbot\`):*\n\nEnvie texto, imagem, vídeo, áudio ou PDF com \`!divgpbot Sua mensagem\` para divulgar usando **todos os bots conectados** simultaneamente nos grupos de cada um!`
            });
            continue;
          }

          let mediaBuffer = null;
          if (mediaInfo) {
            try {
              mediaBuffer = await downloadMediaMessage(mediaInfo.dlMsg, 'buffer', {}, { logger: pino({ level: 'silent' }), reconnect: sock.type });
            } catch (dlErr) {
              await sock.sendMessage(fromJid, { text: `❌ Falha ao baixar anexo: ${dlErr.message}` });
              continue;
            }
          }

          setImmediate(() => {
            this.coordinator.runMultiGroupBroadcast({
              text: msgTexto,
              mediaBuffer,
              mediaType: mediaInfo ? mediaInfo.mediaType : null,
              mimeType: mediaInfo ? mediaInfo.mimeType : null,
              fileName: mediaInfo ? mediaInfo.fileName : '',
              fromJid
            });
          });
          continue;
        }

        if (/^[!/.](divpvbot)(?:\s|$)/i.test(lowerText)) {
          if (!this.isMain) {
            await sock.sendMessage(fromJid, { text: `⛔ Use \`!divulgarpv\` no bot secundário ou \`!divpvbot\` no Bot Principal.` });
            continue;
          }
          const parsedPv = await this.parsePvCommandPayload(msg, trimmedText, /^[!/.]divpvbot\s*/i, fromJid);
          if (!parsedPv || parsedPv.handledOnly) continue;

          setImmediate(() => {
            this.coordinator.runMultiPvBroadcast({
              text: parsedPv.msgTexto,
              ddi: parsedPv.chosenDdi,
              contacts: parsedPv.contacts,
              mediaBuffer: parsedPv.mediaBuffer,
              mediaType: parsedPv.mediaType,
              mimeType: parsedPv.mimeType,
              fileName: parsedPv.fileName,
              fromJid
            });
          });
          continue;
        }

        // ---------------------------------------------------------
        // COMANDO: !menu / !ajuda / !help
        // ---------------------------------------------------------
        if (/^[!/.](menu|ajuda|help)(?:\s|$)/i.test(lowerText)) {
          let stats = { total: 0, pending: 0, success: 0, failed: 0, rate_limited: 0 };
          try {
            stats = await getStats(this.id);
          } catch (e) {
            const pending = this.queueManager.getPendingItems().length;
            stats = { total: pending, pending, success: 0, failed: 0, rate_limited: 0 };
          }
          const pvNorm = this.getNormalizedPvContacts();
          const syncSum = this.syncManager.getSummary();

          const multiSection = this.isMain
            ? `\n🤖 *Multi-Bot (Bot Principal):*\n` +
              `• \`/criarbot [num]\` : Cria bot secundário (QR ou código).\n` +
              `• \`/codigobot <id> <num>\` : Conecta bot com código de 8 dígitos.\n` +
              `• \`/reconectar <id>\` : Gera novo ciclo QR se expirado.\n` +
              `• \`/bots\` : Lista todos os bots conectados e donos.\n` +
              `• \`/donobot <id> <num>\` : Altera o dono de um bot.\n` +
              `• \`/removerbot <id>\` : Remove um bot secundário.\n` +
              `• \`/sicro\` : Sincroniza grupos/PV (*${syncSum.sicroEnabled ? 'ATIVADO' : 'OFF'}*).\n` +
              `• \`/multi\` : Comandos replicados em todos bots (*${syncSum.multiEnabled ? 'ATIVADO' : 'OFF'}*).\n` +
              `• \`!divgpbot <msg>\` : Divulga nos grupos de TODOS os bots.\n` +
              `• \`!divpvbot <dd> <msg>\` : Dispara PV usando TODOS os bots em fila.\n`
            : '';

          const menuText = `🤖 *WHABOT (${this.name}) - MENU*

📥 *Entrada em Grupos:*
• \`!entrar <links>\` : Cadastra links (ou .txt) e entra rapidamente.
• \`!entrar db\` : Processa pendentes no Banco/Fila.
• \`!entrar rdb\` : Alterna modo Tempo Real (*${this.rdbModeEnabled ? 'ON' : 'OFF'}*).

📢 *Divulgação em Grupos:*
• \`!divulgar <msg>\` : Dispara para grupos abertos com menção invisível.
• \`!tagall <msg>\` : Marca todos do grupo atual.

👤 *Disparo em Massa PV:*
• \`!contatospv <dd>\` (.txt/.csv) : Carrega lista com DDI.
• \`!divulgarpv <dd> <msg>\` : Dispara no PV (pausa 10m a cada 10).
• \`!pararpv\` : Cancela disparo PV.
_Lista PV:_ *${pvNorm.contacts.length} contactos* (DDI *+${pvNorm.ddi}*)

🤖 *Auto-Responder:*
• \`!autoresgp <msg>\` / \`!autorespv <msg>\` / \`!autoresall <msg>\` / \`!autoresoff\`
• \`!autoresp <off|pv|gp|all> <msg>\`
_Status:_ *${this.autoRespMode.toUpperCase()}*
${multiSection}
📊 *Estatísticas (${this.name}):*
• Pendentes: *${stats.pending}* | Sucessos: *${stats.success}* | Falhas: *${stats.failed}* | Total: *${stats.total}*

🗑️ *Limpeza:* \`!delete\` -> \`!confirmar delete\``;

          await sock.sendMessage(fromJid, { text: menuText });
          continue;
        }

        // ---------------------------------------------------------
        // COMANDO: !status / !stats
        // ---------------------------------------------------------
        if (/^[!/.](status|stats)(?:\s|$)/i.test(lowerText)) {
          let stats = { total: 0, pending: 0, success: 0, failed: 0, rate_limited: 0 };
          try {
            stats = await getStats(this.id);
          } catch (e) {
            const pending = this.queueManager.getPendingItems().length;
            stats = { total: pending, pending, success: 0, failed: 0, rate_limited: 0 };
          }

          let extra = '';
          if (this.isMain && this.syncManager.isMultiEnabled()) {
            const bots = this.coordinator.getBots().filter(b => !b.isMain);
            if (bots.length > 0) {
              extra = `\n\n🤖 *Bots Secundários:*\n` + bots.map(b => `• ${b.name}: ${b.isConnected ? '🟢 Online' : '🔴 Offline'} (AutoResp: ${b.autoRespMode})`).join('\n');
            }
          }

          await sock.sendMessage(fromJid, {
            text: `📊 *ESTATÍSTICAS (${this.name})*\n\n` +
                  `• ⏳ Pendentes: *${stats.pending}*\n` +
                  `• ✅ Sucessos: *${stats.success}*\n` +
                  `• ❌ Falhas: *${stats.failed}*\n` +
                  `• 🛑 Limite Temporário: *${stats.rate_limited}*\n` +
                  `• 📁 Total: *${stats.total}*\n\n` +
                  `⚡ RDB: *${this.rdbModeEnabled ? 'ON' : 'OFF'}* | AutoResp: *${this.autoRespMode.toUpperCase()}*` +
                  extra
          });
          continue;
        }

        // ---------------------------------------------------------
        // COMANDO: !delete & !confirmar delete
        // ---------------------------------------------------------
        if (/^[!/.]confirmar delete$/i.test(lowerText)) {
          const limitTime = this.deletePendingMap.get(fromJid);
          if (limitTime && Date.now() <= limitTime) {
            this.deletePendingMap.delete(fromJid);
            const botsTarget = (this.isMain && this.syncManager.isMultiEnabled())
              ? this.coordinator.getBots()
              : [this];
            for (const target of botsTarget) {
              try { await deleteAllLinks(target.id); } catch (e) {}
              target.queueManager.clearAll();
            }
            await sock.sendMessage(fromJid, {
              text: `🗑️ *Banco de Dados e Fila Limpos!*\n${botsTarget.length > 1 ? `Aplicado em *${botsTarget.length} bots* (Modo Multi).` : ''}`
            });
          } else {
            this.deletePendingMap.delete(fromJid);
            await sock.sendMessage(fromJid, { text: `⚠️ Solicitação expirada. Envie \`!delete\` novamente.` });
          }
          continue;
        }

        if (/^[!/.](delete|deletar db)$/i.test(lowerText)) {
          this.deletePendingMap.set(fromJid, Date.now() + 60000);
          await sock.sendMessage(fromJid, {
            text: `⚠️ *Confirmação de Exclusão*\nEnvie \`!confirmar delete\` em até *60 segundos* para apagar os links.`
          });
          continue;
        }

        // ---------------------------------------------------------
        // COMANDO: !entrar rdb
        // ---------------------------------------------------------
        if (/^[!/.]entrar rdb$/i.test(lowerText)) {
          const nextRdb = !this.rdbModeEnabled;
          const botsTarget = (this.isMain && this.syncManager.isMultiEnabled())
            ? this.coordinator.getBots()
            : [this];

          for (const target of botsTarget) {
            target.rdbModeEnabled = nextRdb;
            target.rdbTargetJid = fromJid;
            target.saveBotState();
          }

          await sock.sendMessage(fromJid, {
            text: nextRdb
              ? `⚡ *Modo Real-Time DB (RDB) ATIVADO!* (${botsTarget.length} bot(s))`
              : `⏹️ *Modo Real-Time DB (RDB) DESATIVADO.* (${botsTarget.length} bot(s))`
          });

          if (nextRdb) {
            for (const target of botsTarget) {
              if (target.isConnected) {
                setImmediate(() => target.processHybridQueue(fromJid));
              }
            }
          }
          continue;
        }

        // ---------------------------------------------------------
        // COMANDO: !tagall / !mencionar / !marcar
        // ---------------------------------------------------------
        if (/^[!/.](tagall|mencionar|marcar)(?:\s|$)/i.test(lowerText)) {
          const msgTexto = trimmedText.replace(/^[!/.](tagall|mencionar|marcar)\s*/i, '').trim();
          if (!msgTexto) {
            await sock.sendMessage(fromJid, { text: `⚠️ Uso: \`!tagall Sua mensagem aqui\`` });
            continue;
          }
          if (!isGroup) {
            await sock.sendMessage(fromJid, { text: `⚠️ Use este comando dentro de um grupo.` });
            continue;
          }
          try {
            const metadata = await sock.groupMetadata(fromJid);
            const participants = metadata.participants.map(p => p.id);
            const payload = await prepareTextMessageWithPreview(msgTexto, participants);
            await sock.sendMessage(fromJid, payload);
          } catch (err) {
            await sock.sendMessage(fromJid, { text: `❌ Falha: ${err.message}` });
          }
          continue;
        }

        // ---------------------------------------------------------
        // COMANDO: !contatospv / !listapv
        // ---------------------------------------------------------
        if (/^[!/.](contatospv|listapv)(?:\s|$)/i.test(lowerText)) {
          const rest = trimmedText.replace(/^[!/.](contatospv|listapv)\s*/i, '').trim();
          const ddiMatch = rest.match(/^(\d{1,3})(?:\s+|$)/);
          const chosenDdi = ddiMatch ? ddiMatch[1] : (this.pvContactsState.ddi || '258');
          const textBodyAfterDdi = ddiMatch ? rest.slice(ddiMatch[0].length).trim() : rest;

          const directMedia = inspectMessageMedia(msg.message);
          const quotedMsg = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
          const quotedMedia = inspectMessageMedia(quotedMsg);
          const contactDoc = (directMedia?.isTextContactDoc) ? directMedia : (quotedMedia?.isTextContactDoc ? quotedMedia : null);

          let rawContactsText = '';
          let sourceFileName = 'mensagem';

          if (contactDoc) {
            try {
              const buf = await downloadMediaMessage(contactDoc.dlMsg, 'buffer', {}, { logger: pino({ level: 'silent' }), reconnect: sock.type });
              rawContactsText = buf.toString('utf-8');
              sourceFileName = contactDoc.fileName || 'contatos.txt';
            } catch (dlErr) {
              await sock.sendMessage(fromJid, { text: `❌ Falha ao baixar arquivo: ${dlErr.message}` });
              continue;
            }
          } else {
            const quotedText = quotedMsg?.conversation || quotedMsg?.extendedTextMessage?.text || '';
            rawContactsText = textBodyAfterDdi || quotedText;
          }

          if (!rawContactsText) {
            const currentNorm = this.getNormalizedPvContacts();
            await sock.sendMessage(fromJid, {
              text: `📋 *Carregar Contactos PV:*\nEnvie \`.txt\` ou \`.csv\` com legenda \`!contatospv 258\`.\n_Lista atual:_ *${currentNorm.contacts.length}* (DDI *+${currentNorm.ddi}*)`
            });
            continue;
          }

          const { rawTokens, contacts } = extractContactsFromText(rawContactsText, chosenDdi);
          if (contacts.length === 0) {
            await sock.sendMessage(fromJid, { text: `⚠️ Nenhum número válido encontrado.` });
            continue;
          }

          const botsTarget = (this.isMain && this.syncManager.isMultiEnabled())
            ? this.coordinator.getBots()
            : [this];

          for (const target of botsTarget) {
            target.pvContactsState = { ddi: chosenDdi, fileName: sourceFileName, rawTokens, contacts, updatedAt: new Date().toISOString() };
            target.savePvContactsState();
          }

          const preview = contacts.slice(0, 5).map(n => `+${n}`).join('\n');
          await sock.sendMessage(fromJid, {
            text: `✅ *Lista PV Carregada (${botsTarget.length} bot(s))!*\n• 📁 Arquivo: *${sourceFileName}*\n• 🌍 DDI: *+${chosenDdi}*\n• 👥 Total: *${contacts.length}*\n\n*Exemplos:*\n${preview}`
          });
          continue;
        }

        // ---------------------------------------------------------
        // COMANDO: !pararpv / !stoppv
        // ---------------------------------------------------------
        if (/^[!/.](pararpv|stoppv|cancelarpv)(?:\s|$)/i.test(lowerText)) {
          const botsTarget = (this.isMain && this.syncManager.isMultiEnabled())
            ? this.coordinator.getBots()
            : [this];

          let stoppedCount = 0;
          for (const target of botsTarget) {
            if (target.isPvBroadcasting) {
              target.abortPvBroadcast = true;
              target.isPvBroadcasting = false;
              target.pvBroadcastProgress.active = false;
              target.pvBroadcastProgress.isPaused = false;
              target.pvBroadcastProgress.pauseRemainingSeconds = 0;
              stoppedCount++;
            }
          }
          await sock.sendMessage(fromJid, {
            text: stoppedCount > 0 ? `🛑 Disparo PV cancelado em *${stoppedCount}* bot(s)!` : `ℹ️ Nenhum disparo PV em andamento.`
          });
          continue;
        }

        // ---------------------------------------------------------
        // COMANDO: !divulgarpv / !dispararpv / !broadcastpv
        // ---------------------------------------------------------
        if (/^[!/.](divulgarpv|dispararpv|broadcastpv)(?:\s|$)/i.test(lowerText)) {
          const parsedPv = await this.parsePvCommandPayload(msg, trimmedText, /^[!/.](divulgarpv|dispararpv|broadcastpv)\s*/i, fromJid);
          if (!parsedPv || parsedPv.handledOnly) continue;

          if (this.isMain && this.syncManager.isMultiEnabled()) {
            setImmediate(() => {
              this.coordinator.runMultiPvBroadcast({
                text: parsedPv.msgTexto,
                ddi: parsedPv.chosenDdi,
                contacts: parsedPv.contacts,
                mediaBuffer: parsedPv.mediaBuffer,
                mediaType: parsedPv.mediaType,
                mimeType: parsedPv.mimeType,
                fileName: parsedPv.fileName,
                fromJid
              });
            });
          } else {
            setImmediate(() => {
              this.executePvBroadcast({
                text: parsedPv.msgTexto,
                ddi: parsedPv.chosenDdi,
                contacts: parsedPv.contacts,
                mediaBuffer: parsedPv.mediaBuffer,
                mediaType: parsedPv.mediaType,
                mimeType: parsedPv.mimeType,
                fileName: parsedPv.fileName,
                fromJid
              });
            });
          }
          continue;
        }

        // ---------------------------------------------------------
        // COMANDO: !divulgar / !broadcast
        // ---------------------------------------------------------
        if (/^[!/.](divulgar|broadcast)(?:\s|$)/i.test(lowerText)) {
          const directInfo = inspectMessageMedia(msg.message);
          const quotedMsg = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
          const mediaInfo = directInfo || inspectMessageMedia(quotedMsg);
          const msgTexto = trimmedText.replace(/^[!/.](divulgar|broadcast)\s*/i, '').trim();

          if (!msgTexto && !mediaInfo) {
            await sock.sendMessage(fromJid, {
              text: `⚠️ *Uso do Comando:* \`!divulgar Minha mensagem\` (ou envie imagem/vídeo/áudio/PDF com legenda \`!divulgar ...\`).`
            });
            continue;
          }

          let mediaBuffer = null;
          if (mediaInfo) {
            try {
              mediaBuffer = await downloadMediaMessage(mediaInfo.dlMsg, 'buffer', {}, { logger: pino({ level: 'silent' }), reconnect: sock.type });
            } catch (dlErr) {
              await sock.sendMessage(fromJid, { text: `❌ Falha ao baixar anexo: ${dlErr.message}` });
              continue;
            }
          }

          if (this.isMain && this.syncManager.isMultiEnabled()) {
            setImmediate(() => {
              this.coordinator.runMultiGroupBroadcast({
                text: msgTexto,
                mediaBuffer,
                mediaType: mediaInfo ? mediaInfo.mediaType : null,
                mimeType: mediaInfo ? mediaInfo.mimeType : null,
                fileName: mediaInfo ? mediaInfo.fileName : '',
                fromJid
              });
            });
          } else {
            setImmediate(() => {
              this.executeBroadcast({
                text: msgTexto,
                mediaBuffer,
                mediaType: mediaInfo ? mediaInfo.mediaType : null,
                mimeType: mediaInfo ? mediaInfo.mimeType : null,
                fileName: mediaInfo ? mediaInfo.fileName : '',
                fromJid
              });
            });
          }
          continue;
        }

        // ---------------------------------------------------------
        // COMANDO: !autoresp / !autoresgp / !autorespv / !autoresall / !autoresoff
        // ---------------------------------------------------------
        if (/^[!/.](autoresp|autoresgp|autorespv|autoresall|autoresoff)(?:\s|$)/i.test(lowerText)) {
          let modo = '';
          let mensagem = '';

          if (/^[!/.]autoresgp(?:\s|$)/i.test(lowerText)) {
            modo = 'gp';
            mensagem = trimmedText.replace(/^[!/.]autoresgp\s*/i, '').trim();
          } else if (/^[!/.]autorespv(?:\s|$)/i.test(lowerText)) {
            modo = 'pv';
            mensagem = trimmedText.replace(/^[!/.]autorespv\s*/i, '').trim();
          } else if (/^[!/.]autoresall(?:\s|$)/i.test(lowerText)) {
            modo = 'all';
            mensagem = trimmedText.replace(/^[!/.]autoresall\s*/i, '').trim();
          } else if (/^[!/.]autoresoff(?:\s|$)/i.test(lowerText)) {
            modo = 'off';
          } else {
            const parts = trimmedText.replace(/^[!/.]autoresp\s*/i, '').trim().split(/\s+/);
            modo = (parts[0] || '').toLowerCase();
            mensagem = parts.slice(1).join(' ').trim();
          }

          if (!['off', 'pv', 'gp', 'all'].includes(modo)) {
            await sock.sendMessage(fromJid, {
              text: `🤖 *Auto-Responder - Uso:*\n• \`!autoresp off\` / \`!autoresoff\`\n• \`!autoresp pv <msg>\` / \`!autorespv <msg>\`\n• \`!autoresp gp <msg>\` / \`!autoresgp <msg>\`\n• \`!autoresp all <msg>\` / \`!autoresall <msg>\`\n\n_Status atual:_ *${this.autoRespMode.toUpperCase()}*`
            });
            continue;
          }

          // Opcionalmente aceita mídia anexada/citada no comando
          let attachedBuf = null;
          let attachedMeta = null;
          const directMedia = inspectMessageMedia(msg.message);
          const quotedMsg = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
          const mediaInfo = directMedia || inspectMessageMedia(quotedMsg);
          if (mediaInfo && !mediaInfo.isTextContactDoc) {
            try {
              attachedBuf = await downloadMediaMessage(mediaInfo.dlMsg, 'buffer', {}, { logger: pino({ level: 'silent' }), reconnect: sock.type });
              attachedMeta = {
                hasMedia: true,
                fileName: mediaInfo.fileName,
                mimeType: mediaInfo.mimeType,
                mediaType: mediaInfo.mediaType,
                size: attachedBuf.length
              };
            } catch (e) {}
          }

          if (this.isMain && this.syncManager.isMultiEnabled()) {
            const count = this.coordinator.applyAutoRespToAll({
              mode: modo,
              msg: mensagem,
              mediaBuffer: attachedBuf,
              mediaMeta: attachedMeta
            });
            await sock.sendMessage(fromJid, {
              text: `🤖 *Auto-Responder Multi-Bot Atualizado (${count} bot(s))!*\n\n• Modo: *${modo.toUpperCase()}*\n• Mensagem: _${this.autoRespMsg}_${attachedMeta ? `\n• Anexo: *${attachedMeta.fileName}*` : ''}`
            });
          } else {
            this.setAutoRespConfig({
              mode: modo,
              msg: mensagem,
              mediaBuffer: attachedBuf,
              mediaMeta: attachedMeta
            });
            await sock.sendMessage(fromJid, {
              text: `🤖 *Auto-Responder Atualizado (${this.name})!*\n\n• Modo: *${this.autoRespMode.toUpperCase()}*\n• Mensagem: _${this.autoRespMsg}_${attachedMeta ? `\n• Anexo: *${attachedMeta.fileName}*` : ''}`
            });
          }
          continue;
        }

        // ---------------------------------------------------------
        // COMANDO: !entrar db
        // ---------------------------------------------------------
        if (/^[!/.]entrar db$/i.test(lowerText)) {
          if (this.isMain && (this.syncManager.isSicroEnabled() || this.syncManager.isMultiEnabled())) {
            setImmediate(() => this.coordinator.runSharedGroupQueueFromDb(fromJid));
            continue;
          }

          let pendingCount = 0;
          try { pendingCount = await getPendingCount(this.id); } catch (e) { pendingCount = this.queueManager.getPendingItems().length; }

          if (pendingCount === 0 && this.queueManager.getPendingItems().length === 0) {
            await sock.sendMessage(fromJid, { text: `ℹ️ *Sem Links Pendentes* no momento.` });
            continue;
          }
          const totalShow = Math.max(pendingCount, this.queueManager.getPendingItems().length);
          await sock.sendMessage(fromJid, {
            text: `📊 *Processamento de Grupos (${this.name})*\n• Links pendentes: *${totalShow}*`
          });
          setImmediate(() => this.processHybridQueue(fromJid));
          continue;
        }

        // ---------------------------------------------------------
        // COMANDO: !entrar <links>
        // ---------------------------------------------------------
        const isEntrarTrigger =
          /^[!/.]entrar(?:\s|$)/i.test(lowerText) ||
          trimmedText.startsWith(this.config.prefix);

        if (isEntrarTrigger) {
          let linksToProcess = [...extractInviteCodes(trimmedText)];

          const docMsg = msg.message.documentMessage || msg.message.documentWithCaptionMessage?.message?.documentMessage;
          if (docMsg) {
            const fileName = docMsg.fileName || '';
            const mimeType = docMsg.mimetype || '';
            if (mimeType.includes('text') || fileName.toLowerCase().endsWith('.txt')) {
              try {
                const buffer = await downloadMediaMessage({ message: { documentMessage: docMsg } }, 'buffer', {}, { logger: pino({ level: 'silent' }), reconnect: sock.type });
                linksToProcess.push(...extractInviteCodes(buffer.toString('utf-8')));
              } catch (err) {}
            }
          }

          const uniqueMap = new Map();
          for (const item of linksToProcess) uniqueMap.set(item.code, item);
          const uniqueLinks = Array.from(uniqueMap.values());

          if (uniqueLinks.length === 0) {
            await sock.sendMessage(fromJid, {
              text: `📥 *COMO ENTRAR EM GRUPOS:*\n• \`!entrar https://chat.whatsapp.com/XYZ\`\n• \`!entrar db\`\n• \`!entrar rdb\``
            });
            continue;
          }

          // Quando /sicro ou /multi está ativo no Bot Principal, coloca todos na fila compartilhada
          if (this.isMain && (this.syncManager.isSicroEnabled() || this.syncManager.isMultiEnabled())) {
            await this.coordinator.enqueueAndRunSharedGroups(uniqueLinks, fromJid);
            continue;
          }

          // Modo individual (1 bot): se for 1 link, entra imediatamente
          if (uniqueLinks.length === 1) {
            const single = uniqueLinks[0];
            await sock.sendMessage(fromJid, { text: `⏳ *[${this.name}] Entrando no grupo...*\nLink: ${single.url}` });
            const result = await this.safeJoinWithSicro(single);

            if (result.skippedSicro) {
              await sock.sendMessage(fromJid, { text: `⏭️ *Ignorado pelo SICRO*\n${result.reason}` });
            } else if (result.success) {
              try { await updateLinkStatus(single.code, 'success', result.groupName, 'Entrada manual', this.id); } catch (e) {}
              this.queueManager.markProcessed(single.code, 'success', 'Entrada manual', result.groupName);
              await sock.sendMessage(fromJid, { text: `✅ *Entrei no Grupo!*\n• *Nome:* ${result.groupName}\n• *Bot:* ${this.name}` });
            } else if (result.isRateLimited) {
              try { await updateLinkStatus(single.code, 'rate_limited', '', result.reason, this.id); } catch (e) {}
              await sock.sendMessage(fromJid, { text: `⏳ *Limite Temporário do WhatsApp* — salvo na fila.` });
            } else {
              try { await updateLinkStatus(single.code, 'failed', '', result.reason, this.id); } catch (e) {}
              this.queueManager.markProcessed(single.code, 'failed', result.reason, '');
              await sock.sendMessage(fromJid, { text: `❌ *Falha ao Entrar*\n• *Motivo:* ${result.reason}` });
            }
            continue;
          }

          const localRes = this.queueManager.addToQueue(uniqueLinks, fromJid);
          let dbAdded = 0;
          let dbPending = 0;
          try {
            const dbRes = await addLinks(uniqueLinks, this.id);
            dbAdded = dbRes.addedCount;
            dbPending = dbRes.totalPending;
          } catch (e) {}

          const addedCount = dbAdded || localRes.addedCount;
          const totalPending = dbPending || localRes.totalPending;

          await sock.sendMessage(fromJid, {
            text: `📥 *Links Registrados (${this.name})*\n• Novos: *${addedCount}*\n• Total pendente: *${totalPending}*\n\nIniciando entradas...`
          });

          setImmediate(() => this.processHybridQueue(fromJid));
        }
      }
    } catch (err) {
      console.error(`Erro no processador de mensagens (${this.name}):`, err);
    }
  }

  async parsePvCommandPayload(msg, trimmedText, cmdRegex, fromJid) {
    const rest = trimmedText.replace(cmdRegex, '').trim();
    const ddiMatch = rest.match(/^(\d{1,3})(?:\s+|$)/);
    const chosenDdi = ddiMatch ? ddiMatch[1] : (this.pvContactsState.ddi || '258');
    let msgTexto = ddiMatch ? rest.slice(ddiMatch[0].length).trim() : rest;

    const directInfo = inspectMessageMedia(msg.message);
    const quotedMsg = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
    const quotedInfo = inspectMessageMedia(quotedMsg);

    let contactDocInfo = null;
    let mediaInfo = null;

    if (directInfo?.isTextContactDoc) {
      contactDocInfo = directInfo;
      if (quotedInfo && !quotedInfo.isTextContactDoc) mediaInfo = quotedInfo;
    } else {
      if (directInfo) mediaInfo = directInfo;
      if (quotedInfo?.isTextContactDoc) {
        contactDocInfo = quotedInfo;
      } else if (!mediaInfo && quotedInfo) {
        mediaInfo = quotedInfo;
      }
    }

    if (contactDocInfo) {
      try {
        const docBuf = await downloadMediaMessage(contactDocInfo.dlMsg, 'buffer', {}, { logger: pino({ level: 'silent' }), reconnect: this.sock.type });
        const { rawTokens, contacts } = extractContactsFromText(docBuf.toString('utf-8'), chosenDdi);
        if (contacts.length === 0) {
          await this.sock.sendMessage(fromJid, { text: `⚠️ Nenhum número válido encontrado em \`${contactDocInfo.fileName}\`.` });
          return { handledOnly: true };
        }
        this.pvContactsState = { ddi: chosenDdi, fileName: contactDocInfo.fileName, rawTokens, contacts, updatedAt: new Date().toISOString() };
        this.savePvContactsState();

        if (!msgTexto && !mediaInfo) {
          await this.sock.sendMessage(fromJid, {
            text: `✅ *${contacts.length} contactos carregados* de \`${contactDocInfo.fileName}\` (DDI *+${chosenDdi}*).\nAgora envie o comando com a mensagem ou mídia para disparar.`
          });
          return { handledOnly: true };
        }
      } catch (err) {
        await this.sock.sendMessage(fromJid, { text: `❌ Erro ao ler arquivo: ${err.message}` });
        return { handledOnly: true };
      }
    }

    if (!msgTexto && !mediaInfo && quotedMsg && !quotedInfo) {
      msgTexto = (quotedMsg.conversation || quotedMsg.extendedTextMessage?.text || '').trim();
    }

    const normResult = this.getNormalizedPvContacts(chosenDdi);
    if (normResult.contacts.length === 0) {
      await this.sock.sendMessage(fromJid, {
        text: `⚠️ *Nenhuma lista de contactos carregada!*\nEnvie primeiro um \`.txt\`/\`.csv\` com legenda \`!contatospv ${chosenDdi}\`.`
      });
      return { handledOnly: true };
    }

    if (!msgTexto && !mediaInfo) {
      await this.sock.sendMessage(fromJid, {
        text: `⚠️ Informe a mensagem ou anexe uma mídia após o DDI (ex: \`!divulgarpv ${chosenDdi} Olá!\`).\nLista pronta: *${normResult.contacts.length} contactos* (DDI *+${chosenDdi}*).`
      });
      return { handledOnly: true };
    }

    let mediaBuffer = null;
    if (mediaInfo) {
      try {
        mediaBuffer = await downloadMediaMessage(mediaInfo.dlMsg, 'buffer', {}, { logger: pino({ level: 'silent' }), reconnect: this.sock.type });
      } catch (dlErr) {
        await this.sock.sendMessage(fromJid, { text: `❌ Falha ao baixar mídia: ${dlErr.message}` });
        return { handledOnly: true };
      }
    }

    return {
      handledOnly: false,
      chosenDdi,
      msgTexto,
      contacts: normResult.contacts,
      mediaBuffer,
      mediaType: mediaInfo ? mediaInfo.mediaType : null,
      mimeType: mediaInfo ? mediaInfo.mimeType : null,
      fileName: mediaInfo ? mediaInfo.fileName : ''
    };
  }
}
