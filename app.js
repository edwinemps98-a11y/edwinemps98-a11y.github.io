/* Cuaderno del Puesto — ventas, compras, gastos y fiados de un puesto de pollo y res.
   Todo se guarda en el celular (IndexedDB) y, si se configura, se sincroniza con Google Sheets. */
'use strict';

const VERSION = '1.16.0';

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
  cerrados: {}, itemsAbiertos: new Set(), cuadernoTab: 'dia',
  recs: new Map(),
  cfg: {autor: '', syncUrl: '', syncKey: '', lastSts: 0, lastSyncAt: 0},
  view: 'inicio', dia: hoyISO(), cuentasTab: 'cobrar', periodo: 'semana', rango: null,
  syncEstado: 'idle', syncError: '', instalable: null,
};
const guardarCfg = () => DB.set('cfg', S.cfg);

const TIPOS = {
  venta:  {label: 'Venta', ent: true, rol: 'cliente'},
  compra: {label: 'Compra', ent: false, rol: 'proveedor'},
  gasto:  {label: 'Gasto', ent: false, rol: null},
  cobro:  {label: 'Cobro', ent: true, rol: 'cliente'},
  pago:   {label: 'Pago a proveedor', ent: false, rol: 'proveedor'},
  ahorro: {label: 'Ahorro', ent: false, rol: null},   // mov: 'pasar' (sale de la caja a ahorros) o 'sacar' (vuelve a la caja)
};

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
const GASTOS_COMUNES = ['Bolsas', 'Hielo', 'Transporte / pasaje', 'Alquiler del puesto', 'Luz', 'Agua', 'Gas', 'Limpieza', 'Comida', 'Herramientas', 'Pagos municipales', 'Faltante de caja', 'Retiro para la casa', 'Otros'];

/* ================= Datos y cálculos ================= */
const activos = () => [...S.recs.values()].filter(r => !r.del && TIPOS[r.tipo]);
const totalRec = r => r.items ? r2(r.items.reduce((a, i) => a + num(i.total), 0)) : r2(num(r.monto));
const ordenDesc = (a, b) => b.fecha.localeCompare(a.fecha) || (b.creado || 0) - (a.creado || 0);
const pendientes = () => [...S.recs.values()].filter(r => r.pend).length;

function catalogo() {
  const c = S.recs.get('catalogo');
  return (c && !c.del && Array.isArray(c.productos)) ? c.productos : DEFAULT_PRODUCTOS;
}
const productoPorId = id => catalogo().find(p => p.id === id);

function etiquetaRec(r) {
  if (r.tipo === 'venta') return r.pago === 'credito' ? ['Fiado', 'fiado'] : ['Venta', 'venta'];
  if (r.tipo === 'compra') return r.pago === 'credito' ? ['Compra a crédito', 'credito'] : ['Compra', 'compra'];
  if (r.tipo === 'ahorro') return r.mov === 'sacar' ? ['De ahorros', 'ahorro'] : ['A ahorros', 'ahorro'];
  return [TIPOS[r.tipo].label, r.tipo];
}

/* Deuda anterior: lo que ya se debía (o ya te debían) antes de usar la app. Solo cuenta para el saldo:
   no es compra ni venta del día, no entra en reportes, ganancia ni caja. */
const esDeudaAnt = r => r.origen === 'saldo-inicial';
function resumen(a, b) {
  const o = {ventas: 0, ventasContado: 0, ventasFiado: 0, compras: 0, comprasContado: 0, comprasCredito: 0, gastos: 0, cobros: 0, pagos: 0, ahorro: 0, deAhorro: 0};
  for (const r of activos()) {
    if (r.fecha < a || r.fecha > b || esDeudaAnt(r)) continue;
    const t = totalRec(r);
    if (r.tipo === 'venta') { o.ventas += t; if (r.pago === 'credito') o.ventasFiado += t; else o.ventasContado += t; }
    else if (r.tipo === 'compra') { o.compras += t; if (r.pago === 'credito') o.comprasCredito += t; else o.comprasContado += t; }
    else if (r.tipo === 'gasto') o.gastos += t;
    else if (r.tipo === 'cobro') o.cobros += t;
    else if (r.tipo === 'pago') o.pagos += t;
    else if (r.tipo === 'ahorro') { if (r.mov === 'sacar') o.deAhorro += t; else o.ahorro += t; }
  }
  // Pasar plata a ahorros no es gasto: no cambia la ganancia, solo dónde está la plata.
  o.caja = o.ventasContado + o.cobros - o.comprasContado - o.pagos - o.gastos;
  o.resultado = o.ventas - o.compras - o.gastos;
  for (const k in o) o[k] = r2(o[k]);
  return o;
}

/* ================= Caja diaria =================
   Dinero al empezar + lo que entró − lo que salió = lo que debería haber al cerrar.
   "Al empezar" se toma del cierre del día anterior, salvo que se escriba a mano.
   Cada día con caja anotada se guarda como registro {id:'caja-AAAA-MM-DD', tipo:'caja', inicial, contado}. */
const gastoDifCaja = d => activos().find(r => r.tipo === 'gasto' && r.origen === 'caja-dif' && r.fecha === d);
/* Ventas al contado calculadas al cerrar la caja (lo que sobra al contar = lo que se vendió sin anotar). */
const ventasDiaRec = d => activos().find(r => r.tipo === 'venta' && r.origen === 'caja-ventas' && r.fecha === d);
function anotarVentasDia(d, semanal) {
  const c = cajaDelDia(d);
  if (!(c.dif > 0.004)) return 0;
  const v = ventasDiaRec(d);
  const total = r2((v ? totalRec(v) : 0) + c.dif);
  const sem = semanal || (v && v.items?.[0]?.pid === 'ventas-semana');
  const item = sem ? {pid: 'ventas-semana', p: 'Ventas de la semana', cat: 'Otro', u: 'und', cant: '', precio: '', total}
    : {pid: 'ventas-dia', p: 'Ventas del día', cat: 'Otro', u: 'und', cant: '', precio: '', total};
  const nota = sem ? `Ventas al contado del ${fechaCorta(lunesDe(d))} al ${fechaCorta(d)}, calculadas al cerrar la semana` : 'Calculado al cerrar la caja';
  saveRec(v ? {...v, items: [item], nota} : {id: uid(), tipo: 'venta', fecha: d, persona: '', pago: 'contado', items: [item], origen: 'caja-ventas',
    nota, creado: d === hoyISO() ? Date.now() : parseISO(d).getTime() + 20 * 3600e3});
  return c.dif;
}

/* ================= Cierre semanal (lunes a domingo) =================
   Se cuenta la plata una vez, el domingo. Lo contado queda guardado en la caja de ese día (o de hoy si la semana no terminó)
   y es el inicio de la semana siguiente. Lo que sobra son las ventas al contado de la semana que no se anotaron. */
