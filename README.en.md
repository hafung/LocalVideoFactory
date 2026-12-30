<div align="center">

<img src="build/icon.png" width="76" alt="FrameSkiff icon">

# FrameSkiff · 帧舟

**Edit a narrated video on your own computer, from a Chinese script, a voice recording or a talking-head clip.**<br>
Use the desktop editor or give Codex or Claude Code a word-level timeline for animation.

[Windows download](https://github.com/hafung/LocalVideoFactory/releases/latest) · [CLI quickstart](#render-your-first-video) · [Example source](examples/code-to-video/README.md) · [简体中文](README.md)

[![CI](https://github.com/hafung/LocalVideoFactory/actions/workflows/ci.yml/badge.svg)](https://github.com/hafung/LocalVideoFactory/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/code-MIT-96e6ba)](LICENSE)
[![CLI](https://img.shields.io/badge/CLI-Windows%20%7C%20macOS%20%7C%20Linux-446ce0)](docs/building.md)

</div>

![A 22-second example showing animation timed to the narration and a storyboard review](docs/demos/code-to-video-demo.gif)

An external agent wrote five custom HTML, SVG and GSAP scenes against FrameSkiff’s narration timeline. FrameSkiff handled local speech synthesis, alignment, snapshots and export. The example includes the edited narration and custom scene code. The token savings figure in the film is illustrative and has not been benchmarked.

[Watch with audio](docs/demos/FrameSkiff_v07_CodeToVideo_1080p.mp4?raw=true) · [Inspect the storyboard](docs/demos/code-to-video-contact-sheet.png) · [Rebuild this film](examples/code-to-video/README.md)

## Try the editor before downloading models

This page covers the source tree. The bundled example and the `frameskiff` alias require v0.7.2 or later. Check the [published installer version](https://github.com/hafung/LocalVideoFactory/releases) first. Older CLI installations use `voxweave`.

1. In the Windows welcome dialog, click **免下载体验**. To open another copy later, choose **历史工程 → 打开免模型示例**.
2. Play the 15.4-second portrait project. Try the whiteboard style (**手绘白板**) or edit a slide title (**编辑图文**).
3. Click **导出 MP4**. Each copy has its own recorded narration, captions and edit history. Generating new speech requires a local model or a compatible TTS service.

![Three editable scenes with a title, list and process diagram](docs/demos/first-project.png)

## Bring your own material

| Input | Workflow | What you can edit |
| --- | --- | --- |
| Script, product screenshots or footage | [Script to video](docs/demos/frameskiff-script.mp4?raw=true) | Narration, captions, scene visuals, camera moves and six packaging styles |
| Talking-head video | [Before and after](docs/demos/frameskiff-talk.mp4?raw=true) | Keep the original voice, shorten pauses, remove or restore sentences, add picture-in-picture and select highlights |
| Voice recording and transcript | [CLI and agent skill](skills/frameskiff-video/SKILL.md) | Animate key phrases, insert custom scenes into footage, inspect frames and batch-render clips |

![Windows editor with script, preview and scene cards](docs/screenshots/studio.png)

Work in 9:16, 16:9 or 1:1. Export MP4, MP3, SRT or ASS, or save the video, cover and post copy together. The talking-head comparison uses synthetic speech with added pauses. [Caption grouping](docs/screenshots/captions.png) · [Audio mixing](docs/screenshots/audio.png) · [Music library](docs/screenshots/music.png)

## Render your first video

Install Node.js 22+, pnpm, FFmpeg with ffprobe, and Chrome or Chromium on Windows, macOS or Linux. The following example uses a bundled voice track and needs no models, API keys or dedicated GPU.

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

Use a new directory for `demo`. Repeat only the last command to render again. From the Windows installation directory you can use `.\resources\cli\frameskiff.cmd` in place of `pnpm frameskiff` without installing Node.js or cloning this repository.

### Three ways to animate the same voice track

| Chapter titles | Product walkthrough | Data graphic |
| --- | --- | --- |
| ![Editorial](docs/demos/editorial-motion.png) | ![Product](docs/demos/tech-showcase.png) | ![Data](docs/demos/data-story.png) |
| `editorial-motion` | `tech-showcase` | `data-story` |

```bash
pnpm frameskiff scaffold --timeline ./work/first/timeline.json --aspect 16:9 --preset tech-showcase --asset ./docs/screenshots/studio.png -o ./work/studio
pnpm frameskiff snapshot ./work/studio --scale 0.5
pnpm frameskiff render ./work/studio -o ./work/studio.mp4
```

Edit the generated HTML, CSS or scene.js directly. Pass multiple local images with repeated `--asset` options. The data preset uses a percentage from the script when available and otherwise displays the scene duration.

To use a recording, run `pnpm frameskiff narrate --script-file ./script.txt --audio ./voice.wav -o ./work/job` and use `./work/job/timeline.json` above. Without SenseVoice, word times are estimated. On macOS, `--system-tts` can replace `--audio ./voice.wav` to use the system voice.

### Work with an agent

Choose the line for your agent. The destination can also be an absolute path in another project.

```bash
pnpm frameskiff skill --install .agents/skills/frameskiff-video
pnpm frameskiff skill --install .claude/skills/frameskiff-video
```

> Use frameskiff-video to turn three product screenshots into a landscape tutorial. Keep the narration and captions in work/first. Show me a contact sheet, check for text overlap and export an MP4.

[Agent instructions](skills/frameskiff-video/SKILL.md) · [CLI protocols](skills/frameskiff-video/references/protocols.md) · [Motion recipes](skills/frameskiff-video/references/motion-recipes.md)

## Local processing and development

The Windows x64 desktop app supports CPU inference. Local speech synthesis and alignment need about **4.8 GB** of model files. Scene planning, semantic search and voice cloning are optional downloads. Performance depends on your hardware and source material.

- Qwen3-TTS, SenseVoice and Silero VAD handle narration and timing. You can configure compatible external TTS, LLM and vision services.
- Qwen, llama.cpp and SQLite support planning and local asset search. HyperFrames, GSAP and FFmpeg handle playback and rendering.
- To work offline, prepare your assets and models, disable external services and select local-only media. External agents and APIs have their own data settings.

Run `pnpm typecheck`, `pnpm test`, `pnpm build` and `pnpm smoke:cli`. [Build guide (Chinese)](docs/building.md) · [Roadmap (Chinese)](docs/short-video-roadmap.zh-CN.md) · [Report an issue](https://github.com/hafung/LocalVideoFactory/issues)

Code is [MIT licensed](LICENSE). See [third-party notices](LICENSES.md) for model, engine, font and asset terms. Obtain permission before cloning a voice and retain required attribution when using third-party media.
