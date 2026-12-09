/* Cuaderno del Puesto — reconocimiento de voz e interpretación de frases.
   Convierte frases como "vendí 2 kilos de pechuga a 12 soles fiado a la señora Rosa"
   en un borrador de registro que luego se muestra para confirmar. */
(function () {
'use strict';

const norm = s => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const limpiar = s => norm(s)
  .replace(/(\d),(\d)/g, '$1.$2')
  .replace(/\bs\/\s*/g, ' ')
  .replace(/[^a-z0-9.\s]/g, ' ')
  .replace(/(?<!\d)\.|\.(?!\d)/g, ' ')
  .replace(/\s+/g, ' ').trim();
const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const cap = w => w ? w[0].toUpperCase() + w.slice(1) : w;

/* ---------- Números dichos con palabras ---------- */
const U = {cero:0,un:1,uno:1,una:1,dos:2,tres:3,cuatro:4,cinco:5,seis:6,siete:7,ocho:8,nueve:9,diez:10,
  once:11,doce:12,trece:13,catorce:14,quince:15,dieciseis:16,diecisiete:17,dieciocho:18,diecinueve:19,
  veinte:20,veintiun:21,veintiuno:21,veintiuna:21,veintidos:22,veintitres:23,veinticuatro:24,
  veinticinco:25,veintiseis:26,veintisiete:27,veintiocho:28,veintinueve:29};
const D = {treinta:30,cuarenta:40,cincuenta:50,sesenta:60,setenta:70,ochenta:80,noventa:90};
const C = {cien:100,ciento:100,doscientos:200,doscientas:200,trescientos:300,trescientas:300,
  cuatrocientos:400,cuatrocientas:400,quinientos:500,quinientas:500,seiscientos:600,seiscientas:600,
  setecientos:700,setecientas:700,ochocientos:800,ochocientas:800,novecientos:900,novecientas:900};
const nivel = w => w in C ? 3 : w in D ? 2 : w in U ? 1 : w === 'mil' ? 4 : 0;
const valor = w => C[w] ?? D[w] ?? U[w] ?? 0;

function palabrasANumeros(s) {
  const tk = s.split(' ').filter(Boolean), out = [];
  for (let i = 0; i < tk.length;) {
    if (!nivel(tk[i])) { out.push(tk[i]); i++; continue; }
    let total = 0, cur = 0, niv = 9, j = i;
    while (j < tk.length) {
      const x = tk[j], n = nivel(x);
      if (x === 'mil') { total += (cur || 1) * 1000; cur = 0; niv = 9; j++; continue; }
      if (n && n < niv) { cur += valor(x); niv = n; j++; continue; }
      if (x === 'y' && niv === 2 && nivel(tk[j + 1]) === 1 && valor(tk[j + 1]) < 10) { j++; continue; }
      break;
    }
    out.push(String(total + cur)); i = j;
  }
  return out.join(' ');
}

function fracciones(s) {
  return s
    .replace(/\b(\d+(?:\.\d+)?) (kilos?|kg) y medio\b/g, (m, n, u) => (+n + 0.5) + ' ' + u)
    .replace(/\by medio (kilos?|kg)\b/g, 'y 0.5 $1')   // "a 28 y medio kilo de molida": es otro producto
    .replace(/\b(\d+(?:\.\d+)?) y medio\b/g, (m, n) => String(+n + 0.5))
    .replace(/\bkilo y medio\b/g, '1.5 kilo')
    .replace(/\b(\d+(?:\.\d+)?) (kilos?|kg) y (\d+) cuartos?\b/g, (m, n, u, c) => (+n + c * 0.25) + ' ' + u)
    .replace(/\b(\d+) cuartos?\b/g, (m, n) => String(n * 0.25))
    .replace(/\bmedio\b/g, '0.5')
    .replace(/\b(\d+) (soles? )?con (\d{1,2})( centimos)?\b/g, (m, a, s, b) => (+a + b / 100) + ' ' + (s || ''))
    // "a once cincuenta" -> a 11.50 (precio dicho en dos partes)
    .replace(/\b(a|por|en|x|precio) (\d{1,3}) ([1-9]0|[1-9]\d)\b(?! (kilos?|kg|unidades?|und))/g, (m, k, a, b) => `${k} ${a}.${b}`)
    .replace(/\s+/g, ' ').trim();
}

/* ---------- Vocabulario ---------- */
const TITULOS = {senora:'Sra.',sra:'Sra.',senor:'Sr.',sr:'Sr.',senorita:'Srta.',srta:'Srta.',don:'Don',dona:'Doña',
  tia:'Tía',tio:'Tío',casera:'Casera',casero:'Casero',vecina:'Vecina',vecino:'Vecino',joven:'Joven',
  maestro:'Maestro',maestra:'Maestra',profe:'Profe',profesora:'Profesora',profesor:'Profesor',
  doctor:'Dr.',doctora:'Dra.',chef:'Chef'};
const TIT_RE = Object.keys(TITULOS).join('|');
const canonNombre = s => limpiar(s).replace(/\bsenora\b/g,'sra').replace(/\bsenor\b/g,'sr').replace(/\bsenorita\b/g,'srta');
const sinTitulo = s => canonNombre(s).split(' ').filter(w => !(w in TITULOS)).join(' ');

const STOP = new Set(('la el los las lo un una unos unas de del a al en por para con sin y o que me te le se nos les mi su sus tu ' +
  'kilo kilos kg kgs kilogramo kilogramos unidad unidades und uni pieza piezas presa presas entero enteros sol soles luca lucas ' +
  'cuenta contado credito fiado fiada fiar fie fio debe debo deuda hoy ayer anteayer manana tarde noche precio total cada medio ' +
  'todo toda todos vendi vendimos venta ventas vende vendio compre compramos compra compras gaste gasto gastos pague pago pagamos pagaron ' +
  'cobre cobro cobramos abono abonaron abone llevo llevaron se trajo traje trajeron dejo dejaron recibi saque apunta apuntame anota ' +
  'proveedor proveedora cliente clienta pollo pollos res carne carnes otro otra mas ya ahi aqui este esta eso esa bien nada ' +
  'bolsa bolsas hielo pasaje taxi mototaxi luz agua gas alquiler limpieza comida almuerzo desayuno transporte flete carga ' +
  'semana mes dia lunes martes miercoles jueves viernes sabado domingo como son es era fue').split(' '));

const GASTOS = [
  [/\bbolsas?\b|\btaper/, 'Bolsas'], [/\bhielo\b/, 'Hielo'],
  [/\b(pasajes?|taxi|mototaxi|moto|transporte|flete|carga|estiba|movilidad)\b/, 'Transporte / pasaje'],
  [/\b(alquiler|sisa|puesto|merced)\b/, 'Alquiler del puesto'], [/\bluz\b/, 'Luz'], [/\bagua\b/, 'Agua'],
  [/\bgas\b/, 'Gas'], [/\b(limpieza|detergente|lejia|jabon|escoba)\b/, 'Limpieza'],
  [/\b(comida|almuerzo|desayuno|cena|menu)\b/, 'Comida'], [/\b(cuchillo|afilar|balanza|tabla)\b/, 'Herramientas'],
  [/\b(municipalidad|impuesto|licencia|sanidad)\b/, 'Pagos municipales'],
];
const RE_GASTO = /\b(bolsas?|hielo|pasajes?|taxi|mototaxi|transporte|flete|carga|estiba|movilidad|alquiler|sisa|luz|agua|gas|limpieza|detergente|lejia|comida|almuerzo|desayuno|municipalidad)\b/;

/* ---------- Productos ---------- */
function buscarProductos(s, productos) {
  const claves = [];
  productos.filter(p => !p.oculto).forEach(p => {
    const ks = new Set([limpiar(p.nombre), ...String(p.alias || '').split(',').map(limpiar)].filter(Boolean));
    ks.forEach(k => claves.push({k, p}));
  });
  claves.sort((a, b) => b.k.length - a.k.length);
  const usados = [], res = [];
  for (const {k, p} of claves) {
    const re = new RegExp('\\b' + escRe(k).replace(/ /g, '\\s+') + '(?:s|es)?\\b', 'g');
    let m;
    while ((m = re.exec(s))) {
      const a = m.index, b = a + m[0].length;
      if (usados.some(([x, y]) => a < y && b > x)) continue;
      usados.push([a, b]); res.push({a, b, p});
    }
  }
  res.sort((x, y) => x.a - y.a);
  // "pechuga de pollo", "bistec de res": la segunda palabra solo aclara, no es otro producto.
  return res.filter((m, i) => i === 0 || !/^\s*(de|del)?\s*$/.test(s.slice(res[i - 1].b, m.a)));
}

const RE_QTY_FIN = /(\d+(?:\.\d+)?)\s*(kilos?|kgs?|kilogramos?|unidades?|und|uni|piezas?|presas?|enteros?)?\s*(?:de\s+|del\s+)?(?:(?:la|el|los|las)\s+)?$/;
const RE_QTY_INI = /^\s*(\d+(?:\.\d+)?)\s*(kilos?|kgs?|kilogramos?|unidades?|und|piezas?)\b/;
const RE_PRECIO = /\b(a|por|en|total|son|x|precio|cuesta|costo|vale|valen)\s+(\d+(?:\.\d+)?)\s*(soles?|lucas)?(\s+(?:el|por|cada|x|la)\s+(?:kilo|kg|unidad|uno|una|pieza))?/;

function extraerItems(s, productos) {
  const ms = buscarProductos(s, productos);
  const items = [], ocupado = [];
  const libre = (a, b) => !ocupado.some(([x, y]) => a < y && b > x);
  ms.forEach((m, i) => {
    const iniAntes = i ? ms[i - 1].b : 0, finDespues = i < ms.length - 1 ? ms[i + 1].a : s.length;
    const antes = s.slice(iniAntes, m.a), despues = s.slice(m.b, finDespues);
    const it = {pid: m.p.id, p: m.p.nombre, cat: m.p.cat, u: m.p.unidad || 'kg', cant: '', precio: '', total: ''};
    let q = antes.match(RE_QTY_FIN), desde = 0;
    if (q && libre(iniAntes + q.index, iniAntes + q.index + q[0].length)) it.cant = +q[1];
    else if ((q = despues.match(RE_QTY_INI))) { it.cant = +q[1]; desde = q[0].length; ocupado.push([m.b, m.b + desde]); }
    const resto = despues.slice(desde);
    const pm = resto.match(RE_PRECIO);
    const solo = !pm && resto.match(/^\s*(\d+(?:\.\d+)?)\s*(soles?|lucas)\b/);   // "1 kg de lomo 45 soles"
    if (solo) {
      ocupado.push([m.b + desde, m.b + desde + solo[0].length]);
      it.total = +solo[1]; if (it.cant > 0) it.precio = Math.round(it.total / it.cant * 100) / 100;
    } else if (pm) {
      const abs = m.b + desde + pm.index; ocupado.push([abs, abs + pm[0].length]);
      const n = +pm[2], kw = pm[1], porUnidad = !!pm[4];
      const esTotal = !porUnidad && (['por', 'en', 'total', 'son'].includes(kw) || !(it.cant > 0));
      if (esTotal) { it.total = n; if (it.cant > 0) it.precio = Math.round(n / it.cant * 100) / 100; }
      else { it.precio = n; if (it.cant > 0) it.total = Math.round(n * it.cant * 100) / 100; }
    }
    items.push(it);
  });
  return items;
}

/* ---------- Personas ---------- */
function extraerPersona(s, ctx, palabrasProducto) {
  const conocidas = [...(ctx.clientes || []).map(n => ({n, rol: 'cliente'})), ...(ctx.proveedores || []).map(n => ({n, rol: 'proveedor'}))];
  conocidas.sort((a, b) => b.n.length - a.n.length);
  const sc = canonNombre(s);
  for (const c of conocidas) {
    const k = canonNombre(c.n);
    if (k && new RegExp('\\b' + escRe(k) + '\\b').test(sc)) return c;
  }
  for (const c of conocidas) {
    const k = sinTitulo(c.n);
    if (k.length >= 3 && new RegExp('\\b' + escRe(k) + '\\b').test(sc)) return c;
  }
  const malo = w => !w || w.length < 2 || STOP.has(w) || /\d/.test(w) || palabrasProducto.has(w);
  const armar = (t, w1, w2) => (t ? TITULOS[t] + ' ' : '') + cap(w1) + (w2 && !malo(w2) ? ' ' + cap(w2) : '');
  const cands = [];
  const re = new RegExp('(?:^|\\s)(?:a|para|de|al|del|cliente|clienta|proveedor|proveedora|fiado|fiada|fie|le|donde)\\s+(?:(?:la|el|mi)\\s+)?(?:(' + TIT_RE + ')\\s+)?([a-z]+)(?:\\s+([a-z]+))?', 'g');
  let m;
  while ((m = re.exec(s))) {
    if (!malo(m[2])) cands.push({n: armar(m[1], m[2], m[3]), score: m[1] ? 2 : 1, pos: m.index});
    re.lastIndex = m.index + 1;
  }
  const ini = s.match(new RegExp('^(?:(?:la|el|mi)\\s+)?(?:(' + TIT_RE + ')\\s+)?([a-z]+)(?:\\s+([a-z]+))?\\s+(?:se\\s+llevo|llevo|me\\s+debe|debe|pago|me\\s+pago|abono|me\\s+abono|se\\s+fio)\\b'));
  if (ini && !malo(ini[2])) cands.push({n: armar(ini[1], ini[2], ini[3]), score: 3, pos: 0});
  const t = s.match(new RegExp('\\b(' + TIT_RE + ')\\s+([a-z]+)(?:\\s+([a-z]+))?'));
  if (t && !malo(t[2])) cands.push({n: armar(t[1], t[2], t[3]), score: 2, pos: t.index});
  if (!cands.length) return null;
  cands.sort((a, b) => b.score - a.score || a.pos - b.pos);
  return {n: cands[0].n, rol: null};
}

/* ---------- Interpretación completa ---------- */
function interpretar(texto, ctx) {
  const productos = ctx.productos || [];
  let s = fracciones(palabrasANumeros(limpiar(texto)));
  const palabrasProducto = new Set();
  productos.forEach(p => [p.nombre, p.alias || ''].join(' ').split(/[\s,]+/).map(limpiar).forEach(w => w && palabrasProducto.add(w)));

  const items = extraerItems(s, productos);
  const persona = extraerPersona(s, ctx, palabrasProducto);
  const esProv = persona && persona.rol === 'proveedor';

  let tipo;
  if (/\b(cobre|cobramos|me pago|me pagaron|me abono|abono|abonaron|pago su|pago la deuda|pago lo que|cancelo|me cancelo|me dio a cuenta|dejo a cuenta|pago a cuenta)\b/.test(s) && !/\b(pague|le pague|pagamos)\b/.test(s)) tipo = 'cobro';
  else if (/\b(pague|pagamos|le pague|abone|le di|le deposite|deposite)\b/.test(s)) {
    if (items.length && !esProv && !/\bproveedor/.test(s)) tipo = 'compra';
    else if (esProv || /\bproveedor|\bgranja|\bcamal|\bdistribuid/.test(s)) tipo = 'pago';
    else if (RE_GASTO.test(s) || !persona) tipo = 'gasto';
    else tipo = 'pago';
  }
  else if (/\b(compre|compramos|traje|trajeron|me trajo|me trajeron|me dejo|me dejaron|llego|recibi|saque|pedi)\b/.test(s) || (/\bcompra\b/.test(s) && !/\bventa\b/.test(s)) || (esProv && items.length)) tipo = 'compra';
  else if (/\b(gaste|gastamos|gasto|gastos)\b/.test(s) || (!items.length && RE_GASTO.test(s))) tipo = 'gasto';
  else tipo = 'venta';

  let fecha = ctx.hoy;
  if (/\banteayer\b|\bantes de ayer\b/.test(s)) fecha = ctx.sumarDias(ctx.hoy, -2);
  else if (/\bayer\b/.test(s)) fecha = ctx.sumarDias(ctx.hoy, -1);

  const montoSuelto = () => {
    const m = s.match(/(\d+(?:\.\d+)?)\s*(soles?|lucas)\b/) || s.match(/(\d+(?:\.\d+)?)/);
    return m ? +m[1] : '';
  };

  const d = {tipo, fecha, persona: persona ? persona.n : '', nota: ''};
  if (tipo === 'venta' || tipo === 'compra') {
    const fiado = tipo === 'venta'
      ? /\b(fiado|fiada|fie|fio|fiar|a cuenta|credito|debe|me debe|queda debiendo|apunta|apuntame|anota|anotame|para pagar)\b/.test(s)
      : /\b(credito|a cuenta|debo|le debo|quede debiendo|queda debiendo|fiado|fiaron|para pagar|pago despues)\b/.test(s);
    d.pago = fiado ? 'credito' : 'contado';
    d.items = items.length ? items : [{pid: '', p: '', cat: 'Otro', u: 'kg', cant: '', precio: '', total: montoSuelto()}];
  } else {
    d.monto = montoSuelto();
    if (tipo === 'gasto') {
      const g = GASTOS.find(([re]) => re.test(s));
      d.concepto = g ? g[1] : '';
      if (!g) { const m = s.match(/\b(?:en|de)\s+([a-z]+(?:\s+[a-z]+)?)$/); d.concepto = m && !STOP.has(m[1].split(' ')[0]) ? cap(m[1]) : 'Otros'; }
      d.persona = '';
    }
  }
  return d;
}

/* ---------- Micrófono ---------- */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

function escuchar({onParcial, onFinal, onError, onFin}) {
  if (!SR) { onError && onError('no-soportado'); return () => {}; }
  const r = new SR();
  r.lang = 'es-PE'; r.interimResults = true; r.continuous = false; r.maxAlternatives = 1;
  let final = '';
  r.onresult = e => {
    let parcial = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const t = e.results[i][0].transcript;
      if (e.results[i].isFinal) final += t + ' '; else parcial += t;
    }
    onParcial && onParcial((final + parcial).trim());
  };
  r.onerror = e => onError && onError(e.error);
  r.onend = () => { if (final.trim()) onFinal && onFinal(final.trim()); onFin && onFin(); };
  try { r.start(); } catch (e) { onError && onError('ocupado'); }
  return () => { try { r.stop(); } catch (e) {} };
}

window.Voz = {soportado: !!SR, escuchar, interpretar, items: (texto, productos) => extraerItems(fracciones(palabrasANumeros(limpiar(texto))), productos || []), _limpiar: limpiar, _numeros: s => fracciones(palabrasANumeros(limpiar(s)))};
})();
