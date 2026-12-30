<div align="center">

<img src="build/icon.png" width="76" alt="帧舟图标">

# 帧舟 FrameSkiff

**在本机把中文文案、录音或口播剪成视频。**<br>
用桌面工作台逐镜调整，也可以让 Codex、Claude Code 按旁白时间轴编排动效。

[下载 Windows 版](https://github.com/hafung/LocalVideoFactory/releases/latest) · [试跑 CLI](#用命令行导出第一条视频) · [样片工程](examples/code-to-video/README.md) · [English](README.en.md)

[![CI](https://github.com/hafung/LocalVideoFactory/actions/workflows/ci.yml/badge.svg)](https://github.com/hafung/LocalVideoFactory/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/code-MIT-96e6ba)](LICENSE)
[![CLI](https://img.shields.io/badge/CLI-Windows%20%7C%20macOS%20%7C%20Linux-446ce0)](docs/building.md)

</div>

![帧舟 22 秒样片，展示逐词动效、代码工作区和审片过程](docs/demos/code-to-video-demo.gif)

**这条 22 秒样片怎么做的？** 外部 Agent 根据帧舟生成的时间轴编写五幕 HTML、SVG 和 GSAP 动画，帧舟负责本地配音、字幕对齐、截帧和导出。工程保留了定制动效和剪辑后的旁白。片中的 Token 节省比例是演示文案，未做基准测试。

[看有声 MP4](docs/demos/FrameSkiff_v07_CodeToVideo_1080p.mp4?raw=true) · [看分镜审片图](docs/demos/code-to-video-contact-sheet.png) · [在本机重新导出](examples/code-to-video/README.md)

## 先试剪，再决定是否下载模型

以下介绍当前源码。**免模型示例和 `frameskiff` 命令从 v0.7.2 开始提供**，请先核对[已发布安装包的版本](https://github.com/hafung/LocalVideoFactory/releases)。旧版 CLI 可继续使用 `voxweave`。

1. 打开 Windows 工作台，在欢迎窗口选 **免下载体验**。也可以从「历史工程 → 打开免模型示例」进入。
2. 播放内置的 15.4 秒竖屏工程，切换「手绘白板」，或在分镜卡片点「编辑图文」改标题。
3. 点击 **导出 MP4**。示例自带合成旁白和字幕，每次打开都会新建独立工程。更改文案后重新配音需要本地模型或兼容的 TTS 服务。

![免模型示例的标题、要点和步骤三段分镜](docs/demos/first-project.png)

## 制作自己的视频

| 手头有什么 | 从哪里开始 | 可以做什么 |
| --- | --- | --- |
| 文案、产品截图、实拍素材 | [文案成片样片](docs/demos/frameskiff-script.mp4?raw=true) | 生成旁白和字幕，自动编排画面，换素材、改图文、切换六种包装风格 |
| 讲解或口播录像 | [口播精剪](docs/talking-head.zh-CN.md) · [剪前剪后对比](docs/demos/frameskiff-talk.mp4?raw=true) | 保留原声，压缩停顿，像改文档一样逐句剪除、恢复，提取精彩片段 |
| 录音和对应文稿、技术教程 | [CLI 与 Agent Skill](skills/frameskiff-video/SKILL.md) | 按词轨编排动画，为实拍视频插入局部动效，截帧检查后批量导出 |

![帧舟桌面工作台，左侧输入文案，中间预览，右侧逐镜调整](docs/screenshots/studio.png)

可选 9:16、16:9、1:1，导出 MP4、MP3、SRT、ASS，或一次保存视频、封面与发布文案。[更多样片和录制说明](docs/demos/README.md) · [字幕分组](docs/screenshots/captions.png) · [混音](docs/screenshots/audio.png) · [音乐素材](docs/screenshots/music.png)

## 用命令行导出第一条视频

在 Windows、macOS 或 Linux 准备 Node.js 22+、pnpm、FFmpeg（含 ffprobe）和 Chrome / Chromium。以下命令使用内置录音，不需要模型、API Key 或独立显卡。

```bash
git clone https://github.com/hafung/LocalVideoFactory.git
cd LocalVideoFactory
pnpm install
pnpm build
pnpm frameskiff doctor
pnpm frameskiff demo -o ./work/first
pnpm frameskiff snapshot ./work/first/edit-plan.json --scale 0.5
pnpm frameskiff render ./work/first/edit-plan.json -o ./work/first.mp4
```

`demo` 要求使用新目录。再次导出可直接运行最后一行。Windows 安装版可在安装目录用 `.\resources\cli\frameskiff.cmd` 替代 `pnpm frameskiff`，无需克隆仓库或安装 Node.js。

### 在同一段旁白上试三种动效

| 章节排版 | 产品演示 | 数据图解 |
| --- | --- | --- |
| ![章节排版](docs/demos/editorial-motion.png) | ![产品演示](docs/demos/tech-showcase.png) | ![数据图解](docs/demos/data-story.png) |
| `editorial-motion` | `tech-showcase` | `data-story` |

```bash
pnpm frameskiff scaffold --timeline ./work/first/timeline.json --aspect 16:9 --preset tech-showcase --asset ./docs/screenshots/studio.png -o ./work/studio
pnpm frameskiff snapshot ./work/studio --scale 0.5
pnpm frameskiff render ./work/studio -o ./work/studio.mp4
```

可直接修改生成的 `index.html`、`styles.css`、`scene.js`。要用自己的录音，先用 `narrate --script-file ./script.txt --audio ./voice.wav -o ./work/job`，再将上面的时间轴改为 `./work/job/timeline.json`。没有 SenseVoice 时使用估算词时。

### 让 Agent 接手动效

在目标项目里安装 [frameskiff-video](skills/frameskiff-video/SKILL.md)，按使用的工具选择一行。也可以把目标换成其他项目的绝对路径。

```bash
pnpm frameskiff skill --install .agents/skills/frameskiff-video
pnpm frameskiff skill --install .claude/skills/frameskiff-video
```

可以用下面的任务试跑。

> 使用 frameskiff-video，保留 work/first 的声音和字幕，用三张软件截图制作横屏教程。先给我看各分镜截图，检查字幕遮挡，再导出 MP4。

[构建、API 和批处理指南](docs/building.md) · [CLI 协议](skills/frameskiff-video/references/protocols.md) · [动画示例](skills/frameskiff-video/references/motion-recipes.md)

## 本地运行与隐私

桌面版面向 Windows x64。本地推理支持 CPU，速度和内存需求取决于设备与视频长度。完整的本地配音和字幕基础模型约 **4.8 GB**，可更换保存位置、选择下载源或导入已有模型。智能分镜、语义检索、音色克隆按需准备。[模型与运行时](docs/building.md#本地模型与运行时)

- **声音与字幕**使用 Qwen3-TTS、SenseVoice 和 Silero VAD。可接入 OpenAI 兼容的 TTS、LLM 和视觉服务。
- **分镜与素材**使用 Qwen、llama.cpp、SQLite 和本地文件夹索引，可选在线图片、视频和 Openverse 音乐。
- **预览与输出**使用 HyperFrames、GSAP 和 FFmpeg。要离线制作，请提前准备模型和素材，选择「仅使用本地素材」，关闭外部服务。外部 Agent 和 API 的数据处理取决于各自配置。

## 开发与反馈

`pnpm typecheck` · `pnpm test` · `pnpm build` · `pnpm smoke:cli`

[迭代路线图](docs/short-video-roadmap.zh-CN.md) · [开发文档](docs/development.zh-CN.md) · [报告问题或分享作品](https://github.com/hafung/LocalVideoFactory/issues)

反馈时请注明版本、系统、输入类型和遇到问题的步骤。私人录音或视频可以用替代素材复现。

应用代码采用 [MIT](LICENSE)。模型、引擎、字体、素材等遵循[各自许可](LICENSES.md)。克隆音色前请取得说话人许可，使用需署名的素材时请保留来源和署名。
