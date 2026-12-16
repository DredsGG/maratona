// E2E cego de extension/src/seguro.js (globalThis.montarSeguro): montagem de HTML sem script e sem innerHTML.
// Uso: node seguro-e2e.mjs <pasta-da-extensao>   (padrão ../extension)
import { chromium } from 'playwright';
import path from 'path';
import { fileURLToPath } from 'url';
import os from 'os';
import fs from 'fs';

const EXT = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '../extension'));
const SRC = path.join(EXT, 'src', 'seguro.js');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = true;
const check = (name, cond, info) => { if (!cond) ok = false; console.log((cond ? '✔' : '✘') + ' ' + name + (info !== undefined ? '  ' + JSON.stringify(info) : '')); };

const prof = path.join(os.tmpdir(), 'mt-seguro-' + Date.now());
const ctx = await chromium.launchPersistentContext(prof, {
  channel: 'chromium', headless: true, args: ['--headless=new', '--mute-audio'],
});
try { // REGRA 13: fecha o navegador e apaga o perfil temporário mesmo se um teste lançar erro (bloco finally no fim)
const p = ctx.pages()[0] || await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e)));
p.on('dialog', (d) => { errs.push('dialog:' + d.message()); d.dismiss().catch(() => {}); });
await p.goto('about:blank');
await p.setContent('<!doctype html><html><body><div id="alvo"></div></body></html>');
// definição antiga (sem versão), como a que ficaria numa aba depois de uma atualização: a reinjeção tem que trocá-la pela nova
await p.evaluate(() => { globalThis.montarSeguro = function velha() { return 'velha'; }; });
await p.addScriptTag({ path: SRC });
check('guarda por versão: reinjeção troca a definição antiga pela nova', await p.evaluate(() => globalThis.montarSeguro.name === 'montarSeguro' && globalThis.montarSeguro.v === 2));
await p.evaluate(() => { globalThis.__ref = globalThis.montarSeguro; });
await p.addScriptTag({ path: SRC });
check('guarda por versão: segunda injeção da mesma versão não redefine', await p.evaluate(() => globalThis.montarSeguro === globalThis.__ref));
check('montarSeguro definido', await p.evaluate(() => typeof globalThis.montarSeguro === 'function'));

// monta html em #alvo e devolve o que ficou (serializado por DOM, sem usar innerHTML do alvo para decidir execução)
const montar = (html) => p.evaluate((h) => {
  window.__x = 0;
  const a = document.getElementById('alvo');
  globalThis.montarSeguro(a, h);
  return {
    tags: [...a.querySelectorAll('*')].map((e) => e.localName),
    html: a.innerHTML,
    text: a.textContent,
    flag: window.__x,
  };
}, html);

// (1) elementos perigosos
{
  const r = await montar('<p id="k">ok</p><img src=x onerror="window.__x=1"><script>window.__x=2</script><iframe src="https://exemplo.com"></iframe><object data="https://exemplo.com"></object><embed src="https://exemplo.com">');
  await wait(600);
  const f = await p.evaluate(() => window.__x);
  check('1 img/script/iframe/object/embed não viram elementos', !r.tags.some((t) => ['img', 'script', 'iframe', 'object', 'embed'].includes(t)), r.tags);
  check('1 nada executou (flag)', f === 0 && r.flag === 0, f);
  check('1 conteúdo seguro vizinho sobrevive', r.tags.includes('p'), r.tags);
}

// (2) on*
{
  const r = await montar('<button onclick="window.__x=1" onmouseover="window.__x=2" class="b">x</button><div onclick="window.__x=3" onmouseover="window.__x=4" onmouseenter="window.__x=5" id="d">y</div>');
  const dump = await p.evaluate(() => [...document.querySelectorAll('#alvo *')].map((e) => [e.localName, [...e.attributes].map((a) => a.name)]));
  const temOn = dump.some(([, at]) => at.some((n) => n.toLowerCase().startsWith('on')));
  check('2 button e div existem', r.tags.includes('button') && r.tags.includes('div'), r.tags);
  check('2 atributos on* removidos', !temOn, dump);
  await p.evaluate(() => { document.querySelectorAll('#alvo *').forEach((e) => { e.click(); e.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); }); });
  check('2 clique/hover não executa', (await p.evaluate(() => window.__x)) === 0);
  check('2 atributo comum (class/id) fica', await p.evaluate(() => document.querySelector('#alvo button').className === 'b' && !!document.querySelector('#alvo #d')));
}

// (3) href
{
  await montar('<a id="a1" href="javascript:window.__x=1">j</a><a id="a2" href="https://exemplo.com">h</a><a id="a3" href="#x">c</a><a id="a4" href="  JaVaScRiPt:window.__x=1">j2</a><a id="a5" href="http://exemplo.com">ht</a><a id="a6" href="data:text/html,<script>window.__x=1</script>">d</a>');
  const h = await p.evaluate(() => Object.fromEntries([...document.querySelectorAll('#alvo a')].map((a) => [a.id, a.getAttribute('href')])));
  check('3 javascript: perde o href', h.a1 === null, h.a1);
  check('3 javascript: com espaço/caixa perde o href', h.a4 === null, h.a4);
  check('3 https:// fica', h.a2 === 'https://exemplo.com', h.a2);
  check('3 #x fica', h.a3 === '#x', h.a3);
  check('3 http:// e data: perdem o href', h.a5 === null && h.a6 === null, [h.a5, h.a6]);
  await p.evaluate(() => document.querySelectorAll('#alvo a').forEach((a) => { if (!a.getAttribute('href')) a.click(); }));
  check('3 clique nos links sem href não executa', (await p.evaluate(() => window.__x)) === 0);
}

