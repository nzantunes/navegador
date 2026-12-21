# Niara — IA Local Papaléguas (PPL-AI)

Esta pasta (`niara/`) centraliza **todos os arquivos da inteligência artificial Papaléguas (Niara)**: motor nativo na linguagem **PPL**, orquestração de chat/busca/aprendizado, ferramentas de conversão e quantização, dataset de treino, modelos `.pplmodel` e memórias persistentes.

> **Compatibilidade garantida:** Os caminhos legados (`main/`, `papaleguas-lang/`, `tools/`) apontam via *symlinks* relativos para os arquivos reais dentro de `niara/`. O servidor Papaléguas, os testes e o compilador PPL continuam funcionando sem duplicar arquivos no disco.
>
> **Exportar uma cópia independente da pasta `niara/` (incluindo modelos e memórias reais):**
> ```bash
> cp -rL niara/ /caminho/destino/niara-standalone/
> ```

---

## 1. Estrutura da Pasta `niara/`

```text
niara/
├── README.md                          # Este guia principal (arquitetura + treino)
├── core/                              # Cérebro de orquestração (Node.js)
│   ├── ppl-ai-worker.js               # Worker isolado que carrega o módulo PPL nativo e o .pplmodel
│   ├── site-agent.js                  # Agente de chat + busca (/api/site-agent, /api/search-answer/stream)
│   ├── niara-learner.js               # Auto-aprendizado contínuo (web, RSS, memória .pplz e .pplmem)
│   ├── ppl-reasoning.js               # Memória de raciocínio PT-BR, filtro anti-ruído e verificador de citações
│   └── ai-client.js                   # Cliente opcional para APIs externas (fallback quando configurado)
├── ppl/                               # Código-fonte nativo da IA na linguagem PPL + Engine C11/AVX2
│   ├── README-PPL.md                  # Documentação técnica completa do motor PPL-AI e compilação
│   ├── papaleguas_ai.ppl              # Módulo PPL principal (inferência, streaming, memória .pplmem, roteamento)
│   ├── papaleguas_ai_server.ppl       # Servidor HTTP standalone 100% nativo em PPL (.pplbin)
│   ├── ppl-ai-engine.h                # Motor Transformer nativo (Q4_0/Q8_0/F32, AVX2, SpecDec, KV-Cache, .pplmem)
│   └── ppl-model-tool.c               # Ferramenta C11 para inspecionar e quantizar .pplmodel sem Python
├── tools/                             # Ferramentas de conversão, quantização e exportação de dataset
│   ├── export-training-dataset.js     # Exporta memórias da Niara -> ChatML JSONL PT-BR para LoRA/QLoRA
│   ├── convert-gguf-to-pplmodel.py    # Converte modelos GGUF (Qwen2/2.5, Llama, SmolLM2) -> .pplmodel Q8_0
│   ├── quantize-pplmodel-q4.py        # Quantiza .pplmodel Q8_0 -> Q4_0 (~45% menor e mais rápido em AVX2)
│   └── ppl-ai-create-demo-model.py    # Gera um mini-modelo .pplmodel de teste para CI/validação rápida
├── models -> ../papaleguas/data/models
│   ├── papaleguas.pplmodel            # Modelo ativo (papaleguas-ppl-1.5b Q4_0, ~1,06 GB)
│   └── papaleguas-demo.pplmodel       # Mini-modelo para testes automatizados (~347 KB)
├── memory/                            # Links diretos para as memórias persistentes em disco
│   ├── papaleguas_memory.pplmem       # Memória semântica vetorial nativa em PPL (23.000+ entradas, busca < 1ms)
│   ├── niara_memory.pplz              # Base compactada de conhecimento aprendido (tópicos, resumos, fontes)
│   ├── ppl_reasoning_memory.json      # Regras de raciocínio, correções ensinadas pelo usuário e amostras LoRA
│   ├── agent_feedbacks.json           # Histórico de interações do chat
│   └── papaleguas_qa_cache.json       # Cache de respostas rápidas
└── datasets/
    └── niara_train.jsonl              # Dataset PT-BR pronto em formato ChatML JSONL (gerado pelo exportador)
```

---

## 2. Como a Niara Funciona (Fluxo Completo)

1. **Entrada do usuário** (`/chat` ou `/search` via SSE streaming em `/api/search-answer/stream`):
   - `site-agent.js` consulta `ppl-reasoning.js` para identificar o tipo de raciocínio (comparação, explicação, passo a passo, dados numéricos, notícias) e verificar se existe alguma **correção ensinada pelo usuário**.
2. **Recuperação de memória (RAG + `.pplmem`)**:
   - `niara-learner.js` busca simultaneamente na memória vetorial nativa **`.pplmem`** (C11/PPL) e no índice compactado **`.pplz`**.
   - `ppl-reasoning.js` filtra trechos ruidosos ou em idioma estrangeiro (ES/EN) antes de montar o contexto.
3. **Inferência nativa em PPL (`ppl-ai-worker.js` → `papaleguas_ai.ppl` → `ppl-ai-engine.h`)**:
   - O *prompt* usa prefixo fixo de sistema para aproveitar o **KV-Cache Prefix Reuse** (evita reprocessar o `system prompt` a cada pergunta).
   - O motor executa *prefill* em lote (`B=8` AVX2 zero-spill) e *decode* com **Q4_0 AVX2**, **Subespaço Ativo PT-BR (`45.769` de `151.936` tokens)** e **PPL-SpecDec** (decodificação especulativa), alcançando ~**4,66 tok/s** em CPU Intel Core i5-5200U.
