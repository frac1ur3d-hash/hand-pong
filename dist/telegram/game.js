import { FilesetResolver, HandLandmarker } from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs";
import { audio } from "./audio.js";
import { platform } from "./platform.js";

const CALIB_STORAGE_KEY = "hand_pong_calib_v1";
const DEFAULT_CALIB = { minX: 0.22, maxX: 0.78, minY: 0.22, maxY: 0.78 };

const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d", { alpha: false });
const video = document.getElementById("webcam");
const pipWrap = document.getElementById("pip-wrap");
const pipOverlay = document.getElementById("pip-overlay");
const pipCtx = pipOverlay.getContext("2d");

const statusEl = document.getElementById("status");
const overlay = document.getElementById("overlay");
const startBtn = document.getElementById("start-btn");
const pauseBtn = document.getElementById("pause-btn");
const pauseModal = document.getElementById("pause-modal");
const pauseTitle = document.getElementById("pause-title");
const pauseMsg = document.getElementById("pause-msg");
const resumeBtn = document.getElementById("resume-btn");
const recalibrateBtn = document.getElementById("recalibrate-btn");
const musicBtn = document.getElementById("music-btn");
const lbBtn = document.getElementById("lb-btn");
const lbModal = document.getElementById("lb-modal");
const lbList = document.getElementById("lb-list");
const lbPlatform = document.getElementById("lb-platform");
const lbCloseBtn = document.getElementById("lb-close-btn");
const resetBtn = document.getElementById("reset-btn");
const quitBtn = document.getElementById("quit-btn");
const calibPanel = document.getElementById("calib-panel");
const calibTitle = document.getElementById("calib-title");
const calibDesc = document.getElementById("calib-desc");
const calibProgress = document.getElementById("calib-progress");
const calibSkipBtn = document.getElementById("calib-skip-btn");
const playerScoreEl = document.getElementById("player-score");
const rallyCountEl = document.getElementById("rally-count");
const aiScoreEl = document.getElementById("ai-score");

let prevPlayerScore = 0;
let prevAiScore = 0;
let prevHitFlash = 0;
let currentRally = 0;
let bestRally = 0;

let wasm = null;
let stateView = null;
let handLandmarker = null;
let useCamera = false;
let running = false;
let paused = false;
let lastHandSeenTime = 0;
const HAND_AWAY_TIMEOUT_MS = 3000;

let lastRenderTime = 0;
let lastTrackTime = 0;
let lastPointerTime = 0;
let renderFps = 0;
let trackFps = 0;

// Calibration state: "idle" | "detect" | "sweep"
let calibPhase = "idle";
let calibDetectCount = 0;
let calibSweepStart = 0;
let calibBounds = loadCalibration();
let sweepBounds = null;
let lastPalm = null;

function loadCalibration() {
  try {
    const raw = localStorage.getItem(CALIB_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (
        typeof parsed.minX === "number" &&
        typeof parsed.maxX === "number" &&
        typeof parsed.minY === "number" &&
        typeof parsed.maxY === "number"
      ) {
        return parsed;
      }
    }
  } catch (_) {}
  return { ...DEFAULT_CALIB };
}

function saveCalibration(bounds) {
  try {
    localStorage.setItem(CALIB_STORAGE_KEY, JSON.stringify(bounds));
  } catch (_) {}
}

function resize() {
  canvas.width = window.innerWidth * devicePixelRatio;
  canvas.height = window.innerHeight * devicePixelRatio;
}
window.addEventListener("resize", resize);
resize();

async function initWasm() {
  if (wasm) return;
  const response = await fetch("./hand_pong_core.wasm");
  const bytes = await response.arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes, {});
  wasm = instance.exports;
  wasm.reset_game(Date.now() >>> 0);
  const ptr = wasm.get_state_ptr();
  const len = wasm.get_state_len();
  stateView = new Float32Array(wasm.memory.buffer, ptr, len);
}

