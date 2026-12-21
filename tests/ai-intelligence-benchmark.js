'use strict';

/**
 * Papaléguas IA — Benchmark Automatizado de Inteligência, Raciocínio, Fluência e Velocidade
 * Executa 12 testes reais contra http://127.0.0.1:8080/api/site-agent/stream e gera pontuação objetiva.
 */

const http = require('http');

const BASE_HOST = '127.0.0.1';
const BASE_PORT = 8080;

function streamChat(payload, headers = {}) {
  return new Promise((resolve) => {
    const body = JSON.stringify(payload);
    const t0 = Date.now();
    const req = http.request({
      hostname: BASE_HOST,
      port: BASE_PORT,
      path: '/api/site-agent/stream',
      method: 'POST',
      headers: Object.assign({
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        'cf-ipcountry': 'BR',
        'x-papaleguas-benchmark': '1'
      }, headers),
      timeout: 45000
    }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c.toString('utf8'); });
      res.on('end', () => {
        const ms = Date.now() - t0;
        let done = null;
        for (const line of raw.split('\n')) {
          if (line.startsWith('data:')) {
            try {
              const obj = JSON.parse(line.slice(5).trim());
              if (obj && typeof obj.reply === 'string') done = obj;
            } catch (e) {}
          }
        }
        resolve({
          ok: Boolean(done && done.ok),
          ms,
          reply: (done && done.reply) || '',
          engine: (done && done.aiEngine) || 'unknown',
          webUsed: Boolean(done && done.webUsed)
        });
      });
    });
    req.on('error', (e) => resolve({ ok: false, ms: Date.now() - t0, reply: '', engine: 'error', error: e.message }));
    req.on('timeout', () => { try { req.destroy(); } catch (e) {} resolve({ ok: false, ms: Date.now() - t0, reply: '', engine: 'timeout' }); });
    req.write(body);
    req.end();
  });
}

function hasCjk(s) {
  return /[\u4E00-\u9FFF\u3400-\u4DBF]/.test(String(s || ''));
}

function hasLoop(s) {
  return /(.{10,50})\1{2,}/.test(String(s || ''));
}

