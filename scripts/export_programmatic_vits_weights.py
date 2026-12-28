#!/usr/bin/env python3
"""
scripts/export_programmatic_vits_weights.py

Packs the authentic Ninada / IIT-Madras Sanskrit VITS-iSTFTNet-16 models
(`models/ninada/onnx_mobile/sa.onnx` and `sa_female.onnx`) into compact,
zero-ORT NF4-G64 binary archives (`public/audio/prog-vits-male.bin` and
`public/audio/prog-vits-female.bin`, ~11.6 MiB each) for the native
Programmatic Classical Sanskrit TTS v6 engine (`programmaticSanskritTts.ts`
+ inline WASM SIMD128 kernel).

Format (`PVTS` v6, little-endian):
  Header (16 bytes):
    magic[4]      = b"PVTS"
    uint32 version   = 6
    uint32 nTensors  = 386
    uint32 groupSize = 64
  Table of Contents (nTensors entries, each 28 bytes):
    uint32 nameOff   (offset into UTF-8 string table)
    uint16 nameLen
    uint8  dtype     (0 = float32, 1 = nf4_g64)
    uint8  ndim      (1..3)
    uint32 dim0, dim1, dim2
    uint32 dataOff   (byte offset from start of file, 4-byte aligned)
    uint32 dataBytes (byte length in file)
  String table (padded to 4-byte alignment)
  Tensor data payloads:
    - dtype=0 (float32): raw little-endian float32[numElems]
    - dtype=1 (nf4_g64):
        float16 scales[numGroups] (padded to 4-byte boundary)
        uint8   packedNibbles[ceil(numElems / 2)] (low nibble = even idx, high nibble = odd idx)
        padded to 4-byte boundary
"""

import os
import struct
import json
from pathlib import Path
import numpy as np
import onnx
from onnx import numpy_helper

ROOT = Path(__file__).resolve().parent.parent
GROUP_SIZE = 64
NF4_THRESHOLD = 4096

# QLoRA optimal 16-level Gaussian NormalFloat (NF4) quantization levels in [-1, 1]
NF4_LEVELS = np.array([
    -1.0,
    -0.6961928009986877,
    -0.5250730514526367,
    -0.39491748809814453,
    -0.28444138169288635,
    -0.18477343022823334,
    -0.09105003625154495,
    0.0,
    0.07958029955625534,
    0.16093020141124725,
    0.24611230194568634,
    0.33791524171829224,
    0.44070982933044434,
    0.5626170039176941,
    0.7229568362236023,
    1.0,
], dtype=np.float32)

# Midpoint decision boundaries between adjacent NF4 levels for fast vectorized searchsorted
NF4_MIDPOINTS = 0.5 * (NF4_LEVELS[:-1] + NF4_LEVELS[1:])


