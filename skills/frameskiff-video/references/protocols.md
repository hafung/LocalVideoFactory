# FrameSkiff CLI Protocols Reference

## 1. `timeline.json` (Output of `frameskiff narrate`)
```json
{
  "schemaVersion": 1,
  "projectId": "uuid",
  "script": "完整旁白文案",
  "voiceId": "vivian",
  "language": "Chinese",
  "alignmentSource": "sensevoice",
  "audioPath": "/abs/path/narration.wav",
  "durationMs": 14200,
  "durationSec": 14.2,
  "canvas": { "width": 1080, "height": 1920, "fps": 30 },
  "scenes": [
    {
      "id": "scene-001",
      "index": 0,
      "startMs": 0,
      "endMs": 3600,
      "durationMs": 3600,
      "startSec": 0,
      "endSec": 3.6,
      "durationSec": 3.6,
      "script": "第一句旁白。",
      "keywords": ["关键词"],
      "visualType": "kinetic-text",
      "cues": [
        {
          "id": "cue-001",
          "sceneId": "scene-001",
          "text": "第一句旁白。",
          "startSec": 0.04,
          "endSec": 3.42,
          "words": [
            { "text": "第一句", "startMs": 40, "endMs": 820, "startSec": 0.04, "endSec": 0.82, "source": "aligned" }
          ]
        }
      ]
    }
  ],
  "beats": [
    { "timeMs": 0, "timeSec": 0, "kind": "scene-start", "label": "Scene 1: ...", "sceneId": "scene-001" }
  ]
}
```

## 2. Hybrid Scene Patch (`--patch scenes-patch.json`)
Inject multiple bespoke HTML/CSS/GSAP scenes into `edit-plan.json` in one command:
```json
{
  "schemaVersion": 1,
  "scenes": [
    {
      "scene": "scene-001",
      "customHtml": {
        "htmlFile": "./scenes/hero.html",
        "css": ".hero { display:grid; place-items:center; width:100%; height:100%; }",
        "script": "tl.fromTo(root.querySelector('h1'), {autoAlpha:0,y:24}, {autoAlpha:1,y:0,duration:0.4}, 0.1);",
        "hideCaptions": true,
        "hideChrome": false,
        "assets": {
          "logo": "./brand/logo.png"
        }
      }
    }
  ]
}
```
- In `html` / `css` / `script`, reference custom assets with `{{asset:logo}}` (automatically materialized into `./assets/...`).
- `htmlFile` may be either an HTML fragment OR a full HTML document (`<style>`, `<body>`, and inline `<script>` are automatically extracted!).

## 3. Declarative Template Pack (`--template-pack ./my-pack`)
Create `./my-pack/template.json` (+ optional `style.css`):
```json
{
  "schemaVersion": 1,
  "id": "brand-neon",
  "name": "品牌科技暗黑包",
  "baseTemplate": "editorial-clean",
  "accent": "#56e3ff",
  "surface": "#070b14",
  "captionStyle": "opinion-clean",
  "captionPosition": "bottom",
  "captionSize": "standard",
  "chrome": {
    "hookBanner": true,
    "cornerBadge": true,
    "progressBar": true,
    "progressPosition": "top"
  },
  "cssFile": "./style.css"
}
```

## 4. Batch Manifest (`frameskiff batch batch.json -o ./batch-out`)
```json
{
  "schemaVersion": 1,
  "defaults": {
    "voiceId": "vivian",
    "aspectRatio": "9:16",
    "templateId": "editorial-clean",
    "mediaDir": "./clips",
    "bgmPath": "./music/upbeat.mp3",
    "bgmVolume": 0.13,
    "fps": 30,
    "quality": "standard",
    "publish": { "platform": "douyin" }
  },
  "jobs": [
    {
      "id": "angle-speed",
      "title": "30秒看懂离线剪辑提速",
      "script": "剪一条口播视频为什么要等半小时？帧舟全流程本机运行，零上传更安心。",
      "customScenes": [
        {
          "scene": 0,
          "customHtml": { "htmlFile": "./scenes/speed-hook.html", "hideCaptions": true }
        }
      ]
    },
    {
      "id": "angle-privacy",
      "title": "本地离线隐私安全",
      "scriptFile": "./scripts/privacy.txt",
      "templateId": "knowledge-slides"
    }
  ]
}
```
