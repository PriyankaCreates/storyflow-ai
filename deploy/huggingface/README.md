---
title: Storyflow AI
emoji: 🎬
colorFrom: blue
colorTo: indigo
sdk: docker
app_port: 7860
pinned: false
short_description: Turn a story idea into a narrated multi-scene video
---

# Storyflow AI

Turns a short story request into a narrated, multi-scene MP4: storyboard planning, one keyframe per scene, narration, image-to-video, and FFmpeg assembly.

Source code: https://github.com/PriyankaCreates/storyflow-ai

Visitors can paste their own API key. If the Space owner sets `STORYFLOW_API_KEY`, visitors can also use the hosted demo without a key, within the limits below.

## Space settings

Add these under **Settings → Variables and secrets**:

| Name | Type | Required | Purpose |
| --- | --- | --- | --- |
| `API_BASE_URL` | Variable | Yes | Base URL of the storyboard, image, TTS and image-to-video API |
| `STORYFLOW_API_KEY` | Secret | No | Lets visitors run the demo without their own key. Leave unset so every visitor must bring a key |
| `ACCESS_CODE` | Secret | No | Visitors must enter this code to use `STORYFLOW_API_KEY` |
| `MAX_RUNS_PER_DAY` | Variable | No | Daily cap on runs that use `STORYFLOW_API_KEY` (default 10; 0 = no cap) |
| `MAX_CONCURRENT_RUNS` | Variable | No | Runs allowed at the same time (default 1) |

`WEBHOOK_URL` is set automatically from the Space address (`https://<space-host>/webhook`). Generated videos live on the Space's temporary disk and are cleared when it restarts.