// Mouse / touch fallback
function updatePointer(clientX, clientY) {
  if (useCamera || !wasm) return;
  const now = performance.now();
  const dt = lastPointerTime ? (now - lastPointerTime) / 1000 : 1 / 60;
  lastPointerTime = now;
  const nx = (clientX / window.innerWidth) * 2 - 1;
  const ny = (clientY / window.innerHeight) * 2 - 1;
  wasm.push_hand_sample(nx, ny, dt);
}
window.addEventListener("mousemove", (e) => updatePointer(e.clientX, e.clientY));
window.addEventListener("touchmove", (e) => {
  if (e.touches[0]) updatePointer(e.touches[0].clientX, e.touches[0].clientY);
}, { passive: true });

function startCalibration() {
  if (!useCamera) return;
  calibPhase = "detect";
  calibDetectCount = 0;
  sweepBounds = null;
  pipWrap.classList.add("calibrating");
  calibPanel.classList.remove("hidden");
  calibTitle.textContent = "Step 1: Show Your Hand";
  calibDesc.textContent = "Hold one hand in front of the camera until the green dot locks onto your palm.";
  calibProgress.style.width = "0%";
}

function finishCalibration(bounds) {
  // Ensure minimum span so sensitivity never blows up
  const minSpan = 0.18;
  let { minX, maxX, minY, maxY } = bounds;
  if (maxX - minX < minSpan) {
    const cx = (minX + maxX) / 2;
    minX = Math.max(0.02, cx - minSpan / 2);
    maxX = Math.min(0.98, cx + minSpan / 2);
  }
  if (maxY - minY < minSpan) {
    const cy = (minY + maxY) / 2;
    minY = Math.max(0.02, cy - minSpan / 2);
    maxY = Math.min(0.98, cy + minSpan / 2);
  }
  calibBounds = { minX, maxX, minY, maxY };
  saveCalibration(calibBounds);

  calibPhase = "idle";
  pipWrap.classList.remove("calibrating");
  calibPanel.classList.add("hidden");
  wasm.reset_game(Date.now() >>> 0);
}

calibSkipBtn.addEventListener("click", () => {
  finishCalibration({ ...DEFAULT_CALIB });
});

function pauseGame(reason = "manual") {
  if (paused || calibPhase !== "idle") return;
  paused = true;
  if (reason === "away") {
    pauseTitle.textContent = "Are you still playing?";
    pauseMsg.textContent = "Your hand has been off-screen for a few seconds. Tap Resume Playing to continue.";
  } else {
    pauseTitle.textContent = "Game Paused";
    pauseMsg.textContent = "Take a breather. Tap Resume Playing when you're ready.";
  }
  pauseModal.classList.remove("hidden");
}

function resumeGame() {
  paused = false;
  lastHandSeenTime = performance.now();
  lastRenderTime = performance.now();
  pauseModal.classList.add("hidden");
}

pauseBtn.addEventListener("click", () => pauseGame("manual"));
resumeBtn.addEventListener("click", resumeGame);

recalibrateBtn.addEventListener("click", () => {
  if (useCamera) {
    paused = false;
    pauseModal.classList.add("hidden");
    startCalibration();
  }
});

resetBtn.addEventListener("click", () => {
  if (wasm) {
    wasm.reset_game(Date.now() >>> 0);
    prevPlayerScore = 0;
    prevAiScore = 0;
    currentRally = 0;
    rallyCountEl.textContent = "0";
  }
  resumeGame();
});

musicBtn.addEventListener("click", () => {
  const muted = audio.toggleMute();
  musicBtn.textContent = muted ? "8-Bit Music: OFF" : "8-Bit Music: ON";
});

function quitGame() {
  running = false;
  paused = false;
  calibPhase = "idle";
  audio.stopMusic();

  if (video.srcObject) {
    video.srcObject.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
  }
  useCamera = false;
  pipCtx.clearRect(0, 0, pipOverlay.width, pipOverlay.height);

  if (wasm) {
    platform.submitScore({ bestRally, wins: prevPlayerScore, losses: prevAiScore });
  }

  pauseModal.classList.add("hidden");
  calibPanel.classList.add("hidden");
  pipWrap.classList.remove("calibrating");
  overlay.classList.remove("hidden");
  statusEl.textContent = "Game ended";

  if (window.Telegram?.WebApp?.initData) {
    window.Telegram.WebApp.close();
  }
}

quitBtn.addEventListener("click", quitGame);

