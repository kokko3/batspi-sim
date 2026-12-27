// 強い打ち手（先読み）。window.StrongAI = {next(st, p, mem, opts), DECK}
// 考え方：いまの手の候補をそれぞれ実際に打ってみて、自分のターンと次の相手のターンを「かんたん＋デッキの定石」で進め、
// 盤面の点がいちばん良い手を選ぶ。相手の手札・デッキ・伏せたバーストは混ぜ直してから読む（覗き見しない）。
(function (root) {
"use strict";
const E = root.Engine, AI = root.AI;

// 炎契約（相棒竜グロウ）。2026-12-27 ユーザー提示のリスト（note：Nao_T.BS「神殺しの拳！「炎契約」」）
const LIST = {"BS60-CX01": 3, "BS52-XX02": 3, "BS61-002": 3, "BS70-002": 3, "BS60-007": 3, "BS60-008": 3, "BS70-X01": 1, "BS70-011": 3,
  "SD51-X03": 2, "BS60-X01": 3, "BS44-X06": 1, "BS63-CP04": 3, "BS60-073": 3, "BS60-074": 3, "BS52-X09": 1, "SD56-RV009": 2};
const DECK = Object.entries(LIST).flatMap(([no, n]) => Array(n).fill(no));
const DRAW_MIRAGE = ["BS61-002", "BS60-073"];  // ミラージュのドロー役（記事：回りが大きく変わる）

const clone = st => { const log = st.log; st.log = []; const s = JSON.stringify(st); st.log = log; return JSON.parse(s); };
// 先読みの中の手は画面に出さない（onStep を止めてから打つ）
const tryApply = (st, p, a) => { const h = E.onStep; E.onStep = null; try { E.apply(st, p, a); return true; } catch (e) { return false; } finally { E.onStep = h; } };
const faceOf = c => E.face(c.no, c.side || "A");
const tick = () => new Promise(r => setTimeout(r, 0));

// ---------------------------------------------------------------- 行動の候補
function mirageActions(st, p) {
  const pl = st.players[p]; if (pl.mirage) return [];
  const out = [];
  for (const c of pl.hand) {
    if (!/［ミラージュ[:：]/.test(faceOf(c).effect || "")) continue;
    if (c.no === "BS70-002" && st.players[E.other(p)].cores.life > 2) continue;  // セイバーガーナードは召喚してネクサスを割る役
    for (let n = 0; n <= pl.cores.reserve; n++) {  // 払うコアの数は、通る最小のものを探す
      const a = {type: "mirage_set", card: c.uid, pay: n ? {reserve: n} : {}};
      if (tryApply(clone(st), p, a)) { out.push(a); break; }
    }
  }
  return out;
}
function candidates(st, p) {
  const pr = st.prompt, k = pr.kind, pl = st.players[p], out = [];
  if (k === "main") {
    out.push(...mirageActions(st, p));
    for (const c of pl.hand) {
      try { const a = !noHardcast(st, p).includes(c.no) && AI.playAction(st, p, c); if (a) out.push(a); } catch (e) {}
      const f = faceOf(c);
      if (E.hasBurst(f) && !pl.burst && c.no !== SHIELD) out.push({type: "burst_set", card: c.uid});
      if (f.kind === "magic") for (let n = 0; n <= Math.min(pl.cores.reserve, 6); n++) {
        const a = {type: "magic", card: c.uid, pay: n ? {reserve: n} : {}};
        if (tryApply(clone(st), p, a)) { out.push(a); break; }
      }
    }
    for (const fc of pl.field) {
      const f = faceOf(fc);
      if (f.kind === "spirit" || f.kind === "nexus") {
        const lv = E.level(st, p, fc), now = E.totalCores(st, p, fc);
        const next = (f.levels || []).filter(l => l[0] > lv).sort((a, b) => a[1] - b[1])[0];
        const lva = next && {type: "core", src: "reserve", dst: fc.uid, n: next[1] - now, soul: false};
      if (lva && lva.n > 0 && lva.n <= pl.cores.reserve && keepForRalva(st, p, lva)) out.push(lva);
      }
      let abs = []; try { abs = E.fieldAbilities(st, fc.uid); } catch (e) {}
      for (const ab of abs) if (ab.kind === "activated" && (ab.act || "").includes("メイン")) out.push({type: "activate", card: fc.uid, ability: ab.id});
    }
    out.push({type: "end_step"});
  } else if (k === "attack") {
    for (const fc of pl.field) if (fc.state === "up" && faceOf(fc).kind === "spirit" && E.canAttack(st, p, fc)) out.push({type: "attack", card: fc.uid});
    out.push({type: "end_step"});
  } else if (k === "flash") {
    out.push({type: "pass"});
    for (const c of pl.hand) {
      const f = faceOf(c);
      if (f.kind === "magic") for (let n = 0; n <= Math.min(pl.cores.reserve, 8); n++) {
        const a = {type: "magic", card: c.uid, pay: n ? {reserve: n} : {}};
        if (tryApply(clone(st), p, a)) { out.push(a); break; }
      }
      if ((f.abilities || []).some(a => a.kind === "kourin")) {
        const o = E.kourinOpts(st, p, c);
        if (o && !o.why) for (const t of o.targets) if (kourinOk(st, p, c.no, t.uid)) out.push(withCores(st, p, c, {type: "kourin", card: c.uid, target: t.uid}));
      }
    }
  } else if (k === "block") {
    out.push({type: "no_block"});
    for (const fc of E.blockers(st)) out.push({type: "block", card: fc.uid});
  } else if (k === "choose") {
    if (pr.n === 1 || pr.upto) for (const c of pr.cands) out.push({type: "choose", cards: [c]});
    if (pr.upto) out.push({type: "choose", cards: []});
  }
  return out;
}

// ---------------------------------------------------------------- 定石（先読みの中の手と、迷ったときの手）
// 契約デッキは引き直さない：引き直すと契約カードがデッキに戻り、最初の手札に加えられない（公式マニュアル。2026-12-27 ユーザー指摘）
function mulligan() { return {type: "mulligan", redraw: false}; }
// 炎契約の打ち方（記事の役割と、カードの文から組んだ定石）
const GLOW = "BS60-CX01", EDERA = "BS60-074", RALVA = "BS52-XX02", WYVERN = "BS61-002", SHIELD = "SD56-RV009", BREAK = "BS52-X09";
// 《契約煌臨》の重ね方（カードの文からの考察。2026-12-27）
// 段：ワイバルト(C1〜。除去) < バルクファルザー・バイナレイター(C4〜5) < グロウ・カイザー(C6。詰め) < ゴッド・グロウ(C6。最後に乗せる)
// ・下の段へは重ねない。ゴッドの上には何も重ねない（ゴッドは煌臨元のカイザーの効果を全部使い、ソウルコアも戻る）
// ・ゴッドは、カイザーが手札にあるうちは、先にカイザーを重ねてから
const GOD = "BS63-CP04", KAISER = "BS60-X01", BINA = "BS70-011", BARK = "BS70-X01", WYVALT = "BS60-007";
const KOURIN_ORDER = [GOD, KAISER, BINA, BARK, WYVALT];  // 通常召喚しないカードの一覧にも使う
const STEP = {[WYVALT]: 1, [BARK]: 2, [BINA]: 2, [KAISER]: 3, [GOD]: 4};
function kourinOk(st, p, no, uid) {
  const fc = st.players[p].field.find(x => x.uid === uid), top = fc ? STEP[fc.no] || 0 : 0;
  if (no === GOD) return top < 4 && !(st.players[p].hand.some(c => c.no === KAISER) && !(fc && (fc.no === KAISER || (fc.kou || []).some(k => k.no === KAISER))) && kourinList(st, p, KAISER).length);
  return (STEP[no] || 0) > top || (no === BINA && top === 2);
}
const isSoul = (st, p, uid) => (st.players[p].souls || []).some(x => x.uid === uid);
// 魂状態へ重ねるときは、乗せるコアを一緒に指定する（指定しないと Lv1 コストが足りず、通らない）。リザーブから最高Lvの分まで、足りなければ場のカードから
function withCores(st, p, c, a) {
  if (!isSoul(st, p, a.target)) return a;
  const pl = st.players[p], top = Math.max(1, ...(faceOf(c).levels || []).map(l => l[1] || 0));
  for (let n = Math.min(pl.cores.reserve, top); n >= 0; n--) {
    const x = Object.assign({}, a, {cores: {reserve: n}});
    if (tryApply(clone(st), p, x)) return x;
  }
  const cores = {reserve: pl.cores.reserve};
  for (const fc of pl.field.slice().sort((x, y) => (faceOf(x).kind === "nexus" ? 0 : 1) - (faceOf(y).kind === "nexus" ? 0 : 1))) {
    for (let m = 1; m <= (fc.cores || 0); m++) {
      cores[fc.uid] = m;
      const x = Object.assign({}, a, {cores: Object.assign({}, cores)});
      if (tryApply(clone(st), p, x)) return x;
    }
  }
  return a;
}
function kourinList(st, p, no) {
  const out = [];
  for (const c of st.players[p].hand) {
    if (c.no !== no) continue;
    const o = E.kourinOpts(st, p, c); if (o && !o.why) for (const t of o.targets) out.push(withCores(st, p, c, {type: "kourin", card: c.uid, target: t.uid}));
  }
  return out;
}
function kourinBest(st, p) {
  const pl = st.players[p]; if (pl.soul === "life") return null;
  const b = st.battle, mine = b ? [b.attacker, b.blocker].filter(Boolean) : [];
  const kaiserInHand = pl.hand.some(c => c.no === KAISER);
  // カイザーがまだ重ねられない（C不足）うちは、バイナレイターで煌臨元にしまう
  const order = [KAISER, GOD, ...(kaiserInHand ? [BINA, BARK] : [BARK, BINA]), WYVALT];
  for (const no of order) {
    const L = kourinList(st, p, no).filter(a => kourinOk(st, p, no, a.target));
    // 魂状態に重ねれば頭数が1体増えるので、先に選ぶ（ゴッドは、下にカイザーがいる先が先）。次にバトル中のスピリット
    const soul = L.filter(a => isSoul(st, p, a.target)), fight = L.filter(a => mine.includes(a.target));
    const onKaiser = no === GOD ? fight.concat(L).filter(a => pl.field.some(x => x.uid === a.target && (x.no === KAISER || (x.kou || []).some(k => k.no === KAISER)))) : [];
    for (const a of onKaiser.concat(soul, b ? fight : L)) if (tryApply(clone(st), p, a)) return a;
  }
  return null;
}
const usesSoul = a => !!(a.pay_soul || a.soul_to);
// 通常召喚しないカード（2026-12-27 ユーザー指示）：煌臨体は《契約煌臨》、ラルヴァンダードはカウントが増えたときの1コスト召喚、ファラオムはバースト
const PHARAOH = "BS44-X06", SPITZ = "SD51-X03";  // スピッツァーは召喚しない：相手のバーストに合わせて手札から出す（2026-12-27 ユーザー指示）
const NO_HARDCAST = [...KOURIN_ORDER, RALVA, PHARAOH, SPITZ];
// 例外は1つだけ：ライフ2以下で場にスピリットが無く、ほかに出せるスピリットも無いとき（壁にする）
function noHardcast(st, p) {
  const pl = st.players[p];
  if (pl.cores.life <= 2 && !pl.field.some(x => faceOf(x).kind === "spirit") &&
      !pl.hand.some(c => !NO_HARDCAST.includes(c.no) && faceOf(c).kind === "spirit" && safePlay(st, p, c))) return [SPITZ];
  return NO_HARDCAST;
}
function safePlay(st, p, c) { try { const a = AI.playAction(st, p, c); return a && tryApply(clone(st), p, a) ? a : null; } catch (e) { return null; } }
// かんたんの打ち手に聞くときは、通常召喚しないカードを手札から隠す
function withoutHardcast(st, p) {
  const ban = noHardcast(st, p).concat(SHIELD), pl = st.players[p];  // 絶甲氷盾も隠す（伏せさせない）
  return Object.assign({}, st, {players: Object.assign({}, st.players, {[p]: Object.assign({}, pl, {hand: pl.hand.filter(c => !ban.includes(c.no))})})});
}
// 契約スピリットは、場にいなければ最優先で出す（契約デッキの基本。2026-12-27 ユーザー指摘）
function contractFirst(st, p) {
  const pl = st.players[p];
  if (pl.field.some(x => x.no === GLOW || (x.kou || []).some(k => k.no === GLOW))) return null;
  const c = pl.hand.find(c => c.no === GLOW); if (!c) return null;
  let a = null; try { a = AI.playAction(st, p, c); } catch (e) {}
  return a && tryApply(clone(st), p, a) ? a : null;
}
function mainPlan(st, p) {
  const pl = st.players[p];
  const first = contractFirst(st, p); if (first) return first;
  const ms = mirageActions(st, p);  // ① ミラージュ（ドロー役を先に）
  if (ms.length) return ms.find(a => DRAW_MIRAGE.includes(pl.hand.find(c => c.uid === a.card).no)) || ms[0];
  if (!pl.burst) { const c = pl.hand.find(c => c.no === PHARAOH); if (c) return {type: "burst_set", card: c.uid}; }  // ② ファラオムを伏せる（絶甲氷盾は伏せない：手札にあれば、ライフが減ったときコストなしで使える。2026-12-27 ユーザー指示）
  // ③ 出す順：砦（カウント+1と除去）→ グロウ（カウントとドロー）→ ラルヴァンダード → ワイバーン（グロウを拾う）→ ほかは軽い順
  const rank = c => { const i = [EDERA, GLOW, RALVA, WYVERN].indexOf(c.no); return i >= 0 ? i : 10 + faceOf(c).cost; };
  const holdSoul = pl.hand.some(c => KOURIN_ORDER.includes(c.no));  // 煌臨を持っているなら、ソウルコアは払いに使わない
  const ban = noHardcast(st, p);
  const q = E.other(p), opp = st.players[q];
  const oppNexus = opp.field.some(x => faceOf(x).kind === "nexus" && faceOf(x).cost <= 3);
  if (opp.field.some(x => faceOf(x).kind === "nexus" && (faceOf(x).families || []).includes("創界神"))) {  // ゴッドブレイク：創界神を割る
    const c = pl.hand.find(c => c.no === BREAK);
    if (c) for (let n = 0; n <= Math.min(pl.cores.reserve, 3); n++) { const a = {type: "magic", card: c.uid, pay: n ? {reserve: n} : {}}; if (tryApply(clone(st), p, a)) return a; }
  }
  if (oppNexus) { const c = pl.hand.find(c => c.no === "BS70-002"), a = c && safePlay(st, p, c); if (a && !(holdSoul && usesSoul(a))) return a; }
  for (const c of pl.hand.slice().sort((a, b) => rank(a) - rank(b))) {
    if (ban.includes(c.no)) continue;
    let a = null; try { a = AI.playAction(st, p, c); } catch (e) {}
    if (a && !(holdSoul && usesSoul(a)) && tryApply(clone(st), p, a)) return a;
  }
  return null;
}
function flashPlan(st, p) {
  const b = st.battle, pl = st.players[p];
  if (b && b.player === p) return kourinBest(st, p);  // 自分のアタック中：重ねて殴る
  if (b) {  // 守り：このアタックで負けるなら氷盾
    const att = st.players[b.player].field.find(x => x.uid === b.attacker);
    const dmg = att ? Math.max(1, faceOf(att).symbols.length) : 1;
    const shield = pl.hand.find(c => c.no === SHIELD);
    if (shield && !b.blocker && pl.cores.life <= dmg) for (let n = 0; n <= Math.min(pl.cores.reserve, 4); n++) {
      const a = {type: "magic", card: shield.uid, pay: n ? {reserve: n} : {}};
      if (tryApply(clone(st), p, a)) return a;
    }
    // ワイバルトはお互いのアタックステップで重ねられる。グロウが魂状態なら、ブロックの前に出して壁と除去にする
    const k = kourinBest(st, p);
    if (k && (b.blocker || isSoul(st, p, k.target))) return k;
  }
  return null;
}
// 魂状態のグロウに重ねるにはフラッシュタイミングが要る。重ねられる札があれば、ほかのスピリットで殴って作る
function soulKourinReady(st, p) {
  const pl = st.players[p];
  return (pl.souls || []).some(x => x.no === GLOW) && pl.soul !== "trash" && pl.soul !== "life" &&
    pl.hand.some(c => KOURIN_ORDER.includes(c.no) && c.no !== GOD && (pl.count || 0) >= ((faceOf(c).abilities || []).find(a => a.kind === "kourin") || {}).cnt);
}
function attackPlan(st, p) {
  if (soulKourinReady(st, p)) {
    const x = st.players[p].field.find(x => x.state === "up" && faceOf(x).kind === "spirit" && E.canAttack(st, p, x));
    if (x) return {type: "attack", card: x.uid};
  }
  const glow = st.players[p].field.find(x => x.state === "up" && x.no === GLOW && !(x.kou || []).length);
  if (!glow || !E.canAttack(st, p, glow)) return null;
  const q = E.other(p), blockers = st.players[q].field.filter(x => x.state === "up" && faceOf(x).kind === "spirit");
  const safe = !blockers.some(x => E.bp(st, q, x) >= E.bp(st, p, glow));
  const backup = st.players[p].soul !== "trash" && st.players[p].hand.some(c => KOURIN_ORDER.includes(c.no));
  return safe || backup ? {type: "attack", card: glow.uid} : null;  // グロウから殴る（カウント+2とドロー）
}
async function policy(st, p, mem) {
  const k = st.prompt.kind;
  if (k === "mulligan") return mulligan();
  const plan = k === "main" && st.step === "main" ? mainPlan(st, p) : k === "flash" ? flashPlan(st, p) : k === "attack" ? attackPlan(st, p) : null;
  if (plan) return plan;
  const a = await AI.next(k === "main" ? withoutHardcast(st, p) : st, p, "easy", null, mem);
  return keepForRalva(st, p, a) ? a : {type: "end_step"};
}
// Lv上げでリザーブを使い切らない：ラルヴァンダードの分（1コスト＋置くコア）2個、相手がバーストを伏せていればスピッツァーの1コスト分1個
function keepForRalva(st, p, a) {
  const pl = st.players[p];
  const need = (pl.hand.some(c => c.no === RALVA) ? 2 : 0) + (pl.hand.some(c => c.no === SPITZ) && st.players[E.other(p)].burst ? 1 : 0);
  return !(a.type === "core" && a.src === "reserve" && pl.cores.reserve - a.n < need);
}
async function step(st, mem) {
  const p = st.prompt.player;
  let a; try { a = await policy(st, p, mem[p]); } catch (e) { a = AI.fallback(st); }
  if (!tryApply(st, p, a) && !tryApply(st, p, AI.fallback(st))) return false;
  return true;
}

// ---------------------------------------------------------------- 盤面の点
const LIFE = [0, 420, 700, 900, 1060, 1200];
const lifeScore = n => n < LIFE.length ? LIFE[Math.max(0, n)] : LIFE[5] + (n - 5) * 100;
function side(st, p) {
  const pl = st.players[p];
  let v = lifeScore(pl.cores.life) + pl.hand.length * 22 + Math.min(pl.count || 0, 8) * 18 + (pl.burst ? 30 : 0) + (pl.mirage ? 35 : 0);
  let cores = pl.cores.reserve + pl.cores.trash;
  for (const fc of pl.field) {
    cores += fc.cores || 0;
    const f = faceOf(fc);
    if (f.kind === "nexus") { v += 45; continue; }
    let bp = 0; try { bp = E.bp(st, p, fc); } catch (e) {}
    v += 40 + bp / 1000 * 5 + f.symbols.length * 30 + (fc.kou || []).length * 14;
  }
  return v + cores * 9;
}
function score(st, p) {
  if (st.winner) return st.winner === p ? 100000 - st.turn * 10 : -100000 + st.turn * 10;
  return side(st, p) - side(st, E.other(p)) * 1.05;
}

// ---------------------------------------------------------------- 先読み
function shuffle(a, r) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function rand(seed) { let s = seed % 2147483646 + 1; return () => (s = (s * 16807) % 2147483647) / 2147483647; }
function hide(st, p, seed) {
  const r = rand(seed), s = clone(st), q = E.other(p), op = s.players[q];
  const known = c => (op.revealed || []).includes(c.uid) || String(faceOf(c).category).includes("契約");
  const keep = op.hand.filter(known), n = op.hand.length - keep.length;
  const bur = op.burst && !op.burst.open ? op.burst : null;
  const pool = shuffle(op.hand.filter(c => !known(c)).concat(op.deck, bur ? [bur] : []), r);
  if (bur) { const i = pool.findIndex(c => E.hasBurst(faceOf(c))); if (i >= 0) op.burst = Object.assign({}, bur, pool.splice(i, 1)[0]); }
  op.hand = keep.concat(pool.splice(0, n)); op.deck = pool;
  shuffle(s.players[p].deck, r);
  s.seed = Math.floor(r() * 2 ** 30);
  return s;
}
async function rollout(base, p, a, maxSteps) {
  const st = clone(base); st.log = [];
  if (!tryApply(st, p, a)) return null;
  const mem = {p1: {}, p2: {}}, end = base.turn + (base.active === p ? 2 : 1);
  for (let i = 0; i < maxSteps && !st.winner && st.prompt && st.turn < end; i++) {
    if (!(await step(st, mem))) break;
    if (st.log.length > 200) st.log = [];
  }
  return score(st, p);
}

// 1手を決める。opts：budget（1手の持ち時間ミリ秒）・yield（画面を止めないために間をあける）
async function next(st, p, mem, opts) {
  opts = opts || {};
  const k = st.prompt.kind;
  mem.base = mem.base || {};
  const def = await policy(st, p, mem.base);
  if (k === "mulligan" || k === "order") return def;
  if (k === "main" && st.step === "main") { const g = contractFirst(st, p); if (g) return g; }  // 先読みにかけず、すぐ出す
  const list = [];
  const seen = new Set();
  const handNo = uid => { const c = st.players[p].hand.find(x => x.uid === uid); return c ? c.no : uid; };
  for (const a of [def].concat(candidates(st, p))) {
    const key = JSON.stringify(a.card ? Object.assign({}, a, {card: handNo(a.card)}) : a);  // 同名の手札は1つだけ読む
    if (!seen.has(key) && tryApply(clone(st), p, a)) { seen.add(key); list.push({a, sum: 0, n: 0}); }
  }
  if (!list.length) return def;
  if (list.length === 1) return list[0].a;
  const budget = opts.budget || 2500, t0 = Date.now(), maxSteps = opts.maxSteps || 45;
  let live = list.slice();
  const seed0 = (st.turn * 977 + (st.rng || 0) * 31 + 7) >>> 0;
  for (let round = 0; round < (opts.maxRounds || 12) && live.length > 1; round++) {
    const world = hide(st, p, seed0 + round * 101);  // 同じ回は、どの候補も同じ「想像の世界」で比べる
    for (const c of live) {
      const v = await rollout(world, p, c.a, maxSteps);
      if (v != null) { c.sum += v; c.n++; }
      if (opts.yield) await tick();
      if (round > 0 && Date.now() - t0 > budget) break;
    }
    if (Date.now() - t0 > budget) break;
    if (round >= 1) live = live.sort((a, b) => mean(b) - mean(a)).slice(0, Math.max(3, Math.ceil(live.length * 0.6)));
  }
  const best = live.filter(c => c.n).sort((a, b) => mean(b) - mean(a))[0], d = list[0];
  if (!best) return def;
  if (d.n && mean(best) < mean(d) + (opts.margin ?? 15)) return d.a;  // 差が小さいときは定石どおり
  return best.a;
}
const mean = c => c.n ? c.sum / c.n : -1e9;

root.StrongAI = {next, policy, candidates, score, hide, DECK};
})(typeof window !== "undefined" ? window : globalThis);