const CASES = [
  {
    id: 'math_percent',
    name: 'Matemática exata (porcentagem)',
    payload: { message: 'quanto e 15% de 840?', lang: 'pt-BR', history: [] },
    check: (r) => /\b126(?:[.,]0+)?\b/.test(r.reply) && !hasCjk(r.reply)
  },
  {
    id: 'math_discount',
    name: 'Matemática prática (desconto)',
    payload: { message: 'um produto custa 450 reais com 20% de desconto, quanto fica?', lang: 'pt-BR', history: [] },
    check: (r) => /\b360(?:[.,]00)?\b/.test(r.reply) && !hasCjk(r.reply)
  },
  {
    id: 'math_expr',
    name: 'Expressão numérica',
    payload: { message: 'calcule (1250 - 350) / 5 + 18', lang: 'pt-BR', history: [] },
    check: (r) => /\b198(?:[.,]0+)?\b/.test(r.reply) && !hasCjk(r.reply)
  },
  {
    id: 'unit_temp',
    name: 'Conversão de temperatura (°C -> °F)',
    payload: { message: 'converta 30 graus celsius para fahrenheit', lang: 'pt-BR', history: [] },
    check: (r) => /\b86(?:[.,]0+)?\b/.test(r.reply) && !hasCjk(r.reply)
  },
  {
    id: 'unit_dist',
    name: 'Conversão de distância (km -> milhas)',
    payload: { message: 'quantas milhas sao 10 km?', lang: 'pt-BR', history: [] },
    check: (r) => /6[.,]2/.test(r.reply) && !hasCjk(r.reply)
  },
  {
    id: 'calendar_dow',
    name: 'Calendário exato (dia da semana)',
    payload: { message: 'que dia da semana cai 25/12/2026?', lang: 'pt-BR', history: [] },
    check: (r) => /sexta/i.test(r.reply) && !hasCjk(r.reply)
  },
  {
    id: 'calendar_age',
    name: 'Raciocínio temporal (idade)',
    payload: { message: 'quem nasceu em 1995 tem quantos anos em 2026?', lang: 'pt-BR', history: [] },
    check: (r) => /\b31\b/.test(r.reply) && !hasCjk(r.reply)
  },
  {
    id: 'chat_pt_open',
    name: 'Conversa aberta PT-BR (sem loop/CJK/notícias)',
    payload: { message: 'me de 3 dicas praticas para manter o foco nos estudos', lang: 'pt-BR', history: [] },
    check: (r) => r.reply.length >= 60 && !hasCjk(r.reply) && !hasLoop(r.reply) && !r.webUsed && !/\[\d+\]/.test(r.reply)
  },
  {
    id: 'chat_multiturn_name',
    name: 'Memória de conversa (nome do usuário)',
    payload: {
      message: 'qual e o meu nome e qual assunto eu disse que gosto?',
      lang: 'pt-BR',
      history: [
        { role: 'user', content: 'Oi! Meu nome e Carlos e eu adoro astronomia.' },
        { role: 'assistant', content: 'Prazer, Carlos! Astronomia e um assunto incrivel.' }
      ]
    },
    check: (r) => /carlos/i.test(r.reply) && /astronomia/i.test(r.reply) && !hasCjk(r.reply)
  },
  {
    id: 'chat_en_tor',
    name: 'Conversa em inglês via Tor T1 (zero vazamento PT)',
    headers: { 'cf-ipcountry': 'T1', 'cf-connecting-ip': '8.8.8.8' },
    payload: { message: 'Give me two quick tips to stay productive at work.', lang: 'pt-BR', history: [] },
    check: (r) => r.reply.length >= 40 && !hasCjk(r.reply) && !hasLoop(r.reply) && !/\b(?:você|também|obrigado|estou|notícias)\b/i.test(r.reply)
  },
  {
    id: 'papaleguas_knowledge',
    name: 'Conhecimento próprio do Papaléguas',
    payload: { message: 'o que o navegador papaleguas oferece de diferente?', lang: 'pt-BR', history: [] },
    check: (r) => /(baixatube|m[uú]sica|an[uú]ncio|privad|gr[aá]tis|ppl)/i.test(r.reply) && !/formato\s+pdf|conhecimento\s+verificado\s+sobre/i.test(r.reply) && !hasCjk(r.reply)
  },
  {
    id: 'link_summary',
    name: 'Extração, aprendizado e resumo de link',
    payload: { message: 'https://pt.wikipedia.org/wiki/Sistema_Solar', extractUrlMode: true, lang: 'pt-BR', history: [] },
    check: (r) => /Sistema Solar/i.test(r.reply) && /\.pplmem/i.test(r.reply) && !hasCjk(r.reply)
  },
  {
    id: 'math_average',
    name: 'Estatística exata (média aritmética)',
    payload: { message: 'qual a media de 10, 20, 30 e 60?', lang: 'pt-BR', history: [] },
    check: (r) => /\b30\b/.test(r.reply) && !hasCjk(r.reply)
  },
  {
    id: 'math_rule3',
    name: 'Regra de três exata',
    payload: { message: 'regra de tres: se 4 cadernos custam 60, quanto custam 7?', lang: 'pt-BR', history: [] },
    check: (r) => /\b105\b/.test(r.reply) && !hasCjk(r.reply)
  },
  {
    id: 'math_interest',
    name: 'Juros compostos exatos',
    payload: { message: 'juros compostos de 1000 a 10% ao ano por 2 anos', lang: 'pt-BR', history: [] },
    check: (r) => /1210[.,]00|1\.210/.test(r.reply) && !hasCjk(r.reply)
  },
  {
    id: 'wiki_grounding_solar',
    name: 'Ancoragem enciclopédica verificada (energia solar)',
    payload: { message: 'explique em 3 linhas simples como funciona a energia solar em casa', lang: 'pt-BR', history: [] },
    check: (r) => /(solar|sol|luz|calor|eletricidade|fotovolta)/i.test(r.reply) && !/sat[eé]lites\s+e\s+solos/i.test(r.reply) && !hasCjk(r.reply)
  },
  {
    id: 'self_facts_variants',
    name: 'Ficha de fatos exata (variação sem cache nem invenção)',
    uncached: true,
    payload: { message: 'quais os recursos desse site e para que serve o papaleguas?', skipCache: true, lang: 'pt-BR', history: [] },
    check: (r) => /baixatube/i.test(r.reply) && /m[uú]sica/i.test(r.reply) && /filmes/i.test(r.reply) && !/formato\s+pdf|conhecimento\s+verificado\s+sobre/i.test(r.reply) && !hasCjk(r.reply)
  },
  {
    id: 'niara_origin_tech',
    name: 'Origem e arquitetura interna da Niara (fatos reais)',
    uncached: true,
    payload: { message: 'como a niara surgiu e qual motor ela usa por dentro?', skipCache: true, lang: 'pt-BR', history: [] },
    check: (r) => /qwen\s*2\.5/i.test(r.reply) && /c11|avx2/i.test(r.reply) && /ppl/i.test(r.reply) && !hasCjk(r.reply)
  },
  {
    id: 'papaleguas_languages_stack',
    name: 'Linguagens de programação e tecnologias do Papaléguas',
    uncached: true,
    payload: { message: 'quais linguagens de programacao foram usadas no sistema papaleguas?', skipCache: true, lang: 'pt-BR', history: [] },
    check: (r) => /javascript/i.test(r.reply) && /\bppl\b/i.test(r.reply) && /c11/i.test(r.reply) && /rust/i.test(r.reply) && /java/i.test(r.reply) && /python/i.test(r.reply) && !hasCjk(r.reply)
  },
  {
    id: 'uncached_llm_pt_explain',
    name: 'Modelo real sem cache (explicação PT-BR fiel no modelo profundo 1.5B/3B, sem alucinação nem corte)',
    uncached: true,
    payload: { message: 'explique de forma simples por que beber agua ao longo do dia faz bem para o corpo', skipCache: true, lang: 'pt-BR', history: [] },
    check: (r) => !/QCache/i.test(r.engine) && /(?:1\.5B|3B)/i.test(r.engine) && r.reply.length >= 60 && /(hidrat|[aá]gua|corpo|organismo|rins|temperatura|sangue|sa[uú]de)/i.test(r.reply) && !/(densidade\s+de\s+l[ií]quidos|oxig[eê]nio\s+e\s+carbono|atua\s+como\s+uma\s+refei[cç][aã]o|^explique de forma simples)/i.test(r.reply.trim()) && /[.!?)"'\*]$/.test(r.reply.trim()) && !hasCjk(r.reply) && !hasLoop(r.reply)
  },
  {
    id: 'uncached_llm_pt_compare',
    name: 'Modelo real sem cache (comparação técnica fiel PT-BR no modelo profundo 1.5B/3B sem alucinação)',
    uncached: true,
    payload: { message: 'qual a diferenca pratica entre memoria ram e armazenamento ssd no computador?', skipCache: true, lang: 'pt-BR', history: [] },
    check: (r) => !/QCache/i.test(r.engine) && /(?:1\.5B|3B)/i.test(r.engine) && r.reply.length >= 60 && /\bram\b/i.test(r.reply) && /(ssd|armazenamento|disco|arquivos|permanente|tempor[aá]ri)/i.test(r.reply) && !/(disquete|ramo\s+de\s+armazenamento|remov[ií]vel|espa[cç]o\s+em\s+branco)/i.test(r.reply) && /[.!?)"'\*]$/.test(r.reply.trim()) && !hasCjk(r.reply) && !hasLoop(r.reply)
  },
  {
    id: 'uncached_llm_en',
    name: 'Modelo real sem cache em inglês (zero vazamento PT)',
    uncached: true,
    headers: { 'cf-ipcountry': 'T1', 'cf-connecting-ip': '8.8.8.8' },
    payload: { message: 'Explain in two short sentences why regular sleep is important for memory.', skipCache: true, lang: 'en-US', history: [] },
    check: (r) => !/QCache/i.test(r.engine) && r.reply.length >= 40 && /(sleep|memory|brain|rest|consolidat)/i.test(r.reply) && !/\b(?:você|também|obrigado|memória|cérebro|dormir)\b/i.test(r.reply) && /[.!?)"'\*]$/.test(r.reply.trim()) && !hasCjk(r.reply) && !hasLoop(r.reply)
  },
  {
    id: 'uncached_llm_code',
    name: 'Modelo real sem cache (código JavaScript funcional)',
    uncached: true,
    payload: { message: 'escreva uma funcao simples em javascript que verifica se um numero e par', skipCache: true, lang: 'pt-BR', history: [] },
    check: (r) => !/QCache/i.test(r.engine) && /function|=>/.test(r.reply) && /%\s*2/.test(r.reply) && !hasCjk(r.reply) && !hasLoop(r.reply)
  }
];

