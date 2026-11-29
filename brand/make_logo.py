# -*- coding: utf-8 -*-
"""
zhulightApk 品牌图标生成器
- 深色圆角磁贴 + 发光「Z」光带（light = 光）
- 4x 超采样后降采样，保证 16px 也不糊
产出：brand/out/ 下的多尺寸 PNG、ICO、tray 图标、横版锁标
"""
import os
import math
from PIL import Image, ImageDraw, ImageFilter, ImageChops

import numpy as np

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'out')
os.makedirs(OUT, exist_ok=True)

# ---------------- 设计参数 ----------------
SS = 4                 # 超采样倍数
BASE = 512             # 逻辑尺寸
S = BASE * SS          # 实际渲染尺寸

# 主色
CY_TOP = (168, 252, 255)     # 亮青
CY_MID = (56, 224, 255)      # 主青
CY_BOT = (34, 150, 255)      # 蓝
BG_IN = (22, 34, 54)         # 磁贴中心
BG_OUT = (8, 13, 22)         # 磁贴边缘

RADIUS_RATIO = 0.235         # 圆角半径 / 边长（接近 iOS 超椭圆观感）


def lerp(a, b, t):
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))


def gradient_tile(size):
    """对角渐变底 + 左上柔光。返回 RGB 图"""
    h = w = size
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    nx, ny = x / (w - 1), y / (h - 1)
    # 135° 对角进度
    t = np.clip((nx * 0.45 + ny * 0.55), 0, 1)
    t = t ** 0.85
    out = np.zeros((h, w, 3), np.float32)
    for i in range(3):
        out[..., i] = BG_IN[i] + (BG_OUT[i] - BG_IN[i]) * t
    # 左上柔光（模拟光源）
    d = np.sqrt((nx - 0.12) ** 2 + (ny - 0.06) ** 2)
    glow = np.clip(1.0 - d / 0.85, 0, 1) ** 2.2
    for i in range(3):
        out[..., i] += glow * (46, 72, 96)[i] * 0.55
    return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), 'RGB')


def rounded_mask(size, radius):
    m = Image.new('L', (size, size), 0)
    d = ImageDraw.Draw(m)
    d.rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)
    return m


def z_polygon(size, shrink=1.0):
    """「Z」= 上横 + 下横 + 斜带，三者并集。
    斜带是平行四边形，上端接住上横右端、下端接住下横左端，视觉上就是粗体 Z。
    shrink < 1 整体向内收（小尺寸留边距用）。"""
    X0, X1 = 0.215, 0.785      # 左右边界
    YT0, YT1 = 0.205, 0.352    # 上横
    YB0, YB1 = 0.648, 0.795    # 下横
    H = 0.300                  # 斜带水平厚度

    def P(pts):
        return [((0.5 + (x - 0.5) * shrink) * size,
                 (0.5 + (y - 0.5) * shrink) * size) for x, y in pts]

    top = [(X0, YT0), (X1, YT0), (X1, YT1), (X0, YT1)]
    bot = [(X0, YB0), (X1, YB0), (X1, YB1), (X0, YB1)]
    diag = [(X1 - H, YT1), (X1, YT1), (X0 + H, YB0), (X0, YB0)]
    return [P(top), P(bot), P(diag)]


def build_master():
    size = S
    rad = int(size * RADIUS_RATIO)
    mask = rounded_mask(size, rad)

    tile = gradient_tile(size).convert('RGBA')
    tile.putalpha(mask)

    # --- Z 的遮罩层 ---
    zmask = Image.new('L', (size, size), 0)
    zd = ImageDraw.Draw(zmask)
    for poly in z_polygon(size):
        zd.polygon(poly, fill=255)

    # --- 外发光：Z 放大模糊后叠青色（收敛一点，别糊成一片）---
    halo = zmask.filter(ImageFilter.GaussianBlur(int(size * 0.022)))
    halo = halo.point(lambda v: int(min(255, v * 1.35)))
    halo_layer = Image.new('RGBA', (size, size), CY_MID + (0,))
    halo_layer.putalpha(halo)
    # 只在磁贴内部生效
    halo_layer.putalpha(ImageChops.multiply(halo_layer.getchannel('A'), mask))
    canvas = Image.alpha_composite(tile, halo_layer)

    # --- Z 本体：上亮下蓝的垂直渐变 ---
    zgrad = Image.new('RGB', (size, size), CY_MID)
    gd = ImageDraw.Draw(zgrad)
    y0, y1 = int(size * 0.20), int(size * 0.80)
    for yy in range(y0, y1 + 1):
        t = (yy - y0) / max(1, (y1 - y0))
        c = lerp(CY_TOP, CY_BOT, t ** 1.05)
        gd.line([(0, yy), (size, yy)], fill=c)
    zlayer = zgrad.convert('RGBA')
    zlayer.putalpha(zmask)
    canvas = Image.alpha_composite(canvas, zlayer)

    # --- 高光内描边（顶部一道亮线，模拟玻璃）---
    edge = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    ed = ImageDraw.Draw(edge)
    ed.rounded_rectangle(
        [int(size * 0.012), int(size * 0.012), size - 1 - int(size * 0.012), size - 1 - int(size * 0.012)],
        radius=int(rad * 0.96), outline=(255, 255, 255, 46), width=max(2, int(size * 0.0045)))
    edge.putalpha(ImageChops.multiply(edge.getchannel('A'), mask))
    canvas = Image.alpha_composite(canvas, edge)

    return canvas


