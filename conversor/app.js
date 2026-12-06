'use strict';

/* ================== Configuração ================== */
const RATES_URL = 'https://open.er-api.com/v6/latest/USD';
const REFRESH_AFTER_MS = 12 * 60 * 60 * 1000;   // tenta atualizar se a última checagem tiver > 12h
const OLD_AFTER_MS = 48 * 60 * 60 * 1000;       // cotação com > 48h fica marcada como antiga
const HOME = 'BRL';                              // moeda de casa (onde aparece o custo real)
const LS = 'cambio.v1.';

/* ================== Estado ================== */
const load = (k, d) => { try { const v = localStorage.getItem(LS + k); return v ? JSON.parse(v) : d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(LS + k, JSON.stringify(v)); } catch {} };

const state = {
  favs: load('favs', ['BRL', 'USD', 'EUR']),
  active: load('active', 'USD'),
  expr: load('expr', '100'),
  fresh: false,               // próximo dígito substitui o valor (após tocar numa linha ou "=")
  rates: load('rates', null) || self.FALLBACK_RATES,
  checkedAt: load('checkedAt', 0),
  settings: load('settings', { cost: false, pct: 7.5 }),
  editing: false,
  loading: false,
};
if (!state.favs.includes(state.active)) state.active = state.favs[0];

const persist = () => {
  save('favs', state.favs); save('active', state.active); save('expr', state.expr);
  save('settings', state.settings);
};

/* ================== Nomes, bandeiras e formatação ================== */
const curNames = safeDN('currency');
const regNames = safeDN('region');
function safeDN(type) { try { return new Intl.DisplayNames(['pt-BR'], { type }); } catch { return null; } }
const curName = c => { try { return curNames ? curNames.of(c) : c; } catch { return c; } };
const country = c => { try { return regNames && !c.startsWith('X') ? regNames.of(c.slice(0, 2)) : ''; } catch { return ''; } };

function flagHTML(code) {
  const cc = code.slice(0, 2);
  if (code.startsWith('X') || !/^[A-Z]{2}$/.test(cc)) return `<span class="flag txt">${code}</span>`;
  const f = String.fromCodePoint(...[...cc].map(ch => 0x1F1E6 + ch.charCodeAt(0) - 65));
  return `<span class="flag">${f}</span>`;
}