const lunesDe = d => addDays(d, -((parseISO(d).getDay() + 6) % 7));
const esDomingo = d => parseISO(d).getDay() === 0;
function cajaSemana(d) {
  const lun = lunesDe(d), dom = addDays(lun, 6), h = hoyISO();
  const fin = dom <= h ? dom : h < lun ? dom : h;
  const det = {ventas: 0, cobros: 0, compras: 0, gastos: 0, pagos: 0, fiados: 0, creditos: 0, ahorro: 0, deAhorro: 0, tras: 0, trasSacar: 0};
  let entra = 0, sale = 0;
  for (let x = lun; x <= fin; x = addDays(x, 1)) {
    const c = cajaDelDia(x);
    for (const k in det) det[k] += c.det[k];
    entra += c.entra; sale += c.sale;
    // Lo pasado a ahorros después de contar en días anteriores ya salió de la caja de la semana.
    if (x !== fin) { det.ahorro += c.tras; det.tras -= c.tras; sale += c.tras; det.deAhorro += c.trasSacar; det.trasSacar -= c.trasSacar; entra += c.trasSacar; }
  }
  for (const k in det) det[k] = r2(det[k]);
  const cf = cajaDelDia(fin), ini = cajaDelDia(lun);
  return {lun, dom, fin, terminada: fin === dom, inicial: ini.inicial, entra: r2(entra), sale: r2(sale), det,
    esperado: cf.esperado, contado: cf.contado, dif: cf.dif, final: cf.final, ventas: ventasDiaRec(fin)};
}
const rangoSemana = w => `${fechaCorta(w.lun)} al ${fechaCorta(w.dom)}`;
function htmlSemana(d) {
  const w = cajaSemana(d);
  const ent = detTxt([['Ventas al contado', w.det.ventas], ['Cobros de fiados', w.det.cobros], ['Sacado de ahorros', w.det.deAhorro]]);
  const sal = detTxt([['Compras', w.det.compras], ['Gastos', w.det.gastos], ['Pagos a proveedores', w.det.pagos], ['Pasado a ahorros', w.det.ahorro]]);
  const cuando = w.terminada ? 'el domingo' : 'hoy';
  let conteo = '';
  if (w.contado !== null) {
    const x = w.dif, txt = Math.abs(x) < 0.005 ? '✓ Cuadra exacto' : x > 0 ? `Sobran ${soles(x)}` : `Faltan ${soles(-x)}`;
    conteo = `<div class="caja-fila"><span>🧮 Contado ${w.terminada ? 'el domingo' : 'el ' + fechaCorta(w.fin)}</span><b>${soles(w.contado)}</b></div>
      <div class="caja-dif ${Math.abs(x) < 0.005 ? 'ok' : x > 0 ? 'sobra' : 'falta'}">${txt}</div>
      ${x > 0.004 ? `<button class="btn agregar" style="margin-top:8px" data-act="caja-ventas" data-d="${w.fin}" data-sem="1">🍗 Anotar ${soles(x)} como ventas de la semana</button>` : ''}
      ${htmlTrasCierre(w.det.tras, w.det.trasSacar, w.final)}
      ${w.ventas ? `<p class="ayuda">Incluye ${soles(totalRec(w.ventas))} de ventas calculadas al contar la caja.</p>` : ''}`;
  }
  return `<div class="card caja semana">
    <h3>📅 Cierre de la semana<small>${rangoSemana(w)}${w.terminada ? '' : ' · en curso'}</small></h3>
    <div class="caja-fila"><span>💵 Dinero al empezar la semana<small>Lo que quedó el domingo anterior</small></span><b>${soles(w.inicial)}</b></div>
    <div class="caja-fila ent"><span>➕ Entró${ent ? `<small>${ent}</small>` : ''}</span><b>${soles(w.entra)}</b></div>
    <div class="caja-fila sal"><span>➖ Salió${sal ? `<small>${sal}</small>` : ''}</span><b>− ${soles(w.sale)}</b></div>
    <div class="caja-fila total"><span>= Debería haber ${cuando}</span><b>${soles(w.esperado)}</b></div>
    ${w.contado === null && w.esperado < 0 ? '<p class="ayuda">Sale negativo porque todavía no están las ventas al contado: se calculan al contar la plata el domingo.</p>' : ''}
    ${conteo}
    ${w.det.fiados > 0.004 ? `<p class="ayuda">Fiado en la semana: ${soles(w.det.fiados)} (queda en Cuentas).</p>` : ''}
    <div class="fila-btns"><button class="btn pri" data-act="semana-cerrar" data-d="${w.fin}">🧮 ${w.contado === null ? 'Cerrar la semana' : 'Corregir conteo'}</button>
      <button class="btn wa" data-act="semana-whatsapp" data-d="${w.fin}">Compartir</button></div>
  </div>`;
}
/* Pestaña «Cierre de semana» de Cuaderno: navegar por semanas, la tarjeta de cierre y el detalle día por día. */
function vSemana(tabs) {
  const w = cajaSemana(S.dia), h = hoyISO();
  let filas = '';
  for (let x = w.lun; x <= w.dom; x = addDays(x, 1)) {
    const fut = x > h, c = fut ? null : cajaDelDia(x), n = parseISO(x);
    filas += `<tr ${fut ? 'class="futuro"' : `data-act="ir-dia" data-d="${x}"`}><td><b>${DIAS[n.getDay()][0].toUpperCase() + DIAS[n.getDay()].slice(1, 3)} ${n.getDate()}</b>${x === h ? '<small>hoy</small>' : ''}</td>
      <td style="color:var(--pos)">${c && c.entra ? soles(c.entra) : '—'}</td><td>${c && c.sale ? '− ' + soles(c.sale) : '—'}</td>
      <td>${c && c.contado !== null ? `<b>${soles(c.contado)}</b><small>contado</small>` : '—'}</td></tr>`;
  }
  const t = r => `${fechaCorta(r.lun)} al ${fechaCorta(r.dom)}`;
  return `${cabecera('Cuaderno', w.terminada ? 'Semana del ' + t(w) : 'Esta semana')}
  ${tabs}
  <div class="dia-nav">
    <button class="btn-ic" data-act="semana-nav" data-n="-1" aria-label="Semana anterior">‹</button>
    <div class="semana-rango">${t(w)}${w.terminada ? '' : '<small>en curso</small>'}</div>
    <button class="btn-ic" data-act="semana-nav" data-n="1" aria-label="Semana siguiente" ${w.dom >= h ? 'disabled' : ''}>›</button>
  </div>
  ${htmlSemana(S.dia)}
  <div class="card"><h3>Día por día</h3><p class="ayuda" style="margin-top:0">Toca un día para ver sus movimientos.</p>
    <table class="t semana-t"><tr><th>Día</th><th>Entró</th><th>Salió</th><th>Caja</th></tr>${filas}</table></div>`;
}
function abrirCierreSemana(d) {
  const w = cajaSemana(d);
  abrirHoja(`${cabHoja('Cerrar la semana')}
    <p class="ayuda" style="margin-top:0">Semana del ${rangoSemana(w)}${w.terminada ? '' : ` · se guardará con fecha de hoy (${fechaCorta(w.fin)})`}</p>
    <div class="saldo-grande"><span>Debería haber según lo anotado</span><b>${soles(w.esperado)}</b>
      <span>Empezó con ${soles(w.inicial)} · entró ${soles(w.entra)} · salió ${soles(w.sale)}</span></div>
    <label class="campo"><span>🧮 Dinero contado (S/)</span>
      <input id="sem-contado" inputmode="decimal" value="${w.contado === null ? '' : fmtIn(w.contado) || '0'}" placeholder="Cuenta toda la plata" style="font-size:22px;font-weight:700"></label>
    <p class="ayuda">Cuenta toda la plata del puesto el domingo en la noche. Si sobra, es lo que vendiste al contado en la semana sin anotarlo, y te ofrezco anotarlo. Lo contado será el inicio de la semana siguiente.</p>
    <p class="error" id="form-error"></p>
    <button class="btn pri" data-act="semana-guardar" data-d="${w.fin}">✓ Guardar</button>`);
  setTimeout(() => $('#sem-contado')?.focus(), 250);
}
function textoResumenSemana(d) {
  const w = cajaSemana(d), L = [`*Cierre de la semana · ${rangoSemana(w)}*`, '', `💵 Empecé con: ${soles(w.inicial)}`, `➕ Entró: ${soles(w.entra)}`];
  [['Ventas al contado', w.det.ventas], ['Cobros de fiados', w.det.cobros], ['Sacado de ahorros', w.det.deAhorro]].forEach(([t, v]) => v > 0.004 && L.push(`   • ${t}: ${soles(v)}`));
  L.push(`➖ Salió: ${soles(w.sale)}`);
  [['Compras', w.det.compras], ['Gastos', w.det.gastos], ['Pagos a proveedores', w.det.pagos], ['Pasado a ahorros', w.det.ahorro]].forEach(([t, v]) => v > 0.004 && L.push(`   • ${t}: ${soles(v)}`));
  L.push(`💰 Debería haber: ${soles(w.esperado)}`);
  if (w.contado !== null) L.push(`🧮 Contado: ${soles(w.contado)}${Math.abs(w.dif) < 0.005 ? ' (cuadra ✓)' : w.dif > 0 ? ` (sobran ${soles(w.dif)})` : ` (faltan ${soles(-w.dif)})`}`);
  if (w.det.tras > 0.004) L.push(`🐷 Pasé a ahorros: ${soles(w.det.tras)}`);
  if (w.det.trasSacar > 0.004) L.push(`↩️ Saqué de ahorros: ${soles(w.det.trasSacar)}`);
  if (w.det.tras > 0.004 || w.det.trasSacar > 0.004) L.push(`💵 Queda en caja: ${soles(w.final)}`);
  if (w.det.fiados > 0.004) L.push(`📒 Fiado en la semana: ${soles(w.det.fiados)}`);
  if (w.det.creditos > 0.004) L.push(`🚚 Compras a crédito: ${soles(w.det.creditos)}`);
  return L.join('\n');
}
function preguntarVentasDia(d, dif, semanal) {
  abrirHoja(`${cabHoja(semanal ? 'Cierre de la semana' : 'Cierre de caja')}
    <div class="saldo-grande"><span>Sobran</span><b style="color:var(--pos)">${soles(dif)}</b>
      <span>más de lo que debería haber según lo anotado</span></div>
    <p class="ayuda" style="font-size:15px">Si no anotaste las ventas al contado de ${semanal ? 'la semana' : 'este día'}, esta plata es lo que vendiste. ¿La anoto como <b>ventas ${semanal ? 'de la semana' : 'del día'}</b>?</p>
    <button class="btn pri" data-act="caja-ventas" data-d="${d}" data-sem="${semanal ? 1 : ''}">🍗 Sí, anotar ${soles(dif)} como ventas</button>
    <div class="fila-btns"><button class="btn" data-act="cerrar">No, dejarlo así</button></div>`);
}
const cajaRec = d => { const r = S.recs.get('caja-' + d); return r && !r.del ? r : null; };
const tieneValor = v => v !== null && v !== undefined && v !== '';
function efectoCaja(r) {
  const t = totalRec(r);
  if (r.tipo === 'venta') return r.pago === 'credito' ? 0 : t;
  if (r.tipo === 'cobro') return t;
  if (r.tipo === 'compra') return r.pago === 'credito' ? 0 : -t;
  if (r.tipo === 'gasto' || r.tipo === 'pago') return -t;
  if (r.tipo === 'ahorro') return r.mov === 'sacar' ? t : -t;
  return 0;
}
function cajaDelDia(dia) {
  const porDia = {}, dias = new Set([dia]);
  for (const r of activos()) if (r.fecha <= dia) { (porDia[r.fecha] ||= []).push(r); dias.add(r.fecha); }
  for (const r of S.recs.values()) if (r.tipo === 'caja' && !r.del && r.fecha <= dia) dias.add(r.fecha);
  let anterior = 0, c = null;
  for (const d of [...dias].sort()) {
    const cr = cajaRec(d), recs = (porDia[d] || []).sort((a, b) => (a.creado || 0) - (b.creado || 0));
    const det = {ventas: 0, cobros: 0, compras: 0, gastos: 0, pagos: 0, fiados: 0, creditos: 0, ahorro: 0, deAhorro: 0, tras: 0, trasSacar: 0};
    for (const r of recs) {
      if (esDeudaAnt(r)) continue;
      const t = totalRec(r), cred = r.pago === 'credito';
      if (r.tipo === 'venta') det[cred ? 'fiados' : 'ventas'] += t;
      else if (r.tipo === 'compra') det[cred ? 'creditos' : 'compras'] += t;
      else if (r.tipo === 'cobro') det.cobros += t;
      else if (r.tipo === 'gasto') det.gastos += t;
      else if (r.tipo === 'pago') det.pagos += t;
      else if (r.tipo === 'ahorro') det[r.mov === 'sacar' ? (r.trasCierre ? 'trasSacar' : 'deAhorro') : (r.trasCierre ? 'tras' : 'ahorro')] += t;
    }
    const contado = cr && tieneValor(cr.contado) ? r2(num(cr.contado)) : null;
    // Lo que se pasa a ahorros (o se saca) después de contar no entra en el cuadre: cambia lo que queda en la caja.
    if (contado === null) { det.ahorro += det.tras; det.deAhorro += det.trasSacar; det.tras = det.trasSacar = 0; }
    for (const k in det) det[k] = r2(det[k]);
    const inicialFijado = !!cr && tieneValor(cr.inicial);
    const inicial = r2(inicialFijado ? num(cr.inicial) : anterior);
    const entra = r2(det.ventas + det.cobros + det.deAhorro), sale = r2(det.compras + det.gastos + det.pagos + det.ahorro);
    const esperado = r2(inicial + entra - sale);
    c = {dia: d, inicial, inicialFijado, entra, sale, esperado, contado, dif: contado === null ? null : r2(contado - esperado),
      final: contado === null ? esperado : r2(contado - det.tras + det.trasSacar), tras: det.tras, trasSacar: det.trasSacar, det, recs};
    anterior = c.final;
  }
  return c;
}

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
  const titulo = r.tipo === 'ahorro' ? (r.mov === 'sacar' ? 'Saqué de ahorros' : 'Pasé a ahorros')
    : r.persona || (r.tipo === 'gasto' ? (r.concepto || 'Gasto') : etq);
  const items = htmlItems(r);
  let det = r.tipo === 'gasto' && r.persona ? r.concepto : '';
  if (r.nota) det = det ? det + ' · ' + r.nota : r.nota;
  const ent = r.tipo === 'ahorro' ? r.mov === 'sacar' : TIPOS[r.tipo].ent && !(r.tipo === 'venta' && r.pago === 'credito');
  return `<button class="rec${claseItems(r, items)}" data-act="editar" data-id="${esc(r.id)}">
    <span class="tag ${cls}">${etq}</span>
    <span class="rec-main"><b>${esc(titulo)}</b>${verItems(r)}${det ? `<small>${esc(det)}</small>` : ''}</span>
    <span class="monto ${ent ? 'ent' : 'sal'}">${soles(totalRec(r))}</span>${items}</button>`;
}
const listaRecs = (recs, vacio) => recs.length ? `<div class="lista">${recs.map(filaRec).join('')}</div>` : `<div class="vacio">${vacio}</div>`;

