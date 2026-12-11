import fs from 'fs';

/**
 * Extrai códigos de convite de grupo do WhatsApp a partir de texto ou lista de links.
 * Suporta formatos:
 * - https://chat.whatsapp.com/CODE
 * - https://chat.whatsapp.com/invite/CODE
 * - chat.whatsapp.com/CODE
 * @param {string} text 
 * @returns {Array<{code: string, url: string}>}
 */
export function extractInviteCodes(text) {
  if (!text || typeof text !== 'string') return [];
  
  // Regex aprimorada para capturar links de grupos do WhatsApp (suporta invite/, www, queries e códigos de 18 a 34 chars)
  const regex = /(?:https?:\/\/)?(?:www\.)?chat\.whatsapp\.com\/(?:invite\/)?([a-zA-Z0-9_-]{18,34})/gi;
  const matches = [];
  const seenCodes = new Set();

  let match;
  while ((match = regex.exec(text)) !== null) {
    const code = match[1];
    // Evita falsos positivos com palavras reservadas
    if (code.toLowerCase() === 'invite' || code.toLowerCase() === 'channel') continue;
    if (!seenCodes.has(code)) {
      seenCodes.add(code);
      matches.push({
        code: code,
        url: `https://chat.whatsapp.com/${code}`
      });
    }
  }

  return matches;
}

/**
 * Gera um tempo de atraso aleatório em milissegundos entre minSec e maxSec.
 * @param {number} minSec 
 * @param {number} maxSec 
 * @returns {number} milissegundos
 */
export function getRandomDelay(minSec = 20, maxSec = 50) {
  const minMs = minSec * 1000;
  const maxMs = maxSec * 1000;
  return Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
}

/**
 * Pausa a execução por ms milissegundos.
 * @param {number} ms 
 * @returns {Promise<void>}
 */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Formata uma data para a representação local brasileira (DD/MM/YYYY HH:mm:ss).
 * @param {Date|number|string} dateInput 
 * @returns {string}
 */
export function formatDate(dateInput) {
  const date = new Date(dateInput);
  return date.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

/**
 * Normaliza um número de telefone aplicando o DDI escolhido (ex: '258')
 * caso o número ainda não comece com esse DDI.
 * @param {string} rawToken
 * @param {string} defaultDdi
 * @returns {string|null} Número só com dígitos no formato internacional ou null se inválido
 */
export function normalizePhoneNumber(rawToken, defaultDdi = '258') {
  if (!rawToken) return null;
  const ddi = String(defaultDdi || '').replace(/\D/g, '');
  let digits = String(rawToken).replace(/\D/g, '');

  // Remove zeros à esquerda (ex: 00258... -> 258..., 084... -> 84...)
  digits = digits.replace(/^0+/, '');
  if (digits.length < 7) return null;

  if (ddi) {
    const needsDdi =
      !digits.startsWith(ddi) ||
      (ddi === '55' && (digits.length === 10 || digits.length === 11)) ||
      (ddi === '1' && digits.length === 10) ||
      (digits.length <= 9 && ddi.length >= 2);

    if (needsDdi) {
      digits = ddi + digits;
    }
  }

  if (digits.length < 8 || digits.length > 15) return null;
  return digits;
}

/**
 * Extrai e normaliza uma lista de contactos a partir do conteúdo de um arquivo (.txt/.csv)
 * ou texto colado, aplicando o DDI padrão para números que não comecem com ele.
 * @param {string} text
 * @param {string} defaultDdi
 * @returns {{ rawTokens: string[], contacts: string[] }}
 */
export function extractContactsFromText(text, defaultDdi = '258') {
  if (!text || typeof text !== 'string') return { rawTokens: [], contacts: [] };

  const rawTokens = [];
  const contacts = [];
  const seen = new Set();

  const pushCandidate = (candidate) => {
    const cleanDigits = String(candidate || '').replace(/\D/g, '');
    if (cleanDigits.length < 7 || cleanDigits.length > 15) return;
    const normalized = normalizePhoneNumber(cleanDigits, defaultDdi);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      rawTokens.push(cleanDigits);
      contacts.push(normalized);
    }
  };

  // Separa por linhas, vírgulas, ponto-e-vírgula, tabs, pipes ou múltiplos espaços
  const chunks = text.split(/[\r\n,;\t|]+|\s{2,}/);
  for (const chunk of chunks) {
    const trimmed = chunk.trim();
    if (!trimmed) continue;

    // Suporte a JID explícito do WhatsApp
    if (trimmed.includes('@s.whatsapp.net') || trimmed.includes('@c.us')) {
      pushCandidate(trimmed.split('@')[0]);
      continue;
    }
    // Ignora e-mails
    if (trimmed.includes('@')) continue;

    // Remove blocos de texto/nomes dentro da célula para isolar os blocos numéricos
    const numericSegments = trimmed.split(/[a-zA-ZÀ-ÿ:/\\]+/);
    for (const seg of numericSegments) {
      const s = seg.trim();
      if (!s) continue;
      const collapsed = s.replace(/[\s+().\-]/g, '');
      if (/^\d{7,15}$/.test(collapsed)) {
        pushCandidate(collapsed);
      } else {
        // Caso haja múltiplos números separados por espaço simples na mesma linha
        const subTokens = s.split(/\s+/);
        for (const sub of subTokens) {
          const subCollapsed = sub.replace(/[\s+().\-]/g, '');
          if (/^\d{7,15}$/.test(subCollapsed)) {
            pushCandidate(subCollapsed);
          }
        }
      }
    }
  }

  return { rawTokens, contacts };
}