const nf2 = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function fmt(n) {
  if (!isFinite(n)) return '—';
  if (n !== 0 && Math.abs(n) < 1) {
    return new Intl.NumberFormat('pt-BR', { maximumSignificantDigits: 4 }).format(n);
  }
  return nf2.format(n);
}
// Número sem separador de milhar, para virar texto editável ("1234,5")
function toPlain(n) {
  const r = Math.abs(n) < 1 ? Number(n.toPrecision(4)) : Math.round(n * 100) / 100;
  return String(r).replace('.', ',');
}
// Formata o que está sendo digitado preservando vírgula/decimais pendentes ("1234," -> "1.234,")
function fmtTyped(s) {
  const neg = s.startsWith('-');
  if (neg) s = s.slice(1);
  const [int, dec] = s.split(',');
  const g = (int || '0').replace(/^0+(?=\d)/, '').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return (neg ? '-' : '') + g + (dec !== undefined ? ',' + dec : '');
}
const prettyExpr = s => s.replace(/\*/g, ' × ').replace(/\//g, ' ÷ ').replace(/(?<=[\d)])-/g, ' − ').replace(/\+/g, ' + ');

/* ================== Calculadora ================== */
// Lê número no padrão brasileiro: vírgula = decimal; ponto com grupos de 3 = milhar; senão ponto = decimal
function parseNum(t) {
  if (t.includes(',')) return parseFloat(t.replace(/\./g, '').replace(',', '.'));
  if (/^\d{1,3}(\.\d{3})+$/.test(t)) return parseFloat(t.replace(/\./g, ''));
  return parseFloat(t);
}
function evaluate(src) {
  let s = (src || '').replace(/\s/g, '').replace(/x|×/gi, '*').replace(/÷/g, '/').replace(/−/g, '-');
  // tolera expressão incompleta enquanto digita: tira operadores/parênteses abertos do fim e fecha parênteses
  s = s.replace(/[+\-*/(]+$/, '');
  if (!s) return 0;
  const opens = (s.match(/\(/g) || []).length - (s.match(/\)/g) || []).length;
  if (opens > 0) s += ')'.repeat(opens);
  const toks = s.match(/\d[\d.,]*|[+\-*/()]/g);
  if (!toks || toks.join('') !== s) return NaN;
  let i = 0;
  const peek = () => toks[i], next = () => toks[i++];
  function expr() { let v = term(); while (peek() === '+' || peek() === '-') { v = next() === '+' ? v + term() : v - term(); } return v; }
  function term() { let v = factor(); while (peek() === '*' || peek() === '/') { v = next() === '*' ? v * factor() : v / factor(); } return v; }
  function factor() {
    const t = next();
    if (t === '-') return -factor();
    if (t === '+') return factor();
    if (t === '(') { const v = expr(); if (next() !== ')') throw 0; return v; }
    if (t && /\d/.test(t[0])) { const n = parseNum(t); if (isNaN(n)) throw 0; return n; }
    throw 0;
  }
  try { const v = expr(); return i === toks.length ? v : NaN; } catch { return NaN; }
}
const hasOp = s => /[+*/()]|(?<=.)-/.test(s);

function press(k) {
  let s = state.expr;
  const last = s.slice(-1);
  const isOp = c => '+-*/'.includes(c);
  const curNum = (s.match(/[\d,]*$/) || [''])[0];

  if (state.fresh && (/\d/.test(k) || k === ',' || k === '(')) s = '';
  state.fresh = false;

  switch (k) {
    case 'C': s = ''; break;
    case 'back': s = s.slice(0, -1); break;
    case '=': {
      const v = evaluate(s);
      if (isFinite(v)) { s = toPlain(v); state.fresh = true; }
      break;
    }
    case ',':
      if (!curNum.includes(',')) s += curNum === '' ? '0,' : ',';
      break;
    case '(':
      s += (/[\d)]/.test(last) ? '*(' : '(');
      break;
    case ')': {
      const open = (s.match(/\(/g) || []).length - (s.match(/\)/g) || []).length;
      if (open > 0 && /[\d)]/.test(last)) s += ')';
      break;
    }
    case '+': case '-': case '*': case '/':
      if (s === '' || last === '(') { if (k === '-') s += '-'; }
      else if (isOp(last)) { s = s.slice(0, -1) + k; }
      else s += k;
      break;
    default: // dígito
      if (s === '0') s = '';
      if (curNum.replace(',', '').length >= 12) break;
      if (/,\d{4,}$/.test(curNum)) break;
      s += k;
  }
  state.expr = s;
  persist();
  render();
}

/* ================== Conversão ================== */
function convert(amount, from, to) {
  const r = state.rates.rates;
  if (!r[from] || !r[to]) return NaN;
  return amount / r[from] * r[to];
}

/* ================== Interface ================== */
const $ = id => document.getElementById(id);
const listEl = $('list');

