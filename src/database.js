import pg from 'pg';
import fs from 'fs';
import path from 'path';

const { Pool } = pg;

const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : process.cwd();

// URL padrão: Cluster Fly Postgres interno (metaai-db / whabot_db)
const defaultFlyPostgresUrl =
  'postgres://whabot:b51g1VGhWsMX5QY@metaai-db.flycast:5432/whabot_db?sslmode=disable';

const connectionString = process.env.DATABASE_URL || defaultFlyPostgresUrl;

const isSslDisabled =
  connectionString.includes('sslmode=disable') ||
  connectionString.includes('.flycast') ||
  connectionString.includes('localhost') ||
  connectionString.includes('127.0.0.1');

export const pool = new Pool({
  connectionString,
  ssl: isSslDisabled ? false : { rejectUnauthorized: false },
  max: 10,
  idleTimeoutMillis: 20000,
  connectionTimeoutMillis: 3500
});

let isDbHealthy = true;
let nextDbCheckTime = 0;

pool.on('error', (err) => {
  console.warn('⚠️ [PostgreSQL Pool Warning]:', err.message);
  isDbHealthy = false;
  nextDbCheckTime = Date.now() + 20000;
});

function getQueueFileForBot(botId = 'main') {
  if (!botId || botId === 'main') {
    return path.resolve(DATA_DIR, 'queue.json');
  }
  return path.resolve(DATA_DIR, 'bots', botId, 'queue.json');
}

function loadLocalQueue(botId = 'main') {
  const file = getQueueFileForBot(botId);
  try {
    if (fs.existsSync(file)) {
      return JSON.parse(fs.readFileSync(file, 'utf-8'));
    }
  } catch (e) {}
  return { pending: [], history: [], nextScheduledRun: null };
}

function saveLocalQueue(data, botId = 'main') {
  const file = getQueueFileForBot(botId);
  try {
    const dir = path.dirname(file);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf-8');
  } catch (e) {}
}

/**
 * Executa consultas PostgreSQL com auto-retry rápido e circuit breaker.
 */
async function executeWithRetry(fn, retries = 2) {
  if (!isDbHealthy && Date.now() < nextDbCheckTime) {
    throw new Error('PostgreSQL temporariamente em modo de espera por falha anterior');
  }

  let attempt = 0;
  while (attempt < retries) {
    attempt++;
    try {
      const res = await fn();
      isDbHealthy = true;
      return res;
    } catch (err) {
      const isConnError =
        err.message.includes('terminated unexpectedly') ||
        err.message.includes('closed') ||
        err.message.includes('timeout') ||
        err.message.includes('connect ECONNREFUSED') ||
        err.code === '57P01';

      if (isConnError && attempt < retries) {
        await new Promise((r) => setTimeout(r, 600));
      } else {
        if (isConnError) {
          isDbHealthy = false;
          nextDbCheckTime = Date.now() + 20000;
        }
        throw err;
      }
    }
  }
}

/**
 * Inicializa e migra a tabela group_links para suportar múltiplos bots (bot_id).
 */
export async function initDb() {
  const query = `
    CREATE TABLE IF NOT EXISTS group_links (
      id SERIAL PRIMARY KEY,
      bot_id VARCHAR(64) NOT NULL DEFAULT 'main',
      code VARCHAR(64) NOT NULL,
      url TEXT NOT NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'pending',
      group_name TEXT DEFAULT '',
      reason TEXT DEFAULT '',
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
    ALTER TABLE group_links ADD COLUMN IF NOT EXISTS bot_id VARCHAR(64) NOT NULL DEFAULT 'main';
    ALTER TABLE group_links DROP CONSTRAINT IF EXISTS group_links_code_key;
    CREATE UNIQUE INDEX IF NOT EXISTS group_links_bot_code_idx ON group_links (bot_id, code);
  `;
  try {
    await executeWithRetry(async () => {
      const client = await pool.connect();
      try {
        await client.query(query);
      } finally {
        client.release();
      }
    });
    console.log('🐘 PostgreSQL conectado e tabela group_links (Multi-Bot) pronta!');
  } catch (err) {
    console.warn('⚠️ PostgreSQL offline ou inacessível no momento. Usando armazenamento local em disco:', err.message);
  }
}