function kpi(titulo, valor, sub, cls = '', act = '') {
  const extra = !act ? '' : act === 'caja-hoy' ? ` role="button" tabindex="0" data-act="caja-resumen" data-d="${hoyISO()}"`
    : ` role="button" tabindex="0" data-act="nav" data-v="${act}"`;
  return `<div class="kpi ${cls}"${extra}><span>${titulo}</span><b>${soles(valor)}</b>${sub ? `<small>${sub}</small>` : ''}</div>`;
}

const ACCIONES = [
  ['venta', 'Venta', 'al contado', '🍗'], ['fiado', 'Fiado', 'se lleva y debe', '📒'], ['cobro', 'Cobrar', 'me pagaron deuda', '💰'],
  ['compra', 'Compra', 'a proveedor', '🚚'], ['gasto', 'Gasto', 'bolsas, hielo…', '🧾'], ['pago', 'Pagar', 'deuda a proveedor', '🤝'],
];

function vInicio() {
  const h = hoyISO(), o = resumen(h, h), caja = cajaDelDia(h);
  // Si la plata solo se cuenta el domingo, a mitad de semana el cálculo puede salir negativo: se muestra el último conteo.
  const ultimo = [...S.recs.values()].filter(r => r.tipo === 'caja' && !r.del && r.fecha <= h && tieneValor(r.contado)).sort((a, b) => b.fecha.localeCompare(a.fecha))[0];
  const porCobrar = r2(cuentas('cobrar').reduce((a, c) => a + Math.max(0, c.saldo), 0));
  const recs = activos().filter(r => r.fecha === h).sort(ordenDesc);
  return `${cabecera('Hoy', fechaLarga(h))}
  ${S.instalable ? '<button class="banner" data-act="instalar">📲 Instalar la app en este celular</button>' : ''}
  <section class="kpis">
    ${kpi('Vendido hoy', o.ventas, `Contado ${soles(o.ventasContado)}<br>Fiado ${soles(o.ventasFiado)}`)}
    ${caja.final < 0 && ultimo ? kpi('Dinero en caja', num(ultimo.contado), `Último conteo: ${fechaCorta(ultimo.fecha)} · ver resumen`, '', 'caja-hoy')
      : kpi('Dinero en caja', caja.final, caja.contado !== null ? 'Contado hoy · ver resumen' : caja.inicial < 0 ? 'Ver resumen' : `Empecé con ${soles(caja.inicial)} · ver resumen`, caja.final < 0 ? 'neg' : '', 'caja-hoy')}
    ${kpi('Me deben', porCobrar, 'Fiados pendientes · ver', '', 'cuentas')}
    ${kpi('Compras y gastos', o.compras + o.gastos, `Compras ${soles(o.compras)}<br>Gastos ${soles(o.gastos)}`)}
  </section>
  ${htmlMovsDia(recs)}`;
}

