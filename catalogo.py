#!/usr/bin/env python3
"""Genera catalogo.html a partir de la tienda WooCommerce, con recargo incluido.

El margen puede ser fijo ("100") o progresivo, con puntos costo:porcentaje
("7000:100,15000:70,50000:70,80000:60"). Entre dos puntos el porcentaje cambia
de a poco; antes del primero y despues del ultimo queda fijo.

La tienda de origen se toma de la variable de entorno FUENTE (o --fuente).

Uso:  python catalogo.py --margen 100 --whatsapp 549351XXXXXXX --nombre "Mi Tienda"
"""
import argparse, concurrent.futures, datetime, hashlib, html, json, math, os, sys, time
import urllib.parse, urllib.request

RUTA = "/wp-json/wc/store/v1/products?per_page=100&page={}"

def descargar(fuente):
    api = fuente.rstrip("/") + RUTA
    todos, pagina = [], 1
    while True:
        for intento in range(3):
            try:
                req = urllib.request.Request(api.format(pagina), headers={"User-Agent": "Mozilla/5.0"})
                with urllib.request.urlopen(req, timeout=60) as r:
                    lote = json.load(r)
                    total = int(r.headers.get("X-WP-TotalPages") or 0)
                break
            except Exception as e:
                if intento == 2:
                    raise
                print(f"pagina {pagina}: reintento ({e})", file=sys.stderr)
                time.sleep(10 * (intento + 1))
        todos += lote
        print(f"pagina {pagina}/{total or '?'}: {len(todos)} productos", file=sys.stderr)
        if not lote or (total and pagina >= total) or len(lote) < 100:
            return todos
        pagina += 1
        time.sleep(1)  # no saturar al proveedor

def leer_margen(texto):
    """"100" -> [(0,100)]; "7000:100,15000:70" -> puntos (costo, %).
    Acepta "7.000", "$7000" y "100%". Frena ante valores absurdos."""
    def costo(x):
        return float(x.replace("$", "").replace(".", ""))
    def pct(x):
        v = float(x.replace("%", "").replace(",", "."))
        if not 1 <= v <= 500:
            raise ValueError(f"recargo {v}% fuera de rango (1 a 500)")
        return v
    texto = texto.replace(" ", "")
    if ":" not in texto:
        return [(0.0, pct(texto))]
    puntos = []
    for parte in texto.split(","):
        c, sep, m = parte.partition(":")
        if not sep:
            raise ValueError(f"'{parte}' tiene que ser costo:porcentaje")
        puntos.append((costo(c), pct(m)))
    puntos.sort()
    if len({c for c, _ in puntos}) != len(puntos):
        raise ValueError("hay dos puntos con el mismo costo")
    return puntos

def porcentaje(costo, puntos):
    if costo <= puntos[0][0]:
        return puntos[0][1]
    for (c1, m1), (c2, m2) in zip(puntos, puntos[1:]):
        if costo <= c2:
            return m1 + (m2 - m1) * (costo - c1) / (c2 - c1)
    return puntos[-1][1]

def bajar_fotos(datos, carpeta, descargar_url=None):
    """Copia las fotos junto al catalogo. Si una falla, el producto sale sin foto."""
    def bajar(url):
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=30) as r:
            if not r.headers.get("Content-Type", "").startswith("image/"):
                raise ValueError("no es una imagen")
            return r.read()
    descargar_url = descargar_url or bajar
    destino = os.path.join(carpeta, "img")
    os.makedirs(destino, exist_ok=True)

    def una(p):
        url = p["i"]
        if not url:
            return
        ext = os.path.splitext(urllib.parse.urlsplit(url).path)[1].lower()
        if ext not in (".jpg", ".jpeg", ".png", ".webp", ".gif"):
            ext = ".jpg"
        nombre = hashlib.sha1(url.encode()).hexdigest()[:16] + ext
        ruta = os.path.join(destino, nombre)
        if os.path.exists(ruta) and os.path.getsize(ruta) > 0:
            p["i"] = "img/" + nombre  # ya estaba de una corrida anterior
            return
        p["i"] = ""
        try:
            contenido = descargar_url(urllib.parse.quote(url, safe=":/?&=%"))
            with open(ruta, "wb") as f:
                f.write(contenido)
            p["i"] = "img/" + nombre
        except Exception as e:
            print(f"sin foto: {p['n']} ({e})", file=sys.stderr)

    with concurrent.futures.ThreadPoolExecutor(4) as grupo:
        list(grupo.map(una, datos))
    usadas = {os.path.basename(p["i"]) for p in datos if p["i"]}
    for viejo in os.listdir(destino):
        if viejo not in usadas:
            os.remove(os.path.join(destino, viejo))  # foto de un producto que ya no esta
    con = sum(1 for p in datos if p["i"])
    print(f"fotos: {con}/{len(datos)}", file=sys.stderr)
    return con

