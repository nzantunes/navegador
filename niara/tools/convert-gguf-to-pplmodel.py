#!/usr/bin/env python3
"""
Conversor GGUF -> .pplmodel v1 (Q8_0) para o Motor PPL-AI.
Suporta modelos Llama / SmolLM2 / Qwen2 / Qwen2.5 em formato GGUF (F32, F16 ou Q8_0).

Uso:
  python3 tools/convert-gguf-to-pplmodel.py modelo.gguf papaleguas/data/models/papaleguas.pplmodel
"""
import os
import sys
import struct

try:
    import numpy as np
except ImportError:
    print("ERRO: numpy não instalado. Instale com: pip install numpy", file=sys.stderr)
    sys.exit(1)

GGUF_MAGIC = b'GGUF'
PPL_MAGIC = 0x4D4C5050
PPL_VERSION = 1
QUANT_Q8_0 = 1
Q8_BLOCK = 32
FLAG_QKV_BIAS = 1
FLAG_ROPE_NEOX = 2
FLAG_NO_BOS = 4


def build_gpt2_unicode_to_byte():
    """Tabela inversa do byte-level BPE (GPT-2 / Qwen2) -> bytes UTF-8 reais."""
    bs = (
        list(range(ord('!'), ord('~') + 1))
        + list(range(ord('¡'), ord('¬') + 1))
        + list(range(ord('®'), ord('ÿ') + 1))
    )
    cs = bs[:]
    n = 0
    for b in range(256):
        if b not in bs:
            bs.append(b)
            cs.append(256 + n)
            n += 1
    return {chr(c): b for b, c in zip(bs, cs)}


GPT2_U2B = build_gpt2_unicode_to_byte()


def decode_gguf_token(tok, is_gpt2_bpe):
    if tok.startswith('<|') and tok.endswith('|>'):
        return tok.encode('utf-8')
    if is_gpt2_bpe:
        out = bytearray()
        ok = True
        for ch in tok:
            if ch in GPT2_U2B:
                out.append(GPT2_U2B[ch])
            else:
                ok = False
                break
        if ok:
            return bytes(out)
    return tok.replace('▁', ' ').replace('Ġ', ' ').replace('Ċ', '\n').encode('utf-8')

# Tipos GGUF metadata
GGUF_TYPE_UINT8 = 0
GGUF_TYPE_INT8 = 1
GGUF_TYPE_UINT16 = 2
GGUF_TYPE_INT16 = 3
GGUF_TYPE_UINT32 = 4
GGUF_TYPE_INT32 = 5
GGUF_TYPE_FLOAT32 = 6
GGUF_TYPE_BOOL = 7
GGUF_TYPE_STRING = 8
GGUF_TYPE_ARRAY = 9
GGUF_TYPE_UINT64 = 10
GGUF_TYPE_INT64 = 11
GGUF_TYPE_FLOAT64 = 12

# Tipos de tensor GGML
GGML_TYPE_F32 = 0
GGML_TYPE_F16 = 1
GGML_TYPE_Q8_0 = 8


def read_u32(f): return struct.unpack('<I', f.read(4))[0]
def read_i32(f): return struct.unpack('<i', f.read(4))[0]
def read_u64(f): return struct.unpack('<Q', f.read(8))[0]
def read_i64(f): return struct.unpack('<q', f.read(8))[0]
def read_f32(f): return struct.unpack('<f', f.read(4))[0]
def read_f64(f): return struct.unpack('<d', f.read(8))[0]
def read_str(f):
    n = read_u64(f)
    return f.read(n).decode('utf-8', errors='replace')


def read_gguf_val(f, vtype):
    if vtype == GGUF_TYPE_UINT8: return struct.unpack('<B', f.read(1))[0]
    if vtype == GGUF_TYPE_INT8: return struct.unpack('<b', f.read(1))[0]
    if vtype == GGUF_TYPE_UINT16: return struct.unpack('<H', f.read(2))[0]
    if vtype == GGUF_TYPE_INT16: return struct.unpack('<h', f.read(2))[0]
    if vtype == GGUF_TYPE_UINT32: return read_u32(f)
    if vtype == GGUF_TYPE_INT32: return read_i32(f)
    if vtype == GGUF_TYPE_FLOAT32: return read_f32(f)
    if vtype == GGUF_TYPE_BOOL: return struct.unpack('<B', f.read(1))[0] != 0
    if vtype == GGUF_TYPE_STRING: return read_str(f)
    if vtype == GGUF_TYPE_UINT64: return read_u64(f)
    if vtype == GGUF_TYPE_INT64: return read_i64(f)
    if vtype == GGUF_TYPE_FLOAT64: return read_f64(f)
    if vtype == GGUF_TYPE_ARRAY:
        elem_type = read_u32(f)
        count = read_u64(f)
        return [read_gguf_val(f, elem_type) for _ in range(count)]
    raise ValueError(f"Tipo GGUF desconhecido: {vtype}")