4. **Verificação pós-geração e aprendizado contínuo**:
   - `verifyAndPolishAnswer()` corrige citações inválidas (`[1]`, `[2]`), grava estatísticas e salva boas respostas em `curatedForLora` (`ppl_reasoning_memory.json`) para futuros ciclos de treino.

---

## 3. Como Acompanhar e Ensinar a Niara no Dia a Dia

### Verificar status e aprendizado em tempo real
```bash
# Status do modelo local, velocidade (tok/s) e memória .pplmem
curl -s http://localhost:8080/api/site-agent | jq

# Conhecimento acumulado (niara_memory.pplz + .pplmem)
curl -s http://localhost:8080/api/niara/knowledge | jq

# Memória de raciocínio, filtros PT-BR e amostras curadas para LoRA
curl -s http://localhost:8080/api/niara/reasoning | jq
```

### Ensinar ou corrigir a Niara direto pelo chat
Basta enviar mensagens começando com:
- `aprenda que ...`
- `lembre que ...`
- `corrigindo: ...`
- `na verdade a resposta certa é ...`

Cada ensinamento é gravado imediatamente em `niara/memory/ppl_reasoning_memory.json` (com prioridade máxima no raciocínio) e em `niara/memory/niara_memory.pplz` + `.pplmem`, sobrevivendo a reinicializações do notebook/servidor.

---

## 4. Passo a Passo para Treinar (Fine-Tuning LoRA) e Atualizar o `.pplmodel`

Quando quiser evoluir os **pesos neurais** do modelo `1.5B` com tudo o que a Niara aprendeu em português:

### Passo 1 — Exportar o dataset limpo em PT-BR (`ChatML JSONL`)
```bash
node niara/tools/export-training-dataset.js
```
Opções úteis:
```bash
node niara/tools/export-training-dataset.js \
  --out niara/datasets/niara_train.jsonl \
  --max 3000 \
  --max-per-topic 5 \
  --min-len 40
```
Isso gera `niara/datasets/niara_train.jsonl` já filtrado (sem espanhol, sem inglês, sem páginas de bloqueio Cloudflare, balanceado por tópico e priorizando suas correções manuais).

### Passo 2 — Treinar o adaptador LoRA/QLoRA (em GPU / Google Colab)
- **Modelo base compatível com `ppl-ai-engine.h`:** família **Qwen2 / Qwen2.5 (1.5B ou 3B Instruct)**, **Llama 3** ou **SmolLM2**.
- **Ferramenta recomendada:** [Unsloth](https://github.com/unslothai/unsloth) ou HuggingFace `TRL` (`SFTTrainer`) lendo `niara/datasets/niara_train.jsonl` (campo `messages` no formato ChatML).
- **Hiperparâmetros sugeridos para 1.5B:** `lora_r=16`, `lora_alpha=32`, `learning_rate=2e-4`, `epochs=2–3`, `max_seq_length=1024` (mesmo `seq_len` do motor PPL).
- Ao final do treino, faça o **merge do LoRA no modelo base** e exporte em **GGUF (`F16` ou `Q8_0`)** (ex.: `model.save_pretrained_gguf(..., quantization_method="q8_0")` no Unsloth ou `convert_hf_to_gguf.py` do `llama.cpp`).

### Passo 3 — Converter o GGUF treinado para `.pplmodel` Q4_0
```bash
# 1. Converte GGUF -> .pplmodel Q8_0
python3 niara/tools/convert-gguf-to-pplmodel.py \
  niara_treinada_q8.gguf \
  niara/models/papaleguas_novo_q8.pplmodel

# 2. Quantiza Q8_0 -> Q4_0 (ideal para CPU AVX2 com pouca RAM)
python3 niara/tools/quantize-pplmodel-q4.py \
  niara/models/papaleguas_novo_q8.pplmodel \
  niara/models/papaleguas_novo_q4.pplmodel
```
*(Alternativa sem Python usando a ferramenta C nativa em `niara/ppl/ppl-model-tool.c`: `node bin/ppl ai quantize-q4 entrada_q8.pplmodel saida_q4.pplmodel` e `node bin/ppl ai inspect saida_q4.pplmodel`.)*

### Passo 4 — Ativar o novo modelo na Niara
```bash
# Faça backup do modelo anterior e substitua
mv niara/models/papaleguas.pplmodel niara/models/papaleguas.pplmodel.bak
mv niara/models/papaleguas_novo_q4.pplmodel niara/models/papaleguas.pplmodel
```
Depois reinicie o servidor (o watchdog `bin/papaleguas-watchdog.js` sobe automaticamente) e confira `GET /api/site-agent`.

---

## 5. Código PPL e Arquitetura Interna do Motor

Para detalhes completos da linguagem **PPL**, formato binário `.pplmodel`, otimizações AVX2 (`B=8` / `B=4`), memória `.pplmem` e como recompilar o módulo nativo `papaleguas_ai.ppl.node`, consulte:

- **[niara/ppl/README-PPL.md](./ppl/README-PPL.md)**
