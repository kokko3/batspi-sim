// 相手役（Claude）の打ち手。window.AI = {next(st, p, mode, sample)}
// かんたん：決まった考え方（召喚できるだけ召喚・勝てるならアタック・負けるならブロック）。
// Claude：メインとアタックとブロックの方針だけ Claude に聞き、支払いなどの細かい指定はここで組み立てる。
// どちらも、組んだ行動がルール違反になったら「ステップを終える・パスする」へ落とす（ゲームが止まらないように）。
(function (root) {
"use strict";
const E = root.Engine;

function minLv1(f) { return f.levels && f.levels.length ? Math.min(...f.levels.map(l => l[1])) : 0; }
function reserveTotal(pl) { return pl.cores.reserve + (pl.soul === "reserve" ? 1 : 0); }

// 手札の1枚を召喚・配置する行動を組む（リザーブのコアだけで払う）。払えなければ null
function playAction(st, p, c) {
  const pl = st.players[p], f = E.face(c.no);
  if (f.kind !== "spirit" && f.kind !== "nexus") return null;
  if (f.kind === "spirit" && E.summonCapped && E.summonCapped(st, p)) return null;  // 初年度「スピリットを5体以上召喚できない」
  const ks = keishouPick(st, p, c.no), [cost] = E.payCost(st, p, c.no, "A", ks);
  const lv1 = f.kind === "spirit" ? Math.max(1, minLv1(f)) : 0;
  const r = pl.cores.reserve, soul = pl.soul === "reserve";
  const host = f.brave ? braveHost(st, p, f) : null;  // 3期 ブレイヴ：合体できるスピリットがいれば直接合体（コアは置かない）
  if (host && cost <= r + (soul ? 1 : 0)) return Object.assign({type: "summon", card: c.uid, fuse: host.uid}, cost <= r ? {pay: cost ? {reserve: cost} : {}} : {pay: cost - 1 ? {reserve: cost - 1} : {}, pay_soul: "reserve"});
  if (cost + lv1 > r + (soul ? 1 : 0)) return null;
  const a = {type: f.kind === "spirit" ? "summon" : "place", card: c.uid, pay: {}, cores: {}};
  if (ks.length) a.keishou = ks;
  if (E.magicOk && !E.magicOk(st, p, c, a)) return null;  // 初年度のマジック制限（ターンに1回など）
  if (cost <= r) {
    if (cost) a.pay.reserve = cost;
    const left = r - cost;
    if (lv1) {
      if (left >= lv1) a.cores.reserve = lv1;
      else { if (left) a.cores.reserve = left; a.soul_to = "reserve"; }  // 足りない1個をソウルコアで
    }
  } else {  // ソウルコアも払いに使う
    if (cost - 1) a.pay.reserve = cost - 1;
    a.pay_soul = "reserve";
    if (lv1) a.cores.reserve = lv1;
  }
  return a;
}

// ブレイヴの合体先：合体条件に合う自分のスピリットのうち、BP のいちばん高いもの
function braveHost(st, p, bf, except = null) {
  const hs = st.players[p].field.filter(x => x.uid !== except && !E.face(x.no, x.side || "A").brave && !E.fuseBlock(st, p, x, bf));
  return hs.sort((a, b) => E.bp(st, p, b) - E.bp(st, p, a))[0] || null;
}
// メインステップ：スピリット状態のブレイヴを合体させる
function fuseAction(st, p) {
  for (const b of st.players[p].field) { const bf = E.face(b.no, b.side || "A"); if (!bf.brave) continue;
    const h = braveHost(st, p, bf, b.uid); if (h) return {type: "fuse", brave: b.uid, target: h.uid}; }
  for (const fc of st.players[p].field) { if (!fc.brv || !E.face(fc.brv.no, fc.brv.side || "A").twin) continue;  // 左右合体：もう片方にも合体させる
    if (st.players[p].field.some(x => x !== fc && x.brv && x.brv.uid === fc.brv.uid)) continue;
    const h = braveHost(st, p, E.face(fc.brv.no, fc.brv.side || "A"), fc.uid); if (h && !h.brv) return {type: "fuse", brave: fc.uid, target: h.uid}; }
  return null;
}
// 《継召》：トラッシュの EX シンボルを持つカードを、コストが下がるあいだ1枚ずつ除外に使う
function keishouPick(st, p, no) {
  const f = E.face(no); if (!E.hasKeishou(f)) return [];
  const pool = st.players[p].trash.filter(c => E.keiSymsW9(st, c, f).some(x => x.endsWith("EX"))).map(c => c.uid);
  let ks = [], best; try { best = E.payCost(st, p, no, "A", [])[0]; } catch (e) { return []; }
  for (const u of pool) {
    try { const c2 = E.payCost(st, p, no, "A", ks.concat(u))[0]; if (c2 < best) { ks = ks.concat(u); best = c2; } } catch (e) { /* 色が合わない・数の上限 */ }
  }
  return ks;
}

// ---------------------------------------------------------------- マジック（2026-12-07 追加。前は使わなかった）
// 使える面（メイン／フラッシュ）を選び、払い方を決める。払えなければ null
function magicPay(st, p, c, keep) {
  const pl = st.players[p], f = E.face(c.no);
  const ks = keishouPick(st, p, c.no); let cost; try { cost = E.payCost(st, p, c.no, "A", ks)[0]; } catch (e) { return null; }
  const a = {type: "magic", card: c.uid, pay: {}};
  if (ks.length) a.keishou = ks;
  if (E.soulMagicOk(st, p, f) && (!E.magicOk || E.magicOk(st, p, c, {soul_magic: true}))) {  // ソウルマジック：ソウルコアだけで（場のスピリットから外すときは消滅しない分だけ）
    const holder = pl.field.find(x => x.uid === pl.soul);
    if (pl.soul === "reserve" || (holder && E.totalCores(st, p, holder) > E.lv1Cost(holder))) return Object.assign(a, {soul_magic: true, pay: {}});
  }
  if (cost > pl.cores.reserve - (keep || 0)) return null;
  if (cost) a.pay.reserve = cost;
  return a;
}
// マジックの面の中身：相手を指定する（除去）／自分の BP を上げる量／ドロー
function magicKind(st, p, f, timing) {
  const ab = f.abilities.find(x => x.kind === "magic" && x.timing.includes(timing)) || (timing === "main" && f.abilities.find(x => x.kind === "magic"));
  if (!ab || !ab.steps) return null;
  const sel = ab.steps.find(x => x.op === "sel" && x.who === "op" && x.type !== "nexus");
  if (sel) { let n = 0; try { n = E.selCands(st, p, sel).length; } catch (e) {} return n ? {k: "kill", sel} : null; }
  const bp = ab.steps.find(x => x.op === "bp" && x.d > 0);
  if (bp && ab.steps.some(x => x.op === "sel" && x.who === "me")) return {k: "pump", d: bp.d * (bp.mult ? 1 : 1)};
  if (ab.steps.some(x => x.op === "draw")) return {k: "draw"};
  return null;
}
function findMagic(st, p, timing, want, keep) {
  for (const c of st.players[p].hand) {
    const f = E.face(c.no); if (f.kind !== "magic" || (timing === "main" ? !(f.main || f.flash) : !f.flash)) continue;
    if (timing === "main" && /メインステップでは使用できない/.test(f.effect || "")) continue;
    const k = magicKind(st, p, f, timing); if (!k || !want(k)) continue;
    const a = magicPay(st, p, c, keep); if (a) return [a, k];
  }
  return null;
}
let focus = null;  // フラッシュで狙う相手（アタック/ブロックしているスピリット）
function flashMagic(st, p, mem) {
  const b = st.battle; if (!b) return null;
  const key = `${st.turn}|${b.attacker}|${b.blocker}`; mem.flash = mem.flash && mem.flash.key === key ? mem.flash : {key, n: 0};
  if (mem.flash.n >= 2 || !st.players[b.player].field.some(x => x.uid === b.attacker)) return null;  // アタックしているスピリットがいなくなった
  const q = E.other(p), atkP = b.player, at = E.cardAt(st, b.attacker), bl = b.blocker && E.cardAt(st, b.blocker);
  if (!at) return null;
  const abp = E.bp(st, atkP, at[2]), bbp = bl ? E.bp(st, E.other(atkP), bl[2]) : 0;
  let r = null;
  if (p !== atkP) {  // 守る側
    const myBlk = !bl && E.blockers(st).some(fc => E.bp(st, p, fc) > abp);
    if (!bl && !myBlk) { r = findMagic(st, p, "flash", k => k.k === "kill"); focus = b.attacker; }  // 止められないアタックは消す
    else if (bl && bbp <= abp) { r = findMagic(st, p, "flash", k => k.k === "pump" && bbp + k.d > abp) || findMagic(st, p, "flash", k => k.k === "kill"); focus = b.attacker; }
  } else if (bl && abp <= bbp) {  // アタックしてブロックされ、負けそう
    r = findMagic(st, p, "flash", k => k.k === "pump" && abp + k.d > bbp) || findMagic(st, p, "flash", k => k.k === "kill"); focus = b.blocker;
  }
  if (r) { mem.flash.n++; return r[0]; }
  return null;
}


// フラッシュで煌臨・顕現（7期〜）：バトル中の自分のスピリットがあればそれに、なければ BP の高いものへ。ターン・バトルごとに1回まで
function flashKourin(st, p, mem) {
  const pl = st.players[p]; if (!pl.hand.length) return null;
  const key = `${st.turn}|${st.battle ? st.battle.attacker + "|" + st.battle.blocker : ""}`;
  mem.kou = mem.kou && mem.kou.key === key ? mem.kou : {key, n: 0};
  if (mem.kou.n >= 1) return null;
  const inB = st.battle ? [st.battle.attacker, st.battle.blocker] : [];
  for (const c of pl.hand) {
    const f = E.face(c.no, c.side || "A");
    if ((f.abilities || []).some(a => a.kind === "kourin")) {
      const o = E.kourinOpts(st, p, c); if (!o || o.why || !o.targets.length) continue;
      if (pl.soul === "life") continue;  // ライフのソウルコアを払うとライフが減るので、AI は使わない
      const ts = o.targets.filter(t => !t.soul && E.face(t.no, t.side || "A").kind !== "nexus").sort((a, b) => (inB.includes(b.uid) - inB.includes(a.uid)) || E.bp(st, p, b) - E.bp(st, p, a));
      if (!ts.length) continue;
      mem.kou.n++; return {type: "kourin", card: c.uid, target: ts[0].uid};
    }
    if ((f.abilities || []).some(a => a.kind === "kengen")) {
      const o = E.kengenOpts(st, p, c); if (!o || o.why || !o.targets.length) continue;
      const lv1 = Math.max(1, minLv1(f));
      if (pl.cores.reserve < lv1) continue;
      mem.kou.n++; return {type: "kengen", card: c.uid, target: o.targets[0].uid, cores: {reserve: lv1}};
    }
  }
  return null;
}

// 打ってみて通るか（写しの盤面で。画面には出さない）
function works(st, p, a) {
  const h = E.onStep, log = st.log; let s; st.log = []; try { s = JSON.parse(JSON.stringify(st)); } finally { st.log = log; }
  E.onStep = null; try { E.apply(s, p, a); return true; } catch (e) { return false; } finally { E.onStep = h; }
}
// 自分のメインステップの《煌臨》（『自分のターン』・［メイン］のもの。2026-12-31 ユーザー指示）
// 魂状態のカードに重ねれば1体増えるので先に。フィールドのスピリットには、弱くならないときだけ重ねる（BP が下がるなら『煌臨時』があるときだけ）
function mainKourin(st, p) {
  const pl = st.players[p]; if (pl.soul === "life") return null;  // ライフのソウルコアは払わない
  const own = pl.field.find(x => x.uid === pl.soul), opts = [];
  const bpAt = (f, n) => Math.max(0, ...(f.levels || []).filter(l => l[1] <= n).map(l => l[2] || 0));
  for (const c of pl.hand) {
    const f = E.face(c.no, c.side || "A"); if (!(f.abilities || []).some(a => a.kind === "kourin")) continue;
    let o; try { o = E.kourinOpts(st, p, c); } catch (e) { continue; } if (!o || o.why) continue;
    const lv1 = minLv1(f), trig = (f.abilities || []).some(a => (a.trig || []).includes("kourin"));
    for (const t of o.targets) {
      const tf = E.face(t.no, t.side || "A"), a = {type: "kourin", card: c.uid, target: t.uid};
      if (!t.soul && own && own.uid !== t.uid && E.totalCores(st, p, own) - 1 < E.lv1Cost(own)) continue;  // ソウルコアを払うと、別のスピリットが消滅する
      if (t.soul || tf.kind === "nexus") {
        const need = Math.max(1, lv1) - (t.soul ? 0 : t.cores || 0); if (need > pl.cores.reserve) continue;
        if (need > 0) a.cores = {reserve: need}; opts.push({a, v: 1e6 + bpAt(f, lv1)}); continue;
      }
      const left = E.totalCores(st, p, t) - (pl.soul === t.uid ? 1 : 0), lack = Math.max(1, lv1) - left;  // ソウルコアを払ったあと Lv1 に足りないなら、先にリザーブからコアを置く
      if (lack > pl.cores.reserve) continue;
      const n = left + pl.cores.reserve, gain = bpAt(f, n) - bpAt(tf, n);
      if (gain < 0 && !(trig && (f.cost || 0) >= (tf.cost || 0))) continue;
      opts.push({a: lack > 0 ? {type: "core", src: "reserve", dst: t.uid, n: lack, soul: false} : a, v: gain + (trig ? 3000 : 0)});
    }
  }
  for (const x of opts.sort((x, y) => y.v - x.v)) if (works(st, p, x.a)) return x.a;
  return null;
}

// 創界神の【神技】【契約技】（コアをボイドに置く起動効果）：メインで使える・コアが足りるものを、同じ効果は1ターンに1回まで試す
const godTried = new WeakMap();
function godAction(st, p) {
  const tried = godTried.get(st) || (godTried.set(st, new Set()), godTried.get(st));
  for (const fc of st.players[p].field) {
    let abs; try { abs = E.fieldAbilities(st, fc.uid); } catch (e) { continue; }
    for (const ab of abs) {
      if (ab.kind !== "activated" || ab.godPay == null || fc.cores < ab.godPay || !(ab.act || "").includes("メイン")) continue;
      const key = `${st.turn}|${fc.uid}|${ab.id}`; if (tried.has(key)) continue; tried.add(key);
      return {type: "activate", card: fc.uid, ability: ab.id};
    }
  }
  return null;
}
// 余ったリザーブのコアで Lv を上げる（いちばん BP が伸びるところへ1個ずつ）
function levelUpAction(st, p) {
  const pl = st.players[p];
  if (pl.cores.reserve <= 0) return null;
  let best = null;
  for (const fc of pl.field) {
    const f = E.face(fc.no, fc.side || "A");
    if (f.kind !== "spirit") continue;
    const now = E.totalCores(st, p, fc), lv = E.level(st, p, fc);
    const next = (f.levels || []).filter(l => l[0] > lv).sort((x, y) => x[1] - y[1])[0];
    if (!next) continue;
    const need = next[1] - now;
    if (need <= 0 || need > pl.cores.reserve) continue;
    const gain = (next[2] || 0) - E.bp(st, p, fc);
    if (!best || gain / need > best.score) best = {score: gain / need, a: {type: "core", src: "reserve", dst: fc.uid, n: need, soul: false}};
  }
  return best && best.a;
}

function upSpirits(st, p) {
  return st.players[p].field.filter(fc => fc.state === "up" && E.face(fc.no, fc.side || "A").kind === "spirit");
}
function symbolsOf(st, p, fc) { return E.face(fc.no, fc.side || "A").symbols.length; }

// ---------------------------------------------------------------- かんたん
function easyMain(st, p, plan) {
  const pl = st.players[p];
  if (pl.burst == null && st.step === "main") {
    const b = pl.hand.find(c => E.hasBurst(E.face(c.no)));
    if (b && pl.hand.length > 2) return {type: "burst_set", card: b.uid};
  }
  if (st.step === "main") { const k = mainKourin(st, p); if (k) return k; }  // 召喚でソウルコアを使う前に
  let cand = pl.hand.slice();
  if (plan && plan.summon) {  // Claude が選んだ順
    const order = plan.summon.filter(u => cand.some(c => c.uid === u));
    cand = order.map(u => cand.find(c => c.uid === u));
  } else cand.sort((a, b) => E.face(b.no).cost - E.face(a.no).cost);
  // ソウルマジックで払える除去は先に（ブロッカーを消してからアタック）
  const q = E.other(p), oppUp = upSpirits(st, q).length;
  if (st.step === "main" && oppUp) { const r = findMagic(st, p, "main", k => k.k === "kill"); if (r && r[0].soul_magic) { focus = null; return r[0]; } }
  for (const c of cand) {
    try { const a = playAction(st, p, c); if (a) return a; } catch (e) { /* 読めないカードは飛ばす */ }
  }
  if (st.step === "main") {
    const r = (oppUp && findMagic(st, p, "main", k => k.k === "kill")) || findMagic(st, p, "main", k => k.k === "draw");
    if (r) { focus = null; return r[0]; }
  }
  const fu = st.step === "main" && fuseAction(st, p);
  if (fu) return fu;
  if (st.step === "main") for (const c of st.players[p].hand) {  // メインステップの《顕現》（17期の［メイン］と、『自分のターン』のもの）：コアが足りれば出す
    const o = E.kengenOpts(st, p, c); if (!o || o.why || !o.targets.length) continue;
    const lv1 = Math.max(1, minLv1(E.face(c.no, c.side || "A"))); if (st.players[p].cores.reserve >= lv1) { const a = {type: "kengen", card: c.uid, target: o.targets[0].uid, cores: {reserve: lv1}}; if (works(st, p, a)) return a; }
  }
  const gd = st.step === "main" && godAction(st, p);
  if (gd) return gd;
  const lu = levelUpAction(st, p);
  if (lu) return lu;
  return {type: "end_step"};
}
// 次の相手のターンに受けそうな打点：相手のスピリット全部（回復する）のシンボル＋手札があれば新しく1体ぶん
function threatNext(st, p) {
  const q = E.other(p), op = st.players[q];
  const field = op.field.filter(fc => ["spirit", "token"].includes(E.face(fc.no, fc.side || "A").kind)).reduce((n, fc) => n + Math.max(1, symbolsOf(st, q, fc)), 0);
  return field + (op.hand.length ? 1 : 0);
}
// このスピリットでアタックしてよいか。① ブロックされて負けるだけのアタックはしない ② 守りを残す（攻めきれる時は別）
function attackOk(st, p, a, mine) {
  const q = E.other(p), theirs = upSpirits(st, q), life = st.players[q].cores.life;
  const lethal = mine.reduce((s, fc) => s + symbolsOf(st, p, fc), 0) >= life + theirs.length;
  if (lethal) return true;
  const abp = E.bp(st, p, a);
  if (theirs.some(fc => E.bp(st, q, fc) >= abp)) return false;  // 相手に、これ以上の BP の回復状態のスピリットがいる
  const myLife = st.players[p].cores.life, need = Math.max(0, threatNext(st, p) - (myLife - 1));  // ライフ1は残したい
  const keep = mine.length - 1;  // これでアタックした後に残る回復状態のスピリット
  return keep >= need;
}
function easyAttack(st, p, plan) {
  const q = E.other(p), mine = upSpirits(st, p).filter(fc => E.canAttack(st, p, fc)).sort((a, b) => E.bp(st, p, b) - E.bp(st, p, a));
  if (!mine.length) return {type: "end_step"};
  { const ms = E.mustAttackers ? E.mustAttackers(st, p) : []; if (ms.length) return {type: "attack", card: ms[0].uid}; }  // 「必ずアタックする」
  if (plan && plan.attack) {  // Claude の順に。ただし負けるだけのアタック・守りを捨てるアタックは止める
    while (plan.attack.length) {
      const u = plan.attack.shift(), a = mine.find(fc => fc.uid === u);
      if (a && attackOk(st, p, a, mine)) return {type: "attack", card: u};
    }
    return {type: "end_step"};
  }
  const a = mine.find(fc => attackOk(st, p, fc, mine));
  return a ? {type: "attack", card: a.uid} : {type: "end_step"};
}
function easyBlock(st, p, plan) {
  const b = st.battle, q = E.other(p);
  const att = st.players[q].field.find(fc => fc.uid === b.attacker);
  const mine = E.blockers(st);
  if (!att || !mine.length) return {type: "no_block"};
  if (E.mustBlock(st)) { const w = mine.filter(fc => E.bp(st, p, fc) > E.bp(st, q, att)); return {type: "block", card: (w[0] || mine.slice().sort((x, y) => E.bp(st, p, x) - E.bp(st, p, y))[0]).uid}; }
  if (plan && "block" in plan) {
    const u = plan.block && mine.find(fc => fc.uid === plan.block);
    return u ? {type: "block", card: u.uid} : {type: "no_block"};
  }
  const abp = E.bp(st, q, att), life = st.players[p].cores.life, sym = symbolsOf(st, q, att);
  const win = mine.filter(fc => E.bp(st, p, fc) > abp).sort((x, y) => E.bp(st, p, x) - E.bp(st, p, y));
  if (win.length) return {type: "block", card: win[0].uid};
  if (life <= sym) return {type: "block", card: mine.sort((x, y) => E.bp(st, p, x) - E.bp(st, p, y))[0].uid};
  return {type: "no_block"};
}
// 効果の対象を選ぶ：相手に害なら相手の BP の高いもの、味方を助けるなら自分の BP の高いもの、
// 自分のものを害する対象に選ばされたら（相手が指定する効果など）BP の低いもの
// ---- 効果の召喚・配置のコスト（2027-01-02 報告 wc7w7・9mvdu）：消滅させずに取れるコアだけで払う。払い切れないなら、初めから「召喚しない」と答える
function spareCores(st, p, fc) {  // 場のカードから、消滅させずに取れるコアの数（ソウルコアは数えない）。創界神ネクサスのコアは使えない
  const f = E.face(fc.no, fc.side || "A"); if (f.kind === "nexus") return (f.families || []).includes("創界神") ? 0 : fc.cores || 0;
  const lv1 = f.levels && f.levels.length ? Math.min(...f.levels.map(l => l[1])) : 0;
  return Math.max(0, (fc.cores || 0) - Math.max(0, lv1 - (st.players[p].soul === fc.uid ? 1 : 0)));
}
function spareSort(st, p, not) {  // ネクサス → コストの低いスピリットの順
  const f = fc => E.face(fc.no, fc.side || "A");
  return st.players[p].field.filter(fc => !(not || []).includes(fc.uid) && spareCores(st, p, fc) > 0).sort((x, y) => (f(x).kind === "nexus" ? 0 : 1) - (f(y).kind === "nexus" ? 0 : 1) || (f(x).cost || 0) - (f(y).cost || 0));
}
function fxPlace(st, p, pr, put) {  // コスト pr.place.cost を払い、put 個を置く組み合わせ。無ければ null
  const pl = st.players[p], cost = pr.place.cost || 0, out = {cores: {}, soul: null, pay: {}}, src = [["reserve", pl.cores.reserve]].concat(pr.place.rsvOnly ? [] : spareSort(st, p, pr.place.exclude).map(fc => [fc.uid, spareCores(st, p, fc)]));
  let a = put, b = cost;
  for (const [loc, n] of src) { let k = Math.min(n, a); if (k) { out.cores[loc] = k; a -= k; } const m = Math.min(n - k, b); if (m) { out.pay[loc] = m; b -= m; } }
  if (a + b === 1 && pl.soul === "reserve") { if (a) { out.soul = "reserve"; a = 0; } else { out.pay_soul = "reserve"; b = 0; } }
  if (!cost) delete out.pay; return a + b ? null : out;
}
function fxPay(st, p, want) {  // 効果の召喚・配置にかかわる選択だけに答える。ほかは null。want：置きたい個数（払えなければ Lv1 の分）
  const pr = st.prompt; if (!pr || pr.kind !== "choose" || pr.player !== p) return null;
  const ans = (cards, o) => Object.assign({type: "choose", cards}, o || {});
  if (pr.what === "sumn" && pr.place && (pr.place.cost != null || pr.upto)) {
    const P = pr.place, place = (want > P.lv1 && want <= P.lv1 + P.extra && fxPlace(st, p, pr, want)) || fxPlace(st, p, pr, P.lv1);
    return place ? ans([pr.cands[0]], {place}) : pr.upto ? ans([]) : null;
  }
  if (pr.what === "field" && pr.upto && /足りない。コアを1個取る/.test(pr.reason || "")) {
    const miss = +((pr.reason.match(/あと(\d+)個/) || [])[1] || 1), L = spareSort(st, p).filter(fc => pr.cands.includes(fc.uid));
    return ans(L.reduce((t, fc) => t + spareCores(st, p, fc), 0) >= miss ? [L[0].uid] : []);
  }
  if (pr.what === "yesno" && pr.upto && !pr.ask && /召喚|配置/.test(pr.reason || "")) {  // 写しで「はい」と答えて、払い切れるか見る
    const t = JSON.parse(JSON.stringify(st)), k = t.log.length;
    try {
      E.apply(t, p, ans([pr.cands[0]]));
      for (let i = 0; i < 12 && t.prompt && t.prompt.kind === "choose" && t.prompt.player === p && ["sumn", "field"].includes(t.prompt.what); i++) { const a = fxPay(t, p); if (!a) break; E.apply(t, p, a); }
    } catch (e) { return null; }
    if (t.log.slice(k).some(l => l.p === p && /支払いを(やめた|終えられない)|コアを払うのをやめた|(払え|置け)ないので(召喚|配置)できない/.test(l.msg || ""))) return ans([]);
  }
  return null;
}
function chooseCards(st, p, pr) {
  if (pr.ask) return [];  // 読めない条件は、確かめられないので「満たしていない」で控えめに
  if (pr.what === "hand") {  // デッキの下に戻す手札：コストの高いものから
    const P = st.players[p].hand.concat(st.players[p].trash, pr.cards || []); return pr.cands.slice().sort((a, b) => E.face(P.find(c => c.uid === b).no).cost - E.face(P.find(c => c.uid === a).no).cost).slice(0, pr.n);  // pr.cards：相手の手札・トラッシュから選ぶとき（16期）  // trash：hsel alsoTrash（4期 BS16-X05）
  }
  if (pr.what === "fusehost") {  // 効果で召喚するブレイヴの合体先：ブレイヴの付いていないスピリットのうち BP の高いもの。無ければ単体で召喚
    const hs = pr.cands.map(u => E.cardAt(st, u)[2]).filter(fc => !fc.brv).sort((x, y) => E.bp(st, p, y) - E.bp(st, p, x)); return hs.length ? [hs[0].uid] : [];
  }
  if (pr.what === "corefrom") {  // ブレイヴを残すコア：リザーブから。無ければコアのいちばん多い自分のカードから（消滅しにくい）
    if (pr.cands.includes("リザーブ")) return ["リザーブ"];
    const fs = pr.cands.map(u => E.cardAt(st, u)[2]).sort((a, b) => b.cores - a.cores); return fs.length && fs[0].cores > 1 ? [fs[0].uid] : [];
  }
  if (pr.what === "open" || pr.what === "trash" || pr.what === "yesno" || pr.what === "color" || pr.what === "num" || pr.what === "order" || pr.what === "blkpair" || pr.what === "pick1" || pr.what === "sumn" || pr.what === "bsn" || pr.what === "tokn") return pr.cands.slice(0, pr.n);  // 色は相手のシンボルが多い順に並んでいる
  if (pr.cands.some(u => { try { E.cardAt(st, u); return false; } catch (e) { return true; } })) return pr.cands.slice(0, pr.upto ? pr.n : Math.min(pr.n, pr.cands.length));  // 煌臨元カードなど、置き場の無い札の選び
  const info = pr.cands.map(u => { const [q, , fc] = E.cardAt(st, u); return {u, mine: q === p, bp: E.bp(st, q, fc)}; });
  if (pr.rdQ) return info.sort((a, b) => a.bp - b.bp).slice(0, 1).map(x => x.u);  // 古の魔王城：相手の効果はいちばん BP の低い自分のスピリット1体だけに受けさせる
  const good = x => (pr.goal === "help" ? x.mine : !x.mine);
  let pool = info.filter(good);
  if (pr.upto && !pool.length) return [];
  if (!pool.length) pool = info;
  pool.sort((a, b) => (good(a) ? b.bp - a.bp : a.bp - b.bp));
  if (focus && pr.goal !== "help") { const i = pool.findIndex(x => x.u === focus); if (i > 0) pool.unshift(pool.splice(i, 1)[0]); }
  const want = pr.upto ? Math.min(pr.n, pool.length) : Math.min(pr.n, pr.cands.length);
  const out = pool.slice(0, want).map(x => x.u);
  for (const x of info) if (out.length < want && !out.includes(x.u)) out.push(x.u);
  return out;
}
function fallback(st) {
  const k = st.prompt && st.prompt.kind, p = st.prompt && st.prompt.player;
  return {order: {type: "order", choice: "first"}, mulligan: {type: "mulligan", redraw: false}, main: {type: "end_step"},
    attack: E.mustAttackers && E.mustAttackers(st, p).length ? {type: "attack", card: E.mustAttackers(st, p)[0].uid} : {type: "end_step"}, flash: {type: "pass"}, block: E.mustBlock(st) && E.blockers(st).length ? {type: "block", card: E.blockers(st)[0].uid} : {type: "no_block"}, window: {type: "done"},
    choose: k === "choose" ? {type: "choose", cards: st.prompt.upto ? [] : st.prompt.cands.slice(0, st.prompt.n)} : null}[k] || {type: "done"};
}

// ---------------------------------------------------------------- Claude に方針を聞く
function brief(st, p) {
  const q = E.other(p), me = st.players[p], op = st.players[q];
  const fcs = (pl, who) => pl.field.map(fc => {
    const f = E.face(fc.no, fc.side || "A");
    return `- ${fc.uid} ${f.name}（${f.category}・${f.attributes}・Lv${E.level(st, who, fc)} BP${E.bp(st, who, fc)}・コア${E.totalCores(st, who, fc)}・${{up: "回復", tapped: "疲労", heavy: "重疲労"}[fc.state]}・シンボル${f.symbols.join("") || "なし"}）`;
  }).join("\n") || "（なし）";
  const hand = me.hand.map(c => {
    const f = E.face(c.no); let cost = f.cost; try { cost = E.payCost(st, p, c.no)[0]; } catch (e) {}
    return `- ${c.uid} ${f.name}（${f.category}・${f.attributes}・支払いコスト${cost}・Lv1コア${minLv1(f)}）効果：${(f.effect || "").replace(/\s+/g, " ").slice(0, 160)}`;
  }).join("\n");
  return `ターン${st.turn}。あなた（${p}）：ライフ${me.cores.life}・リザーブ${me.cores.reserve}${me.soul === "reserve" ? "＋ソウルコア" : ""}・トラッシュのコア${me.cores.trash}・デッキ${me.deck.length}枚。
相手：ライフ${op.cores.life}・リザーブ${op.cores.reserve}・手札${op.hand.length}枚・デッキ${op.deck.length}枚。
あなたのフィールド：\n${fcs(me, p)}\n相手のフィールド：\n${fcs(op, q)}\nあなたの手札：\n${hand}`;
}
const RULES = `あなたはバトルスピリッツの対戦相手。勝ちを目指して打つ。カードの効果は自動では処理されないので、主に召喚・Lv・BP・シンボルで判断する。
答えは JSON だけ。前置き・コードブロックは書かない。"say" は相手プレイヤーへのひとこと（日本語・30字以内・ふつうの話し言葉。同じ言い回しを繰り返さない）。
打ち方の心得：ブロックされて負けるだけのアタックはしない。相手が次のターンに自分のライフを削りきれそうなら、ブロックするスピリットを残す。攻めきれるなら全員で行く。`;

async function ask(sample, text, tier) {
  const r = await sample(RULES + "\n\n" + text, {modelTier: tier || "quick", cache: false});
  const m = (r.text || "").match(/\{[\s\S]*\}/);
  if (!m) throw new Error("JSON が無い");
  return JSON.parse(m[0]);
}
async function planMain(st, p, sample, tier) {
  return ask(sample, brief(st, p) + `\n\nメインステップ。召喚・配置したいカードを、出す順に手札の ID で並べる（コストが払えないものは自動で飛ばす。余ったコアは自動で Lv 上げに使う）。
{"summon": ["c12", ...], "say": "…"}`, tier);
}
async function planAttack(st, p, sample, tier) {
  return ask(sample, brief(st, p) + `\n\nアタックステップ。アタックさせる自分の回復状態のスピリットを、アタックする順に ID で並べる（しないなら空）。
{"attack": ["c3", ...], "say": "…"}`, tier);
}
async function planBlock(st, p, sample, tier) {
  const q = E.other(p), att = st.players[q].field.find(fc => fc.uid === st.battle.attacker);
  const f = att && E.face(att.no, att.side || "A");
  return ask(sample, brief(st, p) + `\n\n相手の ${att ? att.uid + " " + f.name + "（BP" + E.bp(st, q, att) + "・シンボル" + f.symbols.length + "）" : ""} がアタックしてきた。ブロックするなら自分の回復状態のスピリットの ID、しないなら null。
{"block": "c5" または null, "say": "…"}`, tier);
}

// 1手を決める。plan は1ステップのあいだ持ち回す入れ物（Claude の方針を覚えておく）
async function next(st, p, mode, sample, mem, tier) {
  const pr = st.prompt, k = pr.kind;
  if (k === "order") return {type: "order", choice: "first"};
  if (k === "mulligan") {
    const cheap = st.players[p].hand.filter(c => E.face(c.no).cost <= 3).length;
    const contract = st.players[p].hand.some(c => String(E.face(c.no).category).includes("契約"));  // 引き直すと契約カードを失うので、引き直さない
    return {type: "mulligan", redraw: !contract && cheap === 0};
  }
  const key = `${st.turn}|${st.step}|${k}|${st.battle ? st.battle.attacker : ""}`;
  if (mode === "claude" && sample && mem.key !== key && (k === "main" || k === "attack" || k === "block")) {
    mem.key = key; mem.plan = null;
    try {
      mem.plan = await (k === "main" ? planMain : k === "attack" ? planAttack : planBlock)(st, p, sample, tier);
      if (mem.plan && mem.plan.say) mem.say = String(mem.plan.say).slice(0, 60);
    } catch (e) { mem.error = e.code || e.message; }
  }
  const plan = mode === "claude" && mem.key === key ? mem.plan : null;
  if (k === "main") return easyMain(st, p, plan);
  if (k === "attack") return easyAttack(st, p, plan);
  if (k === "block") return easyBlock(st, p, plan);
  if (k === "choose" && pr.pull && pr.pull.need) {  // 創界神ネクサスのコアをちょうど need 個：コアの多いものから取る
    const cores = {}; let left = pr.pull.need; for (const x of pr.pull.srcs.slice().sort((a, b) => b.max - a.max)) { const n = Math.min(x.max, left); if (n) cores[x.loc] = n; left -= n; }
    return {type: "choose", cards: [], place: {cores, soul: null}};
  }
  if (k === "choose" && pr.pull) {  // 【覚醒】など：Lv1 を保てる分だけ、ソウルコア以外を集める
    const cores = {}; for (const x of pr.pull.srcs) { const fc = st.players[p].field.find(c => c.uid === x.loc), f = fc && E.face(fc.no, fc.side || "A"), lv = f && f.kind !== "nexus" && f.levels && f.levels.length ? Math.min(...f.levels.map(l => l[1])) : 0;
      const n = Math.min(x.max, fc ? Math.max(0, fc.cores - Math.max(0, lv - (pr.pull.soulAt === x.loc ? 1 : 0))) : x.max); if (n > 0) cores[x.loc] = n; }
    return {type: "choose", cards: [], place: {cores, soul: null}};
  }
  if (k === "choose") return fxPay(st, p) || {type: "choose", cards: chooseCards(st, p, pr)};
  if (k === "flash") { try { const a = flashMagic(st, p, mem) || flashKourin(st, p, mem); if (a) return a; } catch (e) { /* 飛ばす */ } return {type: "pass"}; }
  return {type: "done"};
}

// 色を決めて、スタンダードで使えるスピリット中心の40枚を組む（相手役のデッキ）
let st0format = "standard";
function autoDeck(color, seed, format) {
  st0format = format || "standard";
  const all = Object.keys(E.cards()).filter(no => {
    const c = E.getCard(no), f = E.face(no);
    return f.attributes && f.attributes.includes(color) && (f.kind === "spirit" || f.kind === "nexus" || f.kind === "ultimate") && f.cost >= 0 && f.cost <= 8 &&
      (/^eternal/.test(st0format) ? E.limitOf(no, st0format) !== 0 && (!root.EffectParser || root.EffectParser.eternalReady(no, st0format)) : E.limitOf(no, st0format) !== 0) && f.levels && (f.kind === "nexus" || f.levels.length) && (f.category === "スピリット" || f.category === "ネクサス" || (f.category === "ブレイヴ" && /^eternal[346]$/.test(st0format)) || (f.category === "アルティメット" && st0format === "eternal6"));  // アルティメットは6期（2026-12-14）  // ブレイヴは3期から（2026-12-11）。アルティメット・契約はまだ扱えない
  });
  let s = seed || 1; const r = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const by = {}; for (const no of all) { const f = E.face(no); const b = f.cost <= 2 ? 0 : f.cost <= 4 ? 1 : f.cost <= 6 ? 2 : 3; (by[b] = by[b] || []).push(no); }
  const want = [5, 5, 3, 1], out = [], names = new Set();
  for (let b = 0; b < 4; b++) {
    const pool = (by[b] || []).slice().sort(() => r() - .5);
    let n = 0;
    for (const no of pool) {
      const nm = E.getCard(no).name; if (names.has(nm) || E.face(no).kind === "nexus" && n > 0) continue;
      names.add(nm); const lim = E.limitOf(no, st0format); const k = lim == null ? 3 : Math.min(3, lim);
      for (let i = 0; i < k && out.length < 40; i++) out.push(no);
      if (++n >= want[b]) break;
    }
  }
  const rest = all.filter(no => !names.has(E.getCard(no).name)).sort(() => r() - .5);
  while (out.length < 40 && rest.length) { const no = rest.pop(); names.add(E.getCard(no).name); for (let i = 0; i < 3 && out.length < 40; i++) out.push(no); }
  return out;
}

root.AI = {next, fallback, autoDeck, playAction, fxPay};
})(typeof window !== "undefined" ? window : globalThis);