def quantize_np_q8_0(arr_f32):
    flat = np.ascontiguousarray(arr_f32, dtype=np.float32).reshape(-1)
    assert flat.size % Q8_BLOCK == 0, f"Tensor size {flat.size} não múltiplo de {Q8_BLOCK}"
    blocks = flat.reshape(-1, Q8_BLOCK)
    amax = np.max(np.abs(blocks), axis=1)
    scales = np.where(amax > 1e-12, amax / 127.0, 1.0).astype(np.float32)
    qs = np.clip(np.rint(blocks / scales[:, None]), -127, 127).astype(np.int8)
    dt = np.dtype([('scale', '<f4'), ('qs', '<i1', (Q8_BLOCK,))])
    out = np.empty(blocks.shape[0], dtype=dt)
    out['scale'] = scales
    out['qs'] = qs
    return out.tobytes()


def load_tensor_f32(f, data_offset, info):
    t_type = info['type']
    n_elems = 1
    for d in info['dims']:
        n_elems *= d
    f.seek(data_offset + info['offset'])
    if t_type == GGML_TYPE_F32:
        return np.frombuffer(f.read(n_elems * 4), dtype='<f4').copy()
    if t_type == GGML_TYPE_F16:
        return np.frombuffer(f.read(n_elems * 2), dtype='<f2').astype(np.float32)
    if t_type == GGML_TYPE_Q8_0:
        n_blocks = n_elems // 32
        raw = f.read(n_blocks * 34)  # GGML Q8_0: 2B fp16 scale + 32B int8
        dt = np.dtype([('d', '<f2'), ('qs', '<i1', (32,))])
        arr = np.frombuffer(raw, dtype=dt)
        return (arr['qs'].astype(np.float32) * arr['d'].astype(np.float32)[:, None]).reshape(-1)
    raise ValueError(f"Tipo de tensor GGML não suportado ainda: {t_type} (use GGUF F32, F16 ou Q8_0)")


