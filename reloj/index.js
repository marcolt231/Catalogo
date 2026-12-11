// Reloj de compralo.ar: Cloudflare lo ejecuta a horario (ver wrangler.toml)
// y le pide a GitHub que corra la actualizacion del catalogo.
const URL_GITHUB =
  "https://api.github.com/repos/marcolt231/Catalogo/actions/workflows/catalogo.yml/dispatches";

export async function lanzar(env, pedir = fetch) {
  const r = await pedir(URL_GITHUB, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.GH_TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "compralo-reloj",
    },
    body: JSON.stringify({ ref: "main" }),
  });
  if (r.status !== 204) {
    throw new Error(`GitHub respondio ${r.status}: ${(await r.text()).slice(0, 200)}`);
  }
}

export default {
  async scheduled(evento, env, ctx) {
    ctx.waitUntil(lanzar(env));
  },
};