async function openScoreboard() {
  lbPlatform.textContent = platform.platform.toUpperCase();
  lbList.innerHTML = `<li class="lb-empty">Loading scores…</li>`;
  lbModal.classList.remove("hidden");
  const entries = await platform.getLeaderboard();
  if (!entries.length) {
    lbList.innerHTML = `<li class="lb-empty">No scores yet — play a rally to set a record!</li>`;
    return;
  }
  lbList.innerHTML = entries
    .map(
      (e, idx) => `
      <li class="lb-row">
        <span>#${idx + 1} ${e.name}</span>
        <span>Best Rally: <strong>${e.bestRally}</strong> · W/L: ${e.wins}/${e.losses}</span>
      </li>`
    )
    .join("");
}

lbBtn.addEventListener("click", openScoreboard);
lbCloseBtn.addEventListener("click", () => lbModal.classList.add("hidden"));

async function initHandTracking() {
  statusEl.textContent = "Loading hand tracking model…";
  const vision = await FilesetResolver.forVisionTasks(
    "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm"
  );
  handLandmarker = await HandLandmarker.createFromOptions(vision, {
    baseOptions: {
      modelAssetPath:
        "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
      delegate: "GPU",
    },
    runningMode: "VIDEO",
    numHands: 1,
    minHandDetectionConfidence: 0.45,
    minHandPresenceConfidence: 0.45,
    minTrackingConfidence: 0.45,
  });

  const stream = await navigator.mediaDevices.getUserMedia({
    video: {
      facingMode: "user",
      width: { ideal: 640 },
      height: { ideal: 480 },
      frameRate: { ideal: 60, min: 30 },
    },
    audio: false,
  });
  video.srcObject = stream;
  await video.play();
  pipOverlay.width = video.videoWidth || 640;
  pipOverlay.height = video.videoHeight || 480;
  useCamera = true;
  startTrackingLoop();
}

function drawPipOverlay(landmarks) {
  const w = pipOverlay.width;
  const h = pipOverlay.height;
  pipCtx.clearRect(0, 0, w, h);

  // Draw active or sweep calibration box (note: #pip-overlay is CSS scaleX(-1) mirrored to match #webcam,
  // so raw camera X [0..1] aligns directly with video pixels!)
  const box = calibPhase === "sweep" && sweepBounds ? sweepBounds : calibBounds;
  if (box) {
    // Convert mirrored-X calibration back to raw camera X for drawing on mirrored canvas
    const rawMinX = 1 - box.maxX;
    const rawMaxX = 1 - box.minX;
    pipCtx.strokeStyle = calibPhase === "sweep" ? "#22c55e" : "rgba(56, 189, 248, 0.55)";
    pipCtx.lineWidth = 3;
    pipCtx.strokeRect(
      rawMinX * w,
      box.minY * h,
      (rawMaxX - rawMinX) * w,
      (box.maxY - box.minY) * h
    );
  }

  if (landmarks && landmarks.length > 0) {
    const hand = landmarks[0];
    pipCtx.fillStyle = "#38bdf8";
    for (const lm of hand) {
      pipCtx.beginPath();
      pipCtx.arc(lm.x * w, lm.y * h, 3, 0, Math.PI * 2);
      pipCtx.fill();
    }
    // Palm center (landmark 9)
    const palm = hand[9];
    pipCtx.fillStyle = "#22c55e";
    pipCtx.beginPath();
    pipCtx.arc(palm.x * w, palm.y * h, 8, 0, Math.PI * 2);
    pipCtx.fill();
  }
}

function remap(val, min, max) {
  const t = (val - min) / Math.max(0.05, max - min);
  return Math.max(-1, Math.min(1, t * 2 - 1));
}

