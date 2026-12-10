/**
 * Planilla de revendedores y pedidos del catálogo.
 *
 * 1. Pegá este código en Extensiones → Apps Script de una planilla nueva.
 * 2. Elegí la función "configurar" y tocá Ejecutar (la primera vez pide permisos).
 * 3. Implementar → Nueva implementación → Aplicación web:
 *    Ejecutar como: yo · Quién tiene acceso: cualquier usuario.
 * 4. Copiá la URL de la app web al secreto PLANILLA_URL de GitHub y el token
 *    de la pestaña Configuración al secreto PLANILLA_TOKEN.
 *
 * Precios: el cliente del revendedor paga lo mismo que en tu catálogo. De la
 * ganancia (precio - costo), "Tu parte del margen" es para vos y el resto para él.
 * "Nombre de la tienda" es el título que ven sus clientes.
 * Los links de cada revendedor aparecen solos después de la siguiente actualización.
 */
const HOJA_REV = 'Revendedores';
const HOJA_CONF = 'Configuración';
const HOJA_PED = 'Pedidos';
const HOJA_RES = 'Resumen';
const ENCABEZADO_REV = ['Código', 'Nombre de la tienda', 'Nombre del revendedor', 'WhatsApp',
  'Tu parte del margen %', 'Activo', 'Catálogo para sus clientes', 'Lista privada del revendedor'];
const ENCABEZADO_PED = ['Fecha', 'Catálogo', 'Tipo', 'Pedido', 'Producto', 'Ref.', 'Cantidad', 'Precio', 'Subtotal'];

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
    rev.getRange('A:D').setNumberFormat('@');  // código, nombres y WhatsApp como texto
    rev.getRange(1, 1, 1, ENCABEZADO_REV.length).setValues([ENCABEZADO_REV]).setFontWeight('bold');
    rev.getRange(2, 1, 1, 6).setValues([['ejemplo', 'Regalos de Ejemplo', 'Juan', '5493510000000', '', 'NO']]);
    rev.setFrozenRows(1);
    rev.getRange('F2:F200').setDataValidation(
      SpreadsheetApp.newDataValidation().requireValueInList(['SI', 'NO'], true).build());
  }

  const conf = hoja_(ss, HOJA_CONF);
  if (conf.getLastRow() === 0) {
    conf.getRange('B2').setNumberFormat('@');
    conf.getRange('A1:B2').setValues([
      ['Tu parte del margen por defecto (%)', 35],
      ['Token (va en el secreto PLANILLA_TOKEN de GitHub)', token],
    ]);
    conf.getRange('A1:A2').setFontWeight('bold');
    conf.autoResizeColumns(1, 2);
  }

  const ped = hoja_(ss, HOJA_PED);
  if (ped.getLastRow() === 0) {
    ped.getRange(1, 1, 1, ENCABEZADO_PED.length).setValues([ENCABEZADO_PED]).setFontWeight('bold');
    ped.getRange('A:A').setNumberFormat('dd/mm/yyyy hh:mm');
    ped.setFrozenRows(1);
  }

  const res = hoja_(ss, HOJA_RES);
  if (res.getLastRow() === 0) {
    res.getRange('A1').setValue('Lo que más piden los clientes').setFontWeight('bold');
    res.getRange('A2').setFormula(
      '=IFERROR(QUERY(Pedidos!A:I,"select E, sum(G), sum(I) where E is not null and C = \'Cliente\' group by E ' +
      'order by sum(G) desc label E \'Producto\', sum(G) \'Unidades\', sum(I) \'Total $\'",1),"Todavía no hay pedidos")');
    res.getRange('E1').setValue('Por catálogo').setFontWeight('bold');
    res.getRange('E2').setFormula(
      '=IFERROR(QUERY(Pedidos!A:I,"select B, C, sum(G), sum(I) where B is not null group by B, C ' +
      'order by B label B \'Catálogo\', C \'Tipo\', sum(G) \'Unidades\', sum(I) \'Total $\'",1),"Todavía no hay pedidos")');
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

/** Misma clave que calcula GitHub para el link de la lista privada. */
function claveLista_(token, codigo) {
  return Utilities.computeHmacSha256Signature(codigo, token)
    .map(function (b) { return ((b + 256) % 256).toString(16).padStart(2, '0'); })
    .join('').slice(0, 12);
}

/** GitHub pide la configuración de revendedores. Requiere el token. */
function doGet(e) {
  const token = PropertiesService.getScriptProperties().getProperty('TOKEN');
  if (!token || !e || !e.parameter || e.parameter.token !== token) {
    return json_({ error: 'token incorrecto' });
  }
  const ss = SpreadsheetApp.getActive();
  const parte = ss.getSheetByName(HOJA_CONF).getRange('B1').getDisplayValue();
  const rev = ss.getSheetByName(HOJA_REV);
  const filas = Math.max(rev.getLastRow() - 1, 0);
  const valores = filas ? rev.getRange(2, 1, filas, 6).getValues() : [];
  const vistos = filas ? rev.getRange(2, 1, filas, 6).getDisplayValues() : [];
  const revendedores = valores.map(function (r, i) {
    return {
      codigo: String(r[0]).trim(),
      nombre: String(r[1]).trim(),
      persona: String(r[2]).trim(),
      whatsapp: String(r[3]).replace(/\D/g, ''),
      parte: vistos[i][4],
      activo: String(vistos[i][5]).trim(),
    };
  });
  const sitio = String(e.parameter.sitio || '');
  if (filas && /^https:\/\/[^\s"]+\/$/.test(sitio)) {
    rev.getRange(2, 7, filas, 2).setValues(revendedores.map(function (r) {
      const codigo = r.codigo.toLowerCase();
      if (!codigo) return ['', ''];
      const base = sitio + codigo + '/';
      return [base, base + 'lista-' + claveLista_(token, codigo) + '/'];
    }));
  }
  return json_({ parte_por_defecto: parte, revendedores: revendedores });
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
  const partes = String(datos.catalogo || '').split('/');
  const catalogo = partes[0];
  const tipo = partes[1] === 'compra' ? 'Compra del revendedor' : 'Cliente';
  const pedido = String(datos.pedido || '');
  const items = Array.isArray(datos.items) ? datos.items.slice(0, 100) : [];
  if ((catalogo !== 'propio' && codigos.indexOf(catalogo) < 0) ||
      !/^[A-Z0-9]{4,12}$/.test(pedido) || !items.length) {
    return json_({ ok: false });
  }
  const cache = CacheService.getScriptCache();
  if (cache.get('p' + catalogo + tipo + pedido)) return json_({ ok: true, repetido: true });

  const ahora = new Date();
  const filas = items.map(function (it) {
    const cantidad = Math.max(1, Math.min(999, Math.floor(Number(it.q)) || 1));
    const precio = Math.max(0, Number(it.p) || 0);
    return [ahora, catalogo, tipo, pedido, texto_(it.n), texto_(it.id), cantidad, precio, cantidad * precio];
  });
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const ped = ss.getSheetByName(HOJA_PED);
    ped.getRange(ped.getLastRow() + 1, 1, filas.length, ENCABEZADO_PED.length).setValues(filas);
    cache.put('p' + catalogo + tipo + pedido, '1', 21600);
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
