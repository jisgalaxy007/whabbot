export function renderDashboardHtml({
  mainBot,
  stats,
  initialQrUrl,
  syncSummary
}) {
  const isConnected = mainBot.isConnected;
  const isProcessing = mainBot.isProcessing;
  const rdbModeEnabled = mainBot.rdbModeEnabled;
  const isBroadcasting = mainBot.isBroadcasting;

  return `<!DOCTYPE html>
<html lang="pt">
<head>
  <meta charset="UTF-8">
  <title>WhatsApp Whabot Multi-Bot Dashboard</title>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link href="https://fonts.googleapis.com/css2?family=Segoe+UI:wght@400;600;700;800&display=swap" rel="stylesheet">
  <style>
    :root {
      --wa-bg: #111b21;
      --wa-panel: #202c33;
      --wa-panel-header: #182229;
      --wa-border: #2a3942;
      --wa-green: #00a884;
      --wa-green-hover: #06cf9c;
      --wa-header-bg: #008069;
      --wa-text: #e9edef;
      --wa-text-muted: #8696a0;
      --wa-card-inner: #111b21;
      --wa-red: #ea0038;
      --wa-red-hover: #f87171;
      --wa-yellow: #ffbc11;
      --wa-blue: #53bdeb;
      --wa-purple: #a855f7;
    }

    * { box-sizing: border-box; margin: 0; padding: 0; font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, Helvetica, Arial, sans-serif; }
    body { background: var(--wa-bg); color: var(--wa-text); min-height: 100vh; padding-bottom: 2rem; }

    .top-bar { background: var(--wa-header-bg); padding: 1rem 1.5rem; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 1rem; box-shadow: 0 2px 8px rgba(0,0,0,0.4); }
    .brand-title { display: flex; align-items: center; gap: 10px; font-size: 1.35rem; font-weight: 800; color: #fff; letter-spacing: -0.3px; }
    .brand-icon { width: 34px; height: 34px; background: #fff; color: var(--wa-header-bg); border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 1.2rem; font-weight: 900; }

    .status-badges { display: flex; gap: 0.5rem; align-items: center; flex-wrap: wrap; }
    .badge { padding: 5px 12px; border-radius: 20px; font-size: 0.76rem; font-weight: 700; display: inline-flex; align-items: center; gap: 5px; text-transform: uppercase; letter-spacing: 0.4px; }
    .badge-success { background: rgba(37, 211, 102, 0.18); color: #25d366; border: 1px solid rgba(37, 211, 102, 0.4); }
    .badge-warning { background: rgba(255, 188, 17, 0.18); color: var(--wa-yellow); border: 1px solid rgba(255, 188, 17, 0.4); }
    .badge-info { background: rgba(83, 189, 235, 0.18); color: var(--wa-blue); border: 1px solid rgba(83, 189, 235, 0.4); }
    .badge-active { background: rgba(0, 168, 132, 0.25); color: var(--wa-green-hover); border: 1px solid var(--wa-green); }
    .badge-purple { background: rgba(168, 85, 247, 0.2); color: #c084fc; border: 1px solid rgba(168, 85, 247, 0.5); }

    .container { max-width: 1180px; margin: 1.5rem auto 0; padding: 0 1rem; }

    .stats-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 1rem; margin-bottom: 1.5rem; }
    .stat-card { background: var(--wa-panel); border: 1px solid var(--wa-border); border-radius: 12px; padding: 1.2rem; position: relative; overflow: hidden; }
    .stat-card::before { content: ''; position: absolute; top: 0; left: 0; right: 0; height: 3px; background: var(--wa-border); }
    .stat-card.st-pend::before { background: var(--wa-yellow); }
    .stat-card.st-succ::before { background: #25d366; }
    .stat-card.st-fail::before { background: var(--wa-red); }
    .stat-card.st-tot::before { background: var(--wa-blue); }

    .stat-lbl { font-size: 0.78rem; color: var(--wa-text-muted); font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; }
    .stat-val { font-size: 2.1rem; font-weight: 800; margin-top: 0.4rem; }

    .main-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 1.5rem; margin-bottom: 1.5rem; }
    .bots-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(310px, 1fr)); gap: 1rem; margin-top: 1rem; }
    @media (max-width: 880px) { .main-grid { grid-template-columns: 1fr; } }

    .panel-card { background: var(--wa-panel); border: 1px solid var(--wa-border); border-radius: 12px; padding: 1.4rem; }
    .panel-header-title { font-size: 1.05rem; font-weight: 700; color: var(--wa-text); margin-bottom: 1rem; display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid var(--wa-border); padding-bottom: 0.75rem; flex-wrap: wrap; gap: 0.5rem; }
    .panel-header-title span { display: flex; align-items: center; gap: 8px; }

    .qr-container { text-align: center; padding: 1.2rem; background: var(--wa-card-inner); border-radius: 10px; border: 1px dashed var(--wa-border); min-height: 280px; display: flex; flex-direction: column; align-items: center; justify-content: center; }
    .qr-container img { width: 220px; height: 220px; border-radius: 10px; border: 4px solid #fff; }

    textarea { width: 100%; height: 110px; background: var(--wa-card-inner); border: 1px solid var(--wa-border); border-radius: 8px; color: var(--wa-text); padding: 0.8rem; font-size: 0.9rem; resize: vertical; outline: none; margin-bottom: 0.8rem; transition: border-color 0.2s; }
    textarea:focus { border-color: var(--wa-green); }

    select { background: var(--wa-card-inner); border: 1px solid var(--wa-border); color: var(--wa-text); padding: 10px 12px; border-radius: 8px; font-weight: 600; outline: none; transition: border-color 0.2s; }
    select:focus { border-color: var(--wa-green); }

    .btn-group { display: flex; gap: 0.6rem; flex-wrap: wrap; }
    button { background: var(--wa-green); color: #111b21; border: none; padding: 10px 16px; border-radius: 8px; font-weight: 700; font-size: 0.86rem; cursor: pointer; transition: all 0.2s; display: inline-flex; align-items: center; justify-content: center; gap: 6px; }
    button:hover { background: var(--wa-green-hover); transform: translateY(-1px); }
    button:active { transform: translateY(0); }
    button.btn-sec { background: var(--wa-panel-header); color: var(--wa-text); border: 1px solid var(--wa-border); }
    button.btn-sec:hover { background: #222e35; border-color: var(--wa-green); }
    button.btn-danger { background: rgba(234, 0, 56, 0.2); color: #f87171; border: 1px solid rgba(234, 0, 56, 0.4); }
    button.btn-danger:hover { background: var(--wa-red); color: #fff; }
    button.btn-purple { background: #7e22ce; color: #fff; border: 1px solid #a855f7; }
    button.btn-purple:hover { background: #9333ea; }
    button.btn-blue { background: #0284c7; color: #fff; border: 1px solid #38bdf8; }
    button.btn-blue:hover { background: #0369a1; }

    .bot-card { background: var(--wa-card-inner); border: 1px solid var(--wa-border); border-radius: 10px; padding: 1rem; display: flex; flex-direction: column; gap: 0.65rem; }
    .bot-card-qr { width: 165px; height: 165px; border-radius: 8px; border: 3px solid #fff; margin: 0.35rem auto; display: block; }

    .table-card { background: var(--wa-panel); border: 1px solid var(--wa-border); border-radius: 12px; padding: 1.4rem; overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; text-align: left; font-size: 0.88rem; }
    th { padding: 10px 14px; background: var(--wa-panel-header); color: var(--wa-text-muted); font-weight: 700; font-size: 0.78rem; text-transform: uppercase; letter-spacing: 0.5px; border-bottom: 1px solid var(--wa-border); }
    td { padding: 12px 14px; border-bottom: 1px solid var(--wa-border); word-break: break-all; }
    tr:hover td { background: rgba(255,255,255,0.02); }

    .status-tag { padding: 3px 10px; border-radius: 12px; font-size: 0.75rem; font-weight: 700; text-transform: uppercase; }
    .tag-pending { background: rgba(255, 188, 17, 0.18); color: var(--wa-yellow); border: 1px solid rgba(255, 188, 17, 0.3); }
    .tag-success { background: rgba(37, 211, 102, 0.18); color: #25d366; border: 1px solid rgba(37, 211, 102, 0.3); }
    .tag-failed { background: rgba(234, 0, 56, 0.18); color: #f87171; border: 1px solid rgba(234, 0, 56, 0.3); }

    .toast { position: fixed; bottom: 24px; right: 24px; background: var(--wa-panel-header); color: #fff; padding: 12px 22px; border-radius: 10px; border: 1px solid var(--wa-green); box-shadow: 0 10px 30px rgba(0,0,0,0.6); display: none; z-index: 99; font-weight: 600; font-size: 0.9rem; }

    .progress-bar-wrap { background: var(--wa-card-inner); border-radius: 8px; overflow: hidden; height: 10px; margin: 10px 0; border: 1px solid var(--wa-border); }
    .progress-bar-fill { background: var(--wa-green); height: 100%; width: 0%; transition: width 0.3s; }
  </style>
</head>
<body>
  <div class="top-bar">
    <div class="brand-title">
      <div class="brand-icon">💬</div>
      <div>Whabot Multi-Bot</div>
    </div>

    <div class="status-badges">
      <div id="conn-badge" class="badge ${isConnected ? 'badge-success' : 'badge-warning'}">
        ${isConnected ? '🟢 Principal Conectado' : '🟡 Principal Desconectado'}
      </div>
      <div id="multi-badge" class="badge ${syncSummary.multiEnabled ? 'badge-purple' : 'badge-info'}">
        ${syncSummary.multiEnabled ? '⚡ MULTI-BOT ON' : '⏹️ MULTI OFF'}
      </div>
      <div id="sicro-badge" class="badge ${syncSummary.sicroEnabled ? 'badge-active' : 'badge-warning'}">
        ${syncSummary.sicroEnabled ? '🔄 SICRO ON' : '⏹️ SICRO OFF'}
      </div>
      <div id="proc-badge" class="badge ${isProcessing ? 'badge-active' : 'badge-info'}">
        ${isProcessing ? '⚡ Processando...' : '⏸️ Fila Espera'}
      </div>
      <div id="rdb-badge" class="badge ${rdbModeEnabled ? 'badge-info' : 'badge-warning'}">
        ${rdbModeEnabled ? '⚡ RDB Ativo' : '⏹️ RDB Inativo'}
      </div>
      <div id="bcast-badge" class="badge ${isBroadcasting ? 'badge-purple' : 'badge-info'}">
        ${isBroadcasting ? '📢 Divulgando...' : '📢 Pronto'}
      </div>
    </div>
  </div>

  <div class="container">
    <!-- STATS CARDS (BOT PRINCIPAL) -->
    <div class="stats-grid">
      <div class="stat-card st-pend">
        <div class="stat-lbl">Pendentes (Principal)</div>
        <div class="stat-val" id="st-pending" style="color: var(--wa-yellow);">${stats.pending}</div>
      </div>
      <div class="stat-card st-succ">
        <div class="stat-lbl">Entrou (Sucessos)</div>
        <div class="stat-val" id="st-success" style="color: #25d366;">${stats.success}</div>
      </div>
      <div class="stat-card st-fail">
        <div class="stat-lbl">Falhas / Rate Limit</div>
        <div class="stat-val" id="st-failed" style="color: #f87171;">${stats.failed}</div>
      </div>
      <div class="stat-card st-tot">
        <div class="stat-lbl">Total Cadastrado</div>
        <div class="stat-val" id="st-total" style="color: var(--wa-blue);">${stats.total}</div>
      </div>
    </div>

    <!-- MAIN GRID CONTROLS -->
    <div class="main-grid">
      <!-- CONEXÃO BOT PRINCIPAL -->
      <div class="panel-card">
        <div class="panel-header-title">
          <span>📲 Bot Principal — Conexão WhatsApp</span>
          <button id="btn-reset-session" class="btn-danger" style="padding: 5px 12px; font-size: 0.78rem;">🔄 Resetar Sessão</button>
        </div>

        <div style="display: flex; gap: 8px; margin-bottom: 12px;">
          <button id="tab-code-btn" type="button" class="btn-sec" style="flex: 1; padding: 7px 10px; font-size: 0.8rem; background: var(--wa-green); color: #111b21; border-color: var(--wa-green);">🔑 Conectar por Código</button>
          <button id="tab-qr-btn" type="button" class="btn-sec" style="flex: 1; padding: 7px 10px; font-size: 0.8rem;">📷 QR Code</button>
        </div>

        <div id="tab-code-content" style="background: var(--wa-card-inner); border-radius: 10px; padding: 14px; border: 1px solid var(--wa-border); margin-bottom: 8px;">
          <label style="display: block; font-size: 0.82rem; color: var(--wa-text-muted); font-weight: 700; margin-bottom: 6px;">Número do WhatsApp (com DDI):</label>
          <div style="display: flex; gap: 8px; margin-bottom: 10px;">
            <input type="text" id="phone-number-input" placeholder="Ex: 258841234567 ou 5511999998888" style="flex: 1; background: var(--wa-panel); border: 1px solid var(--wa-border); border-radius: 8px; color: var(--wa-text); padding: 8px 12px; font-size: 0.9rem; outline: none;" />
            <button id="btn-request-code" type="button" style="white-space: nowrap; padding: 8px 14px;">📲 Obter Código</button>
          </div>

          <div id="pairing-code-display" style="text-align: center; padding: 12px; background: var(--wa-panel); border-radius: 8px; border: 1px dashed var(--wa-green); display: none;">
            <div style="font-size: 0.75rem; color: var(--wa-text-muted); text-transform: uppercase; font-weight: 700; letter-spacing: 0.5px;">Seu Código de Pareamento:</div>
            <div id="pairing-code-val" style="font-size: 2rem; font-weight: 800; letter-spacing: 6px; color: var(--wa-green); margin: 6px 0; font-family: monospace;">--------</div>
            <p style="font-size: 0.78rem; color: var(--wa-text-muted); line-height: 1.4;">
              WhatsApp &gt; <b>Aparelhos Conectados</b> &gt; <b>Conectar um Aparelho</b> &gt; <b>Conectar com número de telefone</b>.
            </p>
          </div>
        </div>

        <div class="qr-container" id="qr-box" style="display: none;">
          ${
            isConnected
              ? '<div style="color: #25d366; font-size: 1.25rem; font-weight: 700;">✅ WhatsApp Conectado & Ativo</div><p style="color: var(--wa-text-muted); font-size: 0.85rem; margin-top: 10px;">O Bot Principal está ativo.</p>'
              : initialQrUrl
              ? `<img src="${initialQrUrl}" alt="QR Code WhatsApp" /><p style="color: var(--wa-text-muted); font-size: 0.85rem; margin-top: 10px;">Abra o WhatsApp &gt; Aparelhos Conectados &gt; Conectar um Aparelho</p>`
              : '<p style="color: var(--wa-text-muted);">⏳ Carregando código QR...</p>'
          }
        </div>
      </div>

      <!-- INSERIR LINKS & PAINEL DE CONTROLE -->
      <div class="panel-card">
        <div class="panel-header-title">
          <span>📥 Adicionar Links de Grupos</span>
        </div>
        <textarea id="links-input" placeholder="Cole aqui os links dos grupos (https://chat.whatsapp.com/...)"></textarea>

        <div class="btn-group" style="margin-bottom: 1.2rem;">
          <button id="btn-add">➕ Adicionar Links</button>
          <button id="btn-process" class="btn-sec">⚡ Iniciar Processamento</button>
          <button id="btn-stop" class="btn-danger">🛑 Parar</button>
          <button id="btn-toggle-rdb" class="btn-sec">🔄 Alternar RDB</button>
        </div>

        <div style="border-top: 1px solid var(--wa-border); padding-top: 1rem; margin-top: 0.5rem; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 0.5rem;">
          <span style="font-size: 0.78rem; color: var(--wa-text-muted);">Quando <b>MULTI</b> estiver ativo, novos links são distribuídos entre todos os bots.</span>
          <button id="btn-clear" class="btn-danger">🗑️ Limpar Todos</button>
        </div>
      </div>
    </div>

    <!-- CENTRAL MULTI-BOT & SINCRONIZAÇÃO (/criarbot, /multi, /sicro) -->
    <div class="panel-card" style="margin-bottom: 1.5rem; border: 1px solid rgba(0, 168, 132, 0.45);">
      <div class="panel-header-title">
        <span>🤖 Central Multi-Bot &amp; Bots Secundários (<code>/criarbot</code>, <code>/multi</code>, <code>/sicro</code>)</span>
        <span id="multibot-summary-tag" class="badge badge-info" style="font-size:0.75rem;">0 secundários</span>
      </div>

      <div class="btn-group" style="margin-bottom: 0.9rem;">
        <button id="btn-create-bot" type="button">➕ Criar Bot Secundário (/criarbot)</button>
        <button id="btn-toggle-multi" type="button" class="btn-purple">⚡ Alternar Modo MULTI (/multi)</button>
        <button id="btn-toggle-sicro" type="button" class="btn-blue">🔄 Alternar Modo SICRO (/sicro)</button>
        <button id="btn-sync-now" type="button" class="btn-sec">🔍 Sincronizar Grupos Agora</button>
      </div>

      <p id="sicro-stats-line" style="font-size: 0.82rem; color: var(--wa-text-muted); margin-bottom: 0.6rem;">
        • <b>/multi:</b> Replica configurações (ex: Auto-Responder, RDB, links, divulgação) para todos os bots.<br>
        • <b>/sicro:</b> Impede que 2 bots entrem no mesmo grupo ou enviem PV para o mesmo contacto.
      </p>

      <div id="bots-list" class="bots-grid">
        <div style="color: var(--wa-text-muted); font-size: 0.85rem;">Carregando bots secundários...</div>
      </div>
    </div>

    <!-- PAINEL DE DISPARO / DIVULGAÇÃO EM MASSA EM GRUPOS -->
    <div class="panel-card" style="margin-bottom: 1.5rem; border: 1px solid rgba(168, 85, 247, 0.4);">
      <div class="panel-header-title">
        <span>📢 Disparo de Divulgação em Grupos (Single &amp; Multi-Bot <code>!divgpbot</code>)</span>
        <span id="divulgar-status-tag" class="badge badge-info" style="font-size:0.75rem;">Apenas Grupos Abertos</span>
      </div>

      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 1.5rem; align-items: start;">
        <div>
          <label style="font-size: 0.82rem; color: var(--wa-text-muted); font-weight: 700; display: block; margin-bottom: 6px;">Mensagem ou Legenda da Divulgação:</label>
          <textarea id="divulgar-msg" style="height: 110px; margin-bottom: 0.75rem;" placeholder="Digite aqui a mensagem que será disparada para os grupos abertos..."></textarea>
          <p style="font-size: 0.8rem; color: var(--wa-text-muted); line-height: 1.5;">
            • <b>Menção Invisível:</b> Notifica todos os membros!<br>
            • <b>Multi-Bot (!divgpbot):</b> Cada bot conectado divulga nos grupos onde ele participa!
          </p>
        </div>

        <div>
          <label style="font-size: 0.82rem; color: var(--wa-text-muted); font-weight: 700; display: block; margin-bottom: 6px;">📎 Anexar Mídia (Imagem, Vídeo, Áudio, PDF, etc.):</label>
          <div id="divulgar-upload-area" style="border: 2px dashed var(--wa-border); border-radius: 10px; padding: 14px; text-align: center; cursor: pointer; margin-bottom: 0.75rem; transition: border-color 0.2s;" onclick="document.getElementById('divulgar-media-input').click()">
            <div id="divulgar-upload-label" style="color: var(--wa-text-muted); font-size: 0.85rem;">📂 Clique para selecionar qualquer mídia</div>
            <input id="divulgar-media-input" type="file" accept="*" style="display:none">
          </div>

          <div id="divulgar-media-bar" style="display:none; background: rgba(168,85,247,0.12); border: 1px solid rgba(168,85,247,0.3); border-radius: 8px; padding: 8px 12px; margin-bottom: 0.75rem; align-items: center; justify-content: space-between;">
            <span id="divulgar-media-text" style="font-size:0.82rem; color:#c084fc;">✅ Mídia anexada</span>
            <button id="btn-remove-divulgar-media" class="btn-danger" style="padding: 3px 10px; font-size: 0.8rem;">🗑️ Remover</button>
          </div>

          <div class="btn-group" style="margin-top: 5px;">
            <button id="btn-start-broadcast" class="btn-purple" style="flex: 1;">📢 Disparar (Bot Principal)</button>
            <button id="btn-start-broadcast-all" class="btn-blue" style="flex: 1;">🤖 Disparar Todos os Bots (!divgpbot)</button>
            <button id="btn-stop-broadcast" class="btn-danger" style="display: none;">🛑 Cancelar</button>
          </div>

          <div id="divulgar-prog-box" style="display: none; margin-top: 10px;">
            <div style="display:flex; justify-content:space-between; font-size:0.8rem; color:var(--wa-text-muted);">
              <span id="divulgar-prog-text">Progresso...</span>
              <span id="divulgar-prog-pct">0%</span>
            </div>
            <div class="progress-bar-wrap">
              <div id="divulgar-prog-fill" class="progress-bar-fill"></div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- PAINEL DE DISPARO EM MASSA NO PRIVADO (PV) -->
    <div class="panel-card" style="margin-bottom: 1.5rem; border: 1px solid rgba(83, 189, 235, 0.4);">
      <div class="panel-header-title">
        <span>👤 Disparo em Massa no Privado (PV + DDI + Multi-Bot <code>!divpvbot</code>)</span>
        <span id="pv-contacts-badge" class="badge badge-info" style="font-size:0.75rem;">0 contactos</span>
      </div>

      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 1.5rem; align-items: start;">
        <div>
          <div style="display: flex; gap: 10px; align-items: flex-end; margin-bottom: 0.75rem;">
            <div style="flex: 0 0 140px;">
              <label style="font-size: 0.82rem; color: var(--wa-text-muted); font-weight: 700; display: block; margin-bottom: 6px;">DDI Padrão (ex: 258):</label>
              <input id="pv-ddi" type="text" value="258" placeholder="258" style="width: 100%; background: var(--wa-card-inner); border: 1px solid var(--wa-border); border-radius: 8px; color: var(--wa-text); padding: 9px 12px; font-size: 0.92rem; font-weight: 700; outline: none;">
            </div>
            <button id="btn-apply-pv-ddi" type="button" class="btn-sec" style="padding: 9px 14px;">🌍 Aplicar DDI</button>
            <button id="btn-clear-pv-contacts" type="button" class="btn-danger" style="padding: 9px 12px; margin-left: auto;">🗑️ Limpar</button>
          </div>

          <label style="font-size: 0.82rem; color: var(--wa-text-muted); font-weight: 700; display: block; margin-bottom: 6px;">📋 Carregar Lista de Contactos (.txt ou .csv):</label>
          <div id="pv-contacts-upload-area" style="border: 2px dashed var(--wa-border); border-radius: 10px; padding: 12px; text-align: center; cursor: pointer; margin-bottom: 0.75rem; transition: border-color 0.2s;" onclick="document.getElementById('pv-contacts-input').click()">
            <div id="pv-contacts-upload-label" style="color: var(--wa-text-muted); font-size: 0.84rem;">📄 Clique para enviar arquivo .txt ou .csv</div>
            <input id="pv-contacts-input" type="file" accept=".txt,.csv,text/plain,text/csv" style="display:none">
          </div>

          <div id="pv-contacts-summary" style="display: none; background: rgba(83, 189, 235, 0.12); border: 1px solid rgba(83, 189, 235, 0.3); border-radius: 8px; padding: 8px 12px; margin-bottom: 0.75rem; font-size: 0.8rem; color: var(--wa-blue);">
            ✅ Lista pronta
          </div>

          <label style="font-size: 0.82rem; color: var(--wa-text-muted); font-weight: 700; display: block; margin-bottom: 6px;">Mensagem ou Legenda PV:</label>
          <textarea id="pv-msg" style="height: 95px; margin-bottom: 0.5rem;" placeholder="Digite aqui a mensagem para enviar no privado..."></textarea>
        </div>

        <div>
          <label style="font-size: 0.82rem; color: var(--wa-text-muted); font-weight: 700; display: block; margin-bottom: 6px;">📎 Anexar Mídia PV (Imagem, Vídeo, Áudio, PDF):</label>
          <div id="pv-upload-area" style="border: 2px dashed var(--wa-border); border-radius: 10px; padding: 14px; text-align: center; cursor: pointer; margin-bottom: 0.75rem; transition: border-color 0.2s;" onclick="document.getElementById('pv-media-input').click()">
            <div id="pv-upload-label" style="color: var(--wa-text-muted); font-size: 0.85rem;">📂 Clique para selecionar qualquer mídia</div>
            <input id="pv-media-input" type="file" accept="*" style="display:none">
          </div>

          <div id="pv-media-bar" style="display:none; background: rgba(83, 189, 235, 0.12); border: 1px solid rgba(83, 189, 235, 0.3); border-radius: 8px; padding: 8px 12px; margin-bottom: 0.75rem; align-items: center; justify-content: space-between;">
            <span id="pv-media-text" style="font-size:0.82rem; color:var(--wa-blue);">✅ Mídia anexada</span>
            <button id="btn-remove-pv-media" class="btn-danger" style="padding: 3px 10px; font-size: 0.8rem;">🗑️ Remover</button>
          </div>

          <p style="font-size: 0.8rem; color: var(--wa-text-muted); line-height: 1.5; margin-bottom: 10px;">
            • <b>Pausa Anti-Ban:</b> 10 minutos de espera a cada 10 disparos por bot.<br>
            • <b>Multi-Bot (!divpvbot):</b> Divide os contactos entre todos os bots conectados!
          </p>

          <div class="btn-group" style="margin-top: 5px;">
            <button id="btn-start-pv-broadcast" style="flex: 1;">👤 Disparar PV (Principal)</button>
            <button id="btn-start-pv-all" class="btn-blue" style="flex: 1;">🤖 Disparar PV Todos Bots (!divpvbot)</button>
            <button id="btn-stop-pv-broadcast" class="btn-danger" style="display: none;">🛑 Cancelar Disparo PV</button>
          </div>

          <div id="pv-prog-box" style="display: none; margin-top: 10px;">
            <div style="display:flex; justify-content:space-between; font-size:0.8rem; color:var(--wa-text-muted);">
              <span id="pv-prog-text">Progresso PV...</span>
              <span id="pv-prog-pct">0%</span>
            </div>
            <div class="progress-bar-wrap">
              <div id="pv-prog-fill" class="progress-bar-fill" style="background: var(--wa-blue);"></div>
            </div>
            <div id="pv-pause-alert" style="display: none; margin-top: 6px; font-size: 0.8rem; color: var(--wa-yellow); font-weight: 700;">
              ⏸️ Aguardando pausa anti-ban de 10 minutos...
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- AUTO-RESPONDER INTELIGENTE -->
    <div class="panel-card" style="margin-bottom: 1.5rem;">
      <div class="panel-header-title">
        <span>🤖 Auto-Responder Inteligente (PV / GP / ALL)</span>
        <span id="autoresp-scope-tag" class="badge badge-info" style="font-size:0.75rem;">${syncSummary.multiEnabled ? 'Modo MULTI: aplica em TODOS os bots' : 'Apenas Bot Principal'}</span>
      </div>
      <div style="display: grid; grid-template-columns: 1fr 2fr; gap: 1.5rem; align-items: start;">
        <div>
          <label style="font-size: 0.82rem; color: var(--wa-text-muted); font-weight: 700; display: block; margin-bottom: 6px;">Modo de Atuação:</label>
          <select id="autoresp-mode" style="width: 100%; margin-bottom: 1rem;">
            <option value="off">⏹️ Desativado</option>
            <option value="pv">👤 Apenas Mensagens Privadas (PV)</option>
            <option value="gp">👥 Apenas Grupos (GP) + Menção Invisível</option>
            <option value="all">🌐 Todos (PV + Grupos)</option>
          </select>
          <p style="font-size: 0.8rem; color: var(--wa-text-muted); line-height: 1.5;">
            • <b>Menção Invisível:</b> Notifica todos no grupo.<br>
            • <b>Cooldown:</b> 1 resposta/hora por conversa.<br>
            • <b>Delay Seguro:</b> 5s - 8s entre respostas.
          </p>
        </div>
        <div>
          <label style="font-size: 0.82rem; color: var(--wa-text-muted); font-weight: 700; display: block; margin-bottom: 6px;">Mensagem / Legenda de Resposta:</label>
          <textarea id="autoresp-msg" style="height: 70px; margin-bottom: 0.75rem;" placeholder="Digite a mensagem ou legenda..."></textarea>

          <label style="font-size: 0.82rem; color: var(--wa-text-muted); font-weight: 700; display: block; margin-bottom: 6px;">📎 Anexo Mídia / Arquivo (qualquer formato, máx 100MB):</label>
          <div id="media-upload-area" style="border: 2px dashed var(--wa-border); border-radius: 10px; padding: 14px; text-align: center; cursor: pointer; margin-bottom: 0.75rem; transition: border-color 0.2s;" onclick="document.getElementById('autoresp-media-input').click()">
            <div id="media-upload-label" style="color: var(--wa-text-muted); font-size: 0.85rem;">📂 Clique para selecionar qualquer arquivo</div>
            <input id="autoresp-media-input" type="file" accept="*" style="display:none">
          </div>
          <div id="media-status-bar" style="display:none; background: rgba(37,211,102,0.12); border: 1px solid rgba(37,211,102,0.3); border-radius: 8px; padding: 8px 12px; margin-bottom: 0.75rem; align-items: center; justify-content: space-between;">
            <span id="media-status-text" style="font-size:0.82rem; color:#25d366;">✅ Arquivo anexado</span>
            <button id="btn-remove-media" class="btn-danger" style="padding: 3px 10px; font-size: 0.8rem;">🗑️ Remover</button>
          </div>

          <button id="btn-save-autoresp" style="width: 100%;">💾 Salvar Configurações do Auto-Responder</button>
        </div>
      </div>
    </div>

    <!-- TABELA DE LINKS -->
    <div class="table-card">
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 1rem; flex-wrap: wrap; gap: 0.5rem;">
        <div class="panel-header-title" style="margin-bottom: 0; border: none; padding: 0;">
          <span>📋 Grupos Cadastrados no Banco / Fila</span>
        </div>
        <input id="search-table" type="text" placeholder="Filtrar grupos por nome ou URL..." style="background: var(--wa-card-inner); border: 1px solid var(--wa-border); color: #fff; padding: 8px 14px; border-radius: 8px; font-size: 0.85rem; outline: none; min-width: 250px;">
      </div>

      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>Nome do Grupo</th>
            <th>URL / Link</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody id="table-body">
          <tr><td colspan="4" style="text-align: center; color: var(--wa-text-muted);">Carregando grupos...</td></tr>
        </tbody>
      </table>
    </div>
  </div>

  <div class="toast" id="toast"></div>

  <script>
    function showToast(msg) {
      const t = document.getElementById('toast');
      t.innerText = msg;
      t.style.display = 'block';
      setTimeout(() => { t.style.display = 'none'; }, 3200);
    }

    const userEditingSet = new Set();
    ['autoresp-msg', 'autoresp-mode', 'links-input', 'divulgar-msg', 'pv-msg', 'pv-ddi'].forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('focus', () => userEditingSet.add(id));
        el.addEventListener('blur', () => userEditingSet.delete(id));
        el.addEventListener('input', () => userEditingSet.add(id));
      }
    });

    async function triggerApi(payload, toastOk) {
      const res = await fetch('/api/trigger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const d = await res.json();
      if (d.success) {
        if (toastOk) showToast(toastOk);
        updateStatus();
      } else {
        showToast('❌ ' + (d.error || 'Erro ao executar ação'));
      }
      return d;
    }

    function renderSecondaryBots(bots) {
      const container = document.getElementById('bots-list');
      if (!container) return;
      if (container.contains(document.activeElement)) return;

      const secondary = (bots || []).filter(b => !b.isMain);
      const tag = document.getElementById('multibot-summary-tag');
      const onlineSec = secondary.filter(b => b.isConnected).length;
      if (tag) tag.innerText = onlineSec + '/' + secondary.length + ' secundários online';

      if (secondary.length === 0) {
        if (container.dataset.hash !== 'empty') {
          container.dataset.hash = 'empty';
          container.innerHTML = '<div style="color: var(--wa-text-muted); font-size: 0.85rem; padding: 0.5rem 0;">Nenhum bot secundário criado ainda. Envie <code>/criarbot</code> no WhatsApp do Bot Principal ou clique em <b>Criar Bot Secundário</b> acima.</div>';
        }
        return;
      }

      const hash = secondary.map(b => [b.id, b.isConnected, b.qrStopped, b.isPausedWait, b.latestPairingCode || '', b.phoneNumber, (b.ownerNumbers || []).join(','), b.latestQR ? b.latestQR.slice(0, 32) : '', b.autoRespMode, b.stats?.pending, b.stats?.success, b.stats?.joinedViaShared || 0].join('|')).join('||');
      if (container.dataset.hash === hash) return;
      container.dataset.hash = hash;

      container.innerHTML = secondary.map(b => {
        const statusHtml = b.isConnected
          ? '<span class="badge badge-success">🟢 +' + (b.phoneNumber || 'online') + '</span>'
          : (b.qrStopped
              ? '<span class="badge badge-warning">⏸️ QR Expirado (Pausado)</span>'
              : (b.latestQR ? '<span class="badge badge-warning">🟡 Aguardando QR</span>' : '<span class="badge badge-info">⏳ Conectando...</span>'));

        const pauseNote = b.isPausedWait && b.nextScheduledRun
          ? '<div style="font-size:0.74rem;color:var(--wa-yellow);">⏳ Pausa limite 429 até ' + new Date(b.nextScheduledRun).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) + '</div>'
          : '';

        const pairingHtml = (!b.isConnected && b.latestPairingCode)
          ? '<div style="text-align:center;background:var(--wa-panel);border:1px dashed var(--wa-green);border-radius:8px;padding:8px;"><div style="font-size:0.72rem;color:var(--wa-text-muted);">Código de Pareamento:</div><div style="font-size:1.25rem;font-weight:800;letter-spacing:4px;color:var(--wa-green);font-family:monospace;">' + b.latestPairingCode + '</div></div>'
          : '';

        const qrHtml = (!b.isConnected && b.latestQR)
          ? '<img class="bot-card-qr" src="' + b.latestQR + '" alt="QR ' + b.id + '"><div style="text-align:center;font-size:0.75rem;color:var(--wa-text-muted);">Escaneie no WhatsApp secundário</div>'
          : (!b.isConnected && b.qrStopped
              ? '<div style="text-align:center;font-size:0.78rem;color:var(--wa-yellow);padding:6px;background:rgba(255,188,17,0.1);border-radius:6px;">Limite de QR atingido para economizar recursos. Clique em <b>Novo QR</b> ou conecte por código.</div>'
              : '');

        const ownerVal = (b.ownerNumbers || []).join(', ');
        return '<div class="bot-card">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">' +
            '<div><b>🤖 ' + b.name + '</b> <span style="font-size:0.76rem;color:var(--wa-text-muted);">(' + b.id + ')</span></div>' +
            statusHtml +
          '</div>' +
          qrHtml +
          pairingHtml +
          '<div style="font-size:0.78rem;color:var(--wa-text-muted);">' +
            'Fila: <b>' + (b.stats?.pending || 0) + '</b> pend. • Entrou: <b style="color:#25d366;">' + (b.stats?.success || 0) + '</b> • AutoResp: <b>' + (b.autoRespMode || 'off').toUpperCase() + '</b>' +
          '</div>' +
          pauseNote +
          '<div style="display:flex;gap:6px;align-items:center;">' +
            '<input id="owner-input-' + b.id + '" type="text" value="' + ownerVal + '" placeholder="Dono PV (ex: 25884...)" style="flex:1;background:var(--wa-panel);border:1px solid var(--wa-border);color:var(--wa-text);padding:6px 9px;border-radius:6px;font-size:0.8rem;outline:none;">' +
            '<button type="button" class="btn-sec" style="padding:6px 10px;font-size:0.78rem;" onclick="saveBotOwner(\\'' + b.id + '\\')">💾 Dono</button>' +
          '</div>' +
          '<div style="display:flex;gap:6px;">' +
            '<button type="button" class="btn-sec" style="flex:1;padding:6px 8px;font-size:0.78rem;" onclick="resetBotSession(\\'' + b.id + '\\')">🔄 Novo QR</button>' +
            (!b.isConnected ? '<button type="button" class="btn-blue" style="flex:1;padding:6px 8px;font-size:0.78rem;" onclick="pairSecondaryBot(\\'' + b.id + '\\')">🔑 Código</button>' : '') +
            '<button type="button" class="btn-danger" style="flex:1;padding:6px 8px;font-size:0.78rem;" onclick="removeSecondaryBot(\\'' + b.id + '\\')">🗑️ Remover</button>' +
          '</div>' +
        '</div>';
      }).join('');
    }

    window.saveBotOwner = async function(botId) {
      const el = document.getElementById('owner-input-' + botId);
      const phone = (el?.value || '').trim();
      if (!phone) { showToast('⚠️ Informe o número do dono!'); return; }
      await triggerApi({ action: 'setBotOwner', botId, phoneNumber: phone }, '✅ Dono salvo para ' + botId + '!');
    };

    window.resetBotSession = async function(botId) {
      if (!confirm('Gerar novo QR Code para ' + botId + '?')) return;
      await triggerApi({ action: 'resetSession', botId }, '🔄 Reiniciando sessão de ' + botId + '...');
    };

    window.pairSecondaryBot = async function(botId) {
      const num = prompt('Digite o número do WhatsApp secundário com DDI (ex: 258841234567):');
      if (!num || !num.trim()) return;
      const d = await triggerApi({ action: 'requestPairingCode', botId, phoneNumber: num.trim() }, '🔐 Solicitando código...');
      if (d && d.pairingCode) {
        alert('Código de pareamento para ' + botId + ': ' + d.pairingCode);
      }
    };

    window.removeSecondaryBot = async function(botId) {
      if (!confirm('Desconectar e remover permanentemente ' + botId + '?')) return;
      await triggerApi({ action: 'removeBot', botId }, '🗑️ Bot ' + botId + ' removido!');
    };

    async function updateStatus() {
      try {
        const res = await fetch('/api/status');
        const d = await res.json();
        if (!d.success) return;

        const connBadge = document.getElementById('conn-badge');
        connBadge.className = 'badge ' + (d.isConnected ? 'badge-success' : 'badge-warning');
        connBadge.innerHTML = d.isConnected ? '🟢 Principal Conectado' : '🟡 Principal Desconectado';

        const multiBadge = document.getElementById('multi-badge');
        multiBadge.className = 'badge ' + (d.multiEnabled ? 'badge-purple' : 'badge-info');
        multiBadge.innerHTML = d.multiEnabled ? '⚡ MULTI-BOT ON' : '⏹️ MULTI OFF';

        const sicroBadge = document.getElementById('sicro-badge');
        sicroBadge.className = 'badge ' + (d.sicroEnabled ? 'badge-active' : 'badge-warning');
        sicroBadge.innerHTML = d.sicroEnabled ? '🔄 SICRO ON' : '⏹️ SICRO OFF';

        const scopeTag = document.getElementById('autoresp-scope-tag');
        if (scopeTag) {
          scopeTag.innerText = d.multiEnabled ? 'Modo MULTI: aplica em TODOS os bots' : 'Apenas Bot Principal';
        }

        const procBadge = document.getElementById('proc-badge');
        procBadge.className = 'badge ' + (d.isProcessing ? 'badge-active' : 'badge-info');
        if (d.sharedQueue?.active) {
          procBadge.innerHTML = '⚡ Fila Compartilhada (' + (d.sharedQueue.botsCount || 1) + ' bots • ' + (d.sharedQueue.remainingInMemory || 0) + ' rest.)';
        } else {
          procBadge.innerHTML = d.isProcessing ? '⚡ Processando...' : '⏸️ Fila Espera';
        }

        const rdbBadge = document.getElementById('rdb-badge');
        rdbBadge.className = 'badge ' + (d.rdbModeEnabled ? 'badge-info' : 'badge-warning');
        rdbBadge.innerHTML = d.rdbModeEnabled ? '⚡ RDB Ativo' : '⏹️ RDB Inativo';

        const bcastBadge = document.getElementById('bcast-badge');
        bcastBadge.className = 'badge ' + (d.isBroadcasting ? 'badge-purple' : 'badge-info');
        bcastBadge.innerHTML = d.isBroadcasting ? '📢 Divulgando...' : '📢 Pronto';

        const sicroStatsLine = document.getElementById('sicro-stats-line');
        if (sicroStatsLine && d.syncSummary) {
          const s = d.syncSummary;
          sicroStatsLine.innerHTML = '• <b>/multi (' + (s.multiEnabled ? 'ATIVADO' : 'OFF') + '):</b> Replica configurações para todos os bots.<br>• <b>/sicro (' + (s.sicroEnabled ? 'ATIVADO' : 'OFF') + '):</b> <b>' + s.syncedGroupCodesCount + '</b> links / <b>' + s.syncedGroupJidsCount + '</b> grupos / <b>' + s.syncedPvPhonesCount + '</b> PVs sincronizados.';
        }

        renderSecondaryBots(d.bots || []);

        document.getElementById('st-pending').innerText = d.stats.pending;
        document.getElementById('st-success').innerText = d.stats.success;
        document.getElementById('st-failed').innerText = d.stats.failed;
        document.getElementById('st-total').innerText = d.stats.total;

        const modeSel = document.getElementById('autoresp-mode');
        if (modeSel && document.activeElement !== modeSel && !userEditingSet.has('autoresp-mode')) {
          modeSel.value = d.autoRespMode || 'off';
        }
        const msgArea = document.getElementById('autoresp-msg');
        if (msgArea && document.activeElement !== msgArea && !userEditingSet.has('autoresp-msg')) {
          msgArea.value = d.autoRespMsg || '';
        }

        const msBar = document.getElementById('media-status-bar');
        const msText = document.getElementById('media-status-text');
        const media = d.autoRespMedia || {};
        if (msBar && msText) {
          if (media.hasMedia) {
            msBar.style.display = 'flex';
            msText.textContent = '✅ Anexo: ' + (media.fileName || 'arquivo') + ' (' + (media.mimeType || 'mídia') + ')';
          } else {
            msBar.style.display = 'none';
          }
        }

        const divBar = document.getElementById('divulgar-media-bar');
        const divText = document.getElementById('divulgar-media-text');
        const divMedia = d.divulgarMedia || {};
        if (divBar && divText) {
          if (divMedia.hasMedia) {
            divBar.style.display = 'flex';
            divText.textContent = '✅ Mídia: ' + (divMedia.fileName || 'arquivo') + ' (' + (divMedia.mimeType || 'mídia') + ')';
          } else {
            divBar.style.display = 'none';
          }
        }

        const progBox = document.getElementById('divulgar-prog-box');
        const btnStartBcast = document.getElementById('btn-start-broadcast');
        const btnStartBcastAll = document.getElementById('btn-start-broadcast-all');
        const btnStopBcast = document.getElementById('btn-stop-broadcast');
        if (d.isBroadcasting && d.broadcastProgress?.active) {
          progBox.style.display = 'block';
          btnStartBcast.style.display = 'none';
          btnStartBcastAll.style.display = 'none';
          btnStopBcast.style.display = 'inline-flex';
          const bp = d.broadcastProgress;
          const pct = bp.total > 0 ? Math.round((bp.current / bp.total) * 100) : 0;
          document.getElementById('divulgar-prog-pct').innerText = pct + '%';
          document.getElementById('divulgar-prog-fill').style.width = pct + '%';
          document.getElementById('divulgar-prog-text').innerText = 'Enviando ' + bp.current + '/' + bp.total + ' (' + bp.success + ' sucessos, ' + bp.failed + ' falhas)...';
        } else {
          progBox.style.display = 'none';
          btnStartBcast.style.display = 'inline-flex';
          btnStartBcastAll.style.display = 'inline-flex';
          btnStopBcast.style.display = 'none';
        }

        const pvContacts = d.pvContacts || {};
        const pvDdiInput = document.getElementById('pv-ddi');
        if (pvDdiInput && document.activeElement !== pvDdiInput && !userEditingSet.has('pv-ddi') && pvContacts.ddi) {
          pvDdiInput.value = pvContacts.ddi;
        }
        const pvBadge = document.getElementById('pv-contacts-badge');
        const pvSummary = document.getElementById('pv-contacts-summary');
        if (pvBadge) pvBadge.innerText = (pvContacts.total || 0) + ' contactos (DDI +' + (pvContacts.ddi || '258') + ')';
        if (pvSummary) {
          if ((pvContacts.total || 0) > 0) {
            pvSummary.style.display = 'block';
            const prevList = (pvContacts.preview || []).map(p => '+' + p).join(', ');
            pvSummary.innerHTML = '✅ <b>' + pvContacts.total + '</b> contactos (' + (pvContacts.fileName || 'lista') + ') — Ex: <code>' + prevList + '</code>';
          } else {
            pvSummary.style.display = 'none';
          }
        }

        const pvBar = document.getElementById('pv-media-bar');
        const pvText = document.getElementById('pv-media-text');
        const pvMedia = d.pvMedia || {};
        if (pvBar && pvText) {
          if (pvMedia.hasMedia) {
            pvBar.style.display = 'flex';
            pvText.textContent = '✅ Mídia: ' + (pvMedia.fileName || 'arquivo') + ' (' + (pvMedia.mimeType || 'mídia') + ')';
          } else {
            pvBar.style.display = 'none';
          }
        }

        const pvProgBox = document.getElementById('pv-prog-box');
        const btnStartPv = document.getElementById('btn-start-pv-broadcast');
        const btnStartPvAll = document.getElementById('btn-start-pv-all');
        const btnStopPv = document.getElementById('btn-stop-pv-broadcast');
        const pvPauseAlert = document.getElementById('pv-pause-alert');
        if (d.isPvBroadcasting && d.pvBroadcastProgress?.active) {
          pvProgBox.style.display = 'block';
          btnStartPv.style.display = 'none';
          btnStartPvAll.style.display = 'none';
          btnStopPv.style.display = 'inline-flex';
          const pp = d.pvBroadcastProgress;
          const pct = pp.total > 0 ? Math.round((pp.current / pp.total) * 100) : 0;
          document.getElementById('pv-prog-pct').innerText = pct + '%';
          document.getElementById('pv-prog-fill').style.width = pct + '%';
          document.getElementById('pv-prog-text').innerText = 'Enviando ' + pp.current + '/' + pp.total + ' (' + pp.success + ' sucessos, ' + pp.failed + ' falhas)...';
          if (pp.isPaused && pvPauseAlert) {
            const mins = String(Math.floor((pp.pauseRemainingSeconds || 0) / 60)).padStart(2, '0');
            const secs = String((pp.pauseRemainingSeconds || 0) % 60).padStart(2, '0');
            pvPauseAlert.style.display = 'block';
            pvPauseAlert.innerText = '⏸️ Pausa anti-ban (10 min a cada 10 envios) — retomando em ' + mins + ':' + secs + '...';
          } else if (pvPauseAlert) {
            pvPauseAlert.style.display = 'none';
          }
        } else {
          pvProgBox.style.display = 'none';
          btnStartPv.style.display = 'inline-flex';
          btnStartPvAll.style.display = 'inline-flex';
          btnStopPv.style.display = 'none';
          if (pvPauseAlert) pvPauseAlert.style.display = 'none';
        }

        const qrBox = document.getElementById('qr-box');
        const codeDisplay = document.getElementById('pairing-code-display');
        const codeVal = document.getElementById('pairing-code-val');
        if (d.isConnected) {
          qrBox.innerHTML = '<div style="color: #25d366; font-size: 1.25rem; font-weight: 700;">✅ WhatsApp Conectado & Ativo</div><p style="color: var(--wa-text-muted); font-size: 0.85rem; margin-top: 10px;">O Bot Principal está ativo.</p>';
          if (codeDisplay) {
            codeDisplay.style.display = 'block';
            codeDisplay.innerHTML = '<div style="color: #25d366; font-size: 1.15rem; font-weight: 700;">✅ WhatsApp Conectado & Ativo</div><p style="color: var(--wa-text-muted); font-size: 0.85rem; margin-top: 6px;">Sessão pareada com sucesso.</p>';
          }
        } else {
          if (d.pairingCode && codeDisplay && codeVal) {
            codeDisplay.style.display = 'block';
            codeVal.innerText = d.pairingCode;
          }
          if (d.latestQR) {
            qrBox.innerHTML = '<img src="' + d.latestQR + '" alt="QR Code WhatsApp" /><p style="color: var(--wa-text-muted); font-size: 0.85rem; margin-top: 10px;">Abra o WhatsApp &gt; Aparelhos Conectados &gt; Conectar um Aparelho</p>';
          } else {
            qrBox.innerHTML = '<p style="color: var(--wa-text-muted);">⏳ Carregando código QR...</p>';
          }
        }
      } catch (e) {}
    }

    async function loadTable() {
      try {
        const res = await fetch('/api/links');
        const d = await res.json();
        if (d.success && Array.isArray(d.data)) {
          const tbody = document.getElementById('table-body');
          const filter = document.getElementById('search-table').value.toLowerCase();
          const items = d.data.filter(i => (i.url || '').toLowerCase().includes(filter) || (i.group_name || '').toLowerCase().includes(filter));
          if (items.length === 0) {
            tbody.innerHTML = '<tr><td colspan="4" style="text-align: center; color: var(--wa-text-muted);">Nenhum grupo encontrado</td></tr>';
            return;
          }
          tbody.innerHTML = items.map((item, idx) => {
            let tagClass = 'tag-pending';
            if (item.status === 'success') tagClass = 'tag-success';
            if (item.status === 'failed' || item.status === 'rate_limited') tagClass = 'tag-failed';
            return '<tr>' +
              '<td>' + (idx + 1) + '</td>' +
              '<td style="font-weight: 600;">' + (item.group_name || '—') + '</td>' +
              '<td><a href="' + item.url + '" target="_blank" style="color: var(--wa-green); text-decoration: none;">' + item.url + '</a></td>' +
              '<td><span class="status-tag ' + tagClass + '">' + (item.status || 'pending').toUpperCase() + '</span></td>' +
            '</tr>';
          }).join('');
        }
      } catch (e) {}
    }

    // Tabs de conexão Bot Principal
    const tabCodeBtn = document.getElementById('tab-code-btn');
    const tabQrBtn = document.getElementById('tab-qr-btn');
    const tabCodeContent = document.getElementById('tab-code-content');
    const qrBox = document.getElementById('qr-box');
    tabCodeBtn.addEventListener('click', () => {
      tabCodeBtn.style.background = 'var(--wa-green)';
      tabCodeBtn.style.color = '#111b21';
      tabQrBtn.style.background = '';
      tabQrBtn.style.color = '';
      tabCodeContent.style.display = 'block';
      qrBox.style.display = 'none';
    });
    tabQrBtn.addEventListener('click', () => {
      tabQrBtn.style.background = 'var(--wa-green)';
      tabQrBtn.style.color = '#111b21';
      tabCodeBtn.style.background = '';
      tabCodeBtn.style.color = '';
      tabCodeContent.style.display = 'none';
      qrBox.style.display = 'flex';
    });

    const phoneInput = document.getElementById('phone-number-input');
    if (phoneInput) {
      phoneInput.addEventListener('focus', () => userEditingSet.add('phone-number-input'));
      phoneInput.addEventListener('input', () => userEditingSet.add('phone-number-input'));
      phoneInput.addEventListener('blur', () => userEditingSet.delete('phone-number-input'));
    }

    document.getElementById('btn-request-code').addEventListener('click', async () => {
      const phone = (phoneInput.value || '').trim();
      if (!phone) { showToast('⚠️ Digite o número com DDI!'); return; }
      const btn = document.getElementById('btn-request-code');
      btn.disabled = true;
      btn.innerText = '⏳ Gerando...';
      try {
        const d = await triggerApi({ action: 'requestPairingCode', phoneNumber: phone }, '✅ Código gerado!');
        if (d.success && d.pairingCode) {
          document.getElementById('pairing-code-display').style.display = 'block';
          document.getElementById('pairing-code-val').innerText = d.pairingCode;
        }
      } finally {
        btn.disabled = false;
        btn.innerText = '📲 Obter Código';
      }
    });

    document.getElementById('btn-reset-session').addEventListener('click', async () => {
      if (!confirm('Desconectar a sessão atual do Bot Principal?')) return;
      await triggerApi({ action: 'resetSession', botId: 'main' }, '📲 Sessão reiniciada!');
    });

    document.getElementById('btn-add').addEventListener('click', async () => {
      const input = document.getElementById('links-input');
      const text = input.value.trim();
      if (!text) { showToast('Cole pelo menos um link!'); return; }
      const res = await fetch('/api/links', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
      const d = await res.json();
      if (d.success) {
        showToast('✨ ' + d.addedCount + ' novos links adicionados!');
        input.value = '';
        userEditingSet.delete('links-input');
        updateStatus();
        loadTable();
      }
    });

    document.getElementById('btn-process').addEventListener('click', () => triggerApi({ action: 'process' }, '⚡ Processamento iniciado!'));
    document.getElementById('btn-stop').addEventListener('click', () => triggerApi({ action: 'stop' }, '🛑 Processamento interrompido!'));
    document.getElementById('btn-toggle-rdb').addEventListener('click', () => triggerApi({ action: 'toggleRdb' }, '🔄 Modo RDB alternado!'));
    document.getElementById('btn-clear').addEventListener('click', async () => {
      if (!confirm('Apagar todos os links salvos?')) return;
      const res = await fetch('/api/links', { method: 'DELETE' });
      const d = await res.json();
      if (d.success) { showToast('🗑️ Banco e fila limpos!'); updateStatus(); loadTable(); }
    });

    // Multi-bot actions
    document.getElementById('btn-create-bot').addEventListener('click', () => triggerApi({ action: 'createBot' }, '🤖 Bot secundário criado! Aguarde o QR Code aparecer abaixo.'));
    document.getElementById('btn-toggle-multi').addEventListener('click', () => triggerApi({ action: 'toggleMulti' }, '⚡ Estado MULTI-BOT alternado!'));
    document.getElementById('btn-toggle-sicro').addEventListener('click', () => triggerApi({ action: 'toggleSicro' }, '🔄 Modo SICRO alternado!'));
    document.getElementById('btn-sync-now').addEventListener('click', () => triggerApi({ action: 'syncNow' }, '🔍 Grupos sincronizados!'));

    // Broadcast Grupos
    document.getElementById('btn-start-broadcast').addEventListener('click', () => {
      const msg = document.getElementById('divulgar-msg').value.trim();
      if (!confirm('Iniciar divulgação em grupos no Bot Principal?')) return;
      triggerApi({ action: 'broadcast', msg }, '🚀 Divulgação iniciada!');
    });
    document.getElementById('btn-start-broadcast-all').addEventListener('click', () => {
      const msg = document.getElementById('divulgar-msg').value.trim();
      if (!confirm('Iniciar divulgação em grupos usando TODOS os bots conectados (!divgpbot)?')) return;
      triggerApi({ action: 'broadcastAllBots', msg }, '🤖 Divulgação Multi-Bot iniciada!');
    });
    document.getElementById('btn-stop-broadcast').addEventListener('click', () => triggerApi({ action: 'stopAllBroadcasts' }, '🛑 Divulgação cancelada!'));

    async function setupMediaUpload(inputId, areaId, labelId, barId, textId, endpoint, extraText) {
      const input = document.getElementById(inputId);
      const area = document.getElementById(areaId);
      const label = document.getElementById(labelId);
      if (!input) return;
      input.addEventListener('change', async () => {
        const file = input.files[0];
        if (!file) return;
        if (file.size > 100 * 1024 * 1024) { showToast('⚠️ Máximo 100MB!'); return; }
        label.textContent = '⏳ Enviando ' + file.name + '...';
        const fd = new FormData();
        fd.append('media', file, file.name);
        const res = await fetch(endpoint, { method: 'POST', body: fd });
        const d = await res.json();
        if (d.success) {
          label.textContent = '✅ ' + file.name + ' anexado!';
          area.style.borderColor = '#25d366';
          document.getElementById(barId).style.display = 'flex';
          document.getElementById(textId).textContent = '✅ ' + extraText + ': ' + file.name;
          showToast('📎 ' + file.name + ' enviado!');
        } else {
          label.textContent = '❌ Erro no upload.';
          showToast('❌ ' + (d.error || 'Erro'));
        }
      });
    }

    setupMediaUpload('divulgar-media-input', 'divulgar-upload-area', 'divulgar-upload-label', 'divulgar-media-bar', 'divulgar-media-text', '/api/divulgar/media', 'Mídia');
    setupMediaUpload('pv-media-input', 'pv-upload-area', 'pv-upload-label', 'pv-media-bar', 'pv-media-text', '/api/pv/media', 'Mídia');
    setupMediaUpload('autoresp-media-input', 'media-upload-area', 'media-upload-label', 'media-status-bar', 'media-status-text', '/api/autoresp/media', 'Anexo');

    document.getElementById('btn-remove-divulgar-media').addEventListener('click', async (e) => {
      e.stopPropagation();
      await fetch('/api/divulgar/media', { method: 'DELETE' });
      document.getElementById('divulgar-media-bar').style.display = 'none';
      showToast('🗑️ Mídia removida!');
    });
    document.getElementById('btn-remove-pv-media').addEventListener('click', async (e) => {
      e.stopPropagation();
      await fetch('/api/pv/media', { method: 'DELETE' });
      document.getElementById('pv-media-bar').style.display = 'none';
      showToast('🗑️ Mídia PV removida!');
    });
    document.getElementById('btn-remove-media').addEventListener('click', async (e) => {
      e.stopPropagation();
      await fetch('/api/autoresp/media', { method: 'DELETE' });
      document.getElementById('media-status-bar').style.display = 'none';
      showToast('🗑️ Anexo AutoResp removido!');
    });

    // PV Contacts upload & DDI
    document.getElementById('pv-contacts-input').addEventListener('change', async () => {
      const input = document.getElementById('pv-contacts-input');
      const file = input.files[0];
      if (!file) return;
      const ddiVal = (document.getElementById('pv-ddi').value || '258').replace(/\\D/g, '') || '258';
      const fd = new FormData();
      fd.append('ddi', ddiVal);
      fd.append('contacts', file, file.name);
      const res = await fetch('/api/pv/contacts', { method: 'POST', body: fd });
      const d = await res.json();
      if (d.success) {
        showToast('📋 ' + d.total + ' contactos carregados (DDI +' + d.ddi + ')!');
        updateStatus();
      } else {
        showToast('❌ ' + (d.error || 'Erro'));
      }
    });

    document.getElementById('btn-apply-pv-ddi').addEventListener('click', async () => {
      const ddiVal = (document.getElementById('pv-ddi').value || '').replace(/\\D/g, '');
      if (!ddiVal) { showToast('⚠️ Informe o DDI!'); return; }
      const res = await fetch('/api/pv/contacts/ddi', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ddi: ddiVal })
      });
      const d = await res.json();
      if (d.success) {
        userEditingSet.delete('pv-ddi');
        showToast('🌍 DDI +' + d.ddi + ' aplicado em ' + d.total + ' contactos!');
        updateStatus();
      }
    });

    document.getElementById('btn-clear-pv-contacts').addEventListener('click', async () => {
      if (!confirm('Limpar lista de contactos PV?')) return;
      await fetch('/api/pv/contacts', { method: 'DELETE' });
      showToast('🗑️ Lista PV limpa!');
      updateStatus();
    });

    document.getElementById('btn-start-pv-broadcast').addEventListener('click', () => {
      const msg = document.getElementById('pv-msg').value.trim();
      const ddi = (document.getElementById('pv-ddi').value || '258').replace(/\\D/g, '') || '258';
      if (!confirm('Iniciar disparo PV no Bot Principal com DDI +' + ddi + '?')) return;
      triggerApi({ action: 'broadcastPv', msg, ddi }, '🚀 Disparo PV iniciado!');
    });

    document.getElementById('btn-start-pv-all').addEventListener('click', () => {
      const msg = document.getElementById('pv-msg').value.trim();
      const ddi = (document.getElementById('pv-ddi').value || '258').replace(/\\D/g, '') || '258';
      if (!confirm('Iniciar disparo PV dividindo entre TODOS os bots (!divpvbot) com DDI +' + ddi + '?')) return;
      triggerApi({ action: 'broadcastPvAllBots', msg, ddi }, '🤖 Disparo PV Multi-Bot iniciado!');
    });

    document.getElementById('btn-stop-pv-broadcast').addEventListener('click', () => triggerApi({ action: 'stopAllPvBroadcasts' }, '🛑 Disparo PV cancelado!'));

    document.getElementById('btn-save-autoresp').addEventListener('click', async () => {
      const mode = document.getElementById('autoresp-mode').value;
      const msg = document.getElementById('autoresp-msg').value;
      const d = await triggerApi({ action: 'setAutoResp', mode, msg }, '🤖 Auto-Responder salvo!');
      if (d.success) {
        userEditingSet.delete('autoresp-msg');
        userEditingSet.delete('autoresp-mode');
      }
    });

    document.getElementById('search-table').addEventListener('input', loadTable);

    updateStatus();
    loadTable();
    setInterval(updateStatus, 3000);
    setInterval(loadTable, 10000);
  </script>
</body>
</html>`;
}
