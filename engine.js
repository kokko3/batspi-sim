// バトスピ対戦ツールのルールエンジン（engine.py を JavaScript に移したもの。中身は同じ）
// ゲームの手順・コスト・コア・Lv/BP・アタック/ブロック・フラッシュ・勝敗を強制する。
// カードの効果は effects.js が効果文から作った効果コード（手順の並び）で自動に処理する（誘発・常時・マジック・起動）。
// 読めない効果は、効果文を出した「効果処理の窓（window）」を開き、手動操作（op）で処理して完了する。
// 条番号は総合ルール（rules/source/comprehensive-rules-standard.txt）
(function (root) {
"use strict";
const COLORS = "赤紫緑白黄青";
const STEPS = ["start", "core", "draw", "refresh", "main", "attack", "main2", "end"];
const STEP_JA = {start: "スタートステップ", core: "コアステップ", draw: "ドローステップ", refresh: "リフレッシュステップ",
  main: "メインステップ", attack: "アタックステップ", main2: "第2メインステップ", end: "エンドステップ"};
const ZONE_JA = {hand: "手札", trash: "トラッシュ", deck_top: "デッキの上", deck_bottom: "デッキの下", removed: "除外",
  burst: "バースト", mirage: "ミラージュ", field: "フィールド", deck: "デッキ", resolving: "解決中"};

class RuleError extends Error {}
const err = m => { throw new RuleError(m); };
const other = p => (p === "p2" ? "p1" : "p2");
const clone = o => JSON.parse(JSON.stringify(o));
const sum = a => a.reduce((s, x) => s + x, 0);

// ---------------------------------------------------------------- カードデータ
let CARDS = {};
const FACE_CACHE = {};
function kindOf(cat) {
  if (cat.includes("ネクサス")) return "nexus";
  if (cat.includes("マジック")) return "magic";
  if (cat.includes("トークン")) return "token";
  return "spirit";
}
function loadCards(obj) { CARDS = obj; for (const k in FACE_CACHE) delete FACE_CACHE[k]; }
function getCard(no) { const c = CARDS[no]; if (!c) err(`カードが見つからない: ${no}`); return c; }
function face(no, side = "A") {
  const key = no + "|" + side;
  if (FACE_CACHE[key]) return FACE_CACHE[key];
  const c = getCard(no), f = c.faces[side] || c.faces.A, eff = f.effect || "";
  const out = Object.assign({}, f, {
    no, reduction: [...(f.reduction || "")], kind: kindOf(f.category || ""),
    shinkaiho: eff.includes("《真界放》") || !!(f.soulLv && f.soulLv.length),
    soulLv: f.soulLv && f.soulLv.length ? Math.max(...f.soulLv) : 2,  // Lv 欄の《真界放》の Lv（2026-12-08：効果文に無く Lv 欄だけのカードがある）
    flash: /[\[［]フラッシュ[\]］]|【フラッシュ】/.test(eff), main: /[\[［]メイン[\]］]/.test(eff),  // 全角の［メイン］もある（BS05 のマジック。2026-12-08）
  });
  out.families = f.families || [];
  out.abilities = root.EffectParser ? root.EffectParser.parseFace(out) : [];
  FACE_CACHE[key] = out;
  return out;
}
function lookup(key) {
  key = key.trim();
  if (CARDS[key]) return key;
  const hits = Object.keys(CARDS).filter(no => CARDS[no].name === key).sort().reverse();
  if (hits.length) return hits[0];
  err(`カードが見つからない: ${key}`);
}

// ---------------------------------------------------------------- デッキ
function parseDeck(text) {
  const out = [];
  for (let line of text.split(/\r?\n/)) {
    line = line.split("#")[0].trim();
    if (!line) continue;
    const m = line.match(/^(\d+)\s*[x×枚]?\s+(.+)$/);
    const n = m ? +m[1] : 1, key = m ? m[2] : line;
    const no = lookup(key);
    for (let i = 0; i < n; i++) out.push(no);
  }
  return out;
}
// レギュレーション：standard／eternal（エターナル1期）／eternal2（エターナル2期：BS01〜BS09【超星】。2026-12-09）。ルールはエターナル共通
const FORMAT_NAME = {standard: "スタンダード", eternal: "エターナル1期", eternal2: "エターナル2期"};
const isEternal = fmt => /^eternal/.test(fmt || "");
function checkDeck(cards, fmt) {  // 6-1
  const errs = [];
  if (cards.length < 40) errs.push(`デッキは40枚以上（今 ${cards.length} 枚）[6-1-1]`);
  const byName = {}, byNo = {};
  for (const no of cards) { const c = getCard(no); byName[c.name] = (byName[c.name] || 0) + 1; byNo[no] = (byNo[no] || 0) + 1; }
  for (const [nm, n] of Object.entries(byName)) if (n > 3) errs.push(`同じ名前は3枚まで：${nm} が ${n} 枚 [6-1-1-2]`);
  for (const [no, n] of Object.entries(byNo)) {
    const c = getCard(no);
    const lim = isEternal(fmt) ? c.le : c.ls;
    if (isEternal(fmt) && root.EffectParser && root.EffectParser.eternalReady && !no.startsWith("TEST-") && !root.EffectParser.eternalReady(no, fmt)) errs.push(`${FORMAT_NAME[fmt] || fmt}では使えないカード：${no} ${c.name}`);
    if (lim !== null && lim !== undefined && n > lim) errs.push(`${lim === 0 ? "禁止" : `制限 ${lim} 枚`}：${no} ${c.name}（${n} 枚）`);
    if (face(no).kind === "token") errs.push(`トークンはデッキに入れられない：${no}`);
  }
  return errs;
}

// ---------------------------------------------------------------- 状態
function newPlayer(name) {
  return {name, deck_ready: false, deck: [], hand: [], trash: [], removed: [], burst: null, mirage: null, field: [],
    cores: {reserve: 0, trash: 0, life: 0}, soul: "void", mulligan: null, peek: [], revealed: []};
}
function newGame(fmt = "standard", seed, names = ["あなた", "Claude"]) {
  return {format: fmt, seed: seed ?? Math.floor(Math.random() * 2 ** 30), rng: 0, uid: 0, turn: 0, active: null, first: null,
    step: "lobby", prompt: null, windows: [], battle: null, flash: null, resolving: null, winner: null, log: [],
    players: {p1: newPlayer(names[0]), p2: newPlayer(names[1])}};
}
function rand(st) {  // 決まった種から作る乱数（mulberry32）
  let a = (st.seed * 1000003 + st.rng * 7919) >>> 0;
  st.rng += 1;
  return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
function shuffle(st, arr) { const r = rand(st); for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; } }
function newUid(st) { st.uid += 1; return "c" + st.uid; }
function log(st, p, msg) { st.log.push({turn: st.turn, p, msg}); if (st.log.length > 400) st.log.splice(0, st.log.length - 400); }
// 画面の動き用の出来事（ドロー・オープン・破棄・破壊など）。i は通し番号。盤面の進み方には使わない
function fx(st, k, p, cards, more) {
  st.fx = st.fx || []; st.fxN = (st.fxN || 0) + 1;
  st.fx.push(Object.assign({i: st.fxN, k, p, cards: (cards || []).map(c => ({uid: c.uid, no: c.no, side: c.side || "A"}))}, more || {}));
  if (st.fx.length > 40) st.fx.splice(0, st.fx.length - 40);
}

function find(st, uid) {
  for (const [p, pl] of Object.entries(st.players)) {
    for (const z of ["hand", "field", "trash", "removed", "deck"]) {
      const i = pl[z].findIndex(c => c.uid === uid);
      if (i >= 0) return [p, z, pl[z][i]];
    }
    if (pl.burst && pl.burst.uid === uid) return [p, "burst", pl.burst];
    if (pl.mirage && pl.mirage.uid === uid) return [p, "mirage", pl.mirage];
  }
  if (st.resolving && st.resolving.card.uid === uid) return [st.resolving.player, "resolving", st.resolving.card];
  err(`そのカードは無い: ${uid}`);
}
const cardAt = find;

// ---------------------------------------------------------------- コア
function fieldCard(st, p, uid) {
  const c = st.players[p].field.find(x => x.uid === uid);
  if (!c) err(`${st.players[p].name} のフィールドにそのカードは無い`);
  return c;
}
const isPool = (pl, loc) => Object.prototype.hasOwnProperty.call(pl.cores, loc);
// トラッシュのカードのシンボル（「このステップ中、それの紫シンボル1つを紫のEXシンボル1つとして扱う」を含む）
function trashSyms(st, c) {
  const out = face(c.no, c.side || "A").symbols.slice(), a = st.symAs && st.symAs[c.uid];
  if (a && a.turn === st.turn && a.step === st.step) { const i = out.indexOf(a.from); if (i >= 0) out[i] = a.to; }
  return out;
}
function battleNo(st) { return `${st.turn}:${st.atk ? Object.values(st.atk).reduce((a, b) => a + b, 0) : 0}`; }
function takeCores(st, p, loc, n, soul = false) {
  const pl = st.players[p];
  const normal = n - (soul ? 1 : 0);
  if (soul && pl.soul !== loc) err("そこにソウルコアは無い");
  if (loc === "void") { if (soul) pl.soul = null; return; }
  const have = isPool(pl, loc) ? pl.cores[loc] : fieldCard(st, p, loc).cores;
  if (normal > have) err(`コアが足りない（${locJa(st, p, loc)} に ${have} 個）`);
  if (normal < 0) err("個数が違う");
  if (isPool(pl, loc)) pl.cores[loc] -= normal; else fieldCard(st, p, loc).cores -= normal;
  if (soul) pl.soul = null;
}
function putCores(st, p, loc, n, soul = false) {
  const pl = st.players[p];
  const normal = n - (soul ? 1 : 0);
  if (soul) pl.soul = loc;
  if (loc === "void") return;
  if (isPool(pl, loc)) pl.cores[loc] += normal; else fieldCard(st, p, loc).cores += normal;
}
function moveCores(st, p, src, dst, n, soul = false, dstPlayer = null) {
  if (n <= 0 && !soul) return;
  takeCores(st, p, src, n, soul);
  putCores(st, dstPlayer || p, dst, n, soul);
}
function locJa(st, p, loc) {
  return {reserve: "リザーブ", trash: "トラッシュ", life: "ライフ", void: "ボイド"}[loc] || cname(st, loc);
}
function cname(st, uid) {
  try { const [, , c] = cardAt(st, uid); return face(c.no, c.side || "A").name; } catch (e) { return uid; }
}

// ---------------------------------------------------------------- Lv・BP・シンボル
const totalCores = (st, p, fc) => fc.cores + (st.players[p].soul === fc.uid ? 1 : 0);
// 効果で付いた期間つきの状態 fc.fx = [{k, v, dur: turn|battle}]（アタックできない・ブロックされない・Lv扱い・シンボル追加など）
const fxOf = (fc, k) => (fc && fc.fx || []).filter(x => x.k === k);
const hasFx = (fc, k) => fxOf(fc, k).length > 0;
function clearFx(st, dur) { for (const pl of Object.values(st.players)) for (const fc of pl.field) if (fc.fx) { fc.fx = dur ? fc.fx.filter(x => x.dur !== dur) : []; } }
let levelDepth = 0;
const levelsOf = fc => { const a = fxOf(fc, "asSpirit"); return a.length ? a[a.length - 1].v : face(fc.no, fc.side).levels; };
function level(st, p, fc) {
  const as = fxOf(fc, "lvAs"), asv = as.length && face(fc.no, fc.side).levels.length ? as[as.length - 1].v : null;
  if (asv === "max") return Math.max(...levelsOf(fc).map(x => x[0]));
  if (asv != null && asv !== "up") return asv;
  if (asv === "up") { const lvs = levelsOf(fc).map(x => x[0]).sort((a, b) => a - b), cur = level(st, p, Object.assign({}, fc, {fx: fc.fx.filter(x => x.k !== "lvAs")}));
    return lvs.find(x => x > cur) ?? cur; }
  const f = face(fc.no, fc.side); let n = totalCores(st, p, fc);
  if (fc.coresAs) { const t = st.players[p].field.find(x => x.uid === fc.coresAs); if (t) n = Math.max(n, totalCores(st, p, t)); else delete fc.coresAs; }  // 1期 クロスシザース
  let lv = 0; const lvp = lvCostPlus(st, p, fc);
  for (const [L, cost] of levelsOf(fc)) if (n >= cost + lvp) lv = Math.max(lv, L);
  if (f.shinkaiho && st.players[p].soul === fc.uid) lv = Math.max(lv, f.soulLv);  // 12-2-1-1-2 真界放
  if (!levelDepth && f.abilities.some(a => a.kind === "static" && a.steps.some(x => x.k === "lvAs"))) {  // 常時「〜なら、このスピリットをLvNとして扱う」
    levelDepth++;
    try {
      for (const ab of f.abilities) {
        if (ab.kind !== "static" || !lvOk(ab, lv) || !periodOk(st, p, fc, ab.period)) continue;
        let on = true;
        for (const x of ab.steps) { if (x.op === "if" && !condOk(st, p, x.c, fc.uid)) on = false; if (on && x.op === "flag" && x.k === "lvAs") { lv = x.v; break; } }
      }
    } finally { levelDepth--; }
  }
  if (!levelDepth) {  // 初年度：ほかのカードの常時効果で Lv を扱う（最高Lv・コアの数で Lv・ネクサスの Lv・ブロックしたスピリットを Lv1）
    levelDepth++;
    try {
      const lvs = levelsOf(fc).map(x => x[0]), max = lvs.length ? Math.max(...lvs) : lv;
      if (["spirit", "token"].includes(f.kind)) {
        for (const s of groupFlags(st, p, fc, "lvAsAll")) {
          if (s.v === "max" || (s.v === "maxSummoned" && fc.summonTurn === st.turn)) lv = max;
          else if (s.v === "cores") lv = n >= 3 ? max : lvs.includes(n) ? n : lv;
          else if (typeof s.v === "number" && lvs.includes(s.v)) lv = s.v;  // 2期 マンティゴア「Lv2として扱う」
        }
        const b = st.battle, at = b && b.blocker === fc.uid && st.players[b.player].field.find(x => x.uid === b.attacker);
        if (at) for (const s of ruleFlags(st, p, "lvAsBlocker")) if (cardOk(st, b.player, at, face(at.no, at.side), s.f || {}, true)) lv = s.v;
        if (b && b.blocker && (b.attacker === fc.uid || b.blocker === fc.uid)) { const fu = b.attacker === fc.uid ? b.blocker : b.attacker, fq = b.attacker === fc.uid ? other(b.player) : b.player, foe = st.players[fq].field.find(x => x.uid === fu);
          if (foe) { const v = stateVal(st, fq, foe, "battleFoeLv") || (fxOf(foe, "battleFoeLv")[0] || {}).v; if (v && lvs.includes(v)) lv = v; } }  // 部品 battleFoeLv：このスピリットとバトルしている相手のスピリットを Lv v として扱う（2期 天剣の勇者リュート）
      }
      if (f.kind === "nexus") {
        for (const s of ruleFlags(st, p, "nexusLvAs")) lv = s.v;
        if (lv >= 2 && ruleFlags(st, p, "nexusNoLv2").length) lv = 1;  // 「Lv2効果は発揮されない」：Lv1 として扱う
      }
    } finally { levelDepth--; }
  }
  return lv;
}
// 部品 lvCostPlus：「相手のスピリットすべてのLvコストを+N」（2期 蛇凰神バァラル）。Lv を出すときと消滅のときに足す
function lvCostPlus(st, p, fc) {
  if (!st || !p || levelDepth || !isSpK(face(fc.no, fc.side).kind)) return 0;
  levelDepth++; try { return groupFlags(st, p, fc, "lvCostPlus").reduce((a, s) => a + (s.v || 0), 0); } catch (e) { return 0; } finally { levelDepth--; }
}
function lv1Cost(fc) {
  const f = face(fc.no, fc.side);
  if (f.kind === "nexus" || !f.levels.length) return 0;
  return Math.max(1, Math.min(...f.levels.map(x => x[1]).filter(x => x != null)));  // スピリットは最低1個（3-2-5-4）
}
// bp の計算中は「〜すべてに与える」の対象の BP 条件を見ない（bp → groupFlags → bp と回らないように）。2026-12-09
let bpDepth = 0;
function bp(st, p, fc) { bpDepth++; try { return bpCalc(st, p, fc); } finally { bpDepth--; } }
function bpCalc(st, p, fc) {
  const f = face(fc.no, fc.side), lv = level(st, p, fc);
  let base = 0;
  let lvB = lv;  // 初年度 果て無き地平線「Lv1の自分のスピリットすべては、バトルでBPを比べるときLv2BPを使用する」
  if (lv === 1 && st.battle && (st.battle.attacker === fc.uid || st.battle.blocker === fc.uid) && groupFlags(st, p, fc, "lv2BpBattle").length) lvB = 2;
  for (const [L, , b] of levelsOf(fc)) if (L === lvB && b !== null && b !== undefined) base = b;
  if (st.step === "attack" && ruleFlags(st, p, "noBpPlus").length) return Math.max(0, base + Math.min(0, fc.bp_mod || 0) + Math.min(0, fc.bp_battle || 0) + Math.min(0, staticBonus(st, p, fc)));  // 初年度 古代闘技場（期間はネクサス側で絞る）
  return Math.max(0, base + (fc.bp_mod || 0) + (fc.bp_battle || 0) + staticBonus(st, p, fc));
}
function periodOk(st, p, c, period) {
  const atk = st.step === "attack", mine = st.active === p, b = st.battle;
  switch (period) {
    case null: case undefined: return true;
    case "自分のアタックステップ": return atk && mine;
    case "相手のアタックステップ": return atk && !mine;
    case "お互いのアタックステップ": return atk;
    case "アタック中": return !!b && b.attacker === c.uid;
    case "ブロック中": return !!b && b.blocker === c.uid;
    case "アタック/ブロック中": return !!b && (b.attacker === c.uid || b.blocker === c.uid);
    case "自分のターン": return mine;
    case "相手のターン": return !mine;
    case "自分のメインステップ": return mine && (st.step === "main" || st.step === "main2");
    case "相手のメインステップ": return !mine && (st.step === "main" || st.step === "main2");
    case "お互いのメインステップ": return st.step === "main" || st.step === "main2";  // 2期 軍師ショウジョウジ・骸蛇スカルピオーネ
  }
  return false;
}
const lvOk = (ab, lv) => !ab.lv || ab.lv.includes(lv);
// 部品 kwPeriod（turnRule）：このターン中、自分の【kw】の効果は period に発揮される（2期 アイスバーグ「【氷壁】は『自分のターン』に」）
function kwPeriod(st, p, ab) { if (!ab.kw || !st.turnRules) return ab.period; const r = st.turnRules.find(x => x.turn === st.turn && x.k === "kwPeriod" && x.kw === ab.kw && x.p === p); return r ? r.period : ab.period; }
// 常時効果：カード c の、いま効いている手順（「〜なら」「〜につき」を判定済み）を [step, 倍率] で返す
let staticDepth = 0;
function staticActive(st, p, c) {
  const fa = face(c.no, c.side), out = [];
  if (!fa.abilities.some(a => a.kind === "static" || a.statics) || staticDepth > 2 || hasFx(c, "asSpirit") || silenced(st, p, c)) return out;
  staticDepth++;
  try {
    const lv = level(st, p, c);
    for (const ab of fa.abilities) {
      if ((ab.kind !== "static" && !ab.statics) || !lvOk(ab, lv) || !periodOk(st, p, c, kwPeriod(st, p, ab))) continue;
      const steps = ab.statics || ab.steps;
      let mult = 1, patch = null;
      for (let i = 0; i < steps.length; i++) {
        let s = steps[i];
        if (s.op === "if") { if (!condOk(st, p, s.c, c.uid)) i += s.skip; continue; }
        if (s.op === "alt") { if (condOk(st, p, s.c, c.uid)) patch = s.patch; continue; }
        if (s.op === "count" && s.what === "per" && s.cnt.k === "corezone") { mult = Math.floor((st.players[s.cnt.who === "op" ? other(p) : p].cores[s.cnt.zone] || 0) / (s.per || 1)); continue; }
        if (s.op === "count") { mult = Math.floor((s.what === "selfcore" ? totalCores(st, p, c) : s.what === "selfsym" ? symsOf(c, st).length : countUids(st, p, selCands(st, p, {who: s.who, type: s.type, f: s.f}))) / s.per); continue; }
        if (patch && patch.op === s.op) { s = Object.assign({}, s, patch); patch = null; }
        out.push([s, s.mult ? mult : 1]);
      }
    }
  } finally { staticDepth--; }
  return out;
}
function staticBonus(st, p, fc) {  // 常時効果の BP+（このスピリットを BP+N／〜を持つ自分のスピリットすべてを BP+N）
  let d = 0;
  const me = face(fc.no, fc.side);
  for (const c of st.players[p].field) for (const [s, k] of staticActive(st, p, c)) {
    if (s.op === "bp" && c.uid === fc.uid) d += s.d * k;
    if (s.op === "bpall" && isSpK(me.kind) && ((s.orSelf && c.uid === fc.uid) || cardOk(st, p, fc, me, s.f, true))) d += s.d * k;
  }
  return d;
}
// 常時効果の状態（このスピリットはアタックできない・【激突】など）も含めて調べる
function hasState(st, p, fc, k) { return hasFx(fc, k) || (!!fc && (staticActive(st, p, fc).some(([s]) => s.op === "flag" && s.k === k && s.tgt !== "all") || groupFlags(st, p, fc, k).length > 0)); }
// 「〜を持つ自分のスピリットすべては／に…」：場のカードの常時効果のうち、fc に当たる tgt:"all" の flag
// 部品 tenshouCost（flag。tgt self／all）：【転召】を持つスピリットカードを召喚するとき、その【転召】の条件を見る間だけコスト+v。sameFam：召喚するカードと同じ系統を持つものだけ（2期 冥機グングニル・赤き砂の座・転召の祭壇）
function tenshouPlus(st, p, fc, tf) {
  const fl = staticActive(st, p, fc).filter(([s]) => s.op === "flag" && s.k === "tenshouCost" && s.tgt === "self").map(([s]) => s).concat(groupFlags(st, p, fc, "tenshouCost"));
  return fl.filter(s => !s.sameFam || (face(fc.no, fc.side).families || []).some(x => (tf.families || []).includes(x))).reduce((a, s) => a + (s.v || 0), 0);
}
function groupFlags(st, p, fc, k) {  // k はフラグの種類か、絞り込む関数
  const out = [], me = face(fc.no, fc.side), okK = typeof k === "function" ? k : s => s.k === k;
  if (!["spirit", "token"].includes(me.kind) && !hasFx(fc, "asSpirit")) return out;
  for (const q of [p, other(p)]) for (const c of st.players[q].field) for (const [s] of staticActive(st, q, c)) {
    if (s.op !== "flag" || !okK(s) || s.tgt !== "all") continue;
    const who = s.who || "me"; if ((who === "me" && q !== p) || (who === "op" && q === p)) continue;
    if ((s.orSelf && c.uid === fc.uid) || cardOk(st, p, fc, me, s.f || {}, bpDepth > 0)) out.push(s);  // 「BP8000以上の自分のスピリットすべてに」の BP も見る（2026-12-09 星創られし場所が BP に関係なく【激突】を与えていた）
  }
  // 部品 turnRule（tgt:"all"）：「このターン中、〜を持つ自分のスピリットすべては…」。あとから出たスピリットにも効く
  for (const r of st.turnRules || []) {
    if (r.turn !== st.turn || r.tgt !== "all" || !okK(r) || !ruleWho(r, p)) continue;
    if (cardOk(st, p, fc, me, r.f || {}, bpDepth > 0)) out.push(r);
  }
  return out;
}
// ターンの決まり r（r.p が出した側・r.who は me/op/both）が、プレイヤー p に効くか
function ruleWho(r, p) { const w = r.who || "me"; return w === "both" || w === "any" || (w === "me") === (r.p === p); }
// 部品 silence：ターンの決まり {k:"silence", who, type}（「相手のネクサスすべての効果は発揮されない」）に当たるカードか
function silenced(st, p, c) {
  if (c && hasFx(c, "silence")) return true;  // 部品 flag silence：このカードの効果は発揮されない（2期 ルナースラッシュ）
  if (!st || !st.turnRules || !c) return false;
  const kind = face(c.no, c.side || "A").kind;
  return st.turnRules.some(r => r.turn === st.turn && r.k === "silence" && ruleWho(r, p) && (!r.type || r.type === kind || (r.type === "spirit" && kind === "token")));
}
// 部品 countAs：数を数えるとき、このカードを N 体分として数える。p＝数える効果の持ち主、q＝カードの持ち主
function countWeight(st, p, q, fc) {
  let w = 1;
  for (const x of fxOf(fc, "countAs")) if (!x.by || x.by === p) w = Math.max(w, x.v || 1);
  if (p === q) for (const [s] of staticActive(st, q, fc)) if (s.op === "flag" && s.k === "countAs" && s.tgt === "self") w = Math.max(w, s.v || 1);
  return w;
}
function countUids(st, p, uids) { return uids.reduce((a, u) => { try { const [q, z, fc] = cardAt(st, u); return a + (z === "field" ? countWeight(st, p, q, fc) : 1); } catch (e) { return a + 1; } }, 0); }
// 部品 each（bp の倍率をカードごとに）：カード fc について数えるもの
function measureOf(st, q, fc, k) {
  const fa = face(fc.no, fc.side);
  if (k === "armorColors") {  // 自分の【装甲】の色＋効果で与えられた【装甲】（“”の中の与える文は数えない）
    const m = hasKwText(fa.effect, "装甲") && (fa.effect || "").replace(/“[^”]*”/g, "").match(/【装甲[:：]([^】]*)】/);
    const got = staticActive(st, q, fc).filter(([s]) => s.op === "flag" && s.k === "armor" && s.tgt === "self").map(([s]) => s).concat(groupFlags(st, q, fc, "armor"), fxOf(fc, "armor")).filter(s => (s.kws || []).includes("装甲")).map(s => String(s.v || "")).join("");
    return new Set([...((m ? m[1] : "") + got)].filter(ch => COLORS.includes(ch))).size; }
  if (k === "lv") return level(st, q, fc);
  if (k === "bofuN") { const m = (fa.effect || "").replace(/[０-９]/g, z => String.fromCharCode(z.charCodeAt(0) - 0xFEE0)).match(/【暴風[:：](\d+)】/); return m ? +m[1] + ruleFlags(st, q, "bofuPlus").reduce((a, r) => a + (r.v || 0), 0) : 0; }  // 【暴風】の指定体数（2期 スナイピングブラスト）
  if (k === "cost") return fa.cost || 0;
  if (k === "red") return (fa.reduction || []).filter(ch => COLORS.includes(ch)).length;  // 軽減シンボルの数（2期 エメラルドブースト）
  if (k === "sym") return symsOf(fc, st).length;
  if (k === "cores") return totalCores(st, q, fc);
  return 1;
}
// 数を持つ状態（迷彩・ブロックの追加コストなど）の合計
function stateVal(st, p, fc, k) {
  if (!fc) return 0;
  return staticActive(st, p, fc).filter(([s]) => s.op === "flag" && s.k === k && s.tgt === "self").reduce((a, [s, m]) => a + (s.v || 0) * m, 0) + groupFlags(st, p, fc, k).reduce((a, s) => a + (s.v || 0), 0);
}
// 初年度「このスピリット上に、効果によってコアが置かれるとき、その数を+N個する」（増えた分はボイドから）
// 部品 tapOnFxCore：効果でコアを置かれた／取り除かれたら疲労する（アブソーブシンボル）
function fxCoreTap(st, p, fc) {
  if (!fc || fc.state !== "up" || !hasState(st, p, fc, "tapOnFxCore")) return;
  fc.state = "tapped"; log(st, p, `${cnameFc(fc)}：効果でコアが動いたので疲労`); fireEvent(st, "tapped", {owner: p, card: fc, by: other(p), effect: true});
}
function corePlus(st, p, fc) { fxCoreTap(st, p, fc); const v = stateVal(st, p, fc, "corePlus"); if (v) log(st, p, `${cnameFc(fc)}：効果でコアが置かれたので+${v}個`); return v; }
// ブロックするのに要るもの：{pay: リザーブから払うコスト, tap: ほかに疲労させる体数}
function blockCost(st, ap, atk, q, x) {
  if (!atk) return {pay: 0, tap: 0};
  return {pay: stateVal(st, ap, atk, "blockTax"), tap: stateVal(st, ap, atk, "blockTapTax")};
}
function blockPayable(st, ap, atk, q, x) {
  const c = blockCost(st, ap, atk, q, x), pl = st.players[q];
  return pl.cores.reserve >= c.pay && pl.field.filter(y => y.uid !== x.uid && y.state === "up" && fights(y)).length >= c.tap;
}
// アタックしているスピリットを、このスピリット（x）がブロックしてよいか：「（条件の）相手のスピリットからブロックされない」
function blockBanned(st, p, atk, q, x) {
  const fx = face(x.no, x.side);
  if (hasState(st, q, x, "noBlockLower")) { let lower = false; try { lower = bp(st, p, atk) < bp(st, q, x); } catch (e) {} if (lower) return true; }  // 初年度「このスピリットよりBPが低いスピリットをブロックできない」
  const bans = staticActive(st, p, atk).filter(([s]) => s.op === "flag" && s.k === "unblockBy" && s.tgt === "self").map(([s]) => s).concat(groupFlags(st, p, atk, "unblockBy"), fxOf(atk, "unblockBy").map(x => ({by: x.v})));
  return bans.some(s => cardOk(st, q, x, fx, s.by));
}
// 対象の条件（effects.js の parseDesc が作る f）にカードが合うか。fc はフィールドのカード（無ければ null）
function cardOk(st, q, fc, fa, f, noBp = false) {
  if (f.anyOf) return f.anyOf.some(g => cardOk(st, q, fc, fa, g, noBp));
  if (f.orNexus) { if (fa.kind === "nexus") return true; f = Object.assign({}, f); delete f.orNexus; if (!f.origNexus) return false; }
  if (f.origNexus && !(fc && hasFx(fc, "asSpirit"))) return false;  // 「本来はネクサスの」：ネクサスをスピリットとして扱う効果（未対応）の間だけ
  if (f.buffed && !(fc && ((fc.bp_mod || 0) > 0 || (fc.bp_battle || 0) > 0))) return false;
  if (f.via && !(fc && fc.via === f.via)) return false;
  if (f.blockingAtk) { const b = st.battle, at = b && fc && b.blocker === fc.uid && st.players[b.player].field.find(x => x.uid === b.attacker); if (!at || !cardOk(st, b.player, at, face(at.no, at.side), f.blockingAtk, true)) return false; }
  if (f.dupName) { if (!fc || !st) return false; const same = st.players[q].field.filter(x => isSpK(face(x.no, x.side).kind) && face(x.no, x.side).name === fa.name); const keep = same.slice().sort((a, b) => bp(st, q, a) - bp(st, q, b))[0]; if (!keep || keep === fc) return false; }  // 部品：同じカード名のうちBPがいちばん低い1体を除く（残す1体・推定）
  if (f.souryouTurn && !(fc && fc.via === "souryou" && fc.viaTurn === st.turn)) return false;
  if (f.exSym && !(fa.symbols || []).some(x => x.endsWith("EX"))) return false;
  if (f.state && (!fc || (f.state === "up") !== (fc.state === "up"))) return false;
  if (f.marked && !(fc && fc.marks && fc.marks[f.marked] === st.turn)) return false;  // 部品：このターン mark の印が付いた（【暴風】で疲労した など）
  if (!noBp && f.bpMax != null && !(fc && bp(st, q, fc) <= f.bpMax)) return false;
  if (!noBp && f.bpMin != null && !(fc && bp(st, q, fc) >= f.bpMin)) return false;
  const cplus = fc ? fxOf(fc, "costPlus").reduce((a, x) => a + (x.v || 0), 0) : 0;  // 部品 costPlus：このターン中コスト+N（2期 グロウアップ）
  const costs0 = fc && st && st.turnRules && fa.kind === "spirit" ? [fa.cost].concat(st.turnRules.filter(r => r.turn === st.turn && r.k === "costAlso" && r.p === q).map(r => r.v)) : [fa.cost];  // 1期 道化師クラン「コスト2のスピリットとしても扱う」
  const tplus = fc && st && f.tenshouOf ? tenshouPlus(st, q, fc, face(...f.tenshouOf)) : 0;  // 部品 tenshouCost：【転召】の対象として見るときだけコスト+N
  const costs = costs0.map((c, i) => i === 0 ? c + cplus + tplus : c);
  if (f.costMax != null && !costs.some(c => c <= f.costMax)) return false;
  if (f.costMin != null && !costs.some(c => c >= f.costMin)) return false;
  if (f.costIn && !costs.some(c => f.costIn.includes(c))) return false;
  if (f.lv != null && !(fc && level(st, q, fc) === f.lv)) return false;
  if (f.lvIn && !(fc && f.lvIn.includes(level(st, q, fc)))) return false;
  if (f.cores != null && !(fc && totalCores(st, q, fc) === f.cores)) return false;
  if (f.coresMax != null && !(fc && totalCores(st, q, fc) <= f.coresMax)) return false;
  if (f.coresMin != null && !(fc && totalCores(st, q, fc) >= f.coresMin)) return false;
  if (f.fam && fc && st && famDepth === 0 && noFamNow(st, q, fc)) return false;  // 1期 暗礁海域：コア2個以下のスピリットは系統なし
  if (f.fam && !f.fam.some(x => (fa.families || []).includes(x)) && !(fc && st && famDepth === 0 && famAsOf(st, q, fc).some(x => f.fam.includes(x)))) return false;  // 初年度「系統：「武装」を与える」（famAsOf にクルークの famGive も入る）  // 初年度「系統：「武装」を与える」
  if (f.famAll && !f.famAll.every(x => (fa.families || []).includes(x))) return false;
  if (f.notMaxLv && fc && st && (() => { const lvs = levelsOf(fc).map(x => x[0]); return lvs.length && level(st, q, fc) >= Math.max(...lvs); })()) return false;  // 部品：最高Lvではない（2期 スフィン・クロス）
  if (f.famNot && cardOk(st, q, fc, fa, {fam: f.famNot}, noBp)) return false;  // 部品：その系統を持たない（2期 キャバルリー「戦騎を持つスピリット以外」）
  if (f.kw && !hasKwText(fa.effect, f.kw) && !new RegExp("【チーム：[^】]*" + f.kw).test(fa.effect || "") && !kwGranted(st, q, fc, f.kw)) return false;
  if (f.color && !attrOf(st, q, fc, fa).includes(f.color)) return false;
  if (f.blockedByF) { const b = st.battle, bl = b && fc && b.attacker === fc.uid && b.blocker && st.players[other(b.player)].field.find(x => x.uid === b.blocker); if (!bl || !cardOk(st, other(b.player), bl, face(bl.no, bl.side), f.blockedByF, true)) return false; }  // 初年度
  if (f.killLv || f.killBp || f.winColor) { const K = st.lastBpKill; if (!K || !fc) return false;  // 初年度：BP比べで破壊した／されたスピリットと同じ Lv・BP・色
    if (f.killLv && level(st, q, fc) !== K.lose.lv) return false;
    if (f.killBp && bp(st, q, fc) !== K.lose.bp) return false;
    if (f.winColor && !(K.win && [...K.win.attr].some(c => attrOf(st, q, fc, fa).includes(c)))) return false; }
  if (f.colorIn && !f.colorIn.some(c => attrOf(st, q, fc, fa).includes(c))) return false;
  if (f.colorNot && attrOf(st, q, fc, fa).includes(f.colorNot)) return false;
  if (f.kwNot && (hasKwText(fa.effect, f.kwNot) || kwGranted(st, q, fc, f.kwNot))) return false;  // 部品 kwNot：【X】を持たない
  if (f.kwIn && !f.kwIn.some(k => hasKwText(fa.effect, k) || kwGranted(st, q, fc, k))) return false;
  if (f.costNot != null && !costs.some(c => c !== f.costNot)) return false;
  if (f.costLeAtk) { const b = st.battle, at = b && st.players[b.player].field.find(x => x.uid === b.attacker); if (!at || !costs.some(c => c <= face(at.no, at.side).cost)) return false; }  // 部品：アタックしているスピリットのコスト以下
  if (f.lvMax != null && !(fc && level(st, q, fc) <= f.lvMax)) return false;
  if (f.lvMin != null && !(fc && level(st, q, fc) >= f.lvMin)) return false;
  if (f.nameIn && !f.nameIn.some(x => fa.name.includes(x))) return false;
  if (f.nameHas && !fa.name.includes(f.nameHas) && !(fc && st && (groupFlags(st, q, fc, "nameAs").some(s => s.v.includes(f.nameHas)) || fxOf(fc, "nameAs").some(x => x.v.includes(f.nameHas))))) return false;  // 初年度「カード名に「アルカナ」が入っているものとして扱う」
  if (f.names && !f.names.some(n => fa.name.includes(n))) return false;
  if (f.vanilla && (fa.effect || "").trim() && (fa.effect || "").trim() !== "-" && !(fc && hasFx(fc, "vanillaAs"))) return false;  // 1期 スイッチヒッター「効果の記述を持たないスピリットとしても扱う」
  if (f.hasLv != null && !(fa.levels || []).some(x => x[0] === f.hasLv)) return false;
  if (f.notVanilla && !((fa.effect || "").trim() && (fa.effect || "").trim() !== "-")) return false;
  if (f.keishou && !hasKeishou(fa)) return false;
  if (f.notName && fa.name === f.notName) return false;
  if (f.noSoul && fc && st.players[q].soul === fc.uid) return false;
  if (f.soul && !(fc && st.players[q].soul === fc.uid)) return false;
  if (f.text && !(fa.effect || "").includes(f.text)) return false;
  if (f.textRe && !new RegExp(f.textRe).test(fa.effect || "")) return false;
  if (f.symEq != null && !(fc ? symsOf(fc, st).length === f.symEq : (fa.symbols || []).length === f.symEq)) return false;
  if (f.hasTrig && !fa.abilities.some(a => a.kind === "trigger" && (a.trig || []).includes(f.hasTrig))) return false;  // 部品 hasTrig：その誘発効果（destroyed＝『破壊時』など）を持つ（2期 ブラックリチュアル）
  if (f.blockingSelf && !(fc && st.battle && st.battle.blocker === fc.uid)) return false;
  if (f.costEqBlocker) { const b = st.battle, bq = b && other(b.player), bl = b && b.blocker && st.players[bq].field.find(x => x.uid === b.blocker); if (!bl || !fc || fc.uid === bl.uid || !costs.includes(face(bl.no, bl.side).cost)) return false; }  // 部品：ブロックしたスピリットと同じコストの、ほかのスピリット（2期 計画された場外乱闘）
  if (f.notHeavy && fc && fc.state === "heavy") return false;
  if (f.lvLeAtk) { const b = st.battle, at = b && st.players[b.player].field.find(x => x.uid === b.attacker); if (!at || !fc || level(st, q, fc) > level(st, b.player, at)) return false; }  // 部品：アタックしているスピリットと同じ Lv 以下（2期 天の城門）
  if (f.redColorsMin && new Set(fa.reduction || []).size < f.redColorsMin) return false;  // 部品：軽減シンボルをN色以上持つ（2期 角竜人ドラケン）
  if (f.costEqAttacker) { const b = st.battle, at = b && st.players[b.player].field.find(x => x.uid === b.attacker); if (!at || !costs.includes(face(at.no, at.side).cost)) return false; }  // 部品：アタックしているスピリットと同じコスト（2期 ミザール）
  if (f.costEqMilled && !(st.milledCosts || []).some(x => costs.includes(x))) return false;  // 部品：直前に破棄したカードと同じコスト（2期 ドラゴニックハウル）
  if (f.exColor && !(fc ? symsOf(fc, st) : fa.symbols || []).some(x => x === f.exColor + "EX")) return false;
  const b = st.battle;
  if (f.battle) { const at = b && fc && b.attacker === fc.uid, bl = b && fc && b.blocker === fc.uid;
    if (!(f.battle === "アタック" ? at : f.battle === "ブロック" ? bl : at || bl)) return false; }
  if (f.notBattle && b && fc && ((f.notBattle !== "ブロック" && b.attacker === fc.uid) || (f.notBattle !== "アタック" && b.blocker === fc.uid))) return false;
  if (f.symMin != null && (fc ? symsOf(fc, st) : fa.symbols || []).length < f.symMin) return false;
  if (f.famMin != null && (fa.families || []).length < f.famMin) return false;
  return true;
}
// 効果で与えられたキーワード効果【kw】を持つか（コーンヒーロの“【激突】…”を与える など。effects.js が与える文の効果に kws を付けている）
// 自分に付いた効果（fx）・自分の常時効果（“【X】…”を得る）・場のカードの「〜すべてに与える」・このターンの決まり（turnRule）を見る
let kwDepth = 0;
function kwGranted(st, p, fc, kw) {
  if (!fc || !st || !p) return false;
  const has = s => !!s && (s.kws || []).includes(kw);
  if ((fc.fx || []).some(has)) return true;
  if (kwDepth) return false;
  kwDepth++; try {
    return staticActive(st, p, fc).some(([s]) => s.op === "flag" && s.tgt !== "all" && has(s)) || groupFlags(st, p, fc, has).length > 0;
  } finally { kwDepth--; }
}
// 効果文にキーワード効果【kw】を持つか（「【水流】を持つ自分のスピリット」のような言及は数えない。2026-12-08 サラッカが自分の言及で条件を満たしていた）
// 「“【激突】…”を与える」の“”の中も、ほかのカードに与える効果なので数えない（2026-12-08 レスティエルがコーンヒーロを【激突】持ちとして手札に加えていた）
function hasKwText(eff, kw) {
  const t = eff || ""; let i = -1;
  while ((i = t.indexOf("【" + kw, i + 1)) >= 0) { const j = t.indexOf("】", i); const pre = t.slice(0, i);
    if (pre.split("“").length > pre.split("”").length) continue;  // “”の中
    if (j < 0) return true; if (!/^(を持つ|を持た|を与え|を得|を発揮|の効果|によって|で破棄|が発揮|を失)/.test(t.slice(j + 1))) return true; }
  return false;
}
// カード1枚のシンボル（効果で足したもの・「その色のシンボル1つを失う」も入れる）
let symDepth = 0;
function symsOf(fc, st) {
  const f = face(fc.no, fc.side), out = ["spirit", "nexus", "token"].includes(f.kind) ? f.symbols.slice() : [];
  out.push(...(fc.extra_symbols || []));
  for (const x of fxOf(fc, "sym")) out.push(...x.v);
  // 常時効果の「このスピリットに緑シンボル1つを追加する」（『自分のターン』など期間つき。2026-12-08 ソーディッシュのシンボルが数えられていなかった）
  const p = st && !symDepth ? ["p1", "p2"].find(q => st.players[q].field.includes(fc)) : null;
  if (p) { symDepth++; try {
    for (const [s, k] of staticActive(st, p, fc)) if (s.op === "flag" && s.k === "sym" && s.tgt === "self") for (let i = 0; i < k; i++) out.push(...s.v);
    for (const s of groupFlags(st, p, fc, "sym")) out.push(...s.v);
    for (const [s] of staticActive(st, p, fc)) if (s.op === "flag" && s.k === "symSet" && s.tgt === "self") { out.length = 0; out.push(...s.v); }  // 常時の symSet（2期 超時空重力炉「シンボルを白のシンボル3つにする」）
    if (groupFlags(st, p, fc, "symDup").length && out.length) out.push(out[0].replace("EX", ""));  // 「〜すべてのシンボルを、同じ色のシンボル2つにする」（2期 海底に眠りし古代都市・炎皇帝アグニフォン）
  } finally { symDepth--; } }
  const set = fxOf(fc, "symSet"); if (set.length) { out.length = 0; out.push(...set[set.length - 1].v); }
  for (const x of fxOf(fc, "symDup")) if (out.length) out.push(out[0].replace("EX", ""));
  for (const x of fxOf(fc, "symLose")) { const i = out.findIndex(y => y.includes(x.v)); if (i >= 0) out.splice(i, 1); }
  return out;
}
function fieldSymbols(st, p) {
  const out = [];
  for (const fc of st.players[p].field) for (const s of symsOf(fc, st)) out.push([s, fc.uid]);
  return out;
}
function symbolMatches(sym, red) {
  const colors = [...sym].filter(ch => COLORS.includes(ch));
  if (red === "◇") return colors.length > 0;
  if (red === "神") return sym.startsWith("神");
  if (red === "極") return sym === "極";
  return colors.includes(red);
}
function maxMatch(syms, reds) {  // 二部マッチングで満たせる軽減シンボルの最大数
  const match = {};
  const tryI = (i, seen) => {
    for (let j = 0; j < reds.length; j++) {
      if (seen.has(j) || !symbolMatches(syms[i], reds[j])) continue;
      seen.add(j);
      if (!(j in match) || tryI(match[j], seen)) { match[j] = i; return true; }
    }
    return false;
  };
  let n = 0;
  for (let i = 0; i < syms.length; i++) if (tryI(i, new Set())) n++;
  return n;
}
const hasKeishou = f => /《継召》/.test(f.effect || "");
function handPayOk(st, p, f) { return !!st && isSpK(f.kind) && ruleFlags(st, p, "handPay").length > 0 && (st.used || {})[`${p}#handPay`] !== st.turn; }
function payCost(st, p, no, side = "A", keishou = [], opts = {}) {  // 11-1-1-2〜4 → [支払うコスト, 軽減した数]
  const f = face(no, side), reds = f.reduction, ex = [];
  if (keishou.length && !hasKeishou(f)) err("《継召》を持つカードだけが継召できる [12-2-1-3]");
  for (const uid of keishou) {  // 12-2-1-3 継召
    const [q, z, c] = cardAt(st, uid);
    if (q !== p || z !== "trash") err("継召に使えるのは自分のトラッシュのカードだけ");
    const exs = trashSyms(st, c).filter(s => s.endsWith("EX"));
    if (!exs.length) err(`${cname(st, uid)} は EX シンボルを持たない`);
    ex.push(...exs);
  }
  if (keishou.length > reds.length) err("継召で除外できるのは軽減シンボルの数まで [12-2-1-3-2-1]");
  if (keishou.length && maxMatch(ex, reds) < ex.length) err("軽減シンボルと色が合わない EX シンボルは除外できない");
  let base = f.cost, syms = ex.concat(fieldSymbols(st, p).map(x => x[0])), extra = 0, redAll = false, plusRed = 0, once = false;
  for (const ab of f.abilities) for (const s of ab.kind === "static" ? ab.steps : []) {
    if (s.op !== "costmod" || (s.c && !condOk(st, p, s.c, null)) || (s.onlyVia && opts.via !== s.onlyVia)) continue;
    if (s.set != null) { if (s.once && ((st.used || {})[`${p}:${f.name}#cm`] === st.turn)) continue; base = s.set; once = once || s.once; }
    if (s.per) { const k = selCands(st, p, {who: s.per.who, type: s.per.type, f: s.per.f}).length; base -= Math.min(s.max ?? 1e9, s.d * Math.floor(k / s.per.per)); }
    if (s.redAll) redAll = true;
    if (s.trashSym) for (const c of st.players[p].trash) syms.push(...face(c.no, c.side || "A").symbols);
    if (s.redPerOpReserve) plusRed += st.players[other(p)].cores.reserve;
  }
  const q = other(p);
  if (isSpK(f.kind)) for (const c of st.players[p].field) for (const [s] of staticActive(st, p, c)) {
    if (s.op !== "flag" || s.k !== "summonSym" || !cardOk(st, p, null, f, s.f || {})) continue;
    const k = s.tf ? st.players[p].field.filter(x => isSpK(face(x.no, x.side).kind) && cardOk(st, p, x, face(x.no, x.side), s.tf, true)).length : 1;
    for (let i = 0; i < k; i++) syms.push(s.v);
  }
  if (isSpK(f.kind)) for (const c of st.players[q].field) for (const [s] of staticActive(st, q, c))
    if (s.op === "flag" && s.k === "summonTax" && cardOk(st, p, null, f, s.f || {})) extra += s.v;
  // 初年度の常時効果：軽減シンボルを与える・コストを N にする・余分に支払う・軽減できない（tgt:"rule" の flag）
  let reds2 = reds, noRed = false;
  for (const x of [p, q]) for (const c of st.players[x].field) for (const [s] of staticActive(st, x, c)) {
    if (s.op !== "flag" || s.tgt !== "rule" || !["addRed", "costSet", "costTax", "noRed"].includes(s.k)) continue;
    const who = s.who || "me"; if ((who === "me" && x !== p) || (who === "op" && x === p)) continue;
    if (s.type && s.type !== f.kind) continue;
    if (!cardOk(st, p, null, f, s.f || {})) continue;
    if (s.k === "addRed") reds2 = reds2.concat([...s.v]);
    else if (s.k === "costSet") base = s.v;
    else if (s.k === "costTax") extra += s.v;
    else if (s.k === "noRed") noRed = true;
  }
  for (const r of st.turnRules || []) {  // 部品：このターン中だけのコストの決まり（ゴッドスピード「コストを4にする」など）
    if (r.turn !== st.turn || !["addRed", "costSet", "costTax", "noRed"].includes(r.k) || !ruleWho(r, p)) continue;
    if (r.type && r.type !== f.kind) continue;
    if (!cardOk(st, p, null, f, r.f || {})) continue;
    if (r.k === "addRed") reds2 = reds2.concat([...r.v]); else if (r.k === "costSet") base = r.v === "life" ? st.players[p].cores.life : r.v; else if (r.k === "costTax") extra += r.v; else if (r.k === "noRed") noRed = true;  // costSet の v life：自分のライフと同じ数（2期 ビッグバンエナジー）
  }
  const red = noRed ? 0 : redAll ? reds2.length : Math.min(reds2.length, maxMatch(syms, reds2) + plusRed);
  const out = [Math.max(0, Math.max(0, base) - red) + extra, red];
  out.once = once;
  if ((opts.handPay || []).length) {  // 部品 handPay：このターン中1回、スピリットカードの召喚コストを、コスト1につき手札1枚の破棄で払う（2期 ビクティム）
    const k = opts.handPay.length;
    if (!handPayOk(st, p, f)) err("今は手札を破棄してコストを払えない");
    if (k > out[0]) err(`手札で払えるのは支払うコスト（${out[0]}）まで`);
    out[0] -= k; out.handPay = k;
  }
  if (out[0] > 0 && face(no, side).kind === "nexus" && st.step === "main" && ruleFlags(st, p, "nexusMillPay").length && st.players[p].deck.length > out[0]) { out.mill = out[0]; out[0] = 0; }  // 1期 栄光の表彰台：コスト1につきデッキ1枚破棄で払う（使えるときは必ず使う・推定）
  return out;
}

// ---------------------------------------------------------------- 表示用（伏せる）
function view(st, viewer) {
  const v = clone(st);
  v.viewer = viewer;
  for (const [p, pl] of Object.entries(v.players)) {
    pl.deck_count = pl.deck.length;
    pl.deck = [];
    if (p !== viewer) {
      pl.hand = pl.hand.map(c => (pl.revealed.includes(c.uid) ? c : {uid: c.uid, hidden: true}));
      pl.peek = [];
      if (pl.burst && !pl.burst.open) pl.burst = {uid: pl.burst.uid, hidden: true};
    } else {
      const pool = {};
      for (const q of Object.values(st.players)) for (const c of q.deck) pool[c.uid] = c;
      pl.peek = st.players[p].peek.filter(u => pool[u]).map(u => pool[u]);
    }
    // スピリット化していないネクサスは BP を出さない（bp: null）
    for (const fc of pl.field) { fc.lv = level(st, p, fc); fc.bp = face(fc.no, fc.side).kind === "nexus" && !hasFx(fc, "asSpirit") ? null : bp(st, p, fc); fc.total_cores = totalCores(st, p, fc); }
  }
  v.legal = legal(st, viewer);
  v.log = st.log.slice(-120);
  v.fx = (st.fx || []).map(e => e.k === "draw" && e.p !== viewer ? Object.assign({}, e, {cards: e.cards.map(() => ({hidden: true}))}) : e);
  delete v.seed;
  return v;
}

// ---------------------------------------------------------------- 手番
function prompt(st, p, kind, kw = {}) {
  if (kind === "attack" && attackEnded(st) && st.step === "attack" && !st.battle) { log(st, p, "効果でアタックステップを終了"); return runSteps(st, "main2"); }  // 1期 サイレントウォール・妖機妃ソール
  st.prompt = Object.assign({player: p, kind}, kw);
}
function legal(st, p) {
  const pr = st.prompt;
  if (st.winner || !pr) return st.step === "lobby" && !st.players[p].deck_ready ? ["deck"] : [];
  if (pr.player !== p) return ["resign"];
  const base = {order: ["order"], mulligan: ["mulligan"],
    main: ["summon", "place", "magic", "core", "burst_set", "mirage_set", "effect", "end_step"],
    attack: ["attack", "effect", "end_step"], flash: ["magic", "summon", "effect", "pass"],
    block: ["block", "no_block"], window: ["op", "done"], choose: ["choose"]}[pr.kind];
  if (pr.kind === "main" || pr.kind === "flash") base.push("activate");
  return base.concat(["resign"]);
}

// ---------------------------------------------------------------- 進行
function startIfReady(st) {
  const a = st.players.p1, b = st.players.p2;
  if (st.step !== "lobby" || !(a.deck_ready && b.deck_ready)) return;
  for (const p of ["p1", "p2"]) {  // 6-2-1-2〜4
    const pl = st.players[p];
    shuffle(st, pl.deck);
    pl.cores = {reserve: 3, trash: 0, life: 5};
    pl.soul = "reserve";
    draw(st, p, 4, true);
  }
  const win = rand(st)() < 0.5 ? "p1" : "p2";  // 6-2-1-5 ジャンケンの代わり
  st.step = "order";
  log(st, null, `ジャンケン（乱数）：${st.players[win].name} が先攻・後攻を選ぶ`);
  prompt(st, win, "order");
}
function draw(st, p, n = 1, quiet = false) {
  const pl = st.players[p];
  let got = 0;
  if (!quiet && st.step && st.step !== "draw" && ruleFlags(st, p, "noExtraDraw").length) { log(st, p, "効果で、ドローステップ以外ではドローできない"); return 0; }  // 部品 noExtraDraw（2期 豚人チョウハッカイ）
  for (let i = 0; i < n; i++) { if (!pl.deck.length) break; pl.hand.push(pl.deck.shift()); got++; }  // 1-4-2
  if (!quiet) log(st, p, `${got} 枚ドロー`);
  if (got) fx(st, "draw", p, pl.hand.slice(-got));
  if (got && !quiet) fireEvent(st, "drew", {owner: p, by: p, n: got, drawStep: st.step === "draw"});  // 出来事 drew（2期 ダークアンキラーザウルス）
  if (got) for (const fc of st.players[other(p)].field) if (fc.state === "tapped" && hasState(st, other(p), fc, "untapOnOpDraw")) { fc.state = "up"; log(st, other(p), `${cnameFc(fc)} は相手のドローで回復した`); }  // 初年度「相手がデッキからカードをドローするとき回復する」
  return got;
}
function beginTurn(st, p) {
  st.turn += 1; st.active = p;
  log(st, p, `―― 第${st.turn}ターン ${st.players[p].name} ――`);
  runSteps(st, "start");
}
const firstTurn = st => st.turn === 1;
function runSteps(st, step) {
  const p = st.active, pl = st.players[p];
  for (const s of STEPS.slice(STEPS.indexOf(step))) {
    if (s === "main2" && isEternal(st.format)) continue;  // エターナルには第2メインステップが無い：入りもしない（帯も出さない。2026-12-08 ユーザー「そこは絶対」）
    st.step = s; clearFx(st, "step"); fx(st, "step", p, [], {step: s, turn: st.turn});  // 画面：ステップの帯
    if (root.Engine && root.Engine.onStep) root.Engine.onStep(st);  // 画面：ステップの始まりの盤面を控える（帯と動きを合わせる）
    if (s === "start") {
      if (!pl.deck.length) return finish(st, other(p), "スタートステップでデッキが0枚");  // 7-2-1
    } else if (s === "core") {
      if (firstTurn(st)) continue;  // 7-3-3
      putCores(st, p, "reserve", 1);
      log(st, p, "コアステップ：ボイドからコア1個をリザーブへ");
    } else if (s === "draw") {
      const h0 = pl.hand.length; draw(st, p, 1); st.drawStepCard = pl.hand.length > h0 ? {p, uid: pl.hand[pl.hand.length - 1].uid, turn: st.turn} : null;  // 部品 undraw 用
    } else if (s === "refresh") {
      const ups = [];
      for (const fc of pl.field) { if (hasState(st, p, fc, "noRefresh")) { log(st, p, `${cnameFc(fc)} は効果で回復しない`); continue; } if (fc.state === "tapped") ups.push(fc); if (untapBlocked(st, fc)) { log(st, p, `${cnameFc(fc)} は効果で回復できない`); continue; } fc.state = fc.state !== "heavy" ? "up" : "tapped"; }  // 5-14-2
      for (const fc of ups) fire(st, "refresh_untap_self", p, fc);  // 初年度 魔界侯爵コキュートス「このスピリットが回復するとき」
      const n = pl.cores.trash, soul = pl.soul === "trash";
      moveCores(st, p, "trash", "reserve", n + (soul ? 1 : 0), soul);
      log(st, p, `リフレッシュ：回復・トラッシュのコア${n + (soul ? 1 : 0)}個をリザーブへ`);
    } else if ((s === "attack" || s === "main2") && firstTurn(st)) continue;  // 7-7-2 / 7-8-2
    else if (s === "attack" && attackEnded(st)) { log(st, p, "効果でアタックステップをなくす"); continue; }  // エターナルには第2メインステップが無い（公式ルールマニュアル eternal page05）
    if (["start", "core", "draw", "refresh", "main", "attack", "end"].includes(s) && openStepWindows(st, s)) {
      setAfter(st, {then: "step", step: s});
      if (!nextWindow(st)) windowsDone(st);
      return;
    }
    if (s === "main" || s === "main2") return prompt(st, p, "main");
    if (s === "attack") return prompt(st, p, "attack");
    if (s === "end") return endTurn(st);
  }
  return endTurn(st);
}
function continueAfterStep(st, s) {
  const p = st.active;
  if (s === "main" || s === "main2") prompt(st, p, "main");
  else if (s === "attack") prompt(st, p, "attack");
  else if (s === "end") endTurn(st);
  else runSteps(st, STEPS[STEPS.indexOf(s) + 1]);
}
function endTurn(st) {
  const p = st.active;
  for (const pl of Object.values(st.players)) for (const fc of pl.field) { fc.bp_mod = 0; fc.bp_battle = 0; delete fc.extra_symbols; delete fc.fx; }  // 7-9-1-1
  st.delayed = (st.delayed || []).filter(d => d.dur !== "turn" && d.dur !== "battle");
  log(st, p, "エンドステップ：ターン終了");
  beginTurn(st, other(p));
}
function finish(st, winner, why) {
  st.winner = winner; st.step = "over"; st.prompt = null; st.windows = [];
  log(st, null, `決着：${st.players[winner].name} の勝ち（${why}）`);
}

// ---------------------------------------------------------------- 効果処理の窓
const STEP_KEYS = {start: ["スタートステップ"], core: ["コアステップ"], draw: ["ドローステップ"], refresh: ["リフレッシュステップ"],
  main: ["メインステップ開始時"], attack: ["アタックステップ開始時"], end: ["エンドステップ』", "『エンドステップ", "ターン終了時"]};
// キーワードで手動の窓を開く古い仕組みに使う行：自動にも条件判定にもできなかった「〜時、」の効果の、「〜時」の部分だけ
// （Lv と『期間』が合っているものだけ）
const otherLines = (fa, ok = () => true) => fa.abilities.filter(a => a.kind === "other" && /時、/.test(a.text) && ok(a)).map(a => a.text.split("時、")[0] + "時").join("\n");
function texts(st, p) {
  const pl = st.players[p];
  const out = pl.field.map(c => { const lv = level(st, p, c); return otherLines(face(c.no, c.side), a => lvOk(a, lv) && periodOk(st, p, c, a.period)); });
  if (pl.mirage) out.push(face(pl.mirage.no).effect);
  return out;
}
function hasKey(st, p, keys, uids = [], burst = false) {
  if (burst && st.players[p].burst) return true;
  const pool = texts(st, p);
  for (const uid of uids) { try { const [, , c] = cardAt(st, uid); pool.push(otherLines(face(c.no, c.side || "A"))); } catch (e) {} }
  return pool.some(t => keys.some(k => t.includes(k)));
}
function openWindow(st, p, reason, o = {}) {
  if (o.force || hasKey(st, p, o.keys || [], o.uids || [], o.burst)) { st.windows.push({player: p, reason}); return true; }
  return false;
}
const STEP_EV = {start: "start", core: "core", draw: "draw", refresh: null, main: "start_main", attack: "start_attack", end: "end"};
function openStepWindows(st, s) {
  const p = st.active, keys = STEP_KEYS[s], ev = STEP_EV[s];
  if (ev) for (const q of [p, other(p)]) for (const fc of st.players[q].field.slice()) fire(st, ev + (q === p ? "_self" : "_op"), q, fc);
  if (s === "end") fireDelayed(st, "end_step", null);  // 部品 delay ev:"end_step"：「エンドステップに〜」
  flushPend(st);
  openWindow(st, p, `${STEP_JA[s]}の効果`, {keys});
  openWindow(st, other(p), `相手の${STEP_JA[s]}の効果`, {keys: keys.map(k => "相手の" + k)});
  return st.windows.length > 0;
}
// 先頭の窓を進める。自動の効果は選ぶところまで（または最後まで）実行する。人の入力を待つなら true
// 同時に発揮する効果（まだ始めていない自動の効果が続けて並んでいる）：ターンプレイヤーの効果を先に、
// 同じプレイヤーの効果が2つ以上あれば、そのプレイヤーが処理する順を選ぶ
const fresh = w => w.auto && !w.auto.logged && !w.ordered;
function askOrder(st) {
  let k = 0; while (k < st.windows.length && fresh(st.windows[k])) k++;
  if (k < 2) return false;
  const grp = st.windows.slice(0, k), t = st.active;
  grp.sort((a, b) => (a.player === t ? 0 : 1) - (b.player === t ? 0 : 1));
  st.windows.splice(0, k, ...grp);
  const who = grp[0].player, mine = grp.filter(x => x.player === who);
  if (mine.length < 2) { grp[0].ordered = true; return false; }
  const cands = mine.map((x, i) => `${i + 1}：${face(x.auto.no, x.auto.side).name}「${(x.auto.inline || abilityOf(x.auto.no, x.auto.side, x.auto.ab) || {text: ""}).text.replace(/\n/g, " ").slice(0, 30)}…」`);
  prompt(st, who, "choose", {reason: "同時に発揮する効果がある。先に処理する効果を選ぶ", cands, n: 1, upto: false, goal: "help", what: "order"});
  return true;
}
function actOrderPick(st, p, a) {
  const pr = st.prompt, i = pr.cands.indexOf((a.cards || [])[0]);
  if (i < 0) err("先に処理する効果を1つ選ぶ");
  const who = st.windows[0].player, idx = []; for (let j = 0; j < st.windows.length && fresh(st.windows[j]); j++) if (st.windows[j].player === who) idx.push(j);
  const [w] = st.windows.splice(idx[i], 1); w.ordered = true; st.windows.unshift(w);
  log(st, p, `先に処理：${face(w.auto.no, w.auto.side).name}`);
  if (!nextWindow(st)) windowsDone(st);
}
function nextWindow(st) {
  while (st.windows.length) {
    if (askOrder(st)) return true;
    const w = st.windows[0];
    if (!w.auto) { prompt(st, w.player, "window", {reason: w.reason}); return true; }
    if (runAuto(st, w) === "wait") return true;
    st.windows.shift();
    st.windows.unshift(...(st.pend || [])); st.pend = [];
    ruleProcess(st);
    if (st.winner) return true;
  }
  return false;
}
function windowsDone(st) {
  const cont = st.after_windows; delete st.after_windows;
  if (!st.winner && cont) runCont(st, cont);
}
function runCont(st, cont) {
  const t = cont.then;
  if (t === "step") continueAfterStep(st, cont.step);
  else if (t === "prompt") { if (cont.kind === "attack" && st.battle) return; prompt(st, cont.player, cont.kind); }
  else if (t === "battle") battleNext(st, cont.stage);
  else if (t === "flash_used") flashAfterUse(st, cont.player);
  else if (t === "magic_done") { finishMagic(st); runCont(st, cont.next); }
}
function setAfter(st, cont) { st.after_windows = cont; }

// ---------------------------------------------------------------- ルール処理
function ruleProcess(st) {  // 10：消滅（3-2-5-4）とライフ0
  for (const [p, pl] of Object.entries(st.players)) {
    for (const fc of pl.field.slice()) {
      if (totalCores(st, p, fc) < lv1Cost(fc) + lvCostPlus(st, p, fc)) {
        if (st.effBy && st.effBy !== p && isSpK(face(fc.no, fc.side).kind)) (st.vanishT = st.vanishT || {})[st.effBy] = st.turn;
        if (isSpK(face(fc.no, fc.side).kind)) (st.vanishAnyT = st.vanishAnyT || {})[p] = st.turn;  // 「このターンに自分の効果で相手のスピリットが消滅していたなら」用
        const copy = Object.assign({}, fc);
        leaveField(st, p, fc.uid, "trash");
        log(st, p, `${cnameFc(fc)} はコアが Lv1 コスト未満になり消滅`); fx(st, "vanish", p, [copy]);
        fireEvent(st, "vanished", {owner: p, card: copy, by: st.effBy || p, how: st.effBy ? "effect" : "rule"});
      }
    }
  }
  for (const [p, pl] of Object.entries(st.players)) {
    if (!Number.isFinite(pl.cores.life)) pl.cores.life = 0;  // 壊れた値で決着を逃さない
    if (pl.cores.life + (pl.soul === "life" ? 1 : 0) <= 0 && !["lobby", "order", "mulligan", "over"].includes(st.step))
      return finish(st, other(p), "ライフが0");
  }
}
const cnameFc = fc => face(fc.no, fc.side).name;
function coreToReserve(st, u) {  // 場のカードのふつうのコア1個をリザーブへ
  const [q, , fc] = cardAt(st, u), pl = st.players[q];
  if (fc.cores > 0) { fc.cores--; pl.cores.reserve++; }
}
function leaveField(st, p, uid, zone, toPlayer = null) {  // 4-5-4 置かれていたコアは持ち主のリザーブへ
  const pl = st.players[p], fc = fieldCard(st, p, uid);
  pl.field.splice(pl.field.indexOf(fc), 1);
  pl.cores.reserve += fc.cores;
  if (pl.soul === uid) pl.soul = "reserve";
  const b = st.battle;
  if (b && (uid === b.attacker || uid === b.blocker)) (b.gone = b.gone || []).push(uid);
  if (face(fc.no).kind === "token") return;  // 5-20-2-6
  const card = {uid: fc.uid, no: fc.no, side: "A"};
  const dest = st.players[toPlayer || fc.owner || p];
  if (zone === "deck_top") dest.deck.unshift(card);
  else if (zone === "deck_bottom") dest.deck.push(card);
  else dest[zone].push(card);
  if (zone === "hand" && face(fc.no).kind === "spirit") { const o = toPlayer || fc.owner || p, k = ruleFlags(st, o, "bounceDraw").length; if (k) { log(st, o, "リターンドロー：手札に戻ったので1枚ドロー"); draw(st, o, k); } }  // 1期 リターンドロー
}

// ---------------------------------------------------------------- 行動
function apply(st, p, a) {
  const t = a.type;
  if (t === "resign") {
    if (st.winner) err("もう決着している");
    log(st, p, "投了");
    return finish(st, other(p), "投了");  // 1-3-4
  }
  if (t === "deck") return actDeck(st, p, a);
  const pr = st.prompt;
  if (st.winner) err("もう決着している");
  if (!pr || pr.player !== p) err("今はあなたの番ではない");
  if (!legal(st, p).includes(t)) err(`今はその行動はできない（${pr.kind}）`);
  ACTIONS[t](st, p, a);
  if (t !== "op") ruleProcess(st);
}
function actDeck(st, p, a) {
  if (st.step !== "lobby") err("デッキはゲーム開始前にだけ出せる");
  const cards = Array.isArray(a.cards) ? a.cards : parseDeck(a.text || "");
  const errs = checkDeck(cards, st.format);
  if (errs.length) err("デッキが条件を満たさない：\n" + errs.join("\n"));
  const pl = st.players[p];
  pl.deck = cards.map(no => ({uid: newUid(st), no, side: "A"}));
  pl.deck_ready = true;
  if (a.name) pl.name = a.name;
  log(st, p, `デッキを出した（${cards.length} 枚）`);
  startIfReady(st);
}
function actOrder(st, p, a) {
  const first = (a.choice || "first") === "first" ? p : other(p);
  st.first = first;
  log(st, p, `${st.players[first].name} が先攻`);
  st.step = "mulligan";
  prompt(st, first, "mulligan");
}
function actMulligan(st, p, a) {
  const pl = st.players[p];
  if (a.redraw) {  // 6-2-1-7
    pl.deck.push(...pl.hand); pl.hand = [];
    shuffle(st, pl.deck); draw(st, p, 4, true);
    log(st, p, "手札を引き直した");
  } else log(st, p, "引き直さない");
  pl.mulligan = !!a.redraw;
  const q = other(p);
  if (st.players[q].mulligan === null) prompt(st, q, "mulligan"); else beginTurn(st, st.first);
}
function resolvePayment(st, p, a, cost) {  // 11-1-1-5
  const pay = {};
  for (const [k, v] of Object.entries(a.pay || {})) if (+v) pay[k] = +v;
  const soul = a.pay_soul || null;
  const total = sum(Object.values(pay)) + (soul ? 1 : 0);
  if (total !== cost) err(`支払うコストは ${cost}（今の指定は ${total}）。過剰にも不足にも払えない [11-1-1-5]`);
  const pl = st.players[p];
  for (const loc of Object.keys(pay).concat(soul ? [soul] : []))
    if (loc !== "reserve" && !pl.field.some(fc => fc.uid === loc)) err("コストはフィールドかリザーブのコアで払う");
  for (const [loc, n] of Object.entries(pay)) takeCores(st, p, loc, n);
  if (soul) takeCores(st, p, soul, 1, true);
  pl.cores.trash += sum(Object.values(pay));
  if (soul) pl.soul = "trash";
}
function fromHand(st, p, uid) {
  const [q, z, c] = cardAt(st, uid);
  if (q !== p || z !== "hand") err("手札のカードを選んで");
  return c;
}
function placeCores(st, p, fc, cores, soulFrom) {
  const pl = st.players[p];
  for (const [loc, v] of Object.entries(cores || {})) {
    const n = +v; if (!n) continue;
    if (loc !== "reserve" && loc !== "void" && !pl.field.some(x => x.uid === loc)) err("置くコアはフィールドかリザーブから");
    takeCores(st, p, loc, n);
    fc.cores += n;
  }
  if (soulFrom) { takeCores(st, p, soulFrom, 1, true); pl.soul = fc.uid; }
}
function withRollback(st, fn) {
  const snap = clone(st);
  try { return fn(); } catch (e) { for (const k of Object.keys(st)) delete st[k]; Object.assign(st, snap); throw e; }
}
function checkTiming(st, p, f, a) {  // 12-2-1-4 / 12-2-1-5
  const k = st.prompt.kind;
  if (k === "main") { if (f.main || f.flash || a.force) return; err("[メイン]か[フラッシュ]を持たないマジック。使える条件を満たしているなら force を付けて"); }
  if (k === "flash") { if (f.flash || a.force) return; err("フラッシュタイミングで使えるのは[フラッシュ]だけ"); }
}
function soulMagicOk(st, p, f) {
  const m = f.effect.match(/《ソウルマジック：([赤紫緑白黄青]+)》/);
  if (!m) return false;
  const syms = fieldSymbols(st, p).map(x => x[0]);
  return [...m[1]].every(c => syms.some(s => s.includes(c)));
}
const newFieldCard = (c, p) => ({uid: c.uid, no: c.no, side: c.side || "A", state: "up", cores: 0, bp_mod: 0, owner: p});
// カットインに出すマジックの文：今のタイミング（メイン／フラッシュ）の効果
// 効果の名前としての【キーワード】：行の頭（[Lv]・《》・【】・『』のうち本文より前）にある【】だけ。本文の「【地鳴】を持つ」などは除く
// カットインでカード名のかわりに大きく出す（2026-12-07 ユーザー「【】ついてる効果はカード名じゃなく【】内の効果を押し出して」）
function abKw(ab) {
  if (!ab || !ab.line || ab.kind === "keyword") return "";
  const body = ab.text || "", i = body ? ab.line.lastIndexOf(body) : -1, head = i > 0 ? ab.line.slice(0, i) : ab.line.split("『")[0];
  for (const m of head.matchAll(/【([^】]+)】/g)) if (!/^起動/.test(m[1])) return m[1];  // 与えた【起動：フラッシュ】【覚醒】は【覚醒】（2026-12-08 ユーザー指摘）
  return "";
}
function magicText(st, f) {
  const t = st.prompt && st.prompt.kind === "flash" ? "フラッシュ" : "メイン";
  const ab = f.abilities.find(a => a.kind === "magic" && (a.timing || []).some(x => x.includes(t === "フラッシュ" ? "flash" : "main") || x.includes(t))) || f.abilities.find(a => a.kind === "magic");
  return {text: ((ab && ab.text) || "").replace(/\n/g, " ").slice(0, 90), kw: abKw(ab)};
}
// 初年度：マジックの使用の制限（ターンに1回・コストを払わないと使えない・コストN以下は使えない・シンボルと同じ色だけ）と、このバトル中のフラッシュ禁止
function magicRules(st, p, c, f, a) {
  for (const x of [p, other(p)]) for (const fc of st.players[x].field) for (const [s] of staticActive(st, x, fc)) {
    if (s.op !== "flag" || s.tgt !== "rule" || s.k !== "magicRule") continue;
    const who = s.who || "me"; if ((who === "me" && x !== p) || (who === "op" && x === p)) continue;
    const v = s.v || {}, nm = face(fc.no, fc.side).name;
    if (v.once && st.magicUsed && st.magicUsed.turn === st.turn && (st.magicUsed[p] || []).length) err(`${nm}：マジックはターンに1回しか使えない`);
    if (v.costMax != null && f.cost <= v.costMax) err(`${nm}：コスト${v.costMax}以下のマジックは使えない`);
    if (v.noFree && (a.soul_magic || payCost(st, p, c.no)[0] <= 0)) err(`${nm}：コストを払わなければマジックは使えない`);
    if (v.reserveOnly && (Object.keys(a.pay || {}).some(k => k !== "reserve" && +a.pay[k]) || (a.pay_soul && a.pay_soul !== "reserve"))) err(`${nm}：マジックのコストはすべてリザーブから払う`);  // 1期 螺旋の塔
    if (v.noFlash && st.prompt && st.prompt.kind === "flash") err(`${nm}：フラッシュでマジックは使えない`);
    if (v.noTrashColor) { const cols = new Set(st.players[p].trash.filter(x => face(x.no).kind === "magic").flatMap(x => [...(face(x.no).attributes || "")])); if ([...(f.attributes || "")].some(ch => COLORS.includes(ch) && cols.has(ch))) err(`${nm}：トラッシュにあるマジックと同じ色のマジックは使えない`); }  // 2期 獣皇子バハムンド  // 2期 軍師ショウジョウジ・鎖縛の武舞台
    if (v.symColor) { const cols = new Set(fieldSymbols(st, p).map(x => x[0])); if (![...(f.attributes || "")].some(ch => cols.has(ch))) err(`${nm}：自分のフィールドのシンボルと同じ色のマジックしか使えない`); }
  }
}
// 初年度：p に効く tgt:"rule" の flag（who：me＝持ち主・op＝相手・both）
function ruleFlags(st, p, k) {
  const out = [];
  for (const r of st.turnRules || []) if (r.turn === st.turn && r.k === k && ((r.who === "me") === (r.p === p) || r.who === "both")) out.push(r);  // このターン中だけの決まり（皇帝アンプルール）
  for (const x of [p, other(p)]) for (const c of st.players[x].field) for (const [s] of staticActive(st, x, c)) {
    if (s.op !== "flag" || s.tgt !== "rule" || s.k !== k) continue;
    const who = s.who || "me"; if ((who === "me" && x !== p) || (who === "op" && x === p)) continue;
    out.push(s);
  }
  return out;
}
let famDepth = 0;
function noFamNow(st, q, fc) { famDepth++; try { return ["spirit", "token"].includes(face(fc.no, fc.side).kind) && ruleFlags(st, q, "noFam").some(r => r.all || totalCores(st, q, fc) <= 2); } catch (e) { return false; } finally { famDepth--; } }
function famAsOf(st, q, fc) { famDepth++; try { const fa = face(fc.no, fc.side); return groupFlags(st, q, fc, "famAs").map(s => s.v).concat(fxOf(fc, "famAs").map(x => x.v)).concat((st.turnRules || []).filter(r => r.turn === st.turn && r.k === "famGive" && r.p === q && (fa.families || []).some(x => r.from.includes(x))).map(r => r.v)); } catch (e) { return []; } finally { famDepth--; } }
// 初年度「このスピリットは〜のスピリットとしても扱う」：色を足す
let colorDepth = 0;
function attrOf(st, q, fc, fa) {
  let a = fa.attributes || "";
  if (!fc || colorDepth > 0) return a;
  colorDepth++;
  try { for (const x of fxOf(fc, "colorAs")) a += x.v; for (const [s] of staticActive(st, q, fc)) if (s.op === "flag" && s.k === "colorAs" && s.tgt === "self") a += s.v; }
  catch (e) {} finally { colorDepth--; }
  return a;
}
// 初年度「ネクサスは破壊されない／相手の効果では破壊されない」
function nexusSafe(st, q, fc, by) {
  if (face(fc.no, fc.side).kind !== "nexus") return false;
  for (const x of [q, other(q)]) for (const c of st.players[x].field) for (const [s] of staticActive(st, x, c)) {
    if (s.op !== "flag" || s.k !== "nexusNoDestroy") continue;
    const who = s.who || "me"; if ((who === "me" && x !== q) || (who === "op" && x === q)) continue;
    if (s.v && s.v.opOnly && by === q) continue;
    if (s.v && s.v.f && !cardOk(st, q, fc, face(fc.no, fc.side), s.v.f, true)) continue;  // v.f：そのネクサスだけ（2期 ノルンの泉「白/黄のネクサス」）
    if (s.v && s.v.byColors) { const src = st.effSrc; if (!src || (s.v.byKinds && !s.v.byKinds.includes(src.kind)) || ![...(face(src.no, src.side).attributes || "")].some(ch => s.v.byColors.includes(ch))) continue; }  // byColors／byKinds：その色・種類の効果だけ（2期 機械神の加護「相手の赤のスピリット/マジック」）
    log(st, q, `${cnameFc(fc)} は効果で破壊されない`); return true;
  }
  return false;
}
function summonCapped(st, p) { const n = st.players[p].field.filter(x => isSpK(face(x.no, x.side).kind)).length; return ruleFlags(st, p, "summonCap").some(s => n >= s.v); }
function magicOk(st, p, c, a = {}) {  // AI 用：制限で使えないマジックを避ける
  try { magicRules(st, p, c, face(c.no), a); } catch (e) { if (e instanceof RuleError) return false; throw e; }
  return !(st.prompt && st.prompt.kind === "flash" && flashBanned(st, p, "magic"));
}
function flashBanned(st, p, kind) {  // kind: magic | hand | act
  const b = st.battle, w = b && b.noFlash && b.noFlash[p]; if (!w || !st.flash) return false;
  return w.includes("all") || (w.includes("hand") && kind !== "act") || (w.includes("magic") && kind === "magic");
}
function actPlay(st, p, a) {  // 11-1 / 11-2 / 11-3
  const c = fromHand(st, p, a.card), f = face(c.no);
  const want = {summon: "spirit", place: "nexus", magic: "magic"}[a.type];
  if (f.kind !== want) err({spirit: "スピリットではない", nexus: "ネクサスではない", magic: "マジックではない"}[want]);
  const fs = want === "spirit" && st.prompt.kind === "flash" ? flashSummonAb(st, p, c) : null;
  if (want !== "magic" && st.prompt.kind !== "main" && !fs) err("召喚・配置はメインステップだけ");
  if (fs && fs.reserveOnly) {  // 【神速】：コストも置くコアもリザーブから（初年度「【神速】の効果を変更する」で緩む：shinsokuSrc）
    const okSrc = new Set(["reserve"]); let any = false;
    for (const c2 of st.players[p].field) for (const [s] of staticActive(st, p, c2)) if (s.op === "flag" && s.k === "shinsokuSrc") { if (s.v === "self") okSrc.add(c2.uid); else any = true; }
    const bad = k => !okSrc.has(k);
    if (!any && (Object.keys(a.pay || {}).some(k => bad(k) && +a.pay[k]) || Object.keys(a.cores || {}).some(k => bad(k) && +a.cores[k]) || (a.pay_soul && bad(a.pay_soul)) || (a.soul_to && bad(a.soul_to)))) err(okSrc.size > 1 ? "この召喚は、コストも置くコアも効果のスピリットかリザーブから" : "この召喚は、コストも置くコアもリザーブから");
  }
  if (fs && fs.once) { const key = `${p}:${f.name}#fs`, used = st.used = st.used || {}; if (used[key] === st.turn) err("この効果はターンに1回"); used[key] = st.turn; }
  if (want === "magic") { checkTiming(st, p, f, a); magicRules(st, p, c, f, a); }
  if (st.prompt.kind === "flash" && flashBanned(st, p, want === "magic" ? "magic" : "hand")) err("このバトル中は、相手の効果でフラッシュタイミングに手札のカードを使えない");
  if (want === "spirit" && summonCapped(st, p)) err("効果で、これ以上スピリットを召喚できない");
  if (want === "spirit") for (const r of ruleFlags(st, p, "summonTurnCap")) if (cardOk(st, p, null, f, r.f || {}) && (st.summonLog || []).filter(x => x.turn === st.turn && x.p === p && cardOk(st, p, null, face(x.no, x.side), r.f || {})).length >= r.v) err(`効果で、このターンはもう召喚できない（${r.v}体まで）`);  // 部品 summonTurnCap（2期 夢想法師サンゾール）
  { const tn = want === "spirit" && f.abilities.find(x => x.tenshou);  // 【転召】：コストN以上の自分のスピリットがいなければ召喚できない
    if (tn && !st.players[p].field.some(x => face(x.no, x.side).kind === "spirit" && cardOk(st, p, x, face(x.no, x.side), {costMin: tn.tenshou.min, tenshouOf: [c.no, c.side || "A"]}))) err(`【転召】コスト${tn.tenshou.min}以上の自分のスピリットがいないので召喚できない`); }
  const kind0 = st.prompt.kind;
  const fc = withRollback(st, () => {
    let how;
    const pl = st.players[p];
    if (want === "magic" && a.soul_magic) {  // 12-2-1-2
      if (!soulMagicOk(st, p, f)) err("ソウルマジックの指定シンボルが自分のフィールドに無い");
      if (!(pl.soul === "reserve" || pl.field.some(x => x.uid === pl.soul))) err("フィールドかリザーブのソウルコアで払う");
      takeCores(st, p, pl.soul, 1, true);
      pl.soul = "trash";
      how = "ソウルコアだけで";
    } else {
      const ks = a.keishou || [];
      const hp = (a.handPay || []).filter(u => u !== c.uid);
      if (hp.some(u => !pl.hand.some(x => x.uid === u))) err("手札のカードを選んで");
      const pc = payCost(st, p, c.no, "A", ks, {handPay: hp}), [cost, red] = pc;
      resolvePayment(st, p, a, cost);
      if (pc.mill) { const got = pl.deck.splice(0, pc.mill); pl.trash.push(...got); log(st, p, `栄光の表彰台：配置のコスト${pc.mill}をデッキの上から${got.length}枚破棄して払った`); if (got.length) fx(st, "mill", p, got); }
      if (a.pay_soul) (st.soulPaid = st.soulPaid || {})[c.uid] = true;  // 「コストの支払いにソウルコアを使用していたなら」用
      if (pc.once) (st.used = st.used || {})[`${p}:${f.name}#cm`] = st.turn;
      if (ks.length) (st.kei = st.kei || {})[c.uid] = ks.map(u => cardAt(st, u)[2].no);  // 「この継召で除外した〜」用
      for (const uid of ks) moveCard(st, uid, "removed");
      if (hp.length) { (st.used = st.used || {})[`${p}#handPay`] = st.turn; handMove(st, p, hp, "trash"); log(st, p, `手札${hp.length}枚を破棄して、コスト${hp.length}を払った`); }
      how = `コスト${f.cost}・軽減${red}・支払い${cost}` + (ks.length ? `・継召${ks.length}枚` : "") + (hp.length ? `・手札${hp.length}枚` : "");
    }
    pl.hand = pl.hand.filter(x => x.uid !== c.uid);
    pl.revealed = pl.revealed.filter(u => u !== c.uid);
    if (want === "magic") { st.resolving = {player: p, card: c}; log(st, p, `マジック ${f.name} を使用（${how}）`); fx(st, "magic", p, [c], magicText(st, f)); return null; }
    const nc = newFieldCard(c, p);
    if ((a.keishou || []).length) nc.via = "keisho";  // 「継召して召喚していたなら」用
    pl.field.push(nc);
    placeCores(st, p, nc, a.cores, a.soul_to);
    nc.manualCore = nc.summonTurn = st.turn;
    if (want === "spirit") (st.summonLog = (st.summonLog || []).filter(x => x.turn === st.turn)).push({turn: st.turn, p, no: c.no, side: nc.side});  // 初年度「効果以外でこのスピリットにコアを置いたターン」（召喚も当たる）
    if (totalCores(st, p, nc) < lv1Cost(nc)) err(`${f.name} には Lv1 コスト（${lv1Cost(nc)}）以上のコアを置く [11-1-1-6]`);
    log(st, p, `${f.name} を${want === "spirit" ? "召喚" : "配置"}（${how}・コア${totalCores(st, p, nc)}個 Lv${level(st, p, nc)}）`);
    return nc;
  });
  const back = kind0 === "flash" ? {then: "flash_used", player: p} : {then: "prompt", kind: kind0, player: p};
  if (want === "magic") {
    if (!st.magicUsed || st.magicUsed.turn !== st.turn) st.magicUsed = {turn: st.turn}; (st.magicUsed[p] = st.magicUsed[p] || []).push(c.no);
    const mab = f.abilities.find(x => x.kind === "magic" && x.timing.includes(kind0 === "flash" ? "flash" : "main")) || f.abilities.find(x => x.kind === "magic");
    const ng = magicNegator(st, p, f), neg = ng && ng.fc;
    if (ng && ng.s.pay === "tapSelf") { const t = ng.payFc || neg; t.state = "tapped"; log(st, other(p), `${cnameFc(t)}：疲労して、マジック ${f.name} の効果を無効にした（【氷壁】${ng.payFc ? "・" + cnameFc(neg) : ""}）`); }
    else if (ng && ng.s.pay === "selfBottom") { log(st, other(p), `${cnameFc(neg)}：マジック ${f.name} の効果を無効にし、デッキの下に戻した`); leaveField(st, other(p), neg.uid, "deck_bottom"); }
    else if (neg) { const used = st.used = st.used || {}; used[`neg:${neg.uid}`] = st.turn; const k = Math.min(2, neg.cores); neg.cores -= k;
      log(st, other(p), `${cnameFc(neg)}：マジック ${f.name} の効果を無効にした（ネクサスのコア${k}個をボイドへ）`); ruleProcess(st); }
    else if (mab && mab.steps) { queueAbility(st, p, c, mab, ""); if (kind0 === "flash") for (const w of st.pend || []) if (w.auto) w.auto.flash = true; flushPend(st); }
    else openWindow(st, p, `マジック ${f.name} の効果を処理（終わったら完了）`, {force: true});
    st.magicLog = (st.magicLog || []).filter(x => x.turn === st.turn).concat([{p, uid: c.uid, no: c.no, side: c.side || "A", flash: kind0 === "flash", turn: st.turn, step: st.step}]).slice(-3);  // 使われたマジックの記録（2期 マジックミラー）
    fireEvent(st, "magic", {owner: p, face: f, by: p, flash: kind0 === "flash"});  // 「使用した時」はマジックの効果の後
    flushPend(st);
    openWindow(st, other(p), "相手のマジック使用に対する効果", {keys: ["相手がマジック", "相手のマジック"], burst: true});
    setAfter(st, {then: "magic_done", next: back});
  } else {
    const verb = want === "spirit" ? "召喚" : "配置";
    if (fs && fs.then) (st.pend = st.pend || []).push({player: p, reason: `${f.name}：${fs.text || "召喚のあとの手順"}`, auto: {src: fc.uid, no: fc.no, side: fc.side || "A", inline: {steps: fs.then, text: fs.text || ""}, pc: 0, ctx: {sel: [], did: true, open: []}}});  // 部品 flashSummon then：その召喚のあとに続けて行う手順（2期 ブラックカラカロッサム）
    fire(st, want === "spirit" ? "summon" : "place", p, fc);
    if (want === "spirit") fireEvent(st, "summoned", {owner: p, card: fc, by: p}); else fireEvent(st, "placed", {owner: p, card: fc, by: p});
    flushPend(st);
    openWindow(st, p, `${f.name} の${verb}に対する効果`, {keys: [verb + "した", verb + "された"]});
    openWindow(st, other(p), `相手の${verb}に対する効果`, {keys: ["相手のスピリットが" + verb + "され", "相手が" + verb + "した", "相手のスピリットを" + verb], burst: true});
    setAfter(st, back);
  }
  if (!nextWindow(st)) windowsDone(st);
}
// 「[フラッシュ]『〜』手札のこのカードは、…召喚できる」：今使えるならその手順を返す
function flashSummonAb(st, p, c) {
  if ((st.handGrant || []).some(g => g.turn === st.turn && g.uid === c.uid && g.k === "flashSummon") && st.step === "attack") return {op: "flashSummon", reserveOnly: true};  // 部品 handGrant（1期 ビートプリースト）
  for (const c2 of st.players[p].field) for (const [s] of staticActive(st, p, c2))  // 1期 緑芽吹く原野：手札の怪虫に【神速】
    if (s.op === "flag" && s.k === "handShinsoku" && cardOk(st, p, null, face(c.no), s.f || {})) return {op: "flashSummon", reserveOnly: true};
  for (const ab of face(c.no).abilities) for (const s of ab.kind === "static" ? ab.steps : []) {
    if (s.op !== "flashSummon" || !periodOk(st, p, c, s.period) || (s.c && !condOk(st, p, s.c, null))) continue;
    if (s.once && ((st.used || {})[`${p}:${face(c.no).name}#fs`] === st.turn)) continue;
    return s;
  }
  return null;
}
function finishMagic(st) {
  const r = st.resolving;
  if (r) { st.resolving = null; st.players[r.player][r.toHand ? "hand" : "trash"].push(r.card);  // 4-4-1
    if (st.battle) { const m = st.battle.magics = st.battle.magics || {}; (m[r.player] = m[r.player] || []).push(r.card.uid); } }
}
function actCore(st, p, a) {  // 7-6-1-2-2
  if (st.prompt.kind !== "main") err("コアの移動はメインステップだけ");
  const pl = st.players[p], ok = ["reserve"].concat(pl.field.map(x => x.uid));
  if (!ok.includes(a.src) || !ok.includes(a.dst) || a.src === a.dst) err("コアの移動は自分のフィールドとリザーブの間だけ");
  const n = +(a.n ?? 1), soul = !!a.soul, bk = a.back, bn = bk ? +(bk.n ?? 0) : 0, bs = !!(bk && bk.soul);
  withRollback(st, () => swapCores(st, p, a.src, p, a.dst, n, soul, bn, bs));
  manualCoreMoved(st, p, a.dst, n > 0 || soul, bn > 0 || bs); manualCoreMoved(st, p, a.src, bn > 0 || bs, n > 0 || soul);
  log(st, p, `コア移動：${locJa(st, p, a.src)} → ${locJa(st, p, a.dst)} ${n}個` + (soul ? "（ソウルコア含む）" : "") +
    (bn || bs ? `、同時に ${locJa(st, p, a.dst)} → ${locJa(st, p, a.src)} ${bn}個` + (bs ? "（ソウルコア含む）" : "") : ""));
}
// 初年度：効果以外（メインステップのコア移動）でコアを置いた・取り除いたとき
// ルビーの太陽 Lv2（置く・取り除くと疲労）、夢魔の寝所・魔影街 Lv2（増やしたら疲労）、メラット（置いたターンはアタックできない）
function manualCoreMoved(st, p, loc, added, removed) {
  const fc = st.players[p].field.find(x => x.uid === loc); if (!fc || (!added && !removed)) return;
  if (added) fc.manualCore = st.turn;
  if (fc.state === "up" && ((added || removed) && hasState(st, p, fc, "tapOnManualCore") || added && hasState(st, p, fc, "tapOnManualAdd"))) {
    fc.state = "tapped"; log(st, p, `${cnameFc(fc)} は効果以外でコアを${added ? "置いた" : "取り除いた"}ので疲労した`);
    fireEvent(st, "tapped", {owner: p, card: fc, by: p});
  }
}
// 2か所のコアを同時に動かす（入れ替え）。両方取ってから両方置くので、途中でコア0個にならない
function swapCores(st, sp, src, dp, dst, n, soul, bn = 0, bs = false) {
  if (n > 0 || soul) takeCores(st, sp, src, n, soul);
  if (bn > 0 || bs) takeCores(st, dp, dst, bn, bs);
  if (n > 0 || soul) putCores(st, dp, dst, n, soul);
  if (bn > 0 || bs) putCores(st, sp, src, bn, bs);
}
const hasBurst = f => f.effect.includes("［バースト") || f.effect.includes("【バースト】");
const MIRAGE_RE = /［ミラージュ：コスト(\d+)([赤紫緑白黄青◇]*)/;
function mirageCost(st, p, no) {
  const m = face(no).effect.match(MIRAGE_RE);
  if (!m) err("ミラージュを持たないカード");
  const base = +m[1], reds = [...m[2]];
  const red = maxMatch(fieldSymbols(st, p).map(x => x[0]), reds);
  return [Math.max(0, base - red), red, base];
}
function setOnce(st, p, what) {
  if (st.prompt.kind !== "main" || st.active !== p) err("セットは自分のメインステップだけ");
  const done = st.players[p].set_turn = st.players[p].set_turn || {};
  if (done[what] === st.turn) err(`${what === "burst" ? "バースト" : "ミラージュ"}のセットはターンに1回`);
  done[what] = st.turn;
}
function actBurstSet(st, p, a) {
  const c = fromHand(st, p, a.card), pl = st.players[p];
  if (pl.burst) err("バーストはもうセットされている");
  if (!hasBurst(face(c.no))) err("バーストを持たないカード");
  setOnce(st, p, "burst");
  pl.hand = pl.hand.filter(x => x.uid !== c.uid);
  pl.burst = c;
  log(st, p, "バーストをセット");
}
function actMirageSet(st, p, a) {
  const c = fromHand(st, p, a.card), f = face(c.no);
  withRollback(st, () => {
    const [cost, red, base] = mirageCost(st, p, c.no);
    setOnce(st, p, "mirage");
    resolvePayment(st, p, a, cost);
    const pl = st.players[p];
    pl.hand = pl.hand.filter(x => x.uid !== c.uid);
    pl.revealed = pl.revealed.filter(u => u !== c.uid);
    const old = pl.mirage;
    if (old) pl.hand.push(old);
    pl.mirage = c;
    log(st, p, `ミラージュ ${f.name} をセット（コスト${base}・軽減${red}・支払い${cost}）` + (old ? `。${face(old.no).name} を手札に戻した` : ""));
  });
}
function actEffect(st, p, a) {  // 自分の手番で、カードの効果を手動で処理する
  const k = st.prompt.kind, what = a.what || "効果";
  log(st, p, `効果を使う：${what}`);
  st.windows.unshift({player: p, reason: `${what}（手動で処理して完了）`});
  setAfter(st, k === "flash" ? {then: "flash_used", player: p} : {then: "prompt", kind: k, player: p});
  nextWindow(st);
}
// 「アタックできるとき、必ずアタックする」：アタックできる状態のまま残っていれば、アタックステップを終了できない（2026-12-08 ユーザー指示。場を離れれば効力なし）
function mustAttackers(st, p) { return st.players[p].field.filter(fc => hasState(st, p, fc, "mustAttack") && canAttack(st, p, fc)); }
function actEndStep(st, p) {
  const s = st.step;
  if (s === "attack" && st.active === p) { const ms = mustAttackers(st, p); if (ms.length) err(`${ms.map(cnameFc).join("・")} は効果でアタックしなければならない（アタックできる間はアタックステップを終了できない）`); }
  log(st, p, `${STEP_JA[s]}を終了`);
  runSteps(st, {main: "attack", attack: "main2", main2: "end"}[s]);
}

// ---------------------------------------------------------------- バトル（8）
const fights = fc => canFight(face(fc.no, fc.side)) || hasFx(fc, "asSpirit");
const isSpK = k => k === "spirit" || k === "token";  // トークンスピリットもスピリット（2026-12-08）
const canFight = f => ["spirit", "token"].includes(f.kind) && !f.category.includes("ネクサス");
function actAttack(st, p, a) {
  const fc = fieldCard(st, p, a.card), f = face(fc.no, fc.side);
  if (!fights(fc)) err("アタックできるのはスピリットだけ [3-2-3]");
  if (fc.state !== "up") err("回復状態のスピリットでアタックする [8-1-1-1]");
  if (noAttackNow(st, p, fc)) err("このスピリットは効果でアタックできない");
  if (atkLimited(st, p, fc)) err("効果で、このターンはもうアタックできない（合計回数の制限）");
  if (groupFlags(st, p, fc, "atkLimit").length) { if (!st.atkLim || st.atkLim.turn !== st.turn) st.atkLim = {turn: st.turn}; st.atkLim[p] = (st.atkLim[p] || 0) + 1; }
  const tax = stateVal(st, p, fc, "atkTax");
  if (tax) { if (st.players[p].cores.reserve < tax) err(`アタックするには${tax}コスト要る（相手の効果）`); st.players[p].cores.reserve -= tax; st.players[p].cores.trash += tax; log(st, p, `相手の効果で、アタックするのに${tax}コスト支払った`); }
  fc.state = "tapped";
  st.battleSeq = (st.battleSeq || 0) + 1;
  st.battle = {player: p, attacker: fc.uid, blocker: null, gone: []};
  log(st, p, `${f.name}（BP${bp(st, p, fc)}）でアタック`);
  // 【激突】は常時の効果なので、アタックした瞬間に発揮したことを見せる（相手にブロックしなければいけないと伝える。2026-12-07 ユーザー指示）
  if (mustBlock(st)) {
    const ab = (abilitiesOf(fc) || []).find(x => abKw(x) === "激突" || /【激突】/.test(x.line || x.text || ""));
    log(st, p, `${f.name}：【激突】相手は可能ならブロックする`);
    fx(st, "effect", p, [fc], {text: ((ab && ab.text) || "相手のスピリットすべては、可能ならブロックする。").replace(/\n/g, " ").slice(0, 90), kw: "激突"});
  }
  { const k = ruleFlags(st, p, "blitz").length; if (k && (hasKwText(face(fc.no, fc.side).effect, "粉砕") || kwGranted(st, p, fc, "粉砕"))) { st.players[p].cores.trash += k; log(st, p, `ブリッツ：ボイドからコア${k}個をトラッシュへ`); } }  // 1期
  fire(st, "attack", p, fc); blockAtAttack(st, p, fc); fireEvent(st, "attack", {owner: p, card: fc, by: p}); fireEvent(st, "tapped", {owner: p, card: fc, by: p, effect: false}); flushPend(st);
  openWindow(st, p, `${f.name} のアタックに対する効果`, {keys: ["アタックした"]});
  openWindow(st, other(p), "相手のアタックに対する効果", {keys: ["相手のスピリットがアタックした", "アタックされた"], burst: true});
  setAfter(st, {then: "battle", stage: "flash1"});
  if (!nextWindow(st)) windowsDone(st);
}
const battleAlive = st => st.battle && !st.battle.ended && !(st.battle.gone || []).includes(st.battle.attacker);
function battleNext(st, stage) {
  const b = st.battle, p = b.player, q = other(p);
  if (stage !== "end" && !battleAlive(st)) { log(st, null, "アタックしているスピリットがいなくなった：バトル終了"); stage = "end"; }
  if (stage === "flash1" && b.designated) {  // 指定アタック：ブロック前のフラッシュを挟まず、指定したスピリットとバトル（2026-12-08 ユーザー指示）
    const t = st.players[q].field.find(x => x.uid === b.designated);
    if (t && fights(t)) { b.blocker = t.uid; log(st, p, `指定アタック：${cnameFc(t)} とバトル`); return battleNext(st, "flash2"); }
    log(st, p, "指定したスピリットがいないので、ふつうのアタックとして続ける");
  }
  if (stage === "flash1") { st.flash = {passes: 0, next: "block"}; prompt(st, q, "flash"); }  // 8-1-2
  else if (stage === "block") {  // 8-1-3
    st.flash = null;
    const atk = st.players[p].field.find(x => x.uid === b.attacker);
    const rw = ruleFlags(st, q, "blockUnblockable").length > 0;  // 1期 レッドウォール
    if (!rw && hasState(st, p, atk, "unblockable")) { log(st, q, "効果でブロックされない"); return battleNext(st, "resolve"); }
    if (!rw && atk && hasFx(atk, "unblockOnce") && atk.unblockT !== st.turn) { atk.unblockT = st.turn; log(st, q, "効果でブロックされない（ターンに1回）"); return battleNext(st, "resolve"); }  // 1期 強者統べる大地
    const can = blockers(st);
    if (!can.length) { log(st, q, "ブロックできるスピリットがいない"); return battleNext(st, "resolve"); }
    prompt(st, q, "block");
  } else if (stage === "flash2") { st.flash = {passes: 0, next: "resolve"}; prompt(st, q, "flash"); }  // 8-1-4
  else if (stage === "resolve") { st.flash = null; resolveBattle(st); }  // 8-1-5
  else if (stage === "end") {  // 8-1-7
    st.flash = null;
    if (!st.battle_end_windows) {
      st.battle_end_windows = true;
      for (const [who, u] of [[p, b.attacker], [q, b.blocker]]) { const fc = u && st.players[who].field.find(x => x.uid === u); if (fc) fireEvent(st, "battle_end", {owner: who, card: fc, by: who}); }
      fireDelayed(st, "battle_end", null);
      flushPend(st);
      const a1 = openWindow(st, p, "バトル終了時の効果", {keys: ["バトル終了"]});
      const a2 = openWindow(st, q, "バトル終了時の効果", {keys: ["バトル終了"]});
      if (a1 || a2 || st.windows.length) { setAfter(st, {then: "battle", stage: "end"}); if (!nextWindow(st)) windowsDone(st); return; }
    }
    delete st.battle_end_windows;
    for (const who of b.kouboh || []) {  // 【光芒】：このバトルで使ったマジックカードを手札へ
      const pl = st.players[who], back = pl.trash.filter(c => ((b.magics || {})[who] || []).includes(c.uid));
      if (back.length) { pl.trash = pl.trash.filter(c => !back.includes(c)); pl.hand.push(...back); log(st, who, `【光芒】このバトルで使ったマジック ${back.map(c => face(c.no).name).join("・")} を手札に戻した`); }
    }
    for (const pl of Object.values(st.players)) for (const x of pl.field) x.bp_battle = 0;
    clearFx(st, "battle"); st.delayed = (st.delayed || []).filter(d => d.dur !== "battle");
    st.battle = null;
    if (!st.winner) prompt(st, p, "attack");
  }
}
// 部品 blockTapped：疲労状態でもブロックできる（効果でつけた fx・自分の常時・「〜すべては」の常時。常時は af：アタックしている相手の条件）
function tappedBlockOk(st, q, x) {
  if (hasFx(x, "blockTapped")) return true;
  const b = st.battle, atk = b && st.players[b.player].field.find(y => y.uid === b.attacker);
  const fl = staticActive(st, q, x).filter(([s]) => s.op === "flag" && s.k === "blockTapped" && s.tgt !== "all").map(([s]) => s).concat(groupFlags(st, q, x, "blockTapped"));
  return fl.some(s => !s.af || (!!atk && cardOk(st, b.player, atk, face(atk.no, atk.side), s.af, true)));
}
function actBlock(st, p, a) {
  const b = st.battle, fc = fieldCard(st, p, a.card), f = face(fc.no, fc.side);
  if (fc.state !== "up" && !tappedBlockOk(st, p, fc)) err("回復状態のスピリットでブロックする [8-1-3-1]");
  if (hasState(st, p, fc, "noBlock") && !hasFx(fc, "ignoreNoBlock")) err("このスピリットは効果でブロックできない");
  if (!fights(fc)) err("ブロックできるのはスピリットだけ");
  { const at = st.players[b.player].field.find(x => x.uid === b.attacker); if (at && blockBanned(st, b.player, at, p, fc)) err("アタックしているスピリットの効果で、このスピリットではブロックできない");
    { const fb = forcedBlockers(st); if (fb.length && !fb.includes(fc)) err("相手の効果で、決められた条件のスピリットでブロックしなければならない"); }
    const bc = blockCost(st, b.player, at, p, fc), pl = st.players[p];
    if (bc.pay || bc.tap) {
      if (!blockPayable(st, b.player, at, p, fc)) err(`ブロックするには${bc.pay ? bc.pay + "コスト" : ""}${bc.tap ? "ほかのスピリット" + bc.tap + "体の疲労" : ""}が要る（相手の効果）`);
      if (bc.pay) { pl.cores.reserve -= bc.pay; pl.cores.trash += bc.pay; log(st, p, `相手の効果で、ブロックするのに${bc.pay}コスト支払った`); }
      if (bc.tap) {
        const want = (a.tap || []).map(u => pl.field.find(y => y.uid === u)).filter(y => y && y.uid !== fc.uid && y.state === "up");
        const rest = pl.field.filter(y => y.uid !== fc.uid && y.state === "up" && fights(y) && !want.includes(y)).sort((x, y) => bp(st, p, x) - bp(st, p, y));
        for (const y of want.concat(rest).slice(0, bc.tap)) { y.state = "tapped"; log(st, p, `相手の効果で、ブロックするのに ${cnameFc(y)} を疲労させた`); }
      }
    } }
  if (!st.blk || st.blk.turn !== st.turn) st.blk = {turn: st.turn}; st.blk[p] = (st.blk[p] || 0) + 1;
  { const at = st.players[b.player].field.find(x => x.uid === b.attacker), keep = at && (staticActive(st, p, fc).some(([s]) => s.op === "flag" && s.k === "noTapBlock" && s.tgt !== "all" && cardOk(st, b.player, at, face(at.no, at.side), s.f || {}, true)) ||  // 初年度 巨神機トール
      groupFlags(st, p, fc, "noTapBlock").some(s => (!s.af || cardOk(st, b.player, at, face(at.no, at.side), s.af, true)) && (!s.sameCost || face(at.no, at.side).cost === face(fc.no, fc.side).cost)));  // 部品：「〜を持つ自分のスピリットすべては、（同じコストの／af の）相手をブロックしても疲労しない」（2期 BS07-065）
    if (keep) log(st, p, `${cnameFc(fc)} は効果でブロックしても疲労しない`); else fc.state = "tapped"; }
  b.blocker = fc.uid;
  log(st, p, `${f.name}（BP${bp(st, p, fc)}）でブロック`);
  fire(st, "block", p, fc);
  { const kws = ruleFlags(st, p, "kwOnBlock").map(s => s.v), lv = level(st, p, fc);  // 初年度「【粉砕】／【光芒】の効果は『ブロック時』にも発揮される」
    if (kws.length) for (const ab of abilitiesOf(fc, st, p)) if (ab.kind === "trigger" && ab.trig.includes("attack") && !ab.trig.includes("block") && lvOk(ab, lv) && kws.some(k => ab.line.includes("【" + k + "】"))) queueAbility(st, p, fc, ab, "ブロック時"); }
  fireEvent(st, "block_ev", {owner: p, card: fc, by: p}); fireEvent(st, "tapped", {owner: p, card: fc, by: p, effect: false});
  const atk = st.players[b.player].field.find(x => x.uid === b.attacker);
  if (atk) fireEvent(st, "blocked", {owner: b.player, card: atk, by: p, blocker: fc});
  flushPend(st);
  openWindow(st, p, `${f.name} のブロックに対する効果`, {keys: ["ブロックした"]});
  openWindow(st, b.player, "ブロックされたときの効果", {keys: ["ブロックされた"]});
  setAfter(st, {then: "battle", stage: "flash2"});
  if (!nextWindow(st)) windowsDone(st);
}
function actNoBlock(st, p) {  // 8-1-3-1
  if (mustBlock(st) && forcedBlockers(st).length) err("【激突】：可能ならブロックしなければならない");
  log(st, p, "ブロックしない"); battleNext(st, "resolve");
}
function atkLimited(st, p, fc) {
  const lim = groupFlags(st, p, fc, "atkLimit"); if (!lim.length) return false;
  const used = st.atkLim && st.atkLim.turn === st.turn ? st.atkLim[p] || 0 : 0;
  return used >= Math.min(...lim.map(s => s.v));
}
// 「ブロック時効果すべてはアタック時にも発揮する」（常時）／「『アタック時』このスピリットのブロック時効果1つを発揮する」（与えられた効果）
function blockAtAttack(st, p, fc) {
  const all = staticActive(st, p, fc).some(([s]) => s.op === "flag" && s.k === "blockAtAttack") || groupFlags(st, p, fc, "blockAtAttack").length > 0;
  if (!all && !hasFx(fc, "blockAtAttack")) return;
  const lv = level(st, p, fc), abs = abilitiesOf(fc, st, p).filter(a => a.kind === "trigger" && a.trig.includes("block") && !a.trig.includes("attack") && lvOk(a, lv));
  for (const ab of all ? abs : abs.slice(0, 1)) queueAbility(st, p, fc, ab, "アタック時（ブロック時効果）");
}
// 初年度 獣使いドヴェルグ「〜自分のスピリットの持つ『アタックできない』効果は発揮されない」：自身の常時効果のアタックできないだけを外す
function noAttackNow(st, p, fc) {
  if (!groupFlags(st, p, fc, "ignoreOwnNoAtk").length) return hasState(st, p, fc, "noAttack");
  return hasFx(fc, "noAttack") || groupFlags(st, p, fc, "noAttack").length > 0;
}
function canAttack(st, p, fc) { return fc.state === "up" && !atkLimited(st, p, fc) && fights(fc) && !noAttackNow(st, p, fc) && !(fc.manualCore === st.turn && hasState(st, p, fc, "noAtkAfterManual")) && st.players[p].cores.reserve >= stateVal(st, p, fc, "atkTax"); }
function blockers(st) {
  const b = st.battle; if (!b) return [];
  const q = other(b.player);
  const atk = st.players[b.player].field.find(x => x.uid === b.attacker);
  return st.players[q].field.filter(x => (x.state === "up" || tappedBlockOk(st, q, x)) && !(hasState(st, q, x, "noBlock") && !hasFx(x, "ignoreNoBlock")) && fights(x) && !(atk && blockBanned(st, b.player, atk, q, x)) && blockPayable(st, b.player, atk, q, x));
}
// 部品 forceBlock の bf：「可能ならば BP3000 以下のスピリットで必ずブロックする」。強制されるブロッカーの候補
function forcedBlockers(st) {
  const b = st.battle; if (!b) return [];
  const att = st.players[b.player].field.find(x => x.uid === b.attacker), q = other(b.player);
  if (!att) return [];
  const fs = [];
  if (hasFx(att, "forceBlock")) fs.push(...fxOf(att, "forceBlock").map(x => x.v && x.v.bf || null));
  if (staticActive(st, b.player, att).some(([s]) => s.op === "flag" && s.k === "forceBlock" && s.tgt !== "all")) fs.push(null);
  for (const s of groupFlags(st, b.player, att, "forceBlock")) if (!s.first || (!!st.atk && st.atk.turn === st.turn && st.atk[b.player] === 1)) fs.push(s.bf || null);
  if (!fs.length) return [];
  return blockers(st).filter(x => fs.some(g => !g || cardOk(st, q, x, face(x.no, x.side), g)));
}
function mustBlock(st) {
  const b = st.battle; if (!b) return false;
  const att = st.players[b.player].field.find(x => x.uid === b.attacker);
  if (!att) return false;
  if (hasFx(att, "forceBlock") || staticActive(st, b.player, att).some(([s]) => s.op === "flag" && s.k === "forceBlock" && s.tgt !== "all")) return true;
  return groupFlags(st, b.player, att, "forceBlock").some(s => !s.first || (!!st.atk && st.atk.turn === st.turn && st.atk[b.player] === 1)) && (forcedBlockers(st).length > 0 || !groupFlags(st, b.player, att, "forceBlock").some(s => s.bf));  // 初年度「最初のアタックに対して」
}
function actPass(st, p) {
  const fl = st.flash;
  fl.passes += 1;
  log(st, p, "フラッシュ：パス");
  if (fl.passes >= 2) battleNext(st, fl.next); else prompt(st, other(p), "flash");
}
function flashAfterUse(st, p) {
  const fl = st.flash;
  if (!fl || !st.battle) return;
  if (!battleAlive(st)) return battleNext(st, "end");
  fl.passes = 0;
  prompt(st, other(p), "flash");
}
// 部品 passThrough（アタックしているスピリットの fx／常時）：v.blkLvMax＝ブロックしたスピリットが Lv N 以下／v.lvGeBlocker＝このスピリットの Lv がブロックしたスピリット以上なら、BPを比べずにブロックされなかったものとして扱う（2期 妖精の姫巫女ハマ・ドリュアス・ウィングブーツ）
function passThrough(st, p, att, q, blk) {
  const vs = fxOf(att, "passThrough").map(x => x.v).concat(groupFlags(st, p, att, "passThrough").map(s => s.v), staticActive(st, p, att).filter(([s]) => s.op === "flag" && s.k === "passThrough" && s.tgt === "self").map(([s]) => s.v));
  return vs.some(v => v && ((v.blkLvMax != null && level(st, q, blk) <= v.blkLvMax) || (v.lvGeBlocker && level(st, p, att) >= level(st, q, blk))));
}
// 部品 lifeMillGuard（常時の flag。v.af＝アタックしているスピリットの条件・v.f＝破棄したカードの条件・v.kind）：相手のアタックでライフが減るとき、自分のデッキの上から1枚破棄し、合えばライフは減らない。
// 持ち主の常時 millToHand（v.kind）があれば、その種類のカードを手札に（2期 六花の司書長サーガ・天の城門）
function lifeMillGuard(st, q, p, att, n) {
  for (const c of st.players[q].field) for (const [s] of staticActive(st, q, c)) {
    if (s.op !== "flag" || s.k !== "lifeMillGuard" || !n) continue;
    const v = s.v || {}; if (v.af && !cardOk(st, p, att, face(att.no, att.side), v.af, true)) continue;
    const pl = st.players[q], top = pl.deck.shift(); if (!top) continue;
    pl.trash.push(top); const fa = face(top.no); log(st, q, `${cnameFc(c)}：ライフが減るとき、デッキの上から1枚を破棄：${fa.name}`); fx(st, "mill", q, [top]);
    if ((!v.kind || fa.kind === v.kind) && cardOk(st, q, null, fa, v.f || {}, true)) { log(st, q, "効果で、ライフは減らない"); n = 0; }
    const th = staticActive(st, q, c).find(([x]) => x.op === "flag" && x.k === "millToHand");
    if (th && fa.kind === (th[0].v || {}).kind && cardOk(st, q, null, fa, (th[0].v || {}).f || {}, true)) { pl.trash = pl.trash.filter(x => x !== top); pl.hand.push(top); log(st, q, `${fa.name} を手札に加えた`); }
  }
  return n;
}
function resolveBattle(st) {
  const b = st.battle, p = b.player, q = other(p);
  const att = st.players[p].field.find(x => x.uid === b.attacker);
  const blk = st.players[q].field.find(x => x.uid === b.blocker);
  const pass = !!(att && blk && passThrough(st, p, att, q, blk));
  if (pass) log(st, null, `${cnameFc(att)}：効果で、BPを比べずにブロックされなかったものとして扱う`);
  if (b.blocker && !pass) {
    if (!att || !blk) { log(st, null, "BP比べ：どちらかがいないので何もしない"); return battleNext(st, "end"); }  // 8-1-5-2-1
    const lvc = b.lvCompare, cc = b.coreCompare, ba = cc ? totalCores(st, p, att) : lvc ? level(st, p, att) : bp(st, p, att), bb = cc ? totalCores(st, q, blk) : lvc ? level(st, q, blk) : bp(st, q, blk);  // 部品 battleRule coreCompare：コアの数を比べる（2期 BS06-110）  // 1期 エンジェルボイス：Lv を比べる
    log(st, null, `BP比べ：${cnameFc(att)} ${ba} 対 ${cnameFc(blk)} ${bb}`);
    const losers = [];
    if (ba <= bb) losers.push([p, att]);
    if (bb <= ba) losers.push([q, blk]);
    // 初年度：「BP比べで破壊された時、疲労状態で自分のフィールドに戻る／手札に戻る」（相手の Lv の条件つきもある）
    const armorCols = (who, fc) => staticActive(st, who, fc).filter(([s]) => s.op === "flag" && s.k === "armor" && s.tgt === "self").map(([s]) => String(s.v || "")).join("");
    const bpFlag = (who, fc, k) => { const foe = fc === att ? blk : att; return hasFx(fc, k) || groupFlags(st, who, fc, k).some(s => (!s.byLv || level(st, other(who), foe) === s.byLv) && (!s.byBpMax || (fc === att ? bb : ba) <= s.byBpMax) && (!s.byArmor || [...armorCols(who, fc)].some(c => attrOf(st, other(who), foe, face(foe.no, foe.side)).includes(c)))); };  // 1期 鏡の回廊：【装甲】の色の相手と
    if (losers.length === 1) { const [lw, lc] = losers[0], wc = lc === att ? blk : att;  // 初年度「BP比べで破壊した／された相手のスピリット」の Lv・BP・コア・色
      st.lastBpKill = {lose: {uid: lc.uid, no: lc.no, side: lc.side, cost: face(lc.no, lc.side).cost, lv: level(st, lw, lc), bp: bp(st, lw, lc), cores: totalCores(st, lw, lc)}, win: wc && {uid: wc.uid, attr: attrOf(st, other(lw), wc, face(wc.no, wc.side))}}; }
    for (const [who, fc] of losers) {
      if (hasState(st, who, fc, "noBpDestroy")) { log(st, who, `${cnameFc(fc)} は効果で BP比べでは破壊されない`); continue; }
      if (bpFlag(who, fc, "bpDieBack")) { const up = !hasFx(fc, "bpDieBack") && groupFlags(st, who, fc, "bpDieBack").some(s => s.up); fc.state = up ? "up" : "tapped"; log(st, who, `${cnameFc(fc)} は BP比べで破壊されたが、効果で${up ? "回復" : "疲労"}状態でフィールドに戻った`); continue; }  // 部品 up：回復状態で戻る・byBpMax：相手のBPがN以下（2期 BS08-063）
      if (bpFlag(who, fc, "bpDieToHand")) { (st.bpHandUids = st.bpHandUids || []).push(fc.uid);
        const pays = groupFlags(st, who, fc, "bpDieToHand").map(s => s.pay || 0);  // 初年度 果て無き地平線「1コスト支払う▶手札に戻る」
        if (!hasFx(fc, "bpDieToHand") && pays.length && !pays.includes(0)) (st.bpHandPay = st.bpHandPay || {})[fc.uid] = Math.min(...pays); }
      destroyCard(st, other(who), fc.uid, "BP比べで");
    }  // 8-1-6
    st.bpHandUids = [];
    if (losers.length === 1 && !hasState(st, losers[0][0], losers[0][1], "noBpDestroy")) { const [who] = losers[0], win = who === p ? blk : att; fireEvent(st, "bp_win", {owner: other(who), card: win, by: other(who)}); bpWinHooks(st, other(who), win, losers[0][1]); }
    flushPend(st);
    for (const [who] of losers) openWindow(st, other(who), "BP比べで破壊したときの効果", {keys: ["破壊した", "BP比べ"]});
  } else {
    let n = symsOf(att, st).length;
    if (n > 0) n += stateVal(st, p, att, "lifePlus");
    for (const g of st.lifeGuard || []) {
      if (g.p !== q || g.turn !== st.turn || (g.bn != null && g.bn !== battleNo(st))) continue;
      if (g.uids ? g.uids.includes(att.uid) : cardOk(st, p, att, face(att.no, att.side), g.f || {})) { const mx = g.max || 0; if (n > mx) log(st, q, `効果でライフは${mx ? mx + "しか" : ""}減らない`); n = Math.min(n, mx); }  // max 無し＝0（2026-12-08 ミストカーテンで NaN になりライフ0でも続いた）
    }
    for (const g of ruleFlags(st, q, "lifeGuardF")) if (n && cardOk(st, p, att, face(att.no, att.side), g.f || {})) { log(st, q, "効果で、このスピリットのアタックではライフは減らない"); n = 0; }
    if (n) n = lifeMillGuard(st, q, p, att, n);  // 部品 lifeMillGuard（2期 六花の司書長サーガ・天の城門）  // 部品 lifeGuardF：f に合うスピリットのアタックではライフが減らない（2期 カイオーなど）
    if (!st.battle?.blocker) for (const c of st.players[q].field) if (staticActive(st, q, c).some(([s]) => s.op === "flag" && s.k === "lifeGuardBp") && bp(st, p, att) <= bp(st, q, c)) { if (n) log(st, q, `${cnameFc(c)} の効果で、ライフは減らない`); n = 0; }  // 初年度 硝子の女神フレイア
const pl = st.players[q], hit = hasFx(att, "noLife") ? 0 : Math.min(n, pl.cores.life);
    if (hasFx(att, "noLife")) log(st, q, "効果でライフは減らない");
    const toTrash = groupFlags(st, p, att, "lifeToTrash").length > 0, toVoid = hasState(st, p, att, "lifeToVoid");  // 初年度 スライミー：ボイドへ
    pl.cores.life -= hit; if (!toVoid) pl.cores[toTrash ? "trash" : "reserve"] += hit;  // 8-1-5-1
    if (toVoid && hit) log(st, q, "減ったライフのコアは効果でボイドへ"); else if (toTrash && hit) log(st, q, "減ったライフのコアは効果でトラッシュへ");
    log(st, q, `ライフ -${hit}（残り ${pl.cores.life + (pl.soul === "life" ? 1 : 0)}）`);
    ruleProcess(st);
    if (st.winner) return;
    if (hit) { fireEvent(st, "life_hit", {owner: p, card: att, by: p}); fireDelayed(st, "life_hit", att.uid); fireEvent(st, "life_lost", {owner: q, by: p}); flushPend(st); }
    openWindow(st, q, "ライフが減ったときの効果", {keys: ["ライフが減", "ライフ減少"], burst: true});
    openWindow(st, p, "ライフを減らしたときの効果", {keys: ["ライフを減らした"]});
  }
  setAfter(st, {then: "battle", stage: "end"});
  if (!nextWindow(st)) windowsDone(st);
}

// ---------------------------------------------------------------- 効果処理の手動操作（op）
function moveCard(st, uid, zone, toPlayer = null, cores = null, soulFrom = null) {
  const [p, z, c] = cardAt(st, uid);
  if (z === "field") { if (st.kei) delete st.kei[uid]; if (st.soulPaid) delete st.soulPaid[uid]; }
  if (z === "field") { if (zone === "field") err("もうフィールドにある"); return leaveField(st, p, uid, zone, toPlayer); }
  const pl = st.players[p];
  if (z === "burst" || z === "mirage") pl[z] = null;
  else if (z === "resolving") st.resolving = null;
  else pl[z] = pl[z].filter(x => x.uid !== uid);
  pl.revealed = pl.revealed.filter(u => u !== uid);
  const owner = toPlayer || p, dest = st.players[owner];
  const card = {uid: c.uid, no: c.no, side: c.side || "A"};
  if (zone === "field") { const fc = newFieldCard(card, owner); dest.field.push(fc); placeCores(st, owner, fc, cores, soulFrom); }
  else if (zone === "deck_top") dest.deck.unshift(card);
  else if (zone === "deck_bottom") dest.deck.push(card);
  else if (zone === "burst" || zone === "mirage") dest[zone] = card;
  else dest[zone].push(card);
}
function queueWindow(st, p, reason, keys, uids = [], burst = false, force = false) {
  if (force || hasKey(st, p, keys, uids, burst)) st.windows.splice(1, 0, {player: p, reason});
}
function actOp(st, p, a) {
  const o = a.op, tgt = a.player || p;
  if (o === "draw") draw(st, tgt, +(a.n ?? 1));
  else if (o === "move") {
    const [, z, c] = cardAt(st, a.card);
    if (!ZONE_JA[a.to]) err("行き先が違う");
    const nm = face(c.no, c.side || "A").name;
    const hidden = (z === "deck" || z === "hand") && ["hand", "deck_top", "deck_bottom"].includes(a.to);
    moveCard(st, a.card, a.to, a.to_player, a.cores, a.soul_to);
    log(st, p, `（効果）${hidden ? "カード1枚" : nm}：${ZONE_JA[z] || z} → ${ZONE_JA[a.to]}`);
    if (z === "field" && a.to !== "field") {
      try { const [owner] = cardAt(st, a.card); queueWindow(st, owner, `${nm} がフィールドを離れた時の効果`, ["破壊時", "破壊された", "離れ"], [a.card]); } catch (e) {}
    }
  } else if (o === "destroy") {
    const [q, z, fc] = cardAt(st, a.card);
    if (z !== "field") err("破壊できるのはフィールドのカード");
    destroyCard(st, p, fc.uid, "（効果）");
    flushPend(st, true);
  } else if (o === "tap" || o === "untap" || o === "heavy") {
    const [, z, fc] = cardAt(st, a.card);
    if (z !== "field") err("フィールドのカードを選んで");
    fc.state = {tap: "tapped", untap: "up", heavy: "heavy"}[o];
    log(st, p, `（効果）${cnameFc(fc)} を${{tap: "疲労", untap: "回復", heavy: "重疲労"}[o]}`);
  } else if (o === "core") {
    const sp = a.player || p, dp = a.dst_player || sp, n = +(a.n ?? 1), soul = !!a.soul;
    const bk = a.back, bn = bk ? +(bk.n ?? 0) : 0, bs = !!(bk && bk.soul);
    withRollback(st, () => swapCores(st, sp, a.src, dp, a.dst, n, soul, bn, bs));
    log(st, p, `（効果）コア ${n}個${soul ? "（ソウル含む）" : ""}：${st.players[sp].name}の${locJa(st, sp, a.src)} → ${st.players[dp].name}の${locJa(st, dp, a.dst)}` +
      (bn || bs ? `、同時に ${bn}個${bs ? "（ソウル含む）" : ""}を戻す` : ""));
  } else if (o === "bp") {
    const [q, , fc] = cardAt(st, a.card);
    fc.bp_mod = (fc.bp_mod || 0) + (+a.delta);
    log(st, p, `（効果）${cnameFc(fc)} BP${+a.delta >= 0 ? "+" : ""}${+a.delta}（ターン終了まで）→ ${bp(st, q, fc)}`);
  } else if (o === "symbol") {
    const [, , fc] = cardAt(st, a.card);
    (fc.extra_symbols = fc.extra_symbols || []).push(a.sym || "赤");
    log(st, p, `（効果）${cnameFc(fc)} にシンボル${a.sym || "赤"}を追加（ターン終了まで）`);
  } else if (o === "peek") {
    const deck = st.players[tgt].deck, n = a.all ? deck.length : +(a.n ?? 1);
    st.players[p].peek = deck.slice(0, n).map(c => c.uid);
    log(st, p, `（効果）${st.players[tgt].name}のデッキを${a.all ? "全部" : `上から${n}枚`}見る`);
  } else if (o === "open") {
    const deck = st.players[tgt].deck, n = +(a.n ?? 1), top = deck.slice(0, n);
    st.players[tgt].revealed.push(...top.map(c => c.uid));
    st.players[p].peek = top.map(c => c.uid);
    log(st, p, `（効果）${st.players[tgt].name}のデッキの上から${n}枚をオープン：` + top.map(c => face(c.no).name).join("・")); fx(st, "open", tgt, top);
  } else if (o === "shuffle") { shuffle(st, st.players[tgt].deck); log(st, p, `（効果）${st.players[tgt].name}のデッキをシャッフル`); }
  else if (o === "reveal") {
    const [q, , c] = cardAt(st, a.card);
    st.players[q].revealed.push(c.uid);
    log(st, p, `（効果）${face(c.no, c.side || "A").name} を公開`);
  } else if (o === "flip") {
    const [, , fc] = cardAt(st, a.card);
    if (Object.keys(getCard(fc.no).faces).length < 2) err("両面カードではない");
    fc.side = (fc.side || "A") === "A" ? "B" : "A";
    log(st, p, `（効果）裏返す：${cnameFc(fc)}`);
  } else if (o === "burst_open") {
    const pl = st.players[p];
    if (!pl.burst) err("バーストがセットされていない");
    pl.burst.open = true;
    log(st, p, `バースト発動：${face(pl.burst.no).name}（効果を処理し、終わったらトラッシュへ）`);
  } else if (o === "note") log(st, p, `（効果）${a.text || ""}`);
  else if (o === "pass_to") { queueWindow(st, other(p), a.text || "相手の効果の処理", [], [], false, true); log(st, p, "相手に効果処理を渡す"); }
  else err(`知らない操作: ${o}`);
  ruleProcess(st);
}
function actDone(st, p) {
  st.players[p].peek = [];
  const w = st.windows[0];
  if (w && w.auto && w.auto.note) delete w.auto.note;  // 手動の文が済んだ：同じ効果の続きを自動で
  else st.windows.shift();
  if (st.winner) return;
  if (!nextWindow(st)) windowsDone(st);
}

// ---------------------------------------------------------------- 効果の自動処理
// 誘発（召喚時・破壊時など）は fire で st.pend に積み、flushPend で窓の列へ。窓の列の先頭が自動の効果なら nextWindow が runAuto で進める。
const TRIG_JA = {summon: "召喚時", place: "配置時", attack: "アタック時", block: "ブロック時", destroyed: "破壊時", destroyed_by_op: "相手による破壊時",
  start_attack_self: "自分のアタックステップ開始時", start_attack_op: "相手のアタックステップ開始時", start_main_self: "自分のメインステップ開始時",
  end_self: "自分のエンドステップ", draw_self: "自分のドローステップ", start_self: "自分のスタートステップ", start_op: "相手のスタートステップ",
  core_self: "自分のコアステップ", draw_op: "相手のドローステップ", end_op: "相手のエンドステップ", start_main_op: "相手のメインステップ開始時"};
function abilityOf(no, side, id) { return face(no, side || "A").abilities.find(a => a.id === id); }
// 試験用：st.trace があれば条件の判定結果を残す（test_conds.js。2026-12-08 ユーザー指示「条件付きは満たす場合と満たさない場合で1回ずつ」）
function condOk(st, p, c, srcUid, A = null) { const r = condOk0(st, p, c, srcUid, A); if (st && st.trace) st.trace.push({c, r, p, src: srcUid}); return r; }
function condOk0(st, p, c, srcUid, A = null) {
  const pl = st.players[p];
  if (c.t === "nx_colors") { const cols = new Set(); for (const q of c.who === "both" ? [p, other(p)] : [c.who === "op" ? other(p) : p]) for (const fc of st.players[q].field) { const fa = face(fc.no, fc.side); if (fa.kind === "nexus") for (const ch of attrOf(st, q, fc, fa)) if (COLORS.includes(ch)) cols.add(ch); } return cols.size >= c.min; }  // 1期 プレシオス
  if (c.t === "mult") { const k = (A && A.ctx && A.ctx.mult) || 0; return (c.min == null || k >= c.min) && (c.max == null || k <= c.max); }  // 部品：直前の count・coreTake の数
  if (c.t === "died_opfx") { const d = (st.lastDestroy || {})[srcUid]; return !!d && d.by !== p && d.how === "effect"; }  // 1期 チャガマル「相手の効果で破壊された」
  if (c.t === "step_not_main") return st.step !== "main";
  if (c.t === "op_no_attack") return !(st.atk && st.atk.turn === st.turn && st.atk[other(p)] > 0);  // ハートレス・ティン
  if (c.t === "funsai_has") { const L = st.funsaiLast; return !!L && L.turn === st.turn && L.src === srcUid && L.nos.some(no => face(no).kind === c.kind); }  // ジュード
  if (c.t === "names_all") return c.names.every(nm => pl.field.some(fc => face(fc.no, fc.side).name === nm));  // ベル・ダンディア
  if (c.t === "uses_lt") { const r = ((st.usesT || {})[`${srcUid}#${c.key}`]) || {}; return r.turn !== st.turn || (r.n || 0) < c.n; }  // 部品：このカードの〜を、このターンに n 回より少なく使った（【強襲：N】。数えるのは useMark）
  if (c.t === "once_turn") { const u = st.used = st.used || {}, k = `${p}:${c.key}#once`; if (u[k] === st.turn) return false; u[k] = st.turn; return true; }  // 「この効果はターンに1回しか使えない」
  if (c.t === "sel_op") return !!A && (A.ctx.sel || []).some(u => { try { return cardAt(st, u)[0] !== p; } catch (e) { return false; } });  // 「相手の〜を破壊した場合」
  if (c.t === "period") { const src = pl.field.find(x => x.uid === srcUid); return !!src && periodOk(st, p, src, c.period); }
  if (c.t === "op_killed_turn") return !!((st.vanishT && st.vanishT[p] === st.turn) || (st.opKillT && st.opKillT[p] === st.turn));
  if (c.t === "self_destroyed_turn" && c.f) { const r = st.selfDestroyNos && st.selfDestroyNos[p]; return !!r && r.turn === st.turn && r.nos.some(no => cardOk(st, p, null, face(no), c.f)); }
  if (c.t === "op_life_not_lost") return !(st.lifeLost && st.lifeLost[other(p)] === st.turn);
  if (c.t === "soul_paid") return !!(st.soulPaid && st.soulPaid[srcUid]);
  if (c.t === "turn_of") return c.who === "me" ? st.active === p : st.active !== p;
  if (c.t === "attacker_f") { const b = st.battle, r = b && cardAt(st, b.attacker); return !!(r && r[2] && cardOk(st, r[0], r[1] === "field" ? r[2] : null, face(r[2].no, r[2].side || "A"), c.f)); }
  if (c.t === "sel_f" || c.t === "sel_kind" || c.t === "sel_ge") {
    const sel = (A && A.ctx && A.ctx.open && A.ctx.open.length && c.t === "sel_f" ? A.ctx.open : (A && A.ctx && A.ctx.sel)) || [];  // オープンしたカードがあれば「それ」はそのカード
    if (c.t === "sel_ge") return sel.length >= c.n;
    return sel.length > 0 && sel.every(u => { let r; try { r = cardAt(st, u); } catch (e) { return false; } const fa = face(r[2].no, r[2].side || "A");
      return c.t === "sel_kind" ? fa.kind === c.kind : cardOk(st, r[0], null, fa, c.f, true); });
  }
  if (c.t === "life_le") return pl.cores.life + (pl.soul === "life" ? 1 : 0) <= c.n;
  if (c.t === "hand_le") return pl.hand.length <= c.n;
  if (c.t === "soul_reserve") return pl.soul === "reserve";
  if (c.t === "reserve_ge") return st.players[c.who === "op" ? other(p) : p].cores.reserve >= c.n;
  if (c.t === "op_life_le") { const o = st.players[other(p)]; return o.cores.life + (o.soul === "life" ? 1 : 0) <= c.n; }
  if (c.t === "soul_trash") return pl.soul === "trash";
  if (c.t === "magic_used") return !!(st.magicUsed && st.magicUsed.turn === st.turn) && (st.magicUsed[p] || []).some(no => cardOk(st, p, null, face(no), c.f));
  if (c.t === "trash_count") return st.players[c.who === "op" ? other(p) : p].trash.filter(x => { const fa = face(x.no); return (!c.type || fa.kind === c.type) && cardOk(st, p, null, fa, c.f); }).length >= c.min;
  if (c.t === "self_bp") { const fc = pl.field.find(x => x.uid === srcUid); return !!fc && (c.ge ? bp(st, p, fc) >= c.n : bp(st, p, fc) <= c.n); }
  if (c.t === "destroyed_turn") return !!(st.destroyedT && st.destroyedT[p] === st.turn);
  if (c.t === "battle_same_lv") { const b = st.battle; if (!b || !b.blocker) return false; const q2 = other(b.player), a = st.players[b.player].field.find(x => x.uid === b.attacker), k = st.players[q2].field.find(x => x.uid === b.blocker);
    return !!a && !!k && level(st, b.player, a) === level(st, q2, k); }
  if (c.t === "first_ab") { const b = st.battle; if (!b) return false;
    if (b.attacker === srcUid) return !!(st.atk && st.atk.turn === st.turn && st.atk[p] === 1);
    if (b.blocker === srcUid) return !!(st.blk && st.blk.turn === st.turn && st.blk[p] === 1); return false; }
  if (c.t === "sym_colors") { const k = new Set(fieldSymbols(st, c.who === "op" ? other(p) : p).flatMap(x => [...x[0]].filter(ch => COLORS.includes(ch)))).size; return (c.n == null || k >= c.n) && (c.max == null || k <= c.max); }  // 部品：（who の）フィールドのシンボルが N 色以上・max 色以下  // 部品：自分のフィールドのシンボルが N 色以上
  if (c.t === "self_lv") { const fc = pl.field.find(x => x.uid === srcUid); return !!fc && level(st, p, fc) >= c.min && (c.max == null || level(st, p, fc) <= c.max); }  // 部品：このスピリットの Lv
  if (c.t === "tenshou_from" && c.f) { const fc = pl.field.find(x => x.uid === srcUid); return !!fc && !!fc.tenshouFromNo && cardOk(st, p, null, face(...fc.tenshouFromNo), c.f); }  // f：【転召】で指定したスピリットの条件（2期「系統：「竜人」を持つスピリットで【転召】したとき」）
  if (c.t === "tenshou_from") { const fc = pl.field.find(x => x.uid === srcUid); return !!fc && !!fc.tenshouFrom && (c.has ? fc.tenshouFrom.includes(c.has) : c.names.some(n => fc.tenshouFrom.includes(n))); }  // has：名前に含む  // 部品：【転召】で指定したスピリットの名前
  if (c.t === "sym_ge") return fieldSymbols(st, p).filter(x => x[0].includes(c.c)).length >= c.n;
  if (c.t === "step_attack") return st.step === "attack" && (c.who === "me" ? st.active === p : st.active !== p);
  if (c.t === "via") { const fc = pl.field.find(x => x.uid === srcUid); return (!!fc && fc.via === c.how) || (c.how === "keisho" && keiCards(st, srcUid).length > 0); }
  if (c.t === "kei_ge") return keiCards(st, srcUid).filter(no => cardOk(st, p, null, face(no), c.f)).length >= c.n;
  if (c.t === "life_ge") return pl.cores.life + (pl.soul === "life" ? 1 : 0) >= c.n;
  if (c.t === "milled_f") return ((A && A.ctx.milled) || []).some(u => { try { const fa = face(cardAt(st, u)[2].no); return (!c.kind || fa.kind === c.kind) && cardOk(st, p, null, fa, c.f || {}, true); } catch (e) { return false; } });  // 部品：この効果で自分のデッキから破棄したカードが f に合う（2期 デスカラビア）
  if (c.t === "rule") return ruleFlags(st, p, c.k).length > 0;  // 部品：決まり k が効いている
  if (c.t === "fewer_sp") { const n = q => st.players[q].field.filter(x => isSpK(face(x.no, x.side).kind)).length; return n(p) < n(other(p)); }  // 部品：自分のスピリットの体数が相手より少ない（2期 ダークチュンポポ）
  if (c.t === "kill_f") { const K = (st.lastBpKill || {}).lose; return !!K && K.no && cardOk(st, p, null, face(K.no, K.side), c.f || {}); }  // 部品：BP比べで破壊したスピリットが f に合う（2期 天刃の勇者ヴォルザ）
  if (c.t === "hand_ge") return st.players[c.who === "op" ? other(p) : p].hand.length >= c.n;  // who op：相手の手札（2期 ボクルガー）
  if (c.t === "deck_ge") return st.players[c.who === "op" ? other(p) : p].deck.length >= c.n;  // 部品：デッキの枚数（2期 魔本収められし書架「相手のデッキが0枚のとき、発揮されない」）
  if (c.t === "hand_le_op") return pl.hand.length <= st.players[other(p)].hand.length;
  if (c.t === "life_lost_turn") return !!(st.lifeLost && st.lifeLost[p] === st.turn);
  if (c.t === "self_blocked") return !!(st.battle && st.battle.attacker === srcUid && st.battle.blocker);
  if (c.t === "any_life_le") return [p, other(p)].some(q => st.players[q].cores.life + (st.players[q].soul === "life" ? 1 : 0) <= c.n);
  if (c.t === "died_bp") return ((st.lastDestroy || {})[srcUid] || {}).how === "battle";
  if (c.t === "or") return condOk(st, p, c.a, srcUid, A) || condOk(st, p, c.b, srcUid, A);
  if (c.t === "and") return condOk(st, p, c.a, srcUid, A) && condOk(st, p, c.b, srcUid, A);
  if (c.t === "did") return !!(A && A.ctx.did);
  if (c.t === "picked_f") return ((A && A.ctx.picked) || []).some(u => { try { const at = cardAt(st, u); return cardOk(st, p, null, face(at[2].no, at[2].side || "A"), c.f, true); } catch (e) { return false; } });
  if (c.t === "trash_ex_none") return !pl.trash.some(x => trashSyms(st, x).some(y => y.endsWith("EX")));
  if (c.t === "majutsu") return !!(st.majutsu && st.majutsu.uid === srcUid && st.majutsu.turn === st.turn);
  if (c.t === "op_vanished_any") return !!(st.vanishAnyT && st.vanishAnyT[other(p)] === st.turn);
  if (c.t === "destroyed_by_src") { const d = (st.lastDestroy || {})[srcUid]; return !!d && d.by === p && !!d.src && cardOk(st, p, null, face(d.src.no, d.src.side), c.f); }
  if (c.t === "trash_all_color") return pl.trash.length > 0 && pl.trash.every(x => (face(x.no, x.side || "A").attributes || "").includes(c.c));
  if (c.t === "self_state") { const fc = pl.field.find(x => x.uid === srcUid); return !!fc && (fc.state === "up") === c.up; }
  if (c.t === "atk_state") { const b = st.battle, fc = b && st.players[b.player].field.find(x => x.uid === b.attacker); return !!fc && b.player !== p && (fc.state === "up") === c.up; }
  if (c.t === "only_sym") { const ss = fieldSymbols(st, p).map(x => x[0]); return ss.length > 0 && ss.every(x => [...x].filter(ch => COLORS.includes(ch)).every(ch => ch === c.c)); }
  if (c.t === "op_vanished_turn") return !!(st.vanishT && st.vanishT[p] === st.turn);
  if (c.t === "self_destroyed_turn") return !!(st.selfDestroyT && st.selfDestroyT[p] === st.turn);
  if (c.t === "self_nosoul") return pl.soul !== srcUid;
  if (c.t === "attacks_ge") return !!(st.atk && st.atk.turn === st.turn && (st.atk[p] || 0) >= c.n);
  const pool = st.players[c.who === "op" ? other(p) : p].field.filter(fc => { const k = face(fc.no, fc.side).kind; return c.type === "both" ? ["spirit", "nexus", "token"].includes(k) : k === c.type || (c.type === "spirit" && k === "token"); });  // トークンもスピリット（2026-12-08 グリースチコラが「ソーディッシュ」を数えていなかった）
  const ok = fc => cardOk(st, c.who === "op" ? other(p) : p, fc, face(fc.no, fc.side), c.f) && !(c.f.notSelf && fc.uid === srcUid);
  if (c.t === "all") return pool.length > 0 && pool.every(ok);
  if (c.t === "zone_cores") return (st.players[c.who === "op" ? other(p) : p].cores[c.zone] || 0) >= c.min;
  if (c.t === "count") { const k = pool.filter(ok).reduce((a, fc) => a + countWeight(st, p, c.who === "op" ? other(p) : p, fc), 0); if (c.max != null) return k <= c.max; return (k >= c.min) !== !!c.none; }
  return true;
}
// ターン1回の印：〔ターン1回〕はカードごと、「自身は同じカード名のこの効果を…」はカード名ごと
function onceKey(p, src, ab, st) { return ab.once === "name" ? `${p}:${face(src.no, src.side || "A").name}#${ab.id}` : src.uid + "#" + ab.id + (ab.once === "battle" && st ? "#b" + (st.battleSeq || 0) : ""); }
function queueAbility(st, p, src, ab, why, evUid = null) {
  if (ab.pre && !condOk(st, p, ab.pre, src.uid)) return;  // 条件が整っていない効果は出さない
  if (ab.once) {
    const key = onceKey(p, src, ab, st), used = st.used = st.used || {};
    if (used[key] === st.turn) return;
    used[key] = st.turn;
  }
  const nm = face(src.no, src.side || "A").name;
  st.pend = st.pend || [];
  if (ab.steps && ab.tenshou) st.pend.unshift({player: p, ordered: true, reason: `${nm}【転召】：${ab.text}`, auto: {src: src.uid, no: src.no, side: src.side || "A", ab: ab.id, pc: 0, ctx: {sel: [], did: true, open: [], ev: evUid}}});
  else if (ab.steps) st.pend.push({player: p, reason: `${nm}${why ? "『" + why + "』" : ""}：${ab.text}`,
    auto: Object.assign({src: src.uid, no: src.no, side: src.side || "A", ab: ab.id, pc: 0, ctx: {sel: [], did: true, open: [], ev: evUid}}, ab.granted ? {inline: {steps: ab.steps, text: ab.text}} : {})});
  else st.pend.push({player: p, reason: `${nm}：${ab.line}（自動にできない効果。手動で処理して完了）`});
}
// カード1枚の誘発を探す。lv はそのときの Lv（破壊時は離れる前の Lv）
const abilitiesOf = (c, st = null, p = null) => { if (hasFx(c, "asSpirit") || (st && p && silenced(st, p, c))) return []; const g = fxOf(c, "grant").map(x => x.v); if (st && p) { try { g.push(...groupFlags(st, p, c, "grant").map(s => s.v)); } catch (e) {} } const fa = face(c.no, c.side || "A"); return g.length ? fa.abilities.concat(g) : fa.abilities; };
function fire(st, ev, p, card, lv) {
  const fa = face(card.no, card.side || "A");
  if (lv === undefined) { try { lv = level(st, p, card); } catch (e) { lv = 0; } }
  if (ev === "summon" && ruleFlags(st, p, "noSummonTrig").some(s => !s.f || cardOk(st, p, card, fa, s.f, true))) { log(st, p, `${fa.name} の『召喚時』効果は、相手の効果で発揮されない`); return; }
  const shift = (ev === "attack" || ev === "block") && (ruleFlags(st, p, "blockAsAttack").some(s => !s.f || cardOk(st, p, card, fa, s.f, true)) || hasFx(card, "blockAsAttack"));  // 1期 アタックシフト：『ブロック時』は『アタック時』に発揮される
  const shift2 = (ev === "attack" || ev === "block") && (ruleFlags(st, p, "atkAtBlock").some(s => cardOk(st, p, card, fa, s.f || {}, true)) || hasFx(card, "atkAtBlock"));  // 1期 ドラグノ近衛兵：『アタック時』は『ブロック時』に発揮される
  const kob = ev === "block" ? groupFlags(st, p, card, "kwOnBlock").flatMap(s => s.v || []) : [];  // 部品 kwOnBlock：そのキーワード効果（ブロックされた時）を『ブロック時』に発揮する（2期 大風車の丘）
  for (const ab of abilitiesOf(card, st, p)) {
    if (kob.length && ab.kind === "event" && lvOk(ab, lv) && kob.includes(abKw(ab).split(/[:：]/)[0])) { queueAbility(st, p, card, ab, "ブロック時"); continue; }
    if (ab.kind !== "trigger" || !lvOk(ab, lv)) continue;
    if (ev === "summon" && card.skipKw && ((card.skipKw === "転召" && ab.tenshou) || abKw(ab) === card.skipKw)) continue;
    if (shift && ev === "block" && ab.trig.includes("block")) continue;
    if (shift2 && ev === "attack" && ab.trig.includes("attack")) continue;
    if (ab.trig.includes(ev) || (shift && ev === "attack" && ab.trig.includes("block")) || (shift2 && ev === "block" && ab.trig.includes("attack"))) queueAbility(st, p, card, ab, TRIG_JA[ev]);
  }
}
// 「〜した時、」型：場のカードの event 効果のうち、起きたことと条件が合うものだけ積む
// info：{owner（出来事の主のプレイヤー）, card（そのカード。フィールドのカードか、離れる前の写し）, by（した側）, face（マジックの面）}
const EV_JA = {bounced: "手札に戻った時", drew: "ドローした時", placed: "配置された時", battle_end: "バトル終了時", bp_win: "BP比べで破壊した時", life_hit: "ライフを減らした時", magic: "マジックを使用した時",
  blocked: "ブロックされた時", attack: "アタックした時", life_lost: "ライフが減った時", destroyed_any: "破壊された時", summoned: "召喚された時",
  tapped: "疲労した時", vanished: "消滅した時", jinari: "【地鳴】で破棄した時", bp_up: "BPが増加した時", heavied: "重疲労した時", zoufuku: "【増幅】を発揮した時", life_up: "ライフが増えた時", block_ev: "ブロックした時", untapped: "回復した時"};
// 部品 turnTrig：「このターン中、〜した時、…」。マジックなどが st.turnRules に {k:"trig", ev, steps} を積み、出来事が合えば手順を積む
function fireTurnTrigs(st, ev, info) {
  for (const r of (st.turnRules || []).slice()) {
    if (r.turn !== st.turn || r.k !== "trig" || r.ev.ev !== ev) continue;
    const e = r.ev, f = e.f || {}, q = r.p, fa = info.card && face(info.card.no, info.card.side);
    let ok = false;
    if (e.subj === "mine") ok = info.owner === q && !!info.card && cardOk(st, q, info.card, fa, f, !st.players[q].field.includes(info.card));
    else if (e.subj === "op") ok = info.owner !== q && (!e.f || (!!info.card && cardOk(st, info.owner, info.card, fa, f, true)));
    else if (e.subj === "any") ok = !!info.card && isSpK(fa.kind) && cardOk(st, info.owner, info.card, fa, f, true);
    else if (e.subj === "me") ok = info.owner === q;
    else if (e.subj === "opp") ok = info.owner !== q;
    if (ok && e.how) ok = e.how === "BP比べで" ? info.how === "battle" : info.by !== q && (e.how !== "相手の効果で" || info.how !== "battle");
    if (!ok) continue;
    const nm = face(r.no, r.side).name;
    (st.pend = st.pend || []).push({player: q, reason: `${nm}：${r.text || "このターン中の効果"}`,
      auto: {src: r.src, no: r.no, side: r.side, inline: {steps: r.steps, text: r.text || ""}, pc: 0, ctx: {sel: [], did: true, open: [], ev: info.card && info.card.uid}}});
  }
}
function fireEvent(st, ev, info) {
  fireTurnTrigs(st, ev, info);
  if (ev === "bp_win") fireDelayed(st, "bp_win", info.card && info.card.uid);
  if (ev === "life_lost") (st.lifeLost = st.lifeLost || {})[info.owner] = st.turn;  // 「このターンに自分のライフが減っていたなら」用
  if (ev === "attack") { if (!st.atk || st.atk.turn !== st.turn) st.atk = {turn: st.turn}; st.atk[info.owner] = (st.atk[info.owner] || 0) + 1; }
  for (const q of [st.active, other(st.active)]) for (const c of st.players[q].field.slice()) {
    const fa = face(c.no, c.side);
    for (const ab of abilitiesOf(c, st, q)) {
      if (ab.kind !== "event" || ab.zone || (ab.ev.ev !== ev && ab.ev.ev2 !== ev)) continue;
      const lv = level(st, q, c);
      if (!lvOk(ab, lv) || !periodOk(st, q, c, ab.period)) continue;
      const e = ab.ev, f = e.f || {};
      let ok = false;
      if (e.subj === "self") ok = info.card && info.card.uid === c.uid;
      else if (e.subj === "selfOrMine") ok = !!info.card && (info.card.uid === c.uid || (info.owner === q && cardOk(st, q, info.card, face(info.card.no, info.card.side), f, true)));
      else if (e.subj === "mine") ok = info.owner === q && info.card && !(f.notSelf && info.card.uid === c.uid) &&
        cardOk(st, q, info.card, face(info.card.no, info.card.side), f, !st.players[q].field.includes(info.card));
      else if (e.subj === "op") ok = info.owner !== q && (!e.f || (!!info.card && cardOk(st, info.owner, info.card, face(info.card.no, info.card.side), e.f, true)));
      else if (e.subj === "myNexus") ok = info.owner === q && !!info.card && face(info.card.no, info.card.side).kind === "nexus" && (!e.byOpFx || (info.by !== q && info.how === "effect"));  // 部品：自分のネクサスが（相手の効果で）破壊された（2期）
      else if (e.subj === "anyNexus") ok = !!info.card && face(info.card.no, info.card.side).kind === "nexus";
      else if (e.subj === "opsp") {  // 自分が相手のスピリットを破壊した（BP の条件は破壊される前の BP で見る）
        const g = Object.assign({}, f); delete g.bpMax; delete g.bpMin;
        ok = info.owner !== q && info.by === q && !!info.card && isSpK(face(info.card.no, info.card.side).kind) && cardOk(st, info.owner, info.card, face(info.card.no, info.card.side), g, true) &&
          (f.bpMax == null || (info.bp != null && info.bp <= f.bpMax)) && (f.bpMin == null || (info.bp != null && info.bp >= f.bpMin));
      }
      else if (e.subj === "me") ok = info.owner === q && (!e.byOp || info.by !== q) && (!info.face || cardOk(st, q, null, info.face, f));
      else if (e.subj === "opp") ok = info.owner !== q && (e.min == null || (info.n || 0) >= e.min);
      else if (e.subj === "anyMagic") ok = !!info.face;  // 部品：自分か相手がマジックを使用した（2期）
      else if (e.subj === "opMagic") ok = info.owner !== q && !!info.face && (!e.costIn || e.costIn.includes(info.face.cost)) && (!e.flash || !!info.flash);  // 1期 氷の女神フリッグ
      else if (e.subj === "opsp2") ok = info.owner !== q && info.by === q && !!info.effect && !!info.card && isSpK(face(info.card.no, info.card.side).kind);
      else if (e.subj === "any") ok = !!info.card && isSpK(face(info.card.no, info.card.side).kind);
      else if (e.subj === "anyF") ok = !!info.card && isSpK(face(info.card.no, info.card.side).kind) && cardOk(st, info.owner, info.card, face(info.card.no, info.card.side), f, true);
      if (ok && ev === "tapped") {
        if (e.byMe) ok = info.effect && info.by === q && (!e.srcKind || (info.src && info.src.kind === e.srcKind));
        if (e.byOp) ok = ok && info.effect && info.by !== q;
      }
      if (ok && e.srcF) ok = !!info.src && info.src.kind === e.srcKind && cardOk(st, q, null, face(info.src.no, info.src.side), e.srcF);
      if (ok && e.byF) ok = !!info.blocker && cardOk(st, other(q), info.blocker, face(info.blocker.no, info.blocker.side), e.byF, false);  // ブロックしたスピリットの条件
      if (ok && ev === "bp_up") ok = e.magic ? info.by === q && !!info.magicFace && cardOk(st, q, null, info.magicFace, e.mf || {}) && (!e.atkOnly || (!!st.battle && st.battle.attacker === c.uid)) : info.by === q && !!info.flash;
      if (ok && ev === "jinari") ok = (!e.ex || info.ex) && (!e.notSelfSrc || info.srcUid !== c.uid);
      if (ok && e.blockedOnly) ok = !!(st.battle && st.battle.blocker);
      if (ok && f.diffNameSelf) ok = !!info.card && face(info.card.no, info.card.side).name !== fa.name;
      if (ok && e.nth) ok = !!(st.atk && st.atk[q] >= e.nth);
      if (ok && e.notDrawStep) ok = !info.drawStep;  // ドローステップ以外で
      if (ok && e.first) ok = !!(st.atk && st.atk[info.owner] === 1);  // そのターンの最初のアタック（2期 神鳴る霊峰）
      if (ok && e.how && ev !== e.ev2) ok = e.how === "BP比べで" ? info.how === "battle" : info.by !== q && (e.how !== "相手の効果で" || info.how !== "battle");
      if (ok && e.srcKinds) ok = e.srcKinds.includes(info.srcKind);
      if (ok && e.srcColor) ok = (info.srcColor || "").includes(e.srcColor);  // 部品 ev.srcColor：その色のカードの効果で（2期 蠢く地下墓地・朝焼け岬）
      if (ok && e.byOpOnly) ok = info.by !== q;
      if (ok && e.kw) ok = info.kw === e.kw;  // 部品 ev.kw：そのキーワード効果で起きた（2期 天駆ける方舟）
      if (ok) { queueAbility(st, q, c, ab, EV_JA[ev], info.card && info.card.uid); const w = (st.pend || [])[st.pend.length - 1]; if (w && w.auto && info.n != null) w.auto.ctx.evN = info.n; }
    }
  }
  for (const q of [st.active, other(st.active)]) for (const [zone, c] of st.players[q].trash.map(c => ["trash", c]).concat(st.players[q].hand.map(c => ["hand", c]))) {  // 「トラッシュ／手札のこのカードは、〜時」（手札は2期 猫娘アニー）
    for (const ab of face(c.no, c.side || "A").abilities) {
      if (ab.kind !== "event" || ab.zone !== zone || ab.ev.ev !== ev || !periodOk(st, q, c, ab.period)) continue;
      const e = ab.ev;
      let ok = e.subj === "opsp2" ? info.owner !== q && info.by === q && !!info.effect && !!info.card && isSpK(face(info.card.no, info.card.side).kind) : e.subj === "me" ? info.owner === q
        : e.subj === "mine" ? info.owner === q && !!info.card && cardOk(st, q, info.card, face(info.card.no, info.card.side), e.f || {}, !st.players[q].field.includes(info.card))
        : e.subj === "self" ? !!info.card && info.card.uid === c.uid : false;  // 「〜自分のスピリットが破壊された時」（リバースサンダー）／self：このカード自身（2期 忍者サルトベ）
      if (ok && e.byOp) ok = info.by !== q;
      if (ok && e.srcKinds) ok = e.srcKinds.includes(info.srcKind);
      if (ok && e.how) ok = e.how === "BP比べで" ? info.how === "battle" : info.by !== q && (e.how !== "相手の効果で" || info.how !== "battle");
      if (ok) queueAbility(st, q, c, ab, EV_JA[ev], info.card && info.card.uid);
    }
  }
}
const FX_JA = {noAttack: "アタックできない", noBlock: "ブロックできない", unblockable: "ブロックされない", blockTapped: "疲労状態でもブロックできる",
  noBpDestroy: "BP比べで破壊されない", noOpMagic: "相手のマジックの効果では指定されない", mustAttack: "可能ならアタックしなければならない",
  noLife: "このスピリットのアタックでは相手のライフは減らない", sym: "シンボル追加：", symSet: "シンボル：", symDup: "同じ色のシンボルを追加", lvAs: "Lv扱い：", symLose: "シンボルを失う", asSpirit: "スピリットとして扱う", blockAtAttack: "アタック時にブロック時効果", grant: "効果を与えられた"};
// あとで起きる効果（「このターン中、それがBP比べで…破壊した時」「このバトル終了時、それを破壊する」）
function fireDelayed(st, ev, uid) {
  for (const d of (st.delayed || []).slice()) {
    if (d.ev !== ev || ((ev === "bp_win" || ev === "life_hit") && d.uid !== uid)) continue;
    if (ev === "battle_end" || ev === "end_step") st.delayed = st.delayed.filter(x => x !== d);
    if (ev === "end_step" && !d.free) { try { if (cardAt(st, d.uid)[1] !== "field") continue; } catch (e) { continue; } }  // 場を離れていれば何もしない
    const nm = face(d.no, d.side).name;
    (st.pend = st.pend || []).push({player: d.p, reason: `${nm}：あとで起きる効果`,
      auto: {src: d.uid, no: d.no, side: d.side, inline: {steps: d.steps, text: "（" + nm + " の効果の続き）"}, pc: 0, ctx: {sel: [d.uid], did: true, open: []},
        fxLater: {uid: d.srcUid || d.uid, text: d.srcText || d.text, kw: d.srcKw || ""}}});  // 画面：発揮するこのときにカットイン
  }
}
function flushPend(st, front = false) {
  const w = st.pend || []; st.pend = [];
  if (front && st.windows.length) st.windows.splice(1, 0, ...w); else st.windows.push(...w);
}
// 破壊（効果・BP比べ）：離れる前の Lv で破壊時を誘発。by は破壊したプレイヤー
function destroyCard(st, by, uid, how) {
  const [q, z, fc] = cardAt(st, uid);
  if (z !== "field") return false;
  const lv = level(st, q, fc), nm = cnameFc(fc), card = {uid: fc.uid, no: fc.no, side: fc.side};
  let bpWas = null; try { bpWas = bp(st, q, fc); } catch (e) {}
  (st.bpWas = st.bpWas || {})[uid] = bpWas;  // 「その破壊されたスピリットのBP以下の」用
  let zone = "trash";
  if (bpWas === 0 && isSpK(face(fc.no, fc.side).kind)) for (const c of st.players[other(q)].field) for (const [s] of staticActive(st, other(q), c))
    if (s.op === "flag" && s.k === "bp0ToBottom" && cardOk(st, q, fc, face(fc.no, fc.side), s.f || {}, true)) zone = "deck_bottom";
  const nCore = totalCores(st, q, fc), wasSoul = st.players[q].soul === uid;
  const dieHand = zone === "trash" && isSpK(face(fc.no, fc.side).kind) && groupFlags(st, q, fc, "dieToHand").length > 0;  // 初年度 氷の魔女ヘル「破壊されたとき手札に戻る」
  leaveField(st, q, uid, zone);
  if (dieHand) { const pl = st.players[q], c = pl.trash.find(x => x.uid === uid); if (c) { pl.trash = pl.trash.filter(x => x !== c); pl.hand.push(c); zone = "hand"; log(st, q, `${nm} は効果で手札に戻った`); } }
  if (zone !== "trash") log(st, q, `${nm} は効果でトラッシュのかわりにデッキの下へ`);
  (st.deadCores = st.deadCores || {})[uid] = {n: nCore, soul: wasSoul};  // 初年度 ラングリーズ「このスピリットのコアは、リザーブではなく〜の上に」
  if (nCore && isSpK(face(fc.no, fc.side).kind) && ruleFlags(st, q, "deadCoreTo").length) {  // 初年度 古龍の縄張り「破壊されたスピリットのコアはトラッシュへ」
    const pl = st.players[q], k = Math.min(fc.cores, pl.cores.reserve); pl.cores.reserve -= k; pl.cores.trash += k; if (wasSoul && pl.soul === "reserve") pl.soul = "trash";
    st.deadCores[uid].n = 0; log(st, q, `${nm} のコアは効果でリザーブではなくトラッシュへ`);
  }
  if (isSpK(face(fc.no, fc.side).kind)) { (st.destroyedT = st.destroyedT || {})[q] = st.turn; if (by === q && how !== "BP比べで") { (st.selfDestroyT = st.selfDestroyT || {})[q] = st.turn;
    const r = (st.selfDestroyNos = st.selfDestroyNos || {})[q]; if (!r || r.turn !== st.turn) st.selfDestroyNos[q] = {turn: st.turn, nos: [fc.no]}; else r.nos.push(fc.no); }
    if (by !== q && how !== "BP比べで") (st.opKillT = st.opKillT || {})[by] = st.turn; }
  log(st, q, `${nm} は${how || "効果で"}破壊された`); fx(st, "destroy", q, [card], {zone});
  if (ruleFlags(st, q, "noDestroyTrig").some(s => !s.f || cardOk(st, q, card, face(card.no, card.side), s.f, true))) log(st, q, `${nm} の『破壊時』効果は発揮されない`);  // 1期 ユーサネイジア
  else { fire(st, "destroyed", q, card, lv); if (by !== q) fire(st, "destroyed_by_op", q, card, lv); }
  const src = st.effBy === by && how !== "BP比べで" ? st.effSrc : null;
  (st.lastDestroy = st.lastDestroy || {})[uid] = {by, src, turn: st.turn, how: how === "BP比べで" ? "battle" : "effect"};
  fireEvent(st, "destroyed_any", {owner: q, card: Object.assign({}, fc), by, how: how === "BP比べで" ? "battle" : "effect", bp: bpWas, src});
  if (face(fc.no, fc.side).kind === "nexus") { const tc = st.players[q].trash.find(x => x.uid === uid);  // 「自分のネクサスが破壊された時」は、破壊されたこのネクサス自身でも発揮する（公式 Q&A Q22103・Q22117）
    if (tc) for (const ab of face(fc.no, fc.side).abilities) if (ab.kind === "event" && ab.ev && ab.ev.subj === "myNexus" && !ab.zone && lvOk(ab, lv) && (!ab.ev.byOpFx || (by !== q && how !== "BP比べで"))) queueAbility(st, q, tc, ab, "破壊された時", uid); }
  if (how === "BP比べで" && (hasFx(fc, "bpDieToHand") || (st.bpHandUids || []).includes(uid)) && by !== q) { const pl = st.players[q], c = pl.trash.find(x => x.uid === uid), pay = (st.bpHandPay || {})[uid] || 0;
    if (pay) { delete st.bpHandPay[uid]; if (c && pl.cores.reserve >= pay) { pl.cores.reserve -= pay; pl.cores.trash += pay; log(st, q, `${pay}コスト支払った`); } else if (c) { log(st, q, `${nm}：${pay}コスト払えないので手札に戻らない`); return true; } }
    if (c) { pl.trash = pl.trash.filter(x => x !== c); pl.hand.push(c); log(st, q, `${nm} は効果で手札に戻った`); fx(st, "move", q, [c], {from: "trash", to: "hand"}); } }
  if (hasKey(st, q, ["破壊された", "破壊した時"])) (st.pend = st.pend || []).push({player: q, reason: `${nm} が破壊されたときの効果（手動）`});
  return true;
}
// 【装甲】・「相手のスピリット/マジックの効果の対象にならない」：効果の元のカードの色・種類で弾く
const battling = (st, fc) => !!st.battle && (st.battle.attacker === fc.uid || st.battle.blocker === fc.uid);
function armored(st, q, fc, A) {
  if (A && !A.inline && A.ab != null && hasState(st, q, fc, "noOpSummonFx")) { const ab = abilityOf(A.no, A.side, A.ab); if (ab && ab.kind === "trigger" && (ab.trig || []).includes("summon") && isSpK(face(A.no, A.side).kind)) return true; }  // 初年度「相手のスピリットすべての『召喚時』効果を受けない」
  const noArm = ruleFlags(st, q, "noArmor").length > 0;  // 部品 turnRule noArmor：【装甲】をないものとして扱い、新たに得ることもない（2期 SD01-040）
  const arm = staticActive(st, q, fc).filter(([s]) => s.op === "flag" && s.k === "armor" && s.tgt === "self").map(([s]) => s)
    .concat(groupFlags(st, q, fc, "armor"), fxOf(fc, "armor")).filter(s => !(noArm && (s.kws || []).includes("装甲")));
  if (!arm.length) return false;
  const sf = face(A.no, A.side), col = sf.attributes || "";
  const vOf = s => s.v === "$opSym" ? [...new Set(fieldSymbols(st, other(q)).flatMap(x => [...x[0]]))].join("") : String(s.v || "");  // $opSym：相手のフィールドにあるシンボルの色（2期 鎧神機ヴァルハランス）
  return arm.some(s => (!s.kinds || s.kinds.includes(sf.kind)) && [...vOf(s)].some(c => col.includes(c)));
}
function targetsOf(st, A) {
  if (A.tgtSelf) return [A.src];
  return A.ctx.sel;
}
function selCands(st, p, s, A) {
  if (s.f && s.f.tenshouOf === "self" && A) s = Object.assign({}, s, {f: Object.assign({}, s.f, {tenshouOf: [A.no, A.side || "A"]})});
  const isMagic = A && !A.inline && (abilityOf(A.no, A.side, A.ab) || {}).kind === "magic";
  const src = A && st.players[p].field.find(x => x.uid === A.src);
  const out = [], whos = s.who === "op" ? [other(p)] : s.who === "me" ? [p] : [p, other(p)];
  for (const q of whos) for (const fc of st.players[q].field) {
    const fa = face(fc.no, fc.side);
    const kd = hasFx(fc, "asSpirit") ? "spirit" : fa.kind;
    if (s.type === "spirit" && kd !== "spirit" && kd !== "token") continue;
    if (s.costAct === "tap" && fc.state !== "up") continue;  // 疲労させるコスト：回復状態のものだけ
    if (s.type === "nexus" && kd !== "nexus") continue;
    if (s.type === "both" && !["spirit", "nexus"].includes(fa.kind)) continue;
    if (isMagic && q !== p && hasState(st, q, fc, "noOpMagic")) continue;
    if (A && q !== p && armored(st, q, fc, A)) continue;
    if (A && battling(st, fc) && ruleFlags(st, p, "battleImmune").length) continue;  // 初年度 茨の決戦地 Lv2
    if (A && !isMagic && q !== p && s.chooser !== "op" && isSpK(face(A.no, A.side).kind)) { const v = stateVal(st, q, fc, "meisai"); if (v && st.players[p].cores.reserve < v) continue; }
    if (s.f && s.f.bpEqSelf && !(src && bp(st, q, fc) === bp(st, p, src))) continue;
    if (s.f && s.f.notEv && A && fc.uid === A.ctx.ev) continue;
    if (s.f && s.f.notSelf && A && fc.uid === A.src) continue;
    if (s.f && s.f.ctxFam && A && A.ctx.fam && !cardOk(st, q, fc, fa, {fam: [A.ctx.fam]})) continue;  // フロックリカバリー
    if (s.f && s.f.ctxColor && A && A.ctx.color && !attrOf(st, q, fc, fa).includes(A.ctx.color)) continue;  // 「色をひとつ選び、その色を持つ」
    if (s.f && s.f.sameField0 && A) { const u0 = (A.ctx.sel0 || [])[0]; let q0 = null; try { q0 = cardAt(st, u0)[0]; } catch (e) {} if (q0 !== q || fc.uid === u0) continue; }  // 「同じフィールドにいる別の」
    if (s.f && s.f.bpLeEv) { let eb = null; try { const at = cardAt(st, A && A.ctx.ev); eb = at[1] === "field" ? bp(st, at[0], at[2]) : (st.bpWas || {})[A.ctx.ev]; } catch (e) {} if (eb == null || bp(st, q, fc) > eb) continue; }
    if (s.f && s.f.costLeEv) { let ec = null; try { const at = cardAt(st, A && A.ctx.ev); ec = face(at[2].no, at[2].side || "A").cost; } catch (e) {} if (ec == null || fa.cost > ec) continue; }
    if (s.f && s.f.costEqEv) { let ec = null; try { const at = cardAt(st, A && A.ctx.ev); ec = face(at[2].no, at[2].side || "A").cost; } catch (e) {} if (ec == null || fa.cost !== ec) continue; }
    if (s.f && s.f.bpLeSelLv1) { let b = null; try { const at = cardAt(st, A.ctx.sel[0]); b = (face(at[2].no, at[2].side || "A").levels[0] || [])[2]; } catch (e) {} if (b == null || bp(st, q, fc) > b) continue; }
    if (s.f && s.f.kindF) { const sub = s.f.kindF[kd]; if (!sub || !cardOk(st, q, fc, fa, sub)) continue; }
    if (cardOk(st, q, fc, fa, s.f || {})) out.push(fc.uid);
  }
  return out;
}
function pickCands(st, p, s, ctx, A = null) {
  const srcName = A ? face(A.no, A.side).name : null;
  return ctx.open.filter(uid => {
    const c = st.players[p].deck.find(x => x.uid === uid); if (!c) return false;
    const fa = face(c.no); if (s.type && fa.kind !== s.type) return false;
    if (s.types && !s.types.includes(fa.kind)) return false;
    if (s.f && s.f.diffNameSelf && fa.name === srcName) return false;
    return cardOk(st, p, null, fa, s.f || {});
  });
}
// 「選ぶ」のあとに来る手順から、選ぶ側の狙い（相手に害か・味方を助けるか）を決める（Claude の打ち手用）
function goalOf(steps, i) {
  for (const s of steps.slice(i + 1)) {
    if (s.op === "act") return ["untap"].includes(s.what) ? "help" : "harm";
    if (s.op === "bp") return s.d > 0 ? "help" : "harm";
    if (s.op === "rmcore") return "harm";
    if (s.op === "addcore") return "help";
  }
  return "harm";
}
function runAuto(st, w) {
  st.effBy = w.player; if (w.auto) st.effSrc = {no: w.auto.no, side: w.auto.side, kind: face(w.auto.no, w.auto.side).kind};
  try { const r = runAuto0(st, w); if (r === "wait" && w.auto && w.auto.fxPending) effFx(st, w.auto, w.auto.inline || abilityOf(w.auto.no, w.auto.side, w.auto.ab), w.player); return r; }
  finally { delete st.effBy; delete st.effSrc; }
}
// 効果のカットイン（画面用の fx『effect』）。at を渡すと、その効果で起きた動き（破壊など）より前に差し込む
function effFx(st, A, ab, p, at = null) {
  A.fxPending = false;
  const L = A.fxLater;
  fx(st, "effect", p, [{uid: L ? L.uid : A.src, no: A.no, side: A.side}], {text: (L ? L.text : ab.text).replace(/\n/g, " ").slice(0, 90), kw: L ? L.kw || "" : abKw(ab)});
  if (at == null) return;  // at：効果の前の fx の番号。それより後に出た動きの前へ
  const e = st.fx.pop(), k0 = st.fx.findIndex(x => x.i > at); if (k0 < 0) { st.fx.push(e); return; }
  st.fx.splice(k0, 0, e); for (let k = k0; k < st.fx.length; k++) st.fx[k].i = at + 1 + (k - k0);
}
// 「BPがN以上になった時」：BP が変わったあとに、N 未満 → N 以上になったものを探す
function checkBpReach(st) {
  const seen = st.bpAbove = st.bpAbove || {};
  for (const q of [st.active, other(st.active)]) for (const c of st.players[q].field.slice()) {
    for (const ab of face(c.no, c.side).abilities) {
      if (ab.kind !== "event" || ab.ev.ev !== "bp_reach") continue;
      const on = lvOk(ab, level(st, q, c)) && periodOk(st, q, c, ab.period);
      const pool = ab.ev.subj === "self" ? [c] : st.players[q].field.filter(x => ["spirit", "token"].includes(face(x.no, x.side).kind) && cardOk(st, q, x, face(x.no, x.side), ab.ev.f || {}, true));
      for (const x of pool) {
        const key = c.uid + "#" + ab.id + "#" + x.uid, up = bp(st, q, x) >= ab.ev.n;
        if (on && up && !seen[key]) queueAbility(st, q, c, ab, "BPが" + ab.ev.n + "以上になった時");
        seen[key] = up;
      }
    }
  }
}
// 「〜1つにつき」の数
function keiCards(st, uid) { return (st.kei && st.kei[uid]) || []; }
function perCount(st, p, c, A) {
  if (c.k === "kei") return keiCards(st, A.src).reduce((n, no) => { const fa = face(no); return n + (cardOk(st, p, null, fa, c.f) ? fa.symbols.filter(x => x.endsWith("EX")).length : 0); }, 0);
  if (c.k === "trashColors") { const cols = new Set(); for (const x of st.players[c.who === "op" ? other(p) : p].trash) { const fa = face(x.no); if (fa.kind === c.type) for (const ch of fa.attributes || "") cols.add(ch); } return cols.size; }
  if (c.k === "sym") return fieldSymbols(st, p).filter(x => x[0].includes(c.c)).length;
  if (c.k === "corezone") { const pl = st.players[c.who === "op" ? other(p) : p]; return pl.cores[c.zone] || 0; }
  if (c.k === "trash") return st.players[p].trash.filter(x => { const fa = face(x.no); return (!c.type || fa.kind === c.type) && cardOk(st, p, null, fa, c.f); }).length;
  if (c.k === "field") return selCands(st, p, {who: c.who, type: c.type, f: c.f}, A).filter(u => !(c.f.notSelf && u === A.src)).length;
  if (c.k === "sel") return (A.ctx.sel || []).length;
  if (c.k === "selcost") return (A.ctx.sel || []).reduce((a, u) => { try { const at = cardAt(st, u); return a + (face(at[2].no, at[2].side || "A").cost || 0); } catch (e) { return a; } }, 0);
  return 0;
}
function runAuto0(st, w) {
  const A = w.auto, p = w.player, ab = A.inline || abilityOf(A.no, A.side, A.ab), steps = ab.steps, ctx = A.ctx;
  if (!ctx.srcKind) ctx.srcKind = face(A.no, A.side).kind;
  if (!A.logged) {
    log(st, p, `（自動）${face(A.no, A.side).name}：${ab.text.replace(/\n/g, " ")}`); A.logged = true;
    if ((ab.kind !== "magic" && !A.inline) || A.fxLater) A.fxPending = true;  // 画面のカットインは、実際に何かが起きたときに出す（条件が合わず不発なら出さない）
  }
  while (A.pc < steps.length) {
    if ((ctx.dgQ || []).length) {  // 部品 discardGuard：対象になったスピリットの持ち主に「手札1枚を破棄して受けない？」を聞く（2期 竜騎集う円卓 Lv2）
      const u = ctx.dgQ.shift(); let at; try { at = cardAt(st, u); } catch (e) { at = null; }
      if (at && at[1] === "field" && (ctx.sel || []).includes(u) && st.players[at[0]].hand.length) {
        const q = at[0], pl = st.players[q], cands = pl.hand.map(c => c.uid);
        prompt(st, q, "choose", {reason: `${cnameFc(at[2])} が ${face(A.no, A.side).name} の効果の対象になった：手札1枚を破棄して、その効果を受けない？（選ばなければ受ける）`, cands, n: 1, upto: true, goal: "help",
          what: "hand", cards: cands.map(x => ({uid: x, no: pl.hand.find(y => y.uid === x).no})), dgQ: q, dgT: u});
        return "wait";
      }
      continue;
    }
    let s = steps[A.pc];
    if (A.patch && A.patch.op === s.op) { s = Object.assign({}, s, A.patch, {f: A.patch.fRep || Object.assign({}, s.f, A.patch.f)}); delete A.patch; }
    if (A.adds) { const i = A.adds.findIndex(a => a.op === s.op); if (i >= 0) { const a = A.adds.splice(i, 1)[0]; s = Object.assign({}, s, {f: Object.assign({}, s.f)});
      if (a.key.startsWith("f.")) { const k = a.key.slice(2); if (s.f[k] != null) s.f[k] += a.add; } else s[a.key] = (s[a.key] || 0) + a.add; } }
    if (s.op === "oncename") { A.pc++; continue; }
    if (s.op === "permod") { (A.adds = A.adds || []).push({op: s.tgt, key: s.key, add: s.add * perCount(st, p, s.cnt, A)}); A.pc++; continue; }
    if (s.mult && (s.op === "sel" || s.op === "hsel" || s.op === "hand")) s = Object.assign({}, s, {n: s.n * (ctx.mult || 0)});
    if (s.op === "jump") { A.pc += 1 + s.n; continue; }
    if (s.op === "count") {  // 「〜N体につき」
      let k = 0;
      if (s.what === "field") k = countUids(st, p, selCands(st, p, {who: s.who, type: s.type, f: s.f}));
      else if (s.what === "selfsym") { const fc = st.players[p].field.find(x => x.uid === A.src); k = fc ? symsOf(fc, st).length : 0; }
      else if (s.what === "selfcore") { const fc = st.players[p].field.find(x => x.uid === A.src); k = fc ? totalCores(st, p, fc) : 0; }
      else if (s.what === "selfLv") { const fc = st.players[p].field.find(x => x.uid === A.src); k = fc ? level(st, p, fc) : 0; }  // 部品：このスピリットのLvと同じ数（2期 BS09-018）
      else if (s.what === "selfbp") { const fc = st.players[p].field.find(x => x.uid === A.src); k = fc ? bp(st, p, fc) : 0; }
      else if (s.what === "sel") k = ctx.sel.length;
      else if (s.what === "evKwN") { let c0 = null; try { c0 = cardAt(st, ctx.ev)[2]; } catch (e) {} const m = c0 && (face(c0.no, c0.side).effect || "").replace(/[０-９]/g, z => String.fromCharCode(z.charCodeAt(0) - 0xFEE0)).match(new RegExp("【" + s.kw + "[:：](\\d+)】")); k = m ? +m[1] : 0; }  // 出来事のカードの【X：N】の N（2期 颶風高原）
      else if (s.what === "ophand") k = st.players[other(p)].hand.length;
      else if (s.what === "allcores") { const q2 = s.who === "op" ? other(p) : p, pl = st.players[q2]; k = pl.field.reduce((a, fc) => a + totalCores(st, q2, fc), 0) + pl.cores.trash + pl.cores.reserve + (["trash", "reserve"].includes(pl.soul) ? 1 : 0); }  // フィールド・トラッシュ・リザーブのコアの合計
      else if (s.what === "per") k = perCount(st, p, s.cnt, A);
      else if (s.what === "drawn") k = ctx.drawn || 0;
      else if (s.what === "evN") k = ctx.evN || 0;
      else if (s.what === "famShare") { let fa0 = null; try { const at = cardAt(st, (ctx.sel || [])[0]); fa0 = face(at[2].no, at[2].side || "A"); } catch (e) {} k = fa0 ? st.players[p].field.filter(x => isSpK(face(x.no, x.side).kind) && (face(x.no, x.side).families || []).some(y => (fa0.families || []).includes(y))).length : 0; }  // 選んだスピリットと同じ系統を持つ自分のスピリットの数（そのスピリットも数える・推定。2期 フレンドリーパワー）
      else if (s.what === "funsaiGot") { const L = st.funsaiLast; k = L && L.turn === st.turn && L.src === A.src ? L.nos.length : 0; }  // この【粉砕】で破棄した枚数（2期 鍛冶王サイク・ブロス）
      else if (s.what === "funsaiKind") { const L = st.funsaiLast; k = L && L.turn === st.turn && L.src === A.src ? L.nos.filter(no => face(no).kind === s.kind).length : 0; }  // アムブローズ
      else if (s.what === "funsaiN") { const me = st.players[p].field.find(x => x.uid === A.src); k = me ? level(st, p, me) + staticActive(st, p, me).filter(([x]) => x.op === "flag" && x.k === "funsaiPlus" && x.tgt === "self").reduce((a, [x]) => a + x.v, 0) + ruleFlags(st, p, "funsaiPlus").reduce((a, x) => a + x.v, 0) : 0; }  // ランドルフ
      else if (s.what === "tiredDiff") { const t = q => st.players[q].field.filter(x => isSpK(face(x.no, x.side).kind) && x.state !== "up").length; k = Math.max(0, t(p) - t(other(p))); }  // セイムタイアード
      else if (s.what === "selGone") k = (ctx.sel || []).filter(u => { try { return cardAt(st, u)[1] !== "field"; } catch (e) { return true; } }).length;  // この効果で場を離れた数
      else if (s.what === "seljinari") k = (ctx.sel || []).reduce((a, u) => { try { const at = cardAt(st, u), mm = (face(at[2].no, at[2].side || "A").effect || "").match(/【地鳴：(\d+)】/); return a + (mm ? +mm[1] : 0); } catch (e) { return a; } }, 0);
      ctx.mult = Math.floor(k / s.per); A.pc++; continue;
    }
    if (s.op === "hsel") {  // 自分の手札から選ぶ
      const hp = s.who === "op" ? other(p) : p, pl = st.players[hp], srcName = face(A.no, A.side).name;  // who op：相手の手札を見て選ぶ（2期 関将龍皇ドラグロン）
      const cands = pl.hand.filter(c => { const fa = handFace(st, hp, face(c.no));
        if (s.type && fa.kind !== s.type) return false;
        if (s.f.costLeTrash && fa.cost > pl.cores.trash + (pl.soul === "trash" ? 1 : 0)) return false;  // ディバインウィンド
        if (s.timing && !fa.abilities.some(a => a.kind === "magic" && a.timing.includes(s.timing))) return false;
        if (s.f.notSameName && fa.name === srcName) return false;
        if (cardOk(st, p, null, fa, s.f)) return true;
        const nx = steps[A.pc + 1];  // 「自分が【Fチェンジ】を発揮する時、〜なら、コストNにできる」
        if (nx && nx.via === "fchange") for (const a of fa.abilities) for (const x of a.kind === "static" ? a.steps : []) if (x.op === "fchangeCost" && condOk(st, p, x.c, null) && cardOk(st, p, null, Object.assign({}, fa, {cost: x.set}), s.f)) return true;
        return false; }).map(c => c.uid);
      if (!cands.length) { ctx.sel = []; ctx.did = false; A.pc++; continue; }
      if (s.nSel0Cores) { let k = 0; try { const [q, , fc] = cardAt(st, (ctx.sel0 || [])[0]); k = totalCores(st, q, fc); } catch (e) {} s = Object.assign({}, s, {n: Math.min(s.n, k)}); }  // ダンスマカブル：そのスピリットのコアの数まで
      if (s.nOpSp) s = Object.assign({}, s, {n: Math.min(s.n, st.players[other(p)].field.filter(x => isSpK(face(x.no, x.side).kind)).length)});  // ケツァルカトル：相手のスピリットの数まで
      if (s.nReserve) s = Object.assign({}, s, {n: Math.min(s.n, Math.floor(pl.cores.reserve / s.nReserve))});  // セラフィー：払える数まで
      if (s.n <= 0) { ctx.sel = []; ctx.did = false; A.pc++; continue; }
      if (!s.upto && cands.length <= s.n) { ctx.sel = cands; ctx.did = true; A.pc++; if (s.reveal) log(st, p, "手札を見せた：" + cands.map(u => cname(st, u)).join("・")); continue; }
      prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：${ab.text}`.slice(0, 200) + `（手札から${s.n}枚${s.upto ? "まで" : ""}）`, cands, n: s.n, upto: !!s.upto, goal: "help",
        what: "hand", cards: cands.map(u => ({uid: u, no: pl.hand.find(x => x.uid === u).no}))});
      return "wait";
    }
    if (s.op === "num") {  // 「コアを好きなだけ置く」：個数を選ぶ
      const from = s.from === "self" ? st.players[p].field.find(x => x.uid === A.src) : s.from === "reserve" ? {cores: st.players[p].cores.reserve} : st.players[p].field.find(x => (ctx.sel || []).includes(x.uid));
      const k = from ? Math.min(s.max, from.cores) : 0, lo = s.min || 0;
      if (!k || !(ctx.sel || []).length && s.from === "reserve" && !s.self) { ctx.num = 0; A.pc++; continue; }
      if (k === lo) { ctx.num = k; A.pc++; continue; }
      const keep1 = s.from === "self" ? 1 : 0, cands = []; for (let i = k; i >= lo; i--) cands.push(`コア${i}個`);
      if (s.from === "reserve") cands.reverse();  // 相手役は少なく置く
      if (keep1 && k > 1) cands.unshift(cands.splice(1, 1)[0]);  // 相手役は「1個残す」を先に
      prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：置くコアの数を選ぶ`, cands, n: 1, upto: false, goal: "help", what: "num"});
      return "wait";
    }
    if (s.op === "choice") {  // 「Aか、Bを指定する」で数が違う：どちらにするか選ぶ
      prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：${s.q}`, cands: [s.a, s.b], n: 1, upto: false, goal: "help", what: "pick1"});
      return "wait";
    }
    if (s.op === "note") {  // 読めない文：ここだけ手動で処理してもらい、完了で続きへ
      A.pc++; A.note = true;
      prompt(st, p, "window", {reason: `${face(A.no, A.side).name}：「${s.text}」はここだけ手動で処理して、完了を押す（残りは自動）`});
      return "wait";
    }
    if (s.op === "ask" || (s.op === "alt" && !s.c)) {  // 読めない条件：本人に聞く
      prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：「${s.q}」を満たしている？`, cands: ["yes"], n: 1, upto: true, goal: "help", what: "yesno", ask: true});
      return "wait";
    }
    if (s.op === "alt") { if (condOk(st, p, s.c, A.src, A)) A.patch = s.patch; A.pc++; continue; }
    if (s.op === "keepColor") {  // 1期 プレシオス・ケンドラゴス：お互い、自分のフィールドの色を1色選び、それ以外の色のものを破壊する
      const kc = ctx.kc = ctx.kc || {};
      for (const q of [p, other(p)]) {
        if (q in kc) continue;
        const cnt = {}; for (const fc of st.players[q].field) { const fa = face(fc.no, fc.side); if (fa.kind !== s.kind) continue; for (const ch of new Set(attrOf(st, q, fc, fa))) if (COLORS.includes(ch)) cnt[ch] = (cnt[ch] || 0) + 1; }
        const cands = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a]);
        if (cands.length <= 1) { kc[q] = cands[0] || null; continue; }
        prompt(st, q, "choose", {reason: `${face(A.no, A.side).name}：残す${s.kind === "spirit" ? "スピリット" : "ネクサス"}の色を1色選ぶ（ほかの色は破壊される）`, cands, n: 1, upto: false, goal: "help", what: "color"});
        return "wait";
      }
      let k = 0;
      for (const q of [p, other(p)]) for (const fc of st.players[q].field.slice()) { const fa = face(fc.no, fc.side);
        if (fa.kind !== s.kind || (kc[q] && attrOf(st, q, fc, fa).includes(kc[q]))) continue;
        if (fa.kind === "nexus" && nexusSafe(st, q, fc, p)) continue; if (destroyCard(st, p, fc.uid)) k++; }
      ctx.did = k > 0; A.pc++; flushPend(st); ruleProcess(st); if (st.winner) return "done"; continue;
    }
    if (s.op === "pickfam") {  // 1期 音鳥クルーク：好きな系統1つ（自分のカードの効果に書かれた系統を先に）
      const cnt = {}, pl = st.players[p];
      for (const c of s.fieldTapped ? pl.field.filter(x => x.state !== "up" && isSpK(face(x.no, x.side).kind)) : pl.hand.concat(pl.field, pl.deck, pl.trash)) { const fa = face(c.no, c.side || "A");
        if (s.fieldTapped) { for (const x of fa.families || []) cnt[x] = (cnt[x] || 0) + 1; continue; }
        for (const m of (fa.effect || "").matchAll(/系統[:：]「([^」]+)」/g)) cnt[m[1]] = (cnt[m[1]] || 0) + 5;
        for (const x of fa.families || []) cnt[x] = (cnt[x] || 0) + 1; }
      const cands = s.only ? s.only.slice() : Object.keys(cnt).filter(x => !(s.from || []).includes(x)).sort((a, b) => cnt[b] - cnt[a]).slice(0, 12);  // only：この中から選ぶ（2期 神獣ハクタク「想獣か獣頭を選び」）
      if (!cands.length) { A.pc = steps.length; break; }
      prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：与える系統を1つ選ぶ（選ばなくてもよい）`, cands, n: 1, upto: true, goal: "help", what: "pick1"});
      return "wait";
    }
    if (s.op === "mill" && !ctx.millAsked && s.n !== "lv" && face(A.no, A.side).kind === "spirit" && ruleFlags(st, other(p), "millNeg").length && st.players[other(p)].cores.life > 0) {  // 部品 millNeg：【粉砕】以外の相手のスピリットの効果で自分のデッキが破棄されるとき、ライフのコア1個をリザーブに置いて無効にできる（2期 鳳翼の聖剣）
      ctx.millAsked = true; const X = other(p);
      prompt(st, X, "choose", {reason: `${face(A.no, A.side).name} の効果でデッキが破棄される：ライフのコア1個をリザーブに置いて、その効果を無効にする？`, cands: ["yes"], n: 1, upto: true, goal: "help", what: "yesno", millNegQ: X});
      return "wait";
    }
    if (s.op === "sel" && s.all && s.who === "any" && !ctx.sideAsked && (abilityOf(A.no, A.side, A.ab) || {}).kind === "magic" && !A.inline && ruleFlags(st, st.active, "magicSide").length) {  // 1期 封印された魔導書：お互いを対象としたマジックの効果は、対象を相手のみ／自分のみに変えられる
      ctx.sideAsked = true; const X = st.active, harm = goalOf(steps, A.pc) === "harm";
      prompt(st, X, "choose", {reason: `封印された魔導書：${face(A.no, A.side).name} の効果の対象を変える？（相手のみ／自分のみ）`, cands: harm ? ["相手のみ", "お互い", "自分のみ"] : ["自分のみ", "お互い", "相手のみ"], n: 1, upto: false, goal: "help", what: "pick1", sideQ: X});
      return "wait";
    }
    if (s.op === "sel") {
      let cands = selCands(st, p, s, A);
      if (ctx.side && s.all && s.who === "any") cands = cands.filter(u => { const q = cardAt(st, u)[0]; return ctx.side.v === "お互い" || (ctx.side.v === "相手のみ" ? q !== ctx.side.X : q === ctx.side.X); });
      if (s.add) { ctx.selKeep = (ctx.sel || []).slice(); cands = cands.filter(u => !ctx.selKeep.includes(u)); }
      const keep = s.add ? ctx.selKeep : [];
      if (s.nPlus) { const d = ruleFlags(st, p, s.nPlus).reduce((a, r) => a + (r.v || 0), 0); if (d) s = Object.assign({}, s, {n: s.n + d}); }  // nPlus：決まり（rule）の数だけ増やす（2期 ゲラン准将「【暴風】の指定体数を+1」）
      if (s.chooserMe && ruleFlags(st, p, s.chooserMe).length) s = Object.assign({}, s, {chooser: "me"});
      if (s.nSpDiff) { const k = q2 => st.players[q2].field.filter(x => isSpK(face(x.no, x.side).kind)).length; s = Object.assign({}, s, {n: Math.max(0, k(other(p)) - k(p))}); if (!s.n) { ctx.sel = []; ctx.did = false; A.pc++; continue; } }  // nSpDiff：相手のスピリットが自分と同じ体数になるまで（2期 ジャッジメントフレア）
      if (s.sum && typeof s.sum.max === "string") { const mx = s.sum.max === "sel0Cost" ? (ctx.sel0 || []).reduce((a, u) => { try { const at = cardAt(st, u); return a + (face(at[2].no, at[2].side || "A").cost || 0); } catch (e) { return a; } }, 0) : s.sum.max === "killBp" ? ((st.lastBpKill || {}).lose || {}).bp || 0 : 0; s = Object.assign({}, s, {sum: Object.assign({}, s.sum, {max: mx})}); }  // sum.max：sel0Cost（控えたカードのコスト）・killBp（BP比べで破壊したスピリットのBP）  // chooserMe：決まりがあれば自分で選ぶ（2期 ワールウィンド・緑翼の大樹）
      if (s.all || (!s.upto && cands.length <= s.n)) { ctx.sel = keep.concat(cands); ctx.did = ctx.sel.length > 0; if (!s.all) { payMeisai(st, p, A, cands); redirectSel(st, p, A); discardGuardQ(st, p, A); } A.pc++; continue; }
      if (!cands.length) { ctx.sel = keep; ctx.did = keep.length > 0; A.pc++; continue; }
      if (s.sum) A.sum = s.sum; else delete A.sum;
      const chooser = s.chooser === "op" ? other(p) : p;
      prompt(st, chooser, "choose", {reason: `${face(A.no, A.side).name}：${ab.text}`, cands, n: s.n, upto: !!s.upto,
        goal: goalOf(steps, A.pc), what: "field"});
      return "wait";
    }
    if (s.op === "pick") {
      const cands = pickCands(st, p, s, ctx, A);
      if (s.auto) { const top = ctx.open[0]; if (top && cands.includes(top)) pickMove(st, p, [top], s.to, ctx); A.pc++; continue; }
      if (!cands.length) { ctx.did = false; A.pc++; continue; }
      if (cands.length <= s.n) { pickMove(st, p, cands, s.to, ctx); A.pc++; continue; }
      prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：オープンしたカードから${s.n}枚選ぶ`, cands, n: s.n, upto: !!s.upto, goal: "help",
        what: "open", to: s.to, cards: cands.map(u => ({uid: u, no: st.players[p].deck.find(x => x.uid === u).no}))});
      return "wait";
    }
    if (s.op === "tenshouAlt") {  // 【転召】：指定したスピリットが「疲労させればコアを置いたものとして扱う」を持つなら聞く
      const fc = st.players[p].field.find(x => x.uid === (ctx.sel || [])[0]);
      { const me = st.players[p].field.find(x => x.uid === A.src); if (me && fc) { me.tenshouFrom = face(fc.no, fc.side).name; me.tenshouFromNo = [fc.no, fc.side]; } }  // 条件 tenshou_from 用
      if (fc && !A.tenshouEv) { A.tenshouEv = true; fireEvent(st, "tenshou_target", {owner: p, card: fc, by: p}); flushPend(st, true); }  // 出来事 tenshou_target：【転召】の対象になった（2期 天使オリフィア・獣司祭ガーネス）
      if (fc && fc.state === "up" && hasState(st, p, fc, "tenshouTap")) {
        prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：【転召】${cnameFc(fc)} を疲労させて、コアを置いたものとして扱う？`, cands: ["yes"], n: 1, upto: true, goal: "help", what: "yesno"});
        return "wait";
      }
      A.pc++; continue;
    }
    if (s.op === "may") {  // 「〜できる」：使うか聞く
      prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：${s.what}？`, cands: ["yes"], n: 1, upto: true, goal: "help", what: "yesno"});
      return "wait";
    }
    if (s.op === "tsel") {  // 自分のトラッシュのカードを選ぶ
      const pl = st.players[p];
      const cands = pl.trash.filter(c => { const fa = face(c.no); if (s.f && s.f.ctxColor && ctx.color && !(fa.attributes || "").includes(ctx.color)) return false; return (!s.type || fa.kind === s.type) && (!s.types || s.types.includes(fa.kind)) && (!s.fromMilled || (ctx.milled || []).includes(c.uid)) && cardOk(st, p, null, fa, s.f || {}); }).map(c => c.uid);
      if (!cands.length) { ctx.sel = []; ctx.did = false; A.pc++; continue; }
      if (!s.upto && cands.length <= s.n) { ctx.sel = cands; ctx.did = true; A.pc++; continue; }
      prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：トラッシュから${s.sum ? `コスト合計${s.sum.max}まで` : s.n + "枚"}選ぶ`, cands, n: s.n, upto: !!s.upto, goal: "help",
        what: "trash", cards: cands.map(u => ({uid: u, no: pl.trash.find(x => x.uid === u).no}))});
      return "wait";
    }
    if (s.op === "hand") {  // 手札から選んでデッキの下へ（who: op なら相手が自分の手札から）
      const hp = s.who === "op" ? other(p) : p, pl = st.players[hp], cands = pl.hand.map(c => c.uid);
      if (s.reduceIf && condOk(st, p, s.reduceIf.c, A.src)) s = Object.assign({}, s, {n: Math.max(0, s.n - s.reduceIf.d)});
      if (s.until != null) s = Object.assign({}, s, {n: Math.max(0, pl.hand.length - s.until)});  // 初年度「手札がN枚になるように破棄」
      if (s.until != null && !s.n) { ctx.sel = []; A.pc++; continue; }
      if (!s.upto && cands.length <= s.n) { handMove(st, hp, cands, s.to); ctx.sel = cands.slice(); A.pc++; continue; }
      if (!cands.length) { ctx.sel = []; A.pc++; continue; }
      if (s.random) { const pick = cands.slice().sort(() => Math.random() - 0.5).slice(0, s.n); handMove(st, hp, pick, s.to); ctx.sel = pick; A.pc++; continue; }
      prompt(st, hp, "choose", {reason: `${face(A.no, A.side).name}：手札${s.n}枚${s.upto ? "まで" : ""}を${s.to === "trash" ? "破棄する" : "デッキの下に戻す"}`, cands, n: s.n, upto: !!s.upto, goal: "help",
        what: "hand", cards: pl.hand.map(c => ({uid: c.uid, no: c.no}))});
      return "wait";
    }
    if (s.op === "if") { A.pc += condOk(st, p, s.c, A.src, A) ? 1 : 1 + s.skip; continue; }
    if (s.op === "pickcolor") {  // 「色1色を指定できる」：次の手順の対象が持つ色を、多い順に候補にする
      const nx = steps[A.pc + 1], cnt = {};
      for (const u of nx && nx.op === "sel" ? selCands(st, p, nx, A) : []) { const [q, , fc] = cardAt(st, u); for (const y of symsOf(fc, st)) for (const ch of y) if (COLORS.includes(ch)) cnt[ch] = (cnt[ch] || 0) + 1; }
      const cands = s.cands ? s.cands.slice().sort((a, b) => st.players[p].trash.filter(c => (face(c.no).attributes || "").includes(b) && face(c.no).kind === "magic").length - st.players[p].trash.filter(c => (face(c.no).attributes || "").includes(a) && face(c.no).kind === "magic").length) : s.all6 ? [...COLORS] : Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a]);
      if (!cands.length) { A.pc = steps.length; break; }
      if (s.cands && cands.length) { prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：色を1色選ぶ`, cands, n: 1, upto: false, goal: "help", what: "color"}); return "wait"; }
      prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：色を1色選ぶ（選ばなくてもよい）`, cands, n: 1, upto: true, goal: "harm", what: "color"});
      return "wait";
    }
    if (s.op === "selev") { ctx.sel = ctx.ev ? [ctx.ev] : []; ctx.did = ctx.sel.length > 0; A.pc++; continue; }
    if (s.op === "selSrc") { ctx.sel = [A.src]; ctx.did = true; A.pc++; continue; }  // 部品：このカード（トラッシュ・手札にあっても）を対象にする（【不死】でトラッシュのこのカードを召喚）
    if (s.op === "useMark") { const U = st.usesT = st.usesT || {}, k = `${A.src}#${s.key}`; if (!U[k] || U[k].turn !== st.turn) U[k] = {turn: st.turn, n: 0}; U[k].n++; A.pc++; continue; }  // 部品：uses_lt で数える回数を1足す
    if (s.op === "mark") { for (const u of ctx.sel || []) { const c = st.players.p1.field.concat(st.players.p2.field).find(x => x.uid === u); if (c) (c.marks = c.marks || {})[s.k] = st.turn; } A.pc++; continue; }  // 部品：対象に「このターン〜された」の印（f.marked で絞る）
    if (s.op === "ifdid") { if (!ctx.did) { A.pc = steps.length; break; } A.pc++; continue; }
    if (s.op === "token" && !ctx.tokStop) {  // リザーブのコアが足りなければ、自分の場のカードのコアを持ってきて出せる（2026-12-07 ユーザー指示）
      const no = Object.keys(CARDS).find(k => { const fa = face(k); return fa.kind === "token" && fa.name === s.name; });
      const lv1 = no && face(no).levels.length ? Math.min(...face(no).levels.map(x => x[1])) : 0, pl = st.players[p];
      const cands = pl.field.filter(fc => fc.cores > 0).map(fc => fc.uid);
      if (lv1 && pl.cores.reserve < lv1 * s.n && cands.length) {
        prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：トークン「${s.name}」に置くコアが、リザーブにあと${lv1 * s.n - pl.cores.reserve}個足りない。コアを1個取るカードを選ぶ（選ばなければ、今あるコアの分だけ出す）`,
          cands, n: 1, upto: true, goal: "help", what: "field"});
        return "wait";
      }
    }
    if (s.op === "summon" && !s.free && !ctx.sumStop && ctx.sel && ctx.sel.length) {  // 効果での召喚のコスト：リザーブが足りなければ場のカードのコアからも払える（2026-12-07 ユーザー指示「操霊が不発。リザーブ以外でも払える」）
      const pl = st.players[p], souryou = !A.inline && (abilityOf(A.no, A.side, A.ab) || {}).kw === "操霊";
      let need = 0, nm = [];
      for (const u of ctx.sel) {
        let at; try { at = cardAt(st, u); } catch (e) { continue; }
        if (at[1] === "field") continue;
        const fa = face(at[2].no), lv1 = fa.kind === "nexus" || !fa.levels.length ? 0 : Math.max(1, Math.min(...fa.levels.map(x => x[1])));
        need += payCost(st, p, at[2].no, "A", [], {via: souryou ? "souryou" : null})[0] + lv1; nm.push(fa.name);
      }
      const cands = pl.field.filter(fc => fc.cores > 0 && !ctx.sel.includes(fc.uid)).map(fc => fc.uid);
      if (need > pl.cores.reserve && cands.length) {
        prompt(st, p, "choose", {reason: `${nm.join("・")}の${s.how || "召喚"}に払うコアが、リザーブにあと${need - pl.cores.reserve}個足りない。コアを1個取るカードを選ぶ（選ばなければ${s.how || "召喚"}しない）`,
          cands, n: 1, upto: true, goal: "help", what: "field"});
        return "wait";
      }
    }
    delete ctx.tokStop; delete ctx.sumStop;
    const fx0 = st.fxN || 0, log0 = st.log.length;
    execStep(st, p, s, A);
    if (A.fxPending && ((st.fxN || 0) > fx0 || st.log.length > log0)) effFx(st, A, ab, p, fx0);
    A.pc++;
    if (s.pre && s.op === "act" && !ctx.did) { log(st, p, `${face(A.no, A.side).name}：コストを払えなかったので効果は使われない`); A.pc = steps.length; break; }
    if (s.op === "bp" || s.op === "summon" || s.op === "addcore" || s.op === "rmcore") checkBpReach(st);
    ruleProcess(st);
    if (st.winner) return "done";
  }
  if (ctx.open.length) restToBottom(st, p, ctx);
  st.players[p].peek = [];
  return "done";
}
// 「【グリーンウェーブ】を持つ自分の効果でコストを支払う時、このネクサスを疲労できる」：使えるネクサス
function payHelper(st, p, A) {
  const src = face(A.no, A.side);
  for (const c of st.players[p].field) if (c.state === "up") for (const [s] of staticActive(st, p, c))
    if (s.op === "flag" && s.k === "payHelp" && cardOk(st, p, null, src, s.f || {})) return c;
  return null;
}
// 【迷彩：N】：相手のスピリットの効果で指定するとき N コスト払う（払えないものは候補から外してある）
function payMeisai(st, p, A, uids) {
  if (face(A.no, A.side).kind !== "spirit") return;
  const pl = st.players[p];
  for (const u of uids) {
    let at; try { at = cardAt(st, u); } catch (e) { continue; }
    if (at[0] === p || at[1] !== "field") continue;
    const v = Math.min(stateVal(st, at[0], at[2], "meisai"), pl.cores.reserve);
    if (v) { pl.cores.reserve -= v; pl.cores.trash += v; log(st, p, `【迷彩】${cnameFc(at[2])} を指定するのに${v}コスト支払った`); }
  }
}
function pickMove(st, p, uids, to, ctx) {
  const pl = st.players[p];
  if (to === "sel") { ctx.sel = uids.slice(); ctx.did = uids.length > 0; return; }  // このあと召喚・配置する
  if (to === "trash") ctx.picked = uids.slice();
  for (const u of uids) {
    const c = pl.deck.find(x => x.uid === u); if (!c) continue;
    pl.deck = pl.deck.filter(x => x.uid !== u);
    pl[to === "trash" ? "trash" : "hand"].push(c);
    if (to !== "trash") pl.revealed.push(u);
    log(st, p, `（自動）${face(c.no).name} を${to === "trash" ? "破棄" : "手札に加えた"}`); fx(st, to === "trash" ? "mill" : "add", p, [c]);
  }
  if (to !== "trash" && uids.length && ctx.srcKind) handAdded(st, p, uids.length, {ctx});
  ctx.open = ctx.open.filter(u => !uids.includes(u));
  ctx.did = uids.length > 0;
}
function handMove(st, p, uids, to) {
  const pl = st.players[p], got = pl.hand.filter(c => uids.includes(c.uid));
  pl.hand = pl.hand.filter(c => !uids.includes(c.uid));
  if (to === "trash") { pl.trash.push(...got); if (got.length) log(st, p, `（自動）手札${got.length}枚を破棄した`); for (const c of got) fireEvent(st, "hand_discarded", {owner: p, card: c, by: st.effBy || p, srcKind: st.effSrc && st.effSrc.kind}); return; }  // 出来事 hand_discarded：手札から破棄された（2期 忍者サルトベ）
  pl.deck.push(...got);
  if (got.length) log(st, p, `（自動）手札${got.length}枚をデッキの下に戻した`);
}
function restToBottom(st, p, ctx) {
  const pl = st.players[p], rest = pl.deck.filter(c => ctx.open.includes(c.uid));
  pl.deck = pl.deck.filter(c => !ctx.open.includes(c.uid)).concat(rest);
  if (rest.length) log(st, p, `（自動）残り${rest.length}枚をデッキの下に戻した`);
  ctx.open = [];
}
// 1期 アルカナソルジャー・サンク／プリンセス・スノーホワイト：相手のマジックの対象にこのスピリットが含まれたら、対象をこのスピリットだけにする（持ち主は必ずそうする・推定）
// 部品 redirectSel：v = {f: 見張る対象の条件（無ければこのカード自身）, kinds: 付け替える効果の種類（既定はマジック）}
function discardGuardQ(st, p, A) {  // 相手のスピリットの効果で選ばれた、discardGuard を持つ自分のスピリットを控える
  if (!A || face(A.no, A.side).kind !== "spirit") return;
  const q = other(p), us = (A.ctx.sel || []).filter(u => { try { const [w, z, fc] = cardAt(st, u); return w === q && z === "field" && groupFlags(st, q, fc, "discardGuard").length > 0; } catch (e) { return false; } });
  if (us.length && st.players[q].hand.length) A.ctx.dgQ = (A.ctx.dgQ || []).concat(us);
}
function redirectSel(st, p, A) {
  const kind = A.inline ? "spirit" : (abilityOf(A.no, A.side, A.ab) || {}).kind === "magic" ? "magic" : face(A.no, A.side).kind;
  const sel = A.ctx.sel || []; if (!sel.length) return;
  const q = other(p);
  for (const c of st.players[q].field) {
    const fl = (fxOf(c, "redirectSel").map(x => x.v || {})).concat(staticActive(st, q, c).filter(([s]) => s.op === "flag" && s.k === "redirectSel" && s.tgt === "self").map(([s]) => s.v || {}));
    for (const v of fl) {
      if (!(v.kinds || ["magic"]).includes(kind)) continue;
      const hit = v.f ? sel.some(u => { try { const at = cardAt(st, u); return at[0] === q && at[1] === "field" && at[2].uid !== c.uid && cardOk(st, q, at[2], face(at[2].no, at[2].side), v.f); } catch (e) { return false; } })
        : sel.length >= 2 && sel.includes(c.uid);
      if (!hit || (sel.length === 1 && sel[0] === c.uid)) continue;
      log(st, q, `${cnameFc(c)}：相手の効果の対象をこのスピリットだけにした`); A.ctx.sel = [c.uid]; return;
    }
  }
}
// 1期 ニーベルングリング・ドラゴンズラッシュ：BP比べで相手のスピリットだけを破壊した時
function bpWinHooks(st, w, win, lose) {
  if (!win || !st.players[w].field.includes(win)) return;
  if (hasFx(win, "bpWinUntap") && win.state !== "up") { win.state = "up"; log(st, w, `${cnameFc(win)} は効果で回復した`); }
  if (hasFx(win, "bpWinFam")) { const fams = face(lose.no, lose.side).families || [];
    for (const fc of st.players[other(w)].field.slice()) if (isSpK(face(fc.no, fc.side).kind) && (face(fc.no, fc.side).families || []).some(x => fams.includes(x))) destroyCard(st, w, fc.uid); }
}
// 1期 犬人マードック・英雄の喪失：効果で手札にカードが加えられた（効果のドローも含める・推定）
// 出来事 cores_added：効果でコアがフィールド（スピリット・ネクサス）かリザーブに置かれた（n 個・srcColor：効果のカードの色。2期 蠢く地下墓地）
function coresAdded(st, owner, n, A, by) { if (A && A.no) fireEvent(st, "cores_added", {owner, n, srcColor: face(A.no, A.side).attributes || "", srcKind: face(A.no, A.side).kind, by}); }
function handAdded(st, p, n, A) { fireEvent(st, "hand_added", {owner: p, n, srcKind: (A && A.ctx && A.ctx.srcKind) || (A && A.no ? face(A.no, A.side).kind : null), srcColor: A && A.no ? face(A.no, A.side).attributes || "" : "", by: p}); }
// 1期 ポム・音鳥クルーク：手札のカードに系統を与える
function handFace(st, p, fa) {
  const add = ruleFlags(st, p, "handFamAs").map(s => s.v).concat(ruleFlags(st, p, "famGive").filter(r => (fa.families || []).some(x => r.from.includes(x))).map(r => r.v));
  return add.length && isSpK(fa.kind) ? Object.assign({}, fa, {families: (fa.families || []).concat(add)}) : fa;
}
// 1期 鏡の回廊 Lv2：相手がマジックの効果を使用したとき、その効果を無効にする（ターンに1回・ネクサスのコア2個をボイドへ）
// 部品 magicNegate：colors（その色のマジックだけ）・pay（tapSelf＝このスピリットを疲労させて：2期【氷壁】／既定＝ネクサスのコア2個をボイドへ・ターンに1回）
function magicNegator(st, p, mf) {
  const q = other(p);
  for (const fc of st.players[q].field) for (const [s] of staticActive(st, q, fc)) {
    if (s.op !== "flag" || s.k !== "magicNegate") continue;
    if (s.colors && !(mf && [...(mf.attributes || "")].some(ch => s.colors.includes(ch)))) continue;
    if (s.pay === "tapSelf") { if (fc.state === "up") return {fc, s}; const nx = ruleFlags(st, q, "negateTapNexus").length && st.players[q].field.find(x => face(x.no, x.side).kind === "nexus" && x.state === "up"); if (nx) return {fc, s, payFc: nx}; continue; }  // negateTapNexus：かわりに自分のネクサスを疲労させて使える（2期 ノルンの泉）
    if (s.pay === "selfBottom") return {fc, s};  // 無効にして、このネクサスをデッキの下に（2期 魔法監視塔）
    if ((st.used || {})[`neg:${fc.uid}`] !== st.turn) return {fc, s};
  }
  return null;
}
// 1期 スクルディア：「このスピリットが疲労状態で自分のフィールドにいる間、指定されたスピリットは回復できない」
function untapBlocked(st, fc) {
  if (!fc.noUntapBy) return false;
  for (const pl of Object.values(st.players)) { const s = pl.field.find(x => x.uid === fc.noUntapBy); if (s && s.state !== "up") return true; }
  delete fc.noUntapBy; return false;
}
// 1期：相手のスピリットのコアを合計 n 個取る（取る側が選ぶ：コアの少ないものから消滅させる）
function bpSum(st, uids) { let d = 0; for (const u of uids || []) { try { const [q, z, fc] = cardAt(st, u); if (z === "field") d += bp(st, q, fc); } catch (e) {} } return d; }
const attackEnded = st => (st.turnRules || []).some(r => r.turn === st.turn && r.k === "attackEnd");  // 部品 turnRule attackEnd：このターンのアタックステップを（今のバトルの後で）終える
function execStep(st, p, s, A) {
  const ctx = A.ctx, q = other(p);
  if (s.mult) { const k = ctx.mult || 0; s = Object.assign({}, s, {n: s.n != null ? s.n * k : s.n, d: s.d != null ? s.d * k : s.d}, s.op === "flag" && typeof s.v === "number" ? {v: s.v * k} : {}); }  // flag の v も掛ける（2期 オリハルコン・ゴレム）
  const tg = () => (s.tgt === "self" || s.to === "self" ? [A.src] : s.tgt === "sel0" ? (ctx.sel0 || []) : ctx.sel).map(u => { try { const [who, z, c] = cardAt(st, u); return z === "field" ? [who, c] : null; } catch (e) { return null; } }).filter(Boolean);
  let n = 0;
  if (s.op === "act" && ["bounce", "deck_bottom", "deck_top", "remove", "discard"].includes(s.what)) {  // トラッシュなど場の外のカード（破壊時の「このスピリットを手札に戻す」も）
    for (const u of s.tgt === "self" ? [A.src] : ctx.sel) {
      let at; try { at = cardAt(st, u); } catch (e) { continue; }
      if (at[1] === "field") continue;
      const zone = {bounce: "hand", deck_bottom: "deck_bottom", deck_top: "deck_top", remove: "removed", discard: "trash"}[s.what];
      moveCard(st, u, zone); log(st, at[0], `${face(at[2].no).name}：${ZONE_JA[at[1]] || at[1]} → ${ZONE_JA[zone]}`); fx(st, "move", at[0], [at[2]], {from: at[1], to: zone}); n++;
      if (at[1] === "hand" && zone === "trash") fireEvent(st, "hand_discarded", {owner: at[0], card: at[2], by: p, srcKind: A.inline ? "spirit" : face(A.no, A.side).kind});
    }
  }
  switch (s.op) {
    case "act":
      if (s.what === "bounce" && s.tgt === "sel") for (const u of ctx.sel || []) {  // トラッシュのカードを手札に戻す（破棄・破壊されたカード）
        let at; try { at = cardAt(st, u); } catch (e) { continue; }
        if (at[1] === "trash" && ruleFlags(st, at[0], "noTrashToHand").length) { log(st, at[0], "トラッシュからカードを手札に加えられない"); continue; }  // 部品 noTrashToHand（2期 鎖縛の武舞台）
        if (at[1] === "trash") { moveCard(st, u, "hand"); log(st, at[0], `${face(at[2].no, at[2].side || "A").name} をトラッシュから手札に戻した`); fx(st, "move", at[0], [at[2]], {from: "trash", to: "hand"}); n++; handAdded(st, at[0], 1, A); }
      }
      for (const [who, fc] of tg()) {
        const nm = cnameFc(fc);
        if (s.what === "destroy") { if (s.ifBpMax != null && bp(st, who, fc) > s.ifBpMax) continue; if (nexusSafe(st, who, fc, p)) continue;
          const copy = Object.assign({}, fc); if (destroyCard(st, p, fc.uid)) { n++; if ((A.fxLater && A.fxLater.kw === "呪撃") || (!A.inline && abKw(abilityOf(A.no, A.side, A.ab)) === "呪撃")) fireEvent(st, "cursed_kill", {owner: who, card: copy, by: p}); } }  // 1期 魔影街「【呪撃】によって破壊された」
        else if (["bounce", "deck_bottom", "deck_top", "remove"].includes(s.what)) {
          if (s.ifBpMax != null && bp(st, who, fc) > s.ifBpMax) continue;
          if (s.what === "bounce" && who !== p && hasState(st, who, fc, "noOpBounce")) { log(st, who, `${nm} は相手の効果では手札に戻らない`); continue; }  // 部品 noOpBounce（2期 恐竜姫ジュラ・タルタルガー）
          const zone = {bounce: "hand", deck_bottom: "deck_bottom", deck_top: "deck_top", remove: "removed"}[s.what];
          leaveField(st, who, fc.uid, zone); log(st, who, `${nm} を${{hand: "手札に戻した", deck_bottom: "デッキの下に戻した", deck_top: "デッキの上に戻した", removed: "除外した"}[zone]}`); n++;
          if (zone === "hand") fireEvent(st, "bounced", {owner: who, card: fc, by: p, effect: true});  // 出来事 bounced：手札に戻った（2期 紅玉の火山弾）
        } else if (s.what === "discard") { /* 場のカードには無い */ } else {
          const to = s.what === "tapOrHeavy" ? (fc.state === "up" ? "tapped" : "heavy") : {tap: "tapped", heavy: "heavy", untap: "up"}[s.what];
          if (s.cost && fc.state !== "up") continue;
          if (to === "up" && untapBlocked(st, fc)) { log(st, who, `${nm} は効果で回復できない`); continue; }
          if (to === "up" && ruleFlags(st, who, "noFxUntap").some(r => (r.kinds || []).includes(A.inline ? "spirit" : face(A.no, A.side).kind))) { log(st, who, `${nm} はネクサス/マジックの効果では回復しない`); continue; }  // 部品 noFxUntap（2期 鮫人サンゴジョー）
          if (to !== "up" && face(fc.no, fc.side).kind === "nexus" && ruleFlags(st, who, "nexusNoTap").length) { log(st, who, `${nm} は疲労させることができない`); continue; }  // 部品 nexusNoTap（2期 花の宮殿）
          if (to !== "up" && who !== p && hasState(st, who, fc, "noOpTap")) { log(st, who, `${nm} は相手の効果では疲労しない`); continue; }  // 初年度
          const was = fc.state; fc.state = to; log(st, who, `${nm} を${{tapped: "疲労", heavy: "重疲労", up: "回復"}[to]}させた`); n++;
          if (to === "up" && was !== "up") fireEvent(st, "untapped", {owner: who, card: fc, by: p});
          if (to !== "up" && was === "up") fireEvent(st, "tapped", {owner: who, card: fc, by: p, effect: true, src: st.effSrc});
          if (to === "heavy" && was !== "heavy") fireEvent(st, "heavied", {owner: who, card: fc, by: p, effect: true});
        }
      }
      ctx.did = n > 0; break;
    case "bp":
      for (const [who, fc] of tg()) {
        const d = s.dBpOf ? bpSum(st, s.dBpOf === "sel0" ? ctx.sel0 : ctx.sel) : s.each ? s.d * measureOf(st, who, fc, s.each) : s.d;  // 部品 each：カードごとに数えて掛ける／dBpOf：控えた（選んだ）カードの BP の合計
        if (!d && (s.each || s.dBpOf)) continue;
        if (s.dur === "battle" && st.battle) fc.bp_battle = (fc.bp_battle || 0) + d; else fc.bp_mod = (fc.bp_mod || 0) + d;
        log(st, who, `${cnameFc(fc)} BP${d >= 0 ? "+" : ""}${d} → ${bp(st, who, fc)}`); n++;
        { const mk = face(A.no, A.side).kind === "magic";  // 初年度「このスピリットを対象としたBPを+するマジックの効果が使用されたとき」
          if (s.d > 0 && (A.flash || mk)) fireEvent(st, "bp_up", {owner: who, card: fc, by: p, flash: !!A.flash, magicFace: mk ? face(A.no, A.side) : null}); }
        if (bp(st, who, fc) <= 0 && face(fc.no, fc.side).levels.length) { /* BP0 でも破壊はしない（「なら破壊する」は別の手順） */ }
      }
      ctx.did = n > 0; break;
    case "rmcore": {
      let left = s.n;  // total：「それらのコア合計N個」
      for (const [who, fc] of tg()) {
        if (s.total && left <= 0) break;
        const pl = st.players[who], total = totalCores(st, who, fc);
        let want = s.until != null ? Math.max(0, total - s.until) : s.total ? left : s.n;
        if (s.lvDown) { const L = level(st, who, fc), lower = levelsOf(fc).filter(x => x[0] < L).sort((a, b) => b[0] - a[0])[0]; if (!lower) continue; want = Math.max(0, total - lower[1]); }  // 部品 lvDown：1つ下のLvコストと同じになるように（2期 レベルドレイン）
        if (who !== p && hasState(st, who, fc, "noOpCoreMove")) { log(st, who, `${cnameFc(fc)} のコアは相手の効果では動かない`); continue; }
        if (battling(st, fc) && ruleFlags(st, p, "battleNoRm").length) { log(st, who, `${cnameFc(fc)} はバトル中なので、コアを取り除けない`); continue; }  // 初年度 茨の決戦地
        if (st.battle && st.battle.blocker === fc.uid) { const at = st.players[st.battle.player].field.find(x => x.uid === st.battle.attacker); if (at && hasState(st, st.battle.player, at, "blockerNoRm")) { log(st, who, `${cnameFc(fc)} はブロックしているので、コアを取り除けない`); continue; } }  // 部品 blockerNoRm（2期 密林の勇者皇ヴォルザ）
        if ((who !== p && hasState(st, who, fc, "coreFloor")) || hasState(st, who, fc, "coreFloorAll") || s.floor1) want = Math.min(want, Math.max(0, total - 1));
        if (hasState(st, who, fc, "coreFloorLv1")) want = Math.min(want, Math.max(0, total - lv1Cost(fc)));  // 部品 coreFloorLv1：コアの数は Lv1 コストより少なくならない（2期 聖なる柱状彫刻・翡翠の社）
        if (s.to === "reserve" && want > 0) { const pl2 = ruleFlags(st, p, "rmPlus").reduce((a, x) => a + x.v, 0); if (pl2) { want += pl2; log(st, who, `リザーブに置かれるコアを+${pl2}個`); } }  // 初年度 チャウー
        const normal = Math.min(want, fc.cores); fc.cores -= normal; want -= normal;
        let soul = false;
        if (want > 0 && !s.keepSoul && pl.soul === fc.uid) { soul = true; pl.soul = s.to === "void" ? null : s.to; }
        if (s.to !== "void") pl.cores[s.to] += normal;
        const got = normal + (soul ? 1 : 0);
        if (got) fxCoreTap(st, who, fc);
        if (got) { log(st, who, `${cnameFc(fc)} のコア${got}個を${{reserve: "リザーブ", trash: "トラッシュ", void: "ボイド"}[s.to]}へ（残り${totalCores(st, who, fc)}）`); n++;
          if (who !== p && s.to !== "void" && isSpK(face(fc.no, fc.side).kind)) fireEvent(st, "core_removed", {owner: who, card: fc, by: p, n: got}); }  // 1期 極光の大地
        left -= got;
      }}
      ctx.did = n > 0; break;
    case "addcore": {
      const pl = st.players[p];
      if (s.to === "self" || s.to === "sel") {
        for (const [who, fc] of (s.total ? tg().slice(0, 1) : tg())) {
          let k = s.n;
          if (s.toLv != null) { const c2 = (levelsOf(fc).find(x => x[0] === s.toLv) || [])[1]; k = c2 == null ? 0 : Math.max(0, c2 - totalCores(st, who, fc)); }  // 部品 toLv：そのLvになる数だけ置く
          if (s.from === "trash") { k = Math.min(k, pl.cores.trash); pl.cores.trash -= k; }
          if (k) k += corePlus(st, who, fc);
          fc.cores += k; if (k) { log(st, who, `${cnameFc(fc)} にコア${k}個を置いた`); n++; coresAdded(st, who, k, A, p); }
        }
        if (s.to === "self" && !tg().length) { /* もうフィールドに無い */ }
      } else {
        let k = s.nKill === "cores" ? ((st.lastBpKill || {}).lose || {}).cores || 0 : s.n;
        if (s.untilN != null) k = Math.max(0, s.untilN - pl.cores[s.to] - (pl.soul === s.to ? 1 : 0));  // 部品 untilN：そのゾーンのコアが N 個になるまで（2期 ジークヴルム・ノヴァ「ライフが5になるように」）
        if (s.from === "trash") { k = Math.min(k, pl.cores.trash); pl.cores.trash -= k; }
        pl.cores[s.to] += k; if (k && s.to === "reserve") coresAdded(st, p, k, A, p); if (k) { log(st, p, `${s.from === "trash" ? "トラッシュ" : "ボイド"}からコア${k}個を${{reserve: "リザーブ", trash: "トラッシュ", life: "ライフ"}[s.to]}へ`); n++; if (s.to === "life") fireEvent(st, "life_up", {owner: p, by: p, kw: A.inline ? (A.fxLater || {}).kw || "" : abKw(abilityOf(A.no, A.side, A.ab))}); }  // kw：どのキーワード効果で置いたか（2期 天駆ける方舟「【聖命】の効果で」）
      }
      ctx.did = n > 0; break;
    }
    case "draw": { if (s.who === "op") { draw(st, other(p), s.n); break; } let k = s.until != null ? Math.max(0, s.until - st.players[p].hand.length) : s.n;
      if (k > 0 && ["spirit", "magic"].includes(face(A.no, A.side).kind) && ruleFlags(st, p, "drawDouble").length) { k *= 2; log(st, p, "封印された魔導書：ドローの枚数を2倍"); }  // 1期
      const got = k > 0 ? draw(st, p, k) : 0; ctx.drawn = got; ctx.did = got > 0; if (got) handAdded(st, p, got, A); break; }
    case "flag":
      if (s.k === "symLose" && !ctx.color) { ctx.did = false; break; }
      for (const [who, fc] of tg()) {
        if (s.selF && !cardOk(st, who, fc, face(fc.no, fc.side), s.selF, true)) continue;  // selF：対象のうち合うものだけ（2期 キャバルリー）
        const dur = s.dur === "static" ? (st.battle ? "battle" : "turn") : s.dur === "battle" && !st.battle ? "turn" : s.dur;  // 誘発で付く「このスピリットは〜」はそのバトル中
        (fc.fx = fc.fx || []).push({k: s.k, v: s.k === "symLose" || s.v === "$color" ? ctx.color : s.k === "unblockBy" ? s.by : s.v, dur, by: p, ...(s.kws ? {kws: s.kws} : {})});
        log(st, who, `${cnameFc(fc)}：${FX_JA[s.k] || s.k}${s.k === "sym" ? s.v : s.k === "lvAs" ? s.v : ""}（${s.dur === "battle" ? "このバトル中" : "このターン中"}）`); n++;
      }
      ctx.did = n > 0; break;
    case "summon": {
      const out = [];
      for (const u of ctx.sel) {
        let at; try { at = cardAt(st, u); } catch (e) { continue; }
        if (at[1] === "field") continue;
        const fa = face(at[2].no), lv1 = fa.kind === "nexus" || !fa.levels.length ? 0 : Math.max(1, Math.min(...fa.levels.map(x => x[1])));
        const souryou = !A.inline && (abilityOf(A.no, A.side, A.ab) || {}).kw === "操霊";
        let cost = 0;
        if (!s.free) {  // 「コストを支払わずに」と書いていない召喚・配置はコストを払う（リザーブから）
          cost = payCost(st, p, at[2].no, "A", [], {via: souryou ? "souryou" : null})[0];
          if (st.players[p].cores.reserve < cost + lv1) { log(st, p, `${fa.name}：コスト${cost}とコア${lv1}個をリザーブから払えないので${s.how || "召喚"}できない`); continue; }
          st.players[p].cores.reserve -= cost; st.players[p].cores.trash += cost;
        }
        const k = Math.min(lv1, st.players[p].cores.reserve);
        moveCard(st, u, "field", p, {reserve: k});
        ctx.open = ctx.open.filter(x => x !== u);
        const fc = st.players[p].field.find(x => x.uid === u); if (s.via) fc.via = s.via;
        if (s.skipKw) fc.skipKw = s.skipKw;  // 部品 summon skipKw：「【転召】を発揮したものとして」その能力を出さない
        if (souryou) { fc.via = "souryou"; fc.viaTurn = st.turn; }
        log(st, p, `（自動）${fa.name} を${s.how || "召喚"}（${s.free ? "コストを支払わずに" : "コスト" + cost + "を支払い"}・コア${k}個）`); out.push(fc); n++;
      }
      for (const fc of out) { if (!s.noTrig) fire(st, face(fc.no).kind === "nexus" ? "place" : "summon", p, fc); if (face(fc.no).kind === "spirit") fireEvent(st, "summoned", {owner: p, card: fc, by: p}); }
      ctx.did = n > 0; break;
    }
    case "token": {
      const no = Object.keys(CARDS).find(k => { const fa = face(k); return fa.kind === "token" && fa.name === s.name; });
      if (!no) { log(st, p, `トークン「${s.name}」のカードが無い`); ctx.did = false; break; }
      const fa = face(no), lv1 = fa.levels.length ? Math.min(...fa.levels.map(x => x[1])) : 0;
      for (let i = 0; i < s.n; i++) {
        const k = Math.min(lv1, st.players[p].cores.reserve);
        if (lv1 && !k) { log(st, p, "リザーブのコアが無いので、トークンを出せない"); break; }
        const fc = {uid: newUid(st), no, side: "A", state: "up", cores: 0, bp_mod: 0, owner: p};
        st.players[p].field.push(fc); placeCores(st, p, fc, {reserve: k});
        log(st, p, `（自動）トークン「${s.name}」を出した（コア${k}個）`); n++;  // 11-4（召喚ではない）
      }
      ctx.did = n > 0; break;
    }
    case "copyMagic": {  // 部品 copyMagic：このステップで相手が直前に使ったマジックの効果を、自分が使ったものとしてもう一度（同じ名前のマジックは写せない。2期 マジックミラー）
      const ml = (st.magicLog || []).filter(x => x.uid !== A.src), lm = ml[ml.length - 1], me = face(A.no, A.side);  // このマジックより前に使われた最後のマジック
      if (!lm || lm.p === p || lm.turn !== st.turn || lm.step !== st.step || face(lm.no, lm.side).name === me.name) { log(st, p, "写せるマジックが無い"); ctx.did = false; break; }
      const fa = face(lm.no, lm.side), mab = fa.abilities.find(a => a.kind === "magic" && a.timing.includes(lm.flash ? "flash" : "main")) || fa.abilities.find(a => a.kind === "magic");
      if (mab && mab.steps) { queueAbility(st, p, {uid: A.src, no: lm.no, side: lm.side}, mab, "（写し）"); st.windows.splice(1, 0, ...st.pend); st.pend = []; }
      else st.windows.splice(1, 0, {player: p, reason: `マジック ${fa.name} の効果を処理（手動。終わったら完了）`});
      log(st, p, `${fa.name} の効果をもう一度発揮する`); ctx.did = true; break;
    }
    case "usemagic": {
      const pl = st.players[p];
      for (const u of ctx.sel) {
        const c = pl.hand.find(x => x.uid === u) || pl.trash.find(x => x.uid === u); if (!c) continue;  // トラッシュのマジックも「手札にあるときと同様に」使える（2期 堕天使ミカファール）
        const fa = face(c.no), mab = fa.abilities.find(a => a.kind === "magic" && a.timing.includes(s.timing));
        pl.hand = pl.hand.filter(x => x.uid !== u); pl.trash = pl.trash.filter(x => x.uid !== u); pl.trash.push(c);
        log(st, p, `（自動）${fa.name} の${s.timing === "flash" ? "フラッシュ" : "メイン"}効果をコストを支払わずに使用`);
        if (/【魔述】/.test((A.inline || abilityOf(A.no, A.side, A.ab) || {}).line || "")) st.majutsu = {uid: c.uid, turn: st.turn};  // 「【魔述】でこのカードを使用していたなら」用
        if (mab && mab.steps) { for (let k = 0; k < (s.twice ? 2 : 1); k++) queueAbility(st, p, c, mab, k ? "もう1度" : ""); st.windows.splice(1, 0, ...st.pend); st.pend = []; }  // twice：同じ効果をもう1度（2期 大天使イスフィール）
        else st.windows.splice(1, 0, {player: p, reason: `マジック ${fa.name} の効果を処理（手動。終わったら完了）`});
        n++;
      }
      ctx.did = n > 0; break;
    }
    case "delay": {
      const uids = s.tgt === "self" ? [A.src] : ctx.sel.slice();
      st.delayed = st.delayed || [];
      for (const u of uids) st.delayed.push({ev: s.ev, p, uid: u, free: !!s.free, dur: s.dur, steps: s.steps, no: A.no, side: A.side, text: s.text || "", srcUid: A.src, srcText: (abilityOf(A.no, A.side, A.ab) || A.inline || {}).text || "", srcKw: abKw(abilityOf(A.no, A.side, A.ab))});
      ctx.did = uids.length > 0; break;
    }
    case "movecore": {
      const pl = st.players[p], me = pl.field.find(x => x.uid === A.src), want = s.n === "num" ? (ctx.num || 0) : s.n;
      const pairs = s.from === "sel" ? (ctx.sel || []).map(u => { try { const [who, z, c] = cardAt(st, u); return z === "field" ? [who, c] : null; } catch (e) { return null; } }).filter(Boolean) : tg();
      if (s.from === "reserve") { for (const [who, fc] of tg()) { if (who !== p) continue; const k = Math.min(want, pl.cores.reserve); pl.cores.reserve -= k; fc.cores += k + (k ? corePlus(st, p, fc) : 0); if (k) { log(st, p, `リザーブのコア${k}個を ${cnameFc(fc)} へ`); n++; } } ctx.did = n > 0; break; }
      for (const [who, fc] of pairs) {
        if (!me || who !== p) continue;
        const [from, to] = s.from === "sel" ? [fc, me] : [me, fc];
        const k = Math.min(want, from.cores); from.cores -= k; to.cores += k + (k ? corePlus(st, p, to) : 0); if (k) { log(st, p, `${cnameFc(from)} のコア${k}個を ${cnameFc(to)} へ`); n++; }
      }
      if (n) ruleProcess(st);
      ctx.did = n > 0; break;
    }
    case "soulmove": {  // 「自分のソウルコアをトラッシュに置く」「自分のフィールド/トラッシュのソウルコアを、このスピリットに置ける」
      const pl = st.players[p];
      if (s.to === "trash") { if (pl.soul && pl.soul !== "trash" && pl.soul !== "life" && pl.soul !== "void") { pl.soul = "trash"; log(st, p, "ソウルコアをトラッシュへ"); n++; ruleProcess(st); } }
      else { const me = pl.field.find(x => x.uid === A.src); if (me && pl.soul && pl.soul !== me.uid && (pl.soul === "trash" || pl.field.some(x => x.uid === pl.soul))) { pl.soul = me.uid; log(st, p, `ソウルコアを ${cnameFc(me)} へ`); n++; ruleProcess(st); } }
      ctx.did = n > 0; break;
    }
    case "handall": {
      const pl = st.players[p], hand = pl.hand.slice();
      if (s.to === "reveal") { log(st, p, "手札を見せた：" + (hand.map(c => face(c.no).name).join("・") || "なし")); ctx.sel = hand.map(c => c.uid); ctx.did = true; break; }
      if (s.reveal) log(st, p, "手札を見せた：" + (hand.map(c => face(c.no).name).join("・") || "なし"));
      for (const c of hand) moveCard(st, c.uid, s.to);
      log(st, p, `手札すべて（${hand.length}枚）を${s.to === "trash" ? "破棄" : "デッキの下へ"}`); if (s.to === "trash" && hand.length) fx(st, "discard", p, hand); ctx.sel = hand.map(c => c.uid); ctx.did = hand.length > 0; break;
    }
    case "lifeguard": {  // 「自分のライフは〜のアタックでは減らない／それから1しか減らされない」
      st.lifeGuard = (st.lifeGuard || []).filter(g => g.turn === st.turn); st.lifeGuard.push({p, f: s.f || null, uids: s.tgt === "sel" ? ctx.sel.slice() : null, max: s.max || 0, turn: st.turn, bn: s.dur === "battle" ? battleNo(st) : null});
      log(st, p, s.max ? `このターン中、ライフはそれから${s.max}しか減らない` : "ライフは条件に合う相手のアタックでは減らない"); ctx.did = true; break;
    }
    case "soulto": {
      const pl = st.players[p], t = tg().find(([who]) => who === p);
      if (t && pl.soul === "trash") { pl.soul = t[1].uid; log(st, p, `ソウルコアを ${cnameFc(t[1])} へ`); n++; }
      ctx.did = n > 0; break;
    }
    case "life": {
      const lq = s.who === "me" ? p : q, pl = st.players[lq], hit = Math.min(s.n, pl.cores.life);  // who me：自分のライフのコアを置く（2期 太陽石の神殿）
      pl.cores.life -= hit; if (s.to !== "void") pl.cores[s.to] += hit;
      log(st, lq, `ライフ -${hit}（効果。残り ${pl.cores.life + (pl.soul === "life" ? 1 : 0)}）`); ctx.did = hit > 0;
      if (hit) fireEvent(st, "life_lost", {owner: lq, by: p});
      break;
    }
    case "mill": {
      if (ctx.millNeg) { ctx.millNeg = false; ctx.did = false; break; }  // millNeg で無効にした
      let k = s.n === "killCost" ? (((st.lastBpKill || {}).lose || {}).cost || 0) : s.n === "selCost" ? (ctx.sel || []).reduce((a, u) => { try { return a + (face(cardAt(st, u)[2].no).cost || 0); } catch (e) { return a; } }, 0) : s.n;  // selCost：対象のコストの合計（2期 アレクサンダー）  // n killCost：BP比べで破壊したスピリットのコストと同じ枚数（2期 名誉ある御前試合）
      const funsai = k === "lv";
      if (k === "lv") { const me = st.players[p].field.find(x => x.uid === A.src); k = me ? level(st, p, me) : 0;
        // 枚数を足すカード（自身の［LvN］・崩壊する戦線など）を、【粉砕】のカットインより前に光らせる（2026-12-08 ユーザー指示）
        const srcs = [];
        for (const x of [p, other(p)]) for (const c of st.players[x].field) for (const [f] of staticActive(st, x, c)) {
          if (f.op !== "flag" || f.k !== "funsaiPlus") continue;
          if (f.tgt === "self" ? c !== me : (f.tgt !== "rule" || ((f.who || "me") === "me") !== (x === p))) continue;
          const ab2 = face(c.no, c.side).abilities.find(b => (b.statics || b.steps || []).includes(f));
          const v2 = f.vSym ? fieldSymbols(st, x).filter(y => y[0].includes(f.vSym)).length : f.v;  // vSym：自分のその色のシンボル1つにつき+1（2期 オリハルコン・ゴレム）
          if (v2) srcs.push({x, c, v: v2, text: ab2 ? ab2.text : `【粉砕】の枚数 +${v2}`});
        }
        if (me) for (const x of fxOf(me, "funsaiPlus")) if (x.v) srcs.push({x: p, c: me, v: x.v, text: `【粉砕】の枚数 +${x.v}`});  // 効果で付いた funsaiPlus（2期 オリハルコン・ゴレム）
        for (const r of st.turnRules || []) if (r.turn === st.turn && r.k === "funsaiPlus" && r.p === p) { let c0; try { c0 = cardAt(st, r.src)[2]; } catch (e) { c0 = null; } srcs.push({x: p, c: c0 || {uid: r.src, no: r.no, side: r.side}, v: r.v, text: r.text || `【粉砕】の枚数 +${r.v}`}); }  // turnRule funsaiPlus（2期 デモリッシュ）
        const plus = srcs.reduce((a, o) => a + o.v, 0);
        if (plus) {
          for (const o of srcs) fx(st, "effect", o.x, [{uid: o.c.uid, no: o.c.no, side: o.c.side}], {text: o.text.replace(/\n/g, " ").slice(0, 90), kw: ""});
          if (A.fxPending) effFx(st, A, A.inline || abilityOf(A.no, A.side, A.ab), p);
          k += plus; log(st, p, `【粉砕】の枚数 +${plus}（` + srcs.map(o => cnameFc(o.c)).join("・") + "）"); } }
      const kw = !A.inline && (abilityOf(A.no, A.side, A.ab) || {}).kw === "地鳴";
      if (kw) { let plus = 0; for (const c of st.players[p].field) for (const [x] of staticActive(st, p, c)) if (x.op === "flag" && x.k === "jinariPlus") plus += x.v; if (plus) { k += plus; log(st, p, `【地鳴】の枚数 +${plus}`); } }
      if (s.cap != null) { const cp = s.cap + ruleFlags(st, p, "millCapPlus").filter(() => isSpK(face(A.no, A.side).kind)).reduce((a, r) => a + (r.v || 0), 0); if (k > cp) { log(st, p, `（上限${cp}枚）`); k = cp; } }  // 部品 mill cap：（上限N枚）／決まり millCapPlus：自分のスピリットの上限を+N（2期 ブロック・ゴレム・マキシマムブレイク）
      if (s.reduceBlocker && st.battle && st.battle.blocker) { const c = st.players[q].trash.find(x => x.uid === st.battle.blocker); if (c) k = Math.max(0, k - Math.floor(face(c.no).cost / s.reduceBlocker.per) * s.reduceBlocker.d); }
      if (q !== p) { const capO = ruleFlags(st, q, "millCap").filter(x => x.once); if (capO.length) { const v = Math.min(...capO.map(x => x.v)); if (k > v) { log(st, q, `効果で、一度に${v}枚までしか破棄されない`); k = v; } } }  // 部品 millCap once：1回の効果で破棄される枚数の上限
      if (q !== p) { const cap = ruleFlags(st, q, "millCap").filter(x => !x.once); if (cap.length) { const m = st.milledT = st.milledT && st.milledT.turn === st.turn ? st.milledT : {turn: st.turn}; const left = Math.max(0, Math.min(...cap.map(x => x.v)) - (m[q] || 0)); if (k > left) { log(st, q, `効果で、このターンにあと${left}枚しか破棄されない`); k = left; } m[q] = (m[q] || 0) + k; } }  // 初年度 侵されざる聖域
      if (k > 0 && ruleFlags(st, q, "noMill").length) { log(st, q, "効果で、デッキは破棄されない"); k = 0; }  // 部品 noMill：`who` のデッキは破棄されない（2期 ディスコンティニュー・鳳翼の聖剣）
      const pl = st.players[q], got = pl.deck.splice(0, k); pl.trash.push(...got);
      log(st, q, `デッキの上から${got.length}枚を破棄：` + got.map(c => face(c.no).name).join("・")); if (got.length) fx(st, "mill", q, got); ctx.did = got.length > 0;
      if (q !== p && got.length) {
        const tm = got.filter(c => face(c.no).kind === "magic" && ruleFlags(st, q, "millToTemoto").length);  // 部品 millToTemoto：相手の効果で破棄される自分のマジックは手元へ（2期 混迷する魔法実験場）
        if (tm.length) { pl.trash = pl.trash.filter(c => !tm.includes(c)); pl.hand.push(...tm); st.temoto = st.temoto || {}; st.temoto[q] = (st.temoto[q] || []).concat(tm.map(c => c.uid)); log(st, q, "手元に置いた（手札と同じように使える）：" + tm.map(c => face(c.no).name).join("・")); }
        const srcKind = face(A.no, A.side).kind;
        for (const c of got) if (pl.trash.includes(c)) fireEvent(st, "milled_self", {owner: q, card: c, by: p, srcKind});  // 出来事 milled_self：相手の効果でデッキから破棄された（トラッシュのそのカードの zone trash 効果が見る。2期 ランドマイン）
      }
      if (funsai) st.funsaiLast = {src: A.src, nos: got.map(c => c.no), turn: st.turn};  // 1期 アムブローズ・ジュード「【粉砕】で破棄したカードの中に」
      if (got.length && q !== p) fireEvent(st, "milled", {owner: q, n: got.length, by: p});  // 1期 アリゲイド「一度に5枚以上破棄したとき」
      if (kw && got.length) fireEvent(st, "jinari", {owner: p, by: p, srcUid: A.src, ex: got.some(c => face(c.no).symbols.some(y => y.endsWith("EX")))});
      if (funsai && got.length) for (const c of st.players[p].field) { const fl = staticActive(st, p, c).find(([x]) => x.op === "flag" && x.k === "funsaiCoreSelf"); if (!fl || (fl[0].v === "each" && c.uid !== A.src)) continue;
        const k2 = fl[0].v === "each" ? got.length : 1; c.cores += k2; log(st, p, `${cnameFc(c)}：【粉砕】で破棄したので、ボイドからコア${k2}個を置いた`); }  // 1期 バラン・バラン／v each：このスピリットの【粉砕】で破棄した枚数だけ（2期 鍛冶王サイク・ブロス）
      if (funsai && got.length) { const n2 = ruleFlags(st, p, "funsaiCore").reduce((a, x) => a + x.v, 0); if (n2) { st.players[p].cores.reserve += n2; log(st, p, `【粉砕】で破棄したので、ボイドからコア${n2}個をリザーブへ`); } }  // 初年度
      break;
    }
    case "open": {
      const pl = st.players[p], top = pl.deck.slice(0, s.n);
      ctx.open = top.map(c => c.uid); pl.peek = ctx.open.slice();
      log(st, p, `デッキの上から${top.length}枚をオープン：` + top.map(c => face(c.no).name).join("・")); if (top.length) fx(st, "open", p, top); ctx.did = top.length > 0; break;
    }
    case "rest":
      if (s.to === "trash") { const pl = st.players[p], got = pl.deck.filter(c => ctx.open.includes(c.uid)); pl.deck = pl.deck.filter(c => !ctx.open.includes(c.uid)); pl.trash.push(...got); ctx.open = []; if (got.length) { log(st, p, `（自動）残り${got.length}枚を破棄`); fx(st, "mill", p, got); } }
      else if (s.to === "deck_top") { const pl = st.players[p], got = pl.deck.filter(c => ctx.open.includes(c.uid)); pl.deck = got.concat(pl.deck.filter(c => !ctx.open.includes(c.uid))); if (got.length) log(st, p, `（自動）残り${got.length}枚をデッキの上に戻した`); ctx.open = []; }  // 部品 rest deck_top（2期 パラサウル「他のカードのときはデッキの上に戻す」）
      else restToBottom(st, p, ctx);
      break;
    case "pay": {
      const pl = st.players[p];
      { const h = s.to === "void" ? null : payHelper(st, p, A); if (h && s.n > 0) { h.state = "tapped"; log(st, p, `${cnameFc(h)} を疲労させて1コストを支払ったものとする`); s = Object.assign({}, s, {n: s.n - 1}); } }
      if (pl.cores.reserve < s.n) { log(st, p, `${s.n}コスト払えない：効果はここまで`); A.pc = 1e9; ctx.did = false; break; }
      pl.cores.reserve -= s.n; if (s.to === "void") { log(st, p, `リザーブのコア${s.n}個をボイドへ`); break; } pl.cores.trash += s.n; log(st, p, `${s.n}コスト支払った`); break;
    }
    case "symas": {
      for (const u of ctx.sel || []) { (st.symAs = st.symAs || {})[u] = {from: s.from, to: s.to, turn: st.turn, step: st.step}; log(st, p, `${cname(st, u)}：このステップ中、${s.from}シンボル1つを${s.to}シンボルとして扱う`); n++; }
      ctx.did = n > 0; break;
    }
    case "coreToVoid": {  // 初年度 ハンマドレイク「自分のフィールド上、またはトラッシュにあるコア1個をボイドに置く」：トラッシュ→リザーブ→コアの多いスピリットの順（推定）
      const pl = st.players[p];
      for (let i = 0; i < s.n; i++) {
        if (pl.cores.trash > 0) { pl.cores.trash--; log(st, p, "トラッシュのコア1個をボイドへ"); n++; continue; }
        if (pl.cores.reserve > 0) { pl.cores.reserve--; log(st, p, "リザーブのコア1個をボイドへ"); n++; continue; }
        const c = pl.field.filter(x => x.cores > 0).sort((a, b) => b.cores - a.cores)[0]; if (c) { c.cores--; log(st, p, `${cnameFc(c)} のコア1個をボイドへ`); n++; }
      }
      if (n) ruleProcess(st); ctx.did = n > 0; break;
    }
    case "turnTrig": (st.turnRules = (st.turnRules || []).filter(r => r.turn === st.turn)).push({k: "trig", ev: s.ev, steps: s.steps, text: s.text, p, turn: st.turn, src: A.src, no: A.no, side: A.side}); log(st, p, `このターン中：${s.text || "誘発を足した"}`); ctx.did = true; break;
    case "turnRule": if (JSON.stringify(s.r).includes('"$color"')) { if (!ctx.color) { ctx.did = false; break; } s = Object.assign({}, s, {r: JSON.parse(JSON.stringify(s.r).replace(/"\$color"/g, JSON.stringify(ctx.color)))}); }  // "$color"：直前の pickcolor で選んだ色（2期 サマーソルトターン）
      if (Object.values(s.r).includes("$fam") && !ctx.fam) { ctx.did = false; break; }
      if (Object.values(s.r).includes("$fam")) s = Object.assign({}, s, {r: Object.fromEntries(Object.entries(s.r).map(([k, v]) => [k, v === "$fam" ? ctx.fam : v]))});
      (st.turnRules = (st.turnRules || []).filter(r => r.turn === st.turn)).push(Object.assign({src: A.src, no: A.no, side: A.side, text: s.text}, s.r, {p, turn: st.turn})); log(st, p, `このターン中：${s.text || s.r.k}`); ctx.did = true; break;
    case "deadCoreMove": {  // 初年度「このスピリットのコアは、リザーブではなく、指定したスピリット1体の上に置かれる」（破壊時）
      const d = (st.deadCores || {})[s.of === "ev" ? ctx.ev : A.src], pl = st.players[p], to = tg().find(([w]) => w === p);  // of ev：出来事のカード（2期 神鳴る霊峰）
      if (d && to && (d.n > 0)) {
        const soul = d.soul && pl.soul === "reserve", k = Math.min(d.n - (soul ? 1 : 0), pl.cores.reserve);
        pl.cores.reserve -= k; to[1].cores += k; if (soul) pl.soul = to[1].uid; d.n = 0;
        log(st, p, `破壊されたスピリットのコア${k + (soul ? 1 : 0)}個を ${cnameFc(to[1])} へ`); n++;
      }
      ctx.did = n > 0; break;
    }
    case "selfback": {  // 「このスピリットを手札に戻せる」（破壊時ならトラッシュから）
      let at; try { at = cardAt(st, A.src); } catch (e) { at = null; }
      if (at && at[1] === "trash" && ruleFlags(st, at[0], "noTrashToHand").length) { log(st, at[0], "トラッシュからカードを手札に加えられない"); ctx.did = false; break; }
      if (at && at[1] === "trash") { moveCard(st, A.src, "hand"); log(st, p, `${face(A.no, A.side).name} を手札に戻した`); fx(st, "move", at[0], [at[2]], {from: "trash", to: "hand"}); n++; }
      else if (at && at[1] === "field") { leaveField(st, at[0], A.src, "hand"); log(st, p, `${face(A.no, A.side).name} を手札に戻した`); n++; }
      ctx.did = n > 0; break;
    }
    case "cancelfx": {  // 「破壊したそれの効果を発揮させない」
      const sel = ctx.sel || [], keep = w => !(w.auto && sel.includes(w.auto.src) && w.player !== p);
      const before = (st.pend || []).length + st.windows.length;
      st.pend = (st.pend || []).filter(keep); st.windows = st.windows.filter((w, i) => i === 0 || keep(w));
      if (before !== st.pend.length + st.windows.length) log(st, p, "破壊したスピリットの効果は発揮されない");
      ctx.did = true; break;
    }
    case "runkw": {  // 「このスピリットの【操霊】を発揮できる」
      if (s.of === "sel") {  // 「それの召喚時効果1つを発揮する」「それの【操霊】を発揮する」
        for (const u of ctx.sel || []) { let at; try { at = cardAt(st, u); } catch (e) { continue; } if (at[1] !== "field") continue;
          if (s.trig) { const lv = level(st, at[0], at[2]); for (const ab of face(at[2].no, at[2].side).abilities.filter(a => a.kind === "trigger" && a.steps && (a.trig || []).includes(s.trig) && lvOk(a, lv))) { queueAbility(st, at[0], at[2], Object.assign({}, ab, {once: false}), TRIG_JA[s.trig] || s.trig); n++; } st.windows.splice(1, 0, ...st.pend); st.pend = []; continue; }  // trig：その誘発効果を（起きていなくても）発揮させる（2期 女教皇リル・サキュバス）
          const ab = face(at[2].no, at[2].side).abilities.find(a => a.steps && (s.kw ? a.kw === s.kw : /『召喚時』/.test(a.line || "")));
          if (ab) { queueAbility(st, at[0], at[2], Object.assign({}, ab, {once: false}), s.kw ? "【" + s.kw + "】" : "召喚時効果"); st.windows.splice(1, 0, ...st.pend); st.pend = []; n++; } }
        ctx.did = n > 0; break;
      }
      for (const ab of face(A.no, A.side).abilities) if (ab.kw === s.kw && ab.steps) {
        queueAbility(st, p, {uid: A.src, no: A.no, side: A.side}, Object.assign({}, ab, {once: false}), "【" + s.kw + "】");
        st.windows.splice(1, 0, ...st.pend); st.pend = []; n++;
      }
      ctx.did = n > 0; break;
    }
    case "unblockEvBp": {  // このバトル中、自分のスピリットすべてはそのBP以下の相手のスピリットからブロックされない
      let v = null; try { const at = cardAt(st, ctx.ev); if (at[1] === "field") v = bp(st, at[0], at[2]); } catch (e) {}
      if (v == null) { ctx.did = false; break; }
      for (const fc of st.players[p].field) if (fights(fc)) (fc.fx = fc.fx || []).push({k: "unblockBy", v: {bpMax: v}, dur: st.battle ? "battle" : "turn"});
      log(st, p, `このバトル中、自分のスピリットすべては BP${v}以下の相手のスピリットからブロックされない`); ctx.did = true; break;
    }
    case "selfmillUntil": {  // 自分のデッキを上から、f に合うカードが出るまで破棄（上限 max 枚）。出たカードを対象に（2期 冥将アマイモン）
      const pl = st.players[p], got = []; let hit = null;
      while (pl.deck.length && got.length < (s.max || 99)) { const c = pl.deck.shift(); got.push(c); pl.trash.push(c); const fa = face(c.no); if ((!s.type || fa.kind === s.type) && cardOk(st, p, null, fa, s.f || {}, true)) { hit = c; break; } }
      ctx.milled = got.map(c => c.uid); st.milledCosts = got.map(c => face(c.no).cost); ctx.sel = hit ? [hit.uid] : [];
      log(st, p, `自分のデッキの上から${got.length}枚を破棄：` + got.map(c => face(c.no).name).join("・")); if (got.length) fx(st, "mill", p, got); ctx.did = !!hit; break;
    }
    case "selfmill": {
      const pl = st.players[p], got = pl.deck.splice(0, s.n); pl.trash.push(...got); ctx.milled = got.map(c => c.uid); st.milledCosts = got.map(c => face(c.no).cost);
      log(st, p, `自分のデッキの上から${got.length}枚を破棄：` + got.map(c => face(c.no).name).join("・")); if (got.length) fx(st, "mill", p, got); ctx.did = got.length > 0; break;
    }
    case "rsv2life": {
      const pl = st.players[p], k = Math.min(s.n, pl.cores.reserve);
      pl.cores.reserve -= k; pl.cores.life += k; ctx.did = k > 0;
      if (k) { log(st, p, `リザーブのコア${k}個をライフへ（ライフ ${pl.cores.life + (pl.soul === "life" ? 1 : 0)}）`); fireEvent(st, "life_up", {owner: p, by: p}); }
      break;
    }
    case "designate": {
      const u = ctx.sel[0];
      if (st.battle && st.battle.attacker === A.src && u && !st.battle.blocker) { st.battle.designated = u; log(st, p, `指定アタック：${cname(st, u)} にアタックする`); ctx.did = true; } else ctx.did = false;
      break;
    }
    case "rsvmove": {
      const pl = st.players[s.who === "op" ? other(p) : p], k = pl.cores.reserve;
      pl.cores.reserve = 0; pl.cores[s.to] += k; if (pl.soul === "reserve" && s.to === "trash") pl.soul = "trash";
      log(st, s.who === "op" ? other(p) : p, `リザーブのコア${k}個をトラッシュへ`); ctx.did = k > 0; break;
    }
    case "noflash": {  // このバトル終了時まで、相手はフラッシュタイミングで〜を使用できない
      if (st.battle) { const q = other(p), b = st.battle; b.noFlash = b.noFlash || {}; (b.noFlash[q] = b.noFlash[q] || []).push(s.what); log(st, p, `このバトル中、相手はフラッシュタイミングで${{all: "効果", hand: "手札のカード", magic: "マジック"}[s.what]}を使えない`); }
      break;
    }
    case "undraw": {  // 部品：「ドローしないことで」＝ドローステップで引いたカードをデッキの上に戻す（2期 常闇の聖堂）
      const d = st.drawStepCard, pl = st.players[p], c = d && d.p === p && d.turn === st.turn && pl.hand.find(x => x.uid === d.uid);
      if (c) { pl.hand = pl.hand.filter(x => x !== c); pl.deck.unshift(c); st.drawStepCard = null; log(st, p, "ドローしなかったものとして、引いたカードをデッキの上に戻した"); ctx.did = true; } else ctx.did = false;
      break;
    }
    case "selSave": ctx.sel0 = (ctx.sel || []).slice(); break;  // 部品：いまの対象を控える（「別の〜」・あとで使う）
    case "link":  // 部品：対象に、この効果の元のカードとの結び付きを付ける（noUntapBy：元が疲労中は回復しない／coresAs：元のコアの数として扱う）
      for (const [who, fc] of tg()) { fc[s.k] = A.src; log(st, who, `${cnameFc(fc)}：${s.text || s.k}`); n++; }
      ctx.did = n > 0; break;
    case "battleRule": if (st.battle) { st.battle[s.k] = s.v === undefined ? true : s.v; log(st, p, `このバトル：${s.text || s.k}`); ctx.did = true; } else ctx.did = false; break;  // 部品：そのバトルだけの決まり（lvCompare など）
    case "coreTake": {  // 部品：誰の（who）・どこの（from を順に）コアを n 個、どこへ（to）。場は pick の順に1個ずつ
      let total = 0;
      if (s.need) {  // 部品 coreTake need：「〜のコアN個を置くことで」N個そろわないなら置かず、効果はここまで（2期 マインドブレイク）
        const q0 = s.who === "op" ? other(p) : p, pl0 = st.players[q0];
        const have = s.from.reduce((t, z) => t + (z === "reserve" || z === "trash" ? pl0.cores[z] : pl0.field.filter(x => (z === "nexus" ? ["nexus"] : z === "fieldAll" ? ["spirit", "token", "nexus"] : ["spirit", "token"]).includes(face(x.no, x.side).kind)).reduce((u, x) => u + (s.keepSoul === false ? totalCores(st, q0, x) : x.cores), 0)), 0);
        if (have < s.n) { log(st, p, `コア${s.n}個を置けない：効果はここまで`); A.pc = 1e9; ctx.did = false; break; }
      }
      for (const q of s.who === "both" ? [p, other(p)] : [s.who === "op" ? other(p) : p]) {
        const pl = st.players[q]; let left = s.n === "evN" ? (ctx.evN || 0) : s.n, got = 0;
        for (const z of s.from) {
          if (left <= 0) break;
          if (z === "reserve" || z === "trash") { const t = Math.min(left, pl.cores[z]); pl.cores[z] -= t; if (s.to !== "void" && s.to !== z) pl.cores[s.to] += t; left -= t; got += t;
            if (t) log(st, q, `${{reserve: "リザーブ", trash: "トラッシュ"}[z]}のコア${t}個を${{reserve: "リザーブ", trash: "トラッシュ", void: "ボイド"}[s.to]}へ`); continue; }
          const kinds = z === "nexus" ? ["nexus"] : z === "fieldAll" ? ["spirit", "token", "nexus"] : ["spirit", "token"];
          while (left > 0) {
            const keepSoul = s.keepSoul != null ? s.keepSoul : q === p;
            const cand = pl.field.filter(x => kinds.includes(face(x.no, x.side).kind) && (keepSoul ? x.cores : totalCores(st, q, x)) > 0 && !(q !== p && hasState(st, q, x, "noOpCoreMove")));
            const key = x => s.pick === "few" ? totalCores(st, q, x) : s.pick === "most" ? -x.cores : -(totalCores(st, q, x) - lv1Cost(x));  // few：少ないものから／most：多いものから／既定：Lv1を保つのに要らないコアが多いものから（推定）
            const fc = cand.sort((a, b) => key(a) - key(b))[0]; if (!fc) break;
            const before = totalCores(st, q, fc), c0 = ctx.sel; ctx.sel = [fc.uid];
            execStep(st, p, {op: "rmcore", tgt: "sel", n: 1, to: s.to, keepSoul}, A); ctx.sel = c0;
            const d = before - (pl.field.includes(fc) ? totalCores(st, q, fc) : 0); if (!d) break; left -= d; got += d;
          }
        }
        total += got;
      }
      ruleProcess(st); ctx.mult = total; ctx.did = total > 0; break;
    }
    case "coreShift": {  // 部品：控えた対象（sel0）のコアを keep 個だけ残し、ほかを選んだ対象（sel）へ（同じフィールドどうし）
      let x, y; try { x = cardAt(st, (ctx.sel0 || [])[0]); y = cardAt(st, (ctx.sel || [])[0]); } catch (e) { ctx.did = false; break; }
      if (x[1] !== "field" || y[1] !== "field" || x[0] !== y[0]) { ctx.did = false; break; }
      const q2 = x[0], fa = x[2], fb = y[2], pl = st.players[q2];
      if (q2 !== p && hasState(st, q2, fa, "noOpCoreMove")) { log(st, q2, `${cnameFc(fa)} のコアは相手の効果では動かない`); ctx.did = false; break; }
      const tot = totalCores(st, q2, fa); let k = Math.max(0, tot - (s.keep || 0)); const k0 = k; if (!k) { ctx.did = false; break; }
      const nrm = Math.min(k, fa.cores); fa.cores -= nrm; fb.cores += nrm; k -= nrm; if (k > 0 && pl.soul === fa.uid) pl.soul = fb.uid;
      log(st, q2, `${cnameFc(fa)} のコア${k0}個を ${cnameFc(fb)} へ`); ctx.did = true; break;
    }
    case "coreSwap": {  // 部品：選んだ2体（同じフィールド）のコアすべてを入れ替える
      const [a, b] = (ctx.sel || []).map(u => { try { const x = cardAt(st, u); return x[1] === "field" ? x : null; } catch (e) { return null; } });
      if (!a || !b || a[0] !== b[0]) { ctx.did = false; break; }
      const pl = st.players[a[0]], t = a[2].cores; a[2].cores = b[2].cores; b[2].cores = t; if (pl.soul === a[2].uid) pl.soul = b[2].uid; else if (pl.soul === b[2].uid) pl.soul = a[2].uid;
      log(st, p, `${cnameFc(a[2])} と ${cnameFc(b[2])} のコアを入れ替えた`); ruleProcess(st); ctx.did = true; break;
    }
    case "toField": {  // 部品：トラッシュにある自分のカード（tgt:"ev" ＝出来事のカード／既定は選んだカード）をフィールドに置く（コア0個・召喚/配置ではない）
      for (const u of s.tgt === "ev" ? [ctx.ev] : (ctx.sel || [])) { let at; try { at = cardAt(st, u); } catch (e) { continue; } if (at[1] !== "trash" || at[0] !== p) continue;
        moveCard(st, u, "field", p, {reserve: 0}); log(st, p, `${face(at[2].no).name} をフィールドに戻した`); fx(st, "move", p, [at[2]], {from: "trash", to: "field"}); n++; }
      ctx.did = n > 0; break;
    }
    case "revive": {  // 部品：破壊されたスピリット（tgt:"ev"／既定はこのカード）を、破壊されたときのコアで回復状態で戻す（mode keep1：1個だけ残しほかはトラッシュ／void1：1個ボイド、ほかは残す）
      const u = s.tgt === "ev" ? ctx.ev : A.src, pl = st.players[p], c = pl.trash.find(x => x.uid === u), dc = (st.deadCores || {})[u];
      if (!c || !dc || !dc.n) { ctx.did = false; break; }
      const nn = dc.n, keep = s.mode === "keep1" ? 1 : s.mode === "all" ? nn : nn - 1;  // mode all：コアをそのまま戻す
      if (keep < 1 || pl.cores.reserve < nn - (dc.soul && pl.soul === "reserve" ? 1 : 0)) { log(st, p, `${face(c.no).name}：戻すのに使うコアが足りない`); ctx.did = false; break; }
      moveCard(st, u, "field", p, {reserve: keep}); if (s.tapped) { const f2 = pl.field.find(x => x.uid === u); if (f2) f2.state = "tapped"; }  // tapped：疲労状態で戻る（2026-12-09 トラッシュのカードの方を疲労にしていて、回復状態で戻っていた）
      const rest = nn - keep;
      if (s.mode === "keep1" || s.mode === "trash1") { const t = Math.min(rest, pl.cores.reserve); pl.cores.reserve -= t; pl.cores.trash += t; } else { pl.cores.reserve -= Math.min(rest, pl.cores.reserve); }  // trash1：1個だけトラッシュ、ほかは残す（2期 花の宮殿）
      delete st.deadCores[u];
      log(st, p, `${face(c.no).name} を${s.tapped ? "疲労" : "回復"}状態でフィールドに戻した（コア${keep}個）`); fx(st, "move", p, [c], {from: "trash", to: "field"}); ctx.did = true; break;
    }
    case "temoto": {  // 部品：手元（act put：選んだ手札を見せたまま手元に置く／discard：who の手元のカードすべてを破棄し、枚数を mult に）
      st.temoto = st.temoto || {};
      if (s.act === "put") { st.temoto[p] = (st.temoto[p] || []).concat(ctx.sel || []); if ((ctx.sel || []).length) log(st, p, "手元に置いた（手札と同じように使える）：" + ctx.sel.map(u => cname(st, u)).join("・")); ctx.did = (ctx.sel || []).length > 0; break; }
      const q2 = s.who === "op" ? other(p) : p, pl = st.players[q2], ids = (st.temoto[q2] || []).filter(u => pl.hand.some(c => c.uid === u));
      if (ids.length) { handMove(st, q2, ids, "trash"); st.temoto[q2] = []; } else log(st, p, "手元にカードが無い");
      ctx.mult = ids.length; ctx.did = ids.length > 0; break;
    }
    case "swapBattler": {  // 部品：バトルしている自分のスピリット（アタック中ならアタック、ブロック中ならブロック）を選んだスピリットに入れ替える
      const b = st.battle, u = s.tgt === "self" ? A.src : (ctx.sel || [])[0]; ctx.did = false; if (!b || !u) break;  // tgt self：このカードに入れ替える
      if (b.player === p && b.attacker) { log(st, p, `アタックしているスピリットを ${cname(st, u)} に入れ替えた`); b.attacker = u; ctx.did = true; }
      else if (b.player !== p && b.blocker) { log(st, p, `ブロックしているスピリットを ${cname(st, u)} に入れ替えた`); b.blocker = u; ctx.did = true; }
      break;
    }
    case "handGrant": {  // 部品：選んだ手札のカードに、このターンだけの使い方（k：flashSummon＝アタックステップのフラッシュで召喚できる）を足す
      for (const u of ctx.sel || []) { (st.handGrant = (st.handGrant || []).filter(g => g.turn === st.turn)).push({uid: u, k: s.k, turn: st.turn}); log(st, p, `このターン中、${cname(st, u)}：${s.text || s.k}`); n++; }
      ctx.did = n > 0; break;
    }
    case "endbattle": {
      if (st.battle && !st.battle.ended) { st.battle.ended = true; log(st, p, "効果でバトルを終了する"); ctx.did = true; } else ctx.did = false;
      break;
    }
    case "kouboh": {
      if (st.battle) { const b = st.battle; b.kouboh = b.kouboh || []; if (!b.kouboh.includes(p)) b.kouboh.push(p); log(st, p, "【光芒】このバトル終了時、このバトルで使ったマジックを手札に戻す"); ctx.did = true; } else ctx.did = false;
      break;
    }
    case "magicback": {
      const r = st.resolving;
      if (r && r.player === p) { r.toHand = true; log(st, p, `${face(r.card.no).name} は効果の後で手札に戻る`); ctx.did = true; } else ctx.did = false;
      break;
    }
    default: break;  // bpall（常時効果）など
  }
}
function actChoose(st, p, a) {
  if (st.prompt.what === "order") return actOrderPick(st, p, a);
  const pr = st.prompt, w = st.windows[0], A = w.auto, ab = A.inline || abilityOf(A.no, A.side, A.ab), s = ab.steps[A.pc];
  const pick = [...new Set(a.cards || [])];
  if (pick.some(u => !pr.cands.includes(u))) err("選べないカードが入っている");
  const need = Math.min(pr.n, pr.cands.length);
  if (pr.upto ? pick.length > pr.n : pick.length !== need) err(pr.upto ? `${pr.n}枚（体）まで選ぶ` : `${need}つ選ぶ`);
  if (pr.dgQ) {  // discardGuard の答え（今の手順より先に見る）
    if (pick.length) { handMove(st, pr.dgQ, [pick[0]], "trash"); A.ctx.sel = (A.ctx.sel || []).filter(u => u !== pr.dgT); log(st, pr.dgQ, `手札1枚を破棄して、${cname(st, pr.dgT)} はその効果を受けない`); }
    if (!nextWindow(st)) windowsDone(st); return;
  }
  if (s.op === "pick") pickMove(st, w.player, pick, s.to, A.ctx);
  else if (s.op === "hand") { handMove(st, s.who === "op" ? other(w.player) : w.player, pick, s.to); A.ctx.sel = pick.slice(); }
  else if (s.op === "may") { if (!pick.length) { A.pc = 1e9; log(st, p, "使わない"); } }
  else if (s.op === "tenshouAlt") { const fc = st.players[p].field.find(x => x.uid === (A.ctx.sel || [])[0]); if (pick.length && fc) { fc.state = "tapped"; log(st, p, `${cnameFc(fc)} を疲労させ、コアを置いたものとして扱った`); A.pc++; } }
  else if (s.op === "ask") { log(st, p, `「${s.q}」：${pick.length ? "満たしている" : "満たしていない"}`); if (!pick.length) A.pc += s.skip; }
  else if (s.op === "alt") { log(st, p, `「${s.q}」：${pick.length ? "満たしている" : "満たしていない"}`); if (pick.length) A.patch = s.patch; }
  else if (s.op === "choice") { log(st, p, `選んだ：${pick[0] || s.a}`); if (pick[0] === s.b) A.pc += s.skipA; }
  else if (s.op === "num") { A.ctx.num = pick.length ? parseInt(pick[0].replace(/\D/g, "")) : 0; }
  else if (s.op === "token") {  // トークンに置くコア：選んだカードから1個（リザーブを通して置く）
    if (!pick.length) A.ctx.tokStop = true;
    else { coreToReserve(st, pick[0]); log(st, p, `${cnameFc(cardAt(st, pick[0])[2])} のコア1個をトークンに使う`); ruleProcess(st); }
    if (!nextWindow(st)) windowsDone(st);
    return;
  }
  else if (s.op === "summon") {  // 召喚コストに使うコア：選んだカードから1個リザーブへ
    if (!pick.length) A.ctx.sumStop = true;
    else { coreToReserve(st, pick[0]); log(st, p, `${cnameFc(cardAt(st, pick[0])[2])} のコア1個を召喚のコストに使う`); ruleProcess(st); }
    if (!nextWindow(st)) windowsDone(st);
    return;
  }
  else if (s.op === "keepColor") { A.ctx.kc[p] = pick[0]; log(st, p, `残す色：${pick[0]}`); if (!nextWindow(st)) windowsDone(st); return; }
  else if (pr.millNegQ) { const pl = st.players[pr.millNegQ]; if (pick.length && pl.cores.life > 0) { pl.cores.life--; pl.cores.reserve++; A.ctx.millNeg = true; log(st, pr.millNegQ, "ライフのコア1個をリザーブに置いて、デッキを破棄する効果を無効にした"); fireEvent(st, "life_lost", {owner: pr.millNegQ, by: pr.millNegQ}); } if (!nextWindow(st)) windowsDone(st); return; }
  else if (pr.sideQ) { A.ctx.side = {X: pr.sideQ, v: pick[0]}; log(st, p, `封印された魔導書：対象は${pick[0]}`); if (!nextWindow(st)) windowsDone(st); return; }
  else if (s.op === "pickfam") { if (!pick.length) { A.pc = 1e9; log(st, p, "系統を与えない"); } else { A.ctx.fam = pick[0]; log(st, p, `系統：${pick[0]}`); } }
  else if (s.op === "pickcolor") { if (!pick.length) { A.pc = 1e9; log(st, p, "色を選ばない"); } else { A.ctx.color = pick[0]; log(st, p, `色：${pick[0]}`); } }
  else {
    let got = pick;
    if (s.op === "tsel" && s.sum) {  // 部品 tsel sum：トラッシュから「コスト合計N まで」選ぶ（2期 魔界七将ベルゼビート）
      let tot = 0; got = [];
      for (const u of pick) { const c = st.players[p].trash.find(x => x.uid === u), v = c ? face(c.no, c.side || "A").cost : 0; if (tot + v <= s.sum.max) { tot += v; got.push(u); } }
      if (got.length < pick.length) log(st, p, `コスト合計${s.sum.max}を超える分は選ばない`);
    }
    if (s.op === "sel" && A.sum) {  // 「BP合計〜まで」：選んだ順に合計を超えない分だけ
      let tot = 0; got = [];
      for (const u of pick) { const [q, , fc] = cardAt(st, u), v = A.sum.k === "bp" ? bp(st, q, fc) : face(fc.no, fc.side).cost; if (tot + v <= A.sum.max) { tot += v; got.push(u); } }
      if (got.length < pick.length) log(st, p, `合計${A.sum.max}を超える分は指定しない`);
    }
    if (s.op === "sel" && s.add) got = (A.ctx.selKeep || []).concat(got);
    A.ctx.sel = got; A.ctx.did = got.length > 0; if (s.op === "sel" && !s.all) { redirectSel(st, w.player, A); discardGuardQ(st, w.player, A); } else if (s.op === "sel") redirectSel(st, w.player, A); const pick0 = pick; { const pick = got.filter(u => pick0.includes(u)); log(st, p, `選んだ：${pick.map(u => cname(st, u)).join("・") || "なし"}`); if (s.op === "sel" && s.chooser !== "op") payMeisai(st, w.player, A, pick); } }
  A.pc++;
  if (!nextWindow(st)) windowsDone(st);
}
// 起動効果（【起動：メイン】【起動：フラッシュ】）
// 「〜する▶〜する」：▶ の前（コスト）を全部払えて、▶ の後の対象もいるときだけ使える。使えないなら理由、使えるなら null
function costBlock(st, p, fc, ab) {
  const steps = ab.steps || []; if (!steps.some(s => s.pre || s.needTgt)) return null;
  const pl = st.players[p], A = {inline: true, src: fc.uid, no: fc.no, side: fc.side, ab: ab.id, ctx: {open: [], sel: []}};
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (s.pre) {
      if (s.op === "if" && !condOk(st, p, s.c, fc.uid, A)) return "コストを払う条件を満たしていない";
      if (s.op === "sel" && !s.upto && !s.all && selCands(st, p, s, A).length < s.n) return "コストに使うカードが足りない" + (s.costAct === "tap" ? "（回復状態のものがいない）" : "");
      if (s.op === "hsel" && !s.upto && pl.hand.filter(c => { const fa = face(c.no); return (!s.type || fa.kind === s.type) && cardOk(st, p, null, fa, s.f || {}); }).length < s.n) return "コストに使う手札が足りない";
      if (s.op === "act" && s.tgt === "self" && s.what === "tap" && fc.state !== "up") return "このカードを疲労させるコストが払えない（疲労している）";
      if (s.op === "movecore" && s.from === "self" && typeof s.n === "number" && fc.cores < s.n) return "コストに使うコアが足りない";
      if (s.op === "soulmove" && s.to === "trash" && !(pl.soul && !["trash", "life", "void"].includes(pl.soul))) return "トラッシュに置けるソウルコアが無い";
    } else if (s.needTgt && selCands(st, p, s, A).length === 0) return "効果の対象がいない";
  }
  return null;
}
function actActivate(st, p, a) {
  const [q, z, fc] = cardAt(st, a.card);
  if (q !== p || z !== "field") err("自分のフィールドのカードを選んで");
  const fa = face(fc.no, fc.side), ab = abilitiesOf(fc, st, p).find(x => x.id === +a.ability && x.kind === "activated");  // 与えられた起動効果（初年度【覚醒】）も
  if (!ab) err("その起動効果は無い");
  const k = st.prompt.kind;
  if (k === "main" && !(ab.act.includes("メイン") || ab.act.includes("フラッシュ"))) err("メインステップで使える起動効果ではない");
  if (k === "flash" && !ab.act.includes("フラッシュ")) err("フラッシュタイミングで使えるのは【起動：フラッシュ】だけ");
  if (k === "flash" && flashBanned(st, p, "act")) err("このバトル中は、相手の効果でフラッシュタイミングの効果を使えない");
  if (!lvOk(ab, level(st, p, fc))) err(`Lv${ab.lv.join("/")}のときだけ使える`);
  if (!periodOk(st, p, fc, ab.period)) err(`『${ab.period}』のときだけ使える`);
  if (ab.steps) {
    if (ab.steps.some(s => s.op === "act" && s.cost && s.tgt === "self" && s.what === "tap") && fc.state !== "up") err("このカードを疲労させるコストが払えない（疲労している）");
    if (ab.steps.some(s => s.needTapped) && fc.state === "up") err("疲労状態のときだけ使える");
    const pay = ab.steps.find(s => s.op === "pay"); if (pay && st.players[p].cores.reserve + (payHelper(st, p, {no: fc.no, side: fc.side}) ? 1 : 0) < pay.n) err(`リザーブのコアが足りない（${pay.n}コスト）`);
  }
  if (ab.once) { const key = onceKey(p, fc, ab, st), used = st.used = st.used || {}; if (used[key] === st.turn) err("この効果はターンに1回"); }
  { const cb = ab.steps && costBlock(st, p, fc, ab); if (cb) err(cb); }
  log(st, p, `起動：${fa.name}`);
  queueAbility(st, p, fc, ab, "起動");
  if (k === "flash") for (const w of st.pend || []) if (w.auto) w.auto.flash = true;
  if (ab.kw === "増幅") fireEvent(st, "zoufuku", {owner: p, card: fc, by: p});
  st.windows.unshift(...st.pend); st.pend = [];
  setAfter(st, k === "flash" ? {then: "flash_used", player: p} : {then: "prompt", kind: k, player: p});
  if (!nextWindow(st)) windowsDone(st);
}

const ACTIONS = {order: actOrder, mulligan: actMulligan, summon: actPlay, place: actPlay, magic: actPlay,
  core: actCore, burst_set: actBurstSet, mirage_set: actMirageSet, effect: actEffect, end_step: actEndStep,
  attack: actAttack, block: actBlock, no_block: actNoBlock, pass: actPass, op: actOp, done: actDone, choose: actChoose, activate: actActivate};

root.Engine = {RuleError, isEternal, FORMAT_NAME, hasKeishou, STEPS, STEP_JA, ZONE_JA, other, loadCards, getCard, face, lookup, parseDeck, checkDeck,
  newGame, apply, view, legal, payCost, mirageCost, soulMagicOk, lv1Cost, level, bp, totalCores, fieldSymbols, symsOf,
  fieldAbilities: (st, uid) => { const [q, z, fc] = cardAt(st, uid); return z === "field" ? abilitiesOf(fc, st, q) : face(fc.no, fc.side || "A").abilities; },
  hasBurst, cardAt, maxMatch, handPayOk, cards: () => CARDS, cardOk, selCands, blockers, mustBlock, forcedBlockers, abKw, canAttack, flashSummonAb, mustAttackers, magicOk, summonCapped};
})(typeof window !== "undefined" ? window : globalThis);
