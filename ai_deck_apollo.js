// 契約神アポローン（星竜）の打ち手。共通の先読みは ai_strong.js、ここはこのデッキの定石だけ（StrongAI.register）
// 打ち方の考察：tasks/20270102-個人-1/apollo.md（番号は下のコメントの【1】などと同じ）。変えるときはそこも直す
// デッキは note「【バトスピ】契約アポローン」（ug さん・2025-01-22）の40枚。回し方は note の4本（apollo.md に URL）から
// 読むのは自分の手札・場・トラッシュ・カウントと、相手の場・枚数だけ（相手の手札・デッキ・伏せたバーストの中身は見ない）
(function (root) {
"use strict";
const S = root.StrongAI, E = root.Engine, K = S.kit;
const {clone, tryApply, faceOf, isUnit, freeCores, payFrom, playX, attackEnds} = K;

const CONTRACT = "SD68-CX01", OLD = "BS44-X07", TREE = "BS68-069", VURM = "SD68-RV X01", METEO = "BSC45-XV01", BETA = "BS69-010",
  ISFIR = "BSC45-XV05", SPITZ = "SD51-X03", HELIO = "SD68-RV003", ANDRO = "BSC45-009", FORK = "SD68-003", HYAKI = "BS69-003",
  LASER = "SD68-RV001", TRIBE = "SD68-002", HOLE = "SD68-RV002", CORAX = "BS68-005", WALL = "BSC45-099", THORN = "BSC45-097";
const LIST = {[CONTRACT]: 3, [OLD]: 3, [TREE]: 2, [VURM]: 3, [METEO]: 2, [BETA]: 1, [ISFIR]: 1, [SPITZ]: 2, [HELIO]: 3, [ANDRO]: 3,
  [FORK]: 3, [HYAKI]: 3, [LASER]: 2, [TRIBE]: 3, [HOLE]: 2, [CORAX]: 1, [WALL]: 1, [THORN]: 2};

// ---------------------------------------------------------------- 盤面の読み取り
const isGod = f => f.kind === "nexus" && (f.families || []).includes("創界神");
const gods = (st, p) => st.players[p].field.filter(x => x.no === CONTRACT || x.no === OLD);
const on = (st, p, no) => st.players[p].field.some(x => x.no === no);
const inHand = (st, p, no) => st.players[p].hand.find(c => c.no === no && !c.temoto);
const star = fc => (faceOf(fc).families || []).includes("星竜");
const units = (st, p) => st.players[p].field.filter(x => isUnit(faceOf(x)));
const bpOf = (st, p, fc) => { try { return E.bp(st, p, fc); } catch (e) { return 0; } };
const area = (st, p) => on(st, p, CONTRACT) && (st.players[p].count || 0) >= 6;  // 【契約域】が効く（カウント6以上）
const plainTrash = pl => pl.cores.trash;  // ソウルコアは別に数えている（pl.soul）
// 「BP破壊効果」の上限（ミラージュのホワイトホール・ベータレジオン：カウント1につき+1000）
const plus = (st, p, add) => { const m = st.players[p].mirage; return m && (m.no === HOLE || m.no === BETA) ? 1000 * ((st.players[p].count || 0) + (add || 0)) : 0; };
const abOf = (no, pred) => (E.face(no).abilities || []).find(pred);
const TECH = () => abOf(CONTRACT, a => a.kind === "activated" && a.godPay === 2), REVIVE = () => abOf(CONTRACT, a => a.kind === "activated" && a.soulSt),
  ART = () => abOf(OLD, a => a.kind === "activated" && a.godPay === 2), ACCEL = () => abOf(ISFIR, a => a.accel), JUMP = () => abOf(LASER, a => a.kind === "activated" && a.zone === "hand");
const act = (uid, ab) => ({type: "activate", card: uid, ability: ab.id});
const ok = (st, p, a) => a && tryApply(clone(st), p, a) ? a : null;
const lifeHit = fc => Math.max(1, (faceOf(fc).symbols || []).length);

// 普通に召喚しない札：スピッツァーは相手のバーストに合わせて出す／イスフィールは【アクセル】【12】【13】。ベータレジオンは、ミラージュが空いているうちはミラージュ用
function noHardcast(st, p) {
  const out = [SPITZ, ISFIR];
  if (!st.players[p].mirage) out.push(BETA);
  // 攻め手の無い番に、場が空なら壁にしてよい
  if (st.players[p].cores.life <= 2 && !units(st, p).length) return out.filter(no => no !== SPITZ);
  return out;
}
// ---------------------------------------------------------------- メインステップ
// 【1】契約神アポローンを最優先で置く。魂状態なら【復活】。同じ番に旧アポローン・太陽樹まで置けるだけ置く
function contractFirst(st, p) {
  const pl = st.players[p]; if (on(st, p, CONTRACT)) return null;
  const s = (pl.souls || []).find(x => x.no === CONTRACT), r = REVIVE();
  if (s && r) { const a = ok(st, p, act(s.uid, r)); if (a) return a; }
  const c = inHand(st, p, CONTRACT); return c ? ok(st, p, K.safePlay(st, p, c)) : null;
}
// 【3】【契約技】をメインで使う（カウント+2・太陽樹でドロー）：カウント6までは毎ターン。6からは、コアを守りに2個残して余るときだけ
function techMain(st, p, free) {
  const ab = TECH(), pl = st.players[p]; if (!ab) return null;
  for (const g of pl.field.filter(x => x.no === CONTRACT && x.cores >= 2).sort((a, b) => b.cores - a.cores)) {
    if (!free && (pl.count || 0) >= 6) continue;
    const a = ok(st, p, act(g.uid, ab)); if (a) return a;
  }
  return null;
}
const oppNexus = (st, p) => st.players[E.other(p)].field.filter(x => faceOf(x).kind === "nexus").length;
// トラッシュから拾う・デッキから加える札の、いまの欲しさ
function want(st, p, no) {
  const pl = st.players[p], n = k => pl.hand.filter(c => c.no === k).length, late = (pl.count || 0) >= 4;
  switch (no) {
    case CONTRACT: return on(st, p, CONTRACT) ? (pl.field.filter(x => x.no === CONTRACT).length + n(CONTRACT) >= 2 ? 2 : late ? 5 : 7) : 10;
    case OLD: return on(st, p, OLD) || n(OLD) ? 2 : 9;
    case VURM: return n(VURM) >= 2 ? 4 : n(VURM) ? 6 : late ? 9.5 : 7.5;
    case ANDRO: return n(ANDRO) ? 4 : 7;
    case HELIO: return n(HELIO) ? 4 : late ? 7.2 : 5;
    case METEO: return n(METEO) ? 4 : late ? 6.5 : 5;
    case TREE: return on(st, p, TREE) || n(TREE) ? 1 : 6.5;
    case HYAKI: return (oppNexus(st, p) ? 6.8 : 5) - n(HYAKI);
    case TRIBE: return (oppNexus(st, p) ? 6.6 : 5) - n(TRIBE);
    case LASER: return 6.2 - n(LASER);
    case HOLE: return pl.mirage || n(HOLE) ? 2 : 6.3;
    case BETA: return pl.mirage || n(HOLE) ? 1 : 4;
    case FORK: return 5.5 - n(FORK);
    case CORAX: return 3;
    case SPITZ: return n(SPITZ) ? 1 : 3;
    default: return 2;
  }
}
// 召喚の順：カウントとドロー → 相手のネクサスを割る → 重い星竜。神託（創界神のコア+1）はどれでも付く
function rank(st, p, c) {
  const pl = st.players[p], nx = oppNexus(st, p);
  switch (c.no) {
    case CONTRACT: return 1; case OLD: return 2; case TREE: return 3; case ANDRO: return 4;
    case FORK: return pl.trash.some(t => faceOf(t).cost !== 4 && want(st, p, t.no) >= 6.5) ? 5 : 11;  // 【6】拾う札があるときに出す
    case HYAKI: return nx ? 6 : 9; case TRIBE: return nx ? 6.5 : 9.5;  // 【5】
    case VURM: return 7; case HELIO: return 7.5; case METEO: return 8; case LASER: return 8.5;
    case CORAX: return 10; case HOLE: return pl.mirage ? 10.5 : 99; case BETA: return 12;
    default: return 30;
  }
}
// 次の相手の番・フラッシュのために残しておくリザーブ：《顕現》に置くコア3個【8】、メテオヴルムの1コスト召喚に2個【9】、イスフィールの【アクセル】3個
function holdCores(st, p) {
  const pl = st.players[p]; let n = 0;
  if (inHand(st, p, VURM) && (pl.count || 0) >= 5 && pl.soul !== "trash" && gods(st, p).some(g => g.no === CONTRACT && g.cores)) n = 3;
  if (inHand(st, p, METEO) && units(st, p).some(x => (faceOf(x).families || []).some(f => ["眷属", "締皇", "激覇"].includes(f)))) n = Math.max(n, 2);
  return n;
}
function* mainPlan(st, p) {
  const pl = st.players[p];
  const first = contractFirst(st, p); if (first) yield first;
  const t = techMain(st, p); if (t) yield t;
  // 【4】ミラージュ：ホワイトホール（無ければベータレジオン）。カウントがたまってから（4以上）。焼ける範囲が広がる
  if (!pl.mirage && (pl.count || 0) >= 4) {
    const ms = K.mirageActions(st, p), by = no => ms.find(a => pl.hand.some(c => c.uid === a.card && c.no === no));
    const a = by(BETA) || by(HOLE); if (a) yield a;
  }
  const ban = noHardcast(st, p), holdSoul = inHand(st, p, VURM) && (pl.count || 0) >= 3;  // 《顕現》があるなら、ソウルコアは払いに使わない
  for (const c of pl.hand.slice().sort((a, b) => rank(st, p, a) - rank(st, p, b))) {
    const r = rank(st, p, c); if (r >= 30 || ban.includes(c.no) || faceOf(c).kind === "magic") continue;
    if (c.no === TREE && on(st, p, TREE) && pl.hand.length < 6) continue;  // 太陽樹のドローは〔ターンに1回：同名〕なので、2枚目は急がない
    let a = null; try { a = playX(st, p, c, !holdSoul); } catch (e) {}
    if (a) yield a;
  }
  // 【7】余ったコアで、アタック時の効果が増える Lv まで上げる（アポロヴルム・メテオヴルム・ヒュアキント・トライブ・フォーク）
  if (st.turn > 1 && !attackEnds(st)) {
    const keep = holdCores(st, p), order = [[VURM, 3], [METEO, 2], [HYAKI, 3], [FORK, 2], [TRIBE, 2], [HELIO, 3], [HOLE, 2]];
    for (const [no, lv] of order) for (const fc of pl.field.filter(x => x.no === no && x.state === "up")) {
      const have = E.totalCores(st, p, fc), need = lv - have; if (need <= 0 || pl.cores.reserve - need < keep) continue;
      if (no === HYAKI && !((pl.count || 0) < 6 && gods(st, p).some(g => g.cores >= 3))) continue;
      yield {type: "core", src: "reserve", dst: fc.uid, n: need, soul: false};
    }
  }
}
function develop(st, p) { for (const a of mainPlan(st, p)) if (["summon", "place", "mirage_set", "activate"].includes(a.type) && ok(st, p, a)) return a; return null; }
// ---------------------------------------------------------------- フラッシュ
// 《顕現》：創界神ネクサスのコア1個とソウルコアで出す。界放（Lv2〜）のため3個置く
function kengen(st, p) {
  const pl = st.players[p];
  for (const c of pl.hand.filter(x => x.no === VURM)) {
    let o; try { o = E.kengenOpts(st, p, c); } catch (e) { continue; } if (!o || o.why || !o.targets.length) continue;
    const t = o.targets.slice().sort((a, b) => b.cores - a.cores)[0];
    const soulOn = pl.field.find(x => x.uid === pl.soul);
    if (soulOn && E.totalCores(st, p, soulOn) <= 1) continue;  // ソウルコアを外すと消滅する
    for (const n of [5, 3, 2, 1]) {
      const src = payFrom(st, p, n); if (!src) continue; if (n > 3 && (src.reserve || 0) < n) continue;  // 5個置くのはリザーブだけで足りるとき
      const a = ok(st, p, {type: "kengen", card: c.uid, target: t.uid, cores: src}); if (a) return a;
    }
  }
  return null;
}
// 相手の foe を破壊できる神技・契約技（元の BP で上限を見る。破壊できない守りがあるかは、打ってみて確かめる）
function burn(st, p, foe) {
  const pl = st.players[p], q = E.other(p), bp = bpOf(st, q, foe);
  const hits = a => {  // 打つと foe が選べるか
    const s = clone(st); if (!tryApply(s, p, a)) return false;
    for (let i = 0; i < 6 && s.prompt && s.prompt.kind === "choose" && s.prompt.player === p; i++) {
      if (s.prompt.what === "field") return s.prompt.cands.includes(foe.uid);
      if (!tryApply(s, p, {type: "choose", cards: s.prompt.cands.slice(0, 1)})) return false;
    }
    return !s.players[q].field.some(x => x.uid === foe.uid);
  };
  const tech = TECH(), art = ART();
  const list = [];
  if (tech && bp - Math.max(0, foe.bp_mod || 0) - Math.max(0, foe.bp_battle || 0) <= 7000 + plus(st, p, 2)) for (const g of pl.field.filter(x => x.no === CONTRACT && x.cores >= 2)) list.push(act(g.uid, tech));
  if (art && bp <= 6000 + plus(st, p, 0) && faceOf(foe).kind !== "ultimate") for (const g of pl.field.filter(x => x.no === OLD && x.cores >= 2).sort((a, b) => b.cores - a.cores)) list.push(act(g.uid, art));
  // 自分のターンは、旧アポローンの【神域】（コア5個以上）を崩さない方を先に
  if (st.active === p) list.sort((a, b) => breaksArea(st, p, a) - breaksArea(st, p, b));
  return list.find(hits) || null;
}
function breaksArea(st, p, a) { const g = st.players[p].field.find(x => x.uid === a.card); return g && g.no === OLD && g.cores >= 5 && g.cores < 7 ? 1 : 0; }
function flashPlan(st, p) {
  const b = st.battle, pl = st.players[p], q = E.other(p); if (!b) return null;
  if (b.player === p) {  // 自分のアタック中
    const foes = units(st, q), up = foes.filter(x => x.state === "up" && !(b.blocker === x.uid));
    const k = (foes.length || area(st, p) || lethalNext(st, p)) ? kengen(st, p) : null; if (k) return k;  // 【8】
    const me = pl.field.find(x => x.uid === b.attacker), blk = b.blocker && foes.find(x => x.uid === b.blocker);
    if (blk && me && bpOf(st, q, blk) >= bpOf(st, p, me)) { const a = burn(st, p, blk); if (a) return a; }
    for (const f of up.sort((x, y) => bpOf(st, q, y) - bpOf(st, q, x))) { const a = burn(st, p, f); if (a) return a; }  // 【10】ブロックできる相手を焼いて通す
    return null;
  }
  // 守り【11】：アタックしている相手を、契約技 → 神技 → 顕現 → イスフィールの順で止める
  const att = st.players[q].field.find(x => x.uid === b.attacker); if (!att || b.blocker && bpOf(st, p, pl.field.find(x => x.uid === b.blocker) || att) > bpOf(st, q, att)) return null;
  const a = burn(st, p, att); if (a) return a;
  const risk = pl.cores.life <= 3 || lifeHit(att) >= 2;
  if (!b.blocker) { const k = kengen(st, p); if (k && (risk || units(st, q).length >= 2)) return k; }
  const ac = ACCEL(), is = inHand(st, p, ISFIR);
  if (is && ac && bpOf(st, q, att) <= 10000 && risk) { const x = ok(st, p, act(is.uid, ac)); if (x) return x; }
  const jm = JUMP(), ls = inHand(st, p, LASER);  // サングレーザー：魂状態の契約神を置き直す／負けそうなら壁
  if (ls && jm && !b.blocker && ((pl.souls || []).some(x => x.no === CONTRACT) || pl.cores.life <= lifeHit(att)) ) { const x = ok(st, p, act(ls.uid, jm)); if (x) return x; }
  return null;
}
// ---------------------------------------------------------------- アタック
const upStars = (st, p) => st.players[p].field.filter(x => x.state === "up" && faceOf(x).kind === "spirit" && E.canAttack(st, p, x));
// 【契約域】のめくりは半分ちょっと（22/40）で1点。これも足して、削りきれそうか
function lethalNext(st, p) {
  const q = E.other(p), me = upStars(st, p), foes = units(st, q).filter(x => x.state === "up").length;
  const hit = me.reduce((n, x) => n + lifeHit(x) + (area(st, p) && star(x) ? 0.5 : 0), 0) + (me.some(x => x.no === METEO) ? 2 : 0) + Math.floor(plainTrash(st.players[p]) / 2) * (me.some(x => x.no === VURM) ? 1.5 : 0);
  return hit - foes >= st.players[q].cores.life;
}
function attackPlan(st, p) {
  const pl = st.players[p], q = E.other(p), me = upStars(st, p); if (!me.length) return null;
  const foes = units(st, q).filter(x => x.state === "up"), ready = area(st, p), all = lethalNext(st, p);
  const top = Math.max(0, ...foes.map(x => bpOf(st, q, x))), by = no => me.find(x => x.no === no);
  const safe = x => bpOf(st, p, x) > top;
  const go = x => ({type: "attack", card: x.uid});
  const v = by(VURM); if (v && (foes.length <= 1 || safe(v) || all || ready)) return go(v);  // 【8】いちばん BP の高い相手を破壊しながら殴る。界放で回復して続ける
  const m = by(METEO); if (m && E.level(st, p, m) >= 2 && units(st, q).some(x => bpOf(st, q, x) < bpOf(st, p, m))) return go(m);  // 【9】指定アタックで2点
  const l = by(LASER); if (l && (safe(l) || !foes.length || (pl.count || 0) === 5 || all)) return go(l);  // カウント+1とドロー
  const h = by(HYAKI); if (h && E.level(st, p, h) >= 2 && gods(st, p).some(g => g.cores >= 3) && (pl.count || 0) < 6 && (safe(h) || !foes.length || all)) return go(h);
  if (!ready && !all) return null;  // 【2】カウント6までは、むやみに殴らない（かんたんの決まりに任せる＝ブロックされて負けない・守りを残すとき）
  // 【契約域】：星竜でアタックするたびに1枚加わり、眷属・締皇なら1点
  const L = me.filter(x => star(x) && (safe(x) || !foes.length || all)).sort((a, b) => bpOf(st, p, b) - bpOf(st, p, a));
  const keep = all ? 0 : threat(st, p);  // 次の相手の番に、ライフが残る分の壁は残す
  return L.length > keep ? go(L[0]) : null;
}
function threat(st, p) { const q = E.other(p), t = units(st, q).reduce((n, x) => n + lifeHit(x), 0) + 1; return Math.max(0, t - (st.players[p].cores.life - 1)); }
// ---------------------------------------------------------------- 効果の選択
function choosePlan(st, p) {
  const pr = st.prompt, r = pr.reason || "", pl = st.players[p], q = E.other(p), one = u => ({type: "choose", cards: u == null ? [] : [u]}), yes = () => one(pr.cands[0]);
  const mine = u => pl.field.find(x => x.uid === u), foe = u => st.players[q].field.find(x => x.uid === u), is = no => r.startsWith(E.face(no).name);
  const deck = pl.deck.length, b = st.battle;
  if (pr.what === "yesno") {
    if (/《神託》デッキの上から3枚/.test(r)) return deck > 10 ? yes() : one(null);
    if (/《神託》/.test(r)) return yes();
    if (is(CONTRACT) && /オープンする/.test(r)) return deck > 1 || st.players[q].cores.life <= 1 ? yes() : one(null);
    if (is(ANDRO) && /1コスト支払って/.test(r)) return yes();
    if (is(ANDRO)) return deck > 5 ? yes() : one(null);
    if (is(TRIBE) && /もう1枚ドロー/.test(r)) return deck > 6 && gods(st, p).reduce((n, g) => n + g.cores, 0) >= 3 ? yes() : one(null);
    if (is(HYAKI) && /コア3個/.test(r)) return (pl.count || 0) < 8 && deck > 3 ? yes() : one(null);
    if (is(CORAX) && /手札に戻す/.test(r)) return gods(st, p).length >= 2 || gods(st, p).some(g => g.cores >= 3) ? yes() : one(null);  // 出し直すと、創界神の数だけコアが増える
    if (is(THORN)) return foesLeft(st, p) ? yes() : one(null);
    if (is(WALL)) return foesLeft(st, p) && pl.cores.life <= 3 ? yes() : one(null);
    if (is(METEO) || is(SPITZ) || is(BETA)) return yes();
    if (is(ISFIR)) return yes();
    if (/ドローする/.test(r) && deck <= 3) return one(null);
    return null;
  }
  if (pr.what === "order") {  // 神託（【神域】の Lv2）→ カウント・ドロー → 太陽樹のコア → 契約域 → 破壊 → 界放（回復）
    const w = x => /相手の /.test(x) ? 9 : /《神託》/.test(x) ? 0 : /カウント\+/.test(x) ? 1 : /太陽樹/.test(x) ? 2 : /最もBPの高い/.test(x) ? 3 : /デッキの上から/.test(x) ? 4 : /コア2個/.test(x) ? 6 : 5;
    return one(pr.cands.slice().sort((x, y) => w(x) - w(y))[0]);
  }
  if (pr.what === "pick1") { const k = pr.cands.find(x => x === "魂状態にする"); if (k) return one(k); }  // 魂状態なら【復活】で置き直せる
  if (pr.what === "pick1" && is(VURM)) return one(pr.cands.find(x => plainTrash(pl) >= 2 ? /トラッシュ/.test(x) : /創界神/.test(x)) || pr.cands[0]);
  if (pr.what === "num") {
    const n = pr.cands.map(x => parseInt(String(x).replace(/\D/g, ""), 10)), pick = k => one(pr.cands[n.indexOf(Math.max(...n.filter(v => v <= k), Math.min(...n)))]);
    if (is(HELIO)) {  // 【7】アポロヴルムの界放（トラッシュのコア2個ずつ）に使う分を残す。焼ける相手がいれば3個は置く
      const v = pl.field.some(x => x.no === VURM && x.state === "up") || (inHand(st, p, VURM) && (pl.count || 0) >= 5 && pl.soul !== "trash");
      const kill = units(st, q).some(x => bpOf(st, q, x) <= 10000 + plus(st, p, 0)), t = plainTrash(pl);
      if (!v) return pick(5);
      return pick(Math.max(kill ? 3 : 0, Math.min(5, t - 4)));
    }
    return pick(99);
  }
  if (pr.what === "sumn") {  // 効果で出すとき：上の Lv まで置く（ソウルコアは《顕現》のために動かさない）
    const plain = pr.cands.filter(x => !/ソウルコア/.test(x)), n = plain.map(x => parseInt(x, 10)), want = is(METEO) ? [5, 2, 1] : is(ISFIR) ? [2, 1] : is(SPITZ) ? [2, 1] : [2, 1];
    const k = want.find(v => n.includes(v) && (v < 3 || pl.cores.reserve - v >= 3)); return one(k ? plain[n.indexOf(k)] : pr.cands[0]);
  }
  if (pr.what === "open" || pr.what === "trash" || pr.what === "hand") {
    const zone = u => pl.trash.find(c => c.uid === u) || pl.hand.find(c => c.uid === u) || pl.deck.find(c => c.uid === u) || (pl.souls || []).find(c => c.uid === u) || (pr.cards || []).find(c => c.uid === u);
    const top = f => pr.cands.slice().sort((a, c) => f(zone(c)) - f(zone(a)))[0];
    if (/デッキの上に戻す手札/.test(r)) {  // ヒュアキント：次もアタックできるなら、眷属・締皇のいちばん要らない札（ふつうはヒュアキント自身）を上に戻して、次の【契約域】を当てる
      const more = upStars(st, p).length > 0 || (on(st, p, VURM) && plainTrash(pl) >= 2); if (!more) return one(null);
      const good = pr.cands.filter(u => (faceOf(zone(u)).families || []).some(f => f === "眷属" || f === "締皇"));
      return one(good.sort((a, c) => want(st, p, zone(a).no) - want(st, p, zone(c).no))[0]);
    }
    if (is(ANDRO) || is(FORK)) return one(top(c => want(st, p, c.no)));
    return null;
  }
  if (pr.what === "field") {
    const foes = pr.cands.map(foe).filter(Boolean), own = pr.cands.map(mine).filter(Boolean);
    if (/足りない/.test(r)) { const L = own.filter(fc => freeCores(st, p, fc) > 0).sort((x, y) => (faceOf(x).kind === "nexus" ? 0 : 1) - (faceOf(y).kind === "nexus" ? 0 : 1) || (faceOf(x).cost || 0) - (faceOf(y).cost || 0)); return one(L.length ? L[0].uid : null); }
    if (is(METEO) && foes.length && st.active === p && b && /指定/.test(r)) {  // 【9】勝てる相手の中で、いちばん BP の高いもの
      const me = mine(b.attacker), L = foes.filter(x => bpOf(st, q, x) < bpOf(st, p, me)); return one(L.sort((x, y) => bpOf(st, q, y) - bpOf(st, q, x)).map(x => x.uid)[0]);
    }
    if (foes.length && !own.length && !(is(THORN))) {  // 相手に使う効果
      const nx = foes.filter(x => faceOf(x).kind === "nexus");
      if (nx.length === foes.length) { const w = x => (isGod(faceOf(x)) ? 5 : 0) + (x.cores || 0) * 0.5 + (faceOf(x).cost || 0); return one(nx.sort((x, y) => w(y) - w(x))[0].uid); }
      const w = x => (b && b.player === q && x.uid === b.attacker ? 1e6 : 0) + (b && x.uid === b.blocker ? 5e5 : 0) + (st.active === p && x.state === "up" ? 1e5 : 0) + bpOf(st, q, x) + (x.kou || []).length * 1000;
      const L = is(ISFIR) ? foes.filter(x => bpOf(st, q, x) <= 10000) : foes; return L.length ? one(L.sort((x, y) => w(y) - w(x))[0].uid) : pr.upto ? one(null) : null;
    }
    if (own.length && own.length === pr.cands.length) {
      if (is(CORAX)) { const w = x => (x.cores % 2 ? 4 : 0) + (x.no === OLD ? 2 : 0) + x.cores * 0.1; return one(own.sort((x, y) => w(y) - w(x))[0].uid); }  // 神技・契約技は2個ずつなので、端数の1個を払う
      if (is(SPITZ) || is(TREE)) { const w = x => x.no === CONTRACT ? 3 : x.no === OLD ? (x.cores < 5 ? 4 : 2) : 1; return one(own.sort((x, y) => w(y) - w(x))[0].uid); }
      if (is(HYAKI)) { const w = x => (x.no === OLD ? (x.cores >= 5 && x.cores < 8 ? -2 : 1) : 0) + x.cores * 0.3; return one(own.sort((x, y) => w(y) - w(x))[0].uid); }
      if (is(HELIO) || is(CONTRACT)) {  // コアを置く先：これからアタックできて、Lv が上がるもの
        const w = x => { const t = E.totalCores(st, p, x), up = (faceOf(x).levels || []).some(l => l[1] > t && l[1] <= t + 3); return (x.state === "up" ? 4 : 0) + (up ? 3 : 0) + (x.no === VURM ? 5 : x.no === METEO ? 3 : x.no === HELIO ? 1 : 0); };
        return one(own.sort((x, y) => w(y) - w(x))[0].uid);
      }
      if (is(VURM)) { const self = b && own.find(x => x.uid === b.attacker); return one((self || own.sort((x, y) => bpOf(st, p, y) - bpOf(st, p, x))[0]).uid); }  // 界放で回復するのは自分：続けて殴る
    }
  }
  return null;
}
// このあとまだアタックできる相手がいるか
function foesLeft(st, p) { const b = st.battle, q = E.other(p); return st.active !== p && !attackEnds(st) && units(st, q).some(x => x.state === "up" && !(b && x.uid === b.attacker)); }

// ---------------------------------------------------------------- 先読みする手の候補に、このデッキの手を足す
function candidates(st, p, out) {
  const k = st.prompt.kind, pl = st.players[p];
  const hand = a => pl.hand.find(c => c.uid === a.card);
  if (k === "main") {
    out = out.filter(a => !(a.type === "magic"));  // ソーンプリズン・ブリザードウォールはメインで使わない
    for (const g of pl.field.filter(x => x.no === CONTRACT && x.cores >= 2)) out.push(act(g.uid, TECH()));
    const c = contractFirst(st, p); if (c) out.push(c);
    // 【18】出せる札があるうちは、メインを終えない：先読みは次の相手の番までしか見ないので、「出しても焼かれるだけ」と読んで何も出さずに終えることがあった
    // （神託で創界神のコアが増えるので、焼かれても得）。守りに残すコアを割り込むときだけ、終える手も読む
    const dev = develop(st, p);
    if (dev) { const s = clone(st); tryApply(s, p, dev); if (dev.type === "activate" || s.players[p].cores.reserve >= holdCores(st, p)) out = out.filter(a => a.type !== "end_step"); }
  }
  if (k === "flash") {
    out = out.filter(a => !(a.type === "magic" && hand(a) && [WALL].includes(hand(a).no)));
    const v = kengen(st, p); if (v) out.push(v);
    for (const g of pl.field) if (g.no === CONTRACT && g.cores >= 2) out.push(act(g.uid, TECH())); else if (g.no === OLD && g.cores >= 2 && units(st, E.other(p)).length) out.push(act(g.uid, ART()));
    const i = inHand(st, p, ISFIR); if (i && units(st, E.other(p)).length) out.push(act(i.uid, ACCEL()));
    const l = inHand(st, p, LASER); if (l && st.active !== p) out.push(act(l.uid, JUMP()));
  }
  return out;
}
// Lv上げでリザーブを使い切らない
function keep(st, p, a) { return !(a.type === "core" && a.src === "reserve" && st.players[p].cores.reserve - a.n < holdCores(st, p)); }
// 盤面の点の足し分：創界神のコア（契約技・神技・界放の元）と、【契約域】が効くこと
function value(st, p) {
  const pl = st.players[p], g = gods(st, p); let v = 0;
  for (const x of g) v += Math.min(x.cores, 6) * 10 + (x.no === CONTRACT ? 60 : 40);
  if (area(st, p)) v += 90;
  return v;
}

S.register({key: "apollo", name: "契約神アポローン", label: "契約神アポローン（星竜）", contract: CONTRACT, LIST,
  order: () => "first",
  first: contractFirst, mainPlan, attackPlan, flashPlan, choosePlan, candidates, noHardcast, keep, value,
  hideEasy: [THORN, WALL, SPITZ, ISFIR], hideFlash: [VURM, THORN, WALL], noBurstSet: [],
  mirageOk: (st, p, c) => c.no === HOLE || c.no === BETA,
});
})(typeof window !== "undefined" ? window : globalThis);
