// 強いCPUの打ち手：夜闇の契約神ニュクス（幽魔）。共通の先読みは ai_strong.js、ここはこのデッキの定石だけ
// 打ち方の考察（番号つき）と参考にした記事は tasks/20270102-個人-1/nyx.md。変えるときはそこも直す
// 考え方：ニュクスのコアを1個ずつ減らすたびにカウント+2（「減らす→《真・神託》で戻す」を毎回くり返す）。減らしたターンは相手のLvコスト+1で盤面が消える。
// カウント6で魔幽帝、8で争いの女神エリス、10で争いと不和の女神エリス（自分のアタック中に《超顕現》）へつなぐ。相手の手札・デッキ・伏せたバーストは見ない
(function (root) {
"use strict";
const S = root.StrongAI; if (!S || !S.register) return;
const K = S.kit, E = K.E, {clone, tryApply, faceOf, isUnit, freeCores, payFrom, playX, magicX, attackEnds} = K;

const NYX = "BS72-CX02", SUIREI = "BS72-020", MUTU = "BS48-019", GRIP = "BSC42-017", ALEX = "PX25-06", BERT = "P25-03", LAKE = "BS73-020", DIL = "BS72-023",
  FREED = "BS74-X01", ERIS = "BS72-X03", MAYU = "BS72-AX02", THANA = "BS73-X03", FUWA = "BS75-CP02", EVIL = "BSC49-057", ESTO = "BS72-058", ACID = "BS72-077", MIST = "BS75-086";
// 2026-07-02 の記事（カードラッシュ・komainu）の40枚が土台。禁止になったマッドフット3枚の枠を、グリプ・ハンズLT 3枚に替えた（推定）
const LIST = {[NYX]: 3, [SUIREI]: 3, [MUTU]: 1, [GRIP]: 3, [ALEX]: 3, [BERT]: 2, [LAKE]: 2, [DIL]: 1, [FREED]: 3, [ERIS]: 2, [MAYU]: 3, [THANA]: 2, [FUWA]: 3, [EVIL]: 3, [ESTO]: 2, [ACID]: 2, [MIST]: 2};

const me = (st, p) => st.players[p], opp = (st, p) => st.players[E.other(p)];
const inHand = (st, p, no) => me(st, p).hand.find(c => c.no === no && !c.down);
const onField = (st, p, no) => me(st, p).field.find(x => x.no === no);
const nyxOf = (st, p) => me(st, p).field.filter(x => x.no === NYX).sort((a, b) => (b.cores || 0) - (a.cores || 0))[0];
const nyxCores = (st, p) => { const n = nyxOf(st, p); return n ? n.cores || 0 : 0; };
const cnt = (st, p) => me(st, p).count || 0;
const units = (st, q) => st.players[q].field.filter(x => isUnit(faceOf(x)));
const syms = (st, fc) => { try { return E.symsOf(fc, st).length; } catch (e) { return faceOf(fc).symbols.length; } };
const first = (st, p, list) => { for (const a of list) if (a && tryApply(clone(st), p, a)) return a; return null; };
// このターン、もう【契約域】のLvコスト+1を使ったか
const areaUsed = (st, p) => (st.turnRules || []).some(r => r.turn === st.turn && r.k === "lvCostPlusN17" && r.p === p && r.no === NYX);
// 相手のカードが消えるまでに、あと何個コアを除けばよいか（0以下＝もう消える）。plus：これから足すLvコスト
function need(st, p, x, plus = 0) {
  const now = (st.turnRules || []).filter(r => r.turn === st.turn && r.k === "lvCostPlusN17" && r.p === p).reduce((a, r) => a + (r.v || 0), 0);
  const fam = (faceOf(x).families || []).includes("幽魔");
  const may = fam ? 0 : me(st, p).field.filter(y => y.no === MAYU).length;
  return E.totalCores(st, E.other(p), x) - Math.max(1, E.lv1Cost(x)) - now - may - plus + 1;
}
const threat = (st, q, x) => (x.state === "up" ? 8 : 0) + E.bp(st, q, x) / 2000 + syms(st, x) * 6 + (x.kou || []).length * 5 + (faceOf(x).kind === "nexus" ? -12 : 0) + (st.battle && st.battle.attacker === x.uid ? 30 : 0);

// ---------------------------------------------------------------- 手の部品
function canPay(st, p, n) { const pl = me(st, p); return pl.cores.reserve + (pl.soul === "reserve" ? 1 : 0) + pl.field.reduce((a, x) => a + freeCores(st, p, x), 0) >= n; }
function activates(st, p, zone, no) {  // 手札・トラッシュの起動効果（水霊・ベルティーユ・魔幽帝・タナトス＆ヒュプノス）。同名は1枚だけ
  const out = [], seen = new Set();
  for (const c of me(st, p)[zone]) {
    if ((no && c.no !== no) || seen.has(c.no) || c.down) continue;
    if (c.no !== THANA && !canPay(st, p, c.no === BERT ? 3 : 2)) continue;  // 召喚のコスト＋置くコア1個が、場のカードを消さずに払えるときだけ
    for (const ab of faceOf(c).abilities || []) if (ab.kind === "activated" && ab.zone === zone && ab.steps && ab.steps.length) { seen.add(c.no); out.push({type: "activate", card: c.uid, ability: ab.id}); }
  }
  return out;
}
const act1 = (st, p, no) => first(st, p, activates(st, p, "trash", no).concat(activates(st, p, "hand", no)));
function art(st, p) {  // 【契約技：4】。対象になる相手のカードが無いのに、カウントのためだけに使うことはしない（使えるかどうかは公式Q&Aで確かめられなかった）
  if (!opp(st, p).field.some(x => !(faceOf(x).families || []).includes("創界神"))) return null;
  for (const n of me(st, p).field) if (n.no === NYX && (n.cores || 0) >= 4) for (const ab of faceOf(n).abilities || []) if (ab.kind === "activated" && ab.godPay === 4) return {type: "activate", card: n.uid, ability: ab.id};
  return null;
}
// 場のカードから取ってよいコアの数：自分の番は、争いと不和の Lv2（4個。「女神」が3シンボルになる）と、争いの女神エリスの Lv3（5個。直接減らす）を割らない
const spare = (st, p, x) => { const lv = st.active === p ? {[FUWA]: 4, [ERIS]: 5}[x.no] : 0, f = freeCores(st, p, x); return lv ? Math.max(0, Math.min(f, E.totalCores(st, p, x) - lv)) : f; };
function payX(st, p, n) {  // リザーブ → 軽いスピリットの余り
  const pl = me(st, p), out = {}; let left = n; const r = Math.min(left, pl.cores.reserve); if (r > 0) { out.reserve = r; left -= r; }
  if (left > 0) for (const x of pl.field.slice().sort((a, b) => rankHost(st, p, a) - rankHost(st, p, b))) { if (x.uid === pl.soul) continue; const t = Math.min(spare(st, p, x), left); if (t > 0) { out[x.uid] = t; left -= t; } if (!left) break; }  // ソウルコアが離れるカードからは取らない
  return left > 0 ? null : out;
}
// 《顕現》《超顕現》：want 個のコアで出す（足りなければ減らす）。min より少なくしか置けないなら出さない
function kengen(st, p, no, want, min = 1, fast = false) {
  const c = inHand(st, p, no); if (!c) return null;
  let o; try { o = E.kengenOpts(st, p, c); } catch (e) { return null; }
  if (!o || o.why || !o.targets.length || (me(st, p).soul === "life")) return null;
  const sup = !!o.ab.superN17W4, host = o.targets.slice().sort((a, b) => ((a.cores || 0) - (b.cores || 0)) * (sup ? -1 : 1))[0];  // 払うのはコアの少ないニュクスから（1枚に4個ためて契約技を使えるように）
  for (let n = want; n >= min; n--) {
    const k = n - (sup ? 1 : 0), cores = k > 0 ? payX(st, p, k) : {}; if (!cores) continue;
    const a = {type: "kengen", card: c.uid, target: host.uid, cores}; if (fast || tryApply(clone(st), p, a)) return a;
  }
  return null;
}
const erisWant = (st, p) => nyxCores(st, p) >= 2 ? 3 : 5;  // 【原初界放：2】で2個乗るので、3個で Lv3（顕現の1個は《真・神託》で戻る）
// ソウルコアを召喚の払いに使ってよいか：《顕現》に要る札を持っていて、もう出せるカウントのときは残す（争いと不和はトラッシュのソウルコアでも出せる）
const soulFree = (st, p) => { const c = cnt(st, p); return !((c >= 2 && inHand(st, p, ALEX)) || (c >= 4 && c < 8 && inHand(st, p, LAKE)) || (c >= 6 && inHand(st, p, ERIS))); };
function brave(st, p, no) {  // エストッカーはニュクスに、イビル・フィッシャーは場のスピリットに合体（いなければスピリット状態）
  const c = inHand(st, p, no); if (!c) return null;
  const f = faceOf(c); let cost; try { cost = E.payCost(st, p, c.no, "A", [])[0]; } catch (e) { return null; }
  const hosts = me(st, p).field.filter(x => !x.brv && (no === ESTO ? x.no === NYX : isUnit(faceOf(x)) && !faceOf(x).brave))
    .sort((a, b) => no === ESTO ? (b.cores || 0) - (a.cores || 0) : rankHost(st, p, b) - rankHost(st, p, a));
  const pay = payFrom(st, p, cost);
  const less = !pay && cost > 0 && me(st, p).soul === "reserve" && soulFree(st, p) ? payFrom(st, p, cost - 1) : null;
  const list = pay ? hosts.map(h => ({type: "summon", card: c.uid, fuse: h.uid, pay})) : less ? hosts.map(h => ({type: "summon", card: c.uid, fuse: h.uid, pay: less, pay_soul: "reserve"})) : [];
  return list[0] || (no === ESTO ? null : playX(st, p, c, soulFree(st, p)));  // 通るかどうかは、打つ側（ai_strong.js）が確かめる
}
const rankHost = (st, p, x) => [ERIS, MAYU, FREED, FUWA, THANA, LAKE].includes(x.no) ? 10 - [ERIS, MAYU, FREED, FUWA, THANA, LAKE].indexOf(x.no) : 1;
const plain = (st, p, no) => { const c = inHand(st, p, no); try { return c ? playX(st, p, c, soulFree(st, p)) : null; } catch (e) { return null; } };

// ---------------------------------------------------------------- メインステップ
function contractFirst(st, p) {  // ニュクスは何より先に置く（魂状態なら【復活】）
  const pl = me(st, p); if (onField(st, p, NYX)) return null;
  const s = (pl.souls || []).find(c => c.no === NYX); if (s) { const a = {type: "revive", card: s.uid}; if (tryApply(clone(st), p, a)) return a; }
  const c = inHand(st, p, NYX); try { return c ? playX(st, p, c, true) : null; } catch (e) { return null; }
}
const milled = (st, p) => (st.used || {})[`${p}:${faceOf({no: NYX}).name}#truemill`] === st.turn;  // このターン、もう配置時の3枚をめくった
const reviveOk = (st, p) => me(st, p).trash.some(c => { const f = faceOf(c); return (f.families || []).includes("幽魔") && (f.cost || 0) <= 7 && f.kind !== "magic"; });
function* mainPlan(st, p) {
  const pl = me(st, p), q = E.other(p);
  const c0 = contractFirst(st, p); if (c0) yield c0;
  if (!milled(st, p)) { const a = plain(st, p, NYX); if (a) yield a; }  // 2枚目以降のニュクスも置く（3枚めくってコアが増え、以後の《真・神託》も2つ分になる）。めくれるのはターンに1回なので、1ターンに1枚だけ
  const reducer = nyxCores(st, p) >= 1 && canPay(st, p, 3) && [SUIREI, BERT].some(no => inHand(st, p, no));
  // ディルトスは、この番にニュクスのコアを減らせて、トラッシュに呼ぶ札があるときに伏せる
  if (!pl.burst && inHand(st, p, DIL) && reviveOk(st, p) && reducer && st.players[q].field.length) yield {type: "burst_set", card: inHand(st, p, DIL).uid};
  yield* activates(st, p, "hand", SUIREI);   // ニュクス-1（カウント+2）→ 1ドロー → 神託+1
  yield* activates(st, p, "hand", BERT);
  if (cnt(st, p) >= 6 && !onField(st, p, MAYU) && pl.cores.reserve >= 2) { yield* activates(st, p, "trash", MAYU); yield* activates(st, p, "hand", MAYU); }  // 魔幽帝：手札にもトラッシュにもあれば出せる
  { const a = brave(st, p, ESTO); if (a) yield a; }
  { const a = brave(st, p, EVIL); if (a) yield a; }
  if (pl.hand.length > 2) { const a = plain(st, p, MUTU); if (a) yield a; }
  { const a = plain(st, p, GRIP); if (a) yield a; }
  if (!pl.burst) { const c = inHand(st, p, FREED) || (inHand(st, p, DIL) && reviveOk(st, p) && inHand(st, p, DIL)); if (c) yield {type: "burst_set", card: c.uid}; }
  if (st.turn > 1 && !attackEnds(st) && cnt(st, p) >= 8) { const a = kengen(st, p, ERIS, erisWant(st, p), erisWant(st, p), true); if (a) yield a; }
  { const a = plain(st, p, SUIREI); if (a) yield a; }  // 2枚目の水霊（効果で出せるのはターンに1回）
  if (pl.cores.reserve >= 5) { const a = plain(st, p, BERT); if (a) yield a; }
  for (const no of wallOk(st, p)) { const a = plain(st, p, no); if (a) yield a; }
  // ソウルコアだけで立っているスピリットは、《顕現》でソウルコアを動かすと消える。先に普通のコアを1個置く
  { const x = pl.field.find(x => x.uid === pl.soul && isUnit(faceOf(x)) && !(x.cores > 0)); if (x && pl.cores.reserve > 0) yield {type: "core", src: "reserve", dst: x.uid, n: 1, soul: false}; }
  // 余りのコア：争いの女神エリスを Lv3 に、魔幽帝を Lv2 に
  const lv = (no, n) => { const x = onField(st, p, no); if (!x) return null; const k = n - E.totalCores(st, p, x); return k > 0 && pl.cores.reserve - k >= holdCores(st, p) ? {type: "core", src: "reserve", dst: x.uid, n: k, soul: false} : null; };
  for (const a of [lv(ERIS, 5), lv(MAYU, 2), lv(FREED, 2)]) if (a) yield a;
}
// 相手の番・アタック中のために残しておくリザーブ
function holdCores(st, p) {
  const c = cnt(st, p); let n = 0;
  if (inHand(st, p, FUWA) && c >= 8) n = Math.max(n, 3);
  if (inHand(st, p, ACID) || inHand(st, p, MIST)) n = Math.max(n, 3);
  if (c >= 6 && !onField(st, p, MAYU) && (inHand(st, p, MAYU) || me(st, p).trash.some(x => x.no === MAYU))) n = Math.max(n, 2);
  if (inHand(st, p, ALEX)) n = Math.max(n, 1);
  return n;
}
function keep(st, p, a) {  // Lv上げに使うのは、上げる意味のある大きいスピリットだけ（水霊やムトゥーに置いても、次の《顕現》の分が減るだけ）
  if (a.type !== "core" || a.src !== "reserve") return true;
  const x = me(st, p).field.find(y => y.uid === a.dst);
  return !!x && [ERIS, MAYU, FREED, FUWA, LAKE, THANA].includes(x.no) && me(st, p).cores.reserve - a.n >= holdCores(st, p);
}
// 普通に召喚しない札：《顕現》や効果で出すもの・伏せるもの。例外：場にスピリットがいない番は、壁として魔幽帝（カウント6未満のとき）とラケシスを普通に召喚してよい
const wallOk = (st, p) => !units(st, p).length && st.turn > 1 ? [...(cnt(st, p) < 6 ? [MAYU] : []), LAKE] : [];
function noHardcast(st, p) { const w = wallOk(st, p); return [...(milled(st, p) && onField(st, p, NYX) ? [NYX] : []), ERIS, FUWA, THANA, MAYU, LAKE, ALEX, FREED, DIL].filter(x => !w.includes(x)); }

// ---------------------------------------------------------------- アタックステップ
function upAttackers(st, p) { return me(st, p).field.filter(x => x.state === "up" && isUnit(faceOf(x)) && E.canAttack(st, p, x)); }
// このアタックステップのフラッシュだけで、カウントをどこまで伸ばせるか（コアを減らす札1つにつき+2。アレックスは支払いと界放で2回）
function reach(st, p) {
  const c = cnt(st, p), n = nyxCores(st, p), soul = ["reserve"].includes(me(st, p).soul) || me(st, p).field.some(x => x.uid === me(st, p).soul); if (n < 1) return c;
  let v = c; if (inHand(st, p, THANA)) v += 2; if (n >= 5 && art(st, p)) v += 2;
  if (inHand(st, p, ALEX) && c >= 2 && soul && n >= 2) v += 4; else if (inHand(st, p, LAKE) && v >= 4 && soul && v < 8) v += 2;
  if (inHand(st, p, LAKE) && v >= 8) v += 2;
  return Math.min(10, v);
}
const wantFlash = (st, p) => (inHand(st, p, FUWA) && reach(st, p) >= 10) || (cnt(st, p) >= 8 && inHand(st, p, LAKE) && nyxCores(st, p) >= 1);
const erisLethal = (st, p, x) => x.no === ERIS && E.level(st, p, x) >= 3;
function attackPlan(st, p) {
  const all = upAttackers(st, p), L = all.filter(x => syms(st, x) > 0 || wantFlash(st, p)); if (!L.length) return all.length ? {type: "end_step"} : null;  // シンボルの無いブレイヴだけでは殴らない
  const q = E.other(p), up = units(st, q).filter(x => x.state === "up"), life = opp(st, p).cores.life, hit = u => ({type: "attack", card: u.uid});
  const small = L.slice().sort((a, b) => syms(st, a) - syms(st, b) || E.bp(st, p, a) - E.bp(st, p, b));
  if (wantFlash(st, p)) return hit(small.find(x => x.no !== ERIS) || small[0]);  // いちばん軽いスピリットで殴って、フラッシュで重い札を出す
  const er = L.find(x => erisLethal(st, p, x));
  if (er && (!units(st, q).length || units(st, q).every(x => need(st, p, x, 1) <= 0))) return hit(er);  // 相手のスピリットがいなければ、シンボルの数だけ直接減らす
  const total = L.reduce((n, x) => n + syms(st, x) + (erisLethal(st, p, x) ? Math.min(3, syms(st, x)) : 0), 0);
  const big = L.slice().sort((a, b) => syms(st, b) - syms(st, a) || E.bp(st, p, b) - E.bp(st, p, a));
  if (total >= life + up.reduce((n, x, i) => n + (big[i] ? syms(st, big[i]) : 0), 0)) return hit(big[0]);  // 削りきれるなら全員で
  const maxB = Math.max(0, ...up.map(x => E.bp(st, q, x)));
  const safe = big.filter(x => E.bp(st, p, x) > maxB), wall = me(st, p).cores.life <= 2 ? 1 : 0;  // ライフ2以下なら1体は残す
  return safe.length && L.length > wall ? hit(safe[0]) : null;
}

// ---------------------------------------------------------------- フラッシュ
function flashPlan(st, p) {
  const b = st.battle; if (!b) return null;
  return b.player === p ? flashMine(st, p) : flashGuard(st, p, b);
}
function flashMine(st, p) {
  const c = cnt(st, p);
  if (c >= 10) { const a = kengen(st, p, FUWA, 4, 4) || kengen(st, p, FUWA, 3, 1); if (a) return a; }
  if (c < 10 && nyxCores(st, p) >= 1 && me(st, p).deck.length > 4) { const a = act1(st, p, THANA); if (a) return a; }  // カウント+2と1ドロー
  if (c < 10 && inHand(st, p, FUWA) && reach(st, p) >= 10) {  // 争いと不和まで届くなら、アレックス（支払い＋界放でカウント+4・1ドロー。ソウルコアはトラッシュからでも《超顕現》に使える）→ ラケシス → 契約技で伸ばしきる
    const a = (c < 8 && kengen(st, p, ALEX, 1)) || kengen(st, p, LAKE, 1) || kengen(st, p, ALEX, 1) || art(st, p); if (a && tryApply(clone(st), p, a)) return a;
  }
  if (c >= 8 && nyxCores(st, p) >= 1) { const a = kengen(st, p, LAKE, me(st, p).cores.reserve >= 5 ? 2 : 1); if (a) return a; }  // ソウルコアなしで出せる。除去と回収
  if (c >= 8) { const a = kengen(st, p, ERIS, erisWant(st, p), erisWant(st, p)); if (a) return a; }
  if (c >= 6 && !onField(st, p, MAYU) && me(st, p).cores.reserve >= 3) { const a = act1(st, p, MAYU); if (a) return a; }
  if (c >= 10 && nyxCores(st, p) >= 1 && me(st, p).cores.reserve >= 3) { const a = act1(st, p, THANA); if (a) return a; }
  return null;
}
function flashGuard(st, p, b) {
  const q = b.player, pl = me(st, p), att = st.players[q].field.find(x => x.uid === b.attacker); if (!att || b.blocker) return null;
  const dmg = Math.max(1, syms(st, att)), life = pl.cores.life, c = cnt(st, p), more = units(st, q).filter(x => x.state === "up" && x.uid !== att.uid);
  const plusArea = areaUsed(st, p) ? 0 : 1, n = nyxCores(st, p);
  const danger = life - dmg <= 2 || (att.kou || []).length > 0;  // ライフが2以下になる／煌臨している
  // 軽いものから：魔幽帝（1コスト。手札でもトラッシュでも）→ タナトス（コアを減らして+1）→ 契約技 → ラケシス → アレックス → マジック
  if (c >= 6 && !onField(st, p, MAYU)) { const a = act1(st, p, MAYU); if (a && (need(st, p, att, 1) <= 0 || danger || more.some(x => need(st, p, x, 1) <= 0))) return a; }
  if (n >= 1 && plusArea && need(st, p, att, 1) <= 0) { const a = act1(st, p, THANA); if (a) return a; }
  if (danger || n >= 5) { const a = art(st, p); if (a && need(st, p, att, plusArea) - Math.max(0, E.totalCores(st, q, att) - 1) <= 0 && tryApply(clone(st), p, a)) return a; }
  if (!danger && !more.length) return null;
  if (c >= 8 && n >= 1 && need(st, p, att, plusArea) - 2 <= 0) { const a = kengen(st, p, LAKE, 1); if (a) return a; }
  if ((more.length || life <= dmg) && !attackEnds(st) && n >= 2) { const a = kengen(st, p, ALEX, 1); if (a) return a; }
  if (need(st, p, att, n >= 2 ? plusArea : 0) - Math.max(0, E.totalCores(st, q, att) - 1) <= 0 && (danger || more.length >= 2)) { const a = inHand(st, p, ACID) && magicX(st, p, inHand(st, p, ACID)); if (a) return a; }
  if (danger && life - dmg - more.length <= 0) { const a = inHand(st, p, MIST) && magicX(st, p, inHand(st, p, MIST)); if (a) return a; }
  if (life <= dmg && !attackEnds(st)) { const a = kengen(st, p, ALEX, 1); if (a) return a; }
  return null;
}

// ---------------------------------------------------------------- 効果の選択
const WANT = [NYX, FUWA, SUIREI, MAYU, ERIS, LAKE, FREED, THANA, BERT, EVIL, ESTO, ALEX, MIST, ACID, GRIP, MUTU, DIL];
function wantOf(st, p, no) {  // 手札に欲しい順（大きいほど欲しい）
  const has = me(st, p).hand.filter(c => c.no === no).length, c = cnt(st, p); let v = 20 - WANT.indexOf(no);
  if (no === NYX) v = onField(st, p, NYX) ? 15 : 40;
  if (no === SUIREI || no === BERT) v = c < 10 ? 22 : 14;
  if (no === FUWA) v = c >= 6 ? 30 : 16;
  if (no === ERIS) v = c >= 6 ? 25 : 13;
  if (no === MAYU) v = onField(st, p, MAYU) || me(st, p).trash.some(x => x.no === MAYU) ? 3 : 21;  // トラッシュからも出せる
  return v - has * 8;
}
const bestKill = (st, p, L, k) => {  // k 個のコアを除く対象：消えるもののうち脅威の大きいもの。消えないなら、消えるまでが近いもの
  const q = E.other(p), A = L.map(u => st.players[q].field.find(x => x.uid === u)).filter(Boolean); if (!A.length) return null;
  const dead = A.filter(x => need(st, p, x) - k <= 0 && need(st, p, x) > 0);
  return (dead.length ? dead.sort((a, b) => threat(st, q, b) - threat(st, q, a)) : A.sort((a, b) => need(st, p, a) - need(st, p, b) || threat(st, q, b) - threat(st, q, a)))[0].uid;
};
function choosePlan(st, p) {
  const pr = st.prompt, r = pr.reason || "", pl = me(st, p), q = E.other(p), one = u => ({type: "choose", cards: u == null ? [] : [u]}), yes = () => one(pr.cands[0]), no = () => one(null);
  const C = pr.cands || [], thin = n => pl.deck.length <= n;
  const mine = u => pl.field.find(x => x.uid === u);
  if (pr.what === "yesno") {
    if (/《神託》デッキの上から/.test(r)) return thin(6) ? no() : yes();
    if (/3枚ドローする/.test(r)) return thin(4) ? no() : yes();
    if (/ドローする|オープンする/.test(r)) return thin(2) ? no() : yes();
    if (r.startsWith("アシッドショット") && /コア2個/.test(r)) return cnt(st, p) < 10 || (!areaUsed(st, p) && units(st, q).length) ? yes() : no();
    if (r.startsWith("幽弓子爵ディルトス") && /バースト/.test(r)) return reviveOk(st, p) ? yes() : no();
    return null;
  }
  if (pr.what === "order") {  // カウントとLvコスト+1（コアが減った時）→《神託》→ ほか。エリスは、相手を消してから直接減らす
    const v = x => /コアが減った時/.test(x) ? 9 : /《神託》/.test(x) ? 8 : /争いの女神エリス.*Lvコスト/.test(x) ? 7 : /争いの女神エリス.*シンボル1つ/.test(x) ? 0 : 5;
    return /相手の /.test(C[0] || "") && C.every(x => /^\d+：相手の /.test(x)) ? null : one(C.slice().sort((a, b) => v(b) - v(a))[0]);
  }
  if (pr.what === "pick1" && /魂状態にする？/.test(r)) return yes();  // ニュクスは必ず魂状態に（【復活】で置き直せる。魔幽帝は魂状態のニュクスでも出せる）
  if (pr.what === "sumn") {  // 効果で出すとき：魔幽帝・フリード・タナトスは Lv2 まで。争いと不和を出す分は残す
    const n = C.map(x => parseInt(x, 10)), f = pr.place ? pr.place.no : null, lv2 = [MAYU, FREED, THANA, LAKE].includes(f) || /^(魔幽帝|龍神の覇王|幽煙双神|運命の)/.test(r);
    const hold = st.active === p && inHand(st, p, FUWA) && cnt(st, p) >= 8 ? 3 : 0, k = lv2 && n.includes(2) && pl.cores.reserve - 3 >= hold ? 2 : n[0];
    return one(C[n.indexOf(k)]);
  }
  if (pr.what === "fusehost") {  // 効果で出したブレイヴの合体先
    const L = C.map(mine).filter(Boolean), nx = r.startsWith("幽細剣") ? L.find(x => x.no === NYX) : null;
    const h = nx || L.filter(x => isUnit(faceOf(x))).sort((a, b) => rankHost(st, p, b) - rankHost(st, p, a))[0]; return one(h ? h.uid : null);
  }
  if (pr.what === "field" && /足りない/.test(r)) {  // 払うコア：消滅しないカードからだけ取る
    const L = C.map(mine).filter(fc => fc && spare(st, p, fc) > 0).sort((a, b) => rankHost(st, p, a) - rankHost(st, p, b)); return one(L.length ? L[0].uid : null);
  }
  if (pr.what === "open") return C.length > 1 && pr.n === 1 ? one(C.slice().sort((a, b) => wantOf(st, p, noOf(st, p, pr, b)) - wantOf(st, p, noOf(st, p, pr, a)))[0]) : null;
  if (pr.what === "trash") {
    const nos = C.map(u => [u, noOf(st, p, pr, u)]);
    if (r.startsWith("幽弓子爵ディルトス")) {  // 出して得をする順。争いと不和が場にいる（これから出す）ときは、シンボル3つになるラケシス
      const v = n => (n === LAKE && (onField(st, p, FUWA) || (inHand(st, p, FUWA) && cnt(st, p) >= 8)) ? 30 : 0) + [GRIP, LAKE, EVIL, ESTO, SUIREI, BERT].indexOf(n); return one(nos.sort((a, b) => v(b[1]) - v(a[1]))[0][0]);
    }
    if (pr.n === 1 && !pr.upto) return one(nos.sort((a, b) => wantOf(st, p, b[1]) - wantOf(st, p, a[1]))[0][0]);
    return null;
  }
  if (pr.what === "hand") {  // 手放す札：いちばん要らないもの
    const L = C.slice().sort((a, b) => wantOf(st, p, noOf(st, p, pr, a)) - wantOf(st, p, noOf(st, p, pr, b)));
    if (r.startsWith("運命の三女神ラケシス")) return one(pl.hand.length >= 3 && opp(st, p).cores.reserve >= 2 ? L[0] : null);
    if (r.startsWith("ムトゥードラゴン")) return one(thin(3) ? null : L[0]);
    return null;
  }
  if (pr.what === "field") {
    if (r.startsWith("イビル・フィッシャー")) {  // 最後の1個：自分のニュクス（カウント+2）。もうカウント10なら、相手の創界神
      const own = C.map(mine).filter(x => x && x.no === NYX && (x.cores || 0) >= 1).sort((a, b) => (a.cores || 0) - (b.cores || 0))[0], his = C.find(u => !mine(u) && (st.players[q].field.find(x => x.uid === u) || {}).cores);
      return one(own && (cnt(st, p) < 10 || (!areaUsed(st, p) && units(st, q).length)) ? own.uid : his);
    }
    if (!C.some(mine) && (r.startsWith("黒青の水霊") || r.startsWith("幽細剣エストッカー"))) { const u = bestKill(st, p, C, 1); return u ? one(u) : null; }
    if (r.startsWith("夜闇の契約神ニュクス")) {  // 契約技：アタックしている相手。次に、コアを1個にすれば消えるもの
      const A = C.map(u => st.players[q].field.find(x => x.uid === u)).filter(Boolean), w = x => threat(st, q, x) + (need(st, p, x, areaUsed(st, p) ? 0 : 1) - (E.totalCores(st, q, x) - 1) <= 0 ? 20 : 0);
      return A.length ? one(A.sort((a, b) => w(b) - w(a))[0].uid) : null;
    }
    if (r.startsWith("神世界の探索者アレックス")) { const u = st.battle && st.battle.attacker; return u && C.includes(u) ? one(u) : null; }
    if (r.startsWith("キズナミスト")) {  // アタックしている相手から、脅威の大きい順に
      const L = C.map(u => st.players[q].field.find(x => x.uid === u)).filter(Boolean).sort((a, b) => threat(st, q, b) - threat(st, q, a)); return {type: "choose", cards: L.slice(0, pr.n).map(x => x.uid)};
    }
    if (r.startsWith("龍神の覇王") && pr.upto && pr.n === 1 && st.battle && C.every(u => !mine(u))) {  // 指定アタック：BP で勝てる相手だけ
      const a = pl.field.find(x => x.uid === st.battle.attacker), L = C.map(u => st.players[q].field.find(x => x.uid === u)).filter(x => x && a && E.bp(st, q, x) < E.bp(st, p, a)).sort((x, y) => threat(st, q, y) - threat(st, q, x)); return one(L.length ? L[0].uid : null);
    }
    if (/契約神ニュクス|創界神ネクサス/.test(r) && C.some(u => mine(u) && mine(u).no === NYX)) {  // 減らすのはコアの少ないニュクスから、足すのは多いニュクスへ（1枚に4個ためて契約技を使えるように）
      const add = /コア\+1/.test(r) && !/ボイドに置/.test(r), L = C.map(mine).filter(x => x && x.no === NYX).sort((a, b) => ((a.cores || 0) - (b.cores || 0)) * (add ? -1 : 1)); return pr.n === 1 ? one(L[0].uid) : null;
    }
  }
  return null;
}
function noOf(st, p, pr, u) {
  for (const L of [pr.cards || [], me(st, p).hand, me(st, p).trash, me(st, p).deck, me(st, p).field, me(st, p).souls || []]) { const c = L.find(x => x.uid === u); if (c) return c.no; }
  return null;
}

// まだ回せる札があるか：定石のいちばん上の手が、回す札を出す手のとき
function develops(st, p) {
  const go = [NYX, SUIREI, BERT, ESTO, EVIL, MUTU, GRIP];
  for (const a of mainPlan(st, p)) { if (!tryApply(clone(st), p, a)) continue; if (a.type === "burst_set") return true; if (a.type === "revive") return true; const c = me(st, p).hand.find(x => x.uid === a.card); return !!c && go.includes(c.no) && a.type !== "core"; }
  return false;
}

// ---------------------------------------------------------------- 先読みにかける候補
function candidates(st, p, out) {
  const k = st.prompt.kind, pl = me(st, p);
  if (k === "attack" && !wantFlash(st, p)) return out.filter(a => a.type !== "attack" || syms(st, pl.field.find(x => x.uid === a.card) || {no: NYX}) > 0);
  if (k === "main") {
    out = out.filter(a => a.type !== "magic");  // マジックは相手の番のために持っておく（アシッドショットは下で足す）
    const add = [...activates(st, p, "hand"), ...activates(st, p, "trash", MAYU), brave(st, p, ESTO), brave(st, p, EVIL)];
    if (st.turn > 1) add.push(kengen(st, p, ERIS, 5), kengen(st, p, ERIS, 3));
    if (units(st, E.other(p)).length >= 2 && inHand(st, p, ACID)) add.push(magicX(st, p, inHand(st, p, ACID)));
    out.push(...add.filter(Boolean));
    // 回す札（ドロー・カウント）が残っているうちは、メインステップを終えない。相手の伏せたバースト（ターンを終わらせるもの）を怖がって何もしないと、カウントが進まず負ける
    if (develops(st, p) && pl.deck.length > 6 && !(pl.cores.life <= 2 && (inHand(st, p, ACID) || inHand(st, p, MIST)) && pl.cores.reserve <= 4)) out = out.filter(a => a.type !== "end_step");
  } else if (k === "flash") {
    out.push(...[...activates(st, p, "hand"), ...activates(st, p, "trash", MAYU), art(st, p), kengen(st, p, FUWA, 4), kengen(st, p, ERIS, 5), kengen(st, p, ERIS, 3), kengen(st, p, LAKE, 2), kengen(st, p, LAKE, 1), kengen(st, p, ALEX, 1)].filter(Boolean));
  } else if (k === "choose" && pl.field.some(x => x.no === NYX) && st.prompt.what === "sumn") {  // 置くコアの数は2つまでに絞る
    const C = st.prompt.cands; return [C[0], C.find(x => /^2個$/.test(x)), C.find(x => /^4個$/.test(x))].filter(Boolean).map(c => ({type: "choose", cards: [c]}));
  }
  return out;
}
function value(st, p) {
  const pl = me(st, p), c = cnt(st, p), d = pl.deck.length; let v = 0;
  const n = nyxOf(st, p); v += n ? 80 + Math.min(nyxCores(st, p), 6) * 6 : 0;
  v += Math.max(0, Math.min(c, 10) - 8) * 18;  // 共通の点はカウント8まで。このデッキは10まで伸ばしたい
  if (c >= 6 && !onField(st, p, MAYU) && pl.trash.some(x => x.no === MAYU)) v += 20;
  if (onField(st, p, MAYU)) v += 40;  // 相手のLvコスト+1が続く
  if (c >= 8 && inHand(st, p, FUWA)) v += 40;
  if (c >= 10 && inHand(st, p, FUWA)) v += 40;
  if (d < 8) v -= (8 - d) * 30;  // デッキ切れ
  return v;
}

S.register({key: "nyx", name: "契約神ニュクス", label: "契約神ニュクス（幽魔）", contract: NYX, LIST,
  order: () => "first", first: contractFirst, mainPlan, attackPlan, flashPlan, choosePlan, candidates, noHardcast, keep, value,
  hideEasy: [NYX, SUIREI, BERT, GRIP, MUTU, EVIL, ESTO, ACID, MIST], hideFlash: Object.keys(LIST), noBurstSet: []});
})(typeof window !== "undefined" ? window : globalThis);