/**
 * Adiciona novos convites ao PostgreSQL ou fila local para um bot específico.
 */
export async function addLinks(items, botId = 'main') {
  if (!items || items.length === 0) {
    const totalPending = await getPendingCount(botId);
    return { addedCount: 0, totalPending };
  }

  let addedCount = 0;

  try {
    await executeWithRetry(async () => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const item of items) {
          const res = await client.query(
            `INSERT INTO group_links (bot_id, code, url, status)
             VALUES ($1, $2, $3, 'pending')
             ON CONFLICT (bot_id, code) DO NOTHING;`,
            [botId, item.code, item.url]
          );
          if (res.rowCount > 0) {
            addedCount++;
          }
        }
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    });
    const totalPending = await getPendingCount(botId);
    return { addedCount, totalPending };
  } catch (err) {
    const local = loadLocalQueue(botId);
    const existingCodes = new Set([
      ...local.pending.map((i) => i.code),
      ...local.history.map((h) => h.code)
    ]);

    for (const item of items) {
      if (!existingCodes.has(item.code)) {
        existingCodes.add(item.code);
        local.pending.push({
          code: item.code,
          url: item.url,
          addedAt: new Date().toISOString()
        });
        addedCount++;
      }
    }
    saveLocalQueue(local, botId);
    return { addedCount, totalPending: local.pending.length };
  }
}

/**
 * Retorna links pendentes de um bot específico.
 */
export async function getPendingLinks(botId = 'main') {
  try {
    return await executeWithRetry(async () => {
      const res = await pool.query(
        `SELECT id, code, url FROM group_links WHERE bot_id = $1 AND status = 'pending' ORDER BY id ASC;`,
        [botId]
      );
      return res.rows;
    });
  } catch (err) {
    const local = loadLocalQueue(botId);
    return local.pending.map((item, idx) => ({
      id: idx + 1,
      code: item.code,
      url: item.url
    }));
  }
}

/**
 * Retorna o total de links pendentes de um bot específico.
 */
export async function getPendingCount(botId = 'main') {
  try {
    return await executeWithRetry(async () => {
      const res = await pool.query(
        `SELECT COUNT(*)::int as count FROM group_links WHERE bot_id = $1 AND status = 'pending';`,
        [botId]
      );
      return res.rows[0]?.count || 0;
    });
  } catch (err) {
    const local = loadLocalQueue(botId);
    return local.pending.length;
  }
}

/**
 * Atualiza o status de um link para um bot específico.
 */
export async function updateLinkStatus(code, status, groupName = '', reason = '', botId = 'main') {
  try {
    await executeWithRetry(async () => {
      await pool.query(
        `UPDATE group_links
         SET status = $1, group_name = $2, reason = $3, updated_at = NOW()
         WHERE bot_id = $4 AND code = $5;`,
        [status, groupName, reason, botId, code]
      );
    });
  } catch (err) {
    const local = loadLocalQueue(botId);
    const idx = local.pending.findIndex((p) => p.code === code);
    if (idx !== -1) {
      const item = local.pending.splice(idx, 1)[0];
      local.history.push({
        ...item,
        status,
        groupName,
        reason,
        processedAt: new Date().toISOString()
      });
      saveLocalQueue(local, botId);
    }
  }
}

/**
 * Retorna todos os links com status 'success' de todos os bots (usado pelo /sicro).
 */
export async function getAllSuccessLinksAcrossBots() {
  try {
    return await executeWithRetry(async () => {
      const res = await pool.query(
        `SELECT bot_id, code, url, group_name FROM group_links WHERE status = 'success';`
      );
      return res.rows;
    });
  } catch (err) {
    return [];
  }
}

/**
 * Retorna resumo estatístico de um bot específico.
 */
