// Links do Release (sw.js procurar/aplicar): só github.com/DredsGG/maratona/releases/ vale; o resto cai na página padrão e nenhum download.
// Uso: node sw-links-e2e.mjs <pasta-da-extensao>
process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = '1';
const { chromium } = await import('playwright');
import path from 'path';
import { fileURLToPath } from 'url';
import os from 'os';
import fs from 'fs';
import { routes } from './mock.mjs';

const EXT = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '../extension'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = true;
const check = (name, cond, info) => { if (!cond) ok = false; console.log((cond ? '✔' : '✘') + ' ' + name + (info !== undefined ? '  ' + JSON.stringify(info) : '')); };
const PADRAO = 'https://github.com/DredsGG/maratona/releases/latest';
const BOM_PAG = 'https://github.com/DredsGG/maratona/releases/tag/v9.9.9';
const BOM_ZIP = 'https://github.com/DredsGG/maratona/releases/download/v9.9.9/maratona-v9.9.9.zip';

const PERFIL = path.join(os.tmpdir(), 'mt-swlinks-' + Date.now());
let ctx;
try {
  ctx = await chromium.launchPersistentContext(PERFIL, {
    channel: 'chromium', headless: true, viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1, locale: 'pt-BR',
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--headless=new'],
  });
  await routes(ctx, 'pt', { events: true });
  let resposta = { tag_name: 'v9.9.9', name: 'Maratona 9.9.9', body: 'teste', html_url: BOM_PAG, assets: [{ name: 'm.zip', browser_download_url: BOM_ZIP }] };
  await ctx.route('https://api.github.com/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(resposta) }));
  await ctx.route(/^https:\/\/(github\.com|evil\.example)\//, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<h1>x</h1>' }));

  let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const extId = sw.url().split('/')[2];
  await wait(1500);
  const guia = await ctx.newPage(); await guia.goto(`chrome-extension://${extId}/COMO-INSTALAR.html`);
  const swNow = () => ctx.serviceWorkers().filter((w) => w.url().includes(extId)).at(-1);
  const espiar = () => swNow().evaluate(() => { globalThis.__dl = []; globalThis.__tabs = []; chrome.tabs.create = async (o) => { globalThis.__tabs.push(o.url); return { id: 1 }; }; chrome.downloads.download = async (o) => { globalThis.__dl.push(o.url); return 1; }; });
  const baixou = () => swNow().evaluate(() => globalThis.__dl);
  const enviar = (cmd) => guia.evaluate((cmd) => chrome.runtime.sendMessage({ type: 'maratona:update', cmd }).then((r) => ({ r }), (e) => ({ erro: String(e && e.message || e) })), cmd);
  const gravar = (o) => guia.evaluate((o) => chrome.storage.local.set({ 'mt.update': o }), o);
  const lerUpd = () => guia.evaluate(() => chrome.storage.local.get('mt.update').then((r) => r['mt.update'] || null));
    const abertas = () => swNow().evaluate(() => globalThis.__tabs);
  const aberta = async (url) => { for (let i = 0; i < 60; i++) { if ((await abertas()).includes(url)) return true; await wait(100); } return false; };
  const limpar = async () => { await espiar(); };

  // 1) storage adulterado: página e zip fora do padrão
  await limpar();
  await gravar({ ultima: '9.9.9', disponivel: true, pagina: 'https://evil.example/', zip: 'https://github.com/outro/repo/releases/download/x.zip' });
  await enviar('apply');
  check('1a: abre a página padrão', await aberta(PADRAO), { abas: await abertas() });
  check('1b: não chama downloads.download', (await baixou()).length === 0, await baixou());
  check('1c: nenhuma aba evil.example', !(await abertas()).some((u) => /evil\.example/.test(u)));

  // 2) zip do repo certo mas página de outro repo
  await limpar();
  await gravar({ ultima: '9.9.9', disponivel: true, pagina: 'https://github.com/DredsGG/maratona-falso/releases/', zip: 'https://github.com/DredsGG/maratona-falso/releases/download/x.zip' });
  await enviar('apply');
  check('2: prefixo parecido (maratona-falso) também cai no padrão e sem download', (await baixou()).length === 0 && await aberta(PADRAO));

  // 3) caminho legítimo continua baixando o zip
  await limpar();
  await gravar({ ultima: '9.9.9', disponivel: true, pagina: BOM_PAG, zip: BOM_ZIP });
  await enviar('apply');
  const d = await baixou();
  check('3: links legítimos: baixa o zip do Release', d.length === 1 && d[0] === BOM_ZIP, d);

  // 4) procurar() não grava link ruim vindo da API
  resposta = { tag_name: 'v9.9.9', name: 'Maratona 9.9.9', body: 'teste', html_url: 'https://evil.example/p', assets: [{ name: 'm.zip', browser_download_url: 'https://evil.example/m.zip' }] };
  await guia.evaluate(() => chrome.storage.local.remove('mt.update'));
  await enviar('check');
  const u = await lerUpd();
  check('4: check grava página padrão e zip null quando a API manda link de fora', u && u.pagina === PADRAO && u.zip === null, u && { pagina: u.pagina, zip: u.zip });

  // 5) procurar() com links bons grava como vieram
  resposta = { tag_name: 'v9.9.9', name: 'Maratona 9.9.9', body: 'teste', html_url: BOM_PAG, assets: [{ name: 'm.zip', browser_download_url: BOM_ZIP }] };
  await enviar('check');
  const v = await lerUpd();
  check('5: check com links do Release grava os links', v && v.pagina === BOM_PAG && v.zip === BOM_ZIP, v && { pagina: v.pagina, zip: v.zip });
} finally {
  if (ctx) await ctx.close().catch(() => {});
  try { fs.rmSync(PERFIL, { recursive: true, force: true }); } catch (_) {}
}
console.log(ok ? 'TUDO PASSOU' : 'FALHOU');
process.exit(ok ? 0 : 1);
