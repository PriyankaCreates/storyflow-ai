# Deterministic Story Pipeline

A research prototype that turns a short story request into a narrated, multi-scene MP4.

The application coordinates five stages:

1. A language model converts the request into a structured storyboard.
2. A text-to-image model creates one keyframe per scene.
3. A text-to-speech model generates scene narration.
4. An image-to-video model animates each keyframe.
5. FFmpeg combines the scene clips and narration into one MP4.

The demo supports four to eight scenes, English narration, two configured speakers, automatic stage progression, bounded retries, media-integrity checks, full-screen image inspection, individual scene-video playback, and local generation history.

## Important status

This is a pipeline and evaluation prototype, not a production-ready generator. The current text-to-image interface creates scenes independently and does not accept an approved character image as conditioning. Strong prompts reduce visual drift but cannot guarantee identical character anatomy, clothing, objects, or art direction across every scene. See [RESEARCH_REPORT.md](RESEARCH_REPORT.md) for findings and production recommendations.

## Requirements

- Node.js 20 or newer
- FFmpeg available on `PATH`, or configured with `FFMPEG_PATH`
- Access to compatible storyboard, image, TTS, and image-to-video endpoints
- A public webhook URL that forwards completed API callbacks to `/webhook`

## Configuration

Copy `.env.example` to `.env` and supply your own values. The server reads `.env` from the folder you start it in; variables already set in your shell take priority. Do not commit `.env`.

The server reads these environment variables:

| Variable | Purpose |
| --- | --- |
| `DEMO_PORT` | Local web-server port; defaults to `7861` |
| `API_BASE_URL` | Default API URL shown in the interface |
| `WEBHOOK_URL` | Public callback URL ending in `/webhook` |
| `FFMPEG_PATH` | FFmpeg executable or absolute binary path |

The API key is entered in the browser and stored only in that tab's session storage. It is removed from job-status responses and is not intentionally written to disk.

## Run locally

PowerShell:

```powershell
$env:API_BASE_URL = "https://your-api.example"
$env:WEBHOOK_URL = "https://your-tunnel.example/webhook"
$env:FFMPEG_PATH = "ffmpeg"
npm start
```

Then open `http://127.0.0.1:7861`.

Or put the same values in `.env` and just run `npm start` (works the same on Windows, macOS and Linux).

The server receives provider callbacks itself at `POST /webhook`. Each callback must be JSON that includes the job's `uid` (or pass it as `?uid=`); it is saved under `outputs/webhook-events/` and the pipeline continues as soon as it arrives. The callback provider must be able to reach that route through your public tunnel:

```text
POST https://your-tunnel.example/webhook
```

For a local tunnel, point it at the server port, for example `ngrok http 7861`, and set `WEBHOOK_URL` to the tunnel address plus `/webhook`. A tunnel address only works while your computer and the tunnel are running, so it is not a permanent public demo link.

## Hosting on Render

`render.yaml` deploys the `Dockerfile` as a free Render web service. In Render, choose **New → Blueprint**, select this repository, and fill in `API_BASE_URL` (and optionally `STORYFLOW_API_KEY` and `ACCESS_CODE`) when asked. `WEBHOOK_URL` is derived from the service address (`RENDER_EXTERNAL_URL`), so no tunnel is needed. Free services sleep when idle, so the first visit after a quiet period can take about a minute.

## Hosting on Hugging Face Spaces

The repository includes a `Dockerfile` (Node 22 + FFmpeg, port 7860) and a Space README in `deploy/huggingface/`.

1. Create a new Space with the **Docker** SDK (Docker Spaces need a Hugging Face PRO plan).
2. Run `sh scripts/build-space.sh` and upload the files from `dist/space/` to the Space (or push them to the Space's git repository).
3. Under **Settings → Variables and secrets**, set `API_BASE_URL`, and optionally `STORYFLOW_API_KEY`, `ACCESS_CODE` and `MAX_RUNS_PER_DAY`.

On a Space, `WEBHOOK_URL` is derived automatically from the Space address, so no tunnel is needed.

### Hosting limits

| Variable | Default | Purpose |
| --- | --- | --- |
| `STORYFLOW_API_KEY` | unset | Server-side key so visitors can try the demo without their own key. It is only ever sent to `API_BASE_URL` |
| `ACCESS_CODE` | unset | Code visitors must enter to use `STORYFLOW_API_KEY` |
| `MAX_RUNS_PER_DAY` | `10` | Daily cap on runs that use `STORYFLOW_API_KEY` (`0` = no cap) |
| `MAX_CONCURRENT_RUNS` | `1` | Runs allowed at the same time |
| `ALLOW_CUSTOM_API_BASE` | `true` locally, `false` in Docker | Whether visitors may point the app at a different API URL |

Without `STORYFLOW_API_KEY`, every visitor must paste their own key, so hosting the demo costs you nothing in API usage.

## Security and repository hygiene

- Never commit API keys, webhook secrets, internal credentials, customer data, or generated private media.
- Generated outputs and common media formats are excluded by `.gitignore`.
- Replace organization-specific endpoint routes before using the project with another provider.
- Review API licensing and company code-ownership rules before making a repository public.
- No open-source license is included because ownership and redistribution permission must be confirmed first.

## Validation

```powershell
npm run check   # JavaScript syntax
npm test        # end-to-end smoke test
```

`npm test` starts the real server against a local mock of the storyboard, image, TTS and image-to-video APIs, delivers callbacks to `/webhook`, and checks that a 4-scene run finishes with a playable final MP4. It needs FFmpeg but no API key or network access, and takes about 30 seconds. Testing real output quality still requires the configured external APIs.

