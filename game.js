(function () {
  const STATS = {
    moveMaxSpeed: 13.0,
    reverseMaxSpeed: 2.0,
    bodyTurnSpeedHard: 0.52,
    bodyTurnSpeedSand: 0.34,
    turretTurnSpeed: 0.90,
    pitchSpeed: 0.96,
    minPitch: (-4.5 * Math.PI) / 180,
    maxPitch: (85 * Math.PI) / 180,
    maxAmmo: 2000,
    fireRateRpm: 3600,
    muzzleSpeedMps: 975,
    reloadDurationSec: 20,
    scopeFov: 24,
    normalFov: 65,
    lookSensitivity: 0.0032,   // Hạ xuống mức cân bằng (không chậm quá, không nhanh quá)
    vehicleRadius: 2.35,       // Bán kính va chạm của thân xe Shilka
    worldHalf: 192
  };

  let state = {
    active: false,
    x: 0,
    z: 16,
    heading: 0,
    turretYaw: 0,
    gunPitch: 0.08,
    ammo: STATS.maxAmmo,
    isReloading: false,
    reloadTimer: 0,
    fireAccumulator: 0,
    radarOn: true,
    radarSweepAngle: 0,
    scopeOpen: false,
    muted: false
  };

  let heldButtons = {
    turretLeft: false,
    turretRight: false,
    barrelUp: false,
    barrelDown: false,
    fire: false
  };

  let joyVec = { x: 0, y: 0 };
  let joyActive = false;
  let joyPointerId = null;

  let lookActive = false;
  let lookPointerId = null;
  let lastLookX = 0;
  let lastLookY = 0;

  let audioCtx = null;
  let engineOsc = null;
  let engineSubOsc = null;
  let engineGain = null;
  let lastFrameTime = 0;
  let loopStarted = false;
  let srStatusEl = null;

  // Danh sách vật cản (nhà & tảng đá) quy đổi quanh vùng bản đồ để đẩy xe không đi xuyên
  // Nếu Terrain3D có cung cấp danh sách vật cản thì ưu tiên lấy từ đó
  const FALLBACK_OBSTACLES = [
    { x: -18, z: -12, radius: 5.5 },
    { x: 22, z: -18, radius: 3.4 },
    { x: -28, z: 14, radius: 3.0 },
    { x: 16, z: 24, radius: 4.8 },
    { x: 0, z: -38, radius: 5.2 },
    { x: -42, z: -26, radius: 4.0 },
    { x: 40, z: 8, radius: 3.6 }
  ];

  function getObstacles() {
    if (window.Terrain3D && typeof window.Terrain3D.getObstacles === "function") {
      const list = window.Terrain3D.getObstacles();
      if (Array.isArray(list) && list.length > 0) return list;
    }
    return FALLBACK_OBSTACLES;
  }

  function resolveObstacleCollisions() {
    const obstacles = getObstacles();
    for (let i = 0; i < obstacles.length; i++) {
      const obs = obstacles[i];
      const ox = typeof obs.x === "number" ? obs.x : 0;
      const oz = typeof obs.z === "number" ? obs.z : 0;
      const orad = typeof obs.radius === "number" ? obs.radius : 3.2;

      const dx = state.x - ox;
      const dz = state.z - oz;
      const dist = Math.hypot(dx, dz);
      const minDist = STATS.vehicleRadius + orad;

      if (dist < minDist) {
        if (dist > 0.0001) {
          const push = minDist - dist;
          state.x += (dx / dist) * push;
          state.z += (dz / dist) * push;
        } else {
          state.x += minDist;
        }
      }
    }
  }

  function announce(message) {
    if (!srStatusEl) {
      srStatusEl = document.getElementById("sr-status");
    }
    if (srStatusEl) {
      srStatusEl.textContent = "";
      setTimeout(() => {
        if (srStatusEl) srStatusEl.textContent = message;
      }, 30);
    }
  }

  function ensureAudio() {
    if (state.muted) return null;
    if (!audioCtx) {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return null;
      audioCtx = new AudioContextClass();
    }
    if (audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
    if (!engineOsc && audioCtx) {
      engineOsc = audioCtx.createOscillator();
      engineSubOsc = audioCtx.createOscillator();
      const filter = audioCtx.createBiquadFilter();
      engineGain = audioCtx.createGain();

      engineOsc.type = "sawtooth";
      engineOsc.frequency.value = 54;

      engineSubOsc.type = "triangle";
      engineSubOsc.frequency.value = 27;

      filter.type = "lowpass";
      filter.frequency.value = 185;

      engineGain.gain.value = 0.0;

      engineOsc.connect(filter);
      engineSubOsc.connect(filter);
      filter.connect(engineGain);
      engineGain.connect(audioCtx.destination);

      engineOsc.start();
      engineSubOsc.start();
    }
    return audioCtx;
  }

  function playCannonShotSound() {
    const ctx = ensureAudio();
    if (!ctx) return;

    const now = ctx.currentTime;
    const dur = 0.14;
    const bufferSize = Math.floor(ctx.sampleRate * dur);
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bufferSize * 0.42));
    }

    const noise = ctx.createBufferSource();
    noise.buffer = buffer;

    const punchOsc = ctx.createOscillator();
    punchOsc.type = "sine";
    punchOsc.frequency.setValueAtTime(145, now);
    punchOsc.frequency.exponentialRampToValueAtTime(42, now + dur);

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(1650, now);
    filter.frequency.exponentialRampToValueAtTime(220, now + dur);

    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.32, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.002, now + dur);

    const punchGain = ctx.createGain();
    punchGain.gain.setValueAtTime(0.28, now);
    punchGain.gain.exponentialRampToValueAtTime(0.002, now + dur);

    noise.connect(filter);
    filter.connect(noiseGain);
    noiseGain.connect(ctx.destination);

    punchOsc.connect(punchGain);
    punchGain.connect(ctx.destination);

    noise.start(now);
    punchOsc.start(now);
    punchOsc.stop(now + dur);
  }

  function playUiClickSound(highFreq = 580) {
    const ctx = ensureAudio();
    if (!ctx) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(highFreq, now);
    osc.frequency.exponentialRampToValueAtTime(highFreq * 0.62, now + 0.07);

    gain.gain.setValueAtTime(0.16, now);
    gain.gain.exponentialRampToValueAtTime(0.002, now + 0.07);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.075);
  }

  function updateEngineSound(speedRatio) {
    if (!audioCtx || !engineOsc || !engineSubOsc || !engineGain) return;
    const now = audioCtx.currentTime;
    if (state.muted || !state.active) {
      engineGain.gain.setTargetAtTime(0.0, now, 0.08);
      return;
    }
    const absSpd = Math.min(1, Math.abs(speedRatio));
    const baseFreq = 50 + absSpd * 48;
    engineOsc.frequency.setTargetAtTime(baseFreq, now, 0.08);
    engineSubOsc.frequency.setTargetAtTime(baseFreq * 0.5, now, 0.08);
    engineGain.gain.setTargetAtTime(0.06 + absSpd * 0.09, now, 0.08);
  }

  function updateHud() {
    const ammoEl = document.getElementById("ammo-count");
    if (ammoEl) {
      if (state.isReloading) {
        const secLeft = Math.max(0.1, state.reloadTimer).toFixed(1);
        ammoEl.textContent = `Đang nạp (${secLeft}s)`;
      } else {
        ammoEl.textContent = `${Math.floor(state.ammo)} / ${STATS.maxAmmo}`;
      }
    }

    const scopeBtn = document.getElementById("btn-toggle-scope");
    if (scopeBtn) {
      scopeBtn.textContent = state.scopeOpen ? "Đóng ống ngắm" : "Mở ống ngắm";
    }

    const reticle = document.getElementById("optical-reticle");
    if (reticle) {
      reticle.classList.toggle("scope-active", state.scopeOpen);
    }

    const radarCanvas = document.getElementById("radar-pad");
    if (radarCanvas) {
      radarCanvas.style.opacity = state.radarOn ? "1" : "0.28";
    }
  }

  function drawRadar() {
    const canvas = document.getElementById("radar-pad");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    const cx = w / 2;
    const cy = h / 2;
    const r = Math.min(cx, cy) - 6;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#0b140e";
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = "rgba(110, 231, 131, 0.35)";
    ctx.lineWidth = 1;
    [0.35, 0.7, 1].forEach((frac) => {
      ctx.beginPath();
      ctx.arc(cx, cy, r * frac, 0, Math.PI * 2);
      ctx.stroke();
    });

    ctx.beginPath();
    ctx.moveTo(cx - r, cy);
    ctx.lineTo(cx + r, cy);
    ctx.moveTo(cx, cy - r);
    ctx.lineTo(cx, cy + r);
    ctx.stroke();

    if (!state.radarOn) {
      ctx.fillStyle = "rgba(255, 120, 120, 0.75)";
      ctx.font = "11px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("RADAR TẮT", cx, cy + 4);
      return;
    }

    const sweepRad = (state.radarSweepAngle * Math.PI) / 180;
    ctx.strokeStyle = "rgba(110, 231, 131, 0.85)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(sweepRad) * r, cy + Math.sin(sweepRad) * r);
    ctx.stroke();

    ctx.fillStyle = "#6ee783";
    ctx.beginPath();
    ctx.arc(cx, cy, 3, 0, Math.PI * 2);
    ctx.fill();
  }

  function applyScopeFov() {
    if (window.Terrain3D && typeof window.Terrain3D.setFov === "function") {
      window.Terrain3D.setFov(state.scopeOpen ? STATS.scopeFov : STATS.normalFov);
    }
  }

  function openTerrain3D() {
    if (window.Terrain3D) {
      window.Terrain3D.init();
      if (typeof window.Terrain3D.setLookSensitivity === "function") {
        window.Terrain3D.setLookSensitivity(STATS.lookSensitivity);
      }
      setTimeout(() => {
        if (window.Terrain3D && typeof window.Terrain3D.resize === "function") {
          window.Terrain3D.resize();
        }
      }, 60);
    }
  }

  function bindHoldButton(id, keyName) {
    const btn = document.getElementById(id);
    if (!btn) return;

    const startHold = (e) => {
      e.preventDefault();
      ensureAudio();
      heldButtons[keyName] = true;
    };
    const endHold = () => {
      heldButtons[keyName] = false;
    };

    btn.addEventListener("pointerdown", startHold);
    btn.addEventListener("contextmenu", (e) => e.preventDefault());
    window.addEventListener("pointerup", endHold);
    window.addEventListener("pointercancel", endHold);
    btn.addEventListener("mouseleave", endHold);
  }

  function bindJoystick() {
    const pad = document.getElementById("move-joystick");
    const knob = document.getElementById("move-stick-knob");
    const readout = document.getElementById("move-direction-readout");
    if (!pad || !knob) return;

    const maxRadius = 42;

    function resetStick() {
      joyActive = false;
      joyPointerId = null;
      joyVec.x = 0;
      joyVec.y = 0;
      knob.style.transform = "translate(0px, 0px)";
      if (readout) readout.textContent = "Hướng di chuyển: Đứng yên";
    }

    function updateStick(clientX, clientY) {
      const rect = pad.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;

      let dx = clientX - centerX;
      let dy = clientY - centerY;
      const dist = Math.hypot(dx, dy);
      if (dist > maxRadius && dist > 0) {
        dx = (dx / dist) * maxRadius;
        dy = (dy / dist) * maxRadius;
      }

      knob.style.transform = `translate(${dx}px, ${dy}px)`;
      joyVec.x = dx / maxRadius;
      joyVec.y = dy / maxRadius;

      if (readout) {
        if (Math.abs(joyVec.y) < 0.2 && Math.abs(joyVec.x) < 0.2) {
          readout.textContent = "Hướng di chuyển: Đứng yên";
        } else {
          const dirV = joyVec.y < -0.2 ? "Tiến" : joyVec.y > 0.2 ? "Lùi" : "";
          const dirH = joyVec.x < -0.2 ? "Trái" : joyVec.x > 0.2 ? "Phải" : "";
          readout.textContent = `Hướng di chuyển: ${[dirV, dirH].filter(Boolean).join(" ")}`;
        }
      }
    }

    pad.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      ensureAudio();
      joyActive = true;
      joyPointerId = e.pointerId;
      pad.setPointerCapture(e.pointerId);
      updateStick(e.clientX, e.clientY);
    });

    pad.addEventListener("pointermove", (e) => {
      if (!joyActive || e.pointerId !== joyPointerId) return;
      updateStick(e.clientX, e.clientY);
    });

    pad.addEventListener("pointerup", (e) => {
      if (e.pointerId === joyPointerId) resetStick();
    });

    pad.addEventListener("pointercancel", (e) => {
      if (e.pointerId === joyPointerId) resetStick();
    });
  }

  function bindTouchLookFallback() {
    const battleScreen = document.getElementById("battle-screen");
    if (!battleScreen) return;
    if (window.Terrain3D && typeof window.Terrain3D.setCameraOffset === "function") {
      battleScreen.addEventListener("pointerdown", (e) => {
        if (lookActive) return;
        if (e.target.closest("button, #move-joystick, #radar-pad")) return;
        lookActive = true;
        lookPointerId = e.pointerId;
        lastLookX = e.clientX;
        lastLookY = e.clientY;
      });

      battleScreen.addEventListener("pointermove", (e) => {
        if (!lookActive || e.pointerId !== lookPointerId) return;
        const dx = e.clientX - lastLookX;
        const dy = e.clientY - lastLookY;
        lastLookX = e.clientX;
        lastLookY = e.clientY;
        window.Terrain3D.setCameraOffset(
          -dx * STATS.lookSensitivity,
          dy * STATS.lookSensitivity
        );
      });

      const endLook = (e) => {
        if (e.pointerId === lookPointerId) {
          lookActive = false;
          lookPointerId = null;
        }
      };
      battleScreen.addEventListener("pointerup", endLook);
      battleScreen.addEventListener("pointercancel", endLook);
    }
  }

  function bindUiControls() {
    const lobbyScreen = document.getElementById("lobby-screen");
    const battleScreen = document.getElementById("battle-screen");
    const btnStart = document.getElementById("btn-start-game");
    const btnBack = document.getElementById("btn-back-lobby");

    if (battleScreen) {
      battleScreen.addEventListener("contextmenu", (e) => e.preventDefault());
    }

    if (btnStart) {
      btnStart.addEventListener("click", () => {
        if (lobbyScreen) lobbyScreen.hidden = true;
        if (battleScreen) battleScreen.hidden = false;
        state.active = true;
        ensureAudio();
        openTerrain3D();
        updateHud();
        announce("Đã vào màn hình tác chiến.");
      });
    }

    if (btnBack) {
      btnBack.addEventListener("click", () => {
        if (battleScreen) battleScreen.hidden = true;
        if (lobbyScreen) lobbyScreen.hidden = false;
        state.active = false;
        state.scopeOpen = false;
        applyScopeFov();
        updateEngineSound(0);
        updateHud();
        announce("Đã quay về sảnh chính.");
      });
    }

    bindJoystick();
    bindTouchLookFallback();
    bindHoldButton("btn-turret-left", "turretLeft");
    bindHoldButton("btn-turret-right", "turretRight");
    bindHoldButton("btn-barrel-up", "barrelUp");
    bindHoldButton("btn-barrel-down", "barrelDown");
    bindHoldButton("btn-fire-cannon", "fire");

    const radarBtn = document.getElementById("btn-toggle-radar");
    if (radarBtn) {
      radarBtn.addEventListener("click", () => {
        ensureAudio();
        state.radarOn = !state.radarOn;
        if (window.Shilka3D && typeof window.Shilka3D.setRadarDeployed === "function") {
          window.Shilka3D.setRadarDeployed(state.radarOn);
        }
        playUiClickSound(state.radarOn ? 640 : 380);
        updateHud();
        drawRadar();
        announce(state.radarOn ? "Đã bật radar." : "Đã tắt radar.");
      });
    }

    const scopeBtn = document.getElementById("btn-toggle-scope");
    if (scopeBtn) {
      scopeBtn.addEventListener("click", () => {
        ensureAudio();
        state.scopeOpen = !state.scopeOpen;
        applyScopeFov();
        playUiClickSound(state.scopeOpen ? 720 : 440);
        updateHud();
        announce(state.scopeOpen ? "Đã mở ống ngắm." : "Đã đóng ống ngắm.");
      });
    }
  }

  function stepSimulation(dt) {
    const throttle = -joyVec.y;
    const steer = -joyVec.x;

    const groundH = window.Terrain3D && typeof window.Terrain3D.getGroundHeightAt === "function"
      ? window.Terrain3D.getGroundHeightAt(state.x, state.z)
      : 0;
    const onSandSlope = groundH > 1.2;
    const turnRate = onSandSlope ? STATS.bodyTurnSpeedSand : STATS.bodyTurnSpeedHard;

    if (Math.abs(steer) > 0.08) {
      state.heading += steer * turnRate * dt;
    }

    let speed = 0;
    if (throttle > 0.08) {
      const slopePenalty = onSandSlope ? 0.78 : 1.0;
      speed = throttle * STATS.moveMaxSpeed * slopePenalty;
    } else if (throttle < -0.08) {
      speed = throttle * STATS.reverseMaxSpeed;
    }

    if (Math.abs(speed) > 0.01) {
      const moveDist = speed * 0.45 * dt;
      state.x -= Math.sin(state.heading) * moveDist;
      state.z -= Math.cos(state.heading) * moveDist;
      state.x = Math.max(-STATS.worldHalf, Math.min(STATS.worldHalf, state.x));
      state.z = Math.max(-STATS.worldHalf, Math.min(STATS.worldHalf, state.z));
      resolveObstacleCollisions();
    }

    updateEngineSound(speed / STATS.moveMaxSpeed);

    const aimScale = state.scopeOpen ? 0.65 : 1.0;
    if (heldButtons.turretLeft) state.turretYaw += STATS.turretTurnSpeed * aimScale * dt;
    if (heldButtons.turretRight) state.turretYaw -= STATS.turretTurnSpeed * aimScale * dt;

    if (heldButtons.barrelUp) {
      state.gunPitch = Math.min(STATS.maxPitch, state.gunPitch + STATS.pitchSpeed * aimScale * dt);
    }
    if (heldButtons.barrelDown) {
      state.gunPitch = Math.max(STATS.minPitch, state.gunPitch - STATS.pitchSpeed * aimScale * dt);
    }

    if (state.isReloading) {
      state.reloadTimer -= dt;
      if (state.reloadTimer <= 0) {
        state.isReloading = false;
        state.reloadTimer = 0;
        state.ammo = STATS.maxAmmo;
        playUiClickSound(780);
        announce("Đã nạp đầy 2000 viên đạn.");
      }
      updateHud();
    } else if (state.ammo <= 0) {
      state.isReloading = true;
      state.reloadTimer = STATS.reloadDurationSec;
      updateHud();
      announce("Hết đạn, đang nạp lại trong 20 giây.");
    }

    const wantsFire = state.active && heldButtons.fire && !state.isReloading && state.ammo > 0;
    if (window.Shilka3D && typeof window.Shilka3D.setFiring === "function") {
      window.Shilka3D.setFiring(wantsFire);
    }

    if (wantsFire) {
      const shotsPerSec = STATS.fireRateRpm / 60;
      state.fireAccumulator += shotsPerSec * dt;
      let firedThisTick = false;

      while (state.fireAccumulator >= 1 && state.ammo > 0) {
        state.fireAccumulator -= 1;
        state.ammo = Math.max(0, state.ammo - 1);
        firedThisTick = true;
      }

      if (firedThisTick) {
        playCannonShotSound();
        updateHud();
        if (state.ammo <= 0) {
          state.isReloading = true;
          state.reloadTimer = STATS.reloadDurationSec;
          updateHud();
          announce("Hết đạn, đang nạp lại trong 20 giây.");
        }
      }
    } else {
      state.fireAccumulator = Math.min(state.fireAccumulator, 1);
    }

    if (state.radarOn) {
      state.radarSweepAngle = (state.radarSweepAngle + 95 * dt) % 360;
    }
    drawRadar();

    if (window.Shilka3D && typeof window.Shilka3D.setTransform === "function") {
      window.Shilka3D.setTransform({
        x: state.x,
        z: state.z,
        yaw: state.heading,
        turret: state.turretYaw,
        pitch: state.gunPitch
      });
    }
  }

  function mainLoop(now) {
    if (!loopStarted) return;
    requestAnimationFrame(mainLoop);
    if (!lastFrameTime) lastFrameTime = now;
    const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameTime) / 1000));
    lastFrameTime = now;

    stepSimulation(dt);
  }

  document.addEventListener("DOMContentLoaded", () => {
    srStatusEl = document.getElementById("sr-status");
    bindUiControls();
    if (window.Shilka3D && typeof window.Shilka3D.setRadarDeployed === "function") {
      window.Shilka3D.setRadarDeployed(state.radarOn);
    }
    updateHud();
    drawRadar();
    loopStarted = true;
    requestAnimationFrame(mainLoop);
  });
})();