function render() {
  const amount = evaluate(state.expr);
  const pct = Number(state.settings.pct) || 0;
  listEl.classList.toggle('editing', state.editing);
  document.body.classList.toggle('editing-mode', state.editing);
  $('editBtn').classList.toggle('on', state.editing);

  listEl.innerHTML = state.favs.map((c, idx) => {
    const active = c === state.active;
    let amountTxt, exprTxt = '', realTxt = '';
    if (active) {
      const typed = state.expr === '' ? '0' : state.expr;
      if (hasOp(typed)) { amountTxt = fmt(amount); exprTxt = prettyExpr(typed); }
      else { amountTxt = state.fresh ? fmt(amount) : fmtTyped(typed); }
      if (!state.fresh && !state.editing) amountTxt += '<span class="caret"></span>';
    } else {
      amountTxt = fmt(convert(amount, state.active, c));
    }
    if (state.settings.cost && c === HOME && state.active !== HOME) {
      const v = convert(amount, state.active, c);
      if (isFinite(v)) realTxt = `<div class="real">No cartão (+${String(pct).replace('.', ',')}%): R$ ${fmt(v * (1 + pct / 100))}</div>`;
    }
    return `<li class="row${active ? ' active' : ''}" data-code="${c}">
      ${flagHTML(c)}
      <div class="who"><div class="code">${c}</div><div class="name">${curName(c)}</div></div>
      <div class="val"><div class="amount">${amountTxt}</div>${exprTxt ? `<div class="expr">${exprTxt}</div>` : ''}${realTxt}</div>
      <div class="edit-tools">
        <button class="tool" data-act="up" ${idx === 0 ? 'disabled' : ''} aria-label="Subir">↑</button>
        <button class="tool" data-act="down" ${idx === state.favs.length - 1 ? 'disabled' : ''} aria-label="Descer">↓</button>
        <button class="tool del" data-act="del" aria-label="Remover">✕</button>
      </div>
    </li>`;
  }).join('');
  renderRatesInfo();
}

function renderRatesInfo() {
  const dot = $('ratesDot'), txt = $('ratesText');
  if (state.loading) { dot.className = 'dot loading'; txt.textContent = 'Atualizando cotações…'; return; }
  const t = new Date(state.rates.time);
  const when = t.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const old = Date.now() - state.rates.time > OLD_AFTER_MS;
  dot.className = 'dot ' + (old ? 'old' : 'fresh');
  txt.textContent = `Cotações de ${when}${old ? ' · antigas' : ''}`;
}

function toast(msg) {
  const el = $('toast');
  el.textContent = msg; el.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (el.hidden = true), 2600);
}

listEl.addEventListener('click', e => {
  const row = e.target.closest('.row'); if (!row) return;
  const code = row.dataset.code;
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (state.editing) {
    const i = state.favs.indexOf(code);
    if (act === 'up' && i > 0) [state.favs[i - 1], state.favs[i]] = [state.favs[i], state.favs[i - 1]];
    if (act === 'down' && i < state.favs.length - 1) [state.favs[i + 1], state.favs[i]] = [state.favs[i], state.favs[i + 1]];
    if (act === 'del') {
      if (state.favs.length <= 2) { toast('Mantenha pelo menos 2 moedas'); return; }
      if (code === state.active) {
        const v = evaluate(state.expr);
        const nextCode = state.favs[i === 0 ? 1 : 0];
        state.expr = toPlain(convert(v, code, nextCode) || 0); state.active = nextCode; state.fresh = true;
      }
      state.favs.splice(i, 1);
    }
    persist(); render(); return;
  }
  if (code === state.active) return;
  const v = convert(evaluate(state.expr), state.active, code);
  state.active = code;
  state.expr = isFinite(v) ? toPlain(v) : '0';
  state.fresh = true;
  persist(); render();
});

$('keypad').addEventListener('click', e => {
  const k = e.target.closest('[data-k]')?.dataset.k;
  if (k) { press(k); if (navigator.vibrate) navigator.vibrate(8); }
});

document.addEventListener('keydown', e => {
  if (e.target.matches('input')) return;
  if (!$('addSheet').hidden || !$('settingsSheet').hidden) { if (e.key === 'Escape') closeSheets(); return; }
  const map = { Enter: '=', '=': '=', Backspace: 'back', Escape: 'C', Delete: 'C', '.': ',', ',': ',', x: '*', X: '*' };
  const k = map[e.key] || ('0123456789+-*/()'.includes(e.key) && e.key.length === 1 ? e.key : null);
  if (k) { e.preventDefault(); press(k); }
});

$('editBtn').addEventListener('click', () => { state.editing = !state.editing; render(); });

