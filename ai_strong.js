// 強い打ち手（先読み）。window.StrongAI = {next(st, p, mem, opts), DECK}
// デッキごとの打ち手（プロファイル）：ここ（先読み・盤面の点）は共通。炎契約グロウの定石はこのファイル、ほかのデッキは ai_deck_<名前>.js が
// StrongAI.register({...}) で足す（2026-01-02）。hook の一覧は下の「デッキの登録」
// 打ち方の決まりは tasks/20261206-個人-3/glow-review-2026-12-27.md（ユーザーが1つずつ確認した考察）。変えるときはそこも直す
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

// ---------------------------------------------------------------- デッキの登録
// StrongAI.register({key, name, label, contract, LIST, ...hooks})。contract は、そのデッキだけの契約カードの番号（盤面のカードから誰がそのデッキかを見分ける）
// hooks（どれも省ける。省いたら共通の決まりか「かんたん」に任せる）：
//   mulligan(st,p)→行動 ／ order(st,p)→"first"|"second" ／ first(st,p)→先読みにかけずすぐ打つ行動
//   *mainPlan(st,p)（打ちたい順に yield。通らない手は飛ばされる）／ attackPlan(st,p) ／ flashPlan(st,p) ／ blockPlan(st,p) ／ choosePlan(st,p)
//   candidates(st,p,list)→先読みする手の候補（足す・絞る）／ noHardcast(st,p)→普通に召喚しないカード番号 ／ hideEasy（かんたんから常に隠す番号）／ hideFlash（フラッシュで隠す番号）
//   kourinOk(st,p,no,uid)→その煌臨をしてよいか ／ mirageOk(st,p,c) ／ noBurstSet（伏せない番号）／ keep(st,p,a)→打ってよいか ／ value(st,p)→盤面の点の足し分
const DECKS_AI = {};
const PROFILE_BASE = {
  mulligan: () => ({type: "mulligan", redraw: false}), order: () => "second",
  hideEasy: [], hideFlash: [], noBurstSet: [],
  noHardcast: () => [], kourinOk: () => true, mirageOk: () => true, keep: () => true, value: () => 0,
};
function register(prof) {
  const P = Object.assign({}, PROFILE_BASE, prof);
  P.DECK = Object.entries(P.LIST).flatMap(([no, n]) => Array(n).fill(no));
  DECKS_AI[P.key] = P; return P;
}
// その人が使っているデッキの打ち手。登録の無いデッキ（人のデッキ・自動デッキ）は、前と同じくグロウの定石で読む
function profOf(st, p) {
  const pl = st.players[p], all = [pl.field, pl.hand, pl.deck, pl.trash, pl.souls || []];
  const has = no => all.some(L => L.some(c => c.no === no || (c.kou || []).some(k => k.no === no)));
  for (const k in DECKS_AI) if (k !== "glow" && has(DECKS_AI[k].contract)) return DECKS_AI[k];
  return DECKS_AI.glow;
}

