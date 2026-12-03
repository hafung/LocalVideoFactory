import { z } from 'zod';

export const VideoFontIdSchema = z.string().trim().min(1).max(120);
export type VideoFontId = z.infer<typeof VideoFontIdSchema>;

export interface BuiltinFontPreset {
  id: string;
  name: string;
  description: string;
  companionOflId?: string;
  cssFallback: string;
  assFontName: string;
  weight?: number;
}

export interface DownloadableOflFont {
  id: string;
  name: string;
  description: string;
  license: string;
  sizeHint: string;
  filename: string;
  assFontName: string;
  urls: readonly string[];
  zipEntryPattern?: string;
}

export interface VideoFontItem {
  id: string;
  name: string;
  category: 'preset' | 'ofl' | 'custom';
  description: string;
  license: string;
  installed: boolean;
  sizeHint?: string;
}

export interface ResolvedVideoFont {
  id: string;
  cssFontFamily: string;
  assFontName: string;
  fontFilePath?: string;
  fontFormat?: 'truetype' | 'opentype' | 'woff2';
  weight?: number;
}

export const BUILTIN_FONT_PRESETS: readonly BuiltinFontPreset[] = [
  {
    id: 'default',
    name: '现代黑体（默认）',
    description: '清晰现代的无衬线风格；安装思源黑体后自动升级。',
    companionOflId: 'noto-sans-sc',
    cssFallback: '"HarmonyOS Sans SC","PingFang SC","Microsoft YaHei UI","Noto Sans CJK SC","Segoe UI",sans-serif',
    assFontName: 'Microsoft YaHei'
  },
  {
    id: 'bold-impact',
    name: '粗黑冲击',
    description: '高张力大标题与强调字幕；安装得意黑后自动升级。',
    companionOflId: 'smiley-sans',
    cssFallback: '"Smiley Sans","Alibaba PuHuiTi 3.0","SimHei","Microsoft YaHei",sans-serif',
    assFontName: 'SimHei',
    weight: 900
  },
  {
    id: 'serif-editorial',
    name: '人文宋体',
    description: '知识科普、电影叙事与金句卡片质感；安装思源宋体后自动升级。',
    companionOflId: 'noto-serif-sc',
    cssFallback: '"Noto Serif CJK SC","Source Han Serif SC","Songti SC","STSong","SimSun",serif',
    assFontName: 'SimSun'
  },
  {
    id: 'handwriting',
    name: '手写楷体',
    description: '搭配手绘白板与温暖白板极佳；安装霞鹜文楷后自动升级。',
    companionOflId: 'lxgw-wenkai',
    cssFallback: '"LXGW WenKai","Kaiti SC","KaiTi","STKaiti","FangSong",serif',
    assFontName: 'KaiTi'
  },
  {
    id: 'rounded-soft',
    name: '圆润亲和',
    description: '轻松种草、生活记录与柔和口播风格。',
    cssFallback: '"YouYuan","Hiragino Maru Gothic ProN","PingFang SC","Microsoft YaHei UI",sans-serif',
    assFontName: 'YouYuan'
  }
];

export const DOWNLOADABLE_OFL_FONTS: readonly DownloadableOflFont[] = [
  {
    id: 'smiley-sans',
    name: '得意黑 Smiley Sans',
    description: '短视频爆款斜黑体，标题和强调字幕辨识度极高（~2 MB）。',
    license: 'SIL OFL 1.1（免费商用）',
    sizeHint: '2 MB',
    filename: 'SmileySans-Oblique.ttf',
    assFontName: 'Smiley Sans',
    urls: [
      'https://github.com/atelier-anchor/smiley-sans/releases/download/v2.0.1/smiley-sans-v2.0.1.zip',
      'https://ghfast.top/https://github.com/atelier-anchor/smiley-sans/releases/download/v2.0.1/smiley-sans-v2.0.1.zip'
    ],
    zipEntryPattern: 'SmileySans-Oblique.ttf'
  },
  {
    id: 'lxgw-wenkai',
    name: '霞鹜文楷 Bold',
    description: '温润清雅的手写楷体，知识科普与白板模板绝配（~11 MB）。',
    license: 'SIL OFL 1.1（免费商用）',
    sizeHint: '11 MB',
    filename: 'LXGWWenKai-Bold.ttf',
    assFontName: 'LXGW WenKai',
    urls: [
      'https://github.com/lxgw/LxgwWenKai/releases/latest/download/LXGWWenKai-Bold.ttf',
      'https://ghfast.top/https://github.com/lxgw/LxgwWenKai/releases/latest/download/LXGWWenKai-Bold.ttf'
    ]
  },
  {
    id: 'noto-serif-sc',
    name: '思源宋体 Bold',
    description: 'Google × Adobe 开源人文宋体，电影叙事与深度观点质感（~16 MB）。',
    license: 'SIL OFL 1.1（免费商用）',
    sizeHint: '16 MB',
    filename: 'NotoSerifCJKsc-Bold.otf',
    assFontName: 'Noto Serif CJK SC',
    urls: [
      'https://cdn.jsdelivr.net/gh/notofonts/noto-cjk@main/Serif/OTF/SimplifiedChinese/NotoSerifCJKsc-Bold.otf',
      'https://github.com/notofonts/noto-cjk/raw/main/Serif/OTF/SimplifiedChinese/NotoSerifCJKsc-Bold.otf'
    ]
  },
  {
    id: 'noto-sans-sc',
    name: '思源黑体 Bold',
    description: '现代均衡的无衬线黑体，替代系统默认微软雅黑（~15 MB）。',
    license: 'SIL OFL 1.1（免费商用）',
    sizeHint: '15 MB',
    filename: 'NotoSansCJKsc-Bold.otf',
    assFontName: 'Noto Sans CJK SC',
    urls: [
      'https://cdn.jsdelivr.net/gh/notofonts/noto-cjk@main/Sans/OTF/SimplifiedChinese/NotoSansCJKsc-Bold.otf',
      'https://github.com/notofonts/noto-cjk/raw/main/Sans/OTF/SimplifiedChinese/NotoSansCJKsc-Bold.otf'
    ]
  }
];

export function fontFormatFromPath(filePath: string): 'truetype' | 'opentype' | 'woff2' {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.otf')) return 'opentype';
  if (lower.endsWith('.woff2')) return 'woff2';
  return 'truetype';
}

export function defaultResolvedVideoFont(fontId?: string): ResolvedVideoFont {
  const preset = BUILTIN_FONT_PRESETS.find(item => item.id === fontId) ?? BUILTIN_FONT_PRESETS[0];
  return {
    id: preset.id,
    cssFontFamily: preset.cssFallback,
    assFontName: preset.assFontName,
    weight: preset.weight
  };
}