/* Orden de los movimientos del día: primero proveedores, luego clientes y al final los gastos (igual en Inicio y Cuaderno). */
const GRUPOS_MOVS = [['🚚 Proveedores', r => r.tipo === 'compra' || r.tipo === 'pago'], ['👥 Clientes', r => r.tipo === 'venta' || r.tipo === 'cobro'],
  ['🧾 Gastos', r => r.tipo === 'gasto'], ['🐷 Ahorros', r => r.tipo === 'ahorro']];
/* Lista desplegable: se abre o cierra tocando el título; la app recuerda cómo la dejaste. */
const desplegable = (k, titulo, n, cuerpo, cls = '', abierta = true, extra = '') => {
  const open = k in S.cerrados ? !S.cerrados[k] : abierta;
  return `<details class="desp ${cls}" data-k="${k}" ${open ? 'open' : ''}><summary><span class="desp-tit">${titulo}</span>${extra}<span class="desp-n">${n}</span><span class="desp-flecha">▾</span></summary>${cuerpo}</details>`;
};
document.addEventListener('toggle', e => { const el = e.target; if (el.matches && el.matches('details.desp[data-k]')) S.cerrados[el.dataset.k] = !el.open; }, true);

/* Movimientos del día como lista desplegable (Proveedores, Clientes, Gastos con su total). Igual en Inicio y en Cuaderno. */
/* Orden dentro de cada grupo: por nombre del cliente o proveedor (A→Z); los registros sin nombre al final. Gastos por concepto. */
function porPersona(a, b) {
  const clave = r => norm(r.persona || (r.tipo === 'gasto' ? r.concepto : '')).replace(/^(sra|sr|srta|don|dona|senora|senor|senorita)\.?\s+/, '');
  const na = clave(a), nb = clave(b);
  if (!na !== !nb) return na ? -1 : 1;
  return na.localeCompare(nb, 'es') || (b.creado || 0) - (a.creado || 0);
}
/* Entradas (+): ventas, fiados y cobros. Salidas (−): compras, pagos y gastos. */
const signoMov = r => (r.tipo === 'venta' || r.tipo === 'cobro' || (r.tipo === 'ahorro' && r.mov === 'sacar')) ? totalRec(r) : -totalRec(r);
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
  const tabs = `<div class="seg" style="margin-bottom:10px">
    <button class="${S.cuadernoTab !== 'semana' ? 'on' : ''}" data-act="cuaderno-tab" data-v="dia">📒 Día</button>
    <button class="${S.cuadernoTab === 'semana' ? 'on' : ''}" data-act="cuaderno-tab" data-v="semana">📅 Cierre de semana</button></div>`;
  if (S.cuadernoTab === 'semana') return vSemana(tabs);
  const recs = activos().filter(r => r.fecha === d).sort(ordenDesc);
  return `${cabecera('Cuaderno', d === h ? 'Hoy' : d === addDays(h, -1) ? 'Ayer' : fechaLarga(d))}
  ${tabs}
  <div class="dia-nav">
    <button class="btn-ic" data-act="dia" data-n="-1" aria-label="Día anterior">‹</button>
    <input type="date" id="dia-input" value="${d}" max="${h}">
    <button class="btn-ic" data-act="dia" data-n="1" aria-label="Día siguiente" ${d >= h ? 'disabled' : ''}>›</button>
  </div>
  ${htmlCaja(cajaDelDia(d), true)}
  ${htmlMovsDia(recs)}
  <h2 class="sec">Agregar en este día</h2>
  <div class="chips">${ACCIONES.map(([t, b, , i]) => `<button class="chip" data-act="nuevo" data-t="${t}">${i} ${b}</button>`).join('')}
    <button class="chip" data-act="ahorro-nuevo" data-d="${d}" data-mov="pasar">🐷 Ahorro</button></div>`;
}

/* ---------- Caja: tarjeta, resumen y edición ---------- */
const detTxt = pares => pares.filter(([, v]) => v > 0.004).map(([t, v]) => `${t} ${soles(v)}`).join(' · ');
/* Lo que se movió entre la caja y los ahorros después de contar, y lo que queda en la caja. */
const htmlTrasCierre = (tras, sacar, final) => tras > 0.004 || sacar > 0.004 ? `
  ${tras > 0.004 ? `<div class="caja-fila sal"><span>🐷 Pasé a ahorros<small>Después de contar</small></span><b>− ${soles(tras)}</b></div>` : ''}
  ${sacar > 0.004 ? `<div class="caja-fila ent"><span>↩️ Saqué de ahorros<small>Después de contar</small></span><b>+ ${soles(sacar)}</b></div>` : ''}
  <div class="caja-fila total"><span>= Queda en caja</span><b>${soles(final)}</b></div>` : '';