// (4) texto escapado
{
  const r = await montar('<p id="t">1 &lt; 2 &amp;&amp; 3 &gt; 2 &lt;b&gt;nao&lt;/b&gt; &lt;script&gt;window.__x=1&lt;/script&gt;</p>');
  const txt = await p.evaluate(() => document.getElementById('t').textContent);
  check('4 &lt; vira texto literal', txt === '1 < 2 && 3 > 2 <b>nao</b> <script>window.__x=1</script>', txt);
  check('4 sem elementos b/script dentro do p', await p.evaluate(() => document.querySelectorAll('#t *').length === 0));
  check('4 nada executou', r.flag === 0 && (await p.evaluate(() => window.__x)) === 0);
}

// (5) SVG
{
  await montar('<svg width="24" height="24" viewBox="0 0 24 24"><g fill="red"><path d="M0 0L10 10"/><rect x="1" y="1" width="5" height="5"/><circle cx="5" cy="5" r="2"/><line x1="0" y1="0" x2="3" y2="3"/><polyline points="0,0 1,1"/><polygon points="0,0 1,1 2,0"/></g></svg>');
  const s = await p.evaluate(() => {
    const q = (sel) => document.querySelector('#alvo ' + sel);
    const ns = (sel) => (q(sel) || {}).namespaceURI;
    return {
      svg: ns('svg'), g: ns('g'), path: ns('path'), rect: ns('rect'), circle: ns('circle'), line: ns('line'), polyline: ns('polyline'), polygon: ns('polygon'),
      d: q('path') && q('path').getAttribute('d'), fill: q('g') && q('g').getAttribute('fill'), w: q('svg') && q('svg').getAttribute('width'), r: q('circle') && q('circle').getAttribute('r'),
      viewBox: q('svg') && q('svg').getAttribute('viewBox'),
    };
  });
  const SVG = 'http://www.w3.org/2000/svg';
  check('5 svg/g/path/rect/circle/line/polyline/polygon no namespace SVG', [s.svg, s.g, s.path, s.rect, s.circle, s.line, s.polyline, s.polygon].every((n) => n === SVG), s);
  check('5 atributos SVG (d, fill, width, r) sobrevivem', s.d === 'M0 0L10 10' && s.fill === 'red' && s.w === '24' && s.r === '2', s);
  check('5 viewBox sobrevive (informativo, fora da lista do contrato)', s.viewBox === '0 0 24 24', s.viewBox);
}

// (6) atributos comuns
{
  await montar('<div class="a b" id="z" data-foo="1" data-x-y="2" aria-label="rotulo" aria-hidden="true" style="color:red;width:10px" title="tt"><input type="checkbox" class="i"><span>t</span></div>');
  const a = await p.evaluate(() => {
    const d = document.getElementById('z'), i = document.querySelector('#alvo input');
    return { cls: d.className, foo: d.dataset.foo, xy: d.dataset.xY, aria: d.getAttribute('aria-label'), hid: d.getAttribute('aria-hidden'), color: d.style.color, width: d.style.width, title: d.getAttribute('title'), type: i && i.getAttribute('type'), icls: i && i.className };
  });
  check('6 class, data-*, aria-*, style, title, type sobrevivem', a.cls === 'a b' && a.foo === '1' && a.xy === '2' && a.aria === 'rotulo' && a.hid === 'true' && a.color === 'red' && a.width === '10px' && a.title === 'tt' && a.type === 'checkbox' && a.icls === 'i', a);
}

// (7) shadow root + substituição
{
  const r = await p.evaluate(() => {
    const h = document.createElement('div'); document.body.appendChild(h);
    const sr = h.attachShadow({ mode: 'open' });
    sr.appendChild(Object.assign(document.createElement('p'), { id: 'velho', textContent: 'velho' }));
    window.__x = 0;
    globalThis.montarSeguro(sr, '<div class="novo" onclick="window.__x=1"><b>a</b><img src=x onerror="window.__x=2"></div>');
    const e1 = { vel: !!sr.getElementById('velho'), novo: !!sr.querySelector('.novo b'), img: !!sr.querySelector('img'), on: sr.querySelector('.novo').hasAttribute('onclick'), n: sr.childNodes.length };
    globalThis.montarSeguro(sr, '<span id="s2">2</span>');
    const e2 = { n: sr.childNodes.length, novoSumiu: !sr.querySelector('.novo'), s2: !!sr.getElementById('s2') };
    // alvo comum: substitui conteúdo anterior
    const el = document.createElement('div'); el.innerHTML = '<p id="ant">ant</p>text'; document.body.appendChild(el);
    globalThis.montarSeguro(el, '<i>n</i>');
    const e3 = { ant: !!el.querySelector('#ant'), i: !!el.querySelector('i'), n: el.childNodes.length };
    return { e1, e2, e3 };
  });
  await wait(400);
  check('7 shadow root: conteúdo antigo substituído e novo montado', !r.e1.vel && r.e1.novo && r.e1.n === 1, r.e1);
  check('7 shadow root: img e onclick descartados', !r.e1.img && !r.e1.on, r.e1);
  check('7 remontar no shadow root substitui de novo', r.e2.n === 1 && r.e2.novoSumiu && r.e2.s2, r.e2);
  check('7 elemento comum também substitui', !r.e3.ant && r.e3.i && r.e3.n === 1, r.e3);
  check('7 nada executou', (await p.evaluate(() => window.__x)) === 0);
}

