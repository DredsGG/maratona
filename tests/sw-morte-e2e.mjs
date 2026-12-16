// Morte do service worker (portão, passo 6): para o fundo (sw.js) DE VERDADE (CDP ServiceWorker.stopWorker) num ponto
// conhecido de cada fluxo e confere o estado EXATO depois de morrer e depois de acordar. Cada fluxo parte de estado limpo.
// O ponto é "segurado" assim: o fetch/download/executeScript/set/setBadgeText fica pendurado (rota do Playwright ou função
// trocada dentro do próprio SW; a troca morre junto com ele, então o SW novo nasce com as funções de verdade).
// Fluxos de src/sw.js: check, check-soft, apply (atualizar), dismiss (dispensar), selo no ícone, reinjetar nas abas, sender do onMessage.
// Uso: node sw-morte-e2e.mjs <pasta-da-extensao>
process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = '1'; // deixa o ctx.route enxergar o fetch do fundo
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
const until = async (fn, ms = 15000, step = 100) => { const end = Date.now() + ms; while (Date.now() < end) { let v = null; try { v = await fn(); } catch (_) { v = null; } if (v) return v; await wait(step); } return null; };
const ordena = (o) => (Array.isArray(o) ? o.map(ordena) : o && typeof o === 'object' ? Object.fromEntries(Object.keys(o).sort().map((k) => [k, ordena(o[k])])) : o);
const igual = (a, b) => JSON.stringify(ordena(a)) === JSON.stringify(ordena(b));

