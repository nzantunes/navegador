'use strict';

/**
 * Base Canônica de Arquitetura, Origem da Niara e Tecnologias do Papaléguas
 * -------------------------------------------------------------------------
 * Fonte única e factual (verificada no repositório) para a Niara responder com
 * 100% de precisão sobre como ela surgiu, quais linguagens de programação foram
 * usadas e como toda a aplicação Papaléguas funciona por dentro.
 */

const PAPALEGUAS_TECH_FACTS = {
  languages: [
    {
      name: 'JavaScript (Node.js + Electron + PWA)',
      role: 'Servidor HTTP principal (`main/server.js`, porta 8080), orquestração da Niara (`niara/core/site-agent.js`, `ppl-ai-worker.js`, `ppl-reasoning.js`), transmissão Smart TV/Chromecast (`main/cast-manager.js`), watchdog 24/7 (`bin/papaleguas-watchdog.js`) e interface web/PWA (`src/`).'
    },
    {
      name: 'PPL (Papaléguas Programming Language)',
      role: 'Linguagem própria criada no projeto (`papaleguas-lang/`), com lexer, parser, verificador de políticas `@policy`, otimizador e compilador para C11/N-API (`.ppl.node`), binário nativo (`.pplbin`), WebAssembly (`.ppl.wasm`) e x86-64 ELF64 — hoje com 33 módulos nativos ativos.'
    },
    {
      name: 'C11 (AVX2, FMA, F16C e pthreads)',
      role: 'Motor neural Transformer nativo da Niara (`niara/ppl/ppl-ai-engine.h`) para inferência 100% local em CPU, com KV-Cache FP16, quantização `Q8_0` e precisão mista `Q8_4`, prefill em batch e thread pool persistente, além dos motores de compressão (`PPLZ`), scraper e criptografia pós-quântica.'
    },
    {
      name: 'Rust (`papaleguas-core` via N-API)',
      role: 'Módulo nativo compilado em Rust (`papaleguas_core.node` com `napi-rs`, `serde` e `regex`) para aceleração de indexação, busca e processamento textual.'
    },
    {
      name: 'Java (Android SDK nativo)',
      role: 'Aplicativo oficial Android (`android-app/` → `papaleguas.apk`) com `KeepAliveWebView`, `MediaPlaybackService` (áudio com tela apagada), `AppUpdater` e serviços em segundo plano.'
    },
    {
      name: 'Python (`niara/tools/`)',
      role: 'Ferramentas offline de conversão de modelos (`GGUF → .pplmodel` em `convert-gguf-to-pplmodel.py`), otimização/selo de integridade `PPL2` (`optimize-pplmodel.py`) e notebook opcional de fine-tune QLoRA.'
    },
    {
      name: 'HTML5, CSS3 e Bash (Shell Script)',
      role: 'Frontend responsivo com Service Worker PWA (`src/chat.html`, `src/newtab.html`, `src/musica.html`, `src/sw.js`) e scripts de persistência 24/7, túneis e bloqueio de suspensão (`start-persistent.sh`, `bin/ppl-fast-verify.sh`).'
    }
  ],
  niaraOrigin: {
    summary: 'A Niara (Papaléguas IA) surgiu como a assistente nativa e independente do navegador Papaléguas, projetada para rodar 100% localmente em CPU — sem depender de APIs pagas de nuvem — usando um motor de inferência próprio escrito em PPL + C11/AVX2.',
    architecture: [
      'Arquitetura Dual-Brain (dois cérebros generativos locais): os pesos neurais base vêm dos modelos abertos **Qwen 2.5 Instruct**, convertidos para o formato binário próprio `.pplmodel` com selo `PPL2` — **cérebro rápido `0.5B Q8_0`** (~532 MB) para respostas ágeis do dia a dia e **cérebro profundo `3B Q8_4`** (~2,2 GB) para código, comparações técnicas e revisão em segundo plano.',
      'Raciocínio simbólico exato (`niara/core/ppl-reasoning.js`): resolve matemática, porcentagens, descontos, regra de três, juros compostos, conversões de unidades e calendário em `<5ms` sem erro de aproximação.',
      'Memória e ancoragem factual: memória semântica nativa `.pplmem`, cache saneado (`PPL-QCache`), ficha de fatos verificados do Papaléguas, extrator/resumidor de links (`🔗`) e busca ao vivo com fontes.',
      'Detecção automática de idioma/país (`niara/core/niara-i18n.js`), inclusive para conexões via rede Tor (`cf-ipcountry: T1`), e controle adaptativo de amostragem (`niara/core/ai-smart-params.js`).'
    ]
  },
  appArchitecture: [
    'Servidor principal unificado em Node.js (`main/server.js`, porta `8080`) carregando os 33 módulos nativos PPL in-process via N-API (`.ppl.node`) e o núcleo Rust (`papaleguas_core.node`).',
    'Mídia e entretenimento: **BaixaTube** (YouTube sem anúncios com download MP4/MP3), **DJ Música** localizado por país com playlists/download e **Filmes** com transmissão para Smart TV/Chromecast (`main/cast-manager.js` via `castv2-client`, DIAL, SSDP e DLNA).',
    'Privacidade e rede: **Busca Privada** com bloqueio de anúncios e rastreadores (`adblock_engine`, `privacy_shield`, `shield_guard`), túnel **Cloudflare (`cloudflared`)** publicando `https://papaleguas.app`, e roteamento privado via **WARP (`bin/usque` SOCKS5)** e **Tor**.',
    'Persistência 24/7: **Watchdog (`bin/papaleguas-watchdog.js`)** com sonda nativa `watchdog_probe.ppl.node`, auto-recuperação automática e proteção `systemd-inhibit` para manter o servidor ativo mesmo com a tampa do notebook fechada.'
  ]
};

