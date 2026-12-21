#!/usr/bin/env node
'use strict';

/**
 * Papaléguas IA — Script de Treinamento, Limpeza de Memória e Destilação de Conhecimento
 *
 * O que faz:
 *   1. Higieniza papaleguas_qa_cache.json e ppl_reasoning_memory.json (remove JS/HTML, loops, CJK ou ruído)
 *   2. Injeta/treina padrões verificados de raciocínio e conhecimento essencial (PT-BR & EN)
 *   3. Destila exemplos limpos de alta qualidade no formato ChatML SFT em niara/datasets/papaleguas_clean_sft.jsonl
 *   4. Reindexa o grafo semântico de conceitos (niara-concepts) se disponível
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const DATA_DIR = path.join(ROOT, 'papaleguas/data');
const REASONING_FILE = path.join(DATA_DIR, 'ppl_reasoning_memory.json');
const QA_CACHE_FILE = path.join(DATA_DIR, 'papaleguas_qa_cache.json');
const SFT_OUT_FILE = path.join(ROOT, 'niara/datasets/papaleguas_clean_sft.jsonl');

function isNoisyText(s) {
  const txt = String(s || '');
  if (!txt.trim() || txt.trim().length < 10) return true;
  if (/(?:window\.cdaaas|RLCONF|wgRequestId|PAGE_ANALYTICS_DATA|application\/ld\+json|<script|<a\s+href=|&lt;a\s+href=)/i.test(txt)) return true;
  if (/[\u4E00-\u9FFF\u3400-\u4DBF]/.test(txt)) return true;
  if (/(.{10,48})\1{2,}/.test(txt)) return true;
  if (/(?:Regra de Sá|Chai de Ouro|leite de semente|Atoar violão|relógio de foco|papaleguas\. app|^3\.\s*3\s+dicas|Planse|técnicidade|Lago Maraj|xarope de frutas|satélites e solos|eendo verde)/i.test(txt)) return true;
  return false;
}

function normKey(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const QA_STOPWORDS = new Set([
  'quem', 'qual', 'quais', 'como', 'onde', 'quando', 'porque', 'por', 'para', 'com', 'sem',
  'sobre', 'que', 'foi', 'era', 'sao', 'esta', 'estao', 'tem', 'tinha', 'ter', 'ser', 'fazer',
  'uma', 'uns', 'umas', 'dos', 'das', 'nos', 'nas', 'pelo', 'pela', 'isso', 'esse', 'essa',
  'voce', 'meu', 'minha', 'seu', 'sua', 'fale', 'conte', 'diga', 'explique', 'explica', 'sabe',
  'ola', 'oi', 'novidades', 'noticias', 'noticia', 'hoje', 'agora', 'me', 'te'
]);

function qaSemanticKey(s) {
  return normKey(s).split(' ').filter((w) => w.length >= 3 && !QA_STOPWORDS.has(w)).slice(0, 14).join(' ');
}

const CURATED_TRAINING_PAIRS = [
  {
    q: 'o que o navegador papaleguas oferece de diferente?',
    a: 'O **Papaléguas** (`papaleguas.app`) é um navegador e ecossistema gratuito, leve e sem anúncios que reúne:\n• **IA Nativa PPL** com memória própria (`.pplmem`), resumo de links `🔗`, cálculos exatos e busca em tempo real;\n• **Privacidade embutida** com Cloudflare WARP, Modo Tor e busca `.onion`;\n• **BaixaTube** para assistir e baixar vídeos/áudios sem propagandas;\n• **DJ Papaléguas** com playlists inteligentes por gênero e país;\n• **Filmes e TV** com envio direto para Chromecast/Smart TV;\n• **Análise de Mercado Financeiro** em tempo real e **App Android** próprio.',
    category: 'papaleguas_core'
  },
  {
    q: 'quem criou a papaleguas ia e como voce funciona?',
    a: 'Eu sou a **Papaléguas IA**, assistente conversacional nativa criada dentro do projeto **Papaléguas** usando a linguagem própria **PPL** (compilada em C11/AVX2) combinada com arquitetura **Dual-Brain** (`3B Q8_4` profundo com janela de `8192` tokens + `0.5B Q8_0` rápido), memória semântica persistente (`.pplmem`), raciocínio simbólico exato (matemática, conversões e calendário) e curadoria cooperativa Edge AI.',
    category: 'papaleguas_core'
  },
  {
    q: 'como funciona a opcao de link no chat da papaleguas ia?',
    a: 'Basta clicar no botão **`🔗`** ao lado do campo de mensagem (ou colar qualquer link `https://...` diretamente no chat). Eu acesso a página pública com segurança, removo anúncios e scripts, salvo os blocos verificados na minha memória `.pplmem` e gero um resumo estruturado com os principais pontos!',
    category: 'papaleguas_core'
  },
  {
    q: 'como ensinar algo novo para a papaleguas ia?',
    a: 'Você pode me ensinar de duas formas:\n1. Escrevendo **`corrigindo: ...`** ou **`aprenda que ...`** aqui no chat — eu salvo imediatamente como regra verificada na memória de raciocínio e no `.pplmem`;\n2. Colando um link público com o botão **`🔗`** — eu extraio, resumo e memorizo o conteúdo automaticamente.',
    category: 'papaleguas_core'
  },
  {
    q: 'como ativar privacidade ou navegar anonimo no papaleguas?',
    a: 'O Papaléguas já protege sua navegação por padrão com criptografia **PPL-PQC** (URLs `/proxy?ppl=`, `/search?ppl=` e `/baixatube?ppl=`), **Cloudflare WARP** e bloqueio de rastreadores/anúncios. Se quiser anonimato máximo em múltiplos saltos ou acessar sites `.onion`, basta ativar o **Modo Tor** com 1 clique na barra superior do navegador.',
    category: 'papaleguas_core'
  },
  {
    q: 'o que e inteligencia artificial e como ela aprende?',
    a: 'Inteligência Artificial (IA) é a área da computação dedicada a criar sistemas capazes de compreender linguagem, reconhecer padrões, raciocinar e tomar decisões. Ela aprende analisando grandes volumes de exemplos, ajustando parâmetros internos para reduzir erros e combinando esse aprendizado com memória verificada e ferramentas exatas.',
    category: 'tech_core'
  },
  {
    q: 'qual a diferenca entre ram e armazenamento ssd ou hd?',
    a: '• **RAM (Memória Volátil):** é a mesa de trabalho ultrarrápida do computador onde ficam os programas e dados em uso agora; apaga quando desliga.\n• **SSD/HD (Armazenamento):** é o arquivo permanente onde ficam o sistema, fotos, documentos e modelos salvos mesmo com o aparelho desligado.',
    category: 'tech_core'
  },
  {
    q: 'qual a diferenca entre http e https?',
    a: 'O **HTTP** trafega os dados em texto aberto entre o navegador e o site. Já o **HTTPS** adiciona criptografia **TLS/SSL**, garantindo que ninguém no meio da rede consiga ler ou alterar senhas, mensagens ou informações enviadas.',
    category: 'tech_core'
  },
  {
    q: 'como escolher uma senha forte e segura?',
    a: 'Para criar uma senha realmente segura:\n1. Use pelo menos **12 a 16 caracteres** misturando letras maiúsculas, minúsculas, números e símbolos (ou uma frase longa única);\n2. Nunca repita a mesma senha em sites diferentes;\n3. Ative **autenticação em dois fatores (2FA)** nas contas importantes.',
    category: 'tech_core'
  },
  {
    q: 'dicas praticas para estudar melhor e manter o foco',
    a: 'Três técnicas comprovadas para manter o foco nos estudos:\n1. **Blocos curtos (Pomodoro):** estude 25 minutos focado e faça 5 minutos de pausa longe do celular;\n2. **Revisão ativa:** explique a matéria com suas próprias palavras ou resolva exercícios em vez de só reler;\n3. **Ambiente limpo:** deixe notificações silenciadas e apenas o material da sessão aberto.',
    category: 'study_core'
  },
  {
    q: 'dicas simples para dormir melhor a noite',
    a: 'Hábitos simples que melhoram muito a qualidade do sono:\n1. **Horário regular:** procure dormir e acordar sempre em horários parecidos;\n2. **Menos telas à noite:** reduza luz forte de celular/TV 45 minutos antes de deitar;\n3. **Ambiente calmo:** quarto escuro, fresco e evitar cafeína no fim da tarde (um chá morno de camomila ou erva-cidreira ajuda a relaxar).',
    category: 'wellness_core'
  },
  {
    q: 'what makes papaleguas browser special?',
    a: '**Papaléguas** (`papaleguas.app`) is a free, ad-free, privacy-first browser featuring a native **PPL AI engine** (with persistent `.pplmem` memory, `🔗` link summarization, and exact reasoning tools), built-in **Cloudflare WARP & Tor**, **BaixaTube** ad-free video/audio, **DJ Papaléguas** music player, and **Smart TV Cast**.',
    category: 'papaleguas_en'
  },
  {
    q: 'como funciona o anexo de arquivos no chat da papaleguas ia?',
    a: 'Clique no botão **`📎`** ao lado do campo de mensagem para enviar um arquivo **PDF, TXT, CSV, JSON ou código** (`.js`, `.py`, `.html`, `.css`, `.c`). Eu extraio o texto automaticamente e posso resumir, explicar, revisar código ou responder perguntas sobre o documento!',
    category: 'papaleguas_core'
  },
  {
    q: 'escreva uma funcao python para verificar se um numero e primo',
    a: 'Aqui está uma função Python limpa e eficiente:\n\n```python\ndef eh_primo(n: int) -> bool:\n    if n < 2:\n        return False\n    if n == 2:\n        return True\n    if n % 2 == 0:\n        return False\n    for i in range(3, int(n ** 0.5) + 1, 2):\n        if n % i == 0:\n            return False\n    return True\n```\nEla testa divisores ímpares apenas até a raiz quadrada de `n`.',
    category: 'code_core'
  },
  {
    q: 'qual a diferenca entre let const e var em javascript?',
    a: '• **`const`**: escopo de bloco e não permite reatribuição da variável (preferida por padrão);\n• **`let`**: escopo de bloco e permite alterar o valor depois;\n• **`var`**: escopo de função e sofre *hoisting* (evite em código moderno).',
    category: 'code_core'
  },
  {
    q: 'como funciona a fotossintese nas plantas?',
    a: 'A **fotossíntese** é o processo pelo qual plantas, algas e algumas bactérias convertem **luz solar**, **água (`H₂O`)** e **gás carbônico (`CO₂`)** em **glicose** (energia) e **oxigênio (`O₂`)**, usando um pigmento verde chamado **clorofila** presente nos cloroplastos.',
    category: 'science_core'
  },
  {
    q: 'o que e taxa selic e como ela afeta os investimentos?',
    a: 'A **taxa Selic** é a taxa básica de juros da economia brasileira, definida pelo **Copom** (Banco Central). Quando a Selic sobe, investimentos de **renda fixa** (como Tesouro Selic e CDBs) rendem mais e o crédito fica mais caro; quando cai, estimula o consumo e tende a valorizar ativos de risco como ações.',
    category: 'finance_core'
  },
  {
    q: 'qual e a capital do brasil e em que regiao ela fica?',
    a: 'A capital do Brasil é **Brasília**, localizada no **Distrito Federal**, na região **Centro-Oeste** do país.',
    category: 'brazil_core'
  },
  {
    q: 'o que e juros compostos e qual a formula?',
    a: '**Juros compostos** são juros calculados sobre o capital inicial somado aos juros acumulados dos períodos anteriores ("juros sobre juros").\n\nFórmula: **`M = C × (1 + i)^t`**, onde `M` é o montante final, `C` o capital inicial, `i` a taxa por período e `t` o número de períodos.',
    category: 'finance_core'
  }
];

const EXTRA_REASONING_PATTERNS = [
  {
    id: 'rp_seed_math_check',
    category: 'math',
    pattern: 'calcular desconto porcentagem juros media regra tres expressao',
    hint: 'Mostre o resultado exato de forma clara e direta, conferindo passo a passo antes de responder.',
    source: 'seed'
  },
  {
    id: 'rp_seed_conversation',
    category: 'conversation',
    pattern: 'conversar papo conselho opiniao motivacao dia cansado feliz',
    hint: 'Responda com empatia, naturalidade e objetividade no mesmo idioma do usuário, sem citações artificiais.',
    source: 'seed'
  },
  {
    id: 'rp_seed_code',
    category: 'code',
    pattern: 'codigo javascript python html css sql bug funcao algoritmo',
    hint: 'Apresente código limpo, funcional e direto ao ponto com breve explicação do que faz.',
    source: 'seed'
  }
];

function runTraining() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(path.dirname(SFT_OUT_FILE), { recursive: true });

  // 1. Limpeza + Treinamento em ppl_reasoning_memory.json
  let reason = {
    version: 1,
    totalVerifiedAnswers: 0,
    totalCorrectionsLearned: 0,
    totalFilteredForeign: 0,
    totalCitationsFixed: 0,
    entries: [],
    curatedForLora: []
  };
  if (fs.existsSync(REASONING_FILE)) {
    try { reason = JSON.parse(fs.readFileSync(REASONING_FILE, 'utf8')); } catch (e) {}
  }
  const prevReasonEntries = Array.isArray(reason.entries) ? reason.entries.length : 0;
  const prevCurated = Array.isArray(reason.curatedForLora) ? reason.curatedForLora.length : 0;

  reason.entries = (Array.isArray(reason.entries) ? reason.entries : []).filter((e) => {
    if (!e || typeof e !== 'object') return false;
    if (e.source === 'seed') return true;
    return !isNoisyText(e.goodAnswer || e.hint || '');
  });
  const existingIds = new Set(reason.entries.map((e) => e && e.id));
  for (const rp of EXTRA_REASONING_PATTERNS) {
    if (!existingIds.has(rp.id)) {
      reason.entries.push(Object.assign({ hits: 0, createdAt: new Date().toISOString() }, rp));
      existingIds.add(rp.id);
    }
  }

  reason.curatedForLora = (Array.isArray(reason.curatedForLora) ? reason.curatedForLora : []).filter((c) => {
    return c && !isNoisyText(c.question) && !isNoisyText(c.answer);
  });
  const curatedKeys = new Set(reason.curatedForLora.map((c) => normKey(c.question)));
  let addedCurated = 0;
  for (const pair of CURATED_TRAINING_PAIRS) {
    const k = normKey(pair.q);
    if (!curatedKeys.has(k)) {
      reason.curatedForLora.push({
        question: pair.q,
        answer: pair.a,
        category: pair.category,
        sourcesCount: 1,
        at: new Date().toISOString()
      });
      curatedKeys.add(k);
      addedCurated++;
    }
  }
  fs.writeFileSync(`${REASONING_FILE}.tmp`, JSON.stringify(reason, null, 2), 'utf8');
  fs.renameSync(`${REASONING_FILE}.tmp`, REASONING_FILE);

  // 2. Higienização + Destilação no QA Cache (papaleguas_qa_cache.json)
  let qaRaw = { version: 1, entries: [] };
  if (fs.existsSync(QA_CACHE_FILE)) {
    try { qaRaw = JSON.parse(fs.readFileSync(QA_CACHE_FILE, 'utf8')); } catch (e) {}
  }
  const isArr = Array.isArray(qaRaw);
  const qaList = isArr ? qaRaw : (Array.isArray(qaRaw.entries) ? qaRaw.entries : []);
  const beforeQa = qaList.length;
  const cleanQa = qaList.filter((e) => e && !isNoisyText(e.a || e.answer || ''));
  const qaMap = new Map();
  for (const e of cleanQa) {
    const k = e.k || normKey(e.q || e.question || '');
    if (k) qaMap.set(k, e);
  }
  let qaTrained = 0;
  for (const pair of CURATED_TRAINING_PAIRS) {
    const isEn = pair.category === 'papaleguas_en';
    const rawQ = isEn ? `en:${pair.q}` : pair.q;
    const k = qaSemanticKey(rawQ);
    const toks = k.split(' ').filter((w) => w.length >= 3);
    qaMap.set(k, {
      k,
      q: rawQ,
      t: toks,
      a: pair.a,
      ts: Date.now()
    });
    qaTrained++;
  }
  // Absorve também os melhores pares limpos curados pelos APKs Android (edge_curated_sft.jsonl) no QA Cache (<10ms!)
  let qaFromEdge = 0;
  const edgeQaSrc = path.join(ROOT, 'papaleguas/data/edge_curated_sft.jsonl');
  if (fs.existsSync(edgeQaSrc)) {
    try {
      const edgeRawLines = fs.readFileSync(edgeQaSrc, 'utf8').split('\n');
      for (const line of edgeRawLines) {
        if (qaFromEdge >= 250 || !line.trim()) continue;
        try {
          const obj = JSON.parse(line);
          if (!Array.isArray(obj.messages)) continue;
          const uMsg = obj.messages.find((m) => m && m.role === 'user');
          const aMsg = obj.messages.find((m) => m && m.role === 'assistant');
          const qTxt = String((uMsg && uMsg.content) || '').trim();
          const aTxt = String((aMsg && aMsg.content) || '').trim();
          if (qTxt.length < 10 || aTxt.length < 40 || isNoisyText(aTxt)) continue;
          const k = qaSemanticKey(qTxt);
          if (!k || k.length < 5 || qaMap.has(k)) continue;
          qaMap.set(k, {
            k,
            q: qTxt,
            t: k.split(' ').filter((w) => w.length >= 3),
            a: aTxt.slice(0, 1200),
            ts: Date.now()
          });
          qaFromEdge++;
        } catch (err) {}
      }
    } catch (e) {}
  }
  const finalQaList = Array.from(qaMap.values()).slice(-1000);
  if (isArr) {
    fs.writeFileSync(`${QA_CACHE_FILE}.tmp`, JSON.stringify(finalQaList, null, 2), 'utf8');
  } else {
    qaRaw.entries = finalQaList;
    fs.writeFileSync(`${QA_CACHE_FILE}.tmp`, JSON.stringify(qaRaw, null, 2), 'utf8');
  }
  fs.renameSync(`${QA_CACHE_FILE}.tmp`, QA_CACHE_FILE);

  // 3. Exportação do Dataset Limpo ChatML SFT (.jsonl) — une curados + QA Cache + Edge Grid Android + niara_train.jsonl higienizado!
  const sftLines = [];
  const seenSft = new Set();
  const sysPrompt = 'Você é a Papaléguas PPL-AI, assistente conversacional nativa do navegador Papaléguas. Converse de forma natural, amigável, clara e direta no mesmo idioma do usuário.';
  const HTML_ENTITIES = {
    aacute: 'á', Aacute: 'Á', agrave: 'à', Agrave: 'À', acirc: 'â', Acirc: 'Â', atilde: 'ã', Atilde: 'Ã',
    eacute: 'é', Eacute: 'É', ecirc: 'ê', Ecirc: 'Ê', iacute: 'í', Iacute: 'Í',
    oacute: 'ó', Oacute: 'Ó', ocirc: 'ô', Ocirc: 'Ô', otilde: 'õ', Otilde: 'Õ',
    uacute: 'ú', Uacute: 'Ú', uuml: 'ü', Uuml: 'Ü', ccedil: 'ç', Ccedil: 'Ç',
    amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', ndash: '–', mdash: '—',
    laquo: '«', raquo: '»', ordm: 'º', ordf: 'ª', copy: '©', reg: '®'
  };
  const decodeHtmlEntities = (txt) => String(txt || '')
    .replace(/&#(\d+);/g, (_, n) => { const c = Number(n); return (c >= 32 && c <= 0x10ffff) ? String.fromCodePoint(c) : ' '; })
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => { const c = parseInt(h, 16); return (c >= 32 && c <= 0x10ffff) ? String.fromCodePoint(c) : ' '; })
    .replace(/&([a-zA-Z]+);/g, (m, name) => (Object.prototype.hasOwnProperty.call(HTML_ENTITIES, name) ? HTML_ENTITIES[name] : m))
    .replace(/\s+/g, ' ')
    .trim();
  const pushSft = (q, a, category) => {
    const qClean = decodeHtmlEntities(String(q || '').replace(/^en:/i, ''));
    const aClean = decodeHtmlEntities(String(a || ''));
    if (qClean.length < 4 || aClean.length < 18 || aClean.length > 2600) return false;
    if (isNoisyText(qClean) || isNoisyText(aClean)) return false;
    const k = normKey(qClean);
    if (!k || k.length < 4 || seenSft.has(k)) return false;
    seenSft.add(k);
    sftLines.push(JSON.stringify({
      messages: [
        { role: 'system', content: sysPrompt },
        { role: 'user', content: qClean },
        { role: 'assistant', content: aClean }
      ],
      category: category || 'curated'
    }));
    return true;
  };

  for (const c of reason.curatedForLora) {
    pushSft(c.question, c.answer, c.category || 'curated');
  }
  for (const e of finalQaList) {
    pushSft(e.q || e.question, e.a || e.answer, 'qa_cache');
  }
  // Absorve currículo oficial da linguagem PPL + soluções compiladas e validadas no PPL Evolution Lab
  let importedPplLang = 0;
  for (const [pplFile, catName] of [
    [path.join(ROOT, 'niara/datasets/ppl_lang_sft.jsonl'), 'ppl_lang'],
    [path.join(ROOT, 'papaleguas/data/ppl_lab_validated.jsonl'), 'ppl_lab_validated']
  ]) {
    if (!fs.existsSync(pplFile)) continue;
    try {
      const pLines = fs.readFileSync(pplFile, 'utf8').split('\n');
      for (const line of pLines) {
        if (!line.trim()) continue;
        try {
          const obj = JSON.parse(line);
          if (!Array.isArray(obj.messages)) continue;
          const uMsg = obj.messages.find((m) => m && m.role === 'user');
          const aMsg = obj.messages.find((m) => m && m.role === 'assistant');
          if (uMsg && aMsg && pushSft(uMsg.content, aMsg.content, catName)) {
            importedPplLang++;
          }
        } catch (err) {}
      }
    } catch (e) {}
  }
  // Absorve exemplos curados pela Rede Cooperativa Edge AI (APKs Android) com higienização de entidades HTML
  const edgeSftFile = path.join(ROOT, 'papaleguas/data/edge_curated_sft.jsonl');
  let importedEdgeGrid = 0;
  if (fs.existsSync(edgeSftFile)) {
    try {
      const edgeLines = fs.readFileSync(edgeSftFile, 'utf8').split('\n');
      for (const line of edgeLines) {
        if (!line.trim()) continue;
        try {
          const obj = JSON.parse(line);
          if (!Array.isArray(obj.messages)) continue;
          const uMsg = obj.messages.find((m) => m && m.role === 'user');
          const aMsg = obj.messages.find((m) => m && m.role === 'assistant');
          if (uMsg && aMsg && pushSft(uMsg.content, aMsg.content, 'edge_grid_android')) {
            importedEdgeGrid++;
          }
        } catch (err) {}
      }
    } catch (e) {}
  }
  // Absorve exemplos limpos do niara_train.jsonl (se existir), filtrando qualquer lixo ou duplicata
  const legacyTrainFile = path.join(ROOT, 'niara/datasets/niara_train.jsonl');
  let importedLegacy = 0;
  if (fs.existsSync(legacyTrainFile)) {
    try {
      const rawLines = fs.readFileSync(legacyTrainFile, 'utf8').split('\n');
      for (const line of rawLines) {
        if (!line.trim()) continue;
        try {
          const obj = JSON.parse(line);
          if (!Array.isArray(obj.messages)) continue;
          const uMsg = obj.messages.find((m) => m && m.role === 'user');
          const aMsg = obj.messages.find((m) => m && m.role === 'assistant');
          if (uMsg && aMsg && pushSft(uMsg.content, aMsg.content, 'niara_train_clean')) {
            importedLegacy++;
          }
        } catch (err) {}
      }
    } catch (e) {}
  }
  fs.writeFileSync(SFT_OUT_FILE, sftLines.join('\n') + '\n', 'utf8');

  console.log(JSON.stringify({
    ok: true,
    reasoningPatterns: { before: prevReasonEntries, after: reason.entries.length },
    curatedLoraSamples: { before: prevCurated, after: reason.curatedForLora.length, added: addedCurated },
    qaCache: { before: beforeQa, cleaned: beforeQa - cleanQa.length, curatedInjected: qaTrained, after: finalQaList.length },
    sftDataset: { file: SFT_OUT_FILE, samples: sftLines.length, importedPplLang, importedFromEdgeGrid: importedEdgeGrid, importedFromNiaraTrain: importedLegacy }
  }, null, 2));
}

runTraining();
