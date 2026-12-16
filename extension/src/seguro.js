// Maratona · montagem segura de interface (v1.4.4)
// Único ponto que transforma texto de interface em nós. O único lugar do código da extensão que interpreta HTML por string é o DOMParser inerte deste arquivo; não há execução dinâmica de código.
// O texto é lido por um DOMParser (documento inerte: não executa script nem carrega recurso), passa por uma lista de tags e atributos
// permitidos e só então os nós entram na página. Mesmo que algum trecho esqueça de escapar um texto do site, ele vira texto ou é descartado.
(() => {
  // Guarda por versão: depois de uma atualização a reinjeção troca a definição velha pela nova (a guarda antiga bloquearia o código novo).
  if (globalThis.montarSeguro && globalThis.montarSeguro.v === 2) return;
  const TAGS = new Set(['div', 'span', 'b', 'i', 'em', 'strong', 'small', 'p', 'ul', 'li', 'h3', 'code', 'br', 'button', 'input', 'a', 'style', 'title',
    'svg', 'path', 'rect', 'circle', 'g', 'line', 'polyline', 'polygon']);
  const URL_OK = /^(https:\/\/|#)/i;
  function limpar(no) {
    for (const f of Array.from(no.childNodes)) {
      if (f.nodeType === 3) continue;
      if (f.nodeType !== 1 || !TAGS.has(f.localName.toLowerCase())) { f.remove(); continue; }
      for (const a of Array.from(f.attributes)) {
        const n = a.name.toLowerCase();
        if (n.startsWith('on') || n === 'srcdoc' || n === 'formaction' || n === 'action') f.removeAttribute(a.name);
        else if ((n === 'href' || n === 'src' || n === 'xlink:href') && !URL_OK.test(a.value.trim())) f.removeAttribute(a.name);
      }
      // <style> só leva texto (as folhas de estilo da própria extensão)
      if (f.localName.toLowerCase() === 'style') { const t = f.textContent; f.replaceChildren(t); continue; }
      limpar(f);
    }
  }
  globalThis.montarSeguro = function montarSeguro(alvo, html) {
    const doc = new DOMParser().parseFromString('<!doctype html><body>' + String(html), 'text/html');
    limpar(doc.body);
    alvo.replaceChildren(...Array.from(doc.body.childNodes).map((n) => document.importNode(n, true)));
    return alvo;
  };
  globalThis.montarSeguro.v = 2;
})();
