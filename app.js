/* Cuaderno del Puesto — ventas, compras, gastos y fiados de un puesto de pollo y res.
   Todo se guarda en el celular (IndexedDB) y, si se configura, se sincroniza con Google Sheets. */
'use strict';

const VERSION = '2.4.0';

/* ================= Utilidades ================= */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const r2 = n => Math.round((+n || 0) * 100) / 100;
const r3 = n => Math.round((+n || 0) * 1000) / 1000;
const num = v => { if (v == null || v === '') return 0; const n = parseFloat(String(v).replace(',', '.')); return isFinite(n) ? n : 0; };
const soles = n => 'S/ ' + r2(n).toLocaleString('es-PE', {minimumFractionDigits: 2, maximumFractionDigits: 2});
const solesCorto = n => 'S/ ' + Math.round(n).toLocaleString('es-PE');
const fmtCant = n => (+n).toLocaleString('es-PE', {maximumFractionDigits: 3});
const fmtIn = n => (n === '' || n == null || !isFinite(+n) || +n === 0) ? '' : String(r3(n));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const norm = s => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const z2 = n => String(n).padStart(2, '0');
const isoDate = d => d.getFullYear() + '-' + z2(d.getMonth() + 1) + '-' + z2(d.getDate());
const hoyISO = () => isoDate(new Date());
const parseISO = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parseISO(s); d.setDate(d.getDate() + n); return isoDate(d); };
const diasEntre = (a, b) => Math.round((parseISO(b) - parseISO(a)) / 86400000);
const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'setiembre', 'octubre', 'noviembre', 'diciembre'];
const fechaLarga = s => { const d = parseISO(s); return `${DIAS[d.getDay()]} ${d.getDate()} de ${MESES[d.getMonth()]}`; };
const fechaCorta = s => { const d = parseISO(s); return `${d.getDate()} ${MESES[d.getMonth()].slice(0, 3)}`; };
const inicial = s => (norm(s).replace(/^(sra|sr|srta|don|dona|tia|tio|casera|casero|vecina|vecino) /, '')[0] || '?').toUpperCase();

function toast(msg, ms = 2200) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('on'), ms);
}

/* ================= Base de datos local ================= */
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const q = indexedDB.open('cuaderno-puesto', 1);
      q.onupgradeneeded = () => { const db = q.result; db.createObjectStore('rec', {keyPath: 'id'}); db.createObjectStore('kv'); };
      q.onsuccess = () => { this.db = q.result; res(); };
      q.onerror = () => rej(q.error);
    });
  },
  tx(store, mode, fn) {
    return new Promise((res, rej) => {
      const t = this.db.transaction(store, mode); const req = fn(t.objectStore(store));
      t.oncomplete = () => res(req && 'result' in req ? req.result : undefined);
      t.onerror = () => rej(t.error);
    });
  },
  all() { return this.tx('rec', 'readonly', s => s.getAll()); },
  putMany(arr) { return arr.length ? this.tx('rec', 'readwrite', s => { arr.forEach(r => s.put(r)); }) : Promise.resolve(); },
  get(k) { return this.tx('kv', 'readonly', s => s.get(k)); },
  set(k, v) { return this.tx('kv', 'readwrite', s => s.put(v, k)); },
};

/* ================= Estado ================= */
const S = {
  cerrados: {}, itemsAbiertos: new Set(),
  recs: new Map(),
  cfg: {autor: '', syncUrl: '', syncKey: '', lastSts: 0, lastSyncAt: 0},
  view: 'inicio', dia: hoyISO(), cuentasTab: 'cobrar', periodo: 'semana', rango: null, compTab: 'semanas', compMet: 'cobros', avance: 'semana',
  syncEstado: 'idle', syncError: '', instalable: null,
};
const guardarCfg = () => DB.set('cfg', S.cfg);

const TIPOS = {
  venta:  {label: 'Fiado', ent: true, rol: 'cliente'},      // solo fiado (pago: 'credito')
  compra: {label: 'Compra', ent: false, rol: 'proveedor'},  // a crédito o al contado
  cobro:  {label: 'Cobro', ent: true, rol: 'cliente'},
  pago:   {label: 'Pago a proveedor', ent: false, rol: 'proveedor'},
};
/* La app solo lleva las cuentas de clientes y proveedores. Los registros antiguos de caja, gastos, ahorros
   y ventas al contado se quedan guardados pero no se muestran ni se cuentan. */

const DEFAULT_PRODUCTOS = [
  {id: 'pollo-entero', nombre: 'Pollo entero', cat: 'Pollo', unidad: 'kg', alias: 'pollo, pollito'},
  {id: 'pechuga', nombre: 'Pechuga', cat: 'Pollo', unidad: 'kg', alias: 'filete de pollo'},
  {id: 'pierna', nombre: 'Pierna', cat: 'Pollo', unidad: 'kg', alias: 'muslo, encuentro pierna'},
  {id: 'ala', nombre: 'Ala', cat: 'Pollo', unidad: 'kg', alias: 'alita, alitas'},
  {id: 'encuentro', nombre: 'Encuentro', cat: 'Pollo', unidad: 'kg', alias: ''},
  {id: 'menudencia', nombre: 'Menudencia', cat: 'Pollo', unidad: 'kg', alias: 'molleja, mollejas, higado, higaditos, corazones'},
  {id: 'patitas', nombre: 'Patitas', cat: 'Pollo', unidad: 'kg', alias: 'pata, patas'},
  {id: 'bistec', nombre: 'Bistec', cat: 'Res', unidad: 'kg', alias: 'bisteck, bistek, filete de res'},
  {id: 'molida', nombre: 'Carne molida', cat: 'Res', unidad: 'kg', alias: 'molida, picada'},
  {id: 'asado', nombre: 'Asado', cat: 'Res', unidad: 'kg', alias: 'asado de tira'},
  {id: 'lomo', nombre: 'Lomo', cat: 'Res', unidad: 'kg', alias: 'lomo fino'},
  {id: 'guiso', nombre: 'Carne para guiso', cat: 'Res', unidad: 'kg', alias: 'guiso, estofado, pulpa'},
  {id: 'sancochado', nombre: 'Sancochado', cat: 'Res', unidad: 'kg', alias: 'falda'},
  {id: 'costilla', nombre: 'Costilla', cat: 'Res', unidad: 'kg', alias: 'costillar'},
  {id: 'hueso', nombre: 'Hueso', cat: 'Res', unidad: 'kg', alias: 'huesos, hueso de res, caracú'},
  {id: 'mondongo', nombre: 'Mondongo', cat: 'Res', unidad: 'kg', alias: 'panza, librillo'},
];
const CATS = ['Pollo', 'Res', 'Otro'];

/* ================= Datos y cálculos ================= */
const activos = () => [...S.recs.values()].filter(r => !r.del && TIPOS[r.tipo] && !(r.tipo === 'venta' && r.pago !== 'credito'));
const totalRec = r => r.items ? r2(r.items.reduce((a, i) => a + num(i.total), 0)) : r2(num(r.monto));
const ordenDesc = (a, b) => b.fecha.localeCompare(a.fecha) || (b.creado || 0) - (a.creado || 0);
const pendientes = () => [...S.recs.values()].filter(r => r.pend).length;

function catalogo() {
  const c = S.recs.get('catalogo');
  return (c && !c.del && Array.isArray(c.productos)) ? c.productos : DEFAULT_PRODUCTOS;
}
const productoPorId = id => catalogo().find(p => p.id === id);

function etiquetaRec(r) {
  if (r.tipo === 'venta') return ['Fiado', 'fiado'];
  if (r.tipo === 'compra') return r.pago === 'credito' ? ['Compra a crédito', 'credito'] : ['Compra al contado', 'compra'];
  return [TIPOS[r.tipo].label, r.tipo];
}

/* Deuda anterior: lo que ya se debía (o ya te debían) antes de usar la app. Solo cuenta para el saldo:
   no es fiado ni compra del día y no entra en los reportes. */
const esDeudaAnt = r => r.origen === 'saldo-inicial';
function resumen(a, b) {
  const o = {fiado: 0, cobros: 0, compras: 0, comprasContado: 0, comprasCredito: 0, pagos: 0};
  for (const r of activos()) {
    if (r.fecha < a || r.fecha > b || esDeudaAnt(r)) continue;
    const t = totalRec(r);
    if (r.tipo === 'venta') o.fiado += t;
    else if (r.tipo === 'cobro') o.cobros += t;
    else if (r.tipo === 'compra') { o.compras += t; if (r.pago === 'credito') o.comprasCredito += t; else o.comprasContado += t; }
    else if (r.tipo === 'pago') o.pagos += t;
  }
  for (const k in o) o[k] = r2(o[k]);
  return o;
}
const totalMeDeben = () => r2(cuentas('cobrar').reduce((a, c) => a + Math.max(0, c.saldo), 0));
const totalDebo = () => r2(cuentas('pagar').reduce((a, c) => a + Math.max(0, c.saldo), 0));

/* Cuentas por cobrar (clientes) o por pagar (proveedores). Los pagos se aplican a la deuda más antigua primero. */
function cuentas(clase) {
  const [tc, tp] = clase === 'cobrar' ? ['venta', 'cobro'] : ['compra', 'pago'];
  const m = new Map();
  for (const r of activos()) {
    const esCargo = r.tipo === tc && r.pago === 'credito', esAbono = r.tipo === tp;
    if (!esCargo && !esAbono) continue;
    const k = norm(r.persona); if (!k) continue;
    if (!m.has(k)) m.set(k, {k, nombre: r.persona, cargos: [], abonos: [], deuda: 0, abonado: 0, act: 0});
    const c = m.get(k);
    if (r.act > c.act) { c.act = r.act; c.nombre = r.persona; }
    if (esCargo) { c.cargos.push(r); c.deuda += totalRec(r); } else { c.abonos.push(r); c.abonado += totalRec(r); }
  }
  const out = [];
  for (const c of m.values()) {
    c.saldo = r2(c.deuda - c.abonado);
    c.cargos.sort((a, b) => a.fecha.localeCompare(b.fecha) || (a.creado || 0) - (b.creado || 0));
    let resto = c.abonado; c.pendientes = [];
    for (const r of c.cargos) {
      const t = totalRec(r);
      if (resto >= t - 0.005) resto -= t; else { c.pendientes.push({r, resta: r2(t - resto)}); resto = 0; }
    }
    c.desde = c.pendientes.length ? c.pendientes[0].r.fecha : null;
    out.push(c);
  }
  return out.sort((a, b) => b.saldo - a.saldo);
}
const saldoDe = (clase, nombre) => { const c = cuentas(clase).find(x => x.k === norm(nombre)); return c ? c.saldo : 0; };

function personas(rol) {
  const tipos = rol === 'cliente' ? ['venta', 'cobro'] : ['compra', 'pago'];
  const m = new Map();
  for (const r of activos()) if (tipos.includes(r.tipo) && r.persona) {
    const k = norm(r.persona), p = m.get(k);
    if (!p || r.act > p.act) m.set(k, {nombre: r.persona, act: r.act});
  }
  for (const p of directorio()) if (p.rol === rol && !m.has(norm(p.nombre))) m.set(norm(p.nombre), {nombre: p.nombre, act: 0});
  return [...m.values()].sort((a, b) => b.act - a.act).map(x => x.nombre);
}
/* Clientes y proveedores agregados a mano (aunque todavía no tengan movimientos). Registro 'personas'. */
function directorio() { const r = S.recs.get('personas'); return r && !r.del && Array.isArray(r.lista) ? r.lista : []; }
const enDirectorio = (rol, k) => directorio().find(p => p.rol === rol && norm(p.nombre) === k);
const urlWhatsApp = (tel, txt) => { let n = String(tel || '').replace(/\D/g, ''); if (n.length === 9) n = '51' + n;
  return `https://wa.me/${n}?text=${encodeURIComponent(txt)}`; };

function ultimoPrecio(tipo, pid) {
  let best = null;
  for (const r of S.recs.values()) {
    if (r.del || r.tipo !== tipo || !r.items) continue;
    for (const it of r.items) if (it.pid === pid && num(it.precio) > 0 &&
      (!best || r.fecha > best.f || (r.fecha === best.f && r.act > best.a))) best = {f: r.fecha, a: r.act, p: num(it.precio)};
  }
  return best ? best.p : '';
}

async function saveRec(r) {
  r.act = Date.now(); r.pend = 1;
  if (!r.creado) r.creado = r.act;
  if (!r.autor) r.autor = S.cfg.autor || '';
  S.recs.set(r.id, r);
  render();
  await DB.putMany([r]);
  programarSync();
}

/* ================= Vistas ================= */
function render() {
  const v = $('#vista');
  const html = {inicio: vInicio, movs: vMovs, cuentas: vCuentas, reportes: vReportes, ajustes: vAjustes}[S.view]();
  v.innerHTML = html;
  $$('#nav button').forEach(b => b.classList.toggle('on', b.dataset.v === S.view));
}

function badgeSync() {
  if (!S.cfg.syncUrl) return `<button class="sync" data-act="nav" data-v="ajustes"><span class="dot"></span>Solo este celular</button>`;
  const p = pendientes(); let e = S.syncEstado, t;
  if (e === 'syncing') t = 'Sincronizando…';
  else if (e === 'error') t = 'Error al sincronizar';
  else if (!navigator.onLine) { e = 'pend'; t = 'Sin internet' + (p ? ` · ${p} por subir` : ''); }
  else if (p) { e = 'pend'; t = `${p} por subir`; }
  else t = 'Sincronizado';
  return `<button class="sync ${e}" data-act="sync-ahora"><span class="dot"></span>${t}</button>`;
}
function pintarSync() { $$('#vista .sync').forEach(el => { el.outerHTML = badgeSync(); }); }
const cabecera = (sub, titulo) => `<header class="top"><div><small>${esc(sub)}</small><h1>${esc(titulo)}</h1></div>${badgeSync()}</header>`;

/* Una línea por producto: cantidad, producto e importe (los clientes suelen llevar varios a la vez). */
/* Botón desplegable «▸ 2 productos» que muestra u oculta el detalle (cerrado por defecto). */
const verItems = r => r.items && r.items.length && !esDeudaAnt(r)
  ? `<small class="ver-items" data-act="items-toggle" data-id="${esc(r.id)}"><i>▸</i> ${r.items.length} ${r.items.length === 1 ? 'producto' : 'productos'}</small>` : '';
const claseItems = (r, items) => items ? ` con-items${S.itemsAbiertos.has(r.id) ? ' abierto' : ''}` : '';
const htmlItems = r => r.items && r.items.length && !esDeudaAnt(r) ? `<ul class="rec-items">${r.items.map(i =>
  `<li><span>${num(i.cant) ? fmtCant(i.cant) + ' ' + esc(i.u || 'kg') + ' ' : ''}${esc(i.p || 'Producto')}</span><b>${soles(num(i.total))}</b></li>`).join('')}</ul>` : '';
function filaRec(r) {
  const [etq, cls] = etiquetaRec(r);
  const titulo = r.persona || etq;
  const items = htmlItems(r);
  const det = r.nota || '';
  const ent = r.tipo === 'cobro';
  return `<button class="rec${claseItems(r, items)}" data-act="editar" data-id="${esc(r.id)}">
    <span class="tag ${cls}">${etq}</span>
    <span class="rec-main"><b>${esc(titulo)}</b>${verItems(r)}${det ? `<small>${esc(det)}</small>` : ''}</span>
    <span class="monto ${ent ? 'ent' : 'sal'}">${soles(totalRec(r))}</span>${items}</button>`;
}
const listaRecs = (recs, vacio) => recs.length ? `<div class="lista">${recs.map(filaRec).join('')}</div>` : `<div class="vacio">${vacio}</div>`;

/* Tarjeta con la diferencia del día (lo que entró a la cuenta menos lo que salió). Si sale negativa, la deuda bajó. */
function kpiDif(titulo, valor, frase, sub, cls) {
  const baja = valor < -0.004;
  return `<div class="kpi ${baja ? 'baja' : cls}"><span>${titulo}</span><b>${baja ? '− ' : ''}${soles(Math.abs(valor))}</b>
    <small class="frase">${frase}: ${baja ? 'bajó' : valor > 0.004 ? 'aumentó' : 'sin cambio'}</small><small>${sub}</small></div>`;
}
function kpi(titulo, valor, sub, cls = '', act = '') {
  const extra = !act ? '' : act.startsWith('cuentas-') ? ` role="button" tabindex="0" data-act="ir-cuentas" data-v="${act.slice(8)}"`
    : ` role="button" tabindex="0" data-act="nav" data-v="${act}"`;
  return `<div class="kpi ${cls}"${extra}><span>${titulo}</span><b>${soles(valor)}</b>${sub ? `<small>${sub}</small>` : ''}</div>`;
}