function handleCalibrationStep(mirroredX, y, now) {
  if (calibPhase === "detect") {
    calibDetectCount += 1;
    calibProgress.style.width = `${Math.min(100, (calibDetectCount / 10) * 100)}%`;
    if (calibDetectCount >= 10) {
      calibPhase = "sweep";
      calibSweepStart = now;
      sweepBounds = { minX: mirroredX, maxX: mirroredX, minY: y, maxY: y };
      calibTitle.textContent = "Step 2: Sweep Your Play Area";
      calibDesc.textContent = "Move your hand around your comfortable reach (left, right, up, down) for 3.5 seconds.";
      calibProgress.style.width = "0%";
    }
  } else if (calibPhase === "sweep") {
    sweepBounds.minX = Math.min(sweepBounds.minX, mirroredX);
    sweepBounds.maxX = Math.max(sweepBounds.maxX, mirroredX);
    sweepBounds.minY = Math.min(sweepBounds.minY, y);
    sweepBounds.maxY = Math.max(sweepBounds.maxY, y);

    const elapsed = now - calibSweepStart;
    const pct = Math.min(100, (elapsed / 3500) * 100);
    calibProgress.style.width = `${pct}%`;

    if (elapsed >= 3500) {
      finishCalibration(sweepBounds);
    }
  }
}

// Decoupled camera tracking loop: runs only when a fresh video frame arrives
function startTrackingLoop() {
  const processFrame = () => {
    if (!running || !useCamera) return;
    const now = performance.now();

    if (handLandmarker && video.readyState >= 2) {
      const res = handLandmarker.detectForVideo(video, now);
      const dt = lastTrackTime ? (now - lastTrackTime) / 1000 : 1 / 30;
      lastTrackTime = now;
      if (dt > 0) trackFps = trackFps * 0.85 + (1 / dt) * 0.15;

      drawPipOverlay(res.landmarks);

      if (res.landmarks && res.landmarks.length > 0) {
        lastHandSeenTime = now;
        const palm = res.landmarks[0][9];
        const mirroredX = 1 - palm.x;
        const y = palm.y;
        lastPalm = { mirroredX, y };

        if (calibPhase !== "idle") {
          handleCalibrationStep(mirroredX, y, now);
        }

        const nx = remap(mirroredX, calibBounds.minX, calibBounds.maxX);
        const ny = remap(y, calibBounds.minY, calibBounds.maxY);
        wasm.push_hand_sample(nx, ny, dt);
      } else if (calibPhase === "idle" && !paused && lastHandSeenTime > 0 && now - lastHandSeenTime > HAND_AWAY_TIMEOUT_MS) {
        pauseGame("away");
      }
    }

    if ("requestVideoFrameCallback" in video) {
      video.requestVideoFrameCallback(processFrame);
    } else {
      requestAnimationFrame(processFrame);
    }
  };

  if ("requestVideoFrameCallback" in video) {
    video.requestVideoFrameCallback(processFrame);
  } else {
    requestAnimationFrame(processFrame);
  }
}

function project(x, y, z) {
  const w = canvas.width;
  const h = canvas.height;
  const scale = 0.35 + z * 0.95;
  return {
    sx: w / 2 + x * (w * 0.42) * scale,
    sy: h / 2 + y * (h * 0.42) * scale,
    scale,
  };
}

function drawCourt() {
  const w = canvas.width;
  const h = canvas.height;
  ctx.fillStyle = "#0b1020";
  ctx.fillRect(0, 0, w, h);

  const corners = [
    [-1, -0.9],
    [1, -0.9],
    [1, 0.9],
    [-1, 0.9],
  ];
  ctx.strokeStyle = "rgba(56, 189, 248, 0.22)";
  ctx.lineWidth = 2 * devicePixelRatio;

  for (const z of [0.05, 0.35, 0.65, 0.95]) {
    ctx.beginPath();
    corners.forEach(([cx, cy], idx) => {
      const p = project(cx, cy, z);
      if (idx === 0) ctx.moveTo(p.sx, p.sy);
      else ctx.lineTo(p.sx, p.sy);
    });
    ctx.closePath();
    ctx.stroke();
  }

  corners.forEach(([cx, cy]) => {
    const far = project(cx, cy, 0.05);
    const near = project(cx, cy, 0.95);
    ctx.beginPath();
    ctx.moveTo(far.sx, far.sy);
    ctx.lineTo(near.sx, near.sy);
    ctx.stroke();
  });
}

