# Motor Nativo PPL-AI — Documentação Técnica (`niara/ppl/`)

Esta pasta contém todo o código nativo da inteligência artificial Papaléguas (**Niara**) escrito na linguagem **PPL (Papaléguas Programming Language)** e seu motor de inferência Transformer em **C11 + AVX2** sem dependências externas (não usa PyTorch, ONNX, Ollama nem `llama.cpp`).

---

## 1. Arquivos em `niara/ppl/`

| Arquivo | Função |
|---|---|
| `papaleguas_ai.ppl` | Módulo PPL compilado para addon nativo (`papaleguas_ai.ppl.node`). Expõe inferência, streaming token a token, perfis de CPU, memória semântica `.pplmem` e roteador de intenções. |
| `papaleguas_ai_server.ppl` | Servidor HTTP **100% standalone em PPL** (compilável para binário ELF nativo `.pplbin`, rodando sem Node.js e sem Python). Endpoints: `/health`, `/info`, `/recall?q=...`, `/chat?q=...`. |
| `ppl-ai-engine.h` | Motor Transformer C11 (~3.350 linhas) embutido pelo compilador PPL (`papaleguas-lang/codegen-c.js`). Implementa `mmap()`, quantização `F32`/`Q8_0`/`Q4_0`, kernels AVX2, KV-Cache, SpecDec e `.pplmem`. |
| `ppl-model-tool.c` | Utilitário CLI em C11 puro para inspecionar cabeçalhos `.pplmodel` e quantizar `Q8_0 → Q4_0` sem Python (`node bin/ppl ai inspect\|quantize-q4`). |

---

## 2. Como o Código PPL é Compilado

O compilador PPL fica em `papaleguas-lang/compiler.js` e segue o pipeline:

```text
papaleguas_ai.ppl
   │  1. Lexer + Parser + Verifier (@policy: max_loops, allow_fs, no_network, zero_traces)
   ▼
AST Verificada & Otimizada (optimizer.js)
   │  2. Codegen C11 (codegen-c.js) + #include "ppl-ai-engine.h"
   ▼
gcc -O3 -march=native -mavx2 -mfma -pthread
   │  3. Linkagem N-API (Node.js) ou binário standalone (.pplbin)
   ▼
papaleguas-lang/build/papaleguas_ai.ppl.node
```

### Recompilar o módulo nativo após editar `.ppl` ou `ppl-ai-engine.h`

> **Importante:** O cache do compilador verifica o hash do arquivo `.ppl`, mas **não** monitora alterações internas em `ppl-ai-engine.h`. Sempre passe `{ force: true }` quando editar `ppl-ai-engine.h`!

```bash
node -e '
const path = require("path");
const compiler = require("./papaleguas-lang/compiler");
const out = compiler.compileFile(
  path.resolve("papaleguas-lang/modules/papaleguas_ai.ppl"),
  { force: true }
);
console.log("Compilado:", out);
'
```

*(Como `papaleguas-lang/modules/papaleguas_ai.ppl` e `papaleguas-lang/ppl-ai-engine.h` são symlinks para `niara/ppl/`, editar qualquer arquivo em `niara/ppl/` já reflete automaticamente na compilação.)*

---

## 3. API Exportada por `papaleguas_ai.ppl`

### Carregamento e Controle do Modelo
| Função PPL | Assinatura | Descrição |
|---|---|---|
| `load_model` | `(model_path: str) -> bool` | Mapeia o `.pplmodel` via `mmap()` (zero cópia em RAM) e prepara tabelas RoPE + `active_vocab`. |
| `unload_model` | `() -> void` | Descarrega o modelo e libera memória/KV-Cache. |
| `is_ready` | `() -> bool` | Retorna `true` se o modelo estiver carregado e pronto. |
| `get_model_info` | `() -> str` | JSON com arquitetura, quantização, `active_vocab`, último `tok/s`, perfil e contagem `.pplmem`. |
| `last_speed_tps` | `() -> f64` | Velocidade da última geração em tokens/segundo. |
| `set_profile` | `(mode: str) -> str` | Ajusta threads e estratégia (`eco`, `balanced`, `turbo`, `hybrid`). |
| `set_threads` | `(n: u64) -> bool` | Define manualmente o número de threads `pthread` (1..8). |
| `set_quantum_prune` | `(enabled: bool) -> bool` | Ativa/desativa o subespaço ativo PT-BR (`PPL-QuantumLM`). |
| `count_tokens` | `(text: str) -> u64` | Conta tokens usando o tokenizador BPE embutido no `.pplmodel`. |

