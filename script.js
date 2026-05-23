// ---------- CONFIG ----------
const ADMIN_PASSWORD = 'saojoao2026';
const PRICE = 20;
const STORAGE_PREFIX = 'pedido:';
const INDEX_KEY = '__pedidos_index_v1';

// ============================================================
// BACKEND (Google Sheets) - cole aqui a URL do seu Apps Script
// Veja o README.md para o passo a passo de configuração.
// Se ficar vazio, o formulário usa armazenamento local.
// ============================================================
const BACKEND_URL = 'https://script.google.com/macros/s/AKfycbz9Hmzkp3Issr1KndUBnk8O9_K-eltKTBFam5HdnSXziy0EbTpmGijGO9pJWVIXfiMfoA/exec';

// ---------- BACKEND HELPERS ----------
function hasBackend() {
  return BACKEND_URL && BACKEND_URL.length > 0 && BACKEND_URL.startsWith('http');
}

async function backendSave(order) {
  if (!hasBackend()) return { ok: false, skipped: true };
  try {
    const response = await fetch(BACKEND_URL, {
      method: 'POST',
      mode: 'cors',
      redirect: 'follow',
      // text/plain evita preflight CORS
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(order)
    });
    const result = await response.json();
    return result;
  } catch (e) {
    console.error('backendSave failed:', e);
    return { ok: false, error: e.message || String(e) };
  }
}

async function backendList() {
  if (!hasBackend()) return null;
  try {
    const response = await fetch(BACKEND_URL + '?t=' + Date.now(), {
      method: 'GET',
      mode: 'cors',
      redirect: 'follow'
    });
    const result = await response.json();
    if (result.ok && Array.isArray(result.orders)) return result.orders;
    return null;
  } catch (e) {
    console.error('backendList failed:', e);
    return null;
  }
}

async function backendDelete(timestamp) {
  if (!hasBackend()) return { ok: false, skipped: true };
  try {
    const response = await fetch(BACKEND_URL, {
      method: 'POST',
      mode: 'cors',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'delete', timestamp: timestamp })
    });
    return await response.json();
  } catch (e) {
    console.error('backendDelete failed:', e);
    return { ok: false, error: e.message };
  }
}

// ---------- STORAGE ABSTRACTION ----------
// Usa window.storage do Claude quando disponível (compartilhado entre todos os acessos do artefato).
// Se não estiver no Claude, cai pro localStorage (funciona em qualquer lugar, mas só salva no aparelho).
const $storage = (() => {
  const hasClaudeStorage = typeof window !== 'undefined'
    && window.storage
    && typeof window.storage.set === 'function';

  if (hasClaudeStorage) {
    window.__storageMode = 'claude';
    return window.storage;
  }

  window.__storageMode = 'local';
  const LS_PREFIX = '__sj_';

  return {
    async set(key, value, shared) {
      try {
        localStorage.setItem(LS_PREFIX + key, value);
        return { key, value, shared: !!shared };
      } catch (e) {
        console.error('localStorage.set failed:', e);
        return null;
      }
    },
    async get(key, shared) {
      const v = localStorage.getItem(LS_PREFIX + key);
      if (v === null) throw new Error('Chave não encontrada: ' + key);
      return { key, value: v, shared: !!shared };
    },
    async delete(key, shared) {
      const existed = localStorage.getItem(LS_PREFIX + key) !== null;
      localStorage.removeItem(LS_PREFIX + key);
      return { key, deleted: existed, shared: !!shared };
    },
    async list(prefix, shared) {
      const keys = [];
      const fullPrefix = LS_PREFIX + (prefix || '');
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(fullPrefix)) {
          keys.push(k.slice(LS_PREFIX.length));
        }
      }
      return { keys, prefix, shared: !!shared };
    }
  };
})();

// ---------- UTILS ----------
function $(id) { return document.getElementById(id); }
function showToast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 2500);
}

