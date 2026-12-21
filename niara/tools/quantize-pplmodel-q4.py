#!/usr/bin/env python3
"""
Quantizador Q8_0 -> Q4_0 para modelos .pplmodel (reduz RAM/disco em ~45% e acelera CPU AVX2).
Uso:
  python3 tools/quantize-pplmodel-q4.py entrada_q8.pplmodel saida_q4.pplmodel
"""
import os
import sys
import struct
import numpy as np

PPL_MAGIC = 0x4D4C5050
QUANT_F32 = 0
QUANT_Q8_0 = 1
QUANT_Q4_0 = 2
BLOCK = 32
FLAG_QKV_BIAS = 1


def q8_bytes_to_q4_bytes(raw_q8, n_elems):
    n_blocks = n_elems // BLOCK
    dt_q8 = np.dtype([('scale', '<f4'), ('qs', '<i1', (BLOCK,))])
    arr = np.frombuffer(raw_q8, dtype=dt_q8, count=n_blocks)
    f32 = arr['qs'].astype(np.float32) * arr['scale'][:, None]  # (n_blocks, 32)
    amax = np.max(np.abs(f32), axis=1)
    scales = np.where(amax > 1e-12, amax / 7.0, 1.0).astype(np.float32)
    q = np.clip(np.rint(f32 / scales[:, None]), -8, 7).astype(np.int16) + 8  # [0..15]
    packed = (q[:, :16] | (q[:, 16:] << 4)).astype(np.uint8)
    dt_q4 = np.dtype([('scale', '<f4'), ('qs', '<u1', (16,))])
    out = np.empty(n_blocks, dtype=dt_q4)
    out['scale'] = scales
    out['qs'] = packed
    return out.tobytes()


def quantize_file(in_path, out_path):
    with open(in_path, 'rb') as fin:
        hdr_bytes = fin.read(128)
        hdr = list(struct.unpack('<IIIIIIIIIIIIffIIQQ32s16s', hdr_bytes))
        magic, version, qtype, dim, hdim, n_layers, n_heads, n_kv_heads, vocab_size, seq_len, bos_id, eos_id, rope_theta, rms_eps, shared_cls, flags, vocab_off, weights_off, name_b, res_b = hdr
        if magic != PPL_MAGIC:
            raise ValueError("Arquivo não é .pplmodel válido")
        if qtype != QUANT_Q8_0:
            raise ValueError(f"Esperado Q8_0 (1), encontrado quant_type={qtype}")

        # Copia vocabulário + padding até weights_off
        prefix_rest = fin.read(weights_off - 128)
        head_size = dim // n_heads
        kv_dim = head_size * n_kv_heads
        has_bias = (flags & FLAG_QKV_BIAS) != 0

        # Novo cabeçalho com QUANT_Q4_0
        hdr[2] = QUANT_Q4_0
        new_hdr = struct.pack('<IIIIIIIIIIIIffIIQQ32s16s', *hdr)

        def conv_mat(n_elems):
            n_bytes = (n_elems // BLOCK) * 36
            return q8_bytes_to_q4_bytes(fin.read(n_bytes), n_elems)

        tmp_out = out_path + '.tmp'
        os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
        with open(tmp_out, 'wb') as fout:
            fout.write(new_hdr)
            fout.write(prefix_rest)

            print(f"Quantizando Q8_0 -> Q4_0 ({dim}d, {n_layers}L, vocab={vocab_size})...")
            fout.write(conv_mat(vocab_size * dim))
            for l in range(n_layers):
                fout.write(fin.read(dim * 4))  # rms_att
                fout.write(conv_mat(dim * dim))     # wq
                fout.write(conv_mat(kv_dim * dim))  # wk
                fout.write(conv_mat(kv_dim * dim))  # wv
                fout.write(conv_mat(dim * dim))     # wo
                if has_bias:
                    fout.write(fin.read(dim * 4))
                    fout.write(fin.read(kv_dim * 4))
                    fout.write(fin.read(kv_dim * 4))
                fout.write(fin.read(dim * 4))  # rms_ffn
                fout.write(conv_mat(hdim * dim))    # w1
                fout.write(conv_mat(dim * hdim))    # w2
                fout.write(conv_mat(hdim * dim))    # w3
                if (l + 1) % 6 == 0 or l == n_layers - 1:
                    print(f"  Camada {l + 1}/{n_layers} quantizada")
            fout.write(fin.read(dim * 4))  # rms_final
            if not shared_cls:
                fout.write(conv_mat(vocab_size * dim))

    os.replace(tmp_out, out_path)
    print(f"OK: {out_path} ({os.path.getsize(out_path) / (1024*1024):.1f} MB)")


if __name__ == '__main__':
    if len(sys.argv) < 3:
        print("Uso: python3 tools/quantize-pplmodel-q4.py <in_q8.pplmodel> <out_q4.pplmodel>")
        sys.exit(1)
    quantize_file(sys.argv[1], sys.argv[2])
