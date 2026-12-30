# FrameSkiff v0.7 · 22 秒 Code-to-Video 工程

[观看原片](../../docs/demos/FrameSkiff_v07_CodeToVideo_1080p.mp4?raw=true) · [分镜审片图](../../docs/demos/code-to-video-contact-sheet.png) · [English](#rebuild-the-film)

这份工程保留了原片剪辑后的 Vivian 旁白、词级时间轴、五幕动效、片中四张缩略图和配乐。重建过程不调用 TTS、SenseVoice 或外部 Agent。片中出现的旧命令 `voxweave` 仍可用。「节省 90%」来自当时的宣传文案，未做基准测试。

在仓库根目录准备 Node.js 22+、pnpm、FFmpeg 和 Chrome / Chromium 后执行以下命令。Windows 安装依赖与 WSL 安装依赖应使用不同的工作目录。

```bash
pnpm install
pnpm build
pnpm demo:v07 ./work/film
pnpm frameskiff validate ./work/film --runtime --json
pnpm frameskiff snapshot ./work/film --scale 0.5 --at 0,2.30,5.74,7.45,10.55,13.04,15.35,19.16,21.58
pnpm frameskiff render ./work/film -o ./work/film.mp4 --fps 30 --quality high
```

`demo:v07` 只写入新目录，避免覆盖修改。脚本从已安装的依赖复制字体、许可证与渲染运行时，根据音频生成波形，绘制山景并把时间轴注入 HTML。请打开生成目录中的文件。

| 编辑位置 | 内容 |
| --- | --- |
| `index.html` | 画面结构、终端命令、品牌信息和内联时间轴 |
| `styles.css` | 颜色、排版与 1920 × 1080 布局 |
| `scene.js` | 五幕入场、SVG 动画、字幕高亮与关键词触发点 |
| `project.json` | 导出时读取的旁白、背景音乐与音量 |
| `assets/` | 剪辑后的录音、原工程的 Sound 配乐 Wake、字体、图标与四张静帧 |

修改动效后重新执行 `snapshot` 和 `render`。第三幕中的四张预览图为静态文件。需要更新时，可执行下列命令，再重新审片。

```bash
pnpm frameskiff snapshot ./work/film -o ./work/film/assets/stills --scale 0.5 --at 2.32,7.45,15.35,21.52 --no-contact-sheet
```

时间轴和关键词与这份讲稿绑定。若修改源文件中的 `timeline.json`，需要同步检查 `scene.js` 的关键词，并重新准备一个新目录。制作其他讲稿请从 [CLI 快速开始](../../README.md#用命令行导出第一条视频) 的 `narrate` 和 `scaffold` 开始。

## Rebuild the film

Run the first command block from the repository root with Node.js 22+, pnpm, FFmpeg and Chrome or Chromium. The preparation step requires a **new** output directory. It loads the pinned runtime and fonts, generates artwork and embeds the timeline in the HTML. The supplied voice track, music and timestamps let you render without downloading speech models or invoking an agent.

Edit the generated HTML, CSS and scene.js, then repeat snapshot and render. The choreography depends on specific words in the original recording. For other scripts use [the CLI quickstart](../../README.en.md#render-your-first-video). The historical token savings claim is illustrative.
