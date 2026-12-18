/**
 * Deterministic local scaffolds used by dry mode (no API key). Live Kado
 * builds write their own files with the folder tools; these templates make
 * the build flow fully demoable offline and give dry mode real files to write.
 */

export interface ScaffoldFile {
  path: string;
  content: string;
}

type BuildKind = "game" | "app" | "site";

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

function titleFrom(goal: string): string {
  let clean = goal
    .replace(/\s+/g, " ")
    .trim()
    .replace(
      /^(please\s+)?(build|create|make|design|develop|code|write)\s+(me\s+)?(a|an|the)?\s*/i,
      "",
    )
    .replace(/\s+(as|in)\s+(a\s+)?single[\s\S]*$/i, "")
    .replace(/\s+(inside|in)\s+this\s+folder[\s\S]*$/i, "")
    .replace(/\s+using\s+[\s\S]*$/i, "")
    .replace(/[.!?]+$/, "")
    .trim();
  if (clean.length > 48) {
    const words = clean.split(" ").slice(0, 7).join(" ");
    clean = words.slice(0, 48).trim() || clean.slice(0, 48).trim();
  }
  const title = clean || "CadoBoard Build";
  return title.charAt(0).toUpperCase() + title.slice(1);
}

function kindOf(goal: string): BuildKind {
  const text = goal.toLowerCase();
  if (
    /\b(game|playable|play|snake|pong|tetris|arcade|shooter|platformer|puzzle|clicker|maze|flappy|breakout|invader|asteroids?|runner|memory match|tic[- ]tac[- ]toe|chess|game of life)\b/.test(
      text,
    )
  ) {
    return "game";
  }
  if (/\b(website|web site|landing|homepage|portfolio|blog|brochure|marketing page|landing page)\b/.test(text)) {
    return "site";
  }
  return "app";
}

function htmlShell(title: string, kicker: string, lede: string, body: string, extraClass = ""): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <link rel="stylesheet" href="style.css" />
</head>
<body${extraClass ? ` class="${extraClass}"` : ""}>
  <main class="shell">
    <header class="hero">
      <p class="kicker">${escapeHtml(kicker)}</p>
      <h1>${escapeHtml(title)}</h1>
      <p class="lede">${escapeHtml(lede)}</p>
    </header>
${body}
  </main>
  <script src="app.js"></script>
</body>
</html>
`;
}

const BASE_CSS = `:root {
  color-scheme: dark;
  --bg: #071014;
  --panel: #0e1c20;
  --line: #1d3a3f;
  --mint: #5ef2c0;
  --text: #e8fbf6;
  --dim: #93b4b2;
  --accent: #5ef2c0;
}

* { box-sizing: border-box; }

body {
  margin: 0;
  min-height: 100vh;
  font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  background:
    radial-gradient(1000px 600px at 80% -10%, rgba(94, 242, 192, 0.16), transparent 60%),
    var(--bg);
  color: var(--text);
}

.shell {
  width: min(960px, 100%);
  margin: 0 auto;
  padding: 32px 20px 48px;
  display: flex;
  flex-direction: column;
  gap: 22px;
}

.kicker {
  margin: 0 0 8px;
  font-size: 11px;
  letter-spacing: 0.22em;
  color: var(--accent);
  text-transform: uppercase;
}

h1 {
  margin: 0;
  font-size: clamp(28px, 4.5vw, 44px);
  line-height: 1.05;
  letter-spacing: -0.02em;
}

.lede {
  margin: 10px 0 0;
  max-width: 62ch;
  color: var(--dim);
  line-height: 1.55;
}

.card,
.stage-card {
  background: linear-gradient(180deg, rgba(20, 40, 44, 0.86), rgba(10, 20, 24, 0.92));
  border: 1px solid var(--line);
  border-radius: 16px;
  padding: 16px;
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.3);
}

button,
input { font: inherit; }

button {
  cursor: pointer;
  border: 1px solid rgba(94, 242, 192, 0.45);
  background: rgba(94, 242, 192, 0.12);
  color: #eafff9;
  border-radius: 10px;
  padding: 10px 16px;
  font-weight: 600;
  transition: transform 0.12s, background 0.15s;
}

button:hover { background: rgba(94, 242, 192, 0.22); }
button:active { transform: translateY(1px); }

input[type="text"],
input[type="search"] {
  width: 100%;
  padding: 11px 13px;
  border-radius: 10px;
  border: 1px solid var(--line);
  background: #071114;
  color: var(--text);
  outline: none;
}

