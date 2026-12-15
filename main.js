(() => {
  'use strict';

  const LOGICAL_WIDTH = 540;
  const LOGICAL_HEIGHT = 960;
  const TOTAL_SETS = 10;
  const FEEDBACK_DURATION = 0.45;
  const KEY_FEEDBACK_DURATION = 0.22;
  const RESULT_CLICK_GUARD_MS = 300;
  const BEST_TIME_STORAGE_KEY = 'bin_hex_best_time_ms';

  const HEX_KEYS = [
    '0', '1', '2', '3',
    '4', '5', '6', '7',
    '8', '9', 'A', 'B',
    'C', 'D', 'E', 'F',
  ];

  const COLORS = {
    bgTop: '#070812',
    bgBottom: '#0B0E1E',
    grid: 'rgba(0, 240, 255, 0.08)',
    scanline: 'rgba(255, 255, 255, 0.025)',
    panelBg: 'rgba(13, 18, 40, 0.78)',
    panelBorder: '#1A2342',
    cyan: '#00F0FF',
    magenta: '#FF00AA',
    green: '#39FF14',
    red: '#FF2A6D',
    yellow: '#FFE600',
    text: '#E6F7FF',
    muted: '#8A99C0',
    dim: '#334066',
  };

  const FONT_FAMILY = "'JetBrains Mono', 'Fira Code', 'Consolas', 'Courier New', monospace";

  const canvas = document.getElementById('gameCanvas');
  const ctx = canvas.getContext('2d');

  const coarsePointerQuery = window.matchMedia
    ? window.matchMedia('(pointer: coarse)')
    : null;

  /**
   * モバイル／タッチ環境かどうかを判定する。
   */
  function detectMobile() {
    const isCoarse = coarsePointerQuery ? coarsePointerQuery.matches : false;
    const hasTouch = navigator.maxTouchPoints > 0;
    const isSmallTouchViewport = hasTouch && window.innerWidth <= 900;
    return isCoarse || isSmallTouchViewport;
  }

  /**
   * 保存済みのベストタイム（ミリ秒）を読み込む。未記録時は null。
   */
  function loadBestTimeMs() {
    try {
      if (typeof localStorage === 'undefined') return null;
      const raw = localStorage.getItem(BEST_TIME_STORAGE_KEY);
      if (raw === null) return null;
      const parsed = Number(raw);
      return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
    } catch {
      return null;
    }
  }

  /**
   * ベストタイム（ミリ秒）を保存する。
   */
  function saveBestTimeMs(ms) {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(BEST_TIME_STORAGE_KEY, String(ms));
    } catch {
      // ストレージ利用不可時はメモリ上のみ保持
    }
  }

  /**
   * ミリ秒を小数点以下2桁の秒文字列へ整形する。
   */
  function formatSeconds(ms) {
    return (Math.max(0, ms) / 1000).toFixed(2);
  }

  const state = {
    phase: 'TITLE', // 'TITLE' | 'PLAYING' | 'RESULT'
    isMobile: detectMobile(),
    totalSets: TOTAL_SETS,
    currentIndex: 0,
    startTime: 0,
    endTime: 0,
    resultEnteredAt: 0,
    bestTimeMs: loadBestTimeMs(),
    isNewRecord: false,
    activeKeyFeedback: null, // { char: string, isCorrect: boolean, timer: number }
    questions: [],
  };

  let lastFrameTime = performance.now();
  let animTime = 0;
  let audioCtx = null;

  /**
   * Web Audio API の AudioContext を遅延初期化・再開する。
   */
  function getAudioContext() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      if (!audioCtx) {
        audioCtx = new AudioCtx();
      }
      if (audioCtx.state === 'suspended') {
        audioCtx.resume();
      }
      return audioCtx;
    } catch {
      return null;
    }
  }

  /**
   * 単音シンセサイザー効果音を再生する。
   */
  function playTone({
    freq,
    endFreq = freq,
    duration = 0.1,
    delay = 0,
    type = 'triangle',
    volume = 0.12,
  }) {
    const ac = getAudioContext();
    if (!ac) return;
    try {
      const startAt = ac.currentTime + delay;
      const osc = ac.createOscillator();
      const gain = ac.createGain();

      osc.type = type;
      osc.frequency.setValueAtTime(freq, startAt);
      if (endFreq !== freq) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), startAt + duration);
      }

      gain.gain.setValueAtTime(0.001, startAt);
      gain.gain.linearRampToValueAtTime(volume, startAt + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, startAt + duration);

      osc.connect(gain);
      gain.connect(ac.destination);

      osc.start(startAt);
      osc.stop(startAt + duration + 0.01);
    } catch {
      // 音声再生不可時は無視
    }
  }

  function playStartSound() {
    playTone({ freq: 523.25, duration: 0.08, delay: 0, type: 'triangle', volume: 0.1 });
    playTone({ freq: 659.25, duration: 0.08, delay: 0.06, type: 'triangle', volume: 0.1 });
    playTone({ freq: 783.99, duration: 0.12, delay: 0.12, type: 'triangle', volume: 0.11 });
  }

  function playCorrectSound() {
    playTone({ freq: 880, duration: 0.07, delay: 0, type: 'sine', volume: 0.11 });
    playTone({ freq: 1318.5, duration: 0.11, delay: 0.05, type: 'triangle', volume: 0.11 });
  }

  function playWrongSound() {
    playTone({ freq: 190, endFreq: 120, duration: 0.16, delay: 0, type: 'sawtooth', volume: 0.09 });
  }

  function playCompleteSound(isNewRecord) {
    const notes = isNewRecord
      ? [523.25, 659.25, 783.99, 1046.5]
      : [523.25, 659.25, 783.99];
    notes.forEach((freq, idx) => {
      playTone({
        freq,
        duration: idx === notes.length - 1 ? 0.24 : 0.09,
        delay: idx * 0.075,
        type: 'triangle',
        volume: 0.12,
      });
    });
  }

  /**
   * 連続重複を避けつつ 0〜15 の問題を 10 問生成する。
   */
  function generateQuestions(count) {
    const list = [];
    let prevValue = -1;
    for (let i = 0; i < count; i += 1) {
      let value = Math.floor(Math.random() * 16);
      while (value === prevValue) {
        value = Math.floor(Math.random() * 16);
      }
      prevValue = value;
      list.push({
        value,
        binary: value.toString(2).padStart(4, '0'),
        expectedHex: value.toString(16).toUpperCase(),
        inputHex: null,
        isCorrect: null,
        feedbackTimer: 0,
      });
    }
    return list;
  }

  /**
   * ゲームを初期状態から開始する。
   */
  function startGame() {
    state.questions = generateQuestions(state.totalSets);
    state.currentIndex = 0;
    state.startTime = performance.now();
    state.endTime = 0;
    state.resultEnteredAt = 0;
    state.isNewRecord = false;
    state.activeKeyFeedback = null;
    state.phase = 'PLAYING';
    playStartSound();
  }

  /**
   * 16進数1文字の入力を受けて即座に判定し、次の行へ進める。
   */
  function submitHexInput(rawChar) {
    if (state.phase !== 'PLAYING') return;
    const char = rawChar.toUpperCase();
    if (!/^[0-9A-F]$/.test(char)) return;

    const current = state.questions[state.currentIndex];
    const isCorrect = parseInt(current.binary, 2) === parseInt(char, 16);

    current.inputHex = char;
    current.isCorrect = isCorrect;
    current.feedbackTimer = FEEDBACK_DURATION;

    state.activeKeyFeedback = {
      char,
      isCorrect,
      timer: KEY_FEEDBACK_DURATION,
    };

    if (state.currentIndex + 1 < state.totalSets) {
      if (isCorrect) {
        playCorrectSound();
      } else {
        playWrongSound();
      }
      state.currentIndex += 1;
    } else {
      const now = performance.now();
      state.endTime = now;
      state.resultEnteredAt = now;
      const allCorrect = state.questions.every((q) => q.isCorrect);
      if (allCorrect) {
        const elapsedMs = Math.max(0, state.endTime - state.startTime);
        if (state.bestTimeMs === null || elapsedMs < state.bestTimeMs) {
          state.bestTimeMs = elapsedMs;
          state.isNewRecord = true;
          saveBestTimeMs(elapsedMs);
        }
      }
      state.phase = 'RESULT';
      playCompleteSound(state.isNewRecord);
    }
  }

  /**
   * Canvas の論理解像度と DPR スケーリングを同期する。
   */
  let currentDpr = 1;
  let bgCacheCanvas = null;
  let keypadCacheCanvas = null;

  function resizeCanvas() {
    const maxDpr = state.isMobile ? 1.5 : 2;
    currentDpr = Math.min(window.devicePixelRatio || 1, maxDpr);
    canvas.width = Math.round(LOGICAL_WIDTH * currentDpr);
    canvas.height = Math.round(LOGICAL_HEIGHT * currentDpr);
    ctx.setTransform(currentDpr, 0, 0, currentDpr, 0, 0);
    bgCacheCanvas = null;
    keypadCacheCanvas = null;
  }

  /**
   * 角丸矩形パスを生成する。
   */
  function roundedRectPath(x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    ctx.lineTo(x + radius, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
  }

  /**
   * 発光付きテキストを描画するヘルパー。
   */
  function drawNeonText(text, x, y, options = {}) {
    const {
      font = `bold 24px ${FONT_FAMILY}`,
      color = COLORS.cyan,
      glowColor = color,
      blur = 10,
      align = 'left',
      baseline = 'middle',
    } = options;

    ctx.save();
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.textBaseline = baseline;
    if (blur > 0 && !state.isMobile) {
      ctx.shadowColor = glowColor;
      ctx.shadowBlur = blur;
    }
    ctx.fillText(text, x, y);
    ctx.restore();
  }

  /**
   * モバイル仮想キーパッドのボタン矩形配列を返す。
   */
  function getKeypadRects() {
    const marginX = 26;
    const areaTop = 652;
    const areaWidth = LOGICAL_WIDTH - marginX * 2;
    const areaHeight = 286;
    const cols = 4;
    const rows = 4;
    const gapX = 12;
    const gapY = 10;
    const keyW = (areaWidth - gapX * (cols - 1)) / cols;
    const keyH = (areaHeight - gapY * (rows - 1)) / rows;

    return HEX_KEYS.map((char, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      return {
        char,
        x: marginX + col * (keyW + gapX),
        y: areaTop + row * (keyH + gapY),
        w: keyW,
        h: keyH,
      };
    });
  }

  /**
   * クライアント座標を Canvas 論理座標 (0..540, 0..960) へ変換する。
   */
  function toLogicalCoords(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return { x: -1, y: -1 };
    return {
      x: ((clientX - rect.left) / rect.width) * LOGICAL_WIDTH,
      y: ((clientY - rect.top) / rect.height) * LOGICAL_HEIGHT,
    };
  }

  /**
   * 静的背景（グラデーション・グリッド・スキャンライン・外周枠）を描画する。
   */
  function renderBackgroundTo(targetCtx) {
    const grad = targetCtx.createLinearGradient(0, 0, 0, LOGICAL_HEIGHT);
    grad.addColorStop(0, COLORS.bgTop);
    grad.addColorStop(1, COLORS.bgBottom);
    targetCtx.fillStyle = grad;
    targetCtx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

    targetCtx.save();
    targetCtx.strokeStyle = COLORS.grid;
    targetCtx.lineWidth = 1;
    const step = 36;
    for (let x = step; x < LOGICAL_WIDTH; x += step) {
      targetCtx.beginPath();
      targetCtx.moveTo(x, 0);
      targetCtx.lineTo(x, LOGICAL_HEIGHT);
      targetCtx.stroke();
    }
    for (let y = step; y < LOGICAL_HEIGHT; y += step) {
      targetCtx.beginPath();
      targetCtx.moveTo(0, y);
      targetCtx.lineTo(LOGICAL_WIDTH, y);
      targetCtx.stroke();
    }

    targetCtx.fillStyle = COLORS.scanline;
    for (let y = 0; y < LOGICAL_HEIGHT; y += 4) {
      targetCtx.fillRect(0, y, LOGICAL_WIDTH, 1);
    }

    const r = 12;
    const x = 8;
    const y = 8;
    const w = LOGICAL_WIDTH - 16;
    const h = LOGICAL_HEIGHT - 16;
    targetCtx.beginPath();
    targetCtx.moveTo(x + r, y);
    targetCtx.lineTo(x + w - r, y);
    targetCtx.quadraticCurveTo(x + w, y, x + w, y + r);
    targetCtx.lineTo(x + w, y + h - r);
    targetCtx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    targetCtx.lineTo(x + r, y + h);
    targetCtx.quadraticCurveTo(x, y + h, x, y + h - r);
    targetCtx.lineTo(x, y + r);
    targetCtx.quadraticCurveTo(x, y, x + r, y);
    targetCtx.closePath();
    targetCtx.strokeStyle = 'rgba(0, 240, 255, 0.35)';
    targetCtx.lineWidth = 1.5;
    targetCtx.shadowColor = COLORS.cyan;
    targetCtx.shadowBlur = 10;
    targetCtx.stroke();
    targetCtx.restore();
  }

  function drawBackground() {
    if (typeof document.createElement === 'function') {
      if (!bgCacheCanvas) {
        bgCacheCanvas = document.createElement('canvas');
        bgCacheCanvas.width = Math.round(LOGICAL_WIDTH * currentDpr);
        bgCacheCanvas.height = Math.round(LOGICAL_HEIGHT * currentDpr);
        const bgCtx = bgCacheCanvas.getContext('2d');
        bgCtx.setTransform(currentDpr, 0, 0, currentDpr, 0, 0);
        renderBackgroundTo(bgCtx);
      }
      ctx.drawImage(bgCacheCanvas, 0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
      return;
    }
    renderBackgroundTo(ctx);
  }

  /**
   * プレイ中・結果画面共通のヘッダーを描画する。
   */
  function drawHeader() {
    const elapsedMs =
      state.phase === 'RESULT'
        ? state.endTime - state.startTime
        : performance.now() - state.startTime;
    const elapsedSec = formatSeconds(elapsedMs);
    const setNumber =
      state.phase === 'RESULT'
        ? state.totalSets
        : Math.min(state.currentIndex + 1, state.totalSets);
    const setLabel = `SET ${String(setNumber).padStart(2, '0')} / ${state.totalSets}`;

    drawNeonText('BIN -> HEX', 28, 44, {
      font: `bold 24px ${FONT_FAMILY}`,
      color: COLORS.cyan,
      blur: 12,
    });

    const statusTag = state.phase === 'RESULT' ? 'COMPLETE' : 'LIVE';
    const tagColor = state.phase === 'RESULT' ? COLORS.green : COLORS.magenta;
    drawNeonText(statusTag, LOGICAL_WIDTH - 28, 44, {
      font: `bold 14px ${FONT_FAMILY}`,
      color: tagColor,
      blur: 8,
      align: 'right',
    });

    // 進行度 & 経過時間バー
    drawNeonText(setLabel, 28, 88, {
      font: `bold 19px ${FONT_FAMILY}`,
      color: COLORS.magenta,
      blur: 8,
    });

    drawNeonText(`TIME ${elapsedSec}s`, LOGICAL_WIDTH - 28, 88, {
      font: `bold 22px ${FONT_FAMILY}`,
      color: COLORS.yellow,
      blur: 12,
      align: 'right',
    });

    // ヘッダー区切りライン
    ctx.save();
    ctx.strokeStyle = 'rgba(0, 240, 255, 0.45)';
    ctx.lineWidth = 1.5;
    ctx.shadowColor = COLORS.cyan;
    ctx.shadowBlur = 8;
    ctx.beginPath();
    ctx.moveTo(24, 114);
    ctx.lineTo(LOGICAL_WIDTH - 24, 114);
    ctx.stroke();
    ctx.restore();
  }

  /**
   * 10行分の問題・回答リストを描画する。
   */
  function drawQuestionRows() {
    const listTop = state.isMobile ? 128 : 134;
    const rowPitch = state.isMobile ? 51 : 61;
    const rowHeight = state.isMobile ? 43 : 51;
    const rowX = 26;
    const rowW = LOGICAL_WIDTH - 52;
    const fontSizeMain = state.isMobile ? 22 : 26;
    const fontSizeSmall = state.isMobile ? 15 : 17;

    for (let i = 0; i < state.totalSets; i += 1) {
      const q = state.questions[i];
      const isCompleted = q.inputHex !== null;
      const isActive = state.phase === 'PLAYING' && i === state.currentIndex;
      const isUpcoming = !isCompleted && !isActive;

      // 不正解時の横シェイクオフセット
      let shakeX = 0;
      if (q.feedbackTimer > 0 && q.isCorrect === false) {
        const progress = q.feedbackTimer / FEEDBACK_DURATION;
        shakeX = Math.sin(progress * Math.PI * 6) * 7 * progress;
      }

      const x = rowX + shakeX;
      const y = listTop + i * rowPitch;
      const centerY = y + rowHeight / 2;

      ctx.save();
      roundedRectPath(x, y, rowW, rowHeight, 8);

      if (isActive) {
        ctx.fillStyle = 'rgba(0, 240, 255, 0.11)';
        ctx.fill();
        ctx.strokeStyle = COLORS.cyan;
        ctx.lineWidth = 2;
        ctx.shadowColor = COLORS.cyan;
        ctx.shadowBlur = 14;
        ctx.stroke();
      } else if (isCompleted) {
        const flashAlpha =
          q.feedbackTimer > 0 ? (q.feedbackTimer / FEEDBACK_DURATION) * 0.25 : 0;
        const baseFill = q.isCorrect
          ? `rgba(57, 255, 20, ${0.06 + flashAlpha})`
          : `rgba(255, 42, 109, ${0.07 + flashAlpha})`;
        ctx.fillStyle = baseFill;
        ctx.fill();
        ctx.strokeStyle = q.isCorrect
          ? 'rgba(57, 255, 20, 0.45)'
          : 'rgba(255, 42, 109, 0.5)';
        ctx.lineWidth = 1.2;
        if (q.feedbackTimer > 0) {
          ctx.shadowColor = q.isCorrect ? COLORS.green : COLORS.red;
          ctx.shadowBlur = 14;
        }
        ctx.stroke();
      } else {
        ctx.fillStyle = 'rgba(13, 18, 40, 0.42)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(26, 35, 66, 0.8)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      ctx.restore();

      // 1. 行番号 (01 〜 10)
      const rowNum = String(i + 1).padStart(2, '0');
      drawNeonText(rowNum, x + 18, centerY, {
        font: `bold ${fontSizeSmall}px ${FONT_FAMILY}`,
        color: isActive ? COLORS.cyan : isCompleted ? COLORS.muted : COLORS.dim,
        blur: isActive ? 8 : 0,
      });

      if (isUpcoming) {
        // 未出題の行は問題内容を伏せてプレースホルダーを表示
        drawNeonText('----', x + 76, centerY, {
          font: `bold ${fontSizeMain}px ${FONT_FAMILY}`,
          color: COLORS.dim,
          blur: 0,
        });
        drawNeonText('->', x + 182, centerY, {
          font: `bold ${fontSizeSmall}px ${FONT_FAMILY}`,
          color: COLORS.dim,
          blur: 0,
        });
        drawNeonText('·', x + 252, centerY, {
          font: `bold ${fontSizeMain}px ${FONT_FAMILY}`,
          color: COLORS.dim,
          blur: 0,
          align: 'center',
        });
        continue;
      }

      // 2. 4桁の2進数
      drawNeonText(q.binary, x + 76, centerY, {
        font: `bold ${fontSizeMain}px ${FONT_FAMILY}`,
        color: isActive ? COLORS.text : '#B4C3E8',
        glowColor: COLORS.cyan,
        blur: isActive ? 10 : 0,
      });

      // 3. 区切り矢印
      drawNeonText('->', x + 182, centerY, {
        font: `bold ${fontSizeSmall}px ${FONT_FAMILY}`,
        color: isActive ? COLORS.magenta : COLORS.muted,
        blur: isActive ? 6 : 0,
      });

      // 4. 回答入力欄 & 5. 判定ステータス
      if (isActive) {
        const cursorAlpha = 0.25 + 0.75 * (0.5 + 0.5 * Math.sin(animTime * 8));
        ctx.save();
        ctx.globalAlpha = cursorAlpha;
        drawNeonText('_', x + 252, centerY, {
          font: `bold ${fontSizeMain}px ${FONT_FAMILY}`,
          color: COLORS.cyan,
          blur: 12,
          align: 'center',
        });
        ctx.restore();

        drawNeonText('WAIT', x + rowW - 18, centerY, {
          font: `bold ${fontSizeSmall - 2}px ${FONT_FAMILY}`,
          color: 'rgba(0, 240, 255, 0.7)',
          blur: 4,
          align: 'right',
        });
      } else if (isCompleted) {
        const judgeColor = q.isCorrect ? COLORS.green : COLORS.red;
        drawNeonText(q.inputHex, x + 252, centerY, {
          font: `bold ${fontSizeMain}px ${FONT_FAMILY}`,
          color: judgeColor,
          blur: 10,
          align: 'center',
        });

        const statusText = q.isCorrect ? 'OK' : `NG (${q.expectedHex})`;
        drawNeonText(statusText, x + rowW - 18, centerY, {
          font: `bold ${fontSizeSmall}px ${FONT_FAMILY}`,
          color: judgeColor,
          blur: 8,
          align: 'right',
        });
      }
    }
  }

  /**
   * PCプレイ時の下部操作ガイドを描画する。
   */
  function drawDesktopFooter() {
    const panelY = 768;
    const panelH = 158;
    ctx.save();
    roundedRectPath(26, panelY, LOGICAL_WIDTH - 52, panelH, 10);
    ctx.fillStyle = COLORS.panelBg;
    ctx.fill();
    ctx.strokeStyle = 'rgba(0, 240, 255, 0.28)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();

    drawNeonText('TYPE HEX KEY [ 0-9, A-F ]', LOGICAL_WIDTH / 2, panelY + 56, {
      font: `bold 20px ${FONT_FAMILY}`,
      color: COLORS.cyan,
      blur: 10,
      align: 'center',
    });

    drawNeonText('Enter不要 / 1打鍵で判定して次の行へ進みます', LOGICAL_WIDTH / 2, panelY + 104, {
      font: `14px ${FONT_FAMILY}`,
      color: COLORS.muted,
      blur: 0,
      align: 'center',
    });
  }

  /**
   * 仮想キーパッドの単一ボタンを描画する。
   */
  function drawKeypadButton(targetCtx, btn, feedback) {
    const isActiveFeedback = feedback && feedback.char === btn.char && feedback.timer > 0;
    const accentColor = isActiveFeedback
      ? feedback.isCorrect
        ? COLORS.green
        : COLORS.red
      : COLORS.cyan;

    const r = 10;
    targetCtx.save();
    targetCtx.beginPath();
    targetCtx.moveTo(btn.x + r, btn.y);
    targetCtx.lineTo(btn.x + btn.w - r, btn.y);
    targetCtx.quadraticCurveTo(btn.x + btn.w, btn.y, btn.x + btn.w, btn.y + r);
    targetCtx.lineTo(btn.x + btn.w, btn.y + btn.h - r);
    targetCtx.quadraticCurveTo(btn.x + btn.w, btn.y + btn.h, btn.x + btn.w - r, btn.y + btn.h);
    targetCtx.lineTo(btn.x + r, btn.y + btn.h);
    targetCtx.quadraticCurveTo(btn.x, btn.y + btn.h, btn.x, btn.y + btn.h - r);
    targetCtx.lineTo(btn.x, btn.y + r);
    targetCtx.quadraticCurveTo(btn.x, btn.y, btn.x + r, btn.y);
    targetCtx.closePath();

    targetCtx.fillStyle = isActiveFeedback
      ? feedback.isCorrect
        ? 'rgba(57, 255, 20, 0.24)'
        : 'rgba(255, 42, 109, 0.26)'
      : 'rgba(13, 20, 46, 0.88)';
    targetCtx.fill();

    targetCtx.strokeStyle = accentColor;
    targetCtx.lineWidth = isActiveFeedback ? 2.5 : 1.5;
    targetCtx.stroke();

    targetCtx.font = `bold 26px ${FONT_FAMILY}`;
    targetCtx.fillStyle = isActiveFeedback ? accentColor : COLORS.text;
    targetCtx.textAlign = 'center';
    targetCtx.textBaseline = 'middle';
    targetCtx.fillText(btn.char, btn.x + btn.w / 2, btn.y + btn.h / 2 + 1);
    targetCtx.restore();
  }

  /**
   * モバイルプレイ時の仮想キーパッド (0〜F) を描画する。
   */
  function drawVirtualKeypad() {
    const rects = getKeypadRects();
    const feedback = state.activeKeyFeedback;

    if (typeof document.createElement === 'function') {
      if (!keypadCacheCanvas) {
        keypadCacheCanvas = document.createElement('canvas');
        keypadCacheCanvas.width = Math.round(LOGICAL_WIDTH * currentDpr);
        keypadCacheCanvas.height = Math.round(LOGICAL_HEIGHT * currentDpr);
        const kpCtx = keypadCacheCanvas.getContext('2d');
        kpCtx.setTransform(currentDpr, 0, 0, currentDpr, 0, 0);
        for (const btn of rects) {
          drawKeypadButton(kpCtx, btn, null);
        }
      }
      ctx.drawImage(keypadCacheCanvas, 0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
      if (feedback && feedback.timer > 0) {
        const activeBtn = rects.find((b) => b.char === feedback.char);
        if (activeBtn) {
          drawKeypadButton(ctx, activeBtn, feedback);
        }
      }
      return;
    }

    for (const btn of rects) {
      drawKeypadButton(ctx, btn, feedback);
    }
  }

  /**
   * タイトル画面を描画する。
   */
  function drawTitleScreen() {
    drawNeonText('BINARY -> HEX', LOGICAL_WIDTH / 2, 155, {
      font: `bold 44px ${FONT_FAMILY}`,
      color: COLORS.cyan,
      blur: 18,
      align: 'center',
    });

    drawNeonText('NEON CONVERSION SPRINT', LOGICAL_WIDTH / 2, 205, {
      font: `bold 16px ${FONT_FAMILY}`,
      color: COLORS.magenta,
      blur: 10,
      align: 'center',
    });

    // ルールカード
    ctx.save();
    roundedRectPath(36, 275, LOGICAL_WIDTH - 72, 330, 12);
    ctx.fillStyle = COLORS.panelBg;
    ctx.fill();
    ctx.strokeStyle = 'rgba(0, 240, 255, 0.4)';
    ctx.lineWidth = 1.5;
    ctx.shadowColor = COLORS.cyan;
    ctx.shadowBlur = 12;
    ctx.stroke();
    ctx.restore();

    drawNeonText('SAMPLE', LOGICAL_WIDTH / 2, 320, {
      font: `bold 14px ${FONT_FAMILY}`,
      color: COLORS.muted,
      blur: 0,
      align: 'center',
    });

    drawNeonText('1010', LOGICAL_WIDTH / 2 - 58, 372, {
      font: `bold 38px ${FONT_FAMILY}`,
      color: COLORS.text,
      glowColor: COLORS.cyan,
      blur: 12,
      align: 'center',
    });
    drawNeonText('->', LOGICAL_WIDTH / 2 + 16, 372, {
      font: `bold 24px ${FONT_FAMILY}`,
      color: COLORS.magenta,
      blur: 8,
      align: 'center',
    });
    drawNeonText('A', LOGICAL_WIDTH / 2 + 76, 372, {
      font: `bold 38px ${FONT_FAMILY}`,
      color: COLORS.green,
      blur: 14,
      align: 'center',
    });

    const rules = [
      '・4桁の2進数を1問ずつランダムに出題',
      '・1桁の16進数 (0-9, A-F) を素早く入力',
      '・全部で10問',
      '・全問完了までの経過タイムを計測',
    ];
    rules.forEach((line, idx) => {
      drawNeonText(line, 66, 446 + idx * 34, {
        font: `15px ${FONT_FAMILY}`,
        color: COLORS.text,
        blur: 0,
      });
    });

    const bestText = state.bestTimeMs !== null ? `${formatSeconds(state.bestTimeMs)} s` : '--.-- s';
    drawNeonText(`BEST TIME: ${bestText}`, LOGICAL_WIDTH / 2, 642, {
      font: `bold 18px ${FONT_FAMILY}`,
      color: state.bestTimeMs !== null ? COLORS.green : COLORS.muted,
      blur: state.bestTimeMs !== null ? 10 : 0,
      align: 'center',
    });

    // スタートボタン演出
    const pulse = 0.65 + 0.35 * Math.sin(animTime * 4);
    ctx.save();
    roundedRectPath(95, 680, LOGICAL_WIDTH - 190, 76, 12);
    ctx.fillStyle = `rgba(0, 240, 255, ${0.12 + pulse * 0.08})`;
    ctx.fill();
    ctx.strokeStyle = COLORS.cyan;
    ctx.lineWidth = 2;
    ctx.shadowColor = COLORS.cyan;
    ctx.shadowBlur = 14 + pulse * 8;
    ctx.stroke();
    ctx.restore();

    drawNeonText('START GAME', LOGICAL_WIDTH / 2, 718, {
      font: `bold 24px ${FONT_FAMILY}`,
      color: COLORS.cyan,
      blur: 12,
      align: 'center',
    });

    const guideText = state.isMobile
      ? 'TAP SCREEN TO START'
      : 'PRESS SPACE / ENTER OR CLICK';
    drawNeonText(guideText, LOGICAL_WIDTH / 2, 804, {
      font: `bold 15px ${FONT_FAMILY}`,
      color: COLORS.yellow,
      blur: 8,
      align: 'center',
    });
  }

  /**
   * 結果パネルを下部エリアに描画する（10行の履歴はそのまま見せる）。
   */
  function drawResultPanel() {
    const correctCount = state.questions.filter((q) => q.isCorrect).length;
    const elapsedSec = formatSeconds(state.endTime - state.startTime);
    const bestText = state.bestTimeMs !== null ? `${formatSeconds(state.bestTimeMs)} s` : '--.-- s';

    const panelY = state.isMobile ? 656 : 758;
    const panelH = state.isMobile ? 278 : 176;
    const panelX = 26;
    const panelW = LOGICAL_WIDTH - 52;

    const panelBorderColor = state.isNewRecord ? COLORS.yellow : COLORS.green;
    ctx.save();
    roundedRectPath(panelX, panelY, panelW, panelH, 12);
    ctx.fillStyle = 'rgba(10, 15, 36, 0.92)';
    ctx.fill();
    if (state.isNewRecord) {
      ctx.globalAlpha = 0.25 + 0.75 * (0.5 + 0.5 * Math.sin(animTime * 10));
    }
    ctx.strokeStyle = panelBorderColor;
    ctx.lineWidth = 2;
    if (!state.isMobile) {
      ctx.shadowColor = panelBorderColor;
      ctx.shadowBlur = 14;
    }
    ctx.stroke();
    ctx.restore();

    if (state.isMobile) {
      drawNeonText(state.isNewRecord ? 'NEW RECORD!' : 'RESULT', LOGICAL_WIDTH / 2, panelY + 28, {
        font: `bold 18px ${FONT_FAMILY}`,
        color: state.isNewRecord ? COLORS.red : COLORS.magenta,
        blur: state.isNewRecord ? 12 : 8,
        align: 'center',
      });

      drawNeonText(`TIME: ${elapsedSec} s`, LOGICAL_WIDTH / 2, panelY + 68, {
        font: `bold 34px ${FONT_FAMILY}`,
        color: COLORS.yellow,
        blur: 14,
        align: 'center',
      });

      drawNeonText(`SCORE: ${correctCount} / ${state.totalSets}`, LOGICAL_WIDTH / 2, panelY + 110, {
        font: `bold 22px ${FONT_FAMILY}`,
        color: correctCount === state.totalSets ? COLORS.green : COLORS.cyan,
        blur: 10,
        align: 'center',
      });

      drawNeonText(`BEST: ${bestText}`, LOGICAL_WIDTH / 2, panelY + 148, {
        font: `bold 20px ${FONT_FAMILY}`,
        color: state.bestTimeMs !== null ? COLORS.red : COLORS.muted,
        blur: state.bestTimeMs !== null ? 10 : 0,
        align: 'center',
      });

      // リトライボタン
      ctx.save();
      roundedRectPath(panelX + 54, panelY + 186, panelW - 108, 64, 10);
      ctx.fillStyle = 'rgba(0, 240, 255, 0.16)';
      ctx.fill();
      ctx.strokeStyle = COLORS.cyan;
      ctx.lineWidth = 2;
      ctx.shadowColor = COLORS.cyan;
      ctx.shadowBlur = 12;
      ctx.stroke();
      ctx.restore();

      drawNeonText('TAP TO RETRY', LOGICAL_WIDTH / 2, panelY + 218, {
        font: `bold 20px ${FONT_FAMILY}`,
        color: COLORS.cyan,
        blur: 10,
        align: 'center',
      });
    } else {
      drawNeonText(`TIME: ${elapsedSec} s`, panelX + 28, panelY + 40, {
        font: `bold 30px ${FONT_FAMILY}`,
        color: COLORS.yellow,
        blur: 14,
      });

      drawNeonText(`SCORE: ${correctCount} / ${state.totalSets}`, panelX + panelW - 28, panelY + 40, {
        font: `bold 24px ${FONT_FAMILY}`,
        color: correctCount === state.totalSets ? COLORS.green : COLORS.cyan,
        blur: 10,
        align: 'right',
      });

      drawNeonText(`BEST: ${bestText}`, panelX + 28, panelY + 80, {
        font: `bold 20px ${FONT_FAMILY}`,
        color: state.bestTimeMs !== null ? COLORS.red : COLORS.muted,
        blur: state.bestTimeMs !== null ? 10 : 0,
      });

      if (state.isNewRecord) {
        drawNeonText('NEW RECORD!', panelX + panelW - 28, panelY + 80, {
          font: `bold 18px ${FONT_FAMILY}`,
          color: COLORS.red,
          blur: 12,
          align: 'right',
        });
      }

      ctx.save();
      roundedRectPath(panelX + 95, panelY + 112, panelW - 190, 46, 10);
      ctx.fillStyle = 'rgba(0, 240, 255, 0.14)';
      ctx.fill();
      ctx.strokeStyle = COLORS.cyan;
      ctx.lineWidth = 1.8;
      ctx.shadowColor = COLORS.cyan;
      ctx.shadowBlur = 10;
      ctx.stroke();
      ctx.restore();

      drawNeonText('SPACE / ENTER OR CLICK TO RETRY', LOGICAL_WIDTH / 2, panelY + 135, {
        font: `bold 16px ${FONT_FAMILY}`,
        color: COLORS.cyan,
        blur: 8,
        align: 'center',
      });
    }
  }

  /**
   * アニメーション用タイマーを更新する。
   */
  function update(dt) {
    animTime += dt;

    for (const q of state.questions) {
      if (q.feedbackTimer > 0) {
        q.feedbackTimer = Math.max(0, q.feedbackTimer - dt);
      }
    }

    if (state.activeKeyFeedback && state.activeKeyFeedback.timer > 0) {
      state.activeKeyFeedback.timer = Math.max(0, state.activeKeyFeedback.timer - dt);
      if (state.activeKeyFeedback.timer === 0) {
        state.activeKeyFeedback = null;
      }
    }
  }

  /**
   * 1フレーム全体を描画する。
   */
  function render() {
    drawBackground();

    if (state.phase === 'TITLE') {
      drawTitleScreen();
      return;
    }

    drawHeader();
    drawQuestionRows();

    if (state.phase === 'PLAYING') {
      if (state.isMobile) {
        drawVirtualKeypad();
      } else {
        drawDesktopFooter();
      }
    } else if (state.phase === 'RESULT') {
      drawResultPanel();
    }
  }

  /**
   * メインループ。
   */
  function loop(now) {
    const dt = Math.min((now - lastFrameTime) / 1000, 0.1);
    lastFrameTime = now;

    update(dt);
    render();
    requestAnimationFrame(loop);
  }

  // --- イベントリスナー ---

  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing || e.repeat) {
      return;
    }

    if (state.phase === 'TITLE' || state.phase === 'RESULT') {
      if (e.code === 'Space' || e.code === 'Enter') {
        e.preventDefault();
        startGame();
      }
      return;
    }

    if (state.phase === 'PLAYING') {
      if (/^[0-9a-fA-F]$/.test(e.key)) {
        e.preventDefault();
        submitHexInput(e.key);
      }
    }
  });

  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch' && !state.isMobile) {
      state.isMobile = true;
    }

    if (state.phase === 'TITLE') {
      startGame();
      return;
    }

    if (state.phase === 'RESULT') {
      if (performance.now() - state.resultEnteredAt >= RESULT_CLICK_GUARD_MS) {
        startGame();
      }
      return;
    }

    if (state.phase === 'PLAYING' && state.isMobile) {
      const { x, y } = toLogicalCoords(e.clientX, e.clientY);
      const rects = getKeypadRects();
      for (const btn of rects) {
        if (x >= btn.x && x <= btn.x + btn.w && y >= btn.y && y <= btn.y + btn.h) {
          submitHexInput(btn.char);
          break;
        }
      }
    }
  });

  window.addEventListener('resize', () => {
    state.isMobile = detectMobile();
    resizeCanvas();
  });

  if (coarsePointerQuery && coarsePointerQuery.addEventListener) {
    coarsePointerQuery.addEventListener('change', () => {
      state.isMobile = detectMobile();
    });
  }

  // 初期化・開始
  resizeCanvas();
  requestAnimationFrame(loop);
})();