def convert(gguf_path, out_path):
    with open(gguf_path, 'rb') as f:
        if f.read(4) != GGUF_MAGIC:
            raise ValueError("Arquivo não é GGUF válido")
        version = read_u32(f)
        n_tensors = read_u64(f)
        n_kv = read_u64(f)
        meta = {}
        for _ in range(n_kv):
            k = read_str(f)
            vt = read_u32(f)
            meta[k] = read_gguf_val(f, vt)

        tensors = {}
        for _ in range(n_tensors):
            name = read_str(f)
            n_dims = read_u32(f)
            dims = [read_u64(f) for _ in range(n_dims)]
            t_type = read_u32(f)
            offset = read_u64(f)
            tensors[name] = {'dims': dims, 'type': t_type, 'offset': offset}

        alignment = int(meta.get('general.alignment', 32))
        pos = f.tell()
        data_offset = ((pos + alignment - 1) // alignment) * alignment

        arch = str(meta.get('general.architecture', 'llama'))
        dim = int(meta[f'{arch}.embedding_length'])
        hidden_dim = int(meta[f'{arch}.feed_forward_length'])
        n_layers = int(meta[f'{arch}.block_count'])
        n_heads = int(meta[f'{arch}.attention.head_count'])
        n_kv_heads = int(meta.get(f'{arch}.attention.head_count_kv', n_heads))
        seq_len = min(int(meta.get(f'{arch}.context_length', 2048)), 2048)
        rope_theta = float(meta.get(f'{arch}.rope.freq_base', 10000.0))
        rms_eps = float(meta.get(f'{arch}.attention.layer_norm_rms_epsilon', 1e-5))
        bos_id = int(meta.get('tokenizer.ggml.bos_token_id', 1))
        eos_id = int(meta.get('tokenizer.ggml.eos_token_id', 2))

        tokens = meta.get('tokenizer.ggml.tokens', [])
        scores = meta.get('tokenizer.ggml.scores', [0.0] * len(tokens))
        vocab_size = len(tokens)
        emb_q8_bytes = quantize_np_q8_0(load_tensor_f32(f, data_offset, tensors['token_embd.weight']))
        cls_q8_bytes = None
        if 'output.weight' in tensors:
            cand_cls = quantize_np_q8_0(load_tensor_f32(f, data_offset, tensors['output.weight']))
            if cand_cls == emb_q8_bytes:
                shared_cls = 1
                print("  Auto-dedup: output.weight idêntico a token_embd.weight (shared_cls=1, economia de 100% da matriz wcls!)")
            else:
                shared_cls = 0
                cls_q8_bytes = cand_cls
        else:
            shared_cls = 1
        has_bias = 1 if 'blk.0.attn_q.bias' in tensors else 0
        is_qwen = arch.lower().startswith('qwen')
        tok_model = str(meta.get('tokenizer.ggml.model', '')).lower()
        is_gpt2_bpe = (tok_model == 'gpt2') or is_qwen

        flags = 0
        if has_bias:
            flags |= FLAG_QKV_BIAS
        if is_qwen:
            flags |= FLAG_ROPE_NEOX | FLAG_NO_BOS

        vocab_blob = bytearray()
        for i, tok in enumerate(tokens):
            b = decode_gguf_token(tok, is_gpt2_bpe)
            sc = float(scores[i]) if i < len(scores) else 0.0
            vocab_blob.extend(struct.pack('<fH', sc, len(b)))
            vocab_blob.extend(b)

        vocab_offset = 128
        raw_woff = vocab_offset + len(vocab_blob)
        weights_offset = (raw_woff + 63) & ~63
        pad_len = weights_offset - raw_woff

        model_name = str(meta.get('general.name', os.path.basename(gguf_path)))[:31].encode('utf-8')
        header = struct.pack(
            '<IIIIIIIIIIIIffIIQQ32s16s',
            PPL_MAGIC, PPL_VERSION, QUANT_Q8_0,
            dim, hidden_dim, n_layers, n_heads, n_kv_heads,
            vocab_size, seq_len, bos_id, eos_id,
            rope_theta, rms_eps, shared_cls,
            flags,
            vocab_offset, weights_offset,
            model_name.ljust(32, b'\x00'), b'\x00' * 16
        )

        os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
        with open(out_path, 'wb') as out:
            out.write(header)
            out.write(vocab_blob)
            if pad_len:
                out.write(b'\x00' * pad_len)

            print(f"Convertendo {arch} ({dim}d, {n_layers}L, vocab={vocab_size}, seq_len={seq_len}, shared_cls={bool(shared_cls)}, qkv_bias={bool(has_bias)})...")
            out.write(emb_q8_bytes)

            for l in range(n_layers):
                p = f'blk.{l}'
                out.write(load_tensor_f32(f, data_offset, tensors[f'{p}.attn_norm.weight']).tobytes())
                out.write(quantize_np_q8_0(load_tensor_f32(f, data_offset, tensors[f'{p}.attn_q.weight'])))
                out.write(quantize_np_q8_0(load_tensor_f32(f, data_offset, tensors[f'{p}.attn_k.weight'])))
                out.write(quantize_np_q8_0(load_tensor_f32(f, data_offset, tensors[f'{p}.attn_v.weight'])))
                out.write(quantize_np_q8_0(load_tensor_f32(f, data_offset, tensors[f'{p}.attn_output.weight'])))
                if has_bias:
                    out.write(load_tensor_f32(f, data_offset, tensors[f'{p}.attn_q.bias']).tobytes())
                    out.write(load_tensor_f32(f, data_offset, tensors[f'{p}.attn_k.bias']).tobytes())
                    out.write(load_tensor_f32(f, data_offset, tensors[f'{p}.attn_v.bias']).tobytes())
                out.write(load_tensor_f32(f, data_offset, tensors[f'{p}.ffn_norm.weight']).tobytes())
                out.write(quantize_np_q8_0(load_tensor_f32(f, data_offset, tensors[f'{p}.ffn_gate.weight'])))
                out.write(quantize_np_q8_0(load_tensor_f32(f, data_offset, tensors[f'{p}.ffn_down.weight'])))
                out.write(quantize_np_q8_0(load_tensor_f32(f, data_offset, tensors[f'{p}.ffn_up.weight'])))
                if (l + 1) % 4 == 0 or l == n_layers - 1:
                    print(f"  Camada {l + 1}/{n_layers} convertida")

            out.write(load_tensor_f32(f, data_offset, tensors['output_norm.weight']).tobytes())
            if not shared_cls and cls_q8_bytes is not None:
                out.write(cls_q8_bytes)

    print(f"OK: {out_path} ({os.path.getsize(out_path) / (1024*1024):.1f} MB)")


if __name__ == '__main__':
    if len(sys.argv) < 3:
        print("Uso: python3 tools/convert-gguf-to-pplmodel.py <entrada.gguf> <saida.pplmodel>")
        sys.exit(1)
    convert(sys.argv[1], sys.argv[2])
