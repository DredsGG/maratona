// Rollback do storage (portão, passo 7): a versão do HEAD grava o storage; a versão da origin/main abre sobre ele.
// Mesmo perfil do Chromium e mesma pasta de extensão (o id da extensão descompactada vem do caminho): o teste grava com
// a pasta = HEAD, fecha o navegador, troca o CONTEÚDO da pasta pela main (git archive) e abre de novo no mesmo perfil.
// Confere: abre sem erro no console (fundo e página), lê os ajustes (storage.sync) e a Fila (mt.fila.*).
// Uso: node rollback-e2e.mjs <pasta-HEAD> <pasta-main>
import { chromium } from 'playwright';
import path from 'path';
import { fileURLToPath } from 'url';
import os from 'os';
import fs from 'fs';
import { DB, handle } from './fila-mock.mjs';

const HEAD = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '../extension'));
const MAIN = path.resolve(process.argv[3] || '');
if (!process.argv[3] || !fs.existsSync(path.join(MAIN, 'manifest.json'))) { console.error('uso: node rollback-e2e.mjs <pasta-HEAD> <pasta-main com manifest.json>'); process.exit(2); }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = true;
const check = (name, cond, info) => { if (!cond) ok = false; console.log((cond ? '✔' : '✘') + ' ' + name + (info !== undefined ? '  ' + JSON.stringify(info) : '')); };
const until = async (fn, ms = 15000, step = 100) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await wait(step); } return null; };
const manifestVer = (d) => JSON.parse(fs.readFileSync(path.join(d, 'manifest.json'), 'utf8')).version;

const stamp = Date.now();
const PERFIL = path.join(os.tmpdir(), 'mt-rollback-perfil-' + stamp);
const PASTA = path.join(os.tmpdir(), 'mt-rollback-ext-' + stamp); // caminho fixo = id fixo da extensão
const trocar = (de) => { fs.rmSync(PASTA, { recursive: true, force: true }); fs.cpSync(de, PASTA, { recursive: true }); };

async function abrir() {
  const ctx = await chromium.launchPersistentContext(PERFIL, {
    channel: 'chromium', headless: true, viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1, locale: 'pt-BR',
    args: [`--disable-extensions-except=${PASTA}`, `--load-extension=${PASTA}`, '--headless=new'],
  });
  await ctx.route('https://www.crunchyroll.com/**', (r) => {
    const req = r.request();
    const out = handle({ method: req.method(), url: req.url(), headers: req.headers(), body: req.postData() });
    if (out) return r.fulfill({ status: out.status, contentType: out.type, body: out.body });
    return r.fulfill({ status: 200, contentType: 'text/html', body: '<h1>outra página</h1>' });
  });
  await ctx.route('https://github.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<h1>github</h1>' }));
  let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const erros = [];
  const olhar = (w) => w.on('console', (m) => { if (m.type() === 'error') erros.push('sw: ' + m.text()); });
  olhar(sw);
  ctx.on('page', (pg) => { pg.on('pageerror', (e) => erros.push('página: ' + e.message)); pg.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) erros.push('página: ' + m.text()); }); });
  return { ctx, sw, erros };
}
const rings = (p) => p.evaluate(() => [...document.querySelectorAll('maratona-ring')].map((h) => ({ sid: h.dataset.sid, txt: h.shadowRoot.querySelector('.rg .nm').textContent })));
const lerStorage = async (sw) => sw.evaluate(async () => {
  const sync = await chrome.storage.sync.get(null), local = await chrome.storage.local.get(null);
  const fila = {}; for (const k of Object.keys(local)) if (k.startsWith('mt.fila.')) fila[k] = local[k];
  return { sync, fila, versao: chrome.runtime.getManifest().version };
});