def nombre_categoria(nombre):
    n = html.unescape(nombre).strip()
    return n.capitalize() if n.isupper() else n

def preparar(productos, tramos, redondeo, excluir=()):
    """Devuelve SOLO datos publicables: el costo nunca llega al HTML."""
    fuera = {x.strip().lower() for x in excluir if x.strip()}
    salida = []
    for p in productos:
        pr = p.get("prices") or {}
        costo = int(pr.get("price") or 0) / 10 ** int(pr.get("currency_minor_unit") or 0)
        nombre = html.unescape(p.get("name", "")).strip()
        if costo <= 0 or not p.get("is_in_stock", True) or not p.get("is_purchasable", True) or nombre.lower() in fuera:
            continue
        pct = porcentaje(costo, tramos)
        venta = math.ceil(round(costo * (100 + pct) / 100, 4) / redondeo) * redondeo
        imgs = p.get("images") or []
        cats = [nombre_categoria(c["name"]) for c in p.get("categories", [])]
        salida.append({
            "id": p.get("id") or nombre,
            "n": nombre,
            "p": int(venta),
            "v": bool(p.get("has_options")),
            "i": (imgs[0].get("thumbnail") or imgs[0].get("src")) if imgs else "",
            "c": [c for c in cats if not c.lower().startswith("importaci")],
        })
    return sorted(salida, key=lambda x: x["n"].lower())