(async () => {
  let passed = 0;
  let basePassed = 0;
  let baseTotal = 0;
  let uncachedPassed = 0;
  let uncachedTotal = 0;
  let totalMs = 0;
  console.log(`=== PAPALEGUAS IA BENCHMARK (${CASES.length} CASOS: 16 BASE + ${CASES.length - 16} SEM CACHE) ===`);
  for (const c of CASES) {
    const res = await streamChat(c.payload, c.headers || {});
    const ok = Boolean(res.ok && c.check(res));
    if (ok) passed++;
    if (c.uncached) {
      uncachedTotal++;
      if (ok) uncachedPassed++;
    } else {
      baseTotal++;
      if (ok) basePassed++;
    }
    totalMs += res.ms;
    const preview = String(res.reply || '').replace(/\s+/g, ' ').slice(0, 120);
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${c.id} (${res.ms}ms | ${res.engine}) -> ${preview}`);
  }
  console.log(`\nSCORE GERAL: ${passed}/${CASES.length} (${Math.round((passed / CASES.length) * 100)}%) | BASE: ${basePassed}/${baseTotal} | SEM_CACHE (HONEST): ${uncachedPassed}/${uncachedTotal} | TOTAL_MS=${totalMs}ms | AVG_MS=${Math.round(totalMs / CASES.length)}ms`);
  process.exit(passed === CASES.length ? 0 : 1);
})();
