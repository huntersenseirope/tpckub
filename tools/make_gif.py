#!/usr/bin/env python3
# 📡 Trading signals: https://194-242-56-10.sslip.io/m/gh
"""把一串 PNG 帧编码成动画 GIF —— 纯标准库，不依赖 PIL / ffmpeg。

为什么要自己写：这台机器上 PIL / imageio / numpy / cv2 全都没有，ffmpeg 也没有，
而 README 里要能动的图只有 GIF 最稳（GitHub 的 camo 会原样透传，浏览器都支持）。

三步：
  ① sips 把 PNG 转成 24 位 BMP —— macOS 自带，省掉手写 PNG 解码器
     （PNG 要处理 zlib + 5 种逐行滤波，BMP 就是一行行的 BGR 字节）
  ② 量化到 ≤256 色。界面是深色、色板很窄，所以直接统计真实用色：
     不超过 256 种就无损直用；超了才做一次「按出现频次取前 255 + 最近邻映射」
  ③ GIF89a + LZW 编码，带 NETSCAPE 循环扩展

刻意不做的事：没有抖动（dithering）。UI 是大片纯色，抖动只会引入噪点、
让文字边缘发毛，反而更糟。
"""
import os
import struct
import subprocess
import sys


# ────────────────────────── BMP 读取 ──────────────────────────
def png_to_bmp(png, bmp):
    subprocess.run(['sips', '-s', 'format', 'bmp', png, '--out', bmp],
                   check=True, capture_output=True)


def read_bmp(path):
    """→ (宽, 高, [每像素 (r,g,b) 的扁平列表，自上而下])"""
    with open(path, 'rb') as fp:
        data = fp.read()
    if data[:2] != b'BM':
        sys.exit('%s 不是 BMP' % path)
    pix_off = struct.unpack_from('<I', data, 10)[0]
    hdr = struct.unpack_from('<I', data, 14)[0]
    w, h = struct.unpack_from('<ii', data, 18)
    bpp = struct.unpack_from('<H', data, 28)[0]
    if bpp not in (24, 32):
        sys.exit('只支持 24/32 位 BMP，拿到 %d 位（hdr=%d）' % (bpp, hdr))
    bottom_up = h > 0
    h = abs(h)
    nb = bpp // 8
    row_bytes = (w * nb + 3) & ~3          # BMP 每行按 4 字节对齐
    out = [None] * (w * h)
    for y in range(h):
        src_y = (h - 1 - y) if bottom_up else y
        base = pix_off + src_y * row_bytes
        row = data[base:base + w * nb]
        o = y * w
        for x in range(w):
            b = row[x * nb]; g = row[x * nb + 1]; r = row[x * nb + 2]
            out[o + x] = (r, g, b)
    return w, h, out


# ────────────────────────── 量化 ──────────────────────────
def build_palette(frames):
    """所有帧一起统计，共用一张全局色板 —— 逐帧局部色板会让纯色背景在帧间跳动。"""
    freq = {}
    for _, _, px in frames:
        for p in px:
            freq[p] = freq.get(p, 0) + 1
    if len(freq) <= 256:
        pal = sorted(freq)
        return pal, {c: i for i, c in enumerate(pal)}
    pal = [c for c, _ in sorted(freq.items(), key=lambda kv: -kv[1])[:256]]
    lut = {c: i for i, c in enumerate(pal)}

    def nearest(c):
        r, g, b = c
        best, bi = 1 << 30, 0
        for i, (pr, pg, pb) in enumerate(pal):
            d = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2
            if d < best:
                best, bi = d, i
                if d == 0:
                    break
        return bi

    cache = {}
    for c in freq:
        if c not in lut:
            if c not in cache:
                cache[c] = nearest(c)
            lut[c] = cache[c]
    return pal, lut


# ────────────────────────── LZW ──────────────────────────
class BitWriter:
    def __init__(self):
        self.out = bytearray()
        self.cur = 0
        self.n = 0

    def write(self, code, width):
        self.cur |= code << self.n
        self.n += width
        while self.n >= 8:
            self.out.append(self.cur & 0xFF)
            self.cur >>= 8
            self.n -= 8

    def flush(self):
        if self.n:
            self.out.append(self.cur & 0xFF)
            self.cur = 0
            self.n = 0
        return bytes(self.out)


