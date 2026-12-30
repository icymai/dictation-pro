"use strict";
// Dictation Pro: dictation practice with YouTube videos.
// Sections: saving, reading transcripts, comparing words, video player, practice screen, shadowing, word check,
// joining sentences, my videos, backup, bookmark, start.

const $ = (id) => document.getElementById(id);
const make = (tag, className, text) => {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
};
const icon = (name) => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", "#i-" + name);
  svg.setAttribute("aria-hidden", "true");
  svg.append(use);
  return svg;
};

// A phone or tablet: no mouse and no keyboard shortcuts. (The video player tells iPhones apart by itself.)
const touch = matchMedia("(hover: none) and (pointer: coarse)").matches;
document.documentElement.classList.toggle("touch", touch);

// ----- Saving -----
// The list of videos is small. Each video's sentences and progress are saved under their own name.
// The names below keep "echobloom", the app's first name: changing them would lose the saved videos.
const LIST_KEY = "echobloom.videos.v1";       // [{ id, title, total, done, spoken, at, openedAt }]
const VIDEO_KEY = "echobloom.video.";         // + id: { sentences: [{ start, end, text, parts? }], progress: { number: { hidden, revealed } }, spoken: { number: times } }
const SETTINGS_KEY = "echobloom.settings.v1";

function read(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch (e) { return fallback; }
}
function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (e) {
    notice("Your browser's storage is full, so this wasn't saved. Delete a video you've finished in My videos.");
    return false;
  }
}
function notice(text) { $("notice").textContent = text; $("notice").hidden = !text; }

const settings = Object.assign({ mode: "hard", speed: 1, repeat: 1, lead: 0, tail: 0.5, noVideo: false, noTranscript: false,
  activity: "dictation", along: false, hideWords: false, checkReady: false, backupAt: 0 }, read(SETTINGS_KEY, {}));
const saveSettings = () => write(SETTINGS_KEY, settings);

const videoList = () => read(LIST_KEY, []);
function updateMeta(id, change) {
  const list = videoList();
  const meta = list.find((v) => v.id === id);
  if (!meta) return;
  Object.assign(meta, change);
  write(LIST_KEY, list);
}

// Adds a video, or opens the saved one so your progress is kept. Gives back an error message, or "".
function addVideo(id, raw) {
  if (videoList().some((v) => v.id === id) && read(VIDEO_KEY + id, null)) return "";
  // Notes such as [Music] aren't speech
  const blocks = raw.map((b) => ({ start: b.start, text: b.text.replace(/\[[^\]]*\]|♪/g, " ").replace(/\s+/g, " ").trim() })).filter((b) => b.text);
  const sentences = toSentences(blocks, 0).filter((s) => tokens(s.text).length);
  if (!sentences.length) return "I couldn't find any sentences in that transcript.";
  if (!write(VIDEO_KEY + id, { sentences, progress: {} })) return "This video couldn't be saved.";
  const list = videoList().filter((v) => v.id !== id);
  list.push({ id, title: "", total: sentences.length, done: 0, at: 0, openedAt: Date.now() });
  write(LIST_KEY, list);
  return "";
}

// ----- Reading links, times and transcripts -----
function readVideoId(link) {
  const s = String(link).trim();
  if (/^[\w-]{11}$/.test(s)) return s;
  const m = s.match(/(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/))([\w-]{11})(?![\w-])/);
  return m ? m[1] : "";
}

function toSeconds(t) {
  if (typeof t === "number") return t;
  const parts = String(t).trim().split(":").map(Number);
  if (!parts.length || parts.some((n) => !isFinite(n))) return NaN;
  return parts.reduce((sum, n) => sum * 60 + n, 0);
}

function clock(s) {
  return Math.floor(s / 60) + ":" + (s % 60).toFixed(1).padStart(4, "0");
}

// YouTube copies "0:06", then "6 seconds" (for screen readers), then the words. Chapter titles are mixed in.
function parsePasted(raw) {
  const blocks = [];
  let lastWasTime = false;
  String(raw).split(/\r?\n/).forEach((line) => {
    let s = line.trim();
    if (!s || /^chapter \d+:/i.test(s)) return;
    const m = s.match(/^((?:\d+:)?\d{1,3}:\d{2})(?!\d)\s*(.*)$/);
    if (m) {
      blocks.push({ start: toSeconds(m[1]), text: "" });
      s = m[2];
      lastWasTime = true;
    }
    if (lastWasTime) {
      const rest = s.replace(/^(?:\d+ (?:hours?|minutes?|seconds?)(?:, | )?)+/i, "").trim();
      // Only a line that is nothing but a length ("1 minute, 5 seconds") is YouTube's; "30 seconds later" is speech
      if (s && !rest) { lastWasTime = false; return; }
    }
    if (!s || !blocks.length) return;
    const b = blocks[blocks.length - 1];
    b.text = (b.text + " " + s).trim();
    lastWasTime = false;
  });
  return blocks.filter((b) => b.text);
}