const ACCIONES = [
  ['fiado', 'Fiado', 'se lleva y debe', '📒'], ['cobro', 'Cobrar', 'me pagó', '💰'],
  ['compra', 'Compra', 'a proveedor', '🚚'], ['pago', 'Pagar', 'a proveedor', '🤝'],
];

function vInicio() {
  const h = hoyISO();
  const cc = cuentas('cobrar'), cp = cuentas('pagar');
  const deben = cc.filter(c => c.saldo > 0.004), debo = cp.filter(c => c.saldo > 0.004);
  const tm = totalMeDeben(), td = totalDebo();
  const tarjeta = (clase, ic, tit, total, n, quien) => `<button class="saldo-card ${clase}" data-act="ir-cuentas" data-v="${clase}">
      <span class="sc-cab"><span class="sc-ic">${ic}</span>${tit}</span><b class="num">${soles(total)}</b>
      <small>${n ? `${n} ${quien}${n === 1 ? '' : (quien.endsWith('r') ? 'es' : 's')}` : 'Nadie'} · <u>Ver</u> ›</small></button>`;
  // Fila de ranking: puesto, nombre, detalle y monto. Al tocarla se abre la cuenta.
  const fila = (c, clase, i, detalle, monto, color) => `<button class="top-fila" data-act="cuenta" data-clase="${clase}" data-k="${esc(c.k)}">
      <em class="top-n ${clase}">${i + 1}</em><span class="rf-main"><b>${esc(c.nombre)}</b><small>${detalle}</small></span>
      <b class="num" style="color:${color}">${monto}</b></button>`;
  const indicador = (ic, tit, cuerpo, ver) => `<div class="card ind"><div class="ind-cab"><h3>${ic} ${tit}</h3>${ver || ''}</div>${cuerpo}</div>`;
  const verTodos = clase => `<button class="ind-ver" data-act="ir-cuentas" data-v="${clase}">Ver todos ›</button>`;
  const desdeTxt = (c, quien) => c.desde ? `${quien} desde ${fechaCorta(c.desde)} · ${haceDias(diasEntre(c.desde, h))}` : '';
  const vacio = t => `<p class="ind-vacio">${t}</p>`;

  // 2. Clientes que más deben
  const topCli = [...deben].sort((a, b) => b.saldo - a.saldo).slice(0, 2);
  const cli = indicador('👥', 'Clientes que más deben', topCli.length
    ? topCli.map((c, i) => fila(c, 'cobrar', i, desdeTxt(c, 'Debe'), soles(c.saldo), 'var(--fiado)')).join('') : vacio('Nadie te debe. 🎉'), deben.length > 2 ? verTodos('cobrar') : '');
  // 3. Proveedores a los que más debo
  const topProv = [...debo].sort((a, b) => b.saldo - a.saldo).slice(0, 2);
  const prov = indicador('🚚', 'Proveedores que más debo', topProv.length
    ? topProv.map((c, i) => fila(c, 'pagar', i, desdeTxt(c, 'Le debes'), soles(c.saldo), 'var(--compra)')).join('') : vacio('No le debes a ningún proveedor.'), debo.length > 2 ? verTodos('pagar') : '');
  // 4. Deudas más antiguas de clientes (los que hace más tiempo no terminan de pagar)
  const viejos = deben.filter(c => c.desde).sort((a, b) => a.desde.localeCompare(b.desde)).slice(0, 2);
  const antig = indicador('⏳', 'Deudas más antiguas', viejos.length
    ? viejos.map((c, i) => { const d = diasEntre(c.desde, h);
        return fila(c, 'cobrar', i, `Debe ${soles(c.saldo)} desde ${fechaCorta(c.desde)}`, d === 0 ? 'Hoy' : `${d} ${d === 1 ? 'día' : 'días'}`, d > 15 ? 'var(--neg)' : 'var(--txt)'); }).join('')
    : vacio('Ningún cliente tiene deuda pendiente.'));

  return `${cabecera('Hoy', fechaLarga(h))}
  ${S.instalable ? '<button class="banner" data-act="instalar">📲 Instalar la app en este celular</button>' : ''}
  <section class="saldos">
    ${tarjeta('cobrar', '👥', 'Me deben', tm, deben.length, 'cliente')}
    ${tarjeta('pagar', '🚚', 'Debo', td, debo.length, 'proveedor')}
  </section>
  ${cli}${prov}${antig}`;
}

/* Orden de los movimientos del día: primero proveedores, luego clientes y al final los gastos (igual en Inicio y Cuaderno). */
const GRUPOS_MOVS = [['👥 Clientes', r => r.tipo === 'venta' || r.tipo === 'cobro'], ['🚚 Proveedores', r => r.tipo === 'compra' || r.tipo === 'pago']];
/* Lista desplegable: se abre o cierra tocando el título; la app recuerda cómo la dejaste. */
const desplegable = (k, titulo, n, cuerpo, cls = '', abierta = true, extra = '') => {
  const open = k in S.cerrados ? !S.cerrados[k] : abierta;
  return `<details class="desp ${cls}" data-k="${k}" ${open ? 'open' : ''}><summary><span class="desp-tit">${titulo}</span>${extra}<span class="desp-n">${n}</span><span class="desp-flecha">▾</span></summary>${cuerpo}</details>`;
};
document.addEventListener('toggle', e => { const el = e.target; if (el.matches && el.matches('details.desp[data-k]')) S.cerrados[el.dataset.k] = !el.open; }, true);

/* Movimientos del día como lista desplegable (Proveedores, Clientes, Gastos con su total). Igual en Inicio y en Cuaderno. */
/* Orden dentro de cada grupo: por nombre del cliente o proveedor (A→Z); los registros sin nombre al final. Gastos por concepto. */
function porPersona(a, b) {
  const clave = r => norm(r.persona || '').replace(/^(sra|sr|srta|don|dona|senora|senor|senorita)\.?\s+/, '');
  const na = clave(a), nb = clave(b);
  if (!na !== !nb) return na ? -1 : 1;
  return na.localeCompare(nb, 'es') || (b.creado || 0) - (a.creado || 0);
}
/* Signo del movimiento en la lista del día: lo que cobras y lo que fían (+), lo que compras y pagas (−). */
const signoMov = r => (r.tipo === 'venta' || r.tipo === 'cobro') ? totalRec(r) : -totalRec(r);
const htmlNeto = (v, cls = 'desp-tot') => `<b class="${cls} ${v > 0.004 ? 'pos' : v < -0.004 ? 'neg' : ''}">${v > 0.004 ? '+ ' : v < -0.004 ? '− ' : ''}${soles(Math.abs(v))}</b>`;
function htmlMovsDia(recs) {
  recs = recs.filter(r => !esDeudaAnt(r));
  const neto = r2(recs.reduce((a, r) => a + signoMov(r), 0));
  return desplegable('cuaderno-movs', 'Movimientos del día', recs.length, recs.length
    ? GRUPOS_MOVS.map(([tit, f], i) => { const rs = recs.filter(f).sort(porPersona); if (!rs.length) return '';
        const tot = r2(rs.reduce((a, r) => a + signoMov(r), 0));
        return desplegable('cuaderno-g' + i, tit, rs.length, listaRecs(rs, ''), 'sub', false, htmlNeto(tot)); }).join('')
    : '<div class="vacio">No hay registros este día.</div>', 'principal', true, recs.length ? htmlNeto(neto) : '');
}

function vMovs() {
  const d = S.dia, h = hoyISO();
  const recs = activos().filter(r => r.fecha === d).sort(ordenDesc), o = resumen(d, d);
  return `${cabecera('Cuaderno', d === h ? 'Hoy' : d === addDays(h, -1) ? 'Ayer' : fechaLarga(d))}
  <div class="dia-nav">
    <button class="btn-ic" data-act="dia" data-n="-1" aria-label="Día anterior">‹</button>
    <input type="date" id="dia-input" value="${d}" max="${h}">
    <button class="btn-ic" data-act="dia" data-n="1" aria-label="Día siguiente" ${d >= h ? 'disabled' : ''}>›</button>
  </div>
  <section class="kpis">
    ${kpiDif('Clientes', r2(o.fiado - o.cobros), 'Me deben', `Fiado ${soles(o.fiado)}<br>Cobrado ${soles(o.cobros)}`, 'fiado')}
    ${kpiDif('Proveedores', r2(o.comprasCredito - o.pagos), 'Debo', `Compré a crédito ${soles(o.comprasCredito)}<br>Pagué ${soles(o.pagos)}${o.comprasContado > 0.004 ? `<br>Al contado ${soles(o.comprasContado)} (ya pagado)` : ''}`, 'debo')}
  </section>
  ${htmlMovsDia(recs)}`;
}