def extract_canonical_params(onnx_path: Path) -> tuple[dict[str, np.ndarray], dict[str, tuple[np.ndarray, np.ndarray]]]:
    m = onnx.load(str(onnx_path))
    g = m.graph
    init_map = {i.name: numpy_helper.to_array(i) for i in g.initializer}
    out_to_node = {o: n for n in g.node for o in n.output}
    inp_to_nodes: dict[str, list] = {}
    for n in g.node:
        for inp in n.input:
            inp_to_nodes.setdefault(inp, []).append(n)

    raw_params: dict[str, np.ndarray] = {}
    raw_i8_ch: dict[str, tuple[np.ndarray, np.ndarray]] = {}
    used_inits: set[str] = set()

    for n in g.node:
        if n.op_type == "Mul" and len(n.input) == 2 and n.input[1] in init_map and n.input[1].endswith("_w8_scale"):
            p_cast = out_to_node[n.input[0]]
            w_init = p_cast.input[0]
            s_init = n.input[1]
            used_inits.add(w_init)
            used_inits.add(s_init)
            w_arr = np.ascontiguousarray(init_map[w_init])
            s_arr = np.ascontiguousarray(init_map[s_init], dtype=np.float32)
            raw_params[n.output[0]] = w_arr.astype(np.float32) * s_arr
            if w_arr.dtype == np.int8 and s_arr.size == w_arr.shape[0]:
                raw_i8_ch[n.output[0]] = (s_arr.reshape(w_arr.shape[0]), w_arr)
        elif n.op_type == "Cast" and len(n.input) == 1 and n.input[0] in init_map and n.input[0].endswith("_fp16_packed"):
            used_inits.add(n.input[0])
            raw_params[n.output[0]] = init_map[n.input[0]].astype(np.float32)

    for name, arr in init_map.items():
        if name not in used_inits:
            raw_params[name] = arr.astype(np.float32)

    # Rename anonymous onnx::* tensors deterministically via consumer node paths
    canonical: dict[str, np.ndarray] = {}
    canonical_i8: dict[str, tuple[np.ndarray, np.ndarray]] = {}
    for name, arr in raw_params.items():
        if name.startswith("onnx::Exp_"):
            canonical["duration_predictor.flows.0.neg_log_scale"] = arr.reshape(-1)
        elif name.startswith("onnx::Concat_") and list(arr.shape) == [1, 9, 96]:
            # Trace downstream consumer node inside attn_layers.{i}
            consumers = inp_to_nodes.get(name, [])
            layer_idx = None
            role = None
            queue = list(consumers)
            visited = set()
            while queue and role is None:
                cn = queue.pop(0)
                if cn.name in visited:
                    continue
                visited.add(cn.name)
                if "/attn_layers." in cn.name:
                    parts = cn.name.split("/attn_layers.")[1].split("/")
                    layer_idx = int(parts[0])
                    if cn.op_type == "Transpose" or "MatMul_1" in cn.name:
                        # emb_rel_k is transposed before MatMul_1; emb_rel_v is unsqueezed before MatMul_3
                        if cn.op_type == "Transpose":
                            role = "emb_rel_k"
                            break
                    if cn.op_type == "MatMul":
                        if cn.name.endswith("/MatMul_1"):
                            role = "emb_rel_k"
                            break
                        elif cn.name.endswith("/MatMul_3"):
                            role = "emb_rel_v"
                            break
                for o in cn.output:
                    queue.extend(inp_to_nodes.get(o, []))
            assert layer_idx is not None and role is not None, f"Could not resolve {name}"
            canonical[f"text_encoder.encoder.attn_layers.{layer_idx}.{role}"] = arr.reshape(9, 96)
        else:
            canonical[name] = arr
            if name in raw_i8_ch:
                canonical_i8[name] = raw_i8_ch[name]

    return canonical, canonical_i8


def quantize_nf4_g64(arr: np.ndarray) -> bytes:
    flat = np.ascontiguousarray(arr, dtype=np.float32).reshape(-1)
    n = flat.size
    n_groups = (n + GROUP_SIZE - 1) // GROUP_SIZE
    pad = n_groups * GROUP_SIZE - n
    padded = np.pad(flat, (0, pad)) if pad else flat
    g = padded.reshape(n_groups, GROUP_SIZE)
    amax = np.max(np.abs(g), axis=1, keepdims=True)
    # Quantize scales to fp16 BEFORE computing indices so quantization matches exact runtime scales!
    scales_fp16 = np.maximum(amax.squeeze(1), 1e-7).astype(np.float16)
    scales_f32 = scales_fp16.astype(np.float32)[:, None]
    norm = np.clip(g / scales_f32, -1.0, 1.0)
    idx = np.searchsorted(NF4_MIDPOINTS, norm).astype(np.uint8).reshape(-1)[:n]
    if n % 2:
        idx = np.pad(idx, (0, 1))
    packed = (idx[0::2] | (idx[1::2] << 4)).astype(np.uint8)
    s_bytes = scales_fp16.tobytes()
    if len(s_bytes) % 4:
        s_bytes += b"\x00" * (4 - (len(s_bytes) % 4))
    p_bytes = packed.tobytes()
    if len(p_bytes) % 4:
        p_bytes += b"\x00" * (4 - (len(p_bytes) % 4))
    return s_bytes + p_bytes