// A sentence over 22 words is hard to remember, so it is cut near its middle: after a comma, or before a joining word.
function cutLong(words) {
  if (words.length <= 22) return [words];
  const middle = words.length / 2;
  const best = (test) => {
    let at = 0;
    for (let i = 5; i <= words.length - 5; i++) if (test(i) && (!at || Math.abs(i - middle) < Math.abs(at - middle))) at = i;
    return at;
  };
  const at = best((i) => /[,;:—–]["')\]”’]*$/.test(words[i - 1].w)) ||
    best((i) => /^(and|but|because|so|or|when|while|if|which|who|that|where)$/i.test(words[i].w));
  return at ? [...cutLong(words.slice(0, at)), ...cutLong(words.slice(at))] : [words];
}

// Turns blocks into sentences. Inside a block, a word's time is estimated from its place in the text.
function toSentences(blocks, duration) {
  const words = [];
  blocks.forEach((b, i) => {
    const guess = b.start + Math.max(1.5, b.text.length / 14);
    const next = i + 1 < blocks.length ? blocks[i + 1].start : (duration || guess);
    const end = Math.max(b.start + 0.5, Math.min(next, b.start + Math.max(3, b.text.length / 8)));
    let at = 0;
    b.text.split(/\s+/).forEach((w) => {
      const from = b.start + (end - b.start) * (at / b.text.length);
      at += w.length + 1;
      const to = b.start + (end - b.start) * Math.min(1, at / b.text.length);
      words.push({ w, from, to, lastInBlock: at >= b.text.length });
    });
  });
  const punctuated = words.filter((x) => /[.?!]["')\]”’]*$/.test(x.w)).length >= words.length / 40;
  const out = [];
  let cur = [];
  const push = (part) => out.push({
    start: Math.round(part[0].from * 100) / 100, end: Math.round(part[part.length - 1].to * 100) / 100, text: part.map((x) => x.w).join(" "),
  });
  const flush = () => { if (cur.length) cutLong(cur).forEach(push); cur = []; };
  words.forEach((x) => {
    cur.push(x);
    const abbreviation = /^(mr|mrs|ms|dr|st|vs|prof|e\.g|i\.e|[a-z])\.$/i.test(x.w);
    const ends = /[.?!]["')\]”’]*$/.test(x.w) && !/(\.\.|…)["')\]”’]*$/.test(x.w) && !abbreviation;
    // Very short sentences ("Hi Phil.") join the next one in the same line; captions with no full stops are cut at their own lines.
    if (punctuated ? (ends && (cur.length >= 4 || x.lastInBlock)) || (cur.length >= 30 && x.lastInBlock)
                   : (x.lastInBlock && cur.length >= 6)) flush();
  });
  flush();
  return out;
}

// ----- Comparing words -----
const SAME = { ok: "okay", zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9",
  ten: "10", eleven: "11", twelve: "12", thirteen: "13", fourteen: "14", fifteen: "15", sixteen: "16", seventeen: "17", eighteen: "18",
  nineteen: "19", twenty: "20", thirty: "30", forty: "40", fifty: "50", sixty: "60", seventy: "70", eighty: "80", ninety: "90" };

// Capitals and punctuation don't matter; apostrophes inside a word do (its / it's)
function wordKey(w) {
  const k = w.toLowerCase().replace(/[’‘`´]/g, "'").replace(/[^\p{L}\p{N}']/gu, "").replace(/^'+|'+$/g, "");
  return Object.hasOwn(SAME, k) ? SAME[k] : k;
}

// "step-by-step," becomes three words, so it can be typed with or without the hyphens
function tokens(text) {
  const out = [];
  let before = "";
  String(text).split(/\s+/).filter(Boolean).forEach((chunk) => {
    chunk.replace(/([-–—/])(?=[\p{L}\p{N}])/gu, "$1\n").split("\n").forEach((show, i) => {
      const key = wordKey(show);
      const space = i === 0;
      if (key) { out.push({ show: before + show, key, space }); before = ""; }
      else if (out.length) out[out.length - 1].show += (space ? " " : "") + show;
      else before += show + " ";
    });
  });
  return out;
}

// Finds the longest run of matching words in the right order. Gives back which words matched on each side.
function match(target, typed) {
  const n = target.length, m = typed.length;
  const best = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    best[i][j] = target[i].key === typed[j].key ? best[i + 1][j + 1] + 1 : Math.max(best[i + 1][j], best[i][j + 1]);
  }
  const found = new Set(), used = new Set();
  for (let i = 0, j = 0; i < n && j < m;) {
    if (target[i].key === typed[j].key) { found.add(i++); used.add(j++); }
    else if (best[i + 1][j] >= best[i][j + 1]) i++;
    else j++;
  }
  return { found, used };
}

// Which words are hidden: all in Hard, about 6 in 10 in Normal, 3 in 10 in Easy. Always the same ones for a sentence.
function hiddenWords(words, number, mode) {
  if (mode === "hard") return new Set(words.keys());
  const share = mode === "easy" ? 0.3 : 0.6;
  const order = words.map((w, i) => ({ i, rank: ((i * 7919 + number * 104729 + w.key.length * 31) % 97) - (mode === "easy" && w.key.length > 3 ? 60 : 0) }));
  order.sort((a, b) => a.rank - b.rank || a.i - b.i);
  return new Set(order.slice(0, Math.max(1, Math.round(words.length * share))).map((x) => x.i));
}

// ----- Video player -----
let apiReady = null;
function loadApi() {
  apiReady = apiReady || new Promise((resolve, reject) => {
    window.onYouTubeIframeAPIReady = resolve;
    const s = document.createElement("script");
    s.src = "https://www.youtube.com/iframe_api";
    s.onerror = () => { apiReady = null; reject(new Error("offline")); };
    document.head.append(s);
  });
  return apiReady;
}

let player = null, playerReady = false, watcher = 0, playing = false;

const PLAYER_ERRORS = {
  2: "This link doesn't look right.", 5: "The player had a problem. Try again.",
  100: "This video was removed or is private.",
  101: "The owner doesn't allow this video on other websites.",
  150: "The owner doesn't allow this video on other websites.",
  153: "YouTube can't see which website this is. Open Dictation Pro with start.command, not by double-clicking index.html.",
};


function closePlayer() {
  clearInterval(watcher);
  setPlaying(false);
  playerReady = false;
  if (player) player.destroy();
  player = null;
}

async function openPlayer(id) {
  closePlayer();
  $("player-box").replaceChildren(Object.assign(make("div"), { id: "player" }));
  $("video-msg").textContent = "";
  try { await loadApi(); } catch (e) {
    $("video-msg").textContent = "YouTube's player didn't load. Check your internet, then refresh the page.";
    return;
  }
  if (!now || now.id !== id || player) return;
  captionTries = 0;
  // If you leave before YouTube is ready, its late messages belong to a closed player and are ignored
  const mine = player = new YT.Player("player", {
    videoId: id,
    playerVars: { playsinline: 1, rel: 0 },
    events: {
      onReady: () => {
        if (player !== mine) return;
        playerReady = true;
        const title = player.getVideoData().title;
        if (title) { updateMeta(id, { title }); showTitle(title); }
      },
      onApiChange: hideCaptions,
      onError: (e) => { if (player === mine) $("video-msg").textContent = PLAYER_ERRORS[e.data] || "YouTube had a problem (error " + e.data + "). Refresh the page."; },
    },
  });
}

// Captions on the video would give the answers away. YouTube loads them a little after the video starts,
// so this runs a few times per video, then stops, so you can still turn them on yourself with the CC button.
let captionTries = 0;
function hideCaptions() {
  if (!player || captionTries >= 4) return;
  captionTries++;
  try {
    player.unloadModule("captions");
    player.setOption("captions", "track", {});
  } catch (e) { /* this video has none */ }
}

function setPlaying(on) {
  playing = on;
  $("play").replaceChildren(icon(on ? "pause" : "play"));
  $("play").setAttribute("aria-label", on ? "Pause" : "Play");
}

// Phones let a page play sound later only if it has already played some right after a tap. This plays a moment of silence.
let unlocked = false;
function unlockSound() {
  if (unlocked || !touch) return;
  unlocked = true;
  me.src = "data:audio/wav;base64,UklGRiwAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQgAAACAgICAgICAgA==";
  me.play().catch(() => {});
}

function pauseVideo() {
  clearInterval(watcher);
  if (player) $("video-msg").textContent = "";
  if (!playing) return;
  player.pauseVideo();
  setPlaying(false);
}

// along: you are recording at the same time. then: what to do when the sentence has played to its end.
function playSentence({ along = false, times = settings.repeat, then = null } = {}) {
  if (!playerReady) { $("video-msg").textContent = $("video-msg").textContent || "The video is still loading. Try again in a moment."; return; }
  $("video-msg").textContent = "";
  if (!along) { cancelVoice(); drawVoice(); }
  clearInterval(watcher);
  const s = now.sentences[now.at];
  const from = Math.max(0, s.start - settings.lead), to = s.end + settings.tail;
  let left = along ? 1 : times, arrived = false, asked = Date.now(), refused = false;
  const go = () => { arrived = false; asked = Date.now(); player.seekTo(from, true); player.playVideo(); };
  player.setPlaybackRate(settings.speed);
  go();
  setPlaying(true);
  watcher = setInterval(() => {
    const t = player.getCurrentTime();
    // After a jump the player can report the old place for a moment
    if (!arrived) {
      const state = player.getPlayerState();
      arrived = state === 1 && t >= from - 1 && t < to;
      if (arrived) {
        hideCaptions();
        if (refused) { refused = false; $("video-msg").textContent = ""; setPlaying(true); }
      } else if (refused && state === 1) {
        // You started the video yourself, from its beginning: go to the sentence
        if (Date.now() - asked > 1000) go();
      } else if (!refused && state !== 1 && state !== 3 && Date.now() - asked > 3000) {
        // An iPhone plays sound only after a tap on the video itself. Keep waiting for that tap.
        refused = true;
        asked = 0;
        setPlaying(false);
        $("video-msg").textContent = "Tap the video once to start it. After that, the buttons work.";
      }
      return;
    }
    if (t < to && player.getPlayerState() !== 0) return;
    if (--left > 0) return go();
    pauseVideo();
    if (then) then();
  }, 30);
}

function togglePlay() {
  if (playing) pauseVideo(); else playSentence();
}

// ----- Practice screen -----
let now = null;    // { id, sentences, progress, spoken, parts, part, at }
let work = null;   // the sentence on screen: { words, hidden, revealed, complete, typed }

// Long videos are practised in parts of about 5 minutes
function makeParts(sentences) {
  const last = sentences.length - 1;
  if (sentences[last].end < 480) return [{ from: 0, to: last }];
  const parts = [];
  let from = 0;
  sentences.forEach((s, i) => {
    if (s.start - sentences[from].start >= 300 && sentences[last].end - s.start >= 90) { parts.push({ from, to: i - 1 }); from = i; }
  });
  parts.push({ from, to: last });
  return parts;
}

const clockShort = (s) => clock(Math.floor(s)).replace(/\.0$/, "");
const partOf = (i) => now.parts.findIndex((p) => i >= p.from && i <= p.to);
const shadowing = () => settings.activity === "shadowing";
const isDone = (i) => Object.hasOwn(shadowing() ? now.spoken : now.progress, i);

function saveProgress() {
  const saved = write(VIDEO_KEY + now.id, { sentences: now.sentences, progress: now.progress, spoken: now.spoken });
  updateMeta(now.id, { total: now.sentences.length, done: Object.keys(now.progress).length, spoken: Object.keys(now.spoken).length });
  return saved;
}

function showTitle(title) {
  $("title").textContent = title || "Your video";
  document.title = title ? title + " | Dictation Pro" : "Dictation Pro";
}

function openVideo(id) {
  const meta = videoList().find((v) => v.id === id);
  const data = read(VIDEO_KEY + id, null);
  if (!meta || !data) return "That video isn't saved in this browser. Send it again from YouTube.";
  now = { id, sentences: data.sentences, progress: data.progress || {}, spoken: data.spoken || {}, parts: makeParts(data.sentences), part: -1, at: 0 };
  updateMeta(id, { openedAt: Date.now() });
  showTitle(meta.title);
  editing = false;
  showPanels();
  goTo(Math.min(meta.at || 0, now.sentences.length - 1), false);
  openPlayer(id);
  return "";
}

function goTo(i, play) {
  if (i < 0 || i >= now.sentences.length) return;
  now.at = i;
  updateMeta(now.id, { at: i });
  cancelVoice();
  pauseVideo();
  const part = partOf(i);
  if (part !== now.part) { now.part = part; drawRows(); }
  newWork(isDone(i));
  markRow();
  if (play) playSentence();
}

function newWork(complete) {
  const words = tokens(now.sentences[now.at].text);
  work = { words, hidden: hiddenWords(words, now.at, settings.mode), revealed: new Set(), complete, typed: "" };
  drawExercise();
}

function eyeButton(i, className) {
  const b = make("button", className);
  b.type = "button";
  b.setAttribute("aria-label", "Show word " + (i + 1));
  b.append(icon("eye"));
  b.onclick = () => reveal(i);
  return b;
}

// Where you are: the count and the buttons that depend on it
function drawPlace() {
  const p = now.parts[now.part];
  $("count").textContent = (now.at - p.from + 1) + " / " + (p.to - p.from + 1);
  $("prev").disabled = now.at === 0;
  $("skip").disabled = now.at === now.sentences.length - 1;
  $("main-action").textContent = !shadowing() && !work.complete ? "Check" : now.at === p.to ? "Finish" : "Next";
}

function drawExercise() {
  const { words, hidden } = work;
  const area = $("exercise");
  area.replaceChildren();
  say("");
  document.querySelectorAll("#activities button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.activity === settings.activity)));
  $("modes").hidden = shadowing();
  drawPlace();
  document.querySelectorAll("#modes button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === settings.mode)));
  if (shadowing()) return drawShadow();
  $("show-all").textContent = work.complete ? "Practise this sentence again" : "Show all words";

  if (work.complete) {
    const box = make("div", "box complete");
    words.forEach((w, i) => {
      if (i && w.space) box.append(" ");
      box.append(make("span", work.revealed.has(i) ? "peeked" : "", w.show));
    });
    area.append(box);
    $("tip").textContent = touch ? "" : "Press Enter to continue.";
    // The answer itself gets the focus, so a last Space or full stop doesn't press a button
    box.tabIndex = -1;
    box.focus({ preventScroll: true });
    return;
  }

  const label = "Type what you hear";
  if (settings.mode === "hard") {
    const box = make("label", "box");
    const input = make("textarea");
    input.id = "answer";
    input.value = work.typed;
    input.placeholder = "Type your answer here...";
    input.enterKeyHint = "done";
    ["autocomplete", "autocapitalize", "autocorrect"].forEach((a) => input.setAttribute(a, "off"));
    input.spellcheck = false;
    input.oninput = () => { work.typed = input.value; say(""); drawChips(false); if (solved()) complete(); };
    box.append(make("span", "label", label), input);
    area.append(box, make("div", "chips"));
    $("tip").textContent = "Words you get right turn green. Words you show count against your score.";
    drawChips(false);
    input.focus({ preventScroll: true });
    return;
  }

  const box = make("div", "box");
  const line = make("div", "blanks");
  words.forEach((w, i) => {
    if (!hidden.has(i)) return line.append(make("span", "given", w.show));
    const blank = make("span", "blank");
    const input = make("input");
    input.type = "text";
    input.dataset.i = i;
    input.style.width = Math.max(3, w.key.length + 2) + "ch";
    input.setAttribute("aria-label", "Word " + (i + 1) + ", " + w.key.length + " letters");
    input.placeholder = "*".repeat(w.key.length);
    input.enterKeyHint = "done";
    ["autocomplete", "autocapitalize", "autocorrect"].forEach((a) => input.setAttribute(a, "off"));
    input.spellcheck = false;
    input.oninput = () => {
      input.classList.remove("bad");
      input.classList.toggle("ok", wordKey(input.value) === w.key);
      if (solved()) complete();
    };
    blank.append(eyeButton(i), input);
    line.append(blank);
  });
  box.append(make("span", "label", label), line);
  area.append(box);
  $("tip").textContent = touch ? "Space goes to the next word." : "Press Space for the next word and Backspace to go back.";
  line.querySelector("input").focus({ preventScroll: true });
}

function drawChips(checked) {
  const { found } = match(work.words, tokens(work.typed));
  document.querySelector(".chips").replaceChildren(...work.words.map((w, i) => {
    if (work.revealed.has(i)) return make("span", "chip peek", w.show);
    if (found.has(i)) return make("span", "chip ok", w.show);
    const chip = eyeButton(i, "chip" + (checked ? " miss" : ""));
    chip.append(make("span", "", "*".repeat(w.key.length)));
    return chip;
  }));
}

const blanks = () => Array.from(document.querySelectorAll(".blank input"));

function solved() {
  if (settings.mode !== "hard") return blanks().every((b) => work.revealed.has(Number(b.dataset.i)) || wordKey(b.value) === work.words[b.dataset.i].key);
  const typed = tokens(work.typed);
  const { found, used } = match(work.words, typed);
  // Shown words may be typed or left out, but nothing extra may stay in the answer
  return used.size === typed.length && work.words.every((w, i) => found.has(i) || work.revealed.has(i));
}

function reveal(i) {
  work.revealed.add(i);
  if (solved()) return complete();
  if (settings.mode === "hard") { drawChips(false); $("answer").focus(); return; }
  const input = blanks().find((b) => Number(b.dataset.i) === i);
  input.value = work.words[i].show;
  input.readOnly = true;
  input.className = "peek";
  moveBlank(input, 1);
}

function moveBlank(from, step) {
  const open = blanks().filter((b) => b === from || !b.readOnly);
  const to = open[open.indexOf(from) + step];
  if (to) { to.focus(); to.select(); }
}

function check() {
  if (solved()) return complete();
  if (settings.mode !== "hard") {
    const bad = blanks().filter((b) => !b.readOnly && !b.classList.contains("ok"));
    bad.forEach((b) => b.classList.add("bad"));
    say(bad.length === 1 ? "One word isn't right yet." : bad.length + " words aren't right yet.");
    if (bad[0]) { bad[0].focus(); bad[0].select(); }
    return;
  }
  const typed = tokens(work.typed);
  const { found, used } = match(work.words, typed);
  const missing = work.words.filter((w, i) => !found.has(i) && !work.revealed.has(i)).length;
  const extra = typed.filter((t, j) => !used.has(j));
  drawChips(true);
  if (!typed.length) return say("Type what you hear first, or replay the sentence.");
  say(missing ? missing + (missing === 1 ? " word is" : " words are") + " still missing. " : "");
  if (extra.length) $("work-msg").append(extra.length === 1 ? "This word doesn't fit:" : "These words don't fit:", ...extra.map((t) => make("del", "", t.show)));
  $("answer").focus();
}

function say(text, good) {
  $("work-msg").textContent = text;
  $("work-msg").classList.toggle("good", !!good);
}

function complete() {
  const shown = Array.from(work.hidden).filter((i) => work.revealed.has(i)).length;
  work.complete = true;
  now.progress[now.at] = { hidden: work.hidden.size, revealed: shown };
  saveProgress();
  drawExercise();
  say(shown === 0 ? "All correct!" : shown === work.hidden.size ? "Read it once, then replay it and listen for each word." : "Done. You looked at " + shown + (shown === 1 ? " word." : " words."), shown < work.hidden.size);
  drawRow(now.at);
  drawPercent();
}

function showAll() {
  if (shadowing()) {
    settings.hideWords = !settings.hideWords;
    saveSettings();
    drawRows();
    markRow();
    // Only the words change, so a recording in progress goes on
    return drawShadow();
  }
  if (work.complete) return newWork(false);
  work.hidden.forEach((i) => { if (settings.mode === "hard" || !blanks().some((b) => Number(b.dataset.i) === i && b.classList.contains("ok"))) work.revealed.add(i); });
  if (settings.mode === "hard") match(work.words, tokens(work.typed)).found.forEach((i) => work.revealed.delete(i));
  complete();
}

function mainAction() {
  if (!shadowing() && !work.complete) return check();
  if (now.at === now.parts[now.part].to) return showFinished();
  goTo(now.at + 1, true);
}

function showFinished() {
  const p = now.parts[now.part];
  let hidden = 0, revealed = 0, done = 0;
  for (let i = p.from; i <= p.to; i++) if (isDone(i)) {
    done++;
    if (!shadowing()) { hidden += now.progress[i].hidden; revealed += now.progress[i].revealed; }
  }
  const total = p.to - p.from + 1;
  const what = now.parts.length > 1 ? "part " + (now.part + 1) : "this video";
  const more = now.part < now.parts.length - 1;
  $("finished-title").textContent = done === total ? "You finished " + what : "You reached the end of " + what;
  $("finished-text").textContent = shadowing() ? "You said " + done + " of " + total + " sentences aloud." : !hidden ? "You haven't typed any sentences yet." : "You typed " + Math.round(100 * (hidden - revealed) / hidden) + "% of the hidden words yourself, in " + done + " of " + total + " sentences.";
  $("finished-go").textContent = more ? "Start part " + (now.part + 2) : "My videos";
  $("finished").returnValue = "";
  $("finished").showModal();
}

// The transcript: starred until you finish a sentence, or while you join sentences, because you need to read them
function fillRow(button, i) {
  const s = now.sentences[i];
  const open = editing || shadowing() ? !settings.hideWords : isDone(i), n = String(i - now.parts[now.part].from + 1);
  const text = open ? make("span", "", s.text) : make("span", "masked", tokens(s.text).map((w) => "*".repeat(w.key.length)).join(" "));
  button.setAttribute("aria-label", "Sentence " + n + (open ? ": " + s.text : "") + (isDone(i) ? ", finished" : ", not finished"));
  button.replaceChildren(make("span", "n", shadowing() && isDone(i) ? n + " ✓" : n), text, ...(editing ? [grip()] : []));
}

const rowButton = (i) => $("rows").children[i - now.parts[now.part].from].firstChild;
const drawRow = (i) => fillRow(rowButton(i), i);

function drawRows() {
  const p = now.parts[now.part];
  $("part").replaceChildren(...now.parts.map((x, k) => {
    const o = make("option", "", "Part " + (k + 1) + ": " + clockShort(now.sentences[x.from].start) + " to " + clockShort(now.sentences[x.to].end));
    o.value = k;
    return o;
  }));
  $("part").value = now.part;
  $("part-label").hidden = now.parts.length < 2;
  const rows = [];
  for (let i = p.from; i <= p.to; i++) {
    const li = make("li"), b = make("button", "row");
    b.type = "button";
    b.onclick = () => {
      goTo(i, true);
      // On a phone the list is below the sentence, so go back up to it
      if ($("panels").getBoundingClientRect().top < 0 && getComputedStyle($("practice")).display === "flex") $("panels").scrollIntoView();
    };
    fillRow(b, i);
    li.append(b);
    if (editing) li.append(rowTools(i, p.to));
    rows.push(li);
  }
  $("rows").classList.toggle("editing", editing);
  $("edit-sentences").textContent = editing ? "Done joining" : "Join sentences";
  $("edit-tools").hidden = !editing;
  $("separate-all").disabled = !now.sentences.some((s) => s.parts);
  $("rows").replaceChildren(...rows);
  drawPercent();
}

function markRow() {
  document.querySelectorAll("#rows [aria-current]").forEach((b) => b.removeAttribute("aria-current"));
  const row = rowButton(now.at), list = $("rows");
  row.setAttribute("aria-current", "true");
  // Scroll only the list, never the page
  list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - 60;
}

function drawPercent() {
  const p = now.parts[now.part];
  let done = 0;
  for (let i = p.from; i <= p.to; i++) if (isDone(i)) done++;
  const percent = Math.floor(100 * done / (p.to - p.from + 1));
  $("percent").textContent = percent + "%";
  $("bar-fill").style.width = percent + "%";
}

function showPanels() {
  $("panels").classList.toggle("no-video", settings.noVideo);
  $("panels").classList.toggle("no-transcript", settings.noTranscript);
  $("toggle-video").textContent = settings.noVideo ? "Show video" : "Hide video";
  $("toggle-transcript").textContent = settings.noTranscript ? "Show transcript" : "Hide transcript";
}

$("start").onclick = $("replay").onclick = $("replay-big").onclick = () => playSentence();
$("play").onclick = togglePlay;
$("prev").onclick = () => goTo(now.at - 1, true);
$("skip").onclick = () => goTo(now.at + 1, true);
$("show-all").onclick = showAll;
$("main-action").onclick = mainAction;
$("part").onchange = () => {
  const p = now.parts[Number($("part").value)];
  let i = p.from;
  while (i < p.to && isDone(i)) i++;
  goTo(isDone(i) ? p.from : i, false);
};
$("toggle-video").onclick = () => { settings.noVideo = !settings.noVideo; saveSettings(); showPanels(); };
$("toggle-transcript").onclick = () => { settings.noTranscript = !settings.noTranscript; saveSettings(); showPanels(); if (!settings.noTranscript) markRow(); };
$("modes").onclick = (e) => {
  const mode = e.target.dataset.mode;
  if (!mode || mode === settings.mode) return;
  settings.mode = mode;
  saveSettings();
  newWork(work.complete);
};
$("speed").value = String(settings.speed);
$("speed").onchange = () => { settings.speed = Number($("speed").value); saveSettings(); if (playerReady) player.setPlaybackRate(settings.speed); };
$("open-settings").onclick = () => {
  $("set-repeat").value = settings.repeat; $("set-lead").value = settings.lead; $("set-tail").value = settings.tail;
  $("settings").showModal();
};
$("settings").onclose = () => {
  const seconds = (id) => Math.min(3, Math.max(0, Number($(id).value) || 0));
  settings.repeat = Number($("set-repeat").value); settings.lead = seconds("set-lead"); settings.tail = seconds("set-tail");
  saveSettings();
};
// Clears the progress of this part, for typing or speaking only. Joined sentences stay joined.
function practiseAgain() {
  const p = now.parts[now.part], done = shadowing() ? now.spoken : now.progress;
  for (let i = p.from; i <= p.to; i++) {
    delete done[i];
    (now.sentences[i].parts || []).forEach((piece) => { delete piece[shadowing() ? "spoken" : "typed"]; });
  }
  saveProgress();
  drawRows();
  goTo(p.from, true);
}

$("finished").onclose = () => {
  if ($("finished").returnValue === "again") return practiseAgain();
  if ($("finished").returnValue !== "go") return;
  if (now.part < now.parts.length - 1) goTo(now.parts[now.part + 1].from, true);
  else location.hash = "";
};

document.addEventListener("keydown", (e) => {
  if (!now || document.querySelector("dialog[open]") || e.isComposing) return;
  const typing = e.target.matches("#answer, .blank input");
  if (e.key === "Enter" && (typing || e.target.matches("body, .complete, .say"))) {
    e.preventDefault();
    if (e.repeat) return;
    if (e.shiftKey) playSentence(); else mainAction();
  } else if (shadowing() && e.target.matches("body, .say") && !e.metaKey && !e.ctrlKey && (e.key === " " || e.key.toLowerCase() === "c")) {
    e.preventDefault();
    if (e.repeat) return;
    if (e.key === " ") toggleRecord(); else compare();
  } else if (e.key === " " && e.target.matches(".complete")) {
    e.preventDefault();
  } else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
    e.preventDefault();
    goTo(now.at + (e.key === "ArrowUp" ? -1 : 1), true);
  } else if (typing && e.target.id !== "answer") {
    if (e.key === " ") { e.preventDefault(); moveBlank(e.target, 1); }
    if (e.key === "Backspace" && (!e.target.value || e.target.readOnly)) { e.preventDefault(); moveBlank(e.target, -1); }
  }
});

// ----- Shadowing: record yourself and compare -----
// Recordings stay in memory on this device. They are never saved or sent, and disappear when you leave the video.
let voice = null;                       // the recording in progress: { keep, live, stream, rec, ctx, ... }
const me = new Audio();                 // plays your recording back
const recordings = new Map();           // sentence number -> address of its latest recording

function releaseMic(v) {
  if (v.released) return;
  v.released = true;
  clearInterval(v.meter);
  clearTimeout(v.limit);
  clearTimeout(v.after);
  if (v.stream) v.stream.getTracks().forEach((t) => t.stop());
  if (v.ctx) v.ctx.close();
}

// Drops a recording in progress and stops your voice
function cancelVoice() {
  me.pause();
  const v = voice;
  voice = null;
  if (!v) return;
  v.keep = false;
  if (v.ear) v.ear.drop();
  if (v.rec && v.rec.state !== "inactive") v.rec.stop();
  releaseMic(v);
}

function forgetRecordings() {
  cancelVoice();
  recordings.forEach((url) => URL.revokeObjectURL(url));
  recordings.clear();
  checks.clear();
}

async function toggleRecord() {
  if (voice) {
    if (voice.rec && voice.rec.state === "recording") voice.rec.stop();
    else if (!voice.rec) { cancelVoice(); drawVoice(); }
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) return say("This browser can't record here. Open Dictation Pro in Chrome or Safari.");
  pauseVideo();
  me.pause();
  say("");
  prepareCheck();
  const mine = voice = { keep: true, live: false, peak: 0 }, at = now.at;
  drawVoice();
  try { mine.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: settings.along } }); } catch (e) {
    if (voice !== mine) return;
    voice = null;
    drawVoice();
    return say(e.name === "NotAllowedError" ? touch ? "The microphone is blocked. Allow it for this app in your phone's settings, then try again." : "Your browser blocked the microphone. Click the icon next to the web address, allow the microphone, then try again." :
      e.name === "NotFoundError" ? "No microphone was found. Connect one, then try again." : "The microphone didn't start. Close other apps that use it, then try again.");
  }
  // You may have moved on while the browser was asking about the microphone
  if (voice !== mine) return releaseMic(mine);

  const pieces = [];
  mine.rec = new MediaRecorder(mine.stream);
  mine.rec.ondataavailable = (e) => { if (e.data.size) pieces.push(e.data); };
  const begin = () => {
    if (voice !== mine || mine.live) return;
    mine.live = true;
    drawVoice();
    if (settings.along) playSentence({ along: true, then: () => { mine.after = setTimeout(() => { if (voice === mine) toggleRecord(); }, 700); } });
  };
  const entry = { state: "checking" };
  mine.rec.onstart = async () => {
    // If English is already on this computer, getting it ready takes only a moment
    if (installing) await Promise.race([installing, new Promise((done) => setTimeout(done, 1500))]);
    if (voice !== mine || mine.rec.state !== "recording") return;
    if (!settings.checkReady || !canCheck()) return begin();
    // "Speak now" waits until Chrome listens too, or your first word would be missed
    mine.ear = startListening(mine.stream, begin, (text, error) => showCheck(at, entry, text, error));
    setTimeout(begin, 2000);
  };
  mine.rec.onstop = () => {
    // Only trust the sound meter if it really ran; on a very busy computer it can stand still
    const heard = !mine.ctx || mine.ctx.currentTime < 0.5 || mine.peak > 0.01;
    releaseMic(mine);
    if (!mine.keep) return;
    voice = null;
    pauseVideo();
    if (recordings.has(at)) URL.revokeObjectURL(recordings.get(at));
    recordings.delete(at);
    checks.delete(at);
    if (mine.ear && !(heard && pieces.length)) mine.ear.drop();
    if (heard && pieces.length) {
      recordings.set(at, URL.createObjectURL(new Blob(pieces, { type: mine.rec.mimeType })));
      now.spoken[at] = (now.spoken[at] || 0) + 1;
      saveProgress();
      drawRow(at);
      drawPercent();
      if (mine.ear) { checks.set(at, entry); say("Checking your words..."); }
      else say(installing ? "Recorded. English is still downloading, so this one isn't checked." : "Recorded. Press Compare to hear the video, then you.", true);
    } else say("I couldn't hear you. Check that the right microphone is on, then try again.");
    drawSentence();
    drawVoice();
    if (checks.has(at)) mine.ear.finish();
  };
  mine.rec.start();
  mine.limit = setTimeout(() => { if (voice === mine) toggleRecord(); }, 60000);

  // The moving bar shows that the microphone hears you
  const Ctx = window.AudioContext || window.webkitAudioContext;
  mine.ctx = new Ctx();
  // An iPhone may start it asleep
  if (mine.ctx.state !== "running") mine.ctx.resume().catch(() => {});
  const listen = mine.ctx.createAnalyser(), wave = new Float32Array(listen.fftSize);
  let lastLoud = 0;
  mine.ctx.createMediaStreamSource(mine.stream).connect(listen);
  mine.meter = setInterval(() => {
    listen.getFloatTimeDomainData(wave);
    const loud = Math.max(...wave.map(Math.abs));
    mine.peak = Math.max(mine.peak, loud);
    // You have spoken and then been quiet for 2 seconds: stop by itself
    if (!mine.live || mine.peak < 0.03 || loud > Math.max(0.01, mine.peak * 0.1)) lastLoud = mine.ctx.currentTime;
    else if (!settings.along && voice === mine && mine.ctx.currentTime - lastLoud > 2) toggleRecord();
    const bar = $("meter-fill");
    if (bar) bar.style.width = Math.min(100, loud * 200) + "%";
  }, 60);
}

function playMe() {
  if (voice || !recordings.has(now.at)) return;
  pauseVideo();
  me.src = recordings.get(now.at);
  me.play().catch((e) => { if (e.name !== "AbortError") say("Press Listen to me to hear your recording."); });
}

function compare() {
  if (voice || !recordings.has(now.at)) return;
  unlockSound();
  playSentence({ times: 1, then: playMe });
}

function drawShadow() {
  const box = make("div", "box say"), heard = make("ul", "heard"), verdict = make("p");
  heard.id = "heard";
  verdict.id = "verdict";
  verdict.setAttribute("role", "status");
  box.tabIndex = -1;
  const area = make("div", "voice");
  area.id = "voice";
  $("exercise").replaceChildren(box, verdict, heard, area);
  drawSentence();
  $("show-all").textContent = settings.hideWords ? "Show the words" : "Hide the words";
  $("tip").textContent = touch ? "Your voice stays on this phone." : "Space records, C compares, Enter goes to the next sentence. Your voice stays on this computer.";
  drawVoice();
  box.focus({ preventScroll: true });
}

function drawVoice() {
  const area = $("voice");
  if (!area) return;
  const button = (className, text, press, name) => {
    const b = make("button", className, text);
    b.type = "button";
    if (name) b.prepend(icon(name));
    // After a mouse click the keyboard goes back to the sentence, so Space, C and Enter keep working
    b.onclick = (e) => { press(); if (e.detail && $("exercise").firstChild) $("exercise").firstChild.focus({ preventScroll: true }); };
    return b;
  };
  const record = button("record" + (voice ? " on" : ""), "", toggleRecord, voice ? "stop" : "mic");
  record.setAttribute("aria-label", voice ? "Stop recording" : "Record");
  const has = recordings.has(now.at);
  const label = make("span", "record-label", !voice ? (has ? "Record again" : "Record") : !voice.live ? "Starting the microphone..." : settings.along ? "Speak with the video" : "Speak now. It stops when you finish.");
  label.setAttribute("role", "status");
  const parts = [record, label];
  if (voice) {
    const meter = make("div", "meter"), fill = make("div");
    fill.id = "meter-fill";
    meter.append(fill);
    parts.push(meter);
  } else {
    const pair = make("div", "pair");
    const listen = button("btn btn-plain", "Listen to me", playMe, "play"), both = button("btn btn-sky", "Compare", compare, "replay");
    listen.disabled = both.disabled = !has;
    pair.append(listen, both);
    const along = make("label", "along"), tick = make("input");
    tick.type = "checkbox";
    tick.id = "along";
    tick.checked = settings.along;
    tick.onchange = () => { settings.along = tick.checked; saveSettings(); };
    along.append(tick, "Speak along with the video (use headphones)");
    parts.push(pair, along, ...checkNote());
  }
  area.replaceChildren(...parts);
}

function setActivity(activity) {
  if (activity === settings.activity) return;
  cancelVoice();
  pauseVideo();
  settings.activity = activity;
  saveSettings();
  drawRows();
  newWork(isDone(now.at));
  markRow();
}
$("activities").onclick = (e) => { if (e.target.dataset.activity) setActivity(e.target.dataset.activity); };

// ----- Word check: which words did the computer understand? -----
// Chrome listens on this Mac (processLocally). If it can't, there is no word check: your voice is never sent anywhere.
const checks = new Map();               // sentence number -> { state: "checking" | "done", clear: Set, gaps: [{ said, heard }] }
let installing = null;                  // the one-time English download, while it runs
const NOT_READY = ["language-not-supported", "service-not-allowed"];

const canCheck = () => "SpeechRecognition" in window && "install" in SpeechRecognition && "processLocally" in SpeechRecognition.prototype;

// The first time you press Record, Chrome downloads English by itself. (Chrome allows this only from a click or key press.)
function prepareCheck() {
  if (!canCheck() || settings.checkReady || installing) return;
  installing = SpeechRecognition.install({ langs: ["en-US"], processLocally: true }).catch(() => false).then((ok) => {
    installing = null;
    if (ok) { settings.checkReady = true; saveSettings(); }
    if (!now || !shadowing() || voice) return;
    drawVoice();
    if (recordings.has(now.at)) say(ok ? "Ready! Record again and your words will be checked." : "Chrome couldn't download English, so your words aren't checked yet. Check your internet, then record again.", ok);
  });
}

// Words that sound the same count as the same, because only your voice is checked, not your spelling
const SOUNDS = {};
["to too 2", "their there they're", "your you're", "its it's", "for 4", "1 won", "right write", "hear here", "see sea", "no know", "new knew",
  "by buy bye", "our hour", "whose who's", "i eye", "8 ate", "week weak", "meet meat", "son sun", "wear where", "weather whether",
  "piece peace", "read red", "through threw", "wait weight", "grey gray", "programme program"].forEach((group) => {
  const list = group.split(" ");
  list.forEach((w) => { SOUNDS[w] = list[0]; });
});
const PARTS = { "can't": ["can", "not"], cannot: ["can", "not"], "won't": ["will", "not"], gonna: ["going", "to"], wanna: ["want", "to"], gotta: ["got", "to"], alright: ["all", "right"] };
const ENDS = { "'ve": "have", "'ll": "will", "'re": "are", "'m": "am", "n't": "not" };

// One written word as the sounds it is made of: "I've" is "i" + "have", "colour" is "color"
function sounds(key) {
  const same = (w) => {
    if (Object.hasOwn(SOUNDS, w)) return SOUNDS[w];
    return w.length < 5 ? w : w.replace(/our(s|ed|ing|ite|ites)?$/, "or$1").replace(/is(e|es|ed|ing|ation|ations)$/, "iz$1").replace(/([bt])re(s)?$/, "$1er$2").replace(/ll(ed|ing|er)$/, "l$1");
  };
  if (Object.hasOwn(SOUNDS, key)) return [SOUNDS[key]];
  if (Object.hasOwn(PARTS, key)) return PARTS[key].map(same);
  const end = Object.keys(ENDS).find((x) => key.length > x.length && key.endsWith(x));
  return end ? [same(key.slice(0, -end.length)), ENDS[end]] : [same(key)];
}

// Compares the sentence with what the computer heard. gaps are the places where they differ.
function compareSpeech(words, heardText) {
  const target = words.flatMap((w, i) => sounds(w.key).map((key) => ({ key, i })));
  const known = new Set(target.map((t) => t.key));
  const joined = new Map();
  target.forEach((t, k) => { if (k) joined.set(target[k - 1].key + t.key, [target[k - 1].key, t.key]); });
  const heard = [];
  tokens(heardText).forEach((w) => sounds(w.key).forEach((key) => {
    const last = heard[heard.length - 1];
    // "work book" and "workbook" are the same speech
    if (last && !known.has(key) && known.has(last.key + key)) { last.key += key; last.show += " " + w.show; }
    else if (last && !known.has(last.key) && known.has(last.key + key)) { last.key += key; last.show += " " + w.show; }
    else if (!known.has(key) && joined.has(key)) joined.get(key).forEach((k) => heard.push({ key: k, show: w.show }));
    else heard.push({ key, show: w.show });
  }));
  const { found, used } = match(target, heard);
  const clear = new Set(words.keys());
  target.forEach((t, k) => { if (!found.has(k)) clear.delete(t.i); });
  const gaps = [];
  const usedList = [...used, heard.length];
  let j = 0, n = 0, said = [];
  const close = () => {
    const other = heard.slice(j, usedList[n]).map((h) => h.show.replace(/[.,!?]+$/, ""));
    if (said.length) gaps.push({ said: [...new Set(said)].map((i) => words[i].show.replace(/[.,!?;:]+$/, "")).join(" "), heard: other.filter((x, k) => x !== other[k - 1]).join(" ") });
    said = [];
    j = usedList[n] + 1;
    n++;
  };
  target.forEach((t, k) => { if (found.has(k)) close(); else said.push(t.i); });
  close();
  return { clear, gaps };
}

// Starts listening. ready() is called when Chrome really listens; done(text, error) once, at the end.
function startListening(stream, ready, done) {
  const r = new SpeechRecognition(), track = stream.getAudioTracks()[0].clone();
  let text = "", error = "", ended = false, wanted = false, settled = false, timer = 0;
  const settle = () => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    track.stop();
    done(text.trim(), error);
  };
  r.lang = "en-US";
  r.processLocally = true;
  r.continuous = true;
  r.interimResults = true;
  r.onstart = ready;
  r.onresult = (e) => { text = Array.from(e.results).map((x) => x[0].transcript).join(" "); };
  r.onerror = (e) => {
    error = e.error;
    // When English is missing, Chrome reports it but never says that it has ended
    if (NOT_READY.includes(error)) { ended = true; if (wanted) settle(); }
    ready();
  };
  r.onend = () => { ended = true; if (wanted) settle(); };
  try { r.start(track); } catch (e) { error = "start"; ended = true; ready(); }
  return {
    finish() {
      wanted = true;
      if (ended) return settle();
      r.stop();
      timer = setTimeout(() => { error = error || "slow"; r.abort(); settle(); }, 10000);
    },
    drop() { settled = true; clearTimeout(timer); track.stop(); if (!ended) r.abort(); },
  };
}

function showCheck(at, entry, text, error) {
  // You may have recorded again or left the video while the words were being checked
  if (!now || checks.get(at) !== entry) return;
  let message = "";
  if (text) {
    Object.assign(entry, compareSpeech(tokens(now.sentences[at].text), text), { state: "done" });
    entry.total = tokens(now.sentences[at].text).length;
  } else {
    checks.delete(at);
    if (NOT_READY.includes(error)) {
      settings.checkReady = false;
      saveSettings();
      message = "Chrome needs to download English again. Record once more and it starts by itself.";
    } else message = error && error !== "no-speech" ? "The word check didn't work this time. Your recording is fine, so you can still compare." :
      "No words were understood. Move closer to the microphone and try again.";
  }
  if (!shadowing() || at !== now.at || voice) return;
  drawSentence();
  drawVoice();
  say(message);
}

// The sentence in shadowing: plain, hidden, or coloured after a word check
function drawSentence() {
  const box = document.querySelector(".say"), list = $("heard"), verdict = $("verdict"), result = checks.get(now.at);
  if (!box) return;
  list.replaceChildren();
  verdict.replaceChildren();
  if (result && result.state === "done") {
    box.replaceChildren();
    work.words.forEach((w, i) => {
      if (i && w.space) box.append(" ");
      box.append(make("span", result.clear.has(i) ? "clear" : "unclear", w.show));
    });
    const share = result.clear.size / result.total;
    verdict.className = "verdict " + (share === 1 ? "good" : share >= 0.75 ? "nearly" : "bad");
    verdict.append(make("b", "", share === 1 ? "Clear" : share >= 0.75 ? "Nearly clear" : "Not clear yet"),
      make("span", "", result.clear.size + " of " + result.total + " words understood"));
    list.append(...result.gaps.map((g) => {
      const li = make("li");
      li.append(make("b", "", "“" + g.said + "”"), g.heard ? " sounded like “" + g.heard + "”" : " wasn't heard");
      return li;
    }));
  } else if (settings.hideWords) box.replaceChildren(make("span", "masked", work.words.map((w) => "*".repeat(w.key.length)).join(" ")));
  else box.textContent = now.sentences[now.at].text;
}

// Only speaks up when there is something to know; normally the check just happens
function checkNote() {
  const text = !canCheck() ? "To check your words, use an up-to-date Chrome on a computer." :
    installing ? "Downloading English to check your words. This happens only once." : "";
  return text ? [make("p", "tip", text)] : [];
}

// ----- Joining sentences -----
// A joined sentence remembers its pieces in parts, so it can always be separated again.
let editing = false;

// Everything that belongs to a sentence, so it moves along when the numbers change
const bundles = () => now.sentences.map((s, i) => ({ s, typed: now.progress[i], spoken: now.spoken[i], recording: recordings.get(i), check: checks.get(i) }));

function separated(b) {
  if (!b.s.parts) return [b];
  return b.s.parts.map(({ start, end, text, typed, spoken }) => {
    const hidden = tokens(text).length;
    return {
      s: { start, end, text },
      // Finished as one sentence: each piece is finished too, with the same share of shown words
      typed: typed || (b.typed && { hidden, revealed: Math.round(hidden * b.typed.revealed / b.typed.hidden) }),
      spoken: spoken || b.spoken,
    };
  });
}

// A joined sentence is finished only if all its pieces were
function joined(list) {
  if (list.length === 1) return list[0];
  const pieces = list.flatMap(separated), sum = (key) => list.reduce((n, b) => n + b.typed[key], 0);
  return {
    s: {
      start: pieces[0].s.start, end: pieces[pieces.length - 1].s.end, text: pieces.map((b) => b.s.text).join(" "),
      parts: pieces.map((b) => ({ ...b.s, typed: b.typed, spoken: b.spoken })),
    },
    typed: list.every((b) => b.typed) ? { hidden: sum("hidden"), revealed: sum("revealed") } : undefined,
    spoken: list.every((b) => b.spoken) ? Math.min(...list.map((b) => b.spoken)) : undefined,
  };
}

function useBundles(list, message) {
  const current = now.sentences[now.at], scroll = $("rows").scrollTop, part = now.part;
  cancelVoice();
  let at = 0;
  list.forEach((b, i) => { if (b.s.start <= current.start) at = i; });
  const same = list[at].s === current;
  if (!same) pauseVideo();

  recordings.forEach((url) => { if (!list.some((b) => b.recording === url)) URL.revokeObjectURL(url); });
  recordings.clear();
  checks.clear();
  now.progress = {};
  now.spoken = {};
  list.forEach((b, i) => {
    if (b.typed) now.progress[i] = b.typed;
    if (b.spoken) now.spoken[i] = b.spoken;
    if (b.recording) recordings.set(i, b.recording);
    if (b.check && b.check.state === "done") checks.set(i, b.check);
  });
  now.sentences = list.map((b) => b.s);
  now.parts = makeParts(now.sentences);
  now.at = at;
  now.part = partOf(at);
  $("edit-msg").textContent = message + (saveProgress() ? " Saved for this video." : "");
  updateMeta(now.id, { at });
  drawRows();
  // If your own sentence didn't change, what you have typed stays
  if (same) { drawPlace(); drawVoice(); } else newWork(isDone(at));
  markRow();
  if (part === now.part) $("rows").scrollTop = scroll;
}

function joinWithNext(i) {
  joinRange(i, i + 1);
  focusTool(i);
}

function separate(i) {
  const list = bundles();
  list.splice(i, 1, ...separated(list[i]));
  useBundles(list, "Separated.");
  focusTool(i);
}

// Keeps the keyboard at the same sentence, so you can join several in a row
function focusTool(i) {
  const p = now.parts[now.part];
  if (i < p.from || i > p.to) return;
  const tool = rowButton(i).parentNode.querySelector(".row-tools button");
  if (tool) tool.focus({ preventScroll: true });
}

// Joins every sentence between the two, because the video plays them in one go
function joinRange(from, to) {
  const list = bundles();
  list.splice(from, to - from + 1, joined(list.slice(from, to + 1)));
  useBundles(list, "Joined.");
}

// Dragging one sentence onto another. A mouse can grab the whole sentence; a finger uses the dots, so the list still scrolls.
const HOW = "Drag a sentence onto another one to join them.";
let drag = null;                        // { i, over, li, y, x, startX, startY, startScroll, moving, frame }

$("rows").onpointerdown = (e) => {
  const row = e.target.closest(".row");
  if (!editing || drag || !row || e.button || (e.pointerType !== "mouse" && !e.target.closest(".grip"))) return;
  const li = row.parentNode;
  drag = { i: now.parts[now.part].from + Array.from($("rows").children).indexOf(li), over: -1, li, pointer: e.pointerId,
    x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, startScroll: $("rows").scrollTop, moving: false };
};

window.addEventListener("pointermove", (e) => {
  if (!drag || e.pointerId !== drag.pointer) return;
  drag.x = e.clientX;
  drag.y = e.clientY;
  if (drag.moving || Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < 6) return;
  drag.moving = true;
  drag.li.classList.add("dragged");
  document.body.style.cursor = "grabbing";
  followDrag();
});

// Runs on every screen refresh while you drag, so the list keeps scrolling when you hold still near its edge
function followDrag() {
  if (!drag) return;
  const list = $("rows"), box = list.getBoundingClientRect(), from = now.parts[now.part].from;
  if (!drag.li.isConnected) return endDrag();
  const top = Math.max(box.top, 0), bottom = Math.min(box.bottom, innerHeight), EDGE = 48;
  const inside = drag.x > box.left - 40 && drag.x < box.right + 40 && drag.y > top - 80 && drag.y < bottom + 80;
  if (inside && drag.y < top + EDGE) list.scrollTop -= Math.min(12, (top + EDGE - drag.y) / 4);
  if (inside && drag.y > bottom - EDGE) list.scrollTop += Math.min(12, (drag.y - bottom + EDGE) / 4);

  // It hangs a little lower than the pointer, so you can read the sentence you are aiming at
  const moved = drag.y - drag.startY + list.scrollTop - drag.startScroll + 40;
  const y = Math.min(Math.max(drag.y, top + 1), bottom - 1);
  let over = -1;
  if (inside) Array.from(list.children).forEach((li, k) => {
    // The dragged sentence still counts at its own place, where dropping it does nothing
    const place = li.getBoundingClientRect().top - (li === drag.li ? drag.shift || 0 : 0);
    if (place <= y) over = from + k;
  });
  drag.shift = moved;
  drag.li.style.transform = "translateY(" + moved + "px)";
  if (over !== drag.over) {
    drag.over = over;
    const lo = Math.min(drag.i, over), hi = Math.max(drag.i, over), joins = over >= 0 && over !== drag.i;
    Array.from(list.children).forEach((li, k) => li.classList.toggle("joining", joins && from + k >= lo && from + k <= hi));
    $("edit-msg").textContent = !joins ? HOW : "Let go to join sentences " + (lo - from + 1) + (hi - lo > 1 ? " to " : " and ") + (hi - from + 1) + ".";
  }
  drag.frame = requestAnimationFrame(followDrag);
}

function endDrag() {
  const d = drag;
  drag = null;
  if (!d || !d.moving) return null;
  cancelAnimationFrame(d.frame);
  document.body.style.cursor = "";
  d.li.classList.remove("dragged");
  d.li.style.transform = "";
  document.querySelectorAll("#rows .joining").forEach((li) => li.classList.remove("joining"));
  $("edit-msg").textContent = HOW;
  // Letting go also counts as a click; it must not open the sentence
  const stop = (e) => { e.stopPropagation(); e.preventDefault(); };
  $("rows").addEventListener("click", stop, { capture: true, once: true });
  setTimeout(() => $("rows").removeEventListener("click", stop, { capture: true }), 50);
  return d;
}

window.addEventListener("pointerup", (e) => {
  if (!drag || e.pointerId !== drag.pointer) return;
  const d = endDrag();
  if (d && d.over >= 0 && d.over !== d.i) joinRange(Math.min(d.i, d.over), Math.max(d.i, d.over));
});
window.addEventListener("pointercancel", endDrag);
window.addEventListener("blur", endDrag);
window.addEventListener("keydown", (e) => { if (e.key === "Escape") endDrag(); });

function grip() {
  const g = make("span", "grip", "⠿");
  g.setAttribute("aria-hidden", "true");
  return g;
}

function rowTools(i, last) {
  const tools = make("div", "row-tools");
  const add = (text, name, press) => {
    const b = make("button", "link-btn", text);
    b.type = "button";
    b.setAttribute("aria-label", name);
    b.onclick = press;
    tools.append(b);
  };
  const n = i - now.parts[now.part].from + 1;
  if (i < last) add("Join with next", "Join sentence " + n + " with the next one", () => joinWithNext(i));
  if (now.sentences[i].parts) add("Separate", "Separate sentence " + n, () => separate(i));
  return tools;
}

$("edit-sentences").onclick = () => {
  editing = !editing;
  endDrag();
  $("edit-msg").textContent = HOW;
  drawRows();
  markRow();
};
$("separate-all").onclick = () => {
  useBundles(bundles().flatMap(separated), "All sentences are separate again.");
};

// ----- My videos -----
function drawHome() {
  const list = videoList().sort((a, b) => b.openedAt - a.openedAt);
  $("setup").open = list.length === 0;
  $("install-tip").hidden = navigator.standalone !== false;   // false only in Safari on an iPhone or iPad
  $("backup-save").disabled = list.length === 0;
  $("backup-last").textContent = settings.backupAt ? "Last backup: " + longDate(settings.backupAt) + "." : list.length ? "You haven't saved a backup yet." : "";
  if (!list.length) return $("videos").replaceChildren(make("p", "empty", touch ? "No videos yet. Restore a backup from your computer to bring them here." : "No videos yet. Open one you like on YouTube and send it here, and it will be saved in this list."));
  $("videos").replaceChildren(...list.map((v) => {
    const card = make("article", "video-card"), link = make("a"), img = make("img");
    link.href = "#v=" + v.id;
    img.src = "https://i.ytimg.com/vi/" + v.id + "/mqdefault.jpg";
    img.alt = "";
    link.append(img, make("span", "name", v.title || "Your video"));
    const bar = make("div", "bar"), fill = make("div");
    fill.style.width = 100 * v.done / v.total + "%";
    bar.append(fill);
    const foot = make("div", "card-foot"), del = make("button", "", "Delete");
    del.setAttribute("aria-label", "Delete " + (v.title || "video"));
    del.onclick = () => askDelete(v);
    foot.append(make("span", "", v.done + " of " + v.total + " typed" + (v.spoken ? ", " + v.spoken + " spoken" : "")), del);
    card.append(link, bar, foot);
    return card;
  }));
}

function askDelete(v) {
  $("delete-text").textContent = "“" + (v.title || "Your video") + "” and your progress will be removed from this browser. This can't be undone.";
  $("ask-delete").returnValue = "";
  $("ask-delete").onclose = () => {
    if ($("ask-delete").returnValue !== "yes") return;
    localStorage.removeItem(VIDEO_KEY + v.id);
    write(LIST_KEY, videoList().filter((x) => x.id !== v.id));
    drawHome();
  };
  $("ask-delete").showModal();
}

// This page isn't allowed to read YouTube, so with only a link the bookmark has to fetch the transcript over there
function openOnYouTube(id) {
  const opened = window.open("https://www.youtube.com/watch?v=" + id, "_blank");
  $("paste-msg").classList.toggle("info", !!opened);
  $("paste-msg").textContent = opened ? "Your video is open on YouTube. Over there, click Send to dictation in your bookmarks bar, and the video is added here. If you don't have that bookmark yet, open Set up the bookmark on this page first." :
    "Your browser blocked the new tab. Open the video on YouTube yourself, then click Send to dictation in your bookmarks bar.";
}

$("paste-form").onsubmit = (e) => {
  e.preventDefault();
  const id = readVideoId($("link").value), pasted = $("paste").value.trim(), blocks = parsePasted(pasted);
  const saved = videoList().some((v) => v.id === id);
  $("paste-msg").className = "form-msg";
  if (id && !pasted && !saved) return openOnYouTube(id);
  const problem = !id ? "That isn't a YouTube link I can read." : saved ? "" :
    !blocks.length ? "I couldn't find any times like 0:06 in that text. Copy the transcript with its times." : addVideo(id, blocks);
  $("paste-msg").textContent = problem;
  if (problem) return;
  e.target.reset();
  location.hash = "v=" + id;
};

// ----- Backup -----
// One file with every video: { app: "dictation-pro", version: 1, savedAt, videos: [{ id, title, at, openedAt, sentences, progress, spoken }] }
const longDate = (time) => new Date(time).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
const several = (n) => n + (n === 1 ? " video" : " videos");
function backupSay(text, good) { $("backup-msg").className = "form-msg" + (good ? " info" : ""); $("backup-msg").textContent = text; }

$("backup-save").onclick = async () => {
  const videos = videoList().map((v) => {
    const data = read(VIDEO_KEY + v.id, null);
    return data && { id: v.id, title: v.title, at: v.at, openedAt: v.openedAt, sentences: data.sentences, progress: data.progress || {}, spoken: data.spoken || {} };
  }).filter(Boolean);
  const day = new Date(), two = (n) => String(n).padStart(2, "0");
  const name = "Dictation Pro backup " + day.getFullYear() + "-" + two(day.getMonth() + 1) + "-" + two(day.getDate()) + ".json";
  const file = new File([JSON.stringify({ app: "dictation-pro", version: 1, savedAt: Date.now(), videos })], name, { type: "application/json" });
  let place = "went to your Downloads folder, as “" + name + "”.";
  if (touch && navigator.canShare && navigator.canShare({ files: [file] })) {
    // A Home Screen app has no Downloads button, so the phone's own Share menu saves the file
    try { await navigator.share({ files: [file] }); } catch (e) {
      return backupSay(e.name === "AbortError" ? "The backup wasn't saved." : "The Share menu didn't open. Try again.");
    }
    place = "is where you chose to put it.";
  } else {
    const link = make("a");
    link.href = URL.createObjectURL(file);
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }
  settings.backupAt = Date.now();
  saveSettings();
  if (now) return;
  drawHome();
  backupSay("Your backup with " + several(videos.length) + " " + place, true);
};

// Rebuilds a video from the file, taking only what the app knows. Gives back null if anything is wrong.
function readBackupVideo(v) {
  const num = (x) => typeof x === "number" && isFinite(x) && x >= 0;
  const typed = (t) => t && num(t.hidden) && num(t.revealed) ? { hidden: t.hidden, revealed: t.revealed } : undefined;
  const line = (s) => s && num(s.start) && num(s.end) && s.end >= s.start && typeof s.text === "string" && tokens(s.text).length ? { start: s.start, end: s.end, text: s.text } : null;
  if (!v || !/^[\w-]{11}$/.test(v.id) || !Array.isArray(v.sentences) || !v.sentences.length) return null;
  const sentences = v.sentences.map((s) => {
    const clean = line(s);
    if (!clean || !s.parts) return clean;
    if (!Array.isArray(s.parts) || s.parts.length < 2) return null;
    clean.parts = s.parts.map((x) => line(x) && { ...line(x), typed: typed(x.typed), spoken: num(x.spoken) && x.spoken ? x.spoken : undefined });
    return clean.parts.every(Boolean) ? clean : null;
  });
  if (!sentences.every(Boolean)) return null;
  const progress = {}, spoken = {};
  sentences.forEach((s, i) => {
    const t = typed((v.progress || {})[i]), n = (v.spoken || {})[i];
    if (t) progress[i] = t;
    if (num(n) && n) spoken[i] = n;
  });
  return {
    meta: { id: v.id, title: typeof v.title === "string" ? v.title : "", total: sentences.length, done: Object.keys(progress).length, spoken: Object.keys(spoken).length,
      at: num(v.at) ? Math.min(Math.floor(v.at), sentences.length - 1) : 0, openedAt: num(v.openedAt) ? v.openedAt : 0 },
    data: { sentences, progress, spoken },
  };
}

// Writes the videos, or changes nothing at all if the browser's storage is too full
function putVideos(videos) {
  const keys = [LIST_KEY, ...videos.map((v) => VIDEO_KEY + v.meta.id)], before = keys.map((k) => localStorage.getItem(k));
  const ids = new Set(videos.map((v) => v.meta.id));
  const ok = videos.every((v) => write(VIDEO_KEY + v.meta.id, v.data)) &&
    write(LIST_KEY, [...videoList().filter((v) => !ids.has(v.id)), ...videos.map((v) => v.meta)]);
  if (!ok) {
    keys.forEach((k) => localStorage.removeItem(k));
    keys.forEach((k, i) => { if (before[i] !== null) localStorage.setItem(k, before[i]); });
  }
  return ok;
}

function restore(raw) {
  let file = null;
  try { file = JSON.parse(raw); } catch (e) { /* handled below */ }
  if (!file || file.app !== "dictation-pro" || !Array.isArray(file.videos)) return backupSay("This isn't a Dictation Pro backup. Choose a file named “Dictation Pro backup”.");
  if (file.version !== 1) return backupSay("This backup comes from a newer version of Dictation Pro.");
  const videos = file.videos.map(readBackupVideo);
  if (!videos.length || !videos.every(Boolean)) return backupSay("This backup file is damaged, so nothing was changed. Try another one.");

  const added = [], different = [];
  let same = 0;
  videos.forEach((v) => {
    const here = videoList().some((x) => x.id === v.meta.id) && read(VIDEO_KEY + v.meta.id, null);
    if (!here) added.push(v);
    else if (JSON.stringify([here.sentences, here.progress || {}, here.spoken || {}]) === JSON.stringify([v.data.sentences, v.data.progress, v.data.spoken])) same++;
    else different.push(v);
  });
  const finish = (useBackup) => {
    const chosen = useBackup ? [...added, ...different] : added;
    if (chosen.length && !putVideos(chosen)) return backupSay("There isn't enough space in this browser, so nothing was changed. Delete a video you've finished, then try again.");
    drawHome();
    const said = [];
    if (added.length) said.push(several(added.length) + " added.");
    if (different.length) said.push(several(different.length) + (useBackup ? " replaced with the backup." : " kept as before."));
    if (same) said.push(several(same) + " already up to date.");
    backupSay(said.join(" "), true);
  };
  if (!different.length) return finish(false);
  const names = different.slice(0, 3).map((v) => "“" + (v.meta.title || "Your video") + "”").join(", ") + (different.length > 3 ? " and " + (different.length - 3) + " more" : "");
  $("restore-text").textContent = names + (different.length === 1 ? " is" : " are") + " already here, but not the same as in this backup" +
    (Number.isFinite(file.savedAt) ? " from " + longDate(file.savedAt) : "") + ". Using the backup replaces the sentences and progress you have here.";
  $("ask-restore").returnValue = "";
  $("ask-restore").onclose = () => {
    const answer = $("ask-restore").returnValue;
    if (answer === "backup" || answer === "keep") finish(answer === "backup"); else backupSay("Nothing was changed.", true);
  };
  $("ask-restore").showModal();
}

$("backup-open").onclick = () => $("backup-file").click();
$("backup-file").onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  let raw = "";
  try { raw = await file.text(); } catch (err) { /* explained by restore */ }
  e.target.value = "";
  restore(raw);
};

// ----- The "Send to dictation" bookmark -----
// This function doesn't run here. Its text becomes the bookmark, and it runs on the YouTube page you are watching.
// It reads the transcript YouTube shows there and opens this page with it, after the # (that part never leaves your computer).
function sendToDictation(app) {
  const ROWS = "transcript-segment-view-model, ytd-transcript-segment-renderer";
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const rows = () => Array.from(document.querySelectorAll(ROWS));
  const until = async (test, ms) => {
    for (const end = Date.now() + ms; Date.now() < end; await wait(150)) { const x = test(); if (x) return x; }
    return null;
  };
  const say = (text, url) => {
    const old = document.getElementById("dictation-note");
    if (old) old.remove();
    const box = document.createElement(url ? "a" : "div");
    box.id = "dictation-note";
    box.textContent = text;
    box.style.cssText = "position:fixed;top:80px;left:50%;transform:translateX(-50%);z-index:99999;padding:16px 24px;max-width:80vw;border-radius:8px;background:#155e63;color:#fff;font:600 18px system-ui;text-decoration:none";
    if (url) { box.href = url; box.target = "_blank"; box.onclick = () => setTimeout(() => box.remove(), 100); }
    else setTimeout(() => box.remove(), 6000);
    document.body.append(box);
  };
  const id = /(^|\.)youtube\.com$/.test(location.hostname) && location.pathname === "/watch" && new URLSearchParams(location.search).get("v");
  if (!id) { alert("Open a YouTube video first, then click Send to dictation."); return; }
  (async () => {
    say("Getting the transcript...");
    if (!rows().length) {
      const button = await until(() => document.querySelector("ytd-video-description-transcript-section-renderer button"), 4000);
      if (!button) return say("This video has no transcript. Please choose another one.");
      button.click();
      if (!await until(() => rows().length, 12000)) return say("YouTube didn't show the transcript. Refresh the page and try again.");
      let before = 0;
      while (rows().length !== before) { before = rows().length; await wait(300); }
    }
    const lines = rows().map((row) => {
      const parts = Array.from(row.querySelectorAll("*")).filter((e) => !e.children.length).map((e) => e.textContent.trim());
      const time = parts.find((t) => /^\d+(:\d\d)+$/.test(t));
      const words = row.querySelector("span[role=text], .segment-text");
      return time && words ? [time.split(":").reduce((sum, n) => sum * 60 + Number(n), 0), words.textContent.replace(/\s+/g, " ").trim()] : null;
    }).filter(Boolean);
    if (!lines.length) return say("I couldn't read this transcript. YouTube may have changed its page.");
    const video = document.querySelector("video");
    if (video) video.pause();
    const url = app + "#send=" + encodeURIComponent(JSON.stringify({ id, lines }));
    if (window.open(url, "_blank")) say("Sent to dictation.");
    else say("Transcript ready. Click here to open dictation", url);
  })();
}

$("send-button").href = "javascript:" + encodeURIComponent("(" + sendToDictation + ")(" + JSON.stringify(location.origin + location.pathname) + ")");
$("send-button").onclick = (e) => {
  e.preventDefault();
  $("send-msg").textContent = "Don't click it here. Drag it up to the bookmarks bar, then click it on a YouTube video.";
};

// Reads what the bookmark sent. Gives back the video's id, or "".
function receive() {
  let data = null;
  try { data = JSON.parse(decodeURIComponent(location.hash.slice(6))); } catch (e) { /* handled below */ }
  const lines = data && Array.isArray(data.lines) ? data.lines.filter((l) => Array.isArray(l) && isFinite(l[0]) && typeof l[1] === "string") : [];
  const ok = lines.length && /^[\w-]{11}$/.test(data.id);
  const problem = ok ? addVideo(data.id, lines.map((l) => ({ start: Number(l[0]), text: l[1] }))) :
    "The transcript didn't arrive. Go back to YouTube and click the bookmark again.";
  history.replaceState(null, "", location.pathname + (problem ? "" : "#v=" + data.id));
  return problem;
}

// ----- Start -----
// The address says which screen to show: #v=... is a video, nothing is My videos
function route() {
  notice(location.protocol === "file:" ? "Videos can't play this way. Close this page and double-click start.command." : "");
  let problem = location.hash.startsWith("#send=") ? receive() : "";
  let id = (location.hash.match(/^#v=([\w-]{11})$/) || [])[1];
  forgetRecordings();
  closePlayer();
  now = null;
  if (id) {
    // Shown first, because the screen needs its size to place the current sentence
    $("home").hidden = true;
    $("practice").hidden = false;
    problem = openVideo(id);
    if (problem) { id = ""; history.replaceState(null, "", location.pathname); }
  }
  $("home").hidden = !!id;
  $("practice").hidden = !id;
  window.scrollTo(0, 0);
  if (!id) { document.title = "Dictation Pro"; drawHome(); }
  if (problem) notice(problem);
}
window.addEventListener("hashchange", route);
route();