function normalizeQuestion(message) {
  return String(message || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

function isPapaleguasTechQuestion(message) {
  const s = normalizeQuestion(message);
  if (!s || s.length > 260) return false;
  // Não interceptar pedidos explícitos para gerar/escrever código PPL
  if (/\b(?:escreva|crie|gere|faca|implemente)\b.*\b(?:codigo|funcao|modulo|export\s+fn|@policy)\b/i.test(s)) {
    return false;
  }
  const mentionsTarget = /\b(?:niara|papa\s*-?\s*leguas|esse\s+sistema|este\s+sistema|esse\s+app|este\s+app|esse\s+navegador|este\s+navegador|esse\s+site|este\s+site|voce|sua\s+origem|seu\s+surgimento|sua\s+arquitetura|seu\s+codigo|suas\s+tecnologias|por\s+dentro)\b/i.test(s);
  if (!mentionsTarget) return false;

  const asksLanguages = /\b(?:linguage(?:m|ns)\s+de\s+programa[cç][aã]o|quais?\s+linguage(?:m|ns)|em\s+qual\s+linguagem|em\s+que\s+linguagem|foi\s+(?:feita|feito|criada|criado|programad[oa]|desenvolvid[oa])\s+em|stack\s+tecnol[oó]gic|quais?\s+tecnologias?\s+(?:foram\s+)?usad)/i.test(s);
  const asksOrigin = /\b(?:como\s+(?:a\s+niara|voce|o\s+papaleguas)\s+(?:surgiu|nasceu|foi\s+criad[oa]|foi\s+feit[oa]|funciona\s+por\s+dentro)|origem\s+da\s+niara|surgimento\s+da\s+niara|como\s+foi\s+feit[oa]\s+o\s+surgimento|como\s+voce\s+funciona\s+por\s+dentro|qual\s+(?:modelo|llm|motor)\s+(?:voce|a\s+niara)\s+usa)\b/i.test(s);
  const asksArchitecture = /\b(?:arquitetura\s+(?:do\s+papaleguas|da\s+niara|do\s+sistema)|como\s+(?:funciona|e\s+feito)\s+(?:o\s+sistema|a\s+aplicacao|o\s+papaleguas\s+por\s+dentro)|tecnologias?\s+(?:do\s+papaleguas|da\s+niara|usadas?\s+no\s+sistema))\b/i.test(s);

  return Boolean(asksLanguages || asksOrigin || asksArchitecture);
}

function buildPapaleguasTechReply(message, lang = 'pt') {
  const s = normalizeQuestion(message);
  const targetLang = String(lang || 'pt').toLowerCase().slice(0, 2);
  const asksLanguages = /\b(?:linguage(?:m|ns)|stack|tecnologias?|program(?:a[cç][aã]o|ad[oa]s?)|c11|rust|python|java|node)\b/i.test(s);
  const asksOrigin = /\b(?:surgiu|nasceu|origem|surgimento|criad[oa]|niara|modelo|llm|motor|voce\s+funciona)\b/i.test(s);
  const asksApp = /\b(?:aplicacao|sistema|arquitetura|por\s+dentro|papaleguas)\b/i.test(s);

  if (targetLang === 'en') {
    return (
      '⚡ **How Niara & Papaléguas work under the hood:**\n\n' +
      '• **Origin of Niara:** Built as the native, offline-first AI of Papaléguas Browser, running 100% locally on CPU via a custom **PPL + C11/AVX2** Transformer engine (`niara/ppl/ppl-ai-engine.h`). Its neural weights come from open **Qwen 2.5 Instruct** models converted to `.pplmodel` (Dual-Brain: `0.5B Q8_0` fast brain + `3B Q8_4` deep brain), paired with exact symbolic reasoning (`ppl-reasoning.js`) and `.pplmem` memory.\n' +
      '• **Programming languages used:** **JavaScript** (Node.js server, Electron, PWA frontend), **PPL** (custom language compiled to C11/N-API, WASM and x86-64 ELF64 — 33 active native modules), **C11 AVX2/F16C** (AI inference, compression, scraper, PQC), **Rust** (`papaleguas-core` via N-API), **Java** (native Android APK), **Python** (offline GGUF → `.pplmodel` tools), plus **HTML5/CSS3/Bash**.\n' +
      '• **System architecture:** Unified Node.js server (port 8080), BaixaTube, DJ Music, Movies with Smart TV Cast (CastV2/DIAL/DLNA), Private Search (WARP/Tor + adblock), Cloudflare Tunnel (`papaleguas.app`) and a 24/7 Watchdog.'
    );
  }

  const sections = [];

  if (asksOrigin || (!asksLanguages && !asksApp)) {
    sections.push(
      `🧠 **Como surgiu e como funciona a Niara:**\n${PAPALEGUAS_TECH_FACTS.niaraOrigin.summary}\n` +
      PAPALEGUAS_TECH_FACTS.niaraOrigin.architecture.map((line) => `• ${line}`).join('\n')
    );
  }

  if (asksLanguages || (!asksOrigin && !asksApp) || (asksOrigin && asksApp)) {
    sections.push(
      '💻 **Linguagens de programação usadas no Papaléguas:**\n' +
      PAPALEGUAS_TECH_FACTS.languages.map((l) => `• **${l.name}:** ${l.role}`).join('\n')
    );
  }

  if (asksApp || (!asksLanguages && !asksOrigin)) {
    sections.push(
      '⚙️ **Como a aplicação funciona por dentro:**\n' +
      PAPALEGUAS_TECH_FACTS.appArchitecture.map((line) => `• ${line}`).join('\n')
    );
  }

  return `⚡ **Arquitetura & Origem do Papaléguas / Niara**\n\n${sections.join('\n\n')}`;
}

function getPapaleguasTechRagContext(message) {
  const s = normalizeQuestion(message);
  if (!/\b(?:niara|papa\s*-?\s*leguas|ppl|pplmodel|pplmem|linguage|arquitetura|tecnologia|surgiu|origem|motor|rust|c11|android|apk|cast|watchdog)\b/i.test(s)) {
    return '';
  }
  return (
    'Fatos técnicos verificados do sistema Papaléguas & Niara: ' +
    'Linguagens usadas: JavaScript (Node.js servidor porta 8080, Electron, PWA), PPL (linguagem própria compilada para C11/N-API/WASM/x64 com 33 módulos nativos), ' +
    'C11 com AVX2/FMA/F16C (motor Transformer local ppl-ai-engine.h), Rust (papaleguas-core via N-API), Java (app Android papaleguas.apk), Python (conversão GGUF->.pplmodel e otimização PPL2), HTML5/CSS3 e Bash. ' +
    'Origem e núcleo da Niara: assistente nativa local do Papaléguas com arquitetura Dual-Brain usando pesos abertos Qwen 2.5 Instruct convertidos para .pplmodel (0.5B Q8_0 rápido + 3B Q8_4 profundo), ' +
    'raciocínio simbólico exato (<5ms em ppl-reasoning.js), memória .pplmem, busca privada com WARP/Tor, Cloudflare Tunnel (papaleguas.app), Smart TV Cast (CastV2/DIAL/DLNA) e Watchdog 24/7.'
  );
}

function getArchitectureMemorySnippets() {
  return [
    {
      topic: 'Origem e arquitetura da Niara (Papaléguas IA)',
      text: `${PAPALEGUAS_TECH_FACTS.niaraOrigin.summary} ${PAPALEGUAS_TECH_FACTS.niaraOrigin.architecture.join(' ')}`,
      url: 'https://papaleguas.app'
    },
    {
      topic: 'Linguagens de programação e tecnologias do Papaléguas',
      text: PAPALEGUAS_TECH_FACTS.languages.map((l) => `${l.name}: ${l.role}`).join(' '),
      url: 'https://papaleguas.app'
    },
    {
      topic: 'Funcionamento interno da aplicação Papaléguas',
      text: PAPALEGUAS_TECH_FACTS.appArchitecture.join(' '),
      url: 'https://papaleguas.app'
    }
  ];
}

module.exports = {
  PAPALEGUAS_TECH_FACTS,
  isPapaleguasTechQuestion,
  buildPapaleguasTechReply,
  getPapaleguasTechRagContext,
  getArchitectureMemorySnippets
};
