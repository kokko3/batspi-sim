// 光契約（光虫の旗手ファラ）の打ち手。共通の先読みは ai_strong.js、ここはデッキの中身と定石だけ
// 打ち方の考察（番号つき）は tasks/20270102-個人-1/phara.md。変えるときはそこも直す
(function (root) {
"use strict";
const S = root.StrongAI, {E, AI, tryApply, clone, faceOf, isUnit, playX, magicX, mirageActions, attackEnds, isSoul, withCores} = S.kit;

const FARA = "BS76-CX03", BUG = "BS76-T001", SANDRA = "BS77-X09", CATT = "BS76-AX03", LUX = "BS76-X07", BISON = "BS76-X08", BASI = "BS76-035",
  TORIBA = "BS76-037", AGEHA = "BS76-038", MANTIS = "BS76-041", JINBEI = "BS76-042", MORPHO = "BS77-027", HALL = "BS76-072", DRIVE = "BS76-X15",
  TROOPS = "BS77-071", PHOTON = "BS76-085", SQUASH = "BS76-086", ALTEMIC = "BS44-092";
// 公式のデッキ特集（BS76）の40枚が土台。BS77 のサンドラ・モルフォ・アンエクスペンデッドトループスを足した（枚数は推定。phara.md）
const LIST = {[FARA]: 3, [SANDRA]: 3, [CATT]: 3, [LUX]: 3, [BISON]: 2, [BASI]: 3, [TORIBA]: 2, [AGEHA]: 2, [MANTIS]: 1, [JINBEI]: 3, [MORPHO]: 2,
  [HALL]: 3, [DRIVE]: 3, [TROOPS]: 2, [PHOTON]: 1, [SQUASH]: 2, [ALTEMIC]: 2};

const FK = [SANDRA, CATT, LUX, BISON, BASI, AGEHA, MANTIS, MORPHO];          // 《F契約煌臨》を持つカード
const STEP = {[MORPHO]: 1, [BASI]: 2, [AGEHA]: 2, [CATT]: 3, [MANTIS]: 3, [SANDRA]: 4, [LUX]: 5, [BISON]: 5};  // 下の段へは重ねない
const WANT = {[SANDRA]: 3, [CATT]: 2, [LUX]: 2, [BISON]: 2, [BASI]: 2, [AGEHA]: 2, [MANTIS]: 1, [MORPHO]: 1};  // 置きたいコア（上の効果が使える Lv まで）

const pl = (st, p) => st.players[p];
const isBug = c => c.no === BUG;
const kouBugs = fc => (fc.kou || []).filter(isBug).length;
const hasFara = fc => fc.no === FARA || (fc.kou || []).some(k => k.no === FARA);
const syms = (st, fc) => { try { return E.symsOf(fc, st).length; } catch (e) { return faceOf(fc).symbols.length; } };
const units = (st, p) => pl(st, p).field.filter(x => isUnit(faceOf(x)));
const ups = (st, p) => units(st, p).filter(x => x.state === "up");
const bugsOn = (st, p) => pl(st, p).field.filter(isBug);
const inHand = (st, p, no) => pl(st, p).hand.find(c => c.no === no);
const sealed = (st, p) => pl(st, p).soul === "life";
const bpOf = (st, p, x) => { try { return E.bp(st, p, x); } catch (e) { return 0; } };
const light = x => (faceOf(x).families || []).includes("光虫");
const works = (st, p, a) => a && tryApply(clone(st), p, a);
const one = u => ({type: "choose", cards: u == null ? [] : [u]});

// ---------------------------------------------------------------- 《F契約煌臨》
// 場に置いてあるファラ・魂状態のファラに重ねると頭数が1体増える。スピリットへは上の段だけ
function kouTargets(st, p, c) {
  let o; try { o = E.kourinOpts(st, p, c); } catch (e) { return []; }
  if (!o || o.why) return [];
  return o.targets.filter(t => t.soul || t.no === FARA || (STEP[c.no] || 0) > (STEP[t.no] || 0) || (st.step === "attack" && t.no !== c.no && [CATT, AGEHA, MANTIS].includes(c.no) && t.no !== LUX && t.no !== BISON));
}
function kouAction(st, p, c, t) {
  const P = pl(st, p), have = t.soul ? 0 : t.cores || 0, a = {type: "kourin", card: c.uid, target: t.uid};
  const leave = c.no === SANDRA ? 2 : 0;  // サンドラは「プラチナム・バグ」2体に置くコアを残す
  const n = Math.max(have >= 1 ? 0 : 1, Math.min((WANT[c.no] || 1) - have, P.cores.reserve - leave));
  if (n <= 0) return a;
  if (n <= P.cores.reserve) return Object.assign(a, {cores: {reserve: n}});
  const x = P.field.filter(y => y.uid !== t.uid && (isBug(y) ? y.cores >= 2 : faceOf(y).kind === "nexus" ? y.cores >= 1 : y.cores >= 3)).sort((m, k) => k.cores - m.cores)[0];  // リザーブが空なら、余っているカードから1個
  return x ? Object.assign(a, {cores: {[x.uid]: 1}}) : a;
}
const hostRank = (st, p, t) => t.soul ? 0 : t.no === FARA ? 1 : 2 + (STEP[t.no] || 0);
function kouList(st, p, nos) {
  const out = [], seen = new Set();
  for (const c of pl(st, p).hand) {
    if (!nos.includes(c.no) || seen.has(c.no)) continue; seen.add(c.no);
    if (sealed(st, p) && !(c.no === CATT && st.step === "attack" && (pl(st, p).count || 0) >= 4)) continue;  // ライフのソウルコアは払わない
    for (const t of kouTargets(st, p, c).sort((a, b) => hostRank(st, p, a) - hostRank(st, p, b))) out.push(kouAction(st, p, c, t));
  }
  return out;
}
const firstOk = (st, p, L) => L.find(a => works(st, p, a)) || null;

// ---------------------------------------------------------------- メイン
// このターンに出せそうな打点の見積もり（サンドラの煌臨元2枚破棄で「光虫」全部に白シンボル1つ）
function reach(st, p) {
  const A = ups(st, p).filter(x => E.canAttack(st, p, x)), base = A.reduce((n, x) => n + syms(st, x), 0);
  const sandra = units(st, p).some(x => x.no === SANDRA && E.level(st, p, x) >= 2 && kouBugs(x) >= 2);
  return {base, n: A.length, all: base + (sandra ? A.filter(light).length : 0)};
}
// バイソンX の詰め：スピリットでアタック → 重ねて回復（シンボル2）→ もう1回アタック。合計4点＋ほかのアタック
function bisonPlan(st, p) {
  const P = pl(st, p), q = E.other(p); if (!inHand(st, p, BISON) || (P.count || 0) < 6 || sealed(st, p) || P.soul === "trash") return false;
  const A = ups(st, p).filter(x => E.canAttack(st, p, x)), host = A.find(x => FK.includes(x.no) && x.no !== BISON); if (!host) return false;
  return A.reduce((n, x) => n + (x === host ? 4 : syms(st, x)), 0) - ups(st, q).length * 2 >= pl(st, q).cores.life;
}
function mainKou(st, p) {
  const P = pl(st, p), q = E.other(p), opp = pl(st, q), canAtk = st.turn > 1 && !attackEnds(st), blk = ups(st, q).length, bugs = bugsOn(st, p).length;
  const oppUnits = units(st, q).length, w = {};
  if (!canAtk) { w[BASI] = 90; }                                            // アタックできない番：手札を増やすバシリスクだけ
  else {
    w[SANDRA] = 100;                                                          // 打点の主役
    if (bisonPlan(st, p)) return null;                                        // バイソンX は、アタックして疲労したスピリットに重ねる（煌臨時の回復が生きる）。ソウルコアを残す
    w[BISON] = P.cores.life <= 1 ? 110 : 10;
    w[BASI] = P.hand.length <= 3 ? 105 : 80;
    w[CATT] = oppUnits ? ((P.count || 0) >= 4 ? 40 : 85) : 60;                // カウント4以上なら、アタックステップにソウルコア無しで重ねる
    w[MORPHO] = 20;
  }
  const L = Object.keys(w).filter(no => w[no] && inHand(st, p, no)).sort((a, b) => w[b] - w[a]);
  for (const no of L) { const a = firstOk(st, p, kouList(st, p, [no])); if (a) return a; }
  return null;
}
// 先読みにかけず、すぐ打つ手（損の無いもの）：ファラの配置・バーストのセット・トリバ
function first(st, p) {
  const P = pl(st, p), c = inHand(st, p, FARA); if (c) { let a = null; try { a = playX(st, p, c, false); } catch (e) {} if (a) return a; }
  if (!P.burst) { const b = inHand(st, p, JINBEI) || inHand(st, p, BISON); if (b) return {type: "burst_set", card: b.uid}; }
  return mirageActions(st, p)[0] || null;
}
const FARA_ZONE = (st, p) => [...pl(st, p).trash, ...(pl(st, p).souls || [])].some(c => c.no === FARA);
function* mainPlan(st, p) {
  const P = pl(st, p);
  const play = no => { const c = inHand(st, p, no); if (!c) return null; try { return playX(st, p, c, false); } catch (e) { return null; } };
  const mag = no => { const c = inHand(st, p, no); return c ? magicX(st, p, c) : null; };
  let a;
  if ((a = play(FARA))) yield a;                                             // ① ファラは引いた分だけ置く（置くたびに「プラチナム・バグ」とカウント）
  if (!P.burst) { const c = inHand(st, p, JINBEI) || inHand(st, p, BISON); if (c) yield {type: "burst_set", card: c.uid}; }  // ② ジンベー（自分の「プラチナム・バグ」で発動）。無ければバイソンX
  const ms = mirageActions(st, p); if (ms.length) yield ms[0];               // ③ トリバ（《F契約煌臨》のたびに1体）
  if (P.burst && P.burst.no === JINBEI && (P.count || 0) >= 3 && (a = mag(PHOTON))) yield a;  // ④ ジンベーの起動
  if ((a = play(HALL))) yield a;                                             // ⑤ 白の大音楽堂
  const faraAny = FARA_ZONE(st, p) || inHand(st, p, FARA) || P.field.some(x => x.no !== FARA && hasFara(x));
  if (faraAny && (a = mag(TROOPS))) yield a;                                 // ⑥ ファラの配置し直し＋1枚ドロー
  if (st.turn > 1 && (a = mag(DRIVE))) yield a;                              // ⑦ 探す＋ファラの配置し直し
  if ((a = mainKou(st, p))) yield a;                                         // ⑧ 《F契約煌臨》
  if (st.turn > 1 && (a = mag(PHOTON)) && P.cores.reserve >= 2) yield a;
  if (st.turn > 1) for (const no of [MORPHO, BASI, AGEHA, CATT, SANDRA, LUX]) {  // ⑨ 余ったコアで、軽減が効く分を普通に召喚（手札で使う分は1枚残す）
    const n = P.hand.filter(c => c.no === no).length, keep = [CATT, SANDRA, LUX].includes(no) ? 1 : 0; if (n <= keep) continue;
    if ((a = play(no))) yield a;
  }
  // ⑩ Lv 上げ：効果の使える Lv まで
  for (const x of units(st, p).sort((m, k) => (STEP[k.no] || 0) - (STEP[m.no] || 0))) { const n = (WANT[x.no] || 0) - E.totalCores(st, p, x); if (n > 0 && n <= P.cores.reserve) yield {type: "core", src: "reserve", dst: x.uid, n, soul: false}; }
  const h = P.field.find(x => x.no === HALL && !x.cores); if (h && P.cores.reserve >= 3) yield {type: "core", src: "reserve", dst: h.uid, n: 1, soul: false};
  yield {type: "end_step"};
}

// ---------------------------------------------------------------- アタック
function attackPlan(st, p) {
  const q = E.other(p), P = pl(st, p), opp = pl(st, q), A = ups(st, p).filter(x => E.canAttack(st, p, x) && (syms(st, x) > 0 || hasFara(x)));
  const end = {type: "end_step"}; if (!A.length) return end;
  const B = ups(st, q), R = reach(st, p), blkMax = Math.max(0, ...B.map(x => bpOf(st, q, x)));
  // サンドラ・ファラが下にいるスピリットから（「プラチナム・バグ」・ドロー・除去が先に起きる）。素のトークンは最後
  const val = x => (x.no === CATT ? 50 : 0) + (x.no === SANDRA && kouBugs(x) >= 2 ? 45 : 0) + (x.no === BASI ? 40 : 0) + (hasFara(x) ? 30 : 0) + (isBug(x) ? -50 : 0) + bpOf(st, p, x) / 1000;
  const first = A.slice().sort((a, b) => val(b) - val(a))[0];
  if (R.all - Math.min(B.length, R.n) * 2 >= opp.cores.life || !B.length) {
    if (isBug(first) && R.all < opp.cores.life && units(st, q).length > pl(st, p).cores.life) return end;
    return {type: "attack", card: first.uid};
  }
  const clears = [CATT, AGEHA, MANTIS].includes(first.no) || (first.no === LUX && bugsOn(st, p).length);  // アタック時に退かせる
  if (bpOf(st, p, first) > blkMax || (clears && B.length <= 2) || (inHand(st, p, CATT) && (P.count || 0) >= 4)) return isBug(first) ? end : {type: "attack", card: first.uid};
  return end;
}
const acts = (st, p, no) => {
  const out = [];
  for (const x of pl(st, p).field) { if (x.no !== no) continue; let abs = []; try { abs = E.fieldAbilities(st, x.uid); } catch (e) {} for (const ab of abs) if (ab.kind === "activated" && (ab.act || []).includes("フラッシュ")) out.push({x, ab, a: {type: "activate", card: x.uid, ability: ab.id}}); }
  return out;
};
// 空振り（破棄・破壊する「プラチナム・バグ」が足りない）の起動はしない。何も起きない起動を繰り返して終わらなくなる
const useful = (st, p, z) => z.x.no === SANDRA ? kouBugs(z.x) >= 2 : /4枚を破棄/.test(z.ab.text || "") ? kouBugs(z.x) >= 4 : bugsOn(st, p).length > 0;
function flashPlan(st, p) {
  const b = st.battle; if (!b) return null;
  const P = pl(st, p), q = E.other(p), opp = pl(st, q), C = P.count || 0;
  const att = pl(st, b.player).field.find(x => x.uid === b.attacker), bugs = bugsOn(st, p);
  if (!att) return null;
  const targets = units(st, q);
  if (b.player === p) {  // 自分のアタック中
    const dmg = b.blocker ? 0 : syms(st, att), life = opp.cores.life;
    const lux4 = acts(st, p, LUX).find(z => /4枚を破棄/.test(z.ab.text || "") && kouBugs(z.x) >= 4);
    if (lux4 && life <= 2 + dmg && works(st, p, lux4.a)) return lux4.a;      // ファラ・ルクス：煌臨元4枚でライフ2個（詰め）
    const san = acts(st, p, SANDRA).find(z => kouBugs(z.x) >= 2);
    if (san) { const rest = ups(st, p).filter(light).length; if ((rest >= 1 || life <= dmg + 1 || !b.blocker) && works(st, p, san.a)) return san.a; }  // サンドラ：「光虫」全部に白シンボル
    const lux = acts(st, p, LUX).find(z => /1体を破壊/.test(z.ab.text || ""));
    if (lux && bugs.length && targets.length && works(st, p, lux.a) && (ups(st, q).length || lux.x.state !== "up")) { const k = `${st.turn}`; if (ups(st, q).length || (st.used || {})[`x07u${k}`] == null) return lux.a; }
    if (!sealed(st, p) && P.soul !== "trash" && C >= 6 && inHand(st, p, BISON) && (life > dmg || b.blocker) && (bisonPlan(st, p) || life <= 4 || !inHand(st, p, LUX))) {  // バイソンX：疲労しているアタック中のスピリットに重ねて回復
      const a = firstOk(st, p, kouList(st, p, [BISON]).filter(z => z.target === att.uid)); if (a) return a;
    }
    // カウント4以上なら、カトレアはソウルコア無しで重ねられる：置いてあるファラ・魂状態なら、回復状態の1体が増える
    const cat = firstOk(st, p, kouList(st, p, [CATT]).filter(a => C >= 4)); if (cat) return cat;
    if (!sealed(st, p) && P.soul !== "trash") {
      const a = firstOk(st, p, kouList(st, p, [LUX]).concat(ups(st, q).length ? kouList(st, p, [MANTIS, AGEHA]) : [])); if (a) return a;
    }
    return null;
  }
  // 相手のアタック中：アタックしている相手をデッキの下へ
  if (b.blocker) { const mine = P.field.find(x => x.uid === b.blocker); if (mine && bpOf(st, p, mine) > bpOf(st, q, att)) return null; }
  const dmg = Math.max(1, syms(st, att)), more = ups(st, q).filter(x => x.uid !== att.uid).length, danger = P.cores.life <= dmg + more;
  const lux = acts(st, p, LUX).find(z => /1体を破壊/.test(z.ab.text || "")); if (lux && bugs.length && works(st, p, lux.a)) return lux.a;
  const cat = C >= 4 && firstOk(st, p, kouList(st, p, [CATT])); if (cat) return cat;
  const k = firstOk(st, p, sealed(st, p) || P.soul === "trash" ? [] : kouList(st, p, [...(bugs.length ? [LUX] : []), AGEHA, MANTIS])); if (k) return k;
  if (!b.blocker && !attackEnds(st) && danger) {
    for (const no of P.cores.life <= dmg ? [SQUASH, ALTEMIC] : [ALTEMIC, SQUASH]) { const c = inHand(st, p, no), a = c && magicX(st, p, c); if (a && works(st, p, a)) return a; }
  }
  return null;
}
function blockPlan(st, p) {  // 負けるアタックは、「プラチナム・バグ」で受ける（煌臨元になる）
  const b = st.battle, q = E.other(p), att = pl(st, q).field.find(x => x.uid === b.attacker), L = E.blockers(st); if (!att || !L.length) return null;
  const abp = bpOf(st, q, att), dmg = Math.max(1, syms(st, att)), life = pl(st, p).cores.life, more = ups(st, q).length;
  const win = L.filter(x => bpOf(st, p, x) > abp).sort((m, k) => bpOf(st, p, m) - bpOf(st, p, k)); if (win.length) return {type: "block", card: win[0].uid};
  const bug = L.filter(isBug).sort((m, k) => m.cores - k.cores)[0];
  const host = units(st, p).some(x => FK.includes(x.no));
  if (bug && (life <= dmg + more || dmg >= 2 || (host && life <= 3))) return {type: "block", card: bug.uid};
  if (life <= dmg) return {type: "block", card: L.slice().sort((m, k) => bpOf(st, p, m) - bpOf(st, p, k))[0].uid};
  return {type: "no_block"};
}

// ---------------------------------------------------------------- 効果の選択
// 手札に欲しい順（探す・入れ替える・残す）
function need(st, p, c) {
  const P = pl(st, p), dup = P.hand.filter(x => x.no === c.no && x.uid !== c.uid).length, C = P.count || 0;
  const base = {[FARA]: 95, [SANDRA]: 90, [CATT]: 85, [LUX]: 70, [DRIVE]: 72, [TROOPS]: 74, [BASI]: 60, [JINBEI]: P.burst ? 20 : 78, [BISON]: C >= 4 ? 65 : 40, [HALL]: 50, [TORIBA]: P.mirage ? 5 : 55, [AGEHA]: 48, [MANTIS]: 35, [MORPHO]: 30, [PHOTON]: 32, [SQUASH]: 45, [ALTEMIC]: 44}[c.no] || 10;
  return base - dup * 25;
}
function harmValue(st, p, u) {  // 退かせる相手の順：いまアタックしている相手 → 回復状態 → BP
  const q = E.other(p), x = pl(st, q).field.find(y => y.uid === u); if (!x) return -1;
  const b = st.battle, f = faceOf(x);
  return (b && b.player === q && b.attacker === u ? 1000 : 0) + (b && b.player === p && b.blocker === u ? 900 : 0) + (isUnit(f) ? 200 : 0) + (isUnit(f) && x.state === "up" ? 150 : 0) + bpOf(st, q, x) / 200 + syms(st, x) * 30 + (x.kou || []).length * 10 + (x.cores || 0) * 3;
}
function choosePlan(st, p) {
  const pr = st.prompt, r = pr.reason || "", P = pl(st, p), q = E.other(p), yes = one(pr.cands[0]), no = one(null);
  const onF = u => P.field.find(x => x.uid === u), card = u => [...P.hand, ...P.deck.filter(c => (P.peek || []).includes(c.uid)), ...P.trash, ...(P.souls || []), ...(pr.cards || [])].find(c => c.uid === u);
  const src = ((st.windows[0] || {}).auto || {}).src, me = src && P.field.find(x => x.uid === src);
  if (pr.what === "yesno") {
    if (/相手のバーストをデッキの下に戻す/.test(r)) {                          // 「プラチナム・バグ」の破壊：相手のバーストがあるか、煌臨元にしたいとき
      const want = units(st, p).some(x => FK.includes(x.no) && kouBugs(x) < (x.no === SANDRA ? 2 : 1));  // 煌臨元に欲しいスピリットがいる（サンドラは2枚）。ネクサスのファラの分でも入れられる
      return bugsOn(st, p).length && (pl(st, q).burst || want) ? yes : no;
    }
    if (/ライフが1しか減らない/.test(r)) return st.active !== p && bugsOn(st, p).length ? yes : no;
    if (/ドローする|オープンする/.test(r) && P.deck.length <= 3) return no;
    if (/^アンエクスペンデッドトループス/.test(r) && st.active !== p) return no;  // 相手のメインステップに使うと、次の自分のターンに相手のライフを減らせない
    return yes;                                                              // 残り（「プラチナム・バグ」を出す・カウント+1・ドロー・バーストの発動など）は全部する
  }
  if (pr.what === "tokn") return yes;                                        // 出せるだけ出す
  if (pr.what === "sumn") {                                                  // ジンベー・バイソンX を出すときのコア：Lv の上がる所まで。次のコアを残す
    const n = pr.cands.map(x => parseInt(x, 10)), keep = st.active === p ? 2 : 0, lv = [4, 3, 2, 1].find(k => n.includes(k) && k + keep <= P.cores.reserve); return one(pr.cands[lv ? n.indexOf(lv) : 0]);
  }
  if (/トークン「プラチナム・バグ」に置くコアが/.test(r)) {                    // 余っているコアだけ（重ねたスピリットの Lv は落とさない）
    const L = pr.cands.map(onF).filter(x => x && (isBug(x) ? x.cores >= 2 : faceOf(x).kind === "nexus" ? x.cores >= 1 : x.cores > Math.min(WANT[x.no] || 1, 2))).sort((m, k) => k.cores - m.cores); return one(L.length ? L[0].uid : null);
  }
  if (/煌臨元に追加するスピリットを選ぶ/.test(r)) {                           // サンドラ（2枚）→ ファラ・ルクス → まだ1枚も無いスピリット
    const v = x => x.no === SANDRA && kouBugs(x) < 2 ? 100 : x.no === LUX ? 80 : (kouBugs(x) ? 0 : 60) + (STEP[x.no] || 0);
    const L = pr.cands.map(onF).filter(Boolean).sort((m, k) => v(k) - v(m)); return L.length ? one(L[0].uid) : null;
  }
  if (/「プラチナム・バグ」を破壊して、数を\+1する/.test(r)) {                 // バシリスク：手札+1。マンティス：退かせる相手が2つ以上のとき
    const L = pr.cands.map(onF).filter(Boolean).sort((m, k) => (m.state === "up") - (k.state === "up") || m.cores - k.cores); if (!L.length) return no;
    if (me && me.no === MANTIS && pl(st, q).field.length < 2) return no; return one(L[0].uid);
  }
  if (pr.what === "field" && !pr.upto && pr.cands.every(u => onF(u) && isBug(onF(u)))) {  // 破壊する「プラチナム・バグ」：疲労しているもの → コアの少ないもの
    const L = pr.cands.map(onF).sort((m, k) => (m.state === "up") - (k.state === "up") || m.cores - k.cores); return {type: "choose", cards: L.slice(0, pr.n).map(x => x.uid)};
  }
  if (pr.what === "field" && pr.cands.every(u => pl(st, q).field.some(x => x.uid === u))) {
    return {type: "choose", cards: pr.cands.slice().sort((m, k) => harmValue(st, p, k) - harmValue(st, p, m)).slice(0, pr.n)};
  }
  if (/入れ替える手札を選ぶ/.test(r)) {                                       // 白の大音楽堂：いらない手札と、オープンした「旗種」の白を入れ替える（オープンした順に入る）。カウント+1
    const open = P.deck.filter(c => (P.peek || []).includes(c.uid) && (faceOf(c).families || []).includes("旗種") && (faceOf(c).attributes || "") === "白");
    const H = P.hand.filter(c => pr.cands.includes(c.uid)).sort((m, k) => need(st, p, m) - need(st, p, k)); let best = 1, sum = 0, top = -1e9;
    for (let i = 0; i < Math.min(open.length, H.length, pr.n); i++) { sum += need(st, p, open[i]) - need(st, p, H[i]); if (sum > top) { top = sum; best = i + 1; } }
    return top < -40 ? no : {type: "choose", cards: H.slice(0, best).map(c => c.uid)};
  }
  if (/フラッグネクサス|召喚するカードを1枚まで/.test(r)) {                    // ファラの配置：手札・トラッシュ・魂状態 → 煌臨元（2枚あるほうから）
    const onKou = u => P.field.find(x => (x.kou || []).some(k => k.uid === u)), v = u => { const h = onKou(u); return h ? (h.kou.filter(k => k.no === FARA).length > 1 ? 2 : h.state === "up" ? 0 : 1) : 3; };
    return one(pr.cands.slice().sort((a, b) => v(b) - v(a))[0]);
  }
  if (pr.what === "open" || (pr.what === "hand" && pr.cands.every(u => card(u)))) {  // 手札に加えるカード
    const L = pr.cands.map(card).filter(Boolean); if (L.length !== pr.cands.length) return null;
    return {type: "choose", cards: L.sort((a, b) => need(st, p, b) - need(st, p, a)).slice(0, pr.n).map(c => c.uid)};
  }
  return null;
}

// ---------------------------------------------------------------- 先読みにかける手
function candidates(st, p, out) {
  const k = st.prompt.kind;
  if (k === "main" || k === "flash") {
    out = out.filter(a => a.type !== "kourin").concat(kouList(st, p, FK));
    if (k === "main") out = out.filter(a => a.type !== "magic" || ![SQUASH, ALTEMIC].includes((pl(st, p).hand.find(c => c.uid === a.card) || {}).no));
    if (k === "flash") for (const no of [SANDRA, LUX]) for (const z of acts(st, p, no)) if (useful(st, p, z)) out.push(z.a);
  }
  if (k === "attack") out = out.filter(a => a.type !== "attack" || pl(st, p).field.some(x => x.uid === a.card && (syms(st, x) > 0 || hasFara(x))));
  return out;
}

S.register({
  key: "phara", name: "光契約ファラ", label: "光契約ファラ", contract: FARA, LIST,
  order: () => "first", first,
  mainPlan, attackPlan, flashPlan, blockPlan, choosePlan, candidates,
  noHardcast: () => [JINBEI, TORIBA, BISON], hideEasy: [...FK, SQUASH, ALTEMIC, PHOTON, DRIVE, TROOPS], hideFlash: FK, noBurstSet: [],
  // 煌臨元の「プラチナム・バグ」（スピリットの効果を受けない・サンドラの打点）と、カウント4以上で手札にあるカトレアの分
  value: (st, p) => { const P = pl(st, p); return units(st, p).reduce((n, x) => n + Math.min(3, kouBugs(x)) * 12, 0) + (P.souls || []).filter(c => c.no === FARA).length * 20 + ((P.count || 0) >= 4 && inHand(st, p, CATT) ? 25 : 0); },
});
})(typeof window !== "undefined" ? window : globalThis);