function htmlDifCaja(c) {
  if (c.contado === null) return '';
  const d = c.dif, txt = Math.abs(d) < 0.005 ? '✓ Cuadra exacto' : d > 0 ? `Sobran ${soles(d)}` : `Faltan ${soles(-d)}`;
  const v = ventasDiaRec(c.dia);
  return `<div class="caja-fila"><span>🧮 Contado al cerrar</span><b>${soles(c.contado)}</b></div>
    <div class="caja-dif ${Math.abs(d) < 0.005 ? 'ok' : d > 0 ? 'sobra' : 'falta'}">${txt}</div>
    ${d > 0.004 && !esDomingo(c.dia) ? `<button class="btn agregar" style="margin-top:8px" data-act="caja-ventas" data-d="${c.dia}">🍗 Anotar ${soles(d)} como ventas del día</button>` : ''}
    ${d > 0.004 && esDomingo(c.dia) ? `<p class="ayuda">Es domingo: anota las ventas en la pestaña <b>📅 Cierre de semana</b> (arriba).</p>` : ''}
    ${htmlTrasCierre(c.tras, c.trasSacar, c.final)}
    ${v ? `<p class="ayuda">Incluye ${soles(totalRec(v))} de ${v.items?.[0]?.pid === 'ventas-semana' ? 'ventas de la semana' : 'ventas del día'} calculadas al contar la caja.</p>` : ''}`;
}
function notaInicio(c) {
  const g = gastoDifCaja(c.dia);
  if (g) return `Cierre del día anterior. Al contar había ${soles(c.inicial - totalRec(g))}: la diferencia de ${soles(totalRec(g))} se anotó como gasto «${esc(g.concepto || 'Otros')}»`;
  if (!c.inicialFijado) return 'Lo que quedó el día anterior';
  const ant = cajaDelDia(addDays(c.dia, -1)).final, mas = r2(c.inicial - ant);
  return mas > 0.004 ? `Anotado a mano: ${soles(mas)} más que el cierre anterior (${soles(ant)})` : 'Anotado a mano';
}
function htmlCaja(c, conBotones) {
  const ent = detTxt([['Ventas al contado', c.det.ventas], ['Cobros de fiados', c.det.cobros], ['Sacado de ahorros', c.det.deAhorro]]);
  const sal = detTxt([['Compras', c.det.compras], ['Gastos', c.det.gastos], ['Pagos a proveedores', c.det.pagos], ['Pasado a ahorros', c.det.ahorro]]);
  const sinDinero = detTxt([['Fiados', c.det.fiados], ['Compras a crédito', c.det.creditos]]);
  return `<div class="card caja">
    <h3>Caja del día</h3>
    <div class="caja-fila"><span>💵 Dinero al empezar<small>${notaInicio(c)}</small></span><b>${soles(c.inicial)}</b></div>
    <div class="caja-fila ent"><span>➕ Entró${ent ? `<small>${ent}</small>` : ''}</span><b>${soles(c.entra)}</b></div>
    <div class="caja-fila sal"><span>➖ Salió${sal ? `<small>${sal}</small>` : ''}</span><b>− ${soles(c.sale)}</b></div>
    <div class="caja-fila total"><span>= Debería haber al cerrar</span><b>${soles(c.esperado)}</b></div>
    ${htmlDifCaja(c)}
    ${sinDinero ? `<p class="ayuda">No movieron dinero (quedan como deuda): ${sinDinero}</p>` : ''}
    ${conBotones ? `<div class="fila-btns"><button class="btn" data-act="caja-editar" data-d="${c.dia}">✏️ Anotar caja</button>
      <button class="btn pri" data-act="caja-resumen" data-d="${c.dia}">📋 Resumen</button></div>
      <button class="btn agregar" style="margin-top:8px" data-act="ahorro-nuevo" data-d="${c.dia}" data-mov="pasar">🐷 Pasar a ahorros</button>` : ''}
  </div>`;
}
const horaDe = ms => ms ? new Date(ms).toLocaleTimeString('es-PE', {hour: '2-digit', minute: '2-digit'}) : '';
function descMov(r) {
  const it = r.items ? r.items.map(i => `${num(i.cant) ? fmtCant(i.cant) + ' ' + i.u + ' ' : ''}${i.p}`).join(', ') : '';
  if (r.origen === 'caja-ventas') return (r.items?.[0]?.pid === 'ventas-semana' ? 'Ventas de la semana' : 'Ventas del día') + ' (calculadas al contar la caja)';
  if (r.tipo === 'venta') return (r.pago === 'credito' ? 'Fiado' : 'Venta') + (r.persona ? ' · ' + r.persona : '') + (it ? ' · ' + it : '');
  if (r.tipo === 'compra') return (r.pago === 'credito' ? 'Compra a crédito' : 'Compra') + (r.persona ? ' · ' + r.persona : '') + (it ? ' · ' + it : '');
  if (r.tipo === 'cobro') return 'Cobro · ' + r.persona;
  if (r.tipo === 'pago') return 'Pago a ' + r.persona;
  if (r.tipo === 'ahorro') return (r.mov === 'sacar' ? 'Saqué de ahorros' : 'Pasé a ahorros') + (r.trasCierre ? ' (después de contar)' : '');
  return 'Gasto · ' + (r.concepto || 'Otros');
}
function abrirResumenCaja(d) {
  const c = cajaDelDia(d);
  let saldo = c.inicial;
  const conDinero = c.recs.filter(r => efectoCaja(r) !== 0), sinDinero = c.recs.filter(r => efectoCaja(r) === 0);
  const filas = conDinero.map(r => {
    const e = efectoCaja(r); saldo = r2(saldo + e);
    return `<tr data-act="editar" data-id="${esc(r.id)}"><td>${r.origen === 'caja-dif' ? 'Al abrir' : horaDe(r.creado)}<small>${esc(descMov(r))}${r.origen === 'caja-dif' ? ' (diferencia de caja)' : ''}</small></td>
      <td style="color:${e > 0 ? 'var(--pos)' : 'var(--txt)'}">${e > 0 ? '+' : '−'} ${soles(Math.abs(e))}</td><td><b>${soles(saldo)}</b></td></tr>`;
  }).join('');
  abrirHoja(`${cabHoja('Resumen del día')}
    <p class="ayuda" style="margin-top:0;font-weight:600;font-size:15px">${esc(fechaLarga(d))[0].toUpperCase() + fechaLarga(d).slice(1)}</p>
    ${htmlCaja(c, false)}
    <div class="card"><h3>Movimientos de dinero</h3>
      ${conDinero.length ? `<table class="t mov"><tr><th>Hora</th><th>Monto</th><th>Queda</th></tr>
        <tr><td>Al empezar</td><td></td><td><b>${soles(c.inicial)}</b></td></tr>${filas}</table>` : '<p class="ayuda">No hubo entradas ni salidas de dinero.</p>'}</div>
    ${sinDinero.length ? `<div class="card"><h3>Fiados y compras a crédito</h3><p class="ayuda">No movieron dinero: quedan en Cuentas.</p>
      <table class="t mov">${sinDinero.map(r => `<tr data-act="editar" data-id="${esc(r.id)}"><td>${horaDe(r.creado)}<small>${esc(descMov(r))}</small></td><td>${soles(totalRec(r))}</td></tr>`).join('')}</table></div>` : ''}
    <div class="fila-btns"><button class="btn" data-act="caja-editar" data-d="${d}">✏️ Anotar caja</button>
      <button class="btn wa" data-act="caja-whatsapp" data-d="${d}">Compartir</button></div>`);
}
function textoResumenCaja(d) {
  const c = cajaDelDia(d), L = [`*Resumen del día · ${fechaLarga(d)}*`, '', `💵 Empecé con: ${soles(c.inicial)}`, `➕ Entró: ${soles(c.entra)}`];
  [['Ventas al contado', c.det.ventas], ['Cobros de fiados', c.det.cobros], ['Sacado de ahorros', c.det.deAhorro]].forEach(([t, v]) => v > 0.004 && L.push(`   • ${t}: ${soles(v)}`));
  L.push(`➖ Salió: ${soles(c.sale)}`);
  [['Compras', c.det.compras], ['Gastos', c.det.gastos], ['Pagos a proveedores', c.det.pagos], ['Pasado a ahorros', c.det.ahorro]].forEach(([t, v]) => v > 0.004 && L.push(`   • ${t}: ${soles(v)}`));
  L.push(`💰 Debería haber al cerrar: ${soles(c.esperado)}`);
  if (c.contado !== null) L.push(`🧮 Contado: ${soles(c.contado)}${Math.abs(c.dif) < 0.005 ? ' (cuadra ✓)' : c.dif > 0 ? ` (sobran ${soles(c.dif)})` : ` (faltan ${soles(-c.dif)})`}`);
  if (c.tras > 0.004) L.push(`🐷 Pasé a ahorros: ${soles(c.tras)}`);
  if (c.trasSacar > 0.004) L.push(`↩️ Saqué de ahorros: ${soles(c.trasSacar)}`);
  if (c.tras > 0.004 || c.trasSacar > 0.004) L.push(`💵 Queda en caja: ${soles(c.final)}`);
  if (c.det.fiados > 0.004) L.push(`📒 Fiado del día: ${soles(c.det.fiados)}`);
  if (c.det.creditos > 0.004) L.push(`🚚 Compras a crédito: ${soles(c.det.creditos)}`);
  return L.join('\n');
}
function abrirEditarCaja(d) {
  const c = cajaDelDia(d), g = gastoDifCaja(d), ant = cajaDelDia(addDays(d, -1)).final;
  const valIni = g ? fmtIn(r2(ant - totalRec(g))) || '0' : c.inicialFijado ? fmtIn(c.inicial) || '0' : '';
  abrirHoja(`${cabHoja('Inicio y cierre de caja')}
    <p class="ayuda" style="margin-top:0">${esc(fechaLarga(d))}</p>
    <label class="campo"><span>💵 Dinero al empezar el día (S/)</span>
      <input id="caja-inicial" inputmode="decimal" value="${valIni}" placeholder="${fmtIn(ant) || '0.00'}" style="font-size:22px;font-weight:700"></label>
    <p class="ayuda">Si lo dejas vacío se usa lo que quedó el día anterior: <b>${soles(ant)}</b>. Si hay menos, la diferencia se anota como gasto «Otros» (puedes cambiarle el nombre).</p>
    <label class="campo"><span>🧮 Dinero contado al cerrar (S/)</span>
      <input id="caja-contado" inputmode="decimal" value="${c.contado === null ? '' : fmtIn(c.contado) || '0'}" placeholder="Debería haber ${soles(c.esperado)}" style="font-size:22px;font-weight:700"></label>
    <p class="ayuda">Al contar la plata al final del día, la app te dice si sobra o falta. Si sobra porque no anotaste las ventas al contado, te ofrece anotarlas. Lo contado será el inicio del día siguiente.</p>
    <button class="btn pri" data-act="caja-guardar" data-d="${d}">✓ Guardar</button>`);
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
  <button class="ahorro-card" data-act="ahorros"><span>🐷 Mis ahorros<small>Plata separada de la caja</small></span><b>${soles(saldoAhorros())}</b><i>›</i></button>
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

function vReportes() {
  const [a, b] = S.rango = rangoPeriodo(S.periodo);
  const o = resumen(a, b), prods = porProducto(a, b);
  const chip = (p, t) => `<button class="chip ${S.periodo === p ? 'on' : ''}" data-act="periodo" data-p="${p}">${t}</button>`;
  // ventas por día
  const n = diasEntre(a, b) + 1; let barras = '';
  if (n > 1 && n <= 62) {
    const vals = []; for (let i = 0; i < n; i++) { const d = addDays(a, i); vals.push([d, resumen(d, d).ventas]); }
    const max = Math.max(1, ...vals.map(v => v[1]));
    barras = `<div class="card"><h3>Ventas por día</h3><div class="barras">${vals.map(([d, v]) =>
      `<div class="${d === hoyISO() ? 'hoy' : ''}" style="height:${Math.max(1.5, v / max * 100)}%" title="${fechaCorta(d)}: ${soles(v)}"></div>`).join('')}</div>
      <div class="barras-eje"><span>${fechaCorta(a)}</span><span>Mayor: ${soles(max)}</span><span>${fechaCorta(b)}</span></div></div>`;
  }
  // por categoría
  const cats = {};
  prods.forEach(p => { const c = cats[p.cat] ||= {kv: 0, sv: 0, kc: 0, sc: 0}; c.kv += p.kv; c.sv += p.sv; c.kc += p.kc; c.sc += p.sc; });
  const tablaCats = Object.keys(cats).length ? `<div class="card"><h3>Pollo y res</h3><table class="t">
    <tr><th>Tipo</th><th>Vendido</th><th>Ventas</th><th>Compras</th></tr>
    ${Object.entries(cats).sort((x, y) => y[1].sv - x[1].sv).map(([c, v]) => `<tr><td><b>${esc(c)}</b></td><td>${fmtCant(r2(v.kv))} kg</td><td>${soles(v.sv)}</td><td>${soles(v.sc)}</td></tr>`).join('')}
    </table></div>` : '';
  const tablaProd = prods.length ? `<div class="card"><h3>Por producto</h3>
    <p class="ayuda">Precio promedio por kilo: cuánto vendiste y cuánto te costó. La diferencia es lo que ganas por kilo.</p>
    <table class="t"><tr><th>Producto</th><th>Vendido</th><th>Venta /kg</th><th>Costo /kg</th></tr>
    ${prods.map(p => {
      const pv = p.kv ? p.sv / p.kv : 0, pc = p.kc ? p.sc / p.kc : 0;
      const dif = pv && pc ? `<small style="color:${pv - pc >= 0 ? 'var(--pos)' : 'var(--neg)'}">${pv - pc >= 0 ? '+' : ''}${soles(pv - pc)}</small>` : '';
      return `<tr><td>${esc(p.p)}<small>${esc(p.cat)}</small></td><td>${fmtCant(r2(p.kv))} ${esc(p.u)}<small>${soles(p.sv)}</small></td>
        <td>${pv ? soles(pv) : '—'}${dif}</td><td>${pc ? soles(pc) : '—'}<small>${p.kc ? fmtCant(r2(p.kc)) + ' ' + esc(p.u) : ''}</small></td></tr>`;
    }).join('')}</table></div>` : '';
  // gastos por concepto
  const gm = {};
  activos().filter(r => r.tipo === 'gasto' && r.fecha >= a && r.fecha <= b).forEach(r => { gm[r.concepto || 'Otros'] = (gm[r.concepto || 'Otros'] || 0) + totalRec(r); });
  const tablaGastos = Object.keys(gm).length ? `<div class="card"><h3>Gastos</h3><table class="t">
    ${Object.entries(gm).sort((x, y) => y[1] - x[1]).map(([c, v]) => `<tr><td>${esc(c)}</td><td>${soles(v)}</td></tr>`).join('')}</table></div>` : '';

  return `${cabecera('Reportes', a === b ? fechaLarga(a) : `${fechaCorta(a)} al ${fechaCorta(b)}`)}
  <div class="chips">${chip('hoy', 'Hoy')}${chip('semana', 'Esta semana')}${chip('mes', 'Este mes')}${chip('mespasado', 'Mes pasado')}${chip('otro', 'Otras fechas')}</div>
  ${S.periodo === 'otro' ? `<div class="rango"><label>Desde<input type="date" id="r-desde" value="${a}"></label><label>Hasta<input type="date" id="r-hasta" value="${b}"></label></div>` : ''}
  <section class="kpis" style="margin-top:8px">
    ${kpi('Ventas', o.ventas, `Contado ${soles(o.ventasContado)}<br>Fiado ${soles(o.ventasFiado)}`)}
    ${kpi('Compras', o.compras, `Contado ${soles(o.comprasContado)}<br>Crédito ${soles(o.comprasCredito)}`)}
    ${kpi('Gastos', o.gastos, 'Bolsas, hielo, pasaje…')}
    ${kpi('Ganancia aproximada', o.resultado, 'Ventas − compras − gastos', o.resultado < 0 ? 'neg' : '')}
    ${kpi('Dinero que entró y salió', o.caja, `Cobré deudas ${soles(o.cobros)} · Pagué a proveedores ${soles(o.pagos)}`, 'ancho' + (o.caja < 0 ? ' neg' : ''))}
  </section>
  ${o.ahorro || o.deAhorro ? `<section class="kpis">${kpi('🐷 Pasado a ahorros', r2(o.ahorro - o.deAhorro), `Pasé ${soles(o.ahorro)} · Saqué ${soles(o.deAhorro)} · No es gasto, no baja la ganancia`, 'ancho')}</section>` : ''}
  ${barras}${tablaCats}${tablaProd}${tablaGastos}
  ${!prods.length && !o.gastos ? '<div class="vacio" style="margin-top:12px">No hay registros en estas fechas.</div>' : ''}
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
  <p class="ayuda" style="text-align:center">Cuaderno del Puesto · versión ${VERSION} · ${S.recs.size} registros guardados</p>`;
}

/* ================= Ventana inferior (hoja) ================= */
/* ================= Ahorros =================
   Pasar plata de la caja a la cuenta de ahorros (o sacarla de vuelta). No es gasto: la ganancia no cambia. */
const saldoAhorros = () => r2(activos().filter(r => r.tipo === 'ahorro').reduce((a, r) => a + (r.mov === 'sacar' ? -1 : 1) * totalRec(r), 0));
function abrirAhorros() {
  const recs = activos().filter(r => r.tipo === 'ahorro').sort(ordenDesc), h = hoyISO();
  abrirHoja(`${cabHoja('🐷 Mis ahorros')}
    <div class="saldo-grande"><span>Tengo ahorrado</span><b style="color:var(--pos)">${soles(saldoAhorros())}</b>
      <span>${recs.length ? `Última vez: ${fechaLarga(recs[0].fecha)}` : 'Todavía no pasaste plata a ahorros'}</span></div>
    <div class="fila-btns"><button class="btn" data-act="ahorro-nuevo" data-d="${h}" data-mov="sacar">↩️ Sacar de ahorros</button>
      <button class="btn pri" data-act="ahorro-nuevo" data-d="${h}" data-mov="pasar">🐷 Pasar a ahorros</button></div>
    <p class="ayuda">Pasar plata a ahorros no es un gasto: sale de la caja pero no baja la ganancia.</p>
    ${recs.length ? desplegable('ahorros-hist', '📜 Historial', recs.length, `<div class="lista">${recs.map(filaRec).join('')}</div>`, 'principal', true) : ''}`);
}
function abrirAhorro(d, mov, r) {
  const c = cajaDelDia(d), sacar = mov === 'sacar';
  const tras = r ? !!r.trasCierre : c.contado !== null;
  abrirHoja(`${cabHoja(r ? 'Editar ahorro' : sacar ? '↩️ Sacar de ahorros' : '🐷 Pasar a ahorros')}
    <p class="ayuda" style="margin-top:0;font-weight:600;font-size:15px">${esc(fechaLarga(d))[0].toUpperCase() + fechaLarga(d).slice(1)}</p>
    ${r ? `<div class="seg" style="margin-bottom:12px"><button class="${!sacar ? 'on' : ''}" data-act="ahorro-tipo" data-mov="pasar">🐷 Pasé a ahorros</button>
      <button class="${sacar ? 'on' : ''}" data-act="ahorro-tipo" data-mov="sacar">↩️ Saqué de ahorros</button></div>` : ''}
    <div class="caja-fila"><span>💵 En caja ${tras ? 'al contar' : 'ahora'}</span><b>${soles(c.contado !== null && tras ? c.contado : c.final)}</b></div>
    <div class="caja-fila"><span>🐷 Tengo ahorrado</span><b>${soles(saldoAhorros())}</b></div>
    <label class="campo"><span>${sacar ? '¿Cuánto sacas de ahorros? (S/)' : '¿Cuánto pasas a ahorros? (S/)'}</span>
      <input id="ah-monto" inputmode="decimal" value="${r ? fmtIn(totalRec(r)) : ''}" placeholder="0.00" style="font-size:22px;font-weight:700"></label>
    <label class="campo"><span>Nota (opcional)</span><input id="ah-nota" value="${r ? esc(r.nota || '') : ''}" placeholder="${sacar ? 'Para pagar a proveedor…' : 'Depósito en el banco…'}"></label>
    ${tras ? `<p class="ayuda">Ya contaste la caja de este día: lo que ${sacar ? 'saques' : 'pases'} se ${sacar ? 'suma a' : 'resta de'} lo que queda en caja y el cuadre no cambia.</p>` : ''}
    <button class="btn pri" style="width:100%" data-act="ahorro-guardar" data-d="${d}" data-mov="${sacar ? 'sacar' : 'pasar'}" ${r ? `data-id="${esc(r.id)}"` : ''}>Guardar</button>
    ${r ? `<div class="fila-btns"><button class="btn peligro" data-act="ahorro-borrar" data-id="${esc(r.id)}">Borrar</button></div>` : ''}`);
}
function guardarAhorro(d) {
  const monto = r2(num($('#ah-monto').value)), nota = $('#ah-nota').value.trim();
  if (!(monto > 0)) { toast('Escribe cuánto'); return; }
  const r = d.id ? S.recs.get(d.id) : null, sacar = d.mov === 'sacar';
  const saldo = r2(saldoAhorros() - (r ? (r.mov === 'sacar' ? -1 : 1) * totalRec(r) : 0));
  if (sacar && monto > saldo + 0.004) { toast(`Solo tienes ${soles(saldo)} en ahorros`, 3000); return; }
  // No se puede pasar a ahorros más plata de la que hay en la caja ese día.
  const enCaja = r2(cajaDelDia(d.d).final + (r && r.fecha === d.d ? (r.mov === 'sacar' ? -1 : 1) * totalRec(r) : 0));
  if (!sacar && monto > enCaja + 0.004) { toast(`Solo hay ${soles(Math.max(0, enCaja))} en la caja`, 3000); return; }
  const tras = r ? !!r.trasCierre : cajaDelDia(d.d).contado !== null;
  saveRec({...(r || {id: uid(), fecha: d.d, persona: ''}), tipo: 'ahorro', mov: sacar ? 'sacar' : 'pasar', monto, nota,
    concepto: sacar ? 'Saqué de ahorros' : 'Pasé a ahorros', trasCierre: tras});
  cerrarHoja(); toast(sacar ? `Sacaste ${soles(monto)} de ahorros ✓` : `Pasaste ${soles(monto)} a ahorros 🐷`);
}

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
  const d = {id: null, tipo, fecha: S.view === 'movs' ? S.dia : hoyISO(), persona: '', pago: t === 'fiado' ? 'credito' : 'contado', nota: ''};
  if (tipo === 'venta' || tipo === 'compra') d.items = [itemVacio()];
  else { d.monto = ''; if (tipo === 'gasto') d.concepto = ''; }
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
    F.pago = F.pago || 'contado';
    F.items.forEach(it => { if (it.pid) it.precio = ultimoPrecio(t, it.pid) || it.precio; });
  } else {
    if (F.items) { F.monto = total || ''; delete F.items; }
    if (t === 'gasto' && F.concepto == null) F.concepto = '';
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
  const titulos = {venta: d.pago === 'credito' ? 'Venta fiada' : 'Venta', compra: 'Compra a proveedor', gasto: 'Gasto', cobro: 'Cobrar deuda', pago: 'Pagar a proveedor'};
  let h = cabHoja((nuevo ? '' : 'Editar · ') + titulos[t]);
  if (d._aviso) h += `<div class="escuche"><b>Diferencia de caja</b>${esc(d._aviso)}</div>`;
  if (d._escuchado) h += `<div class="escuche"><b>Escuché</b>“${esc(d._escuchado)}”<br><small>Revisa que todo esté bien antes de guardar.</small></div>`;
  h += `<div class="chips" style="margin-top:10px">${['venta', 'compra', 'gasto', 'cobro', 'pago'].map(x =>
    `<button class="chip ${x === t ? 'on' : ''}" data-act="set-tipo" data-v="${x}">${{venta: 'Venta', compra: 'Compra', gasto: 'Gasto', cobro: 'Cobro', pago: 'Pago'}[x]}</button>`).join('')}</div>`;

  if (conItems) {
    h += `<div class="seg pago" style="margin-top:10px">
      <button class="${d.pago !== 'credito' ? 'on' : ''}" data-act="set-pago" data-v="contado">💵 Al contado</button>
      <button class="${d.pago === 'credito' ? 'on' : ''}" data-act="set-pago" data-v="credito">${t === 'venta' ? '📒 Fiado' : '📒 A crédito'}</button></div>`;
  }
  if (rol) {
    const lista = personas(rol);
    const req = (conItems && d.pago === 'credito') || !conItems;
    h += `<label class="campo"><span>${rol === 'cliente' ? 'Cliente' : 'Proveedor'}${req ? '' : ' (opcional)'}</span>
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
    if (t === 'gasto') h += `<label class="campo"><span>¿En qué se gastó?</span>
      <input data-f="concepto" list="dl-gastos" value="${esc(d.concepto || '')}" placeholder="Bolsas, hielo, pasaje…" autocomplete="off">
      <datalist id="dl-gastos">${GASTOS_COMUNES.map(g => `<option value="${g}">`).join('')}</datalist></label>`;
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
  if (!rol) rec.persona = '';
  if (d.origen) rec.origen = d.origen;
  if (rec.persona) { const ex = personas(rol).find(n => norm(n) === norm(rec.persona)); rec.persona = ex || rec.persona[0].toUpperCase() + rec.persona.slice(1); }
  if (d.items) {
    rec.pago = d.pago === 'credito' ? 'credito' : 'contado';
    rec.items = d.items.filter(i => i.pid || num(i.total) > 0).map(i => ({pid: i.pid || '', p: i.p || 'Producto', cat: i.cat || 'Otro', u: i.u || 'kg',
      cant: r3(num(i.cant)), precio: r2(num(i.precio)), total: r2(num(i.total))}));
    if (!rec.items.length) return errorForm('Elige al menos un producto.');
    if (rec.items.some(i => !i.pid)) return errorForm('Falta elegir el producto.');
    if (rec.items.some(i => !(i.total > 0))) return errorForm('Falta el total de algún producto (kilos × precio).');
    if (rec.pago === 'credito' && !rec.persona) return errorForm(t === 'venta' ? 'Para un fiado escribe el nombre del cliente.' : 'Para una compra a crédito escribe el proveedor.');
  } else {
    rec.monto = r2(num(d.monto));
    if (!(rec.monto > 0)) return errorForm('Escribe el monto.');
    if (t === 'gasto') rec.concepto = (d.concepto || '').trim() || 'Otros';
    else if (!rec.persona) return errorForm(t === 'cobro' ? 'Escribe quién te pagó.' : 'Escribe a qué proveedor le pagaste.');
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
    <p class="ayuda">${cli ? 'Lo que este cliente ya te debía' : 'Lo que ya le debías a este proveedor'} antes de usar la app. No cuenta como ${cli ? 'venta' : 'compra'} ni cambia la caja: solo queda como saldo.</p>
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
    <p class="ayuda">Solo cuenta para el saldo: no es ${r.tipo === 'venta' ? 'venta' : 'compra'} del día ni cambia la caja.</p>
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
  return {venta: W.pago === 'credito' ? 'Fiado' : 'Venta al contado', compra: W.pago === 'credito' ? 'Compra a crédito' : W.pago ? 'Compra al contado' : 'Compra',
    cobro: 'Cobro', pago: 'Pago'}[W.tipo];
}

/* Cada paso: pregunta (pantalla y voz), opciones para tocar y cómo entender la respuesta */
const PASOS = {
  que: {
    preg: () => `¿Qué quieres anotar para ${W.para.nombre}?`,
    opciones: () => W.para.rol === 'cliente'
      ? [['📒 Se llevó fiado', 'fiado'], ['💰 Me pagó', 'cobro'], ['🍗 Compró al contado', 'contado']]
      : [['🚚 Compra a crédito', 'credito'], ['💵 Compra al contado', 'contado'], ['🤝 Le pagué', 'pago']],
    elegir(v) {
      const cli = W.para.rol === 'cliente';
      if (cli) { if (v === 'cobro') W.tipo = 'cobro'; else { W.tipo = 'venta'; W.pago = v === 'contado' ? 'contado' : 'credito'; } }
      else { if (v === 'pago') W.tipo = 'pago'; else { W.tipo = 'compra'; W.pago = v; } }
    },
    entender(t, raw) {
      const cli = W.para.rol === 'cliente', its = Voz.items(raw, catalogo());
      const esPago = /\b(pago|pague|pagaste|pagamos|pagado|cobr\w*|abon\w*|cancel\w*|dio|dejo|deposit\w*)\b/.test(t) && !its.length && !/\bcompr/.test(t);
      if (esPago) { this.elegir(cli ? 'cobro' : 'pago'); const n = numeroDe(t); if (n) W.monto = n; return true; }
      const contado = /\b(contado|efectivo|al toque)\b/.test(t), credito = /\b(credito|fiado|fiada|fio|fie|a cuenta|debe|debo|le debo|para pagar|despues)\b/.test(t);
      if (its.length || contado || credito || /\b(llev\w*|compr\w*|vend\w*|traj\w*|dej\w*|anot\w*|apunt\w*)\b/.test(t)) {
        if (cli) this.elegir(contado ? 'contado' : 'fiado');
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
  editar: d => { const r = S.recs.get(d.id); if (!r) return; if (r.tipo === 'ahorro') abrirAhorro(r.fecha, r.mov, r); else if (esDeudaAnt(r)) abrirDeudaAnterior(r); else abrirForm(r); },
  'deuda-guardar': d => { const r = S.recs.get(d.id); if (!r) return; const m = r2(num($('#da-monto').value)), f = $('#da-fecha').value || r.fecha;
    if (!(m > 0)) return errorForm('Escribe el monto de la deuda.');
    saveRec(recDeudaAnt(r.tipo === 'venta', r.persona, m, f > hoyISO() ? hoyISO() : f, r)); cerrarHoja(); toast('Deuda anterior guardada ✓'); },
  'deuda-borrar': d => { const r = S.recs.get(d.id); if (r) { saveRec({...r, del: true}); cerrarHoja(); toast('Borrado'); } },
  ahorros: () => abrirAhorros(),
  'ahorro-nuevo': d => abrirAhorro(d.d || hoyISO(), d.mov),
  'ahorro-tipo': (d, el) => { $$('[data-act=ahorro-tipo]').forEach(b => b.classList.toggle('on', b === el)); const g = $('[data-act=ahorro-guardar]'); if (g) g.dataset.mov = d.mov; },
  'ahorro-guardar': d => guardarAhorro(d),
  'ahorro-borrar': d => { const r = S.recs.get(d.id); if (r) { saveRec({...r, del: true}); cerrarHoja(); toast('Borrado'); } },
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
  'cuaderno-tab': d => { S.cuadernoTab = d.v; render(); },
  'semana-nav': d => {
    const h = hoyISO(), lun = addDays(lunesDe(S.dia), 7 * +d.n);
    if (lun > h) return;
    S.dia = addDays(lun, 6) <= h ? addDays(lun, 6) : h; render();
  },
  'ir-dia': d => { S.dia = d.d; S.cuadernoTab = 'dia'; render(); scrollTo(0, 0); },
  'cuentas-tab': d => { S.cuentasTab = d.v; render(); },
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
    <p class="ayuda" style="font-size:15px;margin-top:0">Se borran <b>${nRegistros()} registros</b>: ventas, fiados, cobros, compras, pagos, gastos, cajas y ahorros.</p>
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
  'caja-resumen': d => abrirResumenCaja(d.d),
  'caja-editar': d => abrirEditarCaja(d.d),
  'caja-guardar': d => {
    const vi = $('#caja-inicial').value.trim(), vc = $('#caja-contado').value.trim();
    const g = gastoDifCaja(d.d), ant = cajaDelDia(addDays(d.d, -1)).final;
    let inicial = vi === '' ? '' : r2(num(vi)), gastoId = null;
    const falta = inicial === '' ? 0 : r2(ant - inicial);
    if (falta > 0.004) {
      // Hay menos plata que al cerrar el día anterior: la diferencia va como gasto y el inicio sigue siendo el cierre anterior.
      const rec = g ? {...g} : {id: uid(), tipo: 'gasto', fecha: d.d, concepto: 'Otros', persona: '', origen: 'caja-dif', creado: parseISO(d.d).getTime() + 1};
      rec.monto = falta;
      rec.nota = `Diferencia de caja: cierre anterior ${soles(ant)}, al empezar ${soles(inicial)}`;
      saveRec(rec); gastoId = rec.id; inicial = '';
    } else {
      if (g) saveRec({...g, del: true});
      if (Math.abs(falta) < 0.005) inicial = '';
    }
    const prev = cajaRec(d.d) || {id: 'caja-' + d.d, tipo: 'caja', fecha: d.d};
    saveRec({...prev, del: false, inicial, contado: vc === '' ? '' : r2(num(vc))});
    if (gastoId) {
      abrirForm(S.recs.get(gastoId), '', `Al empezar había ${soles(ant - falta)} y el día anterior cerró con ${soles(ant)}. La diferencia de ${soles(falta)} se anotó como gasto. Cámbiale el nombre si sabes en qué se usó.`);
      setTimeout(() => { const i = $('[data-f=concepto]'); if (i) { i.focus(); i.select(); } }, 80);
    } else {
      const c2 = cajaDelDia(d.d);
      if (c2.dif !== null && c2.dif > 0.004) preguntarVentasDia(d.d, c2.dif);
      else { cerrarHoja(); toast('Caja guardada ✓'); }
    }
  },
  'caja-ventas': d => {
    const sem = d.sem === '1', n = anotarVentasDia(d.d, sem);
    if (!$('#hoja').hidden) cerrarHoja();
    if (n) toast(`Ventas ${sem ? 'de la semana' : 'del día'} anotadas: ${soles(n)} ✓`);
  },
  'semana-cerrar': d => abrirCierreSemana(d.d),
  'semana-guardar': d => {
    const v = ($('#sem-contado')?.value || '').trim();
    if (v === '') return errorForm('Escribe cuánta plata contaste.');
    const prev = cajaRec(d.d) || {id: 'caja-' + d.d, tipo: 'caja', fecha: d.d, inicial: ''};
    saveRec({...prev, del: false, contado: r2(num(v))});
    const w = cajaSemana(d.d);
    if (w.dif !== null && w.dif > 0.004) preguntarVentasDia(w.fin, w.dif, true);
    else { cerrarHoja(); toast(Math.abs(w.dif) < 0.005 ? 'Semana cerrada: cuadra exacto ✓' : `Semana cerrada: faltan ${soles(-w.dif)}`); }
  },
  'semana-whatsapp': async d => {
    const txt = textoResumenSemana(d.d);
    if (navigator.share) { try { await navigator.share({text: txt}); return; } catch (e) { if (e.name === 'AbortError') return; } }
    open('https://wa.me/?text=' + encodeURIComponent(txt), '_blank');
  },
  'caja-whatsapp': async d => {
    const txt = textoResumenCaja(d.d);
    if (navigator.share) { try { await navigator.share({text: txt}); return; } catch (e) { if (e.name === 'AbortError') return; } }
    open('https://wa.me/?text=' + encodeURIComponent(txt), '_blank');
  },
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
    <p>Este es el cuaderno del puesto: aquí se anotan ventas, fiados, compras y gastos.</p>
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