### Geração de Texto e Streaming
| Função PPL | Assinatura | Descrição |
|---|---|---|
| `generate_raw` | `(prompt: str, max_tokens: u64, temperature: f64, top_p: f64) -> str` | Geração síncrona completa a partir de um prompt ChatML. |
| `build_rag_prompt` | `(user_msg: str, rag_context: str) -> str` | Monta prompt ChatML padrão da Papaléguas IA com contexto RAG. |
| `chat_with_rag` | `(user_msg: str, rag_context: str, max_tokens: u64, temperature: f64) -> str` | Atalho de chat + RAG em uma chamada. |
| `stream_start` | `(prompt: str, max_tokens: u64, temperature: f64, top_p: f64) -> bool` | Inicia geração em *streaming* (prefill em lote + KV-Cache). |
| `stream_next` | `() -> str` | Retorna o próximo pedaço UTF-8 gerado (vazio `""` indica fim/`EOS`). |

### Memória Semântica Nativa (`.pplmem`)
| Função PPL | Assinatura | Descrição |
|---|---|---|
| `mem_load` | `(mem_path: str) -> u64` | Carrega banco binário `.pplmem` do disco e retorna total de registros. |
| `mem_save` | `(mem_path: str) -> bool` | Salva atomicamente todas as entradas e vetores no `.pplmem`. |
| `mem_add` | `(topic: str, text: str) -> bool` | Indexa um novo fato com vetor de embedding + termos léxicos. |
| `mem_recall` | `(query: str, top_k: u64) -> str` | Busca híbrida (similaridade de cosseno + léxico) em **< 1 ms**. |
| `mem_count` | `() -> u64` | Quantidade atual de entradas na memória `.pplmem`. |

### Roteamento Nativo em PPL (Zero Latência)
- `classify_route(message)` → retorna código numérico de rota (`0=chat_livre`, `1=musica_dj`, `2=baixatube`, `3=filmes`, `4=baixar_app`, `5=robos_site`, `6=busca_web`).
- `detect_music_genre(message)`, `is_bot_intel_query(message)`, `needs_web_search(message)`, `activation_silu(x)`.

---

## 4. Formato Binário `.pplmodel` (v1)

O arquivo `.pplmodel` tem um cabeçalho empacotado (`PplAiHeader`) de **128 bytes** seguido pelo vocabulário BPE e pelos pesos alinhados para `mmap()`:

```c
typedef struct __attribute__((packed)) {
  uint32_t magic;             // 0x4D4C5050 ("PPLM" little-endian)
  uint32_t version;           // 1
  uint32_t quant_type;        // 0 = F32, 1 = Q8_0 (32 vals/bloco), 2 = Q4_0 (32 vals/20 bytes)
  uint32_t dim;               // Dimensão oculta (ex: 1536 no 1.5B)
  uint32_t hidden_dim;        // Dimensão FFN SwiGLU (ex: 8960)
  uint32_t n_layers;          // Camadas Transformer (ex: 28)
  uint32_t n_heads;           // Cabeças de atenção Q (ex: 12)
  uint32_t n_kv_heads;        // Cabeças KV (GQA, ex: 2)
  uint32_t vocab_size;        // Tamanho do vocabulário (ex: 151936)
  uint32_t seq_len;           // Janela de contexto (ex: 1024)
  uint32_t bos_id, eos_id;    // Tokens especiais
  float    rope_theta;        // Base RoPE (ex: 1000000.0 no Qwen2.5)
  float    rms_eps;           // Epsilon do RMSNorm (ex: 1e-6)
  uint32_t shared_classifier; // 1 = tie word embeddings (wcls = token_embedding)
  uint32_t flags;             // bit0=QKV_BIAS, bit1=ROPE_NEOX, bit2=NO_BOS
  uint64_t vocab_offset;      // Offset do vocabulário no arquivo
  uint64_t weights_offset;    // Offset inicial dos tensores
  char     name[32];          // Nome do modelo (ex: "papaleguas-ppl-1.5b")
  uint8_t  reserved[16];
} PplAiHeader;
```

