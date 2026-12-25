import fs from 'fs';
import path from 'path';
import { getAllSuccessLinksAcrossBots } from './database.js';

const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : process.cwd();
const SYNC_FILE = path.join(DATA_DIR, 'sicro_sync.json');
const REGISTRY_FILE = path.join(DATA_DIR, 'bots_registry.json');

function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export class SyncManager {
  constructor() {
    ensureDir(DATA_DIR);
    this.syncState = this.loadSyncState();
    this.registry = this.loadRegistry();
    this._syncSaveTimer = null;
    this._syncDirty = false;
  }

  loadSyncState() {
    try {
      if (fs.existsSync(SYNC_FILE)) {
        const raw = JSON.parse(fs.readFileSync(SYNC_FILE, 'utf-8'));
        return {
          sicroEnabled: Boolean(raw.sicroEnabled),
          multiEnabled: Boolean(raw.multiEnabled),
          syncedGroupCodes: raw.syncedGroupCodes || {},
          syncedGroupJids: raw.syncedGroupJids || {},
          syncedPvPhones: raw.syncedPvPhones || {}
        };
      }
    } catch (e) {
      console.error('⚠️ Erro ao carregar sicro_sync.json:', e.message);
    }
    return {
      sicroEnabled: false,
      multiEnabled: false,
      syncedGroupCodes: {},
      syncedGroupJids: {},
      syncedPvPhones: {}
    };
  }

  saveSyncState(immediate = false) {
    this._syncDirty = true;
    if (immediate) {
      this.flushSyncState();
      return;
    }
    if (!this._syncSaveTimer) {
      this._syncSaveTimer = setTimeout(() => {
        this._syncSaveTimer = null;
        this.flushSyncState();
      }, 1000);
      if (this._syncSaveTimer.unref) this._syncSaveTimer.unref();
    }
  }

  flushSyncState() {
    if (this._syncSaveTimer) {
      clearTimeout(this._syncSaveTimer);
      this._syncSaveTimer = null;
    }
    if (!this._syncDirty) return;
    this._syncDirty = false;
    try {
      ensureDir(DATA_DIR);
      fs.writeFileSync(SYNC_FILE, JSON.stringify(this.syncState), 'utf-8');
    } catch (e) {
      console.error('⚠️ Erro ao salvar sicro_sync.json:', e.message);
    }
  }

  loadRegistry() {
    try {
      if (fs.existsSync(REGISTRY_FILE)) {
        const raw = JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf-8'));
        return {
          nextSeq: Number(raw.nextSeq) || 2,
          bots: Array.isArray(raw.bots) ? raw.bots : []
        };
      }
    } catch (e) {
      console.error('⚠️ Erro ao carregar bots_registry.json:', e.message);
    }
    return { nextSeq: 2, bots: [] };
  }

  saveRegistry() {
    try {
      ensureDir(DATA_DIR);
      fs.writeFileSync(REGISTRY_FILE, JSON.stringify(this.registry, null, 2), 'utf-8');
    } catch (e) {
      console.error('⚠️ Erro ao salvar bots_registry.json:', e.message);
    }
  }

  allocateBotEntry(creatorJid = null) {
    const seq = this.registry.nextSeq || 2;
    this.registry.nextSeq = seq + 1;
    const entry = {
      id: `bot_${seq}`,
      name: `Bot ${seq}`,
      ownerNumbers: [],
      creatorJid: creatorJid || null,
      createdAt: new Date().toISOString()
    };
    this.registry.bots.push(entry);
    this.saveRegistry();
    return entry;
  }

  updateBotEntry(botId, patch) {
    const entry = this.registry.bots.find((b) => b.id === botId);
    if (!entry) return null;
    Object.assign(entry, patch);
    this.saveRegistry();
    return entry;
  }

  removeBotEntry(botId) {
    this.registry.bots = this.registry.bots.filter((b) => b.id !== botId);
    this.saveRegistry();
  }

  isSicroEnabled() {
    return this.syncState.sicroEnabled;
  }

  setSicroEnabled(val) {
    this.syncState.sicroEnabled = Boolean(val);
    this.saveSyncState(true);
    return this.syncState.sicroEnabled;
  }

  isMultiEnabled() {
    return this.syncState.multiEnabled;
  }

  setMultiEnabled(val) {
    this.syncState.multiEnabled = Boolean(val);
    this.saveSyncState(true);
    return this.syncState.multiEnabled;
  }

  isGroupCodeClaimed(code) {
    if (!code) return false;
    return Boolean(this.syncState.syncedGroupCodes[code]);
  }

  getGroupCodeOwner(code) {
    return this.syncState.syncedGroupCodes[code] || null;
  }

  claimGroupCode(code, botId, groupName = '', groupJid = '') {
    if (!code) return false;
    if (this.syncState.syncedGroupCodes[code]) {
      // Atualiza metadados caso ainda não tivesse groupJid
      if (groupJid && !this.syncState.syncedGroupCodes[code].groupJid) {
        this.syncState.syncedGroupCodes[code].groupJid = groupJid;
        if (groupName) this.syncState.syncedGroupCodes[code].groupName = groupName;
        this.saveSyncState();
      }
      return false;
    }
    this.syncState.syncedGroupCodes[code] = {
      botId,
      groupJid: groupJid || '',
      groupName: groupName || '',
      syncedAt: new Date().toISOString()
    };
    if (groupJid) {
      this.syncState.syncedGroupJids[groupJid] = {
        botId,
        groupName: groupName || '',
        syncedAt: new Date().toISOString()
      };
    }
    this.saveSyncState();
    return true;
  }

  releaseGroupCode(code) {
    if (this.syncState.syncedGroupCodes[code]) {
      delete this.syncState.syncedGroupCodes[code];
      this.saveSyncState();
    }
  }

  isGroupJidClaimed(jid) {
    if (!jid) return false;
    return Boolean(this.syncState.syncedGroupJids[jid]);
  }

  recordGroupJid(jid, botId, groupName = '') {
    if (!jid) return;
    if (!this.syncState.syncedGroupJids[jid]) {
      this.syncState.syncedGroupJids[jid] = {
        botId,
        groupName: groupName || '',
        syncedAt: new Date().toISOString()
      };
    }
  }

  isPvPhoneSent(phone) {
    if (!phone) return false;
    return Boolean(this.syncState.syncedPvPhones[phone]);
  }

  markPvPhoneSent(phone, botId) {
    if (!phone) return;
    if (!this.syncState.syncedPvPhones[phone]) {
      this.syncState.syncedPvPhones[phone] = {
        botId,
        sentAt: new Date().toISOString()
      };
      this.saveSyncState();
    }
  }

  clearSync() {
    this.syncState.syncedGroupCodes = {};
    this.syncState.syncedGroupJids = {};
    this.syncState.syncedPvPhones = {};
    this.saveSyncState(true);
  }

  getSummary() {
    return {
      sicroEnabled: this.syncState.sicroEnabled,
      multiEnabled: this.syncState.multiEnabled,
      syncedGroupCodesCount: Object.keys(this.syncState.syncedGroupCodes).length,
      syncedGroupJidsCount: Object.keys(this.syncState.syncedGroupJids).length,
      syncedPvPhonesCount: Object.keys(this.syncState.syncedPvPhones).length
    };
  }

  /**
   * Sincroniza os grupos atuais de todos os bots conectados e históricos de sucesso.
   */
  async syncAllBots(bots) {
    let botsScanned = 0;

    // 1. Puxar links de sucesso do PostgreSQL entre todos os bots
    try {
      const dbSuccess = await getAllSuccessLinksAcrossBots();
      for (const row of dbSuccess) {
        if (!this.syncState.syncedGroupCodes[row.code]) {
          this.syncState.syncedGroupCodes[row.code] = {
            botId: row.bot_id || 'main',
            groupJid: '',
            groupName: row.group_name || '',
            syncedAt: new Date().toISOString()
          };
        }
      }
    } catch (e) {}

    // 2. Puxar histórico local e grupos ativos via socket de cada bot
    for (const bot of bots) {
      const history = bot.queueManager?.getHistorySummary?.() || [];
      for (const h of history) {
        if (h.status === 'success' && h.code && !this.syncState.syncedGroupCodes[h.code]) {
          this.syncState.syncedGroupCodes[h.code] = {
            botId: bot.id,
            groupJid: '',
            groupName: h.groupName || '',
            syncedAt: h.processedAt || new Date().toISOString()
          };
        }
      }

      if (bot.isConnected && bot.sock) {
        botsScanned++;
        try {
          const groupsDict = await bot.sock.groupFetchAllParticipating();
          const groups = Object.values(groupsDict || {});
          for (const g of groups) {
            this.recordGroupJid(g.id, bot.id, g.subject || '');
          }
        } catch (err) {
          console.warn(`⚠️ [SICRO] Falha ao listar grupos do bot ${bot.id}:`, err.message);
        }
      }
    }

    this.saveSyncState(true);
    return {
      botsScanned,
      ...this.getSummary()
    };
  }
}
