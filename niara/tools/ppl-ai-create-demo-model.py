#!/usr/bin/env python3
"""
Gerador de modelo .pplmodel v1 (Q8_0) para validação e benchmark do motor PPL-AI.
Cria um Transformer real compatível com Llama/Qwen2/SmolLM2 (RMSNorm, RoPE, GQA, SwiGLU, Q8_0)
com vocabulário em português para testar toda a pipeline de inferência nativa em PPL.
"""
import os
import sys
import struct
import math
import random

MAGIC = 0x4D4C5050  # "PPLM"
VERSION = 1
QUANT_F32 = 0
QUANT_Q8_0 = 1
Q8_BLOCK = 32


def quantize_q8_0(values):
    """Quantiza lista de floats em blocos Q8_0 (4B float scale + 32B int8)."""
    assert len(values) % Q8_BLOCK == 0, f"Tamanho {len(values)} não é múltiplo de {Q8_BLOCK}"
    out = bytearray()
    for i in range(0, len(values), Q8_BLOCK):
        blk = values[i:i + Q8_BLOCK]
        amax = max(abs(x) for x in blk)
        scale = amax / 127.0 if amax > 1e-12 else 1.0
        inv = 1.0 / scale
        out.extend(struct.pack('<f', scale))
        qs = [max(-127, min(127, int(round(x * inv)))) for x in blk]
        out.extend(struct.pack('<32b', *qs))
    return bytes(out)


def rand_matrix(rows, cols, std=0.04, rng=None):
    rng = rng or random.Random(42)
    return [rng.gauss(0.0, std) for _ in range(rows * cols)]


def build_demo_model(out_path, dim=128, hidden_dim=256, n_layers=2, n_heads=4, n_kv_heads=2, seq_len=256):
    rng = random.Random(2026)

    # Vocabulário em português + ASCII imprimível
    tokens = [
        b"<bos>", b"<eos>", b" ", b"\n",
        b"Papaleguas", b"Motor", b"PPL", b"IA", b"generativa", b"nativa",
        b"rapido", b"leve", b"privado", b"gratis", b"sem", b"anuncios",
        b"musica", b"playlist", b"video", b"YouTube", b"BaixaTube",
        b"filme", b"busca", b"Android", b"APK", b"Usuario:", b"Contexto:",
        b"Ola!", b"Tudo", b"bem?", b"posso", b"ajudar", b"voce", b"com",
        b"hoje.", b"em", b"tempo", b"real", b"C11", b"AVX2",
    ]
    # Adiciona bytes ASCII imprimíveis como fallback universal
    seen = set(tokens)
    for b in range(32, 127):
        ch = bytes([b])
        if ch not in seen:
            tokens.append(ch)
            seen.add(ch)
    vocab_size = len(tokens)
    bos_id = 0
    eos_id = 1

    # Serializa seção de vocabulário
    vocab_blob = bytearray()
    for idx, tok in enumerate(tokens):
        score = float(len(tok)) * 10.0 - idx * 0.01
        vocab_blob.extend(struct.pack('<fH', score, len(tok)))
        vocab_blob.extend(tok)

    header_size = 128
    vocab_offset = header_size
    raw_weights_offset = vocab_offset + len(vocab_blob)
    # Alinha pesos em 64 bytes (AVX2 friendly)
    weights_offset = (raw_weights_offset + 63) & ~63
    pad_len = weights_offset - raw_weights_offset

    # Monta cabeçalho de 128 bytes
    name_bytes = b"papaleguas-micro-q8\x00".ljust(32, b"\x00")[:32]
    header = struct.pack(
        '<IIIIIIIIIIIIffIIQQ32s16s',
        MAGIC,
        VERSION,
        QUANT_Q8_0,
        dim,
        hidden_dim,
        n_layers,
        n_heads,
        n_kv_heads,
        vocab_size,
        seq_len,
        bos_id,
        eos_id,
        10000.0,  # rope_theta
        1e-5,     # rms_eps
        1,        # shared_classifier
        0,        # flags (sem QKV bias)
        vocab_offset,
        weights_offset,
        name_bytes,
        b'\x00' * 16,
    )
    assert len(header) == 128, f"Header tem {len(header)} bytes, esperado 128"

    head_size = dim // n_heads
    kv_dim = head_size * n_kv_heads

    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    with open(out_path, 'wb') as f:
        f.write(header)
        f.write(vocab_blob)
        if pad_len > 0:
            f.write(b'\x00' * pad_len)

        # Token embeddings (Q8_0)
        f.write(quantize_q8_0(rand_matrix(vocab_size, dim, 0.05, rng)))

        # Camadas Transformer
        ones_dim = struct.pack(f'<{dim}f', *([1.0] * dim))
        for _ in range(n_layers):
            f.write(ones_dim)  # rms_att
            f.write(quantize_q8_0(rand_matrix(dim, dim, 0.03, rng)))       # wq
            f.write(quantize_q8_0(rand_matrix(kv_dim, dim, 0.03, rng)))    # wk
            f.write(quantize_q8_0(rand_matrix(kv_dim, dim, 0.03, rng)))    # wv
            f.write(quantize_q8_0(rand_matrix(dim, dim, 0.03, rng)))       # wo
            f.write(ones_dim)  # rms_ffn
            f.write(quantize_q8_0(rand_matrix(hidden_dim, dim, 0.03, rng)))  # w1
            f.write(quantize_q8_0(rand_matrix(dim, hidden_dim, 0.03, rng)))  # w2
            f.write(quantize_q8_0(rand_matrix(hidden_dim, dim, 0.03, rng)))  # w3

        # rms_final
        f.write(ones_dim)

    size_kb = os.path.getsize(out_path) / 1024.0
    print(f"OK: modelo .pplmodel gerado em {out_path} ({size_kb:.1f} KB, dim={dim}, layers={n_layers}, vocab={vocab_size}, Q8_0)")


if __name__ == '__main__':
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
        os.path.dirname(__file__), '..', 'papaleguas', 'data', 'models', 'papaleguas-demo.pplmodel'
    )
    build_demo_model(out)