def save_png(img, size, name):
    out = img.resize((size, size), Image.LANCZOS)
    p = os.path.join(OUT, name)
    out.save(p, 'PNG', optimize=True)
    print('  ->', name, f'{size}px', f'{len(open(p, "rb").read()) // 1024}KB')
    return out


def make_tray(master, px):
    """托盘小图：16px 只有 256 个像素，任何渐变/发光都会糊成白团。
    这里做「减法」：纯色深底 + 单色粗 Z，不加 halo、不加高光。"""
    size = px * 8
    m = rounded_mask(size, int(size * 0.235))
    tile = Image.new('RGBA', (size, size), (13, 20, 31, 255))
    tile.putalpha(m)

    zmask = Image.new('L', (size, size), 0)
    zd = ImageDraw.Draw(zmask)
    # shrink 略收，让 Z 四周留出呼吸区（托盘只有 16px，贴边会糊）
    for poly in z_polygon(size, shrink=1.16):
        zd.polygon(poly, fill=255)

    # 用明亮的单色青，但避开纯白（纯白在深色任务栏上会糊成方块）
    zl = Image.new('RGBA', (size, size), (150, 245, 255, 0))
    zl.putalpha(zmask)
    canvas = Image.alpha_composite(tile, zl)
    return canvas.resize((px, px), Image.LANCZOS)


def make_lockup(master):
    """横版锁标：图标 + zhulightApk 文字。产出两版：
       lockup-dark.png  —— 深色字，给浅色背景（文档/关于页）
       lockup-light.png —— 白字，给深色背景（启动图/深色状态页）"""
    from PIL import ImageFont
    H = 256
    icon = master.resize((H, H), Image.LANCZOS)
    font_path = 'C:/Windows/Fonts/segoeuib.ttf'
    f = ImageFont.truetype(font_path, int(H * 0.40))
    txt1, txt2 = 'zhulight', 'Apk'
    d0 = ImageDraw.Draw(Image.new('RGBA', (10, 10)))
    w1 = d0.textlength(txt1, font=f)
    w2 = d0.textlength(txt2, font=f)
    pad = int(H * 0.26)
    W = int(H + pad + w1 + w2)
    ACCENT = (26, 170, 220, 255)

    for name, c1 in (('lockup-dark.png', (26, 34, 48, 255)),
                     ('lockup-light.png', (245, 250, 255, 255))):
        canvas = Image.new('RGBA', (W, H), (0, 0, 0, 0))
        canvas.alpha_composite(icon, (0, 0))
        d = ImageDraw.Draw(canvas)
        x = H + pad
        d.text((x, H // 2), txt1, font=f, fill=c1, anchor='lm')
        d.text((x + w1, H // 2), txt2, font=f, fill=ACCENT, anchor='lm')
        canvas.save(os.path.join(OUT, name), 'PNG', optimize=True)
        print('  ->', name, canvas.size)


def main():
    print('渲染主标（%dpx 超采样）…' % S)
    master = build_master()

    master.save(os.path.join(OUT, 'logo-1024.png'), 'PNG', optimize=True)
    for s in (512, 256, 128, 64, 48, 32):
        save_png(master, s, f'logo-{s}.png')

    print('生成托盘图标…')
    for s in (16, 20, 24, 32):
        make_tray(master, s).save(os.path.join(OUT, f'tray-{s}.png'), 'PNG', optimize=True)
        print('  ->', f'tray-{s}.png')

    print('生成多尺寸 ICO…')
    ico_sizes = [(16, 16), (20, 20), (24, 24), (32, 32), (40, 40), (48, 48), (64, 64), (128, 128), (256, 256)]
    master.resize((256, 256), Image.LANCZOS).save(
        os.path.join(OUT, 'appicon.ico'), format='ICO', sizes=ico_sizes)
    print('  -> appicon.ico')

    print('生成横版锁标…')
    make_lockup(master)

    print('生成 favicon / 磁贴…')
    save_png(master, 16, 'logo-16.png')

    print('完成：', OUT)


if __name__ == '__main__':
    main()
