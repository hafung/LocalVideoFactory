<div align="center">

<img src="build/icon.png" width="88" alt="FrameSkiff icon">

# FrameSkiff · 帧舟

### Make short videos from a script or edit a talking-head recording.

**6 Packaging Templates · Knowledge Slides & Whiteboard · Talking-Head PiP · Agent-First CLI / Code-to-Video · Bundled AI Skill · Local Voice Cloning**

Two local workflows in one desktop app, with a shared media library, saved presets, and CPU-friendly rendering.

[简体中文](README.md) · [English](README.en.md) · [Download for Windows](https://github.com/hafung/LocalVideoFactory/releases/latest) · [Run from source](docs/building.md) · [Issues](https://github.com/hafung/LocalVideoFactory/issues)

[![CI](https://github.com/hafung/LocalVideoFactory/actions/workflows/ci.yml/badge.svg)](https://github.com/hafung/LocalVideoFactory/actions/workflows/ci.yml)
[![Source](https://img.shields.io/badge/source-v0.7.1-d9ff69?labelColor=17181d)](package.json)
[![Windows](https://img.shields.io/badge/desktop-Windows_x64-0078D4)](docs/building.md)
[![Local AI](https://img.shields.io/badge/inference-local_CPU-6d5efc)](#a-local-ai-production-stack)
[![License](https://img.shields.io/badge/code-MIT-blue)](LICENSE)

</div>

**FrameSkiff** is an open-source local AI video workspace. Turn a script into narrated, captioned video with footage selected automatically, or refine a talking-head recording by trimming pauses, editing captions, and adding visuals. Core AI runs locally on your CPU, with no dedicated GPU required.

> This page describes the current source. Check [GitHub Releases](https://github.com/hafung/LocalVideoFactory/releases/latest) for the published installer and its release notes.

## Watch the project demo

https://github.com/user-attachments/assets/723e1f45-4b08-49d9-9ba9-29a704ffc896

| Script to video | Talking-head before and after |
| --- | --- |
| [Play MP4](docs/demos/frameskiff-script.mp4?raw=true) · [Cover](docs/demos/frameskiff-script.jpg) · [Post copy](docs/demos/frameskiff-script-post.txt) | [Play MP4](docs/demos/frameskiff-talk.mp4?raw=true) · [Cover](docs/demos/frameskiff-talk.jpg) · [Post copy](docs/demos/frameskiff-talk-post.txt) |
| Generate narration and captions from a script, then swap one scene’s visual. | Shorten a long pause and add captions to the same sample recording with synthesized speech. |

[Demo player and source material](docs/demos/README.md)

Preview the result in the studio, then adjust footage and captions with scene cards.

![The studio: script, rendered preview, and storyboard cards](docs/screenshots/studio.png)

## A production line, from script to screen

Switch between **Script to Video** and **Talking-Head Studio** at the top—both share your media library, creative presets, and model settings. **Talking-Head Studio** keeps your original voice, tightens long pauses automatically, and offers a unified document-style transcript workspace with **AI Script Polish** (using your configured external OpenAI-compatible LLM API or local Qwen model to cut restarts, rambling repetition, off-topic filler, and meaningless hesitation words across 3 intensities—Smooth, Concise, Highlight—snapped cleanly to acoustic silence boundaries with one-click per-sentence restore or full undo). It also offers corner overlays, a **Knowledge Presenter PiP layout** (3 themes: Midnight Blue, Warm Whiteboard, Obsidian), and **AI Highlight Clips** for slicing long recordings into standalone 30–90s shorts. Both workflows export MP4, cover images, and post copy. [Talking-head guide (ZH)](docs/talking-head.zh-CN.md)

```text
Script + optional source video / local asset folder group
          ↓
Local or external AI storyboarding, search intent & slide planning
          ↓
Local or external TTS → audio-driven timing → SenseVoice caption alignment
          ↓
Source clips / local library (folder groups & offline mode) / stock / 6 visual templates
          ↓
Word or phrase highlights + narration / original audio / BGM mix
          ↓
1-sec lossless template & caption refresh → scene/slide/motion edits → MP4 / MP3 / SRT / ASS
```

## A studio-sized workflow on your own computer

| Capability | What it does |
| --- | --- |
| 🎨 **6 packaging templates & presets** | Editorial Clean, Knowledge Slides, Commerce Hook, Product Showcase, Cinema Minimal, and Paper Whiteboard (SVG stroke animation). Switch templates, fonts, 4 safe caption positions (including lower-middle above platform overlays), and sizes in 1 second, and save Creation Presets. |
| 🔤 **Commercial-safe video font library** | 5 built-in font presets + one-click downloads for 4 SIL OFL open-source CJK fonts (Smiley Sans, LXGW WenKai, Noto Serif SC, Noto Sans SC) + custom local `.ttf/.otf/.woff2` import across both modes. |
| 📊 **Editable Knowledge Slides across all templates** | 6 structured slide layouts (Title Card, Big Stat, Bullet List, Comparison, Process Steps, Quote Callout) editable per scene on any of the 6 templates with 1-second preview refresh. |
| 🎥 **AI Script Polish & Presenter PiP** | Unified transcript workspace with **AI Script Polish** (Smooth / Concise / Highlight modes to cut restarts, rambling, and contextual fillers snapped to silence boundaries with instant per-sentence restore), one-click sentence cutting, debounced auto-save captions, 1-second Fullscreen / Presenter PiP toggle (3 themes), synchronized speed export, and **AI Highlight Clips** for long recordings. |
| 🧠 **Local AI & OpenAI-compatible APIs** | Run Qwen3.5-4B locally on CPU or connect external OpenAI-compatible LLM / VLM / TTS APIs. Supports 2×2 collage AI vision tagging (cached permanently by SHA-256) and multimodal source selection. |
| 📁 **Folder asset groups & offline mode** | Importing a folder automatically creates a media group; prioritize a specific shoot group or enable **Local-only offline mode** to keep projects completely self-contained. |
| 🎙️ **Narration & voice cloning** | Qwen3-TTS 1.7B generates speech locally on CPU with reusable `.qvoice` reference profiles, alongside optional external TTS providers. |
| ⏱️ **Audio-driven timing** | Real narration duration determines scene and caption timing via SenseVoice word alignment, with visible estimated-timing fallback when alignment is unavailable. |
| ✨ **Dynamic captions & 3-bus audio** | Word/phrase highlights, `|` manual grouping, SRT/ASS exports, Openverse CC0/CC BY music search, and automatic background ducking across narration, source audio, and BGM. |
| 🗂️ **Scene cards & project history** | Thumbnail storyboard cards for swapping visuals, editing slides, and picking camera motion (auto/zoom/pan/static); plus a history drawer, new blank project, and one-click cache cleanup. |
| 🤖 **Agent-First CLI & Code-to-Video** | Full `voxweave` CLI (`narrate`, `scaffold`, `inject`, `validate`, `snapshot`, `render`, `batch`, `skill`) + bundled `frameskiff-video` Agent Skill. Emits word-level `timeline.json` and visual storyboard `contact-sheet.png` for self-review, supporting both full custom HTML/SVG/GSAP compositions and Hybrid custom hero scenes inside standard `EditPlan` videos. |
| 📦 **Deliverable exports** | H.264/AAC MP4, narration/mixed MP3, SRT, ASS, covers, and post copy; output speed applies consistently to video, audio, and captions. |

Local models and optional external APIs can be configured on demand in Creative Settings. See [model setup](docs/building.md#本地模型与运行时).

## Preview it. Shape it. Ship it.

### Script, preview, templates, and presets in one workspace

Create in **9:16, 16:9, or 1:1**, inspect the result, and refine only the scenes that need attention. Switch across all **6 packaging templates, caption positions, and caption sizes in 1 second** without re-synthesizing narration, and save your favorite combinations as **Creation Presets**. Storyboard cards with thumbnails let you swap visuals, pick camera motion, merge adjacent sentences, or click **Edit Slide** on Knowledge Slide cards.

### Captions with a sense of rhythm

![Caption phrase grouping](docs/screenshots/captions.png)

Caption typography adapts automatically to your chosen visual template. Highlight words or phrases and use `|` to adjust groups after generation—**refreshing the caption preview in 1 second without regenerating narration or video**.

### Discover music without leaving the project

![Downloaded Openverse music with its CC0 license and source](docs/screenshots/music.png)

Open **更多设置 → 音轨 → 导入 BGM → 免费音乐** in the current Chinese-language UI. Search, listen, and download—or select **用作配乐** to choose the track as BGM. Press **生成视频** to apply your audio changes.

### Keep the voice clear and the atmosphere alive

![Audio mixing and ducking controls](docs/screenshots/audio.png)

Adjust narration, original audio, and music independently. For source-video projects, enable **保留原视频声音** after a preview exists. Source audio follows selected source segments and can remain when their visuals are replaced. Audio-only changes reuse existing narration and scene choices.

Screenshots were captured from the real Windows application and a generated demo project. [Screenshot and sample-media notes](docs/screenshots/README.md).

## Make your first video

1. **Prepare the app and media.** The installer built from current source prepares narration and caption models on first launch and can reuse locally downloaded models. Both workflows share the media library and settings in the top bar. [Build and run guide](docs/building.md)
2. **Write a script and generate.** A source video is optional. The app can assemble local media, online assets, and motion typography.
3. **Preview, refine, and export.** Replace visuals, adjust captions, select music, apply changes, and export MP4 or separate audio/subtitle files.

## A local AI production stack

**Local-first inference, with optional external APIs.** Script understanding, source analysis, 2×2 collage library vision tagging, voice cloning, narration, and alignment can all run locally on your CPU. When you want faster cloud responses, Creative Settings lets you connect OpenAI-compatible external LLM, VLM, or TTS endpoints. Once local models and assets are ready, enable **Local-only mode** to run the entire workflow offline.

| Component | Role |
| --- | --- |
| **Qwen3.5-4B + vision projector / llama.cpp** | Storyboarding, Knowledge Slide planning, source-video understanding, and 2×2 collage vision tagging |
| **External OpenAI-compatible APIs (optional)** | Drop-in LLM / VLM / TTS endpoints (OpenAI, DeepSeek, OpenRouter, Ollama, etc.) |
| **Qwen3-TTS 1.7B / native C runtime** | CPU narration and reference-voice extraction; INT8, INT4, and BF16 support |
| **SenseVoice + Silero VAD** | Source transcription, speech segmentation, and word-level caption alignment |
| **Qwen3 Embedding 0.6B** | Local semantic ranking across media names, manual/AI tags, and descriptions |
| **HyperFrames + FFmpeg** | CPU-friendly vector/CSS/SVG rendering, preview, audio mixing, and video export |
| **SQLite + Pexels / Pixabay / Coverr / Wikimedia Commons + Openverse** | Local media & folder-group indexing, online stock visuals, and openly licensed music |

Current desktop distribution and launch scripts target **Windows x64**. All packaging templates and animations use lightweight vector/CSS/SVG rendering so CPU-only machines stay responsive during preview and export.

Visuals come from source footage, local media libraries (with automatic folder grouping), online stock, and 6 motion packaging templates. Library items support rule-based and manual tags out of the box, plus optional 2×2 collage VLM tagging cached permanently by SHA-256 hash.

## Agent-First CLI & Code-to-Video (Built for AI Harnesses)

Beyond the desktop studio, FrameSkiff ships an **Agent-First CLI (`voxweave`) and bundled [Agent Skill](skills/frameskiff-video/SKILL.md)** designed for Claude Code, Codex, Cursor, Antigravity, and other coding agents. FrameSkiff handles deterministic local narration, SenseVoice millisecond word alignment, BGM ducking, headless visual snapshots, and H.264/AAC MP4 export—while your AI agent directs bespoke HTML/CSS/SVG/GSAP visuals:

```bash
# 1. Install the bundled Code-to-Video Skill into your AI harness
pnpm cli skill --install .claude/skills/frameskiff-video

# 2. Lock the audio master clock + word-level timeline.json (local TTS, external TTS, or --audio)
pnpm cli narrate --script-file ./script.txt --voice vivian --aspect 9:16 -o ./work/job --json

# 3a. Pure Code-to-Video: scaffold an editable HTML/CSS/SVG/GSAP studio with VOXWEAVE.atWord() sync
pnpm cli scaffold --timeline ./work/job/timeline.json --preset editorial-motion -o ./work/studio --json

# 3b. Hybrid Mode: inject custom HTML/GSAP hero scenes into edit-plan.json + match local clips folder
pnpm cli inject ./work/job/edit-plan.json --scene scene-001 --html ./hero.html --js ./hero.js --media-dir ./clips --json

# 4. Visual self-review loop: capture PNG keyframes + labeled contact-sheet.png with overflow audits
pnpm cli snapshot ./work/studio --scale 0.5 --json

# 5. Export 1080p MP4 (with optional BGM ducking, publish bundle, or batch.json multi-variant runs)
pnpm cli render ./work/studio -o ./work/final.mp4 --bgm ./bgm.mp3 --publish-platform douyin --json
```

Windows installer users can invoke the exact same commands via `FrameSkiff.exe --cli` or `resources\cli\voxweave.cmd`. **macOS & Linux developers** can run the full Code-to-Video CLI & Agent Skill natively with `ffmpeg` (`brew install ffmpeg`) + Chrome/Chromium (`pnpm install && pnpm build`); on macOS you can even pass `--system-tts` for zero-download speech drafts alongside `--external-tts-url` or `--audio`. See [SKILL.md](skills/frameskiff-video/SKILL.md) and the [build & CLI guide](docs/building.md).

## Develop and build

```bash
git clone https://github.com/hafung/LocalVideoFactory.git
cd LocalVideoFactory
pnpm install
pnpm typecheck
pnpm test
pnpm build
```

Run the current application from Windows PowerShell after preparing its resources:

```powershell
.\scripts\run-local-windows.ps1
```

See the [build and run guide](docs/building.md) for model setup, Windows/WSL development, installers, portable builds, and the full Code-to-Video & batch CLI.

[Product specification](docs/product-spec.zh-CN.md) · [Development notes](docs/development.zh-CN.md) · [SenseVoice CLI](tools/sensevoice-cli/README.md) · [Dependency licenses](LICENSES.md)

## Contribute to the production line

Bring your bug reports, example projects, caption templates, retrieval improvements, and performance findings. Include a version, reproduction steps, and relevant logs in an Issue. Use substitute media when a project contains private material.

If you'd like your own computer to handle the work after writing the script, try it, star it, and help build it.

## License and acknowledgements

Application code uses the [MIT License](LICENSE). Models, the native engine, FFmpeg, fonts, and other dependencies retain their own licenses; see [LICENSES.md](LICENSES.md). Online assets follow their source licenses. CC BY requires appropriate attribution, a license link, and an indication of changes.

Obtain the speaker's permission before cloning a voice, and follow applicable laws and platform AI disclosure rules when publishing.
