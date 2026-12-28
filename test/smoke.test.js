// End-to-end smoke test: runs the real server against a local mock of the
// storyboard, image, TTS and image-to-video APIs (no API key or network needed).
// Requires FFmpeg on PATH (or FFMPEG_PATH), the same as the app itself.
const test = require("node:test");
const assert = require("node:assert");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
const serverFile = path.join(__dirname, "..", "server.js");

function freePort() {
  return new Promise((resolve) => {
    const s = http.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}
function run(args) {
  const r = spawnSync(ffmpeg, ["-y", "-hide_banner", "-loglevel", "error", ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr}`);
}
function postJson(url, body) {
  return fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

const cast = ["Tilly", "Hector"];
const plan = {
  story_title: "The Patient Racer",
  story_summary: "A tortoise beats a boastful hare.",
  cast: cast.map((name) => ({ name, instance_count: 1 })),
  character_bible: "Tilly: a small green tortoise with one domed shell and four short legs. Hector: a tall grey hare with two long ears and four legs.",
  visual_style: "Soft 3D storybook animation.",
  environment_bible: "A sunny meadow with one dirt track and an oak tree at the finish line.",
  scenes: [
    { title: "The challenge", story_action: "Hector boasts beside the starting line while Tilly listens calmly", narration: "Hector boasted. Tilly accepted the race.", visible_characters: cast, required_visible_objects: ["starting line"] },
    { title: "The nap", story_action: "Hector sleeps under a shady bush far ahead on the track", narration: "Hector ran ahead. Then he fell asleep.", visible_characters: ["Hector"], required_visible_objects: ["bush"] },
    { title: "Steady steps", story_action: "Tilly plods past the sleeping hare across warm pebbles", narration: "Tilly kept walking. She passed him quietly.", visible_characters: cast, required_visible_objects: ["pebbles"] },
    { title: "The finish", story_action: "Tilly crosses the ribbon under the oak tree and smiles", narration: "Tilly reached the oak first. Slow and steady won.", visible_characters: cast, required_visible_objects: ["ribbon", "oak tree"] },
  ],
};

test("pipeline produces a final MP4 against mock APIs", { timeout: 180000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "storyflow-smoke-"));
  const media = path.join(tmp, "media");
  fs.mkdirSync(media);
  run(["-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=1", "-frames:v", "1", "-q:v", "2", path.join(media, "image.jpg")]);
  run(["-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-b:a", "128k", path.join(media, "audio.mp3")]);
  run(["-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=24", "-t", "5", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "veryfast", path.join(media, "video.mp4")]);

  const [mockPort, appPort] = await Promise.all([freePort(), freePort()]);
  const calls = [];
  const mock = http.createServer((req, res) => {
    if (req.method === "GET" && req.url.startsWith("/media/")) {
      const file = path.join(media, path.basename(req.url));
      res.writeHead(200); return fs.createReadStream(file).pipe(res);
    }
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const { input } = JSON.parse(body);
      calls.push({ path: req.url, auth: req.headers.authorization });
      if (req.url.includes("vllm_gemma4")) { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ output: JSON.stringify(plan) })); }
      const file = req.url.includes("prompt2image") ? "image.jpg" : req.url.includes("tts") ? "audio.mp3" : "video.mp4";
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "queued", uid: input.uid }));
      setTimeout(() => postJson(input.webhook_url, { uid: input.uid, code: 200, status: true, output_url: `http://127.0.0.1:${mockPort}/media/${file}` }).catch(() => {}), 100);
    });
  }).listen(mockPort, "127.0.0.1");
  t.after(() => mock.close());

  const app = spawn(process.execPath, [serverFile], {
    cwd: tmp,
    env: { ...process.env, DEMO_PORT: String(appPort), WEBHOOK_URL: `http://127.0.0.1:${appPort}/webhook`, API_BASE_URL: `http://127.0.0.1:${mockPort}`, FFMPEG_PATH: ffmpeg },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  app.stdout.on("data", (d) => (logs += d)); app.stderr.on("data", (d) => (logs += d));
  t.after(() => app.kill());
  const base = `http://127.0.0.1:${appPort}`;
  for (let i = 0; i < 50; i++) { try { await fetch(base + "/"); break; } catch { await new Promise((r) => setTimeout(r, 200)); } }

  const page = await fetch(base + "/");
  assert.strictEqual(page.status, 200);

  const hook = await postJson(base + "/webhook", { code: 200 });
  assert.strictEqual(hook.status, 400, "a webhook without a uid is rejected");

  const start = await (await postJson(base + "/api/pipeline/start", { base_url: `http://127.0.0.1:${mockPort}`, api_key: "test-key", story: "A tortoise races a hare.", scene_count: 4, qa_attempts: 1, speaker: "Emily Walker" })).json();
  assert.ok(start.ok, JSON.stringify(start));

  let status;
  for (let i = 0; i < 160; i++) {
    status = await (await fetch(`${base}/api/pipeline/status?id=${start.run_id}`)).json();
    if (["complete", "failed"].includes(status.status)) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  assert.strictEqual(status.status, "complete", `${status.message}\n${logs}`);
  assert.ok(!("api_key" in status), "API key must not be returned");
  assert.ok(calls.every((c) => c.auth === "Bearer test-key"));
  assert.strictEqual(calls.length, 13, "1 storyboard + 4 images + 4 narrations + 4 videos");

  const final = await fetch(base + status.final_url);
  assert.strictEqual(final.status, 200);
  const bytes = Buffer.from(await final.arrayBuffer());
  assert.ok(bytes.length > 100000, `final MP4 is ${bytes.length} bytes`);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("hosting guards protect the server API key", { timeout: 30000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "storyflow-guard-"));
  const appPort = await freePort();
  const app = spawn(process.execPath, [serverFile], {
    cwd: tmp,
    env: { ...process.env, DEMO_PORT: String(appPort), SPACE_HOST: "example-storyflow.hf.space", WEBHOOK_URL: "", API_BASE_URL: "http://127.0.0.1:9", STORYFLOW_API_KEY: "server-secret", ACCESS_CODE: "letmein", MAX_RUNS_PER_DAY: "1", ALLOW_CUSTOM_API_BASE: "false" },
    stdio: "ignore",
  });
  t.after(() => { app.kill(); fs.rmSync(tmp, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${appPort}`;
  for (let i = 0; i < 50; i++) { try { await fetch(base + "/healthz"); break; } catch { await new Promise((r) => setTimeout(r, 200)); } }

  const config = await (await fetch(base + "/api/config")).json();
  assert.deepStrictEqual([config.server_key, config.access_code_required, config.custom_api_base], [true, true, false]);
  assert.ok(!JSON.stringify(config).includes("server-secret"));

  const start = (body) => postJson(base + "/api/pipeline/start", { story: "A test story.", scene_count: 4, ...body });
  assert.strictEqual((await start({})).status, 403, "missing access code is refused");
  assert.strictEqual((await start({ access_code: "wrong" })).status, 403, "wrong access code is refused");
  assert.strictEqual((await start({ api_key: "visitor", base_url: "http://evil.example" })).status, 400, "custom API URL is refused");
  const ok = await (await start({ access_code: "letmein" })).json();
  assert.ok(ok.ok, JSON.stringify(ok));
  const status = await (await fetch(`${base}/api/pipeline/status?id=${ok.run_id}`)).json();
  assert.strictEqual(status.base_url, "http://127.0.0.1:9", "server key only goes to API_BASE_URL");
  assert.ok(!JSON.stringify(status).includes("server-secret"), "server key is never returned");
  for (let i = 0; i < 50; i++) { const s = await (await fetch(`${base}/api/pipeline/status?id=${ok.run_id}`)).json(); if (s.status !== "running") break; await new Promise((r) => setTimeout(r, 200)); }
  assert.strictEqual((await start({ access_code: "letmein" })).status, 429, "daily limit applies");
});