const PERFIL = path.join(os.tmpdir(), 'mt-swmorte-' + Date.now());
const ctx = await chromium.launchPersistentContext(PERFIL, {
  channel: 'chromium', headless: true, viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1, locale: 'pt-BR',
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--headless=new', '--remote-debugging-port=0'],
});
try {
  await routes(ctx, 'pt', { events: true });
  let apiPedidos = 0, apiSegura = null; // apiSegura: promessa que segura a resposta do GitHub (fetch no ar)
  await ctx.route('https://api.github.com/**', async (r) => {
    apiPedidos++;
    if (apiSegura) await apiSegura;
    return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({
      tag_name: 'v9.9.9', name: 'Maratona 9.9.9', body: 'teste', html_url: 'https://github.com/DredsGG/maratona/releases/tag/v9.9.9',
      assets: [{ name: 'maratona-v9.9.9.zip', browser_download_url: 'https://github.com/DredsGG/maratona/releases/download/v9.9.9/maratona-v9.9.9.zip' }] }) });
  });
  await ctx.route('https://github.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<h1>github</h1>' }));

  let [sw0] = ctx.serviceWorkers(); if (!sw0) sw0 = await ctx.waitForEvent('serviceworker');
  const extId = sw0.url().split('/')[2];
  await wait(1500);
  let guia = ctx.pages().find((pg) => pg.url().includes('COMO-INSTALAR'));
  if (!guia) { guia = await ctx.newPage(); await guia.goto(`chrome-extension://${extId}/COMO-INSTALAR.html`); }
  const VER = await guia.evaluate(() => chrome.runtime.getManifest().version);
  const cdp = await ctx.newCDPSession(guia);
  const versoes = new Map();
  const histo = [];
  cdp.on('ServiceWorker.workerVersionUpdated', (e) => { for (const v of e.versions) { versoes.set(v.versionId, v); if (v.scriptURL.includes(extId)) histo.push((Date.now() % 100000) + ' ' + v.runningStatus); } });
  await cdp.send('ServiceWorker.enable');
  await wait(500);

  const rodando = () => [...versoes.values()].filter((v) => v.scriptURL.includes(extId) && v.runningStatus === 'running');
  const swNow = () => ctx.serviceWorkers().filter((w) => w.url().includes(extId)).at(-1); // o mais novo (a lista guarda handles velhos)
  // mata o fundo e CONFERE que morreu: o CDP informa a versão do worker como "stopped" e nenhum worker da extensão fica rodando.
  // (Não sondo o worker com evaluate: um comando CDP a um service worker parado o REINICIA. Além disso, cada fluxo exige que a
  // mensagem pendente falhe com "canal fechado", prova de que o SW morreu com ela no ar.)
  const matar = async (rot) => {
    const alvos = rodando().map((v) => v.versionId);
    for (const id of alvos) await cdp.send('ServiceWorker.stopWorker', { versionId: id }).catch((e) => console.log('  stopWorker erro:', String(e && e.message).slice(0, 120)));
    const parou = !!(await until(async () => rodando().length === 0 && alvos.every((id) => versoes.get(id) && versoes.get(id).runningStatus === 'stopped'), 4000, 25));
    check(`SW morto (${rot})`, alvos.length >= 1 && parou, { pararam: alvos.length, cdpRodando: rodando().length, ...(parou ? {} : { historico: histo.slice(-8) }) });
    return alvos.length >= 1 && parou;
  };
  const acordar = async () => { // mensagem barata ('diag') acorda o fundo e devolve o worker novo
    await guia.evaluate(() => chrome.runtime.sendMessage({ type: 'maratona:update', cmd: 'diag' })).catch(() => {});
    return until(async () => rodando().length >= 1 && swNow(), 8000, 50);
  };
  const enviar = (cmd, data) => guia.evaluate(([cmd, data]) => chrome.runtime.sendMessage({ type: 'maratona:update', cmd, data }).then((r) => ({ r }), (e) => ({ erro: String(e && e.message || e) })), [cmd, data]);
  const lerUpd = () => guia.evaluate(() => chrome.storage.local.get('mt.update').then((r) => r['mt.update'] || null));
  const gravarUpd = (o) => guia.evaluate((o) => chrome.storage.local.set({ 'mt.update': o }), o);
  const selo = () => guia.evaluate(async () => ({ txt: await chrome.action.getBadgeText({}), cor: await chrome.action.getBadgeBackgroundColor({}) }));
  const baixados = () => guia.evaluate(() => chrome.downloads.search({}).then((l) => l.length));
  const contador = (n) => until(async () => (await swNow().evaluate(() => globalThis.__seg)) >= n ? await swNow().evaluate(() => globalThis.__seg) : null, 8000, 50); // espera o contador do SW chegar a n

  // estado limpo: SW novo (sem funções trocadas), sem registro de atualização, ícone sem selo
  const limpo = async (rot) => {
    await acordar(); await matar('estado limpo: ' + rot); await acordar();
    await guia.evaluate(async () => { await chrome.storage.local.remove(['mt.update', 'mt.adiado', 'mt.fila.novos']); await chrome.action.setBadgeText({ text: '' }); });
    await wait(300);
    const u = await lerUpd(), s = await selo();
    check(`estado limpo antes do fluxo ${rot}`, u === null && s.txt === '', { upd: u, selo: s.txt });
    apiSegura = null;
  };
  const FECHADO = /closed|port|Receiving end/i;
  const semente = (extra = {}) => Object.assign({ procuradoEm: Date.now() - 11 * 60 * 1000, atual: VER, instalacao: 'development', ultima: '1.0.0', disponivel: false, urgente: false, erro: null, semRelease: false }, extra);
  const ZIP = 'https://github.com/DredsGG/maratona/releases/download/v9.9.9/maratona-v9.9.9.zip';

  // ── 0) o mecanismo ──
  await acordar(); await matar('mecanismo'); check('o fundo volta com uma mensagem depois de morto', !!(await acordar()));

  // ── 1) check: morre com o fetch ao GitHub no ar ──
  await limpo('check');
  let solta; apiSegura = new Promise((r) => { solta = r; });
  const antes1 = apiPedidos;
  const msg1 = enviar('check');
  await until(async () => apiPedidos > antes1, 8000, 50);
  check('check: ponto de morte = fetch ao GitHub pendurado (1 pedido, nenhuma resposta)', apiPedidos === antes1 + 1);
  await matar('check, fetch no ar');
  solta(); apiSegura = null;
  const r1 = await Promise.race([msg1, wait(10000).then(() => ({ travou: true }))]);
  check('check: a mensagem pendente falha com canal fechado (não fica pendurada)', !r1.travou && FECHADO.test(r1.erro || ''), r1);
  check('check: estado exato depois de morrer = nenhum registro gravado', (await lerUpd()) === null);
  await acordar();
  const r1b = await enviar('check'); const u1 = await lerUpd();
  check('check: depois de acordar, a mensagem seguinte refaz o fluxo e grava o registro exato', !!u1 && u1.ultima === '9.9.9' && u1.disponivel === true && u1.atual === VER && u1.zip === ZIP && u1.erro === null && u1.semRelease === false && !!r1b.r && r1b.r.ultima === '9.9.9', u1 && { ultima: u1.ultima, disponivel: u1.disponivel, atual: u1.atual, zip: u1.zip, erro: u1.erro });

  // ── 2) check-soft: registro velho (11 min) → procura de novo; morre com o fetch no ar ──
  await limpo('check-soft');
  const vel = semente(); await gravarUpd(vel);
  apiSegura = new Promise((r) => { solta = r; });
  const antes2 = apiPedidos;
  const msg2 = enviar('check-soft');
  await until(async () => apiPedidos > antes2, 8000, 50);
  check('check-soft: ponto de morte = fetch pendurado (registro velho força a procura)', apiPedidos === antes2 + 1);
  await matar('check-soft, fetch no ar');
  solta(); apiSegura = null;
  const r2 = await Promise.race([msg2, wait(10000).then(() => ({ travou: true }))]);
  check('check-soft: a mensagem pendente falha com canal fechado', !r2.travou && FECHADO.test(r2.erro || ''), r2);
  check('check-soft: estado exato depois de morrer = registro velho INTACTO', igual(await lerUpd(), vel), await lerUpd());
  await acordar();
  const r2b = await enviar('check-soft'); const u2 = await lerUpd();
  check('check-soft: depois de acordar, refaz: versão 9.9.9 disponível e procuradoEm renovado', !!u2 && u2.ultima === '9.9.9' && u2.disponivel === true && u2.procuradoEm > vel.procuradoEm && u2.atual === VER && !!r2b.r && r2b.r.ultima === '9.9.9', u2 && { ultima: u2.ultima, disponivel: u2.disponivel, renovado: u2.procuradoEm > vel.procuradoEm });

  // ── 3) apply: morre com o download pendurado (nenhum download começou) ──
  await limpo('apply');
  const ap = semente({ procuradoEm: Date.now(), ultima: '9.9.9', disponivel: true, zip: ZIP, pagina: 'https://github.com/DredsGG/maratona/releases/tag/v9.9.9' });
  await gravarUpd(ap); await acordar();
  const nDown0 = await baixados();
  await swNow().evaluate(() => { globalThis.__seg = 0; chrome.downloads.download = () => { globalThis.__seg++; return new Promise(() => {}); }; });
  const msg3 = enviar('apply');
  const seg3 = await contador(1);
  check('apply: ponto de morte = chrome.downloads.download pendurado (1 chamada)', seg3 === 1, seg3);
  await matar('apply, download pendurado');
  const r3 = await Promise.race([msg3, wait(10000).then(() => ({ travou: true }))]);
  check('apply: a mensagem pendente falha com canal fechado', !r3.travou && FECHADO.test(r3.erro || ''), r3);
  check('apply: estado exato depois de morrer = registro INTACTO (sem baixadoEm) e nenhum download criado', igual(await lerUpd(), ap) && (await baixados()) === nDown0, { upd: await lerUpd(), downloads: (await baixados()) - nDown0 });
  await acordar();
  const r3b = await enviar('apply'); const u3 = await lerUpd();
  const novos3 = await until(async () => ((await baixados()) - nDown0) === 1 || null, 6000, 100);
  check('apply: depois de acordar, refaz: modo "download", baixadoEm gravado, resto do registro igual e 1 download criado', !!r3b.r && r3b.r.modo === 'download' && !!u3 && typeof u3.baixadoEm === 'number' && igual(Object.assign({}, u3, { baixadoEm: 0 }), Object.assign({}, ap, { baixadoEm: 0 })) && !!novos3, { r: r3b.r, baixadoEm: u3 && typeof u3.baixadoEm, downloads: (await baixados()) - nDown0 });

  // ── 4) dismiss: morre entre a leitura e a gravação do registro (salvarUpd) ──
  await limpo('dismiss');
  const di = semente({ procuradoEm: Date.now(), ultima: '9.9.9', disponivel: true, zip: ZIP });
  await gravarUpd(di); await acordar();
  await swNow().evaluate(() => { globalThis.__seg = 0; const o = chrome.storage.local.set.bind(chrome.storage.local); chrome.storage.local.set = (v, ...r) => { if (v && v['mt.update']) { globalThis.__seg++; return new Promise(() => {}); } return o(v, ...r); }; });
  const msg4 = enviar('dismiss', '9.9.9');
  const seg4 = await contador(1);
  check('dismiss: ponto de morte = leu o registro e a gravação de mt.update está pendurada', seg4 === 1, seg4);
  await matar('dismiss, gravação pendurada');
  const r4 = await Promise.race([msg4, wait(10000).then(() => ({ travou: true }))]);
  check('dismiss: a mensagem pendente falha com canal fechado', !r4.travou && FECHADO.test(r4.erro || ''), r4);
  check('dismiss: estado exato depois de morrer = registro INTACTO (sem "dispensada")', igual(await lerUpd(), di), await lerUpd());
  await acordar();
  await enviar('dismiss', '9.9.9'); const u4 = await lerUpd();
  check('dismiss: depois de acordar, refaz: só "dispensada" = 9.9.9 muda; o resto do registro fica igual', igual(u4, Object.assign({}, di, { dispensada: '9.9.9' })), u4);

  // ── 5) selo: morre com o texto do selo decidido e ainda não aplicado ──
  await limpo('selo');
  await swNow().evaluate(() => { globalThis.__seg = 0; globalThis.__txt = null; chrome.action.setBadgeText = (o) => { globalThis.__seg++; globalThis.__txt = o && o.text; return new Promise(() => {}); }; });
  const se = semente({ procuradoEm: Date.now(), ultima: '9.9.9', disponivel: true, urgente: false });
  await gravarUpd(se); // a mudança do storage dispara selo() no SW vivo
  const seg5 = await contador(1);
  const txt5 = await swNow().evaluate(() => globalThis.__txt);
  check('selo: ponto de morte = selo() decidiu "↑" e setBadgeText está pendurado', seg5 === 1 && txt5 === '↑', { chamadas: seg5, texto: txt5 });
  await matar('selo, setBadgeText pendurado');
  const s5 = await selo();
  check('selo: estado exato depois de morrer = ícone SEM selo e registro gravado intacto', s5.txt === '' && igual(await lerUpd(), se), { selo: s5.txt });
  // item 1: ao acordar o SW refaz o selo SOZINHO a partir do storage (nenhuma regravação de mt.update aqui)
  await acordar();
  const s5b = await until(async () => { const s = await selo(); return s.txt === '↑' ? s : null; }, 8000, 100);
  check('selo: ao acordar, sem nenhum evento novo do storage, o selo "↑" laranja volta sozinho', !!s5b && igual(s5b.cor, [255, 100, 10, 255]), s5b || (await selo()));
  check('selo: o registro continua exatamente o gravado (o teste não regravou nada)', igual(await lerUpd(), se), await lerUpd());

  // ── 6) reinjetar: morre com executeScript pendurado (a página não foi tocada) ──
  await limpo('reinjetar');
  const p = await ctx.newPage();
  await p.goto('https://www.crunchyroll.com/pt-br/watch/EP1/episodio'); await p.waitForSelector('video');
  await until(async () => p.evaluate(() => !!document.querySelector('maratona-ui')), 10000);
  await p.evaluate(() => { document.querySelector('maratona-ui').setAttribute('data-marca', 'antiga'); window.__mtPaginaViva = 'mesma-pagina'; });
  const tempo0 = await p.evaluate(() => document.querySelector('video').currentTime); // só LEITURA; o teste nunca mexe no currentTime
  const cargas = []; p.on('load', () => cargas.push(Date.now()));
  const pagina = () => p.evaluate(() => ({ quadros: document.querySelectorAll('maratona-ui').length, marca: (document.querySelector('maratona-ui') || document.body).getAttribute('data-marca') }));
  check('reinjetar: estado inicial = 1 quadro, instância marcada "antiga"', igual(await pagina(), { quadros: 1, marca: 'antiga' }), await pagina());
  await acordar();
  await swNow().evaluate(() => { globalThis.__seg = 0; chrome.scripting.executeScript = () => { globalThis.__seg++; return new Promise(() => {}); }; });
  await swNow().evaluate(() => { injetarNasAbas(); });
  const seg6 = await contador(1);
  check('reinjetar: ponto de morte = executeScript pendurado (a aba da Crunchyroll foi achada)', seg6 === 1, seg6);
  await matar('reinjetar, executeScript pendurado');
  await wait(500);
  check('reinjetar: estado exato depois de morrer = página INTACTA (1 quadro, mesma instância "antiga")', igual(await pagina(), { quadros: 1, marca: 'antiga' }), await pagina());
  // item 2: ao acordar o SW refaz SOZINHO (o teste NÃO chama injetarNasAbas depois da morte)
  await acordar();
  const nova = await until(async () => { const e = await pagina(); return e.quadros === 1 && e.marca === null ? e : null; }, 10000, 100);
  check('reinjetar: ao acordar, sozinho e sem o teste chamar nada: 1 quadro, instância NOVA (a antiga cedeu)', !!nova, await pagina());
  await wait(1500);
  const fim6 = await p.evaluate(() => ({ quadros: document.querySelectorAll('maratona-ui').length, marca: (document.querySelector('maratona-ui') || document.body).getAttribute('data-marca'), viva: window.__mtPaginaViva || null, video: !!document.querySelector('video'), t: document.querySelector('video') ? document.querySelector('video').currentTime : -1 }));
  check('reinjetar: continua com 1 quadro depois de assentar (sem duplicar)', fim6.quadros === 1 && fim6.marca === null, fim6);
  check('reinjetar: a página não recarregou (marcador window.__mtPaginaViva intacto, nenhum evento load)', fim6.viva === 'mesma-pagina' && cargas.length === 0, { viva: fim6.viva, cargas: cargas.length });
  check('reinjetar: <video> intacto (mesmo elemento, currentTime não voltou ao início)', fim6.video && fim6.t >= tempo0 - 0.05, { antes: tempo0, depois: fim6.t });

  // ── 7) sender: mensagem de origem falsa é ignorada; a legítima continua funcionando ──
  // O Chromium não deixa falsificar o sender. Então o sw.js REAL (arquivo da extensão testada) roda num vm com um `chrome` simulado
  // que só guarda o handler do onMessage; o teste chama esse handler com remetentes falsos e legítimos e vê se alguém respondeu
  // ou se algo foi gravado/pedido. Por fim, a mensagem de verdade (página do guia → fundo) continua respondendo no Chromium.
  const vm = await import('vm');
  const srcSW = fs.readFileSync(path.join(EXT, 'src', 'sw.js'), 'utf8');
  const ID7 = 'abcdefghijklmnopabcdefghijklmnop';
  const efeitos = []; let handler = null;
  const sombra = (nome) => new Proxy(function () {}, {
    get: (_, k) => (k === 'then' ? undefined : sombra(nome + '.' + String(k))),
    apply: () => { efeitos.push(nome); return Promise.resolve({}); },
  });
  const chromeFalso = new Proxy({}, { get: (_, k) => {
    if (k === 'runtime') return new Proxy({}, { get: (_, r) => (r === 'id' ? ID7 : r === 'getURL' ? (p) => `chrome-extension://${ID7}${p}` : r === 'getManifest' ? () => ({ version: VER }) : r === 'onMessage' ? { addListener: (fn) => { handler = fn; } } : sombra('runtime.' + String(r))) });
    return sombra(String(k));
  } });
  // O URL do Node devolve origin 'null' para chrome-extension://…; o do Chromium devolve 'chrome-extension://<id>'. Sem isto o caso
  // "página da extensão" passava por 'null' === 'null' (motivo errado). Aqui o origin imita o Chromium.
  class URLChromium extends URL { get origin() { return this.protocol === 'chrome-extension:' ? `chrome-extension://${this.host}` : super.origin; } }
  const ctxVm = vm.createContext({ chrome: chromeFalso, console, URL: URLChromium, Date, Promise, setTimeout, clearTimeout, fetch: () => { efeitos.push('fetch'); return Promise.resolve({ ok: false, status: 500, json: async () => ({}) }); } });
  try { vm.runInContext(srcSW, ctxVm); } catch (x) { console.log('  vm erro:', String(x && x.message)); }
  await wait(200); efeitos.length = 0;
  check('sender: o handler REAL do onMessage do sw.js foi capturado', typeof handler === 'function', { capturou: typeof handler });
  if (typeof handler === 'function') {
    const CR = 'https://www.crunchyroll.com/pt-br/watch/EP1/x';
    const chama = async (msg, sender) => { let resp = 0; let ret; try { ret = handler(msg, sender, () => { resp++; }); } catch (x) { return { excecao: String(x) }; } await wait(100); return { resp, ret: ret === true }; };
    const msgs = [{ type: 'maratona:update', cmd: 'dismiss', data: '9.9.9' }, { type: 'maratona:update', cmd: 'check' }, { type: 'maratona:update', cmd: 'apply' }, { type: 'maratona:update', cmd: 'diag' }];
    const falsos = {
      'outra extensão (id diferente), url da Crunchyroll': { id: 'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz', url: CR },
      'id certo mas origem https://www.crunchyroll.com.evil.example': { id: ID7, url: 'https://www.crunchyroll.com.evil.example/pt-br/watch/EP1/x' },
      'id certo mas https://evil.example/https://www.crunchyroll.com/': { id: ID7, url: 'https://evil.example/https://www.crunchyroll.com/' },
      'id certo mas http://www.crunchyroll.com (sem TLS)': { id: ID7, url: 'http://www.crunchyroll.com/pt-br/watch/EP1/x' },
      'id certo mas url vazia': { id: ID7, url: '' },
      'sem id (só a url da Crunchyroll)': { url: CR },
      'sem sender': null,
    };
    for (const [rot, sender] of Object.entries(falsos)) {
      efeitos.length = 0; let respostas = 0, retornoTrue = 0;
      for (const m of msgs) { const r = await chama(m, sender); respostas += r.resp || 0; retornoTrue += r.ret ? 1 : 0; }
      check(`sender falso (${rot}): nenhuma resposta, nenhum retorno true, nenhum efeito (storage/rede/download)`, respostas === 0 && retornoTrue === 0 && efeitos.length === 0, { respostas, retornoTrue, efeitos: efeitos.slice(0, 5) });
    }
    const leg = await chama({ type: 'maratona:update', cmd: 'diag' }, { id: ID7, url: CR });
    check('sender legítimo (script da extensão na Crunchyroll): "diag" responde', leg.resp === 1 && leg.ret === true, leg);
    const leg2 = await chama({ type: 'maratona:update', cmd: 'diag' }, { id: ID7, url: `chrome-extension://${ID7}/COMO-INSTALAR.html` });
    check('sender legítimo (página do guia da extensão, origem chrome-extension://<id> de verdade): "diag" responde', leg2.resp === 1 && leg2.ret === true && new URLChromium(`chrome-extension://${ID7}/x`).origin === `chrome-extension://${ID7}`, leg2);
    efeitos.length = 0; let rOut = 0, tOut = 0;
    for (const m of msgs) { const r = await chama(m, { id: ID7, url: 'chrome-extension://zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz/COMO-INSTALAR.html' }); rOut += r.resp || 0; tOut += r.ret ? 1 : 0; }
    check('sender falso (id certo, mas a URL é de OUTRA extensão chrome-extension://<outro-id>): recusado pela origem, sem resposta nem efeito', rOut === 0 && tOut === 0 && efeitos.length === 0, { respostas: rOut, retornoTrue: tOut, efeitos: efeitos.slice(0, 5) });
  }
  const real7 = await enviar('diag');
  check('sender: a mensagem real da página do guia ao fundo de verdade continua respondendo', !!(real7.r && typeof real7.r.instalacao === 'string'), real7);

  // ── 8) laço da reinjeção: uma aba cujo executeScript NUNCA resolve não pode manter 'mt.injetado' vazio ──
  // Sem tempo-limite por aba o Promise.all nunca termina, a marca não é gravada e cada despertar (alarme de 1 min) reinjeta em todas as
  // abas, fechando o menu e o quadro até na aba em que o usuário assiste. O sw.js REAL roda num vm com storage de verdade em memória
  // (que sobrevive à "morte": o 2º contexto vm é o SW acordando) e um executeScript contado.
  {
    const memoria = {}; const chamadas = []; let pendurar = true;
    const sel = (k) => (k == null ? Object.keys(memoria) : Array.isArray(k) ? k : typeof k === 'string' ? [k] : Object.keys(k));
    const storageFalso = { get: async (k) => { const o = {}; for (const c of sel(k)) if (c in memoria) o[c] = memoria[c]; return o; }, set: async (o) => { Object.assign(memoria, o); }, remove: async (k) => { for (const c of [].concat(k)) delete memoria[c]; } };
    const mkChrome = () => new Proxy({}, { get: (_, k) => {
      if (k === 'runtime') return new Proxy({}, { get: (_, r) => (r === 'id' ? ID7 : r === 'getURL' ? (q) => `chrome-extension://${ID7}${q}` : r === 'getManifest' ? () => ({ version: VER }) : r === 'onMessage' || r === 'onStartup' || r === 'onInstalled' ? { addListener() {} } : sombra('runtime.' + String(r))) });
      if (k === 'storage') return { local: storageFalso, sync: sombra('sync'), onChanged: { addListener() {} } };
      if (k === 'alarms') return { get: async () => ({ name: 'mt-disco' }), create() {}, onAlarm: { addListener() {} } };
      if (k === 'tabs') return { query: async () => [{ id: 11, url: 'https://www.crunchyroll.com/pt-br/watch/A/x' }, { id: 22, url: 'https://www.crunchyroll.com/pt-br/watch/B/y' }], create() {}, onUpdated: { addListener() {} } };
      if (k === 'scripting') return { executeScript: ({ target }) => { chamadas.push(target.tabId); return target.tabId === 11 && pendurar ? new Promise(() => {}) : Promise.resolve([{}]); } };
      return sombra(String(k));
    } });
    const acordaSW = () => { const c = vm.createContext({ chrome: mkChrome(), console, URL: URLChromium, Date, Promise, setTimeout, clearTimeout, fetch: () => Promise.resolve({ ok: false, status: 500, json: async () => ({}) }) }); try { vm.runInContext(srcSW, c); } catch (x) { console.log('  vm erro (laço):', String(x && x.message)); } };
    acordaSW(); // 1º despertar: 'mt.injetado' ausente → injeta; a aba 11 nunca responde
    const marcou = await until(async () => memoria['mt.injetado'] === VER, 14000, 200);
    check('laço: com uma aba cujo executeScript nunca resolve, "mt.injetado" é gravado com a versão atual dentro do tempo-limite + folga', !!marcou, { marca: memoria['mt.injetado'], chamadas: chamadas.slice() });
    check('laço: a aba que respondeu foi injetada (22) e a pendurada foi tentada uma vez só (11)', chamadas.filter((t) => t === 22).length === 1 && chamadas.filter((t) => t === 11).length === 1, chamadas.slice());
    chamadas.length = 0;
    acordaSW(); // SW morreu e acordou (a aba 11 continua pendurada): não pode reinjetar em ninguém
    await wait(1500);
    check('laço: depois de matar e acordar o SW de novo, NENHUM executeScript novo (a marca já vale)', chamadas.length === 0 && memoria['mt.injetado'] === VER, { chamadas: chamadas.slice(), marca: memoria['mt.injetado'] });
  }

  // ── extras: respostas com o fundo recém-acordado ──
  await matar('antes de diag'); const rd = await enviar('diag');
  check('diag: acorda o fundo morto e responde {instalacao}', !!(rd.r && typeof rd.r.instalacao === 'string'), rd);
  await matar('antes de guide'); const abas0 = ctx.pages().length; const rg = await enviar('guide', '#usar');
  check('guide: acorda o fundo morto, responde ok e abre a aba do guia', !!(rg.r && rg.r.ok) && !!(await until(async () => ctx.pages().length > abas0, 5000, 100)), { r: rg.r });
} finally {
  try { await ctx.close(); } catch (_) {}
  try { fs.rmSync(PERFIL, { recursive: true, force: true }); } catch (_) {}
}
console.log(ok ? '\nTUDO PASSOU' : '\nFALHOU');
process.exit(ok ? 0 : 1);