PLANTILLA = r"""<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>__NOMBRE__</title>
<meta name="theme-color" content="#1746a2">
<meta name="description" content="Juguetes, verano, hogar y más. Armá tu pedido y mandalo por WhatsApp.">
<meta property="og:title" content="__NOMBRE__">
<meta property="og:description" content="Juguetes, verano, hogar y más. Armá tu pedido y mandalo por WhatsApp.">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,700;12..96,800&family=Figtree:wght@400;600;700&display=swap">
<style>
:root{--azul:#1746a2;--sol:#ffd23f;--tinta:#13213c;--fondo:#eef3fb;--blanco:#fff;--verde:#137a43}
*{box-sizing:border-box}
body{margin:0;font:400 16px/1.4 Figtree,system-ui,sans-serif;background:var(--fondo);color:var(--tinta);padding-bottom:96px}
h1,h2,.precio{font-family:"Bricolage Grotesque",Figtree,sans-serif}
button,input,select{font:inherit;color:inherit}
button{cursor:pointer;border:0}
:focus-visible{outline:3px solid #f2711c;outline-offset:2px}
.ancho{max-width:1160px;margin:0 auto;padding:0 14px}
header{background:var(--azul);color:#fff;padding:28px 0 40px}
h1{margin:0;font-size:clamp(2rem,9vw,3.6rem);line-height:1;font-weight:800;overflow-wrap:anywhere}
header p{margin:10px 0 0;max-width:34ch;font-size:1.05rem}
.barra{position:sticky;top:0;z-index:2;background:var(--fondo);padding:10px 14px 6px;margin-top:-18px;border-radius:20px 20px 0 0}
.fila{display:flex;gap:8px}
#q{flex:1;min-width:0;padding:13px 18px;border:2px solid transparent;border-radius:99px;background:#fff}
#q:focus{border-color:var(--azul)}
#o{border:0;border-radius:99px;background:#fff;padding:0 10px;max-width:42%}
#cats{display:flex;gap:8px;overflow-x:auto;padding:10px 0 4px;scrollbar-width:none}
#cats button{white-space:nowrap;padding:8px 15px;border-radius:99px;background:#fff;font-weight:600}
#cats button[aria-pressed=true]{background:var(--tinta);color:#fff}
#m{display:grid;grid-template-columns:repeat(auto-fill,minmax(158px,1fr));gap:12px;padding-top:8px}
article{background:#fff;border-radius:18px;padding:8px;display:flex;flex-direction:column;min-width:0}
.foto{aspect-ratio:1;border-radius:12px;overflow:hidden;background:#f6f7f9}
.foto img{width:100%;height:100%;object-fit:contain}
.precio{align-self:flex-start;position:relative;margin:-14px 0 0 -2px;background:var(--sol);padding:4px 12px 4px 22px;font-weight:800;font-size:1.2rem;border-radius:4px 10px 10px 4px;transform:rotate(-2deg)}
.precio::before{content:"";position:absolute;left:8px;top:50%;width:7px;height:7px;margin-top:-3.5px;border-radius:50%;background:#fff}
.precio small{font:600 .7rem Figtree,sans-serif;margin-right:4px}
h2{font-size:.95rem;font-weight:700;margin:8px 4px 10px;flex:1;line-height:1.25;overflow-wrap:anywhere}
.sumar{width:100%;padding:11px;border-radius:12px;background:var(--azul);color:#fff;font-weight:700}
.cant{display:flex;align-items:center;justify-content:space-between;background:var(--fondo);border-radius:12px;font-weight:700}
.cant button{width:44px;height:44px;background:var(--azul);color:#fff;border-radius:12px;font-size:1.3rem}
#mas{display:block;margin:20px auto;padding:13px 30px;border-radius:99px;background:#fff;font-weight:700}
#vacio{text-align:center;padding:40px 10px}
#barraPedido{position:fixed;left:12px;right:12px;bottom:12px;max-width:560px;margin:auto;display:flex;justify-content:space-between;padding:17px 22px;border-radius:99px;background:var(--verde);color:#fff;font-weight:700;box-shadow:0 8px 24px #13213c55;z-index:3}
[hidden]{display:none!important}
dialog{border:0;padding:20px;width:min(560px,100%);max-height:85dvh;border-radius:22px 22px 0 0;margin:auto auto 0;color:var(--tinta)}
dialog::backdrop{background:#13213c99}
dialog h3{margin:0 0 6px;font-size:1.4rem;font-family:"Bricolage Grotesque",sans-serif}
.item{display:grid;grid-template-columns:1fr 130px;gap:10px;align-items:center;padding:10px 0;border-bottom:1px solid #dde4f0}
.total{display:flex;justify-content:space-between;font-weight:700;font-size:1.2rem;padding:14px 0}
#enviar{display:block;text-align:center;padding:15px;border-radius:99px;background:var(--verde);color:#fff;font-weight:700;text-decoration:none}
#cerrar{width:100%;padding:12px;margin-top:8px;background:none;font-weight:600}
footer{padding:28px 14px;font-size:.85rem;color:#4a5875;text-align:center}
</style></head><body>
<header><div class="ancho"><h1>__NOMBRE__</h1><p>Elegí lo que te gusta, sumalo al pedido y mandanos la lista por WhatsApp.</p></div></header>
<div class="barra ancho">
  <div class="fila">
    <input id="q" type="search" placeholder="Buscar producto" aria-label="Buscar producto">
    <select id="o" aria-label="Ordenar"><option value="">Destacados</option><option value="1">Menor precio</option><option value="-1">Mayor precio</option></select>
  </div>
  <nav id="cats" aria-label="Categorías"></nav>
</div>
<main class="ancho"><div id="m"></div><p id="vacio" hidden>No encontramos ese producto. Probá con otra palabra o elegí “Todo”.</p><button id="mas" hidden>Ver más productos</button></main>
<footer class="ancho">Precios actualizados el __FECHA__. Sujetos a disponibilidad de stock.</footer>
<button id="barraPedido" hidden></button>
<dialog id="d" aria-label="Tu pedido"><h3>Tu pedido</h3><div id="lista"></div><div class="total"><span>Total</span><span id="total"></span></div><a id="enviar" target="_blank" rel="noopener">Enviar pedido por WhatsApp</a><button id="cerrar">Seguir mirando</button></dialog>
<script>
const D=__DATOS__, WA="__WA__";
const $=id=>document.getElementById(id);
const el=(t,cl,x)=>{const e=document.createElement(t);if(cl)e.className=cl;if(x!==undefined)e.textContent=x;return e};
const plata=n=>"$"+n.toLocaleString("es-AR");
const norm=s=>s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
const porId=new Map(D.map(p=>[String(p.id),p]));
let pedido={};
try{for(const[k,v]of Object.entries(JSON.parse(localStorage.getItem("pedido-catalogo"))||{}))if(porId.has(k)&&v>0)pedido[k]=v}catch(e){}
const primero=["Juguetes","Navidad","Verano"];
const cuenta={};D.forEach(p=>p.c.forEach(c=>cuenta[c]=(cuenta[c]||0)+1));
const rango=c=>{const i=primero.indexOf(c);return i<0?3:i};
const categorias=Object.keys(cuenta).sort((a,b)=>rango(a)-rango(b)||cuenta[b]-cuenta[a]);
const peso=p=>Math.min(3,...p.c.map(rango));
let cat="",tope=40;
["",...categorias].forEach(c=>{const b=el("button","",c||"Todo");b.setAttribute("aria-pressed",c===cat);b.onclick=()=>{cat=c;tope=40;[...$("cats").children].forEach(x=>x.setAttribute("aria-pressed",x===b));ver()};$("cats").append(b)});
function cambiar(id,d){pedido[id]=(pedido[id]||0)+d;if(pedido[id]<=0)delete pedido[id];try{localStorage.setItem("pedido-catalogo",JSON.stringify(pedido))}catch(e){}resumen()}
function control(p){
  const caja=el("div"),id=String(p.id);caja.dataset.id=id;pintar(caja,p);return caja;
}
function pintar(caja,p){
  const id=String(p.id),n=pedido[id]||0;
  const boton=(txt,d,etq,cl)=>{const b=el("button",cl,txt);b.setAttribute("aria-label",etq+" "+p.n);b.onclick=()=>{cambiar(id,d);document.querySelectorAll("[data-id]").forEach(c=>{if(c.dataset.id===id)pintar(c,p)});const f=caja.querySelector("button:last-child");if(f)f.focus()};return b};
  if(!n){caja.className="";caja.replaceChildren(boton("Sumar al pedido",1,"Sumar","sumar"));return}
  caja.className="cant";caja.replaceChildren(boton("−",-1,"Quitar uno de",""),el("span","",n),boton("+",1,"Sumar uno de",""));
}
function ver(){
  const palabras=norm($("q").value).split(/\s+/).filter(Boolean),orden=+$("o").value;
  const f=D.filter(p=>(!cat||p.c.includes(cat))&&palabras.every(w=>norm(p.n).includes(w)))
    .sort((a,b)=>orden?(a.p-b.p)*orden:peso(a)-peso(b)||a.n.localeCompare(b.n,"es"));
  $("m").replaceChildren(...f.slice(0,tope).map(p=>{
    const a=el("article"),foto=el("div","foto"),pr=el("div","precio");
    if(p.i){const img=el("img");img.src=p.i;img.alt="";img.loading="lazy";img.onerror=()=>img.remove();foto.append(img)}
    if(p.v)pr.append(el("small","","desde"));pr.append(plata(p.p));
    a.append(foto,pr,el("h2","",p.n),control(p));return a;
  }));
  $("vacio").hidden=f.length>0;$("mas").hidden=f.length<=tope;
}
function resumen(){
  const items=Object.entries(pedido).map(([id,n])=>[porId.get(id),n]);
  const unidades=items.reduce((s,[,n])=>s+n,0),total=items.reduce((s,[p,n])=>s+p.p*n,0);
  $("barraPedido").hidden=!unidades;
  $("barraPedido").replaceChildren(el("span","","Ver pedido ("+unidades+")"),el("span","",plata(total)));
  $("total").textContent=plata(total);
  const texto=["Hola! Quiero hacer este pedido:",...items.map(([p,n])=>n+" x "+p.n+" - "+plata(p.p*n)+(p.v?" (consultar opciones)":"")),"Total: "+plata(total)].join("\n");
  $("enviar").href="https://wa.me/"+WA+"?text="+encodeURIComponent(texto);
  $("enviar").hidden=!unidades;
}
$("barraPedido").onclick=()=>{$("lista").replaceChildren(...Object.keys(pedido).map(id=>{const p=porId.get(id),fila=el("div","item");fila.append(el("span","",p.n+" · "+plata(p.p)),control(p));return fila}));$("d").showModal()};
$("cerrar").onclick=()=>$("d").close();
$("q").oninput=$("o").onchange=()=>{tope=40;ver()};
$("mas").onclick=()=>{tope+=40;ver()};
resumen();ver();
</script></body></html>
"""