function maskPhone(value) {
  // Brazilian phone mask: (XX) XXXXX-XXXX
  let v = value.replace(/\D/g, '').slice(0, 11);
  if (v.length <= 2) return v.length ? '(' + v : v;
  if (v.length <= 7) return '(' + v.slice(0, 2) + ') ' + v.slice(2);
  return '(' + v.slice(0, 2) + ') ' + v.slice(2, 7) + '-' + v.slice(7);
}

function formatDate(ts) {
  const d = new Date(ts);
  const pad = n => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth()+1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function cleanPhone(p) {
  return (p || '').replace(/\D/g, '');
}

// ---------- INDEX MANAGEMENT (doesn't depend on list()) ----------
// We maintain our own index of order keys so we never need list().
// The index is a JSON array of {key, shared, ts} stored under INDEX_KEY.

async function readIndex() {
  // Try both scopes to find the index
  for (const scope of [true, false]) {
    try {
      const r = await $storage.get(INDEX_KEY, scope);
      if (r && r.value) {
        const idx = JSON.parse(r.value);
        if (Array.isArray(idx)) return { idx, scope };
      }
    } catch (e) { /* key probably doesn't exist */ }
  }
  return { idx: [], scope: null };
}

async function writeIndex(idx) {
  const json = JSON.stringify(idx);
  // Try shared first, then private (so others can see the index too)
  for (const scope of [true, false]) {
    try {
      const r = await $storage.set(INDEX_KEY, json, scope);
      if (r) return scope;
    } catch (e) {}
  }
  // Last resort: try without specifying scope
  try {
    const r = await $storage.set(INDEX_KEY, json);
    if (r) return null;
  } catch (e) {}
  return false;
}

async function appendToIndex(entry) {
  try {
    const { idx } = await readIndex();
    // Dedupe by key
    if (!idx.some(e => e.key === entry.key)) {
      idx.push(entry);
    }
    return await writeIndex(idx);
  } catch (e) {
    console.warn('appendToIndex failed:', e);
    return false;
  }
}

async function removeFromIndex(key) {
  try {
    const { idx } = await readIndex();
    const next = idx.filter(e => e.key !== key);
    return await writeIndex(next);
  } catch (e) {
    console.warn('removeFromIndex failed:', e);
    return false;
  }
}

// ---------- SIZE SELECTOR ----------
const sizeGrid = $('size-grid');
const sizeInput = $('tamanho');
sizeGrid.addEventListener('click', (e) => {
  const pill = e.target.closest('.size-pill');
  if (!pill) return;
  sizeGrid.querySelectorAll('.size-pill').forEach(p => p.classList.remove('selected'));
  pill.classList.add('selected');
  sizeInput.value = pill.dataset.size;
});

// ---------- PHONE MASK ----------
const whatsappInput = $('whatsapp');
whatsappInput.addEventListener('input', (e) => {
  e.target.value = maskPhone(e.target.value);
});

// ---------- FORM SUBMIT ----------
const form = $('order-form');
const submitBtn = $('submit-btn');
const errorMsg = $('error-msg');

function showError(msg) {
  errorMsg.textContent = msg;
  errorMsg.classList.add('show');
  setTimeout(() => errorMsg.classList.remove('show'), 5000);
}

// Robust save that tries multiple strategies. Returns {ok, scope, attempts, error}.
async function saveOrderResilient(key, value) {
  const attempts = [];
  let lastErr = null;

  // Check API availability
  if (!$storage || typeof $storage.set !== 'function') {
    return { ok: false, scope: null, attempts: ['no-storage-api'], error: new Error('$storage indisponível') };
  }

  // Strategy 1: shared:true (preferred - admin sees all)
  try {
    const r = await $storage.set(key, value, true);
    if (r) return { ok: true, scope: 'shared', attempts: [...attempts, 'shared:ok'] };
    attempts.push('shared:null');
  } catch (e) {
    lastErr = e;
    attempts.push('shared:err:' + (e?.message || e));
  }

  // Strategy 2: default (no shared param)
  try {
    const r = await $storage.set(key, value);
    if (r) return { ok: true, scope: 'default', attempts: [...attempts, 'default:ok'] };
    attempts.push('default:null');
  } catch (e) {
    lastErr = e;
    attempts.push('default:err:' + (e?.message || e));
  }

  // Strategy 3: shared:false (private - admin may not see, but at least saves)
  try {
    const r = await $storage.set(key, value, false);
    if (r) return { ok: true, scope: 'private', attempts: [...attempts, 'private:ok'] };
    attempts.push('private:null');
  } catch (e) {
    lastErr = e;
    attempts.push('private:err:' + (e?.message || e));
  }

  return { ok: false, scope: null, attempts, error: lastErr };
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  errorMsg.classList.remove('show');

  const nome = $('nome').value.trim();
  const tamanho = sizeInput.value;
  const whatsapp = whatsappInput.value.trim();
  const whatsappDigits = cleanPhone(whatsapp);

  if (!nome || nome.length < 2) { showError('Por favor, digite seu nome completo.'); return; }
  if (!tamanho) { showError('Selecione o tamanho da camisa.'); return; }
  if (whatsappDigits.length < 10 || whatsappDigits.length > 11) {
    showError('Digite um número de WhatsApp válido com DDD.');
    return;
  }

  submitBtn.disabled = true;
  submitBtn.innerHTML = 'Enviando...';

  const order = {
    nome,
    tamanho,
    whatsapp,
    whatsapp_digits: whatsappDigits,
    timestamp: Date.now(),
    valor: PRICE
  };

  const key = STORAGE_PREFIX + order.timestamp + '_' + Math.random().toString(36).slice(2, 8);

  // Try backend first if configured (Google Sheets)
  let backendOk = false;
  if (hasBackend()) {
    const backendResult = await backendSave(order);
    if (backendResult.ok) {
      backendOk = true;
    } else {
      console.warn('Backend save falhou, vai usar storage local:', backendResult);
    }
  }

  // Always also save to $storage (backup, plus needed for non-backend mode)
  const result = await saveOrderResilient(key, JSON.stringify(order));

  // Success if EITHER backend or local saved
  if (!backendOk && !result.ok) {
    console.error('Falha em todas as estratégias:', result.attempts, result.error);
    submitBtn.disabled = false;
    submitBtn.innerHTML = '<span class="fire">🔥</span> Quero a minha! <span class="fire">🌽</span>';
    const detail = result.error?.message || result.attempts.join(' | ') || 'desconhecido';
    showError('Não foi possível salvar agora. (' + detail + ') Tente novamente em alguns segundos.');
    return;
  }

  // Convert scope string to boolean for index tracking (if saved locally)
  if (result.ok) {
    const sharedFlag = result.scope === 'shared' ? true
                     : result.scope === 'private' ? false
                     : true;
    await appendToIndex({ key, shared: sharedFlag, ts: order.timestamp });
  }

  // Show success state
  document.getElementById('form-container').innerHTML = `
    <div class="success">
      <div class="check">✓</div>
      <h2>Pedido recebido!</h2>
      <p>Seu pedido da camisa <b>São João Arrastão</b> foi registrado. Em breve te chamaremos no WhatsApp pra combinar a entrega e o pagamento.</p>
      <div class="success-detail">
        <div><strong>Nome:</strong> ${escapeHtml(nome)}</div>
        <div><strong>Tamanho:</strong> ${tamanho}</div>
        <div><strong>WhatsApp:</strong> ${escapeHtml(whatsapp)}</div>
        <div><strong>Valor:</strong> R$ ${PRICE},00</div>
      </div>
      <button class="reset-btn" onclick="location.reload()">Fazer outro pedido</button>
    </div>
  `;
  window.scrollTo({ top: 0, behavior: 'smooth' });
});

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