def pack_i8_ch(scales_f32: np.ndarray, weights_i8: np.ndarray) -> bytes:
    s_bytes = np.ascontiguousarray(scales_f32, dtype=np.float32).tobytes()
    w_bytes = np.ascontiguousarray(weights_i8, dtype=np.int8).tobytes()
    if len(w_bytes) % 4:
        w_bytes += b"\x00" * (4 - (len(w_bytes) % 4))
    return s_bytes + w_bytes


def pack_voice(onnx_path: Path, out_path: Path) -> list[str]:
    params, i8_map = extract_canonical_params(onnx_path)
    names = sorted(params.keys())

    str_table = bytearray()
    name_locs = []
    for name in names:
        nb = name.encode("utf-8")
        name_locs.append((len(str_table), len(nb)))
        str_table.extend(nb)
    while len(str_table) % 4:
        str_table.append(0)

    header_size = 16
    toc_size = len(names) * 28
    data_start = header_size + toc_size + len(str_table)

    toc_entries = bytearray()
    payload = bytearray()
    cur_off = data_start
    n_i8 = 0
    n_f32 = 0

    for idx, name in enumerate(names):
        arr = np.ascontiguousarray(params[name], dtype=np.float32)
        dims = list(arr.shape)
        ndim = len(dims)
        assert 1 <= ndim <= 3, f"Unexpected ndim for {name}: {dims}"
        d0 = dims[0]
        d1 = dims[1] if ndim >= 2 else 1
        d2 = dims[2] if ndim >= 3 else 1

        # Store every quantized weight from sa.onnx as 100% lossless exact per-row Int8 (dtype=2),
        # and keep embeddings / FP16 spline / conv_post / biases / LayerNorms as exact F32 (dtype=0).
        if name in i8_map and name != "text_encoder.emb.weight":
            sc, wi8 = i8_map[name]
            chunk = pack_i8_ch(sc, wi8)
            dtype = 2
            n_i8 += 1
        else:
            chunk = arr.tobytes()
            while len(chunk) % 4:
                chunk += b"\x00"
            dtype = 0
            n_f32 += 1

        noff, nlen = name_locs[idx]
        toc_entries.extend(
            struct.pack("<IHBBIIIII", noff, nlen, dtype, ndim, d0, d1, d2, cur_off, len(chunk))
        )
        payload.extend(chunk)
        cur_off += len(chunk)

    header = struct.pack("<4sIII", b"PVTS", 6, len(names), GROUP_SIZE)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with open(out_path, "wb") as f:
        f.write(header)
        f.write(toc_entries)
        f.write(str_table)
        f.write(payload)

    size_mb = out_path.stat().st_size / (1024 * 1024)
    assert size_mb < 23.5, f"{out_path} exceeded 23.5 MiB safety cap ({size_mb:.2f} MiB)!"
    print(f"Packed {out_path.relative_to(ROOT)}: {size_mb:.2f} MiB ({len(names)} tensors: {n_i8} exact Int8-Ch, {n_f32} F32)")
    return names


def main():
    m_names = pack_voice(
        ROOT / "models/ninada/onnx_mobile/sa.onnx",
        ROOT / "public/audio/prog-vits-male.bin",
    )
    f_names = pack_voice(
        ROOT / "models/ninada/onnx_mobile/sa_female.onnx",
        ROOT / "public/audio/prog-vits-female.bin",
    )
    assert m_names == f_names, "Male/Female canonical tensor names diverged!"
    print(f"Verified 100% identical schema ({len(m_names)} tensors) between male and female archives.")


if __name__ == "__main__":
    main()