// (8) style
{
  const css = '.a > .b{color:red;content:"x"} .c::before{content:"<b>"}';
  const r = await montar('<style>' + css + '</style><div class="a"><span class="b">t</span></div>');
  const st = await p.evaluate(() => { const s = document.querySelector('#alvo style'); return s && { kids: [...s.childNodes].map((n) => n.nodeType), elKids: s.children.length, text: s.textContent }; });
  check('8 style presente', !!st, r.tags);
  check('8 style só tem texto (sem filho elemento)', st && st.elKids === 0 && st.kids.every((t) => t === 3), st);
  check('8 CSS preservado', st && st.text.includes('.a > .b{color:red') && st.text.includes('content:"<b>"'), st && st.text);
  const cor = await p.evaluate(() => getComputedStyle(document.querySelector('#alvo .b')).color);
  check('8 CSS aplica', cor === 'rgb(255, 0, 0)', cor);
}

// (9) svg script / onload
{
  const r = await montar('<svg onload="window.__x=1"><script>window.__x=2</script><g onclick="window.__x=3"><path d="M0 0" onmouseover="window.__x=4"/><rect width="1" height="1" onload="window.__x=5"/></g><animate onbegin="window.__x=6"/><set attributeName="x" to="1"/><foreignObject><div>x</div></foreignObject></svg>');
  await wait(600);
  const d = await p.evaluate(() => {
    document.querySelectorAll('#alvo *').forEach((e) => e.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    return { x: window.__x, scripts: document.querySelectorAll('#alvo script').length, on: [...document.querySelectorAll('#alvo *')].some((e) => [...e.attributes].some((a) => /^on/i.test(a.name))), tags: [...document.querySelectorAll('#alvo *')].map((e) => e.localName) };
  });
  check('9 svg>script não vira elemento', d.scripts === 0 && !d.tags.includes('script'), d.tags);
  check('9 nenhum on* em svg', !d.on, d.on);
  check('9 nada executou', d.x === 0 && r.flag === 0, d.x);
  check('9 svg sem perigo (animate/set/foreignObject descartados, não exigido)', !d.tags.includes('animate') && !d.tags.includes('foreignobject'), d.tags);
}

// (10) mXSS
{
  const payloads = [
    '<svg><style><img src=x onerror="window.__x=1"></style></svg>',
    '<svg></p><style><a id="</style><img src=x onerror=window.__x=2>">',
    '<math><mtext><table><mglyph><style><img src=x onerror="window.__x=3">',
    '<math><mi><style><img src=x onerror=window.__x=4></style></mi></math>',
    '<noscript><p title="</noscript><img src=x onerror=window.__x=5>">',
    '<template><img src=x onerror="window.__x=6"></template>',
    '<form><math><mtext></form><form><mglyph><style></math><img src onerror=window.__x=7>',
    '<style><img src=x onerror=window.__x=8></style>',
    '<title><img src=x onerror=window.__x=9></title>',
    '<a href="https://exemplo.com" style="x:expression(window.__x=10)">e</a>',
  ];
  for (let i = 0; i < payloads.length; i++) {
    await montar(payloads[i]);
    await wait(250);
    const d = await p.evaluate(() => {
      const all = [...document.querySelectorAll('#alvo *')];
      // varre também dentro de <template> content
      const tpl = [...document.querySelectorAll('#alvo template')].flatMap((t) => [...t.content.querySelectorAll('*')]);
      const bad = [...all, ...tpl].filter((e) => ['img', 'script', 'iframe', 'object', 'embed', 'math', 'noscript', 'template', 'link', 'meta', 'base', 'form'].includes(e.localName) || [...e.attributes].some((a) => /^on/i.test(a.name)));
      return { x: window.__x, bad: bad.map((e) => e.localName), tags: all.map((e) => e.localName) };
    });
    check(`10.${i + 1} sem execução nem elemento perigoso`, d.x === 0 && d.bad.length === 0, d);
  }
  check('10 nenhum erro de página/diálogo no total', errs.length === 0, errs);
}

} finally {
  await ctx.close().catch(() => {});
  fs.rmSync(prof, { recursive: true, force: true });
}
console.log(ok ? '\nTUDO PASSOU' : '\nFALHOU');
process.exit(ok ? 0 : 1);