// ---------- ADMIN PANEL ----------
const adminLink = $('admin-link');
const adminModal = $('admin-modal');
const closeAdmin = $('close-admin');
const pwdGateBody = $('pwd-gate-body');
const adminBody = $('admin-body');
const pwdInput = $('pwd-input');
const pwdErr = $('pwd-err');
const pwdSubmit = $('pwd-submit');

adminLink.addEventListener('click', (e) => {
  e.preventDefault();
  adminModal.classList.add('show');
  pwdGateBody.style.display = '';
  adminBody.style.display = 'none';
  pwdInput.value = '';
  pwdErr.textContent = '';
  setTimeout(() => pwdInput.focus(), 100);
});

closeAdmin.addEventListener('click', () => {
  adminModal.classList.remove('show');
  stopAutoRefresh();
});
adminModal.addEventListener('click', (e) => {
  if (e.target === adminModal) {
    adminModal.classList.remove('show');
    stopAutoRefresh();
  }
});

function tryUnlock() {
  if (pwdInput.value === ADMIN_PASSWORD) {
    pwdGateBody.style.display = 'none';
    adminBody.style.display = '';

    // Render storage mode banner
    const banner = $('storage-mode-banner');
    if (banner) {
      if (hasBackend()) {
        banner.className = 'storage-mode backend';
        banner.innerHTML = '🟢 <b>Modo Google Sheets</b> — pedidos salvos na sua planilha. Funciona pra qualquer pessoa que abrir o link.';
      } else if (window.__storageMode === 'claude') {
        banner.className = 'storage-mode claude';
        banner.innerHTML = '✓ <b>Modo Claude</b> — pedidos compartilhados entre todos que abrirem o link do artefato.';
      } else {
        banner.className = 'storage-mode local';
        banner.innerHTML = '⚠ <b>Modo local</b> — pedidos salvos só neste aparelho. Configure o backend Google Sheets pra coletar de várias pessoas (veja o README.md).';
      }
    }

    loadOrders();
    startAutoRefresh();
  } else {
    pwdErr.textContent = 'Senha incorreta';
    pwdInput.value = '';
    pwdInput.focus();
  }
}
pwdSubmit.addEventListener('click', tryUnlock);
pwdInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') tryUnlock();
});