const haceDias = n => n === 0 ? 'hoy' : n === 1 ? 'hace 1 día' : `hace ${n} días`;
/* Proveedor: todo lo comprado (a crédito y al contado) y todo lo pagado (pagos y compras al contado). Lo que debes es la diferencia. */
function compradoPagado(c) {
  const contado = r2(activos().filter(r => r.tipo === 'compra' && r.pago !== 'credito' && norm(r.persona) === c.k).reduce((a, r) => a + totalRec(r), 0));
  return {comprado: r2((c.deuda || 0) + contado), pagado: r2((c.abonado || 0) + contado)};
}
function filaCuenta(c, clase) {
  const cobrar = clase === 'cobrar', dias = c.desde ? diasEntre(c.desde, hoyISO()) : 0;
  const sub = c.saldo < 0 ? 'Tiene saldo a favor' : c.desde ? `${cobrar ? 'Debe' : 'Le debes'} desde ${fechaCorta(c.desde)} · ${haceDias(dias)}` : '';
  return `<button class="persona" data-act="cuenta" data-clase="${clase}" data-k="${esc(c.k)}">
    <span class="avatar">${esc(inicial(c.nombre))}</span>
    <span style="flex:1;min-width:0"><b>${esc(c.nombre)}</b><small class="${dias > 15 ? 'viejo' : ''}">${sub}</small></span>
    <b class="monto num" style="color:${c.saldo < 0.005 ? 'var(--pos)' : cobrar ? 'var(--fiado)' : 'var(--compra)'}">${Math.abs(c.saldo) < 0.005 ? 'Al día' : soles(Math.abs(c.saldo))}</b></button>`;
}
/* Clientes que no deben: los que pagaron todo, compraron al contado con nombre o se agregaron a mano. */
function otrosClientes() {
  const m = new Map(), cs = cuentas('cobrar');
  for (const c of cs) if (c.saldo <= 0.004) m.set(c.k, c);
  for (const n of personas('cliente')) { const k = norm(n); if (!m.has(k) && !cs.some(c => c.k === k)) m.set(k, {k, nombre: n, saldo: 0, desde: null}); }
  return [...m.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
}
/* Todos los proveedores a los que se compró: compras del mes, última compra y cuánto se les debe. */
function proveedoresResumen() {
  const mes = hoyISO().slice(0, 7), m = new Map();
  for (const r of activos()) {
    if ((r.tipo !== 'compra' && r.tipo !== 'pago') || !r.persona) continue;
    const k = norm(r.persona);
    if (!m.has(k)) m.set(k, {k, nombre: r.persona, act: 0, comprasMes: 0, ultima: '', saldo: 0});
    const p = m.get(k);
    if (r.act > p.act) { p.act = r.act; p.nombre = r.persona; }
    if (r.tipo === 'compra' && !esDeudaAnt(r)) { if (r.fecha.startsWith(mes)) p.comprasMes += totalRec(r); if (r.fecha > p.ultima) p.ultima = r.fecha; }
  }
  for (const p of directorio()) if (p.rol === 'proveedor' && !m.has(norm(p.nombre))) m.set(norm(p.nombre), {k: norm(p.nombre), nombre: p.nombre, act: 0, comprasMes: 0, ultima: '', saldo: 0});
  for (const c of cuentas('pagar')) if (m.has(c.k)) m.get(c.k).saldo = c.saldo;
  return [...m.values()].map(p => ({...p, comprasMes: r2(p.comprasMes)}))
    .sort((a, b) => (b.saldo > 0.004) - (a.saldo > 0.004) || b.saldo - a.saldo || b.ultima.localeCompare(a.ultima));
}
function filaProveedor(p) {
  const debe = p.saldo > 0.004;
  const sub = [p.comprasMes > 0.004 ? `Este mes ${soles(p.comprasMes)}` : '', p.ultima ? `última compra ${fechaCorta(p.ultima)}` : ''].filter(Boolean).join(' · ');
  return `<button class="persona" data-act="cuenta" data-clase="pagar" data-k="${esc(p.k)}">
    <span class="avatar prov">${esc(inicial(p.nombre))}</span>
    <span style="flex:1;min-width:0"><b>${esc(p.nombre)}</b><small>${sub}</small></span>
    <span class="monto-col"><b class="monto num" style="color:${debe ? 'var(--compra)' : 'var(--pos)'}">${debe ? soles(p.saldo) : 'Al día'}</b>${debe ? '<small>le debes</small>' : ''}</span></button>`;
}

/* Orden alfabético por nombre, sin contar Sra., Sr., Don, Doña… (no cambia cuando alguien paga o su deuda cambia). */
const claveNombre = n => norm(n || '').replace(/^(sra|sr|srta|don|dona|senora|senor|senorita)\.?\s+/, '');
const porNombre = (a, b) => claveNombre(a.nombre).localeCompare(claveNombre(b.nombre), 'es') || a.nombre.localeCompare(b.nombre, 'es');
function vCuentas() {
  const clase = S.cuentasTab, cobrar = clase === 'cobrar';
  const todas = cuentas(clase), lista = todas.filter(c => Math.abs(c.saldo) > 0.004);
  const total = r2(lista.reduce((a, c) => a + Math.max(0, c.saldo), 0));
  const enLista = new Set(lista.map(c => c.k));
  const otros = (cobrar ? otrosClientes() : proveedoresResumen()).filter(x => !enLista.has(x.k));
  // Una sola lista en orden alfabético: los que deben y los que están al día, mezclados.
  const todos = [...lista.map(c => ({c, debe: true})), ...otros.map(c => ({c, debe: false}))].sort((x, y) => porNombre(x.c, y.c));
  const filas = todos.map(({c, debe}) => debe || cobrar ? filaCuenta(c, clase) : filaProveedor(c)).join('');
  return `${cabecera('Cuentas', cobrar ? 'Me deben' : 'Debo a proveedores')}
  <div class="seg" style="margin-bottom:12px">
    <button class="${cobrar ? 'on' : ''}" data-act="cuentas-tab" data-v="cobrar">Me deben (clientes)</button>
    <button class="${!cobrar ? 'on' : ''}" data-act="cuentas-tab" data-v="pagar">Debo (proveedores)</button>
  </div>
  <div class="saldo-grande"><span>${cobrar ? 'Total que te deben' : 'Total que debes'}</span><b style="color:${cobrar ? 'var(--fiado)' : 'var(--compra)'}">${soles(total)}</b>
    <span>${lista.length} ${lista.length === 1 ? 'persona' : 'personas'}${otros.length ? ` · ${otros.length} al día` : ''}</span>
    ${!cobrar && lista.length ? (() => { const t = lista.map(compradoPagado).reduce((a, x) => ({comprado: a.comprado + x.comprado, pagado: a.pagado + x.pagado}), {comprado: 0, pagado: 0});
      return `<span style="display:block;margin-top:4px">Compré ${soles(t.comprado)} − Pagué ${soles(t.pagado)}</span>`; })() : ''}</div>
  ${todos.length ? `<h2 class="sec">${cobrar ? 'Clientes' : 'Proveedores'} <span>${todos.length}</span></h2><div class="lista">${filas}</div>`
    : `<div class="vacio">${cobrar ? 'Todavía no hay clientes.<br>Los fiados aparecerán aquí.' : 'Todavía no hay proveedores.'}</div>`}
  <button class="btn agregar" data-act="persona-nueva" data-rol="${cobrar ? 'cliente' : 'proveedor'}">➕ Agregar ${cobrar ? 'cliente' : 'proveedor'}</button>
  <div class="fila-btns">
    ${cobrar ? `<button class="btn" data-act="nuevo" data-t="fiado">📒 Nuevo fiado</button><button class="btn pri" data-act="nuevo" data-t="cobro">💰 Cobrar</button>`
      : `<button class="btn" data-act="nuevo" data-t="compra">🚚 Compra</button><button class="btn pri" data-act="nuevo" data-t="pago">🤝 Pagar</button>`}
  </div>`;
}

function rangoPeriodo(p) {
  const h = hoyISO(), d = parseISO(h);
  if (p === 'hoy') return [h, h];
  if (p === 'semana') return [addDays(h, -((d.getDay() + 6) % 7)), h];
  if (p === 'mes') return [h.slice(0, 8) + '01', h];
  if (p === 'mespasado') return [isoDate(new Date(d.getFullYear(), d.getMonth() - 1, 1)), isoDate(new Date(d.getFullYear(), d.getMonth(), 0))];
  return S.rango || [h, h];
}

function porProducto(a, b) {
  const m = new Map();
  for (const r of activos()) {
    if (!r.items || r.fecha < a || r.fecha > b || esDeudaAnt(r)) continue;
    for (const it of r.items) {
      const k = it.pid || norm(it.p) || 'sin-producto';
      if (!m.has(k)) m.set(k, {p: it.p || 'Sin producto', cat: it.cat || 'Otro', u: it.u || 'kg', kv: 0, sv: 0, kc: 0, sc: 0});
      const e = m.get(k);
      if (r.tipo === 'venta') { e.kv += num(it.cant); e.sv += num(it.total); } else { e.kc += num(it.cant); e.sc += num(it.total); }
    }
  }
  return [...m.values()].sort((x, y) => y.sv - x.sv || y.sc - x.sc);
}

/* Comparar: los últimos días, semanas o meses uno al lado del otro, con cuánto subió o bajó cada uno frente al anterior. */
const MET_COMP = [['fiado', 'Fiado', 'b-fiado'], ['cobros', 'Cobrado', 'b-cobro'], ['compras', 'Compré', 'b-compra'], ['pagado', 'Pagué', 'b-pago']];
function periodosComp(tab) {
  const h = hoyISO(), out = [];
  if (tab === 'dias') for (let i = 0; i < 7; i++) {
    const d = addDays(h, -i), x = parseISO(d);
    out.push({a: d, b: d, etq: i === 0 ? 'Hoy' : i === 1 ? 'Ayer' : `${DIAS[x.getDay()].slice(0, 3)} ${x.getDate()}`, curso: false});
  } else if (tab === 'semanas') { const ls = rangoPeriodo('semana')[0];
    for (let i = 0; i < 6; i++) { const a = addDays(ls, -7 * i), b = addDays(a, 6);
      out.push({a, b: b > h ? h : b, etq: i === 0 ? 'Esta semana' : i === 1 ? 'Semana pasada' : (a.slice(5, 7) === b.slice(5, 7) ? `${parseISO(a).getDate()}–${fechaCorta(b)}` : `${fechaCorta(a)}–${fechaCorta(b)}`), curso: b > h}); }
  } else { const x = parseISO(h);
    for (let i = 0; i < 6; i++) { const ini = new Date(x.getFullYear(), x.getMonth() - i, 1), fin = new Date(x.getFullYear(), x.getMonth() - i + 1, 0);
      const a = isoDate(ini), b = isoDate(fin), nom = MESES[ini.getMonth()];
      out.push({a, b: b > h ? h : b, etq: nom[0].toUpperCase() + nom.slice(1) + (ini.getFullYear() !== x.getFullYear() ? ' ' + ini.getFullYear() : ''), curso: b > h}); }
  }
  const valores = (a, b) => { const o = resumen(a, b); return {fiado: o.fiado, cobros: o.cobros, compras: o.compras, pagado: r2(o.pagos + o.comprasContado)}; };
  for (const p of out) p.v = valores(p.a, p.b);
  // El periodo en curso se compara con el anterior hasta el mismo día (ej.: lunes a jueves contra lunes a jueves).
  if (out[0].curso && out[1]) { const n = diasEntre(out[0].a, out[0].b); out[1].vParcial = valores(out[1].a, addDays(out[1].a, n)); out[1].hastaParcial = addDays(out[1].a, n); }
  const primera = activos().filter(r => !esDeudaAnt(r)).reduce((m, r) => !m || r.fecha < m ? r.fecha : m, '');
  const vis = primera ? out.filter((p, i) => i < 2 || p.b >= primera) : out.slice(0, 2);
  return vis;
}
function htmlComparar() {
  const tab = S.compTab, met = S.compMet, [, nomMet, cls] = MET_COMP.find(m => m[0] === met) || MET_COMP[1];
  const ps = periodosComp(tab), max = Math.max(1, ...ps.map(p => p.v[met]));
  const cambio = (v, ant) => { if (ant < 0.005) return v > 0.004 ? '<small class="cmp-d">nuevo</small>' : '<small class="cmp-d">—</small>';
    const pc = Math.round((v - ant) / ant * 100);
    return `<small class="cmp-d ${pc > 0 ? 'sube' : pc < 0 ? 'baja' : ''}">${pc > 0 ? '▲' : pc < 0 ? '▼' : '='} ${Math.abs(pc)}%</small>`; };
  const nomAnt = {dias: 'ayer', semanas: 'la semana pasada', meses: 'el mes pasado'}[tab];
  const [act, ant] = ps;
  const antV = ant.vParcial ? ant.vParcial[met] : ant.v[met];
  const hasta = ant.vParcial ? (tab === 'semanas' ? ` (hasta el ${DIAS[parseISO(ant.hastaParcial).getDay()]})` : ` (hasta el ${parseISO(ant.hastaParcial).getDate()})`) : '';
  const dif = r2(act.v[met] - antV);
  const titular = `<p class="cmp-tit">${act.etq}: <b>${soles(act.v[met])}</b> · ${nomAnt}${hasta}: <b>${soles(antV)}</b><br>
    ${Math.abs(dif) < 0.005 ? 'Igual que ' + nomAnt : `<span class="${dif > 0 ? 'sube' : 'baja'}">${dif > 0 ? '▲' : '▼'} ${soles(Math.abs(dif))} ${dif > 0 ? 'más' : 'menos'}</span> que ${nomAnt}`}</p>`;
  const comp = ps.filter(p => !p.curso), prom = comp.length ? r2(comp.reduce((a, p) => a + p.v[met], 0) / comp.length) : 0;
  const uno = {dias: 'día', semanas: 'semana', meses: 'mes'}[tab], elUno = {dias: 'el día', semanas: 'la semana', meses: 'el mes'}[tab];
  return `<div class="card cmp"><h3>📊 Comparar</h3>
    <div class="seg cmp-seg">${[['dias', 'Días'], ['semanas', 'Semanas'], ['meses', 'Meses']].map(([v, t]) => `<button class="${tab === v ? 'on' : ''}" data-act="comp-tab" data-v="${v}">${t}</button>`).join('')}</div>
    <div class="chips cmp-met">${MET_COMP.map(([v, t]) => `<button class="chip ${met === v ? 'on' : ''}" data-act="comp-met" data-v="${v}">${t}</button>`).join('')}</div>
    ${titular}
    <div class="cmp-lista">${ps.map((p, i) => `<div class="cmp-fila${i === 0 ? ' actual' : ''}">
      <span class="cmp-etq">${p.etq}${p.curso ? '<small>en curso</small>' : ''}</span>
      <span class="comp-barra"><i class="${cls}" style="width:${p.v[met] > 0.004 ? Math.max(2, p.v[met] / max * 100) : 0}%"></i></span>
      <span class="cmp-v"><b class="num">${soles(p.v[met])}</b>${i < ps.length - 1 ? cambio(p.v[met], i === 0 && ps[1].vParcial ? ps[1].vParcial[met] : ps[i + 1].v[met]) : '<small class="cmp-d">&nbsp;</small>'}</span></div>`).join('')}</div>
    <p class="ind-pie">${comp.length ? `Promedio por ${uno}${ps.some(p => p.curso) ? ' (sin contar ' + elUno + ' en curso)' : ''}: <b>${soles(prom)}</b><br>` : ''}▲▼ = cambio frente a${tab === 'semanas' ? ' la' : 'l'} ${uno} anterior${ps[0].curso ? `; ${elUno} en curso se compara hasta el mismo día` : ''}.</p></div>`;
}
/* Avance: lo que se fió frente a lo que se cobró (clientes) y lo comprado a crédito frente a lo pagado (proveedores).
   Filtros: hoy, esta semana o todo (todo incluye la deuda anterior, así la diferencia es lo que se debe hoy). */
function htmlAvance() {
  const p = S.avance, h = hoyISO(), ls = rangoPeriodo('semana')[0];
  const mini = (t, v, cls) => `<div class="mini ${cls}"><small>${t}</small><b class="num">${soles(v)}</b></div>`;
  const tarjeta = (clase) => {
    const cobrar = clase === 'cobrar', cs = cuentas(clase);
    let cargo, abono;
    if (p === 'todo') { cargo = r2(cs.reduce((a, c) => a + c.deuda, 0)); abono = r2(cs.reduce((a, c) => a + c.abonado, 0)); }
    else { const o = resumen(p === 'hoy' ? h : ls, h); cargo = cobrar ? o.fiado : o.comprasCredito; abono = cobrar ? o.cobros : o.pagos; }
    const dif = r2(cargo - abono), pct = cargo > 0.004 ? Math.round(abono / cargo * 100) : null;
    const alDia = cs.filter(c => c.saldo <= 0.004).length;
    const [t1, t2, frase, quien, nom] = cobrar ? ['Fiado', 'Cobrado', ['Cobraste', 'de lo que fiaste'], 'Lo que te deben', 'clientes']
      : ['Compré a crédito', 'Pagué', ['Pagaste', 'de lo que compraste a crédito'], 'Lo que debes', 'proveedores'];
    return `<div class="card ind"><div class="ind-cab"><h3>${cobrar ? '👥 Clientes' : '🚚 Proveedores'}</h3></div>
      <div class="minis">${mini(t1, cargo, cobrar ? 'fiado' : 'compra')}${mini(t2, abono, cobrar ? 'cobro' : 'pago')}</div>
      ${pct !== null ? `<div class="avance"><span>${frase[0]} el <b>${pct}%</b> ${frase[1]}</span><span class="comp-barra"><i class="${cobrar ? 'b-cobro' : 'b-pago'}" style="width:${Math.min(100, pct)}%"></i></span></div>` : ''}
      <p class="comp-res ${dif > 0.004 ? 'sube' : dif < -0.004 ? 'baja' : ''}">${p === 'todo' ? (cobrar ? 'Hoy te deben' : 'Hoy debes') + ` <b>${soles(Math.max(0, dif))}</b>`
        : `${quien} ${Math.abs(dif) < 0.005 ? '<b>no cambió</b>' : `<b>${dif > 0 ? 'aumentó' : 'bajó'} ${soles(Math.abs(dif))}</b>`}`}</p>
      ${cs.length ? `<p class="ind-pie">✅ <b>${alDia} de ${cs.length}</b> ${nom} están al día</p>` : ''}</div>`;
  };
  const chip = (v, t) => `<button class="chip ${p === v ? 'on' : ''}" data-act="avance-p" data-v="${v}">${t}</button>`;
  return `<h2 class="sec">📈 Avance de cobros y pagos</h2>
  <div class="chips">${chip('hoy', 'Hoy')}${chip('semana', `Esta semana (desde ${fechaCorta(ls)})`)}${chip('todo', 'Todo')}</div>
  ${tarjeta('cobrar')}${tarjeta('pagar')}`;
}
function vReportes() {
  const [a, b] = S.rango = rangoPeriodo(S.periodo);
  const o = resumen(a, b);
  const chip = (p, t) => `<button class="chip ${S.periodo === p ? 'on' : ''}" data-act="periodo" data-p="${p}">${t}</button>`;
  const recs = activos().filter(r => r.fecha >= a && r.fecha <= b && !esDeudaAnt(r));
  // Dos barras horizontales para comparar lo que entra a la cuenta con lo que sale.
  const barraPar = filas => { const max = Math.max(1, ...filas.map(f => f[1]));
    return `<div class="comp">${filas.map(([etq, v, cls, nota]) => `<div class="comp-fila"><span class="comp-etq">${etq}</span>
      <span class="comp-barra"><i class="${cls}" style="width:${Math.max(v > 0.004 ? 2 : 0, v / max * 100)}%"></i></span><b class="num">${soles(v)}</b>${nota ? `<small>${nota}</small>` : ''}</div>`).join('')}</div>`; };
  const frase = (v, quien) => Math.abs(v) < 0.005 ? `<p class="comp-res">${quien} <b>no cambió</b>.</p>`
    : `<p class="comp-res ${v > 0 ? 'sube' : 'baja'}">${quien} <b>${v > 0 ? 'aumentó' : 'bajó'} ${soles(Math.abs(v))}</b></p>`;
  const pagado = r2(o.pagos + o.comprasContado);
  const cardCli = `<div class="card rep"><h3>👥 Clientes</h3>
    ${barraPar([['Fiado', o.fiado, 'b-fiado', ''], ['Cobrado', o.cobros, 'b-cobro', '']])}
    ${frase(r2(o.fiado - o.cobros), 'Lo que te deben')}</div>`;
  const cardProv = `<div class="card rep"><h3>🚚 Proveedores</h3>
    ${barraPar([['Compré', o.compras, 'b-compra', o.comprasContado > 0.004 ? `${soles(o.comprasCredito)} a crédito · ${soles(o.comprasContado)} al contado` : ''],
      ['Pagué', pagado, 'b-pago', o.comprasContado > 0.004 ? `incluye ${soles(o.comprasContado)} al contado` : '']])}
    ${frase(r2(o.compras - pagado), 'Lo que debes')}</div>`;
  const hoy = `<div class="saldo-hoy"><span>Al día de hoy</span>
    <button data-act="ir-cuentas" data-v="cobrar"><small>Me deben</small><b class="num" style="color:var(--fiado)">${soles(totalMeDeben())}</b></button>
    <button data-act="ir-cuentas" data-v="pagar"><small>Debo</small><b class="num" style="color:var(--compra)">${soles(totalDebo())}</b></button></div>`;
  // fiado y cobrado por día
  const n = diasEntre(a, b) + 1; let barras = '';
  if (n > 1 && n <= 62) {
    const vals = []; for (let i = 0; i < n; i++) { const d = addDays(a, i), x = resumen(d, d); vals.push([d, x.fiado, x.cobros]); }
    const max = Math.max(1, ...vals.map(v => Math.max(v[1], v[2])));
    barras = `<div class="card"><h3>Fiado y cobrado por día</h3><div class="ley-top"><span><i class="ley f"></i>Fiado</span><span><i class="ley c"></i>Cobrado</span></div>
      <div class="barras doble">${vals.map(([d, f, c]) =>
      `<div class="par${d === hoyISO() ? ' hoy' : ''}" title="${fechaCorta(d)}: fiado ${soles(f)} · cobrado ${soles(c)}"><i style="height:${Math.max(1.5, f / max * 100)}%"></i><i class="c" style="height:${Math.max(1.5, c / max * 100)}%"></i></div>`).join('')}</div>
      <div class="barras-eje"><span>${fechaCorta(a)}</span><span>${fechaCorta(b)}</span></div></div>`;
  }
  // por persona: una fila por persona con lo del periodo y cuánto debe hoy
  const porP = (tipos) => { const m = new Map(); recs.filter(r => tipos.includes(r.tipo)).forEach(r => {
      const k = norm(r.persona); if (!m.has(k)) m.set(k, {k, nombre: r.persona, cargo: 0, abono: 0});
      const e = m.get(k); if (r.tipo === 'cobro' || r.tipo === 'pago') e.abono += totalRec(r); else e.cargo += totalRec(r); });
    return [...m.values()].sort(porNombre); };
  const cli = porP(['venta', 'cobro']), prov = porP(['compra', 'pago']);
  const saldoCli = new Map(cuentas('cobrar').map(c => [c.k, c.saldo])), saldoProv = new Map(cuentas('pagar').map(c => [c.k, c.saldo]));
  const filas = (lista, t1, t2, saldos, clase) => `<div class="rep-lista">${lista.map(e => { const sd = Math.max(0, saldos.get(e.k) || 0);
    return `<button class="rep-fila" data-act="cuenta" data-clase="${clase}" data-k="${esc(e.k)}"><span class="avatar${clase === 'pagar' ? ' prov' : ''}">${esc(inicial(e.nombre))}</span>
      <span class="rf-main"><b>${esc(e.nombre)}</b><small>${t1} ${soles(e.cargo)} · ${t2} ${soles(e.abono)}</small></span>
      <span class="rf-saldo">${sd > 0.004 ? `<b class="num" style="color:${clase === 'cobrar' ? 'var(--fiado)' : 'var(--compra)'}">${soles(sd)}</b><small>${clase === 'cobrar' ? 'debe hoy' : 'le debes'}</small>` : '<b style="color:var(--pos)">Al día</b>'}</span></button>`; }).join('')}</div>`;
  const listaCli = cli.length ? `<div class="card"><h3>👥 Por cliente <span class="pill">${cli.length}</span></h3>${filas(cli, 'Fiado', 'Cobrado', saldoCli, 'cobrar')}</div>` : '';
  const listaProv = prov.length ? `<div class="card"><h3>🚚 Por proveedor <span class="pill">${prov.length}</span></h3>${filas(prov, 'Compré', 'Pagué', saldoProv, 'pagar')}</div>` : '';
  // productos más fiados, con barra según el total
  const pm = new Map();
  recs.filter(r => r.tipo === 'venta' && r.items).forEach(r => r.items.forEach(it => {
    const k = it.pid || norm(it.p); if (!pm.has(k)) pm.set(k, {p: it.p || 'Producto', u: it.u || 'kg', cant: 0, total: 0});
    const e = pm.get(k); e.cant += num(it.cant); e.total += num(it.total); }));
  const prods = [...pm.values()].sort((x, y) => y.total - x.total), maxP = Math.max(1, ...prods.map(p => p.total));
  const listaProd = prods.length ? `<div class="card"><h3>Productos más fiados</h3>${prods.map((p, i) => `<div class="rank">
      <div class="rk-top"><span><em>${i + 1}</em>${esc(p.p)}${p.cant ? ` <small>${fmtCant(r2(p.cant))} ${esc(p.u)}</small>` : ''}</span><b class="num">${soles(p.total)}</b></div>
      <div class="rk-barra"><i style="width:${p.total / maxP * 100}%"></i></div></div>`).join('')}</div>` : '';

  return `${cabecera('Reportes', a === b ? fechaLarga(a) : `${fechaCorta(a)} al ${fechaCorta(b)}`)}
  ${htmlComparar()}
  ${htmlAvance()}
  <h2 class="sec">Detalle por fechas</h2>
  <div class="chips">${chip('hoy', 'Hoy')}${chip('semana', 'Esta semana')}${chip('mes', 'Este mes')}${chip('mespasado', 'Mes pasado')}${chip('otro', 'Otras fechas')}</div>
  ${S.periodo === 'otro' ? `<div class="rango"><label>Desde<input type="date" id="r-desde" value="${a}"></label><label>Hasta<input type="date" id="r-hasta" value="${b}"></label></div>` : ''}
  ${recs.length ? `${cardCli}${cardProv}${barras}${listaCli}${listaProv}${listaProd}` : '<div class="vacio" style="margin-top:12px">No hay registros en estas fechas.</div>'}
  ${hoy}
  <div class="fila-btns"><button class="btn" data-act="exportar" data-rango="1">📤 Exportar estas fechas a Excel</button></div>`;
}

function vAjustes() {
  const prods = catalogo().filter(p => !p.oculto);
  const p = pendientes();
  const ult = S.cfg.lastSyncAt ? new Date(S.cfg.lastSyncAt).toLocaleString('es-PE', {dateStyle: 'short', timeStyle: 'short'}) : 'nunca';
  return `${cabecera('Ajustes', 'Configuración')}
  <div class="card"><h3>¿Quién usa este celular?</h3>
    <p class="ayuda">Se guarda en cada registro para saber quién lo anotó.</p>
    <div style="display:flex;gap:8px"><input id="cfg-autor" value="${esc(S.cfg.autor)}" placeholder="Ej.: Mamá"><button class="btn" style="width:auto;padding:0 18px" data-act="guardar-autor">Guardar</button></div></div>

  <div class="card"><h3>Productos y cortes <span class="pill">${prods.length}</span></h3>
    <p class="ayuda">Los precios no se fijan aquí: al registrar se propone el último precio usado y lo puedes cambiar.</p>
    ${CATS.map(c => { const ps = prods.filter(x => x.cat === c); return ps.length ? `<p class="ayuda" style="font-weight:700;margin-top:10px">${c}</p>` + ps.map(x =>
      `<div class="ajuste-fila"><span><b>${esc(x.nombre)}</b><small>por ${x.unidad === 'und' ? 'unidad' : 'kilo'}${x.alias ? ' · también: ' + esc(x.alias) : ''}</small></span><button data-act="prod-editar" data-id="${esc(x.id)}">Editar</button></div>`).join('') : ''; }).join('')}
    <button class="agregar" style="margin-top:10px" data-act="prod-editar" data-id="">+ Agregar producto</button></div>

  <div class="card"><h3>Sincronizar entre celulares</h3>
    <p class="ayuda">Con Google Sheets los registros de los celulares se juntan y quedan respaldados. Sigue la guía <b>LEEME</b> para crear la dirección.</p>
    <label class="campo"><span>Dirección de la hoja (URL del script)</span><input id="cfg-url" value="${esc(S.cfg.syncUrl)}" placeholder="https://script.google.com/macros/s/…/exec" inputmode="url" autocomplete="off"></label>
    <label class="campo"><span>Clave</span><input id="cfg-clave" value="${esc(S.cfg.syncKey)}" placeholder="La misma clave del script" autocomplete="off"></label>
    <p class="ayuda">Última sincronización: ${ult}${p ? ` · <b>${p} registros por subir</b>` : ''}</p>
    ${S.syncError ? `<p class="error">${esc(S.syncError)}</p>` : ''}
    <div class="fila-btns"><button class="btn pri" data-act="guardar-sync">Guardar y sincronizar</button></div></div>

  <div class="card"><h3>Respaldo</h3>
    <p class="ayuda">Guarda una copia de vez en cuando (por ejemplo, envíatela por WhatsApp o al correo).</p>
    <div class="fila-btns"><button class="btn" data-act="exportar">📊 Todo a Excel</button><button class="btn" data-act="respaldo">💾 Copia de seguridad</button></div>
    <div class="fila-btns"><button class="btn" data-act="restaurar">📥 Restaurar una copia</button></div>
    <input type="file" id="archivo-restaurar" accept=".json,application/json" hidden>
    ${nDemo() ? `<div class="fila-btns"><button class="btn peligro" data-act="demo-borrar">🧹 Borrar datos de ejemplo (${nDemo()})</button></div>
      <p class="ayuda">Solo borra los registros inventados para probar la app. Los registros reales no se tocan.</p>` : ''}
    ${nRegistros() ? `<div class="fila-btns"><button class="btn peligro" data-act="todo-borrar">🗑️ Borrar todos los registros (${nRegistros()})</button></div>` : ''}</div>
  <p class="ayuda" style="text-align:center">Avícola MARIABI · versión ${VERSION} · ${S.recs.size} registros guardados</p>`;
}

/* ================= Ventana inferior (hoja) ================= */
function abrirHoja(inner) {
  const h = $('#hoja');
  h.innerHTML = `<div class="hoja-cont">${inner}</div>`;
  if (h.hidden) { h.hidden = false; history.pushState({hoja: 1}, ''); document.body.style.overflow = 'hidden'; }
  $('.hoja-cont', h).scrollTop = 0;
}
function ocultarHoja() {
  const h = $('#hoja'); h.hidden = true; h.innerHTML = ''; document.body.style.overflow = '';
  F = null; callarAsistente(); W = null;
}
function cerrarHoja() { if (history.state && history.state.hoja) history.back(); else ocultarHoja(); }
addEventListener('popstate', () => { if (!$('#hoja').hidden) ocultarHoja(); });
$('#hoja').addEventListener('click', e => { if (e.target.id === 'hoja') cerrarHoja(); });
const cabHoja = t => `<div class="hoja-cab"><h2>${t}</h2><button class="cerrar" data-act="cerrar" aria-label="Cerrar">✕</button></div>`;

/* ================= Formulario de registro ================= */
let F = null;
const itemVacio = () => ({pid: '', p: '', cat: 'Otro', u: 'kg', cant: '', precio: '', total: ''});

function nuevoDraft(t) {
  const tipo = t === 'fiado' ? 'venta' : t;
  const d = {id: null, tipo, fecha: S.view === 'movs' ? S.dia : hoyISO(), persona: '', pago: 'credito', nota: ''};
  if (tipo === 'venta' || tipo === 'compra') d.items = [itemVacio()];
  else d.monto = '';
  return d;
}

function abrirForm(d, escuchado, aviso) {
  F = JSON.parse(JSON.stringify(d));
  F._escuchado = escuchado || '';
  F._aviso = aviso || '';
  if (F.items) F.items.forEach(it => {
    if (it.pid && !num(it.precio) && !num(it.total)) it.precio = ultimoPrecio(F.tipo, it.pid);
    if (num(it.cant) && num(it.precio) && !num(it.total)) it.total = r2(num(it.cant) * num(it.precio));
  });
  abrirHoja(htmlForm());
}
function repintarForm() {
  const c = $('#hoja .hoja-cont'); if (!c || !F) return;
  const st = c.scrollTop; c.innerHTML = htmlForm(); c.scrollTop = st;
}

function cambiarTipo(t) {
  const prev = F.tipo; if (prev === t) return;
  const total = F.items ? F.items.reduce((a, i) => a + num(i.total), 0) : num(F.monto);
  F.tipo = t;
  if (t === 'venta' || t === 'compra') {
    if (!F.items) F.items = [{...itemVacio(), total: total || ''}];
    F.pago = t === 'venta' ? 'credito' : F.pago || 'credito';
    F.items.forEach(it => { if (it.pid) it.precio = ultimoPrecio(t, it.pid) || it.precio; });
  } else {
    if (F.items) { F.monto = total || ''; delete F.items; }
  }
  repintarForm();
}

function opcionesProducto(sel) {
  const prods = catalogo();
  let html = `<option value="">Elige producto…</option>`;
  for (const c of CATS) {
    const ps = prods.filter(p => p.cat === c && (!p.oculto || p.id === sel));
    if (ps.length) html += `<optgroup label="${c}">${ps.map(p => `<option value="${esc(p.id)}" ${p.id === sel ? 'selected' : ''}>${esc(p.nombre)}</option>`).join('')}</optgroup>`;
  }
  if (sel && !productoPorId(sel)) html += `<option value="${esc(sel)}" selected>${esc(F.items.find(i => i.pid === sel)?.p || sel)}</option>`;
  return html + `<option value="__nuevo">+ Producto nuevo…</option>`;
}

function htmlForm() {
  const d = F, t = d.tipo, conItems = !!d.items, rol = TIPOS[t].rol;
  const nuevo = !d.id;
  const titulos = {venta: 'Fiado', compra: 'Compra a proveedor', cobro: 'Cobrar deuda', pago: 'Pagar a proveedor'};
  let h = cabHoja((nuevo ? '' : 'Editar · ') + titulos[t]);
  if (d._escuchado) h += `<div class="escuche"><b>Escuché</b>“${esc(d._escuchado)}”<br><small>Revisa que todo esté bien antes de guardar.</small></div>`;
  h += `<div class="chips" style="margin-top:10px">${['venta', 'cobro', 'compra', 'pago'].map(x =>
    `<button class="chip ${x === t ? 'on' : ''}" data-act="set-tipo" data-v="${x}">${{venta: '📒 Fiado', cobro: '💰 Cobro', compra: '🚚 Compra', pago: '🤝 Pago'}[x]}</button>`).join('')}</div>`;

  if (t === 'compra') {
    h += `<div class="seg pago" style="margin-top:10px">
      <button class="${d.pago !== 'credito' ? 'on' : ''}" data-act="set-pago" data-v="contado">💵 Al contado</button>
      <button class="${d.pago === 'credito' ? 'on' : ''}" data-act="set-pago" data-v="credito">📒 A crédito</button></div>`;
  }
  if (rol) {
    const lista = personas(rol);
    h += `<label class="campo"><span>${rol === 'cliente' ? 'Cliente' : 'Proveedor'}</span>
      <input data-f="persona" list="dl-personas" value="${esc(d.persona)}" placeholder="${rol === 'cliente' ? 'Nombre del cliente' : 'Nombre del proveedor'}" autocomplete="off" autocapitalize="words">
      <datalist id="dl-personas">${lista.map(n => `<option value="${esc(n)}">`).join('')}</datalist>
      <div id="info-saldo"></div></label>`;
    if (!conItems) {
      const deud = cuentas(t === 'cobro' ? 'cobrar' : 'pagar').filter(c => c.saldo > 0.004).slice(0, 10);
      if (deud.length) h += `<div class="chips">${deud.map(c => `<button class="chip ${norm(d.persona) === c.k ? 'on' : ''}" data-act="elegir-persona" data-n="${esc(c.nombre)}">${esc(c.nombre)} · ${solesCorto(c.saldo)}</button>`).join('')}</div>`;
    }
  }
  if (conItems) {
    h += d.items.map((it, i) => `<div class="item" data-i="${i}">
      <div class="item-cab"><select data-f="pid" aria-label="Producto">${opcionesProducto(it.pid)}</select>
        ${d.items.length > 1 ? `<button class="quitar" data-act="quitar-item" data-i="${i}" aria-label="Quitar">✕</button>` : ''}</div>
      <div class="item-nums">
        <label>${it.u === 'und' ? 'Unidades' : 'Kilos'}<input data-f="cant" inputmode="decimal" value="${fmtIn(it.cant)}" placeholder="0"></label>
        <label>${t === 'compra' ? 'Costo' : 'Precio'} x ${it.u === 'und' ? 'und' : 'kg'}<input data-f="precio" inputmode="decimal" value="${fmtIn(it.precio)}" placeholder="0.00"></label>
        <label>Total S/<input data-f="total" inputmode="decimal" value="${fmtIn(it.total)}" placeholder="0.00"></label>
      </div></div>`).join('');
    h += `<button class="agregar" data-act="add-item">+ Agregar otro producto</button>`;
  } else {
    h += `<label class="campo"><span>Monto S/</span><input data-f="monto" inputmode="decimal" value="${fmtIn(d.monto)}" placeholder="0.00" style="font-size:22px;font-weight:700"></label>`;
  }
  h += `<div class="total-form"><span>Total</span><b id="form-total">${soles(conItems ? d.items.reduce((a, i) => a + num(i.total), 0) : num(d.monto))}</b></div>`;
  h += `<label class="campo"><span>Fecha</span><input type="date" data-f="fecha" value="${d.fecha}" max="${hoyISO()}"></label>
    <label class="campo"><span>Nota (opcional)</span><input data-f="nota" value="${esc(d.nota || '')}" placeholder="Ej.: pagará el sábado"></label>
    <p class="error" id="form-error"></p>
    <button class="btn pri" data-act="guardar">✓ Guardar</button>
    <div class="fila-btns">
      ${!nuevo ? '<button class="btn peligro" data-act="eliminar">Eliminar</button>' : ''}</div>`;
  setTimeout(actualizarSaldoInfo, 0);
  return h;
}

function actualizarTotalForm() {
  const el = $('#form-total'); if (!el || !F) return;
  el.textContent = soles(F.items ? F.items.reduce((a, i) => a + num(i.total), 0) : num(F.monto));
}
function actualizarSaldoInfo() {
  const el = $('#info-saldo'); if (!el || !F || !F.persona) { if (el) el.innerHTML = ''; return; }
  const clase = TIPOS[F.tipo].rol === 'cliente' ? 'cobrar' : 'pagar';
  const s = saldoDe(clase, F.persona);
  if (Math.abs(s) < 0.005) { el.innerHTML = ''; return; }
  const txt = s > 0 ? (clase === 'cobrar' ? `Debe ${soles(s)}` : `Le debes ${soles(s)}`) : `Saldo a favor ${soles(-s)}`;
  const btn = (F.tipo === 'cobro' || F.tipo === 'pago') && s > 0 ? `<button data-act="monto-todo" data-m="${s}">${F.tipo === 'cobro' ? 'Pagó todo' : 'Pagar todo'}</button>` : '';
  el.innerHTML = `<div class="info-saldo"><span>${txt}</span>${btn}</div>`;
}

function errorForm(msg) { const e = $('#form-error'); if (e) { e.textContent = msg; e.scrollIntoView({block: 'center', behavior: 'smooth'}); } }

function guardarForm() {
  const d = F, t = d.tipo, rol = TIPOS[t].rol;
  const rec = {id: d.id || uid(), tipo: t, fecha: d.fecha || hoyISO(), persona: (d.persona || '').trim().replace(/\s+/g, ' '),
    nota: (d.nota || '').trim(), creado: d.creado || Date.now(), autor: d.autor || S.cfg.autor || ''};
  if (d.origen) rec.origen = d.origen;
  if (rec.persona) { const ex = personas(rol).find(n => norm(n) === norm(rec.persona)); rec.persona = ex || rec.persona[0].toUpperCase() + rec.persona.slice(1); }
  if (d.items) {
    rec.pago = t === 'venta' || d.pago === 'credito' ? 'credito' : 'contado';
    rec.items = d.items.filter(i => i.pid || num(i.total) > 0).map(i => ({pid: i.pid || '', p: i.p || 'Producto', cat: i.cat || 'Otro', u: i.u || 'kg',
      cant: r3(num(i.cant)), precio: r2(num(i.precio)), total: r2(num(i.total))}));
    if (!rec.items.length) return errorForm('Elige al menos un producto.');
    if (rec.items.some(i => !i.pid)) return errorForm('Falta elegir el producto.');
    if (rec.items.some(i => !(i.total > 0))) return errorForm('Falta el total de algún producto (kilos × precio).');
    if (!rec.persona) return errorForm(t === 'venta' ? 'Escribe el nombre del cliente.' : 'Escribe el nombre del proveedor.');
  } else {
    rec.monto = r2(num(d.monto));
    if (!(rec.monto > 0)) return errorForm('Escribe el monto.');
    if (!rec.persona) return errorForm(t === 'cobro' ? 'Escribe quién te pagó.' : 'Escribe a qué proveedor le pagaste.');
  }
  const etq = etiquetaRec(rec)[0];
  saveRec(rec);
  cerrarHoja();
  toast(`${etq} guardado: ${soles(totalRec(rec))} ✓`);
}

document.addEventListener('input', e => {
  const el = e.target, f = el.dataset.f;
  if (!f || !F) return;
  const itemEl = el.closest('.item');
  if (itemEl) {
    const it = F.items[+itemEl.dataset.i];
    if (f === 'cant' || f === 'precio') {
      it[f] = el.value;
      const c = num(it.cant), p = num(it.precio);
      if (c > 0 && p > 0) { it.total = r2(c * p); $('[data-f=total]', itemEl).value = fmtIn(it.total); }
    } else if (f === 'total') {
      it.total = el.value;
      const c = num(it.cant), tt = num(it.total);
      if (c > 0 && tt > 0) { it.precio = r2(tt / c); $('[data-f=precio]', itemEl).value = fmtIn(it.precio); }
    }
    actualizarTotalForm(); return;
  }
  if (f === 'pid') return;
  F[f] = el.value;
  if (f === 'persona') actualizarSaldoInfo();
  if (f === 'monto') actualizarTotalForm();
});

document.addEventListener('change', e => {
  const el = e.target;
  if (el.dataset.f === 'pid' && F) {
    const it = F.items[+el.closest('.item').dataset.i];
    let id = el.value;
    if (id === '__nuevo') {
      const nombre = (prompt('Nombre del producto nuevo:') || '').trim();
      if (!nombre) { el.value = it.pid; return; }
      const cat = /pollo|pechuga|ala|pierna|menud|molleja/i.test(nombre) ? 'Pollo' : /res|carne|bistec|lomo|asado|costilla/i.test(nombre) ? 'Res' : 'Otro';
      const p = {id: 'p-' + uid(), nombre: nombre[0].toUpperCase() + nombre.slice(1), cat, unidad: 'kg', alias: ''};
      guardarCatalogo([...catalogo(), p]); id = p.id;
      toast('Producto agregado. Puedes cambiar su tipo en Ajustes.');
    }
    const p = productoPorId(id);
    it.pid = id; it.p = p ? p.nombre : ''; it.cat = p ? p.cat : 'Otro'; it.u = p ? p.unidad : 'kg';
    const lp = id ? ultimoPrecio(F.tipo, id) : '';
    it.precio = lp || '';
    it.total = num(it.cant) && num(it.precio) ? r2(num(it.cant) * num(it.precio)) : it.total;
    repintarForm();
    if (!num(it.cant)) setTimeout(() => $(`.item[data-i="${F.items.indexOf(it)}"] [data-f=cant]`)?.focus(), 50);
    return;
  }
  if (el.dataset.f === 'fecha' && F) { F.fecha = el.value || hoyISO(); return; }
  if (el.id === 'dia-input') { S.dia = el.value || hoyISO(); render(); return; }
  if (el.id === 'r-desde' || el.id === 'r-hasta') {
    let a = $('#r-desde').value, b = $('#r-hasta').value; if (a > b) [a, b] = [b, a];
    S.rango = [a, b]; render(); return;
  }
  if (el.id === 'archivo-restaurar' && el.files[0]) restaurar(el.files[0]);
});

/* ================= Detalle de cuenta ================= */
function abrirCuenta(clase, k) {
  const cobrar = clase === 'cobrar';
  let c = cuentas(clase).find(x => x.k === k);
  const rol = cobrar ? 'cliente' : 'proveedor';
  const contado = activos().filter(r => r.tipo === (cobrar ? 'venta' : 'compra') && r.pago !== 'credito' && norm(r.persona) === k);
  if (!c) {
    const nombre = contado[0]?.persona || personas(rol).find(n => norm(n) === k);
    if (!nombre) { cerrarHoja(); return; }
    c = {k, nombre, cargos: [], abonos: [], saldo: 0, desde: null};
  }
  const dir = enDirectorio(rol, k);
  const movs = [...c.cargos.map(r => ({r, cargo: true})), ...c.abonos.map(r => ({r, cargo: false})), ...contado.map(r => ({r, contado: true}))]
    .sort((a, b) => ordenDesc(a.r, b.r));
  const filas = movs.map(({r, cargo, contado: cont}) => {
    const items = htmlItems(r), det = r.items ? '' : (r.autor ? `Anotó: ${r.autor}` : 'Abono');
    const tag = cont ? (cobrar ? 'venta' : 'compra') : cargo ? (cobrar ? 'fiado' : 'credito') : (cobrar ? 'cobro' : 'pago');
    const tit = esDeudaAnt(r) ? 'Deuda anterior' : cont ? (cobrar ? 'Compró al contado' : 'Compra al contado') : cargo ? (cobrar ? 'Se llevó' : 'Compra a crédito') : (cobrar ? 'Pagó' : 'Pagaste');
    return `<button class="rec${claseItems(r, items)}" data-act="editar" data-id="${esc(r.id)}"><span class="tag ${tag}">${fechaCorta(r.fecha)}</span>
      <span class="rec-main"><b>${tit}</b>${verItems(r)}${det || r.nota ? `<small>${esc(det)}${det && r.nota ? ' · ' : ''}${r.nota ? esc(r.nota) : ''}</small>` : ''}</span>
      <span class="monto ${cargo || cont ? 'sal' : 'ent'}">${cargo || cont ? '' : '− '}${soles(totalRec(r))}</span>${items}</button>`;
  }).join('');
  const dias = c.desde ? diasEntre(c.desde, hoyISO()) : 0;
  abrirHoja(`${cabHoja(esc(c.nombre))}
    <div class="saldo-grande"><span>${Math.abs(c.saldo) < 0.005 ? 'Al día' : c.saldo < 0 ? 'Saldo a favor' : cobrar ? 'Debe' : 'Le debes'}</span>
      <b style="color:${c.saldo <= 0 ? 'var(--pos)' : cobrar ? 'var(--fiado)' : 'var(--compra)'}">${soles(Math.abs(c.saldo))}</b>
      <span>${c.desde ? `Desde el ${fechaLarga(c.desde)} (${haceDias(dias)})` : 'Está al día'}</span>
      </div>
    <button class="voz-btn" style="margin:0 0 2px" data-act="voz" data-persona="${esc(c.nombre)}" data-rol="${cobrar ? 'cliente' : 'proveedor'}"><span>🎤</span> Registrar</button>
    ${c.saldo > 0 && c.pendientes ? `<div class="wa-previa"><div class="wa-tit">💬 Detalle a enviar por WhatsApp</div>
      <div id="wa-caja">${htmlTablaProveedor(c)}</div>
      <button class="btn wa" data-act="whatsapp" data-clase="${clase}" data-k="${esc(c.k)}">Enviar por WhatsApp</button></div>` : ''}
    <p class="ayuda" style="text-align:center">${dir && dir.tel ? `📞 ${esc(dir.tel)} · ` : ''}<button class="link" data-act="persona-editar" data-rol="${rol}" data-k="${esc(k)}">✏️ Editar nombre y celular</button></p>
    ${filas ? desplegable('cuenta-hist', '📜 Historial', movs.length, `<div class="lista">${filas}</div>`, 'principal', false)
      : '<h2 class="sec">Historial</h2><div class="vacio">Todavía no hay movimientos.<br>Toca «Registrar» para anotar el primero.</div>'}
    ${dir && !movs.length ? `<div class="fila-btns"><button class="btn peligro" data-act="persona-quitar" data-rol="${rol}" data-k="${esc(k)}">Quitar de la lista</button></div>` : ''}`);
}

function abrirPersonaNueva(rol) {
  const cli = rol === 'cliente';
  abrirHoja(`${cabHoja(cli ? 'Agregar cliente' : 'Agregar proveedor')}
    <label class="campo"><span>Nombre</span><input id="pn-nombre" placeholder="${cli ? 'Ej.: Sra. Rosa' : 'Ej.: Avícola San Juan'}" autocapitalize="words" autocomplete="off"></label>
    <label class="campo"><span>Celular (opcional, para WhatsApp)</span><input id="pn-tel" inputmode="tel" placeholder="Ej.: 987654321" autocomplete="off"></label>
    <label class="campo"><span>Deuda anterior (S/, opcional)</span><input id="pn-deuda" inputmode="decimal" placeholder="0.00" autocomplete="off"></label>
    <label class="campo"><span>¿Desde qué fecha?</span><input id="pn-fecha" type="date" value="${hoyISO()}" max="${hoyISO()}"></label>
    <p class="ayuda">${cli ? 'Lo que este cliente ya te debía' : 'Lo que ya le debías a este proveedor'} antes de usar la app. No cuenta como ${cli ? 'fiado' : 'compra'} del día ni en los reportes: solo queda como saldo.</p>
    <p class="error" id="form-error"></p>
    <button class="btn pri" data-act="persona-guardar" data-rol="${rol}">✓ Guardar</button>`);
  setTimeout(() => $('#pn-nombre')?.focus(), 250);
}
const recDeudaAnt = (cli, persona, monto, fecha, base) => ({...(base || {id: uid(), creado: parseISO(fecha).getTime() + 3600e3}),
  tipo: cli ? 'venta' : 'compra', pago: 'credito', origen: 'saldo-inicial', fecha, persona, nota: 'Deuda de antes de usar la app',
  items: [{pid: 'deuda-anterior', p: 'Deuda anterior', cat: 'Otro', u: 'und', cant: '', precio: '', total: monto}]});
function abrirDeudaAnterior(r) {
  abrirHoja(`${cabHoja('Deuda anterior')}
    <p class="ayuda" style="margin-top:0;font-weight:600;font-size:15px">${esc(r.persona)}</p>
    <label class="campo"><span>Deuda anterior (S/)</span><input id="da-monto" inputmode="decimal" value="${fmtIn(totalRec(r))}" style="font-size:22px;font-weight:700"></label>
    <label class="campo"><span>¿Desde qué fecha?</span><input id="da-fecha" type="date" value="${r.fecha}" max="${hoyISO()}"></label>
    <p class="ayuda">Solo cuenta para el saldo: no es ${r.tipo === 'venta' ? 'fiado' : 'compra'} del día ni entra en los reportes.</p>
    <p class="error" id="form-error"></p>
    <button class="btn pri" style="width:100%" data-act="deuda-guardar" data-id="${esc(r.id)}">Guardar</button>
    <div class="fila-btns"><button class="btn peligro" data-act="deuda-borrar" data-id="${esc(r.id)}">Borrar</button></div>`);
}
/* ===== Editar nombre y celular de un cliente o proveedor =====
   El nombre se cambia en todos sus registros; si el nombre nuevo ya es de otra persona, se juntan las dos cuentas. */
const tiposDeRol = rol => rol === 'cliente' ? ['venta', 'cobro'] : ['compra', 'pago'];
function abrirEditarPersona(rol, k) {
  const cli = rol === 'cliente', dir = enDirectorio(rol, k);
  const nombre = dir?.nombre || personas(rol).find(n => norm(n) === k) || '';
  const n = activos().filter(r => tiposDeRol(rol).includes(r.tipo) && norm(r.persona) === k).length;
  abrirHoja(`${cabHoja(cli ? 'Editar cliente' : 'Editar proveedor')}
    <label class="campo"><span>Nombre</span><input id="pe-nombre" value="${esc(nombre)}" autocapitalize="words" autocomplete="off"></label>
    <label class="campo"><span>Celular (opcional, para WhatsApp)</span><input id="pe-tel" inputmode="tel" value="${esc(dir?.tel || '')}" placeholder="Ej.: 987654321" autocomplete="off"></label>
    <p class="ayuda">${n ? `El nombre se cambiará en sus ${n} registros. El saldo y el historial no cambian.` : 'Todavía no tiene registros.'}</p>
    <p class="error" id="form-error"></p>
    <button class="btn pri" style="width:100%" data-act="persona-editar-guardar" data-rol="${rol}" data-k="${esc(k)}">✓ Guardar</button>`);
}
async function guardarEditarPersona(rol, k, juntar) {
  const cli = rol === 'cliente';
  let nuevo = ($('#pe-nombre')?.value ?? S.editPend?.nuevo ?? '').trim().replace(/\s+/g, ' ');
  const tel = ($('#pe-tel')?.value ?? S.editPend?.tel ?? '').trim();
  if (!nuevo) return errorForm('Escribe el nombre.');
  nuevo = nuevo.replace(/(^|\s)(\S)/g, (m, a, b) => a + b.toUpperCase());
  const nk = norm(nuevo), otro = nk !== k ? personas(rol).find(n => norm(n) === nk) : null;
  if (otro && !juntar) {
    S.editPend = {nuevo: otro, tel};
    abrirHoja(`${cabHoja('¿Juntar las cuentas?')}
      <p class="ayuda" style="font-size:15px;margin-top:0">Ya tienes ${cli ? 'un cliente' : 'un proveedor'} llamado <b>${esc(otro)}</b>.</p>
      <p class="ayuda" style="font-size:15px">Si son la misma persona, sus registros se juntan en una sola cuenta con el nombre <b>${esc(otro)}</b> y los saldos se suman.</p>
      <button class="btn pri" style="width:100%" data-act="persona-juntar" data-rol="${rol}" data-k="${esc(k)}">Sí, son la misma persona</button>
      <div class="fila-btns"><button class="btn" data-act="persona-editar" data-rol="${rol}" data-k="${esc(k)}">No, cambiar el nombre</button></div>`);
    return;
  }
  if (otro) nuevo = otro;
  S.editPend = null;
  const ahora = Date.now(), cambios = [];
  for (const r of S.recs.values()) if (!r.del && tiposDeRol(rol).includes(r.tipo) && norm(r.persona) === k && r.persona !== nuevo) {
    const x = {...r, persona: nuevo, act: ahora, pend: 1}; S.recs.set(r.id, x); cambios.push(x);
  }
  // Lista de clientes y proveedores: se quita el nombre viejo y queda el nuevo con su celular.
  const viejo = enDirectorio(rol, k), destino = enDirectorio(rol, nk);
  const lista = directorio().filter(p => !(p.rol === rol && (norm(p.nombre) === k || norm(p.nombre) === nk)));
  lista.push({nombre: nuevo, rol, tel: tel || destino?.tel || viejo?.tel || ''});
  const cfg = S.recs.get('personas') || {id: 'personas', tipo: 'config'};
  const xc = {...cfg, del: false, lista, act: ahora, pend: 1}; S.recs.set(xc.id, xc); cambios.push(xc);
  await DB.putMany(cambios); programarSync();
  abrirCuenta(cli ? 'cobrar' : 'pagar', nk); render();
  toast(otro ? `Cuentas juntadas en ${nuevo} ✓` : 'Cambios guardados ✓');
}
function guardarPersonaNueva(rol) {
  const cli = rol === 'cliente';
  let nombre = ($('#pn-nombre')?.value || '').trim().replace(/\s+/g, ' ');
  const tel = ($('#pn-tel')?.value || '').trim();
  if (!nombre) return errorForm('Escribe el nombre.');
  nombre = nombre.replace(/(^|\s)(\S)/g, (m, a, b) => a + b.toUpperCase());
  const k = norm(nombre);
  const ya = personas(rol).find(n => norm(n) === k);
  if (ya) { abrirCuenta(cli ? 'cobrar' : 'pagar', k); toast(`${ya} ya estaba en tu lista`); return; }
  const deuda = r2(num($('#pn-deuda')?.value || '')), fecha = $('#pn-fecha')?.value || hoyISO();
  if (deuda < 0) return errorForm('La deuda anterior no puede ser negativa.');
  const r = S.recs.get('personas') || {id: 'personas', tipo: 'config'};
  saveRec({...r, del: false, lista: [...directorio(), {nombre, rol, tel}]});
  if (deuda > 0) saveRec(recDeudaAnt(cli, nombre, deuda, fecha > hoyISO() ? hoyISO() : fecha));
  abrirCuenta(cli ? 'cobrar' : 'pagar', k);
  toast(`${cli ? 'Cliente' : 'Proveedor'} agregado ✓`);
}

/* ===== Detalle de cuenta para el proveedor (tabla) =====
   Empieza con el saldo que había justo antes del último pago (A cuenta), sigue con ese pago y las compras a crédito de después. */
const MES3 = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SET', 'OCT', 'NOV', 'DIC'];
const diaMes = d => { const x = parseISO(d); return `${x.getDate()} ${MES3[x.getMonth()]}`; };
const nro = n => r2(n).toLocaleString('es-PE', {minimumFractionDigits: 2, maximumFractionDigits: 2});
/* Sirve para proveedores y clientes. Proveedor: empieza antes del último pago. Cliente: antes del penúltimo pago. */
const esCuentaCliente = c => [...c.cargos, ...c.abonos].some(r => r.tipo === 'venta' || r.tipo === 'cobro');
/* Cuántos pagos mostrar en la tabla (1 = desde el último pago, 2 = desde el penúltimo…, 0 = todo). Se recuerda por persona. */
const claveTabla = c => (esCuentaCliente(c) ? 'cli:' : 'prov:') + c.k;
const pagosTabla = c => { const v = (S.waPagos ||= JSON.parse(localStorage.getItem('waPagos') || '{}'))[claveTabla(c)]; return v == null ? 1 : v; };
const ORD_PAGO = ['', 'último', 'penúltimo', 'antepenúltimo'];
function detalleProveedor(c, cuantos = pagosTabla(c)) {
  // Solo compras/fiados a crédito y pagos (lo pagado al contado no sale).
  const cli = esCuentaCliente(c);
  const recs = [...c.cargos, ...c.abonos].sort((a, b) => a.fecha.localeCompare(b.fecha) || (a.creado || 0) - (b.creado || 0));
  const pagos = recs.map((r, i) => r.tipo === 'pago' || r.tipo === 'cobro' ? i : -1).filter(i => i >= 0);
  const n = cuantos === 0 ? 0 : Math.min(cuantos, pagos.length);
  const ult = n ? pagos[pagos.length - n] : (cuantos === 0 ? 0 : -1);
  const etiqueta = !n ? '' : ` (antes del ${ORD_PAGO[n] || n + '.º pago desde el final'}${n <= 3 ? ' pago' : ''})`;
  let saldo = 0;
  for (let i = 0; i < Math.max(ult, 0); i++) saldo += recs[i].tipo === 'pago' || recs[i].tipo === 'cobro' ? -totalRec(recs[i]) : totalRec(recs[i]);
  const inicial = r2(saldo), filas = [];
  for (const r of recs.slice(Math.max(ult, 0))) {
    if (r.tipo === 'pago' || r.tipo === 'cobro') { saldo -= totalRec(r); filas.push({dia: diaMes(r.fecha), producto: 'Pago a cuenta' + (r.nota ? ` (${r.nota})` : ''), acuenta: totalRec(r), saldo: r2(saldo), pago: true}); continue; }
    for (const i of r.items || []) {
      saldo += num(i.total);
      filas.push({dia: diaMes(r.fecha), producto: i.p || 'Producto', kg: num(i.cant) ? num(i.cant) : null, precio: num(i.precio) ? num(i.precio) : null, monto: num(i.total), saldo: r2(saldo)});
    }
  }
  return {inicial, filas, final: r2(saldo), desdePago: n ? recs[ult].fecha : null, etiqueta, cli, nPagos: pagos.length, cuantos: cuantos === 0 ? 0 : n};
}
function htmlSelPagos(c, t) {
  if (!t.nPagos) return '';
  const ops = []; for (let i = 1; i <= Math.min(t.nPagos, 6); i++) ops.push([i, String(i)]);
  ops.push([0, 'Todo']);
  return `<div class="wa-sel"><span>Mostrar desde el pago:</span>${ops.map(([v, txt]) =>
    `<button class="chip ${t.cuantos === v ? 'on' : ''}" data-act="wa-pagos" data-k="${esc(c.k)}" data-cli="${t.cli ? 1 : ''}" data-n="${v}">${txt}</button>`).join('')}
    <small>1 = último pago, 2 = penúltimo… · Todo = desde el inicio</small></div>`;
}
function htmlTablaProveedor(c) {
  const t = detalleProveedor(c), v = x => x == null ? '' : nro(x);
  return `${htmlSelPagos(c, t)}<div class="wa-tabla"><table>
    <tr><th>Día</th><th>Producto</th><th>Peso (kg)</th><th>Precio por kg</th><th>Monto</th><th>A cuenta</th><th>Saldo</th></tr>
    <tr class="ini"><td colspan="6">Saldo anterior${t.etiqueta}</td><td>${nro(t.inicial)}</td></tr>
    ${t.filas.map(f => `<tr${f.pago ? ' class="pago"' : ''}><td>${f.dia}</td><td>${esc(f.producto)}</td><td>${f.kg == null ? '' : fmtCant(f.kg)}</td><td>${v(f.precio)}</td>
      <td>${v(f.monto)}</td><td>${v(f.acuenta)}</td><td>${nro(f.saldo)}</td></tr>`).join('')}
    <tr class="fin"><td colspan="6">Saldo a la fecha</td><td>${nro(t.final)}</td></tr></table></div>`;
}
/* La misma tabla como imagen, para enviarla por WhatsApp. */
async function imagenTablaProveedor(c) {
  const t = detalleProveedor(c), esc2 = 2, W = 760, fila = 34, cols = [[70, 'Día', 'l'], [170, 'Producto', 'l'], [90, 'Peso (kg)', 'r'], [115, 'Precio por kg', 'r'], [90, 'Monto', 'r'], [90, 'A cuenta', 'r'], [100, 'Saldo', 'r']];
  const filas = [{ini: true}, ...t.filas, {fin: true}], H = 110 + fila * (filas.length + 1) + 20;
  const cv = document.createElement('canvas'); cv.width = W * esc2; cv.height = H * esc2;
  const g = cv.getContext('2d'); g.scale(esc2, esc2);
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
  g.fillStyle = '#222'; g.font = 'bold 22px sans-serif'; g.fillText(c.nombre, 20, 38);
  g.font = '15px sans-serif'; g.fillStyle = '#666'; g.fillText(`Detalle de cuenta · ${fechaLarga(hoyISO())}`, 20, 64);
  let y = 90;
  const x0 = 10, celdas = (vals, opt = {}) => {
    if (opt.fondo) { g.fillStyle = opt.fondo; g.fillRect(x0, y, W - 20, fila); }
    let x = x0;
    vals.forEach((val, i) => {
      const [w, , al] = cols[i]; g.fillStyle = opt.color || '#222'; g.font = `${opt.negrita ? 'bold ' : ''}14px sans-serif`;
      if (val !== '' && val != null) { g.textAlign = al === 'r' ? 'right' : 'left'; g.fillText(String(val), al === 'r' ? x + w - 8 : x + 8, y + 22); }
      x += w;
    });
    g.textAlign = 'left'; g.strokeStyle = '#ddd'; g.beginPath(); g.moveTo(x0, y + fila); g.lineTo(W - 10, y + fila); g.stroke(); y += fila;
  };
  celdas(cols.map(c => c[1]), {negrita: true, fondo: '#1f8f4e', color: '#fff'});
  const v = x => x == null ? '' : nro(x);
  for (const f of filas) {
    if (f.ini) celdas(['', `Saldo anterior${t.etiqueta}`, '', '', '', '', nro(t.inicial)], {negrita: true, fondo: '#f3f3f3'});
    else if (f.fin) celdas(['', 'Saldo a la fecha', '', '', '', '', nro(t.final)], {negrita: true, fondo: '#e7f6ec'});
    else celdas([f.dia, f.producto.length > 24 ? f.producto.slice(0, 23) + '…' : f.producto, f.kg == null ? '' : fmtCant(f.kg), v(f.precio), v(f.monto), v(f.acuenta), nro(f.saldo)], f.pago ? {fondo: '#fff6e0'} : {});
  }
  return new Promise(res => cv.toBlob(res, 'image/png'));
}
/* Texto de respaldo (si el celular no deja compartir la imagen). */
function textoTablaProveedor(c) {
  const t = detalleProveedor(c), L = [`Hola ${c.nombre}, le envío el detalle de ${t.cli ? 'su' : 'mi'} cuenta:`, '', `Saldo anterior${t.etiqueta}: ${soles(t.inicial)}`];
  for (const f of t.filas) L.push(f.pago ? `*${f.dia}* ${f.producto}: A cuenta ${soles(f.acuenta)} → Saldo ${soles(f.saldo)}`
    : `*${f.dia}* ${f.producto}${f.kg != null ? ` ${fmtCant(f.kg)} kg` : ''}${f.precio != null ? ` × ${soles(f.precio)}` : ''} = ${soles(f.monto)}${f.acuenta ? ` (pagado)` : ''} → Saldo ${soles(f.saldo)}`);
  L.push('', `*Saldo a la fecha: ${soles(t.final)}*`, '¡Gracias!');
  return L.join('\n');
}
async function enviarTablaProveedor(c) {
  const cli = esCuentaCliente(c), tel = enDirectorio(cli ? 'cliente' : 'proveedor', c.k)?.tel;
  try {
    const blob = await imagenTablaProveedor(c);
    const file = new File([blob], `cuenta-${claveNombre(c.nombre).replace(/\s+/g, '-')}.png`, {type: 'image/png'});
    if (navigator.canShare && navigator.canShare({files: [file]})) {
      await navigator.share({files: [file], text: `Hola ${c.nombre}, le envío el detalle de ${cli ? 'su' : 'mi'} cuenta. Saldo a la fecha: ${soles(detalleProveedor(c).final)}`});
      return;
    }
  } catch (e) { if (e && e.name === 'AbortError') return; }
  open(urlWhatsApp(tel, textoTablaProveedor(c)), '_blank');
}
function mensajeDeuda(c, proveedor) {
  const lineas = c.pendientes.map(({r, resta}) => {
    const det = r.items.map(i => `${num(i.cant) ? fmtCant(i.cant) + ' ' + i.u + ' ' : ''}${i.p}`).join(', ');
    const t = totalRec(r);
    return `• ${fechaCorta(r.fecha)}: ${det} — ${soles(t)}${resta < t - 0.005 ? ` (queda ${soles(resta)})` : ''}`;
  });
  return `Hola ${c.nombre}, le envío el detalle de ${proveedor ? 'lo que le debo' : 'su cuenta'}:\n${lineas.join('\n')}\n\n*Total pendiente: ${soles(c.saldo)}*\n¡Gracias!`;
}

/* ================= Productos ================= */
function guardarCatalogo(lista) {
  const c = S.recs.get('catalogo') || {id: 'catalogo', tipo: 'config'};
  saveRec({...c, del: false, productos: lista});
}
function abrirProducto(id) {
  const p = id ? productoPorId(id) : {id: '', nombre: '', cat: 'Pollo', unidad: 'kg', alias: ''};
  abrirHoja(`${cabHoja(id ? 'Editar producto' : 'Producto nuevo')}
    <label class="campo"><span>Nombre</span><input id="p-nombre" value="${esc(p.nombre)}" placeholder="Ej.: Pechuga" autocapitalize="sentences"></label>
    <label class="campo"><span>Tipo</span><select id="p-cat">${CATS.map(c => `<option ${c === p.cat ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
    <label class="campo"><span>Se vende por</span><select id="p-unidad"><option value="kg" ${p.unidad !== 'und' ? 'selected' : ''}>Kilo</option><option value="und" ${p.unidad === 'und' ? 'selected' : ''}>Unidad</option></select></label>
    <label class="campo"><span>Otros nombres (para la voz, separados por coma)</span><input id="p-alias" value="${esc(p.alias || '')}" placeholder="Ej.: filete, pechuguita"></label>
    <p class="error" id="form-error"></p>
    <button class="btn pri" data-act="prod-guardar" data-id="${esc(id)}">✓ Guardar</button>
    ${id ? `<div class="fila-btns"><button class="btn peligro" data-act="prod-ocultar" data-id="${esc(id)}">Quitar de la lista</button></div>
      <p class="ayuda">Quitarlo no borra las ventas ya registradas de este producto.</p>` : ''}`);
}

/* ================= Asistente por voz (preguntas paso a paso) =================
   Se abre desde el detalle de un cliente o proveedor. Hace una pregunta a la vez, la lee en voz alta,
   escucha la respuesta (o se toca una opción / se escribe) y al final muestra el resumen para guardar. */
let detenerVoz = null, W = null, wTurno = 0;
const wMudo = () => localStorage.getItem('voz-mudo') === '1';

function abrirAsistente(para) {
  W = {para, tipo: '', pago: '', items: [], monto: '', nuevoItem: false, listo: false, hist: [], msg: ''};
  pintarPaso(true);
}

/* Qué pregunta toca según lo que ya se sabe */
function pasoActual() {
  if (!W.tipo) return 'que';
  if (W.tipo === 'venta' || W.tipo === 'compra') {
    if (!W.items.length || W.nuevoItem) return 'producto';
    const i = W.items.findIndex(it => !(num(it.cant) > 0) || !(num(it.total) > 0));
    if (i >= 0) return !(num(W.items[i].cant) > 0) ? 'cant' : 'precio';
    if (!W.listo) return 'mas';
    if (!W.pago) return 'pagoCompra';
    return 'confirmar';
  }
  return num(W.monto) > 0 ? 'confirmar' : 'monto';
}
const itemPendiente = () => W.items.find(it => !(num(it.cant) > 0) || !(num(it.total) > 0)) || W.items[W.items.length - 1];
const uTxt = (it, n) => it.u === 'und' ? (n === 1 ? 'unidad' : 'unidades') : (n === 1 ? 'kilo' : 'kilos');
const cantTxt = it => { const n = num(it.cant); return n === 0.5 && it.u !== 'und' ? 'medio kilo' : `${fmtCant(n)} ${uTxt(it, n)}`; };
const solesVoz = n => { const e = Math.floor(r2(n)), c = Math.round((r2(n) - e) * 100); return c ? `${e} con ${c}` : `${e} soles`; };

function borradorAsistente() {
  const d = {id: null, tipo: W.tipo, fecha: hoyISO(), persona: W.para.nombre, nota: ''};
  if (W.items.length || W.tipo === 'venta' || W.tipo === 'compra') {
    d.pago = W.pago || 'contado';
    d.items = W.items.map(it => ({...it}));
  } else d.monto = r2(num(W.monto));
  return d;
}
function tituloAsistente() {
  return {venta: 'Fiado', compra: W.pago === 'credito' ? 'Compra a crédito' : W.pago ? 'Compra al contado' : 'Compra',
    cobro: 'Cobro', pago: 'Pago'}[W.tipo];
}

/* Cada paso: pregunta (pantalla y voz), opciones para tocar y cómo entender la respuesta */
const PASOS = {
  que: {
    preg: () => `¿Qué quieres anotar para ${W.para.nombre}?`,
    opciones: () => W.para.rol === 'cliente'
      ? [['📒 Se llevó fiado', 'fiado'], ['💰 Me pagó', 'cobro']]
      : [['🚚 Compra a crédito', 'credito'], ['💵 Compra al contado', 'contado'], ['🤝 Le pagué', 'pago']],
    elegir(v) {
      const cli = W.para.rol === 'cliente';
      if (cli) { if (v === 'cobro') W.tipo = 'cobro'; else { W.tipo = 'venta'; W.pago = 'credito'; } }
      else { if (v === 'pago') W.tipo = 'pago'; else { W.tipo = 'compra'; W.pago = v; } }
    },
    entender(t, raw) {
      const cli = W.para.rol === 'cliente', its = Voz.items(raw, catalogo());
      const esPago = /\b(pago|pague|pagaste|pagamos|pagado|cobr\w*|abon\w*|cancel\w*|dio|dejo|deposit\w*)\b/.test(t) && !its.length && !/\bcompr/.test(t);
      if (esPago) { this.elegir(cli ? 'cobro' : 'pago'); const n = numeroDe(t); if (n) W.monto = n; return true; }
      const contado = /\b(contado|efectivo|al toque)\b/.test(t), credito = /\b(credito|fiado|fiada|fio|fie|a cuenta|debe|debo|le debo|para pagar|despues)\b/.test(t);
      if (its.length || contado || credito || /\b(llev\w*|compr\w*|vend\w*|traj\w*|dej\w*|anot\w*|apunt\w*)\b/.test(t)) {
        if (cli) this.elegir('fiado');
        else { W.tipo = 'compra'; W.pago = contado ? 'contado' : credito ? 'credito' : ''; }
        agregarItems(its);
        return true;
      }
      return false;
    },
  },
  producto: {
    preg: () => W.items.length ? '¿Qué otro producto?' : W.tipo === 'venta' ? `¿Qué producto se llevó ${W.para.nombre}?` : '¿Qué producto compraste?',
    ayuda: 'Puedes decir todo junto, por ejemplo: «2 kilos de pechuga a 12».',
    opciones: () => catalogo().filter(p => !p.oculto).map(p => [p.nombre, p.id]),
    elegir(v) { const p = productoPorId(v); if (p) agregarItems([{pid: p.id, p: p.nombre, cat: p.cat, u: p.unidad || 'kg', cant: '', precio: '', total: ''}]); },
    entender(t, raw) { const its = Voz.items(raw, catalogo()); if (!its.length) return false; agregarItems(its); return true; },
  },
  cant: {
    preg: () => { const it = itemPendiente(); return it.u === 'und' ? `¿Cuántas unidades de ${it.p}?` : `¿Cuántos kilos de ${it.p}?`; },
    opciones: () => itemPendiente().u === 'und' ? [1, 2, 3, 4, 5, 6].map(n => [String(n), n]) : [['½ kilo', 0.5], ['1 kilo', 1], ['1½', 1.5], ['2', 2], ['3', 3], ['5', 5], ['10', 10]],
    teclado: 'decimal',
    elegir(v) { const it = itemPendiente(); it.cant = +v; completarItem(it); },
    entender(t) { const n = numeroDe(t); if (!n) return false; this.elegir(n); return true; },
  },
  precio: {
    preg: () => { const it = itemPendiente(); return it.u === 'und' ? `¿A cuánto cada ${it.p}?` : `¿A cuánto el kilo de ${it.p}?`; },
    ayuda: 'Si sabes el total, di por ejemplo «total 40».',
    opciones: () => { const it = itemPendiente(), u = ultimoPrecio(W.tipo, it.pid); return u ? [[`S/ ${fmtIn(u)} (última vez)`, u]] : []; },
    teclado: 'text',
    elegir(v) { const it = itemPendiente(); it.precio = +v; it.total = ''; completarItem(it); },
    entender(t) {
      const n = numeroDe(t); if (!n) return false;
      if (/\b(total|todo|en total|son|por todo)\b/.test(t)) { const it = itemPendiente(); it.total = n; it.precio = ''; completarItem(it); }
      else this.elegir(n);
      return true;
    },
  },
  mas: {
    preg: () => `¿${W.tipo === 'venta' ? 'Se llevó' : 'Compraste'} algo más?`,
    opciones: () => [['➕ Sí, otro producto', 'si'], ['✓ No, eso es todo', 'no']],
    elegir(v) { if (v === 'si') W.nuevoItem = true; else W.listo = true; },
    entender(t, raw) {
      const its = Voz.items(raw, catalogo());
      if (its.length) { agregarItems(its); return true; }
      if (/\b(no|nada|listo|ya|todo|eso|nomas|solo|termin\w*)\b/.test(t)) { this.elegir('no'); return true; }
      if (/\b(si|claro|otro|otra|tambien|mas|ademas|falta)\b/.test(t)) { this.elegir('si'); return true; }
      return false;
    },
  },
  pagoCompra: {
    preg: () => `¿Le pagaste al contado a ${W.para.nombre} o quedó a crédito?`,
    opciones: () => [['💵 Al contado', 'contado'], ['📒 A crédito (le debo)', 'credito']],
    elegir(v) { W.pago = v; },
    entender(t) {
      if (/\b(contado|efectivo|pague|pagado|ya)\b/.test(t)) { W.pago = 'contado'; return true; }
      if (/\b(credito|debo|deuda|fiado|despues|cuenta|no)\b/.test(t)) { W.pago = 'credito'; return true; }
      return false;
    },
  },
  monto: {
    preg: () => W.tipo === 'cobro' ? `¿Cuánto te pagó ${W.para.nombre}?` : `¿Cuánto le pagaste a ${W.para.nombre}?`,
    ayuda: () => { const s = saldoDe(W.tipo === 'cobro' ? 'cobrar' : 'pagar', W.para.nombre); return s > 0 ? `${W.tipo === 'cobro' ? 'Debe' : 'Le debes'} ${soles(s)}.` : ''; },
    opciones: () => { const s = saldoDe(W.tipo === 'cobro' ? 'cobrar' : 'pagar', W.para.nombre); return s > 0 ? [[`Todo (${soles(s)})`, s]] : []; },
    teclado: 'decimal',
    elegir(v) { W.monto = r2(+v); },
    entender(t) {
      const n = numeroDe(t);
      if (n) { this.elegir(n); return true; }
      const s = saldoDe(W.tipo === 'cobro' ? 'cobrar' : 'pagar', W.para.nombre);
      if (s > 0 && /\b(todo|toda|completo|completa|total|lo que debe|lo que le debo)\b/.test(t)) { this.elegir(s); return true; }
      return false;
    },
  },
  confirmar: {
    preg: () => '¿Lo guardo?',
    opciones: () => [],
    entender(t) {
      if (/\b(si|guarda\w*|ok|okey|dale|listo|correcto|esta bien|bien|ya)\b/.test(t) && !/\bno\b/.test(t)) { guardarAsistente(); return 'fin'; }
      if (/\b(no|corrig\w*|cambi\w*|mal|edit\w*)\b/.test(t)) { corregirAsistente(); return 'fin'; }
      return false;
    },
  },
};

function agregarItems(its) {
  its.forEach(it => {
    if (it.pid && !num(it.precio) && !num(it.total)) { /* se pregunta luego */ }
    completarItem(it);
    W.items.push(it);
  });
  if (its.length) W.nuevoItem = false;
}
function completarItem(it) {
  const c = num(it.cant), p = num(it.precio), t = num(it.total);
  if (c > 0 && p > 0) it.total = r2(c * p);
  else if (c > 0 && t > 0) it.precio = r2(t / c);
}
function numeroDe(t) {
  const m = Voz._numeros(t).match(/\d+(?:\.\d+)?/);
  return m ? +m[0] : 0;
}

/* Resumen de lo anotado hasta ahora (texto para la pantalla y para leer en voz alta) */
function resumenAsistente(paraVoz) {
  if (!W.tipo) return '';
  if (W.tipo === 'cobro' || W.tipo === 'pago') return num(W.monto) ? (paraVoz ? `${W.tipo === 'cobro' ? 'Cobro' : 'Pago'} de ${solesVoz(W.monto)}` : soles(W.monto)) : '';
  const listos = W.items.filter(it => num(it.cant) > 0 && num(it.total) > 0);
  if (paraVoz) return listos.map(it => `${cantTxt(it)} de ${it.p}, ${solesVoz(it.total)}`).join('; ');
  return listos.map(it => `<div class="w-item"><span>${fmtCant(num(it.cant))} ${it.u} ${esc(it.p)} <small>× ${soles(it.precio)}</small></span><b>${soles(it.total)}</b></div>`).join('');
}

function pintarPaso(hablar) {
  if (!W) return;
  const paso = pasoActual(), P = PASOS[paso], turno = ++wTurno;
  if (detenerVoz) { detenerVoz(); detenerVoz = null; }
  const ops = P.opciones(), ayuda = typeof P.ayuda === 'function' ? P.ayuda() : P.ayuda || '';
  const conItems = W.tipo === 'venta' || W.tipo === 'compra';
  const total = conItems ? r2(W.items.reduce((a, i) => a + num(i.total), 0)) : num(W.monto);
  const res = resumenAsistente(false);
  let h = `${cabHoja(`🎤 ${esc(W.para.nombre)}`)}`;
  if (W.tipo) h += `<div class="w-resumen"><b>${esc(tituloAsistente())}</b>${conItems ? res : ''}
    ${total > 0 ? `<div class="w-item w-total"><span>Total</span><b>${soles(total)}</b></div>` : ''}</div>`;
  if (paso === 'confirmar') {
    h += `<div class="w-preg">¿Lo guardo?</div>
      <div class="w-resp" style="justify-content:center"><button class="mic chico" id="mic" data-act="w-mic" aria-label="Responder hablando">🎤</button></div>
      <p class="ayuda" id="voz-estado" style="text-align:center;font-weight:600;min-height:1.3em">${esc(W.msg || 'Di «sí» para guardar o «corregir» para cambiar algo.')}</p>
      <p class="error" id="form-error"></p>
      <button class="btn pri" data-act="w-guardar">✓ Sí, guardar</button>
      <div class="fila-btns"><button class="btn" data-act="w-corregir">✏️ Corregir</button><button class="btn" data-act="w-atras">‹ Atrás</button></div>`;
  } else {
    h += `<div class="w-preg">${esc(P.preg())}</div>
      ${ayuda ? `<p class="ayuda" style="text-align:center;margin-top:2px">${esc(ayuda)}</p>` : ''}
      ${ops.length ? `<div class="chips wrap">${ops.map(([l, v]) => `<button class="chip" data-act="w-op" data-v="${esc(String(v))}">${esc(l)}</button>`).join('')}</div>` : ''}
      <div class="w-resp">
        <button class="mic chico" id="mic" data-act="w-mic" aria-label="Responder hablando">🎤</button>
        <input id="w-texto" inputmode="${P.teclado === 'decimal' ? 'decimal' : 'text'}" placeholder="${P.teclado === 'decimal' ? 'Escribe el número' : 'O escribe aquí'}" autocomplete="off">
        <button class="btn pri" data-act="w-ok" aria-label="Siguiente">›</button>
      </div>
      <p class="ayuda" id="voz-estado" style="text-align:center;font-weight:600;min-height:1.3em">${esc(W.msg || '')}</p>
      ${W.hist.length ? `<button class="btn" data-act="w-atras">‹ Atrás</button>` : ''}`;
  }
  h += `<p class="ayuda" style="text-align:center"><button class="link" data-act="w-mudo">${wMudo() ? '🔇 Activar la voz que lee las preguntas' : '🔊 Silenciar la voz que lee las preguntas'}</button></p>`;
  abrirHoja(h);
  W.msg = '';
  if (!hablar) return;
  let texto = paso === 'confirmar' ? `${tituloAsistente()}: ${resumenAsistente(true)}. Total ${solesVoz(total)}. ¿Lo guardo?` : P.preg();
  if (W._decirAntes) { texto = W._decirAntes + ' ' + texto; W._decirAntes = ''; }
  decir(texto, () => { if (turno === wTurno && W && Voz.soportado) escucharAsistente(); });
}

/* Lee en voz alta y luego llama a «luego» (una sola vez, aunque el celular no avise el final) */
function decir(texto, luego) {
  let hecho = false; const fin = () => { if (!hecho) { hecho = true; luego && luego(); } };
  if (wMudo() || !window.speechSynthesis || !window.SpeechSynthesisUtterance) { setTimeout(fin, 150); return; }
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(texto);
    const vs = speechSynthesis.getVoices(), v = vs.find(x => /^es[-_](PE|419|US|MX)/i.test(x.lang)) || vs.find(x => /^es/i.test(x.lang));
    if (v) u.voice = v; u.lang = v ? v.lang : 'es-PE'; u.rate = 1.05;
    u.onend = () => setTimeout(fin, 250); u.onerror = fin;
    speechSynthesis.speak(u);
    setTimeout(fin, 1500 + texto.length * 85);   // por si el celular no avisa que terminó
  } catch (e) { fin(); }
}
function callarAsistente() {
  wTurno++;
  try { window.speechSynthesis && speechSynthesis.cancel(); } catch (e) {}
  if (detenerVoz) { detenerVoz(); detenerVoz = null; }
}

function escucharAsistente() {
  if (detenerVoz) { detenerVoz(); detenerVoz = null; return; }
  const mic = $('#mic'), est = $('#voz-estado'), ta = $('#w-texto');
  if (!mic || !W) return;
  try { window.speechSynthesis && speechSynthesis.cancel(); } catch (e) {}
  mic.classList.add('on'); est.textContent = 'Te escucho…';
  detenerVoz = Voz.escuchar({
    onParcial: t => { if ($('#w-texto')) ta.value = t; },
    onFinal: t => { if ($('#w-texto')) { ta.value = t; responderAsistente(t); } },
    onError: err => {
      const msg = {'not-allowed': 'Permite el uso del micrófono para esta app.', 'no-speech': 'No te escuché. Toca 🎤 o elige una opción.',
        'network': 'La voz necesita internet. Elige una opción o escríbelo.', 'no-soportado': 'Este celular no reconoce voz. Escríbelo.'}[err] || 'No se pudo escuchar. Toca 🎤 otra vez.';
      if ($('#voz-estado')) $('#voz-estado').textContent = msg;
    },
    onFin: () => { detenerVoz = null; $('#mic')?.classList.remove('on'); const e2 = $('#voz-estado'); if (e2 && e2.textContent === 'Te escucho…') e2.textContent = ''; },
  });
}

function guardarHist() { const {hist, ...rest} = W; W.hist.push(JSON.stringify(rest)); }
function responderAsistente(raw) {
  if (!W) return;
  const texto = (raw || '').trim();
  if (!texto) { toast('Di o escribe la respuesta, o elige una opción'); return; }
  const paso = pasoActual(), P = PASOS[paso];
  const t = Voz._numeros(texto);
  const antes = JSON.stringify({...W, hist: 0});
  guardarHist();
  const r = P.entender.call(P, t, texto);
  if (r === 'fin') return;
  if (!r) {
    W.hist.pop();
    W.msg = `No entendí «${texto}». Elige una opción o dilo de otra forma.`;
    W._decirAntes = 'No te entendí.';
    pintarPaso(true);
    return;
  }
  if (antes === JSON.stringify({...W, hist: 0})) W.hist.pop();
  pintarPaso(true);
}
function elegirAsistente(v) {
  if (!W) return;
  const P = PASOS[pasoActual()];
  guardarHist();
  P.elegir.call(P, isNaN(+v) || v === '' ? v : +v);
  pintarPaso(true);
}
function atrasAsistente() {
  if (!W || !W.hist.length) return;
  const prev = JSON.parse(W.hist.pop());
  W = {...prev, hist: W.hist};
  pintarPaso(true);
}
function guardarAsistente() {
  callarAsistente();
  F = JSON.parse(JSON.stringify(borradorAsistente()));
  W = null;
  guardarForm();
}

function corregirAsistente() {
  callarAsistente();
  const d = borradorAsistente(); W = null;
  abrirForm(d);
}

/* ================= Exportar y respaldo ================= */
/* Datos de ejemplo (llevan demo: true): se pueden borrar todos juntos sin tocar los registros reales. */
const nDemo = () => [...S.recs.values()].filter(r => r.demo && !r.del).length;
/* Borrar todo para empezar de cero. Los productos se quedan. Con sincronización, el borrado llega a los demás celulares. */
const nRegistros = () => [...S.recs.values()].filter(r => !r.del && r.tipo !== 'config').length;
async function borrarTodo(conPersonas) {
  const now = Date.now(), cambios = [];
  for (const r of S.recs.values()) {
    if (r.del || r.id === 'catalogo' || (r.id === 'personas' && !conPersonas)) continue;
    const x = {...r, del: true, act: now, pend: 1}; S.recs.set(r.id, x); cambios.push(x);
  }
  await DB.putMany(cambios); render(); programarSync(300);
  toast(`Registros borrados: ${cambios.length} ✓`, 3500);
}
async function borrarDemo() {
  const now = Date.now(), cambios = [];
  for (const r of S.recs.values()) if (r.demo && !r.del) { const x = {...r, del: true, act: now, pend: 1}; S.recs.set(r.id, x); cambios.push(x); }
  await DB.putMany(cambios); render(); programarSync();
  toast(`Datos de ejemplo borrados: ${cambios.length} ✓`);
}
async function entregarArchivo(nombre, contenido, mime) {
  const blob = new Blob([contenido], {type: mime});
  const file = new File([blob], nombre, {type: mime});
  if (navigator.canShare && navigator.canShare({files: [file]})) {
    try { await navigator.share({files: [file], title: nombre}); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = nombre;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
}
function csv(recs) {
  const filas = [['Fecha', 'Tipo', 'Cliente / Proveedor', 'Producto', 'Tipo de carne', 'Cantidad', 'Unidad', 'Precio unitario', 'Total', 'Concepto', 'Nota', 'Registrado por']];
  recs.slice().sort((a, b) => a.fecha.localeCompare(b.fecha) || (a.creado || 0) - (b.creado || 0)).forEach(r => {
    const etq = etiquetaRec(r)[0];
    if (r.items) r.items.forEach(i => filas.push([r.fecha, etq, r.persona, i.p, i.cat, i.cant || '', i.u, i.precio || '', i.total, '', r.nota, r.autor]));
    else filas.push([r.fecha, etq, r.persona, '', '', '', '', '', r.monto, r.concepto || '', r.nota, r.autor]);
  });
  return '﻿' + filas.map(f => f.map(c => { const s = String(c ?? ''); return /[",;\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }).join(',')).join('\r\n');
}
async function restaurar(file) {
  try {
    const j = JSON.parse(await file.text());
    const regs = Array.isArray(j) ? j : j.registros;
    if (!Array.isArray(regs)) throw new Error('formato');
    let n = 0, igual = 0; const cambios = [], ahora = Date.now();
    // Un archivo de datos de ejemplo reemplaza todos los datos de ejemplo anteriores: los que no vienen en el archivo se borran
    // (cada versión numera sus registros distinto y los sobrantes descuadraban la caja).
    if (regs.some(r => r && r.demo)) {
      const ids = new Set(regs.map(r => r && r.id));
      for (const cur of S.recs.values()) if (cur.demo && !cur.del && !ids.has(cur.id)) { const x = {...cur, del: true, act: ahora, pend: 1}; S.recs.set(cur.id, x); cambios.push(x); }
    }
    for (const r of regs) {
      if (!r || !r.id || !r.tipo) continue;
      const cur = S.recs.get(r.id);
      /* Los datos de ejemplo siempre reemplazan a los anteriores (aunque se hayan borrado). */
      const demo = r.demo && (!cur || cur.demo);
      if (!cur || demo || (r.act || 0) > (cur.act || 0)) {
        const x = {...r, pend: 1, ...(demo && cur ? {act: ahora} : {})}; S.recs.set(r.id, x); cambios.push(x); n++;
      } else igual++;
    }
    await DB.putMany(cambios); render(); programarSync();
    toast(`Copia restaurada: ${n} registros` + (igual ? ` (${igual} ya estaban)` : ''), 3500);
  } catch (e) { toast('Ese archivo no es una copia válida del cuaderno', 3500); }
}

/* ================= Sincronización con Google Sheets ================= */
let syncTimer = null, sincronizando = false;
function programarSync(ms = 2500) { clearTimeout(syncTimer); if (S.cfg.syncUrl) syncTimer = setTimeout(() => sincronizar(), ms); }
async function sincronizar(manual) {
  if (!S.cfg.syncUrl) { if (manual) { toast('Configura la sincronización en Ajustes'); S.view = 'ajustes'; render(); } return; }
  if (sincronizando) return;
  if (!navigator.onLine) { pintarSync(); if (manual) toast('Sin internet. Se subirá cuando vuelva la señal.'); return; }
  sincronizando = true; S.syncEstado = 'syncing'; pintarSync();
  try {
    const pend = [...S.recs.values()].filter(r => r.pend);
    const envio = pend.map(({pend: _p, ...r}) => r);
    const resp = await fetch(S.cfg.syncUrl, {method: 'POST', body: JSON.stringify({clave: S.cfg.syncKey, desde: S.cfg.lastSts || 0, registros: envio})});
    const txt = await resp.text(); let j;
    try { j = JSON.parse(txt); } catch (e) { throw new Error('La dirección no responde como se espera. Revisa la URL y que el acceso sea "Cualquier persona".'); }
    if (!j.ok) throw new Error(j.error || 'Error en la hoja de Google');
    const cambios = [];
    for (const r of pend) { const cur = S.recs.get(r.id); if (cur && cur.act === r.act) { cur.pend = 0; cambios.push(cur); } }
    let llegaron = 0;
    for (const r of j.registros || []) {
      const cur = S.recs.get(r.id);
      if (!cur || (!cur.pend && (r.act || 0) >= (cur.act || 0)) || (cur.pend && (r.act || 0) > (cur.act || 0))) {
        const x = {...r, pend: 0}; S.recs.set(r.id, x); cambios.push(x);
        if (!cur || cur.act !== r.act) llegaron++;
      }
    }
    await DB.putMany(cambios);
    S.cfg.lastSts = j.ahora; S.cfg.lastSyncAt = Date.now(); await guardarCfg();
    S.syncEstado = 'ok'; S.syncError = '';
    if (llegaron && $('#hoja').hidden) render(); else if (S.view === 'ajustes' && manual) render(); else pintarSync();
    if (manual) toast(llegaron ? `Sincronizado ✓ · ${llegaron} registros nuevos` : 'Sincronizado ✓');
  } catch (e) {
    S.syncEstado = 'error'; S.syncError = e.message === 'Failed to fetch' ? 'No se pudo conectar con la hoja de Google.' : e.message;
    pintarSync(); if (manual) { toast('No se pudo sincronizar', 3000); if (S.view === 'ajustes') render(); }
  } finally { sincronizando = false; if (pendientes() && S.syncEstado === 'ok') programarSync(1000); }
}

/* ================= Acciones (clics) ================= */
const ACC = {
  nav: d => { S.view = d.v; if (d.v === 'movs' && !S._diaFijado) S.dia = hoyISO(); render(); scrollTo(0, 0); },
  nuevo: d => { const dr = nuevoDraft(d.t); if (d.persona) dr.persona = d.persona; abrirForm(dr); },
  editar: d => { const r = S.recs.get(d.id); if (!r) return; if (esDeudaAnt(r)) abrirDeudaAnterior(r); else abrirForm(r); },
  'ir-cuentas': d => { S.view = 'cuentas'; S.cuentasTab = d.v; render(); scrollTo(0, 0); },
  'deuda-guardar': d => { const r = S.recs.get(d.id); if (!r) return; const m = r2(num($('#da-monto').value)), f = $('#da-fecha').value || r.fecha;
    if (!(m > 0)) return errorForm('Escribe el monto de la deuda.');
    saveRec(recDeudaAnt(r.tipo === 'venta', r.persona, m, f > hoyISO() ? hoyISO() : f, r)); cerrarHoja(); toast('Deuda anterior guardada ✓'); },
  'deuda-borrar': d => { const r = S.recs.get(d.id); if (r) { saveRec({...r, del: true}); cerrarHoja(); toast('Borrado'); } },
  cerrar: () => cerrarHoja(),
  voz: d => abrirAsistente({nombre: d.persona, rol: d.rol}),
  'w-mic': () => escucharAsistente(),
  'w-ok': () => responderAsistente($('#w-texto')?.value),
  'w-op': d => elegirAsistente(d.v),
  'w-atras': () => atrasAsistente(),
  'w-guardar': () => guardarAsistente(),
  'w-corregir': () => corregirAsistente(),
  'w-mudo': () => { localStorage.setItem('voz-mudo', wMudo() ? '0' : '1'); if (!wMudo()) pintarPaso(true); else { callarAsistente(); pintarPaso(false); } },
  'set-tipo': d => cambiarTipo(d.v),
  'set-pago': d => { F.pago = d.v; repintarForm(); },
  'add-item': () => { F.items.push(itemVacio()); repintarForm(); const c = $('#hoja .hoja-cont'); c.scrollTop = c.scrollHeight; },
  'quitar-item': d => { F.items.splice(+d.i, 1); repintarForm(); },
  'elegir-persona': d => { F.persona = d.n; repintarForm(); },
  'monto-todo': d => { F.monto = d.m; repintarForm(); },
  guardar: () => guardarForm(),
  eliminar: () => {
    if (!confirm('¿Eliminar este registro? Se quitará también de las cuentas y reportes.')) return;
    const r = S.recs.get(F.id); if (r) saveRec({...r, del: true});
    cerrarHoja(); toast('Registro eliminado');
  },
  dia: d => { const n = addDays(S.dia, +d.n); if (n <= hoyISO()) { S.dia = n; render(); } },
  'cuentas-tab': d => { S.cuentasTab = d.v; render(); },
  'comp-tab': d => { S.compTab = d.v; render(); },
  'comp-met': d => { S.compMet = d.v; render(); },
  'avance-p': d => { S.avance = d.v; render(); },
  cuenta: d => abrirCuenta(d.clase || S.cuentasTab, d.k),
  whatsapp: d => { const prov = d.clase === 'pagar', c = cuentas(prov ? 'pagar' : 'cobrar').find(x => x.k === d.k);
    if (!c) return;
    enviarTablaProveedor(c); },
  'items-toggle': (d, el) => {
    const abierto = !S.itemsAbiertos.has(d.id);
    if (abierto) S.itemsAbiertos.add(d.id); else S.itemsAbiertos.delete(d.id);
    el.closest('.rec')?.classList.toggle('abierto', abierto);
  },
  'persona-nueva': d => abrirPersonaNueva(d.rol),
  'persona-guardar': d => guardarPersonaNueva(d.rol),
  'wa-pagos': d => {
    const c = cuentas(d.cli ? 'cobrar' : 'pagar').find(x => x.k === d.k); if (!c) return;
    pagosTabla(c); S.waPagos[claveTabla(c)] = +d.n; localStorage.setItem('waPagos', JSON.stringify(S.waPagos));
    const box = $('#wa-caja'); if (box) box.innerHTML = htmlTablaProveedor(c);
  },
  'persona-editar': d => { S.editPend = null; abrirEditarPersona(d.rol, d.k); },
  'persona-editar-guardar': d => guardarEditarPersona(d.rol, d.k, false),
  'persona-juntar': d => guardarEditarPersona(d.rol, d.k, true),
  'persona-quitar': d => {
    const r = S.recs.get('personas'); if (!r) return;
    saveRec({...r, lista: directorio().filter(p => !(p.rol === d.rol && norm(p.nombre) === d.k))});
    cerrarHoja(); toast('Quitado de la lista');
  },
  periodo: d => { if (d.p === 'otro' && S.periodo !== 'otro') S.rango = rangoPeriodo(S.periodo); S.periodo = d.p; render(); },
  exportar: d => {
    let recs = activos(), nombre = 'cuaderno-puesto-todo.csv';
    if (d.rango) { const [a, b] = S.rango; recs = recs.filter(r => r.fecha >= a && r.fecha <= b); nombre = `cuaderno-puesto_${a}_a_${b}.csv`; }
    if (!recs.length) return toast('No hay registros para exportar');
    entregarArchivo(nombre, csv(recs), 'text/csv');
  },
  respaldo: () => entregarArchivo(`respaldo-cuaderno-${hoyISO()}.json`,
    JSON.stringify({app: 'cuaderno-puesto', version: VERSION, exportado: new Date().toISOString(), registros: [...S.recs.values()].map(({pend, ...r}) => r)}), 'application/json'),
  restaurar: () => $('#archivo-restaurar').click(),
  'demo-borrar': () => abrirHoja(`${cabHoja('Borrar datos de ejemplo')}
    <p class="ayuda" style="font-size:15px">Se borrarán <b>${nDemo()} registros inventados</b> para probar la app. Los registros reales de tu cuaderno no se tocan.</p>
    <button class="btn peligro" data-act="demo-borrar-ok">🧹 Sí, borrar los datos de ejemplo</button>
    <div class="fila-btns"><button class="btn" data-act="cerrar">Cancelar</button></div>`),
  'demo-borrar-ok': () => { cerrarHoja(); borrarDemo(); },
  'todo-borrar': () => abrirHoja(`${cabHoja('Borrar todos los registros')}
    <p class="ayuda" style="font-size:15px;margin-top:0">Se borran <b>${nRegistros()} registros</b>: fiados, cobros, compras y pagos.</p>
    ${S.cfg.syncUrl ? '<p class="ayuda" style="font-size:15px">⚠️ También se borran en <b>todos los celulares sincronizados</b> y en la hoja de Google.</p>' : ''}
    <p class="ayuda">La lista de productos se mantiene.</p>
    <label class="campo" style="display:flex;gap:10px;align-items:center"><input type="checkbox" id="bt-personas" checked style="width:22px;height:22px"><span style="margin:0">También borrar la lista de clientes y proveedores</span></label>
    <div class="fila-btns"><button class="btn" data-act="respaldo">💾 Guardar una copia antes</button></div>
    <label class="campo"><span>Para confirmar, escribe BORRAR</span><input id="bt-conf" autocomplete="off" autocapitalize="characters" placeholder="BORRAR"></label>
    <p class="error" id="form-error"></p>
    <button class="btn peligro" style="width:100%" data-act="todo-borrar-ok">🗑️ Sí, borrar todo</button>`),
  'todo-borrar-ok': () => {
    if (($('#bt-conf')?.value || '').trim().toUpperCase() !== 'BORRAR') return errorForm('Escribe BORRAR para confirmar.');
    const conPersonas = $('#bt-personas')?.checked; cerrarHoja(); borrarTodo(conPersonas);
  },
  'guardar-autor': () => { S.cfg.autor = $('#cfg-autor').value.trim(); guardarCfg(); toast('Nombre guardado ✓'); },
  'guardar-sync': () => {
    const url = $('#cfg-url').value.trim(), clave = $('#cfg-clave').value.trim();
    if (url && !/^https:\/\/script\.google(usercontent)?\.com\//.test(url)) { toast('La dirección debe empezar con https://script.google.com/', 3500); return; }
    if (url !== S.cfg.syncUrl) S.cfg.lastSts = 0;
    S.cfg.syncUrl = url; S.cfg.syncKey = clave; S.syncError = ''; guardarCfg();
    if (url) { [...S.recs.values()].forEach(r => { r.pend = 1; }); DB.putMany([...S.recs.values()]); sincronizar(true); }
    else { S.syncEstado = 'idle'; render(); toast('Sincronización desactivada'); }
  },
  'sync-ahora': () => sincronizar(true),
  'prod-editar': d => abrirProducto(d.id),
  'prod-guardar': d => {
    const nombre = $('#p-nombre').value.trim(); if (!nombre) return errorForm('Escribe el nombre.');
    const lista = catalogo().map(p => ({...p}));
    if (lista.some(p => !p.oculto && p.id !== d.id && norm(p.nombre) === norm(nombre))) return errorForm('Ya existe un producto con ese nombre.');
    const datos = {nombre, cat: $('#p-cat').value, unidad: $('#p-unidad').value, alias: $('#p-alias').value.trim()};
    if (d.id) Object.assign(lista.find(p => p.id === d.id), datos); else lista.push({id: 'p-' + uid(), ...datos});
    guardarCatalogo(lista); cerrarHoja(); toast('Producto guardado ✓');
  },
  'prod-ocultar': d => {
    if (!confirm('¿Quitar este producto de la lista?')) return;
    guardarCatalogo(catalogo().map(p => p.id === d.id ? {...p, oculto: true} : p)); cerrarHoja();
  },
  instalar: async () => { const p = S.instalable; if (!p) return; p.prompt(); await p.userChoice; S.instalable = null; render(); },
  'bienvenida-ok': () => { S.cfg.autor = ($('#b-autor').value || '').trim(); guardarCfg(); cerrarHoja(); },
};
document.addEventListener('click', e => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const fn = ACC[b.dataset.act]; if (fn) { e.preventDefault(); fn(b.dataset, b); }
});

/* ================= Inicio ================= */
addEventListener('beforeinstallprompt', e => { e.preventDefault(); S.instalable = e; if (S.view === 'inicio') render(); });
addEventListener('appinstalled', () => { S.instalable = null; render(); });

(async function init() {
  try {
    await DB.open();
    (await DB.all()).forEach(r => S.recs.set(r.id, r));
    S.cfg = {...S.cfg, ...((await DB.get('cfg')) || {})};
  } catch (e) {
    $('#vista').innerHTML = '<div class="vacio">No se pudo abrir el almacenamiento del celular. Revisa que no estés en modo incógnito.</div>';
    return;
  }
  render();
  if (!S.cfg.autor) abrirHoja(`${cabHoja('¡Bienvenida!')}
    <p>Aquí se llevan las cuentas de clientes y proveedores: fiados, cobros, compras y pagos.</p>
    <label class="campo"><span>¿Quién usa este celular?</span><input id="b-autor" placeholder="Ej.: Mamá" autocapitalize="words"></label>
    <button class="btn pri" data-act="bienvenida-ok">Empezar</button>`);
  // En el celular el service worker permite abrir la app sin internet; en pruebas locales se omite para ver siempre lo último.
  if ('serviceWorker' in navigator && location.hostname !== 'localhost') {
    // Cuando llega una versión nueva, recargar una vez para verla de inmediato.
    const habia = !!navigator.serviceWorker.controller; let recargado = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (habia && !recargado) { recargado = true; location.reload(); } });
    navigator.serviceWorker.register('sw.js', {updateViaCache: 'none'}).then(r => r.update()).catch(() => {});
  }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  sincronizar();
  setInterval(() => { if (document.visibilityState === 'visible') sincronizar(); }, 60000);
  addEventListener('online', () => sincronizar());
  addEventListener('offline', pintarSync);
  let ultimoDia = hoyISO();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (hoyISO() !== ultimoDia) { ultimoDia = hoyISO(); S.dia = ultimoDia; if ($('#hoja').hidden) render(); }
    sincronizar();
  });
})();

/* En el asistente de voz, «Enter» en el teclado = Siguiente */
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.id === 'w-texto') { e.preventDefault(); responderAsistente(e.target.value); }
});