input:focus { border-color: rgba(94, 242, 192, 0.6); }
`;

const GAME_CSS = `${BASE_CSS}
.hud {
  display: flex;
  gap: 16px;
  flex-wrap: wrap;
  align-items: center;
  margin-bottom: 12px;
  font-size: 13px;
  color: var(--dim);
}

.hud b { color: var(--text); }
.hud #status { margin-left: auto; color: var(--mint); }

canvas {
  width: 100%;
  height: auto;
  display: block;
  border-radius: 12px;
  background: #050b0e;
  border: 1px solid var(--line);
  touch-action: none;
  cursor: pointer;
}

.controls {
  margin-top: 12px;
  display: flex;
  justify-content: flex-end;
}
`;

const APP_CSS = `${BASE_CSS}
.row { display: flex; gap: 10px; }

.todo-list {
  list-style: none;
  padding: 0;
  margin: 16px 0 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.todo-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: rgba(7, 17, 20, 0.7);
}

.todo-item span { flex: 1; line-height: 1.4; }
.todo-item.done span { text-decoration: line-through; color: var(--dim); }

.todo-item button {
  padding: 4px 9px;
  font-size: 12px;
  background: transparent;
  border-color: var(--line);
  color: var(--dim);
}

.empty { margin: 16px 0 0; color: var(--dim); font-size: 13px; }

.toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-top: 14px;
  font-size: 12px;
  color: var(--dim);
}

.toolbar button {
  padding: 6px 10px;
  font-size: 12px;
  background: transparent;
  border-color: var(--line);
  color: var(--dim);
}
`;

const SITE_CSS = `${BASE_CSS}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 14px;
}

.feature {
  padding: 14px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: rgba(7, 17, 20, 0.55);
}

.feature h3 { margin: 0 0 6px; font-size: 16px; }
.feature p { margin: 0; color: var(--dim); font-size: 14px; line-height: 1.5; }

.cta-row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 16px;
  align-items: center;
}

.cta-row input { flex: 1; min-width: 200px; }
.cta-row button { flex: none; }
.toast { min-height: 20px; margin: 10px 0 0; color: var(--mint); font-size: 13px; }