/* ---- Adicionar moeda ---- */
function renderAll(q = '') {
  const norm = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const nq = norm(q.trim());
  const codes = Object.keys(state.rates.rates).sort((a, b) => curName(a).localeCompare(curName(b), 'pt-BR'));
  $('allList').innerHTML = codes
    .filter(c => !nq || norm(`${c} ${curName(c)} ${country(c)}`).includes(nq))
    .map(c => {
      const added = state.favs.includes(c);
      const ctry = country(c);
      return `<li data-code="${c}" class="${added ? 'added' : ''}">${flagHTML(c)}
        <div class="who"><div class="code">${c}</div><div class="name">${curName(c)}${ctry && ctry !== curName(c) ? ' · ' + ctry : ''}</div></div>
        <span class="mark">${added ? '✓' : '+'}</span></li>`;
    }).join('') || '<li class="muted">Nenhuma moeda encontrada</li>';
}
$('addBtn').addEventListener('click', () => {
  $('search').value = ''; renderAll(); $('addSheet').hidden = false;
  setTimeout(() => $('search').focus(), 50);
});
$('search').addEventListener('input', e => renderAll(e.target.value));
$('allList').addEventListener('click', e => {
  const li = e.target.closest('li[data-code]'); if (!li) return;
  const c = li.dataset.code;
  if (state.favs.includes(c)) { toast(`${c} já está na lista`); return; }
  state.favs.push(c); persist(); render(); closeSheets(); toast(`${c} adicionada`);
});

/* ---- Ajustes ---- */
$('settingsBtn').addEventListener('click', () => {
  $('costToggle').checked = state.settings.cost;
  $('costPct').value = String(state.settings.pct).replace('.', ',');
  $('settingsInfo').textContent = `${Object.keys(state.rates.rates).length} moedas disponíveis · ` + $('ratesText').textContent;
  $('settingsSheet').hidden = false;
});
$('costToggle').addEventListener('change', e => { state.settings.cost = e.target.checked; persist(); render(); });
$('costPct').addEventListener('input', e => {
  const v = parseFloat(e.target.value.replace(',', '.'));
  if (isFinite(v) && v >= 0 && v < 100) { state.settings.pct = v; persist(); render(); }
});
$('refreshBtn').addEventListener('click', () => refreshRates(true));
$('ratesInfo').addEventListener('click', () => refreshRates(true));

function closeSheets() { $('addSheet').hidden = true; $('settingsSheet').hidden = true; }
document.querySelectorAll('.sheet').forEach(s => s.addEventListener('click', e => {
  if (e.target === s || e.target.closest('[data-close]')) closeSheets();
}));

/* ================== Cotações ================== */
async function refreshRates(manual = false) {
  if (state.loading) return;
  if (!navigator.onLine) { if (manual) toast('Sem internet — usando as últimas cotações salvas'); return; }
  state.loading = true; renderRatesInfo();
  try {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 10000);
    const res = await fetch(RATES_URL, { cache: 'no-store', signal: ctrl.signal });
    clearTimeout(to);
    const d = await res.json();
    if (d.result !== 'success' || !d.rates) throw new Error('resposta inválida');
    state.rates = { base: d.base_code, time: d.time_last_update_unix * 1000, rates: d.rates };
    state.checkedAt = Date.now();
    save('rates', state.rates); save('checkedAt', state.checkedAt);
    if (manual) toast('Cotações atualizadas');
  } catch {
    if (manual) toast('Não consegui atualizar — usando as últimas cotações salvas');
  } finally {
    state.loading = false; render();
  }
}
const maybeRefresh = () => { if (Date.now() - state.checkedAt > REFRESH_AFTER_MS) refreshRates(false); };
document.addEventListener('visibilitychange', () => { if (!document.hidden) maybeRefresh(); });
window.addEventListener('online', maybeRefresh);

/* ================== Início ================== */
render();
maybeRefresh();
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
