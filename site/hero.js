// The homepage terminal plays a short story of a rewrite, about 14 seconds long.
// Without this script, or with motion reduced, the page keeps the still screen in the markup.
// The story pauses while the figure is off screen or the tab is hidden.
(function () {
  "use strict";
  var figure = document.querySelector("figure.screen");
  if (!figure || !window.requestAnimationFrame) return;

  var LOOP = 14000;
  var TYPE_TEXT = "rewrite this in Rust";
  var TYPE_START = 1300;
  var TYPE_MS = 45;
  var T_OFFER = 2210;
  var T_ENTER = 2850;
  var T_RUN = 2950;
  var T_VERDICT = 11200;
  var STEPS = [
    { name: "Reading the project", start: 3000, end: 4200 },
    { name: "Writing the plan", start: 4200, end: 4900 },
    { name: "Recording the original", start: 4900, end: 5600 },
    { name: "Building the port", start: 5600, end: 6000 },
    { name: "Comparing the port", start: 6000, end: 10500, total: 60 },
    { name: "Checking the receipt", start: 10500, end: 11100 }
  ];
  var COMPARE = STEPS[4];
  var NOTE_FROM = COMPARE.start + 800;
  var NOTE_UNTIL = COMPARE.start + 4300;

  var WIDE_LOGO = [
    "  █▀▀▀▄ █▀▀▀▀ █     █ ▄▀▀▀▄      ╱╱╱╱╱╱╱╱╱╱╱╱╱ ╱╱╱╱╱╱╱  ╱╱╱╱╱   ╱╱╱╱    ╱╱╱╱     ╱╱╱      ╱╱╱",
    "  █▄▄▄▀ █▄▄▄  █  ▄  █ █▄▄▄█     ╱╱╱╱╱╱╱╱╱╱╱╱╱ ╱╱╱╱╱╱╱  ╱╱╱╱╱   ╱╱╱╱    ╱╱╱╱     ╱╱╱      ╱╱╱",
    "  █ ▀▄  █     █▄▀ ▀▄█ █   █    ╱╱╱╱╱╱╱╱╱╱╱╱╱ ╱╱╱╱╱╱╱  ╱╱╱╱╱   ╱╱╱╱    ╱╱╱╱     ╱╱╱      ╱╱╱",
    "  ▀   ▀ ▀▀▀▀▀ ▀     ▀ ▀   ▀   ╱╱╱╱╱╱╱╱╱╱╱╱╱ ╱╱╱╱╱╱╱  ╱╱╱╱╱   ╱╱╱╱    ╱╱╱╱     ╱╱╱      ╱╱╱"
  ];
  var WIDE_TAG = "  Rewrite in another language. Check that it behaves the same.                       0.3.0-beta.9";
  var WIDE_FOLDER = "  /home/you/json-server                          Go, Rust, JavaScript, TypeScript";
  var WIDE_FILES = "  JavaScript package, 42 files";

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  // Parts are plain strings or [text, class] pairs.
  function add(parent, parts) {
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (typeof p === "string") parent.appendChild(document.createTextNode(p));
      else parent.appendChild(el("span", p[1], p[0]));
    }
    return parent;
  }

  function makeInput(lead, area) {
    var line = el("span", "hero-line hero-home hero-input");
    line.appendChild(document.createTextNode(lead));
    line.appendChild(el("span", "t-line", "│ "));
    line.appendChild(el("span", "t-pink", "❯ "));
    var text = el("span", "hero-text");
    var pad = el("span", "hero-pad");
    line.appendChild(text);
    line.appendChild(el("span", "hero-cursor", "█"));
    line.appendChild(pad);
    line.appendChild(el("span", "t-line", "│"));
    return { line: line, text: text, pad: pad, area: area, last: null };
  }

  function updateInput(inp, t) {
    var n = Math.max(0, Math.min(TYPE_TEXT.length, Math.floor((t - TYPE_START) / TYPE_MS)));
    var typed = TYPE_TEXT.slice(0, n);
    if (inp.last !== typed) {
      inp.last = typed;
      inp.text.textContent = typed;
      inp.pad.textContent = " ".repeat(Math.max(0, inp.area - typed.length - 1));
    }
    inp.line.classList.toggle("is-typing", t >= TYPE_START && t < TYPE_START + TYPE_TEXT.length * TYPE_MS);
  }

  function makeOffer(lead, text) {
    var line = el("span", "hero-line hero-home hero-reveal hero-offer");
    line.appendChild(document.createTextNode(lead));
    line.appendChild(el("span", "t-pink", "❯ /rewrite --to rust  "));
    line.appendChild(document.createTextNode(text));
    return line;
  }

  function makeCmd(lead) {
    var line = el("span", "hero-line hero-reveal hero-cmd");
    line.appendChild(document.createTextNode(lead));
    line.appendChild(el("span", "t-pink", "❯ "));
    line.appendChild(el("span", "t-b", "rewa rewrite --to rust"));
    return line;
  }

  function makeVerdict() {
    var line = el("span", "hero-line hero-reveal hero-verdict");
    line.appendChild(document.createTextNode("  "));
    line.appendChild(el("span", "t-green", "✓ "));
    line.appendChild(el("span", "t-dim", "Done"));
    return line;
  }

  function makeStep() {
    var line = el("span", "hero-line hero-reveal hero-step");
    var sign = el("span", "hero-sign");
    var name = el("span", "hero-name");
    var rest = el("span", "hero-rest");
    line.appendChild(sign);
    line.appendChild(document.createTextNode(" "));
    line.appendChild(name);
    line.appendChild(rest);
    return { line: line, sign: sign, name: name, rest: rest };
  }

  function makeStepName() {
    var line = el("span", "hero-line hero-reveal hero-step");
    var sign = el("span", "hero-sign");
    var name = el("span", "hero-name");
    line.appendChild(sign);
    line.appendChild(document.createTextNode(" "));
    line.appendChild(name);
    return { line: line, sign: sign, name: name };
  }

  function makeStepRest() {
    var line = el("span", "hero-line hero-reveal hero-step");
    line.appendChild(document.createTextNode("    "));
    var rest = el("span", "hero-rest");
    line.appendChild(rest);
    return { line: line, rest: rest };
  }

  function markOf(step, t) {
    if (t >= step.end) return { sign: "✓", cls: "t-green", running: false };
    var frame = ((Math.floor((t - step.start) / 130) % 4) + 4) % 4;
    return { sign: "▘▝▗▖".charAt(frame), cls: frame % 2 ? "t-purple" : "t-pink", running: true };
  }

  function timeOf(step, t) {
    if (t >= step.end) return ((step.end - step.start) / 1000).toFixed(1) + " s";
    var ms = t - step.start;
    return ms >= 1000 ? Math.floor(ms / 1000) + " s" : "";
  }

  function compareDone(t) {
    var s = COMPARE.start;
    if (t <= s) return 0;
    if (t < s + 800) return 24 * (t - s) / 800;
    if (t <= s + 2400) return 24;
    if (t < s + 4300) return 24 + 36 * (t - s - 2400) / 1900;
    return 60;
  }

  var BAR_PARTS = "▏▎▍▌▋▊▉█";

  function barOf(done, total, width) {
    var share = total > 0 ? Math.min(1, Math.max(0, done / total)) : 0;
    var steps = Math.floor(share * width * 8);
    var full = Math.floor(steps / 8);
    var partial = steps % 8 ? BAR_PARTS.charAt(steps % 8 - 1) : "";
    var filled = "█".repeat(full) + partial;
    return { filled: filled, rest: "·".repeat(Math.max(0, width - filled.length)) };
  }

  function renderRest(restEl, step, t, barWidth) {
    var running = t < step.end;
    var time = timeOf(step, t);
    var parts = [];
    if (step.total) {
      var done = running ? Math.round(compareDone(t)) : step.total;
      var note = running && t >= NOTE_FROM && t < NOTE_UNTIL ? "2 differ so far" : "";
      parts.push(["bar", barOf(done, step.total, barWidth)]);
      parts.push(["count", done, step.total]);
      if (time) parts.push(["time", time, note ? 4 : 0]);
      if (note) parts.push(["note", note]);
    } else if (time) {
      parts.push(["time", time, 0]);
    }
    var key = parts.map(function (p) {
      if (p[0] === "bar") return p[1].filled + "|" + p[1].rest;
      return p.slice(1).join("|");
    }).join("/");
    if (restEl._key === key) return;
    restEl._key = key;
    restEl.textContent = "";
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      restEl.appendChild(document.createTextNode("  "));
      if (p[0] === "bar") {
        restEl.appendChild(el("span", "t-bar", p[1].filled));
        restEl.appendChild(el("span", "t-line", p[1].rest));
      } else if (p[0] === "count") {
        var total = String(p[2]);
        restEl.appendChild(el("span", "t-b", String(p[1]).padStart(total.length)));
        restEl.appendChild(document.createTextNode(" of " + total));
      } else if (p[0] === "time") {
        restEl.appendChild(el("span", "t-dim", p[2] ? p[1].padStart(p[2]) : p[1]));
      } else if (p[0] === "note") {
        restEl.appendChild(el("span", "t-warn", p[1]));
      }
    }
  }

  function renderStep(stepEl, step, t, barWidth) {
    var m = markOf(step, t);
    if (stepEl.sign.textContent !== m.sign) stepEl.sign.textContent = m.sign;
    stepEl.sign.className = "hero-sign " + m.cls;
    var padded = step.name + " ".repeat(Math.max(0, Math.max(20, step.name.length) - step.name.length));
    if (stepEl.name.textContent !== padded) stepEl.name.textContent = padded;
    stepEl.name.className = m.running ? "hero-name t-b" : "hero-name";
    if (stepEl.rest) renderRest(stepEl.rest, step, t, barWidth);
  }

  function renderStepName(stepEl, step, t) {
    var m = markOf(step, t);
    stepEl.sign.textContent = m.sign;
    stepEl.sign.className = "hero-sign " + m.cls;
    stepEl.name.textContent = step.name;
    stepEl.name.className = m.running ? "hero-name t-b" : "hero-name";
  }

  function buildStage(kind) {
    var wide = kind === "wide";
    var pre = el("pre", "hero-stage screen-" + kind);
    pre.style.setProperty("--cols", wide ? "98" : "50");
    pre.setAttribute("aria-hidden", "true");
    var count = wide ? 24 : 21;
    var firstLower = wide ? 10 : 6;
    var slots = [];
    var i;
    for (i = 0; i < count; i++) {
      slots.push(el("span", "hero-line"));
      pre.appendChild(slots[i]);
    }

    // The top of the screen stays the same through the story.
    if (wide) {
      for (i = 0; i < 4; i++) {
        slots[i].className = "hero-line t-logo";
        slots[i].textContent = WIDE_LOGO[i];
      }
      slots[5].className = "hero-line t-logo";
      slots[5].textContent = WIDE_TAG;
      add(slots[7], [
        ["  This folder ", "t-b"],
        ["────────────────────────────────", "t-line"],
        "   ",
        ["Ready on this computer ", "t-b"],
        ["─────────────────────────", "t-line"]
      ]);
      slots[8].textContent = WIDE_FOLDER;
      slots[9].textContent = WIDE_FILES;
    } else {
      add(slots[0], [
        " ",
        ["REWA ", "t-pink t-b"],
        ["╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱ ", "t-line"],
        ["0.3.0-beta.9", "t-dim"]
      ]);
      slots[2].textContent = " /home/you/json-server";
      slots[3].textContent = " JavaScript package, 42 files";
      slots[5].textContent = " Ready: Go, Rust, JavaScript, TypeScript";
    }

    var boxTop, boxBottom, input, offer, keys;
    if (wide) {
      boxTop = el("span", "hero-line hero-home t-line", "  ╭" + "─".repeat(93) + "╮");
      boxBottom = el("span", "hero-line hero-home t-line", "  ╰" + "─".repeat(93) + "╯");
      input = makeInput("  ", 90);
      offer = makeOffer("    ", "rewrite this project in Rust");
      keys = add(el("span", "hero-line hero-home"), [
        "    ↑↓ ", ["choose   ", "t-dim"], "enter ", ["run   ", "t-dim"],
        "tab ", ["complete   ", "t-dim"], "esc ", ["close", "t-dim"]
      ]);
    } else {
      boxTop = el("span", "hero-line hero-home t-line", " ╭" + "─".repeat(46) + "╮");
      boxBottom = el("span", "hero-line hero-home t-line", " ╰" + "─".repeat(46) + "╯");
      input = makeInput(" ", 43);
      offer = makeOffer("   ", "rewrite this project in…");
      keys = add(el("span", "hero-line hero-home"), [
        "   ↑↓ ", ["choose   ", "t-dim"], "enter ", ["run   ", "t-dim"],
        "tab ", ["complete", "t-dim"]
      ]);
    }

    var cmd = makeCmd(wide ? "    " : "   ");
    var verdict = makeVerdict();
    var steps = [];
    for (i = 0; i < STEPS.length; i++) {
      if (!wide && i === 4) steps.push({ a: makeStepName(), b: makeStepRest() });
      else steps.push(makeStep());
    }

    function clearLower() {
      for (var k = firstLower; k < count; k++) slots[k].textContent = "";
    }

    function mountHome() {
      clearLower();
      slots[wide ? 12 : 7].appendChild(boxTop);
      slots[wide ? 13 : 8].appendChild(input.line);
      slots[wide ? 14 : 9].appendChild(boxBottom);
      slots[wide ? 15 : 10].appendChild(offer);
      slots[wide ? 23 : 20].appendChild(keys);
    }

    function mountRun() {
      clearLower();
      slots[wide ? 12 : 7].appendChild(cmd);
      if (wide) {
        for (var k = 0; k < STEPS.length; k++) slots[14 + k].appendChild(steps[k].line);
        slots[21].appendChild(verdict);
      } else {
        slots[9].appendChild(steps[0].line);
        slots[10].appendChild(steps[1].line);
        slots[11].appendChild(steps[2].line);
        slots[12].appendChild(steps[3].line);
        slots[13].appendChild(steps[4].a.line);
        slots[14].appendChild(steps[4].b.line);
        slots[15].appendChild(steps[5].line);
        slots[17].appendChild(verdict);
      }
    }

    var mountedRun = null;

    function render(t) {
      var run = t >= T_ENTER;
      if (run !== mountedRun) {
        mountedRun = run;
        if (run) mountRun();
        else mountHome();
      }
      if (!run) {
        updateInput(input, t);
        offer.classList.toggle("is-on", t >= T_OFFER);
        return;
      }
      cmd.classList.toggle("is-on", t >= T_RUN);
      for (var k = 0; k < STEPS.length; k++) {
        var step = STEPS[k];
        var on = t >= step.start;
        if (wide) {
          steps[k].line.classList.toggle("is-on", on);
          renderStep(steps[k], step, t, 24);
        } else if (k === 4) {
          steps[4].a.line.classList.toggle("is-on", on);
          steps[4].b.line.classList.toggle("is-on", on);
          renderStepName(steps[4].a, step, t);
          renderRest(steps[4].b.rest, step, t, 10);
        } else {
          steps[k].line.classList.toggle("is-on", on);
          renderStep(steps[k], step, t, 10);
        }
      }
      verdict.classList.toggle("is-on", t >= T_VERDICT);
    }

    return { pre: pre, render: render };
  }

  var stages = null;
  var reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  var live = false;
  var raf = 0;
  var last = 0;
  var elapsed = 0;
  var inView = true;

  function render(t) {
    stages.wide.render(t);
    stages.narrow.render(t);
  }

  function frame(now) {
    raf = 0;
    if (!live) return;
    var dt = now - last;
    last = now;
    if (dt < 0) dt = 0;
    if (dt > 100) dt = 100;
    elapsed = (elapsed + dt) % LOOP;
    render(elapsed);
    raf = requestAnimationFrame(frame);
  }

  function canPlay() {
    return !reduced.matches && !document.hidden && inView;
  }

  function play() {
    if (live || !stages || !canPlay()) return;
    live = true;
    last = performance.now();
    if (!raf) raf = requestAnimationFrame(frame);
  }

  function pause() {
    live = false;
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  }

  var LABEL = "REWA start screen. The request rewrite this in Rust is typed into the input box, then a rewrite run shows its steps and ends with Done.";

  function enable() {
    if (!stages) {
      stages = { wide: buildStage("wide"), narrow: buildStage("narrow") };
      figure.appendChild(stages.wide.pre);
      figure.appendChild(stages.narrow.pre);
    }
    figure.classList.add("is-live");
    figure.setAttribute("role", "img");
    figure.setAttribute("aria-label", LABEL);
    render(elapsed);
    play();
  }

  function sync() {
    if (reduced.matches) {
      pause();
      elapsed = 0;
      figure.classList.remove("is-live");
      figure.removeAttribute("role");
      figure.removeAttribute("aria-label");
    } else {
      enable();
      if (canPlay()) play();
      else pause();
    }
  }

  if (!reduced.matches) enable();

  if (reduced.addEventListener) reduced.addEventListener("change", sync);
  else if (reduced.addListener) reduced.addListener(sync);

  if ("IntersectionObserver" in window) {
    new IntersectionObserver(function (entries) {
      inView = entries[0].isIntersecting;
      if (canPlay()) play();
      else pause();
    }, { threshold: 0.01 }).observe(figure);
  }

  document.addEventListener("visibilitychange", function () {
    if (canPlay()) play();
    else pause();
  });
})();