def render(datos, nombre, wa):
    js = json.dumps(datos, ensure_ascii=False).replace("<", "\\u003c")
    wa = "".join(x for x in wa if x.isdigit())
    return (PLANTILLA.replace("__NOMBRE__", html.escape(nombre))
            .replace("__FECHA__", datetime.date.today().strftime("%d/%m/%Y"))
            .replace("__WA__", wa).replace("__DATOS__", js))

if __name__ == "__main__":
    a = argparse.ArgumentParser()
    a.add_argument("--margen", required=True, help="%% fijo o progresivo, ej. 7000:100,15000:70,50000:70,80000:60")
    a.add_argument("--whatsapp", required=True)
    a.add_argument("--fuente", default=os.environ.get("FUENTE", ""), help="web de la tienda de origen")
    a.add_argument("--nombre", default="Catálogo")
    a.add_argument("--redondeo", type=int, default=100)
    a.add_argument("--salida", default="catalogo.html")
    a.add_argument("--excluir", default="Juego de cartas UNO,Jenga uno Stacko",
                   help="nombres exactos a no publicar, separados por coma")
    o = a.parse_args()
    if not o.fuente.startswith("http"):
        sys.exit("Falta la tienda de origen (secreto FUENTE).")
    datos = preparar(descargar(o.fuente), leer_margen(o.margen), o.redondeo, o.excluir.split(","))
    if not datos:
        sys.exit("No se obtuvo ningun producto; no se pisa el catalogo anterior.")
    bajar_fotos(datos, os.path.dirname(o.salida) or ".")
    with open(o.salida, "w", encoding="utf-8") as f:
        f.write(render(datos, o.nombre, o.whatsapp))
    print(f"{o.salida}: {len(datos)} productos")