// Keep loaded orders in memory for filtering
let __allOrders = [];
let __autoRefreshTimer = null;

function renderOrdersList(orders) {
  const list = $('orders-list');
  if (orders.length === 0) {
    list.innerHTML = `
      <div class="empty">
        <div class="icon">🔍</div>
        <p>Nenhum pedido encontrado com esse termo.</p>
      </div>`;
    return;
  }
  list.innerHTML = orders.map((o, i) => `
    <div class="order">
      <div>
        <div class="name">${escapeHtml(o.nome)}</div>
        <div class="meta">
          <span class="size-tag">${o.tamanho}</span>
          <span>${escapeHtml(o.whatsapp)}</span>
        </div>
        <div class="date">${formatDate(o.timestamp)}</div>
      </div>
      <div class="actions">
        <a href="https://wa.me/55${escapeHtml(o.whatsapp_digits)}" target="_blank" rel="noopener" title="Abrir no WhatsApp">💬</a>
        <button onclick="copyOrder(${i})" title="Copiar dados do pedido">📋</button>
        <button onclick="deleteOrder('${escapeHtml(o._key)}', ${o._shared})" title="Excluir pedido">🗑</button>
      </div>
    </div>
  `).join('');
}

function applySearchFilter() {
  const term = ($('search-input')?.value || '').trim().toLowerCase();
  if (!term) {
    renderOrdersList(__allOrders);
    return;
  }
  const onlyDigits = term.replace(/\D/g, '');
  const filtered = __allOrders.filter(o => {
    const nameMatch = (o.nome || '').toLowerCase().includes(term);
    const phoneMatch = onlyDigits && (o.whatsapp_digits || '').includes(onlyDigits);
    return nameMatch || phoneMatch;
  });
  renderOrdersList(filtered);
}