### Layout de cada bloco `Q4_0` (`PplQ4Block` — 20 bytes para 32 pesos)
- `float scale` (4 bytes)
- `uint8_t qs[16]` (16 bytes): cada byte armazena 2 pesos de 4 bits (`lo = (b & 0x0F) - 8`, `hi = (b >> 4) - 8`), restaurados como `peso = scale * q`.

---

## 5. Otimizações de Performance em `ppl-ai-engine.h`

O motor foi ajustado especificamente para rodar rápido em CPUs x86-64 com **AVX2 + FMA** e pouca largura de banda de RAM (como Intel Core i5-5200U DDR3L):

1. **Kernels AVX2 Q4_0 em Lote (`PPL_AI_MAX_BATCH = 8`)**:
   - **Prefill (`B = 8`)**: kernel `1 linha × 8 tokens` *zero-spill* usando acumulador vetorial único `__m256 vsa`, evitando *register spilling* nos 16 registradores YMM do x86-64 e cortando a leitura de pesos na RAM em até 8× durante o prefill.
   - **Decode / SpecDec (`B = 4` e `B = 2`)**: kernel `2 linhas × 4 tokens` em INT8/AVX2 (`_mm256_maddubs_epi16` + `_mm256_madd_epi16`).
2. **Subespaço Ativo PT-BR (`PPL_AI_QUANT_Q4_ACTIVE`)**:
   - Na camada final de *logits* (`lm_head`), o motor calcula apenas o subconjunto de **45.769 tokens úteis** (ASCII, Latin-1/PT-BR acentuado, pontuação e tokens especiais) em vez de todos os 151.936 tokens originais (pulando ~106 mil tokens CJK/cirílico/árabe). Isso preserva 100% da qualidade em português e acelera fortemente cada token gerado.
3. **KV-Cache Prefix Reuse**:
   - Quando o novo prompt compartilha o mesmo prefixo de tokens do turno anterior (ex.: `system prompt` fixo), o motor reaproveita o KV-Cache já calculado e processa apenas o sufixo novo.
4. **PPL-SpecDec (Decodificação Especulativa)**:
   - Usa uma tabela N-gram (`PPL_NGRAM_TABLE_SIZE = 4096`) alimentada pelo próprio prompt/contexto para especular múltiplos tokens de uma vez e validá-los em um único *forward pass* em lote (`B <= 4`), acelerando citações e respostas baseadas em contexto sem alterar a distribuição matemática da saída.
5. **Tabelas RoPE Pré-computadas + SwiGLU AVX2 + Thread Pool Persistente**:
   - Elimina chamadas a `sinf`/`cosf` durante o *forward* e evita criação/destruição de threads a cada camada.

---

## 6. Especificação de Referência (Modelo Atual)

- **Modelo ativo:** `niara/models/papaleguas.pplmodel` (`papaleguas-ppl-1.5b`, Q4_0, `1061,5 MB`)
- **Arquitetura:** 28 camadas, `dim=1536`, `hidden_dim=8960`, `heads=12`, `kv_heads=2`, `seq_len=1024`, `vocab=151936`, `active_vocab=45769`
- **Desempenho medido (Intel Core i5-5200U, 2 cores / 4 threads, DDR3L):** ~**4,66 tok/s** em *decode* contínuo com streaming SSE.