function draw() {
  const ballX = stateView[0];
  const ballY = stateView[1];
  const ballZ = stateView[2];
  const paddleX = stateView[3];
  const paddleY = stateView[4];
  const aiX = stateView[5];
  const aiY = stateView[6];
  const pScore = stateView[7] | 0;
  const aScore = stateView[8] | 0;
  const hitFlash = stateView[9];
  const paddleR = stateView[10];
  const aiR = stateView[11];
  const ballR = stateView[12];

  if (playerScoreEl.textContent !== String(pScore)) playerScoreEl.textContent = String(pScore);
  if (aiScoreEl.textContent !== String(aScore)) aiScoreEl.textContent = String(aScore);

  // Detect new player paddle hit -> 8-bit SFX + haptic + rally counter
  if (hitFlash > 0.85 && prevHitFlash <= 0.85) {
    currentRally += 1;
    bestRally = Math.max(bestRally, currentRally);
    rallyCountEl.textContent = String(currentRally);
    audio.playPaddleHit();
    platform.haptic("light");
  }
  prevHitFlash = hitFlash;

  // Detect point scored -> 8-bit SFX + persist to Telegram/Reddit/local scoreboard
  if (pScore !== prevPlayerScore || aScore !== prevAiScore) {
    if (pScore > prevPlayerScore) {
      audio.playScoreWin();
      platform.haptic("medium");
    } else if (aScore > prevAiScore) {
      audio.playScoreLose();
    }
    prevPlayerScore = pScore;
    prevAiScore = aScore;
    currentRally = 0;
    rallyCountEl.textContent = "0";
    platform.submitScore({ bestRally, wins: pScore, losses: aScore });
  }

  drawCourt();

  // AI Paddle
  const aiP = project(aiX, aiY, 0.05);
  ctx.fillStyle = "rgba(244, 63, 94, 0.75)";
  ctx.beginPath();
  ctx.arc(aiP.sx, aiP.sy, aiR * canvas.width * 0.28 * aiP.scale, 0, Math.PI * 2);
  ctx.fill();

  // Ball
  const ballP = project(ballX, ballY, ballZ);
  const bRad = Math.max(6, ballR * canvas.width * 0.22 * ballP.scale);
  ctx.fillStyle = "#facc15";
  ctx.beginPath();
  ctx.arc(ballP.sx, ballP.sy, bRad, 0, Math.PI * 2);
  ctx.fill();

  // Player Paddle
  const plP = project(paddleX, paddleY, 0.95);
  const plRad = paddleR * canvas.width * 0.28 * plP.scale;
  ctx.fillStyle = hitFlash > 0
    ? `rgba(56, 189, 248, ${0.35 + hitFlash * 0.4})`
    : "rgba(56, 189, 248, 0.24)";
  ctx.strokeStyle = "#38bdf8";
  ctx.lineWidth = 3 * devicePixelRatio;
  ctx.beginPath();
  ctx.arc(plP.sx, plP.sy, plRad, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
}

let hudCounter = 0;
function renderLoop(now) {
  if (!running) return;
  const dt = lastRenderTime ? (now - lastRenderTime) / 1000 : 1 / 60;
  lastRenderTime = now;
  if (dt > 0) renderFps = renderFps * 0.9 + (1 / dt) * 0.1;

  // Pause ball physics while calibrating or paused
  if (calibPhase === "idle" && !paused) {
    wasm.step(dt);
  }
  draw();

  if (++hudCounter % 15 === 0) {
    const r = Math.round(renderFps);
    const t = Math.round(trackFps);
    statusEl.textContent = useCamera
      ? `WASM ${r} FPS | Cam ${t} FPS`
      : `WASM ${r} FPS | Mouse/Touch`;
  }

  requestAnimationFrame(renderLoop);
}

startBtn.addEventListener("click", async () => {
  overlay.classList.add("hidden");
  audio.startMusic();
  statusEl.textContent = "Loading Rust/WASM engine…";
  await initWasm();
  running = true;
  lastRenderTime = performance.now();
  requestAnimationFrame(renderLoop);

  try {
    await initHandTracking();
    lastHandSeenTime = performance.now();
    // Always run onboarding calibration if no saved calibration exists
    if (!localStorage.getItem(CALIB_STORAGE_KEY)) {
      startCalibration();
    }
  } catch (err) {
    console.warn("Camera/hand tracking unavailable, using mouse/touch fallback:", err);
    statusEl.textContent = "Camera unavailable — mouse/touch fallback";
  }
});
