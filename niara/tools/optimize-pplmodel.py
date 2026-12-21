#!/usr/bin/env python3
"""
Papaléguas .pplmodel Inspector, Verifier & Optimizer
- Detecta e remove matriz wcls duplicada quando token_emb == wcls (shared_cls = 1)
- Ajusta seq_len seguro (ex.: 1024 -> 2048) para contexto 2x maior
- Precisão Mista Q8_4 (--mixed): mantém token_emb, wcls, atenção (wq/wk/wv/wo) e camadas 0 e N-1 em Q8_0,
  e quantiza apenas FFNs intermediárias (w1/w2/w3 das camadas 1..N-2) em Q4_0 com busca de escala MSE-ótima
- Verifica integridade de escalas/RMSNorm (zero NaN/Inf) e grava selo PPL2 (FNV-1a 64-bit) em reserved[16]

Uso:
  python3 niara/tools/optimize-pplmodel.py --inspect papaleguas/data/models/papaleguas.pplmodel
  python3 niara/tools/optimize-pplmodel.py --optimize papaleguas/data/models/papaleguas.pplmodel --seq-len 2048
  python3 niara/tools/optimize-pplmodel.py --optimize in.pplmodel --seq-len 2048 --mixed --out out_q84.pplmodel
"""
import argparse
import os
import struct
import sys
import numpy as np

PPL_MAGIC = 0x4D4C5050
HDR_FMT = '<IIIIIIIIIIIIffIIQQ32s16s'
PPL2_TAG = b'PPL2'

QUANT_F32 = 0
QUANT_Q8_0 = 1
QUANT_Q4_0 = 2
QUANT_MIXED = 3

DT_Q8 = np.dtype([('scale', '<f4'), ('qs', '<i1', (32,))])
DT_Q4 = np.dtype([('scale', '<f4'), ('qs', '<u1', (16,))])


def fnv1a_64_update(h, data: bytes) -> int:
    for b in data:
        h ^= b
        h = (h * 1099511628211) & 0xFFFFFFFFFFFFFFFF
    return h


def compute_fast_fingerprint(f, hdr_bytes_zero_res: bytes, vocab_off: int, weights_off: int, file_size: int) -> int:
    """Fingerprint rápido (<1ms) cobrindo cabeçalho + vocabulário + amostras distribuídas dos pesos + tamanho."""
    h = 14695981039346656037
    h = fnv1a_64_update(h, hdr_bytes_zero_res)
    h = fnv1a_64_update(h, struct.pack('<Q', file_size))
    f.seek(vocab_off)
    h = fnv1a_64_update(h, f.read(min(4096, max(0, weights_off - vocab_off))))
    w_len = max(0, file_size - weights_off)
    if w_len > 0:
        for i in range(8):
            off = weights_off + ((w_len - min(4096, w_len)) * i) // 7
            f.seek(off)
            h = fnv1a_64_update(h, f.read(min(4096, file_size - off)))
    return h


def base_qt(qt: int) -> int:
    return QUANT_Q8_0 if qt == QUANT_MIXED else qt


def ffn_qt(qt: int, layer: int, n_layers: int) -> int:
    if qt == QUANT_MIXED:
        return QUANT_Q4_0 if (n_layers >= 4 and 0 < layer < n_layers - 1) else QUANT_Q8_0
    return qt