window.copyOrder = async function(index) {
  const o = __allOrders[index];
  if (!o) return;
  const text = `Pedido Camisa São João Arrastão
Nome: ${o.nome}
Tamanho: ${o.tamanho}
WhatsApp: ${o.whatsapp}
Valor: R$ ${o.valor || PRICE},00
Data: ${formatDate(o.timestamp)}`;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      showToast('Dados copiados!');
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      showToast('Dados copiados!');
    }
  } catch (e) {
    showToast('Erro ao copiar');
  }
};

async function loadOrders() {
  const list = $('orders-list');
  if (__allOrders.length === 0) {
    list.innerHTML = '<div class="loading">Carregando pedidos...</div>';
  }

  try {
    let orders = null;

    // PRIMARY (if configured): fetch from backend (Google Sheets)
    if (hasBackend()) {
      const backendOrders = await backendList();
      if (backendOrders !== null) {
        orders = backendOrders.map(o => ({
          ...o,
          _key: 'backend_' + o.timestamp,
          _shared: undefined,
          _backend: true
        }));
      }
    }

    // FALLBACK: read from $storage via our maintained index
    if (orders === null) {
      const { idx } = await readIndex();
      const entries = [...idx];
      const knownKeys = new Set(entries.map(e => e.key));

      // Recovery: try list() as well, ignore failures
      for (const scope of [true, false]) {
        try {
          const result = await $storage.list(STORAGE_PREFIX, scope);
          const keys = result && result.keys ? result.keys : [];
          for (const k of keys) {
            if (!knownKeys.has(k)) {
              entries.push({ key: k, shared: scope, ts: 0 });
              knownKeys.add(k);
            }
          }
        } catch (e) { /* list() unreliable, ignore */ }
      }

      orders = [];
      const seenTs = new Set();
      for (const entry of entries) {
        const scopesToTry = entry.shared === true ? [true, false]
                          : entry.shared === false ? [false, true]
                          : [true, false];
        for (const s of scopesToTry) {
          try {
            const r = await $storage.get(entry.key, s);
            if (r && r.value) {
              const o = JSON.parse(r.value);
              const dedupeKey = o.timestamp + '|' + o.nome;
              if (seenTs.has(dedupeKey)) break;
              seenTs.add(dedupeKey);
              o._key = entry.key;
              o._shared = s;
              orders.push(o);
              break;
            }
          } catch (e) { /* try next scope */ }
        }
      }
    }

    if (orders.length === 0) {
      __allOrders = [];
      $('order-count').textContent = '0';
      $('stat-total').textContent = '0';
      $('stat-money').textContent = 'R$ 0';
      $('size-stats').innerHTML = '<span style="color:#666">Nenhum pedido ainda</span>';
      list.innerHTML = `
        <div class="empty">
          <div class="icon">📋</div>
          <p>Ainda não há pedidos.<br>Compartilhe o formulário pra começar!</p>
        </div>`;
      return;
    }

    orders.sort((a, b) => b.timestamp - a.timestamp);
    __allOrders = orders;

    $('order-count').textContent = orders.length;
    $('stat-total').textContent = orders.length;
    $('stat-money').textContent = 'R$ ' + (orders.length * PRICE).toLocaleString('pt-BR');

    // Size breakdown
    const sizes = {};
    orders.forEach(o => { sizes[o.tamanho] = (sizes[o.tamanho] || 0) + 1; });
    const sizeOrder = ['P', 'M', 'G', 'GG', 'XGG'];
    $('size-stats').innerHTML = sizeOrder
      .filter(s => sizes[s])
      .map(s => `<span>${s} <b>${sizes[s]}</b></span>`)
      .join('') || '<span style="color:#666">—</span>';

    applySearchFilter();
  } catch (err) {
    console.error(err);
    list.innerHTML = '<div class="empty"><p>Erro ao carregar pedidos.</p></div>';
  }
}

