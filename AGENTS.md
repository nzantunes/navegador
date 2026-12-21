# Papaléguas — Regra Persistente de Economia de Tokens & Mapa Rápido

## 1. Disciplina de Economia de Tokens (SEMPRE ATIVA — MODO ECO EXTREMO)
- **Check de saúde em 1 linha:** use `bash bin/ppl-health-brief.sh` (~60 tokens) em vez de `curl` bruto em `/api/papaleguas/system-resources`, `ps` ou ler `agent_ppl_status.json` inteiro.
- **Leitura cirúrgica:** nunca leia arquivos grandes inteiros (`main/server.js` ~31k linhas; `niara/core/site-agent.js` ~3.2k; `MELHORIAS_AGENTE.md` ler só `L1-L30`). Use `grep -n` primeiro e leia apenas o bloco exato (`StartLine`/`EndLine`, máx. ~60–100 linhas).
- **Saídas curtas:** limite comandos de terminal com `head`/`tail` ou `grep` para evitar despejar logs grandes no contexto.
- **Chamadas em lote:** agrupe leituras, edições e testes independentes em chamadas paralelas (mínimo de turnos possível).
- **Verificação em 1 passo:** use `bash bin/ppl-fast-verify.sh [arquivos.js...]` e rode **apenas** o teste da área alterada (`ai-intelligence-benchmark.js` só quando alterar IA).
- **Respostas diretas:** responda de forma concisa em **PT-BR** com links `file://` clicáveis, sem repetir código extenso já editado.
- **Não edite nem apague** arquivos fora de `/home/nain/Área de trabalho/navegador` sem confirmação explícita.

## 2. Mapa Rápido do Projeto (evite `find`/`ls` exploratórios)
- `main/server.js` — servidor HTTP principal (porta `8080`), rotas `/api/*`, proxy WARP/Tor, DJ Música, BaixaTube, filmes.
- `main/cast-manager.js` — transmissão Smart TV/Chromecast (`castv2-client`, DIAL 8008, SSDP, DLNA, Roku).
- `niara/core/site-agent.js` — chat Papaléguas IA (`/api/site-agent`, `/api/site-agent/stream`), extrator de links `🔗`, RAG `.pplmem`.
- `niara/core/ppl-ai-worker.js` — worker nativo C11 do modelo `0.5B Q8_0` (`papaleguas/data/models/papaleguas.pplmodel`).
- `niara/core/ai-smart-params.js` — parâmetros adaptativos por intenção (`papaleguas/data/ai_smart_params.json`, `/api/niara/params`).
- `niara/core/ppl-reasoning.js` — raciocínio simbólico exato (`<1ms`: matemática, descontos, conversões, calendário, memória de sessão).
- `niara/core/niara-i18n.js` — detecção de país/idioma (incluindo Tor `cf-ipcountry: T1`) e limpeza de HTML.
- `niara/ppl/ppl-ai-engine.h` & `niara/ppl/papaleguas_ai.ppl` — motor Transformer C11/AVX2 nativo (`Q8_ACTIVE`, `set_sampling`).
- `niara/tools/train-papaleguas-ai.js` — higienização, destilação e geração de `niara/datasets/papaleguas_clean_sft.jsonl`.
- `src/chat.html` & `src/newtab.html` — UI do chat IA (com botão `🔗` e chip `🔗 Resumir link`).
- `src/musica.html` — player de música & DJ Papaléguas localizado por país.
- `src/ppl-i18n.js` & `src/sw.js` — traduções frontend e Service Worker PWA (incrementar `CACHE_NAME` ao editar `src/`).
- `tests/ai-intelligence-benchmark.js` — benchmark de 12 casos da IA (`node tests/ai-intelligence-benchmark.js`).

## 3. Daemons & Reinício Seguro
- **NUNCA mate** `bin/papaleguas-watchdog.js` nem `bin/usque` (`127.0.0.1:40000`).
- Para recarregar backend (`main/*.js` ou `niara/*.js`), mate **apenas** `^node main/server.js$` (o watchdog sobe outro automaticamente em ~15s) ou rode `bash bin/ppl-fast-verify.sh`.
- Se `ppl-fast-verify.sh` retornar `SERVER_TIMEOUT`, verifique `ss -tlnp | grep ":8080 "` e mate apenas eventual `node main/server.js` duplicado que não seja dono da porta `8080` (libera ~2,2 GB RAM).
- Arquivos em `src/` são servidos direto do disco (sem precisar reiniciar `server.js`, apenas bump em `src/sw.js` se alterar UI).

## 4. Honestidade Técnica & Foco em Resultados Reais (SEMPRE ATIVA)
- **Fale a real antes de codar:** antes de implementar uma ideia nova, diga sem rodeios se ela traz **ganho real para quem usa o Papaléguas** (TTFT, qualidade das respostas, estabilidade, RAM/CPU), se é **laboratório/estudo**, ou se bate em **limite físico** do hardware (`4 cores CPU, 7.2 GB RAM, sem GPU`).
- **Zero teatro / zero módulo órfão:** não crie funções, badges ou loops autônomos que só geram números no painel sem serem chamados de verdade no produto.
- **Prioridade 70/30:** priorize melhorias com impacto mensurável no chat Niara, buscas, mídia/cast e estabilidade 24/7; mantenha experimentos (Nano-GPT MoE, PPL Lab) leves em CPU ociosa (`nice -n 15`, 0% em uso ativo).