export async function getStats(botId = 'main') {
  try {
    return await executeWithRetry(async () => {
      const res = await pool.query(
        `SELECT
          COUNT(*)::int as total,
          COUNT(*) FILTER (WHERE status = 'pending')::int as pending,
          COUNT(*) FILTER (WHERE status = 'success')::int as success,
          COUNT(*) FILTER (WHERE status = 'failed')::int as failed,
          COUNT(*) FILTER (WHERE status = 'rate_limited')::int as rate_limited
        FROM group_links WHERE bot_id = $1;`,
        [botId]
      );
      return res.rows[0] || { total: 0, pending: 0, success: 0, failed: 0, rate_limited: 0 };
    });
  } catch (err) {
    const local = loadLocalQueue(botId);
    const pending = local.pending.length;
    const success = local.history.filter((h) => h.status === 'success').length;
    const failed = local.history.filter((h) => h.status === 'failed').length;
    const rateLimited = local.history.filter((h) => h.status === 'rate_limited').length;
    const total = pending + local.history.length;
    return { total, pending, success, failed, rate_limited: rateLimited };
  }
}

/**
 * Retorna contagem real de entradas com sucesso por nome de bot (inclusive na fila compartilhada).
 */
export async function getPerBotSuccessCounts() {
  try {
    return await executeWithRetry(async () => {
      const res = await pool.query(
        `SELECT reason, COUNT(*)::int AS count
         FROM group_links
         WHERE status = 'success' AND reason LIKE 'Entrou via %'
         GROUP BY reason;`
      );
      const map = {};
      for (const row of res.rows) {
        const botName = String(row.reason || '').replace(/^Entrou via\s+/i, '').trim();
        if (botName) map[botName] = (map[botName] || 0) + (row.count || 0);
      }
      return map;
    });
  } catch (err) {
    const local = loadLocalQueue('main');
    const map = {};
    for (const h of local.history || []) {
      if (h.status === 'success' && typeof h.reason === 'string' && h.reason.startsWith('Entrou via ')) {
        const botName = h.reason.replace(/^Entrou via\s+/i, '').trim();
        if (botName) map[botName] = (map[botName] || 0) + 1;
      }
    }
    return map;
  }
}

/**
 * Remove todos os links de um bot específico.
 */
export async function deleteAllLinks(botId = 'main') {
  let count = 0;
  try {
    await executeWithRetry(async () => {
      const res = await pool.query(`DELETE FROM group_links WHERE bot_id = $1;`, [botId]);
      count = res.rowCount;
    });
  } catch (err) {}

  const local = loadLocalQueue(botId);
  count = Math.max(count, local.pending.length + local.history.length);
  saveLocalQueue({ pending: [], history: [], nextScheduledRun: null }, botId);
  return count;
}

/**
 * Retorna todos os links cadastrados de um bot específico.
 */
export async function getAllLinks(statusFilter = null, botId = 'main') {
  try {
    return await executeWithRetry(async () => {
      if (statusFilter) {
        const res = await pool.query(
          `SELECT id, bot_id, code, url, status, group_name, reason, created_at, updated_at
           FROM group_links WHERE bot_id = $1 AND status = $2 ORDER BY id DESC;`,
          [botId, statusFilter]
        );
        return res.rows;
      }
      const res = await pool.query(
        `SELECT id, bot_id, code, url, status, group_name, reason, created_at, updated_at
         FROM group_links WHERE bot_id = $1 ORDER BY id DESC LIMIT 500;`,
        [botId]
      );
      return res.rows;
    });
  } catch (err) {
    const local = loadLocalQueue(botId);
    const all = [
      ...local.pending.map((p) => ({
        code: p.code,
        url: p.url,
        status: 'pending',
        group_name: '',
        reason: '',
        created_at: p.addedAt
      })),
      ...local.history.map((h) => ({
        code: h.code,
        url: h.url,
        status: h.status || 'processed',
        group_name: h.groupName || '',
        reason: h.reason || '',
        created_at: h.addedAt || h.processedAt
      }))
    ];
    if (statusFilter) {
      return all.filter((i) => i.status === statusFilter);
    }
    return all.slice(0, 500);
  }
}