footer {
  color: var(--dim);
  font-size: 12px;
  text-align: center;
}
footer p { margin: 0; }
`;

const GAME_JS = `(function () {
  "use strict";
  var canvas = document.getElementById("game");
  var ctx = canvas.getContext("2d");
  var scoreEl = document.getElementById("score");
  var livesEl = document.getElementById("lives");
  var statusEl = document.getElementById("status");
  var restartBtn = document.getElementById("restart");
  var W = canvas.width;
  var H = canvas.height;
  var paddle = { w: 112, h: 12, x: (W - 112) / 2, y: H - 28, speed: 7 };
  var ball = { x: W / 2, y: H - 52, r: 7, dx: 0, dy: 0, speed: 4.6, launched: false };
  var bricks = [];
  var cols = 8;
  var rows = 4;
  var gap = 8;
  var offX = 36;
  var offY = 36;
  var bw = (W - offX * 2 - gap * (cols - 1)) / cols;
  var bh = 20;
  var score = 0;
  var lives = 3;
  var state = "ready";
  var keys = {};
  var colors = ["#5ef2c0", "#63d7ff", "#ffd166", "#ff8fab", "#c2a1ff", "#8ef58f", "#ffb26b", "#7fe3d4"];

  function resetBricks() {
    bricks = [];
    for (var r = 0; r < rows; r += 1) {
      for (var c = 0; c < cols; c += 1) {
        bricks.push({
          x: offX + c * (bw + gap),
          y: offY + r * (bh + gap),
          w: bw,
          h: bh,
          alive: true,
          color: colors[(r + c) % colors.length],
          points: (rows - r) * 10
        });
      }
    }
  }

  function resetBall() {
    ball.x = paddle.x + paddle.w / 2;
    ball.y = paddle.y - ball.r - 2;
    ball.dx = 0;
    ball.dy = 0;
    ball.launched = false;
    state = "ready";
    statusEl.textContent = "Click, tap or press Space to launch";
  }

  function resetGame() {
    score = 0;
    lives = 3;
    scoreEl.textContent = "0";
    livesEl.textContent = "3";
    paddle.x = (W - paddle.w) / 2;
    resetBricks();
    resetBall();
  }

  function launch() {
    if (state === "over" || state === "won" || ball.launched) return;
    ball.launched = true;
    state = "playing";
    var angle = Math.random() * 0.7 - 0.35;
    ball.dx = Math.sin(angle) * ball.speed;
    ball.dy = -Math.cos(angle) * ball.speed;
    statusEl.textContent = "Keep it alive!";
  }

  function loseLife() {
    lives -= 1;
    livesEl.textContent = String(lives);
    if (lives <= 0) {
      state = "over";
      ball.launched = false;
      ball.dx = 0;
      ball.dy = 0;
      statusEl.textContent = "Game over — press Restart or Space";
    } else {
      resetBall();
    }
  }

  function step() {
    if (keys.ArrowLeft || keys.a || keys.A) paddle.x -= paddle.speed;
    if (keys.ArrowRight || keys.d || keys.D) paddle.x += paddle.speed;
    paddle.x = Math.max(8, Math.min(W - paddle.w - 8, paddle.x));

    if (state === "ready") {
      ball.x = paddle.x + paddle.w / 2;
      ball.y = paddle.y - ball.r - 2;
    } else if (state === "playing") {
      ball.x += ball.dx;
      ball.y += ball.dy;
      if (ball.x < ball.r) { ball.x = ball.r; ball.dx = Math.abs(ball.dx); }
      if (ball.x > W - ball.r) { ball.x = W - ball.r; ball.dx = -Math.abs(ball.dx); }
      if (ball.y < ball.r) { ball.y = ball.r; ball.dy = Math.abs(ball.dy); }

      if (
        ball.dy > 0 &&
        ball.y + ball.r >= paddle.y &&
        ball.y - ball.r <= paddle.y + paddle.h &&
        ball.x >= paddle.x - ball.r &&
        ball.x <= paddle.x + paddle.w + ball.r
      ) {
        var hit = (ball.x - (paddle.x + paddle.w / 2)) / (paddle.w / 2);
        hit = Math.max(-1, Math.min(1, hit));
        var speedNow = Math.min(8.5, Math.hypot(ball.dx, ball.dy) + 0.06);
        var angle = hit * 1.05;
        ball.dx = Math.sin(angle) * speedNow;
        ball.dy = -Math.cos(angle) * speedNow;
        ball.y = paddle.y - ball.r - 0.5;
      }

      if (ball.y - ball.r > H) loseLife();

      for (var i = 0; i < bricks.length; i += 1) {
        var b = bricks[i];
        if (!b.alive) continue;
        if (
          ball.x + ball.r > b.x &&
          ball.x - ball.r < b.x + b.w &&
          ball.y + ball.r > b.y &&
          ball.y - ball.r < b.y + b.h
        ) {
          b.alive = false;
          score += b.points;
          scoreEl.textContent = String(score);
          var overlapX = Math.min(ball.x + ball.r - b.x, b.x + b.w - (ball.x - ball.r));
          var overlapY = Math.min(ball.y + ball.r - b.y, b.y + b.h - (ball.y - ball.r));
          if (overlapX < overlapY) ball.dx = -ball.dx;
          else ball.dy = -ball.dy;
          break;
        }
      }

      if (bricks.every(function (br) { return !br.alive; })) {
        state = "won";
        ball.launched = false;
        statusEl.textContent = "You cleared the board! Press Restart or Space";
      }
    }
  }

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function draw() {
    ctx.fillStyle = "#050b0e";
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = "rgba(94,242,192,0.05)";
    ctx.lineWidth = 1;
    for (var gx = 0; gx < W; gx += 40) {
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, H);
      ctx.stroke();
    }
    for (var gy = 0; gy < H; gy += 40) {
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(W, gy);
      ctx.stroke();
    }
    bricks.forEach(function (b) {
      if (!b.alive) return;
      ctx.globalAlpha = 0.9;
      ctx.fillStyle = b.color;
      roundRect(b.x, b.y, b.w, b.h, 5);
      ctx.fill();
      ctx.globalAlpha = 1;
    });
    ctx.fillStyle = "#5ef2c0";
    roundRect(paddle.x, paddle.y, paddle.w, paddle.h, 6);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(ball.x, ball.y, ball.r, 0, Math.PI * 2);
    ctx.fillStyle = "#f4fffb";
    ctx.fill();

    if (state === "ready" || state === "over" || state === "won") {
      ctx.fillStyle = "rgba(232,251,246,0.85)";
      ctx.font = "600 18px system-ui, sans-serif";
      ctx.textAlign = "center";
      var msg = state === "ready"
        ? "Click or press Space to launch"
        : state === "over"
          ? "Game over — Space to play again"
          : "Board cleared — Space to play again";
      ctx.fillText(msg, W / 2, H / 2 + 6);
      ctx.textAlign = "start";
    }
  }

  function frame() {
    step();
    draw();
    requestAnimationFrame(frame);
  }

  window.addEventListener("keydown", function (e) {
    keys[e.key] = true;
    if (e.key === " " || e.key === "ArrowLeft" || e.key === "ArrowRight") e.preventDefault();
    if (e.key === " ") {
      if (state === "over" || state === "won") resetGame();
      launch();
    }
  });
  window.addEventListener("keyup", function (e) { keys[e.key] = false; });

  function movePaddle(clientX) {
    var rect = canvas.getBoundingClientRect();
    var x = ((clientX - rect.left) / rect.width) * W;
    paddle.x = Math.max(8, Math.min(W - paddle.w - 8, x - paddle.w / 2));
  }

  canvas.addEventListener("mousemove", function (e) { movePaddle(e.clientX); });
  canvas.addEventListener("mousedown", function (e) {
    movePaddle(e.clientX);
    if (state === "over" || state === "won") resetGame();
    launch();
  });
  canvas.addEventListener("touchmove", function (e) {
    if (e.touches[0]) { movePaddle(e.touches[0].clientX); e.preventDefault(); }
  }, { passive: false });
  canvas.addEventListener("touchstart", function (e) {
    if (e.touches[0]) movePaddle(e.touches[0].clientX);
    if (state === "over" || state === "won") resetGame();
    launch();
    e.preventDefault();
  }, { passive: false });

  restartBtn.addEventListener("click", resetGame);
  resetGame();
  requestAnimationFrame(frame);
})();
`;

const APP_JS = `(function () {
  "use strict";
  var form = document.getElementById("todo-form");
  var input = document.getElementById("todo-input");
  var list = document.getElementById("todo-list");
  var empty = document.getElementById("empty");
  var count = document.getElementById("count");
  var clear = document.getElementById("clear");
  var todos = [];
  try {
    var saved = JSON.parse(localStorage.getItem("cadoboard-todo") || "[]");
    if (Array.isArray(saved)) {
      todos = saved.filter(function (item) {
        return item && typeof item.text === "string";
      }).map(function (item) {
        return { text: item.text, done: !!item.done };
      });
    }
  } catch (e) {
    todos = [];
  }

  function persist() {
    try { localStorage.setItem("cadoboard-todo", JSON.stringify(todos)); } catch (e) {}
  }

  function render() {
    list.innerHTML = "";
    todos.forEach(function (todo, index) {
      var li = document.createElement("li");
      li.className = "todo-item" + (todo.done ? " done" : "");

      var box = document.createElement("input");
      box.type = "checkbox";
      box.checked = !!todo.done;
      box.setAttribute("aria-label", "Toggle task");
      box.addEventListener("change", function () {
        todo.done = box.checked;
        persist();
        render();
      });

      var text = document.createElement("span");
      text.textContent = todo.text;

      var del = document.createElement("button");
      del.type = "button";
      del.textContent = "Remove";
      del.addEventListener("click", function () {
        todos.splice(index, 1);
        persist();
        render();
      });

      li.appendChild(box);
      li.appendChild(text);
      li.appendChild(del);
      list.appendChild(li);
    });

    var open = todos.filter(function (todo) { return !todo.done; }).length;
    empty.style.display = todos.length ? "none" : "block";
    count.textContent = todos.length + " task" + (todos.length === 1 ? "" : "s") + " · " + open + " open";
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var text = input.value.trim();
    if (!text) return;
    todos.unshift({ text: text, done: false });
    input.value = "";
    persist();
    render();
    input.focus();
  });

  clear.addEventListener("click", function () {
    todos = todos.filter(function (todo) { return !todo.done; });
    persist();
    render();
  });

  render();
})();
`;

const SITE_JS = `(function () {
  "use strict";
  var form = document.getElementById("cta-form");
  var email = document.getElementById("cta-email");
  var note = document.getElementById("cta-note");
  var year = document.getElementById("year");
  if (year) year.textContent = String(new Date().getFullYear());
  if (form) {
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var value = email.value.trim();
      if (!value) {
        note.textContent = "Type an email address first.";
        email.focus();
        return;
      }
      note.textContent = "Thanks! This static demo stored nothing — connect a backend to collect " + value + ".";
      email.value = "";
    });
  }
})();
`;

function gameFiles(title: string): ScaffoldFile[] {
  const body = `    <section class="stage-card">
      <div class="hud">
        <span>Score <b id="score">0</b></span>
        <span>Lives <b id="lives">3</b></span>
        <span id="status">Click, tap or press Space to launch</span>
      </div>
      <canvas id="game" width="720" height="440" aria-label="Playable brick breaker game"></canvas>
      <div class="controls"><button id="restart" type="button">Restart</button></div>
    </section>`;
  return [
    {
      path: "index.html",
      content: htmlShell(
        title,
        "CadoBoard Build · Game",
        "Move the paddle with the mouse, touch or the left/right arrow keys. Clear every brick to win.",
        body,
      ),
    },
    { path: "style.css", content: GAME_CSS },
    { path: "app.js", content: GAME_JS },
    { path: "README.md", content: readme(title, "A playable canvas brick-breaker game.", true) },
  ];
}

function appFiles(title: string): ScaffoldFile[] {
  const body = `    <section class="card">
      <form id="todo-form" class="row">
        <input id="todo-input" type="text" placeholder="What needs doing?" autocomplete="off" aria-label="New task" />
        <button type="submit">Add</button>
      </form>
      <ul id="todo-list" class="todo-list"></ul>
      <p id="empty" class="empty">Nothing here yet — add your first task above.</p>
      <div class="toolbar">
        <span id="count">0 tasks</span>
        <button id="clear" type="button">Clear completed</button>
      </div>
    </section>`;
  return [
    {
      path: "index.html",
      content: htmlShell(
        title,
        "CadoBoard Build · App",
        "A small local task app: add a task, tick it off, remove it or clear what is done. Tasks stay in this browser via localStorage.",
        body,
      ),
    },
    { path: "style.css", content: APP_CSS },
    { path: "app.js", content: APP_JS },
    { path: "README.md", content: readme(title, "A local to-do app saved in browser localStorage.", false) },
  ];
}

function siteFiles(title: string): ScaffoldFile[] {
  const body = `    <section class="card">
      <div class="grid">
        <article class="feature">
          <h3>No build step</h3>
          <p>Plain HTML, CSS and JavaScript — open index.html straight from the folder.</p>
        </article>
        <article class="feature">
          <h3>Responsive</h3>
          <p>A fluid layout that adapts cleanly from phones to wide desktop screens.</p>
        </article>
        <article class="feature">
          <h3>Easy to edit</h3>
          <p>Change the copy, colours and sections in three small hand-written files.</p>
        </article>
      </div>
      <form id="cta-form" class="cta-row">
        <input id="cta-email" type="text" placeholder="you@example.com" aria-label="Email address" />
        <button type="submit">Get in touch</button>
      </form>
      <p id="cta-note" class="toast" role="status"></p>
    </section>
    <footer><p>© <span id="year"></span> ${escapeHtml(title)} · built on CadoBoard</p></footer>`;
  return [
    {
      path: "index.html",
      content: htmlShell(
        title,
        "CadoBoard Build · Site",
        "A clean, responsive landing page with a friendly call to action. Edit the copy and colours to make it yours.",
        body,
      ),
    },
    { path: "style.css", content: SITE_CSS },
    { path: "app.js", content: SITE_JS },
    { path: "README.md", content: readme(title, "A responsive static landing page.", false) },
  ];
}

function readme(title: string, summary: string, isGame: boolean): string {
  return `# ${title}

${summary}

Built by the CadoBoard board into this folder.

## Files

- \`index.html\` — the page markup
- \`style.css\` — the visual design
- \`app.js\` — the interactive behaviour
- \`README.md\` — this guide

## Run it

Open \`index.html\` in any modern browser (double-click works). No install, build step or server is required.${isGame ? " Click or press Space to launch the ball; move the paddle with the mouse, touch or ← / →." : ""}

## Next steps

Edit any file and refresh the page. If the board ran in dry mode, this is its local stand-in scaffold — add a Kado key and ask again for real model-written code.
`;
}

/** Complete local file set for a build prompt (dry mode / fallback scaffold). */
export function dryScaffold(goal: string): ScaffoldFile[] {
  const title = titleFrom(goal);
  switch (kindOf(goal)) {
    case "game":
      return gameFiles(title);
    case "site":
      return siteFiles(title);
    default:
      return appFiles(title);
  }
}
