<div align="center">

<img src="build/icon.png" width="88" alt="帧舟图标">

# 帧舟 FrameSkiff · 本地 AI 视频工作台

### 从文案成片，到真人口播精剪。

**6 套成片包装模板 · 动态图文与白板 · 口播画中画精剪 · Agent-First CLI / Code-to-Video · 内置 AI Skill · 自然配音**

把零散的创作工具，串成你电脑里的一条短视频生产线。

[简体中文](README.md) · [English](README.en.md) · [下载 Windows 版](https://github.com/hafung/LocalVideoFactory/releases/latest) · [源码运行](docs/building.md) · [反馈建议](https://github.com/hafung/LocalVideoFactory/issues)

[![CI](https://github.com/hafung/LocalVideoFactory/actions/workflows/ci.yml/badge.svg)](https://github.com/hafung/LocalVideoFactory/actions/workflows/ci.yml)
[![Source](https://img.shields.io/badge/source-v0.7.1-d9ff69?labelColor=17181d)](package.json)
[![Windows](https://img.shields.io/badge/desktop-Windows_x64-0078D4)](docs/building.md)
[![Local AI](https://img.shields.io/badge/inference-local_CPU-6d5efc)](#本地-ai-创作栈)
[![License](https://img.shields.io/badge/code-MIT-blue)](LICENSE)

</div>

**帧舟 FrameSkiff** 是一个开源的本地 AI 视频工作台。输入文案，可以自动配音、对齐字幕、检索素材并剪辑成片。导入真人口播，可以保留原声，整理停顿和字幕，并为重点补画面。核心 AI 在本机 CPU 上运行，无需独立显卡。

> 本文介绍当前源码。已经发布的安装包及其功能见 [GitHub Releases](https://github.com/hafung/LocalVideoFactory/releases/latest)。

## 先看项目演示

### 🤖 Code-to-Video 实机样片（AI Agent 调用帧舟 CLI 全本地生成）

![帧舟 v0.7 Code-to-Video 五幕动效演示（AI Agent 全本地生成）](docs/demos/code-to-video-demo.gif)

> **22 秒 1080p 30fps · 0 独显全本地生成**：配音（Vivian）、SenseVoice 毫秒级词轨对齐、五幕 GSAP/SVG 动态图形、`voxweave snapshot` 九宫格视觉自检迭代与最终 MP4 压制全部由外部 AI Agent 调用帧舟 CLI 在本机完成。
> [观看 1080p 有声成片 MP4](docs/demos/FrameSkiff_v07_CodeToVideo_1080p.mp4?raw=true) · [查看九宫格视觉审片图](docs/demos/code-to-video-contact-sheet.png)

### 🎬 桌面工作台功能演示

https://github.com/user-attachments/assets/723e1f45-4b08-49d9-9ba9-29a704ffc896

| Code-to-Video（AI Agent + CLI） | 文案成片 | 口播精剪前后对照 |
| --- | --- | --- |
| [1080p 有声 MP4](docs/demos/FrameSkiff_v07_CodeToVideo_1080p.mp4?raw=true) · [九宫格审片图](docs/demos/code-to-video-contact-sheet.png) · [动图](docs/demos/code-to-video-demo.gif) | [观看有声 MP4](docs/demos/frameskiff-script.mp4?raw=true) · [封面](docs/demos/frameskiff-script.jpg) · [发布文案](docs/demos/frameskiff-script-post.txt) | [观看有声 MP4](docs/demos/frameskiff-talk.mp4?raw=true) · [封面](docs/demos/frameskiff-talk.jpg) · [发布文案](docs/demos/frameskiff-talk-post.txt) |
| AI Agent 读 `timeline.json` 毫秒踩词写 5 幕 GSAP 动效，截接触表自审后导出。 | 从文案生成旁白和字幕，再更换一个分镜画面。 | 对同一段合成原声缩短长停顿、补字幕和提示卡。 |

[查看播放器、源素材和复现步骤](docs/demos/README.md)

成片生成后，可以在工作台预览，并按分镜卡片调整画面和字幕。

![创作工作台：文案、真实成片预览和分镜卡片](docs/screenshots/studio.png)

## 从文案到成片，一条流水线

顶部可以切换 **文案成片** 和 **口播精剪**，两种模式共用素材库、创作预设与模型设置。**口播精剪**保留本人原声，自动缩短长停顿，并支持**文档式逐句剪除/恢复**与 **AI 文案精剪**（调用外部 OpenAI 兼容 LLM API 或本地模型，按**顺畅自然 / 干货精简 / 极致浓缩**三档及自定义要求智能剪除卡壳重说、啰嗦铺垫与无意义口头语，并自动贴合静音边界下刀，支持单句恢复与一键撤销）；画面侧支持四角卡片/图解/B-roll 叠层与**知识讲解画中画布局**（深蓝科普、温暖白板、极简深黑 3 套主画面主题）；长视频还可通过 **AI 切片** 按发布目的拆出多条 30–90 秒独立高光短片。两个模式都可导出包含 MP4、封面和文案的发布包。[口播功能说明](docs/talking-head.zh-CN.md)

```text
文案 + 可选原始视频 / 实拍素材组
         ↓
AI 理解文案，规划分镜、素材检索词与动态图文卡片
         ↓
本地或外部 TTS 配音 → 声音驱动时间轴 → SenseVoice 字幕对齐
         ↓
原片内容选段 / 本地素材（支持文件夹成组与纯离线）/ 在线素材 / 6 套模板包装
         ↓
词或短语高亮字幕 + 旁白 / 原声 / BGM 三路混音
         ↓
1 秒无损换模板与字幕排版 → 卡片式换画面/改图文/调运镜 → MP4 / MP3 / SRT / ASS
```

## 一个人，也能拥有一条短视频生产线

| 创作环节 | 已有能力 | 帮你省下的工作 |
| --- | --- | --- |
| 🎨 **6 套成片视觉包装模板** | 观点口播、知识科普图文、电商卖点、产品演示、电影叙事、手绘白板（SVG 描边动画）；1 秒无损切换模板、字体、4 档安全区字幕位置（含中下避声明遮挡）与字号，可保存为「我的创作预设」 | 反复套模版、重建整条工程 |
| 🔤 **成片字体库（免费商用 + 本地导入）** | 内置 5 套字族预设，支持在创作设置一键下载 4 款 SIL OFL 免费商用中文字体（得意黑 / 霞鹜文楷 / 思源宋体 / 思源黑体）或导入本地 `.ttf/.otf/.woff2`，文案成片与口播精剪同步生效 | 摆脱单调系统默认字体、规避商用版权风险 |
| 📊 **全模板结构化知识图文卡** | 内置标题卡、大数字、要点列表、左右对比、步骤流程、金句引用 6 种动态图文，全部 6 套模板的任意分镜均支持「编辑图文 / 改为图文卡」并 1 秒刷新预览 | 为科普/干货视频手动做 PPT 或 AE 动效 |
| 🎥 **AI 文案精剪与讲解画中画** | 统一口播文稿工作区，支持 **AI 精剪**（顺畅自然 / 干货精简 / 极致浓缩三档去重说、去啰嗦与语义口头语，自动贴合静音边界、可单句恢复与一键撤销）、文档式逐句剪除、防抖自动保存字幕；预览下方 1 秒切换全屏口播 / 讲解画中画（3 套主题）与真·成片倍速（MP4/SRT/ASS 同步加速），并支持长视频 **AI 切片** | 逐句手工删废话与口误、手动抠画中画、反复保存字幕与调倍速 |
| 🧠 **AI 分镜与多模态识图** | 支持本地 Qwen3.5-4B 或外部 OpenAI 兼容 LLM/VLM/TTS API；素材库支持四宫格拼图 AI 识图（SHA-256 指纹永久缓存）与多模态原片选段 | 逐句想画面、手工给海量本地视频打标签 |
| 📁 **实拍素材组与离线控制** | 按文件夹导入自动成组，支持指定素材组优先命中与「仅使用本地素材」纯离线模式，自动过滤无意义编码名干扰 | 找不到对应拍摄批次、被无关在线素材串场 |
| 🎙️ **自然配音与音色克隆** | Qwen3-TTS 1.7B 本地 CPU 配音、参考音频提取 `.qvoice` 音色，也支持接入兼容 OpenAI 协议的外部 TTS 服务 | 反复录制旁白或被单一声音限制 |
| ⏱️ **声音驱动时间轴** | 用真实旁白时长编排字幕与画面；SenseVoice 字词级对齐，对齐不可用时自动显示估时回退 | 手动对齐口播、字幕和剪点 |
| ✨ **动态字幕与三路混音** | 按词/短语高亮、`|` 手动分组、ASS/SRT 导出；Openverse 免费 CC0/CC BY 配乐 + 旁白/原声/BGM 独立音量与自动压低 | 逐字打轴、找无版权配乐、调人声压低 |
| 🗂️ **卡片式精修与历史工程** | 缩略图分镜卡片支持换画面、改图文、选运镜（自动/轻推/慢拉/平移/静止）；内置历史工程抽屉、新建空白工程与一键清理缓存 | 在多轨时间线上做繁琐替换或手动清缓存 |
| 🤖 **Agent-First CLI & Code-to-Video** | 完整 `voxweave` CLI（`narrate` / `scaffold` / `inject` / `validate` / `snapshot` / `render` / `batch` / `skill`）+ 内置 `frameskiff-video` Agent Skill；输出词级毫秒时间轴 `timeline.json` 与分镜接触表 `contact-sheet.png`，支持纯自由 HTML/SVG/GSAP 大片与混合模式局部注入自定义高光分镜 | 让 Claude Code / Codex / Cursor 等 AI Harness 直接产出音画精准同步、可看图自检的酷炫动效视频 |
| 📦 **多格式交付** | H.264/AAC MP4、旁白/混合音轨 MP3、SRT/ASS、封面与发布文案，画面与字幕同步变速 | 多次转码和分别维护字幕版本 |

智能分镜、本地视觉理解与外部 API 均可在「创作设置」按需配置。[模型说明](docs/building.md#本地模型与运行时)

## 看得见，也改得动

### 预览、分镜、模板与预设，在同一个工作台

先看成片，再按分镜卡片微调。支持 **9:16、16:9、1:1** 画幅；随时 **1 秒无损切换 6 套视觉模板、字幕位置（底部/中下/居中）与字幕字号**，无需重新生成旁白；常用搭配可一键保存为「我的创作预设」。在带缩略图的分镜卡片中，可以直接换画面、调运镜、合并几句共用画面，或在知识科普模板中点击**编辑图文**逐张修改版式与文案。

### 字幕跟着声音走，重点跟着词语亮

![字幕分组编辑界面](docs/screenshots/captions.png)

字幕样式随所选视觉包装模板自动联动（支持观点口播、知识科普、电商卖点、产品演示、电影叙事、手绘白板等 6 套风格）。生成后可以用 `|` 合并或拆分高亮短语，**1 秒刷新字幕预览，无需重新生成视频与旁白**。

### 免费音乐，搜到就能试听和入库

![已从 Openverse 入库的 CC0 音乐与许可信息](docs/screenshots/music.png)

在 **更多设置 → 音轨 → 导入 BGM → 免费音乐** 中搜索音乐。默认仅显示 CC0，支持包含需署名 CC BY 曲目的筛选；作者、来源、许可和署名文本随素材保存。点击“用作配乐”，回到工作台后点“生成视频”应用。

### 让人声清楚，让背景有气氛

![音轨音量与配乐自动压低设置](docs/screenshots/audio.png)

分别控制旁白、原声和 BGM。提供原始视频时，可在生成预览后勾选“保留原视频声音”；原声随选中的原片段剪辑，替换画面时仍可保留。只改音轨时，复用已有旁白和分镜。

截图来自真实 Windows 应用与实际生成的演示工程；[截图及示例素材说明](docs/screenshots/README.md)。

## 三步做出第一条短视频

1. **准备应用和素材。** 按源码指南启动，或下载安装包。用当前源码打包的安装版首次自动准备配音和字幕，也可以导入已有模型。素材库可导入自己的素材，或从 Pixabay 下载后导入。 [源码运行指南](docs/building.md)
2. **输入文案，点“生成视频”。** 原始视频可选；没有原片时，从本地素材、在线素材和动态文字中组织画面。
3. **预览、精修、导出。** 换画面、调字幕、选配乐，应用改动后导出 MP4；需要继续剪辑时，另存旁白、混合音轨和字幕。

## 本地 AI 创作栈

**推理默认在本机，也支持接入外部兼容 API。** 文案理解、原片分析、素材四宫格识图、声音克隆、旁白和字幕对齐均可在本地 CPU 运行；需要更快响应时，可在「创作设置」切换为 OpenAI 兼容的外部 LLM、VLM 或 TTS 服务。准备好本地模型与实拍素材后，开启「仅使用本地素材」即可纯离线完成整条创作流程。

| 组件 | 职责 |
| --- | --- |
| **Qwen3.5-4B + 视觉投影 / llama.cpp** | 文案分镜、知识图文规划、原视频抽帧理解与素材四宫格 AI 识图 |
| **外部 OpenAI 兼容 API（可选）** | 按需替代本地 LLM / VLM / TTS，兼容 OpenAI、DeepSeek、OpenRouter、Ollama 等协议 |
| **Qwen3-TTS 1.7B / 原生 C 引擎** | CPU 本地配音、参考音色提取；支持 INT8、INT4、BF16 |
| **SenseVoice + Silero VAD** | 原声转写、语音分段与字词级字幕对齐 |
| **Qwen3 Embedding 0.6B** | 对素材名称、人工/AI 标签和文字描述做本地语义排序 |
| **HyperFrames + FFmpeg** | 纯 CPU 友好的动态图文/SVG 白板渲染、本地预览、混音与视频导出 |
| **SQLite + Pexels / Pixabay / Coverr / Wikimedia Commons + Openverse** | 本地素材库与文件夹分组索引、在线图视素材、开放授权音乐 |

桌面发行与本地运行脚本面向 **Windows x64**。所有视觉包装模板与动画均采用纯矢量/CSS/SVG 实现，无独显 CPU 亦可流畅预览与导出；耗时和内存需求取决于模型、文案与素材长度。

画面来自原片、本地素材库（支持文件夹自动成组）、在线素材与 6 套动态视觉模板。本地素材默认支持规则标签与人工编辑，启用本地或外部 VLM 后可对视频/图片执行四宫格 AI 识图并基于 SHA-256 指纹永久缓存结果。

## Agent-First CLI 与 Code-to-Video（AI Harness 直接驱动）

除了桌面工作台，帧舟还内置了一套面向外部 AI Harness（Claude Code、Codex、Cursor、Antigravity 等）的 **Code-to-Video 创意闭环 CLI（`voxweave`）与开箱即用 [Agent Skill](skills/frameskiff-video/SKILL.md)**。帧舟负责确定性的重活（免费本地配音、SenseVoice 毫秒级词轨、BGM 人声闪避、无头截帧与稳定 MP4 导出），把视觉创意与动效上限完整交给外部强 LLM：

```bash
# 1. 一键安装内置 Agent Skill（支持 Claude Code / Codex / Cursor 等）
pnpm cli skill --install .claude/skills/frameskiff-video

# 2. 锁定主时钟：本地配音（或 --audio 对齐已有录音）→ 输出 narration.wav + 词级毫秒 timeline.json + edit-plan.json
pnpm cli narrate --script-file ./script.txt --voice vivian --aspect 9:16 -o ./work/job --json

# 3a. 全自由 Code-to-Video：初始化 HTML/CSS/SVG/GSAP 创意工作区（内置 VOXWEAVE.atWord 精准踩点）
pnpm cli scaffold --timeline ./work/job/timeline.json --preset editorial-motion -o ./work/studio --json

# 3b. 混合模式：保留实拍素材与自动字幕，局部注入自定义 HTML/GSAP 高光分镜 + 声明式模板包
pnpm cli inject ./work/job/edit-plan.json --scene scene-001 --html ./hero.html --js ./hero.js --media-dir ./clips --json

# 4. 视觉自检闭环：按分镜自动截高清 PNG + 拼出带时间戳与溢出告警的接触表 contact-sheet.png，AI 看图迭代画质
pnpm cli snapshot ./work/studio --scale 0.5 --json

# 5. 一键导出 1080p MP4（支持 BGM 闪避混音、发布包与 batch.json 批量生产）
pnpm cli render ./work/studio -o ./work/final.mp4 --bgm ./bgm.mp3 --publish-platform douyin --json
```

![voxweave snapshot 自动生成的九宫格分镜审片接触表](docs/demos/code-to-video-contact-sheet.png)

Windows 安装包用户可直接通过 `FrameSkiff.exe --cli` 或 `resources\cli\voxweave.cmd` 调用同一套命令；**macOS / Linux 开发者**只需本机安装 `ffmpeg`（`brew install ffmpeg`）与 Chrome/Chromium，克隆仓库 `pnpm install && pnpm build` 后即可原生运行完整 Code-to-Video CLI（macOS 还支持 `--system-tts` 零下载系统语音试跑，也可搭配 `--external-tts-url` 或 `--audio`）。详见 [构建与 CLI 说明](docs/building.md#cli-code-to-video-创意闭环与-agent-skill) 与 [SKILL.md](skills/frameskiff-video/SKILL.md)。

## 开发与构建

```bash
git clone https://github.com/hafung/LocalVideoFactory.git
cd LocalVideoFactory
pnpm install
pnpm typecheck
pnpm test
pnpm build
```

在 Windows PowerShell 中准备运行时并启动：

```powershell
.\scripts\run-local-windows.ps1
```

模型准备、Windows/WSL 开发、便携包、安装包和完整 CLI 示例见[构建与运行指南](docs/building.md)。CLI 支持脚本化配音、Code-to-Video 创意闭环、混合自定义分镜与批量生产。

[产品方案](docs/product-spec.zh-CN.md) · [开发文档](docs/development.zh-CN.md) · [SenseVoice CLI](tools/sensevoice-cli/README.md) · [依赖与许可证](LICENSES.md)

## 参与这条生产线

欢迎提交使用反馈、演示作品、字幕模板、素材检索优化和性能改进。请在 Issue 中附上应用/源码版本、操作步骤和可复现的日志；涉及私人素材时，可用替代样例复现。

如果你也想把“写完文案之后的那堆活”交给自己的电脑，欢迎 Star、试用和贡献。

## 协议与致谢

应用代码采用 [MIT License](LICENSE)。模型、原生引擎、FFmpeg、字体和其他依赖遵循各自许可，详见 [LICENSES.md](LICENSES.md)。在线素材以各作品的来源和许可为准；CC BY 内容需要适当署名、附许可链接并注明修改。

声音克隆请取得说话人许可，发布内容时遵守适用法律与平台的 AI 标注要求。