try {
  // ── 1) versão do HEAD grava o storage ──
  trocar(HEAD);
  let { ctx, sw, erros } = await abrir();
  const verHead = await sw.evaluate(() => chrome.runtime.getManifest().version);
  check('fase 1: abriu a versão do HEAD', verHead === manifestVer(HEAD), verHead);
  await wait(1200);
  for (const pg of ctx.pages()) if (pg.url().includes('COMO-INSTALAR')) await pg.close();
  await sw.evaluate(() => chrome.storage.local.set({ 'mt.onboard': { tutorial: 'visto', visto: chrome.runtime.getManifest().version, novLidas: chrome.runtime.getManifest().version }, 'mt.fila.bg': Date.now(), 'mt.fila.recolhido': false }));
  let p = await ctx.newPage();
  await p.goto('https://www.crunchyroll.com/pt-br/watchlist');
  const r1 = await until(async () => { const r = await rings(p); return r.length >= 3 && r.every((x) => /%$/.test(x.txt)) ? r : null; });
  check('fase 1: Fila com progresso na versão do HEAD', !!r1, r1);
  await sw.evaluate(() => chrome.storage.sync.set({ lang: 'en', recap: false, keepIntro: { S1: true }, fila: false }));
  await wait(500);
  // a Fila desligada nos ajustes não pode apagar o que ela guardou; ligada de novo, volta a mostrar
  await sw.evaluate(() => chrome.storage.sync.set({ fila: true })); await wait(500);
  const antes = await lerStorage(sw);
  check('fase 1: storage da Fila gravado (cache e known)', !!antes.fila['mt.fila.cache'] && !!antes.fila['mt.fila.known'], Object.keys(antes.fila));
  check('fase 1: ajustes gravados no sync', antes.sync.lang === 'en' && antes.sync.recap === false && antes.sync.fila === true, antes.sync);
  const errosHead = erros.length;
  await sw.evaluate(() => chrome.storage.sync.set({ fila: false })); // deixa DESLIGADA para a prova de que a main lê o ajuste
  await wait(500);
  await ctx.close();

  // ── 2) versão da main sobre o mesmo storage ──
  trocar(MAIN);
  ({ ctx, sw, erros } = await abrir());
  const verMain = await sw.evaluate(() => chrome.runtime.getManifest().version);
  check('fase 2: abriu a versão da origin/main sobre o mesmo perfil', verMain === manifestVer(MAIN), { main: verMain, head: verHead });
  await wait(1500);
  const depois = await lerStorage(sw);
  check('fase 2: ajustes do sync intactos (lang, recap, keepIntro)', depois.sync.lang === 'en' && depois.sync.recap === false && JSON.stringify(depois.sync.keepIntro) === JSON.stringify({ S1: true }), depois.sync);
  check('fase 2: a Fila (mt.fila.*) continua lá, com o mesmo cache e known', JSON.stringify(depois.fila['mt.fila.cache']) === JSON.stringify(antes.fila['mt.fila.cache']) && JSON.stringify(depois.fila['mt.fila.known']) === JSON.stringify(antes.fila['mt.fila.known']), Object.keys(depois.fila));
  p = await ctx.newPage();
  await p.goto('https://www.crunchyroll.com/pt-br/watchlist');
  await until(async () => p.evaluate(() => !!document.querySelector('maratona-ui')), 10000);
  await wait(2500);
  check('fase 2: a main lê o ajuste "Fila desligada": nenhuma rodelinha', (await rings(p)).length === 0, await rings(p));
  await sw.evaluate(() => chrome.storage.sync.set({ fila: true }));
  const r2 = await until(async () => { const r = await rings(p); return r.length >= 3 && r.every((x) => /%$/.test(x.txt)) ? r : null; }, 15000);
  check('fase 2: ligando a Fila de novo, a main mostra o progresso da Fila', !!r2 && JSON.stringify(r2.map((x) => x.txt)) === JSON.stringify((r1 || []).map((x) => x.txt)), { r1: r1 && r1.map((x) => x.txt), r2: r2 && r2.map((x) => x.txt) });
  const fim = await lerStorage(sw);
  check('fase 2: ajustes ainda intactos depois de usar', fim.sync.lang === 'en' && fim.sync.recap === false, fim.sync);
  check('fase 2: sem erro no console (fundo e página) com o storage da versão do HEAD', erros.length === 0, erros);
  check('fase 1: o HEAD também abriu sem erro no console', errosHead === 0, errosHead);
  await ctx.close();
} finally {
  for (const d of [PERFIL, PASTA]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} }
}
console.log(ok ? '\nTUDO PASSOU' : '\nFALHOU');
process.exit(ok ? 0 : 1);