// ---------------------------------------------------------------- 支払い
const isUnit = f => f.kind === "spirit" || f.kind === "token" || f.kind === "ultimate";
// 場のカードから、消滅させずに取れるコアの数（ソウルコアは数えない）。創界神ネクサスのコアは支払いに使えない
function freeCores(st, p, fc) {
  const f = faceOf(fc);
  if (f.kind === "nexus") return (f.families || []).includes("創界神") ? 0 : fc.cores || 0;
  const lv1 = f.levels && f.levels.length ? Math.min(...f.levels.map(l => l[1])) : 0;
  return Math.max(0, (fc.cores || 0) - Math.max(0, lv1 - (st.players[p].soul === fc.uid ? 1 : 0)));
}
// n 個を払う組み合わせ：リザーブ → ネクサス → BP の低いスピリットの余り。足りなければ null
function payFrom(st, p, n, rsv) {
  const pl = st.players[p], out = {}; let left = n;
  const r = Math.min(left, rsv == null ? pl.cores.reserve : rsv); if (r > 0) { out.reserve = r; left -= r; }
  if (left > 0) {
    const fs = pl.field.map(fc => [fc, freeCores(st, p, fc)]).filter(x => x[1] > 0).sort((x, y) => (faceOf(x[0]).kind === "nexus" ? 0 : 1) - (faceOf(y[0]).kind === "nexus" ? 0 : 1) || (faceOf(x[0]).cost || 0) - (faceOf(y[0]).cost || 0));
    for (const [fc, k] of fs) { const t = Math.min(k, left); out[fc.uid] = t; left -= t; if (!left) break; }
  }
  return left > 0 ? null : out;
}
// 召喚・配置。リザーブだけで足りればいつもどおり。足りなければ、場の余っているコアも使う（ソウルコアは使わない）
function playX(st, p, c, soulOk) {
  const a = AI.playAction(st, p, c);
  if (a && (soulOk || !usesSoul(a))) return a;
  const f = faceOf(c); if (f.brave || (f.kind !== "spirit" && f.kind !== "nexus")) return null;
  if (f.kind === "spirit" && E.summonCapped && E.summonCapped(st, p)) return null;
  const cost = E.payCost(st, p, c.no, "A", [])[0], lv1 = f.kind === "spirit" ? Math.max(1, Math.min(...f.levels.map(l => l[1]))) : 0;
  const all = payFrom(st, p, cost + lv1); if (!all) return null;
  const pay = {}, cores = {}; let need = lv1;  // 置く分はリザーブから先に取る
  for (const [k, v] of Object.entries(all)) { const t = Math.min(v, need); if (t) { cores[k] = t; need -= t; } if (v - t) pay[k] = v - t; }
  return {type: f.kind === "spirit" ? "summon" : "place", card: c.uid, pay, cores};
}
function magicX(st, p, c) {
  let cost; try { cost = E.payCost(st, p, c.no, "A", [])[0]; } catch (e) { return null; }
  const pay = payFrom(st, p, cost); return pay && {type: "magic", card: c.uid, pay};
}
// ---------------------------------------------------------------- 行動の候補
function mirageActions(st, p) {
  const pl = st.players[p]; if (pl.mirage) return [];
  const out = [];
  for (const c of pl.hand) {
    if (!/［ミラージュ[:：]/.test(faceOf(c).effect || "")) continue;
    if (!profOf(st, p).mirageOk(st, p, c)) continue;
    let cost; try { cost = E.mirageCost(st, p, c.no)[0]; } catch (e) { continue; }
    const pay = payFrom(st, p, cost); if (pay) out.push({type: "mirage_set", card: c.uid, pay});
  }
  return out;
}
function kourinActions(st, p) {
  const out = []; if (st.players[p].soul === "life") return out;  // ライフのソウルコアは払わない
  for (const c of st.players[p].hand) if ((faceOf(c).abilities || []).some(a => a.kind === "kourin")) {
    const o = E.kourinOpts(st, p, c);
    if (o && !o.why) for (const t of o.targets) if (profOf(st, p).kourinOk(st, p, c.no, t.uid)) out.push(withCores(st, p, c, {type: "kourin", card: c.uid, target: t.uid}));
  }
  return out;
}
function candidates(st, p) {
  const pr = st.prompt, k = pr.kind, pl = st.players[p], out = [], P = profOf(st, p);
  if (k === "main") {
    out.push(...mirageActions(st, p));
    for (const c of pl.hand) {
      if (!P.noHardcast(st, p).includes(c.no)) for (const so of [false, true]) try { const a = playX(st, p, c, so); if (a) out.push(a); } catch (e) {}
      const f = faceOf(c);
      if (E.hasBurst(f) && !pl.burst && !P.noBurstSet.includes(c.no)) out.push({type: "burst_set", card: c.uid});
      if (f.kind === "magic") { const a = magicX(st, p, c); if (a) out.push(a); }
    }
    out.push(...kourinActions(st, p));  // 『自分のターン』の《契約煌臨》はメインステップでもできる（2026-12-31）
    for (const fc of pl.field) {
      const f = faceOf(fc);
      if (f.kind === "spirit" || f.kind === "nexus") {
        const lv = E.level(st, p, fc), now = E.totalCores(st, p, fc);
        const next = (f.levels || []).filter(l => l[0] > lv).sort((a, b) => a[1] - b[1])[0];
        const lva = next && {type: "core", src: "reserve", dst: fc.uid, n: next[1] - now, soul: false};
      if (lva && lva.n > 0 && lva.n <= pl.cores.reserve && P.keep(st, p, lva)) out.push(lva);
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
      if (f.kind === "magic") { const a = magicX(st, p, c); if (a) out.push(a); }
    }
    out.push(...kourinActions(st, p));
  } else if (k === "block") {
    out.push({type: "no_block"});
    for (const fc of E.blockers(st)) out.push({type: "block", card: fc.uid});
  } else if (k === "choose") {
    if (pr.n === 1 || pr.upto) for (const c of pr.cands) out.push({type: "choose", cards: [c]});
    if (pr.upto) out.push({type: "choose", cards: []});
  }
  return P.candidates ? P.candidates(st, p, out) : out;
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
  if (!isSoul(st, p, a.target) && !st.players[p].field.some(x => x.uid === a.target && faceOf(x).kind === "nexus")) return a;  // ネクサスに《F契約煌臨》するときもコアを置く（18期 W1）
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
// 例外は2つ：① ライフ2以下で場にスピリットが無く、ほかに出せるスピリットも無いとき（壁にする）
// ② 場にスピリットが無く、ほかに出せる札（スピリット・ネクサス・ミラージュ）も無い番は、ラルヴァンダードだけ普通に召喚してよい（2026-12-27 ユーザー確認）
function noHardcast(st, p) {
  const pl = st.players[p];
  if (pl.cores.life <= 2 && !pl.field.some(x => faceOf(x).kind === "spirit") &&
      !pl.hand.some(c => !NO_HARDCAST.includes(c.no) && faceOf(c).kind === "spirit" && safePlay(st, p, c))) return [SPITZ];
  if (!pl.field.some(x => isUnit(faceOf(x))) && pl.hand.some(c => c.no === RALVA) && !mirageActions(st, p).length &&
      !pl.hand.some(c => !NO_HARDCAST.includes(c.no) && ["spirit", "nexus"].includes(faceOf(c).kind) && safePlay(st, p, c))) return NO_HARDCAST.filter(no => no !== RALVA);
  return NO_HARDCAST;
}
function safePlay(st, p, c) { try { return playX(st, p, c, true); } catch (e) { return null; } }
// かんたんの打ち手に聞くときは、通常召喚しないカードを手札から隠す
function withoutHardcast(st, p) {
  const P = profOf(st, p), ban = P.noHardcast(st, p).concat(P.hideEasy), pl = st.players[p];
  return Object.assign({}, st, {players: Object.assign({}, st.players, {[p]: Object.assign({}, pl, {hand: pl.hand.filter(c => !ban.includes(c.no))})})});
}
function hideHand(st, p, nos) {
  const pl = st.players[p]; if (!pl.hand.some(c => nos.includes(c.no))) return st;
  return Object.assign({}, st, {players: Object.assign({}, st.players, {[p]: Object.assign({}, pl, {hand: pl.hand.filter(c => !nos.includes(c.no))})})});
}
// 契約スピリットは、場にいなければ最優先で出す（契約デッキの基本。2026-12-27 ユーザー指摘）
function contractFirst(st, p) {
  const pl = st.players[p];
  if (pl.field.some(x => x.no === GLOW || (x.kou || []).some(k => k.no === GLOW))) return null;
  // アタックできない番（先攻1ターン目など）は、エデラ砦を先に置く。無ければグロウを召喚する（2026-12-27 ユーザー指示）
  if ((st.turn <= 1 || attackEnds(st)) && !pl.field.some(x => x.no === EDERA)) {
    const e = pl.hand.find(c => c.no === EDERA), a = e && safePlay(st, p, e); if (a) return a;
  }
  const c = pl.hand.find(c => c.no === GLOW); return c ? safePlay(st, p, c) : null;
}
function* mainPlan(st, p) {
  const pl = st.players[p];
  const first = contractFirst(st, p); if (first) yield first;
  const ms = mirageActions(st, p);  // ① ミラージュ（ドロー役を先に）
  if (ms.length) yield ms.find(a => DRAW_MIRAGE.includes(pl.hand.find(c => c.uid === a.card).no)) || ms[0];
  if (!pl.burst) { const c = pl.hand.find(c => c.no === PHARAOH); if (c) yield {type: "burst_set", card: c.uid}; }  // ② ファラオムを伏せる（絶甲氷盾は伏せない：手札にあれば、ライフが減ったときコストなしで使える。2026-12-27 ユーザー指示）
  // 魂状態のグロウに重ねて1体増やす（フィールドのグロウには、殴ってカウント+2とドローをしてからフラッシュで重ねる）
  if (st.turn > 1 && !attackEnds(st)) { const k = kourinBest(st, p); if (k && isSoul(st, p, k.target)) yield k; }
  // ③ 出す順：砦（カウント+1と除去）→ グロウ（カウントとドロー）→ ラルヴァンダード → ワイバーン（グロウを拾う）→ ほかは軽い順
  const rank = c => { const i = [EDERA, GLOW, RALVA, WYVERN].indexOf(c.no); return i >= 0 ? i : 10 + faceOf(c).cost; };
  const holdSoul = pl.hand.some(c => KOURIN_ORDER.includes(c.no));  // 煌臨を持っているなら、ソウルコアは払いに使わない
  const ban = noHardcast(st, p);
  const q = E.other(p), opp = st.players[q];
  const oppNexus = opp.field.some(x => faceOf(x).kind === "nexus" && faceOf(x).cost <= 3);
  if (opp.field.some(x => faceOf(x).kind === "nexus" && (faceOf(x).families || []).includes("創界神"))) {  // ゴッドブレイク：創界神を割る
    const c = pl.hand.find(c => c.no === BREAK);
    const a = c && magicX(st, p, c); if (a) yield a;
  }
  if (oppNexus) { const c = pl.hand.find(c => c.no === "BS70-002"), a = c && safePlay(st, p, c); if (a && !(holdSoul && usesSoul(a))) yield a; }
  for (const c of pl.hand.slice().sort((a, b) => rank(a) - rank(b))) {
    if (ban.includes(c.no)) continue;
    let a = null; try { a = playX(st, p, c, !holdSoul); } catch (e) {}
    if (a) yield a;
  }
}
// 相手の場に、ライフの減少を防ぐ白のカードがあるか
const whiteGuard = (st, q) => st.players[q].field.some(x => (faceOf(x).attributes || "").includes("白") && /ライフ(?:のコア)?(?:は|が|を)?減(?:らない|らず|らせない|少しない)/.test(faceOf(x).effect || ""));
const attackEnds = st => (st.turnRules || []).some(r => r.turn === st.turn && r.k === "attackEnd");
// 効果の選択（デッキの札の役割から。2026-12-27 レビュー）。決めないものは null（かんたんの選び方に任せる）
function choosePlan(st, p) {
  const pr = st.prompt, r = pr.reason || "", pl = st.players[p], q = E.other(p), one = u => ({type: "choose", cards: u == null ? [] : [u]});
  const mine = u => pl.field.find(x => x.uid === u);
  if (pr.what === "yesno") {
    if (/防がれなくする/.test(r)) return one(whiteGuard(st, q) ? pr.cands[0] : null);  // カウント-3は、カウント8以上の回復とライフ2個を失うので払わない。相手が白の効果でライフを守っているときだけ払う
    if (r.startsWith("絶甲氷盾") && /支払わずに使用/.test(r)) {  // もう1体アタックできる相手がいるときだけ使う
      const b = st.battle, more = st.players[q].field.some(x => isUnit(faceOf(x)) && x.state === "up" && !(b && x.uid === b.attacker));
      return !attackEnds(st) && st.active !== p && (more || pl.cores.life <= 2) ? one(pr.cands[0]) : one(null);
    }
    if (/ドローする/.test(r) && pl.deck.length <= 2) return one(null);
    return AI.fxPay(st, p);  // 払い切れない召喚は断る
  }
  if (pr.what === "order") {  // カウントとドローを先に（ワイバルトの破壊する数が増える）
    const i = pr.cands.findIndex(x => /カウント\+2/.test(x) && !/^\d+：相手の /.test(x)); return i >= 0 ? one(pr.cands[i]) : null;
  }
  if (pr.what === "sumn") {  // 効果で出すとき：自分のアタックステップなら、余っているコアで上の Lv まで置く
    const n = pr.cands.map(x => parseInt(x, 10)), keep = st.active === p ? 0 : 2, cost = (pr.place || {}).cost || 0, lv = [5, 3, 1].find(k => n.includes(k) && k + cost + 1 + keep <= pl.cores.reserve);
    const fx = AI.fxPay(st, p, lv); if (fx) return fx;  // 払うコアと置くコアを1回で答える
    return one(pr.cands[lv ? n.indexOf(lv) : 0]);
  }
  if (pr.what === "field" && /足りない/.test(r)) {  // 払うコア：消滅しないカードからだけ取る
    const fx = AI.fxPay(st, p); if (fx) return fx;
    const L = pr.cands.map(mine).filter(fc => fc && freeCores(st, p, fc) > 0).sort((x, y) => (faceOf(x).kind === "nexus" ? 0 : 1) - (faceOf(y).kind === "nexus" ? 0 : 1) || (faceOf(x).cost || 0) - (faceOf(y).cost || 0));
    return one(L.length ? L[0].uid : null);
  }
  if (pr.what === "field" && /トラッシュのコア\d+個を置くカード/.test(r)) {  // マグマンモス：まず自分以外に1個（カウント+2）、次に Lv が上がるところへ
    const src = ((st.windows[0] || {}).auto || {}).src, L = pr.cands.map(mine).filter(Boolean), k = +((r.match(/あと(\d+)個/) || [])[1] || 1);
    const need = fc => { const n = E.totalCores(st, p, fc), nx = (faceOf(fc).levels || []).map(l => l[1]).filter(v => v > n).sort((a, b) => a - b)[0]; return nx == null ? 99 : nx - n; };
    const left = Math.min(k, pl.cores.trash - (pl.soul === "trash" ? 1 : 0));
    const others = L.filter(fc => fc.uid !== src), self = L.find(fc => fc.uid === src);
    const done = (((st.windows[0] || {}).auto || {}).ctx || {}).otherN14;
    if (!done && others.length) { const o = others.slice().sort((a, b) => (faceOf(a).kind === "nexus" ? 1 : 0) - (faceOf(b).kind === "nexus" ? 1 : 0) || need(a) - need(b))[0]; return one(o.uid); }
    if (self && need(self) <= left) return one(self.uid);
    const up = others.filter(fc => need(fc) <= left).sort((a, b) => need(a) - need(b))[0];
    return one((up || self || others[0] || {uid: null}).uid);
  }
  if (pr.what === "field" && /ボイド|三賢神ラルヴァンダード/.test(r) && !pr.upto && pr.goal === "help") {  // コア1個を置く先：それで Lv が上がるもの
    const L = pr.cands.map(mine).filter(Boolean), up = L.filter(fc => (faceOf(fc).levels || []).some(l => l[1] === E.totalCores(st, p, fc) + 1));
    const best = (up.length ? up : L).sort((a, b) => (b.state === "up") - (a.state === "up") || (faceOf(b).cost || 0) - (faceOf(a).cost || 0))[0]; return best ? one(best.uid) : null;
  }
  if (pr.what === "trash" || pr.what === "hand") {
    const zone = u => pl.trash.find(c => c.uid === u) || pl.hand.find(c => c.uid === u) || (pl.souls || []).find(c => c.uid === u) || (pr.cards || []).find(c => c.uid === u);
    if (r.startsWith("ファイア・フィン・ワイバーン")) return one(pr.cands.find(u => pl.trash.some(c => c.uid === u)) || pr.cands[0]);  // 魂状態は残す（《契約煌臨》できる）
    if (r.startsWith("バイナレイター") && pr.what === "trash") {
      const has = no => pl.hand.some(c => c.no === no), onF = pl.field.some(x => x.no === GLOW || (x.kou || []).some(k => k.no === GLOW));
      const w = c => c.no === GLOW ? (onF || has(GLOW) ? 1 : 9) : c.no === GOD ? (has(GOD) ? 2 : 8) : c.no === KAISER ? (has(KAISER) ? 3 : 7) : 4;
      return one(pr.cands.slice().sort((a, b) => w(zone(b)) - w(zone(a)))[0]);
    }
    if (r.startsWith("バイナレイター") && pr.what === "hand") {  // カイザーを下にしまうのは、上に乗せるゴッドがあるか、カイザーが余っているとき
      return one(pl.hand.some(c => c.no === GOD) || pl.hand.filter(c => c.no === KAISER).length > 1 ? pr.cands[0] : null);
    }
    if (r.startsWith("灼熱神龍ゴッド・グロウ")) { const w = c => [WYVALT, BARK, BINA].includes(c.no) ? 2 : 1; return one(pr.cands.slice().sort((a, b) => w(zone(b)) - w(zone(a)))[0]); }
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
    if (att && shield && !b.blocker && pl.cores.life <= dmg && !attackEnds(st)) { const a = magicX(st, p, shield); if (a) return a; }
    // ワイバルトはお互いのアタックステップで重ねられる。グロウが魂状態なら、ブロックの前に出して壁と除去にする
    const k = kourinBest(st, p);
    if (k && (b.blocker || isSoul(st, p, k.target))) return k;
    // ワイバルトの煌臨時は、カウント+1してから2につき1体（BP12000以下）を破壊する。アタックしている相手を倒せるなら、疲労している自分のスピリットにも重ねる
    if (att && (pl.count || 0) >= 1 && E.bp(st, b.player, att) <= 12000 && pl.soul !== "life") {
      const L = kourinList(st, p, WYVALT).filter(a => kourinOk(st, p, WYVALT, a.target)); if (L.length) return L[0];
    }
  }
  return null;
}
// 魂状態のグロウに重ねられる札が残っていれば（メインで重ねられなかったとき・ワイバルト）、ほかのスピリットで殴ってフラッシュタイミングを作る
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
async function* plans(st, p, mem) {
  const k = st.prompt.kind, P = profOf(st, p);
  if (k === "mulligan") { yield P.mulligan(st, p); return; }
  if (k === "order") { yield {type: "order", choice: P.order(st, p)}; return; }
  if (k === "main" && st.step === "main") { if (P.mainPlan) yield* P.mainPlan(st, p); }
  else { const f = k === "flash" ? P.flashPlan : k === "attack" ? P.attackPlan : k === "choose" ? P.choosePlan : k === "block" ? P.blockPlan : null; const a = f ? f(st, p) : null; if (a) yield a; }
  // かんたんの打ち手は、フラッシュで煌臨を手当たりしだいに重ねる（ゴッドの上にゴッドなど）ので、煌臨体は見せない
  const a = await AI.next(k === "main" ? withoutHardcast(st, p) : k === "flash" ? hideHand(st, p, P.hideFlash) : st, p, "easy", null, mem);
  yield P.keep(st, p, a) ? a : {type: "end_step"};
  yield AI.fallback(st);
}
// いまの局面の定石の1手（通るもの）
async function policy(st, p, mem) {
  for await (const a of plans(st, p, mem)) if (tryApply(clone(st), p, a)) return a;
  return AI.fallback(st);
}
// Lv上げでリザーブを使い切らない：ラルヴァンダードの分（1コスト＋置くコア）2個、相手がバーストを伏せていればスピッツァーの1コスト分1個
function keepForRalva(st, p, a) {
  const pl = st.players[p];
  const need = (pl.hand.some(c => c.no === RALVA) ? 2 : 0) + (pl.hand.some(c => c.no === SPITZ) && st.players[E.other(p)].burst ? 1 : 0);
  return !(a.type === "core" && a.src === "reserve" && pl.cores.reserve - a.n < need);
}
// 先読みの中の1手：定石の手を順に打ってみて、通ったところで終わる（エンジンは、通らない手では盤面を変えない）
async function step(st, mem) {
  const p = st.prompt.player;
  try { for await (const a of plans(st, p, mem[p])) if (tryApply(st, p, a)) return true; } catch (e) {}
  return tryApply(st, p, AI.fallback(st));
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
  return v + cores * 9 + profOf(st, p).value(st, p);
}
const WIN = 4000;  // 勝ち負けの点。前は10万で、相手の想像の手札に少しでも負け筋があると、その確率だけで手が決まり、殴れる番に何もせず終えていた（2026-12-27 レビュー）
function score(st, p) {
  if (st.winner) return st.winner === p ? WIN - st.turn * 10 : -WIN + st.turn * 10;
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
  // この対戦のカードに出てこない決まりは数えない（エンジンの下見）。先読みの間だけ使い、画面に戻る間は外す
  const gate = E.flagKeysOf ? E.flagKeysOf(st) : null, on = () => E.setFlagGate && E.setFlagGate(gate), off = () => E.setFlagGate && E.setFlagGate(null);
  on(); try { return await think(st, p, mem, opts || {}, async () => { off(); await tick(); on(); }); } finally { off(); }
}
async function think(st, p, mem, opts, pause) {
  const k = st.prompt.kind;
  mem.base = mem.base || {};
  const def = await policy(st, p, mem.base);
  if (k === "mulligan" || k === "order") return def;
  const P = profOf(st, p);
  if (k === "main" && st.step === "main" && P.first) { const g = P.first(st, p); if (g && tryApply(clone(st), p, g)) return g; }  // 先読みにかけず、すぐ出す
  if (k === "choose" && P.choosePlan) { const c = P.choosePlan(st, p); if (c && tryApply(clone(st), p, c)) return c; }  // 打ち方が決まっている選択は、先読みにかけずに答える
  const list = [];
  const seen = new Set();
  const handNo = uid => { const c = st.players[p].hand.find(x => x.uid === uid); return c ? c.no : uid; };
  for (const a of [def].concat(candidates(st, p))) {
    const key = JSON.stringify(a.card ? Object.assign({}, a, {card: handNo(a.card)}) : a);  // 同名の手札は1つだけ読む
    if (!seen.has(key) && tryApply(clone(st), p, a)) { seen.add(key); list.push({a, sum: 0, n: 0}); }
  }
  if (!list.length) return def;
  if (list.length === 1) return list[0].a;
  const budget = opts.budget || 2500, t0 = Date.now(), maxSteps = opts.maxSteps || 100;
  let live = list.slice();
  const seed0 = (st.turn * 977 + (st.rng || 0) * 31 + 7) >>> 0;
  for (let round = 0; round < (opts.maxRounds || 16) && live.length > 1; round++) {
    const world = hide(st, p, seed0 + round * 101);  // 同じ回は、どの候補も同じ「想像の世界」で比べる
    for (const c of live) {
      const v = await rollout(world, p, c.a, maxSteps);
      if (v != null) { c.sum += v; c.n++; }
      if (opts.yield) await pause();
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

// 炎契約グロウ（上の定石）。通常召喚しないカードは noHardcast、殴るならグロウから（2026-12-27 ユーザー確認）
register({key: "glow", name: "炎契約グロウ", contract: GLOW, LIST,
  // 後攻を選ぶ：先に殴れて、エデラ砦で相手のLv1グロウも焼ける（2026-12-27 ユーザー確認）
  mulligan, order: () => "second", first: contractFirst, mainPlan, attackPlan, flashPlan, choosePlan,
  noHardcast, hideEasy: [SHIELD], hideFlash: KOURIN_ORDER, noBurstSet: [SHIELD], kourinOk, keep: keepForRalva,  // 絶甲氷盾は伏せさせない
  mirageOk: (st, p, c) => c.no !== "BS70-002" || st.players[E.other(p)].cores.life <= 2,  // セイバーガーナードは召喚してネクサスを割る役
  candidates(st, p, out) {
    if (st.prompt.kind !== "attack" || soulKourinReady(st, p)) return out;
    const g = out.find(a => st.players[p].field.some(x => x.uid === a.card && x.no === GLOW));
    return g ? [g, {type: "end_step"}] : out;
  },
});
// 他のデッキの打ち手が使う共通の部品
const kit = {E, AI, clone, tryApply, faceOf, isUnit, freeCores, payFrom, playX, magicX, mirageActions, kourinActions, kourinList, withCores, isSoul, usesSoul, attackEnds, safePlay, whiteGuard};
root.StrongAI = {next, policy, step, candidates, choosePlan, score, hide, DECK, register, decks: DECKS_AI, profOf, kit};
})(typeof window !== "undefined" ? window : globalThis);