// Wire up search input
document.addEventListener('DOMContentLoaded', () => {
  const si = $('search-input');
  if (si) si.addEventListener('input', applySearchFilter);
});
// Fallback if DOMContentLoaded already fired
setTimeout(() => {
  const si = $('search-input');
  if (si && !si.__wired) {
    si.__wired = true;
    si.addEventListener('input', applySearchFilter);
  }
}, 100);

function startAutoRefresh() {
  stopAutoRefresh();
  __autoRefreshTimer = setInterval(() => {
    if (adminModal.classList.contains('show') && adminBody.style.display !== 'none') {
      loadOrders();
    }
  }, 15000);
}
function stopAutoRefresh() {
  if (__autoRefreshTimer) { clearInterval(__autoRefreshTimer); __autoRefreshTimer = null; }
}

window.deleteOrder = async function(key, shared) {
  if (!confirm('Excluir este pedido? Essa ação não pode ser desfeita.')) return;
  try {
    // Find order in cache to get timestamp (for backend delete)
    const order = __allOrders.find(o => o._key === key);

    // If backend mode, delete via backend
    if (order && order._backend && hasBackend()) {
      const result = await backendDelete(order.timestamp);
      if (result.ok) {
        showToast('Pedido excluído');
        loadOrders();
        return;
      }
      showToast('Erro ao excluir no servidor');
      return;
    }

    // Otherwise, delete from local $storage (try both scopes)
    for (const s of [shared, !shared]) {
      try { await $storage.delete(key, s); } catch (e) {}
    }
    await removeFromIndex(key);
    showToast('Pedido excluído');
    loadOrders();
  } catch (e) {
    showToast('Erro ao excluir');
  }
};

$('btn-refresh').addEventListener('click', () => {
  loadOrders();
  showToast('Atualizado');
});

$('btn-clear').addEventListener('click', async () => {
  if (!confirm('Tem certeza? Isso vai apagar TODOS os pedidos. Não dá pra desfazer.')) return;
  if (!confirm('Última chance! Apagar todos os pedidos mesmo?')) return;

  try {
    // If backend mode, delete each one from the backend
    if (hasBackend()) {
      for (const o of __allOrders) {
        if (o._backend) {
          try { await backendDelete(o.timestamp); } catch (e) {}
        }
      }
    }

    // Always also clear local storage (backup)
    for (const o of __allOrders) {
      for (const s of [true, false]) {
        try { await $storage.delete(o._key, s); } catch (e) {}
      }
    }
    // Reset the index in both scopes
    for (const s of [true, false]) {
      try { await $storage.set(INDEX_KEY, '[]', s); } catch (e) {}
      try { await $storage.delete(INDEX_KEY, s); } catch (e) {}
    }
    showToast('Todos os pedidos foram apagados');
    __allOrders = [];
    loadOrders();
  } catch (e) {
    showToast('Erro ao limpar');
  }
});

$('btn-csv').addEventListener('click', async () => {
  try {
    // Use already-loaded orders from the in-memory cache
    if (__allOrders.length === 0) {
      // Try a fresh load first
      await loadOrders();
    }
    if (__allOrders.length === 0) { showToast('Nenhum pedido para exportar'); return; }

    const orders = [...__allOrders];

    const csvEscape = (v) => {
      const s = String(v ?? '');
      if (/[",\n;]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
      return s;
    };

    const header = ['Nome', 'Tamanho', 'WhatsApp', 'Valor', 'Data'];
    const rows = orders.map(o => [
      csvEscape(o.nome),
      csvEscape(o.tamanho),
      csvEscape(o.whatsapp),
      'R$ ' + (o.valor || PRICE) + ',00',
      formatDate(o.timestamp)
    ].join(';'));

    const csv = '\uFEFF' + header.join(';') + '\n' + rows.join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pedidos_camisas_${new Date().toISOString().slice(0,10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast('CSV baixado');
  } catch (e) {
    showToast('Erro ao gerar CSV');
    console.error(e);
  }
});