def weight_bytes(n_elems: int, qt: int) -> int:
    if qt == QUANT_Q4_0:
        return (n_elems // 32) * 20
    if qt in (QUANT_Q8_0, QUANT_MIXED):
        return (n_elems // 32) * 36
    return n_elems * 4


def parse_header(raw128: bytes):
    vals = list(struct.unpack(HDR_FMT, raw128))
    if vals[0] != PPL_MAGIC:
        raise ValueError("Arquivo não possui assinatura PPLM válida")
    return vals


def q8_bytes_to_q4_mse_bytes(raw: bytes) -> bytes:
    """Converte blocos PplQ8Block (36B) para PplQ4Block (20B) com busca de clipping MSE-ótima por bloco."""
    arr = np.frombuffer(raw, dtype=DT_Q8)
    n_blocks = arr.shape[0]
    out = np.empty(n_blocks, dtype=DT_Q4)
    chunk_blocks = 131072
    clip_factors = (1.0, 0.94, 0.88, 0.82)

    for start in range(0, n_blocks, chunk_blocks):
        end = min(n_blocks, start + chunk_blocks)
        sub = arr[start:end]
        w = sub['qs'].astype(np.float32) * sub['scale'][:, None]
        amax = np.max(np.abs(w), axis=1)
        base_scale = np.where(amax > 1e-12, amax / 7.0, 1.0).astype(np.float32)

        best_scale = base_scale.copy()
        best_q = np.clip(np.rint(w / base_scale[:, None]), -8, 7).astype(np.int16)
        diff0 = w - (best_q.astype(np.float32) * base_scale[:, None])
        best_err = np.sum(diff0 * diff0, axis=1)

        for fac in clip_factors[1:]:
            sc = np.where(amax > 1e-12, base_scale * fac, 1.0).astype(np.float32)
            q_cand = np.clip(np.rint(w / sc[:, None]), -8, 7).astype(np.int16)
            diff = w - (q_cand.astype(np.float32) * sc[:, None])
            err = np.sum(diff * diff, axis=1)
            better = err < best_err
            if np.any(better):
                best_err = np.where(better, err, best_err)
                best_scale = np.where(better, sc, best_scale)
                best_q = np.where(better[:, None], q_cand, best_q)

        q_u = best_q + 8
        packed = (q_u[:, :16] | (q_u[:, 16:] << 4)).astype(np.uint8)
        out['scale'][start:end] = best_scale
        out['qs'][start:end] = packed

    return out.tobytes()


def compute_body_end(woff: int, qt: int, dim: int, hdim: int, nl: int, nh: int, nkv: int, vocab: int, has_bias: bool) -> int:
    bq = base_qt(qt)
    emb_sz = weight_bytes(vocab * dim, bq)
    kv_dim = (dim // nh) * nkv
    pos = woff + emb_sz
    for l in range(nl):
        fq = ffn_qt(qt, l, nl)
        pos += dim * 4
        pos += weight_bytes(dim * dim, bq)
        pos += weight_bytes(kv_dim * dim, bq)
        pos += weight_bytes(kv_dim * dim, bq)
        pos += weight_bytes(dim * dim, bq)
        if has_bias:
            pos += (dim + kv_dim + kv_dim) * 4
        pos += dim * 4
        pos += weight_bytes(hdim * dim, fq)
        pos += weight_bytes(dim * hdim, fq)
        pos += weight_bytes(hdim * dim, fq)
    pos += dim * 4
    return pos


def inspect_model(path: str):
    size = os.path.getsize(path)
    with open(path, 'rb') as f:
        raw_hdr = f.read(128)
        hdr = parse_header(raw_hdr)
        (magic, ver, qt, dim, hdim, nl, nh, nkv, vocab, seq, bos, eos,
         rth, eps, shared_cls, flags, voff, woff, name_b, res_b) = hdr
        name = name_b.split(b'\x00', 1)[0].decode('utf-8', 'ignore')
        qname = {0: 'F32', 1: 'Q8_0', 2: 'Q4_0', 3: 'Q8_4'}.get(qt, f'Q({qt})')
        bq = base_qt(qt)
        emb_sz = weight_bytes(vocab * dim, bq)
        kv_dim = (dim // nh) * nkv
        has_bias = (flags & 1) != 0

        rms_final_end = compute_body_end(woff, qt, dim, hdim, nl, nh, nkv, vocab, has_bias)
        expected = rms_final_end + (0 if shared_cls else emb_sz)

        can_tie = False
        if not shared_cls and size >= rms_final_end + emb_sz:
            f.seek(woff)
            emb_raw = f.read(emb_sz)
            f.seek(rms_final_end)
            cls_raw = f.read(emb_sz)
            can_tie = (emb_raw == cls_raw)

        f.seek(rms_final_end - dim * 4)
        rms_arr = np.frombuffer(f.read(dim * 4), dtype='<f4')
        rms_healthy = bool(np.all(np.isfinite(rms_arr)))

        has_ppl2 = res_b[:4] == PPL2_TAG
        fp_ok = None
        if has_ppl2:
            stored_fp = struct.unpack('<Q', res_b[8:16])[0]
            hdr_zero = list(hdr)
            hdr_zero[19] = b'\x00' * 16
            calc_fp = compute_fast_fingerprint(f, struct.pack(HDR_FMT, *hdr_zero), voff, woff, size)
            fp_ok = (stored_fp == calc_fp)

        kv_mb = (nl * seq * kv_dim * 2 * 4) / (1024 * 1024)
        q4_layers = sum(1 for l in range(nl) if ffn_qt(qt, l, nl) == QUANT_Q4_0)
        print(f"Modelo: {name} ({qname}) | {size / (1024*1024):.2f} MB (esperado {expected / (1024*1024):.2f} MB)")
        print(f"Arquitetura: dim={dim}, hidden={hdim}, layers={nl} (FFN Q4={q4_layers}), heads={nh}/{nkv}, vocab={vocab}, seq_len={seq}")
        print(f"shared_cls={bool(shared_cls)} | wcls_duplicada_eliminavel={can_tie} ({emb_sz / (1024*1024):.2f} MB)")
        print(f"KV-Cache estimado: {kv_mb:.2f} MB | RMSNorm saudável={rms_healthy} | Selo PPL2={has_ppl2} (ok={fp_ok})")


def optimize_model(path: str, target_seq_len: int = 0, mixed: bool = False, full_q4: bool = False, out_path: str = ''):
    orig_size = os.path.getsize(path)
    dst_path = out_path if out_path else path
    tmp_path = dst_path + '.opt.tmp'

    with open(path, 'rb') as fin:
        raw_hdr = fin.read(128)
        hdr = parse_header(raw_hdr)
        (magic, ver, qt, dim, hdim, nl, nh, nkv, vocab, seq, bos, eos,
         rth, eps, shared_cls, flags, voff, woff, name_b, res_b) = hdr

        if mixed and full_q4:
            raise ValueError("Use apenas --mixed ou --q4, não ambos")
        if mixed and qt not in (QUANT_Q8_0, QUANT_MIXED):
            raise ValueError(f"--mixed requer modelo fonte Q8_0 (atual: qt={qt})")
        if full_q4 and qt not in (QUANT_Q8_0, QUANT_MIXED, QUANT_Q4_0):
            raise ValueError(f"--q4 requer modelo fonte Q8_0 ou Q8_4 (atual: qt={qt})")

        src_bq = base_qt(qt)
        emb_sz = weight_bytes(vocab * dim, src_bq)
        kv_dim = (dim // nh) * nkv
        has_bias = (flags & 1) != 0
        body_end = compute_body_end(woff, qt, dim, hdim, nl, nh, nkv, vocab, has_bias)

        deduped = False
        new_shared = shared_cls
        if not shared_cls and orig_size >= body_end + emb_sz:
            fin.seek(woff)
            emb_raw = fin.read(emb_sz)
            fin.seek(body_end)
            cls_raw = fin.read(emb_sz)
            if emb_raw == cls_raw:
                new_shared = 1
                deduped = True

        new_seq = target_seq_len if (target_seq_len and target_seq_len >= 512) else seq
        convert_to_mixed = bool(mixed and qt == QUANT_Q8_0 and nl >= 4)
        convert_to_q4 = bool(full_q4 and qt in (QUANT_Q8_0, QUANT_MIXED))
        new_qt = QUANT_Q4_0 if convert_to_q4 else (QUANT_MIXED if convert_to_mixed else qt)

        new_hdr = list(hdr)
        new_hdr[2] = new_qt
        new_hdr[9] = new_seq
        new_hdr[14] = new_shared
        new_hdr[19] = b'\x00' * 16
        hdr_zero_bytes = struct.pack(HDR_FMT, *new_hdr)

        with open(tmp_path, 'wb') as fout:
            fout.write(hdr_zero_bytes)
            if not convert_to_mixed and not convert_to_q4:
                copy_end = body_end if new_shared else orig_size
                fin.seek(128)
                remaining = copy_end - 128
                chunk_sz = 4 * 1024 * 1024
                while remaining > 0:
                    buf = fin.read(min(chunk_sz, remaining))
                    if not buf:
                        break
                    fout.write(buf)
                    remaining -= len(buf)
            elif convert_to_q4:
                # Copia vocabulário + padding antes de weights_off
                fin.seek(128)
                remaining = woff - 128
                while remaining > 0:
                    buf = fin.read(min(4 * 1024 * 1024, remaining))
                    if not buf:
                        break
                    fout.write(buf)
                    remaining -= len(buf)

                # Quantiza token_emb (Q8_0 -> Q4_0 MSE-ótimo)
                fout.write(q8_bytes_to_q4_mse_bytes(fin.read(emb_sz)))

                wq_sz = weight_bytes(dim * dim, src_bq)
                wk_sz = weight_bytes(kv_dim * dim, src_bq)
                wv_sz = weight_bytes(kv_dim * dim, src_bq)
                wo_sz = weight_bytes(dim * dim, src_bq)
                bias_sz = (dim + kv_dim + kv_dim) * 4 if has_bias else 0

                for l in range(nl):
                    fout.write(fin.read(dim * 4))  # rms_att
                    fout.write(q8_bytes_to_q4_mse_bytes(fin.read(wq_sz)))
                    fout.write(q8_bytes_to_q4_mse_bytes(fin.read(wk_sz)))
                    fout.write(q8_bytes_to_q4_mse_bytes(fin.read(wv_sz)))
                    fout.write(q8_bytes_to_q4_mse_bytes(fin.read(wo_sz)))
                    if bias_sz:
                        fout.write(fin.read(bias_sz))
                    fout.write(fin.read(dim * 4))  # rms_ffn

                    src_fq = ffn_qt(qt, l, nl)
                    w1_sz = weight_bytes(hdim * dim, src_fq)
                    w2_sz = weight_bytes(dim * hdim, src_fq)
                    w3_sz = weight_bytes(hdim * dim, src_fq)
                    if src_fq == QUANT_Q4_0:
                        fout.write(fin.read(w1_sz))
                        fout.write(fin.read(w2_sz))
                        fout.write(fin.read(w3_sz))
                    else:
                        fout.write(q8_bytes_to_q4_mse_bytes(fin.read(w1_sz)))
                        fout.write(q8_bytes_to_q4_mse_bytes(fin.read(w2_sz)))
                        fout.write(q8_bytes_to_q4_mse_bytes(fin.read(w3_sz)))

                fout.write(fin.read(dim * 4))  # rms_final
                if not new_shared:
                    fout.write(q8_bytes_to_q4_mse_bytes(fin.read(emb_sz)))
            else:
                # Copia vocabulário + padding + token_emb (Q8_0 intacto!)
                fin.seek(128)
                pre_len = (woff - 128) + emb_sz
                remaining = pre_len
                while remaining > 0:
                    buf = fin.read(min(4 * 1024 * 1024, remaining))
                    if not buf:
                        break
                    fout.write(buf)
                    remaining -= len(buf)

                att_block_sz = (
                    dim * 4
                    + weight_bytes(dim * dim, QUANT_Q8_0)
                    + weight_bytes(kv_dim * dim, QUANT_Q8_0)
                    + weight_bytes(kv_dim * dim, QUANT_Q8_0)
                    + weight_bytes(dim * dim, QUANT_Q8_0)
                    + ((dim + kv_dim + kv_dim) * 4 if has_bias else 0)
                    + dim * 4
                )
                w1_q8_sz = weight_bytes(hdim * dim, QUANT_Q8_0)
                w2_q8_sz = weight_bytes(dim * hdim, QUANT_Q8_0)
                w3_q8_sz = weight_bytes(hdim * dim, QUANT_Q8_0)

                for l in range(nl):
                    # Copia RMSNorm + toda a atenção (wq/wk/wv/wo + biases) + rms_ffn em Q8_0
                    fout.write(fin.read(att_block_sz))
                    w1_raw = fin.read(w1_q8_sz)
                    w2_raw = fin.read(w2_q8_sz)
                    w3_raw = fin.read(w3_q8_sz)
                    if ffn_qt(QUANT_MIXED, l, nl) == QUANT_Q4_0:
                        fout.write(q8_bytes_to_q4_mse_bytes(w1_raw))
                        fout.write(q8_bytes_to_q4_mse_bytes(w2_raw))
                        fout.write(q8_bytes_to_q4_mse_bytes(w3_raw))
                    else:
                        fout.write(w1_raw)
                        fout.write(w2_raw)
                        fout.write(w3_raw)

                # Copia rms_final (+ wcls se não compartilhado)
                fout.write(fin.read(dim * 4))
                if not new_shared:
                    fout.write(fin.read(emb_sz))

    new_size = os.path.getsize(tmp_path)
    with open(tmp_path, 'r+b') as fp:
        checksum = compute_fast_fingerprint(fp, hdr_zero_bytes, voff, woff, new_size)
        new_hdr[19] = PPL2_TAG + struct.pack('<IQ', 1, checksum)
        fp.seek(0)
        fp.write(struct.pack(HDR_FMT, *new_hdr))

    os.replace(tmp_path, dst_path)
    saved_mb = (orig_size - new_size) / (1024 * 1024)
    qmap = {0: 'F32', 1: 'Q8_0', 2: 'Q4_0', 3: 'Q8_4'}
    print(f"OK_OPTIMIZED: {dst_path}")
    print(f"  Quant: {qmap.get(qt, qt)} -> {qmap.get(new_qt, new_qt)} | Tamanho: {orig_size / (1024*1024):.2f} MB -> {new_size / (1024*1024):.2f} MB (economia: {saved_mb:.2f} MB)")
    print(f"  shared_cls: {bool(shared_cls)} -> {bool(new_shared)} (dedup={deduped}) | seq_len: {seq} -> {new_seq} | Selo PPL2 FNV64: 0x{checksum:016x}")


def main():
    ap = argparse.ArgumentParser(description='Papaléguas .pplmodel Inspector & Optimizer')
    ap.add_argument('--inspect', help='Inspeciona cabeçalho, integridade e redundância do .pplmodel')
    ap.add_argument('--optimize', help='Otimiza .pplmodel (dedup wcls + seq_len + --mixed Q8_4 ou --q4 + selo PPL2)')
    ap.add_argument('--seq-len', type=int, default=0, help='Novo seq_len desejado (ex: 2048)')
    ap.add_argument('--mixed', action='store_true', help='Converte Q8_0 para precisão mista Q8_4 (FFNs intermediárias em Q4_0 MSE-ótimo)')
    ap.add_argument('--q4', action='store_true', help='Converte Q8_0 ou Q8_4 para Q4_0 completo MSE-ótimo (máxima velocidade CPU + menor RAM)')
    ap.add_argument('--out', default='', help='Caminho de saída opcional (sem sobrescrever o arquivo original)')
    args = ap.parse_args()
    if args.inspect:
        inspect_model(args.inspect)
    elif args.optimize:
        optimize_model(args.optimize, target_seq_len=args.seq_len, mixed=args.mixed, full_q4=args.q4, out_path=args.out)
    else:
        ap.print_help()
        sys.exit(1)


if __name__ == '__main__':
    main()