def lzw_encode(indices, min_code_size):
    clear = 1 << min_code_size
    end = clear + 1
    bw = BitWriter()
    width = min_code_size + 1
    table = {}
    nxt = end + 1
    bw.write(clear, width)
    prev = None
    for idx in indices:
        cur = bytes([idx]) if prev is None else prev + bytes([idx])
        if prev is None:
            prev = bytes([idx])
            continue
        if cur in table:
            prev = cur
            continue
        bw.write(table.get(prev, prev[0]) if len(prev) > 1 else prev[0], width)
        table[cur] = nxt
        nxt += 1
        if nxt > (1 << width) and width < 12:
            width += 1
        elif nxt > 4095:
            bw.write(clear, width)
            table = {}
            nxt = end + 1
            width = min_code_size + 1
        prev = bytes([idx])
    if prev is not None:
        bw.write(table.get(prev, prev[0]) if len(prev) > 1 else prev[0], width)
    bw.write(end, width)
    return bw.flush()


def blockify(data):
    out = bytearray()
    for i in range(0, len(data), 255):
        chunk = data[i:i + 255]
        out.append(len(chunk))
        out += chunk
    out.append(0)
    return bytes(out)


# ────────────────────────── GIF 组装 ──────────────────────────
def write_gif(path, frames, pal, lut, delay_cs, loop=0, hold_cs=None):
    w, h = frames[0][0], frames[0][1]
    bits = max(1, (len(pal) - 1).bit_length())
    pal_size = 1 << bits
    out = bytearray(b'GIF89a')
    out += struct.pack('<HHBBB', w, h, 0xF0 | (bits - 1), 0, 0)
    for i in range(pal_size):
        r, g, b = pal[i] if i < len(pal) else (0, 0, 0)
        out += bytes((r, g, b))
    out += b'\x21\xFF\x0BNETSCAPE2.0\x03\x01' + struct.pack('<H', loop) + b'\x00'
    for n, (fw, fh, px) in enumerate(frames):
        if (fw, fh) != (w, h):
            sys.exit('帧尺寸不一致：%dx%d vs %dx%d' % (fw, fh, w, h))
        # 末帧停留更久 —— 循环播放时给人读完最终画面的时间，
        # 比复制若干份末帧省体积（每复制一帧就是一整张图）
        d = hold_cs if (hold_cs and n == len(frames) - 1) else delay_cs
        out += b'\x21\xF9\x04\x04' + struct.pack('<H', d) + b'\x00\x00'
        out += b'\x2C' + struct.pack('<HHHHB', 0, 0, w, h, 0)
        idx = bytes(lut[p] for p in px)
        mcs = max(2, bits)
        out += bytes((mcs,)) + blockify(lzw_encode(idx, mcs))
    out += b'\x3B'
    with open(path, 'wb') as fp:
        fp.write(bytes(out))
    return len(out)


def main():
    if len(sys.argv) < 4:
        sys.exit('用法: make_gif.py <输出.gif> <每帧毫秒> [--hold <末帧毫秒>] <帧1.png> [帧2.png ...]')
    out_path, ms = sys.argv[1], int(sys.argv[2])
    args = sys.argv[3:]
    hold_ms = None
    if '--hold' in args:
        i = args.index('--hold')
        hold_ms = int(args[i + 1])
        args = args[:i] + args[i + 2:]
    pngs = args
    tmp = '/tmp/_gifbmp'
    os.makedirs(tmp, exist_ok=True)
    frames = []
    for i, p in enumerate(pngs):
        b = os.path.join(tmp, 'f%04d.bmp' % i)
        png_to_bmp(p, b)
        frames.append(read_bmp(b))
        print('  读入 %2d/%d  %s' % (i + 1, len(pngs), os.path.basename(p)))
    pal, lut = build_palette(frames)
    print('  用色 %d 种 → 色板 %d 色%s'
          % (len({p for _, _, px in frames for p in px}), len(pal),
             '（无损）' if len(pal) < 256 else '（已量化）'))
    n = write_gif(out_path, frames, pal, lut, max(2, ms // 10),
                  hold_cs=(max(2, hold_ms // 10) if hold_ms else None))
    print('  ✓ %s  %d 帧  %.0f KB' % (out_path, len(frames), n / 1024))


if __name__ == '__main__':
    main()
