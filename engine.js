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
const isContract = fa => !!fa && /契約/.test(fa.category || "");  // 契約スピリット/契約ネクサス/契約アルティメット（契約カード。7期〜）
function kindOf(cat) {
  if (cat.includes("ネクサス")) return "nexus";
  if (cat.includes("マジック")) return "magic";
  if (cat.includes("トークン")) return "token";
  if (cat.includes("アルティメット")) return "ultimate";  // 6期：アルティメットはスピリットではない（効果の「スピリット」には入らない。manual-eternal 10）
  return "spirit";
}
// 5期【分身】で出す分身スピリット（コスト0/系統：「分身」/①Lv1 BP3000/緑のトークン）。カードの束には無いのでここで足す（BS23-022・025 ほか）
const BUNSHIN_NO = "TK-BUNSHIN";
function loadCards(obj) { CARDS = obj; if (!CARDS[BUNSHIN_NO]) CARDS[BUNSHIN_NO] = {name: "分身", faces: {A: {name: "分身", category: "トークン", attributes: "緑", families: ["分身"], cost: 0, reduction: "", symbols: ["緑"], levels: [[1, 1, 3000]], effect: ""}}}; for (const k in FACE_CACHE) delete FACE_CACHE[k]; }
// 10期 BSC32-027 ライラ・エイプリル：「ペンタン」として扱う間の番号。"PW10~元の番号"（スピリット）・"PB10~元の番号"（合体しているブレイヴ）。元の番号が残るので保存を読み直しても戻せる
const PENTAN = {
  "PW10~": {name: "ペンタン", faces: {A: {name: "ペンタン", category: "スピリット", attributes: "黄", families: ["歌鳥", "漂精"], cost: 0, reduction: "", symbols: ["黄"], levels: [[1, 1, 1000]], effect: ""}}},
  "PB10~": {name: "ペンタン", faces: {A: {name: "ペンタン", category: "ブレイヴ", attributes: "黄", families: [], cost: 0, reduction: "", symbols: [], levels: [[1, 0, 0]], effect: ""}}},
};
function getCard(no) { const c = CARDS[no] || PENTAN[String(no).slice(0, 5)]; if (!c) err(`カードが見つからない: ${no}`); return c; }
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
  { const fm = (eff || "").match(/^このカードは系統：「([^」]+)」を持つ/m); if (fm) out.families = out.families.concat([fm[1]]); }  // 7期 部品 famAlso：このカードは系統：「X」を持つ
  out.brave = /ブレイヴ/.test(f.category || ""); out.braveBp = f.bb || 0;  // ブレイヴ（3期）：合体先に足す BP+
  if (out.brave) { out.fuse = fuseCondOf(eff);
    out.twin = /(?:左右|右|左)合体条件/.test(eff);  // 左右合体（8期 W4 部品 twin）
    const rm = eff.match(/(?:^|\n)右合体条件[:：]([^\n]*)/), lm = eff.match(/(?:^|\n)左合体条件[:：]([^\n]*)/);
    if (rm && lm && rm[1] !== lm[1]) { out.fuseR = fuseCondOf("合体条件：" + rm[1]); out.fuseL = fuseCondOf("合体条件：" + lm[1]); } }
  { const tc = (eff || "").match(/トラッシュにあるこの(?:スピリット|ブレイヴ|アルティメット)カードはコスト(\d+)として扱う/); if (tc) out.trashCost = +tc[1]; }  // 7期 部品 trashCost：トラッシュにあるときのコスト（絞りの f._trash が見る）
  out.braveNoFight = out.brave && /このブレイヴは、疲労せず、スピリット状態のとき、アタックとブロックができない/.test(eff);  // 7期 左右合体ブレイヴ：スピリット状態ではアタックもブロックもできない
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

// ---------------------------------------------------------------- ブレイヴ（3期・2026-12-11）
// 合体スピリット：スピリットの場のカード fc に fc.brv = {uid, no, side, owner}（ブレイヴのカード）を載せる。ブレイヴは pl.field の外に置き、1体として扱う
// 合体中は BP+（face.braveBp）・コスト・色・シンボル・《合体時》の効果（ab.fused）を足す。名前・系統・Lvコスト・軽減は合体先のまま（公式ルール「ブレイヴ」）
// 《合体条件：…》：コストN以上／系統（「神星/光導/星魂」はどれか）／効果の記述を持たない
function fuseCondOf(eff) {
  { const mm = (eff || "").match(/合体条件[:：]\n([^\n《［【（]+)\n([^\n《［【（]+)(?:\n|$)/);  // 6期 SD27-006：合体条件が2行（どちらか一方を満たせばよい）
    if (mm) { const a = fuseCondOf("合体条件：" + mm[1]), b = fuseCondOf("合体条件：" + mm[2]); if (a && b) { const ka = a.kinds || ["spirit"], kb = b.kinds || ["spirit"]; return {any: [a, b], kinds: [...new Set(ka.concat(kb))]}; } } }
  const m = (eff || "").match(/《合体条件[:：]([^》]*)》/) || (eff || "").match(/(?:左右|右|左)?合体条件[:：]([^\n/／&＆]*)/); if (!m) return null;  // 7期：右合体条件・左合体条件・左右合体条件（左右の区別は未実装・推定）
  const t = m[1], c = {};
  const cm = t.match(/コスト(\d+)以上/); if (cm) c.costMin = +cm[1];
  const cx = t.match(/コスト(\d+)以下/); if (cx) c.costMax = +cx[1];  // 5期：コストN以下
  const ci = t.match(/コスト((?:\d+[\/／])+\d+)/); if (ci) c.costIn = ci[1].split(/[\/／]/).map(Number);  // 5期：コスト0/1/2/3 など
  if (/効果の記述を持たない/.test(t)) c.noText = true;
  if (/アルティメット/.test(t)) c.kinds = /スピリット[\/／]アルティメット/.test(t) ? ["spirit", "ultimate"] : ["ultimate"];  // 6期：合体条件にアルティメットがあればアルティメットとも合体できる（manual-eternal「スピリットの代わりにアルティメットと」）
  if (!cm && !cx && !ci && !c.noText && !c.kinds) c.fams = t.split(/[\/／]/).map(x => x.replace(/^(?:系統[:：]?)?「?|」(?:を持つスピリット)?$/g, "").trim()).filter(Boolean);  // 「「光導」を持つスピリット」も（6期 SD27-006）
  return c;
}
const braveFace = b => face(b.no, b.side || "A");
// 部品 twin（左右合体＝異魔神ブレイヴ。8期 W4）：合体条件が「右合体／左合体」のブレイヴはスピリット2体まで合体できる。合体先ごとに同じ uid のブレイヴを持たせ、lr（"R"右合体／"L"左合体）で【右合体時】【左合体時】を分ける
const hostsOfBrave = (st, uid) => { const out = []; for (const pl of Object.values(st.players)) for (const h of pl.field) for (const b of bravesOf(h)) if (b.uid === uid) out.push([h, b]); return out; };
function dropBraveRef(fc, uid) { if (fc.brvMore) fc.brvMore = fc.brvMore.filter(x => x.uid !== uid); if (fc.brv2 && fc.brv2.uid === uid) { delete fc.brv2; braveRefill(fc); } if (fc.brv && fc.brv.uid === uid) { delete fc.brv; bravePromote(fc); } }
const stripTwin = (st, uid) => { for (const [h] of hostsOfBrave(st, uid)) dropBraveRef(h, uid); };  // ブレイヴが場を離れた：もう片方の合体先からも外す
// もう1体に合体できる左右合体ブレイヴか（合体先が1体だけで、host がまだ持っていない）
const twinRoom = (st, host, b) => { if (!braveFace(b).twin) return false; const hs = hostsOfBrave(st, b.uid); return hs.length === 1 && hs[0][0] !== host; };
const sideCond = (st, p, fc, bf, side) => bf.fuseR ? fuseSub(st, p, fc, face(fc.no, fc.side), bf["fuse" + side]) : null;  // 左右で合体条件が違うブレイヴ
function pickSide(st, p, fc, b, bf) {
  const other = hostsOfBrave(st, b.uid).find(x => x[0] !== fc); if (other) return {lr: other[1].lr === "L" ? "R" : "L"};
  const mate = bravesOf(fc).find(x => x.uid !== b.uid && x.lr); if (mate) return {lr: mate.lr === "L" ? "R" : "L"};  // 1体に2つ（左右に1つずつ）
  const ok = ["R", "L"].filter(s => !sideCond(st, p, fc, bf, s));
  if (b.lr && ok.includes(b.lr)) return {lr: b.lr};
  return {lr: ok[0] || "R", ask: ok.length === 2 && bf.abilities.some(a => a.side)};
}
// 部品 brave2（常時 tgt self）：ブレイヴ2つまでと合体できる（3期 光龍騎神サジット・アポロドラゴン）。2つ目は fc.brv2。1つ目が離れたら2つ目を fc.brv に上げる
const bravesOf = fc => !fc || !fc.brv ? [] : (fc.brv2 ? [fc.brv, fc.brv2] : [fc.brv]).concat(fc.brvMore || []);  // brvMore：3つ目以降（6期 BS30-X06 部品 braveEach）
const braveRefill = fc => { if (fc && fc.brv && !fc.brv2 && fc.brvMore && fc.brvMore.length) fc.brv2 = fc.brvMore.shift(); };
const bravePromote = fc => { if (fc && !fc.brv && fc.brv2) { fc.brv = fc.brv2; delete fc.brv2; } braveRefill(fc); };
function braveEach(st, p, fc) { try { return staticActive(st, p, fc).some(([x]) => x.op === "flag" && x.k === "braveEach" && x.tgt === "self"); } catch (e) { return false; } }
function brave2Ok(st, p, fc, bf) { try { if (groupFlags(st, p, fc, "brave2").some(x => (!x.bf || !bf || cardOk(st, p, null, bf, Object.assign({brave: true}, x.bf))) && (!x.bothK2 || !x.bf || [fc.brv, fc.brv2].filter(Boolean).every(b => cardOk(st, p, null, braveFace(b), Object.assign({brave: true}, x.bf)))))) return true;  /* 9期 K2 brave2 の bothK2：合体している1つ目のブレイヴも bf に合うときだけ（公式Q&A BS43-RV025） */ return staticActive(st, p, fc).some(([x]) => x.op === "flag" && x.k === "brave2" && x.tgt === "self" && (!x.bf || !bf || cardOk(st, p, null, bf, Object.assign({brave: true}, x.bf))) && (!x.noSym || !bf || !(bf.symbols || []).some(y => y && y !== "無"))); } catch (e) { return false; } }  // noSym：さらに合体できるのはシンボルを持たないブレイヴだけ（4期 BS17-X04）  // brave: true：絞りがブレイヴを除かないように（BS38-RV X01 が2つ目の異魔神を合体できなかった）
const FUSED_CACHE = {};
function fusedAbs(b) {  // 合体先に足す《合体時》の効果（与えた効果として inline で積む）
  const lr = b.lr || "R", key = b.no + "|" + (b.side || "A") + "|" + lr;
  return FUSED_CACHE[key] || (FUSED_CACHE[key] = braveFace(b).abilities.filter(a => a.fused && (!a.side || a.side === lr)).map(a => Object.assign({}, a, {granted: true, fromBrave: b.no, id: "b" + a.id})));
}
// 場のカードがいま持つ効果：ブレイヴはスピリット状態なら《合体時》以外、合体スピリットには《合体時》を足す
const isGod = fa => !!fa && fa.kind === "nexus" && (fa.families || []).includes("創界神");  // 創界神ネクサス（契約創界神も）
// 創界神ネクサスは、自身の効果と「創界神ネクサスを対象にした効果」以外を受けない：フィールドの創界神ネクサスを対象に取る・指定する効果、「〜すべてに」効く効果は受けない（selCands・groupFlags）。
// ただし（QA）：手札/トラッシュのネクサス「カード」を対象にする効果（回収など）は可能／ネクサスの数を数える・参照する効果（cardOk で数える）は創界神も数える（Q7647）
const godSafe = (fa, f) => !isGod(fa) || !!(f && (f.god || f.godOk || (f.fam && f.fam.includes("創界神"))));
const loseFx = c => fxOf(c, "asSpirit").some(x => !x.keep);  // 【転神】（keep）はスピリットとしても扱うだけで、効果は失わない
const ocActive = (st, p, c) => { const f = face(c.no, c.side || "A"); return !!(st && p && f.oc && ((st.players[p] || {}).count || 0) >= f.oc[0]); };  // 《OC》：カウントがOC条件以上のあいだ、Lvに関係なく BP+・【OC中】を発揮（7期〜。f.oc＝[カウント, BP+]）
const soulFc = (st, x) => (st.players[x].souls || []).map(m => ({uid: m.uid, no: m.no, side: m.side || "A", state: "up", cores: 0, bp_mod: 0, owner: x, inSoul: true}));  // 魂状態のカードを、【魂状態】の効果を見るための仮のカードとして返す
const mirageFc = (st, x) => { const m = st.players[x].mirage; return m ? [{uid: m.uid, no: m.no, side: m.side || "A", state: "up", cores: 0, bp_mod: 0, owner: x, inMirage: true}] : []; };  // セットされているミラージュを、【セット中】の効果を見るための仮のフィールドのカードとして返す
let unfusedDepth = 0;
function unfusedUltOf(st, p, c) {  // 決まり unfusedUlt を集める（fieldAbs から groupFlags を呼ぶので、再帰を止める）。場にその決まりを持つカードが無ければ何もしない
  if (unfusedDepth || !st.players[p].field.some(h => (face(h.no, h.side || "A").abilities || []).some(a => (a.steps || []).some(t => t.k === "unfusedUlt")) || bravesOf(h).some(b => (braveFace(b).abilities || []).some(a => (a.steps || []).some(t => t.k === "unfusedUlt"))))) return [];
  unfusedDepth++; try { return groupFlags(st, p, c, "unfusedUlt"); } catch (e) { return []; } finally { unfusedDepth--; }
}
function fieldAbs(c, st, p) {
  if (c.inSoul) return face(c.no, c.side || "A").abilities.filter(x => x.soulSt);  // 魂状態：【魂状態】の効果だけ（Lvに関係なく発揮）
  if (c.inMirage) return face(c.no, c.side || "A").abilities.filter(x => x.setOn);  // ミラージュのセット中は【セット中】の効果だけ
  const fa = face(c.no, c.side || "A");
  let a = (fa.brave || !c.brv) && !(st && p && fa.kind === "ultimate" && !c.brv && unfusedUltOf(st, p, c).length) ? fa.abilities.filter(x => !x.fused) : fa.abilities;  // unfusedUlt（6期 BS30-X08）：合体していないアルティメットも《合体時》を使える  // スピリット自身の《合体時》は合体している間だけ
  if (a.some(x => x.zone === "temoto")) a = a.filter(x => x.zone !== "temoto");  // 手元にあるあいだの効果は場では発揮しない（7期 BS42）
  if (c.brv) a = a.concat(fusedAbs(c.brv));
  if (c.brv2) a = a.concat(fusedAbs(c.brv2));
  for (const h of temotoIma(st, p, c)) a = a.concat(fusedAbs(h).map(x => Object.assign({}, x, {id: "t" + h.uid + x.id})));  // 8期W3 temotoBraveFx
  if (a.some(x => x.setOn)) a = a.filter(x => !x.setOn);  // 【セット中】はミラージュとしてセットされているときだけ
  if (a.some(x => x.ocOn) && !ocActive(st, p, c)) a = a.filter(x => !x.ocOn);
  if (st && p && a.some(x => x.seal) && !(st.players[p] && st.players[p].soul === "life")) a = a.filter(x => !x.seal);  // 《封印中》：自分のライフにソウルコアが置かれているあいだだけ
  if (a.some(x => x.kmoto)) a = a.filter(x => !x.kmoto);  // 【契約煌臨元】は自分では発揮しない
  if (a.some(x => x.soulSt)) a = a.filter(x => !x.soulSt);  // 【魂状態】は魂状態のときだけ（フィールドでは効かない）
  if (c.kkind && (c.kou || []).length) for (const k of c.kou) for (const x of face(k.no, k.side || "A").abilities) if (x.kmoto && !x.soulSt) a = a.concat(Object.assign({}, x, {granted: true, fromBrave: k.no, id: "k" + k.uid + "#" + x.id}));  // 【契約煌臨元】：《契約煌臨》の煌臨元カードの効果は、煌臨したカードが発揮する
  if (!(c.kou || []).length && !c.kouWas && a.some(x => x.kou)) a = a.filter(x => !x.kou);  // 【煌臨中】：下に煌臨元があるあいだだけ（7期〜）。kouWas：煌臨元ごとフィールドを離れたカード（その『破壊時』は発揮する。7期 BS40-054）
  return a;
}
const noEffText = fa => !(fa.effect || "").trim() || (fa.effect || "").trim() === "-";
// ブレイヴ bf をスピリット fc に合体できるか（できないなら理由）
// 部品 summonTapped（rule）：f に合うスピリット/ブレイヴを召喚するとき、疲労状態で召喚する（3期 八分儀の祠・白羊樹神セフィロ・アリエス）
// ===== 8期【フレンド】（2026-12-23 W1）。場のカードの常時効果（flag k friend*）。tgt self は【フレンド】を発揮しているカード自身だけ =====
function friendFlags(st, p, k, src) {
  const out = [];
  for (const c of st.players[p].field) for (const [t] of staticActive(st, p, c)) if (t.op === "flag" && t.k === k && (t.tgt !== "self" || c.uid === src)) out.push({t, c});
  return out;
}
// 9期 W4 で広げた：状態 friendSetW4（self・v＝コストの一覧）「このスピリットの【フレンド】を【フレンド：4/5/6/7/8/9】に変更する」（BSC31-019）。pick のコストの条件を costIn v に差しかえる
function friendSetF(st, p, src, f) { const fl = friendFlags(st, p, "friendSetW4", src)[0]; if (!fl || !f || !(f.costIn || f.costMax != null || f.costMin != null)) return f; return Object.assign({}, f, {costIn: fl.t.v.slice(), costMax: undefined, costMin: undefined}); }
const friendCostOk = (f, v) => (f.costIn ? f.costIn.includes(v) : true) && (f.costMax == null || v <= f.costMax) && (f.costMin == null || v >= f.costMin);
function friendOpen(st, p, A) {
  const ctx = A.ctx, pl = st.players[p], sf = face(A.no, A.side || "A"), teams = teamsOf(sf);
  delete ctx.friendOpt; delete ctx.friendPm; delete ctx.friendCost; ctx.friendOpened = true;  // friendOpened：pick で friendSetW4 を見る（9期 W4）
  for (const u of (ctx.open || []).slice()) {
    const c = pl.deck.find(x => x.uid === u); if (!c) continue;
    const fa = face(c.no, c.side || "A");
    for (const {t} of friendFlags(st, p, "friendCostAs", A.src)) if (!t.f || cardOk(st, p, null, fa, t.f, true)) ctx.friendCost = t.v;
    const own = (fa.abilities || []).flatMap(a => a.zone === "friend" ? (a.steps || []) : []);
    for (const o of own) {
      if (o.team && !teamsOf(fa).some(t => teams.includes(t))) continue;
      if (o.act === "life") {  // BSC28-044：相手のライフのコア1個をリザーブへ。指定のスピリットがいれば召喚
        execStep(st, p, {op: "life", n: 1, to: "reserve"}, A);
        if (o.need && pl.field.some(x => { const g = face(x.no, x.side); return isSpK(g.kind) && g.name.includes(o.need.name) && (g.families || []).includes(o.need.fam); })) { ctx.friendOpt = {uid: u, act: "summon"}; execStep(st, p, {op: "friendTake"}, A); }
      } else if (o.act === "burst") {  // 「次のＳバーストをただちに発動する」
        const bab = (fa.abilities || []).find(a => a.burst && a.steps);
        if (bab) {
          ctx.open = ctx.open.filter(x => x !== u);
          const steps = bab.steps.filter(t => !(t.op === "may" && t.burst) && t.op !== "burstOpen");
          st.windows.splice(1, 0, {player: p, reason: `${fa.name}：Ｓバースト（【フレンド】でオープン）`, auto: {src: u, no: c.no, side: c.side || "A", inline: {steps, text: bab.text}, pc: 0, ctx: {sel: [], did: true, open: []}}});
          log(st, p, `オープンされた ${fa.name} のＳバーストを発動する`);
        }
      } else if (o.act === "costAlsoW4") continue;  // 下で見る
      else ctx.friendOpt = {uid: u, act: o.act, tapped: o.tapped};
    }
    const ab = A.ab != null ? abilityOf(A.no, A.side, A.ab) : null, pk0 = ab && (ab.steps || []).find(t => t.op === "pick"), pk = pk0 && Object.assign({}, pk0, {f: friendSetF(st, p, A.src, pk0.f)});
    if (pk && pk.f && ctx.friendCost == null && !friendCostOk(pk.f, fa.cost)) for (const o of own) if (o.act === "costAlsoW4" && friendCostOk(pk.f, o.v)) { ctx.friendCost = o.v; log(st, p, `${fa.name} をコスト${o.v}として扱う`); }  // 9期 W4 で広げた：カード側 friendOpen の act costAlsoW4（v）「自分の【フレンド】でオープンされたこのカードは、コストvとしても扱う」（BSC31-005。元のコストで合わないときだけ v にする）
    if (pk && pk.f && (pk.f.costIn || pk.f.costMax != null || pk.f.costMin != null) && cardOk(st, p, null, fa, Object.assign({}, pk.f, {costIn: undefined, costMax: undefined, costMin: undefined}), true) && typeOk(fa.kind, pk.type, pk.f)) {
      const base = ctx.friendCost != null ? ctx.friendCost : fa.cost;
      if (!friendCostOk(pk.f, base)) for (const {c: nx} of friendFlags(st, p, "friendCostPm", A.src)) {
        const v = [base + 1, base - 1].find(x => friendCostOk(pk.f, x)); if (v != null && pl.soul === nx.uid) ctx.friendPm = {uid: u, v, nx: nx.uid};
      }
    }
  }
}
function summonTapCheck(st, p, fc, byFx) { try { if ((face(fc.no, fc.side).abilities || []).some(ab => (ab.steps || []).some(t => t.op === "flag" && t.k === "summonTappedSelf")) || ruleFlags(st, p, "summonTapped").some(r => (!r.fxOnly || byFx) && cardOk(st, p, null, face(fc.no, fc.side), r.f || {}, true))) { fc.state = "tapped"; log(st, p, `${cnameFc(fc)} は効果で疲労状態で召喚された`); } } catch (e) {} }
const uncounted = (bf, hfa) => (bf.abilities || []).some(a => (a.steps || []).some(t => t.op === "flag" && t.k === "noBraveCount" && hfa && (t.vHasW1 ? (hfa.name || "").includes(t.vHasW1) : t.v === hfa.name)));  // vHasW1（9期 W1 SD39-011）：カード名に vHasW1 を含むスピリット  // 部品 noBraveCount（W6 BSC21-009）：[v] の合体可能なブレイヴ数に数えない
function fuseBlock(st, p, fc, bf, side = null) {  // side：左右合体ブレイヴの側（省くと、どちらかの条件を満たせばよい）
  const fa = face(fc.no, fc.side);
  if (fa && fa.kind === "nexus" && bf.name === "魔界大鎌ベルゼビートサイズ") return !(fa.families || []).includes("創界神") || !(fa.attributes || "").includes("紫") ? "合体条件：コスト4以上のスピリットか紫の創界神ネクサス" : fc.brv ? "合体しているネクサスにさらにブレイヴは合体できない" : null;  // 先行実装 LM19-02
  if (fa && fa.kind === "nexus" && bf.name === "エイジスの盾") return !(fa.families || []).includes("創界神") ? "合体条件：コスト5以上のスピリットか創界神ネクサス" : fc.brv ? "合体しているネクサスにさらにブレイヴは合体できない" : null;  // 神話ブレイヴ（創界神ネクサスとの合体）
  { const ov = (bf.abilities || []).flatMap(a => a.steps || []).find(t => t.op === "flag" && t.k === "fuseOverride");  // 部品 fuseOverride（ブレイヴの常時）：names のブレイヴと合体しているスピリットには、合体条件・ブレイヴ数を無視して1枚だけ追加で合体できる（5期 BS23-056）
    if (ov && fa && fa.kind === "spirit" && !fa.brave && fc.brv && !fc.brv2 && (ov.names || []).includes(braveFace(fc.brv).name)) return null; }
  const noIgn = (bf.abilities || []).some(ab => ab.kind === "static" && (ab.steps || []).some(t => t.op === "flag" && t.k === "noFuseIgnore"));  // 部品 noFuseIgnore（BS27-X07）：このブレイヴの合体条件は無視できない
  const anyCond = !noIgn && !!fa && fa.kind === "spirit" && (hasState(st, p, fc, "fuseAnyCond") || staticActive(st, p, fc).some(([s]) => s.op === "flag" && s.k === "fuseAnyCondF" && s.tgt === "self" && cardOk(st, p, null, bf, s.f || {})));  // 部品 fuseAnyCondF：f に合うブレイヴの合体条件を無視して合体できる（6期 剣刃）
  const kinds = anyCond ? ["spirit"] : (bf.fuse || {}).kinds || ["spirit"];
  if (!fa || (fa.brave && !hasState(st, p, fc, "braveHost")) || !kinds.includes(fa.kind)) return kinds.includes("ultimate") ? (kinds.includes("spirit") ? "合体できるのはスピリットかアルティメットだけ" : "合体できるのはアルティメットだけ") : "合体できるのはスピリットだけ";  // braveHost：スピリット状態のこのブレイヴにブレイヴを合体させられる（3期 イリテバン）
  const bnW8 = fc.brv ? braveNW8(st, p, fc) : null;  // 部品 braveNW8（9期 W8 CB04-X06）
  if (bnW8) { const why = braveNWhyW8(st, p, fc, bf, bnW8); if (why) return why; }
  else if (fc.brv && braveEach(st, p, fc)) { const cols = c => [...(c.attributes || "")].filter(ch => COLORS.includes(ch)); if (bravesOf(fc).some(b => cols(braveFace(b)).some(ch => cols(bf).includes(ch)))) return "同じ色のブレイヴは1つまで"; }  // 部品 braveEach：色ごとに1つずつ
  else if (fc.brv && !uncounted(bf, fa) && bravesOf(fc).filter(b => !uncounted(braveFace(b), fa)).length >= (brave2Ok(st, p, fc, bf) ? 2 : 1)) return fc.brv2 ? "ブレイヴは2つまで" : "合体スピリットにさらにブレイヴは合体できない";
  if (fc.no === BUNSHIN_NO) return "分身スピリットは合体できない";
  if (hasState(st, p, fc, "noFuse")) return "このスピリットは効果で合体できない";
  if (st && st.players && ruleFlags(st, p, "noFuseBraveW2").some(r => cardOk(st, p, null, bf, r.f || {}, true))) return "効果で、そのブレイヴは合体できない";  // 部品 noFuseBraveW2（rule。BS42-004）
  const cs = ruleFlags(st, p, "fuseCondSet")[0], c = cs ? {costMin: cs.v} : bf.fuse || {};  // 決まり fuseCondSet（5期 BS21-X06）：相手のブレイヴの合体条件をコストN以上にする
  if (anyCond) return null;
  if (bf.fuseR && !cs) { const errs = (side ? [side] : ["R", "L"]).map(x => sideCond(st, p, fc, bf, x)); return errs.includes(null) ? null : errs[0]; }
  if (c.any) return c.any.some(x => (x.kinds || ["spirit"]).includes(fa.kind) && !fuseSub(st, p, fc, fa, x)) ? null : "合体条件を満たしていない";  // 合体条件が2行（どちらか一方）  // 部品 fuseAnyCond：合体条件を無視して合体できる（3期 麒麟星獣リーン）  // 部品 fuseAnyCond：合体条件を無視して合体できる（3期 麒麟星獣リーン）
  return fuseSub(st, p, fc, fa, c);
}
function fuseSub(st, p, fc, fa, c) {
  if (c.costMin != null && fa.cost < c.costMin) return `合体条件：コスト${c.costMin}以上`;
  if (c.costMax != null && fa.cost > c.costMax) return `合体条件：コスト${c.costMax}以下`;
  if (c.costIn && !c.costIn.includes(fa.cost)) return `合体条件：コスト${c.costIn.join("/")}`;
  if (c.fams && c.fams.length && !c.fams.some(x => famsOf(st, p, fc, fa).includes(x))) return `合体条件：系統「${c.fams.join("／")}」`;
  if (c.noText && !(noEffText(fa) || hasState(st, p, fc, "asNoText"))) return "合体条件：効果の記述を持たない";
  return null;
}
// 10期 W3 部品 summonExileW10（手札の常時 flag・n）：召喚するとき、自分のトラッシュのスピリットカード n 枚を除外しなければ召喚できない（CB06-041）。コストの低いものから除外する（推定）。pay：false なら確認だけ
function summonExileW10(st, p, no, side, pay) {
  const t = (face(no, side || "A").abilities || []).filter(a => a.zone === "hand").flatMap(a => a.steps || []).find(x => x.k === "summonExileW10"); if (!t) return true;
  const pl = st.players[p], sp = pl.trash.filter(c => isSpK(face(c.no, c.side || "A").kind)).sort((a, b) => (face(a.no, a.side || "A").cost || 0) - (face(b.no, b.side || "A").cost || 0));
  const two = face(no, side || "A").name === "ゲムデウスバグスター" && pl.trash.some(c => (face(c.no, c.side || "A").abilities || []).some(a => (a.steps || []).some(x => x.k === "exileTwoW10")));  // 10期 R CB08-021：バグスター/パラド/ポッピーを2枚分に数える
  const w = c => two && /バグスター|パラド|ポッピー/.test(face(c.no, c.side || "A").name) ? 2 : 1;
  if (two) sp.sort((a, b) => w(b) - w(a));
  if (sp.reduce((n, c) => n + w(c), 0) < t.n) return false;
  if (pay) { let n = 0, k = 0; for (const c of sp) { if (n >= t.n) break; n += w(c); k++; moveCard(st, c.uid, "removed"); } log(st, p, `召喚条件：トラッシュのスピリットカード${k}枚${k < n ? `（${n}枚分）` : ""}を除外した`); }
  return true;
}
// 部品 braveNoKill（常時 tgt self・5期 BS23-031）：f に合う（合体している）自分のブレイヴは、相手の効果では破壊されない。fc＝合体スピリット・by＝効果を使う側
function braveProtected(st, owner, fc, by) {
  if (by === owner || !fc.brv) return false;
  for (const h of st.players[owner].field) for (const [s] of staticActive(st, owner, h)) if (s.op === "flag" && s.k === "braveNoKill" && cardOk(st, owner, null, braveFace(fc.brv), Object.assign({brave: true}, s.f || {}), true)) return true;
  return false;
}
function famsOf(st, p, fc, fa) { const b = fc && fc.bAs ? fc.bAs.fams || [] : []; try { return (fa.families || []).concat(famAsOf(st, p, fc), b, fa.brave && godBrave(st, p, fc) ? ["神皇"] : []); } catch (e) { return (fa.families || []).concat(b); } }
// 合体：ブレイヴのコア（ソウルコアも）は合体先へ。どちらかが疲労状態なら合体スピリットは疲労状態（公式ルール）
function fuseInto(st, p, fc, b, from = null) {
  const nb = {uid: b.uid, no: b.no, side: b.side || "A", owner: b.owner || p};
  let ask = false; if (braveFace(b).twin) { const s = pickSide(st, p, fc, b, braveFace(b)); nb.lr = s.lr; ask = s.ask; }
  if (fc.brv && fc.brv2) (fc.brvMore = fc.brvMore || []).push(nb); else if (fc.brv) fc.brv2 = nb; else fc.brv = nb;
  if (from) { fc.cores += from.cores; if (st.players[p].soul === from.uid) st.players[p].soul = fc.uid; if (from.state !== "up") fc.state = "tapped"; }
  fc.fusedTurn = st.turn;
  log(st, p, `${cnameFc(fc)} に ${braveFace(b).name} を合体${nb.lr ? `（${nb.lr === "R" ? "右" : "左"}合体）` : ""}`);
  if (ask) (st.pend = st.pend || []).unshift({player: p, ordered: true, reason: `${braveFace(b).name}：左右どちらに合体する？`, auto: {src: b.uid, no: b.no, side: b.side || "A", inline: {steps: [{op: "braveSide", b: b.uid}], text: "左右どちら側に合体するかを選ぶ"}, pc: 0, ctx: {sel: [], did: true, open: []}}});
  fx(st, "brave", p, [fc], {brave: nb.no});
  if (typeof fireEvent === "function") fireEvent(st, "fused", {owner: p, card: fc, by: p});  // 出来事 fused：合体した（3期 冥府の墓守ゲイズ「相手のスピリットが合体したとき」）
}
// 分離：ブレイヴをスピリット状態でフィールドへ（コアは cores の場所から。Lv1 に足りなければトラッシュ・破壊時/消滅時は発揮しない）
function splitBrave(st, p, fc, cores = null, quiet = false, buid = null) {  // 2つ合体しているときは buid のブレイヴ（既定は2つ目）
  const mi = buid == null ? -1 : (fc.brvMore || []).findIndex(x => x.uid === buid);
  const two = mi < 0 && !!fc.brv2 && (buid == null || fc.brv2.uid === buid), b = mi >= 0 ? fc.brvMore[mi] : two ? fc.brv2 : fc.brv; if (!b) return null;
  if (mi >= 0) fc.brvMore.splice(mi, 1); else if (two) { delete fc.brv2; braveRefill(fc); } else { delete fc.brv; bravePromote(fc); }
  if (hostsOfBrave(st, b.uid).length) { if (!quiet) log(st, p, `${cnameFc(fc)} から ${braveFace(b).name} を分離（もう片方との合体は続く）`); return null; }  // 左右合体：もう片方に残る
  const pl = st.players[p], nc = newFieldCard(b, p); nc.owner = b.owner || p; nc.state = fc.state; nc.summonTurn = fc.summonTurn;
  pl.field.push(nc);
  if (cores) placeCores(st, p, nc, cores, null);
  else if (lv1Cost(nc) > 0 && pl.cores.reserve >= lv1Cost(nc)) { pl.cores.reserve -= lv1Cost(nc); nc.cores += lv1Cost(nc); }  // 自動の分離：リザーブから Lv1 分（推定）
  if (totalCores(st, p, nc) < lv1Cost(nc)) { pl.field.splice(pl.field.indexOf(nc), 1); pl.cores.reserve += nc.cores; st.players[nc.owner || p].trash.push({uid: b.uid, no: b.no, side: b.side || "A"});
    if (!quiet) log(st, p, `${braveFace(b).name} は Lv1 のコアが無いのでトラッシュへ（分離）`); return null; }
  if (!quiet) log(st, p, `${cnameFc(fc)} から ${braveFace(b).name} を分離（スピリット状態で残る）`);
  return nc;
}
// 効果で合体させる：sc がスピリット状態のブレイヴならそのカードを、合体スピリットならそのブレイヴを、tuid のスピリットへ（コアは合体と同じ）
function fuseMove(st, p, sc, tuid) {
  const pl = st.players[p], host = pl.field.find(x => x.uid === tuid); if (!host) return;
  if (sc.brv && twinRoom(st, host, sc.brv) && !fuseBlock(st, p, host, braveFace(sc.brv), sc.brv.lr === "L" ? "R" : "L")) { fuseInto(st, p, host, sc.brv); return; }  // 左右合体：もう片方にも合体
  if (sc.brv) { const b = sc.brv; delete sc.brv; bravePromote(sc); fuseInto(st, p, host, b); }
  else { pl.field.splice(pl.field.indexOf(sc), 1); fuseInto(st, p, host, {uid: sc.uid, no: sc.no, side: sc.side, owner: sc.owner || p}, sc); }
}
// 合体スピリットがフィールドを離れるとき（公式ルールマニュアル page09「合体スピリットがフィールドを離れるとき」）
// ・合体先は通常どおり離れる（破壊ならトラッシュ、コアはリザーブへ）。ブレイヴはいったん待たせ（st.braveWait）、
//   離れるときの処理のあと、持ち主が「残す／残さない」を選ぶ（契約の魂状態と同じタイミング・page を参照）
// ・残すなら、召喚と同じくリザーブやフィールドのカードの上からコアを Lv1 分移す（合体先から戻ったコアも使える）。Lv1 コストが0ならコア無しで残る
// ・残さないなら、合体先と同じ場所へ。アタック／ブロック中に残したら、ブレイヴがアタック／ブロックを続ける（Q&A）
function braveLeaves(st, p, fc, zone, toPlayer) {  // ブレイヴが2つなら1つずつ聞く
  const bs = bravesOf(fc); delete fc.brv; delete fc.brv2; delete fc.brvMore;
  for (const b of bs) {
    if (hostsOfBrave(st, b.uid).some(([h]) => h.uid !== fc.uid)) { log(st, p, `${braveFace(b).name} はもう片方の合体先に残る`); continue; }  // 左右合体
    braveLeaves1(st, p, fc, zone, toPlayer, b);
  }
}
function braveLeaves1(st, p, fc, zone, toPlayer, b) {
  const bt = st.battle, noF = braveFace(b).braveNoFight, role = bt && !bt.ended && !noF ? (bt.attacker === fc.uid ? "attacker" : bt.blocker === fc.uid ? "blocker" : null) : null;  // 異魔神はアタック/ブロックを引き継がず、疲労もしない
  const W = {p, b: Object.assign({}, b), zone, toPlayer, state: noF ? "up" : fc.state, role, host: fc.uid, cores: 0, soul: false, byW8: st.leaveBy != null ? st.leaveBy : st.effBy};
  if (fc.braveGoes || ruleFlags(st, p, "noBraveSpirit").length) return braveGone(st, W);  // noBraveSpirit：ブレイヴをスピリット状態にできない（3期 星界獣王ヘラクレス）
  (st.braveWait = st.braveWait || {})[b.uid] = W;
  (st.pend = st.pend || []).unshift({player: p, ordered: true, reason: `${braveFace(b).name}：合体先がフィールドを離れた。ブレイヴを残す？`,
    auto: {src: b.uid, no: b.no, side: b.side || "A", inline: {steps: [{op: "braveStay", b: b.uid}], text: "合体していたブレイヴをフィールドに残す？"}, pc: 0, ctx: {sel: [], did: true, open: []}}});
}
// 残さない（または残せない）ブレイヴ：合体先と同じ場所へ。移しかけたコアはリザーブへ
function braveGone(st, W) {
  const pl = st.players[W.p]; if (st.braveWait) delete st.braveWait[W.b.uid];
  pl.cores.reserve += W.cores; if (W.soul) pl.soul = "reserve";
  if (braveTemotoW8(st, W.b.owner || W.p, W.b, W.byW8)) return null;  // 9期 W8 CB04-070：合体先が相手によって離れたブレイヴ（Q&A CB04-070）
  const card = {uid: W.b.uid, no: W.b.no, side: W.b.side || "A"}, dest = st.players[W.toPlayer || W.b.owner || W.p], zone = W.zone;
  if (zone === "deck_top") dest.deck.unshift(card); else if (zone === "deck_bottom") dest.deck.push(card); else dest[zone].push(card);
  log(st, W.p, `${braveFace(W.b).name} も合体先と同じ場所（${ZONE_JA[zone] || zone}）へ`);
  return null;
}
// 残すブレイヴ：スピリット状態でフィールドへ（状態は合体スピリットのまま）
function braveStays(st, W) {
  const pl = st.players[W.p]; delete st.braveWait[W.b.uid];
  const nc = newFieldCard(W.b, W.p); nc.owner = W.b.owner || W.p; nc.state = W.state; nc.cores = W.cores; pl.field.push(nc);
  if (W.soul) pl.soul = nc.uid;
  log(st, W.p, `${braveFace(W.b).name} はコア${W.cores + (W.soul ? 1 : 0)}個を置いてスピリット状態で残った`);
  const sd = (st.drawOnStay || {})[W.b.uid]; if (sd && sd.turn === st.turn) { delete st.drawOnStay[W.b.uid]; draw(st, sd.p, sd.n); }
  const bt = st.battle;
  if (W.role && bt && !bt.ended && bt[W.role] === W.host) { bt[W.role] = nc.uid; bt.gone = (bt.gone || []).filter(u => u !== W.host); log(st, W.p, `${braveFace(W.b).name} が${W.role === "attacker" ? "アタック" : "ブロック"}を続ける`); }
  ruleProcess(st);  // コアを移したカードの消滅
  return nc;
}
// 部品 braveStay（エンジンが積む）の候補：コアを移せる場所（リザーブ・自分のフィールドのカード）
function braveCoreFrom(st, p) {
  const pl = st.players[p], out = [];
  if (pl.cores.reserve > 0 || pl.soul === "reserve") out.push("リザーブ");
  for (const fc of pl.field) if (fc.cores > 0 || pl.soul === fc.uid) out.push(fc.uid);
  return out;
}
function braveAvail(st, p, from) {  // その場所から移せるコアの数（ソウルコア込み）
  const pl = st.players[p], fc = from === "リザーブ" ? null : pl.field.find(x => x.uid === from);
  return fc ? fc.cores + (pl.soul === fc.uid ? 1 : 0) : pl.cores.reserve + (pl.soul === "reserve" ? 1 : 0);
}
function braveTakeCore(st, p, W, from) {  // ふつうのコアを先に。無ければソウルコア
  const pl = st.players[p], fc = from === "リザーブ" ? null : pl.field.find(x => x.uid === from);
  if (fc ? fc.cores > 0 : pl.cores.reserve > 0) { if (fc) fc.cores--; else pl.cores.reserve--; W.cores++; }
  else if (!W.soul && pl.soul === (fc ? fc.uid : "reserve")) { pl.soul = null; W.soul = true; }
  else err("そこには移せるコアが無い");
  log(st, p, `${fc ? cnameFc(fc) : "リザーブ"} のコア1個を ${braveFace(W.b).name} に置く`);
}
// 合体条件を満たさなくなった合体スピリットは自動で分離（ruleProcess から）
// ---- 9期 担当 W5（SD40〜SD44）の部品の小道具（PARTS.md「9期 担当 W5 の部品」）
function summonLifeTaxW5(st, p, fa) {  // 決まり summonLifeW5（SD40-001）：f に合うスピリット/ブレイヴカードを召喚するとき、1枚につきライフのコア v 個をボイドに置かなければ召喚できない（お互い）
  let n = 0; for (const r of ruleFlags(st, p, "summonLifeW5")) if (isSpK(fa.kind) && fa.kind !== "ultimate" && cardOk(st, p, null, fa, r.f || {}, true)) n += r.v || 1; return n;
}
function braveChange0W5(b) { try { return (braveFace(b).abilities || []).some(ab => (ab.steps || []).some(t => t.op === "flag" && t.k === "changeCost0W5")); } catch (e) { return false; } }  // 状態 changeCost0W5（SD42-012）：【チェンジ】で入れ替えるとき、このブレイヴをコスト0にする
function braveBpW5(st, p, fc) { if (!fc || level(st, p, fc) <= 0 || noBraveBp(st, p)) return 0; return bravesOf(fc).reduce((t, b) => t + (braveFace(b).braveBp || 0), 0); }  // ブレイヴの「BP+」の合計（絞り bpNoBraveW5）
function noFuseSplitW5(st, p, fc) { return staticActive(st, p, fc).some(([x]) => x.op === "flag" && x.k === "noFuse" && x.splitW5 && x.tgt !== "all") || groupFlags(st, p, fc, x => x.k === "noFuse" && !!x.splitW5).length > 0; }  // noFuse の splitW5：合体していたら分離する
function useLifeTaxW5(st, p, kind) {  // 決まり useLifeTaxW5（SD44-RV003）：kinds（magic／accel）を使用するとき、ライフのコア1個を自分のリザーブに置かなければ使用できない（置いたコアで支払える。Q29460）
  const n = ruleFlags(st, p, "useLifeTaxW5").filter(r => (r.kinds || []).includes(kind)).length; if (!n) return;
  const pl = st.players[p]; if (pl.cores.life < n) err(`相手の効果で、ライフのコア${n}個をリザーブに置かなければ${kind === "magic" ? "マジックカード" : "【アクセル】"}を使用できない`);
  pl.cores.life -= n; pl.cores.reserve += n; log(st, p, `相手の効果で、ライフのコア${n}個をリザーブに置いて${kind === "magic" ? "マジックカード" : "【アクセル】"}を使用する`);
  fireEvent(st, "life_lost", {owner: p, by: p, n});
}
// 9期 K2 決まり useRsvTaxK2（turnRule。kinds・v・battle）：相手は、リザーブのコア v 個をトラッシュに置かなければ【アクセル】/マジックカードを使用できない（BS42-077『アタック時』：このバトルの間。推定）。置いてから使う（コストが払えなければ元に戻す：公式Q&A BS42-077）
function useRsvTaxK2(st, p, kind) {
  const n = ruleFlags(st, p, "useRsvTaxK2").filter(r => (r.kinds || []).includes(kind)).reduce((t, r) => t + (r.v || 1), 0); if (!n) return;
  const pl = st.players[p]; if (pl.cores.reserve < n) err(`相手の効果で、リザーブのコア${n}個をトラッシュに置かなければ${kind === "magic" ? "マジックカード" : "【アクセル】"}を使用できない`);
  pl.cores.reserve -= n; pl.cores.trash += n; if (pl.soul === "reserve" && pl.cores.reserve <= 0) pl.soul = "trash";
  log(st, p, `相手の効果で、リザーブのコア${n}個をトラッシュに置いて${kind === "magic" ? "マジックカード" : "【アクセル】"}を使用する`);
}
function autoSplit(st) {
  for (const pl of Object.values(st.players)) for (const fc of pl.field.slice()) for (const b of bravesOf(fc).slice()) {  // 左右合体：片方から外れて別の場所へ行ったブレイヴは、もう片方からも外す
    if (braveFace(b).twin && Object.values(st.players).some(q => ["hand", "trash", "deck", "removed", "field"].some(z => q[z].some(c => c.uid === b.uid)))) dropBraveRef(fc, b.uid);
  }
  for (const [p, pl] of Object.entries(st.players)) for (const fc of pl.field.slice()) {
    for (const b of bravesOf(fc).reverse()) {
      const why = fuseBlock(st, p, Object.assign({}, fc, {brv: b === fc.brv2 ? fc.brv : null, brv2: null}), braveFace(b), b.lr || null);
      if (why && !/効果で合体できない/.test(why)) { log(st, p, `${cnameFc(fc)}：${why} を満たさなくなり分離`); splitBrave(st, p, fc, null, false, b.uid); }
      else if (why && noFuseSplitW5(st, p, fc)) { if (ruleFlags(st, p, "noBraveSpirit").length) { if (b === fc.brv2) { delete fc.brv2; braveRefill(fc); } else if ((fc.brvMore || []).includes(b)) fc.brvMore.splice(fc.brvMore.indexOf(b), 1); else { delete fc.brv; bravePromote(fc); } st.players[b.owner || p].trash.push({uid: b.uid, no: b.no, side: b.side || "A"}); log(st, p, `${cnameFc(fc)}：効果で合体できず分離。ブレイヴをスピリット状態にできないので ${braveFace(b).name} はトラッシュへ（推定）`); } else { log(st, p, `${cnameFc(fc)}：効果で合体できないので分離`); splitBrave(st, p, fc, null, false, b.uid); } }  // 部品 noFuse の split（9期 W5 SD41-RV X01「合体していたら分離する」）
    }
  }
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
const FORMAT_NAME = {standard: "スタンダード", eternal: "エターナル1期", eternal2: "エターナル2期", eternal3: "エターナル3期", eternal4: "エターナル4期", eternal5: "エターナル5期", eternal6: "エターナル6期", eternal7: "エターナル7期（烈火伝）", eternal8: "エターナル8期（十二神皇編）", eternal9: "エターナル9期（煌臨編）", eternal10: "エターナル10期（神煌臨編）", eternal11: "エターナル11期（超煌臨編）", eternal12: "エターナル12期（転醒編）", eternal13: "エターナル13期（真・転醒編）"};  // eternal3：BS01〜BS13【星空の王者】・ブレイヴ（2026-12-11）／eternal4：〜BS18【覇王大決戦】・バースト（2026-12-12）
const isEternal = fmt => /^eternal/.test(fmt || "");
// 禁止・制限：期ごとの表（2026-12-13）。ERA_LIMITS[fmt] = {カード名: 上限枚数（0=禁止）}。
//  表のキーはカード名（公式は「カード名単位」で指定。同名別番号・リバイバルもまとめて効く）。
//  表が無い（undefined）期は今の禁止・制限（カードDBの le／ls）を使う。表がある期はその表だけを使い、載っていないカードは制限なし（3枚まで）。
//  1〜4期の表は build/make_era_limits.py が rules/source/limited-history（batspi.com の第1〜45回改定）から作る。
const ERA_LIMITS = {  // カード名 → 上限枚数（0=禁止）。build/make_era_limits.py が書き換える。手で直さない
  // ERA_LIMITS:BEGIN
  eternal: {"イビルオーラ": 1, "大天使ミカファール": 1},  // 第1回改定（適用 2009/05/01～2009/12/31）2名
  eternal2: {"イビルオーラ": 0, "大天使ミカファール": 0, "ストームドロー": 1, "マインドコントロール": 1, "ライフチェイン": 1, "栄光の表彰台": 1},  // 第3回改定（適用 2010/06/01～2010/09/30）6名
  eternal3: {"イビルオーラ": 0, "ストームドロー": 0, "ライフチェイン": 0, "大天使ミカファール": 0, "栄光の表彰台": 0, "魔法監視塔": 0, "インビジブルクローク": 1, "マインドコントロール": 1, "マジックブック": 1, "ルナティックシール": 1, "侵されざる聖域": 1, "大天使ヴァリエル": 1, "灼熱の谷": 1, "牙皇ケルベロード": 1},  // 第6回改定（適用 2011/09/01～2011/12/31）14名
  eternal4: {"イビルオーラ": 0, "ウィッグバインド": 0, "ストームドロー": 0, "トリックプランク": 0, "ハンドタイフーン": 0, "ライフチェイン": 0, "ルナティックシール": 0, "大天使ミカファール": 0, "巨人港": 0, "栄光の表彰台": 0, "魔法監視塔": 0, "インビジブルクローク": 1, "タマムッシュ": 1, "マインドコントロール": 1, "マジックブック": 1, "侵されざる聖域": 1, "大天使ヴァリエル": 1, "灼熱の谷": 1, "烈の覇王セイリュービ": 1, "牙皇ケルベロード": 1, "血塗られた魔具": 1, "龍の覇王ジーク・ヤマト・フリード": 1},  // 第10回改定（適用 2012/09/01～2013/03/22）22名
  eternal5: {"イビルオーラ": 0, "インビジブルクローク": 0, "ウィッグバインド": 0, "ストームドロー": 0, "トリックプランク": 0, "ハンドタイフーン": 0, "ライフチェイン": 0, "ルナティックシール": 0, "大天使ミカファール": 0, "巨人港": 0, "栄光の表彰台": 0, "烈の覇王セイリュービ": 0, "魔法監視塔": 0, "ストームアタック": 1, "タマムッシュ": 1, "バルカン・アームズ": 1, "マインドコントロール": 1, "マジックブック": 1, "侵されざる聖域": 1, "双光気弾": 1, "大天使ヴァリエル": 1, "導化姫トリックスター": 1, "森羅龍樹リーフ・シードラ": 1, "灼熱の谷": 1, "牙皇ケルベロード": 1, "血塗られた魔具": 1, "闇騎士アグラヴェイン": 1, "騎士王蛇ペンドラゴン": 1, "龍の覇王ジーク・ヤマト・フリード": 1},  // 第12回改定（適用 2013/09/01～2014/03/31）29名
  eternal6: {"イビルオーラ": 0, "インビジブルクローク": 0, "ウィッグバインド": 0, "ストームドロー": 0, "トリックプランク": 0, "ハンドタイフーン": 0, "ライフチェイン": 0, "ルナティックシール": 0, "大天使ミカファール": 0, "巨人港": 0, "栄光の表彰台": 0, "烈の覇王セイリュービ": 0, "魔法監視塔": 0, "ストームアタック": 1, "タマムッシュ": 1, "バルカン・アームズ": 1, "マインドコントロール": 1, "マジックブック": 1, "侵されざる聖域": 1, "双光気弾": 1, "大天使ヴァリエル": 1, "導化姫トリックスター": 1, "森羅龍樹リーフ・シードラ": 1, "灼熱の谷": 1, "牙皇ケルベロード": 1, "血塗られた魔具": 1, "闇騎士アグラヴェイン": 1, "騎士王蛇ペンドラゴン": 1, "龍の覇王ジーク・ヤマト・フリード": 1},  // 第12回改定（適用 2013/09/01～2014/03/31）29名
  eternal7: {"イビルオーラ": 0, "インビジブルクローク": 0, "インフェルノアイズ": 0, "ウィッグバインド": 0, "グレートリンク": 0, "ストームドロー": 0, "トリックプランク": 0, "ネイチャーフォース": 0, "ハンドタイフーン": 0, "ライフチェイン": 0, "ルナティックシール": 0, "大天使ミカファール": 0, "巨人港": 0, "栄光の表彰台": 0, "烈の覇王セイリュービ": 0, "魔法監視塔": 0, "ストームアタック": 1, "タマムッシュ": 1, "バルカン・アームズ": 1, "マインドコントロール": 1, "マジックブック": 1, "侵されざる聖域": 1, "双光気弾": 1, "大天使ヴァリエル": 1, "導化姫トリックスター": 1, "戦極マキシマムドラゴン": 1, "森羅龍樹リーフ・シードラ": 1, "灼熱の谷": 1, "牙皇ケルベロード": 1, "血塗られた魔具": 1, "闇騎士アグラヴェイン": 1, "騎士王蛇ペンドラゴン": 1, "龍の覇王ジーク・ヤマト・フリード": 1},  // 第13回改定（適用 2015/04/01～2015/10/16）33名
  eternal8: {"イビルオーラ": 0, "インビジブルクローク": 0, "インフェルノアイズ": 0, "ウィッグバインド": 0, "グレートリンク": 0, "ストームドロー": 0, "トリックプランク": 0, "ネイチャーフォース": 0, "ハンドタイフーン": 0, "ライフチェイン": 0, "ルナティックシール": 0, "大天使ミカファール": 0, "巨人港": 0, "栄光の表彰台": 0, "烈の覇王セイリュービ": 0, "魔法監視塔": 0, "ストームアタック": 1, "タマムッシュ": 1, "バルカン・アームズ": 1, "マインドコントロール": 1, "マジックブック": 1, "侵されざる聖域": 1, "双光気弾": 1, "大天使ヴァリエル": 1, "導化姫トリックスター": 1, "戦極マキシマムドラゴン": 1, "森羅龍樹リーフ・シードラ": 1, "灼熱の谷": 1, "牙皇ケルベロード": 1, "血塗られた魔具": 1, "闇騎士アグラヴェイン": 1, "騎士王蛇ペンドラゴン": 1, "龍の覇王ジーク・ヤマト・フリード": 1},  // 第13回改定（適用 2015/04/01～2015/10/16）33名
  eternal9: {"イビルオーラ": 0, "インビジブルクローク": 0, "インフェルノアイズ": 0, "ウィッグバインド": 0, "グレートリンク": 0, "ストームドロー": 0, "トリックプランク": 0, "ネイチャーフォース": 0, "ハンドタイフーン": 0, "ライフチェイン": 0, "ルナティックシール": 0, "大天使ミカファール": 0, "巨人港": 0, "栄光の表彰台": 0, "烈の覇王セイリュービ": 0, "魔法監視塔": 0, "ストームアタック": 1, "タマムッシュ": 1, "バルカン・アームズ": 1, "マインドコントロール": 1, "マジックブック": 1, "侵されざる聖域": 1, "双光気弾": 1, "大天使ヴァリエル": 1, "導化姫トリックスター": 1, "戦極マキシマムドラゴン": 1, "森羅龍樹リーフ・シードラ": 1, "灼熱の谷": 1, "牙皇ケルベロード": 1, "血塗られた魔具": 1, "闇騎士アグラヴェイン": 1, "騎士王蛇ペンドラゴン": 1, "龍の覇王ジーク・ヤマト・フリード": 1},  // 第13回改定（適用 2015/04/01～2015/10/16）33名
  eternal10: {"イビルオーラ": 0, "インビジブルクローク": 0, "インフェルノアイズ": 0, "ウィッグバインド": 0, "グレートリンク": 0, "ストームドロー": 0, "トリックプランク": 0, "ネイチャーフォース": 0, "ハンドタイフーン": 0, "ライフチェイン": 0, "ルナティックシール": 0, "大天使ミカファール": 0, "巨人港": 0, "栄光の表彰台": 0, "烈の覇王セイリュービ": 0, "魔法監視塔": 0, "ストームアタック": 1, "タマムッシュ": 1, "バルカン・アームズ": 1, "マインドコントロール": 1, "マジックブック": 1, "侵されざる聖域": 1, "双光気弾": 1, "大天使ヴァリエル": 1, "導化姫トリックスター": 1, "戦極マキシマムドラゴン": 1, "森羅龍樹リーフ・シードラ": 1, "灼熱の谷": 1, "牙皇ケルベロード": 1, "血塗られた魔具": 1, "闇騎士アグラヴェイン": 1, "騎士王蛇ペンドラゴン": 1, "龍の覇王ジーク・ヤマト・フリード": 1},  // 第13回改定（適用 2015/04/01～2015/10/16）33名
  eternal11: {"イビルオーラ": 0, "インビジブルクローク": 0, "インフェルノアイズ": 0, "ウィッグバインド": 0, "グレートリンク": 0, "ストームドロー": 0, "トリックプランク": 0, "ネイチャーフォース": 0, "ハンドタイフーン": 0, "ライフチェイン": 0, "ルナティックシール": 0, "大天使ミカファール": 0, "巨人港": 0, "栄光の表彰台": 0, "烈の覇王セイリュービ": 0, "魔法監視塔": 0, "ストームアタック": 1, "タマムッシュ": 1, "バルカン・アームズ": 1, "マインドコントロール": 1, "マジックブック": 1, "侵されざる聖域": 1, "双光気弾": 1, "大天使ヴァリエル": 1, "導化姫トリックスター": 1, "戦極マキシマムドラゴン": 1, "森羅龍樹リーフ・シードラ": 1, "灼熱の谷": 1, "牙皇ケルベロード": 1, "血塗られた魔具": 1, "闇騎士アグラヴェイン": 1, "騎士王蛇ペンドラゴン": 1, "龍の覇王ジーク・ヤマト・フリード": 1},  // 第13回改定（適用 2015/04/01～2015/10/16）33名
  eternal12: {"イビルオーラ": 0, "インビジブルクローク": 0, "インフェルノアイズ": 0, "ウィッグバインド": 0, "グレートリンク": 0, "ストームドロー": 0, "トリックプランク": 0, "ネイチャーフォース": 0, "ハンドタイフーン": 0, "ライフチェイン": 0, "ルナティックシール": 0, "大天使ミカファール": 0, "巨人港": 0, "栄光の表彰台": 0, "烈の覇王セイリュービ": 0, "魔法監視塔": 0, "ストームアタック": 1, "タマムッシュ": 1, "バルカン・アームズ": 1, "マインドコントロール": 1, "マジックブック": 1, "侵されざる聖域": 1, "双光気弾": 1, "大天使ヴァリエル": 1, "導化姫トリックスター": 1, "戦極マキシマムドラゴン": 1, "森羅龍樹リーフ・シードラ": 1, "灼熱の谷": 1, "牙皇ケルベロード": 1, "血塗られた魔具": 1, "闇騎士アグラヴェイン": 1, "騎士王蛇ペンドラゴン": 1, "龍の覇王ジーク・ヤマト・フリード": 1},  // 第13回改定（適用 2015/04/01～2015/10/16）33名
  eternal13: {"イビルオーラ": 0, "インビジブルクローク": 0, "インフェルノアイズ": 0, "ウィッグバインド": 0, "グレートリンク": 0, "ストームドロー": 0, "トリックプランク": 0, "ネイチャーフォース": 0, "ハンドタイフーン": 0, "ライフチェイン": 0, "ルナティックシール": 0, "大天使ミカファール": 0, "巨人港": 0, "栄光の表彰台": 0, "烈の覇王セイリュービ": 0, "魔法監視塔": 0, "ストームアタック": 1, "タマムッシュ": 1, "バルカン・アームズ": 1, "マインドコントロール": 1, "マジックブック": 1, "侵されざる聖域": 1, "双光気弾": 1, "大天使ヴァリエル": 1, "導化姫トリックスター": 1, "戦極マキシマムドラゴン": 1, "森羅龍樹リーフ・シードラ": 1, "灼熱の谷": 1, "牙皇ケルベロード": 1, "血塗られた魔具": 1, "闇騎士アグラヴェイン": 1, "騎士王蛇ペンドラゴン": 1, "龍の覇王ジーク・ヤマト・フリード": 1},  // 第13回改定（適用 2015/04/01～2015/10/16）33名
  // ERA_LIMITS:END
};

function limitOf(no, fmt) {  // 戻り値：上限枚数（null＝3枚まで以外の制限なし）
  const t = ERA_LIMITS[fmt];
  const c = getCard(no);
  if (t) return Object.prototype.hasOwnProperty.call(t, c.name) ? t[c.name] : null;
  return isEternal(fmt) ? c.le : c.ls;
}
const hasEraLimits = fmt => !!ERA_LIMITS[fmt];
function checkDeck(cards, fmt, free) {  // 6-1。free：ブースタードラフト・構築戦（開封したカードから組む）は同名3枚・禁止制限を見ない（2026-12-14）
  const errs = [];
  if (cards.length < 40) errs.push(`デッキは40枚以上（今 ${cards.length} 枚）[6-1-1]`);
  const byName = {}, byNo = {};
  for (const no of cards) { const c = getCard(no); byName[c.name] = (byName[c.name] || 0) + 1; byNo[no] = (byNo[no] || 0) + 1; }
  const anyN = nm => cards.some(no2 => Object.values((getCard(no2) || {}).faces || {}).some(f => (f.effect || "").includes(`[${nm}]はデッキに何枚でも入れることができる`) || (getCard(no2).name === nm && /このカードはデッキに何枚でも入れることができる/.test(f.effect || ""))));  // 9期 W8 CB04-014「このカードは」  // 「[X]はデッキに何枚でも入れることができる」（BSC19-001）
  if (!free) for (const [nm, n] of Object.entries(byName)) if (n > 3 && !anyN(nm)) errs.push(`同じ名前は3枚まで：${nm} が ${n} 枚 [6-1-1-2]`);
  for (const [no, n] of Object.entries(byNo)) {
    const c = getCard(no);
    const lim = limitOf(no, fmt);
    if (isEternal(fmt) && root.EffectParser && root.EffectParser.eternalReady && !no.startsWith("TEST-") && !root.EffectParser.eternalReady(no, fmt)) errs.push(`${FORMAT_NAME[fmt] || fmt}では使えないカード：${no} ${c.name}`);
    if (!free && lim !== null && lim !== undefined && n > lim) errs.push(`${lim === 0 ? "禁止" : `制限 ${lim} 枚`}：${no} ${c.name}（${n} 枚）`);
    if (face(no).kind === "token") errs.push(`トークンはデッキに入れられない：${no}`);
  }
  { const cn = new Set(cards.filter(no => isContract(face(no))).map(no => getCard(no).name)); if (cn.size > 1) errs.push(`契約カードはデッキに1種類（3枚まで）：${[...cn].join("・")}`); }
  return errs;
}

// ---------------------------------------------------------------- 状態
function newPlayer(name) {
  return {name, deck_ready: false, deck: [], hand: [], trash: [], removed: [], burst: null, mirage: null, field: [],
    cores: {reserve: 0, trash: 0, life: 0}, soul: "void", mulligan: null, peek: [], revealed: [], souls: []};
}
function newGame(fmt = "standard", seed, names = ["あなた", "Claude"], opts = {}) {
  return {format: fmt, md: opts.md ?? (d => (d.getMonth() + 1) * 100 + d.getDate())(new Date()), free: !!opts.free, seed: seed ?? Math.floor(Math.random() * 2 ** 30), rng: 0, uid: 0, turn: 0, active: null, first: null,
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
// 9期 W1 出来事 milledAnyW1：誰の効果でも、デッキの上から破棄されてトラッシュに置かれた（デッキを破棄する効果の解決後に出来事として起きる。オープンしてから破棄したカードは含まない：公式 Q16857・Q16858）
function millFireW1(st, q, got, by) { const pl = st.players[q]; for (const c of got || []) if (pl.trash.includes(c)) fireEvent(st, "milledAnyW1", {owner: q, card: c, by: by == null ? q : by}); }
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
    { const host = pl.field.find(c => c.brv && c.brv.uid === uid); if (host) return [p, "brave", host.brv]; const h2 = pl.field.find(c => c.brv2 && c.brv2.uid === uid); if (h2) return [p, "brave", h2.brv2]; for (const h3 of pl.field) for (const b3 of h3.brvMore || []) if (b3.uid === uid) return [p, "brave", b3]; }  // 合体スピリットのブレイヴ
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
// 9期 W1：コアを取り除けない決まり（場のカード fc から、byP が取り除くとき）。{ns：残すソウルコア以外のコアの数, tot：残すコアの合計}
//  決まり coreLockNSW1（who both）：スピリットすべてのソウルコア以外のコアは取り除けない（BS41-031。QA：移動・支払いもできない）
//  決まり tapFloorW1（who both）：疲労状態のスピリット/アルティメットすべてのコアは0個にならない（BS41-076。QA：コア1個の疲労状態のスピリットのコアは移動・支払いにも使えない）
//  状態 foeNoOwnRmW1（常時 tgt self）：このスピリットがバトルしているなら、バトルしている相手のスピリット/アルティメットは、相手（その持ち主）によってコアを取り除かれない（BS40-RV006）
function rmFloorW1(st, q, fc, byP) {
  const out = {ns: 0, tot: 0}; if (!st || !fc || !st.players[q] || !st.players[q].field.includes(fc)) return out; const k = face(fc.no, fc.side).kind;
  if ((k === "spirit" || k === "token") && ruleFlags(st, q, "coreLockNSW1").length) out.ns = Math.max(out.ns, fc.cores || 0);
  if (isSpK(k) && fc.state !== "up" && ruleFlags(st, q, "tapFloorW1").length) out.tot = Math.max(out.tot, 1);
  if (byP !== q && k === "nexus" && fc.brv && braveFace(fc.brv).name === "エイジスの盾" && (fc.cores || 0) <= 3) out.tot = Math.max(out.tot, fc.cores || 0);  // BS51-083【神域】（コア3個以下の間、相手の効果で3個より少なくならない＝今の数を保つ）
  if (byP === q && isSpK(k) && ruleFlags(st, q, "coreLockOwnW4").length) out.tot = Math.max(out.tot, totalCores(st, q, fc));  // 10期 W4 決まり coreLockOwnW4：相手は自分のスピリットのコアを取り除けない（移動・支払い。CB07-020）
  if (byP === q && battling(st, fc) && isSpK(k)) { const foeU = st.battle.attacker === fc.uid ? st.battle.blocker : st.battle.attacker, h = foeU && st.players[other(q)].field.find(x => x.uid === foeU); if (h && hasState(st, other(q), h, "foeNoOwnRmW1")) out.tot = Math.max(out.tot, totalCores(st, q, fc)); }
  return out;
}
function rmMaxW1(st, q, fc, byP, keepSoul) { const fl = rmFloorW1(st, q, fc, byP), soulOn = st.players[q].soul === fc.uid ? 1 : 0, tot = (fc.cores || 0) + soulOn; return Math.max(0, Math.min(tot - fl.tot, Math.max(0, (fc.cores || 0) - fl.ns) + (keepSoul ? 0 : soulOn))); }
function takeCores(st, p, loc, n, soul = false) {
  const pl = st.players[p];
  const normal = n - (soul ? 1 : 0);
  if (!isPool(pl, loc) && loc !== "void") { const fcW = pl.field.find(x => x.uid === loc); if (fcW) { const fl = rmFloorW1(st, p, fcW, p), tot = totalCores(st, p, fcW); if ((fl.ns > 0 && (fcW.cores || 0) - normal < fl.ns) || (fl.tot > 0 && tot - n < fl.tot)) err(`${cnameFc(fcW)} のコアは効果で取り除けない`); } }  // 9期 W1 rmFloorW1
  if (soul && pl.soul !== loc) err("そこにソウルコアは無い");
  if (loc === "void") { if (soul) pl.soul = null; return; }
  const have = isPool(pl, loc) ? pl.cores[loc] : fieldCard(st, p, loc).cores;
  if (normal > have) err(`コアが足りない（${locJa(st, p, loc)} に ${have} 個）`);
  if (normal < 0) err("個数が違う");
  if (!isPool(pl, loc) && n > 0) preLvW6(st, p, fieldCard(st, p, loc));  // 9期 W6：取り除く直前の Lv（vanLvW6）
  if (isPool(pl, loc)) pl.cores[loc] -= normal; else fieldCard(st, p, loc).cores -= normal;
  if (soul) pl.soul = null;
}
// 部品 onlyOwnCore（常時 tgt self・5期 BS23-072）：このカードには、配置時を含め、このカードの効果以外でコアを置けない
const onlyOwnCoreFace = fa => !!fa && (fa.abilities || []).some(a => a.kind === "static" && (a.steps || []).some(t => t.op === "flag" && t.k === "onlyOwnCore"));
function putCores(st, p, loc, n, soul = false) {
  const pl = st.players[p];
  if (n && !isPool(pl, loc)) { const t = pl.field.find(x => x.uid === loc); if (t && onlyOwnCoreFace(face(t.no, t.side))) err("このカードには、このカードの効果以外でコアを置けない"); }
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
// 部品 bp の dur nextOp（9期 担当 K。BS40-073）：「次の『相手のターン』の間、BP+N」。fc.bp_next に {d, q（そのターンの主）, at（効果のターン）} を積み、q のターン（at より後）の間だけ足す
const bpNextOf = (st, fc) => (fc && fc.bp_next || []).reduce((t, x) => t + (st.active === x.q && st.turn > x.at ? x.d : 0), 0);
const fxOf = (fc, k) => (fc && fc.fx || []).filter(x => x.k === k);
const hasFx = (fc, k) => fxOf(fc, k).length > 0;
function clearFx(st, dur) { for (const pl of Object.values(st.players)) for (const fc of pl.field) if (fc.fx) { fc.fx = dur ? fc.fx.filter(x => x.dur !== dur) : []; } }
let levelDepth = 0;
const levelsOf = fc => { const a = fxOf(fc, "asSpirit"); return a.length ? a[a.length - 1].v : fc.bAs ? [[1, fc.bAs.lv1 || 1, fc.bAs.bp]] : face(fc.no, fc.side).levels; };
// 部品 braveAs：スピリット状態のブレイヴを“コスト・系統・Lv1BP”のブレイヴとして扱う（3期 天蠍神騎スコル・スピア）。Lv・BP を出すたびに付け直す
function syncBraveAs(st, p, fc) { if (!fc || !face(fc.no, fc.side).brave || fc.brv) { if (fc) delete fc.bAs; return; } let g = []; try { g = groupFlags(st, p, fc, "braveAs"); } catch (e) {} if (g.length) fc.bAs = g[g.length - 1].v; else delete fc.bAs; }
function level(st, p, fc) {
  if (!staticMemo) return memoRoot(() => level(st, p, fc));
  if (!sameDepth) { const src = sameAsSrc(st, p, fc); if (src) return level(st, p, src); }  // W5 sameAs
  syncBraveAs(st, p, fc);
  const as = fxOf(fc, "lvAs"), asv = as.length && face(fc.no, fc.side).levels.length ? as[as.length - 1].v : null;
  if (asv === "max") return Math.max(...levelsOf(fc).map(x => x[0]));
  if (asv === "min") return Math.min(...levelsOf(fc).map(x => x[0]));  // 最低Lvとして扱う（6期）
  if (asv != null && asv !== "up" && asv !== "up2" && asv !== "min") return asv;
  if (asv === "up2") { const lvs = levelsOf(fc).map(x => x[0]).sort((a, b) => a - b), cur = level(st, p, Object.assign({}, fc, {fx: fc.fx.filter(x => x.k !== "lvAs")})), ups = lvs.filter(x => x > cur); return ups.length ? ups[Math.min(1, ups.length - 1)] : cur; }  // Lvを2つまで上のものとして扱う（5期）
  if (asv === "up") { const lvs = levelsOf(fc).map(x => x[0]).sort((a, b) => a - b), cur = level(st, p, Object.assign({}, fc, {fx: fc.fx.filter(x => x.k !== "lvAs")}));
    return lvs.find(x => x > cur) ?? cur; }
  const f = face(fc.no, fc.side); let n = totalCores(st, p, fc);
  if (fc.coresAs) { const t = st.players[p].field.find(x => x.uid === fc.coresAs); if (t) n = Math.max(n, totalCores(st, p, t)); else delete fc.coresAs; }  // 1期 クロスシザース
  if (isContract(f) && isGod(f)) n = st.players[p].count || 0;  // 契約創界神ネクサスの Lv は、置いたコアでなく自分のカウントで決まる（Lv2コスト＝C数。QA Q19529）。Lv1だけのカードはいつも Lv1
  let lv = 0; const lvp = lvCostPlus(st, p, fc);
  const l1z = lvp < 0 && lvp === -lv1Cost(fc);  // 部品 lv1Zero（6期 BSC17-X02）：Lv1コストだけを0にする
  const lvm = lvCostMinusW7(st, p, fc);  // 9期 W7 lvCostMinusW7（CB02-064）：Lvコストを-v（0にはならない）
  const l2 = lv2CostOf(st, p, fc), z1 = lvCostZeroW10(st, p, fc); for (const [L, costP] of levelsOf(fc)) { const cost = z1 && L === 1 ? 0 : (L === 2 && l2 != null ? l2 : costP) + (L === 2 ? lv2NxW1(st, p, fc) : 0); const c0 = (lvm && cost > 0 ? Math.max(1, cost - lvm) : cost) + lvp; if (n >= (l1z ? (cost === lv1Cost(fc) ? 0 : cost) : c0 + lvCostLvW6(st, p, fc, L, c0))) lv = Math.max(lv, L); }  // W6 lvCostLvW6 と W7 lvCostMinusW7 を両方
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
      if (["spirit", "token", "ultimate"].includes(f.kind)) {
        for (const s of groupFlags(st, p, fc, "lvAsAll")) {
          if (s.v === "max" || (s.v === "maxSummoned" && fc.summonTurn === st.turn)) lv = max;
          else if (s.v === "maxIfVassal") { const cols = attrOf(st, p, fc, f); if (st.players[p].field.some(x => x !== fc && (face(x.no, x.side).families || []).includes("家臣") && [...attrOf(st, p, x, face(x.no, x.side))].some(ch => cols.includes(ch)))) lv = max; }  // W5（BS34-061）
          else if (s.v === "cores") lv = n >= 3 ? max : lvs.includes(n) ? n : lv;
          else if (typeof s.v === "number" && lvs.includes(s.v) && (!s.lvFrom || s.lvFrom.includes(lv))) lv = s.v;  // lvFrom：そのLvのときだけ（7期 BS40-RV011「Lv1/Lv2の〜は、Lv2として扱う」）
          else if (s.v === "up") { const up = lvs.filter(x => x > lv).sort((a, b) => a - b)[0]; if (up) lv = up; }  // 部品 lvAsAll up：Lvを1つ上のものとして扱う（4期 BS16-071）  // 2期 マンティゴア「Lv2として扱う」
        }
        const b = st.battle, at = b && b.blocker === fc.uid && st.players[b.player].field.find(x => x.uid === b.attacker);
        if (at) for (const s of ruleFlags(st, p, "lvAsBlocker")) if (cardOk(st, b.player, at, face(at.no, at.side), s.f || {}, true)) lv = s.v;
        if (b && b.blocker && (b.attacker === fc.uid || b.blocker === fc.uid)) { const fu = b.attacker === fc.uid ? b.blocker : b.attacker, fq = b.attacker === fc.uid ? other(b.player) : b.player, foe = st.players[fq].field.find(x => x.uid === fu);
          if (foe) { const v = stateVal(st, fq, foe, "battleFoeLv") || (fxOf(foe, "battleFoeLv")[0] || {}).v; if (v && lvs.includes(v)) lv = v; } }  // 部品 battleFoeLv：このスピリットとバトルしている相手のスピリットを Lv v として扱う（2期 天剣の勇者リュート）
      }
      if (f.kind === "nexus") {
        for (const s of ruleFlags(st, p, "nexusLvAs")) if (!s.f || cardOk(st, p, fc, f, s.f, true)) lv = s.v;  // f：その条件のネクサスだけ（3期 未完成の古代戦艦：羅針盤）
        if (lv >= 2 && ruleFlags(st, p, "nexusNoLv2").length) lv = 1;  // 「Lv2効果は発揮されない」：Lv1 として扱う
      }
    } finally { levelDepth--; }
  }
  return lv;
}
// 部品 lv2Cost（常時 tgt all。8期 P16-06）：Lv2 にするコア数を v にする
function lv2CostOf(st, p, fc) { if (!st || !p || levelDepth || !isSpK(face(fc.no, fc.side).kind)) return null; levelDepth++; try { const g = groupFlags(st, p, fc, "lv2Cost"); return g.length ? g[g.length - 1].v : null; } catch (e) { return null; } finally { levelDepth--; } }
// 部品 lvCostPlus：「相手のスピリットすべてのLvコストを+N」（2期 蛇凰神バァラル）。Lv を出すときと消滅のときに足す
// 10期 W1 部品 lv2NxW1（rule tgt all・f・d）：f に合う自分のネクサスの Lv2 コストを d する（BS44-073・BS45-089・BS46-X08 は who）
// 10期 W1 部品 godPayW1（rule tgt all・f・d・who）：f に合うネクサスの【神技】でボイドに置くコアの数を d する（BS44-075・BS45-090・BS46-X08）
function godPayW1(st, p, fc, n) { if (!fc || !n) return n; let v = n; try { for (const [t] of staticActive(st, p, fc)) if (t.op === "flag" && t.k === "godPayTemotoW1") v -= Math.min(t.max || 3, st.players[p].hand.filter(h => h.temoto && cardOk(st, p, null, face(h.no, h.side || "A"), t.f || {}, true)).length); for (const q of [p, other(p)]) for (const [, s] of fieldAllFlags(st, q)) if (s.k === "godPayW1" && ((s.who || "me") === "me" ? q === p : q !== p) && cardOk(st, p, fc, face(fc.no, fc.side || "A"), s.f || {}, true) && (s.from == null || n === s.from)) v += s.d || 0; } catch (e) {} return Math.max(0, v); }
function lv2NxW1(st, p, fc) { if (!st || !p || levelDepth || face(fc.no, fc.side).kind !== "nexus") return 0; levelDepth++; try { let v = 0; for (const q of [p, other(p)]) for (const [, s] of fieldAllFlags(st, q)) { if (s.k !== "lv2NxW1" || ((s.who || "me") === "me" ? q !== p : q === p) || !cardOk(st, p, fc, face(fc.no, fc.side || "A"), s.f || {}, true)) continue; v += s.d || 0; } return v; } catch (e) { return 0; } finally { levelDepth--; } }
function lvCostMinusW7(st, p, fc) { if (!st || !p || levelDepth || !isSpK(face(fc.no, fc.side).kind)) return 0; levelDepth++; try { return groupFlags(st, p, fc, "lvCostMinusW7").reduce((a, s) => a + (s.v || 0), 0); } catch (e) { return 0; } finally { levelDepth--; } }  // 9期 W7（CB02-064）
function lvCostZeroW10(st, p, fc) { if (!st || !p || levelDepth || !isSpK(face(fc.no, fc.side).kind)) return false; levelDepth++; try { return groupFlags(st, p, fc, "lvCostZeroW10").length > 0; } catch (e) { return false; } finally { levelDepth--; } }  // 10期 W3（CB06-039）：Lv1コストを0にする
function lvCostPlus(st, p, fc) {
  if (st && p && !levelDepth && face(fc.no, fc.side).kind === "nexus") { levelDepth++; try { let v = 0; for (const q of [p, other(p)]) for (const [, s] of fieldAllFlags(st, q)) { if (s.k !== "lvCostPlusNx") continue; const who = s.who || "me"; if ((who === "me" && q !== p) || (who === "op" && q === p)) continue; v += s.v || 0; } return v; } catch (e) { return 0; } finally { levelDepth--; } }  // 部品 lvCostPlus nexus：ネクサスのLvコスト（4期 BS15-015。推定：Lv1コスト0のネクサスはコアが無いとLv0で効果が無い。消滅はしない）
  if (!st || !p || levelDepth || !isSpK(face(fc.no, fc.side).kind)) return 0;
  levelDepth++; try { if (groupFlags(st, p, fc, "lv1Zero").length || staticActive(st, p, fc).some(([x]) => x.op === "flag" && x.tgt === "self" && x.k === "lv1Zero")) return -lv1Cost(fc); return groupFlags(st, p, fc, "lvCostPlus").concat(fxOf(fc, "lvCostPlus")).reduce((a, s) => a + (s.v || 0), 0); } catch (e) { return 0; } finally { levelDepth--; }
}
// 9期 W6 部品 preLvW6：コアを取り除く直前のこのカードの Lv を控える（消滅したときの「Lv2だったこのスピリット」。公式 Q12805・Q27528：最後に取り除かれた直前の Lv）
function preLvW6(st, p, fc) { if (!fc) return; try { fc.lvPreW6 = level(st, p, fc); } catch (e) {} }
// 9期 W6 状態 lvCostLvW6（tgt all）：f に合う自分のスピリットすべての Lv v.lv のコストを v.d（ただし Lvコストは0にならない：1より小さくしない。CB01-054「Lv2コストを-1する」）
function lvCostLvW6(st, p, fc, L, base) {
  if (!st || !p || levelDepth || !isSpK(face(fc.no, fc.side).kind)) return 0;
  levelDepth++; try { const d = groupFlags(st, p, fc, "lvCostLvW6").filter(s => s.v && s.v.lv === L).reduce((a, s) => a + (s.v.d || 0), 0); return d ? Math.max(1, base + d) - base : 0; } catch (e) { return 0; } finally { levelDepth--; }
}
function lv1Cost(fc) {
  const f = face(fc.no, fc.side);
  if (f.kind === "nexus" || !f.levels.length) return 0;
  const mn = Math.min(...f.levels.map(x => x[1]).filter(x => x != null));
  return f.brave && mn === 0 ? 0 : Math.max(1, mn);  // スピリットは最低1個（3-2-5-4）。異魔神ブレイヴは Lv1 コスト0（コアが無くても消滅しない）
}
// bp の計算中は「〜すべてに与える」の対象の BP 条件を見ない（bp → groupFlags → bp と回らないように）。2026-12-09
let bpDepth = 0;
function killNoTrigW7(st, p, A) { if (A.inline || !A.src) return false; const sf = st.players[p].field.find(x => x.uid === A.src); return !!sf && isSpK(face(sf.no, sf.side).kind) && ruleFlags(st, p, "killNoTrigW7").some(r => cardOk(st, p, sf, face(sf.no, sf.side), r.f || {}, true)); }  // 9期 W7 killNoTrigW7（CB02-X08）：f に合う自分のスピリットの効果で破壊されたスピリットの効果は発揮されない
function bpNoBrvW7(st, p, fc) { const b = bp(st, p, fc); return level(st, p, fc) > 0 && !noBraveBp(st, p) ? Math.max(0, b - bravesOf(fc).reduce((t, x) => t + (braveFace(x).braveBp || 0), 0)) : b; }  // 9期 W7：ブレイヴの「BP+」を無視した BP（Q&A Q16885：BP+ を無効にするのではなく、条件を見るときだけ除く）
function bp(st, p, fc) { if (!staticMemo) return memoRoot(() => bp(st, p, fc)); if (!sameDepth) { const src = sameAsSrc(st, p, fc); if (src) return bp(st, p, src); } bpDepth++; try { return bpCalc(st, p, fc); } finally { bpDepth--; } }
function bpCalc(st, p, fc) {
  const f = face(fc.no, fc.side), lv = level(st, p, fc);
  let base = 0;
  let lvB = lv;  // 初年度 果て無き地平線「Lv1の自分のスピリットすべては、バトルでBPを比べるときLv2BPを使用する」
  if (lv === 1 && st.battle && (st.battle.attacker === fc.uid || st.battle.blocker === fc.uid) && groupFlags(st, p, fc, "lv2BpBattle").length) lvB = 2;
  if (lv > 0 && st.battleCmp && (st.battle.attacker === fc.uid || st.battle.blocker === fc.uid) && groupFlags(st, p, fc, "maxLvBpBattle").length) lvB = Math.max(...levelsOf(fc).map(x => x[0]));  // 部品 maxLvBpBattle（tgt all）：バトルで BP を比べるとき、最高 Lv の BP を使う（4期 BS17-023）
  for (const [L, , b] of levelsOf(fc)) if (L === lvB && b !== null && b !== undefined) base = b;
  if (lvB >= 2 && bpDepth < 3) { const g = groupFlags(st, p, fc, "lvBpAs").filter(x => (x.lvs || []).includes(lvB)); if (g.length) base = g[g.length - 1].v; }  // 部品 lvBpAs（tgt all）：f に合うスピリット/アルティメットの Lv○BP を v として扱う（6期 BS30-X03）
  if (lvB === 1 && bpDepth < 3) { const g = groupFlags(st, p, fc, "lv1BpAs"); if (g.length) base = g[g.length - 1].v; }  // 部品 lv1BpAs（tgt all）：f に合う自分のスピリットの Lv1BP を v として扱う（6期 BS24-027）
  { const bs = fxOf(fc, "bpSet"); if (bs.length) base = bs[bs.length - 1].v; }
  if (bpDepth < 3 && groupFlags(st, p, fc, "bp0All").length) return 0;  // 部品 bp0All（常時 tgt all。7期 W4 BS32-XX02）：BP0にする
  if (f.brave && godBrave(st, p, fc)) base = 20000;  // 8期 BS38-RV X06
  if (ocActive(st, p, fc)) base += f.oc[1];  // 《OC》のBP+（Lvに関係なく）
  if (lv > 0 && f.kind === "ultimate" && !fc.brv) for (const g of unfusedUltOf(st, p, fc)) base += g.bp || 0;
  if (lv > 0) for (const c2 of st.players[p].field) { if (c2 === fc) continue; for (const [s] of staticActive(st, p, c2)) if (s.op === "flag" && s.k === "bpAsSrc" && cardOk(st, p, fc, f, s.f || {}, true)) base = bp(st, p, c2); }  // 部品 bpAsSrc（常時）：f に合う自分のスピリットの Lv1/Lv2/Lv3BP を、このスピリットの BP と同じとして扱う（4期 BS16-009）  // 部品 bpSet：Lv1/Lv2/Lv3BPを N として扱う（3期 オリンピアの天使ベトール）
  if (st.step === "attack" && ruleFlags(st, p, "noBpPlus").length) return Math.max(0, base + Math.min(0, fc.bp_mod || 0) + Math.min(0, fc.bp_battle || 0) + Math.min(0, fc.bp_step || 0) + Math.min(0, bpNextOf(st, fc)) + Math.min(0, staticBonus(st, p, fc)));  // 初年度 古代闘技場（期間はネクサス側で絞る）
  const tot = Math.max(0, base + (lv > 0 && !noBraveBp(st, p) ? bravesOf(fc).reduce((t, b) => t + (braveFace(b).braveBp || 0), 0) : 0) + (fc.bp_mod || 0) + (fc.bp_battle || 0) + (fc.bp_step || 0) + bpNextOf(st, fc) + staticBonus(st, p, fc));  // 合体中はブレイヴの BP+
  return staticActive(st, p, fc).some(([s]) => s.op === "bp" && s.dbl && s.tgt === "self") ? tot * 2 : tot;  // 部品 bp dbl（常時）：このスピリットの BP を倍にする（6期）
}
function periodOk(st, p, c, period) {
  if (period && c && hasFx(c, "silencePeriod") && fxOf(c, "silencePeriod").some(x => x.period === period)) return false;  // 部品 silencePeriod：このターン、その期間の効果は発揮されない（5期 BS23-032）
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
    case "お互いのメインステップ": return st.step === "main" || st.step === "main2";
    case "自分のリフレッシュステップ": return st.step === "refresh" && mine;  // 7期（noRefresh などの常時効果）
    case "相手のリフレッシュステップ": return st.step === "refresh" && !mine;
    case "お互いのリフレッシュステップ": case "リフレッシュステップ": return st.step === "refresh";  // 2期 軍師ショウジョウジ・骸蛇スカルピオーネ
  }
  return false;
}
const lvOk = (ab, lv) => !ab.lv || ab.lv.includes(lv);
// 部品 kwPeriod（turnRule）：このターン中、自分の【kw】の効果は period に発揮される（2期 アイスバーグ「【氷壁】は『自分のターン』に」）
function kwPeriod(st, p, ab) { if (!ab.kw || !st.turnRules) return ab.period; const r = st.turnRules.find(x => x.turn === st.turn && x.k === "kwPeriod" && x.kw === ab.kw && x.p === p); return r ? r.period : ab.period; }
// 常時効果：カード c の、いま効いている手順（「〜なら」「〜につき」を判定済み）を [step, 倍率] で返す
let staticDepth = 0, staticMemo = null;
// 一番外側の呼び出しの間だけ、内側の同じ呼び出しの結果を使い回す（状態は変わらないため）。条件の中でまた常時効果を見る入れ子が
// 場のカードの数だけ掛け算で増え、エターナル4期の自己対戦が止まったように遅くなった（2026-12-12 オリンピアの天使オク＋剣竜人ステゴラス）
const depthSig = () => nameAsDepthW4 * 4e9 + sameDepth * 1e9 + whiteDepth * 2e9 + (((((((staticDepth * 8 + levelDepth) * 8 + bpDepth) * 8 + kwDepth) * 8 + symDepth) * 8 + famDepth) * 8 + costAlsoDepth) * 8 + colorDepth);
function memoRoot(f) { if (staticMemo) return f(); staticMemo = new Map(); try { return f(); } finally { staticMemo = null; } }
function staticActive(st, p, c) {
  if (!staticMemo) return memoRoot(() => staticActive(st, p, c));
  const key = c.uid + p + (c.side || "") + c.no + "#" + depthSig();
  const hit = staticMemo.get(key); if (hit) return hit.slice();
  const r = staticActive1(st, p, c); staticMemo.set(key, r.slice()); return r;
}
function staticActive1(st, p, c) {
  const abs = fieldAbs(c, st, p), out = [];
  if (!abs.some(a => a.kind === "static" || a.statics) || staticDepth > 2 || loseFx(c) || silenced(st, p, c)) return out;
  staticDepth++;
  try {
    const lv = level(st, p, c);
    for (const ab of abs) {
      if ((ab.kind !== "static" && !ab.statics) || !lvOk(ab, lv) || !periodOk(st, p, c, kwPeriod(st, p, ab))) continue;
      const steps = ab.statics || ab.steps;
      let mult = 1, patch = null;
      for (let i = 0; i < steps.length; i++) {
        let s = steps[i];
        if (s.op === "if") { if (!condOk(st, p, s.c, c.uid)) i += s.skip; continue; }
        if (s.op === "alt") { if (condOk(st, p, s.c, c.uid)) patch = s.patch; continue; }
        if (s.op === "jump") { i += s.n; continue; }  // 常時効果の「〜なら、かわりに」（6期 BS25-037 ほか）
        if (s.op === "count" && s.what === "per" && s.cnt.k === "corezone") { { const cz = st.players[s.cnt.who === "op" ? other(p) : p].cores; mult = Math.floor((s.cnt.zones || [s.cnt.zone]).reduce((a, z) => a + (cz[z] || 0), 0) / (s.per || 1)); } continue; }  // zones：二か所の合計（6期）
        if (s.op === "count" && s.what === "temoto") { mult = Math.floor(st.players[p].hand.filter(h => h.temoto && cardOk(st, p, null, face(h.no, h.side || "A"), Object.assign({}, s.f, {temoto: undefined}), true)).length / s.per); continue; }  // 常時効果の count temoto（BS37：手元の【アクセル】を持つカードの数）
        if (s.op === "count" && s.what === "songs") { mult = Math.floor((st.players[p].stay || []).filter(isSongFc).length / (s.per || 1)); continue; }  // 常時効果の【歌】の数（7期 BSC23-048）
        if (s.op === "count" && s.what === "kouN") { mult = Math.floor((c.kou || []).filter(k => !s.f || cardOk(st, p, null, face(k.no, k.side || "A"), s.f, true)).length / (s.per || 1)); continue; }  // 9期 担当 K：常時効果の「このスピリットの（Xの）煌臨元カード1枚につき」（BS41-059）
        if (s.op === "count") { mult = Math.floor((s.what === "selfcore" ? totalCores(st, p, c) : s.what === "selfsym" ? symsOf(c, st).length : s.what === "symColors" ? symColors(st, p).size : s.what === "hand" ? st.players[p].hand.length : countUids(st, p, selCands(st, p, {who: s.who, type: s.type, f: s.f}))) / s.per); continue; }
        if (patch && patch.op === s.op) { s = Object.assign({}, s, patch); patch = null; }
        if (s.f && s.f.sameTeam) s = Object.assign({}, s, {f: Object.assign({}, s.f, {sameTeam: undefined, teamIn: teamsOf(face(c.no, c.side || "A"))})});  // 絞り sameTeam：この効果のカードと同じチーム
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
    if (s.op === "bpall" && s.who !== "op" && isUnitK(me.kind) && ((s.orSelf && c.uid === fc.uid) || cardOk(st, p, fc, me, s.f, true))) d += s.d * k * (s.perCore ? totalCores(st, p, fc) : 1) * (s.perF ? st.players[p].field.filter(x => x.under !== true && cardOk(st, p, x, face(x.no, x.side), s.perF, true)).length : 1);  // perF：f に合う自分のスピリット1体につき（5期 BS23-019）  // perCore：コア1個につき（5期 BS20-025）
  }
  for (const c of st.players[other(p)].field) for (const [s, k] of staticActive(st, other(p), c)) if (s.op === "bpall" && s.who === "op" && isUnitK(me.kind) && cardOk(st, p, fc, me, s.f, true)) d += s.d * k;  // 部品 bpall who:"op"：相手の場のカードの常時効果で、自分のスピリットの BP が変わる（7期 BS33-069）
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
// 場の「すべてに」の flag の一覧（groupFlags がカードごとに場全体の常時効果を数え直さないよう、memoRoot の間は使い回す）
function fieldAllFlags(st, q) {
  const key = "FF" + q + "#" + depthSig(), hit = staticMemo && staticMemo.get(key); if (hit) return hit;
  const out = []; for (const c of st.players[q].field.concat(mirageFc(st, q), soulFc(st, q))) for (const [s] of staticActive(st, q, c)) if (s.op === "flag" && s.tgt === "all") out.push([c, s]);
  if (staticMemo) staticMemo.set(key, out); return out;
}
function groupFlags(st, p, fc, k) {  // k はフラグの種類か、絞り込む関数
  if (!staticMemo) return memoRoot(() => groupFlags(st, p, fc, k));
  const out = [], me = face(fc.no, fc.side), okK = typeof k === "function" ? k : s => s.k === k;
  if (!["spirit", "token", "ultimate"].includes(me.kind) && !hasFx(fc, "asSpirit")) return out;  // アルティメットは f.ult・f.spu の効果だけ（cardOk）
  for (const q of [p, other(p)]) for (const [c, s] of fieldAllFlags(st, q)) {
    if (!okK(s)) continue;
    const who = s.who || "me"; if ((who === "me" && q !== p) || (who === "op" && q === p)) continue;
    if (s.notSelf && c.uid === fc.uid) continue;  // 部品 notSelf：「このスピリット以外の〜すべてに」（6期 BSC16-009）
    if ((s.orSelf && c.uid === fc.uid) || (godSafe(me, s.f) && cardOk(st, p, fc, me, s.f || {}, bpDepth > 0))) out.push(s);  // 創界神ネクサスには「すべてに」効く効果も及ばない  // 「BP8000以上の自分のスピリットすべてに」の BP も見る（2026-12-09 星創られし場所が BP に関係なく【激突】を与えていた）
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
function burstCostOf(st, p) { const be = st.burstEv && st.burstEv[p]; try { return be && be.card ? (face(be.card.no, be.card.side || "A").cost || 0) : 0; } catch (e) { return 0; } }  // このバースト発動時に破壊された／召喚時効果を発揮したカードのコスト（4期 BS15-084・BS16-083・X06）
function silenceNx(st, p0, c0) {  // 部品 silenceNx：ネクサスすべての効果は発揮されない（4期 BS15-034。onlyColor：自分のフィールドがその色だけのとき。推定：色は印刷の色で見る）
  if (silenceNx.busy) return false; silenceNx.busy = true;
  try { for (const q of Object.keys(st.players)) for (const c of st.players[q].field) { const fa = face(c.no, c.side || "A"); const ab = (fa.abilities || []).find(a => a.kind === "static" && (a.steps || []).some(t => t.op === "flag" && t.k === "silenceNx")); if (!ab || !lvOk(ab, level(st, q, c)) || (ab.period && !periodOk(st, q, c, ab.period))) continue;
    const t = ab.steps.find(t => t.k === "silenceNx"); if (t.who === "op" && p0 === q) continue; if (t.nxLv && (!c0 || level(st, p0, c0) !== t.nxLv)) continue;  // who op：相手のネクサスだけ／nxLv：そのLvのネクサスだけ（4期 BS16-041）
    if (t.onlyColor && !st.players[q].field.filter(x => x.under !== true).every(x => (face(x.no, x.side || "A").attributes || "").includes(t.onlyColor))) continue; return true; } } finally { silenceNx.busy = false; }
  return false;
}
function silenceF(st, p0, c0, nexus) {  // 部品 silenceF（5期 BS22-049）：常時 tgt rule の決まり「f に合うカードの効果は発揮しない」
  if (silenceF.busy) return false; silenceF.busy = true;
  try { for (const q of Object.keys(st.players)) for (const c of st.players[q].field) { const fa = face(c.no, c.side || "A"); for (const ab of fa.abilities || []) { if (ab.kind !== "static") continue; const t = (ab.steps || []).find(t => t.op === "flag" && t.k === "silenceF");
    if (!t || !!t.nexus !== !!nexus || !lvOk(ab, level(st, q, c)) || (ab.period && !periodOk(st, q, c, ab.period))) continue; if ((t.who === "op" && p0 === q) || (t.who === "me" && p0 !== q)) continue;  // who：相手（自分）のカードだけ（7期 BS36-070 で直した）
    if (ab.steps.slice(0, ab.steps.indexOf(t)).some(x => x.op === "if" && !condOk(st, q, x.c, c.uid))) continue;  // 前の「〜なら」（このネクサスにソウルコアが置かれているなら など）
    if (cardOk(st, p0, c0, face(c0.no, c0.side || "A"), t.f || {}, true)) return true; } } } finally { silenceF.busy = false; }
  return false;
}
function underSilenceNx(st, p, c) {  // 部品 silenceNxUnder（6期 BS27-012）：相手のスピリット/アルティメットの下のカードの枚数より少ないコアの相手のネクサスの効果は発揮されない
  if (underSilenceNx.busy) return false; underSilenceNx.busy = true;
  try { const q = other(p); if (!st.players[q].field.some(h => staticActive(st, q, h).some(([t]) => t.op === "flag" && t.k === "silenceNxUnder"))) return false;
    const n = st.players[p].field.reduce((a, x) => a + (x.under !== true && isSpK(face(x.no, x.side || "A").kind) || face(x.no, x.side || "A").kind === "ultimate" ? (x.under || []).length : 0), 0); return (c.cores || 0) < n; } finally { underSilenceNx.busy = false; } }
const realNo = no => /^P[WB]10~/.test(no) ? no.slice(5) : no;
function syncPentanW10(st) {  // 10期 BSC32-027：相手のスピリット/アルティメットすべては、効果を発揮せず 黄/コスト0/「ペンタン」/歌鳥・漂精/Lv1 BP1000/黄 のスピリット
  if (!st || !st.players || !st.players.p1 || !st.players.p1.field) return;
  const src = p => st.players[other(p)].field.some(x => x.no === "BSC32-027");
  if (!st.pw10 && !src("p1") && !src("p2")) return;
  let used = false;
  const back = x => { if (x && x.no) x.no = realNo(x.no); };
  const walk = v => { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === "object") { back(v); walk(v.brv); walk(v.brv2); walk(v.brvMore); walk(v.kou); } };
  for (const p of ["p1", "p2"]) {
    const pl = st.players[p], on = src(p) && ruleFlags(st, p, "pentanW10").length > 0;
    for (const [k, v] of Object.entries(pl)) if (k !== "field") walk(v);
    for (const c of pl.field) {
      const k = face(realNo(c.no), c.side || "A").kind, hit = on && (k === "spirit" || k === "ultimate");
      if (hit) { used = true; c.no = "PW10~" + realNo(c.no); for (const b of bravesOf(c)) b.no = "PB10~" + realNo(b.no); }
      else walk(c);
    }
  }
  st.pw10 = used;
}
function silenced(st, p, c) {
  if (st && c && st.muteW10 === p && face(c.no, c.side || "A").kind === "spirit") return true;
  if (c && hasFx(c, "silence")) return true;  // 部品 flag silence：このカードの効果は発揮されない（2期 ルナースラッシュ）
  if (st && st.players && c && face(c.no, c.side || "A").kind === "nexus" && underSilenceNx(st, p, c)) return true;
  if (st && st.players && c && face(c.no, c.side || "A").kind === "spirit" && silenceF(st, p, c)) return true;  // 部品 silenceF（5期）
  if (st && st.players && c && face(c.no, c.side || "A").kind === "nexus" && silenceF(st, p, c, true)) return true;  // 部品 silenceF の nexus（7期 W4 BS31-094）
  if (!st || !st.turnRules || !c) return false;
  const kind = face(c.no, c.side || "A").kind;
  if (kind === "nexus" && silenceNx(st, p, c)) return true;
  return st.turnRules.some(r => r.turn === st.turn && r.k === "silence" && ruleWho(r, p) && (!r.tapped || c.state === "tapped") && (!r.type || r.type === kind || (r.type === "spirit" && kind === "token")));  // r.tapped：疲労状態のカードだけ（3期 BS10-074）
}
// 部品 countAs：数を数えるとき、このカードを N 体分として数える。p＝数える効果の持ち主、q＝カードの持ち主
function countWeight(st, p, q, fc) {
  let w = 1;
  for (const x of fxOf(fc, "countAs")) if (!x.by || x.by === p) w = Math.max(w, x.v || 1);
  if (p === q) for (const [s] of staticActive(st, q, fc)) if (s.op === "flag" && s.k === "countAs" && s.tgt === "self" && (!s.ultCond || ULT_COND)) w = Math.max(w, s.v || 1);  // ultCond：アルティメットの召喚条件にだけ（6期 BS30-007）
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
  if (!staticMemo) return memoRoot(() => stateVal(st, p, fc, k));
  if (!fc) return 0;
  return staticActive(st, p, fc).filter(([s]) => s.op === "flag" && s.k === k && s.tgt === "self").reduce((a, [s, m]) => a + (s.v || 0) * m, 0) + groupFlags(st, p, fc, k).reduce((a, s) => a + (s.v || 0), 0);
}
// 初年度「このスピリット上に、効果によってコアが置かれるとき、その数を+N個する」（増えた分はボイドから）
// 部品 tapOnFxCore：効果でコアを置かれた／取り除かれたら疲労する（アブソーブシンボル）
function fxCoreTap(st, p, fc) {
  if (!fc || fc.state !== "up" || !hasState(st, p, fc, "tapOnFxCore")) return;
  fc.state = "tapped"; log(st, p, `${cnameFc(fc)}：効果でコアが動いたので疲労`); fireEvent(st, "tapped", {owner: p, card: fc, by: other(p), effect: true});
}
function corePlus(st, p, fc) { fxCoreTap(st, p, fc); if (fc && isSpK(face(fc.no, fc.side).kind)) fireEvent(st, "core_placed", {owner: p, card: fc, by: st.effBy != null ? st.effBy : p, effect: true}); const v = stateVal(st, p, fc, "corePlus"); if (v) log(st, p, `${cnameFc(fc)}：効果でコアが置かれたので+${v}個`); return v; }
// ブロックするのに要るもの：{pay: リザーブから払うコスト, tap: ほかに疲労させる体数}
function blockCost(st, ap, atk, q, x) {
  if (!atk) return {pay: 0, tap: 0};
  const fv = k => fxOf(atk, k).map(y => y.v || 1).concat(staticActive(st, ap, atk).filter(([y]) => y.op === "flag" && y.k === k && y.tgt === "self").map(([y]) => y.v || 1), groupFlags(st, ap, atk, k).map(y => y.v || 1));
  const kb = x && x.no ? face(x.no, x.side).kind : "spirit", pv = fv("blockPair").concat(kb === "ultimate" ? [] : fv("blockPairSp")), pairN = pv.length ? Math.max(...pv.map(v => v >= 2 ? v - 1 : 1)) : 0, pair = pairN ? 1 : 0;  // 2体でブロック（v:1／v:2＝2体）。3体なら v:3＝ほか2体を疲労。同じ効果がいくつ重なっても多いほう。blockPairSp＝スピリットでブロックするときだけ（6期 BS24-029・066・067）
  const gs = k => stateVal(st, ap, atk, k) + fxOf(atk, k).reduce((a, y) => a + (y.v || 1), 0) + groupFlags(st, ap, atk, k).reduce((a, y) => a + (y.v || 1), 0);  // 6期：値が無いフラグは1
  const kx = x && x.no ? face(x.no, x.side) : null, ex = {fcore: gs("blockFieldCore"), lifeU: kx && kx.kind === "ultimate" ? gs("blockLifeU") : 0, kfused: gs("blockKillFused"), selfCore: x && x.no ? groupFlags(st, q, x, "blockSelfCore").reduce((a, y) => a + (y.v || 1), 0) : 0, lifeVoid: stateVal(st, ap, atk, "blockLifeVoid") + fxOf(atk, "blockLifeVoid").reduce((a, y) => a + (y.v || 1), 0), spTrash: stateVal(st, ap, atk, "blockSpCoreTrash") + fxOf(atk, "blockSpCoreTrash").reduce((a, y) => a + (y.v || 1), 0)};  // 部品 blockFieldCore（フィールドのコアN個をトラッシュへ）・blockLifeU（アルティメットでブロックするならライフのコアN個をリザーブへ）・blockKillFused（合体しているスピリット1体を破壊）・blockSelfCore（ブロックするスピリット自身のコアN個をトラッシュへ）
  let lvTap = 0; const lvNeed = Math.max(0, ...fv("blockLvSum"));  // 部品 blockLvSum（7期 BSC23-014）：ブロックするなら Lv合計 v 以上（ほかのスピリットも疲労させて合わせる。バトルする1体はアタックした側が選ぶ）
  if (lvNeed && x && x.uid && x.no) { let sum = level(st, q, x); if (sum < lvNeed) { for (const y of st.players[q].field.filter(y => y.uid !== x.uid && y.state === "up" && fights(y)).sort((u, v) => level(st, q, v) - level(st, q, u))) { sum += level(st, q, y); lvTap++; if (sum >= lvNeed) break; } if (sum < lvNeed) lvTap = 99; } }
  return {lvNeed, pay: stateVal(st, ap, atk, "blockTax") + fxOf(atk, "blockTax").reduce((a, x) => a + (x.v || 0), 0), tap: Math.max(pairN, lvTap) + stateVal(st, ap, atk, "blockTapTax") + fxOf(atk, "blockTapTax").reduce((a, x) => a + (x.v || 0), 0), pair: pair || (lvTap ? 1 : 0), magic: fxOf(atk, "blockMagicTax").length || ruleFlags(st, ap, "blockMagicTaxW2").length ? 1 : 0, hand: gs("blockHandTax") ? 1 : 0, kcore: gs("blockCoreTax") ? 1 : 0, pairSame: pair && gs("blockPairSame") ? 1 : 0, selfVoid: x && x.no ? groupFlags(st, q, x, "blockSelfVoid").reduce((a, y) => a + (y.v || 1), 0) : 0, kill: fxOf(atk, "blockKillTax").length ? 1 : 0, fcore: ex.fcore, lifeU: ex.lifeU, kfused: ex.kfused, selfCore: ex.selfCore, lifeVoid: ex.lifeVoid, spTrash: ex.spTrash, heavyW2: gs("blockHeavyW2"), fvoid9: fxOf(atk, "blockFieldVoid9W3").reduce((a, y) => a + ((y.v || {}).n || 0), 0)};  // heavyW2：相手のスピリット1体を重疲労させなければブロックできない（9期 W2 BS42-034）  // magic：手札のマジックカード1枚を破棄しなければブロックできない（3期 深海大帝ノーグ・デンス）  // 効果でつけた fx も（3期 エアロ・バイソン『アタック時』）
}
function blockPayable(st, ap, atk, q, x) {
  const c = blockCost(st, ap, atk, q, x), pl = st.players[q];
  return pl.cores.reserve >= c.pay && pl.field.filter(y => y.uid !== x.uid && y.state === "up" && fights(y) && (!c.pairSame || sameUnitKind(x, y))).length >= c.tap && pl.hand.filter(h => face(h.no, h.side || "A").kind === "magic").length >= (c.magic || 0) && pl.hand.length >= (c.hand || 0) && pl.field.filter(y => y.uid !== x.uid && isSpK(face(y.no, y.side).kind)).length >= (c.kill || 0) && (!c.kcore || pl.field.some(y => y.uid !== x.uid && isSpK(face(y.no, y.side).kind))) &&
    pl.field.reduce((a, y) => a + (y.cores || 0), 0) >= (c.fcore || 0) && pl.cores.life >= (c.lifeU || 0) && pl.field.filter(y => (y.brv || y.brv2) && (isSpK(face(y.no, y.side).kind) || face(y.no, y.side).kind === "ultimate")).length >= (c.kfused || 0) && (x.cores || 0) >= (c.selfCore || 0) + (c.selfVoid || 0) && pl.cores.life >= (c.lifeU || 0) + (c.lifeVoid || 0) && (!c.spTrash || pl.field.some(y => isSpK(face(y.no, y.side).kind) && y.cores >= c.spTrash)) && (!c.heavyW2 || heavyCandsW2(st, q, x).length >= c.heavyW2) && fieldVoidOk9W3(st, q, x, atk, c.fvoid9);
}
const sameUnitKind = (x, y) => (face(x.no, x.side).kind === "ultimate") === (face(y.no, y.side).kind === "ultimate");  // 部品 blockPairSame：スピリット2体かアルティメット2体（7期 BS34-029）
// アタックしているスピリットを、このスピリット（x）がブロックしてよいか：「（条件の）相手のスピリットからブロックされない」
function blockBanned(st, p, atk, q, x) {
  const fx = face(x.no, x.side);
  if (hasState(st, q, x, "noBlockLower")) { let lower = false; try { lower = bp(st, p, atk) < bp(st, q, x); } catch (e) {} if (lower) return true; }  // 初年度「このスピリットよりBPが低いスピリットをブロックできない」
  const bans = staticActive(st, p, atk).filter(([s]) => s.op === "flag" && s.k === "unblockBy" && s.tgt === "self").map(([s]) => s).concat(groupFlags(st, p, atk, "unblockBy"), fxOf(atk, "unblockBy").map(x => ({by: x.v})));
  return bans.some(s => (!s.by || !s.by.coresLeAtk || totalCores(st, q, x) <= totalCores(st, p, atk)) && (!s.by || !s.by.lvLtAtk || level(st, q, x) < level(st, p, atk)) && (!s.by || !s.by.bpLeAtk || bp(st, q, x) <= bp(st, p, atk)) && cardOk(st, q, x, fx, s.by && (s.by.bpLeAtk || s.by.coresLeAtk) ? Object.assign({}, s.by, {bpLeAtk: undefined, coresLeAtk: undefined}) : s.by));  // by.lvLtAtk：アタックしているスピリットより低いLv（6期）
}
// 【チーム：A/B】の名前の一覧
const teamsOf = fa => [...((fa && fa.effect) || "").matchAll(/【チーム[:：]([^】]*)】/g)].flatMap(m => m[1].split(/[\/／]/)).filter(Boolean);
// 対象の条件（effects.js の parseDesc が作る f）にカードが合うか。fc はフィールドのカード（無ければ null）
function fieldColors(st, q, spOnly) {  // 部品 fieldColors：q のフィールドのスピリット（/ネクサス）の色の数（4期「色1色につき」）
  const set = new Set(); for (const x of st.players[q].field) { if (x.under === true) continue; const fa = face(x.no, x.side || "A"); if (spOnly && !isSpK(fa.kind)) continue; for (const ch of attrOf(st, q, x, fa)) if (COLORS.includes(ch)) set.add(ch); } return set.size;
}
const KOU_KW = /《(?:神|超|超雷|檀黎斗神)?煌臨[:：][^》]/;  // 《煌臨》を持つ＝自分の《煌臨：条件》がある。「《煌臨》を持つ〜」「《煌臨：》の条件」などの言及は数えない（9期 担当 K・2026-12-24 ユーザー指摘）
function cardOk(st, q, fc, fa, f, noBp = false) {
  if (f.anyOf) return f.anyOf.some(g => cardOk(st, q, fc, fa, g, noBp));
  if (f.isContractEarly && !isContract(fa)) return false;
  if (f.chgW8) return changeTgtOkW8(st, q, fc, fa, f.chgW8);  // 絞り chgW8：【チェンジ】で入れ替えられる自分のスピリット（9期 W8）
  if (fa && (fa.kind === "ultimate" ? fc && !f.ult && !f.spu && !f.anyK : f.ult)) return false;  // 6期：場のアルティメットは「スピリット」の効果を受けない。部品 f.ult：アルティメットだけ・f.spu：スピリットかアルティメット・f.anyK：種類を問わない
  if (fa && fa.brave && !fc && !f.brave && !f.braveOk) return false;  // 手札・トラッシュの「スピリットカード」にブレイヴカードは入らない（3期）
  if (f.brave && !(fa && fa.brave)) return false;
  if (f.notBraveW1 && fa && fa.brave) return false;  // 9期 W1 絞り notBraveW1：ブレイヴカードではない（SD39-012『このスピリットの召喚時』）
  if (f.braveFam && !(fc && [fc.brv, fc.brv2].filter(Boolean).some(b => (braveFace(b).families || []).some(x => f.braveFam.includes(x))))) return false;  // 絞り braveFam：その系統を持つブレイヴと合体している（5期 BS23-082）
  if (f.hasSBurst && !(fa && (fa.abilities || []).some(x => x.sburst))) return false;  // 絞り hasSBurst：Ｓバースト効果を持つ（7期 BS32-CP01）
  if (f.burstEv && !(fa.abilities || []).some(a => a.burst && a.ev && a.ev.ev === f.burstEv)) return false;  // 絞り burstEv：バースト条件がその出来事（10期 R BS47-XX01）
  if (f.hasBurst != null && !!(fa && hasBurst(fa)) !== f.hasBurst) return false;  // 部品 hasBurst：バースト効果を持つ（true）／持たない（false）（4期）  // 部品 brave：ブレイヴ（カード／スピリット状態）
  if (f.fused != null && !(fc && !!fc.brv === f.fused)) return false;
  if (f.braveColors && !(fc && bravesOf(fc).some(b => [...(braveFace(b).attributes || "")].some(ch => f.braveColors.includes(ch))))) return false;  // 絞り braveColors：その色のブレイヴと合体している（6期 BS29-003）
  if (f.braveSymNW2 != null && !(fc && bravesOf(fc).some(b => (braveFace(b).symbols || []).length === f.braveSymNW2))) return false;  // 絞り braveSymNW2：シンボルが N 個のブレイヴと合体している（9期 W2 BS42-092）
  if (f.braveNoSym && !(fc && bravesOf(fc).some(b => !(braveFace(b).symbols || []).length))) return false;  // 絞り braveNoSym：シンボルを持たないブレイヴと合体している（7期 BS36）
  if (f.braveFam && !(fc && bravesOf(fc).some(b => (braveFace(b).families || []).some(x => f.braveFam.includes(x))))) return false;  // 部品 braveFam：その系統を持つブレイヴと合体している（5期 BS22-067）
  if (f.braveNames && !(fc && bravesOf(fc).some(b => f.braveNames.includes(braveFace(b).name)))) return false;  // 部品 braveNames：その名前のブレイヴと合体している（6期 BSC16-023）
  if (f.braveKw && !(fc && bravesOf(fc).some(b => hasKwText(braveFace(b).effect, f.braveKw)))) return false;  // 部品 braveKw：その【キーワード】を持つブレイヴと合体している（6期 BS26-025）
  if (f.braveNoSumm && !(fc && bravesOf(fc).some(b => !/(?:ブレイヴの|この?(?:スピリット|ブレイヴ|アルティメット)の)?召喚時』|『このブレイヴの召喚時|『召喚時』/.test(braveFace(b).effect || "")))) return false;  // 部品 braveNoSumm：『召喚時』効果を持たないブレイヴと合体している（6期 BS26-X08）
  if (f.braveFamNot && !(fc && bravesOf(fc).some(b => !(braveFace(b).families || []).some(x => f.braveFamNot.includes(x))))) return false;  // 部品 braveFamNot：その系統を持たないブレイヴと合体している（5期 BS22-068）
  if (f.soulPaid && !(fc && st && st.soulPaid && st.soulPaid[fc.uid])) return false;  // 絞り soulPaid：召喚コストにソウルコアを使用した（7期）
  if (f.afterTenkai && !(fc && fc.side === "B")) return false;  // 絞り afterTenkai：転醒後（B面）の（7期）
  if (f.hasAccel && !(fa.abilities || []).some(x => x.accel)) return false;
  if (f.hasChangeW8 && !(fa.abilities || []).some(x => x.change)) return false;  // 絞り hasChangeW8：【チェンジ】を持つ（9期 W8）  // 絞り hasAccel：【アクセル】を持つ（7期）
  if (f.kouHasF && !(fc && (fc.kou || []).filter(k => cardOk(st, q, null, face(k.no, k.side || "A"), f.kouHasF, true)).length >= (f.kouHasMin || 1))) return false;  // 絞り kouHasF（9期 担当 K）：煌臨元に kouHasF のカードが（kouHasMin 枚以上）ある
  if (f.hasKou && !(fc && (fc.kou || []).length)) return false;  // 部品 hasKou：煌臨元カードが下にある（《煌臨：煌臨中》）
  if (f.hasUnder && !(fc && (fc.under || []).length)) return false;  if (f.underMin && !(fc && (fc.under || []).length >= f.underMin)) return false;  // 部品 underMin：下のカードが n 枚以上（6期 BS27-015）  // 部品 hasUnder：カードが下にある（6期）  // 部品 fused：合体スピリット（true）／合体していない（false）
  if (f.orNexus) { if (fa.kind === "nexus") return !((f.color && !attrOf(st, q, fc, fa).includes(f.color)) || (f.colorIn && !f.colorIn.some(c => attrOf(st, q, fc, fa).includes(c))));  // ネクサスでも色の絞りは見る（SD16-008：青のネクサス。2026-12-15）
     f = Object.assign({}, f); delete f.orNexus; if (!f.origNexus) return false; }
  if (f.origNexus && !(fc && hasFx(fc, "asSpirit"))) return false;  // 「本来はネクサスの」：ネクサスをスピリットとして扱う効果（未対応）の間だけ
  if (f.buffed && !(fc && ((fc.bp_mod || 0) > 0 || (fc.bp_battle || 0) > 0 || (fc.bp_step || 0) > 0))) return false;
  if (f.via && !(fc && fc.via === f.via)) return false;
  if (f.byFx && !(fc && fc.byFx)) return false;  // 絞り byFx：効果で召喚された（8期 BSC28「効果で召喚されたとき」）
  if (f.fromHand && !(fc && fc.fromHand)) return false;  // 部品：手札から召喚された（3期）
  if (f.kindIs && fa.kind !== f.kindIs) return false;  // 部品：カードの種類（3期）
  if (f.symNW1 != null && !(fc && st && st.players && symsOf(fc, st).length === f.symNW1)) return false;  // 9期 W1 絞り symNW1：シンボルがちょうど n 個（BS41-CP03「シンボル1つの自分のスピリット」）
  if (f.attackingW1 && !(fc && st && st.battle && !st.battle.ended && st.battle.attacker === fc.uid)) return false;  // 9期 W1 絞り attackingW1：アタックしている（BS41-093）
  if (f.costTop9W3 && !costTop9W3(st, q, fc)) return false;
  if (f.bpMaxNB9W3 != null && !(fc && st && bp(st, q, fc) - (noBraveBp(st, q) ? 0 : bravesOf(fc).reduce((t, b) => t + (braveFace(b).braveBp || 0), 0)) <= f.bpMaxNB9W3)) return false;  // 9期 W3：ブレイヴの「BP+」を無視して BP N 以下（BS43-RV X01）
  if (f.flashMagicK2 && !flashMagicAbK2(fa)) return false;  // 9期 K2 絞り flashMagicK2：フラッシュ効果を持つマジックカード（マジックカードとしても扱うスピリットカードのフラッシュも。公式Q&A BS43-057）
  if (f.asMagic9W3 && !(fa.abilities || []).some(ab => ab.asMagic)) return false;  // 9期 W3：マジックカードとしても扱うスピリットカード（BS43-051）  // 9期 W3：持ち主のスピリットで最もコストが高い  // 部品：カードの種類（3期）
  if (f.blockingAtk) { const b = st.battle, at = b && fc && b.blocker === fc.uid && st.players[b.player].field.find(x => x.uid === b.attacker); if (!at || !cardOk(st, b.player, at, face(at.no, at.side), f.blockingAtk, true)) return false; }
  if (f.hasDup && (!fc || !st || !st.players[q].field.some(x => x !== fc && isSpK(face(x.no, x.side).kind) && face(x.no, x.side).name === fa.name))) return false;  // 部品 hasDup（4期 BS17-074）：同じカード名のスピリットがほかにもいる
  if (f.dupName) { if (!fc || !st) return false; const same = st.players[q].field.filter(x => isSpK(face(x.no, x.side).kind) && face(x.no, x.side).name === fa.name); const keep = same.slice().sort((a, b) => bp(st, q, a) - bp(st, q, b))[0]; if (!keep || keep === fc) return false; }  // 部品：同じカード名のうちBPがいちばん低い1体を除く（残す1体・推定）
  if (f.souryouTurn && !(fc && fc.via === "souryou" && fc.viaTurn === st.turn)) return false;
  if (f.exSym && !(fa.symbols || []).some(x => x.endsWith("EX"))) return false;
  if (f.state && (!fc || (f.state === "up") !== (fc.state === "up"))) return false;
  if (f.heavy && !(fc && fc.state === "heavy")) return false;  // 絞り heavy：重疲労状態（7期 BS41）
  if (f.notNames && f.notNames.includes(fa.name)) return false;
  if (f.nameHasNotW4 && fa.name.includes(f.nameHasNotW4)) return false;  // 10期 W4：カード名に〜を含まない（CB08-X01）
  if (f.costMaxNoBrvW4 != null && (fa.cost || 0) > f.costMaxNoBrvW4) return false;  // 10期 W4 絞り costMaxNoBrvW4：ブレイヴのコストを無視して（カードのコストで）N以下（CB07-042）
  if (f.noKou && fc && (fc.kou || []).length) return false;  // 絞り noKou：煌臨中ではない（7期 BS42-043）  // 絞り notNames：「カード名：「X」以外の」（7期 BS42-055）
  if (f.song && !/タイプ：歌/.test(fa.effect || "")) return false;  // 絞り song：【タイプ：歌】を持つ（7期 BSC23）
  if (f.teamIn && !teamsOf(fa).some(t => f.teamIn.includes(t)) && !/すべてのチームを持つ/.test(fa.effect || "")) return false;  // 絞り teamIn：【チーム：X】が同じ（sameTeam／sameTeamEv を置き換えたもの。7期 BSC23）
  if (f.battling && !(fc && st && st.battle && (st.battle.attacker === fc.uid || st.battle.blocker === fc.uid))) return false;
  if (f.battleFoeF) { const b = st && st.battle; if (!(fc && b && (b.attacker === fc.uid || b.blocker === fc.uid))) return false; const u = b.attacker === fc.uid ? b.blocker : b.attacker; let at = null; try { at = u && find(st, u); } catch (e) {} if (!at || !cardOk(st, at[0], at[2], face(at[2].no, at[2].side || "A"), f.battleFoeF, noBp)) return false; }  // 部品 battleFoeF：f に合うスピリットとバトルしている（7期 BS40-081）  // 部品 battling：バトルしている（5期 BS21-069・BS20-025）
  if (f.marked && !(fc && fc.marks && fc.marks[f.marked] === st.turn)) return false;
  if (f.unmarked && fc && fc.marks && fc.marks[f.unmarked] === st.turn) return false;  // 部品 unmarked：その印が付いていない（3期 冥王神龍クロノ・ハデス「指定されなかったスピリットすべて」）  // 部品：このターン mark の印が付いた（【暴風】で疲労した など）
  if (!noBp && f.bpMax != null && !(fc && (f.noBrvBpW7 ? bpNoBrvW7(st, q, fc) : bp(st, q, fc) - (f.bpNoBraveW5 ? braveBpW5(st, q, fc) : 0)) <= f.bpMax)) return false;  // noBrvBpW7（9期 W7 CB02-066）・bpNoBraveW5（9期 W5 SD40-002）：ブレイヴの「BP+」を除いた BP で比べる（同じ意味の2つ。統合のとき両方残した）
  if (!noBp && f.bpMaxSp != null && !(fc && bp(st, q, fc) <= (fa.kind === "ultimate" ? f.bpMaxUlt : f.bpMaxSp))) return false;  // 部品 bpMaxSp・bpMaxUlt：「BP N以下の相手のスピリット/BP M以下の相手のアルティメット」（7期 BS46-012）
  if (!noBp && f.bpMin != null && !(fc && bp(st, q, fc) >= f.bpMin)) return false;
  const cplus = fc ? fxOf(fc, "costPlus").reduce((a, x) => a + (x.v || 0), 0) + (fc.brv && st && st.players && ruleFlags(st, q, "braveCost0").length ? 0 : bravesOf(fc).reduce((t, b) => t + (f.changeW5 && braveChange0W5(b) ? 0 : braveCost(b, fc)), 0)) + (st && st.players && st.players[q] && st.players[q].field.includes(fc) ? stateVal(st, q, fc, "costPlus") : 0) : 0;  // 常時の costPlus（3期 グランシャリオ「『自分のアタックステップ』コスト+3」）  // 合体中はブレイヴのコストを足す  // 部品 costPlus：このターン中コスト+N（2期 グロウアップ）
  const costs0 = fc && st ? [fc.bAs ? fc.bAs.cost : fa.cost].concat(fc.brv && !costAlsoDepth ? (() => { costAlsoDepth++; try { return groupFlags(st, q, fc, "costAlso").map(g => g.v); } catch (e) { return []; } finally { costAlsoDepth--; } })() : [], fa.kind === "spirit" ? (st.turnRules || []).filter(r => r.turn === st.turn && r.k === "costAlso" && r.p === q).map(r => r.v) : [],
    fa.kind === "spirit" && st.players[q] && !st.players[q].field.includes(fc) ? ruleFlags(st, q, "deadCostAlso").flatMap(r => r.v) : []) : [f._trash && fa.trashCost != null ? fa.trashCost : fa.cost];  // deadCostAlso：破壊された自分のスピリットを「コストN/Mとしても扱う」（3期 冥府の墓守ゲイズ）  // 1期 道化師クラン「コスト2のスピリットとしても扱う」
  const tplus = fc && st && f.tenshouOf ? tenshouPlus(st, q, fc, face(...f.tenshouOf)) : 0;  // 部品 tenshouCost：【転召】の対象として見るときだけコスト+N
  if (f._trash && !fc && st && st.players && st.players[q]) for (const r of ruleFlags(st, q, "trashCostSet")) if (cardOk(st, q, null, fa, r.f || {}, true)) costs0[0] = r.v;  // 部品 trashCostSet：トラッシュにある〜カードすべてをコストNとして扱う（7期）
  if (f._friend && !fc) { const t = (fa.abilities || []).flatMap(a => a.steps || []).find(x => x.k === "friendCost"); if (t) costs0.push(t.v); }  // W6(8期) friendCost（P16-25）
  if (st && st.players && st.players[q] && (fa.abilities || []).some(a => a.kind === "static" && (a.steps || []).some(t => t.op === "costmod" && t.setLife && t.anyZoneW1))) costs0[0] = st.players[q].cores.life + (st.players[q].soul === "life" ? 1 : 0);  // 9期 W1 costmod setLife の anyZoneW1：手札だけでなく、どこにあってもこのカードのコストを自分のライフと同じ数にする（BS41-CP04。推定：持ち主のライフ）
  const costs = costs0.map((c, i) => i === 0 ? c + cplus + tplus : c);
  if (f.costMax != null && !costs.some(c => c <= f.costMax)) return false;
  if (f.costMin != null && !costs.some(c => c >= f.costMin)) return false;  // 部品 costMin：コストN以上（4期 BS18-045）
  if (f.costMin != null && !costs.some(c => c >= f.costMin)) return false;
  if (f.costIn && !costs.some(c => f.costIn.includes(c))) return false;
  if (f.costNotIn && costs.some(c => f.costNotIn.includes(c))) return false;  // 部品 costNotIn：コストがそのどれでもない（5期 BS20-045）
  if (f.lv != null && !(fc && level(st, q, fc) === f.lv)) return false;
  if (f.lvIn && !(fc && f.lvIn.includes(level(st, q, fc)))) return false;
  if (f.cores != null && !(fc && totalCores(st, q, fc) === f.cores)) return false;
  if (f.coresMax != null && !(fc && totalCores(st, q, fc) <= f.coresMax)) return false;
  if (f.coresMin != null && !(fc && totalCores(st, q, fc) >= f.coresMin)) return false;
  if (f.fam && fc && st && famDepth === 0 && noFamNow(st, q, fc)) return false;  // 1期 暗礁海域：コア2個以下のスピリットは系統なし
  if (f.fam && !f.fam.some(x => (fa.families || []).includes(x) || !!(fc && fc.bAs && (fc.bAs.fams || []).includes(x))) && !(fc && st && famDepth === 0 && famAsOf(st, q, fc).some(x => f.fam.includes(x)))) return false;  // 初年度「系統：「武装」を与える」（famAsOf にクルークの famGive も入る）  // 初年度「系統：「武装」を与える」
  if (f.famAll && !f.famAll.every(x => (fa.families || []).includes(x))) return false;
  if (f.maxLv && !(fc && st && (() => { const lvs = levelsOf(fc).map(x => x[0]); return lvs.length && level(st, q, fc) >= Math.max(...lvs); })())) return false;  // 絞り maxLv：最高Lv（8期 W5 BSC25-032）
  if (f.notMaxLv && fc && st && (() => { const lvs = levelsOf(fc).map(x => x[0]); return lvs.length && level(st, q, fc) >= Math.max(...lvs); })()) return false;  // 部品：最高Lvではない（2期 スフィン・クロス）
  if (f.famNot && cardOk(st, q, fc, fa, {fam: f.famNot}, noBp)) return false;  // 部品：その系統を持たない（2期 キャバルリー「戦騎を持つスピリット以外」）
  if (f.famOtherW1) { const fs = (fc && st ? famsOf(st, q, fc, fa) : (fa.families || [])).filter(x => x); if (fs.length && fs.every(x => x === f.famOtherW1)) return false; }  // 9期 W1 絞り famOtherW1：系統：「v」以外（v 以外の系統も持つ・系統が無いものも含む。公式 Q24218：「武装・機人」は「武装」以外。SD39-012）
  if (f.kw && !hasKwText(fa.effect, f.kw) && !new RegExp("【チーム：[^】]*" + f.kw).test(fa.effect || "") && !kwGranted(st, q, fc, f.kw)) return false;
  if (f.god && !isGod(fa)) return false;
  if (f.notGod && isGod(fa)) return false;
  if (f.accelOnlyW1 && !(fa.abilities || []).every(a => a.asMagic || (a.line || "").includes("【アクセル】"))) return false;  // 10期 W1 絞り accelOnlyW1：【アクセル】以外の効果を持たない（BS46-060）
  if (f._trash && (f.costMax != null || f.costMin != null || f.costIn)) { const tc = (fa.abilities || []).flatMap(a => a.steps || []).find(t => t.k === "trashCostW1"); if (tc) return cardOk(st, q, fc, Object.assign({}, fa, {cost: tc.v, abilities: []}), f, noBp); }  // 10期 W1 trashCostW1：トラッシュにあるこのカードはコストv（BS45-018）  // 10期 W1 絞り notGod：創界神ネクサスでない
  if (f.uidIn && !(fc && f.uidIn.includes(fc.uid))) return false;  // 10期 W1 絞り uidIn：指定したカードだけ
  if (f.kwHas && !new RegExp("【[^】]*" + f.kwHas).test(fa.effect || "")) return false;  // 部品 kwHas（7期「効果名に「神速」と入っている効果を持つ」）
  if (f.costLeLastBurst) { const lb = st && st.lastBurst; if (!lb || (fa.cost || 0) > (face(lb.no).cost || 0)) return false; }  // 部品 costLeLastBurst（7期 BS38-044）
  if (f.braveFam && fc && !bravesOf(fc).some(b => (braveFace(b).families || []).some(x => [].concat(f.braveFam).includes(x)))) return false;  // 部品 braveFam（合体しているブレイヴの系統。7期 異魔神）
  if (f.kwKou && !(f.kwKou === "煌臨" ? KOU_KW : new RegExp("《" + f.kwKou + "[:：][^》]")).test(fa.effect || "")) return false;  // 9期 担当 K：《神煌臨》《檀黎斗神煌臨》《超煌臨》も《煌臨》を持つ（公式Q&A P17-12。超は推定。契約煌臨は未確認なので入れない）  // 部品 kwKou（7期「《煌臨》を持つ」）  // 部品 god：「創界神ネクサス」だけ（7期。ふつうのネクサスは除く）
  if (f.color && !attrOf(st, q, fc, fa).includes(f.color)) return false;
  if (f.nColors && [...new Set([...attrOf(st, q, fc, fa)].filter(ch => "赤紫緑白黄青".includes(ch)))].length !== f.nColors) return false;  // 部品 nColors（7期 BSC33-001「黄1色の」）：ちょうどN色
  if (f.blockedByF) { const b = st.battle, bl = b && fc && b.attacker === fc.uid && b.blocker && st.players[other(b.player)].field.find(x => x.uid === b.blocker); if (!bl || !cardOk(st, other(b.player), bl, face(bl.no, bl.side), f.blockedByF, true)) return false; }  // 初年度
  if (f.killFam || f.killBpLt) { const K = st.lastBpKill; if (!K || !fc) return false;  // 部品 killFam・killBpLt：BP比べで破壊したスピリットと同じ系統を持つ／それよりBPが低い（3期）
    if (f.killFam) { const fams = face(K.lose.no, K.lose.side).families || []; if (!famsOf(st, q, fc, fa).some(x => fams.includes(x))) return false; }
    if (f.killBpLt && !(bp(st, q, fc) < K.lose.bp)) return false; }
  if (f.killLv || f.killBp || f.winColor) { const K = st.lastBpKill; if (!K || !fc) return false;  // 初年度：BP比べで破壊した／されたスピリットと同じ Lv・BP・色
    if (f.killLv && level(st, q, fc) !== K.lose.lv) return false;
    if (f.killBp && bp(st, q, fc) !== K.lose.bp) return false;
    if (f.winColor && !(K.win && [...K.win.attr].some(c => attrOf(st, q, fc, fa).includes(c)))) return false; }
  if (f.colorIn && !f.colorIn.some(c => attrOf(st, q, fc, fa).includes(c))) return false;
  if (f.colorNot && attrOf(st, q, fc, fa).includes(f.colorNot)) return false;
  if (f.notUids && fc && f.notUids.includes(fc.uid)) return false;
  if (f.uids && (!fc || !f.uids.includes(fc.uid))) return false;  // その uid のカードだけ（10期 W2 immuneT2）
  if (f.hasUtrig && !fa.abilities.some(a => a.steps && a.steps.some(t => t.op === "utrig"))) return false;  // 絞り hasUtrig：【Uトリガー】を持つ
  if (f.notColors && f.notColors.some(c => attrOf(st, q, fc, fa).includes(c))) return false;
  if (f.kwNot && (hasKwText(fa.effect, f.kwNot) || kwGranted(st, q, fc, f.kwNot))) return false;
  if (f.noKourinKw && KOU_KW.test(fa.effect || "")) return false;  // 部品 noKourinKw：《煌臨》を持たない（7期 BS43-039）  // 部品 kwNot：【X】を持たない
  if (f.kwIn && !f.kwIn.some(k => hasKwText(fa.effect, k) || new RegExp("【チーム：[^】]*" + k).test(fa.effect || "") || kwGranted(st, q, fc, k))) return false;  // 【チーム：A/B】も【A】を持つ（kw と同じ）
  if (f.costNot != null && !costs.some(c => c !== f.costNot)) return false;
  if (f.costLeAtk) { const b = st.battle, at = b && st.players[b.player].field.find(x => x.uid === b.attacker); if (!at || !costs.some(c => c <= face(at.no, at.side).cost)) return false; }  // 部品：アタックしているスピリットのコスト以下
  if (f.lvMax != null && !(fc && level(st, q, fc) <= f.lvMax)) return false;
  if (f.lvMin != null && !(fc && level(st, q, fc) >= f.lvMin)) return false;
  if (f.nameIn && !f.nameIn.some(x => fa.name.includes(x))) return false;
  if (f.nameExact && fa.name !== f.nameExact) return false;  // 部品 nameExact：名前がちょうどその名前（7期 BS35-039。[A] と [A -別の形-] を分ける）
  if (f.nameHas && fc && !fa.name.includes(f.nameHas) && (fa.abilities || []).some(a => a.kind === "static" && (a.steps || []).some(t => t.op === "flag" && t.k === "nameAs" && t.tgt === "self" && t.anyZone && String(t.v).includes(f.nameHas)))) { /* 9期 W6：フィールドのこのカードも「このスピリット/スピリットカードはカード名：「X」としても扱う」（anyZone の nameAs）を見る */ } else
  if (f.nameHas && !fc && (fa.abilities || []).some(a => (a.zone === "trash" || (a.steps || []).some(t => t.anyZone)) && (a.steps || []).some(t => t.k === "nameAs" && String(t.v).includes(f.nameHas)))) { /* 部品 nameAs zone trash：トラッシュにあるこのカードは[X]として扱う（4期 BS15-052。推定：手札・トラッシュで名前を見るときに効く） */ } else
  if (f.nameHas && !fa.name.includes(f.nameHas) && !(fc && st && (groupFlags(st, q, fc, "nameAs").some(s => s.v.includes(f.nameHas)) || fxOf(fc, "nameAs").some(x => x.v.includes(f.nameHas)) || selfNamed(st, q, fc).some(v => v.includes(f.nameHas))))) return false;  // selfNamed：自分だけに効く常時の nameAs（Lv条件つき。BS45-014 魔界騎士デスペルト Lv2・2026-12-25）  // 初年度「カード名に「アルカナ」が入っているものとして扱う」
  if (f.hasTrig && !(fa.abilities || []).some(a => a.kind === "trigger" && (a.trig || []).includes(f.hasTrig))) return false;  // 絞り hasTrig：その誘発（destroyed_by_op など）の効果を持つ
  if (f.topLv && !(fc && st && level(st, q, fc) >= Math.max(...(levelsOf(fc) || [[1]]).map(l => l[0])))) return false;  // 絞り topLv：最高Lv
  if (f.bpMaxNoBraveW4 != null && fc && st && bpNoBraveW4(st, q, fc) > f.bpMaxNoBraveW4) return false;  // 絞り bpMaxNoBraveW4（9期 W4 BSC31-008）：ブレイヴの「BP+」を無視して、BP がこの値以下
  if (f.names && !f.names.some(n => fa.name.includes(n) || (!fc && trashNameOf(fa) === n) || (fc && st && (groupFlags(st, q, fc, "nameAs").some(s => String(s.v).includes(n)) || fxOf(fc, "nameAs").some(x => String(x.v).includes(n)) || selfNameAsW4(st, q, fc).some(v => v.includes(n)))))) return false;  // nameAs も見る（9期 W4 BSC31-040「カード名：「A」か「B」としても扱う」）  // 部品 trashName：トラッシュでは別の名前として扱う（3期 蒼天大聖モンゴクウ・推定：手札・トラッシュのカードに当てる）
  if (f.vanilla && (fa.effect || "").trim() && (fa.effect || "").trim() !== "-" && !(fc && (hasFx(fc, "vanillaAs") || (st && st.players && st.players[q] && st.players[q].field.includes(fc) && hasState(st, q, fc, "vanillaAs"))))) return false;  // 常時の vanillaAs も（3期 黒獣王ケフェウス）  // 1期 スイッチヒッター「効果の記述を持たないスピリットとしても扱う」
  if (f.hasLv != null && !(fa.levels || []).some(x => x[0] === f.hasLv)) return false;
  if (f.notVanilla && !((fa.effect || "").trim() && (fa.effect || "").trim() !== "-")) return false;
  if (f.keishou && !hasKeishou(fa)) return false;
  if (f.notName && fa.name === f.notName) return false;
  if (f.nameNotHasW5 && (fa.name || "").includes(f.nameNotHasW5)) return false;  // 絞り nameNotHasW5（9期 W5 SD41-X02）：カード名に〜を含まない
  if (f.refreshedW10 && !(fc && fc.refreshedW10 === st.turn)) return false;  // 絞り refreshedW10（10期 W3 CB06-029）：このターンのリフレッシュステップで回復した
  if (f.freeAnyW10 && !(fc && fc.freeSumW5)) return false;  // 絞り freeAnyW10（10期 W3 CB05-030）：コストを支払わずに召喚された（バースト効果も含む）
  if (f.bothColorsW10 && !f.bothColorsW10.every(c => attrOf(st, q, fc, fa).includes(c))) return false;  // 絞り bothColorsW10（10期 W3 CB05-057）：列挙した色をすべて持つ
  if (f.freeNoBurstW5 && !(fc && fc.freeSumW5 === true)) return false;  // 絞り freeNoBurstW5（9期 W5 SD44-008・CP02）：バースト効果以外の効果でコストを支払わずに召喚された
  if (f.noNameHas && fa.name.includes(f.noNameHas)) return false;  // 絞り noNameHas：カード名に〜が入っていない（7期 W4 BS31-094）
  if (f.summonTrig && !(fa.abilities || []).some(a => a.kind === "trigger" && (a.trig || []).includes("summon"))) return false;  // 絞り summonTrig：『召喚時』効果を持つ（7期 W4 BS32-048）
  if (f.noSoul && fc && st.players[q].soul === fc.uid) return false;
  if (f.soul && !(fc && st.players[q].soul === fc.uid)) return false;
  if (f.text && !(fa.effect || "").includes(f.text)) return false;
  if (f.textRe && !new RegExp(f.textRe).test(fa.effect || "")) return false;
  if (f.symEq != null && !(fc ? symsOf(fc, st).length === f.symEq : (fa.symbols || []).length === f.symEq)) return false;
  if (f.noTrig && fa.abilities.some(a => a.kind === "trigger" && (a.trig || []).includes(f.noTrig))) return false;  // 絞り noTrig：その誘発効果を持たない（5期）
  if (f.hasTrig && !fa.abilities.some(a => a.kind === "trigger" && (a.trig || []).includes(f.hasTrig))) return false;  // 部品 hasTrig：その誘発効果（destroyed＝『破壊時』など）を持つ（2期 ブラックリチュアル）
  if (f.blockingSelf && !(fc && st.battle && st.battle.blocker === fc.uid)) return false;
  if (f.costEqBlocker) { const b = st.battle, bq = b && other(b.player), bl = b && b.blocker && st.players[bq].field.find(x => x.uid === b.blocker); if (!bl || !fc || fc.uid === bl.uid || !costs.includes(face(bl.no, bl.side).cost)) return false; }  // 部品：ブロックしたスピリットと同じコストの、ほかのスピリット（2期 計画された場外乱闘）
  if (f.notHeavy && fc && fc.state === "heavy") return false;
  if (f.lvLeAtk) { const b = st.battle, at = b && st.players[b.player].field.find(x => x.uid === b.attacker); if (!at || !fc || level(st, q, fc) > level(st, b.player, at)) return false; }  // 部品：アタックしているスピリットと同じ Lv 以下（2期 天の城門）
  if (f.colorsMin && new Set([...attrOf(st, q, fc, fa)].filter(c => "赤紫緑白黄青".includes(c))).size < f.colorsMin) return false;  // 部品 colorsMin：色をN色以上持つ（7期 SD32-004）
  if (f.viaTrash && !(fc && fc.viaTrash)) return false;  // 部品 viaTrash：トラッシュから召喚された（7期 BSC20-005）
  if (f.redColorsMin && new Set(fa.reduction || []).size < f.redColorsMin) return false;  // 部品：軽減シンボルをN色以上持つ（2期 角竜人ドラケン）
  if (f.costEqAttacker) { const b = st.battle, at = b && st.players[b.player].field.find(x => x.uid === b.attacker); if (!at || !costs.includes(face(at.no, at.side).cost)) return false; }  // 部品：アタックしているスピリットと同じコスト（2期 ミザール）
  if (f.costEqMilled && !(st.milledCosts || []).some(x => costs.includes(x))) return false;  // 部品：直前に破棄したカードと同じコスト（2期 ドラゴニックハウル）
  if (f.exColor && !(fc ? symsOf(fc, st) : fa.symbols || []).some(x => x === f.exColor + "EX")) return false;
  const b = st.battle;
  if (f.notBattling && b && fc && (b.attacker === fc.uid || b.blocker === fc.uid)) return false;  // 絞り notBattling：バトルしていない（6期 CP14-X12）
  if (f.battle) { const at = b && fc && b.attacker === fc.uid, bl = b && fc && b.blocker === fc.uid;
    if (!(f.battle === "アタック" ? at : f.battle === "ブロック" ? bl : at || bl)) return false; }
  if (f.foeF) { const fu = b && fc && !b.ended ? (b.attacker === fc.uid ? b.blocker : b.blocker === fc.uid ? b.attacker : null) : null; let at = null; try { at = fu && cardAt(st, fu); } catch (e) {} if (!at || at[1] !== "field" || !cardOk(st, at[0], at[2], face(at[2].no, at[2].side || "A"), f.foeF, true)) return false; }  // 部品 foeF（4期 BS17-014）：バトルしている相手のスピリットが f に合う
  if (f.notBattle && b && fc && ((f.notBattle !== "ブロック" && b.attacker === fc.uid) || (f.notBattle !== "アタック" && b.blocker === fc.uid))) return false;
  if (f.symMin != null && (fc ? symsOf(fc, st) : fa.symbols || []).length < f.symMin) return false;
  if (f.symMax != null && (fc ? symsOf(fc, st) : fa.symbols || []).length > f.symMax) return false;  // 部品 symMax：シンボルNつ以下（7期 BS46-014）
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
  if (bravesOf(fc).some(b => fusedAbs(b).some(a => hasKwText(a.line || "", kw)))) return true;  // 合体中のブレイヴの《合体時》キーワード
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
let whiteDepth = 0, sameDepth = 0;
function allWhiteOn(st, p) { if (!st || whiteDepth) return false; whiteDepth++; try { return ruleFlags(st, p, "allWhite").length > 0; } catch (e) { return false; } finally { whiteDepth--; } }  // W5 allWhite（tgt rule）：お互いのスピリット/アルティメット/ネクサスの色とシンボルは白
function sameAsSrc(st, p, fc) {  // W5 sameAs（tgt all）：Lv・BP・シンボルを、この効果を持つスピリットと同じにする（BS34-039）
  if (!st || sameDepth || !isSpK(face(fc.no, fc.side).kind)) return null;
  sameDepth++; try { for (const c of st.players[p].field) { if (c === fc) continue; for (const [s] of staticActive(st, p, c)) if (s.op === "flag" && s.k === "sameAs" && cardOk(st, p, fc, face(fc.no, fc.side), s.f || {}, true)) return c; } return null; } finally { sameDepth--; }
}
function symsOf(fc, st) {
  if (st && !sameDepth) { const q = ["p1", "p2"].find(x => st.players[x].field.includes(fc)); const src = q && sameAsSrc(st, q, fc); if (src) return symsOf(src, st); }
  const out0 = symsOf0(fc, st);
  if (st && allWhiteOn(st, ["p1", "p2"].find(x => st.players[x].field.includes(fc)) || st.active)) return out0.map(y => y.replace(/[赤紫緑黄青]+|[赤紫緑白黄青]{2,}/g, "白"));
  return out0;
}
function symsOf0(fc, st) {
  const f = face(fc.no, fc.side), out = ["spirit", "nexus", "token", "ultimate"].includes(f.kind) ? f.symbols.slice() : [];
  if (f.kind === "nexus" && st && st.players && !symDepth) { symDepth++; try { const own = ["p1", "p2"].find(x => st.players[x].field.includes(fc)); if (own) {
    if (ruleFlags(st, own, "nxSym0W1").some(r => !r.godOnly || isGod(f))) return [];  // 10期 W1 決まり nxSym0W1（who op）：相手の（godOnly：創界神）ネクサスのシンボルは0（BS46-005・056）
    for (const r of ruleFlags(st, own, "nxSymAddW1")) if (cardOk(st, own, fc, f, r.f || {}, true)) for (let i = 0; i < out.length; i++) if (!out[i].includes(r.v)) out[i] += r.v;  // 10期 W1 nxSymAddW1：f のネクサスのシンボルは v としても扱う（BS46-X09・X12）
  } } catch (e) {} finally { symDepth--; } }
  out.push(...(fc.extra_symbols || []));
  let imaW1 = false; if (st && st.players && !symDepth) { symDepth++; try { imaW1 = ruleFlags(st, "p1", "imaSym0W1").length > 0; } catch (e) {} finally { symDepth--; } }  // 9期 W1 決まり imaSym0W1（who both）：異魔神ブレイヴ（系統：「異魔神」を持つブレイヴ）のシンボルは0（BS41-081。推定：数えている途中の入れ子では見ない）
  const imaB = b => imaW1 && (braveFace(b).families || []).includes("異魔神");
  if (imaW1 && f.brave && (f.families || []).includes("異魔神")) out.length = 0;
  for (const b of bravesOf(fc)) if (!imaB(b)) out.push(...braveFace(b).symbols);  // 合体中はブレイヴのシンボルを足す
  if (st && st.players && st.battle && st.battle.attacker === fc.uid) for (const w of ["p1", "p2"]) if (st.players[w].field.includes(fc)) for (const h of temotoIma(st, w, fc)) out.push(...face(h.no).symbols);
  for (const x of fxOf(fc, "sym")) out.push(...x.v);
  // 常時効果の「このスピリットに緑シンボル1つを追加する」（『自分のターン』など期間つき。2026-12-08 ソーディッシュのシンボルが数えられていなかった）
  const p = st && !symDepth ? ["p1", "p2"].find(q => st.players[q].field.includes(fc)) : null;
  if (p) { symDepth++; try {
    for (const [s, k] of staticActive(st, p, fc)) if (s.op === "flag" && s.k === "sym" && s.tgt === "self") for (let i = 0; i < k; i++) out.push(...s.v);
    for (const s of groupFlags(st, p, fc, "sym")) out.push(...s.v);
    for (const [s] of staticActive(st, p, fc)) if (s.op === "flag" && s.k === "symPerBrave" && s.tgt === "self") {  // 部品 symPerBrave（6期 BS29-066）：シンボルを持たない自分のブレイヴ1つにつき
      let k = 0; for (const x of st.players[p].field) { if (face(x.no, x.side || "A").brave && !face(x.no, x.side || "A").symbols.length) k++; for (const b of bravesOf(x)) if (!braveFace(b).symbols.length) k++; }
      for (let i = 0; i < k; i++) out.push(...s.v); }
    for (const [s] of staticActive(st, p, fc)) if (s.op === "flag" && s.k === "symColorAs" && s.tgt === "self") for (let i = 0; i < out.length; i++) if (!/^極/.test(out[i])) out[i] += s.v;  // 部品 symColorAs：このスピリットのシンボルは v としても扱う（6期「色とシンボルは赤としても扱う」）
    const ua = ruleFlags(st, p, "ultSymAs").filter(s => !s.f || cardOk(st, p, fc, f, s.f, true)).map(s => s.v).join(""); if (ua) for (let i = 0; i < out.length; i++) if (out[i].includes("極")) out[i] += ua;  // 部品 ultSymAs：自分の究極シンボルすべてを v のシンボルとしても扱う（6期）
    for (const [s] of staticActive(st, p, fc)) if (s.op === "flag" && s.k === "symSet" && s.tgt === "self") { out.length = 0; out.push(...s.v); }  // 常時の symSet（2期 超時空重力炉「シンボルを白のシンボル3つにする」）
    { const g = groupFlags(st, p, fc, "symSet"); if (g.length) { out.length = 0; out.push(...g[g.length - 1].v); } }  // 「〜すべてのシンボルを、赤のシンボル3つにする」（tgt all。7期 BS33-XX01）
    if (groupFlags(st, p, fc, "symDup").length && out.length) out.push(out[0].replace("EX", ""));
    for (const x of fxOf(fc, "symPer9W3")) { const v = x.v || {}, q9 = other(p), k = st.players[q9].field.filter(y => ["spirit", "token", "ultimate"].includes(face(y.no, y.side).kind) && cardOk(st, q9, y, face(y.no, y.side), v.f || {}, false)).length; for (let i = 0; i < k; i++) out.push(v.c); }  // 9期 W3 symPer9W3：相手の f に合うスピリット/アルティメット1体につき（その時々の数。BSC30-X01）  // 「〜すべてのシンボルを、同じ色のシンボル2つにする」（2期 海底に眠りし古代都市・炎皇帝アグニフォン）
  } finally { symDepth--; } }
  const set = fxOf(fc, "symSet"); if (set.length) { out.length = 0; out.push(...set[set.length - 1].v); }
  for (const x of fxOf(fc, "symDup")) if (out.length) out.push(out[0].replace("EX", ""));
  for (const x of fxOf(fc, "symLose")) { const i = out.findIndex(y => y.includes(x.v)); if (i >= 0) out.splice(i, 1); }
  return out;
}
function fieldSymbols(st, p) {
  const out = [];
  for (const fc of st.players[p].field) for (const s of symsOf(fc, st)) out.push([s, fc.uid]);
  const nxW1 = levelDepth ? null : ruleFlags(st, p, "nxSymMineW1")[0];  // 10期 W1 nxSymMineW1：お互いの創界神以外のネクサスのシンボルを v として自分のシンボルに数える（BS45-085）
  if (nxW1) for (const w of [p, other(p)]) for (const fc of st.players[w].field) { const fa = face(fc.no, fc.side || "A"); if (fa.kind !== "nexus" || isGod(fa)) continue; if (w === p) for (let i = out.length - 1; i >= 0; i--) if (out[i][1] === fc.uid) out.splice(i, 1); for (const sy of symsOf(fc, st)) out.push([nxW1.v, fc.uid]); }
  for (const h of st.players[p].hand) if (h.temoto) { const fa = face(h.no, h.side || "A"); const saf = (fa.abilities || []).flatMap(ab => ab.steps || []).find(t => t.op === "flag" && t.k === "symAsField"); if (saf) for (const sy of fa.symbols || []) out.push([sy + (saf.v || ""), h.uid]); }  // symAsField の v：その色としても扱う（9期 W3 BS43-062）  // 部品 symAsField（7期 BS37-060）：手元のこのカードのシンボルもフィールドにあるものとして扱う
  return out;
}
function symColors(st, p) { const set = new Set(); for (const [sy] of fieldSymbols(st, p)) for (const ch of sy) if (COLORS.includes(ch)) set.add(ch); return set; }  // 部品 symColors：自分のシンボルの色の集合（7期）
function symbolMatches(sym, red) {
  const colors = [...sym].filter(ch => COLORS.includes(ch));
  if (red === "◇") return colors.length > 0;
  if (red === "神") return sym.startsWith("神");
  if (red === "極") return sym.includes("極");
  if (red.includes("極") && sym.includes("極")) return true;  // 「赤としても極としても」＝"赤極"（redAs の also。6期 BS25-064）
  return [...red].some(ch => colors.includes(ch));  // 「赤としても黄としても」＝"赤黄"（redAs の also。5期 BS22-071）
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
function minPayOf(no, side = "A") { let m = 0; try { for (const ab of face(no, side).abilities || []) for (const t of ab.steps || []) if (t.op === "flag" && t.k === "minPay") m = Math.max(m, t.v); } catch (e) {} return m; }  // 部品 minPay：このカードは v コスト以上支払わなければ召喚できない
function sumDiscardOf(no, side = "A") { try { for (const ab of face(no, side).abilities || []) for (const t of ab.steps || []) if (t.op === "flag" && t.k === "sumDiscard") return t; } catch (e) {} return null; }  // 部品 sumDiscard（5期 X13-12）：召喚するとき手札の type のカード v 枚を破棄しなければ召喚できない
function sumDiscardPool(st, p, no, side, except) { const sd = sumDiscardOf(no, side); if (!sd) return null; const pl = st.players[p];
  const okK = x => { const fx = face(x.no, x.side || "A"); return !sd.type || (sd.type === "brave" ? !!fx.brave : sd.type === "spirit" ? isSpK(fx.kind) && !fx.brave : fx.kind === sd.type); };
  return {sd, pool: pl.hand.filter(x => !except.includes(x.uid) && okK(x)).sort((x, y) => (face(x.no, x.side || "A").cost || 0) - (face(y.no, y.side || "A").cost || 0))}; }
const SD_KIND = {spirit: "スピリット", brave: "ブレイヴ", magic: "マジック"};
function sumDiscardDo(st, p, name, sp, pick) { const u = (pick || []).filter(x => sp.pool.some(y => y.uid === x)).slice(0, sp.sd.v); for (const x of sp.pool) { if (u.length >= sp.sd.v) break; if (!u.includes(x.uid)) u.push(x.uid); }
  handMove(st, p, u, "trash"); log(st, p, `${name}：手札の${SD_KIND[sp.sd.type] || ""}カード${u.length}枚を破棄して召喚`); }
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
  let fsy = fieldSymbols(st, p);
  for (const fc of st.players[p].field) for (const [s0] of staticActive(st, p, fc)) if (s0.op === "flag" && s0.k === "symSummonSet" && s0.tgt === "self" && cardOk(st, p, null, f, s0.f || {}, true)) fsy = fsy.filter(x => x[1] !== fc.uid).concat(s0.v.map(y => [y, fc.uid]));  // 部品 symSummonSet：f に合うカードを召喚するとき、このカードのシンボルを v にする（軽減に数える。BS30-068）
  for (const fc of st.players[p].field) for (const [s0] of staticActive(st, p, fc)) if (s0.op === "flag" && s0.k === "symSummonAddW1" && cardOk(st, p, null, f, s0.f || {}, true)) for (const h of st.players[p].field) if (h === fc || (s0.nm && face(h.no, h.side || "A").name.includes(s0.nm))) fsy = fsy.concat(s0.v.map(y => [y, h.uid]));  // 10期 W1 部品 symSummonAddW1：f に合うカードを召喚するとき、このカードと nm の名前の自分のカードにシンボル v を足す（BS44-079）
  if (isSpK(f.kind) && st.active === p && st.step === "main" && (f.name || "").includes("魔界")) for (const fc of st.players[p].field) for (const [s0] of staticActive(st, p, fc)) if (s0.op === "flag" && s0.k === "redSym2Early") fsy = fsy.filter(x => x[1] !== fc.uid).concat([["紫", fc.uid], ["紫", fc.uid]]);  // BS45-086
  let base = f.cost, syms = ex.concat(fsy.map(x => x[0])), extra = 0, redAll = false, plusRed = 0, once = false, altBottom = null, millN = 0, back = null, lifeP = null;
  for (const h of st.players[p].field) for (const [s] of staticActive(st, p, h)) if (s.op === "flag" && s.k === "wildSym" && cardOk(st, p, null, f, s.f || {})) { const mine = fsy.filter(x => x[1] === h.uid).map(x => x[0]); for (const y of mine) syms.splice(syms.indexOf(y), 1); for (let i = 0; i < s.v; i++) syms.push("赤紫緑白黄青"); }  // 部品 wildSym：f に合うカードを召喚するとき、このカードのシンボルを好きな色 v 個にする（8期 BSC29-014。推定：軽減の計算でだけ）
  for (const h of st.players[p].hand) if (h.temoto && h.uid !== opts.uid) { const fa = face(h.no, h.side || "A"); const sf4 = (fa.abilities || []).flatMap(ab => ab.steps || []).find(t => t.op === "flag" && t.k === "symTemotoForW4"); if (sf4 && cardOk(st, p, null, f, sf4.f || {}, true)) for (const sy of fa.symbols || []) syms.push(sy + (sf4.v || "")); }  // 10期 W4 状態 symTemotoForW4：f のカードを召喚するときだけ、手元のこのカードのシンボルを色 v としても扱い、フィールドにあるものとする（CB07-049）
  const muted = isSpK(f.kind) && ruleFlags(st, p, "muteHandTrashSp").length > 0;  // 手札/トラッシュから払うときのコスト変更も発揮されない（4期 BS18-052）
  for (const ab of muted ? [] : f.abilities) for (const s of ab.kind === "static" ? ab.steps : []) {
    if (s.op !== "costmod" || (s.c && !condOk(st, p, s.c, null)) || (s.onlyVia && opts.via !== s.onlyVia)) continue;
    if (s.fullRedSelf) { redAll = true; continue; }
    if (s.trashBack) { back = s.trashBack; continue; }  // 部品 costmod trashBack：トラッシュの f に合うカードを max 枚まで手札に戻して、1枚につきコスト-d（8期 W5 BSC26-018）
    if (s.millUpTo) { if (!s.temotoOnly || st.players[p].hand.some(h => h.no === no && h.temoto && (!opts.uid || h.uid === opts.uid))) millN = Math.max(millN, s.millUpTo); continue; }
    if (s.lifePay9W3) { lifeP = s.lifePay9W3; continue; }  // 9期 W3：召喚するとき、ライフのコア1個をトラッシュに置いてコスト-d（下で、払えないときだけ使う）  // W5：召喚するときデッキを上から n 枚まで破棄して、1枚につきコスト-1（7期 BS33-019）
    if (s.setLife) { base = st.players[p].cores.life + (st.players[p].soul === "life" ? 1 : 0); continue; }  // 部品 costmod setLife：手札にあるこのカードのコストを自分のライフと同じ数にする（6期 SD27-004）
    if (s.set != null) { if (s.once && ((st.used || {})[`${p}:${f.name}#cm`] === st.turn)) continue; base = s.set; once = once || s.once; if (s.altBottom) altBottom = s.altBottom; }
    if (s.perFieldW4) base -= s.perFieldW4 * (st.players.p1.field.length + st.players.p2.field.length + (st.players.p1.stay || []).length + (st.players.p2.stay || []).length);  // 10期 W4 costmod perFieldW4：お互いのフィールドのカード1枚につきコスト-N（CB08-XX01）
    if (s.perCount) base -= s.d * Math.floor((st.players[p].count || 0) / s.perCount);  // 部品 costmod perCount：自分のカウントNにつきコスト-d（7期 BS53-XX01）
    if (s.perTemoto) base -= s.d * st.players[p].hand.filter(h => h.temoto && cardOk(st, p, null, face(h.no, h.side || "A"), s.perTemoto, true)).length;  // 部品 costmod perTemoto：手元の〜カード1枚につきコスト-d（7期 BS37-071）
    if (s.per) { const k = selCands(st, p, {who: s.per.who, type: s.per.type, f: s.per.f}).length; base -= Math.min(s.max ?? 1e9, s.d * Math.floor(k / s.per.per)); }
    if (s.redAll) redAll = true;
    if (s.trashSym) for (const c of st.players[p].trash) { if (!s.kindW1 || face(c.no, c.side || "A").kind === s.kindW1) syms.push(...face(c.no, c.side || "A").symbols); }
    if (s.symFieldW1) for (const h of st.players[p].field) if (cardOk(st, p, h, face(h.no, h.side || "A"), s.symFieldW1, true)) syms.push(s.v);  // 10期 W1：召喚するとき、合う自分のスピリットにシンボル v を足す（BS45-X02）
    if (s.redPerOpReserve) plusRed += st.players[other(p)].cores.reserve;
  }
  for (const r of ruleFlags(st, p, "handCostSet")) if (cardOk(st, p, null, f, r.f || {}, true)) base = r.v === "life" ? st.players[p].cores.life + (st.players[p].soul === "life" ? 1 : 0) : r.v;  // 部品 handCostSet（6期）：自分の手札/手元の〜カードすべてをコストNにする（SD27-001・BS30-005。デッキの中のコストは見ない：推定）
  for (const r of ruleFlags(st, p, "handCostTemoto")) if (cardOk(st, p, null, f, r.f || {}, true)) base -= st.players[p].hand.filter(h => h.temoto).length;  // handCostTemoto：手元のカード1枚につきコスト-1（8期 BS38-037）
  if (isSpK(f.kind) && !f.abilities.some(ab => ab.kind === "static" && (ab.steps || []).some(t => t.op === "costmod" && t.trashSym)))  // 部品 trashSymPay（決まり）：手札の〜のスピリットカードはトラッシュのシンボルでも軽減できる（3期 明星きらめく花園）
    for (const c of st.players[p].field) if (staticActive(st, p, c).some(([s]) => s.op === "flag" && s.tgt === "rule" && s.k === "trashSymPay" && cardOk(st, p, null, f, (s.v || {}).f || {}))) { for (const t of st.players[p].trash) syms.push(...face(t.no, t.side || "A").symbols); break; }
  const q = other(p);
  if (isSpK(f.kind)) for (const c of st.players[p].field) for (const [s] of staticActive(st, p, c))  // 部品 paySym：本来のコストが min 以上のスピリットを召喚するときだけ、このスピリットにシンボルを足す（BS13-003 カメレオプス）
    if (s.op === "flag" && s.k === "paySym" && f.cost >= s.min && st.active === p && st.step === "main") syms.push(...s.v);
  if (isSpK(f.kind) || f.kind === "ultimate") for (const c of st.players[p].field) for (const [s] of staticActive(st, p, c)) {  // 6期【スピリットソウル】も summonSym（f.ult）
    if (s.op !== "flag" || s.k !== "summonSym" || !cardOk(st, p, null, f, s.f || {})) continue;
    if ((face(c.no, c.side || "A").abilities || []).some(a => a.kw === "スピリットソウル") && ["p1", "p2"].some(w => st.players[w].field.some(h => staticActive(st, w, h).some(([t]) => t.op === "flag" && t.k === "noSoulSym" && curCost(st, p, c) <= t.v)))) continue;  // 部品 noSoulSym（6期 BS29-070）：【スピリットソウル】を無いものとして扱う
    const k = s.tf ? st.players[p].field.filter(x => isSpK(face(x.no, x.side).kind) && cardOk(st, p, x, face(x.no, x.side), s.tf, true)).length : 1;
    for (let i = 0; i < k; i++) syms.push(s.v);
  }
  if (isSpK(f.kind)) for (const c of st.players[q].field) for (const [s] of staticActive(st, q, c))
    if (s.op === "flag" && s.k === "summonTax" && cardOk(st, p, null, f, s.f || {})) extra += s.v;
  // 初年度の常時効果：軽減シンボルを与える・コストを N にする・余分に支払う・軽減できない（tgt:"rule" の flag）
  let reds2 = reds, noRed = false;
  { const ra = f.abilities.find(ab => ab.kind === "static" && (ab.steps || []).some(t => t.k === "redAlso")); if (ra) { const v = ra.steps.find(t => t.k === "redAlso").v; reds2 = reds2.map(x => x.length === 1 ? x + v : x); } }  // 部品 redAlso：このカードの軽減シンボルは〜としても扱う（7期）
  const noRedUp = ruleFlags(st, p, "noRedUp").length > 0;  // 部品 noRedUp（常時 tgt rule）：スピリット/ネクサスの効果で手札のカードの軽減シンボルを増やせない（4期 BS18-047）
  for (const x of [p, q]) for (const c of st.players[x].field) for (const [s, kk] of staticActive(st, x, c)) {
    if (s.op !== "flag" || s.tgt !== "rule" || !["addRed", "costSet", "costTax", "noRed", "redAs", "redDrop", "costMinus9W3", "redSet9W3"].includes(s.k)) continue;
    const who = s.who || "me"; if ((who === "me" && x !== p) || (who === "op" && x === p)) continue;
    if (!typeOk(f.kind, s.type, s.f)) continue;
    if (!cardOk(st, p, null, f, s.f || {})) continue;
    if (s.k === "redDrop") reds2 = reds2.filter(r => [...r].some(ch => (s.keep || []).includes(ch)));  // 部品 redDrop（常時 tgt rule）：手札の〜の keep の色以外の軽減シンボルを無いものとして扱う（6期 BS29-069）
    else if (s.k === "redAs" && s.from) { let dn = false; reds2 = reds2.map(x => { if (dn || x !== s.from) return x; if (s.one) dn = true; return x + s.v; }); }  // redAs の from：その色の軽減シンボル（one なら1つだけ）を v としても扱う（6期 BS25-064）
    else if (s.k === "redAs") reds2 = reds2.map(x => s.also && x.length === 1 && COLORS.includes(x) ? x + s.v : s.v);  // 部品 redAs（常時 tgt rule）：手札の〜の軽減シンボルすべてを v として扱う（3期 導化姫ブラックスター）
    else if (s.k === "addRed") { if (!noRedUp) reds2 = reds2.concat([...s.v]); }
    else if (s.k === "costSet") base = s.v;
    else if (s.k === "costMinus9W3") base -= s.v;  // 9期 W3：手札の〜のカードのコストを-v（BS43-051）
    else if (s.k === "redSet9W3") reds2 = [...s.v];  // 9期 W3：手札の〜のカードの軽減シンボルを v にする（BS43-RV025）
    else if (s.k === "costTax") extra += s.vFieldColors ? fieldColors(st, p, false) : s.v * (s.mult ? kk : 1);  // vFieldColors：支払う側のフィールドの色1色につき+1（4期 BS15-068）
    else if (s.k === "noRed") noRed = true;
  }
  for (const r of st.turnRules || []) {  // 部品：このターン中だけのコストの決まり（ゴッドスピード「コストを4にする」など）
    if (r.turn !== st.turn || !["addRed", "costSet", "costTax", "noRed", "redAs"].includes(r.k) || !ruleWho(r, p)) continue;
    if (r.battle && !(st.battle && st.battle.attacker === r.battle)) continue;  // r.battle：そのバトルの間だけ（6期 BS30-047）
    if (r.k === "redAs") { if (typeOk(f.kind, r.type, r.f) && cardOk(st, p, null, f, r.f || {})) reds2 = reds2.map(() => r.v); continue; }  // 部品 redAs：このターン中、手札の〜の軽減シンボルすべてを v として扱う（3期 ヒノキ・ゴレム）
    if (!typeOk(f.kind, r.type, r.f)) continue;
    if (!cardOk(st, p, null, f, r.f || {})) continue;
    if (r.k === "addRed") { if (!noRedUp || (r.no && face(r.no, r.side || "A").kind === "magic")) reds2 = reds2.concat([...r.v]); } else if (r.k === "costSet") base = r.v === "life" ? st.players[p].cores.life : r.v; else if (r.k === "costTax") extra += r.v; else if (r.k === "noRed") noRed = true;  // costSet の v life：自分のライフと同じ数（2期 ビッグバンエナジー）
  }
  if ((st.turnRules || []).some(r => r.turn === st.turn && r.k === "fullRed" && r.p === p && isSpK(f.kind) && cardOk(st, p, null, f, r.f || {}))) redAll = true;
  // 部品 fullRed（6期 SD27-003）：軽減すべてを満たしたものとする
  if (opts.fullRed) redAll = true;  // 部品 summon fullRed（7期 BS31-061）
  const red = noRed ? 0 : redAll ? reds2.length : Math.min(reds2.length, maxMatch(syms, reds2) + plusRed);
  const out = [Math.max(0, Math.max(0, base) - red) + extra, red];
  if (f.kind === "nexus" && out[0] > 1 && st.players && ruleFlags(st, p, "nexusPay1W2").length) out[0] = 1;  // 部品 nexusPay1W2（turnRule）：このターン中、手札のネクサスカードは1コスト支払うことでコストを支払わずに配置できる（BS42-095。推定：払うのは1コスト）
  if (isSpK(f.kind) && !opts.noFree && st.prompt && st.prompt.kind === "flash" && ruleFlags(st, p, "shinsokuFree").length && (st.used || {})[`${p}:shinFree`] !== st.turn) {  // 部品 shinsokuFree（5期 BS19-087）：【神速】で召喚するとき、ターンに1回、コストを支払わずに召喚できる
    let fsa = null; try { fsa = flashSummonAb(st, p, {no, side, uid: opts.uid}); } catch (e) {}
    if (fsa && fsa.reserveOnly && ruleFlags(st, p, "shinsokuFree").some(r => cardOk(st, p, null, f, r.f || {}))) { out[0] = 0; out.shinFree = true; }
  }
  if (f.kind === "magic" && out[0] > 0 && !opts.noFree && st.prompt && st.prompt.kind === "flash" && ruleFlags(st, p, "magicFreeFlash").length && (st.used || {})[`${p}:magicFree`] !== st.turn) { out[0] = 0; out.magicFree = true; }  // 部品 magicFreeFlash（7期 W4 BS31-X05）：フラッシュで手札のマジック1枚をコストを支払わずに使用（ターンに1回とする：推定）
  if (f.kind === "magic" && out[0] > 0 && !opts.noFree && st.step === "attack" && isSongFc({no, side}) && ruleFlags(st, p, "magicFreeSongW4").length && st.players[p].hand.some(h => h.no === no)) { out[0] = 0; out.magicFree = true; }  // 決まり magicFreeSongW4（9期 W4 BSC31-033）：アタックステップの間、手札の【歌】を持つマジックをコストを支払わずに使用できる（得なので自動・推定）
  if (isSpK(f.kind) && st.prompt && st.prompt.kind === "flash") { let fsa = null; try { fsa = flashSummonAb(st, p, {no, side, uid: opts.uid}); } catch (e) {} if (fsa && fsa.fixCost != null) { out[0] = fsa.costAs ? Math.max(0, fsa.fixCost - out[1]) : fsa.fixCost; if (!fsa.costAs) out[1] = 0; } }  // 部品 flashSummon fixCost（7期 BS45-031：コストNとして／Nコスト支払って）
  if (isSpK(f.kind) && st.prompt && st.prompt.kind === "flash" && /【[^】]*神速[^】]*】/.test(f.effect || "") && ruleFlags(st, p, "shinTapCost").length) { const t = st.players[q].field.filter(x => isSpK(face(x.no, x.side).kind) && x.state === "up").map(x => [curCost(st, q, x), x.uid]).sort((a, b) => b[0] - a[0])[0]; if (t) { out[0] = Math.max(0, out[0] - t[0]); out.tapOp = t[1]; } }  // 部品 shinTapCost（8期W3 BS39-023）：相手のいちばんコストの高い回復状態のスピリットを疲労させて、そのコストぶん下げる（推定：対象は自動）
  if (out[0] < 1 && (f.abilities || []).some(ab => ab.kind === "static" && (ab.steps || []).some(t => t.op === "flag" && t.k === "needPay1"))) { out[0] = 1; out[1] = Math.max(0, (f.cost || 0) - 1); }  // 部品 needPay1（BS27-X07）：1コスト以上支払わなければ召喚できない（支払いは最低1。推定：効果で「コストを支払わずに」召喚する場合は見ない）
  if (f.kind === "magic" && !opts.noFree && ruleFlags(st, p, "handFree").length) out[0] = 0;  // 部品 handFree：手札のマジック/【アクセル】をコストを支払わずに使用する
  out.once = once; out.altBottom = altBottom;
  if (isSpK(f.kind)) { const up = ruleFlags(st, p, "handCostPlus").filter(r => cardOk(st, p, null, f, r.f || {}, true) && !(r.notColor && (f.attributes || "").includes(r.notColor))).reduce((t, r) => t + (r.v || 1), 0); if (up) out[0] += up; }  // 部品 handCostPlus（8期W4 BS35-083）：手札の（notColor 以外の）スピリットカードのコスト+v
  { const k = opResUse(st, p, f, out[0]); if (k) { out[0] -= k; out.opRes = k; } }  // 部品 opResPay（8期W4 BS36-016）
  if (lifeP && st.players && st.players[p]) { const pl9 = st.players[p], lv9 = (f.levels || []).length ? Math.max(1, Math.min(...f.levels.map(x => x[1]))) : 0; if (pl9.cores.life >= 2 && reserveAvail(pl9) + fieldCoreAvail(pl9) < out[0] + lv9) { out[0] = Math.max(0, out[0] - (lifeP.d || 0)); out.lifePay9W3 = 1; } }  // 9期 W3 costmod lifePay9W3：そのままでは払えないときだけ使う（推定）
  if (back) { const got = st.players[p].trash.filter(c => cardOk(st, p, null, face(c.no, c.side || "A"), back.f || {}, true)).slice(0, back.max || 99).slice(0, Math.ceil(out[0] / (back.d || 1))).map(c => c.uid); if (got.length) { out[0] = Math.max(0, out[0] - got.length * (back.d || 1)); out.trashBack = got; } }  // 画面に枚数を選ぶ欄が無いので、下がる分だけ自動で戻す（推定）
  if (millN) { const k = Math.min(millN, out[0], Math.max(0, st.players[p].deck.length - 3)); if (k > 0) { out[0] -= k; out.selfMill = k; } }  // W5 millUpTo：画面に枚数を選ぶ欄が無いので、下がる分だけ自動で破棄する（デッキを3枚は残す。推定）
  if ((opts.handPay || []).length) {  // 部品 handPay：このターン中1回、スピリットカードの召喚コストを、コスト1につき手札1枚の破棄で払う（2期 ビクティム）
    const k = opts.handPay.length;
    if (!handPayOk(st, p, f)) err("今は手札を破棄してコストを払えない");
    if (k > out[0]) err(`手札で払えるのは支払うコスト（${out[0]}）まで`);
    out[0] -= k; out.handPay = k;
  }
  if (out[0] > 0 && face(no, side).kind === "nexus" && st.step === "main" && ruleFlags(st, p, "nexusMillPay").length && st.players[p].deck.length > out[0]) { out.mill = out[0]; out[0] = 0; }  // 1期 栄光の表彰台：コスト1につきデッキ1枚破棄で払う（使えるときは必ず使う・推定）
  return out;
}

// W5（7期 BS33・BS34）：召喚時の自分のデッキ破棄・効果の召喚の追加コスト
function trashBackCost(st, p, ids, name) { const pl = st.players[p], got = pl.trash.filter(c => ids.includes(c.uid)); pl.trash = pl.trash.filter(c => !ids.includes(c.uid)); pl.hand.push(...got); if (pl.revealed) pl.revealed.push(...got.map(c => c.uid)); log(st, p, `${name}：トラッシュの${got.length}枚を手札に戻して、コスト-${got.length}`); }  // 部品 costmod trashBack の支払い
function selfMillCost(st, p, n, name) { const pl = st.players[p], got = pl.deck.splice(0, n); pl.trash.push(...got); log(st, p, `${name}：デッキの上から${got.length}枚を破棄して、コスト-${got.length}`); if (got.length) fx(st, "mill", p, got); millFireW1(st, p, got, p); }
function fxSummonTaxOf(st, p, fa, how) {  // 決まり fxSummonTax（BS33-019）：効果で f に合うスピリット/ブレイヴを召喚するとき、v コスト余分に支払う
  if (how === "配置" || !(isSpK(fa.kind) || fa.brave) || fa.kind === "ultimate") return 0;
  return ruleFlags(st, p, "fxSummonTax").reduce((m, r) => !r.f || cardOk(st, p, null, fa, r.f, true) ? Math.max(m, r.v || 0) : m, 0);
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
      if (pl.burst && !pl.burst.open && !ruleFlags(st, p, "burstFaceUp9W3").length) pl.burst = {uid: pl.burst.uid, hidden: true};  // 9期 W3 burstFaceUp9W3：相手はバーストをオープンし続ける（BSC30-012）
    } else {
      const pool = {};
      for (const q of Object.values(st.players)) for (const c of q.deck) pool[c.uid] = c;
      pl.peek = st.players[p].peek.filter(u => pool[u]).map(u => pool[u]);
    }
    // スピリット化していないネクサスは BP を出さない（bp: null）
    for (const fc of pl.field) { fc.lv = level(st, p, fc); fc.bp = face(fc.no, fc.side).kind === "nexus" && !hasFx(fc, "asSpirit") ? null : bp(st, p, fc); fc.total_cores = totalCores(st, p, fc); }
  }
  v.legal = legal(st, viewer);
  v.earlyActs = earlyActList(st, viewer);
  if (v.prompt && v.prompt.burstAsk && v.prompt.player !== viewer) v.prompt = Object.assign({}, v.prompt, {reason: "相手がバーストを発動するか選んでいます", cands: [], cards: undefined});  // 発動前のバーストは相手に見せない
  if (v.windows) v.windows = v.windows.map(w => w.auto && w.auto.burst && w.player !== viewer && !(st.burstOpened || {})[w.player] ? {player: w.player, reason: "相手のバースト（非公開）", hiddenBurst: true} : w);  // 発動前のバーストの中身は相手に見せない
  v.log = st.log.slice(-120).filter(l => !l.priv || l.priv === viewer);  // priv：見た本人にだけ出すログ（deckPeek）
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
    main: ["summon", "place", "magic", "core", "fuse", "summon_early", "revive", "brave_lr", "split", "burst_set", "mirage_set", "effect", "end_step"],
    attack: ["attack", "effect", "end_step"], flash: ["magic", "summon", "kourin", "kengen", "effect", "pass"],
    block: ["block", "no_block"], window: ["op", "done"], choose: ["choose"]}[pr.kind];
  if (pr.kind === "main" || pr.kind === "flash" || pr.kind === "attack") base.push("activate");  // attack：【起動：アタック】（6期【オンステージ】「アタックするかわりに」）
  return base.concat(["resign"]);
}

// ---------------------------------------------------------------- 進行
function startIfReady(st) {
  const a = st.players.p1, b = st.players.p2;
  if (st.step !== "lobby" || !(a.deck_ready && b.deck_ready)) return;
  for (const p of ["p1", "p2"]) {  // 6-2-1-2〜4
    const pl = st.players[p];
    const ci = pl.deck.findIndex(c => isContract(face(c.no, c.side)));  // 契約カードは、シャッフル前に1枚抜き出し、4枚でなく3枚を引いてから手札に加える
    const contract = ci >= 0 ? pl.deck.splice(ci, 1)[0] : null;
    shuffle(st, pl.deck);
    pl.cores = {reserve: 3, trash: 0, life: 5};
    pl.soul = "reserve";
    draw(st, p, contract ? 3 : 4, true);
    if (contract) { pl.hand.push(contract); log(st, p, `契約カード ${face(contract.no, contract.side).name} を最初の手札に加えた`); }
  }
  const win = rand(st)() < 0.5 ? "p1" : "p2";  // 6-2-1-5 ジャンケンの代わり
  st.step = "order";
  log(st, null, `ジャンケン（乱数）：${st.players[win].name} が先攻・後攻を選ぶ`);
  prompt(st, win, "order");
}
function draw(st, p, n = 1, quiet = false, xi = null, bottom = false) {
  const pl = st.players[p];
  let got = 0;
  if (!quiet && st.step && st.step !== "draw" && st.effSrc && blueOnly(st, p, st.effSrc.no, st.effSrc.side)) { log(st, p, "青以外の効果では、デッキから手札を増やせない"); return 0; }  // W5
  if (handGainBanW1(st, p)) { log(st, p, "効果で、手札が多いのでデッキからカードを手札に加えられない（ドローできない）"); return 0; }  // 9期 W1 決まり handGainBanW1（BS41-XX02。QA：ドローステップのドローも。ドローする効果の始めに見る）
  if (!quiet && st.step && ruleFlags(st, p, "noDraw").length) { log(st, p, "効果で、ドローできない"); return 0; }  // 部品 noDraw：ドローできない（3期 ディスティニー・ホイール「お互いのメインステップ」）
  if (!quiet && st.step && st.step !== "draw" && ruleFlags(st, p, "noExtraDraw").length) { log(st, p, "効果で、ドローステップ以外ではドローできない"); return 0; }
  if (!quiet && st.step && st.step !== "draw" && n > 1 && ruleFlags(st, p, "drawMax1").length) { log(st, p, `効果で、${n}枚ではなく1枚しかドローできない`); n = 1; }  // 部品 drawMax1（6期 BS29-068）：効果でドローするとき1枚だけ  // 部品 noExtraDraw（2期 豚人チョウハッカイ）
  for (let i = 0; i < n; i++) { if (!pl.deck.length) break; pl.hand.push(bottom ? pl.deck.pop() : pl.deck.shift()); got++; }  // 1-4-2（bottom：デッキの下から。7期）
  if (!quiet) log(st, p, `${got} 枚ドロー`);
  if (got) fx(st, "draw", p, pl.hand.slice(-got));
  if (got && !quiet) fireEvent(st, "drew", Object.assign({owner: p, by: p, n: got, drawStep: st.step === "draw", effKind: st.step !== "draw" && st.effSrc ? st.effSrc.kind : null}, xi || {}));  // 出来事 drew（2期 ダークアンキラーザウルス）
  if (got) for (const fc of st.players[other(p)].field) if (fc.state === "tapped" && hasState(st, other(p), fc, "untapOnOpDraw")) { fc.state = "up"; log(st, other(p), `${cnameFc(fc)} は相手のドローで回復した`); }  // 初年度「相手がデッキからカードをドローするとき回復する」
  return got;
}
function beginTurn(st, p) {
  st.turn += 1; st.active = p;
  for (const pl of Object.values(st.players)) for (const fc of pl.field) if (fc.fx) fc.fx = fc.fx.filter(x => !(x.dur === "myStartW10" && x.by === p));  // 10期 W3
  if ((st.untilW1 || []).length) { st.untilW1 = st.untilW1.filter(e => !(e.until === "myStart" && e.p === p) && !(e.until === "opStart" && e.p !== p)); for (const e of st.untilW1) { const r = Object.assign({}, e.r, {p: e.p, turn: st.turn, src: e.src, no: e.no, side: e.side, text: e.text}); (st.turnRules = (st.turnRules || []).filter(x => x.turn === st.turn)).push(r); } }  // 9期 W1 部品 untilRuleW1：ターンをまたぐ決まりを、新しいターンの turnRules に入れ直す（myStart：自分のスタートステップの前に終わる）
  st.longRules = (st.longRules || []).filter(r => !(r.untilStart && r.p === p));  // 8期W3 longFlag：「次の自分のスタートステップまで」
  log(st, p, `―― 第${st.turn}ターン ${st.players[p].name} ――`);
  runSteps(st, "start");
}
const firstTurn = st => st.turn === 1;
// 部品 stepSeq：効果で決まったこのターンの残りのステップの順（4期 BS15-X04「アタックステップ終了後、ドロー/リフレッシュ/メインステップの内どれか1つを行う」）
const KOUREV_W2 = ["start", "core", "draw", "attack", "main", "refresh", "main2", "end"];  // 【煌革命】の相手のターン（推定：第2メインはリフレッシュのあと）
const stepSeq = st => st.stepSeq && st.stepSeq.turn === st.turn && st.stepSeq.p === st.active ? st.stepSeq.list : st.kouRevW2 && st.kouRevW2.p === st.active ? KOUREV_W2 : STEPS;
const nextStep = (st, s) => { const q = stepSeq(st); return q.indexOf(s) >= 0 ? q[q.indexOf(s) + 1] : {main: "attack", attack: "main2", main2: "end"}[s]; };
// 部品：リフレッシュステップの回復（BS25-033「自分もリフレッシュステップを行う」のため、プレイヤーを指定して使えるようにした）
function doRefresh(st, p) {
  const pl = st.players[p];
  const ups = [];
  const one = ruleFlags(st, p, "refreshOne").length > 0, nxNo = ruleFlags(st, p, "nexusNoRefresh").length > 0;  // 部品 refreshOne：合体していないスピリットは1体しか回復できない（コストの高いものから・推定）／nexusNoRefresh：ネクサスは回復できない（3期 天蠍神騎スコル・スピア）
  const okOne = one ? pl.field.filter(x => x.state === "tapped" && isSpK(face(x.no, x.side).kind) && !x.brv).sort((a, b) => (face(b.no, b.side).cost || 0) - (face(a.no, a.side).cost || 0)).slice(1) : [];
  for (const fc of pl.field) { if (fc.skipRefresh) { delete fc.skipRefresh; if (fc.state === "tapped") { log(st, p, `${cnameFc(fc)} は効果で回復できない`); continue; } }
    if (okOne.includes(fc) || (nxNo && face(fc.no, fc.side).kind === "nexus" && fc.state === "tapped")) { log(st, p, `${cnameFc(fc)} は効果で回復できない`); continue; }
    if (hasState(st, p, fc, "noRefresh")) { log(st, p, `${cnameFc(fc)} は効果で回復しない`); continue; } if (fc.state === "tapped") { ups.push(fc); fc.refreshedW10 = st.turn; } if (untapBlocked(st, fc)) { log(st, p, `${cnameFc(fc)} は効果で回復できない`); continue; } fc.state = fc.state !== "heavy" ? "up" : "tapped"; }  // 5-14-2
  for (const fc of ups) fire(st, "refresh_untap_self", p, fc);  // 初年度 魔界侯爵コキュートス「このスピリットが回復するとき」
  let n = pl.cores.trash, soul = pl.soul === "trash";
  const cap = (st.refreshCap || {})[p]; if (cap != null) { delete st.refreshCap[p]; const tot = n + (soul ? 1 : 0); if (tot > cap) { soul = soul && cap > 0; n = cap - (soul ? 1 : 0); log(st, p, `効果で、トラッシュのコアは${cap}個しかリザーブに戻せない`); } }  // 部品 refreshCap（3期 海王神龍トライ・メルクリウス）
  const keep = (st.refreshKeepT2 || {})[p]; if (keep) { delete st.refreshKeepT2[p]; n = Math.max(0, n - keep); log(st, p, `効果で、トラッシュのコア${keep}個はリザーブに戻せない`); }  // 部品 refreshKeepT2（10期 W2 BSC33-013）
  if (st.noRefreshTrash && st.noRefreshTrash.p === p && st.noRefreshTrash.turn === st.turn) { delete st.noRefreshTrash; if (n + (soul ? 1 : 0)) { n = 0; soul = false; log(st, p, "相手の効果で、トラッシュのコアはリザーブに戻せない"); } }
  if (n + (soul ? 1 : 0) && pl.soul !== "trash" && ruleFlags(st, p, "noTrashReturn").length) { n = 0; soul = false; log(st, p, "相手の効果で、トラッシュのコアはリザーブに戻せない"); }  // 部品 noTrashReturn（W6 BSC24-X05）：ソウルコアがフィールド/リザーブにあるあいだ、トラッシュのコアは戻せない
  moveCores(st, p, "trash", "reserve", n + (soul ? 1 : 0), soul);
  log(st, p, `リフレッシュ：回復・トラッシュのコア${n + (soul ? 1 : 0)}個をリザーブへ`);
}
function runSteps(st, step) {
  const p = st.active, pl = st.players[p], seq0 = stepSeq(st), seq = seq0.includes(step) ? seq0 : STEPS;
  for (const s of seq.slice(seq.indexOf(step))) {
    if (s === "main2" && isEternal(st.format)) continue;  // エターナルには第2メインステップが無い：入りもしない（帯も出さない。2026-12-08 ユーザー「そこは絶対」）
    st.step = s; clearFx(st, "step"); for (const pl of Object.values(st.players)) for (const x of pl.field) x.bp_step = 0; syncNexusAs(st); fx(st, "step", p, [], {step: s, turn: st.turn});  // 画面：ステップの帯
    if (root.Engine && root.Engine.onStep) root.Engine.onStep(st);  // 画面：ステップの始まりの盤面を控える（帯と動きを合わせる）
    if (s === "start") {
      if (!pl.deck.length) return finish(st, other(p), "スタートステップでデッキが0枚");  // 7-2-1
    } else if (s === "core") {
      if (firstTurn(st)) continue;  // 7-3-3
      putCores(st, p, "reserve", 1);
      log(st, p, "コアステップ：ボイドからコア1個をリザーブへ");
      if (st.mirrorW10 && st.mirrorW10.turn === st.turn && st.mirrorW10.p !== p) { putCores(st, st.mirrorW10.p, "reserve", 1); log(st, st.mirrorW10.p, "効果で、自分もコアステップ：コア1個をリザーブへ"); }
    } else if (s === "draw") {
      const h0 = pl.hand.length; draw(st, p, 1); if (st.mirrorW10 && st.mirrorW10.turn === st.turn && st.mirrorW10.p !== p) { draw(st, st.mirrorW10.p, 1); log(st, st.mirrorW10.p, "効果で、自分もドローステップを行う"); } st.drawStepCard = pl.hand.length > h0 ? {p, uid: pl.hand[pl.hand.length - 1].uid, turn: st.turn} : null;  // 部品 undraw 用
    } else if (s === "refresh" && st.skipRefreshP && st.skipRefreshP.p === p && st.skipRefreshP.turn === st.turn) { delete st.skipRefreshP; log(st, p, "効果でリフレッシュステップを行えない");  // 部品 skipRefreshNext（7期 BS33-X06）
    } else if (s === "refresh") {
      doRefresh(st, p);
      if (st.mirrorW10 && st.mirrorW10.turn === st.turn && st.mirrorW10.p !== p) { log(st, st.mirrorW10.p, "効果で、自分もリフレッシュステップを行う"); doRefresh(st, st.mirrorW10.p); }
      if (ruleFlags(st, other(p), "refreshWithOp").length) { log(st, other(p), "効果で、自分もリフレッシュステップを行う"); doRefresh(st, other(p)); }  // 部品 refreshWithOp（BS25-033）
    } else if ((s === "attack" || s === "main2") && firstTurn(st)) continue;  // 7-7-2 / 7-8-2
    else if (s === "main" && st.skipMainP && st.skipMainP.p === p && st.skipMainP.turn === st.turn) { delete st.skipMainP; log(st, p, "効果でメインステップを行えない"); continue; }  // 部品 skipMainNext（4期 BS18-054）
    else if (s === "attack" && attackEnded(st)) { log(st, p, "効果でアタックステップをなくす"); continue; }  // エターナルには第2メインステップが無い（公式ルールマニュアル eternal page05）
    if (["start", "core", "draw", "refresh", "main", "main2", "attack", "end"].includes(s) && openStepWindows(st, s)) {
      setAfter(st, {then: "step", step: s});
      if (!nextWindow(st)) windowsDone(st);
      return;
    }
    if (s === "core" && st.coreAgainW1 && st.coreAgainW1.p === p && st.coreAgainW1.turn === st.turn) { delete st.coreAgainW1; return runSteps(st, "core"); }  // 9期 W1 coreAgainW1
    if (s === "main" || s === "main2") return prompt(st, p, "main");
    if (s === "attack") return prompt(st, p, "attack");
    if (s === "end") return endTurn(st);
  }
  return endTurn(st);
}
function continueAfterStep(st, s) {
  const p = st.active;
  if (s === "core" && st.coreAgainW1 && st.coreAgainW1.p === p && st.coreAgainW1.turn === st.turn) { delete st.coreAgainW1; return runSteps(st, "core"); }  // 9期 W1 coreAgainW1
  if (s === "main" || s === "main2") prompt(st, p, "main");
  else if (s === "attack") prompt(st, p, "attack");
  else if (s === "end") endTurn(st);
  else runSteps(st, nextStep(st, s));
}
function endTurn(st) {
  const p = st.active;
  for (const pl of Object.values(st.players)) for (const fc of pl.field) if (fc.bp_next) { fc.bp_next = fc.bp_next.filter(x => !(st.active === x.q && st.turn > x.at)); if (!fc.bp_next.length) delete fc.bp_next; }  // 9期 担当 K：次の相手のターンが終わったら消す
  if (st.extraAtk && st.extraAtk.turn === st.turn && st.extraAtk.p === p) {  // 部品 endExtra（6期 BS29-X07）：ターン終了時にアルティメットを回復して、アタックステップとエンドステップをもう一度
    const n = st.extraAtk.n; delete st.extraAtk; st.players[p].field.filter(x => face(x.no, x.side || "A").kind === "ultimate" && x.state !== "up").slice(0, n).forEach(x => { x.state = "up"; log(st, p, `${cnameFc(x)} を回復させた`); });
    log(st, p, "効果で、アタックステップとエンドステップをもう一度行う"); return runSteps(st, "attack"); }
  for (const pl of Object.values(st.players)) for (const fc of pl.field) { fc.bp_mod = 0; fc.bp_battle = 0; fc.bp_step = 0; delete fc.extra_symbols; if (fc.fx) { fc.fx = fc.fx.filter(x => x.dur === "game" || x.dur === "myStartW10"); if (!fc.fx.length) delete fc.fx; } }  // 10期 W3 myStartW10：使った側の次のスタートステップで消す  // 7-9-1-1（fx の dur game＝「ゲーム中」はフィールドを離れるまで残す。7期 BS35-XX01）
  st.delayed = (st.delayed || []).filter(d => d.dur !== "turn" && d.dur !== "battle");
  if ((st.untilW1 || []).length) st.untilW1 = st.untilW1.filter(e => !(e.until === "opEnd" && e.p !== p) && !(e.until === "myEnd" && e.p === p));  // 9期 W1 部品 untilRuleW1：「次の『相手のエンドステップ』まで」は相手のエンドステップの終わりで終わる
  st.longRules = (st.longRules || []).filter(r => { if (r.p === p) r.left--; if (r.left <= 0) log(st, r.p, `${r.name || "効果"}：決まりが終わった`); else if (r.p === p && !r.untilStart) log(st, r.p, `${r.name || "効果"}：あと${r.left}回`); return r.left > 0; });
  if (st.extraSteps && st.extraSteps.turn === st.turn && st.extraSteps.p === p) { delete st.extraSteps; log(st, p, "効果で、アタックステップとエンドステップをもう1回ずつ行う"); return runSteps(st, "attack"); }  // 部品 extraSteps（3期 火星神龍アレス・ドラグーン）
  log(st, p, "エンドステップ：ターン終了");
  if (st.extraTurn && st.extraTurn.turn === st.turn && st.extraTurn.p === p) { delete st.extraTurn; log(st, p, "効果で、続けて自分のターンを行う"); return beginTurn(st, p); }  // 部品 extraTurn（6期 BS24-X01）
  beginTurn(st, other(p));
}
// 8期 BS38-RV037：『自分のエンドステップ』を数える（noUntapEnds：回復できない残り回数／deckCores：デッキの横に置いたコア）
function endStepCounters(st, p) {
  for (const pl of Object.values(st.players)) for (const fc of pl.field) if (fc.noUntapEnds && fc.noUntapEnds.p === p) { if (--fc.noUntapEnds.left <= 0) delete fc.noUntapEnds; }
  const pl = st.players[p];
  for (const y of (st.stays || []).filter(y => y.p === p && y.name === "レッドカード")) if (!pl.field.some(x => ["成長期", "成熟期", "完全体", "究極体"].some(f => (face(x.no, x.side).families || []).includes(f)))) {  // 10期 R CB07-057
    st.stays = st.stays.filter(x => x !== y); st.longRules = (st.longRules || []).filter(r => r.stay !== y.uid); const i = (pl.stay || []).findIndex(c => c.uid === y.uid); if (i >= 0) pl.trash.push(pl.stay.splice(i, 1)[0]); log(st, p, "レッドカードを破棄した"); }
  if (pl.deckCores > 0) { pl.deckCores--; pl.cores.reserve++; log(st, p, `デッキの横のコア1個をリザーブに置いた（残り${pl.deckCores}個）`); }
}
function finish(st, winner, why) {
  st.winner = winner; st.step = "over"; st.prompt = null; st.windows = [];
  log(st, null, `決着：${st.players[winner].name} の勝ち（${why}）`);
}

// ---------------------------------------------------------------- 効果処理の窓
const STEP_KEYS = {start: ["スタートステップ"], core: ["コアステップ"], draw: ["ドローステップ"], refresh: ["リフレッシュステップ"],
  main: ["メインステップ開始時"], main2: ["メインステップ開始時"], attack: ["アタックステップ開始時"], end: ["エンドステップ』", "『エンドステップ", "ターン終了時"]};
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
  if (burst && st.players[p].burst && face(st.players[p].burst.no).abilities.some(a => a.burst && !a.steps)) return true;  // 自動のバーストは fireBurst が積む
  const pool = texts(st, p);
  for (const uid of uids) { try { const [, , c] = cardAt(st, uid); pool.push(otherLines(face(c.no, c.side || "A"))); } catch (e) {} }
  return pool.some(t => keys.some(k => t.includes(k)));
}
function openWindow(st, p, reason, o = {}) {
  if (o.force || hasKey(st, p, o.keys || [], o.uids || [], o.burst)) { st.windows.push({player: p, reason}); return true; }
  return false;
}
const STEP_EV = {start: "start", core: "core", draw: "draw", refresh: "refresh", main: "start_main", main2: "start_main", attack: "start_attack", end: "end"};
function openStepWindows(st, s) {
  const p = st.active, keys = STEP_KEYS[s], ev = STEP_EV[s];
  if (ev) for (const q of [p, other(p)]) for (const fc of st.players[q].field.slice()) fire(st, ev + (q === p ? "_self" : "_op"), q, fc);
  if (s === "start" || s === "core" || s === "attack") fireEvent(st, ev, {owner: p, by: p});  // 出来事 start・core・start_attack（subj op＝相手のステップ）。以前は出しておらず、7期の該当カードが発揮しなかった
  fireEvent(st, "step_start", {owner: p, by: p});  // 出来事 step_start：各ステップの開始時（8期 BSC28-X04。subj op＝相手のステップ）
  if (s === "end") fireDelayed(st, "end_step", null);
  if (s === "end") endStepCounters(st, p);
  if (s === "end") fireEvent(st, "end_step", {owner: p, by: p});  // 出来事 end_step：トラッシュのカードの「『自分のエンドステップ』に手札に戻る」（3期 冥総裁ハーゲン）  // 部品 delay ev:"end_step"：「エンドステップに〜」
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
// 【転召】の消滅待機を外す（『召喚時』の処理がすべて終わったとき）。コアが足りないままなら、ここで消滅する
function releaseVanishWait(st) {
  let any = false;
  for (const pl of Object.values(st.players)) for (const fc of pl.field) if (fc.vanishWait) { delete fc.vanishWait; any = true; }
  if (!any) return false;
  ruleProcess(st);
  const P = st.pend || []; st.windows.unshift(...P); st.pend = [];
  return st.windows.length > 0;
}
function nextWindow(st) {
  do { if (nextWindow0(st)) return true; } while (releaseVanishWait(st));
  return false;
}
function nextWindow0(st) {
  while (st.windows.length) {
    if (askOrder(st)) return true;
    const w = st.windows[0];
    if (!w.auto) { prompt(st, w.player, "window", {reason: w.reason}); return true; }
    if (w.sumTrig && w.auto && !w.auto.hjW2 && !w.auto.pc) { w.auto.hjW2 = 1; if (hijackOfferW2(st, w)) continue; }  // 部品 hijackSummonW2（P17-17）
    const r0 = runAuto(st, w); if (r0 === "wait") return true; if (r0 === "yield") continue;  // yield：前に置いた効果を先に処理して、あとでこの効果の続きへ
    st.windows.shift();
    if (st.turnRules) st.turnRules = st.turnRules.filter(r => !r.eff);  // 9期：その効果の間だけの決まり（「ブレイヴのコストを無視して」）
    if (w.auto && w.auto.burst) burstDone(st, w.player, w.auto.burst);
    if (w.auto && w.sumTrig) fireEvent(st, "summon_trig_done", {owner: w.player, card: {uid: w.auto.src, no: w.auto.no, side: w.auto.side}, by: w.player});
    if (w.auto && w.kouTrig) fireEvent(st, "kou_trig_done", {owner: w.player, card: {uid: w.auto.src, no: w.auto.no, side: w.auto.side}, by: w.player});  // 10期 W4：相手の『煌臨時』発揮後のバースト（CB07-009）
    const P = st.pend || [], last = P.filter(x => x.burstLast);
    st.windows.unshift(...P.filter(x => !x.burstLast)); st.windows.push(...last); st.pend = [];
    ruleProcess(st);
    if ((st.pend || []).some(x => x.lvUp)) flushPend(st);  // 9期：常時効果の Lv コストで消滅した誘発は、そのまま続けて解決する
    if (w.auto && w.auto.ctx && w.auto.ctx.kgEnd) kageEnd(st, w.auto.ctx);
    if (st.winner) return true;
  }
  return false;
}
function windowsDone(st) {
  if (st.endTurnNow === st.turn && !st.winner) { delete st.endTurnNow; delete st.after_windows; st.battle = null; st.flash = null; st.windows = []; st.pend = []; return endTurn(st); }  // W6(8期) endTurnSoon
  if (st.endTurnW2 === st.turn && !st.winner && !(st.windows || []).length && !(st.pend || []).length) { delete st.endTurnW2; delete st.after_windows; return endTurnNowW2(st); }  // 部品 endTurnW2：解決待ちの効果を解決し終えてからターンを終える
  const cont = st.after_windows; delete st.after_windows;
  if (!st.winner && cont) runCont(st, cont);
}
function oneStepOffer(st, p) {
  for (const h of st.players[p].field) for (const [s] of staticActive(st, p, h)) if (s.op === "flag" && s.k === "refreshAfterAtk") {  // 部品 refreshAfterAtk：アタックステップ終了後、リフレッシュステップを行う（ターンに1回。7期 BS34-032）
    const key = `${p}:${face(h.no, h.side).name}#rfa`; if ((st.used || {})[key] === st.turn) continue; (st.used = st.used || {})[key] = st.turn;
    log(st, p, `${face(h.no, h.side).name}：リフレッシュステップを行う`); doRefresh(st, p); }
  for (const h of st.players[p].field) if (h.state !== "up" && staticActive(st, p, h).some(([s]) => s.op === "flag" && s.k === "untapAtkEndW4" && s.tgt === "self")) { h.state = "up"; log(st, p, `${cnameFc(h)}：アタックステップ終了時に回復する`); }  // 10期 W4 状態 untapAtkEndW4（CB07-030）
  for (const h of st.players[p].field) for (const [s] of staticActive(st, p, h)) if (s.op === "flag" && s.k === "drawStepAfterAtk") {  // 部品 drawStepAfterAtk（BS28-029）：アタックステップ終了後、自分のフィールドのスピリット/アルティメット/ネクサスがすべて onlyColor なら、ドローステップを行う（ターンに1回）
    const key = `${p}:${face(h.no, h.side).name}#dsa`; if ((st.used || {})[key] === st.turn) continue;
    const bad = !!s.onlyColor && st.players[p].field.some(x => ["spirit", "ultimate", "nexus"].includes(face(x.no, x.side).kind) && !(face(x.no, x.side).attributes || "").includes(s.onlyColor));
    if (bad) continue; if (s.need && !st.players[p].field.some(x => isSpK(face(x.no, x.side).kind) && cardOk(st, p, x, face(x.no, x.side), s.need, true))) continue; (st.used = st.used || {})[key] = st.turn;  // need：その絞りに合う自分のスピリットがいるなら
    st.stepSeq = {turn: st.turn, p: st.active, list: ["draw", "main2", "end"]}; log(st, p, `${face(h.no, h.side).name}：アタックステップ終了後、ドローステップを行う`); runSteps(st, "draw"); return true;
  }
  for (const h of st.players[p].field) for (const [s] of staticActive(st, p, h)) if (s.op === "flag" && s.k === "refreshAfterAtk") {  // 部品 refreshAfterAtk（7期 BSC23-024・025）：アタックステップ終了後、リフレッシュステップ（again なら続けてアタックステップも）をもう1回。game：ゲーム中1回（同じ名前）、無ければターンに1回
    const key = `${p}:${face(h.no, h.side).name}#rf`; if (s.game ? (st.used || {})[key] != null : (st.used || {})[key] === st.turn) continue; (st.used = st.used || {})[key] = st.turn;
    st.stepSeq = {turn: st.turn, p: st.active, list: s.again ? ["refresh", "attack", "main2", "end"] : ["refresh", "main2", "end"]}; log(st, p, `${face(h.no, h.side).name}：アタックステップ終了後、リフレッシュステップ${s.again ? "とアタックステップ" : ""}をもう1回行う`); runSteps(st, "refresh"); return true;
  }
  for (const h of st.players[p].field) for (const [s] of staticActive(st, p, h)) if (s.op === "flag" && s.k === "oneStepAfterAtk") {
    const key = `${p}:${face(h.no, h.side).name}#os`; if ((st.used || {})[key] === st.turn) continue; (st.used = st.used || {})[key] = st.turn;
    (st.pend = st.pend || []).push({player: p, reason: `${face(h.no, h.side).name}：アタックステップ終了後`, auto: {src: h.uid, no: h.no, side: h.side, inline: {steps: [{op: "pickStep"}], text: "ドローステップ/リフレッシュステップ/メインステップの内、どれか1つを行う"}, pc: 0, ctx: {sel: [], did: true, open: []}}});
    flushPend(st); setAfter(st, {then: "oneStep"}); if (!nextWindow(st)) windowsDone(st); return true;
  }
  return false;
}
function runCont(st, cont) {
  const t = cont.then;
  if (t === "step") continueAfterStep(st, cont.step);
  else if (t === "prompt") { if (cont.kind === "attack" && st.battle) return; if ((cont.kind === "main" || cont.kind === "main2") && st.endMainT === st.turn && (st.step === "main" || st.step === "main2")) { delete st.endMainT; log(st, st.active, `${STEP_JA[st.step]}を終了（効果）`); runSteps(st, nextStep(st, st.step)); return; } prompt(st, cont.player, cont.kind); }
  else if (t === "battle") battleNext(st, cont.stage);
  else if (t === "oneStep") { const k = st.oneStepPick; delete st.oneStepPick; if (k) { st.stepSeq = {turn: st.turn, p: st.active, list: [k, "main2", "end"]}; log(st, st.active, `効果で、${STEP_JA[k]}をもう1回行う`); return runSteps(st, k); } runSteps(st, "main2"); }
  else if (t === "flash_used") flashAfterUse(st, cont.player);
  else if (t === "magic_done") { finishMagic(st); runCont(st, cont.next); }
}
function setAfter(st, cont) { st.after_windows = cont; }
// 試験用：カード（srcUid）の効果として steps をその場で実行する（test_eternal.js の3期の部品の試験。画面からは使わない）
function runInline(st, p, srcUid, steps, ctx = {}) {
  const [, , c] = cardAt(st, srcUid);
  st.windows.unshift({player: p, auto: {src: srcUid, no: c.no, side: c.side || "A", inline: {steps, text: "（試験）"}, pc: 0, ctx: Object.assign({sel: [], did: true, open: []}, ctx)}});
  setAfter(st, {then: "prompt", player: st.active, kind: st.prompt ? st.prompt.kind : "main"});
  if (!nextWindow(st)) windowsDone(st);
}

// ---------------------------------------------------------------- ルール処理
// 部品 nexusAsSpirit（常時 tgt self・v：Lv の表・f）：f に合う自分のネクサスすべてを、効果を失った v のスピリットとして扱う（3期 古代戦艦アルゴ・ゴレム Lv2。お互いのアタックステップの間）
// 期間・Lv・コアの条件は毎回見直し、外れたら戻す（fx の src nexusAs）
// 部品 handCap（8期W4 BS35-X06）：お互い、手札が4枚以上になったら、3枚以下になるように破棄する（本人が選ぶ）
function handCap(st) {
  if (!st.turn || !st.step || ["lobby", "order", "mulligan", "over"].includes(st.step)) return;
  for (const [p, pl] of Object.entries(st.players)) {
    if (pl.hand.length < 4 || !ruleFlags(st, p, "handCap").length) continue;
    if ((st.pend || []).concat(st.windows || []).some(w => w.auto && w.auto.handCap === p)) continue;
    const src = st.players.p1.field.concat(st.players.p2.field).find(c => (face(c.no, c.side || "A").abilities || []).some(a => (a.steps || []).some(t => t.k === "handCap")));
    (st.pend = st.pend || []).push({player: p, reason: "手札が4枚以上：3枚以下になるように破棄する", auto: {handCap: p, src: src.uid, no: src.no, side: src.side || "A", inline: {steps: [{op: "hand", who: "me", n: 0, until: 3, to: "trash"}], text: "手札が3枚以下になるように破棄する"}, pc: 0, ctx: {sel: [], did: true, open: []}}});
  }
}
function syncNexusAs(st) {
  for (const [p, pl] of Object.entries(st.players)) {
    const specs = [];
    for (const c of pl.field) { if (face(c.no, c.side).kind === "nexus") continue; try { for (const [x] of staticActive(st, p, c)) if (x.op === "flag" && x.k === "nexusAsSpirit" && x.tgt === "self") specs.push(x); } catch (e) {} }
    for (const fc of pl.field) {
      if (face(fc.no, fc.side).kind !== "nexus") continue;
      const sp = specs.find(x => cardOk(st, p, fc, face(fc.no, fc.side), x.f || {}) && totalCores(st, p, fc) >= 1), has = (fc.fx || []).some(x => x.src === "nexusAs");
      if (sp && !has) { (fc.fx = fc.fx || []).push({k: "asSpirit", v: sp.v, src: "nexusAs", dur: "step"}); if (sp.cost != null) fc.fx.push({k: "costSet", v: sp.cost, src: "nexusAs", dur: "step"}); if (sp.fam) fc.fx.push({k: "famAs", v: sp.fam, src: "nexusAs", dur: "step"}); log(st, p, `${cnameFc(fc)} は効果を失い、スピリットとして扱う`); }
      else if (!sp && has) { fc.fx = fc.fx.filter(x => x.src !== "nexusAs"); log(st, p, `${cnameFc(fc)} はネクサスに戻った`); }
    }
  }
}
// 10期 W1 coreMaxW1：このネクサスに置けるコアは v 個まで（超えた分はボイドへ：推定）
function coreMaxW1(st) { for (const q of ["p1", "p2"]) for (const c of st.players[q].field) { if (!(face(c.no, c.side || "A").abilities || []).some(a => (a.steps || []).some(t => t.k === "coreMaxW1"))) continue; if (c.cores > 6) { log(st, q, `${face(c.no).name}：コアは6個まで`); c.cores = 6; } } }
function ruleProcess(st) {
  syncPentanW10(st);
  coreMaxW1(st);  // 10：消滅（3-2-5-4）とライフ0
  autoSplit(st); syncNexusAs(st); handCap(st); coreCap9W3(st);
  for (const [p, pl] of Object.entries(st.players)) {
    for (const fc of pl.field.slice()) {
      if (fc.vanishWait) continue;  // 【転召】で指定された：召喚したスピリットの『召喚時』の処理が終わるまで消滅待機（終わったら nextWindow が外して消滅させる）
      const plusK = lvCostPlus(st, p, fc), okK = totalCores(st, p, fc) >= (face(fc.no, fc.side).kind === "nexus" ? lv1Cost(fc) : (lvCostZeroW10(st, p, fc) ? 0 : Math.max(lv1Cost(fc) > 0 ? 1 : 0, lv1Cost(fc) - lvCostMinusW7(st, p, fc)))) + plusK;
      if (okK) fc.okCores = totalCores(st, p, fc);  // 9期：生き残ったときのコア数（下の lvUpOp 用）
      if (!okK) {
        // 9期：相手の常時効果で Lv1 コストが上がって消滅（コアは減っていない）も「相手の効果で」消滅したことにする（公式 Q3614・Q19234）。コストを払って減った場合は含めない（Q3615）
        const lvUpOp = plusK > 0 && fc.okCores != null && totalCores(st, p, fc) >= fc.okCores && isSpK(face(fc.no, fc.side).kind);
        if (lvUpOp) fc.lvPreW6 = levelsOf(fc).reduce((m, [L, c]) => c <= totalCores(st, p, fc) ? Math.max(m, L) : m, 1);
        if (totalCores(st, p, fc) === 0 && fc.rmByOp === st.turn && isSpK(face(fc.no, fc.side).kind) && hasState(st, p, fc, "zeroMaxLv")) { destroyCard(st, other(p), fc.uid); continue; }  // 部品 zeroMaxLv：消滅でなく最高Lvとして破壊（3期 BS12-057・069）
        if (st.effBy && st.effBy !== p && isSpK(face(fc.no, fc.side).kind) && staySave(st, p, fc, "vanish", "fx")) continue;  // 部品 stayRule（6期）：相手の効果で消滅するとき残る
        if (st.effBy && st.effBy !== p && isSpK(face(fc.no, fc.side).kind)) (st.vanishT = st.vanishT || {})[st.effBy] = st.turn;
        if (isSpK(face(fc.no, fc.side).kind)) (st.vanishAnyT = st.vanishAnyT || {})[p] = st.turn;  // 「このターンに自分の効果で相手のスピリットが消滅していたなら」用
        const copy = Object.assign({}, fc), vanHandW1 = isSpK(face(fc.no, fc.side).kind) && groupFlags(st, p, fc, "dieToHand").some(g => g.vanW1 && (!g.byOp || (st.effBy && st.effBy !== p)));  // 9期 W1：dieToHand の vanW1＝消滅したときも手札に戻る（SD38-009「相手によって消滅/破壊されたとき手札に戻る」）
        leaveField(st, p, fc.uid, ruleFlags(st, p, "exileDeadW10").length ? exileDeadW10(st, p, fc) : "trash");
        log(st, p, `${cnameFc(fc)} はコアが Lv1 コスト未満になり消滅`); fx(st, "vanish", p, [copy]);
        if (vanHandW1) { const c = pl.trash.find(x => x.uid === fc.uid); if (c) { pl.trash = pl.trash.filter(x => x !== c); pl.hand.push(c); log(st, p, `${cnameFc(copy)} は効果で手札に戻った`); } }
        (st.lastVanishW6 = st.lastVanishW6 || {})[fc.uid] = {lv: fc.lvPreW6 || 1, by: st.effBy || p, turn: st.turn, src: st.effSrc ? Object.assign({}, st.effSrc) : null, magicW6: st.effSrc && st.effSrc.kind === "magic" ? (st.effAutoW6 ? {no: st.effAutoW6.no, side: st.effAutoW6.side, ab: st.effAutoW6.ab, pc: st.effAutoW6.pc, inline: st.effAutoW6.inline || null} : null) : null};  // 9期 W6：消滅させた効果（selKillerW6・copyKillMagicW6）
        { const vc = Object.assign({uid: fc.uid, no: fc.no, side: fc.side}, (fc.kou || []).length ? {kouWas: true} : {}), vlv = fc.lvPreW6 || 1;  // 9期 X 部品 vanishTrigX：見出しが『（相手による）このスピリットの消滅/破壊時』の誘発（trig vanished_self／vanished_by_op）を消滅でも起こす。Lv は最後にコアを取り除かれる直前の Lv（preLvW6。公式 Q27528）。取り除かずに Lv1 コストが上がって消滅したときは記録が無ければ Lv1（推定）
          const pn = (st.pend = st.pend || []).length; fire(st, "vanished_self", p, vc, vlv); if (lvUpOp || (st.effBy || p) !== p) fire(st, "vanished_by_op", p, vc, vlv); if (lvUpOp) for (const w of st.pend.slice(pn)) w.lvUp = true; }  // 「相手による」＝相手の効果でコアが外されて消滅（公式 Q4711・Q4742）。自分の効果・コストの支払いでの消滅では起きない（Q3615・Q8423）
        fireEvent(st, "vanished", {owner: p, card: copy, by: lvUpOp ? other(p) : st.effBy || p, how: st.effBy || lvUpOp ? "effect" : "rule", srcKind: st.effBy && st.effSrc ? st.effSrc.kind : null, src: st.effBy && st.effSrc ? Object.assign({}, st.effSrc) : null});
      }
    }
  }
  if (st.step && !["lobby", "order", "mulligan", "over"].includes(st.step)) for (const [p, pl] of Object.entries(st.players)) for (const fc of pl.field.slice()) {  // BP0 になった出来事（5期）：0以下に変わった瞬間に1度。ターンで初めてかも記録する
    if (!isSpK(face(fc.no, fc.side).kind) && face(fc.no, fc.side).kind !== "ultimate") continue;  // アルティメットも（6期。f に spu／ult が無い出来事には当たらない）
    let z; try { z = bp(st, p, fc) <= 0; } catch (e) { continue; }
    if (fc.bp0 === undefined) { fc.bp0 = z; if (z) (st.bp0T = st.bp0T || {})[fc.uid] = st.turn; continue; }
    if (z && !fc.bp0) { fc.bp0 = true; const first = (st.bp0T || {})[fc.uid] !== st.turn; (st.bp0T = st.bp0T || {})[fc.uid] = st.turn; log(st, p, `${cnameFc(fc)} がBP0になった`); fireEvent(st, "bp_zero", {owner: p, card: fc, by: st.effBy || p, firstZero: first}); }
    else if (!z) fc.bp0 = false;
  }
  for (const [p, pl] of Object.entries(st.players)) {
    if (!Number.isFinite(pl.cores.life)) pl.cores.life = 0;  // 壊れた値で決着を逃さない
    if (pl.cores.life + (pl.soul === "life" ? 1 : 0) <= 0 && !["lobby", "order", "mulligan", "over"].includes(st.step))
      return finish(st, other(p), "ライフが0");
  }
}
const cnameFc = fc => face(fc.no, fc.side).name;
function coreToReserve(st, u) {  // 場のカードのコア1個をリザーブへ（ふつうのコアが先。無ければそのカードのソウルコア）
  const [q, , fc] = cardAt(st, u), pl = st.players[q];
  if (fc.cores > 0) { fc.cores--; pl.cores.reserve++; }
  else if (pl.soul === fc.uid) pl.soul = "reserve";
}
// コストを払えるコアの数：リザーブ（ソウルコアが居れば込み）と、場のカードのコア（ソウルコア込み）。2026-12-14 ユーザー「ソウルコアを使わなければ使用出来ないタイミングで使用の可否を問われない」
const reserveAvail = (pl) => pl.cores.reserve + (pl.soul === "reserve" ? 1 : 0);
// 創界神ネクサス（契約創界神も）の上のコアは、創界神ネクサスを対象にした効果でしか取り除けない：コストの支払い・召喚で置くコアには使えない（ルールマニュアル「創界神ネクサスの特徴」。2026-12-24 ユーザー「界放などの創界神上のコアを対象にしてない場合、載せることも外すこともできない」）
const godFc = fc => !!fc && isGod(face(fc.no, fc.side || "A"));
// 効果の出どころの絞り srcSpec（effects.js srcSpecOf）：colors [[色, 1色か]]・kinds（spirit/nexus/god）・names・nameHas・fams。どれも無ければ自分の効果なら何でも
function srcSpecOk(sp, fa) {
  if (!fa) return false; const at = String(fa.attributes || ""), nc = [...at].filter(ch => COLORS.includes(ch)).length;
  if (sp.colors && !sp.colors.some(([c, one]) => at.includes(c) && (!one || nc === 1))) return false;
  if (sp.kinds && !sp.kinds.some(k => k === "god" ? isGod(fa) : k === "spirit" ? isSpK(fa.kind) : fa.kind === k)) return false;
  if (sp.names && !sp.names.includes(fa.name)) return false;
  if (sp.nameHas && !sp.nameHas.some(x => (fa.name || "").includes(x))) return false;
  if (sp.fams && !(fa.families || []).some(x => sp.fams.includes(x))) return false;
  return true;
}
const fieldCoreAvail = (pl) => pl.field.reduce((a, fc) => godFc(fc) ? a : a + (fc.cores || 0) + (pl.soul === fc.uid ? 1 : 0), 0);
const coreHolders = (pl) => pl.field.filter(fc => !godFc(fc) && (fc.cores > 0 || pl.soul === fc.uid)).map(fc => fc.uid);
function payFromReserve(st, p, cost) {  // リザーブのコアでコストを払う（足りなければソウルコアも使う）→ トラッシュへ
  const pl = st.players[p], k = Math.min(cost, pl.cores.reserve);
  pl.cores.reserve -= k; pl.cores.trash += k;
  if (cost > k && pl.soul === "reserve") pl.soul = "trash";
}
// 部品 drawBounce（7期 BS32-029）：お互い、効果で1度に2枚以上ドローしたとき、その効果を発揮した持ち主のスピリット/アルティメット/ネクサス/手札すべてをデッキの下に戻す
function drawBounce(st, p, got) {
  if (!(got >= 2) || !ruleFlags(st, p, "drawBounce").length) return;
  const pl = st.players[p]; log(st, p, "効果で1度に2枚以上ドローした：スピリット/アルティメット/ネクサス/手札すべてをデッキの下に戻す");
  for (const c of pl.field.slice()) { if (c.under === true) continue; if (!pl.field.includes(c)) continue; if (["spirit", "ultimate", "nexus", "brave"].includes(face(c.no, c.side || "A").kind)) leaveField(st, p, c.uid, "deck_bottom"); }
  while (pl.hand.length) pl.deck.push(pl.hand.shift());
}
// 部品 costBanNexus（7期 BS32-052）：相手は、（この決まりを持つ側の）自分のネクサスと同じコストのバースト/マジックを発動/使用できない（flag tgt rule k costBanNexus・kinds）
function costBanNexus(st, p, cost, kind) {
  const x = other(p);
  for (const c of st.players[x].field) for (const [s] of staticActive(st, x, c)) {
    if (s.op !== "flag" || s.tgt !== "rule" || s.k !== "costBanNexus" || !(s.kinds || []).includes(kind)) continue;
    if (st.players[x].field.some(n => n.under !== true && face(n.no, n.side || "A").kind === "nexus" && face(n.no, n.side || "A").cost === cost)) return true;
  }
  return false;
}
function bounceBottom(st, p, fc, zone) { return zone === "hand" && isUnitK(face(fc.no, fc.side || "A").kind) && ruleFlags(st, other(p), "bounceBottomOp").length ? "deck_bottom" : zone; }  // 部品 bounceBottomOp（7期 W4 BS31-X04）：手札に戻る相手のスピリット/アルティメットはデッキの下に戻る
const MARK_W1 = ["markW1", "shinikiTwoW1"];  // 10期 W1：印だけの flag（中身は effects.js の定義が見る。markW1 は読める形にするためだけ）
function leaveField(st, p, uid, zone, toPlayer = null) {  // 4-5-4 置かれていたコアは持ち主のリザーブへ
  const pl = st.players[p], fc = fieldCard(st, p, uid);
  const boom = st.effBy != null && st.effBy !== p && isSpK(face(fc.no, fc.side).kind) ? staticActive(st, p, fc).map(([x]) => x).filter(x => x.op === "flag" && x.tgt === "self" && x.k === "onLeaveByFx") : [];  // W5 onLeaveByFx（BS33-XX02）：相手の効果でフィールドを離れるとき
  if (isSpK(face(fc.no, fc.side).kind) && ["trash", "hand", "deck_bottom", "deck_top", "removed"].includes(zone)) { const lbyW = st.leaveBy != null ? st.leaveBy : st.effBy, fxW = st.effBy != null && st.effBy !== p;  // 9期 W1 部品 onLeaveW1（flag tgt all）：f に合う自分のスピリットが、相手によって（byOpW1）／相手の効果で（byOpFxW1）フィールドを離れるとき、v の手順を行う（BS41-074・BS41-RV003）
    for (const [c0, t] of fieldAllFlags(st, p)) { if (t.k !== "onLeaveW1" || (t.who && t.who !== "me") || (t.selfOnly && c0 !== fc)) continue; if (t.byOpW1 && !(lbyW != null && lbyW !== p)) continue; if (t.byOpFxW1 && !fxW) continue; if (!cardOk(st, p, fc, face(fc.no, fc.side), t.f || {}, true)) continue;
      (st.pend = st.pend || []).push({player: p, reason: `${cnameFc(c0)}：${cnameFc(fc)} がフィールドを離れるときの効果`, auto: {src: c0.uid, no: c0.no, side: c0.side || "A", inline: {steps: JSON.parse(JSON.stringify(t.v || [])), text: t.text || "フィールドを離れるとき"}, pc: 0, ctx: {sel: [], did: true, open: []}}}); } }
  for (const t of boom) (st.pend = st.pend || []).push({player: p, reason: `${cnameFc(fc)}：フィールドを離れるときの効果`, auto: {src: fc.uid, no: fc.no, side: fc.side || "A", inline: {steps: t.v, text: "相手の効果でフィールドを離れるとき"}, pc: 0, ctx: {sel: [], did: true, open: []}}});
  if (isSpK(face(fc.no, fc.side).kind)) for (const t of staticActive(st, p, fc).map(([x]) => x).filter(x => x.op === "flag" && x.tgt === "self" && x.k === "onLeaveAnyW1")) (st.pend = st.pend || []).push({player: p, reason: `${cnameFc(fc)}：フィールドを離れるときの効果`, auto: {src: fc.uid, no: fc.no, side: fc.side || "A", inline: {steps: JSON.parse(JSON.stringify(t.v)), text: "フィールドを離れるときの効果"}, pc: 0, ctx: {sel: [], did: true, open: []}}});  // 10期 W1 onLeaveAnyW1（BS46-072）
  const kouAll = (fc.kou || []).length ? staticActive(st, p, fc).map(([x]) => x).filter(x => x.op === "flag" && x.k === "kouLeaveSummonAll") : [];  // 9期 担当 K：離れる前の印（BS40-X02）
  const kouNxK2 = (fc.kou || []).some(k => face(k.no, k.side || "A").kind === "nexus") && staticActive(st, p, fc).some(([x]) => x.op === "flag" && x.k === "kouLeaveNexusK2");  // 9期 K2 印 kouLeaveNexusK2（BS43-041）：離れる前に見る
  if (st.effBy != null && st.effBy !== p && isSpK(face(fc.no, fc.side).kind)) for (const c of pl.field) for (const [t] of staticActive(st, p, c)) {  // 9期 W7 leaveFxW7（rule・f・v＝手順）：f に合う自分のスピリットが相手の効果でフィールドを離れるとき、v を積む（CB02-016）。持ち主のカードは c
    if (t.op !== "flag" || t.tgt !== "rule" || t.k !== "leaveFxW7" || !cardOk(st, p, fc, face(fc.no, fc.side), t.f || {}, true)) continue;
    (st.pend = st.pend || []).push({player: p, reason: `${cnameFc(c)}：自分のスピリットが相手の効果でフィールドを離れるとき`, auto: {src: c.uid, no: c.no, side: c.side || "A", inline: {steps: t.v, text: t.text || "自分のスピリットが相手の効果でフィールドを離れるとき"}, pc: 0, ctx: {sel: [], did: true, open: []}}}); }
  zone = bounceBottom(st, p, fc, zone);
  pl.field.splice(pl.field.indexOf(fc), 1);
  pl.cores.reserve += fc.cores;
  if (st.effSrc && st.effSrc.burst && st.effBy != null && st.effBy !== p && ["spirit", "ultimate", "token"].includes(face(fc.no, fc.side).kind)) fireEvent(st, "left_by_burst_w10", {owner: st.effBy, card: fc, by: st.effBy});  // 10期 R BS47-XX02
  if (zone === "deck_bottom" && st.effBy != null && st.effBy !== p && st.active === st.effBy && st.step === "attack" && ruleFlags(st, st.effBy, "deckCoreTrashW10").length) {  // 10期 R BSC33-X05：デッキの下に戻る相手のコア合計3個はトラッシュへ（効果ごとに3個：推定）
    const key = `${st.turn}:${st.effSrc && st.effSrc.uid}`; if (!st.deckTrashW10 || st.deckTrashW10.key !== key) st.deckTrashW10 = {key, left: 3};
    const k = Math.min(st.deckTrashW10.left, fc.cores || 0, pl.cores.reserve); if (k) { pl.cores.reserve -= k; pl.cores.trash += k; st.deckTrashW10.left -= k; log(st, p, `コア${k}個はトラッシュに置いた`); } }
  if (fc.brv) braveLeaves(st, p, fc, zone, toPlayer);  // 合体スピリット：ブレイヴを残すか、同じ場所へ
  if ((fc.under || []).length) { pl.trash.push(...fc.under); log(st, p, `${cnameFc(fc)} の下のカード${fc.under.length}枚を破棄した`); fc.under = []; }  // 部品 under（6期）：下のカードはフィールドを離れるとき破棄
  let kou = fc.kou || []; fc.kou = [];  // 煌臨元カードは、離れるとき同じ場所へ（7期〜）
  // 契約カード：相手によってフィールドを離れるとき、魂状態で残る（推定：自動。離れる側の判定は st.leaveBy／st.effBy。コアはスピリットはリザーブへ・ネクサスはボイドへ）
  const lby = st.leaveBy != null ? st.leaveBy : st.effBy, byOp = lby != null && lby !== p, souled = [];
  if (byOp) { const keep = []; for (const k of kou) { if (isContract(face(k.no, k.side || "A"))) souled.push(k); else keep.push(k); } kou = keep; }
  if (pl.soul === uid) pl.soul = "reserve";
  const b = st.battle;
  if (b && (uid === b.attacker || uid === b.blocker)) (b.gone = b.gone || []).push(uid);
  if (fc.merged) { fc.merged.state = "tapped"; pl.field.push(fc.merged); delete fc.merged; log(st, p, "重ねた分身スピリットは、疲労状態で分離した"); }  // 部品 bunMerge
  if (fc.bunCard) { pl.trash.push(fc.bunCard); fc.bunCard = null; }  // 分身スピリットになっていたカードは、フィールドを離れるとき破棄される（5期【分身】）
  if (face(fc.no).kind === "token") return;  // 5-20-2-6
  const card = {uid: fc.uid, no: fc.no, side: "A"}; if (kou.length) card.kouWas = true;
  if (!souled.length && face(fc.no, fc.side).brave && braveTemotoW8(st, fc.owner || p, card, lby)) { for (const k of kou) pl.trash.push(k); return; }  // 9期 W8 CB04-070：スピリット状態のブレイヴ
  if (byOp && isContract(face(fc.no, fc.side))) { souled.push(card); if (face(fc.no).kind === "nexus" && fc.cores) pl.cores.reserve -= fc.cores; }
  if (souled.length) { (pl.souls = pl.souls || []).push(...souled); log(st, p, `${souled.map(c => face(c.no, c.side || "A").name).join("・")} は魂状態になった`); if (souled.includes(card)) { for (const k of kou) pl.trash.push(k); return; } }
  const dest = st.players[toPlayer || fc.owner || p];
  if (zone === "deck_top") dest.deck.unshift(card);
  else if (zone === "deck_bottom") dest.deck.push(card);
  else if (zone === "burst") dest.burst = card;  // フィールドからバーストへ（4期 burstSet）
  else dest[zone].push(card);
  for (const k of kou) { if (zone === "deck_top") dest.deck.unshift(k); else if (zone === "deck_bottom") dest.deck.push(k); else dest[zone === "burst" ? "trash" : zone].push(k); }
  if (kou.length) log(st, p, `${face(card.no, "A").name} の煌臨元${kou.length}枚も同じ場所へ`);
  if (kou.length) kouLeaveQueue(st, p, fc, kou, kouAll, st.effBy != null && st.effBy !== p);  // 9期 担当 K：煌臨元カードを召喚できる（BS40-040・BS40-X02・BS41-X04）
  if (kou.length && kouNxK2 && byOp) (st.pend = st.pend || []).push({player: p, reason: `${face(fc.no, fc.side || "A").name}：相手によってフィールドを離れるとき、煌臨元のネクサスカードを配置できる`, auto: {src: fc.uid, no: fc.no, side: fc.side || "A", inline: {steps: [{op: "kouNxPickK2"}, {op: "summon", tgt: "sel", how: "配置", free: true}], text: "このスピリットの煌臨元になっているネクサスカード1枚を、コストを支払わずに配置できる"}, pc: 0, ctx: {sel: [], did: true, open: [], kouNxK2: kou.filter(k => face(k.no, k.side || "A").kind === "nexus").map(k => k.uid)}}});  // 9期 K2 kouLeaveNexusK2（BS43-041：相手によって＝破壊・消滅・手札/デッキに戻る。公式Q&A BS43-041）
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
  if (t === "summon" && a.card && ruleFlags(st, p, "onlyFxSummonW1").length) { const c0 = st.players[p].hand.find(x => x.uid === a.card); if (c0 && isSpK(face(c0.no, c0.side || "A").kind)) err("効果で、バースト/【アクセル】/創界神ネクサスの効果でしかスピリットカードを召喚できない"); }  // 10期 W1 onlyFxSummonW1（BS46-044）
  if (t === "accel" && ruleFlags(st, p, "magicBanTurn").some(r => r.accelW1)) err("相手の効果で、【アクセル】は使えない");  // 10期 W1 magicBanTurn の accelW1
  if (["magic", "summon", "place", "accel", "burst_set", "kourin", "mirage_set", "kengen"].includes(t) && ruleFlags(st, p, "noHandUseT2").length) err("相手の効果で、手札のカードは使用できない");  // 決まり noHandUseT2（10期 W2 BS47-074。手札の《煌臨》等を含む。推定）
  ACTIONS[t](st, p, a);
  if (t !== "op" && st.step && !["lobby", "order", "mulligan", "over"].includes(st.step)) soulWatch(st, null, null);  // W5
  if (t !== "op") ruleProcess(st);
  // 3期 ブレイヴ：メインステップのコア移動などで合体スピリットが消滅したとき、ブレイヴを残すかをその場で聞く（積んだまま次の効果まで待たせない）
  const q = st.prompt;
  if (!st.winner && st.windows.length && (st.pend || []).some(w => w.soulEv)) { st.windows.push(...st.pend.filter(w => w.soulEv)); st.pend = st.pend.filter(w => !w.soulEv); }  // W5
  if (!st.winner && q && ["main", "attack"].includes(q.kind) && !st.windows.length && !st.after_windows && (st.pend || []).some(w => w.soulEv || w.lvUp || w.auto && w.auto.inline && (w.auto.inline.steps || [])[0] && (["braveStay", "braveSide"].includes(w.auto.inline.steps[0].op) || w.auto.handCap))) {
    st.windows.push(...st.pend); st.pend = []; setAfter(st, {then: "prompt", kind: q.kind, player: q.player});
    if (!nextWindow(st)) windowsDone(st);
  }
}
function actDeck(st, p, a) {
  if (st.step !== "lobby") err("デッキはゲーム開始前にだけ出せる");
  const cards = Array.isArray(a.cards) ? a.cards : parseDeck(a.text || "");
  const errs = checkDeck(cards, st.format, st.free);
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
function resolvePayment(st, p, a, cost, soul2 = false) {  // 11-1-1-5（soul2：ソウルコア1個を2コストとして支払える）
  const pay = {};
  for (const [k, v] of Object.entries(a.pay || {})) if (+v) pay[k] = +v;
  const soul = a.pay_soul || null;
  const total = sum(Object.values(pay)) + (soul ? 1 : 0);
  if (total !== cost && !(soul2 && soul && total + 1 === cost)) err(`支払うコストは ${cost}（今の指定は ${total}）。過剰にも不足にも払えない [11-1-1-5]`);
  const pl = st.players[p];
  for (const loc of Object.keys(pay).concat(soul ? [soul] : []))
    if (loc !== "reserve" && !pl.field.some(fc => fc.uid === loc)) err("コストはフィールドかリザーブのコアで払う");
  for (const loc of Object.keys(pay).concat(soul ? [soul] : [])) if (godFc(pl.field.find(fc => fc.uid === loc))) err("創界神ネクサスのコアは、創界神ネクサスを対象にした効果でしか取り除けない（コストの支払いには使えない）");
  for (const loc of new Set(Object.keys(pay).concat(soul ? [soul] : []))) { const fc = loc !== "reserve" && pl.field.find(x => x.uid === loc); if (fc && hasState(st, p, fc, "coreZeroNoW8") && totalCores(st, p, fc) - (pay[loc] || 0) - (soul === loc ? 1 : 0) < 1) err(`${cnameFc(fc)} のコアは0個にならない（効果）`); }  // 部品 coreZeroNoW8（9期 W8 CB04-030：コストの支払いでも0個にできない）
  for (const [loc, n] of Object.entries(pay)) takeCores(st, p, loc, n);
  if (soul) takeCores(st, p, soul, 1, true);
  pl.cores.trash += sum(Object.values(pay));
  if (soul) pl.soul = "trash";
  for (const loc of new Set(Object.keys(pay).concat(soul ? [soul] : []))) if (loc !== "reserve") payTouched(st, p, loc, false);
}
function fromHand(st, p, uid) {
  const [q, z, c] = cardAt(st, uid);
  if (q !== p || z !== "hand") err("手札のカードを選んで");
  if (c.temoto && ruleFlags(st, p, "temotoBanW1").length) err("効果で、手元のカードは使えない");  // 10期 W1 temotoBanW1（BS45-X03）
  return c;
}
function placeCores(st, p, fc, cores, soulFrom) {
  const pl = st.players[p];
  for (const [loc, v] of Object.entries(cores || {})) {
    const n = +v; if (!n) continue;
    if (loc !== "reserve" && loc !== "void" && !pl.field.some(x => x.uid === loc)) err("置くコアはフィールドかリザーブから");
    if (godFc(pl.field.find(x => x.uid === loc))) err("創界神ネクサスのコアは、創界神ネクサスを対象にした効果でしか取り除けない（置くコアには使えない）");
    if (onlyOwnCoreFace(face(fc.no, fc.side))) continue;  // onlyOwnCore：配置時にもコアを置けない
    takeCores(st, p, loc, n);
    fc.cores += n;
  }
  if (soulFrom && godFc(pl.field.find(x => x.uid === soulFrom))) err("創界神ネクサスのコアは、創界神ネクサスを対象にした効果でしか取り除けない（置くコアには使えない）");
  if (soulFrom) { takeCores(st, p, soulFrom, 1, true); pl.soul = fc.uid; }
  for (const loc of new Set(Object.keys(cores || {}).filter(k => +cores[k]).concat(soulFrom ? [soulFrom] : []))) if (loc !== "reserve" && loc !== "void") payTouched(st, p, loc, false);
  if (fc.cores || pl.soul === fc.uid) payTouched(st, p, fc.uid, true);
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
  for (const x of ["p1", "p2"]) for (const h of st.players[x].field) for (const [s] of staticActive(st, x, h)) if (s.op === "flag" && s.k === "magicBanTemoto") { const k = st.players[x].hand.filter(y => y.temoto && isSpK(face(y.no, y.side || "A").kind) && (face(y.no, y.side || "A").abilities || []).some(z => z.accel)).length; if (f.cost <= k) err(`手元の【アクセル】を持つスピリットカードの枚数（${k}）以下のコストのマジックは使用できない`); }  // W6(8期) magicBanTemoto（BS37-X06）
  for (const ab of f.abilities) if (ab.kind === "magic" && ab.notWhen) {  // 部品 notWhen（4期）：「この効果は、『自分のターン』で使えない」myTurn・「メインステップで使えない」main（この1枚の効果すべて）
    if (ab.notWhen === "myTurn" && st.active === p) err(`${f.name}：自分のターンには使えない`);
    if (ab.notWhen === "main" && st.prompt && st.prompt.kind === "main") err(`${f.name}：メインステップには使えない`);
    if (ab.notWhen === "opAttackOnly" && !(st.active !== p && st.step === "attack")) err(`${f.name}：相手のアタックステップでしか使えない`);  // 6期
    if (ab.notWhen === "ultAtkOnly" && !(st.active === p && st.battle && !st.battle.ended && (() => { const a = st.players[p].field.find(x => x.uid === st.battle.attacker); return a && face(a.no, a.side).kind === "ultimate"; })())) err(`${f.name}：自分のアルティメットがアタックしている間しか使えない`);  // 6期
    if (ab.notWhen === "opPreBlock" && !(st.active !== p && st.step === "attack" && st.battle && !st.battle.blocker && st.prompt && st.prompt.kind === "flash")) err(`${f.name}：相手のアタックステップのブロック前のフラッシュタイミングでしか使えない`);  // opPreBlock（4期 BS18-082）
  }
  { const fl = st.prompt && st.prompt.kind === "flash", ab = f.abilities.find(x => x.kind === "magic" && (x.timing || []).includes(fl ? "flash" : "main"));  // 部品 once（5期）：この効果はターンに1回しか使えない
    if (ab && ab.once) { const U = st.used = st.used || {}, key = `${p}#once#${f.name}#${fl ? "f" : "m"}`; if (U[key] === st.turn) err(`${f.name}：この効果はターンに1回しか使えない`); st.pendOnce = key; } }
  { const mb = st.battle && st.battle.magicBan; if (mb && mb[p] != null && f.cost === mb[p]) err(`このバトル中、コスト${mb[p]}のマジックカードは使えない`); }
  if (magicAccelOnce9W3(st, p)) err("効果で、マジックカード/【アクセル】はターンに1回しか使えない");  // 9期 W3（BSC30-005）  // 部品 battleMagicBan（3期 リボル・アームズ）
  if (costBanNexus(st, p, f.cost, "magic")) err("相手のネクサスと同じコストのマジックカードは使用できない");  // 部品 costBanNexus（7期 BS32-052）
  for (const r of ruleFlags(st, p, "magicBanTurn")) if ((!r.colors || [...(f.attributes || "")].some(ch => r.colors.includes(ch))) && (!r.f || cardOk(st, p, null, f, r.f, true))) err(`このターン中、${r.colors ? "指定された色の" : ""}マジックは使用できない`);  // 部品 magicBanTurn（turnRule）：このターン中、マジックを使用できない（colors：その色のマジックだけ。4期 BS14-112・BS17-083）
  for (const r of ruleFlags(st, p, "magicPayNoField")) for (const k of Object.keys(a.pay || {}).concat(a.pay_soul ? [a.pay_soul] : [])) {  // 部品 magicPayNoField：マジックのコストを、スピリット上（v spirit）／フィールド（v field）のコアでは払えない（3期 ナタ・ゴレム）
    if (k === "reserve" || !(+((a.pay || {})[k] || 0) || a.pay_soul === k)) continue;
    const fc = st.players[p].field.find(x => x.uid === k); if (!fc) continue;
    if (r.v !== "spirit" || isSpK(face(fc.no, fc.side).kind)) err(`このターンは、マジックのコストを${r.v === "spirit" ? "スピリット上" : "フィールド"}のコアでは支払えない`);
  }
  for (const x of [p, other(p)]) for (const fc of st.players[x].field) for (const [s] of staticActive(st, x, fc)) {
    if (s.op !== "flag" || s.tgt !== "rule" || s.k !== "magicRule") continue;
    const who = s.who || "me"; if ((who === "me" && x !== p) || (who === "op" && x === p)) continue;
    const v = s.v || {}, nm = face(fc.no, fc.side).name;
    if (v.once && st.magicUsed && st.magicUsed.turn === st.turn && (st.magicUsed[p] || []).length) err(`${nm}：マジックはターンに1回しか使えない`);
    if (v.all) err(`${nm}：マジックは使えない`);  // 部品 magicRule all（4期）
    if (v.colors && [...(f.attributes || "")].some(ch => v.colors.includes(ch))) err(`${nm}：${v.colors}のマジックは使えない`);  // 部品 magicRule colors（5期 メイズ・ハイドラ）
    if (v.costMax != null && f.cost <= v.costMax) err(`${nm}：コスト${v.costMax}以下のマジックは使えない`);
    if (v.costIn && v.costIn.includes(f.cost)) err(`${nm}：コスト${v.costIn.join("/")}のマジックは使えない`);  // 部品 magicRule costIn（6期）
    if (v.noFree && (a.soul_magic || payCost(st, p, c.no)[0] <= 0)) err(`${nm}：コストを払わなければマジックは使えない`);
    if (v.reserveOnly && (Object.keys(a.pay || {}).some(k => k !== "reserve" && +a.pay[k]) || (a.pay_soul && a.pay_soul !== "reserve"))) err(`${nm}：マジックのコストはすべてリザーブから払う`);  // 1期 螺旋の塔
    if (v.noFlash && st.prompt && st.prompt.kind === "flash") err(`${nm}：フラッシュでマジックは使えない`);
    if (v.noTrashColor) { const cols = new Set(st.players[p].trash.filter(x => face(x.no).kind === "magic").flatMap(x => [...(face(x.no).attributes || "")])); if ([...(f.attributes || "")].some(ch => COLORS.includes(ch) && cols.has(ch))) err(`${nm}：トラッシュにあるマジックと同じ色のマジックは使えない`); }  // 2期 獣皇子バハムンド  // 2期 軍師ショウジョウジ・鎖縛の武舞台
    if (v.rsvTaxW8 && st.players[p].cores.reserve - (+((a.pay || {}).reserve || 0)) - (a.pay_soul === "reserve" ? 0 : 0) < v.rsvTaxW8) err(`${nm}：リザーブのコア${v.rsvTaxW8}個をトラッシュに置かなければマジックは使えない`);  // 9期 W8 CB04-055（支払いのあとに magicTaxW8 で置く）
    if (v.symColor) { const cols = new Set(fieldSymbols(st, p).map(x => x[0])); if (![...(f.attributes || "")].some(ch => cols.has(ch))) err(`${nm}：自分のフィールドのシンボルと同じ色のマジックしか使えない`); }
  }
}
// 初年度：p に効く tgt:"rule" の flag（who：me＝持ち主・op＝相手・both）
// 部品 lifeNoZero の selfTrash（4期 BS14-084）：自分のライフが0になるとき、このネクサスをトラッシュに置いてライフを0にしない。その後ボイドからコア1個をリザーブへ（置くかは聞かない。推定）
// 10期 W1 部品：相手によってライフが減るときの守り。lifeCapW1（rule・min・to）＝1度にmin以上減るとき to 個だけ（BS44-080）。
//   手札の flag lifeSaveHandW1（discard：このカードを破棄して減らさない BS44-042／pay：トラッシュが色 only のとき pay コストで召喚して減らさない BS44-048）。推定：使えるときは自動で使う（相手の効果で減るときだけの discard は isAtk では使わない）
function lifeSaveW1(st, q, hit, isAtk, src) {
  const pl = st.players[q];
  if (hit && src && st.active !== q && st.step === "attack" && ruleFlags(st, q, "lifePerSrcW10").length) {  // 10期 R BS47-080：ターンごとに、相手のスピリット1体・ネクサス1つからはそれぞれ1しか減らない
    let kd = null; try { kd = face(cardAt(st, src)[2].no).kind; } catch (e) {}
    if (kd === "spirit" || kd === "nexus") { if (!st.lifeSrcW10 || st.lifeSrcW10.turn !== st.turn) st.lifeSrcW10 = {turn: st.turn, m: {}}; const k = `${q}:${src}`, left = Math.max(0, 1 - (st.lifeSrcW10.m[k] || 0)); if (hit > left) { hit = left; log(st, q, `効果で、ライフは${hit}しか減らない`); } st.lifeSrcW10.m[k] = (st.lifeSrcW10.m[k] || 0) + hit; }
  }
  if (hit && st.effBy !== q && (st.turnRules || []).some(r => r.turn === st.turn && r.k === "gloriaW10" && r.p === q) && pl.deck.length >= 6 && (st.battle && st.battle.gloriaAskedW10 ? st.battle.gloriaW10 : (st.ans10 || {}).gloria !== false)) {  // 10期 R BSC33-056：デッキの上6枚を除外して、すべて黄1色なら減らない（推定：自動で使う）
    const top = pl.deck.splice(0, 6); pl.removed.push(...top); const ok = top.every(c => (face(c.no, c.side || "A").attributes || "") === "黄"); log(st, q, `グロリアスシールド：デッキの上から6枚を除外した（${top.map(c => face(c.no).name).join("・")}）`); if (ok) { log(st, q, "すべて黄1色なので、ライフは減らない"); hit = 0; } }
  for (const s of ruleFlags(st, q, "lifeCapW1")) if (hit >= (s.min || 2)) { hit = s.to || 1; log(st, q, `効果で、ライフは${hit}しか減らない`); }
  for (const h of pl.hand.slice()) {
    if (!hit) break;
    const t = (face(h.no, h.side || "A").abilities || []).filter(a => a.zone === "hand").flatMap(a => a.steps || []).find(x => x.op === "flag" && x.k === "lifeSaveHandW1"); if (!t) continue;
    if (t.fxOnly && isAtk) continue;
    if (t.min && hit < t.min) continue;
    if (t.trashOnly && !pl.trash.every(c => (face(c.no, c.side || "A").attributes || "") === t.trashOnly)) continue;
    if (t.pay != null) {
      const lv1 = lv1Cost(h); if (pl.cores.reserve < t.pay + lv1 || summonCapped(st, q)) continue;
      pl.cores.reserve -= t.pay; pl.cores.trash += t.pay; hit = 0; log(st, q, `手札の ${face(h.no).name} を召喚して、ライフは減らない（自動）`);
      (st.pend = st.pend || []).push({player: q, reason: `${face(h.no).name} を召喚`, auto: {src: h.uid, no: h.no, side: h.side || "A", inline: {steps: [{op: "selSrc"}, {op: "summon", tgt: "sel", how: "召喚", free: true}], text: "召喚する"}, pc: 0, ctx: {sel: [], did: true, open: []}}});
    } else { pl.hand = pl.hand.filter(x => x !== h); delete h.temoto; pl.trash.push(h); hit = 0; log(st, q, `手札の ${face(h.no).name} を破棄して、ライフは減らない（自動）`); fx(st, "move", q, [h], {from: "hand", to: "trash"}); }
  }
  return hit;
}
function lifeSaveNexus(st, q, hit) {
  const pl = st.players[q], tot = pl.cores.life + (pl.soul === "life" ? 1 : 0); if (hit < tot) return hit;
  for (const c of pl.field.slice()) for (const [s] of staticActive(st, q, c)) if (s.op === "flag" && s.k === "lifeNoZero" && s.v && s.v.selfTrash) {
    moveCard(st, c.uid, "trash"); log(st, q, `${face(c.no).name} をトラッシュに置き、ライフは0にならない`);
    if (!noVoidCore(st, q)) { pl.cores.reserve += 1; log(st, q, "ボイドからコア1個をリザーブに置いた"); }
    return Math.max(0, tot - 1);
  }
  return hit;
}
// 部品 trashImmune（常時 tgt self）・trashLock（rule）（4期）：トラッシュにあるこのカードは効果を受けない／お互いのトラッシュのカードすべては（この効果以外の）効果を受けず、その効果を使えない
function handTrashMuted(st, p, c, zone) { return (zone === "hand" || zone === "trash") && isSpK(face(c.no, c.side || "A").kind) && ruleFlags(st, p, "muteHandTrashSp").length > 0; }  // 部品 muteHandTrashSp（常時 tgt rule who both）：お互いの手札/トラッシュにあるスピリットカードすべての効果は発揮されない（4期 BS18-052）
function trashLocked(st, p, c, srcUid) {
  if ((face(c.no, c.side || "A").abilities || []).some(a => a.kind === "static" && (a.steps || []).some(t => t.op === "flag" && t.k === "trashImmune" && (!t.opOnly || (() => { try { return cardAt(st, srcUid)[0] !== p; } catch (e) { return true; } })())))) return true;  // opOnly：相手の効果だけ（7期 BS46-028）
  if (isSpK(face(c.no, c.side || "A").kind) && ruleFlags(st, p, "trashSpiritLock").length) return true;  // 部品 trashSpiritLock（8期W4 BS35-027）：相手のトラッシュのスピリットカードは効果を受けず、使えない
  return trashLockFor(st, p, c, srcUid).length > 0 && !(st.players[p].field.concat(st.players[other(p)].field).some(fc => fc.uid === srcUid && staticActive(st, cardAt(st, srcUid)[0], fc).some(([t]) => t.k === "trashLock")));
}
// 9期 W1：決まり trashLock の f（そのカードだけ：スピリットカード／スピリット・ブレイヴカード）と ownSrc（そのトラッシュの持ち主の効果だけを受けない。src を渡さないときは「効果を使えない」側として数える）（BS41-027・BS41-062・BS41-077）
function trashLockFor(st, p, c, srcUid) { return ruleFlags(st, p, "trashLock").filter(r => (!r.f || (c && cardOk(st, p, null, face(c.no, c.side || "A"), r.f, true))) && (!r.ownSrc || srcUid === undefined || (() => { try { return cardAt(st, srcUid)[0] === p; } catch (e) { return false; } })())); }
// 部品 noBraveBp（4期 BS14-090）：「合体しているスピリットすべての『合体時BP+』を0として扱う」。BP の計算から呼ぶので staticActive を通さず、場のカードの効果と Lv だけを見る
function noBraveBp(st, p) {  // p：合体しているスピリットの持ち主（who op の効果は相手のスピリットだけ。burstReq：効果の持ち主がバーストをセットしているとき。4期 P054）
  if ((st.turnRules || []).some(r => r.turn === st.turn && r.k === "noBraveBp" && ruleWho(r, p))) return true;  // turnRule noBraveBp：このターン中（5期 BS22-055）
  for (const q of Object.keys(st.players)) for (const c of st.players[q].field) { const fa = face(c.no, c.side || "A"); if (!["nexus", "spirit"].includes(fa.kind)) continue;
    const ab = (fa.abilities || []).find(a => a.kind === "static" && (a.steps || []).some(t => t.op === "flag" && t.k === "noBraveBp")); if (!ab || !lvOk(ab, level(st, q, c))) continue;
    const t = ab.steps.find(t => t.k === "noBraveBp"); if (t.who === "op" && p === q) continue; if (t.burstReq) { const b = st.players[q].burst; if (!b || b.open) continue; }
    return true; }
  return false;
}
let nullDepth = 0;
// 部品 flagNull（BS24-X08）：相手の（f に合う）カードの決まり ks を無効にする。x のカード c が持つ決まり s が、相手の flagNull に当たるか
function flagNulled(st, x, c, s) {
  if (nullDepth || s.k === "flagNull") return false; nullDepth++;
  try { for (const d of st.players[other(x)].field) for (const [t] of staticActive(st, other(x), d)) if (t.op === "flag" && t.k === "flagNull" && t.tgt === "rule" && (t.ks || []).includes(s.k) && cardOk(st, x, c, face(c.no, c.side || "A"), t.f || {}, true)) return true; return false; }
  finally { nullDepth--; }
}
function groupFlagsRule(st, p, k) { return ruleFlags(st, p, k).length > 0; }
const RED_BLOCKS = new Set(["noKourin", "noSummonF", "noSummonFW2", "noFreeSummon", "noFreeSummonAll9W3", "noFxSummon", "noFreeFxSummon", "noFreeBrave"]);
function ruleFlags(st, p, k) {
  if (k === "noLifeCore") { const a = ruleFlags0(st, p, k), r = ruleFlags0(st, p, "redCardW10"); return r.length ? a.concat(r) : a; }  // 10期 R CB07-057：ソウルコア以外のコアをライフに置けない
  const out = ruleFlags0(st, p, k);
  if (out.length && RED_BLOCKS.has(k) && (st.stays || []).some(y => y.p === p && y.name === "レッドカード")) { const own = new Set((st.players[p].field.concat([])).map(c => c.uid)); return out.filter(r => ruleFromSelfW10(st, p, k, r)); }  // レッドカード：相手の「召喚/《煌臨》できない」は発揮されない
  return out;
}
function ruleFromSelfW10(st, p, k, r) { if (r.p != null) return r.p === p; for (const c of st.players[p].field) for (const [s] of staticActive(st, p, c)) if (s === r || (s.k === r.k && s.tgt === "rule" && s.who !== "op")) return true; return false; }
function ruleFlags0(st, p, k) {
  const out = [];
  for (const r of st.turnRules || []) if (r.turn === st.turn && r.k === k && ((r.who === "me") === (r.p === p) || r.who === "both") && (!r.battle || (!!st.battle && st.battle.attacker === r.battle))) out.push(r);  // r.battle：そのバトルの間だけ（6期【分散】）  // このターン中だけの決まり（皇帝アンプルール）
  for (const r of st.longRules || []) if (r.ks.includes(k) && !(r.from && st.turn < r.from) && !(r.toTurn && st.turn > r.toTurn) && ((r.who === "me") === (r.p === p) || r.who === "both")) out.push(r);  // 部品 longRule：「『自分のエンドステップ』をN回行うまで」の決まり（3期 ルナティックシール）
  for (const x of [p, other(p)]) for (const c of st.players[x].field.concat(mirageFc(st, x), soulFc(st, x))) for (const [s] of staticActive(st, x, c)) {
    if (s.op !== "flag" || s.tgt !== "rule" || s.k !== k) continue;
    const who = s.who || "me"; if ((who === "me" && x !== p) || (who === "op" && x === p)) continue;
    if (k !== "flagNull" && flagNulled(st, x, c, s)) continue;
    out.push(s);
  }
  for (const x of [p, other(p)]) for (const c of st.players[x].trash) for (const ab of face(c.no, c.side || "A").abilities || []) if (ab.zone === "trashRule" && ab.kind === "static") for (const s of ab.steps || []) {  // 部品 zone trashRule：トラッシュにあるあいだの決まり（7期 BS50-001「このカードがトラッシュにある間、〜」）
    if (s.op !== "flag" || s.tgt !== "rule" || s.k !== k) continue;
    const who = s.who || "me"; if ((who === "me" && x !== p) || (who === "op" && x === p)) continue;
    out.push(s);
  }
  for (const x of [p, other(p)]) for (const c of st.players[x].hand) if (c.temoto) for (const ab of face(c.no, c.side || "A").abilities || []) if (ab.zone === "temoto" && ab.kind === "static") for (const s of ab.steps || []) {  // 部品 zone temoto：手元にあるあいだの決まり（7期 BS42「このスピリットカードが手元にある間、〜」）
    if (s.op !== "flag" || s.tgt !== "rule" || s.k !== k) continue;
    const who = s.who || "me"; if ((who === "me" && x !== p) || (who === "op" && x === p)) continue;
    out.push(s);
  }
  return out;
}
// ログ用：ruleFlags が返した決まりを出しているカードの名前（場の常在効果なら「〇〇 の効果」。見つからなければ null）
function ruleSrcName(st, s) {
  for (const x of ["p1", "p2"]) for (const c of st.players[x].field) for (const [t] of staticActive(st, x, c)) if (t === s) return `${face(c.no, c.side).name} の効果`;
  return null;
}
let famDepth = 0, costAlsoDepth = 0;
function noFamNow(st, q, fc) { famDepth++; try { return ["spirit", "token"].includes(face(fc.no, fc.side).kind) && ruleFlags(st, q, "noFam").some(r => r.all || totalCores(st, q, fc) <= 2); } catch (e) { return false; } finally { famDepth--; } }
function famAsOf(st, q, fc) { famDepth++; try { const fa = face(fc.no, fc.side); return groupFlags(st, q, fc, "famAs").map(s => s.v).concat(staticActive(st, q, fc).filter(([s]) => s.op === "flag" && s.k === "famAs" && s.tgt === "self").map(([s]) => s.v)).flatMap(v => v === "$mine" ? st.players[q].field.filter(x => x !== fc && isSpK(face(x.no, x.side).kind)).flatMap(x => face(x.no, x.side).families || []) : [v]).concat(fxOf(fc, "famAs").map(x => x.v)).concat((st.turnRules || []).filter(r => r.turn === st.turn && r.k === "famGive" && r.p === q && (fa.families || []).some(x => r.from.includes(x))).map(r => r.v)); } catch (e) { return []; } finally { famDepth--; } }
// 初年度「このスピリットは〜のスピリットとしても扱う」：色を足す
let colorDepth = 0;
let ULT_COND = false, ULT_COND_IN = false;  // アルティメットの召喚条件を見ている間（部品 ultCondColor）
const hasStepK = (fa, k) => (fa.abilities || []).some(a => (a.steps || []).some(t => t.k === k));
function temotoIma(st, p, c) { return st && p && st.players && st.battle && st.battle.attacker === c.uid && !!c.brv && c.cores >= 2 && hasStepK(face(c.no, c.side || "A"), "temotoBraveFx") ? st.players[p].hand.filter(h => h.temoto && face(h.no).brave && (face(h.no).families || []).includes("異魔神")) : []; }  // 部品 temotoBraveFx（8期W3 BS39-X04。推定：合体中でコア2個以上のアタック中）
function attrOf(st, q, fc, fa) {
  let a = fa.attributes || "";
  if (st && ULT_COND && fc && !ULT_COND_IN) { ULT_COND_IN = true; try { for (const [x] of staticActive(st, q, fc)) if (x.op === "flag" && x.k === "ultCondColor" && x.tgt === "self") a += x.any ? "赤紫緑白黄青" : x.v; } catch (e) {} finally { ULT_COND_IN = false; } }  // 部品 ultCondColor（6期）：アルティメットの召喚条件を見るときだけ色を足す
  for (const b of bravesOf(fc)) a += braveFace(b).attributes || "";  // 合体中はブレイヴの色を足す
  if (st && st.players && fc && hasStepK(face(fc.no, fc.side || "A"), "temotoBraveColor")) for (const h of st.players[q].hand) if (h.temoto && face(h.no).brave) a += face(h.no).attributes || "";  // 部品 temotoBraveColor（8期W3 BS39-X04）
  if (!fc || colorDepth > 0) return a;
  colorDepth++;
  try { for (const x of fxOf(fc, "colorAs")) a += x.v; for (const [s] of staticActive(st, q, fc)) if (s.op === "flag" && s.k === "colorAs" && s.tgt === "self") a += s.v; for (const s of groupFlags(st, q, fc, "colorAs")) a += s.v; if (face(fc.no, fc.side).kind === "nexus") for (const s of ruleFlags(st, q, "nexusColorAs")) a += s.v; }  // tgt all の colorAs も・部品 nexusColorAs：自分のネクサスを〜のネクサスとしても扱う（3期 ヒノキ・ゴレム）
  catch (e) {} finally { colorDepth--; }
  if (allWhiteOn(st, q)) a = "白";  // W5 allWhite（BS34-036）
  colorDepth++; try { if (fxOf(fc, "colorNone").length || hasState(st, q, fc, "colorNone")) a = ""; } catch (e) {} finally { colorDepth--; }  // 部品 colorNone：色を無いものとして扱う（3期 BS13）
  return a;
}
// 部品 bpLeEvLv1・costEqSel0・costLeSelf：「そのスピリットのLv1BP以下」「その破壊したスピリットと同じコスト」「このスピリットのコスト以下」を数に（3期）
function resolveF(st, p, A, f0) {
  if (f0 && f0.famSameEv) { const g = Object.assign({}, f0); delete g.famSameEv; let fm = []; try { const at = cardAt(st, A.ctx.ev); fm = face(at[2].no, at[2].side || "A").families || []; } catch (e) {} g.fam = fm.length ? fm : ["$none"]; f0 = g; }  // 絞り f.famSameEv：出来事のカードと同じ系統（8期 BS38-RV X05）
  const f = Object.assign({}, f0), cardOf = u => { try { return cardAt(st, u)[2]; } catch (e) { return null; } };
  if (Array.isArray(f.anyOf) && f.anyOf.some(g => g && g.costLtEv)) f.anyOf = f.anyOf.map(g => { if (!g || !g.costLtEv) return g; const g2 = Object.assign({}, g), c = cardOf(A.ctx.ev); delete g2.costLtEv; g2.costMax = c ? (face(c.no, c.side).cost || 0) - 1 : -1; return g2; });  // anyOf の中の costLtEv（6期 BS26-067）
  if (f.colorKwEv) { delete f.colorKwEv; const c = cardOf(A.ctx.ev), cols = new Set(); if (c) for (const ab of face(c.no, c.side).abilities || []) if (ab.kw === f.kwName || !f.kwName) for (const t of ab.steps || []) if (t.op === "flag" && t.k === "magicNegate" && t.colors) for (const ch of t.colors) cols.add(ch); f.colorIn = cols.size ? [...cols] : ["?"]; delete f.kwName; }  // 部品 colorKwEv：出来事のカードの【氷壁】と同じ色（4期 BS16-036。推定：印刷の【氷壁】だけ見る）
  if (f.bpLeEvLv1) { delete f.bpLeEvLv1; const c = cardOf(A.ctx.ev), lv = c && (face(c.no, c.side).levels || [])[0]; f.bpMax = lv ? lv[2] : -1; }
  if (f.famUTrash) { delete f.famUTrash; const fs = new Set(); for (const u of A.ctx.uCards || []) { const c = cardOf(u); if (c) for (const y of face(c.no, c.side || "A").families || []) fs.add(y); } f.fam = fs.size ? [...fs] : ["（なし）"]; }  // 部品 famUTrash：Uトリガーでトラッシュに置いたカードと同じ系統を持つ（6期 BS30-053）
  if (f.bpLeSel0Lv1W4) { delete f.bpLeSel0Lv1W4; let l = null; try { const c = cardAt(st, (A.ctx.sel0 || [])[0])[2]; l = (face(c.no, c.side || "A").levels || [])[0]; } catch (e) {} f.bpMax = l ? l[2] : -1; }  // 10期 W4 絞り bpLeSel0Lv1W4：控えたカードの Lv1BP 以下（CB07-056）
  if (f.colorOfSel0W4) { delete f.colorOfSel0W4; let cs = []; try { const c = cardAt(st, (A.ctx.sel0 || [])[0])[2]; cs = [...(face(c.no, c.side || "A").attributes || "")].filter(ch => "赤紫緑白黄青".includes(ch)); } catch (e) {} f.colorIn = cs.length ? cs : ["無"]; }  // 10期 W4 絞り colorOfSel0W4：控えたカードと色が一致（CB07-062）
  if (f.bpLeSel0) { delete f.bpLeSel0; let b = null; try { const at = cardAt(st, (A.ctx.sel0 || [])[0]); b = bp(st, at[0], at[2]); } catch (e) {} f.bpMax = b == null ? -1 : b; }  // 部品 bpLeSel0：控えたスピリットのBP以下（7期 BS32-062）
  if (f.costLeSel0) { delete f.costLeSel0; const c = cardOf((A.ctx.sel0 || [])[0]); f.costMax = c ? face(c.no, c.side).cost : -1; }  // 部品 costLeSel0：控えたカードのコスト以下（5期 BS22-084）
  if (f.costLeEv) { delete f.costLeEv; const c = cardOf(A.ctx.ev); f.costMax = c ? (face(c.no, c.side).cost || 0) : -1; }  // 部品 costLeEv：出来事のカード（破壊されたスピリットなど）のコスト以下（7期）
  if (f.costGtEv) { delete f.costGtEv; const c = cardOf(A.ctx.ev); f.costMin = c ? (face(c.no, c.side).cost || 0) + 1 : 1e9; }  // 部品 costGtEv：出来事のカードよりコストの高い（8期 W5 BSC26-027）
  if (f.costLeLife) { delete f.costLeLife; f.costMax = st.players[p].cores.life + (st.players[p].soul === "life" ? 1 : 0); }  // 部品 costLeLife：自分のライフのコアの数以下のコスト（8期 W5 BSC25-036）
  if (f.costLtEv) { delete f.costLtEv; const c = cardOf(A.ctx.ev); f.costMax = c ? (face(c.no, c.side).cost || 0) - 1 : -1; }  // 部品 costLtEv：出来事のカードよりコストの低い（5期 BS22-X02）
  if (f.nameSel0) { delete f.nameSel0; const c = cardOf((A.ctx.sel0 || [])[0]); f.nameIn = c ? [face(c.no, c.side).name] : []; }  // 部品 nameSel0：控えたスピリットと同じカード名（7期 BS31-103）
  if (f.costP1Sel0) { delete f.costP1Sel0; const c = cardOf((A.ctx.sel0 || [])[0]); f.cost = c ? (face(c.no, c.side).cost || 0) + 1 : -1; }  // 絞り costP1Sel0：控えたカードのコスト+1（10期 W3 CB06-028）
  if (f.costEqSel0) { delete f.costEqSel0; const c = cardOf((A.ctx.sel0 || [])[0]); f.cost = c ? face(c.no, c.side).cost : -1; }
  if (f.costEqMilled) { delete f.costEqMilled; f.costIn = (st.lastMilled || []).slice(0, 1).map(no => face(no).cost); if (!f.costIn.length) f.costIn = [-1]; }
  if (f.costLeSelf) { delete f.costLeSelf; const c = cardOf(A.src); f.costMax = c ? face(c.no, c.side).cost : -1; }
  if (f.costLeMine) { const g = f.costLeMine; delete f.costLeMine; f.costMax = st.players[p].field.filter(x => isSpK(face(x.no, x.side).kind) && cardOk(st, p, x, face(x.no, x.side), g)).length; }  // 部品 costLeMine：「〜を持つ自分のスピリットの体数以下のコスト」（6期 BS26-042）
  if (f.colorSelfW8) { delete f.colorSelfW8; const fc = st.players[p].field.find(x => x.uid === A.src), cs = fc ? [...new Set([...attrOf(st, p, fc, face(fc.no, fc.side))].filter(ch => "赤紫緑白黄青".includes(ch)))] : []; f.colorIn = cs.length ? cs : ["（なし）"]; }  // 部品 colorSelfW8：このスピリット（合体スピリットはブレイヴの色も）と同じ色（9期 W8 CB04-065・Q&A）
  if (f.colorSelfSym) { delete f.colorSelfSym; const fc = st.players[p].field.find(x => x.uid === A.src), cs = new Set(); if (fc) for (const y of symsOf(fc, st)) for (const ch of y) if ("赤紫緑白黄青".includes(ch)) cs.add(ch); f.colorIn = cs.size ? [...cs] : ["（なし）"]; }  // 部品 colorSelfSym：このスピリットのシンボルと同じ色（7期 BS35-071）
  if (f.costLeSumMine) { const g = Object.assign({}, f.costLeSumMine); delete f.costLeSumMine; const ns = g.notSelf; delete g.notSelf; f.costMax = st.players[p].field.filter(x => isSpK(face(x.no, x.side).kind) && !(ns && A && x.uid === A.src) && cardOk(st, p, x, face(x.no, x.side), g)).reduce((a, x) => a + (face(x.no, x.side).cost || 0), 0); }  // 部品 costLeSumMine：「〜を持つ自分のスピリットのコスト合計以下」（7期 BS33-057）
  if (f.costLeMyNexus) { delete f.costLeMyNexus; f.costMax = st.players[p].field.filter(x => face(x.no, x.side).kind === "nexus").length; }  // 部品 costLeMyNexus：自分のネクサスの数以下のコスト（5期 BS21-083）
  if (f.costLtSelf) { delete f.costLtSelf; const c = cardOf(A.src); f.costMax = c ? (face(c.no, c.side).cost || 0) - 1 : -1; }  // 部品 costLtSelf：このスピリットよりコストの低い（5期 BS20-061）
  // 部品 bpLeSelf・bpTopOp・costLowOp・costEqFam：「このスピリットのBP以下」（破壊時は破壊されたときのBP）「相手のフィールドで最もBPの高い／コストが低い」「系統：○を持つ自分のスピリットと同じコスト」（3期）
  if (f.bpLeSelf) { delete f.bpLeSelf; let b = null; try { const at = cardAt(st, A.src); b = at[1] === "field" ? bp(st, at[0], at[2]) : null; } catch (e) {} if (b == null) b = (st.bpWas || {})[A.src]; f.bpMax = b == null ? -1 : b; }
  if (f.bpTopOp || f.costLowOp) { const q = other(p), sps = st.players[q].field.filter(x => isSpK(face(x.no, x.side).kind));
    if (f.bpTopOp) { delete f.bpTopOp; f.bpMin = sps.length ? Math.max(...sps.map(x => bp(st, q, x))) : 1e9; }
    if (f.costLowOp) { delete f.costLowOp; f.costMax = sps.length ? Math.min(...sps.map(x => face(x.no, x.side).cost || 0)) : -1; } }
  if (f.lvTopOp) { delete f.lvTopOp; const q = other(p), sps = st.players[q].field.filter(x => isSpK(face(x.no, x.side).kind)); f.lvMin = sps.length ? Math.max(...sps.map(x => level(st, q, x))) : 99; }  // 部品 lvTopOp：相手のフィールドで最もLvの高い（5期 SD13-005）
  if (f.costLeTemoto) { const k = st.players[p].hand.filter(h => h.temoto && cardOk(st, p, null, face(h.no, h.side || "A"), f.costLeTemoto, true)).length; delete f.costLeTemoto; f.costMax = Math.min(f.costMax ?? 1e9, k); }  // 部品 costLeTemoto（7期 BS38-045：自分の手元の〜カードの枚数以下のコストの）
  if (f.coreTopAllW7) { const sps = [p, other(p)].flatMap(q => st.players[q].field.filter(x => isSpK(face(x.no, x.side).kind)).map(x => totalCores(st, q, x))); delete f.coreTopAllW7; f.coresMin = sps.length ? Math.max(...sps) : 1e9; }  // 9期 W7 coreTopAllW7（CB02-036）：お互いのスピリットの中で最もコアの多い
  if (f.coreTopOp) { const q = other(p), sps = st.players[q].field.filter(x => isSpK(face(x.no, x.side).kind) || face(x.no, x.side).kind === "ultimate"); delete f.coreTopOp; f.coresMin = sps.length ? Math.max(...sps.map(x => totalCores(st, q, x))) : 1e9; }  // 部品 coreTopOp（7期 BS38-RV006：最もコアの置かれている）
  if (f.costTopOp || f.bpLowOp) { const q = other(p), sps = st.players[q].field.filter(x => isSpK(face(x.no, x.side).kind) || (f.ult || f.spu) && face(x.no, x.side).kind === "ultimate");  // 6期「最もコストの高い」「最もBPの低い」
    if (f.costTopOp) { delete f.costTopOp; f.costMin = sps.length ? Math.max(...sps.map(x => face(x.no, x.side).cost || 0)) : 1e9; }
    if (f.bpLowOp) { delete f.bpLowOp; f.bpMax = sps.length ? Math.min(...sps.map(x => bp(st, q, x))) : -1; } }
  // 部品 bpLeEv・lvEqSelf・costLeEvCost（4期）：「そのスピリットのBP以下」（出来事のカード）「このスピリットと同じLv」「破壊したネクサスのコスト」
  if (f.bpLeEv) { delete f.bpLeEv; let b = null; try { const at = cardAt(st, A.ctx.ev); b = at[1] === "field" ? bp(st, at[0], at[2]) : null; } catch (e) {} if (b == null) b = (st.bpWas || {})[A.ctx.ev]; f.bpMax = b == null ? -1 : b; }
  if (f.lvEqSelf) { delete f.lvEqSelf; let l = null; try { const at = cardAt(st, A.src); l = at[1] === "field" ? level(st, at[0], at[2]) : null; } catch (e) {} if (l == null) l = ((st.lastDestroy || {})[A.src] || {}).lv; f.lv = l == null ? -1 : l; }
  if (f.nameEqSel) { delete f.nameEqSel; let nm = null; try { const at = cardAt(st, (A.ctx.sel || [])[0]); nm = face(at[2].no, at[2].side || "A").name; } catch (e) {} f.names = [nm || "\u0000"]; }  // 部品 nameEqSel（4期 BS17-074）：選んだスピリットと同じカード名
  if (f.bpMaxPlusAtkW4) { const g = f.bpMaxPlusAtkW4; delete f.bpMaxPlusAtkW4; let add = 0; try { const b = st.battle, at = b && cardAt(st, b.attacker); if (at && at[0] === p && face(at[2].no, at[2].side).name.includes(g.nameHas)) add = bp(st, p, at[2]); } catch (e) {} f.bpMax = g.base + add; }  // 10期 W4 絞り bpMaxPlusAtkW4：BP base＋アタックしている「nameHas」のBP以下（CB08-076）
  if (f.costMaxPlusW4 != null) { f.costMax = f.costMaxPlusW4 + (A.ctx.mult || 0); delete f.costMaxPlusW4; }  // 10期 W4 絞り costMaxPlusW4：コスト N＋直前の count の数以下（CB08-X04）
  if (f.costTopOtherW4) { delete f.costTopOtherW4; const cs = [p, other(p)].flatMap(q => st.players[q].field.filter(x => x.uid !== A.src && isSpK(face(x.no, x.side).kind)).map(x => curCost(st, q, x))); f.costMin = cs.length ? Math.max(...cs) : 1e9; }  // 10期 W4 絞り costTopOtherW4：このカード以外でコストが最も高い
  if (f.famOfSel0W4) { delete f.famOfSel0W4; let fm = []; try { const c = cardAt(st, (A.ctx.sel0 || [])[0])[2]; fm = face(c.no, c.side || "A").families || []; } catch (e) {} f.fam = fm.length ? fm : ["無し"]; }  // 10期 W4 絞り famOfSel0W4：控えたカードと同じ系統（CB07-050）
  if (f.famShareEv) { delete f.famShareEv; let fa0 = null; try { const at = cardAt(st, A.ctx.ev); fa0 = face(at[2].no, at[2].side || "A"); } catch (e) {} f.fam = fa0 && (fa0.families || []).length ? fa0.families.slice() : ["\u0000"]; }  // 部品 famShareEv（4期 BS16-027）：出来事のカード（破壊されたスピリットなど）と同じ系統
  if (f.costLeSyms) { const c = f.costLeSyms; delete f.costLeSyms; f.costMax = fieldSymbols(st, p).filter(([x]) => x.startsWith(c)).length; }  // 部品 costLeSyms（4期 BS18-083）：自分の（色の）シンボルの合計以下のコスト
  if (f.costEqFam) { const fam = f.costEqFam; delete f.costEqFam; f.costIn = st.players[p].field.filter(x => isSpK(face(x.no, x.side).kind) && cardOk(st, p, x, face(x.no, x.side), {fam}, true)).map(x => face(x.no, x.side).cost || 0); if (!f.costIn.length) f.costIn = [-1]; }
  return f;
}
const trashNameOf = fa => { for (const ab of fa.abilities || []) for (const t of ab.steps || []) if (t.op === "trashName") return t.v; return null; };
// 部品 noVoidCore（決まり）：コアステップ以外でボイドからフィールド／リザーブにコアを置けない（3期 蒼天大聖モンゴクウ）
function blueOnly(st, p, no, side) { return ruleFlags(st, p, "blueOnlyGain").length > 0 && !(face(no, side || "A").attributes || "").includes("青"); }  // W5 blueOnlyGain（BS33-XX02）
function noVoidCore(st, p, A) { if (st.step !== "core" && A && A.no && blueOnly(st, p, A.no, A.side)) { log(st, p, "青以外の効果では、ボイドからコアを増やせない"); return true; } const sk = A && A.no ? face(A.no, A.side).kind : null; if (st.step === "core" || !ruleFlags(st, p, "noVoidCore").filter(f => !f.kinds || (sk && f.kinds.includes(isSpK(sk) ? "spirit" : sk))).length) return false;  /* kinds：その種類の効果だけ（4期 BS18-063） */ log(st, p, "ボイドからコアを置けない（効果）"); return true; }
// 初年度「ネクサスは破壊されない／相手の効果では破壊されない」
function noFxDestroy(st, q, fc, by, kind) {  // 部品 noFxDestroy：このスピリットは（相手の）効果で破壊されない（6期）
  const ok = s => s.op === "flag" && s.k === "noFxDestroy" && (!s.opOnly || by !== q) && (!s.kinds || s.kinds.includes(kind));  // kinds：その種類の効果でだけ（6期「相手のスピリット/マジックの効果では破壊されない」）
  if (!(fxOf(fc, "noFxDestroy").some(x => !x.opOnly || by !== q) || staticActive(st, q, fc).some(([s]) => ok(s) && s.tgt !== "all") || groupFlags(st, q, fc, ok).length)) return false;
  log(st, q, `${cnameFc(fc)} は効果で破壊されない`); return true;
}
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
// 部品 summonTapHelp（常時 tgt self）：f に合うスピリットカードを召喚するとき、このカードを疲労させることで、リザーブから v コストまでを支払ったものとする（shinsoku：【神速】で召喚するときだけ・once：ターンに1回。4期 BS16-021・BS17-062）
function tapHelpers(st, p, c) {
  const f = face(c.no), out = [], isMg = f.kind === "magic";  // type: "magic"：マジックを使用するとき（5期 BS19-054）
  // 10期 R tapOtherHelpW10（BS46-079）：f に合うアルティメットを召喚するとき、自分のスピリット/アルティメット1体を疲労させて v コスト支払ったものとする
  if (!isMg && st.active === p && st.step === "main") for (const h of st.players[p].field) for (const [s] of staticActive(st, p, h)) if (s.op === "flag" && s.k === "tapOtherHelpW10" && cardOk(st, p, null, f, s.f || {}, true) && (!s.type || f.kind === s.type))
    for (const x of st.players[p].field) { const xk = face(x.no, x.side).kind; if (x.state === "up" && (isSpK(xk)) && !out.some(o => o.uid === x.uid)) out.push({uid: x.uid, v: s.v, once: false, how: "tap", grp: "tapOtherW10"}); }
  for (const ab of f.abilities || []) for (const t of ab.kind === "static" ? ab.steps : []) if (t.op === "costmod" && t.discardUpToW10) for (const h of st.players[p].hand) if (!h.temoto && h.uid !== c.uid) out.push({uid: h.uid, v: 1, max: t.discardUpToW10, once: false, how: "discardW10"});  // 10期 BS46-10thX03：破棄する手札を選ぶ
  if (!isSpK(f.kind) && !isMg) return out;
  for (const ab of f.abilities || []) for (const t of ab.kind === "static" ? ab.steps : []) if (t.op === "costmod" && t.destroyHelp) for (const h of st.players[p].field) if (isSpK(face(h.no, h.side).kind) && cardOk(st, p, h, face(h.no, h.side), t.destroyHelp.f || {}, true)) out.push({uid: h.uid, v: t.destroyHelp.v, once: false, how: "destroy", max: t.destroyHelp.max});  // 部品 costmod destroyHelp（8期W3 BS39-040）：召喚するとき、f に合う自分のスピリットを max 体まで破壊して、1体につきコスト-v
  for (const h of st.players[p].field) {
    for (const [s] of staticActive(st, p, h)) if (s.op === "flag" && s.k === "summonTapHelp" && (s.type === "magic") === isMg && (s.how || h.state === "up") && (!s.shinsoku || (st.prompt && st.prompt.kind === "flash")) && (!s.once || (st.used || {})[`${p}:${h.uid}#th`] !== st.turn) && cardOk(st, p, null, f, s.f || {}, true)) {
      if (s.how === "braveDestroy" && !h.brv) continue;
      out.push({uid: h.uid, v: s.how === "braveDestroy" ? braveCost(h.brv) : s.v || 0, once: !!s.once, how: s.how || "tap", noTrig: !!s.noTrig}); break; } }
  // 9期 W6 状態 summonHelpW6（常時 tgt self）：f に合うスピリットカードを召喚するとき、how tapRedAll＝このカードを疲労させて軽減すべてを満たしたものとする（CB01-056）／killUnfused＝自分の合体していないスピリット1体を破壊して、そのコスト1につきコスト-1（ターンに1回。CB01-052）
  if (!isMg) for (const h of st.players[p].field) for (const [s] of staticActive(st, p, h)) { if (s.op !== "flag" || s.k !== "summonHelpW6" || !cardOk(st, p, null, f, s.f || {}, true)) continue;
    if (s.how === "tapRedAll" && h.state === "up") out.push({uid: h.uid, v: 0, once: false, how: "tapRedAllW6"});
    if (s.how === "killUnfused" && (st.used || {})[`${p}:${h.uid}#kuW6`] !== st.turn) for (const x of st.players[p].field) if (x.uid !== c.uid && isSpK(face(x.no, x.side).kind) && !x.brv && !out.some(o => o.uid === x.uid)) out.push({uid: x.uid, v: curCost(st, p, x), once: true, how: "killUnfusedW6", nx: h.uid}); }
  // 部品 summonNexusHelp（turnRule・5期 BS23-084）：このターン中、召喚するとき、回復状態のネクサスを好きなだけ疲労させて、1つにつき1コスト支払ったものとする
  if (!isMg && (st.turnRules || []).some(r => r.turn === st.turn && r.k === "summonNexusHelp" && ruleWho(r, p))) for (const h of st.players[p].field) if (h.state === "up" && face(h.no, h.side).kind === "nexus") out.push({uid: h.uid, v: 1, once: false, how: "tap"});
  // 部品 summonNexusHelpName（常時 tgt rule。7期 W4 BS32-047）：name のカードを召喚するとき、回復状態のネクサスを好きなだけ疲労させて、1つにつき1コスト支払ったものとする
  if (!isMg && ruleFlags(st, p, "summonNexusHelpName").some(r => r.name === f.name)) for (const h of st.players[p].field) if (h.state === "up" && face(h.no, h.side).kind === "nexus" && !out.some(x => x.uid === h.uid)) out.push({uid: h.uid, v: 1, once: false, how: "tap"});
  return out;
}
// 6期《召喚条件：…》：アルティメットを召喚できるか（能力 kind summonCond の c）
// 場のカードの今のコスト（「コストN以上のアルティメット」など。6期 Uトリガーの比べに使う）
// 場のカードの今のコスト（合体中はブレイヴのコストを足す。costPlus も）。6期 Uトリガーの比べるコスト
let costAsDepth = 0;
function costAsOf(st, p, fc) {  // 部品 costAs（6期）：「〜すべてをコストNとして扱う」（常時 tgt all）・「〜N体をコストNとして扱う」（tgt sel）。元のコストのかわり
  if (costAsDepth) return null; costAsDepth++;
  try { const g = groupFlags(st, p, fc, "costAs").map(x => x.v).concat(fxOf(fc, "costAs").map(x => x.v), staticActive(st, p, fc).filter(([x]) => x.op === "flag" && x.k === "costAs" && x.tgt === "self").map(([x]) => x.v)); return g.length ? g[g.length - 1] : null; } catch (e) { return null; } finally { costAsDepth--; }  // costAs の tgt self：このスピリットをコストNとして扱う（9期 W2 P17-15）
}
function underCut(st, p, fc) { if (!(fc.under || []).length || face(fc.no, fc.side).kind !== "ultimate") return 0; return ["p1", "p2"].some(w => w !== p && st.players[w].field.some(h => staticActive(st, w, h).some(([t]) => t.op === "flag" && t.k === "costPerUnder"))) ? fc.under.length : 0; }  // 部品 costPerUnder（6期 BS27-009）
function curCost(st, p, fc) { if (fc && st && face(fc.no, fc.side || "A").brave && godBrave(st, p, fc)) return 10; const fa = face(fc.no, fc.side); if (st && st.players && underCut(st, p, fc)) return Math.max(0, curCost0(st, p, fc) - underCut(st, p, fc)); const cp = fc.fx && fc.fx.length ? fxOf(fc, "costPlus").reduce((a, x) => a + (x.v || 0), 0) : 0; let up = 0; if (st && st.players && face(fc.no, fc.side).kind === "ultimate" && !fc.brv) for (const g of unfusedUltOf(st, p, fc)) up += g.v || 0; return curCost0(st, p, fc) + cp + up; }
function curCost0(st, p, fc) { const fa = face(fc.no, fc.side); if (st && st.players && fa.kind === "nexus") { const up = ruleFlags(st, p, "nexusCostPlus").reduce((a, r) => a + (r.v || 0), 0); if (up) return (fa.cost || 0) + up; }  // 部品 nexusCostPlus（W6 BSC20-019）：自分のネクサスすべてのコスト+v
  try { const ca0 = st && st.players ? costAsOf(st, p, fc) : null, ca = ca0 != null ? ca0 : st && st.players && st.players[p] && (fa.abilities || []).some(a => a.kind === "static" && (a.steps || []).some(t => t.op === "costmod" && t.setLife && t.anyZoneW1)) ? st.players[p].cores.life + (st.players[p].soul === "life" ? 1 : 0) : null; return (ca != null ? ca : fc.bAs ? fc.bAs.cost : fa.cost || 0) + (fc.brv && st && st.players && ruleFlags(st, p, "braveCost0").length ? 0 : bravesOf(fc).reduce((t, b) => t + braveCost(b, fc), 0)) + fxOf(fc, "costPlus").reduce((a, x) => a + (x.v || 0), 0) + stateVal(st, p, fc, "costPlus"); } catch (e) { return fa.cost || 0; } }
// ブレイヴのコスト（部品 braveCostAs：《合体時》このブレイヴをコストNとして扱う。6期）
function braveCost(b, host) { const bf = braveFace(b); for (const ab of bf.abilities || []) for (const t of ab.steps || []) if (t.op === "flag" && t.k === "braveCostAs") { if (t.hostNoXu && host && (face(host.no, host.side || "A").abilities || []).some(a => (a.steps || []).some(x => x.op === "xu"))) continue; return t.v; } return bf.cost || 0; }
let ULT_F = null;  // 召喚条件を見ている間の、召喚するアルティメットの face（ultAsSpirit 用）
function ultCondOk(st, p, f, s = {}) {  // s.noCond：効果の「召喚条件を無視して」
  const ab = (f.abilities || []).find(a => a.kind === "summonCond"); if (!ab || !ab.c || s.noCond) return true;
  if (ruleFlags(st, p, "noCondUltW1").some(r => cardOk(st, p, null, f, r.f || {}, true))) return true;  // 10期 W1 noCondUltW1：f のアルティメットは召喚条件を無視する（BS46-XX02）
  if ((f.abilities || []).some(a => (a.steps || []).some(t => t.k === "openNoCondW1")) && st.players[p].peek && st.players[p].peek.some(u => st.players[p].deck.some(c => c.uid === u && face(c.no).name === f.name))) return true;  // 10期 W1 openNoCondW1：オープンされたこのカードを召喚するとき召喚条件を無視（BS46-075・076・X07）
  if (ruleFlags(st, p, "ultNoCond").some(r => (!r.needSoul || s.soulPaid) && (!r.burstOnly || s.burst) && cardOk(st, p, null, f, r.f || {}))) return true;
  if (ultTapNexus(st, p)) { ULT_COND = true; ULT_F = f; try { if (condOk(st, p, ab.c, null)) return true; } finally { ULT_COND = false; ULT_F = null; } return true; }  // 部品 ultNoCond（常時 tgt rule）：〜の自分のアルティメットカードの召喚条件を無視する（6期）
  ULT_COND = true; ULT_F = f; try { return condOk(st, p, ab.c, null); } finally { ULT_COND = false; ULT_F = null; } }
// 8期 SD36-005：このネクサスを疲労させて、召喚条件を無視できる（回復状態のものがあるか）
function ultTapNexus(st, p) { return st.players[p].field.find(x => x.state === "up" && staticActive(st, p, x).some(([t]) => t.op === "flag" && t.k === "ultNoCondTap")) || null; }
// 召喚する前に呼ぶ：条件を満たさず、ネクサスを疲労させて無視するなら、そのネクサスを返す
function ultTapNeed(st, p, f, s) {
  const ab = (f.abilities || []).find(a => a.kind === "summonCond"); if (!ab || !ab.c || s.noCond) return null;
  if (ruleFlags(st, p, "ultNoCond").some(r => (!r.needSoul || s.soulPaid) && (!r.burstOnly || s.burst) && cardOk(st, p, null, f, r.f || {}))) return null;
  let ok = false; ULT_COND = true; ULT_F = f; try { ok = condOk(st, p, ab.c, null); } finally { ULT_COND = false; ULT_F = null; }
  return ok ? null : ultTapNexus(st, p);
}
function ultTapPay(st, p, nx) { if (nx) { nx.state = "tapped"; log(st, p, `${cnameFc(nx)} を疲労させて、召喚条件を無視した`); fireEvent(st, "tapped", {owner: p, card: nx, by: p, effect: true}); } }
function summonCapped(st, p) { const n = st.players[p].field.filter(x => isSpK(face(x.no, x.side).kind)).length; return ruleFlags(st, p, "summonCap").some(s => n >= s.v); }
function magicOk(st, p, c, a = {}) {  // AI 用：制限で使えないマジックを避ける
  try { magicRules(st, p, c, face(c.no), a); } catch (e) { if (e instanceof RuleError) return false; throw e; } finally { st.pendOnce = null; }
  return !(st.prompt && st.prompt.kind === "flash" && flashBanned(st, p, "magic"));
}
// 9期 W1 部品 handBanImmuneW1（手札の能力 zone hand）：手札にあるこのカードは、相手の「手札のカードを使用できない」効果（noFlash の hand・handColorOnly・handBanF・handBanColor）を受けない（BS40-008。QA：BS38-CP02 の【ダブルドライブ】のバトルでも煌臨できる）
// 9期 W1 部品 burstNoBanW1（バーストの能力 zone burst の常時 flag）：セットしているこのバーストは、相手の「バーストを発動できない」効果（決まり noBurst・noBurstAtk・noBurstColor・noBurstCond・noBurstCost・コストのネクサスの禁止・この効果の破壊の noBurstCond）を受けない（BS40-022。推定：自分の効果の「この効果で自分のバーストは発動できない」は受ける）
function burstNoBanW1(c) { return !!c && (face(c.no, c.side || "A").abilities || []).some(ab => ab.kind === "static" && ab.zone === "burst" && (ab.steps || []).some(t => t.op === "flag" && t.k === "burstNoBanW1")); }
function handBanImmuneW1(c) { return !!c && (face(c.no, c.side || "A").abilities || []).some(ab => ab.zone === "hand" && ab.kind === "static" && (ab.steps || []).some(t => t.op === "flag" && t.k === "handBanImmuneW1")); }
function flashBanned(st, p, kind) {  // kind: magic | hand | act
  const b = st.battle, w = b && b.noFlash && b.noFlash[p]; if (!w || !st.flash) return false;
  return w.includes("all") || (w.includes("hand") && kind !== "act") || (w.includes("magic") && kind === "magic");
}
function actPlay(st, p, a) {
  let skipTrigHelp = false;  // 召喚コストの肩代わりで「『召喚時』効果は発揮されない」（BS23-X05）  // 11-1 / 11-2 / 11-3
  const c = fromHand(st, p, a.card), f = face(c.no);
  const want = {summon: "spirit", place: "nexus", magic: "magic"}[a.type];
  if (st.players[p].hand.includes(c) && ruleFlags(st, p, "handBanCostW10").some(r => (r.v || []).includes(face(c.no, c.side || "A").cost))) err("相手の効果で、そのコストの手札のカードは使用できない");  // 決まり handBanCostW10（10期 W3 CB05-X05）
  if (ruleFlags(st, p, "noHandUseW4").length && st.players[p].hand.includes(c)) err("相手の効果で、手札のカードを使用できない");  // 決まり noHandUseW4（9期 W4 BSC31-CP04）
  if ((f.kind === "ultimate" ? "spirit" : f.kind) !== want) err({spirit: "スピリットではない", nexus: "ネクサスではない", magic: "マジックではない"}[want]);
  if (f.kind === "ultimate" && !ultCondOk(st, p, f, {soulPaid: !!a.pay_soul})) err("《召喚条件》を満たしていない");  // 6期：アルティメットは《召喚条件》を満たさないと召喚できない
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
  const hbiW1 = handBanImmuneW1(c);  // 9期 W1：手札にあるこのカードは相手の「手札のカードを使用できない」効果を受けない（BS40-008）
  if (st.prompt.kind === "flash" && !hbiW1 && flashBanned(st, p, want === "magic" ? "magic" : "hand")) err("このバトル中は、相手の効果でフラッシュタイミングに手札のカードを使えない");
  if (want === "magic" && ruleFlags(st, p, "magicFieldColor").length) { const cols = new Set(fieldSymbols(st, p).flatMap(([sy]) => [...sy].filter(ch => COLORS.includes(ch)))); if (![...(f.attributes || "")].some(ch => cols.has(ch))) err("自分のフィールドにあるシンボルと同じ色のマジックしか使用できない"); }  // 決まり magicFieldColor（5期 BS21-X08）
  if (!hbiW1) for (const r of ruleFlags(st, p, "handColorOnly")) if (![...(f.attributes || "")].includes(r.v)) err(`このターン中は、相手の効果で${r.v}以外の手札のカードを使えない`);  // 部品 handColorOnly（3期 シャイニングサンクチュアリ）
  if (want === "magic" && /ブロック宣言後のフラッシュタイミングで使えない/.test(f.effect || "") && st.prompt.kind === "flash" && st.battle && st.battle.blocker) err("このマジックはブロック宣言後のフラッシュタイミングで使えない");
  { const hf = !hbiW1 && st.battle && !st.battle.ended && st.battle.handBanF; if (hf && hf.p === p && (!hf.type || hf.type === want || (hf.type === "spirit" && want !== "magic" && isSpK(f.kind))) && (!hf.preBlock || (st.prompt.kind === "flash" && !st.battle.blocker)) && cardOk(st, p, null, f, hf.f || {})) err("このバトル中は、相手の効果でそのカードを使えない"); }  // battleRule handBanF（4期 BS18-X06・P077）
  { const hb = !hbiW1 && st.battle && !st.battle.ended && st.battle.handBanColor; if (hb && hb.p === p && (!hb.kind || hb.kind === f.kind) && [...(f.attributes || "")].some(x => hb.colors.includes(x))) err("このバトル中は、相手の効果でその色の手札のカードを使えない"); }
  if (f.brave && !a.fuse && ruleFlags(st, p, "noBraveSpirit").length) err("相手の効果で、ブレイヴをスピリット状態にできない");
  if (want === "spirit" && f.kind !== "ultimate" && !a.fuse && summonCapped(st, p)) err("効果で、これ以上スピリットを召喚できない");
  if (want === "spirit" && noSummonW2(st, p, f)) err("効果で、そのカードは召喚できない");  // 部品 noSummonFW2（BS42-004）
  if (want !== "magic" && f.kind !== "nexus") for (const r of ruleFlags(st, p, "noSummonF")) if ((r.ult || f.kind !== "ultimate") && (r.brave || !f.brave) && cardOk(st, p, null, f, r.f || {})) err("相手の効果で、このターンはそのカードを召喚できない");  // 部品 turnRule noSummonF（7期 BS33-004）
  if (want === "spirit") for (const r of ruleFlags(st, p, "summonTurnCap")) if (cardOk(st, p, null, f, r.f || {}) && (st.summonLog || []).filter(x => x.turn === st.turn && x.p === p && cardOk(st, p, null, face(x.no, x.side), r.f || {})).length >= r.v) err(`効果で、このターンはもう召喚できない（${r.v}体まで）`);  // 部品 summonTurnCap（2期 夢想法師サンゾール）
  { const tn = want === "spirit" && f.abilities.find(x => x.tenshou);  // 【転召】：コストN以上の自分のスピリットがいなければ召喚できない
    if (tn && !st.players[p].field.some(x => face(x.no, x.side).kind === "spirit" && cardOk(st, p, x, face(x.no, x.side), {costMin: tn.tenshou.min, tenshouOf: [c.no, c.side || "A"]}))) err(`【転召】コスト${tn.tenshou.min}以上の自分のスピリットがいないので召喚できない`); }
  const tapNx = f.kind === "ultimate" ? ultTapNeed(st, p, f, {soulPaid: !!a.pay_soul}) : null;
  const kind0 = st.prompt.kind;
  const fc = withRollback(st, () => {
    let how;
    const pl = st.players[p];
    if (want === "magic") useRsvTaxK2(st, p, "magic");  // 9期 K2 決まり useRsvTaxK2（BS42-077）
    if (want === "magic" && a.soul_magic) {  // 12-2-1-2
      if (!soulMagicOk(st, p, f)) err("ソウルマジックの指定シンボルが自分のフィールドに無い");
      if (!(pl.soul === "reserve" || pl.field.some(x => x.uid === pl.soul))) err("フィールドかリザーブのソウルコアで払う");
      takeCores(st, p, pl.soul, 1, true);
      pl.soul = "trash";
      how = "ソウルコアだけで";
    } else {
      if (want === "magic") useLifeTaxW5(st, p, "magic");  // 部品 useLifeTaxW5（9期 W5 SD44-RV003）
      const ks = a.keishou || [];
      const hp = (a.handPay || []).filter(u => u !== c.uid);
      if (hp.some(u => !pl.hand.some(x => x.uid === u))) err("手札のカードを選んで");
      const pc = payCost(st, p, c.no, "A", ks, {handPay: hp, via: a.alt ? "alt" : null, uid: c.uid}), red = pc[1]; let cost = pc[0];
      const tapH = []; if ((a.tapHelp || []).length) { const hs = tapHelpers(st, p, c); for (const u of a.tapHelp) { const h = hs.find(x => x.uid === u); if (!h) err("そのカードを疲労させて払うことはできない"); tapH.push(h); } if (tapH.filter(h => h.grp === "tapOtherW10").length > 1) err("疲労させて払えるのは1体だけ"); cost = Math.max(0, cost - tapH.reduce((t, h) => t + (h.how === "tap" || h.how === "braveDestroy" || h.how === "destroy" || h.how === "discardW10" ? h.v : 0), 0));
        { const d = tapH.filter(h => h.how === "discardW10"); if (d.length && d.length > d[0].max) err(`破棄できる手札は${d[0].max}枚まで`); }
        { const d = tapH.filter(h => h.how === "destroy"); if (d.length && d.length > d[0].max) err(`破壊して払えるのは${d[0].max}体まで`); }
        if (tapH.some(h => h.how === "redAll")) cost = Math.min(cost, Math.max(0, (f.cost || 0) - (Array.isArray(f.reduction) ? f.reduction.length : ((f.reduction || "").match(/[赤紫緑白黄青]/g) || []).length)));  // how redAll：軽減をすべて満たしたものとして扱う（BS23-047）
        if (tapH.some(h => h.how === "free")) { if (pl.cores.reserve < 1) err("リザーブのコアが無い"); cost = 0; }  // how free：リザーブのコア1個をトラッシュに置いて、コストを支払わずに（BS23-X05）
        if (tapH.some(h => h.noTrig)) skipTrigHelp = true;
        if (tapH.some(h => h.how === "tapRedAllW6")) cost = Math.min(cost, Math.max(0, payCost(st, p, c.no, "A", ks, {handPay: hp, via: a.alt ? "alt" : null, fullRed: true})[0] - tapH.reduce((t, h) => t + (h.how === "tap" || h.how === "braveDestroy" ? h.v : 0), 0)));  // 9期 W6 how tapRedAllW6：軽減すべてを満たしたものとして扱う（CB01-056）
        if (tapH.filter(h => h.how === "killUnfusedW6").length > 1) err("破壊できるスピリットは1体だけ");
        cost = Math.max(0, cost - tapH.reduce((t, h) => t + (h.how === "killUnfusedW6" ? h.v : 0), 0)); }  // 9期 W6 how killUnfusedW6：破壊したスピリットのコスト1につき、召喚するスピリットカードのコスト-1（CB01-052）
      if (cost < minPayOf(c.no, "A")) err(`${f.name}：${minPayOf(c.no, "A")}コスト以上支払わなければ召喚できない`);
      if (c.temoto && a.pay_soul && !Object.values(a.pay || {}).some(v => +v) && cost > 1 && (f.abilities || []).some(x => x.zone === "temoto" && (x.steps || []).some(t => t.k === "soulPayT2"))) cost = 1;  // 部品 soulPayT2（10期 W2 BS47-050）：手元から召喚するとき、ソウルコアをトラッシュに置いてコストすべてを支払う
      if (fs && fs.soulFull && a.pay_soul === "reserve" && !Object.values(a.pay || {}).some(v => +v) && cost > 1) cost = 1;  // 部品 flashSummon soulFull：【ソウル神速】はソウルコア1個でコストすべてを払える（7期 SD31-X01）
      { const sp = sumDiscardPool(st, p, c.no, "A", [c.uid, ...hp]); if (sp) { if (sp.pool.length < sp.sd.v) err(`${f.name}：手札の${SD_KIND[sp.sd.type] || ""}カード${sp.sd.v}枚を破棄しなければ召喚できない`); sumDiscardDo(st, p, f.name, sp, a.sumDiscard); } }  // 部品 sumDiscard（5期 X13-12）。選ばなければコストの低い順
      resolvePayment(st, p, a, cost, soulPay2On(st, p, f));
      if (pc.opRes) { const ol = st.players[other(p)]; ol.cores.reserve -= pc.opRes; ol.cores.trash += pc.opRes; log(st, p, `相手のリザーブのコア${pc.opRes}個で支払った（相手のトラッシュへ）`); }
      if (want === "magic") for (const r of ruleFlags(st, p, "magicCoreVoid")) {  // 部品 magicCoreVoid（8期W4 BS35-X02）：自分のスピリットのコア v 個をボイドに置かなければマジックを使えない（推定：Lv1 に残る分から先に自動で取る）
        const sp = pl.field.filter(x => isSpK(face(x.no, x.side).kind)); let need = r.v || 4;
        if (sp.reduce((t, x) => t + x.cores, 0) < need) err(`スピリットのコア${need}個をボイドに置けないので、マジックは使えない`);
        for (const spare of [true, false]) for (const x of sp) { const k = Math.min(need, spare ? Math.max(0, x.cores - lv1Cost(x)) : x.cores); x.cores -= k; need -= k; }
        log(st, p, `相手の効果で、スピリットのコア${r.v || 4}個をボイドに置いた`);
      }
      if (want === "magic") { const tx = magicTaxW8(st, p); if (tx) { if (pl.cores.reserve < tx) err(`リザーブのコア${tx}個をトラッシュに置かなければマジックは使えない`); pl.cores.reserve -= tx; pl.cores.trash += tx; log(st, p, `相手の効果で、リザーブのコア${tx}個をトラッシュに置いてマジックを使う`); } }  // 9期 W8 CB04-055
      if (pc.magicFree) { (st.used = st.used || {})[`${p}:magicFree`] = st.turn; log(st, p, "効果で、マジックをコストを支払わずに使用"); }
      if (pc.tapOp) { const t = st.players[other(p)].field.find(x => x.uid === pc.tapOp); if (t) { t.state = "tapped"; log(st, p, `相手の ${cnameFc(t)} を疲労させて、召喚コストを下げた`); fireEvent(st, "tapped", {owner: other(p), card: t, by: p, effect: true}); } }  // 8期W3 shinTapCost
      if (pc.shinFree) { (st.used = st.used || {})[`${p}:shinFree`] = st.turn; log(st, p, "【神速】の召喚：コストを支払わずに召喚"); }
      { const d = tapH.filter(h => h.how === "discardW10"); if (d.length) { handMove(st, p, d.map(h => h.uid), "trash"); log(st, p, `${f.name}：手札${d.length}枚を破棄して、コスト-${d.length}`); } }
      for (const h of tapH) { if (h.how === "discardW10") continue; const hc = pl.field.find(x => x.uid === h.uid);
        if (h.how === "free") { pl.cores.reserve--; pl.cores.trash++; log(st, p, `${cnameFc(hc)}：リザーブのコア1個をトラッシュに置いて、コストを支払わずに召喚`); continue; }
        if (h.how === "redAll") { log(st, p, `${cnameFc(hc)} を破壊して、軽減をすべて満たしたものとした`); destroyCard(st, p, hc.uid); continue; }
        if (h.how === "tapRedAllW6") { hc.state = "tapped"; log(st, p, `${cnameFc(hc)} を疲労させて、軽減すべてを満たしたものとした`); fireEvent(st, "tapped", {owner: p, card: hc, by: p, effect: true}); continue; }  // 9期 W6
        if (h.how === "killUnfusedW6") { (st.used = st.used || {})[`${p}:${h.nx}#kuW6`] = st.turn; log(st, p, `${cnameFc(hc)} を破壊して、召喚するスピリットカードのコストを-${h.v}した`); destroyCard(st, p, hc.uid); continue; }  // 9期 W6
        if (h.how === "destroy") { log(st, p, `${cnameFc(hc)} を破壊して、コストを-${h.v}した`); destroyCard(st, p, hc.uid); continue; }
        if (h.how === "braveDestroy") { const b = hc.brv; delete hc.brv; bravePromote(hc); stripTwin(st, b.uid); pl.trash.push({uid: b.uid, no: b.no, side: b.side || "A"}); log(st, p, `${cnameFc(hc)} のブレイヴ ${braveFace(b).name} を破壊して、${h.v}コストを支払ったものとした`); fx(st, "destroy", p, [{uid: b.uid, no: b.no, side: b.side || "A"}], {zone: "trash"}); continue; }
        hc.state = "tapped"; if (h.once) (st.used = st.used || {})[`${p}:${h.uid}#th`] = st.turn; log(st, p, `${cnameFc(hc)} を疲労させて、${h.v}コストまでを支払ったものとした`); fireEvent(st, "tapped", {owner: p, card: hc, by: p, effect: true}); }
      if (want === "spirit" && !a.fuse) for (const own of [p, other(p)]) for (const r of ruleFlags(st, own, "summonVoid")) {  // 決まり summonVoid（5期）：f のスピリットを召喚するとき、持ち主のリザーブのコア v 個をボイドに置かなければ召喚できない
        if (!cardOk(st, p, null, f, r.f || {})) continue;
        if (pl.cores.reserve < (r.v || 1)) err(`コスト${f.cost}のスピリットは、リザーブのコア${r.v || 1}個をボイドに置かなければ召喚できない`);
        pl.cores.reserve -= r.v || 1; log(st, p, `リザーブのコア${r.v || 1}個をボイドに置いて召喚`); }
      if (want === "spirit") { const lt = summonLifeTaxW5(st, p, f); if (lt) { if (pl.cores.life < lt) err(`効果で、ライフのコア${lt}個をボイドに置かなければ召喚できない`); pl.cores.life -= lt; log(st, p, `効果で、ライフのコア${lt}個をボイドに置いて召喚（バーストは発動できない）`); } }  // 部品 summonLifeW5（9期 W5 SD40-001）
      if (pc.mill) { const got = pl.deck.splice(0, pc.mill); pl.trash.push(...got); log(st, p, `栄光の表彰台：配置のコスト${pc.mill}をデッキの上から${got.length}枚破棄して払った`); if (got.length) fx(st, "mill", p, got); millFireW1(st, p, got, p); }
      if (pc.selfMill) selfMillCost(st, p, pc.selfMill, f.name);
      if (pc.trashBack) trashBackCost(st, p, pc.trashBack, f.name);
      if (pc.lifePay9W3) lifePayCost9W3(st, p, f.name);  // 9期 W3
      if (a.pay_soul) (st.soulPaid = st.soulPaid || {})[c.uid] = true;  // 「コストの支払いにソウルコアを使用していたなら」用
      if (pc.once) (st.used = st.used || {})[`${p}:${f.name}#cm`] = st.turn;
      if (pc.altBottom) { const nx = pl.field.filter(x => face(x.no, x.side).kind === "nexus" && cardOk(st, p, x, face(x.no, x.side), pc.altBottom.f || {}, true)).sort((x, y) => face(x.no, x.side).cost - face(y.no, y.side).cost)[0];
        if (!nx) err("デッキの下に戻すネクサスが無い"); moveCard(st, nx.uid, "deck_bottom"); log(st, p, `${cnameFc(nx)} をデッキの下に戻して、コストを支払わずに召喚`); }  // 部品 costmod altBottom（3期 水星神龍メルクリウス・サーペント・推定：コストの安いネクサスから）
      if (ks.length) (st.kei = st.kei || {})[c.uid] = ks.map(u => cardAt(st, u)[2].no);  // 「この継召で除外した〜」用
      for (const uid of ks) moveCard(st, uid, "removed");
      if (hp.length) { (st.used = st.used || {})[`${p}#handPay`] = st.turn; handMove(st, p, hp, "trash"); log(st, p, `手札${hp.length}枚を破棄して、コスト${hp.length}を払った`); }
      how = `コスト${f.cost}・軽減${red}・支払い${cost}` + (ks.length ? `・継召${ks.length}枚` : "") + (hp.length ? `・手札${hp.length}枚` : "");
    }
    if (want === "spirit" && !summonExileW10(st, p, c.no, c.side, true)) err("召喚条件：トラッシュのスピリットカードが足りないので召喚できない");  // 10期 W3
    pl.hand = pl.hand.filter(x => x.uid !== c.uid);
    pl.revealed = pl.revealed.filter(u => u !== c.uid);
    fireEvent(st, "hand_down", {owner: p, by: p, n: 1});  // 8期W3
    if (want === "magic" && st.pendOnce) { (st.used = st.used || {})[st.pendOnce] = st.turn; st.pendOnce = null; }
    if (want === "magic") { st.resolving = {player: p, card: c}; log(st, p, `マジック ${f.name} を使用（${how}）`); fx(st, "magic", p, [c], magicText(st, f)); return null; }
    if (a.fuse) {  // ブレイヴの直接合体：コアは置かず、合体先に重ねる（公式ルール「召喚と直接合体」）
      if (!f.brave) err("合体できるのはブレイヴだけ");
      if (Object.values(a.cores || {}).some(v => +v) || a.soul_to) err("直接合体ではブレイヴにコアを置かない");
      const host = fieldCard(st, p, a.fuse), why = fuseBlock(st, p, host, f); if (why) err(why);
      log(st, p, `${f.name} を召喚（${how}）し、${cnameFc(host)} に直接合体`);
      fuseInto(st, p, host, {uid: c.uid, no: c.no, side: c.side || "A", owner: p});
      return host;
    }
    const nc = newFieldCard(c, p);
    if (want === "spirit" && !a.soul_magic) nc.origPaid = !a.alt;  // 部品 orig_paid：本来のコストを支払って召喚した（手札から。別のコスト a.alt で払っていない）
    if ((a.keishou || []).length) nc.via = "keisho";  // 「継召して召喚していたなら」用
    pl.field.push(nc);
    if (want === "spirit") summonTapCheck(st, p, nc);
    if (isGod(f) && (Object.values(a.cores || {}).some(v => +v > 0) || a.soul_to)) err("創界神ネクサスの上には、配置するときもコアを置けない（《神託》などの効果でだけ置ける）");
    placeCores(st, p, nc, a.cores, a.soul_to);
    nc.manualCore = nc.summonTurn = st.turn;
    if (want === "spirit" && !f.brave && f.kind !== "ultimate") (st.summonLog = (st.summonLog || []).filter(x => x.turn === st.turn)).push({turn: st.turn, p, no: c.no, side: nc.side});  // ブレイヴの召喚はスピリットの召喚として扱わない  // 初年度「効果以外でこのスピリットにコアを置いたターン」（召喚も当たる）
    if (totalCores(st, p, nc) < lv1Cost(nc)) err(`${f.name} には Lv1 コスト（${lv1Cost(nc)}）以上のコアを置く [11-1-1-6]`);
    log(st, p, `${f.name} を${want === "spirit" ? "召喚" : "配置"}（${how}・コア${totalCores(st, p, nc)}個 Lv${level(st, p, nc)}）`);
    return nc;
  });
  const back = kind0 === "flash" ? {then: "flash_used", player: p} : {then: "prompt", kind: kind0, player: p};
  if (want === "magic") {
    if (!st.magicUsed || st.magicUsed.turn !== st.turn) st.magicUsed = {turn: st.turn}; (st.magicUsed[p] = st.magicUsed[p] || []).push(c.no);
    const mab = f.abilities.find(x => x.kind === "magic" && x.timing.includes(kind0 === "flash" ? "flash" : "main")) || f.abilities.find(x => x.kind === "magic");
    const ng = magicNegator(st, p, f) || negator9W3(st, p, f, false), neg = ng && ng.fc;  // negator9W3：9期 W3 BSC30-003
    if (!ng) accelNegateOffer(st, p, c, f);
    if (!ng) godNegOfferW10(st, p, c, f.name);
    if (ng && ng.s.pay === "tapSelf") { const t = ng.payFc || neg; t.state = "tapped"; log(st, other(p), `${cnameFc(t)}：疲労して、マジック ${f.name} の効果を無効にした（【氷壁】${ng.payFc ? "・" + cnameFc(neg) : ""}）`);
      if (!ng.payFc && t.state === "tapped" && !hasState(st, other(p), t, "hyouhekiUntap")) { const nx = st.players[other(p)].field.find(x => x.cores > 0 && staticActive(st, other(p), x).some(([z]) => z.op === "flag" && z.k === "hyouhekiNxUntap")); if (nx) { nx.cores--; st.players[other(p)].cores.trash++; t.state = "up"; log(st, other(p), `${cnameFc(nx)} のコア1個をトラッシュに置いて、${cnameFc(t)} を回復させた`); } }  // 部品 hyouhekiNxUntap：自分のスピリットが【氷壁】を使ったとき、このネクサスのコア1個をトラッシュに置いて回復させる（4期 BS15-067。推定：使えるときは必ず使う）
      if (!ng.payFc && hasState(st, other(p), t, "hyouhekiUntap") && t.cores > lv1Cost(t)) { t.cores--; st.players[other(p)].cores.trash++; t.state = "up"; log(st, other(p), `${cnameFc(t)}：コア1個をトラッシュに置いて回復した`); } }  // 部品 hyouhekiUntap：【氷壁】を使ったとき、コア1個をトラッシュに置いて回復（3期 蹴激皇ヴィーザル。推定：Lv1を保てるときは必ず行う）
    else if (ng && ng.s.pay === "coreTrash") { const k = ng.s.n || 2; neg.cores -= k; st.players[other(p)].cores.trash += k; log(st, other(p), `${cnameFc(neg)}：コア${k}個をトラッシュに置いて、マジック ${f.name} の効果を無効にした`); ruleProcess(st); }
    else if (ng && ng.s.pay === "soulTrash") { st.players[other(p)].soul = "trash"; log(st, other(p), `${cnameFc(neg)}：ソウルコアをトラッシュに置いて、マジック ${f.name} の効果を無効にした`); ruleProcess(st); }
    else if (ng && ng.s.pay === "kou") { kouDiscardAutoK(st, other(p), neg); log(st, other(p), `${cnameFc(neg)}：煌臨元カードを破棄して、マジック ${f.name} の効果を無効にした`); }  // 9期 担当 K BS41-RV008
    else if (ng && ng.s.pay === "kouAddHandK2") kouNegAddK2(st, other(p), ng, `マジック ${f.name}`);  // 9期 K2 BS43-X01
    else if (ng && ng.s.pay === "kourinHandK2") kouNegKourinK2(st, other(p), ng, `マジック ${f.name}`);  // 9期 K2 BS43-RV X06
    else if (ng && ng.s.pay === "selfBottom") { log(st, other(p), `${cnameFc(neg)}：マジック ${f.name} の効果を無効にし、デッキの下に戻した`); leaveField(st, other(p), neg.uid, "deck_bottom"); }
    else if (ng && ng.s.pay === "tapF9W3") negPay9W3(st, other(p), ng, `マジック ${f.name}`);
    else if (neg) { const used = st.used = st.used || {}; used[`neg:${neg.uid}`] = st.turn; const k = Math.min(2, neg.cores); neg.cores -= k;
      log(st, other(p), `${cnameFc(neg)}：マジック ${f.name} の効果を無効にした（ネクサスのコア${k}個をボイドへ）`); ruleProcess(st); }
    else if (mab && mab.steps && magicMuted9W3(st, p, f)) log(st, p, `マジック ${f.name}：効果で、このマジックの効果は発揮されない`);  // 9期 W3 magicMute9W3（BS43-036）
    else if (mab && mab.steps) { queueAbility(st, p, c, mab, "");
      { const b = st.battle, at = b && b.player === p && st.players[p].field.find(x => x.uid === b.attacker);  // 部品 magicTwice：このスピリットのアタック中、自分のマジックの効果をもう1度・バトル終了時にこのバトルで使ったマジックを手札へ（4期【魔光芒】クレオパトラス。推定：もう1度は必ず発揮）
        if (at && staticActive(st, p, at).some(([x]) => x.op === "flag" && x.tgt === "self" && x.k === "magicTwice")) { queueAbility(st, p, c, mab, "【魔光芒】もう1度"); b.kouboh = b.kouboh || []; if (!b.kouboh.includes(p)) b.kouboh.push(p); } }
      if (ruleFlags(st, p, "magicTax").length) { const w = (st.pend || []).find(x => x.auto && x.auto.src === c.uid); if (w) w.auto.prefix = [{op: "may", what: `手札のコスト${f.cost}以上のカード1枚を破棄して、${f.name} の効果を発揮する`}, {op: "hsel", f: {costMin: f.cost}, type: null, n: 1, upto: false}, {op: "ifdid"}, {op: "act", what: "discard", tgt: "sel"}, {op: "ctxReset"}]; } if (ruleFlags(st, p, "millNegate").length) { const w = (st.pend || []).find(x => x.auto && x.auto.src === c.uid); if (w) w.auto.prefix = [{op: "millNegate"}].concat(w.auto.prefix || []); } /* 部品 millNegate（8期W4 BS36-XX01） */ if (kind0 === "flash") for (const w of st.pend || []) if (w.auto) w.auto.flash = true; flushPend(st); }  // 部品 magicTax：このターン、マジックの効果は手札のコスト以上のカード1枚を破棄しないと発揮されない（4期 ジン・アームズ。A.prefix：本文の前に足す手順）
    else openWindow(st, p, `マジック ${f.name} の効果を処理（終わったら完了）`, {force: true});
    if (a.pay_soul) (st.soulPaid = st.soulPaid || {})[c.uid] = true;  // マジックのコストにソウルコアを使用していたなら（7期）
    st.magicLog = (st.magicLog || []).filter(x => x.turn === st.turn).concat([{p, uid: c.uid, no: c.no, side: c.side || "A", flash: kind0 === "flash", turn: st.turn, step: st.step}]).slice(-3);  // 使われたマジックの記録（2期 マジックミラー）
    { const mc = st.magicCnt = st.magicCnt && st.magicCnt.turn === st.turn ? st.magicCnt : {turn: st.turn}; mc[p] = (mc[p] || 0) + 1; }  // このターンにマジックを使用した回数（3期 巨人港）
    fireEvent(st, "magic", {owner: p, face: f, by: p, soulPaid: !!a.pay_soul || !!a.soul_magic, flash: kind0 === "flash", paid: Object.values(a.pay || {}).some(v => +v > 0) || !!a.pay_soul});  // 「使用した時」はマジックの効果の後
    flushPend(st);
    openWindow(st, other(p), "相手のマジック使用に対する効果", {keys: ["相手がマジック", "相手のマジック"], burst: true});
    setAfter(st, {then: "magic_done", next: back});
  } else {
    const verb = want === "spirit" ? "召喚" : "配置";
    if (fs && fs.then) (st.pend = st.pend || []).push({player: p, reason: `${f.name}：${fs.text || "召喚のあとの手順"}`, auto: {src: fc.uid, no: fc.no, side: fc.side || "A", inline: {steps: fs.then, text: fs.text || ""}, pc: 0, ctx: {sel: [], did: true, open: []}}});  // 部品 flashSummon then：その召喚のあとに続けて行う手順（2期 ブラックカラカロッサム）
    ultTapPay(st, p, tapNx);
    if (want === "spirit" && fc && selfTappedT2(fc)) fc.state = "tapped";
    if (want === "spirit" && !a.fuse && fc && fc.uid) { if (c.temoto) fc.fromTemoto = st.turn; fc.fromHand = st.turn; if (fs && fs.reserveOnly && !fc.via) fc.via = "shinsoku"; }  // 絞り fromHand・via shinsoku（3期「手札から召喚された」「【神速】の効果で召喚された」）
    if (a.fuse) fire(st, "summon", p, {uid: c.uid, no: c.no, side: c.side || "A"}, 1);  // 直接合体でもブレイヴの『召喚時』は発揮（Lv1 として）
    else if (!skipTrigHelp) fire(st, want === "spirit" ? "summon" : "place", p, fc);
    if (want === "nexus" && fc) oracleOnPlace(st, p, fc); else if (fc && !a.fuse) oracleOn(st, p, fc, false); else if (a.fuse) oracleOn(st, p, {uid: c.uid, no: c.no, side: c.side || "A"}, false);
    if (want === "spirit" && !f.brave) fireEvent(st, "summoned", {owner: p, card: fc, by: p}); else if (want !== "spirit") fireEvent(st, "placed", {owner: p, card: fc, by: p});
    else fireEvent(st, "brave_summoned", {owner: p, card: fc, by: p, paid: !a.free});  // 出来事 brave_summoned：ブレイヴが召喚された（3期 剣の誕生地。ブレイヴの召喚はスピリットの召喚ではない）
    flushPend(st);
    openWindow(st, p, `${f.name} の${verb}に対する効果`, {keys: [verb + "した", verb + "された"]});
    openWindow(st, other(p), `相手の${verb}に対する効果`, {keys: ["相手のスピリットが" + verb + "され", "相手が" + verb + "した", "相手のスピリットを" + verb], burst: true});
    setAfter(st, back);
  }
  if (!nextWindow(st)) windowsDone(st);
}
// ---------------------------------------------------------------- 煌臨（7期〜）
// ［フラッシュ］《煌臨：条件》：手札のこのカードを、条件に合う自分のスピリット/アルティメットに重ねる。召喚ではない・コストは払わない（ソウルコアをトラッシュに置く）。
// 重ねられた方は fc.kou（煌臨元カード。新しい順に末尾へ）になり、フィールドのカード fc は同じまま（コア・状態・かかっている効果・バトル中の役目を引き継ぐ）で、カードだけ手札のカードに替わる。
// 煌臨元の効果は発揮されない（fc.no が替わるため）・【煌臨中】は fc.kou があるあいだだけ（fieldAbs）・離れるとき煌臨元も同じ場所へ（leaveField）。
// 推定（未確認）：煌臨後の Lv が足りない（コアが新しいカードの Lv1 コスト未満）ときは通常のルール処理で消滅する／合体しているブレイヴは合体条件を見直さない
const ab0 = o => o.ab;
// 《神託》（創界神ネクサス）：条件に合う対象を召喚/煌臨（真・神託は召喚だけ）したとき、ボイドからコア1個を置ける／配置したとき、同名の創界神ネクサスが他に無ければデッキの上3枚をトラッシュに置き、対象カードの数だけコアを置ける
const oracleHit = (st, p, ab, c) => ab.oracle.some(f => cardOk(st, p, null, face(c.no, c.side || "A"), f, true));
function oracleOn(st, p, card, kou) {
  for (const nx of st.players[p].field) { const ab = face(nx.no, nx.side).abilities.find(x => x.oracle); if (!ab || (kou && ab.trueOracle) || nx.uid === card.uid || godSealEarlyOn(st, p, nx)) continue;
    if (!oracleHit(st, p, ab, card)) continue;
    if (ab.oracleOnce) { const key = `${p}:${face(nx.no, nx.side).name}#oracle`, u = st.used = st.used || {}, now = ab.oracleOnce === "step" ? st.turn + ":" + st.step : st.turn; if (u[key] === now) continue; u[key] = now; }  // 「神託はターン/ステップに1回」（同名。10期 W2）
    queueAbility(st, p, nx, {kind: "trigger", steps: [{op: "may", what: `《神託》ボイドからコア1個を ${face(nx.no, nx.side).name} の上に置く`, skip: 1}, {op: "godCore", n: 1}], text: `《神託》${face(card.no, card.side || "A").name}`}, "神託"); }
}
function oracleOnPlace(st, p, nx) {
  const ab = face(nx.no, nx.side).abilities.find(x => x.oracle); if (!ab) return;
  const dup = st.players[p].field.some(x => x !== nx && isGod(face(x.no, x.side)) && face(x.no, x.side).name === face(nx.no, nx.side).name);
  if (dup && !ab.trueOracle) return;
  if (ab.trueOracle) { const key = `${p}:${face(nx.no, nx.side).name}#truemill`, u = st.used = st.used || {}; if (u[key] === st.turn) return; u[key] = st.turn; }  // 《真・神託》：ターンに1回（同名）
  queueAbility(st, p, nx, {kind: "trigger", steps: [{op: "may", what: "《神託》デッキの上から3枚をトラッシュに置き、対象カードの数だけコアを置く", skip: 1}, {op: "oracleMill"}], text: "《神託》配置時"}, "神託");
}
// ---------------------------------------------------------------- 顕現（7期〜）
// ［フラッシュ］《顕現：「創界神ネクサス名」＆C数》：手札のこのカードを、ソウルコア（ライフ/フィールド/リザーブ）をトラッシュに置き、対象の創界神ネクサスのコア1個をトラッシュに置いて、召喚コストを1コスト支払ったことにして召喚する。
// 召喚に置くコアは通常の召喚と同じく好きな数（a.cores）。召喚時と顕現時の効果が両方発揮（顕現ではない召喚では顕現時は出ない）。「召喚できない」効果で顕現もできない
function kengenOpts(st, p, c) {
  const f = face(c.no, c.side || "A"), ab = (f.abilities || []).find(a => a.kind === "kengen"); if (!ab) return null;
  const pl = st.players[p], why = m => ({ab, targets: [], why: m});
  if (st.prompt.kind !== "flash" || st.prompt.player !== p) return why("顕現はフラッシュタイミングだけ");
  if (flashBanned(st, p, "hand")) return why("このバトル中は、相手の効果でフラッシュタイミングに手札のカードを使えない");
  if (!periodOk(st, p, c, ab.period)) return why(`顕現できるのは『${ab.period}』だけ`);
  if (!(["reserve", "life"].includes(pl.soul) || pl.field.some(x => x.uid === pl.soul))) return why("ソウルコアがライフ・フィールド・リザーブに無い");
  if (ab.cnt != null && (pl.count || 0) < ab.cnt) return why(`カウントが${ab.cnt}以上要る`);
  if (summonCapped(st, p)) return why("効果で、これ以上スピリットを召喚できない");
  const targets = pl.field.filter(x => isGod(face(x.no, x.side)) && face(x.no, x.side).name === ab.nx && x.cores >= 1);
  return {ab, targets, why: targets.length ? null : `コアのある「${ab.nx}」が自分のフィールドに無い`};
}
function actKengen(st, p, a) {
  const c = fromHand(st, p, a.card), pl = st.players[p], o = kengenOpts(st, p, c);
  if (!o) err("顕現できるカードではない"); if (o.why) err(o.why);
  const nx = o.targets.find(x => x.uid === a.target) || o.targets[0], f = face(c.no, c.side || "A"), kind0 = st.prompt.kind;
  const fc = withRollback(st, () => {
    takeCores(st, p, pl.soul, 1, true); pl.soul = "trash";  // ソウルコアをトラッシュへ
    nx.cores--; pl.cores.trash++;  // 創界神ネクサスのコア1個をトラッシュへ＝召喚コスト1を支払う
    pl.hand = pl.hand.filter(x => x.uid !== c.uid); pl.revealed = (pl.revealed || []).filter(u => u !== c.uid);
    const nc = newFieldCard(c, p); pl.field.push(nc); summonTapCheck(st, p, nc);
    for (const [loc, n] of Object.entries(a.cores || {})) { if (+n > 0) { takeCores(st, p, loc, +n); nc.cores += +n; } }
    nc.manualCore = nc.summonTurn = st.turn; nc.fromHand = st.turn; nc.via = "kengen";
    if (totalCores(st, p, nc) < lv1Cost(nc)) err(`${f.name} には Lv1 コスト（${lv1Cost(nc)}）以上のコアを置く`);
    (st.summonLog = (st.summonLog || []).filter(x => x.turn === st.turn)).push({turn: st.turn, p, no: c.no, side: nc.side});
    log(st, p, `顕現：${cnameFc(nx)} のコア1個で ${f.name} を召喚（コア${nc.cores}個）`);
    return nc;
  });
  fire(st, "summon", p, fc); fire(st, "kengen", p, fc);
  fireEvent(st, "summoned", {owner: p, card: fc, by: p});
  flushPend(st);
  openWindow(st, p, `${f.name} の顕現に対する効果`, {keys: ["召喚した", "召喚された"]});
  openWindow(st, other(p), "相手の召喚に対する効果", {keys: ["相手のスピリットが召喚され", "相手が召喚した"], burst: true});
  setAfter(st, kind0 === "flash" ? {then: "flash_used", player: p} : {then: "prompt", kind: kind0, player: p});
  if (!nextWindow(st)) windowsDone(st);
}
function kourinAb(c) { return (face(c.no, c.side || "A").abilities || []).find(a => a.kind === "kourin") || null; }
// ================================================================ 煌臨の共通部品（9期 担当 K。2026-12-23。PARTS.md「9期 担当 K の部品」）
// 手札の《煌臨》（actKourin）も、効果による煌臨（op kouSrc → kouHost → kourinFx）も、同じ kourinHosts（重ねられる相手）・kourinCore（重ねる）を通る。
// 条件の語・重ねる先の広げ方・読み替えは、カード（重ねるカード・重ねる先・場の決まり）の文に書かれたときだけ効く（flag の名前は PARTS.md）。
// 重ねるカードの、手札・トラッシュにあるあいだの印（static の flag。場に無いので staticActive では見えない）
const kouCardFlags = c => (face(c.no, c.side || "A").abilities || []).filter(a => a.kind === "static").flatMap(a => a.steps || []).filter(t => t.op === "flag");
// ソウルコアを使えるか（pay：trash＝トラッシュに置く／none＝置かない（効果）／remove＝ゲームから除外／god＝創界神ネクサスのコアで払う）
// 「ソウルコアをトラッシュに置かずに」の効果でも、ソウルコアがトラッシュにあるときは《煌臨》できない（公式Q&A BS41-021・BS41-CP04・BS41-CP08・BS41-X05）
// ライフのソウルコアも使える（公式Q&A BS40-049 Q6411）。ライフがソウルコアだけのときは、置くと0になるので、BS40-049（重ねるとき、ライフにコアを置く）がいるときだけ。pay none はソウルコアを動かさない（トラッシュにあればできない）
const kouLifeAddOn = (st, p) => !ruleFlags(st, p, "noLifeCore").length && st.players[p].field.some(x => staticActive(st, p, x).some(([t]) => t.op === "flag" && t.k === "kouLifeAdd"));
function kouSoulOk(st, p, pay, ab = null) {
  const pl = st.players[p];
  if (ruleFlags(st, p, "noSoulKouW1").length && pay !== "none") return false;  // 10期 W1 noSoulKouW1：ソウルコアを使う《煌臨》ができない（BS46-XX01）
  if (pay === "soulTo") return (pl.soul === "reserve" || pl.soul === "trash") && pl.field.some(x => cardOk(st, p, x, face(x.no, x.side || "A"), (ab && ab.soulF) || {}, true));  // 《超煌臨》：リザーブ/トラッシュのソウルコアを、系統：「X」を持つ自分のスピリットに置く（BS51-10thX04）
  if (pay === "remove") return pl.soul != null && pl.soul !== "void";  // ゲームから除外：ライフ・フィールド・リザーブ・トラッシュのどこからでも（公式Q&A BS40-XX02）
  if (pay === "god") return pl.field.some(x => isGod(face(x.no, x.side || "A")) && x.cores >= 1 && (!ab || !ab.altGod || cardOk(st, p, x, face(x.no, x.side || "A"), ab.altGod, true)));  // 《檀黎斗神煌臨》：カード名に「檀黎斗」を含む創界神ネクサス
  if (pl.soul === "life") return pay === "none" || pl.cores.life >= 1 || kouLifeAddOn(st, p);
  return pl.soul === "reserve" || pl.field.some(x => x.uid === pl.soul);
}
// 条件の語 kf（cardOk の絞り）に、重ねる先の種類（アルティメット）を足す
const kouMapF = (kf, fn) => kf && kf.anyOf ? Object.assign({}, kf, {anyOf: kf.anyOf.map(g => kouMapF(Object.assign({}, kf, {anyOf: undefined}, g), fn)).filter(Boolean)}) : fn(kf);  // 「どれか」（anyOf）の組ごとに同じ手直しをする（cardOk は anyOf があるとほかの鍵を見ない）
function kouKf(kf, tk, ultHost) { return kouMapF(kf, k => Object.assign({}, k, ultHost ? {spu: true} : tk.includes("ultimate") && !tk.includes("spirit") ? {ult: true} : tk.includes("ultimate") ? {spu: true} : {})); }
// 条件 kf のコストを d だけ下げて見る（重ねる先のコストを+d したのと同じ。CB04-068「コストを+3する」）／コスト v として見る（kourinCostAs）
function kouCostShift(kf, d) { if (kf.anyOf) return kouMapF(kf, k => kouCostShift(k, d)); const k = Object.assign({}, kf); if (k.costMin != null) k.costMin -= d; if (k.costMax != null) k.costMax -= d; if (k.costIn) k.costIn = k.costIn.map(x => x - d); return k; }
function kouCostAs(kf, v) { if (kf.anyOf) { const r = kouMapF(kf, k => kouCostAs(k, v)); return r.anyOf.length ? r : null; } const okc = (kf.costMin == null || v >= kf.costMin) && (kf.costMax == null || v <= kf.costMax) && (!kf.costIn || kf.costIn.includes(v)); if (!okc) return null; const k = Object.assign({}, kf); delete k.costMin; delete k.costMax; delete k.costIn; return k; }
// 9期 K2 印 kouDiscardPayK2（重ねる先 self）：このスピリットに《煌臨》でカードを重ねるとき、手札1枚を破棄することで、ソウルコアをトラッシュに置いたものとして扱う（BS43-002。ソウルコアがトラッシュにあっても重ねられる：公式Q&A BS43-002）
const kouDiscardHostK2 = (st, p, fc) => !!fc && staticActive(st, p, fc).some(([t]) => t.op === "flag" && t.k === "kouDiscardPayK2");
const kouDiscardCandK2 = (st, p, c) => st.players[p].hand.filter(x => x.uid !== c.uid);
// ソウルコアを払えないとき、手札の破棄で払える重ねる先があるか（o は kourinHosts の o）
function kouAltPayK2(st, p, c, o = {}) { const ab = kourinAb(c); if (!ab || (ab.cost && ab.cost !== "soul") || !kouDiscardCandK2(st, p, c).length) return false; return kourinHosts(st, p, c, o).some(h => kouDiscardHostK2(st, p, h)); }
// 手札などのカード c を重ねられる自分のフィールドのカード（重ねる先）の一覧。o：{ignore（条件を無視）, onto（uid の一覧に限る）, ontoF（重ねる先の絞り）, notSelf（このスピリット以外）, src（効果の持ち主 uid）}
function kourinHosts(st, p, c, o = {}) {
  const ab = kourinAb(c); if (!ab) return [];
  const pl = st.players[p], cf = face(c.no, c.side || "A"), cfl = kouCardFlags(c);
  const condAs = ruleFlags(st, p, "kourinCondAs").filter(r => cardOk(st, p, null, cf, r.f || {}, true)).map(r => r.kf);  // 部品 kourinCondAs：「自分が《煌臨》でXを重ねるとき、条件を《Y》にできる」（BS41-RV007・CB02-065）
  const plus = ruleFlags(st, p, "kourinCostPlus").filter(r => cardOk(st, p, null, cf, r.f || {}, true));  // 部品 kourinCostPlus：「自分が《煌臨》でXを重ねるとき、Yの自分のスピリットすべてのコストを+N する」（CB04-068）
  const need = cf.kind === "nexus" || !(cf.levels || []).length ? 0 : Math.max(1, Math.min(...cf.levels.map(x => x[1]).filter(x => x != null)));
  const strictW1 = ruleFlags(st, p, "kouStrictW1");  // 10期 W1 決まり kouStrictW1：色が一致するものにだけ《煌臨》できる（noBrv：ブレイヴのコストは数えない・noMain：メインステップは不可）
  return pl.field.filter(x => {
    if (x.no === BUNSHIN_NO || x.uid === c.uid) return false;
    if (strictW1.length && ![...(cf.attributes || "")].some(ch => attrOf(st, p, x, face(x.no, x.side || "A")).includes(ch))) return false;
    if (o.onto && !o.onto.includes(x.uid)) return false;
    if (o.notSelf && x.uid === o.src) return false;
    const fa = face(x.no, x.side || "A"), flags = staticActive(st, p, x).map(([s]) => s).filter(s => s.op === "flag");
    if (o.ontoF && !cardOk(st, p, x, fa, o.ontoF, true)) return false;
    if (flags.some(s => s.k === "kourinOnly" && !cardOk(st, p, null, cf, s.f || {}, true))) return false;  // 部品 kourinOnly：「このスピリットにはXしか《煌臨》で重ねられない」（条件を無視する効果でも外せない。公式Q&A CB02-058）
    if (ruleFlags(st, p, "noKourin").some(r => cardOk(st, p, null, cf, r.f || {}, true) && (!r.hostF || cardOk(st, p, x, fa, r.hostF, true)))) return false;  // 部品 noKourin：場の決まりで、このカードを（その相手に）《煌臨》できない
    // 種類：ab.tk（スピリット/アルティメット）。広げ方は文に書かれたときだけ
    const braveOk = (fa.kind === "brave" || fa.brave) && ab.tk.includes("spirit") && flags.some(s => s.k === "kourinBraveOk");  // 7期 BS42【装填】スピリット状態のこのブレイヴには《煌臨》できる
    const ultOk = fa.kind === "ultimate" && !ab.tk.includes("ultimate") && flags.some(s => s.k === "kourinUltOk" && cardOk(st, p, null, cf, s.f || {}, true));  // 部品 kourinUltOk：「このアルティメットには、Xを《煌臨》できる」（BS45-075）
    const alsoOk = cfl.some(s => s.k === "kouAlsoOnto" && cardOk(st, p, x, fa, s.f || {}, true));  // 部品 kouAlsoOnto（重ねるカードの印）：「このスピリットカードは、Xにも《煌臨》で重ねられる」（BS41-066：コア1個以上の青のネクサス）
    const nxOk = fa.kind === "nexus" ? flags.find(s => s.k === "kourinNexusOk" && x.cores >= (s.coresMin || 0) && cardOk(st, p, null, cf, s.f || {}, true)) : null;  // 部品 kourinNexusOk：「コアが1個以上のこのネクサスには、Xを、条件を無視して、《煌臨》できる」（BS43-085）
    if (!ab.tk.includes(fa.kind === "token" ? "token" : fa.kind) && !braveOk && !ultOk && !alsoOk && !nxOk) return false;
    if (fa.kind === "nexus" && !alsoOk && !nxOk) return false;
    if (totalCores(st, p, x) < need) return false;  // 《煌臨》した時点で消滅するなら《煌臨》できない（公式Q&A BS51-X09・BS74-CX02）
    // 条件：無視できるか、条件（とその読み替え）に合うか
    if (o.ignore) return true;  // 効果の「条件を無視して」（BS41-021・CB02-006）
    if (nxOk && nxOk.ignore) return true;
    if (flags.some(s => s.k === "kourinIgnore" && cardOk(st, p, null, cf, s.f || {}, true))) return true;  // 7期 BS40：煌臨元になるとき条件を無視できる
    if (cfl.some(s => s.k === "kouIgnoreOnto" && cardOk(st, p, x, fa, s.f || {}, true))) return true;  // 部品 kouIgnoreOnto（重ねるカードの印）：「このカードは、Xに、条件を無視して《煌臨》できる」（BS47-012）
    const fa2 = braveOk ? Object.assign({}, fa, {kind: "spirit"}) : fa, costAs = flags.filter(s => s.k === "kourinCostAs" && cardOk(st, p, null, cf, s.cardF || s.f || {}, true)).map(s => s.v);
    const d = plus.filter(r => cardOk(st, p, x, fa, r.hostF || {}, true)).reduce((t, r) => t + (r.v || 0), 0);
    for (const kf0 of [ab.kf].concat(condAs)) {
      const kf = kouCostShift(kouKf(kf0 || {}, ab.tk, ultOk), d);
      if (cardOk(st, p, x, fa2, kf, true)) return true;
      for (const v of costAs) { const k2 = kouCostAs(kf, v + d); if (k2 && cardOk(st, p, x, fa2, k2, true)) return true; }  // 7期 BS40：「このスピリットをコストNにできる」
    }
    return false;
  });
}
// 手札（手元・トラッシュ）のカード c が、いま《煌臨》（能力そのもの）を使えるか。{ab, targets, why}。zone：c の置き場
function kourinOpts(st, p, c, zone = "hand") {
  const ab = kourinAb(c); if (!ab) return null;
  const pl = st.players[p], why = m => ({ab, targets: [], why: m}), cfl = kouCardFlags(c);
  if (st.step === "main" && ruleFlags(st, p, "kouStrictW1").some(r => r.noMain)) return why("効果で、メインステップでは《煌臨》できない");  // 10期 W1
  if (ab.timing === "atkStartK2") return why("この煌臨は『アタックステップ開始時』だけ（手札の効果で行う）");  // 9期 K2：《煌臨》『お互いのアタックステップ開始時』（BS43-010。フラッシュタイミングではできない：公式Q&A BS43-010。手札の出来事 step_start の KOUFX で行う）
  const main = ab.timing === "main";  // ［メイン］《煌臨》（P17-06）：メインステップのメインタイミング
  if (main ? !(st.prompt.kind === "main" && st.prompt.player === p) : !(st.prompt.kind === "flash" && st.prompt.player === p)) return why(main ? "この煌臨はメインステップだけ" : "煌臨はフラッシュタイミングだけ");
  if (!main && flashBanned(st, p, "hand") && !handBanImmuneW1(c)) return why("このバトル中は、相手の効果でフラッシュタイミングに手札のカードを使えない");
  if (!periodOk(st, p, c, ab.period)) return why(`煌臨できるのは『${ab.period}』だけ`);
  const from = zone === "hand" && c.temoto ? "temoto" : zone;
  if (from !== "hand" && !(from === "temoto" && ruleFlags(st, p, "kouFromTemotoW4").some(r => cardOk(st, p, null, face(c.no, c.side || "A"), r.f || {}, true))) && !cfl.some(s => s.k === "kouFrom" && (s.zones || []).includes(from) && (!s.c || condOk(st, p, s.c, null)))) return why(from === "temoto" ? "手元からは《煌臨》できない（手札から重ねる）" : "ここからは《煌臨》できない");  // 部品 kouFrom（重ねるカードの印）：「手元からでも／トラッシュからでも《煌臨》できる」（BS42-013・BS51-028）。公式Q&A BS40-052
  const pays = [ab.cost === "remove" ? "remove" : ab.cost === "soulTo" ? "soulTo" : "trash"].concat(ab.altGod ? ["god"] : []);
  if (!pays.some(x => kouSoulOk(st, p, x, ab))) { const alt = ab.cost === "soul" && kouDiscardCandK2(st, p, c).length ? kourinHosts(st, p, c).filter(h => kouDiscardHostK2(st, p, h)) : []; if (alt.length) return {ab, targets: alt, why: null, altPayK2: true}; return why(ab.cost === "remove" ? "ソウルコアが無い" : "ソウルコアがリザーブかフィールドに無い"); }  // 9期 K2 kouDiscardPayK2（BS43-002）
  if (ab.cnt != null && (pl.count || 0) < ab.cnt) return why(`カウントが${ab.cnt}以上要る`);  // カウント：未実装のあいだは pl.count（無ければ0）
  const targets = kourinHosts(st, p, c);
  if (ab.contract) for (const sc of pl.souls || []) {  // 契約煌臨：「魂状態のこのカードには《契約煌臨》できる」を持つ魂状態のカードにも重ねられる
    const sf = face(sc.no, sc.side || "A");
    if (/魂状態(?:\/煌臨元)?のこのカードには《契約煌臨》できる/.test(sf.effect || "") && !/魂状態のこのカードには《契約煌臨》できず/.test(sf.effect || "") && cardOk(st, p, null, sf, ab.kf, true)) targets.push(Object.assign({soul: true}, sc));
  }
  return {ab, targets, why: targets.length ? null : "煌臨できる自分のスピリットが無い"};
}
// 「《煌臨》でカードを重ねるとき」の効果を拾う（重ねる前の、重ねる先のカードの効果も。積むのは煌臨の処理の前＝『煌臨時』より先）
// 出来事 kouStack：subj host＝このスピリット（重ねる先）に・mine＝自分が（どのスピリットにでも）。f：重ねるカードの絞り
function kouStackTrigs(st, p, c, fc) {
  const cf = face(c.no, c.side || "A");
  for (const x of st.players[p].field.slice()) {
    const lv = level(st, p, x);
    for (const ab of abilitiesOf(x, st, p)) {
      if (ab.kind !== "event" || ab.zone || !ab.ev || ab.ev.ev !== "kouStack") continue;
      if (ab.ev.subj === "host" ? x.uid !== fc.uid : ab.ev.subj !== "mine") continue;
      if (!lvOk(ab, lv) || !periodOk(st, p, x, ab.period) || !cardOk(st, p, null, cf, ab.ev.f || {}, true)) continue;
      if (ab.ev.hostF && !cardOk(st, p, fc, face(fc.no, fc.side || "A"), ab.ev.hostF, true)) continue;  // 9期 K2：出来事 kouStack の hostF（重ねる先の絞り。「カード名に「大天使」を含む自分のスピリットに《煌臨》で重ねるとき」BS42-RV010）
      const w = queueAbility(st, p, {uid: x.uid, no: x.no, side: x.side || "A"}, ab, "煌臨で重ねるとき", fc.uid);
      if (w && w.auto) { w.auto.ctx.sel = [fc.uid]; w.auto.ctx.kouCard = c.no; }
    }
  }
}
// 重ねる（状態を変えるだけ。誘発は kourinAfter）。c：重ねるカード（どこにあってもよい）、fc：重ねる先（自分のフィールドのカード）。o.pay：trash｜none｜remove｜god
function kourinCore(st, p, c, fc, o = {}) {
  const pl = st.players[p], f = face(c.no, c.side || "A"), ab = kourinAb(c) || {};
  kouStackTrigs(st, p, c, fc);
  const pay = o.pay || (ab.cost === "remove" ? "remove" : ab.cost === "soulTo" ? "soulTo" : "trash");
  for (const x of pl.field.slice()) if (staticActive(st, p, x).some(([t]) => t.op === "flag" && t.k === "kouLifeAdd") && !ruleFlags(st, p, "noLifeCore").length) { pl.cores.life++; log(st, p, `${cnameFc(x)}：ボイドからコア1個をライフに置いた（ライフ ${pl.cores.life + (pl.soul === "life" ? 1 : 0)}）`); fireEvent(st, "life_up", {owner: p, by: p, n: 1}); }  // BS40-049：重ねるとき（ソウルコアを置く前に：公式Q&A Q6411）
  if (pay === "trash") {
    const soulLife = staticActive(st, p, fc).some(([s]) => s.op === "flag" && s.k === "kourinSoulLife");  // 7期 BS40-CP：ソウルコアをトラッシュに置くかわりにライフに置ける（得なので必ずそうする）
    if (pl.soul !== "life") takeCores(st, p, pl.soul, 1, true); pl.soul = soulLife ? "life" : "trash";
    if (soulLife) log(st, p, "煌臨：ソウルコアをトラッシュに置くかわりに、自分のライフに置いた");
  } else if (pay === "remove") { const at = pl.soul; if (at === "trash" || at === "life" || at === "reserve") pl.soul = null; else takeCores(st, p, at, 1, true); log(st, p, "煌臨：ソウルコアをゲームから除外した"); }  // BS40-XX02
  else if (pay === "soulTo") { const to = (cardOk(st, p, fc, face(fc.no, fc.side || "A"), ab.soulF || {}, true) ? fc : null) || pl.field.find(x => cardOk(st, p, x, face(x.no, x.side || "A"), ab.soulF || {}, true)); pl.soul = to.uid; log(st, p, `煌臨：ソウルコアを ${cnameFc(to)} に置いた`); }  // 推定：置けるなら重ねる先に置く
  else if (pay === "god") { const gx = pl.field.find(x => isGod(face(x.no, x.side || "A")) && x.cores >= 1 && (!ab.altGod || cardOk(st, p, x, face(x.no, x.side || "A"), ab.altGod, true))); gx.cores--; fc.cores++; log(st, p, `煌臨：${cnameFc(gx)} のコア1個を ${cnameFc(fc)} に置いた`); }  // 《神煌臨》（BS46〜）：創界神ネクサスのコア1個を自分のスピリットに置く（推定：重ねる先に置く）
  else if (pay === "discardK2") {  // 9期 K2 kouDiscardPayK2（BS43-002）：手札1枚を破棄して、ソウルコアをトラッシュに置いたものとして扱う。推定：選ぶ指定（a.discard）が無ければ、コストの一番低いカードを破棄する
    const cs = kouDiscardCandK2(st, p, c), want = (st.kouDiscardK2 || {})[p]; if (st.kouDiscardK2) delete st.kouDiscardK2[p];
    const d = cs.find(x => x.uid === want) || cs.slice().sort((x, y) => (face(x.no, x.side || "A").cost || 0) - (face(y.no, y.side || "A").cost || 0))[0];
    if (d) { pl.hand.splice(pl.hand.indexOf(d), 1); delete d.temoto; pl.trash.push(d); pl.revealed = (pl.revealed || []).filter(u => u !== d.uid); log(st, p, `煌臨：手札の ${face(d.no, d.side || "A").name} を破棄して、ソウルコアをトラッシュに置いたものとして扱った`); fx(st, "discard", p, [d], {hand: true}); fireEvent(st, "hand_discarded", {owner: p, card: d, by: p, srcKind: "spirit", srcUid: fc.uid}); }
  }
  else log(st, p, "煌臨：ソウルコアをトラッシュに置かずに重ねた");
  // 置き場から取る
  let zone = null;
  for (const z of ["hand", "trash", "deck"]) { const i = pl[z].findIndex(x => x.uid === c.uid); if (i >= 0) { pl[z].splice(i, 1); zone = z; break; } }
  if (!zone && pl.burst && pl.burst.uid === c.uid) { pl.burst = null; zone = "burst"; }
  if (!zone) { const fx0 = pl.field.find(x => x.uid === c.uid); if (fx0) { pl.field.splice(pl.field.indexOf(fx0), 1); pl.cores.reserve += fx0.cores; if (pl.soul === fx0.uid) pl.soul = "reserve"; zone = "field"; } }
  pl.revealed = (pl.revealed || []).filter(u => u !== c.uid); if (pl.peek) pl.peek = pl.peek.filter(u => u !== c.uid); if (st.temoto && st.temoto[p]) st.temoto[p] = st.temoto[p].filter(u => u !== c.uid);
  if (o.contract) fc.kkind = "契約";
  const under = {uid: `${fc.uid}~k${st.kouSeq = (st.kouSeq || 0) + 1}`, no: fc.no, side: fc.side || "A"}, nm0 = cnameFc(fc), had = (fc.kou || []).length > 0;
  (fc.kou = fc.kou || []).push(under);
  fc.kouOn = {no: under.no, side: under.side, kou: had, turn: st.turn};  // 条件 kouOnto：「Xに《煌臨》していた時」（重ねた先のカード。CB04-009 ほか）
  fc.no = c.no; fc.side = c.side || "A"; fc.kouTurn = st.turn;  // フィールドのカードは同じまま、カードだけ替わる（アタック/ブロック中なら続行）
  log(st, p, `煌臨：${nm0} に ${f.name} を重ねた（煌臨元${fc.kou.length}枚${zone && zone !== "hand" ? "・" + ({trash: "トラッシュ", deck: "デッキ", burst: "バースト", field: "フィールド"}[zone]) + "から" : ""}）`);
  const ufa = face(under.no, under.side);  // 7期 BS42【装填】：「このブレイヴに《煌臨》した時、この煌臨元カードは、そのスピリットに合体できる」（得なので、合体条件に合えば合体させる）
  const bfl = ufa.brave ? (ufa.abilities || []).flatMap(a => a.kind === "static" ? a.steps || [] : []) : [];
  if (bfl.some(t => t.k === "kourinBraveFuse") && !fc.brv) {
    const cond = bfl.find(t => t.k === "fuseCondInline");
    if (!cond || cardOk(st, p, fc, face(fc.no, fc.side), cond.f || {}, true)) { fc.kou.pop(); if (!fc.kou.length) delete fc.kou; fc.brv = {uid: under.uid, no: under.no, side: under.side, state: "up", cores: 0, owner: p}; log(st, p, `${ufa.name} は煌臨元にならず、${f.name} に合体した`);
      for (const ab of ufa.abilities || []) if (ab.kind === "event" && ab.ev && ab.ev.ev === "soutenFuseK2" && periodOk(st, p, fc, ab.period)) queueAbility(st, p, {uid: fc.uid, no: under.no, side: under.side}, ab, "【装填】で合体した時");  // 9期 K2 出来事 soutenFuseK2：このブレイヴが【装填】で合体した時（BSC30-018。このスピリット＝合体したスピリット）
    }
  }
  fx(st, "summon", p, [{uid: fc.uid, no: fc.no, side: fc.side}]);
  return fc;
}
// 重ねたあと：『煌臨時』・《神託》・出来事 kourin（「自分が《煌臨》した時」など）。手札の《煌臨》はこのあと窓を開く（actKourin）
function kourinAfter(st, p, fc) {
  fire(st, "kourin", p, fc); kouPreK(st, p, fc); oracleOn(st, p, fc, true);
  (st.kourinTurn = st.kourinTurn || {})[p] = st.turn;  // 条件 kourin_turn：このターン、自分が《煌臨》していた（7期 BS40）
  fireEvent(st, "kourin", {owner: p, card: fc, by: p});
  const kk = (fc.kou || [])[(fc.kou || []).length - 1];  // 10期 W1 出来事 kourinOnW1：直前まで一番上だった煌臨元カード（このスピリットに《煌臨》した）の能力（zone kou）
  if (kk) for (const ab of face(kk.no, kk.side || "A").abilities || []) if (ab.kind === "event" && ab.zone === "kou" && ab.ev && ab.ev.ev === "kourinOnW1" && (!ab.ev.hostF || cardOk(st, p, fc, face(fc.no, fc.side || "A"), ab.ev.hostF, true)) && periodOk(st, p, fc, ab.period)) queueAbility(st, p, {uid: kk.uid, no: kk.no, side: kk.side || "A"}, ab, "煌臨");
}
function actKourin(st, p, a) {
  const zone = a.zone === "trash" ? "trash" : "hand", pl = st.players[p];
  const c = zone === "trash" ? pl.trash.find(x => x.uid === a.card) : fromHand(st, p, a.card); if (!c) err("そのカードは無い");
  const o = kourinOpts(st, p, c, zone);
  if (!o) err("煌臨できるカードではない");
  if (o.why) err(o.why);
  const tg = o.targets.find(x => x.uid === a.target); if (!tg) err("煌臨元にできる自分のスピリットを選んで");
  let fc = tg.soul ? null : tg;
  const kind0 = st.prompt.kind, f = face(c.no, c.side || "A");
  withRollback(st, () => {
    if (tg.soul) {  // 魂状態のカードを煌臨元に：煌臨するカードが新しくフィールドに出る。コアは自分のフィールド/リザーブのものを好きなだけ置く（a.cores）
      takeCores(st, p, pl.soul, 1, true); pl.soul = "trash";
      pl.hand = pl.hand.filter(x => x.uid !== c.uid); pl.revealed = (pl.revealed || []).filter(u => u !== c.uid);
      pl.souls = pl.souls.filter(x => x.uid !== tg.uid);
      fc = newFieldCard(c, p); pl.field.push(fc); fc.kou = [{uid: tg.uid, no: tg.no, side: tg.side || "A"}]; fc.kkind = "契約"; fc.summonTurn = st.turn;
      for (const [loc, n] of Object.entries(a.cores || {})) { if (+n > 0) { takeCores(st, p, loc, +n); fc.cores += +n; } }
      if (totalCores(st, p, fc) < lv1Cost(fc)) err(`${f.name} には Lv1 コスト（${lv1Cost(fc)}）以上のコアを置く`);
      log(st, p, `契約煌臨：魂状態の ${face(tg.no, tg.side || "A").name} に ${f.name} を重ねた（コア${fc.cores}個）`);
      return;
    }
    const noSoul = kouCardFlags(c).some(t => t.k === "kouNoSoulOnto" && cardOk(st, p, fc, face(fc.no, fc.side || "A"), t.f || {}, true));  // 部品 kouNoSoulOnto：「このカードをXに《煌臨》するとき、ソウルコアをトラッシュに置かずに重ねられる」（SD41-007。得なので必ずそうする。条件は守る：公式Q&A SD41-007）
    const dK2 = kouDiscardHostK2(st, p, fc) && o.ab.cost === "soul" && kouDiscardCandK2(st, p, c).length && (a.pay === "discardK2" || !kouSoulOk(st, p, "trash"));  // 9期 K2 kouDiscardPayK2（BS43-002）：選んだとき（a.pay discardK2）か、ソウルコアを払えないとき
    const pay = noSoul ? "none" : dK2 ? "discardK2" : a.pay === "god" && o.ab.altGod ? "god" : o.ab.cost === "remove" ? "remove" : o.ab.cost === "soulTo" ? "soulTo" : kouSoulOk(st, p, "trash") ? "trash" : "god";
    if (pay === "discardK2" && a.discard) (st.kouDiscardK2 = st.kouDiscardK2 || {})[p] = a.discard;
    kourinCore(st, p, c, fc, {pay, contract: !!o.ab.contract});
  });
  const fc2 = fieldCard(st, p, fc.uid);
  kourinAfter(st, p, fc2);
  flushPend(st);
  openWindow(st, p, `${f.name} の煌臨に対する効果`, {keys: ["煌臨した", "煌臨された"]});
  openWindow(st, other(p), "相手の煌臨に対する効果", {keys: ["相手が煌臨", "相手のスピリットが煌臨"], burst: true});
  setAfter(st, kind0 === "flash" ? {then: "flash_used", player: p} : {then: "prompt", kind: kind0, player: p});
  if (!nextWindow(st)) windowsDone(st);
}
// 部品 kouImmuneK（常時 tgt all・f）：f に合う【煌臨中】の自分のスピリットは、この印を持つカードと《煌臨》を持つ相手のスピリット以外の効果を受けない（BS40-X05。自分のスピリット・マジックの効果も、自身を対象にする効果も受けない：公式Q&A BS40-X05）
// 推定：効果で選ばれる・対象になる（sel・手順の対象・煌臨元カードを選ぶ）ときだけ弾く。常時効果（bpall など全体にかかるもの）は今までどおり
function kouImmuneK(st, q, fc, A) {
  if (!A || !fc || !(fc.kou || []).length || !st.players[q]) return false;
  for (const c of st.players[q].field) for (const [t] of staticActive(st, q, c)) {
    if (t.op !== "flag" || t.k !== "kouImmuneK" || !cardOk(st, q, fc, face(fc.no, fc.side || "A"), t.f || {}, true)) continue;
    if (A.src === c.uid) continue;  // このスピリットの効果
    let ow = null; try { const at = cardAt(st, A.src); if (at[1] === "field") ow = at[0]; } catch (e) {}
    if (ow != null && ow !== q && isSpK(face(A.no, A.side || "A").kind) && kourinAb({no: A.no, side: A.side || "A"})) continue;  // 《煌臨》を持つ相手のスピリットの効果
    return true;
  }
  return false;
}
// 部品 kouPreOpenK（常時 tgt self・f・n）：f の自分のスピリットが『煌臨時』効果を発揮するとき、その前にデッキの上から n 枚をオープンし、その『煌臨時』効果が名前で指定したカード（countEachW6 の names）を1枚ずつ手札に加え、残りを破棄できる（CB01-055。手札に加えたカードはその『煌臨時』で使える：公式Q&A CB01-055）
// 積まれたばかりの『煌臨時』（st.pend）に前置きの手順（A.prefix）を付ける。名前を指定していない『煌臨時』には付けない
function kouPreK(st, p, fc) {
  const pl = st.players[p], fl = pl.field.flatMap(x => staticActive(st, p, x).map(([t]) => t)).filter(t => t.op === "flag" && t.k === "kouPreOpenK" && cardOk(st, p, fc, face(fc.no, fc.side || "A"), t.f || {}, true));
  if (!fl.length) return;
  for (const w of st.pend || []) { const A = w.auto; if (!A || A.inline || A.src !== fc.uid || A.prefix) continue; const ab = abilityOf(A.no, A.side, A.ab); if (!ab || !(ab.trig || []).includes("kourin")) continue;
    const names = [...new Set((ab.steps || []).filter(t => t.op === "countEachW6").flatMap(t => t.names || []))]; if (!names.length) continue;
    A.prefix = [{op: "may", what: `『煌臨時』の前に、デッキの上から${fl[0].n || 3}枚をオープンする（${names.join("・")}）`, skip: 3}, {op: "open", n: fl[0].n || 3}, {op: "kouPickEachK", names}, {op: "rest", to: "trash"}, {op: "ctxReset"}]; }
}
// 煌臨元カード1枚を自動で破棄する（代償。kouLifeSave・magicNegate の pay kou）。推定：選ぶ側の得を考えず、コストの一番低いものを破棄する。破棄された時の効果（kouDiscarded）は、このスピリットの効果・自分の効果として積む
function kouDiscardAutoK(st, q, fc) {
  const pl = st.players[q]; if (!fc || !(fc.kou || []).length) return null;
  let i = 0; fc.kou.forEach((k, j) => { if ((face(k.no, k.side || "A").cost || 0) < (face(fc.kou[i].no, fc.kou[i].side || "A").cost || 0)) i = j; });
  const k = fc.kou.splice(i, 1)[0]; if (!fc.kou.length) delete fc.kou;
  pl.trash.push(k); log(st, q, `${cnameFc(fc)}：煌臨元カード ${face(k.no, k.side || "A").name} を破棄した`); fx(st, "discard", q, [k]);
  for (const ab of face(k.no, k.side || "A").abilities || []) if (ab.kind === "event" && ab.zone === "kou" && ab.ev && ab.ev.ev === "kouDiscarded" && (!ab.ev.hostF || cardOk(st, q, fc, face(fc.no, fc.side || "A"), ab.ev.hostF, true))) queueAbility(st, q, {uid: k.uid, no: k.no, side: k.side || "A"}, ab, "破棄された時");
  return k;
}
// 部品 kouLifeSave（常時 tgt self）：相手によって自分のライフが減るとき、このスピリットの煌臨元カード1枚を破棄して減らさない（SD39-008。何個減るときでも1枚：公式Q&A SD39-008）。推定：使えるときはいつも使う（lifeSaveTemoto と同じ）
function kouLifeSaveK(st, q, hit) {
  if (!hit) return hit;
  for (const c of st.players[q].field) if ((c.kou || []).length && staticActive(st, q, c).some(([t]) => t.op === "flag" && t.k === "kouLifeSave" && t.tgt === "self")) { kouDiscardAutoK(st, q, c); log(st, q, `${cnameFc(c)} の効果で、ライフは減らない`); return 0; }
  return hit;
}
// ================================================================ 9期 担当 K2 の部品（BS42・BS43・BSC30・BSC31 の煌臨の行。PARTS.md「9期 担当 K2 の部品」）
// 選ぶ手順（kouOps から。"wait"／"cont"／null）
function kouOpsK2(st, p, A, s, steps) {
  const ctx = A.ctx, pl = st.players[p], nm = face(A.no, A.side).name;
  if (s.op === "kouNxPickK2") {  // 部品 kouNxPickK2：離れたスピリットの元の煌臨元のネクサスカード（ctx.kouNxK2。同じ場所へ行ったもの）から1枚を選ぶ（選ばなくてよい）
    const cands = (ctx.kouNxK2 || []).filter(u => pl.trash.some(x => x.uid === u) || pl.hand.some(x => x.uid === u) || pl.deck.some(x => x.uid === u));
    if (!cands.length) { ctx.sel = []; ctx.did = false; A.pc++; return "cont"; }
    prompt(st, p, "choose", {reason: `${nm}：煌臨元だったネクサスカード1枚を、コストを支払わずに配置する？（選ばなければ配置しない）`, cands, n: 1, upto: true, goal: "help", what: "trash", cards: cands.map(u => ({uid: u, no: kouFind(st, p, u)[1] ? kouFind(st, p, u)[1].no : pl.deck.find(x => x.uid === u).no}))});
    return "wait";
  }
  return null;
}
// 絞り flashMagicK2 の中身：フラッシュ効果（マジックのフラッシュ／マジックカードとしても扱うスピリットカードの［フラッシュ］）の能力
function flashMagicAbK2(fa) { return (fa.abilities || []).find(a => a.steps && ((a.kind === "magic" && (a.timing || []).includes("flash")) || (a.asMagic && (a.act || []).includes("フラッシュ")))) || null; }
// 状態を変える手順（kouExec から）
function kouExecK2(st, p, A, s) {
  const ctx = A.ctx, pl = st.players[p];
  if (s.op === "kouTrigK2") {  // 部品 kouTrigK2：このスピリットの『このスピリットの煌臨時』効果を発揮する／させる（BS42-071・BS43-008。《煌臨》したことにはならない）
    const fc = pl.field.find(x => x.uid === A.src); if (!fc) { ctx.did = false; return true; }
    fire(st, "kourin", p, fc); kouPreK(st, p, fc); ctx.did = true; return true;
  }
  if (s.op === "kouMagicK2") {  // 部品 kouMagicK2：選んだカード（ctx.sel。破棄した煌臨元のマジックカード）のフラッシュ効果を、コストを支払わずに発揮する（BS43-057。カードはトラッシュのまま。発揮が終わってからこの効果の続き）
    let k = 0; st.pend = st.pend || []; const pend0 = st.pend.length;
    for (const u of ctx.sel || []) {
      const c = pl.trash.find(x => x.uid === u); if (!c) continue;
      if (trashLocked(st, p, c, A.src)) { log(st, p, `${face(c.no, c.side || "A").name}：トラッシュのカードの効果は使えない`); continue; }
      const fa = face(c.no, c.side || "A"), ab = flashMagicAbK2(fa); if (!ab) continue;
      const steps = ab.steps.filter(t => t.op !== "pay" && t.op !== "temotoSelf");
      log(st, p, `（自動）${fa.name} のフラッシュ効果をコストを支払わずに発揮する`);
      const w = queueAbility(st, p, {uid: c.uid, no: c.no, side: c.side || "A"}, {steps, text: ab.text || ab.line || "", granted: true}, "マジックの効果");
      if (w && w.auto) w.auto.ctx.srcKind = "magic"; k++;
    }
    const mine = st.pend.splice(pend0); if (mine.length) { st.windows.unshift(...mine); ctx.uYield = true; }
    ctx.did = k > 0; return true;
  }
  return false;
}
// ---- 煌臨の共通部品：効果の手順（op）。PARTS.md「9期 担当 K の部品」
// どこにあっても（手札・トラッシュ・デッキ・バースト・フィールド）カード c を探す
function kouFind(st, p, u) { const pl = st.players[p]; for (const z of ["hand", "trash", "deck"]) { const c = pl[z].find(x => x.uid === u); if (c) return [z, c]; } if (pl.burst && pl.burst.uid === u) return ["burst", pl.burst]; const fc = pl.field.find(x => x.uid === u); return fc ? ["field", fc] : [null, null]; }
// 自分のスピリットの煌臨元カード（host：self＝このスピリット／sel＝選んだ／ev＝出来事の／any＝自分のスピリットすべて）
function kouHostsOf(st, p, A, host) { const pl = st.players[p], ctx = A.ctx; const ids = host === "self" ? [A.src] : host === "sel" ? (ctx.sel || []) : host === "ev" ? [ctx.ev] : host === "kou" ? [ctx.kouDone] : pl.field.map(x => x.uid); return pl.field.filter(x => ids.includes(x.uid) && (x.kou || []).length && !kouImmuneK(st, p, x, A)); }
// 破壊されてトラッシュにある、このスピリット（A.src）の元の煌臨元カード（『破壊時』の「このスピリットの煌臨元カード」。st.lastKou。9期 担当 K）
function kouDeadOf(st, p, A) { const pl = st.players[p]; if (pl.field.some(x => x.uid === A.src)) return []; const L = (st.lastKou || {})[A.src]; if (!L || L.turn !== st.turn) return []; return L.kou.map(u => pl.trash.find(x => x.uid === u)).filter(Boolean); }
function kouUnderCands(st, p, A, s) { const out = []; if ((s.host || "self") === "self") for (const k of kouDeadOf(st, p, A)) if ((s.pos !== "bottom" || k === kouDeadOf(st, p, A)[0]) && (!s.f || cardOk(st, p, null, face(k.no, k.side || "A"), s.f, true))) out.push({k, h: null}); for (const h of kouHostsOf(st, p, A, s.host || "self")) (h.kou || []).forEach((k, i) => { if ((s.pos === "bottom" && i !== 0) || (s.pos === "top" && i !== h.kou.length - 1)) return; if (!s.f || cardOk(st, p, null, face(k.no, k.side || "A"), s.f, true)) out.push({k, h}); }); return out; }
// 選ぶ手順（runAuto0 から。"wait" を返したら答えを待つ。null なら kouOps の手順ではない）
function kouOps(st, p, A, s, steps) {
  if (/K2$/.test(s.op)) return kouOpsK2(st, p, A, s, steps);  // 9期 担当 K2 の部品（選ぶ手順）
  const ctx = A.ctx, pl = st.players[p], nm = face(A.no, A.side).name;
  if (s.op === "kouSrc") {  // 部品 kouSrc：効果で《煌臨》で重ねるカードを選ぶ（from：hand・temoto・trash・open・src・milled、f：絞り。重ねる先がいて、ソウルコアが使えるものだけ）
    const onto = s.onto === "self" ? [A.src] : s.onto === "sel" ? (ctx.sel || []).slice() : s.onto === "ev" ? (ctx.ev ? [ctx.ev] : []) : s.onto === "evFuseK2" ? pl.field.filter(x => x.uid === ctx.ev || (x.brv && x.brv.uid === ctx.ev) || (x.brv2 && x.brv2.uid === ctx.ev)).map(x => x.uid) : null;  // 9期 K2 onto evFuseK2：召喚されたブレイヴ（スピリット状態ならそのブレイヴ、合体したならその合体スピリット。BS42-X03）
    ctx.kouO = {onto, ontoF: s.ontoF, notSelf: !!s.notSelf, src: A.src, ignore: !!s.ignore};
    const pool = [];
    for (const z of s.from || ["hand"]) {
      if (z === "hand") pool.push(...pl.hand.filter(c => !c.temoto)); if (z === "temoto") pool.push(...pl.hand.filter(c => c.temoto)); if (z === "trash") pool.push(...pl.trash);
      if (z === "open") pool.push(...pl.deck.filter(c => (ctx.open || []).includes(c.uid))); if (z === "milled") pool.push(...pl.trash.filter(c => (ctx.milled || []).includes(c.uid)));
      if (z === "src") { const [, c] = kouFind(st, p, A.src); if (c && !pl.field.includes(c)) pool.push(c); }
    }
    // 『破壊時』の「このスピリットに《煌臨》で重ねることで、同じ状態でフィールドに残る」（BS40-052）：トラッシュにあるこのスピリットを、破壊されたときのコア・状態・煌臨元で仮にフィールドに置いて見る（このあと手順 revive で戻してから kouHost）
    // 9期 K2：onto ev も同じ（「自分のスピリットは、相手によって破壊された時、〜そのスピリット1体に《煌臨》で重ねられる」BS42-025。破壊された出来事のスピリット）
    const du = s.onto === "self" ? A.src : s.onto === "ev" ? ctx.ev : null;
    const dead = du && !pl.field.some(x => x.uid === du) ? pl.trash.find(x => x.uid === du) : null, dc = dead && (st.deadCores || {})[du];
    const virt = dead && dc ? {uid: dead.uid, no: dead.no, side: dead.side || "A", state: dc.state || "up", cores: dc.n || 0, bp_mod: 0, owner: p, kou: kouDeadOf(st, p, du === A.src ? A : {src: du}).map(k => ({uid: k.uid, no: k.no, side: k.side || "A"}))} : null;
    if (virt) pl.field.push(virt);
    let cands;
    try {
    cands = pool.filter(c => { const ab = kourinAb(c); if (!ab) return false; const cf = face(c.no, c.side || "A");
      if (s.f && !cardOk(st, p, null, cf, s.f, true)) return false;
      if (!s.asPaid && !kouSoulOk(st, p, s.noSoul ? "none" : ab.cost === "remove" ? "remove" : ab.cost === "soulTo" ? "soulTo" : "trash", ab) && !kouAltPayK2(st, p, c, ctx.kouO)) return false;  // 9期 K2 asPaid：「ソウルコアをトラッシュに置いたものとして」はソウルコアが要らない（公式Q&A BS43-002）。kouAltPayK2：重ねる先の kouDiscardPayK2  // 「ソウルコアをトラッシュに置かずに」でも、ソウルコアがトラッシュにあればできない（公式Q&A BS41-021 ほか）
      return kourinHosts(st, p, c, ctx.kouO).length > 0; }).map(c => c.uid);
    } finally { if (virt) pl.field.splice(pl.field.indexOf(virt), 1); }
    const zj = s.from && s.from.length === 1 && s.from[0] === "trash" ? "trash" : "hand";
    if (!cands.length) { ctx.sel = []; ctx.did = false; A.pc++; return "cont"; }
    if (s.must && cands.length === 1) { ctx.sel = cands; ctx.did = true; A.pc++; return "cont"; }
    prompt(st, p, "choose", {reason: `${nm}：《煌臨》で重ねるカードを選ぶ${s.must ? "" : "（選ばなければ重ねない）"}`, cands, n: 1, upto: !s.must, goal: "help", what: zj, cards: cands.map(u => ({uid: u, no: kouFind(st, p, u)[1].no}))});
    return "wait";
  }
  if (s.op === "kouHost") {  // 部品 kouHost：kouSrc で選んだカードを重ねる自分のスピリットを選ぶ
    const u = (ctx.sel || [])[0]; ctx.kouCardU = u || null;
    const c = u ? kouFind(st, p, u)[1] : null, hosts = c ? kourinHosts(st, p, c, ctx.kouO || {}).map(x => x.uid) : [];
    if (!hosts.length) { ctx.sel = []; ctx.did = false; A.pc++; return "cont"; }
    if (hosts.length === 1) { ctx.sel = hosts; A.pc++; return "cont"; }
    prompt(st, p, "choose", {reason: `${nm}：${face(c.no, c.side || "A").name} を重ねる自分のスピリットを選ぶ`, cands: hosts, n: 1, upto: false, goal: "help", what: "field"});
    return "wait";
  }
  if (s.op === "kouSel") {  // 部品 kouSel：煌臨元カードを選ぶ（host・f・pos（bottom/top）・n・upto・all）。選んだ煌臨元カードを ctx.sel に（kouDiscard fromSel・kouOut が使う）
    const cs = kouUnderCands(st, p, A, s), n = s.n || 1;
    ctx.kouHostSel = (ctx.sel || []).slice();
    if (!cs.length || (!s.upto && !s.all && cs.length < n)) { ctx.sel = []; ctx.did = false; A.pc++; return "cont"; }
    if (s.all || (!s.upto && cs.length <= n) || (!s.upto && new Set(cs.map(x => x.k.no)).size === 1)) { ctx.sel = (s.all ? cs : cs.slice(0, n)).map(x => x.k.uid); ctx.did = true; A.pc++; return "cont"; }
    prompt(st, p, "choose", {reason: `${nm}：煌臨元カードを${n}枚${s.upto ? "まで" : ""}選ぶ`, cands: cs.map(x => x.k.uid), n, upto: !!s.upto, goal: "help", what: "kou", cards: cs.map(x => ({uid: x.k.uid, no: x.k.no}))});
    return "wait";
  }
  if (s.op === "kouAddHost") {  // 部品 kouAddHost：煌臨元カードとして下に追加する先（自分のスピリット。hostF の絞り）を選ぶ。追加するカード（cards：self・sel）を控える
    ctx.kouAddCards = s.cards === "self" ? [A.src] : (ctx.sel || []).slice();
    const hs = s.host === "self" ? pl.field.filter(x => x.uid === A.src) : s.host === "ev" ? pl.field.filter(x => x.uid === ctx.ev) : s.host === "kou" ? pl.field.filter(x => x.uid === ctx.kouDone) : pl.field.filter(x => !ctx.kouAddCards.includes(x.uid) && x.no !== BUNSHIN_NO && isSpK(face(x.no, x.side || "A").kind) && cardOk(st, p, x, face(x.no, x.side || "A"), s.hostF || {}, true));
    const cands = hs.filter(x => !ctx.kouAddCards.includes(x.uid)).map(x => x.uid);
    if (!ctx.kouAddCards.length || !cands.length) { ctx.sel = []; ctx.did = false; A.pc++; return "cont"; }
    if (cands.length === 1) { ctx.sel = cands; A.pc++; return "cont"; }
    prompt(st, p, "choose", {reason: `${nm}：煌臨元カードとして下に追加する自分のスピリットを選ぶ`, cands, n: 1, upto: false, goal: "help", what: "field"});
    return "wait";
  }
  return null;
}
// 状態を変える手順（execStep から）
function kouExec(st, p, A, s) {
  if (/K2$/.test(s.op)) return kouExecK2(st, p, A, s);  // 9期 担当 K2 の部品
  const ctx = A.ctx, pl = st.players[p];
  if (s.op === "kourinFx") {  // 部品 kourinFx：kouSrc・kouHost で選んだカードを、選んだスピリットに重ねる（noSoul：ソウルコアをトラッシュに置かずに）。ctx.did：重ねた／ctx.kouDone：重ねたスピリット
    const u = ctx.kouCardU, h = (ctx.sel || [])[0]; delete ctx.kouCardU;
    const c = u ? kouFind(st, p, u)[1] : null, fc = h ? pl.field.find(x => x.uid === h) : null;
    if (!c || !fc || !kourinAb(c)) { ctx.did = false; return true; }
    const ab = kourinAb(c); let pay = s.noSoul || s.asPaid ? "none" : ab.cost === "remove" ? "remove" : ab.cost === "soulTo" ? "soulTo" : "trash";  // ソウルコアは《煌臨》で指定された場所に置く（公式Q&A CB02-006）
    if (!s.asPaid && !kouSoulOk(st, p, pay, ab)) { if (pay === "trash" && kouAltPayK2(st, p, c, {onto: [fc.uid]})) pay = "discardK2"; else { log(st, p, "《煌臨》できなかった"); ctx.did = false; return true; } }  // 9期 K2：重ねる先の kouDiscardPayK2（手札1枚を破棄して、ソウルコアをトラッシュに置いたものとして扱う。BS43-002）
    if (!kourinHosts(st, p, c, Object.assign({}, ctx.kouO || {}, {onto: [fc.uid]})).length) { log(st, p, "《煌臨》できなかった"); ctx.did = false; return true; }
    kourinCore(st, p, c, fc, {pay}); kourinAfter(st, p, fc);
    ctx.kouDone = fc.uid; ctx.sel = [fc.uid]; ctx.did = true; return true;
  }
  if (s.op === "kouAdd") {  // 部品 kouAdd：ctx.kouAddCards のカードを、選んだスピリット（ctx.sel[0]）の下に煌臨元カードとして追加する（一番下へ）。フィールドのカードのコアはリザーブへ（公式Q&A BS41-007）。trig：『煌臨時』効果を発揮させる・untap：回復させる
    const h = (ctx.sel || [])[0], host = pl.field.find(x => x.uid === h), cards = ctx.kouAddCards || []; delete ctx.kouAddCards;
    if (!host || !cards.length) { ctx.did = false; return true; }
    const add = [];
    for (const u of cards) {
      const [z, c] = kouFind(st, p, u); if (!c || c === host) continue;
      if (z === "field") {
        const grants = staticActive(st, p, c).map(([t]) => t).filter(t => t.op === "flag" && t.k === "onKouAdd" && A.src === c.uid && cardOk(st, p, host, face(host.no, host.side || "A"), t.f || {}, true));  // 部品 onKouAdd：このスピリットの効果で Xの下に追加されるとき（BS41-053）
        for (const t of grants) (st.pend = st.pend || []).push({player: p, reason: `${cnameFc(c)}：煌臨元カードとして追加されるとき`, auto: {src: c.uid, no: c.no, side: c.side || "A", inline: {steps: t.v, text: "煌臨元カードとして追加されるとき"}, pc: 0, ctx: {sel: [host.uid], did: true, open: []}}});
        pl.field.splice(pl.field.indexOf(c), 1); pl.cores.reserve += c.cores || 0; if (pl.soul === c.uid) pl.soul = "reserve";
        const b = st.battle; if (b && (c.uid === b.attacker || c.uid === b.blocker)) (b.gone = b.gone || []).push(c.uid);
        const sub = (c.kou || []).map(k => ({uid: k.uid, no: k.no, side: k.side || "A"}));
        if (c.brv) { sub.push({uid: c.brv.uid, no: c.brv.no, side: c.brv.side || "A"}); }  // 推定：合体していたブレイヴも一緒に煌臨元カードにする（公式Q&A BS41-007 はスピリット状態で残すこともできる）
        add.push(...sub, {uid: c.uid, no: c.no, side: c.side || "A"});
      } else { const zl = z === "burst" ? null : pl[z]; if (zl) zl.splice(zl.indexOf(c), 1); else pl.burst = null; pl.revealed = (pl.revealed || []).filter(x => x !== u); if (pl.peek) pl.peek = pl.peek.filter(x => x !== u); ctx.open = (ctx.open || []).filter(x => x !== u); add.push({uid: c.uid, no: c.no, side: c.side || "A"}); }
    }
    if (!add.length) { ctx.did = false; return true; }
    host.kou = add.concat(host.kou || []);
    log(st, p, `${add.map(c => face(c.no, c.side).name).join("・")} を ${cnameFc(host)} の下に煌臨元カードとして追加した（煌臨元${host.kou.length}枚）`);
    if (s.untap && host.state !== "up") { host.state = "up"; fireEvent(st, "untapped", {owner: p, card: host, by: p, effect: true}); }
    if (s.trig) { fire(st, "kourin", p, host); kouPreK(st, p, host); }  // 「そのスピリットの『このスピリットの煌臨時』効果を発揮させ」（BS41-X04・BS41-033。《煌臨》したことにはならない）
    ctx.kouDone = host.uid; ctx.mult = add.length; ctx.did = true; ruleProcess(st); return true;
  }
  if (s.op === "kouOut") {  // 部品 kouOut：選んだ煌臨元カード（ctx.sel。kouSel）を to（trash＝破棄・hand＝手札に戻す）へ。ctx.mult：枚数（「2枚分として扱う」kouAsTwo を足す）。破棄されたカードの「この煌臨元カードが〜破棄された時」（ev kouDiscarded）を積む
    let n = 0; const got = [];
    for (const u of ctx.sel || []) { const h = pl.field.find(x => (x.kou || []).some(k => k.uid === u)); if (!h) { const L = (st.lastKou || {})[A.src], ti = pl.trash.findIndex(x => x.uid === u); if (L && L.kou.includes(u) && ti >= 0) { L.kou = L.kou.filter(x => x !== u); got.push([pl.trash.splice(ti, 1)[0], {uid: A.src, no: A.no, side: A.side}]); } continue; } const i = h.kou.findIndex(k => k.uid === u), k = h.kou.splice(i, 1)[0]; if (!h.kou.length) delete h.kou; got.push([k, h]); }  // 破壊されたこのスピリットの元の煌臨元（トラッシュ）も（kouDeadOf）
    for (const [k, h] of got) {
      (s.to === "hand" ? pl.hand : s.to === "deck_bottom" ? pl.deck : pl.trash).push(k); n++;  // deck_bottom：10期 W1（P18-03）
      if (s.to !== "hand") for (const t of kouCardFlags(k)) if (t.k === "kouAsTwo" && A.src === h.uid && cardOk(st, p, h, face(h.no, h.side || "A"), t.hostF || {}, true)) { n++; log(st, p, `${face(k.no, k.side || "A").name} は2枚分として扱う`); }  // 部品 kouAsTwo（BS40-XX01）
    }
    if (got.length) { log(st, p, `煌臨元カード ${got.map(([k]) => face(k.no, k.side || "A").name).join("・")} を${s.to === "hand" ? "手札に戻した" : "破棄した"}`); fx(st, s.to === "hand" ? "move" : "discard", p, got.map(([k]) => k), s.to === "hand" ? {from: "field", to: "hand"} : undefined); }
    if (s.to !== "hand") for (const [k, h] of got) for (const ab of face(k.no, k.side || "A").abilities || []) {  // 出来事 kouDiscarded（煌臨元カードの効果。zone kou）：subj host＝このカードに【煌臨中】のスピリットの効果で／me＝自分の効果で（BS40-RV004・BS41-RV003）
      if (ab.kind !== "event" || ab.zone !== "kou" || !ab.ev || ab.ev.ev !== "kouDiscarded") continue;
      if (ab.ev.subj === "host" && A.src !== h.uid) continue;  // me：自分の効果で（この手順は自分の効果なので、いつも満たす）
      if (ab.ev.hostF && !cardOk(st, p, h, face(h.no, h.side || "A"), ab.ev.hostF, true)) continue;
      queueAbility(st, p, {uid: k.uid, no: k.no, side: k.side || "A"}, ab, "破棄された時");
    }
    ctx.mult = n; ctx.did = got.length > 0; return true;
  }
  if (s.op === "kouTake") {  // 部品 kouTake：選んだ煌臨元カード（ctx.sel）をいったんトラッシュへ出し（kouBack で戻す）、次の summon の対象にする
    const back = [];
    for (const u of ctx.sel || []) { const h = pl.field.find(x => (x.kou || []).some(k => k.uid === u)); if (!h) continue; const k = h.kou.splice(h.kou.findIndex(k => k.uid === u), 1)[0]; if (!h.kou.length) delete h.kou; pl.trash.push(k); back.push({uid: k.uid, host: h.uid}); }
    ctx.kouTmpN = back; ctx.sel = back.map(x => x.uid); ctx.did = back.length > 0; return true;
  }
  if (s.op === "kouBackN") {  // 部品 kouBackN：kouTake で出して召喚されなかったカードを元の煌臨元に戻す
    for (const t of ctx.kouTmpN || []) { const i = pl.trash.findIndex(x => x.uid === t.uid), h = pl.field.find(x => x.uid === t.host); if (i < 0) continue; const c = pl.trash.splice(i, 1)[0]; if (h) (h.kou = h.kou || []).unshift(c); else pl.trash.push(c); }
    delete ctx.kouTmpN; return true;
  }
  if (s.op === "kouLastSel") {  // 部品 kouLastSel：この効果でフィールドを離れたスピリット（ctx.sel の最初）の、一番下（pos bottom）の煌臨元カード（同じ場所へ行ったもの）を対象にする（f に合うときだけ。BS40-093）
    ctx.kouSelPrev = (ctx.sel || []).slice();
    const L = (st.lastKou || {})[(ctx.kouLeft || ctx.sel || [])[0]], u = L && (s.pos === "top" ? L.kou[L.kou.length - 1] : L.kou[0]);
    const [z, c] = u ? kouFind(st, p, u) : [null, null];
    ctx.sel = c && z !== "field" && (!s.f || cardOk(st, p, null, face(c.no, c.side || "A"), s.f, true)) ? [u] : []; ctx.did = ctx.sel.length > 0; return true;
  }
  if (s.op === "accelVoidK") { const pl0 = st.players[p], i = pl0.hand.findIndex(x => x.uid === A.src); if (i >= 0) { const c = pl0.hand.splice(i, 1)[0]; delete c.temoto; pl0.trash.push(c); log(st, p, `${face(c.no, c.side || "A").name} は無効にされ、トラッシュに置かれた`); } return true; }  // 無効にされた【アクセル】のカード（BS41-RV008）
  if (s.op === "kouPickEachK") {  // 部品 kouPickEachK：オープンしたカード（ctx.open）から、names の名前1つにつき別々の1枚ずつ（一番多く当たる組み合わせ）を手札に加える（CB01-055）
    const cs = (ctx.open || []).map(u => pl.deck.find(x => x.uid === u)).filter(Boolean), hit = (c, nm) => cardOk(st, p, null, face(c.no, c.side || "A"), {nameHas: nm}, true), used = new Map();
    const aug = (i, seen) => { for (let j = 0; j < s.names.length; j++) { if (!hit(cs[i], s.names[j]) || seen.has(j)) continue; seen.add(j); if (!used.has(j) || aug(used.get(j), seen)) { used.set(j, i); return true; } } return false; };
    for (let i = 0; i < cs.length; i++) aug(i, new Set());
    const got = [...used.values()].map(i => cs[i].uid); if (got.length) pickMove(st, p, got, "hand", ctx); ctx.open = (ctx.open || []).filter(u => !got.includes(u)); ctx.did = got.length > 0; return true; }
  if (s.op === "kouSelBackK") { if (ctx.kouSelPrev) ctx.sel = ctx.kouSelPrev; delete ctx.kouSelPrev; return true; }  // 部品 kouSelBackK：kouLastSel の前の ctx.sel に戻す（BS40-093）
  if (s.op === "noSealK") { (st.noSealK = st.noSealK || {})[other(p)] = true; log(st, p, "ゲーム中、相手は《封印》できない"); ctx.did = true; return true; }  // 部品 noSealK：ゲーム中、相手は《封印》できない（すでにライフにあるソウルコアはそのまま：公式Q&A BS40-XX02）
  if (s.op === "reAtkKou") {  // 部品 reAtkKou：このターンの間、このスピリットに《煌臨》した（f の）スピリットは、バトル終了後、続けてもう1回だけアタックできる（BS40-RV002）
    const me = pl.field.find(x => x.uid === A.src); if (!me) { ctx.did = false; return true; }
    (st.turnRules = (st.turnRules || []).filter(r => r.turn === st.turn)).push({k: "reAtkKou", p, turn: st.turn, src: me.uid, kouLen: (me.kou || []).length, f: s.f || {}}); log(st, p, "このターンの間：このスピリットに《煌臨》したスピリットは、バトル終了後、続けてもう1回だけアタックできる"); ctx.did = true; return true;
  }
  return false;
}
// フィールドを離れるとき：「このカードに【煌臨中】のカードがフィールドを離れるとき、この煌臨元カードを召喚できる」（煌臨元の印 kouLeaveSummon。BS40-040・BS41-X04）／「このスピリットが相手の効果でフィールドを離れるとき、このスピリットの煌臨元カードすべてを召喚できる」（kouLeaveSummonAll。BS40-X02）
// leaveField が、離れる前の印（all）と、行き先に置いたあとの煌臨元カード（kou）を渡す。召喚は行き先（トラッシュ・手札・デッキ）から。opOnly：相手の効果で離れるときだけ
function kouLeaveQueue(st, p, fc, kou, allFlags, byOpFx) {
  st.lastKou = st.lastKou || {}; st.lastKou[fc.uid] = {kou: kou.map(k => k.uid), turn: st.turn};  // kouLastSel が見る
  const one = [];
  for (const k of kou) for (const t of kouCardFlags(k)) if (t.k === "kouLeaveSummon" && (!t.opOnly || byOpFx)) one.push(k);
  for (const k of one) (st.pend = st.pend || []).push({player: p, reason: `${face(k.no, k.side || "A").name}：煌臨中のカードがフィールドを離れるとき、この煌臨元カードを召喚できる`, auto: {src: k.uid, no: k.no, side: k.side || "A", inline: {steps: [{op: "may", what: "この煌臨元カードをコストを支払わずに召喚する"}, {op: "summon", tgt: "sel", how: "召喚", free: true}], text: "この煌臨元カードを、コストを支払わずに召喚できる"}, pc: 0, ctx: {sel: [k.uid], did: true, open: []}}});
  const rest = kou.filter(k => !one.includes(k));
  if (rest.length && allFlags.some(t => !t.opOnly || byOpFx)) (st.pend = st.pend || []).push({player: p, reason: `${face(fc.no, fc.side || "A").name}：フィールドを離れるとき、煌臨元カードすべてを召喚できる`, auto: {src: fc.uid, no: fc.no, side: fc.side || "A", inline: {steps: [{op: "may", what: "煌臨元カードすべてをコストを支払わずに召喚する"}, {op: "summon", tgt: "sel", how: "召喚", free: true}], text: "このスピリットの煌臨元カードすべてを、コストを支払わずに召喚できる"}, pc: 0, ctx: {sel: rest.map(k => k.uid), did: true, open: []}}});
}
// 「[フラッシュ]『〜』手札のこのカードは、…召喚できる」：今使えるならその手順を返す
function flashSummonAb(st, p, c) {
  if ((st.handGrant || []).some(g => g.turn === st.turn && g.uid === c.uid && g.k === "flashSummon") && st.step === "attack") return {op: "flashSummon", reserveOnly: true};  // 部品 handGrant（1期 ビートプリースト）
  for (const c2 of st.players[p].field) for (const [s] of staticActive(st, p, c2))  // 1期 緑芽吹く原野：手札の怪虫に【神速】
    if (s.op === "flag" && s.k === "handShinsoku" && cardOk(st, p, null, face(c.no), s.f || {})) return {op: "flashSummon", reserveOnly: true};
  if (handTrashMuted(st, p, c, "hand")) return null;
  for (const ab of face(c.no).abilities) for (const s of ab.kind === "static" ? ab.steps : []) {
    if (s.op !== "flashSummon" || !periodOk(st, p, c, s.period) || (s.c && !condOk(st, p, s.c, null))) continue;
    if (s.temoto && !c.temoto) continue;  // 手元のカードだけ（【アクセル】で手元に置いたもの。7期）
    if (s.once && ((st.used || {})[`${p}:${face(c.no).name}#fs`] === st.turn)) continue;
    return s;
  }
  return null;
}
function finishMagic(st) {
  const r = st.resolving;
  if (r) { st.resolving = null; if (r.stay) { (st.players[r.player].stay = st.players[r.player].stay || []).push(r.card); fireEvent(st, "stay_put", {owner: r.player, card: r.card, by: r.player});  /* 10期 W4 出来事 stay_put：マジックがフィールドに置かれた */ log(st, r.player, `${face(r.card.no, r.card.side || "A").name} は自分のフィールドに置かれたまま` + (r.stay === "field" ? "" : "、効果を発揮し続ける")); if (isSongFc(r.card)) { fireEvent(st, "songPlacedW4", {owner: r.player, by: r.player, face: face(r.card.no, r.card.side || "A")}); flushPend(st); } return; }  // 出来事 songPlacedW4（9期 W4）：自分のフィールドに【歌】を持つマジックカードが置かれた  // 部品 stayMagic（5期）
    if (r.toHand && r.temoto) r.card.temoto = true;  // 7期：オープンして手元に置く（手札のまま印）
    st.players[r.player][r.toBottom ? "deck" : r.toHand ? "hand" : "trash"].push(r.card);  // 4-4-1（toBottom：デッキの下。9期 担当 K）
    if (st.battle) { const m = st.battle.magics = st.battle.magics || {}; (m[r.player] = m[r.player] || []).push(r.card.uid); } }
}
function actCore(st, p, a) {  // 7-6-1-2-2
  if (st.prompt.kind !== "main") err("コアの移動はメインステップだけ");
  const pl = st.players[p], ok = ["reserve"].concat(pl.field.map(x => x.uid));
  if (!ok.includes(a.src) || !ok.includes(a.dst) || a.src === a.dst) err("コアの移動は自分のフィールドとリザーブの間だけ");
  if ([a.src, a.dst].some(u => { const x = pl.field.find(y => y.uid === u); return x && isGod(face(x.no, x.side)); })) err("創界神ネクサスの上には、《神託》などの効果でしかコアを置けず、メインステップに動かせない");
  const n = +(a.n ?? 1), soul = !!a.soul, bk = a.back, bn = bk ? +(bk.n ?? 0) : 0, bs = !!(bk && bk.soul);
  { const sc = pl.field.find(x => x.uid === a.src); if (sc && (n > 0 || soul) && hasState(st, p, sc, "coreLock")) err("このスピリットのコアは効果で取り除けない"); }
  { const sc = pl.field.find(x => x.uid === a.src); if (sc && hasState(st, p, sc, "noSelfZeroT2") && sc.cores + (pl.soul === sc.uid ? 1 : 0) - n - (soul ? 1 : 0) + bn + (bs ? 1 : 0) <= 0) err("このスピリットのコアは0個にできない"); }  // 状態 noSelfZeroT2（10期 W2 BS47-058）
  withRollback(st, () => swapCores(st, p, a.src, p, a.dst, n, soul, bn, bs));
  manualCoreMoved(st, p, a.dst, n > 0 || soul, bn > 0 || bs); manualCoreMoved(st, p, a.src, bn > 0 || bs, n > 0 || soul);
  log(st, p, `コア移動：${locJa(st, p, a.src)} → ${locJa(st, p, a.dst)} ${n}個` + (soul ? "（ソウルコア含む）" : "") +
    (bn || bs ? `、同時に ${locJa(st, p, a.dst)} → ${locJa(st, p, a.src)} ${bn}個` + (bs ? "（ソウルコア含む）" : "") : ""));
  if ((st.pend || []).length) { flushPend(st); setAfter(st, {then: "prompt", kind: "main", player: p}); if (!nextWindow(st)) windowsDone(st); }  // コアを置いたことで起きる効果（出来事 core_placed。5期 BS19-083）
}
// 左右合体ブレイヴ（異魔神）の右付け⇔左付け（メインステップ）。{card: 合体スピリットの uid, brave: ブレイヴの uid}。2体に合体していれば左右が入れ替わる。
// 分離して合体し直すのと同じ結果なのでメインステップならいつでも可。「合体したとき」は起こさない（推定）
function actBraveLr(st, p, a) {
  if (st.prompt.kind !== "main") err("左右の付け替えはメインステップだけ");
  const b = bravesOf(fieldCard(st, p, a.card)).find(x => x.lr && (!a.brave || x.uid === a.brave));
  if (!b) err("左右のあるブレイヴが合体していない");
  withRollback(st, () => {
    const to = hostsOfBrave(st, b.uid).map(([h, x]) => [h, x, x.lr === "R" ? "L" : "R"]);
    for (const [h, x, lr] of to) {
      const why = sideCond(st, p, h, braveFace(x), lr); if (why) err(why);
      if (bravesOf(h).some(y => y.uid !== x.uid && y.lr === lr)) err("反対側には別のブレイヴが合体している");
    }
    for (const [, x, lr] of to) x.lr = lr;
    log(st, p, `${braveFace(b).name} を付け替えた：${to.map(([h, , lr]) => `${cnameFc(h)}＝${lr === "R" ? "右" : "左"}合体`).join("／")}`);
  });
}
// ブレイヴの合体・分離・交換（メインステップ。コストは要らない）
// fuse：{brave: スピリット状態のブレイヴの uid か、合体スピリットの uid（交換：そのブレイヴを移す）, target: 合体先のスピリット}
function actFuse(st, p, a) {
  if (st.prompt.kind !== "main") err("合体はメインステップだけ");
  const pl = st.players[p], src = fieldCard(st, p, a.brave), host = fieldCard(st, p, a.target);
  if (src === host) err("同じカードには合体できない");
  withRollback(st, () => {
    if (src.brv && twinRoom(st, host, src.brv) && !fuseBlock(st, p, host, braveFace(src.brv), src.brv.lr === "L" ? "R" : "L")) { fuseInto(st, p, host, src.brv); return; }  // 左右合体：2体目に合体（1体目はそのまま）
    if (src.brv) {  // 交換：合体スピリットのブレイヴをほかのスピリットへ（2体の合体スピリットなら入れ替え）
      const b = src.brv, hb = host.brv2 ? null : host.brv;  // 2つ合体しているスピリットとは入れ替えず、足すだけ
      delete src.brv; bravePromote(src); if (hb) delete host.brv;
      const why = fuseBlock(st, p, host, braveFace(b)); if (why) err(why);
      if (hb) { const w2 = fuseBlock(st, p, src, braveFace(hb)); if (w2) err(w2); }
      fuseInto(st, p, host, b); if (hb) fuseInto(st, p, src, hb);
      log(st, p, "ブレイヴを交換した");
    } else {
      if (!face(src.no, src.side).brave) err("合体させるのはブレイヴ");
      const sf = face(src.no, src.side), full = host.brv && !braveEach(st, p, host) && !uncounted(sf, face(host.no, host.side)) && bravesOf(host).filter(b => !uncounted(braveFace(b), face(host.no, host.side))).length >= (brave2Ok(st, p, host, sf) ? 2 : 1);
      if (full) {  // 交換：スピリット状態のブレイヴと合体スピリットのブレイヴを入れ替える。外れたブレイヴは、スピリット状態だったブレイヴのコアを引き継ぐので、維持するコアは要らない（2026-12-15 ユーザー指示）
        const old = host.brv2 || host.brv;
        if (hasState(st, p, host, "noSplit")) err("このスピリットは効果で分離できない");
        if (ruleFlags(st, p, "noBraveSpirit").length) err("相手の効果で、ブレイヴをスピリット状態にできない");
        const why = fuseBlock(st, p, Object.assign({}, host, {brv: host.brv2 ? host.brv : null, brv2: null}), sf); if (why) err(why);
        if (host.brv2) delete host.brv2; else delete host.brv;
        if (hostsOfBrave(st, old.uid).length) { pl.field.splice(pl.field.indexOf(src), 1); fuseInto(st, p, host, {uid: src.uid, no: src.no, side: src.side, owner: src.owner || p}, src); return; }  // 外れる側が左右合体で、もう片方に残る
        const idx = pl.field.indexOf(src), nc = newFieldCard(old, p); nc.owner = old.owner || p; nc.cores = src.cores; nc.state = host.state; nc.summonTurn = src.summonTurn;  // 外れたブレイヴは合体スピリットの状態のまま（分離は両方同じ状態）
        if (pl.soul === src.uid) pl.soul = nc.uid;
        pl.field.splice(idx, 1, nc);
        if (src.state !== "up") host.state = "tapped";  // どちらかが疲労していれば合体スピリットは疲労（公式ルール）
        fuseInto(st, p, host, {uid: src.uid, no: src.no, side: src.side, owner: src.owner || p});
        log(st, p, `${braveFace(old).name} と ${sf.name} を交換した`);
        return;
      }
      const why = fuseBlock(st, p, host, sf); if (why) err(why);
      pl.field.splice(pl.field.indexOf(src), 1);
      fuseInto(st, p, host, {uid: src.uid, no: src.no, side: src.side, owner: src.owner || p}, src);
    }
  });
}
// split：{card: 合体スピリット, cores: {場所: 個数}}（ブレイヴを Lv1 にするコア。足りなければトラッシュ）
function actSplit(st, p, a) {
  if (st.prompt.kind !== "main") err("分離はメインステップだけ");
  const fc = fieldCard(st, p, a.card);
  if (!fc.brv) err("合体スピリットではない");
  const br = a.brave ? bravesOf(fc).find(x => x.uid === a.brave) : fc.brv2 || fc.brv;  // a.brave：分離するブレイヴ（省くと後から合体した方）
  if (!br) err("そのブレイヴは合体していない");
  if (hasState(st, p, fc, "noSplit")) err("このスピリットは効果で分離できない");  // 部品 noSplit（3期 強暴竜ディラノ・レックス）
  if (!a.swap && ruleFlags(st, p, "noBraveSpirit").length) err("相手の効果で、ブレイヴをスピリット状態にできない");
  withRollback(st, () => {
    const need = lv1Cost(newFieldCard(br, p)), have = sum(Object.values(a.cores || {}).map(Number));
    if (have > 0 && have < need) err(`ブレイヴを残すにはコア${need}個を置く（置かないならトラッシュへ。cores を省くか空に）`);
    splitBrave(st, p, fc, a.cores || {}, false, br.uid);
  });
}
// 初年度：効果以外（メインステップのコア移動）でコアを置いた・取り除いたとき
// ルビーの太陽 Lv2（置く・取り除くと疲労）、夢魔の寝所・魔影街 Lv2（増やしたら疲労）、メラット（置いたターンはアタックできない）
function payTouched(st, p, loc, added) {  // 部品 tapOnManualCore は、効果以外の置き方（コストの支払い・召喚で置くコア）でも疲労する（W6 BSC22-100。推定）
  const fc = st.players[p].field.find(x => x.uid === loc); if (!fc || fc.state !== "up" || !(hasState(st, p, fc, "tapOnManualCore") || added && hasState(st, p, fc, "tapOnManualAdd"))) return;
  fc.state = "tapped"; log(st, p, `${cnameFc(fc)} は効果以外でコアを${added ? "置いた" : "取り除いた"}ので疲労した`); fireEvent(st, "tapped", {owner: p, card: fc, by: p});
}
function manualCoreMoved(st, p, loc, added, removed) {
  const fc = st.players[p].field.find(x => x.uid === loc); if (!fc || (!added && !removed)) return;
  if (added) { fc.manualCore = st.turn; if (isSpK(face(fc.no, fc.side).kind)) fireEvent(st, "core_placed", {owner: p, card: fc, by: p, effect: false}); }  // 出来事 core_placed：効果以外（メインステップのコア移動）でも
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
const hasBurst = f => /[［\[][ＳS]?バースト|【バースト】/.test(f.effect);  // ［Ｓバースト：〜］もセットできる（9期 W4 で直した。公式Q&A「【起導】で発動したＳバーストのマジックを再びセットできる」）  // 半角の「[バースト：」で書かれたカード（BS25-073 ネオ・コールオブロストほか10枚）も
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
  if (!hasBurst(face(c.no))) err("バーストを持たないカード");
  if (ruleFlags(st, p, "noBurstSetW1").length) err("相手の効果で、バーストをセットできない");  // 9期 W1 決まり noBurstSetW1：バーストをセットできない（BS40-CP03）
  { const tax = ruleFlags(st, p, "burstSetTax").reduce((x, r) => x + (r.v || 0), 0); if (tax) { if (pl.cores.reserve < tax) err(`相手の効果で、リザーブのコア${tax}個をトラッシュに置かなければバーストをセットできない`); moveCores(st, p, "reserve", "trash", tax); log(st, p, `リザーブのコア${tax}個をトラッシュに置いてバーストをセット`); } }  // 決まり burstSetTax（4期 BS16-067）
  setOnce(st, p, "burst");
  if (pl.burst) { const old = pl.burst; moveCard(st, old.uid, "trash"); log(st, p, `前のバースト ${face(old.no).name} をトラッシュへ（バーストは1枚だけ。manual-eternal）`); }
  pl.hand = pl.hand.filter(x => x.uid !== c.uid);
  pl.burst = c;
  log(st, p, "バーストをセット");
  fireEvent(st, "burst_set", {owner: p, by: p}); flushPend(st, true);  // 部品 ev burst_set：バーストをセットしたとき（4期）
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
  { const m = st.players[p].mirage, ms = face(m.no, m.side || "A"); for (const ab of ms.abilities) if (ab.kind === "trigger" && (ab.trig || []).includes("mirage_set")) queueAbility(st, p, {uid: m.uid, no: m.no, side: m.side || "A"}, ab, "ミラージュのセット時");  // 『このミラージュのセット時』
    flushPend(st); setAfter(st, {then: "prompt", kind: "main", player: p}); if (!nextWindow(st)) windowsDone(st); }
}
function actEffect(st, p, a) {  // 自分の手番で、カードの効果を手動で処理する
  const k = st.prompt.kind, what = a.what || "効果";
  log(st, p, `効果を使う：${what}`);
  st.windows.unshift({player: p, reason: `${what}（手動で処理して完了）`});
  setAfter(st, k === "flash" ? {then: "flash_used", player: p} : {then: "prompt", kind: k, player: p});
  nextWindow(st);
}
// 「アタックできるとき、必ずアタックする」：アタックできる状態のまま残っていれば、アタックステップを終了できない（2026-12-08 ユーザー指示。場を離れれば効力なし）
function mustAttackers(st, p) { const once = st.step === "attack" && ruleFlags(st, p, "mustAttackOnce").length > 0 && !(st.atk && st.atk.turn === st.turn && st.atk[p] > 0); return st.players[p].field.filter(fc => (once || hasState(st, p, fc, "mustAttack")) && canAttack(st, p, fc)); }  // 部品 mustAttackOnce（常時 tgt rule）：可能ならターンに1回以上アタックする（4期 BS18-029）
function actEndStep(st, p) {
  const s = st.step;
  if (s === "attack" && st.active === p) { const ms = mustAttackers(st, p); if (ms.length) err(`${ms.map(cnameFc).join("・")} は効果でアタックしなければならない（アタックできる間はアタックステップを終了できない）`); }
  log(st, p, `${STEP_JA[s]}を終了`);
  if (s === "attack" && st.active === p && oneStepOffer(st, p)) return;
  runSteps(st, nextStep(st, s));
}

// ---------------------------------------------------------------- バトル（8）
const fights = fc => canFight(face(fc.no, fc.side)) || hasFx(fc, "asSpirit");
const isSpK = k => k === "spirit" || k === "token";  // トークンスピリットもスピリット（2026-12-08）
const canFight = f => ["spirit", "token", "ultimate"].includes(f.kind) && !f.category.includes("ネクサス");
const isUnitK = k => isSpK(k) || k === "ultimate";  // 6期：スピリットかアルティメット（アタック・ブロック・Lv・コアなど、場で戦うカードの決まり）
function actAttack(st, p, a) {
  const fc = fieldCard(st, p, a.card), f = face(fc.no, fc.side);
  if (!fights(fc)) err("アタックできるのはスピリットだけ [3-2-3]");
  const ra = reAtkNow(st, p); if (ra && ra.uid !== fc.uid) err("続けてもう1回アタックできるスピリットのアタックの途中（ほかのスピリットではアタックできない）"); if (ra) delete st.reAtk;
  if (fc.state !== "up" && !ra) err("回復状態のスピリットでアタックする [8-1-1-1]");
  if (noAttackNow(st, p, fc)) err("このスピリットは効果でアタックできない");
  if (atkLimited(st, p, fc)) err("効果で、このターンはもうアタックできない（合計回数の制限）");
  if (groupFlags(st, p, fc, "atkLimit").length) { if (!st.atkLim || st.atkLim.turn !== st.turn) st.atkLim = {turn: st.turn}; st.atkLim[p] = (st.atkLim[p] || 0) + 1; st.atkLim["u" + fc.uid] = (st.atkLim["u" + fc.uid] || 0) + 1; }  // each：1体ごとの回数も数える
  const htax = stateVal(st, p, fc, "atkHandTaxW4");  // 部品 atkHandTaxW4（9期 W4 BSC31-052）：手札 v 枚を破棄しなければアタックできない（破棄するカードはコストの低いものから自動・推定）
  if (htax && st.players[p].hand.length < htax) err(`アタックするには、手札${htax}枚を破棄する必要がある（相手の効果）`);
  if (htax) { const hd = st.players[p].hand.slice().sort((x, y) => face(x.no).cost - face(y.no).cost).slice(0, htax); handMove(st, p, hd.map(h => h.uid), "trash"); log(st, p, `相手の効果で、アタックするのに手札（${hd.map(h => face(h.no).name).join("・")}）を破棄した`); }
  const tax = stateVal(st, p, fc, "atkTax");
  if (tax) { if (st.players[p].cores.reserve < tax) err(`アタックするには${tax}コスト要る（相手の効果）`); st.players[p].cores.reserve -= tax; st.players[p].cores.trash += tax; log(st, p, `相手の効果で、アタックするのに${tax}コスト支払った`); }
  { const sc = stateVal(st, p, fc, "atkSelfCore"); if (sc) { if ((fc.cores || 0) < sc) err(`アタックするには、このスピリットのコア${sc}個をトラッシュに置く必要がある（相手の効果）`); fc.cores -= sc; st.players[p].cores.trash += sc; log(st, p, `相手の効果で、アタックするのに ${cnameFc(fc)} のコア${sc}個をトラッシュに置いた`); } }  // 部品 atkSelfCore（6期 BS27-013）
  { const sv = stateVal(st, p, fc, "atkSelfVoid"); if (sv) { if ((fc.cores || 0) < sv) err(`アタックするには、このスピリットのコア${sv}個をボイドに置く必要がある（相手の効果）`); fc.cores -= sv; log(st, p, `相手の効果で、アタックするのに ${cnameFc(fc)} のコア${sv}個をボイドに置いた`); } }  // 部品 atkSelfVoid（7期 BS33-075）
  const atkFirst = !(st.atk && st.atk.turn === st.turn && st.atk[p]);
  if (f.braveNoFight && (fc.godAtk === st.turn || !godBrave(st, p, fc))) err("このブレイヴはアタックできない");
  if (f.braveNoFight) { fc.godAtk = st.turn; log(st, p, `${cnameFc(fc)} は疲労せずにアタックする（ターンに1回）`); } else
  if (hasState(st, p, fc, "noTapAtk") || (atkFirst && hasState(st, p, fc, "noTapAtkFirst"))) log(st, p, `${cnameFc(fc)} は疲労せずにアタックする`);  // 部品 noTapAtk・noTapAtkFirst（7期 BS39-RV031・032：アタックするとき疲労しない／ターンの最初のアタックは疲労しない）
  else fc.state = "tapped";
  st.battleSeq = (st.battleSeq || 0) + 1;
  st.battle = {player: p, attacker: fc.uid, blocker: null, gone: []};
  for (const c of st.players[other(p)].field) if (!st.battle.designated && fights(c)) for (const [s] of staticActive(st, other(p), c)) if (s.op === "flag" && s.k === "forceDesignate" && cardOk(st, p, fc, f, s.f || {}, true)) { st.battle.designated = c.uid; log(st, p, `相手の効果で、${cnameFc(c)} を指定してアタックする`); break; }  // 部品 forceDesignate（常時 tgt self）：f に合う相手のスピリットは、このスピリットを指定してアタックしなければならない（4期 BS18-035）
  log(st, p, `${f.name}（BP${bp(st, p, fc)}）でアタック`);
  // 【激突】は常時の効果なので、アタックした瞬間に発揮したことを見せる（相手にブロックしなければいけないと伝える。2026-12-07 ユーザー指示）
  if (mustBlock(st)) {
    const ab = (abilitiesOf(fc) || []).find(x => abKw(x) === "激突" || /【激突】/.test(x.line || x.text || ""));
    log(st, p, `${f.name}：【激突】相手は可能ならブロックする`);
    fx(st, "effect", p, [fc], {text: ((ab && ab.text) || "相手のスピリットすべては、可能ならブロックする。").replace(/\n/g, " ").slice(0, 90), kw: "激突"});
  }
  { const k = ruleFlags(st, p, "blitz").length; if (k && (hasKwText(face(fc.no, fc.side).effect, "粉砕") || kwGranted(st, p, fc, "粉砕"))) { st.players[p].cores.trash += k; log(st, p, `ブリッツ：ボイドからコア${k}個をトラッシュへ`); } }  // 1期
  summonSetW10(st, p, fc);  // 10期 R SD46-005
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
  if (stage === "rush") { b.blocker = null; b.designated = b.rushNext; delete b.rushNext; stage = "flash1"; if (!st.players[q].field.some(x => x.uid === b.designated)) { b.designated = null; stage = "end"; } }
  if (stage === "flash1" && b.designated) {  // 指定アタック：ブロック前のフラッシュを挟まず、指定したスピリットとバトル（2026-12-08 ユーザー指示）
    const t = st.players[q].field.find(x => x.uid === b.designated);
    const atkFc = st.players[p].field.find(x => x.uid === b.attacker), bcs = atkFc ? blockCost(st, p, atkFc, q, t || {}) : {};
    if (t && (bcs.pay || bcs.tap || bcs.magic || bcs.hand || bcs.kill || bcs.kcore || bcs.fcore || bcs.lifeU || bcs.kfused || bcs.selfCore || bcs.lifeVoid || bcs.spTrash || bcs.heavyW2)) { b.designated = null; log(st, p, "ブロックに制約がかかる効果があるので、指定アタックにならず、ふつうのアタックとして続ける（2026-12-15 ユーザー指示：キャンサード・ザンデミリオンなど）"); }
    else if (t && fights(t)) { log(st, p, `指定アタック：${cnameFc(t)} とバトル`); return blockDo(st, q, t, face(t.no, t.side)); }  // 指定されたスピリットは「ブロックした」扱い（『ブロック時』「ブロックされたとき」が働く）
    else if (!b.designated) {} else log(st, p, "指定したスピリットがいないので、ふつうのアタックとして続ける");
  }
  if (stage === "flash1") { st.flash = {passes: 0, next: "block"}; prompt(st, ruleFlags(st, p, "flashFirstW1").length ? p : q, "flash"); }  // 8-1-2（9期 W1 決まり flashFirstW1：アタックしている側がフラッシュタイミングを先に行う。BS41-X05）
  else if (stage === "block") {  // 8-1-3
    st.flash = null;
    if (b.forceBlock) { const bo = b.blkOwner ?? q, t = st.players[bo].field.find(x => x.uid === b.forceBlock); delete b.forceBlock; if (t && fights(t)) { log(st, bo, `効果で、${cnameFc(t)} でブロックする`); return blockDo(st, bo, t, face(t.no, t.side)); } delete b.blkOwner; }  // 部品 forceBlockWith（4期 BS18-082）
    const atk = st.players[p].field.find(x => x.uid === b.attacker);
    const rw = ruleFlags(st, q, "blockUnblockable").length > 0;  // 1期 レッドウォール
    if (!rw && ((hasState(st, p, atk, "unblockable") && !((ruleFlags(st, q, "blockUnblockableF").length || st.players[q].field.some(x => hasState(st, q, x, "blockUnblockSelfW4"))) && blockers(st).length)) || fxOf(atk, "unblockableWhileW5").some(x => condOk(st, p, (x.v || {}).c, atk.uid)))) { log(st, q, "効果でブロックされない"); return unblockedGo(st); }
    if (!rw && atk && hasFx(atk, "unblockOnce") && atk.unblockT !== st.turn) { atk.unblockT = st.turn; log(st, q, "効果でブロックされない（ターンに1回）"); return battleNext(st, "resolve"); }  // 1期 強者統べる大地
    { const pc = pickBlockerCands(st); if (pc) { b.pickIds = pc; const two = hasFx(atk, "rentou") ? 2 : 1;
        prompt(st, p, "choose", {reason: "ブロックする相手のスピリット/アルティメットを指定できる（指定しなければ相手が選ぶ）", cands: pc.map((u, i) => { const t = st.players[q].field.find(x => x.uid === u); return `${i + 1}. ${cnameFc(t)}（BP${bp(st, q, t)}${t.state === "up" ? "" : "・疲労"}）`; }), n: Math.min(two, pc.length), upto: true, goal: "help", what: "blkforce"}); return; } }
    const can = blockers(st);
    if (!can.length) { log(st, q, "ブロックできるスピリットがいない"); return battleNext(st, "resolve"); }
    prompt(st, q, "block");
  } else if (stage === "rentou") {  // 部品 rentou：2体目のブロッカー
    const want = b.designated2 || b.picked2, list = blockers(st).filter(x => x.uid !== b.blocker);
    const sel = want && st.players[q].field.find(x => x.uid === want && x.uid !== b.blocker && fights(x));
    delete b.designated2; delete b.picked2;
    if (sel) return blockSecond(st, q, sel);
    const at = st.players[p].field.find(x => x.uid === b.attacker);
    if (!at || !hasFx(at, "rentou") || !list.length) return battleNext(st, "flash2");
    if (list.length === 1) return blockSecond(st, q, list[0]);
    b.rentouIds = list.map(x => x.uid);
    prompt(st, q, "choose", {reason: "【連刃】：2体目のブロッカーを選ぶ", cands: list.map((x, i) => `${i + 1}. ${cnameFc(x)}（BP${bp(st, q, x)}）`), n: 1, upto: false, goal: "help", what: "blk2"});
  } else if (stage === "pairpick") {  // 2体でブロックされた：ブロックしたスピリットの中からバトルする1体を、アタックした側が選ぶ
    const ids = (b.pair || []).filter(u => { const t = st.players[q].field.find(x => x.uid === u); return t && fights(t); });
    if (ids.length >= 2) {
      const cands = ids.map(u => { const t = st.players[q].field.find(x => x.uid === u); return `${cnameFc(t)}（BP${bp(st, q, t)}）`; });
      b.pairIds = ids;
      prompt(st, p, "choose", {reason: "相手が2体でブロックした：バトルするスピリットを1体選ぶ", cands, n: 1, upto: false, goal: "help", what: "blkpair"});
      return;
    }
    if (ids.length === 1) b.blocker = ids[0];
    delete b.pair; battleNext(st, "flash2");
  } else if (stage === "flash2") { st.flash = {passes: 0, next: "resolve"}; prompt(st, ruleFlags(st, p, "flashFirstW1").length ? p : q, "flash"); }  // 8-1-4
  else if (stage === "resolve") { st.flash = null;
    if (!b.gloriaAskedW10 && !b.blocker && gloriaOnW10(st, q)) { b.gloriaAskedW10 = true; prompt(st, q, "choose", {reason: "グロリアスシールド：デッキの上から6枚を除外する？（すべて黄1色ならライフは減らない）", cands: ["yes"], n: 1, upto: true, goal: "help", what: "yesno", gloria10: true}); return; }
    if (!b.resFired) { b.resFired = true;  // 部品 ev battle_resolve：バトル解決時（BP比べ／ライフを減らす前）の効果を先に処理（6期 SD23）
      const att = st.players[p].field.find(x => x.uid === b.attacker), bo = b.blkOwner ?? q, blk = b.blocker && st.players[bo].field.find(x => x.uid === b.blocker);
      const n0 = (st.pend || []).length;
      const blk2 = b.blocker2 && st.players[q].field.find(x => x.uid === b.blocker2); if (blk2) fireEvent(st, "battle_resolve", {owner: q, card: blk2, by: q});
      if (att && !blk && !b.designated) fireEvent(st, "unblocked", {owner: p, card: att, by: p});  // 部品 ev unblocked（9期 W4）：ブロックされなかった時（ライフを減らす前）
      if (att) fireEvent(st, "battle_resolve", {owner: p, card: att, by: p});
      if (blk) fireEvent(st, "battle_resolve", {owner: bo, card: blk, by: bo});
      if ((st.pend || []).length > n0) { flushPend(st); setAfter(st, {then: "battle", stage: "resolve"}); if (!nextWindow(st)) windowsDone(st); return; }
    }
    resolveBattle(st); }  // 8-1-5
  else if (stage === "end") {  // 8-1-7
    st.flash = null;
    if (b.blockedLife && b.blocker) { const x = b.blockedLife; delete b.blockedLife; lifeByEffect(st, p, x.n, st.players[p].field.find(c => c.uid === x.uid) || st.players[p].trash.find(c => c.uid === x.uid)); if (st.winner) return; }  // 8期W3 blockedLife
    if (!st.battle_end_windows) {
      st.battle_end_windows = true;
      { const at = st.players[p].field.find(x => x.uid === b.attacker);  // 部品 rentouGoneLife（7期 BS34-X01）：このバトルで消滅/破壊された、バトルした相手1体につきライフ1個
        const k = b.goneLife ? (b.foes || []).filter(u => st.players[q].trash.some(x => x.uid === u)).length : 0;
        if (k) lifeByEffect(st, p, k, at || st.players[p].trash.find(x => x.uid === b.attacker)); }
      for (const [who, u] of [[p, b.attacker], [q, b.blocker], [q, b.blocker2]]) { const fc = u && st.players[who].field.find(x => x.uid === u); if (fc) fireEvent(st, "battle_end", {owner: who, card: fc, by: who}); }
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
    for (const pl of Object.values(st.players)) for (const x of pl.field.slice()) if (x.merged) { x.merged.state = "tapped"; pl.field.push(x.merged); delete x.merged; log(st, x.owner, "重ねた分身スピリットは、疲労状態で分離した"); }  // 部品 bunMerge
    clearFx(st, "battle"); st.delayed = (st.delayed || []).filter(d => d.dur !== "battle");
    { const at = st.players[p].field.find(x => x.uid === b.attacker), r = at && (st.turnRules || []).find(r => r.turn === st.turn && r.k === "reAtkKou" && r.p === p && !r.used && r.src === at.uid && (at.kou || []).length > (r.kouLen || 0) && cardOk(st, p, at, face(at.no, at.side), r.f || {}, true));  // 9期 担当 K reAtkKou
      if (r) { r.used = true; st.reAtk = {uid: at.uid, turn: st.turn, p}; log(st, p, `${cnameFc(at)} は、続けてもう1回だけアタックできる`); } else if (!(st.reAtk && st.reAtk.bn === st.battleSeq)) delete st.reAtk; }
    st.battle = null;
    if (!st.winner) prompt(st, p, "attack");
  }
}
// 部品 blockTapped：疲労状態でもブロックできる（効果でつけた fx・自分の常時・「〜すべては」の常時。常時は af：アタックしている相手の条件）
function tappedBlockOk(st, q, x) {
  const b0 = st.battle, atk0 = b0 && st.players[b0.player].field.find(y => y.uid === b0.attacker);
  if (atk0 && hasState(st, b0.player, atk0, "blockTappedOnly")) return true;  // 部品 blockTappedOnly（7期 BS32-018）：疲労状態のスピリットでブロックできる（回復状態は blockers で除く）
  if (hasFx(x, "blockTapped")) return true;
  const b = st.battle, atk = b && st.players[b.player].field.find(y => y.uid === b.attacker);
  const fl = staticActive(st, q, x).filter(([s]) => s.op === "flag" && s.k === "blockTapped" && s.tgt !== "all").map(([s]) => s).concat(groupFlags(st, q, x, "blockTapped"));
  return fl.some(s => (!s.afCostLeSelf || (!!atk && (face(atk.no, atk.side).cost || 0) <= (face(x.no, x.side).cost || 0))) && (!s.af || (!!atk && cardOk(st, b.player, atk, face(atk.no, atk.side), s.af, true))));  // afCostLeSelf：アタックしているスピリットのコストがこのスピリットのコスト以下（5期 EX13-12）
}
function actBlock(st, p, a) {
  const b = st.battle, fc = fieldCard(st, p, a.card), f = face(fc.no, fc.side);
  if (fc.state !== "up" && !tappedBlockOk(st, p, fc)) err("回復状態のスピリットでブロックする [8-1-3-1]");
  { const at0 = st.players[b.player].field.find(x => x.uid === b.attacker); if (at0 && fc.state === "up" && hasState(st, b.player, at0, "blockTappedOnly")) err("相手の効果で、回復状態のスピリットではブロックできない"); }
  if (hasState(st, p, fc, "noBlock") && !hasFx(fc, "ignoreNoBlock")) err("このスピリットは効果でブロックできない");
  if (!fights(fc)) err("ブロックできるのはスピリットだけ");
  { const at = st.players[b.player].field.find(x => x.uid === b.attacker); if (at && blockBanned(st, b.player, at, p, fc)) err("アタックしているスピリットの効果で、このスピリットではブロックできない");
    { const fb = forcedBlockers(st); if (fb.length && !fb.includes(fc)) err("相手の効果で、決められた条件のスピリットでブロックしなければならない"); }
    payBlockCost(st, p, fc, a, at);
  }
  blockDo(st, p, fc, f);
}
// ブロックの追加コストを払う（actBlock と、2体目のブロッカー）
function payBlockCost(st, p, fc, a, at) {
  const b = st.battle;
    const bc = blockCost(st, b.player, at, p, fc), pl = st.players[p];
    if (bc.pay || bc.tap || bc.magic || bc.hand || bc.kill || bc.kcore || bc.fcore || bc.lifeU || bc.kfused || bc.selfCore || bc.selfVoid || bc.lifeVoid || bc.spTrash || bc.heavyW2 || bc.fvoid9) {
      if (!blockPayable(st, b.player, at, p, fc)) err(`ブロックするには${bc.pay ? bc.pay + "コスト" : ""}${bc.tap ? "ほかのスピリット" + bc.tap + "体の疲労" : ""}${bc.magic ? "手札のマジックカード1枚の破棄" : ""}${bc.hand ? "手札1枚の破棄" : ""}${bc.kill ? "ほかの自分のスピリット1体の破壊" : ""}${bc.fcore ? "フィールドのコア" + bc.fcore + "個をトラッシュへ" : ""}${bc.lifeU ? "ライフのコア" + bc.lifeU + "個をリザーブへ" : ""}${bc.kfused ? "合体しているスピリット1体の破壊" : ""}${bc.selfCore ? "このスピリットのコア" + bc.selfCore + "個をトラッシュへ" : ""}が要る（相手の効果）`);
      if (bc.fcore) { let k = bc.fcore; for (const y of pl.field.slice().sort((u, v) => (u.uid === fc.uid) - (v.uid === fc.uid) || v.cores - u.cores)) { const t = Math.min(k, y.cores || 0); y.cores -= t; k -= t; pl.cores.trash += t; if (!k) break; } log(st, p, `相手の効果で、ブロックするのにフィールドのコア${bc.fcore}個をトラッシュに置いた（推定：コアの多いスピリットから自動で）`); }  // 部品 blockFieldCore
      if (bc.lifeU) { pl.cores.life -= bc.lifeU; pl.cores.reserve += bc.lifeU; log(st, p, `相手の効果で、アルティメットでブロックするのにライフのコア${bc.lifeU}個をリザーブに置いた（バーストは発動しない）`); }  // 部品 blockLifeU
      if (bc.lifeVoid) { pl.cores.life -= bc.lifeVoid; log(st, p, `相手の効果で、ブロックするのにライフのコア${bc.lifeVoid}個をボイドに置いた`); ruleProcess(st); }  // 部品 blockLifeVoid（8期W3 BS39-X02）
      if (bc.spTrash) { const y = pl.field.filter(y => isSpK(face(y.no, y.side).kind) && y.cores >= bc.spTrash).sort((u, v) => (u.uid === fc.uid) - (v.uid === fc.uid) || v.cores - u.cores)[0]; y.cores -= bc.spTrash; pl.cores.trash += bc.spTrash; log(st, p, `相手の効果で、ブロックするのに ${cnameFc(y)} のコア${bc.spTrash}個をトラッシュに置いた（推定：コアの多いスピリットから自動で）`); ruleProcess(st); }  // 部品 blockSpCoreTrash（8期W3 SD34-010）
      if (bc.kfused) { const ks = pl.field.filter(y => (y.brv || y.brv2) && (isSpK(face(y.no, y.side).kind) || face(y.no, y.side).kind === "ultimate")).sort((u, v) => (u.uid === fc.uid) - (v.uid === fc.uid) || bp(st, p, u) - bp(st, p, v)); if (ks[0]) { log(st, p, `相手の効果で、ブロックするのに合体している ${cnameFc(ks[0])} を破壊した（推定：BPの低いものを自動で）`); destroyCard(st, p, ks[0].uid, "（効果）"); } }  // 部品 blockKillFused
      if (bc.selfCore) { fc.cores -= bc.selfCore; pl.cores.trash += bc.selfCore; log(st, p, `相手の効果で、ブロックするのに ${cnameFc(fc)} のコア${bc.selfCore}個をトラッシュに置いた`); }  // 部品 blockSelfCore
      if (bc.fvoid9) fieldVoidPay9W3(st, p, fc, at, bc.fvoid9);  // 9期 W3 blockFieldVoid9W3
      if (bc.selfVoid) { fc.cores -= bc.selfVoid; log(st, p, `相手の効果で、ブロックするのに ${cnameFc(fc)} のコア${bc.selfVoid}個をボイドに置いた`); }  // 部品 blockSelfVoid（7期 BS33-075）
      if (bc.heavyW2) for (const y of heavyCandsW2(st, p, fc).slice(0, bc.heavyW2)) { y.state = "heavy"; log(st, p, `相手の効果で、ブロックするのに ${cnameFc(y)} を重疲労させた（推定：疲労状態・BPの低いものを自動で）`); fireEvent(st, "heavied", {owner: p, card: y, by: other(p), effect: true}); }  // 部品 blockHeavyW2（9期 W2 BS42-034）
      if (bc.kill) { const ks = pl.field.filter(y => y.uid !== fc.uid && isSpK(face(y.no, y.side).kind)).sort((x, y) => bp(st, p, x) - bp(st, p, y)); if (ks[0]) { log(st, p, `相手の効果で、ブロックするのに ${cnameFc(ks[0])} を破壊した（推定：BPの低いものを自動で）`); destroyCard(st, p, ks[0].uid, "（効果）"); } }  // 部品 blockKillTax（5期 BS22-X02）
      if (bc.kcore) { const ks = pl.field.filter(y => y.uid !== fc.uid && isSpK(face(y.no, y.side).kind)).sort((x, y) => x.cores - y.cores || bp(st, p, x) - bp(st, p, y))[0]; if (ks) { log(st, p, `相手の効果で、ブロックするのに ${cnameFc(ks)} のコアすべて（${ks.cores}個）をトラッシュに置いた（推定：コアの少ないものを自動で）`); pl.cores.trash += ks.cores; ks.cores = 0; if (pl.soul === ks.uid) pl.soul = "trash"; ruleProcess(st); } }  // 部品 blockCoreTax（8期 BS37-X02）
      if (bc.hand) { const hd = pl.hand.slice().sort((x, y) => face(x.no).cost - face(y.no).cost).slice(0, bc.hand); handMove(st, p, hd.map(h => h.uid), "trash"); log(st, p, `相手の効果で、ブロックするのに手札（${hd.map(h => face(h.no).name).join("・")}）を破棄した（推定：コストの低いものを自動で）`); }  // 部品 blockHandTax（5期）
      if (bc.magic) { const mg = pl.hand.filter(h => face(h.no, h.side || "A").kind === "magic").sort((x, y) => face(x.no).cost - face(y.no).cost).slice(0, bc.magic); handMove(st, p, mg.map(h => h.uid), "trash"); log(st, p, `相手の効果で、ブロックするのに手札のマジックカード（${mg.map(h => face(h.no).name).join("・")}）を破棄した（推定：コストの低いものを自動で）`); }
      if (bc.pay) { pl.cores.reserve -= bc.pay; pl.cores.trash += bc.pay; log(st, p, `相手の効果で、ブロックするのに${bc.pay}コスト支払った`); }
      if (bc.tap) {
        const want = (a.tap || []).map(u => pl.field.find(y => y.uid === u)).filter(y => y && y.uid !== fc.uid && y.state === "up" && (!bc.pairSame || sameUnitKind(fc, y)));
        const rest = pl.field.filter(y => y.uid !== fc.uid && y.state === "up" && fights(y) && (!bc.pairSame || sameUnitKind(fc, y)) && !want.includes(y)).sort((x, y) => (bc.lvNeed ? level(st, p, y) - level(st, p, x) : 0) || bp(st, p, x) - bp(st, p, y));
        let used = want.concat(rest).slice(0, bc.tap);
        if (bc.lvNeed && level(st, p, fc) + used.reduce((t, y) => t + level(st, p, y), 0) < bc.lvNeed) used = pl.field.filter(y => y.uid !== fc.uid && y.state === "up" && fights(y)).sort((x, y) => level(st, p, y) - level(st, p, x)).slice(0, bc.tap);
        for (const y of used) { y.state = "tapped"; log(st, p, `相手の効果で、ブロックするのに ${cnameFc(y)} を疲労させた`); }
        if (bc.pair) b.pair = [fc.uid].concat(used.map(y => y.uid));  // 2体でブロック：バトルする1体はアタックした側が選ぶ（2026-12-14 ユーザー指示。同じ型の効果すべてに共通）
      }
    }
}
// ブロックする（actBlock と、効果で「そのスピリットでブロックする」4期 BS18-082）
function blockDo(st, p, fc, f) {
  const b = st.battle;
  if (!st.blk || st.blk.turn !== st.turn) st.blk = {turn: st.turn}; st.blk[p] = (st.blk[p] || 0) + 1;
  { const at = st.players[b.player].field.find(x => x.uid === b.attacker), keep = at && (staticActive(st, p, fc).some(([s]) => s.op === "flag" && s.k === "noTapBlock" && s.tgt !== "all" && cardOk(st, b.player, at, face(at.no, at.side), s.f || {}, true)) ||  // 初年度 巨神機トール
      groupFlags(st, p, fc, "noTapBlock").some(s => (!s.af || cardOk(st, b.player, at, face(at.no, at.side), s.af, true)) && (!s.sameCost || face(at.no, at.side).cost === face(fc.no, fc.side).cost)));  // 部品：「〜を持つ自分のスピリットすべては、（同じコストの／af の）相手をブロックしても疲労しない」（2期 BS07-065）
    if (keep) log(st, p, `${cnameFc(fc)} は効果でブロックしても疲労しない`); else fc.state = "tapped"; }
  b.blocker = fc.uid; (b.foes = b.foes || []).push(fc.uid);
  log(st, p, `${f.name}（BP${bp(st, p, fc)}）でブロック`);
  untapBlocker(st, p, fc);
  { const at = st.players[b.player].field.find(x => x.uid === b.attacker); if (at && hasFx(at, "rentouGoneLife")) b.goneLife = true; }
  fire(st, "block", p, fc);
  { const kws = ruleFlags(st, p, "kwOnBlock").map(s => s.v), lv = level(st, p, fc);  // 初年度「【粉砕】／【光芒】の効果は『ブロック時』にも発揮される」
    if (kws.length) for (const ab of abilitiesOf(fc, st, p)) if (ab.kind === "trigger" && ab.trig.includes("attack") && !ab.trig.includes("block") && lvOk(ab, lv) && kws.some(k => ab.line.includes("【" + k + "】"))) queueAbility(st, p, fc, ab, "ブロック時"); }
  fireEvent(st, "block_ev", {owner: p, card: fc, by: p}); fireEvent(st, "tapped", {owner: p, card: fc, by: p, effect: false});
  const atk = st.players[b.player].field.find(x => x.uid === b.attacker);
  if (atk) { fireEvent(st, "blocked", {owner: b.player, card: atk, by: p, blocker: fc}); fireDelayed(st, "blocked", atk.uid, fc); }  // delay blocked：「（このバトル中、）このスピリットがブロックされたら」（6期）
  flushPend(st);
  openWindow(st, p, `${f.name} のブロックに対する効果`, {keys: ["ブロックした"]});
  openWindow(st, b.player, "ブロックされたときの効果", {keys: ["ブロックされた"]});
  setAfter(st, {then: "battle", stage: b.pair ? "pairpick" : wantSecond(st) ? "rentou" : "flash2"});
  if (!nextWindow(st)) windowsDone(st);
}
function untapBlocker(st, p, fc) {  // 部品 blockTappedOnly：ブロックしたとき、そのスピリットを回復させる（7期 BS32-018）
  if (st.battle && fc) { const at0 = st.players[st.battle.player].field.find(x => x.uid === st.battle.attacker); if (at0 && hasFx(at0, "muteBlockerW6") && !fxOf(fc, "silence").some(x => x.w6)) { (fc.fx = fc.fx || []).push({k: "silence", dur: "battle", by: st.battle.player, w6: true}); log(st, p, `${cnameFc(fc)} の効果すべては、このバトルの間発揮されない`); } }  // 9期 W6 状態 muteBlockerW6：このスピリットをブロックしたスピリットの効果すべては発揮されない（『ブロック時』『破壊時』も。公式 Q12814。CB01-011）
  const b = st.battle, at = st.players[b.player].field.find(x => x.uid === b.attacker);
  if (at && fc.state !== "up" && hasState(st, b.player, at, "blockTappedOnly")) { fc.state = "up"; log(st, p, `${cnameFc(fc)} は回復した`); fireEvent(st, "untapped", {owner: p, card: fc, by: b.player, effect: true}); }
}
// 部品 rentou（【連刃】7期）：2体でブロックして同時にバトル。2体目が要るか
function wantSecond(st) { const b = st.battle, at = b && st.players[b.player].field.find(x => x.uid === b.attacker); return !!(at && !b.blocker2 && (b.designated2 || b.picked2 || hasFx(at, "rentou"))); }
function blockSecond(st, p, fc) {  // 2体目のブロッカー（推定：「ブロックされた時」は1体目で1回だけ起こす）
  const b = st.battle, at = st.players[b.player].field.find(x => x.uid === b.attacker);
  payBlockCost(st, p, fc, {}, at);
  delete b.pair; b.blocker2 = fc.uid; (b.foes = b.foes || []).push(fc.uid);
  log(st, p, `${cnameFc(fc)}（BP${bp(st, p, fc)}）で2体目のブロック`);
  fc.state = "tapped"; untapBlocker(st, p, fc);
  fire(st, "block", p, fc);
  fireEvent(st, "block_ev", {owner: p, card: fc, by: p}); fireEvent(st, "tapped", {owner: p, card: fc, by: p, effect: false});
  flushPend(st);
  openWindow(st, p, "2体目のブロックに対する効果", {keys: ["ブロックした"]});
  setAfter(st, {then: "battle", stage: "flash2"});
  if (!nextWindow(st)) windowsDone(st);
}
// 部品 pickBlocker（7期 BS31-004）：【真・激突】/【連刃】のとき、アタックした側がブロックするスピリット/アルティメットを指定できる（疲労状態も）
function pickBlockerCands(st) {
  const b = st.battle, p = b.player, q = other(p), at = st.players[p].field.find(x => x.uid === b.attacker);
  if (!at || b.picked != null || !ruleFlags(st, p, "pickBlocker").length) return null;
  const lv = level(st, p, at), geki = abilitiesOf(at, st, p).some(a => lvOk(a, lv) && /【真・激突】/.test(a.line || ""));
  if (!hasFx(at, "rentou") && !(geki && hasFx(at, "forceBlock"))) return null;
  const list = st.players[q].field.filter(x => fights(x) && !face(x.no, x.side).braveNoFight && !(hasState(st, q, x, "noBlock") && !hasFx(x, "ignoreNoBlock")) && !blockBanned(st, p, at, q, x) && blockPayable(st, p, at, q, x));
  return list.length ? list.map(x => x.uid) : null;
}
function actNoBlock(st, p) {  // 8-1-3-1
  if (mustBlock(st) && forcedBlockers(st).length) err("【激突】：可能ならブロックしなければならない");
  log(st, p, "ブロックしない"); unblockedGo(st);
}
// 部品 delay の ev unblocked（9期 担当 K。BS41-X06）：「（このスピリットのアタック時、）ブロックされなかった時、〜」。ブロックされずに進むときに積んでから、BP比べ（ライフ）へ
function unblockedGo(st) {
  const b = st.battle;
  if (b && (st.delayed || []).some(d => d.ev === "unblocked" && d.uid === b.attacker)) { fireDelayed(st, "unblocked", b.attacker); flushPend(st); setAfter(st, {then: "battle", stage: "resolve"}); if (!nextWindow(st)) windowsDone(st); return; }
  battleNext(st, "resolve");
}
function atkLimited(st, p, fc) {
  const lim = groupFlags(st, p, fc, "atkLimit"); if (!lim.length) return false;
  const cur = st.atkLim && st.atkLim.turn === st.turn ? st.atkLim : {};
  return lim.some(s => (s.each ? cur["u" + fc.uid] || 0 : cur[p] || 0) >= s.v);  // 部品 atkLimit each：1体ごとに数える（「〜スピリットは、ターンに1回しかアタックできない」）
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
// 8期 BS38-RV X06（flag godBrave）：コア1個以上のスピリット状態の自分の異魔神ブレイヴは、コスト10・系統「神皇」・BP20000のスピリットとして、疲労せずターンに1回アタックできる
function godBrave(st, p, fc) { if (!st || !p || !fc) return false; const f = face(fc.no, fc.side || "A"); if (!f.brave || !(f.families || []).includes("異魔神") || !st.players[p].field.includes(fc) || totalCores(st, p, fc) < 1 || godBrave.busy) return false; godBrave.busy = true; try { return ruleFlags(st, p, "godBrave").length > 0; } finally { godBrave.busy = false; } }
function reAtkNow(st, p) { return st.reAtk && st.reAtk.turn === st.turn && st.reAtk.p === p ? st.reAtk : null; }  // 9期 担当 K：「バトル終了後、続けてもう1回だけアタックできる」（BS40-RV002。公式Q&A：疲労状態でもアタックでき、ほかのアタックを挟めない）
function canAttack(st, p, fc) { const ra = reAtkNow(st, p); if (ra) return fc.uid === ra.uid && canAttack0(st, p, Object.assign({}, fc, {state: "up"})); return canAttack0(st, p, fc); }
function canAttack0(st, p, fc) { return fc.state === "up" && (!face(fc.no, fc.side).braveNoFight || (fc.godAtk !== st.turn && godBrave(st, p, fc))) && !atkLimited(st, p, fc) && fights(fc) && !noAttackNow(st, p, fc) && !(fc.manualCore === st.turn && hasState(st, p, fc, "noAtkAfterManual")) && st.players[p].cores.reserve >= stateVal(st, p, fc, "atkTax") && (fc.cores || 0) >= stateVal(st, p, fc, "atkSelfCore") + stateVal(st, p, fc, "atkSelfVoid") && st.players[p].hand.length >= stateVal(st, p, fc, "atkHandTaxW4");; }
function blockers(st) {
  const b = st.battle; if (!b) return [];
  const q = other(b.player);
  const atk = st.players[b.player].field.find(x => x.uid === b.attacker);
  const onlyT = !!atk && hasState(st, b.player, atk, "blockTappedOnly");
  const ubF = atk && hasState(st, b.player, atk, "unblockable") && !ruleFlags(st, q, "blockUnblockable").length ? ruleFlags(st, q, "blockUnblockableF") : null;  const selfUb = x => hasState(st, q, x, "blockUnblockSelfW4");  // 10期 W4 状態 blockUnblockSelfW4：「ブロックされない」相手をブロックできる（CB07-052）  // W6(8期) blockUnblockableF（BS37-062）：「ブロックされない」相手は、この条件のスピリットだけがブロックできる
  return st.players[q].field.filter(x => (!ubF || selfUb(x) || ubF.some(r => cardOk(st, q, x, face(x.no, x.side), r.f || {}, true))) && !face(x.no, x.side).braveNoFight && !(onlyT && x.state === "up") && (x.state === "up" || tappedBlockOk(st, q, x)) && !(hasState(st, q, x, "noBlock") && !hasFx(x, "ignoreNoBlock")) && fights(x) && !(atk && !selfUb(x) && blockBanned(st, b.player, atk, q, x)) && blockPayable(st, b.player, atk, q, x) && blockOnlyOk(st, q, atk, x));
}
// 部品 blockOnlyF（常時 tgt rule）：「相手は、〜のスピリットでしかブロックできない」（f：絞り。costEqAtk＝アタックしているスピリットと同じコスト）（7期）
function blockOnlyOk(st, q, atk, x) {
  for (const r of ruleFlags(st, q, "blockOnlyF")) { const f = Object.assign({}, r.f || {}); const eq = f.costEqAtk; delete f.costEqAtk; if (f.bpTop) { delete f.bpTop; const top = Math.max(...st.players[q].field.filter(y => isSpK(face(y.no, y.side).kind)).map(y => bp(st, q, y))); if (bp(st, q, x) < top) return false; } if (eq && atk && face(x.no, x.side).cost !== face(atk.no, atk.side).cost) return false; if (!cardOk(st, q, x, face(x.no, x.side), f, true)) return false; }
  return true;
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
  { const mb = blockers(st).filter(x => hasState(st, q, x, "mustBlockMe")); if (mb.length) return mb; }  // mustBlockMe：そのスピリットでブロックする
  if (!fs.length) return [];
  return blockers(st).filter(x => fs.some(g => !g || cardOk(st, q, x, face(x.no, x.side), g)));
}
function mustBlock(st) {
  const b = st.battle; if (!b) return false;
  const att = st.players[b.player].field.find(x => x.uid === b.attacker);
  if (!att) return false;
  if (hasFx(att, "forceBlock") || staticActive(st, b.player, att).some(([s]) => s.op === "flag" && s.k === "forceBlock" && s.tgt !== "all")) return true;
  if (blockers(st).some(x => hasState(st, other(b.player), x, "mustBlockMe"))) return true;  // 状態 mustBlockMe：このターン中、可能ならこのスピリットでブロックする（6期 BS24-056）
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
  return vs.some(v => v && (v.always || (v.foeCostMin != null && curCost(st, q, blk) >= v.foeCostMin) || (v.blkLvMax != null && level(st, q, blk) <= v.blkLvMax) || (v.lvGeBlocker && level(st, p, att) >= level(st, q, blk)) || (v.blkBpMax != null && bp(st, q, blk) <= v.blkBpMax) || (v.bpLtSelf && bp(st, q, blk) < bp(st, p, att))));  // bpLtSelf：このスピリットよりBPの低いスピリット（5期 SD15-004）  // 部品 passThrough blkBpMax：ブロックしたスピリットが BP N 以下（3期 天角獣バイコーン）
}
// 部品 lifeMillGuard（常時の flag。v.af＝アタックしているスピリットの条件・v.f＝破棄したカードの条件・v.kind）：相手のアタックでライフが減るとき、自分のデッキの上から1枚破棄し、合えばライフは減らない。
// 持ち主の常時 millToHand（v.kind）があれば、その種類のカードを手札に（2期 六花の司書長サーガ・天の城門）
function burstSafe(st, q) {  // 部品 setSafe（8期W3 BS39-RV006）：《封印時》セットしているこのカードは相手によって破棄されない
  const pl = st.players[q], b = pl.burst; return !!b && pl.soul === "life" && (face(b.no, b.side || "A").abilities || []).some(a => (a.steps || []).some(t => t.k === "setSafe"));
}
function evadeSel(st, p, A) {  // 部品 evadeByTap（8期W3 BS39-RV019）：相手の効果の対象になるとき、疲労させて受けない（推定：回復状態なら自動で）
  const q = other(p); if (!(A.ctx.sel || []).length) return;
  A.ctx.sel = A.ctx.sel.filter(u => { const c = st.players[q].field.find(x => x.uid === u); const et = c && staticActive(st, q, c).map(([s]) => s).find(s => s.op === "flag" && s.k === "evadeTemotoT2");  // 部品 evadeTemotoT2（10期 W2 BS47-045）：手元の f に合うカード1枚を手札に戻して受けない（推定：戻せるなら自動で）
    const h = et && st.players[q].hand.find(x => x.temoto && cardOk(st, q, null, face(x.no, x.side || "A"), Object.assign({}, et.v), true)); if (h) { delete h.temoto; st.players[q].revealed = st.players[q].revealed.filter(r => r !== h.uid); log(st, q, `${cnameFc(c)}：手元の ${face(h.no, h.side || "A").name} を手札に戻して、相手の効果を受けない`); return false; }
    if (c && hasState(st, q, c, "evadeTapOpT2")) { const t = st.players[p].field.find(x => x.state === "up" && face(x.no, x.side).name !== face(c.no, c.side).name && isSpK(face(x.no, x.side).kind)); if (t) { t.state = "tapped"; log(st, q, `${cnameFc(c)}：相手のスピリットを疲労させて、効果を受けない`); return false; } }  // 部品 evadeTapOpT2（10期 W2 BSC32-003。推定：できるなら自動で）
    if (!c || c.state !== "up" || !hasState(st, q, c, "evadeByTap")) return true; c.state = "tapped"; log(st, q, `${cnameFc(c)}：疲労して、相手の効果を受けない`); return false; });
  A.ctx.did = A.ctx.sel.length > 0;
}
function lifeMillGuard(st, q, p, att, n) {
  for (const c of st.players[q].field) for (const [s] of staticActive(st, q, c)) {
    if (s.op !== "flag" || s.k !== "lifeMillGuard" || !n) continue;
    const v = s.v || {}; if (v.af && !cardOk(st, p, att, face(att.no, att.side), v.af, true)) continue;
    const pl = st.players[q], top = pl.deck.shift(); if (!top) continue;
    pl.trash.push(top); const fa = face(top.no); log(st, q, `${cnameFc(c)}：ライフが減るとき、デッキの上から1枚を破棄：${fa.name}`); fx(st, "mill", q, [top]); millFireW1(st, q, [top], q);
    if ((!v.kind || fa.kind === v.kind) && cardOk(st, q, null, fa, v.f || {}, true)) { log(st, q, "効果で、ライフは減らない"); n = 0; }
    const th = staticActive(st, q, c).find(([x]) => x.op === "flag" && x.k === "millToHand");
    if (th && fa.kind === (th[0].v || {}).kind && cardOk(st, q, null, fa, (th[0].v || {}).f || {}, true)) { pl.trash = pl.trash.filter(x => x !== top); pl.hand.push(top); log(st, q, `${fa.name} を手札に加えた`); }
  }
  return n;
}
// BP比べで負けたカード1枚の処理（破壊、または残る・手札に戻る）。resolveBattle と resolveRentou
function bpLose(st, att, blk, ba, bb, who, fc) {
    const armorCols = (who, fc) => staticActive(st, who, fc).filter(([s]) => s.op === "flag" && s.k === "armor" && s.tgt === "self").map(([s]) => String(s.v || "")).join("");
    const selfFl = (who, fc, k) => { const foe = fc === att ? blk : att, fb = fc === att ? bb : ba; return staticActive(st, who, fc).map(([s]) => s).filter(s => s.op === "flag" && s.tgt === "self" && s.k === k && (!s.byBpMin || fb >= s.byBpMin) && (!s.blockOnly || fc === blk) && (!s.payTrash || fc.cores >= s.payTrash) && foe && (!s.byArmor || [...armorCols(who, fc)].some(c => attrOf(st, other(who), foe, face(foe.no, foe.side)).includes(c)))); };  // byArmor（tgt self）：【重装甲】の色の相手とBP比べ（4期 BS14-042）  // 部品 bpDieBack（常時 tgt self）：byBpMin 相手のBPがN以上・blockOnly ブロック中だけ・payTrash このスピリットのコアN個をトラッシュに置いて（3期 月光竜機クレセントール）
    const bpFlag = (who, fc, k) => { const foe = fc === att ? blk : att; return selfFl(who, fc, k).length > 0 || hasFx(fc, k) || groupFlags(st, who, fc, k).some(s => (!s.byLv || level(st, other(who), foe) === s.byLv) && (!s.byBpMax || (fc === att ? bb : ba) <= s.byBpMax) && (!s.byArmor || [...armorCols(who, fc)].some(c => attrOf(st, other(who), foe, face(foe.no, foe.side)).includes(c)))); };  // 1期 鏡の回廊：【装甲】の色の相手と
      if (hasState(st, who, fc, "noBpDestroy")) { log(st, who, `${cnameFc(fc)} は効果で BP比べでは破壊されない`); return; }
      if (bpFlag(who, fc, "bpDieBack")) { const sf = selfFl(who, fc, "bpDieBack"), up = sf.length ? sf.some(s => s.up) : !hasFx(fc, "bpDieBack") && groupFlags(st, who, fc, "bpDieBack").some(s => s.up);
        const pay = sf.length ? Math.max(...sf.map(s => s.payTrash || 0)) : 0; if (pay) { fc.cores -= pay; st.players[who].cores.trash += pay; log(st, who, `${cnameFc(fc)}：コア${pay}個をトラッシュに置いた`); } fc.state = up ? "up" : "tapped"; log(st, who, `${cnameFc(fc)} は BP比べで破壊されたが、効果で${up ? "回復" : "疲労"}状態でフィールドに戻った`); return; }  // 部品 up：回復状態で戻る・byBpMax：相手のBPがN以下（2期 BS08-063）
      if (bpFlag(who, fc, "bpDieToHand")) { (st.bpHandUids = st.bpHandUids || []).push(fc.uid);
        const pays = groupFlags(st, who, fc, "bpDieToHand").map(s => s.pay || 0);  // 初年度 果て無き地平線「1コスト支払う▶手札に戻る」
        if (!hasFx(fc, "bpDieToHand") && pays.length && !pays.includes(0)) (st.bpHandPay = st.bpHandPay || {})[fc.uid] = Math.min(...pays); }
      destroyCard(st, other(who), fc.uid, "BP比べで");
}
// 部品 rentou（【連刃】7期）：アタックしている側は、ブロックした相手（1〜2体）と同時にバトルする。BPは相手ごとに比べる（推定：相手のBPは合計しない）
function resolveRentou(st, att) {
  const b = st.battle, p = b.player, q = other(p);
  const blks = [b.blocker, b.blocker2].map(u => u && st.players[q].field.find(x => x.uid === u)).filter(Boolean);
  if (!blks.length) { log(st, null, "BP比べ：相手がいないので何もしない"); return battleNext(st, "end"); }
  if (b.noCompare) return battleNext(st, "end");
  st.battleCmp = true;
  const lvc = b.lvCompare || ruleFlags(st, p, "lvCompareTurn").length > 0;
  const val = (w, x) => b.costCompare ? face(x.no, x.side).cost : b.coreCompare ? totalCores(st, w, x) : lvc ? level(st, w, x) : bp(st, w, x);
  const ba = val(p, att), bbs = blks.map(x => val(q, x)); delete st.battleCmp;
  log(st, null, `BP比べ（同時）：${cnameFc(att)} ${ba} 対 ${blks.map((x, i) => `${cnameFc(x)} ${bbs[i]}`).join("・")}`);
  const dead = blks.filter((x, i) => b.highLose ? bbs[i] >= ba : bbs[i] <= ba);
  const attLoses = blks.some((x, i) => b.highLose ? ba >= bbs[i] : ba <= bbs[i]);
  const top = blks[bbs.indexOf(Math.max(...bbs))];
  const killLife = hasFx(att, "rentouKillLife") || hasState(st, p, att, "rentouKillLife"), voidCores = hasFx(att, "rentouVoid") || hasState(st, p, att, "rentouVoid");
  const snap = dead.map(x => ({x, uid: x.uid, cores: x.cores || 0, rec: {uid: x.uid, no: x.no, side: x.side, cost: face(x.no, x.side).cost, lv: level(st, q, x), bp: bp(st, q, x), cores: totalCores(st, q, x)}}));
  const attRec = {uid: att.uid, attr: attrOf(st, q, att, face(att.no, att.side))};
  st.bpSole = !attLoses && dead.length === 1;
  for (let i = 0; i < blks.length; i++) if (dead.includes(blks[i])) bpLose(st, att, blks[i], ba, bbs[i], q, blks[i]);
  if (attLoses) bpLose(st, att, top, ba, bbs[blks.indexOf(top)], p, att);
  st.bpHandUids = []; delete st.bpSole;
  const killed = snap.filter(o => !st.players[q].field.some(x => x.uid === o.uid));
  if (killed.length) st.lastBpKill = {lose: killed[killed.length - 1].rec, win: attRec, diff: 0};
  if (!attLoses) for (const o of killed) { fireEvent(st, "bp_win", {owner: p, card: att, by: p, loser: o.x}); bpWinHooks(st, p, att, o.x); }
  else if (!killed.length && st.players[q].field.includes(top)) fireEvent(st, "bp_win", {owner: q, card: top, by: q, loser: att});
  if (voidCores) for (const o of killed) { const pl = st.players[q], k = Math.min(o.cores, pl.cores.reserve); if (k) { pl.cores.reserve -= k; log(st, p, `破壊したスピリットのコア${k}個をボイドへ`); } }
  if (killLife && killed.length) lifeByEffect(st, p, killed.length, att);
  flushPend(st);
  openWindow(st, p, "BP比べで破壊したときの効果", {keys: ["破壊した", "BP比べ"]});
  setAfter(st, {then: "battle", stage: "end"});
  if (!nextWindow(st)) windowsDone(st);
}
// 相手のライフのコア n 個をリザーブに置く（効果）
function lifeByEffect(st, p, n, src) { if (!src) return; execStep(st, p, {op: "life", n, to: "reserve"}, {src: src.uid, no: src.no, side: src.side || "A", ctx: {sel: [], did: true, open: []}, inline: {steps: [], text: ""}, pc: 0}); }
function resolveBattle(st) {
  const b = st.battle, p = b.player, q = b.blkOwner ?? other(p);  // blkOwner：効果でアタックしている側のスピリットがブロックした（4期 BS18-082）
  const att = st.players[p].field.find(x => x.uid === b.attacker);
  const blk = st.players[q].field.find(x => x.uid === b.blocker);
  if (att && (b.blocker2 || (blk && hasFx(att, "rentou")))) return resolveRentou(st, att);  // 部品 rentou：2体と同時にバトル
  let pass = !!(att && blk && passThrough(st, p, att, q, blk));
  if (!pass && att && blk && totalCores(st, p, att) - 1 >= lv1Cost(att) && bp(st, p, att) <= bp(st, q, blk) && (staticActive(st, p, att).some(([s]) => s.op === "flag" && s.k === "passCoreVoid" && s.tgt === "self") || groupFlags(st, p, att, "passCoreVoid").length) && att.cores > 0) {  // 部品 passCoreVoid：BPを比べるとき、アタックしているスピリットのコア1個をボイドに置いて、BPを比べずにブロックされなかったものとして扱う（4期 BS15-045。推定：負けるか相打ちで、コアを置いても残るときだけ使う）
    att.cores--; log(st, p, `${cnameFc(att)} のコア1個をボイドに置いた`); pass = true; }
  if (!pass && att && blk && bp(st, p, att) <= bp(st, q, blk) && face(att.no, att.side || "A").kind === "ultimate" && (face(att.no, att.side || "A").abilities || []).some(a => a.burst)) {  // 部品 passByTap（6期 BS28-070）：回復状態のこのネクサスを疲労させて、BPを比べずにブロックされなかったものとして扱う（勝てないときに自動：推定）
    const nx = st.players[p].field.find(x => x.state === "up" && staticActive(st, p, x).some(([s]) => s.op === "flag" && s.k === "passByTap" && s.tgt === "self"));
    if (nx) { nx.state = "tapped"; log(st, p, `${cnameFc(nx)} を疲労させた`); pass = true; } }
  if (!pass && att && blk && !b.noCompare) for (const r of ruleFlags(st, p, "peekPass")) {  // W6(8期) peekPass（BS37-058）：BPを比べるとき相手のデッキの上1枚をオープン。スピリットカードならブロックされなかったものとして扱い、カードはデッキの下へ
    if (!cardOk(st, p, att, face(att.no, att.side || "A"), r.f || {}, true)) continue;
    const dk = st.players[q].deck; if (!dk.length) break; const top = dk.shift(); dk.push(top); fx(st, "open", q, [top]); const sp = isSpK(face(top.no).kind); log(st, q, `デッキの上から ${face(top.no).name} をオープン（デッキの下へ戻す）`); if (sp) pass = true; break; }
  if (!pass && att && blk && bp(st, p, att) <= bp(st, q, blk) && st.players[p].hand.length && ruleFlags(st, p, "passByDiscardW4").some(r => cardOk(st, p, att, face(att.no, att.side || "A"), r.f || {}, true))) {  // 部品 passByDiscardW4（9期 W4 BSC31-X06）：手札1枚を破棄して、BPを比べずにブロックされなかったものとして扱う（勝てないときに自動・コストの低いものを破棄：推定）
    const hd = st.players[p].hand.slice().sort((x, y) => face(x.no).cost - face(y.no).cost)[0]; handMove(st, p, [hd.uid], "trash"); log(st, p, `手札（${face(hd.no).name}）を破棄した`); pass = true; }
  if (pass) log(st, null, `${cnameFc(att)}：効果で、BPを比べずにブロックされなかったものとして扱う`);
  if (b.blocker && !pass && att && blk && noCmpHand9W3(st, p, q, att, blk)) return battleNext(st, "end");  // 9期 W3（BS43-XX01）
  if (b.blocker && !pass && b.noCompare) { log(st, null, "効果で、BPを比べずにバトルを終了する"); return battleNext(st, "end"); }  // 部品 battleRule noCompare（5期 BS19-111）
  if (b.blocker && !pass) {
    if (!att || !blk) { log(st, null, "BP比べ：どちらかがいないので何もしない"); return battleNext(st, "end"); }  // 8-1-5-2-1
    st.battleCmp = true;  // BP を比べている間（maxLvBpBattle 用）
    const lvc = b.lvCompare || ruleFlags(st, p, "lvCompareTurn").length > 0, cc = b.coreCompare, co = b.costCompare; let ba = co ? face(att.no, att.side).cost : cc ? totalCores(st, p, att) : lvc ? level(st, p, att) : bp(st, p, att), bb = co ? face(blk.no, blk.side).cost : cc ? totalCores(st, q, blk) : lvc ? level(st, q, blk) : bp(st, q, blk); delete st.battleCmp; if (!co && !cc && !lvc) { const sw = (w, x, v) => { for (const f of fxOf(x, "bpCmpOf")) { const h = st.players[w].field.find(y => y.uid === f.v); if (h) return bp(st, w, h); } return v; }; ba = sw(p, att, ba); bb = sw(q, blk, bb); }  // 状態 bpCmpOf（6期 BS26-081）：比べるときは指定したカードのBPを使う  // 部品 battleRule costCompare：コストを比べる（3期 ノックアウト）  // 部品 battleRule coreCompare：コアの数を比べる（2期 BS06-110）  // 1期 エンジェルボイス：Lv を比べる
    if (b.bpSwap && !co && !cc && !lvc) { [ba, bb] = [bb, ba]; log(st, null, "効果で、バトルしているスピリットの BP を入れ替える"); }  // 部品 battleRule bpSwap（4期 BS17-082）
    log(st, null, `BP比べ：${cnameFc(att)} ${ba} 対 ${cnameFc(blk)} ${bb}`);
    const losers = [];
    if (b.highLose) { if (ba >= bb) losers.push([p, att]); if (bb >= ba) losers.push([q, blk]); log(st, null, "効果で、BP の高いスピリットが破壊される"); }  // 部品 battleRule highLose（4期 P070。同じならお互い）
    else { if (ba <= bb) losers.push([p, att]);
    if (bb <= ba) losers.push([q, blk]); }
    // 初年度：「BP比べで破壊された時、疲労状態で自分のフィールドに戻る／手札に戻る」（相手の Lv の条件つきもある）
    if (losers.length === 1) { const [lw, lc] = losers[0], wc = lc === att ? blk : att;  // 初年度「BP比べで破壊した／された相手のスピリット」の Lv・BP・コア・色
      st.lastBpKill = {lose: {uid: lc.uid, no: lc.no, side: lc.side, cost: face(lc.no, lc.side).cost, lv: level(st, lw, lc), bp: bp(st, lw, lc), cores: totalCores(st, lw, lc)}, win: wc && {uid: wc.uid, attr: attrOf(st, other(lw), wc, face(wc.no, wc.side))}, diff: Math.abs(ba - bb)}; }  // diff：上まわった BP（4期 BS17-009）
    st.bpSole = losers.length === 1;  // 相手のスピリットだけを破壊（bpKillCoreTrash 用）
    for (const [who, fc] of losers) bpLose(st, att, blk, ba, bb, who, fc);
    st.bpHandUids = []; delete st.bpSole;
    if (losers.length === 1 && !hasState(st, losers[0][0], losers[0][1], "noBpDestroy")) { const [who] = losers[0], win = who === p ? blk : att; fireEvent(st, "bp_win", {owner: other(who), card: win, by: other(who), loser: losers[0][1]}); bpWinHooks(st, other(who), win, losers[0][1]); }
    if (losers.length === 1 && !hasState(st, losers[0][0], losers[0][1], "noBpDestroy")) fireDelayed(st, "bp_lose", losers[0][1].uid);  // 6期 BS29-056「BPを比べこのスピリットだけが破壊された時」
    flushPend(st);
    for (const [who] of losers) openWindow(st, other(who), "BP比べで破壊したときの効果", {keys: ["破壊した", "BP比べ"]});
  } else {
    let n = symsOf(att, st).length;
    if (b.unbSym && b.unbSym.p === p && cardOk(st, p, att, face(att.no, att.side), b.unbSym.f, true)) { n = b.unbSym.n; log(st, p, `${cnameFc(att)}：効果で、シンボルを${n}つにする`); }  // 部品 battleRule unbSym：ブロックされなかったときシンボルを置き換える（7期 BS33-080）
    if (n > 0) n += stateVal(st, p, att, "lifePlus");
    for (const g of st.lifeGuard || []) {
      if (g.p !== q || g.turn !== st.turn || (g.bn != null && g.bn !== battleNo(st))) continue;
      if (g.uids ? g.uids.includes(att.uid) : cardOk(st, p, att, face(att.no, att.side), g.f || {})) { const mx = g.max || 0; if (n > mx) log(st, q, `効果でライフは${mx ? mx + "しか" : ""}減らない`); n = Math.min(n, mx); }  // max 無し＝0（2026-12-08 ミストカーテンで NaN になりライフ0でも続いた）
    }
    for (const g of ruleFlags(st, q, "lifeGuardF")) if (n && cardOk(st, p, att, face(att.no, att.side), g.f || {})) { log(st, q, "効果で、このスピリットのアタックではライフは減らない"); n = 0; }
    if (n > 1 && ruleFlags(st, q, "lifePerAtk").some(r => !r.f || cardOk(st, p, att, face(att.no, att.side), r.f, true))) { log(st, q, "効果で、ライフはアタックごとに1までしか減らない"); n = 1; }  // f：その条件のスピリットのアタックだけ（9期 W3 BS43-060）  // 決まり lifePerAtk（6期 SD24-012）：アタックごとにスピリット1体から1までしか減らない
    if (n && ruleFlags(st, q, "lifePerSpirit").some(r => !r.f || cardOk(st, p, att, face(att.no, att.side), r.f))) { const m = st.lifePer && st.lifePer.turn === st.turn ? st.lifePer : (st.lifePer = {turn: st.turn}), k0 = m[att.uid] || 0, cap = Math.max(0, 1 - k0); if (n > cap) log(st, q, `効果で、ライフはこのスピリットからターンに1までしか減らない`); n = Math.min(n, cap); m[att.uid] = k0 + n; }  // 部品 lifePerSpirit：自分のライフは、ターンごとに相手のスピリット1体から1までしか減らない（3期 絶望壁の要塞）
    if (n && ruleFlags(st, q, "lifeCapLow").some(r => curCost(st, p, att) <= r.v)) { const m = st.lifeCapLow && st.lifeCapLow.turn === st.turn ? st.lifeCapLow : (st.lifeCapLow = {turn: st.turn}), k0 = m[q] || 0; if (n > 1 - k0) log(st, q, "効果で、このアタックではライフは合計1までしか減らされない"); n = Math.min(n, Math.max(0, 1 - k0)); m[q] = k0 + n; }  // 部品 lifeCapLow（8期W3 BS39-063。推定：「合計」はそのターンの合計）
    if (n && lifeMillPayUse(st, q, p)) n = 0;  // 部品 lifeMillPay
    if (n) n = lifeMillGuard(st, q, p, att, n);  // 部品 lifeMillGuard（2期 六花の司書長サーガ・天の城門）  // 部品 lifeGuardF：f に合うスピリットのアタックではライフが減らない（2期 カイオーなど）
    if (n) n = lifeOpenGuard9W3(st, q, n);  // 9期 W3（BS43-086）
    if (!st.battle?.blocker) for (const c of st.players[q].field) if (staticActive(st, q, c).some(([s]) => s.op === "flag" && s.k === "lifeGuardBp") && bp(st, p, att) <= bp(st, q, c)) { if (n) log(st, q, `${cnameFc(c)} の効果で、ライフは減らない`); n = 0; }  // 初年度 硝子の女神フレイア
if (n > 0) { const g = st.players[q].field.find(c => hasFx(c, "lifeGuardSelfBottom")); if (g) { log(st, q, `${cnameFc(g)} をデッキの下に戻して、ライフは減らない`); leaveField(st, q, g.uid, "deck_bottom"); n = 0; } }  // 部品 lifeGuardSelfBottom（8期 BSC28-041）
if (n > 0 && fxOf(att, "lifeOrDraw").length) { log(st, p, `${cnameFc(att)}：ブロックされなかったので、相手のライフを減らすかわりに1枚ドロー`); draw(st, p, 1); n = 0; }  // 部品 lifeOrDraw（BS29-005）：アタック時に選んでおく（推定：ブロック前に決める）
if (n > 0) { const rf = ruleFlags(st, q, "lifeReflectW2").find(r => cardOk(st, p, att, face(att.no, att.side), r.f || {}, true)); if (rf) { log(st, q, `効果で、ライフを減らすかわりに相手のライフを${n}減らす`); lifeByEffect(st, q, n, {uid: rf.src, no: rf.no, side: rf.side}); n = 0; if (st.winner) return; } }  // 部品 lifeReflectW2（turnRule・f）：f に合う相手のスピリットのアタックで自分のライフが減るとき、かわりに相手のライフを減らす（BS42-092）
{ const los = n > 0 ? fxOf(att, "lifeOrSummon")[0] : null, lf = los && (los.v || {}).f || {};  // 部品 lifeOrSummon：減らすかわりに、手札の f に合うスピリット1枚をコストを支払わずに召喚（8期 W5 BSC25-008。推定：使うかはアタック時に決め、手札に合うカードがあるときだけ置き換える）
      if (los && st.players[p].hand.some(h => face(h.no, h.side || "A").kind === "spirit" && cardOk(st, p, null, face(h.no, h.side || "A"), lf, true))) {
        log(st, p, `${cnameFc(att)}：相手のライフを減らすかわりに召喚する`); n = 0;
        (st.pend = st.pend || []).push({player: p, reason: `${face(att.no, att.side).name}：ライフを減らすかわりに召喚`, auto: {src: att.uid, no: att.no, side: att.side || "A", inline: {steps: [{op: "hsel", f: lf, type: "spirit", n: 1, upto: false}, {op: "summon", tgt: "sel", how: "召喚", free: true}], text: "ライフを減らすかわりに召喚"}, pc: 0, ctx: {sel: [], did: true, open: []}}}); } }
const pl = st.players[q], noL = hasState(st, p, att, "noLife"); let hit = noL ? 0 : Math.min(n, pl.cores.life);
    if (hit && ruleFlags(st, q, "lifeFloorT2").some(r => (curCost(st, p, att) || 0) >= (r.v || 4))) hit = Math.max(0, Math.min(hit, pl.cores.life + (pl.soul === "life" ? 1 : 0) - 1));  // lifeFloorT2：コスト v 以上のアタックでは1以下にならない（10期 W2）
    if (noL) log(st, q, "効果でライフは減らない");
    let lifeRep = false;  // 部品 lifeTo：ライフを減らすとき、そのかわりに 7個以上→4／6・5個→3／4個→2 になるようにリザーブへ（4期 豹人アリババ・シェハラザード。推定：多く減るときだけ使う）
    if (hit && (staticActive(st, p, att).some(([s]) => s.op === "flag" && s.tgt === "self" && s.k === "lifeTo") || ruleFlags(st, p, "lifeTo").some(r => cardOk(st, p, att, face(att.no, att.side), r.f || {})))) {
      const L = pl.cores.life, t = L >= 7 ? 4 : L >= 5 ? 3 : L === 4 ? 2 : null;
      if (t != null && L - t > hit) { log(st, q, `効果で、ライフのコアが${t}個になるようにリザーブに置く`); hit = L - t; lifeRep = true; }
    }
    if (hit && ruleFlags(st, q, "lifeNoZero").some(r => r.v && (r.v.all || (r.v.atkCostMin != null && (face(att.no, att.side).cost || 0) >= r.v.atkCostMin)))) { const tot = pl.cores.life + (pl.soul === "life" ? 1 : 0); if (hit >= tot) { hit = Math.max(0, tot - 1); log(st, q, "効果で、このアタックではライフは0にならない"); } }  // 部品 lifeNoZero（3期 ラストリゾート）
    if (hit) hit = lifeSaveNexus(st, q, hit);
    if (hit) hit = kouLifeSaveK(st, q, hit);  // 部品 kouLifeSave（9期 担当 K SD39-008）
    if (hit) hit = lifeSaveW1(st, q, hit, true, att.uid);  // 10期 W1
    const toTrash = !lifeRep && (groupFlags(st, p, att, "lifeToTrash").length > 0 || hasState(st, p, att, "lifeToTrash") || ruleFlags(st, q, "lifeLostToTrashW5").length > 0), toVoid = !lifeRep && (hasState(st, p, att, "lifeToVoid") || ruleFlags(st, q, "lifeLostToVoid").length > 0);  // 初年度 スライミー：ボイドへ
    pl.cores.life -= hit; if (!toVoid) pl.cores[toTrash ? "trash" : "reserve"] += hit;  // 8-1-5-1
    if (toVoid && hit) log(st, q, "減ったライフのコアは効果でボイドへ"); else if (toTrash && hit) log(st, q, "減ったライフのコアは効果でトラッシュへ");
    log(st, q, `ライフ -${hit}（残り ${pl.cores.life + (pl.soul === "life" ? 1 : 0)}）`);
    ruleProcess(st);
    if (st.winner) return;
    if (hit && st.battle && st.battle.guardKill === q && !att.brv) { destroyCard(st, q, att.uid); }  // 部品 guardKill
    if (hit) { if (st.battle) st.battle.lifeHit = att.uid; st.lastLifeHit = {uid: att.uid, turn: st.turn};  // lifeHitMe 用
      if (hit && st.retalW10 && st.retalW10.p === q && st.retalW10.uid === att.uid && st.retalW10.turn === st.turn) { delete st.retalW10; destroyCard(st, q, att.uid, "（効果）"); }  // 10期 R BS47-RV004
      fireEvent(st, "life_hit", {owner: p, card: att, by: p}); fireDelayed(st, "life_hit", att.uid); fireEvent(st, "life_lost", {owner: q, by: p, atk: true, atkCard: att, n: hit}); flushPend(st); }
    openWindow(st, q, "ライフが減ったときの効果", {keys: ["ライフが減", "ライフ減少"], burst: true});
    openWindow(st, p, "ライフを減らしたときの効果", {keys: ["ライフを減らした"]});
  }
  let next = "end";
  if (att && b.blocker && hasFx(att, "rushChain") && st.players[p].field.includes(att) && !st.players[q].field.some(x => x.uid === b.blocker)) {  // 部品 rushChain（8期W4 BS36-X06）：ブロックしたスピリットを破壊したら、次にコストの低い相手のスピリットを指定してブロックさせる
    const t = st.players[q].field.filter(x => isSpK(face(x.no, x.side).kind) && fights(x)).sort((u, v) => curCost(st, q, u) - curCost(st, q, v))[0];
    if (t) { b.rushNext = t.uid; next = "rush"; } }
  setAfter(st, {then: "battle", stage: next});
  if (!nextWindow(st)) windowsDone(st);
}

// ---------------------------------------------------------------- 効果処理の手動操作（op）
function moveCard(st, uid, zone, toPlayer = null, cores = null, soulFrom = null) {
  const [p, z, c] = cardAt(st, uid);
  if (z === "trash" && String(zone).startsWith("deck") && ruleFlags(st, p, "redCardW10").length) { log(st, p, "レッドカード：トラッシュのカードはデッキに戻せない"); return; }  // 10期 R CB07-057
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
const TRIG_JA = {summon: "召喚時", tenkai: "転醒時", place: "配置時", attack: "アタック時", block: "ブロック時", destroyed: "破壊時", destroyed_by_op: "相手による破壊時", vanished_self: "消滅時", vanished_by_op: "相手による消滅時",
  start_attack_self: "自分のアタックステップ開始時", start_attack_op: "相手のアタックステップ開始時", start_main_self: "自分のメインステップ開始時",
  end_self: "自分のエンドステップ", draw_self: "自分のドローステップ", start_self: "自分のスタートステップ", start_op: "相手のスタートステップ",
  core_self: "自分のコアステップ", draw_op: "相手のドローステップ", end_op: "相手のエンドステップ", start_main_op: "相手のメインステップ開始時", kourin: "煌臨時", kengen: "顕現時", mirage_set: "ミラージュのセット時"};
function abilityOf(no, side, id) { return face(no, side || "A").abilities.find(a => a.id === id); }
// 試験用：st.trace があれば条件の判定結果を残す（test_conds.js。2026-12-08 ユーザー指示「条件付きは満たす場合と満たさない場合で1回ずつ」）
// 破壊された記録。合体していたブレイヴの《合体時》効果（srcUid がブレイヴ）は、合体先の記録（brv）を見る（5期 BS22-063）
function ldOf(st, u) { const m = st.lastDestroy || {}; if (m[u]) return m[u]; for (const k in m) if (m[k].brv === u) return m[k]; return undefined; }
let symcDepth = 0;
function condOk(st, p, c, srcUid, A = null) { if (!staticMemo) return memoRoot(() => condOk(st, p, c, srcUid, A)); const r = condOk0(st, p, c, srcUid, A); if (st && st.trace) st.trace.push({c, r, p, src: srcUid}); return r; }
function condOk0(st, p, c, srcUid, A = null) {
  const pl = st.players[p];
  if (W9W3COND[c.t]) return W9W3COND[c.t](st, p, c, srcUid, A);  // 9期 W3 の条件
  if (c.t === "not") return !condOk0(st, p, c.c, srcUid, A);
  if (c.t === "season") return c.from <= c.to ? st.md >= c.from && st.md <= c.to : st.md >= c.from || st.md <= c.to;  // 部品 season：月日（MMDD）が from〜to（年またぎ可）。対戦を始めた日で判定（8期 P16）
  if (c.t === "from_temoto") return st.players[p].field.some(x => x.uid === srcUid && x.fromTemoto === st.turn);  // 部品 from_temoto：このターンに手元から召喚した（8期 BSC29-001）
  if (c.t === "onlyColorW2") return onlyColorW2(st, p, c);
  if (c.t === "ctxW2") return !!(A && A.ctx && A.ctx[c.k]);  // 部品 ctxW2（9期 W2）：この効果の途中の印（ctx[k]）が立っている（selEvBraveW2 の fusedW2）
  if (c.t === "exDriveOkW2") return !((st.exDriveW2 || {})[p]) && pl.deck.length >= c.n;  // 部品 exDriveOkW2（9期 W2）：【EXドライブ】を使える（ゲーム中まだ使っていない・デッキが n 枚以上。Q&A）  // 部品 onlyColorW2（9期 W2）
  if (c.t === "onlySymW2") return onlySymW2(st, p, c);  // 部品 onlySymW2（9期 W2）
  if (c.t === "temotoSameCostW2") { const cnt = {}; for (const h of pl.hand) if (h.temoto) { const k = face(h.no, h.side || "A").cost || 0; cnt[k] = (cnt[k] || 0) + 1; } return Object.values(cnt).some(v => v >= (c.n || 2)); }  // 部品 temotoSameCostW2：自分の手元にコストが同じカードが n 枚以上（BS42-054）
  if (c.t === "batchFreeW6") return !!A && (st.batchUsedW6 || {})[`${p}:${A.src}`] !== `${st.turn}:${A.ctx.batchW6}`;  // 9期 W6 条件 batchFreeW6：同時に起きた出来事について、このカードのこの効果をまだ使っていない（公式 Q12821。batchUseW6 で使った印）
  if (c.t === "opSoulOnW6") { const s0 = st.players[other(p)].soul; return !!s0 && !["trash", "removed", "void"].includes(s0); }  // 9期 W6 条件 opSoulOnW6：相手のソウルコアがトラッシュ以外にある（除外・ボイドは除く。公式 Q12863。CB01-046）
  if (c.t === "vanLvW6") { const d = A && (st.lastVanishW6 || {})[A.src]; return !!d && d.lv >= (c.min || 1); }  // 9期 W6 条件 vanLvW6：このカードが消滅する直前の Lv が min 以上（preLvW6。控えが無ければ Lv1 とする・推定）
  if (c.t === "sideZeroW6") return !!(A && A.ctx && A.ctx.sideZeroW6);  // 9期 W6 条件 sideZeroW6：直前の sideCoreW6 でデッキの横のコアが0個になった（CB01-X04）
  if (c.t === "handBurst") return !!(A && A.ctx && A.ctx.handBurst);  // 部品 handBurst（7期 BS38-RV021「手札からこのバーストが発動していたなら」）
  if (c.t === "soul_removed") return pl.soul == null;  // 部品 soul_removed（7期 BS38-071「自分のソウルコアが除外されているなら」）  // 部品 not：中の条件が偽（7期 BS38-007「破壊できなかった時」）
  if (c.t === "nx_colors") { const cols = new Set(); for (const q of c.who === "both" ? [p, other(p)] : [c.who === "op" ? other(p) : p]) for (const fc of st.players[q].field) { const fa = face(fc.no, fc.side); if (fa.kind === "nexus") for (const ch of attrOf(st, q, fc, fa)) if (COLORS.includes(ch)) cols.add(ch); } return cols.size >= c.min; }  // 1期 プレシオス
  if (c.t === "numW1") return (A && A.ctx && A.ctx.num || 0) >= c.min;  // 10期 W1 条件 numW1：直前の num で選んだ数が min 以上（BS44-010）
  if (c.t === "mult") { const k = (A && A.ctx && A.ctx.mult) || 0; return (c.min == null || k >= c.min) && (c.max == null || k <= c.max); }  // 部品：直前の count・coreTake の数
  if (c.t === "prev_atk_fused") return !!(st.atk && st.atk.turn === st.turn && st.atk["prev_" + p]);  // 部品：自分の合体しているスピリットの次にアタックした（3期）
  if (c.t === "died_opfx") { const d = ldOf(st, srcUid); return !!d && (c.anyBy || d.by !== p) && d.how === "effect" && (!c.srcKind || (!!d.src && d.src.kind === c.srcKind)) && (!c.srcKinds || (!!d.src && c.srcKinds.includes(d.src.kind))); }  // anyBy・srcKinds：どちらの効果でも・その種類のカードの効果で（6期 BS25-002）  // srcKind：その種類の効果で（3期「相手のスピリットの効果で破壊された時」）  // 1期 チャガマル「相手の効果で破壊された」
  if (c.t === "step_not_main") return st.step !== "main";
  if (c.t === "distinct_ge") return new Set(st.players[p].field.filter(x => x.under !== true && isSpK(face(x.no, x.side).kind) && cardOk(st, p, x, face(x.no, x.side), c.f || {}, true)).map(x => face(x.no, x.side).name)).size >= c.n;  // 部品 distinct_ge：カード名の異なる（f の）自分のスピリットが n 体以上（6期 BSC16）
  if (c.t === "self_gained") { const me = st.players[p].field.find(x => x.uid === srcUid); return !!me && !!A && totalCores(st, p, me) > (A.ctx.self0 || 0); }  // 部品 self_gained：markSelf のあとで、このスピリットのコアが増えた
  if (c.t === "symcolors_ge") { if (symcDepth) return false; symcDepth++; try { return symColors(st, p).size >= c.n; } finally { symcDepth--; } }
  if (c.t === "trash_cores") return st.players[p].cores.trash > 0 || st.players[p].soul === "trash";  // 部品 trash_cores：自分のトラッシュにコアがある  // 部品 symcolors_ge：自分のシンボルの色が n 色以上
  if (c.t === "twin_both") { const m = {}; for (const h of st.players[p].field) for (const b of bravesOf(h)) (m[b.uid] = m[b.uid] || []).push(h); return Object.entries(m).some(([u, hs]) => hs.length === 2 && (!c.self || u === srcUid || hs.some(h => h.uid === srcUid)) && hs.every(h => !c.f || cardOk(st, p, h, face(h.no, h.side || "A"), c.f))); }  // 部品 twin_both（8期 W4）：左右合体ブレイヴ1つに自分のスピリット2体が合体している（self：効果を使うカードに関わるブレイヴ。f：2体ともに合う）
  if (c.t === "brave_field") return (c.who === "any" ? [p, other(p)] : [p]).some(pq => st.players[pq].field.some(x => { if (x.under === true) return false; const fa = face(x.no, x.side || "A"); if (fa.brave && cardOk(st, p, x, fa, Object.assign({brave: true}, c.f || {}))) return true; return bravesOf(x).some(b => { const bf = braveFace(b); return !(c.f || {}).fam || (bf.families || []).some(y => c.f.fam.includes(y)); }); }));  // 部品 brave_field：フィールドに（その系統の）自分のブレイヴがある。合体中も数える（6期 BS29-012）  // who any：お互いのフィールド（9期 W5 SD41-RV X01）
  if (c.t === "first_battle") return !!(st.battle && !st.battle.ended && st.atk && st.atk.turn === st.turn && st.atk[st.battle.player] === 1);  // 部品 first_battle：ターンで最初のバトルの間（6期 BS24-007）
  if (c.t === "first_atk") return !!(st.atk && st.atk.turn === st.turn && st.atk[p] === 1);  // 部品 first_atk：ターンの最初のアタック中（4期 神焔の高天ヶ原）
  if (c.t === "op_no_attack") return !(st.atk && st.atk.turn === st.turn && st.atk[other(p)] > 0);  // ハートレス・ティン
  if (c.t === "funsai_has") { const L = st.funsaiLast; return !!L && L.turn === st.turn && L.src === srcUid && L.nos.some(no => c.burst ? (face(no).abilities || []).some(ab => ab.burst) : face(no).kind === c.kind); }  // c.burst：バースト効果を持つカード（5期 EX13-09）  // ジュード
  if (c.t === "names_all") return c.names.every(nm => pl.field.some(fc => face(fc.no, fc.side).name === nm));  // ベル・ダンディア
  if (c.t === "uses_lt") { const r = ((st.usesT || {})[`${srcUid}#${c.key}`]) || {}; return r.turn !== st.turn || (r.n || 0) < c.n; }  // 部品：このカードの〜を、このターンに n 回より少なく使った（【強襲：N】。数えるのは useMark）
  if (c.t === "once_turn") { const u = st.used = st.used || {}, k = `${p}:${c.key}#once`; if (u[k] === st.turn) return false; u[k] = st.turn; return true; }  // 「この効果はターンに1回しか使えない」
  if (c.t === "sel_top_bp") { const u = (A && A.ctx && A.ctx.sel || [])[0]; let at = null; try { at = u && cardAt(st, u); } catch (e) {} if (!at || at[1] !== "field" || at[0] === p) return false; return bp(st, at[0], at[2]) >= Math.max(...st.players[at[0]].field.filter(x => isSpK(face(x.no, x.side).kind)).map(x => bp(st, at[0], x))); }  // 部品 sel_top_bp：選んだ相手のスピリットのBPが最も高い（8期 W5 BSC26-015）
  if (c.t === "sel_same_brave") { const ns = (A && A.ctx && A.ctx.sel || []).map(u => { try { const x = cardAt(st, u)[2]; return x.brv ? braveFace(x.brv).name : null; } catch (e) { return null; } }); return ns.length >= 2 && ns[0] != null && ns.every(n => n === ns[0]); }  // 部品 sel_same_brave：選んだスピリットが同じ名前のブレイヴと合体している（8期 W5 BSC25-022）
  if (c.t === "sel_op") return !!A && (A.ctx.sel || []).some(u => { try { return cardAt(st, u)[0] !== p; } catch (e) { return false; } });  // 「相手の〜を破壊した場合」
  if (c.t === "period") { const src = pl.field.find(x => x.uid === srcUid); return !!src && periodOk(st, p, src, c.period); }
  if (c.t === "op_killed_turn") return !!((st.vanishT && st.vanishT[p] === st.turn) || (st.opKillT && st.opKillT[p] === st.turn));
  if (c.t === "self_destroyed_turn" && c.f) { const r = st.selfDestroyNos && st.selfDestroyNos[p]; return !!r && r.turn === st.turn && r.nos.some(no => cardOk(st, p, null, face(no), c.f)); }
  if (c.t === "op_life_not_lost") return !(st.lifeLost && st.lifeLost[other(p)] === st.turn);
  if (c.t === "soul_paid") return !!(st.soulPaid && st.soulPaid[srcUid]);
  if (c.t === "inBattleX") return !!st.battle && !st.battle.ended;  // 9期 X 条件 inBattleX：バトル中（BSC22-096「このバトルが終了したら」：バトル中以外では発揮しない。公式 Q11767）
  if (c.t === "turn_of") return c.who === "me" ? st.active === p : st.active !== p;
  if (c.t === "battling_f") { const b = st.battle; if (!b || b.ended) return false; return (c.atk ? [b.attacker] : [b.attacker, b.blocker]).some(u => { if (!u) return false; let r; try { r = cardAt(st, u); } catch (e) { return false; } return !!r && r[0] === (c.who === "op" ? other(p) : p) && r[1] === "field" && cardOk(st, r[0], r[2], face(r[2].no, r[2].side || "A"), c.f || {}); }); }  // who op：相手のカードが（6期 BS26-058）  // 部品 cond battling_f：自分の（f に合う）カードがバトル／アタックしている（6期）
  if (c.t === "battling") { const b = st.battle; if (!b) return false; return [b.attacker, b.blocker].some(u => { if (!u) return false; try { const r = cardAt(st, u); return r[1] === "field" && r[0] === p && cardOk(st, p, r[2], face(r[2].no, r[2].side || "A"), c.f || {}); } catch (e) { return false; } }); }  // 部品 battling：自分の（f に合う）カードがバトルしている間（BS28-050）
  if (c.t === "drawCard") { const d = st.drawStepCard, pl = st.players[p], dc = d && d.p === p && d.turn === st.turn && pl.hand.find(x => x.uid === d.uid); return !!dc && cardOk(st, p, null, face(dc.no, dc.side || "A"), c.f || {}, true); }  // 部品 drawCard：このターンのドローステップで引いたカードが f に合う（BS28-069）
  if (c.t === "selFoe") { const b = st.battle, u = A && (A.ctx.sel || [])[0]; if (!b || !u) return false; const fu = b.attacker === u ? b.blocker : b.blocker === u ? b.attacker : null; try { const at = fu && cardAt(st, fu); return !!at && at[1] === "field" && cardOk(st, at[0], at[2], face(at[2].no, at[2].side || "A"), c.f || {}, true); } catch (e) { return false; } }  // 部品 selFoe：選んだカードのバトル相手が f に合う（BS30-076）
  if (c.t === "evByUlt") return !!(A && A.ctx && A.ctx.evByUlt);  // 部品 evByUlt：破壊したのが相手のアルティメット（効果の持ち主か、BP比べで破壊した相手。BS26-012）
  if (c.t === "burstEvF") { const be = st.burstEv && st.burstEv[p], bc = be && be.card; return !!bc && cardOk(st, p, null, face(bc.no, bc.side || "A"), c.f || {}, true); }  // 部品 burstEvF（W6 BSC24-050）：このバースト発動の出来事のカードが f に合う
  if (c.t === "viaBurstW5") return !!(A && A.ctx && A.ctx.viaBurstW5);  // 条件 viaBurstW5（9期 W5 SD44-009）：バースト効果で発揮させた（burstFlash の印）
  if (c.t === "burstEvBrave") { const be = st.burstEv && st.burstEv[p], bc = be && be.card; return !!bc && !!face(bc.no, bc.side || "A").brave; }  // 部品 burstEvBrave：このバースト発動の出来事が、ブレイヴの『召喚時』発揮後だった（BSC17-006）
  if (c.t === "attacker_f") { const b = st.battle, r = b && cardAt(st, b.attacker); return !!(r && r[2] && cardOk(st, r[0], r[1] === "field" ? r[2] : null, face(r[2].no, r[2].side || "A"), c.f)); }
  if (c.t === "sel_gone") return ((A && A.ctx && A.ctx.sel) || []).some(u => { let r; try { r = cardAt(st, u); } catch (e) { return false; } return !!r && r[1] !== "field" && cardOk(st, r[0], null, face(r[2].no, r[2].side || "A"), c.f || {}, true); });  // 部品 sel_gone（6期 BS26-074）：この効果で選んだものが場を離れ、f に合う
  if (c.t === "guarded") return !!(A && A.ctx && A.ctx.guarded);  // 部品 guarded：この効果で相手の Uトリガーをガードとした（7期 BS39-RV017）
  if (c.t === "evBraveK2") { const ev = A && A.ctx && A.ctx.ev; const fc = ev && st.players[p].field.find(x => x.uid === ev || (x.brv && x.brv.uid === ev) || (x.brv2 && x.brv2.uid === ev)); if (!fc) return false; const bs = face(fc.no, fc.side || "A").brave && fc.uid === ev ? [face(fc.no, fc.side || "A")] : [fc.brv, fc.brv2].filter(b => b && (b.uid === ev || fc.uid === ev)).map(b => braveFace(b)); return bs.some(bf => cardOk(st, p, null, bf, c.f || {}, true)); }  // 9期 K2 条件 evBraveK2：出来事 brave_summoned の召喚されたブレイヴ（直接合体なら合体したブレイヴ）が f に合う（BS42-X03）
  if (c.t === "stepK2") return st.step === c.v && (c.who == null || (c.who === "me" ? st.active === p : st.active !== p));  // 9期 K2 条件 stepK2：いまのステップが v（who：me／op のステップ。BSC30-X03『相手のエンドステップ』）
  if (c.t === "selfSymW10") { const me = st.players[p].field.find(x => x.uid === srcUid); return !!me && symsOf(me, st).length >= c.n; }  // 10期 W3：このスピリットのシンボルが n 個以上（CB06-063）
  if (c.t === "bravesW10") { const me = st.players[p].field.find(x => x.uid === srcUid); return !!me && bravesOf(me).length >= c.n; }  // 10期 W3：このスピリットのブレイヴが n つ以上
  if (c.t === "swapW10") { const o = A && A.ctx && A.ctx.swapW10; if (!o) return false; const f = c.f || {}; return !(f.costMax != null && o.cost > f.costMax) && !(f.nameHas && !o.name.includes(f.nameHas)); }  // 10期 W3 条件 swapW10：【チェンジ】で入れ替わっていたスピリット（コスト・名前）
  if (c.t === "kouOnto") { const me = st.players[p].field.find(x => x.uid === srcUid), o = me && me.kouOn; if (!o) return false; if (c.kou && !o.kou) return false; return !c.f || cardOk(st, p, null, face(o.no, o.side || "A"), c.f, true); }  // 部品 kouOnto（9期 担当 K）：このスピリットが（f の）スピリットに《煌臨》していた（重ねた先のカード。kou：【煌臨中】のスピリットに。公式Q&A BS43-073・BS45-014）
  if (c.t === "kouHere") { const n = st.players[p].field.filter(x => (x.kou || []).length && (!c.notSelf || x.uid !== srcUid)).length; return n >= (c.min || 1); }  // 部品 kouHere（9期 担当 K）：【煌臨中】の自分のスピリットがいる
  if (c.t === "kourin_turn") return !!st.kourinTurn && st.kourinTurn[p] === st.turn;  // 部品 kourin_turn：このターン、自分が《煌臨》していた（7期 BS40-067）
  if (c.t === "self_kou") { const me = st.players[p].field.find(x => x.uid === srcUid); return !!(me && (me.kou || []).length); }  // 部品 self_kou：このスピリットが《煌臨》していた（煌臨元カードがある。7期 BS43-006）
  if (c.t === "friend_opt") return !!(A && A.ctx.friendOpt && (A.ctx.open || []).includes(A.ctx.friendOpt.uid));  // 8期【フレンド】：オープンしたカードに「手札に加える／召喚できる」がある
  if (c.t === "friend_pm") return !!(A && A.ctx.friendPm && (A.ctx.open || []).includes(A.ctx.friendPm.uid));  // ±1すれば召喚できる
  if (c.t === "friend_top") return !!(A && (A.ctx.open || []).length && friendFlags(st, p, "friendTop", A.src).length);
  if (c.t === "teamKinds_ge") return new Set(pl.field.filter(x => isSpK(face(x.no, x.side).kind)).flatMap(x => teamsOf(face(x.no, x.side || "A")))).size >= c.n;  // 条件 teamKinds_ge：チーム名の異なる自分のスピリットが n 体以上（推定：チームの種類の数で見る。8期 BSC28-X03）
  if (c.t === "self_byfx") { const me = st.players[p].field.find(x => x.uid === srcUid); return !!(me && me.byFx); }  // 部品 self_byfx：このスピリットが効果で召喚されていた（7期 BS41-017）
  if (c.t === "picked_kind") return ((A && A.ctx && A.ctx.lastPicked) || []).some(u => { try { return c.kind == null || face(cardAt(st, u)[2].no).kind === c.kind; } catch (e) { return false; } });  // 部品 picked_kind：この効果でその種類のカードを手札に加えた（7期 BS41-082）
  if (c.t === "picked_f") return ((A && A.ctx && A.ctx.lastPicked) || []).some(u => { try { const at = cardAt(st, u); return cardOk(st, p, null, face(at[2].no, at[2].side || "A"), c.f, true); } catch (e) { return false; } });  // 部品 picked_f：この効果で f に合うカードを手札に加えた（7期 BS42-050）
  if (c.t === "temoto_ge") return st.players[p].hand.filter(x => x.temoto && cardOk(st, p, null, face(x.no, x.side || "A"), c.f || {}, true)).length >= c.n;  // 部品 temoto_ge：自分の手元に f に合うカードが n 枚以上（7期 BS42-056）
  if (c.t === "act_chg") return ((A && A.ctx && A.ctx.actChg) || 0) >= (c.min || 1);  // 部品 act_chg：直前の act で実際に状態が変わった数が min 以上（7期 BS39-075）
  if (c.t === "sel_fc") return ((A && A.ctx && A.ctx.sel) || []).some(u => { try { const r = cardAt(st, u); return (r[1] === "field" || (r[1] === "brave" && c.f && c.f.brave)) && cardOk(st, r[0], r[2], face(r[2].no, r[2].side || "A"), c.f, true); } catch (e) { return false; } });  // 条件 sel_fc（6期）：選んだ場のカードに f に合うものがある（合体しているか、など場の状態も見る）
  if (c.t === "sel0_f") { const u = (A && A.ctx && A.ctx.sel0 || [])[0]; try { const at = cardAt(st, u); return cardOk(st, at[0], at[1] === "field" ? at[2] : null, face(at[2].no, at[2].side || "A"), c.f, true); } catch (e) { return false; } }  // 部品 sel0_f：控えたカードが条件に合う（7期 BSC24-X01）
  if (c.t === "ctxW8") return !!(A && A.ctx && A.ctx[c.k]);  // 条件 ctxW8：この効果の中で印 k が付いた（9期 W8 CB04-051）
  if (c.t === "sel_f" || c.t === "sel_kind" || c.t === "sel_ge") {
    const sel = (A && A.ctx && A.ctx.open && A.ctx.open.length && (c.t === "sel_f" || (c.t === "sel_kind" && !(A.ctx.sel || []).length)) ? A.ctx.open : (A && A.ctx && A.ctx.sel)) || [];  // オープンしたカードがあれば「それ」はそのカード
    if (c.t === "sel_ge") return sel.length >= c.n;
    return sel.length > 0 && sel.every(u => { let r; try { r = cardAt(st, u); } catch (e) { return false; } const fa = face(r[2].no, r[2].side || "A");
      return c.t === "sel_kind" ? fa.kind === c.kind : cardOk(st, r[0], c.fc && r[1] === "field" ? r[2] : null, fa, c.f, true); });  // fc：フィールドのカードそのもので見る（【煌臨中】など。9期 担当 K BS41-090）
  }
  if (c.t === "sel_cores_ge") { try { const at = cardAt(st, (A.ctx.sel || [])[0]); return at[1] === "field" && totalCores(st, at[0], at[2]) >= c.n; } catch (e) { return false; } }  // 条件 sel_cores_ge：選んだフィールドのカードのコアが n 個以上
  if (c.t === "orig_paid") { const me = srcUid != null ? st.players[p].field.find(x => x.uid === srcUid) : null; return !!(me && me.origPaid); }  // 部品 orig_paid：本来のコストを支払って召喚した（7期 BS36）
  if (c.t === "brave_is") { const me = srcUid != null ? st.players[p].field.find(x => x.uid === srcUid) : null; return !!me && bravesOf(me).some(b => c.noSym ? !(braveFace(b).symbols || []).length : (braveFace(b).families || []).some(x => (c.fam || []).includes(x))); }  // 部品 brave_is：このスピリットが（シンボルを持たない／系統の）ブレイヴと合体している（7期 BS36）
  if (c.t === "sealed") return pl.soul === "life";  // 部品 sealed（《封印中》）
  if (c.t === "soul_in_reserve") return pl.soul === "reserve";  // 8期 BS38-051
  if (c.t === "life_le") return (A && A.ctx && A.ctx.lifeAs != null ? A.ctx.lifeAs : pl.cores.life + (pl.soul === "life" ? 1 : 0)) <= c.n;
  if (c.t === "hand_le") return pl.hand.length <= c.n;
  if (c.t === "soul_reserve") return pl.soul === "reserve";
  if (c.t === "burst_set") { const b = st.players[c.who === "op" ? other(p) : p].burst; return !!(b && !b.open) !== !!c.none; }  // 部品 burst_set：バーストをセットしている（none：していない。4期）
  if (c.t === "reserve_ge") return st.players[c.who === "op" ? other(p) : p].cores.reserve >= c.n;
  if (c.t === "op_life_le") { const o = st.players[other(p)]; return o.cores.life + (o.soul === "life" ? 1 : 0) <= c.n; }
  if (c.t === "soul_trash") return pl.soul === "trash" || (!!A && soulFreeFor(st, p, A));
  if (c.t === "soul_have") return !!pl.soul && pl.soul !== "void";  // 部品 soul_have：自分のソウルコアがある（ゲームから除外・ボイドに置かれていない。7期）
  if (c.t === "magic_used") return !!(st.magicUsed && st.magicUsed.turn === st.turn) && (st.magicUsed[p] || []).some(no => cardOk(st, p, null, face(no), c.f));
  if (c.t === "trash_count") return st.players[c.who === "op" ? other(p) : p].trash.filter(x => { const fa = face(x.no); return (!c.type || fa.kind === c.type) && cardOk(st, p, null, fa, c.f); }).length >= c.min;
  if (c.t === "self_bp") { const fc = pl.field.find(x => x.uid === srcUid); return !!fc && (c.ge ? bp(st, p, fc) >= c.n : bp(st, p, fc) <= c.n); }
  if (c.t === "destroyed_turn") return c.bp ? !!(st.bpDestroyedT && st.bpDestroyedT[p] === st.turn) : !!(st.destroyedT && st.destroyedT[p] === st.turn);  // bp：BPを比べ破壊されていた（3期 超龍皇アルティメットドラゴン）
  if (c.t === "battle_same_lv") { const b = st.battle; if (!b || !b.blocker) return false; const q2 = other(b.player), a = st.players[b.player].field.find(x => x.uid === b.attacker), k = st.players[q2].field.find(x => x.uid === b.blocker);
    return !!a && !!k && level(st, b.player, a) === level(st, q2, k); }
  if (c.t === "first_ab") { const b = st.battle; if (!b) return false;
    if (b.attacker === srcUid) return !!(st.atk && st.atk.turn === st.turn && st.atk[p] === 1);
    if (b.blocker === srcUid) return !!(st.blk && st.blk.turn === st.turn && st.blk[p] === 1); return false; }
  if (c.t === "sym_colors") { const k = new Set(fieldSymbols(st, c.who === "op" ? other(p) : p).flatMap(x => [...x[0]].filter(ch => COLORS.includes(ch)))).size; return (c.n == null || k >= c.n) && (c.max == null || k <= c.max); }  // 部品：（who の）フィールドのシンボルが N 色以上・max 色以下  // 部品：自分のフィールドのシンボルが N 色以上
  if (c.t === "battle_foe_f") { const b = st.battle; if (!b || b.ended) return false; const fu = b.attacker === srcUid ? b.blocker : b.blocker === srcUid ? b.attacker : null; let at = null; try { at = fu && cardAt(st, fu); } catch (e) {} return !!at && at[1] === "field" && cardOk(st, at[0], at[2], face(at[2].no, at[2].side), c.f || {}, true); }  // 部品：このスピリットとバトルしている相手が f に合う（3期）
  if (c.t === "self_cores_ge") { const fc = pl.field.find(x => x.uid === srcUid); return !!fc && Math.max(totalCores(st, p, fc), ...groupFlags(st, p, fc, "coresAtLeast").map(x => x.v || 0)) >= c.n; }  // coresAtLeast：コアが v 個置かれているものとして扱う（5期 BS23-053）  // 部品：このカードのコアが N 個以上（3期「このネクサス上のコア3個を置くことで」）
  if (c.t === "burst_card") { const be = st.burstEv && st.burstEv[p], bc = be && be.card; if (!bc || !cardOk(st, p, null, face(bc.no, bc.side || "A"), c.f || {}, true)) return false; if (c.bpMin != null) { let b = bc.bp; if (b == null) { try { const r = cardAt(st, bc.uid); b = bp(st, r[0], r[2]); } catch (e) { b = 0; } } return b >= c.bpMin; } return true; }  // bpMin：そのカードの BP（破壊されたときの BP／アタックしたスピリットの今の BP）が N 以上（4期 BS15-034・X01）  // 部品：このバースト発動時に破壊された（バーストの出来事のカードが f に合う）。4期 BS14-061
  if (c.t === "cores_total_ge") return pl.cores.reserve + pl.cores.trash + pl.field.reduce((t, x) => t + totalCores(st, p, x), 0) >= c.n;  // 部品：自分のフィールド/リザーブ/トラッシュのコアが合計 n 個以上（4期 BS14-X03）
  if (c.t === "names_each") return c.names.every(n => st.players[p].field.some(x => face(x.no, x.side).name.includes(n)));  // 6期 BS24-043：自分の[A]/[B]/…が1体ずついる
  if (c.t === "picked_name") return ((A && A.ctx && A.ctx.lastPicked) || []).some(u => { try { return face(cardAt(st, u)[2].no).name.includes(c.name); } catch (e) { return false; } });  // 6期 BS24-098：手札に加えたカードが「X」
  if (c.t === "song_on") return !!songCard(st, c.who === "op" ? other(p) : p, !!c.trash);  // c.trash：トラッシュの【歌】も（7期 BSC23-048）  // 6期【歌】を持つマジックカードがフィールドにある
  if (c.t === "songs_ge") return (pl.stay || []).filter(isSongFc).length >= c.n;  // 部品 songs_ge：自分のフィールドの【歌】が n 枚以上（7期 BSC23-025）
  if (c.t === "myunit_lined") { const m = st.myunit; return !!m && m.turn === st.turn && m.p === p && !!st.battle && m.atk === st.battle.attacker && (m.lined.includes(srcUid) || m.src === srcUid); }  // 部品 myunit_lined：このスピリットを【マイユニット】で並べている（このアタックの間。7期 BSC23-030・032）
  if (c.t === "colors_ge") { const q = c.who === "op" ? other(p) : p, set = new Set(); for (const x of st.players[q].field) { if (x.under === true) continue; const k = face(x.no, x.side || "A").kind; if (k === "spirit" || k === "token" || (c.nexus && k === "nexus")) for (const ch of (face(x.no, x.side || "A").attributes || "")) if ("赤紫緑白黄青".includes(ch)) set.add(ch); } return set.size >= c.n; }  // 部品：相手（who op）のフィールドのスピリット（nexus:true ならネクサスも）の色が n 色以上（4期 BS15-041・082）
  if (c.t === "tapped_ge") return Object.values(st.players).reduce((t, pl2) => t + pl2.field.filter(x => x.under !== true && x.state === "tapped" && ["spirit", "token"].includes(face(x.no, x.side || "A").kind)).length, 0) >= c.n;  // 部品：お互いのフィールドの疲労状態のスピリットが合計 n 体以上（4期 BS15-026）
  if (c.t === "step_main_op") return st.step === "main" && st.active !== p;  // 部品：相手のメインステップ中（4期 BS17-032）
  if (c.t === "sel_bp_ge") { const u = ((A && A.ctx && A.ctx.sel) || [])[0]; if (!u) return false; try { const r = cardAt(st, u); return bp(st, r[0], r[2]) >= c.n; } catch (e) { return false; } }  // 部品：選んだスピリットの BP が n 以上（4期 BS16-077）
  if (c.t === "spirits_ge_op") return pl.field.filter(x => x.under !== true && ["spirit", "token"].includes(face(x.no, x.side || "A").kind)).length >= st.players[other(p)].field.filter(x => x.under !== true && ["spirit", "token"].includes(face(x.no, x.side || "A").kind)).length;  // 部品：自分のスピリットの体数が相手以上（4期 BS17-077）
  if (c.t === "cores_diff_ge") { const tot = q => { const x = st.players[q]; return x.cores.life + x.cores.reserve + x.cores.trash + x.field.reduce((t, y) => t + totalCores(st, q, y), 0); }; return tot(other(p)) - tot(p) >= c.n; }  // 部品：相手のライフ/フィールド/リザーブ/トラッシュのコアの合計が自分より n 個以上多い（4期 BS17-075）
  if (c.t === "self_lv") { const fc = pl.field.find(x => x.uid === srcUid); return !!fc && level(st, p, fc) >= c.min && (c.max == null || level(st, p, fc) <= c.max); }  // 部品：このスピリットの Lv
  if (c.t === "tenshou_from" && c.f) { const fc = pl.field.find(x => x.uid === srcUid); return !!fc && !!fc.tenshouFromNo && cardOk(st, p, null, face(...fc.tenshouFromNo), c.f); }  // f：【転召】で指定したスピリットの条件（2期「系統：「竜人」を持つスピリットで【転召】したとき」）
  if (c.t === "tenshou_from") { const fc = pl.field.find(x => x.uid === srcUid); return !!fc && !!fc.tenshouFrom && (c.has ? fc.tenshouFrom.includes(c.has) : c.names.some(n => fc.tenshouFrom.includes(n))); }  // has：名前に含む  // 部品：【転召】で指定したスピリットの名前
  if (c.t === "sym_ge") { if (c.n === 1 && srcUid) { let fc0 = null; try { fc0 = cardAt(st, srcUid)[2]; } catch (e) {} if (fc0 && hasState(st, p, fc0, "chainIgnore")) return true; }  // 部品 chainIgnore（5期 SD11-X02）：このスピリットの【連鎖】（シンボル1つの条件）は条件を無視して発揮する
    return fieldSymbols(st, p).filter(x => (c.anyOf || [c.c]).some(k => x[0].includes(k))).length >= c.n; }  // anyOf：どれかの色（6期「赤・究極」）
  if (c.t === "onlyF") return pl.field.filter(x => { const k = face(x.no, x.side).kind; return c.ult ? k === "ultimate" : isSpK(k) && k !== "ultimate"; }).every(x => cardOk(st, p, x, face(x.no, x.side), c.ult ? Object.assign({}, c.f, {ult: true}) : c.f, true));  // 部品 cond onlyF：自分の場の（アルティメット／スピリット）がすべて f に合う（「〜しかいない」。6期 BS27-003）
  if (c.t === "step_attack") return st.step === "attack" && (c.who === "both" || (c.who === "me" ? st.active === p : st.active !== p));  // who both：お互いのアタックステップ（4期）
  if (c.t === "last_burst_ev") { if (!st.lastBurst || st.lastBurst.p !== p || st.lastBurst.turn !== st.turn) return false; const b = face(st.lastBurst.no).abilities.find(a => a.zone === "burst" && a.ev); return !!b && b.ev.ev === c.v; }  // 直前に発動した自分のバーストのカードのバースト条件（4期 P060）
  if (c.t === "last_burst_summoned") return !!st.lastBurst && st.lastBurst.p === p && !!(st.burstSum || {})[st.lastBurst.uid];  // 直前に発動した自分のバーストの効果で自分のスピリットが召喚された（4期 P072）
  if (c.t === "last_burst_color") { if (!st.lastBurst || st.lastBurst.p !== p) return false; return (face(st.lastBurst.no).attributes || "").includes(c.v); }  // 7期 BS33：発動したバーストが〜色のカード
  if (c.t === "last_burst_kind") { if (!st.lastBurst || st.lastBurst.p !== p) return false; return face(st.lastBurst.no).kind === c.v; }  // 4期 BS16-070
  if (c.t === "via") { const fc = pl.field.find(x => x.uid === srcUid); return (!!fc && fc.via === c.how) || (c.how === "keisho" && keiCards(st, srcUid).length > 0); }
  if (c.t === "kei_ge") return keiCards(st, srcUid).filter(no => cardOk(st, p, null, face(no), c.f)).length >= c.n;
  if (c.t === "mirage_set") { const m = pl.mirage; return !!m && c.colors.some(x => (face(m.no, m.side || "A").attributes || "").includes(x)); }  // 部品 cond mirage_set
  if (c.t === "cnt") { const n = (st.players[c.who === "op" ? other(p) : p].count || 0); return c.cmp === "ge" ? n >= c.n : c.cmp === "le" ? n <= c.n : n === c.n; }  // 部品 cond cnt：カウントの数の条件（7期〜）
  if (c.t === "selfTemotoT2") { const me = st.players[p].field.find(x => x.uid === srcUid); return !!me && me.fromTemoto === st.turn; }  // このカードが手元から召喚された（10期 W2 SD46-003）
  if (c.t === "notOracleT2") { const me = st.players[p].field.find(x => x.uid === srcUid); return !!me && !st.players[p].field.some(nx => nx !== me && (face(nx.no, nx.side).abilities || []).some(a => a.oracle && oracleHit(st, p, a, me))); }  // このスピリットが自分の《神託》の対象に含まれない（10期 W2 BS47-052）
  if (c.t === "summonedUltT2") return ((st.lastFxSummon && st.lastFxSummon.turn === st.turn && st.lastFxSummon.uids) || []).some(u => st.players[p].field.some(x => x.uid === u && face(x.no, x.side).kind === "ultimate"));
  if (c.t === "life_ge") { const o = c.who === "op" ? st.players[other(p)] : pl; return o.cores.life + (o.soul === "life" ? 1 : 0) >= c.n; }  // who op：相手のライフ（10期 W2）
  if (c.t === "open_f") return ((A && A.ctx.open) || []).some(u => { try { const fa = face(cardAt(st, u)[2].no); return cardOk(st, p, null, fa, c.f || {}, true); } catch (e) { return false; } });  // 条件 open_f（6期 BSC16-025）：オープンしたカードに f に合うものがある
  if (c.t === "temotoCostsW4") return (c.costs || []).every(v => st.players[p].hand.some(h => h.temoto && (face(h.no, h.side || "A").cost || 0) === v));  // 10期 W4：手元にコスト v のカードがすべてそろう（CB08-078）
  if (c.t === "srcTemotoW4") return st.players[p].hand.some(h => h.uid === srcUid && h.temoto);  // このカードが手元にある（CB08-X01）
  if (c.t === "stayW4") return stayNW4(st, c.who === "op" ? other(p) : p, c.names) >= (c.n || 1);  // 10期 W4 条件 stayW4：自分のフィールドのカード名 names のマジックが n 枚以上
  if (c.t === "milledNoCostW4") return !((A && A.ctx.milled) || []).some(u => { try { return (face(cardAt(st, u)[2].no).cost || 0) === A.ctx.costPickW4; } catch (e) { return false; } });  // 10期 W4：指定されたコストのカードが破棄されなかった（CB08-002）
  if (c.t === "milled_f") return ((A && A.ctx.milled) || []).some(u => { try { const fa = face(cardAt(st, u)[2].no); return (!c.kind || fa.kind === c.kind) && cardOk(st, p, null, fa, c.f || {}, true); } catch (e) { return false; } });  // 部品：この効果で自分のデッキから破棄したカードが f に合う（2期 デスカラビア）
  if (c.t === "rule") return ruleFlags(st, p, c.k).length > 0;  // 部品：決まり k が効いている
  if (c.t === "fewer_sp") { const n = q => st.players[q].field.filter(x => isSpK(face(x.no, x.side).kind)).length; return n(p) < n(other(p)); }  // 部品：自分のスピリットの体数が相手より少ない（2期 ダークチュンポポ）
  if (c.t === "kill_f") { const K = (st.lastBpKill || {}).lose; return !!K && K.no && cardOk(st, p, null, face(K.no, K.side), c.f || {}); }  // 部品：BP比べで破壊したスピリットが f に合う（2期 天刃の勇者ヴォルザ）
  if (c.t === "hand_ge") return st.players[c.who === "op" ? other(p) : p].hand.length >= c.n;  // who op：相手の手札（2期 ボクルガー）
  if (c.t === "deck_ge") return st.players[c.who === "op" ? other(p) : p].deck.length >= c.n;  // 部品：デッキの枚数（2期 魔本収められし書架「相手のデッキが0枚のとき、発揮されない」）
  if (c.t === "hand_le_op") return pl.hand.length <= st.players[other(p)].hand.length;
  if (c.t === "life_lost_turn") return !!(st.lifeLost && st.lifeLost[p] === st.turn);
  if (c.t === "self_cores_up") { const fc = pl.field.find(x => x.uid === srcUid); return !!fc && !!A && totalCores(st, p, fc) > (A.ctx.coreMark || 0); }  // 部品 self_cores_up：markCores のあとコアが増えた（6期 BS28-007）
  if (c.t === "self_blocked") return !!(st.battle && st.battle.attacker === srcUid && st.battle.blocker);
  if (c.t === "any_life_le") return [p, other(p)].some(q => st.players[q].cores.life + (st.players[q].soul === "life" ? 1 : 0) <= c.n);
  if (c.t === "died_bp") return (ldOf(st, srcUid) || {}).how === "battle";
  if (c.t === "or") return condOk(st, p, c.a, srcUid, A) || condOk(st, p, c.b, srcUid, A);
  if (c.t === "and") return condOk(st, p, c.a, srcUid, A) && condOk(st, p, c.b, srcUid, A);
  if (c.t === "did") return !!(A && A.ctx.did);
  if (c.t === "picked_f") return ((A && A.ctx.picked) || []).some(u => { try { const at = cardAt(st, u); return cardOk(st, p, null, face(at[2].no, at[2].side || "A"), c.f, true); } catch (e) { return false; } });
  if (c.t === "trash_ex_none") return !pl.trash.some(x => trashSyms(st, x).some(y => y.endsWith("EX")));
  if (c.t === "majutsu") return !!(st.majutsu && st.majutsu.uid === srcUid && st.majutsu.turn === st.turn);
  if (c.t === "op_vanished_any") return !!(st.vanishAnyT && st.vanishAnyT[other(p)] === st.turn);
  if (c.t === "destroyed_by_src") { const d = ldOf(st, srcUid); return !!d && d.by === p && !!d.src && cardOk(st, p, null, face(d.src.no, d.src.side), c.f); }
  if (c.t === "trash_all_color") return pl.trash.length > 0 && pl.trash.every(x => (face(x.no, x.side || "A").attributes || "").includes(c.c));
  if (c.t === "self_state") { const fc = pl.field.find(x => x.uid === srcUid); if (!fc || (c.up != null && (fc.state === "up") !== c.up)) return false; if (c.noBattle) { const b = st.battle; if (b && !b.ended && (b.attacker === srcUid || b.blocker === srcUid)) return false; } return true; }  // noBattle：このスピリットがバトルしていない（6期 BS25-026）
  if (c.t === "atk_state") { const b = st.battle, fc = b && st.players[b.player].field.find(x => x.uid === b.attacker); return !!fc && b.player !== p && (fc.state === "up") === c.up; }
  if (c.t === "only_color") { const fs = pl.field.filter(x => x.under !== true && (!c.sp || isSpK(face(x.no, x.side || "A").kind))); return fs.length > 0 && fs.every(x => attrOf(st, p, x, face(x.no, x.side || "A")).includes(c.c)); }  // 部品 only_color：自分のフィールドのカードがすべて c 色（4期「赤のスピリット/ネクサスしかない」）
  if (c.t === "field_colors") return fieldColors(st, c.who === "op" ? other(p) : p, c.sp) >= c.min;  // 部品 field_colors：who のフィールドのカードの色の数
  if (c.t === "self_cores") { const fc = pl.field.find(x => x.uid === srcUid); const k = fc ? fc.cores + (pl.soul === fc.uid ? 1 : 0) : -1; return c.max != null ? k >= 0 && k <= c.max : k === c.n; }  // 部品 self_cores：このカードの上のコアの数
  if (c.t === "symOnlyW1") {  // 9期 W1 部品 symOnlyW1：【c シンボルのみ＆n つ以上】。zone field（既定）＝自分のフィールドのシンボル／trash＝自分のトラッシュのカードのシンボル。シンボルはどれも c 色だけを持ち（神・極・ほかの色が混じれば不成立）、数が n 以上（推定：シンボルを持たないカードは数えない）
    const ss = c.zone === "trash" ? pl.trash.flatMap(x => face(x.no, x.side || "A").symbols || []) : fieldSymbols(st, p).map(x => x[0]);
    return ss.length >= (c.n || 1) && ss.every(x => { const cs = [...x].filter(ch => COLORS.includes(ch)); return cs.length > 0 && cs.every(ch => ch === c.c); });
  }
  if (c.t === "only_sym") { const ss = fieldSymbols(st, p).map(x => x[0]); return ss.length > 0 && ss.every(x => [...x].filter(ch => COLORS.includes(ch)).every(ch => ch === c.c)); }
  if (c.t === "op_vanished_turn") return !!(st.vanishT && st.vanishT[p] === st.turn);
  if (c.t === "self_destroyed_turn") return !!(st.selfDestroyT && st.selfDestroyT[p] === st.turn);
  if (c.t === "self_nosoul") return pl.soul !== srcUid;
  if (c.t === "self_soul") return pl.soul === srcUid || (() => { const me = pl.field.find(x => x.uid === srcUid); return !!me && groupFlags(st, p, me, "soulAsW1").length > 0; })();  // 10期 W1 soulAsW1：ソウルコアが置かれているものとして扱う（BS46-10thX02）
  if (c.t === "trashCoreGeW1") return pl.cores.trash + (pl.soul === "trash" ? 1 : 0) >= c.n;  // 10期 W1：自分のトラッシュのコア n 個以上
  if (c.t === "sel_bp_le_ev") { try { const s0 = cardAt(st, (A.ctx.sel || [])[0]), e0 = cardAt(st, A.ctx.ev); return s0[1] === "field" && bp(st, s0[0], s0[2]) <= bp(st, e0[0], e0[2]); } catch (er) { return false; } }  // 条件 sel_bp_le_ev：選んだカードのBPが出来事のカードのBP以下（7期 BS33-X03）
  if (c.t === "died_soul") return !!((st.deadCores || {})[srcUid] || {}).soul;  // 破壊されたとき、ソウルコアが置かれていた（7期 W4 BS32-048）
  if (c.t === "symcol_ge") return symColors(st, p).size >= c.n;  // 部品 symcol_ge：自分のシンボルがN色以上（7期）
  if (c.t === "symcol_only") { const cs = symColors(st, p); return cs.size > 0 && [...cs].every(x => x === c.color); }  // 部品 symcol_only：自分のシンボルが color だけ（7期）
  if (c.t === "soul_mine") return pl.field.some(x => x.uid === pl.soul && (!c.kinds || c.kinds.includes(face(x.no, x.side).kind)) && (!c.f || cardOk(st, p, x, face(x.no, x.side), c.f, true)));  // 部品 soul_mine：ソウルコアが自分のフィールドのカード（spirit/nexus…）に置かれている（7期）
  if (c.t === "from_trash") { const fc = pl.field.find(x => x.uid === srcUid); return !!(fc && fc.viaTrash); }  // このスピリットがトラッシュから召喚されていた（7期 P15-03）
  if (c.t === "summoned_by") { const fc = pl.field.find(x => x.uid === srcUid); return !!(fc && fc.sumBy && fc.sumBy === c.name); }  // このスピリットが[name]の効果で召喚されていた（7期 BSC24）
  if (c.t === "via_deck") { const fc = pl.field.find(x => x.uid === srcUid); return !!(fc && fc.viaDeck); }  // このスピリットがデッキから召喚されていた（7期）
  if (c.t === "life_not_lost_turn") return !(st.lifeLost && st.lifeLost[p] === st.turn);  // このターン、自分のライフが減っていなかった（7期）
  if (c.t === "lot") return !!(A && A.ctx && A.ctx.lot === c.v);  // W5：lotMill で破棄したカードの種類
  if (c.t === "qidou") return !!(A && A.ctx && A.ctx.qidou);
  if (c.t === "hand_ge_op") return st.players[other(p)].hand.length >= pl.hand.length;  // 部品 hand_ge_op：相手の手札が自分の手札の枚数以上（3期 ナイト・ゴーン）
  if (c.t === "op_magic_ge") return !!(st.magicCnt && st.magicCnt.turn === st.turn && (st.magicCnt[other(p)] || 0) >= c.n);  // 部品 op_magic_ge：このターン相手がマジックを n 回以上使用した（3期 巨人港）
  if (c.t === "self_brv_color") { const fc = pl.field.find(x => x.uid === srcUid); return !!fc && bravesOf(fc).some(b => [...(braveFace(b).attributes || "")].some(x => String(c.v).includes(x))); }  // 部品 self_brv_color：このスピリットが v の色のブレイヴと合体している（4期 BS17-036）
  if (c.t === "self_brave_f") { const fc = pl.field.find(x => x.uid === srcUid); return !!fc && bravesOf(fc).some(b => cardOk(st, p, null, braveFace(b), Object.assign({braveOk: true}, c.f || {}), true)); }  // 部品 self_brave_f（5期 BS19-040）：このスピリットと合体しているブレイヴが f に合う（シンボルを持たない：symEq 0）
  if (c.t === "self_brave_free") { const fc = pl.field.find(x => x.uid === srcUid); const b = st.battle; return !!fc && !!face(fc.no, fc.side).brave && !(b && (b.attacker === fc.uid || b.blocker === fc.uid)); }  // 部品 self_brave_free：このカードがバトルしていないスピリット状態のブレイヴ（3期 モクバオー）
  if (c.t === "has_rule") return ruleFlags(st, p, c.k).length > 0;  // 部品 has_rule：自分に決まり k がある（3期【超覚醒】をリザーブからも）
  if (c.t === "died_byop") { const d = ldOf(st, srcUid); return !!d && d.by !== p; }  // 部品 died_byop：相手によって破壊された（効果でもBP比べでも。3期）
  if (c.t === "nameKinds") { const ns = new Set(selCands(st, p, {who: c.who || "me", type: c.type || null, f: c.f || {}}).map(u => { try { return face(cardAt(st, u)[2].no).name; } catch (e) { return ""; } })); return ns.size >= c.min; }  // 部品 nameKinds：f に合うカードが何種類（カード名）あるか（3期「古代戦艦」が4種類）
  if (c.t === "kouHas") { const me = pl.field.find(x => x.uid === srcUid); return !!me && (me.kou || []).filter(k => cardOk(st, p, null, face(k.no, k.side || "A"), c.f || {}, true)).length >= (c.min || 1); }  // 条件 kouHas（9期 担当 K）：このスピリットの煌臨元に f のカードが（min 枚以上）ある
  if (c.t === "self_f") {  const fc = pl.field.find(x => x.uid === srcUid); return !!fc && cardOk(st, p, fc, face(fc.no, fc.side), c.f || {}, true); }  // 部品 self_f：このスピリットが f に合う（「このスピリットが系統：「剣使」を持つとき」。5期 BS23-062）
  if (c.t === "brave_fused") return pl.field.some(x => (x.brv && x.brv.uid === srcUid) || (x.brv2 && x.brv2.uid === srcUid));  // 部品 brave_fused：このブレイヴが（直接）合体している（5期 BS23-055「直接合体するように召喚した時」）
  if (c.t === "self_died_up") return ((st.deadCores || {})[srcUid] || {}).state === "up";  // 部品 self_died_up：このスピリットは回復状態で破壊された（6期 BS24-033）
  if (c.t === "self_brave_named") { const fc = pl.field.find(x => x.uid === srcUid); return !!fc && [fc.brv, fc.brv2].filter(Boolean).some(b => (c.names || []).includes(braveFace(b).name)); }  // 部品 self_brave_named：このスピリットに名前が names のブレイヴが合体している（5期 BS23-056）
  if (c.t === "blocks_eq") return !!(st.blk && st.blk.turn === st.turn && (st.blk[p] || 0) === c.n);  // 部品 blocks_eq：このターンの自分のブロックがちょうど n 回目（5期 BS23-035「このターンの最初のブロック」）
  if (c.t === "attacks_eq") return !!(st.atk && st.atk.turn === st.turn && (st.atk[p] || 0) === c.n);  // 部品 attacks_eq：このターンの自分のアタックがちょうど n 回目（3期 ガンナー・ハンゾウ「最初のアタック」）
  if (c.t === "uhitBy") return !!(st.uHitBy && srcUid && st.uHitBy[srcUid] === st.turn);  // 部品 uhitBy：このターン、この効果のカードの Uトリガーがヒットしていた（6期 SD25-X02）
  if (c.t === "uhit") return !!A && (A.ctx.uhit || 0) >= (c.n || 1);  // 部品 uhit：この効果のUトリガーがヒットした（n 回以上。6期）
  if (c.t === "uhitCard" && A && A.ctx.uhit > 0 && srcUid && (() => { try { return hasState(st, p, cardAt(st, srcUid)[2], "uCrit"); } catch (e) { return false; } })()) return true;  // 部品 uCrit：このスピリットのヒットしたUトリガーは、クリティカルヒットとする（6期 BS29-063）
  if (c.t === "uhitCard") return !!A && (A.ctx.uHits || []).some(h => { const fa = face(h.no, h.side); return typeOk(fa.kind, c.type, c.f) && cardOk(st, p, null, fa, c.f || {}); });  // 部品 uhitCard：【クリティカルヒット】ヒットしたカードが type・f に合う（6期）
  if (c.t === "uguard") return !!A && A.ctx.uDone && !(A.ctx.uhit > 0);  // 部品 uguard：この効果のUトリガーがガードされた（6期）
  if (c.t === "attacks_ge") return !!(st.atk && st.atk.turn === st.turn && (st.atk[p] || 0) >= c.n);
  const ultAsSp = ULT_COND && ULT_F && c.type === "spirit" && c.who !== "op" && ruleFlags(st, p, "ultAsSpirit").some(r => cardOk(st, p, null, ULT_F, r.f || {}));  // 部品 ultAsSpirit：このアルティメットを召喚するとき、自分のアルティメットをスピリットとしても数える（6期 BS26-065）
  const pool = st.players[c.who === "op" ? other(p) : p].field.filter(fc => { const k = face(fc.no, fc.side).kind; return c.type === "both" ? ["spirit", "nexus", "token"].includes(k) : k === c.type || (c.type === "spirit" && k === "token") || (c.type === "spirit" && k === "ultimate" && (ultAsSp || (!!c.f && (c.f.ult || c.f.spu)))); });  // トークンもスピリット（2026-12-08 グリースチコラが「ソーディッシュ」を数えていなかった）
  const minCost = ULT_COND && c.type === "spirit" ? Math.max(0, ...ruleFlags(st, p, "ultCondMinCost").map(r => r.v)) : 0;  // 部品 ultCondMinCost：コストN以下のスピリットでは、アルティメットの召喚条件を満たせない（6期 BS26-068）
  const ok = fc => cardOk(st, c.who === "op" ? other(p) : p, fc, face(fc.no, fc.side), c.f) && !(c.f.notSelf && fc.uid === srcUid) && !(minCost && face(fc.no, fc.side).kind !== "ultimate" && (face(fc.no, fc.side).cost || 0) <= minCost);
  if (c.t === "all") return pool.length > 0 && pool.every(ok);
  if (c.t === "zone_cores") { const k = st.players[c.who === "op" ? other(p) : p].cores[c.zone] || 0; return (c.min == null || k >= c.min) && (c.max == null || k <= c.max); }  // max：N個以下（10期 W2）
  if (c.t === "cost_sum") return pool.filter(ok).reduce((a, fc) => a + (face(fc.no, fc.side).cost || 0), 0) >= c.min;  // 部品 cost_sum：（f の）自分のスピリットのコスト合計が min 以上（6期 P14-X07）
  if (c.t === "count") { const w2 = c.who !== "op" && srcSpiritW4(st, p, srcUid); let k = pool.filter(ok).reduce((a, fc) => a + Math.max(countWeight(st, p, c.who === "op" ? other(p) : p, fc), w2 && staticActive(st, p, fc).some(([t]) => t.op === "flag" && t.k === "countAs2CondW4" && t.tgt === "self") ? 2 : 1), 0);  // countAs2CondW4（9期 W4 BSC31-CP04）：自分のスピリットの効果の「〜体以上」の数え方で2体
    if (ULT_COND && c.type === "spirit" && c.who !== "op") for (const nx of st.players[p].field) for (const [fl] of staticActive(st, p, nx)) if (fl.op === "flag" && fl.k === "nexusAsSpirit" && fl.tgt === "self" && cardOk(st, p, null, {kind: "spirit", cost: fl.cost, attributes: fl.color, symbols: [fl.color], families: [], levels: [[1, 1, 0]], abilities: [], name: "", effect: ""}, c.f, true)) k += fl.n;  // 部品 nexusAsSpirit：召喚条件では、このネクサスをコストcost・色colorのスピリットn体として数える（6期 BS27-074）
    if (ULT_COND && c.type === "spirit" && c.who !== "op" && !ultAsSp) for (const x of st.players[p].field) if (face(x.no, x.side).kind === "ultimate" && staticActive(st, p, x).some(([t]) => t.op === "flag" && t.k === "asSpiritForUlt") && cardOk(st, p, x, face(x.no, x.side), Object.assign({}, c.f, {spu: true}), true)) k += 1;  // asSpiritForUlt：このアルティメットをスピリットとして召喚条件に数える（8期 SD36-002）
    if (c.max != null) return k <= c.max && k >= (c.min || 0); return (k >= c.min) !== !!c.none; }
  return true;
}
// ターン1回の印：〔ターン1回〕はカードごと、「自身は同じカード名のこの効果を…」はカード名ごと
function onceKey(p, src, ab, st) { return ab.once === "gameName" ? `${p}:${face(src.no, src.side || "A").name}#g${ab.id}` : ab.once === "name" ? `${p}:${face(src.no, src.side || "A").name}#${ab.id}` : src.uid + "#" + ab.id + (ab.once === "battle" && st ? "#b" + (st.battleSeq || 0) : ""); }
function queueAbility(st, p, src, ab, why, evUid = null) {
  if (ab.pre && !condOk(st, p, ab.pre, src.uid)) return;  // 条件が整っていない効果は出さない
  if (ab.noStack && evUid) {  // 「この効果は重複しない」：同じカード番号の同じ効果は、同じ出来事（同じバトル・同じカード）につき1回だけ
    const k2 = `ns:${p}:${src.no}#${ab.id}:${evUid}#b${st.battleSeq || 0}`, u2 = st.used = st.used || {};
    if (u2[k2] === st.turn) return; u2[k2] = st.turn;
  }
  if (ab.once) {
    const key = onceKey(p, src, ab, st), used = st.used = st.used || {};
    if (ab.once === "gameName" ? used[key] != null : used[key] === st.turn) return;  // 部品 once gameName：ゲーム中1回（同じ名前のカードで共有）
    used[key] = st.turn;
  }
  const nm = ab.fromBrave ? `${face(ab.fromBrave, "A").name}（${face(src.no, src.side || "A").name} に合体）` : face(src.no, src.side || "A").name;  // 《合体時》の効果はブレイヴの名前で
  st.pend = st.pend || [];
  if (ab.steps && ab.tenshou) { st.pend.unshift({player: p, ordered: true, reason: `${nm}【転召】：${ab.text}`, auto: {src: src.uid, no: src.no, side: src.side || "A", ab: ab.id, pc: 0, ctx: {sel: [], did: true, open: [], ev: evUid}}}); return st.pend[0]; }  // 積んだものを返す（fireEvent が ctx.evN を付ける）
  else if (ab.steps) st.pend.push({player: p, sumTrig: why === "召喚時", kouTrig: why === "煌臨時", reason: `${nm}${why ? "『" + why + "』" : ""}：${ab.text}`,
    auto: Object.assign({src: src.uid, no: src.no, side: src.side || "A", ab: ab.id, pc: 0, ctx: {sel: [], did: true, open: [], ev: evUid}}, ab.granted || ab.id === undefined ? {inline: {steps: ab.steps, text: ab.text}} : {}, ab.fromBrave ? {bno: ab.fromBrave} : {})});
  else st.pend.push({player: p, reason: `${nm}：${ab.line}（自動にできない効果。手動で処理して完了）`});
  const w0 = st.pend[st.pend.length - 1];
  if (w0 && w0.auto && w0.auto.ctx) w0.auto.ctx.batchW6 = st.flushSeqW6 || 0;  // 9期 W6：同時に起きた出来事の印（batchFreeW6・reviveBatchW6）
  if (st.curByUlt && w0 && w0.auto && w0.auto.ctx) w0.auto.ctx.evByUlt = true;
  if (ab.steps && !ab.tenshou && w0 && w0.auto && ab.steps.some(t => t.op === "utrig")) {  // 部品 uExtra（BS29-X06）：このUトリガーは、自分の〜シンボルの数だけ追加で発揮する
    let nx = 0; for (const [t] of staticActive(st, p, src)) if (t.op === "flag" && t.k === "uExtra" && t.tgt === "self") nx += t.sym ? fieldSymbols(st, p).filter(y => y[0].includes(t.sym)).length : (t.v || 0);
    for (let i = 0; i < nx; i++) st.pend.push(Object.assign({}, w0, {reason: w0.reason + `（追加${i + 1}）`, auto: Object.assign({}, w0.auto, {ctx: {sel: [], did: true, open: [], ev: evUid}})}));
  }
  return w0;
}
// カード1枚の誘発を探す。lv はそのときの Lv（破壊時は離れる前の Lv）
// 部品 grantBraveAtk（常時 tgt self・5期 BS23-031）：このスピリットのブレイヴすべての『アタック時』効果すべてを、f に合う合体していない自分のスピリットすべてに与える
function braveAtkGrants(st, p, c) {
  if (c.brv || !st.players[p].field.some(h => h.brv && h.uid !== c.uid)) return [];
  const out = [], cf = face(c.no, c.side || "A"); if (!isSpK(cf.kind)) return out;
  for (const h of st.players[p].field) { if (!h.brv || h.uid === c.uid) continue;
    for (const [s] of staticActive(st, p, h)) if (s.op === "flag" && s.k === "grantBraveAtk" && s.tgt === "self" && cardOk(st, p, c, cf, s.f || {}, true))
      for (const b of [h.brv, h.brv2].filter(Boolean)) for (const a of braveFace(b).abilities) if (a.kind === "trigger" && (a.trig || []).includes("attack") && a.steps && (!a.side || a.side === (b.lr || "R"))) out.push(Object.assign({}, a, {granted: true, fused: false, once: false, id: "g" + a.id})); }
  return out;
}
// 9期 W6 状態 gainTrashTrigW6（常時 tgt self）：自分のトラッシュにある v.f（v.type）に合うカードが持つ『v.trig』効果すべてを、このスピリットが得る（同じ名前が2枚なら2回：公式 Q12878。トラッシュの効果を使えなくても得る：Q12879。CB01-X01）。推定：得た効果の［Lv］は、得たこのスピリットの Lv で見る
let trashTrigDepthW6 = 0;
function trashTrigGrantsW6(st, p, c) {
  if (trashTrigDepthW6 || !c || !st.players[p].field.includes(c)) return [];
  trashTrigDepthW6++;
  try { const out = []; for (const [s] of staticActive(st, p, c)) { if (s.op !== "flag" || s.k !== "gainTrashTrigW6" || s.tgt !== "self" || !s.v) continue;
      for (const t of st.players[p].trash) { const fa = face(t.no, t.side || "A"); if (!typeOk(fa.kind, s.v.type, s.v.f) || !cardOk(st, p, null, fa, Object.assign({_trash: true}, s.v.f || {}), true)) continue;
        for (const a of fa.abilities || []) if (a.kind === "trigger" && a.steps && (a.trig || []).includes(s.v.trig)) out.push(Object.assign({}, a, {granted: true, once: false, id: undefined, text: `${fa.name}の効果：${a.text || a.line || ""}`})); } }
    return out; } catch (e) { return []; } finally { trashTrigDepthW6--; }
}
const abilitiesOf = (c, st = null, p = null) => { if (loseFx(c) || (st && p && silenced(st, p, c))) return []; const g = fxOf(c, "grant").map(x => x.v); if (st && p) { try { g.push(...groupFlags(st, p, c, "grant").map(s => s.v)); } catch (e) {} g.push(...braveAtkGrants(st, p, c)); g.push(...trashTrigGrantsW6(st, p, c)); } let fa = fieldAbs(c, st, p); if (st && p && fa.some(a => a.kw)) { try { const kr = groupFlags(st, p, c, "kwReplace").map(s => s.v); if (kr.length) fa = fa.filter(a => !kr.includes(a.kw)); } catch (e) {} }  /* 部品 kwReplace：このスピリットの【v】の効果は発揮されず、与えられた効果にかわる（5期 BS21-068） */ const out = g.length ? fa.concat(g) : fa; if (hasFx(c, "muteBlockOp")) return out.filter(a => !((a.trig || []).includes("block") || (a.period || "").includes("相手のアタックステップ"))); return hasFx(c, "muteAtkTrig") ? out.filter(a => !(a.kind === "trigger" && (a.trig || []).includes("attack"))) : out; };  // flag muteAtkTrig：このカードの『アタック時』効果は発揮されない（4期 BS14-043。『アタック/ブロック時』も丸ごと止める＝推定）
function fire(st, ev, p, card, lv) {
  syncPentanW10(st);
  const fa = face(card.no, card.side || "A");
  if (lv === undefined) { try { lv = level(st, p, card); } catch (e) { lv = 0; } }
  if (ev === "summon" || ev === "place") { const ns = ruleFlags(st, p, "noSummonTrig").find(s => (ev === "summon" || (s.v && s.v.place)) && (!s.f || cardOk(st, p, card, fa, s.f, true))); if (ns) { log(st, p, `${fa.name} の『召喚時』効果は、${ruleSrcName(st, ns) || "相手の効果"}で発揮されない`); return; } }
  if (ev === "summon" || ev === "place") { const tx = ruleFlags(st, p, "trigLifeTax").reduce((m, r) => Math.max(m, r.v || 0), 0); if (tx && (fa.abilities || []).some(ab => ab.kind === "trigger" && (ab.trig || []).includes(ev))) { const pl = st.players[p]; if (pl.cores.life > tx) { pl.cores.life -= tx; log(st, p, `${fa.name}：ライフのコア${tx}個をボイドに置いて、『${ev === "summon" ? "召喚時" : "配置時"}』効果を発揮する（自動）`); ruleProcess(st); } else { log(st, p, `${fa.name}：ライフのコア${tx}個を置けないので、『${ev === "summon" ? "召喚時" : "配置時"}』効果は発揮できない`); return; } } }  // 部品 trigLifeTax（7期 BS42-003・009）：置けるときは自動で置く（ライフ0にはしない：推定。この効果でバーストは発動しないので出来事は起こさない）
  if ((ev === "kourin" || (ev === "summon" && fa.brave)) && ["p1", "p2"].some(w => ruleFlags(st, w, "noKouFxW1").length)) { log(st, p, `${fa.name}：『${ev === "kourin" ? "煌臨" : "召喚"}時』効果は発揮されない`); return; }  // 10期 W1 noKouFxW1（BS46-068）
  if (ev === "attack" && isSpK(fa.kind) && ruleFlags(st, p, "noAtkTrig").length) { log(st, p, `${fa.name} の『アタック時』効果は発揮しない`); return; }  // 決まり noAtkTrig（5期 PX13）
  if (ev === "attack" && ruleFlags(st, other(p), "atkTrigTax").length) {  // 部品 atkTrigTax（5期 BS20-072）：相手がアタックしたとき、相手はリザーブのコア1個をトラッシュに置かなければ『アタック時』効果を発揮できない（推定：置けるなら自動で置く）
    const pl = st.players[p];
    if (pl.cores.reserve >= 1) { pl.cores.reserve--; pl.cores.trash++; log(st, p, `${fa.name}：リザーブのコア1個をトラッシュに置いて、『アタック時』効果を発揮する`); }
    else { log(st, p, `${fa.name}：リザーブのコアを置けないので、『アタック時』効果は発揮できない`); return; } }
  const shift = (ev === "attack" || ev === "block") && (ruleFlags(st, p, "blockAsAttack").some(s => !s.f || cardOk(st, p, card, fa, s.f, true)) || hasFx(card, "blockAsAttack"));  // 1期 アタックシフト：『ブロック時』は『アタック時』に発揮される
  const shift2 = (ev === "attack" || ev === "block") && (ruleFlags(st, p, "atkAtBlock").some(s => cardOk(st, p, card, fa, s.f || {}, true)) || hasFx(card, "atkAtBlock"));  // 1期 ドラグノ近衛兵：『アタック時』は『ブロック時』に発揮される
  const alsoA = ev === "attack" && ruleFlags(st, p, "blockAlsoAttack").some(s => cardOk(st, p, card, fa, s.f || {}, true)), alsoB = ev === "block" && ruleFlags(st, p, "atkAlsoBlock").some(s => cardOk(st, p, card, fa, s.f || {}, true));  // 部品 blockAlsoAttack／atkAlsoBlock：『ブロック時』効果を『アタック時』にも（逆も）発揮する（6期 BS29-069・BS27-028）
  const kob = ev === "block" ? groupFlags(st, p, card, "kwOnBlock").flatMap(s => s.v || []) : [];  // 部品 kwOnBlock：そのキーワード効果（ブロックされた時）を『ブロック時』に発揮する（2期 大風車の丘）
  for (const ab of abilitiesOf(card, st, p)) {
    if (kob.length && ab.kind === "event" && lvOk(ab, lv) && kob.includes(abKw(ab).split(/[:：]/)[0])) { queueAbility(st, p, card, ab, "ブロック時"); continue; }
    if (ab.kind !== "trigger" || !lvOk(ab, lv)) continue;
    if (ev === "summon" && card.skipKw && ((card.skipKw === "転召" && ab.tenshou) || abKw(ab) === card.skipKw)) continue;
    if (shift && ev === "block" && ab.trig.includes("block")) continue;
    if (shift2 && ev === "attack" && ab.trig.includes("attack")) continue;
    const saa = (ev === "summon" || ev === "attack") && ab.trig.includes("summon") && ruleFlags(st, p, "summonAsAttack").some(r => cardOk(st, p, card, fa, r.f || {}, true));  // summonAsAttack：『召喚時』効果を『アタック時』効果に（8期 SD36-004）
    if (saa && ev === "summon") continue;
    if (ab.trig.includes(ev) || (saa && ev === "attack") || (shift && ev === "attack" && ab.trig.includes("block")) || (shift2 && ev === "block" && ab.trig.includes("attack")) || (alsoA && ab.trig.includes("block")) || (alsoB && ab.trig.includes("attack"))) queueAbility(st, p, card, ab, TRIG_JA[ev]);
  }
}
// 「〜した時、」型：場のカードの event 効果のうち、起きたことと条件が合うものだけ積む
// info：{owner（出来事の主のプレイヤー）, card（そのカード。フィールドのカードか、離れる前の写し）, by（した側）, face（マジックの面）}
// Uトリガーの呼び名と結果の呼び名（ログと画面の演出。2026-12-21 ユーザー「ヒット、ダブルヒット、クロスヒット、等も各個文字を変えた演出」）
function uTrigName(s) { if (s.xu) return "XUトリガー"; return ({2: "WUトリガー", 3: "TUトリガー", 4: "QUトリガー"})[s.n || 1] || ((s.n || 1) > 1 ? `Uトリガー（${s.n}枚）` : "Uトリガー"); }
function uResultName(k, s) { if (!k) return "ガード"; if (s && s.xu) return "クロスヒット"; return ({1: "ヒット", 2: "ダブルヒット", 3: "トリプルヒット", 4: "クァドラプルヒット"})[k] || `${k}回ヒット`; }
const condHasT = (c, t) => !!c && typeof c === "object" && (c.t === t || Object.values(c).some(v => v && typeof v === "object" && condHasT(v, t)));
const EV_JA = {god_used: "【神技】を発揮した時", god_core_void: "創界神のコアがボイドに置かれた時", milledAnyW1: "デッキから破棄された時", battle_resolve: "バトル解決時", mill_none: "相手の効果で1枚も破棄できなかった時", brave_destroyed: "ブレイヴだけが破壊された時", core_placed: "コアが置かれた時", bunshin: "分身スピリットが出た時", chain: "【連鎖】が発揮した時", utrig: "Uトリガーの時", funsai_done: "【粉砕】で破棄した時", brave_summoned: "ブレイヴが召喚された時", bounced: "手札に戻った時", friend_summon: "【フレンド】で召喚した時", step_start: "ステップの開始時", drew: "ドローした時", placed: "配置された時", battle_end: "バトル終了時", bp_win: "BP比べで破壊した時", bp_lose: "BP比べで破壊された時", life_hit: "ライフを減らした時", magic: "マジックを使用した時",
  assault_tap: "【強襲】でネクサスが疲労した時", atkend_fx: "「アタックステップを終了する」効果を発揮した時", burst_trashed: "セットしているバーストが破棄された時", blocked: "ブロックされた時", attack: "アタックした時", life_lost: "ライフが減った時", destroyed_any: "破壊された時", summoned: "召喚された時",
  bp_zero: "BP0になった時", tapped: "疲労した時", vanished: "消滅した時", jinari: "【地鳴】で破棄した時", bp_up: "BPが増加した時", heavied: "重疲労した時", zoufuku: "【増幅】を発揮した時", life_up: "ライフが増えた時", block_ev: "ブロックした時", untapped: "回復した時", burst_done: "バースト発動後", burst_set: "バーストをセットした時", hand_up: "手札が増えた時", hand_down: "手札が減った時"};
// 部品 turnTrig：「このターン中、〜した時、…」。マジックなどが st.turnRules に {k:"trig", ev, steps} を積み、出来事が合えば手順を積む
function fireTurnTrigs(st, ev, info) {
  for (const r of (st.turnRules || []).slice()) {
    if (r.turn !== st.turn || r.k !== "trig" || r.ev.ev !== ev) continue;
    const e = r.ev, f = e.f || {}, q = r.p, fa = info.card && face(info.card.no, info.card.side);
    let ok = false;
    if (e.subj === "mine") ok = info.owner === q && !!info.card && cardOk(st, q, info.card, fa, f, !st.players[q].field.includes(info.card));
    else if (e.subj === "op") ok = info.owner !== q && (!e.f || (!!info.card && cardOk(st, info.owner, info.card, fa, f, true)));
    else if (e.subj === "any") ok = !!info.card && isSpK(fa.kind) && cardOk(st, info.owner, info.card, fa, f, true);
    else if (e.subj === "me") ok = info.owner === q && (!info.face || !Object.keys(f).length || cardOk(st, q, null, info.face, f));  // f：マジックの絞り（5期）
    else if (e.subj === "opp") ok = info.owner !== q;
    else if (e.subj === "sel") ok = !!info.card && (r.sel || []).includes(info.card.uid) && (!e.firstZero || !!info.firstZero);  // この効果で選んだもの（「そのスピリットがBP0になった時」6期）
    else if (e.subj === "self") ok = !!info.card && info.card.uid === r.src && (!e.loserUlt || (!!info.loser && face(info.loser.no, info.loser.side).kind === "ultimate"));  // このスピリットが（「このターン中、BP比べで〜だけを破壊した時」）
    else if (e.subj === "src") ok = !!info.card && info.card.uid === r.src;  // この効果のカード（3期 色を指定して、その色にブロックされたとき）
    if (ok && e.kouAfter) ok = (info.card.kou || []).length > (r.kouLen || 0) && cardOk(st, q, info.card, fa, f, true);  // 部品 turnTrig kouAfter（9期 担当 K）：この効果のあと、このスピリットに《煌臨》したスピリット（f の）が（BS40-033）
    if (ok && e.byF) ok = !!info.blocker && cardOk(st, other(q), info.blocker, face(info.blocker.no, info.blocker.side), e.byF, false);
    if (ok && e.thisBattleW4) ok = r.bn != null && !!st.battle && r.bn === battleNo(st);  // 部品 ev thisBattleW4（9期 W4）：この効果を出したバトルの間だけ（『アタック時』の「ブロックされなかった時、〜」）
    if (ok && e.how) ok = e.how === "BP比べで" ? info.how === "battle" : info.by !== q && (e.how !== "相手の効果で" || info.how !== "battle");
    if (ok && e.byWho) ok = info.by != null && (e.byWho === "op" ? info.by !== q : info.by === q);
    if (ok && e.srcKinds) ok = e.srcKinds.includes(info.srcKind);  // 部品 turnTrig の srcKinds：その種類の効果で起きた（bounced：マジックの効果で戻した。BS24-X07）
    if (ok && e.battleW2) ok = !!st.battle && (st.battleSeq || 0) === r.bseqW2;  // 部品 turnTrig の battleW2：このバトルの間だけ（『アタック時』の「〜とき」。9期 W2）
    if (ok && e.min != null) ok = (info.n || 0) >= e.min;  // 部品 turnTrig の min：一度にN枚以上（milled。BS25-X08）
    if (ok && r.bAtkW5) ok = !!st.battle && st.battle.attacker === r.bAtkW5;  // 部品 turnTrig の inBattle（9期 W5）：積んだバトルの間だけ
    if (ok && e.to) ok = info.to === e.to;  // 部品 turnTrig の to（core_removed：リザーブへ置いたとき。5期 BS22-058）
    if (!ok) continue;
    const nm = face(r.no, r.side).name;
    if (r.once) st.turnRules = st.turnRules.filter(x => x !== r);  // 部品 turnTrig の once：一度発揮したら消える（BSC17-X01）
    (st.pend = st.pend || []).push({player: q, reason: `${nm}：${r.text || "このターン中の効果"}`,
      auto: {src: r.src, no: r.no, side: r.side, kw: r.kw || "", inline: {steps: r.steps, text: r.text || ""}, pc: 0, ctx: {sel: e.subj === "sel" && info.card ? [info.card.uid] : [], did: true, open: [], ev: info.card && info.card.uid}}});
  }
}
// 「自分の〜スピリットが破壊された時」はスピリットだけ（ネクサスの破壊では起きない）。ネクサスを含む書き方（orNexus・origNexus・kindIs）はその絞りに任せる（3期 発見されし世界樹で見つけた）
function destroyedKindOk(ev, info, f) { return ev !== "destroyed_any" || f.orNexus || f.origNexus || f.kindIs || isSpK(face(info.card.no, info.card.side).kind); }
function fireEvent(st, ev, info) {
  if ((st.stays || []).length) for (const sy of st.stays.slice()) {  // 常駐マジックの終わり（5期）
    const e = sy.until; if (!e || e.ev !== ev) continue;
    let ok = false;
    if (ev === "life_lost") ok = info.owner === sy.p && (!e.byAtk || !!info.atk);
    else if (e.subj === "mine") ok = info.owner === sy.p && !!info.card && cardOk(st, sy.p, info.card, face(info.card.no, info.card.side), e.f || {}, true) && (!e.how || e.how !== "相手の効果で" || (info.by !== sy.p && info.how !== "battle"));
    if (!ok) continue;
    st.stays = st.stays.filter(x => x !== sy); st.longRules = (st.longRules || []).filter(r => r.stay !== sy.uid);
    const pl = st.players[sy.p], i = (pl.stay || []).findIndex(c => c.uid === sy.uid);
    if (i >= 0) { pl.trash.push(pl.stay.splice(i, 1)[0]); log(st, sy.p, `${sy.name} の効果が終わり、トラッシュへ`); }
  }
  fireTurnTrigs(st, ev, info);
  if (ev === "attack") burstOnAtkW8(st, info);  // 9期 W8 CB04-055
  if (ev === "bp_win") fireDelayed(st, "bp_win", info.card && info.card.uid);
  if (ev === "life_lost") (st.lifeLost = st.lifeLost || {})[info.owner] = st.turn;  // 「このターンに自分のライフが減っていたなら」用
  if (ev === "attack") { if (!st.atk || st.atk.turn !== st.turn) st.atk = {turn: st.turn}; st.atk[info.owner] = (st.atk[info.owner] || 0) + 1; st.atk["prev_" + info.owner] = st.atk["last_" + info.owner]; st.atk["last_" + info.owner] = !!(info.card && info.card.brv); }  // prev_：ひとつ前のアタックが合体スピリットか（3期 赤ずきん妖精ルージュ）
  for (const q of [st.active, other(st.active)]) for (const c of st.players[q].field.slice()) {
    const fa = face(c.no, c.side);
    if ((ev === "summoned" || ev === "summon_trig_done") && info.card && info.owner !== q && isSpK(fa.kind) && (face(info.card.no, info.card.side || "A").abilities || []).some(a => (a.steps || []).some(t => t.k === "muteOnSummon"))) continue;  // 部品 muteOnSummon（8期W4 BS36-041）：このカードの召喚のとき、相手のスピリットは効果を失う（推定：召喚に反応する効果を出さない）
    for (const ab of abilitiesOf(c, st, q)) {
      if (ab.kind !== "event" || ab.zone || (ab.ev.ev !== ev && ab.ev.ev2 !== ev)) continue;
      const lv = level(st, q, c);
      if (!lvOk(ab, lv) || !periodOk(st, q, c, ab.period)) continue;
      const e = ab.ev, f = e.f || {};
      let ok = false;
      if (e.subj === "self") ok = info.card && info.card.uid === c.uid && (!e.loserUlt || (!!info.loser && face(info.loser.no, info.loser.side).kind === "ultimate"));  // loserUlt：破壊したのがアルティメット（6期）
      else if (e.subj === "selfOrMine") ok = !!info.card && (info.card.uid === c.uid || (info.owner === q && cardOk(st, q, info.card, face(info.card.no, info.card.side), f, true)));
      else if (e.subj === "mine") ok = info.owner === q && info.card && !(f.notSelf && info.card.uid === c.uid) &&
        cardOk(st, q, info.card, face(info.card.no, info.card.side), f, !st.players[q].field.includes(info.card)) && destroyedKindOk(ev, info, f);
      else if (e.subj === "uTrashed") { const us = ev === "utrig" && info.owner === q && info.by !== q ? (info.cards || []).filter(u => { const c2 = st.players[q].trash.find(x => x.uid === u); return c2 && cardOk(st, q, null, face(c2.no, c2.side || "A"), f, true); }) : []; ok = us.length > 0; if (ok) info = Object.assign({}, info, {uTr: us}); }  // 部品 ev uTrashed：相手の Uトリガーでトラッシュに置かれた自分の f に合うカード（6期 BS30-008・BS30-021・SD28-004）
      else if (e.subj === "op") ok = info.owner !== q && (!e.f ? !(info.card && face(info.card.no, info.card.side).kind === "ultimate") : (!!info.card && cardOk(st, info.owner, info.card, face(info.card.no, info.card.side), e.f, true)));  // 「相手の…スピリット」にアルティメットは入らない（6期）
      else if (e.subj === "uGuardMe") ok = info.by === q && !info.hit && (!e.f || (!!info.card && cardOk(st, q, info.card, face(info.card.no, info.card.side), e.f, true)));  // 自分のUトリガーがガードされた（6期）。f：どのアルティメットのUトリガーか
      else if (e.subj === "uHitMe") ok = info.by === q && !!info.hit && (!e.minHits || (info.uHits || []).length >= e.minHits) && (!e.f || (!!info.card && cardOk(st, q, info.card, face(info.card.no, info.card.side), e.f, true)));  // 部品 uHitMe：自分の（f に合う）アルティメットの Uトリガーがヒットした（6期）
      else if (e.subj === "myNexus") ok = !e.selfOnly && info.owner === q && !!info.card && face(info.card.no, info.card.side).kind === "nexus" && (!e.byOpFx || (info.by !== q && info.how === "effect"));  // 部品：自分のネクサスが（相手の効果で）破壊された（2期）
      else if (e.subj === "anyNexus") ok = !!info.card && face(info.card.no, info.card.side).kind === "nexus";
      else if (e.subj === "opsp") {  // 自分が相手のスピリットを破壊した（BP の条件は破壊される前の BP で見る）
        const g = Object.assign({}, f); delete g.bpMax; delete g.bpMin;
        ok = info.owner !== q && info.by === q && !!info.card && isSpK(face(info.card.no, info.card.side).kind) && cardOk(st, info.owner, info.card, face(info.card.no, info.card.side), g, true) &&
          (f.bpMax == null || (info.bp != null && info.bp <= f.bpMax)) && (f.bpMin == null || (info.bp != null && info.bp >= f.bpMin));
      }
      else if (e.subj === "me") ok = info.owner === q && (!e.atkStep || st.step === "attack") && (!e.byOp || info.by !== q) && (e.min == null || (info.n || 0) >= e.min) && (!info.face || cardOk(st, q, null, info.face, f));  // min：一度にN枚以上（4期 P061）
      else if (e.subj === "opp") ok = info.owner !== q && (e.min == null || (info.n || 0) >= e.min) && (!e.funsai || (info.funsai && info.by === q)) && (e.spMin == null || (info.nSp || 0) >= e.spMin) && (!e.srcSelf || info.srcUid === c.uid);  // funsai：自分の【粉砕】で・spMin：スピリットカードが N 枚以上・srcSelf：このスピリットの効果で（3期）
      else if (e.subj === "anyone") ok = true;  // 部品：自分か相手（4期 自分か相手のライフにコアが置かれたとき）
      else if (e.subj === "anyMagic") ok = !!info.face;  // 部品：自分か相手がマジックを使用した（2期）
      else if (e.subj === "opMagic") ok = info.owner !== q && !!info.face && (!e.costIn || e.costIn.includes(info.face.cost)) && (!e.flash || !!info.flash);  // 1期 氷の女神フリッグ
      else if (e.subj === "opsp2") ok = info.owner !== q && info.by === q && !!info.effect && !!info.card && isSpK(face(info.card.no, info.card.side).kind);
      else if (e.subj === "any") ok = !!info.card && isSpK(face(info.card.no, info.card.side).kind);
      else if (e.subj === "anyUnit") ok = !!info.card && ["spirit", "token", "ultimate"].includes(face(info.card.no, info.card.side).kind) && cardOk(st, info.owner, info.card, face(info.card.no, info.card.side), f, true);  // 自分か相手の f に合うスピリット/アルティメット（7期 W4 BS32-068）
      else if (e.subj === "opUnit") ok = info.owner !== q && !!info.card && ["spirit", "token", "ultimate"].includes(face(info.card.no, info.card.side).kind);  // 相手のスピリット/アルティメット（7期 W4 BS32-XX01）
      else if (e.subj === "anyF") ok = !!info.card && isSpK(face(info.card.no, info.card.side).kind) && cardOk(st, info.owner, info.card, face(info.card.no, info.card.side), f, true);
      if (ok && e.paidSummon) ok = !info.srcUid || !!(info.card && info.card.paidFxW4);  // 9期 W4 で広げた：コストを支払った効果の召喚も（summon で free でない。BSC31-017）  // 8期 BS38-RV X05：コストを支払って召喚された（効果で召喚していない）
      if (ok && ev === "tapped") {
        if (e.byMe) ok = info.effect && info.by === q && (!e.srcKind || (info.src && info.src.kind === e.srcKind));
        if (e.byOp) ok = ok && info.effect && info.by !== q;
      }
      if (ok && ev === "bounced" && info.zone && info.zone !== "hand" && (!e.deckToo || info.zone === "removed")) ok = false;  // 手札に戻った時だけ（デッキに戻ったときは deckToo の出来事だけ。6期 SD23-011）
      if (ok && ev === "bounced" && e.srcKinds) ok = e.srcKinds.includes(info.srcKind);  // どの種類のカードの効果で戻ったか（相手のスピリット/マジックの効果で。SD23-011）
      if (ok && ev === "bounced" && e.byOp) ok = info.by !== q;
      if (ok && ev === "evolvedW7" && e.evoK) ok = info.k === e.evoK;  // 9期 W7：出来事 evolvedW7 の evoK（進化／超進化）
      if (ok && ev === "life_lost" && e.nMin) ok = (info.n || 0) >= e.nMin;  // 部品 life_lost nMin：1度にN以上減った（6期 BS26-069）
      if (ok && ev === "life_lost" && e.fxOnly) ok = !info.atk;  // 部品 life_lost fxOnly：相手の効果で（アタックではなく）ライフが減った（7期 BS46-018）
      if (ok && ev === "bounced" && e.byMe) ok = info.by === q;  // 7期 BS35-079
      if (ok && ev === "milled" && e.srcF) ok = (() => { try { const at = cardAt(st, info.srcUid); return isSpK(face(at[2].no, at[2].side || "A").kind) && cardOk(st, at[0], at[2], face(at[2].no, at[2].side || "A"), e.srcF, true); } catch (er) { return false; } })();  // 部品 milled の srcF：破棄した効果のスピリットの絞り（7期 BS39-044）
      if (ok && ev === "milled" && e.kindIn) ok = (info.cards || []).some(u => { try { return face(cardAt(st, u)[2].no).kind === e.kindIn; } catch (er) { return false; } }) && (!e.srcSpirit || (() => { try { return isSpK(face(cardAt(st, info.srcUid)[2].no).kind); } catch (er) { return false; } })());  // 部品 milled kindIn・srcSpirit：破棄されたカードに〜がある・スピリットの効果で（3期 導魔神姫ジェラルディー）  // 相手によって手札に戻った（3期 冥府魔神オブシディオン）
      if (ok && e.byOpEff) ok = info.by !== q;  // 部品 ev byOpEff：相手の効果で（合体ブレイヴの破壊など）
      if (ok && e.ownFx) ok = info.by === q;  // 部品 ev ownFx：自分の効果で
      if (ok && e.effKind) ok = info.effKind === e.effKind;  // 部品 ev effKind：その種類の効果でドローした（8期W4 BS35-078）
      if (ok && e.blockedMyF) ok = !!st.battle && !!info.card && st.battle.blocker === info.card.uid && st.players[q].field.concat(st.players[q].trash).some(x => x.uid === st.battle.attacker && cardOk(st, q, x, face(x.no, x.side || "A"), e.blockedMyF, true));  // 部品 ev blockedMyF：自分の f に合うスピリットをブロックしたカードが（消滅/破壊された）
      if (ok && e.cardsF) ok = (info.cards || []).some(u => { try { return cardOk(st, q, null, face(cardAt(st, u)[2].no), e.cardsF, true); } catch (er) { return false; } });  // 部品 ev cardsF：破棄されたカードの中に合うものがある（7期 W4 BS31-X06）
      if (ok && e.srcUlt) ok = info.srcKind === "ultimate";  // 部品 ev srcUlt：アルティメットの効果で（6期 BS24-056）
      if (ok && e.lifeIn) ok = e.lifeIn.includes(st.players[q].cores.life + (st.players[q].soul === "life" ? 1 : 0));  // 部品 ev lifeIn：減ってライフが N になった（6期 BS24-089）
      if (ok && e.byWho) ok = info.by != null && (e.byWho === "op" ? info.by !== q : info.by === q);  // 部品 ev byWho：自分／相手の効果で起きた（4期 void_core）
      if (ok && e.fxW6) ok = info.how === "effect";  // 9期 W6 ev fxW6：効果で起きた（BP比べではない。CB01-005「自分の効果でネクサスを破壊した時」）
      if (ok && e.byFxW8) ok = !!info.srcUid && info.by === info.owner;  // 部品 ev byFxW8：持ち主自身の効果で召喚された（9期 W8 CB04-031）
      if (ok && e.srcSelfW8) ok = !!info.src && info.src.uid === c.uid;  // 部品 ev srcSelfW8：このカードの効果で（9期 W8 CB04-052）  // 部品 ev byWho：自分／相手の効果で起きた（4期 void_core）
      if (ok && e.fromVoid) ok = !!info.fromVoid;  // ev fromVoid：ボイドからライフに置かれた（4期 BS17-014）
      if (ok && e.srcKinds) ok = e.srcKinds.includes(info.srcKind);  // 部品 ev srcKinds：その種類の効果で起きたとき（4期 untapped）
      if (ok && e.byMe && ev === "vanished") ok = info.by === q && info.how === "effect" && (!e.srcKinds || e.srcKinds.includes(info.srcKind));  // ev vanished の byMe：自分の（srcKinds の）効果で相手のスピリットが消滅した＝コアが0個になった（5期 BS20-017・BS21-068）
      if (ok && e.sole) ok = !!info.sole && info.how === "battle";  // 部品 ev sole：BP比べで相手のスピリットだけに破壊された（相手は破壊されていない。5期 BS19-091）
      if (ok && e.killerF) ok = !!info.killer && cardOk(st, q, info.killer, face(info.killer.no, info.killer.side), e.killerF, false);  // 部品 ev killerF：破壊したカード（自分の）が f に合う（5期 BS19-079）
      if (ok && e.srcF && ev !== "milled") ok = !!info.src && (e.srcKind === undefined || info.src.kind === e.srcKind) && (!e.srcMine || info.by === q) && cardOk(st, q, null, face(info.src.no, info.src.side), e.srcF);
      if (ok && e.byF) ok = !!info.blocker && cardOk(st, other(q), info.blocker, face(info.blocker.no, info.blocker.side), e.byF.bpLeSelf ? Object.assign({}, e.byF, {bpLeSelf: undefined, bpLt: undefined, bpMax: bp(st, q, info.card && st.players[q].field.includes(info.card) ? info.card : c) - (e.byF.bpLt ? 1 : 0)}) : e.byF, false);  // ブロックしたスピリットの条件（bpLeSelf：ブロックされたスピリットのBP以下。5期）
      if (ok && e.paid) ok = !!info.paid;  // コストを支払って使用した（3期 神星の大神殿系）
      if (ok && ev === "bp_up") ok = e.magic ? info.by === q && !!info.magicFace && cardOk(st, q, null, info.magicFace, e.mf || {}) && (!e.atkOnly || (!!st.battle && st.battle.attacker === c.uid)) : info.by === q && !!info.flash;
      if (ok && ev === "jinari") ok = (!e.ex || info.ex) && (!e.notSelfSrc || info.srcUid !== c.uid);
      if (ok && e.blockedOnly) ok = !!(st.battle && st.battle.blocker);
      if (ok && e.srcSelf9W3) ok = info.srcUid === c.uid;  // 9期 W3：このカードの効果で起きた（BS43-064）
      if (ok && e.loserUlt && e.subj === "mine") ok = !!info.loser && face(info.loser.no, info.loser.side).kind === "ultimate";  // 部品 ev loserUlt（subj mine）：BP比べで破壊した相手がアルティメット（BS27-070）
      if (ok && e.loseF) ok = !!st.lastBpKill && cardOk(st, other(info.owner), null, face(st.lastBpKill.lose.no, st.lastBpKill.lose.side), e.loseF);  // 部品 ev.loseF：BP比べで破壊した相手のスピリットが f に合う（4期「コスト3以下の相手のスピリットだけを破壊した時」）
      if (ok && f.diffNameSelf) ok = !!info.card && face(info.card.no, info.card.side).name !== fa.name;
      if (ok && e.firstZero) ok = !!info.firstZero;  // ターンで初めてBP0になった（5期）
      if (ok && e.nth) ok = !!(st.atk && st.atk[q] >= e.nth);
      if (ok && e.chain) ok = !!info.chain;  // ev chain：【連鎖】で起きた（BS23-033）
      if (ok && e.chainColor) ok = info.color === e.chainColor;  // ev chainColor：その色の【連鎖】が発揮した（BS23-027）
      if (ok && e.drawStepOnly) ok = !!info.drawStep;  // 部品 ev drew の drawStepOnly：ドローステップのドロー（BS28-069）
      if (ok && e.oracleOnly) ok = !!info.oracle;  // 10期 W1 ev oracleOnly：《神託》でトラッシュに置いたとき
        if (ok && e.srcColorW1) ok = (info.srcColor || "").includes(e.srcColorW1);  // 10期 W1 ev srcColorW1
        if (ok && e.effSrcF) ok = !!st.effSrc && !!st.effSrc.uid && (() => { try { const at = cardAt(st, st.effSrc.uid)[2]; return cardOk(st, q, at, face(at.no, at.side || "A"), e.effSrcF, true); } catch (x) { return false; } })();  // 10期 W1 ev effSrcF：起こした効果の元が f に合う
      if (ok && e.notDrawStep) ok = !info.drawStep;  // ドローステップ以外で
      if (ok && e.first) ok = !!(st.atk && st.atk[info.owner] === 1);  // そのターンの最初のアタック（2期 神鳴る霊峰）
      if (ok && e.how && (ev !== e.ev2 || ev === "vanished")) ok = e.how === "BP比べで" ? info.how === "battle" : info.by !== q && (e.how !== "相手の効果で" || info.how !== "battle");
      if (ok && e.srcKinds) ok = e.srcKinds.includes(info.srcKind);
      if (ok && e.srcColor) ok = (info.srcColor || "").includes(e.srcColor);
      if (ok && e.srcSpec) ok = !!info.srcNo && srcSpecOk(e.srcSpec, face(info.srcNo, info.srcSide || "A"));  // 効果の出どころ（effects.js openHandSrc）  // 部品 ev.srcColor：その色のカードの効果で（2期 蠢く地下墓地・朝焼け岬）
      if (ok && e.byOpOnly) ok = info.by !== q;
      if (ok && e.braveSelf) ok = !!info.src && !!info.src.bno && info.src.uid === c.uid;  // 部品 ev braveSelf（8期W3 SD34-008）：このスピリットの合体しているブレイヴの《合体時》効果で
      if (ok && e.maxTurn) { const k = `${q}:${c.uid}#mx${ab.id}`, u = st.used = st.used || {}, v = u[k] && u[k][0] === st.turn ? u[k][1] : 0; ok = v < e.maxTurn; if (ok) u[k] = [st.turn, v + 1]; }  // 部品 ev maxTurn（8期W3）：ターンにN回まで
      if (ok && e.soulWas) ok = !!info.soulWas;  // W5：ソウルコアが置かれていた
      if (ok && e.killerSelf) ok = !!info.killer && info.killer.uid === c.uid;  // W5：このカードが破壊した（BP比べ・効果）
      if (ok && e.byAccel) ok = !!(st.effSrc && st.effSrc.accel) && info.by === q;  // W6(8期) byAccel：自分の【アクセル】の効果で（BS37-016）
      if (ok && e.qidou) ok = !!info.qidou;  // W5：【起導】で発動したバースト
      if (ok && e.zeroCores) ok = !!info.zero;  // 部品 ev zeroCores：コアが0個になった（5期 P13-21）
      if (ok && e.byAtk) ok = !!info.atk;
      if (ok && e.atkTrigSoul) ok = !!info.atkTrig && st.players[info.by].soul === info.srcUid;  // 部品 ev atkTrigSoul：ソウルコアのある自分のスピリットの『アタック時』効果で（7期 BS31-096）
      if (ok && e.soulPaid) ok = !!info.soulPaid;  // 部品 ev soulPaid：ソウルコアを使ったコストの支払いで（7期 BS33-050）
      if (ok && e.selfAtk) ok = !!st.battle && st.battle.attacker === c.uid;  // 部品 ev selfAtk：このスピリットがアタックしている間（7期）
      if (ok && e.attacker) ok = !!st.battle && !!info.card && st.battle.attacker === info.card.uid;  // 部品 ev attacker：出来事のカードがアタックしている側（アタック終了時）
      if (ok && e.af) ok = !!info.atkCard && cardOk(st, other(q), info.atkCard, face(info.atkCard.no, info.atkCard.side), e.af, true);  // af：アタックしたスピリットの条件（5期）  // byAtk：スピリットのアタックによって（3期 蛇教徒の宮殿・生命司る大樹）
      if (ok && e.fxDraw) ok = !info.drawStep && info.by != null && st.step !== "draw";  // fxDraw：効果でドローした（3期 光導く巨塔）
      if (ok && ev === "battle_resolve") ok = !!info.card && face(info.card.no, info.card.side).kind !== "ultimate";  // バトル解決時：相手のスピリット（アルティメットは別。6期 SD23）
      if (ok && e.selfU) ok = !!info.card && info.card.uid === c.uid;  // このスピリットの Uトリガー（6期 BS30-056）
      if (ok && e.byEffect) ok = !!info.srcUid;  // 部品 ev.byEffect：効果で召喚された（7期 BS39-RV002）
      if (ok && e.srcSpW4) ok = srcSpiritW4(st, q, info.srcUid);  // 出来事の srcSpW4（9期 W4 BSC31-027）：info.srcUid（friend_summon では召喚したカード）がスピリット
      if (ok && e.kw) ok = info.kw === e.kw;  // 部品 ev.kw：そのキーワード効果で起きた（2期 天駆ける方舟）
      let nOver = null; if (ok && e.nosF) { nOver = (info.nos || []).filter(no => cardOk(st, q, null, face(no), e.nosF, true)).length; ok = nOver > 0; }  // 部品 ev.nosF：破棄したカードの中に f に合うものがあった（evN はその枚数。4期【粉砕】）
      if (ok) { const w = queueAbility(st, q, c, ab, EV_JA[ev], (info.card || info.atkCard) && (info.card || info.atkCard).uid); if (ev === "milled" && w && w.auto) w.auto.ctx.milled = (info.cards || []).slice(); if (w && w.auto && info.card && info.card.under) w.auto.ctx.evUnder = info.card.under.length; if (w && w.auto && (info.srcKind === "ultimate" || (info.killer && face(info.killer.no, info.killer.side || "A").kind === "ultimate"))) w.auto.ctx.evByUlt = true; if (w && w.auto && info.card && info.card.no) w.auto.ctx.evCost = face(info.card.no, info.card.side || "A").cost || 0; if (w && w.auto && info.srcUid) w.auto.ctx.evSrc = info.srcUid; if (w && w.auto && info.cards) w.auto.ctx.evCards = info.cards.slice(); if (w && w.auto && info.adds) w.auto.ctx.evAdds = info.adds; if (w && w.auto && info.uTr) w.auto.ctx.uTr = info.uTr; if (w && w.auto && ev === "utrig" && info.uHits) w.auto.ctx.uHits = info.uHits; if (w && w.auto && (nOver ?? info.n) != null) w.auto.ctx.evN = nOver ?? info.n; if (w && w.auto && info.face) w.auto.ctx.evCost = info.face.cost; if (w && w.auto && ev === "milled" && info.cards) w.auto.ctx.milled = info.cards.slice(); }  // milled：破棄されたカード（tsel fromMilled 用。4期 BS16-039）  // evCost：使用したマジックのコスト  // 積まなかったとき（pre が整わない・ターン1回）は何もしない（2期 天使長ファニムが回復状態のとき相手の召喚で落ちていた）
    }
  }
  let oneOfW4 = null;
  for (const q of [st.active, other(st.active)]) for (const [zone, c] of st.players[q].trash.map(c => ["trash", c]).concat(st.players[q].hand.map(c => ["hand", c]), ev === "hand_discarded" && info.owner === q && info.card && st.players[q].trash.includes(info.card) ? [["hand", info.card]] : [])) {  // hand_discarded：破棄されてトラッシュに移ったこのカードの「手札から破棄されたとき」も見る（4期 BS14-040）  // 「トラッシュ／手札のこのカードは、〜時」（手札は2期 猫娘アニー）
    for (const ab of face(c.no, c.side || "A").abilities) {
      if (ab.kind !== "event" || (ab.zone !== zone && !(ab.zones || []).includes(zone)) || (ab.ev.ev !== ev && ab.ev.ev2 !== ev) || !periodOk(st, q, c, ab.period)) continue;  // zones：手札/トラッシュのどちらでも（7期 BS38-036）
      if ((zone === "trash" && (trashLockFor(st, q, c).length || isSpK(face(c.no, c.side || "A").kind) && ruleFlags(st, q, "trashSpiritLock").length)) || handTrashMuted(st, q, c, zone)) continue;  // 部品 trashLock：トラッシュのカードの効果は使えない（4期 PX19）
      if (ab.temotoOnly && !c.temoto) continue;  // 9期 W3：手元にあるときだけ（BS43-X06）  // 部品 trashLock：トラッシュのカードの効果は使えない（4期 PX19）
      const e = ab.ev;
      let ok = e.subj === "opsp2" ? info.owner !== q && info.by === q && !!info.effect && !!info.card && isSpK(face(info.card.no, info.card.side).kind) : e.subj === "me" ? info.owner === q
        : e.subj === "mine" ? info.owner === q && !!info.card && cardOk(st, q, info.card, face(info.card.no, info.card.side), e.f || {}, !st.players[q].field.includes(info.card)) && destroyedKindOk(ev, info, e.f || {})
        : e.subj === "opp" ? info.owner !== q
        : e.subj === "opFW2" ? info.owner !== q && !!info.card && cardOk(st, info.owner, info.card, face(info.card.no, info.card.side || "A"), e.f || {}, true)  // 9期 W2：手札/トラッシュのカードの出来事で、相手の f に合うカード（BS42-069「相手が系統：「神銃」を持たないブレイヴを召喚したとき」）
        : e.subj === "myMill" ? info.by === q && info.owner !== q && (info.cards || []).some(u => { try { return !e.cardsF || cardOk(st, q, null, face(cardAt(st, u)[2].no), e.cardsF, true); } catch (er) { return false; } }) : e.subj === "uGuardMe" ? info.by === q && !info.hit : e.subj === "self" ? !!info.card && info.card.uid === c.uid : e.subj === "selfMilled" ? (info.cards || []).includes(c.uid) : false;  // selfMilled：破棄されたのがこのカード（3期 ミノガメン）  // 「〜自分のスピリットが破壊された時」（リバースサンダー）／self：このカード自身（2期 忍者サルトベ）
      if (ok && e.byOp) ok = info.by !== q;
      if (ok && e.byEffect) ok = !!info.srcUid;
      if (ok && e.srcName) ok = info.srcName === e.srcName;
      if (ok && e.srcColor) ok = (info.srcColor || "").includes(e.srcColor);
      if (ok && e.srcSpec) ok = !!info.srcNo && srcSpecOk(e.srcSpec, face(info.srcNo, info.srcSide || "A"));  // 効果の出どころ（effects.js openHandSrc）  // その色の効果で（10期 W2）  // 部品 ev srcName：その名前のカードの効果で（7期 BS50-001 milled_own）
      if (ok && e.subj === "opp" && e.f && Object.keys(e.f).length) ok = !!info.card && cardOk(st, info.owner, info.card, face(info.card.no, info.card.side || "A"), e.f, true);  // 9期 W1：手札・トラッシュの出来事 subj opp の絞り f（BS41-069 freeNoBurstW5）
      if (ok && e.subj === "me" && e.f && Object.keys(e.f).length && info.face) ok = cardOk(st, q, null, info.face, e.f, true);  // 7期 BS38-030「自分の白のバースト発動後」
      if (ok && e.hit) ok = !!info.hit;  // 6期：Uトリガーがヒットした
      if (ok && e.attacker) ok = !!st.battle && !!info.card && st.battle.attacker === info.card.uid;
      if (ok && e.srcKinds) ok = e.srcKinds.includes(info.srcKind);
      if (ok && e.how) ok = e.how === "BP比べで" ? info.how === "battle" : info.by !== q && (e.how !== "相手の効果で" || info.how !== "battle");
      if (ok && e.drawStepOnly) ok = !!info.drawStep;
      if (ok && e.sumN) { const w0 = (st.pend || []).find(x => x.auto && x.auto.src === c.uid && x.auto.ab === ab.id); if (w0) { w0.auto.ctx.evN = (w0.auto.ctx.evN || 0) + (info.n || 0); ok = false; } }  // W5 ev.sumN：同じ効果で何度も増えた分をまとめて数える
      if (ok && e.effSrcF) ok = (() => { try { if (info.by !== q || info.how !== "effect" || !st.effSrc) return false; const at = cardAt(st, st.effSrc.uid); return at[0] === q && isSpK(face(at[2].no, at[2].side || "A").kind) && cardOk(st, q, at[2], face(at[2].no, at[2].side || "A"), e.effSrcF, true); } catch (er) { return false; } })();  // 8期 BS38-016：〜を持つ自分のスピリットの効果で
      if (ok && e.byOpSpirit) ok = info.by !== q && (info.how === "battle" || info.srcKind === "spirit");  // 部品 ev byOpSpirit：相手のスピリットに破壊された（7期 BSC23-CP02）
      if (ok && e.paidSummon) ok = !info.srcUid || !!(info.card && info.card.paidFxW4);  // 手札/トラッシュの出来事でも（9期 W4 BSC31-017）
      if (ok && e.oneOfW4) { const key = q + ":" + face(c.no, c.side || "A").name; if ((oneOfW4 = oneOfW4 || new Set()).has(key)) ok = false; else oneOfW4.add(key); }  // 部品 ev oneOfW4（9期 W4 BSC31-X03）：「この効果は重複しない」＝同じ名前のカードが何枚あっても1回の出来事で1枚だけ
      if (ok && e.bySpW8) ok = info.by !== q && (info.atk ? !!info.atkCard && face(info.atkCard.no, info.atkCard.side || "A").kind === "spirit" : (info.srcKind || (st.effSrc && st.effSrc.kind)) === "spirit");  // 部品 ev bySpW8：相手のスピリット（のアタックか効果）によって（9期 W8 CB04-016）  // 部品 ev byOpSpirit：相手のスピリットに破壊された（7期 BSC23-CP02）
      if (ok) { const w = queueAbility(st, q, c, ab, EV_JA[ev], info.card && info.card.uid); if (w && w.auto && info.n != null) w.auto.ctx.evN = info.n; if (w && w.auto && e.byOpSpirit) w.auto.ctx.evKiller = info.killer ? info.killer.uid : st.battle && info.card ? (st.battle.attacker === info.card.uid ? st.battle.blocker : st.battle.attacker) : null; if (w && w.auto && info.card && info.card.under) w.auto.ctx.evUnder = info.card.under.length; if (w && w.auto && (info.srcKind === "ultimate" || (info.killer && face(info.killer.no, info.killer.side || "A").kind === "ultimate"))) w.auto.ctx.evByUlt = true; if (w && w.auto && info.card && info.card.no) w.auto.ctx.evCost = face(info.card.no, info.card.side || "A").cost || 0; if (w && w.auto && info.srcUid) w.auto.ctx.evSrc = info.srcUid; if (w && w.auto && info.cards) w.auto.ctx.evCards = info.cards.slice(); if (w && w.auto && ev === "utrig" && zone === "hand") { w.auto.uCounter = true; w.auto.ctx.uHits = info.uHits || []; w.auto.ctx.uTr = (info.cards || []).filter(u => { const h = st.players[q].trash.find(x => x.uid === u); return h && (info.uHits || []).some(y => y.no === h.no); }); } }  // uCounter：【トリガーカウンター】（engine utrig が先に処理する）
    }
  }
  fireBurst(st, ev, info);
}
// 【バースト】（4期。2026-12-12）：セットしているバーストの条件（effects.js BURST_EV）の出来事が起きたら、ほかに処理待ちの効果の後に積む（manual-eternal「バースト効果の発揮」）。
// 発動するかは持ち主が選ぶ（may）。発動したら表にして本文を処理し、終わったらトラッシュへ（召喚されていなければ。nextWindow）。相手の効果で「バーストを発動できない」ときは積まない
function fireBurst(st, ev, info) {
  for (const q of [st.active, other(st.active)]) {
    const pl = st.players[q], c0 = pl.burst;
    if (c0 && (c0.open || c0.queued)) continue;
    const hb = ruleFlags(st, q, "burstFromHand"), hands = (hb.length && !(pl.burst && pl.burst.open) ? pl.hand.filter(h => !h.queued && hb.some(r => [...(r.v || "")].some(ch => (face(h.no, h.side || "A").attributes || "").includes(ch)))) : []).concat(pl.burst && pl.burst.open ? [] : pl.hand.filter(h => !h.queued && (face(h.no, h.side || "A").abilities || []).some(a => (a.steps || []).some(t => t.k === "handBurstSelfW1" && pl.trash.some(x => face(x.no, x.side || "A").attributes === t.v)))));  // 10期 W1 handBurstSelfW1（BS45-055）  // 決まり burstFromHand（6期 BS28-054 ほか）：v の色の手札のカードも、バースト条件を満たしたら手札から発動できる
    if (!c0 && !hands.length) continue;
    const bnbW1 = !!c0 && burstNoBanW1(c0);  // 9期 W1 部品 burstNoBanW1：セットしているこのバーストは相手の「バーストを発動できない」効果を受けない（BS40-022）
    let blocked = !bnbW1 && !!(ruleFlags(st, q, "noBurst").some(r => (!r.c || condOk(st, r.p || other(q), r.c)) && (!r.f || (c0 && cardOk(st, q, null, face(c0.no, c0.side || "A"), r.f, true)))) || (st.battle && st.battle.noBurst === q));  // noBurst の f：その条件のバーストだけ（7期 BS35-066）
    if (!blocked && !bnbW1 && st.battle && !st.battle.ended && (st.turnRules || []).some(r => r.turn === st.turn && r.k === "noBurstAtk" && r.p === other(q) && (() => { try { const at = cardAt(st, st.battle.attacker); return at[0] === r.p && at[1] === "field" && cardOk(st, r.p, at[2], face(at[2].no, at[2].side), r.f || {}, true); } catch (e) { return false; } })())) blocked = true;  // turnRule noBurstAtk（5期 BS19-104）：このターン中、f に合う自分のスピリットがアタックするとき、相手はバーストを発動できない
    let found = false;
    const uh = (st.uHandUsed || {})[q] === st.turn;  // 【Ｕハンド】はターンに1回（推定：持ち主ごとに数える）。相手の「バーストを発動できない」効果を受けない
    for (const c of (c0 && !blocked ? [c0] : []).concat(uh ? [] : hands)) {
      if (ruleFlags(st, q, "burstFieldColor").length) { const cols = new Set(fieldSymbols(st, q).flatMap(([sy]) => [...sy].filter(ch => COLORS.includes(ch)))); if (![...(face(c.no, c.side || "A").attributes || "")].some(ch => cols.has(ch))) continue; }  // 決まり burstFieldColor（5期 BS20-X06）：自分のフィールドにあるシンボルと同じ色のバーストしか発動できない
      const imW1 = c === c0 && bnbW1;  // 9期 W1 burstNoBanW1
      if (!imW1 && ruleFlags(st, q, "noBurstColor").some(r => [...(r.v || "")].some(ch => (face(c.no, c.side || "A").attributes || "").includes(ch)))) continue;  // 決まり noBurstColor（5期）：v の色のバーストを発動できない  // battleRule noBurst：このバトル中、相手はバーストを発動できない（4期）
      if (ruleFlags(st, q, "burstPay").length) { const bc0 = face(c.no, c.side || "A").cost || 0; if (st.players[q].cores.reserve < bc0) continue; st.players[q].cores.reserve -= bc0; st.players[q].cores.trash += bc0; log(st, q, `相手の効果で、バーストのコスト${bc0}を支払って発動`); }  // 決まり burstPay（5期）：バーストを発動するとき、そのカードのコストを支払わなければ発動できない
      for (const ab of face(c.no, c.side || "A").abilities) {
        const alias = ab.kind === "event" && ab.zone === "burst" && ab.ev.ev !== ev && ruleFlags(st, q, "burstAlias").some(r => (r.from === ab.ev.ev || r.from === "*") && r.to === ev && (!r.color || (face(c.no, c.side || "A").attributes || "").includes(r.color)) && (r.to === "attack" ? info.owner !== q : info.owner === q) && (!r.byOp || (info.by != null && info.by !== q && !!info.card && isSpK(face(info.card.no, info.card.side || "A").kind))));  // from "*"：どのバースト条件のカードでも（W6 BSC20-X03）  // 部品 burstAlias（常時 tgt rule）：バースト条件が from の自分のバーストは、to（自分の出来事）でも発動できる（4期 BS15-069）
        if (ab.kind !== "event" || ab.zone !== "burst" || (ab.ev.ev !== ev && ab.ev.ev2 !== ev && !alias)) continue;
        if (!imW1 && ruleFlags(st, q, "noBurstCond").some(r => r.v === ab.burst && (r.killBpMax == null || (info.bp != null && info.bp <= r.killBpMax)))) continue;  // killBpMax：BP N以下のスピリットの破壊でだけ（6期 BS24-003）
        if (info.card && info.card.noBurstEarly && info.owner !== q && ["summoned", "summon_trig_done", "kourin", "brave_summoned"].includes(ev)) continue;  // 先行実装：この効果で召喚した札では相手のバーストは発動しない（BS49-024）
        if (st.tmpNoBurstOwn === q) continue;  // 部品 life の noBurst：「この効果で自分のバーストは発動できない」（7期）
        if (!imW1 && st.tmpNoBurstCond && st.tmpNoBurstCond.p === q && st.tmpNoBurstCond.v === ab.burst) continue;  // 部品 act destroy の noBurstCond：この効果の破壊では、相手は v のバーストを発動できない（6期 BS24-099）
        if (!imW1 && costBanNexus(st, q, face(c.no, c.side || "A").cost, "burst")) continue;
        if (!imW1 && ruleFlags(st, q, "noBurstCost").some(r => r.v === face(c.no, c.side || "A").cost)) continue;  // 決まり noBurstCost（4期 BS17-084）：コスト v のバーストの効果を発揮できない  // 決まり noBurstCond（4期 BS18-022）：バースト条件が v のバーストを発動できない
        const e = ab.ev;
        let ok = e.subj === "me" ? info.owner === q : e.subj === "op" ? info.owner !== q : false;
        if (ok && e.subj === "me" && ev === "destroyed_any") ok = false;
        const kd = info.card && face(info.card.no, info.card.side).kind, kOk = e.ult ? kd === "ultimate" : isSpK(kd) || (!!e.spu && kd === "ultimate");  // 6期：⟦両⟧（e.spu）はアルティメットも・⟦極⟧（e.ult）はアルティメットだけ
        if (e.subj === "mine") ok = info.owner === q && !!info.card && kOk && info.by != null && info.by !== q;
        if (ok && ev === "attack" && info.card) ok = kOk;  // 相手による（BP比べの破壊も含む。manual-eternal）
        if (alias) ok = true;
        if (ok && ev === "summon_trig_done") ok = !!info.card && (e.braveToo || (face(info.card.no, info.card.side || "A").kind === "spirit" && !face(info.card.no, info.card.side || "A").brave));  // 『このスピリットの召喚時』：ブレイヴの召喚時は含めない（推定）
        if (ok && e.byEffect) ok = !!info.srcUid;  // 8期W3 BS39-009：効果で召喚されたときだけ
        if (!ok) continue;
        const w = queueAbility(st, q, c, ab, "バースト", info.card && info.card.uid); found = true;
        if (alias && w && w.auto) for (const r of ruleFlags(st, q, "burstAlias")) if (r.lifeAs && r.to === ev && face(c.no, c.side || "A").name === r.lifeAs.name) w.auto.ctx.lifeAs = r.lifeAs.v;  // burstAlias の lifeAs（8期 BS38-CP06）
        if (w && w.auto) { w.auto.burst = c.uid; w.burstLast = true; c.queued = true; if (c !== c0) { w.auto.handBurst = true; if (w.auto.ctx) w.auto.ctx.handBurst = true; (st.uHandUsed = st.uHandUsed || {})[q] = st.turn; } if (info.n != null && w.auto.ctx) w.auto.ctx.evN = info.n; (st.burstEv = st.burstEv || {})[q] = {ev, card: info.card ? {uid: info.card.uid, no: info.card.no, side: info.card.side || "A", bp: info.bp != null ? info.bp : null} : null}; }
        break;
      }
      if (found) break;
    }
  }
}
const FX_JA = {noUntapGameW2: "回復できない", noAttack: "アタックできない", noBlock: "ブロックできない", unblockable: "ブロックされない", blockTapped: "疲労状態でもブロックできる",
  noBpDestroy: "BP比べで破壊されない", noFxDestroy: "効果で破壊されない", noOpMagic: "相手のマジックの効果では指定されない", mustAttack: "可能ならアタックしなければならない",
  noLife: "このスピリットのアタックでは相手のライフは減らない", sym: "シンボル追加：", symSet: "シンボル：", symDup: "同じ色のシンボルを追加", lvAs: "Lv扱い：", symLose: "シンボルを失う", asSpirit: "スピリットとして扱う", blockAtAttack: "アタック時にブロック時効果", grant: "効果を与えられた"};
// あとで起きる効果（「このターン中、それがBP比べで…破壊した時」「このバトル終了時、それを破壊する」）
function fireDelayed(st, ev, uid, by) {
  for (const d of (st.delayed || []).slice()) {
    if (d.ev !== ev || ((ev === "bp_win" || ev === "bp_lose" || ev === "life_hit" || ev === "blocked" || ev === "unblocked") && d.uid !== uid)) continue;
    if (ev === "unblocked") st.delayed = st.delayed.filter(x => x !== d);
    if (ev === "blocked") { if (d.byF && !(by && cardOk(st, other(d.p), by, face(by.no, by.side), d.byF))) continue; st.delayed = st.delayed.filter(x => x !== d); }  // byF：ブロックしたものの条件（スピリットなら f {}・アルティメットは入らない）
    if (ev === "battle_end" || ev === "end_step") st.delayed = st.delayed.filter(x => x !== d);
    if (d.once) st.delayed = st.delayed.filter(x => x !== d);  // 部品 delay の once：一度発揮したら消える（「ターンに1回、〜したら」。BS28-X06）
    if (ev === "end_step" && !d.free) { try { if (cardAt(st, d.uid)[1] !== "field") continue; } catch (e) { continue; } }  // 場を離れていれば何もしない
    const nm = face(d.no, d.side).name;
    (st.pend = st.pend || []).push({player: d.p, reason: `${nm}：あとで起きる効果`,
      auto: {src: d.uid, no: d.no, side: d.side, inline: {steps: d.steps, text: "（" + nm + " の効果の続き）"}, pc: 0, ctx: {sel: [d.uid], did: true, open: []},
        fxLater: {uid: d.srcUid || d.uid, text: d.srcText || d.text, kw: d.srcKw || ""}}});  // 画面：発揮するこのときにカットイン
  }
}
// バーストの処理が終わった：発動していて、まだバーストの場所にあればトラッシュへ（召喚したものは場にある）。発動しなかったらセットしたまま
function canPayBurst(st, p, A) {
  const pl = st.players[p], cost = payCost(st, p, A.no, A.side)[0];
  return reserveAvail(pl) + fieldCoreAvail(pl) >= cost;
}
function burstOnCount(st, q) {  // 部品 burstOnCount（7期 BS52-010 ほか）：「セットしているこのカードは、自分のカウントが増えたときN以上なら、バースト条件を無視して発動できる」
  const b = st.players[q].burst; if (!b || b.open || b.queued) return;
  const fb = face(b.no, b.side || "A"), fl = (fb.abilities || []).flatMap(ab => ab.zone === "burst" && ab.kind === "static" ? (ab.steps || []) : []).find(t => t.k === "burstOnCount");
  if (!fl || (st.players[q].count || 0) < (fl.v || 0)) return;
  const bab = fb.abilities.find(ab => ab.kind === "event" && ab.zone === "burst"); const w = bab && queueAbility(st, q, b, bab, "バースト", null);
  if (w && w.auto) { w.auto.burst = b.uid; w.burstLast = true; b.queued = true; log(st, q, `カウントが${fl.v}以上になったので、バースト ${fb.name} を条件を無視して発動できる`); }
}
function burstDone(st, p, uid) {
  const pl = st.players[p];
  if (pl.burst && pl.burst.uid === uid) {
    delete pl.burst.queued;
    if (pl.burst.breakPend && !pl.burst.open) { const c = pl.burst; delete c.breakPend; moveCard(st, uid, "trash"); log(st, p, `${face(c.no).name}：発動しなかったので破棄`); fx(st, "move", p, [c], {from: "burst", to: "trash"}); return; }  // burstOnBreak
    if (pl.burst.open && pl.burst.stayW4) { const c = pl.burst; delete c.stayW4; delete c.open; pl.burst = null; (pl.stay = pl.stay || []).push(c); log(st, p, `${face(c.no).name}：バーストの後、自分のフィールドに置いた`); fx(st, "move", p, [c], {from: "burst", to: "field"}); if (isSongFc(c)) fireEvent(st, "songPlacedW4", {owner: p, by: p, face: face(c.no, c.side || "A")}); }  // magicField（バースト。9期 W4）
    else if (pl.burst.open) { const c = pl.burst; moveCard(st, uid, "trash"); log(st, p, `${face(c.no).name}：バースト → トラッシュ`); fx(st, "move", p, [c], {from: "burst", to: "trash"}); }
  }
  { const h = pl.hand.find(x => x.uid === uid); if (h) delete h.queued; }  // 手札から発動しなかった（burstFromHand）
  if (pl.burstStash && (!pl.burst || pl.burst.uid !== uid)) { if (!pl.burst) pl.burst = pl.burstStash; delete pl.burstStash; }  // セットしていたバーストを戻す
  const be = st.burstEv && st.burstEv[p], opened = (st.burstOpened || {})[p] === uid;
  if (st.burstEv) delete st.burstEv[p];
  if (opened) { delete st.burstOpened[p]; let c = null; try { c = cardAt(st, uid)[2]; } catch (e) {} if (c) { st.lastBurst = {p, uid, no: c.no, ev: be ? be.ev : null, turn: st.turn}; const qd = st.qidouUid === uid; delete st.qidouUid; fireEvent(st, "burst_done", {owner: p, qidou: qd, card: c, face: face(c.no, c.side || "A"), by: p}); } }  // 部品 ev burst_done：『自分のバースト発動後』（4期。発動して効果の処理が終わった後）
}
function flushPend(st, front = false) {
  st.flushSeqW6 = (st.flushSeqW6 || 0) + 1;  // 9期 W6：積み上げの区切り（同時に起きた出来事の見分け）
  const w0 = st.pend || [], w = w0.filter(x => !x.burstLast).concat(w0.filter(x => x.burstLast)); st.pend = [];
  if (front && st.windows.length) st.windows.splice(1, 0, ...w); else st.windows.push(...w);
}
// 部品 underSave（5期 BS19-X02）：相手によって破壊される／手札かデッキに戻るとき、下のカード1枚を破棄することで、回復状態でフィールドに残る（推定：使えるときは自動）
function underSaveUse(st, q, fc) {
  if (!fc.under || !fc.under.length || !hasState(st, q, fc, "underSave")) return false;
  st.players[q].trash.push(fc.under.shift()); fc.state = "up"; log(st, q, `${cnameFc(fc)}：下のカード1枚を破棄して、回復状態でフィールドに残った`); return true;
}
// 部品 stayRule（6期 手動→自動。2026-12-20）：「〜は、相手の効果で消滅する／破壊される（BP比べで相手のアルティメットに破壊される）とき、〈代償〉ことで▷（回復／疲労／同じ）状態でフィールドに残る」
// flag k stayRule（tgt self／all）の v：{from: ["destroy","vanish"], via: "fx"|"bp"|"any", byU: "notUlt"|"ult"|"unfused", state: "up"|"tapped"|"same", once, cost: {k, n, f}}
// 代償 k：reserveToSelf（リザーブのコアを必要な数だけそのスピリットに）・lifeToSelf・selfCoreToTrash・voidToSelf・millOp（相手のデッキを n 枚破棄）・braveToHand・trashToHand（f の自分のトラッシュのカードすべてを手札に）・destroySrc（この効果を持つスピリットを破壊）。払えるときは自動で払う（推定：「できる」も自動）
function staySave(st, q, fc, how, via) {
  const fa = face(fc.no, fc.side); if (!isSpK(fa.kind)) return false;
  const pl = st.players[q], srcKind = st.effSrc ? st.effSrc.kind : null;
  for (const c of pl.field.concat([null])) for (const [s] of c ? staticActive(st, q, c) : (st.turnRules || []).filter(r => r.turn === st.turn && r.k === "stayRule" && ruleWho(r, q)).map(r => [Object.assign({op: "flag"}, r)])) {  // c が null＝このターン中の決まり（turnRules。6期 BS27-X05）
    if (s.op !== "flag" || s.k !== "stayRule" || !s.v) continue;
    if (s.v.notBattleEarly && st.battle && (st.battle.attacker === fc.uid || st.battle.blocker === fc.uid)) continue;
    if (s.tgt === "self" ? c !== fc : !(s.tgt === "all" && cardOk(st, q, fc, fa, s.f || {}, true))) continue;
    const v = s.v;
    if ((v.from || ["destroy", "vanish"]).indexOf(how) < 0) continue;
    if (v.season && !condOk(st, q, Object.assign({t: "season"}, v.season), fc.uid)) continue;  // W6(8期) stayRule の season
    if (v.once && fc.stayUsed === st.turn) continue;
    if (v.maxW10 && fc.stayTurnW10 === st.turn && fc.stayCntW10 >= v.maxW10) continue;  // 10期 W3 maxW10：ターンに v 回まで（CB06-019）
    const evKeyW8 = (v.oneW8 || (v.cost || {}).k === "handDiscardW8") && c ? stayEvKeyW8(st, c) : null;  // 9期 W8：同じ効果で同時に破壊されたもの（推定：同じ効果の同じ手順）
    if (v.oneW8 && evKeyW8 && c.stayOneW8 === evKeyW8) continue;  // oneW8：同時に破壊された中の1体だけ（Q&A CB04-021）
    const vv = v.via || "any", fxOk = st.effBy != null && st.effBy !== q;
    if (via === "fx" && (vv === "bp" || !fxOk)) continue;
    if (via === "bp" && vv === "fx") continue;
    // 破壊したもの（効果の持ち主カード・BP比べの相手）が条件に合うか
    let foe = null; try { if (via === "bp" && st.battle) { const u = st.battle.attacker === fc.uid ? st.battle.blocker : st.battle.attacker; foe = u && cardAt(st, u)[2]; } else if (via === "fx" && st.effSrc && st.effSrc.uid) { const at = cardAt(st, st.effSrc.uid); foe = at && at[2]; } } catch (er) { foe = null; }
    const fk = via === "fx" ? srcKind : foe ? face(foe.no, foe.side || "A").kind : null;
    if (v.byU === "notUlt" && fk === "ultimate") continue;
    if (v.byU === "ult" && fk !== "ultimate") continue;
    if (v.byU === "unfused" && (!foe || foe.brv || !(fk === "spirit" || fk === "ultimate" || fk === "token"))) continue;
    if (v.byFoeF && !(foe && cardOk(st, other(q), foe, face(foe.no, foe.side || "A"), v.byFoeF, true))) continue;
    const need = Math.max(1, lv1Cost(fc) + lvCostPlus(st, q, fc) - totalCores(st, q, fc)), co = v.cost || {};
    if (how === "vanish" && co.k !== "reserveToSelf" && co.k !== "lifeNeedW7" && (co.n || 1) < need) continue;  // 払っても消滅のままなら使わない
    let paid = false;
    switch (co.k) {
      case "none": paid = true; break;
      case "drawDiscardW1": {  // 10期 W1 stayRule cost drawDiscardW1：1枚ドローして手札1枚を破棄し、破棄したカードの名前に nameHas があれば残る（BS46-X08。推定：名前の合うカードを優先して自動で破棄）
        draw(st, q, 1); const hs = pl.hand.filter(x => !x.temoto), h = hs.find(x => face(x.no).name.includes(co.nameHas)) || hs.sort((a, b) => (face(a.no).cost || 0) - (face(b.no).cost || 0))[0];
        if (h) { pl.hand = pl.hand.filter(x => x !== h); pl.trash.push(h); log(st, q, `手札の ${face(h.no).name} を破棄した`); paid = face(h.no).name.includes(co.nameHas); }
        break; }
      case "trashNsEarly": { const have = pl.cores.trash; if (have >= 1) { pl.cores.trash--; fc.cores += 1; paid = true; log(st, q, `トラッシュのコア1個を ${cnameFc(fc)} に置いた`); } break; }
      case "summonPayW1": {  // 10期 W1 stayRule cost summonPayW1：手札の f のスピリットを n コスト支払って召喚することで、このカードにコア1個を置いて残る（BS45-X04。推定：払えるときは自動で、コストの低いもの）
        const h = pl.hand.filter(x => !x.temoto && isSpK(face(x.no, x.side || "A").kind) && cardOk(st, q, null, face(x.no, x.side || "A"), co.f || {}, true)).sort((a, b) => face(a.no).cost - face(b.no).cost)[0];
        if (h && pl.cores.reserve >= co.n + lv1Cost(h) && !summonCapped(st, q)) { pl.cores.reserve -= co.n; pl.cores.trash += co.n; fc.cores++; paid = true; log(st, q, `手札の ${face(h.no).name} を召喚することで、${cnameFc(fc)} はコア1個を置いて残る`); (st.pend = st.pend || []).push({player: q, reason: `${face(h.no).name} を召喚`, auto: {src: h.uid, no: h.no, side: h.side || "A", inline: {steps: [{op: "selSrc"}, {op: "summon", tgt: "sel", how: "召喚", free: true}], text: "召喚する"}, pc: 0, ctx: {sel: [], did: true, open: []}}}); }
        break; }
      case "reserveToSelf": { const k = how === "vanish" ? need : (co.n || 1); if (pl.cores.reserve >= k) { pl.cores.reserve -= k; fc.cores += k; paid = true; log(st, q, `リザーブのコア${k}個を ${cnameFc(fc)} に置いた`); } break; }
      case "lifeNeedW7": { const k = how === "vanish" ? need : 1; if (pl.cores.life >= k + (co.keep || 0)) { pl.cores.life -= k; fc.cores += k; paid = true; log(st, q, `ライフのコア${k}個を ${cnameFc(fc)} に置いた`); ruleProcess(st); } break; }  // 9期 W7（CB02-X06）：残るのに要る最小の数だけライフのコアを置く（破壊・手札/デッキに戻る：1個、消滅：Lv1を保つ数。keep：ライフに残す数）
      case "lifeToSelf": { const k = co.n || 1; if (pl.cores.life >= k + (co.keep || 0)) { pl.cores.life -= k; fc.cores += k; paid = true; log(st, q, `ライフのコア${k}個を ${cnameFc(fc)} に置いた`); ruleProcess(st); } break; }
      case "selfCoreToTrash": { const k = co.n || 1; if (fc.cores >= k) { fc.cores -= k; pl.cores.trash += k; paid = true; log(st, q, `${cnameFc(fc)} のコア${k}個をトラッシュに置いた`); } break; }
      case "voidToSelf": { const k = co.n || 1; fc.cores += k; paid = true; log(st, q, `ボイドからコア${k}個を ${cnameFc(fc)} に置いた`); break; }
      case "millOp": { const op = st.players[other(q)], k = co.n || 1; if (op.deck.length >= k) { const top = op.deck.splice(0, k); op.trash.push(...top); paid = true; log(st, other(q), `デッキの上から${k}枚を破棄`); fx(st, "mill", other(q), top); millFireW1(st, other(q), top, q); } break; }
      case "braveToHand": { const b = fc.brv; if (b) { pl.hand.push({uid: b.uid, no: b.no, side: b.side || "A"}); delete fc.brv; bravePromote(fc); stripTwin(st, b.uid); paid = true; log(st, q, `${cnameFc(fc)} のブレイヴ ${face(b.no, b.side || "A").name} を手札に戻した`); } break; }
      case "trashToHand": { const g = pl.trash.filter(x => cardOk(st, q, null, face(x.no, x.side || "A"), co.f || {}, true)); if (g.length) { pl.trash = pl.trash.filter(x => !g.includes(x)); pl.hand.push(...g); paid = true; log(st, q, `トラッシュのカード${g.length}枚を手札に戻した`); } break; }
      case "opCoreToTrash": { const oq = other(q), op = st.players[oq]; if (op.cores.reserve > 0) { op.cores.reserve--; op.cores.trash++; paid = true; log(st, oq, "リザーブのコア1個をトラッシュに置いた"); } else { const h = op.field.filter(x => isSpK(face(x.no, x.side).kind) && x.cores > 0).sort((a, b) => b.cores - a.cores)[0]; if (h) { h.cores--; op.cores.trash++; paid = true; log(st, oq, `${cnameFc(h)} のコア1個をトラッシュに置いた`); } } break; }  // W6(8期)（BS37-016）。リザーブ優先・無ければコアの多いスピリットから（推定）
      case "millOpSpirit": { const op = st.players[other(q)]; if (op.deck.length) { const top = op.deck.splice(0, 1); op.trash.push(...top); log(st, other(q), `デッキの上から1枚（${face(top[0].no).name}）を破棄`); fx(st, "mill", other(q), top); paid = isSpK(face(top[0].no).kind); } break; }  // W6(8期)（P16-06）：破棄したのがスピリットカードのときだけ残る
      case "pay": { const k = co.n || 1; if (pl.cores.reserve >= k) { pl.cores.reserve -= k; pl.cores.trash += k; paid = true; log(st, q, `${k}コスト支払った`); } break; }  // 8期W3（BS39-021）
      case "discardHand": { const key = `${st.turn}:${st.effSrc && st.effSrc.uid}:${c && c.uid}`;  // 部品 stayRule cost discardHand（8期W4 BS36-067）：手札1枚の破棄で、同じ効果で破壊される全部が残る（推定：破棄はコストの低いカードから自動で）
        if (st.stayPaidKey === key) paid = true; else if (pl.hand.length) { const x = pl.hand.slice().sort((u, v) => (face(u.no, u.side || "A").cost || 0) - (face(v.no, v.side || "A").cost || 0))[0]; pl.hand = pl.hand.filter(y => y !== x); pl.trash.push(x); log(st, q, `手札の ${face(x.no, x.side || "A").name} を破棄`); fx(st, "discard", q, [x], {hand: true}); st.stayPaidKey = key; paid = true; } break; }
      case "kouOut": { if ((fc.kou || []).length) { const k = fc.kou.shift(); if (!fc.kou.length) delete fc.kou; (co.to === "hand" ? pl.hand : pl.trash).push(k); paid = true; log(st, q, `${cnameFc(fc)} の煌臨元カード ${face(k.no, k.side || "A").name} を${co.to === "hand" ? "手札に戻した" : "破棄した"}`); } break; }  // 9期 担当 K（SD37-007）：煌臨元カード1枚を破棄（推定：選ぶ間が無いので一番下のカード）
      case "srcCoresToItW4": { const k = co.n || 1; if (c && c !== fc && st.players[q].field.includes(c) && (c.cores || 0) >= k) { c.cores -= k; fc.cores += k; paid = true; log(st, q, `${cnameFc(c)} のコア${k}個を ${cnameFc(fc)} に置いた`); } break; }  // 10期 W4：この効果のカードのコア n 個を残すスピリットに置く（CB07-CP02）
      case "kouHandW4": { const h = pl.hand.find(x => face(x.no, x.side || "A").name === co.name && kourinAb(x)); if (h && kouSoulOk(st, q, (kourinAb(h).cost === "remove" ? "remove" : "trash"), kourinAb(h))) { log(st, q, `${cnameFc(fc)}：手札の ${co.name} を《煌臨》して残る`); kourinCore(st, q, h, fc); pl.hand = pl.hand.filter(x => x.uid !== h.uid); kourinAfter(st, q, pl.field.find(x => x.uid === fc.uid) || fc); paid = true; } break; }  // 10期 W4 stayRule の cost（CB08-032）
      case "destroySrc": { if (c !== fc && st.players[q].field.includes(c)) { destroyCard(st, q, c.uid, "代償"); paid = true; } break; }
      case "tapSrcW1": { if (c && c.state === "up" && st.players[q].field.includes(c)) { c.state = "tapped"; paid = true; log(st, q, `${cnameFc(c)} を疲労させた`); } break; }  // 9期 W1：stayRule の cost tapSrcW1＝この効果のカード（ネクサス）を疲労させる（SD38-011）
      case "handDiscardW8": {  // 9期 W8 CB04-066：手札1枚を破棄して、同時に破壊されたもの「すべて」を残す（同じ効果のあいだは1回の破棄で足りる。破棄するカードはコストの低いものから：推定）
        if (evKeyW8 && c.stayPaidW8 === evKeyW8) { paid = true; break; }
        const h = pl.hand.slice().sort((a, b) => (face(a.no, a.side || "A").cost || 0) - (face(b.no, b.side || "A").cost || 0))[0];
        if (h && !noFxHand(st, q, face(c.no, c.side || "A").kind, true)) { handMove(st, q, [h.uid], "trash"); log(st, q, `${face(c.no, c.side || "A").name}：手札1枚を破棄した`); c.stayPaidW8 = evKeyW8; paid = true; } break; }
      case "discard1AddCoreW10": { const h = pl.hand.slice().sort((a, b) => (face(a.no, a.side || "A").cost || 0) - (face(b.no, b.side || "A").cost || 0))[0]; if (h) { pl.hand = pl.hand.filter(y => y !== h); pl.trash.push(h); log(st, q, `手札の ${face(h.no, h.side || "A").name} を破棄して、ボイドからコア1個を ${cnameFc(fc)} に置いた`); fx(st, "discard", q, [h], {hand: true}); fc.cores++; paid = true; } break; }  // 10期 W3（破棄はコストの低いカードから：推定）
      case "opLifeVoidW10": { const oq = other(q), op = st.players[oq]; if (op.cores.life > 0) { op.cores.life--; paid = true; log(st, oq, "ライフのコア1個をボイドに置いた（残り" + op.cores.life + "）"); fireEvent(st, "life_lost", {owner: oq, by: q, n: 1}); } break; }  // 10期 W3（CB06-041）
      default: break;
    }
    if (!paid) continue;
    if (v.once) fc.stayUsed = st.turn;
    if (v.maxW10) { if (fc.stayTurnW10 !== st.turn) { fc.stayTurnW10 = st.turn; fc.stayCntW10 = 0; } fc.stayCntW10++; }
    if (v.lvUpW10) (fc.fx = fc.fx || []).push({k: "lvAs", v: "up", dur: "turn", by: q});  // このターン中、Lvを1つ上として扱う（CB06-019）
    if (v.oneW8 && evKeyW8) c.stayOneW8 = evKeyW8;
    if (v.state === "up") fc.state = "up"; else if (v.state === "tapped") fc.state = "tapped";
    log(st, q, `${cnameFc(fc)} は${how === "bounce" ? "手札に戻らず" : how === "deck" ? "デッキに戻らず" : (how === "vanish" ? "消滅" : "破壊") + "されず"}、${v.state === "up" ? "回復" : v.state === "tapped" ? "疲労" : "同じ"}状態でフィールドに残った`);
    return true;
  }
  return false;
}
// 部品 kouRestore（9期 担当 K）：「同じ状態でフィールドに残る」スピリットの、トラッシュに行った煌臨元カード（st.lastKou。破棄・手札に戻したものは除く）を元どおり下に戻す
function kouRestore(st, p, u) { const pl = st.players[p], fc = pl.field.find(x => x.uid === u), L = (st.lastKou || {})[u]; if (!fc || !L || L.turn !== st.turn) return; const ks = L.kou.map(k => pl.trash.find(x => x.uid === k)).filter(Boolean); if (!ks.length) return; pl.trash = pl.trash.filter(x => !ks.includes(x)); fc.kou = ks.map(k => ({uid: k.uid, no: k.no, side: k.side || "A"})).concat(fc.kou || []); delete st.lastKou[u]; log(st, p, `${cnameFc(fc)} の煌臨元カード${ks.length}枚も戻した`); }
// 破壊（効果・BP比べ）：離れる前の Lv で破壊時を誘発。by は破壊したプレイヤー
function exileDeadW10(st, q, fc) {  // 消滅/破壊されたカードは除外。本来のコスト7以上の相手のカードを除外したら、敗者必滅の持ち主は手札の「光導」1枚を軽減すべて満たして召喚できる
  for (const y of st.stays || []) { if (y.name !== "敗者必滅" || y.p === q || (face(fc.no, fc.side || "A").cost || 0) < 7) continue;
    (st.pend = st.pend || []).push({player: y.p, reason: "敗者必滅：手札の系統「光導」を召喚", auto: {src: y.uid, no: "BSC32-034", side: "A", inline: {steps: [{op: "hsel", f: {fam: ["光導"]}, type: null, n: 1, upto: true}, {op: "summon", tgt: "sel", how: "召喚", fullRed: true}], text: "軽減すべてを満たしたものとして召喚"}, pc: 0, ctx: {sel: [], did: true, open: []}}}); }
  return "removed";
}
function summonSetW10(st, p, atk) {
  const b = st.players[p].burst; if (!b) return;
  const t = (face(b.no, b.side || "A").abilities || []).flatMap(a => a.steps || []).find(x => x.k === "summonSetW10"); if (!t || !cardOk(st, p, atk, face(atk.no, atk.side), t.f || {}, true)) return;
  if (st.players[p].cores.reserve < 1 + lv1Cost(b) || summonCapped(st, p)) return;
  (st.pend = st.pend || []).push({player: p, reason: `${face(b.no).name}：1コスト支払って召喚`, auto: {src: b.uid, no: b.no, side: b.side || "A", inline: {steps: [{op: "may", what: `セットしている ${face(b.no).name} を1コスト支払って召喚する`}, {op: "selSrc"}, {op: "summon", tgt: "sel", how: "召喚", fixCost: 1}, {op: "ifdid"}, {op: "hsel", f: {hasBurst: true}, type: null, n: 1, upto: true}, {op: "burstSet", from: "sel"}], text: "1コスト支払って召喚し、手札のバーストをセットできる"}, pc: 0, ctx: {sel: [], did: true, open: []}}});
}
const gloriaOnW10 = (st, q) => (st.turnRules || []).some(r => r.turn === st.turn && r.k === "gloriaW10" && r.p === q) && st.players[q].deck.length >= 6;
const coreGuardHandW10 = (st, q) => { const pl = st.players[q]; const h = pl.hand.find(x => (face(x.no, x.side || "A").abilities || []).some(a => (a.steps || []).some(t => t.k === "coreGuardW10"))); return h && pl.cores.reserve >= 1 + lv1Cost(h) && !summonCapped(st, q) ? h : null; };
function askR10(st, p, s, A) {  // 効果の手順の直前に、任意の「できる」を持ち主に聞く。聞いたら true（答えは A.r10 に控える）
  const q = other(p), ctx = A.ctx, R = A.r10 = A.r10 || {}, K = k => `${A.pc}:${k}`;
  const ask = (who, k, o) => { prompt(st, who, "choose", Object.assign({cands: ["yes"], n: 1, upto: true, goal: "help", what: "yesno"}, o, {r10: {k: K(k), multi: !!o.multi}})); return true; };
  const src = () => face(A.no, A.side || "A").name;
  if (s.op === "life" && s.who !== "me" && R[K("gloria")] === undefined && gloriaOnW10(st, q)) return ask(q, "gloria", {reason: `相手の ${src()}：グロリアスシールドで、デッキの上から6枚を除外する？（すべて黄1色ならライフは減らない）`});
  if (s.op === "act" && s.what === "destroy") {
    const uids = s.tgt === "sel" ? ctx.sel || [] : s.tgt === "all" ? st.players[q].field.map(x => x.uid) : [];
    for (const u of uids) { const c = st.players[q].field.find(x => x.uid === u); if (!c || face(c.no, c.side || "A").kind !== "nexus" || R[K("nx" + u)] !== undefined) continue;
      const t = staticActive(st, q, c).map(x => x[0]).find(x => x.k === "stayNexusW10"); if (t && st.players[q].field.some(x => face(x.no, x.side || "A").name === t.v)) return ask(q, "nx" + u, {reason: `${cnameFc(c)}：ボイドからコア1個を ${t.v} に置いて、疲労状態でフィールドに残す？`}); }
  }
  if (s.op === "rmcore" && s.tgt === "sel") {
    const h = coreGuardHandW10(st, q), hit = (ctx.sel || []).some(u => { const c = st.players[q].field.find(x => x.uid === u); return c && face(c.no, c.side || "A").kind === "spirit" && (face(c.no, c.side || "A").families || []).includes("剣獣"); });
    if (h && hit) {
      if (R[K("guard")] === undefined) return ask(q, "guard", {reason: `相手の ${src()} のコア除去：手札の ${face(h.no).name} を1コスト支払って召喚し、対象を自分で指定し直す？`});
      if (R[K("guard")] && R[K("guardT")] === undefined) { const all = ["p1", "p2"].flatMap(w => st.players[w].field.filter(x => ["spirit", "ultimate"].includes(face(x.no, x.side || "A").kind)).map(x => [w, x])), n = Math.min((ctx.sel || []).length, all.length);
        return ask(q, "guardT", {reason: `コア除去の対象を${n}体指定する`, cands: all.map(x => x[1].uid), cards: all.map(x => ({uid: x[1].uid, no: x[1].no})), n, upto: false, what: "field", multi: true}); }
    }
  }
  if (s.op === "summon" && s.free && (s.via === "friend" || s.via === "onstage") && R[K("pay1")] === undefined && (ctx.sel || []).length && ruleFlags(st, p, "pay1SummonW10").length && st.players[p].cores.reserve >= 1) return ask(p, "pay1", {reason: `詩姫学園カードゲーム部：「コストを支払わずに」を「1コスト支払って」に変える？`});
  if (s.op === "pickWhiteW10" && R[K("white")] === undefined && src() === "創界神ヘラ") { const live = Object.keys(st.whiteW10 || {}).filter(u => st.whiteW10[u].p !== p && whiteLiveW10(st, u));
    if (live.length) { const names = live.map((u, i) => `${i + 1}. ${st.whiteW10[u].name}`); A.white10 = {names, live}; return ask(p, "white", {reason: "無効にする、発揮中の白の【アクセル】/マジックの効果を選ぶ", cands: names, multi: true}); } }
  return false;
}
function ansR10(A) { const out = {}; for (const [k, v] of Object.entries(A.r10 || {})) { const i = k.indexOf(":"); if (+k.slice(0, i) === A.pc) out[k.slice(i + 1)] = v; } return out; }
function godNegOfferW10(st, p, c, name) {  // 10期 BS47-X09：相手が手札のカードを使ったとき、発揮の前にコア4個で無効にするかを聞く（ターンに1回）
  const q = other(p); if (st.active !== q || st.step !== "attack") return;
  for (const fc of st.players[q].field) for (const [s] of staticActive(st, q, fc)) {
    if (s.k !== "magicNegate" || s.pay !== "godCoreW10" || (fc.cores || 0) < (s.n || 4) || (st.used || {})[`neg:${fc.uid}`] === st.turn) continue;
    (st.pend = st.pend || []).push({player: q, reason: `${cnameFc(fc)}：${name} を無効にする`, auto: {src: fc.uid, no: fc.no, side: fc.side || "A", inline: {steps: [{op: "may", what: `コア${s.n || 4}個をボイドに置いて ${name} の効果を無効にする`}, {op: "godNegPayW10", n: s.n || 4}, {op: "cancelMagic", uid: c.uid}], text: "相手のカードの効果を無効にする"}, pc: 0, ctx: {sel: [], did: true, open: []}}});
    return;
  }
}
// 10期 W1 部品 killNoFx（常時 tgt self／all）：このスピリット（f に合う自分のスピリット）が破壊した相手のスピリットの効果（破壊時）は発揮されない。v:"bp" は BP比べで相手だけを破壊したとき
function killNoFxW1(st, by, uid, how) {
  if (by == null) return null;
  let wu = null;
  if (how === "BP比べで") { if (!st.battle) return null; wu = [st.battle.attacker, st.battle.blocker].find(u => u && u !== uid); }
  else if (st.effBy === by && st.effSrc) wu = st.effSrc.uid;
  if (!wu) return null;
  try { const at = cardAt(st, wu); if (at[0] !== by || at[1] !== "field") return null; const w = at[2];
    const hit = staticActive(st, by, w).map(([x]) => x).filter(x => x.op === "flag" && x.k === "killNoFx" && x.tgt === "self").concat(groupFlags(st, by, w, "killNoFx")).find(x => x.v !== "bp" || (how === "BP比べで" && st.bpSole));
    return hit ? cnameFc(w) : null; } catch (e) { return null; }
}
function destroyCard(st, by, uid, how) {
  const [q, z, fc] = cardAt(st, uid);
  if (z !== "field") return false;
  if (by !== q && isSpK(face(fc.no, fc.side).kind) && underSaveUse(st, q, fc)) return false;
  if (by !== q && fc.brv && ruleFlags(st, q, "splitBounce").length) { log(st, q, `${cnameFc(fc)}：効果で、ブレイヴを分離してスピリットだけを手札に戻した`); leaveField(st, q, uid, "hand"); return false; }  // W6(8期) splitBounce（BSC29-009）
  if (by !== q && face(fc.no, fc.side).kind === "nexus") for (const [s] of staticActive(st, q, fc)) if (s.op === "flag" && s.k === "stayNexusW10" && (st.ans10 || {})["nx" + fc.uid] !== false) { const g = st.players[q].field.find(x => face(x.no, x.side).name === s.v); if (g) { g.cores++; fc.state = "tapped"; log(st, q, `ボイドからコア1個を ${cnameFc(g)} に置いて、${cnameFc(fc)} は疲労状態でフィールドに残る`); return false; } }  // 10期 R BS46-088
  if (by !== q && staySave(st, q, fc, "destroy", how === "BP比べで" ? "bp" : st.effBy != null && st.effBy !== q ? "fx" : null)) return false;  // 部品 stayRule（6期）
  if (by !== q && st.effBy != null && st.effBy !== q && staticActive(st, q, fc).some(([s]) => s.op === "flag" && s.k === "stayOnLeave")) { const same = staticActive(st, q, fc).some(([s]) => s.op === "flag" && s.k === "stayOnLeave" && s.same); if (!same) fc.state = "tapped"; log(st, q, `${cnameFc(fc)} は相手の効果でフィールドを離れず、${same ? "同じ" : "疲労"}状態で残った`); const dr = staticActive(st, q, fc).map(([s]) => s).find(s => s.op === "flag" && s.k === "stayOnLeave" && s.draw); if (dr) draw(st, q, dr.draw); return false; }  // stayOnLeave の draw：残ったときドロー（7期 BS41-RV009）  // 部品 stayOnLeave（7期 BS49-004）：相手の効果でフィールドを離れるとき疲労状態で残る（破壊のときだけ見る。手札/デッキに戻す効果では見ない：未対応）
  let lv = level(st, q, fc); const nm = cnameFc(fc), card = Object.assign({uid: fc.uid, no: fc.no, side: fc.side}, fc.brv ? {brv: Object.assign({}, fc.brv)} : {}, (fc.kou || []).length ? {kouWas: true} : {});  // kouWas：【煌臨中】の『破壊時』（7期 BS40-054）
  if (fxOf(fc, "silence").some(x => x.w6)) card.fx = fxOf(fc, "silence").filter(x => x.w6);  // 9期 W6：muteBlockerW6 で止めた『破壊時』も発揮しない（公式 Q12814）
  (st.deadBatchW6 = st.deadBatchW6 || {})[uid] = st.flushSeqW6 || 0;  // 9期 W6：同時に破壊されたもの（同じ積み上げの間）を見分ける（reviveBatchW6・batchFreeW6）
  if (lv === 0 && fc.rmByOp === st.turn && hasState(st, q, fc, "zeroMaxLv")) { lv = Math.max(...levelsOf(fc).map(x => x[0])); log(st, q, `${nm} は最高Lv（Lv${lv}）として破壊される`); }  // 部品 zeroMaxLv：相手の効果でコアが0個になったとき、最高Lvとして破壊（3期 定規山脈）
  let bpWas = null; try { bpWas = bp(st, q, fc); } catch (e) {}
  if (st.battle && st.battle.blocker === uid && hasState(st, q, fc, "dieLifeTrashW10")) { const pl = st.players[q], k = Math.min(2, pl.cores.life); pl.cores.life -= k; pl.cores.trash += k; if (k) { log(st, q, `ブロックしていた ${nm} が破壊されるので、ライフのコア${k}個をトラッシュへ（残り${pl.cores.life}）`); fireEvent(st, "life_lost", {owner: q, by: by, n: k}); } }  // 10期 W3（CB06-076）
  (st.bpWas = st.bpWas || {})[uid] = bpWas;  // 「その破壊されたスピリットのBP以下の」用
  let zone = "trash";
  if (bpWas === 0 && isSpK(face(fc.no, fc.side).kind)) for (const c of st.players[other(q)].field) for (const [s] of staticActive(st, other(q), c))
    if (s.op === "flag" && s.k === "bp0ToBottom" && cardOk(st, q, fc, face(fc.no, fc.side), s.f || {}, true)) zone = "deck_bottom";
  const exW = zone === "trash" && ["spirit", "ultimate", "token"].includes(face(fc.no, fc.side).kind) || face(fc.no, fc.side).brave;
  if (exW && zone === "trash" && ruleFlags(st, q, "exileDeadW10").length) zone = exileDeadW10(st, q, fc);  // 10期 R BSC32-034 敗者必滅
  const nCore = totalCores(st, q, fc), wasSoul = st.players[q].soul === uid;
  const dieHand = zone === "trash" && isSpK(face(fc.no, fc.side).kind) && groupFlags(st, q, fc, "dieToHand").some(g => (!g.byOp || by !== q) && (!g.fxOnlyW1 || (st.effBy != null && st.effBy !== q)));
  if (dieHand && groupFlags(st, q, fc, "dieToHand").some(g => g.lifeSelfW1) && (face(fc.no, fc.side || "A").abilities || []).some(a => (a.steps || []).some(t => t.lifeSelfW1))) { st.players[q].cores.life++; log(st, q, "ボイドからコア1個を自分のライフに置いた"); }  // 10期 W1 lifeSelfW1（BS46-077）  // byOp：相手によって破壊されたときだけ（3期 戦神乙女ヴィエルジェ）  // 初年度 氷の魔女ヘル「破壊されたとき手札に戻る」
  const underWas = (fc.under || []).slice();  // 出来事の card に「下にあったカード」を残す（6期 BS30-013「カードが下にある相手のスピリットが破壊された時」）
  const bunC = fc.bunCard && groupFlagsRule(st, q, "bunDieHand") ? fc.bunCard.uid : null;  // W5 bunDieHand（BS33-028）：破壊された分身スピリットのカードは手札に加える
  st.leaveBy = by; try { leaveField(st, q, uid, zone); } finally { st.leaveBy = null; }
  if (bunC) { const pl = st.players[q], c = pl.trash.find(x => x.uid === bunC); if (c) { pl.trash = pl.trash.filter(x => x !== c); pl.hand.push(c); log(st, q, `分身スピリットのカード ${face(c.no).name} を手札に加えた`); fx(st, "move", q, [c], {from: "trash", to: "hand"}); } }
  if (!dieHand && zone === "trash" && by !== q && isSpK(face(fc.no, fc.side).kind) && groupFlags(st, q, fc, "dieTemotoW2").length) { const pl = st.players[q], c = pl.trash.find(x => x.uid === uid); if (c) { pl.trash = pl.trash.filter(x => x !== c); pl.hand.push(c); c.temoto = true; zone = "hand"; log(st, q, `${nm} はトラッシュではなく手元に置いた`); fx(st, "reveal", q, [c]); } }  // 部品 dieTemotoW2（常時 tgt all）：相手によって破壊されたとき、トラッシュではなく手元に置ける（BS42-087。推定：置けるときは自動）
  if (dieHand) { const pl = st.players[q], c = pl.trash.find(x => x.uid === uid); if (c) { pl.trash = pl.trash.filter(x => x !== c); pl.hand.push(c); zone = "hand"; log(st, q, `${nm} は効果で手札に戻った`); } }
  if (zone === "deck_bottom") log(st, q, `${nm} は効果でトラッシュのかわりにデッキの下へ`);
  (st.deadCores = st.deadCores || {})[uid] = {n: nCore, soul: wasSoul, state: fc.state};  // 初年度 ラングリーズ「このスピリットのコアは、リザーブではなく〜の上に」
  if (nCore && isSpK(face(fc.no, fc.side).kind) && st.battle && st.battle.deadCoreVoid && (st.battle.deadCoreVoid !== "bp" || how === "BP比べで") && st.battle.player !== q) {  // 部品 battleRule deadCoreVoid：このバトル中、破壊された相手のスピリットのコアはボイドへ（3期 幻羅星龍ガイ・アスラ）
    const pl = st.players[q], k = Math.min(fc.cores, pl.cores.reserve); pl.cores.reserve -= k; if (wasSoul && pl.soul === "reserve") pl.soul = null; st.deadCores[uid].n = 0; log(st, q, `${nm} のコアは効果でボイドへ`);
  }
  if (nCore && isSpK(face(fc.no, fc.side).kind) && ruleFlags(st, q, "destroyCoreVoid").length && st.deadCores[uid].n > 0) {  // 部品 destroyCoreVoid（W6 BSC22-101）：破壊されたスピリットのコア1個はリザーブでなくボイドへ
    const pl = st.players[q]; if (fc.cores > 0 && pl.cores.reserve > 0) { pl.cores.reserve--; st.deadCores[uid].n--; log(st, q, `${nm} のコア1個は効果でボイドへ`); }
  }
  if (nCore && isSpK(face(fc.no, fc.side).kind) && (st.coreTrashW10 || ruleFlags(st, q, "deadCoreTo").length)) {  // 10期 W3 act destroy の coreTrashW10（CB05-009）も。  初年度 古龍の縄張り「破壊されたスピリットのコアはトラッシュへ」
    const pl = st.players[q], k = Math.min(fc.cores, pl.cores.reserve); pl.cores.reserve -= k; pl.cores.trash += k; if (wasSoul && pl.soul === "reserve") pl.soul = "trash";
    st.deadCores[uid].n = 0; log(st, q, `${nm} のコアは効果でリザーブではなくトラッシュへ`);
  }
  if (nCore && isSpK(face(fc.no, fc.side).kind)) for (const h of st.players[q].field) {  // 部品 deadCoreHost（5期 BS20-X01）：破壊された自分のスピリットのコアは、リザーブではなくこのスピリットに置かれる
    if (h.uid === uid || !staticActive(st, q, h).some(([s]) => s.op === "flag" && s.k === "deadCoreHost" && s.tgt === "self" && cardOk(st, q, fc, face(fc.no, fc.side), s.f || {}, true))) continue;
    const pl = st.players[q], k = Math.min(fc.cores, pl.cores.reserve); if (!k) break; pl.cores.reserve -= k; h.cores += k; st.deadCores[uid].n = 0; log(st, q, `${nm} のコア${k}個は ${cnameFc(h)} に置かれた`); break; }
  if (nCore && how === "BP比べで" && st.bpSole && st.battle && isSpK(face(fc.no, fc.side).kind)) { const wu = [st.battle.attacker, st.battle.blocker].find(u => u && u !== uid); let win = null; try { const at = cardAt(st, wu); if (at[0] === by && at[1] === "field") win = at[2]; } catch (e) {}
    if (win && (groupFlags(st, by, win, "bpKillCoreTrash").length || hasState(st, by, win, "bpKillCoreTrash"))) {  // 自身のフラグ（5期 SJ13-03）も
      const pl = st.players[q], k = Math.min(fc.cores, pl.cores.reserve); pl.cores.reserve -= k; pl.cores.trash += k; if (wasSoul && pl.soul === "reserve") pl.soul = "trash"; st.deadCores[uid].n = 0; log(st, q, `${nm} のコアは効果でトラッシュへ`); } }  // 部品 bpKillCoreTrash（常時 tgt all）：f に合う自分のスピリットが BP比べで相手のスピリットだけを破壊したとき、そのコアは相手のトラッシュへ（4期 BS18-X02）
  if (isSpK(face(fc.no, fc.side).kind)) { (st.destroyedT = st.destroyedT || {})[q] = st.turn; if (how === "BP比べで") (st.bpDestroyedT = st.bpDestroyedT || {})[q] = st.turn; if (by === q && how !== "BP比べで") { (st.selfDestroyT = st.selfDestroyT || {})[q] = st.turn;
    const r = (st.selfDestroyNos = st.selfDestroyNos || {})[q]; if (!r || r.turn !== st.turn) st.selfDestroyNos[q] = {turn: st.turn, nos: [fc.no]}; else r.nos.push(fc.no); }
    if (by !== q && how !== "BP比べで") (st.opKillT = st.opKillT || {})[by] = st.turn; }
  log(st, q, `${nm} は${how || "効果で"}破壊された`); fx(st, "destroy", q, [card], {zone});
  st.curByUlt = (() => { try {  // 部品 evByUlt（BS26-012）：破壊したのがアルティメット（BP比べなら勝ったバトラー・効果ならその効果のカード）。『破壊時』を積むあいだだけ
    if (how === "BP比べで" && st.battle) { const wu = [st.battle.attacker, st.battle.blocker].find(u => u && u !== uid), at = wu && cardAt(st, wu); return !!at && at[0] === by && at[1] === "field" && face(at[2].no, at[2].side || "A").kind === "ultimate"; }
    return !!(st.effBy === by && st.effSrc && st.effSrc.kind === "ultimate"); } catch (e) { return false; } })();
  const noFxW1 = killNoFxW1(st, by, uid, how);  // 10期 W1 部品 killNoFx：破壊したカードの「破壊した相手のスピリットの効果は発揮されない」
  if (noFxW1) log(st, q, `${nm} の効果は発揮されない（${noFxW1}）`);
  else if (st.noDtrig || ruleFlags(st, q, "noDestroyTrig").some(s => (!s.byFxW1 || (by !== q && how !== "BP比べで")) && (!s.f || cardOk(st, q, card, face(card.no, card.side), s.f, true)))) log(st, q, `${nm} の『破壊時』効果は発揮されない`);  // 1期 ユーサネイジア
  else { fire(st, "destroyed", q, card, lv); if (by !== q) fire(st, "destroyed_by_op", q, card, lv); }
  st.curByUlt = false;
  const src = st.effBy === by && how !== "BP比べで" ? st.effSrc : null;
  (st.lastDestroy = st.lastDestroy || {})[uid] = {by, src, turn: st.turn, how: how === "BP比べで" ? "battle" : "effect", lv, brv: card.brv && card.brv.uid};
  if (src && src.kind === "magic") st.lastDestroy[uid].magicW6 = (st.effAutoW6 ? {no: st.effAutoW6.no, side: st.effAutoW6.side, ab: st.effAutoW6.ab, pc: st.effAutoW6.pc, inline: st.effAutoW6.inline || null} : null);  // 9期 W6：破壊したマジックの効果（どの能力のどこを処理していたか。copyKillMagicW6）
  const killer = (() => { try {  // 破壊したカード（BP比べなら勝ったバトラー・効果ならその効果を発揮したカード。ev の killerF が見る。5期 BS19-079）
    if (how === "BP比べで" && st.battle) { const wu = [st.battle.attacker, st.battle.blocker].find(u => u && u !== uid), at = wu && cardAt(st, wu); return at && at[0] === by && at[1] === "field" ? at[2] : null; }
    if (st.effBy === by && st.effSrc && st.effSrc.uid) { const at = cardAt(st, st.effSrc.uid); return at[0] === by && at[1] === "field" ? at[2] : null; } } catch (e) {} return null; })();
  fireEvent(st, "destroyed_any", {owner: q, soulWas: wasSoul, card: Object.assign({}, fc, {under: underWas}, card.brv ? {brv: card.brv, brv2: card.brv2} : {}), by, how: how === "BP比べで" ? "battle" : "effect", bp: bpWas, src, srcKind: src && src.kind, killer, sole: !!st.bpSole});  // card.brv：破壊された時点の合体スピリットとして条件を見る（コストはブレイヴ込み。公式 Q4420）／srcKind：「相手のスピリットの効果で破壊された時」の ev.srcKinds 用（3期 時刻む花時計）
  if (st.lastDestroy[uid] && st.lastDestroy[uid].turn === st.turn) st.lastDestroy[uid].killerW6 = killer ? killer.uid : null;  // 9期 W6：破壊したカード（BP比べの相手も。selKillerW6）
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
// 10期 W1：このスピリットの効果は「装甲」では防げない（bpPierceW1：srcF に合う効果の元の BP破壊／designatePierceW1：このスピリットの指定アタック／sel の pierceAllW1：一切の効果で防げない）
function pierceW1(st, p, A, s, next) {
  if (s.pierceAllW1) return "all";
  const me = st.players[p].field.find(x => x.uid === A.src);
  if (next && next.op === "designate" && me && ruleFlags(st, p, "designatePierceW1").some(r => cardOk(st, p, me, face(me.no, me.side || "A"), r.srcF || {}, true))) return "armor";
  if (next && next.what === "destroy" && s.f && s.f.bpMax != null) for (const r of ruleFlags(st, p, "bpPierceW1")) { if (cardOk(st, p, me || null, face(A.no, A.side || "A"), r.srcF || {}, true)) return "armor"; }
  return false;
}
function armored(st, q, fc, A, pierceSuper) {
  if (A && onlyFromBlocked(st, q, fc, A)) return true;  // W5 onlyFrom（BS33-040）
  if (A && !A.inline && A.ab != null && hasState(st, q, fc, "noOpSummonFx")) { const ab = abilityOf(A.no, A.side, A.ab); if (ab && ab.kind === "trigger" && (ab.trig || []).includes("summon") && isSpK(face(A.no, A.side).kind)) return true; }  // 初年度「相手のスピリットすべての『召喚時』効果を受けない」
  { const af = face(A.no, A.side || "A"); if (isSpK(af.kind) && teamsOf(af).length && groupFlags(st, q, fc, "immuneTeam").some(s => teamsOf(af).includes(s.v))) return true; }  // 部品 immuneTeam：【チーム：v】を持つ相手のスピリットの効果を受けない（8期 BSC28-019）
  const noArm = ruleFlags(st, q, "noArmor").length > 0;  // 部品 turnRule noArmor：【装甲】をないものとして扱い、新たに得ることもない（2期 SD01-040）
  const arm = staticActive(st, q, fc).filter(([s]) => s.op === "flag" && s.k === "armor" && s.tgt === "self").map(([s]) => s)
    .concat(groupFlags(st, q, fc, "armor"), fxOf(fc, "armor")).filter(s => !(noArm && (s.kws || []).includes("装甲")) && !(pierceSuper && (s.kws || []).includes("超装甲")) && !(pierceSuper === "armor" && (s.kws || []).some(k => /装甲/.test(k))));
  if (staticActive(st, q, fc).some(([s]) => s.op === "flag" && s.k === "armorShare" && s.tgt === "self")) for (const [t] of staticActive(st, q, fc)) if (t.op === "flag" && t.k === "armorShare") for (const h of st.players[q].field) if (h !== fc && cardOk(st, q, h, face(h.no, h.side || "A"), t.f || {}, true)) arm.push(...staticActive(st, q, h).filter(([s]) => s.op === "flag" && s.k === "armor" && s.tgt === "self" && (s.kws || []).includes("超装甲")).map(([s]) => s));  // 部品 armorShare（6期 BS28-031）
  { const k = face(A.no, A.side).kind; if ((k === "spirit" || k === "ultimate" || face(A.no, A.side).brave) && (hasState(st, q, fc, "immuneSU") || (face(fc.no, fc.side).kind === "nexus" && ruleFlags(st, q, "nexusImmuneSU").length))) return true; }  // 部品 immuneSU／nexusImmuneSU（W6 BSC22-X04）：相手のスピリット/アルティメットの効果を受けない
  if (!arm.length) return false;
  if (A.ctx && A.ctx.colorNone) return false;  // W5 colorNone（BS34-074）：色の無いマジックは【装甲】の色に当たらない
  const sf = face(A.no, A.side), col = sf.kind === "magic" && ruleFlags(st, other(q), "magicColorNone").some(r => (sf.attributes || "").includes(r.color || "")) ? "" : sf.attributes || "";  // 部品 magicColorNone：自分が使う color のマジックの色を無いものとして扱う（4期 BS15-015。【装甲】の色だけを見る）
  const armOwn = () => staticActive(st, q, fc).filter(([s]) => s.op === "flag" && s.k === "armor" && s.tgt === "self" && (s.kws || []).some(k => /装甲/.test(k))).map(([s]) => s.v === "$self" ? attrOf(st, q, fc, face(fc.no, fc.side)) : s.v).concat(fxOf(fc, "armor").filter(s => (s.kws || []).some(k => /装甲/.test(k))).map(s => s.v)).join("");
  const vOf = s => s.v === "$armorOwn" ? armOwn() : s.v === "$self" ? attrOf(st, q, fc, face(fc.no, fc.side)) : s.v === "$opSym" ? [...new Set(fieldSymbols(st, other(q)).flatMap(x => [...x[0]]))].join("") : String(s.v || "");  // $opSym：相手のフィールドにあるシンボルの色（2期 鎧神機ヴァルハランス）
  const burstA = !!A && !A.inline && A.ab != null && !!(abilityOf(A.no, A.side, A.ab) || {}).burst;  // 部品 armor の burstOnly：相手のバースト効果だけ受けない（7期 BS37-038）
  if (A.bno && ruleFlags(st, q, "armorBrave").length) { const bc = face(A.bno, "A").attributes || ""; if (arm.some(s => (s.kws || []).some(k => /装甲/.test(k)) && [...vOf(s)].some(c => bc.includes(c)))) return true; }  // 部品 armorBrave（8期W3 BS39-RV033）：【装甲】の指定色の相手のブレイヴの《合体時》効果も受けない
  return arm.some(s => (!s.srcF || cardOk(st, other(q), null, sf, s.srcF, true)) && !(s.srcNot && cardOk(st, other(q), null, sf, s.srcNot, true)) && (!s.burstOnly || burstA) && (!s.kinds || (burstA && s.kinds.includes("burst")) || s.kinds.includes(sf.kind) || (sf.brave && s.kinds.includes("brave"))) && [...vOf(s)].some(c => col.includes(c)));  // kinds "brave"：ブレイヴの効果だけ（3期 ジャノメ・シールダー）
}
function onlyFromBlocked(st, q, fc, A) {  // W5 onlyFrom（常時 tgt self）：カード名に v を含むスピリット以外の効果を受けない。効果の元の uid が無いもの（マジックなど）も弾く
  const fl = staticActive(st, q, fc).map(([s]) => s).filter(s => s.op === "flag" && s.k === "onlyFrom" && s.tgt === "self");
  if (!fl.length) return false;
  const sf = face(A.no, A.side || "A");
  return !fl.every(s => isSpK(sf.kind) && sf.name.includes(s.v));
}
function b2dReady(st, p, ctx) {
  const pl = st.players[p];
  if (!ruleFlags(st, p, "bounceToDeck").length || !(pl.soul === "reserve" || pl.field.some(x => x.uid === pl.soul && isSpK(face(x.no, x.side).kind)))) return false;
  return (ctx.sel || []).some(u => st.players[other(p)].field.some(x => x.uid === u && isSpK(face(x.no, x.side).kind)));
}
function soulFreeFor(st, p, A) {  // W5：turnRule soulFree（f に合う自分のスピリットの効果は、ソウルコアを自分のトラッシュに置いたものとして扱う）
  if (!(st.turnRules || []).some(r => r.turn === st.turn && r.k === "soulFree" && r.p === p)) return false;
  const c = st.players[p].field.find(x => x.uid === A.src);
  return !!c && st.turnRules.some(r => r.turn === st.turn && r.k === "soulFree" && r.p === p && cardOk(st, p, c, face(c.no, c.side || "A"), r.f || {}, true));
}
// W5：ソウルコアがトラッシュに置かれた（出来事 soul_trash）。by＝効果の持ち主（払いなどは null）
function soulWatch(st, A, p) {
  const seen = st.soulSeen = st.soulSeen || {};
  for (const q of ["p1", "p2"]) {
    const now = st.players[q].soul;
    if (now === "trash" && seen[q] !== "trash") { seen[q] = "trash"; const n0 = (st.pend || []).length; let kind = null; try { kind = A ? face(A.no, A.side).kind : null; } catch (e) {} fireEvent(st, "soul_trash", {owner: q, by: A ? p : null, srcKind: kind, n: 1}); for (const w of (st.pend || []).slice(n0)) w.soulEv = true; }
    else seen[q] = now;
  }
}
function targetsOf(st, A) {
  if (A.tgtSelf) return [A.src];
  return A.ctx.sel;
}
// 「Xすることで、Y」の may（both）：X（may の後ろから ifdid まで）と Y（その後ろ）を両方行えるか。
// 分かるものだけ見る：選ぶ相手がいるか・手札の枚数・リザーブのコア・このスピリットを回復／疲労させられるか。分からないものは行えるとみなす
const isSongFc = c => /タイプ：歌/.test(face(c.no, c.side || "A").effect || "");  // 6期【タイプ：歌】のマジックカード
function songCard(st, q, trash) { const pl = st.players[q], c = (pl.stay || []).find(isSongFc); if (c) return {c, from: "stay"}; const t = trash && pl.trash.find(x => isSongFc(x) && face(x.no, x.side || "A").kind === "magic"); return t ? {c: t, from: "trash"} : null; }
function mayBothOk(st, p, A, steps) {
  const pl = st.players[p], src = pl.field.find(x => x.uid === A.src);
  let j = A.pc + 1; while (j < steps.length && steps[j].op !== "ifdid") j++;
  const selfOk = t => {
    if (!src) return false;
    if (t.what === "untap") return src.state !== "up";
    if (t.what === "tap") return src.state === "up";
    return true;
  };
  const isSelf = t => t && t.op === "act" && t.tgt === "self";
  const selOk = t => { if (t.all || typeof t.n !== "number" || t.nMult || t.nSpDiff || t.nPlus) return true; return selCands(st, p, t, A).length >= (t.upto ? 1 : t.n); };
  for (let i = A.pc + 1; i < j; i++) {  // X：コストにあたる部分
    const t = steps[i];
    if (t.op === "ifdid" || t.op === "if") break;
    if (isSelf(t) && !selfOk(t)) return false;
    if (t.op === "sel" && t.who !== "op" && !selOk(t)) return false;
    if (t.op === "hand" && t.who !== "op" && typeof t.n === "number" && pl.hand.filter(c => typeOk(face(c.no, c.side || "A").kind, t.type, t.f)).length < (t.upto ? 1 : t.n)) return false;
    if (t.op === "pay" && t.cost && typeof t.n === "number" && reserveAvail(pl) < t.n) return false;
    if (t.op === "songPut" && !pl.hand.some(c => isSongFc(c) && face(c.no, c.side || "A").kind === "magic")) return false;  // 7期【歌】：置く【歌】が手札に無い
    if (t.op === "song" && !songCard(st, t.who === "op" ? other(p) : p, t.trash)) return false;  // 6期【歌】：破棄・手札に戻す【歌】のマジックカードが無い
  }
  const b = steps.slice(j + 1).filter(t => t.op !== "ifdid");  // Y：本文
  if (!b.length) return true;
  if (b.every(isSelf) && !b.some(selfOk)) return false;
  if (b[0].op === "sel" && !b[0].upto && !selOk(b[0])) return false;
  return true;
}
function selCands(st, p, s, A) {
  if (s.notSelf && A) return selCands(st, p, Object.assign({}, s, {notSelf: false}), A).filter(u => u !== A.src);  // 10期 W1 sel の notSelf：このカードは選ばない
  if (s.f && s.f.notSel0) { const ex = (A && A.ctx && A.ctx.sel0) || []; return selCands(st, p, Object.assign({}, s, {f: Object.assign({}, s.f, {notSel0: undefined})}), A).filter(u => !ex.includes(u)); }  // 10期 W1 絞り notSel0：控えた対象（selSave）でないもの
  if (s.f && s.f.colorEvK2) { let cs = []; try { const at = A && A.ctx && A.ctx.ev ? cardAt(st, A.ctx.ev) : null; if (at && at[1] === "field") cs = [...attrOf(st, at[0], at[2], face(at[2].no, at[2].side || "A"))].filter(ch => COLORS.includes(ch)); } catch (e) {} s = Object.assign({}, s, {f: Object.assign({}, s.f, {colorEvK2: undefined, colorIn: cs.length ? cs : ["-"]})}); }  // 9期 K2 絞り colorEvK2：出来事のスピリットと同じ色（BS43-078。6色なら6色のどれか：公式Q&A BS43-078）
  if (s.f && s.f.tenshouOf === "self" && A) s = Object.assign({}, s, {f: Object.assign({}, s.f, {tenshouOf: [A.no, A.side || "A"]})});
  const isMagic = A && !A.inline && (abilityOf(A.no, A.side, A.ab) || {}).kind === "magic";
  const src = A && st.players[p].field.find(x => x.uid === A.src);
  if (A && s.who === "op" && s.type === "spirit" && s.f && !s.f.ult && !s.f.spu && ruleFlags(st, p, "ultTgtOk").some(r => r.burst ? !!(A.ctx && A.ctx.burst) || (abilityOf(A.no, A.side, A.ab) || {}).zone === "burst" : !!src && cardOk(st, p, src, face(src.no, src.side), r.f || {}, true))) s = Object.assign({}, s, {f: Object.assign({}, s.f, {spu: true})});  // 部品 ultTgtOk（7期 BS38-012）：その効果で相手のスピリットを対象にするとき、アルティメットも対象にできる
  const out = [], whos = s.who === "op" ? [other(p)] : s.who === "me" ? [p] : [p, other(p)];
  for (const q of whos) for (const fc of st.players[q].field) {
    const fa = face(fc.no, fc.side);
    const kd = hasFx(fc, "asSpirit") ? "spirit" : fa.kind;
    if (!godSafe(fa, s.f)) continue;  // 創界神ネクサスは対象にならない
    if (s.type === "spirit" && kd !== "spirit" && kd !== "token" && !(kd === "ultimate" && s.f && (s.f.ult || s.f.spu))) continue;
    if (s.costAct === "tap" && fc.state !== "up") continue;  // 疲労させるコスト：回復状態のものだけ
    if (s.type === "nexus" && kd !== "nexus" && !(s.sub && q === p && staticActive(st, q, fc).some(([x]) => x.op === "flag" && x.k === "nexusSub" && x.v === s.sub))) continue;  // 部品 nexusSub：【強襲】などでネクサスの代わりにこのスピリットを疲労させられる（4期 P055）
    if (s.type === "both" && !["spirit", "nexus"].includes(fa.kind) && !(s.ultK2 && fa.kind === "ultimate")) continue;  // ultK2（9期 K2）：アルティメットも（「スピリット/アルティメット/ネクサス」BS43-078）
    if (isMagic && q !== p && hasState(st, q, fc, "noOpMagic")) continue;
    if (A && q !== p && fa.kind === "nexus" && ruleFlags(st, q, "nexusSafe").length) continue;  // 部品 nexusSafe（8期W4 BS36-XX02）：自分のネクサスすべては相手の効果を受けない
    if (A && q !== p && A.pierceW1 !== "all" && armored(st, q, fc, A, A.pierceW1 || s.pierceSuper)) continue;
    if (A && kouImmuneK(st, q, fc, A)) continue;  // 部品 kouImmuneK（9期 担当 K BS40-X05）
    if (A && battling(st, fc) && ruleFlags(st, p, "battleImmune").length) continue;  // 初年度 茨の決戦地 Lv2
    if (A && !isMagic && q !== p && s.chooser !== "op" && isSpK(face(A.no, A.side).kind)) { const v = stateVal(st, q, fc, "meisai"); if (v && st.players[p].cores.reserve < v) continue; }
    if (s.f && s.f.bpEqSelf && !(src && bp(st, q, fc) === bp(st, p, src))) continue;
    if (s.f && s.f.bpLeSelf && !(src && bp(st, q, fc) <= bp(st, p, src))) continue;  // 8期W3 bpLeSelf：このスピリットのBP以下
    if (s.f && s.f.notEv && A && fc.uid === A.ctx.ev) continue;
    if (s.f && s.f.lifeHitMe && !(st.battle ? st.battle.lifeHit === fc.uid : (st.lastLifeHit || {}).turn === st.turn && st.lastLifeHit.uid === fc.uid)) continue;  // 部品 lifeHitMe：このバトル中（バトルの外では、このターン最後に）自分のライフを減らしたスピリット（4期 次元断。推定）
    if (s.f && s.f.notSelf && A && fc.uid === A.src) continue;
    if (s.f && s.f.hasBun && !fc.bunCard) continue;  // W5 hasBun：裏向きのカードを持つ分身スピリット
    if (s.f && s.f.notSel0 && A && (A.ctx.sel0 || []).includes(fc.uid)) continue;  // 部品 notSel0：控えたカード（selSave）以外（7期 BS39-XX03「1体を残し、それ以外」）
    if (s.f && s.f.ctxFam && A && A.ctx.fam && !cardOk(st, q, fc, fa, {fam: [A.ctx.fam]})) continue;  // フロックリカバリー
    if (s.f && s.f.ctxColor && A && A.ctx.color && !attrOf(st, q, fc, fa).includes(A.ctx.color)) continue;  // 「色をひとつ選び、その色を持つ」
    if (s.f && s.f.sameField0 && A) { const u0 = (A.ctx.sel0 || [])[0]; let q0 = null; try { q0 = cardAt(st, u0)[0]; } catch (e) {} if (q0 !== q || fc.uid === u0) continue; }  // 「同じフィールドにいる別の」
    if (s.f && s.f.bpLeEv) { let eb = null; try { const at = cardAt(st, A && A.ctx.ev); eb = at[1] === "field" ? bp(st, at[0], at[2]) : (st.bpWas || {})[A.ctx.ev]; } catch (e) {} if (eb == null || bp(st, q, fc) > eb) continue; }
    if (s.f && s.f.costLeEv) { let ec = null; try { const at = cardAt(st, A && A.ctx.ev); ec = face(at[2].no, at[2].side || "A").kind === "nexus" && at[1] === "field" ? curCost(st, at[0], at[2]) : face(at[2].no, at[2].side || "A").cost; } catch (e) {} if (ec == null || fa.cost > ec) continue; }
    if (s.f && s.f.costLeEvMagic && !(A && A.ctx.evCost != null && fa.cost <= A.ctx.evCost)) continue;  // 部品 costLeEvMagic：使用したマジックのコスト以下（3期 文具ロボ ステイショナー）
    if (s.f && s.f.costEqEv) { let ec = null; try { const at = cardAt(st, A && A.ctx.ev); ec = face(at[2].no, at[2].side || "A").cost; } catch (e) {} if (ec == null || fa.cost !== ec) continue; }
    if (s.f && s.f.bpLeSelLv1) { let b = null; try { const at = cardAt(st, A.ctx.sel[0]); b = (face(at[2].no, at[2].side || "A").levels[0] || [])[2]; } catch (e) {} if (b == null || bp(st, q, fc) > b) continue; }
    if (s.f && s.f.kindF) { const sub = s.f.kindF[kd]; if (!sub || !cardOk(st, q, fc, fa, sub)) continue; }
    if (cardOk(st, q, fc, fa, kd === "ultimate" && (!s.type || s.type === "any") ? Object.assign({}, s.f, {anyK: true}) : s.f || {})) out.push(fc.uid);  // 種類を問わない「カード」にはアルティメットも入る（6期）
  }
  if (s.sub === "強襲" && s.type === "nexus" && s.who === "me" && A && (() => { const me = st.players[p].field.find(x => x.uid === A.src); return !!me && (staticActive(st, p, me).some(([t]) => t.op === "flag" && t.k === "kyoushuGodW1") || ruleFlags(st, p, "kyoushuGodW1").length > 0); })()) for (const x of st.players[p].field) if (face(x.no, x.side || "A").kind === "nexus" && isGod(face(x.no, x.side || "A")) && !out.includes(x.uid)) out.push(x.uid);  // 10期 W1 kyoushuGodW1（BS45-061）
  if (s.sub === "強襲" && s.type === "nexus" && s.who === "me" && ruleFlags(st, p, "kyoushuTrash").length) for (const c of st.players[p].trash) if (face(c.no, c.side || "A").kind === "nexus") out.push(c.uid);  // 部品 kyoushuTrash（7期 W4 BS32-051）
  return out;
}
// 部品 type（手札・デッキ・トラッシュのカードの種類）：「スピリットカード」に f.ult・f.spu ならアルティメットカードも入る（6期）
function typeOk(kind, type, f) { return !type || kind === type || (type === "spirit" && kind === "ultimate" && !!f && !!(f.ult || f.spu)); }
// ---- 8期 担当 W4 の部品（BS35・BS36）の補助
const isZoushokuAb = A => !!A && !A.inline && /^増食/.test(abKw(abilityOf(A.no, A.side, A.ab) || {}) || "");  // いまの効果が【増食】
function openCostOf(fa, zou) { for (const a of fa.abilities || []) if (a.zone === "deck") for (const t of a.steps || []) if (t.k === "openCostAs" && (!t.zoushoku || zou)) return t.v; return null; }  // 部品 openCostAs：デッキ（オープン）にあるこのカードのコスト
// 部品 lifeMillPay：相手によって自分のライフが減るとき、デッキを n 枚破棄して減らさない（推定：破棄できて1枚以上残るときは自動で使う）
function lifeMillPayUse(st, q, by) {
  if (by === q) return false; const r = ruleFlags(st, q, "lifeMillPay")[0]; if (!r) return false;
  const pl = st.players[q]; if (pl.deck.length <= r.n) return false;
  const src = st.players[q].field.find(c => (face(c.no, c.side || "A").abilities || []).some(a => (a.steps || []).some(t => t.k === "lifeMillPay")));
  const got = pl.deck.splice(0, r.n); pl.trash.push(...got); log(st, q, `デッキの上から${r.n}枚を破棄して、ライフは減らない`); fx(st, "mill", q, got);
  if (src) for (const c of got) fireEvent(st, "milled_own", {owner: q, card: c, by: q, srcName: face(src.no, src.side).name, srcNo: src.no, srcSide: src.side || "A"});
  return true;
}
// 部品 opResPay：f に合うカードを召喚するとき、相手のリザーブのソウルコア以外のコアでもコストを支払える（推定：使えるだけ自動で使う）
function opResUse(st, p, f, cost) {
  if (!cost || !(isSpK(f.kind) || f.brave) || st.active !== p || st.step !== "main" && st.step !== "main2") return 0;
  if (!ruleFlags(st, p, "opResPay").some(r => cardOk(st, p, null, f, r.f || {}, true))) return 0;
  return Math.min(cost, st.players[other(p)].cores.reserve);
}
const noGodCoreT2 = st => ["p1", "p2"].some(q => st.players[q].field.some(x => x.state === "up" && staticActive(st, q, x).some(([t]) => t.op === "flag" && t.k === "noGodCoreT2")));  // 状態 noGodCoreT2（10期 W2 BS47-055）
const selfTappedT2 = fc => (face(fc.no, fc.side || "A").abilities || []).some(x => (x.steps || []).some(t => t.k === "selfTappedT2"));
const queueT2 = [];
const godCoreOne = (st, p) => { const g = st.players[p].field.find(x => isGod(face(x.no, x.side))); if (g) { g.cores++; log(st, p, `ボイドからコア1個を ${cnameFc(g)} に置いた`); } };  // 10期 W2
const soulPay2On = (st, p, f) => isSpK(f.kind) && ruleFlags(st, p, "soulPay2").some(r => cardOk(st, p, null, f, r.f || {}, true));  // 部品 soulPay2：ソウルコア1個を2コストとして支払える
// 9期 W1 部品 pick の sum：{k: "cost", max}。オープンしたカードから選んだ順に、コスト合計が max を超えない分だけ（BS40-089・SD38-003・SD38-009「その中の〜をコスト合計Nまで」）
function pickSumW1(st, p, s, uids) { let tot = 0; const out = []; for (const u of uids) { const c = st.players[p].deck.find(x => x.uid === u), v = c ? (face(c.no, c.side || "A").cost || 0) : 0; if (tot + v <= s.sum.max) { tot += v; out.push(u); } } return out; }
function pickCands(st, p, s, ctx, A = null) {
  const srcName = A ? face(A.no, A.side).name : null;
  return ctx.open.filter(uid => {
    const c = st.players[p].deck.find(x => x.uid === uid); if (!c) return false;
    let fa = face(c.no);
    if (A && (fa.abilities || []).some(a => (a.steps || []).some(t => t.k === "openAsKaitoW1" && (face(A.no, A.side).attributes || "").includes(t.v)))) fa = Object.assign({}, fa, {families: (fa.families || []).concat("界渡"), brave: true});  // 10期 W1 openAsKaitoW1：その色の自分の効果でオープンされたら系統「界渡」のブレイヴカードとしても扱う（BS46-087〜090）
    if (!typeOk(fa.kind, s.type, s.f)) return false;
    if (s.types && !s.types.includes(fa.kind)) return false;
    if (s.f && s.f.diffNameSelf && fa.name === srcName) return false;
    if (s.diffPicked && (ctx.pickedNames || []).includes(fa.name)) return false;  // W5：この効果で先に加えたカードと別の名前
    if (s.f && s.f.notNameOnField && st.players[p].field.some(x => face(x.no, x.side).name === fa.name)) return false;  // notNameOnField：同じカード名の自分のスピリット/アルティメットがいるなら選べない（6期 BS27-006）
    const oc = openCostOf(fa, isZoushokuAb(A));
    return cardOk(st, p, null, oc == null ? fa : Object.assign({}, fa, {cost: oc}), s.f || {});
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
  st.effBy = w.player; if (w.auto) st.effSrc = {uid: w.auto.src, no: w.auto.no, side: w.auto.side, kind: face(w.auto.no, w.auto.side).kind, bno: w.auto.bno, accel: !!(w.auto.inline ? w.auto.inline.accel : (abilityOf(w.auto.no, w.auto.side, w.auto.ab) || {}).accel), burst: !!(w.auto.burst || (abilityOf(w.auto.no, w.auto.side, w.auto.ab) || {}).burst)};
  st.effAutoW6 = w.auto || null;  // 9期 W6：いま処理している効果（破壊・消滅の時点の能力と手順の位置を copyKillMagicW6 用に控える）
  const wt10 = whiteTakeW10(st, w);  // 10期 BS46-030：白の【アクセル】/マジックが残した効果を控える
  try { const r = runAuto0(st, w); if (wt10) whiteMarkW10(st, w, wt10); if (r === "wait" && w.auto && w.auto.fxPending && !(st.prompt && st.prompt.what === "yesno")) effFx(st, w.auto, w.auto.inline || abilityOf(w.auto.no, w.auto.side, w.auto.ab), w.player); return r; }
  finally { delete st.effBy; delete st.effSrc; }
}
// 10期 BS46-030：「発揮中の白の【アクセル】/マジックの効果」。白のカードの効果が解決で残したもの（ターン中の決まり・カードに付けた効果・後で起きる効果・BPの増減）に番号を付け、無効にするときに取り除く
const whiteBagW10 = st => [].concat(st.turnRules || [], st.delayed || [], ...["p1", "p2"].flatMap(p => st.players[p].field.map(c => c.fx || [])));
function whiteTakeW10(st, w) {
  const a = w.auto; if (!a || !a.no || !CARDS[realNo(a.no)]) return null;
  const f = face(a.no, a.side || "A"), ab = a.inline || abilityOf(a.no, a.side, a.ab);
  if (!(f.attributes || "").includes("白") || !(f.kind === "magic" || a.accel || (ab && ab.accel))) return null;
  return {old: new Set(whiteBagW10(st)), bp: new Map(["p1", "p2"].flatMap(p => st.players[p].field.map(c => [c.uid, c.bp_mod || 0])))};
}
function whiteMarkW10(st, w, t) {
  const u = w.auto.src, W = (st.whiteW10 = st.whiteW10 || {}), e = W[u] && W[u].turn === st.turn ? W[u] : (W[u] = {name: face(w.auto.no, w.auto.side || "A").name, p: w.player, turn: st.turn, bp: []});
  for (const x of whiteBagW10(st)) if (!t.old.has(x) && x && typeof x === "object") x.w10 = u;
  for (const p of ["p1", "p2"]) for (const c of st.players[p].field) { const d = (c.bp_mod || 0) - (t.bp.get(c.uid) || 0); if (d) e.bp.push([c.uid, d]); }
}
const whiteLiveW10 = (st, u) => { const e = st.whiteW10[u]; return e.turn === st.turn && (whiteBagW10(st).some(x => x.w10 === u && (x.turn == null || x.turn >= st.turn)) || e.bp.length > 0 || (st.windows || []).concat(st.pend || []).some(w => w.auto && w.auto.src === u)); };
function whiteCancelW10(st, u) {
  const keep = x => x.w10 !== u, e = st.whiteW10[u];
  if (st.turnRules) st.turnRules = st.turnRules.filter(keep);
  if (st.delayed) st.delayed = st.delayed.filter(keep);
  for (const p of ["p1", "p2"]) for (const c of st.players[p].field) { if (c.fx) c.fx = c.fx.filter(keep); for (const [id, d] of e.bp) if (id === c.uid) c.bp_mod = (c.bp_mod || 0) - d; }
  st.windows = st.windows.filter((w, i) => i === 0 || !(w.auto && w.auto.src === u)); st.pend = (st.pend || []).filter(w => !(w.auto && w.auto.src === u));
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
  if (c.k === "fieldColors") return fieldColors(st, c.who === "op" ? other(p) : p, c.sp);  // 部品 perCnt fieldColors（4期）
  if (c.k === "corezone") { const pl = st.players[c.who === "op" ? other(p) : p]; return (c.zones || [c.zone]).reduce((a, z) => a + (pl.cores[z] || 0), 0); }  // zones：二か所の合計（6期）
  if (c.k === "temoto") return st.players[p].hand.filter(h => h.temoto && cardOk(st, p, null, face(h.no, h.side || "A"), c.f, true)).length;  // 部品 perCnt temoto：自分の手元の〜カードの枚数（7期 BS37-077）
  if (c.k === "trash") return st.players[p].trash.filter(x => { const fa = face(x.no); return (!c.type || fa.kind === c.type) && cardOk(st, p, null, fa, c.f); }).length;
  if (c.k === "field") return selCands(st, p, {who: c.who, type: c.type, f: c.f}, A).filter(u => !(c.f.notSelf && u === A.src)).length;
  if (c.k === "sel") return (A.ctx.sel || []).length;
  if (c.k === "selcost") return (A.ctx.sel || []).reduce((a, u) => { try { const at = cardAt(st, u); return a + (face(at[2].no, at[2].side || "A").cost || 0); } catch (e) { return a; } }, 0);
  return 0;
}
function runAuto0(st, w) {
  const A = w.auto, p = w.player, ab = A.inline || abilityOf(A.no, A.side, A.ab), steps = A.repW1 || (A.prefix ? A.prefix.concat(ab.steps) : ab.steps), ctx = A.ctx;  // A.repW1：部品 repeatW1 で広げた手順列（9期 W1）
  if (!ctx.srcKind) ctx.srcKind = face(A.no, A.side).kind;
  if (!A.logged && ab.burst && !A.inline && !(st.burstOpened || {})[p]) { /* バーストは発動を決める前は、カード名もログに出さない（非公開情報。2026-12-14 ユーザー指摘） */ }
  else if (!A.logged) {
    log(st, p, `（自動）${A.bno ? `${face(A.bno, "A").name}（${face(A.no, A.side).name} に合体）` : face(A.no, A.side).name}：${ab.text.replace(/\n/g, " ")}`); A.logged = true;
    if ((ab.kind !== "magic" && !A.inline) || A.fxLater) A.fxPending = true;  // 画面のカットインは、実際に何かが起きたときに出す（条件が合わず不発なら出さない）
  }
  if (ctx.h0 == null) ctx.h0 = st.players[p].hand.length;  // 出来事 hand_up：この効果で手札が増えた（6期バースト「相手の効果によって相手の手札が増えた後」）
  while (A.pc < steps.length) {
    if (ctx.rdQ) {  // 部品 redirectPick：対象を自分のスピリット1体だけにする？（今の手順より先に聞く）
      const R0 = ctx.rdQ; delete ctx.rdQ; const cands = R0.cands.filter(u => (ctx.sel || []).includes(u));
      if (cands.length && (ctx.sel || []).length >= 2) {
        prompt(st, R0.q, "choose", {reason: `相手の ${face(A.no, A.side).name} の効果が自分のスピリットを対象にした：その効果を受ける自分のスピリット1体を選び、対象をそれだけにする？（選ばなければそのまま）`, cands, n: 1, upto: true, goal: "help", rdQ: R0.q});
        return "wait";
      }
      continue;
    }
    if (ctx.gnQ) {  // 10期 W4 graniW4：対象の持ち主に聞く
      const G = ctx.gnQ; delete ctx.gnQ; ctx.gnDoneW4 = true;
      prompt(st, G.q, "choose", {reason: `相手の ${face(A.no, A.side).name} の効果が自分のスピリットを対象にした：手札のブレイヴを1コスト支払って召喚して守る？（選ばなければそのまま）`, cands: G.cands, n: 1, upto: true, goal: "help", what: "hand", cards: G.cands.map(x => ({uid: x, no: st.players[G.q].hand.find(y => y.uid === x).no})), gnQ: G}); return "wait";
    }
    if (ctx.kgQ) {  // 部品 kagemusha：対象の持ち主に、手札から召喚するか聞く
      const q = ctx.kgQ.q, shin9 = ctx.kgQ.shin; delete ctx.kgQ; const cands = kageCands(st, q, shin9);
      if (cands.length) { prompt(st, q, "choose", {reason: `相手の ${face(A.no, A.side).name} の効果が自分のスピリットを対象にした：【影武者】を召喚して、対象をそのスピリットだけにする？（選ばなければそのまま）`, cands, n: 1, upto: true, goal: "help", what: "hand", cards: cands.map(x => ({uid: x, no: st.players[q].hand.find(y => y.uid === x).no})), kgQ: q}); return "wait"; }
      continue;
    }
    if (ctx.kuQK2) {  // 9期 K2 印 kusemiK2（【煌空蝉】BS43-X03）：対象の持ち主に、煌臨元カードを召喚して対象をそれだけにするか聞く
      const K = ctx.kuQK2; delete ctx.kuQK2; const h = st.players[K.q].field.find(x => x.uid === K.host), cands = h && (ctx.sel || []).includes(h.uid) ? kusemiCandsK2(st, K.q, h) : [];
      if (cands.length) { prompt(st, K.q, "choose", {reason: `相手の ${face(A.no, A.side).name} の効果が ${cnameFc(h)} を対象にした：【煌空蝉】煌臨元カードを召喚して、対象をそのスピリットだけにする？（選ばなければそのまま）`, cands, n: 1, upto: true, goal: "help", what: "kou", cards: cands.map(u => ({uid: u, no: h.kou.find(k => k.uid === u).no})), kuQK2: K}); return "wait"; }
      continue;
    }
    if (ctx.kgPick) {  // 部品 kagemushaTapFree：コストを払うか、ネクサスを疲労させるかを決めて召喚
      const K = ctx.kgPick, c = st.players[K.q].hand.find(x => x.uid === K.uid);
      if (c && K.free === undefined) { const {lv1, cost} = kageCost(st, K.q, c), nx = !ruleFlags(st, K.q, "noFreeSummon").length && !isShinKage(c.no) && kageNexus(st, K.q), canPay = reserveAvail(st.players[K.q]) >= lv1 + cost;
        if (nx && canPay && cost > 0) { prompt(st, K.q, "choose", {reason: `${cnameFc(nx)} を疲労させて、コストを支払わずに召喚する？（選ばなければコストを支払う）`, cands: ["yes"], n: 1, upto: true, goal: "help", what: "yesno", kgFree: true}); return "wait"; }
        K.free = !!nx && !canPay; }
      if (c && K.n === undefined) { const {lv1, cost} = kageCost(st, K.q, c), rest = reserveAvail(st.players[K.q]) - (K.free ? 0 : cost), ns = [...new Set((face(c.no, c.side || "A").levels || []).map(x => Math.max(1, x[1])))].filter(n => n >= lv1 && n <= rest).sort((a, b) => a - b);
        if (ns.length > 1) { prompt(st, K.q, "choose", {reason: `${face(c.no, c.side || "A").name}：置くコアの数を選ぶ（Lv が変わる）`, cands: ns.map(n => `${n}個`), n: 1, upto: false, goal: "help", what: "bsn", kgN: true}); return "wait"; } }
      delete ctx.kgPick; kageSummon(st, A, K.q, K.uid, K.free, K.n); continue;
    }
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
    if (A.ctx.allTarget && s.op === "sel" && s.who !== "me" && s.n === 1 && !s.all) s = Object.assign({}, s, {all: true});  // W5 allTarget
    if (A.patch && A.patch.op === s.op) { s = Object.assign({}, s, A.patch, {f: A.patch.fRep || Object.assign({}, s.f, A.patch.f)}); delete A.patch; }
    if (A.adds) { const i = A.adds.findIndex(a => a.op === s.op); if (i >= 0) { const a = A.adds.splice(i, 1)[0]; s = Object.assign({}, s, {f: Object.assign({}, s.f)});
      if (a.key.startsWith("f.")) { const k = a.key.slice(2); if (s.f[k] != null) s.f[k] += a.add; } else s[a.key] = (s[a.key] || 0) + a.add; } }
    if (s.op === "summon" && s.tc && !s.free && ruleFlags(st, p, "tcFree").some(r => !r.brave || face(A.no, A.side).brave)) { s = Object.assign({}, s, {free: true}); log(st, p, "【トリガーカウンター】の召喚：コストを支払わない"); }  // 部品 tcFree（常時 tgt rule。6期 BS26-066）
    if (s.op === "sel" && s.who === "op" && s.type === "spirit" && s.f && !s.f.ult && !s.f.spu) {  // 部品 uTrigTgtUlt（6期 BS29-002）・srcFamTgtUlt（6期 SD27-005）：「相手のスピリット」の対象にアルティメットも含める
      const sfc = st.players[p].field.find(x => x.uid === A.src), isU = !A.inline && ((abilityOf(A.no, A.side, A.ab) || {}).steps || []).some(t => t.op === "utrig");
      if (sfc && ((isU && sfc.brv && face(sfc.no, sfc.side).kind === "ultimate" && ruleFlags(st, p, "uTrigTgtUlt").some(r => (r.names || []).some(n => face(sfc.no, sfc.side).name.includes(n)))) || (isSpK(face(sfc.no, sfc.side).kind) && ruleFlags(st, p, "srcFamTgtUlt").some(r => (face(sfc.no, sfc.side).families || []).some(x => (r.fams || []).includes(x)))))) s = Object.assign({}, s, {f: Object.assign({}, s.f, {spu: true})}); }
    if (s.op === "sel" && s.f && s.f.notSel0) s = Object.assign({}, s, {f: Object.assign({}, s.f, {notUids: ctx.sel0 || []})});
    if (s.f && (s.f.sameTeam || s.f.sameTeamEv)) { let c0 = null; try { c0 = cardAt(st, s.f.sameTeamEv ? ctx.ev : A.src)[2]; } catch (e) {} s = Object.assign({}, s, {f: Object.assign({}, s.f, {sameTeam: undefined, sameTeamEv: undefined, teamIn: c0 ? teamsOf(face(c0.no, c0.side || "A")) : []})}); }  // 絞り sameTeam／sameTeamEv：このカード／出来事のカードと同じチーム
    if (ctx.exColor && s.op === "sel" && s.exColor) s = Object.assign({}, s, {f: Object.assign({}, s.f, {notColors: [...ctx.exColor]})});
    if (s.op === "act" && s.what === "deck_bottom" && s.tgt === "self" && s.pre && !A.inline && (((abilityOf(A.no, A.side, A.ab) || {}).act) || []).some(x => String(x).includes("アタック"))) {  // 部品【オンステージ】の手直し（6期 BSC18-004・010・039）
      const me = st.players[p].field.find(x => x.uid === A.src);
      if (me && !ctx.onstage) { const fl = staticActive(st, p, me).map(([x]) => x).filter(x => x.op === "flag" && x.tgt === "self"); ctx.onstage = {alt: (fl.find(x => x.k === "onstageTarget") || {}).f || null, draw: fl.filter(x => x.k === "onstageDraw").reduce((a, x) => a + x.v, 0)};
        if (me.state === "up" && st.players[p].field.some(x => staticActive(st, p, x).some(([t]) => t.op === "flag" && t.k === "onstageStaySelf" && t.tgt === "self"))) { me.state = "tapped"; log(st, p, `${cnameFc(me)} を疲労させて、デッキの下に戻したものとして扱う`); ctx.did = true; A.pc++; continue; }  // 部品 onstageStaySelf（7期 BSC23-X02）
        const stay = st.players[p].field.find(x => x.state === "up" && x !== me && staticActive(st, p, x).some(([t]) => t.op === "flag" && t.k === "onstageStay" && t.tgt === "self"));
        if (stay) { stay.state = "tapped"; log(st, p, `${cnameFc(stay)} を疲労させて、${cnameFc(me)} はデッキの下に戻したものとして扱う`); ctx.did = true; A.pc++; continue; } }
    }
    if (ctx.onstage && ctx.onstage.alt && (s.op === "hsel" || s.op === "tsel")) s = Object.assign({}, s, {f: ctx.onstage.alt});
    if (ctx.onstage && ctx.onstage.draw && s.op === "draw") s = Object.assign({}, s, {n: s.n + ctx.onstage.draw});
    if (s.op === "sel" && s.f && s.f.costLeEvN) { const f0 = Object.assign({}, s.f, {costMax: ctx.evN || 0}); delete f0.costLeEvN; s = Object.assign({}, s, {f: f0}); }  // 絞り costLeEvN：出来事の数（オープンしたコスト合計）以下
    if (s.op === "sel" && s.f && s.f.costLeHit != null) { const hc = Math.min(...(ctx.uHits || []).map(h => face(h.no, h.side).cost || 0), 99), f0 = Object.assign({}, s.f, {costMax: hc + s.f.costLeHit}); delete f0.costLeHit; s = Object.assign({}, s, {f: f0}); }  // 絞り costLeHit：コストが（ヒットしたカードのコスト+N）以下（6期 BS26-083）
    if (!A.inline && ["sel", "tsel", "hsel", "mill", "life", "hand"].includes(s.op) && (s.who || ["mill", "life"].includes(s.op))) { const me0 = st.players[p].field.find(x => x.uid === A.src); if (me0 && hasFx(me0, "uMirror") && ((abilityOf(A.no, A.side, A.ab) || {}).steps || []).some(t => t.op === "utrig")) { const w0 = s.who || "op"; s = Object.assign({}, s, {who: w0 === "op" ? "me" : w0 === "me" ? "op" : w0}); } }  // 状態 uMirror（6期 BS26-080）：このUトリガーのヒット効果の「相手」を「自分」にする
    if (s.op === "sel" && s.duel && ruleFlags(st, p, "duelPick").length) s = Object.assign({}, s, {chooser: "me"});  // 部品 duelPick：自分の【一騎打】で相手のスピリットを自分が指定（7期 BS34-005）
    if (s.op === "sel" && s.who === "op" && s.f && s.f.bpMax != null && (steps[A.pc + 1] || {}).what === "destroy" && (["spirit", "magic"].includes(A.inline ? "spirit" : face(A.no, A.side).kind) || (!A.inline && isGod(face(A.no, A.side))))) { const godW5 = !A.inline && isGod(face(A.no, A.side)), sfc = st.players[p].field.find(x => x.uid === A.src), rs = ruleFlags(st, p, "killBpPlus").filter(r => (godW5 ? (r.kindsW5 || []).includes("god") : !r.kindsW5 || (r.kindsW5 || []).includes(A.inline ? "spirit" : face(A.no, A.side).kind)) && !(r.notSrcW5 && sfc && staticActive(st, p, sfc).some(([x]) => x === r)) && (!r.srcF || (sfc && cardOk(st, p, sfc, face(sfc.no, sfc.side), r.srcF, true)))), d = rs.reduce((a, r) => a + (r.v || 0) + (r.perNxW1 ? (r.unitW1 || 0) * st.players[p].field.filter(x => face(x.no, x.side || "A").kind === "nexus" && cardOk(st, p, x, face(x.no, x.side || "A"), r.perNxW1, true)).reduce((t, x) => t + (x.cores || 0), 0) : 0), 0) + (sfc ? stateVal(st, p, sfc, "killBpSelf") : 0); if (d) s = Object.assign({}, s, {f: Object.assign({}, s.f, {bpMax: s.f.bpMax + d})}); if (rs.some(r => r.pierceSuper)) s = Object.assign({}, s, {pierceSuper: true}); }  // srcF：効果を発揮するカードの絞り・pierceSuper：【超装甲】では防げない（7期 BS34-002）  // kindsW5：効く効果の種類（spirit/magic/god＝創界神ネクサス。無ければスピリット・マジック）・notSrcW5：この決まりを持つカード自身の効果には効かない（9期 W5 SD44-CP01）
    if (s.op === "sel" && s.who === "op" && s.f && s.f.costMax != null && (steps[A.pc + 1] || {}).what === "destroy" && ["spirit", "magic"].includes(A.inline ? "spirit" : face(A.no, A.side).kind)) { const sfc = st.players[p].field.find(x => x.uid === A.src), d = ruleFlags(st, p, "killCostPlus").filter(r => !r.srcF || (sfc && cardOk(st, p, sfc, face(sfc.no, sfc.side), r.srcF, true))).reduce((a, r) => a + (r.v || 0), 0); if (d) s = Object.assign({}, s, {f: Object.assign({}, s.f, {costMax: s.f.costMax + d})}); }  // 部品 killCostPlus：「コスト破壊効果」の上限+v（7期 BS34-051）  // 部品 killBpPlus（常時 tgt rule）：自分のスピリット/マジックの効果で破壊できる BP を +v（4期 BS16-061）
    if (s.op === "sel" && s.who === "op" && s.type === "spirit" && s.f && !s.f.ult && !s.f.spu && (steps[A.pc + 1] || {}).tgt === "sel") { const nx = steps[A.pc + 1].what, k = nx === "destroy" && s.f.bpMax != null ? "tgtUltBp" : nx === "tap" ? "tgtUltTap" : null, sfc = k && st.players[p].field.find(x => x.uid === A.src); if (sfc && hasState(st, p, sfc, k)) s = Object.assign({}, s, {f: Object.assign({}, s.f, {spu: true})}); }  // 部品 tgtUltBp／tgtUltTap：このスピリットの「BP破壊効果」「相手への疲労効果」の対象をアルティメットにも広げる（6期 BS26-053 ほか）
    // 部品 kyoka（5期【強化】。常時 tgt rule）：自分の効果の数字を増やす。bpMinus＝BP-の値・mill＝相手のデッキ破棄枚数・tap＝相手を疲労させる体数・untap＝自分を回復させる体数・coreRm＝リザーブに置かせるコアの数
    if (["sel", "mill", "bp", "rmcore"].includes(s.op) && !s.noKyoka) {
      const ky = k => ruleFlags(st, p, "kyokaOff").length ? 0 : ruleFlags(st, p, "kyoka").filter(r => r.v === k && !(r.notUlt && (A.inline ? "spirit" : face(A.no, A.side).kind) === "ultimate")).reduce((a, r) => a + (r.n || 0), 0), nx = (steps[A.pc + 1] || {}).what;
      let add = 0, key = "n";
      if (s.op === "sel" && !s.all && typeof s.n === "number" && s.who === "op" && nx === "tap") add = ky("tap");
      else if (s.op === "sel" && !s.all && typeof s.n === "number" && s.who === "me" && nx === "untap") add = ky("untap");
      else if (s.op === "mill" && typeof s.n === "number") add = ky("mill");
      else if (s.op === "bp" && s.tgt === "sel" && typeof s.d === "number" && s.d < 0) { add = -ky("bpMinus"); key = "d"; }
      else if (s.op === "rmcore" && s.tgt === "sel" && s.to === "reserve" && typeof s.n === "number") add = ky("coreRm");
      if (add) s = Object.assign({}, s, {[key]: s[key] + add});
    }
    if (s.op === "oncename") { A.pc++; continue; }
    if (s.op === "pickMod") { A.pc++; continue; }  // 部品 pickMod（6期 BS27-006）：同じ効果の pick の f に足す（下）
    if (s.op === "pick" && ctx.friendOpened && s.f) { const f1 = friendSetF(st, p, A.src, s.f); if (f1 !== s.f) s = Object.assign({}, s, {f: f1}); }  // 状態 friendSetW4（9期 W4）
    if (s.op === "pick" && ctx.friendCost != null && s.f && (s.f.costIn || s.f.costMax != null || s.f.costMin != null)) {  // costMin も（9期 W4：【フレンド：5以上】）
      const ok = friendCostOk(s.f, ctx.friendCost), f0 = Object.assign({}, s.f, {costMin: undefined, costMax: undefined, costIn: ok ? undefined : [-1]}); s = Object.assign({}, s, {f: f0}); }  // 【フレンド】のコストの書き換え
    if (s.op === "pick") { const pm = steps.find(t => t.op === "pickMod"); if (pm) s = Object.assign({}, s, {f: Object.assign({}, s.f, pm.f)}); }
    if (s.op === "pick" && abKw(ab).startsWith("フレンド")) s = Object.assign({}, s, {f: Object.assign({}, s.f, {_friend: true})});  // W6(8期) friendCost：【フレンド】でオープンしたカードのコストの扱い
    if (s.op === "permod") { (A.adds = A.adds || []).push({op: s.tgt, key: s.key, add: s.add * perCount(st, p, s.cnt, A)}); A.pc++; continue; }
    if (s.f && s.f.costLeBk) { const g = Object.assign({}, s.f, {costMax: ctx.bkCost || 0}); delete g.costLeBk; s = Object.assign({}, s, {f: g}); }  // 絞り costLeBk：直前に braveKill で破壊したブレイヴ以下のコスト（5期 BS23-075）
    if (s.f && s.f.bpEqSel) { let b0 = -1; try { const r0 = cardAt(st, (ctx.sel || [])[0]); b0 = bp(st, r0[0], r0[2]); } catch (e) {} const g = Object.assign({}, s.f, {bpMax: b0, bpMin: b0}); delete g.bpEqSel; s = Object.assign({}, s, {f: g}); }  // 部品：f.bpEqSel＝選んだカードと同じBP（5期 BS19-080）
    if (s.f && s.f.costIn === "$num") s = Object.assign({}, s, {f: Object.assign({}, s.f, {costIn: [ctx.num || 0]})});  // 部品：f.costIn "$num"＝直前の pickCost で指定したコスト（4期 BS14-114）
    if (s.f && s.f.costIn === "$selCost") { let cst = -1; try { const r0 = cardAt(st, (ctx.sel || [])[0]); cst = face(r0[2].no, r0[2].side || "A").cost; } catch (e) {} s = Object.assign({}, s, {f: Object.assign({}, s.f, {costIn: [cst]})}); }  // 部品：f.costIn "$selCost"＝選んだカードと同じコスト（4期 BS16-072・P058）
    if (s.f && Array.isArray(s.f.fam) && s.f.fam.includes("$self")) s = Object.assign({}, s, {f: Object.assign({}, s.f, {fam: s.f.fam.filter(x => x !== "$self").concat(face(A.no, A.side).families || [])})});  // 部品：f.fam "$self"＝このカードと同じ系統（6期【招雷】）
    if (s.op === "hsel" && (steps[A.pc + 1] || {}).via === "shourai" && s.n === 1 && ruleFlags(st, p, "shouraiEach").some(r => r.src === A.src)) s = Object.assign({}, s, {n: 2, upto: true, oneEachCost: true});  // 部品 shouraiEach（6期 BS26-041）：【招雷】でコスト5と6を1体ずつ
    if (s.multN && s.op === "addcore") s = Object.assign({}, s, {n: Math.min(s.multN, s.n * (ctx.mult || 0))});  // 部品 addcore multN：数えた数だけ置く（最大 multN）
    if (s.mult && (s.op === "sel" || s.op === "hsel" || s.op === "hand" || s.op === "tsel")) s = Object.assign({}, s, {n: s.n * (ctx.mult || 0)});
    if (s.mult && !s.all && (s.op === "sel" || s.op === "hsel" || s.op === "hand" || s.op === "tsel") && s.n <= 0) { ctx.sel = []; ctx.did = false; A.pc++; continue; }  // 9期：数が0なら選ばない（「0つ選ぶ」で止まらない）
    if (s.costMaxPlusK2 && s.f && s.f.costMax != null) s = Object.assign({}, s, {f: Object.assign({}, s.f, {costMax: s.f.costMax + (ctx.mult || 0)})});  // 9期 K2 sel の costMaxPlusK2：直前の count の数だけ「コストN以下」を上げる（「煌臨元カード1枚につき、この効果で破壊するコストを+1する」BSC30-015・017）
    if (s.mult && s.op === "pick") { s = Object.assign({}, s, {n: s.n * (ctx.mult || 0)}); if (s.n <= 0) { ctx.did = false; A.pc++; continue; } }  // 9期 W1 部品 pick の mult：直前の count の数だけ選ぶ（0 なら選ばない。BS40-048「系統：「天霊」を持つ自分のスピリットと同じ数まで」）
    if ((s.op === "hsel" || s.op === "tsel" || s.op === "pick") && s.n === 1 && s.type === "spirit" && (steps[A.pc + 1] || {}).op === "summon" && !A.inline && ((abilityOf(A.no, A.side, A.ab) || {}).steps || []).some(t => t.op === "utrig") && ruleFlags(st, p, "uSummon2").some(r => (face(A.no, A.side).name || "").includes(r.v))) s = Object.assign({}, s, {n: 2, upto: true});  // 部品 uSummon2（6期 BS25-013）：Uトリガーの効果で召喚するスピリットカードを2枚にできる
    if (s.op === "sel" && s.who === "op" && s.n === 1 && !s.all && ctx.srcKind === "magic" && s.f && (s.f.spu || s.f.ult)) { const v = Math.max(0, ...ruleFlags(st, p, "magicTgtN").map(r => r.v || 0)); if (v > 1) s = Object.assign({}, s, {n: v}); }  // 決まり magicTgtN（6期）：相手のスピリット/アルティメット1体を対象としたマジックの対象を v 体にする
    if (s.op === "tsel" && s.mult && s.n <= 0) { ctx.sel = []; ctx.did = false; A.pc++; continue; }
    if (s.f && JSON.stringify(s.f).includes('"$color')) s = Object.assign({}, s, {f: JSON.parse(JSON.stringify(s.f).replace(/"\$(color2?)"/g, (m, k) => JSON.stringify(ctx[k] || "?")))});  // 絞りの "$color"／"$color2"：pickcolor で指定した色（4期）
    if (s.f && (s.f.costLeEv || s.f.colorSelfW8 || s.f.bpLeEvLv1 || s.f.costEqSel0 || s.f.costP1Sel0 || s.f.nameSel0 || s.f.bpLeSel0 || s.f.bpLeSel0Lv1W4 || s.f.colorOfSel0W4 || s.f.famOfSel0W4 || s.f.costMaxPlusW4 != null || s.f.costTopOtherW4 || s.f.bpMaxPlusAtkW4 || s.f.costLeSel0 || s.f.costLtEv || s.f.costLeSelf || s.f.costLtSelf || s.f.costLeMyNexus || s.f.costLeMine || s.f.costLeSumMine || s.f.colorSelfSym || s.f.costEqMilled || s.f.bpLeSelf || s.f.bpTopOp || s.f.lvTopOp || s.f.costLowOp || s.f.costTopOp || s.f.bpLowOp || s.f.costEqFam || s.f.bpLeEv || s.f.lvEqSelf || s.f.costLeSyms || s.f.famShareEv || s.f.nameEqSel || s.f.colorKwEv || s.f.coreTopOp || s.f.coreTopAllW7 || s.f.costLeTemoto || s.f.costGtEv || s.f.costLeLife)) s = Object.assign({}, s, {f: resolveF(st, p, A, s.f)});
    if (s.op === "jump") { A.pc += 1 + s.n; continue; }
    if (s.op === "loopStartW2") { ctx.loopW2 = ctx.mult || 0; A.pc += ctx.loopW2 > 0 ? 1 : 1 + s.skip; continue; }  // 部品 loopStartW2・loopW2（9期 W2）：直前の count の数（ctx.mult）だけ、間の手順をくり返す（0 なら skip だけ飛ばす）
    if (s.op === "loopW2") { ctx.loopW2 = (ctx.loopW2 || 0) - 1; if (ctx.loopW2 > 0) A.pc -= s.back; else { delete ctx.loopW2; A.pc++; } continue; }
    if (s.op === "numW2") {  // 部品 numW2（9期 W2）：0〜max（"mult"＝直前の count の数）から数を選ぶ（ctx.num。「好きなだけ」）
      const k = s.max === "mult" ? (ctx.mult || 0) : (s.max || 0);
      if (k <= 0) { ctx.num = 0; A.pc++; continue; }
      const cands = []; for (let i = k; i >= 0; i--) cands.push(`${i}`);
      prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：${s.what || "数を選ぶ"}`, cands, n: 1, upto: false, goal: "help", what: "num"});
      return "wait";
    }
    // 9期 W6：部品 repW6／repEndW6：直前の count の数（ctx.mult）だけ、間の k 個の手順をくり返す（「見せたカード1枚につき、相手のスピリット1体を指定する。それのコア2個を…」：毎回選び直す。同じスピリットも選べる・推定）
    if (s.op === "repW6") { if (ctx.repW6 == null) ctx.repW6 = ctx.mult || 0; if (ctx.repW6 <= 0) { delete ctx.repW6; A.pc += s.k + 2; continue; } ctx.repW6--; A.pc++; continue; }
    if (s.op === "repEndW6") { if ((ctx.repW6 || 0) > 0) { ctx.repW6--; A.pc -= s.k; continue; } delete ctx.repW6; A.pc++; continue; }
    // 9期 W6：部品 countEachW6：選んだ手札（ctx.sel）から、names の名前1つにつき別々の1枚ずつを当てた数（「「A」/「B」を含むカード1枚ずつを相手に見せる」。同じ名前の2枚目は数えない：公式 Q12852）を ctx.mult に
    if (s.op === "countEachW6") { const pl = st.players[p], cs = (ctx.sel || []).map(u => pl.hand.find(x => x.uid === u)).filter(Boolean), hit = (c, nm) => cardOk(st, p, null, face(c.no, c.side || "A"), {nameHas: nm}, true), used = new Map();
      const tryAug = (i, seen) => { for (let j = 0; j < s.names.length; j++) { if (!hit(cs[i], s.names[j]) || seen.has(j)) continue; seen.add(j); if (!used.has(j) || tryAug(used.get(j), seen)) { used.set(j, i); return true; } } return false; };
      let k = 0; for (let i = 0; i < cs.length; i++) if (tryAug(i, new Set())) k++;
      if (cs.length) log(st, p, `手札を相手に見せた：${cs.map(c => face(c.no, c.side || "A").name).join("・")}（${k}枚ぶん）`);
      ctx.mult = k; ctx.did = k > 0; A.pc++; continue; }
    if (s.f && s.f.costLeBurstSeenW6) { const g = Object.assign({}, s.f), no = ctx.revealed; delete g.costLeBurstSeenW6; g.costMax = no ? (face(no).cost || 0) : -1; s = Object.assign({}, s, {f: g}); }  // 9期 W6 絞り costLeBurstSeenW6：直前に見た（burstReveal）バーストのコスト以下（CB01-045）
    if (s.op === "pool") {  // 部品 pool（7期 BS33-029）：置けるコアの総数を控える（ctx.pool）。num の from "pool" で1体ずつ分け、poolSub で減らす
      const pl = st.players[p];
      if (s.what === "rsvSUCores") ctx.pool = pl.cores.reserve + (pl.soul === "reserve" ? 1 : 0) + pl.field.filter(x => ["spirit", "token", "ultimate"].includes(face(x.no, x.side).kind)).reduce((t, x) => t + totalCores(st, p, x), 0);  // リザーブとスピリットとアルティメットにあるコア（ソウルコアも数える）
      else ctx.pool = 0;
      A.pc++; continue;
    }
    if (s.op === "poolSub") { ctx.pool = Math.max(0, (ctx.pool || 0) - (ctx.num || 0)); A.pc++; continue; }
    if (s.op === "count") {  // 「〜N体につき」
      let k = 0;
      if (s.what === "field") k = countUids(st, p, selCands(st, p, {who: s.who, type: s.type, f: s.f}));
      else if (s.what === "selfsym") { const fc = st.players[p].field.find(x => x.uid === A.src); k = fc ? symsOf(fc, st).length : 0; }
      else if (s.what === "selfcore") { const fc = st.players[p].field.find(x => x.uid === A.src); k = fc ? totalCores(st, p, fc) : 0; }
      else if (s.what === "selfLv") { const fc = st.players[p].field.find(x => x.uid === A.src); k = fc ? level(st, p, fc) : (((st.lastDestroy || {})[A.src] || {}).lv || 0); }  // 破壊時は破壊されたときの Lv（3期 ヤン・オーガ）
      else if (s.what === "atkSym") { const b = st.battle; let fc = null; try { fc = b && cardAt(st, b.attacker)[2]; } catch (e) {} k = fc ? symsOf(fc, st).length : 0; }  // 部品 count atkSym：アタックしているスピリットのシンボルの数（3期 蛇教徒の宮殿）
      else if (s.what === "selfBrv") { const fc = st.players[p].field.find(x => x.uid === A.src); k = bravesOf(fc).length; }  // 部品 count selfBrv：このスピリットのブレイヴの数（3期）  // 部品：このスピリットのLvと同じ数（2期 BS09-018）
      else if (s.what === "selfbp") { const fc = st.players[p].field.find(x => x.uid === A.src); k = fc ? bp(st, p, fc) : 0; }
      else if (s.what === "sel") k = ctx.sel.length;
      else if (s.what === "fieldBp") k = selCands(st, p, {who: s.who, type: s.type, f: s.f}).reduce((a, u) => { try { const at = cardAt(st, u); return a + bp(st, at[0], at[2]); } catch (e) { return a; } }, 0);  // 部品 count fieldBp：条件に合う場のスピリットのBP合計（6期 BS26-044）
      else if (s.what === "selBp") k = (ctx.sel || []).reduce((a, u) => { try { const at = cardAt(st, u); return a + bp(st, at[0], at[2]); } catch (e) { return a; } }, 0);  // 部品 count selBp：選んだスピリットのBP（3期 武神獣ディアル・ユキムラ）
      else if (s.what === "evSpirits") { k = (ctx.evCards || []).filter(u => { try { const f = face(cardAt(st, u)[2].no); return f.kind === "spirit" && !f.brave; } catch (e) { return false; } }).length; }  // 8期W3：出来事で破棄されたスピリットカードの枚数
      else if (s.what === "vanishedNow") { ruleProcess(st); k = (ctx.sel || []).filter(u => { try { return cardAt(st, u)[1] !== "field"; } catch (e) { return true; } }).length; }  // 部品：この効果で消滅した数（3期 双魚賊神ピスケガレオン）
      else if (s.what === "evKwN") { let c0 = null; try { c0 = cardAt(st, ctx.ev)[2]; } catch (e) {} const m = c0 && (face(c0.no, c0.side).effect || "").replace(/[０-９]/g, z => String.fromCharCode(z.charCodeAt(0) - 0xFEE0)).match(new RegExp("【" + s.kw + "[:：](\\d+)】")); k = m ? +m[1] : 0; }  // 出来事のカードの【X：N】の N（2期 颶風高原）
      else if (s.what === "ophand") k = st.players[other(p)].hand.length;
      else if (s.what === "opHandKindW8") { const h = st.players[other(p)].hand; if (!ctx.opHandSeenW8) { ctx.opHandSeenW8 = true; log(st, p, `相手の手札を見た：${h.map(c => face(c.no, c.side || "A").name).join("・") || "なし"}`); } k = h.filter(c => (face(c.no, c.side || "A").kind === "spirit") === !s.notSpirit).length; }  // 部品 count opHandKindW8：相手の手札のスピリットカード（notSpirit：それ以外）の枚数。マジックとしても扱うスピリットカードはスピリットカード（Q&A CB04-035）
      else if (s.what === "selKilledLvW8") k = (ctx.sel || []).reduce((t, u) => { let z = null; try { z = cardAt(st, u)[1]; } catch (e) {} const d = (st.lastDestroy || {})[u]; return t + (z !== "field" && d && d.turn === st.turn ? d.lv || 0 : 0); }, 0);  // 部品 count selKilledLvW8：この効果で破壊したスピリットの（破壊されたときの）Lv（9期 W8 CB04-X02）
      else if (s.what === "myhand") k = st.players[p].hand.length;
      else if (s.what === "teamKinds") k = new Set(st.players[p].field.filter(x => isSpK(face(x.no, x.side).kind)).flatMap(x => teamsOf(face(x.no, x.side || "A")))).size;  // 自分のスピリットのチーム名の種類の数（7期 BSC23-039。推定）
      else if (s.what === "evBraves") { let at = null; try { at = cardAt(st, ctx.ev); } catch (e) {} k = at ? bravesOf(at[2]).length : 0; }  // 出来事のスピリットのブレイヴの数（7期 BSC23-X01）
      else if (s.what === "deckTenW4") k = Math.floor(st.players[p].deck.length / 10);  // 10期 W4：自分のデッキ10枚につき
      else if (s.what === "stayNW4") k = stayNW4(st, p, s.names);  // 10期 W4 count stayNW4
      else if (s.what === "songs") k = (st.players[p].stay || []).filter(isSongFc).length;  // 自分のフィールドにある【歌】を持つマジックカードの枚数（7期 BSC23）
      else if (s.what === "symColorsF") k = new Set(st.players[p].field.filter(x => cardOk(st, p, x, face(x.no, x.side), s.f || {}, true)).flatMap(x => symsOf(x, st))).size;  // 条件に合う自分のスピリットのシンボルの色の数（7期 BS34-009）
      else if (s.what === "ophandOver") k = Math.max(0, st.players[other(p)].hand.length - (s.keep || 0));  // 相手の手札が keep 枚を超えている分（7期 BSC24-039）
      else if (s.what === "selLv") { try { const at = cardAt(st, (ctx.sel || [])[0]); k = level(st, at[0], at[2]); } catch (e) { k = 0; } }  // 選んだスピリットの Lv（7期 BSC24-X03）
      else if (s.what === "selfBraves") { const fc = st.players[p].field.find(x => x.uid === A.src); k = bravesOf(fc).length; }  // 部品 count selfBraves：このスピリットと合体しているブレイヴの数（6期 BS29-X03）  // 部品 count myhand：自分の手札の枚数（6期 BSC19-X02）
      else if (s.what === "symColors") k = symColors(st, s.who === "op" ? other(p) : p).size;  // 部品 count symColors：シンボルの色の数（7期）
      else if (s.what === "fieldColors") k = fieldColors(st, s.who === "op" ? other(p) : p, s.sp);  // 部品 count fieldColors：フィールドの色の数（4期）
      else if (s.what === "bursts") k = [p, other(p)].filter(q => { const b = st.players[q].burst; return b && !b.open && (s.who !== "op" || q !== p); }).length;  // 部品 count bursts：自分と相手のセットしているバーストの数（4期。who op は相手だけ）
      else if (s.what === "foeSym") { const b = st.battle, me = A.src; let u = b && (b.attacker === me ? b.blocker : b.attacker); if (b && b.attacker !== me && b.blocker !== me) u = null; let fc = null; try { fc = u && cardAt(st, u)[2]; } catch (e) {} k = fc && (!s.fused || fc.brv) ? symsOf(fc, st).length : 0; }  // 部品 foeSym：バトルしている相手のスピリットのシンボルの数（3期 ストライク・ジークヴルム・ノヴァ系）
      else if (s.what === "allcores") { const q2 = s.who === "op" ? other(p) : p, pl = st.players[q2]; k = pl.field.reduce((a, fc) => a + totalCores(st, q2, fc), 0) + pl.cores.trash + pl.cores.reserve + (["trash", "reserve"].includes(pl.soul) ? 1 : 0); }  // フィールド・トラッシュ・リザーブのコアの合計
      else if (s.what === "per") k = perCount(st, p, s.cnt, A);
      else if (s.what === "drawn") k = ctx.drawn || 0;
      else if (s.what === "evN") k = ctx.evN || 0;
      else if (s.what === "evUnder") k = ctx.evUnder || 0;
      else if (s.what === "evCost") k = ctx.evCost || 0;  // 部品 count evCost：出来事のカード（破壊されたスピリットなど）のコスト（P14-06）  // 部品 count evUnder：出来事のスピリット/アルティメットの下にあったカードの枚数（BS27-071）
      else if (s.what === "atkerCost") { const b = st.battle; let fc = null; try { fc = b && cardAt(st, b.attacker)[2]; } catch (e) {} k = fc ? curCost(st, b.player, fc) : 0; }  // 8期 BS38-047：アタックしているスピリット/アルティメットのコスト
      else if (s.what === "rmGot") k = ctx.rmGot || 0;  // 8期 BS38-051：直前の rmcore で取り除いたコアの数
      else if (s.what === "summonN") k = ctx.summonN || 0;  // 8期 BS38-RV015：直前の summon で召喚した数
      else if (s.what === "evHits") k = (ctx.uHits || []).length;  // 8期 BS38-061：出来事の Uトリガーのヒット回数
      else if (s.what === "picked") k = (ctx.lastPicked || []).length;  // 部品 count picked：この効果でオープンから手札に加えた枚数（7期 BS41-022）
      else if (s.what === "selCost") k = (ctx.sel || []).reduce((t, u) => { try { const at = cardAt(st, u); return t + (face(at[2].no, at[2].side || "A").cost || 0); } catch (e) { return t; } }, 0);  // 部品 count selCost：この効果で選んだ（破壊した）カードのコストの合計（7期 BS40-095）
      else if (s.what === "symDiff") { const b = st.battle, me = A.src; let u = b && (b.attacker === me ? b.blocker : b.attacker); if (b && b.attacker !== me && b.blocker !== me) u = null; let fc = null, mc = null; try { fc = u && cardAt(st, u)[2]; mc = cardAt(st, me)[2]; } catch (e) {} k = fc && mc ? Math.max(0, symsOf(mc, st).length - symsOf(fc, st).length) : 0; }  // 部品 count symDiff：バトルしている相手よりこのスピリットのシンボルが多い数（7期 BS39-RV X01）
      else if (s.what === "evSrcCost") { try { const at = cardAt(st, ctx.evSrc); k = face(at[2].no, at[2].side || "A").cost || 0; } catch (e) { k = 0; } }  // 部品 count evSrcCost：出来事を起こしたカード（Uトリガーを発揮したアルティメットなど）のコスト（7期 BS39-RV020）
      else if (s.what === "milledKind") k = (ctx.milled || []).filter(u => { try { return face(cardAt(st, u)[2].no).kind === s.kind; } catch (e) { return false; } }).length;  // 6期 BS24-084：この効果で破棄された〜カードの枚数
      else if (s.what === "distinctName") k = new Set(st.players[p].field.filter(x => isSpK(face(x.no, x.side).kind) && cardOk(st, p, x, face(x.no, x.side), s.f || {}, true)).map(x => face(x.no, x.side).name)).size;  // 部品 count distinctName：カード名の異なるスピリットの数（BS37）
      else if (s.what === "temoto") k = st.players[p].hand.filter(c => c.temoto && cardOk(st, p, null, face(c.no, c.side || "A"), Object.assign({}, s.f, {temoto: undefined}), true)).length;  // 部品 count temoto：手元のカード（【アクセル】を持つ）の数（7期）
      else if (s.what === "temotoW1") k = st.players[s.who === "op" ? other(p) : p].hand.filter(c => c.temoto).length;  // 10期 W1 count temotoW1：who の手元のカードの数
      else if (s.what === "openOpW4") k = (ctx.openOp || []).filter(u => { const c = st.players[other(p)].deck.find(x => x.uid === u); if (!c) return false; const fa = face(c.no, c.side || "A"); return (!s.type || fa.kind === s.type) && cardOk(st, other(p), null, fa, s.f || {}, true); }).length;  // 部品 count openOpW4（9期 W4）：openOpW4 でオープンした相手のカードのうち f に合う枚数
      else if (s.what === "openF") k = (ctx.open || []).filter(u => { const c = st.players[p].deck.find(x => x.uid === u); if (!c) return false; const fa = face(c.no); return (!s.type || fa.kind === s.type) && cardOk(st, p, null, fa, s.f || {}, true); }).length;  // 部品 count openF：オープンしたカードのうち f（type）に合う枚数（5期 BS20-036）
      else if (s.what === "underAll") { const tq = s.who === "op" ? other(p) : p; k = st.players[tq].field.filter(x => isSpK(face(x.no, x.side).kind) && cardOk(st, p, x, face(x.no, x.side), s.f || {}, true)).reduce((t, x) => t + (x.under || []).length, 0); }  // 部品 count underAll：そのスピリット/アルティメットすべての下にあるカードの合計枚数（BS27-X01・BS29-X04）
      else if (s.what === "num") k = ctx.num || 0;  // 部品 count num：直前の num で選んだ個数（5期 BS23-059「置いたコア1個につき」）
      else if (s.what === "actN") k = ctx.actN || 0;
      else if (s.what === "actChg") k = ctx.actChg || 0;  // 部品 count actChg：直前の act で実際に状態が変わった数（「この効果で回復したスピリット1体につき」6期 BS24-108）  // 部品 count actN：直前の act（疲労・破壊・手札に戻すなど）でできた数（5期）
      else if (s.what === "blockerCost") { const b = st.battle; let fc = null; try { fc = b && b.blocker && cardAt(st, b.blocker)[2]; } catch (e) {} k = fc ? face(fc.no, fc.side).cost || 0 : 0; }  // 部品 count blockerCost：ブロックしたスピリットのコスト（3期 冥府魔神オブシディオン）
      else if (s.what === "famShare") { let fa0 = null; try { const at = cardAt(st, (ctx.sel || [])[0]); fa0 = face(at[2].no, at[2].side || "A"); } catch (e) {} k = fa0 ? st.players[p].field.filter(x => isSpK(face(x.no, x.side).kind) && (face(x.no, x.side).families || []).some(y => (fa0.families || []).includes(y))).length : 0; }  // 選んだスピリットと同じ系統を持つ自分のスピリットの数（そのスピリットも数える・推定。2期 フレンドリーパワー）
      else if (s.what === "funsaiGot") { const L = st.funsaiLast; k = L && L.turn === st.turn && L.src === A.src ? L.nos.length : 0; }  // この【粉砕】で破棄した枚数（2期 鍛冶王サイク・ブロス）
      else if (s.what === "milledKind") { k = (ctx.milled || []).filter(u => { try { const kd = face(cardAt(st, u)[2].no).kind; return s.kind === "spirit" ? isSpK(kd) : kd === s.kind; } catch (e) { return false; } }).length; }  // この効果で破棄した〜カードの数（7期 BS36-051）
      else if (s.what === "funsaiKind") { const L = st.funsaiLast; k = L && L.turn === st.turn && L.src === A.src ? L.nos.filter(no => face(no).kind === s.kind).length : 0; }  // アムブローズ
      else if (s.what === "funsaiN") { const me = st.players[p].field.find(x => x.uid === A.src); k = me ? level(st, p, me) + staticActive(st, p, me).filter(([x]) => x.op === "flag" && x.k === "funsaiPlus" && x.tgt === "self").reduce((a, [x]) => a + x.v, 0) + ruleFlags(st, p, "funsaiPlus").reduce((a, x) => a + x.v, 0) : 0; }  // ランドルフ
      else if (s.what === "uCost") k = ctx.uCost || 0;  // 部品 count uCost：【Uトリガー】でトラッシュに置いたカードのコストの合計（6期）
      else if (s.what === "kouN") { const me = st.players[p].field.find(x => x.uid === A.src); k = me ? (me.kou || []).filter(x => !s.f || cardOk(st, p, null, face(x.no, x.side || "A"), s.f, true)).length : 0; }  // f：その煌臨元カードの絞り（9期 担当 K）  // 部品 count kouN：このスピリットの煌臨元カードの数
      else if (s.what === "trashN") { const tq = s.who === "op" ? other(p) : p; k = st.players[tq].trash.filter(c => { const fa = face(c.no, c.side || "A"); return typeOk(fa.kind, s.type, s.f) && cardOk(st, p, null, fa, Object.assign({_trash: true}, s.f || {}), true); }).length; }  // 部品 count trashN：トラッシュにある（条件の）カードの枚数（7期 BS35-020）
      else if (s.what === "myCount") k = st.players[p].count || 0;  // 部品 count myCount：自分のカウント（「カウントNにつき」。7期〜）
      else if (s.what === "uhit") k = ctx.uhit || 0;  // 部品 count uhit：ヒットしたUトリガーの回数（6期【WUトリガー】）
      else if (s.what === "tiredDiff") { const t = q => st.players[q].field.filter(x => isSpK(face(x.no, x.side).kind) && x.state !== "up").length; k = Math.max(0, t(p) - t(other(p))); }  // セイムタイアード
      else if (s.what === "summonedW1") k = ctx.summonedW1 || 0;  // 9期 W1 部品 count summonedW1：この効果で召喚した数（BS41-CP05「この効果で召喚したスピリット1体につき」）
      else if (s.what === "splitW1") k = ctx.splitW1 || 0;  // 9期 W1 部品 count splitW1：この効果で分離したブレイヴの数（SD39-014「この効果で分離したブレイヴ1つにつき」）
      else if (s.what === "selGone") k = (ctx.sel || []).filter(u => { try { return cardAt(st, u)[1] !== "field"; } catch (e) { return true; } }).length;  // この効果で場を離れた数
      else if (s.what === "seljinari") k = (ctx.sel || []).reduce((a, u) => { try { const at = cardAt(st, u), mm = (face(at[2].no, at[2].side || "A").effect || "").match(/【地鳴：(\d+)】/); return a + (mm ? +mm[1] : 0); } catch (e) { return a; } }, 0);
      if (s.what === "milledFW6") k = (ctx.milled || []).filter(u => { try { const fa = face(cardAt(st, u)[2].no); return typeOk(fa.kind, s.type, s.f) && cardOk(st, p, null, fa, s.f || {}, true); } catch (e) { return false; } }).length;  // 9期 W6 count milledFW6：この効果で破棄したカードのうち type・f に合う枚数（CB01-025）
      if (s.max != null) k = Math.min(k, s.max);  // count max：上限（3期 巨人船長イアソン「上限8枚」）
      if (s.what === "bpDiff") k = (st.lastBpKill || {}).diff || 0;  // bpDiff：BP比べで上まわった BP（4期 BS17-009）
      ctx.mult = Math.floor(k / s.per); if (s.multMax != null) ctx.mult = Math.min(ctx.mult, s.multMax); A.pc++; continue;  // multMax：数の上限（「上限3個」）
    }
    if (s.op === "hsel") {  // 自分の手札から選ぶ
      if (s.minusMultW6) s = Object.assign({}, s, {n: Math.max(0, s.n - (ctx.mult || 0))});  // 9期 W6：選ぶ枚数から直前の count の数を引く（「見せたカード1枚につき、この効果で破棄する手札の枚数を-1枚する」CB01-043）
      if (s.reduceIf && condOk(st, p, s.reduceIf.c, A.src)) s = Object.assign({}, s, {n: Math.max(0, s.n - s.reduceIf.d)});  // 7期：破棄する枚数を-N（BS31-112）
      if (s.who !== "op" && !s.alsoTrash && (steps[A.pc + 1] || {}).what === "discard" && !A.inline) { const sf = face(A.no, A.side), d = isSpK(sf.kind) ? ruleFlags(st, p, "discardMinus").filter(r => (sf.attributes || "").includes(r.color || "")).reduce((a, r) => a + (r.v || 1), 0) : 0; if (d && s.n > 0) { s = Object.assign({}, s, {n: Math.max(0, s.n - d)}); log(st, p, `${sf.name}：自分のスピリット/アルティメットの効果で破棄する手札が${d}枚減る`); if (!s.n) { ctx.sel = []; ctx.did = false; A.pc += 2; continue; } } }  // 部品 discardMinus：自分の color のスピリット/アルティメットの効果で破棄する自分の手札の枚数を-N（6期 BS28-071）
      const hp = s.who === "op" ? other(p) : p, pl = st.players[hp], srcName = face(A.no, A.side).name, sh = (steps[A.pc + 1] || {}).via === "shourai";  // who op：相手の手札を見て選ぶ（2期 関将龍皇ドラグロン）
      if (sh && !s.alsoTrash && ruleFlags(st, p, "shouraiTrash").length) s = Object.assign({}, s, {alsoTrash: true});  // 部品 shouraiTrash：自分のスピリットの【招雷】でトラッシュのスピリットカードも召喚できる（6期 BS27-045）
      const cands = (s.alsoTrash ? pl.hand.concat(pl.trash) : pl.hand).filter(c => { const fa = handFace(st, hp, face(c.no), sh);  // alsoTrash：手札/トラッシュから（4期 BS16-X05）
        if (s.goudatsu) return fa.kind === "magic" || (ruleFlags(st, p, "goudatsuAccel").length > 0 && isSpK(fa.kind) && (fa.abilities || []).some(a => a.asMagic));  // 8期W3【強奪】
        if (!typeOk(fa.kind, s.type, s.f)) return false;
        if (hp !== p && !ruleFlags(st, hp, "noHandImmuneW1").length && (face(c.no, c.side || "A").abilities || []).some(ab => ab.zone === "hand" && ab.kind === "static" && (ab.steps || []).some(t => t.k === "handImmune"))) return false;
        if (hp !== p && ruleFlags(st, hp, "handImmuneF").some(r => cardOk(st, hp, null, face(c.no, c.side || "A"), r.f || {}, true))) return false;  // 10期 W1 handImmuneF：手札の f のカードは相手の効果を受けない（BS46-090）
        // 部品 handImmune（7期 BS45-021 ほか）：手札にあるこのカードは相手の効果を受けない
        if (s.f.costLeTrash && fa.cost > pl.cores.trash + (pl.soul === "trash" ? 1 : 0)) return false;  // ディバインウィンド
        if (s.timing && !fa.abilities.some(a => a.kind === "magic" && a.timing.includes(s.timing))) return false;
        if (s.f.notSameName && fa.name === srcName) return false;
        if (s.f.notSrcW5 && c.uid === A.src) return false;  // 絞り notSrcW5（9期 W5 SD41-002）：この効果のカード自身は選ばない
        if (s.handTemoto && pl.hand.includes(c) && !c.temoto) return false;  // 部品 handTemoto：手札のうち手元のカードだけ（トラッシュは全部。「手元/トラッシュにある」6期 BSC18-035）
        if (s.notSrc9W3 && c.uid === A.src) return false;  // 9期 W3：このカード自身は選ばない（BS43-074）
        if (s.f.notTemoto && c.temoto) return false;  // 絞り notTemoto：まだ手元に無い手札だけ（7期 W4 BS32-068）
        if (s.f.temoto && !c.temoto) return false;  // 手元のカードだけ（7期。【アクセル】で手元に置いたもの）
        if (cardOk(st, p, null, fa, s.f)) return true;
        const nx = steps[A.pc + 1];  // 「自分が【Fチェンジ】を発揮する時、〜なら、コストNにできる」
        if (nx && nx.via === "fchange") for (const a of fa.abilities) for (const x of a.kind === "static" ? a.steps : []) if (x.op === "fchangeCost" && condOk(st, p, x.c, null) && cardOk(st, p, null, Object.assign({}, fa, {cost: x.set}), s.f)) return true;
        return false; }).map(c => c.uid);
      if (!cands.length) { ctx.sel = []; ctx.did = false; A.pc++; continue; }
      if (s.nSel0Cores) { let k = 0; try { const [q, , fc] = cardAt(st, (ctx.sel0 || [])[0]); k = totalCores(st, q, fc); } catch (e) {} s = Object.assign({}, s, {n: Math.min(s.n, k)}); }  // ダンスマカブル：そのスピリットのコアの数まで
      if (s.nOpSp) s = Object.assign({}, s, {n: Math.min(s.n, st.players[other(p)].field.filter(x => isSpK(face(x.no, x.side).kind)).length)});  // ケツァルカトル：相手のスピリットの数まで
      if (s.nReserve) s = Object.assign({}, s, {n: Math.min(s.n, Math.floor(pl.cores.reserve / s.nReserve))});  // セラフィー：払える数まで
      if (s.n <= 0) { ctx.sel = []; ctx.did = false; A.pc++; continue; }
      if (!s.upto && cands.length <= s.n) { const nx = steps[A.pc + 1] || {}; if (nx.op === "act" && nx.what === "discard" && nx.tgt === "sel") log(st, hp, `${srcName}：${s.type || Object.keys(s.f || {}).length ? "対象の" : ""}手札が${cands.length}枚で${s.n}枚以下なので、選ばずにすべて破棄する`);  // 自動で選んだ理由をログに出す（2026-12-21 ディアボリカ・マンティスの報告）
        ctx.sel = cands; ctx.did = true; A.pc++; if (s.reveal) log(st, p, "手札を見せた：" + cands.map(u => cname(st, u)).join("・")); continue; }
      prompt(st, s.chooser === "op" ? hp : p, "choose", {reason: `${face(A.no, A.side).name}：${ab.text}`.slice(0, 200) + `（${s.alsoTrash ? "手札/トラッシュ" : "手札"}から${s.n}枚${s.upto ? "まで" : ""}）`, cands, n: s.n, upto: !!s.upto, goal: "help",
        what: "hand", cards: cands.map(u => ({uid: u, no: pl.hand.concat(s.alsoTrash ? pl.trash : []).find(x => x.uid === u).no}))});
      return "wait";
    }
    if (s.op === "num") {  // 「コアを好きなだけ置く」：個数を選ぶ
      const from = s.from === "pool" ? {cores: ctx.pool || 0} : s.from === "self" ? st.players[p].field.find(x => x.uid === A.src) : s.from === "reserve" ? {cores: st.players[p].cores.reserve} : s.from === "life" ? {cores: st.players[p].cores.life} : s.from === "trash" ? {cores: st.players[p].cores.trash + (st.players[p].soul === "trash" ? 1 : 0)} : s.from === "trashNSW1" ? {cores: st.players[p].cores.trash} : s.from === "pair" ? {cores: (ctx.sel || []).reduce((t, u) => { try { return t + (cardAt(st, u)[2].cores || 0); } catch (e) { return t; } }, 0) - 1} : s.from === "mine" ? {cores: st.players[p].cores.reserve + st.players[p].field.reduce((t, x) => t + (x.cores || 0), 0)} : st.players[p].field.find(x => (ctx.sel || []).includes(x.uid));  // from mine：自分のフィールド/リザーブのコアの数（3期 BS10-103）
      const k = from ? Math.min(s.max, Math.max(0, from.cores) + (from.uid && st.players[p].soul === from.uid ? 1 : 0)) : 0, lo = s.min || 0;  // ソウルコアもコアの数に入れる
      if (!k || !(ctx.sel || []).length && (s.from === "reserve" || s.from === "mine") && !s.self) { ctx.num = 0; A.pc++; continue; }
      if (k === lo || s.all) { ctx.num = k; A.pc++; continue; }  // all：すべて（聞かない）
      const keep1 = s.from === "self" ? 1 : 0, cands = []; for (let i = k; i >= lo; i--) cands.push(`コア${i}個`);
      if (s.from === "reserve") cands.reverse();  // 相手役は少なく置く
      if (keep1 && k > 1) cands.unshift(cands.splice(1, 1)[0]);  // 相手役は「1個残す」を先に
      prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：置くコアの数を選ぶ`, cands, n: 1, upto: false, goal: "help", what: "num"});
      return "wait";
    }
    if (s.op === "burstCardSel") {  // 部品 burstCardSel（4期）：このバースト発動時に破壊された自分のカード（トラッシュにあるもの）を対象にする。f：その絞り（BS14-103・BS15-073）
      const be = st.burstEv && st.burstEv[p], tc = be && be.card && st.players[p].trash.find(x => x.uid === be.card.uid);
      ctx.sel = tc && cardOk(st, p, null, face(tc.no, tc.side || "A"), s.f || {}, true) ? [tc.uid] : []; ctx.did = ctx.sel.length > 0; A.pc++; continue;
    }
    if (s.op === "changeSelW8") {  // 部品 changeSelW8（9期 W8【チェンジ】）：入れ替える自分のスピリットを選ぶ（選ばなければ破棄）。asSummon：入れ替えるかわりに召喚する（CB04-X03）
      const pl = st.players[p]; let at = null; try { at = cardAt(st, A.src); } catch (e) {}
      const cands = at && at[0] === p && at[1] !== "field" ? pl.field.filter(fc => fc.uid !== A.src && cardOk(st, p, fc, face(fc.no, fc.side || "A"), s.f, true)).map(fc => fc.uid) : [];
      if (!cands.length) { if (at && at[1] !== "field") log(st, p, `${face(A.no, A.side).name}：【チェンジ】で入れ替えられる自分のスピリットがいない`); ctx.sel = []; A.pc++; continue; }
      if (s.asSummon) prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：入れ替えずに、コストを支払わずに召喚する？（しなければ破棄する）`, cands: ["yes"], n: 1, upto: true, goal: "help", what: "yesno"});
      else prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}【チェンジ】：回復状態で入れ替える自分のスピリットを選ぶ（選ばなければこのカードを破棄する）`, cands, n: 1, upto: true, goal: "help", what: "field"});
      return "wait";
    }
    if (s.op === "pickCost") {  // 部品 pickCost（4期）：コスト1つを指定する（ctx.num に。turnRule の "$num" で使う）
      prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：コストを1つ指定する`, cands: (s.list || [3, 4, 5, 2, 6, 7, 1, 8, 0, 9, 10]).filter(i => s.max == null || i <= s.max).map(i => `コスト${i}`), n: 1, upto: false, goal: "help", what: "num"});
      return "wait";
    }
    if (s.op === "selfDiscard") {  // 部品 selfDiscard（4期）：手札にあるこのカードを破棄する（手札から使う起動効果のコスト）
      let at = null; try { at = cardAt(st, A.src); } catch (e) {}
      if (!at || at[1] !== "hand" || at[0] !== p) { ctx.did = false; A.pc = 1e9; continue; }
      moveCard(st, A.src, "trash", p); fx(st, "move", p, [at[2]], {from: "hand", to: "trash"}); log(st, p, `手札の ${face(at[2].no, at[2].side || "A").name} を破棄した`); ctx.did = true; A.pc++; continue;
    }
    if (s.op === "forceBlockWith") { const u = (ctx.sel || [])[0]; let at = null; try { at = u && cardAt(st, u); } catch (e) {} if (st.battle && !st.battle.blocker && at && at[1] === "field") { st.battle.forceBlock = u; st.battle.blkOwner = at[0]; log(st, p, `${cnameFc(at[2])} でブロックすることになった`); ctx.did = true; } else ctx.did = false; A.pc++; continue; }  // 部品 forceBlockWith：そのスピリットでブロックする（4期 BS18-082）
    if (s.op === "fillLife") { const pl = st.players[p], k = ruleFlags(st, p, "noLifeCore").length ? 0 : Math.max(0, Math.min(s.n - pl.cores.life - (pl.soul === "life" ? 1 : 0), pl.cores.reserve)); if (k) { pl.cores.reserve -= k; pl.cores.life += k; log(st, p, `リザーブのコア${k}個をライフへ（ライフ ${pl.cores.life + (pl.soul === "life" ? 1 : 0)}）`); fireEvent(st, "life_up", {owner: p, by: p, n: k}); } A.pc++; continue; }  // 部品 fillLife：ライフが n になるまでリザーブからコアを置く（4期 ロード・ドラゴン・セイバー。推定：フィールドのコアは使わない）
    if (s.op === "ctxReset") { ctx.sel = []; ctx.did = true; A.pc++; continue; }  // 部品 ctxReset：前置きの手順（magicTax の破棄）の選択を消して本文へ
    if (s.op === "tapDownTo") { const k = selCands(st, p, {who: s.who, type: "spirit", f: {state: "up"}}, A).length - s.n; if (k > 0) A.patch = {op: "sel", n: k}; else A.pc += 2; A.pc++; continue; }  // 部品 tapDownTo：回復状態のスピリットが n 体になるように疲労させる（次の sel の数を決める。4期 BS17-072）
    if (s.op === "pickStep") { prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：行うステップを選ぶ`, cands: ["ドローステップ", "リフレッシュステップ", "メインステップ"], n: 1, upto: false, goal: "help", what: "pick1"}); return "wait"; }  // 部品 pickStep（4期 BS15-X04）
    if (s.op === "addcore" && s.to === "life" && s.from !== "trash" && A.seimeiNo !== A.pc && !A.inline && ruleFlags(st, p, "seimeiAlt").length && !!abilityOf(A.no, A.side, A.ab) && (abilityOf(A.no, A.side, A.ab).line || "").includes("【聖命】") && (st.players[other(p)].cores.life > 0)) {  // 部品 seimeiAlt（5期 BS22-X05）：【聖命】で自分のライフが増えるかわりに、相手のライフのコア1個を相手のトラッシュに置ける
      prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：【聖命】のかわりに、相手のライフのコア1個を相手のトラッシュに置く？`, cands: ["自分のライフにコアを置く", "相手のライフのコア1個を相手のトラッシュに置く"], n: 1, upto: false, goal: "help", what: "pick1"});
      return "wait";
    }
    if (W9W3P[s.op]) { const r = W9W3P[s.op](st, p, s, A, ctx); if (r === "wait") return "wait"; A.pc++; continue; }  // 9期 W3 の選ぶ手順
    if (s.op === "choice") {  // 「Aか、Bを指定する」で数が違う：どちらにするか選ぶ
      prompt(st, s.who === "op" ? other(p) : p, "choose", {reason: `${face(A.no, A.side).name}：${s.q}`, cands: [s.a, s.b], n: 1, upto: false, goal: "help", what: "pick1"});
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
        if ((fa.kind === "nexus" && nexusSafe(st, q, fc, p)) || noFxDestroy(st, q, fc, p, ctx.srcKind)) continue; if (destroyCard(st, p, fc.uid)) k++; }
      ctx.did = k > 0; A.pc++; flushPend(st); ruleProcess(st); if (st.winner) return "done"; continue;
    }
    if (s.op === "pickfam") {  // 1期 音鳥クルーク：好きな系統1つ（自分のカードの効果に書かれた系統を先に）
      const cnt = {}, pl = st.players[p];
      for (const c of s.deckBraveW1 ? pl.deck.filter(x => face(x.no, x.side || "A").brave) : s.fieldTapped ? pl.field.filter(x => x.state !== "up" && isSpK(face(x.no, x.side).kind)) : s.fieldOp ? st.players[other(p)].field.filter(x => isSpK(face(x.no, x.side).kind)) : pl.hand.concat(pl.field, pl.deck, pl.trash)) { const fa = face(c.no, c.side || "A");
        if (s.fieldTapped || s.fieldOp || s.deckBraveW1) { for (const x of fa.families || []) cnt[x] = (cnt[x] || 0) + 1; continue; }  // deckBraveW1（9期 W1 SD39-X01）：自分のデッキのブレイヴカードの系統から選ぶ（推定：どの系統でも指定できるが、候補はデッキにあるブレイヴの系統だけにする）
        for (const m of (fa.effect || "").matchAll(/系統[:：]「([^」]+)」/g)) cnt[m[1]] = (cnt[m[1]] || 0) + 5;
        for (const x of fa.families || []) cnt[x] = (cnt[x] || 0) + 1; }
      const cands = s.only ? s.only.slice() : Object.keys(cnt).filter(x => !(s.from || []).includes(x)).sort((a, b) => cnt[b] - cnt[a]).slice(0, 12);  // only：この中から選ぶ（2期 神獣ハクタク「想獣か獣頭を選び」）
      if (!cands.length) { A.pc = steps.length; break; }
      prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：${s.whyW1 || "与える系統を1つ選ぶ"}（選ばなくてもよい）`, cands, n: 1, upto: true, goal: "help", what: "pick1"});
      return "wait";
    }
    if (s.op === "mill" && !ctx.millTaxAsked && s.n !== "lv" && ruleFlags(st, other(p), "millTax").length) {  // 部品 millTax（5期 BS19-084）：相手のデッキを破棄するとき、リザーブのコア v 個をトラッシュに置かなければ破棄できない
      ctx.millTaxAsked = true; const r = ruleFlags(st, other(p), "millTax")[0], n = r.v || 10;
      if (st.players[p].cores.reserve < n) { log(st, p, `リザーブのコア${n}個をトラッシュに置けないので、デッキを破棄できない`); ctx.millNeg = true; }
      else { prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：リザーブのコア${n}個をトラッシュに置いて、相手のデッキを破棄する？`, cands: ["yes"], n: 1, upto: true, goal: "help", what: "yesno", millTaxQ: p, millTaxN: n}); return "wait"; }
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
      if (s.f && s.f.bpMax != null && s.who === "op" && steps[A.pc + 1] && steps[A.pc + 1].op === "act" && steps[A.pc + 1].what === "destroy" && steps[A.pc + 1].tgt === "sel") {  // 部品 bpDestroyUp：「BP破壊効果」の上限を足す（7期 BS32-007/009）
        const kd = A.inline ? "spirit" : face(A.no, A.side).kind, up = ruleFlags(st, p, "bpDestroyUp").filter(r => !r.kinds || r.kinds.includes(kd)).reduce((a, r) => a + (r.v || 0), 0);
        if (up) s = Object.assign({}, s, {f: Object.assign({}, s.f, {bpMax: s.f.bpMax + up})});
      }
      let cands = selCands(st, p, s, A);
      if (ctx.side && s.all && s.who === "any") cands = cands.filter(u => { const q = cardAt(st, u)[0]; return ctx.side.v === "お互い" || (ctx.side.v === "相手のみ" ? q !== ctx.side.X : q === ctx.side.X); });
      if (s.add) { ctx.selKeep = (ctx.sel || []).slice(); cands = cands.filter(u => !ctx.selKeep.includes(u)); }
      const keep = s.add ? ctx.selKeep : [];
      if (s.nPlus) { const d = ruleFlags(st, p, s.nPlus).reduce((a, r) => a + (r.v || 0), 0); if (d) s = Object.assign({}, s, {n: s.n + d}); }  // nPlus：決まり（rule）の数だけ増やす（2期 ゲラン准将「【暴風】の指定体数を+1」）
      if (s.chooserMe && ruleFlags(st, p, s.chooserMe).length) s = Object.assign({}, s, {chooser: "me"});
      if (s.nMult) { s = Object.assign({}, s, {n: (ctx.mult || 0) * (s.n || 1)}); if (!s.n) { ctx.sel = []; ctx.did = false; A.pc++; continue; } }  // nMult：直前の count の数だけ（3期「シンボル1つにつき、相手のスピリット1体を指定」）
      if (s.nSpDiff) { const k = q2 => st.players[q2].field.filter(x => isSpK(face(x.no, x.side).kind)).length; s = Object.assign({}, s, {n: Math.max(0, k(other(p)) - k(p))}); if (!s.n) { ctx.sel = []; ctx.did = false; A.pc++; continue; } }  // nSpDiff：相手のスピリットが自分と同じ体数になるまで（2期 ジャッジメントフレア）
      if (s.sum && s.sum.max === "kouAddedW4") s = Object.assign({}, s, {sum: {k: s.sum.k, max: ctx.kouAddedW4 || 0}});
      if (s.sum && typeof s.sum.max === "string") { const mx = s.sum.max === "sel0Cost" ? (ctx.sel0 || []).reduce((a, u) => { try { const at = cardAt(st, u); return a + (face(at[2].no, at[2].side || "A").cost || 0); } catch (e) { return a; } }, 0) : s.sum.max === "burstCost" ? burstCostOf(st, p) : s.sum.max === "killBp" ? ((st.lastBpKill || {}).lose || {}).bp || 0 : s.sum.max === "mark" ? ctx.bpMark || 0 : s.sum.max === "selfBp" ? (() => { const me = st.players[p].field.find(x => x.uid === A.src); return me ? bp(st, p, me) : 0; })() : s.sum.max === "famBp" ? st.players[p].field.filter(x => isSpK(face(x.no, x.side).kind) && cardOk(st, p, x, face(x.no, x.side), s.sum.f || {}, true)).reduce((a, x) => a + bp(st, p, x), 0) : 0; s = Object.assign({}, s, {sum: Object.assign({}, s.sum, {max: mx})}); }  // famBp：f に合う自分のスピリットのBP合計（3期 恐竜王メガロ・ザウル）  // sum.max：sel0Cost（控えたカードのコスト）・killBp（BP比べで破壊したスピリットのBP）  // chooserMe：決まりがあれば自分で選ぶ（2期 ワールウィンド・緑翼の大樹）
      if (s.all || (!s.upto && cands.length <= s.n)) { ctx.sel = keep.concat(cands); ctx.did = ctx.sel.length > 0; evadeSel(st, p, A); if (!s.all) { payMeisai(st, p, A, cands); redirectSel(st, p, A); redirectPickQ(st, p, A); discardGuardQ(st, p, A); kageQ(st, p, A); kusemiQK2(st, p, A); } A.pc++; continue; }
      if (!cands.length) { ctx.sel = keep; ctx.did = keep.length > 0; A.pc++; continue; }
      if (s.sum) A.sum = s.sum; else delete A.sum;
      const chooser = s.chooser === "op" ? other(p) : p;
      prompt(st, chooser, "choose", {reason: `${face(A.no, A.side).name}：${ab.text}`, cands, n: s.n, upto: !!s.upto,
        goal: goalOf(steps, A.pc), what: "field"});
      return "wait";
    }
    if (s.op === "scry") {  // 部品 scry：自分のデッキの上から n 枚を見て、好きなだけデッキの下へ。残りは上に戻す（7期 BS33-064。推定：残りの順番は変えない）
      const top = st.players[p].deck.slice(0, s.n);
      if (!top.length) { ctx.did = false; A.pc++; continue; }
      log(st, p, `デッキの上から${top.length}枚を見た`); st.log.push({turn: st.turn, p, priv: p, msg: "見たカード：" + top.map(c => face(c.no).name).join("・")});
      prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：デッキの下に置くカードを選ぶ（好きなだけ）`, cands: top.map(c => c.uid), n: top.length, upto: true, goal: "help", what: "open", cards: top.map(c => ({uid: c.uid, no: c.no}))});
      return "wait";
    }
    if (s.op === "opDeckPeek") {  // 部品 opDeckPeek：相手のデッキの上から n 枚をオープンし、bottom 枚を相手のデッキの下へ、残りは上に戻す（4期 BS14-X06。推定：残りの順番は変えない）
      const q2 = other(p), top = st.players[q2].deck.slice(0, s.n);
      log(st, p, `相手のデッキの上から${top.length}枚をオープン：` + top.map(c => face(c.no).name).join("・")); if (top.length) fx(st, "open", q2, top);
      if (!top.length) { ctx.did = false; A.pc++; continue; }
      const cands = top.slice().sort((a, b) => (face(b.no).cost || 0) - (face(a.no).cost || 0)).map(c => c.uid);
      prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：相手のデッキの下に戻すカードを${s.uptoW10 ? "好きなだけ" : (s.bottom || 1) + "枚"}選ぶ`, cands, n: s.uptoW10 ? top.length : (s.bottom || 1), upto: !!s.uptoW10, goal: "harm", what: "open", cards: top.map(c => ({uid: c.uid, no: c.no}))});
      return "wait";
    }
    if (s.op === "pick") {
      let cands = pickCands(st, p, s, ctx, A);
      if (s.distinct) { const seen = new Set(); cands = cands.filter(u => { const c0 = st.players[p].deck.find(x => x.uid === u), nm = c0 ? face(c0.no).name : u; if (seen.has(nm)) return false; seen.add(nm); return true; }); }  // distinct：カード名の異なるカードだけ（同名は1枚だけ候補にする。7期 BS36-055）
      if (s.auto) { const top = ctx.open[0]; if (top && cands.includes(top)) pickMove(st, p, [top], s.to, ctx); A.pc++; continue; }
      if (!cands.length) { ctx.did = false; A.pc++; continue; }
      const pickSum = s.upto && s.to === "sel" && (steps[A.pc + 1] || {}).op === "summon";  // 「好きなだけ召喚する／召喚できる」：出すカードを選ばせる（2026-12-24 ユーザー「出す対象が複数いるとき、出さない対象を選べない」）
      if (cands.length <= s.n && !pickSum && (!s.sum || pickSumW1(st, p, s, cands).length === cands.length)) { pickMove(st, p, cands, s.to, ctx); A.pc++; continue; }  // 9期 W1：sum（コスト合計まで）を超えるなら選ばせる
      prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：オープンしたカードから${s.sum ? `コスト合計${s.sum.max}まで` : s.n + "枚"}選ぶ`, cands, n: s.n, upto: !!s.upto, goal: "help",
        what: "open", to: s.to, cards: cands.map(u => ({uid: u, no: st.players[p].deck.find(x => x.uid === u).no}))});
      return "wait";
    }
    if (s.op === "tenshouAlt") {  // 【転召】：指定したスピリットが「疲労させればコアを置いたものとして扱う」を持つなら聞く
      const fc = st.players[p].field.find(x => x.uid === (ctx.sel || [])[0]);
      { const me = st.players[p].field.find(x => x.uid === A.src); if (me && fc) { me.tenshouFrom = face(fc.no, fc.side).name; me.tenshouFromNo = [fc.no, fc.side]; } }  // 条件 tenshou_from 用
      if (fc && !A.tenshouEv) { A.tenshouEv = true; fireEvent(st, "tenshou_target", {owner: p, card: fc, by: p}); flushPend(st, true); }  // 出来事 tenshou_target：【転召】の対象になった（2期 天使オリフィア・獣司祭ガーネス）
      if (fc && !A.tenshouNx) { const nx = st.players[p].field.find(x => x.state === "up" && face(x.no, x.side).kind === "nexus" && staticActive(st, p, x).some(([t]) => t.op === "flag" && t.k === "tenshouNexus" && cardOk(st, p, fc, face(fc.no, fc.side), t.f || {}, true)));  // 部品 tenshouNexus：このネクサスを疲労させて、コアを置いたものとして扱う（3期 剣の誕生地ほか）
        if (nx) { A.tenshouNx = nx.uid; prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：【転召】${cnameFc(nx)} を疲労させて、${cnameFc(fc)} のコアを置いたものとして扱う？`, cands: ["yes"], n: 1, upto: true, goal: "help", what: "yesno"}); return "wait"; } }
      if (fc && fc.state === "up" && hasState(st, p, fc, "tenshouTap")) {
        prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：【転召】${cnameFc(fc)} を疲労させて、コアを置いたものとして扱う？`, cands: ["yes"], n: 1, upto: true, goal: "help", what: "yesno"});
        return "wait";
      }
      if (fc) { fc.vanishWait = true; log(st, p, `${cnameFc(fc)} は【転召】の対象になり、${face(A.no, A.side).name} の『召喚時』の処理が終わるまで消滅待機`); }  // 転召の順序：コスト確定と同時に対象を選び、場では消滅待機。召喚時の処理が終わり次第消滅（2026-12-14 ユーザー指摘）
      A.pc++; continue;
    }
    if (s.op === "pickKind") {  // 部品 pickKind：カード種類を1つ指定する（ctx.kindSel。banishType が使う）
      prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：カード種類を1つ指定する`, cands: ["スピリット", "ネクサス", "マジック", "ブレイヴ", "アルティメット"], n: 1, upto: false, goal: "help", what: "pick1"}); return "wait";
    }
    if (s.op === "millNegate") {  // 部品 millNegate：ターンに1回、相手はデッキ3枚を破棄して、このマジックの効果を無効にできる
      const X = other(p), key = `${X}:millNegate`;
      if ((st.used || {})[key] === st.turn || st.players[X].deck.length < 3) { A.pc++; continue; }
      prompt(st, X, "choose", {reason: `相手のマジック ${face(A.no, A.side).name}：デッキの上から3枚を破棄して、効果を無効にする？`, cands: ["無効にする", "しない"], n: 1, upto: false, goal: "help", what: "pick1", mnQ: X}); return "wait";
    }
    if (s.op === "braveSide") {  // 左右合体：側を選ぶ（fuseInto が積む）
      if (!hostsOfBrave(st, s.b).length) { A.pc++; continue; }
      prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：左右どちらに合体する？`, cands: ["右合体", "左合体"], n: 1, upto: false, goal: "help", what: "pick1"});
      return "wait";
    }
    if (s.op === "braveStay") {  // 合体スピリットがフィールドを離れた：ブレイヴを残すか（braveLeaves が積む）
      const W = (st.braveWait || {})[s.b]; if (!W) { A.pc++; continue; }
      const need = lv1Cost(newFieldCard(W.b, W.p)), have = W.cores + (W.soul ? 1 : 0);
      if (need === 0 || have >= need) { braveStays(st, W); A.pc++; if (st.winner) return "done"; continue; }
      if (ctx.bsFrom && !ctx.bsStop) {  // 移すコアの個数を選ぶ（必要な数より多くても置ける。2026-12-14 ユーザー「コアをひとつしか選べない。リザーブのコアなら好きなだけ置ける」）
        const mx = braveAvail(st, p, ctx.bsFrom), dflt = Math.max(1, Math.min(mx, need - have)), cs = [`${dflt}個`];
        for (let i = 1; i <= mx; i++) if (i !== dflt) cs.push(`${i}個`);
        prompt(st, p, "choose", {reason: `${braveFace(W.b).name}：${ctx.bsFrom === "リザーブ" ? "リザーブ" : cnameFc(st.players[p].field.find(x => x.uid === ctx.bsFrom))}から移すコアの数を選ぶ（${have}／${need}個。ソウルコアも移せる）`, cands: cs, n: 1, upto: false, goal: "help", what: "bsn"});
        return "wait";
      }
      const cands = ctx.bsStop ? [] : braveCoreFrom(st, p);
      if (!cands.length) { if (!ctx.bsStop) log(st, p, `${braveFace(W.b).name} を残すコアが無い`); braveGone(st, W); A.pc++; continue; }
      prompt(st, p, "choose", {reason: `${braveFace(W.b).name}：合体先がフィールドを離れた。残すなら、コアを移す場所を選ぶ（${have}／${need}個。選ばなければ${ZONE_JA[W.zone] || W.zone}へ）`, cands, n: 1, upto: true, goal: "help", what: "corefrom"});
      return "wait";
    }
    if (s.op === "act" && s.what === "bounce" && s.tgt === "sel" && ctx.b2d === undefined && b2dReady(st, p, ctx)) {  // W5 bounceToDeck（BS34-066）：払って、手札のかわりにデッキの上か下へ
      prompt(st, p, "choose", {reason: "相手のスピリットを手札に戻すかわりに、ソウルコアをトラッシュに置いてデッキに戻す？", cands: ["使わない", "デッキの下に戻す", "デッキの上に戻す"], n: 1, upto: false, goal: "help", what: "pick1", b2dQ: true}); return "wait";
    }
    if (s.op === "may" && s.payCost === "self" && !canPayBurst(st, p, A)) { log(st, p, `${face(A.no, A.side).name}：コストを支払えないので、フラッシュ効果は発揮しない`); A.pc = 1e9; continue; }  // 【バースト】の「その後コストを支払うことで」
    if (s.op === "burstFlash" && !ctx.sumStop) {  // 足りなければ場のカードのコアからも払える（効果の召喚と同じ聞き方）
      const pl = st.players[p], need = payCost(st, p, A.no, A.side)[0], cands = coreHolders(pl);
      if (need > reserveAvail(pl) && cands.length) {
        prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：フラッシュ効果のコストが、リザーブにあと${need - reserveAvail(pl)}個足りない。コアを1個取るカードを選ぶ（スピリットはコアが無くなると消滅する。ソウルコアも取れる。選ばなければ発揮しない）`, cands, n: 1, upto: true, goal: "help", what: "field"});
        return "wait";
      }
    }
    if (s.op === "may" && s.both && !mayBothOk(st, p, A, steps)) { log(st, p, `${face(A.no, A.side).name}：「〜することで」の両方を行えないので、使えない`); A.pc += 1 + (s.skip != null ? s.skip : 1e9); continue; }  // 総合ルール：「Xすることで、Y」は X と Y の両方を行えるときだけ宣言できる（BS13-019 コロコーン）
    if (s.op === "sel" && s.who === "op" && !s.all && s.n === 1 && (steps[A.pc + 1] || {}).op === "bp" && steps[A.pc + 1].d < 0 && ruleFlags(st, p, "bpMinusAllW1").length) s = Object.assign({}, s, {all: true});  // 10期 W1 bpMinusAllW1（BS45-RV004）
    if (s.op === "sel" && s.who === "op") A.pierceW1 = pierceW1(st, p, A, s, steps[A.pc + 1]);
    if (s.op === "open" && s.mayX && ctx.openOkX !== A.pc) {  // 9期 X：open の mayX＝「デッキの上から N 枚をオープンできる」：オープンするか聞く（しなければ mayEndX 個（その中の〜・残りは〜）を飛ばす）
      prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：デッキの上から${typeof s.n === "number" ? s.n + "枚" : ""}オープンする？`, cands: ["yes"], n: 1, upto: true, goal: "help", what: "yesno", openMayX: true});
      return "wait";
    }
    if (s.op === "may") {  // 「〜できる」：使うか聞く
      prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：${s.what}？`, cands: ["yes"], n: 1, upto: true, goal: "help", what: "yesno", burstAsk: !!s.burst});
      return "wait";
    }
    { const r = kouOps(st, p, A, s, steps); if (r === "wait") return "wait"; if (r === "cont") continue; }  // 9期 担当 K：煌臨の部品（選ぶ手順）
    if (s.op === "tsel") {  // 自分のトラッシュのカードを選ぶ（who op：相手のトラッシュから。4期 BS14-113）
      const tq = s.who === "op" ? other(p) : p, pl = st.players[tq];
      const cands = pl.trash.filter(c => { const fa = face(c.no); if (trashLocked(st, tq, c, A.src)) return false; if (s.f && s.f.ctxColor && ctx.color && !(fa.attributes || "").includes(ctx.color)) return false; return typeOk(fa.kind, s.type, s.f) && (!s.types || s.types.includes(fa.kind)) && (!s.fromMilled || (ctx.milled || []).includes(c.uid)) && cardOk(st, p, null, fa, Object.assign({_trash: true}, s.f || {})); }).filter(() => !s.onlyTemoto).map(c => c.uid);
      if (s.orHand && tq === p) for (const c of pl.hand) if (!c.temoto && typeOk(face(c.no, c.side || "A").kind, s.type, s.f) && cardOk(st, p, null, face(c.no, c.side || "A"), s.f || {}, true)) cands.push(c.uid);  // 9期 K2：tsel の orHand（「手札/トラッシュにある」。sentence9K の煌臨元への追加が付ける。今まで手札を見ていなかった）
      if (s.orTemoto || s.onlyTemoto || s.orHandW4) for (const c of pl.hand) if ((c.temoto || s.orHandW4) && typeOk(face(c.no, c.side || "A").kind, s.type, s.f) && cardOk(st, p, null, face(c.no, c.side || "A"), Object.assign({}, s.f || {}, {temoto: undefined}), true)) cands.push(c.uid);  // 部品 tsel orTemoto/onlyTemoto：手元のカードも候補（BS37）
      if (!cands.length) { ctx.sel = []; ctx.did = false; A.pc++; continue; }
      if (!s.upto && cands.length <= s.n) { ctx.sel = cands; ctx.did = true; A.pc++; continue; }
      prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：トラッシュから${s.sum ? `コスト合計${s.sum.max}まで` : s.n + "枚"}選ぶ`, cands, n: s.n, upto: !!s.upto, goal: "help",
        what: "trash", cards: cands.map(u => ({uid: u, no: pl.trash.concat(pl.hand).find(x => x.uid === u).no}))});
      return "wait";
    }
    if (s.op === "hand") {  // 手札から選んでデッキの下へ（who: op なら相手が自分の手札から）
      if (s.who === "op" && ruleFlags(st, other(p), "handImmune").length && !ruleFlags(st, other(p), "noHandImmuneW1").length) {  // 9期 W1 部品 noHandImmuneW1（決まり who op）：相手の「手札は効果を受けない」効果すべてを無効にする（BS40-062）
        log(st, other(p), "手札は相手の効果を受けない"); ctx.did = false; ctx.sel = []; A.pc++; continue; }  // 部品 handImmune：自分の手札は相手の効果を受けない（3期 月光集める塔。推定：手札を捨てさせる効果だけ）
      const hp = s.who === "op" ? other(p) : p, pl = st.players[hp], cands = pl.hand.filter(c => typeOk(face(c.no, c.side || "A").kind, s.type, s.f)).map(c => c.uid);  // type：その種類のカードだけ（3期 海賊王の秘宝島）
      if (s.type && !cands.length && s.revealElse) { log(st, hp, `破棄できるカードが無いので、手札を公開：${pl.hand.map(c => face(c.no, c.side || "A").name).join("・") || "なし"}`); ctx.did = false; A.pc++; continue; }
      if (s.reduceIf && condOk(st, p, s.reduceIf.c, A.src)) s = Object.assign({}, s, {n: Math.max(0, s.n - s.reduceIf.d)});
      if (s.until != null) s = Object.assign({}, s, {n: Math.max(0, pl.hand.length - s.until)});  // 初年度「手札がN枚になるように破棄」
      if (s.until != null && !s.n) { ctx.sel = []; A.pc++; continue; }
      if (!s.upto && cands.length <= s.n) { if (cands.length) log(st, hp, `${face(A.no, A.side).name}：${s.type ? "対象の" : ""}手札が${cands.length}枚で${s.n}枚以下なので、選ばずにすべて${s.to === "trash" ? "破棄する" : "デッキの下に戻す"}`); handMove(st, hp, cands, s.to); ctx.sel = cands.slice(); A.pc++; continue; }  // 自動で動かした理由をログに出す（2026-12-21 ディアボリカ・マンティスの報告）
      if (!cands.length) { ctx.sel = []; A.pc++; continue; }
      if (s.random) { const pick = cands.slice().sort(() => Math.random() - 0.5).slice(0, s.n); handMove(st, hp, pick, s.to); ctx.sel = pick; A.pc++; continue; }
      prompt(st, s.chooser === "me" ? p : hp, "choose", {reason: `${face(A.no, A.side).name}：手札${s.n}枚${s.upto ? "まで" : ""}を${s.to === "trash" ? "破棄する" : "デッキの下に戻す"}`, cands, n: s.n, upto: !!s.upto, goal: "help",
        what: "hand", cards: pl.hand.map(c => ({uid: c.uid, no: c.no}))});
      return "wait";
    }
    if (s.op === "hitOnceGame") { A.pc++; continue; }  // 部品 hitOnceGame（6期 BS28-065）：「このヒット効果はゲーム中に1回しか発揮しない」（下の if uhit で数える）
    if (s.op === "if" && s.c && s.c.t === "uhit" && steps.some(t => t.op === "hitOnceGame") && condOk(st, p, s.c, A.src, A)) { const U = st.usesT = st.usesT || {}, k = `${A.src}#hitOnceGame`;
      if (U[k]) { log(st, p, `${face(A.no, A.side).name}：このヒット効果はゲーム中に1回しか発揮しない（使用済み）`); A.pc += 1 + s.skip; continue; } U[k] = {turn: st.turn, n: 1}; }
    if (s.op === "if") { const okc = condOk(st, p, s.c, A.src, A); if (!okc && steps[A.pc - 1] && steps[A.pc - 1].op === "burstOpen" && !(steps[A.pc + s.skip] || {}).op?.startsWith("jump")) ctx.leadFail = true; if (okc && s.chain) { ctx.chain = s.chain; const cc = st.players[p].field.find(x => x.uid === A.src); if (cc) fireEvent(st, "chain", {owner: p, card: cc, by: p, color: s.chain}); }  // 5期【連鎖】が発揮した（出来事 chain。s.chain＝連鎖の色。BS23-027・033）
      if (okc && !ctx.critFx && condHasT(s.c, "uhitCard")) { ctx.critFx = true; const hs = (ctx.uHits || []).map(h => ({uid: "", no: h.no, side: h.side})); fx(st, "ucrit", p, hs, {name: face(A.no, A.side).name}); log(st, p, `${face(A.no, A.side).name}：クリティカルヒット`); }  // 【クリティカルヒット】が発揮した（画面の演出。2026-12-21 ユーザー指示）
      A.pc += okc ? 1 : 1 + s.skip; if (!okc && !s.chain) ctx.did = false; continue; }  // 条件を満たさないなら、その中の効果は発揮されていない（「この効果発揮後」「ifdid」用。連鎖は別）
    if (s.op === "pickcolor") {  // 「色1色を指定できる」：次の手順の対象が持つ色を、多い順に候補にする
      const nx = steps[A.pc + 1], cnt = {};
      const pool = s.who ? st.players[s.who === "op" ? other(p) : p].field.filter(fc => isSpK(face(fc.no, fc.side).kind)).map(fc => fc.uid) : nx && nx.op === "sel" ? selCands(st, p, nx, A) : [];  // who：その人のスピリットの色から（4期 BS15-008）
      for (const u of pool) { const [q, , fc] = cardAt(st, u); for (const y of symsOf(fc, st)) for (const ch of y) if (COLORS.includes(ch)) cnt[ch] = (cnt[ch] || 0) + 1; }
      const cands = (s.cands ? s.cands.slice().sort((a, b) => st.players[p].trash.filter(c => (face(c.no).attributes || "").includes(b) && face(c.no).kind === "magic").length - st.players[p].trash.filter(c => (face(c.no).attributes || "").includes(a) && face(c.no).kind === "magic").length) : s.all6 ? [...COLORS] : Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])).filter(c => !s.not || c !== ctx[s.not]);  // not：すでに選んだ色（ctx[s.not]）は除く（色2色を指定。P14-33）
      if (!cands.length) { A.pc = steps.length; break; }
      if (s.must) { const ch = s.chooser === "op" ? other(p) : p; if (cands.length === 1) { ctx[s.as || "color"] = cands[0]; log(st, ch, `色：${cands[0]}`); A.pc++; continue; } prompt(st, ch, "choose", {reason: `${face(A.no, A.side).name}：${s.who === "op" && s.chooser === "op" ? "残す" : ""}色を1色指定する`, cands, n: 1, upto: false, goal: "help", what: "color"}); return "wait"; }  // must・chooser・as：必ず1色（相手が指定する・別の名前で控える。4期 BS15-008/035/055）
      if (s.cands && cands.length) { prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：色を1色選ぶ`, cands, n: 1, upto: false, goal: "help", what: "color"}); return "wait"; }
      prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：色を1色選ぶ（選ばなくてもよい）`, cands, n: 1, upto: true, goal: "harm", what: "color"});
      return "wait";
    }
    if (s.op === "duel") {  // 部品 duel：【一騎打】。このスピリットと ctx.sel のBPを比べ、同じか低いほうを破壊。ctx.did＝相手のスピリットだけを破壊した（7期 BS33）
      const me = st.players[p].field.find(x => x.uid === A.src); let q = null, tc = null;
      for (const u of ctx.sel || []) { try { const at = cardAt(st, u); if (at[1] === "field" && at[0] !== p) { q = at[0]; tc = at[2]; break; } } catch (e) {} }
      ctx.did = false; A.pc++;
      if (!me || !tc) continue;
      const a = bp(st, p, me) + stateVal(st, p, me, "duelBp"), b = bp(st, q, tc);
      log(st, p, `【一騎打】：${cnameFc(me)}（BP${a}）と ${cnameFc(tc)}（BP${b}）`);
      let dT = false;
      if (b <= a && !nexusSafe(st, q, tc, p) && !noFxDestroy(st, q, tc, p, "spirit")) dT = destroyCard(st, p, tc.uid);
      if (a <= b) destroyCard(st, p, me.uid);
      ctx.did = dT && a > b;
      continue;
    }
    if (s.op === "selev" && s.keep && ctx.sel && ctx.sel.length) { A.pc++; continue; }  // selev keep：すでに対象があればそれを使う（4期「そのスピリットを回復させる」）
    if (s.op === "selev") { ctx.sel = ctx.ev ? [ctx.ev] : []; ctx.did = ctx.sel.length > 0; A.pc++; continue; }
    if (s.op === "repeatW1") {  // 9期 W1 部品 repeatW1：中の手順 steps を times 回（"mult"＝直前の count の数）続けて行う（同じ対象を何度選んでもよい「1枚につき、相手のスピリット1体を指定する。それのコア1個を〜」BS40-X02・BS41-CP05）
      const k = s.times === "mult" ? (ctx.mult || 0) : (s.times || 0), body = []; for (let i = 0; i < k; i++) body.push(...JSON.parse(JSON.stringify(s.steps || [])));
      A.repW1 = steps.slice(0, A.pc).concat(body, steps.slice(A.pc + 1)); if (!k) ctx.did = false; return runAuto0(st, w);
    }
    if (s.op === "selBp0") { ctx.sel = (ctx.sel || []).filter(u => { try { const [q, z, fc] = cardAt(st, u); return z === "field" && bp(st, q, fc) <= 0 && (!s.ult || face(fc.no, fc.side).kind === "ultimate"); } catch (e) { return false; } }); ctx.did = ctx.sel.length > 0; A.pc++; continue; }  // 部品 selBp0（6期）：対象のうち、BP0 になったものだけを残す（ult：アルティメットだけ）
    if (s.op === "selKiller") {  // 部品 selKiller：このカードを効果で破壊したカード（場にあれば）を対象に（3期 アントイーター「その効果を発揮したスピリット」）
      const d = (st.lastDestroy || {})[s.of === "ev" ? ctx.ev : A.src], u = d && d.src && d.src.uid; let at = null; try { at = u && cardAt(st, u); } catch (e) {}
      ctx.sel = at && at[1] === "field" ? [u] : []; ctx.did = ctx.sel.length > 0; A.pc++; continue;
    }
    if (s.op === "fuseTo") {  // 部品 fuseTo：ブレイヴを合体させる。from sel（選んだスピリット状態のブレイヴか、合体スピリットのブレイヴ）／self。to self／ev／（無ければ選ぶ：f・upto）（3期）
      const su = s.from === "self" ? A.src : (ctx.sel || [])[0]; let at = null; try { at = su && cardAt(st, su); } catch (e) {}
      const sc = at && at[1] === "field" && at[0] === p ? at[2] : null, bf = sc && (sc.brv ? braveFace(sc.brv) : face(sc.no, sc.side));
      if (!sc || !bf || !bf.brave) { ctx.did = false; A.pc++; continue; }
      const pool = s.to === "self" ? [A.src] : s.to === "ev" ? [ctx.ev] : s.to === "sel0" ? (ctx.sel0 || []).slice(0, 1) : st.players[p].field.filter(x => cardOk(st, p, x, face(x.no, x.side), s.f || {}, true)).map(x => x.uid);
      const cands = pool.filter(u => { const c = st.players[p].field.find(x => x.uid === u); if (!c || c === sc) return false; const keep = sc.brv; if (keep) delete sc.brv; const ok = !fuseBlock(st, p, c, bf); if (keep) sc.brv = keep; return ok; });
      if (!cands.length) { ctx.did = false; A.pc++; continue; }
      if (s.to === "self" || s.to === "ev" || s.to === "sel0") { fuseMove(st, p, sc, cands[0]); ctx.did = true; A.pc++; continue; }
      A.fuseSrc = sc.uid;
      prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：${bf.name} を合体させるスピリットを選ぶ${s.upto ? "（選ばなければ合体させない）" : ""}`, cands, n: 1, upto: !!s.upto, goal: "help", what: "field"});
      return "wait";
    }
    if (s.op === "flag" && s.vMult) s = Object.assign({}, s, {v: String(s.v).repeat(ctx.mult || 0)});  // 部品 flag の vMult：count の数だけ v を並べる（シンボルN個。7期 BSC23-039）
    if (s.op === "selKillerEv") { const u = ctx.evKiller; let at = null; try { at = u && cardAt(st, u); } catch (e) {} ctx.sel = at && at[1] === "field" && at[0] !== p ? [u] : []; ctx.did = ctx.sel.length > 0; A.pc++; continue; }  // 部品 selKillerEv：出来事で自分のスピリットを破壊した相手のスピリット（7期 BSC23-CP02）
    if (s.op === "purgeOpFx") {  // 部品 purgeOpFx：選んだスピリットに、このターン/バトル中に相手が付けた状態と、BPの減少を消す（7期 BSC23-034。推定：相手の常時効果は消せない）
      let n0 = 0; for (const u of ctx.sel || []) { let fc = null; try { fc = cardAt(st, u)[2]; } catch (e) {} if (!fc) continue; const k = (fc.fx || []).length; fc.fx = (fc.fx || []).filter(x => x.by == null || x.by === p); if (!fc.fx.length) delete fc.fx; n0 += k - (fc.fx || []).length; for (const key of ["bp_mod", "bp_battle", "bp_step"]) if ((fc[key] || 0) < 0) { fc[key] = 0; n0++; } log(st, p, `${cnameFc(fc)}：相手の効果を無効にした`); }
      ctx.did = n0 > 0; A.pc++; continue; }
    if (s.op === "songPut") {  // 部品 songPut：選んだ手札の【歌】のマジックカードをオープンしてフィールドに置く（7期 BSC23-018・022）
      const pl = st.players[p], c = pl.hand.find(x => x.uid === (ctx.sel || [])[0] && isSongFc(x) && face(x.no, x.side || "A").kind === "magic"); ctx.did = !!c; A.pc++;
      if (c) { pl.hand = pl.hand.filter(x => x !== c); (pl.stay = pl.stay || []).push(c); log(st, p, `${face(c.no, c.side || "A").name} をオープンしてフィールドに置いた`); fx(st, "move", p, [c], {from: "hand", to: "field"}); fireEvent(st, "songPlacedW4", {owner: p, by: p, face: face(c.no, c.side || "A")}); }
      continue; }
    if (s.op === "extraSteps") { if (s.once) { const k = `${p}:${face(A.no, A.side).name}#xs`; if ((st.used || {})[k] === st.turn) { log(st, p, "この効果はターンに1回しか使えない"); A.pc = steps.length; continue; } (st.used = st.used || {})[k] = st.turn; }  // once：ターンに1回（使っていたらこの効果を止める。4期 PX18）
      st.extraSteps = {turn: st.turn, p}; ctx.did = true; A.pc++; continue; }
    if (s.op === "longRule") { (st.longRules = st.longRules || []).push({ks: s.ks, f: s.f, untilStart: s.untilStart ? p : undefined, who: s.who || "both", p, left: s.ends, name: face(A.no, A.side).name}); log(st, p, `${face(A.no, A.side).name}：自分のエンドステップを${s.ends}回行うまで、${s.text || s.ks.join("・")}`); ctx.did = true; A.pc++; continue; }
    if (s.op === "peekHand") {  // 部品 peekHand：相手の手札1枚を見ないで選び（無作為）、内容を見て控える（sel0。costLeSel0 で「そのコスト以下」。6期 BS25-083）
      const ph = st.players[other(p)].hand; if (!ph.length) { ctx.sel0 = []; ctx.did = false; A.pc++; continue; }
      const c = ph[Math.floor(rand(st)() * ph.length)]; ctx.sel0 = [c.uid]; log(st, p, `相手の手札1枚の内容を見た：${face(c.no, c.side || "A").name}（コスト${face(c.no, c.side || "A").cost || 0}）`); ctx.did = true; A.pc++; continue;
    }
    if (s.op === "peekDiscard") {  // 部品 peekDiscard：相手の手札1枚を見ないで選び（無作為）、f に合えば破棄、ほかは手札に戻す（3期 水星神龍メルクリウス・サーペント）
      const ph = st.players[other(p)].hand; if (!ph.length) { ctx.did = false; A.pc++; continue; }
      const c = ph[Math.floor(rand(st)() * ph.length)], fa = face(c.no, c.side || "A"), hit = typeOk(fa.kind, s.type, s.f) && cardOk(st, other(p), null, fa, s.f || {});
      if (hit) handMove(st, other(p), [c.uid], "trash"); log(st, p, `相手の手札から1枚を選んだ：${fa.name}${hit ? "（破棄）" : "（手札に戻す）"}`); ctx.did = hit; A.pc++; continue;
    }
    if (s.op === "opCostSumKill") {  // 部品 opCostSumKill：相手は、コスト合計が控えた対象（sel0）のコスト以上になるように、相手のスピリットを破壊する（選ぶのは相手：体数が少なく、コスト合計が小さい組を自動で・推定。3期 デスバーゲン）
      let need = 0; for (const u of ctx.sel0 || []) { try { need += face(cardAt(st, u)[2].no).cost || 0; } catch (e) {} }
      const q = other(p), sps = st.players[q].field.filter(x => isSpK(face(x.no, x.side).kind)), cs = x => face(x.no, x.side).cost || 0;
      let best = null;
      if (need > 0) { if (sps.reduce((a, x) => a + cs(x), 0) < need) best = sps; else { const N = Math.min(sps.length, 12); for (let m = 1; m < (1 << N); m++) { const pick = sps.filter((x, i) => m >> i & 1), sum = pick.reduce((a, x) => a + cs(x), 0); if (sum < need) continue; if (!best || pick.length < best.length || (pick.length === best.length && sum < best.reduce((a, x) => a + cs(x), 0))) best = pick; } } }
      ctx.sel = (best || []).map(x => x.uid); A.pc++; continue;
    }
    if (s.op === "coreStepUndo") {  // 部品 coreStepUndo：コアステップで置いたコアを置かなかったことにする（3期 戦場に息づく命「置かないことで」）
      const pl = st.players[p], kU = p + ":" + st.turn, ok = !firstTurn(st) && pl.cores.reserve > 0 && st.coreUndoW8 !== kU; if (ok) { pl.cores.reserve--; st.coreUndoW8 = kU; log(st, p, "コアステップのコアを置かなかった"); }  // 9期 W8 CB04-069：置かなかったことにできるのはそのターン1回だけ（2枚目以降の「置かないことで」は払えない＝重複しない）
      ctx.did = ok; A.pc++; continue;
    }
    if (s.op === "killCoresVoid") {  // 部品 killCoresVoid：BP比べで破壊したスピリットのコア（リザーブに置かれた分）をボイドへ（3期 ヘッジボルグ）
      const K = st.lastBpKill, d = K && (st.deadCores || {})[K.lose.uid]; let q = other(p); try { q = cardAt(st, K.lose.uid)[0]; } catch (e) {}
      const k = d ? Math.min(d.n, st.players[q].cores.reserve) : 0; if (k) { st.players[q].cores.reserve -= k; d.n -= k; if (s.to === "trash") st.players[q].cores.trash += k; log(st, q, `破壊されたスピリットのコア${k}個は${s.to === "trash" ? "トラッシュ" : "ボイド"}に置かれた`); }  // to trash：トラッシュへ（4期 BS14-073）
      ctx.did = k > 0; A.pc++; continue;
    }
    if (s.op === "coreCapVoid") {  // 部品 coreCapVoid：who のフィールド・リザーブ・トラッシュのコアが合計 n 個以下になるようにボイドへ（トラッシュ→リザーブ→コアの多いカードの順・推定。3期 土星神龍クロノ・ボロス）
      for (const q of s.who === "both" ? [other(p), p] : [s.who === "op" ? other(p) : p]) {
        const pl = st.players[q], tot = () => pl.field.reduce((a, fc) => a + fc.cores, 0) + pl.cores.reserve + pl.cores.trash;
        let k = Math.max(0, tot() - s.n), gone = 0;
        const take = (o, key) => { const t = Math.min(k, o[key]); o[key] -= t; k -= t; gone += t; };
        take(pl.cores, "trash"); take(pl.cores, "reserve");
        for (const fc of pl.field.slice().sort((a, b) => b.cores - a.cores)) if (k > 0) take(fc, "cores");
        if (gone) log(st, q, `コア${gone}個をボイドに置いた（残り${tot()}個）`);
      }
      ctx.did = true; A.pc++; ruleProcess(st); if (st.winner) return "done"; continue;
    }
    if (s.op === "braveKill" && !(ctx.bkAsked >= 0)) {  // ブレイヴが2つある合体スピリットなら、効果を使う側が壊す（戻す）ブレイヴを選ぶ（2026-12-13 ユーザー指示）
      const two = (ctx.sel || []).map(u => { try { const at = cardAt(st, u); return at[1] === "field" ? at[2] : null; } catch (e) { return null; } }).filter(fc => fc && fc.brv && fc.brv2 && !(ctx.bkPick || {})[fc.uid]);
      if (two.length) { const fc = two[0]; ctx.bkFc = fc.uid;
        prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：${cnameFc(fc)} の${s.to === "hand" ? "手札に戻す" : "破壊する"}ブレイヴを選ぶ`, cands: [`1つ目：${braveFace(fc.brv).name}`, `2つ目：${braveFace(fc.brv2).name}`], n: 1, upto: false, goal: "help", what: "pick1"});
        return "wait"; }
      ctx.bkAsked = 0;
    }
    if (s.op === "braveKill" || s.op === "braveSplit") {  // 部品 braveKill：対象の合体スピリットのブレイヴを破壊（トラッシュへ）／braveSplit：分離させる（コアは持ち主がリザーブから・推定）（3期）
      let n = 0;
      for (const u of ctx.sel || []) { let at = null; try { at = cardAt(st, u); } catch (e) {} const fc = at && at[1] === "field" ? at[2] : null; if (fc && s.orNexus && face(fc.no, fc.side).kind === "nexus") { if (destroyCard(st, p, fc.uid)) n++; continue; }  // orNexus：ネクサスなら破壊（9期 担当 K BS41-007）
        if (fc && !fc.brv && s.orSpirit && face(fc.no, fc.side).brave) { ctx.bkCost = face(fc.no, fc.side).cost || 0; if (destroyCard(st, p, fc.uid)) n++; continue; } if (!fc || !fc.brv) continue; const nB = s.allBraves && fc.brv2 ? 2 : 1; let rep = 0; do {  // allBraves：ブレイヴすべて（2つ合体も）（6期 BS25-016）  // orSpirit：スピリット状態のブレイヴなら破壊（3期 巨人勇者ペルセウス）
        if (s.op === "braveSplit") { if (hasState(st, at[0], fc, "noSplit")) { log(st, at[0], `${cnameFc(fc)} は分離できない`); continue; } splitBrave(st, at[0], fc); n++; continue; }
        if (s.op === "braveKill" && hasState(st, at[0], fc, "braveNoDestroy")) { log(st, at[0], `${cnameFc(fc)} のブレイヴは破壊されない`); continue; }  // 部品 braveNoDestroy（5期 BS19-040）
        if (braveProtected(st, at[0], fc, p)) { log(st, at[0], `${cnameFc(fc)} のブレイヴは相手によって破壊されない`); continue; }  // 部品 braveNoKill
        const take = () => { let b = fc.brv; if (fc.brv2 && (ctx.bkPick || {})[fc.uid] === 2) { b = fc.brv2; delete fc.brv2; } else { delete fc.brv; bravePromote(fc); } stripTwin(st, b.uid); return b; };  // 選んだほう（選ばなければ1つ目）
        if (s.to === "hand") { const b = take(); if (braveTemotoW8(st, b.owner || at[0], b, p)) { autoSplit(st); n++; continue; } st.players[b.owner || at[0]].hand.push({uid: b.uid, no: b.no, side: b.side || "A"}); log(st, at[0], `${braveFace(b).name} を手札に戻した`); autoSplit(st); n++; continue; }  // braveKill to hand：合体スピリットのブレイヴを手札に戻す（3期 マウンテン・セイカイ）
        if (s.to === "deck_top" || s.to === "deck_bottom") { const b = take(); if (braveTemotoW8(st, b.owner || at[0], b, p)) { autoSplit(st); n++; continue; } const o = st.players[b.owner || at[0]], c = {uid: b.uid, no: b.no, side: b.side || "A"}; if (s.to === "deck_top") o.deck.unshift(c); else o.deck.push(c); log(st, at[0], `${braveFace(b).name} を${s.to === "deck_top" ? "デッキの上" : "デッキの下"}に戻した`); autoSplit(st); n++; continue; }  // braveKill to deck_top/deck_bottom：合体スピリットのブレイヴをデッキへ（6期 BS24-039）
        const b = take(); ctx.bkCost = braveCost(b); if (braveTemotoW8(st, b.owner || at[0], b, p)) { n++; continue; } st.players[b.owner || at[0]].trash.push({uid: b.uid, no: b.no, side: b.side || "A"}); n++;
        log(st, at[0], `${cnameFc(fc)} のブレイヴ ${braveFace(b).name} は破壊された`); fx(st, "destroy", at[0], [{uid: b.uid, no: b.no, side: b.side || "A"}], {zone: "trash"});
        fireEvent(st, "brave_destroyed", {owner: at[0], card: {uid: b.uid, no: b.no, side: b.side || "A"}, host: fc, by: p}); } while (++rep < nB && fc.brv); }  // 出来事 brave_destroyed：合体スピリットのブレイヴだけが破壊された（5期 BS19-093）
      delete ctx.bkPick; delete ctx.bkAsked; ctx.did = n > 0; if (s.op === "braveSplit") ctx.splitW1 = n; A.pc++; ruleProcess(st); if (st.winner) return "done"; continue;  // ctx.splitW1：この効果で分離したブレイヴの数（9期 W1 count splitW1。SD39-014）
    }
    if (s.op === "voidUndo") { let n = 0; for (const ad of ctx.evAdds || []) { if (ad.zone === "field") { try { const at = cardAt(st, ad.uid); if (at[1] === "field") { const k = Math.min(ad.n, at[2].cores); at[2].cores -= k; n += k; } } catch (e) {} } else { const pl = st.players[ad.who], k = Math.min(ad.n, pl.cores[ad.zone] || 0); pl.cores[ad.zone] -= k; n += k; } }  // 部品 voidUndo：その出来事で増えたコアすべてをボイドに置く（4期 BS18-013）
      if (n) log(st, p, `増えたコア${n}個をボイドに置いた`); ctx.did = n > 0; A.pc++; continue; }
    if (s.op === "selEvSrc") { ctx.sel = ctx.evSrc ? [ctx.evSrc] : []; ctx.did = ctx.sel.length > 0; A.pc++; continue; }  // 部品 selEvSrc（4期 BS16-002）：その出来事を起こした効果のカード（デッキを破棄したスピリットなど）
    if (s.op === "selKill") { const K = (st.lastBpKill || {}).lose; ctx.sel = K && K.uid ? [K.uid] : []; ctx.did = ctx.sel.length > 0; A.pc++; continue; }  // 部品 selKill（4期 BS17-034）：BP比べで破壊したスピリットを対象にする（トラッシュにあっても）
    if (s.op === "selPicked") { ctx.sel = (ctx.lastPicked || []).slice(); ctx.did = ctx.sel.length > 0; A.pc++; continue; }  // 部品 selPicked：直前に pick で選んだカードを対象にする（8期 W5 BSC25-003）
    if (s.op === "rsvSoulTrash") {  // 部品 rsvSoulTrash：相手のリザーブのコア n 個を相手のトラッシュへ。ソウルコアがリザーブにあれば含める（8期 W5 BSC25-020。推定：含めたほうが効果が増えるので必ず含める）
      const q = other(p), pl = st.players[q]; let left = s.n, soul = false;
      if (pl.soul === "reserve" && left > 0) { pl.soul = "trash"; soul = true; left--; log(st, q, "リザーブのソウルコアをトラッシュへ"); }
      const t = Math.min(left, pl.cores.reserve); pl.cores.reserve -= t; pl.cores.trash += t; if (t) log(st, q, `リザーブのコア${t}個をトラッシュへ`);
      ctx.did = soul; A.pc++; continue; }
    if (s.op === "banMagicSel") {  // 部品 banMagicSel：選んでいる（破壊する前に selSave した）スピリットと同じ色のマジックを、このバトル中相手は使えない（8期 W5 BSC25-X05。推定：期間はこのバトル中）
      const u = (ctx.sel0 || [])[0]; let c = null; try { c = u && cardAt(st, u)[2]; } catch (e) {}
      const cols = c ? [...(face(c.no, c.side || "A").attributes || "")].filter(ch => COLORS.includes(ch)) : [];
      ctx.did = cols.length > 0 && !!st.battle;
      if (ctx.did) { (st.turnRules = st.turnRules || []).push({k: "magicBanTurn", who: "op", p, turn: st.turn, colors: cols, battle: st.battle.attacker, text: `このバトル中、相手は${cols.join("")}のマジックカードを使用できない`}); log(st, p, `このバトル中、相手は${cols.join("")}のマジックカードを使えない`); }
      A.pc++; continue; }
    if (s.op === "selSrc") { ctx.sel = [A.src]; ctx.did = true; A.pc++; continue; }
    if (s.op === "temotoSelW2" || s.op === "selAccelW2" || s.op === "sameCostSelW2") {  // 9期 W2 の選ぶ手順（答えは ctx.sel）
      const pl = st.players[p]; let cands = [], cards = [];
      if (s.op === "temotoSelW2") for (const q of [p, other(p)]) for (const h of st.players[q].hand) if (h.temoto) { cands.push(h.uid); cards.push({uid: h.uid, no: h.no}); }  // 部品 temotoSelW2：自分か相手の手元のカード1枚（BS42-035）
      if (s.op === "selAccelW2") {  // 部品 selAccelW2：自分の手札（手元は除く）/フィールドの【アクセル】を持つカード1枚（BS42-X05。煌臨元は選べない：Q&A）
        for (const h of pl.hand) if (!h.temoto && accelAbW2(st, p, h)) { cands.push(h.uid); cards.push({uid: h.uid, no: h.no}); }
        for (const fc of pl.field) if (isSpK(face(fc.no, fc.side).kind) && (face(fc.no, fc.side).abilities || []).some(a => a.accel && a.kind === "activated" && a.steps)) { cands.push(fc.uid); cards.push({uid: fc.uid, no: fc.no}); } }
      if (s.op === "sameCostSelW2") {  // 部品 sameCostSelW2（f・n）：自分の手札/手元の f に合うカードのうち、コストが同じ n 枚（BS42-X05【煌革命】のコスト）
        const by = {}; for (const h of pl.hand) { const fa = face(h.no, h.side || "A"); if (typeOk(fa.kind, "spirit", s.f) && cardOk(st, p, null, fa, s.f || {}, true)) (by[fa.cost || 0] = by[fa.cost || 0] || []).push(h); }
        for (const g of Object.values(by)) if (g.length >= s.n) for (const h of g) { cands.push(h.uid); cards.push({uid: h.uid, no: h.no}); } }
      const n = s.n || 1;
      if (cands.length < n) { ctx.sel = []; ctx.did = false; A.pc++; continue; }
      if (s.op === "sameCostSelW2" && cands.length === n) { ctx.sel = cands.slice(); ctx.did = true; A.pc++; continue; }
      prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：${s.what || "カードを選ぶ"}（${n}枚${s.op === "sameCostSelW2" ? "・コストが同じもの" : ""}）`, cands, n, upto: false, goal: "help", what: "hand", cards});
      return "wait";
    }  // 部品：このカード（トラッシュ・手札にあっても）を対象にする（【不死】でトラッシュのこのカードを召喚）
    if (s.op === "useMark") { const U = st.usesT = st.usesT || {}, k = `${A.src}#${s.key}`; if (!U[k] || U[k].turn !== st.turn) U[k] = {turn: st.turn, n: 0}; U[k].n++; A.pc++; continue; }  // 部品：uses_lt で数える回数を1足す
    if (s.op === "mark") { for (const u of ctx.sel || []) { const c = st.players.p1.field.concat(st.players.p2.field).find(x => x.uid === u); if (c) (c.marks = c.marks || {})[s.k] = st.turn; } A.pc++; continue; }  // 部品：対象に「このターン〜された」の印（f.marked で絞る）
    if (s.op === "ifdid" && s.after) { if (ctx.leadFail) { A.pc = steps.length; break; } ctx.did = true; A.pc++; continue; }  // 「この効果発揮後」：先頭の条件が満たされなかったときだけ打ち切る
    if (s.op === "ifdid") { if (!ctx.did) { A.pc = steps.length; break; } A.pc++; continue; }
    if (s.op === "token" && s.upto && s.n > 1 && ctx.tokN == null) {  // 「N体までを出す」：出す体数を選ぶ（2026-12-09 ユーザー指示 ソーディッシュカムズ）
      const cands = []; for (let i = s.n; i >= 0; i--) cands.push(`${i}体`);
      prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：出すトークン「${s.name}」の体数を選ぶ`, cands, n: 1, upto: false, goal: "help", what: "tokn"});
      return "wait";
    }
    const tokN = s.op === "token" && ctx.tokN != null ? ctx.tokN : s.n;
    if (s.op === "token" && !ctx.tokStop) {  // リザーブのコアが足りなければ、自分の場のカードのコアを持ってきて出せる（2026-12-07 ユーザー指示）
      const no = Object.keys(CARDS).find(k => { const fa = face(k); return fa.kind === "token" && fa.name === s.name; });
      const lv1 = no && face(no).levels.length ? Math.min(...face(no).levels.map(x => x[1])) : 0, pl = st.players[p];
      const cands = coreHolders(pl);
      if (lv1 && reserveAvail(pl) < lv1 * tokN && cands.length) {
        prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：トークン「${s.name}」に置くコアが、リザーブにあと${lv1 * tokN - reserveAvail(pl)}個足りない。コアを1個取るカードを選ぶ（選ばなければ、今あるコアの分だけ出す）`,
          cands, n: 1, upto: true, goal: "help", what: "field"});
        return "wait";
      }
    }
    if (s.op === "summon" && !s.fuse && !ctx.sumStop && ctx.sel && ctx.sel.length) {  // 効果で召喚するブレイヴは、フィールドのスピリットに直接合体して召喚できる（2026-12-15 ユーザー「北斗七星アポロのようなブレイヴの効果召喚が、直接ブレイヴするように召喚できない」）
      ctx.fuseHost = ctx.fuseHost || {};
      for (const u of ctx.sel) {
        if (ctx.fuseHost[u] != null) continue;
        let at; try { at = cardAt(st, u); } catch (e) { continue; }
        const bf = face(at[2].no, at[2].side);
        if (!["hand", "trash"].includes(at[1]) || !bf.brave || (s.free && ruleFlags(st, p, "noFreeBrave").length)) { ctx.fuseHost[u] = ""; continue; }
        const hosts = st.players[p].field.filter(x => { const fa = face(x.no, x.side); return !fa.brave && ["spirit", "ultimate"].includes(fa.kind) && !fuseBlock(st, p, x, bf); }).map(x => x.uid);
        if (!hosts.length) { ctx.fuseHost[u] = ""; continue; }
        prompt(st, p, "choose", {reason: `${bf.name}：${s.how || "召喚"}する。直接合体するスピリットを選ぶ（選ばなければ、スピリット状態で召喚する）`, cands: hosts, n: 1, upto: true, goal: "help", what: "fusehost", sumU: u});
        return "wait";
      }
    }
    if (s.op === "summon" && !s.fuse && !ctx.sumStop && ctx.sel && ctx.sel.length) {  // 「コストを支払わずに」でも Lv1 分のコアは要る：リザーブに無ければ場のカードのコアからも置ける（2026-12-12 ユーザー報告「マネキキャットでジュエルグΣが召喚されずトラッシュへ」）  // 効果での召喚のコスト：リザーブが足りなければ場のカードのコアからも払える（2026-12-07 ユーザー指示「操霊が不発。リザーブ以外でも払える」）
      const pl = st.players[p], souryou = !A.inline && (abilityOf(A.no, A.side, A.ab) || {}).kw === "操霊";
      const info = [];  // 召喚するカード：{u, fa, lv1, cost}
      for (const u of ctx.sel) {
        let at; try { at = cardAt(st, u); } catch (e) { continue; }
        if (at[1] === "field" || (ctx.fuseHost || {})[u]) continue;
        const fa = face(at[2].no), lv1 = fa.kind === "nexus" || !fa.levels.length ? 0 : Math.max(1, Math.min(...fa.levels.map(x => x[1])));
        info.push({u, fa, lv1, cost: s.free ? 0 : s.fixCost != null ? s.fixCost : payCost(st, p, at[2].no, "A", [], {via: souryou ? "souryou" : null})[0]});  // fixCost：「1コストずつ支払って」は1（2026-12-24 ユーザー「ベリオットの召喚で何故か払わないコスト分のコアを要求される」）
      }
      // 置くコアの数：Lv1 より多く置ける（リザーブか場のカードのコアが余るなら選ぶ。2026-12-14 ユーザー「カタストロフから召喚するとき置く個数を増やしたい」）。ソウルコアも置ける
      ctx.sumN = ctx.sumN || {}; ctx.sumSoul = ctx.sumSoul || {};
      const holders = s.rsvOnlyW8 ? [] : pl.field.filter(fc => !ctx.sel.includes(fc.uid) && !godFc(fc));  // 創界神ネクサスのコアは使えない  // rsvOnlyW8：コストも置くコアもリザーブから（【神速】と同じ。9期 W8 CB04-034）
      const avail = reserveAvail(pl) + holders.reduce((a, fc) => a + (fc.cores || 0) + (pl.soul === fc.uid ? 1 : 0), 0);
      for (const it of info) {
        if (ctx.sumN[it.u] != null || !it.lv1 || !isSpK(it.fa.kind) || s.soulPay) continue;
        const others = info.filter(x => x !== it).reduce((a, x) => a + x.cost + (ctx.sumN[x.u] != null ? ctx.sumN[x.u] : x.lv1), 0);
        const extra = Math.min(12, avail - others - it.cost - it.lv1);
        if (extra <= 0) { ctx.sumN[it.u] = it.lv1; continue; }
        const cands = [], soulOk = reserveAvail(pl) > pl.cores.reserve || pl.soul === "reserve";
        for (let i = it.lv1; i <= it.lv1 + extra; i++) cands.push(`${i}個`);
        if (soulOk) for (let i = Math.max(1, it.lv1); i <= it.lv1 + extra; i++) cands.push(`${i}個（ソウルコアを含む）`);
        prompt(st, p, "choose", {reason: `${it.fa.name}：${s.how || "召喚"}して、置くコアを選ぶ（Lv1 は${it.lv1}個）`, cands, n: 1, upto: false, goal: "help", what: "sumn", sumU: it.u,
          place: {lv1: it.lv1, extra, soulOk, no: it.fa.no, exclude: ctx.sel.slice()}});  // place：画面はこれを見て、普通の召喚と同じコア選びの帯を出す
        return "wait";
      }
      let need = 0; const nm = [];
      for (const it of info) { need += it.cost + (ctx.sumN[it.u] != null ? ctx.sumN[it.u] : it.lv1); nm.push(it.fa.name); }
      const cands = coreHolders({field: holders, soul: pl.soul});
      if (need > reserveAvail(pl) && cands.length) {
        prompt(st, p, "choose", {reason: `${nm.join("・")}の${s.how || "召喚"}に払うコアが、リザーブにあと${need - reserveAvail(pl)}個足りない。コアを1個取るカードを選ぶ（ソウルコアも取れる。選ばなければ${s.how || "召喚"}しない）`,
          cands, n: 1, upto: true, goal: "help", what: "field"});
        return "wait";
      }
    }
    delete ctx.tokStop; delete ctx.sumStop;
    const fx0 = st.fxN || 0, log0 = st.log.length;
    if (s.op === "open" && abKw(ab).startsWith("砲撃")) { const c2 = ruleFlags(st, p, "cannonOpen"); if (c2.length) s = Object.assign({}, s, {n: Math.max(s.n, ...c2.map(r => r.v))}); const opl = st.players[other(p)]; ctx.cannonOpened = {life: opl.cores.life + (opl.soul === "life" ? 1 : 0)}; }  // W6(8期) cannonOpen（BS37-003）
    if (s.op === "open" && abKw(ab).startsWith("増食")) ctx.zsOpened = true;
    if (askR10(st, p, s, A)) return "wait";
    st.ans10 = ansR10(A);
    try { execStep(st, p, s, A); } finally { delete st.ans10; }
    syncPentanW10(st);
    if (s.op === "summon" && ctx.did) ctx.zsSummoned = true;
    if (A.fxPending && ((st.fxN || 0) > fx0 || st.log.length > log0)) effFx(st, A, ab, p, fx0);
    A.pc++;
    if (ctx.reload) { delete ctx.reload; return runAuto0(st, w); }  // W6(8期)：手順を差し替えた（accelFree）
    if (ctx.uYield) { delete ctx.uYield; ruleProcess(st); return "yield"; }  // 【トリガーカウンター】を先に処理する（nextWindow0）
    if (s.pre && s.op === "act" && !ctx.did) { log(st, p, `${face(A.no, A.side).name}：コストを払えなかったので効果は使われない`); A.pc = steps.length; break; }
    if (s.op === "bp" || s.op === "summon" || s.op === "addcore" || s.op === "rmcore") checkBpReach(st);
    ruleProcess(st);
    soulWatch(st, A, p);  // W5
    if (st.winner) return "done";
  }
  if (ctx.open.length) restToBottom(st, p, ctx);
  st.players[p].peek = [];
  if (st.players[p].hand.length > ctx.h0) fireEvent(st, "hand_up", {owner: p, by: p, n: st.players[p].hand.length - ctx.h0, srcKind: ctx.srcKind});
  if (ctx.voidGainW2 && !A.repeatW2) repeatVoidW2(st, p, A, ab);
  if (ctx.cannonOpened) { const opl = st.players[other(p)]; if (opl.cores.life + (opl.soul === "life" ? 1 : 0) >= ctx.cannonOpened.life) fireEvent(st, "cannon_miss", {owner: p, by: p}); delete ctx.cannonOpened; }  // W6(8期) cannon_miss：【砲撃】で相手のライフが減らなかった（BS37-X01）
  if (!A.zsRetry && !ctx.zsSummoned && abKw(ab).startsWith("増食") && ctx.zsOpened && ruleFlags(st, p, "zoushokuAgain").length) { log(st, p, "効果で、【増食】をもう1度発揮する"); (st.pend = st.pend || []).push({player: p, reason: "【増食】をもう1度", auto: {src: A.src, no: A.no, side: A.side, ab: A.ab, inline: A.inline, zsRetry: true, pc: 0, ctx: {sel: [], did: true, open: []}}}); }  // W6(8期) zoushokuAgain（BS37-052）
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
  if (to === "hand" && handGainBanW1(st, p)) { log(st, p, "効果で、オープンしたカードを手札に加えられない"); ctx.did = false; return; }  // 9期 W1 handGainBanW1：加えられないカードはオープンしたまま残り、「残り」と同じに扱う（推定）
  ctx.lastPicked = uids.slice();
  if (to === "sel") { ctx.sel = uids.slice(); ctx.did = uids.length > 0; return; }  // このあと召喚・配置する
  if (to !== "trash" && st.effSrc && blueOnly(st, p, st.effSrc.no, st.effSrc.side)) { log(st, p, "青以外の効果では、デッキから手札を増やせないので破棄する"); to = "trash"; }  // W5
  if (to !== "trash" && noFxHand(st, p, ctx.srcKind)) { log(st, p, "効果で、手札を増やせないので破棄する"); to = "trash"; }
  if (to === "trash") ctx.picked = uids.slice();
  for (const u of uids) {
    const c = pl.deck.find(x => x.uid === u); if (!c) continue;
    (ctx.pickedNames = ctx.pickedNames || []).push(face(c.no).name);  // W5 diffPicked
    pl.deck = pl.deck.filter(x => x.uid !== u);
    pl[to === "trash" ? "trash" : "hand"].push(c);
    if (to === "temoto") c.temoto = true;  // 7期 BS38-045「オープンして手元に置く」（手札のまま手元の印）
    if (to !== "trash") pl.revealed.push(u);
    log(st, p, `（自動）${face(c.no).name} を${to === "trash" ? "破棄" : to === "temoto" ? "手元に置いた" : "手札に加えた"}`); fx(st, to === "trash" ? "mill" : "add", p, [c]);
  }
  if (to !== "trash" && uids.length && ctx.srcKind) handAdded(st, p, uids.length, {ctx});
  ctx.open = ctx.open.filter(u => !uids.includes(u));
  ctx.did = uids.length > 0;
}
function handMove(st, p, uids, to, how = "auto") {  // how：auto＝選ばずに動かした／chosen＝選んで動かした（ログの書き分け。2026-12-21）
  if (to === "trash" && ruleFlags(st, p, "noHandDiscard").length) { log(st, p, "効果で、手札を破棄できない"); return; }  // 部品 noHandDiscard（3期）
  const pl = st.players[p], got = pl.hand.filter(c => uids.includes(c.uid));
  pl.hand = pl.hand.filter(c => !uids.includes(c.uid));
  if (got.length) fireEvent(st, "hand_down", {owner: p, by: st.effBy || p, n: got.length});  // 8期W3 hand_down：手札が減った
  const hd = how === "chosen" ? "" : "（自動）", nm = got.length ? `（${got.map(c => face(c.no, c.side || "A").name).join("・")}）` : "";
  if (to === "trash") { pl.trash.push(...got); if (got.length) { log(st, p, `${hd}手札${got.length}枚${nm}を破棄した`); fx(st, "discard", p, got, {hand: true}); } for (const c of got) fireEvent(st, "hand_discarded", {owner: p, card: c, by: st.effBy || p, srcName: st.effSrc && st.effSrc.no ? face(st.effSrc.no, st.effSrc.side).name : null, srcKind: st.effSrc && st.effSrc.kind, srcUid: st.effSrc && st.effSrc.uid}); return; }  // 出来事 hand_discarded：手札から破棄された（2期 忍者サルトベ）
  pl.deck.push(...got);
  if (got.length) log(st, p, `${hd}手札${got.length}枚をデッキの下に戻した`);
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
  const ak = A && face(A.no, A.side).kind; if (!A) return;
  const q = other(p), us = (A.ctx.sel || []).filter(u => { try { const [w, z, fc] = cardAt(st, u); return w === q && z === "field" && groupFlags(st, q, fc, "discardGuard").concat(staticActive(st, q, fc).filter(([x]) => x.op === "flag" && x.k === "discardGuard" && x.tgt === "self").map(([x]) => x)).some(g => (g.kinds || ["spirit"]).includes(ak) && (!g.once || fc.dgUsed !== st.turn)); } catch (e) { return false; } });
  if (us.length && st.players[q].hand.length) A.ctx.dgQ = (A.ctx.dgQ || []).concat(us);
}
// 部品 kagemusha（【影武者】。手札のカードの flag kagemusha）：ソウルコアが置かれた自分のスピリットが相手の効果で指定されたら、手札から召喚して対象をそのスピリットだけにする（7期 BS32-031 ほか）
//   推定：「指定する」効果（sel）だけで起き、「すべて」の効果では起きない。召喚のコストはリザーブから払う。移した先が元の条件（BP以下など）に合わなくても効果を受ける（耐性があれば受けない）
//   flag kagemushaNoSoul（rule・f）：f のスピリットはソウルコアが無くてもよい／kagemushaTapFree（rule）：このネクサスを疲労させてコストなしで召喚／kageEndAtk（self）：移した効果で消滅/破壊されたら、このバトルの後でアタックステップを終える
const isKage = no => (face(no).abilities || []).some(ab => ab.zone === "hand" && (ab.steps || []).some(t => t.k === "kagemusha"));
const isGraniW4 = no => (face(no).abilities || []).some(ab => ab.zone === "hand" && (ab.steps || []).some(t => t.k === "graniW4"));
// 10期 W4 状態 graniW4（CB07-050 グラニ。手札のカード）：系統「滅龍」の自分のスピリットが相手の効果の対象になるとき、このカードを1コストで召喚し、その1体は相手の効果で破壊されず手札/デッキに戻らない（このターン中）
function graniQ(st, p, A) {
  const q = other(p), pl = st.players[q], sel = A.ctx.sel || []; if (!sel.length || A.ctx.gnDoneW4 || ruleFlags(st, q, "noFxSummon").length) return;
  const h = sel.map(u => pl.field.find(x => x.uid === u)).filter(x => x && isSpK(face(x.no, x.side).kind) && (face(x.no, x.side).families || []).includes("滅龍")).sort((a, b) => bp(st, q, b) - bp(st, q, a))[0]; if (!h) return;
  const cands = pl.hand.filter(c => isGraniW4(c.no) && pl.cores.reserve >= 1 + Math.max(1, Math.min(...(face(c.no).levels || [[1, 1]]).map(x => x[1])))).map(c => c.uid);
  if (cands.length) A.ctx.gnQ = {q, host: h.uid, cands};  // 推定：対象が複数のときは BP の高いもの
}
function graniDo(st, A, G, uid) {
  const pl = st.players[G.q], h = pl.field.find(x => x.uid === G.host), c = pl.hand.find(x => x.uid === uid); if (!h || !c) return;
  const fa = face(c.no, c.side || "A"), lv1 = Math.max(1, Math.min(...(fa.levels || [[1, 1]]).map(x => x[1])));
  payFromReserve(st, G.q, 1); moveCard(st, uid, "field", G.q, {reserve: lv1});
  const fc = pl.field.find(x => x.uid === uid); if (fc) { fc.byFx = true; fire(st, "summon", G.q, fc); fireEvent(st, "brave_summoned", {owner: G.q, card: fc, by: G.q}); }
  for (const k of ["noFxDestroy", "noOpBounce", "noOpDeck"]) (h.fx = h.fx || []).push({k, v: true, dur: "turn", by: G.q});
  log(st, G.q, `${fa.name} を召喚し、${cnameFc(h)} はこのターン中、相手の効果で破壊されず手札/デッキに戻らない`);
}
function kageQ(st, p, A) {
  graniQ(st, p, A); if (A.ctx.gnQ) return;
  const q = other(p), pl = st.players[q], sel = A.ctx.sel || []; if (!sel.length || !pl.hand.some(c => isKage(c.no))) return;
  const free = ruleFlags(st, q, "kagemushaNoSoul");
  const hit = sel.some(u => { const fc = pl.field.find(x => x.uid === u); if (!fc) return false; const fa = face(fc.no, fc.side); return isSpK(fa.kind) && (pl.soul === u || free.some(r => cardOk(st, q, fc, fa, r.f || {}, true))); });
  if (hit) A.ctx.kgQ = {q};
  else if (pl.hand.some(c => isShinKage(c.no)) && sel.some(u => { const fc = pl.field.find(x => x.uid === u); return !!fc && isSpK(face(fc.no, fc.side).kind); })) A.ctx.kgQ = {q, shin: true};  // 9期 W3【真・影武者】：ソウルコアが無くても使える
}
const kageNexus = (st, q) => st.players[q].field.find(x => x.state === "up" && staticActive(st, q, x).some(([t]) => t.op === "flag" && t.k === "kagemushaTapFree"));
function kageCost(st, q, c) { const fa = face(c.no, c.side || "A"), lv1 = fa.levels.length ? Math.max(1, Math.min(...fa.levels.map(x => x[1]))) : 0; return {lv1, cost: payCost(st, q, c.no)[0]}; }
function kageCands(st, q, shinOnly) {
  const pl = st.players[q]; if (ruleFlags(st, q, "noFxSummon").length) return [];
  const nx = kageNexus(st, q) && !ruleFlags(st, q, "noFreeSummon").length && !ruleFlags(st, q, "noFreeSummonAll9W3").length;
  return pl.hand.filter(c => { if (!isKage(c.no) || (shinOnly && !isShinKage(c.no))) return false; const {lv1, cost} = kageCost(st, q, c); return reserveAvail(pl) >= lv1 + (nx && !isShinKage(c.no) ? 0 : cost); }).map(c => c.uid);
}
// 9期 K2 印 kusemiK2（常時 tgt self。【煌空蝉】BS43-X03）：このスピリットが相手の効果の対象になるとき、このスピリットの煌臨元カード1枚を、コストを支払わずに召喚できる。その後、その効果の対象をそのスピリットのみにする
// 推定：召喚できるのは煌臨元のスピリットカード・ブレイヴカード（スピリット状態）。コアはリザーブから Lv1 の数（足りなければ召喚できない）。「すべて」の効果・対象を選ばない効果では聞かない
function kusemiQK2(st, p, A) {
  const q = other(p), sel = A.ctx.sel || []; if (!sel.length || A.ctx.kuDoneK2) return;
  for (const h of st.players[q].field) if (sel.includes(h.uid) && (h.kou || []).length && staticActive(st, q, h).some(([t]) => t.op === "flag" && t.k === "kusemiK2" && t.tgt === "self") && kusemiCandsK2(st, q, h).length) { A.ctx.kuQK2 = {q, host: h.uid}; return; }
}
function kusemiCandsK2(st, q, h) { const pl = st.players[q]; if (ruleFlags(st, q, "noFxSummon").length) return []; return (h.kou || []).filter(k => { const fa = face(k.no, k.side || "A"); if (!(fa.kind === "spirit" || fa.brave) || !(fa.levels || []).length) return false; return kusemiCoresK2(pl, h) + pl.cores.reserve + (pl.soul === "reserve" ? 1 : 0) >= Math.max(1, Math.min(...fa.levels.map(x => x[1]))); }).map(k => k.uid); }
// 【煌空蝉】のコアはリザーブからだけでなくフィールドのカードからも置ける（公式Q&A BS43-X03：煌空蝉を発揮したスピリットのコアを置いてもよい。どれから置くかは推定：ほかのカードの Lv1 を超える分→このスピリットの順で自動。ソウルコアは最後まで残す）
const kusemiCoresK2 = (pl, h) => pl.field.reduce((a, x) => a + (x.uid === h.uid ? x.cores || 0 : Math.max(0, (x.cores || 0) - (face(x.no, x.side || "A").levels.length ? lv1Cost(x) : 0))), 0);
function kusemiDoK2(st, A, K, u) {
  const q = K.q, pl = st.players[q], h = pl.field.find(x => x.uid === K.host); if (!h) return;
  const i = (h.kou || []).findIndex(k => k.uid === u); if (i < 0) return;
  const k = h.kou.splice(i, 1)[0]; if (!h.kou.length) delete h.kou; pl.trash.push(k);
  const fa = face(k.no, k.side || "A"), lv1 = Math.max(1, Math.min(...fa.levels.map(x => x[1])));
  const wantSoul = pl.soul === "reserve" && pl.cores.reserve + kusemiCoresK2(pl, h) < lv1;
  const fromR = Math.min(lv1 - (wantSoul ? 1 : 0), pl.cores.reserve);
  let need = lv1 - (wantSoul ? 1 : 0) - fromR, got = 0;
  const give = (x, n) => { n = Math.min(n, need); if (n > 0) { x.cores -= n; need -= n; got += n; } };
  for (const x of pl.field) if (x.uid !== h.uid) give(x, Math.max(0, (x.cores || 0) - (face(x.no, x.side || "A").levels.length ? lv1Cost(x) : 0)));
  give(h, h.cores || 0);
  moveCard(st, k.uid, "field", q, {reserve: fromR}, wantSoul ? "reserve" : null);
  const fc = pl.field.find(x => x.uid === k.uid); if (!fc) return; fc.byFx = true; fc.cores += got;
  log(st, q, `【煌空蝉】${cnameFc(h)} の煌臨元カード ${fa.name} をコストを支払わずに召喚し、相手の効果の対象をそのスピリットだけにした`);
  fire(st, "summon", q, fc); fireEvent(st, "summoned", {owner: q, card: fc, by: q});
  A.ctx.kuDoneK2 = true;
  const magic = !A.inline && (abilityOf(A.no, A.side, A.ab) || {}).kind === "magic";
  if (armored(st, q, fc, A) || (magic && hasState(st, q, fc, "noOpMagic"))) { A.ctx.sel = []; A.ctx.did = false; log(st, q, `${cnameFc(fc)} はその効果を受けない`); return; }  // 受けなくても対象は変わる（公式Q&A BS43-X03）
  A.ctx.sel = [fc.uid]; A.ctx.did = true;
}
function kageSummon(st, A, q, uid, free, nCore) {
  const pl = st.players[q], c = pl.hand.find(x => x.uid === uid); if (!c) return;
  const {lv1, cost} = kageCost(st, q, c), fa = face(c.no, c.side || "A");
  if (free) { const nx = kageNexus(st, q); if (!nx) return; nx.state = "tapped"; log(st, q, `${cnameFc(nx)} を疲労させて、コストを支払わずに召喚する`); fireEvent(st, "tapped", {owner: q, card: nx, by: q, effect: true}); }
  else payFromReserve(st, q, cost);
  const W = Math.max(lv1, nCore || 0), wantSoul = pl.cores.reserve < W && pl.soul === "reserve", k = Math.min(W - (wantSoul ? 1 : 0), pl.cores.reserve);
  moveCard(st, uid, "field", q, {reserve: k}, wantSoul ? "reserve" : null);
  const fc = pl.field.find(x => x.uid === uid); fc.byFx = true; summonTapCheck(st, q, fc, true);
  log(st, q, `【影武者】${fa.name} を召喚（${free ? "コストを支払わずに" : "コスト" + cost + "を支払い"}）し、相手の効果の対象をこのスピリットだけにした`);
  fire(st, "summon", q, fc); fireEvent(st, "summoned", {owner: q, card: fc, by: q});
  const magic = !A.inline && (abilityOf(A.no, A.side, A.ab) || {}).kind === "magic";
  if (armored(st, q, fc, A) || (magic && hasState(st, q, fc, "noOpMagic"))) { A.ctx.sel = []; A.ctx.did = false; log(st, q, `${cnameFc(fc)} はその効果を受けない`); return; }
  A.ctx.sel = [uid]; A.ctx.did = true;
  if (st.step === "attack" && st.active !== q && staticActive(st, q, fc).some(([t]) => t.op === "flag" && t.k === "kageEndAtk")) A.ctx.kgEnd = {uid, q};
}
function kageEnd(st, ctx) {  // 【影武者】で対象になった効果で消滅/破壊された（7期 BS33-033）
  const {uid, q} = ctx.kgEnd, pl = st.players[q]; if (!pl.trash.some(x => x.uid === uid)) return;
  delete ctx.kgEnd; if (ruleFlags(st, q, "noEndAttack").length) { log(st, q, "相手の効果で、アタックステップを終了できない"); return; }
  (st.turnRules = (st.turnRules || []).filter(r => r.turn === st.turn)).push({k: "attackEnd", p: q, turn: st.turn, text: "このバトルが終了したら、アタックステップを終了する"});
  log(st, q, "【影武者】で対象になったスピリットが倒れた：このバトルが終了したら、アタックステップを終了する"); fireEvent(st, "atkend_fx", {owner: q, by: q, srcKind: "spirit"});
}
// ===== 9期 担当 W3（BS43・BSC30）の部品。PARTS.md「9期 担当 W3 の部品」 =====
// 手順（execStep から呼ぶ。選ぶものが無い手順）
const W9W3X = {
  clearSel9W3(st, p, s, A, ctx) { ctx.sel = []; },  // 次の pick の前に、前の選びを消す（BSC30-010）
  handRemoveAll9W3(st, p, s, A, ctx) {  // 自分の手札/手元のカードすべてをゲームから除外（BS43-XX01）
    const pl = st.players[p], hs = pl.hand.slice(); for (const h of hs) { delete h.temoto; moveCard(st, h.uid, "removed", p); }
    log(st, p, `手札/手元のカード${hs.length}枚をゲームから除外した`); ctx.did = hs.length > 0;
  },
  handDiscardAll9W3(st, p, s, A, ctx) {  // お互い（who）の手札/手元のカードすべてを破棄（BS43-RVXX01）
    for (const q of s.who === "both" ? [p, other(p)] : [s.who === "op" ? other(p) : p]) { const pl = st.players[q]; for (const h of pl.hand) delete h.temoto; const us = pl.hand.map(h => h.uid); if (us.length) handMove(st, q, us, "trash", "chosen"); }
  },
  coreShift9W3(st, p, s, A, ctx) {  // 控えた（sel0）相手のスピリットのコア1個を、選んだ（sel）別の相手のスピリットに移す。ソウルコアでないコアから（推定。BSC30-019）
    let from = null, to = null; try { from = cardAt(st, (ctx.sel0 || [])[0]); to = cardAt(st, (ctx.sel || [])[0]); } catch (e) {}
    ctx.did = false; if (!from || !to || from[1] !== "field" || to[1] !== "field" || from[2].uid === to[2].uid || from[0] !== to[0]) return;
    const q = from[0], a = from[2], b = to[2];
    if ((a.cores || 0) > 0) { a.cores--; b.cores = (b.cores || 0) + 1; } else if (st.players[q].soul === a.uid) st.players[q].soul = b.uid; else return;
    log(st, p, `${cnameFc(a)} のコア1個を ${cnameFc(b)} に移した`); ctx.did = true; ruleProcess(st);
  },
  accelDone9W3(st, p, s, A, ctx) {  // 【アクセル】の効果を使った（手元に置かずに召喚したとき。temotoSelf の数え方・出来事だけ行う）
    const hc = st.players[p].hand.find(x => x.uid === A.src) || st.players[p].field.find(x => x.uid === A.src) || {uid: A.src, no: A.no, side: A.side};
    (st.accelUsed = st.accelUsed || {})[p] = st.turn; accelCount9W3(st, p);
    fireEvent(st, "accel", {owner: p, card: hc, by: p, face: face(A.no, A.side)});
    accelAgain9W3(st, p, A);
  },
  tally9W3(st, p, s, A, ctx) { if (ctx.did) ctx.tally9W3 = (ctx.tally9W3 || 0) + 1; },  // 直前の手順ができた回数を数える
  tallyMult9W3(st, p, s, A, ctx) { ctx.mult = ctx.tally9W3 || 0; },  // 数えた回数を「〜につき」の数に
  burstBottom9W3(st, p, s, A, ctx) {  // who のセットしているバースト1つをオープンしてデッキの下に戻す
    const q2 = s.who === "op" ? other(p) : p, pl = st.players[q2], b = pl.burst; ctx.did = false; if (!b) return;
    const nm = face(b.no, b.side || "A").name; moveCard(st, b.uid, "deck_bottom", q2);
    log(st, p, `${q2 === p ? "自分" : "相手"}のバースト（${nm}）をオープンして、デッキの下に戻した`); ctx.did = true;
  },
  openUntil9W3(st, p, s, A, ctx) {  // 自分のデッキを上から、f（type）に合うカードが出るまでオープン（上限 max）。出たカードを手札に、残りは破棄
    const pl = st.players[p], got = []; let hit = null;
    for (let i = 0; i < (s.max || 99) && pl.deck.length; i++) { const c = pl.deck.shift(); got.push(c); const fa = face(c.no, c.side || "A"); if (typeOk(fa.kind, s.type, s.f) && cardOk(st, p, null, fa, s.f || {}, true)) { hit = c; break; } }
    log(st, p, `デッキの上から${got.length}枚をオープン：${got.map(c => face(c.no, c.side || "A").name).join("・") || "なし"}`); if (got.length) fx(st, "reveal", p, got);
    if (hit && noFxHand(st, p, face(A.no, A.side).kind)) { log(st, p, "効果で、手札を増やせない"); hit = null; }
    if (hit) { pl.hand.push(hit); log(st, p, `${face(hit.no, hit.side || "A").name} を手札に加えた`); handAdded(st, p, 1, A); }
    const rest = got.filter(c => c !== hit); pl.trash.push(...rest); if (rest.length) log(st, p, `残り${rest.length}枚を破棄`);
    ctx.did = !!hit;
  },
  kyoMill9W3(st, p, s, A, ctx) {  // 【大強襲】の「相手のデッキを上からN枚破棄」。このスピリットの常時 kyoushuMillPlus9W3（v＝色）があれば、その色のシンボル1つにつき+1枚
    const me = st.players[p].field.find(x => x.uid === A.src); let k = s.n || 0;
    const fl = me ? staticActive(st, p, me).map(([t]) => t).find(t => t.op === "flag" && t.k === "kyoushuMillPlus9W3") : null;
    if (fl) { const add = fieldSymbols(st, p).filter(([sy]) => sy.includes(fl.v)).length; if (add) log(st, p, `${cnameFc(me)}：${fl.v}のシンボル${add}つで、破棄する枚数を+${add}枚`); k += add; }
    execStep(st, p, {op: "mill", n: k}, A);
  },
  zoneDiscard9W3(st, p, s, A, ctx) {  // 選んだ相手の手元のカードを破棄する
    let n = 0;
    for (const u of ctx.sel || []) for (const q of [p, other(p)]) { const pl = st.players[q], h = pl.hand.find(x => x.uid === u && x.temoto); if (!h) continue; pl.hand = pl.hand.filter(x => x !== h); delete h.temoto; pl.trash.push(h); log(st, q, `手元の ${face(h.no, h.side || "A").name} を破棄した`); fx(st, "discard", q, [h], {hand: true}); n++; }
    ctx.did = n > 0;
  },
  gameMark9W3(st, p, s, A, ctx) { (st.gameUse9W3 = st.gameUse9W3 || {})[A.src + "#" + s.key] = true; },  // このスピリットのゲーム中1回の印（同じ uid＝煌臨しても同じスピリット）
  keepBottom9W3(st, p, s, A, ctx) {  // 相手の手札/手元/フィールドのカードを n 枚残し（ctx.keep9W3＋手札から見ないで）、それ以外をデッキの下に戻す
    const q = other(p), pl = st.players[q], keep = new Set(ctx.keep9W3 || []);
    const handImm = ruleFlags(st, q, "handImmune").length > 0;
    const hidden = pl.hand.filter(h => !h.temoto && !keep.has(h.uid)); shuffle(st, hidden);
    for (const h of hidden.slice(0, Math.max(0, (s.n || 4) - keep.size))) keep.add(h.uid);
    const back = []; let k = 0;
    for (const h of pl.hand.slice()) if (!keep.has(h.uid) && !(handImm && !h.temoto)) back.push(h.uid);
    for (const fc of pl.field.slice()) if (!keep.has(fc.uid) && !isGod(face(fc.no, fc.side)) && !armored(st, q, fc, A)) back.push(fc.uid);
    for (const u of back) { try { moveCard(st, u, "deck_bottom", q); k++; } catch (e) {} }
    log(st, p, `相手の手札/手元/フィールドのカード${keep.size}枚を残し、ほか${k}枚を相手のデッキの下に戻した`); ctx.did = k > 0; ruleProcess(st);
  },
};
// 選ぶものがある手順（runAuto0 から呼ぶ。"wait"＝相手か自分に聞く）
const W9W3P = {
  zoneCore9W3(st, p, s, A, ctx) {  // 相手のリザーブ/スピリット/ネクサスのどれか1つを選び、そのコア1個を相手のトラッシュに（BS43-014。選ぶのは自分）
    const q = other(p), pl = st.players[q], kindOf = x => face(x.no, x.side).kind;
    const sp = pl.field.filter(x => isSpK(kindOf(x)) && totalCores(st, q, x) > 0 && !armored(st, q, x, A)).map(x => x.uid), nx = pl.field.filter(x => kindOf(x) === "nexus" && (x.cores || 0) > 0 && !armored(st, q, x, A)).map(x => x.uid);
    if (ctx.zc9) { const cands = ctx.zc9 === "nexus" ? nx : sp; delete ctx.zc9; if (!cands.length) { ctx.did = false; return "skip"; }
      prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：コア1個をトラッシュに置く相手の${cands === nx ? "ネクサス" : "スピリット"}を選ぶ`, cands, n: 1, upto: false, goal: "hurt", what: "field", w9w3: "zc2"}); return "wait"; }
    const opts = [].concat(pl.cores.reserve > 0 ? ["相手のリザーブ"] : [], sp.length ? ["相手のスピリット"] : [], nx.length ? ["相手のネクサス"] : []);
    if (!opts.length) { ctx.did = false; return "skip"; }
    prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：どこのコア1個を相手のトラッシュに置く？`, cands: opts, n: 1, upto: false, goal: "help", what: "pick1", w9w3: "zc1"}); return "wait";
  },
  opDisc9W3(st, p, s, A, ctx) {  // 「相手が相手の手札1枚を破棄しなければ、〜」：相手が破棄するかを決める。破棄しなかった（できなかった）とき ctx.did（BS43-023）
    const q = other(p), cands = st.players[q].hand.filter(h => !h.temoto).map(h => h.uid);
    if (!cands.length) { ctx.did = true; return "skip"; }
    prompt(st, q, "choose", {reason: `相手の ${face(A.no, A.side).name}：手札1枚を破棄する？（破棄しなければ、${s.what || "相手の効果が発揮される"}）`, cands, n: 1, upto: true, goal: "help", what: "hand", cards: cands.map(u => ({uid: u, no: st.players[q].hand.find(h => h.uid === u).no})), w9w3: "od"}); return "wait";
  },
  zsel9W3(st, p, s, A, ctx) {  // who の手元のカードを n 枚選ぶ（選ぶのは自分。手元は公開）
    const q = s.who === "op" ? other(p) : p, cands = st.players[q].hand.filter(h => h.temoto).map(h => h.uid);
    if (!cands.length) { ctx.sel = []; ctx.did = false; return "skip"; }
    prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：${q === p ? "自分" : "相手"}の手元のカードを${s.n || 1}枚選ぶ`, cands, n: s.n || 1, upto: !!s.upto, goal: q === p ? "help" : "hurt", what: "hand", cards: cands.map(u => ({uid: u, no: st.players[q].hand.find(h => h.uid === u).no})), w9w3: "zsel"});
    return "wait";
  },
  keepPick9W3(st, p, s, A, ctx) {  // 相手のフィールド/手元のカード（公開のもの）から、残すものを n 枚まで選ぶ（足りない分は手札から見ないで）
    const q = other(p), pl = st.players[q];
    const cands = pl.field.filter(fc => !isGod(face(fc.no, fc.side)) && !armored(st, q, fc, A)).map(fc => fc.uid).concat(pl.hand.filter(h => h.temoto).map(h => h.uid));
    if (!cands.length) { ctx.keep9W3 = []; return "skip"; }
    prompt(st, p, "choose", {reason: `${face(A.no, A.side).name}：相手のフィールド/手元のカードから、残すカードを${s.n || 4}枚まで指定する（残りの枠は相手の手札から見ないで指定）`, cands, n: Math.min(s.n || 4, cands.length), upto: true, goal: "hurt", what: "field", w9w3: "keep"});
    return "wait";
  },
};
function W9W3C(st, p, A, pick, pr) {  // 上の手順の答え
  if (pr.w9w3 === "zsel") { A.ctx.sel = pick.slice(); A.ctx.did = pick.length > 0; }
  if (pr.w9w3 === "keep") A.ctx.keep9W3 = pick.slice();
  if (pr.w9w3 === "zc1") { const q = other(p); if (pick[0] === "相手のリザーブ") { st.players[q].cores.reserve--; st.players[q].cores.trash++; log(st, p, "相手のリザーブのコア1個を相手のトラッシュに置いた"); A.ctx.did = true; } else { A.ctx.zc9 = pick[0] === "相手のネクサス" ? "nexus" : "spirit"; A.pc--; } }  // スピリット/ネクサス：もう1度この手順で、どれかを選ぶ
  if (pr.w9w3 === "zc2") { A.ctx.sel = pick.slice(); execStep(st, p, {op: "rmcore", tgt: "sel", n: 1, to: "trash", keepSoul: false}, A); ruleProcess(st); }
  if (pr.w9w3 === "od") { const q = other(p); if (pick.length) { handMove(st, q, pick.slice(0, 1), "trash", "chosen"); A.ctx.did = false; } else { log(st, q, "手札を破棄しなかった"); A.ctx.did = true; } }
}
// 条件（condOk0 から呼ぶ）
// ---- 先行実装（2026-12-24 ユーザーのデッキ。FIX7C_EARLY と対）
function goneNow(st, uids) { ruleProcess(st); return (uids || []).filter(u => { try { return cardAt(st, u)[1] !== "field"; } catch (e) { return true; } }).length; }
Object.assign(W9W3X, {
  godSealEarly(st, p, s, A, ctx) { st.godSealEarly = {p: other(p), turn: st.turn}; log(st, p, "相手の疲労している創界神ネクサスは、次のターンのメインステップまで回復できず、《神託》/【神技】を発揮できない"); ctx.did = true; },
  earlyGone(st, p, s, A, ctx) { const k = goneNow(st, ctx.sel); ctx.eg = (s.reset ? 0 : ctx.eg || 0) + k; ctx.mult = ctx.eg; ctx.did = ctx.eg > 0; },
  earlyOnce(st, p, s, A, ctx) { const key = `${p}:${face(A.no, A.side).name}#early-${s.k}`, used = st.used = st.used || {}; if (used[key] === st.turn) { A.pc += s.skip; ctx.did = false; } else used[key] = st.turn; },
  earlySoulTo(st, p, s, A, ctx) { const pl = st.players[p], to = pl.field.find(x => x.uid === (ctx.sel || [])[0]); ctx.did = false; if (!to || pl.soul === to.uid) return;
    if (pl.soul === "reserve") { takeCores(st, p, "reserve", 1, true); to.cores = to.cores || 0; pl.soul = to.uid; ctx.did = true; } else { const from = pl.field.find(x => x.uid === pl.soul); if (from) { pl.soul = to.uid; ctx.did = true; } }
    if (ctx.did) { log(st, p, `ソウルコアを ${cnameFc(to)} に置いた`); ruleProcess(st); } },
  earlySnap(st, p, s, A, ctx) { ctx.snap = st.players[other(p)].field.map(c => c.uid); },
  earlyNoVanishUnblock(st, p, s, A, ctx) { if (goneNow(st, ctx.snap)) return; for (const fc of st.players[p].field) (fc.fx = fc.fx || []).push({k: "unblockable", v: true, dur: "turn"}); log(st, p, "このターン中、自分のスピリットはブロックされない"); },
  earlyDistinct(st, p, s, A, ctx) { const seen = new Set(); ctx.sel = (ctx.sel || []).filter(u => { const n = face(cardAt(st, u)[2].no).name; if (seen.has(n)) return false; seen.add(n); return true; }); },
  earlySummonFx(st, p, s, A, ctx) {  // 選んだカードの『このスピリットの召喚時』効果1つを、このカードの効果として発揮する（BS46-X10・BS70-CX01）
    let c = null; try { c = cardAt(st, (ctx.sel || [])[0])[2]; } catch (e) {} ctx.did = false; if (!c) return;
    const fa = face(c.no, c.side || "A"), ab = (fa.abilities || []).find(a => a.kind === "trigger" && (a.trig || []).includes("summon") && a.steps && !a.tenshou);  // 【転召】は召喚時効果ではない
    if (s.remove) { moveCard(st, c.uid, "removed", p); log(st, p, `${fa.name} をゲームから除外した`); }
    if (!ab) { log(st, p, `${fa.name} には自動で発揮できる『召喚時』効果が無い`); return; }
    (st.pend = st.pend || []).push({player: p, reason: `${fa.name} の『召喚時』効果`, auto: {src: A.src, no: A.no, side: A.side, inline: {steps: JSON.parse(JSON.stringify(ab.steps)), text: ab.text}, pc: 0, ctx: {sel: [], did: true, open: []}}}); ctx.did = true; },
  earlyEva(st, p, s, A, ctx) { const pl = st.players[p]; for (let i = 0; i < 3 && pl.cores.trash > 0; i++) { const to = pl.field.find(x => face(x.no, x.side || "A").name.includes("エヴァンゲリオン") && isSpK(face(x.no, x.side || "A").kind)); if (!to) break; pl.cores.trash--; to.cores++; log(st, p, `トラッシュのコア1個を ${cnameFc(to)} に置いた`); } },
  earlyOpTrashCore(st, p, s, A, ctx) { const op = st.players[other(p)]; if (op.cores.trash > 0) { op.cores.trash--; log(st, other(p), "トラッシュのコア1個をボイドに置いた"); } },
});
// 先行実装：メインステップで使える、手札以外からの召喚（画面はボタン。view の earlyActs）
function earlyActList(st, p) {
  const out = [], pl = st.players[p]; if (!st.prompt || st.prompt.kind !== "main" || st.prompt.player !== p) return out;
  if (pl.field.some(x => staticActive(st, p, x).some(([t]) => t.op === "flag" && t.k === "trashSoulSummonEarly")) && (pl.soul === "reserve" || pl.field.some(x => x.uid === pl.soul)))
    for (const c of pl.trash) { const f = face(c.no, c.side || "A"); if (f.kind === "spirit" && !f.brave && (f.families || []).includes("呪鬼")) out.push({type: "summon_early", uid: c.uid, name: f.name, label: "トラッシュから召喚（ソウルコア使用）"}); }
  for (const c of pl.souls || []) { const f = face(c.no, c.side || "A"); if (/【復活】/.test(f.effect || "") && (st.used || {})[`${p}:${f.name}#revive`] !== st.turn) out.push({type: "revive", uid: c.uid, name: f.name, label: "【復活】魂状態から配置"}); }
  return out;
}
function actSummonEarly(st, p, a) {
  if (!earlyActList(st, p).some(x => x.type === "summon_early" && x.uid === a.card)) err("今はその召喚はできない");
  const c = st.players[p].trash.find(x => x.uid === a.card);
  withRollback(st, () => { const ctx = {sel: [c.uid], did: false, open: []}; execStep(st, p, {op: "summon", tgt: "sel", how: "召喚", soulPay: true}, {src: c.uid, no: c.no, side: c.side || "A", inline: {steps: []}, pc: 0, ctx}); if (!ctx.did) err("コストが払えないので召喚できない"); ruleProcess(st); });
}
function actRevive(st, p, a) {
  if (!earlyActList(st, p).some(x => x.type === "revive" && x.uid === a.card)) err("今は復活できない");
  withRollback(st, () => { const pl = st.players[p], c = pl.souls.find(x => x.uid === a.card), f = face(c.no, c.side || "A"); pl.souls = pl.souls.filter(x => x !== c); pl.hand.push(c);
    const ctx = {sel: [c.uid], did: false, open: []}; execStep(st, p, {op: "summon", tgt: "sel", how: "配置"}, {src: c.uid, no: c.no, side: c.side || "A", inline: {steps: []}, pc: 0, ctx}); if (!ctx.did) err("コストが払えないので配置できない"); (st.used = st.used || {})[`${p}:${f.name}#revive`] = st.turn; ruleProcess(st); });
}
// 先行実装 LM19-02：疲労している相手の創界神ネクサスは、次のターンのメインステップまで回復できず、《神託》/【神技】を発揮できない
function godSealEarlyOn(st, q, fc) { const s = st.godSealEarly; return !!(s && s.p === q && fc && fc.state !== "up" && isGod(face(fc.no, fc.side || "A")) && (st.turn === s.turn || st.turn === s.turn + 1 && ["start", "core", "draw", "refresh"].includes(st.step))); }
const W9W3COND = {
  earlyOnNexus(st, p, c, srcUid) { const fc = st.players[p].field.find(x => x.uid === srcUid); return !!(fc && face(fc.no, fc.side || "A").kind === "nexus" && bravesOf(fc).length); },
  early7names(st, p) { const names = new Set();  // カード名の異なる「魔界七将」の数。「カード名：「魔界七将デスペルト」として扱う」（BS45-014 Lv2）も数える
    for (const x of st.players[p].field) { const f = face(x.no, x.side || "A"); if (!isSpK(f.kind)) continue;
      const n = [f.name, ...selfNamed(st, p, x), ...groupFlags(st, p, x, "nameAs").map(s => String(s.v)), ...fxOf(x, "nameAs").map(s => String(s.v))].find(v => v.includes("魔界七将")); if (n) names.add(n); }
    return names.size >= 7; },
  earlyKouBrave(st, p, c, srcUid) { const fc = st.players[p].field.find(x => x.uid === srcUid); return !!(fc && (fc.kou || []).length && bravesOf(fc).length && st.active === p); },
  earlyOboro(st, p) { const pl = st.players[p]; const has = c => face(c.no, c.side || "A").name.includes("相棒武者オボロ");
    return ((pl.souls || []).some(has) || pl.field.some(x => (x.kou || []).some(has))) && ["p1", "p2"].some(w => st.players[w].field.some(x => isSpK(face(x.no, x.side || "A").kind) && level(st, w, x) === 2)); },
  trashSymOnly9W3(st, p, c) {  // 【輝石奥義】：自分のトラッシュのシンボルが c の色だけ（究極シンボルもない）で n つ以上
    let k = 0;
    for (const x of st.players[p].trash) for (const sy of face(x.no, x.side || "A").symbols || []) { if (sy.includes("極")) return false; const cols = [...sy].filter(ch => COLORS.includes(ch)); if (!cols.length) continue; if (cols.some(ch => ch !== c.c)) return false; k++; }
    return k >= c.n;
  },
  cardsOnly9W3(st, p, c) {
    if (ruleFlags(st, p, "yamiIgnoreW1").length) return true;  // 10期 W1 yamiIgnoreW1  // 【闇奥義】：自分のフィールド（合体しているブレイヴも。煌臨元は数えない）と手元のカードが c の色だけで n 枚以上（色の無いカードは数えない）
    const pl = st.players[p], cols = []; let k = 0;
    for (const fc of pl.field) { cols.push(attrOf(st, p, fc, face(fc.no, fc.side)) || ""); for (const b of bravesOf(fc)) cols.push(braveFace(b).attributes || ""); }
    for (const h of pl.hand) if (h.temoto) cols.push(face(h.no, h.side || "A").attributes || "");
    for (const a of cols) { const cs = [...a].filter(ch => COLORS.includes(ch)); if (!cs.length) continue; if (cs.some(ch => ch !== c.c)) return false; k++; }
    return k >= c.n;
  },
  temotoGroups9W3(st, p, c) {  // 自分の手元に、f に合う「同じコストのカード ns[0] 枚」と「別の同じコストのカード ns[1] 枚」がある（フルハウス）
    const cnt = {};
    for (const h of st.players[p].hand) if (h.temoto) { const fa = face(h.no, h.side || "A"); if (cardOk(st, p, null, fa, c.f || {}, true)) cnt[fa.cost || 0] = (cnt[fa.cost || 0] || 0) + 1; }
    const ks = Object.keys(cnt); return ks.some(x => cnt[x] >= c.ns[0] && ks.some(y => y !== x && cnt[y] >= c.ns[1]));
  },
  gameOnce9W3(st, p, c, srcUid, A) { return !((st.gameUse9W3 || {})[(A ? A.src : srcUid) + "#" + c.key]); },  // このスピリットがゲーム中まだ使っていない
  evNge9W3(st, p, c, srcUid, A) { return ((A && A.ctx && A.ctx.evN) || 0) >= c.n; },  // 出来事の数（1度に増えた手札の枚数など）が n 以上
  milledAccel9W3(st, p, c, srcUid, A) { return ((A && A.ctx.milled) || []).some(u => { try { const fa = face(cardAt(st, u)[2].no); return fa.kind === "magic" || (isSpK(fa.kind) && (fa.abilities || []).some(ab => ab.accel)); } catch (e) { return false; } }); },  // この効果で破棄したカードにマジックカード/【アクセル】を持つスピリットカードがある（BS43-069）
  opMain9W3(st, p) { return st.active !== p && st.step === "main"; },  // 『相手のメインステップ』で発揮している（BSC30-008）
  handNge9W3(st, p, c) { return st.players[c.who === "op" ? other(p) : p].hand.filter(h => !h.temoto).length >= c.n; },  // 手札（手元は除く）が n 枚以上
};
// 決まり noCmpHand9W3（BS43-XX01。tgt rule who me）：自分のスピリットがBPを比べるとき、手札1枚を破棄して、BPを比べずにバトルを終了させる。
// 使うかは自動（推定：自分のスピリットが負ける（BPが同じか低い）ときだけ、手札のコストの低いカードを破棄して使う）
function noCmpHand9W3(st, p, q, att, blk) {
  for (const [x, mine, foe] of [[p, att, blk], [q, blk, att]]) {
    if (!ruleFlags(st, x, "noCmpHand9W3").length) continue;
    if (bp(st, x, mine) > bp(st, other(x), foe)) continue;
    const pl = st.players[x], h = pl.hand.filter(c => !c.temoto).sort((u, v) => face(u.no, u.side || "A").cost - face(v.no, v.side || "A").cost)[0]; if (!h) continue;
    handMove(st, x, [h.uid], "trash", "chosen"); log(st, x, `（自動）手札1枚を破棄して、BPを比べずにバトルを終了させた`); return true;
  }
  return false;
}
function accelCount9W3(st, p) { const m = st.accelCnt9W3 && st.accelCnt9W3.turn === st.turn ? st.accelCnt9W3 : (st.accelCnt9W3 = {turn: st.turn}); m[p] = (m[p] || 0) + 1; }
// 決まり magicAccelOnce9W3：お互い、ターンに1回しかマジックカード/【アクセル】を使えない（マジックと【アクセル】を合わせて数える。推定）
function magicAccelOnce9W3(st, p) {
  if (!ruleFlags(st, p, "magicAccelOnce9W3").length) return false;
  const mc = st.magicCnt && st.magicCnt.turn === st.turn ? (st.magicCnt[p] || 0) : 0, ac = st.accelCnt9W3 && st.accelCnt9W3.turn === st.turn ? (st.accelCnt9W3[p] || 0) : 0;
  return mc + ac >= 1;
}
// fx accelTwice9W3（BS43-056）：このスピリットのアタック中、自分の【アクセル】の効果発揮後、同じ効果をもう1度、コストを支払わずに発揮できる（もう1度の分は繰り返さない）
function accelAgain9W3(st, p, A) {
  if (A.inline || A.accelRepeat9W3) return;
  const b = st.battle; if (!b || b.player !== p || b.ended) return;
  const at = st.players[p].field.find(x => x.uid === b.attacker); if (!at || !hasFx(at, "accelTwice9W3")) return;
  const ab = abilityOf(A.no, A.side, A.ab); if (!ab || !ab.accel || !ab.steps) return;
  const body = []; for (let i = 0; i < ab.steps.length; i++) { const t = ab.steps[i]; if (i === 0 && t.op === "pay") continue; if (t.op === "temotoSelf" || t.op === "accelDone9W3" || t.afterAccel) break; body.push(t); }
  if (!body.length) return;
  const name = face(A.no, A.side).name;
  st.windows.splice(1, 0, {player: p, reason: `${name}：【アクセル】の効果をもう1度`, auto: {src: A.src, no: A.no, side: A.side, inline: {steps: [{op: "may", what: `${name} の【アクセル】の効果をもう1度、コストを支払わずに発揮する`}].concat(body), text: `${name} の【アクセル】の効果をもう1度`}, pc: 0, ctx: {sel: [], did: true, open: []}, accelRepeat9W3: true}});
  log(st, p, `${cnameFc(at)} の効果：${name} の【アクセル】の効果をもう1度発揮できる`);
}
// fx magicNegate9W3（BSC30-003。v：colors・pay "tapF"・f・accel）：このバトル中、相手の colors のマジック（accel なら【アクセル】も）を、f に合う自分のスピリット1体を疲労させて無効にする（使えるときは自動。推定）
function negator9W3(st, p, mf, accel) {
  const q = other(p);
  for (const fc of st.players[q].field) for (const x of fxOf(fc, "magicNegate9W3")) {
    const v = x.v || {}; if (accel && !v.accel) continue;
    if (v.colors && !(mf && [...(mf.attributes || "")].some(ch => v.colors.includes(ch)))) continue;
    const t = st.players[q].field.find(y => y.state === "up" && isSpK(face(y.no, y.side).kind) && cardOk(st, q, y, face(y.no, y.side), v.f || {}, true));
    if (t) return {fc, s: {pay: "tapF9W3"}, payFc: t};
  }
  return null;
}
function negPay9W3(st, q, ng, name) { const t = ng.payFc; t.state = "tapped"; log(st, q, `${cnameFc(t)} を疲労させて、${name} の効果を無効にした（${cnameFc(ng.fc)} の効果）`); fireEvent(st, "tapped", {owner: q, card: t, by: q, effect: true}); }
// 【アクセル】を使ったとき：無効にされるなら、コストだけ払って効果は発揮しない（手札に残る。推定）
function accelNegated9W3(st, p, fc, fa, ab) {
  const ng = negator9W3(st, p, fa, true); if (!ng) return false;
  const pay = ab.steps.find(s => s.op === "pay"); if (pay) { const n = Math.max(pay.min || 0, pay.n - (pay.reds && pay.reds.length ? maxMatch(fieldSymbols(st, p).map(x => x[0]), pay.reds) : 0)); const k = Math.min(n, st.players[p].cores.reserve); st.players[p].cores.reserve -= k; st.players[p].cores.trash += k; log(st, p, `${fa.name}：${k}コスト支払った`); }
  (st.accelUsed = st.accelUsed || {})[p] = st.turn; accelCount9W3(st, p);
  negPay9W3(st, other(p), ng, `【アクセル】${fa.name}`); return true;
}
// 決まり magicMute9W3（BS43-036。f）：f に合うマジックの効果は発揮されない（使用はできる）
const stayNW4 = (st, q, names) => (st.players[q].stay || []).filter(c => (names || []).includes(face(c.no, c.side || "A").name)).length;
// 10期 W4：相手のリザーブのソウルコア以外のコアで払える数（CB07-X03：自分のアタックステップに、ターンに1回）
function opRsvPayW4(st, p, no, n) { st.used = st.used || {}; if (!(st.step === "attack" && st.active === p) || st.used[`${p}:${face(no).name}#oprsv`] === st.turn) return 0; return Math.min(n, st.players[other(p)].cores.reserve); }
function magicMuted9W3(st, p, f) { return ruleFlags(st, p, "magicMute9W3").some(r => cardOk(st, p, null, f, r.f || {}, true)); }
// 状態 lifeOpenGuard9W3（BS43-086。常時 tgt self）：相手によって自分のライフが減るとき、デッキの上から1枚オープン。黄のマジックならライフは減らない。オープンしたカードは手札へ（重複しない）
function lifeOpenGuard9W3(st, q, n) {
  if (!n) return n;
  const src = st.players[q].field.find(c => staticActive(st, q, c).some(([s]) => s.op === "flag" && s.k === "lifeOpenGuard9W3")); if (!src) return n;
  const pl = st.players[q], top = pl.deck.shift(); if (!top) return n;
  const fa = face(top.no, top.side || "A"); log(st, q, `${cnameFc(src)}：ライフが減るとき、デッキの上から1枚をオープン：${fa.name}`); fx(st, "reveal", q, [top]);
  if (fa.kind === "magic" && (fa.attributes || "").includes("黄")) { log(st, q, "黄のマジックカードなので、ライフは減らない"); n = 0; }
  pl.hand.push(top); log(st, q, `${fa.name} を手札に加えた`);
  return n;
}
// 状態 coreCap9W3（BS43-X02【虚空域】。tgt all・v）：当たるスピリットはコアを v+1 個以上にできない。多い分はリザーブへ（ルールの処理のたびに直す）
function coreCap9W3(st) {
  for (const x of ["p1", "p2"]) for (const c of st.players[x].field) for (const [s] of staticActive(st, x, c)) {
    if (s.op !== "flag" || s.k !== "coreCap9W3" || s.tgt !== "all") continue;
    const q = s.who === "op" ? other(x) : x, A0 = {src: c.uid, no: c.no, side: c.side || "A", inline: {steps: []}, ctx: {}};
    for (const fc of st.players[q].field) {
      if (!isSpK(face(fc.no, fc.side).kind) || !cardOk(st, q, fc, face(fc.no, fc.side), s.f || {}, true) || armored(st, q, fc, A0)) continue;
      let k = 0; while (totalCores(st, q, fc) > s.v && (fc.cores > 0 || st.players[q].soul === fc.uid)) { coreToReserve(st, fc.uid); k++; }
      if (k) log(st, q, `${cnameFc(fc)}：【虚空域】でコアを${s.v}個にした（${k}個をリザーブへ）`);
    }
  }
}
// fx blockFieldVoid9W3（BS43-X02。v：{n}）：このスピリットをブロックするには、相手は自分のスピリットのコア n 個をボイドに置く（ブロックするスピリットは消滅しない分だけ。効果を受けないスピリットからは置けない。どのスピリットからかは自動：Lv1 コストより多い分から、足りなければほかのスピリットから・推定）
function fieldVoidSrc9W3(st, q, x, atk) {
  const fx0 = fxOf(atk, "blockFieldVoid9W3")[0], v = (fx0 && fx0.v) || {}, A0 = {src: v.uid || atk.uid, no: v.no || atk.no, side: v.side || atk.side || "A", inline: {steps: []}, ctx: {}};
  return st.players[q].field.filter(y => isSpK(face(y.no, y.side).kind) && !armored(st, q, y, A0)).map(y => ({y, spare: Math.max(0, Math.min(y.cores || 0, totalCores(st, q, y) - lv1Cost(y))), all: y.uid === x.uid ? 0 : (y.cores || 0)}));
}
function fieldVoidOk9W3(st, q, x, atk, n) { if (!n) return true; const L = fieldVoidSrc9W3(st, q, x, atk); return L.reduce((a, o) => a + (o.y.uid === x.uid ? o.spare : o.all), 0) >= n; }
function fieldVoidPay9W3(st, q, x, atk, n) {
  const L = fieldVoidSrc9W3(st, q, x, atk).sort((a, b) => b.spare - a.spare); let k = n; const got = [];
  for (const o of L) { const t = Math.min(k, o.spare); if (t) { o.y.cores -= t; k -= t; got.push(`${cnameFc(o.y)}${t}個`); } if (!k) break; }
  if (k) for (const o of L.filter(o => o.y.uid !== x.uid && o.y.cores > 0).sort((a, b) => bp(st, q, a.y) - bp(st, q, b.y))) { const t = Math.min(k, o.y.cores); o.y.cores -= t; k -= t; got.push(`${cnameFc(o.y)}${t}個`); if (!k) break; }
  log(st, q, `相手の効果で、ブロックするのにスピリットのコア${n}個（${got.join("・")}）をボイドに置いた`);
}
// 【真・影武者】（kagemusha の v.shin）：ソウルコアが無くても、自分のスピリットが相手の効果の対象になるとき使える。【影武者】としては扱わない
function costMinus9W3(st, p, f) { let d = 0; for (const x of [p, other(p)]) for (const c of st.players[x].field) for (const [r] of staticActive(st, x, c)) { if (r.op !== "flag" || r.tgt !== "rule" || r.k !== "costMinus9W3") continue; const who = r.who || "me"; if ((who === "me" && x !== p) || (who === "op" && x === p)) continue; if (cardOk(st, p, null, f, r.f || {}, true)) d += r.v || 0; } return d; }  // 決まり costMinus9W3（マジックとして使うときの分。召喚のときは payCost）
function lifePayCost9W3(st, p, name) { const pl = st.players[p]; if (pl.cores.life < 1) return; pl.cores.life--; pl.cores.trash++; log(st, p, `${name}：ライフのコア1個をトラッシュに置いて、コスト-3（この効果でバーストは発動しない）`); st.tmpNoBurstOwn = p; try { fireEvent(st, "life_lost", {owner: p, by: p, n: 1}); } finally { delete st.tmpNoBurstOwn; } ruleProcess(st); }  // 9期 W3 costmod lifePay9W3（BS43-RV004）
const isShinKage = no => (face(no).abilities || []).some(ab => ab.zone === "hand" && (ab.steps || []).some(t => t.k === "kagemusha" && t.v && t.v.shin));
// 状態 costTop9W3（絞り）：持ち主のスピリットの中で最もコストが高い（同じなら当たる）
function costTop9W3(st, q, fc) { if (!fc || !st || !st.players || !st.players[q]) return false; const my = curCost(st, q, fc); return st.players[q].field.every(x => !isSpK(face(x.no, x.side).kind) || curCost(st, q, x) <= my); }
// 部品 redirectPick（常時 tgt self・v.kinds）：相手の効果が自分のスピリットを含む2つ以上を対象にしたとき、そのうち自分のスピリット1体を選び、対象をそれだけにできる（3期 古の魔王城）
function redirectPickQ(st, p, A) {
  const kind = A.inline ? "spirit" : (abilityOf(A.no, A.side, A.ab) || {}).kind === "magic" ? "magic" : face(A.no, A.side).kind;
  const sel = A.ctx.sel || [], q = other(p); if (sel.length < 2) return;
  const has = st.players[q].field.some(c => { try { return staticActive(st, q, c).some(([x]) => x.op === "flag" && x.k === "redirectPick" && x.tgt === "self" && ((x.v || {}).kinds || ["spirit", "magic"]).includes(kind)); } catch (e) { return false; } });
  if (!has) return;
  const mine = sel.filter(u => { try { const at = cardAt(st, u); return at[0] === q && at[1] === "field" && isSpK(face(at[2].no, at[2].side).kind); } catch (e) { return false; } });
  if (mine.length) A.ctx.rdQ = {q, cands: mine};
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
  if (hasState(st, w, win, "bpWinUntap") && win.state !== "up") { win.state = "up"; log(st, w, `${cnameFc(win)} は効果で回復した`); }
  if (hasFx(win, "bpWinFam")) { const fams = face(lose.no, lose.side).families || [];
    for (const fc of st.players[other(w)].field.slice()) if (isSpK(face(fc.no, fc.side).kind) && (face(fc.no, fc.side).families || []).some(x => fams.includes(x))) destroyCard(st, w, fc.uid); }
}
// 1期 犬人マードック・英雄の喪失：効果で手札にカードが加えられた（効果のドローも含める・推定）
// 出来事 cores_added：効果でコアがフィールド（スピリット・ネクサス）かリザーブに置かれた（n 個・srcColor：効果のカードの色。2期 蠢く地下墓地）
// 部品 coreGainCap（常時 tgt rule who op）：相手のスピリット/ブレイヴ/ネクサスの効果では、ターンに1個までしか、相手のボイド/トラッシュからコアを相手のライフ/フィールド/リザーブに置けない（4期 BS17-063）
function coreCap(st, p, A, k) {
  if (!k || !A || !A.no || !ruleFlags(st, p, "coreGainCap").length) return k;
  const kd = A.inline ? "spirit" : face(A.no, A.side).kind; if (!["spirit", "brave", "nexus", "ultimate"].includes(kd)) return k;
  const u = st.coreCapUsed && st.coreCapUsed.turn === st.turn ? st.coreCapUsed : (st.coreCapUsed = {turn: st.turn}), left = Math.max(0, 1 - (u[p] || 0)), r = Math.min(k, left);
  u[p] = (u[p] || 0) + r; if (r < k) log(st, p, `相手の効果で、ボイド/トラッシュからコアは${left ? "1個しか" : ""}置けない`); return r;
}
function coresAdded(st, owner, n, A, by) { if (A && A.no) fireEvent(st, "cores_added", {owner, n, srcColor: face(A.no, A.side).attributes || "", srcKind: face(A.no, A.side).kind, by}); }
// 9期 W1 決まり handGainBanW1（who op・min）：手札が min 枚以上の間、デッキ/オープンしたカード/トラッシュからカードを手札に加えられない（ドローも。BS41-XX02）
function handGainBanW1(st, p) { try { return ruleFlags(st, p, "handGainBanW1").some(r => st.players[p].hand.filter(x => !x.temoto).length >= (r.min || 5)); } catch (e) { return false; } }
function noFxHand(st, p, kind, discard = false) { return ["spirit", "nexus", "magic", "brave"].includes(kind) && ruleFlags(st, p, "noFxHand").some(r => !(discard && r.addOnly)); }  // addOnly：増やすことだけできない（4期 BS18-048）  // 部品 noFxHand：スピリット/ネクサス/マジックの効果で、手札を増やす/破棄することができない（4期 BS15-052。推定：ドロー・トラッシュやデッキから手札へ・手札の破棄を止める。場から手札に戻すのは止めない）
function handAdded(st, p, n, A) { fireEvent(st, "hand_added", {owner: p, n, srcKind: (A && A.ctx && A.ctx.srcKind) || (A && A.no ? face(A.no, A.side).kind : null), srcColor: A && A.no ? face(A.no, A.side).attributes || "" : "", by: p}); }
// 1期 ポム・音鳥クルーク：手札のカードに系統を与える
function handFace(st, p, fa, shourai) {
  if (fa.kind === "ultimate" && (fa.abilities || []).some(a => a.zone === "hand" && a.kind === "static" && (a.steps || []).some(t => t.k === "handAsSpirit" || (shourai && t.k === "handAsSpiritSh")))) fa = Object.assign({}, fa, {kind: "spirit"});  // 部品 handAsSpirit／handAsSpiritSh：手札にあるこのカードはスピリットカードとしても扱う（スピリットとして選べる。ほかの絞りは失う＝推定。6期 BS29-051・BS29-054。Sh は【招雷】を発揮するときだけ）
  if ((fa.abilities || []).some(a => a.zone === "hand" && a.kind === "static" && (a.steps || []).some(t => t.k === "handColorNoneW7"))) fa = Object.assign({}, fa, {attributes: ""});  // 9期 W7 handColorNoneW7（CB02-053 ほか）：手札にあるこのカードの色を無いものとして扱う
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
    if (mf === "accel" ? !s.accel : false) continue;  // 【アクセル】は accel の印だけ（9期 担当 K BS41-RV008）
    if (s.stepW10 && (st.step !== s.stepW10 || st.active !== q)) continue;  // 10期 R stepW10：自分のアタックステップだけ
    if (s.pay === "godCoreW10") continue;  // 10期 BS47-X09 は godNegOfferW10 で聞く
    if (s.pay === "kou") { if ((fc.kou || []).length) return {fc, s}; continue; }  // pay kou：このスピリットの煌臨元カード1枚を破棄して無効にする（9期 担当 K BS41-RV008。推定：使えるときは自動）
    if (s.pay === "tapSelf") { if (fc.state === "up") return {fc, s}; const nx = ruleFlags(st, q, "negateTapNexus").length && st.players[q].field.find(x => face(x.no, x.side).kind === "nexus" && x.state === "up"); if (nx) return {fc, s, payFc: nx}; continue; }  // negateTapNexus：かわりに自分のネクサスを疲労させて使える（2期 ノルンの泉）
    if (s.pay === "tapOtherW1") { const o = st.players[q].field.find(x => x !== fc && x.state === "up" && isSpK(face(x.no, x.side).kind) && cardOk(st, q, x, face(x.no, x.side || "A"), s.f || {}, true)); if (o) return {fc, s: Object.assign({}, s, {pay: "tapSelf"}), payFc: o}; continue; }  // 10期 W1 pay tapOtherW1：このスピリット以外の f のスピリットを疲労させて無効にする（BS46-040。推定：使えるときは自動）
    if (s.pay === "coreTrash") { if (fc.cores - (s.n || 2) >= lv1Cost(fc)) return {fc, s}; continue; }  // このスピリットのコアN個をトラッシュに置いて無効にする（Lv1 を保てるときだけ・推定：使えるときは自動。5期 BS21-X04）
    if (s.pay === "soulTrash") { if (st.players[q].soul === fc.uid) return {fc, s}; continue; }  // このスピリットのソウルコアをトラッシュに置いて無効にする（7期 BSC23-CP02。推定：使えるときは自動）
    if (s.pay === "selfBottom") return {fc, s};  // 無効にして、このネクサスをデッキの下に（2期 魔法監視塔）
    if (s.pay === "kouAddHandK2") { if (st.players[q].hand.some(c => cardOk(st, q, null, face(c.no, c.side || "A"), s.f || {}, true))) return {fc, s}; continue; }  // 9期 K2 pay kouAddHandK2：手札の f のカード1枚をこのスピリットの下に煌臨元カードとして追加して無効にする（BS43-X01。推定：使えるときは自動）
    if ((st.used || {})[`neg:${fc.uid}`] !== st.turn) return {fc, s};
  }
  if (mf !== "accel") for (const c of st.players[q].hand) if (kouCardFlags(c).some(t => t.k === "negKourinHandK2")) {  // 9期 K2 印 negKourinHandK2（手札・BS43-RV X06）：相手がマジックを使用した時、その効果発揮前に、ソウルコアをトラッシュに置かずに自分のスピリットに《煌臨》で重ねて、そのマジックの効果を無効にする（条件は無視しない・ネクサスには重ねない：公式Q&A。推定：使えるときは自動・重ねる先は一覧の先頭）
    const hosts = kouSoulOk(st, q, "none") ? kourinHosts(st, q, c, {ontoF: {anyOf: [{kindIs: "spirit"}, {kindIs: "brave"}]}}) : [];
    if (hosts.length) return {fc: c, s: {pay: "kourinHandK2"}, host: hosts[0]};
  }
  return null;
}
// W6(8期) 部品 accelNegate（手札の常時 tgt self。BS37-X03）：自分のアタックステップに相手がマジックを使ったとき、その効果の発揮前にこの【アクセル】（コスト s.n）を使うか聞き、使えばそのマジックを無効にする
function accelNegateOffer(st, p, c, mf) {
  const q = other(p); if (st.active !== q || st.step !== "attack") return;
  if (ruleFlags(st, q, "accelBan").length || (ruleFlags(st, q, "accelOnce").length && (st.accelUsed || {})[q] === st.turn)) return;
  for (const h of st.players[q].hand) {
    const t = (face(h.no, h.side || "A").abilities || []).filter(a => a.zone === "hand" && a.kind === "static").flatMap(a => a.steps || []).find(x => x.k === "accelNegate"); if (!t) continue;
    const need = accelFreeNow(st, q) ? 0 : Math.max(0, t.n - maxMatch(fieldSymbols(st, q).map(x => x[0]), t.reds) + accelCostD(st, q));
    if (st.players[q].cores.reserve < need) continue;
    const inline = {accel: true, text: "相手のマジックの効果を無効にする", steps: [{op: "may", what: `【アクセル】（${need}コスト）で ${mf.name} の効果を無効にする`}, {op: "pay", n: t.n, reds: t.reds}, {op: "cancelMagic", uid: c.uid}, {op: "temotoSelf"}]};
    (st.pend = st.pend || []).push({player: q, reason: `${face(h.no, h.side || "A").name}：【アクセル】`, auto: {src: h.uid, no: h.no, side: h.side || "A", inline, pc: 0, ctx: {sel: [], did: true, open: []}}});
    return;
  }
}
// 9期 K2：magicNegate の pay kouAddHandK2・negKourinHandK2 の払い方（q＝無効にする側）
function kouNegAddK2(st, q, ng, what) {
  const pl = st.players[q], cs = pl.hand.filter(c => cardOk(st, q, null, face(c.no, c.side || "A"), ng.s.f || {}, true)).sort((x, y) => (face(x.no, x.side || "A").cost || 0) - (face(y.no, y.side || "A").cost || 0)), c = cs[0]; if (!c) return;  // 推定：コストの一番低いカードを追加する
  pl.hand.splice(pl.hand.indexOf(c), 1); delete c.temoto; pl.revealed = (pl.revealed || []).filter(u => u !== c.uid);
  ng.fc.kou = [{uid: c.uid, no: c.no, side: c.side || "A"}].concat(ng.fc.kou || []);
  log(st, q, `${cnameFc(ng.fc)}：手札の ${face(c.no, c.side || "A").name} を煌臨元カードとして追加して、${what} の効果を無効にした`);
}
function kouNegKourinK2(st, q, ng, what) {
  const host = st.players[q].field.find(x => x.uid === ng.host.uid); if (!host) return;
  kourinCore(st, q, ng.fc, host, {pay: "none"}); kourinAfter(st, q, host);
  log(st, q, `${face(host.no, host.side || "A").name}：《煌臨》して、${what} の効果を無効にした`);
}
// 1期 スクルディア：「このスピリットが疲労状態で自分のフィールドにいる間、指定されたスピリットは回復できない」
function untapBlocked(st, fc) {
  if (fc.noUntapEnds) return true;  // 8期 BS38-RV037
  if (st.godSealEarly) { const at = cardAt(st, fc.uid); if (at && godSealEarlyOn(st, at[0], fc)) return true; }  // 先行実装 LM19-02
  if (hasFx(fc, "noUntapT")) return true;  // flag noUntapT：このターン中、回復できない（4期 BS18-027・BSC05-023）
  try { const at = cardAt(st, fc.uid); if (at[1] === "field" && groupFlags(st, at[0], fc, "noUntapAllW2").length) return true; } catch (e) {}
  for (const x of fxOf(fc, "noUntapGameW2")) { let q = null; try { q = cardAt(st, fc.uid)[0]; } catch (e) {} if (!q || !x.srcNo || !armored(st, q, fc, {no: x.srcNo, side: x.srcSide || "A", inline: true, ctx: {}})) return true; }  // 部品 noUntapGameW2（fx・dur game）：このゲーム中、回復できない。【装甲】を持つ間は回復できる（Q&A。P17-EXG03）  // 部品 noUntapAllW2（常時 tgt all）：f に合うスピリットすべては回復できない（BS42-X03）
  if (!fc.noUntapBy) return false;
  for (const pl of Object.values(st.players)) { const s = pl.field.find(x => x.uid === fc.noUntapBy); if (s && s.state !== "up") return true; }
  delete fc.noUntapBy; return false;
}
// 1期：相手のスピリットのコアを合計 n 個取る（取る側が選ぶ：コアの少ないものから消滅させる）
function bpSum(st, uids) { let d = 0; for (const u of uids || []) { try { const [q, z, fc] = cardAt(st, u); if (z === "field") d += bp(st, q, fc); } catch (e) {} } return d; }
// 相手（other(p)）の効果で「アタックステップを終了する」が無効になるか（7期 BS34-070・BS33-011）
function attackEndBlocked(st, p, A) {
  const q = other(p), b = st.battle;
  if (b && b.player === q && ruleFlags(st, q, "noEndAtkEarly").length) { log(st, p, "相手は効果でアタックステップを終了できない"); return true; }
  if (b && b.player === q && ruleFlags(st, q, "noEndAtkVanilla").length) {  // 部品 noEndAtkVanilla：効果の記述を持たないスピリットのアタック中は終了できない
    const at = st.players[q].field.find(x => x.uid === b.attacker);
    if (at && cardOk(st, q, at, face(at.no, at.side), {vanilla: true}, true)) { log(st, p, "相手の効果で、アタックステップを終了できない"); return true; } }
  if (face(A.no, A.side).kind !== "magic") return false;
  for (const c of st.players[q].field) for (const [s] of staticActive(st, q, c)) {  // 部品 atkEndTax：このカードのソウルコアをトラッシュに置き、相手が v コスト払わなければ無効（推定：持ち主は必ず置き、相手は払えるなら払う）
    if (s.op !== "flag" || s.k !== "atkEndTax" || st.players[q].soul !== c.uid) continue;
    st.players[q].soul = "trash"; log(st, q, `${cnameFc(c)}：ソウルコアをトラッシュに置いた`); ruleProcess(st);
    const pl = st.players[p], k = s.v || 2;
    if (pl.cores.reserve >= k) { pl.cores.reserve -= k; pl.cores.trash += k; log(st, p, `${k}コスト支払って、アタックステップを終了する効果を通した`); return false; }
    log(st, p, "コストを支払えないので、アタックステップを終了する効果は無効"); return true;
  }
  return false;
}
const attackEnded = st => (st.turnRules || []).some(r => r.turn === st.turn && r.k === "attackEnd") || ruleFlags(st, st.active, "noAttackStep").length > 0;  // noAttackStep：longRule（3期 ルナティックシール）  // 部品 turnRule attackEnd：このターンのアタックステップを（今のバトルの後で）終える
// W6(8期)：【アクセル】の実行中か・コストを変える決まり
function isAccelRun(A) { return !!(A.inline ? A.inline.accel : (abilityOf(A.no, A.side, A.ab) || {}).accel); }
function accelFreeNow(st, p) { return st.step === "attack" && ruleFlags(st, p, "accelFree").length > 0; }
function accelCostD(st, p) { return ruleFlags(st, p, "accelCost").reduce((a, r) => a + (r.v || 0), 0); }
// ---- 9期 担当 W2（BS42・P17）の部品（PARTS.md「9期 担当 W2 の部品」） ----
// 部品 blockHeavyW2：ブロックするのに重疲労させられる自分のスピリット（ブロックするもの以外・重疲労でないもの。疲労状態・BPの低いものから：推定）
function heavyCandsW2(st, q, x) { return st.players[q].field.filter(y => y.uid !== (x && x.uid) && isSpK(face(y.no, y.side).kind) && y.state !== "heavy").sort((u, v) => (u.state === "up") - (v.state === "up") || bp(st, q, u) - bp(st, q, v)); }
// 部品 repeatVoidW2（常時 tgt rule）：自分の緑の効果でボイドからコアを増やしたとき、その効果発揮後、同じ効果をもう1度だけ発揮できる（重複しない。BS42-XX02）
function repeatVoidW2(st, p, A, ab) {
  if (!A.no || !(face(A.no, A.side || "A").attributes || "").includes("緑") || A.burst || !ruleFlags(st, p, "repeatVoidW2").length) return;
  (st.pend = st.pend || []).unshift({player: p, ordered: true, reason: `${face(A.no, A.side || "A").name}：同じ効果をもう1度発揮できる`,
    auto: {src: A.src, no: A.no, side: A.side, ab: A.ab, inline: A.inline, kw: A.kw, repeatW2: true, prefix: [{op: "may", what: "同じ効果をもう1度だけ発揮する"}], pc: 0, ctx: {sel: [], did: true, open: []}}});
}
// 部品 hijackSummonW2（P17-17 の手札の常時）：相手のスピリット/ブレイヴの『召喚時』効果の前に、手札のこのカードを召喚して、その効果をこのスピリットの効果として発揮する
function hijackOfferW2(st, w) {
  const A = w.auto, q = other(w.player); if (!A.no || A.inline || A.burst) return false;
  const sf = face(A.no, A.side || "A"); if (!isSpK(sf.kind)) return false;
  const pl = st.players[q], hc = pl.hand.find(h => !h.temoto && (face(h.no, h.side || "A").abilities || []).some(a => a.kind === "static" && (a.steps || []).some(t => t.op === "flag" && t.k === "hijackSummonW2")));
  if (!hc || handTrashMuted(st, q, hc, "hand")) return false;
  let cost = 99; try { cost = payCost(st, q, hc.no)[0]; } catch (e) {} if (pl.cores.reserve < cost + 1) return false;  // 推定：リザーブでコストと Lv1 のコア1個を払えるときだけ聞く
  const id = "hj" + (st.turn || 0) + "_" + Math.floor(Math.random() * 1e9); A.hjIdW2 = id;
  // 相手の『召喚時』の窓は、こちらの選択が終わるまで取り置く（召喚の途中で先に解決されないように）。hijackW2 が、このスピリットの効果に変えるか、そのまま戻す
  if (st.windows[0] === w) st.windows.shift(); else st.windows = st.windows.filter(x => x !== w); (st.hjHoldW2 = st.hjHoldW2 || {})[id] = w;
  st.windows.unshift({player: q, reason: `${face(hc.no).name}：相手の『召喚時』効果の前に召喚する？`, auto: {src: hc.uid, no: hc.no, side: hc.side || "A", inline: {steps: [{op: "may", what: `${face(hc.no).name} を召喚して、${sf.name} の『召喚時』効果を無効にし、このスピリットの効果として発揮する`, skip: 2}, {op: "selSrc"}, {op: "summon", tgt: "sel", how: "召喚"}, {op: "hijackW2", id}], text: "その効果を無効にし、このスピリットの効果として発揮する"}, pc: 0, ctx: {sel: [], did: true, open: []}}});
  return true;
}
function endTurnNowW2(st) {  // 部品 endTurnW2：ターンを終了させる（バトル中ならバトルを終わらせ、エンドステップを行わずにターンを終える。Q&A P17-EXG06）
  const b = st.battle; log(st, st.active, "効果で、このターンを終了する");
  if (b) { for (const pl of Object.values(st.players)) for (const x of pl.field) x.bp_battle = 0; clearFx(st, "battle"); st.delayed = (st.delayed || []).filter(d => d.dur !== "battle"); st.battle = null; }
  delete st.extraAtk; delete st.extraSteps;  // 推定：ターンを終える効果は、アタックステップをもう一度行う効果より先に効く
  return endTurn(st);
}
function srcOkW2(st, p, A, f) {  // 効果の元のカード（場にあればその状態で）が f に合う
  if (!A || !A.no) return false;
  let fc = null; try { const at = cardAt(st, A.src); if (at[1] === "field") fc = at[2]; } catch (e) {}
  return cardOk(st, p, fc, face(A.no, A.side || "A"), f, true);
}
function rsvTrashW2(st, who, p, A) { return ruleFlags(st, who, "rsvToTrash").some(r => !r.srcF || (who !== p && srcOkW2(st, p, A, r.srcF))); }  // 部品 rsvToTrash の srcF（BS42-018：系統「妖蛇」の自分のスピリットの効果でだけ）
function voidCapW2(st, p, A, k) {
  for (const r of ruleFlags(st, p, "voidOnceCapT2")) k = Math.min(k, r.v || 2);  // 決まり voidOnceCapT2：効果で1度に v 個までしかボイドからコアを増やせない（10期 W2）  // 部品 voidGainCapW2（rule）：効果では、ターンに v 個までしかボイドからコアを増やせない（BS42-019。プレイヤーへの効果なので【装甲】では防げない：Q&A）
  if (!k || st.step === "core" || !A || !A.no) return k;
  const caps = ruleFlags(st, p, "voidGainCapW2"); if (!caps.length) return k;
  const u = st.voidGainW2 && st.voidGainW2.turn === st.turn ? st.voidGainW2 : (st.voidGainW2 = {turn: st.turn}), cap = Math.min(...caps.map(r => r.v || 1)), left = Math.max(0, cap - (u[p] || 0)), r = Math.min(k, left);
  u[p] = (u[p] || 0) + r; if (r < k) log(st, p, `相手の効果で、ボイドからコアはターンに${cap}個までしか増やせない`); return r;
}
function drawPlusW2(st, p, A) { return ruleFlags(st, p, "drawPlusW2").filter(r => srcOkW2(st, p, A, r.srcF || {})).reduce((a, r) => a + (r.v || 1), 0); }  // 部品 drawPlusW2（rule）：srcF に合う自分のカードの効果でドローする枚数を+v（BS42-020。1回の効果につき+v：Q&A）
function noSummonW2(st, p, fa) { return ruleFlags(st, p, "noSummonFW2").some(r => cardOk(st, p, null, fa, r.f || {}, true)); }  // 部品 noSummonFW2（rule）：f に合うカードを召喚できない（手札からも効果でも。BS42-004）
function noFreeSpFxW2(st, p, A, fa) {  // 部品 noFreeSpFxW2（rule）：バースト効果以外のスピリットの効果で、コストを支払わずに f に合うスピリットカードを召喚できない（BS42-047・057）
  if (!A || !A.no || !isSpK(fa.kind) || fa.brave) return false;
  const sk = A.inline && !A.no ? "spirit" : face(A.no, A.side || "A").kind; if (!isSpK(sk) || sk === "ultimate") return false;
  if (A.burst || (!A.inline && (abilityOf(A.no, A.side, A.ab) || {}).burst)) return false;
  return ruleFlags(st, p, "noFreeSpFxW2").some(r => cardOk(st, p, null, fa, r.f || {}, true));
}
// 【アクセル】・マジックの効果を「コストを支払わずに発揮する」（BS42-026・059・061・071・X05）。card：そのカード（どこにあってもよい）
function accelAbW2(st, p, c) { const fa = face(c.no, c.side || "A"); return (fa.abilities || []).find(a => a.accel && a.kind === "activated" && a.steps) || accelGrantsW2(st, p, c)[0] || null; }
function magicAbW2(st, c) {
  const fa = face(c.no, c.side || "A"), ms = (fa.abilities || []).filter(a => a.kind === "magic" && a.steps); if (!ms.length) return null;
  const tm = st.prompt && st.prompt.kind === "main" ? "main" : "flash";
  return ms.find(a => (a.timing || []).includes(tm)) || ms[0];  // メイン/フラッシュのどちらか：いまのタイミングのほうを（両方無ければある方。推定）
}
// 部品 accelGrantW2（常時 tgt rule・f）：自分の手札の f に合う【アクセル】の記述を持たないスピリットカードに、このスピリットの【アクセル】を与える（BS42-XX01）
function accelGrantsW2(st, p, c) {
  const fa = face(c.no, c.side || "A"); if (!isSpK(fa.kind) || (fa.abilities || []).some(a => a.accel)) return [];
  const out = [];
  for (const src of st.players[p].field) for (const [t] of staticActive(st, p, src)) {
    if (t.op !== "flag" || t.k !== "accelGrantW2" || !cardOk(st, p, null, fa, t.f || {}, true)) continue;
    for (const a of face(src.no, src.side || "A").abilities || []) if (a.accel && a.kind === "activated" && a.steps) out.push(Object.assign({}, a, {id: "gacc" + out.length, granted: true, line: a.line, text: a.text}));
  }
  return out;
}
function accelPayW2(st, p, A, s, quiet = false) {  // 部品 accelCostW2（rule・f・v {n, reds}）：手札から使う f に合う【アクセル】のコストを v として扱う（BS42-X02）／accelColorNoneW2（rule・f）：使う【アクセル】の色を無いものとして扱う（BS42-026）
  let c = null; try { const at = cardAt(st, A.src); if (at[0] === p && (at[1] === "hand" || at[1] === "trash")) c = at[2]; } catch (e) {}
  const ab = A.inline || abilityOf(A.no, A.side, A.ab); if (!c || !ab || !(ab.steps || []).some(t => t.op === "temotoSelf")) return s;
  const fa = face(c.no, c.side || "A");
  for (const r of ruleFlags(st, p, "accelCostW2")) if (cardOk(st, p, null, fa, r.f || {}, true)) { s = Object.assign({}, s, {n: r.v.n, reds: r.v.reds || []}); if (!quiet) log(st, p, `【アクセル】のコストを${r.v.n}${(r.v.reds || []).join("")}として扱う`); }
  if (ruleFlags(st, p, "accelColorNoneW2").some(r => cardOk(st, p, null, fa, r.f || {}, true))) { A.ctx.colorNone = true; if (!quiet) log(st, p, "この【アクセル】の色を無いものとして扱う"); }
  return s;
}
function accelFromTrashW2(c) { return (face(c.no, c.side || "A").abilities || []).some(a => a.kind === "static" && (a.steps || []).some(t => t.op === "flag" && t.k === "accelFromTrashW2")); }  // 部品 accelFromTrashW2（このカードの常時）：このカードの【アクセル】はトラッシュからも使える（BS42-XX01）
// 条件 onlyColorW2（{zones, c, n}）：自分の zones（field・temoto・trash）のカードが【c のカードのみ＆n 枚以上】（BS42-X02・X03 の【闇奥義】）
//   フィールドは合体しているブレイヴも1枚と数え、煌臨元（下のカード）は数えない。色の無いカードは数えず、妨げもしない。別の色としても扱うカードがあれば満たさない（Q&A）
function cardColorsW2(st, q, c, z) { const fa = face(c.no, c.side || "A"); return [...new Set([...(z === "field" ? attrOf(st, q, Object.assign({}, c, {brv: null, brv2: null, brvMore: null}), fa) : fa.attributes || "")].filter(ch => COLORS.includes(ch)))]; }
function onlyColorW2(st, p, c) {
  if (ruleFlags(st, p, "yamiIgnoreW1").length) return true;  // 10期 W1 決まり yamiIgnoreW1：【闇奥義】の条件を無視して発揮する（BS44-053。推定：この条件を使うのは【闇奥義】の札だけ）
  const pl = st.players[p], cols = [];
  for (const z of c.zones || []) {
    if (z === "field") for (const fc of pl.field) { cols.push(cardColorsW2(st, p, fc, "field")); for (const b of bravesOf(fc)) cols.push([...new Set([...(braveFace(b).attributes || "")].filter(ch => COLORS.includes(ch)))]); }
    if (z === "temoto") for (const h of pl.hand) if (h.temoto) cols.push(cardColorsW2(st, p, h, "temoto"));
    if (z === "trash") for (const t of pl.trash) cols.push(cardColorsW2(st, p, t, "trash"));
  }
  const nz = cols.filter(x => x.length); if (nz.some(x => x.some(ch => ch !== c.c))) return false;
  return nz.length >= c.n;
}
// 条件 onlySymW2（{zone, c, n}）：自分の zone（trash・field）のシンボルが【c シンボルのみ＆n つ以上】（BS42-CP01〜03 の【輝石奥義】）。ほかの色のシンボル・究極シンボル（神・極も：推定）があれば満たさない
function onlySymW2(st, p, c) {
  const syms = c.zone === "field" ? fieldSymbols(st, p).map(x => x[0]) : st.players[p].trash.flatMap(t => face(t.no, t.side || "A").symbols || []);
  let k = 0; for (const sy of syms) { const chs = [...sy]; if (chs.some(ch => ch !== c.c)) return false; k += chs.length; }
  return k >= c.n;
}
function lifeFxPlusW2(st, p, A) { if (!A || !A.no) return 0; const sk = A.inline && !A.no ? "spirit" : face(A.no, A.side || "A").kind; if (!isSpK(sk)) return 0; return ruleFlags(st, p, "lifeFxPlusW2").reduce((a, r) => a + (r.v || 1), 0); }  // 部品 lifeFxPlusW2（turnRule）：このターン中、自分のスピリットの効果で相手のライフのコアが減るとき、減らすコアを+v（BS42-CP01）
function execStep(st, p, s, A) {
  if (st.muteW10 && s.op !== "summon") delete st.muteW10;
  const ctx = A.ctx, q = other(p);
  if (/^kou/.test(s.op) || s.op === "kourinFx" || s.op === "reAtkKou" || s.op === "noSealK" || s.op === "accelVoidK" || s.op === "kouPickEachK") { if (kouExec(st, p, A, s)) return; }  // 9期 担当 K：煌臨の部品（状態を変える手順）
  if (W9W3X[s.op]) return W9W3X[s.op](st, p, s, A, ctx);  // 9期 W3 の手順
  if (s.mult) { const k = ctx.mult || 0; s = Object.assign({}, s, {n: s.n != null ? s.n * k : s.n, d: s.d != null ? s.d * k : s.d}, s.op === "flag" && typeof s.v === "number" ? {v: s.v * k} : {}, s.op === "flag" && s.k === "sym" && typeof s.v === "string" ? {v: s.v.repeat(k)} : {}); if (s.op === "flag" && s.k === "sym" && !k) { ctx.did = false; return; } }  // sym：色を k 回（9期 担当 K BS41-X06）  // flag の v も掛ける（2期 オリハルコン・ゴレム）
  if (s.plusMultW6) s = Object.assign({}, s, {n: (s.n || 0) + (ctx.mult || 0) * (s.multX2W4 ? 2 : 1)});  /* multX2W4（10期 W4）：1つにつき+2 */  // 9期 W6：n に直前の count の数を足す（「〜1体につき、この効果でリザーブに置くコアを+1個する」CB01-X03）
  const tg = () => (s.tgt === "self" || s.to === "self" ? [A.src] : s.tgt === "sel0" ? (ctx.sel0 || []) : s.tgt === "evsel" ? ((ctx.sel || []).length ? ctx.sel : ctx.ev ? [ctx.ev] : []) : ctx.sel).map(u => { try { const [who, z, c] = cardAt(st, u); return z === "field" ? [who, c] : null; } catch (e) { return null; } }).filter(Boolean).filter(x => !kouImmuneK(st, x[0], x[1], A));  // kouImmuneK（9期 担当 K）
  let n = 0;
  if (s.op === "act" && s.what === "tap" && s.tgt === "sel") for (const u of ctx.sel || []) {  // 部品 kyoushuTrash（7期 W4 BS32-051）：【強襲】で選んだトラッシュのネクサスカードは、手札に戻すことで疲労させたものとして扱う
    const h = st.players[p].trash.find(x => x.uid === u); if (!h || face(h.no, h.side || "A").kind !== "nexus" || !ruleFlags(st, p, "kyoushuTrash").length) continue;
    moveCard(st, u, "hand"); log(st, p, `${face(h.no, h.side || "A").name} をトラッシュから手札に戻して、ネクサスを疲労させたものとして扱う`); fx(st, "move", p, [h], {from: "trash", to: "hand"}); n++; handAdded(st, p, 1, A); }
  if (s.op === "act" && ["bounce", "deck_bottom", "deck_top", "remove", "discard"].includes(s.what)) {  // トラッシュなど場の外のカード（破壊時の「このスピリットを手札に戻す」も）
    for (const u of s.tgt === "self" ? [A.src] : ctx.sel) {
      let at; try { at = cardAt(st, u); } catch (e) { continue; }
      if (at[1] === "field") continue;
      if (s.what === "bounce" && s.tgt === "sel" && at[1] === "trash") continue;  // トラッシュから手札へは下の case act（手札を増やせない・トラッシュから戻せない・手札が増えた時の確認つき）
      const zone = {bounce: "hand", deck_bottom: "deck_bottom", deck_top: "deck_top", remove: "removed", discard: "trash"}[s.what];
      moveCard(st, u, zone); log(st, at[0], `${face(at[2].no).name}：${ZONE_JA[at[1]] || at[1]} → ${ZONE_JA[zone]}`); fx(st, "move", at[0], [at[2]], {from: at[1], to: zone}); n++;
      if (at[1] === "hand" && zone === "trash") fireEvent(st, "hand_discarded", {owner: at[0], card: at[2], by: p, srcName: A.no ? face(A.no, A.side).name : null, srcKind: A.inline ? "spirit" : face(A.no, A.side).kind, srcUid: A.src});
      if (at[1] === "hand") fireEvent(st, "hand_down", {owner: at[0], by: p, n: 1});  // 8期W3 hand_down
    }
  }
  switch (s.op) {
    case "act":
      if (s.what === "deck_top" && s.tgt === "sel" && s.fromTrash) {  // 部品 act deck_top fromTrash（6期 BS26-014）：消滅してトラッシュに行ったそのスピリットを、デッキの上に戻す
        let n0 = 0; for (const u of ctx.sel || []) { let at; try { at = cardAt(st, u); } catch (e) { continue; } if (at[1] !== "trash") continue; moveCard(st, u, "deck_top"); log(st, at[0], `${face(at[2].no, at[2].side || "A").name} をトラッシュからデッキの上に戻した`); n0++; }
        ctx.did = n0 > 0; break;
      }
      if (s.what === "remove" && s.fromTrash) { ctx.mult = n; ctx.did = n > 0; break; }  // 部品 act remove fromTrash（7期 BS43-021）：トラッシュのカードの除外は execStep の先頭で済んでいる。除外した枚数を mult に
      if (s.what === "bounce" && s.tgt === "sel") for (const u of ctx.sel || []) {  // トラッシュのカードを手札に戻す（破棄・破壊されたカード）
        let at; try { at = cardAt(st, u); } catch (e) { continue; }
        if (at[1] === "trash" && noFxHand(st, at[0], face(A.no, A.side).kind)) { log(st, at[0], "効果で、手札を増やせない"); continue; }
        if (at[1] === "trash" && (ruleFlags(st, at[0], "noTrashToHand").length || handGainBanW1(st, at[0]))) { log(st, at[0], "トラッシュからカードを手札に加えられない"); continue; }  // 部品 noTrashToHand（2期 鎖縛の武舞台）
        if (at[1] === "trash") { moveCard(st, u, "hand"); log(st, at[0], `${face(at[2].no, at[2].side || "A").name} をトラッシュから手札に戻した`); fx(st, "move", at[0], [at[2]], {from: "trash", to: "hand"}); n++; handAdded(st, at[0], 1, A); }
      }
      if (s.what === "destroy" && s.drawIfBraveStays) for (const [, fc] of tg()) for (const b of bravesOf(fc)) (st.drawOnStay = st.drawOnStay || {})[b.uid] = {p, n: s.drawIfBraveStays, turn: st.turn};  // 6期 BS25-074
      for (const [who, fc] of tg()) {
        const nm = cnameFc(fc);
        if (s.what === "bounce" && ctx.b2d && who !== p && isSpK(face(fc.no, fc.side).kind)) s = Object.assign({}, s, {what: ctx.b2d});  // W5 bounceToDeck
        if (s.what === "destroy") { if (s.ifBpMax != null && bp(st, who, fc) > s.ifBpMax) continue; if (nexusSafe(st, who, fc, p) || noFxDestroy(st, who, fc, p, ctx.srcKind)) continue;
          const copy = Object.assign({}, fc); st.noDtrig = !!s.noTrig || killNoTrigW7(st, p, A); st.tmpNoBurstCond = s.noBurstCond ? {p: other(p), v: s.noBurstCond} : null; let okD = false; st.coreTrashW10 = !!(s.coreTrashW10 && condOk(st, p, s.coreTrashW10, A.src, A)); try { okD = destroyCard(st, p, fc.uid); } finally { st.noDtrig = false; st.tmpNoBurstCond = null; st.coreTrashW10 = false; } if (okD) { n++; if ((A.fxLater && A.fxLater.kw === "呪撃") || (!A.inline && abKw(abilityOf(A.no, A.side, A.ab)) === "呪撃")) fireEvent(st, "cursed_kill", {owner: who, card: copy, by: p}); } }  // 1期 魔影街「【呪撃】によって破壊された」
        else if (["bounce", "deck_bottom", "deck_top", "remove"].includes(s.what)) {
          if (s.ifBpMax != null && bp(st, who, fc) > s.ifBpMax) continue;
          if (s.what === "bounce" && face(fc.no, fc.side).kind === "ultimate" && face(A.no, A.side || "A").name === "創界神アテナ" && st.step === "attack" && ruleFlags(st, p, "athenaExileW10").length) { log(st, who, `${nm} は手札に戻るかわりにゲームから除外される`); leaveField(st, who, fc.uid, "removed"); ctx.did = true; continue; }  // 10期 R BS47-041
          if (["deck_bottom", "deck_top"].includes(s.what) && ruleFlags(st, who, "noBounceField").some(r => r.deck && (!r.opOnly || who !== p) && (!r.f || cardOk(st, who, fc, face(fc.no, fc.side), r.f, true)))) { log(st, who, `${nm} はフィールドから手札/デッキに戻らない`); continue; }
          if (s.what === "bounce" && ruleFlags(st, who, "noBounceField").some(r => (!r.opOnly || who !== p) && (!r.f || cardOk(st, who, fc, face(fc.no, fc.side), r.f, true)))) { log(st, who, `${nm} はフィールドから手札に戻らない`); continue; }  // 決まり noBounceField（4期 BS16-012）
          if (["bounce", "deck_bottom", "deck_top"].includes(s.what) && who !== p && staySave(st, who, fc, "leave", "fx")) continue;  // 9期 W7：stayRule の from "leave"（相手の効果で手札/デッキに戻るときも残る。CB02-X06）
          if (["bounce", "deck_bottom", "deck_top"].includes(s.what) && who !== p && hasState(st, who, fc, "bounceStayUp")) { fc.state = "up"; log(st, who, `${nm} は${s.what === "bounce" ? "手札" : "デッキ"}に戻らず、回復状態でフィールドに残る`); continue; }  // 部品 bounceStayUp（5期 PX13）
          if (["deck_bottom", "deck_top"].includes(s.what) && who !== p && (hasState(st, who, fc, "noOpDeck") || (face(A.no, A.side).kind === "magic" && hasState(st, who, fc, "noOpDeckM")))) { log(st, who, `${nm} は相手の効果ではデッキに戻らない`); continue; }  // 部品 noOpDeck（6期）
          if (s.what === "bounce" && who !== p && (hasState(st, who, fc, "noOpBounce") || (face(A.no, A.side).kind === "magic" && hasState(st, who, fc, "noOpBounceM")))) { log(st, who, `${nm} は相手の効果では手札に戻らない`); continue; }  // 部品 noOpBounce（2期 恐竜姫ジュラ・タルタルガー）
          if (who !== p && underSaveUse(st, who, fc)) continue;
          if (who !== p && staySave(st, who, fc, s.what === "bounce" ? "bounce" : "deck", "fx")) continue;  // 9期 W1：stayRule の from bounce／deck（「相手の効果でフィールドを離れるとき」に手札・デッキに戻るときも。BS41-030）
          const zone = bounceBottom(st, who, fc, s.what === "bounce" && (st.turnRules || []).some(r => r.turn === st.turn && r.k === "bounceTop" && r.p === p) ? "deck_top" : {bounce: "hand", deck_bottom: "deck_bottom", deck_top: "deck_top", remove: "removed"}[s.what]);  // 部品 turnRule bounceTop：自分の効果で手札に戻るスピリットはデッキの上へ（3期 ヴァニシングデイ）
          leaveField(st, who, fc.uid, zone); log(st, who, `${nm} を${{hand: "手札に戻した", deck_bottom: "デッキの下に戻した", deck_top: "デッキの上に戻した", removed: "除外した"}[zone]}`); n++;
          if (zone === "deck_bottom" && who === p && !A.inline && (face(fc.no, fc.side).abilities || []).some(a => (a.steps || []).some(t => t.k === "bottomTemotoW1" && (face(A.no, A.side).attributes || "").includes(t.v)))) { const d = st.players[who].deck, i = d.findIndex(x => x.uid === fc.uid); if (i >= 0) { const c = d.splice(i, 1)[0]; c.temoto = true; st.players[who].hand.push(c); log(st, who, `${nm} はデッキの下のかわりに手元に置いた`); } }  // 10期 W1 bottomTemotoW1（BS45-062）
          fireEvent(st, "bounced", {owner: who, card: fc, by: p, effect: true, zone, srcKind: A.inline ? "spirit" : face(A.no, A.side).kind});  // 出来事 bounced：手札に戻った（2期 紅玉の火山弾）
        } else if (s.what === "discard") { /* 場のカードには無い */ } else {
          const to = s.what === "tapOrHeavy" ? (fc.state === "up" ? "tapped" : "heavy") : s.what === "tap" && who !== p && ruleFlags(st, p, "heavyTapT2").length ? "heavy" : {tap: "tapped", heavy: "heavy", untap: "up"}[s.what];  // 決まり heavyTapT2：自分の効果で疲労する相手は重疲労（10期 W2 BSC32-003）
         
          if (s.cost && fc.state !== "up") continue;
          if (to === "up" && hasState(st, who, fc, "noUntapFx")) { log(st, who, `${nm} は効果で回復しない`); continue; }  // 部品 noUntapFx（6期）：効果では回復しない
          if (to === "up" && untapBlocked(st, fc)) { log(st, who, `${nm} は効果で回復できない`); continue; }
          if (to === "up" && ruleFlags(st, who, "noFxUntap").some(r => (r.kinds || []).includes(A.inline ? "spirit" : face(A.no, A.side).kind))) { log(st, who, `${nm} はネクサス/マジックの効果では回復しない`); continue; }  // 部品 noFxUntap（2期 鮫人サンゴジョー）
          if (to === "tapped" && !s.cost && (ruleFlags(st, who, "noFxTap").some(r => (!r.byOp || who !== p) && (!r.f || cardOk(st, who, fc, face(fc.no, fc.side), r.f, true))) || staticActive(st, who, fc).some(([t]) => t.op === "flag" && t.k === "noFxTapSelf" && (!t.byOp || who !== p)))) { log(st, who, `${nm} は効果では疲労しない`); continue; }  // 決まり noFxTap（5期）
          if (to !== "up" && face(fc.no, fc.side).kind === "nexus" && ruleFlags(st, who, "nexusNoTap").length) { log(st, who, `${nm} は疲労させることができない`); continue; }  // 部品 nexusNoTap（2期 花の宮殿）
          if (to !== "up" && fc.state === "up" && who !== p && ["spirit", "brave"].includes(A.inline ? "spirit" : face(A.no, A.side).kind) && st.players[who].deck.length >= 2 && ruleFlags(st, who, "tapMillGuard").some(r => cardOk(st, who, fc, face(fc.no, fc.side), r.f || {}, true))) {  // 部品 tapMillGuard：相手のスピリット/ブレイヴの効果で疲労するとき、デッキの上から1枚をトラッシュに置いて疲労しない（4期 冥司書ダンタリアン。推定：デッキが2枚以上なら必ず使う）
            const pw = st.players[who], got = pw.deck.splice(0, 1); pw.trash.push(...got); fx(st, "mill", who, got); millFireW1(st, who, got, who); log(st, who, `デッキの上から1枚（${got.map(c => face(c.no).name).join("・")}）をトラッシュに置いて、${nm} は疲労しない`); continue; }
          if (to !== "up" && who !== p && hasState(st, who, fc, "noOpTap")) { log(st, who, `${nm} は相手の効果では疲労しない`); continue; }  // 初年度
          const was = fc.state; fc.state = to; log(st, who, `${nm} を${{tapped: "疲労", heavy: "重疲労", up: "回復"}[to]}させた`); n++; if (was !== to) ctx.actChgW = (ctx.actChgW || 0) + 1;
          if (to === "up" && was !== "up") fireEvent(st, "untapped", {owner: who, card: fc, by: p, srcKind: A.inline ? "spirit" : face(A.no, A.side).kind});  // srcKind：回復させた効果の種類（4期 BS14-085）
          if (to !== "up" && was === "up") fireEvent(st, "tapped", {owner: who, card: fc, by: p, effect: true, src: st.effSrc});
          if (to === "heavy" && was !== "heavy") fireEvent(st, "heavied", {owner: who, card: fc, by: p, effect: true});
        }
      }
      ctx.did = n > 0; ctx.actN = n; ctx.actChg = ctx.actChgW || 0; delete ctx.actChgW; break;  // actN：この効果で疲労/破壊/手札に戻した数（count what actN。5期 BS22-027・SD13-X01）
    case "bp":
      for (const [who, fc] of tg()) {
        const d = s.dbl ? Math.max(0, bp(st, who, fc)) : s.dBpOf ? bpSum(st, s.dBpOf === "sel0" ? ctx.sel0 : ctx.sel) : s.each ? s.d * measureOf(st, who, fc, s.each) : s.d;  // 部品 each：カードごとに数えて掛ける／dBpOf：控えた（選んだ）カードの BP の合計
        if (!d && (s.each || s.dBpOf)) continue;
        // 期間の書かれていない BP の増減は、その『〇〇時』の間だけ効く（バトル中ならバトル終了まで、それ以外はそのステップの終わりまで）。常時効果（kind static）は存在する限り効き続ける。2026-12-15 ユーザー判断
        const timing = s.dur === "static" || s.dur === "timing";
        if (s.dur === "nextOp") { (fc.bp_next = fc.bp_next || []).push({d, q: other(p), at: st.turn}); log(st, who, `${cnameFc(fc)} 次の相手のターンの間 BP${d >= 0 ? "+" : ""}${d}`); n++; continue; }
        if ((s.dur === "battle" || timing) && st.battle) fc.bp_battle = (fc.bp_battle || 0) + d; else if (timing) fc.bp_step = (fc.bp_step || 0) + d; else fc.bp_mod = (fc.bp_mod || 0) + d;
        log(st, who, `${cnameFc(fc)} BP${d >= 0 ? "+" : ""}${d} → ${bp(st, who, fc)}`); n++;
        { const mk = face(A.no, A.side).kind === "magic";  // 初年度「このスピリットを対象としたBPを+するマジックの効果が使用されたとき」
          if (s.d > 0 && (A.flash || mk)) fireEvent(st, "bp_up", {owner: who, card: fc, by: p, flash: !!A.flash, magicFace: mk ? face(A.no, A.side) : null}); }
        if (bp(st, who, fc) <= 0 && face(fc.no, fc.side).levels.length) { /* BP0 でも破壊はしない（「なら破壊する」は別の手順） */ }
      }
      ctx.did = n > 0; break;
    case "coreEqual": {  // 部品 coreEqual：お互いのフィールド/リザーブ/トラッシュのコアの合計を比べ、多い方が少ない方と同じ数になるようにボイドへ（4期 BS15-075。推定：トラッシュ→リザーブ→Lv1コストを超える分→残りの順に自動で置く。ソウルコアは数えない）
      const tot = q2 => { const pl = st.players[q2]; return pl.cores.reserve + pl.cores.trash + pl.field.reduce((a, fc) => a + (fc.cores || 0), 0); };
      const a0 = tot(p), b0 = tot(other(p)); if (a0 === b0) { ctx.did = false; break; }
      const big = a0 > b0 ? p : other(p), pl = st.players[big]; let k = Math.abs(a0 - b0); const k0 = k;
      for (const z of ["trash", "reserve"]) { const m = Math.min(k, pl.cores[z]); pl.cores[z] -= m; k -= m; }
      for (const pass of [0, 1]) for (const fc of pl.field.slice().sort((x, y) => (y.cores || 0) - (x.cores || 0))) { if (k <= 0) break; const keep = pass ? 0 : Math.max(0, lv1Cost(fc)); const m = Math.min(k, Math.max(0, (fc.cores || 0) - keep)); fc.cores -= m; k -= m; }
      log(st, big, `コアの合計をそろえるため、コア${k0 - k}個をボイドに置いた`); ctx.did = k0 > k; break;
    }
    case "rmcore": {
      if (s.n === "num") s = Object.assign({}, s, {n: (A.ctx || {}).num || 0});  // n "num"：直前の num で選んだ個数（5期）
      let left = s.n; ctx.rmGot = 0;  // total：「それらのコア合計N個」
      let tgR = tg();
      { const q9 = other(p), pl9 = st.players[q9], a9 = st.ans10 || {}, h9 = a9.guard && coreGuardHandW10(st, q9);  // 10期 BS47-033
        if (h9 && (a9.guardT || []).length) {
          const alt = a9.guardT.map(u => { try { const at = cardAt(st, u); return [at[0], at[2]]; } catch (e) { return null; } }).filter(Boolean);
          if (alt.length) { pl9.cores.reserve--; pl9.cores.trash++; tgR = alt; log(st, q9, `手札の ${face(h9.no).name} を召喚して、コア除去の対象を指定し直した`); (st.pend = st.pend || []).push({player: q9, reason: `${face(h9.no).name} を召喚`, auto: {src: h9.uid, no: h9.no, side: h9.side || "A", inline: {steps: [{op: "selSrc"}, {op: "summon", tgt: "sel", how: "召喚", free: true}], text: "召喚する"}, pc: 0, ctx: {sel: [], did: true, open: []}}}); } } }
      for (const [who, fc] of tgR) {
        if (s.total && left <= 0) break;
        if (hasState(st, who, fc, "coreLock")) { log(st, who, `${cnameFc(fc)} のコアは取り除けない（効果）`); continue; }  // 部品 coreLock：このスピリットのコアは取り除けない（3期 幻羅星龍ガイ・アスラ）
        const pl = st.players[who], total = totalCores(st, who, fc);
        let want = s.until != null ? Math.max(0, total - s.until) : s.total ? left : s.n;
        if (s.lvDown) { const L = level(st, who, fc), lower = levelsOf(fc).filter(x => x[0] < L).sort((a, b) => b[0] - a[0])[0]; if (!lower) continue; want = Math.max(0, total - lower[1]); }  // 部品 lvDown：1つ下のLvコストと同じになるように（2期 レベルドレイン）
        if (who !== p && hasState(st, who, fc, "noOpCoreMove")) { log(st, who, `${cnameFc(fc)} のコアは相手の効果では動かない`); continue; }
        if (who !== p && s.to === "reserve" && hasState(st, who, fc, "noOpCoreRsv")) { log(st, who, `${cnameFc(fc)} のコアは相手の効果ではリザーブに置かれない`); continue; }  // 部品 noOpCoreRsv：リザーブへだけ
        if (battling(st, fc) && ruleFlags(st, p, "battleNoRm").length) { log(st, who, `${cnameFc(fc)} はバトル中なので、コアを取り除けない`); continue; }  // 初年度 茨の決戦地
        if (st.battle && st.battle.blocker === fc.uid) { const at = st.players[st.battle.player].field.find(x => x.uid === st.battle.attacker); if (at && hasState(st, st.battle.player, at, "blockerNoRm")) { log(st, who, `${cnameFc(fc)} はブロックしているので、コアを取り除けない`); continue; } }  // 部品 blockerNoRm（2期 密林の勇者皇ヴォルザ）
        if ((who !== p && hasState(st, who, fc, "coreFloor")) || hasState(st, who, fc, "coreFloorAll") || hasState(st, who, fc, "coreZeroNoW8") || s.floor1) want = Math.min(want, Math.max(0, total - 1));  // coreZeroNoW8（9期 W8 CB04-030）
        if (who !== p) { const fl = groupFlags(st, who, fc, "coreFloorN").map(x => x.v || 1); if (fl.length) want = Math.min(want, Math.max(0, total - Math.max(...fl))); }  // 部品 coreFloorN（tgt all）：相手によってコアが v 個より少なくならない（7期 BS33-051）
        if (who !== p && hasState(st, who, fc, "coreFloorHandUlt") && st.players[who].hand.some(h => face(h.no, h.side || "A").kind === "ultimate") && total - want < lv1Cost(fc)) { want = Math.max(0, total - lv1Cost(fc)); log(st, who, `手札のアルティメットを見せて、${cnameFc(fc)} のコアは Lv1コストより少なくならない`); }  // 部品 coreFloorHandUlt（6期 BS24-022。見せられるときは自動：推定）
        if (hasState(st, who, fc, "coreFloorLv1") || (who !== p && hasState(st, who, fc, "coreFloorLv1Op"))) want = Math.min(want, Math.max(0, total - lv1Cost(fc)));  // 部品 coreFloorLv1Op：相手によってだけ（4期 BS16-039）。部品 coreFloorLv1：コアの数は Lv1 コストより少なくならない（2期 聖なる柱状彫刻・翡翠の社）
        if ((s.to === "reserve" || s.to === "trash") && want > 0) { const isB = !A.inline && !!(abilityOf(A.no, A.side, A.ab) || {}).burst, pl2 = ruleFlags(st, p, "rmPlus").filter(x => (s.to === "reserve" || x.trashToo) && (!x.burstOnly || (isB && who !== p))).reduce((a, x) => a + x.v, 0); if (pl2) { want += pl2; log(st, who, `リザーブに置かれるコアを+${pl2}個`); } }  // 初年度 チャウー。burstOnly・trashToo：自分のバースト効果で、相手のスピリットからリザーブ／トラッシュに（4期 BS14-019）
        if (want > 0) preLvW6(st, who, fc);  // 9期 W6：取り除く直前の Lv（vanLvW6）
        const flW1 = rmFloorW1(st, who, fc, p); { const mx = rmMaxW1(st, who, fc, p, !!s.keepSoul); if (mx < want) { want = mx; log(st, who, `${cnameFc(fc)} のコアは${mx}個までしか取り除けない`); } }  // 9期 W1 rmFloorW1
        const normal = Math.min(want, Math.max(0, fc.cores - flW1.ns)); fc.cores -= normal; want -= normal;
        let soul = false;
        const sv = !!s.voidSealed && st.players[p].soul === "life";  // voidSealed：封印中なら、ソウルコア以外はボイドへ（8期 BS38-RV X02）
        const to2 = s.to === "reserve" && (rsvTrashW2(st, who, p, A) || (who !== p && (() => { const me = st.players[p].field.find(x => x.uid === A.src); return !!me && hasState(st, p, me, "rsvToTrashSelfW8"); })())) ? "trash" : sv ? "void" : s.to;  // 部品 rsvToTrash：効果で相手のリザーブに置かれるコアはトラッシュへ（3期 魔羯邪神シュタイン・ボルグ）。srcF は W2（BS42-018）  // rsvToTrashSelfW8：このスピリットの効果で相手のリザーブに置かれるコアはトラッシュへ（9期 W8 CB04-023）
        if (want > 0 && !s.keepSoul && pl.soul === fc.uid) { soul = true; pl.soul = sv ? s.to : to2 === "void" ? null : to2; }
        if (to2 !== "void") pl.cores[to2] += normal;
        const got = normal + (soul ? 1 : 0);
        if (got && who !== p) fc.rmByOp = st.turn;  // zeroMaxLv 用
        if (got) fxCoreTap(st, who, fc);
        if (got) { log(st, who, `${cnameFc(fc)} のコア${got}個を${{reserve: "リザーブ", trash: "トラッシュ", void: "ボイド"}[s.to]}へ（残り${totalCores(st, who, fc)}）`); n++;
          if (who !== p && s.to === "void" && isGod(face(fc.no, fc.side))) fireEvent(st, "god_core_void", {owner: who, by: p, n: got, face: face(fc.no, fc.side)});  // 出来事 god_core_void：相手の効果で創界神のコアがボイドへ（10期 W2）
          if (who !== p && s.to !== "void" && isSpK(face(fc.no, fc.side).kind)) fireEvent(st, "core_removed", {owner: who, card: fc, by: p, n: got, to: s.to, srcKind: A.inline ? "spirit" : face(A.no, A.side).kind, zero: totalCores(st, who, fc) === 0}); }  // 1期 極光の大地
        left -= got; ctx.rmGot = (ctx.rmGot || 0) + got;
      }}
      ctx.did = n > 0; break;
    case "addcore": {
      if (s.from === "trash" && ruleFlags(st, p, "noGreenTrashT2").length && !A.inline && /緑/.test(face(A.no, A.side).attributes || "")) { log(st, p, "効果で、緑の効果ではトラッシュのコアを移動できない"); ctx.did = false; break; }  // 決まり noGreenTrashT2（10期 W2）
      if ((s.to === "sel" || s.to === "self") && noGodCoreT2(st) && (s.to === "self" ? [A.src] : ctx.sel || []).some(u => { const x = [...st.players.p1.field, ...st.players.p2.field].find(y => y.uid === u); return x && isGod(face(x.no, x.side)); })) { log(st, p, "効果で、創界神ネクサスにコアを置けない"); ctx.did = false; break; }
      const pl = st.players[p], vAdds = [];
      if (s.to === "life" && (!s.from || s.from === "void") && s.n === 1 && ruleFlags(st, p, "seimei2").length && (A.kw || (A.inline ? (A.fxLater || {}).kw || "" : abKw(abilityOf(A.no, A.side, A.ab)))) === "聖命") s = Object.assign({}, s, {n: 2});  // 部品 seimei2（W6 BSC20-016）：【聖命】でライフに置くコアを2個にする
      if ((!s.from || s.from === "void") && !noVoidCore(st, p, A)) {  // 部品 voidCoreToSelf（6期 BS24-013）：相手の効果でボイドから増えるコアは、このスピリットに置く
        const h = st.players[other(p)].field.find(c => staticActive(st, other(p), c).some(([t]) => t.op === "flag" && t.k === "voidCoreToSelf" && t.tgt === "self"));
        if (h) { let k = s.n === "num" ? (ctx.num || 0) : typeof s.n === "number" ? s.n : 0; if ((s.to === "self" || s.to === "sel") && !s.total) k *= Math.max(1, tg().length); if (k) { h.cores += k; log(st, other(p), `${cnameFc(h)}：相手がボイドから増やすコア${k}個は、このスピリットに置かれる`); n++; } ctx.did = k > 0; break; }
        if (ruleFlags(st, p, "voidToOpLifeW2").length && s.untilN == null) {  // 部品 voidToOpLifeW2（rule）：効果でボイドからコアを増やすとき、置く場所を相手のライフにする（BS42-052。置く先の数×1個ずつ：Q&A）
          let k = s.n === "num" ? (ctx.num || 0) : typeof s.n === "number" ? s.n : 0; if ((s.to === "self" || s.to === "sel") && !s.total) k *= tg().length; k = voidCapW2(st, p, A, k);
          if (k && ruleFlags(st, other(p), "noLifeCore").length) k = 0;
          if (k) { st.players[other(p)].cores.life += k; log(st, other(p), `相手がボイドから増やすコア${k}個は、こちらのライフに置かれる`); fireEvent(st, "life_up", {owner: other(p), by: p, n: k}); n++; } ctx.did = k > 0; break;
        }
      }
      if (s.from !== "trash" && ruleFlags(st, p, "voidFromLife").length) {  // 部品 voidFromLife（7期 BS32-011）：ボイドからコアを増やすとき、かわりに持ち主のライフから置く（ライフが減ってもバーストは発動しない）
        const sv = Object.assign({}, s, {from: "life"}), lf = st.players[p].cores.life; let k0 = s.n; if (typeof k0 !== "number") k0 = 0;
        if (s.to === "self" || s.to === "sel") { const take = Math.min(k0 * Math.max(1, tg().length), lf); st.players[p].cores.life -= take; if (take) { log(st, p, `ライフのコア${take}個を、かわりに置く（ボイドではなくライフから）`); fireEvent(st, "life_lost", {owner: p, by: p, n: take}); } s = Object.assign({}, s, {from: "trash", viaLife: true}); st.players[p].cores.trash += take; }
        else if (s.to !== "life") { const take = Math.min(k0, lf); st.players[p].cores.life -= take; st.players[p].cores.trash += take; if (take) { log(st, p, `ライフのコア${take}個を、かわりに置く（ボイドではなくライフから）`); fireEvent(st, "life_lost", {owner: p, by: p, n: take}); } s = Object.assign({}, s, {from: "trash", n: take, viaLife: true}); }
      }
      if (s.to === "life" && (!s.from || s.from === "void") && ruleFlags(st, p, "noVoidLife").length) { log(st, p, "効果で、ボイドからライフにコアを増やせない"); ctx.did = false; break; }  // 決まり noVoidLife（7期 BS33-067）
      if (s.from === "trash" && s.to !== "trash" && (ruleFlags(st, p, "noTrashCoreOut").length || ruleFlags(st, other(p), "noTrashCoreOut").length)) { log(st, p, "効果で、トラッシュのコアをフィールド/リザーブに置けない"); ctx.did = false; break; }  // 決まり noTrashCoreOut（5期 BS21-013）
      if (s.to === "self" || s.to === "sel") {
        for (const [who, fc] of (s.total ? tg().slice(0, 1) : tg())) {
          let k = s.n === "num" ? (ctx.num || 0) : s.n;  // n "num"：直前の num で選んだ個数（トラッシュのコアを好きなだけ。4期 BS14-011）
          if (s.toLv != null) { const c2 = (levelsOf(fc).find(x => x[0] === s.toLv) || [])[1]; k = c2 == null ? 0 : Math.max(0, c2 - totalCores(st, who, fc)); }  // 部品 toLv：そのLvになる数だけ置く
          if (s.from === "trash") { const soulT = s.n === "num" && who === p && pl.soul === "trash" && k > pl.cores.trash; k = Math.min(k, pl.cores.trash + (soulT ? 1 : 0)); if (who === p) k = coreCap(st, p, A, k); const kn = soulT ? Math.min(k, pl.cores.trash) : k; pl.cores.trash -= kn; if (soulT && k > kn) { pl.soul = fc.uid; log(st, p, "トラッシュのソウルコアも置く"); } k = kn; }  // ソウルコアもトラッシュにあれば置ける
          else if (k && noVoidCore(st, p, A)) k = 0;
          else if (who === p) k = voidCapW2(st, p, A, coreCap(st, p, A, k));
          if (k && fc.uid !== A.src && onlyOwnCoreFace(face(fc.no, fc.side))) { log(st, who, `${cnameFc(fc)} には、このカードの効果以外でコアを置けない`); k = 0; }  // onlyOwnCore
          if (k) k += corePlus(st, who, fc) + (!s.from || s.from === "void" ? stateVal(st, who, fc, "corePlusVoid") : 0);  // 部品 corePlusVoid（W6 BSC22-057）：ボイドから置かれるコアを+v
          fc.cores += k; if (k) { log(st, who, `${cnameFc(fc)} にコア${k}個を置いた`); n++; coresAdded(st, who, k, A, p); if (s.from !== "trash") vAdds.push({who, zone: "field", uid: fc.uid, n: k}); }
        }
        if (s.to === "self" && !tg().length) { /* もうフィールドに無い */ }
      } else {
        let k = s.nKill === "cores" ? ((st.lastBpKill || {}).lose || {}).cores || 0 : s.n;
        if (s.untilN != null) k = Math.max(0, s.untilN - pl.cores[s.to] - (pl.soul === s.to ? 1 : 0));  // 部品 untilN：そのゾーンのコアが N 個になるまで（2期 ジークヴルム・ノヴァ「ライフが5になるように」）
        if (s.from === "trash") { k = Math.min(k, pl.cores.trash); if (s.to !== "trash") k = coreCap(st, p, A, k); pl.cores.trash -= k; }
        else if (k && s.to === "reserve" && noVoidCore(st, p, A)) k = 0;
        else if (s.to !== "trash") k = voidCapW2(st, p, A, coreCap(st, p, A, k));
        else k = voidCapW2(st, p, A, k);
        if (k && s.to === "life" && (ruleFlags(st, p, "noLifeCore").length || (s.from !== "trash" && ruleFlags(st, p, "noVoidLife").length))) { log(st, p, "効果で、ライフにコアを置けない"); k = 0; }  // noVoidLife：ボイドからライフに置けない（3期）
        pl.cores[s.to] += k; if (k && s.to === "reserve") coresAdded(st, p, k, A, p); if (k) { log(st, p, `${s.from === "trash" ? "トラッシュ" : "ボイド"}からコア${k}個を${{reserve: "リザーブ", trash: "トラッシュ", life: "ライフ"}[s.to]}へ`); n++; if (s.from !== "trash" && s.to !== "trash") vAdds.push({who: p, zone: s.to, n: k}); if (s.to === "life") fireEvent(st, "life_up", {owner: p, by: p, n: k, fromVoid: s.from !== "trash", kw: A.inline ? (A.fxLater || {}).kw || "" : abKw(abilityOf(A.no, A.side, A.ab))}); }  // kw：どのキーワード効果で置いたか（2期 天駆ける方舟「【聖命】の効果で」）
      }
      if (vAdds.some(ad => ad.who === p && ad.n > 0)) ctx.voidGainW2 = true;  // 部品 repeatVoidW2 用
      for (const ad of vAdds) fireEvent(st, "void_core", {owner: ad.who, n: ad.n, srcColor: A.inline ? "" : face(A.no, A.side).attributes || "", srcKind: A.inline ? "spirit" : face(A.no, A.side).kind, srcUid: A.src, by: p, adds: [ad]});  // 出来事 void_core：効果でボイドからコアが増えた（4期 BS18-001・BS18-013・BS18-040）
      ctx.did = n > 0; break;
    }
    case "draw": { const dq = s.who === "op" ? other(p) : p;
      if (s.noBurstW1 && !A.noBurstW1) { A.noBurstW1 = true; st.tmpNoBurstOwn = other(p); try { execStep(st, p, Object.assign({}, s, {noBurstW1: false}), A); } finally { delete st.tmpNoBurstOwn; A.noBurstW1 = false; } break; }  // 10期 W1 draw noBurstW1：このドローで相手のバーストは発動できない
      if (!A.inline && (isSpK(face(A.no, A.side).kind) || face(A.no, A.side).kind === "nexus") && ["p1", "p2"].some(w => st.players[w].hand.some(h => h.temoto && (face(h.no, h.side || "A").abilities || []).some(a => (a.steps || []).some(t => t.k === "noDrawColorW1" && [...t.v].some(ch => (face(A.no, A.side).attributes || "").includes(ch))))))) { log(st, dq, "手元のカードの効果で、ドローできない"); ctx.did = false; break; }  // 10期 W1 noDrawColorW1（BS45-024）
      if ((A.burst || (!A.inline && (abilityOf(A.no, A.side, A.ab) || {}).burst)) && ruleFlags(st, dq, "noDrawBurst").some(r => !(face(A.no, A.side).attributes || "").includes(r.keep))) { log(st, dq, "効果で、このバースト効果ではドローできない"); ctx.did = false; break; }  // 部品 noDrawBurst（BS29-071）：keep の色以外のカードのバースト効果ではドローできない
      if (noFxHand(st, dq, face(A.no, A.side).kind)) { log(st, dq, "効果で、手札を増やせない（ドローしない）"); ctx.did = false; break; }
      if (s.who === "op") { const g0 = draw(st, other(p), s.n); drawBounce(st, p, g0); break; } let k = s.until != null ? Math.max(0, s.until - st.players[p].hand.length) : s.n === "num" ? (ctx.num || 0) : s.n;  // n "num"：直前の numW2 で選んだ枚数（9期 W2 P17-EXG01）
      if (s.plusIf && condOk(st, p, s.plusIf.c, A.src, A)) k += s.plusIf.d;  // 7期：条件ならドローする枚数+N（BS31-084）
      if (k > 0) { const dp = drawPlusW2(st, p, A); if (dp) { k += dp; log(st, p, `効果で、ドローする枚数を+${dp}枚`); } }  // 部品 drawPlusW2（BS42-020）
      if (k > 0 && ["spirit", "magic"].includes(face(A.no, A.side).kind) && ruleFlags(st, p, "drawDouble").length) { k *= 2; log(st, p, "封印された魔導書：ドローの枚数を2倍"); }  // 1期
      if (k > 0 && face(A.no, A.side).kind === "magic") { const nx = st.players[p].field.find(fc => fc.state === "up" && face(fc.no, fc.side).kind === "nexus" && staticActive(st, p, fc).some(([x]) => x.op === "flag" && x.k === "drawDoubleTap")); if (nx && (st.players[p].auto || st.players[p].ai || true)) { nx.state = "tapped"; k *= 2; log(st, p, `${face(nx.no, nx.side).name} を疲労させ、ドローの枚数を2倍`); } }  // 6期 BS24-094（自動で使う）
      const got = k > 0 ? draw(st, p, k, false, ctx.chain ? {chain: true} : null, !!s.bottom) : 0; ctx.drawn = got; ctx.did = got > 0; if (got) handAdded(st, p, got, A); drawBounce(st, p, got); break; }
    case "flag":
      if (s.godBp != null && s.tgt === "self") { const me = st.players[p].field.find(x => x.uid === A.src); if (me) { (me.fx = me.fx || []).push({k: "asSpirit", keep: true, v: face(me.no, me.side).levels.map(([L, c]) => [L, c, s.godBp]), dur: s.dur === "battle" && !st.battle ? "turn" : s.dur, by: p}); log(st, p, `${cnameFc(me)} はスピリットとしても扱う（BP${s.godBp}）`); ctx.did = true; } break; }  // 【転神】
      if (s.tgt === "rule" || s.tgt === "all") {  // 常時の決まりの文が、誘発・マジックの手順として実行されるときは「このターン中」の決まりにする（5期）
        const r = Object.assign({}, s); delete r.op; delete r.dur; delete r.text; if (r.tgt === "rule") delete r.tgt;
        (st.turnRules = (st.turnRules || []).filter(x => x.turn === st.turn)).push(Object.assign({src: A.src, no: A.no, side: A.side, text: s.text}, r, {p, turn: st.turn})); log(st, p, `このターン中：${s.text || s.k}`); ctx.did = true; break;
      }
      if (s.k === "symLose" && !ctx.color) { ctx.did = false; break; }
      for (const [who, fc] of tg()) {
        if (s.selF && !cardOk(st, who, fc, face(fc.no, fc.side), s.selF, true)) continue;  // selF：対象のうち合うものだけ（2期 キャバルリー）
        const dur = s.dur === "static" ? (st.battle ? "battle" : "step") :  // 期間の書かれていない効果は、その『〇〇時』の間だけ（バトル中ならバトル終了まで、ほかはそのステップの終わりまで。2026-12-15 ユーザー判断）
           s.dur === "battle" && !st.battle ? "turn" : s.dur;  // 誘発で付く「このスピリットは〜」はそのバトル中
        (fc.fx = fc.fx || []).push({k: s.k, v: s.k === "symLose" || s.v === "$color" ? ctx.color : s.v === "$colors" ? [ctx.color, ctx.color2].filter(Boolean) : s.k === "unblockBy" ? (s.by && s.by.costMaxU ? {costMax: ctx.uCost || 0} : s.by) : s.v, dur, by: p, ...(s.kws ? {kws: s.kws} : {}), ...(s.opOnly ? {opOnly: true} : {}), ...(s.kinds ? {kinds: s.kinds} : {}), ...(s.k === "noUntapGameW2" ? {srcNo: A.no, srcSide: A.side} : {})});  // opOnly：相手の効果でだけ（9期 担当 K。noFxDestroy が見る）  /* 9期 W1：armor の kinds を fx にも残す（BS41-093） */  // noUntapGameW2：効果の元（9期 W2）
        log(st, who, `${cnameFc(fc)}：${FX_JA[s.k] || s.k}${s.k === "sym" ? s.v : s.k === "lvAs" ? s.v : ""}（${s.dur === "battle" ? "このバトル中" : s.dur === "game" ? "このゲーム中" : "このターン中"}）`); n++;
      }
      ctx.did = n > 0; break;
    case "summon": {
      if (!A.inline && ruleFlags(st, p, "onlyFxSummonW1").length && !(isGod(face(A.no, A.side || "A")) || (abilityOf(A.no, A.side, A.ab) || {}).zone === "burst" || String((abilityOf(A.no, A.side, A.ab) || {}).line || "").includes("【アクセル】"))) { log(st, p, "効果で、この効果ではスピリットを召喚できない"); ctx.did = false; break; }  // 10期 W1 onlyFxSummonW1
      { const tax = ruleFlags(st, p, "fxSummonTaxW1").find(r => !A.inline && [...(r.colors || "")].some(ch => (face(A.no, A.side).attributes || "").includes(ch))); if (tax && ctx.taxW1 !== A.pc && (ctx.sel || []).length) { const need = tax.v * (ctx.sel || []).length, pl = st.players[p]; if (pl.cores.reserve < need) { log(st, p, `コストが${need}足りないので召喚できない`); ctx.did = false; break; } pl.cores.reserve -= need; pl.cores.trash += need; ctx.taxW1 = A.pc; log(st, p, `効果で、${need}コスト余分に支払った`); } }  // 10期 W1 fxSummonTaxW1（BS46-020）
      delete st.muteW10;
      if ((st.ans10 || {}).pay1 && st.players[p].cores.reserve >= 1) s = Object.assign({}, s, {free: false, fixCost: 1});  // 10期 BSC33-052（聞いて選んだとき）
      if (s.free && ruleFlags(st, p, "muteOnFreeSummonW10").some(r => isSpK(face(A.no, A.side || "A").kind) && cardOk(st, p, null, face(A.no, A.side || "A"), r.srcF || {}, true))) st.muteW10 = other(p);  // 10期 R BSC33-CP02
      const out = [];
      const byBurstW5 = !!(A.burst || (!A.inline && (abilityOf(A.no, A.side, A.ab) || {}).burst)), nfsSpW5 = s.free && s.how !== "配置" && !byBurstW5 && ruleFlags(st, p, "noFreeSummon").some(r => r.spOnlyW5);  // spOnlyW5：スピリットカードだけ（ブレイヴは召喚できる。9期 W5 SD43-003・SD44-002）
      if (s.free && s.how !== "配置" && !byBurstW5 && ruleFlags(st, p, "noFreeSummon").some(r => !r.spOnlyW5)) { log(st, p, "効果で、バースト効果以外ではコストを支払わずに召喚できない"); ctx.did = false; break; }  // 部品 noFreeSummon（7期 BS44-005 ほか）
      if (s.free && s.how !== "配置" && ruleFlags(st, p, "noFreeSummonAll9W3").length) { log(st, p, "効果で、コストを支払わずに召喚できない"); ctx.did = false; break; }  // 9期 W3 noFreeSummonAll9W3（BSC30-002）  // 部品 noFreeSummon（7期 BS44-005 ほか）
      if (s.via === "fushi" && !s.free && st.fushiFree && st.fushiFree.turn === st.turn && st.fushiFree[p]) { delete st.fushiFree[p]; s = Object.assign({}, s, {free: true}); log(st, p, "このターン最初の【不死】の召喚：コストを支払わずに召喚する"); }  // 部品 fushiFree（4期 BS14-098）
      if (s.via === "fushi" && !s.free) { let c0 = null; try { c0 = (ctx.sel || [])[0] && cardAt(st, ctx.sel[0])[2]; } catch (e) {} const nx = c0 && st.players[p].field.find(x => x.state === "up" && staticActive(st, p, x).some(([t]) => t.op === "flag" && t.k === "fushiTapFree" && cardOk(st, p, null, face(c0.no), t.f || {}, true)));
        if (nx) { nx.state = "tapped"; fireEvent(st, "tapped", {owner: p, card: nx, by: p, effect: true}); s = Object.assign({}, s, {free: true, noTrig: true}); log(st, p, `${cnameFc(nx)} を疲労させて、コストを支払わずに召喚する（『召喚時』効果は発揮されない）`); } }  // 部品 fushiTapFree：【不死】で召喚するとき、このネクサスを疲労させてコストなしに（4期 BS15-064。推定：使えるときは必ず使う）
      if (ruleFlags(st, p, "noFxSummon").length && s.how !== "配置") { log(st, p, "効果でスピリットを召喚できない"); ctx.did = false; break; }  // 部品 noFxSummon（3期 海賊王の秘宝島）
      for (const u of ctx.sel) {
        let at; try { at = cardAt(st, u); } catch (e) { continue; }
        if (at[1] === "field") continue;
        if (face(at[2].no).kind !== "nexus" && ruleFlags(st, p, "noSummonF").some(r => ((r.fromHand && at[1] === "hand") || r.anyW1) && (r.ult || face(at[2].no).kind !== "ultimate") && (r.brave || !face(at[2].no).brave) && cardOk(st, p, null, face(at[2].no), r.f || {}))) { log(st, p, `${face(at[2].no).name}：効果で、このカードは召喚できない`); continue; }  // 9期 W1：noSummonF の anyW1（どこからの効果の召喚も止める。BS41-081）／fromHand（「相手は手札の〜を召喚できない」は効果での召喚も止める。BS40-CP01）
        if (s.how !== "配置" && noSummonW2(st, p, face(at[2].no, at[2].side || "A"))) { log(st, p, `${face(at[2].no).name}：効果で、そのカードは召喚できない`); continue; }  // 部品 noSummonFW2（BS42-004）
        if (s.free && s.how !== "配置" && noFreeSpFxW2(st, p, A, face(at[2].no, at[2].side || "A"))) { log(st, p, `${face(at[2].no).name}：効果で、バースト効果以外のスピリットの効果ではコストを支払わずに召喚できない`); continue; }  // 部品 noFreeSpFxW2（BS42-047・057）
        if (nfsSpW5 && isSpK(face(at[2].no).kind) && !face(at[2].no).brave) { log(st, p, `${face(at[2].no).name}：効果で、バースト効果以外ではコストを支払わずにスピリットカードを召喚できない`); continue; }
        { const lt = summonLifeTaxW5(st, p, face(at[2].no, at[2].side || "A")); if (lt) { const pl0 = st.players[p]; if (pl0.cores.life + (pl0.soul === "life" ? 1 : 0) <= lt) { log(st, p, `${face(at[2].no).name}：ライフのコア${lt}個をボイドに置けない（置くとライフが0になる・推定で召喚しない）ので召喚できない`); continue; } pl0.cores.life -= lt; log(st, p, `${face(at[2].no).name}：効果で、ライフのコア${lt}個をボイドに置いて召喚（バーストは発動できない）`); } }  // 部品 summonLifeW5（9期 W5 SD40-001）
        if (s.free && minPayOf(at[2].no, at[2].side) > 0) { log(st, p, `${face(at[2].no).name}：1コスト以上支払わなければ召喚できない`); continue; }  // 部品 minPay（5期）
        if (s.free && face(at[2].no).brave && ruleFlags(st, p, "noFreeBrave").length) { log(st, p, `${face(at[2].no).name}：コストを支払わなければブレイヴを召喚できない`); continue; }  // 部品 noFreeBrave（3期 太陽巨兵ソーラー・ゴレム）
        if (s.free && isSpK(face(at[2].no).kind) && ruleFlags(st, p, "noFreeFxSummon").length) { log(st, p, `${face(at[2].no).name}：効果でコストを支払わずにスピリットを召喚できない`); continue; }  // 決まり noFreeFxSummon（5期 EX13）
        { const sp = sumDiscardPool(st, p, at[2].no, at[2].side || "A", [u]); if (sp) { if (sp.pool.length < sp.sd.v) { log(st, p, `${face(at[2].no).name}：手札の${SD_KIND[sp.sd.type] || ""}カード${sp.sd.v}枚を破棄できないので召喚できない`); continue; } sumDiscardDo(st, p, face(at[2].no).name, sp); } }  // 部品 sumDiscard（5期 X13-12）
        const fh = (ctx.fuseHost || {})[u];
        if (s.fuse === "self" || s.fuse === "sel0" || fh) {  // fuse sel0：控えた（selSave の）スピリットに直接合体（3期 バーニングサン）  // 部品 summon fuse：手札のブレイヴをこのスピリットに直接合体するように召喚（コストは払う。3期 陰陽ヤマセミ）
          const bf = face(at[2].no), host = st.players[p].field.find(x => x.uid === (fh || (s.fuse === "sel0" ? (ctx.sel0 || [])[0] : A.src)));
          if (!host || !bf.brave || !(at[1] === "hand" || (fh && at[1] === "trash"))) continue;
          const why = fuseBlock(st, p, host, bf); if (why) { log(st, p, `${bf.name}：${why}`); continue; }
          const cost = s.free ? 0 : s.fixCost != null ? s.fixCost : payCost(st, p, at[2].no)[0];  // fixCost：「1コスト支払って」も直接合体のときに効かせる（9期 W5 SD43-005）
          if (fh ? reserveAvail(st.players[p]) < cost : st.players[p].cores.reserve < cost) { log(st, p, `${bf.name}：コスト${cost}をリザーブから払えない`); continue; }
          if (fh) { if (cost) payFromReserve(st, p, cost); } else { st.players[p].cores.reserve -= cost; st.players[p].cores.trash += cost; }
          const pl = st.players[p], zone = pl[at[1]], c = zone.splice(zone.findIndex(x => x.uid === u), 1)[0];
          log(st, p, `（自動）${bf.name} を召喚（${s.free ? "コストを支払わずに" : "コスト" + cost + "を支払い"}）し、${cnameFc(host)} に直接合体`);
          fuseInto(st, p, host, {uid: c.uid, no: c.no, side: c.side || "A", owner: p}); if (s.free) for (const b of bravesOf(host)) if (b.uid === c.uid) b.freeSumW5 = byBurstW5 ? "burst" : true;  // 印 freeSumW5（9期 W5）
          if (!s.noTrig) fire(st, "summon", p, {uid: c.uid, no: c.no, side: c.side || "A"}, 1); fireEvent(st, "brave_summoned", {owner: p, card: host.brv, by: p, srcUid: A.src}); n++; continue;
        }
        const fa = face(at[2].no), lv1 = fa.kind === "nexus" || !fa.levels.length ? 0 : Math.max(1, Math.min(...fa.levels.map(x => x[1])));
        const souryou = !A.inline && (abilityOf(A.no, A.side, A.ab) || {}).kw === "操霊";
        const tapNx = fa.kind === "ultimate" ? ultTapNeed(st, p, fa, Object.assign({burst: !!A.burst}, s)) : null;
        if (fa.kind === "ultimate" && !s.ignoreCond && !(at[1] === "deck" && (fa.abilities || []).some(x => (x.steps || []).some(t => t.k === "openIgnoreCondT2"))) && !ultCondOk(st, p, fa, Object.assign({burst: !!A.burst}, s))) { log(st, p, `${fa.name}：《召喚条件》を満たしていないので召喚できない`); continue; }  // 6期：効果で召喚するときも《召喚条件》がいる
        if (fa.kind === "ultimate" && ruleFlags(st, p, "ultSummonBottom").length) { const v = st.players[p].field.filter(x => face(x.no, x.side).kind === "ultimate" && curCost(st, p, x) <= 6).sort((a, b) => curCost(st, p, a) - curCost(st, p, b))[0];  // 部品 ultSummonBottom（8期W3 BS39-045）：効果でアルティメットを召喚するとき、コスト6以下の自分のアルティメット1体をデッキの下に戻す（推定：コストの低いものを自動で）
          if (!v) { log(st, p, `${fa.name}：デッキの下に戻すコスト6以下のアルティメットがいないので召喚できない`); continue; }
          log(st, p, `${cnameFc(v)} をデッキの下に戻して召喚する`); leaveField(st, p, v.uid, "deck_bottom"); }
        if (isSpK(fa.kind) && !A.inline && (abilityOf(A.no, A.side, A.ab) || {}).burst && ruleFlags(st, p, "noBurstSummon").length) { log(st, p, `${fa.name}：このターン、バースト効果ではスピリットを召喚できない`); continue; }  // 決まり noBurstSummon（4期 BS16-058）
        if (!summonExileW10(st, p, at[2].no, at[2].side, true)) { log(st, p, `${fa.name}：召喚条件（トラッシュのスピリットカードの除外）を満たしていないので召喚できない`); continue; }  // 10期 W3
        let cost = 0, selfMill = 0, back = null;
        if (!s.free) {  // 「コストを支払わずに」と書いていない召喚・配置はコストを払う（リザーブから）
          const fxc = (face(at[2].no, at[2].side || "A").abilities || []).flatMap(x => x.zone === "hand" ? (x.steps || []) : []).find(t => t.k === "fxCostT2");  // 部品 fxCostT2（10期 W2 BS47-060）：効果で召喚するときコスト v
          if (fxc && at[1] === "hand") cost = fxc.v; else if (s.fixCost != null) cost = s.fixCost; else { const pc = payCost(st, p, at[2].no, "A", [], {via: souryou ? "souryou" : null, fullRed: !!s.fullRed}); cost = pc[0]; if (s.costMinusW10) cost = Math.max(0, cost - s.costMinusW10 * (ctx.mult || 0)); selfMill = pc.selfMill || 0; back = pc.trashBack || null; if (pc.lifePay9W3) lifePayCost9W3(st, p, face(at[2].no).name); if (pc.opRes) { const ol = st.players[other(p)]; ol.cores.reserve -= pc.opRes; ol.cores.trash += pc.opRes; log(st, p, `相手のリザーブのコア${pc.opRes}個で支払った`); } }
          if (s.paidAs) cost = Math.max(0, cost - (s.paidAs === "mult" ? ctx.mult || 0 : +s.paidAs || 0));  // 部品 summon paidAs：Nコストを支払ったものとして（5期 BS22-073）
          if (cost < minPayOf(at[2].no, at[2].side)) { log(st, p, `${fa.name}：コスト${minPayOf(at[2].no, at[2].side)}以上支払わなければ召喚できない`); continue; }
          const tax = fxSummonTaxOf(st, p, fa, s.how);  // W5 fxSummonTax
          if (s.soulPay) {  // 部品 summon soulPay（7期 W4 BS31-088・W6 BSC20-006／BSC24-043）：コストの支払いにソウルコア（リザーブかフィールド）を使う。残りはリザーブから
            const pl0 = st.players[p], at0 = pl0.soul, need = cost + tax;
            if (need < 1 || !(at0 === "reserve" || pl0.field.some(x => x.uid === at0)) || pl0.cores.reserve < need - 1 + lv1) { log(st, p, `${fa.name}：コスト${need}をソウルコアを使って払えないので召喚できない`); continue; }
            takeCores(st, p, at0, 1, true); pl0.soul = "trash"; pl0.cores.reserve -= need - 1; pl0.cores.trash += need - 1; (st.soulPaid = st.soulPaid || {})[u] = true;
          } else {
          if (reserveAvail(st.players[p]) < cost + tax + lv1) { log(st, p, `${fa.name}：コスト${cost + tax}とコア${lv1}個をリザーブから払えないので${s.how || "召喚"}できない`); continue; }
          payFromReserve(st, p, cost + tax);
          }
          if (tax) log(st, p, `${fa.name}：効果の召喚なので、${tax}コスト余分に支払った`); if (selfMill) selfMillCost(st, p, selfMill, fa.name); if (back) trashBackCost(st, p, back, fa.name);
        } else { const tax = fxSummonTaxOf(st, p, fa, s.how); if (tax) { if (reserveAvail(st.players[p]) < tax + lv1) { log(st, p, `${fa.name}：効果の召喚に余分な${tax}コストを払えないので召喚できない`); continue; } payFromReserve(st, p, tax); log(st, p, `${fa.name}：効果の召喚なので、${tax}コスト余分に支払った`); } }
        if (s.free && reserveAvail(st.players[p]) < lv1) { log(st, p, `${fa.name}：Lv1 のコア${lv1}個を置けないので${s.how || "召喚"}できない`); continue; }  // コア0個で出して消滅させない
        const W = Math.max(lv1, (ctx.sumN || {})[u] || 0), plx = st.players[p], wantSoul = (!!(ctx.sumSoul || {})[u] || plx.cores.reserve < W) && plx.soul === "reserve";  // ふつうのコアが足りないときはソウルコアも置く
        const k = Math.min(W - (wantSoul ? 1 : 0), plx.cores.reserve);
        moveCard(st, u, "field", p, {reserve: k}, wantSoul ? "reserve" : null);
        ctx.open = ctx.open.filter(x => x !== u);
        const fc = st.players[p].field.find(x => x.uid === u); if (at[1] === "deck") fc.viaDeck = true; if (at[1] === "trash") fc.viaTrash = true; if (A.no && !(A.src === u)) fc.sumBy = face(A.no, A.side).name; if (s.via) fc.via = s.via; else if (!A.inline && /^増食/.test(abKw(abilityOf(A.no, A.side, A.ab) || {}) || "")) { fc.via = "zoushoku"; ctx.zSummoned = true; } else if (!A.inline && (abilityOf(A.no, A.side, A.ab) || {}).burst) fc.via = "burst"; if (A.burst) (st.burstSum = st.burstSum || {})[A.burst] = true; if (isSpK(fa.kind)) summonTapCheck(st, p, fc, true);  // via burst：バースト効果で召喚された（4期）
        ultTapPay(st, p, tapNx);
        if (s.tapped && (s.via !== "friend" || !friendFlags(st, p, "friendUntapped", A.src).length)) { fc.state = "tapped"; }  // friendUntapped は【フレンド】での召喚（via friend）だけ（9期 W4）  // 部品 summon tapped：疲労状態で召喚（8期【フレンド】）
        if (s.via === "friend") (ctx.friendSummoned = ctx.friendSummoned || []).push(u);
        if (selfTappedT2(fc)) fc.state = "tapped";  // 部品 selfTappedT2（10期 W2 BS47-055）：このカードは疲労状態で召喚する
        if (s.asPaid) fc.origPaid = true;  // 部品 summon asPaid：「本来のコストを支払ったものとして」召喚（7期 BS36）
        if (s.skipKw) fc.skipKw = s.skipKw;  // 部品 summon skipKw：「【転召】を発揮したものとして」その能力を出さない
        if (souryou) { fc.via = "souryou"; fc.viaTurn = st.turn; }
        log(st, p, `（自動）${fa.name} を${s.how || "召喚"}（${s.free ? "コストを支払わずに" : "コスト" + cost + "を支払い"}・コア${k + (wantSoul ? 1 : 0)}個${wantSoul ? "（ソウルコア含む）" : ""}）`); out.push(fc); n++;
      }
      for (const fc of out) { fc.byFx = true; if (!s.free) fc.paidFxW4 = true; if (s.free) fc.freeSumW5 = byBurstW5 ? "burst" : true; } if (out.length) st.lastFxSummon = {turn: st.turn, uids: out.map(x => x.uid)};  // 効果で召喚された（条件 self_byfx。7期 BS41-017）／8期W3 selFxSummoned 用／paidFxW4：コストを支払った効果の召喚（9期 W4）／印 freeSumW5（9期 W5 SD44-008）：コストを支払わずに召喚された（バースト効果なら "burst"）
      ctx.summonedW1 = out.length;  // 9期 W1：この効果で召喚した数（count の what summonedW1）
      if (s.noBurstEarly) for (const fc of out) fc.noBurstEarly = true;
      for (const fc of out) { if (!s.noTrig && !(s.noTrigCostMax != null && face(fc.no).cost <= s.noTrigCostMax)) fire(st, face(fc.no).kind === "nexus" ? "place" : "summon", p, fc); if (["spirit", "ultimate"].includes(face(fc.no).kind) && !face(fc.no).brave) fireEvent(st, "summoned", {owner: p, card: fc, by: p, srcUid: A.src}); else if (face(fc.no).brave) fireEvent(st, "brave_summoned", {owner: p, card: fc, by: p, srcUid: A.src}); else if (face(fc.no).kind === "nexus") fireEvent(st, "placed", {owner: p, card: fc, by: p, srcUid: A.src}); }  // 効果で配置したネクサスも「配置した時」（9期 W5 SD43-RV001）
      ctx.summonN = out.length; ctx.did = n > 0; break;
    }
    case "token": {
      const no = Object.keys(CARDS).find(k => { const fa = face(k); return fa.kind === "token" && fa.name === s.name; });
      if (!no) { log(st, p, `トークン「${s.name}」のカードが無い`); ctx.did = false; break; }
      const fa = face(no), lv1 = fa.levels.length ? Math.min(...fa.levels.map(x => x[1])) : 0;
      const nT = ctx.tokN != null ? ctx.tokN : s.n; delete ctx.tokN;
      for (let i = 0; i < nT; i++) {
        const k = Math.min(lv1, st.players[p].cores.reserve), useSoul = k < lv1 && st.players[p].soul === "reserve";  // ふつうのコアが足りなければソウルコアも置ける
        if (lv1 && !k && !useSoul) { log(st, p, "リザーブのコアが無いので、トークンを出せない"); break; }
        const fc = {uid: newUid(st), no, side: "A", state: "up", cores: 0, bp_mod: 0, owner: p};
        st.players[p].field.push(fc); placeCores(st, p, fc, {reserve: k}, useSoul ? "reserve" : null);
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
    case "burstOpen": {  // バーストを発動：表にする（本文の前）
      const pl = st.players[p];
      if (A.handBurst && pl.hand.some(x => x.uid === A.src)) { if (pl.burst) pl.burstStash = pl.burst; const hc = pl.hand.splice(pl.hand.findIndex(x => x.uid === A.src), 1)[0]; pl.burst = hc; log(st, p, `${face(hc.no).name} を手札からバーストとして発動する`); }  // 決まり burstFromHand（6期）
      if (!pl.burst || pl.burst.uid !== A.src) { ctx.did = false; A.pc = 1e9; break; }
      if (ctx.burstNeg) { delete ctx.burstNeg; log(st, p, `バースト ${face(A.no, A.side).name} の発動は無効になり、破棄された`); moveCard(st, A.src, "trash"); ctx.did = false; A.pc = 1e9; break; }  // 部品 burstNegate の結果
      if (!ctx.mnAsked && ruleFlags(st, p, "millNegate").length) { const X = other(p); ctx.mnAsked = true;  // 部品 millNegate（バースト）
        if ((st.used || {})[`${X}:millNegate`] !== st.turn && st.players[X].deck.length >= 3) { prompt(st, X, "choose", {reason: `相手のバースト ${face(A.no, A.side).name}：デッキの上から3枚を破棄して、発動を無効にする？`, cands: ["無効にする", "しない"], n: 1, upto: false, goal: "help", what: "pick1", mnQ: X, mnBurst: true}); return "wait"; } }
      if (!ctx.bnAsked) { const X = other(p), rs = ruleFlags(st, X, "burstNegate");  // 決まり burstNegate（5期 BS21-052）：相手のバーストが発動したとき、f に合う自分のスピリット1体を破壊することで、その発動を無効にして破棄する
        const cands = rs.length ? st.players[X].field.filter(x => isSpK(face(x.no, x.side).kind) && rs.some(r => cardOk(st, X, x, face(x.no, x.side), r.f || {}, true))).map(x => x.uid) : [];
        if (cands.length) { ctx.bnAsked = true; prompt(st, X, "choose", {reason: `相手のバースト：自分のスピリット1体を破壊して、バーストの発動を無効にする？（選ばなければ無効にしない）`, cands, n: 1, upto: true, goal: "help", what: "pick1", burstNegQ: X}); return "wait"; } }
      pl.burst.open = true; (st.burstOpened = st.burstOpened || {})[p] = A.src; log(st, p, `バースト発動：${face(pl.burst.no).name}`);
      if (!A.logged) { A.logged = true; log(st, p, `（自動）${face(A.no, A.side).name}：${(A.inline || abilityOf(A.no, A.side, A.ab)).text.replace(/\n/g, " ")}`); A.fxPending = true; }
      { const tax = ruleFlags(st, p, "burstTax").reduce((x, r) => x + (r.v || 0), 0); if (tax) { if (pl.cores.reserve < tax) { log(st, p, `相手の効果で、リザーブのコア${tax}個をトラッシュに置けないので、バーストの効果を発揮できない`); ctx.did = false; A.pc = 1e9; break; } moveCores(st, p, "reserve", "trash", tax); log(st, p, `リザーブのコア${tax}個をトラッシュに置いて、バーストの効果を発揮する（推定：置けるなら置く）`); } }  // 決まり burstTax（4期 BS17-068）
      ctx.did = true; break;
    }
    case "burstFlash": {  // 「その後コストを支払うことで、このカードのフラッシュ効果を発揮する」：コストを払い、このマジックのフラッシュ効果をすぐ処理する
      const pl = st.players[p], cost = payCost(st, p, A.no, A.side)[0];
      delete ctx.sumStop;
      if (face(A.no, A.side).kind === "magic" && ruleFlags(st, p, "noBurstFlash").length) { log(st, p, "効果で、マジックのバースト効果からメイン/フラッシュ効果は発揮できない"); ctx.did = false; break; }  // 部品 noBurstFlash（8期W3 BS39-018）
      if (reserveAvail(pl) < cost) { log(st, p, `${face(A.no, A.side).name}：コスト${cost}を支払えないので、フラッシュ効果は発揮しない`); ctx.did = false; break; }
      payFromReserve(st, p, cost);
      const fa = face(A.no, A.side), tm = s.timing || "flash", mab = fa.abilities.find(a => a.kind === "magic" && a.timing.includes(tm));
      log(st, p, `（自動）${fa.name}：コスト${cost}を支払い、${tm === "main" ? "メイン" : "フラッシュ"}効果を発揮`);
      if (mab && mab.steps) { queueAbility(st, p, {uid: A.src, no: A.no, side: A.side}, mab, tm === "main" ? "メイン" : "フラッシュ"); for (const w of st.pend) if (w.auto && w.auto.src === A.src && w.auto.ctx) w.auto.ctx.viaBurstW5 = true; st.windows.splice(1, 0, ...st.pend); st.pend = []; }  // 印 viaBurstW5（9期 W5 SD44-009）：バースト効果で発揮させた
      else st.windows.splice(1, 0, {player: p, reason: `マジック ${fa.name} の効果を処理（手動。終わったら完了）`});
      ctx.did = true; break;
    }
    case "zoushoku": {  // 部品 zoushoku：このスピリット（tgt self）／選んだスピリットの【増食】を発揮する
      for (const u of s.tgt === "self" ? [A.src] : ctx.sel || []) {
        let at = null; try { at = cardAt(st, u); } catch (e) { continue; } const c = at[2], ab = face(c.no, c.side || "A").abilities.find(a => /^増食/.test(abKw(a)) && a.steps);
        if (!ab || at[1] === "field" && !lvOk(ab, level(st, at[0], c))) continue;
        queueAbility(st, p, c, ab, "【増食】"); n++;
      }
      st.windows.splice(1, 0, ...(st.pend || [])); st.pend = []; ctx.did = n > 0; break;
    }
    case "fireDestroyed": {  // 部品 fireDestroyed：選んだ自分のスピリットの『相手による破壊時』効果1つを、破壊せずに発揮させる
      const fc = st.players[p].field.find(x => x.uid === (ctx.sel || [])[0]);
      const ab = fc && face(fc.no, fc.side).abilities.find(a => a.kind === "trigger" && (a.trig || []).includes("destroyed_by_op") && a.steps && lvOk(a, level(st, p, fc)));
      if (ab) { queueAbility(st, p, fc, ab, "破壊時（発揮させた）"); st.windows.splice(1, 0, ...(st.pend || [])); st.pend = []; } ctx.did = !!ab; break;
    }
    case "banishType": {  // 部品 banishType：選んだカード種類（ctx.kindSel）のカードを、お互いのトラッシュからすべてゲームから除外
      const k = {スピリット: "spirit", ネクサス: "nexus", マジック: "magic", ブレイヴ: "brave", アルティメット: "ultimate"}[ctx.kindSel];
      for (const [q, pl] of Object.entries(st.players)) { const got = pl.trash.filter(c => { const fa = face(c.no, c.side || "A"); return (k === "brave" ? fa.brave : !fa.brave && fa.kind === k) && !trashLocked(st, q, c, A.src); }); if (!got.length) continue; pl.trash = pl.trash.filter(c => !got.includes(c)); pl.removed.push(...got); n += got.length; log(st, q, `トラッシュの${ctx.kindSel}カード${got.length}枚をゲームから除外した`); }
      ctx.did = n > 0; break;
    }
    case "selBurstEv": {  // 部品 selBurstEv：このバースト発動の出来事のカード（自分のトラッシュにあり f に合うもの）を対象にする
      const be = st.burstEv && st.burstEv[p], u = be && be.card && be.card.uid, c = u && st.players[p].trash.find(x => x.uid === u);
      ctx.sel = c && cardOk(st, p, null, face(c.no, c.side || "A"), s.f || {}, true) ? [u] : []; ctx.did = ctx.sel.length > 0; break;
    }
    case "markBp": {  // 部品 markBp：選んだスピリットのBP合計を控える（sel の sum.max "mark" が見る）
      ctx.bpMark = (ctx.sel || []).reduce((t, u) => { try { const at = cardAt(st, u); return t + (at[1] === "field" ? bp(st, at[0], at[2]) : 0); } catch (e) { return t; } }, 0); ctx.did = ctx.bpMark > 0; break;
    }
    case "markSelf": { const fc = st.players[p].field.find(x => x.uid === A.src); ctx.self0 = fc ? totalCores(st, p, fc) : 0; ctx.did = true; break; }  // 部品 markSelf：このスピリットのコアの数を控える（条件 self_gained）
    case "swapFromHand": {  // 部品 swapFromHand：手札のこのカードと、選んだ自分のスピリットを同じ状態で入れ替える（コア・合体・バトルの役割はそのまま。召喚ではない）
      const pl = st.players[p], fc = pl.field.find(x => x.uid === (ctx.sel || [])[0]), i = pl.hand.findIndex(x => x.uid === A.src); ctx.did = false;
      if (!fc || i < 0) break;
      const c = pl.hand[i], old = {uid: fc.uid, no: fc.no, side: fc.side || "A"}, nm = cnameFc(fc), nc = newFieldCard(c, p);
      for (const k of ["state", "cores", "bp_mod", "bp_battle", "brv", "brv2", "brvMore", "fusedTurn", "summonTurn", "fx"]) if (fc[k] !== undefined) nc[k] = fc[k];
      pl.field.splice(pl.field.indexOf(fc), 1, nc); pl.hand.splice(i, 1, old); if (pl.soul === old.uid) pl.soul = nc.uid;
      const bt = st.battle; if (bt) { if (bt.attacker === old.uid) bt.attacker = nc.uid; if (bt.blocker === old.uid) bt.blocker = nc.uid; }
      log(st, p, `${nm} と ${face(c.no, c.side || "A").name} を同じ状態で入れ替えた`); ctx.did = true; break;
    }
    case "usemagic": {
      const pl = st.players[p];
      if (s.accelW1) {  // 9期 W1 部品 usemagic の accelW1：選んだ手札の【アクセル】を、コストを支払わずに使用する（フラッシュの【アクセル】）。twice：効果発揮後、同じ効果をもう1度だけ発揮できる（聞く）。使ったカードはふつうどおりオープンして手元に置く（BS40-RV010）
        if (ruleFlags(st, p, "accelBan").length || (ruleFlags(st, p, "accelOnce").length && (st.accelUsed || {})[p] === st.turn)) { log(st, p, "効果で、手札の【アクセル】は使用できない"); ctx.did = false; break; }
        for (const u of ctx.sel || []) { const c = pl.hand.find(x => x.uid === u); if (!c) continue; const fa = face(c.no, c.side || "A"), ab = (fa.abilities || []).find(a => a.accel && a.kind === "activated" && (a.act || []).includes(s.timing === "main" ? "メイン" : "フラッシュ")); if (!ab) continue;
          const body = (ab.steps || []).filter(t => t.op !== "pay" && t.op !== "temotoSelf"), steps = body.concat(s.twice ? [{op: "may", what: "【アクセル】の同じ効果をもう1度発揮する", skip: body.length}].concat(JSON.parse(JSON.stringify(body))) : [], [{op: "temotoSelf"}]);
          st.windows.splice(1, 0, {player: p, reason: `${fa.name}：【アクセル】をコストを支払わずに使用`, auto: {src: c.uid, no: c.no, side: c.side || "A", inline: {steps, text: `【アクセル】${ab.text || ""}`}, pc: 0, ctx: {sel: [], did: true, open: []}}});
          log(st, p, `${fa.name} の【アクセル】をコストを支払わずに使用`); n++; }
        ctx.did = n > 0; break;
      }
      for (const u of ctx.sel) {
        const c = pl.hand.find(x => x.uid === u) || pl.trash.find(x => x.uid === u) || (s.fromOpen ? pl.deck.find(x => x.uid === u) : null); if (!c) continue;  // fromOpen：オープンしたデッキのカード（3期 輝竜シャイニング・ドラゴン系）。トラッシュのマジックも「手札にあるときと同様に」使える（2期 堕天使ミカファール）
        const tm = s.timing === "auto" ? (st.prompt && st.prompt.kind === "main" ? "main" : "flash") : s.timing;  // timing auto：いまのタイミングで（3期）
        const fa = face(c.no), mab = fa.abilities.find(a => a.kind === "magic" && a.timing.includes(tm));
        pl.hand = pl.hand.filter(x => x.uid !== u); pl.trash = pl.trash.filter(x => x.uid !== u); pl.deck = pl.deck.filter(x => x.uid !== u); ctx.open = (ctx.open || []).filter(x => x !== u); pl.trash.push(c);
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
      for (const u of uids) st.delayed.push({ev: s.ev, p, uid: u, free: !!s.free, once: !!s.once, dur: s.dur, steps: s.steps, byF: s.byF, no: A.no, side: A.side, text: s.text || "", srcUid: A.src, srcText: (abilityOf(A.no, A.side, A.ab) || A.inline || {}).text || "", srcKw: abKw(abilityOf(A.no, A.side, A.ab))});
      ctx.did = uids.length > 0; break;
    }
    case "movecore": {
      const pl = st.players[p], me = pl.field.find(x => x.uid === A.src), want = s.n === "num" ? (ctx.num || 0) : s.n;
      const soulBefore = pl.soul;
      const pairs = s.from === "sel" ? (ctx.sel || []).map(u => { try { const [who, z, c] = cardAt(st, u); return z === "field" ? [who, c] : null; } catch (e) { return null; } }).filter(Boolean) : tg();
      if (s.from === "reserve") { for (const [who, fc] of tg()) { if (who !== p || (fc.uid !== A.src && onlyOwnCoreFace(face(fc.no, fc.side)))) continue; const k = Math.min(want, pl.cores.reserve); pl.cores.reserve -= k; fc.cores += k + (k ? corePlus(st, p, fc) : 0); if (k) { log(st, p, `リザーブのコア${k}個を ${cnameFc(fc)} へ`); n++; } } ctx.did = n > 0; break; }
      for (const [who, fc] of pairs) {
        if (!me || who !== p) continue;
        const [from, to] = s.from === "sel" ? [fc, me] : [me, fc];
        if (to.uid !== A.src && onlyOwnCoreFace(face(to.no, to.side))) continue;  // onlyOwnCore
        if (want > 0) preLvW6(st, who, from);  // 9期 W6
        let k = Math.min(want, Math.max(0, from.cores - rmFloorW1(st, who, from, p).ns), rmMaxW1(st, who, from, p, false)); from.cores -= k;  // 9期 W1 rmFloorW1
        const soulToo = want > k && pl.soul === from.uid;  // ソウルコアもコア：ほかのコアが足りなければソウルコアも動かす（龍皇ジークフリードの【Re覚醒】）
        if (soulToo) { pl.soul = to.uid; k++; }
        to.cores += k + (k ? corePlus(st, p, to) : 0) - (soulToo ? 1 : 0); if (k) { log(st, p, `${cnameFc(from)} のコア${k}個を ${cnameFc(to)} へ${soulToo ? "（ソウルコア含む）" : ""}`); n++; }
      }
      const kab = abilityOf(A.no, A.side, A.ab) || A.inline || {}, kakuseiKw = s.from === "sel" && (/覚醒/.test(abKw(kab) || "") || (kab.kind === "activated" && /【[^】]*覚醒】/.test(face(A.no, A.side).effect || "")));  // 出来事 kakusei_soul／kakusei_vanish（7期）
      const gone = kakuseiKw ? pairs.filter(([who, c]) => who === p && c.cores <= 0 && pl.soul !== c.uid).map(([, c]) => c) : [];
      if (n) ruleProcess(st);
      if (kakuseiKw && n) {
        for (const c of gone) if (!pl.field.some(x => x.uid === c.uid)) fireEvent(st, "kakusei_vanish", {owner: p, card: c, by: p});
        if (me && soulBefore !== A.src && pl.soul === A.src) fireEvent(st, "kakusei_soul", {owner: p, card: me, by: p});
      }
      ctx.did = n > 0; break;
    }
    case "sdDone": {  // 部品 sdDone：【ソウルドライブ】の効果発揮後（出来事 soulDrive）
      fireEvent(st, "soulDrive", {owner: p, by: p}); break;
    }
    case "rsvAllTrash": {  // 部品 rsvAllTrash（W6）：who のリザーブのコアすべて（ソウルコアも）をトラッシュに置く
      const q0 = s.who === "me" ? p : other(p), pl0 = st.players[q0]; const k = pl0.cores.reserve, so = pl0.soul === "reserve";
      pl0.cores.trash += k; pl0.cores.reserve = 0; if (so) pl0.soul = "trash"; ctx.did = k + (so ? 1 : 0) > 0; if (ctx.did) log(st, q0, `リザーブのコアすべて（${k + (so ? 1 : 0)}個）をトラッシュへ`); break;
    }
    case "soulMark": { const so = st.players[other(p)].soul; ctx.soulU = st.players[other(p)].field.some(x => x.uid === so) ? so : null; break; }  // 部品 soulMark（W6 BSC20-X02）：相手のソウルコアが置かれているカードを覚える
    case "soulGone": { ruleProcess(st); const u = ctx.soulU; ctx.did = !!u && (ctx.sel || []).includes(u) && !st.players[other(p)].field.some(x => x.uid === u); break; }  // 部品 soulGone：覚えたカードがこの効果で消滅した
    case "selfToReserve": {  // 部品 selfToReserve（W6 BSC22-072）：このスピリットのコア num 個をリザーブへ。ctx.mult＝置いた数÷per
      const pl = st.players[p], me = pl.field.find(x => x.uid === A.src); let k = me ? Math.min(ctx.num || 0, totalCores(st, p, me)) : 0;
      if (me && k) { const nrm = Math.min(k, me.cores); me.cores -= nrm; pl.cores.reserve += nrm; if (k > nrm && pl.soul === me.uid) pl.soul = "reserve"; log(st, p, `このスピリットのコア${k}個をリザーブへ`); }
      ctx.mult = Math.floor(k / (s.per || 1)); ctx.did = k > 0; break;
    }
    case "qidouKill": {  // 部品 qidouKill（W6 BSC21-X01）：発動させたバーストで消滅/破壊した相手のスピリット1体につき、相手のライフのコア1個をリザーブへ
      const q0 = other(p), k = (s.before || []).filter(u => !st.players[q0].field.some(x => x.uid === u) && st.players[q0].trash.some(x => x.uid === u)).length;
      ctx.mult = k; ctx.did = k > 0; break;
    }
    case "openBoth": {  // 部品 openBoth（W6 P15-19）：相手→自分の順に、デッキの上1枚をオープン。スピリットなら（任意で）コストを支払わずに召喚、そうでなければデッキの下へ
      const who = [other(p), p];
      for (const q0 of who.slice().reverse()) st.windows.splice(1, 0, {player: q0, reason: `${face(A.no, A.side).name}：デッキの上から1枚オープン`, auto: {src: A.src, no: A.no, side: A.side, inline: {steps: [{op: "open", n: 1}, {op: "pick", f: {}, type: "spirit", n: 1, upto: true, to: "sel"}, {op: "summon", tgt: "sel", how: "召喚", free: true}, {op: "openBottom"}], text: "デッキの上から1枚オープンし、スピリットカードなら召喚できる"}, pc: 0, ctx: {sel: [], did: true, open: []}}});
      ctx.did = true; break;
    }
    case "openBottom": {  // 部品 openBottom（W6）：オープンしたままのカードをデッキの下へ
      const pl = st.players[p]; for (const u of ctx.open || []) { const i = pl.deck.findIndex(x => x.uid === u); if (i >= 0) pl.deck.push(pl.deck.splice(i, 1)[0]); } ctx.open = []; pl.peek = []; break;
    }
    case "soulmove": {  // 「自分のソウルコアをトラッシュに置く」「自分のフィールド/トラッシュのソウルコアを、このスピリットに置ける」
      const pl = st.players[p];
      if (s.to === "trash" && soulFreeFor(st, p, A)) { log(st, p, "ソウルコアをトラッシュに置いたものとして発揮する"); ctx.did = true; break; }  // W5 soulFree（BS34-060）
      if (s.to === "life" && s.from === "reserve") {  // 7期：リザーブのソウルコアを自分のライフに置く
        if (pl.soul === "reserve" && (st.noSealK || {})[p]) log(st, p, "相手の効果で、《封印》できない"); else if (pl.soul === "reserve") { pl.soul = "life"; log(st, p, "リザーブのソウルコアをライフへ"); n++; ruleProcess(st); fireEvent(st, "sealed", {owner: p, by: p}); }  // 部品 ev sealed：《封印》した（7期 BS38）
      } else
      if (s.from === "reserve" && s.to === "removed") {  // 8期 BS38-051：リザーブのソウルコアをゲームから除外する
        if (pl.soul === "reserve") { pl.soul = null; log(st, p, "リザーブのソウルコアをゲームから除外した"); n++; }
      } else
      if (s.from === "self" && s.to === "removed") {  // 7期 BS33【ソウルドライブ】：このアルティメットのソウルコアをゲームから除外する（ゲームから無くなる＝pl.soul を null に）
        if (pl.soul === A.src) { pl.soul = null; log(st, p, "ソウルコアをゲームから除外した"); n++; ruleProcess(st); }
      } else
      if (s.from === "sr" && (s.to === "trash" || s.to === "reserve")) {  // 7期：自分のスピリット/リザーブのソウルコアを（コストとして）置く
        if (pl.soul !== s.to && (pl.soul === "reserve" || pl.field.some(x => x.uid === pl.soul && isSpK(face(x.no, x.side).kind)))) { pl.soul = s.to; log(st, p, `ソウルコアを${s.to === "trash" ? "トラッシュ" : "リザーブ"}へ`); n++; ruleProcess(st); }
      } else
      if ((s.from === "reserve" || s.from === "sr") && s.to === "sel") {  // 7期：リザーブ（sr なら自分の場も）のソウルコアを、選んだ自分のカードに置く
        const fc = pl.field.find(x => x.uid === (ctx.sel || [])[0]); if (fc && fc.uid !== pl.soul && (pl.soul === "reserve" || (s.from === "sr" && pl.field.some(x => x.uid === pl.soul)))) { pl.soul = fc.uid; log(st, p, `ソウルコアを ${cnameFc(fc)} へ`); n++; ruleProcess(st); }
      } else
      if (s.from === "self" && s.to === "sel") {  // 7期：このカードのソウルコアを、選んだ自分のスピリットに置く
        const fc = pl.field.find(x => x.uid === (ctx.sel || [])[0]); if (fc && pl.soul === A.src && fc.uid !== A.src) { pl.soul = fc.uid; log(st, p, `ソウルコアを ${cnameFc(fc)} へ`); n++; ruleProcess(st); }
      } else
      if (s.from === "trash" && s.to === "self") {  // 7期：トラッシュのソウルコアをこのスピリットに置く
        if (pl.soul === "trash" && pl.field.some(x => x.uid === A.src)) { pl.soul = A.src; log(st, p, "トラッシュのソウルコアをこのスピリットへ"); n++; }
      } else
      if (s.from === "self" && (s.to === "trash" || s.to === "reserve")) {  // 7期：このスピリットにあるソウルコアを（コストとして）トラッシュ/リザーブへ
        if (pl.soul === A.src) { pl.soul = s.to; log(st, p, `ソウルコアを${s.to === "trash" ? "トラッシュ" : "リザーブ"}へ`); n++; ruleProcess(st); }
      } else
      if (s.to === "sel" && s.from === "trash") {  // 7期 BS35-074：トラッシュのソウルコアを指定したスピリットに置く
        const fc = pl.field.find(x => x.uid === (ctx.sel || [])[0]); if (fc && pl.soul === "trash") { pl.soul = fc.uid; log(st, p, `トラッシュのソウルコアを ${cnameFc(fc)} へ`); n++; ruleProcess(st); }
      } else
      if (s.from === "trash" && s.to === "reserve") {  // 7期 BS40-067：トラッシュのソウルコアを自分のリザーブに置く
        if (pl.soul === "trash") { pl.soul = "reserve"; log(st, p, "トラッシュのソウルコアをリザーブへ"); n++; }
      } else
      if (s.from === "life" && s.to === "sel") {  // 7期 BS39-003：ライフのソウルコアを、指定した自分のスピリットに置く
        const fc = pl.field.find(x => x.uid === (ctx.sel || [])[0]); if (fc && pl.soul === "life") { pl.soul = fc.uid; log(st, p, `ライフのソウルコアを ${cnameFc(fc)} へ`); n++; ruleProcess(st); }
      } else
      if (s.swap && s.from === "life") {  // 7期 BS39-034：ライフのソウルコアと、このスピリットのコア1個を入れ替える
        const me = pl.field.find(x => x.uid === A.src); if (me && pl.soul === "life" && me.cores >= 1) { me.cores -= 1; pl.cores.life += 1; pl.soul = me.uid; log(st, p, `ライフのソウルコアと ${cnameFc(me)} のコア1個を入れ替えた`); n++; ruleProcess(st); }
      } else
      if (s.to === "life") {  // 7期：「このスピリットの（系統：Xを持つ自分のスピリットの）ソウルコアを自分のライフに置ける」
        const host = pl.field.find(x => x.uid === pl.soul && (s.from === "self" ? x.uid === A.src : cardOk(st, p, x, face(x.no, x.side), s.f || {}, true)));
        if (host && (st.noSealK || {})[p]) log(st, p, "相手の効果で、《封印》できない"); else if (host) { pl.soul = "life"; log(st, p, `${cnameFc(host)} のソウルコアをライフへ`); n++; ruleProcess(st); fireEvent(st, "sealed", {owner: p, by: p}); }
      } else
      if (s.to === "trash" && s.from === "any" && s.f) { const host = pl.field.find(x => x.uid === pl.soul && cardOk(st, p, x, face(x.no, x.side), s.f, true)); if (host) { pl.soul = "trash"; log(st, p, `${cnameFc(host)} のソウルコアをトラッシュへ`); n++; ruleProcess(st); } }  // 7期：系統：Xを持つ自分のスピリットのソウルコア（BS31-055）
      else
      if (s.to === "trash") { if (pl.soul && pl.soul !== "trash" && pl.soul !== "life" && pl.soul !== "void") { pl.soul = "trash"; log(st, p, "ソウルコアをトラッシュへ"); n++; ruleProcess(st); } }
      else { const me = pl.field.find(x => x.uid === A.src); if (me && pl.soul && pl.soul !== me.uid && (pl.soul === "trash" || pl.field.some(x => x.uid === pl.soul))) { pl.soul = me.uid; log(st, p, `ソウルコアを ${cnameFc(me)} へ`); n++; ruleProcess(st); } }
      ctx.did = n > 0; break;
    }
    case "handall": {
      const hq = s.who === "op" ? other(p) : p;  // 部品 handall の who：op＝相手の手札すべて（「お互い、手札すべてを破棄する」は me と op を並べる）
      if (s.to === "trash" && noFxHand(st, hq, face(A.no, A.side).kind, true)) { log(st, hq, "効果で、手札を破棄できない"); ctx.did = false; break; }
      const pl = st.players[hq], ef = s.exceptEvoW7 ? (pl.field.find(x => x.uid === A.src) || {}).evoFromW7 : null, hand = pl.hand.filter(c => !ef || c.uid !== ef);  // exceptEvoW7（9期 W7 CB02-022）：【進化】で手札に戻る待機中のカードは除く（Q&A Q12926）
      if (s.to === "reveal") { log(st, p, "手札を見せた：" + (hand.map(c => face(c.no).name).join("・") || "なし")); ctx.sel = hand.map(c => c.uid); ctx.did = true; break; }
      if (s.reveal) log(st, p, "手札を見せた：" + (hand.map(c => face(c.no).name).join("・") || "なし"));
      for (const c of hand) moveCard(st, c.uid, s.to);
      log(st, hq, `手札すべて（${hand.length}枚）を${s.to === "trash" ? "破棄" : "デッキの下へ"}`); if (s.to === "trash" && hand.length) fx(st, "discard", hq, hand, {hand: true}); ctx.sel = hand.map(c => c.uid); ctx.did = hand.length > 0; break;
    }
    case "lifeToSelf": {  // 部品 lifeToSelf：自分のライフのコア n 個をこのスピリットに置く（ライフは0にしない。ライフが減ったことにならない：バーストは発動しない。7期 BS34-041）
      const pl = st.players[p], fc = pl.field.find(x => x.uid === (s.to === "sel" ? (ctx.sel || [])[0] : A.src)), k = s.n || 1;  // to sel（10期 W1）：選んだ自分のスピリットに置く
      if (fc && pl.cores.life > k) { pl.cores.life -= k; fc.cores += k; log(st, p, `ライフのコア${k}個を ${cnameFc(fc)} に置いた`); ctx.did = true; } else ctx.did = false;
      break;
    }
    case "soulSwapPay": {  // 部品 soulSwapPay：直前に払ったコストの1個を、リザーブのソウルコアで払ったことにする（トラッシュのソウルコアになる。7期 BSC22-094）
      const pl = st.players[p];
      if (pl.soul === "reserve" && pl.cores.trash > 0) { pl.cores.trash--; pl.cores.reserve++; pl.soul = "trash"; log(st, p, "ソウルコアで支払ったことにした（トラッシュへ）"); ctx.did = true; } else ctx.did = false;
      break;
    }
    case "borrowAtk": {  // 部品 borrowAtk：選んだスピリットの『アタック時』効果1つを、このスピリットの効果として発揮する（7期 BSC24-032。推定：複数あれば最初の1つ）
      const me = st.players[p].field.find(x => x.uid === A.src); let at = null; try { at = cardAt(st, (ctx.sel || [])[0]); } catch (e) {}
      ctx.did = false; if (!me || !at || at[1] !== "field") break;
      const lv = level(st, at[0], at[2]), ab = abilitiesOf(at[2], st, at[0]).find(a => a.kind === "trigger" && (a.trig || []).includes("attack") && lvOk(a, lv) && a.steps && !a.tenshou && !a.steps.some(t => t.op === "borrowAtk" || t.op === "note"));
      if (!ab) { log(st, p, `${cnameFc(at[2])} に使える『アタック時』効果が無い`); break; }
      queueAbility(st, p, me, Object.assign({}, ab, {granted: true, once: false, fromBrave: undefined}), "アタック時（借りた効果）"); flushPend(st); ctx.did = true; break;
    }
    case "asMagicEvent": {  // 部品 asMagicEvent：マジックカードとしても扱うスピリットカードを使ったので「マジックを使用した」を起こす（7期 BS32-X05）
      const hc = st.players[p].hand.find(x => x.uid === A.src); if (hc) fireEvent(st, "magic", {owner: p, face: face(hc.no, hc.side || "A"), by: p, flash: true, paid: true});
      break;
    }
    case "lifeguard": {  // 「自分のライフは〜のアタックでは減らない／それから1しか減らされない」
      st.lifeGuard = (st.lifeGuard || []).filter(g => g.turn === st.turn); st.lifeGuard.push({p, f: s.f || null, uids: s.tgt === "sel" ? ctx.sel.slice() : null, fx: !!s.fx, max: s.max || 0, turn: st.turn, bn: s.dur === "battle" ? battleNo(st) : null});
      log(st, p, s.max ? `このターン中、ライフはそれから${s.max}しか減らない` : "ライフは条件に合う相手のアタックでは減らない"); ctx.did = true; break;
    }
    case "soulto": {
      const pl = st.players[p], t = tg().find(([who]) => who === p);
      if (t && pl.soul === "trash") { pl.soul = t[1].uid; log(st, p, `ソウルコアを ${cnameFc(t[1])} へ`); n++; }
      ctx.did = n > 0; break;
    }
    case "life": {
      if (s.soul) { const lq = s.who === "me" ? p : q, pl = st.players[lq]; ctx.did = false; if (pl.soul === "life" && !(lq !== p && ruleFlags(st, lq, "lifeGuardFx").length)) { pl.soul = s.to; log(st, lq, `ライフのソウルコアを${s.to === "trash" ? "トラッシュ" : "リザーブ"}へ（効果）`); ctx.did = true; fireEvent(st, "life_lost", {owner: lq, by: p, n: 1}); ruleProcess(st); } break; }  // life の soul：ライフのソウルコアだけを置く（7期 BS39-XX03）
      const lq = s.who === "me" ? p : q, pl = st.players[lq]; let hit = Math.min((s.n === "num" ? (ctx.num || 0) : s.n) + (lq !== p ? lifeFxPlusW2(st, p, A) : 0), pl.cores.life);  // 部品 lifeFxPlusW2（BS42-CP01）  // n num：直前の num で選んだ数（「ライフのコアを好きなだけ」BS29-X08）
      if (hit && ruleFlags(st, lq, "lifeNoZero").some(r => r.v && (r.v.all || (r.v.fxKinds || []).includes(face(A.no, A.side).kind)) && lq !== p)) { const tot = pl.cores.life + (pl.soul === "life" ? 1 : 0); if (hit >= tot) { hit = Math.max(0, tot - 1); log(st, lq, "効果で、ライフは0にならない"); } }  // who me：自分のライフのコアを置く（2期 太陽石の神殿）
      if (hit && lq !== p) hit = lifeSaveNexus(st, lq, hit);
      if (hit && lq !== p && ruleFlags(st, lq, "lifeFloorT2").length) hit = Math.max(0, Math.min(hit, pl.cores.life + (pl.soul === "life" ? 1 : 0) - 1));  // 決まり lifeFloorT2：相手の効果で自分のライフは1以下にならない（10期 W2）
      if (hit && lq !== p) hit = kouLifeSaveK(st, lq, hit);  // 部品 kouLifeSave（9期 担当 K SD39-008）
      if (hit && lq !== p) hit = lifeSaveW1(st, lq, hit, false, A.src);  // 10期 W1
      if (hit && lq !== p) hit = lifeOpenGuard9W3(st, lq, hit);  // 9期 W3（BS43-086）
      if (hit && lq !== p) { const h = pl.hand.find(x => (face(x.no, x.side || "A").abilities || []).some(ab => (ab.steps || []).some(t => t.op === "flag" && ((t.k === "lifeSaveTemoto" && x.temoto) || t.k === "lifeSaveHandW4" || t.k === "lifeSaveTrashSummonT2" || (t.k === "lifeSaveSummonT2" && reserveAvail(pl) > (t.v || 1)))))); if (h) { const tk = (face(h.no, h.side || "A").abilities || []).flatMap(ab => ab.steps || []).find(t => /^lifeSave(TrashSummon|Summon)T2$/.test(t.k || "")); hit = 0; delete h.temoto; if (tk && tk.k === "lifeSaveSummonT2") { log(st, lq, `${face(h.no, h.side || "A").name} を召喚して、ライフは減らない（自動）`); } else { pl.hand = pl.hand.filter(x => x !== h); pl.trash.push(h); log(st, lq, `手札の ${face(h.no, h.side || "A").name} を破棄して、ライフは減らない（自動）`); fx(st, "move", lq, [h], {from: "hand", to: "trash"}); } if (tk) (st.pend = st.pend || []).push({player: lq, reason: `${face(h.no, h.side || "A").name}：召喚`, auto: {src: h.uid, no: h.no, side: h.side || "A", inline: {steps: [{op: "may", what: "このカードをコスト" + (tk.v || 1) + "を支払って召喚する"}, {op: "selSrc"}, {op: "summon", tgt: "sel", how: "召喚", fixCost: tk.v || 1}], text: "ライフは減らない：召喚"}, pc: 0, ctx: {sel: [h.uid], open: []}}}); } }  // 部品 lifeSaveTemoto（7期 BS37-049）：相手の効果でライフが減るとき、手元のこのカードを破棄して減らさない。使えるときは自動で使う（近似）
      if (hit && lq !== p) for (const r of ruleFlags(st, lq, "lifeFxCap")) if (hit > (r.v || 1) && (r.kinds || []).includes(A.inline ? "spirit" : face(A.no, A.side).kind)) { hit = r.v || 1; log(st, lq, `効果で、ライフは${hit}しか減らない`); }  // 部品 lifeFxCap：相手の（kinds の）効果ではライフは v しか減らない（6期 SD20-011。推定：1回の効果ごとに）
      if (hit && lq !== p && (st.lifeGuard || []).some(g => g.turn === st.turn && g.p === lq && g.fx && g.uids && g.uids.includes(A.src))) { hit = 0; log(st, lq, "指定されたスピリットの効果では、ライフは減らされない"); }  // lifeguard の fx（5期 BS19-106）：指定したスピリットの効果でも減らない
      if (hit && lifeMillPayUse(st, lq, p)) hit = 0;  // 部品 lifeMillPay
      if (hit && lq !== p && ruleFlags(st, lq, "lifeGuardFx").some(r => (r.kinds || ["spirit"]).includes(A.inline ? "spirit" : face(A.no, A.side).kind) && (!r.f || (() => { try { const at = cardAt(st, A.src); return !!at && at[1] === "field" && cardOk(st, at[0], at[2], face(at[2].no, at[2].side), r.f); } catch (e) { return false; } })()))) { hit = 0; log(st, lq, "効果で、ライフは減らされない"); }  // 部品 lifeGuardFx：相手の（kinds の）効果ではライフは減らされない（3期 ムーンショウウオ）
      const to2 = s.to === "reserve" && ruleFlags(st, lq, "lifeLostToVoid").length ? "void" : s.to === "reserve" && ((lq !== p && rsvTrashW2(st, lq, p, A)) || ruleFlags(st, lq, "lifeLostToTrashW5").length) ? "trash" : s.to;  // 部品 lifeLostToTrashW5（9期 W5 SD42-011）  // 部品 lifeLostToVoid：ライフが減るとき、リザーブではなくボイドへ（7期 BS35-073）
      pl.cores.life -= hit; if (to2 !== "void") pl.cores[to2] += hit;
      log(st, lq, `ライフ -${hit}（効果。残り ${pl.cores.life + (pl.soul === "life" ? 1 : 0)}）`); ctx.did = hit > 0;
      if (hit) { if (s.noBurst) st.tmpNoBurstOwn = lq; try { fireEvent(st, "life_lost", {owner: lq, by: p, n: hit}); } finally { if (s.noBurst) delete st.tmpNoBurstOwn; } }
      break;
    }
    case "underHand": {  // 部品 underHand（5期 BS19-X02）：選んだ自分の手札を裏向きでこのスピリットの下に置く（フィールドを離れるとき破棄）
      const pl = st.players[p], me = pl.field.find(x => x.uid === A.src); ctx.did = false;
      if (me) for (const u of ctx.sel || []) { const c = pl.hand.find(x => x.uid === u); if (!c) continue; pl.hand = pl.hand.filter(x => x !== c); (me.under = me.under || []).push(c); n++; }
      if (n) log(st, p, `${cnameFc(me)} の下に、手札${n}枚を裏向きで置いた`); ctx.did = n > 0; break;
    }
    case "mirageDiscard": {  // 部品 mirageDiscard（7期〜）：自分のセットしているミラージュ（colors のどれかの色）1つを破棄する（コスト。無ければ did=false）
      const pl = st.players[p], m = pl.mirage;
      if (m && s.colors.some(x => (face(m.no, m.side || "A").attributes || "").includes(x))) { pl.mirage = null; pl.trash.push(m); log(st, p, `ミラージュ ${face(m.no, m.side || "A").name} を破棄した`); fx(st, "discard", p, [m]); ctx.did = true; } else ctx.did = false;
      break;
    }
    case "godPay": {  // 部品 godPay（【神技】【転神】【契約技】のコスト）：このネクサスのコアn個をボイドに置く（足りなければ ctx.did を偽に）
      const fc = st.players[p].field.find(x => x.uid === A.src); let k = godPayW1(st, p, fc, s.n || 0);
      if (fc && godSealEarlyOn(st, p, fc)) { k = 1e9; log(st, p, `${cnameFc(fc)} は相手の効果で【神技】を発揮できない`); }  // 先行実装 LM19-02
      if (fc && hasState(st, p, fc, "godCostT2") && st.step === "attack" && (st.used || {})[fc.uid + "#godcost"] !== st.turn) { (st.used = st.used || {})[fc.uid + "#godcost"] = st.turn; k = 1; }  // 状態 godCostT2（10期 W2 BS47-X07）：アタックステップ中ターンに1回、【神技】のコストを1にする
      if (fc && fc.cores >= k) { fc.cores -= k; log(st, p, `${cnameFc(fc)} のコア${k}個をボイドに置いた`); ctx.did = true; fireEvent(st, "god_used", {owner: p, by: p, card: fc, srcUid: A.src}); } else { ctx.did = false; A.pc = 1e9; }  // 出来事 god_used：【神技】を発揮した（10期の別担当）
      break;
    }
    case "godShiftT2": {  // 10期 W2 部品 godShiftT2：このネクサスのコア num 個を、選んだ創界神ネクサス（sel[0]）に移す（BSC32-011）
      const pl = st.players[p], me = pl.field.find(x => x.uid === A.src), to = pl.field.find(x => x.uid === (ctx.sel || [])[0]), k = Math.min(ctx.num || 0, me ? me.cores : 0); ctx.did = false;
      if (me && to && me !== to && k > 0) { me.cores -= k; to.cores += k; log(st, p, `${cnameFc(me)} のコア${k}個を ${cnameFc(to)} へ`); ctx.did = true; } break;
    }
    case "countOpTrashT2": { ctx.mult = st.players[other(p)].trash.filter(c => face(c.no).kind === "spirit").length; break; }  // 10期 W2：相手のトラッシュのスピリットカードの枚数
    case "refreshKeepT2": (st.refreshKeepT2 = st.refreshKeepT2 || {})[other(p)] = s.n; ctx.did = true; log(st, p, `相手は次のリフレッシュステップで、トラッシュのコア${s.n}個をリザーブに戻せない`); break;
    case "countBurstCostT2": { ctx.mult = burstCostOf(st, p); ctx.did = ctx.mult > 0; break; }  // 10期 W2：このバースト発動時のカードのコスト
    case "numMultT2": ctx.mult = ctx.num || 0; ctx.did = ctx.mult > 0; break;  // 10期 W2 部品 numMultT2：直前の num の数を ctx.mult に
    case "fieldToTemotoT2": {  // 10期 W2 部品 fieldToTemotoT2：選んだ場のスピリット/アルティメットを持ち主の手元に置く（手札に戻したうえで手元扱い。推定）
      ctx.did = false; for (const u of ctx.sel || []) { let at; try { at = cardAt(st, u); } catch (e) { continue; } const q2 = at[0]; if (at[1] !== "field") continue; const c = at[2]; leaveField(st, q2, u, "hand"); const h = st.players[q2].hand.find(x => x.uid === u); if (h) { h.temoto = true; (st.players[q2].revealed = st.players[q2].revealed || []).push(u); ctx.did = true; log(st, q2, `${cnameFc(c)} を手元に置いた`); } } break;
    }
    case "openToTemotoT2": {  // 10期 W2 部品 openToTemotoT2：オープンしたカードのうち f に合うものを、手元が max 枚になるまで手元に置く（BS47-048）
      const pl = st.players[p]; let k = pl.hand.filter(c => c.temoto).length; ctx.did = false;
      for (const u of (ctx.open || []).slice()) { if (k >= s.max) break; const c = pl.deck.find(x => x.uid === u); if (!c || !cardOk(st, p, null, face(c.no, c.side || "A"), s.f || {}, true)) continue;
        pl.deck = pl.deck.filter(x => x !== c); c.temoto = true; pl.hand.push(c); (pl.revealed = pl.revealed || []).push(c.uid); ctx.open = ctx.open.filter(x => x !== u); pl.peek = ctx.open.slice(); k++; log(st, p, `${face(c.no).name} をオープンして手元に置いた`); ctx.did = true; }
      break;
    }
    case "immuneT2": {  // 10期 W2 部品 immuneT2：このスピリットは until（myEnd＝次の自分のエンドステップ／myStart＝次の自分のスタートステップ／opStart）まで相手の効果を受けない
      const me = st.players[p].field.find(x => x.uid === (s.tgt === "sel" ? (ctx.sel || [])[0] : A.src)); ctx.did = false; if (!me) break;
      const r = {k: "armor", tgt: "all", who: "me", f: {uids: [me.uid]}, v: "赤紫緑白黄青"}; if (s.k) Object.assign(r, {k: s.k, v: s.v});
      (st.untilW1 = st.untilW1 || []).push({until: s.until, p, r, src: A.src, no: A.no, side: A.side, text: "相手の効果を受けない"});
      (st.turnRules = (st.turnRules || []).filter(x => x.turn === st.turn)).push(Object.assign({}, r, {p, turn: st.turn, src: A.src, no: A.no, side: A.side})); log(st, p, `${cnameFc(me)}：相手の効果を受けない`); ctx.did = true; break;
    }
    case "godTakeT2": {  // 10期 W2 部品 godTakeT2：選んだ創界神ネクサス（sel[0]）のコア n 個（"num"＝直前の num）を to（void 既定／self このスピリット／trash）へ。ctx.mult＝個数（「置いたコア1個につき」）
      const k = s.n === "num" ? ctx.num || 0 : s.n || 1, pl = st.players[p], u = (ctx.sel || [])[0], fc = pl.field.find(x => x.uid === u);
      ctx.did = false; ctx.mult = 0; if (!fc || k < 1 || fc.cores < k) break;
      const me = s.to === "self" ? pl.field.find(x => x.uid === A.src) : null; if (s.to === "self" && !me) break;
      fc.cores -= k; if (me) me.cores += k; else if (s.to === "trash") pl.cores.trash += k;
      log(st, p, `${cnameFc(fc)} のコア${k}個を${me ? cnameFc(me) + " に置いた" : s.to === "trash" ? "トラッシュに置いた" : "ボイドに置いた"}`); ctx.did = true; ctx.mult = k; break;
    }
    case "godFireT2": {  // 10期 W2 部品 godFireT2：「その創界神ネクサスのLv1・Lv2【神技】を、コアをボイドに置いたものとしてただちに発揮する」。選んだ創界神（sel[0]）の godPay の起動効果を、コストの godPay を除いて発揮する
      const fc = st.players[p].field.find(x => x.uid === (ctx.sel || [])[0]); ctx.did = false; if (!fc) break;
      const lv = level(st, p, fc), ab = face(fc.no, fc.side || "A").abilities.find(a => a.godPay != null && a.steps && (!a.lv || a.lv.includes(lv)));
      if (!ab) { log(st, p, `${cnameFc(fc)}：発揮できる【神技】が無い`); break; }
      queueAbility(st, p, fc, Object.assign({}, ab, {kind: "trigger", granted: true, once: false, pre: null, steps: ab.steps.filter(t => t.op !== "godPay")}), "神技");
      st.windows.splice(1, 0, ...(st.pend || [])); st.pend = []; ctx.did = true; fireEvent(st, "god_used", {owner: p, by: p, card: fc, srcUid: A.src}); break;
    }
    case "godCore": {  // 部品 godCore（《神託》）：ボイドからコアn個をこの創界神ネクサスの上に置く
      const fc = st.players[p].field.find(x => x.uid === A.src), k = s.n || 1;
      if (fc && noGodCoreT2(st)) { log(st, p, "効果で、創界神ネクサスにコアを置けない"); ctx.did = false; break; }
      if (fc) { fc.cores += k; log(st, p, `《神託》${cnameFc(fc)} の上にボイドからコア${k}個を置いた（コア${fc.cores}個）`); ctx.did = true; fireEvent(st, "void_core", {owner: p, n: k, srcColor: "", srcKind: "oracle", srcUid: A.src, by: p, adds: [{who: p, n: k}]}); } else ctx.did = false;  // 出来事 void_core（《神託》も。7期 BS44-039）
      break;
    }
    case "oracleMill": {  // 部品 oracleMill（《神託》の配置時）：デッキの上から3枚をトラッシュに置き、神託条件の対象カード1枚につきコア1個を置く
      const pl = st.players[p], fc = pl.field.find(x => x.uid === A.src), ab = fc && face(fc.no, fc.side).abilities.find(x => x.oracle);
      if (!fc || !ab) { ctx.did = false; break; }
      const skW1 = ruleFlags(st, p, "oracleSkipW1").find(r => cardOk(st, p, fc, face(fc.no, fc.side || "A"), r.f || {}, true));  // 10期 W1 oracleSkipW1：トラッシュに置かないことで、かわりにコアv個（推定：得なので自動。BS45-088）
      if (skW1) { fc.cores += skW1.v || 2; log(st, p, `《神託》トラッシュに置かないことで、${cnameFc(fc)} にコア${skW1.v || 2}個を置いた`); ctx.did = true; break; }
      const got = pl.deck.splice(0, 3); pl.trash.push(...got); if (got.length) fx(st, "mill", p, got);
      const otk = face(fc.no, fc.side).abilities.flatMap(a => a.steps || []).find(t => t.k === "oracleTakeT2"), lvo = level(st, p, fc);  // 部品 oracleTakeT2（10期 W2 BS47-10thX02）：《神託》でトラッシュに置いた f のカードを手札に加える
      if (otk && (!otk.lv || otk.lv.includes(lvo))) for (const c of got) if (cardOk(st, p, null, face(c.no, c.side || "A"), otk.f || {}, true)) queueT2.push(c);
      const k = noGodCoreT2(st) ? 0 : got.filter(c => oracleHit(st, p, ab, c)).length; fc.cores += k;
      for (const c of queueT2.splice(0)) if (pl.trash.includes(c)) { pl.trash = pl.trash.filter(x => x !== c); pl.hand.push(c); log(st, p, `《神託》${face(c.no).name} を手札に加えた`); }
      log(st, p, `《神託》デッキの上から${got.length}枚をトラッシュへ。対象${k}枚 → ${cnameFc(fc)} にコア${k}個（コア${fc.cores}個）`); ctx.did = true;
      for (const c of got) if (pl.trash.includes(c)) fireEvent(st, "milled_own", {owner: p, card: c, by: p, srcName: face(fc.no, fc.side).name, srcColor: face(fc.no, fc.side).attributes, oracle: true, srcNo: fc.no, srcSide: fc.side || "A"}); millFireW1(st, p, got, p);  // 出来事 milled_own：自分の効果でデッキからトラッシュに置かれた（7期 BS50-001）
      break;
    }
    case "cnt": {  // 部品 cnt（7期〜）：カウント±d（ボイドからカウントエリアへコアを置く／ボイドへ戻す。0未満にはならない）。who op＝相手のカウント
      const q = s.who === "op" ? other(p) : p, pl = st.players[q], n0 = pl.count || 0;
      pl.count = Math.max(0, n0 + (s.d || 0)); if (pl.count !== n0) { log(st, q, `カウント ${n0} → ${pl.count}`); if (pl.count > n0) { fireEvent(st, "count_up", {owner: q, by: p, n: pl.count - n0}); burstOnCount(st, q); } } ctx.did = pl.count !== n0; break;
    }
    case "kouPick": {  // 部品 kouPick：このスピリットの煌臨元カード1枚（古い方）をトラッシュ経由で選ぶ（次の summon の対象）。なければ ctx.did を偽に
      const pl = st.players[p], fc = pl.field.find(x => x.uid === A.src);
      const ki = fc ? (fc.kou || []).findIndex(k => !s.f || cardOk(st, p, null, face(k.no, k.side || "A"), s.f, true)) : -1;  // f：その条件の煌臨元カード（7期 BS41-011）
      if (ki >= 0) { const k = fc.kou.splice(ki, 1)[0]; pl.trash.push(k); ctx.sel = [k.uid]; ctx.kouTmp = {uid: k.uid, host: fc.uid}; } else { ctx.sel = []; ctx.did = false; }
      break;
    }
    case "kouBack": {  // 部品 kouBack：召喚されなかった煌臨元カードを煌臨元に戻す
      const t = ctx.kouTmp; delete ctx.kouTmp; if (!t) break;
      const pl = st.players[p], i = pl.trash.findIndex(x => x.uid === t.uid), fc = pl.field.find(x => x.uid === t.host);
      if (i >= 0) { const c = pl.trash.splice(i, 1)[0]; if (fc) fc.kou.unshift(c); else pl.trash.push(c); }
      break;
    }
    case "kouDiscard": {  // 部品 kouDiscard（7期〜）：このスピリットの煌臨元カード n 枚を破棄する（古い方から・推定。足りなければ did=false）。破棄した数を ctx.mult に
      const fc = st.players[p].field.find(x => x.uid === A.src), k = s.n || 1;
      if (s.f) { const idx = fc ? (fc.kou || []).findIndex(c => cardOk(st, p, null, face(c.no, c.side || "A"), s.f, true)) : -1; if (idx >= 0) { const got = fc.kou.splice(idx, 1); st.players[p].trash.push(...got); log(st, p, `${cnameFc(fc)} の煌臨元カード ${face(got[0].no, got[0].side || "A").name} を破棄した`); fx(st, "discard", p, got); ctx.did = true; ctx.mult = 1; } else ctx.did = false; break; }  // f 付き（10期 W3 CB06-068）
      if (fc && (fc.kou || []).length >= k) { const got = fc.kou.splice(0, k); st.players[p].trash.push(...got); log(st, p, `${cnameFc(fc)} の煌臨元カード${k}枚を破棄した`); fx(st, "discard", p, got); ctx.did = true; ctx.mult = k; } else ctx.did = false;
      break;
    }
    case "bpCmpMark": {  // 部品 bpCmpMark（6期 BS26-081）：バトルしている自分のカードが BP を比べるとき、選んだカードのBPを使う
      const b = st.battle, u = (ctx.sel || [])[0], me = b && st.players[p].field.find(x => x.uid === b.attacker || x.uid === b.blocker);
      if (!me || !u) { ctx.did = false; break; }
      (me.fx = me.fx || []).push({k: "bpCmpOf", v: u, dur: "battle", by: p}); log(st, p, `${cnameFc(me)} のかわりに、指定したアルティメットのBPを比べる`); ctx.did = true; break;
    }
    case "markCores": { const me = st.players[p].field.find(x => x.uid === A.src); ctx.coreMark = me ? totalCores(st, p, me) : 0; ctx.did = true; break; }  // 部品 markCores：このカードのコア数を控える（条件 self_cores_up）
    case "underSelf": {  // 部品 underSelf：自分のデッキの上から n 枚を裏向きでこのカードの下に置く（6期 BS25-069。フィールドを離れるとき破棄される）
      const fc = st.players[p].field.find(x => x.uid === A.src), got = fc ? st.players[p].deck.splice(0, s.n || 1) : [];
      if (got.length) { (fc.under = fc.under || []).push(...got); log(st, p, `${cnameFc(fc)} の下に、デッキの上から${got.length}枚を裏向きで置いた`); }
      ctx.did = got.length > 0; break;
    }
    case "tcPay": {  // 部品 tcPay（6期）：手札のこのマジックを【トリガーカウンター】で使う。コストを払ってトラッシュへ（決まり tcMagicFree なら払わない）
      const pl = st.players[p], h = pl.hand.find(x => x.uid === A.src); if (!h) { ctx.did = false; break; }
      const cost = ruleFlags(st, p, "tcMagicFree").length ? 0 : payCost(st, p, h.no, h.side || "A")[0];
      if (reserveAvail(pl) < cost) { log(st, p, `${face(h.no, h.side || "A").name}：コストをリザーブから払えない`); ctx.did = false; break; }
      if (cost) payFromReserve(st, p, cost);
      moveCard(st, h.uid, "trash", p); if (!st.magicUsed || st.magicUsed.turn !== st.turn) st.magicUsed = {turn: st.turn}; (st.magicUsed[p] = st.magicUsed[p] || []).push(h.no);
      log(st, p, `【トリガーカウンター】${face(h.no, h.side || "A").name} を使用（コスト${cost}）`); fx(st, "magic", p, [h], magicText(st, face(h.no, h.side || "A"))); ctx.did = true; break;
    }
    case "underMoveKill": {  // 部品 underMoveKill（6期 BS27-078）：控えたスピリット（sel0）を破壊し、下のカードをすべて選んだスピリット（sel）の下に置く
      const get = u => { try { const at = cardAt(st, u); return at[1] === "field" ? at : null; } catch (e) { return null; } };
      const v = get((ctx.sel0 || [])[0]), d = get((ctx.sel || [])[0]); if (!v) { ctx.did = false; break; }
      const und = (v[2].under || []).slice(); v[2].under = [];
      if (d && d[2] !== v[2] && und.length) { (d[2].under = d[2].under || []).push(...und); log(st, p, `${cnameFc(v[2])} の下のカード${und.length}枚を ${cnameFc(d[2])} の下に置いた`); } else v[2].under = und;
      ctx.did = destroyCard(st, p, v[2].uid); break;
    }
    case "redistApply": {  // 部品 redistApply（6期 BS28-080）：選んだ2体のコアの合計を、1体目に num 個・残りを2体目に置き直す
      const two = (ctx.sel || []).map(u => { try { const at = cardAt(st, u); return at[1] === "field" ? at : null; } catch (e) { return null; } }).filter(Boolean);
      if (two.length < 2 || !ctx.num) { ctx.did = false; break; }
      const [a, b] = two, tot = (a[2].cores || 0) + (b[2].cores || 0), k = Math.min(ctx.num, tot - 1); a[2].cores = k; b[2].cores = tot - k;
      log(st, p, `${cnameFc(a[2])} のコアを${k}個、${cnameFc(b[2])} のコアを${tot - k}個にした`); ruleProcess(st); ctx.did = true; break;
    }
    case "braveSplit": {  // 部品 braveSplit（6期 BSC18-041・045）：選んだ合体スピリットのブレイヴを分離する（one：1つだけ）。コアはリザーブから Lv1 分（自動）
      let k = 0; for (const u of ctx.sel || []) { let at; try { at = cardAt(st, u); } catch (e) { continue; } const fc = at[1] === "field" ? at[2] : null; while (fc && fc.brv) { splitBrave(st, at[0], fc, null, false); k++; if (s.one) break; } }
      ctx.did = k > 0; ruleProcess(st); break;
    }
    case "openDuel": {  // 部品 openDuel（6期 BS29-081）：お互いデッキの上を1枚オープンしてデッキの下に戻す。自分のコストが相手以上なら成立
      const pl = st.players[p], op = st.players[other(p)], a = pl.deck[0], b = op.deck[0]; if (!a || !b) { ctx.did = false; break; }
      const ca = face(a.no).cost || 0, cb = face(b.no).cost || 0; log(st, p, `オープン：自分 ${face(a.no).name}（コスト${ca}） 対 相手 ${face(b.no).name}（コスト${cb}）`);
      fx(st, "open", p, [a]); fx(st, "open", other(p), [b]); pl.deck.push(pl.deck.shift()); op.deck.push(op.deck.shift()); ctx.did = ca >= cb; break;
    }
    case "burstPeekColor": {  // 部品 burstPeekColor（6期 BS29-082）：相手のバーストを見て、その色を控える（あとの破壊はその色以外）
      const b = st.players[other(p)].burst; if (!b) { ctx.did = false; break; }
      ctx.exColor = face(b.no, b.side || "A").attributes || ""; log(st, p, `相手のバースト ${face(b.no, b.side || "A").name} をオープン`); fx(st, "open", other(p), [b]); ctx.did = true; break;
    }
    case "trashToDeck": {  // 部品 trashToDeck（6期 BS30-074）：選んだトラッシュのカードをデッキの上／下へ
      const pl = st.players[p]; let k = 0; for (const u of ctx.sel || []) { const c = pl.trash.find(x => x.uid === u); if (!c) continue; pl.trash = pl.trash.filter(x => x !== c); if (s.to === "top") pl.deck.unshift(c); else pl.deck.push(c); k++; }
      if (k) log(st, p, `トラッシュのカード${k}枚をデッキの${s.to === "top" ? "上" : "下"}に戻した`); ctx.did = k > 0; break;
    }
    case "discardAlt": {  // 部品 discardAlt（6期 BSC15-X01）：選んだ手札から「アルティメット1枚」か「f に合うスピリットカード2枚」を破棄する
      const pl = st.players[p], got = (ctx.sel || []).map(u => pl.hand.find(x => x.uid === u)).filter(Boolean);
      const u1 = got.find(c => face(c.no, c.side || "A").kind === "ultimate"), two = got.filter(c => cardOk(st, p, null, face(c.no, c.side || "A"), s.f || {}, true) && face(c.no, c.side || "A").kind === "spirit").slice(0, 2);
      const use = u1 ? [u1.uid] : two.length === 2 ? two.map(c => c.uid) : null;
      if (!use) { ctx.did = false; break; }
      handMove(st, p, use, "trash"); ctx.did = true; break;
    }
    case "guardKill": {  // 部品 guardKill（6期 BS29-078）：このバトル中、相手の合体していないカードのアタックで自分のライフが減ったら、そのカードを破壊する（もう減っていれば今）
      const b = st.battle; if (!b) { ctx.did = false; break; }
      if (b.lifeHit) { const at = st.players[other(p)].field.find(x => x.uid === b.attacker); if (at && !at.brv) destroyCard(st, p, at.uid); } else b.guardKill = p;
      ctx.did = true; break;
    }
    case "borrowUtrig": {  // 部品 borrowUtrig（6期 BS30-058）：選んだアルティメットの Uトリガーを、このカードの Uトリガーとして発揮する
      const me = st.players[p].field.find(x => x.uid === A.src); let at; try { at = cardAt(st, (ctx.sel || [])[0]); } catch (e) { at = null; }
      const ab = me && at && at[1] === "field" && face(at[2].no, at[2].side || "A").abilities.find(a => a.steps && a.steps.some(t => t.op === "utrig") && lvOk(a, level(st, at[0], at[2])));
      if (!ab) { ctx.did = false; break; }
      queueAbility(st, p, me, Object.assign({}, ab, {once: false, lv: null, granted: true}), "借りたUトリガー"); st.windows.splice(1, 0, ...st.pend); st.pend = []; ctx.did = true; break;
    }
    case "endExtra": {  // 部品 endExtra（6期 BS29-X07）：このターンの終わりに、アルティメット n 体を回復して、アタックステップとエンドステップをもう一度行う
      st.extraAtk = {p, turn: st.turn, n: s.n || 3}; log(st, p, "このターン終了時、アルティメットを回復して、アタックステップとエンドステップをもう一度行う"); ctx.did = true; break;
    }
    case "bunMerge": {  // 部品 bunMerge（6期 BS25-023）：バトルしている分身スピリットに回復状態の分身スピリット1体を重ね、このバトルの間コスト6/BP20000/緑緑の1体として扱う
      const pl = st.players[p], fc = pl.field.find(x => x.uid === ctx.ev), o = fc && !fc.merged && pl.field.find(x => x !== fc && x.no === BUNSHIN_NO && x.state === "up");
      if (!o || !st.battle) { ctx.did = false; break; }
      pl.field.splice(pl.field.indexOf(o), 1); fc.merged = o;
      (fc.fx = fc.fx || []).push({k: "costSet", v: 6, dur: "battle", by: p}, {k: "symSet", v: ["緑", "緑"], dur: "battle", by: p}, {k: "bpSet", v: 20000, dur: "battle", by: p});
      log(st, p, "分身スピリット2体を重ねて、このバトルの間、コスト6/BP20000/緑緑の1体にした"); ctx.did = true; break;
    }
    case "underDiscard": {  // 部品 underDiscard（5期 BS19-X02）：このスピリットの下のカード n 枚を破棄する（できなければ ctx.did を偽に）
      const pl = st.players[p], me = pl.field.find(x => x.uid === A.src), k = Math.min(s.n || 1, me && me.under ? me.under.length : 0);
      if (k) { pl.trash.push(...me.under.splice(0, k)); log(st, p, `${cnameFc(me)} の下のカード${k}枚を破棄した`); } ctx.did = k > 0; break;
    }
    case "lifeToSpirit": {  // 部品 lifeToSpirit（5期 BS21-082）：自分のライフのコア n 個を、対象（self）のスピリットに置く
      const pl = st.players[p];
      for (const [who, fc] of tg()) { if (who !== p) continue; const k = Math.min(s.n || 1, pl.cores.life); if (!k) continue; pl.cores.life -= k; fc.cores += k; log(st, p, `ライフのコア${k}個を ${cnameFc(fc)} に置いた`); n++; fireEvent(st, "life_lost", {owner: p, by: p, n: k}); }
      ctx.did = n > 0; break;
    }
    case "xu": break;
    case "under": {  // 部品 under（6期）
      const dokuExtra = () => { if (A.inline || (abilityOf(A.no, A.side, A.ab) || {}).kw !== "毒刃") return 0; const me = st.players[p].field.find(x => x.uid === A.src); return me ? stateVal(st, p, me, "dokuPlus") : 0; };  // 部品 dokuPlus：【毒刃】で置くカードの枚数を+N（6期 BS27-062）
      // under：相手のデッキの上から n 枚を裏向きで、選んだスピリットの下に置く
      for (const [who, fc] of tg()) { const pl = st.players[who], got = pl.deck.splice(0, (s.n || 1) + dokuExtra()); if (!got.length) continue; (fc.under = fc.under || []).push(...got); log(st, p, `${cnameFc(fc)} の下に、デッキの上から${got.length}枚を裏向きで置いた`); n += got.length; fireEvent(st, "under_placed", {owner: who, card: fc, by: p}); }  // under_placed：6期 BS29-067
      ctx.did = n > 0; break;
    }  // body が広げるので残らない
    case "bunshin": {  // 部品 bunshin（5期【分身：N】）：デッキの上から n 枚までを裏向きでフィールドに置き（下のカードとして持つ）、リザーブのコア1個以上を置くことで、ゲーム終了時まで「分身スピリット」（コスト0/系統：分身/Lv1 BP3000/緑）にする。コアは1枚につき1個（足りなければ置けた分だけ）
      const pl = st.players[p], fromVoid = ruleFlags(st, p, "bunshinVoid").length > 0, k = Math.min(s.n || 1, pl.deck.length, fromVoid ? 99 : pl.cores.reserve); ctx.did = false;  // 部品 bunshinVoid（6期 BS24-089）：リザーブのかわりにボイドからコアを置く（いつも使う：推定）
      for (let i = 0; i < k; i++) { const top = pl.deck.shift(), fc = {uid: newUid(st), no: BUNSHIN_NO, side: "A", state: "up", cores: 1, bp_mod: 0, owner: p, bunshin: true, bunCard: top}; if (!fromVoid) pl.cores.reserve--; pl.field.push(fc);
        log(st, p, `（自動）デッキの上から1枚を裏向きで置き、コア1個を置いて分身スピリットにした`); ctx.did = true; fireEvent(st, "bunshin", {owner: p, card: fc, by: p}); }
      break;
    }
    case "underDiscard": {  // 部品 underDiscard（5期）：このスピリットの下のカード n 枚を破棄する（コスト「下のカード1枚を破棄することで」。足りなければ did=false）
      const fc = st.players[p].field.find(x => x.uid === A.src), k = s.n || 1;
      if (fc && (fc.under || []).length >= k) { const got = fc.under.splice(0, k); st.players[p].trash.push(...got); log(st, p, `${cnameFc(fc)} の下のカード${k}枚を破棄した`); ctx.did = true; } else ctx.did = false;
      break;
    }
    case "uTrTo": {  // 部品 uTrTo（6期）：Uトリガーでトラッシュに置かれたそれらのカードを手札に加える／コストを支払わずに召喚する（「Uトリガー後」はヒット効果の前に処理：推定）
      const pl = st.players[p], us = (ctx.uTr || []).filter(u => pl.trash.some(x => x.uid === u));
      if (!us.length) { ctx.did = false; break; }
      if (s.to === "hand") { for (const u of us) { const i = pl.trash.findIndex(x => x.uid === u), c = pl.trash.splice(i, 1)[0]; pl.hand.push(c); log(st, p, `${face(c.no).name} を手札に加えた`); } ctx.did = true; }
      else { ctx.sel = us; ctx.did = true; }  // to:"sel"：あとの summon ステップが召喚する
      break;
    }
    case "uguardIt": {  // 部品 uguardIt（6期【トリガーカウンター】「ガードとする」）：この効果を誘発させた相手の Uトリガーをガードにする（ヒット効果は発揮されない）
      const W = st.windows.find(w => w.auto && w.auto.src === A.ctx.evSrc && w.auto.ctx.uDone);
      if (W && W.auto.ctx.uhit > 0) { W.auto.ctx.uhit = 0; W.auto.ctx.uHits = []; W.auto.ctx.did = false; log(st, p, "相手の Uトリガーをガードとした"); fx(st, "uguard", p, [], {name: face(A.no, A.side).name}); ctx.did = true; ctx.guarded = true; } else ctx.did = false;
      break;
    }
    case "utrig": {  // 部品 utrig（6期【Uトリガー】）：相手のデッキの上から n 枚（W は2枚）をトラッシュに置き、このカードのコストより低いものをヒットとする。「破棄」ではない
      const q = other(p), pl = st.players[q], me = st.players[p].field.find(x => x.uid === A.src), myCost = me ? curCost(st, p, me) : face(A.no, A.side).cost || 0;
      if (me && hasFx(me, "noUtrig")) { log(st, p, `${face(me.no, me.side).name}：このバトルでは Uトリガーを発揮しない`); ctx.uDone = true; ctx.uhit = 0; ctx.uHits = []; ctx.did = false; break; }  // 状態 noUtrig（6期 BS29-055）
      const got = []; for (let i = 0; i < (s.n || 1) && pl.deck.length; i++) { const c = pl.deck.shift(); pl.trash.push(c); got.push(c); }
      const bump = c => { let b = 0; for (const fc of pl.field) for (const [t] of staticActive(st, q, fc)) { if (t.op !== "flag" || t.k !== "uCostPlus" || !cardOk(st, q, null, face(c.no, c.side || "A"), t.f || {}, true)) continue; if (t.under) { if ((fc.under || []).length < t.under) continue; const g = fc.under.splice(0, t.under); pl.trash.push(...g); log(st, q, `${cnameFc(fc)} の下のカード${t.under}枚を破棄した`); } b += t.v; log(st, q, `${cnameFc(fc)}：${face(c.no).name} のコストを+${t.v}`); } return b; };  // 部品 uCostPlus（6期 BS25-033・BS25-040・BS25-069）：相手の Uトリガーでトラッシュに置かれた自分のカードのコストを+N（ヒット判定に効く）
      const cost2 = new Map(got.map(c => [c.uid, (face(c.no).cost || 0) + bump(c)]));
      let hits = got.filter(c => cost2.get(c.uid) < myCost);
      const meF = me ? face(me.no, me.side) : face(A.no, A.side);
      if (got.some(c => face(c.no, c.side || "A").abilities.some(ab => ab.kind === "uGuard" && cardOk(st, p, me, meF, ab.f || {}, true)))) { hits = []; log(st, q, "めくったカードの効果で、この Uトリガーはガード"); }  // 部品 uGuard（6期）
      for (const c of got) for (const ab of face(c.no, c.side || "A").abilities) if (ab.kind === "uGuard" && ab.uThen && cardOk(st, p, me, meF, ab.f || {}, true)) {  // uThen（6期 BS29-008・BS29-024）：ガードのあと、ドロー／このカードを手札に
        if (ab.uThen.draw) draw(st, q, ab.uThen.draw);
        if (ab.uThen.toHand) { const i = pl.trash.indexOf(c); if (i >= 0) { pl.trash.splice(i, 1); pl.hand.push(c); log(st, q, `${face(c.no).name} を手札に加えた`); } }
      }
      if (hits.length && A.src) (st.uHitBy = st.uHitBy || {})[A.src] = st.turn;  // 部品 cond uhitBy：このターン、このカードの Uトリガーがヒットした（6期 SD25-X02）
      ctx.uDone = true; ctx.uhit = hits.length; ctx.uCards = got.map(c => c.uid); ctx.uHits = hits.map(c => ({no: c.no, side: c.side || "A"})); ctx.uCost = got.reduce((a, c) => a + cost2.get(c.uid), 0); ctx.did = hits.length > 0;
      if (hits.length && me) for (const r of ruleFlags(st, p, "uhitDelay")) if (cardOk(st, p, me, meF, r.f || {})) (st.delayed = st.delayed || []).push({ev: "life_hit", p, uid: me.uid, free: false, once: false, dur: "battle", steps: r.v.steps, no: A.no, side: A.side, text: r.v.text || "", srcUid: A.src, srcText: "", srcKw: ""});  // 部品 uhitDelay（BS26-026）：Uトリガーがヒットしたカードに、そのバトルの間だけ life_hit の効果を付ける
      const uName = uTrigName(s), uGuardBy = hits.length === 0 && got.some(c => cost2.get(c.uid) < myCost);  // uGuardBy：コストは低いのに、めくったカードの効果でガード
      if (got.length) fx(st, "utrig", q, got, {by: p, src: A.src || null, srcNo: A.no, name: face(A.no, A.side).name, my: myCost, label: uName, costs: got.map(c => cost2.get(c.uid)), hit: got.map(c => hits.includes(c)), result: uResultName(hits.length, s), guardBy: uGuardBy});  // 画面：めくる→ヒットは砕ける・ガードは灰色→結果の文字（2026-12-21 ユーザー指示）
      log(st, p, `${uName}（${face(A.no, A.side).name}・コスト${myCost}）：${got.length ? `相手のデッキの上から ${got.map(c => { const k = cost2.get(c.uid), k0 = face(c.no).cost || 0; return `${face(c.no).name}（コスト${k}${k !== k0 ? `＝${k0}+${k - k0}` : ""}・${hits.includes(c) ? "ヒット" : "ガード"}）`; }).join("・")}をトラッシュに置いた → ${uResultName(hits.length, s)}${uGuardBy ? "（めくったカードの効果）" : ""}` : "相手のデッキが無い → ガード"}。コスト${myCost}より低いカードがヒット`);
      if (got.length) { const n0 = (st.pend || []).length; fireEvent(st, "utrig", {owner: q, by: p, srcUid: A.src, cards: got.map(c => c.uid), hit: hits.length > 0, card: me, uHits: ctx.uHits});
        // 【トリガーカウンター】（6期）：ヒット効果の前に処理する。手札で誘発した相手の効果を、この効果より先の処理待ちに置いて、ここでいったん譲る（runAuto0 の yield）
        if (ruleFlags(st, q, "magicTcGrant").length && got.some(c => (face(c.no).attributes || "").includes("黄") && ctx.uHits.some(h => h.no === c.no))) for (const h of st.players[q].hand) {  // 部品 magicTcGrant（6期 BS27-037）：【トリガーカウンター】を持たないマジックに「黄がヒットしたらガードとする」を与える
          const fh = face(h.no, h.side || "A"); if (fh.kind !== "magic" || (fh.abilities || []).some(a => a.zone === "hand" && a.ev && a.ev.ev === "utrig")) continue;
          (st.pend = st.pend || []).push({player: q, reason: `${fh.name}：【トリガーカウンター】（黄のカードがヒット）`, auto: {src: h.uid, no: h.no, side: h.side || "A", pc: 0, ctx: {sel: [], did: true, open: [], evSrc: A.src, uHits: ctx.uHits}, inline: {steps: [{op: "may", what: `${fh.name} を使って、ガードとする`}, {op: "tcPay"}, {op: "ifdid"}, {op: "uguardIt"}], text: "【トリガーカウンター】ヒットしたカードが黄のカードならガードとする"}}, uCounter: true}); }
        const P = st.pend || [], cnt = P.slice(n0).filter(w => w.player === q && w.auto && w.auto.uCounter);
        if (cnt.length) { st.pend = P.filter(w => !cnt.includes(w)); st.windows.unshift(...cnt); ctx.uYield = true; } }
      break;
    }
    case "mill": {
      { const mp = ruleFlags(st, p, "millPlusW1").filter(r => !A.inline && cardOk(st, p, null, face(A.no, A.side || "A"), r.srcF || {}, true)).filter((r, i, a) => !r.noStackW10 || a.findIndex(x => x.noStackW10 === r.noStackW10) === i).reduce((a, r) => a + (r.v || 0), 0); if (mp && typeof s.n === "number") s = Object.assign({}, s, {n: s.n + mp}); }  // 10期 W1 millPlusW1（BS46-079・096）
      if (ctx.millNeg) { ctx.millNeg = false; ctx.did = false; break; }  // millNeg で無効にした
      let k = s.n === "revCost" ? (ctx.revealed ? (face(ctx.revealed).cost || 0) : 0) : s.n === "burstCost" ? burstCostOf(st, p) : s.n === "killCost" ? (((st.lastBpKill || {}).lose || {}).cost || 0) : s.n === "selCost" ? (ctx.sel || []).reduce((a, u) => { try { return a + (face(cardAt(st, u)[2].no).cost || 0); } catch (e) { return a; } }, 0) : s.n;  // selCost：対象のコストの合計（2期 アレクサンダー）  // n killCost：BP比べで破壊したスピリットのコストと同じ枚数（2期 名誉ある御前試合）
      const funsai = k === "lv";
      if (k === "lv") { const me = st.players[p].field.find(x => x.uid === A.src); k = me ? level(st, p, me) : 0;
        if (s.mul) k *= s.mul;  // mul：Lv1につきN枚（4期 BS15-X06【大粉砕】）
        // 枚数を足すカード（自身の［LvN］・崩壊する戦線など）を、【粉砕】のカットインより前に光らせる（2026-12-08 ユーザー指示）
        const srcs = [];
        for (const x of [p, other(p)]) for (const c of st.players[x].field) for (const [f] of staticActive(st, x, c)) {
          if (f.op !== "flag" || f.k !== "funsaiPlus") continue;
          if (f.tgt === "self" ? c !== me : (f.tgt !== "rule" || ((f.who || "me") === "me") !== (x === p))) continue;
          const ab2 = face(c.no, c.side).abilities.find(b => (b.statics || b.steps || []).includes(f));
          const v2 = f.vSym ? fieldSymbols(st, x).filter(y => y[0].includes(f.vSym)).length : f.vBursts ? [p, other(p)].filter(q0 => { const b0 = st.players[q0].burst; return b0 && !b0.open; }).length : f.v;  // vBursts：自分と相手のバースト1つにつき+1（4期）  // vSym：自分のその色のシンボル1つにつき+1（2期 オリハルコン・ゴレム）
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
      if (q !== p) { const capO = ruleFlags(st, q, "millCap").filter(x => x.once && (!x.ifGeW1 || k >= x.ifGeW1)); if (capO.length) {  /* 9期 W1 millCap の ifGeW1：1度に N 枚以上破棄されるときだけ（BS41-080） */ const v = Math.min(...capO.map(x => x.v)); if (k > v) { log(st, q, `効果で、一度に${v}枚までしか破棄されない`); k = v; } } }  // 部品 millCap once：1回の効果で破棄される枚数の上限
      { const cap = ruleFlags(st, q, "millCap").filter(x => !x.once && (q !== p || x.all)); if (cap.length) { const m = st.milledT = st.milledT && st.milledT.turn === st.turn ? st.milledT : {turn: st.turn}; const left = Math.max(0, Math.min(...cap.map(x => x.v)) - (m[q] || 0)); if (k > left) { log(st, q, `効果で、このターンにあと${left}枚しか破棄されない`); k = left; } m[q] = (m[q] || 0) + k; } }  // 初年度 侵されざる聖域
      if (k > 0 && ruleFlags(st, q, "noMill").filter(r => !r.opOnly || p !== q).length) { log(st, q, "効果で、デッキは破棄されない"); k = 0; }
      if (k > 0 && q !== p) { const srcK = face(A.no, A.side).kind;  // 部品 millGuardTap：相手の効果で自分のデッキが破棄されるとき、回復状態のこのスピリットを疲労させて破棄させない（v.spiritOnly：相手のスピリットの効果だけ／v.bottom：その効果のスピリットをデッキの下へ）（4期。推定：使えるときは必ず使う）
        for (const g of st.players[q].field) { if (g.state !== "up") continue; const hit = staticActive(st, q, g).find(([x]) => x.op === "flag" && x.k === "millGuardTap" && (!(x.v || {}).spiritOnly || isSpK(srcK)));
          if (!hit) continue; g.state = "tapped"; k = 0; log(st, q, `${cnameFc(g)} を疲労させて、デッキは破棄されない`); fireEvent(st, "tapped", {owner: q, card: g, by: q, effect: true});
          if ((hit[0].v || {}).bottom && isSpK(srcK) && st.players[p].field.some(x => x.uid === A.src)) { log(st, p, `${face(A.no, A.side).name} をデッキの下に戻す`); leaveField(st, p, A.src, "deck_bottom"); }
          break; } }  // 部品 noMill：`who` のデッキは破棄されない（2期 ディスコンティニュー・鳳翼の聖剣）
      if (k > 0 && q !== p) for (const h of st.players[q].hand.slice()) {  // 部品 millGuardHand（7期 BS43-RV003 ほか）：相手の「デッキ破棄効果」が発揮するとき、手札のこのカードを召喚するか破棄して、このターンお互いのデッキは破棄されない（召喚できればコア1個で召喚、できなければ破棄。自動）
        const fa2 = face(h.no, h.side || "A"); if (!(fa2.abilities || []).some(a => a.zone === "hand" && (a.steps || []).some(t => t.k === "millGuardHand"))) continue;
        const pq = st.players[q];
        if (isSpK(fa2.kind) && pq.cores.reserve >= 1 && !summonCapped(st, q)) { moveCard(st, h.uid, "field", q, {reserve: 1}); const fc = pq.field.find(x => x.uid === h.uid); log(st, q, `${fa2.name} をコストを支払わずに召喚して、このターン、お互いのデッキは破棄されない`); if (fc) { fc.byFx = true; summonTapCheck(st, q, fc, true); fire(st, "summon", q, fc); fireEvent(st, "summoned", {owner: q, card: fc, by: q}); } }
        else { handMove(st, q, [h.uid], "trash"); log(st, q, `${fa2.name} を手札から破棄して、このターン、お互いのデッキは破棄されない`); }
        (st.turnRules = st.turnRules || []).push({turn: st.turn, k: "noMill", who: "both", p: q, src: h.uid}); k = 0; break;
      }
      const pl = st.players[q], got = pl.deck.splice(0, k); pl.trash.push(...got);
      log(st, q, `デッキの上から${got.length}枚を破棄：` + got.map(c => face(c.no).name).join("・")); if (got.length) fx(st, "mill", q, got); ctx.did = got.length > 0;
      if (got.length && q !== p && !A.inline && ruleFlags(st, p, "millRemoveW10").some(r => cardOk(st, p, null, face(A.no, A.side || "A"), r.srcF || {}, true))) { pl.trash = pl.trash.filter(c => !got.includes(c)); pl.removed.push(...got); log(st, q, "破棄されるかわりに、ゲームから除外した"); }  // 10期 R BS47-X06
      if (got.length && q !== p && got.length <= 6 && !A.inline && st.step === "attack" && st.active === p && ((abilityOf(A.no, A.side, A.ab) || {}).steps || []).some(t => t.op === "utrig")) {  // 部品 uMillPlus（6期 BS24-095）：自分のUトリガーのデッキ破棄が6枚以下なら、さらに4枚
        for (const r of ruleFlags(st, p, "uMillPlus")) { const g2 = pl.deck.splice(0, r.v || 4); if (!g2.length) break; pl.trash.push(...g2); log(st, q, `追加でデッキの上から${g2.length}枚を破棄：` + g2.map(c => face(c.no).name).join("・")); fx(st, "mill", q, g2); } }
      if (!got.length && q !== p && pl.deck.length && s.n !== 0) { const me0 = st.players[p].field.find(x => x.uid === A.src); if (me0) fireEvent(st, "mill_none", {owner: p, card: me0, by: p}); }  // 出来事 mill_none：相手のデッキを破棄する効果で、相手の効果で1枚も破棄できなかった（5期 BS19-X06）
      if (funsai && q !== p && got.some(c => (face(c.no, c.side || "A").abilities || []).some(a => a.burst))) { const nb = ruleFlags(st, p, "funsaiBurstMill").reduce((a, r) => a + (r.v || 0), 0);  // 部品 funsaiBurstMill：【粉砕】/【大粉砕】でバースト効果を持つカードが破棄されたとき、さらに N 枚（4期 ショベル・ゴレム）
        if (nb) { const g2 = pl.deck.splice(0, nb); pl.trash.push(...g2); got.push(...g2); log(st, q, `さらにデッキの上から${g2.length}枚を破棄：` + g2.map(c => face(c.no).name).join("・")); if (g2.length) fx(st, "mill", q, g2); } }
      if (q !== p && got.length) {
        const tm = got.filter(c => face(c.no).kind === "magic" && ruleFlags(st, q, "millToTemoto").length);  // 部品 millToTemoto：相手の効果で破棄される自分のマジックは手元へ（2期 混迷する魔法実験場）
        if (tm.length) { pl.trash = pl.trash.filter(c => !tm.includes(c)); pl.hand.push(...tm); st.temoto = st.temoto || {}; st.temoto[q] = (st.temoto[q] || []).concat(tm.map(c => c.uid)); log(st, q, "手元に置いた（手札と同じように使える）：" + tm.map(c => face(c.no).name).join("・")); }
        const srcKind = face(A.no, A.side).kind;
        for (const c of got) if (pl.trash.includes(c)) fireEvent(st, "milled_self", {owner: q, card: c, by: p, srcKind});  // 出来事 milled_self：相手の効果でデッキから破棄された（トラッシュのそのカードの zone trash 効果が見る。2期 ランドマイン）
      }
      millFireW1(st, q, got, p);  // 9期 W1 出来事 milledAnyW1（uMillPlus の追加分は含めない：推定でまれ）
      if (funsai) st.funsaiLast = {src: A.src, nos: got.map(c => c.no), turn: st.turn};
      if (funsai && got.length) fireEvent(st, "funsai_done", {owner: p, by: p, nos: got.map(c => c.no), srcUid: A.src});  // 出来事 funsai_done：自分のスピリットの【粉砕】で破棄した（4期）  // 1期 アムブローズ・ジュード「【粉砕】で破棄したカードの中に」
      if (got.length) { st.lastMilled = got.map(c => c.no); ctx.milled = got.map(c => c.uid); }  // 絞り costEqMilled 用（3期）
      if (got.length && q !== p) fireEvent(st, "milled", {owner: q, n: got.length, cards: got.map(c => c.uid), by: p, funsai, atkTrig: !!(st.battle && st.battle.attacker === A.src && (A.inline || ((abilityOf(A.no, A.side, A.ab) || {}).trig || []).includes("attack"))), srcUid: A.src, srcKind: A.inline ? "spirit" : face(A.no, A.side).kind, nSp: got.filter(c => isSpK(face(c.no).kind)).length});  // 1期 アリゲイド「一度に5枚以上破棄したとき」
      if (kw && got.length) fireEvent(st, "jinari", {owner: p, by: p, srcUid: A.src, ex: got.some(c => face(c.no).symbols.some(y => y.endsWith("EX")))});
      if (funsai && got.length) for (const c of st.players[p].field) { const fl = staticActive(st, p, c).find(([x]) => x.op === "flag" && x.k === "funsaiCoreSelf"); if (!fl || (fl[0].v === "each" && c.uid !== A.src)) continue;
        const k2 = fl[0].v === "each" ? got.length : 1; c.cores += k2; log(st, p, `${cnameFc(c)}：【粉砕】で破棄したので、ボイドからコア${k2}個を置いた`); }  // 1期 バラン・バラン／v each：このスピリットの【粉砕】で破棄した枚数だけ（2期 鍛冶王サイク・ブロス）
      if (funsai && got.length) { const n2 = ruleFlags(st, p, "funsaiCore").reduce((a, x) => a + x.v, 0); if (n2) { st.players[p].cores.reserve += n2; log(st, p, `【粉砕】で破棄したので、ボイドからコア${n2}個をリザーブへ`); } }  // 初年度
      break;
    }
    case "open": {
      if (s.mayX) delete ctx.openOkX;
      let on = s.n; if (s.plusMult) on = s.n + (ctx.mult || 0);  // 部品 open plusMult：直前の count の数だけ枚数を増やす（5期 BS23-074）
      if (s.untilN) { const dk = st.players[p].deck; let k = 0, got = 0; while (k < dk.length && got < s.untilN.n) { if (face(dk[k++].no).kind === s.untilN.kind) got++; } on = k; }  // open untilN：kind が n 枚出るまで（8期 BS38-XX01）
      if (s.until) { const dk = st.players[p].deck; let k = 0; for (; k < Math.min(s.n || 99, dk.length);) { const fa0 = face(dk[k++].no); if (typeOk(fa0.kind, s.until.type, s.until.f) && cardOk(st, p, null, fa0, s.until.f || {}, true)) break; } on = k; }  // 部品 open until：f に合うカードが出るまで（上限 n 枚）オープン（5期 BS23-058）
      if (on === "lv") { const me = st.players[p].field.find(x => x.uid === A.src); on = me ? level(st, p, me) : 0; }  // 部品 open n "lv"：このスピリットの Lv と同じ枚数（3期 輝龍皇ヘリオスドラゴン）
      const zou = isZoushokuAb(A); if (zou) on += ruleFlags(st, p, "zoushokuPlus").reduce((t, r) => t + (r.v || 1), 0);  // 部品 zoushokuPlus：【増食】でオープンする枚数を+v
      const houW1 = /【[^】]*砲撃[^】]*】/.test((A.inline || abilityOf(A.no, A.side, A.ab) || {}).line || "");  // 9期 W1：効果名に「砲撃」を含む効果（【砲撃】【煌砲撃】【砲撃零式】など。QA BS40-005）
      if (houW1 && typeof on === "number") for (const r of ruleFlags(st, p, "houOpenW1")) on = Math.max(on, r.v || 0);  // 9期 W1 部品 houOpenW1（決まり）：自分の【砲撃】/【煌砲撃】でオープンするカードを v 枚にする（SD37-002）
      const pl = st.players[p], top = pl.deck.slice(0, on);
      if (zou) ctx.zs = top.reduce((t, c) => { const fa = face(c.no, c.side || "A"), oc = openCostOf(fa, true); return t + (oc == null ? fa.cost || 0 : oc); }, 0);  // 【増食】でオープンしたカードのコスト合計
      ctx.open = top.map(c => c.uid); pl.peek = ctx.open.slice();
      if (houW1) for (const c of top) { const fl = (face(c.no, c.side || "A").abilities || []).flatMap(a => a.zone === "deck" ? (a.steps || []) : []).find(t => t.op === "flag" && t.k === "houOpenedW1"); if (fl) st.windows.splice(1, 0, {player: p, reason: `${face(c.no).name}：効果名に「砲撃」を含む効果でオープンされた`, auto: {src: c.uid, no: c.no, side: c.side || "A", inline: {steps: JSON.parse(JSON.stringify(fl.steps || [])), text: fl.text || "効果名に「砲撃」を含む効果でオープンされた時の効果"}, pc: 0, ctx: {sel: [], did: true, open: []}}}); }  // 9期 W1 部品 houOpenedW1（デッキの能力 zone deck）：このカードが効果名に「砲撃」を含む効果でオープンされた時、steps を行う（BS40-005。推定：その砲撃の効果の続きのあとに行う）
      log(st, p, `デッキの上から${top.length}枚をオープン：` + top.map(c => face(c.no).name).join("・")); if (top.length) fx(st, "open", p, top); ctx.did = top.length > 0;
      for (const c of top) {  // 部品 onOpened（7期 BS43-023・083）：「デッキからオープンされたこのカードは、手札に加えられる／コストを支払わずに配置（召喚）できる」（得なので自動で行う）
        const fa = face(c.no, c.side || "A"), fl = (fa.abilities || []).flatMap(a => a.zone === "deck" ? (a.steps || []) : []).find(t => t.k === "onOpened"); if (!fl) continue;
        if (fl.zoushoku && !zou) continue;
        if (fl.act === "summon" && (pl.cores.reserve < 1 + (fl.cost || 0) || summonCapped(st, p))) continue;
        if (fl.act === "accelW10") { const ab = (fa.abilities || []).find(a => a.accel && a.steps); if (ab) (st.pend = st.pend || []).push({player: p, reason: `${fa.name}：オープンされたので【アクセル】を使える`, auto: {src: c.uid, no: c.no, side: c.side || "A", inline: {steps: [{op: "may", what: `${fa.name} の【アクセル】を使う`}, {op: "takeSelfToHandW10"}, {op: "ifdid"}, ...ab.steps], text: ab.text || "", accel: true}, pc: 0, ctx: {sel: [], did: true, open: []}}}); continue; }  // 10期 W3（SD47-006）
        if (fl.srcColor && (A.inline || !(face(A.no, A.side).attributes || "").includes(fl.srcColor))) continue;
        if (fl.srcSpirit && (A.inline ? false : !isSpK(face(A.no, A.side).kind))) continue; if (fl.c && !condOk(st, p, fl.c, c.uid)) continue;  // srcSpirit：スピリットの効果で・c：手札がN枚以下 など（7期 BS51）  // srcColor：その色の効果でオープンされたときだけ（7期 BS44-073）
        if (fl.srcFam && (A.inline ? true : !(face(A.no, A.side).families || []).some(x => fl.srcFam.includes(x)))) continue;  // 10期 W1 srcFam：その系統のカードの効果でオープンされたときだけ（BS44-077）
        if (fl.srcName && (A.inline || !fl.srcName.includes(face(A.no, A.side).name))) continue;
        if (fl.srcSpec && !(A.no && srcSpecOk(fl.srcSpec, face(A.no, A.side || "A")))) continue;  // srcSpec：効果の出どころ（色・1色・種類・名前・系統。effects.js openHandSrc。2026-12-24）  // srcName：その名前のカードの効果でオープンされたときだけ（8期 BS38-002・006）
        ctx.open = ctx.open.filter(u => u !== c.uid); pl.peek = ctx.open.slice();
        if (fl.act === "hand") { pl.deck = pl.deck.filter(x => x.uid !== c.uid); pl.hand.push(c); pl.revealed.push(c.uid); log(st, p, `オープンされた ${fa.name} を手札に加えた（自動）`); if (fl.godCore) godCoreOne(st, p); continue; }
        if (fl.act === "core") { ctx.open.push(c.uid); pl.peek = ctx.open.slice(); pl.cores.reserve++; log(st, p, `${fa.name} がオープンされた：ボイドからコア1個を自分のリザーブへ（自動）`); continue; }  // act core（10期 W2 BS47-034）
        if (fl.act === "summon" && fl.cost) { pl.cores.reserve -= fl.cost; pl.cores.trash += fl.cost; }  // cost：Nコスト支払って召喚（10期 W2 BS47-030・032）
        moveCard(st, c.uid, "field", p, {reserve: fl.act === "summon" ? 1 : 0}); const fc = pl.field.find(x => x.uid === c.uid); log(st, p, `オープンされた ${fa.name} をコストを支払わずに${fl.act === "place" ? "配置" : "召喚"}した（自動）`);
        if (fc) { fc.byFx = true; fc.viaDeck = true; if (zou) { fc.via = "zoushoku"; ctx.zSummoned = true; } fire(st, fl.act === "place" ? "place" : "summon", p, fc); if (fl.act === "summon") fireEvent(st, "summoned", {owner: p, card: fc, by: p}); }
      }
      break;
    }
    case "swapHandW4": {  // 部品 swapHandW4（9期 W4 BSC31-002 ほか）：このスピリットと、選んだ手札のスピリットカード（ctx.sel）を同じ状態で入れ替える。
      // 推定：召喚ではない（『召喚時』は起きない）。状態・コア（ソウルコアも）・合体しているブレイヴ・アタック/ブロック中かはそのまま引き継ぎ、このスピリットにかかっていた効果（BP+など）は引き継がない
      const pl = st.players[p], me = pl.field.find(x => x.uid === A.src), u = (ctx.sel || [])[0], hc = u && pl.hand.find(x => x.uid === u); ctx.did = false;
      if (!me || !hc) { log(st, p, "入れ替えるカードが無い"); break; }
      const was = {uid: me.uid, no: me.no, side: me.side || "A"}, oldName = cnameFc(me);
      pl.hand = pl.hand.filter(x => x !== hc); pl.hand.push(was); pl.revealed = pl.revealed.filter(x => x !== hc.uid);
      me.uid = hc.uid; me.no = hc.no; me.side = hc.side || "A";
      for (const k of ["fx", "extra_symbols"]) me[k] = []; me.bp_mod = 0;
      for (const k of ["byFx", "via", "viaDeck", "viaTrash", "sumBy", "origPaid", "skipKw", "tenshouFrom", "tenshouFromNo", "unblockT"]) delete me[k];
      if (pl.soul === was.uid) pl.soul = me.uid;
      const b = st.battle; if (b) for (const k of ["attacker", "blocker", "blocker2"]) if (b[k] === was.uid) b[k] = me.uid;
      if (st.myunit) { if (st.myunit.src === was.uid) st.myunit.src = me.uid; if (st.myunit.atk === was.uid) st.myunit.atk = me.uid; st.myunit.lined = (st.myunit.lined || []).map(x => x === was.uid ? me.uid : x); }
      log(st, p, `${oldName} と手札の ${cnameFc(me)} を同じ状態で入れ替えた`); fx(st, "move", p, [was], {from: "field", to: "hand"});
      ctx.sel = [me.uid]; ctx.did = true; ruleProcess(st); break;
    }
    case "openOpW4": {  // 部品 openOpW4（9期 W4 BSC31-028・029・CP03）：相手のデッキを上から n 枚オープンする（ctx.openOp。restOpW4 で戻す）
      const q = other(p), dk = st.players[q].deck, top = dk.slice(0, s.n);
      ctx.openOp = top.map(c => c.uid); st.players[q].revealed.push(...ctx.openOp);
      log(st, p, `相手のデッキの上から${top.length}枚をオープン：` + top.map(c => face(c.no, c.side || "A").name).join("・")); if (top.length) fx(st, "open", q, top); ctx.did = top.length > 0; break;
    }
    case "restOpW4": {  // 部品 restOpW4（9期 W4）：openOpW4 でオープンした相手のカードを、相手のデッキの下（to deck_bottom）／上（deck_top）に戻す。順番はオープンした順のまま（推定：「好きな順番で」は選ばせない）
      const q = other(p), pl = st.players[q], got = (ctx.openOp || []).map(u => pl.deck.find(x => x.uid === u)).filter(Boolean);
      pl.deck = pl.deck.filter(c => !got.includes(c)); if (s.to === "deck_top") pl.deck.unshift(...got); else pl.deck.push(...got);
      pl.revealed = pl.revealed.filter(u => !got.some(c => c.uid === u)); ctx.openOp = [];
      if (got.length) log(st, p, `オープンした${got.length}枚を相手のデッキの${s.to === "deck_top" ? "上" : "下"}に戻した`); break;
    }
    case "friendOpen": friendOpen(st, p, A); ctx.did = true; break;  // 8期【フレンド】部品 friendOpen：オープンしたカードと場の常時効果を見る
    case "friendTake": {  // 部品 friendTake：「【フレンド】でオープンされた〜は、手札に加える／召喚／配置できる」を使う
      const o = ctx.friendOpt; if (!o || !(ctx.open || []).includes(o.uid)) break;
      if (o.act === "hand") { const pl = st.players[p], i = pl.deck.findIndex(c => c.uid === o.uid); if (i >= 0) { const c = pl.deck.splice(i, 1)[0]; pl.hand.push(c); pl.revealed.push(c.uid); ctx.open = ctx.open.filter(u => u !== c.uid); log(st, p, `（自動）${face(c.no).name} を手札に加えた`); fx(st, "add", p, [c]); } }
      else { ctx.sel = [o.uid]; execStep(st, p, {op: "summon", tgt: "sel", how: o.act === "place" ? "配置" : "召喚", free: true, via: "friendCard", tapped: !!o.tapped}, A); ctx.sel = []; }  // via friendCard（9期 W4 で直した）：カード自身の効果での召喚は【フレンド】での召喚ではない（公式Q&A「このカードの効果で召喚するか、【フレンド】で召喚するか選べる」）。friend_summon・friendUntapped・「【フレンド】で召喚された」に当たらない
      delete ctx.friendOpt; break;
    }
    case "friendPm": {  // 部品 friendPm：ネクサスのソウルコアをトラッシュに置いて、オープンしたカードのコストを±1（8期 BSC28-051）
      const o = ctx.friendPm, pl = st.players[p]; if (!o || pl.soul !== o.nx) break;
      const nx = pl.field.find(x => x.uid === o.nx); if (!nx) break;
      takeCores(st, p, o.nx, 1, true); pl.soul = "trash"; ctx.friendCost = o.v; log(st, p, `${cnameFc(nx)} のソウルコアをトラッシュに置いて、オープンしたカードをコスト${o.v}にした`); break;
    }
    case "friendTop": { const u = (ctx.open || [])[0]; if (u) { ctx.open = []; log(st, p, "（自動）オープンしたカードをデッキの上に戻した"); } break; }  // 部品 friendTop（8期 BSC28-CP01）
    case "friendRest": {  // 部品 friendRest：残ったカードは破棄。場の friendKeep があれば手札に加える（8期 BSC28-022・051）
      const pl = st.players[p], sf = face(A.no, A.side || "A"), teams = teamsOf(sf);
      for (const u of (ctx.open || []).slice()) {
        const i = pl.deck.findIndex(c => c.uid === u); if (i < 0) continue; const c = pl.deck[i], fa = face(c.no, c.side || "A");
        const k = friendFlags(st, p, "friendKeep", A.src).find(({t}) => (!t.f || cardOk(st, p, null, fa, t.f, true)) && (!t.srcTeam || teams.includes(t.srcTeam)));
        if (!k) continue;
        pl.deck.splice(i, 1); pl.hand.push(c); pl.revealed.push(c.uid); ctx.open = ctx.open.filter(x => x !== u); if (k.t.again) ctx.friendAgain = true; log(st, p, `（自動）${fa.name} は破棄せず手札に加えた`); fx(st, "add", p, [c]);
      }
      const got = pl.deck.filter(c => (ctx.open || []).includes(c.uid)); pl.deck = pl.deck.filter(c => !(ctx.open || []).includes(c.uid)); pl.trash.push(...got); ctx.open = [];
      if (got.length) { log(st, p, `（自動）残り${got.length}枚を破棄`); fx(st, "mill", p, got); }
      break;
    }
    case "friendDone": {  // 部品 friendDone：召喚したら出来事 friend_summon／「同じ【フレンド】をもう1度だけ発揮する」
      const fc = st.players[p].field.find(x => x.uid === A.src);
      if (fc) for (const u of ctx.friendSummoned || []) fireEvent(st, "friend_summon", {owner: p, card: fc, by: p, srcUid: u});
      delete ctx.friendSummoned;
      const rep = Object.assign({}, ctx.friendRep), ab = A.ab != null ? abilityOf(A.no, A.side, A.ab) : null;
      const self = friendFlags(st, p, "friendAgain", A.src).length > 0 && !rep.self, keep = !!ctx.friendAgain && !rep.keep;
      if (ab && (self || keep)) {
        if (self) rep.self = true; else rep.keep = true;
        const w = queueAbility(st, p, fc || {uid: A.src, no: A.no, side: A.side || "A"}, ab, "もう1度発揮"); if (w && w.auto) w.auto.ctx.friendRep = rep;
      }
      break;
    }
    case "friendRun": {  // 部品 friendRun：このスピリット／選んだスピリットの【フレンド】を発揮する（8期 BSC28-028・031）
      const list = s.tgt === "sel" ? (ctx.sel || []).map(u => st.players[p].field.find(x => x.uid === u)).filter(Boolean) : [st.players[p].field.find(x => x.uid === A.src) || {uid: A.src, no: A.no, side: A.side || "A"}];
      ctx.did = false;
      for (const fc of list) {
        const onField = st.players[p].field.includes(fc), n = onField ? 0 : ((st.deadCores || {})[fc.uid] || {}).n || 0;
        const lv = onField ? level(st, p, fc) : Math.max(1, ...face(fc.no, fc.side || "A").levels.filter(x => x[1] <= n).map(x => x[0]));
        const ab = face(fc.no, fc.side || "A").abilities.find(a => a.friend && lvOk(a, lv));
        if (ab) { queueAbility(st, p, fc, ab, "【フレンド】を発揮"); ctx.did = true; }
      }
      break;
    }
    case "noDrawNext": {  // 部品 noDrawNext：次の相手のターン、相手はドローできない（8期 BSC28-032）
      // 9期 W4 で広げた：ks（決まりの名前。既定 noDraw）・text・toTurn（そのターンだけ。ruleFlags が見る）。相手のターンに使ったときは、その次の相手のターン（from を2ターン先・left 2。BSC31-008・024）
      const q = other(p), ks = s.ks || ["noDraw"], mine = st.active === p; (st.longRules = st.longRules || []).push({k: ks[0], ks, who: "me", p: q, left: mine ? 1 : 2, from: st.turn + (mine ? 1 : 2), toTurn: st.turn + (mine ? 1 : 2), name: face(A.no, A.side).name}); log(st, p, `${face(A.no, A.side).name}：次の相手のターン、${s.text || "相手はドローできない"}`); ctx.did = true; break;
    }
    case "rest":
      if (!A.inline && /^増食/.test(abKw(abilityOf(A.no, A.side, A.ab) || {}) || "")) for (const c of st.players[p].deck.filter(x => (ctx.open || []).includes(x.uid) && (face(x.no).abilities || []).some(ab => (ab.steps || []).some(t => t.k === "zoushokuPlace")))) { moveCard(st, c.uid, "field", p, {}); ctx.open = ctx.open.filter(u => u !== c.uid); const fc = st.players[p].field.find(x => x.uid === c.uid); log(st, p, `${face(c.no).name} をコストを支払わずに配置した`); if (fc) { fire(st, "place", p, fc); fireEvent(st, "placed", {owner: p, card: fc, by: p}); } }  // 部品 zoushokuPlace（8期W3 BS39-064。推定：自動で配置）
      if (isZoushokuAb(A)) { if (s.to === "trash" && ctx.zSummoned && ruleFlags(st, p, "zoushokuBack").length) s = Object.assign({}, s, {to: "hand"}); fireEvent(st, "zoushoku", {owner: p, by: p, n: ctx.zs || 0}); }  // 出来事 zoushoku：【増食】を発揮した（n＝オープンしたコスト合計）。zoushokuBack：召喚した【増食】の残りは手札へ
      if (s.to === "trash") { const pl = st.players[p], got = pl.deck.filter(c => ctx.open.includes(c.uid)); pl.deck = pl.deck.filter(c => !ctx.open.includes(c.uid)); pl.trash.push(...got); ctx.open = []; if (got.length) { log(st, p, `（自動）残り${got.length}枚を破棄`); fx(st, "mill", p, got); } }
      else if (s.to === "deck_top") { const pl = st.players[p], got = pl.deck.filter(c => ctx.open.includes(c.uid)); pl.deck = got.concat(pl.deck.filter(c => !ctx.open.includes(c.uid))); if (got.length) log(st, p, `（自動）残り${got.length}枚をデッキの上に戻した`); ctx.open = []; }  // 部品 rest deck_top（2期 パラサウル「他のカードのときはデッキの上に戻す」）
      else if (s.to === "hand" && handGainBanW1(st, p)) { const pl = st.players[p], got = pl.deck.filter(c => (ctx.open || []).includes(c.uid)); pl.deck = pl.deck.filter(c => !(ctx.open || []).includes(c.uid)); pl.trash.push(...got); ctx.open = []; if (got.length) log(st, p, `効果で手札に加えられないので、残り${got.length}枚を破棄`); }  // 9期 W1 handGainBanW1（推定：加えられないカードは破棄）
      else if (s.to === "hand") { const pl = st.players[p], got = pl.deck.filter(c => (ctx.open || []).includes(c.uid)); pl.deck = pl.deck.filter(c => !ctx.open.includes(c.uid)); pl.hand.push(...got); pl.revealed.push(...got.map(c => c.uid)); ctx.open = []; if (got.length) { log(st, p, `（自動）${got.map(c => face(c.no).name).join("・")} を手札に加えた`); fx(st, "add", p, got); } }  // 部品 rest hand（3期）
      else restToBottom(st, p, ctx);
      break;
    case "pay": {
      const pl = st.players[p];
      s = accelPayW2(st, p, A, s);  // 部品 accelCostW2・accelColorNoneW2（BS42-X02・026）
      if (!A.inline && (abilityOf(A.no, A.side, A.ab) || {}).asMagic) { const dm = costMinus9W3(st, p, face(A.no, A.side)); if (dm) { s = Object.assign({}, s, {n: Math.max(0, s.n - dm)}); log(st, p, `効果で、コスト-${dm}`); } }  // 9期 W3 costMinus9W3：マジックとして使うときも
      if (s.n > 0 && !A.inline && (abilityOf(A.no, A.side, A.ab) || {}).asMagic && ruleFlags(st, p, "handFree").length) { s = Object.assign({}, s, {n: 0}); log(st, p, "効果で、コストを支払わずに使用する"); }  // 部品 handFree（8期W3 BS39-X05）
      if (s.altW10 && condOk(st, p, s.altW10.c, A.src, A)) { s = Object.assign({}, s, {n: s.altW10.n, reds: s.altW10.reds}); log(st, p, `【チェンジ】のコストは${s.n}になる`); }  // 10期 W3 pay の altW10（CB06-006〜008）
      if (s.reds && s.reds.length) { let syms = fieldSymbols(st, p), full = false;
        const chg = !!((A.inline || abilityOf(A.no, A.side, A.ab) || {}).change);
        if (chg) { const cf = face(A.no, A.side || "A");  // 10期 W3：flag chgFullRedW10（軽減すべてを満たす。CB06-004）・symChgW10（【チェンジ】を使うときのシンボル。CB06-014・075）
          full = ruleFlags(st, p, "chgFullRedW10").some(r => cardOk(st, p, null, cf, r.f || {}, true));
          for (const fc of st.players[p].field) for (const [x] of staticActive(st, p, fc)) if (x.op === "flag" && x.k === "symChgW10" && x.tgt === "self" && cardOk(st, p, null, cf, x.f || {}, true)) syms = syms.filter(y => y[1] !== fc.uid).concat(x.v.map(y => [y, fc.uid])); }
        const k = full ? s.reds.length : maxMatch(syms.map(x => x[0]), s.reds); if (k > 0) { s = Object.assign({}, s, {n: Math.max(0, s.n - k)}); log(st, p, `軽減シンボル${k}個を満たした`); } }
      if (isAccelRun(A)) { if (accelFreeNow(st, p)) { s = Object.assign({}, s, {n: 0}); log(st, p, "効果で、【アクセル】をコストを支払わずに使用"); if (isSpK(face(A.no, A.side).kind)) { const ab0 = A.inline || abilityOf(A.no, A.side, A.ab); A.inline = Object.assign({}, ab0, {accel: true, steps: ab0.steps.flatMap(t => t.op === "temotoSelf" ? [{op: "selSrc"}, {op: "summon", tgt: "sel", how: "召喚", free: true}] : [t])}); ctx.reload = true; } }  /* BS37-X05：手元に置かずに、コストを支払わずに召喚（推定：使えるときは召喚する） */ else { const d = accelCostD(st, p); if (d) s = Object.assign({}, s, {n: Math.max(0, s.n + d)}); } }  // W6(8期)  // 7期【アクセル】：コストN・軽減シンボル reds（場のシンボルで軽減）
      if (s.min && s.n < s.min) s = Object.assign({}, s, {n: s.min});  // 9期 W3 pay の min：N コスト以上支払わなければ使えない（BS43-018）  // 7期【アクセル】：コストN・軽減シンボル reds（場のシンボルで軽減）
      { const h = s.to === "void" ? null : payHelper(st, p, A); if (h && s.n > 0) { h.state = "tapped"; log(st, p, `${cnameFc(h)} を疲労させて1コストを支払ったものとする`); s = Object.assign({}, s, {n: s.n - 1}); } }
      if (s.opRsvW4 && s.n > 0) { const k = opRsvPayW4(st, p, A.no, s.n); if (k) { const op = st.players[other(p)]; op.cores.reserve -= k; op.cores.trash += k; st.used[`${p}:${face(A.no).name}#oprsv`] = st.turn; s = Object.assign({}, s, {n: s.n - k}); log(st, p, `相手のリザーブのコア${k}個でコストを支払った`); } }  // 10期 W4 pay の opRsvW4（自分のアタックステップ・ターンに1回）
      if (pl.cores.reserve < s.n) { log(st, p, `${s.n}コスト払えない：効果はここまで`); A.pc = 1e9; ctx.did = false; break; }
      pl.cores.reserve -= s.n; if (s.to === "void") { log(st, p, `リザーブのコア${s.n}個をボイドへ`); break; } pl.cores.trash += s.n; log(st, p, `${s.n}コスト支払った`); break;
    }
    case "tenkai": {  // 7期 転醒：このスピリット（ネクサス・ブレイヴ）を裏返す（A面→B面）。条件：自分のカウントが cntMax 以下。B面の「この面に裏返った時、…カウント+N」（tenkaiCount）を処理し、『転醒時』を誘発する。コアはそのまま（s.cores：reserve/void ならそこへ）
      const pl = st.players[p], fc = pl.field.find(x => x.uid === A.src); ctx.did = false;
      if (!fc || (fc.side || "A") !== "A" || Object.keys(getCard(fc.no).faces).length < 2) break;
      if (s.cntMax != null && (pl.count || 0) > s.cntMax) { log(st, p, `転醒：カウントが${s.cntMax}以下でないので裏返せない`); break; }
      const nm = cnameFc(fc); fc.side = "B"; ctx.did = true;
      if (s.cores === "reserve" || s.cores === "void") { const k = fc.cores; fc.cores = 0; if (s.cores === "reserve") pl.cores.reserve += k; if (pl.soul === fc.uid) pl.soul = s.cores === "reserve" ? "reserve" : "void"; }
      const fb = face(fc.no, "B"), tc = (fb.abilities || []).flatMap(a => a.steps || []).find(t => t.k === "tenkaiCount");
      log(st, p, `転醒：${nm} は ${fb.name} に裏返った`);
      if (tc && !noVoidCore(st, p)) { pl.count = (pl.count || 0) + tc.v; log(st, p, `カウント+${tc.v}`); fireEvent(st, "count_up", {owner: p, by: p}); burstOnCount(st, p); }
      fire(st, "tenkai", p, fc); ruleProcess(st); break;
    }
    case "useChangeW8": {  // 部品 useChangeW8（9期 W8）：選んだカード（手札・オープンしたデッキ）の【チェンジ】を使う（free：コストを支払わずに。asSummon：入れ替えずに召喚する＝CB04-X03）。この効果のあとに解決（Q&A CB04-050：割り込まない）
      const pl = st.players[p]; let n = 0;
      for (const u of (ctx.sel || []).slice(0, 1)) {
        let at; try { at = cardAt(st, u); } catch (e) { continue; } if (at[0] !== p || at[1] === "field") continue;
        const c = at[2], fa = face(c.no, c.side || "A"), ab = (fa.abilities || []).find(a => a.change && a.steps); if (!ab) continue;
        ctx.open = (ctx.open || []).filter(x => x !== u);
        let steps = ab.steps.filter(t => !(s.free && t.op === "pay"));
        if (s.cost1W4) steps = steps.map(t => t.op === "pay" ? {op: "pay", n: 1, reds: []} : t); if (s.thenDrawW4) steps = steps.concat([{op: "draw", n: 1}]);
        if (s.asSummon) steps = steps.map(t => t.op === "changeSelW8" || t.op === "changeDoW8" ? Object.assign({}, t, {asSummon: true}) : t).concat([{op: "summon", tgt: "sel", how: "召喚", free: true}]);
        log(st, p, `${fa.name} の【チェンジ】を${s.free ? "コストを支払わずに" : ""}使用`);
        queueAbility(st, p, c, Object.assign({}, ab, {granted: true, steps}), "【チェンジ】");
        st.windows.splice(1, 0, ...(st.pend || [])); st.pend = []; n++;
      }
      ctx.did = n > 0; break;
    }
    case "kouChangeW10": {  // 10期 W3 部品 kouChangeW10（CB06-X06）：このスピリットの【チェンジ】を持つ煌臨元カード1枚（新しい方から・推定）をデッキの下に戻し、その【チェンジ】の効果（入れ替えを除く）をコストを支払わずに発揮する
      const pl = st.players[p], fc = pl.field.find(x => x.uid === A.src); ctx.did = false;
      const k = fc && (fc.kou || []).slice().reverse().find(c => (face(c.no, c.side || "A").abilities || []).some(a => a.change && a.steps)); if (!k) break;
      const ab = face(k.no, k.side || "A").abilities.find(a => a.change && a.steps); fc.kou = fc.kou.filter(x => x.uid !== k.uid); if (!fc.kou.length) delete fc.kou; pl.deck.push({uid: k.uid, no: k.no, side: k.side || "A"});
      log(st, p, `煌臨元の ${face(k.no, k.side || "A").name} をデッキの下に戻して、その【チェンジ】を発揮する`);
      const steps = ab.steps.filter(t => !["pay", "changeSelW8", "changeDoW8"].includes(t.op));
      (st.pend = st.pend || []).push({player: p, reason: "【チェンジ】の効果", auto: {src: A.src, no: k.no, side: k.side || "A", inline: {steps, text: ab.text || ""}, pc: 0, ctx: {sel: [], did: true, open: []}}}); ctx.did = true; break;
    }
    case "soulLifeSwapW10": {  // 10期 W3 部品 soulLifeSwapW10（SD47-002）：リザーブのソウルコアとライフのコア1個を入れ替える
      const pl = st.players[p]; ctx.did = false;
      if (pl.soul === "reserve" && pl.cores.life > 0) { pl.cores.life--; pl.cores.reserve++; pl.soul = "life"; log(st, p, "リザーブのソウルコアとライフのコア1個を入れ替えた"); ctx.did = true; fireEvent(st, "sealed", {owner: p, by: p}); }
      break;
    }
    case "takeSelfToHandW10": {  // 10期 W3（SD47-006）：オープンされて破棄・戻されたこのカードを手札に加える
      const pl = st.players[p]; ctx.did = false;
      for (const z of ["trash", "deck"]) { const c = pl[z].find(x => x.uid === A.src); if (c) { pl[z] = pl[z].filter(x => x !== c); pl.hand.push(c); pl.revealed = (pl.revealed || []).concat(c.uid); ctx.did = true; break; } }
      break;
    }
    case "swapSelfW8": {  // 部品 swapSelfW8（9期 W8 CB04-057）：このスピリットを、選んだカード（手札/トラッシュ）と入れ替える（keepState：同じ状態で）
      const pl = st.players[p], fc = pl.field.find(x => x.uid === A.src), u = (ctx.sel || [])[0]; let at = null; try { at = u && cardAt(st, u); } catch (e) {}
      ctx.did = false; if (!fc || !at || at[0] !== p || at[1] === "field") break;
      changeSwapW8(st, p, at[2], at[1], fc, ctx, {keepState: !!s.keepState}); ctx.did = true; break;
    }
    case "ctxOtherW8": {  // 部品 ctxOtherW8（9期 W8 CB04-051）：直前の手順ができて、対象にこのスピリット以外がいれば、この効果の印 k を付ける（条件 ctxW8）
      if (ctx.did && (ctx.sel || []).some(u => u !== A.src)) ctx[s.k] = true; break;
    }
    case "changeDoW8": {  // 部品 changeDoW8（9期 W8【チェンジ】）：changeSelW8 で選んだスピリットとこのカードを入れ替える（選ばなければこのカードを破棄）。asSummon：入れ替えずに召喚する（次の summon へ）
      const pl = st.players[p]; let at = null; try { at = cardAt(st, A.src); } catch (e) {}
      ctx.did = false;
      if (!at || at[0] !== p || at[1] === "field") { if (s.asSummon) A.pc = 1e9; break; }
      const c = at[2], nm = face(c.no, c.side || "A").name, pick = (ctx.sel || [])[0];
      if (s.asSummon) { if (pick) { ctx.sel = [c.uid]; ctx.did = true; break; } moveCard(st, c.uid, "trash", p); ctx.open = (ctx.open || []).filter(u => u !== c.uid); log(st, p, `${nm} を破棄した`); A.pc = 1e9; break; }
      const fc = pick && pl.field.find(x => x.uid === pick);
      if (!fc && at[1] === "hand" && ruleFlags(st, p, "chgKeepTemotoW4").length) { c.temoto = true; (pl.revealed = pl.revealed || []).push(c.uid); log(st, p, `【チェンジ】：${nm} は破棄せず、オープンして手元に置いた`); break; }  // 10期 W4（CB08-048）
      if (!fc) { moveCard(st, c.uid, "trash", p); ctx.open = (ctx.open || []).filter(u => u !== c.uid); log(st, p, `【チェンジ】：${nm} を破棄した`); fx(st, "move", p, [c], {from: at[1], to: "trash"}); break; }
      changeSwapW8(st, p, c, at[1], fc, ctx); ctx.did = true; break;
    }
    case "magicSelfEnd": {  // 7期「マジックカードとしても扱う」スピリットカード：使い終わったらトラッシュへ（マジックと同じ）
      const hc = st.players[p].hand.find(x => x.uid === A.src); if (hc) { moveCard(st, hc.uid, "trash", p); log(st, p, `${face(hc.no, hc.side || "A").name} はマジックとして使われ、トラッシュへ`); }
      break;
    }
    case "temotoReturn": {  // 部品 temotoReturn（BS37）：選んだカードを手札に戻す。手元のカードは手元の印を外す（手札のまま）・トラッシュのカードは手札へ
      const pl = st.players[p]; let k = 0;
      for (const u of ctx.sel || []) { const h = pl.hand.find(x => x.uid === u); if (h && h.temoto) { delete h.temoto; k++; log(st, p, `${face(h.no, h.side || "A").name} を手元から手札に戻した`); } else if (pl.trash.some(x => x.uid === u)) { moveCard(st, u, "hand"); k++; log(st, p, `${cname(st, u)} をトラッシュから手札に戻した`); } }
      ctx.did = k > 0; break;
    }
    case "useCardFxW2": {  // 部品 useCardFxW2：選んだカード（ctx.sel。手札・トラッシュ・オープンしたデッキ・フィールド・相手のトラッシュ）の【アクセル】／マジックのメイン・フラッシュ効果を、コストを支払わずにただちに発揮する（自分の効果として。発揮が終わってからこの効果の続き）
      // mode：temoto＝使用（発揮後このカードはオープンして手元に置く。デッキのカードは先に手元へ：推定）／stay＝その場に置いたまま（BS42-026・071）／trash＝手元に置かずに破棄（BS42-059）
      let k = 0; st.pend = st.pend || []; const pend0 = st.pend.length;
      for (const u of (ctx.sel || []).slice()) {
        let at; try { at = cardAt(st, u); } catch (e) { continue; }
        const [q, z, c] = at; if (!["hand", "trash", "deck", "field"].includes(z)) continue;
        if (z === "trash" && trashLocked(st, q, c, A.src)) { log(st, p, `${face(c.no, c.side || "A").name}：トラッシュのカードの効果は使えない`); continue; }
        if (z === "field" && q !== p) continue;
        const fa = face(c.no, c.side || "A"), isMagic = fa.kind === "magic", ab = isMagic ? magicAbW2(st, c) : accelAbW2(st, q, c); if (!ab) continue;
        const mode = isMagic ? "stay" : s.mode || "temoto";
        if (z === "deck") { const pl = st.players[q]; pl.deck = pl.deck.filter(x => x.uid !== u); if (mode === "temoto") { pl.hand.push(c); c.temoto = true; pl.revealed.push(u); log(st, q, `${fa.name} をオープンして手元に置いた`); } else { pl.trash.push(c); log(st, q, `${fa.name} を破棄`); fx(st, "mill", q, [c]); } }
        ctx.open = (ctx.open || []).filter(x => x !== u);
        const tail = mode === "temoto" && z !== "deck" ? [{op: "temotoAnyW2"}] : [{op: "accelEvW2"}];
        const steps = isMagic ? ab.steps.filter(t => t.op !== "pay") : ab.steps.filter(t => t.op !== "pay").flatMap(t => t.op === "temotoSelf" ? tail : [t]);
        if (!isMagic && !steps.some(t => t.op === "temotoAnyW2" || t.op === "accelEvW2")) steps.push(...tail);
        log(st, p, `（自動）${fa.name} の${isMagic ? "効果" : "【アクセル】"}をコストを支払わずに発揮する`);
        const w = queueAbility(st, p, {uid: c.uid, no: c.no, side: c.side || "A"}, {steps, text: ab.text || ab.line || "", granted: true}, isMagic ? "マジックの効果" : "【アクセル】");
        if (w && w.auto) w.auto.ctx.srcKind = fa.kind;
        k++;
      }
      const mine = st.pend.splice(pend0); if (mine.length) { st.windows.unshift(...mine); ctx.uYield = true; }  // 発揮した効果を先に処理して、この効果の続きはそのあと（yield）
      ctx.did = k > 0; break;
    }
    case "temotoAnyW2": {  // 部品 temotoAnyW2：この効果のカード（A.src）を、どこにあってもオープンして手元に置く（フィールドなら手札に戻るのと同じ：コアはリザーブへ）。【アクセル】の出来事 accel を起こす
      let at; try { at = cardAt(st, A.src); } catch (e) { break; }
      const q = at[0]; if (at[1] !== "hand") { if (at[1] === "field") leaveField(st, q, A.src, "hand"); else moveCard(st, A.src, "hand"); }
      const hc = st.players[q].hand.find(x => x.uid === A.src); if (!hc) break;
      hc.temoto = true; log(st, q, `${face(hc.no, hc.side || "A").name} をオープンして手元に置いた`); fx(st, "reveal", q, [hc]);
      if (!s.noEv) fireEvent(st, "accel", {owner: p, card: hc, by: p, face: face(hc.no, hc.side || "A")});
      ctx.did = true; break;
    }
    case "accelEvW2": {  // 部品 accelEvW2：【アクセル】の効果を発揮した（出来事 accel）。カードは動かさない
      let hc = null; try { hc = cardAt(st, A.src)[2]; } catch (e) {}
      if (hc) fireEvent(st, "accel", {owner: p, card: hc, by: p, face: face(hc.no, hc.side || "A")});
      break;
    }
    case "exDriveW2": {  // 部品 exDriveW2（9期 W2）：【EXドライブ】の支払い。デッキを下から n 枚残して上から、トラッシュのカードすべてを除外する。ゲーム中1回（プレイヤーごと）
      const pl = st.players[p]; (st.exDriveW2 = st.exDriveW2 || {})[p] = st.turn;
      const top = pl.deck.splice(0, Math.max(0, pl.deck.length - s.n)), tr = pl.trash.splice(0); pl.removed.push(...top, ...tr);
      log(st, p, `【EXドライブ】デッキの上から${top.length}枚とトラッシュの${tr.length}枚をゲームから除外した（デッキ残り${pl.deck.length}枚）`); ctx.did = true; break;
    }
    case "trashRemoveW2": {  // 部品 trashRemoveW2（9期 W2）：who（op／me）のトラッシュにあるカードすべてをゲームから除外する
      const q = s.who === "op" ? other(p) : p, pl = st.players[q], got = pl.trash.splice(0); pl.removed.push(...got);
      if (s.per) ctx.mult = Math.floor(got.length / s.per);  // 10期 W1：除外した枚数÷per を mult に（BS44-033）
      log(st, q, `トラッシュのカード${got.length}枚をゲームから除外した`); ctx.did = got.length > 0; break;
    }
    case "kouRevW2": { st.kouRevW2 = {p: other(p), by: p}; log(st, p, "【煌革命】次の【煌革命】までの間、相手は『リフレッシュステップ』と『アタックステップ』を入れ替えて行う"); ctx.did = true; break; }  // 部品 kouRevW2（BS42-X05）：前の【煌革命】は終わる（Q&A）
    case "selEvBraveW2": {  // 部品 selEvBraveW2：出来事のブレイヴ（スピリット状態ならそれ、合体していればその合体スピリット：ctx.fusedW2）を対象にする（BS42-069）
      ctx.sel = []; ctx.fusedW2 = false; const u = ctx.ev; if (!u) { ctx.did = false; break; }
      let at = null; try { at = cardAt(st, u); } catch (e) {}
      if (at && at[1] === "field") ctx.sel = [u]; else { const h = hostsOfBrave(st, u)[0]; if (h) { ctx.sel = [h[0].uid]; ctx.fusedW2 = true; } }
      ctx.did = ctx.sel.length > 0; break;
    }
    case "hijackW2": {  // 部品 hijackW2（P17-17）：召喚したこのスピリットの効果として、相手の『召喚時』効果を発揮する（相手の効果は無効）
      const tw = (st.hjHoldW2 || {})[s.id]; if (st.hjHoldW2) delete st.hjHoldW2[s.id]; if (!tw) { ctx.did = false; break; }
      (st.pend = st.pend || []).unshift(tw);  // 取り置いた相手の窓を、この効果のすぐあとに戻す
      const me = st.players[p].field.find(x => x.uid === A.src), T = tw.auto, tab = T.inline || abilityOf(T.no, T.side, T.ab);
      if (!me || !ctx.did || !tab) { ctx.did = false; break; }  // 召喚しなかった：相手の効果はそのまま
      log(st, p, `${face(T.no, T.side).name} の『召喚時』効果を無効にし、${cnameFc(me)} の効果として発揮する`);
      tw.player = p; tw.sumTrig = false; tw.reason = `${cnameFc(me)}：${tab.text || ""}`; T.inline = {steps: JSON.parse(JSON.stringify(tab.steps || [])), text: tab.text || ""}; delete T.ab; T.src = me.uid; T.no = me.no; T.side = me.side || "A"; T.ctx = {sel: [], did: true, open: []}; T.pc = 0; delete T.logged;
      ctx.did = true; break;
    }
    case "endTurnW2": { st.endTurnW2 = st.turn; log(st, p, "このターンを終了させる（解決待ちの効果を解決したあと。エンドステップは行わない）"); ctx.did = true; break; }  // 部品 endTurnW2（9期 W2 P17-EXG06）
    case "selMergeW2": { ctx.sel = [...new Set((ctx.sel0 || []).concat(ctx.sel || []))]; ctx.did = ctx.sel.length > 0; break; }  // 部品 selMergeW2：控えた対象（selSave）といまの対象を合わせる（BS42-054「これらの効果で」）
    case "temotoSelf": {  // 7期【アクセル】：この効果発揮後、このカードはオープンして手元に置く（手札のまま印を付ける。手元のカードは手札と同様に使える）
      if (!st.players[p].hand.some(x => x.uid === A.src) && st.players[p].trash.some(x => x.uid === A.src)) moveCard(st, A.src, "hand");  // トラッシュから使った【アクセル】も手元へ（BS42-XX01 Q&A）
      const hc = st.players[p].hand.find(x => x.uid === A.src); if (hc) { hc.temoto = true; (st.accelUsed = st.accelUsed || {})[p] = st.turn; accelCount9W3(st, p); accelAgain9W3(st, p, A); fireEvent(st, "accel", {owner: p, card: hc, by: p, face: face(hc.no, hc.side || "A")}); log(st, p, `${face(hc.no, hc.side || "A").name} をオープンして手元に置いた`); fx(st, "reveal", p, [hc]); }
      break;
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
        const c = pl.field.filter(x => x.cores > 0 && !godFc(x)).sort((a, b) => b.cores - a.cores)[0]; if (c) { c.cores--; log(st, p, `${cnameFc(c)} のコア1個をボイドへ`); n++; }  // 創界神ネクサスのコアは対象外
      }
      if (n) ruleProcess(st); ctx.did = n > 0; break;
    }
    case "fushiFree": (st.fushiFree = st.fushiFree && st.fushiFree.turn === st.turn ? st.fushiFree : {turn: st.turn})[p] = true; log(st, p, "このターン最初に【不死】で召喚するスピリットはコストを支払わずに召喚する"); ctx.did = true; break;  // 部品 fushiFree：このターン最初の【不死】の召喚をコストなしに（4期 BS14-098）
    case "evFire": fireEvent(st, s.ev, {owner: p, by: p, card: st.players[p].field.find(x => x.uid === A.src)}); break;  // 部品 evFire：出来事を起こす（【強襲】でネクサスを疲労させた assault_tap。BS27-048・BS30-039）
    case "turnTrig": if (JSON.stringify(s.ev).includes('"$color"')) { if (!ctx.color) { ctx.did = false; break; } s = Object.assign({}, s, {ev: JSON.parse(JSON.stringify(s.ev).replace(/"\$color"/g, JSON.stringify(ctx.color)))}); }
      (st.turnRules = (st.turnRules || []).filter(r => r.turn === st.turn)).push({k: "trig", kw: A.inline ? A.kw || "" : abKw(abilityOf(A.no, A.side, A.ab)), ev: s.ev, steps: s.steps, text: s.text, once: !!s.once, p, turn: st.turn, src: A.src, no: A.no, side: A.side, sel: s.ev.subj === "sel" ? (ctx.sel || []).slice() : undefined, bn: st.battle ? battleNo(st) : undefined, bAtkW5: s.inBattle ? (st.battle ? st.battle.attacker : "none") : undefined, bseqW2: st.battleSeq || 0, kouLen: s.ev.kouAfter ? ((st.players[p].field.find(x => x.uid === A.src) || {}).kou || []).length : undefined}); log(st, p, `このターン中：${s.text || "誘発を足した"}`); ctx.did = true; break;  // inBattle：このバトルの間だけ（9期 W5 SD40-X01）
    case "turnRule": if (JSON.stringify(s.r).includes('"$color"')) { if (!ctx.color) { ctx.did = false; break; } s = Object.assign({}, s, {r: JSON.parse(JSON.stringify(s.r).replace(/"\$color"/g, JSON.stringify(ctx.color)))}); }  // "$color"：直前の pickcolor で選んだ色（2期 サマーソルトターン）
      if (Object.values(s.r).includes("$num")) s = Object.assign({}, s, {r: Object.fromEntries(Object.entries(s.r).map(([k, v]) => [k, v === "$num" ? (ctx.num || 0) : v])), text: (s.text || "").replace("$num", ctx.num || 0)});  // "$num"：直前の pickCost で選んだ数（4期 BS17-084）
      if (Object.values(s.r).includes("$burstColors")) { const be = st.burstEv && st.burstEv[p], cs = be && be.card ? [...(face(be.card.no, be.card.side || "A").attributes || "")].filter(ch => COLORS.includes(ch)) : []; s = Object.assign({}, s, {r: Object.fromEntries(Object.entries(s.r).map(([k, v]) => [k, v === "$burstColors" ? cs : v]))}); }  // "$burstColors"：バーストの出来事のカード（召喚時効果を発揮したスピリット）の色（4期 BS17-083）
      if (Object.values(s.r).includes("$fam") && !ctx.fam) { ctx.did = false; break; }
      if (Object.values(s.r).includes("$fam")) s = Object.assign({}, s, {r: Object.fromEntries(Object.entries(s.r).map(([k, v]) => [k, v === "$fam" ? ctx.fam : v]))});
      if (s.r.k === "attackEnd" && ruleFlags(st, p, "noEndAttack").length) { log(st, p, "相手の効果で、アタックステップを終了できない"); ctx.did = false; break; }  // 部品 noEndAttack（7期）
      if (s.r.k === "attackEnd" && attackEndBlocked(st, p, A)) { ctx.did = false; break; }
      (st.turnRules = (st.turnRules || []).filter(r => r.turn === st.turn)).push(Object.assign({src: A.src, no: A.no, side: A.side, text: s.text}, s.r, {p, turn: st.turn}, s.r.battle ? {battle: st.battle ? st.battle.attacker : "none"} : {})); log(st, p, `このターン中：${s.text || s.r.k}`); ctx.did = true;
      if (s.r.k === "attackEnd") fireEvent(st, "atkend_fx", {owner: p, by: p, srcKind: A.inline ? "spirit" : face(A.no, A.side).kind});  // 出来事 atkend_fx（BS25-011）：「アタックステップを終了する」効果を発揮した（srcKind＝マジックなど）
      break;
    case "deadCoreMove": {  // 初年度「このスピリットのコアは、リザーブではなく、指定したスピリット1体の上に置かれる」（破壊時）
      const d = (st.deadCores || {})[s.of === "ev" ? ctx.ev : A.src], pl = st.players[p], to = tg().find(([w]) => w === p);  // of ev：出来事のカード（2期 神鳴る霊峰）
      if (d && to && (d.n > 0)) {
        const soul = d.soul && pl.soul === "reserve", k = Math.min(d.n - (soul ? 1 : 0), pl.cores.reserve);
        pl.cores.reserve -= k; to[1].cores += k; if (soul) pl.soul = to[1].uid; d.n = 0;
        log(st, p, `破壊されたスピリットのコア${k + (soul ? 1 : 0)}個を ${cnameFc(to[1])} へ`); n++;
      }
      ctx.did = n > 0; break;
    }
    case "evoW7": {  // 9期 W7 部品 evoW7（CB02【進化】【超進化】）：このスピリットを手札に戻す。先に相手の evoTaxW7（CB02-057）でコア1個をトラッシュへ。消滅したら戻せない（Q&A Q12996）
      const pl = st.players[p], src = pl.field.find(x => x.uid === A.src);
      if (!src) { log(st, p, `${face(A.no, A.side).name}：フィールドにいないので【${s.k}】できない`); ctx.did = false; break; }
      for (const r of ruleFlags(st, p, "evoTaxW7")) { if (!pl.field.includes(src)) break; for (let i = 0; i < (r.v || 1); i++) { if (src.cores > 0) { src.cores--; pl.cores.trash++; } else if (pl.soul === src.uid) pl.soul = "trash"; else break; } log(st, p, `相手の効果で、【${s.k}】するスピリット ${cnameFc(src)} のコア${r.v || 1}個をトラッシュに置いた`); }
      ruleProcess(st);
      if (!pl.field.includes(src)) { log(st, p, `${face(A.no, A.side).name} は消滅したので、手札に戻せず【${s.k}】できない`); ctx.did = false; break; }
      ctx.evoW7 = {uid: src.uid, no: src.no, side: src.side || "A", k: s.k};
      leaveField(st, p, src.uid, "hand"); log(st, p, `【${s.k}】：${face(A.no, A.side).name} を手札に戻した`); ctx.did = true; break;
    }
    case "evoDoneW7": {  // 9期 W7 部品 evoDoneW7：【進化】/【超進化】の召喚ができたら、出来事 evolvedW7（info.k＝進化/超進化・info.card＝手札に戻ったスピリットのカード）を起こす。召喚したスピリットに evoFromW7（手札に戻したカードの uid）を付ける
      const e = ctx.evoW7; if (!ctx.did || !e) break;
      const fc = st.players[p].field.find(x => (ctx.sel || []).includes(x.uid)); if (fc) fc.evoFromW7 = e.uid;
      fireEvent(st, "evolvedW7", {owner: p, card: st.players[p].hand.find(x => x.uid === e.uid) || {uid: e.uid, no: e.no, side: e.side}, by: p, k: e.k}); break;
    }
    case "batchBackW10": {  // 10期 W3 部品 batchBackW10（CB05-022）：出来事のスピリットと同じときに破壊された自分のスピリット（このスピリット以外）を、トラッシュから手札に戻す
      const pl = st.players[p], tag = (st.deadBatchW6 || {})[ctx.ev];
      const got = pl.trash.filter(c => c.uid !== A.src && tag != null && (st.deadBatchW6 || {})[c.uid] === tag && isSpK(face(c.no, c.side || "A").kind));
      for (const c of got) { moveCard(st, c.uid, "hand"); log(st, p, `${face(c.no, c.side || "A").name} をトラッシュから手札に戻した`); fx(st, "move", p, [c], {from: "trash", to: "hand"}); }
      if (got.length) handAdded(st, p, got.length, A); ctx.did = got.length > 0; break;
    }
    case "untapIfTopW10": {  // 10期 W3 部品 untapIfTopW10（CB05-X01）：指定アタックした相手のスピリットが最もBPの高いものなら、このスピリットを回復させる
      const t = st.battle && st.battle.designated, ol = st.players[other(p)], me = st.players[p].field.find(x => x.uid === A.src);
      const tf = t && ol.field.find(x => x.uid === t);
      ctx.did = !!(tf && me && bp(st, other(p), tf) >= Math.max(...ol.field.filter(x => isSpK(face(x.no, x.side).kind)).map(x => bp(st, other(p), x))));
      if (ctx.did) { me.state = "up"; log(st, p, `最もBPの高いスピリットを指定したので、${cnameFc(me)} を回復させた`); fireEvent(st, "untapped", {owner: p, card: me, by: p, srcKind: "spirit"}); } break;
    }
    case "selAccW7": {  // 9期 W7 部品 selAccW7：いまの対象を ctx.accW7 に足していく。bp0：足したもののうちフィールドにいて BP0 のものを対象にする（CB02-043「この効果を4回発揮し、BP0になったスピリットすべて」）
      if (!s.bp0) { ctx.accW7 = (ctx.accW7 || []).concat((ctx.sel || []).filter(u => !(ctx.accW7 || []).includes(u))); break; }
      ctx.sel = (ctx.accW7 || []).filter(u => { try { const [q2, z, fc] = cardAt(st, u); return z === "field" && bp(st, q2, fc) <= 0; } catch (er) { return false; } }); delete ctx.accW7; ctx.did = ctx.sel.length > 0; break;
    }
    case "opDoW7": {  // 9期 W7 部品 opDoW7：相手が行う手順（steps）を、相手の効果の処理として積む（「相手は、〜できる」CB02-058・059）。直前の count の数（ctx.mult）を引き継ぐ
      (st.pend = st.pend || []).push({player: q, reason: `${face(A.no, A.side).name}：相手（あなた）の手順`, auto: {src: A.src, no: A.no, side: A.side || "A", inline: {steps: s.steps, text: s.text || ""}, pc: 0, ctx: {sel: [], did: true, open: [], mult: ctx.mult}}});
      ctx.did = true; break;
    }
    case "selfback": {  // 「このスピリットを手札に戻せる」（破壊時ならトラッシュから）
      let at; try { at = cardAt(st, A.src); } catch (e) { at = null; }
      if (at && at[1] === "trash" && (ruleFlags(st, at[0], "noTrashToHand").length || handGainBanW1(st, at[0]))) { log(st, at[0], "トラッシュからカードを手札に加えられない"); ctx.did = false; break; }
      if (at && at[1] === "trash") { moveCard(st, A.src, "hand"); log(st, p, `${face(A.no, A.side).name} を手札に戻した`); fx(st, "move", at[0], [at[2]], {from: "trash", to: "hand"}); n++; }
      else if (at && at[1] === "field") { leaveField(st, at[0], A.src, "hand"); log(st, p, `${face(A.no, A.side).name} を手札に戻した`); n++; }
      ctx.did = n > 0; break;
    }
    case "lv1ZeroSelW1": {  // 10期 W1 部品 lv1ZeroSelW1：選んだカード（このあと召喚する）の Lv1 コストを、このターンの間0にする
      const uids = (ctx.sel || []).slice(); if (uids.length) (st.turnRules = st.turnRules || []).push({turn: st.turn, k: "lv1Zero", who: "me", p, tgt: "all", f: {uidIn: uids}}); ctx.did = uids.length > 0; break;
    }
    case "deadCoresTrashW1": {  // 10期 W1 部品 deadCoresTrashW1：この効果で破壊したスピリット（ctx.sel）のコアは、リザーブではなくトラッシュに置く
      for (const u of ctx.sel || []) { const d = (st.deadCores || {})[u]; if (!d || !d.n) continue; const q = st.players[other(p)], k = Math.min(d.n, q.cores.reserve); q.cores.reserve -= k; q.cores.trash += k; if (d.soul && q.soul === "reserve") q.soul = "trash"; d.n = 0; if (k) log(st, other(p), `破壊されたスピリットのコア${k}個はリザーブではなくトラッシュに置かれる`); }
      ctx.did = true; break;
    }
    case "payToSelfW1": {  // 10期 W1 部品 payToSelfW1：srcs（{from: trash/nexus/life/rsv, f}）のうち、先に書いた所から n 個をこのカードに置く（推定：置けるものを自動で。ネクサスはコアの多いもの）。払えなければ did なしで効果はここまで
      const pl = st.players[p], me = pl.field.find(x => x.uid === A.src), n = s.n || 1; let ok = false;
      for (const src of s.srcs || []) { if (!me || ok) break;
        if (src.from === "trash" && pl.cores.trash >= n) { pl.cores.trash -= n; me.cores += n; ok = true; log(st, p, `トラッシュのコア${n}個を ${cnameFc(me)} に置いた`); }
        else if (src.from === "nexus") { const nx = pl.field.filter(x => x !== me && face(x.no, x.side || "A").kind === "nexus" && x.cores >= n && cardOk(st, p, x, face(x.no, x.side || "A"), src.f || {}, true)).sort((a, b) => b.cores - a.cores)[0]; if (nx) { nx.cores -= n; me.cores += n; ok = true; log(st, p, `${cnameFc(nx)} のコア${n}個を ${cnameFc(me)} に置いた`); } }
        else if (src.from === "life" && pl.cores.life > n) { pl.cores.life -= n; me.cores += n; ok = true; log(st, p, `ライフのコア${n}個を ${cnameFc(me)} に置いた`); }
      }
      ctx.did = ok; if (!ok) A.pc = 1e9; break;
    }
    case "peekBurstSpiritW1": {  // 10期 W1 部品 peekBurstSpiritW1：相手のバースト1つを見て、スピリットカードならそのバーストを手札に戻す（BS44-059）
      const ol = st.players[other(p)], b = ol.burst; ctx.did = false;
      if (b && !b.open) { const fa = face(b.no, b.side || "A"); log(st, p, `相手のバーストを見た`); if (isSpK(fa.kind)) { ol.burst = null; ol.hand.push({uid: b.uid, no: b.no, side: "A"}); handAdded(st, other(p), 1, A); log(st, other(p), `相手のバースト（スピリットカード）を手札に戻した`); ctx.did = true; } }
      break;
    }
    case "useKamiwazaW1": {  // 10期 W1 部品 useKamiwazaW1：選んだ創界神ネクサスの【神技】1つを、コアをボイドに置いたものとしてただちに発揮する（BS44-CP01）
      const host = st.players[p].field.find(x => x.uid === (ctx.sel || [])[0]); ctx.did = false;
      const ab = host && face(host.no, host.side || "A").abilities.find(a => a.godPay != null && a.steps); if (!ab) break;
      queueAbility(st, p, host, Object.assign({}, ab, {once: false, lv: null, granted: true, godPay: undefined, steps: ab.steps.filter(t => t.op !== "godPay")}), "神技"); st.windows.splice(1, 0, ...(st.pend || [])); st.pend = []; ctx.did = true; break;
    }
    case "immuneSelfW1": {  // 10期 W1 部品 immuneSelfW1：このカードは、次の相手のエンドステップまで相手の効果を受けない（untilRuleW1 で色の【装甲】扱い。BS45-045）
      execStep(st, p, {op: "untilRuleW1", until: "opEnd", r: {k: "armor", tgt: "all", who: "me", v: "赤紫緑白黄青", f: {uidIn: [A.src]}}, text: "次の相手のエンドステップまで、相手の効果を受けない"}, A); break;
    }
    case "dupGodKillW1": {  // 10期 W1：相手の創界神ネクサスが同じカード名ごとに1つになるように破壊する（上のコアはボイドに。BS46-023。推定：コアの多いものを残す）
      const ol = st.players[other(p)], seen = {}; let n = 0;
      for (const c of ol.field.filter(x => isGod(face(x.no, x.side || "A"))).sort((a, b) => (b.cores || 0) - (a.cores || 0))) { const nm = face(c.no, c.side || "A").name; if (!seen[nm]) { seen[nm] = 1; continue; } c.cores = 0; destroyCard(st, p, c.uid); n++; }
      ctx.did = n > 0; break;
    }
    case "oppTemotoDiscardW1": {  // 10期 W1：相手の手元のカード1枚を破棄する（推定：コストの高いもの）
      const ol = st.players[other(p)], c = ol.hand.filter(x => x.temoto).sort((a, b) => (face(b.no).cost || 0) - (face(a.no).cost || 0))[0]; ctx.did = !!c;
      if (c) { ol.hand = ol.hand.filter(x => x !== c); delete c.temoto; ol.trash.push(c); log(st, other(p), `手元の ${face(c.no).name} を破棄した`); }
      break;
    }
    case "oppHandToTemotoW1": {  // 10期 W1：相手の手札1枚を見ないで選んでオープンし、相手の手元に置く。スピリット/アルティメットなら did（BS46-033）
      const ol = st.players[other(p)], h = ol.hand.filter(x => !x.temoto); if (!h.length) { ctx.did = false; break; }
      const c = h[Math.floor(rand(st)() * h.length)]; c.temoto = true; (ol.revealed = ol.revealed || []).push(c.uid); log(st, other(p), `手札の ${face(c.no).name} が手元に置かれた`); ctx.did = ["spirit", "ultimate"].includes(face(c.no).kind); break;
    }
    case "millSelfCostW1": {  // 10期 W1：自分のデッキを上から1枚破棄し、f に合えばそのコストを mult に（BS46-X02。「破棄できる」＝いつも行う：推定）
      const pl = st.players[p], c = pl.deck.shift(); ctx.mult = 0; if (c) { pl.trash.push(c); log(st, p, `デッキの上から ${face(c.no).name} を破棄した`); if (cardOk(st, p, null, face(c.no), s.f || {}, true)) ctx.mult = face(c.no).cost || 0; } ctx.did = !!c; break;
    }
    case "kouTopCostW1": {  // 10期 W1：このスピリットの一番上の煌臨元カードのコストを mult に（BS46-X05）
      const me = st.players[p].field.find(x => x.uid === A.src), k = me && (me.kou || [])[(me.kou || []).length - 1]; ctx.mult = k ? face(k.no, k.side || "A").cost || 0 : 0; ctx.did = ctx.mult > 0; break;
    }
    case "deadCoresVoidW1": {  // 10期 W1：この効果で破壊した相手のスピリットのコア合計 max 個はリザーブではなくボイドへ（BS46-X05）
      let left = s.max || 0; const ol = st.players[other(p)];
      for (const u of ctx.sel || []) { const d = (st.deadCores || {})[u]; if (!d || !d.n || !left) continue; const k = Math.min(d.n, left, ol.cores.reserve); ol.cores.reserve -= k; d.n -= k; left -= k; if (k) log(st, other(p), `破壊されたスピリットのコア${k}個はボイドへ`); }
      ctx.did = true; break;
    }
    case "oneColorKindsW1": {  // 10期 W1：自分の色1色のスピリットの、色の種類の数を mult に（BS46-XX01）
      ctx.mult = new Set(st.players[p].field.filter(x => isSpK(face(x.no, x.side).kind)).map(x => attrOf(st, p, x, face(x.no, x.side || "A"))).filter(a => [...a].length === 1)).size; ctx.did = ctx.mult > 0; break;
    }
    case "untapOncePerW1": {  // 10期 W1 部品 untapOncePerW1：バトルした自分のスピリット（f に合う）を、1体につきターンに1回回復する（BS45-X07）
      const b = st.battle; ctx.did = false; if (!b) break;
      for (const u of [b.attacker, b.blocker]) { const c = u && st.players[p].field.find(x => x.uid === u); if (!c || c.untapOnceW1 === st.turn || c.state === "up" || !cardOk(st, p, c, face(c.no, c.side || "A"), s.f || {}, true)) continue; c.untapOnceW1 = st.turn; c.state = "up"; log(st, p, `${cnameFc(c)} は回復した`); ctx.did = true; }
      break;
    }
    case "oncePerSrcW1": {  // 10期 W1 部品 oncePerSrcW1：この効果を起こした効果の元のカード1枚につきターンに1回（BS45-X08）
      const u = st.effSrc && st.effSrc.uid, key = `${A.src}#${u}`; st.oncePerSrcW1 = st.oncePerSrcW1 || {};
      if (st.oncePerSrcW1[key] === st.turn) { ctx.did = false; A.pc = 1e9; } else { st.oncePerSrcW1[key] = st.turn; ctx.did = true; } break;
    }
    case "fieldToTemotoW1": {  // 10期 W1 部品 fieldToTemotoW1：選んだフィールドのカードを持ち主の手元に置く（BS45-X03）
      let n = 0; for (const u of ctx.sel || []) { const q = ["p1", "p2"].find(w => st.players[w].field.some(x => x.uid === u)); if (!q) continue; leaveField(st, q, u, "hand"); const c = st.players[q].hand.find(x => x.uid === u); if (c) { c.temoto = true; st.players[q].revealed && st.players[q].revealed.push(u); n++; log(st, q, `${face(c.no).name} を手元に置いた`); } }
      ctx.did = n > 0; break;
    }
    case "cancelfx": {  // 「破壊したそれの効果を発揮させない」
      const sel = ctx.sel || [], keep = w => !(w.auto && sel.includes(w.auto.src) && w.player !== p);
      const before = (st.pend || []).length + st.windows.length;
      st.pend = (st.pend || []).filter(keep); st.windows = st.windows.filter((w, i) => i === 0 || keep(w));
      if (before !== st.pend.length + st.windows.length) log(st, p, "破壊したスピリットの効果は発揮されない");
      ctx.did = true; break;
    }
    case "braveGoes": {  // 部品 braveGoes（5期）：対象の合体スピリットを離れさせる効果で、ブレイヴはフィールドに残せない（`off`：解除。前後に挟む。BS22-016・BS22-062）
      for (const [who, fc] of tg()) { if (s.off) delete fc.braveGoes; else if (fc.brv) fc.braveGoes = true; }
      break;
    }
    case "selfUtrig": {  // 部品 selfUtrig（6期 BS29-042）：このスピリット自身の【Uトリガー】の能力（steps に utrig を持つ『アタック時』）を、もう一度発揮する
      const host = st.players[p].field.find(x => x.uid === A.src); let k = 0;
      if (host) for (const ab of face(host.no, host.side).abilities.filter(a => a.kind === "trigger" && a.steps && a.steps.some(t => t.op === "utrig")).slice(0, 1)) { queueAbility(st, p, host, Object.assign({}, ab, {once: false}), "Uトリガー"); k++; }
      st.windows.splice(1, 0, ...(st.pend || [])); st.pend = []; ctx.did = k > 0; break;
    }
    case "braveTrig": {  // 部品 braveTrig：ブレイヴに記述されている『trig』効果を、このスピリット（host）の効果として発揮する。self：このスピリットのブレイヴ／sel：選んだスピリット状態のブレイヴか合体スピリットのブレイヴ（one：1つだけ）（3期 豹竜パンドランサー・イリテバン）
      if (s.asSel) {  // asSel：選んだスピリット状態のブレイヴ自身の『trig』効果すべて（《合体時》のものも）を、そのブレイヴの効果として発揮する（5期 BS23-044）
        for (const u of ctx.sel || []) { let c0 = null; try { const at = cardAt(st, u); if (at[1] === "field") c0 = at; } catch (e) {} if (!c0 || !face(c0[2].no, c0[2].side).brave) continue;
          for (const ab of face(c0[2].no, c0[2].side).abilities.filter(a => a.kind === "trigger" && a.steps && (a.trig || []).includes(s.trig))) { queueAbility(st, c0[0], c0[2], Object.assign({}, ab, {once: false, lv: null, fused: false}), TRIG_JA[s.trig] || ""); n++; } }
        st.windows.splice(1, 0, ...st.pend); st.pend = []; ctx.did = n > 0; break;
      }
      const host = st.players[p].field.find(x => x.uid === A.src); if (!host) { ctx.did = false; break; }
      const bs = s.self ? (host.brv ? [braveFace(host.brv)] : []) : (ctx.sel || []).map(u => { try { const c = cardAt(st, u)[2]; return c.brv ? braveFace(c.brv) : face(c.no, c.side).brave ? face(c.no, c.side) : null; } catch (e) { return null; } }).filter(Boolean);
      for (const bf of bs) { const abs = bf.abilities.filter(a => a.kind === "trigger" && a.steps && (a.trig || []).includes(s.trig) && (a.fused || !s.self)); for (const ab of s.one ? abs.slice(0, 1) : abs) { queueAbility(st, p, host, Object.assign({}, ab, {once: false, lv: null}), TRIG_JA[s.trig] || ""); n++; } }
      st.windows.splice(1, 0, ...st.pend); st.pend = []; ctx.did = n > 0; break;
    }
    case "endMain": {  // 部品 endMain：（今の）メインステップを終了する。効果の解決が終わってから（3期 ナイト・ゴーン・シャンターグ・巨人港）
      if (st.step === "main" || st.step === "main2") { st.endMainT = st.turn; log(st, p, "効果で、メインステップを終了する"); ctx.did = true; } else ctx.did = false; break;
    }
    case "runkw": {  // 「このスピリットの【操霊】を発揮できる」
      if (s.of === "sel") {  // 「それの召喚時効果1つを発揮する」「それの【操霊】を発揮する」
        for (const u of ctx.sel || []) { let at; try { at = cardAt(st, u); } catch (e) { continue; }
          if (s.asSelfW4 && at[1] !== "field" && s.trig) { const ab = face(at[2].no, at[2].side || "A").abilities.find(a => a.kind === "trigger" && a.steps && (a.trig || []).includes(s.trig)); if (ab) { queueAbility(st, p, at[2], Object.assign({}, ab, {once: false, lv: null}), TRIG_JA[s.trig] || s.trig); n++; st.windows.splice(1, 0, ...st.pend); st.pend = []; } break; }  // 10期 W4：相手のカードの効果1つを自分の効果として（CB08-053）
          if (at[1] !== "field" && s.asHost && s.trig && (at[0] === p || s.anyW4)) {  // asHost：トラッシュのカードの『trig』効果1つを、このスピリットの効果として発揮する（5期 BS22-045）
            const host = st.players[p].field.find(x => x.uid === A.src), ab = host && face(at[2].no, at[2].side || "A").abilities.find(a => a.kind === "trigger" && a.steps && (a.trig || []).includes(s.trig));
            if (ab && host) { st.windows.splice(1, 0, {player: p, reason: `${face(host.no, host.side || "A").name}：${ab.text}`, auto: {src: host.uid, no: host.no, side: host.side || "A", inline: {steps: JSON.parse(JSON.stringify(ab.steps)), text: ab.text}, pc: 0, ctx: {sel: [], did: true, open: []}}}); n++; }  // 中身をそのまま持たせる（能力の番号で引くと、このカード側の別の能力になる）
            continue; }
          if (at[1] !== "field") continue;
          if (s.trig) { const lv = level(st, at[0], at[2]); for (const ab of face(at[2].no, at[2].side).abilities.filter(a => a.kind === "trigger" && a.steps && (a.trig || []).includes(s.trig) && lvOk(a, lv)).slice(0, s.oneW1 ? 1 : 99)) {  /* 9期 W1 runkw の oneW1：効果1つだけ（推定：先に書かれたもの） */ queueAbility(st, at[0], at[2], Object.assign({}, ab, {once: false}), TRIG_JA[s.trig] || s.trig); n++; } st.windows.splice(1, 0, ...st.pend); st.pend = []; continue; }  // trig：その誘発効果を（起きていなくても）発揮させる（2期 女教皇リル・サキュバス）
          const ab = face(at[2].no, at[2].side).abilities.find(a => a.steps && (s.kw ? a.kw === s.kw : /『召喚時』/.test(a.line || "")));
          if (ab) { queueAbility(st, at[0], at[2], Object.assign({}, ab, {once: false}), s.kw ? "【" + s.kw + "】" : "召喚時効果"); st.windows.splice(1, 0, ...st.pend); st.pend = []; n++; } }
        ctx.did = n > 0; break;
      }
      let kwAbs = face(A.no, A.side).abilities, kwCard = {uid: A.src, no: A.no, side: A.side};
      if (s.of === "ev") { let at; try { at = cardAt(st, ctx.ev); } catch (e) { ctx.did = false; break; } kwAbs = face(at[2].no, at[2].side || "A").abilities; kwCard = at[2]; }  // of ev：出来事のカードの【kw】を発揮する（6期 BS25-070）
      if (!kwAbs.some(ab => ab.kw === s.kw && ab.steps)) { try { const at = cardAt(st, A.src); if (at[1] === "field") { kwAbs = face(at[2].no, at[2].side).abilities; kwCard = at[2]; } } catch (e) {} }  // ブレイヴの《合体時》：合体しているスピリットのキーワード（6期 BS26-062）
      for (const ab of kwAbs) if (ab.kw === s.kw && ab.steps) {
        let steps = ab.steps;  // unwrap：「バトル終了時、〜」の中身を今行う／noCost：先頭の「このスピリットを破壊することで」を飛ばす（6期【招雷】BS26-039・BS26-062）
        if (s.unwrap && steps.length === 1 && steps[0].op === "delay") steps = steps[0].steps;
        if (s.noCost && steps[0] && steps[0].op === "may" && steps[1] && steps[1].op === "act" && steps[1].tgt === "self" && steps[2] && steps[2].op === "ifdid") steps = steps.slice(3);
        queueAbility(st, p, kwCard, Object.assign({}, ab, {once: false, steps}), "【" + s.kw + "】");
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
      const fU = s.f && s.f.ctxFam ? (ctx.fam ? Object.assign({}, s.f, {fam: [ctx.fam]}) : null) : s.f; if (!fU) { ctx.did = false; break; }  // 9期 W1：f の ctxFam＝直前の pickfam で指定した系統（SD39-X01【煌転装】）
      while (pl.deck.length && got.length < (s.max || 99)) { const c = pl.deck.shift(); got.push(c); pl.trash.push(c); const fa = face(c.no); if (typeOk(fa.kind, s.type, fU) && cardOk(st, p, null, fa, fU || {}, true)) { hit = c; break; } }
      ctx.milled = got.map(c => c.uid); st.milledCosts = got.map(c => face(c.no).cost); ctx.sel = hit ? [hit.uid] : [];
      log(st, p, `自分のデッキの上から${got.length}枚を破棄：` + got.map(c => face(c.no).name).join("・")); if (got.length) fx(st, "mill", p, got); millFireW1(st, p, got, p); ctx.did = !!hit; break;
    }
    case "pickCostW4": {  // 10期 W4：コスト1つを指定する（who op なら相手が指定）。ctx.costPickW4 に入る
      const q = s.who === "op" ? other(p) : p;
      prompt(st, q, "choose", {reason: `${face(A.no, A.side).name}：コスト1つを指定する`, cands: ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10"], n: 1, upto: false, goal: "help", what: "pick1", costPickW4: true}); return "wait";
    }
    case "stayTakeW4": {  // 10期 W4：自分のフィールドに置いてあるマジック（カード名 names）を to（trash／hand）へ。n 枚（足りなければ何もしない）／"all"（すべて）。ctx.mult＝枚数
      const pl = st.players[p], cs = (pl.stay || []).filter(c => (s.names || []).includes(face(c.no, c.side || "A").name)), k = s.n === "all" ? cs.length : (cs.length >= s.n ? s.n : 0), got = cs.slice(0, k);
      pl.stay = (pl.stay || []).filter(c => !got.includes(c)); (s.to === "hand" ? pl.hand : pl.trash).push(...got);
      ctx.mult = k; ctx.did = k > 0; if (k) log(st, p, `フィールドの ${s.names.join("・")} ${k}枚を${s.to === "hand" ? "手札に戻した" : "破棄した"}`); break;
    }
    case "rmcoreVoidIfOpW4": {  // 10期 W4：選んだ相手のスピリットのソウルコア以外のコア1個をボイドに置く（このあと破壊する。CB08-X04「この効果で破壊した相手のスピリットのソウルコア以外のコア1個をボイドに置く」）
      for (const u of ctx.sel || []) { const x = st.players[other(p)].field.find(y => y.uid === u); if (x && (x.cores || 0) > 0) { x.cores--; log(st, p, `${cnameFc(x)} のコア1個をボイドに置いた`); } }
      break;
    }
    case "toTemotoW4": {  // 10期 W4：選んだカード（手札・トラッシュ）をオープンして手元に置く
      const pl = st.players[p]; let k = 0;
      for (const u of ctx.sel || []) { if (pl.trash.some(x => x.uid === u)) moveCard(st, u, "hand"); const h = pl.hand.find(x => x.uid === u); if (h) { h.temoto = true; (pl.revealed = pl.revealed || []).push(u); (st.temoto = st.temoto || {})[p] = (st.temoto[p] || []).concat(u); k++; log(st, p, `${face(h.no, h.side || "A").name} をオープンして手元に置いた`); } }
      ctx.did = k > 0; break;
    }
    case "kouFillW4": {  // 10期 W4：デッキの上から、このスピリットの煌臨元カードが to 枚になるように加える。ctx.kouAddedW4＝加えたカードのコスト合計（CB08-X05）
      const pl = st.players[p], fc = pl.field.find(x => x.uid === A.src); ctx.kouAddedW4 = 0; ctx.did = false; if (!fc) break;
      const got = pl.deck.splice(0, Math.max(0, s.to - (fc.kou || []).length)); if (!got.length) break;
      fc.kou = (fc.kou || []).concat(got.map(c => ({uid: c.uid, no: c.no, side: c.side || "A"}))); ctx.kouAddedW4 = got.reduce((a, c) => a + (face(c.no, c.side || "A").cost || 0), 0); ctx.did = true;
      log(st, p, `${cnameFc(fc)} の煌臨元カードに${got.length}枚を追加：${got.map(c => face(c.no).name).join("・")}（コスト合計${ctx.kouAddedW4}）`); break;
    }
    case "noBurstCostW4": {  // 10期 W4：このターン中、相手は指定したコスト（pickCost の ctx.num）のバーストを発揮できない（CB08-062）
      (st.turnRules = (st.turnRules || []).filter(r => r.turn === st.turn)).push({k: "noBurst", p: other(p), who: "both", turn: st.turn, f: {cost: ctx.num}}); log(st, p, `このターン中、相手はコスト${ctx.num}のバースト効果を発揮できない`); break;
    }
    case "deckOutW4": { const pl = st.players[p]; ctx.did = pl.deck.length >= s.n; if (ctx.did) { const g = pl.deck.splice(0, s.n); (pl.removed = pl.removed || []).push(...g); log(st, p, `デッキの上から${g.length}枚をゲームから除外`); } break; }  // 10期 W4：デッキの上から n 枚を除外（CB08-069）
    case "selMilledW4": ctx.sel = (ctx.milled || []).slice(); ctx.did = ctx.sel.length > 0; break;  // 10期 W4：この効果で破棄したカードを対象にする（CB07-025）
    case "selfmill": {
      const pl = st.players[p], got = pl.deck.splice(0, s.n); if (s.removed) { (pl.removed = pl.removed || []).push(...got); log(st, p, `自分のデッキの上から${got.length}枚をゲームから除外`); ctx.did = got.length > 0; break; }  // removed：ゲームから除外（10期 W2 BS47-CP05）
      pl.trash.push(...got); ctx.milled = got.map(c => c.uid); st.milledCosts = got.map(c => face(c.no).cost);
      log(st, p, `自分のデッキの上から${got.length}枚を破棄：` + got.map(c => face(c.no).name).join("・")); if (got.length) fx(st, "mill", p, got); ctx.did = got.length > 0;
      { const sn = A.inline ? null : face(A.no, A.side).name, sc = A.inline ? null : face(A.no, A.side).attributes; for (const c of got) if (pl.trash.includes(c)) fireEvent(st, "milled_own", {owner: p, card: c, by: p, srcName: sn, srcColor: sc, srcNo: A.no, srcSide: A.side || "A"}); } millFireW1(st, p, got, p);  // 出来事 milled_own
      break;
    }
    case "rsv2life": {
      const pl = st.players[p], k = ruleFlags(st, p, "noLifeCore").length ? 0 : Math.min(s.n, pl.cores.reserve);
      pl.cores.reserve -= k; pl.cores.life += k; ctx.did = k > 0;
      if (k) { log(st, p, `リザーブのコア${k}個をライフへ（ライフ ${pl.cores.life + (pl.soul === "life" ? 1 : 0)}）`); fireEvent(st, "life_up", {owner: p, by: p}); }
      break;
    }
    case "changeW5": {  // 部品 changeW5（9期 W5 SD42【チェンジ】）：この効果発揮後、このカード（手札かトラッシュ）を破棄するか、選んだ自分のスピリット（ctx.sel）と回復状態で入れ替える（選ばなければ破棄）
      const pl = st.players[p]; let zc = null; try { const at = cardAt(st, A.src); if (at[0] === p && (at[1] === "hand" || at[1] === "trash")) zc = at; } catch (e) {}
      if (!zc) { ctx.did = false; break; }
      const c = zc[2], t = (ctx.sel || []).map(u => pl.field.find(x => x.uid === u)).find(Boolean);
      if (zc[1] === "hand") { pl.hand = pl.hand.filter(x => x.uid !== c.uid); pl.revealed = (pl.revealed || []).filter(u => u !== c.uid); delete c.temoto; } else pl.trash = pl.trash.filter(x => x.uid !== c.uid);
      if (!t) { pl.trash.push({uid: c.uid, no: c.no, side: c.side || "A"}); log(st, p, `【チェンジ】：${face(c.no, c.side || "A").name} を破棄`); fx(st, "move", p, [c], {from: zc[1], to: "trash"}); ctx.did = false; break; }
      const nc = newFieldCard(c, p); nc.owner = c.owner || p; nc.state = "up"; nc.cores = t.cores || 0;
      for (const k of ["brv", "brv2", "brvMore", "under", "summonTurn"]) if (t[k] !== undefined) nc[k] = t[k];  // 合体しているブレイヴ・下のカードはそのまま（推定：Q12645「スピリットだけを入れ替え」）
      pl.field[pl.field.indexOf(t)] = nc; if (pl.soul === t.uid) pl.soul = nc.uid;
      if (st.battle) { if (st.battle.attacker === t.uid) st.battle.attacker = nc.uid; if (st.battle.blocker === t.uid) st.battle.blocker = nc.uid; }  // バトル中ならバトルを続ける
      st.players[t.owner || p].hand.push({uid: t.uid, no: t.no, side: t.side || "A"});
      log(st, p, `【チェンジ】：${cnameFc(t)} を手札に戻し、${face(c.no, c.side || "A").name} と回復状態で入れ替えた`); fx(st, "move", p, [{uid: t.uid, no: t.no, side: t.side || "A"}], {from: "field", to: "hand"});
      ruleProcess(st); ctx.did = true; break;
    }
    case "designate": {
      const u = ctx.sel[0];
      if (st.battle && (st.battle.attacker === A.src || (s.atk && st.battle.player === p)) && u && !st.battle.blocker) { st.battle.designated = u; log(st, p, `指定アタック：${cname(st, u)} にアタックする`); if (s.two && ctx.sel[1]) { st.battle.designated2 = ctx.sel[1]; log(st, p, `同時に ${cname(st, ctx.sel[1])} ともバトルする`); } ctx.did = true; } else ctx.did = false;  // atk：アタックしている自分のスピリットの指定アタック（6期 BSC18-006）
      break;
    }
    case "rsvmove": {
      const pl = st.players[s.who === "op" ? other(p) : p], k = s.n != null ? s.n : pl.cores.reserve;  // 部品 rsvmove n：リザーブのコアN個（足りなければ置かない。4期）
      if (pl.cores.reserve < k) { ctx.did = false; break; }
      pl.cores.reserve -= k; pl.cores[s.to] += k; if (pl.soul === "reserve" && s.to === "trash") pl.soul = "trash";
      log(st, s.who === "op" ? other(p) : p, `リザーブのコア${k}個を${{void: "ボイド", life: "ライフ"}[s.to] || "トラッシュ"}へ`); ctx.did = k > 0; break;
    }
    case "myunit": {  // 部品 myunit（6期 BSC18【マイユニット】）：選んだスピリット（ctx.sel）をこのスピリットの隣に並べる。盤面の並びは持たないので記録だけ。疲労はさせない（未確認）
      const pl = st.players[p], me = pl.field.find(x => x.uid === A.src), lined = (ctx.sel || []).map(u => pl.field.find(x => x.uid === u)).filter(Boolean);
      if (!me || !lined.length) { ctx.did = false; break; }
      st.myunit = {turn: st.turn, p, src: A.src, atk: st.battle ? st.battle.attacker : null, lined: lined.map(x => x.uid)};
      log(st, p, `【マイユニット】：${cnameFc(me)} の隣に ${lined.map(x => cnameFc(x)).join("・")} を並べた`);
      for (const w of (st.myunitWait || []).slice()) { if (w.src !== A.src || w.turn !== st.turn) continue; st.myunitWait = st.myunitWait.filter(x => x !== w);
        if (lined.some(x => cardOk(st, p, x, face(x.no, x.side), w.f || {}, true))) (st.pend = st.pend || []).push({player: p, reason: `${face(w.no, w.side).name}：【マイユニット】で並べた時`, auto: {src: A.src, no: w.no, side: w.side, inline: {steps: w.steps, text: "（【マイユニット】で並べた時）"}, pc: 0, ctx: {sel: [], did: true, open: []}}}); }
      for (const x of lined) fireEvent(st, "myunit", {owner: p, card: x, by: p});
      fireEvent(st, "myunit_use", {owner: p, card: me, by: p});
      ctx.did = true; break;
    }
    case "myunitWhen": {  // 部品 myunitWhen（6期 BSC18）：このアタックの【マイユニット】で f に合うスピリットを並べた時、steps。先に並べていれば今、まだなら並べたときに
      const mu = st.myunit, pl = st.players[p];
      if (mu && mu.turn === st.turn && mu.src === A.src && (!st.battle || mu.atk === st.battle.attacker)) {
        const ok = mu.lined.some(u => { const x = pl.field.find(y => y.uid === u); return x && cardOk(st, p, x, face(x.no, x.side), s.f || {}, true); });
        if (ok) { ctx.did = true; (st.pend = st.pend || []).push({player: p, reason: `${face(A.no, A.side).name}：【マイユニット】で並べた時`, auto: {src: A.src, no: A.no, side: A.side, inline: {steps: s.steps, text: "（【マイユニット】で並べた時）"}, pc: 0, ctx: {sel: [], did: true, open: []}}}); }
        else ctx.did = false;
        break;
      }
      (st.myunitWait = st.myunitWait || []).push({src: A.src, turn: st.turn, f: s.f, steps: s.steps, no: A.no, side: A.side}); ctx.did = false; break;
    }
    case "song": {  // 部品 song（6期【タイプ：歌】）：フィールドに置いた【歌】のマジックカード（pl.stay）を act discard：破棄／hand：手札に戻す（trash：トラッシュからも）
      const q = s.who === "op" ? other(p) : p, pl = st.players[q], hit = songCard(st, q, s.trash), c = hit && hit.c, from = hit && hit.from;
      if (!c) { ctx.did = false; log(st, p, "【歌】を持つマジックカードが無い"); break; }
      if (from === "stay") pl.stay = pl.stay.filter(x => x !== c); else pl.trash = pl.trash.filter(x => x !== c);
      if (s.act === "hand") { pl.hand.push({uid: c.uid, no: c.no, side: c.side || "A"}); log(st, q, `${face(c.no, c.side || "A").name} を手札に戻した`); }
      else { pl.trash.push(c); log(st, q, `フィールドの ${face(c.no, c.side || "A").name} を破棄した`); }
      ctx.did = true; break;
    }
    case "braveOff": {  // 部品 braveOff（5期 X13-11 ソードディスティニー）：選んだブレイヴ（ctx.sel）を合体先から外して破壊する。単体でフィールドにあれば破壊
      let n = 0;
      for (const u of ctx.sel || []) for (const q of [p, other(p)]) { const pq = st.players[q];
        const hc = pq.field.find(x => (x.brv && x.brv.uid === u) || (x.brv2 && x.brv2.uid === u));
        if (hc) { let b; if (hc.brv2 && hc.brv2.uid === u) { b = hc.brv2; delete hc.brv2; } else { b = hc.brv; delete hc.brv; bravePromote(hc); } stripTwin(st, u); st.players[b.owner || q].trash.push({uid: b.uid, no: b.no, side: b.side || "A"}); log(st, q, `${braveFace(b).name}：フィールドに残せず、バトル終了時に破壊`); n++; break; }
        if (pq.field.some(x => x.uid === u)) { destroyCard(st, q, u); log(st, q, `${face(cardAt(st, u)[2].no).name}：バトル終了時に破壊`); n++; break; } }
      ctx.did = n > 0; break;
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
    case "longFlag": {  // 部品 longFlag（8期W3）：次の自分のスタートステップまで続く決まりを足す（BS39-RV X02）
      (st.longRules = st.longRules || []).push(Object.assign({}, s.flag, {ks: [s.flag.k], p, left: 99, untilStart: true, name: face(A.no, A.side).name})); log(st, p, `${face(A.no, A.side).name}：次の自分のスタートステップまで続く効果`); ctx.did = true; break; }
    case "discardCompare": {  // 部品 discardCompare（8期W3 BS39-012）：控えた自分の手札と選んだ相手の手札を同時に破棄。相手のコストが低ければ did
      const a = (ctx.sel0 || [])[0], b = (ctx.sel || [])[0], q0 = other(p), ca = st.players[p].hand.find(x => x.uid === a), cb = st.players[q0].hand.find(x => x.uid === b);
      const va = ca && face(ca.no).cost, vb = cb && face(cb.no).cost;
      if (ca) handMove(st, p, [a], "trash"); if (cb) handMove(st, q0, [b], "trash");
      ctx.did = !!ca && !!cb && vb < va; ctx.sel = []; break; }
    case "destroyTakeSym": {  // 部品 destroyTakeSym（8期W3 BS39-014）：選んだものを破壊し、破壊できたもののシンボルをこのスピリットに足す（推定：このターン中）
      const got = []; for (const u of (ctx.sel || []).slice()) { let at; try { at = cardAt(st, u); } catch (e) { continue; } if (at[1] !== "field") continue; const sy = symsOf(at[2], st).slice(); destroyCard(st, p, u); if (!st.players[at[0]].field.some(x => x.uid === u)) got.push(...sy); }
      const me = st.players[p].field.find(x => x.uid === A.src); if (me && got.length) { (me.fx = me.fx || []).push({k: "sym", v: got, dur: "turn", by: p}); log(st, p, `${cnameFc(me)}：シンボル${got.length}つ追加（このターン中）`); }
      ruleProcess(st); ctx.did = got.length > 0; break; }
    case "countGone": ctx.mult = (ctx.sel || []).filter(u => !["p1", "p2"].some(w => st.players[w].field.some(x => x.uid === u))).length; ctx.did = ctx.mult > 0; break;  // 部品 countGone（8期W3）：選んだうち場を離れた数
    case "blockedLife": if (st.battle && (ctx.mult || 0) > 0) st.battle.blockedLife = {uid: A.src, n: ctx.mult}; break;  // 部品 blockedLife（8期W3 BS39-X01）：ブロックされたバトルの終了時に、相手のライフ n 個をリザーブへ
    case "stealUse": {  // 部品 stealUse（8期W3 BS39-X06）：破棄した相手のカードのメイン/フラッシュ効果（アクセル）を、コストを支払わずに発揮する。カードは相手のトラッシュのまま
      let k = 0; for (const u of ctx.sel || []) { const c = st.players[other(p)].trash.find(x => x.uid === u); if (!c) continue; const fa = face(c.no), tm = st.prompt && st.prompt.kind === "main" ? "main" : "flash";
        const mab = fa.kind === "magic" ? fa.abilities.find(a => a.kind === "magic" && a.timing.includes(tm)) || fa.abilities.find(a => a.kind === "magic") : fa.abilities.find(a => a.asMagic);
        if (!mab || !mab.steps) { log(st, p, `${fa.name}：発揮できる効果が無い`); continue; }
        const steps = mab.steps.filter(t => !["pay", "magicSelfEnd"].includes(t.op));
        (st.pend = st.pend || []).push({player: p, reason: `${fa.name} の効果（コストを支払わずに）`, auto: {src: A.src, no: c.no, side: c.side || "A", inline: {steps, text: mab.text || fa.name}, pc: 0, ctx: {sel: [], did: true, open: []}}}); k++; }
      if (k) { st.windows.splice(1, 0, ...st.pend); st.pend = []; } ctx.did = k > 0; break; }
    case "uncore": {  // 部品 uncore（8期W3 SD35-011）：コアステップで置いたコアを置かなかったことにして1枚ドロー（この効果は重複しない）
      const pl = st.players[p], key = `${p}:uncore`, used = st.used = st.used || {};
      if (used[key] === st.turn || pl.cores.reserve < 1) { ctx.did = false; break; }
      used[key] = st.turn; pl.cores.reserve--; log(st, p, "ボイドからコアをリザーブに置かなかった"); draw(st, p, 1); ctx.did = true; break; }
    case "selEv": ctx.sel = ctx.ev ? [ctx.ev] : []; ctx.did = !!ctx.sel.length; break;  // 8期W3：出来事のカードを選んだことにする
    case "selFxSummoned": { const l = st.lastFxSummon && st.lastFxSummon.turn === st.turn ? st.lastFxSummon.uids : []; ctx.sel = st.players[other(p)].field.filter(x => l.includes(x.uid) && isSpK(face(x.no, x.side).kind)).map(x => x.uid); ctx.did = !!ctx.sel.length; break; }  // 8期W3 BS39-009：直前の効果で召喚された相手のスピリット/ブレイヴ（推定：最後の効果の召喚）
    case "braveMove": { const sc = st.players[p].field.find(x => x.uid === (ctx.sel0 || [])[0]), t = st.players[p].field.find(x => x.uid === (ctx.sel || [])[0]); ctx.did = false;  // 8期W3 BS39-RV010：控えたスピリットのブレイヴ1つを分離して、選んだスピリットに合体
      if (sc && t && sc !== t && sc.brv) { const why = fuseBlock(st, p, t, braveFace(sc.brv)); if (why) { log(st, p, why); break; } const b = sc.brv; delete sc.brv; bravePromote(sc); fuseInto(st, p, t, b); ctx.did = true; ruleProcess(st); } break; }
    case "summonOwner": {  // 8期W3 BS39-037：相手のトラッシュのスピリットを、持ち主のフィールドにコストを支払わずに召喚する（コアは持ち主のリザーブから Lv1 分）
      const q0 = other(p), pl0 = st.players[q0]; ctx.did = false;
      for (const u of ctx.sel || []) { const c = pl0.trash.find(x => x.uid === u); if (!c) continue; const fa = face(c.no), lv1 = fa.levels.length ? Math.max(1, Math.min(...fa.levels.map(x => x[1]))) : 0;
        const soul = pl0.cores.reserve < lv1 && pl0.soul === "reserve", k = Math.min(lv1 - (soul ? 1 : 0), pl0.cores.reserve);
        if (k + (soul ? 1 : 0) < lv1) { log(st, q0, `${fa.name}：コアが足りないので召喚できない`); continue; }
        moveCard(st, u, "field", q0, {reserve: k}, soul ? "reserve" : null); const fc = pl0.field.find(x => x.uid === u); if (!fc) continue; fc.viaTrash = true; fc.byFx = true; summonTapCheck(st, q0, fc, true);
        log(st, q0, `${fa.name} を召喚（持ち主がコア${k + (soul ? 1 : 0)}個を置いた）`); fire(st, "summon", q0, fc); fireEvent(st, "summoned", {owner: q0, card: fc, by: p, srcUid: A.src}); ctx.did = true; }
      break; }
    case "selSave": ctx.sel0 = (ctx.sel || []).slice(); break;
    case "coreMoveSelW1": {  // 9期 W1 部品 coreMoveSelW1：対象の1枚目（sel[0]）のコア n 個を、2枚目（sel[1]。同じプレイヤーのスピリット）に移動する（BS41-054「相手のスピリットのコア1個を他の相手のスピリットに移動できる」）。ソウルコア以外を先に動かす
      ctx.did = false; const [u0, u1] = ctx.sel || []; let a0 = null, a1 = null; try { a0 = u0 && cardAt(st, u0); a1 = u1 && cardAt(st, u1); } catch (e) {} if (!a0 || !a1 || a0[1] !== "field" || a1[1] !== "field" || a0[0] !== a1[0] || u0 === u1) break;
      const q = a0[0], from = a0[2], to = a1[2], pl = st.players[q]; if (q !== p && (hasState(st, q, from, "noOpCoreMove") || hasState(st, q, from, "coreLock"))) { log(st, p, `${cnameFc(from)} のコアは相手の効果で動かせない`); break; }
      let k = Math.min(s.n || 1, rmMaxW1(st, q, from, p, false)); if (q !== p) { const fl = groupFlags(st, q, from, "coreFloorN").map(x => x.v || 1); if (fl.length) k = Math.min(k, Math.max(0, totalCores(st, q, from) - Math.max(...fl))); } if (k <= 0) break;
      const nrm = Math.min(k, Math.max(0, from.cores - rmFloorW1(st, q, from, p).ns)); from.cores -= nrm; to.cores += nrm; if (k > nrm && pl.soul === from.uid) pl.soul = to.uid;
      log(st, p, `${cnameFc(from)} のコア${k}個を ${cnameFc(to)} へ移動`); ctx.did = true; ruleProcess(st); break;
    }
    case "selJoinW1": ctx.sel = [...new Set((ctx.sel0 || []).concat(ctx.sel || []))]; ctx.did = ctx.sel.length > 0; break;  // 9期 W1 部品 selJoinW1：控えた対象（selSave）と今の対象をあわせて対象にする（「さらに、この効果をもう1度だけ発揮できる。この効果でBP0になった〜」BS40-RV010）
    case "burstSteal": {  // W5：直前に破棄した相手のバーストの、バースト効果を自分が発揮する（カードの召喚/配置はできない。BS34-054）
      const c = ctx.burstGone; ctx.did = false; if (!c) break;
      const bab = face(c.no, c.side).abilities.find(a => a.kind === "event" && a.zone === "burst" && a.steps); if (!bab) break;
      const steps = bab.steps.filter((t, i, a) => !(t.op === "may" && t.burst) && t.op !== "burstOpen" && t.op !== "selSrc" && !(t.op === "summon" && (a[i - 1] || {}).op === "selSrc"));
      log(st, p, `${face(c.no, c.side).name} のバースト効果を自分が発揮する`);
      queueAbility(st, p, {uid: c.uid, no: c.no, side: c.side}, Object.assign({}, bab, {steps, granted: true, once: false, pre: null}), "バースト効果");
      st.windows.splice(1, 0, ...(st.pend || [])); st.pend = []; ctx.did = true; break;
    }
    case "flipTop": {  // W5：デッキの1番上のカードをひっくり返して見せる（BS33-045。表向きのまま残ることの扱いは無い＝推定）
      const q2 = s.who === "op" ? other(p) : p, c = st.players[q2].deck[0];
      if (c) { c.faceUp = true; log(st, p, `${q2 === p ? "自分" : "相手"}のデッキの1番上：${face(c.no).name}`); ctx.did = true; } else ctx.did = false;
      break;
    }
    case "bunOpen": {  // W5：指定した分身スピリットを表にする。スピリットカードならこのあと召喚（ctx.sel）、ほかは破棄（BS33-076）
      const u = (ctx.sel || [])[0], pl = st.players[p], fc = pl.field.find(x => x.uid === u && x.bunCard);
      if (!fc) { ctx.sel = []; ctx.did = false; break; }
      const c = fc.bunCard, fa = face(c.no, c.side || "A"); leaveField(st, p, fc.uid, "trash"); log(st, p, `分身スピリットを表にした：${fa.name}`);
      ctx.sel = fa.kind === "spirit" && !fa.brave ? [c.uid] : []; ctx.did = !!ctx.sel.length; break;
    }
    case "oppTrashSame": {  // W5：指定した相手のトラッシュのカードと同じカード名のカード n 枚までをデッキの下に戻す（BS34-076。上限まで戻す）
      const q2 = other(p), pl = st.players[q2], c0 = pl.trash.find(x => x.uid === (ctx.sel || [])[0]); ctx.did = false; if (!c0) break;
      const nm = face(c0.no).name, got = pl.trash.filter(x => face(x.no).name === nm).slice(0, s.n || 3);
      pl.trash = pl.trash.filter(x => !got.includes(x)); pl.deck.push(...got); log(st, p, `相手のトラッシュの ${nm} ${got.length}枚をデッキの下に戻した`); ctx.did = got.length > 0; break;
    }
    case "symAddN": {  // W5：このスピリットにシンボル v を n（直前の count）個追加（このターン中）
      const me = st.players[p].field.find(x => x.uid === A.src), k = ctx.mult || 0; ctx.did = false;
      if (me && k > 0) { (me.fx = me.fx || []).push({k: "sym", v: s.v.repeat(k).split(""), dur: "turn", by: p}); log(st, p, `${cnameFc(me)}：${s.v}シンボル${k}つ追加（このターン中）`); ctx.did = true; }
      break;
    }
    case "reAtkSelf": { st.reAtk = {uid: A.src, turn: st.turn, p, bn: st.battleSeq}; log(st, p, `${face(A.no, A.side).name}：このスピリットは、続けてもう1回だけアタックできる`); ctx.did = true; break; }  // 8期 BS38-CP01（9期の st.reAtk を使う）
    case "temotoOpen": {  // 8期 BS38-XX02：選んだ手札をオープンして手元に置く（枚数は ctx.mult）
      const pl = st.players[p]; let k = 0; const got = [];
      for (const u of ctx.sel || []) { const c = pl.hand.find(x => x.uid === u); if (!c || c.temoto) continue; c.temoto = true; pl.revealed.push(c.uid); got.push(c); k++; }
      if (got.length) { log(st, p, `${got.map(c => face(c.no).name).join("・")} をオープンして手元に置いた`); fx(st, "open", p, got); }
      ctx.mult = k; ctx.temotoNew = got.map(c => c.uid); ctx.did = k > 0; break;
    }
    case "accelFree": {  // 8期 BS38-XX02：この効果でオープンしたカードの【アクセル】を、コストを支払わずに発揮できる
      const pl = st.players[p], list = [];
      for (const u of ctx.temotoNew || []) { const c = pl.hand.find(x => x.uid === u); if (!c) continue; const ab = face(c.no, c.side || "A").abilities.find(a => a.accel && a.steps && !a.manual); if (ab) list.push([c, ab]); }
      for (const [c, ab] of list) {
        const steps = [{op: "may", what: `${face(c.no, c.side || "A").name} の【アクセル】をコストを支払わずに発揮する`}, {op: "ifdid"}].concat(ab.steps.filter(t => t.op !== "pay"));
        (st.pend = st.pend || []).push({player: p, reason: `${face(c.no, c.side || "A").name} の【アクセル】`, auto: {src: c.uid, no: c.no, side: c.side || "A", pc: 0, ctx: {sel: [], did: true, open: []}, inline: {steps, text: "【アクセル】をコストを支払わずに発揮する"}}});
      }
      st.windows.splice(1, 0, ...(st.pend || [])); st.pend = []; ctx.did = list.length > 0; break;
    }
    case "burstHandAll": {  // 8期 BS38-X06：手札のバースト効果を持つカード（選んだもの）の効果を、条件を無視して順に発動する
      const pl = st.players[p], list = [];
      for (const u of ctx.sel || []) { const c = pl.hand.find(x => x.uid === u); if (!c || c.queued) continue; const ab = face(c.no, c.side || "A").abilities.find(a => a.zone === "burst" && a.kind === "event" && a.steps); if (ab) list.push([c, ab]); }
      for (const [c, ab] of list) { const w = queueAbility(st, p, c, ab, "バースト"); if (w && w.auto) { w.auto.burst = c.uid; w.auto.handBurst = true; w.burstLast = true; c.queued = true; if (w.auto.ctx) w.auto.ctx.handBurst = true; } }
      st.windows.splice(1, 0, ...(st.pend || [])); st.pend = []; ctx.did = list.length > 0; break;
    }
    case "selBurstCard": {  // 8期 BS38-CP04：このバースト発動時に消滅/破壊された、自分のトラッシュのアルティメット
      const be = st.burstEv && st.burstEv[p], u = be && be.card && be.card.uid, c = u && st.players[p].trash.find(x => x.uid === u);
      ctx.sel = c && face(c.no, c.side || "A").kind === "ultimate" ? [c.uid] : []; ctx.did = ctx.sel.length > 0; break;
    }
    case "noUntapEnds": {  // 8期 BS38-RV037：『自分のエンドステップ』を n 回行うまで回復できない
      let k = 0; for (const u of ctx.sel || []) { try { const [q2, z, fc] = cardAt(st, u); if (z !== "field") continue; fc.noUntapEnds = {p, left: s.n}; log(st, p, `${cnameFc(fc)} は自分のエンドステップを${s.n}回行うまで回復できない`); k++; } catch (e) {} } ctx.did = k > 0; break;
    }
    case "deckCores": { st.players[p].deckCores = (st.players[p].deckCores || 0) + s.n; log(st, p, `ボイドからコア${s.n}個をデッキの横に置いた`); ctx.did = true; break; }
    case "sdEach": {  // W5：自分の赤/紫/緑/白/黄/青のアルティメットが持つ【ソウルドライブ】1つずつを発揮させる（BS34-XX01。色ごとに場の先頭の1体＝推定）
      const used = new Set(), list = [];
      for (const col of "赤紫緑白黄青") for (const fc of st.players[p].field) {
        const fa = face(fc.no, fc.side); if (used.has(fc.uid) || fa.kind !== "ultimate" || fa.name === s.notName || (s.name && (fa.name !== s.name || list.length)) || !(fa.attributes || "").includes(col)) continue;
        let body = null; for (const ab of fa.abilities) { const st0 = ab.steps || [], e = st0.findIndex(t => t.op === "sdDone"), b = st0.findIndex(t => t.op === "soulmove" && t.to === "removed"); if (b >= 0 && e > b) { body = st0.slice(st0[b + 1] && st0[b + 1].op === "ifdid" ? b + 2 : b + 1, e); break; } }
        if (!body || (s.one && list.length)) continue; used.add(fc.uid); list.push([fc, body]); break;
      }
      for (const [fc, body] of list) { log(st, p, `${cnameFc(fc)} の【ソウルドライブ】を発揮させる`); queueAbility(st, p, {uid: fc.uid, no: fc.no, side: fc.side || "A"}, {steps: body.concat({op: "sdDone"}), text: "【ソウルドライブ】", id: undefined, kind: "trigger"}, "ソウルドライブ"); }
      st.windows.splice(1, 0, ...(st.pend || [])); st.pend = []; ctx.did = list.length > 0; break;
    }
    case "symOfSel": { let k = 0; for (const u of ctx.sel || []) { try { const at = cardAt(st, u); k += symsOf(at[2], st).length; } catch (e) {} } ctx.mult = k; break; }  // W5：指定したスピリット/アルティメットのシンボルの数
    case "lotMill": {  // W5：デッキの上から1枚破棄して、その種類を ctx.lot に（BS34-067）
      const pl = st.players[p], c = pl.deck.shift(); ctx.did = !!c; if (!c) break;
      pl.trash.push(c); fx(st, "mill", p, [c]); millFireW1(st, p, [c], p); const fa = face(c.no); log(st, p, `デッキの上から ${fa.name} を破棄`);
      ctx.lot = fa.kind === "magic" ? "magic" : fa.kind === "spirit" && !fa.brave && (fa.families || []).includes(s.fam) ? "fam" : "other"; ctx.lotUid = c.uid; break;
    }
    case "lotBack": { const pl = st.players[p], c = pl.trash.find(x => x.uid === ctx.lotUid); if (c) { pl.trash = pl.trash.filter(x => x !== c); pl.hand.push(c); log(st, p, `${face(c.no).name} を手札にした`); } break; }
    case "colorNone": ctx.colorNone = true; log(st, p, "このマジックの色は無いものとして扱う"); break;  // W5（BS34-074）
    case "battleMagicBan": { if (st.battle) { (st.battle.magicBan = st.battle.magicBan || {})[other(p)] = s.v; log(st, p, `このバトル中、相手はコスト${s.v}のマジックカードを使えない`); ctx.did = true; } else ctx.did = false; break; }  // 部品 battleMagicBan：このバトル中、相手はコスト v のマジックカードを使えない（3期 リボル・アームズ）
    case "untilRuleW1": {  // 9期 W1 部品 untilRuleW1：ターンをまたぐ決まり r（turnRule と同じ形。tgt all も）を、until まで続ける（opEnd＝次の『相手のエンドステップ』の終わりまで・myStart＝次の『自分のスタートステップ』の前まで。BS40-CP01・CP03・BS41-CP07）
      const r = Object.assign({}, s.r); (st.untilW1 = st.untilW1 || []).push({r, p, until: s.until, src: A.src, no: A.no, side: A.side, text: s.text || r.k});
      (st.turnRules = (st.turnRules || []).filter(x => x.turn === st.turn)).push(Object.assign({}, r, {p, turn: st.turn, src: A.src, no: A.no, side: A.side, text: s.text})); log(st, p, `${s.until === "opEnd" ? "次の相手のエンドステップまで" : "次の自分のスタートステップまで"}：${s.text || r.k}`); ctx.did = true; break;
    }
    case "trashCoreToSelW1": {  // 9期 W1 部品 trashCoreToSelW1：自分のトラッシュのソウルコア以外のコアを、選んだ自分のスピリット1体に n 個（"num"＝直前の num で選んだ数）置く（BS40-009「トラッシュにあるソウルコア以外のコアすべてを自分のスピリットに好きなだけ置く」）
      const pl = st.players[p], fc = pl.field.find(x => x.uid === (ctx.sel || [])[0]); let k = s.n === "num" ? (ctx.num || 0) : (s.n || 0); k = Math.min(k, pl.cores.trash);
      if (!fc || k <= 0) { ctx.did = false; break; } pl.cores.trash -= k; fc.cores += k + corePlus(st, p, fc); log(st, p, `トラッシュのコア${k}個を ${cnameFc(fc)} へ`); ctx.did = true; break;
    }
    case "coreStepUndoW1": { const pl = st.players[p]; if (st.step === "core" && st.active === p && pl.cores.reserve > 0) { pl.cores.reserve--; log(st, p, "コアステップで増やしたコア1個をボイドへ戻す（コアを増やすかわりに）"); ctx.did = true; } else ctx.did = false; break; }  // 9期 W1 部品 coreStepUndoW1：「（コアステップで）コアを増やすかわりに〜」：増えたリザーブのコア1個をボイドへ戻す（BS40-042。推定：コアステップの1個を取り消す形。戻せなければ ifdid で止まる）
    case "coreAgainW1": (st.coreAgainW1 = {p, turn: st.turn}); log(st, p, "このあと、もう1回コアステップを行う"); ctx.did = true; break;  // 9期 W1 部品 coreAgainW1：「『自分のコアステップ』を2回続けて行う」：このコアステップの処理が終わったら、もう1回コアステップを行う（BS40-042）
    case "selLoad": ctx.sel = (ctx.sel0 || []).slice(); ctx.did = ctx.sel.length > 0; break;  // 部品 selLoad：控えた対象を、また選んでいるものにする（3期 バーニングサン「そのスピリットを回復させる」）
    case "fuseSelfTo": {  // 部品 fuseSelfTo：スピリット状態のこのブレイヴを、出来事のスピリット（to ev）に合体させる（3期 モクバオー）
      const pl = st.players[p], sc = pl.field.find(x => x.uid === A.src), host = pl.field.find(x => x.uid === ctx.ev); ctx.did = false;
      if (!sc || !host || sc === host || !face(sc.no, sc.side).brave) break;
      const why = fuseBlock(st, p, host, face(sc.no, sc.side)); if (why) { log(st, p, `${face(sc.no, sc.side).name}：${why}`); break; }
      fuseMove(st, p, sc, host.uid); ctx.did = true; break;
    }
    case "dieBraveKeep": {  // 部品 dieBraveKeep：『破壊時』合体していたブレイヴを（回復状態で）フィールドに残し、スピリットだけを手札に戻す（3期 ポッポール）。ブレイヴがトラッシュに行っていたら、リザーブからLv1コストのコアを置いて残す（推定）
      const pl = st.players[p], sid = s.of === "ev" ? ctx.ev : A.src, d = (st.lastDestroy || {})[sid] || {}, bu = d.brv; ctx.did = false;
      if (bu) { const onF = pl.field.find(x => x.uid === bu);
        if (onF) { if (s.state === "up") onF.state = "up"; log(st, p, `${cnameFc(onF)} は回復状態でフィールドに残った`); }
        else { const tc = pl.trash.find(x => x.uid === bu); if (tc) { const need = lv1Cost(newFieldCard(tc, p)); if (pl.cores.reserve >= need) { moveCard(st, bu, "field", p, {reserve: need}); const f2 = pl.field.find(x => x.uid === bu); if (f2) f2.state = "up"; log(st, p, `${face(tc.no, tc.side || "A").name} を回復状態でフィールドに残した（コア${need}個）`); } else log(st, p, `${face(tc.no, tc.side || "A").name}：残すのに置くコアが足りない`); } } }
      const hc = pl.trash.find(x => x.uid === sid); if (hc) { moveCard(st, hc.uid, "hand", p); log(st, p, `${face(hc.no, hc.side || "A").name} を手札に戻した`); ctx.did = true; }
      break;
    }
    case "evTrashToHand": { const pl = st.players[p], c = pl.trash.find(x => x.uid === ctx.ev); ctx.did = !!c; if (c) { moveCard(st, c.uid, "hand", p); log(st, p, `${face(c.no, c.side || "A").name} をトラッシュから手札に戻した`); } break; }  // 部品 evTrashToHand：破壊された（出来事の）カードを手札に戻す（3期 光の聖剣）
    case "refreshCap": { (st.refreshCap = st.refreshCap || {})[other(p)] = s.n; log(st, p, `相手は次のリフレッシュステップで、トラッシュのコアを${s.n}個しかリザーブに戻せない`); break; }  // 部品 refreshCap（3期 海王神龍トライ・メルクリウス）
    case "selHost": { const host = st.players[p].field.find(x => x.brv && x.brv.uid === A.src); ctx.sel = host ? [host.uid] : []; ctx.did = !!host; if (!host) log(st, p, "このブレイヴと合体しているスピリットがいない"); break; }  // 部品 selHost：このブレイヴと合体しているスピリット（3期 剣聖姫ツル）
    case "symCmpLife": {  // 部品 symCmpLife：ブロックしたスピリットとシンボルの数を比べ、多い分だけ相手のライフのコアをリザーブへ（3期 輝竜シャイン・ブレイザー）
      const me = st.players[p].field.find(x => x.uid === A.src), b = st.battle && st.battle.blocker; let foe = null; try { foe = b && cardAt(st, b)[2]; } catch (e) {}
      ctx.did = false; ctx.mult = 0; if (!me || !foe) break;
      let mine = symsOf(me, st).length; if (s.plus) mine += countUids(st, p, selCands(st, p, {who: "me", type: "spirit", f: s.plus}));
      const d = mine - symsOf(foe, st).length; log(st, p, `シンボルの数を比べた：${mine} 対 ${symsOf(foe, st).length}`);
      ctx.mult = Math.max(0, d); ctx.did = d > 0;  // 続く life（mult）で減らす
      break; }
    case "cancelMagic": {  // W6(8期)：使われた相手のマジック（uid）の効果を無効にする（BS37-X03）
      const hit = w => w.auto && w.auto.src === s.uid; st.windows = st.windows.filter((w, i) => i === 0 || !hit(w)); st.pend = (st.pend || []).filter(w => !hit(w)); log(st, p, "相手のマジックの効果を無効にした"); ctx.did = true; break;
    }
    case "endTurnSoon": if (st.active !== p) { st.endTurnNow = st.turn; log(st, p, "効果で、このターンを終了する（今の処理の後）"); ctx.did = true; } else ctx.did = false; break;  // W6(8期)：相手のターンなら、処理の後でターンを終了させる（BS37-X06）
    case "noTrashReturnNext": st.noRefreshTrash = {p: other(p), turn: st.turn + 1}; log(st, p, "相手は次のリフレッシュステップで、トラッシュのコアをリザーブに戻せない"); ctx.did = true; break;  // W6(8期)（P16-21）
    case "skipRefreshNext": st.skipRefreshP = {p: other(p), turn: st.turn + 1}; log(st, p, "相手は次のターンのリフレッシュステップを行えない"); ctx.did = true; break;  // 部品 skipRefreshNext（7期 BS33-X06）
    case "skipMainNext": st.skipMainP = {p: other(p), turn: st.turn + 1}; log(st, p, "相手は次のターンのメインステップを行えない"); ctx.did = true; break;  // 部品 skipMainNext（4期 BS18-054）
    case "deckPeek": { const q2 = s.who === "op" ? other(p) : p; const dk = st.players[q2].deck; const c = dk[(s.n || 1) - 1]; if (c) { st.log.push({turn: st.turn, p, priv: p, msg: `${s.who === "op" ? "相手" : "自分"}のデッキの上から${s.n || 1}枚目を見た：${face(c.no, c.side || "A").name}`}); if (st.log.length > 400) st.log.splice(0, st.log.length - 400); } ctx.did = !!c; break; }  // 部品 deckPeek：デッキの上からn枚目を見る（見た本人のログにだけ出す。6期 BS26-021）
    case "retalW10": {  // 10期 R BS47-RV004
      const b = st.battle, q9 = other(p), at = b && b.player === q9 && st.players[q9].field.find(x => x.uid === b.attacker); ctx.did = !!at; if (!at) break;
      if (A.burst || (A.inline && A.inline.burst) || (abilityOf(A.no, A.side, A.ab) || {}).burst) destroyCard(st, p, at.uid, "（効果）"); else st.retalW10 = {p, uid: at.uid, turn: st.turn}; break; }
    case "negWhiteW10": {  // 10期 BS46-030：「創界神ヘラ」の【神技】で発揮したとき、発揮中の白の【アクセル】/マジックの効果1つを選んで無効にする
      ctx.did = false; if (face(A.no, A.side || "A").name !== "創界神ヘラ") break;
      const live = Object.keys(st.whiteW10 || {}).filter(u => whiteLiveW10(st, u)); const u9 = (ctx.sel || []).find(u => live.includes(u));
      if (!u9) break; whiteCancelW10(st, u9); log(st, p, `発揮中の ${st.whiteW10[u9].name} の効果を無効にした`); delete st.whiteW10[u9]; ctx.did = true; break; }
    case "pickWhiteW10": { const pick = (st.ans10 || {}).white || []; ctx.sel = A.white10 ? A.white10.live.filter((u, i) => pick.includes(A.white10.names[i])) : []; break; }
    case "mirrorStepsW10": st.mirrorW10 = {p, turn: st.turn + 1}; log(st, p, "次の相手のコア・ドロー・リフレッシュステップに、自分も同じステップを行う"); ctx.did = true; break;  // 10期 R BS47-X04
    case "allArmedExtraW10": {  // 10期 R BS47-X08
      const u9 = st.players[p].field.filter(x => ["spirit", "ultimate"].includes(face(x.no, x.side).kind));
      ctx.did = u9.length > 0 && u9.every(x => famsOf(st, p, x, face(x.no, x.side)).includes("武装"));
      if (ctx.did) { st.extraSteps = {turn: st.turn, p}; log(st, p, "このターン、アタックステップをもう1回行う"); } break; }
    case "usedHandBurstW10": { const pl9 = st.players[p], i = pl9.hand.findIndex(h => h.uid === A.src); if (i >= 0) pl9.trash.push(pl9.hand.splice(i, 1)[0]); ctx.did = true; break; }  // 手札から発動したバーストは、使い終わったらトラッシュへ
    case "handBurstW10": {  // 10期 R BS47-XX01：手札の［自分のライフ減少後］のバースト1つを発動する
      const pl9 = st.players[p], c9 = pl9.hand.find(h => h.uid === (ctx.sel || [])[0]); ctx.did = false; if (!c9) break;
      const ab9 = face(c9.no, c9.side || "A").abilities.find(a => a.burst && a.steps && a.ev && a.ev.ev === s.ev), steps9 = ab9.steps.filter(t => !(t.op === "may" && t.burst) && t.op !== "burstOpen");
      (st.pend = st.pend || []).push({player: p, reason: `${face(c9.no).name}：手札のバースト`, auto: {src: c9.uid, no: c9.no, side: c9.side || "A", burst: true, inline: {steps: steps9.concat([{op: "usedHandBurstW10"}]), text: ab9.text, burst: true}, pc: 0, ctx: {sel: [], did: true, open: []}}}); ctx.did = true; break; }
    case "godNegPayW10": { const fc = st.players[p].field.find(x => x.uid === A.src); ctx.did = false; if (!fc || (fc.cores || 0) < s.n) { A.pc = 1e9; break; } fc.cores -= s.n; (st.used = st.used || {})[`neg:${fc.uid}`] = st.turn; log(st, p, `${cnameFc(fc)}：コア${s.n}個をボイドに置いた`); ctx.did = true; break; }
    case "winGame": { finish(st, p, "効果で勝利"); ctx.did = true; break; }  // 部品 winGame（6期 BSC16-034「自分はゲームに勝利する」）
    case "extraTurn": { st.extraTurn = {turn: st.turn, p}; log(st, p, "このターン終了後、自分のターンを行う"); ctx.did = true; break; }  // 部品（6期 BS24-X01）：このターンの後にもう1ターン
    case "skipRefresh": { let n = 0; for (const u of ctx.sel || []) { try { const [q2, z, fc] = cardAt(st, u); if (z !== "field") continue; fc.skipRefresh = true; log(st, p, `${cnameFc(fc)} は次の持ち主のリフレッシュステップで回復できない`); n++; } catch (e) {} } ctx.did = n > 0; break; }  // 部品 skipRefresh：次の（持ち主の）リフレッシュステップで回復できない（3期 ジャノメ・シールダー）  // 部品：いまの対象を控える（「別の〜」・あとで使う）
    case "link":  // 部品：対象に、この効果の元のカードとの結び付きを付ける（noUntapBy：元が疲労中は回復しない／coresAs：元のコアの数として扱う）
      for (const [who, fc] of tg()) { fc[s.k] = A.src; log(st, who, `${cnameFc(fc)}：${s.text || s.k}`); n++; }
      ctx.did = n > 0; break;
    case "battleRule": if (st.battle && s.bp) { st.battle[s.k] = "bp"; break; }
    if (st.battle) { st.battle[s.k] = s.k === "unbSym" ? Object.assign({p}, s.v) : s.k === "noBurst" ? other(p) : s.k === "handBanF" ? Object.assign({}, s.v, {p: other(p), f: s.v.nxTappedCost ? {costIn: st.players[p].field.filter(x => face(x.no, x.side || "A").kind === "nexus" && x.state !== "up").map(x => face(x.no, x.side || "A").cost || 0).concat([-1])} : s.v.f}) : s.k === "handBanColor" && s.colors ? {p: other(p), colors: [...s.colors], kind: s.kind} : s.k === "handBanColor" ? {p: other(p), colors: [...new Set((st.lastMilled || []).flatMap(no => [...(face(no).attributes || "")]))]} : s.v === undefined ? true : s.v; log(st, p, `このバトル：${s.text || s.k}`); ctx.did = true; } else ctx.did = false; break;  // 部品：そのバトルだけの決まり（lvCompare など）  // handBanColor：このバトル中、相手は破棄したカードと同じ色の手札のカードを使えない（3期）
    case "coreTake": {  // 部品：誰の（who）・どこの（from を順に）コアを n 個、どこへ（to）。場は pick の順に1個ずつ
      let total = 0;
      if (s.need) {  // 部品 coreTake need：「〜のコアN個を置くことで」N個そろわないなら置かず、効果はここまで（2期 マインドブレイク）
        const q0 = s.who === "op" ? other(p) : p, pl0 = st.players[q0];
        const have = s.from.reduce((t, z) => t + (z === "reserve" || z === "trash" ? pl0.cores[z] : pl0.field.filter(x => (z === "nexus" ? ["nexus"] : z === "fieldAll" ? ["spirit", "token", "nexus", "ultimate"] : z === "fieldSU" ? ["spirit", "token", "ultimate"] : ["spirit", "token"]).includes(face(x.no, x.side).kind)).reduce((u, x) => u + (s.keepSoul === false ? totalCores(st, q0, x) : x.cores), 0)), 0);
        if (have < s.n) { log(st, p, `コア${s.n}個を置けない：効果はここまで`); A.pc = 1e9; ctx.did = false; break; }
      }
      for (const q of s.who === "both" ? [p, other(p)] : [s.who === "op" ? other(p) : p]) {
        const pl = st.players[q]; let left = s.n === "num" ? (ctx.num || 0) : s.n === "evN" ? (ctx.evN || 0) : s.n === "mult" ? (ctx.mult || 0) : s.n, got = 0;  // n mult：直前の count の数
        for (const z of s.from) {
          if (left <= 0) break;
          if (z === "reserve" || z === "trash") { const t = Math.min(left, pl.cores[z]); pl.cores[z] -= t; if (s.to !== "void" && s.to !== z) pl.cores[s.to] += t; left -= t; got += t;
            if (t) log(st, q, `${{reserve: "リザーブ", trash: "トラッシュ"}[z]}のコア${t}個を${{reserve: "リザーブ", trash: "トラッシュ", void: "ボイド"}[s.to]}へ`); continue; }
          const kinds = z === "nexus" ? ["nexus"] : z === "fieldAll" ? ["spirit", "token", "nexus", "ultimate"] : z === "fieldSU" ? ["spirit", "token", "ultimate"] : ["spirit", "token"];
          while (left > 0) {
            const keepSoul = s.keepSoul != null ? s.keepSoul : q === p;
            const cand = pl.field.filter(x => kinds.includes(face(x.no, x.side).kind) && (keepSoul ? x.cores : totalCores(st, q, x)) > 0 && !(q !== p && hasState(st, q, x, "noOpCoreMove")) && !(q !== p && s.to === "reserve" && hasState(st, q, x, "noOpCoreRsv")) && !hasState(st, q, x, "coreLock") && rmMaxW1(st, q, x, p, !!keepSoul) > 0 && !(s.notBlocker && st.battle && st.battle.blocker === x.uid));  /* 9期 W1 rmFloorW1 */  // notBlocker：ブロックしていないスピリットから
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
      const tot = totalCores(st, q2, fa); let k = s.n != null ? Math.min(s.n, tot) : Math.max(0, tot - (s.keep || 0)); k = Math.min(k, rmMaxW1(st, q2, fa, p, false)); const k0 = k; if (!k) { ctx.did = false; break; }  /* 9期 W1 rmFloorW1 */
      const nrm = Math.min(k, Math.max(0, fa.cores - rmFloorW1(st, q2, fa, p).ns)); fa.cores -= nrm; fb.cores += nrm; k -= nrm; if (k > 0 && pl.soul === fa.uid) pl.soul = fb.uid;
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
    case "batchUseW6": (st.batchUsedW6 = st.batchUsedW6 || {})[`${p}:${A.src}`] = `${st.turn}:${ctx.batchW6}`; ctx.did = true; break;  // 9期 W6：batchFreeW6 の印をつける
    case "selKillerW6": {  // 9期 W6 部品 selKillerW6：このカードを破壊した（BP比べの相手・効果のカード）／消滅させた（from vanish：効果のカード）相手のカードがまだフィールドにあれば対象に（CB01-008）
      const d = s.from === "vanish" ? (st.lastVanishW6 || {})[A.src] : (st.lastDestroy || {})[A.src], u = d ? (s.from === "vanish" ? d.src && d.src.uid : d.killerW6 || (d.src && d.src.uid)) : null; let at = null; try { at = u && cardAt(st, u); } catch (e) {}
      ctx.sel = at && at[1] === "field" && at[0] !== p ? [u] : []; ctx.did = ctx.sel.length > 0; break; }
    case "copyKillMagicW6": {  // 9期 W6 部品 copyKillMagicW6：このカードを破壊した／消滅させた（from vanish）相手のマジックの、その同じ効果を、自分がコストを払わずに発揮する（公式 Q12805〜12811：条件は自分のフィールドで見る・バースト効果ならバースト効果、払って発揮したフラッシュ効果ならフラッシュ効果だけ）
      const d = s.from === "vanish" ? (st.lastVanishW6 || {})[A.src] : (st.lastDestroy || {})[A.src], m = d && d.turn === st.turn ? d.magicW6 : null;
      if (!m) { log(st, p, "発揮できるマジックの効果が無い"); ctx.did = false; break; }
      const fa = face(m.no, m.side || "A"), ab0 = m.inline ? null : (fa.abilities || []).find(a => a.id === m.ab); let stp = m.inline ? m.inline.steps : ab0 && ab0.steps;
      if (!stp) { ctx.did = false; break; }
      if (ab0 && ab0.zone === "burst") { const iPay = stp.findIndex(t => t.op === "may" && t.payCost), iOpen = stp.findIndex(t => t.op === "burstOpen");
        if (iPay >= 0 && m.pc >= iPay) { const bf = stp.find(t => t.op === "burstFlash"), mab = fa.abilities.find(a => a.kind === "magic" && (a.timing || []).includes(bf ? bf.timing : "flash")); stp = mab ? mab.steps : []; }  // バーストのあと払って発揮したフラッシュ効果で：そのフラッシュ効果だけ（Q12809）
        else stp = stp.slice(iOpen + 1); }  // バースト効果で：バースト効果（その後コストを払えばフラッシュ効果も。Q12808）
      stp = (stp || []).filter(t => !["pay", "magicSelfEnd", "burstOpen"].includes(t.op));
      if (!stp.length) { ctx.did = false; break; }
      queueAbility(st, p, {uid: A.src, no: m.no, side: m.side || "A"}, {granted: true, kind: "trigger", steps: stp, text: `${fa.name} の同じ効果`, line: `${fa.name} の同じ効果`}, "（写し）"); st.windows.splice(1, 0, ...st.pend); st.pend = [];
      log(st, p, `${fa.name} の同じ効果を発揮する（コストは支払わない）`); ctx.did = true; break; }
    case "reviveBatchW6": {  // 9期 W6 部品 reviveBatchW6：この出来事と同時に破壊された自分のスピリット（f に合うもの・byOp：相手によって）すべてを、破壊されたときのコアで疲労状態でフィールドに戻す（CB01-038 ゾフィー）
      const pl = st.players[p], b = ctx.batchW6, us = pl.trash.filter(c => (st.deadBatchW6 || {})[c.uid] === b && ((st.lastDestroy || {})[c.uid] || {}).turn === st.turn && (!s.byOp || st.lastDestroy[c.uid].by !== p) && cardOk(st, p, null, face(c.no, c.side || "A"), s.f || {}, true)).map(c => c.uid);
      let k = 0; const ev0 = ctx.ev; for (const u of us) { ctx.ev = u; execStep(st, p, {op: "revive", tgt: "ev", mode: "all", tapped: true}, A); if (ctx.did) k++; } ctx.ev = ev0; ctx.did = k > 0; break; }
    case "runTrigW6": {  // 9期 W6 部品 runTrigW6：選んだトラッシュのカード（ctx.sel）の『trig』効果1つを、そのカードの効果として発揮する（CB01-051。巨顔石の森などでトラッシュの効果が使えなければ発揮しない：公式 Q23706）。推定：2つ以上あれば最初の1つ
      const u = (ctx.sel || [])[0]; let at = null; try { at = u && cardAt(st, u); } catch (e) {}
      if (!at || at[1] !== "trash" || ruleFlags(st, at[0], "trashLock").length) { ctx.did = false; break; }
      const abs = face(at[2].no, at[2].side || "A").abilities.filter(a => a.kind === "trigger" && a.steps && (a.trig || []).includes(s.trig)); if (!abs.length) { ctx.did = false; break; }
      queueAbility(st, p, {uid: u, no: at[2].no, side: at[2].side || "A"}, Object.assign({}, abs[0], {granted: true, once: false, lv: null}), TRIG_JA[s.trig] || s.trig); st.windows.splice(1, 0, ...st.pend); st.pend = []; ctx.did = true; break; }
    case "sideCoreW6": {  // 9期 W6 部品 sideCoreW6：このスピリットの「デッキの横のコア」（このスピリットの効果だけが使う数。fc.sideW6）。set：N個置く／take：N個取る（0個になったら ctx.sideZeroW6）。フィールドを離れたらなくなる（公式 Q12885）
      const me = st.players[p].field.find(x => x.uid === A.src); if (!me) { ctx.did = false; break; }
      if (s.set != null) { me.sideW6 = s.set; log(st, p, `${cnameFc(me)}：ボイドからコア${s.set}個をデッキの横に置いた`); ctx.did = true; break; }
      if ((me.sideW6 || 0) < (s.take || 1)) { ctx.did = false; ctx.sideZeroW6 = false; break; }
      me.sideW6 -= (s.take || 1); ctx.sideZeroW6 = me.sideW6 === 0; log(st, p, `${cnameFc(me)}：デッキの横のコア${s.take || 1}個を動かした（残り${me.sideW6}個）`); ctx.did = true; break; }
    case "revive": {  // 部品：破壊されたスピリット（tgt:"ev"／既定はこのカード）を、破壊されたときのコアで回復状態で戻す（mode keep1：1個だけ残しほかはトラッシュ／void1：1個ボイド、ほかは残す）
      const u = s.tgt === "ev" ? ctx.ev : s.tgt === "sel" ? (ctx.sel || [])[0] : A.src, pl = st.players[p], c = pl.trash.find(x => x.uid === u && (!s.f || cardOk(st, p, null, face(x.no, x.side || "A"), s.f, true))), dc = (st.deadCores || {})[u];  // tgt sel：この効果で破壊したスピリット（f に合うときだけ。7期 BS39-068）
      if (c && face(c.no).kind === "nexus") {  // ネクサスを「同じ状態で」戻す：破壊されたときのコア（リザーブにあるだけ）と状態で（3期 古の竜骨塚）
        const k = Math.min(dc ? dc.n : 0, pl.cores.reserve); moveCard(st, u, "field", p, {reserve: k}); const f2 = pl.field.find(x => x.uid === u); if (f2 && dc && dc.state) f2.state = dc.state; if (f2 && s.tapped) f2.state = "tapped"; if (f2 && s.up) f2.state = "up";  // tapped：疲労状態で残す（SD16-008。2026-12-15 直した：ネクサスは疲労にならず戻っていた）
        if (st.deadCores) delete st.deadCores[u]; log(st, p, `${face(c.no).name} をフィールドに戻した（コア${k}個）`); ctx.did = true; break;
      }
      if (!c || !dc || !dc.n) { ctx.did = false; break; }
      const nn = dc.n, keep = s.mode === "keep1" ? 1 : s.mode === "all" ? nn : nn - 1;  // mode all：コアをそのまま戻す
      if (keep < 1 || pl.cores.reserve < nn - (dc.soul && pl.soul === "reserve" ? 1 : 0)) { log(st, p, `${face(c.no).name}：戻すのに使うコアが足りない`); ctx.did = false; break; }
      moveCard(st, u, "field", p, {reserve: keep}); kouRestore(st, p, u); if (s.tapped) { const f2 = pl.field.find(x => x.uid === u); if (f2) f2.state = "tapped"; }  if (s.sameK2 && dc.state) { const f2 = pl.field.find(x => x.uid === u); if (f2) f2.state = dc.state; }  // 9期 K2 revive の sameK2：「同じ状態で」破壊されたときの状態（疲労／回復）のまま（BS42-025）  // tapped：疲労状態で戻る（2026-12-09 トラッシュのカードの方を疲労にしていて、回復状態で戻っていた）
      const rest = nn - keep;
      if (s.mode === "keep1" || s.mode === "trash1") { const t = Math.min(rest, pl.cores.reserve); pl.cores.reserve -= t; pl.cores.trash += t; } else { pl.cores.reserve -= Math.min(rest, pl.cores.reserve); }  // trash1：1個だけトラッシュ、ほかは残す（2期 花の宮殿）
      delete st.deadCores[u];
      log(st, p, `${face(c.no).name} を${s.tapped ? "疲労" : "回復"}状態でフィールドに戻した（コア${keep}個）`); fx(st, "move", p, [c], {from: "trash", to: "field"}); ctx.did = true; break;
    }
    case "temoto": {  // 部品：手元（act put：選んだ手札を見せたまま手元に置く／discard：who の手元のカードすべてを破棄し、枚数を mult に）
      st.temoto = st.temoto || {};
      if (s.act === "put" && s.from === "picked") ctx.sel = (ctx.lastPicked || []).filter(u => st.players[p].hand.some(c => c.uid === u));  // from picked：直前にオープンから手札に加えたカード（6期）
      if (s.act === "put") { for (const u of ctx.sel || []) { const h = st.players[p].hand.find(c => c.uid === u); if (h) h.temoto = true; } st.temoto[p] = (st.temoto[p] || []).concat(ctx.sel || []); if ((ctx.sel || []).length) log(st, p, "手元に置いた（手札と同じように使える）：" + ctx.sel.map(u => cname(st, u)).join("・")); ctx.did = (ctx.sel || []).length > 0; break; }
      const q2 = s.who === "op" ? other(p) : p, pl = st.players[q2]; let ids = [...new Set((st.temoto[q2] || []).filter(u => pl.hand.some(c => c.uid === u)).concat(pl.hand.filter(c => c.temoto).map(c => c.uid)))];  // 手元の2つの持ち方（st.temoto と c.temoto）を重ねて数えない
      if (s.type) ids = ids.filter(u => { const c = pl.hand.find(x => x.uid === u); return c && typeOk(face(c.no, c.side || "A").kind, s.type, {}); });  // type：その種類のカードだけ（7期 BS39-045）
      if (s.n != null) ids = ids.slice(0, Math.max(0, s.n));  // n：N枚だけ（6期 BS24-012。どれを破棄するかは自動）
      if (ids.length) { handMove(st, q2, ids, "trash"); st.temoto[q2] = (st.temoto[q2] || []).filter(u => !ids.includes(u)); } else log(st, p, "手元にカードが無い");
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
    case "burstDiscard": {  // 部品（4期）：`who`（me/op）のセットしているバースト1つを破棄する（「自分のバースト1つを破棄することで」のコストにも）
      const q2 = s.who === "op" ? other(p) : p, pl = st.players[q2], b = pl.burst;
      if (!b || b.open || b.queued) { ctx.did = false; break; }
      if (q2 !== p && burstSafe(st, q2)) { log(st, p, "セットしているバーストは破棄されない"); ctx.did = false; break; }  // 8期W3 setSafe
      if (s.notColor) { const fb = face(b.no, b.side || "A"); log(st, p, `相手のバーストを見る：${fb.name}`); if ((fb.attributes || "").includes(s.notColor)) { ctx.did = false; break; } }  // notColor：見て、その色以外のときだけ破棄（7期 BS36-054）
      if (q2 !== p && s.to !== "hand" && ((face(b.no, b.side || "A").abilities || []).some(ab => ab.zone === "burst" && ab.kind === "static" && (ab.steps || []).some(t => t.k === "burstOnBreak")) || ruleFlags(st, q2, "burstOnBreakRule").some(r => cardOk(st, q2, null, face(b.no, b.side || "A"), r.f || {}, true)))) {  // 部品 burstOnBreakRule（BS28-040）：f に合うバーストが相手によって破棄された時、バースト条件を無視して発動できる  // 部品 burstOnBreak（7期 BS45-006 ほか）：相手によって破棄された時、バースト条件を無視して発動できる（発動しなければ破棄）
        const bab = face(b.no, b.side || "A").abilities.find(ab => ab.kind === "event" && ab.zone === "burst");
        const w = bab && queueAbility(st, q2, b, bab, "バースト", null);
        if (w && w.auto) { w.auto.burst = b.uid; w.burstLast = true; b.queued = true; b.breakPend = true; log(st, q2, `バースト ${face(b.no, b.side || "A").name} は破棄されたので、バースト条件を無視して発動できる`); ctx.did = true; break; }
      }
      if ((face(b.no, b.side || "A").abilities || []).some(ab => ab.alsoBurst && (ab.steps || []).some(t => t.k === "trashImmune"))) { log(st, q2, "セットしているバーストは一切の効果を受けない"); ctx.did = false; break; }  // trashImmune alsoBurst（7期 BS43-071）
      if (q2 !== p && (face(b.no, b.side || "A").abilities || []).some(ab => ab.zone === "burst" && ab.kind === "static" && (ab.steps || []).some(t => t.k === "burstImmune" && (!t.c || condOk(st, q2, t.c, b.uid))))) { log(st, q2, "セットしているバーストは相手の効果を受けない"); ctx.did = false; break; }  // 部品 burstImmune（7期 BS44-012 ほか）
      if (s.to !== "hand" && ruleFlags(st, q2, "burstKeep").length) { log(st, q2, "効果で、バーストは破棄されない"); ctx.did = false; break; }
      const c = pl.burst, z = s.to === "hand" ? "hand" : s.to === "deck_bottom" ? "deck_bottom" : "trash"; moveCard(st, c.uid, z); log(st, p, `${q2 === p ? "自分" : "相手"}のバースト ${face(c.no).name} を${z === "hand" ? "手札に戻した" : "破棄"}`); fx(st, "move", q2, [c], {from: "burst", to: z}); ctx.did = true;
      if (z === "trash") { fireEvent(st, "burst_trashed", {owner: q2, by: p, card: c}); flushPend(st); }  // 部品 burst_trashed（BS28-043）：セットしていたバーストが破棄された（トラッシュのそのカードの zone trash 効果）
      break;  // to hand：バーストを手札に戻す（6期 BSC15-007）
    }
    case "burstHand": {  // 部品 burstHand（BS25-006）：選んだ手札のバースト効果を持つカードを、バースト条件を無視して発動する（手札からのバースト。A.handBurst で burstOpen が手札から出す）
      const pl = st.players[p], c = pl.hand.find(x => x.uid === (ctx.sel || [])[0]); ctx.did = false;
      if (!c) break;
      const fa = face(c.no, c.side || "A"), bab = fa.abilities.find(a => a.kind === "event" && a.zone === "burst");
      if (!bab) { log(st, p, `${fa.name}：バースト効果を持たない`); break; }
      if (ruleFlags(st, p, "noBurst").some(r => (!r.c || condOk(st, r.p || other(p), r.c)) && (!r.f || cardOk(st, p, null, fa, r.f, true))) || (st.battle && st.battle.noBurst === p) || ruleFlags(st, p, "noBurstCost").some(r => r.v === fa.cost) || costBanNexus(st, p, fa.cost, "burst")) { log(st, p, "相手の効果で、バーストを発動できない"); break; }
      const w = queueAbility(st, p, c, bab, "バースト");
      if (w && w.auto) { w.auto.burst = c.uid; w.auto.handBurst = true; if (w.auto.ctx) w.auto.ctx.handBurst = true; c.queued = true; (st.burstEv = st.burstEv || {})[p] = {ev: bab.ev.ev, card: null}; }
      st.windows.splice(1, 0, ...(st.pend || [])); st.pend = [];
      ctx.did = !!w; break;
    }
    case "burstSet": {  // 部品（4期）：バーストが無いとき、カードをバーストとしてセットする。`from`：sel（選んだ手札）・self（このカード。破壊時はトラッシュから）・sel（フィールドの選んだスピリットも）。`needBurst`：バースト効果を持つものだけ
      const pl = st.players[p]; ctx.did = false;
      if (pl.burst) { log(st, p, "バーストがあるのでセットできない"); break; }
      if (ruleFlags(st, p, "noBurstSetW1").length) { log(st, p, "相手の効果で、バーストをセットできない"); break; }  // 9期 W1 決まり noBurstSetW1
      const u = s.from === "self" ? A.src : (ctx.sel || [])[0]; if (!u) break;
      let at = null; try { at = cardAt(st, u); } catch (e) {} if (!at || at[0] !== p || !["hand", "trash", "field"].includes(at[1])) break;
      if (!hasBurst(face(at[2].no))) { log(st, p, `${face(at[2].no).name}：バースト効果を持たないのでセットできない`); break; }
      moveCard(st, u, "burst", p); log(st, p, "カード1枚をバーストとしてセット"); fireEvent(st, "burst_set", {owner: p, by: p}); ctx.did = true; break;
    }
    case "trash2rsv": {  // 部品 trash2rsv（4期）：自分のトラッシュのコアすべてをリザーブへ（「フィールド/リザーブに好きなように置く」の推定：リザーブへ）
      const pl = st.players[p], k = pl.cores.trash; pl.cores.reserve += k; pl.cores.trash = 0; if (pl.soul === "trash") pl.soul = "reserve";
      log(st, p, `トラッシュのコア${k}個をリザーブへ`); ctx.did = k > 0; break;
    }
    case "burstForce": {  // 部品 burstForce（4期）：自分のセットしているバーストを、バースト条件を無視して発動させる。`f`：そのカードの絞り（例 紫）。`cond`：バースト条件の出来事がこれのときだけ（`reveal`：オープンして見せる・合わなければ `elseTo` へ）
      const pl = st.players[p], c = pl.burst; ctx.did = false;
      if (!c || c.open || c.queued) break;
      const fa = face(c.no, c.side || "A"), bab = fa.abilities.find(a => a.kind === "event" && a.zone === "burst");
      if (s.reveal) log(st, p, `自分のバーストをオープン：${fa.name}`);
      let bf = s.f || {}; if (s.likeSel) { let c0 = null; try { c0 = cardAt(st, (ctx.sel || [])[0])[2]; } catch (e) {} if (!c0) break; const f0 = face(c0.no, c0.side || "A"); bf = Object.assign({}, bf, {costMax: f0.cost || 0, colorIn: [...(f0.attributes || "")].filter(ch => "赤紫緑白黄青".includes(ch))}); }  // likeSel：選んだ（戻した）カードのコスト以下で同じ色（5期 X13-17）
      const fits = !!bab && (!s.cond || bab.ev.ev === s.cond) && (!s.sOnly || bab.sburst) && cardOk(st, p, null, fa, bf);
      if (!fits) { if (s.elseTo) { moveCard(st, c.uid, s.elseTo, p); log(st, p, `${fa.name} を${ZONE_JA[s.elseTo] || s.elseTo}へ`); fx(st, "move", p, [c], {from: "burst", to: s.elseTo}); } break; }
      if (ruleFlags(st, p, "noBurst").some(r => (!r.c || condOk(st, r.p || other(p), r.c)) && (!r.f || cardOk(st, p, null, fa, r.f, true))) || (st.battle && st.battle.noBurst === p) || ruleFlags(st, p, "noBurstCost").some(r => r.v === fa.cost) || costBanNexus(st, p, fa.cost, "burst")) { log(st, p, "相手の効果で、バーストを発動できない"); break; }
      const w = queueAbility(st, p, c, bab, "バースト");
      const before = s.killLife ? st.players[other(p)].field.filter(x => isSpK(face(x.no, x.side).kind)).map(x => x.uid) : null;  // 部品 burstForce の killLife（W6 BSC21-X01）
      if (w && w.auto && s.qidou) { w.auto.ctx.qidou = true; st.qidouUid = c.uid; }  // 部品 qidou：【起導】で発動した
      if (w && w.auto && s.allTarget) w.auto.ctx.allTarget = true;  // W5：発揮するバースト効果の対象が1体なら、すべてにする（BS33-X05）
      if (w && w.auto && s.lifeAs && fa.name.includes(s.lifeAs.name)) w.auto.ctx.lifeAs = s.lifeAs.v;  // W5：発動したバーストは、自分のライフを v として扱う（BS34-006）
      if (w && w.auto) { w.auto.burst = c.uid; c.queued = true; (st.burstEv = st.burstEv || {})[p] = {ev: bab.ev.ev, card: null}; }
      const nw = (st.pend || []).length; st.windows.splice(1, 0, ...(st.pend || [])); st.pend = [];
      if (w && before) st.windows.splice(1 + nw, 0, {player: p, reason: `${face(A.no, A.side).name}：バーストの後の処理`, auto: {src: A.src, no: A.no, side: A.side, inline: {steps: [{op: "qidouKill", before}, {op: "life", who: "op", n: 1, to: "reserve", mult: true}], text: "そのバースト効果で消滅/破壊した相手のスピリット1体につき、相手のライフのコア1個をリザーブに置く"}, pc: 0, ctx: {sel: [], did: true, open: []}}});
      ctx.did = !!w; break;
    }
    case "burstRun": {  // 部品 burstRun（4期）：カードのバースト効果（本文）だけを発揮する。`from`：sel（選んだ手札のマジック。`pay`：そのコストを支払う・使ったらトラッシュへ）／last（直前に発動したバースト。もう1度）
      const pl = st.players[p]; let n = 0;
      const uids = s.from === "last" ? (st.lastBurst && st.lastBurst.p === p ? [st.lastBurst.uid] : []) : (ctx.sel || []);
      for (const u of uids) {
        let at; try { at = cardAt(st, u); } catch (e) { continue; } const c = at[2], fa = face(c.no, c.side || "A"), bab = fa.abilities.find(a => a.kind === "event" && a.zone === "burst" && a.steps);
        if (!bab) continue;
        if (s.pay) { const cost = payCost(st, p, c.no, c.side || "A")[0]; if (pl.cores.reserve < cost) { log(st, p, `${fa.name}：コスト${cost}を支払えない`); continue; } pl.cores.reserve -= cost; pl.cores.trash += cost; log(st, p, `${fa.name}：コスト${cost}を支払った`); }
        if (at[1] === "hand") { moveCard(st, u, "trash", p); fx(st, "move", p, [c], {from: "hand", to: "trash", used: true}); }
        const steps = bab.steps.filter(t => !(t.op === "may" && t.burst) && t.op !== "burstOpen");
        log(st, p, `${fa.name} のバースト効果を発揮`);
        queueAbility(st, p, {uid: c.uid, no: c.no, side: c.side || "A"}, Object.assign({}, bab, {steps, granted: true, once: false, pre: null}), "バースト効果"); n++;
      }
      st.windows.splice(1, 0, ...(st.pend || [])); st.pend = [];
      ctx.did = n > 0; break;
    }
    case "burstReveal": {  // 部品（4期）：`who` のバーストをオープンし、`f`（`kind`）に合えば `hit`（hand／trash／keep）、合わなければ `miss` へ。`peek`：見るだけ
      const q2 = s.who === "op" ? other(p) : p, pl = st.players[q2], b = pl.burst; ctx.did = false;
      if (!b || b.open) break;
      const fa = face(b.no), ok = (!s.kinds || (s.kinds.includes(fa.kind) && !fa.brave)) && (!s.kind || fa.kind === s.kind || (s.kind === "spirit" && fa.kind === "spirit")) && cardOk(st, q2, null, fa, s.f || {}) && (!s.cond || (fa.abilities || []).some(a => a.zone === "burst" && a.burst === s.cond));  // cond：バースト条件（5期 BS22-015）
      log(st, p, `${q2 === p ? "自分" : "相手"}のバーストをオープン：${fa.name}`); ctx.revealed = b.no;
      const to = s.peek ? "keep" : ok ? s.hit : s.miss;
      if (to === "hand") { moveCard(st, b.uid, "hand", q2); log(st, p, `${fa.name} を手札に戻した`); }
      else if (to === "trash") { moveCard(st, b.uid, "trash", q2); log(st, p, `${fa.name} を破棄`); ctx.burstGone = {uid: b.uid, no: b.no, side: b.side || "A"}; }
      ctx.did = ok; break;
    }
    case "endbattle": {
      if (st.battle && !st.battle.ended) { st.battle.ended = true; log(st, p, "効果でバトルを終了する"); ctx.did = true; } else ctx.did = false;
      break;
    }
    case "kouboh": {
      if (st.battle) { const b = st.battle; b.kouboh = b.kouboh || []; if (!b.kouboh.includes(p)) b.kouboh.push(p); log(st, p, "【光芒】このバトル終了時、このバトルで使ったマジックを手札に戻す"); ctx.did = true; } else ctx.did = false;
      break;
    }
    case "magicField": {  // 部品 magicField（6期【タイプ：歌】）：このマジックカードを解決後に自分のフィールドに置く（効果は無く置かれているだけ）
      const r = st.resolving;
      if ((!r || !r.card) && st.players[p].burst && st.players[p].burst.uid === A.src && st.players[p].burst.open) { st.players[p].burst.stayW4 = true; ctx.did = true; break; }  // 9期 W4 で広げた：バーストで発揮したときは、バーストの後でトラッシュでなく自分のフィールドに置く（burstDone が見る。BSC31-056・057）
      if (!r || r.player !== p || !r.card) { ctx.did = false; break; }
      r.stay = "field"; ctx.did = true; break;
    }
    case "stayMagic": {  // 部品 stayMagic（5期）：このマジックカードをフィールドに置いたままにして、`steps`（決まり）を、`until`（出来事）が起きるまで効かせる
      const r = st.resolving; if (!r || r.player !== p || !r.card) { ctx.did = false; break; }
      r.stay = true; const uid = r.card.uid;
      for (const t of s.steps || []) if (t.op === "flag" && t.tgt === "rule") (st.longRules = st.longRules || []).push(Object.assign({}, t, {ks: [t.k], who: t.who || "both", p, left: 99999, stay: uid, name: face(A.no, A.side).name}));
      (st.stays = st.stays || []).push({uid, p, until: s.until, name: face(A.no, A.side).name}); ctx.did = true; break;
    }
    case "magicback": {
      const r = st.resolving;
      if (r && r.player === p && s.bottom) { r.toBottom = true; log(st, p, `${face(r.card.no).name} は効果の後でデッキの下に戻る`); ctx.did = true; } else  // 部品 magicback の bottom（9期 担当 K BS41-090）
      if (r && r.player === p) { r.toHand = true; if (s.temoto) r.temoto = true; log(st, p, `${face(r.card.no).name} は効果の後で手札に戻る`); ctx.did = true; } else ctx.did = false;
      break;
    }
    default: break;  // bpall（常時効果）など
  }
}
function actChoose(st, p, a) {
  if (st.prompt.gloria10) { st.battle.gloriaW10 = !!(a.cards || []).length; return battleNext(st, "resolve"); }
  if (st.prompt.what === "blkpair") {
    const pr = st.prompt, b = st.battle, i = pr.cands.indexOf((a.cards || [])[0]);
    if (i < 0) err("バトルするスピリットを1体選ぶ");
    b.blocker = b.pairIds[i]; const t = st.players[other(b.player)].field.find(x => x.uid === b.blocker);
    log(st, p, `ブロックしたスピリットの中から ${t ? cnameFc(t) : "1体"} とバトルする`);
    delete b.pair; delete b.pairIds; return battleNext(st, "flash2");
  }
  if (st.prompt.what === "blk2") {
    const pr = st.prompt, b = st.battle, i = pr.cands.indexOf((a.cards || [])[0]);
    if (i < 0) err("2体目のブロッカーを1体選ぶ");
    const t = st.players[p].field.find(x => x.uid === b.rentouIds[i]); delete b.rentouIds;
    return t ? blockSecond(st, p, t) : battleNext(st, "flash2");
  }
  if (st.prompt.what === "blkforce") {  // 部品 pickBlocker
    const pr = st.prompt, b = st.battle, idx = (a.cards || []).map(c => pr.cands.indexOf(c)).filter(i => i >= 0).slice(0, pr.n);
    const q = other(p), ids = idx.map(i => b.pickIds[i]); delete b.pickIds; b.picked = ids.length;
    if (!ids.length) return battleNext(st, "block");
    if (ids[1]) b.picked2 = ids[1];
    const t = st.players[q].field.find(x => x.uid === ids[0]), at = st.players[p].field.find(x => x.uid === b.attacker);
    if (!t) return battleNext(st, "block");
    log(st, p, `ブロックするスピリットを指定：${cnameFc(t)}`);
    payBlockCost(st, q, t, {}, at);
    return blockDo(st, q, t, face(t.no, t.side));
  }
  if (st.prompt.what === "order") return actOrderPick(st, p, a);
  const pr = st.prompt, w = st.windows[0], A = w.auto, ab = A.inline || abilityOf(A.no, A.side, A.ab), s = (A.repW1 || (A.prefix ? A.prefix.concat(ab.steps) : ab.steps))[A.pc];  // A.repW1（9期 W1 repeatW1）：広げた手順列で答えを受ける
  const pick = [...new Set(a.cards || [])];
  if (pick.some(u => !pr.cands.includes(u))) err("選べないカードが入っている");
  const need = Math.min(pr.n, pr.cands.length);
  if (pr.upto ? pick.length > pr.n : pick.length !== need) err(pr.upto ? `${pr.n}枚（体）まで選ぶ` : `${need}つ選ぶ`);
  if (pr.b2dQ) {  // W5 bounceToDeck の答え
    const v = pick[0] === "デッキの下に戻す" ? "deck_bottom" : pick[0] === "デッキの上に戻す" ? "deck_top" : null;
    const pl = st.players[w.player];
    if (v && (pl.soul === "reserve" || pl.field.some(x => x.uid === pl.soul))) { pl.soul = "trash"; A.ctx.b2d = v; log(st, w.player, "ソウルコアをトラッシュに置いて、手札のかわりにデッキへ戻す"); ruleProcess(st); } else A.ctx.b2d = null;
    if (!nextWindow(st)) windowsDone(st); return;
  }
  if (pr.rdQ) {  // redirectPick の答え
    if (pick.length) { A.ctx.sel = [pick[0]]; log(st, pr.rdQ, `効果の対象を ${cname(st, pick[0])} だけにした`); }
    if (!nextWindow(st)) windowsDone(st); return;
  }
  if (pr.kuQK2) { if (pick.length) kusemiDoK2(st, A, pr.kuQK2, pick[0]); if (!nextWindow(st)) windowsDone(st); return; }  // 9期 K2【煌空蝉】
  if (pr.gnQ) { if (pick.length) graniDo(st, A, pr.gnQ, pick[0]); if (!nextWindow(st)) windowsDone(st); return; }
  if (pr.r10) { (A.r10 = A.r10 || {})[pr.r10.k] = pr.r10.multi ? pick.slice() : !!pick.length; if (!nextWindow(st)) windowsDone(st); return; }
  if (pr.kgQ) { if (pick.length) A.ctx.kgPick = {q: pr.kgQ, uid: pick[0]}; if (!nextWindow(st)) windowsDone(st); return; }  // 【影武者】を召喚する？
  if (pr.kgN) { A.ctx.kgPick.n = parseInt(pick[0], 10); if (!nextWindow(st)) windowsDone(st); return; }
  if (pr.kgFree) { A.ctx.kgPick.free = pick.length > 0; if (!nextWindow(st)) windowsDone(st); return; }
  if (pr.w9w3) { W9W3C(st, w.player, A, pick, pr); A.pc++; if (!nextWindow(st)) windowsDone(st); return; }  // 9期 W3 の選ぶ手順の答え
  if (pr.dgQ) {  // discardGuard の答え（今の手順より先に見る）
    if (pick.length) { try { const at = cardAt(st, pr.dgT); at[2].dgUsed = st.turn; } catch (e) {} handMove(st, pr.dgQ, [pick[0]], "trash"); A.ctx.sel = (A.ctx.sel || []).filter(u => u !== pr.dgT); log(st, pr.dgQ, `手札1枚を破棄して、${cname(st, pr.dgT)} はその効果を受けない`); }
    if (!nextWindow(st)) windowsDone(st); return;
  }
  if (pr.openMayX) {  // 9期 X：open の mayX の答え（「はい」ならもう一度 open に入ってオープンする）
    if (pick.length) A.ctx.openOkX = A.pc; else { A.ctx.did = false; A.pc += 1 + (s.mayEndX != null ? s.mayEndX : 1e9); log(st, p, "オープンしない"); }
    if (!nextWindow(st)) windowsDone(st); return;
  }
  if (s.op === "pick") { const pk = s.sum ? pickSumW1(st, w.player, s, pick) : pick; if (pk.length < pick.length) log(st, w.player, `コスト合計${s.sum.max}を超える分は選ばない`); pickMove(st, w.player, pk, s.to, A.ctx); }  // 9期 W1 部品 pick の sum
  else if (s.op === "hand" && s.to === "trash" && noFxHand(st, s.who === "op" ? other(w.player) : w.player, face(A.no, A.side).kind, true)) { log(st, w.player, "効果で、手札を破棄できない"); A.ctx.sel = []; }
  else if (s.op === "hand") { handMove(st, s.who === "op" ? other(w.player) : w.player, pick, s.to, "chosen"); A.ctx.sel = pick.slice(); }
  else if (s.op === "braveStay") {  // 選ばなければ残さない。選んだら1個移して、同じ手順をもう一度（足りるまで）
    const W = (st.braveWait || {})[s.b];
    if (W) {
      if (pr.what === "bsn") { const n = parseInt((pick[0] || "1").replace(/\D/g, "")) || 1, from = A.ctx.bsFrom; delete A.ctx.bsFrom; for (let i = 0; i < n; i++) { try { braveTakeCore(st, p, W, from); } catch (e) { if (e instanceof RuleError) break; throw e; } } }
      else if (!pick.length) { A.ctx.bsStop = true; log(st, p, `${braveFace(W.b).name} を残さない`); }
      else if (braveAvail(st, p, pick[0]) > 1) A.ctx.bsFrom = pick[0];  // 2個以上ある場所なら、移す個数を聞く
      else braveTakeCore(st, p, W, pick[0]);
    }
    if (!nextWindow(st)) windowsDone(st); return;
  }
  else if (s.op === "may") { if (!pick.length) { if (s.skip != null) A.pc += s.skip; else A.pc = 1e9; log(st, p, "使わない"); } }  // may の skip：使わなければ後ろの skip 個だけ飛ばして続ける（6期：Uトリガーのヒット効果を使わなくても XUトリガーへ）
  else if (s.op === "pickKind") { A.ctx.kindSel = pick[0] || "スピリット"; log(st, p, `指定：${A.ctx.kindSel}`); }
  else if (s.op === "braveSide") { const lr = pick[0] === "左合体" ? "L" : "R"; for (const [, b] of hostsOfBrave(st, s.b)) b.lr = lr; log(st, p, `選んだ：${pick[0]}`); }
  else if (s.op === "fuseTo") { const sc = st.players[p].field.find(x => x.uid === A.fuseSrc); if (pick.length && sc) fuseMove(st, p, sc, pick[0]); else log(st, p, "合体させない"); A.ctx.did = !!pick.length && !!sc; delete A.fuseSrc; }
  else if (s.op === "tenshouAlt" && A.tenshouNx && !A.tenshouNxDone) { A.tenshouNxDone = true; const nx = st.players[p].field.find(x => x.uid === A.tenshouNx); if (pick.length && nx) { nx.state = "tapped"; log(st, p, `${cnameFc(nx)} を疲労させ、コアを置いたものとして扱った`); A.pc++; } else A.pc--; }  // 使わないときは、もう一度 tenshouAlt で【転召】先の疲労（tenshouTap）を聞く
  else if (s.op === "tenshouAlt") { const fc = st.players[p].field.find(x => x.uid === (A.ctx.sel || [])[0]); if (pick.length && fc) { fc.state = "tapped"; log(st, p, `${cnameFc(fc)} を疲労させ、コアを置いたものとして扱った`); A.pc++; } }
  else if (s.op === "ask") { log(st, p, `「${s.q}」：${pick.length ? "満たしている" : "満たしていない"}`); if (!pick.length) A.pc += s.skip; }
  else if (s.op === "alt") { log(st, p, `「${s.q}」：${pick.length ? "満たしている" : "満たしていない"}`); if (pick.length) A.patch = s.patch; }
  else if (s.op === "pickStep") { st.oneStepPick = {ドローステップ: "draw", リフレッシュステップ: "refresh", メインステップ: "main"}[pick[0]] || "draw"; log(st, p, `選んだ：${pick[0] || "ドローステップ"}`); }
  else if (s.op === "addcore" && s.to === "life") { log(st, p, `選んだ：${pick[0]}`);
    if (String(pick[0] || "").startsWith("相手")) { const oq = other(p), opl = st.players[oq]; if (opl.cores.life > 0) { opl.cores.life--; opl.cores.trash++; log(st, p, "相手のライフのコア1個を相手のトラッシュに置いた"); ruleProcess(st); } A.pc++; A.ctx.did = true; } else A.seimeiNo = A.pc; }  // 部品 seimeiAlt の答え
  else if (s.op === "pickCostW4") { A.ctx.costPickW4 = parseInt(pick[0] || "0", 10); log(st, pr.player || p, `指定したコスト：${A.ctx.costPickW4}`); }
  else if (s.op === "choice") { log(st, p, `選んだ：${pick[0] || s.a}`); if (pick[0] === s.b) A.pc += s.skipA; }
  else if (s.op === "temotoSelW2" || s.op === "selAccelW2") { A.ctx.sel = pick.slice(); A.ctx.did = pick.length > 0; }
  else if (s.op === "sameCostSelW2") { const cs = new Set(pick.map(u => { try { const c = cardAt(st, u)[2]; return face(c.no, c.side || "A").cost || 0; } catch (e) { return -1; } })); A.ctx.sel = cs.size === 1 ? pick.slice() : []; A.ctx.did = cs.size === 1; if (cs.size !== 1) log(st, p, "コストが同じカードではないので、コストを払えない"); }
  else if (s.op === "num" || s.op === "numW2") { A.ctx.num = pick.length ? parseInt(pick[0].replace(/\D/g, "")) : 0; }
  else if (s.op === "braveKill" && A.ctx.bkFc) { (A.ctx.bkPick = A.ctx.bkPick || {})[A.ctx.bkFc] = String(pick[0] || "").startsWith("2つ目") ? 2 : 1; delete A.ctx.bkFc; log(st, p, `選んだ：${pick[0] || "1つ目"}`); if (!nextWindow(st)) windowsDone(st); return; }
  else if (s.op === "token" && pr.what === "tokn") { A.ctx.tokN = pick.length ? parseInt(pick[0].replace(/\D/g, "")) : 0; log(st, p, `出す体数：${A.ctx.tokN}体`); if (!nextWindow(st)) windowsDone(st); return; }
  else if (s.op === "token") {  // トークンに置くコア：選んだカードから1個（リザーブを通して置く）
    if (!pick.length) A.ctx.tokStop = true;
    else { coreToReserve(st, pick[0]); log(st, p, `${cnameFc(cardAt(st, pick[0])[2])} のコア1個をトークンに使う`); ruleProcess(st); }
    if (!nextWindow(st)) windowsDone(st);
    return;
  }
  else if (s.op === "summon" && pr.what === "fusehost") {  // 直接合体するスピリット（選ばなければ単体で召喚）
    A.ctx.fuseHost = A.ctx.fuseHost || {}; A.ctx.fuseHost[pr.sumU] = pick[0] || "";
    log(st, p, pick.length ? `直接合体：${cname(st, pick[0])}` : "直接合体せず、スピリット状態で召喚する"); if (!nextWindow(st)) windowsDone(st); return;
  }
  else if (s.op === "summon" && pr.what === "sumn") {  // 置くコアの数
    let n = parseInt((pick[0] || "").replace(/\D/g, "")) || 0, soul = /ソウル/.test(pick[0] || "");
    if (a.place && pr.place) {  // 画面で置くコアを選んだ（普通の召喚と同じ。{cores: {場所: 個数}, soul: ソウルコアのある場所}）。選んだコアはいったんリザーブへ集める
      const pl = st.players[p], pc = a.place, cs = Object.entries(pc.cores || {}).map(([k, v]) => [k, Math.max(0, Math.floor(+v) || 0)]).filter(x => x[1]);
      const soulAt = pc.soul || null, tot = cs.reduce((t, x) => t + x[1], 0) + (soulAt ? 1 : 0);
      if (tot < pr.place.lv1 || tot > pr.place.lv1 + pr.place.extra) err(`置くコアは${pr.place.lv1}〜${pr.place.lv1 + pr.place.extra}個`);
      if (soulAt && pl.soul !== soulAt) err("そこにソウルコアは無い");
      for (const [k, v] of cs) { if (k === "reserve") { if (pl.cores.reserve < v) err("リザーブのコアが足りない"); } else { const fc = pl.field.find(x => x.uid === k); if (!fc || (st.windows[0].auto.ctx.sel || []).includes(k) || fc.cores < v) err("そのカードからコアを取れない"); } }
      for (const [k, v] of cs) if (k !== "reserve") { const fc = pl.field.find(x => x.uid === k); fc.cores -= v; pl.cores.reserve += v; }
      if (soulAt && soulAt !== "reserve") pl.soul = "reserve";
      n = tot; soul = !!soulAt; ruleProcess(st);
    }
    A.ctx.sumN = A.ctx.sumN || {}; A.ctx.sumSoul = A.ctx.sumSoul || {}; A.ctx.sumN[pr.sumU] = n; A.ctx.sumSoul[pr.sumU] = soul;
    log(st, p, `置くコア：${n}個${soul ? "（ソウルコアを含む）" : ""}`); if (!nextWindow(st)) windowsDone(st); return;
  }
  else if (s.op === "summon" || s.op === "burstFlash") {  // 召喚コストに使うコア：選んだカードから1個リザーブへ
    if (!pick.length) A.ctx.sumStop = true;
    else { coreToReserve(st, pick[0]); log(st, p, `${cnameFc(cardAt(st, pick[0])[2])} のコア1個を召喚のコストに使う`); ruleProcess(st); }
    if (!nextWindow(st)) windowsDone(st);
    return;
  }
  else if (s.op === "keepColor") { A.ctx.kc[p] = pick[0]; log(st, p, `残す色：${pick[0]}`); if (!nextWindow(st)) windowsDone(st); return; }
  else if (pr.mnQ) { const X = pr.mnQ; if (pick[0] === "無効にする") { const got = st.players[X].deck.splice(0, 3); st.players[X].trash.push(...got); (st.used = st.used || {})[`${X}:millNegate`] = st.turn; log(st, X, "デッキの上から3枚を破棄して、相手の効果を無効にした"); fx(st, "mill", X, got);
      if (pr.mnBurst) A.ctx.burstNeg = true; else A.pc = 1e9; } else if (!pr.mnBurst) A.pc++;
    if (!nextWindow(st)) windowsDone(st); return; }
  else if (pr.burstNegQ) { if (pick.length) { const u = pick[0]; if (destroyCard(st, pr.burstNegQ, u)) { A.ctx.burstNeg = true; log(st, pr.burstNegQ, "自分のスピリットを破壊して、相手のバーストの発動を無効にした"); } } if (!nextWindow(st)) windowsDone(st); return; }
  else if (pr.millTaxQ) { const pl = st.players[pr.millTaxQ]; if (pick.length && pl.cores.reserve >= pr.millTaxN) { pl.cores.reserve -= pr.millTaxN; pl.cores.trash += pr.millTaxN; log(st, pr.millTaxQ, `リザーブのコア${pr.millTaxN}個をトラッシュに置いた`); } else { A.ctx.millNeg = true; log(st, pr.millTaxQ, "コアを置かないので、デッキを破棄できない"); } if (!nextWindow(st)) windowsDone(st); return; }
  else if (pr.millNegQ) { const pl = st.players[pr.millNegQ]; if (pick.length && pl.cores.life > 0) { pl.cores.life--; pl.cores.reserve++; A.ctx.millNeg = true; log(st, pr.millNegQ, "ライフのコア1個をリザーブに置いて、デッキを破棄する効果を無効にした"); fireEvent(st, "life_lost", {owner: pr.millNegQ, by: pr.millNegQ, n: 1}); } if (!nextWindow(st)) windowsDone(st); return; }
  else if (pr.sideQ) { A.ctx.side = {X: pr.sideQ, v: pick[0]}; log(st, p, `封印された魔導書：対象は${pick[0]}`); if (!nextWindow(st)) windowsDone(st); return; }
  else if (s.op === "pickfam") { if (!pick.length) { A.pc = 1e9; log(st, p, "系統を与えない"); } else { A.ctx.fam = pick[0]; log(st, p, `系統：${pick[0]}`); } }
  else if (s.op === "scry") { const pl2 = st.players[p], got = pl2.deck.filter(c => pick.includes(c.uid)); pl2.deck = pl2.deck.filter(c => !pick.includes(c.uid)).concat(got); log(st, p, got.length ? `デッキの上の${got.length}枚をデッキの下に置いた` : "デッキの上のカードはそのまま"); A.ctx.did = true; }
  else if (s.op === "opDeckPeek") { const pl2 = st.players[other(p)], got = pl2.deck.filter(c => pick.includes(c.uid)); pl2.deck = pl2.deck.filter(c => !pick.includes(c.uid)); if (s.to === "trash") { pl2.trash.push(...got); log(st, p, `${got.map(c => face(c.no).name).join("・")} を破棄した`); } else { pl2.deck.push(...got); log(st, p, `${got.map(c => face(c.no).name).join("・")} を相手のデッキの下に戻した`); } A.ctx.did = got.length > 0; }
  else if (s.op === "pickcolor") { if (!pick.length) { A.pc = 1e9; log(st, p, "色を選ばない"); } else { A.ctx[s.as || "color"] = pick[0]; log(st, p, `色：${pick[0]}`); } }
  else {
    let got = pick;
    if ((s.op === "tsel" || s.op === "hsel") && s.sum) {  // 部品 tsel/hsel sum：トラッシュ・手札から「コスト合計N まで」選ぶ（2期 魔界七将ベルゼビート・6期 剣刃）
      let tot = 0; got = [];
      for (const u of pick) { const c = st.players[p][s.op === "tsel" ? "trash" : "hand"].find(x => x.uid === u), v = c ? face(c.no, c.side || "A").cost : 0; if (tot + v <= s.sum.max) { tot += v; got.push(u); } }
      if (got.length < pick.length) log(st, p, `コスト合計${s.sum.max}を超える分は選ばない`);
    }
    if (s.op === "sel" && A.sum) {  // 「BP合計〜まで」：選んだ順に合計を超えない分だけ
      let tot = 0; got = [];
      for (const u of pick) { const [q, , fc] = cardAt(st, u), v = A.sum.k === "bp" ? (A.sum.noBrvW7 ? bpNoBrvW7(st, q, fc) : bp(st, q, fc)) : A.sum.k === "sym" ? symsOf(fc, st).length : face(fc.no, fc.side).cost;  /* sym：シンボルの数の合計（10期 W4） */ if (tot + v <= A.sum.max) { tot += v; got.push(u); } }
      if (got.length < pick.length) log(st, p, `合計${A.sum.max}を超える分は指定しない`);
    }
    if (s.op === "sel" && s.add) got = (A.ctx.selKeep || []).concat(got);
    if (s.oneEachCost) { const seen = new Set(); got = got.filter(u => { let c; try { c = face(cardAt(st, u)[2].no).cost; } catch (e) { return true; } if (seen.has(c)) return false; seen.add(c); return true; }); }  // 部品 oneEachCost：コストごとに1枚まで（6期 BS26-041）
    A.ctx.sel = got; A.ctx.did = got.length > 0; if (s.op === "sel") evadeSel(st, w.player, A); if (s.op === "sel" && !s.all) { redirectSel(st, w.player, A); redirectPickQ(st, w.player, A); discardGuardQ(st, w.player, A); kageQ(st, w.player, A); kusemiQK2(st, w.player, A); } else if (s.op === "sel") redirectSel(st, w.player, A); const pick0 = pick; { const pick = got.filter(u => pick0.includes(u)); log(st, p, `選んだ：${pick.map(u => cname(st, u)).join("・") || "なし"}`); if (s.op === "sel" && s.chooser !== "op") payMeisai(st, w.player, A, pick); } }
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
      if (s.op === "hsel" && !s.upto && pl.hand.filter(c => { const fa = face(c.no); return typeOk(fa.kind, s.type, s.f) && cardOk(st, p, null, fa, s.f || {}); }).length < s.n) return "コストに使う手札が足りない";
      if (s.op === "act" && s.tgt === "self" && s.what === "tap" && fc.state !== "up") return "このカードを疲労させるコストが払えない（疲労している）";
      if (s.op === "movecore" && s.from === "self" && typeof s.n === "number" && fc.cores < s.n) return "コストに使うコアが足りない";
      if (s.op === "soulmove" && s.to === "trash" && s.from === "any" && s.f && !pl.field.some(x => x.uid === pl.soul && cardOk(st, p, x, face(x.no, x.side), s.f, true))) return "トラッシュに置けるソウルコアが無い";
      if (s.op === "soulmove" && s.to === "trash" && !(pl.soul && !["trash", "life", "void"].includes(pl.soul))) return "トラッシュに置けるソウルコアが無い";
    } else if (s.needTgt && selCands(st, p, s, A).length === 0) return "効果の対象がいない";
  }
  return null;
}
// ---- 9期 担当 W8（CB04）の部品 ----
// 【チェンジ】の「自分の【チェンジ】で入れ替えるとき、このブレイヴをコスト0にする」（《合体時》flag changeBrave0W8）を持つブレイヴ
function braveChange0W8(b) { return (braveFace(b).abilities || []).some(a => a.fused && (a.steps || []).some(t => t.op === "flag" && (t.k === "changeBrave0W8" || t.k === "changeCost0W5"))); }  // 統合：W5 の読み取り（changeCost0W5）が先に当たるカード（SD42-012）も同じに扱う
// 絞り chgW8：【チェンジ】で入れ替えられる自分のスピリットか。g＝文の絞り（コストは合体スピリットのコストから changeBrave0W8 のブレイヴのコストを引いて見る）
// スピリット状態のブレイヴは、flag changeTgtW8（「カード名：「X」の【チェンジ】で入れ替えられる」。v＝X）があり、いま使っている【チェンジ】のカード名が X のときだけ（系統・コストは問わない：Q&A CB04-059〜064）
// スピリットとして扱うネクサスとは入れ替えられない（Q&A BS03-147）。アルティメットは「スピリット」ではないので入れ替えない
function changeTgtOkW8(st, p, fc, fa, g) {
  if (!fc || !fa || !st || !st.players) return false;
  if (g.anyOf) return g.anyOf.some(x => changeTgtOkW8(st, p, fc, fa, x));
  if (!st.players[p].field.some(x => x.uid === fc.uid)) return false;
  const src = st.effSrc, srcName = src ? face(src.no, src.side || "A").name : null;
  if (fa.kind === "brave" || fa.brave) return srcName != null && staticActive(st, p, fc).some(([t]) => t.op === "flag" && t.k === "changeTgtW8" && (t.vHas ? srcName.includes(t.vHas) : t.v === srcName));  // vHas（10期 W3 CB06-069）
  if (fa.kind === "nexus") return srcName != null && (fc.cores || 0) >= 1 && staticActive(st, p, fc).some(([t]) => t.op === "flag" && t.k === "chgNexusW4" && (t.v || []).some(x => srcName.includes(x)));  // 10期 W4（CB08-072）
  if (fa.kind !== "spirit") return false;
  const g2 = Object.assign({}, g), cmax = g2.costMax, cmin = g2.costMin, cin = g2.costIn; delete g2.costMax; delete g2.costMin; delete g2.costIn;
  if (cmax != null || cmin != null || cin) {
    const c = curCost(st, p, fc) - bravesOf(fc).filter(braveChange0W8).reduce((t, b) => t + braveCost(b, fc), 0);
    if ((cmax != null && c > cmax) || (cmin != null && c < cmin) || (cin && !cin.includes(c))) return false;
  }
  return cardOk(st, p, fc, fa, g2, true);
}
// 同じ効果で同時に起きたかの目印（stayRule oneW8・handDiscardW8 用。推定：効果の元のカード・処理中の効果の手順・ターンが同じなら同時）
function stayEvKeyW8(st, c) { const w = (st.windows || [])[0], A = w && w.auto; return `${st.turn}:${st.effSrc ? st.effSrc.uid : "bp"}:${A ? A.src + "#" + A.pc : w ? w.reason : ""}:${st.battle ? st.battleSeq || 0 : ""}`; }
// 部品 braveNW8（tgt self・v・bf）：このスピリットは bf のブレイヴ v つまでと合体できる。2つ以上合体するときはすべて bf に合うブレイヴ（Q&A CB04-X06）
function braveNW8(st, p, fc) { try { const t = staticActive(st, p, fc).map(([x]) => x).find(x => x.op === "flag" && x.k === "braveNW8" && x.tgt === "self"); return t || null; } catch (e) { return null; } }
function braveNWhyW8(st, p, fc, bf, t) {
  if (bravesOf(fc).length >= t.v) return `ブレイヴは${t.v}つまで`;
  if (t.bf && ![...bravesOf(fc).map(braveFace), bf].every(x => cardOk(st, p, null, x, Object.assign({braveOk: true}, t.bf), true))) return "2つ以上合体するときは、すべて条件に合うブレイヴでなければならない";
  return null;
}
// 部品 braveTemotoW8（決まり tgt rule・f）：f に合う自分のブレイヴが相手によってフィールドを離れるとき、手元に置ける（得なので必ずそうする：推定。9期 W8 CB04-070）
function braveTemotoW8(st, owner, b, by) {
  if (by == null || by === owner) return false;
  const bf = braveFace(b); if (!bf || !bf.brave) return false;
  if (!ruleFlags(st, owner, "braveTemotoW8").some(r => cardOk(st, owner, null, bf, Object.assign({braveOk: true}, r.f || {}), true))) return false;
  st.players[owner].hand.push({uid: b.uid, no: b.no, side: "A", temoto: true}); st.players[owner].revealed.push(b.uid);
  log(st, owner, `${bf.name} は相手によってフィールドを離れるので、手元に置いた`); return true;
}
// 部品 burstOnAtkW8（バーストの常時 zone burst・f）：f に合う自分のスピリットがアタックしたとき、セットしているこのバーストをバースト条件を無視してただちに発動できる（ほかのアタック時の効果より先：Q&A CB04-055）
function burstOnAtkW8(st, info) {
  const q = info.owner, pl = st.players[q], b = pl.burst; if (!b || b.open || b.queued || !info.card) return;
  const fb = face(b.no, b.side || "A"), fl = (fb.abilities || []).flatMap(ab => ab.zone === "burst" && ab.kind === "static" ? (ab.steps || []) : []).find(t => t.k === "burstOnAtkW8");
  if (!fl || !cardOk(st, q, info.card, face(info.card.no, info.card.side || "A"), fl.f || {}, true)) return;
  if (ruleFlags(st, q, "noBurst").some(r => (!r.c || condOk(st, r.p || other(q), r.c)) && (!r.f || cardOk(st, q, null, fb, r.f, true))) || (st.battle && st.battle.noBurst === q)) return;
  const bab = fb.abilities.find(ab => ab.kind === "event" && ab.zone === "burst"); if (!bab) return;
  const w = queueAbility(st, q, b, bab, "バースト", null); if (!w || !w.auto) return;
  st.pend.splice(st.pend.indexOf(w), 1); st.pend.unshift(Object.assign(w, {ordered: true}));
  w.auto.burst = b.uid; w.burstLast = true; b.queued = true; log(st, q, `${face(info.card.no, info.card.side || "A").name} がアタックしたので、バースト ${fb.name} をバースト条件を無視してただちに発動できる`);
}
// 決まり magicRule の rsvTaxW8：マジックを使うとき、リザーブのコア v 個をトラッシュに置く（9期 W8 CB04-055）
function magicTaxW8(st, p) {
  let n = 0; for (const x of [p, other(p)]) for (const fc of st.players[x].field) for (const [s] of staticActive(st, x, fc)) { if (s.op !== "flag" || s.tgt !== "rule" || s.k !== "magicRule" || !(s.v || {}).rsvTaxW8) continue; const who = s.who || "me"; if ((who === "me" && x !== p) || (who === "op" && x === p)) continue; n += s.v.rsvTaxW8; }
  return n;
}
// 入れ替え：フィールドのスピリット fc の場所に、カード c（zone：hand／deck（オープンしたカード）／trash）を回復状態で置き、元のスピリットは手札へ（トラッシュから使ったときはトラッシュへ：Q&A BSC48-052）
// フィールドのカードはそのまま（uid・コア・ソウルコア・合体・煌臨元・BP の増減は引き継ぐ。アタック/ブロック中ならバトルを続ける）。合体条件に合わなくなったブレイヴは ruleProcess の autoSplit で分離（推定：入れ替えは召喚ではないので『召喚時』は発揮しない）
function changeSwapW8(st, p, c, zone, fc, ctx, o = {}) {
  const pl = st.players[p], nmOld = cnameFc(fc), nm = face(c.no, c.side || "A").name;
  if (ctx) { ctx.swapW10 = {no: fc.no, side: fc.side || "A", cost: curCost(st, p, fc), name: nmOld}; ctx.sel = [fc.uid]; }  // 10期 W3：入れ替える前のスピリット（条件 swapW10）
  if (zone === "hand" || zone === "trash" || zone === "deck") pl[zone] = pl[zone].filter(x => x.uid !== c.uid);
  pl.revealed = (pl.revealed || []).filter(u => u !== c.uid); if (ctx) ctx.open = (ctx.open || []).filter(u => u !== c.uid);
  const onChg = o.keepState ? [] : (face(fc.no, fc.side).abilities || []).flatMap(a => a.kind === "static" && lvOk(a, level(st, p, fc)) ? (a.steps || []).filter(t => t.k === "onChangedW4") : []);
  if (staticActive(st, p, fc).some(([x]) => x.op === "flag" && x.k === "changeTrashCoreW10" && x.tgt === "self")) { const n10 = pl.cores.trash; if (n10) { pl.cores.trash = 0; fc.cores += n10; log(st, p, `入れ替える前に、トラッシュのコア${n10}個を ${cnameFc(fc)} に置いた`); } }  // 10期 W3（CB06-X05。ソウルコアは置かない）
  if ((face(fc.no, fc.side || "A").brave || face(fc.no, fc.side || "A").kind === "brave") && staticActive(st, p, fc).some(([x]) => x.op === "flag" && x.k === "keepBraveSwapW10")) {  // 10期 W3（CB06-069）：ブレイヴは手札に戻らず、入れ替えたスピリットに合体する
    const br = {uid: newUid(st), no: fc.no, side: fc.side || "A", owner: p}; fc.no = c.no; fc.side = c.side || "A"; fc.state = "up"; fc.chgTurnW8 = st.turn; delete fc.bAs;
    log(st, p, `【チェンジ】：${nm} と回復状態で入れ替え、${face(br.no, br.side).name} を合体させた`); fuseInto(st, p, fc, br); fx(st, "summon", p, [{uid: fc.uid, no: fc.no, side: fc.side}]); fireEvent(st, "changeW8", {owner: p, card: fc, by: p}); ruleProcess(st); return;
  }
  const old = {uid: newUid(st), no: fc.no, side: "A"}, to = zone === "trash" ? "trash" : "hand";
  fc.no = c.no; fc.side = c.side || "A"; if (!o.keepState) fc.state = "up"; fc.chgTurnW8 = st.turn; delete fc.bAs;
  pl[to].push(old); if (to === "hand") pl.revealed.push(old.uid);
  log(st, p, `${o.keepState ? "" : "【チェンジ】："}${nmOld} を${to === "hand" ? "手札に戻し" : "トラッシュに置き"}、${nm} と${o.keepState ? "同じ" : "回復"}状態で入れ替えた`);
  fx(st, "summon", p, [{uid: fc.uid, no: fc.no, side: fc.side}]);
  fireEvent(st, "changeW8", {owner: p, card: fc, by: p});
  for (const t of onChg) { const hit = (t.v || []).find(x => nm.includes(x.name)); if (hit) (st.pend = st.pend || []).push({player: p, reason: `${face(old.no, "A").name}：【チェンジ】で入れ替わるとき`, auto: {src: fc.uid, no: fc.no, side: fc.side, inline: {steps: JSON.parse(JSON.stringify(hit.steps)), text: "【チェンジ】で入れ替えるとき"}, pc: 0, ctx: {sel: [], did: true, open: []}}}); }  // 10期 W4 状態 onChangedW4（CB08-036・037）
  ruleProcess(st);
}
// 部品 handAsMagic（常時 tgt rule。f：絞り・steps：効果）：手札のそのスピリットカードを、フラッシュでマジックカードとして使える（7期 BS32-X05）。コストはそのカードのコスト（推定）
function handMagicAbs(st, p, c) {
  const fa = face(c.no, c.side || "A"); if (!isSpK(fa.kind)) return [];
  const out = [];
  for (const r of ruleFlags(st, p, "handAsMagic")) {
    if (!cardOk(st, p, null, fa, r.f || {}, true)) continue;
    out.push({id: "gm1", kind: "activated", zone: "hand", granted: true, act: ["フラッシュ"], trig: null, lv: null, period: null, text: r.text, line: r.text,
      steps: [{op: "pay", n: fa.cost || 0, reds: [...(Array.isArray(fa.reduction) ? fa.reduction.join("") : fa.reduction || "")].filter(ch => COLORS.includes(ch))}, ...r.steps, {op: "asMagicEvent"},
        {op: "if", c: {t: "has_rule", k: "asMagicSummon"}, skip: 3}, {op: "may", what: "このカードをコストを支払わずに召喚する", skip: 2}, {op: "selSrc"}, {op: "summon", tgt: "sel", how: "召喚", free: true}, {op: "magicSelfEnd"}]});
    break;
  }
  return out;
}
function actActivate(st, p, a) {
  const [q, z, fc] = cardAt(st, a.card), inHand = z === "hand", inTrash = z === "trash";  // 部品 zone trash の起動効果（W6 BSC20-006）  // 手札から使う起動効果（zone hand。4期 BS15-011）
  if (q !== p || (z !== "field" && !inHand && !inTrash)) err("自分のフィールドのカードを選んで");
  const fa = face(fc.no, fc.side || "A"), ab = inHand || inTrash ? fa.abilities.concat(inHand ? handMagicAbs(st, p, fc).concat(accelGrantsW2(st, p, fc)) : []).find(x => String(x.id) === String(a.ability) && x.kind === "activated" && (x.zone === (inHand ? "hand" : "trash") || (inTrash && x.accel && accelFromTrashW2(fc))))
    : abilitiesOf(fc, st, p).find(x => String(x.id) === String(a.ability) && x.kind === "activated" && x.zone !== "hand" && x.zone !== "trash");  // 与えられた起動効果（初年度【覚醒】）も。合体スピリットのブレイヴの起動効果は id が "b3" のような文字列（3期 ジャンビ・オレピス）
  if (!ab) err("その起動効果は無い");
  if (inTrash && (trashLockFor(st, p, fc).length || isSpK(face(fc.no, fc.side || "A").kind) && ruleFlags(st, p, "trashSpiritLock").length || handTrashMuted(st, p, fc, "trash"))) err("効果で、トラッシュのカードの効果は使えない");
  if (inHand && handTrashMuted(st, p, fc, "hand")) err("効果で、手札にあるスピリットカードの効果は発揮されない");
  if (inHand && ruleFlags(st, p, "noHandUseW4").length) err("相手の効果で、手札のカードを使用できない");  // 決まり noHandUseW4（9期 W4）：手札のカードの効果も使えない（推定）
  if (inHand && ab.change && st.prompt.kind === "flash" && flashBanned(st, p, "hand")) err("このバトル中は、相手の効果でフラッシュタイミングに手札のカードを使えない");  // 9期 W8【チェンジ】は手札のカードを使う
  if ((inHand || inTrash) && ab.steps && ab.steps.some(t => t.op === "temotoSelf")) {  // 【アクセル】（使ったあと手元に置く手札の起動効果）
    if (ruleFlags(st, p, "accelBan").length) err("効果で、手札の【アクセル】は使用できない");  // 部品 accelBan（7期 BS40-063・064）
    if (ruleFlags(st, p, "accelOnce").length && (st.accelUsed || {})[p] === st.turn) err("効果で、手札の【アクセル】はターンに1回しか使用できない");
    if (magicAccelOnce9W3(st, p)) err("効果で、マジックカード/【アクセル】はターンに1回しか使えない");  // 9期 W3 magicAccelOnce9W3
    useLifeTaxW5(st, p, "accel"); useRsvTaxK2(st, p, "accel"); }  // 部品 useLifeTaxW5（9期 W5 SD44-RV003）・useRsvTaxK2（9期 K2 BS42-077）  // 部品 accelOnce（7期 BS40-064）
  const k = st.prompt.kind;
  if (k === "main" && !(ab.act.includes("メイン") || ab.act.includes("フラッシュ"))) err("メインステップで使える起動効果ではない");
  if (k === "attack" && !ab.act.includes("アタック")) err("アタックするかわりに使える起動効果ではない");
  if (k === "attack" && ab.steps && ab.steps.some(s => s.op === "act" && s.tgt === "self" && s.pre) && !canAttack(st, p, fc)) err("アタックできるスピリットだけ（アタックするかわりに使う）");
  if (k === "flash" && !ab.act.includes("フラッシュ")) err("フラッシュタイミングで使えるのは【起動：フラッシュ】だけ");
  if (k === "flash" && flashBanned(st, p, "act")) err("このバトル中は、相手の効果でフラッシュタイミングの効果を使えない");
  if (!inHand && !inTrash && !lvOk(ab, level(st, p, fc))) err(`Lv${ab.lv.join("/")}のときだけ使える`);
  if (!periodOk(st, p, fc, ab.period)) err(`『${ab.period}』のときだけ使える`);
  if (ab.atkSelfW2 && !(st.battle && st.battle.attacker === fc.uid)) err("このスピリットのアタック中だけ使える");  // 部品 atkSelfW2（9期 W2）：『このスピリットのアタック時』の【起動：フラッシュ】
  if (ab.steps) {
    if (ab.steps.some(s => s.op === "act" && s.cost && s.tgt === "self" && s.what === "tap") && fc.state !== "up") err("このカードを疲労させるコストが払えない（疲労している）");
    if (ab.steps.some(s => s.needTapped) && fc.state === "up") err("疲労状態のときだけ使える");
    const pay = (() => { const p0 = ab.steps.find(s => s.op === "pay"); return p0 && ab.steps.some(t => t.op === "temotoSelf") ? accelPayW2(st, p, {src: fc.uid, no: fc.no, side: fc.side, inline: ab, ctx: {}}, p0, true) : p0; })(), payN0 = Math.max(pay && pay.min || 0, pay && pay.reds && pay.reds.length ? Math.max(0, pay.n - maxMatch(fieldSymbols(st, p).map(x => x[0]), pay.reds)) : pay && pay.n || 0);  /* min：9期 W3 */ const payN = pay && ab.accel ? (accelFreeNow(st, p) ? 0 : Math.max(pay.min || 0, payN0 + accelCostD(st, p))) : payN0; if (pay && st.players[p].cores.reserve + (payHelper(st, p, {no: fc.no, side: fc.side}) ? 1 : 0) + (pay.opRsvW4 ? opRsvPayW4(st, p, fc.no, payN) : 0) < payN) err(`リザーブのコアが足りない（${payN}コスト）`);
  }
  if (ab.godPay != null && fc.cores < godPayW1(st, p, fc, ab.godPay)) err(`このネクサスのコアが${godPayW1(st, p, fc, ab.godPay)}個要る（今${fc.cores}個）`);
  if (ab.once) { const key = onceKey(p, fc, ab, st), used = st.used = st.used || {}; if (ab.once === "gameName" ? used[key] != null : used[key] === st.turn) err(ab.once === "gameName" ? "この効果はゲーム中1回" : "この効果はターンに1回"); }
  { const cb = ab.steps && costBlock(st, p, fc, ab); if (cb) err(cb); }
  if (inHand && ab.steps && ab.steps.some(t => t.op === "temotoSelf")) { const ng = magicNegator(st, p, "accel"); if (ng) {  // 9期 担当 K BS41-RV008：相手が【アクセル】を使用した時、その効果発揮前に無効にする。コストは払い、カードは手元に置かれずトラッシュへ（公式Q&A BS41-RV008）
    const k0 = st.prompt.kind; log(st, p, `起動：${fa.name}（【アクセル】）`);
    if (ng.s.pay === "kou") kouDiscardAutoK(st, other(p), ng.fc);
    else if (ng.s.pay === "kouAddHandK2") kouNegAddK2(st, other(p), ng, `【アクセル】${fa.name}`);  // 9期 K2 BS43-X01
    log(st, other(p), `${cnameFc(ng.fc)}：【アクセル】${fa.name} の効果を無効にした`);
    const pay = ab.steps.find(t => t.op === "pay"); queueAbility(st, p, fc, {kind: "trigger", steps: (pay ? [pay] : []).concat([{op: "accelVoidK"}]), text: `【アクセル】${fa.name}（無効）`}, "起動");
    if (k0 === "flash") for (const w of st.pend || []) if (w.auto) w.auto.flash = true;
    st.windows.unshift(...st.pend); st.pend = [];
    setAfter(st, k0 === "flash" ? {then: "flash_used", player: p} : {then: "prompt", kind: k0, player: p});
    if (!nextWindow(st)) windowsDone(st); return; } }
  log(st, p, `起動：${fa.name}`);
  if (inHand && ab.steps && ab.steps.some(t => t.op === "temotoSelf") && accelNegated9W3(st, p, fc, fa, ab)) { setAfter(st, k === "flash" ? {then: "flash_used", player: p} : {then: "prompt", kind: k, player: p}); if (!nextWindow(st)) windowsDone(st); return; }  // 9期 W3：相手の効果で【アクセル】を無効にされた
  if (inHand && ab.steps && ab.steps.some(t => t.op === "temotoSelf")) godNegOfferW10(st, p, fc, fa.name);
  queueAbility(st, p, fc, ab, "起動");
  if (k === "flash") for (const w of st.pend || []) if (w.auto) w.auto.flash = true;
  if (ab.kw === "増幅") fireEvent(st, "zoufuku", {owner: p, card: fc, by: p});
  st.windows.unshift(...st.pend); st.pend = [];
  setAfter(st, k === "flash" ? {then: "flash_used", player: p} : {then: "prompt", kind: k, player: p});
  if (!nextWindow(st)) windowsDone(st);
}

// ---- 9期 担当 W4 の部品（PARTS.md「9期 担当 W4 の部品」） ----
function srcSpiritW4(st, p, u) { if (u == null) return false; try { const at = cardAt(st, u); return at[0] === p && at[1] === "field" && isSpK(face(at[2].no, at[2].side || "A").kind); } catch (e) { return false; } }
// 状態 nameAs（tgt self）の名前の一覧（絞り names 用。9期 W4 BSC31-040 Lv3「このスピリットはカード名：「A」か「B」としても扱う」）。常時効果の条件から cardOk に戻ってきたときは見ない（くり返し止め）
let nameAsDepthW4 = 0;
function selfNameAsW4(st, q, fc) { if (nameAsDepthW4 || !st.players || !st.players[q] || !st.players[q].field.includes(fc)) return []; nameAsDepthW4++; try { return staticActive(st, q, fc).filter(([s]) => s.op === "flag" && s.k === "nameAs" && s.tgt === "self").map(([s]) => String(s.v)); } catch (e) { return []; } finally { nameAsDepthW4--; } }
// selfNameAsW4 の軽い入口：nameAs（tgt self）の能力を持つカードのときだけ調べる（絞り nameHas・7種類の判定用）
function selfNamed(st, q, fc) { if (!st || !st.players || !st.players[q] || !st.players[q].field.includes(fc)) return []; return fieldAbs(fc, st, q).some(a => (a.statics || a.steps || []).some(t => t.op === "flag" && t.k === "nameAs" && t.tgt === "self")) ? selfNameAsW4(st, q, fc) : []; }
function bpNoBraveW4(st, q, fc) { const b = bp(st, q, fc), lv = level(st, q, fc); return Math.max(0, b - (lv > 0 && !noBraveBp(st, q) ? bravesOf(fc).reduce((t, x) => t + (braveFace(x).braveBp || 0), 0) : 0)); }

const ACTIONS = {order: actOrder, mulligan: actMulligan, summon: actPlay, place: actPlay, magic: actPlay,
  core: actCore, burst_set: actBurstSet, mirage_set: actMirageSet, effect: actEffect, end_step: actEndStep,
  fuse: actFuse, summon_early: actSummonEarly, revive: actRevive, brave_lr: actBraveLr, split: actSplit, attack: actAttack, block: actBlock, no_block: actNoBlock, pass: actPass, op: actOp, done: actDone, choose: actChoose, activate: actActivate, kourin: actKourin, kengen: actKengen};

root.Engine = {__ruleFlags: ruleFlags, __battleNext: battleNext, RuleError, isEternal, FORMAT_NAME, hasKeishou, STEPS, STEP_JA, ZONE_JA, other, loadCards, getCard, face, lookup, parseDeck, checkDeck, limitOf, hasEraLimits, ERA_LIMITS,
  newGame, apply, view, legal, runInline, condOk, payCost, mirageCost, soulMagicOk, lv1Cost, level, bp, totalCores, fieldSymbols, symsOf,
  fieldAbilities: (st, uid) => { const [q, z, fc] = cardAt(st, uid); return z === "field" ? abilitiesOf(fc, st, q) : face(fc.no, fc.side || "A").abilities.concat(z === "hand" ? handMagicAbs(st, q, fc).concat(accelGrantsW2(st, q, fc)) : []); },
  fuseBlock, fieldAbs, kourinOpts, kengenOpts, hasBurst, cardAt, tapHelpers, maxMatch, handPayOk, cards: () => CARDS, cardOk, selCands, blockers, mustBlock, forcedBlockers, abKw, canAttack, flashSummonAb, mustAttackers, magicOk, summonCapped, famsOf, ruleFlags, trashNameOf, curCost};
})(typeof window !== "undefined" ? window : globalThis);
