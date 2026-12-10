/**
 * Planilla de revendedores y pedidos del catálogo.
 *
 * 1. Pegá este código en Extensiones → Apps Script de una planilla nueva.
 * 2. Elegí la función "configurar" y tocá Ejecutar (la primera vez pide permisos).
 * 3. Implementar → Nueva implementación → Aplicación web:
 *    Ejecutar como: yo · Quién tiene acceso: cualquier usuario.
 * 4. Copiá la URL de la app web al secreto PLANILLA_URL de GitHub y el token
 *    de la pestaña Configuración al secreto PLANILLA_TOKEN.
 */
const HOJA_REV = 'Revendedores';
const HOJA_CONF = 'Configuración';
const HOJA_PED = 'Pedidos';
const HOJA_RES = 'Resumen';
const ENCABEZADO_REV = ['Código', 'Nombre en el catálogo', 'WhatsApp', 'Margen %', 'Activo'];
const ENCABEZADO_PED = ['Fecha', 'Catálogo', 'Pedido', 'Producto', 'Ref.', 'Cantidad', 'Precio', 'Subtotal'];

function configurar() {
  const ss = SpreadsheetApp.getActive();
  const props = PropertiesService.getScriptProperties();
  let token = props.getProperty('TOKEN');
  if (!token) {
    token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
    props.setProperty('TOKEN', token);
  }

  const rev = hoja_(ss, HOJA_REV);
  if (rev.getLastRow() === 0) {
    rev.getRange('A:C').setNumberFormat('@');  // código, nombre y WhatsApp como texto
    rev.getRange(1, 1, 1, 5).setValues([ENCABEZADO_REV]).setFontWeight('bold');
    rev.getRange(2, 1, 1, 5).setValues([['ejemplo', 'Tienda de ejemplo', '5493510000000', 30, 'NO']]);
    rev.setFrozenRows(1);
    rev.getRange('E2:E200').setDataValidation(
      SpreadsheetApp.newDataValidation().requireValueInList(['SI', 'NO'], true).build());
  }

  const conf = hoja_(ss, HOJA_CONF);
  if (conf.getLastRow() === 0) {
    conf.getRange('B1:B2').setNumberFormat('@');
    conf.getRange('A1:B2').setValues([
      ['Margen tuyo para revendedores (sobre el costo)', '7000:60,15000:35,50000:35,80000:30'],
      ['Token (va en el secreto PLANILLA_TOKEN de GitHub)', token],
    ]);
    conf.getRange('A1:A2').setFontWeight('bold');
    conf.autoResizeColumns(1, 2);
  }

  const ped = hoja_(ss, HOJA_PED);
  if (ped.getLastRow() === 0) {
    ped.getRange(1, 1, 1, ENCABEZADO_PED.length).setValues([ENCABEZADO_PED]).setFontWeight('bold');
    ped.setFrozenRows(1);
  }

  const res = hoja_(ss, HOJA_RES);
  if (res.getLastRow() === 0) {
    res.getRange('A1').setValue('Productos más pedidos').setFontWeight('bold');
    res.getRange('A2').setFormula(
      '=IFERROR(QUERY(Pedidos!A:H,"select D, sum(F), sum(H) where D is not null group by D ' +
      'order by sum(F) desc label D \'Producto\', sum(F) \'Unidades\', sum(H) \'Total $\'",1),"Todavía no hay pedidos")');
    res.getRange('E1').setValue('Por catálogo').setFontWeight('bold');
    res.getRange('E2').setFormula(
      '=IFERROR(QUERY(Pedidos!A:H,"select B, sum(F), sum(H) where B is not null group by B ' +
      'order by sum(H) desc label B \'Catálogo\', sum(F) \'Unidades\', sum(H) \'Total $\'",1),"Todavía no hay pedidos")');
  }
  ss.setActiveSheet(conf);
}

function hoja_(ss, nombre) {
  return ss.getSheetByName(nombre) || ss.insertSheet(nombre);
}

function json_(objeto) {
  return ContentService.createTextOutput(JSON.stringify(objeto))
    .setMimeType(ContentService.MimeType.JSON);
}

/** GitHub pide la configuración de revendedores. Requiere el token. */
function doGet(e) {
  const token = PropertiesService.getScriptProperties().getProperty('TOKEN');
  if (!token || !e || !e.parameter || e.parameter.token !== token) {
    return json_({ error: 'token incorrecto' });
  }
  const ss = SpreadsheetApp.getActive();
  const margen = ss.getSheetByName(HOJA_CONF).getRange('B1').getDisplayValue();
  const rev = ss.getSheetByName(HOJA_REV);
  const filas = Math.max(rev.getLastRow() - 1, 0);
  const valores = filas ? rev.getRange(2, 1, filas, 5).getValues() : [];
  const vistos = filas ? rev.getRange(2, 1, filas, 5).getDisplayValues() : [];
  const revendedores = valores.map(function (r, i) {
    return {
      codigo: String(r[0]).trim(),
      nombre: String(r[1]).trim(),
      whatsapp: String(r[2]).replace(/\D/g, ''),
      margen: vistos[i][3],
      activo: String(vistos[i][4]).trim(),
    };
  });
  return json_({ margen_revendedores: margen, revendedores: revendedores });
}

/** Cada catálogo avisa acá cuando un cliente toca "Enviar pedido". */
function doPost(e) {
  let datos;
  try {
    datos = JSON.parse(e.postData.contents);
  } catch (err) {
    return json_({ ok: false });
  }
  const ss = SpreadsheetApp.getActive();
  const codigos = ss.getSheetByName(HOJA_REV).getRange('A2:A').getValues()
    .map(function (r) { return String(r[0]).trim().toLowerCase(); }).filter(String);
  const catalogo = String(datos.catalogo || '');
  const pedido = String(datos.pedido || '');
  const items = Array.isArray(datos.items) ? datos.items.slice(0, 100) : [];
  if ((catalogo !== 'propio' && codigos.indexOf(catalogo) < 0) ||
      !/^[A-Z0-9]{4,12}$/.test(pedido) || !items.length) {
    return json_({ ok: false });
  }
  const cache = CacheService.getScriptCache();
  if (cache.get('p' + catalogo + pedido)) return json_({ ok: true, repetido: true });

  const ahora = new Date();
  const filas = items.map(function (it) {
    const cantidad = Math.max(1, Math.min(999, Math.floor(Number(it.q)) || 1));
    const precio = Math.max(0, Number(it.p) || 0);
    return [ahora, catalogo, pedido, texto_(it.n), texto_(it.id), cantidad, precio, cantidad * precio];
  });
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const ped = ss.getSheetByName(HOJA_PED);
    ped.getRange(ped.getLastRow() + 1, 1, filas.length, ENCABEZADO_PED.length).setValues(filas);
    cache.put('p' + catalogo + pedido, '1', 21600);
  } finally {
    lock.releaseLock();
  }
  return json_({ ok: true });
}

/** Evita que un texto enviado desde afuera se interprete como fórmula. */
function texto_(valor) {
  const s = String(valor == null ? '' : valor).slice(0, 200);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}
