// 効果文 → 効果コード（エンジンが実行する手順の並び）に変える。window.EffectParser = {parseFace}
// 1行＝1つの効果。頭の [Lv1-2]・『召喚時』・【起動：メイン】・〔ターン1回〕 を読み、本文を文ごとに手順へ変える。
// 読めない文はそこだけ手動（note）。読める手順が1つも無い効果は steps=null（手動で処理する窓を開く）。読める型は下の SENT に足していく。
//
// 手順（step）の種類
//   sel     対象を選ぶ  {who: op|me, type: spirit|nexus|both, n, upto, all, chooser: me|op, f: 条件}
//   act     選んだ対象（tgt: sel）かこのカード（tgt: self）に  {what: destroy|bounce|tap|heavy|untap|deck_bottom|remove}
//   bp      BP 増減  {tgt, d, dur: turn|battle|static}
//   rmcore  コアを取り除く  {tgt, n, to: reserve|trash|void, keepSoul, until}
//   addcore コアを置く  {from: void|trash, n, to: self|sel|reserve|trash|life}
//   draw / life（相手のライフを減らす）/ mill（相手のデッキを破棄）/ ifdid（「そうしたなら」）/ pay（コスト支払い）
//   if（読める条件）/ ask（読めない条件：本人に聞く）/ alt（「かわりに」：次の sel・act を差し替える）/ note（読めない文：そこだけ手動）
//   bpall   条件に合う自分のスピリットすべてを BP 増減（常時効果）
(function (root) {
"use strict";

const TRIG = {
  "召喚時": ["summon"], "配置時": ["place"], "アタック時": ["attack"], "ブロック時": ["block"],
  "アタック/ブロック時": ["attack", "block"], "召喚/アタック時": ["summon", "attack"], "召喚/配置時": ["summon", "place"], "破壊時": ["destroyed"], "相手による破壊時": ["destroyed_by_op"],
  "自分のアタックステップ開始時": ["start_attack_self"], "相手のアタックステップ開始時": ["start_attack_op"],
  "お互いのアタックステップ開始時": ["start_attack_self", "start_attack_op"], "自分のメインステップ開始時": ["start_main_self"],
  "自分のエンドステップ": ["end_self"], "自分のドローステップ": ["draw_self"],
  "自分のスタートステップ": ["start_self"], "相手のスタートステップ": ["start_op"], "お互いのスタートステップ": ["start_self", "start_op"],
  "自分のコアステップ": ["core_self"], "相手のドローステップ": ["draw_op"], "相手のエンドステップ": ["end_op"], "お互いのエンドステップ": ["end_self", "end_op"],
  "相手のメインステップ開始時": ["start_main_op"],
  "自分のリフレッシュステップで回復する時": ["refresh_untap_self"],  // 初年度 魔界侯爵コキュートス（読み替えでだけ出る）
  "自分のスタートステップ開始時": ["start_self"], "相手のスタートステップ開始時": ["start_op"], "お互いのスタートステップ開始時": ["start_self", "start_op"],
  "煌臨時": ["kourin"], "顕現時": ["kengen"], "顕現/アタック時": ["kengen", "attack"], "召喚/顕現時": ["summon", "kengen"], "召喚/顕現/アタック時": ["summon", "kengen", "attack"],  // 顕現したとき（engine.js actKengen）
 "このミラージュのセット時": ["mirage_set"], "ミラージュのセット時": ["mirage_set"],  // ミラージュをセットしたとき（engine.js actMirageSet）
  // 7期〜：煌臨したとき（engine.js actKourin）
  "召喚/煌臨時": ["summon", "kourin"], "召喚/煌臨/転醒時": ["summon", "kourin", "tenkai"], "召喚/転醒時": ["summon", "tenkai"], "転醒時": ["tenkai"],  // 転醒（tenkai）は未実装（誘発は起きない）
};
// 7期〜：「召喚/破壊時」「煌臨/アタック時」「転醒/アタック時」などの組み合わせは、"/" で分けたそれぞれの「〇〇時」を合わせて読む（どれかが読めなければ null）
function comboTrig(h) {
  if (!/\//.test(h) || !/時$/.test(h)) return null;
  const parts = h.replace(/時$/, "").split("/"), out = [];
  for (const x of parts) { const t = TRIG[x + "時"]; if (!t) return null; for (const e of t) if (!out.includes(e)) out.push(e); }
  return out;
}
const PERIOD = new Set(["自分のリフレッシュステップ", "相手のリフレッシュステップ", "お互いのリフレッシュステップ", "リフレッシュステップ", "自分のアタックステップ", "相手のアタックステップ", "お互いのアタックステップ", "アタック中", "ブロック中",
  "アタック/ブロック中", "自分のターン", "相手のターン", "自分のメインステップ", "相手のメインステップ", "お互いのメインステップ"]);

// 対象の条件（「疲労状態の」「BP5000以下の」「系統：「海緑」を持つ」など）を読む。読み残しがあれば null
function parseDesc(s) {
  const f = {};
  s = s.trim();
  if (/シンボルを持たないブレイヴと合体している/.test(s)) { f.braveNoSym = true; f.fused = true; s = s.replace(/シンボルを持たないブレイヴと合体している合?体?/, "").replace(/^の/, ""); }  // 7期 BS36：シンボルを持たないブレイヴと合体している（絞り braveNoSym）
  if (/⟦両⟧/.test(s)) { f.spu = true; s = s.replace(/⟦両⟧/g, "").trim(); }  // 6期「スピリット/アルティメット」（normalize が入れる印）
  if (/⟦極⟧/.test(s)) { f.ult = true; s = s.replace(/⟦極⟧/g, "").trim(); }  // 6期「アルティメット」
  const R = [
    [/^(疲労|回復)状態の/, m => { f.state = m[1] === "疲労" ? "tapped" : "up"; }],
    [/^重疲労状態の/, () => { f.state = "tapped"; f.heavy = true; }],  // 7期 BS41（重疲労）
    [/^カード名：「([^」]+)」以外の/, m => { f.notNames = (f.notNames || []).concat([m[1]]); }],  // 7期 BS42-055
    [/^煌臨中ではない/, () => { f.noKou = true; }],  // 7期 BS42-043
    [/^最もLvの高い/, () => { f.lvTopOp = true; }],  // 5期（engine.js resolveF）
    [/^最も(コスト|BP)の(高い|低い)/, m => { f[{コスト高い: "costTopOp", コスト低い: "costLowOp", BP高い: "bpTopOp", BP低い: "bpLowOp"}[m[1] + m[2]]] = true; }],  // 相手のフィールドで最も〜（engine.js resolveF）
    [/^創界神(?=ネクサス|$)/, () => { f.god = true; }],
    [/^創界石(?=ネクサス|$)/, () => { f.fam = (f.fam || []).concat(["創界石"]); }],  // 7期 BS54：創界石ネクサス＝系統「創界石」のネクサス
    [/^神話(?=ブレイヴ|$)/, () => { f.fam = (f.fam || []).concat(["神話"]); }],  // 7期 BS48：神話ブレイヴ＝系統「神話」のブレイヴ  // 部品 god：創界神ネクサス（engine.js cardOk。創界神ネクサスを対象にした効果）
    [/^カードが下にある/, () => { f.hasUnder = true; }],  // 6期（部品 under）
    [/^系統[:：]((?:「[^」]+」\/?)+)を持つブレイヴと合体している/, m => { f.braveFam = m[1].match(/「([^」]+)」/g).map(y => y.slice(1, -1)); f.fused = true; }],  // 6期 BS29-066（部品 braveFam）
    [/^((?:\[[^\]\[]+\]\/?)+)と合体している/, m => { f.braveNames = m[1].match(/\[[^\]]+\]/g).map(y => y.slice(1, -1)); f.fused = true; }],  // 6期 BSC16-023（部品 braveNames）
    [/^トラッシュに置いたカードと同じ系統を持つ/, () => { f.famUTrash = true; }],  // 6期 BS30-053（Uトリガー）
    [/^カードが(\d+)枚以上、?下にある/, m => { f.underMin = +m[1]; }],  // 6期 BS27-015
    [/^(バトル|アタック|ブロック)している/, m => { f.battle = m[1] === "バトル" ? "any" : m[1]; }],  // 6期ほか（engine.js cardOk f.battle）
    [/^バースト効果を持(つ|たない)/, m => { f.hasBurst = m[1] === "つ"; }],
    [/^「([^」]+)」効果を持つ/, m => { f.text = m[1]; }],
    [/^BP(\d+)(以下|以上)(?:の|で)/, m => { f[m[2] === "以下" ? "bpMax" : "bpMin"] = +m[1]; }],
    [/^コスト(\d+)(以下|以上)(?:の|で)/, m => { f[m[2] === "以下" ? "costMax" : "costMin"] = +m[1]; }],
    [/^Lv(\d+)の/, m => { f.lv = +m[1]; }],
    [/^Lv(\d+(?:\/Lv\d+)+)の/, m => { f.lvIn = m[1].split("/").map(x => +x.replace("Lv", "")); }],
    [/^系統：「([^」]+)」と「([^」]+)」を持つ/, m => { f.famAll = [m[1], m[2]]; }],
    [/^系統：((?:「[^」]+」(?:か|\/)?)+)を持つ/, m => { f.fam = [...m[1].matchAll(/「([^」]+)」/g)].map(x => x[1]); }],
    [/^系統：((?:「[^」]+」(?:か|\/)?)+)を持たない/, m => { f.famNot = [...m[1].matchAll(/「([^」]+)」/g)].map(x => x[1]); }],  // 4期
    [/^コスト((?:\d+\/)+\d+)(?:の|で)/, m => { f.costIn = m[1].split("/").map(Number); }],
    [/^コスト(\d+)(?:の|で)/, m => { f.costIn = [+m[1]]; }],
    [/^コア(\d+)個の/, m => { f.cores = +m[1]; }],
    [/^コア(\d+)個(以下|以上)の/, m => { f[m[2] === "以下" ? "coresMax" : "coresMin"] = +m[1]; }],
    [/^([赤紫緑白黄青])の相手のスピリットにブロックされている/, m => { f.blockedByF = {color: m[1]}; }],  // 初年度 ダイヤモンドの月
    [/^(アタック|ブロック|アタック\/ブロック)している/, m => { f.battle = m[1]; }],
    [/^(アタック\/ブロック|アタック|ブロック)していない/, m => { f.notBattle = m[1]; }],
    [/^BP(\d+)の/, m => { f.bpMax = +m[1]; f.bpMin = +m[1]; }],
    [/^シンボル(\d+)つ以上の/, m => { f.symMin = +m[1]; }],
    [/^シンボル(\d+)つ以下の/, m => { f.symMax = +m[1]; }],  // 7期 BS46-014
    [/^シンボル(?:が)?(\d+)つの/, m => { f.symEq = +m[1]; }],
    [/^真界放状態の/, () => { f.soul = true; }],
    [/^重疲労状態ではない/, () => { f.notHeavy = true; }],
    [/^そのスピリットと同じコストで/, () => { f.costEqEv = true; }],
    [/^【([^】]+)】と([赤紫緑白黄青])のEXシンボルを持つ/, m => { f.kw = m[1]; f.exColor = m[2]; }],
    [/^((?:【[^】]+】、?)+)のうち、?どれか1つでも持っている/, m => { f.kwIn = [...m[1].matchAll(/【([^】]+)】/g)].map(x => x[1]); }],  // 7期 BS33
    [/^破壊時効果を持つ/, () => { f.text = "破壊時"; }],
    [/^このスピリットをブロックしている/, () => { f.blockingSelf = true; }],
    [/^合体している/, () => { f.fused = true; }],  // 3期 ブレイヴ：合体スピリット（OLD3 が「合体スピリット」を「合体しているスピリット」に）
    [/^合体していない/, () => { f.fused = false; }],
    [/^合体(?!し)/, () => { f.fused = true; }],  // 7期：「自分の緑の合体スピリット」（合体している）
    [/^効果の記述を持たない/, () => { f.vanilla = true; }],
    [/^効果の記述を持つ/, () => { f.notVanilla = true; }],
    [/^系統(\d+)つ以上を持つ/, m => { f.famMin = +m[1]; }],
    [/^(ソウルコアが置かれていない|真界放していない)/, () => { f.noSoul = true; }],
    [/^ソウルコアが置かれている/, () => { f.soul = true; }],
    [/^このスピリットと同じBPの/, () => { f.bpEqSelf = true; }],
    [/^(回復状態|疲労状態)(?:で|の)/, m => { f.state = m[1] === "疲労状態" ? "tapped" : "up"; }],
    [/^このスピリット以外の/, () => { f.notSelf = true; }],
    [/^このスピリットのシンボルと同じ色の/, () => { f.colorSelfSym = true; }],  // 7期 BS35-071（engine resolveF）
    [/^このターンに【操霊】で召喚された/, () => { f.souryouTurn = true; }],
    [/^EXシンボルを持つ/, () => { f.exSym = true; }],
    [/^(?:消滅|破壊)したスピリット以外の/, () => { f.notEv = true; }],
    [/^本来はネクサスの/, () => { f.origNexus = true; }],
    [/^この(?:スピリット|カード)と異なるカード名で/, () => { f.diffNameSelf = true; }],
    [/^「BPを\+する」効果を受けている/, () => { f.buffed = true; }],
    [/^そのスピリットのコスト以下の/, () => { f.costLeEv = true; }],
    [/^(?:そのスピリット|このスピリット)のBP以下の/, () => { f.bpLeSelf = true; }],
    [/^このスピリットのコスト以下の/, () => { f.costLeSelf = true; }],  // BS39-042
    [/^【煌臨中】の/, () => { f.hasKou = true; }],  // BS40（煌臨元カードが下にある）  // 5期（ブロックされたとき＝byF では、ブロックされたスピリットのBP以下）
    [/^(召喚時|破壊時|アタック時|ブロック時)効果を持つ/, m => { f.hasTrig = (TRIG[m[1]] || [])[0]; }],
    [/^(召喚時|破壊時|アタック時|ブロック時)効果を持たない/, m => { f.noTrig = (TRIG[m[1]] || [])[0]; }],
    [/^(?:召喚された|その破壊された)スピリットのBP以下のBPを持つ/, () => { f.bpLeEv = true; }],
    [/^ブロック時効果を持つ/, () => { f.textRe = "『[^』]*ブロック時』"; }],  // 「ブロック時効果を持つ」という言及は数えない（2026-12-08 モルタライザー）
    [/^《(神?煌臨)》を持つ/, m => { f.kwKou = m[1]; }],
    [/^カード名に「([^」]+)」か「([^」]+)」と入った/, m => { f.anyOf = [{nameHas: m[1]}, {nameHas: m[2]}]; }],  // 7期 BS39-033
    [/^効果名に「([^」]+)」と入っている効果を持つ/, m => { f.kwHas = m[1]; }],  // 7期 BS38-RV009：【〜神速】など、名前に X を含む【】の効果を持つ（engine kwHas）
    [/^最もコアの置かれている/, () => { f.coreTopOp = true; }],
    [/^本来のコスト(?:が)?(\d+)以上の/, m => { f.costMin = +m[1]; }], [/^本来のコスト(?:が)?(\d+)以下の/, m => { f.costMax = +m[1]; }],  // 7期 BS38-RV001：手札のカードの絞りでは本来のコスト＝カードのコスト
    [/^自分の手元の(.*?)カードの枚数以下のコストの/, m => { const g = parseDesc(m[1].replace(/スピリット$/, "")); if (g) { if (/スピリット$/.test(m[1])) g.kindIs = "spirit"; f.costLeTemoto = g; } }],  // 7期 BS38-045（engine resolveF）  // 7期 BS38-RV006（engine：相手の場で最もコアが多い）
    [/^発動したバーストのコスト以下の/, () => { f.costLeLastBurst = true; }],  // 7期 BS38-044（engine：st.lastBurst）
    [/^異魔神ブレイヴと合体している/, () => { f.fused = true; f.braveFam = "異魔神"; }],  // 7期 BS38-RV032（engine braveFam：合体しているブレイヴの系統）  // 7期 BS40「《煌臨》を持つ」：煌臨の能力を持つカード（engine kwKou）
    [/^((?:【[^】]+】(?:\/|か))+【[^】]+】)を持つ/, m => { f.kwIn = [...m[1].matchAll(/【([^】]+)】/g)].map(x => x[1]); }],
    [/^【([^】]+)】を持つ/, m => { f.kw = m[1]; }],
    [/^【([^】]+)】を持たない/, m => { f.kwNot = m[1]; }],
    [/^《煌臨》を持たない/, () => { f.noKourinKw = true; }],  // 7期 BS43-039  // 2期「【転召】を持たない相手のスピリット」
    [/^([赤紫緑白黄青](?:\/[赤紫緑白黄青])+)の/, m => { f.colorIn = m[1].split("/"); }],
    [/^([赤紫緑白黄青])のスピリット以外の、?/, m => { f.colorNot = m[1]; }],
    [/^Lv(\d+)(以下|以上)の/, m => { f[m[2] === "以下" ? "lvMax" : "lvMin"] = +m[1]; }],
    [/^コスト(\d+)以外の/, m => { f.costNot = +m[1]; }],
    [/^コスト((?:\d+\/)+\d+)以外の/, m => { f.costNotIn = m[1].split("/").map(Number); }],  // 5期
    [/^シンボル(\d+)つだけを持つ/, m => { f.symEq = +m[1]; }],  // 5期
    [/^シンボル(\d+)つを持つ/, m => { f.symEq = +m[1]; }],  // 5期 EX13-04
    [/^シンボルを持たない/, () => { f.symEq = 0; }],  // 5期（BS19-040）
    [/^このスピリットよりコストの低い/, () => { f.costLtSelf = true; }],  // 5期（BS20-061）
    [/^カード名に((?:「[^」]+」(?:\/|か))+「[^」]+」)と入っている/, m => { f.nameIn = [...m[1].matchAll(/「([^」]+)」/g)].map(x => x[1]); }],
    [/^カード名に「([^」]+)」と入っている/, m => { f.nameHas = m[1]; }],
    [/^《?継召》?を持つ/, () => { f.keishou = true; }],
    [/^分身(?=スピリット|$)/, () => { f.fam = (f.fam || []).concat(["分身"]); }],
    [/^((?:\[[^\]\[]+\]\/?)+)(?=スピリット|アルティメット|⟦[両極]⟧|$)/, m => { f.names = m[1].match(/\[[^\]]+\]/g).map(t => t.slice(1, -1)); }],  // 6期「自分の[名前]」：その名前のカード  // 6期「自分の分身スピリット」（系統：「分身」のトークン）
    [/^([赤紫緑白黄青])の/, m => { f.color = m[1]; }],
    [/^カード名に「([^」]+)」を含む/, m => { f.nameHas = m[1]; }],
    [/^「([^」]+)」以外の/, m => { f.notName = m[1]; }],
    [/^([赤紫緑白黄青])以外の/, m => { f.colorNot = m[1]; }],
    [/^([赤紫緑白黄青])(\d)色の/, m => { f.color = m[1]; f.nColors = +m[2]; }],  // 7期 BSC33-001「黄1色の」：その色を持ち、ちょうどN色（engine nColors）
    [/^(?:の|で|、)/, () => {}],
  ];
  let guard = 0;
  while (s && guard++ < 20) {
    let hit = false;
    for (const [re, fn] of R) { const m = s.match(re); if (m) { fn(m); s = s.slice(m[0].length); hit = true; break; } }
    if (!hit) return null;
  }
  return s ? null : f;
}
const TYPE = {"スピリット": "spirit", "ネクサス": "nexus", "スピリット/ネクサス": "both"};
const WHO = {"相手": "op", "自分": "me", "お互い": "any", "自分か相手": "any"};
const ZONE = {"リザーブ": "reserve", "トラッシュ": "trash", "ボイド": "void", "ライフ": "life"};
const ACT = {"破壊する": "destroy", "手札に戻す": "bounce", "疲労させる": "tap", "重疲労させる": "heavy", "回復させる": "untap",
  "デッキの下に戻す": "deck_bottom", "好きな順でデッキの下に戻す": "deck_bottom", "デッキの上に戻す": "deck_top", "除外する": "remove"};

// 「〜なら」の条件。{t: life_le|hand_le|soul_reserve|all|count, ...}。読めなければ null
function parseCond(c) {
  if (/[」]\/「.*が合計\d+体以上いる$/.test(c)) c = c.replace(/が合計(\d+)体以上いる$/, "が$1体以上いる");  // 「系統：A/Bを持つスピリットが合計N体以上」＝どちらかを持つものの数（6期 BS25-038）
  { const r7 = parseCond7(c); if (r7) return r7; }  // 7期（BS31〜）
  { const rA = parseCondA(c); if (rA) return rA; }  // 5期 実装A（BS19〜BS21）
  if (/^このターン相手が1回もアタックして(?:こなかった|いなかった)$/.test(c)) return {t: "op_no_attack"};  // 4期
  let m;
  c = c.replace(/^さらに、/, "").replace(/^ドローする時、/, "");
  if ((m = c.match(/^(.*?)相手のスピリットをブロックした$/))) { const f = parseDesc(m[1]); return f && {t: "attacker_f", f}; }
  if ((m = c.match(/^(コスト[\d\/]+)(?:の(?:(.*?)カード)?)?$/))) { const f = parseDesc(m[1] + "の" + (m[2] || "")); return f && {t: "sel_f", f}; }
  if (/^【魔述】でこのカードを使用していた$/.test(c)) return {t: "majutsu"};
  if ((m = c.match(/^(?:それ|そのカード)が(.*?)(スピリット|ネクサス|マジック)カード$/))) { const f = parseDesc(m[1]); return f && {t: "and", a: {t: "sel_kind", kind: {スピリット: "spirit", ネクサス: "nexus", マジック: "magic"}[m[2]]}, b: {t: "sel_f", f}}; }  // 2期「そのカードが〜のとき」
  if (/^BP比べで破壊された$/.test(c)) return {t: "died_bp"};
  { const mo = c.match(/^(?:そのカード|オープンしたカード)がコスト(\d+)(以上|以下)$/); if (mo) return {t: "open_f", f: mo[2] === "以上" ? {costMin: +mo[1]} : {costMax: +mo[1]}}; }  // 6期 BSC16-025  // 初年度『破壊時』の条件
  if (/^自分のアタックステップに置いた$/.test(c)) return {t: "and", a: {t: "step_attack", who: "me"}, b: {t: "did"}};
  if ((m = c.match(/^破棄したカードが(.+を持つ)$/))) { const f = parseDesc(m[1]); return f && {t: "picked_f", f}; }
  if ((m = c.match(/^戻したカードすべてが(.+を持つ)$/))) { const f = parseDesc(m[1]); return f && {t: "sel_f", f}; }
  if ((m = c.match(/^自分(?:のフィールドに|の)([赤紫緑白黄青])と([赤紫緑白黄青])のスピリットがいる$/))) return {t: "and", a: {t: "count", who: "me", type: "spirit", f: {color: m[1]}, min: 1}, b: {t: "count", who: "me", type: "spirit", f: {color: m[2]}, min: 1}};  // 2期 シャドウブレイド
  if ((m = c.match(/^(.*?)(自分|相手)の(.*?)スピリットのコスト合計が(\d+)以上$/))) { const f = parseDesc(m[1] + m[3]); if (f) return {t: "cost_sum", who: m[2] === "相手" ? "op" : "me", type: "spirit", f, min: +m[4]}; }  // 6期 P14-X07
  if ((m = c.match(/^その(?:⟦[両極]⟧)?スピリットがコスト(\d+)(以上|以下)$/))) return {t: "sel_f", f: {[m[2] === "以上" ? "costMin" : "costMax"]: +m[1]}};  // 6期 BS26-X05（破壊したそのスピリット）
  if ((m = c.match(/^ヒットしたカードが([赤紫緑白黄青])のカード$/))) return {t: "uhitCard", type: null, f: {color: m[1]}};  // 6期 BS27-066
  if ((m = c.match(/^ヒットしたカード(?:が|の)(.*?)(スピリット|マジック|ネクサス|ブレイヴ|アルティメット)カード$/))) { const f = parseDesc(m[1]); if (f) { if (m[2] === "ブレイヴ") f.brave = true; if (m[2] === "アルティメット") f.ult = true; return {t: "uhitCard", type: {スピリット: "spirit", マジック: "magic", ネクサス: "nexus", ブレイヴ: "spirit", アルティメット: "spirit"}[m[2]], f}; } }  // 6期 SD26-X02
  if ((m = c.match(/^(?:お互い|自分か相手)の(.*?)スピリットがいる$/))) { const f = parseDesc(m[1]); return f && {t: "or", a: {t: "count", who: "me", type: "spirit", f, min: 1}, b: {t: "count", who: "op", type: "spirit", f, min: 1}}; }  // 初年度
  if ((m = c.match(/^(.*?)(自分|相手)の(.*?)(スピリット\/ネクサス|スピリット|ネクサス)が(\d+)(?:体|つ)以上$/))) { const f = parseDesc(m[1] + m[3]); return f && {t: "count", who: WHO[m[2]], type: TYPE[m[4]], f, min: +m[5]}; }
  if ((m = c.match(/^(.*?)(自分|相手)の(.*?)(スピリット\/ネクサス|スピリット|ネクサス)が(\d+)(?:体|つ)以下$/))) { const f = parseDesc(m[1] + m[3]); return f && {t: "count", who: WHO[m[2]], type: TYPE[m[4]], f, min: 0, max: +m[5]}; }
  if ((m = c.match(/^(.+?)自分の「([^」]+)」がいる$/))) { const f = parseDesc(m[1]); return f && {t: "count", who: "me", type: "spirit", f: Object.assign(f, {nameHas: m[2]}), min: 1}; }
  for (const [re, fix] of [[/^(.+?)で、(.+)$/, a => a], [/^(.+?)ていて、(.+)$/, a => a + "ていた"], [/^(.+?)を持ち、(.+)$/, a => a + "を持つ"], [/^(.+?)があり、(.+)$/, a => a + "がある"]]) {
    if ((m = c.match(re))) { const a = parseCond(fix(m[1])), b = a && parseCond(m[2]); if (a && b) return {t: "and", a, b}; }
  }
  if (/^自分のトラッシュにEXシンボルがない$/.test(c)) return {t: "trash_ex_none"};
  if (/^このターンに自分のスピリット\/マジックの効果で相手のスピリットを消滅\/破壊していた$/.test(c)) return {t: "op_killed_turn"};
  if ((m = c.match(/^このターンに自分の効果で(.*?)自分の(.*?)スピリットを破壊していた$/))) { const f = parseDesc(m[1] + m[2]); return f && {t: "self_destroyed_turn", f}; }
  if (/^このターンに相手のライフが減っていなかった$/.test(c)) return {t: "op_life_not_lost"};
  if (/^この効果発揮後、/.test(c)) return parseCond(c.replace(/^この効果発揮後、/, ""));  // 7期 BS31-098
  if (/^(?:召喚)?コスト(?:の支払い)?にソウルコアを使用していた$/.test(c)) return {t: "soul_paid"};
  if (/^(?:このスピリット|このネクサス|このブレイヴ)にソウルコアが置かれている$/.test(c)) return {t: "self_soul"};
  if (/^(?:召喚)?コストの支払いにソウルコアを使用していた$/.test(c)) return {t: "soul_paid"};
  if ((m = c.match(/^(自分|相手)のターン$/))) return {t: "turn_of", who: WHO[m[1]]};
  if ((m = c.match(/^(自分|相手)のリザーブにコアがある$/))) return {t: "zone_cores", who: WHO[m[1]], zone: "reserve", min: 1};
  if ((m = c.match(/^アタックしたスピリットが(.+を持つ)$/))) { const f = parseDesc(m[1]); return f && {t: "attacker_f", f}; }
  if ((m = c.match(/^それが「([^」]+)」$/))) return {t: "sel_f", f: {names: [m[1]]}};
  if ((m = c.match(/^それが、?(.+?を持つ|コスト[\d\/]+)$/))) { const f = parseDesc(/持つ$/.test(m[1]) ? m[1] : m[1] + "の"); return f && {t: "sel_f", f}; }
  if ((m = c.match(/^(スピリット|ネクサス)を戻した$/))) return {t: "sel_kind", kind: m[1] === "スピリット" ? "spirit" : "nexus"};
  if ((m = c.match(/^(\d+)枚戻した$/))) return {t: "sel_ge", n: +m[1]};
  if ((m = c.match(/^自分の([赤紫緑白黄青])シンボルがある$/))) return {t: "sym_ge", c: m[1], n: 1};
  if ((m = c.match(/^カード名の異なる(.*?)自分のスピリットが(\d+)体以上(?:いる)?$/))) { const f = parseDesc(m[1]); return f && {t: "distinct_ge", f, n: +m[2]}; }  // 6期 BSC16-034・BSC16-033
  if ((m = c.match(/^フィールドに(.*?)自分のブレイヴがある$/))) { const f = parseDesc(m[1]); return f && {t: "brave_field", f}; }  // 6期 BS29-012：合体しているブレイヴもスピリット状態のブレイヴも
  if ((m = c.match(/^自分の((?:[赤紫緑白黄青]\/)?極)シンボルがある$/))) { const cs = m[1].split("/"); return {t: "sym_ge", c: cs[0], anyOf: cs, n: 1}; }  // 6期【連鎖：条件《赤/究極シンボル》】「赤・究極」：赤か究極のシンボル
  if ((m = c.match(/^(.*?)自分の「([^」]+)」がいない$/))) { const f = parseDesc(m[1]); return f && {t: "count", who: "me", type: "spirit", f: Object.assign(f, {nameHas: m[2]}), min: 1, none: true}; }
  if ((m = c.match(/^自分か相手のライフが(\d+)以下$/))) return {t: "any_life_le", n: +m[1]};
  if (/^このターンに相手のスピリットが消滅していた$/.test(c)) return {t: "op_vanished_any"};
  if ((m = c.match(/^ターンの(\d+)回目以降のアタック$/))) return {t: "attacks_ge", n: +m[1]};
  if ((m = c.match(/^(.*?)自分の効果で破壊されていた$/))) { const f = parseDesc(m[1]); return f && {t: "destroyed_by_src", f}; }
  if ((m = c.match(/^自分のライフ(?:のコア)?が(\d+)(?:個)?以下$/))) return {t: "life_le", n: +m[1]};  // 「ライフのコアが2個以下」も（5期 BS23-081）
  if ((m = c.match(/^相手のトラッシュに(.*?)カードが(\d+)枚以上ある$/))) { const f = parseDesc(m[1]); return f && {t: "trash_count", who: "op", f, type: null, min: +m[2]}; }
  if ((m = c.match(/^自分のトラッシュのカードすべてが([赤紫緑白黄青])$/))) return {t: "trash_all_color", c: m[1]};
  if ((m = c.match(/^このスピリットが(回復|疲労)状態$/))) return {t: "self_state", up: m[1] === "回復"};
  if ((m = c.match(/^アタックしている相手のスピリットが(回復|疲労)状態$/))) return {t: "atk_state", up: m[1] === "回復"};
  if ((m = c.match(/^自分のフィールドに([赤紫緑白黄青])シンボルしかない$/))) return {t: "only_sym", c: m[1]};
  if (/^このターンに自分の効果で相手のスピリットが消滅していた$/.test(c)) return {t: "op_vanished_turn"};
  if (/^このターンに自分の効果で自分のスピリットを破壊していた$/.test(c)) return {t: "self_destroyed_turn"};
  if (/^ソウルコアが置かれていないこのスピリット$/.test(c)) return {t: "self_nosoul"};
  if ((m = c.match(/^(.*?)(自分|相手)の(.*?)(スピリット\/ネクサス|スピリット|ネクサス)がいない$/))) { const f = parseDesc(m[1] + m[3]); return f && {t: "count", who: WHO[m[2]], type: TYPE[m[4]], f, min: 1, none: true}; }
  if ((m = c.match(/^自分の手札が(\d+)枚以下$/))) return {t: "hand_le", n: +m[1]};
  if (/^自分のリザーブにソウルコアがある$/.test(c)) return {t: "soul_reserve"};
  if ((m = c.match(/^自分のフィールドに([赤紫緑白黄青])のスピリット(\/ネクサス)?しか(?:ない|いない)$/))) return {t: "only_color", c: m[1], sp: !m[2]};  // 4期
  if (/^相手によって破壊された$/.test(c)) return {t: "died_byop", whole: true};
  if (/^相手の効果で破壊された$/.test(c)) return {t: "died_opfx", whole: true};  // 6期（『破壊時』の中）  // 4期（『破壊時』の中）
  if ((m = c.match(/^(自分|相手)のフィールドのスピリット\/ネクサスの色が(\d+)色以上$/))) return {t: "field_colors", who: WHO[m[1]], min: +m[2]};  // 4期
  if ((m = c.match(/^【歌】を持つマジックカードが(自分|相手)のフィールドにある$/))) return {t: "song_on", who: WHO[m[1]]};  // 6期 BSC18
  if ((m = c.match(/^(自分|相手)のスピリットの色が(\d+)色以上$/))) return {t: "colors_ge", who: WHO[m[1]], n: +m[2]};  // 5期 X13-16
  if ((m = c.match(/^このスピリットのコアが(\d+)個$/))) return {t: "self_cores", n: +m[1]};  // 4期
  if ((m = c.match(/^(.*?)(自分|相手)の(.*?)(スピリット|ネクサス)が(\d+)(?:体|つ)$/))) { const f = parseDesc(m[1] + m[3]); return f && {t: "count", who: WHO[m[2]], type: TYPE[m[4]], f, min: +m[5], max: +m[5]}; }  // 4期「自分のスピリットが1体の間」
  if ((m = c.match(/^(自分|相手)のバーストが(ある|ない)$/))) return {t: "burst_set", who: WHO[m[1]], none: m[2] === "ない"};  // 4期
  if ((m = c.match(/^(自分|相手)のバーストを?(?:セットしている|セットされている|がセットされている)$/)) || (m = c.match(/^(自分|相手)のバーストがセットされている$/))) return {t: "burst_set", who: WHO[m[1]]};  // 7期 BS38「自分のバーストをセットしているなら」
  if ((m = c.match(/^(自分|相手)のリザーブのコアが(\d+)個以上$/))) return {t: "reserve_ge", who: WHO[m[1]], n: +m[2]};
  if ((m = c.match(/^相手のライフが(\d+)以下$/))) return {t: "op_life_le", n: +m[1]};
  if (/^このターンに自分のライフが減っていた$/.test(c)) return {t: "life_lost_turn"};
  if ((m = c.match(/^(.+?)自分の(.*?)(⟦両⟧)?スピリットが(疲労|回復)している$/))) { const f = parseDesc(m[1] + m[2] + (m[3] || "")); if (f) return {t: "count", who: "me", type: "spirit", f: Object.assign({}, f, {state: m[4] === "疲労" ? "tapped" : "up"}), min: 1}; }  // 7期 BS35-070
  if ((m = c.match(/^自分の合体している\[([^\]]+)\]と\[([^\]]+)\]がいる$/))) return {t: "and", a: {t: "count", who: "me", type: "spirit", f: {fused: true, names: [m[1]]}, min: 1}, b: {t: "count", who: "me", type: "spirit", f: {fused: true, names: [m[2]]}, min: 1}};  // 7期 BS35-065・066
  if (/^自分のトラッシュにソウルコアがある$/.test(c)) return {t: "soul_trash"};
  if (/^自分のフィールドにソウルコアがある$/.test(c)) return {t: "soul_mine"};
  if ((m = c.match(/^(.+?)自分の(.*?)(⟦両⟧)?スピリットにソウルコアが置かれている$/))) { const f = parseDesc(m[1] + m[2] + (m[3] || "")); if (f) return {t: "soul_mine", kinds: ["spirit", "ultimate"], f}; }  // 7期 BS35-002（f：絞り）
  if (/^自分の手札が0枚$/.test(c)) return {t: "hand_le", n: 0};  // 7期 BS35-060  // 7期 BS33-064
  if (/^自分のソウルコアがある$/.test(c)) return {t: "soul_have"};  // 部品 soul_have（7期 BS33-068）：自分のソウルコアがゲームに残っている（除外・ボイドでない）
  if ((m = c.match(/^このターンに自分が(.*?)マジックカードを使用していた$/))) { const f = parseDesc(m[1]); return f && {t: "magic_used", f}; }
  if ((m = c.match(/^自分のトラッシュに(.*?)(スピリット|ネクサス|マジック)?カードがある$/))) { const f = parseDesc(m[1]); return f && {t: "trash_count", f, type: {スピリット: "spirit", ネクサス: "nexus", マジック: "magic"}[m[2]] || null, min: 1}; }
  if ((m = c.match(/^自分のトラッシュに(.*?)(スピリット|ネクサス|マジック)?カードが(\d+)枚以上ある$/))) { const f = parseDesc(m[1]); return f && {t: "trash_count", f, type: {スピリット: "spirit", ネクサス: "nexus", マジック: "magic"}[m[2]] || null, min: +m[3]}; }
  if ((m = c.match(/^このスピリットがBP(\d+)(以上|以下)$/))) return {t: "self_bp", n: +m[1], ge: m[2] === "以上"};
  if (/^このターンに自分のスピリットが破壊されていた$/.test(c)) return {t: "destroyed_turn"};
  if (/^このターンの最初のアタック\/ブロック$/.test(c)) return {t: "first_ab"};
  if (/^バトルしているスピリットがこのスピリットと同じLv$/.test(c)) return {t: "battle_same_lv"};
  if ((m = c.match(/^(.*?)自分の(.*?)スピリットが(アタック|ブロック)している$/))) { const f = parseDesc(m[1] + m[2]); if (!f) return null; f.battle = m[3]; return {t: "count", type: "spirit", f, min: 1}; }
  if ((m = c.match(/^自分の(.)シンボルが(\d+)つ以上ある$/))) return {t: "sym_ge", c: m[1], n: +m[2]};
  if ((m = c.match(/^自分の手元に(.*?)(スピリット)?カードが(\d+)枚以上ある$/))) { const f = parseDesc(m[1]); if (f) return {t: "temoto_ge", f: m[2] ? Object.assign({kindIs: "spirit"}, f) : f, n: +m[3]}; }  // 7期 BS42-056
  if ((m = c.match(/^自分の([赤紫緑白黄青])の?シンボルが(?:(\d+)(?:つ|個)以上)?ある$/))) return {t: "sym_ge", c: m[1], n: +(m[2] || 1)};  // 7期 BS40-079・RV001（「赤のシンボルが4個以上」「緑シンボルがある」）
  if ((m = c.match(/^(自分|相手|お互い)のアタックステップ$/))) return {t: "step_attack", who: m[1] === "お互い" ? "both" : WHO[m[1]]};
  if (/^継召して(?:召喚|使用)していた$/.test(c)) return {t: "via", how: "keisho"};
  if (/^【オンステージ】で(?:このスピリットが)?召喚され(?:た|ていた)(?:時|とき)?$/.test(c)) return {t: "via", how: "onstage"};  // 6期 BSC16・BSC18
  if (/^【招雷】で(?:このスピリットが)?召喚され(?:た|ていた)(?:時|とき)?$/.test(c)) return {t: "via", how: "shourai"};  // 6期 BS25-051・BS30-038
  if ((m = c.match(/^この継召で(?:(.*?)カードを)?(\d+)枚以上除外していた$/))) { const f = m[1] ? parseDesc(m[1]) : {}; return f && {t: "kei_ge", f, n: +m[2]}; }
  if (/^【Fチェンジ】で召喚していた$/.test(c)) return {t: "via", how: "fchange"};
  if ((m = c.match(/^このスピリットが(【不死】|バースト効果|【神速】)で召喚されていた$/))) return {t: "via", how: {"【不死】": "fushi", "バースト効果": "burst", "【神速】": "shinsoku"}[m[1]]};  // 4期
  if ((m = c.match(/^自分の「([^」]+)」がいる$/))) return {t: "count", type: "spirit", f: {nameHas: m[1]}, min: 1};
  if (/^このスピリットがブロックされている$/.test(c)) return {t: "self_blocked"};
  if ((m = c.match(/^このターンに自分が(\d+)回以上アタックしていた$/))) return {t: "attacks_ge", n: +m[1]};
  if ((m = c.match(/^自分の手札が(\d+)枚以上$/))) return {t: "hand_ge", n: +m[1]};
  if (/^自分の手札が相手の手札以下$/.test(c)) return {t: "hand_le_op"};
  if ((m = c.match(/^自分の((?:[赤紫緑白黄青]\/?)+)のミラージュをセットして(?:いる|いれば)$/))) return {t: "mirage_set", colors: m[1].split("/")};  // 部品 cond mirage_set（7期〜）：その色のミラージュをセットしている
  if ((m = c.match(/^(自分|相手)のカウント(?:が)?(\d+)(以上|以下)?$/))) return {t: "cnt", who: m[1] === "相手" ? "op" : "me", n: +m[2], cmp: m[3] === "以上" ? "ge" : m[3] === "以下" ? "le" : "eq"};  // 部品 cond cnt（7期〜）
  if ((m = c.match(/^自分のライフが(\d+)以上$/))) return {t: "life_ge", n: +m[1]};
  if ((m = c.match(/^自分の(スピリット\/ネクサス|スピリット|ネクサス)すべてが(.+)を持つ$/))) {
    const f = parseDesc(m[2].replace(/^(.*)$/, "$1を持つ")); if (!f) return null;
    return {t: "all", type: TYPE[m[1]], f};
  }
  if ((m = c.match(/^(.*?)(自分|相手)の(.*?)(スピリット\/ネクサス|スピリット|ネクサス)が(?:(\d+)(?:体|つ)以上)?(いる|ある)$/))) {
    const f = parseDesc(m[1] + m[3]); if (!f) return null;
    return {t: "count", who: WHO[m[2]], type: TYPE[m[4]], f, min: +(m[5] || 1)};
  }
  return null;
}

// 「〜1体につき、指定するBPを+1000する」の後ろ半分（前の手順の数を増やす）と前半分（数えるもの）
const PERMOD = [[/^指定するBPを\+(\d+)する$/, "sel", "f.bpMax", 1], [/^指定するコストを\+(\d+)する$/, "sel", "f.costMax", 1], [/^この効果で(?:破壊|手札に戻)するコストを\+(\d+)する$/, "sel", "f.costMax", 1],
  [/^指定する(?:体数|数)を\+(\d+)(?:体|つ)する$/, "sel", "n", 1], [/^置くコアを\+(\d+)個する$/, "rmcore", "n", 1],
  [/^ドローの枚数を\+(\d+)枚する$/, "draw", "n", 1], [/^このBP-を-(\d+)する$/, "bp", "d", -1], [/^指定するBPを合計\+(\d+)する$/, "sel", "f.bpSum", 1]];
function perMod(y) { for (const [re, tgt, key, sg] of PERMOD) { const m = y.match(re); if (m) return {tgt, key, add: sg * m[1]}; } return null; }
function perCnt(x) {
  let m;
  if ((m = x.match(/^この継召で除外した(?:(.*?)カードの)?EXシンボル1つにつき$/))) { const f = m[1] ? parseDesc(m[1]) : {}; return f && {k: "kei", f}; }
  if ((m = x.match(/^自分のトラッシュの(.*?)(スピリット|ネクサス|マジック)?カード1枚につき$/))) { const f = parseDesc(m[1]); return f && {k: "trash", f, type: {スピリット: "spirit", ネクサス: "nexus", マジック: "magic"}[m[2]] || null}; }
  if ((m = x.match(/^(.*?)(相手|自分|お互い)の(.*?)(スピリット\/ネクサス|スピリット|ネクサス)1(?:体|つ)につき$/))) { const f = parseDesc(m[1] + m[3]); return f && {k: "field", who: WHO[m[2]], type: TYPE[m[4]], f}; }
  if (/^破壊したスピリット1体につき$/.test(x)) return {k: "sel"};
  if ((m = x.match(/^(自分|相手)の(リザーブ|トラッシュ)のコア1個につき$/))) return {k: "corezone", who: WHO[m[1]], zone: ZONE[m[2]]};
  if ((m = x.match(/^(自分|相手)のリザーブ\/トラッシュのコア1個につき$/))) return {k: "corezone", who: WHO[m[1]], zones: ["reserve", "trash"]};  // 6期：二か所の合計
  if (/^相手のトラッシュのマジックカード1色につき$/.test(x)) return {k: "trashColors", who: "op", type: "magic"};
  if ((m = x.match(/^(?:(相手|自分)のフィールドの(スピリット\/ネクサス|スピリット)の)?色1色につき$/))) return {k: "fieldColors", who: WHO[m[1] || "相手"], sp: m[2] === "スピリット"};  // 4期「相手のフィールドのスピリット/ネクサスの色1色につき」
  if ((m = x.match(/^自分の([赤紫緑白黄青])のシンボル1つにつき$/))) return {k: "sym", c: m[1]};
  if (/^破壊したネクサスのコスト1につき$/.test(x)) return {k: "selcost"};
  return null;
}

// 1文 → 手順の配列。読めなければ null
// キーワード効果を与える文（“【X】…”を与える／を得る・【X】を与える）から作った効果に、与えるキーワード kws を付ける。
// エンジンは「【X】を持つ」の判定で、効果文に【X】が無くても kws の付いた効果を受けていれば持っている扱いにする（2026-12-08 ユーザー指示：レスティエルにそろえる）
const KW_GIVE = /“((?:【[^】]+】)+)[^”]*”(?:という効果)?を(?:与え|得)|(?:^|[^“】])((?:【[^】]+】)+)を(?:与え|得)|⟦与:([^⟧]+)⟧/g;
function giveKws(x) {  // 先頭に並ぶ【…】の名前（【起動：フラッシュ】は使うタイミングなので除く）
  const out = [];
  for (const m of x.matchAll(KW_GIVE)) for (const k of m[3] ? [m[3]] : [...(m[1] || m[2]).matchAll(/【([^】：:]+)/g)].map(z => z[1])) if (k !== "起動" && !out.includes(k)) out.push(k);
  return out;
}
function tagKws(steps, kws) {
  for (const t of steps || []) {
    if (t.op === "flag" && t.tgt !== "rule") t.kws = [...new Set((t.kws || []).concat(kws))];
    if (t.op === "turnRule" && t.r) t.r = Object.assign({}, t.r, {kws: [...new Set((t.r.kws || []).concat(kws))]});
  }
  return steps;
}
// 文の中の「自分の／相手の／お互いの」を取り出す（持ち主）。残りを parseDesc に渡す
function splitWho(d) { const m = d.match(/(自分|相手|お互い)の/); return m ? {who: {"自分": "me", "相手": "op", "お互い": "both"}[m[1]], desc: d.replace(m[0], "")} : {who: "both", desc: d}; }
// 7期 BS38〜 の言い回し（sentence の先頭で見る。BS31〜37 の sentence7 とは別）。読めないときは null を返し、ふだんの規則に任せる
function sentence38(x) {
  let m;
  const ULT = (f, k) => { if (k === "⟦極⟧スピリット" || k === "アルティメット") f.ult = true; else if (k === "⟦両⟧スピリット") f.spu = true; return f; };
  if ((m = x.match(/^BP(\d+)以下の相手のスピリットにブロックされた(?:時|とき)、(.+)$/))) { const r = sentence(m[2]); if (r && !r.some(t => t.op === "note")) return [{op: "delay", ev: "blocked", tgt: "self", dur: "battle", byF: {bpMax: +m[1]}, steps: r}]; }  // 7期 BS44-001（『アタック時』：このバトルでブロックされたら）
  if ((m = x.match(/^ボイドからコア(\d+)個ずつを、?このスピリットと自分の(.*?)(⟦極⟧スピリット|⟦両⟧スピリット|スピリット)(\d+)体に置く$/))) { const f = parseDesc(m[2]); if (f) { ULT(f, m[3]); f.notSelf = true; return [{op: "addcore", from: "void", n: +m[1], to: "self"}, {op: "sel", who: "me", type: "spirit", n: +m[4], upto: false, chooser: "me", f}, {op: "addcore", from: "void", n: +m[1], to: "sel"}]; } }  // BS38-021
  if ((m = x.match(/^(.*?)自分の(.*?)(スピリット|⟦極⟧スピリット|⟦両⟧スピリット)の効果で相手のスピリットを対象にするとき、相手の(?:アルティメット|⟦極⟧スピリット)も対象にできる$/))) { const f = parseDesc(m[1] + m[2]); if (f) return [{op: "flag", tgt: "rule", who: "me", k: "ultTgtOk", f: ULT(f, m[3]), dur: "static"}]; }  // BS38-012・043：その効果で相手のスピリットを選ぶとき、アルティメットも選べる（engine selCands）
  if (/^自分の【起導】で発動したバースト効果で、相手のスピリットを対象にするとき、相手の(?:アルティメット|⟦極⟧スピリット)も対象にできる$/.test(x)) return [{op: "flag", tgt: "rule", who: "me", k: "ultTgtOk", burst: true, dur: "static"}];  // BS38-005（【起導】の区別はせず、バーストの効果すべて：簡略化）
  if ((m = x.match(/^(アタックしている)?自分の(.*?)(⟦極⟧スピリット|アルティメット|⟦両⟧スピリット|スピリット)の色を無いものとして扱う$/))) { const f = parseDesc(m[2]); if (f) { ULT(f, m[3]); if (m[1]) f.attacking = true; return [{op: "flag", tgt: "all", who: "me", k: "colorNone", f, dur: "static"}]; } }  // BS38-015
  if ((m = x.match(/^(.*?)自分の(.*?)(⟦両⟧スピリット|⟦極⟧スピリット|スピリット)(\d+)体につき、この効果でドローする枚数を\+(\d+)枚する$/))) { const f = parseDesc(m[1] + m[2]); if (f) return [{op: "count", what: "field", who: "me", type: "spirit", f: ULT(f, m[3]), per: +m[4]}, {op: "draw", n: +m[5], mult: true}]; }  // BS38-038（前の「1枚ドローする」に足す）
  if ((m = x.match(/^(.*?)自分の(.*?)(スピリット\/アルティメット|⟦両⟧スピリット|スピリット)すべてのシンボルを([赤紫緑白黄青])のシンボル(\d+)つにする$/))) { const f = parseDesc(m[1] + m[2]); if (f) { if (/アルティメット|⟦両⟧/.test(m[3])) f.spu = true; return [{op: "flag", tgt: "all", who: "me", k: "symSet", v: m[4].repeat(+m[5]), f, dur: "static"}]; } }  // BS38-046
  if ((m = x.match(/^(疲労状態の)?相手のスピリットと(?:アルティメット|⟦極⟧スピリット)(\d+)体ずつを(手札に戻す|疲労させる|破壊する|デッキの下に戻す)$/))) { const f = m[1] ? {state: "tapped"} : {}; const r = sentence("相手のスピリット1体を" + m[3]); if (r && r[0].op === "sel") return [Object.assign({}, r[0], {f: Object.assign({}, f), n: +m[2]})].concat(r.slice(1), [Object.assign({}, r[0], {f: Object.assign({ult: true}, f), n: +m[2]})], r.slice(1)); }  // BS38-RV024
  if ((m = x.match(/^コスト(\d+)と(\d+)と(\d+)の相手の(⟦両⟧スピリット|スピリット)(\d+)体ずつを(破壊する|手札に戻す)$/))) { const r = sentence("相手のスピリット1体を" + m[6]); if (r && r[0].op === "sel") return [m[1], m[2], m[3]].flatMap(c => [Object.assign({}, r[0], {upto: true, f: Object.assign(m[4] === "⟦両⟧スピリット" ? {spu: true} : {}, {costIn: [+c]})})].concat(r.slice(1))); }  // BS38-RV020（いなければ飛ばす）
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットが相手の効果で破壊された時、同じ状態でフィールドに残すことができる$/))) { const f = parseDesc(m[1] + m[2]); if (f) return null; }
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットすべては、?(コスト(\d+)以下の)?相手のスピリットすべてを疲労状態でブロックできる$/))) { const f = parseDesc(m[1] + m[2]); if (f) return [{op: "flag", tgt: "all", who: "me", k: "blockTapped", f, af: m[4] ? {costMax: +m[4]} : undefined, dur: "static"}]; }  // BS38-RV034
  if ((m = x.match(/^この効果で相手のスピリットを破壊できなかった(?:時|とき)、(.+)$/))) { const r = sentence(m[1]); if (r) return [{op: "if", c: {t: "not", c: {t: "did"}}, skip: r.length}].concat(r); }  // BS38-007
  if ((m = x.match(/^このターン中、自分の(.*?)(⟦極⟧スピリット|アルティメット|⟦両⟧スピリット|スピリット)がBP比べで相手の(?:⟦両⟧スピリット|スピリット(?:\/アルティメット)?)だけを破壊した(?:時|とき)、(.+)$/))) { const f = parseDesc(m[1]), r = sentence(m[3]); if (f && r && !r.some(t => t.op === "note")) return [{op: "turnTrig", ev: {ev: "bp_win", subj: "mine", f: ULT(f, m[2])}, text: x, steps: r}]; }  // BS38-070
  if ((m = x.match(/^自分の((?:[赤紫緑白黄青]\/)*[赤紫緑白黄青])のＳバースト1つをただちに発動させる$/))) return [{op: "burstForce", f: {colorIn: m[1].split("/")}, sOnly: true, qidou: true}];  // BS38-005
  if (/^そのカードをデッキの上に戻す$/.test(x)) return [{op: "rest", to: "deck_top"}];  // BS38-RV017
  if ((m = x.match(/^その中の(.+)をオープンして手元に置く$/))) { const r = sentence(`その中の${m[1]}を手札に加える`); if (r && r.length === 1 && r[0].op === "pick" && r[0].to === "hand") return [Object.assign({}, r[0], {to: "temoto"})]; }  // BS38-045
  if ((m = x.match(/^(自分の手元の.*?カードの枚数以下のコストの)(相手の.+)$/))) { const g = parseDesc(m[1]), r = sentence(m[2]); if (g && r) { const k = r.findIndex(t => t.op === "sel"); if (k >= 0) { r[k] = Object.assign({}, r[k], {f: Object.assign({}, r[k].f, g)}); return r; } } }  // BS38-045
  if ((m = x.match(/^その中の⟦極⟧スピリットカード\/バースト効果を持つカード(\d+)枚を手札に加える$/))) return [{op: "pick", f: {anyOf: [{ult: true, kindIs: "ultimate"}, {hasBurst: true}]}, type: null, n: +m[1], upto: false, to: "hand"}];  // BS38-003
  if (/^自分のトラッシュのコアを、?自分のリザーブ(?:\/[赤紫緑白黄青]のスピリット)?に好きなだけ置く$/.test(x)) return [{op: "addcore", from: "trash", n: 99, to: "reserve"}];  // BS38-X03（スピリットに置く分はリザーブに置く：簡略化）
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットすべては、?相手の効果を受けない$/))) { const f = parseDesc(m[1] + m[2]); if (f) return [{op: "flag", tgt: "all", who: "me", k: "armor", v: "赤紫緑白黄青", f, dur: "static"}]; }  // BS38-X04
  if ((m = x.match(/^(このスピリット|自分のリザーブ)のソウルコアをゲームから除外すると、(.+)$/))) { const r = sentence(m[1] + "のソウルコアをゲームから除外することで▷" + m[2]); if (r && !r.some(t => t.op === "note")) return r; }  // BS38-X06・XX01・051
  if ((m = x.match(/^自分の手元にある【アクセル】を持つ(.*?)スピリットカードを好きなだけ自分の手札に戻す$/))) { const f = parseDesc(m[1]); if (f) return [{op: "tsel", f: Object.assign({hasAccel: true}, f), type: "spirit", n: 99, upto: true, onlyTemoto: true}, {op: "temotoReturn"}]; }  // BS38-CP07
  if ((m = x.match(/^自分の手札にある(.*?)スピリットカード(\d+)枚を、オープンして手元に置くことで▷(.+)$/))) { const f = parseDesc(m[1]), r = sentence(m[3]); if (f && r) return [{op: "may", what: `手札の${m[1]}スピリットカード${m[2]}枚を手元に置く`, both: true}, {op: "hsel", f, type: "spirit", n: +m[2], upto: false}, {op: "temoto", act: "put"}, {op: "ifdid"}].concat(r); }  // BS38-CP07
  if ((m = x.match(/^このバースト発動時に(?:消滅\/破壊|破壊)された、自分のトラッシュにある(?:⟦極⟧スピリット|アルティメット)カード(\d+)枚を、コストを支払わずに召喚できる$/))) return [{op: "may", what: "このバーストの発動時に破壊されたアルティメットをトラッシュから召喚する"}, {op: "selev"}, {op: "summon", tgt: "sel", how: "召喚", free: true}];  // BS38-CP04（出来事のカードがトラッシュにあれば）
  if ((m = x.match(/^相手の合体しているブレイヴ(\d+)つを(手札に戻す|デッキの下に戻す|デッキの上に戻す)$/))) return [{op: "sel", who: "op", type: "spirit", n: +m[1], upto: false, chooser: "me", f: {fused: true}}, {op: "braveKill", to: {手札に戻す: "hand", デッキの下に戻す: "deck_bottom", デッキの上に戻す: "deck_top"}[m[2]]}];  // BS38-RV014
  // BS39
  if ((m = x.match(/^相手の合体しているブレイヴすべてを(手札に戻す|破壊する|デッキの下に戻す)$/))) return [{op: "sel", who: "op", type: "spirit", all: true, f: {fused: true}}, {op: "braveKill", to: {手札に戻す: "hand", デッキの下に戻す: "deck_bottom"}[m[1]]}];  // BS39-RV015
  if ((m = x.match(/^(このターン中|このバトル中)、(?:その(?:スピリット\/アルティメット|⟦両⟧スピリット)|そのスピリット)がBP比べで相手の(?:スピリット\/アルティメット|⟦両⟧スピリット|スピリット)だけを破壊した時、(.+)$/))) { const r = sentence(m[2]); if (r && !r.some(t => t.op === "note")) return [{op: "delay", ev: "bp_win", tgt: "sel", dur: m[1] === "このターン中" ? "turn" : "battle", steps: r}]; }  // BS39-072
  if ((m = x.match(/^(?:その(?:スピリット\/アルティメット|⟦両⟧スピリット))がBP比べで相手の(?:スピリット\/アルティメット|⟦両⟧スピリット)だけを破壊した時、(.+)$/))) { const r = sentence(m[1]); if (r && !r.some(t => t.op === "note")) return [{op: "delay", ev: "bp_win", tgt: "sel", dur: "battle", steps: r}]; }
  if ((m = x.match(/^このバトル中、自分の(.*?)(スピリット\/アルティメット|⟦両⟧スピリット|スピリット)(\d+)体は疲労状態でブロックできる$/))) { const f = parseDesc(m[1]); if (f) return [{op: "sel", who: "me", type: "spirit", n: +m[3], upto: false, chooser: "me", f: ULT(f, m[2] === "スピリット/アルティメット" ? "⟦両⟧スピリット" : m[2])}, {op: "flag", tgt: "sel", k: "blockTapped", dur: "battle"}]; }  // BS39-072
  if ((m = x.match(/^相手の(.*?)(⟦両⟧スピリット|スピリット)(\d+)体のコアすべてをボイドに置く$/))) { const r = sentence(`相手の${m[1]}${m[2]}${m[3]}体のコアすべてをリザーブに置く`); if (r) return r.map(t => t.op === "rmcore" ? Object.assign({}, t, {to: "void"}) : t); }  // BS39-RV006
  if ((m = x.match(/^その中の(.+?)を好きなだけオープンして手元に置く$/))) { const r = sentence(`その中の${m[1]}を好きなだけ手札に加える`); if (r && r.length === 1 && r[0].op === "pick") return [Object.assign({}, r[0], {to: "temoto"})]; }  // BS39-027
  if ((m = x.match(/^自分の手札にある(.*?)(スピリット|ブレイヴ|マジック)?カード(\d+)枚を、?オープンして手元に置くことで▷(.+)$/))) { const f = parseDesc(m[1]), r = sentence(m[4]); if (f && r) return [{op: "may", what: `手札の${m[1]}${m[2] || ""}カード${m[3]}枚を手元に置く`, both: true}, {op: "hsel", f: m[2] === "ブレイヴ" ? Object.assign({brave: true}, f) : f, type: m[2] === "マジック" ? "magic" : m[2] ? "spirit" : null, n: +m[3], upto: false}, {op: "temoto", act: "put"}, {op: "ifdid"}].concat(r); }  // BS39-026
  if ((m = x.match(/^(回復|疲労)状態のこのスピリットは、?相手の効果を受けない$/))) return [{op: "if", c: {t: "self_state", up: m[1] === "回復"}, skip: 1}, {op: "flag", tgt: "self", k: "armor", v: "赤紫緑白黄青", dur: "static"}];  // BS39-RV015・BS40-049
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットすべては、?相手の効果では(?:フィールドから)?手札\/デッキに戻らない$/))) { const f = parseDesc(m[1] + m[2]); if (f) return [{op: "flag", tgt: "rule", who: "me", k: "noBounceField", deck: true, opOnly: true, f, dur: "static", text: "相手の効果では手札/デッキに戻らない"}]; }  // BS39-033
  if ((m = x.match(/^(.*?)自分の(.*?)スピリット(?:すべて)?(?:は|が)、(ターンの最初に)?アタックするとき、?(?:疲労しない|疲労せずにアタックできる)$/))) { const f = parseDesc(m[1] + m[2]); if (f) return [{op: "flag", tgt: "all", who: "me", k: m[3] ? "noTapAtkFirst" : "noTapAtk", f, dur: "static"}]; }  // BS39-RV031・032
  if ((m = x.match(/^(.*?)自分のネクサスすべてをLv(\d)として扱う$/))) { const f = parseDesc(m[1]); if (f) return [{op: "flag", tgt: "rule", who: "me", k: "nexusLvAs", v: +m[2], f, dur: "static"}]; }  // BS39-RV037
  if ((m = x.match(/^お互いの手札にある(.*?)(マジック|スピリット)カードすべてをコスト\+(\d+)する$/))) { const f = parseDesc(m[1]); if (f) return [{op: "flag", tgt: "rule", who: "both", k: "costTax", type: m[2] === "マジック" ? "magic" : "spirit", f, v: +m[3], dur: "static"}]; }  // BS39-041
  if (/^このターン中、このスピリットを最高Lvとして扱う$/.test(x)) return [{op: "flag", tgt: "self", k: "lvAs", v: "max", dur: "turn"}];  // BS39-X01
  if ((m = x.match(/^このスピリットのソウルコアを自分のライフに置くことで▷(.+)$/))) { const r = sentence(m[1]); if (r && !r.some(t => t.op === "note")) return [{op: "may", what: "このスピリットのソウルコアを自分のライフに置く", both: true}, {op: "soulmove", to: "life", from: "self", f: {}}, {op: "ifdid"}].concat(r); }  // BS39-X01
  if ((m = x.match(/^自分のライフのソウルコアと、?このスピリットのコア1個を入れ替えることで▷(.+)$/))) { const r = sentence(m[1]); if (r && !r.some(t => t.op === "note")) return [{op: "may", what: "ライフのソウルコアとこのスピリットのコア1個を入れ替える", both: true}, {op: "soulmove", from: "life", to: "self", swap: true}, {op: "ifdid"}].concat(r); }  // BS39-034（engine soulmove swap）
  if ((m = x.match(/^このスピリットは、相手の効果ではフィールドから手札\/デッキに戻らず、(.+)$/))) { const a = sentence("このスピリットは、相手の効果ではフィールドから手札/デッキに戻らない"), b = sentence(m[1]); if (a && b && !b.some(t => t.op === "note")) return a.concat(b); }  // BS39-002・011・028
  if ((m = x.match(/^(.*?)相手の(.*?)(スピリット\/アルティメット|⟦両⟧スピリット|スピリット)のコア(\d+)個を、相手が相手の(トラッシュ|リザーブ)に置く$/))) { const f = parseDesc(m[1] + m[2]); if (f) return [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "op", f: ULT(f, m[3] === "スピリット/アルティメット" ? "⟦両⟧スピリット" : m[3])}, {op: "rmcore", tgt: "sel", n: +m[4], to: m[5] === "リザーブ" ? "reserve" : "trash", keepSoul: false}]; }  // BS39-016（選ぶのも相手）
  if ((m = x.match(/^相手のライフのソウルコア1個を相手の(トラッシュ|リザーブ)に置く$/))) return [{op: "life", soul: true, n: 1, to: m[1] === "トラッシュ" ? "trash" : "reserve"}];  // BS39-XX03（engine life soul）
  if ((m = x.match(/^相手の(.*?)(スピリット\/アルティメット|⟦両⟧スピリット|スピリット)1体を残し、それ以外の相手の(?:スピリット\/アルティメット|⟦両⟧スピリット|スピリット)すべてを破壊する$/))) { const f = parseDesc(m[1]); if (f) { if (m[2] !== "スピリット") f.spu = true; return [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: Object.assign({}, f)}, {op: "selSave"}, {op: "sel", who: "op", type: "spirit", all: true, f: Object.assign({}, f, {notSel0: true})}, {op: "act", what: "destroy", tgt: "sel"}]; } }  // BS39-XX03（残すスピリットは自分が選ぶ：未確認）
  if ((m = x.match(/^自分のリザーブ\/トラッシュのコア(\d+)個をボイドに置くことで▷(.+)$/))) { const r = sentence(`自分のリザーブのコア${m[1]}個をボイドに置くことで▷${m[2]}`); if (r) return r; }  // BS39-024（トラッシュのコアは使わない：簡略化）
  if ((m = x.match(/^相手の合体スピリット\/(?:⟦極⟧合体スピリット|合体アルティメット)(\d+)体を指定できる$/))) return [{op: "sel", who: "op", type: "spirit", n: +m[1], upto: true, chooser: "me", f: {fused: true, spu: true}}];  // BS39-RV012
  if ((m = x.match(/^この効果で自分のスピリットが(\d+)体以上回復した(?:時|とき)、(.+)$/))) { const r = sentence(m[2]); if (r && !r.some(t => t.op === "note")) return [{op: "if", c: {t: "act_chg", min: +m[1]}, skip: r.length}].concat(r); }  // BS39-075（engine cond act_chg：直前の act で実際に状態が変わった数）
  if ((m = x.match(/^この効果で(?:アルティメット|⟦極⟧スピリット)を指定した(?:時|とき)、(.+)$/))) { const r = sentence(m[1]); if (r && !r.some(t => t.op === "note")) return [{op: "if", c: {t: "sel_fc", f: {ult: true}}, skip: r.length}].concat(r); }  // BS39-004
  if ((m = x.match(/^この効果で(異魔神ブレイヴ|[^、]*?ブレイヴ)(?:が召喚された|を召喚した)(?:時|とき)、(.+)$/))) { const f = m[1] === "異魔神ブレイヴ" ? {fam: ["異魔神"]} : parseDesc(m[1].replace(/ブレイヴ$/, "")), r = sentence(m[2]); if (f && r && !r.some(t => t.op === "note")) return [{op: "if", c: {t: "sel_fc", f: Object.assign({brave: true}, f)}, skip: r.length}].concat(r); }  // BS39-006・015
  if ((m = x.match(/^その中の(.+?)スピリットカードか、(.+?)ブレイヴカード(\d+)枚を手札に加える$/))) { const f = parseDesc(m[1]), g = parseDesc(m[2]); if (f && g) return [{op: "pick", f: {anyOf: [Object.assign({kindIs: "spirit"}, f), Object.assign({brave: true}, g)]}, type: null, n: +m[3], upto: false, to: "hand"}]; }  // BS39-005
  if ((m = x.match(/^その中の\[([^\]]+)\]と、(.+?)ブレイヴカードすべてをオープンして手元に置く$/))) { const g = parseDesc(m[2]); if (g) return [{op: "pick", f: {anyOf: [{names: [m[1]]}, Object.assign({brave: true}, g)]}, type: null, n: 99, upto: true, to: "temoto"}]; }  // BS39-030（名前のカードも1枚とは限らない：すべて）
  if ((m = x.match(/^(.*?)(?:スピリット\/ネクサス|スピリット)すべての『召喚時』効果と、?『配置時』効果は発揮されない$/))) { const f = parseDesc(m[1]); if (f) return [{op: "flag", tgt: "rule", who: "both", k: "noSummonTrig", v: {place: true}, f, dur: "static"}]; }  // BS39-RV019
  if (/^このネクサスは相手の効果で破壊されない$/.test(x)) return [{op: "flag", tgt: "self", k: "noFxDestroy", opOnly: true, dur: "static"}];  // BS39-064
  if ((m = x.match(/^(.*?)相手の(?:スピリット\/アルティメット|⟦両⟧スピリット)のアタックでは、自分のライフは減らされない$/))) { const r = sentence(`${m[1]}相手のスピリットのアタックでは、自分のライフは減らされない`); if (r && r.length === 1 && r[0].k === "lifeGuardF") return [Object.assign({}, r[0], {f: Object.assign({spu: true}, r[0].f)})]; }  // BS39-RV035
  if ((m = x.match(/^相手の(.*?)(?:スピリット\/アルティメット|⟦両⟧スピリット)すべてと、ネクサスすべては回復できない$/))) { const r = sentence(`相手の${m[1]}スピリットすべては回復できない`); if (r && r.every(t => t.op === "flag")) return r.map(t => Object.assign({}, t, {f: Object.assign({spu: true}, t.f)})).concat(r.map(t => Object.assign({}, t, {f: {kindIs: "nexus"}}))); }  // BS39-RV X04
  if ((m = x.match(/^相手の(.*?)(⟦両⟧スピリット|スピリット)(\d+)体のコアを、?1個になるように相手のリザーブに置く$/))) { const f = parseDesc(m[1]); if (f) return [{op: "sel", who: "op", type: "spirit", n: +m[3], upto: false, chooser: "me", f: ULT(f, m[2])}, {op: "rmcore", tgt: "sel", until: 1, to: "reserve", keepSoul: false}]; }  // BS39-RV030
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットすべては、?アタックするとき(疲労状態の)?相手の(⟦両⟧スピリット|スピリット)(\d+)体を指定してアタックできる$/))) { const f = parseDesc(m[1] + m[2]); if (f) { const g = ULT(m[3] ? {state: "tapped"} : {}, m[4]); return [{op: "flag", tgt: "all", who: "me", k: "grant", f, v: {id: 3931, granted: true, kind: "trigger", trig: ["attack"], text: `『アタック時』${m[3] || ""}相手の${m[4] === "⟦両⟧スピリット" ? "スピリット/アルティメット" : "スピリット"}1体を指定してアタックできる`, steps: [{op: "sel", who: "op", type: "spirit", n: +m[5], upto: true, chooser: "me", f: g}, {op: "designate"}]}, dur: "static"}]; } }  // BS39-RV031（アタック時の指定アタックを与える）
  if (/^このスピリットは回復し、ブロックされない$/.test(x)) return [{op: "act", what: "untap", tgt: "self"}, {op: "flag", tgt: "self", k: "unblockable", dur: "battle"}];  // BS39-XX02（アタック時：このバトル中）
  if ((m = x.match(/^自分の手札とトラッシュにある(.*?)スピリットカード1枚ずつを、?コストを支払わずに召喚できる$/))) { const a = sentence(`自分の手札にある${m[1]}スピリットカード1枚を、コストを支払わずに召喚できる`), b = sentence(`自分のトラッシュにある${m[1]}スピリットカード1枚を、コストを支払わずに召喚できる`); if (a && b) return a.concat(b); }  // BS39-X02
  if (/^このスピリットは疲労状態で(?:自分の)?フィールドに残る$/.test(x)) return [{op: "revive", tapped: true}];  // BS39-045（『破壊時』の「〜することで、疲労状態でフィールドに残る」）
  if ((m = x.match(/^(?:【装甲】)?\/【超装甲】を持つ(⟦両⟧スピリット|スピリット)すべてを破壊する$/))) return [{op: "sel", who: "any", type: "spirit", all: true, f: ULT({kwIn: ["装甲", "超装甲"]}, m[1])}, {op: "act", what: "destroy", tgt: "sel"}];  // BS39-048（行頭の【装甲】が能力語として外れた残り）
  if ((m = x.match(/^自分の手元の(スピリット|マジック)?カード(\d+)枚を破棄することで▷(.+)$/))) { const r = sentence(m[3]); if (r && !r.some(t => t.op === "note")) return [{op: "may", what: `手元の${m[1] || ""}カード${m[2]}枚を破棄する`, both: true}, {op: "temoto", act: "discard", who: "me", n: +m[2], type: m[1] === "マジック" ? "magic" : m[1] ? "spirit" : undefined}, {op: "ifdid"}].concat(r); }  // BS39-045（どれを破棄するかは自動）
  if ((m = x.match(/^自分の手元(?:の|にある)(.*?)(スピリット|マジック)?カード(\d+)枚を手札に戻す(ことができる|ことができ|ことができる)?$/))) { const f = parseDesc(m[1]); if (f) return [{op: "tsel", f, type: m[2] === "マジック" ? "magic" : m[2] ? "spirit" : null, n: +m[3], upto: !!m[4], onlyTemoto: true}, {op: "temotoReturn"}]; }  // BS39-RV035
  if ((m = x.match(/^カード名に「([^」]+)」と入っている自分のネクサスが(\d+)種類(?:ある|以上ある)(?:なら|とき)、(.+)$/))) { const r = sentence(m[3]); if (r && !r.some(t => t.op === "note")) return [{op: "if", c: {t: "nameKinds", who: "me", type: "nexus", f: {nameHas: m[1]}, min: +m[2]}, skip: r.length}].concat(r); }  // BS39-RV023
  if ((m = x.match(/^召喚コストの支払いと上に置くコアをリザーブから使用することで▷(.+)$/))) { const r = sentence(m[1]); if (r && !r.some(t => t.op === "note")) return r; }  // BS39-RV039（リザーブから払う決まりは見ない：簡略化）
  if ((m = x.match(/^(.*?)自分の(.*?)スピリット1体を手札に戻すことで▷手札に戻したスピリットのコスト以下の相手の(.*?)スピリット1体を(手札に戻す|破壊する)$/))) { const f = parseDesc(m[1] + m[2]), g = parseDesc(m[3]); if (f && g) return [{op: "may", what: "自分のスピリット1体を手札に戻す", both: true}, {op: "sel", who: "me", type: "spirit", n: 1, upto: false, chooser: "me", f}, {op: "selSave"}, {op: "act", what: "bounce", tgt: "sel"}, {op: "ifdid"}, {op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: Object.assign({costLeSel0: true}, g)}, {op: "act", what: m[4] === "破壊する" ? "destroy" : "bounce", tgt: "sel"}]; }  // BS39-038
  if (/^トラッシュにあるこのスピリットカードは、?一切の効果を受けない$/.test(x)) return [{op: "flag", tgt: "self", k: "trashImmune", dur: "static"}];  // BS39-007（engine trashLocked）
  if ((m = x.match(/^相手は、手札\/手元にある効果の記述を持つ(?:スピリットカード\/アルティメットカード|スピリットカード\/⟦極⟧スピリットカード|⟦両⟧スピリットカード|スピリットカード)をターンに(\d+)枚しか召喚できない$/))) return [{op: "flag", tgt: "rule", who: "op", k: "summonTurnCap", v: +m[1], f: {notVanilla: true}, dur: "static"}];  // BS39-RV036（アルティメットは数えない：簡略化）
  if ((m = x.match(/^ガードした(?:時|とき)、(.+)$/))) { const r = sentence(m[1]); if (r && !r.some(t => t.op === "note")) return [{op: "if", c: {t: "guarded"}, skip: r.length}].concat(r); }  // BS39-RV017・020
  if ((m = x.match(/^Uトリガーを発揮した(?:⟦極⟧スピリット|アルティメット)のコスト1につき、(.+)$/))) { const r = sentence(m[1]); if (r && !r.some(t => t.op === "note")) return [{op: "count", what: "evSrcCost", per: 1}].concat(r.map(t => Object.assign({mult: true}, t))); }  // BS39-RV020
  if (/^その合体(?:スピリット\/アルティメット|⟦両⟧スピリット|スピリット)を疲労させる$/.test(x)) return [{op: "selev"}, {op: "act", what: "tap", tgt: "sel"}];  // BS39-061
  if ((m = x.match(/^このターン中、自分の手札にある(.*?)スピリットカードすべてのコストを、自分のライフと同じ数にする$/))) { const f = parseDesc(m[1]); if (f) return [{op: "turnRule", r: {k: "costSet", who: "me", v: "life", type: "spirit", f}, text: `このターン中、手札の${m[1]}スピリットカードのコストは自分のライフと同じ数`}]; }  // BS39-066
  if ((m = x.match(/^《封印時》そうした(?:時|とき)、(.+)$/))) { const r = sentence(m[1]); if (r && !r.some(t => t.op === "note")) return [{op: "if", c: {t: "and", a: {t: "sealed"}, b: {t: "did"}}, skip: r.length}].concat(r); }  // BS39-077
  if ((m = x.replace(/Ｌｖ/g, "Lv").match(/^Lv(\d)\/Lv(\d)の相手のスピリットとLv(\d)\/Lv(\d)の⟦極⟧相手のスピリットからブロックされない$/))) return [{op: "flag", tgt: "self", k: "unblockBy", by: {anyOf: [{lvIn: [+m[1], +m[2]], kindIs: "spirit"}, {lvIn: [+m[3], +m[4]], kindIs: "ultimate"}]}, dur: "battle"}];  // BS39-056（アタック時：このバトル中）
  if ((m = x.match(/^自分のライフのソウルコアを、?(.*?)自分の(.*?)(⟦両⟧スピリット|スピリット)(?:1体)?に置くことで▷(?:さらに、)?(.+)$/))) { const f = parseDesc(m[1] + m[2]), r = sentence(m[4]); if (f && r && !r.some(t => t.op === "note")) return [{op: "may", what: "ライフのソウルコアを自分のスピリットに置く", both: true}, {op: "sel", who: "me", type: "spirit", n: 1, upto: false, chooser: "me", f: ULT(f, m[3])}, {op: "soulmove", from: "life", to: "sel"}, {op: "ifdid"}].concat(r); }  // BS39-003
  if ((m = x.match(/^相手の(.*?)(⟦両⟧スピリット|スピリット)(\d+)体を相手が破壊する$/))) { const f = parseDesc(m[1]); if (f) return [{op: "sel", who: "op", type: "spirit", n: +m[3], upto: false, chooser: "op", f: ULT(f, m[2])}, {op: "act", what: "destroy", tgt: "sel"}]; }  // BS39-068
  if ((m = x.match(/^(?:その後、)?自分の(.*?)(⟦両⟧スピリット|スピリット)(\d+)体を自分が破壊する$/))) { const f = parseDesc(m[1]); if (f) return [{op: "sel", who: "me", type: "spirit", n: +m[3], upto: false, chooser: "me", f: ULT(f, m[2])}, {op: "act", what: "destroy", tgt: "sel"}]; }  // BS39-068
  if ((m = x.match(/^この効果で(.*?)自分のスピリットを破壊した(?:時|とき)、そのスピリットを疲労状態でフィールドに残す$/))) { const f = parseDesc(m[1]); if (f) return [{op: "revive", tgt: "sel", tapped: true, f}]; }  // BS39-068（engine revive tgt sel）
  if ((m = x.match(/^(このターン中|このバトル中)、(.*?)スピリットすべてに、“(.+)”を与える$/))) { const r = sentence(`${m[1]}、${m[2]}スピリットすべてに“${m[3]}”を与える`); if (r) return r; }  // BS39-076（「すべてに、“」の読点）
  if ((m = x.match(/^この効果で([赤紫緑白黄青])の(?:スピリット)?カードを戻した(?:時|とき)、(.+)$/))) { const r = sentence(m[2]); if (r && !r.some(t => t.op === "note")) return [{op: "if", c: {t: "sel_f", f: {color: m[1]}}, skip: r.length}].concat(r); }  // BS39-039
  if (/^シンボル1つを指定する$/.test(x)) return [{op: "pickcolor", all6: true}];  // BS39-RV041（シンボルの色を選ぶ）
  if ((m = x.match(/^このターン中、相手の(.*?)(⟦両⟧スピリット|スピリット)すべては指定したシンボル1つを失う$/))) { const f = parseDesc(m[1]); if (f) return [{op: "sel", who: "op", type: "spirit", all: true, chooser: "me", f: ULT(f, m[2])}, {op: "flag", tgt: "sel", k: "symLose", dur: "turn"}]; }  // BS39-RV041
  if ((m = x.match(/^ブロックした相手の(?:⟦両⟧スピリット|スピリット(?:\/アルティメット)?)とシンボルの数を比べ、多かった自分のシンボル1つにつき、(.+)$/))) { const r = sentence(m[1]); if (r && !r.some(t => t.op === "note")) return [{op: "count", what: "symDiff", per: 1}].concat(r.map(t => Object.assign({mult: true}, t))); }  // BS39-RV X01
  if ((m = x.match(/^破棄されたカード(\d+)枚につき、(.+)$/))) { const r = sentence(m[2]); if (r && !r.some(t => t.op === "note")) return [{op: "count", what: "evN", per: +m[1]}].concat(r.map(t => t.op === "sel" ? t : Object.assign({mult: true}, t))); }  // BS39-044（選ぶのは1体、置く数を掛ける）（出来事 milled の枚数）
  // BS40
  if ((m = x.match(/^このターン、自分が《煌臨》していた(?:時|とき)、(.+)$/))) { const r = sentence(m[1]); if (r && !r.some(t => t.op === "note")) return [{op: "if", c: {t: "kourin_turn"}, skip: r.length}].concat(r); }  // BS40-067 ほか
  if (/^自分のトラッシュ(?:にある|の)ソウルコアを自分のリザーブに置ける$/.test(x)) return [{op: "may", what: "トラッシュのソウルコアを自分のリザーブに置く"}, {op: "soulmove", from: "trash", to: "reserve"}];  // BS40-067
  if ((m = x.match(/^(そうした(?:時|とき)、)?自分のトラッシュにある(.+カード\d+枚)を指定する$/))) { const r = sentence(`自分のトラッシュの${m[2]}を指定する`); if (r && !r.some(t => t.op === "note")) return (m[1] ? [{op: "ifdid"}] : []).concat(r); }  // BS40-067
  if ((m = x.match(/^ボイドからコア(\d+)個ずつを自分の(.*?)スピリット1体と自分のライフに置く$/))) { const f = parseDesc(m[2]); if (f) return [{op: "sel", who: "me", type: "spirit", n: 1, upto: false, chooser: "me", f}, {op: "addcore", from: "void", n: +m[1], to: "sel"}, {op: "addcore", from: "void", n: +m[1], to: "life"}]; }  // BS40-051
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットすべては、?相手の効果で(?:コアを取り除かれない|コアを取り除くことができない)$/))) { const f = parseDesc(m[1] + m[2]); if (f) return [{op: "flag", tgt: "all", who: "me", k: "noOpCoreMove", f, dur: "static"}]; }  // BS40-032・071
  if ((m = x.match(/^ボイドからコア(\d+)個ずつを、?このスピリットと、?このスピリット以外の(.*?)自分の(⟦両⟧スピリット|スピリット)(\d+)体に置く$/))) { const f = parseDesc(m[2]); if (f) { ULT(f, m[3]); f.notSelf = true; return [{op: "addcore", from: "void", n: +m[1], to: "self"}, {op: "sel", who: "me", type: "spirit", n: +m[4], upto: false, chooser: "me", f}, {op: "addcore", from: "void", n: +m[1], to: "sel"}]; } }  // BS40-027
  if (/^このスピリットは相手の効果を受けず、疲労状態でブロックできる$/.test(x)) return [{op: "flag", tgt: "self", k: "armor", v: "赤紫緑白黄青", dur: "static"}, {op: "flag", tgt: "self", k: "blockTapped", dur: "static"}];  // BS40-035
  if (/^相手のスピリット、アルティメット、ネクサス1つずつをデッキの上に戻す$/.test(x)) return ["spirit", "ult", "nexus"].flatMap(k => [{op: "sel", who: "op", type: k === "nexus" ? "nexus" : "spirit", n: 1, upto: true, chooser: "me", f: k === "ult" ? {ult: true} : {}}, {op: "act", what: "deck_top", tgt: "sel"}]);  // BS40-043（いなければ飛ばす）
  if ((m = x.match(/^【旋風[:：]\d+】(.+)$/))) { const r = sentence(m[1]); if (r) return r; }  // BS40-084（【旋風】の印は読み飛ばす）
  if ((m = x.match(/^(?:相手の)?最もコストの高い相手の(⟦両⟧スピリット|スピリット)(\d+)体を破壊する$/)) || (m = x.match(/^相手の最もコストの高い(⟦両⟧スピリット|スピリット)(\d+)体を破壊する$/))) return [{op: "sel", who: "op", type: "spirit", n: +m[2], upto: false, chooser: "me", f: ULT({costTopOp: true}, m[1])}, {op: "act", what: "destroy", tgt: "sel"}];  // BS40-095
  if ((m = x.match(/^この効果で破壊した(?:⟦両⟧スピリット|スピリット(?:\/アルティメット)?)のコスト1につき、(.+)$/))) { const r = sentence(m[1]); if (r && !r.some(t => t.op === "note")) return [{op: "count", what: "selCost", per: 1}].concat(r.map(t => Object.assign({mult: true}, t))); }  // BS40-095（engine count selCost）
  if (/^相手の手札すべてを破棄できる$/.test(x)) return [{op: "may", what: "相手の手札すべてを破棄する"}, {op: "handall", who: "op", to: "trash"}];  // BS40-063
  if ((m = x.match(/^この効果で【煌臨中】の自分のスピリットを回復させた(?:時|とき)、(.+)$/))) { const r = sentence(m[1]); if (r && !r.some(t => t.op === "note")) return [{op: "if", c: {t: "sel_fc", f: {hasKou: true}}, skip: r.length}].concat(r); }  // BS40-090
  if (/^相手は手札のマジックカードと【アクセル】を使用できない$/.test(x)) return [{op: "flag", tgt: "rule", who: "op", k: "magicBanTurn", dur: "static"}, {op: "flag", tgt: "rule", who: "op", k: "accelBan", dur: "static"}];  // BS40-063
  if (/^このターン中、相手は手札の【アクセル】を使用できない$/.test(x)) return [{op: "turnRule", r: {k: "accelBan", who: "op"}, text: "このターン中、相手は手札の【アクセル】を使用できない"}];  // BS40-064
  if (/^お互い、ターンに1回しか手札の【アクセル】を使用できない$/.test(x)) return [{op: "flag", tgt: "rule", who: "both", k: "accelOnce", dur: "static"}];  // BS40-064
  if ((m = x.match(/^(.*?)Lv(\d)\/Lv(\d)の自分の(.*?)スピリットすべては、Lv(\d)として扱う$/))) { const f = parseDesc(m[1] + m[4]); if (f) return [{op: "flag", tgt: "all", who: "me", k: "lvAsAll", v: +m[5], lvFrom: [+m[2], +m[3]], f, dur: "static"}]; }  // BS40-RV011（engine lvAsAll lvFrom）
  if (/^このスピリットは、同じ状態でフィールドに残る$/.test(x)) return [{op: "revive", mode: "all"}];  // BS40-054
  if ((m = x.match(/^(.+?)なら、この効果で破棄する自分の手札の枚数を-(\d+)枚する$/))) { const c = parseCond(m[1]); if (c) return [{op: "modhand", hsel: true, c, d: +m[2]}]; }  // BS40-056
  if (/^ターンの最初のアタックのとき、このスピリット(?:を回復させる|は回復する)$/.test(x)) return [{op: "if", c: {t: "first_atk"}, skip: 1}, {op: "act", what: "untap", tgt: "self"}];  // BS40-RV001（【連鎖】）
  if (/^増えたカード1枚につき、1枚ドローできる$/.test(x)) return [{op: "may", what: "増えたカード1枚につき1枚ドローする"}, {op: "count", what: "evN", per: 1}, {op: "draw", n: 1, mult: true}];  // BS40-073
  if ((m = x.match(/^(?:この効果発揮後、)?BP合計(\d+)まで相手の(⟦両⟧スピリット|スピリット)を好きなだけ破壊する$/))) return [{op: "sel", who: "op", type: "spirit", n: 99, upto: true, chooser: "me", f: ULT({}, m[2]), sum: {k: "bp", max: +m[1]}}, {op: "act", what: "destroy", tgt: "sel"}];  // BS40-080
  if ((m = x.match(/^このターン中、そのスピリットは、?(.*?)相手の(?:⟦[両極]⟧)?スピリットからブロックされない$/))) { const by = parseDesc(m[1]); if (by) return [{op: "flag", tgt: "sel", k: "unblockBy", by, dur: "turn"}]; }  // BS40-090
  if (/^相手のスピリット、(?:アルティメット|⟦極⟧スピリット)、ネクサス1つずつをデッキの上に戻す$/.test(x)) return ["spirit", "ult", "nexus"].flatMap(k => [{op: "sel", who: "op", type: k === "nexus" ? "nexus" : "spirit", n: 1, upto: true, chooser: "me", f: k === "ult" ? {ult: true} : {}}, {op: "act", what: "deck_top", tgt: "sel"}]);  // BS40-043
  if ((m = x.match(/^自分のトラッシュのマジックカードか《煌臨》を持つスピリットカード(\d+)枚を指定する$/))) return [{op: "tsel", f: {anyOf: [{kindIs: "magic"}, {kindIs: "spirit", kwKou: "煌臨"}]}, type: null, n: +m[1], upto: false}];  // BS40-052
  if ((m = x.match(/^(.*?)自分のスピリットとバトルしている相手の(⟦両⟧スピリット|スピリット)(\d+)体を(破壊する|手札に戻す|疲労させる)$/))) { const g = parseDesc(m[1]); if (g) { const r = sentence(`相手のスピリット${m[3]}体を${m[4]}`); if (r && r[0].op === "sel") return [Object.assign({}, r[0], {f: ULT({battleFoeF: g}, m[2])})].concat(r.slice(1)); } }  // BS40-081
  // BS41
  if ((m = x.match(/^(このターン中|このバトル中)、このスピリットは、?相手の効果を受けない$/))) return [{op: "flag", tgt: "self", k: "armor", v: "赤紫緑白黄青", dur: m[1] === "このターン中" ? "turn" : "battle"}];  // BS41-011
  if ((m = x.match(/^(?:そのカード|それ)が([赤紫緑白黄青])のカード(?:のとき|の時|なら)、手札に加える$/))) return [{op: "pick", f: {color: m[1]}, type: null, n: 1, upto: false, to: "hand"}];  // BS41-049
  if (/^このスピリットはデッキの下に戻る$/.test(x)) return [{op: "selSrc"}, {op: "act", what: "deck_bottom", tgt: "sel"}];  // BS41-048（『破壊時』：トラッシュのこのカード）
  if ((m = x.match(/^(?:ターンに1回、)?このスピリットの煌臨元になっている(.*?)スピリットカード1枚を、?コストを支払わずに召喚(できる|する)$/))) { const f = parseDesc(m[1]); if (f) return [{op: "kouPick", f: Object.assign({kindIs: "spirit"}, f)}].concat(m[2] === "できる" ? [{op: "may", what: "煌臨元のスピリットカードを召喚する"}] : [], [{op: "summon", tgt: "sel", how: "召喚", free: true}, {op: "kouBack"}]); }  // BS41-011・029・041・054（ターンに1回は見ない：簡略化）
  if ((m = x.match(/^(.*?)自分のスピリットがバトルしているなら、相手はバーストを発動できない$/))) { const f = parseDesc(m[1]); if (f) return [{op: "flag", tgt: "rule", who: "op", k: "noBurst", c: {t: "count", who: "me", type: "spirit", f: Object.assign({battling: true}, f), min: 1}, dur: "static", text: "バトルしているあいだ、相手はバーストを発動できない"}]; }  // BS41-028・034（常時：c が整うあいだ）
  if (/^バトルしている相手の(?:⟦両⟧)?スピリット1体を手札に戻し、ただちにバトルを終了させる$/.test(x)) return [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {battling: true, spu: true}}, {op: "act", what: "bounce", tgt: "sel"}, {op: "endbattle"}];  // BS41-043
  if ((m = x.match(/^このターン中、相手の(.*?)(⟦両⟧スピリット|スピリット)(\d+)体のBPを(\d+)にする$/))) { const f = parseDesc(m[1]); if (f) return [{op: "sel", who: "op", type: "spirit", n: +m[3], upto: false, chooser: "me", f: ULT(f, m[2])}, {op: "flag", tgt: "sel", k: "bpSet", v: +m[4], dur: "turn"}]; }  // BS41-051（元のBPを置き換える：推定）
  if ((m = x.match(/^自分のスピリットが相手のスピリットの体数より少ないなら、(.+)$/))) { const r = sentence(m[1]); if (r && !r.some(t => t.op === "note")) return [{op: "if", c: {t: "fewer_sp"}, skip: r.length}].concat(r); }  // BS41-052
  if (/^このスピリットはアタック\/ブロックできず、相手の効果を受けない$/.test(x)) return [{op: "flag", tgt: "self", k: "noAttack", dur: "static"}, {op: "flag", tgt: "self", k: "noBlock", dur: "static"}, {op: "flag", tgt: "self", k: "armor", v: "赤紫緑白黄青", dur: "static"}];  // BS41-062
  if (/^相手のバースト1つの内容を見る$/.test(x)) return [{op: "burstReveal", who: "op", peek: true}];  // BS41-063
  if ((m = x.match(/^(\d+)枚ドローすることで▷このネクサスは疲労状態でフィールドに残る$/))) return [{op: "may", what: `${m[1]}枚ドローしてフィールドに残る`}, {op: "draw", n: +m[1]}, {op: "revive", tapped: true}];  // BS41-073
  if ((m = x.match(/^このマジックカードの色を無いものとして扱い、(.+)$/))) { const r = sentence(m[1]); if (r) return r; }  // BS41-086（色を無いものとして扱う：省略）
  if (/^このターン中、相手の「デッキ破棄効果」では、?自分のデッキは破棄されない$/.test(x)) return [{op: "turnRule", r: {k: "noMill", who: "me"}, text: "このターン中、自分のデッキは破棄されない"}];  // BS41-092（相手の効果に限る：近似）
  if (/^このスピリットは、?同じ状態で(?:自分の)?フィールドに残る$/.test(x)) return [{op: "revive", mode: "all"}];  // BS41-X02・CP07
  if (/^自分の手札にあるネクサスカードを、?コストを支払わずに好きなだけ配置できる$/.test(x)) return [{op: "hsel", f: {}, type: "nexus", n: 99, upto: true}, {op: "summon", tgt: "sel", how: "配置", free: true}];  // BS41-RV012
  if ((m = x.match(/^(?:さらに、)?このスピリットが効果で召喚されていたなら、(.+)$/))) { const r = sentence(m[1]); if (r && !r.some(t => t.op === "note")) return [{op: "if", c: {t: "self_byfx"}, skip: r.length}].concat(r); }  // BS41-017
  if ((m = x.match(/^相手の手札(\d+)枚をランダムに破棄し、(.+)$/))) { const r = sentence(m[2]); if (r && !r.some(t => t.op === "note")) return [{op: "hand", who: "op", n: +m[1], to: "trash", random: true}].concat(r); }  // BS41-046
  if (/^自分のライフのコア1個を自分のリザーブに置ける$/.test(x)) return [{op: "may", what: "自分のライフのコア1個をリザーブに置く"}, {op: "life", who: "me", n: 1, to: "reserve"}];  // BS41-079
  if ((m = x.match(/^この効果で破棄したカードのコスト以下の相手の(.*?)(⟦両⟧スピリット|スピリット)(\d+)体を(破壊する|手札に戻す)$/))) { const f = parseDesc(m[1]); if (f) return [{op: "selSave"}, {op: "sel", who: "op", type: "spirit", n: +m[3], upto: false, chooser: "me", f: ULT(Object.assign({costLeSel0: true}, f), m[2])}, {op: "act", what: m[4] === "破壊する" ? "destroy" : "bounce", tgt: "sel"}]; }  // BS41-068
  if ((m = x.match(/^自分は、相手の手札(\d+)枚を内容を見ないで破棄し、(.+)$/))) { const r = sentence(m[2]); if (r && !r.some(t => t.op === "note")) return [{op: "hand", who: "op", n: +m[1], to: "trash", random: true}].concat(r); }  // BS41-046
  if ((m = x.match(/^この効果で手札に加えたカード1枚につき、相手の(.*?)(⟦両⟧スピリット|スピリット)のコア(\d+)個を(ボイド|リザーブ|トラッシュ)に置く$/))) { const f = parseDesc(m[1]); if (f) return [{op: "count", what: "picked", per: 1}, {op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: ULT(f, m[2]), mult: true}, {op: "rmcore", tgt: "sel", n: +m[3], to: {ボイド: "void", リザーブ: "reserve", トラッシュ: "trash"}[m[4]], keepSoul: false}]; }  // BS41-022（スピリット1体ずつ：選ぶ数を掛ける）
  if ((m = x.match(/^この効果で手札に加えたカード1枚につき、相手の(.*?)(⟦両⟧スピリット|スピリット)1体を指定する$/))) { const f = parseDesc(m[1]); if (f) return [{op: "count", what: "picked", per: 1}, {op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: ULT(f, m[2]), mult: true}]; }  // BS41-022
  if ((m = x.match(/^このスピリットが相手の効果でフィールドを離れるとき、疲労状態でフィールドに残り、(\d+)枚ドローする$/))) return [{op: "flag", tgt: "self", k: "stayOnLeave", opOnly: true, tapped: true, draw: +m[1], dur: "static"}];  // BS41-RV009（破壊のとき：engine destroyCard）
  if ((m = x.match(/^その中にある(.+)$/))) { const r = sentence("その中の" + m[1]); if (r && !r.some(t => t.op === "note")) return r; }  // BS41-082
  if ((m = x.match(/^この効果で(ネクサス|スピリット|マジック|ブレイヴ)カードを手札に加えた(?:時|とき)、(.+)$/))) { const r = sentence(m[2]); if (r && !r.some(t => t.op === "note")) return [{op: "if", c: {t: "picked_kind", kind: {ネクサス: "nexus", スピリット: "spirit", マジック: "magic", ブレイヴ: "brave"}[m[1]]}, skip: r.length}].concat(r); }  // BS41-082
  if ((m = x.match(/^この効果で配置したネクサス1つにつき、(.+)$/))) { const r = sentence(m[1]); if (r && !r.some(t => t.op === "note")) return [{op: "count", what: "sel", per: 1}].concat(r.map(t => Object.assign({mult: true}, t))); }  // BS41-070
  if ((m = x.match(/^(.+?)し、自分はデッキから、手札が(\d+)枚になるまでドローする$/))) { const r = sentence(m[1] + "する"); if (r && !r.some(t => t.op === "note")) return r.concat([{op: "draw", n: 0, until: +m[2]}]); }  // BS41-XX01
  if (/^相手のブレイヴ1つを破壊する$/.test(x)) return [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {anyOf: [{brave: true}, {fused: true}]}}, {op: "braveKill", orSpirit: true}];  // BS41-XX01（合体しているブレイヴか、スピリット状態のブレイヴ）
  if ((m = x.match(/^相手の合体している異魔神ブレイヴ1つを破壊することで▷(.+)$/))) { const r = sentence(m[1]); if (r && !r.some(t => t.op === "note")) return [{op: "may", what: "相手の合体している異魔神ブレイヴ1つを破壊する", both: true}, {op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {fused: true, braveFam: "異魔神"}}, {op: "braveKill"}, {op: "ifdid"}].concat(r); }  // BS41-XX01
  if ((m = x.match(/^(.*?)相手の(.*?)(?:⟦両⟧スピリット|スピリット(?:\/アルティメット)?)1体につき、(.+)$/)) && /重疲労状態/.test(m[1] + m[2])) { const f = parseDesc(m[1] + m[2]), r = sentence(m[3]); if (f && r && !r.some(t => t.op === "note")) return [{op: "count", what: "field", who: "op", type: "spirit", f: Object.assign({spu: true}, f), per: 1}].concat(r.map(t => Object.assign({mult: true}, t))); }  // BS41-X03・CP06
  // BS42
  if (/^残ったカードはデッキの上に戻す$/.test(x)) return [{op: "rest", to: "deck_top"}];  // BS42-005
  if ((m = x.match(/^(.+?)自分のスピリットの「BP破壊効果」の上限を\+(\d+)する$/))) { const f = parseDesc(m[1]); if (f) return [{op: "flag", tgt: "rule", who: "me", k: "killBpPlus", v: +m[2], srcF: f, dur: "static"}]; }  // BS42-008
  if (/^回復状態のこのスピリットは、相手のスピリット\/マジックの効果を受けない$/.test(x)) return [{op: "if", c: {t: "self_state", up: true}, skip: 1}, {op: "flag", tgt: "self", k: "armor", v: "赤紫緑白黄青", kinds: ["spirit", "magic"], dur: "static"}];  // BS42-052
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットすべては、?相手によってコアを取り除かれない$/))) { const f = parseDesc(m[1] + m[2]); if (f) return [{op: "flag", tgt: "all", who: "me", k: "noOpCoreMove", f, dur: "static"}]; }  // BS42-064
  if ((m = x.match(/^自分の(.*?)ネクサスすべては、相手の効果で破壊されず、フィールドから手札\/デッキに戻らない$/))) { const f = parseDesc(m[1]); if (f) return [{op: "flag", tgt: "all", who: "me", k: "noFxDestroy", opOnly: true, f: Object.assign({kindIs: "nexus"}, f), dur: "static"}, {op: "flag", tgt: "rule", who: "me", k: "noBounceField", deck: true, opOnly: true, f: Object.assign({kindIs: "nexus"}, f), dur: "static", text: "相手の効果では手札/デッキに戻らない"}]; }  // BS42-065
  if ((m = x.match(/^このスピリットをコスト(\d+)として扱う$/))) return [{op: "flag", tgt: "self", k: "costAs", v: +m[1], dur: "static"}];  // BS42-040
  if (/^(?:さらに、)?相手のバースト1つを破棄できる$/.test(x)) return [{op: "may", what: "相手のバースト1つを破棄する"}, {op: "burstDiscard", who: "op"}];  // BS42-040
  if ((m = x.match(/^この効果で(.+?)(スピリット|マジック|ネクサス)カードを手札に加えた(?:時|とき)、(.+)$/))) { const f = parseDesc(m[1]), r = sentence(m[3]); if (f && r && !r.some(t => t.op === "note")) return [{op: "if", c: {t: "picked_f", f: Object.assign({kindIs: {スピリット: "spirit", マジック: "magic", ネクサス: "nexus"}[m[2]]}, f)}, skip: r.length}].concat(r); }  // BS42-050
  if ((m = x.match(/^ボイドからコア(\d+)個を自分の(.*?)ネクサス(\d+)つに置く$/))) { const f = parseDesc(m[2]); if (f) return [{op: "sel", who: "me", type: "nexus", n: +m[3], upto: false, chooser: "me", f}, {op: "addcore", from: "void", n: +m[1], to: "sel"}]; }  // BS42-069
  if (/^相手の異魔神ブレイヴ1つを破壊する$/.test(x)) return [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {anyOf: [{fused: true, braveFam: "異魔神"}, {brave: true, fam: ["異魔神"]}]}}, {op: "braveKill", orSpirit: true}];  // BS42-080
  if (/^相手の「デッキ破棄効果」では、?自分のデッキは破棄されない$/.test(x)) return [{op: "flag", tgt: "rule", who: "me", k: "noMill", dur: "static"}];  // BS42-085（相手の効果に限る：近似）
  if ((m = x.match(/^そのスピリットを回復させる$/))) return [{op: "selev"}, {op: "act", what: "untap", tgt: "sel"}];  // BS42-066
  if (/^そのスピリットカードを手元から、?コストを支払わずに召喚できる$/.test(x)) return [{op: "may", what: "そのカードを手元から召喚する"}, {op: "selev"}, {op: "summon", tgt: "sel", how: "召喚", free: true}];  // BS42-023（出来事 accel のカード）
  if ((m = x.match(/^お互い、『(?:このスピリット\/ブレイヴの)?召喚時』効果と、?『(?:このネクサスの)?配置時』効果を発揮するとき、ライフのコア(\d+)個をボイドに置かなければ、その効果を発揮できない$/))) return [{op: "flag", tgt: "rule", who: "both", k: "trigLifeTax", v: +m[1], dur: "static"}];  // BS42-003・009（engine fire）
  if (/^この効果でバーストは発動できない$/.test(x)) return [];  // BS42-003（trigLifeTax はライフが減った出来事を起こさない）
  if ((m = x.match(/^増えたカード1枚につき、ボイドからコア(\d+)個を自分のリザーブに置ける$/))) return [{op: "may", what: "増えたカード1枚につきボイドからコアをリザーブに置く"}, {op: "count", what: "evN", per: 1}, {op: "addcore", from: "void", n: +m[1], to: "reserve", mult: true}];  // BS42-027
  if ((m = x.match(/^これらの効果で(.+)$/))) { const r = sentence("この効果で" + m[1]); if (r && !r.some(t => t.op === "note")) return r; }  // BS42-054
  if ((m = x.match(/^自分の手元にある(.*?)スピリットカード1枚につき、相手の(.*?)(⟦両⟧スピリット|スピリット)1体を指定する$/))) { const f = parseDesc(m[1]), g = parseDesc(m[2]); if (f && g) return [{op: "count", what: "temoto", f: Object.assign({kindIs: "spirit"}, f), per: 1}, {op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: ULT(g, m[3]), mult: true}]; }  // BS42-059
  if ((m = x.match(/^スピリット状態のこのブレイヴは、?(?:相手の)?((?:[赤紫緑白黄青]\/)*[赤紫緑白黄青])の(?:相手の)?(?:スピリット\/ブレイヴ\/ネクサス\/マジックの)?効果を受けない$/))) return [{op: "flag", tgt: "self", k: "armor", v: m[1].replace(/\//g, ""), dur: "static"}];  // BS42-074
  if ((m = x.match(/^((?:[赤紫緑白黄青]\/)*[赤紫緑白黄青])の『(?:このスピリット\/ブレイヴの)?召喚時』効果は発揮されない$/))) return [{op: "flag", tgt: "rule", who: "both", k: "noSummonTrig", f: {colorIn: m[1].split("/")}, dur: "static"}];  // BS42-078
  if (/^自分の【アクセル】の効果発揮(?:時|後)、このスピリットは相手のスピリットからブロックされない$/.test(x)) return [{op: "turnTrig", ev: {ev: "accel", subj: "me"}, text: x, steps: [{op: "flag", tgt: "self", k: "unblockable", dur: "turn"}]}];  // BS42-061（『アタック時』：このターン中）
  if ((m = x.match(/^自分の手元のカード(\d+)枚を手札に戻すことで▷このネクサスは(回復|疲労)状態でフィールドに残る$/))) return [{op: "may", what: "手元のカードを手札に戻してフィールドに残る", both: true}, {op: "tsel", f: {}, type: null, n: +m[1], upto: false, onlyTemoto: true}, {op: "temotoReturn"}, {op: "ifdid"}, {op: "revive", up: m[2] === "回復", tapped: m[2] === "疲労"}];  // BS42-086
  if ((m = x.match(/^自分の手札(?:の|にある)(.*?)マジックカード(\d+)枚を、?フラッシュタイミングでコストを支払わずに使用(する|できる)$/))) { const f = parseDesc(m[1]); if (f) return [{op: "hsel", f, type: "magic", timing: "flash", n: +m[2], upto: m[3] === "できる"}, {op: "usemagic", timing: "flash"}]; }  // 7期 BS43-054・076
  if ((m = x.match(/^相手のデッキを上から(\d+)枚破棄できる$/))) return [{op: "may", what: `相手のデッキを上から${m[1]}枚破棄する`}, {op: "mill", n: +m[1]}];  // 7期 BS43-069
  if ((m = x.match(/^(.+?)を持つ自分のスピリットがいるなら、このネクサスは(疲労|回復)状態でフィールドに残る$/))) { const f = parseDesc(m[1] + "を持つ"); if (f) return [{op: "if", c: {t: "count", who: "me", type: "spirit", f, min: 1}, skip: 1}, {op: "revive", tapped: m[2] === "疲労", up: m[2] === "回復"}]; }  // 7期 BS43-078
  if (/^ただちにバトルを終了させる$/.test(x)) return [{op: "endbattle"}];  // 7期 BS43-038
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットすべてに[“゛"]【重装甲：([赤紫緑白黄青\/]+)】このスピリットは、[赤紫緑白黄青\/]+の相手の効果を受けない[”"]を与える$/))) { const f = parseDesc(m[1] + m[2]); if (f) return [{op: "flag", tgt: "all", who: "me", k: "armor", v: m[3].replace(/\//g, ""), f, kws: ["重装甲"], dur: "static"}]; }  // 7期 BS43-043
  if ((m = x.match(/^このスピリットは、([赤紫緑白黄青\/]+)の相手の効果を受けない$/))) return [{op: "flag", tgt: "self", k: "armor", v: m[1].replace(/\//g, ""), dur: "static"}];  // 7期（語順違い）
  if ((m = x.match(/^相手の(.*?)(スピリット\/アルティメット|⟦両⟧スピリット|スピリット)(\d+)体を、?相手が(疲労|重疲労|破壊|回復)(?:させる|する)$/))) { const f = parseDesc(m[1]); if (f) return [{op: "sel", who: "op", type: "spirit", n: +m[3], upto: false, chooser: "op", f: ULT(f, m[2])}, {op: "act", what: {疲労: "tap", 重疲労: "heavy", 破壊: "destroy", 回復: "untap"}[m[4]], tgt: "sel"}]; }  // 7期 BS43-023
  if ((m = x.match(/^相手のトラッシュにあるカード(\d+)枚(まで)?をゲームから除外する$/))) return [{op: "tsel", who: "op", f: {}, type: null, n: +m[1], upto: !!m[2]}, {op: "act", what: "remove", tgt: "sel", fromTrash: true}];  // 7期 BS43-021
  if ((m = x.match(/^この効果で除外したカード1枚につき、相手の(.*?)(スピリット\/アルティメット|⟦両⟧スピリット|スピリット)(\d+)体を(疲労させる|重疲労させる|破壊する|手札に戻す)$/))) { const f = parseDesc(m[1]); if (f) return [{op: "sel", who: "op", type: "spirit", n: +m[3], upto: false, chooser: "me", f: ULT(f, m[2]), mult: true}, {op: "act", what: {疲労させる: "tap", 重疲労させる: "heavy", 破壊する: "destroy", 手札に戻す: "bounce"}[m[4]], tgt: "sel"}]; }  // 7期 BS43-021
  if (/^相手の手元にあるカードすべてを破棄する$/.test(x)) return [{op: "temoto", who: "op"}];  // 7期 BS43-092
  if ((m = x.match(/^(?:自分は)?相手の手札すべてを見て、その中の(.*?)(マジック|ブレイヴ|スピリット|ネクサス)カード(\d+)枚を破棄する$/))) { const f = parseDesc(m[1]); if (f) return [{op: "hsel", who: "op", type: {マジック: "magic", ブレイヴ: "brave", スピリット: "spirit", ネクサス: "nexus"}[m[2]], f, n: +m[3], upto: false}, {op: "act", what: "discard", tgt: "sel"}]; }  // 7期 BS43-066
  if ((m = x.match(/^(?:その後、)?(\d+)枚ドローするか、ボイドからコア(\d+)個を自分のリザーブに置く$/))) return [{op: "choice", q: "どちらにする？", a: `${m[1]}枚ドロー`, b: `ボイドからコア${m[2]}個をリザーブに`, skipA: 2}, {op: "draw", n: +m[1]}, {op: "jump", n: 1}, {op: "addcore", from: "void", n: +m[2], to: "reserve"}];  // 7期 BS43-071
  if ((m = x.match(/^さらに、このスピリットが《煌臨》していた(?:時|とき)、(.+)$/))) { const r = sentence(m[1]); if (r && !r.some(t => t.op === "note")) return [{op: "if", c: {t: "self_kou"}, skip: r.length}].concat(r); }  // 7期 BS43-006
  if (/^お互い、バースト効果以外でコストを支払わずにスピリットカード\/ブレイヴカードを召喚できない$/.test(x)) return [{op: "flag", tgt: "rule", who: "both", k: "noFreeSummon", dur: "static"}];  // 7期 BS44-005 ほか
  if (/^このスピリットは、?相手のバースト効果を受けない$/.test(x)) return [{op: "flag", tgt: "self", k: "armor", v: "赤紫緑白黄青", burstOnly: true, dur: "static"}];  // 7期 BS44-060
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットすべては、?相手のバースト効果を受けない$/))) { const f = parseDesc(m[1] + m[2]); if (f) return [{op: "flag", tgt: "all", who: "me", k: "armor", v: "赤紫緑白黄青", burstOnly: true, f, dur: "static"}]; }  // 7期 BS44-065（カード名に〜を含む）
  if ((m = x.match(/^相手のトラッシュにあるカード(\d+)枚(まで)?をゲームから除外できる$/))) return [{op: "may", what: `相手のトラッシュのカード${m[1]}枚を除外する`}, {op: "tsel", who: "op", f: {}, type: null, n: +m[1], upto: !!m[2]}, {op: "act", what: "remove", tgt: "sel", fromTrash: true}];  // 7期 BS44-032
  if (/^ブロックした相手のスピリットを破壊する$/.test(x)) return [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {blockingSelf: true}}, {op: "act", what: "destroy", tgt: "sel"}];  // 7期 BS44-001（ブロックされた時）
  if ((m = x.match(/^(.+?)自分の(.*?)スピリットすべてはブロックされない$/))) { const f = parseDesc(m[1] + m[2]); if (f) return [{op: "flag", tgt: "all", who: "me", k: "unblockable", f, dur: "static"}]; }  // 7期 BS45-041
  if ((m = x.match(/^自分の(手札|トラッシュ|手札\/トラッシュ)にある(.*?)スピリットカード(\d+)枚を、(\d+)コスト支払って召喚(する|できる)$/))) { const f = parseDesc(m[2]); if (f) { const sel = m[1] !== "トラッシュ" ? {op: "hsel", f, type: "spirit", n: +m[3], upto: m[5] === "できる", alsoTrash: m[1] === "手札/トラッシュ" || undefined} : {op: "tsel", f, type: "spirit", n: +m[3], upto: m[5] === "できる"}; return [sel, {op: "summon", tgt: "sel", fixCost: +m[4]}]; } }  // 7期 BS45-016 ほか
  if ((m = x.match(/^このスピリット以外の(BP\d+以下の)(?:スピリット\/アルティメット|⟦両⟧スピリット)すべてを(.+)$/))) return sentence("このスピリット以外のお互いの" + m[1] + "スピリット/アルティメットすべてを" + m[2]);  // 7期 BS45-009
  if (/^この効果発揮後、このカードをコストを支払わずに召喚する$/.test(x)) return [{op: "selSrc"}, {op: "summon", tgt: "sel", free: true}];
  if (/^この効果発揮後、このカードをトラッシュに置かずに、コストを支払わずに召喚できる$/.test(x)) return [{op: "may", what: "このカードをコストを支払わずに召喚する"}, {op: "selSrc"}, {op: "summon", tgt: "sel", free: true}];  // 7期 BS50-051  // 7期 BS44-034・BS45-042（バースト）
  if ((m = x.match(/^相手の(.*?)(スピリット\/アルティメット|⟦両⟧スピリット|スピリット)すべてをBP-(\d+)する$/))) { const f = parseDesc(m[1]); if (f) return [{op: "bpall", who: "op", f: ULT(f, m[2]), d: -m[3]}]; }  // 7期 BS46-058（常時）
  if ((m = x.match(/^BP(\d+)以下の相手のスピリット\/BP(\d+)以下の相手の(?:アルティメット|⟦極⟧スピリット)(\d+)体を(破壊する|手札に戻す|デッキの下に戻す)$/))) return [{op: "sel", who: "op", type: "spirit", n: +m[3], upto: false, chooser: "me", f: {spu: true, bpMaxSp: +m[1], bpMaxUlt: +m[2]}}, {op: "act", what: {破壊する: "destroy", 手札に戻す: "bounce", デッキの下に戻す: "deck_bottom"}[m[4]], tgt: "sel"}];  // 7期 BS46-012
  if ((m = x.match(/^ブロックした相手の(スピリット\/アルティメット|⟦両⟧スピリット|スピリット)を(破壊|手札に戻)(する|す|できる|せる)$/))) { const may = /できる|せる/.test(m[3]); return (may ? [{op: "may", what: "ブロックした相手のスピリットを" + (m[2] === "破壊" ? "破壊する" : "手札に戻す")}] : []).concat([{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: ULT({blockingSelf: true}, m[1])}, {op: "act", what: m[2] === "破壊" ? "destroy" : "bounce", tgt: "sel"}]); }  // 7期 BS46-030
  if ((m = x.match(/^相手の(スピリット\/アルティメット(\d+)体の|スピリットの)コア(\d+)個を相手のリザーブに置ける$/))) return [{op: "may", what: `相手のスピリットのコア${m[3]}個をリザーブに置く`}, {op: "sel", who: "op", type: "spirit", n: +(m[2] || 1), upto: false, chooser: "me", f: m[2] ? {spu: true} : {}}, {op: "rmcore", tgt: "sel", n: +m[3], to: "reserve", keepSoul: false}];  // 7期 BS46-025・026
  if ((m = x.match(/^その中の(.+?\d枚と、.+)を手札に加える$/)) && /カード名：「[^」]+」\d+枚|神話ブレイヴ|創界神ネクサス|[^ルト]カード\d+枚/.test(m[1])) {  // 7期 BS44-005 ほか：「その中のカード名：「X」1枚と、系統：〜のスピリットカード1枚と、〜を手札に加える」
    const out = []; let ok = true;
    for (const part of m[1].split(/(?<=\d枚)と、/)) {
      let mm;
      if ((mm = part.match(/^カード名：「([^」]+)」(\d+)枚$/))) { out.push({op: "pick", f: {names: [mm[1]]}, type: null, n: +mm[2], upto: false, to: "hand"}); continue; }
      if ((mm = part.match(/^(.*?)(⟦両⟧スピリット|スピリット|ネクサス|マジック|ブレイヴ)?カード(\d+)枚$/))) { const f = parseDesc(mm[1]); const T = {スピリット: "spirit", "⟦両⟧スピリット": "spirit", ネクサス: "nexus", マジック: "magic", ブレイヴ: "brave"}[mm[2]] || null; if (f) { out.push({op: "pick", f: ULT(f, mm[2]), type: T, n: +mm[3], upto: false, to: "hand"}); continue; } }
      ok = false; break;
    }
    if (ok) return out;
  }
  if ((m = x.match(/^(.*?)自分の(.*?)(スピリット|ネクサス)すべては、相手の効果で破壊されない$/))) { const f = parseDesc(m[1] + m[2]); if (f) return [{op: "flag", tgt: "all", who: "me", k: "noFxDestroy", opOnly: true, f: m[3] === "ネクサス" ? Object.assign({kindIs: "nexus"}, f) : f, dur: "static"}]; }  // 7期 BS46-063
  if ((m = x.match(/^この効果で手札に加えた(?:時|とき)、(.+)$/))) { const r = sentence(m[1]); if (r && !r.some(t => t.op === "note")) return [{op: "if", c: {t: "picked_kind", kind: null}, skip: r.length}].concat(r); }  // 7期【星読】
  if (/^残り(?:は|のカードは)デッキの下に戻す$/.test(x)) return [{op: "rest", to: "deck_bottom"}];  // 7期【星読】
  if ((m = x.match(/^その中のカード名：「([^」]+)」すべてを手札に加える$/))) return [{op: "pick", f: {names: [m[1]]}, type: null, n: 99, upto: true, to: "hand"}];  // 7期 BS47-026
  if ((m = x.match(/^お互いのデッキは、ターンに(\d+)枚以上破棄されない$/))) return [{op: "flag", tgt: "rule", who: "both", k: "millCap", v: +m[1] - 1, all: true, dur: "static"}];  // 7期 BS48-003 ほか
  if (/^このスピリットは相手の効果で、?破壊されず、フィールドから手札\/デッキに戻らない$/.test(x)) return [{op: "flag", tgt: "self", k: "noFxDestroy", opOnly: true, dur: "static"}, {op: "flag", tgt: "self", k: "noOpBounce", dur: "static"}, {op: "flag", tgt: "self", k: "noOpDeck", dur: "static"}];  // 7期 BS49-017
  if ((m = x.match(/^自分の((?:カード名：「[^」]+」|[^、]+?を持つスピリット)(?:か、(?:カード名：「[^」]+」|[^、]+?を持つスピリット))*)の「BP破壊効果」の上限を\+(\d+)する$/))) { const fs = m[1].split("か、").map(t => { const mm = t.match(/^カード名：「([^」]+)」$/); return mm ? {names: [mm[1]]} : parseDesc(t.replace(/スピリット$/, "")); }); if (fs.every(Boolean)) return [{op: "flag", tgt: "rule", who: "me", k: "killBpPlus", v: +m[2], srcF: fs.length > 1 ? {anyOf: fs} : fs[0], dur: "static"}]; }  // 7期 BS50-001
  if (/^オープンしたカードは(?:好きな順番で)?デッキの下に戻す$/.test(x)) return [{op: "rest", to: "deck_bottom"}];  // 7期 BS51-074
  if ((m = x.match(/^自分のカード名：「([^」]+)」(\d+)体を(回復|疲労)させる$/))) return [{op: "sel", who: "me", type: "spirit", n: +m[2], upto: false, chooser: "me", f: {names: [m[1]], spu: true}}, {op: "act", what: m[3] === "回復" ? "untap" : "tap", tgt: "sel"}];  // 7期 BS51-066
  if ((m = x.match(/^このスピリットは、アタックできず、(.+)$/))) { const a = sentence("このスピリットはアタックできない"), b = sentence("このスピリットは" + m[1]); if (a && b && !b.some(t => t.op === "note")) return a.concat(b); }  // 7期 BS52-002
  if ((m = x.match(/^このスピリットは、?相手の効果でフィールドを離れるとき、(疲労|同じ)状態でフィールドに残ることができる$/))) return [{op: "flag", tgt: "self", k: "stayOnLeave", opOnly: true, tapped: m[1] === "疲労", same: m[1] === "同じ" || undefined, dur: "static"}];  // 7期 BS52-002・023（任意だが残る方に近似）
  if (/^この効果は相手の(?:⟦極⟧スピリット|アルティメット|スピリット|ネクサス|マジック)(?:\/(?:スピリット|ネクサス|マジック|ブレイヴ))*の効果では防げない$/.test(x)) return [];  // 7期 BS53-044（防ぐ効果は扱っていないので、そのまま発揮）
  if ((m = x.match(/^(?:その後、)?ボイドからコア(\d+)個を(.*?)自分の(.*?)(創界石ネクサス|スピリット)に置(く|ける)$/))) { const f = parseDesc(m[2] + m[3] + (m[4] === "創界石ネクサス" ? "創界石" : "")); if (f) return (m[5] === "ける" ? [{op: "may", what: `ボイドからコアを${m[4]}に置く`}] : []).concat([{op: "sel", who: "me", type: m[4] === "スピリット" ? "spirit" : "nexus", n: 1, upto: false, chooser: "me", f}, {op: "addcore", from: "void", n: +m[1], to: "sel"}]); }
  if (/^破壊した(?:⟦両⟧)?(?:スピリット|アルティメット|ネクサス|それ)(?:\/(?:スピリット|アルティメット|ネクサス))*の効果を発揮させない$/.test(x)) return [{op: "destroyNoTrig"}];  // 7期 BS55：前の破壊に noTrig を付ける
  if ((m = x.match(/^(.+を破壊)(し|でき)、破壊した(?:⟦両⟧)?(?:スピリット|アルティメット|ネクサス)(?:\/(?:スピリット|アルティメット|ネクサス))*の効果を発揮させない$/))) { const r = sentence(m[1] + (m[2] === "し" ? "する" : "できる")); if (r && !r.some(t => t.op === "note")) { const i = r.map(t => t.what).lastIndexOf("destroy"); if (i >= 0) { r[i] = Object.assign({}, r[i], {noTrig: true}); return r; } } }  // 7期 BS55-002 ほか「…を破壊し、破壊したスピリットの効果を発揮させない」  // 7期 BS54：「ボイドからコア1個を自分の赤の創界石ネクサスに置ける」
  if ((m = x.match(/^このスピリットにソウルコアが置かれているなら、自分はデッキから、手札が(\d+)枚になるまでドローする$/))) return [{op: "if", c: {t: "self_soul"}, skip: 1}, {op: "draw", n: 0, until: +m[1]}];  // 7期 BS54-002
  return null;
}
function sentence(x) {
  if (SPLIT_ON && x) { const r38 = sentence38(x); if (r38) return r38; }  // 7期 BS38〜 の言い回し（ほかの規則より先に見る。読めなければ null で、ふだんの読み方へ）
  if (SPLIT_ON && /その⟦両⟧スピリット(?!カード)/.test(x || "")) { const y = x.replace(/その⟦両⟧スピリット(?!カード)/g, "そのスピリット"), r = sentence(y); if (r) return r; }  // 6期「そのスピリット/アルティメット」は「そのスピリット」と同じに読む（SD22-011）
  { const mq = (x || "").match(/^((?:このスピリット|このネクサス)にソウルコアが置かれている|(?:召喚)?コスト(?:の支払い)?にソウルコアを使用していた|【起導】でこのバーストが発動していた)(?:ら|とき)、(さらに、|かわりに、)?(.+)$/);  // 7期〜 ソウルコアの条件文（「〜していたら、」「〜置かれているとき、さらに、」「〜、かわりに、」）
    if (mq) return sentence(mq[1] + "なら、" + (mq[2] === "かわりに、" ? "かわりに" : "") + mq[3]); }
  { const mt = (x || "").match(/^(このターン中|このバトルの間|このバトル中)、このネクサスは、Lv1\/Lv2BPが(\d+)のスピリットとしても扱い、創界神ネクサス以外では破壊されない$/);  // 【転神】：創界神ネクサスがスピリットとしても扱われる（効果は失わない）
    if (mt) return [{op: "flag", tgt: "self", k: "asSpirit", keep: true, godBp: +mt[2], dur: mt[1] === "このターン中" ? "turn" : "battle"}]; }
  { let mc;  // 7期〜 カウント：「自分のカウント+N（する）」「カウント-N」「カウント+Nできる」「自分のカウントN につき、〜」
    if ((mc = (x || "").match(/^(自分|相手)のカウント([+＋\-－−])(\d+)(する|できる)?$/))) { const st = [{op: "cnt", d: (/[+＋]/.test(mc[2]) ? 1 : -1) * +mc[3], who: mc[1] === "相手" ? "op" : "me"}]; return mc[4] === "できる" ? [{op: "may", what: `${mc[1]}のカウントを${mc[2]}${mc[3]}する`}].concat(st) : st; }
    if ((mc = (x || "").match(/^((?:自分|相手)のカウント(?:が)?\d+(?:以上|以下)?)のとき、(.+)$/))) { const c = parseCond(mc[1]), r = c && sentence(mc[2]); return r && !r.some(t => t.op === "note") ? [{op: "if", c, skip: r.length}].concat(r) : null; }  // 「自分のカウントN以上のとき、〜」
    if ((mc = (x || "").match(/^(自分の(?:[赤紫緑白黄青]\/?)+のミラージュをセットして(?:いる|いれば))(?:とき|なら)?、(.+)$/))) { const c = parseCond(mc[1]), r = c && sentence(mc[2]); return r && !r.some(t => t.op === "note") ? [{op: "if", c, skip: r.length}].concat(r) : null; }  // 「自分の白のミラージュをセットしているとき、〜」
    if ((mc = (x || "").match(/^自分の((?:[赤紫緑白黄青]\/?)+)のミラージュ1つを破棄(?:することで[、▷]|できる。そうしたなら、)(.+)$/))) { const r = sentence(mc[2]); return r && !r.some(t => t.op === "note") ? [{op: "may", what: `${mc[1]}のミラージュ1つを破棄する`}, {op: "mirageDiscard", colors: mc[1].split("/")}, {op: "ifdid"}].concat(r) : null; }  // 部品 mirageDiscard
    if ((mc = (x || "").match(/^自分のカウント(\d+)につき、(.+)$/))) { const r = sentence(mc[2]); return r && !r.some(t => t.op === "note") ? [{op: "count", what: "myCount", per: +mc[1]}].concat(r.map(t => Object.assign({mult: true}, t))) : null; } }
  { const mu = (x || "").match(/^このスピリットの煌臨元カード1枚を、(\d+)コスト支払って召喚できる$/);  // 部品 kouPick/kouBack：煌臨元カード1枚をトラッシュ経由で召喚（払えなければ煌臨元に戻す）
    if (mu) return [{op: "kouPick"}, {op: "may", what: "煌臨元カードを召喚する"}, {op: "summon", tgt: "sel", how: "召喚", fixCost: +mu[1]}, {op: "kouBack"}]; }
  { const mn = (x || "").match(/^このスピリットの煌臨元カード1枚につき、(.+)$/); if (mn) { const r = sentence(mn[1]); return r && !r.some(t => t.op === "note") ? [{op: "count", what: "kouN", per: 1}].concat(r.map(t => Object.assign({mult: true}, t))) : null; } }
  { const mk = (x || "").match(/^このスピリットの煌臨元カード(\d+)枚を破棄(?:することで[、▷]|できる。そうしたなら、)(.+)$/);  // 部品 kouDiscard（煌臨元カードを破棄することで）
    if (mk) { const r = sentence(mk[2]); return r && !r.some(t => t.op === "note") ? [{op: "may", what: `煌臨元カード${mk[1]}枚を破棄する`}, {op: "kouDiscard", n: +mk[1]}, {op: "ifdid"}].concat(r) : null; } }
  const kws = giveKws(x || ""); x = (x || "").replace(/⟦与:[^⟧]+⟧/g, "");
  const r = sentence0(x) || splitRenyo(x) || (SPLIT_ON && /その(?:アルティメット|⟦極⟧スピリット)/.test(x) ? sentence0(x.replace(/その(?:アルティメット|⟦極⟧スピリット)/g, "そのスピリット")) : null);  // 6期：「そのアルティメット」＝出来事のカード（読めないときだけ）
  return kws.length && r ? tagKws(r, kws) : r;
}
// 部品 splitRenyo：「Aし、B」「Aさせ、B」「Aされず、B」など（つなぎの形で2つの効果を並べた文）を「A。B」として読む。両方読めるときだけ（前から順に）
const RENYO = [[/させ$/, ["させる"]], [/され(?:ず|ない)$/, null], [/(?:せ|し)ず$/, null], [/し$/, ["する", "す"]], [/き$/, ["く"]], [/え$/, ["える"]], [/げ$/, ["げる"]], [/ち$/, ["つ"]], [/り$/, ["る"]], [/め$/, ["める"]], [/べ$/, ["べる"]], [/け$/, ["ける"]], [/れ$/, ["れる"]]];
function splitRenyo(x) {
  if (!SPLIT_ON || !x || x.length > 400 || /[“”]/.test(x)) return null;
  let depth = 0;
  for (let i = 0; i < x.length; i++) {
    const ch = x[i]; if ("「『（(［[".includes(ch)) depth++; else if ("」』）)］]".includes(ch)) depth = Math.max(0, depth - 1);
    if (ch !== "、" || depth || i < 4) continue;
    const a = x.slice(0, i), b = x.slice(i + 1); if (!b) continue;
    let cands = [];
    if (/され(?:ず|ない)$/.test(a)) cands = [a.replace(/され(?:ず|ない)$/, "されない")];
    else if (/(?:せ|し)ず$/.test(a)) cands = [a.replace(/(?:せ|し)ず$/, "しない")];
    else for (const [re, ends] of RENYO) if (ends && re.test(a)) { const stem = a.replace(re, ""); cands = ends.map(e => stem + (e === "す" ? "す" : e === "する" ? "する" : e)); if (re.source === "し$") cands = [stem + "する", stem + "す"]; break; }
    if (!cands.length) continue;
    for (const ca of cands) { const ra = sentence0(ca); if (!ra || ra.some(t => t.op === "note")) continue; const rb = sentence(b); if (rb && !rb.some(t => t.op === "note")) return ra.concat(rb); }
  }
  return null;
}
function sentence0(x) {
  let m;
  x = x.replace(/（[^）]*）/g, "").trim();
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットすべて(?:を、?|のLvを、?)Lv(\d+)として扱う$/))) { const f = parseDesc(m[1] + m[2]); return f && [{op: "flag", tgt: "all", who: "me", k: "lvAsAll", v: +m[3], f, dur: "static"}]; }  // 6期 BS25-005
  if (!x) return [];
  // 「このバースト発動時に破壊された、自分のトラッシュにある〜カード1枚を指定する／（コストを支払わずに）召喚する」（部品 burstCardSel。4期〜6期）
  if ((m = x.match(/^このバースト発動時に破壊された、自分のトラッシュ(?:に?ある|の)(.*?)(スピリット|アルティメット)カード1枚を(指定する|召喚する|、?コストを支払わずに召喚する)(?:。ただし、『(?:このスピリットの|このアルティメットの)?召喚時』効果は発揮されない)?$/))) {
    const f = parseDesc(m[1]); if (!f) return null; f.kindIs = m[2] === "スピリット" ? "spirit" : "ultimate";
    const r = [{op: "burstCardSel", f}]; if (m[3] !== "指定する") r.push(Object.assign({op: "summon", tgt: "sel"}, /コストを支払わず/.test(m[3]) ? {free: true} : {}, /ただし/.test(x) ? {noTrig: true} : {})); return r;
  }
  // 「減ったライフ（のコア）1つ／1個につき、〜」：その出来事で減った数（life_lost の n → ctx.evN）を数えて掛ける（6期 BS24-090・BSC19-042）
  if ((m = x.match(/^(?:減ったライフ(?:のコア)?1(?:つ|個)|このバースト発動時に増えた相手のカード1枚)につき、(.+)$/))) { const r = sentence(m[1]); if (!r) return null; if (r.length === 1) return [{op: "count", what: "evN", per: 1}, Object.assign({}, r[0], {mult: true})]; if (r[0].op === "sel" && !r[0].all) return [{op: "count", what: "evN", per: 1}, Object.assign({}, r[0], {nMult: true})].concat(r.slice(1)); return null; }
  // 「召喚された／アタックしたスピリットのBP以下の〜」：出来事のスピリットの BP 以下（f.bpLeEv。6期 BS24-091）
  if ((m = x.match(/^(.*?)(?:召喚された|アタックした|ブロックした)(?:⟦[両極]⟧)?(?:スピリット|アルティメット)のBP以下の(.+)$/))) { const r = sentence(m[1] + m[2]), sl = r && r.find(t => t.op === "sel"); if (sl) { sl.f = Object.assign({}, sl.f, {bpLeEv: true}); return r; } }
  { const rA = sentenceA(x); if (rA) return rA; }  // 5期 実装A（BS19〜BS21）
  { const r7 = sentence7(x); if (r7) return r7; }  // 7期（BS31〜）
  { const r5x = sentence5x(x); if (r5x) return r5x; }
  { const r6u = sentence6u(x); if (r6u) return r6u; }
  { const r6x = sentence6x(x); if (r6x) return r6x; }  // 6期の残り（2026-12-18 v5.64〜）  // 6期 BSC18：【マイユニット】・【歌】  // 5期 2013年の年つき番号の商品（X13・EX13・SJ13・CP13・PX13）
  { const r37 = sentence37(x); if (r37) return r37; }  // 7期 BS37（【アクセル】の弾）
  { const r36 = sentence36(x); if (r36) return r36; }  // 7期 BS36
  // ===== 6期（2026-12-14）
  // 「〜をコスト合計Nまで、（コストを支払わずに）好きなだけ召喚できる」「コスト合計N／BP合計Nまで相手のスピリットを好きなだけ〜する」：1枚/1体の形で読み、選ぶ数を好きなだけ（合計まで）にする
  if ((m = x.match(/^(.+?カード)をコスト合計(\d+)まで、(.*?)好きなだけ(.+)$/)) || (m = x.match(/^(コスト|BP)合計(\d+)まで、?(.+?(?:スピリット|アルティメット))を好きなだけ(.+)$/))) {
    const sumK = m[1] === "BP" ? "bp" : "cost", r = /カード$/.test(m[1]) ? sentence(`${m[1]}1枚を、${m[3]}${m[4]}`) : sentence(`${m[3]}1体を${m[4]}`), i = r ? r.findIndex(t => ["sel", "hsel", "tsel"].includes(t.op)) : -1;
    if (i >= 0 && (sumK === "cost" || r[i].op === "sel")) { r[i] = Object.assign({}, r[i], {n: 99, upto: true, sum: {k: sumK, max: +m[2]}}); return r; }
  }
  if ((m = x.match(/^(W)?Uトリガーがヒットした(?:とき|時)、(.+)$/))) { const r = sentence(m[2]); return r && [{op: "utrig", n: m[1] ? 2 : 1}, {op: "if", c: {t: "uhit", whole: true}, skip: r.length}].concat(r); }  // 【Uトリガー】：めくってヒットしたら、この文から最後まで
  if ((m = x.match(/^クリティカルヒット[:：]ヒットしたカードが(スピリット|マジック)カード\/(スピリット|マジック)カードなら、(.+)$/))) { const K = {スピリット: "spirit", マジック: "magic"}, r = sentence(m[3]); if (r) return [{op: "if", c: {t: "or", a: {t: "uhitCard", type: K[m[1]], f: {}}, b: {t: "uhitCard", type: K[m[2]], f: {}}}, skip: r.length}].concat(r); }  // 6期 BS29-049
  if ((m = x.match(/^クリティカルヒット[:：]ヒットしたカード(?:の|が)(.+?)なら、(.+)$/))) {  // 6期【クリティカルヒット】：ヒットしたカードの条件
    const d = m[1], f = {}, km = d.match(/(スピリット|マジック|ネクサス|ブレイヴ|アルティメット)カード/), cm = d.match(/コスト(?:が)?(\d+)(以下|以上)/), r = sentence(m[2]);
    if (cm) f[cm[2] === "以下" ? "costMax" : "costMin"] = +cm[1];
    if (km && km[1] === "ブレイヴ") f.brave = true; if (km && km[1] === "アルティメット") f.ult = true;
    const rest = d.replace(/(スピリット|マジック|ネクサス|ブレイヴ|アルティメット)カード/, "").replace(/コスト(?:が)?\d+(以下|以上)/, "").replace(/^(が|の)/, "");
    if (r && !rest && (km || cm)) return [{op: "if", c: {t: "uhitCard", type: km ? {スピリット: "spirit", マジック: "magic", ネクサス: "nexus", ブレイヴ: "spirit", アルティメット: "spirit"}[km[1]] : null, f}, skip: r.length}].concat(r);
  }
  if ((m = x.match(/^(?:ダブル|トリプル)ヒット[:：]Uトリガーが(\d+)回(?:以上)?ヒットしたら、(?:さらに、)?(.+)$/))) { const r = sentence(m[2]); return r && [{op: "if", c: {t: "uhit", n: +m[1]}, skip: r.length}].concat(r); }
  if (SPLIT_ON && (m = x.match(/^さらに、(.+)$/))) return sentence(m[1]);  // 6期「さらに、〜」
  if ((m = x.match(/^この効果で(?:破壊|消滅)した(?:⟦[両極]⟧)?スピリット(\d+)体につき、(.+)$/))) { const r = sentence(m[2]); return r && !r.some(t => t.op === "note") ? [{op: "count", what: "selGone", per: +m[1]}].concat(r.map(t => Object.assign({mult: true}, t))) : null; }  // 6期（count selGone）
  if ((m = x.match(/^トラッシュに置いたカードのコスト(\d+)につき、(.+)$/))) { const r = sentence(m[2]); return r && !r.some(t => t.op === "note") ? [{op: "count", what: "uCost", per: +m[1]}].concat(r.map(t => Object.assign({mult: true}, t))) : null; }  // Uトリガーでめくったカードのコスト
  if ((m = x.match(/^ヒットしたUトリガー(\d+)回につき、(.+)$/))) { const r = sentence(m[2]); return r && !r.some(t => t.op === "note") ? [{op: "count", what: "uhit", per: +m[1]}].concat(r.map(t => Object.assign({mult: true}, t))) : null; }  // 【WUトリガー】
  if ((m = x.match(/^相手は可能なら(?:ば)?(?:必ず)?(⟦両⟧)?(?:スピリットで)?ブロックする$/))) return [{op: "flag", tgt: "self", k: "forceBlock", v: {bf: m[1] ? {spu: true} : {}}, dur: "battle"}];  // 部品 forceBlock（このバトルだけ）。bf {}：アルティメットはブロックしなくてよい（cardOk）
  if (/^ただし、⟦極⟧スピリットはブロックしなくてもよい$/.test(x)) return [];  // 上の forceBlock の bf がスピリットだけ
  if (/^この効果は重複しない$/.test(x)) return [];  // 同じ効果を2回発揮しても上乗せしない（推定：このシミュでは手順を1回だけ行うので何もしない）
  if ((m = x.match(/^(?:このバトル中、)?(?:このスピリットが)?相手の(⟦両⟧)?スピリットにブロックされたら、(.+)$/))) { const r = sentence(m[2]); return r && !r.some(t => t.op === "note") ? [{op: "delay", ev: "blocked", tgt: "self", dur: "battle", byF: m[1] ? {spu: true} : {}, steps: r}] : null; }  // 部品 delay blocked
  if ((m = x.match(/^このスピリットのシンボルは([赤紫緑白黄青\/]+)としても扱う$/))) return [{op: "flag", tgt: "self", k: "symColorAs", v: m[1].replace(/\//g, ""), dur: "static"}];  // 6期
  if ((m = x.match(/^このスピリットの色とシンボルは([赤紫緑白黄青\/]+)として(?:も)?扱う$/))) { const v = m[1].replace(/\//g, ""); return [{op: "flag", tgt: "self", k: "colorAs", v, dur: "static"}, {op: "flag", tgt: "self", k: "symColorAs", v, dur: "static"}]; }  // 部品 symColorAs
  if ((m = x.match(/^自分の究極シンボルすべてを([赤紫緑白黄青\/]+)のシンボルとしても扱う$/))) return [{op: "flag", tgt: "rule", who: "me", k: "ultSymAs", v: m[1].replace(/\//g, ""), dur: "static"}];  // 部品 ultSymAs
  if ((m = x.match(/^(.*?)自分の(.*?)⟦極⟧スピリットカードの召喚条件を無視する$/))) { const f = parseDesc(m[1] + m[2] + "⟦極⟧"); return f && [{op: "flag", tgt: "rule", who: "me", k: "ultNoCond", f, dur: "static"}]; }  // 部品 ultNoCond
  if ((m = x.match(/^このターン中、(.+)$/))) { const r = sentence(m[1]); if (r && r.length && r.every(t => t.op === "flag" && t.tgt === "rule")) return r; }  // 決まりの文は、手順として行うとこのターン中の決まりになる（engine.js flag）
  if ((m = x.match(/^相手のデッキの上からカード(\d+)枚を裏向きで(.*?)相手の(.*?)スピリット(?:1体)?の下に置く$/))) { const f = parseDesc(m[2] + m[3]); return f && [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f}, {op: "under", tgt: "sel", n: +m[1]}]; }  // 部品 under
  if (/^下のカードはその(?:⟦[両極]⟧)?スピリットがフィールドを離れる(?:とき|時)破棄する$/.test(x)) return [];  // engine.js leaveField
  if ((m = x.match(/^このスピリットは、(.*?)(?:自分の)?ブレイヴの合体条件を無視して合体できる$/))) { const f = parseDesc(m[1]); return f && [{op: "flag", tgt: "self", k: "fuseAnyCondF", f: Object.assign(f, {brave: true}), dur: "static"}]; }  // 部品 fuseAnyCondF（engine.js fuseBlock）
  if ((m = x.match(/^このスピリット\/スピリットカードをコスト(\d+)として扱う$/))) return [{op: "flag", tgt: "self", k: "costAs", v: +m[1], dur: "static"}, {op: "costmod", set: +m[1]}];  // 7期 BS38-039：場でも手札でもコストN（《封印時》なら parseFace が costmod に sealed の条件を付ける）
  if ((m = x.match(/^このスピリットは回復し、(.+)$/))) { const r = sentence(m[1]); return r && [{op: "act", what: "untap", tgt: "self"}].concat(r); }  // 7期 BS38-025「このスピリットは回復し、このスピリットをBP+5000する」
  if ((m = x.match(/^このブレイヴをコスト(\d+)として扱う$/))) return [{op: "flag", tgt: "self", k: "braveCostAs", v: +m[1], dur: "static"}];  // 部品 braveCostAs（engine.js braveCost）
  if ((m = x.match(/^(このターン中|このバトル中)、このスピリットは破壊されない$/))) return ["noBpDestroy", "noFxDestroy"].map(k => ({op: "flag", tgt: "self", k, dur: m[1] === "このターン中" ? "turn" : "battle"}));
  if ((m = x.match(/^XUトリガーがヒットした(?:とき|時)、(.+)$/))) { const r = sentence(m[1]); return r && [{op: "xuHit", n: r.length}].concat(r); }  // body が XUトリガーの後ろに置く
  if ((m = x.match(/^Uトリガー後、(?:(.+?)なら、)?XUトリガーを行う$/))) { const c = m[1] ? parseCond(m[1]) : null; return (!m[1] || c) && [{op: "xu", c}]; }  // body が前の Uトリガーの後ろに広げる
  if ((m = x.match(/^このスピリットを破壊することで、(.+)$/))) { const r = sentence(m[1]); return r && [{op: "may", what: "このスピリットを破壊する"}, {op: "act", what: "destroy", tgt: "self"}, {op: "ifdid"}].concat(r); }
  if ((m = x.match(/^このスピリットは、?相手の((?:⟦[両極]⟧)?スピリット|ネクサス|マジック|ブレイヴ)((?:\/(?:スピリット|ネクサス|マジック|ブレイヴ))*)の効果を受けない$/))) {  // 6期：種類で弾く【装甲】（全色）
    const ks = [m[1]].concat(m[2].split("/").filter(Boolean)).flatMap(k => k === "⟦両⟧スピリット" ? ["spirit", "ultimate"] : k === "⟦極⟧スピリット" ? ["ultimate"] : [{スピリット: "spirit", ネクサス: "nexus", マジック: "magic", ブレイヴ: "brave"}[k]]);
    return [{op: "flag", tgt: "self", k: "armor", v: "赤紫緑白黄青", kinds: ks, dur: "static"}]; }
  if ((m = x.match(/^(?:(回復|疲労)状態の)?このスピリットは、?相手の((?:スピリット|ネクサス|マジック|ブレイヴ|アルティメット)(?:\/(?:スピリット|ネクサス|マジック|ブレイヴ|アルティメット))*)の効果(?:で|では|によって)破壊されない$/))) { const KD = {スピリット: "spirit", ネクサス: "nexus", マジック: "magic", ブレイヴ: "spirit", アルティメット: "ultimate"}; const f = {op: "flag", tgt: "self", k: "noFxDestroy", opOnly: true, kinds: m[2].split("/").map(k => KD[k]), dur: "static"}; return m[1] ? [{op: "if", c: {t: "self_state", up: m[1] === "回復"}, skip: 1}, f] : [f]; }  // 部品 noFxDestroy kinds（6期 BS25-038）
  if (/^このスピリットは、?相手の効果(?:で|では|によって)破壊されない$/.test(x)) return [{op: "flag", tgt: "self", k: "noFxDestroy", opOnly: true, dur: "static"}];  // 部品 noFxDestroy
  if (/^このスピリットは、?効果(?:で|では|によって)破壊されない$/.test(x)) return [{op: "flag", tgt: "self", k: "noFxDestroy", dur: "static"}];  // 7期：自分の効果でも破壊されない（opOnly なし）
  // ===== 5期 区切り3（2026-12-14）：「〇〇の自分のスピリットすべては…」など、主語（持ち主）が文の中に入っている常時効果
  if ((m = x.match(/^(このターン中、)?([^、]*?)スピリット(?:すべて)?は、?アタックできない$/)) && !/^(?:このスピリット|それ)/.test(m[2])) {  // 部品 noAttack（常時／このターン中）：コストN以下のスピリットはアタックできない
    const w = splitWho(m[2]), f = w && parseDesc(w.desc);
    if (f && (Object.keys(f).length || w.who !== "both")) return m[1] ? [{op: "turnRule", r: {k: "noAttack", tgt: "all", who: w.who, f}, text: x}] : [{op: "flag", tgt: "all", who: w.who, k: "noAttack", f, dur: "static"}]; }
  if ((m = x.match(/^(.*?)(自分の|相手の|お互いの)(.*?)スピリットすべては、(相手の)?効果では疲労しない$/)) && (m[1] || m[3] || true)) { const f = parseDesc(m[1] + m[3]); if (f) return [{op: "flag", tgt: "rule", who: {"相手の": "op", "自分の": "me", "お互いの": "both"}[m[2]], k: "noFxTap", byOp: !!m[4], f, dur: "static"}]; }  // 部品 noFxTap（f つき）
  if ((m = x.match(/^(.*?)(自分の|相手の|お互いの)(.*?)スピリットすべては、相手の(?:スピリット|マジック|ネクサス)(?:\/(?:スピリット|マジック|ネクサス))*の効果では、?フィールドから手札\/デッキに戻らない$/)) || (m = x.match(/^(.*?)(自分の|相手の|お互いの)(.*?)スピリットすべては、相手のマジックの効果では、?フィールドから手札\/デッキに戻らない$/))) { const f = parseDesc(m[1] + m[3]), mg = /相手のマジックの効果では/.test(x) ? "M" : ""; if (f) return [{op: "flag", tgt: "all", who: {"相手の": "op", "自分の": "me", "お互いの": "both"}[m[2]], k: "noOpBounce" + mg, f, dur: "static"}, {op: "flag", tgt: "all", who: {"相手の": "op", "自分の": "me", "お互いの": "both"}[m[2]], k: "noOpDeck" + mg, f, dur: "static"}]; }  // 「相手のマジックの効果では」だけは noOpBounceM・noOpDeckM（マジックの効果だけ止める。5期デバッグ）  // 部品 noOpBounce・noOpDeck（f つき・常時）
  if ((m = x.match(/^(.*?)スピリットすべては合体できない$/)) && !/^(?:このスピリット|それ)/.test(m[1])) { const w = splitWho(m[1]), f = parseDesc(w.desc); if (f) return [{op: "flag", tgt: "all", who: w.who, k: "noFuse", f, dur: "static"}]; }  // 部品 noFuse（5期以降）
  if ((m = x.match(/^(お互い|相手)は?、?([赤紫緑白黄青](?:\/[赤紫緑白黄青])*)のマジックカードを使用できない$/))) return [{op: "flag", tgt: "rule", who: m[1] === "相手" ? "op" : "both", k: "magicRule", v: {colors: m[2].replace(/\//g, "")}, dur: "static"}];  // 部品 magicRule colors（5期）
  if (/^相手は、?トラッシュ(?:から|の|にある)カードを(?:手札に戻せない|手札に加えられない)$/.test(x)) return [{op: "flag", tgt: "rule", who: "op", k: "noTrashToHand", dur: "static"}];
  if (/^お互い、このスピリットのコアは取り除くことができない$/.test(x)) return [{op: "flag", tgt: "self", k: "coreLock", dur: "static"}];  // 部品 coreLock（お互いの効果でも）
  if ((m = x.match(/^相手は、(.*?)自分の(.*?)スピリットすべてのコアを取り除くことができない$/))) { const f = parseDesc(m[1] + m[2]); return f && [{op: "flag", tgt: "all", who: "me", k: "noOpCoreMove", f, dur: "static"}]; }  // 部品 noOpCoreMove（すべて。6期 BS26-018・BS27-038）
  if (/^相手は、このスピリットのコアを取り除くことができない$/.test(x)) return [{op: "flag", tgt: "self", k: "noOpCoreMove", dur: "static"}];
  if ((m = x.match(/^(.*?)(自分の|相手の)(.*?)スピリットすべては、相手によってコアをリザーブに置かれない$/))) { const f = parseDesc(m[1] + m[3]); if (f) return [{op: "flag", tgt: "all", who: m[2] === "自分の" ? "me" : "op", k: "noOpCoreRsv", f, dur: "static"}]; }  // 相手の効果でコアをリザーブへ置かれない（トラッシュ・ボイドへは置かれる。2026-12-15 ユーザー判断）
  if ((m = x.match(/^(自分の[^、。]*?(?:スピリット|ネクサス)\d+(?:体|つ))を(疲労させる|破壊する)ことで[、▷](.+)$/))) { const r = sentence(m[3]), c = sentence(`${m[1]}を${m[2]}`); if (r && c && !r.some(t => t.op === "note") && !c.some(t => t.op === "note")) return [{op: "may", what: `${m[1]}を${m[2]}`}].concat(c, [{op: "ifdid"}], r); }  // 部品：コスト「〜を疲労させる／破壊する」ことで（5期）
  if ((m = x.match(/^この効果で(スピリット|ネクサス|マジック)カードを破棄した(?:とき|時)、(.+)$/))) { const r = sentence(m[2]); if (r && !r.some(t => t.op === "note")) return [{op: "if", c: {t: "sel_kind", kind: {スピリット: "spirit", ネクサス: "nexus", マジック: "magic"}[m[1]]}, skip: r.length}].concat(r); }  // 「この効果で〜カードを破棄した時」（直前に選んだ／破棄したカードの種類）
  if (/^このスピリットは、?ターンに1回まで、自分のネクサス1つを疲労させることで回復できる$/.test(x)) return [{op: "if", c: {t: "uses_lt", key: "ネクサス回復", n: 1}, skip: 5}, {op: "sel", who: "me", type: "nexus", n: 1, upto: true, chooser: "me", f: {state: "up"}, sub: "ネクサス回復"}, {op: "act", what: "tap", tgt: "sel"}, {op: "if", c: {t: "did"}, skip: 2}, {op: "act", what: "untap", tgt: "self"}, {op: "useMark", key: "ネクサス回復"}];  // 【強襲：1】と同じ（5期の連鎖の効果）。ifdid は能力の終わりまで飛ぶので、後ろの【連鎖】が消えないよう if did で2手順だけ飛ばす（5期デバッグ P13-14）
  // ===== 5期（2026-12-14）
  if ((m = x.match(/^このブレイヴカードは、?(\d+)コスト以上支払わなければ召喚できない$/))) return [{op: "flag", tgt: "self", k: "minPay", v: +m[1], dur: "static"}];  // 部品 minPay（5期）
  if ((m = x.match(/^相手のスピリット(\d+)体のコア(\d+)個(ずつ)?を相手のリザーブに置く$/))) return [{op: "sel", who: "op", type: "spirit", n: +m[1], upto: false, chooser: "me", f: {}}, {op: "rmcore", tgt: "sel", n: +m[2], to: "reserve"}];  // 5期
  if (/^このマジックカードは手札に戻る$/.test(x)) return [{op: "magicback"}];  // 5期（効果の途中で戻る）
  if (/^この効果が無効になった(?:とき|時)、?破棄される$/.test(x)) return [];  // 常駐マジックの終わり方の一つ（無効にする効果は無いので、何もしない）
  if ((m = x.match(/^このマジックカードは、(.+?)まで自分のフィールドに置いておき、その間、効果を発揮し続ける$/))) { const c = m[1].replace(/相手の効果によって/, "相手の効果で").replace(/される$/, "された").replace(/減る$/, "減った"), ev = parseEvent(c); return ev && [{op: "stayMagic", until: ev, text: "このマジックカードは、" + m[1] + "まで自分のフィールドに置いておき、その間、効果を発揮し続ける"}]; }  // 部品 stayMagic（5期：常駐マジック）
  if (/^お互い、スピリットすべては、効果(?:によって|では)疲労せず、フィールドから手札\/デッキに戻らない$/.test(x)) return [{op: "flag", tgt: "rule", who: "both", k: "noFxTap", dur: "static"}, {op: "flag", tgt: "rule", who: "both", k: "noBounceField", deck: true, dur: "static"}];
  if ((m = x.match(/^(?:(お互い|自分|相手)の)?(.*?)スピリットすべては、(相手の)?効果では疲労しない$/))) { const f = parseDesc(m[2]); return f && [{op: "flag", tgt: "rule", who: m[1] ? WHO[m[1]] : "both", k: "noFxTap", byOp: !!m[3], f, dur: "static"}]; }
  if (/^お互い、コアステップ以外でボイドからコアを増やせず、デッキを破棄することができない$/.test(x)) return [{op: "flag", tgt: "rule", who: "both", k: "noVoidCore", dur: "static"}, {op: "flag", tgt: "rule", who: "both", k: "noMill", dur: "static"}];
  if (/^お互い、デッキを破棄できず、効果でスピリットを回復できない$/.test(x)) return [{op: "flag", tgt: "rule", who: "both", k: "noMill", dur: "static"}, {op: "flag", tgt: "rule", who: "both", k: "noFxUntap", kinds: ["spirit", "nexus", "magic", "brave"], dur: "static"}];
  if ((m = x.match(/^ボイドからコア(\d+)個(?:ずつ)?を(.*?)自分の(.*?)スピリット(すべて|1体|)に置く$/)) && (m[2] || m[3] || m[4])) { const f = parseDesc(m[2] + m[3]); return f && [Object.assign({op: "sel", who: "me", type: "spirit", n: 1, upto: false, chooser: "me", f}, m[4] === "すべて" ? {all: true} : {}), {op: "addcore", from: "void", n: +m[1], to: "sel"}]; }  // 5期：ボイドからコアを、条件つきの自分のスピリットへ
  if ((m = x.match(/^ボイドからコア(\d+)個を(?:そのスピリット|アタックしたスピリット)に置く$/))) return [{op: "selev"}, {op: "addcore", from: "void", n: +m[1], to: "sel"}];
  if (/^(?:その後、)?残り(?:のカード)?は好きな順番でデッキの上に戻す$|^(?:その後、)?残った(?:カード)?は好きな順番でデッキの上に戻す$/.test(x)) return [{op: "rest", to: "deck_top"}];  // 5期
  if ((m = x.match(/^その中の(.*?)(スピリット|ブレイヴ)カード(\/(?:スピリット|ブレイヴ)カード)?(すべて|1枚|好きなだけ)を手札に加える$/))) { const f = m[1] ? parseDesc(m[1]) : {}; return f && [{op: "pick", f: m[3] ? Object.assign({braveOk: true}, f) : m[2] === "ブレイヴ" ? Object.assign({brave: true}, f) : f, type: "spirit", n: m[4] === "1枚" ? 1 : 99, upto: m[4] !== "1枚", to: "hand"}]; }  // ブレイヴカードは kind spirit・brave（ブレイヴカードだけなら f.brave。6期 BS30-067）  // 5期：オープンした中の【強化】などを手札に
  if (/^このバトルが終了した(?:とき|時)、アタックステップを終了する$/.test(x)) return [{op: "turnRule", r: {k: "attackEnd"}, text: "アタックステップを終える"}];
  if (/^この効果は重複しない$/.test(x)) return [];  // 推定：同じ効果が重なって増えない（重ねがけは起きない前提で、何もしない）
  if (/^自分の手札は相手の(?:スピリット\/ネクサス\/マジックの|スピリットの|スピリット\/マジックの)?効果を受けない$/.test(x)) return [{op: "flag", tgt: "rule", who: "me", k: "handImmune", dur: "static"}];  // 5期（既存の handImmune）
  if (/^(?:相手|お互い)の?スピリットすべては回復できない$/.test(x)) return [{op: "flag", tgt: "rule", who: /^相手/.test(x) ? "op" : "both", k: "noFxUntap", kinds: ["spirit", "nexus", "magic", "brave"], dur: "static"}];  // 推定：効果による回復を止める
  if (/^お互い、ボイドからコアを増やすことができない$/.test(x)) return [{op: "flag", tgt: "rule", who: "both", k: "noVoidCore", dur: "static"}];
  if ((m = x.match(/^(コスト[\d\/]+の)?(相手|自分)のスピリットは(アタック|ブロック)できない$/))) { const f = m[1] ? parseDesc(m[1]) : {}; return f && [{op: "flag", tgt: "all", who: WHO[m[2]], k: m[3] === "アタック" ? "noAttack" : "noBlock", f, dur: "static"}]; }  // 5期：コスト指定の禁止
  if ((m = x.match(/^(コスト[\d\/]+の)スピリットすべては(アタック\/ブロック|アタック|ブロック)できない$/))) { const f = parseDesc(m[1]); return f && (m[2] === "アタック/ブロック" ? ["noAttack", "noBlock"] : [m[2] === "アタック" ? "noAttack" : "noBlock"]).map(k => ({op: "flag", tgt: "all", who: "any", k, f, dur: "static"})); }
  // 7期 BS40〜 煌臨の追加ルール（engine.js kourinOpts・actKourin が場のこのカードの印を見る）
  if ((m = x.match(/^(?:自分が|このスピリットに)《煌臨》で(.*?)カードを重ねるとき、このスピリットをコスト(\d+)にできる$/)) || (m = x.match(/^自分が(.*?)(?:スピリット)?カードを《煌臨》するとき、このスピリットをコスト(\d+)にできる$/))) { const f = m[1] ? parseDesc(m[1].replace(/(スピリット)$/, "")) : {}; return f && [{op: "flag", tgt: "self", k: "kourinCostAs", v: +m[2], f, dur: "static"}]; }  // 煌臨元になるとき、条件の「コストN以上」をこのコストで見る
  if ((m = x.match(/^このスピリットは(効果で破壊されず)?、?(?:(.+?)カードの)?煌臨元になるとき、?条件を無視できる$/))) { const f = m[2] ? parseDesc(m[2]) : {}; const r = m[1] ? sentence("このスピリットは効果で破壊されない") : []; return f && r && r.concat([{op: "flag", tgt: "self", k: "kourinIgnore", f, dur: "static"}]); }  // 煌臨元になるとき《煌臨：》の条件を見ない（f：重ねるカードの絞り）
  if (/^このスピリットに《煌臨》でカードを重ねるとき、自分のソウルコアをトラッシュに置くかわりに、自分のライフに置ける$/.test(x)) return [{op: "flag", tgt: "self", k: "kourinSoulLife", dur: "static"}];  // 煌臨のコストのソウルコアをライフに置く
  if (/^スピリット状態のこのブレイヴには《煌臨》できる$/.test(x)) return [{op: "flag", tgt: "self", k: "kourinBraveOk", dur: "static"}];  // 7期 BS42【装填】
  if (/^このブレイヴに《煌臨》した時、この煌臨元カードは、そのスピリットに合体できる$/.test(x)) return [{op: "flag", tgt: "self", k: "kourinBraveFuse", dur: "static"}];
  if ((m = x.match(/^合体条件[:：](.+)$/))) { const f = parseDesc(m[1].replace(/以上$/, "以上の").replace(/以下$/, "以下の")); return f && [{op: "flag", tgt: "self", k: "fuseCondInline", f, dur: "static"}]; }  // 7期 BS42：本文の終わりの「合体条件：コスト4以上」
  // 7期 BS38 の言い回し
  if ((m = x.match(/^このスピリットは、?(相手の)?効果では?疲労しない$/))) return [{op: "flag", tgt: "self", k: "noFxTapSelf", byOp: !!m[1], dur: "static"}];  // 部品 noFxTapSelf（engine.js の疲労させる処理）
  if (/^自分の手札にあるカードがバースト条件を満たした時、そのバーストを手札から発動できる$/.test(x)) return [{op: "flag", tgt: "rule", who: "me", k: "burstFromHand", v: "赤紫緑白黄青", dur: "static"}];  // BS38-X06：色を問わない【Uハンド】
  if ((m = x.match(/^(?:このスピリット|このスピリット\/スピリットカード)は系統[:：]「([^」]+)」を得る$/))) return [{op: "flag", tgt: "self", k: "famAs", v: m[1], dur: "static"}];
  if ((m = x.match(/^このスピリットをBP([+＋]\d+)し、系統[:：]「([^」]+)」を得る$/))) { const r = sentence(`このスピリットをBP${m[1]}する`); return r && r.concat([{op: "flag", tgt: "self", k: "famAs", v: m[2], dur: r[0].dur || "static"}]); }
  if ((m = x.match(/^(このターン中、)?(.*?)自分の(.*?)(⟦両⟧スピリット|合体スピリット|スピリット)すべてを、?その(?:⟦両⟧スピリット|合体スピリット|スピリット)が持つ最高Lvとして扱う$/))) { const f = parseDesc(m[2] + m[3] + (m[4] === "合体スピリット" ? "合体している" : "")); if (f) { if (m[4] === "⟦両⟧スピリット") f.spu = true; return m[1] ? [{op: "sel", who: "me", type: "spirit", all: true, f}, {op: "flag", tgt: "sel", k: "lvAs", v: "max", dur: "turn"}] : [{op: "flag", tgt: "all", who: "me", k: "lvAsAll", v: "max", f, dur: "static"}]; } }  // BS38-058・BS38-065・BS38-RV019（常時は lvAsAll）
  if (/^自分のトラッシュ(?:にある|の)ソウルコアをこのスピリットに置ける$/.test(x)) return [{op: "may", what: "トラッシュのソウルコアをこのスピリットに置く"}, {op: "soulmove", from: "trash"}];  // BS38-049（soulmove の既定：このスピリットへ）
  if (/^この効果で破壊した(?:⟦両⟧)?スピリット(?:すべて)?の(?:『破壊時』)?効果は発揮されない$/.test(x)) return [{op: "destroyNoTrig"}];  // body が前の破壊に noTrig を付ける
  if (/^この効果で《神託》は発揮されない$/.test(x)) return [{op: "oracleNo"}];  // body が前の召喚に noOracle を付ける（engine summon）
  if (/^この効果はターンに1回しか使えない$/.test(x)) return [];  // parseFace が ab.once を付ける
  if ((m = x.match(/^(\d+)枚ドローした後、(?:自分の)?手札(\d+)枚を破棄する$/))) return [{op: "draw", n: +m[1]}, {op: "hsel", f: {}, type: null, n: +m[2], upto: false}, {op: "act", what: "discard", tgt: "sel"}];  // 7期 BS52
  if (/^残(?:ったカード|り)は手札に加える$/.test(x)) return [{op: "rest", to: "hand"}];
  if (/^残(?:ったカード|り)は(?:好きな順番で)?デッキの上か下(?:だけ)?に戻す$/.test(x)) return [{op: "rest"}];  // デッキの上か下：シミュでは下に戻す（上を選べない。推定の簡略化）
  if ((m = x.match(/^このスピリットは、?相手(?:の効果|によって)で?コア(?:を)?(\d+)個以下にならない$/)) || (m = x.match(/^このスピリットは、?相手の効果でコア(?:を)?(\d+)個以下にされない$/))) return [{op: "flag", tgt: "self", k: "coreFloorN", v: +m[1] + 1, dur: "static"}];  // 部品 coreFloorN（相手の効果では v 個より少なくならない）
  if (/^このスピリットは、?相手の効果でフィールドを離れるとき、疲労状態でフィールドに残る$/.test(x)) return [{op: "flag", tgt: "self", k: "stayOnLeave", opOnly: true, tapped: true, dur: "static"}];  // 部品 stayOnLeave
  // 7期 転醒：「このスピリット/ネクサスを裏返せる（置かれているコアすべてはリザーブ/ボイドに置かれる）」・「このとき、自分のフィールド/リザーブのコアN個を、この転醒後スピリットに置ける」
  if ((m = x.match(/^この(?:スピリット|ネクサス|ブレイヴ)を裏返せる(?:[（(]置かれているコアすべては(リザーブ|ボイド)に置かれる[)）])?$/))) return [{op: "may", what: "裏返す（転醒）"}, {op: "tenkai", cntMax: null, cores: m[1] === "リザーブ" ? "reserve" : m[1] === "ボイド" ? "void" : undefined}];
  if ((m = x.match(/^このとき、自分の(?:フィールド\/)?リザーブ(?:\/フィールド)?のコア(\d+)個を、?この転醒後スピリットに置ける$/))) return [{op: "ifdid"}, {op: "may", what: `リザーブのコア${m[1]}個をこの転醒後スピリットに置く`}, {op: "movecore", n: +m[1], from: "reserve", tgt: "self"}];
  if ((m = x.match(/^このスピリット(?:と、?自分の((?:\[[^\]]+\]\/?)+))?は、?疲労せずにブロックできる$/))) { const r = [{op: "flag", tgt: "self", k: "noTapBlock", dur: "static"}]; if (m[1]) r.push({op: "flag", tgt: "all", who: "me", k: "noTapBlock", f: {names: m[1].match(/\[([^\]]+)\]/g).map(z => z.slice(1, -1))}, dur: "static"}); return r; }  // 7期 BS38-026
  if ((m = x.match(/^ボイドからコア(\d+)個ずつを、?このスピリットと自分の(.*?)(⟦極⟧スピリット|⟦両⟧スピリット|スピリット)(\d+)体に置く$/))) { const f = parseDesc(m[2]); if (f) { if (m[3] === "⟦極⟧スピリット") f.ult = true; if (m[3] === "⟦両⟧スピリット") f.spu = true; f.notSelf = true; return [{op: "addcore", from: "void", n: +m[1], to: "self"}, {op: "sel", who: "me", type: "spirit", n: +m[4], upto: false, chooser: "me", f}, {op: "addcore", from: "void", n: +m[1], to: "sel"}]; } }  // 7期 BS38-021
  if ((m = x.match(/^このスピリットと、?自分の(.*?)(⟦極⟧スピリット|⟦両⟧スピリット|スピリット)すべては、?相手(?:の効果|によって)で?コア(\d+)個以下にならない$/))) { const f = parseDesc(m[1]); if (f) { if (m[2] === "⟦極⟧スピリット") f.ult = true; if (m[2] === "⟦両⟧スピリット") f.spu = true; return [{op: "flag", tgt: "self", k: "coreFloorN", v: +m[3] + 1, dur: "static"}, {op: "flag", tgt: "all", who: "me", k: "coreFloorN", v: +m[3] + 1, f, dur: "static"}]; } }  // 7期 BS38-021
  if ((m = x.match(/^このスピリットはBP([+＋]\d+)され、(.+)$/))) { const a = sentence(`このスピリットをBP${m[1]}する`), b = sentence("このスピリットは" + m[2]); if (a && b) return a.concat(b); }  // 7期 BS38-024「このスピリットはBP+5000され、相手の効果で破壊されない」
  if (/^この効果はゲーム中に1回しか使えない$/.test(x)) return [];  // 7期：能力の once gameName で数える（parseFace）
  if (/^(?:この効果で)?BP0になったとき破壊する$/.test(x)) return [{op: "selBp0"}, {op: "act", what: "destroy", tgt: "sel"}];  // 7期 BS48-051「この効果でBP0になったとき破壊する」
  if ((m = x.match(/^この効果でBP0になった(⟦[両極]⟧)?スピリット(?:すべて)?を破壊する$/))) return [{op: "selBp0", ult: m[1] === "⟦極⟧"}, {op: "act", what: "destroy", tgt: "sel"}];  // 6期
  if ((m = x.match(/^BP0になったスピリットすべてを(破壊する|疲労させる)$/))) return [{op: "selev"}, m[1] === "破壊する" ? {op: "act", what: "destroy", tgt: "sel"} : {op: "act", what: "tap", tgt: "sel"}];  // BP0 の出来事の相手（5期）
  if ((m = x.match(/^自分の手札にあるこのスピリットと合体可能な(.*?)ブレイヴカード(\d+)枚(?:まで)?を、コストを支払わずに(?:召喚できる|召喚する)$/))) { const f = parseDesc(m[1]) || {}; return [{op: "hsel", f: Object.assign({brave: true}, f), type: "spirit", n: +m[2], upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true, fuse: "self"}]; }  // 【抜刀】：手札の合体できるブレイヴを直接合体（5期）
  if ((m = x.match(/^自分の手札にある(系統：.*?)(?:スピリット|ブレイヴ)カード(?:\/.*?)?を、コストを支払わずに好きなだけ召喚する$/))) { const fam = [...x.matchAll(/「([^」]+)」/g)].map(y => y[1]); return [{op: "hsel", f: {fam}, type: "spirit", n: 99, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true}]; }  // 手札から好きなだけ（5期）
  if ((m = x.match(/^この効果で(?:そのスピリット|相手のスピリット)(?:上)?のコアが0個になった(?:とき|時)、(.+)$/))) { const r = sentence(m[1]); return r && (r.some(t => t.op === "magicback") ? [{op: "count", what: "vanishedNow", per: 1}, {op: "if", c: {t: "mult", min: 1}, skip: r.length}].concat(r) : [{op: "count", what: "vanishedNow", per: 1}].concat(r.map(t => Object.assign({mult: true}, t)))); }
  if ((m = x.match(/^自分のトラッシュ(?:の|にある)ブレイヴカードか、(.+?)スピリットカード(\d+)枚を(指定する|手札に戻す)$/))) { const r = sentence(`自分のトラッシュの${m[1]}スピリットカード${m[2]}枚を${m[3]}`); if (r && r[0] && r[0].op === "tsel") { r[0] = Object.assign({}, r[0], {f: {anyOf: [{brave: true}, r[0].f]}}); return r; } }  // 7期 BS35-015：ブレイヴカードか（条件の）スピリットカード
  if ((m = x.match(/^(このターン中|このバトル中)、(.*?)自分の(.*?)スピリットすべては、?ブロックされない$/))) { const f = parseDesc(m[2] + m[3]); return f && [{op: "sel", who: "me", type: "spirit", all: true, f}, {op: "flag", tgt: "sel", k: "unblockable", dur: m[1] === "このターン中" ? "turn" : "battle"}]; }  // 7期 BS35-041
  if ((m = x.match(/^(?:その(?:⟦両⟧)?スピリット|それ)は、?このステップの最初に可能ならアタックする$/))) return [{op: "flag", tgt: "sel", k: "mustAttack", dur: "turn"}];  // 7期 BS35-035・036（「最初に」の順番は見ない）
  if ((m = x.match(/^(?:さらに、)?(?:(このターン中|このバトル中)、)?(?:(?:それ|そのスピリット)に)?([赤紫緑白黄青])のシンボル1つを追加する$/)) && (m[1] || /^さらに、|^(?:それ|その)/.test(x))) return [{op: "flag", tgt: "sel", k: "sym", v: m[2], dur: m[1] === "このバトル中" ? "battle" : "turn"}];  // 7期 BS35-067「さらに、赤のシンボル1つを追加する」（直前に指定したスピリット・このターン中）
  if (/^この効果で疲労した(?:⟦両⟧)?スピリット(?:すべて)?は、?ゲーム中回復できない$/.test(x)) return [{op: "flag", tgt: "sel", k: "noUntapT", dur: "game"}];  // 7期 BS35-XX01（fx の dur game はフィールドを離れるまで）
  if ((m = x.match(/^(自分|相手)のトラッシュにある(.*?)(スピリット|ネクサス|マジック|ブレイヴ)?カード(\d+)枚につき、(.+)$/))) { const f = parseDesc(m[2]), r = f && sentence(m[5]); if (r && r.length && !r.some(t => t.op === "note")) return [{op: "count", what: "trashN", who: m[1] === "相手" ? "op" : "me", type: m[3] ? {スピリット: "spirit", ネクサス: "nexus", マジック: "magic", ブレイヴ: "spirit"}[m[3]] : null, f: m[3] === "ブレイヴ" ? Object.assign({brave: true}, f) : f, per: +m[4]}].concat(r.map(t => Object.assign({mult: true}, t))); }  // 7期 BS35-020
  if ((m = x.match(/^ブロックされたバトルの終了時、(.+)$/))) { const r = sentence(m[1]); return r && !r.some(t => t.op === "note") && [{op: "delay", ev: "battle_end", tgt: "self", dur: "battle", steps: [{op: "if", c: {t: "self_blocked"}, skip: r.length}].concat(r)}]; }  // 7期 BS35-009
  if ((m = x.match(/^バトル終了時、(.+)$/))) { const r = sentence(m[1]); return r && [{op: "delay", ev: "battle_end", tgt: "self", dur: "battle", steps: r}]; }
  if ((m = x.match(/^(このターン中|このバトル中)、このスピリットは、?(.*?)相手のスピリットからブロックされない$/))) { const by = parseDesc(m[2]); return by && [{op: "flag", tgt: "self", k: "unblockBy", by, dur: m[1] === "このバトル中" ? "battle" : "turn"}]; }
  if ((m = x.match(/^自分のスピリットのコア(\d+)個までを自分のリザーブに置ける$/))) return [{op: "sel", who: "me", type: "spirit", n: 1, upto: true, chooser: "me", f: {}}, {op: "num", from: "sel", max: +m[1]}, {op: "rmcore", tgt: "sel", n: "num", to: "reserve"}];
  if (/^このスピリットは最高Lvとして扱う$/.test(x)) return [{op: "flag", tgt: "self", k: "lvAs", v: "max", dur: "turn"}];
  if (/^自分のターンの最初のアタックのとき、このスピリットを回復させる$/.test(x)) return [{op: "if", c: {t: "first_atk"}, skip: 1}, {op: "act", what: "untap", tgt: "self"}];
  if ((m = x.match(/^ターンに1回、(.+ことで▷.+)$/))) { const r = sentence(m[1]); if (!r) return null; const key = "t1:" + m[1].slice(0, 30); return [{op: "if", c: {t: "uses_lt", key, n: 1}, skip: r.length + 1}].concat(r, [{op: "useMark", key}]); }
  if ((m = x.match(/^ターンに1回、(.+)$/))) { const r = sentence(m[1]); if (!r) return null; const key = "t1:" + m[1].slice(0, 30); return [{op: "if", c: {t: "uses_lt", key, n: 1}, skip: r.length + 1}].concat(r, [{op: "useMark", key}]); }
  if ((m = x.match(/^(相手|お互い)は([赤紫緑白黄青](?:\/[赤紫緑白黄青])*)のバーストを発動できない$/))) return [{op: "flag", tgt: "rule", who: m[1] === "相手" ? "op" : "both", k: "noBurstColor", v: m[2].replace(/\//g, ""), dur: "static", text: `${m[1]}は${m[2]}のバーストを発動できない`}];
  if ((m = x.match(/^相手は、(.+?)以外のバーストを発動できない$/))) { const f = parseDesc(m[1] + "以外の"); if (f) return [{op: "flag", tgt: "rule", who: "op", k: "noBurst", f, dur: "static", text: `相手は${m[1]}以外のバーストを発動できない`}]; }  // 7期 BS35-066
  if ((m = x.match(/^相手は、手札にある(.+?)以外のマジックカードを使用できない$/))) { const f = parseDesc(m[1] + "以外の"); if (f) return [{op: "flag", tgt: "rule", who: "op", k: "magicBanTurn", f, dur: "static"}]; }  // 7期 BS35-065
  if ((m = x.match(/^(相手|お互い)はバーストを発動できない$/))) return [{op: "flag", tgt: "rule", who: m[1] === "相手" ? "op" : "both", k: "noBurst", dur: "static", text: `${m[1]}はバーストを発動できない`}];
  if (/^このスピリットは疲労状態でブロックできる$/.test(x)) return [{op: "flag", tgt: "self", k: "blockTapped", dur: "static"}];
  if ((m = x.match(/^ボイドからコア(\d+)個を自分のネクサスに置く$/))) return [{op: "sel", who: "me", type: "nexus", n: 1, upto: false, chooser: "me", f: {}}, {op: "addcore", from: "void", n: +m[1], to: "sel"}];
  // 「（このターン中、）〜した時、Y」：期間のない誘発・マジックの中の出来事は、このターン中の誘発として積む（5期。出来事は parseEvent が読めるものだけ）
  if ((m = x.match(/^(?:(このターン中|このバトル中)、)?([^、。]+?(?:た|だ))(?:時|とき)、(.+)$/)) && !/^(それ|このスピリット)が(BP比べ|相手のライフを減らし)/.test(m[2]) && !/なら$/.test(m[2])) {
    const ev = parseEvent(m[2]), r = ev && sentence(m[3]);
    if (ev && r && ev.ev !== "summon_trig_done") return [{op: "turnTrig", ev, text: x, steps: r}];
  }
  if (/^このターン中、指定された相手の(?:⟦[両極]⟧)?スピリット(?:すべて)?はブロックできない$/.test(x)) return [{op: "flag", tgt: "sel", k: "noBlock", dur: "turn"}];  // 6期 BSC18-031
  if (/^相手の手札すべてを破棄する$/.test(x)) return [{op: "handall", to: "trash", who: "op"}];  // 6期 BS30-083
  if ((m = x.match(/^このターン中、(.*?)(自分|相手)のスピリットすべては、?(アタック\/ブロック|アタック|ブロック)できない$/))) { const f = parseDesc(m[1]); return f && ({"アタック/ブロック": ["noAttack", "noBlock"], アタック: ["noAttack"], ブロック: ["noBlock"]})[m[3]].map(k => ({op: "turnRule", r: {k, tgt: "all", who: WHO[m[2]], f}, text: "このターン中、" + m[1] + m[2] + "のスピリットすべては" + m[3] + "できない"})); }
  if ((m = x.match(/^(?:このターン中、)?(.*?)自分のスピリット1体(?:を|の)(?:そのスピリットが持つ)?最高Lvとして扱う$/))) { const f = parseDesc(m[1]); return f && [SEL1("me", "spirit", f), {op: "flag", tgt: "sel", k: "lvAs", v: "max", dur: "turn"}]; }
  if ((m = x.match(/^このターン中、自分のスピリット1体のLvを2つまで上のものとして扱う$/))) return [SEL1("me", "spirit"), {op: "flag", tgt: "sel", k: "lvAs", v: "up2", dur: "turn"}];
  if ((m = x.match(/^そのスピリットのLvを1つ上のものとして扱う$/))) return [{op: "selev", keep: true}, {op: "flag", tgt: "sel", k: "lvAs", v: "up", dur: "turn"}];
  if ((m = x.match(/^このスピリットのLvを1つ上のものとして扱う$/))) return [{op: "flag", tgt: "self", k: "lvAs", v: "up", dur: "turn"}];
  if (SPLIT_ON && (m = x.match(/^このスピリットは、?このスピリットより低いLvの(⟦[両極]⟧)?相手の(?:⟦[両極]⟧)?スピリット(?:から|に)ブロックされない$/))) { const f = m[1] === "⟦両⟧" ? {spu: true} : m[1] ? {ult: true} : {}; return [{op: "flag", tgt: "self", k: "unblockBy", by: Object.assign({}, f, {lvLtAtk: true}), dur: "turn"}]; }  // 6期（Uトリガーのヒット時）
  if (/^このスピリットは、?相手の効果では、?フィールドから手札\/デッキに戻らない$/.test(x)) return [{op: "flag", tgt: "self", k: "noOpBounce", dur: "static"}, {op: "flag", tgt: "self", k: "noOpDeck", dur: "static"}];  // 6期
  if (SPLIT_ON && (m = x.match(/^このターン中、(.*?)自分の(.*?)スピリットすべては、?(.*?)相手のスピリットからブロックされない$/))) { const f = parseDesc(m[1] + m[2]), by = parseDesc(m[3]); return f && by && [{op: "sel", who: "me", type: "spirit", all: true, f}, {op: "flag", tgt: "sel", k: "unblockBy", by, dur: "turn"}]; }  // 6期
  if (SPLIT_ON && (m = x.match(/^自分の手札(?:\/手元)?(?:にある|の)(系統：「[^」]+」(?:\/「[^」]+」)*を持つ)?「([^」]+)」(\d+)枚を、?コストを支払わずに召喚(?:し、(.+)|する)$/))) { const f = m[1] ? parseDesc(m[1]) : {}, r = m[4] ? sentence(m[4]) : []; return f && r && [{op: "hsel", f: Object.assign({}, f, {names: [m[2]]}), type: "spirit", n: +m[3], upto: false}, {op: "summon", tgt: "sel", how: "召喚", free: true}].concat(r); }  // 6期：「」はカード名
  if (SPLIT_ON && (m = x.match(/^この効果で(.+?)(ブレイヴ|スピリット)が召喚された(?:とき|時)、(.+)$/))) { const f = parseDesc(m[1]), r = sentence(m[3]); return f && r && [{op: "if", c: {t: "and", a: {t: "did"}, b: {t: "sel_f", f: Object.assign({}, f, m[2] === "ブレイヴ" ? {brave: true} : {})}}, skip: r.length}].concat(r); }  // 6期：この効果で召喚したものが f なら
  if (SPLIT_ON && (m = x.match(/^(?:その|この効果で)(?:相手の|その)?(?:⟦[両極]⟧)?スピリットが(ターンで初めて)?BP0になった(?:とき|時)、(.+)$/))) { const r = sentence(m[2].replace(/^(このターン中、)?その(?:⟦[両極]⟧)?スピリット(?:すべて|1体)?(を|の)/, "$1それ$2")); return r && [{op: "turnTrig", ev: {ev: "bp_zero", subj: "sel", firstZero: !!m[1]}, text: x, steps: r}]; }  // 6期：この効果で選んだ相手のスピリットが BP0 になった時
  if (SPLIT_ON && (m = x.match(/^このスピリットは、(.*?)ブレイヴ2つまでと合体できる$/))) { const bf = m[1] ? parseDesc(m[1]) : {}; return bf && [Object.assign({op: "flag", tgt: "self", k: "brave2", dur: "static"}, m[1] ? {bf} : {})]; }  // 6期 部品 brave2 の bf：さらに合体するブレイヴの絞り（1つ目は見ない：推定）
  if (SPLIT_ON && (m = x.match(/^このスピリットは、\[([^\]]+)\]と\[([^\]]+)\]1つずつと合体できる$/))) return [{op: "flag", tgt: "self", k: "brave2", bf: {names: [m[1], m[2]]}, dur: "static"}];  // 6期 SJ14-16
  if (SPLIT_ON && (m = x.match(/^自分が(?:アルティメット|⟦極⟧スピリット)カードを召喚する(?:時|とき)、このスピリットに([赤紫緑白黄青\/]+)(?:[(（]([^)）]*)[)）])?を追加する$/))) { const any = /召喚するアルティメットカードと同じ色/.test(m[2] || ""); return [{op: "flag", tgt: "self", k: "ultCondColor", v: m[1].replace(/\//g, ""), any, dur: "static"}]; }  // 6期 部品 ultCondColor：アルティメットの《召喚条件》を見るときだけ、このスピリットの色を足す（engine.js attrOf・ultCondOk）。シンボルの数は見ない（推定）
  if (SPLIT_ON && (m = x.match(/^このスピリットカードの軽減シンボルは((?:[赤紫緑白黄青]\/?)+)としても扱う$/))) return [{op: "flag", tgt: "self", k: "redAlso", v: m[1].replace(/\//g, ""), dur: "static"}];  // 部品 redAlso（6期の書き方）
  if (SPLIT_ON && /^アタックステップを終了する$/.test(x)) return [{op: "turnRule", r: {k: "attackEnd"}, text: "アタックステップを終える"}];  // 6期：「このバトルが終了した時、〜なら、」の中身
  if (SPLIT_ON && (m = x.match(/^このバトルが終了した(?:とき|時)、(.+)$/))) { const r = body(m[1] + "。"); return r && [{op: "delay", ev: "battle_end", tgt: "self", free: true, dur: "battle", steps: r}]; }  // 6期：条件はバトル終了時に見る
  if (SPLIT_ON && (m = x.match(/^(?:その後、)?このマジックカードを自分のフィールドに置(ける|く)$/))) return (m[1] === "ける" ? [{op: "may", what: "このマジックカードを自分のフィールドに置く"}] : []).concat([{op: "magicField"}]);  // 6期【タイプ：歌】：場に置くだけ（6期の中に場のマジックを数える効果は無い）
  if (SPLIT_ON && (m = x.match(/^自分の手札にある(.*?)(スピリット|マジック)カード(?:を(好きなだけ)|(\d+)枚を)オープンして手元に置く$/))) {  // 6期 手元：見せて手元に置く（手札と同じように使える）
    const f = parseDesc(m[1]), n = m[3] ? 99 : +m[4]; return f && [{op: "hsel", f, type: m[2] === "マジック" ? "magic" : "spirit", n, upto: !!m[3], reveal: true}, {op: "temoto", act: "put"}]; }
  if (SPLIT_ON && (m = x.match(/^オープンしたカード(\d+)枚につき、(\d+)枚ドローする$/))) return [{op: "count", what: "sel", per: +m[1]}, {op: "draw", n: +m[2], mult: true}];
  if (SPLIT_ON && /^オープンした(?:スピリット|マジック)?カードは、ゲーム終了時まで、手札にあるときと同様に使用できる$/.test(x)) return [];  // 手元のカードはもともと手札と同じように使える（engine 手元）
  if (SPLIT_ON && /^オープンしたカードは手札に加える$/.test(x)) return [{op: "rest", to: "hand"}];
  if (SPLIT_ON && (m = x.match(/^(?:(?:このバトル中|そのバトルの間)、)?その(?:⟦[両極]⟧)?スピリットは、?(.*?)相手の(⟦[両極]⟧)?スピリットからブロックされない$/))) { const by = parseDesc(m[1] + (m[2] || "")); return by && [{op: "flag", tgt: "evsel", k: "unblockBy", by, dur: "battle"}]; }  // 6期：選んだもの、なければ出来事のスピリット（アタックした⟦極⟧スピリット）
  if (SPLIT_ON && /^この効果は、?メインステップで発揮しない$/.test(x)) return [{op: "noMain"}];  // body で先頭の「if メインステップでない」にする
  if (SPLIT_ON && (m = x.match(/^この効果で(?:⟦[両極]⟧|相手の)?(?:⟦[両極]⟧)?スピリットが消滅した(?:とき|時)、(.+)$/))) { const r = sentence(m[1]); return r && [{op: "count", what: "vanishedNow", per: 1}, {op: "if", c: {t: "mult", min: 1}, skip: r.length}].concat(r); }
  if (SPLIT_ON && (m = x.match(/^(お互い|相手|自分)は、?ボイドからライフにコアを置けない$/))) return [{op: "flag", tgt: "rule", who: m[1] === "お互い" ? "both" : WHO[m[1]], k: "noVoidLife", dur: "static"}];  // 6期
  if (SPLIT_ON && (m = x.match(/^(.*?)(お互いの|相手の|自分の)?スピリットすべては合体できない$/))) { const f = parseDesc(m[1]); return f && [{op: "flag", tgt: "all", who: {"お互いの": "both", "相手の": "op", "自分の": "me"}[m[2]] || "both", k: "noFuse", f, dur: "static"}]; }  // 6期
  if (SPLIT_ON && (m = x.match(/^(お互い|相手|自分)のスピリットは効果によって回復しない$/))) return [{op: "flag", tgt: "all", who: m[1] === "お互い" ? "both" : WHO[m[1]], k: "noUntapFx", f: {}, dur: "static"}];  // 6期：効果で回復させられない（回復ステップは回復する）
  if (SPLIT_ON && (m = x.match(/^(このターン中、)?(相手|自分|お互い)のスピリットすべての『破壊時』(?:\/『相手による破壊時』)?効果は発揮されない$/))) { const who = m[2] === "お互い" ? "both" : WHO[m[2]]; return m[1] ? [{op: "turnRule", r: {k: "noDestroyTrig", who}, text: x}] : [{op: "flag", tgt: "rule", who, k: "noDestroyTrig", dur: "static"}]; }  // 6期
  if (SPLIT_ON && (m = x.match(/^(.+?)(\d+)体までを(.+)$/))) { const r = sentence0(m[1] + m[2] + "体を" + m[3]); const i = r ? r.findIndex(t => (t.op === "sel" || t.op === "hsel") && t.n === +m[2]) : -1; if (i >= 0) { r[i] = Object.assign({}, r[i], {upto: true}); return r; } }  // 6期「N体までを」
  if (SPLIT_ON && (m = x.match(/^(?:手札に戻した|デッキの下に戻した|破壊した)スピリット(\d+)体につき、(.+)$/))) { const r = sentence(m[2]); return r && !r.some(t => t.op === "note") ? [{op: "count", what: "selGone", per: +m[1]}].concat(r.map(t => Object.assign({mult: true}, t))) : null; }  // 6期
  if (SPLIT_ON && (m = x.match(/^この効果で回復したスピリット(\d+)体につき、(.+)$/))) { const r = sentence(m[2]); return r && !r.some(t => t.op === "note") ? [{op: "count", what: "actChg", per: +m[1]}].concat(r.map(t => Object.assign({mult: true}, t))) : null; }  // 6期 BS24-108：実際に回復した数
  if (SPLIT_ON && (m = x.match(/^この効果で(?:相手の)?(?:疲労|破壊|手札に戻)した(?:相手の)?(?:⟦[両極]⟧)?スピリット(\d+)体につき、(.+)$/))) { const r = sentence(m[2]); return r && !r.some(t => t.op === "note") ? [{op: "count", what: "actN", per: +m[1]}].concat(r.map(t => Object.assign({mult: true}, t))) : null; }  // 5期：この効果で疲労した／破壊した相手のスピリット1体につき（count actN）
  if (SPLIT_ON && (m = x.match(/^この効果で(?:相手の)?(?:スピリット|ネクサス|ブレイヴ)(?:が(\d+)体以上|を)(?:疲労|破壊|手札に戻)した(?:とき|時)、(.+)$/))) { const r = sentence(m[2]); return r && !r.some(t => t.op === "note") ? [{op: "count", what: "actN", per: 1}, {op: "if", c: {t: "mult", min: +m[1] || 1}, skip: r.length}].concat(r) : null; }  // 5期：この効果で〜を破壊した／N体以上疲労した時、〜
  if (SPLIT_ON && (m = x.match(/^そのスピリットは、?可能なら(?:ば)?必ずアタックする$/))) return [{op: "flag", tgt: "sel", k: "mustAttack", dur: "turn"}];
  if (SPLIT_ON && (m = x.match(/^(このターン中、|このバトル中、)?((?:(?!この(?:ターン|バトル)中)[^、])*?(?:相手|自分|自分か相手)の[^、]*?スピリット\d+体(?:まで)?)を(BP[+-]\d+する|Lv\d+として扱う)$/))) { const r = body(m[2] + "を指定する。" + (m[1] || "このターン中、") + "それを" + m[3] + "。", {noAlt: true}); if (r) return r; }  // 6期：期間の無い「〜N体をBP-Nする」はこのターン中
  if (SPLIT_ON && /^このスピリットは破壊されない$/.test(x)) return ["noBpDestroy", "noFxDestroy"].map(k => ({op: "flag", tgt: "self", k, dur: "static"}));  // 6期
  if (SPLIT_ON && (m = x.match(/^(.*?)自分の(.*?)スピリットすべては、?疲労状態で(?:も)?ブロックできる$/))) { const f = parseDesc(m[1] + m[2]); return f && [{op: "flag", tgt: "all", who: "me", k: "blockTapped", f, dur: "static"}]; }  // 6期
  if (SPLIT_ON && (m = x.match(/^このターン終了時、(.+)$/))) { const r = sentence(m[1]); return r && [{op: "delay", ev: "end_step", tgt: "self", free: true, steps: r}]; }  // 6期：エンドステップで行う
  if (SPLIT_ON && (m = x.match(/^(相手|自分|お互い)(?:は、?|、)(効果で)?(.*?)(⟦[両極]⟧)?(?:スピリット)?カードを召喚する(?:とき|時)、疲労状態で召喚する$/))) { const f = parseDesc(m[3] + (m[4] || "")); return f && [{op: "flag", tgt: "rule", who: m[1] === "お互い" ? "both" : WHO[m[1]], k: "summonTapped", f, ...(m[2] ? {fxOnly: true} : {}), dur: "static"}]; }  // fxOnly：効果で召喚するときだけ（7期 BS35-026）  // 6期
  if (SPLIT_ON) { const r6 = era6Sentence(x); if (r6) return r6; }  // 6期 v5.35〜（era6Sentence にまとめる）
  if (/^このターン中、それは自分のライフを減らせない$/.test(x)) return [{op: "lifeguard", tgt: "sel", max: 0, dur: "turn"}];  // 6期
  if (SPLIT_ON && (m = x.match(/^(.*?)自分の(.*?)スピリットすべてのLvを、?([12])つ上のものとして扱う$/))) { const f = parseDesc(m[1] + m[2]); return f && Array.from({length: +m[3]}, () => ({op: "flag", tgt: "all", who: "me", k: "lvAsAll", v: "up", f, dur: "static"})); }  // 6期（部品 lvAsAll up）
  if (SPLIT_ON && (m = x.match(/^このターン中、(.*?)自分の(.*?)スピリットすべてのコストを\+(\d+)する$/))) { const f = parseDesc(m[1] + m[2]); return f && [{op: "sel", who: "me", type: "spirit", all: true, f}, {op: "flag", tgt: "sel", k: "costPlus", v: +m[3], dur: "turn"}]; }  // 6期
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットすべてに【聖命】を与える$/))) { const f = parseDesc(m[1] + m[2]); return f && [{op: "flag", tgt: "all", who: "me", k: "grant", f, kws: ["聖命"], v: {kind: "event", trig: null, lv: null, ev: {ev: "life_hit", subj: "self"}, line: "【聖命】このスピリットのアタックによって相手のライフを減らした時、ボイドからコア1個を自分のライフに置く", text: "【聖命】", steps: [{op: "addcore", from: "void", n: 1, to: "life", kw: "聖命"}]}, dur: "static"}]; }
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットすべてに【重装甲：([赤紫緑白黄青\/]+)】を与える$/))) { const f = parseDesc(m[1] + m[2]); return f && [{op: "flag", tgt: "all", who: "me", k: "armor", v: m[3].replace(/\//g, ""), f, kws: ["重装甲"], dur: "static"}]; }
  // 4期「Xすることで、Y」（normalize が ▷ にする）：X を払うか聞き、払ったら Y。X が読めなければ読めない文
  if ((m = x.match(/^([^、▷]+?)なら、(.+?ことで▷.+)$/))) { const c = parseCond(m[1]), r = c && sentence(m[2]); if (r) return [{op: "if", c, skip: r.length}].concat(r); }  // 4期「〜なら、Xすることで▷Y」
  if ((m = x.match(/^自分の手札(?:\/手元)?にある(.+?カード\d+枚を破棄することで▷.+)$/))) return sentence("自分の手札の" + m[1]);  // 7期 BS36-043（手元のカードは扱わない）
  if ((m = x.match(/^(.+?)ことで▷かわりに、?(.+)$/))) { const a = sentence(m[1]), b = sentence(m[2]); if (a && a.length && b && b.length && !a.concat(b).some(t => t.op === "note")) return [{op: "alt", c: null, q: m[1], patch: {op: "_replace", cost: {what: m[1] + "ことで、かわりに" + m[2], steps: a.map(t => Object.assign({}, t, t.op === "act" || t.op === "pay" ? {pre: true} : {}))}, steps: b}}]; }  // 7期「Xすることで▷かわりに、Y」：払えば前の手順全体の代わりに Y（BS35-004・058）
  if ((m = x.match(/^(.+?)ことで▷(.+)$/)) && !/^その後コストを支払う$/.test(m[1])) { const a = sentence(m[1]), b = m[2].includes("。") ? m[2].split("。").filter(Boolean).reduce((o, y) => { const r = o && sentence(y); return r ? o.concat(r) : null; }, []) : sentence(m[2]);  // 本文に「。」が入る（7期 BS36-041）
    if (!a || !b || !a.length) return null; return [{op: "may", what: m[1]}, ...a.map(t => Object.assign({}, t, t.op === "act" || t.op === "pay" ? {pre: true} : {})), {op: "ifdid"}, ...b]; }
  // 【バースト】（4期）：バースト効果の本文。「このスピリットカードを召喚する」はバーストのこのカードをコストを支払わずに召喚（Lv1 のコアはリザーブから）
  if ((m = x.match(/^この(スピリット|ブレイヴ|ネクサス)?カードを(召喚|配置)(する|できる)$/))) return (m[3] === "できる" ? [{op: "may", what: `このカードを${m[2]}する`}] : []).concat([{op: "selSrc"}, {op: "summon", tgt: "sel", how: m[2], free: true}]);  // できる：6期 BS28-018
  if ((m = x.match(/^その後コストを支払うことで[、▷]このカードの(フラッシュ|メイン)効果を発揮する$/))) return [{op: "may", what: `コストを支払って、このカードの${m[1]}効果を発揮する`, payCost: "self"}, {op: "burstFlash", timing: m[1] === "メイン" ? "main" : "flash"}];
  if (/^この(スピリット|ブレイヴ|ネクサス)?カードを手札に戻す$/.test(x)) return [{op: "act", what: "bounce", tgt: "self"}];
  if (/^このバトル中、自分のスピリットすべてはそのBP以下の相手のスピリットからブロックされない$/.test(x)) return [{op: "unblockEvBp"}];
  // 「相手は、相手のスピリットN体を〜」：相手が自分のスピリットから選ぶ（2期）
  if ((m = x.match(/^相手は、相手の(.*?)スピリット(\d+)体を(指定する|疲労させる|破壊する|手札に戻す)$/))) { const f = parseDesc(m[1]); if (!f) return null; if (m[3] === "疲労させる") f.state = "up";
    const sl = {op: "sel", who: "op", type: "spirit", n: +m[2], upto: false, chooser: "op", f}; return m[3] === "指定する" ? [sl] : [sl, {op: "act", what: ACT[m[3]], tgt: "sel"}]; }
  // あとで起きる効果（「なら」より先に読む：「〜した時、自分のアタックステップなら、〜」）
  if ((m = x.match(/^(?:(このターン中|このバトル中)、)?(それ|このスピリット)が(BP比べで相手のスピリットだけを破壊した|相手のライフを減らした)時、(.+)$/))) {
    const r = sentence(m[4]); const DU = {"このターン中": "turn", "このバトル中": "battle"};
    return r && [{op: "delay", ev: m[3].startsWith("BP") ? "bp_win" : "life_hit", tgt: /このスピリット/.test(m[2]) ? "self" : "sel", dur: DU[m[1]] || "turn", steps: r}];
  }
  if ((m = x.match(/^これらを(\d+)回行う$/))) return [{op: "repeat", n: +m[1]}];
  if ((m = x.match(/^トークンを出す時、自分の手札(\d+)枚を好きな順でデッキの下に戻せる$/))) return [{op: "hand", n: +m[1], to: "deck_bottom", upto: true, before: "token"}];
  if (/^【魔述】でこのカードを使用していた$/.test(x)) return null;
  if ((m = x.match(/^このステップ中、それの([赤紫緑白黄青])シンボル1つを\1のEXシンボル1つとして扱う$/))) return [{op: "symas", from: m[1], to: m[1] + "EX"}];
  if ((m = x.match(/^(.+?)なら、コストを支払わずに(召喚|配置)できる$/))) { const c = parseCond(m[1]); return [{op: "alt", c, q: c ? null : m[1], patch: {op: "summon", free: true}}]; }
  if (/^このスピリットを手札に戻せる$/.test(x)) return [{op: "may", what: "このスピリットを手札に戻す"}, {op: "selfback"}];
  if ((m = x.match(/^(.+?)(で|を持ち)、(\d+)コスト支払うなら、(.+)$/))) {
    const c = parseCond(m[2] === "で" ? m[1] : m[1] + "を持つ"), r = c && sentence(m[4]);
    if (r && !r.some(t => t.op === "note")) return [{op: "if", c, skip: r.length + 2}, {op: "may", what: `${m[3]}コスト支払う`}, {op: "pay", n: +m[3]}].concat(r);
  }
  if ((m = x.match(/^(\d+)コスト支払える$/))) return [{op: "may", what: `${m[1]}コスト支払う`}, {op: "pay", n: +m[1]}];
  if ((m = x.match(/^それらの(ソウルコア以外の)?コア合計(\d+)個を(リザーブ|トラッシュ)に置く$/))) return [{op: "rmcore", tgt: "sel", n: +m[2], to: ZONE[m[3]], keepSoul: !!m[1], total: true}];
  if (/^それの召喚時効果1つを発揮する$/.test(x)) return [{op: "runkw", of: "sel", trig: "召喚時"}];
  if ((m = x.match(/^それの【(操霊|地鳴|増幅)】を発揮する$/))) return [{op: "runkw", of: "sel", kw: m[1]}];
  if ((m = x.match(/^破壊したそれが持つ【地鳴】で指定された枚数1につき、(.+)$/))) { const r = sentence(m[1]); if (r) return [{op: "count", what: "seljinari", per: 1}].concat(r.map(t => Object.assign({mult: true}, t))); }
  if ((m = x.match(/^ドローしたカード1枚につき、(.+)$/))) { const r = sentence(m[1]); if (r) return [{op: "count", what: "drawn", per: 1}].concat(r.map(t => Object.assign({mult: true}, t))); }
  if ((m = x.match(/^(?:その後、)?破棄した(.*?)カード(\d+)枚を指定(する|できる)$/))) { const f = parseDesc(m[1]); return f && [{op: "tsel", f, type: null, n: +m[2], upto: m[3] === "できる", fromMilled: true}]; }
  if (/^破壊したそれの効果を発揮させない$/.test(x)) return [{op: "cancelfx"}];
  if ((m = x.match(/^(.*?)自分のスピリット1体の本来のLv1BP以下の相手のスピリット1体を指定する$/))) { const f = parseDesc(m[1]); return f && [{op: "sel", who: "me", type: "spirit", n: 1, upto: false, chooser: "me", f}, {op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {bpLeSelLv1: true}}]; }
  if (/^対象を指定する時、自分のネクサス1つを指定できる$/.test(x)) return [{op: "presel", steps: [{op: "sel", who: "me", type: "nexus", n: 1, upto: true, chooser: "me", f: {}}]}];
  if ((m = x.match(/^(.*?)相手のスピリット1体か、(.*?)相手のネクサス1つを指定する$/))) { const a = parseDesc(m[1]), b = parseDesc(m[2]); return a && b && [{op: "sel", who: "op", type: "both", n: 1, upto: false, chooser: "me", f: {kindF: {spirit: a, nexus: b}}}]; }
  if ((m = x.match(/^(.*?)相手のスピリット(\d+)体か(.*?)相手のスピリット(\d+)体を指定する$/)) && m[2] !== m[4]) {
    const a = parseDesc(m[1]), b = parseDesc(m[3]); if (!a || !b) return null;
    return [{op: "choice", q: "どちらで指定する？", a: `${m[1]}相手のスピリット${m[2]}体`, b: `${m[3]}相手のスピリット${m[4]}体`, skipA: 2},
      {op: "sel", who: "op", type: "spirit", n: +m[2], upto: false, chooser: "me", f: a}, {op: "jump", n: 1}, {op: "sel", who: "op", type: "spirit", n: +m[4], upto: false, chooser: "me", f: b}];
  }
  if ((m = x.match(/^自分のフィールド\/リザーブのコア1個以上をそれら?に置き、(このステップ中|このバトル中)、それら?はネクサスの効果を発揮せず、“((?:[①-⑩]Lv\d+BP\d+、?)+)”のスピリットとして扱う$/))) {
    const lv = [...m[2].matchAll(/([①-⑩])Lv(\d+)BP(\d+)/g)].map(z => [+z[2], "①②③④⑤⑥⑦⑧⑨⑩".indexOf(z[1]) + 1, +z[3]]);
    return [{op: "num", from: "reserve", max: 99, min: 1}, {op: "movecore", n: "num", from: "reserve", to: "sel"}, {op: "flag", tgt: "sel", k: "asSpirit", v: lv, dur: m[1] === "このステップ中" ? "step" : "battle"}];
  }
  if ((m = x.match(/^このステップ中、このネクサスはネクサスの効果を発揮せず、“((?:[①-⑩]Lv\d+BP\d+、?)+)”のスピリットとして扱う$/))) {
    const lv = [...m[1].matchAll(/([①-⑩])Lv(\d+)BP(\d+)/g)].map(z => [+z[2], "①②③④⑤⑥⑦⑧⑨⑩".indexOf(z[1]) + 1, +z[3]]);
    return [{op: "flag", tgt: "self", k: "asSpirit", v: lv, dur: "step"}];
  }
  if ((m = x.match(/^(このターン中|このバトル中)、それに“(.+)”を与える$/))) {
    const g = parseLine(m[2], 900);
    if (g.steps && ["event", "trigger", "activated"].includes(g.kind) && !g.steps.some(t => t.op === "note")) { g.granted = true; return [{op: "flag", tgt: "sel", k: "grant", v: g, dur: m[1] === "このターン中" ? "turn" : "battle"}]; }
  }
  if ((m = x.match(/^(.+?)なら、デッキに戻す枚数を-(\d+)枚する$/))) { const c = parseCond(m[1]); return c && [{op: "modhand", c, d: +m[2]}]; }
  if ((m = x.match(/^(.+?につき)、(.+)$/))) { const c = perCnt(m[1]), d = c && perMod(m[2]); if (d) return [Object.assign({op: "permod", cnt: c}, d)];
    if (c && (c.k === "kei" || c.k === "trash" || c.k === "corezone" || c.k === "sym" || c.k === "trashColors" || c.k === "fieldColors")) { const r = sentence(m[2]); if (r && !r.some(t => t.op === "note")) return [{op: "count", what: "per", cnt: c, per: 1}].concat(r.map(t => Object.assign({mult: true}, t))); } }
  if ((m = x.match(/^(自分|相手)の(スピリット|ネクサス)を好きなだけ指定する$/))) return [{op: "sel", who: m[1] === "相手" ? "op" : "me", type: TYPE[m[2]], n: 99, upto: true, chooser: "me", f: {}}];  // 相手：7期 BS36-036
  if ((m = x.match(/^このスピリットのBP(\d+)につき、(.+)$/))) { const r = sentence(m[2]); if (r && !r.some(t => t.op === "note")) return [{op: "count", what: "selfbp", per: +m[1]}].concat(r.map(t => Object.assign({mult: true}, t))); }
  if ((m = x.match(/^(?:破壊した|疲労した)(?:スピリット|ネクサス)1(?:体|つ)につき、(.+)$/))) { const r = sentence(m[1]); if (r && !r.some(t => t.op === "note")) return [{op: "count", what: "sel", per: 1}].concat(r.map(t => Object.assign({mult: true}, t))); }

  if ((m = x.match(/^(?:そうしたなら|(?:\d+枚以上)?(?:戻した|消滅した|疲労した|破棄した|破壊した|回復した|手札に加えた|置いた|重疲労した)(?:カードが\d+枚以上ある)?なら)、(.+)$/))) { const r = sentence(m[1]); return r && [{op: "ifdid"}].concat(r); }
  if ((m = x.match(/^その後、それら?がBP(\d+)(以下)?なら破壊する$/))) return [{op: "act", what: "destroy", tgt: "sel", ifBpMax: +m[1]}];
  if ((m = x.match(/^その後、それら?がBP(\d+)(以下)?ならデッキの下に戻す$/))) return [{op: "act", what: "deck_bottom", tgt: "sel", ifBpMax: +m[1]}];
  if ((m = x.match(/^▲発揮後▲(.+)$/))) { const r = sentence(m[1]); return r && [{op: "ifdid"}].concat(r); }  // 「この効果発揮後、」：前の効果が発揮されなかったら（条件を満たさない・対象がいない）続きも行わない（2026-12-14 ユーザー「ライフ4でヤマトがバースト召喚された」BS14-X01）
  if ((m = x.match(/^その後、(.+)$/))) return sentence(m[1]);
  if (/^自身は(同じカード名のこの効果|【[^】]+】)をターンに\d+回しか使えない$/.test(x)) return [{op: "oncename"}];
  // 「〜なら、かわりに指定するBPを6000以下にする」：前の「指定する」を差し替える（alt。body が sel の前に入れる）
  // 初年度：手札のスピリットカードの【神速】を変更する（コストの出どころの制限を外す／このスピリットからも払える）
  if (/^自分の手札にあるスピリットカードすべての【神速】の効果を“【神速】このスピリットは手札からフラッシュのタイミングで召喚できる”に変更する$/.test(x)) return [{op: "flag", tgt: "rule", who: "me", k: "shinsokuSrc", v: "any", dur: "static"}];
  if (/^自分の手札にあるスピリットカードすべての【神速】の効果を“【神速】このスピリットは手札からフラッシュのタイミングで召喚できる。このときスピリットに置くコアとコストは、すべて\[[^\]]+\]上か自分のリザーブから支払われなくてはならない”に変更する$/.test(x)) return [{op: "flag", tgt: "rule", who: "me", k: "shinsokuSrc", v: "self", dur: "static"}];
  if (/^自分のリザーブのコアを好きなだけこのスピリットに置く$/.test(x)) return [{op: "num", from: "reserve", max: 99, self: true}, {op: "movecore", n: "num", from: "reserve", tgt: "self"}];  // 初年度【覚醒】（リザーブから）
  if (/^このスピリットのコアを好きなだけ、このスピリット以外の自分のスピリット\/ネクサス1つに置ける$/.test(x)) return [{op: "sel", who: "me", type: "both", n: 1, upto: true, chooser: "me", f: {notSelf: true}}, {op: "num", from: "self", max: 99}, {op: "movecore", n: "num", from: "self", to: "sel"}];
  if ((m = x.match(/^自分のリザーブ(?:の|にある)コア(\d+)個をボイドに置くことで、(.+)$/))) { const r = sentence(m[2]); return r && [{op: "may", what: `リザーブのコア${m[1]}個をボイドに置く`}, {op: "pay", n: +m[1], to: "void"}].concat(r); }  // 初年度
  // 初年度：BP比べで破壊した／されたスピリット（st.lastBpKill）を使う後半
  if (/^破壊された相手のスピリット上に置かれていたコア1個につき、ボイドからコア1個を自分のリザーブに置く$/.test(x)) return [{op: "addcore", from: "void", to: "reserve", n: 0, nKill: "cores"}];
  if (/^その破壊したスピリットと同じLvのスピリットすべてを疲労させる$/.test(x)) return [{op: "sel", who: "any", type: "spirit", all: true, f: {killLv: true}}, {op: "act", what: "tap", tgt: "sel"}];
  if (/^破壊されたスピリットと同じBPを持つ相手のスピリット1体を破壊する$/.test(x)) return [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {killBp: true}}, {op: "act", what: "destroy", tgt: "sel"}];
  if (/^破壊したスピリットと同じ色のスピリット1体を疲労させる$/.test(x)) return [{op: "sel", who: "any", type: "spirit", n: 1, upto: false, chooser: "me", f: {winColor: true}}, {op: "act", what: "tap", tgt: "sel"}];
  if ((m = x.match(/^(\d+)コスト支払うなら、(.+)$/))) { const r = sentence(m[2]); return r && [{op: "may", what: `${m[1]}コスト支払う`}, {op: "pay", n: +m[1]}].concat(r); }
  if ((m = x.match(/^(.*?)(相手|自分|お互い)の(.*?)(スピリット\/ネクサス|スピリット|ネクサス)(\d+)(?:体|つ)につき、(.+)$/))) {
    const f = parseDesc(m[1] + m[3]), rest = f && sentence(m[6]);
    if (rest && !rest.some(t => t.op === "note")) return [{op: "count", what: "field", who: WHO[m[2]], type: TYPE[m[4]], f, per: +m[5]}].concat(rest.map(t => Object.assign({mult: true}, t)));
  }
  if ((m = x.match(/^ボイドから、?このスピリットのシンボルと同じ数のコアを(.+)$/))) { const rest = sentence("ボイドからコア1個を" + m[1]); return rest && [{op: "count", what: "selfsym", per: 1}].concat(rest.map(t => Object.assign({mult: true}, t))); }  // 部品 count selfsym
  if ((m = x.match(/^合体している(スピリット|⟦両⟧スピリット)すべてを(破壊する|手札に戻す|デッキの下に戻す)$/))) { const r = sentence("相手の合体している" + m[1] + "すべてを" + m[2]); if (r && r[0].op === "sel") return [Object.assign({}, r[0], {who: "both"}), ...r.slice(1)]; }  // 6期 BS28-073：お互いの
  if ((m = x.match(/^(.+?(?:\d+体|\d+つ))と、((?:(?:BP|コスト)\d+以下の)?相手の.+?(?:\d+体|\d+つ))を(破壊する|手札に戻す|デッキの下に戻す|デッキの上に戻す)$/))) { const a = sentence(m[1] + "を" + m[3]), b = sentence(m[2] + "を" + m[3]); if (a && b && !a.concat(b).some(t => t.op === "note")) return a.concat(b); }  // 6期 BS28-072「AとBを破壊する」
  if (/^(?:このターン中、)?その(?:⟦[両極]⟧)?スピリットは(?:、)?効果すべてを失い、新たに得ることもない$/.test(x)) return [{op: "flag", tgt: "sel", k: "silence", dur: "turn"}, {op: "flag", tgt: "sel", k: "vanillaAs", dur: "turn"}];  // 6期 P14-27（BS12-081 と同じ部品）
  if (/^(?:指定した|その)(?:⟦[両極]⟧)?スピリット(?:すべて)?は、?次の『(?:相手|自分)のリフレッシュステップ』で回復できない$/.test(x)) return [{op: "skipRefresh"}];  // 6期 BSC19-024（推定：持ち主の次のリフレッシュ）
  if ((m = x.match(/^【オンステージ】で(?:このスピリットが)?召喚された(?:時|とき)、(さらに、)?(.+)$/))) { const r = sentence(m[2]); if (r && !r.some(t => t.op === "note")) return [{op: "if", c: {t: "via", how: "onstage"}, skip: r.length}].concat(r); }  // 6期 BSC16-002 ほか（『召喚時』の中）
  if ((m = x.match(/^【招雷】で(?:このスピリットが)?召喚された(?:時|とき)、(かわりに、)?(.+)$/)) && !m[1]) { const r = sentence(m[2]); if (r && !r.some(t => t.op === "note")) return [{op: "if", c: {t: "via", how: "shourai"}, skip: r.length}].concat(r); }  // 6期 BS30-038（『召喚時』の中）
  if ((m = x.match(/^(相手は、)?(最も(?:コスト|BP|Lv)の(?:高い|低い))(相手|自分)の(.+)$/))) { const r = sentence((m[1] || "") + m[3] + "の" + m[2] + m[4]); if (r) return r; }  // 6期 BS26-063：「最もコストの低い相手の〜」の語順
  if ((m = x.match(/^(?:お互いのアタックステップなら、)?(相手|自分)のデッキの(\d+)番上のカードの内容を見る(?:ことができる)?$/))) { const t = {op: "deckPeek", who: m[1] === "相手" ? "op" : "me", n: +m[2]}; return /^お互いのアタックステップなら/.test(x) ? [{op: "if", c: {t: "step_attack", who: "both"}, skip: 1}, t] : [t]; }  // 6期 BS26-021・BS27-018
  if ((m = x.match(/^それのコア(\d+)個を(トラッシュ|リザーブ)に置ける$/))) return [{op: "may", what: `それのコア${m[1]}個を${m[2]}に置く`}, {op: "rmcore", tgt: "sel", n: +m[1], to: m[2] === "トラッシュ" ? "trash" : "reserve", keepSoul: false}];  // 6期 BS26-015
  if ((m = x.match(/^このスピリットのシンボル(\d+)つにつき、(.+)$/))) { const rest = sentence(m[2]); if (rest && !rest.some(t => t.op === "note")) return [{op: "count", what: "selfsym", per: +m[1]}].concat(rest.map(t => Object.assign({mult: true}, t))); }  // 6期 BS27-016
  if ((m = x.match(/^この(?:スピリット|ネクサス|アルティメット)のコア(\d+)個につき、(.+)$/))) { const rest = sentence(m[2]); return rest && [{op: "count", what: "selfcore", per: +m[1]}].concat(rest.map(t => Object.assign({mult: true}, t))); }
  if ((m = x.match(/^ソウルコアが置かれていないこのスピリットは(.+)$/))) { const r = sentence("このスピリットは" + m[1]); return r && [{op: "if", c: {t: "self_nosoul"}, skip: r.length}].concat(r); }
  if ((m = x.match(/^(.+?)なら、かわりに、?(.+)$/))) {  // 「かわりに、」の読点も（6期 BS30-061）
    const c = parseCond(m[1]), y = m[2]; let patch = null, mm;
    if ((mm = y.match(/^指定するBPを(\d+)(以下|以上)にする$/))) patch = {op: "sel", f: {[mm[2] === "以下" ? "bpMax" : "bpMin"]: +mm[1]}};
    else if ((mm = y.match(/^指定するコストを(\d+)(以下|以上)にする$/))) patch = {op: "sel", f: {[mm[2] === "以下" ? "costMax" : "costMin"]: +mm[1]}};
    else if ((mm = y.match(/^指定する(?:体数|数)を(\d+)(?:体|つ)にする$/))) patch = {op: "sel", n: +mm[1]};
    else if ((mm = y.match(/^それら?を(.+)$/)) && ACT[mm[1]]) patch = {op: "act", what: ACT[mm[1]]};
    else if ((mm = y.match(/^出すトークンの体数を(\d+)体(まで)?にする$/))) patch = {op: "token", n: +mm[1]};
    else if ((mm = y.match(/^(\d+)枚ドローする$/))) patch = {op: "_replace", steps: [{op: "draw", n: +mm[1]}]};
    else if ((mm = y.match(/^コアをこのスピリットに置く$/))) patch = {op: "addcore", to: "self"};
    else if ((mm = y.match(/^(?:それら?を)?BP([+-])(\d+)する$/))) patch = {op: "bp", d: (mm[1] === "-" ? -1 : 1) * mm[2]};
    else if ((mm = y.match(/^ドローの枚数を(\d+)枚にする$/))) patch = {op: "draw", n: +mm[1]};
    else if ((mm = y.match(/^置くコアを(\d+)個にする$/))) patch = {op: "rmcore", n: +mm[1], orOp: "addcore"};
    else if ((mm = y.match(/^手札に加える枚数を(\d+)枚にする$/))) patch = {op: "pick", n: +mm[1]};
    else if ((mm = y.match(/^オープンする枚数を(\d+)枚にする$/))) patch = {op: "open", n: +mm[1]};
    else if ((mm = y.match(/^指定する(?:体数|数)を(\d+)(?:体|つ)までにする$/))) patch = {op: "sel", n: +mm[1], upto: true};
    else if ((mm = y.match(/^指定するコアを(\d+)個以下にする$/))) patch = {op: "sel", f: {coresMax: +mm[1]}};
    else if ((mm = y.match(/^指定するBPを合計(\d+)までにする$/))) patch = {op: "sel", f: {bpMax: +mm[1]}, sum: {k: "bp", max: +mm[1]}};
    else if ((mm = y.match(/^指定するコストを合計(\d+)までにする$/))) patch = {op: "sel", f: {costMax: +mm[1]}, sum: {k: "cost", max: +mm[1]}};
    else if ((mm = y.match(/^指定するBPを(\d+)以下か(\d+)以上にする$/))) patch = {op: "sel", fRep: {anyOf: [{bpMax: +mm[1]}, {bpMin: +mm[2]}]}};
    else if ((mm = y.match(/^指定する対象を(.*?)(?:相手|自分)の(?:スピリット|ネクサス)にする$/))) { const f = parseDesc(mm[1]); if (f) patch = {op: "sel", fRep: f}; }
    else if ((mm = y.match(/^指定する対象を(.*?)((?:(?:スピリット|ネクサス|マジック)カード\/?)+)にする$/))) { const f = parseDesc(mm[1]); if (f) patch = {op: "tsel", fRep: f, type: null, types: [...mm[2].matchAll(/(スピリット|ネクサス|マジック)/g)].map(z => ({スピリット: "spirit", ネクサス: "nexus", マジック: "magic"})[z[1]])}; }
    else if ((mm = y.match(/^(?:自分のトラッシュの)?(.*?)(スピリット|ネクサス|マジック|ブレイヴ)カード(\d+)枚を手札に戻す$/))) { const f = mm[2] === "ブレイヴ" ? Object.assign({brave: true}, parseDesc(mm[1]) || {}) : parseDesc(mm[1]); if (f) patch = {op: "tsel", fRep: f, n: +mm[3], type: {スピリット: "spirit", ネクサス: "nexus", マジック: "magic", ブレイヴ: "spirit"}[mm[2]]}; }  // 7期 BS35-053「かわりにブレイヴカード1枚を手札に戻す」
    else if ((mm = y.match(/^置くコアを(\d+)個にし、(トラッシュ|リザーブ)に置く$/))) patch = {op: "rmcore", n: +mm[1], to: mm[2] === "トラッシュ" ? "trash" : "reserve"};  // 7期 BS35-X02
    else if (/^それのコア1個をリザーブに置く$/.test(y)) patch = {op: "rmcore", keepSoul: false};
    else if (/^コアを自分のリザーブに置く$/.test(y)) patch = {op: "addcore", to: "reserve"};
    else if (/^それをデッキの下に戻せる$/.test(y)) patch = {op: "act", what: "deck_bottom"};
    else { const r2 = sentence(y); if (r2 && r2.length && !r2.some(t => t.op === "note")) patch = {op: "_replace", steps: r2}; }  // 6期「自分のアルティメットがいるとき、かわりに、〜」：前の手順全体の代わり
    if (!patch) return null;
    return [{op: "alt", c, q: c ? null : m[1], patch}];
  }
  if ((m = x.match(/^(.+?)なら、(.+)$/))) {
    const c = parseCond(m[1]); const r = sentence(m[2]); if (!r || r.some(t => t.op === "note")) return null;
    return c ? [{op: "if", c, skip: r.length}].concat(r) : [{op: "ask", q: m[1], skip: r.length}].concat(r);  // 読めない条件は本人に聞く
  }
  // 対象を選ぶ（条件は「誰の」の前にも後ろにも付く）
  if ((m = x.match(/^(.*?)相手のスピリット(\d+)体か、(.*?)相手のスピリット\2体を指定(する|できる)$/))) {
    const a = parseDesc(m[1]), b = parseDesc(m[3]); return a && b && [{op: "sel", who: "op", type: "spirit", n: +m[2], upto: m[4] === "できる", chooser: "me", f: {anyOf: [a, b]}}];
  }
  if ((m = x.match(/^(.*?)自分の(?:トークンの)?((?:「[^」]+」\/?)+)(\d+)体を(指定する|指定できる|疲労させる)$/))) {
    const f = parseDesc(m[1] || ""); if (!f) return null; f.names = [...m[2].matchAll(/「([^」]+)」/g)].map(y => y[1]);
    const sel = {op: "sel", who: "me", type: "spirit", n: +m[3], upto: m[4] === "指定できる", chooser: "me", f};
    return m[4] === "疲労させる" ? [sel, {op: "act", what: "tap", tgt: "sel"}] : [sel];
  }
  if ((m = x.match(/^(.*?)自分と相手の(.*?)スピリット合計(\d+)体を指定する$/))) { const f = parseDesc(m[1] + m[2]); return f && [{op: "sel", who: "any", type: "spirit", n: +m[3], upto: false, chooser: "me", f}]; }
  if ((m = x.match(/^(.+?)と(.+?)の相手のスピリット(\d+)体ずつを指定する$/))) { const a = parseDesc(m[1] + "の"), b = parseDesc(m[2] + "の"); return a && b && [{op: "sel", who: "op", type: "spirit", n: +m[3], upto: false, chooser: "me", f: a}, {op: "sel", who: "op", type: "spirit", n: +m[3], upto: false, chooser: "me", f: b, add: true}]; }
  if ((m = x.match(/^(BP|コスト)合計(\d+)まで相手のスピリット(?:(\d+)体までを|を好きなだけ)指定する$/))) { const k = m[1] === "BP" ? "bp" : "cost"; return [{op: "sel", who: "op", type: "spirit", n: m[3] ? +m[3] : 99, upto: true, chooser: "me", f: {[k + "Max"]: +m[2]}, sum: {k, max: +m[2]}}]; }
  const SEL = /^(.*?)(相手|自分か相手|自分)の(.*?)(スピリット\/ネクサス|スピリット|ネクサス)(\d+)(?:体|つ)(まで)?を(、?相手が指定する|指定する|指定できる)$/;
  if ((m = x.match(SEL))) {
    const f = parseDesc(m[1] + m[3]); if (!f) return null;
    return [{op: "sel", who: WHO[m[2]] || "any", type: TYPE[m[4]], n: +m[5], upto: !!m[6] || m[7] === "指定できる", chooser: m[7].includes("相手が") ? "op" : "me", f}];
  }
  if ((m = x.match(/^(.*?)(相手|自分|お互い)の(.*?)(スピリット\/ネクサス|スピリット|ネクサス)すべてを指定する$/))) { const f = parseDesc(m[1] + m[3]); return f && [{op: "sel", who: WHO[m[2]], type: TYPE[m[4]], all: true, f}]; }
  if ((m = x.match(/^この効果で(?:相手の)?スピリットを破壊した(?:時|とき)、(.+)$/))) { const r = sentence(m[1]); return r && [{op: "ifdid"}].concat(r); }  // 直前の破壊ができていたら（2期 凶龍爆神ガンディノス）
  if (/^ただし、この効果で召喚されたスピリットの『召喚時』効果は発揮されない$/.test(x)) return [{op: "modsummon"}];
  if (/^ただし、『召喚時』効果は発揮されない$/.test(x)) return [{op: "modsummon"}];  // 4期の書き方
  // 4期の書き方（2026-12-13）
  if ((m = x.match(/^このスピリットは(回復|疲労)状態で自分のフィールドに残る$/))) return [{op: "revive", tapped: m[1] === "疲労"}];  // 破壊時：部品 revive
  if ((m = x.match(/^(?:このスピリットは、?)?(回復|疲労)状態で(?:自分の)?フィールドに残る(ことができる)?$/))) return (m[2] ? [{op: "may", what: m[1] + "状態でフィールドに残す"}] : []).concat([{op: "revive", tapped: m[1] === "疲労"}]);
  if ((m = x.match(/^指定した(スピリット|ネクサス)と同じカード名の相手の(スピリット|ネクサス)すべてを破壊する$/))) return [{op: "sel", who: "op", type: m[2] === "ネクサス" ? "nexus" : "spirit", all: true, f: {nameEqSel: true}}, {op: "act", what: "destroy", tgt: "sel"}];  // 部品 nameEqSel（4期 殲剣火炎陣）
  if ((m = x.match(/^(?:破壊された|その)スピリット(?:1体)?を(回復|疲労)状態で自分のフィールドに残す$/))) return [{op: "revive", tgt: "ev", tapped: m[1] === "疲労"}];
  if ((m = x.match(/^破壊されたスピリットを(回復|疲労)状態で自分のフィールドに残(?:せる|すことができる)$/))) return [{op: "may", what: m[1] + "状態でフィールドに残す"}, {op: "revive", tgt: "ev", tapped: m[1] === "疲労"}];  // 6期
  if ((m = x.match(/^(相手の|自分の|)合体(?:している)?(⟦[両極]⟧)?スピリット(1体|すべて)?のブレイヴ(1つずつ|1つ|すべて)を(破壊する|手札に戻す|デッキの上に戻す|デッキの下に戻す)(ことができる)?$/)) && !(m[1] === "相手の" && !m[3] && m[4] === "1つ" && m[5] === "破壊する" && !m[6])) {  // 6期：ブレイヴを手札・デッキへ／すべて（BS24-039・BS25-016）
    const who = m[1] === "相手の" ? "op" : m[1] === "自分の" ? "me" : "both", all = m[3] === "すべて" || m[4] === "すべて" || m[4] === "1つずつ";
    const f = Object.assign({fused: true}, m[2] === "⟦両⟧" ? {spu: true} : m[2] ? {ult: true} : {});
    const bk = Object.assign({op: "braveKill"}, m[4] === "すべて" ? {allBraves: true} : {}, {手札に戻す: {to: "hand"}, デッキの上に戻す: {to: "deck_top"}, デッキの下に戻す: {to: "deck_bottom"}}[m[5]] || {});
    const out = [all ? {op: "sel", who, type: "spirit", all: true, chooser: "me", f} : {op: "sel", who, type: "spirit", n: 1, upto: false, chooser: "me", f}, bk];
    return m[6] ? [{op: "may", what: x.replace(/ことができる$/, "")}, ...out] : out; }
  if ((m = x.match(/^相手の(?:合体している(⟦[両極]⟧)?|(⟦[両極]⟧)合体している)スピリット(?:1体)?のブレイヴ1つを破壊する$/))) return [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: Object.assign({fused: true}, (m[1] || m[2]) === "⟦両⟧" ? {spu: true} : (m[1] || m[2]) ? {ult: true} : {})}, {op: "braveKill"}];  // 6期：⟦両⟧（合体アルティメットも）
  if ((m = x.match(/^ボイドからコア(\d+)個を自分のスピリットに置く$/))) return [{op: "sel", who: "me", type: "spirit", n: 1, upto: false, chooser: "me", f: {}}, {op: "addcore", from: "void", n: +m[1], to: "sel"}];
  if (/^自分のデッキは破棄されない$/.test(x)) return [{op: "flag", tgt: "rule", who: "me", k: "noMill", dur: "static"}];
  if (/^このターン中、自分のデッキは破棄されない$/.test(x)) return [{op: "turnRule", r: {k: "noMill", who: "me"}, text: "このターン中、自分のデッキは破棄されない"}];
  if (/^相手のデッキを上から、(?:その)?破壊した(?:相手の)?スピリットのコストと同じ枚数破棄する$/.test(x)) return [{op: "mill", n: "killCost"}];  // 4期（BP比べで破壊した時）
  if ((m = x.match(/^自分のデッキを上から(\d+)枚破棄する$/))) return [{op: "selfmill", n: +m[1]}];  // 4期
  if (/^(?:バトル解決時、)?BPのかわりにLvを比べ、Lvの低いスピリットが破壊される$/.test(x)) return [{op: "battleRule", k: "lvCompare", text: "BP のかわりに Lv を比べる"}];  // 4期
  if (/^Lvが同じとき、お互いのスピリットが破壊される$/.test(x)) return [];  // lvCompare は同じなら両方破壊
  if ((m = x.match(/^この(?:スピリット|ネクサス)のコア(\d+)個を(?:自分の)?(リザーブ|トラッシュ|ボイド)に置く$/))) return [{op: "rmcore", tgt: "self", n: +m[1], to: ZONE[m[2]], keepSoul: false}];  // 4期
  if ((m = x.match(/^このスピリットの(BP|コスト)以下の相手のスピリット1体を破壊する$/))) return [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: m[1] === "BP" ? {bpLeSelf: true} : {costLeSelf: true}}, {op: "act", what: "destroy", tgt: "sel"}];  // 4期
  if ((m = x.match(/^相手のライフのコア(\d+)個を相手の(リザーブ|トラッシュ)に置く$/))) return [{op: "life", n: +m[1], to: ZONE[m[2]]}];  // 4期
  if ((m = x.match(/^自分の手札(\d+)枚を破棄し、(.+)$/))) { const a = sentence(`自分の手札${m[1]}枚を破棄する`), b = sentence(m[2]); return a && b && a.concat(b); }  // 4期「手札1枚を破棄し、このスピリットを疲労させる」
  if ((m = x.match(/^このターン中、(?:(自分|相手|お互い)の)?(.*?)スピリットすべては、?(アタック\/ブロック|アタック|ブロック)できない$/))) { const f = parseDesc(m[2]); return f && ({"アタック/ブロック": ["noAttack", "noBlock"], アタック: ["noAttack"], ブロック: ["noBlock"]})[m[3]].map(k => ({op: "turnRule", r: {k, tgt: "all", who: WHO[m[1] || "お互い"], f}, text: "このターン中、" + m[2] + "スピリットすべては" + m[3] + "できない"})); }  // 4期
  if ((m = x.match(/^自分はデッキから(\d+)枚ドローし、(.+)$/))) { const r = sentence(m[2]); return r && [{op: "draw", n: +m[1]}].concat(r); }  // 4期
  if ((m = x.match(/^(自分の.+?(?:スピリット|ネクサス)\d+(?:体|つ)を(?:回復|疲労)させ)、(.+)$/))) { const a = sentence(m[1] + "る"), b = sentence(m[2].replace(/^(このターン中|このバトル中)、その(?:スピリット|ネクサス)の/, "$1、それの")); return a && b && a.concat(b); }  // 4期「〜を回復させ、このターン中、そのスピリットの〜」
  if ((m = x.match(/^(自分|相手)の手札が(\d+)枚になるように、(?:自分|相手)?は?デッキからドローする$/))) return [{op: "draw", until: +m[2], who: WHO[m[1]]}];  // 4期
  if ((m = x.match(/^自分のライフのコア(\d+)個を(ボイド|自分のリザーブ|自分のトラッシュ)に置く$/))) return [{op: "life", who: "me", n: +m[1], to: m[2] === "ボイド" ? "void" : m[2].includes("リザーブ") ? "reserve" : "trash"}];  // 4期
  if ((m = x.match(/^自分のリザーブのコア(\d+)個を(?:自分の)?(トラッシュ|ボイド)に置く$/))) return [{op: "rsvmove", who: "me", n: +m[1], to: m[2] === "ボイド" ? "void" : "trash"}];  // 4期（足りなければ置かない）
  if ((m = x.match(/^(?:その|破壊されたその)スピリット(?:カード)?(?:すべて)?を手札に戻(す|せる|すことができる)$/))) { const r = [{op: "selev"}, {op: "act", what: "bounce", tgt: "sel"}]; return m[1] === "す" ? r : [{op: "may", what: "そのスピリットを手札に戻す"}].concat(r); }  // 6期：出来事のスピリット（破壊されたものはトラッシュから）を手札に戻す（BS25-022・BS27-026）
  if ((m = x.match(/^そのスピリットを(回復|疲労)させる$/))) return [{op: "selev", keep: true}, {op: "act", what: m[1] === "回復" ? "untap" : "tap", tgt: "sel"}];  // 4期（出来事のスピリット。すでに対象があればそれ）
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットのコスト合計以下の(相手の.+)$/))) { const g = parseDesc(m[1] + m[2]), r = g && sentence(m[3]), t = r && r.find(z => z.op === "sel" && z.f); if (!t || r.some(z => z.op === "note")) return null; t.f = Object.assign({}, t.f, {costLeSumMine: g}); return r; }  // 部品 costLeSumMine：「〜を持つ自分のスピリットのコスト合計以下の」（7期 BS33-057）
  if (/^この(?:スピリット|アルティメット)の色を無いものとして扱う$/.test(x)) return [{op: "flag", tgt: "self", k: "colorNone", dur: "turn"}];  // 7期 BS33-X02
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットの体数以下のコストの(相手の.+)$/))) { const g = parseDesc(m[1] + m[2]), r = g && sentence(m[3]), t = r && r.find(z => z.op === "sel" && z.f); if (!t || r.some(z => z.op === "note")) return null; t.f = Object.assign({}, t.f, {costLeMine: g}); return r; }  // 6期 BS26-042
  if ((m = x.match(/^相手は、相手の手札にある(マジックカード)?1枚を破棄しなければ、?このスピリットをブロックできない$/))) return [{op: "flag", tgt: "self", k: m[1] ? "blockMagicTax" : "blockHandTax", dur: "turn"}];  // 6期 BS26-015（『アタック時』の中）
  if ((m = x.match(/^相手の(⟦[両極]⟧)?スピリットをブロックした(?:とき|時)、さらに、(.+)$/))) { const f = parseDesc(m[1] || ""), r = sentence(m[2]); return f && r && !r.some(t => t.op === "note") ? [{op: "if", c: {t: "battling_f", who: "op", atk: true, f}, skip: r.length}].concat(r) : null; }  // 6期 BS26-058（『ブロック時』の中）
  if ((m = x.match(/^このスピリットをBP\+\((.*?)(自分|相手)の(⟦[両極]⟧)?(.*?)スピリットすべてのBP合計\)する$/))) { const f = parseDesc(m[1] + (m[3] || "") + m[4]); return f && [{op: "count", what: "fieldBp", who: WHO[m[2]], type: "spirit", f}, {op: "bp", tgt: "self", d: 1, mult: true, dur: "static"}]; }  // 6期 BS26-044（dur は「このスピリットをBP+Nする」と同じ）
  if ((m = x.match(/^(?:このターン中|このターンの間)、(自分の[^、。]*?スピリット)が(疲労|回復)するたび(?:に)?、(.+)$/))) return sentence(`このターン中、${m[1]}が${m[2]}した時、${m[3]}`);  // 6期 BS26-077
  if ((m = x.match(/^自分の手札にある(.*?)(スピリット|マジック)カードを(?:召喚|使用)する(?:とき|時)、そのコストを-(\d+)する$/))) { const f = parseDesc(m[1]); return f && [{op: "flag", tgt: "rule", who: "me", k: "costTax", type: m[2] === "マジック" ? "magic" : "spirit", f, v: -m[3], dur: "static", text: x}]; }  // 6期 BS24-014（BS23-046 と同じ部品）
  if (/^その(?:相手の)?(?:⟦[両極]⟧)?スピリット(?:すべて)?を破壊する$/.test(x)) return [{op: "selev"}, {op: "act", what: "destroy", tgt: "sel"}];  // 6期 BS29-030（出来事のスピリット）
  if ((m = x.match(/^([^、。]+?)(?:とき|時)、さらに、(.+)$/)) && !/た$/.test(m[1])) { const c = parseCond(m[1]), r = c && sentence(m[2]); if (r && !r.some(t => t.op === "note")) return [{op: "if", c, skip: r.length}].concat(r); }  // 6期 BS29-012「〜があるとき、さらに、」（条件。出来事「〜した時」は除く）
  if (/^このターン中、そのスピリット(?:を|は)、?そのスピリットが持つ最高Lvとして扱う$/.test(x) || /^このターン中、そのスピリットが持つ最高Lvとして扱う$/.test(x)) return [{op: "selev"}, {op: "flag", tgt: "sel", k: "lvAs", v: "max", dur: "turn"}];
  if (/^このバトル中、そのスピリット(?:1体)?(?:を|は)、?そのスピリットが持つ最高Lvとして扱う$/.test(x)) return [{op: "selev"}, {op: "flag", tgt: "sel", k: "lvAs", v: "max", dur: "battle"}];  // 6期 BS27-042  // 6期 BSC16-034（出来事のスピリット）
  if ((m = x.match(/^相手の(⟦[両極]⟧)?スピリットとバトルした(?:とき|時)、(?:さらに、)?(.+)$/))) { const f = parseDesc(m[1] || ""), r = sentence(m[2]); if (f && r && !r.some(t => t.op === "note")) return [{op: "if", c: {t: "battle_foe_f", f}, skip: r.length}].concat(r); }  // 6期 BS30-060・SJ14-17（『バトル時』の中）
  if ((m = x.match(/^(アルティメット|⟦極⟧スピリット)とバトルしている(.*?)自分の(.*?)スピリットすべてをBP\+(\d+)する$/))) { const f = parseDesc(m[2] + m[3]); return f && [{op: "bpall", f: Object.assign(f, {foeF: {ult: true}}), d: +m[4]}]; }  // 6期 P14-19
  if (/^そのスピリットのアタックでは自分のライフは減らない$/.test(x)) return [{op: "selev"}, {op: "lifeguard", tgt: "sel", max: 0, dur: "battle"}];  // 6期 SD23-006
  if ((m = x.match(/^自分の手札すべてを破棄することで(?:（最低1枚）)?[、▷](.+)$/))) { const r = sentence(m[1]); if (r && !r.some(t => t.op === "note")) return [{op: "if", c: {t: "hand_ge", n: 1}, skip: 2 + r.length}, {op: "may", what: "手札すべてを破棄する"}, {op: "handall", to: "trash"}].concat(r); }  // 6期 SD22-015
  if ((m = x.match(/^自分の手札(\d+)枚につき、(.+)$/))) { const r = sentence(m[2]); if (r && !r.some(t => t.op === "note")) return [{op: "count", what: "myhand", per: +m[1]}].concat(r.map(t => Object.assign({mult: true}, t))); }  // 部品 count myhand（6期 BSC19-X02）
  if ((m = x.match(/^それと同じコストの相手の(⟦[両極]⟧)?スピリット1体を(破壊する|手札に戻す|疲労させる)$/)) && ACT[m[2]]) return [{op: "selev"}, {op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: Object.assign(m[1] === "⟦両⟧" ? {spu: true} : m[1] ? {ult: true} : {}, {costIn: "$selCost"})}, {op: "act", what: ACT[m[2]], tgt: "sel"}];  // 6期 BS30-036
  if ((m = x.match(/^相手は、?(?:相手の)?デッキから(\d+)枚ドローする$/))) return [{op: "draw", n: +m[1], who: "op"}];  // 6期 BS30-083
  if ((m = x.match(/^このスピリットと合体しているブレイヴ1つにつき、(.+)$/))) { const r = sentence(m[1]); if (r && !r.some(t => t.op === "note")) return [{op: "count", what: "selfBraves", per: 1}].concat(r.map(t => Object.assign({mult: true}, t))); }  // 部品 count selfBraves（6期 BS29-X03）
  if ((m = x.match(/^自分の(?:⟦両⟧)?スピリットに直接合体するように召喚した(?:とき|時)、(.+)$/))) { const r = sentence(m[1]); return r && [{op: "if", c: {t: "brave_fused", whole: true}, skip: r.length}].concat(r); }  // 6期 BS29-064（その後、〜まで条件の中）
  if (/^(?:自分は)?(?:デッキから)?相手の手札と同じ枚数ドローする$/.test(x)) return [{op: "count", what: "ophand", per: 1}, {op: "draw", n: 1, mult: true}];  // 6期 BS28-025
  if (/^そのスピリットを回復できる$/.test(x)) return [{op: "selev", keep: true}, {op: "may", what: "そのスピリットを回復させる"}, {op: "act", what: "untap", tgt: "sel"}];  // 6期 BS29-024
  if ((m = x.match(/^(このターン中|このバトル中)、そのスピリットをBP\+(\d+)する$/))) return [{op: "selev"}, {op: "bp", tgt: "sel", d: +m[2], dur: m[1] === "このターン中" ? "turn" : "battle"}];  // 6期 SD22-011
  if ((m = x.match(/^このスピリットを回復し、(.+)$/))) { const r = sentence(m[1]); return r && [{op: "act", what: "untap", tgt: "self"}].concat(r); }  // 6期 BS25-X01
  if ((m = x.match(/^ドローするかわりに、(.+?)(?:ことが)?できる$/))) { const r = sentence(m[1].replace(/(戻す|加える|置く|召喚する)?$/, (a0) => a0 || "")); if (r) return [{op: "may", what: `ドローするかわりに、${m[1]}`}, {op: "undraw"}, {op: "ifdid"}].concat(r); }  // 6期 BS30-067（ドローステップのドローを取り消す）
  if (SPLIT_ON && (m = x.match(/^(.+?)(?:ことができる|(破壊|消滅|疲労|回復)できる|(戻|置|加)せる|(加)えられる)$/)) && !/[、。]/.test(m[1].slice(-1))) {  // 6期：「〜ことができる」「〜を破壊できる」「戻せる」は、できる（する）のを選ぶ。BS27-012・BS29-003
    const y = m[1] + (m[2] ? m[2] + (m[2] === "疲労" || m[2] === "回復" ? "させる" : "する") : m[3] ? {戻: "戻す", 置: "置く", 加: "加える"}[m[3]] : m[4] ? "加える" : ""), r = sentence(y);
    if (r && r.length && !r.some(t => t.op === "note" || t.op === "may")) return [{op: "may", what: y}].concat(r);
  }
  if ((m = x.match(/^(.*?)相手の(.*?)スピリットすべてのコアを、それぞれ(\d+)個だけになるように相手の(リザーブ|トラッシュ)に置く$/))) { const f = parseDesc(m[1] + m[2]); return f && [{op: "sel", who: "op", type: "spirit", all: true, f}, {op: "rmcore", tgt: "sel", until: +m[3], to: ZONE[m[4]], keepSoul: false}]; }  // 6期 PX14-07
  if (/^そのスピリットは、?次の『相手のアタックステップ』開始時まで回復できない$/.test(x)) return [{op: "flag", tgt: "sel", k: "noUntapT", dur: "turn"}, {op: "skipRefresh"}];  // 6期 BS26-057（推定：このターン中と、相手の次のリフレッシュステップで回復できない）
  if ((m = x.match(/^(?:自分は、)?相手の手札1枚の内容を見て、そのコスト以下の(.*?)相手の(.*?)スピリット(\d+)体を(破壊する|手札に戻す|疲労させる)$/))) { const f = parseDesc(m[1] + m[2]); return f && [{op: "peekHand"}, {op: "sel", who: "op", type: "spirit", n: +m[3], upto: false, chooser: "me", f: Object.assign({costLeSel0: true}, f)}, {op: "act", what: ACT[m[4]], tgt: "sel"}]; }  // 6期 BS25-083
  // 7期 BS38-RV002：「BP10000以下の相手のスピリット1体か、BP15000以下の相手の⟦極⟧スピリット1体を破壊する」（数が同じ1体：条件の違う2種類から1体）
  if ((m = x.match(/^(.*?)相手のスピリット1体か、(.*?)相手の(?:⟦極⟧スピリット|アルティメット)1体を(破壊する|手札に戻す|疲労させる|デッキの下に戻す|重疲労させる)$/)) && (ACT[m[3]] || m[3] === "重疲労させる")) {
    const fa = parseDesc(m[1]), fb = parseDesc(m[2]); if (!fa || !fb) return null;
    const sel = {op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {spu: true, anyOf: [fa, Object.assign({ult: true}, fb)]}};
    const r = sentence("相手のスピリット1体を" + m[3]); if (!r || r[0].op !== "sel") return null;
    return [sel].concat(r.slice(1));
  }
  if ((m = x.match(/^(.*?)相手のスピリット(\d+)体か、(.*?)相手の(?:⟦極⟧スピリット|アルティメット)(\d+)体を(破壊する|手札に戻す|疲労させる|デッキの下に戻す)$/)) && ACT[m[5]] && m[2] !== m[4]) {  // 6期 SD28-X01：どちらか一方を選ぶ
    const fa = parseDesc(m[1]), fb = parseDesc(m[3]); if (!fa || !fb) return null;
    const A = [{op: "sel", who: "op", type: "spirit", n: +m[2], upto: false, chooser: "me", f: fa}, {op: "act", what: ACT[m[5]], tgt: "sel"}], B = [{op: "sel", who: "op", type: "spirit", n: +m[4], upto: false, chooser: "me", f: Object.assign({ult: true}, fb)}, {op: "act", what: ACT[m[5]], tgt: "sel"}];
    return [{op: "choice", q: "どちらにする？", a: `相手のスピリット${m[2]}体`, b: `相手のアルティメット${m[4]}体`, skipA: A.length + 1}].concat(A, [{op: "jump", n: B.length}], B);
  }
  if (SPLIT_ON && /^(?:左右|右|左)?合体条件[:：]/.test(x)) return [];  // 本文に続けて書かれた合体条件（engine.js fuseCondOf が元の文から読む。6期 SD27-006）
  if ((m = x.match(/^(このターン中|このバトル中)、自分の手札にある(.*?)(スピリット|マジック|ネクサス)カードすべてをコスト(\d+)として扱う$/))) { const f = parseDesc(m[2]); return f && [{op: "turnRule", r: Object.assign({k: "costSet", who: "me", v: +m[4], type: {スピリット: "spirit", マジック: "magic", ネクサス: "nexus"}[m[3]], f}, m[1] === "このバトル中" ? {battle: true} : {}), text: x}]; }  // 6期 BS30-047
  if (SPLIT_ON && (m = x.match(/^(自分の(?:手札|トラッシュ)にある)、?(.*?)スピリットカード\/(アルティメットカード\/)?ブレイヴカード(\d+枚を、?コストを支払わずに召喚(?:する|できる))$/))) {  // 6期 BS30-075・BSC16-023：ブレイヴカードも
    const r = sentence(m[1] + m[2] + "スピリットカード" + m[4]); if (r && r[0] && (r[0].op === "hsel" || r[0].op === "tsel")) return [Object.assign({}, r[0], {f: Object.assign({}, r[0].f, {braveOk: true}, m[3] ? {spu: true} : {})})].concat(r.slice(1)); }
  if (SPLIT_ON && (m = x.match(/^(自分の(?:手札|トラッシュ)にある)、(.+)$/))) { const r = sentence(m[1] + m[2]); if (r) return r; }  // 「手札にある、〜」の読点
  if (SPLIT_ON && (m = x.match(/^自分の手札(かトラッシュ)?にある((?:\[[^\]\[]+\]と?)+)1枚ずつを、?コストを支払わずに召喚(する|できる)$/))) return [].concat(...m[2].match(/\[[^\]]+\]/g).map(y => [{op: "hsel", f: {names: [y.slice(1, -1)]}, type: null, n: 1, upto: m[3] === "できる", alsoTrash: !!m[1]}, {op: "summon", tgt: "sel", how: "召喚", free: true}]));  // 6期 SJ14-12：名前ごとに1枚ずつ
  if (SPLIT_ON && (m = x.match(/^自分の手札にある([赤紫緑白黄青](?:\/[赤紫緑白黄青])*)のカードがバースト条件を満たした時、そのバーストを手札から発動できる$/))) return [{op: "flag", tgt: "rule", who: "me", k: "burstFromHand", v: m[1].replace(/\//g, ""), dur: "static"}];  // 7期 BS38「赤/青のカード」  // 6期 BS28-054 ほか
  if (SPLIT_ON && (m = x.match(/^自分の(手札\/)?手元(?:の|にある)、?(.+)$/))) { const r = sentence("自分の手札にある" + m[2]); if (r && r[0] && r[0].op === "hsel") { if (!m[1]) r[0] = Object.assign({}, r[0], {f: Object.assign({}, r[0].f, {temoto: true})}); return r; } }  // 6期 BSC16-X03：手元（手札/手元は手札のカードすべて）
  if (SPLIT_ON && (m = x.match(/^自分の((?:\[[^\]\[]+\]\/?)+)すべてをLv(\d)として扱う$/))) return [{op: "flag", tgt: "rule", who: "me", k: "nexusLvAs", v: +m[2], f: {names: m[1].match(/\[[^\]]+\]/g).map(y => y.slice(1, -1))}, dur: "static"}];  // 6期 BSC19-X02（名前を指定したネクサス）
  if ((m = x.match(/^この効果で(.*?)(?:スピリット\/アルティメット|⟦両⟧スピリット|スピリット)が消滅した(?:時|とき)、(.+)$/))) { const f = parseDesc(m[1]), r = sentence(m[2]); if (f && r && !r.some(t => t.op === "note")) { if (/アルティメット|⟦両⟧/.test(x)) f.spu = true; return [{op: "if", c: {t: "sel_gone", f}, skip: r.length}].concat(r); } }  // 部品 sel_gone（6期 BS26-074）：この効果で（コアを外した）f に合うものが場を離れていたら
  if ((m = x.match(/^このマジックカードを(自分|相手)のターンで使用した(?:時|とき)、(?:さらに、?)?(.+)$/))) { const r = sentence(m[2]); if (r && !r.some(t => t.op === "note")) return [{op: "if", c: {t: "turn_of", who: WHO[m[1]]}, skip: r.length}].concat(r); }  // 6期 SD23-012
  if ((m = x.match(/^自分のトラッシュにある、?(.*?)(スピリット|ネクサス|マジック)カードすべてを手札に戻す$/))) { const f = parseDesc(m[1]); if (f) return [{op: "tsel", f, type: {スピリット: "spirit", ネクサス: "nexus", マジック: "magic"}[m[2]], n: 99, upto: false}, {op: "act", what: "bounce", tgt: "sel"}]; }  // 7期 BS33-064
  if ((m = x.match(/^自分の(.*?)スピリットすべてのコアの数は、相手によってLv1コストより少なくならない$/))) { const f = parseDesc(m[1]); return f && [{op: "flag", tgt: "all", who: "me", k: "coreFloorLv1Op", f, dur: "static"}]; }  // 7期 BS34-040
  if ((m = x.match(/^このスピリットは系統[:：]「([^」]+)」を得る$/))) return [{op: "flag", tgt: "self", k: "famAs", v: m[1], dur: "static"}];  // 7期 BS34-026
  if ((m = x.match(/^(.*?)自分の(.*?)(⟦両⟧)?スピリットすべてのコアの数は、相手によって(\d+)個以下にならない$/))) { const f = parseDesc(m[1] + m[2] + (m[3] || "")); return f && [{op: "flag", tgt: "all", who: "me", k: "coreFloorN", v: +m[4] + 1, f, dur: "static"}]; }  // 7期 BS33-026・051
  if ((m = x.match(/^自分のライフが(\d+)になるように、?ボイドからコアを(?:自分のライフに)?置く$/))) return [{op: "addcore", from: "void", to: "life", untilN: +m[1]}];  // 部品 addcore の untilN（7期 BS33-049）
  if ((m = x.match(/^(?:そうした時、)?自分は、?手札が(\d+)枚以下になるように破棄する$/))) return [{op: "hand", who: "me", n: 0, until: +m[1], to: "trash"}];  // 7期 BS35-084
  if (/^このターン中、(?:その(?:⟦両⟧)?スピリット(?:すべて)?|それら?)は、?可能ならアタックする$/.test(x)) return [{op: "flag", tgt: "sel", k: "mustAttack", dur: "turn"}];  // 7期 BS35-094
  if ((m = x.match(/^(.*?)相手の(.*?)(⟦両⟧)?スピリットすべてのコア(\d+)個ずつを(?:相手の)?(リザーブ|トラッシュ)に置く$/))) { const f = parseDesc(m[1] + m[2] + (m[3] || "")); return f && [{op: "sel", who: "op", type: "spirit", all: true, f}, {op: "rmcore", tgt: "sel", n: +m[4], to: ZONE[m[5]], keepSoul: false}]; }  // 7期 BS35-090
  if ((m = x.match(/^(このターン中|このバトル中)、(.*?)自分の(.*?)(⟦両⟧)?スピリット1体は(.+)$/))) { const f = parseDesc(m[2] + m[3] + (m[4] || "")), r = f && sentence(m[1] + "、それは" + m[5]); if (r && !r.some(t => t.op === "note")) return [{op: "sel", who: "me", type: "spirit", n: 1, upto: false, chooser: "me", f}].concat(r); }  // 7期 BS35-X04
  if ((m = x.match(/^(このターン中|このバトル中)、([^、]+(?:体|つ)につき)、(.+)$/))) { const r = sentence(m[2] + "、" + m[1] + "、" + m[3]); if (r && !r.some(t => t.op === "note")) return r; }  // 7期 BS35-X05
  if ((m = x.match(/^お互い、手札が(\d+)枚以下になるように、相手、自分の順番で破棄する$/))) return [{op: "hand", who: "op", n: 0, until: +m[1], to: "trash"}, {op: "hand", who: "me", n: 0, until: +m[1], to: "trash"}];  // 7期 BS35-059
  if (/^相手は、手札にあるマジックカードを使用できない$/.test(x)) return [{op: "flag", tgt: "rule", who: "op", k: "magicBanTurn", dur: "static"}];  // 7期 BS35-062（『アタック時』ならバトルの間）
  if ((m = x.match(/^(.*?)相手の(.*?)(⟦両⟧)?スピリット1体のコアすべてを(?:相手の)?(リザーブ|トラッシュ)に置く$/))) { const f = parseDesc(m[1] + m[2] + (m[3] || "")); return f && [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f}, {op: "rmcore", tgt: "sel", until: 0, to: ZONE[m[4]], keepSoul: false}]; }  // 7期 BS35-021
  if ((m = x.match(/^相手は、相手の手札が(\d+)枚以下になるように(?:相手の手札を)?破棄する$/))) return [{op: "hand", who: "op", n: 0, until: +m[1], to: "trash"}];  // 7期 BS33-070
  if ((m = x.match(/^(このターン中|このバトル中)、(相手|自分|お互い)の(.*?)(⟦両⟧)?スピリットすべてをLv(\d+)にする$/))) { const f = parseDesc(m[3]); if (f) { if (m[4]) f.spu = true; return [{op: "sel", who: WHO[m[2]], type: "spirit", all: true, f}, {op: "flag", tgt: "sel", k: "lvAs", v: +m[5], dur: m[1] === "このバトル中" ? "battle" : "turn"}]; } }  // 7期 BS33-069
  if ((m = x.match(/^(このターン中|このバトル中)、(.*?)自分の(.*?)(⟦両⟧)?スピリット(1体|すべて)は破壊されない$/))) { const f = parseDesc(m[2] + m[3]); if (f) { if (m[4]) f.spu = true; const d = m[1] === "このターン中" ? "turn" : "battle"; return [m[5] === "1体" ? {op: "sel", who: "me", type: "spirit", n: 1, upto: false, chooser: "me", f} : {op: "sel", who: "me", type: "spirit", all: true, f}].concat(["noBpDestroy", "noFxDestroy"].map(k => ({op: "flag", tgt: "sel", k, dur: d}))); } }  // 7期 BS33-069
  if ((m = x.match(/^バトルしている相手の(.*?)(⟦両⟧)?スピリットすべてをBP-(\d+)する$/))) { const f = parseDesc(m[1]); if (f) { if (m[2]) f.spu = true; return [{op: "bpall", who: "op", f: Object.assign(f, {battle: "any"}), d: -m[3]}]; } }  // 7期 BS33-069（常時：相手の場のカードに効く bpall）
  if ((m = x.match(/^(お互い|自分|相手)は?、ボイドからライフにコアを増やすことができない$/))) return [{op: "flag", tgt: "rule", who: {お互い: "both", 自分: "me", 相手: "op"}[m[1]], k: "noVoidLife", dur: "static"}];  // 決まり noVoidLife（7期 BS33-067）
  if ((m = x.match(/^ターンで最初のバトルの間、(.+)$/))) { const r = sentence("このバトル中、" + m[1]); return r && !r.some(t => t.op === "note") ? [{op: "if", c: {t: "first_battle"}, skip: r.length}].concat(r) : null; }  // 6期 BS24-007
  if (/^相手が効果でドローするとき、1枚しかドローできない$/.test(x)) return [{op: "flag", tgt: "rule", who: "op", k: "drawMax1", dur: "static"}];  // 6期 BS29-068
  if (/^自分はゲームに勝利する$/.test(x)) return [{op: "winGame"}];  // 6期 BSC16-034
  if (/^このターン終了後、自分のターンを行う$/.test(x)) return [{op: "extraTurn"}];  // 6期 BS24-X01
  if ((m = x.match(/^自分の(スピリット|フィールド)からコア(\d+)個を自分のライフに置(く|ける)$/))) return (m[3] === "ける" ? [{op: "may", what: "自分の場のコアをライフに置く"}] : []).concat([{op: "coreTake", who: "me", from: [m[1] === "スピリット" ? "field" : "fieldAll"], n: +m[2], to: "life"}]);  // 6期 BS24-109
  if ((m = x.match(/^(自分|相手)のフィールドのコア(\d+)個を(?:自分の|相手の)?(リザーブ|トラッシュ|ボイド)に置く$/))) return [{op: "coreTake", who: WHO[m[1]], from: ["fieldAll"], n: +m[2], to: ZONE[m[3]]}];  // 4期
  if ((m = x.match(/^(相手|お互い)は、?マジックを使用できない$/))) return [{op: "flag", tgt: "rule", who: m[1] === "相手" ? "op" : "both", k: "magicRule", v: {all: true}, dur: "static"}];  // 4期
  if ((m = x.match(/^お互いのデッキは、?(相手のスピリット\/ネクサス\/マジックの効果では、)?ターンに(\d+)枚までしか破棄されない$/))) return [{op: "flag", tgt: "rule", who: "both", k: "millCap", v: +m[2], all: !m[1], dur: "static"}];  // 4期（all：自分の効果の破棄も数える）
  if (/^(?:その|指定した)スピリットは可能ならば必ずアタックする$/.test(x)) return [{op: "flag", tgt: "sel", k: "mustAttack", dur: "turn"}];  // 4期
  if ((m = x.match(/^自分のトラッシュにある(.*?)カード(\d+)枚を手札に戻す$/))) { const f = parseDesc(m[1]); if (f) return [{op: "tsel", f, type: null, n: +m[2], upto: false}, {op: "act", what: "bounce", tgt: "sel"}]; }  // 4期（読めない絞りは下の汎用に回す）
  if ((m = x.match(/^(このターン中、)?自分のスピリットの【粉砕】(?:\/【大粉砕】)?で破棄するカードを\+(\d+)枚する$/))) return m[1] ? [{op: "turnRule", r: {k: "funsaiPlus", who: "me", v: +m[2]}, text: "このターン中、【粉砕】で破棄するカードを+" + m[2] + "枚する"}] : [{op: "flag", tgt: "rule", who: "me", k: "funsaiPlus", v: +m[2], dur: "static"}];  // 4期
  if (/^自分のバーストは(?:相手の効果で)?破棄されない$/.test(x)) return [{op: "flag", tgt: "rule", who: "me", k: "burstKeep", dur: "static"}];  // 部品 flag burstKeep：自分のバーストは効果で破棄されない（6期 CP14-X22）
  if ((m = x.match(/^(自分|相手)のバースト1つを破棄する$/))) return [{op: "burstDiscard", who: WHO[m[1]]}];  // 4期
  if ((m = x.match(/^相手のバースト1つの内容を見て、([赤紫緑白黄青])以外のカードのとき、そのバーストを破棄する$/))) return [{op: "burstDiscard", who: "op", notColor: m[1]}];  // 7期 BS36-054
  if (/^自分の手札を好きなだけ破棄する$/.test(x)) return [{op: "hsel", f: {}, type: null, n: 99, upto: true}, {op: "act", what: "discard", tgt: "sel"}];  // 7期 BS36-054
  if ((m = x.match(/^その破棄したカード1枚につき、(.+)$/))) { const r = sentence(m[1]); return r && !r.some(t => t.op === "note") ? [{op: "count", what: "sel", per: 1}].concat(r.map(t => Object.assign({mult: true}, t))) : null; }  // 7期 BS36-054（直前に破棄した手札の枚数）
  if ((m = x.match(/^(自分|相手)のバースト1つを手札に戻す$/))) return [{op: "burstDiscard", who: WHO[m[1]], to: "hand"}];  // 6期 BSC15-007
  if ((m = x.match(/^(?:自分の)?手札にある(?:バースト効果を持つ)?(.*?)カード1枚を(?:バーストとして)?セット(する|できる)$/))) { const f = parseDesc(m[1]) || null; if (!f) return null; f.hasBurst = true; return [{op: "hsel", f, type: null, n: 1, upto: m[2] === "できる"}, {op: "burstSet", from: "sel"}]; }  // 4期
  if (/^(?:このバトル中、)?相手はバーストを発動できない$/.test(x)) return [{op: "battleRule", k: "noBurst", text: "このバトル中、相手はバーストを発動できない"}];  // 4期（『アタック時』に与える文）
  if ((m = x.match(/^このスピリットをバーストとしてセット(する|できる)$/))) return (m[1] === "できる" ? [{op: "may", what: "このスピリットをバーストとしてセット"}] : []).concat([{op: "burstSet", from: "self"}]);  // 4期
  if (/^(?:その後、)?この(?:スピリット|ネクサス)は手札に戻る$/.test(x)) return [{op: "act", what: "bounce", tgt: "self"}];  // 4期（破壊時は トラッシュから）
  if (/^お互いのデッキは破棄されない$/.test(x)) return [{op: "flag", tgt: "rule", who: "both", k: "noMill", dur: "static"}];  // 4期
  if ((m = x.match(/^(自分|お互い)のライフは、ターンごとに、?(.*?)(?:相手の)?スピリット1体から(?:は)?1までしか減らされない$/)) && m[2]) { const f = parseDesc(m[2]); if (f) return [{op: "flag", tgt: "rule", who: m[1] === "自分" ? "me" : "both", k: "lifePerSpirit", f, dur: "static"}]; }  // 5期：シンボル2つ以上のスピリット1体から1まで
  if ((m = x.match(/^(このターン中|このバトル中)、(自分|お互い)のライフは1しか減らない$/))) return [{op: "flag", tgt: "rule", who: m[2] === "自分" ? "me" : "both", k: "lifePerAtk", dur: m[1] === "このバトル中" ? "battle" : "turn"}];  // 7期 BS33-079（アタックで減るライフを1までにする。推定：効果で減るライフはそのまま）
  if (/^お互いのデッキは破棄されず、お互いのライフは、アタックごとにスピリット1体から1(?:まで)?しか減らない$/.test(x)) return [{op: "flag", tgt: "rule", who: "both", k: "noMill", dur: "static"}, {op: "flag", tgt: "rule", who: "both", k: "lifePerAtk", dur: "static"}];  // 7期 BS43-RV003 ほか
  if (/^お互いのライフは、アタックごとにスピリット1体から1(?:まで)?しか減らない$/.test(x)) return [{op: "flag", tgt: "rule", who: "both", k: "lifePerAtk", dur: "static"}];  // 6期 SD24-012
  if (/^お互いのライフは、ターンごとにスピリット1体から1までしか減らされない$/.test(x)) return [{op: "flag", tgt: "rule", who: "both", k: "lifePerSpirit", dur: "static"}];  // 4期
  if ((m = x.match(/^(?:(このターン中|このバトル中)、)?(.*?)(相手|自分|お互い)の(.*?)(スピリット\/ネクサス|スピリット|ネクサス)すべてを(.+)$/))) {
    const f = parseDesc(m[2] + m[4]);
    const rest = f && sentence((m[1] ? m[1] + "、" : "") + "それらを" + m[6]);
    if (rest) return [{op: "sel", who: WHO[m[3]], type: TYPE[m[5]], all: true, f}].concat(rest);
  }
  // 「〜の自分のネクサス1つを疲労させる」のように、選んですぐ処理する
  if ((m = x.match(/^(.*?)(相手|自分か相手|自分)の(.*?)(スピリット\/ネクサス|スピリット|ネクサス)(\d+)(?:体|つ)を(.+)$/)) && !/につき、/.test(m[3]) && (ACT[m[6]] || ACT[m[6].replace(/できる$/, "する")])) {
    const f = parseDesc(m[1] + m[3]); if (!f) return null; const may = !ACT[m[6]];
    return [{op: "sel", who: WHO[m[2]], type: TYPE[m[4]], n: +m[5], upto: may, chooser: "me", f}, {op: "act", what: ACT[m[6]] || ACT[m[6].replace(/できる$/, "する")], tgt: "sel"}];
  }
  // デッキのオープン
  if ((m = x.match(/^自分のデッキの上から(\d+)枚をオープン(する|できる)$/))) return [{op: "open", n: +m[1]}];
  if ((m = x.match(/^その中の(.+?カード\d+枚)と、(.+?カード\d+枚)を手札に加える$/))) { const a = sentence(`その中の${m[1]}を手札に加える`), b = a && sentence(`その中の${m[2]}を手札に加える`); if (b) return a.concat(b); }
  if ((m = x.match(/^その中の(.*?)、?(スピリット|ネクサス|マジック)カードと(スピリット|ネクサス|マジック)カード(\d+)枚ずつを手札に加える$/))) { const a = sentence(`その中の${m[1]}${m[2]}カード${m[4]}枚を手札に加える`), b = a && sentence(`その中の${m[1]}${m[3]}カード${m[4]}枚を手札に加える`); if (b) return a.concat(b); }
  if ((m = x.match(/^その中の(.*?)((?:(?:スピリット|ネクサス|マジック|ブレイヴ)カード\/?)*|カード)(\d+枚(?:まで)?|すべて)を(手札に加える|破棄する|(コストを支払わずに)?(召喚|配置|召喚\/配置)(する|できる))$/)) && m[2]) {
    const f = parseDesc(m[1]); if (!f) return null;
    const types = [...m[2].matchAll(/(スピリット|ネクサス|マジック|ブレイヴ)/g)].map(y => ({スピリット: "spirit", ネクサス: "nexus", マジック: "magic", ブレイヴ: "spirit"})[y[1]]).filter((t, i, a) => a.indexOf(t) === i);
    const all = m[3] === "すべて", n = all ? 99 : parseInt(m[3]), upto = all || /まで/.test(m[3]) || m[7] === "できる";
    const hasBrave = /ブレイヴ/.test(m[2]);  // ブレイヴカードを含む：種類ごとの絞り（anyOf）にする
    const pk = hasBrave ? {op: "pick", f: {anyOf: m[2].split("/").filter(Boolean).map(w => Object.assign({}, f, w.startsWith("ブレイヴ") ? {brave: true} : {kindIs: {スピリット: "spirit", ネクサス: "nexus", マジック: "magic"}[w.replace("カード", "")]}))}, type: null, n, upto, to: m[4] === "破棄する" ? "trash" : m[4] === "手札に加える" ? "hand" : "sel"}
      : {op: "pick", f, type: types.length === 1 ? types[0] : null, types: types.length > 1 ? types : undefined, n, upto, to: m[4] === "破棄する" ? "trash" : m[4] === "手札に加える" ? "hand" : "sel"};
    return pk.to === "sel" ? [pk, {op: "summon", tgt: "sel", how: m[6] === "配置" ? "配置" : "召喚", free: !!m[5]}] : [pk];
  }
  if ((m = x.match(/^その中の(.*?)(スピリット|ネクサス|マジック)?カード(\d+)枚を(手札に加える|破棄する)$/))) {
    const f = parseDesc(m[1]); if (!f) return null;
    return [{op: "pick", f, type: {スピリット: "spirit", ネクサス: "nexus", マジック: "magic"}[m[2]] || null, n: +m[3], to: m[4] === "破棄する" ? "trash" : "hand"}];
  }
  if ((m = x.match(/^それが(.*?)(スピリット|ネクサス|マジック)?カードなら手札に加える$/))) {
    const f = parseDesc(m[1]); if (!f) return null;
    return [{op: "pick", f, type: {スピリット: "spirit", ネクサス: "nexus", マジック: "magic"}[m[2]] || null, n: 1, to: "hand", auto: true}];
  }
  if ((m = x.match(/^(?:残りは|オープンしたカードは)(?:好きな順で)?デッキの(下|上か下)に戻す$/))) return [{op: "rest"}];
  if (/^残りは破棄する$/.test(x)) return [{op: "rest", to: "trash"}];
  // 選んだ対象への処理
  if ((m = x.match(/^それら?を(.+)$/)) && ACT[m[1]]) return [{op: "act", what: ACT[m[1]], tgt: "sel"}];
  if ((m = x.match(/^(このターン中|このバトル中)、それら?をBP([+-])(\d+)する$/))) return [{op: "bp", tgt: "sel", d: (m[2] === "-" ? -1 : 1) * m[3], dur: m[1] === "このターン中" ? "turn" : "battle"}];
  if ((m = x.match(/^このスピリットのコア(\d+)個を(?:自分の)?(リザーブ|トラッシュ|ボイド)に置く$/))) return [{op: "rmcore", tgt: "self", n: +m[1], to: ZONE[m[2]], keepSoul: false}];
  if ((m = x.match(/^それら?の(ソウルコア以外の)?コア(\d+)個(?:ずつ)?を(リザーブ|トラッシュ|ボイド)に置く$/))) return [{op: "rmcore", tgt: "sel", n: +m[2], to: ZONE[m[3]], keepSoul: !!m[1]}];
  if ((m = x.match(/^それら?の(ソウルコア以外の)?コアが(\d+)個になるように(リザーブ|トラッシュ|ボイド)に置く$/))) return [{op: "rmcore", tgt: "sel", until: +m[2], to: ZONE[m[3]], keepSoul: !!m[1]}];
  if ((m = x.match(/^それら?のコアすべてを(リザーブ|トラッシュ|ボイド)に置く$/))) return [{op: "rmcore", tgt: "sel", until: 0, to: ZONE[m[1]], keepSoul: false}];
  if ((m = x.match(/^ボイドからコア(\d+)個(?:ずつ)?をそれら?に置く$/))) return [{op: "addcore", from: "void", n: +m[1], to: "sel"}];
  if ((m = x.match(/^自分のトラッシュの(ソウルコア以外の)?コア(\d+)個(?:まで)?を(それ|このスピリット)に置(?:く|ける)$/))) return [{op: "addcore", from: "trash", n: +m[2], to: m[3] === "それ" ? "sel" : "self"}];
  // 自分・このカード
  if ((m = x.match(/^(\d+)枚ドローする$/))) return [{op: "draw", n: +m[1]}];
  if ((m = x.match(/^ドローの枚数を\+(\d+)枚する$/))) return [{op: "draw", n: +m[1]}];
  if ((m = x.match(/^このターン中、(.*?)自分の((?:⟦両⟧)?スピリット)1体をBP\+自BPする$/))) { const r = sentence(`このターン中、${m[1]}自分の${m[2]}1体をBP+1000する`); if (r && r.length === 2 && r[1].op === "bp") return [{op: "selSrc"}, {op: "selSave"}, r[0], Object.assign({}, r[1], {d: undefined, dBpOf: "sel0"})]; }  // 部品 bp dBpOf（2期 BS08-030 と同じ。6期 BS25-026）
  if (/^\[[^\]]+\]はデッキに何枚でも入れることができる$/.test(x)) return [{op: "flag", tgt: "self", k: "deckAny", dur: "static"}];  // デッキを組むときの決まり（engine.js checkDeck が見る。BSC19-001）
  if ((m = x.match(/^コアステップで得られるコアを\+(\d+)個する$/))) return [{op: "addcore", from: "void", n: +m[1], to: "reserve"}];  // 『自分のコアステップ』の効果（6期 BS25-038）
  if ((m = x.match(/^(.+?いる)とき、((?:ドローの枚数を|コアステップで得られるコアを)\+\d+(?:枚|個)する)$/))) { const c = parseCond(m[1]), r = sentence(m[2]); if (c && r) return [{op: "if", c, skip: r.length}].concat(r); }  // 条件つきのドロー・コアステップ（6期 BS25-038）
  if ((m = x.match(/^ドロー後、(?:自分は)?手札(\d+)枚をデッキの下に戻す$/))) return [{op: "hand", n: +m[1], to: "deck_bottom"}];
  if ((m = x.match(/^ドロー後、(?:自分は)?手札(\d+)枚を破棄する$/))) return [{op: "hand", n: +m[1], to: "trash"}];
  if ((m = x.match(/^自分のデッキの上から(\d+)枚を破棄する$/))) return [{op: "selfmill", n: +m[1]}];
  if ((m = x.match(/^ボイドからコア(\d+)個を、このスピリットか自分のリザーブに置く$/))) return [{op: "addcore", from: "void", n: +m[1], to: "self"}];
  if ((m = x.match(/^自分のリザーブのソウルコア以外のコア(\d+)個をライフに置(く|ける)$/))) { const t = {op: "rsv2life", n: +m[1]}; return m[2] === "ける" ? [{op: "may", what: "リザーブのコアをライフに置く"}, t] : [t]; }
  if ((m = x.match(/^相手は、相手の手札(\d+)枚をデッキの下に戻す$/))) return [{op: "hand", who: "op", n: +m[1], to: "deck_bottom"}];
  if ((m = x.match(/^相手は、相手の手札(\d+)枚を破棄する$/))) return [{op: "hand", who: "op", n: +m[1], to: "trash"}];
  if ((m = x.match(/^相手の手札(\d+)枚をランダムに破棄する$/))) return [{op: "hand", who: "op", n: +m[1], to: "trash", random: true}];
  if (/^その効果発揮後、そのカードを手札に戻せる$/.test(x)) return [{op: "may", what: "そのマジックを手札に戻す"}, {op: "magicback"}];
  if ((m = x.match(/^この(スピリット|ネクサス)をデッキの下に戻す$/))) return [{op: "act", what: "deck_bottom", tgt: "self"}];
  if ((m = x.match(/^自分の手札にある「([^」]+)」(\d+)枚を、?コストを支払わずに(召喚|配置)(する|できる)$/))) return [{op: "hsel", f: {nameHas: m[1]}, type: null, n: +m[2], upto: m[4] === "できる"}, {op: "summon", tgt: "sel", how: m[3], free: true}];
  // 4期：「自分の手札（トラッシュ）にある〜カードN枚（N枚まで・を好きなだけ）を、コストを支払わずに召喚（配置）する／できる」
  if ((m = x.match(/^(?:その後、)?自分の手札にある(.*?)(スピリット|ブレイヴ)カード(\d+)枚を召喚(する|できる)$/))) { const f = parseDesc(m[1]); if (f) { if (m[2] === "ブレイヴ") f.brave = true; return [{op: "hsel", f, type: "spirit", n: +m[3], upto: m[4] === "できる"}, {op: "summon", tgt: "sel", how: "召喚"}]; } }  // 6期 BS28-081・BS28-015：手札から（コストを払って）召喚
  if ((m = x.match(/^(?:その後、)?自分の(手札|トラッシュ)にある(?:\[([^\]]+)\]|(.*?)(スピリット|ネクサス|ブレイヴ)カード)(?:(\d+)枚(まで)?|を好きなだけ)を?、?コストを支払わずに(召喚|配置)(する|できる)$/))) {
    const f = m[2] ? {nameHas: m[2]} : parseDesc(m[3]); if (!f) return null;
    if (m[4] === "ブレイヴ") f.brave = true;
    const n = m[5] ? +m[5] : 99, upto = m[8] === "できる" || !!m[6] || !m[5];
    return [{op: m[1] === "手札" ? "hsel" : "tsel", f, type: m[4] === "ネクサス" ? "nexus" : m[2] ? null : "spirit", n, upto}, {op: "summon", tgt: "sel", how: m[7], free: true}];
  }
  // 4期の残り（2026-12-13）：トラッシュ/手札から召喚（コストを払う）・トラッシュから手札へ・ネクサスへコア・BP合計まで破壊・コアを1個だけ残す
  if ((m = x.match(/^(?:その後、)?自分の(手札|トラッシュ)にある(.*?)(スピリット|ネクサス|ブレイヴ)カード(\d+)枚を、?(召喚|配置)(する|できる)$/))) { const f = m[2] === "" ? {} : parseDesc(m[2]); if (f) { if (m[3] === "ブレイヴ") f.brave = true; return [{op: m[1] === "手札" ? "hsel" : "tsel", f, type: m[3] === "ネクサス" ? "nexus" : "spirit", n: +m[4], upto: m[6] === "できる"}, {op: "summon", tgt: "sel", how: m[5]}]; } }
  if ((m = x.match(/^自分のトラッシュにある(.*?)(スピリット|ネクサス|マジック|ブレイヴ)カード(\d+)枚を手札に戻す$/))) { const f = m[1] === "" ? {} : parseDesc(m[1]); if (f) { if (m[2] === "ブレイヴ") f.brave = true; return [{op: "tsel", f, type: m[2] === "ブレイヴ" ? "spirit" : {スピリット: "spirit", ネクサス: "nexus", マジック: "magic"}[m[2]], n: +m[3], upto: false}, {op: "act", what: "bounce", tgt: "sel"}]; } }
  if ((m = x.match(/^ボイドからコア(\d+)個を自分のフィールドに置く$/))) return [{op: "sel", who: "me", type: "both", n: 1, upto: false, chooser: "me", f: {}}, {op: "addcore", from: "void", n: +m[1], to: "sel"}];  // 7期 BS33-070：自分のスピリットかネクサス1つに置く（分けて置くのは扱わない：推定）
  if ((m = x.match(/^ボイドからコア(\d+)個を自分のネクサス1つに置く$/))) return [{op: "sel", who: "me", type: "nexus", n: 1, upto: false, chooser: "me", f: {}}, {op: "addcore", from: "void", n: +m[1], to: "sel"}];
  if ((m = x.match(/^BP合計(\d+)まで相手のスピリットを好きなだけ破壊する$/))) return [{op: "sel", who: "op", type: "spirit", n: 99, upto: true, chooser: "me", f: {}, sum: {k: "bp", max: +m[1]}}, {op: "act", what: "destroy", tgt: "sel"}];
  if (/^相手のスピリット1体のコアを、1個だけになるように相手のリザーブに置く$/.test(x)) return [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {}}, {op: "rmcore", until: 1, to: "reserve"}];
  if ((m = x.match(/^(.*?)自分のスピリットをブロックしている相手のスピリットすべてのコアは、1個より少なくならない$/))) { const g = parseDesc(m[1]); return g && [{op: "flag", tgt: "all", who: "op", k: "coreFloorAll", f: {blockingAtk: g}, dur: "static"}]; }
  if ((m = x.match(/^▲ソウル指定数▲(\d+)$/))) return [{op: "alt", c: {t: "soul_paid"}, patch: {op: "sel", n: +m[1]}}];  // 7期 BS34-078
  if ((m = x.match(/^自分が相手の⟦[両極]⟧スピリット1体を対象としたマジックカードを使用した(?:とき|時)、その対象を(\d+)体にする$/))) return [{op: "turnRule", r: {k: "magicTgtN", who: "me", v: +m[1], battle: true}, text: `このバトル中、相手のスピリット/アルティメット1体を対象とした自分のマジックの対象を${m[1]}体にする`}];  // 6期【分散】『このスピリットのバトル時』（推定：対象を指定する時に数を増やす）
  if (/^(?:お互いの効果で、)?このスピリットのコアは0個にならない$/.test(x)) return [{op: "flag", tgt: "self", k: "coreFloorAll", dur: "static"}];  // 6期（engine rmcore の coreFloorAll）
  if (/^このスピリットのコアは相手の効果では移動できない$/.test(x)) return [{op: "flag", tgt: "self", k: "noOpCoreMove", dur: "static"}];
  if ((m = x.match(/^このスピリットと、自分の「([^」]+)」すべてのコアは相手の効果では1個より少なくならない$/))) return [{op: "flag", tgt: "self", k: "coreFloor", dur: "static"}, {op: "flag", tgt: "all", who: "me", k: "coreFloor", f: {nameHas: m[1]}, dur: "static"}];
  if ((m = x.match(/^このターン中、(.*?)自分のスピリットすべては、BP比べで相手のスピリットに破壊された時、手札に戻る$/))) { const f = parseDesc(m[1]); return f && [{op: "sel", who: "me", type: "spirit", all: true, f}, {op: "flag", tgt: "sel", k: "bpDieToHand", dur: "turn"}]; }
  if ((m = x.match(/^(\d+)枚ドローできる$/))) return [{op: "may", what: `${m[1]}枚ドローする`}, {op: "draw", n: +m[1]}];
  if ((m = x.match(/^(\d+)枚ドローした後、(?:自分は)?手札(\d+)枚を(?:好きな順で)?デッキの下に戻す$/))) return [{op: "draw", n: +m[1]}, {op: "hand", n: +m[2], to: "deck_bottom"}];
  if (/^相手のリザーブのコアすべてを相手のトラッシュに置く$/.test(x)) return [{op: "rsvmove", who: "op", to: "trash"}];
  if (/^自分のトラッシュ(?:の|にある)コアすべてを、?このスピリットに置く$/.test(x)) return [{op: "addcore", from: "trash", n: 99, to: "self"}];  // 7期 BS34-X01
  if ((m = x.match(/^(系統[:：]「.+」を持たない(?:⟦両⟧)?スピリット)すべてを(.+)$/))) return sentence("お互いの" + m[1] + "すべてを" + m[2]);  // 7期 BS34-X06（自分のも含む）
  if (/^自分のトラッシュのコアすべてを自分のリザーブに置く$/.test(x)) return [{op: "addcore", from: "trash", n: 99, to: "reserve"}];
  if ((m = x.match(/^自分のトラッシュ(?:の|にある)(ソウルコア以外の)?コア(\d+)個を(?:自分の)?(ライフ|リザーブ)に置(く|ける)$/))) return [{op: "addcore", from: "trash", n: +m[2], to: ZONE[m[3]], keepSoul: !!m[1]}];
  if ((m = x.match(/^ボイドからコア(\d+)個を(このスピリット|このネクサス|自分のリザーブ|自分のトラッシュ|自分のライフ)に置(?:く|ける)$/)))
    return [{op: "addcore", from: "void", n: +m[1], to: {"このスピリット": "self", "このネクサス": "self", "自分のリザーブ": "reserve", "自分のトラッシュ": "trash", "自分のライフ": "life"}[m[2]]}];
  if ((m = x.match(/^(?:(このターン中|このバトル中)、)?このスピリットをBP([+-])(\d+)する$/)))
    return [{op: "bp", tgt: "self", d: (m[2] === "-" ? -1 : 1) * m[3], dur: m[1] ? (m[1] === "このターン中" ? "turn" : "battle") : "static"}];
  if (SPLIT_ON && (m = x.match(/^(このターン中、)?自分の((?:\[[^\]\[]+\](?:\/|と)?)+)すべてをBP\+(\d+)する$/))) { const f = {names: m[2].match(/\[[^\]]+\]/g).map(y => y.slice(1, -1))}; return m[1] ? [{op: "sel", who: "me", type: "spirit", all: true, f}, {op: "bp", tgt: "sel", d: +m[3], dur: "turn"}] : [{op: "bpall", f, d: +m[3]}]; }  // 6期 SJ14-12
  if ((m = x.match(/^(.*)自分の(.*?)(スピリット|((?:「[^」]+」\/?)+))すべてをBP\+(\d+)する$/))) { const f = parseDesc(m[1] + m[2]); if (f) { if (m[4]) f.names = [...m[4].matchAll(/「([^」]+)」/g)].map(x => x[1]); return [{op: "bpall", f, d: +m[5]}]; } }
  // 「（条件の）相手／自分／お互いのスピリットすべては〜」：常時の状態
  if ((m = x.match(/^(.*?)(相手|自分|お互い)の(.*?)スピリットすべては、?(アタック\/ブロックできない|アタックできない|ブロックできない|BP比べで破壊されない|相手のマジックの効果では指定されない|相手の効果では指定されない)$/))) {
    const f = parseDesc(m[1] + m[3]); if (!f) return null;
    if (m[4] === "アタック/ブロックできない") { const f = parseDesc(m[1] + m[3]); return f && ["noAttack", "noBlock"].map(k => ({op: "flag", tgt: "all", who: WHO[m[2]], k, f, dur: "static"})); }
    const k = {"アタックできない": "noAttack", "ブロックできない": "noBlock", "BP比べで破壊されない": "noBpDestroy", "相手のマジックの効果では指定されない": "noOpMagic", "相手の効果では指定されない": "noOpMagic"}[m[4]];
    return [{op: "flag", tgt: "all", who: WHO[m[2]], k, f, dur: "static"}];
  }
  // 初年度：「このターン中、自分のスピリットすべてのLvを、そのスピリットが持つ最高Lvとして扱う」
  if ((m = x.match(/^このターン中、(.*?)自分の(.*?)スピリットすべてのLvを、そのスピリットが持つ最高Lvとして扱う$/))) { const f = parseDesc(m[1] + m[2]); return f && [{op: "sel", who: "me", type: "spirit", all: true, f}, {op: "flag", tgt: "sel", k: "lvAs", v: "max", dur: "turn"}]; }
  // 初年度：「〜自分のスピリットすべては、相手のマジックの効果を受けない」：相手のマジックでは指定されない扱い（【装甲】全色・マジックだけ）
  if (SPLIT_ON && (m = x.match(/^(このスピリットと、?)?(.*?)自分の(.*?)スピリットすべては、?相手の((?:⟦[両極]⟧)?スピリット|ネクサス|マジック|ブレイヴ)((?:\/(?:(?:⟦[両極]⟧)?スピリット|ネクサス|マジック|ブレイヴ))*)の効果を受けない$/)) && !(m[4] === "マジック" && !m[5])) { const f = parseDesc(m[2] + m[3]); const ks = [m[4]].concat((m[5] || "").split("/").filter(Boolean)).flatMap(k => k === "⟦両⟧スピリット" ? ["spirit", "ultimate"] : k === "⟦極⟧スピリット" ? ["ultimate"] : [{スピリット: "spirit", ネクサス: "nexus", マジック: "magic", ブレイヴ: "brave"}[k]]); return f && [Object.assign({op: "flag", tgt: "all", who: "me", k: "armor", v: "赤紫緑白黄青", kinds: ks, f, dur: "static"}, m[1] ? {orSelf: true} : {})]; }  // 種類で弾く（すべて。6期 BS26-025）
  if ((m = x.match(/^(このスピリットと、?)?(.*?)自分の(.*?)スピリットすべては、相手のマジックの効果を受けない$/))) { const f = parseDesc(m[2] + m[3]); return f && [Object.assign({op: "flag", tgt: "all", who: "me", k: "armor", v: "赤紫緑白黄青", kinds: ["magic"], f, dur: "static"}, m[1] ? {orSelf: true} : {})]; }
  if (/^このスピリットは、このスピリットよりBPが低いスピリットをブロックできない$/.test(x)) return [{op: "flag", tgt: "self", k: "noBlockLower", dur: "static"}];
  if (/^このスピリットは、相手がデッキからカードをドローするとき回復する$/.test(x)) return [{op: "flag", tgt: "self", k: "untapOnOpDraw", dur: "static"}];
  if ((m = x.match(/^お互い、デッキから(\d+)枚ドローする$/))) return [{op: "draw", n: +m[1]}, {op: "draw", n: +m[1], who: "op"}];
  if ((m = x.match(/^(自分|お互い)のネクサスすべては(相手の効果では)?破壊されない$/))) return [{op: "flag", tgt: "rule", who: m[1] === "お互い" ? "both" : "me", k: "nexusNoDestroy", v: {opOnly: !!m[2]}, dur: "static"}];
  if (/^このスピリットはリフレッシュステップで回復しない$/.test(x)) return [{op: "flag", tgt: "self", k: "noRefresh", dur: "static"}];
  if ((m = x.match(/^コスト(\d+)の自分のスピリットすべては、カード名に「([^」]+)」が入っているものとして扱う$/))) return [{op: "flag", tgt: "all", who: "me", k: "nameAs", v: m[2], f: {cost: +m[1]}, dur: "static"}];
  if (/^このスピリットを手札に戻す$/.test(x)) return [{op: "selfback"}];
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットのアタックに対して、相手は可能ならば必ずブロックする$/))) { const f = parseDesc(m[1] + m[2]); return f && [{op: "flag", tgt: "all", k: "forceBlock", f, dur: "static"}]; }
  if (/^最初のアタックに対して、相手は可能ならば必ずブロックする$/.test(x)) return [{op: "flag", tgt: "all", k: "forceBlock", f: {}, first: true, dur: "static"}];
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットすべては、相手のスピリット\/ネクサス\/マジックの効果で疲労しない$/))) { const f = parseDesc(m[1] + m[2]); return f && [{op: "flag", tgt: "all", k: "noOpTap", f, dur: "static"}]; }
  if ((m = x.match(/^自分の(.*?)スピリットすべてに系統[:：]「([^」]+)」を与える$/))) { const f = parseDesc(m[1]); return f && [{op: "flag", tgt: "all", k: "famAs", v: m[2], f, dur: "static"}]; }
  if ((m = x.match(/^相手は、手札が(\d+)枚になるように相手の手札を破棄する$/))) return [{op: "hand", who: "op", n: 0, until: +m[1], to: "trash"}];
  if ((m = x.match(/^お互い、フィールドにスピリットを(\d+)体以上召喚できない$/))) return [{op: "flag", tgt: "rule", who: "both", k: "summonCap", v: +m[1] - 1, dur: "static"}];
  // 初年度：色を足す・【粉砕】【光芒】の追加・『召喚時』を止める
  if ((m = x.match(/^このスピリットは([赤紫緑白黄青])のスピリットとしても扱う$/))) return [{op: "flag", tgt: "self", k: "colorAs", v: m[1], dur: "static"}, {op: "flag", tgt: "self", k: "symColorAs", v: m[1], dur: "static"}];  // 旧文の読み替え：のちのエラッタで色だけでなくシンボルも変わると明記されるので、この時代から色とシンボルの両方を変える（2026-12-14 ユーザー）
  if ((m = x.match(/^このターン中、(.*?)自分の(.*?)スピリットすべては([赤紫緑白黄青])のスピリットとしても扱う$/))) { const f = parseDesc(m[1] + m[2]); return f && [{op: "sel", who: "me", type: "spirit", all: true, f}, {op: "flag", tgt: "sel", k: "colorAs", v: m[3], dur: "turn"}]; }
  if ((m = x.match(/^このスピリットの【粉砕】の効果で相手のデッキを破棄したとき、破棄するカードを\+(\d+)枚する$/))) return [{op: "flag", tgt: "self", k: "funsaiPlus", v: +m[1], dur: "static"}];
  if ((m = x.match(/^【粉砕】の効果で相手のデッキを破棄したとき、破棄するカードを\+(\d+)枚する$/))) return [{op: "flag", tgt: "rule", who: "me", k: "funsaiPlus", v: +m[1], dur: "static"}];
  if ((m = x.match(/^【粉砕】の効果で相手のデッキを破棄したとき、ボイドからコア(\d+)個を自分のリザーブに置く$/))) return [{op: "flag", tgt: "rule", who: "me", k: "funsaiCore", v: +m[1], dur: "static"}];
  if ((m = x.match(/^自分のスピリットが持つ【(粉砕|光芒|強襲)】の効果は、『ブロック時』にも発揮される$/))) return [{op: "flag", tgt: "rule", who: "me", k: "kwOnBlock", v: m[1], dur: "static"}];
  if ((m = x.match(/^(.*?)自分のスピリットの持つ「アタックできない」効果は発揮されない$/))) { const f = parseDesc(m[1]); return f && [{op: "flag", tgt: "all", who: "me", k: "ignoreOwnNoAtk", f, dur: "static"}]; }
  // 初年度：Lv の扱い（level() が読む）
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットすべて(?:を、|のLvは、|のLvを、)そのスピリットが持つ最高Lvとして扱う$/))) { const f = parseDesc(m[1] + m[2]); return f && [{op: "flag", tgt: "all", who: "me", k: "lvAsAll", v: "max", f, dur: "static"}]; }
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットすべては、召喚されたターンの間、最高Lvとして扱う$/))) { const f = parseDesc(m[1] + m[2]); return f && [{op: "flag", tgt: "all", who: "me", k: "lvAsAll", v: "maxSummoned", f, dur: "static"}]; }
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットすべては、そのスピリット上に置かれているコアが1個のときLv1、コアが2個のときLv2、コア3個以上のとき、そのスピリットが持つ最高Lvとして扱う$/))) { const f = parseDesc(m[1] + m[2]); return f && [{op: "flag", tgt: "all", who: "me", k: "lvAsAll", v: "cores", f, dur: "static"}]; }
  if ((m = x.match(/^(Lv\d)の自分のスピリットすべては、バトルでBPを比べるときLv2BPを使用する$/))) { const f = parseDesc(m[1] + "の"); return f && [{op: "flag", tgt: "all", who: "me", k: "lv2BpBattle", f, dur: "static"}]; }
  if ((m = x.match(/^このターン中、(自分|相手)のネクサスすべて(?:を|は)Lv(\d)として扱う(?:ことができる)?$/))) return [{op: "turnRule", r: {k: "nexusLvAs", who: m[1] === "自分" ? "me" : "op", v: +m[2]}, text: `${m[1]}のネクサスすべてはLv${m[2]}として扱う`}];
  if ((m = x.match(/^(自分|相手)のネクサスすべて(?:を|は)Lv(\d)として扱う(?:ことができる)?$/))) return [{op: "flag", tgt: "rule", who: m[1] === "自分" ? "me" : "op", k: "nexusLvAs", v: +m[2], dur: "static"}];
  if (/^相手のネクサスすべてのLv2効果は発揮されない$/.test(x)) return [{op: "flag", tgt: "rule", who: "op", k: "nexusNoLv2", dur: "static"}];
  if ((m = x.match(/^このターン中、自分の(.*?)スピリットをブロックした相手のスピリットすべてはLv(\d)として扱う$/))) { const f = parseDesc(m[1]); return f && [{op: "flag", tgt: "rule", who: "op", k: "lvAsBlocker", v: +m[2], f, dur: "static"}]; }
  if (/^バトルをしているお互いのスピリット上に置いてあるコアは取り除くことができない$/.test(x)) return [{op: "flag", tgt: "rule", who: "both", k: "battleNoRm", dur: "static"}];  // 茨の決戦地
  if (/^バトルをしているお互いのスピリットは、お互いのスピリット\/マジックの効果を受けない$/.test(x)) return [{op: "flag", tgt: "rule", who: "both", k: "battleImmune", dur: "static"}];
  if ((m = x.match(/^自分のデッキは、相手のスピリット\/ネクサス\/マジックの効果では、1ターンに(\d+)枚以上破棄されない$/))) return [{op: "flag", tgt: "rule", who: "me", k: "millCap", v: +m[1] - 1, dur: "static"}];  // 侵されざる聖域
  if (/^相手のスピリット\/ネクサス\/マジックの「BPを\+する」効果は発揮されない$/.test(x)) return [{op: "flag", tgt: "rule", who: "op", k: "noBpPlus", dur: "static"}];  // 古代闘技場
  // 2期：「コスト2以下のスピリットのアタックでは、お互いのライフは減らされない」：常時の決まり（f に合うスピリットのアタックではライフが減らない）
  if ((m = x.match(/^(.*?)(相手の|自分の)?スピリットのアタックでは、?(お互い|自分|相手)のライフは減ら(?:され)?ない$/))) { const f = parseDesc(m[1]); if (f) return [{op: "flag", tgt: "rule", who: {お互い: "both", 自分: "me", 相手: "op"}[m[3]], k: "lifeGuardF", f, dur: "static"}]; }
  if (/^このスピリットのBP以下のブロックされなかった相手のスピリットのアタックでは、自分のライフは減らされない$/.test(x)) return [{op: "flag", tgt: "self", k: "lifeGuardBp", dur: "static"}];  // 硝子の女神フレイア
  if ((m = x.match(/^(相手|自分)のライフが減るとき、\1のライフのコアはリザーブではなくボイドに置かれる$/))) return [{op: "flag", tgt: "rule", who: m[1] === "相手" ? "op" : "me", k: "lifeLostToVoid", dur: "static"}];  // 7期 BS35-073
  if (/^このスピリットのアタックで減る相手のライフのコアは、リザーブではなくボイドに置かれる$/.test(x)) return [{op: "flag", tgt: "self", k: "lifeToVoid", dur: "static"}];  // スライミー
  if ((m = x.match(/^このスピリットは、(.*?)相手のスピリットをブロックしたとき疲労しない$/))) { const f = parseDesc(m[1]); return f && [{op: "flag", tgt: "self", k: "noTapBlock", f, dur: "static"}]; }  // 巨神機トール
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットすべては、(相手の効果で|相手によって)?(?:消滅\/)?破壊された(?:とき|時)、?手札に戻る$/))) { const f = parseDesc(m[1] + m[2]); return f && [Object.assign({op: "flag", tgt: "all", who: "me", k: "dieToHand", f, dur: "static"}, m[3] ? {byOp: true} : {})]; }  // 7期 BS33-043「相手の効果で消滅/破壊されたとき」（消滅は扱わない）  // 氷の魔女ヘル
  if (/^自分のフィールド上、またはトラッシュにあるコア(\d+)個をボイドに置く$/.test(x)) return [{op: "coreToVoid", n: +x.match(/\d+/)[0]}];  // ハンマドレイク
  // 初年度：破壊されたスピリットのコアの行き先
  if (/^破壊されたスピリットのコアは、リザーブではなくトラッシュに置かれる$/.test(x)) return [{op: "flag", tgt: "rule", who: "both", k: "deadCoreTo", v: "trash", dur: "static"}];
  if (/^このスピリットのコアは、リザーブではなく、(?:指定した|その)スピリット1体の上に置かれる$/.test(x)) return [{op: "deadCoreMove", tgt: "sel"}];
  // 初年度：コアの数・効果以外のコアの操作
  if ((m = x.match(/^このスピリット上に、スピリット\/ネクサス\/マジックの効果によってコアが置かれるとき、その数を\+(\d+)個する$/))) return [{op: "flag", tgt: "self", k: "corePlus", v: +m[1], dur: "static"}];
  if ((m = x.match(/^お互いのスピリット上に置かれたコアが、スピリット\/ネクサス\/マジックの効果によってリザーブに置かれるとき、そのスピリットからリザーブに置かれるコアの数を\+(\d+)個する$/))) return [{op: "flag", tgt: "rule", who: "both", k: "rmPlus", v: +m[1], dur: "static"}];
  if ((m = x.match(/^(.*?)スピリット(?:すべて)?は、スピリット\/ネクサス\/マジック以外の効果で、コアを置く、または取り除くと疲労する$/))) { const f = parseDesc(m[1]); return f && [{op: "flag", tgt: "all", who: "any", k: "tapOnManualCore", f, dur: "static"}]; }
  if ((m = x.match(/^スピリット\/ネクサス\/マジックの効果以外でコアの数を増やした(.*?)スピリットすべては疲労する$/))) { const f = parseDesc(m[1]); return f && [{op: "flag", tgt: "all", who: "any", k: "tapOnManualAdd", f, dur: "static"}]; }
  if (/^スピリット\/ネクサス\/マジックの効果以外で、このスピリットにコアを置いたターンはアタックできない$/.test(x)) return [{op: "flag", tgt: "self", k: "noAtkAfterManual", dur: "static"}];
  // 5期【強化】（2026-12-14）：自分の効果の数字を増やす常時の決まり。engine.js が効果の実行時に見る（killBpPlus・kyoka）
  if ((m = x.match(/^(?:【強化】)?自分の「BP破壊効果」の上限を\+(\d+)する$/))) return [{op: "flag", tgt: "rule", who: "me", k: "killBpPlus", v: +m[1], dur: "static"}];
  if ((m = x.match(/^(?:【強化】)?自分の「BP-効果」を-(\d+)する$/))) return [{op: "flag", tgt: "rule", who: "me", k: "kyoka", v: "bpMinus", n: +m[1], dur: "static"}];
  if ((m = x.match(/^(?:【強化】)?自分の「相手(?:へ)?の(デッキ破棄|疲労|スピリット回復)効果」の(?:枚数|体数)を\+(\d+)(?:枚|体)する$/))) return [{op: "flag", tgt: "rule", who: "me", k: "kyoka", v: {"デッキ破棄": "mill", "疲労": "tap", "スピリット回復": "untap"}[m[1]], n: +m[2], dur: "static"}];
  if ((m = x.match(/^(?:【強化】)?自分の「スピリット回復効果」の体数を\+(\d+)体する$/))) return [{op: "flag", tgt: "rule", who: "me", k: "kyoka", v: "untap", n: +m[1], dur: "static"}];
  if ((m = x.match(/^(?:【強化】)?自分の「コア除去効果」でリザーブに置くコアを\+(\d+)個する$/))) return [{op: "flag", tgt: "rule", who: "me", k: "kyoka", v: "coreRm", n: +m[1], dur: "static"}];
  if (/^相手のスピリットすべての『召喚時』効果は発揮されない$/.test(x)) return [{op: "flag", tgt: "rule", who: "op", k: "noSummonTrig", dur: "static"}];
  if ((m = x.match(/^(?:(相手|自分|お互い)の)?(?:スピリットすべての)?『(?:このスピリットの)?召喚時』効果と、?(?:ネクサスすべての)?『配置時』効果は発揮されない$/))) return [{op: "flag", tgt: "rule", who: WHO[m[1] || "お互い"], k: "noSummonTrig", v: {place: true}, f: {}, dur: "static"}];  // 配置時も（6期 BS27-075・BS30-070）
  if ((m = x.match(/^このターン中、(.*?)相手の((?:⟦[両極]⟧)?スピリット)(\d+)体は、?効果すべてを失い、新たに得ることもない$/))) { const r = sentence(`${m[1]}相手の${m[2]}${m[3]}体を疲労させる`); if (r && r[0].op === "sel") return [r[0], {op: "flag", tgt: "sel", k: "silence", dur: "turn"}, {op: "flag", tgt: "sel", k: "vanillaAs", dur: "turn"}]; }  // 6期 BS30-061（P14-27 と同じ）
  if ((m = x.match(/^(相手|自分|お互い)の(?:(.*?)スピリットすべての)?『召喚時』効果は発揮されない$/))) { const f = m[2] ? parseDesc(m[2]) : {}; return f && [{op: "flag", tgt: "rule", who: WHO[m[1]], k: "noSummonTrig", f, dur: "static"}]; }  // 6期
  if (/^このスピリットは相手のスピリットすべての『召喚時』効果を受けない$/.test(x)) return [{op: "flag", tgt: "self", k: "noOpSummonFx", dur: "static"}];
  // 初年度：マジックの使用の制限（actPlay が読む）
  if (/^お互い、ターンに1回しかマジックの効果を使用できない$/.test(x)) return [{op: "flag", tgt: "rule", who: "both", k: "magicRule", v: {once: true}, dur: "static"}];
  if (/^相手はコストを支払わなければ、マジックの効果を使用できない$/.test(x)) return [{op: "flag", tgt: "rule", who: "op", k: "magicRule", v: {noFree: true}, dur: "static"}];
  if ((m = x.match(/^(お互い|相手)、?コスト(\d+)以下のマジックの効果を使用できない$/))) return [{op: "flag", tgt: "rule", who: m[1] === "お互い" ? "both" : "op", k: "magicRule", v: {costMax: +m[2]}, dur: "static"}];
  if (/^相手は、相手のフィールドにあるシンボルと同じ色のマジックカードしか使用できない$/.test(x)) return [{op: "flag", tgt: "rule", who: "op", k: "magicRule", v: {symColor: true}, dur: "static"}];
  if ((m = x.match(/^このバトル終了時まで、相手は(フラッシュタイミングで使う効果|フラッシュタイミングで手札のカード|フラッシュのタイミングでマジックの効果)を使用できない$/))) return [{op: "noflash", what: {"フラッシュタイミングで使う効果": "all", "フラッシュタイミングで手札のカード": "hand"}[m[1]] || "magic"}];
  // 初年度：【転召】で指定されたとき、疲労させればコアを置いたものとして扱う（転召の側が聞く）
  if (/^このスピリットが【転召】の対象になったとき、このスピリットを疲労させることで、このスピリットのコアすべてを指定場所に置いたものとして扱う$/.test(x)) return [{op: "flag", tgt: "self", k: "tenshouTap", dur: "static"}];
  // 初年度：「〜自分のスピリットすべては、BP比べで破壊された時、手札に戻る／疲労状態で自分のフィールドに戻る」（BPを比べLvNの相手のスピリットに破壊された時、も）
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットすべては、(?:BP比べで破壊された|BPを比べLv(\d)の相手のスピリットに破壊された)(?:時|とき)、?(手札に戻る|疲労状態で自分のフィールドに戻る)$/))) {
    const f = parseDesc(m[1] + m[2]); if (!f) return null;
    const t = {op: "flag", tgt: "all", who: "me", k: m[4] === "手札に戻る" ? "bpDieToHand" : "bpDieBack", f, dur: "static"}; if (m[3]) t.byLv = +m[3]; return [t];
  }
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットすべては、BP比べで破壊された時、(\d+)コスト支払って手札に戻る$/))) { const f = parseDesc(m[1] + m[2]); return f && [{op: "flag", tgt: "all", who: "me", k: "bpDieToHand", pay: +m[3], f, dur: "static"}]; }
  // 初年度：コストの増減（軽減シンボルを与える・コストを N にする・余分に支払う・軽減できない）。payCost が読む
  { const KT = {スピリット: "spirit", ネクサス: "nexus", マジック: "magic"};
    if ((m = x.match(/^自分の(?:手札(?:にある|の))?(.*?)(スピリット|ネクサス|マジック)カードすべてに、?軽減シンボル[:：]?([赤紫緑白黄青]+)を与える$/))) { const f = parseDesc(m[1]); return f && [{op: "flag", tgt: "rule", who: "me", k: "addRed", type: KT[m[2]], f, v: m[3], dur: "static"}]; }
    if ((m = x.match(/^自分の手札にある(.*?)スピリットカードを召喚する(?:時|とき)、コスト(\d+)として扱う$/))) { const f = parseDesc(m[1]); return f && [{op: "flag", tgt: "rule", who: "me", k: "costSet", type: "spirit", f, v: +m[2], dur: "static"}]; }  // 6期「手札の〜のアルティメットカードを召喚する時、コストNとして扱う」（f.ult は typeOk で通る）
    if ((m = x.match(/^自分の(?:手札(?:にある|の))?(.*?)(スピリット|ネクサス|マジック)カードすべてのコストを(\d+)にする$/))) { const f = parseDesc(m[1]); return f && [{op: "flag", tgt: "rule", who: "me", k: "costSet", type: KT[m[2]], f, v: +m[3], dur: "static"}]; }
    if ((m = x.match(/^自分の(.*?)マジックカードすべてを、?コストを支払わずに使用できる$/))) { const f = parseDesc(m[1]); return f && [{op: "flag", tgt: "rule", who: "me", k: "costSet", type: "magic", f, v: 0, dur: "static"}]; }
    if ((m = x.match(/^すべての(.*?)カードは、?使用するとき、?(\d+)コスト余分に支払わなければならない$/))) { const f = parseDesc(m[1]); return f && [{op: "flag", tgt: "rule", who: "any", k: "costTax", type: null, f, v: +m[2], dur: "static"}]; }
    if ((m = x.match(/^相手は、?(マジックの効果を使用|スピリットを召喚)するとき、?(\d+)コスト余分に支払(?:われなくてはならない|わなければならない)$/))) return [{op: "flag", tgt: "rule", who: "op", k: "costTax", type: m[1].startsWith("マジック") ? "magic" : "spirit", f: {}, v: +m[2], dur: "static"}];
    if (/^相手がマジックの効果を使用するとき、軽減シンボルによるコストの軽減はできなくなる$/.test(x)) return [{op: "flag", tgt: "rule", who: "op", k: "noRed", type: "magic", f: {}, dur: "static"}];
  }
  // 迷彩・ブロック／アタックの追加コスト・召喚の追加コスト
  if ((m = x.match(/^対戦相手は、スピリットの効果でこのスピリットを指定する時、(\d+)コスト支払わなければ指定できない$/))) return [{op: "flag", tgt: "self", k: "meisai", v: +m[1], dur: "static"}];
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットすべてに“【迷彩：(\d+)】[^”]*”を与える$/))) { const f = parseDesc(m[1] + m[2]); return f && [{op: "flag", tgt: "all", who: "me", k: "meisai", v: +m[3], f, dur: "static"}]; }
  if ((m = x.match(/^対戦相手は、ブロックする時、相手のリザーブのコア(\d+)個をトラッシュに置かなければブロックできない$/))) return [{op: "flag", tgt: "self", k: "blockTax", v: +m[1], dur: "static"}];
  if ((m = x.match(/^対戦相手は、(.*?)自分のスピリットをブロックする時、(\d+)コスト支払わなければブロックできない$/))) { const f = parseDesc(m[1]); return f && [{op: "flag", tgt: "all", who: "me", k: "blockTax", v: +m[2], f, dur: "static"}]; }
  if ((m = x.match(/^対戦相手は、ブロックする時、ブロックするスピリット以外の相手のスピリット(\d+)体を疲労させなければブロックできない$/))) return [{op: "flag", tgt: "self", k: "blockTapTax", v: +m[1], dur: "static"}];
  if ((m = x.match(/^対戦相手は、(.*?)相手のスピリットがアタックする時、(\d+)コスト支払わなければアタックできない$/))) { const f = parseDesc(m[1]); return f && [{op: "flag", tgt: "all", who: "op", k: "atkTax", v: +m[2], f, dur: "static"}]; }
  if ((m = x.match(/^対戦相手は、(.*?)スピリットカードを召喚する時、(\d+)コスト余分に支払わなければ召喚できない$/))) { const f = parseDesc(m[1]); return f && [{op: "flag", tgt: "rule", who: "op", k: "summonTax", v: +m[2], f, dur: "static"}]; }
  // 7期 BS36-033・034「このスピリットと自分の[名前]すべては〜」（常時）
  if ((m = x.match(/^(.*?)自分の((?:⟦[両極]⟧)?)スピリットすべては、?相手のバースト効果を受けない$/))) { const f = m[1] || m[2] ? parseDesc(m[1] + m[2]) : {}; return f && [{op: "flag", tgt: "all", who: "me", k: "armor", v: "赤紫緑白黄青", burstOnly: true, f, dur: "static"}]; }  // 7期 BS37-038：相手のバースト効果だけ
  if ((m = x.match(/^このスピリットと、?自分の(\[[^\]]+\](?:\/\[[^\]]+\])*)すべては、?(?:(疲労状態でブロックできる)|([赤紫緑白黄青\/]+)の相手の効果を受けない)$/))) { const f = parseDesc(m[1]); return f && [m[2] ? {op: "flag", tgt: "all", who: "me", k: "blockTapped", f, orSelf: true, dur: "static"} : {op: "flag", tgt: "all", who: "me", k: "armor", v: m[3].replace(/\//g, ""), f, orSelf: true, dur: "static"}]; }
  if ((m = x.match(/^このスピリットと、?自分の(\[[^\]]+\](?:\/\[[^\]]+\])*)すべてに“【(?:超)?重装甲[:：]([赤紫緑白黄青\/]+)】[^”]*”を与える$/))) { const f = parseDesc(m[1]); return f && [{op: "flag", tgt: "all", who: "me", k: "armor", v: m[2].replace(/\//g, ""), f, orSelf: true, dur: "static"}]; }
  if ((m = x.match(/^このスピリットは、?相手の([赤紫緑白黄青\/]+)の効果を受けない$/))) return [{op: "flag", tgt: "self", k: "armor", v: m[1].replace(/\//g, ""), dur: "static"}];  // 7期 BS36-X04【超重装甲】
  if ((m = x.match(/^このスピリットは、?相手の(合体していない|合体している)スピリットからブロックされない$/))) return [{op: "flag", tgt: "self", k: "unblockBy", by: {fused: m[1] === "合体している"}, dur: "static"}];  // 7期 BS36-061
  // 7期 BS36-053「このスピリットは相手の効果で破壊されず、相手によってコアを取り除かれない」「このスピリットをBP+Nし、色のシンボル1つを追加する」（常時）
  if (/^このスピリットは、?相手によってコアを取り除かれない$/.test(x)) return [{op: "flag", tgt: "self", k: "noOpCoreMove", dur: "static"}];
  if (/^このスピリットは、?相手の効果で破壊されず、相手によってコアを取り除かれない$/.test(x)) return [{op: "flag", tgt: "self", k: "noFxDestroy", opOnly: true, dur: "static"}, {op: "flag", tgt: "self", k: "noOpCoreMove", dur: "static"}];
  if ((m = x.match(/^このスピリットをBP\+(\d+)し、([赤紫緑白黄青])のシンボル1つを追加する$/))) return [{op: "bp", tgt: "self", d: +m[1], dur: "static"}, {op: "flag", tgt: "self", k: "sym", v: m[2], dur: "static"}];
  // 「このスピリットは（条件の）相手のスピリットからブロックされない」「（条件の）自分のスピリットすべては、（条件の）相手のスピリットからブロックされない」（常時）
  if ((m = x.match(/^このスピリットは、?(.*?)(?:相手の)?スピリットからブロックされない$/))) { const by = parseDesc(m[1]); if (!by) return null; return [{op: "flag", tgt: "self", k: "unblockBy", by, dur: "static"}]; }
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットすべては、?(.*?)相手のスピリットからブロックされない$/))) { const f = parseDesc(m[1] + m[2]), by = parseDesc(m[3]); if (!f || !by) return null; return [{op: "flag", tgt: "all", k: "unblockBy", f, by, dur: "static"}]; }
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットすべてに【激突】を与える$/))) { const f = parseDesc(m[1] + m[2]); if (!f) return null; return [{op: "flag", tgt: "all", k: "forceBlock", f, dur: "static"}]; }
  if (/^相手のスピリットすべては、可能ならブロックする$/.test(x)) return [{op: "flag", tgt: "self", k: "forceBlock", dur: "static"}];
  if ((m = x.match(/^このスピリットを(回復させる|回復できる)$/))) return [{op: "act", what: "untap", tgt: "self"}];
  if (/^それら?を回復できる$/.test(x)) return [{op: "may", what: "回復させる"}, {op: "act", what: "untap", tgt: "sel"}];
  if (/^このスピリットを手札に戻す$/.test(x)) return [{op: "act", what: "bounce", tgt: "self"}];
  if (/^手札に戻せる$/.test(x)) return [{op: "may", what: "手札に戻す"}, {op: "act", what: "bounce", tgt: "self"}];
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットのブロック時効果すべてはアタック時にも発揮する$/))) { const f = parseDesc(m[1] + m[2]); return f && [{op: "flag", tgt: "all", who: "me", k: "blockAtAttack", f, dur: "static"}]; }
  if ((m = x.match(/^(このターン中|このバトル中)、(.*?)自分の(.*?)スピリットすべてに“『アタック時』このスピリットのブロック時効果1つを発揮する”を与える$/))) {
    const f = parseDesc(m[2] + m[3]); return f && [{op: "sel", who: "me", type: "spirit", all: true, f}, {op: "flag", tgt: "sel", k: "blockAtAttack", v: 1, dur: m[1] === "このターン中" ? "turn" : "battle"}];
  }
  if (/^色1色を指定できる$/.test(x)) return [{op: "pickcolor"}];
  if ((m = x.match(/^このステップ中、(.*?)相手のスピリットすべては、その色のシンボル1つを失う$/))) { const f = parseDesc(m[1]); return f && [{op: "sel", who: "op", type: "spirit", all: true, f}, {op: "flag", tgt: "sel", k: "symLose", dur: "step"}]; }
  if ((m = x.match(/^このスピリットのコア(\d+)個を自分のネクサス(\d+)つに置く$/))) return [{op: "sel", who: "me", type: "nexus", n: +m[2], upto: false, chooser: "me", f: {}}, {op: "movecore", n: +m[1], from: "self", to: "sel"}];
  if ((m = x.match(/^このステップ中、それはネクサスの効果を発揮せず、“((?:[①-⑩]Lv\d+BP\d+、?)+)”のスピリットとして扱う$/))) {
    const lv = [...m[1].matchAll(/([①-⑩])Lv(\d+)BP(\d+)/g)].map(z => [+z[2], "①②③④⑤⑥⑦⑧⑨⑩".indexOf(z[1]) + 1, +z[3]]);
    return [{op: "flag", tgt: "sel", k: "asSpirit", v: lv, dur: "step"}];
  }
  if ((m = x.match(/^自分の【地鳴】で指定された枚数を\+(\d+)枚する$/))) return [{op: "flag", tgt: "rule", k: "jinariPlus", v: +m[1], dur: "static"}];
  if (/^このスピリットが持つ【招雷】を発揮させる$/.test(x)) return [{op: "runkw", kw: "招雷", unwrap: true}];  // 6期 BS26-039
  if (/^このスピリットを破壊せずに【招雷】を発揮できる$/.test(x)) return [{op: "may", what: "このスピリットを破壊せずに【招雷】を発揮する"}, {op: "runkw", kw: "招雷", unwrap: true, noCost: true}];  // 6期 BS26-062（行は「バトル終了時」の出来事）
  if ((m = x.match(/^このスピリットの【(操霊|地鳴|増幅)】を発揮(する|できる)$/))) return (m[2] === "できる" ? [{op: "may", what: `【${m[1]}】を発揮する`}] : []).concat([{op: "runkw", kw: m[1]}]);
  if ((m = x.match(/^その(?:破壊された|消滅した|アタックした|ブロックした)?スピリット1体を指定(?:する|できる)$/))) return [{op: "selev"}];
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットのアタックによって減る相手のライフのコアは、リザーブではなくトラッシュに置かれる$/))) { const f = parseDesc(m[1] + m[2]); return f && [{op: "flag", tgt: "all", who: "me", k: "lifeToTrash", f, dur: "static"}]; }
  if ((m = x.match(/^BP0で破壊された(.*?)相手のスピリットすべては、トラッシュに置くかわりに(?:好きな順で)?デッキの下に戻す$/))) { const f = parseDesc(m[1]); return f && [{op: "flag", tgt: "rule", who: "op", k: "bp0ToBottom", f, dur: "static"}]; }
  if ((m = x.match(/^(お互い|自分|相手)、(.*?)スピリットは、?ターンに(\d+)回しかアタックできない$/))) { const f = parseDesc(m[2]); return f && [{op: "flag", tgt: "all", who: WHO[m[1]], k: "atkLimit", v: +m[3], each: true, f, dur: "static"}]; }  // 6期 BS24-075：1体ごと
  if ((m = x.match(/^(.*?)スピリットすべては、ターンに合計(\d+)回しかアタックできない$/))) { const f = parseDesc(m[1]); return f && [{op: "flag", tgt: "all", who: "any", k: "atkLimit", v: +m[2], f, dur: "static"}]; }
  // 常時：「（このスピリットと）〜の自分のスピリットすべてに“…”という効果を与える」（初年度）。与える効果が誘発なら grant、常時の状態なら tgt:all の flag / bpall に
  if ((m = x.match(/^(このスピリットと)?(.*?)自分の(.*?)スピリットすべてに“(.+)”(?:という効果)?を与える$/)) && !/^(このターン中|このバトル中)、/.test(x)) {
    const f = parseDesc(m[2] + m[3]); if (!f) return null;
    const g = kwAbs([parseLine(m[4].trim().replace(/^(『[^』]+』)\s+/, "$1"), 900)])[0], orSelf = !!m[1];  // kwAbs：与えるキーワード（2期【暴風：1】など）
    if (g.steps && ["event", "trigger", "activated"].includes(g.kind) && !g.steps.some(t => t.op === "note")) { g.granted = true; return [{op: "flag", tgt: "all", who: "me", k: "grant", v: g, f, orSelf, dur: "static"}]; }
    if (g.kind === "static" && g.steps && g.steps.every(t => t.op === "flag" && t.tgt === "self")) return g.steps.map(t => Object.assign({}, t, {tgt: "all", who: "me", f, orSelf}));
    if (g.kind === "static" && g.steps && g.steps.length === 1 && g.steps[0].op === "bp" && g.steps[0].tgt === "self") {
      const b = {op: "bpall", f, d: g.steps[0].d, orSelf};
      return g.period ? [{op: "if", c: {t: "period", period: g.period}, skip: 1}, b] : [b];
    }
    return null;
  }
  // 「このターン中、〜の自分のスピリットすべてに“『アタック中』ブロックされた時、…”を与える」：効果を与える
  if ((m = x.match(/^(このターン中|このバトル中)、(.*?)自分の(.*?)スピリットすべてに“(.+)”を与える$/))) {
    const f = parseDesc(m[2] + m[3]); if (!f) return null;
    const g = kwAbs([parseLine(m[4], 900)])[0]; if (!g.steps || !["event", "trigger"].includes(g.kind) || g.steps.some(t => t.op === "note")) return null;
    g.granted = true;
    return [{op: "sel", who: "me", type: "spirit", all: true, f}, {op: "flag", tgt: "sel", k: "grant", v: g, dur: m[1] === "このターン中" ? "turn" : "battle"}];
  }
  if ((m = x.match(/^この(スピリット|ネクサス)を破壊する$/))) return [{op: "act", what: "destroy", tgt: "self"}];
  if ((m = x.match(/^この(スピリット|ネクサス)を疲労できる$/))) return [{op: "may", what: "このカードを疲労させる"}, {op: "act", what: "tap", tgt: "self", cost: true}];
  if ((m = x.match(/^自分のトラッシュの「([^」]+)」(\d+)枚を指定(する|できる)$/))) return [{op: "tsel", f: {names: [m[1]]}, type: null, n: +m[2], upto: m[3] === "できる"}];
  if ((m = x.match(/^自分のトラッシュの(.*?)(スピリット|ネクサス|マジック)?カード(\d+)枚を指定(する|できる)$/))) {
    const f = parseDesc(m[1]); if (!f) return null;
    return [{op: "tsel", f, type: {スピリット: "spirit", ネクサス: "nexus", マジック: "magic"}[m[2]] || null, n: +m[3], upto: m[4] === "できる"}];
  }
  if ((m = x.match(/^この(スピリット|ネクサス)を疲労させる$/))) return [{op: "act", what: "tap", tgt: "self", cost: true}];
  if ((m = x.match(/^相手のライフのコア(\d+)個を(リザーブ|ボイド|トラッシュ)に置く$/))) return [{op: "life", n: +m[1], to: ZONE[m[2]]}];
  if ((m = x.match(/^相手のデッキの上から(\d+)枚を破棄する$/))) return [{op: "mill", n: +m[1]}];
  // 初年度のキーワード：【粉砕】・バトルの終了・【光芒】・【装甲】
  if (/^相手のデッキを上から、このスピリットのLvと同じ枚数破棄する$/.test(x)) return [{op: "mill", n: "lv"}];
  if (/^このバトルを終了する$/.test(x)) return [{op: "endbattle"}];
  if ((m = x.match(/^(.*?)相手のスピリット1体を指定し、そのスピリットにアタックできる$/))) { const f = parseDesc(m[1]); return f && [{op: "sel", who: "op", type: "spirit", n: 1, upto: true, chooser: "me", f}, {op: "designate"}]; }
  if (/^このターン中、それは可能ならアタックしなければならない$/.test(x)) return [{op: "flag", tgt: "sel", k: "mustAttack", dur: "turn"}];
  if (/^このバトル終了時、自分がこのバトルで使用したマジックカードすべてを手札に戻す$/.test(x)) return [{op: "kouboh"}];
  if ((m = x.match(/^このスピリットは、([赤紫緑白黄青\/]+)の相手の効果を受けない$/))) return [{op: "flag", tgt: "self", k: "armor", v: m[1].replace(/\//g, ""), dur: "static"}];
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットすべては、([赤紫緑白黄青\/]+)の相手の効果を受けない$/))) { const f = parseDesc(m[1] + m[2]); return f && [{op: "flag", tgt: "all", who: "me", k: "armor", v: m[3].replace(/\//g, ""), f, dur: "static"}]; }
  if (/^このスピリットは、相手のスピリット\/マジックの効果では指定されない$/.test(x)) return [{op: "flag", tgt: "self", k: "armor", v: "赤紫緑白黄青", kinds: ["spirit", "magic"], dur: "static"}];
  if ((m = x.match(/^(\d+)コスト支払う$/))) return [{op: "pay", n: +m[1]}];
  // ---- 期間つきの状態（アタックできない・ブロックされない・Lv として扱う・シンボル追加など）
  const DUR = {"このターン中": "turn", "このバトル中": "battle", "このステップ中": "turn"};
  const TG = w => /このスピリット|このネクサス/.test(w) ? "self" : "sel";
  if ((m = x.match(/^(?:(このターン中|このバトル中|このステップ中)、)?(それら?|このスピリット)を([赤紫緑白黄青])シンボル(\d+)つにする$/))) return [{op: "flag", tgt: TG(m[2]), k: "symSet", v: m[3].repeat(+m[4]), dur: DUR[m[1]] || "static"}];
  if (/^この効果以外でシンボルの数は増えない$/.test(x)) return [];
  if ((m = x.match(/^(?:(このターン中|このバトル中|このステップ中)、)?それら?のシンボル1つを失わせる$/))) return [{op: "flag", tgt: "sel", k: "symLose", v: "", dur: m[1] === "このステップ中" ? "step" : DUR[m[1]] || "static"}];
  if ((m = x.match(/^(?:(このターン中|このバトル中)、)?それに、それが持つシンボルと同じ色のシンボル1つを追加する$/))) return [{op: "flag", tgt: "sel", k: "symDup", dur: DUR[m[1]] || "static"}];
  if ((m = x.match(/^(?:(このターン中|このバトル中)、)?(?:それのLvを1つ上のもの|それを最高Lv)として扱う$/))) return [{op: "flag", tgt: "sel", k: "lvAs", v: /最高/.test(x) ? "max" : "up", dur: DUR[m[1]] || "static"}];
  if ((m = x.match(/^(?:(このターン中|このバトル中|このステップ中)、)?(それら?|このスピリット|このネクサス)は(.+)$/))) {
    const k = {"アタックできない": ["noAttack"], "ブロックできない": ["noBlock"], "アタック/ブロックできない": ["noAttack", "noBlock"],
      "ブロックされない": ["unblockable"], "疲労状態でもブロックできる": ["blockTapped"], "可能なら疲労状態でもブロックしなければならない": ["blockTapped"],
      "BP比べで破壊されない": ["noBpDestroy"], "相手のマジックの効果では指定されない": ["noOpMagic"], "相手の効果では指定されない": ["noOpMagic"],
      "可能ならこのステップの最初にアタックしなければならない": ["mustAttack"], "可能ならアタックしなければならない": ["mustAttack"]}[m[3]];
    if (k) return k.map(kk => ({op: "flag", tgt: TG(m[2]), k: kk, dur: DUR[m[1]] || "static"}));
  }
  if ((m = x.match(/^(このターン中|このバトル中)、(それ|このスピリット)に“【激突】(?:『アタック中』)?相手のスピリットすべては、可能ならブロックする”を与える$/))) return [{op: "flag", tgt: TG(m[2]), k: "forceBlock", dur: DUR[m[1]]}];
  if ((m = x.match(/^(このターン中|このバトル中)、自分のライフはそれのアタックでは減らない$/))) return [{op: "flag", tgt: "sel", k: "noLife", dur: DUR[m[1]]}];
  if ((m = x.match(/^(?:(このターン中|このバトル中)、)?(それら?|このスピリット|このネクサス)に([赤紫緑白黄青])シンボル(\d+)つを追加する$/)))
    return [{op: "flag", tgt: TG(m[2]), k: "sym", v: m[3].repeat(+m[4]), dur: DUR[m[1]] || "static"}];
  if ((m = x.match(/^(?:(このターン中|このバトル中)、)?(それら?|このスピリット)をLv(\d+)として扱う$/))) return [{op: "flag", tgt: TG(m[2]), k: "lvAs", v: +m[3], dur: DUR[m[1]] || "static"}];
  // ---- 「それを回復させ、このターン中、それをBP+する」のような続け書き
  if ((m = x.match(/^(それら?|このスピリット)を(回復させ|疲労させ|重疲労させ|破壊し|手札に戻し)、(.+)$/))) {
    const what = {回復させ: "untap", 疲労させ: "tap", 重疲労させ: "heavy", 破壊し: "destroy", 手札に戻し: "bounce"}[m[2]];
    const rest = sentence(m[3]); return rest && [{op: "act", what, tgt: TG(m[1])}].concat(rest);
  }
  if (/^それが、回復状態なら疲労させ、疲労状態なら重疲労させる$/.test(x)) return [{op: "act", what: "tapOrHeavy", tgt: "sel"}];
  // ---- 「〜N体につき」
  if ((m = x.match(/^(戻した|破棄した|手札に加えた)カード(\d+)枚につき、(.+)$/))) {
    const rest = sentence(m[3]); return rest && [{op: "count", what: "sel", per: +m[2]}].concat(rest.map(t => Object.assign({mult: true}, t)));
  }
  if ((m = x.match(/^相手の手札(\d+)枚につき、(.+)$/))) {
    const rest = sentence(m[2]); return rest && [{op: "count", what: "ophand", per: +m[1]}].concat(rest.map(t => Object.assign({mult: true}, t)));
  }
  // ---- 召喚・配置・トークン
  if ((m = x.match(/^それら?を(コストを支払わずに)?(召喚|配置)(する|できる)$/))) return [{op: "summon", tgt: "sel", how: m[2], free: !!m[1]}];
  if ((m = x.match(/^自分のトークンの「([^」]+)」(\d+)体(まで)?を出(す|せる)$/))) {
    const t = {op: "token", name: m[1], n: +m[2], upto: !!m[3]};
    return m[4] === "せる" && !m[3] ? [{op: "may", what: `トークン「${m[1]}」を出す`}, t] : [t];
  }
  // ---- 手札
  if ((m = x.match(/^自分の手札(?:の(.*?)(スピリット|ネクサス|マジック)?カード)?(\d+)枚(まで)?を、?(?:相手に見せて)?(?:好きな順で)?(デッキの下に戻|破棄)(す|せる|する|できる)$/))) {
    const f = parseDesc(m[1] || ""); if (!f) return null;
    return [{op: "hsel", f, type: {スピリット: "spirit", ネクサス: "nexus", マジック: "magic"}[m[2]] || null, n: +m[3], upto: !!m[4] || /せる|できる/.test(m[6])},
      {op: "act", what: m[5] === "破棄" ? "discard" : "deck_bottom", tgt: "sel"}];
  }
  if ((m = x.match(/^自分の手札の(.*?)(スピリット|ネクサス|マジック)?カード(\d+)枚(まで)?を相手に見せる$/))) {
    const f = parseDesc(m[1]); return f && [{op: "hsel", f, type: {スピリット: "spirit", ネクサス: "nexus", マジック: "magic"}[m[2]] || null, n: +m[3], upto: !!m[4], reveal: true}];
  }
  if ((m = x.match(/^自分の手札(?:の(.*?)(スピリット|ネクサス)?カード)?(\d+)枚(まで)?を(コストを支払わずに)?(召喚|配置)(する|できる)$/))) {
    const f = parseDesc(m[1] || ""); if (!f) return null;
    return [{op: "hsel", f, type: {スピリット: "spirit", ネクサス: "nexus"}[m[2]] || null, n: +m[3], upto: !!m[4] || m[7] === "できる"}, {op: "summon", tgt: "sel", how: m[6], free: !!m[5]}];
  }
  if ((m = x.match(/^自分の手札(?:の|にある)(.*?)マジックカード(\d+)枚の(フラッシュ|メイン)効果を、?(?:フラッシュタイミングで)?コストを支払わずに使用(する|できる)$/))) {
    const f = parseDesc(m[1]); if (!f) return null;
    return [{op: "hsel", f, type: "magic", timing: m[3] === "フラッシュ" ? "flash" : "main", n: +m[2], upto: m[4] === "できる"}, {op: "usemagic", timing: m[3] === "フラッシュ" ? "flash" : "main"}];
  }
  if ((m = x.match(/^手札が(\d+)枚になるようにドロー(する|できる)$/))) {
    const d = {op: "draw", until: +m[1], n: 0}; return m[2] === "できる" ? [{op: "may", what: `手札が${m[1]}枚になるようにドローする`}, d] : [d];
  }
  // ---- 「Fチェンジ」：疲労状態のこのスピリットを手札に戻し、手札の「X」を召喚
  if ((m = x.match(/^疲労状態のこのスピリットを手札に戻し、自分の手札の異なるカード名でコスト((?:\d+\/)*\d+)の「([^」]+)」(\d+)枚をコストを支払わずに召喚しなければならない$/)))
    return [{op: "act", what: "bounce", tgt: "self", needTapped: true}, {op: "hsel", f: {costIn: m[1].split("/").map(Number), nameHas: m[2], notSameName: true}, type: "spirit", n: +m[3], upto: false}, {op: "summon", tgt: "sel", how: "召喚", free: true, via: "fchange"}];
  // ---- あとで起きる効果（このターン中、それがBP比べで…破壊した時、など）
  if ((m = x.match(/^(?:(このターン中|このバトル中)、)?(それ|このスピリット)がBP比べで相手の(?:⟦両⟧)?スピリットだけを破壊した時、(.+)$/))) {
    const r = sentence(m[3]); return r && [{op: "delay", ev: "bp_win", tgt: TG(m[2]), dur: DUR[m[1]] || "turn", steps: r}];
  }
  if ((m = x.match(/^このバトル終了時、(?:召喚した)?(それ|このスピリット)を(.+)$/))) {
    const r = sentence("それを" + m[2]); return r && [{op: "delay", ev: "battle_end", tgt: TG(m[1]), dur: "battle", steps: r}];
  }
  // ---- コア
  if ((m = x.match(/^このスピリットの(ソウルコア以外の)?コア(\d+)個をそれに置き、(.+)$/))) {
    const r = sentence(m[3]); return r && [{op: "movecore", n: +m[2], from: "self", to: "sel"}].concat(r);
  }
  if ((m = x.match(/^このスピリットの(ソウルコア以外の)?コア(\d+)個をそれに置く$/))) return [{op: "movecore", n: +m[2], from: "self", to: "sel"}];
  if ((m = x.match(/^このスピリットのコア(?:(\d+)個までを|を)それに(?:好きなだけ)?置く$/)) && (m[1] || /好きなだけ/.test(x))) return [{op: "num", from: "self", max: m[1] ? +m[1] : 99}, {op: "movecore", n: "num", from: "self", to: "sel"}];
  if (/^それのコアをこのスピリットに好きなだけ置く$/.test(x)) return [{op: "num", from: "sel", max: 99}, {op: "movecore", n: "num", from: "sel", to: "self"}];
  if (/^自分のトラッシュのソウルコアをそれに置く$/.test(x)) return [{op: "soulto", to: "sel"}];
  if (/^自分のソウルコアをトラッシュに置く$/.test(x)) return [{op: "soulmove", to: "trash"}];
  if ((m = x.match(/^自分のトラッシュ(?:にある|の)ソウルコアを、?(.*?)自分の(.*?)(⟦両⟧)?スピリット(?:1体)?に置く$/))) { const f = parseDesc(m[1] + m[2] + (m[3] || "")); return f && [{op: "if", c: {t: "soul_trash"}, skip: 2}, {op: "sel", who: "me", type: "spirit", n: 1, upto: false, chooser: "me", f}, {op: "soulmove", to: "sel", from: "trash"}]; }  // 7期 BS35-074
  if (/^自分のフィールド\/トラッシュのソウルコアを、このスピリットに置ける$/.test(x)) return [{op: "soulmove", to: "self", may: true}];
  if ((m = x.match(/^自分の手札すべてを(破棄|好きな順でデッキの下に戻|相手に見せ)(す|る|できる)$/))) return [{op: "handall", to: {破棄: "trash", 好きな順でデッキの下に戻: "deck_bottom", 相手に見せ: "reveal"}[m[1]], may: m[2] === "できる"}];
  if ((m = x.match(/^(自分|お互い)のライフは、?(.*?)(相手の)?((?:⟦[両極]⟧)?スピリット)のアタック(\/効果)?では、?減ら(?:され)?ない$/)) && (m[1] === "お互い" || m[3])) { const f = parseDesc(m[2] + (/⟦/.test(m[4]) ? m[4].replace(/スピリット$/, "") : "")); if (f) return [{op: "flag", tgt: "rule", who: m[1] === "お互い" ? "both" : "me", k: "lifeGuardF", f, dur: "static"}].concat(m[5] ? [Object.assign({op: "flag", tgt: "rule", who: "me", k: "lifeGuardFx", kinds: ["spirit"], dur: "static"}, Object.keys(f).length ? {f} : {})] : []); }  // 部品 lifeGuardF（常時。6期 BS29-048・BS29-049）
  if ((m = x.match(/^(このターン中|このバトル中)、相手の(.*?)スピリットのアタックでは、?自分のライフは減ら(?:され)?ない$/))) { const f = parseDesc(m[2]); return f && [{op: "lifeguard", f, max: 0, dur: m[1] === "このバトル中" ? "battle" : "turn"}]; }  // 6期 BS26-079
  if ((m = x.match(/^お互いの効果で、(.*?)自分の(.*?)スピリットすべてのコアは0個にならない$/))) { const f = parseDesc(m[1] + m[2]); return f && [{op: "flag", tgt: "all", who: "me", k: "coreFloorAll", f, dur: "static"}]; }  // 6期 BS26-001
  if ((m = x.match(/^(このターン中|このバトル中)、自分のライフは(.*?)相手のスピリットのアタックでは減らない$/))) { const f = parseDesc(m[2]); return f && [{op: "lifeguard", f, max: 0, dur: m[1] === "このバトル中" ? "battle" : "turn"}]; }
  if ((m = x.match(/^(このターン中|このバトル中)、自分のライフはそれから(\d+)しか減らされない$/))) return [{op: "lifeguard", tgt: "sel", max: +m[2], dur: m[1] === "このバトル中" ? "battle" : "turn"}];
  if ((m = x.match(/^(このターン中|このバトル中)、それら?は、?(.*?)相手のスピリットからブロックされない$/))) { const by = parseDesc(m[2]); return by && [{op: "flag", tgt: "sel", k: "unblockBy", by, dur: m[1] === "このバトル中" ? "battle" : "turn"}]; }
  if ((m = x.match(/^(?:(このターン中|このバトル中)、)?それら?のコアは(?:相手の効果では)?1個より少なくならない$/))) return [{op: "flag", tgt: "sel", k: "coreFloor", dur: m[1] === "このバトル中" ? "battle" : "turn"}];
  if ((m = x.match(/^それのコア合計(\d+)個を(リザーブ|トラッシュ)に置く$/))) return [{op: "rmcore", tgt: "sel", n: +m[1], to: ZONE[m[2]], keepSoul: false}];
  if ((m = x.match(/^それの(ソウルコア以外の)?コア(\d+)個を(ライフ|リザーブ|トラッシュ|ボイド)に置く$/))) return [{op: "rmcore", tgt: "sel", n: +m[2], to: ZONE[m[3]], keepSoul: !!m[1]}];
  if ((m = x.match(/^自分のトラッシュの(ソウルコア以外の)?コア合計(\d+)個までをそれらに置く$/))) return [{op: "addcore", from: "trash", n: +m[2], to: "sel", total: true}];
  // ---- 地鳴の枚数の減り（前の mill に付ける）
  if ((m = x.match(/^相手のトラッシュのブロックしたスピリットカードのコスト(\d+)につき、破棄する枚数を-(\d+)枚する$/))) return [{op: "modmill", per: +m[1], d: +m[2]}];
  if ((m = x.match(/^(.*)自分のスピリットが(\d+)体以上いるなら、デッキに戻す枚数を-(\d+)枚する$/))) {
    const f = parseDesc(m[1]); return f && [{op: "modhand", c: {t: "count", type: "spirit", f, min: +m[2]}, d: +m[3]}];
  }
  return null;
}

// 本文（複数の文）→ 手順。▶ の前はコスト
// 読めない文は note（そこで止めて、その文だけ手動で処理してもらう）にする。読めた手順が1つも無ければ null
const REAL = new Set(["tenkai", "extraTurn", "selfUtrig", "scry", "duel", "braveOff", "myunit", "myunitWhen", "song", "winGame", "deckPeek", "kouPick", "kouBack", "mirageDiscard", "godPay", "cnt", "kouDiscard", "magicField", "utrig", "xu", "xuHit", "under", "burstFlash", "coreTake", "noflash", "tenshouAlt", "sel", "tsel", "hsel", "act", "bp", "bpall", "rmcore", "addcore", "draw", "life", "mill", "open", "pick", "pay", "hand",
  "stayMagic", "pickMod", "hitOnceGame", "flag", "summon", "token", "usemagic", "delay", "movecore", "soulto", "selfmill", "rsv2life", "magicback", "selev", "runkw", "unblockEvBp", "pickcolor", "soulmove", "handall", "lifeguard", "num", "selfback", "cancelfx", "choice", "symas", "endbattle", "kouboh", "designate", "skipRefresh", "rsvmove", "deadCoreMove", "turnRule", "coreToVoid", "revive", "burstSet", "burstDiscard", "burstReveal", "skipMainNext", "battleRule", "braveKill", "fushiFree", "turnTrig", "bunshin", "temoto"]);
function splitText(text) {  // 。と▶で切る（“”の中は切らない）
  const out = []; let cur = "", q = 0;
  for (const ch of text) {
    if (ch === "“") q++; else if (ch === "”") q = Math.max(0, q - 1);
    if (!q && (ch === "。" || ch === "▶")) { out.push(cur); cur = ""; } else cur += ch;
  }
  out.push(cur);
  return out.map(s => s.trim()).filter(Boolean);
}
function body(text, opt = {}) {
  if (!opt.noAlt && SPLIT_ON) {  // 部品 alt2（6期だけ）：「A。または、B」：A か B を選ぶ（両方とも全部読めるときだけ）
    const k = text.indexOf("。または、");
    if (k > 0 && text.indexOf("。または、", k + 1) < 0 && !/[“”]/.test(text)) {
      // 【連鎖】の「自分の緑シンボルがあるなら、A。または、B」：選ぶのは連鎖の中だけ（前の文は必ず行う。5期 BS20-083）
      const cm = text.slice(0, k).match(/(?:^|。)((?:自分の[赤紫緑白黄青]+シンボル(?:が\d+つ以上)?(?:が)?あるなら、)+)([^。]+)$/);
      if (cm) {
        const pre = text.slice(0, k - cm[0].length + (cm[0].startsWith("。") ? 1 : 0)), tb2 = text.slice(k + 5), A0 = body(cm[1] + cm[2] + "。", Object.assign({}, opt, {noAlt: true, strict: true})), B0 = A0 && body(tb2, Object.assign({}, opt, {noAlt: true, strict: true})), P0 = pre ? body(pre, Object.assign({}, opt, {noAlt: true, strict: true})) : [];
        if (A0 && B0 && P0 && A0[0] && A0[0].op === "if" && A0[0].skip === A0.length - 1) {
          const Xs = A0.slice(1);
          return [...P0, {op: "if", c: A0[0].c, skip: Xs.length + B0.length + 2}, {op: "choice", q: "どちらにする？", a: cm[2], b: tb2.replace(/。$/, ""), skipA: Xs.length + 1}, ...Xs, {op: "jump", n: B0.length}, ...B0];
        }
      }
      const ta = text.slice(0, k), tb = text.slice(k + 5), A = body(ta, Object.assign({}, opt, {noAlt: true, strict: true})), B = A && body(tb, Object.assign({}, opt, {noAlt: true, strict: true}));
      if (A && B) return [{op: "choice", q: "どちらにする？", a: ta.replace(/。/g, " "), b: tb.replace(/。$/, "").replace(/。/g, " "), skipA: A.length + 1}, ...A, {op: "jump", n: B.length}, ...B];
    }
  }
  const steps = [];
  let insertAt = null;  // 「対象を指定する時、〜を指定できる」：前の指定より先に入れる
  const put = (i, arr) => { steps.forEach((t, j) => { if ((t.op === "if" || t.op === "ask") && j < i && j + t.skip >= i) t.skip += arr.length; }); steps.splice(i, 0, ...arr); };
  // ▶ の前はコスト（全部払えなければ使えない）。▶ が無ければ nPre=0
  let nPre = 0; { let q = 0, i = 0; for (const ch of text) { if (ch === "“") q++; else if (ch === "”") q = Math.max(0, q - 1); if (!q && ch === "▶") { nPre = splitText(text.slice(0, i)).length; break; } i++; } }
  text = text.replace(/見ることができる。そのカードを好きなだけ自分のデッキの下に置ける。残ったカードは好きな順番でデッキの上に戻す/g, "見て、好きなだけ自分のデッキの下に置き、残りを上に戻す");
  text = text.replace(/。(系統：「[^」]+」を持つスピリット)を並べた(?:とき|時)、/g, "。【マイユニット】で$1を並べた時、");  // 6期 BSC18-X03 の2文目
  text = text.replace(/([^。▷]+?)を破壊することで▷([^。]+)。ただし、『破壊時』効果は発揮されない/g, "$1を破壊時効果なしで破壊することで▷$2");  // 5期 X13-14
  text = text.replace(/(を疲労させることで▷このスピリットをBP\+)（疲労させたスピリットのBP）する/g, "$1疲労させたBPする");  // 5期 X13-04（sentence0 が（）を消すため）
  text = text.replace(/バトルしている(系統：「[^」]+」を持つ)自分のスピリット1体の合体可能なブレイヴ数を1つ増やし、自分の手札にあるブレイヴカード1枚を、直接合体するように、コストを支払わずに召喚する。ただし、『(?:このブレイヴの)?召喚時』効果は発揮しない。この効果で召喚したブレイヴは、フィールドに残せず、バトル終了時に破壊される(?:。この効果はターンに[1１]回しか使えない)?/g, "【剣運命】$1");  // 5期 X13-11 ソードディスティニー  // 部品 scry（BS33-064）
  let si = 0, costLen = 0;
  for (const s of splitText(text)) {
    if (si++ === nPre && nPre) costLen = steps.length;
    let r = /[“”"]/.test(s) && !/(を与える|として扱う|に変更する|の分身スピリットにする)$/.test(s) ? null : sentence(s);  // “”の中を与える文は、読める型だけ sentence が拾う
    if (!r && /^[^“”"]+?ことで、[^“”"]+$/.test(s)) r = sentence(s.replace("ことで、", "ことで▷"));  // 「Xすることで、Y」が▷に直っていない文（7期 BS36-041）
    if (!r) {
      if (opt.strict) return null;
      const cm = s.match(/^(.+?)なら、/), c = cm && parseCond(cm[1]);
      if (c) steps.push({op: "if", c, skip: 1});
      else if (/^(そうした|戻した|消滅した|疲労した|破棄した|破壊した|回復した|手札に加えた|置いた)なら、/.test(s)) steps.push({op: "ifdid"});  // 条件が読めれば、合わないときは手動の文も出さない
      steps.push({op: "note", text: s}); continue;
    }
    if (r.length === 1 && r[0].op === "destroyNoTrig") { const i = steps.map(t => t.what).lastIndexOf("destroy"); if (i >= 0) { steps[i] = Object.assign({}, steps[i], {noTrig: true}); continue; } steps.push({op: "note", text: s}); continue; }  // 7期「この効果で破壊したスピリットの効果は発揮されない」：前の破壊に noTrig（engine の st.noDtrig）
    if (r.length === 1 && r[0].op === "oracleNo") { const i = steps.map(t => t.op).lastIndexOf("summon"); if (i >= 0) { steps[i] = Object.assign({}, steps[i], {noOracle: true}); continue; } steps.push({op: "note", text: s}); continue; }  // 7期「この効果で《神託》は発揮されない」
    if (r.length === 1 && r[0].op === "summonNoTrig") { const i = steps.map(t => t.op).lastIndexOf("summon"); if (i >= 0) { steps[i] = Object.assign({}, steps[i], {noTrig: true}); continue; } steps.push({op: "note", text: s}); continue; }  // 「ただし、それらの『召喚時』効果は発揮されない」：前の召喚に noTrig（6期 BS29-X02）
    if (r.length === 1 && r[0].op === "repeat") { const base = JSON.stringify(steps); steps.length = 0; for (let k = 0; k < r[0].n; k++) steps.push(...JSON.parse(base)); continue; }
    if (r.length === 1 && r[0].before) { let i = steps.length - 1; while (i >= 0 && steps[i].op !== r[0].before) i--; if (i >= 0) { put(i, r); continue; } }
    if (r.length === 1 && r[0].op === "presel") { const i0 = steps.findIndex(t => t.op === "sel"); if (i0 < 0) { steps.push({op: "note", text: s}); continue; } put(i0, r[0].steps); insertAt = i0 + r[0].steps.length; continue; }
    if (insertAt != null) { put(insertAt, r); insertAt = r.some(t => t.op === "permod") ? null : insertAt + r.length; continue; }
    const last = steps[steps.length - 1];
    if (last && (last.op === "delay" || last.op === "turnTrig") && ["sel", "selev", "tsel"].includes((last.steps[last.steps.length - 1] || {}).op) && r[0].tgt === "sel" && r[0].op !== "sel") { last.steps.push(...r); continue; }  // あとで起きる効果の続き
    if (last && last.op === "handall" && last.to === "reveal" && r.length === 1 && r[0].op === "act" && r[0].what === "deck_bottom") { last.to = "deck_bottom"; last.reveal = true; continue; }
    if (r.length === 1 && r[0].op === "modsummon") { const t = [...steps].reverse().find(t => t.op === "summon"); if (t) { t.noTrig = true; continue; } }
    if (r.length === 1 && (r[0].op === "modmill" || r[0].op === "modhand")) {
      const want = r[0].op === "modmill" ? "mill" : "hand", t = [...steps].reverse().find(t => t.op === want);
      if (t) { t[r[0].op === "modmill" ? "reduceBlocker" : "reduceIf"] = r[0]; continue; }
    }
    if (r.length === 1 && r[0].op === "modhand" && r[0].hsel) { const t = [...steps].reverse().find(t => t.op === "hsel" || t.op === "hand"); if (t) { t.reduceIf = r[0]; continue; } }  // 7期：「破棄する自分の手札の枚数を-N枚する」（hsel も）
    if (r.length === 1 && r[0].op === "moddraw") { const t = [...steps].reverse().find(t => t.op === "draw"); if (t) { t.plusIf = r[0]; continue; } }  // 7期：「ドローする枚数を+N枚する」
    if (r.length === 1 && r[0].op === "alt" && r[0].patch.op === "_replace") {  // 「〜なら、かわりにN枚ドローする」：前の手順全体の代わり
      const k = steps.map(t => t.op === "if" && t.c && t.c.t === "uhit").lastIndexOf(true), head = k >= 0 ? steps.splice(0, k + 1) : [];  // Uトリガーのヒット判定より後ろだけを差し替える（6期 SD26-X01）
      const prev = steps.splice(0), pc = r[0].patch.cost;
      if (pc) steps.push(...head, {op: "may", what: pc.what, skip: pc.steps.length + 1 + r[0].patch.steps.length + 1}, ...pc.steps, {op: "ifdid"}, ...r[0].patch.steps, {op: "jump", n: prev.length}, ...prev);  // 「Xすることで▷かわりに」：払わなければ元の手順
      else steps.push(...head, {op: r[0].c ? "if" : "ask", c: r[0].c, q: r[0].q, skip: r[0].patch.steps.length + 1}, ...r[0].patch.steps, {op: "jump", n: prev.length}, ...prev);
      if (k >= 0) head[k].skip = steps.length - k - 1; continue;
    }
    if (r.length === 1 && (r[0].op === "alt" || r[0].op === "permod")) {  // 直前の同じ種類の手順の前に入れる
      let want = r[0].op === "alt" ? r[0].patch.op : r[0].tgt;
      let i = steps.length - 1; while (i >= 0 && steps[i].op !== want) i--;
      if (i < 0 && r[0].op === "alt" && r[0].patch.orOp) { want = r[0].patch.op = r[0].patch.orOp; i = steps.length - 1; while (i >= 0 && steps[i].op !== want) i--; }
      if (i < 0) { steps.push({op: "note", text: s}); continue; }
      steps.forEach((t, j) => { if ((t.op === "if" || t.op === "ask") && j < i && j + t.skip >= i) t.skip++; });
      steps.splice(i, 0, r[0]); continue;
    }
    if (r.length === 1 && r[0].op === "bpall" && /^さらに、/.test(s)) {  // 「このターンの間、AをBP+N。さらに、BをBP+M」：さらに〜も同じ期間の一度きりの効果（5期 BS19-097）
      const pb = [...steps].reverse().find(t => t.op === "bp" && t.tgt === "sel" && t.dur), ps = [...steps].reverse().find(t => t.op === "sel" && t.all);
      if (pb && ps) { steps.push(Object.assign({}, ps, {f: r[0].f}), Object.assign({}, pb, {d: r[0].d})); continue; }
    }
    steps.push(...r);
  }
  if (!steps.some(t => REAL.has(t.op))) return null;
  for (let j = 1; j < steps.length; j++) {  // 【連鎖】の2文目以降に同じ条件を付けたものは、直前の条件の中にまとめる（同じ色シンボルの if が続くだけ）
    const t = steps[j]; if (t.op !== "if" || !t.c || t.c.t !== "sym_ge") continue;
    const i = steps.findIndex((u, k) => k < j && u.op === "if" && u.c && JSON.stringify(u.c) === JSON.stringify(t.c) && k + 1 + u.skip === j); if (i < 0) continue;
    steps.forEach((u, k) => { if ((u.op === "if" || u.op === "ask" || (u.op === "may" && u.skip != null)) && k < j && k !== i && k + u.skip >= j) u.skip--; });
    steps[i].skip += t.skip; steps.splice(j, 1); j--;
  }
  steps.forEach((t, i) => { if (t.op === "ifdid" || (t.op === "may" && t.skip == null && !t.burst && !t.payCost)) { const k = steps.findIndex((u, j) => j > i && u.op === "if" && u.c && u.c.t === "sym_ge"); if (k > i) { if (t.op === "may") t.skip = k - i - 1; else steps[i] = {op: "if", c: {t: "did"}, skip: k - i - 1}; } } });  // 【連鎖】は前の効果が不発（コストを払わなかった）でも続く：ifdid は能力の終わりまで飛ぶので、後ろに色シンボルの条件（連鎖）があればそこまでだけ飛ぶ（5期 BS21-075）
  { const k = steps.findIndex(t => t.op === "xu"), i = steps.findIndex(t => t.op === "utrig");  // 6期「Uトリガー後、〜なら、XUトリガーを行う」：もう1つ別の Uトリガー（XUトリガー）を行い、ヒットしたら【XUトリガー】の効果（2026-12-14 ユーザー「もうひとつ別のトリガーを追加発動させるイメージ」）
    if (k > i && i >= 0) { const hit = steps.slice(i + 1, k), x = steps[k], h = steps.findIndex(t => t.op === "xuHit");
      if (hit[0] && hit[0].op === "if") { hit[0].c = Object.assign({}, hit[0].c); delete hit[0].c.whole; hit[0].skip = hit.length - 1; }  // Uトリガーのヒット効果は、外れても XUトリガーまで飛ぶ
      hit.forEach((t, j) => { const rest = hit.length - 1 - j; if (t.op === "may" && t.skip == null) t.skip = rest; if (t.op === "ifdid") steps[i + 1 + j] = {op: "if", c: {t: "did"}, skip: rest}; });  // ヒット効果を使わない・できなくても、能力の終わりでなく XUトリガーへ
      const xs = h > k ? steps.slice(h + 1, h + 1 + steps[h].n) : [];
      const again = [{op: "utrig", n: 1, xu: true}].concat(xs.length ? [{op: "if", c: {t: "uhit"}, skip: xs.length}] : [], xs);
      steps.splice(k, h > k ? h + 1 + steps[h].n - k : 1, ...(x.c ? [{op: "if", c: x.c, skip: again.length}] : []), ...again); } }
  { const wi = steps.findIndex(t => t.op === "if" && t.c && t.c.whole); if (wi >= 0) steps.forEach((t, j) => { if ((t.op === "if" || t.op === "ask") && j <= wi && j + t.skip >= wi) t.skip = steps.length - 1 - j; }); }  // 「相手によって破壊された時」：効果全体の条件（4期）
  for (let i = 1; i < steps.length; i++) { const t = steps[i], b = steps[i - 1];  // 6期「BP-N する。そのスピリットがBP0になった時、〜」：BP を下げる前に見張りを置く（下げた瞬間の BP0 を拾う）
    if (t.op === "turnTrig" && t.ev.ev === "bp_zero" && t.ev.subj === "sel" && b.op === "bp" && b.tgt === "sel") { steps[i - 1] = t; steps[i] = b; } }
  { const i = steps.findIndex(t => t.op === "noMain"); if (i >= 0) { steps.splice(i, 1); steps.unshift({op: "if", c: {t: "step_not_main"}, skip: steps.length}); } }  // 6期「この効果は、メインステップで発揮しない」
  if (nPre && !costLen) costLen = steps.length;
  for (let i = 0; i < costLen; i++) {  // コストの手順に印。選ぶ手順には、次の処理（疲労など）を持たせて候補を絞る
    const t = steps[i]; t.cost = true; t.pre = true;
    if (t.op === "sel" || t.op === "hsel") { const nx = steps[i + 1]; if (nx && nx.op === "act" && nx.tgt === "sel") t.costAct = nx.what; }
  }
  if (costLen) for (let i = costLen; i < steps.length; i++) if (steps[i].op === "sel" && !steps[i].upto && !steps[i].all) steps[i].needTgt = true;  // 「する」先の対象がいなければ使えない
  { const i = steps.findIndex(t => t.op === "stayMagic"); if (i > 0) { const st0 = steps.splice(0, i); steps[0].steps = st0; } }  // 常駐マジック：前の手順（決まり）を、居続ける間の決まりとして持たせる
  return steps;
}

// 「〜した時、」の「〜した」を読む。subj：self（このスピリット）・mine（条件に合う自分のスピリット）・op（相手のスピリット）・me（自分）
function parseEvent(c) {
  { const rA = parseEventA(c); if (rA) return rA; }  // 5期 実装A（BS19〜BS21）
  { const r7 = parseEvent7(c); if (r7) return r7; }  // 7期（BS31〜）
  if (SPLIT_ON) { const r6 = parseEvent6(c); if (r6) return r6; }  // 6期 v5.35〜
  { const r6x = parseEvent6x(c); if (r6x) return r6x; }  // 6期の残り（v5.64〜）
  if (/^このスピリットを【マイユニット】で並べた$/.test(c)) return {ev: "myunit", subj: "self"};  // 6期 BSC18：このスピリットが【マイユニット】で並べられた
  if (/^自分のスピリットが【マイユニット】を発揮した$/.test(c)) return {ev: "myunit_use", subj: "me"};  // 6期 BSC18-040
  { const mb = c.match(/^BPを比べ(.*?)自分の(.*?)スピリットが破壊された$/); if (mb) return parseEvent(`${mb[1]}自分の${mb[2]}スピリットがBP比べで破壊された`); }  // 5期 SJ13-22
  { const mc = c.match(/^相手がコスト(\d+)のマジックカードを使用した$/); if (mc) return {ev: "magic", subj: "opMagic", costIn: [+mc[1]]}; }  // 5期 SJ13-20（推定：「その効果発揮後」は使用した時として扱う）
  if (/^自分の(?:W)?Uトリガーがガードされた$/.test(c)) return {ev: "utrig", subj: "uGuardMe"};  // 6期
  { const mu = c.match(/^このスピリットのUトリガーが(ガードされた|ヒットした)$/); if (mu) return {ev: "utrig", subj: mu[1] === "ヒットした" ? "uHitMe" : "uGuardMe", selfU: true}; }  // 6期 BS30-056
  { const mm = c.match(/^(.*?)自分の(.*?)スピリットが(相手によって)?消滅\/破壊された$/); if (mm) { const f = parseDesc(mm[1] + mm[2]); if (f) return {ev: "destroyed_any", ev2: "vanished", subj: "mine", f, how: mm[3] || null}; } }  // 6期
  let m;
  const desc = s => (s ? parseDesc(s) : {});
  if ((m = c.match(/^(?:(.*?)相手のスピリットのアタックによって自分のライフが減(?:った|らされた)|自分のライフが(.*?)相手のスピリットのアタックで減った)$/))) { const af = desc(m[1] || m[2] || ""); return af && Object.assign({ev: "life_lost", subj: "me", byAtk: true}, Object.keys(af).length ? {af} : {}); }  // 5期
  if ((m = c.match(/^(.*?)自分の(.*?)スピリットが、?相手の効果によって破壊された\/手札に戻った$/))) { const f = desc(m[1] + m[2]); return f && {ev: "destroyed_any", ev2: "bounced", subj: "mine", f, how: "相手の効果で"}; }  // 5期
  if ((m = c.match(/^(相手によって)?このスピリットと(.+?を持つ)自分の(?:スピリット|スピリットすべて)(.*)$/))) { const e = parseEvent((m[1] || "") + m[2] + "自分のスピリット" + m[3]); if (e && e.subj === "mine") return Object.assign(e, {subj: "selfOrMine"}); }  // 4期「このスピリットと【X】を持つ自分のスピリットが〜」
  if (/^自分のバースト発動後$/.test(c)) return {ev: "burst_done", subj: "me"};
  if ((m = c.match(/^自分の([赤紫緑白黄青])のバースト発動後$/))) return {ev: "burst_done", subj: "me", f: {color: m[1]}};  // 7期 BS38-030（subj me は info.face で f を見る）  // 4期『自分のバースト発動後』（engine.js burstDone が起こす）
  if ((m = c.match(/^(自分|相手)(?:の|が)バーストをセットした$/))) return {ev: "burst_set", subj: WHO[m[1]]};
  if ((m = c.match(/^(自分|相手)が《封印》した$/))) return {ev: "sealed", subj: WHO[m[1]]};
  if ((m = c.match(/^自分の(.*?)ブレイヴが効果で召喚された$/))) { const f = parseDesc(m[1].replace(/^異魔神$/, "")); if (f) { if (m[1] === "異魔神") f.fam = ["異魔神"]; return {ev: "brave_summoned", subj: "mine", f, byEffect: true}; } }  // 7期 BS39-RV002
  if ((m = c.match(/^このスピリット以外の自分の(.*?)スピリットが手札(?:\/デッキ)?に戻った$/))) { const f = parseDesc(m[1]); if (f) return {ev: "bounced", subj: "mine", f: Object.assign({notSelf: true}, f)}; }  // 7期 BS38-019（デッキに戻ったときは未対応）
  if ((m = c.match(/^(自分|相手)の(.*?)(⟦両⟧)?スピリットが手札に戻った$/))) { const f = parseDesc(m[2]); if (f) { if (m[3]) f.spu = true; return {ev: "bounced", subj: m[1] === "自分" ? "mine" : "op", f}; } }  // 7期 BS38-062
  if ((m = c.match(/^(?:お互いの効果によって|効果によって)?(自分|相手)の手札が破棄された$/))) return {ev: "hand_discarded", subj: m[1] === "自分" ? "me" : "opp"};  // 7期 BS38-065  // 7期 BS38：ソウルコアをライフに置いたとき（engine.js soulmove が起こす）  // 4期（actBurstSet・burstSet が起こす）
  if ((m = c.match(/^この(スピリット|ネクサス)が(相手の効果で)?疲労した$/))) return {ev: "tapped", subj: "self", byOp: !!m[2]};
  if ((m = c.match(/^自分の(スピリットの)?効果で、?自分か相手のスピリットが疲労した$/))) return {ev: "tapped", subj: "any", byMe: true, srcKind: m[1] ? "spirit" : null};
  if ((m = c.match(/^(このスピリット|(.*?)自分の(.*?)スピリット)のBPが(\d+)以上になった$/))) { const f = m[2] != null || m[3] != null ? desc((m[2] || "") + (m[3] || "")) : {}; return f && {ev: "bp_reach", subj: m[1] === "このスピリット" ? "self" : "mine", f, n: +m[4]}; }
  if (/^自分のライフが増えた$/.test(c)) return {ev: "life_up", subj: "me"};
  if ((m = c.match(/^アタックしているこのスピリットを対象としたBPを\+する(.*?)マジックの効果が使用された$/))) { const g = desc(m[1]); return g && {ev: "bp_up", subj: "self", magic: true, mf: g, atkOnly: true}; }
  if ((m = c.match(/^(.*?)自分の(.*?)スピリットを対象としたBPを\+する(.*?)マジックの効果が使用された$/))) { const f = desc(m[1] + m[2]), g = desc(m[3]); return f && g && {ev: "bp_up", subj: "mine", f, magic: true, mf: g}; }
  if ((m = c.match(/^(.*?)自分の(.*?)スピリットのBPが自分の「BPを\+する」フラッシュ効果で増加した$/))) { const f = desc(m[1] + m[2]); return f && {ev: "bp_up", subj: "mine", f, flash: true}; }
  if (/^自分の効果で相手のスピリットが重疲労した$/.test(c)) return {ev: "heavied", subj: "opsp2", byMe: true};
  if ((m = c.match(/^(このスピリット以外の)?自分の【地鳴】で(EXシンボルを持つカードを|相手のデッキを)破棄した$/))) return {ev: "jinari", subj: "me", ex: m[2].startsWith("EX"), notSelfSrc: !!m[1]};
  if ((m = c.match(/^(.*?)自分の(.*?)スピリットが【増幅】を発揮した$/))) { const f = desc(m[1] + m[2]); return f && {ev: "zoufuku", subj: "mine", f}; }
  if ((m = c.match(/^(.*?)自分の(.*?)スピリットが疲労した$/))) { const f = desc(m[1] + m[2]); return f && {ev: "tapped", subj: "mine", f}; }
  if (/^ブロックされたバトル終了$/.test(c)) return {ev: "battle_end", subj: "self", blockedOnly: true};
  if ((m = c.match(/^(.*?)相手のスピリットとのバトル解決$/))) { const f = desc(m[1]); return f && {ev: "battle_resolve", subj: "op", f}; }  // 部品 ev battle_resolve：バトル解決時、バトルしている相手のスピリットが f に合う（6期 SD23）
  if ((m = c.match(/^(.*?)自分の(.*?)スピリットが(相手の効果で)?消滅した$/))) { const f = desc(m[1] + m[2]); return f && {ev: "vanished", subj: "mine", f, how: m[3] ? "相手の効果で" : null}; }
  if ((m = c.match(/^(.*?)自分の(.*?)スピリットが【オンステージ】で召喚された$/))) { const f = desc(m[1] + m[2]); if (!f) return null; f.via = "onstage"; return {ev: "summoned", subj: "mine", f}; }  // 6期 BSC16-004・BSC16-024
  if ((m = c.match(/^【招雷】で(.*?)自分の(.*?)スピリットが召喚された$/))) { const f = desc(m[1] + m[2]); if (!f) return null; f.via = "shourai"; return {ev: "summoned", subj: "mine", f}; }  // 6期 BS25-X02・BS25-063
  if ((m = c.match(/^継召して(.*?)自分の(.*?)スピリットが召喚された$/))) { const f = desc(m[1] + m[2]); if (!f) return null; f.via = "keisho"; return {ev: "summoned", subj: "mine", f}; }
  if ((m = c.match(/^このスピリットか、?(.*?)自分の(.*?)(スピリット|(?:\[[^\]\[]+\]\/?)+)が(ブロックされた|アタックした)$/))) { const f = desc(m[1] + m[2] + (m[3] === "スピリット" ? "" : m[3])); return f && {ev: m[4] === "ブロックされた" ? "blocked" : "attack", subj: "selfOrMine", f}; }  // 6期 SJ14-14「このスピリットか自分の[名前]がアタックした」
  if ((m = c.match(/^自分のネクサスか、(.*?)自分の(.*?)スピリットが(相手によって)?破壊された$/))) { const f = desc(m[1] + m[2]); return f && {ev: "destroyed_any", subj: "mine", f: Object.assign({}, f, {orNexus: true}), how: m[3] || null}; }
  if ((m = c.match(/^(.*?)自分の(.*?)スピリットがアタック\/ブロックした$/))) { const f = desc(m[1] + m[2]); return f && {ev: "attack", ev2: "block_ev", subj: "mine", f}; }
  if ((m = c.match(/^(.*?)自分の(.*?)スピリットが(.*?)相手のスピリットにブロックされた$/))) { const f = desc(m[1] + m[2]), g = desc(m[3]); return f && g && {ev: "blocked", subj: "mine", f, byF: g}; }
  if ((m = c.match(/^(.*?)自分の(.*?)(スピリット|マジック)の効果で、?(.*?)相手のスピリットを破壊した$/))) { const sf = desc(m[1] + m[2]), f = desc(m[4]); return sf && f && {ev: "destroyed_any", subj: "opsp", f, srcF: sf, srcKind: m[3] === "スピリット" ? "spirit" : "magic"}; }
  if (/^(このスピリットの)?バトル終了$/.test(c)) return {ev: "battle_end", subj: "self"};
  if ((m = c.match(/^(.*?)自分の(.*?)スピリットのバトル終了$/))) { const f = desc(m[1] + m[2]); return f && {ev: "battle_end", subj: "mine", f}; }
  if ((m = c.match(/^(?:このスピリットが)?BP比べで相手の(⟦[両極]⟧)?スピリットだけを破壊した$/))) return Object.assign({ev: "bp_win", subj: "self"}, m[1] === "⟦極⟧" ? {loserUlt: true} : {});  // 6期：⟦両⟧（スピリット/アルティメット）・⟦極⟧（アルティメットだけ）
  if ((m = c.match(/^(.*?)自分の(.*?)スピリットが、?BP比べで相手のスピリットだけを破壊した$/))) { const f = desc(m[1] + m[2]); return f && {ev: "bp_win", subj: "mine", f}; }
  if (/^このスピリット(のアタックによって|が)相手のライフを減らした$/.test(c)) return {ev: "life_hit", subj: "self"};
  if ((m = c.match(/^(.*?)自分の(.*?)スピリット(?:のアタックによって|が)相手のライフを減らした$/))) { const f = desc(m[1] + m[2]); return f && {ev: "life_hit", subj: "mine", f}; }
  if ((m = c.match(/^自分が(.*?)マジックカード(?:\d+枚)?を使用した$/))) { const f = desc(m[1]); return f && {ev: "magic", subj: "me", f}; }
  if (/^(このスピリットが)?ブロックされた$/.test(c)) return {ev: "blocked", subj: "self"};
  if ((m = c.match(/^(?:このスピリットが)?(.*?)相手のスピリットにブロックされた$/))) { const f = desc(m[1]); return f && {ev: "blocked", subj: "self", byF: f}; }  // 例：BP5000以下の相手のスピリットにブロックされた
  if ((m = c.match(/^(.*?)自分の(.*?)スピリットがブロックされた$/))) { const f = desc(m[1] + m[2]); return f && {ev: "blocked", subj: "mine", f}; }
  if ((m = c.match(/^(相手|自分)のスピリットが(ターンで初めて)?BP0になった$/))) return {ev: "bp_zero", subj: m[1] === "相手" ? "op" : "mine", f: {}, firstZero: !!m[2]};  // BP0になった（5期）
  if ((m = c.match(/^(.*?)自分のスピリットのアタックで相手のライフが減った$/))) { const f = desc(m[1]); return f && {ev: "life_hit", subj: "mine", f}; }  // 5期
  if (/^相手がドローした$/.test(c)) return {ev: "drew", subj: "opp"};  // 5期
  if (/^相手のスピリットがアタックした$/.test(c)) return {ev: "attack", subj: "op"};
  if ((m = c.match(/^(.+?)相手のスピリットがアタックした$/))) { const f = desc(m[1]); return f && {ev: "attack", subj: "op", f}; }
  if (/^自分のネクサスが破壊された$/.test(c)) return {ev: "destroyed_any", subj: "mine", f: {orNexus: true}};
  if (/^お互いのネクサスが破壊された$/.test(c)) return {ev: "destroyed_any", subj: "anyNexus"};
  if (/^相手のスピリットが疲労した$/.test(c)) return {ev: "tapped", subj: "op"};
  if ((m = c.match(/^(.*?)お互いの(.*?)スピリットが(疲労|アタック)した$/))) { const f = desc(m[1] + m[2]); return f && {ev: m[3] === "疲労" ? "tapped" : "attack", subj: "anyF", f}; }  // 初年度 藍紫の虚空・魔帝の墓標
  if (/^自分のネクサスが配置された$/.test(c)) return {ev: "placed", subj: "mine", f: {orNexus: true}};
  if ((m = c.match(/^自分がターンの(\d+)回目以降のアタックをした$/))) return {ev: "attack", subj: "mine", f: {}, nth: +m[1]};
  if ((m = c.match(/^自分の「([^」]+)」が(アタック|ブロック)した$/))) return {ev: m[2] === "アタック" ? "attack" : "block_ev", subj: "mine", f: {nameHas: m[1]}};
  if (/^このスピリットが回復した$/.test(c)) return {ev: "untapped", subj: "self"};
  if ((m = c.match(/^(相手|自分)の(.*?)スピリットが回復した$/))) { const f = desc(m[2]); return f && {ev: "untapped", subj: m[1] === "相手" ? "op" : "mine", f}; }  // 4期
  if ((m = c.match(/^(相手|自分)のバーストが発動した$/))) return {ev: "burst_done", subj: m[1] === "相手" ? "opp" : "me"};  // 4期
  if ((m = c.match(/^(.*?)自分の(.*?)スピリットがブロックした$/))) { const f = desc(m[1] + m[2]); return f && {ev: "block_ev", subj: "mine", f}; }
  if ((m = c.match(/^(?:ターンの最初に)?(.*?)自分の(.*?)スピリットがアタックした$/))) { const f = desc(m[1] + m[2]); return f && {ev: "attack", subj: "mine", f}; }
  if ((m = c.match(/^(相手によって)?自分のライフが減った$/))) return {ev: "life_lost", subj: "me", byOp: !!m[1]};
  if (/^相手のライフが減った$/.test(c)) return {ev: "life_lost", subj: "opp"};
  if ((m = c.match(/^自分のネクサスが(相手の効果で)?破壊された$/))) return {ev: "destroyed_any", subj: "myNexus", byOpFx: !!m[1]};  // 2期
  if ((m = c.match(/^(.*?)自分の(.*?)スピリットが(相手によって|相手の効果で|BP比べで)?破壊された$/))) { const f = desc(m[1] + m[2]); return f && {ev: "destroyed_any", subj: "mine", f, how: m[3] || null}; }
  if ((m = c.match(/^(?:自分が)?(.*?)相手のスピリットを破壊した$/))) { const f = desc(m[1]); return f && {ev: "destroyed_any", subj: "opsp", f}; }  // 例：自分が相手のスピリットを破壊した・BP2000以下の相手のスピリットを破壊した
  if ((m = c.match(/^(.*?)自分の(.*?)スピリットが召喚された$/))) { const f = desc(m[1] + m[2]); return f && {ev: "summoned", subj: "mine", f}; }
  return null;
}

const KEYWORD_LINE = /^(【チーム：[^】]*】|《[^》]+》|トラッシュのEXシンボルを除外し軽減できる。|自分の.シンボルがあればソウルコアだけで使用できる。|このカードはメインステップでは使用できない。|このカードはデッキに入れられない。)$/;

// バーストの本文の旧い書き方：「〜とき、」は条件（「〜なら、」）・「この効果発揮後、」は「その後、」
const burstText = t => t.replace(/この効果発揮後、/g, "▲発揮後▲").replace(/(?:の)?とき、/g, "なら、").replace(/ていたら、/g, "ていたなら、");
// バーストの条件 → 出来事（4期。2026-12-12）。召喚時の発揮後は engine.js が自動の能力を処理し終えたときに起こす summon_trig_done
const BURST_EV = {"自分のライフ減少後": {ev: "life_lost", subj: "me"}, "相手による自分のスピリット破壊後": {ev: "destroyed_any", subj: "mine", byOpAny: true},
  "相手の『このスピリットの召喚時』発揮後": {ev: "summon_trig_done", subj: "op"}, "相手の効果によって相手の手札が増えた後": {ev: "hand_added", subj: "opp"}, "相手の『召喚時』発揮後": {ev: "summon_trig_done", subj: "op"}, "相手の『このスピリットかブレイヴの召喚時』発揮後": {ev: "summon_trig_done", subj: "op", braveToo: true}, "相手のスピリットのアタック後": {ev: "attack", subj: "op"},
  // 6期（推定：⟦両⟧＝スピリット/アルティメット・⟦極⟧＝アルティメットだけ）
  "相手による自分の⟦両⟧スピリット破壊後": {ev: "destroyed_any", subj: "mine", byOpAny: true, spu: true}, "相手による自分の⟦極⟧スピリット破壊後": {ev: "destroyed_any", subj: "mine", byOpAny: true, ult: true},
  "相手による自分のスピリット消滅/破壊後": {ev: "destroyed_any", ev2: "vanished", subj: "mine", byOpAny: true}, "相手の⟦両⟧スピリットのアタック後": {ev: "attack", subj: "op", spu: true},
  "相手の『このスピリット/ブレイヴの召喚時』発揮後": {ev: "summon_trig_done", subj: "op", braveToo: true}, "相手の効果によって相手の手札が増えた後": {ev: "hand_up", subj: "op"}};
// 7期 BS36〜 《封印時》（＝《封印中》：自分のソウルコアがライフにあるとき）：「《封印時》さらに、〜」は前の文の続き（「自分が封印中なら、さらに、〜」）。「〜した時、」は前の見出しを借りた出来事にする
function seal7(t) {
  if (!/《封印時》/.test(t)) return t;
  const L = t.split("\n");
  for (let i = 1; i < L.length; i++) {
    const m = L[i].match(/^《封印時》さらに、(.+)$/); if (!m) continue;
    let j = i - 1; while (j >= 0 && !L[j].trim()) j--; if (j < 0) continue;
    if (/(?:とき|時)、/.test(m[1].split("。")[0])) { let k = i - 1; while (k >= 0 && !/^(?:\[Lv|『)/.test(L[k])) k--; const hd = k >= 0 ? L[k].match(/^(?:\[Lv[^\]]*\])?(?:『[^』]*』)?/)[0] : ""; L[i] = "《封印時》" + hd + m[1]; }
    else { L[j] = L[j].replace(/\s+$/, "") + "自分が封印中なら、さらに、" + m[1]; L[i] = ""; }
  }
  return L.join("\n");
}
function parseLine(line, idx) {
  const gm = line.match(/〔このネクサスのコア(\d+)個をボイドに置く〕/);
  if (!gm) return parseLine0(line, idx);
  const ab = parseLine0(line.replace(gm[0], ""), idx); ab.line = line;
  if (ab.kind === "activated" && ab.steps) { ab.steps = [{op: "godPay", n: +gm[1]}].concat(ab.steps); ab.godPay = +gm[1]; }
  return ab;
}
function parseLine0(line, idx) {
  const ab = {id: idx, line, lv: null, trig: null, period: null, act: null, once: false, kind: "other", steps: null};
  let s = line.trim(), m, unknownCond = false;
  if ((m = s.match(/^【チーム[:：][^】]*】(?=\S)(.+)$/s)) && !/^【チーム/.test(m[1])) { const a2 = parseLine0(m[1], idx); a2.line = line; return a2; }  // 6期：行頭の【チーム：…】は読み飛ばす（チーム名は効果文のまま engine が見る）
  if (/^(?:\[Lv[^\]]*\])?『(?:このスピリット\/アルティメット\/ブレイヴの)?召喚時』効果は発揮されない。?$/.test(s)) { const lm = s.match(/^\[Lv(\d)(?:-(\d))?\]/); if (lm) { ab.lv = []; for (let i = +lm[1]; i <= +(lm[2] || lm[1]); i++) ab.lv.push(i); } ab.kind = "static"; ab.text = s; ab.steps = [{op: "flag", tgt: "rule", who: "both", k: "noSummonTrig", f: {}, dur: "static"}]; return ab; }  // 7期 BS40-077（『召喚時』は見出しではない。ブレイヴの召喚時も止める：推定）
  if (/^(?:左右|右|左)?合体条件[:：][^\n]*$/.test(s) || /^\/[^\n]*[&＆]創界神ネクサス$/.test(s)) { ab.kind = "keyword"; ab.text = s; ab.steps = []; return ab; }  // 合体条件の行（engine.js fuseCondOf が効果文から読む。7期は《》なしの行もある）
  { const mp = s.match(/^((?:\[Lv[^\]]*\])?(?:『[^』]*』)?)(?:このスピリット|このネクサス)にソウルコアが置かれているなら、(.+(?:時|とき)、.+)$/);  // 「このスピリットにソウルコアが置かれているなら、〜した時、〜」：出来事の能力に条件（pre）を付ける
    if (mp) { const a2 = parseLine0(mp[1] + mp[2], idx); if (a2.kind === "event" && a2.steps) { a2.pre = a2.pre ? {t: "and", a: {t: "self_soul"}, b: a2.pre} : {t: "self_soul"}; a2.line = line; return a2; } } }
  // 7期 BS38〜「手札にあるこのスピリットカードは、〔出来事〕時、コストを支払わずに召喚できる」：手札（トラッシュ）にあるときの出来事の効果（zone hand/trash）
  if ((m = s.match(/^(?:\[Lv[^\]]*\])?(【不死[:：][^】]*】『お互いのアタックステップ』)?(?:自分の)?(手札|トラッシュ|手札\/トラッシュ)にあるこの(?:スピリット|アルティメット)?カードは、(.+?)(?:時|とき)?、?(コストを支払わずに)?召喚できる。?$/))) {  // BS39-RV004：「【不死：3/5/6】『お互いのアタックステップ』〜とき召喚できる」（コストを支払う。アタックステップだけ）
    const fu = m[1]; m.splice(1, 1); const e = parseEvent(m[2].replace(/(?:時|とき)$/, "")), fr = !!m[3];
    if (e) { if (fu) { ab.pre = {t: "step_attack", who: "both"}; ab.kw = "不死"; } ab.kind = "event"; ab.zone = m[1] === "トラッシュ" ? "trash" : "hand"; if (m[1] === "手札/トラッシュ") ab.zones = ["hand", "trash"]; ab.trig = null; ab.lv = null; ab.ev = e; ab.text = s; ab.steps = [{op: "may", what: fr ? "このカードをコストを支払わずに召喚する" : "このカードをコストを支払って召喚する"}, {op: "selSrc"}, {op: "summon", tgt: "sel", how: "召喚", free: fr}]; return ab; }
  }
  if ((m = s.match(/^(?:\[Lv[^\]]*\])?(?:自分の)?トラッシュにあるこの(?:スピリット|ブレイヴ|ネクサス)?カードは、(.+?)(?:時|とき)、手札に戻(?:る|す|(せる))(ことができる)?。?$/))) {  // 7期 BS39-050「トラッシュにあるこのブレイヴカードは、〜時、手札に戻ることができる」
    const e = parseEvent(m[1]); if (e) { ab.kind = "event"; ab.zone = "trash"; ab.trig = null; ab.lv = null; ab.ev = e; ab.text = s; ab.steps = (m[2] || m[3] ? [{op: "may", what: "トラッシュのこのカードを手札に戻す"}] : []).concat([{op: "selSrc"}, {op: "act", what: "bounce", tgt: "sel"}]); return ab; }  // BS42-088：「手札に戻る」は必ず
  }
  if (/^このスピリットカードが相手の「デッキ破棄効果」で破棄されるとき、このターン(?:の間|中)、自分のデッキは破棄され(?:ず、|ない。)このスピリットカードは、トラッシュに置くかわりに、コストを支払わずに召喚できる。?$/.test(s)) {  // 7期 BS41-001 ほか（破棄されたあとトラッシュから召喚に近似）
    ab.kind = "event"; ab.zone = "trash"; ab.trig = null; ab.lv = null; ab.ev = {ev: "milled_self", subj: "self", byOp: true}; ab.text = s; ab.steps = [{op: "turnRule", r: {k: "noMill", who: "me"}, text: "このターン中、自分のデッキは破棄されない"}, {op: "may", what: "このカードをコストを支払わずに召喚する"}, {op: "selSrc"}, {op: "summon", tgt: "sel", how: "召喚", free: true}]; return ab;
  }
  if ((m = s.match(/^このスピリットカードが手元にある(?:間|なら)、(.+?)。?$/))) {  // 7期 BS42-001 ほか：手元にあるあいだの決まり（zone temoto。engine ruleFlags）
    const r = sentence(m[1]); if (r && r.length && r.every(t => t.op === "flag" && t.tgt === "rule")) { ab.kind = "static"; ab.zone = "temoto"; ab.trig = null; ab.lv = null; ab.text = s; ab.steps = r; return ab; }
  }
  if (/^このネクサスカードは、デッキから破棄された(?:時|とき)、コストを支払わずに配置できる。?$/.test(s)) { ab.kind = "event"; ab.zone = "trash"; ab.trig = null; ab.lv = null; ab.ev = {ev: "milled_self", subj: "self"}; ab.text = s; ab.steps = [{op: "may", what: "このネクサスカードをコストを支払わずに配置する"}, {op: "selSrc"}, {op: "summon", tgt: "sel", how: "配置", free: true}]; return ab; }  // 7期 BS42-085
  if (/^相手の「デッキ破棄効果」が発揮するとき、手札にあるこのスピリットカードを破棄するか、コストを支払わずに召喚することで[、▷]このターン(?:の間|中)、お互いのデッキは破棄されない。?$/.test(s)) { ab.kind = "static"; ab.zone = "hand"; ab.trig = null; ab.lv = null; ab.text = s; ab.steps = [{op: "flag", tgt: "self", k: "millGuardHand", dur: "static"}]; return ab; }  // 7期 BS43-RV003 ほか（engine の mill で自動）
  if ((m = s.match(/^デッキからオープンされたこの(スピリット|ネクサス)?カードは、(手札に加えられる|コストを支払わずに(?:配置|召喚)できる)。?$/))) { ab.kind = "static"; ab.zone = "deck"; ab.trig = null; ab.lv = null; ab.text = s; ab.steps = [{op: "flag", tgt: "self", k: "onOpened", act: m[2] === "手札に加えられる" ? "hand" : m[1] === "ネクサス" ? "place" : "summon", dur: "static"}]; return ab; }  // 7期 BS43-023・083（engine の open で自動）
  if ((m = s.match(/^(.+?)(?:なら|間)、セットしているこのカードは相手の効果を受けない。?$/))) { const c = parseCond(m[1]); if (c) { ab.kind = "static"; ab.zone = "burst"; ab.trig = null; ab.lv = null; ab.text = s; ab.steps = [{op: "flag", tgt: "self", k: "burstImmune", c, dur: "static"}]; return ab; } }  // 7期 BS44-012 ほか
  if ((m = s.match(/^自分が(.+?を持つ)スピリットを召喚した(?:時|とき)、手札にあるこのカードをコスト(\d+)として召喚できる。?$/))) { const f = parseDesc(m[1]); if (f) { ab.kind = "event"; ab.zone = "hand"; ab.trig = null; ab.lv = null; ab.ev = {ev: "summoned", subj: "mine", f}; ab.text = s; ab.steps = [{op: "may", what: `このカードをコスト${m[2]}として召喚する`}, {op: "selSrc"}, {op: "summon", tgt: "sel", fixCost: +m[2]}]; return ab; } }  // 7期 BS44-007 ほか
  if ((m = s.match(/^手札にあるこのカードは、(.+?)(?:時|とき)、(?:コスト(\d+)として|(\d+)コスト支払って)召喚できる。?$/))) {  // 7期 BS45-015・032・033：手札から、出来事に合わせて決まったコストで召喚
    const own = /^相手の効果で破棄された$/.test(m[1]), e = own ? {ev: "hand_discarded", subj: "self", byOp: true} : parseEvent(m[1]);
    if (e) { ab.kind = "event"; ab.zone = own ? "trash" : "hand"; ab.trig = null; ab.lv = null; ab.ev = e; ab.text = s; ab.steps = [{op: "may", what: `このカードを${m[2] ? `コスト${m[2]}として` : `${m[3]}コスト支払って`}召喚する`}, {op: "selSrc"}, {op: "summon", tgt: "sel", fixCost: +(m[2] || m[3])}]; return ab; }
  }
  if ((m = s.match(/^自分の([赤紫緑白黄青])の(スピリットの)?効果でデッキからオープンされたこのカードは、?(?:(.+?)なら、)?手札に加えられる。?$/))) { const c = m[3] ? parseCond(m[3]) : null; if (!m[3] || c) { ab.kind = "static"; ab.zone = "deck"; ab.trig = null; ab.lv = null; ab.text = s; ab.steps = [{op: "flag", tgt: "self", k: "onOpened", act: "hand", srcColor: m[1], srcSpirit: !!m[2] || undefined, c: c || undefined, dur: "static"}]; return ab; } }  // 7期 BS44-073 ほか
  if ((m = s.match(/^(セットしている\/)?トラッシュにあるこのカードは、(一切の|相手の)効果を受けない。?$/))) { ab.kind = "static"; ab.zone = "trash"; ab.trig = null; ab.lv = null; ab.text = s; ab.steps = [{op: "flag", tgt: "self", k: "trashImmune", opOnly: m[2] === "相手の" || undefined, dur: "static"}]; if (m[1]) ab.alsoBurst = true; return ab; }  // 7期 BS45-046 ほか・BS43-071
  if (/^このカードはデッキに\d+枚まで入れることができる。?$/.test(s)) { ab.kind = "keyword"; ab.text = s; ab.steps = []; return ab; }  // 7期 BS46-058：デッキの枚数の決まり（遊び方には影響しない）
  if (/^手札にあるこのカードは、相手の効果を受けない。?$/.test(s)) { ab.kind = "static"; ab.zone = "hand"; ab.trig = null; ab.lv = null; ab.text = s; ab.steps = [{op: "flag", tgt: "self", k: "handImmune", dur: "static"}]; return ab; }  // 7期 BS45-021 ほか
  if ((m = s.match(/^セットしているこのカードは、自分のカウントが増えた(?:時|とき)(\d+)以上なら、バースト条件を無視して発動できる。?$/))) { ab.kind = "static"; ab.zone = "burst"; ab.trig = null; ab.lv = null; ab.text = s; ab.steps = [{op: "flag", tgt: "self", k: "burstOnCount", v: +m[1], dur: "static"}]; return ab; }  // 7期 BS52-010 ほか（engine の burstOnCount）
  if (/^セットしているこのカードは、相手によって破棄された(?:時|とき)、バースト条件を無視して発動できる。?$/.test(s)) { ab.kind = "static"; ab.zone = "burst"; ab.trig = null; ab.lv = null; ab.text = s; ab.steps = [{op: "flag", tgt: "self", k: "burstOnBreak", dur: "static"}]; return ab; }  // 7期 BS45-006 ほか（engine の burstDiscard）
  if ((m = s.match(/^このカードがトラッシュにある(?:間|なら)、(.+?)。?$/))) { const r = sentence(m[1]); if (r && r.length && r.every(t => t.op === "flag" && t.tgt === "rule")) { ab.kind = "static"; ab.zone = "trashRule"; ab.trig = null; ab.lv = null; ab.text = s; ab.steps = r; return ab; } }  // 7期 BS50-001 ほか
  if ((m = s.match(/^自分のカード名：「([^」]+)」の効果でデッキからトラッシュに置かれたこのカードは、コストを支払わずに召喚できる。?$/))) { ab.kind = "event"; ab.zone = "trash"; ab.trig = null; ab.lv = null; ab.ev = {ev: "milled_own", subj: "self", srcName: m[1]}; ab.text = s; ab.steps = [{op: "may", what: "このカードをコストを支払わずに召喚する"}, {op: "selSrc"}, {op: "summon", tgt: "sel", free: true}]; return ab; }  // 7期 BS50-001 ほか
  if ((m = s.match(/^相手の「デッキ破棄効果」で破棄されるこのカードは、トラッシュに置かれる前に、コストを支払わずに召喚できる。(さらに、このターン中、自分のデッキは破棄されない。)?$/))) { ab.kind = "event"; ab.zone = "trash"; ab.trig = null; ab.lv = null; ab.ev = {ev: "milled_self", subj: "self", byOp: true}; ab.text = s; ab.steps = [{op: "may", what: "このカードをコストを支払わずに召喚する"}, {op: "selSrc"}, {op: "summon", tgt: "sel", free: true}].concat(m[1] ? [{op: "ifdid"}, {op: "turnRule", r: {k: "noMill", who: "me"}, text: "このターン中、自分のデッキは破棄されない"}] : []); return ab; }  // 7期 BS53-012 ほか（破棄されたあとトラッシュから召喚に近似）
  // 7期 転醒（BS52〜）：A面「《転醒：自分のカウントN以下(転醒は同時に使えない)》このスピリットがアタックした時、このスピリットを裏返せる」＝アタックしたとき、カウントがN以下なら裏返せる（B面の面に変わる）。
  //   B面「この面に裏返った時、フィールドに残り、カウント+Nする(…)」＝裏返ったときカウント+N（engine.js op tenkai が読む）
  { const lm = s.match(/^\[Lv(\d)(?:-(\d))?\]/), setLv = () => { if (lm) { ab.lv = []; for (let i = +lm[1]; i <= +(lm[2] || lm[1]); i++) ab.lv.push(i); } };
    if ((m = s.match(/^この面に裏返った時、フィールドに残り、カウント\+(\d+)する[(（][^)）]*[)）]$/))) { ab.kind = "static"; ab.text = s; ab.steps = [{op: "flag", tgt: "self", k: "tenkaiCount", v: +m[1], dur: "static"}]; return ab; }  // 部品 tenkaiCount
    if ((m = s.match(/^(?:\[Lv[^\]]*\])?《転醒[:：]([^》]*)》(?:このスピリットがアタックした時、(?:自分の([赤紫緑白黄青](?:\/[赤紫緑白黄青])*)のミラージュをセットしていれば、)?)?このスピリットを裏返せる。?$/)) && /アタックした時/.test(s)) {
      const cm = m[1].match(/^自分のカウント(\d+)以下/);
      if (cm || m[1] === "") { setLv(); ab.kind = "trigger"; ab.trig = ["attack"]; ab.text = s; ab.tenkai = cm ? {cntMax: +cm[1]} : {};
        const c = m[2] ? parseCond(`自分の${m[2]}のミラージュをセットしている`) : null;
        ab.steps = (c ? [{op: "if", c, skip: 2}] : []).concat([{op: "may", what: "このスピリットを裏返す（転醒）"}, {op: "tenkai", cntMax: cm ? +cm[1] : null}]); return ab; } }
    // 7期 転醒の一般形：「《転醒：自分のカウントN以下(…)》〔出来事〕とき、このスピリット/ネクサスを裏返せる。…」：《転醒》を外した行として読み、裏返す手順（tenkai）にカウントの条件を付ける
    if ((m = s.match(/^(\[Lv[^\]]*\])?《転醒[:：]([^》]*)》(.+)$/))) {
      const cm = m[2].match(/^自分のカウント(\d+)以下/);
      if (cm || m[2] === "") {
        const a2 = parseLine0((m[1] || "") + m[3], idx), tk = (a2.steps || []).find(t => t.op === "tenkai");
        if (a2.steps && tk) { if (cm) tk.cntMax = +cm[1]; a2.tenkai = cm ? {cntMax: +cm[1]} : {}; a2.line = line; return a2; }
      }
    }
  }
  // 7期 「このスピリットカードは、マジックカードとしても扱う」＋［フラッシュ/メイン］（この効果は、フィールドにいるなら、使用できない）本文：手札から、カード自身のコスト（軽減つき）を払って使う起動効果。使ったらトラッシュへ（マジックと同じ）
  if ((m = s.match(/^\[(フラッシュ|メイン)\]（この効果は、フィールドにいるなら、使用できない）(.*)$/))) {
    const st0 = m[2].trim() ? body(m[2].trim()) : null;
    if (st0) { ab.kind = "activated"; ab.zone = "hand"; ab.act = [m[1]]; ab.asMagic = true; ab.text = s; ab.steps = [{op: "pay", n: 0, reds: []}].concat(st0, [{op: "magicSelfEnd"}]); return ab; }
  }
  // 7期【アクセル】：［フラッシュ/メイン］【アクセル】コストN色色（この効果は手札から使用できる）本文。この効果発揮後、このカードはオープンして手元に置く。
  //   → 手札から使う起動効果（zone hand）。手順の先頭に pay（コストN・軽減シンボル reds）、最後に temotoSelf（手元の印）
  if ((m = s.match(/^\[(フラッシュ|メイン)\]【アクセル】コスト[:：]?(\d+)([赤紫緑白黄青◇神]*)（この効果は手札から使用できる）(.*)$/))) {
    const temoto = /この効果発揮後、このカードはオープンして手元に置く/.test(m[4]), rest = m[4].replace(/この効果発揮後、このカードはオープンして手元に置く。?/, "").trim();
    const st0 = rest ? body(rest) : [];
    ab.kind = "activated"; ab.zone = "hand"; ab.act = [m[1]]; ab.accel = true; ab.text = s;
    ab.steps = st0 && [{op: "pay", n: +m[2], reds: [...m[3]].filter(ch => "赤紫緑白黄青".includes(ch))}].concat(st0, temoto ? [{op: "temotoSelf"}] : []);
    if (!ab.steps) ab.kind = "other";
    return ab;
  }
  // 6期《召喚条件：…》：アルティメットを召喚できる条件（engine.js ultCondOk）。「AとB」は両方・「A か、B」はどちらか
  if ((m = s.match(/^《召喚条件[:：](.+)》$/))) {
    ab.kind = "summonCond"; ab.text = s; if (m[1] === "無し") { ab.steps = []; return ab; }
    const one0 = x => { let mm; if ((mm = x.match(/^自分の([^の赤紫緑白黄青\d\/「」：⟦⟧]+)スピリット(\d+)体以上$/))) return parseCond(`自分の系統：「${mm[1]}」を持つスピリットが${mm[2]}体以上`); if ((mm = x.match(/^自分の(.*?)創界神ネクサス(\d+)つ以上$/))) { const f = mm[1] ? parseDesc(mm[1]) : {}; return f ? {t: "count", who: "me", type: "nexus", f: Object.assign(f, {god: true}), min: +mm[2]} : null; } return undefined; };  // 7期 BS45-069 ほか：「自分の星竜スピリット1体以上」「自分の赤の創界神ネクサス1つ以上」
    const one = x => { const r0 = one0(x); return r0 !== undefined ? r0 : one1(x); };
    const one1 = x => parseCond((/^(自分|相手|コスト|系統)/.test(x) ? x : "自分の" + x).replace(/([赤紫緑白黄青](?:\/[赤紫緑白黄青])*)(⟦[両極]⟧)?(スピリット|ネクサス)/, "$1の$2$3").replace(/(スピリット|ネクサス)(\d+)(体|つ)以上$/, "$1が$2$3以上"));
    const parts = m[1].split(/か、/), conds = parts.map(x => { const ys = x.split(/と(?=[赤紫緑白黄青])/).map(one); return ys.every(Boolean) ? ys.reduce((a, b) => ({t: "and", a, b})) : null; });
    if (conds.every(Boolean)) { ab.c = conds.reduce((a, b) => ({t: "or", a, b})); ab.steps = []; } else ab.kind = "other";
    return ab;
  }
  // 6期【トリガーカウンター】：手札のこのカードは、相手の Uトリガーがヒットした時に召喚できる（ヒット効果の前。このシミュではその Uトリガーの効果の後：推定）。召喚したら ■ 以降
  if ((m = s.match(/^(?:【トリガーカウンター】)?手札にあるこの(?:ブレイヴ|スピリット|⟦極⟧スピリット)カードは、相手の(?:W)?Uトリガーがヒットした時、ヒット効果発揮前に召喚できる。?(?:召喚後次の効果を発揮する。■(.+?))?。?$/))) {
    const r = m[1] ? body(m[1]) : []; ab.kind = "event"; ab.zone = "hand"; ab.ev = {ev: "utrig", subj: "me", hit: true}; ab.text = s;
    ab.steps = r && [{op: "may", what: "手札のこのカードを召喚する"}, {op: "selSrc"}, {op: "summon", tgt: "sel", how: "召喚", tc: true}, {op: "ifdid"}].concat(r); return ab;
  }
  // 6期：トラッシュにあるこのカードは、〜時、手札に戻る（トラッシュで誘発。BS23-005 と同じ手順）
  if (SPLIT_ON && (m = s.match(/^トラッシュにあるこの(?:スピリット|ブレイヴ|⟦極⟧スピリット)?カードは、(.+?)(?:とき|時|後)に?、?手札に戻る。?$/))) {
    const e = parseEvent(m[1].replace(/発動$/, "発動後"));
    if (e && ["me", "mine"].includes(e.subj)) { ab.kind = "event"; ab.zone = "trash"; ab.ev = e; ab.text = s; ab.steps = [{op: "selSrc"}, {op: "act", what: "bounce", tgt: "sel"}]; return ab; }
  }
  // 6期：手札にあるこのカードは、〜時、コストを支払わずに召喚できる（手札で誘発）
  if (SPLIT_ON && (m = s.match(/^(手札|トラッシュ)にあるこの(?:スピリット|⟦極⟧スピリット|アルティメット|ブレイヴ)?カードは、(.+?)(?:とき|時)、コストを支払わずに召喚できる。?$/))) {  // トラッシュ：6期 BS24-080
    const e = parseEvent(m[2]);
    if (e && ["me", "mine", "uGuardMe"].includes(e.subj)) { ab.kind = "event"; ab.zone = m[1] === "手札" ? "hand" : "trash"; ab.ev = e; ab.text = s; ab.steps = [{op: "may", what: m[1] + "のこのカードをコストを支払わずに召喚する"}, {op: "selSrc"}, {op: "summon", tgt: "sel", how: "召喚", free: true}]; return ab; }
  }
  // 6期：相手の Uトリガー（や効果）でデッキからトラッシュに置かれた時（トラッシュで誘発）
  if ((m = s.match(/^このスピリットカードは、相手のUトリガー(\/「デッキ破棄効果」)?によって自分のデッキからトラッシュに置かれた時、コストを支払わずに召喚できる。?(さらに、このターン中、自分のデッキは破棄されない。?)?$/))) {
    ab.kind = "event"; ab.zone = "trash"; ab.ev = Object.assign({ev: "utrig", subj: "selfMilled", byOp: true}, m[1] ? {ev2: "milled"} : {}); ab.text = s;
    ab.steps = [{op: "may", what: "トラッシュのこのカードをコストを支払わずに召喚する"}, {op: "selSrc"}, {op: "summon", tgt: "sel", how: "召喚", free: true}].concat(m[2] ? [{op: "flag", tgt: "rule", who: "me", k: "noMill", dur: "turn"}] : []); return ab;  // m[2]：BS25-042「さらに、このターン中、自分のデッキは破棄されない」
  }
  // 6期：Uトリガーでめくられたら、その Uトリガーをガードにする（engine.js utrig が見る）
  if ((m = s.match(/^このスピリットカードは、(.*?)相手の(?:(.*?)⟦極⟧スピリットの)?Uトリガーによって自分のデッキからトラッシュに置かれた時、そのUトリガーをガード(?:と)?する。?$/))) {
    const f = parseDesc((m[1] || "") + (m[2] || "") + "⟦極⟧"); if (f) { ab.kind = "uGuard"; ab.f = f; ab.text = s; ab.steps = []; } return ab;
  }
  // 6期 BS29-008・BS29-024：ガードにして、さらにドロー／このカードを手札に
  if ((m = s.match(/^このスピリットカードは、相手のUトリガーによって自分のデッキからトラッシュに置かれた時、(?:自分はデッキから(\d+)枚ドローし、)?そのUトリガーをガードとする。(その後、このカードを手札に加える。)?$/))) {
    ab.kind = "uGuard"; ab.f = {}; ab.text = s; ab.steps = []; ab.uThen = Object.assign({}, m[1] ? {draw: +m[1]} : {}, m[2] ? {toHand: true} : {}); return ab;
  }
  // 【転召：コストN以上/トラッシュ|ボイド】：召喚コストの支払い後、コストN以上の自分のスピリット1体のコアすべてを指定の場所へ（初年度。召喚時の最初に処理する）
  if ((m = s.match(/^【転召[:：]コスト(\d+)以上\/(トラッシュ|ボイド)】/))) {
    ab.kind = "trigger"; ab.trig = ["summon"]; ab.text = s; ab.tenshou = {min: +m[1], to: ZONE[m[2]]};
    ab.steps = [{op: "sel", who: "me", type: "spirit", n: 1, upto: false, chooser: "me", f: {costMin: +m[1], notSelf: true, tenshouOf: "self"}}, {op: "tenshouAlt"}, {op: "rmcore", tgt: "sel", until: 0, to: ZONE[m[2]], keepSoul: false}];
    return ab;
  }
  // ［バースト：条件］本文（4期）：セットしたバーストの、条件の出来事で誘発する能力（zone burst。engine.js fireEvent が見る）。最初に「発動する？」を聞き、発動したら本文
  if ((m = s.match(/^\[バースト[:：]([^\]]+)\](.*)$/))) {
    const B = BURST_EV[m[1]], st = B && body(burstText(m[2]));
    ab.burst = m[1]; ab.text = m[2];
    if (B) { ab.kind = "event"; ab.zone = "burst"; ab.ev = B; ab.steps = st ? [{op: "may", what: "バーストを発動する", burst: true}, {op: "burstOpen"}, ...st] : null; }
    return ab;
  }
  if (/^召喚コスト支払い後、コスト\d+以上の自分のスピリット1体のコアすべてを(ボイド|トラッシュ)に置かなければならない。?$/.test(s)) { ab.kind = "keyword"; return ab; }
  {  // 「『自分のターン』トラッシュのこのカードは、〜時、（〜なら、）手札に戻せる」：トラッシュで誘発
    const t = s.replace(/^(『[^』]+』|〔[^〕]+〕)+/, ""), mm = t.match(/^トラッシュのこのカードは、(.+?)時、(.+)$/);
    if (mm) {
      for (const h of s.slice(0, s.length - t.length).match(/『[^』]+』|〔[^〕]+〕/g) || []) { if (h[0] === "『" && PERIOD.has(h.slice(1, -1))) ab.period = h.slice(1, -1); if (/ターン1回/.test(h)) ab.once = true; }
      if (/自身は同じカード名のこの効果をターンに\d+回しか使えない/.test(mm[2])) ab.once = "name";
      const ev = parseEvent(mm[1]), st = ev && body(mm[2]);
      if (ev && st && !st.some(x => x.op === "note")) { ab.kind = "event"; ab.zone = "trash"; ab.ev = ev; ab.steps = st; ab.text = t; return ab; }
    }
  }
  if ((m = s.match(/^(?:\[Lv[^\]]*\])?(?:〔[^〕]+〕)?(.*?)自分の効果でコストを支払う時、このネクサスを疲労できる。そうしたなら、1コストを支払ったものとして扱う。?$/))) {
    const f = parseDesc(m[1]); const lm = s.match(/^\[Lv(\d+)(?:-(\d+))?\]/);
    if (f) { if (lm) { ab.lv = []; for (let i = +lm[1]; i <= +(lm[2] || lm[1]); i++) ab.lv.push(i); } ab.kind = "static"; ab.text = s; ab.steps = [{op: "flag", tgt: "rule", k: "payHelp", f, dur: "static"}]; return ab; }
  }
  if ((m = s.match(/^手札のこのカードは、自分が【Fチェンジ】を発揮する時、(.+?)なら、コスト(\d+)にできる。?$/))) {
    const c = parseCond(m[1]); if (c) { ab.kind = "static"; ab.steps = [{op: "fchangeCost", c, set: +m[2]}]; return ab; }
  }
  if (/^(?:このネクサス(?:\/スピリット)?は創界(?:神|石)ネクサス対象の効果しか受けない|◆)/.test(s)) { ab.kind = "keyword"; ab.text = s; ab.steps = []; return ab; }  // 創界神・創界石の注意書き（engine.js が決まりとして処理する。7期：◆の行はすべて）
  if ((m = s.match(/^《(真・)?神託》((?:〔[^〕]*〕)+)$/))) {  // 創界神の《神託》〔系統/系統＆コストN以上〕〔色＆系統＆ブレイヴ〕：条件のどれかに合う対象を召喚（/煌臨）したとき、ボイドからコア1個を置ける
    const groups = [...m[2].matchAll(/〔([^〕]*)〕/g)].map(g => { const f = {}; let ok = true;
      for (const tk of g[1].split(/[＆&]/)) { let q;
        if ((q = tk.match(/^コスト(\d+)以上$/))) f.costMin = +q[1]; else if ((q = tk.match(/^コスト(\d+)以下$/))) f.costMax = +q[1];
        else if (/^[赤紫緑白黄青]$/.test(tk)) f.color = tk; else if (tk === "ブレイヴ") f.brave = true; else if (tk === "アルティメット") f.ult = true;
        else if (/^[ぁ-んァ-ヶ一-龥\/]+$/.test(tk)) f.fam = tk.split("/"); else ok = false; }
      return ok ? f : null; });
    if (groups.every(Boolean)) { ab.kind = "keyword"; ab.text = s; ab.steps = []; ab.oracle = groups; ab.trueOracle = !!m[1]; return ab; }
  }
  if (/^\[ミラージュ[:：][^\]]*\]$/.test(s)) { ab.kind = "keyword"; ab.text = s; ab.steps = []; return ab; }  // ミラージュのコスト欄（engine.js mirageCost が読む）
  if (/^《OC条件[:：][^》]*》$/.test(s)) { ab.kind = "keyword"; ab.text = s; ab.steps = []; return ab; }  // 《OC条件：カウントN以上》は Lv 欄の OC の段（face.oc）が持つ
  // 7期〜 ［フラッシュ］《顕現：「創界神ネクサスの名前」＆C数以上》『期間』自分のソウルコアをトラッシュに置くことで、対象から1コスト支払って手札から召喚する（engine.js actKengen）
  if ((m = s.match(/^\[フラッシュ\]《顕現[:：]「([^」]+)」(?:＆C(\d+)以上)?》『([^』]+)』自分のソウルコアをトラッシュに置くことで[、▷]対象から1コスト支払って手札から召喚する。?$/)) && PERIOD.has(m[3])) {
    ab.kind = "kengen"; ab.period = m[3]; ab.text = s; ab.nx = m[1]; if (m[2]) ab.cnt = +m[2]; ab.steps = []; return ab;
  }
  // 7期〜 ［フラッシュ］《煌臨：条件》『期間』自分のソウルコアをトラッシュに置くことで、対象の自分のスピリットに手札から重ねる：手札のこのカードを、条件に合う自分のスピリットに重ねる（engine.js actKourin）
  // 契約煌臨・F契約煌臨は魂状態・契約カードが要るので読まない（kind other のまま）。条件の語は kf（cardOk の絞り）にする。読めない語があれば読まない
  if ((m = s.match(/^\[フラッシュ\]《((?:契約|[ＦF]契約)?)煌臨(?:[:：]([^》『]*))?》?『([^』]+)』(.*)$/)) && m[1] !== "F契約" && m[1] !== "Ｆ契約" && PERIOD.has(m[3])) {
    const mb = m[4].replace(/⟦両⟧スピリット/g, "スピリット/アルティメット").replace(/⟦極⟧スピリット/g, "アルティメット").match(/^自分のソウルコア(?:（ソウルコア）)?をトラッシュに置くことで[、▷](?:対象の|手札にあるこのカードを《系統：[^》]*》の)自分の(スピリット|アルティメット|スピリット\/アルティメット)に(?:手札から|同じ状態で)重ねる。?$/);
    const kf = {}; let okc = !!mb, cnt = null;
    for (const tk of (m[2] || "").split(/[＆&]/).map(x => x.trim()).filter(Boolean)) {
      let q;
      if ((q = tk.match(/^コスト(\d+)以上$/))) kf.costMin = +q[1];
      else if ((q = tk.match(/^コスト(\d+)以下$/))) kf.costMax = +q[1];
      else if ((q = tk.match(/^コスト(\d+)$/))) kf.costIn = [+q[1]];
      else if ((q = tk.match(/^Lv(\d+)$/))) kf.lv = +q[1];
      else if (tk === "煌臨中") kf.hasKou = true;
      else if (tk === "転醒後") kf.afterTenkai = true;
      else if ((q = tk.match(/^([赤紫緑白黄青])(\d)色$/))) { kf.color = q[1]; kf.nColors = +q[2]; }  // 7期 BS54「赤1色」
      else if (/^(?:「[^」]+」\/?)+$/.test(tk)) { const ns = tk.match(/「([^」]+)」/g).map(x => x.slice(1, -1)); kf.anyOf = ns.flatMap(n => [{nameHas: n}, {fam: [n]}]); }  // 「ウルトラマン」：カード名に含むか、その系統（推定）  // 絞り afterTenkai：転醒した（B面の）スピリット
      else if (/^[ぁ-んァ-ヶ一-龥]+(?:\/[ぁ-んァ-ヶ一-龥]+)+$/.test(tk) && !/^[赤紫緑白黄青](?:\/[赤紫緑白黄青])+$/.test(tk)) kf.fam = tk.split("/");  // 系統はどれか（機獣/武装）
      else if (/^[赤紫緑白黄青]$/.test(tk)) kf.color = tk;
      else if (/^[赤紫緑白黄青](?:\/[赤紫緑白黄青])+$/.test(tk)) kf.colorIn = tk.split("/");
      else if ((q = tk.match(/^C(\d+)以上$/)) && m[1]) cnt = +q[1];  // 契約煌臨：カウントN以上
      else if (/^[ぁ-んァ-ヶ一-龥]+$/.test(tk) && (m[1] || !/契約/.test(tk))) kf.fam = [tk];  // 契約煌臨の「刃契約」などは契約カードの系統
      else okc = false;
    }
    if (okc) {
      const kinds = {"スピリット": ["spirit"], "アルティメット": ["ultimate"], "スピリット/アルティメット": ["spirit", "ultimate"]}[mb[1]];
      ab.kind = "kourin"; ab.period = m[3]; ab.text = s; ab.kf = kf; ab.tk = kinds; ab.cost = "soul"; ab.steps = []; if (m[1]) ab.contract = true; if (cnt != null) ab.cnt = cnt; return ab;
    }
  }
  if ((m = s.match(/^\[フラッシュ\]手([札元])にあるこのカードは、(?:(.+?)(?:なら|とき)、)?(?:コスト(\d+)として|(\d+)コスト支払って)召喚できる。(この効果で召喚した(?:時|とき)、《神託》は発揮されない。)?$/))) {  // 7期 BS45-031・058：フラッシュタイミングに手札（手元）から、決まったコストで召喚
    const c = m[2] ? parseCond(m[2]) : null;
    if (!m[2] || c) { ab.kind = "static"; ab.text = s; ab.steps = [{op: "flashSummon", c, temoto: m[1] === "元", fixCost: +(m[3] || m[4]), costAs: !!m[3]}]; return ab; }
  }
  // 「[フラッシュ]『相手のアタックステップ』手札のこのカードは、（〜なら、）召喚できる」：フラッシュタイミングに手札から召喚
  if ((m = s.match(/^\[フラッシュ\]『([^』]+)』手[札元]のこのカードは、(?:(.+?)なら、)?(召喚コストの支払いと上に置くコアをリザーブから使用して)?召喚できる。(自身は同じカード名のこの効果をターンに1回しか使えない。)?$/))) {
    const c = m[2] ? parseCond(m[2]) : null;
    if (PERIOD.has(m[1]) && (!m[2] || c)) { ab.kind = "static"; ab.text = s; ab.steps = [{op: "flashSummon", period: m[1], c, reserveOnly: !!m[3], once: !!m[4], temoto: /手元のこのカード/.test(s)}]; return ab; }
  }
  for (let g = 0; g < 10; g++) {
    if ((m = s.match(/^\[Lv(\d+)(?:-(\d+))?\]/))) { const a = +m[1], b = +(m[2] || m[1]); ab.lv = []; for (let i = a; i <= b; i++) ab.lv.push(i); }
    else if ((m = s.match(/^《([^》]+)》/))) { if (/^(?:を持つ|を持たない)/.test(s.slice(m[0].length))) break; /* 「《煌臨》を持つ〜」は本文（BS40-032） */ if (/^封印[時中]$/.test(m[1])) ab.seal = true; /* 《煌封印》は印だけ（意味は未確認。制限なしで読む） */ /* 《封印中》（旧：封印時）：自分のライフにソウルコアが置かれているあいだだけ発揮（engine.js fieldAbs）。真界放などの印 */ }
    else if ((m = s.match(/^【起動：([^】]+)】/))) ab.act = m[1].split("/");
    else if ((m = s.match(/^【([^】]+)】/))) { if (/^(を持つ|を持たない|で|の|が|、|\/【[^】]+】を持)/.test(s.slice(m[0].length))) break; /* 【激突】【水流：…】などは効果の名前（「【装甲】/【超装甲】を持つ」は本文。BS39-048） */ if (/^(地鳴|操霊|増幅|分身|招雷|毒刃)/.test(m[1])) ab.kw = m[1].split("：")[0];  for (const tk of m[1].split("＆")) { if (tk === "煌臨中") ab.kou = true; if (tk === "OC中") ab.ocOn = true; if (tk === "セット中") ab.setOn = true; } if (m[1] === "煌臨中") ab.kou = true; if (m[1] === "契約煌臨元") ab.kmoto = true; if (m[1] === "魂状態") ab.soulSt = true; }
    else if ((m = s.match(/^\/【(?:スピリット|ネクサス|アルティメット)】/))) { /* 【契約煌臨元】/【スピリット】 の種類の印 */ }
    else if ((m = s.match(/^『([^』]+)』/))) { if (TRIG[m[1]]) ab.trig = TRIG[m[1]]; else if (comboTrig(m[1])) ab.trig = comboTrig(m[1]); else if (PERIOD.has(m[1])) ab.period = m[1]; else unknownCond = true; }
    else if ((m = s.match(/^〔([^〕]+)〕/))) { if (m[1].includes("ターン1回")) ab.once = true; else if (m[1].includes("バトル1回")) ab.once = "battle"; else if (/^ゲーム(?:中)?に1回：同名/.test(m[1])) ab.once = "gameName"; else if (/^ターンに1回：同名/.test(m[1])) ab.once = "name"; }  // 〔ゲームに1回：同名〕：同じ名前のカードの効果はゲーム中1回（BS24-X01）。〔ターンに1回：同名〕：同じ名前でターンに1回
    else break;
    s = s.slice(m[0].length);
  }
  if (/この効果はゲーム中に1回しか使えない/.test(s)) ab.once = "gameName";
  if (/この効果はターンに1回しか使えない/.test(s) && !ab.once) ab.once = true;  // 7期：文の途中に書かれた「ターンに1回」  // 7期 BS44-X05：ゲーム中1回（同じ名前のカードで共有。〔ゲーム中1回〕と同じ扱い）
  if (/この効果は重複しない/.test(s)) ab.noStack = true;  // 同じ効果を持つカードが複数いても、1つの出来事（同じバトル・同じ相手）につき1回だけ発揮する（P13-16。2026-12-15）
  if ((m = s.match(/。この効果はターンに1回しか使えない。?$/))) { ab.once = true; s = s.slice(0, m.index + 1); }  // 4期の書き方（〔ターン1回〕と同じ）
  ab.text = s;
  if (/自身は(同じカード名のこの効果|【[^】]+】)をターンに\d+回しか使えない/.test(s)) ab.once = "name";
  const pre = t => { const m = t.match(/^(.+?)なら、/); return m ? parseCond(m[1]) : null; };
  if (KEYWORD_LINE.test(line.trim()) || !s) { ab.kind = "keyword"; return ab; }
  const steps = unknownCond ? null : body(s);
  if (ab.act && ab.act.includes("アタック") && steps && steps.some(t => t.op === "act" && t.what === "deck_bottom" && t.tgt === "self" && t.pre)) { const tag = arr => { for (const t of arr) { if (t.op === "summon") t.via = "onstage"; if (t.steps) tag(t.steps); } }; tag(steps); }  // 6期【オンステージ】（「アタックするかわりにデッキの下に戻すことで▷召喚」）：召喚したスピリットに via onstage（「【オンステージ】で召喚された時」）
  if (ab.kw === "招雷" && steps) { const tag = arr => { for (const t of arr) { if (t.op === "summon") t.via = "shourai"; if (t.steps) tag(t.steps); } }; tag(steps); }  // 6期【招雷】：この効果で召喚したスピリットに via shourai（「【招雷】で召喚された」用）
  if (ab.act) { ab.kind = "activated"; ab.steps = steps; return ab; }
  if (ab.trig) {
    // 期間つきでなく、本文に「〜時、」が無いものだけ自動にする
    ab.kind = "trigger"; ab.steps = steps; if (!ab.steps) ab.pre = pre(s); return ab;
  }
  if ((m = s.match(/^(.+?)。バトル終了時、(.+?)。?$/))) {
    const a = body(m[1], {strict: true}), b = body(m[2]);
    if (a && a.every(x => (x.op === "bp" && x.tgt === "self" && x.dur === "static")) && b) { ab.kind = "event"; ab.ev = {ev: "battle_end", subj: "self"}; ab.steps = b; ab.statics = a; return ab; }
  }
  if ((m = s.match(/^自分(?:の手札にある|[がの])(.*?)(?:スピリットカード|「([^」]+)」)を召喚する時、(?:(.+?)なら、)?(この(?:スピリット|ネクサス)|(.*?)自分の(.*?)スピリットすべて)に、?([赤紫緑白黄青])(?:の)?シンボル(\d+)つを追加する。?$/))) {  // 「赤のシンボル」「すべてに、黄の」（6期 BS24-085・093）
    const f = m[2] ? {nameHas: m[2]} : m[1] === "《合体時》効果を持つ" ? {text: "《合体時》"} : parseDesc(m[1]), c = m[3] ? parseCond(m[3]) : null, tf = m[5] != null ? parseDesc(m[5] + m[6]) : null;
    if (f && (!m[3] || c) && (m[5] == null || tf)) { ab.kind = "static"; ab.steps = (c ? [{op: "if", c, skip: 1}] : []).concat([{op: "flag", tgt: "rule", k: "summonSym", f, tf, v: m[7].repeat(+m[8]), dur: "static"}]); return ab; }
  }
  // 「このスピリットのアタックによって相手のライフが減る時、（〜なら、）減るコアを+N個する」：常時
  if ((m = s.match(/^このスピリットのアタックによって相手のライフが減る時、(?:(.+?)なら、)?減るコアを\+(\d+)個する。?$/))) {
    const c = m[1] ? parseCond(m[1]) : null;
    if (!m[1] || c) { ab.kind = "static"; ab.steps = (c ? [{op: "if", c, skip: 1}] : []).concat([{op: "flag", tgt: "self", k: "lifePlus", v: +m[2], dur: "static"}]); return ab; }
  }
  const em = s.match(/^(.*?)時、([\s\S]*)$/);
  if (em) {
    const ev = parseEvent(em[1]);
    if (ev) { ab.kind = "event"; ab.ev = ev; ab.steps = unknownCond ? null : body(em[2]); if (!ab.steps) ab.pre = pre(em[2]); return ab; }
  }
  const st2 = unknownCond ? null : body(s, {strict: true});
  const STATIC_OK = x => (x.op === "bp" && x.tgt === "self" && x.dur === "static") || x.op === "bpall" || x.op === "if" || x.op === "count" || (x.op === "alt" && x.c) || x.op === "jump" || (x.op === "flag" && ["self", "all", "rule"].includes(x.tgt)) || (x.op === "costmod" && x.set != null);  // costmod：7期 BS38-039「このスピリット/スピリットカードをコストNとして扱う」
  // （flashSummon・costmod はそれぞれの所で読む）
  if (st2 && st2.every(STATIC_OK) && st2.some(x => !["if", "count", "alt", "jump"].includes(x.op))) { ab.kind = "static"; ab.steps = st2; return ab; }
  const cm = costMod(s); if (cm) { ab.kind = "static"; ab.steps = [cm]; return ab; }
  return ab;  // other：期間中に何かが起きた時の効果など（手動）
}

// 手札のこのカードのコストを変える効果（召喚するときに payCost が読む）
function costMod(s) {
  let m, c = null;
  s = s.replace(/。$/, "");
  if ((m = s.match(/^手札にあるこのスピリットカードは、?コスト(\d+)として召喚できる$/))) return {op: "costmod", set: +m[1], onlyVia: "alt"};
  if ((m = s.match(/^このカードを召喚する(?:時|とき)、自分のカウント(\d+)につき、このカードのコストを-(\d+)する$/))) return {op: "costmod", perCount: +m[1], d: +m[2]};  // 7期 BS53-XX01  // 7期 BS36：手札から別のコストで召喚する選択（命令 a.alt。engine.js payCost の via）
  const once = /。自身は同じカード名のこの効果をターンに1回しか使えない$/.test(s); s = s.replace(/。自身は同じカード名のこの効果をターンに1回しか使えない$/, "");
  if ((m = s.match(/^手札のこのカード(?:は|を召喚する時)、(.+?)なら、コスト(\d+)にする$/)) && (c = parseCond(m[1]))) return {op: "costmod", c, set: +m[2], once};
  if ((m = s.match(/^手札のこのカードは、(.*?)自分のスピリット(\d+)体につき、コストを-(\d+)する(?:（最大-(\d+)）)?$/))) {
    const f = parseDesc(m[1]); return f && {op: "costmod", per: {who: "me", type: "spirit", f, per: +m[2]}, d: +m[3], max: m[4] ? +m[4] : null};
  }
  if ((m = s.match(/^手札にあるこのスピリットカードを召喚する(?:時|とき)、自分の手元の【アクセル】を持つ(.*?)スピリットカード1枚につき、コスト-(\d+)される$/))) { const f = parseDesc(m[1]); return f && {op: "costmod", perTemoto: Object.assign(f, {hasAccel: true}), d: +m[2]}; }  // 7期 BS37-071
  if (/^このカードは、【操霊】で召喚する時、軽減シンボルすべてを満たす$/.test(s)) return {op: "costmod", redAll: true, onlyVia: "souryou"};
  if ((m = s.match(/^このカードを召喚する時、(.+?)なら、軽減シンボルすべてを満たす$/)) && (c = parseCond(m[1]))) return {op: "costmod", c, redAll: true};
  if ((m = s.match(/^このカードを召喚する時、(.+?)なら、自分のトラッシュのシンボルでも軽減できる$/)) && (c = parseCond(m[1]))) return {op: "costmod", c, trashSym: true};
  if ((m = s.match(/^このカードを召喚する時、(.+?)なら、相手のリザーブのコア1個につき、軽減シンボル1つを満たせる$/)) && (c = parseCond(m[1]))) return {op: "costmod", c, redPerOpReserve: true};
  return null;
}

// マジック：[メイン]・[フラッシュ] の印の後ろが本文
function parseMagic(effect) {
  const lines = effect.split("\n"), out = [];
  let cur = null;
  lines.forEach((ln, i) => {
    const t = ln.trim(), m = t.match(/^\[(メイン|フラッシュ)\](?:\/\[(メイン|フラッシュ)\])?(.*)$/);  // 初年度は「[メイン]本文」と同じ行に書く
    if (/^\[バースト[:：]/.test(t)) { cur = null; out.push(parseLine(t, i)); return; }  // 【バースト】（4期）：本文の前でも後でも1行
    if (m && cur && !cur.lines.length && !m[3].trim() && out[out.length - 1] === cur) { for (const x of [m[1], m[2]].filter(Boolean)) { const tm = x === "メイン" ? "main" : "flash"; if (!cur.timing.includes(tm)) cur.timing.push(tm); } return; }  // 7期 BS43-093：「［メイン］」「［フラッシュ］」が別の行で続く（本文は共通）
    if (m) { cur = {id: i, kind: "magic", timing: [m[1], m[2]].filter(Boolean).map(x => x === "メイン" ? "main" : "flash"), lines: m[3].trim() ? [m[3].trim()] : []}; out.push(cur); return; }
    if (cur) cur.lines.push(t);
    else if (t) { const ab = parseLine(t, i); if (ab.kind === "event" && ab.zone === "trash") out.push(ab); }  // ［メイン］より前の「トラッシュのこのカードは、〜時」（リバースサンダー）
  });
  for (const ab of out) { if (ab.kind !== "magic") continue; ab.line = ab.lines.join("\n"); ab.text = ab.line;
    let src = ab.lines.join(""); if (/この効果はターンに1回しか使えない。?/.test(src)) { ab.once = true; src = src.replace(/。?この効果はターンに1回しか使えない。?/, "。"); }  // 部品 once（5期）：この効果はターンに1回しか使えない（engine.js magicRules）
    src = src.replace(/\s+$/, "");
    const nw = src.match(/。?(?:この効果は、(『自分のターン』|メインステップ)で使えない|この効果は、『(相手のアタックステップ)』でしか使えない|このマジックカードは(自分の(?:⟦極⟧スピリット|アルティメット)がアタックしている)間しか使えない)。?(?=$|自分の[^。]*シンボルがあるなら)/);  // 4期：使えない時（部品 notWhen。engine.js magicRules）。6期：opAttackOnly・ultAtkOnly
    if (nw) { ab.notWhen = nw[1] === "メインステップ" ? "main" : nw[1] ? "myTurn" : nw[2] ? "opAttackOnly" : "ultAtkOnly"; src = src.slice(0, nw.index) + "。" + src.slice(nw.index + nw[0].length); }
    ab.steps = body(src); delete ab.lines; }
  return out;
}

// 古いカード（エターナル）の書き方を今の書き方にそろえる：［Lv1-Lv2-Lv3］→[Lv1-3]、『このスピリットの召喚時』→『召喚時』、
// 見出しだけの行（［Lv1-Lv2］『このスピリットのアタック時』の改行）は次の行とつなぐ
const OLD_WORDS = [
  [/このターンの間、/g, "このターン中、"], [/このバトルの間、/g, "このバトル中、"],
  [/自分はデッキから(\d+)枚ドロー(する|できる|した後)/g, "$1枚ドロー$2"],
  [/自分のデッキを上から(\d+)枚オープン(する|できる)/g, "自分のデッキの上から$1枚をオープン$2"],
  [/残ったカードは破棄する/g, "残りは破棄する"], [/残ったカードは(?:好きな順番で)?デッキの下に戻す/g, "残りはデッキの下に戻す"],
  [/相手のデッキを上から(\d+)枚破棄する/g, "相手のデッキの上から$1枚を破棄する"],
  [/スピリット\/アルティメット/g, "スピリット"], [/ならば、/g, "なら、"],
  [/このターン中、(相手|自分)のスピリット(\d+)体をBP([+-]\d+)する/g, "$1のスピリット$2体を指定する。このターン中、それをBP$3する"],
];
// 初年度（BS01〜）の書き方 → 今の書き方（2026-12-08 ユーザー指示：主語の無い対象は自分か相手のどちらも取れる、
// 主語の無い「すべて」は自分も相手も含む、『バトル時』は『アタック/ブロック時』、「BPを比べ相手のスピリットだけを破壊したとき」は字のとおり）
const D = "(?:シンボル\\d+つ以上の|このスピリット以外の|コスト[\\d\\/]+の|効果の記述を持たない|コア\\d+個(?:以下|以上)?の|BP\\d+(?:以下|以上)の|コスト\\d+(?:以下|以上)?の|疲労状態の|回復状態の|【[^】]+】を持つ|[赤紫緑白黄青]の|Lv\\d+の)*";
// 主語を補う前に直す言い回し（コアの数の条件など）
// 2期（SD01〜BS09【超星】・P017〜027・PX01〜07）だけに当てる読み替え。OLD_PRE より先に当てる（1期の読みを変えないため分けている）
// 3期（星座編）だけの読み替え。ブレイヴの《合体時》の効果は合体スピリットの効果として働くので、『合体アタック時』は合体中の『アタック時』（2026-12-11）
// 4期（覇王編）だけの読み替え。OLD3 より先に当てる（2026-12-12）
const OLD4 = [
  [/(\[バースト[:：][^\]]+\])\n/g, "$1"],  // 見出しだけの行のバーストは次の行とつなぐ
  [/。(\[フラッシュ\]|\[メイン\])/g, "。\n$1"],  // バーストの本文の後ろに次の能力が続く（BS14-X03）
  [/相手の『このスピリット\/ブレイヴの召喚時』発揮後/g, "相手の『このスピリットかブレイヴの召喚時』発揮後"],  // OLD3 の「スピリット/ブレイヴ」の読み替えより先に
  [/BPを比べ(て)?破壊され/g, "BP比べで破壊され"],  // 6期 BS25-022「BPを比べ破壊された時」
  [/相手は、相手のスピリット1体を疲労させる。自分のアルティメットがいる(?:なら|とき|時)、この効果で疲労させるスピリットを自分で指定する/g, "相手が選ぶ相手のスピリット1体を疲労させる・極なら自分で指定"],  // 6期 BS24-023
  [/相手は、相手の(?:⟦両⟧)?スピリット1体を疲労させる。自分の⟦極⟧スピリットがいる(?:なら|とき|時)、この効果で疲労させるスピリットを自分で指定する/g, "相手が選ぶ相手のスピリット1体を疲労させる・極なら自分で指定"],
  [/相手のスピリット1体を指定できる。このターン(?:中|の間)、相手は、可能ならば必ずそのスピリットでブロックする/g, "相手のスピリット1体を指定し、このターン中、可能ならそれでブロックさせる"],  // 6期 BS24-056
  [/でマジックカードを破棄するたび、/g, "でマジックカードが破棄された時、"],  // 6期 BS24-078（近似：1回の破棄につき1回）
  [/増えたカード1枚につき、相手は、相手の手札1枚を破棄する/g, "増えたカードの枚数だけ、相手の手札を破棄する"],  // 6期 BS24-092
  [/相手の手札にある\/手元に置いてあるカードが合計(\d+)枚以上(?:なら|のとき|の時)、相手は、相手の手札にある\/手元に置いてあるカードを合計(\d+)枚になるように破棄する/g, "相手の手札が$1枚以上なら、相手は、手札が$2枚になるように相手の手札を破棄する"],  // 6期 BS24-112（手元のカードは手札にある）
  [/その後、手札に加えたカードが\[([^\]]+)\]の(?:とき|時)、/g, "その後、手札に加えたカードが「$1」なら、"],  // 6期 BS24-098
  [/を破壊する。この効果では、相手はバースト条件が\[相手による自分のスピリット破壊後\]のバーストを発動できない/g, "を破壊後バーストなしで破壊する"],  // 6期 BS24-099（sentence6x が読む）
  [/を好きな順番でデッキの(上|下)に戻す/g, "をデッキの$1に戻す"],  // 6期 BS24-047：戻す順は選べる（推定：選んだ順で戻す）
  [/ことで、/g, "ことで▷"],  // 「〜することで、〜」：払えるなら払うか聞き、払ったら本文（sentence0）
  [/(自分|相手)(?:の|が)バーストをセットしている(?:間|とき)、/g, "$1のバーストがあるなら、"],  // 部品 burst_set
  [/(自分|相手)(?:の|が)バーストをセットしていない(?:間|とき)、/g, "$1のバーストがないなら、"],
  // @@OLD4-BEGIN
  [/自分のトラッシュにあるカードが([赤紫緑白黄青])のカードだけ(?:の間|のとき)、/g, "自分のトラッシュのカードすべてが$1なら、"],
  [/\[フラッシュ\]【覚醒】自分のスピリットのコアを、好きなだけこのスピリットに置(?:ける|くことができる)。?/g, "【起動：フラッシュ】【覚醒】このスピリット以外の自分のスピリット1体を指定できる。それのコアをこのスピリットに好きなだけ置く。"],
  [/【覚醒】自分のスピリットのコアを、好きなだけこのスピリットに置(?:ける|くことができる)。?/g, "【覚醒】このスピリット以外の自分のスピリット1体を指定できる。それのコアをこのスピリットに好きなだけ置く。"],
  [/『破壊時』このスピリットは手札に戻る/g, "『破壊時』このスピリットを手札に戻す"],
  [/自分はデッキから、このスピリットのLvと同じ枚数ドローする/g, "このスピリットのLvと同じ枚数ドローする"],
  [/『自分のバースト発動後』/g, "自分のバースト発動後時、"],  // 部品 ev burst_done
  [/Uトリガーがヒットするたび、/g, "Uトリガーがヒットした時、"],  // 6期：「ヒットするたび」は「ヒットした時」と同じ（ヒットごとに起きる）
  [/(^|。|』|\]|\n)相手のバースト発動後、/g, "$1相手のバースト発動後時、"],  // 6期 BS24-095：出来事として読む（parseEvent6）
  [/(自分|相手)のバーストがあるなら、手札にあるこのスピリットカードをコスト(\d+)にする/g, "手札のこのカードは、$1のバーストがあるなら、コスト$2にする"],  // costmod
  [/(自分|相手)がバーストをセットしたとき、/g, "$1がバーストをセットした時、"],
  [/(自分|相手)のバーストをセットしたとき、/g, "$1のバーストをセットした時、"],
  [/(以上|以下|しかない|しかいない|\d個|\d体|\d枚)(?:の間|間|のとき|とき)、/g, "$1なら、"],  // 4期の条件「〜の間、」
  [/相手によって([^、。自]*?)自分の([^、。]*?)スピリットが破壊された(とき|時)/g, "$1自分の$2スピリットが相手によって破壊された$3"],
  [/スピリットがBPを比べ([^、。]*?破壊した(?:とき|時))/g, "スピリットがBP比べで$1"],
  [/なら、さらに、/g, "なら、"],
  [/(?:相手によってこのスピリットが|このスピリットが相手によって)破壊された(?:とき|時)、/g, "『破壊時』相手によって破壊されたなら、"],
  [/\]([^\]。『』]*?なら、)『破壊時』/g, "]『破壊時』$1"],
  [/『自分のメインステップ』(?=[^。『]*?ことで[、▷])(?![^。『]*?(?:とき|時)、)/g, "【起動：メイン】"],
  [/『アタック時』ターンに1回、(このスピリットのアタックによって相手のライフを減らした)(?:とき|時)、([^。]+)。/g, "$1時、$2。この効果はターンに1回しか使えない。"],
  [/トラッシュにあるネクサス1つを、コストを支払わずに配置/g, "トラッシュにあるネクサスカード1枚を、コストを支払わずに配置"],
  [/(相手|自分)の([^、。▷『』\[\]]*?)スピリット\/ネクサスのコア(\d+)個を(?:相手の|自分の)?(リザーブ|トラッシュ)に置く/g, "$2$1のスピリット/ネクサス1つを指定する。それのコア$3個を$4に置く"],
  [/(相手|自分)の([^、。▷『』\[\]]*?)スピリットすべてのコア(\d+)個ずつを(?:相手の|自分の)?(リザーブ|トラッシュ)に置く/g, "$2$1のスピリットすべてを指定する。それらのコア$3個ずつを$4に置く"],
  [/(相手|自分)の([^、。▷『』\[\]]*?)(スピリット|ネクサス)のコア(\d+)個を(?:相手の|自分の)?(リザーブ|トラッシュ)に置く/g, (m0, w, d, k, n, z) => d + w + "の" + k + (k === "ネクサス" ? "1つ" : "1体") + "を指定する。それのコア" + n + "個を" + z + "に置く"],
  [/コアが(\d+)個の/g, "コア$1個の"],
  [/『(相手|自分)のアタックステップ』ステップ終了時、/g, "『$1のエンドステップ』"],
  [/アタックして(こなかった|いなかった)ら、/g, "アタックして$1なら、"],
  [/『配置時』手札から配置したとき、/g, "『配置時』"],
  [/『アタック時』ターンに1回、(自分がマジックカードを使用した|このスピリットがブロックされた)(?:とき|時)、(?:その効果発揮後、)?([^。]+)。/g, "『アタック中』$1時、$2。この効果はターンに1回しか使えない。"],
  [/『アタック時』(自分がマジックカードを使用した|このスピリットがブロックされた)(?:とき|時)、(?:その効果発揮後、)?/g, "『アタック中』$1時、"],
  [/使用した(?:とき|時)、その効果発揮後、/g, "使用した時、"],
  [/(相手のライフを減らした|スピリットが回復した|バーストが発動した)とき、/g, "$1時、"],
  [/『召喚時』『(お互いの|自分の|相手の)アタックステップ』で召喚された(?:時|とき)、/g, "『召喚時』$1アタックステップなら、"],
  [/『召喚時』(【不死】|バースト効果|【神速】)で召喚された(?:時|とき)、/g, "『召喚時』このスピリットが$1で召喚されていたなら、"],
  [/(.*?)自分の([^、。『』]*?)スピリットは、BPを比べ相手のスピリットだけを破壊したとき回復する/g, "$1自分の$2スピリットがBP比べで相手のスピリットだけを破壊した時、そのスピリットを回復させる"],
  [/(【[^】]+】(?:\/【[^】]+】)+)を持つ自分の/g, "自分の$1を持つ"],
  // @@OLD4-END
];
const OLD3 = [
  [/\[フラッシュ\]【覚醒】\n自分のスピリット上から、?コアを好きなだけこのスピリット(?:上)?に置くことができる。/g, "【起動：フラッシュ】【覚醒】このスピリット以外の自分のスピリット1体を指定できる。それのコアをこのスピリットに好きなだけ置く。"],
  [/『相手のリフレッシュステップ』\n+で回復できない/g, "『相手のリフレッシュステップ』で回復できない"],
  [/『合体(アタック|ブロック|アタック\/ブロック)時』/g, "『$1時』"],
  [/合体スピリット/g, "合体しているスピリット"],
  [/“【覚醒】自分のスピリット上から、フラッシュタイミングで、コアを好きなだけこのスピリット(?:上)?に置(?:ける|くことができる)”(?:という効果)?/g, "“【起動：フラッシュ】【覚醒】このスピリット以外の自分のスピリット1体を指定できる。それのコアをこのスピリットに好きなだけ置く”"],
  [/ボイドからこの(スピリット|ネクサス)上にコア(\d+)個を置く/g, "ボイドからコア$2個をこの$1に置く"],
  [/(?:『アタック\/ブロック時』|『アタック時』|『ブロック時』)?バトル終了時、このスピリットは破壊される/g, (m0) => m0.replace(/バトル終了時、このスピリットは破壊される/, "このバトル終了時、このスピリットを破壊する")],
  [/(スピリット)すべてを、そのスピリットが持つ最高Lvとして扱う/g, "$1すべてのLvを、そのスピリットが持つ最高Lvとして扱う"],
  [/合体していない(相手|自分)の/g, "$1の合体していない"],
  [/スピリット\/ブレイヴ\/ネクサス\/マジック/g, "スピリット/ネクサス/マジック"],  // ブレイヴの効果はスピリットの効果として弾く（engine armored はカードの種類 spirit で見る）
  [/スピリット\/ブレイヴ/g, "スピリット"],
  [/(?:\[フラッシュ\])?【神速】\n?手札にあるこの(?:⟦極⟧スピリット|スピリット|ブレイヴ|アルティメット)?カードは、召喚コストの支払いと上に置くコアをリザーブから使用することで召喚できる。?/g, "[フラッシュ]『お互いのアタックステップ』手札のこのカードは、召喚コストの支払いと上に置くコアをリザーブから使用して召喚できる。"],
];
const OLD2 = [
  // 2期の続き（2026-12-09）：よく出る旧文
  [/そのカードが(.*?)のとき、/g, "それが$1なら、"],
  [/その中に(.*?)カードがあれば1枚手札に加える/g, "その中の$1カード1枚を手札に加える"],
  [/。さらに(アタック|ブロック)している(.*?)自分のスピリットすべてをBP\+(\d+)する/g, "。$1している$2自分のスピリットすべてを指定する。このターン中、それらをBP+$3する"],
  [/このスピリットは、相手の([赤紫緑白黄青\/]+)のスピリット\/ネクサス\/マジックの効果を受けない/g, "このスピリットは、$1の相手の効果を受けない"],
  // 2期（SD01〜BS09）のキーワード（2026-12-09）
  [/『召喚時』このスピリットは疲労する/g, "『召喚時』このスピリットを疲労させる"],
  [/のアタックによって相手のライフを減らしたとき、/g, "のアタックによって相手のライフを減らした時、"],
  [/相手の(コスト\d+以下|コスト\d+以上|Lv\d(?:\/Lv\d)*|BP\d+以下|BP\d+以上)の?スピリットからブロックされない/g, "$1の相手のスピリットからブロックされない"],
  [/自分のネクサスが、相手のスピリット\/ネクサス\/マジックの効果で破壊された(?:とき|時)、/g, "自分のネクサスが相手の効果で破壊された時、"],
  [/自分のライフが(\d+)以下の間、/g, "自分のライフが$1以下なら、"],
  [/『アタック時』(?:相手の)?([^『』。\n]*?)スピリットにブロックされたとき、/g, (m, a) => `このスピリットが${a.replace(/相手の$/, "")}相手のスピリットにブロックされた時、`],
  [/コアが(\d+)個(以下|以上)しか置かれていない/g, "コア$1個$2の"],
  [/相手のスピリットによって自分のライフが減らされた(?:とき|時)、/g, "相手によって自分のライフが減った時、"],
  [/「[^」]+」以外の(【[^】]+】を持つ)自分のスピリットのアタックによって相手のライフを減らした(?:とき|時)、/g, "このスピリット以外の$1自分のスピリットのアタックによって相手のライフを減らした時、"],
  [/『自分のメインステップ』(系統：(?:「[^」]+」\/?)+を持つ)スピリットが召喚された(?:とき|時)、/g, "『自分のメインステップ』$1自分のスピリットが召喚された時、"],
  [/召喚コスト支払い後、[^。\n]*?コアすべてを[^。\n]*?置かなければならない。?/g, "\n"],  // 【転召】の説明文：【転召：…】の印で処理する
  [/【激突】『アタック時』\n?相手は可能ならば必ずブロックする。?/g, "【激突】『アタック中』相手のスピリットすべては、可能ならブロックする。"],
  [/【聖命】『アタック時』\n?このスピリットのアタックによって相手のライフを減らした(?:とき|時)、/g, "【聖命】このスピリットのアタックによって相手のライフを減らした時、"],
];
const OLD_PRE = [
  [/^\[Lv(\d)『/gm, "[Lv$1]『"],  // 元データの閉じ忘れ（BS04-077）
  [/系統「/g, "系統：「"],  // 元データのコロン抜け（BS04-079）
  // 「『アタック時』相手がブロックを宣言したとき、」：このスピリットがブロックされた時
  [/『アタック時』相手がブロックを宣言したとき、ブロックするスピリット以外のスピリット1体を疲労させる/g, "このスピリットがブロックされた時、ブロックしていない自分か相手のスピリット1体を指定する。それを疲労させる"],
  [/『アタック時』このスピリットは、相手がブロック宣言したとき、ブロックしたスピリット上のコア(\d+)個(?:まで)?を相手のリザーブに置くことができる/g, "このスピリットがブロックされた時、このスピリットをブロックしている相手のスピリット1体を指定できる。それのコア$1個をリザーブに置く"],
  [/スピリットが破壊された(?:時|とき)、そのスピリット上に置かれているコアは、リザーブではなくトラッシュに置かれる/g, "破壊されたスピリットのコアは、リザーブではなくトラッシュに置かれる"],  // 古龍の縄張り：常時として読む
  [/^(\[Lv[^\]]*\])(『[^』]+』.+?。)(スピリット\/ネクサス\/マジックの効果以外で、このスピリットにコアを置いたターンはアタックできない。?)$/gm, "$1$2\n$1$3"],  // メラット：常時の文を別の行に
  [/ＢＰ/g, "BP"],
  [/(自分|相手)のLv(\d)スピリット/g, "Lv$2の$1のスピリット"],
  [/(^|[』。\]、])Lv(\d)スピリット/gm, "$1Lv$2のスピリット"],
  [/^Lv(\d)((?:・Lv\d)*)(『)/gm, (m, a, rest, k) => { const ns = [a, ...(rest.match(/\d/g) || [])].map(Number); return `[Lv${Math.min(...ns)}${ns.length > 1 ? "-" + Math.max(...ns) : ""}]${k}`; }],
  [/自分のフィールドの(系統：(?:「[^」]+」\/?)+を持つ)スピリットすべて/g, "$1自分のスピリットすべて"],
  [/自分のフィールドに(系統：(?:「[^」]+」\/?)+を持つ)スピリットが(\d+)体以上いるとき、/g, "$1自分のスピリットが$2体以上なら、"],
  [/このスピリット以外の、/g, "このスピリット以外の"],
  [/コアが(\d+)個(以下|以上)(?:置かれている|の)/g, "コア$1個$2の"],
  [/コアが(\d+)個しか置かれていない/g, "コア$1個の"], [/コア(\d+)個(?:だけ)?が置かれている/g, "コア$1個の"],
  [/(相手|自分)のフィールドにある(ネクサス|スピリット)すべて/g, "$1の$2すべて"],
  [/シンボル(\d+)つ以上を持つ/g, "シンボル$1つ以上の"],
  [/カードに効果の記述を持たない/g, "効果の記述を持たない"],
  [/コア(\d+)個(?:だけを|しか)置いている/g, "コア$1個の"],
  [/アタックとブロックができない/g, "アタック/ブロックできない"],
  [/BPを比べ相手のスピリットに破壊された/g, "BP比べで破壊された"],
  [/(が、?)BPを比べ相手のスピリットだけを破壊した/g, "$1BP比べで相手のスピリットだけを破壊した"],
  [/自分がマジックの効果を使用したとき、/g, "自分がマジックカードを使用した時、"],
];
const OLD_SENT = [
  [/『バトル時』/g, "『アタック/ブロック時』"],
  [/(『(?:アタック|ブロック|アタック\/ブロック)時』)BPを比べ相手のスピリットだけを破壊したとき、/g, "$1このバトル中、このスピリットがBP比べで相手のスピリットだけを破壊した時、"],
  [/ボイドから、/g, "ボイドから"], [/自分のトラッシュから、/g, "自分のトラッシュから"],
  [/このスピリット上(?:に置かれている|に置かれた|の)コア/g, "このスピリットのコア"], [/このスピリット上に置/g, "このスピリットに置"],
  [/自分のトラッシュから(コア\d+個)を/g, "自分のトラッシュの$1を"],
  [/(?:その)?持ち主の手札に戻す/g, "手札に戻す"], [/を自分の手札に戻す/g, "を手札に戻す"],
  // 主語の無い対象：自分か相手
  [new RegExp("(^|』|。|\\]|、)(" + D + ")(スピリット|ネクサス)(\\d+)(体|つ)(まで)?を", "gm"), "$1$2自分か相手の$3$4$5$6を"],
  [new RegExp("(^|』|。|\\]|、)(" + D + ")スピリットすべてを", "gm"), "$1$2お互いのスピリットすべてを"],
  [new RegExp("自分か相手の(" + D.slice(0, -1) + "+)スピリット", "g"), "$1自分か相手のスピリット"],
  // ブロックの制限
  [/このスピリットは、相手のスピリットをブロックできない/g, "このスピリットはブロックできない"],
  [/このスピリットは、(緑|赤|紫|白|黄|青)のスピリットからブロックされない/g, "このスピリットは、$1の相手のスピリットからブロックされない"],
  [/このスピリットは、(Lv\d(?:\/Lv\d)*)スピリットからブロックされない/g, "このスピリットは、$1の相手のスピリットからブロックされない"],
  [/このスピリットは、コア(\d+)個しか置(?:いて|かれて)いないスピリットからブロックされない/g, "このスピリットは、コア$1個の相手のスピリットからブロックされない"],
  [/このスピリットは、(【[^】]+】を持つ)スピリットからブロックされない/g, "このスピリットは、$1相手のスピリットからブロックされない"],
  // 常時の BP
  [/自分のフィールドに(.+?)がいる間、/g, "自分の$1がいるなら、"],
  [/自分のフィールドの(系統[:：]「[^」]+」を持つ)スピリット1体につき、/g, "$1自分のスピリット1体につき、"],
  [/自分のフィールドにある(ネクサス|スピリット)1(つ|体)につき、/g, (m, a, b) => `自分の${a}1${b}につき、`],
  [/系統:「/g, "系統：「"],
  // 2回目
  [/(?:\[[^\]]*フラッシュ\])?【神速】[（(]?このスピリットは手札からフラッシュのタイミングで召喚できる。このときスピリットに置くコアとコストは、すべてリザーブから支払われなくてはならない。?[）)]?/g, "[フラッシュ]『お互いのアタックステップ』手札のこのカードは、召喚コストの支払いと上に置くコアをリザーブから使用して召喚できる。"],
  [/自分のトラッシュにある(.*?)(スピリット|ネクサス|マジック)カード1枚を選(?:び|んで)、?手札に戻す/g, "自分のトラッシュの$1$2カード1枚を指定する。それを手札に戻す"],
  [/自分のトラッシュの(.*?)(スピリット|ネクサス|マジック)カード1枚を手札に戻す/g, "自分のトラッシュの$1$2カード1枚を指定する。それを手札に戻す"],
  [/自分のトラッシュから(.*?)(スピリット|ネクサス|マジック)カード1枚を選び、コストを支払わずに自分のフィールドに(召喚|配置)できる/g, "自分のトラッシュの$1$2カード1枚を指定できる。それをコストを支払わずに$3する"],
  [/(自分か相手|相手|自分)の(スピリット|ネクサス)(\d+)(体|つ)を、/g, "$1の$2$3$4を"],
  [/(自分か相手|相手|自分)の(スピリット|ネクサス)(\d+)(体|つ)までを(破壊|疲労させ|回復させ|手札に戻)(る|す)/g, "$1の$2$3$4までを指定する。それらを$5$6"],
  [/(相手|自分か相手|自分)の(スピリット|ネクサス)(\d+)(体|つ)を(破壊す|疲労させ|回復させ|手札に戻す?)(る|)ことができる/g, (m, a, b, c, d, e) => `${a}の${b}${c}${d}を指定できる。それを${e === "手札に戻" || e === "手札に戻す" ? "手札に戻す" : e + "る"}`],
  [/このスピリットは回復する/g, "このスピリットを回復させる"],
  [/相手のライフにあるコア/g, "相手のライフのコア"], [/(相手のライフのコア\d+個を)相手のリザーブに置く/g, "$1リザーブに置く"],
  [/ボイドからコア(\d+)個を自分のスピリット(\d+)体の上に置く/g, "自分のスピリット$2体を指定する。ボイドからコア$1個をそれに置く"],
  [/ボイドからこのスピリット以外のスピリット(\d+)体の上にコア(\d+)個を置く/g, "このスピリット以外の自分か相手のスピリット$1体を指定する。ボイドからコア$2個をそれに置く"],
  [/相手のスピリット(\d+)体の上に置いてあるコア(\d+)個を、?相手のリザーブに置く/g, "相手のスピリット$1体を指定する。それのコア$2個をリザーブに置く"],
  [/相手のスピリットのコア(\d+)個を相手のリザーブに置く/g, "相手のスピリット1体を指定する。それのコア$1個をリザーブに置く"],
  [/(^|』|。|\]|、)Lv(\d)スピリット/gm, "$1Lv$2のスピリット"],
  [/このスピリットは(【[^】]+】を持つ)スピリットにブロックされない/g, "このスピリットは、$1相手のスピリットからブロックされない"],
  [/([赤紫緑白黄青])のスピリット\/ネクサスが自分のフィールドにある間、/g, "自分の$1のスピリット/ネクサスがあるなら、"],
  [/相手は、?(?:相手の)?手札(\d+)枚を(?:選んで)?破棄する/g, "相手は、相手の手札$1枚を破棄する"],
  [/自分は、相手の手札(\d+)枚を内容を見ないで破棄する/g, "相手の手札$1枚をランダムに破棄する"],
  [/自分のトラッシュにある(.*?)(スピリット|ネクサス|マジック)カード1枚を選び、手札に戻す/g, "自分のトラッシュの$1$2カード1枚を手札に戻す"],
  // 3回目：旧キーワード
  [/【覚醒】自分のスピリット上から、?コアを好きなだけこのスピリットに置くことができる。?/g, "【覚醒】このスピリット以外の自分のスピリット1体を指定できる。それのコアをこのスピリットに好きなだけ置く。"],
  [/(【起動：フラッシュ】)『(アタック|ブロック|アタック\/ブロック)時』/g, "$1『$2中』"],
  [/自分のリザーブ(?:から、?|の|にある)コア(\d+)個を(?:自分の)?トラッシュに置くことで、(?:ただちに)?/g, "$1コスト支払う▶"],
  [/バトルを終了できる/g, "このバトルを終了する"],
  [/【呪撃】『アタック時』このスピリットは、ブロックした相手のスピリット1体をバトル終了時に破壊する。?/g, "【呪撃】このスピリットがブロックされた時、このスピリットをブロックしている相手のスピリット1体を指定する。このバトル終了時、それを破壊する。"],
  [/【光芒】『アタック時』バトル終了時、自分が(?:このバトルで)?使用したマジックカードすべては手札に戻る。?/g, "【光芒】『アタック時』このバトル終了時、自分がこのバトルで使用したマジックカードすべてを手札に戻す。"],
  [/【装甲[:：]([赤紫緑白黄青\/]+)】このスピリットは、指定された色の相手のスピリット\/ネクサス\/マジックの効果を受けない。?/g, "⟦与:装甲⟧このスピリットは、$1の相手の効果を受けない。"],
  [/自分の(.*?)スピリットすべてに“【装甲[:：]([赤紫緑白黄青\/]+)】[^”]*”を与える/g, "⟦与:装甲⟧自分の$1スピリットすべては、$2の相手の効果を受けない"],
  [/自分の(.*?)スピリットすべてに【装甲[:：]([赤紫緑白黄青\/]+)】を与える/g, "⟦与:装甲⟧自分の$1スピリットすべては、$2の相手の効果を受けない"],
  [/このスピリットは、相手のスピリット\/マジックの効果の対象にならない/g, "このスピリットは、相手のスピリット/マジックの効果では指定されない"],
  [/このスピリットはアタックできるとき、必ずアタックする/g, "このスピリットは可能ならアタックしなければならない"],
  [/そのスピリットはそのターンに必ずアタックする/g, "このターン中、それは可能ならアタックしなければならない"],
  [/(『[^』]*ステップ』)ステップ開始時、/g, (m, a) => a.replace("』", "開始時』")],
  [/(『[^』]*ステップ』)BPを比べ相手のスピリットだけを破壊したとき、/g, "$1自分のスピリットがBP比べで相手のスピリットだけを破壊した時、"],
  [/相手によって自分のライフが減らされたとき、/g, "相手によって自分のライフが減った時、"],
  [/自分のライフが減ったとき、/g, "自分のライフが減った時、"],
  [/自分のフィールドに(.+?)が(いる|ある)とき、/g, "自分の$1が$2なら、"],
  [/自分のリザーブにあるコア1個につき、/g, "自分のリザーブのコア1個につき、"],
  [/お互いのフィールドにあるネクサス1つにつき、/g, "お互いのネクサス1つにつき、"],
  // 4回目：召喚時・破壊時
  [/ボイドからコア(\d+)個ずつを、?(.*?)(自分|相手)の(.*?)(スピリット|ネクサス)すべての上に置く/g, "$2$3の$4$5すべてを指定する。ボイドからコア$1個ずつをそれらに置く"],
  [/(相手|自分)の(.*?)(スピリット|ネクサス)すべての上から、?コア(\d+)個ずつを(?:相手の|自分の)?(トラッシュ|リザーブ)に置く/g, "$2$1の$3すべてを指定する。それらのコア$4個ずつを$5に置く"],
  [/(相手|自分)の(.*?)スピリット(\d+)体の上から、?コア(\d+)個ずつを(?:相手の|自分の)?(トラッシュ|リザーブ)に置く/g, "$2$1のスピリット$3体を指定する。それらのコア$4個ずつを$5に置く"],
  [/相手のスピリット(\d+)体の上に置かれたコア(\d+)個を、?相手のリザーブに置く/g, "相手のスピリット$1体を指定する。それのコア$2個をリザーブに置く"],
  [/ボイドからコア(\d+)個を自分のネクサス(\d+)つの上に置く/g, "自分のネクサス$2つを指定する。ボイドからコア$1個をそれに置く"],
  [/自分のフィールドにいる(系統：「[^」]+」を持つ)スピリット1体につき/g, "$1自分のスピリット1体につき"],
  [/(^|』|。|\]|、)(疲労状態の|回復状態の)スピリット1体につき/gm, "$1$2お互いのスピリット1体につき"],
  [/ボイドから(.+?1(?:体|つ|個)につき)、?コア(\d+)個を、?/g, "$1、ボイドからコア$2個を"],
  [/自分はデッキから、?(.+?につき、)(\d+)枚ドロー/g, "$1$2枚ドロー"],
  [/相手のデッキを上から、このスピリットのコア1個につき、1枚破棄する/g, "このスピリットのコア1個につき、相手のデッキの上から1枚を破棄する"],
  [/自分は手札(\d+)枚を選んで破棄する/g, "自分の手札$1枚を破棄する"],
  [/お互い、手札(\d+)枚を破棄する/g, "自分の手札$1枚を破棄する。相手は、相手の手札$1枚を破棄する"],
  [/自分の手札にある(.*?)(スピリット|ネクサス)カード1枚を、?コストを支払わずに(?:自分のフィールドに)?(召喚|配置)できる/g, "自分の手札の$1$2カード1枚をコストを支払わずに$3できる"],
  [/自分のトラッシュにある(.*?)(スピリット|ネクサス)カード[1１]枚を選んで、?コストを支払わずに(?:自分のフィールドに)?(召喚|配置)(?:することが)?できる/g, "自分のトラッシュの$1$2カード1枚を指定できる。それをコストを支払わずに$3する"],
  [/コスト(\d+)～(\d+)の/g, (m, a, b) => `コスト${Array.from({length: b - a + 1}, (_, i) => +a + i).join("/")}の`],
  // 5回目：アタック時
  [/『アタック時』このスピリットは、?(.*?)(?:相手の)?スピリット(?:から|に)ブロックされない(?=。?(?:\n|$))/g, "このスピリットは、$1相手のスピリットからブロックされない"],
  [/相手のLv(\d)スピリット/g, "Lv$1の相手のスピリット"],
  [/このスピリットと同じBPを持つスピリット1体を破壊できる/g, "このスピリットと同じBPの自分か相手のスピリット1体を指定できる。それを破壊する"],
  [/自分のフィールドの([赤紫緑白黄青])のネクサス1つにつき/g, "自分の$1のネクサス1つにつき"],
  [/相手のトラッシュに置いてあるコア1個につき/g, "相手のトラッシュのコア1個につき"],
  [/自分の手札の(.*?)カード(\d+)枚を破棄することで、このスピリットをBP\+(\d+)(?:する|できる)/g, "自分の手札の$1カード$2枚を破棄できる。そうしたなら、このスピリットをBP+$3する"],
  [/このスピリットは、バトル終了時に破壊される/g, "このバトル終了時、このスピリットを破壊する"],
  [/(?:『アタック時』)?相手のフィールドに([赤紫緑白黄青])のスピリットがいない間、このスピリットはアタックできない/g, "相手の$1のスピリットがいないなら、このスピリットはアタックできない"],
  // 6回目：期間つきの出来事・すべての状態
  [/(破壊された|破壊した|召喚された|疲労した|アタックした|ブロックした)とき、/g, "$1時、"],
  [new RegExp("(^|』)(" + D + ")スピリットすべては、", "gm"), "$1$2お互いのスピリットすべては、"],
  [/自分のトラッシュにあるコアすべてを、?自分のリザーブに置く/g, "自分のトラッシュのコアすべてを自分のリザーブに置く"],
  // 7回目
  [new RegExp("(^|』|。|\\]|、)(" + D + ")ネクサスすべてを", "gm"), "$1$2お互いのネクサスすべてを"],
  [/(のネクサス\d+つを)相手の手札に戻す/g, "$1手札に戻す"],
  [/相手のリザーブにあるコアすべてを(?:相手の)?トラッシュに置く/g, "相手のリザーブのコアすべてを相手のトラッシュに置く"],
  [/『アタック時』このスピリットのアタック(?:によって|で)相手のライフを減らした(?:とき|時)、/g, "このスピリットのアタックによって相手のライフを減らした時、"],
  [/自分のリザーブにコアがある間、/g, "自分のリザーブにコアがあるなら、"],
  // 8回目：コスト
  [/自分のフィールドに([赤紫緑白黄青])のスピリットとネクサスが合計(\d+)つ以上(?:ある間|あるとき)、/g, "自分の$1のスピリット/ネクサスが$2つ以上なら、"],
  [/自分のフィールドに([赤紫緑白黄青])のスピリットが(\d+)体以上いる間、/g, "自分の$1のスピリットが$2体以上なら、"],
  [/自分のフィールドに(系統：(?:「[^」]+」\/?)+を持つ)スピリットが(\d+)体以上いる間、/g, "$1自分のスピリットが$2体以上なら、"],
  // 9：本文の言い回し
  [/スピリットが、BP比べで/g, "スピリットがBP比べで"],
  [/(このネクサス|このスピリット)上に置く/g, "$1に置く"],
  [/自分のフィールドに(.*?)スピリットが(\d+)体以下しかいない間、/g, "自分の$1スピリットが$2体以下なら、"],
  [/このスピリットはLv(\d)として扱う/g, "このスピリットをLv$1として扱う"],
  [/自分のフィールドに(.*?)スピリットが(\d+)体以上いる間、/g, "自分の$1スピリットが$2体以上なら、"],
  // 10：個別の言い回し
  [/相手のスピリット(\d+)体を相手の手札に戻す/g, "相手のスピリット$1体を手札に戻す"],
  [/自分の手札が(\d+)枚以上のとき、/g, "自分の手札が$1枚以上なら、"],
  [/(^|』)疲労状態のスピリット1体につき、/gm, "$1お互いの疲労状態のスピリット1体につき、"],
  [/『アタック時』自分のターンの最初のアタックのとき、このスピリットをBP\+(\d+)する/g, "『アタック時』このターンの最初のアタック/ブロックなら、このバトル中、このスピリットをBP+$1する"],
  [/『ブロック時』同じLvのスピリットをブロックした時、このスピリットをBP\+(\d+)する/g, "『ブロック時』バトルしているスピリットがこのスピリットと同じLvなら、このバトル中、このスピリットをBP+$1する"],
  [/『アタック時』このスピリットと同じLvのスピリットにブロックされたとき、このスピリットをBP\+(\d+)する/g, "『自分のアタックステップ』このスピリットがブロックされた時、バトルしているスピリットがこのスピリットと同じLvなら、このバトル中、このスピリットをBP+$1する"],
  [/『アタック時』お互いデッキから(\d+)枚ドローする/g, "『アタック時』お互い、デッキから$1枚ドローする"],
  [/このスピリットは、自分のネクサスが破壊されたとき回復する/g, "自分のネクサスが破壊された時、このスピリットを回復させる"],
  [/自分か相手のフィールドにあるネクサスが破壊された時、破壊されたネクサス1つにつき、1枚ドローする/g, "お互いのネクサスが破壊された時、1枚ドローする"],
  [/お互いのフィールドのネクサスは破壊できない/g, "お互いのネクサスすべては破壊されない"],
  [/自分のネクサスすべては相手のスピリット\/ネクサス\/マジックの効果では破壊されない/g, "自分のネクサスすべては相手の効果では破壊されない"],
  [/(を持つ自分のスピリットが\d+体以上)いる間、/g, "$1なら、"],  // 6期 CP14-X22
  [/バトル解決時、バトルしている相手のスピリットがBP(\d+)以下(?:のとき|なら)、/g, "BP$1以下の相手のスピリットとのバトル解決時、"],  // 6期 SD23
  [/相手の(?:スピリット\/アルティメット|⟦両⟧スピリット)によって自分のライフが減った(?:とき|時)、/g, "相手によって自分のライフが減った時、"],  // 6期 SD22-012
  [/(^|』)回復した相手の(?:アルティメット|⟦極⟧スピリット)すべてを破壊する/gm, "$1相手の⟦極⟧スピリットが回復した時、そのスピリットを破壊する"], //"相手の⟦極⟧スピリットが回復した時、そのスピリットを破壊する"],  // 6期 BS29-030（『相手のアタックステップ』の中）
  [/『自分のリフレッシュステップ』このスピリットは回復しない/g, "このスピリットはリフレッシュステップで回復しない"],
  [/このスピリットは、BPを比べ相手のスピリットだけを破壊した時、/g, "このバトル中、このスピリットがBP比べで相手のスピリットだけを破壊した時、"],
  [/相手のデッキを上から、自分のフィールドにある([赤紫緑白黄青])のシンボルと同じ枚数破棄する/g, "自分の$1のシンボル1つにつき、相手のデッキの上から1枚を破棄する"],
  [/お互い、フィールドのスピリット1体を選び、破壊する/g, "自分のスピリット1体を指定する。それを破壊する。相手のスピリット1体を、相手が指定する。それを破壊する"],
  [/召喚された自分のスピリットすべてを、そのターンの間のみBP\+(\d+)する/g, "自分のスピリットが召喚された時、そのスピリット1体を指定する。このターン中、それをBP+$1する"],
  [/【呪撃】を持つ自分のスピリットすべては、Lv1のスピリットからブロックされない/g, "【呪撃】を持つ自分のスピリットすべては、Lv1の相手のスピリットからブロックされない"],
  [/自分のフィールドに(.*?)スピリットが(\d+)体以上いるとき、/g, "自分の$1スピリットが$2体以上なら、"],
  [/自分のフィールドに(.*?)スピリットが召喚された時、/g, "$1自分のスピリットが召喚された時、"],
  [/自分の\[([^\]\n]+)\]がいるなら、このスピリットは手札に戻る/g, "自分の「$1」がいるなら、このスピリットを手札に戻す"],
  [/(スピリットが破壊された時、)そのスピリットすべてを手札に戻す/g, "$1そのスピリット1体を指定する。それを手札に戻す"],
  [/相手のスピリットが疲労するたびに、/g, "相手のスピリットが疲労した時、"],
  [/自分のフィールドにネクサスが配置されるたび、/g, "自分のネクサスが配置された時、"],
  [/スピリット1体の上(?:にある|に置かれた)コア(?:を1個だけ|1個だけを)残し、それ以外をその持ち主のリザーブに置く/g, "自分か相手のスピリット1体を指定する。それのコアが1個になるようにリザーブに置く"],
  [/すべてのスピリット上に置かれたコアを1個ずつだけ残し、それ以外をその持ち主のリザーブに置く/g, "お互いのスピリットすべてを指定する。それらのコアが1個になるようにリザーブに置く"],
  [/このスピリット以外のすべてのスピリット上から、コアを1個ずつ持ち主のリザーブに置く/g, "このスピリット以外のお互いのスピリットすべてを指定する。それらのコア1個ずつをリザーブに置く"],
  [/相手の手札が(\d+)枚以上のとき、相手は手札が(\d+)枚になるようにカードを選んで破棄する/g, "相手は、手札が$2枚になるように相手の手札を破棄する"],
  [/自分のフィールドに、?(.*?)スピリットが合計(\d+)体以上いるとき、/g, "$1自分のスピリットが$2体以上なら、"],
  [/相手のトラッシュにあるマジックカード1色につき/g, "相手のトラッシュのマジックカード1色につき"],
  [/(?:『お互いのメインステップ』)?お互いは、それぞれのフィールドにスピリットを(\d+)体以上召喚できない/g, "お互い、フィールドにスピリットを$1体以上召喚できない"],
  [/お互いの手札の枚数が同じか、相手の方が多いとき、/g, "自分の手札が相手の手札以下なら、"],
  [/コア1個しか置いていないスピリットは、アタック\/ブロックできない/g, "お互いのコア1個のスピリットすべては、アタック/ブロックできない"],
  [/(.*?)自分の((?:[赤紫緑白黄青]の)?)スピリットすべては、アタックするとき(.*?)相手のスピリット1体を指定し、そのスピリットにアタックできる/g, "$1自分の$2スピリットすべてに“『アタック時』$3相手のスピリット1体を指定し、そのスピリットにアタックできる”を与える"],  // 色つき（6期 BS24-006）
  [/(Lv\d)の自分のスピリットすべては、相手の疲労状態のスピリットをアタックの対象に指定し、そのスピリットにアタックできる/g, "$1の自分のスピリットすべてに“『アタック時』疲労状態の相手のスピリット1体を指定し、そのスピリットにアタックできる”を与える"],
  [/相手はアタックをするとき、相手のフィールド\/リザーブにあるコア1個を相手のトラッシュに置かなければならない/g, "対戦相手は、相手のスピリットがアタックする時、1コスト支払わなければアタックできない"],
  [/相手のスピリットを破壊した時、自分はデッキから、破壊したスピリット1体につき1枚ドローする/g, "相手のスピリットを破壊した時、1枚ドローする"],
  [/このスピリットはカードに効果の記述を持つスピリットからブロックされない/g, "このスピリットは、効果の記述を持つ相手のスピリットからブロックされない"],
  [/『アタック時』このスピリットを対象としたBPを\+する(.*?)マジックの効果が使用されたとき、さらにこのスピリットをBP\+(\d+)する/g, "『自分のアタックステップ』アタックしているこのスピリットを対象としたBPを+する$1マジックの効果が使用された時、このバトル中、このスピリットをBP+$2する"],
  [/(.*?自分の.*?スピリットを対象としたBPを\+する.*?マジックの効果が使用された)とき、さらにそのスピリットをBP\+(\d+)する/g, "$1時、そのスピリット1体を指定する。このバトル中、それをBP+$2する"],
  [/\[(?!Lv)([^\]\n]+)\]以外の/g, "「$1」以外の"],
  [/相手はデッキを上から(\d+)枚破棄する/g, "相手のデッキを上から$1枚破棄する"],
  [/自分のトラッシュにある(.*?)(スピリット|ネクサス|マジック)カード1枚を手札に戻す/g, "自分のトラッシュの$1$2カード1枚を指定する。それを手札に戻す"],
  // 【覚醒】を与える・書き換える（初年度）。与える先では【起動：フラッシュ】として読む
  [/“【覚醒】自分のスピリット上から、フラッシュのタイミングで、コアを好きなだけこのスピリットに置くことができる”(?:という効果)?/g, "“【起動：フラッシュ】【覚醒】このスピリット以外の自分のスピリット1体を指定できる。それのコアをこのスピリットに好きなだけ置く”"],
  [/^(\[Lv[^\]]*\])自分のスピリットすべての【覚醒】の効果を“【覚醒】自分のスピリット上か自分のリザーブから、フラッシュのタイミングで、コアを好きなだけこのスピリットに置くことができる”に変更する。?$/gm, "$1【覚醒】を持つ自分のスピリットすべてに“【起動：フラッシュ】【覚醒】自分のリザーブのコアを好きなだけこのスピリットに置く”を与える"],
  [/相手のスピリット\/ネクサス\/マジックの効果によって破壊されない/g, "相手の効果では破壊されない"],  // サファイアの城壁
  [/BP比べで破壊された時、(\d+)コスト支払う▶手札に戻る/g, "BP比べで破壊された時、$1コスト支払って手札に戻る"],  // 果て無き地平線
  [/自分か相手のフィールドに(.*?)スピリットがいる間、/g, "お互いの$1スピリットがいるなら、"],  // 斬竜刀のガイ
  [/このスピリットのコアを他のスピリットかネクサスに自由に置くことができる/g, "このスピリットのコアを好きなだけ、このスピリット以外の自分のスピリット/ネクサス1つに置ける"],  // 要塞龍ギガ（置き先は1つにまとめる）
  [/『自分のアタックステップ』カード名に「([^」]+)」と入っているスピリットがBP比べで/g, "『自分のアタックステップ』カード名に「$1」と入っている自分のスピリットがBP比べで"],  // 獣使いドヴェルグ
  [/(疲労している|疲労状態の)?相手のスピリット(?:1体の)?上(?:にある|の|に置いてある|に置かれている)コア(\d+)個を(?:相手の)?(リザーブ|トラッシュ|ボイド)に置く/g, (m0, a, n, z) => `${a ? "疲労状態の" : ""}相手のスピリット1体を指定する。それのコア${n}個を${z}に置く`],
  // 12：1期のマジック（「[メイン]本文」の行。2026-12-08）
  [/このターン中、(.*?)(自分か相手|相手|自分)の(.*?)スピリット(\d+)体をBP([+-]\d+)する/g, "$1$2の$3スピリット$4体を指定する。このターン中、それをBP$5する"],
  // 11：1期の一品もの（2026-12-08 続き）
  [/置くことができる/g, "置ける"],
  [/『自分のリフレッシュステップ』このスピリットが回復するとき、相手のスピリット1体かネクサス1つの上に置いてあるコア(\d+)個を、?相手のトラッシュに置く/g, "『自分のリフレッシュステップで回復する時』相手のスピリット/ネクサス1つを指定する。それのコア$1個をトラッシュに置く"],  // 魔界侯爵コキュートス
  [/アタックを宣言したスピリットは、そのスピリット上のコア(\d+)個をトラッシュに置かなければならない/g, "お互いのスピリットがアタックした時、そのスピリット1体を指定する。それのコア$1個をトラッシュに置く"],  // 魔帝の墓標
  [/アタックかブロックをしている自分のスピリットすべてを、(疲労状態の自分のスピリット1体につき)、BP\+(\d+)する/g, "$1、アタック/ブロックしている自分のスピリットすべてをBP+$2する"],  // 隠されたる賢者の樹
  [/相手の(.)のスピリットにブロックされた、または相手のスピリットをブロックした自分のスピリットすべてをBP\+(\d+)する/g, "ブロックしている自分のスピリットすべてをBP+$2する。$1の相手のスピリットにブロックされている自分のスピリットすべてをBP+$2する"],  // ダイヤモンドの月
  [/ブロックされなかった相手のスピリットのBPがこのスピリットのBP以下のとき、そのスピリットのアタックでは自分のライフは減らされない/g, "このスピリットのBP以下のブロックされなかった相手のスピリットのアタックでは、自分のライフは減らされない"],  // 硝子の女神フレイア
  [/『ブロック時』このスピリットは、相手の(.)のスピリットをブロックしたとき疲労しない/g, "このスピリットは、$1の相手のスピリットをブロックしたとき疲労しない"],  // 巨神機トール
  [/このスピリットのアタックによって相手のライフを減らした時、相手のライフから取り除かれるコアは、リザーブではなくボイドに置く/g, "このスピリットのアタックで減る相手のライフのコアは、リザーブではなくボイドに置かれる"],  // スライミー（常時として読む）
  [/スピリットが疲労した時、その疲労したスピリット1体につき、/g, "スピリットが疲労した時、"],  // 生み出される尖兵（疲労1回ごとに誘発）
  [/『アタック時』自分がマジックの効果を使用するたび、このスピリットをBP\+(\d+)する/g, "『アタック中』自分がマジックカードを使用した時、このバトル中、このスピリットをBP+$1する"],  // キノコノコ
  [/『アタック\/ブロック時』BP比べで破壊された時、/g, "『破壊時』BP比べで破壊されたなら、"],  // 神鳥ピーゴッド
  [/相手のデッキを上から(\d+)枚破棄する/g, "相手のデッキの上から$1枚を破棄する"],
  [/(?:バトルで)?BPを比べ相手の(?:アタック|ブロック)したスピリットだけを破壊した時、自分の(?:ブロック|アタック)したスピリットは回復する/g, "自分のスピリットがBP比べで相手のスピリットだけを破壊した時、そのスピリット1体を指定する。それを回復させる"],  // 無限蟲の蟻塚（期間でアタック側／ブロック側が決まる）
  [/コスト(\d+)以下のスピリットが疲労した時、そのスピリット上のコア(\d+)個を持ち主のトラッシュに置く/g, "コスト$1以下のお互いのスピリットが疲労した時、そのスピリット1体を指定する。それのコア$2個をトラッシュに置く"],  // 藍紫の虚空
  [/自分の手札の(.*?)カード(\d+)枚を破棄することで、/g, "自分の手札の$1カード$2枚を破棄できる。そうしたなら、"],
];
// エターナル用の構文（初年度の書き方）で読むカード：2026-12-08 ユーザー指示「スタンダードとエターナルは微妙に構文が違うから、エターナル用の構文として解釈」
// 段階的に広げる。いまは 第1弾〜第5弾【皇騎】と、その時期のプロモ P001〜P016（SD01 紅蓮の稲妻 からは2期：2026-12-08 ユーザー）
const OLD_ERA = /^BS0[1-5]-/;
// プロモ：P001〜P008 は2008年、P009〜P018 は2009年の初出（販売店の商品名の年）。P017【激突】・P018【暴風】は第6弾【爆神】（2期）からのキーワードなので、1期は P016 まで
const OLD_PROMO = new Set(Array.from({length: 16}, (_, i) => "P" + String(i + 1).padStart(3, "0")));
// 2期（SD01〜BS09【超星】・SD02・P017〜P027）も同じ初年度の書き方で読む（2026-12-09 ユーザー「2期、超星までの実装」）。P028 からはブレイヴ（3期）
const ERA2 = /^(?:BS0[6-9]|SD0[12])-/;
// プロモ：P017〜P027 と、ショップバトルの優勝記念品 PX01〜PX07（凶龍爆神ガンディノス・2010/6 まで。参加記念品の P023 雷鳴竜リンド・グロームも同じ時期）
// 出典：batspi.com「バトスピショップバトル」（2026-12-09 ユーザー指示「ガンディノスまでのプロモーションカードも対象」）
const ERA2_PROMO = new Set([...Array.from({length: 11}, (_, i) => "P" + String(i + 17).padStart(3, "0")), ...Array.from({length: 7}, (_, i) => "PX0" + (i + 1))]);
// 番号に年の無い Xレア・EX・SJ12・KA12 の期（2026-12-19 ユーザー「それぞれ調べて入れて」）。同じ名前のプロモ番号・配った時期・文面の能力語で決めた。
// 期の区切り：1期 〜2009/8・2期 2009/9〜2010/8・3期 2010/9〜2011/8・4期 2011/9〜2012/8・5期 2012/9〜2013/8
//   1期：X001（文面が初年度の書き方）・EX001/EX002/EX003（P001/P002/P006 と同じカード）
//   2期：X002・X004（【覚醒】【激突】・ブレイヴ無し）・X003（BS08 戦嵐の自販機キャンペーン・SD04。2010年）・EX004〜006（リミテッドパック。バトスピチャンピオンシップMAX 2010/5/9）・EX010（P023 と同じ）
//   3期：X007〜X011（ブレイヴ・【転召】・系統「神星」「光導」）・EX007〜009（リミテッドパック2 2010/12）・EX012〜014（リミテッドパック3 2011/7）・EX011（ブレイヴ）・EX015/016/017/021/022（P034/P031/P043/P030/P045 と同じ）
//   4期：X012〜X022（【バースト】・系統「覇皇」。X015・X019・X020 は番号の並びからの推定）・EX018〜020（最強戦友パック 2012/2）・EX024〜026・EX032（【バースト】・番号の並び）・EX027〜031（P079〜083 と同じ）・EX023（番号の並びからの推定）・KA12-01（ケロケロエース付録・2012年。月が分からず推定）
//   5期：SJ12-01〜08（最強ジャンプ付録。最強ジャンプは2012年12月創刊）
const XEX = (a, b, pre = "EX") => Array.from({length: b - a + 1}, (_, i) => pre + String(a + i).padStart(3, "0"));
const XV = (no, v) => v.split("").map(c => no + c);
const ERA1_XEX = new Set(["X001", ...XEX(1, 3)]);
const ERA2_XEX = new Set(["X002", "X004", ...XV("X003", "ADEST"), ...XEX(4, 6), "EX010"]);
const ERA3_XEX = new Set([...XEX(7, 11, "X"), ...XEX(7, 9), "EX011", ...XEX(12, 17), "EX021", "EX022"]);
const ERA4_XEX = new Set([...XV("X012", "ADERST"), ...XEX(13, 22, "X"), ...XEX(18, 20), ...XEX(23, 32), "KA12-01"]);
const ERA5_XEX = /^SJ12-0[1-8]$/;
const isEra1 = no => !!no && (OLD_ERA.test(no) || OLD_PROMO.has(no) || ERA1_XEX.has(no));
const isEra2 = no => !!no && (ERA2.test(no) || ERA2_PROMO.has(no) || ERA2_XEX.has(no));
// 3期（星座編：SD03・BSC05 太陽のブレイヴパック・BS10【八星龍降臨】〜BS13【星空の王者】・P028〜P047・PX08〜PX13）も同じ初年度の書き方で読む
// 2026-12-11 ユーザー「バトスピ3期の実装」。プロモは P048（武威煌炎刃）から【バースト】なので P047 まで。
// PX はショップバトルの優勝記念品で、PX09 鳥獣烈神ガルードまでは 2026-12-09 に3期として実装済み。PX10〜PX13 はバーストを持たない文面と時期からの推定（未確認）
const ERA3 = /^(?:BS1[0-3]|SD03|BSC05)-/;
const ERA3_PROMO = new Set([...Array.from({length: 20}, (_, i) => "P0" + (i + 28)), ...Array.from({length: 6}, (_, i) => "PX" + String(i + 8).padStart(2, "0")), "X005A", "X005D", "X005E", "X005R", "X005S", "X005T", "X006"]);  // X005 北斗七星龍ジーク・アポロドラゴン・X006 太陽極龍セブンス・アポロドラゴン（Xレア。ユーザー指摘で3期に追加 2026-12-14。時期は指摘による）
const isEra3 = no => !!no && (ERA3.test(no) || ERA3_PROMO.has(no) || ERA3_XEX.has(no));
// 4期（覇王編：SD06 陽昇ハジメデッキ・BS14【英雄龍の伝説】〜BS18【覇王大決戦】・P048〜P084・PX14〜PX19）。【バースト】が入る（2026-12-12 ユーザー「4期の実装」）
// プロモは P048 武威煌炎刃（バースト）から。終わりは推定（未確認）：P085 以降の番号は無く、2013年からは P13-01 の年つき番号になる。P048〜P084・PX14〜PX19 には剣刃編（SD10・BS19〜）の【強化】【連鎖】を持つカードが無い
const ERA4 = /^(?:BS1[4-8]|SD06)-/;
const ERA4_PROMO = new Set([...Array.from({length: 37}, (_, i) => "P0" + (i + 48)), ...Array.from({length: 6}, (_, i) => "PX" + (i + 14))]);
const isEra4 = no => !!no && (ERA4.test(no) || ERA4_PROMO.has(no) || ERA4_XEX.has(no));
// 5期（剣刃編：SD10・SD11・SD13〜SD17・BS19【聖剣時代】〜BS23【剣刃神話】・P13-01〜P13-28）。【強化】【連鎖】が入る（2026-12-13 ユーザー「5期の実装よろしく」）
// SD12 はカードDBに無い。プロモは2013年の年つき番号 P13-01〜28 を5期に数えた（推定・未確認：BS24 アルティメット編の発売日より前かは、番号が年単位なので確かめられない。文面はどれも剣刃編）。BS24〜（アルティメット編）は6期
const ERA5 = /^(?:BS19|BS2[0-3]|SD1[0-7])-/;
const ERA5_PROMO = new Set(Array.from({length: 28}, (_, i) => "P13-" + String(i + 1).padStart(2, "0")));
// 2013年の年つき番号の商品（Xレアパック2013 X13-01〜17・EX13・SJ13・CP13・PX13-01〜05）も5期に数える（2026-12-18 ユーザー「5期にリ･ジェネシスがない」＝X13-12 裁きの神剣リ・ジェネシス。推定・未確認：P13 と同じく番号が年単位。文面に【強化】【連鎖】があり、アルティメット・【Uトリガー】は無い）
const ERA5_PROMO13 = /^(?:X13|EX13|SJ13|CP13|PX13)-/;
const isEra5 = no => !!no && (ERA5.test(no) || ERA5_PROMO.has(no) || ERA5_PROMO13.test(no) || ERA5_XEX.test(no));
// 6期（アルティメット編：SD19・SD20・BS24【アルティメットバトル01】〜BS30【アルティメットバトル07】・SD22〜SD28・BSC15〜BSC19・2014年のプロモ）。アルティメット・【Uトリガー】が入る（2026-12-14 ユーザー「6期の実装とデバッグ」）
// プロモは2014年の年つき番号 P14-01〜47・P14-X01〜X07・PX14-01〜09・CP14・SJ14・LM14 を6期に数えた（推定・未確認：BS31 烈火伝（ソウルコア）の発売より前か。どれもソウルコアを持たない）
const ERA6 = /^(?:BS2[4-9]|BS30|SD19|SD2[0-8]|BSC1[5-9])-/;
const ERA6_PROMO = /^(?:P14-(?:0[1-9]|[1-3]\d|4[0-7]|X0[1-7])|PX14-0[1-9]|CP14-|SJ14-|LM14-)/;
const isEra6 = no => !!no && (ERA6.test(no) || ERA6_PROMO.test(no));
// 7期（ソウルコア編〜。BS31 以降・SD29〜・BSC20〜・P15〜。煌臨・契約・創界神・ミラージュ・顕現が入る。2026-12-15 ユーザー「7期実装とデバッグ」）
// 7期の範囲の終わりは未確認（BS31〜BS59 を候補として並べ、弾単位で整備して公開する）。isEra7＝候補すべて（読めない行の洗い出し用）。
// ERA7_OPEN＝デバッグが済んで公開した弾の接頭辞（例 "BS31"）。エターナル7期（eternal7）のデッキにはこの弾のカードだけが入る（弾を足す＝公開）。
const ERA7 = /^(?:BS(?:3[1-9]|[45]\d)|SD(?:29|3\d)|BSC(?:2\d|3\d))-/;
const ERA7_PROMO = /^P1[5-9]-/;
const isEra7 = no => !!no && (ERA7.test(no) || ERA7_PROMO.test(no));
const ERA7_OPEN = ["BS31", "BS32", "BS33", "BS34", "BS35", "BS36", "BS37", "BS38", "BS39", "BS40", "BS41", "BS42", "BS43", "BS44", "BS45", "BS46", "BS47", "BS48", "BS49", "BS50", "BS51", "BS52", "BS53", "BS54", "BS55", "BS56", "SD29", "SD30", "SD31", "SD32", "SD33", "SD34", "SD35", "SD36", "SD37", "SD38", "SD39", "BSC20", "BSC21", "P15"];  // BS33〜BS37 は 2026-12-19 v5.70 で公開（読めない行 0・カードごとの試験の失敗は《封印時》の場面など8件）／SD29〜SD39・BSC20・BSC21・P15 は v5.71 で公開（手動の理由は文の型から付けた。試験の失敗3＝《封印時》・【煌臨中】の場面）
const setOf = no => String(no || "").split("-")[0];
const isEra7Open = no => isEra7(no) && ERA7_OPEN.includes(setOf(no));
const isEra56 = no => isEra5(no) || isEra6(no);
const isEra34 = no => isEra3(no) || isEra4(no) || isEra5(no) || isEra6(no);
const isOldCard = no => isEra1(no) || isEra2(no) || isEra3(no) || isEra4(no) || isEra5(no) || isEra6(no);
// エターナルで使える（効果を整備済みの）カード：デッキメイカー・相手役のデッキはこれだけを出す（2026-12-08 ユーザー「実装前のカードを出さないでおいて」）。
// レギュレーション（2026-12-09 ユーザー「レギュレーションを追加。(エターナル2期)とし、bs01から超星まで」）：
//   eternal＝エターナル1期（BS01〜05・P001〜016）／eternal2＝エターナル2期（BS01〜BS09【超星】・SD01・SD02・P001〜027）／eternal3＝3期（〜BS13）／eternal4＝4期（〜BS18【覇王大決戦】・SD06・P084・PX19）
// 1期はすべて整備済み。2期のカードは faceReady（読めない文が残っていない）ものだけを cards-eternal.json に入れる（make_cards.py --eternal）
const FORMAT_POOL = {eternal: isEra1, eternal2: no => isEra1(no) || isEra2(no), eternal3: no => isEra1(no) || isEra2(no) || isEra3(no), eternal4: no => isEra1(no) || isEra2(no) || isEra3(no) || isEra4(no), eternal5: no => isEra1(no) || isEra2(no) || isEra3(no) || isEra4(no) || isEra5(no), eternal6: no => isEra1(no) || isEra2(no) || isEra3(no) || isEra4(no) || isEra56(no), eternal7: no => isEra1(no) || isEra2(no) || isEra3(no) || isEra4(no) || isEra56(no) || isEra7Open(no)};
const isEternalFormat = fmt => !!fmt && Object.prototype.hasOwnProperty.call(FORMAT_POOL, fmt);
const eternalReady = (no, fmt) => (FORMAT_POOL[fmt] || (n => isEra1(n) || isEra2(n)))(no);
// 整備済みの面：読めない行（手動の窓・一部の文だけ手動）が無い
const abReady = a => a.kind === "keyword" || a.text === "-" || a.kind === "static" || (a.kind !== "other" && !!a.steps && !a.steps.some(s => (s.op === "note" && !s.manual) || s.op === "ask" || (s.op === "alt" && !s.c)));
function normalize(eff, old = false, no = "") {
  let t = eff.replace(/［/g, "[").replace(/］/g, "]").replace(/\r/g, "");
  t = t.replace(/ソウルコア（ソウルコア）/g, "ソウルコア");  // 7期〜 カード文のソウルコア記号の表記（BS31〜）
  if ((old && isEra6(no)) || isEra7(no)) t = era6Words(t);
  if (old && isEra5(no)) t = era5Words(t);
  if (old && (isEra2(no) || isEra34(no))) t = t.replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/Ｌ[vｖ]/g, "Lv");  // 2期の元データの全角数字・「Ｌv」
  if (old || isEra7(no)) t = t.replace(/\[(Lv[^\]:：]*?)[:：]フラッシュ\](?!【神速】)/g, "[$1]【起動：フラッシュ】");  // 旧：[Lv1-Lv2:フラッシュ] → 起動効果
  t = t.replace(/\[Lv(\d)((?:[-・]Lv\d)*)\]/g, (m, a, rest) => { const ns = [a, ...(rest.match(/\d/g) || [])].map(Number); return `[Lv${Math.min(...ns)}${ns.length > 1 ? "-" + Math.max(...ns) : ""}]`; });
  if (/【(?:神技|転神|契約技)[:：]/.test(t)) t = t.replace(/【(?:神技|転神|契約技)[:：][^】]*】\[Lv([^\]:：]*)(?:[:：](フラッシュ))?\]/g, (m, lv, fl) => `[Lv${lv.replace(/^(\d)-Lv(\d)$/, "$1-$2")}]【起動：${fl ? "フラッシュ" : "メイン"}】`);  // 創界神の【神技】【転神】【契約技】＝コアをボイドに置いて発揮する起動効果（コストは parseLine が godPay に）
  if (/セット中/.test(t)) t = t.replace(/^(【セット中】(?:\[Lv[^\]]*\])?)[ \t]*\n(?=[^\n\[])/gm, "$1");  // 【セット中】だけの行は次の行につなぐ（ミラージュ。7期〜）
  if (/顕現/.test(t)) t = t.replace(/(\[フラッシュ\]《顕現[^\n》]*》『[^』\n]*』)\n(?=[^\n\[])/g, "$1");  // 顕現：見出しと本文をつなぐ
  if (/煌臨/.test(t)) {  // 煌臨：見出しと本文が別の行なのでつなぐ（［フラッシュ］《煌臨：…》『期間』／【煌臨中】［Lv］／［Lv］『煌臨時』）
    t = t.replace(/(\[フラッシュ\]《(?:契約|[ＦF]契約)?煌臨[^\n》]*》?『[^』\n]*』)\n(?=[^\n\[])/g, "$1");
    t = t.replace(/^((?:\s*(?:\[Lv[^\]]*\]|『[^』]*』|【[^】]*】|〔[^〕]*〕))+)\s*\n(?=[^\n\[])/gm, (m, h) => /煌臨|『/.test(h) && /\[Lv/.test(h) ? h.trim() : m);
  }
  t = t.replace(/(【[ＷW]?[ＵU]トリガー】)[ 　]+([［\[])/g, "$1$2");  // 6期 BS27-058・059：見出しの間の空白
  t = t.replace(/【合体時】/g, "《合体時》");  // 5期の一部（BS20・SD17 の6枚）は【合体時】と書いてある → 《合体時》と同じ（合体している間だけ働く）
  t = t.replace(/『この(?:スピリット|ネクサス|ブレイヴ|アルティメット)の/g, "『");
  const HEAD = /^(\s*(\[Lv[^\]]*\]|『[^』]*』|【[^】]*】|〔[^〕]*〕|《[^》]*》))+\s*$/;
  const joinHeads = t => { const lines = t.split("\n"), out = [];
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      if (HEAD.test(ln) && /『|\[Lv/.test(ln) && i + 1 < lines.length && lines[i + 1].trim() && !/^\s*\[/.test(lines[i + 1])) { out.push(ln.trim() + lines[i + 1].trim()); out.push(""); i++; }  // 行番号（id）をずらさないよう空行を足す
      else out.push(ln);
    }
    return out.join("\n"); };
  // 2期のカードは見出し（［Lv1-Lv2］【装甲：青】『…時』）と本文が改行で分かれているので、読み替えの前につなぐ（2026-12-09）
  if (old && (isEra2(no) || isEra34(no))) t = joinHeads(t);
  if (old && isEra34(no)) t = t.replace(/。(\[Lv|《合体時》)/g, "。\n$1");  // 3期は1行に複数の能力が続く（PX09）→ 能力ごとに行を分ける
  if (old && (isEra4(no) || isEra56(no))) for (const [a, b] of OLD4) t = t.replace(a, b);
  // 5期【連鎖：条件《色シンボル》】（自分の色シンボルがあるとき、下の効果を続けて発揮する）色：効果 → 直前の文の続き「自分の色シンボルがあるなら、効果」（前の効果が不発でも続く。2026-12-14）
  if (old && isEra56(no)) t = t.replace(/『(召喚時|破壊時|アタック時|ブロック時)』効果を持(つ|たない)/g, "$1効果を持$2");  // 見出しの『召喚時』と区別する（5期）
  if ((old && isEra56(no)) || isEra7(no)) { t = t.replace(/L[ｖv]/g, "Lv").replace(/\n*【連鎖：条件《([赤紫緑白黄青\/究極]+)シンボル》】(?:\n[（(][^）)\n]*[）)])?\n?((?:(?:[赤紫緑白黄青]+(?:・究極)*|究極(?:・究極)*)：[^\n]*\n(?=(?:[赤紫緑白黄青]+(?:・究極)*|究極(?:・究極)*)：))*(?:[赤紫緑白黄青]+(?:・究極)*|究極(?:・究極)*)：[^\n]*)/g, (m, cs, body) => body.trim().split("\n").map(l => l.trim().replace(/^([赤紫緑白黄青]*(?:・?究極)*)：(.*)$/, (x, k, rest) => { const k0 = k.replace(/・?究極/g, ""), uN = (k.match(/究極/g) || []).length, pre = uN ? `自分の${k0 ? k0 + "/" : ""}極シンボルが${uN > 1 ? uN + "つ以上" : ""}あるなら、` : "自分の" + [...new Set(k)].map(c => { const n = [...k].filter(y => y === c).length; return n > 1 ? `${c}シンボルが${n}つ以上あるなら、` : `${c}シンボルがあるなら、`; }).join("自分の"); return pre + rest.split("。").map((x, i) => i === 0 || x === "" || /^(?:または、|ただし、|この効果は)/.test(x) ? x : pre + x.replace(/^その後、/, "")).join("。"); })  // 2文目以降も同じ条件の中に入れる（「その後、」は外す。5期 BS19-X03・BS20-033）
    ).join("")); }  // 6期「白白：」＝白シンボル2つ以上
  if (old && isEra34(no)) for (const [a, b] of OLD3) t = t.replace(a, b);
  // 古い言い回し → 今の言い回し（意味は同じもの）
  for (const [a, b] of OLD_WORDS) t = t.replace(a, b);
  if (old && (isEra2(no) || isEra34(no))) for (const [a, b] of OLD2) t = t.replace(a, b);
  if (old || isEra7(no)) { for (const [a, b] of OLD_PRE) t = t.replace(a, b); for (const [a, b] of OLD_SENT) t = t.replace(a, b); }
  if ((old && isEra56(no)) || isEra7(no)) for (const [a, b] of OLD5) t = t.replace(a, b);
  if (old && isEra6(no)) t = t.replace(/BP\+（このスピリットのBP）する/g, "BP+自BPする");  // かっこを説明として消さない（6期 BS25-026。2期 BS08-030 は個別の表）
  if (old && isEra6(no)) t = t.replace(/\]か\[/g, "]/[");
  if (old && isEra6(no)) t = t.replace(/(自分の(?:\[[^\]\n]+\]\/?)+)(?=\d+体につき|がいる)/g, "$1スピリット");  // 「自分の[A]/[B]がいる」＝その名前のスピリット（BSC19-031）  // 「[A]か[B]」＝[A]/[B]（BSC19-031・BSC19-032）
  t = t.replace(/【招雷】で(このスピリットが)?召喚された(?:時|とき)、かわりに、/g, "【招雷】で$1召喚されたなら、かわりに、");  // 招雷で召喚されていたら、元の効果のかわりに〜（BS25-051）
  t = joinHeads(t);
  if (old && isEra6(no)) t = era6Tail(t);
  if (!old && isEra7(no)) t = era7Tail(era7Words(seal7(t)));
  if (!old && isEra7(no)) t = t.replace(/^((?:\[[^\]]*\])?(?:『[^』]*』)?)([^。\n]*?(?:がある|がいる))なら、手札にあるこの(?:スピリット|ブレイヴ)?カードをコスト(\d+)にする/gm, "$1手札のこのカードは、$2なら、コスト$3にする");  // 7期 BS54-008・BS56-006「相手のネクサスがあるなら、手札にあるこのカードをコスト3にする」
  if (isEra7(no)) t = t.replace(/自分のデッキ(?:を上から|の上から)(\d+)枚(?:を)?オープンできる。そのカードが([^。]*?)(?:の)?(?:とき|時)、?手札に加える。それ以外はデッキの下に戻す。(手札に加えた(?:とき|時)、)?/g, (z, n, d, o) => `自分のデッキの上から${n}枚をオープンする。その中の${/カード$/.test(d) ? d : d + "カード"}${n}枚を手札に加える。残りはデッキの下に戻す。` + (o ? "この効果で手札に加えた時、" : ""));  // 7期【星読】（BS47-005 ほか）
  if (isEra7(no)) t = t.replace(/^\[フラッシュ\]\n(手[札元]にあるこのカードは、)/gm, "[フラッシュ]$1");
  if (isEra7(no)) t = t.replace(/^((?:このカードがトラッシュにある|デッキからオープンされたこの)[^\n]*?。)((?:自分のカード名：「[^」]+」の効果でデッキからトラッシュに置かれたこのカードは|手札にあるこのカードは、)[^\n]*)$/gm, "$1\n$2");  // 7期 BS50-001・BS49-060：別の能力が1行に続いている  // 7期 BS45-031：見出しだけの行と本文をつなぐ
  if (isEra7(no)) t = t.replace(/^(\[フラッシュ\]《[^》\n]*煌臨[^\n]*?に(?:手札から|同じ状態で)重ねる。)(?=[^\n])/gm, "$1\n");  // 7期 BS40-008：煌臨の見出しの後ろに続いた別の効果は次の行に分ける
  if (isEra7(no)) t = t.replace(/『自分のメインステップ』(?=[^。『]*?ことで[、▷])(?![^。『]*?(?:とき|時)、)/g, "【起動：メイン】");  // 7期 BS36-041：「『自分のメインステップ』Xすることで、Y」は起動効果
  if (isEra7(no)) t = t.replace(/(系統：「[^」]+」を持つ)ブレイヴとの合体時、かわりに、相手のスピリット1体を指定する。それのコア(\d+)個を(トラッシュ|リザーブ)に置く/g, "このスピリットが$1ブレイヴと合体しているなら、かわりに置くコアを$2個にし、$3に置く");  // 7期 BS35-X02
  return t;
}
// 7期（ソウルコア編〜）の言い回し → 読める形（2026-12-15。意味は同じ）
// era7Words の先頭の「《煌臨》で〜カードを重ねるとき、」→「重ねる時、」：BS40-030 ほかを出来事として読む。行頭の『このスピリット/アルティメット/ブレイヴの召喚時』効果は発揮されない（BS40-077）は見出しではない
function era7Words(t) {
  return t.replace(/(相手の効果)で(フィールドから手札\/デッキに戻らない)/g, "$1では$2").replace(/\((重疲労状態のカードは[^）)]*)[）)]/g, "（$1）").replace(/(コアすべてを)、/g, "$1").replace(/自分が《煌臨》で((?:[赤紫緑白黄青]の)?カード)を重ねるとき、(?!このスピリット(?:を|は|の))/g, "自分が《煌臨》で$1を重ねる時、").replace(/『相手によるこのネクサスの破壊時』/g, "『相手による破壊時』").replace(/相手の効果では?フィールドからデッキ\/手札に戻らない/g, "相手の効果ではフィールドから手札/デッキに戻らない").replace(/(?:自分は、?)?相手の手札(\d+)枚を内容を見ないで破棄する/g, "相手の手札$1枚をランダムに破棄する").replace(/【(ダブル|トリプル)ヒット】[:：]/g, "$1ヒット：").replace(/このターン、自分のライフが減っていなかった(?:時|とき)、/g, "このターン、自分のライフが減っていなかったなら、").replace(/相手のライフのソウルコア以外のコア/g, "相手のライフのコア").replace(/『召喚時』『((?:お互い|自分|相手)のアタックステップ)』で召喚された時、/g, "『召喚時』『$1』").replace(/(\d+体(?:ずつ)?)を相手の手札に戻す/g, "$1を手札に戻す").replace(/(^|[』》\]。\n])(相手|自分)のスピリットが(消滅\/破壊|破壊|消滅)した(?:時|とき)、/gm, "$1$2のスピリットが$3された時、").replace(/この効果で(?:(?:相手の)?(?:⟦両⟧)?スピリットを)?(破壊|疲労させ|回復させ|手札に戻)した(?:時|とき)、/g, "そうした時、").replace(/\[[ＳS]バースト[:：]/g, "[バースト：").replace(/(\[バースト[:：][^\]]+\])\n/g, "$1")  // Ｓバースト＝バースト（【起導】で発動できる印。推定）・見出しだけの行は次の行とつなぐ
    .replace(/『自分のバースト発動後』/g, "自分のバースト発動後時、")  // 部品 ev burst_done
    .replace(/『バトル時』/g, "『アタック/ブロック時』")
    .replace(/【六天連鎖[:：][^】]*】\n?/g, "")  // 【六天連鎖：条件《シンボル2色》】は条件の見出し（本文に条件が書いてある）
    .replace(/『このスピリット\/ブレイヴの/g, "『")
    .replace(/([^\n])◆/g, "$1\n◆")
    .replace(/【覚醒】自分のスピリットのコアを、好きなだけこのスピリットに置(?:ける|くことができる)。?/g, "【覚醒】このスピリット以外の自分のスピリット1体を指定できる。それのコアをこのスピリットに好きなだけ置く。")
    .replace(/(\[フラッシュ\]『[^』\n]+』)\n?自分の手元にあるこの(?:スピリット|ブレイヴ)カードは、召喚コストの支払いと上に置くコアをリザーブから使用することで召喚できる。?/g, "$1手元のこのカードは、召喚コストの支払いと上に置くコアをリザーブから使用して召喚できる。")  // 手元の【神速】のような召喚（BS37〜）
    .replace(/自分の(?:([赤紫緑白黄青])の)?【(アクセル|ソウルドライブ)】の効果発揮後、/g, (z, c, k) => `自分の${c ? c + "の" : ""}【${k}】の効果発揮時、`)  // 色つき（BS42-012）も
    .replace(/(系統：「[^」]+」(?:\/「[^」]+」)*を持つ自分のスピリットカードの【アクセル】の効果発揮)後、/g, "$1時、")  // BS42-086
    .replace(/(ていなかった)(?:とき|時)、/g, "$1なら、")
    .replace(/自分のバーストがセットされていたら、/g, "自分のバーストがあるなら、")
    .replace(/そのカードが(.*?)のとき、/g, "それが$1なら、")
    .replace(/(ていた)ら、(?:さらに、)?/g, "$1なら、")
    .replace(/(発動したバーストが[^、。]*?だった)ら、(?:さらに、)?/g, "$1なら、")
    .replace(/、この効果でデッキからオープンできる枚数を(\d+)枚にする/g, "、かわりに、オープンする枚数を$1枚にする")
    .replace(/\n《封印[時中]》(?=かわりに|その後、|さらに、|このターン中、)/g, "封印中なら、")  // マジックの《封印中》の追加効果：封印中（自分のライフにソウルコア）なら〜（条件 sealed）
    .replace(/(本来のコストを支払って召喚した時、[^。\n]+。)その後、/g, "$1本来のコストを支払って召喚した時、")  // 7期 BS36：「その後」も本来のコストを支払ったときだけ
    .replace(/(なら|ら|とき)、かわりに、/g, "$1、かわりに")
    .replace(/ことで、/g, "ことで▷")
    .replace(/相手の([赤紫緑白黄青\/]+)の(?:⟦両⟧)?スピリット\/ブレイヴ\/ネクサス\/マジックの効果を受けない/g, "$1の相手の効果を受けない")  // 【装甲】
    .replace(/([^、。\n]*?(?<!てい)(?<!なかっ)(?<!あっ)(?<!ていな)た)とき、/g, "$1時、")  // 「〜したとき、」（出来事）→「〜した時、」（parseEvent が読む形）
    .replace(/^このブレイヴは、疲労せず、スピリット状態のとき、アタック(?:と|\/)ブロック(?:が)?できない。?[ \t]*$/gm, "")  // 7期 左右合体ブレイヴ（engine.js face.braveNoFight が見る）
    .replace(/^(?:左右|右|左)合体条件[:：][^\n]*$/gm, "")  // 合体条件は engine.js fuseCondOf が効果文から読む
    .replace(/【(?:左合体時\/右合体時|右合体時\/左合体時|右合体時|左合体時|左右合体時)】/g, "《合体時》")  // 左右の区別は未実装（どちらも合体時・推定）
    .replace(/(?:\[フラッシュ\])?【神速】\n?手札にあるこの(?:⟦極⟧スピリット|スピリット|ブレイヴ|アルティメット)?カードは、召喚コストの支払いと上に置くコアをリザーブから使用することで召喚できる。?/g, "[フラッシュ]『お互いのアタックステップ』手札のこのカードは、召喚コストの支払いと上に置くコアをリザーブから使用して召喚できる。")  // 【神速】
    .replace(/『相手による(?:この(?:スピリット|ネクサス|ブレイヴ)の)?消滅\/破壊時』/g, "『相手による破壊時』")  // 消滅も破壊と同じに読む（推定）
    .replace(/『(?:この(?:スピリット|ネクサス|ブレイヴ)の)?消滅\/破壊時』/g, "『破壊時』")
    .replace(/(このスピリット|このネクサス|このブレイヴ)にソウルコアが置かれている(?:間|とき)、(?!さらに)/g, "$1にソウルコアが置かれているなら、")
    .replace(/ソウルコアが自分のリザーブにある(?:間|とき)、/g, "自分のリザーブにソウルコアがあるなら、")
    .replace(/自分のトラッシュにソウルコアがある(?:間|とき)、/g, "自分のトラッシュにソウルコアがあるなら、")
    .replace(/ソウルコアが置かれている(自分|相手)の(?=(?:[^、。]*?)(?:スピリット|ネクサス))/g, "ソウルコアが置かれている$1の")
    .replace(/((?:ある|いる|ない|いない|ている|である))(?:とき|間)、/g, "$1なら、")  // 7期：条件の「〜あるとき、」「〜いる間、」
    .replace(/(\d+(?:枚|体|個)?(?:以上|以下)?)の(?:とき|間)、/g, "$1なら、")  // 「ライフが1の間、」「手札が20枚以上のとき、」;
}
// 7期：見出しの下で何行かに分かれた本文を1行につなぐ（説明だけの（）行は消す。行番号＝能力の id はずらさない）
function era7Tail(t) {
  const L = t.split("\n"); let last = -1;
  for (let i = 0; i < L.length; i++) {
    const ln = L[i].trim();
    if (!ln) continue;
    if (/^[（(][^\n]*[）)]$/.test(ln)) { L[i] = ""; continue; }
    if ((/^[\[『【《〔◆]/.test(ln) && !/^【起導】でこのバースト/.test(ln) && !/^【ソウルドライブ】/.test(ln)) || last < 0 || /^《召喚条件[:：][^\n]*》$/.test(L[last].trim()) || (!/。/.test(L[last]) && !/【アクセル】コスト[^\n]*）$/.test(L[last]) && !/、$/.test(L[last].trim()) && !/（この効果は、フィールドにいるなら、使用できない）$/.test(L[last].trim()))) { last = i; continue; }
    L[last] = L[last].replace(/\s+$/, "") + ln; L[i] = "";
  }
  let out = L.join("\n");
  for (const [a, b] of ERA6_POST) out = out.replace(a, b);
  return out;
}
// 6期：説明だけの行（行まるごと（）のもの）を消し、見出しの下で何行かに分かれた本文を1行につなぐ（行番号＝能力の id はずらさない）
function era6Tail(t) {
  const L = t.split("\n"); let last = -1;
  for (let i = 0; i < L.length; i++) {
    const ln = L[i].trim();
    if (!ln) continue;
    if (/^[（(][^\n]*[）)]$/.test(ln)) { L[i] = ""; continue; }
    if (/^[\[『【《〔]/.test(ln) || /^[赤紫緑白黄青]+[:：]/.test(ln) || last < 0 || /^《召喚条件[:：][^\n]*》$/.test(L[last].trim())) { last = i; continue; }
    L[last] = L[last].replace(/\s+$/, "") + ln; L[i] = "";
  }
  // 【XUトリガー】の行（XUトリガーがヒットしたときの効果）は、「XUトリガーを行う。」の行の後ろにつなぐ（XUトリガー＝もう1つ別の Uトリガー。2026-12-14 ユーザー「xuトリガーは、もうひとつ別のトリガーを追加発動させるイメージ」）
  const xi = L.findIndex(x => /XUトリガーを行う。?\s*$/.test(x)), hi = L.findIndex(x => /^【XUトリガー】\s*XUトリガーがヒットした/.test(x.trim()));
  if (xi >= 0 && hi > xi) { L[xi] = L[xi].replace(/\s+$/, "").replace(/。?$/, "。") + L[hi].trim().replace(/^【XUトリガー】\s*/, ""); L[hi] = ""; }
  let out = L.join("\n");
  for (const [a, b] of ERA6_POST) out = out.replace(a, b);
  return out.replace(/([^。\n]*?)なら、手札にあるこの(?:⟦極⟧)?(?:スピリット|ブレイヴ)?カードを(?:召喚する(?:時|とき)、)?コスト(\d+)(?:にする|として扱う)/g, "手札のこのカードは、$1なら、コスト$2にする").replace(/【呪撃】『アタック時』バトル解決時にブロックしていた相手のスピリット1体をバトル終了時に破壊する。?/g, "【呪撃】このスピリットがブロックされた時、このスピリットをブロックしている相手のスピリット1体を指定する。このバトル終了時、それを破壊する。");
}

// 6期：joinHeads・OLD_* の後に直す言い回し（意味は同じ。読める形に分けるだけ）
const ERA6_POST = [
  [/(?:相手の)?⟦極⟧相手のスピリット/g, "相手の⟦両⟧スピリット"],
  [/(相手|自分)のスピリットと⟦極⟧スピリットすべて/g, "$1の⟦両⟧スピリットすべて"],  // 6期
  [/(.*?)を持つ自分と相手のスピリット(\d+)体につき/g, "$1を持つお互いのスピリット$2体につき"],  // 6期
  [/(相手|自分)のスピリットと\1の⟦両⟧スピリットすべて/g, "$1の⟦両⟧スピリットすべて"],  // 6期（上の ⟦極⟧ の読み替えのあと）
  [/(^|。)スピリットと(相手|自分)の⟦両⟧スピリットすべてを指定する/g, "$1$2の⟦両⟧スピリットすべてを指定する"],  // 6期：「相手のスピリットとアルティメットすべてのコアN個ずつ」の分けたあと
  [/相手の⟦極⟧スピリット\/相手のスピリット/g, "相手の⟦両⟧スピリット"],
  [/(^|。|、)合体しているスピリットすべてを(破壊する|疲労させる|手札に戻す)/g, "$1お互いの合体しているスピリットすべてを$2"],
  [/その(?:⟦[両極]⟧)スピリットが持つ最高Lv/g, "そのスピリットが持つ最高Lv"],
  [/スピリット(\d+)体のコアを1個だけになるように/g, "スピリット$1体のコアを、1個だけになるように"],
  [/相手のスピリット(\d+)体か、相手の⟦極⟧スピリット\1体/g, "相手の⟦両⟧スピリット$1体"],
  [/自分の手札にある([^、。▷]{0,30}?)カード(\d+)枚(まで)?を(破棄|デッキの下に戻)/g, "自分の手札の$1カード$2枚$3を$4"],  // 6期 v5.35
  [/すべてのコア(\d+)個ずつを、/g, "すべてのコア$1個ずつを"],
  [/を好きな順番でデッキの下に戻す/g, "をデッキの下に戻す"],
  [/自分のライフのコアが(\d+)個以下/g, "自分のライフが$1以下"],
  [/(このスピリット|それ)のシンボルを([赤紫緑白黄青])のシンボル(\d+)つにする/g, "$1を$2シンボル$3つにする"],
  [/(お互い|自分)のデッキは破棄されず、/g, "$1のデッキは破棄されない。"],
  [/この効果はターンに1回しか発揮しない/g, "この効果はターンに1回しか使えない"],
  [/召喚しない、または、(?:他のカードのときは|残りは)/g, "残りは"], [/残りはデッキの上に戻す/g, "残りは好きな順番でデッキの上に戻す"],
  [/[（(](?:[WX])?Uトリガー[:：][^）)]*[）)]/g, ""],
  [/この効果で(?:ブレイヴ|スピリット|⟦[両極]⟧スピリット)?が召喚された(?:とき|時)、/g, "そうしたなら、"], [/この効果でドローした(?:とき|時)、/g, "そうしたなら、"],
  [/このターン中、(?:その|指定された)(?:⟦[両極]⟧)?スピリットは(アタック\/ブロック|アタック|ブロック)できない/g, "このターン中、それは$1できない"],
  [/(自分の(?:[^、。自]*?)スピリットすべては)、相手の効果で破壊された(?:とき|時)、(回復|疲労)状態で(?:自分の)?フィールドに残(る|ることができる)/g, (_, a, b, c) => a.replace(/すべては$/, "が") + "相手の効果で破壊された時、破壊されたスピリットを" + b + "状態で自分のフィールドに残" + (c === "る" ? "す" : "せる")],
  [/(?:このスピリットが|このスピリットは、?)相手の効果で破壊された(?:とき|時)、?(?:このスピリットは、?)?/g, "『破壊時』相手の効果で破壊されたなら、このスピリットは"],
  [/このスピリットは(回復|疲労|同じ)状態でフィールドに残る/g, "このスピリットは$1状態で自分のフィールドに残る"],
  [/((?:BP|コスト)\d+以[下上]の相手のスピリット\d+体)と(相手のネクサス\d+つ)を破壊する/g, "$1を破壊する。$2を破壊する"],
  [/合体しているスピリット\/⟦極⟧合体しているスピリット/g, "合体している⟦両⟧スピリット"],
  [/ただし、『召喚時』効果は発揮しない/g, "ただし、『召喚時』効果は発揮されない"],
  [/BPを比べ(相手の(?:⟦[両極]⟧)?スピリットだけを破壊した)/g, "BP比べで$1"],
  [/(スピリットがいる|ネクサスがある|スピリットが\d+体以上いる)とき、/g, "$1なら、"],
  [/相手の(⟦[両極]⟧)スピリット(?:から|に)ブロックされない/g, "$1相手のスピリットからブロックされない"],
  [/『自分のアタックステップ』このスピリットを、アタックするかわりに(.+?)ことで▷/g, "【起動：アタック】このスピリットを$1ことで▷"],
  [/このスピリットよりLvの低い/g, "このスピリットより低いLvの"],
  [/Uトリガーがヒットした(?:とき|時)、このスピリットは(?!、?このスピリットより)、?/g, "Uトリガーがヒットした時、このターン中、このスピリットは、"],
  [/Uトリガーがヒットした(?:とき|時)、BP比べで相手の(?:⟦[両極]⟧)?スピリットだけを破壊したら、/g, "Uトリガーがヒットした時、このバトル中、このスピリットがBP比べで相手のスピリットだけを破壊した時、"],
  [/(スピリットのアタックでは、(?:お互い|自分|相手)のライフは)減らない/g, "$1減らされない"],
  [/このターン中、(?:その|指定された)(?:⟦[両極]⟧)?スピリットは自分のライフを減らせない/g, "このターン中、それは自分のライフを減らせない"],
];
// 5期の言い回し → 読める形（2026-12-14）
function era5Words(t) {
  t = t.replace(/『相手によるこの(?:スピリット|ネクサス)の破壊時』/g, "『相手による破壊時』");  // ネクサスも（7期 BS41-073）
  t = t.replace(/([、を])\n(?![\[『【《〔（(\n]|[赤紫緑白黄青]+[:：])([^\n]*)/g, "$1$2\n");  // 文の途中の改行（「〜減らしたとき、↵コスト合計8まで…」「〜1枚を↵手札に加える」）は前の行につなぐ（行番号をずらさないよう空行を残す）
  t = t.replace(/(自分のトラッシュにある[^。、]*?カード\d+枚を)手札に加える/g, "$1手札に戻す");
  return t.replace(/このスピリットに([赤紫緑白黄青神])のシンボル(\d+)つを追加する/g, "このスピリットに$1シンボル$2つを追加する")
    .replace(/(このスピリット|それ)のシンボルを([赤紫緑白黄青])のシンボル(\d+)つにする/g, "$1を$2シンボル$3つにする")
    .replace(/(その後、)?自分は、?手札(\d+)枚を破棄する/g, "$1自分の手札$2枚を破棄する")
    .replace(/(自分の[^。、]*?スピリットがいる)(?:とき|時)、さらに、/g, "$1なら、")
    .replace(/自分(?:は|の)、?デッキを上から(\d+)枚オープンできる。そのカードが([^。]*?カード(?:\/[^。]*?カード)?)(?:の|なら、?)(?:とき|)、?(?:自分の)?手札に加える。(?:他のカード|それ以外)のときは破棄する/g, "自分のデッキの上から$1枚をオープンする。その中の$2$1枚を手札に加える。残りは破棄する")
    .replace(/(相手|自分)の([^、。▷『』\[\]\n]*?)(スピリット|ネクサス)(?:(\d+)(?:体|つ))?のコア(\d+)個(?:ずつ)?を(?:相手の|自分の)?(リザーブ|トラッシュ|ボイド)に置く/g, (m0, w, d, k, c, n, z) => `${d}${w}の${k}${c || 1}${k === "ネクサス" ? "つ" : "体"}を指定する。それ${c > 1 ? "ら" : ""}のコア${n}個${c > 1 ? "ずつ" : ""}を${z}に置く`)
    .replace(/(このターン中|このターンの間|このバトル中|このバトルの間)、(?:その|指定された)スピリットは/g, (_, d) => d.replace("の間", "中") + "、それは")
    .replace(/(このターン中|このターンの間|このバトル中|このバトルの間)、指定された(相手の)?スピリット(?:は|を)/g, (_, d) => d.replace("の間", "中") + "、それは")
    .replace(/(?:このスピリットが|このスピリットは、?)相手の効果(?:で|によって)破壊された(?:とき|時)、?(?:このスピリットは、?)?/g, "『破壊時』相手の効果で破壊されたなら、このスピリットは")
    .replace(/このスピリットは(回復|疲労|同じ)状態でフィールドに残り、/g, "このスピリットは$1状態で自分のフィールドに残る。")
    .replace(/このスピリットは(回復|疲労|同じ)状態でフィールドに残る/g, "このスピリットは$1状態で自分のフィールドに残る")
    .replace(/([^。\n]*?)なら、手札にあるこのカードを(?:召喚する(?:時|とき)、)?コスト(\d+)(?:にする|として扱う)/g, "手札のこのカードは、$1なら、コスト$2にする");
}
// 6期（アルティメット編）の言い回し → 読める形（2026-12-14）
// ・Ｕ/Ｗ/Ｘ を半角に。説明だけの行（（Ｕトリガー：…）など、行まるごと（）のもの）は消す
// ・「このアルティメット」は「このスピリット」と同じ扱い（自身を指すだけ）
// ・ほかの「アルティメット」は、parseDesc が読む印をつけて「スピリット」にする：⟦両⟧＝スピリット/アルティメット（f.spu）・⟦極⟧＝アルティメットだけ（f.ult）。カード名（「」の中）は変えない
// ・【WUトリガー】の行の「Uトリガーがヒットしたとき」は「WUトリガーがヒットしたとき」（2枚めくる）
function era6Words(t) {
  t = t.replace(/Ｕ/g, "U").replace(/Ｗ/g, "W").replace(/Ｘ/g, "X");
  t = t.replace(/このスピリット\/アルティメット/g, "このスピリット").replace(/『相手によるこの(?:スピリット|アルティメット)の(?:消滅\/)?破壊時』/g, "『相手による破壊時』").replace(/『この(?:スピリット|アルティメット)の消滅\/破壊時』/g, "『破壊時』");  // 消滅も破壊と同じに読む（推定・6期 BS24-047）
  t = t.replace(/(その後、)?自分は、?手札(\d+)枚を破棄する/g, "$1自分の手札$2枚を破棄する");  // その後、は残す（【連鎖】の中の「その後」を条件の中に入れるため。5期 BS19-X03）
  t = t.replace(/^([^。\n]*?がいる)間、手札にあるこの(?:スピリット|ブレイヴ)?カードをコスト(\d+)にする/gm, "手札のこのカードは、$1なら、コスト$2にする");  // 「系統：「〜」を持つ自分のスピリットがいる間、〜コストNにする」（「」をまたぐので先に・6期 BS27-016）
  t = t.replace(/ターンの最初にアタックしたのが自分の([^、。\n]*?)アルティメットの(?:とき|時)、/g, "ターンの最初に自分の$1アルティメットがアタックした時、");  // 6期 SD19-012
  t = t.replace(/(を持つ自分の(?:スピリット|アルティメット))は、相手の(スピリット|アルティメット)にブロックされた(?:とき|時)、?回復する/g, "$1が相手の$2にブロックされた時、そのスピリットを回復させる");  // 6期 BSC18-013・BS28-034
  t = t.replace(/(スピリット|アルティメット)が、(相手によって破壊された(?:とき|時))/g, "$1が$2");  // 6期 BS30-012
  t = t.replace(/ターンに1回、そのアルティメットを回復できる。/g, "そのアルティメットを回復できる。この効果はターンに1回しか使えない。");  // 6期 BS29-024
  t = t.replace(/ボイドからコア(\d+)個をそのスピリットに置き、このバトル(?:中|の間)、BP\+(\d+)する/g, "ボイドからコア$1個をそのスピリットに置く。このバトル中、それをBP+$2する");  // 6期 BS27-073
  t = t.replace(/(『[^』]*(?:バトル|アタック|ブロック)時』)\n?BPを比べ相手の(スピリット\/アルティメット|スピリット)を破壊した(?:とき|時)、/g, "$1このバトル中、このスピリットがBP比べで相手の$2だけを破壊した時、");  // 6期 SJ14-16（両方破壊は拾わない：推定）
  t = t.replace(/破壊された自分のアルティメット1体を手札に戻し、この(?:アルティメット|スピリット)(?:を回復させる|は回復する)/g, "破壊されたそのスピリットを手札に戻す。このスピリットを回復させる");  // 6期 BS25-030
  t = t.replace(/合体条件[:：]\n([^\n《［【（]+)\n([^\n《［【（]+)(?=\n|$)/g, "合体条件：$1/$2");  // 6期 SD27-006：2行の合体条件（engine.js fuseCondOf は元の文を読む）
  t = t.replace(/(^|\n)([^\n。]*?)自分の([^\n。]*?)スピリットすべては、相手(によって|の効果で)破壊され(?:た時|たとき)、?([^\n]+)/g, (all, a, b, c, d, rest) => {  // 6期 P14-34・BS26-020・BS26-009・BS30-035・BSC16-029：「自分の〜スピリットすべては、破壊された時、（そのスピリットが）〜」
    if (/コア1個を自分のトラッシュに置く/.test(rest)) return all;  // BS28-025（破壊されたスピリットのコア）は未対応
    const r = rest.replace(/^手札に戻り、/, "そのスピリットを手札に戻す。").replace(/^手札に戻すことができる/, "そのスピリットを手札に戻すことができる")
      .replace(/(回復|疲労)状態で(?:自分の)?フィールドに残(る|ることができる)/, (_, x, y) => `破壊されたスピリットを${x}状態で自分のフィールドに残${y === "る" ? "す" : "すことができる"}`);
    return r === rest ? all : `${a}${b}自分の${c}スピリットが相手${d}破壊された時、${r}`; });
  t = t.replace(/この(?:スピリット|アルティメット)の合体時、かわりに、/g, "このスピリットがブレイヴと合体しているなら、かわりに、");  // 6期 SD26-X01：合体していたら前の手順の代わり
  t = t.replace(/を好きな順番でデッキの(上|下)に戻す/g, "をデッキの$1に戻す");  // 7期 BS33-X04（戻す順は選べる。推定：選んだ順で戻す）
  t = t.replace(/相手の合体スピリットのブレイヴ1つを破壊する/g, "相手の合体しているブレイヴ1つを破壊する");  // 7期 BS33-CP03
  t = t.replace(/^(.*?)自分のスピリット1体につき、自分の手札にあるこのスピリットカードのコストを-(\d+)する/gm, "手札のこのカードは、$1自分のスピリット1体につき、コストを-$2する");  // 7期 BS34-039
  t = t.replace(/をその自分のスピリット(\/アルティメット)?に置く/g, "をそのスピリット$1に置く");  // 7期 BS34-063
  t = t.replace(/ソウルコア\(ソウルコア\)/g, "ソウルコア");  // 7期 BS34-078 ほか（半角のかっこ書き）
  t = t.replace(/コストの支払いにソウルコアを使用していた(?:なら|ら)、この効果で指定する[^。\n]*?を(\d+)体にする/g, "▲ソウル指定数▲$1");  // 7期 BS34-078（前の「指定する」の数を変える）
  t = t.replace(/コアが(\d+)個の(相手|自分|お互い)の/g, "コア$1個の$2の");  // 7期 BS35-012
  t = t.replace(/のコアすべてを、相手が相手の(リザーブ|トラッシュ)に置く/g, "のコアすべてを相手の$1に置く");  // 7期 BS35-021（置くのは相手。推定：結果は同じ）
  t = t.replace(/(その(?:⟦両⟧)?スピリットが[^、。]*?)(?:なら|の?とき)、(?:さらに、)?([赤紫緑白黄青])のシンボル1つを追加する/g, "$1なら、それに$2のシンボル1つを追加する");  // 7期 BS35-067
  t = t.replace(/『相手による自分のスピリットの破壊時』/g, "相手によって自分のスピリットが破壊された時、");  // 6期 BS30-X05（【Uトリガー】の起動条件）
  t = t.replace(/を持つ自分のアルティメットカード(\d+)枚を/g, "を持つアルティメットカード$1枚を");  // 6期 BS28-062
  t = t.split("\n").map(ln => /【WUトリガー】/.test(ln) ? ln.replace(/(?<!W)Uトリガーがヒットした(とき|時)/g, "WUトリガーがヒットした$1") : ln).join("\n");
  return t.split(/(「[^」\n]*」)/).map((x, i) => i % 2 ? x : x
    .replace(/このアルティメット(?!カード)/g, "このスピリット").replace(/このアルティメットカード/g, "このカード")
    .replace(/スピリットカード\/アルティメットカード/g, "⟦両⟧スピリットカード").replace(/スピリット\/アルティメット/g, "⟦両⟧スピリット")
    .replace(/(?<!⟦両⟧スピリット\/)合体アルティメット/g, "⟦極⟧合体スピリット").replace(/アルティメットカード/g, "⟦極⟧スピリットカード")
    .replace(/(?<![・ァ-ヶー])アルティメット(?![・ァ-ヶー])/g, "⟦極⟧スピリット")).join("")
    .replace(/このスピリットに([赤紫緑白黄青])（\1のシンボル(\d+)つ）を追加する/g, "このスピリットに$1シンボル$2つを追加する")  // 【スピリットソウル】
    .replace(/この効果でスピリットを(破壊|手札に戻)したら、/g, "この効果でスピリットを$1したとき、")  // 6期 BS28-X04・BS28-X07
    .replace(/相手は、相手の手札を(\d+)枚になるように破棄する/g, "相手は、手札が$1枚になるように相手の手札を破棄する")  // 6期 BS28-052
    .replace(/このスピリットに([赤紫緑白黄青神])のシンボル(\d+)つを追加し、/g, "このスピリットに$1シンボル$2つを追加する。")  // 6期 BS24-010
    .replace(/このスピリットに([赤紫緑白黄青神])のシンボル(\d+)つを追加する/g, "このスピリットに$1シンボル$2つを追加する")
    .replace(/召喚するとき、/g, "召喚する時、")
    .replace(/(このターン中|このバトル中)、(?:その|指定された)(?:⟦[両極]⟧)?スピリットは/g, "$1、それは")
    .replace(/(相手|自分)の([^、。▷『』\[\]\n]*?)(スピリット|ネクサス)(?:(\d+)(?:体|つ))?のコア(\d+)個(?:ずつ)?を(?:相手の|自分の)?(リザーブ|トラッシュ|ボイド)に置く/g, (m0, w, d, k, c, n, z) => `${d}${w}の${k}${c || 1}${k === "ネクサス" ? "つ" : "体"}を指定する。それ${c > 1 ? "ら" : ""}のコア${n}個${c > 1 ? "ずつ" : ""}を${z}に置く`)
    .replace(/このスピリットを破壊することで▷/g, "このスピリットを破壊することで、").replace(/このスピリットと同じ系統を持つ/g, "系統：「$self」を持つ")  // 【招雷】（engine：f.fam "$self"）
    .replace(/相手の([赤紫緑白黄青\/]+)の⟦両⟧スピリット\/ネクサス\/マジックの効果を受けない/g, "$1の相手の効果を受けない")
    .replace(/(自分の[^。、]*?スピリットがいる)(?:とき|時)、さらに、/g, "$1なら、").replace(/(自分の[^。、]*?スピリットがいる)(?:とき|時)、かわりに、/g, "$1なら、かわりに")
    .replace(/(自分の[^。、]*?スピリットがいる間)、さらに、/g, "$1、")
    .replace(/((?:自分か相手|自分|相手|お互い)の[^。、]*?⟦[極両]⟧スピリットがいる)間、/g, "$1なら、")
    .replace(/([^。\n]*?)なら、手札にあるこの(?:⟦極⟧)?(?:スピリット|ブレイヴ)?カードを(?:召喚する時、)?コスト(\d+)(?:にする|として扱う)/g, "手札のこのカードは、$1なら、コスト$2にする")
    // 「このターン中、スピリット/アルティメット1体をBP+N」：持ち主が無ければ自分か相手（旧来の「指定する。それを」の形に）
    .replace(/(このターン(?:中|の間)|このバトル(?:中|の間))、([^。、]*?)スピリット(\d+)体をBP([+-]\d+)する/g, (a, d, desc, n, v) => `${/(自分か相手|自分|相手)の/.test(desc) ? desc : "自分か相手の" + desc}スピリット${n}体を指定する。${d.replace("の間", "中")}、それをBP${v}する`);
}
// 実装しない（手動のまま）効果：カード番号 → その行に当たる正規表現。構文を足しても自動にしない
// BS02-063 冥犬ケルル・ベロス のコントロール奪取：2026-12-08 ユーザー「実装するな。面倒だから」
const NO_IMPL = {"BS02-063": /フィールドに移動させる/};
// 1期の一品もの：カード番号 → [元の文（正規表現）, 読める文] の列。normalize の後に当てる（2026-12-08）。
// 読める文に直せないものは、能力オブジェクト（steps など）で上書きする：[行に当たる正規表現, {steps, ...}]
const SEL1 = (who, type = "spirit", f = {}) => ({op: "sel", who, type, n: 1, upto: false, chooser: "me", f});
// 【超覚醒】：自分のスピリットのコアを好きなだけこのスピリットに置き、置いたら回復。決まり chokakuRsv があればリザーブからも選べる（3期 鎧竜人アンキロング）
const CHOKAKU = [{op: "if", c: {t: "has_rule", k: "chokakuRsv"}, skip: 1}, {op: "choice", q: "どこからコアを置く？", a: "自分のスピリットから", b: "自分のリザーブから", skipA: 4},
  {op: "sel", who: "me", type: "spirit", n: 1, upto: true, chooser: "me", f: {notSelf: true}}, {op: "num", from: "sel", max: 99}, {op: "movecore", n: "num", from: "sel", to: "self"}, {op: "jump", n: 2},
  {op: "num", from: "reserve", max: 99, self: true}, {op: "movecore", n: "num", from: "reserve", tgt: "self"}, {op: "ifdid"}, {op: "act", what: "untap", tgt: "self"}];
// 「この効果は自分のフィールドにシンボル2つ以上のスピリットがいないと使えない」
const NEED2 = steps => [{op: "if", c: {t: "count", who: "me", type: "spirit", f: {symMin: 2}, min: 1}, skip: steps.length}].concat(steps);
const FIX = {
  // ===== 2期（2026-12-09）
  "BS06-018": [[/コアを1個だけ残し/, {steps: [SEL1("op"), {op: "rmcore", tgt: "sel", until: 1, to: "reserve"}]}]],
  "BS06-023": [[/それぞれ1個だけになるように/, {steps: [{op: "sel", who: "any", type: "spirit", all: true, f: {}}, {op: "rmcore", tgt: "sel", until: 1, to: "reserve"}]}]],
  "BS06-024": [[/【呪撃】を持つ自分のスピリット1体につき1個/, {steps: [{op: "count", what: "field", who: "me", type: "spirit", f: {kw: "呪撃"}, per: 1}, {op: "coreTake", who: "op", from: ["field"], n: 1, mult: true, to: "reserve"}]}]],
  "BS06-042": [[/相手がコスト4\/5のマジックの効果を使用したとき/, {kind: "event", trig: null, period: "お互いのアタックステップ", ev: {ev: "magic", subj: "opMagic", costIn: [4, 5]}, steps: [SEL1("op"), {op: "act", what: "bounce", tgt: "sel"}]}]],
  "BS06-044": [[/このスピリットがブロックした系統：「空牙」/, {steps: [SEL1("op", "spirit", {battle: "アタック", fam: ["空牙"]}), {op: "act", what: "bounce", tgt: "sel"}]}]],
  "BS06-046": [[/BP4000以上の相手のスピリットをブロックした時/, {steps: [{op: "if", c: {t: "attacker_f", f: {bpMin: 4000}}, skip: 1}, {op: "act", what: "untap", tgt: "self"}]}]],
  "BS06-050": [[/相手がマジックの効果を使用したとき、このスピリットを回復させる/, {kind: "event", trig: null, period: "相手のアタックステップ", ev: {ev: "magic", subj: "opMagic"}, steps: [{op: "act", what: "untap", tgt: "self"}]}]],
  "BS06-058": [[/「アルカナ」と入っているスピリット1体につき/, {steps: [{op: "count", what: "field", who: "any", type: "spirit", f: {nameHas: "アルカナ"}, per: 1}, {op: "bp", tgt: "self", d: 1000, dur: "turn", mult: true}]}]],
  "BS06-092": [[/系統：「地竜」を持つスピリットカード3枚を選んで手札に戻す/, {steps: [{op: "tsel", f: {fam: ["地竜"]}, type: "spirit", n: 3, upto: false}, {op: "act", what: "bounce", tgt: "sel"}]}]],
  "BS06-100": [[/相手は、相手のスピリット2体を疲労させる/, {steps: [{op: "sel", who: "op", type: "spirit", n: 2, upto: false, chooser: "op", f: {state: "up"}}, {op: "act", what: "tap", tgt: "sel"}]}]],
  "BS06-102": [[/相手のライフを減らした(?:とき|時)、ボイドからコア2個を自分のリザーブに置く/, {steps: [{op: "turnTrig", ev: {ev: "life_hit", subj: "mine"}, text: "自分のスピリットのアタックで相手のライフを減らした時、ボイドからコア2個を自分のリザーブに置く", steps: [{op: "addcore", from: "void", n: 2, to: "reserve"}]}]}]],
  "BS06-105": [[/リザーブから、自分のライフにコア1個を置く/, {steps: [{op: "rsv2life", n: 1}]}]],
  "BS06-082": [[/系統：「武装」を与える/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "famAs", v: "武装", f: {fam: ["機人", "動器"]}, dur: "static"}]}]],
  "BS06-107": [[/好きな順番でデッキの上に戻す/, {steps: [{op: "open", n: 3}, {op: "rest", to: "deck_top"}]}]],
  "BS06-109": [[/BPを比べずにバトルを終了させる/, {steps: [{op: "endbattle"}]}]],
  "BS06-110": [[/BPのかわりにコアの数を比べ/, {steps: [{op: "battleRule", k: "coreCompare", text: "BP のかわりにコアの数を比べる"}]}]],
  "BS06-111": [[/自分のネクサス1つを破壊することで/, {steps: [SEL1("me", "nexus"), {op: "act", what: "destroy", tgt: "sel"}, {op: "ifdid"}, {op: "hsel", f: {costMax: 4, color: "青"}, type: "spirit", n: 1, upto: false}, {op: "summon", tgt: "sel", how: "召喚", free: true}]}]],
  "BS07-008": [[/系統：「勇傑」を与える/, {kind: "static", period: "自分のアタックステップ", steps: [{op: "flag", tgt: "all", who: "me", k: "famAs", v: "勇傑", f: {fam: ["地竜"]}, dur: "static"}]}]],
  "BS07-009": [[/BP合計6000まで/, {steps: [{op: "sel", who: "op", type: "spirit", n: 99, upto: true, chooser: "me", f: {}, sum: {k: "bp", max: 6000}}, {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS07-013": [[/相手は手札1枚を選んでデッキの上に戻す/, {steps: [{op: "hand", who: "op", n: 1, to: "deck_top"}]}]],
  "BS07-024": [[/ボイドからコア1個を、系統：「虚神」\/「神将」/, {steps: [SEL1("me", "spirit", {fam: ["虚神", "神将"]}), {op: "addcore", from: "void", n: 1, to: "sel"}]}]],
  "BS07-030": [[/\[巨神機トール\]\/\[鎧神機ヴァルハランス\]が、BP比べで/, {kind: "event", trig: null, ev: {ev: "bp_win", subj: "mine", f: {nameIn: ["巨神機トール", "鎧神機ヴァルハランス"]}}, steps: [{op: "act", what: "untap", tgt: "self"}]}]],
  "BS07-038": [[/アタックしている【聖命】を持つ自分のスピリット1体をBP\+2000/, {steps: [{op: "act", what: "tap", tgt: "self", cost: true}, SEL1("me", "spirit", {battle: "アタック", kw: "聖命"}), {op: "bp", tgt: "sel", d: 2000, dur: "turn"}]}]],
  "BS07-039": [[/\[皇帝アンプルール\]\/\[女帝ペンプレス\]がいるなら/, {steps: [{op: "if", c: {t: "count", who: "me", type: "spirit", f: {nameIn: ["皇帝アンプルール", "女帝ペンプレス"]}, min: 1}, skip: 1}, {op: "selfback"}]}]],
  "BS07-043": [[/「ペンタン」と入っているスピリット1体につき/, {kind: "static", steps: [{op: "count", what: "field", who: "any", type: "spirit", f: {nameHas: "ペンタン"}, per: 1}, {op: "bp", tgt: "self", d: 1000, dur: "static", mult: true}]}]],
  "BS07-047": [[/相手がマジックの効果を使用したとき、ボイドからコア1個/, {kind: "event", trig: null, ev: {ev: "magic", subj: "opMagic"}, steps: [{op: "addcore", from: "void", n: 1, to: "self"}]}]],
  "BS07-048": [[/相手のコスト3以下のスピリットをブロックしたとき疲労しない/, {kind: "static", period: "相手のアタックステップ", steps: [{op: "flag", tgt: "self", k: "noTapBlock", f: {costMax: 3}, dur: "static"}]}]],
  "BS07-057": [[/相手のスピリットすべての上のコア1個ずつ/, {steps: [{op: "sel", who: "op", type: "spirit", all: true, f: {}}, {op: "rmcore", tgt: "sel", n: 1, to: "trash"}]}]],
  "BS07-059": [[/色をひとつ選び、その色を持つ相手のスピリットすべてを疲労/, {steps: [{op: "pickcolor"}, {op: "sel", who: "op", type: "spirit", all: true, f: {ctxColor: true}}, {op: "act", what: "tap", tgt: "sel"}]}]],
  "BS07-062": [[/相手のスピリット3体をデッキの上に/, {steps: [{op: "sel", who: "op", type: "spirit", n: 3, upto: false, chooser: "op", f: {}}, {op: "act", what: "deck_top", tgt: "sel"}]}]],
  "BS07-063": [[/コスト3以下のスピリットのアタックでは、自分のライフは減らされない/, {steps: [{op: "sel", who: "me", type: "spirit", n: 1, upto: true, chooser: "me", f: {fam: ["楽族"], state: "up"}}, {op: "act", what: "tap", tgt: "sel"}, {op: "ifdid"}, {op: "lifeguard", f: {costMax: 3}, max: 0, dur: "turn"}]}]],
  "BS07-065": [[/同じコストの相手のスピリットをブロックしたとき疲労しない/, {kind: "static", period: "相手のアタックステップ", steps: [{op: "flag", tgt: "all", who: "me", k: "noTapBlock", f: {fam: ["造兵"]}, sameCost: true, dur: "static"}]}]],
  "BS07-067": [[/色を青として扱い/, {steps: [SEL1("me"), {op: "flag", tgt: "sel", k: "colorAs", v: "青", dur: "turn"}, {op: "bp", tgt: "sel", d: 2000, dur: "turn"}]}]],
  "BS09-X35": [[/「ジークヴルム」と入っているスピリットで【転召】したとき/, {steps: [{op: "if", c: {t: "tenshou_from", has: "ジークヴルム"}, skip: 1}, {op: "addcore", from: "void", to: "life", untilN: 5}]}],
    [/BP合計10000まで/, {steps: [{op: "sel", who: "op", type: "spirit", n: 99, upto: true, chooser: "me", f: {}, sum: {k: "bp", max: 10000}}, {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS01-067": [[/自分のデッキ\S*5枚\S*オープンする。.*$/m, "自分のデッキの上から5枚をオープンする。その中のネクサスカード1枚を手札に加える。残りはデッキの下に戻す"]],
  "BS01-087": [[/お互いのフィールドにあるスピリット1体を指定する。.*$/m, "自分か相手のスピリット1体を指定する。それのコア1個をトラッシュに置く"]],
  "BS01-096": [[/アタックステップをなくす/, {steps: [{op: "if", c: {t: "turn_of", who: "op"}, skip: 1}, {op: "turnRule", r: {k: "attackEnd"}, text: "アタックステップを終える"}]}]],
  "BS01-099": [[/ドロー後、手札1枚を破棄する/, "ドロー後、手札1枚を破棄する"]],
  "BS01-104": [[/^\[Lv2\]『自分のアタックステップ』このネクサス上に置かれているコア1個をトラッシュに置くことで、.*$/m, "[Lv2]『自分のアタックステップ』自分のスピリットがブロックされた時、このネクサスのコア1個をトラッシュに置ける。そうしたなら、ブロックした相手のスピリットをバトル終了時に破壊する"],
    [/ブロックした相手のスピリットをバトル終了時に破壊する/, {steps: [{op: "may", what: "このネクサスのコア1個をトラッシュに置く"}, {op: "rmcore", tgt: "self", n: 1, to: "trash", keepSoul: false}, {op: "ifdid"},
      SEL1("op", "spirit", {blockingSelf: true}), {op: "delay", ev: "battle_end", tgt: "sel", dur: "battle", steps: [{op: "act", what: "destroy", tgt: "sel"}]}]}]],
  "BS01-111": [[/^\[Lv2\]『お互いのアタックステップ』自分のスピリットをアタックかブロックした相手の赤のスピリットは、バトル終了時に破壊される。?$/m,
    "[Lv2]『お互いのアタックステップ』自分のスピリットが赤の相手のスピリットにブロックされた時、ブロックした赤のスピリットをバトル終了時に破壊する\n[Lv2]『お互いのアタックステップ』自分のスピリットがブロックした時、アタックした赤のスピリットをバトル終了時に破壊する"],
    [/ブロックした赤のスピリットを/, {steps: [SEL1("op", "spirit", {blockingSelf: true}), {op: "delay", ev: "battle_end", tgt: "sel", dur: "battle", steps: [{op: "act", what: "destroy", tgt: "sel"}]}]}],
    [/アタックした赤のスピリットを/, {steps: [SEL1("op", "spirit", {battle: "アタック", color: "赤"}), {op: "ifdid"}, {op: "delay", ev: "battle_end", tgt: "sel", dur: "battle", steps: [{op: "act", what: "destroy", tgt: "sel"}]}]}]],
  "BS01-114": [[/ネクサス1つを破壊する。相手のネクサスを破壊した場合/, {steps: [SEL1("any", "nexus"), {op: "act", what: "destroy", tgt: "sel"}, {op: "ifdid"}, {op: "if", c: {t: "sel_op"}, skip: 1}, {op: "draw", n: 1}]}]],
  "BS01-115": [[/自分のリザーブにあるコア3個まで/, {steps: [SEL1("me"), {op: "num", from: "reserve", max: 3}, {op: "movecore", n: "num", from: "reserve", tgt: "sel"}, {op: "draw", n: 1}]}]],
  "BS01-118": [[/自分のトラッシュのスピリットカード1枚を選んで、手札に戻す。/, "自分のトラッシュのスピリットカード1枚を指定する。それを手札に戻す。"]],
  "BS01-119": [[/『ブロックできない』効果1つを無効/, {steps: [SEL1("me"), {op: "flag", tgt: "sel", k: "ignoreNoBlock", dur: "turn"}]}]],
  "BS01-123": [[/戻るスピリット1体につき/, {steps: [{op: "turnRule", r: {k: "bounceDraw", who: "me"}, text: "自分のスピリットが手札に戻るとき、1体につき1枚ドロー"}]}]],
  "BS01-124": [[/ボイドからコア4個を置く。エンドステップに/, {steps: [SEL1("any"), {op: "addcore", from: "void", n: 4, to: "sel"}, {op: "delay", ev: "end_step", free: true, tgt: "self", steps: [{op: "coreTake", who: "me", from: ["reserve", "trash", "field"], pick: "most", n: 4, to: "void"}], text: "エンドステップに、自分のコア4個をボイドに置く"}]}]],
  "BS01-126": [[/リザーブから自分のライフにコア1個を置く。/, "自分のリザーブのソウルコア以外のコア1個をライフに置く。"]],
  "BS01-127": [[/このターン中、疲労状態のスピリットをアタックの対象に選ぶことができる。/, "このターン中、自分のスピリットすべてに“『アタック時』疲労状態の相手のスピリット1体を指定し、そのスピリットにアタックできる”を与える。"]],
  "BS01-129": [[/スピリット1体の上にあるコア1個を持ち主のリザーブに置く。/, "自分か相手のスピリット1体を指定する。それのコア1個をリザーブに置く。"]],
  "BS01-130": [[/それ以外を同じフィールドにいる別のスピリット上に置く/, {steps: [SEL1("any", "spirit", {coresMin: 2}), {op: "selSave"}, SEL1("any", "spirit", {sameField0: true}), {op: "coreShift", keep: 1}]}]],
  "BS01-132": [[/3枚ドローする。その後、手札2枚を選んで破棄する。/, "3枚ドローする。その後、自分の手札2枚を破棄する。"]],
  "BS01-137": [[/相手の疲労状態のスピリット1体につきBP\+1000/, {steps: [SEL1("any"), {op: "count", what: "field", who: "op", type: "spirit", f: {state: "tapped"}, per: 1}, {op: "bp", tgt: "sel", d: 1000, dur: "turn", mult: true}]}]],
  "BS01-138": [[/自分の手札すべてを破棄する。その後、相手の手札と同じ枚数/, {steps: [{op: "handall", to: "trash"}, {op: "count", what: "ophand", per: 1}, {op: "draw", n: 1, mult: true}]}]],
  "BS01-139": [[/ブロックしている自分のスピリット1体は、相手のカードの効果を受けない/, {steps: [SEL1("me", "spirit", {battle: "ブロック"}), {op: "flag", tgt: "sel", k: "armor", v: "赤紫緑白黄青", dur: "turn"}]}]],
  "BS01-140": [[/色をひとつ選び、その色を持つスピリットすべてを疲労させる/, {steps: [{op: "pickcolor"}, {op: "sel", who: "any", type: "spirit", all: true, f: {ctxColor: true}}, {op: "act", what: "tap", tgt: "sel"}]}]],
  "BS01-141": [[/[^\]\n]*スピリット1体を選ぶ。そのスピリットはこのターン中、ブロックされない。/, "自分か相手のスピリット1体を指定する。このターン中、それはブロックされない。"]],
  "BS01-142": [[/自分の疲労状態のすべてのスピリットを回復する。.*$/m, "自分の疲労状態のスピリットすべてを指定する。それらを回復させる。このターン中、それらはアタックできない。"]],
  "BS01-143": [[/このバトルが終わるまで、相手はフラッシュのタイミングで手札のカードを使用できない/, "このバトル終了時まで、相手はフラッシュタイミングで手札のカードを使用できない"]],
  "BS01-144": [[/今行っているバトルが終了したとき、アタックステップを終了する/, {steps: [{op: "turnRule", r: {k: "attackEnd"}, text: "アタックステップを終える"}]}]],
  "BS01-147": [[/自分か相手のスピリット1体を持ち主のデッキの一番上に戻す。/, "自分か相手のスピリット1体を指定する。それをデッキの上に戻す。"]],
  "BS01-148": [[/今行っているバトルをただちに終了させる。/, "このバトルを終了する。"]],
  "BS01-149": [[/『ブロック時』と指定されている効果はすべて/, {steps: [{op: "turnRule", r: {k: "blockAsAttack", who: "both"}, text: "『ブロック時』の効果は『アタック時』に発揮される"}]}]],
  "BS01-X02": [[/^(\[Lv1-2\]『召喚時』).*$/m, "$1このスピリット以外のお互いのスピリットすべてを指定する。それらのコア1個ずつをリザーブに置く。ボイドから、この効果で消滅したスピリット1体につきコア1個をこのスピリットに置く"],
    [/この効果で消滅したスピリット1体につき/, {steps: [{op: "sel", who: "any", type: "spirit", all: true, f: {notSelf: true}}, {op: "rmcore", tgt: "sel", n: 1, to: "reserve", keepSoul: false}, {op: "count", what: "selGone", per: 1}, {op: "addcore", from: "void", n: 1, to: "self", mult: true}]}]],
  // BS02
  "BS02-010": [[/ネクサスの色を1色指定する/, {steps: [{op: "if", c: {t: "nx_colors", who: "both", min: 3}, skip: 1}, {op: "keepColor", kind: "nexus"}]}],
    [/ネクサスが2色以上配置されていて/, {steps: [{op: "if", c: {t: "nx_colors", who: "op", min: 2}, skip: 1}, {op: "delay", ev: "life_hit", tgt: "self", dur: "battle", steps: [{op: "life", n: 1, to: "reserve"}]}]}]],
  "BS02-012": [[/スピリットの色を1色指定する/, {steps: [{op: "keepColor", kind: "spirit"}]}]],
  "BS02-028": [[/指定されたネクサスに置かれているコアの数/, {steps: [SEL1("me", "nexus"), {op: "link", k: "coresAs", tgt: "sel", text: "コアの数をこのスピリットと同じとして扱う"}]}]],
  "BS02-030": [[/「怪虫」を持つスピリットカードを好きなだけ/, {steps: [{op: "hsel", f: {fam: ["怪虫"]}, type: "spirit", n: 99, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: false, noTrig: true}]}]],
  "BS02-042": [[/指定されたスピリットは回復できない/, {steps: [SEL1("op", "spirit", {state: "tapped"}), {op: "link", k: "noUntapBy", tgt: "sel", text: "このカードが疲労状態でいる間、回復できない"}]}]],
  "BS02-048": [[/このスピリットと同じ系統を持つスピリットカード1枚/, {steps: [{op: "hsel", f: {fam: ["機獣"]}, type: "spirit", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true, noTrig: true}]}]],
  "BS02-052": [[/^\[Lv3\]『相手のアタックステップ』このスピリットが相手のスピリット\/ネクサス\/マジックの効果で破壊された時、/m, "[Lv3]『相手による破壊時』相手のアタックステップに相手の効果で破壊されたなら、"],
    [/相手のアタックステップに相手の効果で破壊されたなら/, {steps: [{op: "if", c: {t: "and", a: {t: "died_opfx"}, b: {t: "step_attack", who: "op"}}, skip: 2}, {op: "may", what: "コア1個だけを残しほかをトラッシュに置いて、回復状態でフィールドに戻す"}, {op: "revive", mode: "keep1"}]}]],
  "BS02-054": [[/手札のスピリットカードすべてに系統：「道化」を与える/, {kind: "static", steps: [{op: "if", c: {t: "count", who: "me", type: "both", f: {color: "黄"}, min: 3}, skip: 2},
    {op: "flag", tgt: "all", who: "me", k: "famAs", v: "道化", f: {}, dur: "static"}, {op: "flag", tgt: "rule", who: "me", k: "handFamAs", v: "道化", dur: "static"}]}]],
  "BS02-060": [[/コスト2のスピリットとしても扱う/, {steps: [{op: "if", c: {t: "count", who: "me", type: "both", f: {color: "黄"}, min: 3}, skip: 1}, {op: "turnRule", r: {k: "costAlso", who: "me", v: 2}, text: "自分のスピリットすべてはコスト2としても扱う"}]}]],
  "BS02-064": [[/好きな系統1つを与える/, {steps: [{op: "pickfam", from: ["歌鳥"]}, {op: "turnRule", r: {k: "famGive", who: "me", from: ["歌鳥"], v: "$fam"}, text: "系統：「歌鳥」を持つカードに選んだ系統を与える"}]}]],
  "BS02-075": [[/破壊したスピリットのコストと同じ数のコア/, {steps: [SEL1("me", "spirit", {costMax: 4}), {op: "act", what: "destroy", tgt: "sel"}, {op: "ifdid"}, {op: "count", what: "per", cnt: {k: "selcost"}, per: 1}, {op: "addcore", from: "void", n: 1, to: "reserve", mult: true}]}]],
  "BS02-079": [[/^\[Lv1-2\]『自分のアタックステップ』自分のスピリットが相手のスピリット\/ネクサス\/マジックの効果で破壊された時、.*$/m, "[Lv1-2]『自分のアタックステップ』自分のスピリットが相手の効果で破壊された時、そのスピリットのコア1個をボイドに置いて、回復状態でフィールドに戻せる"],
    [/そのスピリットのコア1個をボイドに置いて、回復状態で/, {steps: [{op: "may", what: "そのスピリットのコア1個をボイドに置いて、回復状態でフィールドに戻す"}, {op: "revive", mode: "void1", tgt: "ev"}]}],
    [/^\[Lv2\]『自分のアタックステップ』ステップ終了時、.*$/m, "[Lv2]『自分のエンドステップ』自分の回復状態のスピリットが3体以上なら、2枚ドローする"]],
  "BS02-081": [[/手札にある系統：「怪虫」を持つスピリットカードすべてに/, {kind: "static", period: "お互いのアタックステップ", steps: [{op: "flag", tgt: "rule", who: "me", k: "handShinsoku", f: {fam: ["怪虫"]}, dur: "static"}]}]],
  "BS02-083": [[/【装甲】で指定された色の相手のスピリットとBPを比べ/, {kind: "static", period: "お互いのアタックステップ", steps: [{op: "flag", tgt: "all", who: "me", k: "bpDieBack", f: {kw: "装甲"}, byArmor: true, dur: "static"}]}],
    [/相手がマジックの効果を使用したとき、その効果を無効にする/, {kind: "static", period: "お互いのアタックステップ", steps: [{op: "flag", tgt: "rule", who: "me", k: "magicNegate", dur: "static"}]}]],
  "BS02-086": [[/コストはすべてリザーブから支払われなくてはならない/, {kind: "static", period: "自分のアタックステップ", steps: [{op: "flag", tgt: "rule", who: "op", k: "magicRule", v: {reserveOnly: true}, dur: "static"}]}]],
  "BS02-087": [[/お互いを対象としたマジックの効果は/, {kind: "static", period: "自分のターン", steps: [{op: "flag", tgt: "rule", who: "me", k: "magicSide", dur: "static"}]}],
    [/その合計枚数を2倍にする/, {kind: "static", period: "自分のアタックステップ", steps: [{op: "flag", tgt: "rule", who: "me", k: "drawDouble", dur: "static"}]}]],
  "BS02-088": [[/それぞれ自分のフィールドにあるネクサス1つを選び破壊する/, {steps: [{op: "if", c: {t: "and", a: {t: "count", who: "me", type: "nexus", f: {}, min: 1}, b: {t: "count", who: "op", type: "nexus", f: {}, min: 1}}, skip: 4},
    SEL1("me", "nexus"), {op: "act", what: "destroy", tgt: "sel"}, Object.assign(SEL1("op", "nexus"), {chooser: "op"}), {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS02-089": [[/このターン中、自分のスピリット1体に“(.+)”(?:という効果)?を与える/, "自分のスピリット1体を指定する。このターン中、それに“$1”を与える"]],
  "BS02-090": [[/カード名1つにつきスピリット1体ずつを残し/, {steps: [{op: "sel", who: "op", type: "spirit", all: true, f: {dupName: true}}, {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS02-091": [[/BP7000以上の自分のスピリット1体の上に置かれているコアすべて/, {steps: [SEL1("me", "spirit", {bpMin: 7000}), {op: "rmcore", tgt: "sel", until: 0, to: "void", keepSoul: false}, {op: "ifdid"}, {op: "coreTake", who: "op", from: ["field"], pick: "few", n: 7, to: "reserve", keepSoul: false}]}]],
  "BS02-092": [[/相手のネクサスかリザーブに置かれているコア1個/, {steps: [{op: "choice", q: "どこのコアを取る？", a: "相手のリザーブのコア1個", b: "相手のネクサスのコア1個", skipA: 2},
    {op: "coreTake", who: "op", from: ["reserve"], n: 1, to: "trash"}, {op: "jump", n: 2}, SEL1("op", "nexus", {coresMin: 1}), {op: "rmcore", tgt: "sel", n: 1, to: "trash", keepSoul: false}]}]],
  "BS02-093": [[/それぞれ自分のスピリット上に置いてあるコア4個/, {steps: [{op: "coreTake", who: "both", from: ["field"], n: 4, to: "trash"}]}]],
  "BS02-094": [[/コアが合計10個～19個あるとき/, {steps: [{op: "count", what: "allcores", who: "op", per: 1}, {op: "if", c: {t: "mult", min: 20}, skip: 2}, {op: "coreTake", who: "op", from: ["trash", "reserve", "field"], n: 6, to: "void", keepSoul: true}, {op: "jump", n: 2}, {op: "if", c: {t: "mult", min: 10}, skip: 1}, {op: "coreTake", who: "op", from: ["trash", "reserve", "field"], n: 2, to: "void", keepSoul: true}]}]],
  "BS02-095": [[/自分のネクサス1つを破壊することで/, {steps: [SEL1("me", "nexus"), {op: "act", what: "destroy", tgt: "sel"}, {op: "ifdid"}, {op: "sel", who: "op", type: "nexus", all: true, f: {}}, {op: "rmcore", tgt: "sel", until: 0, to: "trash", keepSoul: false}]}]],
  "BS02-096": [[/自分のトラッシュに置かれたコアの数以下のコスト/, {steps: [{op: "hsel", f: {costLeTrash: true}, type: "spirit", n: 1, upto: false}, {op: "summon", tgt: "sel", how: "召喚", free: true, noTrig: true}]}]],
  "BS02-097": [[/自分のトラッシュにあるコアすべてを、自分のスピリット1体の上に置く/, {steps: [{op: "if", c: {t: "step_not_main"}, skip: 2}, SEL1("me"), {op: "addcore", from: "trash", n: 99, to: "sel"}]}]],
  "BS02-098": [[/「怪虫」を持つ自分のスピリット1体を破壊することで/, {steps: [SEL1("me", "spirit", {fam: ["怪虫"]}), {op: "act", what: "destroy", tgt: "sel"}, {op: "ifdid"}, {op: "hsel", f: {costIn: [5]}, type: "spirit", n: 1, upto: false}, {op: "summon", tgt: "sel", how: "召喚", free: true}]}]],
  "BS02-099": [[/破壊したスピリットのコスト1につき/, {steps: [SEL1("me"), {op: "act", what: "destroy", tgt: "sel"}, {op: "ifdid"}, {op: "count", what: "per", cnt: {k: "selcost"}, per: 1}, {op: "addcore", from: "void", n: 1, to: "reserve", mult: true}]}]],
  "BS02-100": [[/赤\/紫\/緑\/青の相手の効果を受けない/, {steps: [SEL1("me"), {op: "flag", tgt: "sel", k: "armor", v: "赤紫緑青", dur: "turn"}]}]],
  "BS02-101": [[/赤\/紫\/緑\/青の相手の効果を受けない/, {steps: [{op: "sel", who: "me", type: "spirit", all: true, f: {costIn: [2]}}, {op: "flag", tgt: "sel", k: "armor", v: "赤紫緑青", dur: "turn"}]}]],
  "BS02-104": [[/もう1色、好きな色を与える/, {steps: [SEL1("any"), {op: "pickcolor", all6: true}, {op: "flag", tgt: "sel", k: "colorAs", v: "$color", dur: "turn"}]}]],
  "BS02-105": [[/コスト6と8のスピリットすべては/, {steps: [{op: "sel", who: "any", type: "spirit", all: true, f: {costIn: [6, 8]}}, {op: "flag", tgt: "sel", k: "noAttack", dur: "turn"}, {op: "flag", tgt: "sel", k: "noBlock", dur: "turn"}]}]],
  "BS02-107": [[/『召喚時』効果を1つ選ぶ/, {steps: [SEL1("me", "spirit", {text: "召喚時"}), {op: "runkw", of: "sel", trig: "召喚時"}]}]],
  "BS02-108": [[/オープンして手元に置く/, {steps: [{op: "hsel", f: {}, type: "magic", n: 99, upto: true, reveal: true}, {op: "temoto", act: "put"}, {op: "count", what: "sel", per: 1}, {op: "draw", n: 1, mult: true}]}]],
  "BS02-109": [[/BPのかわりにLvを比べ/, {steps: [{op: "battleRule", k: "lvCompare", text: "BP のかわりに Lv を比べる"}]}]],
  "BS02-110": [[/コスト1以下のスピリットすべては/, {steps: [{op: "sel", who: "any", type: "spirit", all: true, f: {costMax: 1}}, {op: "flag", tgt: "sel", k: "noAttack", dur: "turn"}, {op: "flag", tgt: "sel", k: "noBlock", dur: "turn"}]}]],
  "BS02-111": [[/指定した色のスピリットすべてを、そのスピリットの持つ最高Lv/, {steps: [{op: "pickcolor", all6: true}, {op: "sel", who: "any", type: "spirit", all: true, f: {ctxColor: true}}, {op: "flag", tgt: "sel", k: "lvAs", v: "max", dur: "turn"}]}]],
  "BS02-X07": [[/疲労させることで、このスピリットをBP\+\(疲労させたスピリットのBP\)/, {steps: [{op: "may", what: "系統：「武装」を持つ自分のスピリット1体を疲労させる"}, SEL1("me", "spirit", {fam: ["武装"], state: "up", notSelf: true}), {op: "act", what: "tap", tgt: "sel"}, {op: "ifdid"}, {op: "bp", tgt: "self", dBpOf: "sel", dur: "battle"}]}],
    [/バトル終了時、系統：「武装」を持つ自分のスピリット1体を破壊することで/, {steps: [{op: "delay", ev: "battle_end", tgt: "self", dur: "battle", steps: [{op: "may", what: "系統：「武装」を持つ自分のスピリット1体を破壊して、このスピリットを回復させる"},
      SEL1("me", "spirit", {fam: ["武装"], notSelf: true}), {op: "act", what: "destroy", tgt: "sel"}, {op: "ifdid"}, {op: "act", what: "untap", tgt: "self"}]}]}]],
  "BS02-X08": [[/黄のスピリットとネクサスの合計枚数と同じ枚数オープン/, {steps: [{op: "count", what: "field", who: "me", type: "both", f: {color: "黄"}, per: 1}, {op: "open", n: 1, mult: true}, {op: "pick", f: {}, type: "magic", n: 99, upto: true, to: "hand"}, {op: "rest"}]}]],
  // BS03
  "BS03-016": [[/相手がオープンして手元に置いてあるカードすべてを破棄し/, {steps: [{op: "temoto", act: "discard", who: "op"}, {op: "ifdid"}, {op: "sel", who: "op", type: "spirit", n: 1, mult: true, upto: false, chooser: "me", f: {}}, {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS03-033": [[/系統：「殻虫」を持つスピリットカード1枚に/, {steps: [{op: "pay", n: 1, cost: true, pre: true}, {op: "hsel", f: {fam: ["殻虫"]}, type: "spirit", n: 1, upto: false}, {op: "handGrant", k: "flashSummon", text: "アタックステップのフラッシュタイミングで召喚できる"}]}]],
  "BS03-040": [[/がそろっているとき、コアステップで得られるコアを\+1個する/, {steps: [{op: "if", c: {t: "names_all", names: ["ウル・ディーネ", "ベル・ダンディア", "スクルディア"]}, skip: 1}, {op: "addcore", from: "void", n: 1, to: "reserve"}]}]],
  "BS03-075": [[/マジック\/ネクサスの効果で相手の手札にカードが加えられたとき/, {kind: "event", period: "相手のメインステップ", trig: null, ev: {ev: "hand_added", subj: "opp", srcKinds: ["magic", "nexus"]}, steps: [{op: "coreTake", who: "op", from: ["field", "reserve"], pick: "few", n: "evN", to: "trash", keepSoul: false}]}]],
  "BS03-086": [[/【粉砕】によって相手のトラッシュにカードが置かれるたび/, {kind: "static", period: "お互いのアタックステップ", steps: [{op: "if", c: {t: "count", who: "me", type: "nexus", f: {color: "緑"}, min: 1}, skip: 1}, {op: "flag", tgt: "self", k: "funsaiCoreSelf", dur: "static"}]}]],
  "BS03-096": [[/【粉砕】によって破棄されるカード1枚につき/, {steps: [SEL1("op"), {op: "count", what: "funsaiN", per: 1}, {op: "rmcore", tgt: "sel", n: 1, to: "reserve", keepSoul: false, mult: true}]}]],
  "BS03-100": [[/自分のトラッシュにあるネクサスカードすべてを、コストを支払わずに/, {steps: [{op: "may", what: "トラッシュのネクサスカードすべてを配置する"}, {op: "tsel", f: {}, type: "nexus", n: 99, upto: false}, {op: "summon", tgt: "sel", how: "配置", free: true}]}]],
  "BS03-105": [[/系統をないものとして扱い/, {kind: "static", period: "自分のターン", steps: [{op: "flag", tgt: "rule", who: "both", k: "noFam", dur: "static"}]}]],
  "BS03-109": [[/相手のスピリット\/ネクサス\/マジックの効果によってリザーブ\/トラッシュに置かれたとき/, {kind: "event", trig: null, period: null, ev: {ev: "core_removed", subj: "mine", f: {}}, steps: [{op: "addcore", from: "void", n: 1, to: "reserve"}]}],
    [/系統：「武装」を持つスピリットがいるなら、コアステップで得られるコアを\+1個する/, {steps: [{op: "if", c: {t: "count", who: "me", type: "spirit", f: {fam: ["武装"]}, min: 1}, skip: 1}, {op: "addcore", from: "void", n: 1, to: "reserve"}]}]],
  "BS03-116": [[/^\[Lv1-2\]『相手のメインステップ』相手の手札にカードが加えられたとき/m, {kind: "event", period: "相手のメインステップ", trig: null, ev: {ev: "hand_added", subj: "opp"}, steps: [{op: "count", what: "evN", per: 1}, {op: "mill", n: 1, mult: true}]}]],
  "BS03-118": [[/自分の手札が4枚になるまで/, {steps: [{op: "draw", until: 4}]}]],
  "BS03-119": [[/Lv1ネクサスすべてを破壊する/, {steps: [{op: "sel", who: "any", type: "nexus", all: true, f: {lv: 1}}, {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS03-122": [[/ネクサスすべての上に置いてあるコアすべてを持ち主のトラッシュに置く/, {steps: [{op: "sel", who: "any", type: "nexus", all: true, f: {}}, {op: "rmcore", tgt: "sel", until: 0, to: "trash", keepSoul: false}]}]],
  "BS03-123": [[/系統：「無魔」を持つスピリットカードすべてを手札に戻す/, {steps: [{op: "tsel", f: {fam: ["無魔"]}, type: "spirit", n: 99, upto: false}, {op: "act", what: "bounce", tgt: "sel"}]}]],
  "BS03-124": [[/同じ数だけ相手のリザーブにあるコア/, {steps: [{op: "count", what: "per", cnt: {k: "corezone", who: "me", zone: "reserve"}, per: 1}, {op: "coreTake", who: "op", from: ["reserve"], n: 1, mult: true, to: "trash"}, {op: "coreTake", who: "me", from: ["reserve"], n: 1, mult: true, to: "trash"}]}]],
  "BS03-125": [[/スピリット1体の上に置いてあるコア1個だけを残し、それ以外を持ち主のリザーブに置く。/, "自分か相手のスピリット1体を指定する。それのコアが1個になるようにリザーブに置く。"]],
  "BS03-126": [[/ボイドからコア1個をスピリット1体の上に置く/, {steps: [SEL1("any"), {op: "addcore", from: "void", n: 1, to: "sel"}]}]],
  "BS03-129": [[/指定した系統を持つ自分のスピリット3体を回復させる/, {steps: [{op: "pickfam", fieldTapped: true}, {op: "sel", who: "me", type: "spirit", n: 3, upto: false, chooser: "me", f: {ctxFam: true, state: "tapped"}}, {op: "act", what: "untap", tgt: "sel"}]}]],
  "BS03-130": [[/相手のネクサスを手札に戻した場合/, {steps: [SEL1("any", "nexus"), {op: "act", what: "bounce", tgt: "sel"}, {op: "ifdid"}, {op: "if", c: {t: "sel_op"}, skip: 1}, {op: "addcore", from: "void", n: 1, to: "trash"}]}]],
  "BS03-131": [[/BP\+\(疲労させたスピリットのBP\)/, {steps: [SEL1("me", "spirit", {state: "up"}), {op: "act", what: "tap", tgt: "sel"}, {op: "ifdid"}, {op: "selSave"}, SEL1("any"), {op: "bp", tgt: "sel", dBpOf: "sel0"}]}]],
  "BS03-132": [[/【装甲】を持つ自分のスピリットすべては、BP比べで破壊された時、疲労状態で自分のフィールドに戻る/, {steps: [{op: "sel", who: "me", type: "spirit", all: true, f: {kw: "装甲"}}, {op: "flag", tgt: "sel", k: "bpDieBack", dur: "turn"}]}]],
  "BS03-133": [[/自分のリザーブから、自分のライフにコア2個を置く/, {steps: [{op: "if", c: {t: "once_turn", key: "ハイエリクサー"}, skip: 1}, {op: "rsv2life", n: 2}]}]],
  "BS03-134": [[/系統：「四道」を与える。同時にカード名に「アルカナ」/, {steps: [{op: "sel", who: "me", type: "spirit", all: true, f: {color: "黄"}}, {op: "flag", tgt: "sel", k: "famAs", v: "四道", dur: "turn"}, {op: "flag", tgt: "sel", k: "nameAs", v: "アルカナ", dur: "turn"}]}]],
  "BS03-138": [[/バトルしていないものとして扱い/, {steps: [SEL1("me", "spirit", {state: "tapped", notBattle: true}), {op: "swapBattler"}]}]],
  "BS03-139": [[/疲労しているスピリットの数が同じになるように/, {steps: [{op: "count", what: "tiredDiff", per: 1}, {op: "sel", who: "op", type: "spirit", n: 1, mult: true, upto: false, chooser: "me", f: {state: "up"}}, {op: "act", what: "tap", tgt: "sel"}]}]],
  "BS03-142": [[/ネクサスカードがあれば、その中から1枚を選び、手札に加える。残りはデッキの下に戻す。/, "その中のネクサスカード1枚を手札に加える。残りはデッキの下に戻す。"]],
  "BS03-143": [[/【粉砕】を持つ自分のスピリットがアタックした時、ボイドからコア1個を自分のトラッシュに置く/, {steps: [{op: "turnRule", r: {k: "blitz", who: "me"}, text: "【粉砕】を持つ自分のスピリットがアタックした時、ボイドからコア1個をトラッシュへ"}]}]],
  "BS03-146": [[/自分の手札にあるネクサスカードを好きなだけ破棄する/, {steps: [{op: "hsel", f: {}, type: "nexus", n: 99, upto: true}, {op: "act", what: "discard", tgt: "sel"}, {op: "count", what: "sel", per: 1}, {op: "draw", n: 1, mult: true}]}]],
  "BS03-147": [[/ネクサスとしての効果を失い/, {steps: [{op: "sel", who: "me", type: "nexus", all: true, f: {coresMin: 1}}, {op: "flag", tgt: "sel", k: "asSpirit", v: [[1, 1, 2000]], dur: "turn"}]}]],
  "BS03-148": [[/赤、緑、青のネクサスカードすべてを、コストを支払わずに/, {steps: [{op: "tsel", f: {colorIn: ["赤", "緑", "青"]}, type: "nexus", n: 99, upto: false}, {op: "summon", tgt: "sel", how: "配置", free: true}]}]],
  "BS03-X11": [[/緑\/黄の中から1色指定する/, {steps: [{op: "pickcolor", cands: ["緑", "黄"]}, {op: "tsel", f: {ctxColor: true}, type: "magic", n: 99, upto: false}, {op: "act", what: "bounce", tgt: "sel"}]}]],
  // BS04
  "BS04-007": [[/『アタック時』と指定されている効果はすべて、『ブロック時』に発揮される/, {kind: "static", period: "相手のアタックステップ", steps: [{op: "flag", tgt: "rule", who: "both", k: "atkAtBlock", f: {fam: ["竜人"]}, dur: "static"}]}]],
  "BS04-022": [[/自分の手札を好きな枚数破棄することで/, {steps: [{op: "hsel", f: {}, type: null, n: 99, upto: true, nOpSp: true}, {op: "act", what: "discard", tgt: "sel"}, {op: "count", what: "sel", per: 1},
    {op: "sel", who: "op", type: "spirit", n: 1, mult: true, upto: false, chooser: "me", f: {}}, {op: "rmcore", tgt: "sel", n: 1, to: "trash", keepSoul: false}]}]],
  "BS04-027": [[/相手のデッキを上から一度に5枚以上破棄したとき/, {kind: "event", trig: null, period: "自分のターン", ev: {ev: "milled", subj: "opp", min: 5}, steps: [SEL1("op", "spirit", {state: "up"}), {op: "act", what: "tap", tgt: "sel"}]}]],
  "BS04-039": [[/^\[Lv2\]『自分のアタックステップ』【神速】を持つ自分のスピリットすべては、BP比べで破壊された時、.*$/m, "[Lv2]『自分のアタックステップ』【神速】を持つ自分のスピリットすべては、BP比べで破壊された時、1コスト支払って手札に戻る"]],
  "BS04-045": [[/相手がコスト4のマジックの効果をフラッシュタイミングで使用したとき/, {kind: "event", trig: null, period: "お互いのアタックステップ", ev: {ev: "magic", subj: "opMagic", costIn: [4], flash: true}, steps: [{op: "coreTake", who: "op", from: ["field", "reserve"], pick: "few", n: 4, to: "trash", keepSoul: false}]}],
    [/相手がコスト3のマジックの効果をフラッシュタイミングで使用したとき/, {kind: "event", trig: null, period: "お互いのアタックステップ", ev: {ev: "magic", subj: "opMagic", costIn: [3], flash: true}, steps: [{op: "coreTake", who: "op", from: ["field", "reserve"], pick: "few", n: 3, to: "trash", keepSoul: false}]}]],
  "BS04-050": [[/このターン相手が1回もアタックしてこなかったとき/, {steps: [{op: "if", c: {t: "and", a: {t: "sym_ge", c: "白", n: 3}, b: {t: "op_no_attack"}}, skip: 1}, {op: "draw", n: 1}]}]],
  "BS04-053": [[/指定したスピリット2体の上のコアすべてを入れ替える/, {steps: [{op: "sel", who: "op", type: "spirit", n: 2, upto: false, chooser: "me", f: {}}, {op: "coreSwap"}]}]],
  "BS04-054": [[/そのマジックの効果の対象を、このスピリットのみにできる/, {kind: "static", period: "相手のターン", steps: [{op: "flag", tgt: "self", k: "redirectSel", dur: "static"}]}]],
  "BS04-057": [[/1コスト支払う▶コストを支払わずに好きなだけ召喚できる/, {steps: [{op: "hsel", f: {fam: ["天霊"], costMax: 6}, type: "spirit", n: 99, upto: true, nReserve: 1}, {op: "count", what: "sel", per: 1}, {op: "pay", n: 1, mult: true}, {op: "summon", tgt: "sel", how: "召喚", free: true, noTrig: true}]}]],
  "BS04-061": [[/^\[Lv1-2\]自分のネクサス1つが破壊された時、.*$/m, "[Lv1-2]自分のネクサスが破壊された時、このスピリットのコアすべてをトラッシュに置いて、そのネクサスをフィールドに戻せる"],
    [/このスピリットのコアすべてをトラッシュに置いて、そのネクサスをフィールドに戻せる/, {steps: [{op: "may", what: "このスピリットのコアすべてをトラッシュに置いて、破壊されたネクサスをフィールドに戻す"}, {op: "rmcore", tgt: "self", until: 0, to: "trash", keepSoul: false}, {op: "ifdid"}, {op: "toField", tgt: "ev"}]}]],
  "BS04-063": [[/【粉砕】で破棄したカードの中にスピリットカードがあったとき/, {steps: [{op: "count", what: "funsaiKind", kind: "spirit", per: 1}, {op: "bp", tgt: "self", d: 1000, dur: "battle", mult: true}]}]],
  "BS04-075": [[/【粉砕】で破棄したカードの中にネクサスカードがあったとき/, {steps: [{op: "if", c: {t: "funsai_has", kind: "nexus"}, skip: 1}, {op: "delay", ev: "battle_end", tgt: "self", dur: "battle", steps: [{op: "act", what: "untap", tgt: "self"}]}]}]],
  "BS04-078": [[/【呪撃】によって破壊された相手のスピリット1体を指定する/, {kind: "event", trig: null, period: "自分のアタックステップ", ev: {ev: "cursed_kill", subj: "opp"}, steps: [{op: "coreTake", who: "op", from: ["reserve"], n: 1, to: "void"}]}]],
  "BS04-079": [[/系統：「妖蛇」を持つ自分のスピリット1体につき、コア1個を相手のリザーブに置く/, {steps: [SEL1("op"), {op: "count", what: "field", who: "me", type: "spirit", f: {fam: ["妖蛇"]}, per: 1}, {op: "rmcore", tgt: "sel", n: 1, to: "reserve", keepSoul: false, floor1: true, mult: true}]}]],
  "BS04-081": [[/指定されたスピリットは、ターンに1回、相手のスピリットにブロックされない/, {steps: [SEL1("me", "spirit", {bpMin: 10000}), {op: "flag", tgt: "sel", k: "unblockOnce", dur: "turn"}]}]],
  "BS04-088": [[/ネクサスの配置に支払うコストを、コスト1につき/, {kind: "static", period: "自分のメインステップ", steps: [{op: "flag", tgt: "rule", who: "me", k: "nexusMillPay", dur: "static"}]}]],
  "BS04-089": [[/【覚醒】を持つ自分のスピリット1体の上に置く/, {steps: [{op: "if", c: {t: "step_not_main"}, skip: 2}, SEL1("me", "spirit", {kw: "覚醒"}), {op: "addcore", from: "trash", n: 99, to: "sel"}]}]],
  "BS04-090": [[/破壊したスピリットと同じ系統を持つ相手のスピリットすべてを破壊する/, {steps: [{op: "sel", who: "me", type: "spirit", all: true, f: {nameHas: "ジーク"}}, {op: "flag", tgt: "sel", k: "bpWinFam", dur: "turn"}]}]],
  "BS04-091": [[/BP7000以下の相手のスピリット１体を破壊する/, {steps: NEED2([SEL1("op", "spirit", {bpMax: 7000}), {op: "act", what: "destroy", tgt: "sel"}])}]],
  "BS04-092": [[/BPを比べ相手のスピリットだけを破壊したとき回復する/, {steps: [{op: "sel", who: "me", type: "spirit", all: true, f: {fam: ["翼竜", "竜人", "古竜"]}}, {op: "flag", tgt: "sel", k: "bpWinUntap", dur: "turn"}]}]],
  "BS04-093": [[/相手のスピリットすべての『破壊時』効果は発揮されない/, {steps: [{op: "turnRule", r: {k: "noDestroyTrig", who: "op"}, text: "相手のスピリットの『破壊時』効果は発揮されない"}]}]],
  "BS04-094": [[/その破棄したカード1枚につき、コア1個を相手のトラッシュに置く/, {steps: [SEL1("op", "spirit", {coresMin: 1}), {op: "selSave"}, {op: "hsel", f: {}, type: null, n: 99, upto: true, nSel0Cores: true}, {op: "act", what: "discard", tgt: "sel"}, {op: "count", what: "sel", per: 1}, {op: "rmcore", tgt: "sel0", n: 1, mult: true, to: "trash", keepSoul: false}]}]],
  "BS04-096": [[/お互い、それぞれのスピリット\/ネクサスのコア4個をボイドに置く/, {steps: NEED2([{op: "coreTake", who: "both", from: ["fieldAll"], n: 4, to: "void"}])}]],
  "BS04-098": [[/指定したネクサスがLv2になるように/, {steps: [SEL1("me", "nexus"), {op: "addcore", from: "void", to: "sel", toLv: 2}]}]],
  "BS04-099": [[/BP4000以上の相手のスピリットすべてを疲労させる。この効果は/, {steps: NEED2([{op: "sel", who: "op", type: "spirit", all: true, f: {bpMin: 4000}}, {op: "act", what: "tap", tgt: "sel"}])}]],
  "BS04-101": [[/ブロックされなかったそのスピリットのアタックでは、自分のライフは減らされない/, {steps: [SEL1("op"), {op: "lifeguard", tgt: "sel", max: 0}]}]],
  "BS04-104": [[/自分のスピリット2体を好きな順番でデッキの下に戻すことで/, {steps: [{op: "if", c: {t: "and", a: {t: "count", who: "me", type: "spirit", f: {symMin: 2}, min: 1}, b: {t: "count", who: "me", type: "spirit", f: {}, min: 2}}, skip: 5},
    {op: "sel", who: "me", type: "spirit", n: 2, upto: false, chooser: "me", f: {}}, {op: "act", what: "deck_bottom", tgt: "sel"}, {op: "ifdid"}, {op: "sel", who: "op", type: "spirit", n: 2, upto: false, chooser: "me", f: {}}, {op: "act", what: "deck_bottom", tgt: "sel"}]}]],
  "BS04-105": [[/自分のトラッシュにあるスピリットカード5枚を選び/, {steps: [{op: "tsel", f: {}, type: "spirit", n: 5, upto: false}, {op: "act", what: "deck_bottom", tgt: "sel"}]}]],
  "BS04-106": [[/このターン中、自分のスピリット1体に“(.+)”という効果を与える。?/, "自分のスピリット1体を指定する。このターン中、それに“$1”を与える。"]],
  "BS04-108": [[/系統：「四道」を持つ自分のスピリットすべてを破壊して、相手のスピリットすべてを破壊する/, {steps: [{op: "if", c: {t: "count", who: "me", type: "spirit", f: {fam: ["四道"]}, min: 5}, skip: 4},
    {op: "sel", who: "me", type: "spirit", all: true, f: {fam: ["四道"]}}, {op: "act", what: "destroy", tgt: "sel"}, {op: "sel", who: "op", type: "spirit", all: true, f: {}}, {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS04-109": [[/効果の記述を持たないスピリットとしても扱う/, {steps: [{op: "sel", who: "me", type: "spirit", all: true, f: {fam: ["造兵"]}}, {op: "flag", tgt: "sel", k: "vanillaAs", dur: "turn"}]}]],
  "BS04-110": [[/「ブロックされない」効果を持つスピリットをブロックできる/, {steps: [{op: "turnRule", r: {k: "blockUnblockable", who: "me"}, text: "「ブロックされない」スピリットもブロックできる"}]}]],
  "BS04-111": [[/相手の手札1枚につき1枚破棄する/, {steps: [{op: "count", what: "ophand", per: 1}, {op: "mill", n: 1, mult: true}]}]],
  "BS04-112": [[/Lv3を持つ青のスピリット1体をLv3として扱う/, {steps: [SEL1("any", "spirit", {hasLv: 3, color: "青"}), {op: "flag", tgt: "sel", k: "lvAs", v: 3, dur: "turn"}]}]],
  "BS04-113": [[/自分のトラッシュにあるネクサスカード1枚を選んで、コストを支払わずに/, {steps: [{op: "tsel", f: {}, type: "nexus", n: 1, upto: false}, {op: "summon", tgt: "sel", how: "配置", free: true}]}]],
  "BS04-114": [[/その破壊したネクサス1つにつき、相手のスピリット1体を破壊する/, {steps: NEED2([{op: "sel", who: "me", type: "nexus", n: 99, upto: true, chooser: "me", f: {}}, {op: "act", what: "destroy", tgt: "sel"}, {op: "count", what: "selGone", per: 1},
    {op: "sel", who: "op", type: "spirit", n: 1, mult: true, upto: false, chooser: "op", f: {}}, {op: "act", what: "destroy", tgt: "sel"}])}]],
  "BS04-107": [[/このターン中、相手のスピリットすべてをLv1として扱う。この効果は/, {steps: NEED2([{op: "sel", who: "op", type: "spirit", all: true, f: {}}, {op: "flag", tgt: "sel", k: "lvAs", v: 1, dur: "turn"}])}]],
  // BS05（2026-12-08）：どれも汎用の部品の組み合わせ。新しい部品は PARTS.md に説明あり
  "BS05-026": [[/”という効果を与える/, "”を与える"]],
  "BS05-038": [[/スピリット2体分として数える/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "countAs", v: 2, dur: "static"}]}]],
  "BS05-040": [[/対象をこのスピリットのみにできる/, {kind: "static", period: "相手のターン", steps: [{op: "flag", tgt: "self", k: "redirectSel", v: {f: {fam: ["氷姫"], color: "白"}, kinds: ["magic", "spirit"]}, dur: "static"}]}]],
  "BS05-047": [[/破壊されたネクサス1つを自分のフィールドに戻す/, {steps: [{op: "may", what: "このスピリットのコア1個をトラッシュに置いて、破壊されたネクサスをフィールドに戻す"}, {op: "rmcore", tgt: "self", n: 1, to: "trash", keepSoul: false}, {op: "ifdid"}, {op: "toField", tgt: "ev"}]}]],
  "BS05-054": [[/^\[Lv1-2\]『アタック時』自分か相手のネクサス1つを破壊する/m, {steps: [SEL1("any", "nexus"), {op: "act", what: "destroy", tgt: "sel"}, {op: "ifdid"}, {op: "if", c: {t: "self_lv", min: 2}, skip: 1}, {op: "hand", who: "op", n: 1, to: "trash"}]}],
    [/このスピリットの効果で、自分か相手のネクサスを破壊した/, {kind: "static", steps: [], merged: true}]],  // Lv2 の後半はアタック時の手順に入れた
  "BS05-064": [[/同じLvの相手のスピリットにブロックされたとき回復する/, {kind: "event", trig: null, period: "自分のアタックステップ", ev: {ev: "blocked", subj: "mine", f: {nameIn: ["ペンタン", "アンプルール"]}},
    steps: [{op: "if", c: {t: "battle_same_lv"}, skip: 2}, {op: "selev"}, {op: "act", what: "untap", tgt: "sel"}]}]],
  "BS05-067": [[/BP3000以下のスピリットで必ずブロックする/, {steps: [{op: "turnRule", r: {k: "forceBlock", tgt: "all", who: "me", f: {fam: ["翼竜", "空牙"]}, bf: {bpMax: 3000}}, text: "系統：「翼竜」/「空牙」を持つ自分のスピリットのアタックは、相手は可能ならBP3000以下のスピリットでブロックする"}]}]],
  "BS05-068": [[/このターン中、【覚醒】を持つ自分のスピリットすべては、アタックするときBP4000以上の相手のスピリットを指定し、そのスピリットにアタックできる。?/, "このターン中、【覚醒】を持つ自分のスピリットすべてに“『アタック時』BP4000以上の相手のスピリット1体を指定し、そのスピリットにアタックできる”を与える。"]],
  "BS05-069": [[/【転召】を発揮したものとして1体だけ召喚できる/, {steps: [{op: "open", n: 3}, {op: "pick", f: {kw: "転召"}, type: "spirit", n: 1, upto: true, to: "sel"}, {op: "summon", tgt: "sel", how: "召喚", free: true, skipKw: "転召"},
    {op: "delay", ev: "end_step", tgt: "sel", dur: "turn", text: "エンドステップ：この効果で召喚したスピリットをデッキの下に戻す", steps: [{op: "act", what: "deck_bottom", tgt: "sel"}]}, {op: "rest", to: "trash"}]}]],
  "BS05-070": [[/「魔界七将」と入っている(?:自分の)?スピリットが召喚された/, {steps: [{op: "turnTrig", ev: {ev: "summoned", subj: "mine", f: {nameHas: "魔界七将"}}, text: "カード名に「魔界七将」と入っている自分のスピリットが召喚された時、疲労状態のスピリットすべてを破壊する",
    steps: [{op: "sel", who: "any", type: "spirit", all: true, f: {state: "tapped"}}, {op: "act", what: "destroy", tgt: "sel"}]}]}]],
  "BS05-071": [[/【呪撃】を持つ自分のスピリットすべては、BP比べで破壊された時/, {steps: [{op: "turnRule", r: {k: "bpDieBack", tgt: "all", who: "me", f: {kw: "呪撃"}}, text: "【呪撃】を持つ自分のスピリットは、BP比べで破壊されたら疲労状態でフィールドに戻る"}]}]],
  "BS05-072": [[/コアを置く、または取り除くと疲労する/, {steps: [{op: "turnRule", r: {k: "tapOnFxCore", tgt: "all", who: "op", f: {}}, text: "相手のスピリットは、効果でコアを置かれる／取り除かれると疲労する"}]}]],
  "BS05-073": [[/コストを4にする/, {steps: [{op: "if", c: {t: "step_not_main"}, skip: 1}, {op: "turnRule", r: {k: "costSet", who: "me", v: 4, type: "spirit", f: {kw: "神速", costMin: 6}}, text: "手札の【神速】を持つコスト6以上のスピリットカードのコストは4"}]}]],
  "BS05-074": [[/シンボルが2色以上あるとき/, {steps: [{op: "if", c: {t: "sym_colors", n: 2}, skip: 2}, {op: "sel", who: "op", type: "spirit", n: 2, upto: false, chooser: "me", f: {}}, {op: "act", what: "tap", tgt: "sel"}]}]],
  "BS05-075": [[/自分のスピリット1体の、『アタック時』と指定されている効果はすべて/, {steps: [SEL1("me"), {op: "flag", tgt: "sel", k: "atkAtBlock", dur: "turn"}]}]],
  "BS05-076": [[/6枚以上破棄されない/, {steps: [{op: "turnRule", r: {k: "millCap", who: "me", v: 5, once: true}, text: "自分のデッキは、相手の効果では一度に6枚以上破棄されない"}]}]],
  "BS05-078": [[/それぞれが持つ【装甲】で指定された1色につき/, {steps: [{op: "sel", who: "me", type: "spirit", all: true, f: {kw: "装甲"}}, {op: "bp", tgt: "sel", d: 1000, each: "armorColors", dur: "turn"}]}]],
  "BS05-079": [[/3体分として数える/, {steps: [{op: "if", c: {t: "step_not_main"}, skip: 2}, SEL1("any"), {op: "flag", tgt: "sel", k: "countAs", v: 3, dur: "turn"}]}]],
  "BS05-080": [[/「歌鳥」を持つスピリットカード3枚/, {steps: [{op: "tsel", f: {fam: ["歌鳥"]}, type: "spirit", n: 3, upto: false}, {op: "act", what: "bounce", tgt: "sel"}]}]],
  "BS05-081": [[/相手のネクサスすべての効果は発揮されない/, {steps: [{op: "if", c: {t: "count", who: "me", type: "spirit", f: {fam: ["想獣"]}, min: 3}, skip: 1}, {op: "turnRule", r: {k: "silence", who: "op", type: "nexus"}, text: "相手のネクサスの効果は発揮されない"}]}]],
  "BS05-082": [[/”という効果を与える/, "”を与える"]],
  "BS05-083": [[/「造兵」を持つ自分のスピリット1体のコアすべてをボイドに置く/, {steps: [SEL1("me", "spirit", {fam: ["造兵"]}), {op: "rmcore", tgt: "sel", until: 0, to: "void", keepSoul: false}, {op: "count", what: "per", cnt: {k: "selcost"}, per: 1}, {op: "mill", n: 1, mult: true}]}]],
  "BS05-084": [[/同じコスト以下のスピリットからブロックされない/, {steps: [{op: "turnRule", r: {k: "unblockBy", tgt: "all", who: "me", f: {vanilla: true}, by: {costLeAtk: true}}, text: "効果の記述を持たない自分のスピリットは、同じコスト以下のスピリットにブロックされない"}]}]],
  "BS05-066": [[/そのカードがカード名に「巨人」と入っているスピリットカードのとき手札に加える/, {steps: [{op: "may", what: "自分のデッキの上から1枚をオープンする"}, {op: "open", n: 1}, {op: "pick", f: {nameHas: "巨人"}, type: "spirit", n: 1, upto: false, to: "hand"}, {op: "rest", to: "trash"}]}]],
  "BS05-X19": [[/コスト合計5まで相手のスピリットを好きなだけ破壊する/, {steps: [{op: "alt", c: {t: "tenshou_from", names: ["龍皇ジークフリード", "要塞皇オーディーン"]}, patch: {op: "sel", f: {costMax: 8}, sum: {k: "cost", max: 8}}},
    {op: "sel", who: "op", type: "spirit", n: 99, upto: true, chooser: "me", f: {costMax: 5}, sum: {k: "cost", max: 5}}, {op: "act", what: "destroy", tgt: "sel"}]}]],
};
// 2期の残り（2026-12-09 続き）：古い言い回しを今の構文に直す（文字列）か、部品を並べる（能力オブジェクト）。FIX に足し込む
const FIX2 = {
  "BS06-007": [[/自分のデッキを上から1枚オープンし、そのカードが系統：「地竜」を持つスピリットカードのとき手札に加える。他のカードのときはデッキの上に戻す/, {steps: [{op: "open", n: 1}, {op: "pick", f: {fam: ["地竜"]}, type: "spirit", n: 1, to: "hand", auto: true}, {op: "rest", to: "deck_top"}]}]],
  "BS06-014": [[/コアを0個にはできない/, ab => ({steps: (ab.steps || []).filter(t => t.op !== "note").map(t => t.op === "rmcore" ? Object.assign({}, t, {floor1: true}) : t)})]],
  "BS06-022": [[/自分の手札にある系統：「虚神」を持つスピリットカードすべてをコスト6にする/, "自分の手札にある系統：「虚神」を持つスピリットカードすべてのコストを6にする"]],
  "BS09-007": [[/自分のトラッシュにあるコア2個を自分のスピリット1体の上に置く/, "自分のスピリット1体を指定する。自分のトラッシュのコア2個をそれに置く"]],
  "BS09-008": [[/自分のトラッシュにあるコア2個を自分のスピリット1体の上に置く/, "自分のスピリット1体を指定する。自分のトラッシュのコア2個をそれに置く"]],
  "BS09-009": [[/BP3000以下の相手のスピリット1体と相手のネクサス2つを破壊する/, "BP3000以下の相手のスピリット1体を指定する。それを破壊する。相手のネクサス2つを指定する。それらを破壊する"]],
  "BS09-012": [[/相手のスピリット1体の上のコアを1個だけ残し、それ以外を相手のトラッシュに置く/, "相手のスピリット1体を指定する。それのコアが1個になるようにトラッシュに置く"]],
  "BS09-020": [[/ボイドからコア1個を自分の白のスピリット1体の上に置く/, "自分の白のスピリット1体を指定する。ボイドからコア1個をそれに置く"]],
  "BS09-023": [[/ボイドからコア1個ずつを、自分の白のスピリット2体の上に置く/, "自分の白のスピリット2体を指定する。ボイドからコア1個ずつをそれらに置く"]],
  "BS09-083": [[/ボイドからコア1個ずつを自分のネクサス2つの上に置く/, "自分のネクサス2つを指定する。ボイドからコア1個ずつをそれらに置く"]],
  "P018": [[/ボイドからコア1個を【暴風】を持つ自分のスピリット1体の上に置く/, "【暴風】を持つ自分のスピリット1体を指定する。ボイドからコア1個をそれに置く"]],
  "P019": [[/BP4000以下の自分か相手のスピリット1体を破壊し、1枚ドローする/, "BP4000以下の自分か相手のスピリット1体を指定する。それを破壊する。1枚ドローする"]],
  "P022": [[/自分のフィールドにネクサスがある間、このスピリットをBP\+2000する/, "自分のネクサスがあるなら、このスピリットをBP+2000する"]],
  "PX04": [[/コア1個だけしか置かれていない相手のスピリットすべてを疲労させる/, "コア1個の相手のスピリットすべてを疲労させる"]],
  "SD02-010": [[/コスト0\/1\/2\/3\/4の相手のスピリット1体ずつを破壊する/, "コスト0の相手のスピリット1体を指定する。それを破壊する。コスト1の相手のスピリット1体を指定する。それを破壊する。コスト2の相手のスピリット1体を指定する。それを破壊する。コスト3の相手のスピリット1体を指定する。それを破壊する。コスト4の相手のスピリット1体を指定する。それを破壊する"]],
  "BS09-052": [[/自分の緑のスピリットがいるなら、相手のコスト3\/4のスピリット1体ずつを破壊する/, "自分の緑のスピリットがいるなら、コスト3の相手のスピリット1体を指定する。それを破壊する。自分の緑のスピリットがいるなら、コスト4の相手のスピリット1体を指定する。それを破壊する"]],
  "BS08-079": [[/このターン中、相手のスピリット1体をLv1として扱う/, "相手のスピリット1体を指定する。このターン中、それをLv1として扱う"]],
  "BS08-054": [[/【転召】を持たないスピリットすべてを破壊する/, "【転召】を持たないお互いのスピリットすべてを破壊する"]],
  "PX05": [[/自分のトラッシュにある黄のマジックカードすべてを手札に戻す/, {steps: [{op: "tsel", f: {color: "黄"}, type: "magic", n: 99, upto: false}, {op: "act", what: "bounce", tgt: "sel"}]}]],
  "BS08-044": [[/自分のトラッシュにあるカード名に「アルカナ」と入っているスピリットカード3枚を手札に戻す/, {steps: [{op: "tsel", f: {nameHas: "アルカナ"}, type: "spirit", n: 3, upto: false}, {op: "act", what: "bounce", tgt: "sel"}]}]],
  "P021": [[/自分のトラッシュから\[大龍皇ジークムンド\]1枚を選び手札に戻す/, {steps: [{op: "tsel", f: {names: ["大龍皇ジークムンド"]}, type: null, n: 1, upto: false}, {op: "act", what: "bounce", tgt: "sel"}]}]],
  "BS08-050": [[/相手の手札が6枚以上のとき、相手は手札を3枚になるように破棄する/, {steps: [{op: "if", c: {t: "hand_ge", who: "op", n: 6}, skip: 1}, {op: "hand", who: "op", until: 3, to: "trash"}]}]],
  "BS06-005": [[/自分のフィールドから手札に戻らない/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "noOpBounce", f: {fam: ["地竜"]}, dur: "static"}]}]],
  "SD01-005": [[/自分のフィールドから手札に戻らない/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "noOpBounce", dur: "static"}]}]],
  "BS09-055": [[/【転召】を持つ自分のスピリットすべては、相手のスピリット\/ネクサス\/マジックの効果では、自分のフィールドから手札に戻らない/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "noOpBounce", f: {kw: "転召"}, dur: "static"}]}]],
  "BS06-052": [[/コスト2のスピリットとしても扱う/, {steps: [{op: "may", what: "このスピリットを疲労させて、このターン中、自分のスピリットすべてをコスト2としても扱う"}, {op: "act", what: "tap", tgt: "self", cost: true}, {op: "ifdid"}, {op: "turnRule", r: {k: "costAlso", who: "me", v: 2}, text: "自分のスピリットすべてはコスト2のスピリットとしても扱う"}]}]],
  "BS06-057": [[/「アルカナ」と入っているスピリットカード4枚までを、コストを支払わずに召喚できる/, {steps: [{op: "hsel", f: {nameHas: "アルカナ"}, type: "spirit", n: 4, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true, noTrig: true}]}]],
  "BS06-064": [[/効果の記述を持たない自分のLv1\/Lv2スピリットすべてはLv2として扱う/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "lvAsAll", v: 2, f: {vanilla: true, lvIn: [1, 2]}, dur: "static"}]}]],
  "BS06-068": [[/お互い、マジックカードのフラッシュ効果を使用できない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "both", k: "magicRule", v: {noFlash: true}, dur: "static"}]}]],
  "BS06-089": [[/お互い、トラッシュからカードを手札に加えられない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "both", k: "noTrashToHand", dur: "static"}]}],
    [/相手はマジックカードのフラッシュ効果を使用できない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "op", k: "magicRule", v: {noFlash: true}, dur: "static"}]}]],
  "BS06-070": [[/【粉砕】で破棄したカードの中にスピリットカードがあったとき/, {steps: [{op: "if", c: {t: "funsai_has", kind: "spirit"}, skip: 2}, SEL1("op", "spirit", {costMax: 3}), {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS06-074": [[/BP比べで破壊された時、または手札に戻ったとき/, {kind: "event", trig: null, ev: {ev: "destroyed_any", subj: "mine", f: {fam: ["地竜"]}, how: "BP比べで", ev2: "bounced"}, steps: [SEL1("op", "spirit", {bpMax: 3000}), {op: "act", what: "destroy", tgt: "sel"}]}], [/自分の赤のスピリットすべてに“『アタック時』系統：「地竜」を持つ自分のスピリット1体を疲労させることで/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "grant", f: {color: "赤"}, dur: "static", v: {id: 901, kind: "trigger", trig: ["attack"], lv: null, period: null, granted: true, line: "『アタック時』系統：「地竜」を持つ自分のスピリット1体を疲労させることで、このスピリットをBP+（疲労させたスピリットのBP）する",
    text: "系統：「地竜」を持つ自分のスピリット1体を疲労させることで、このスピリットをBP+（疲労させたスピリットのBP）する", steps: [{op: "may", what: "地竜のスピリット1体を疲労させて、そのBPだけこのスピリットをBP+する"}, SEL1("me", "spirit", {fam: ["地竜"], state: "up", notSelf: true}), {op: "act", what: "tap", tgt: "sel"}, {op: "ifdid"}, {op: "bp", tgt: "self", dBpOf: "sel", dur: "battle"}]}}]}]],
  "BS06-079": [[/【神速】を持つLv1の自分のスピリットすべては、バトルでBPを比べるときLv2BPを使用する/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "lv2BpBattle", f: {kw: "神速"}, dur: "static"}]}]],
  "BS09-073": [[/スピリットすべては、バトルでBPを比べるときLv2BPを使用する/, {steps: [{op: "turnRule", r: {k: "lv2BpBattle", tgt: "all", who: "both", f: {}}, text: "スピリットすべては、バトルでBPを比べるときLv2BPを使用する"}]}]],
  "BS06-099": [[/そのスピリットが持つシンボル1つにつき、BP\+2000する/, {steps: [SEL1("any"), {op: "bp", tgt: "sel", d: 2000, dur: "turn", each: "sym"}]}]],
  "BS06-096": [[/1つ下のLvコストと同じになるように/, {steps: [SEL1("op"), {op: "rmcore", tgt: "sel", lvDown: true, to: "trash"}]}]],
  "BS06-114": [[/【粉砕】の効果で相手のデッキを破棄したとき、破棄するカードを\+3枚する/, {steps: [{op: "turnRule", r: {k: "funsaiPlus", who: "me", v: 3}, text: "【粉砕】で破棄するカードを+3枚する"}]}]],
  "BS06-063": [[/BPを比べ相手のスピリットだけを破壊するたび/, {kind: "event", trig: null, ev: {ev: "bp_win", subj: "mine", f: {fam: ["造兵"]}}, steps: [{op: "addcore", from: "void", n: 1, to: "self"}]}]],
  "BS06-075": [[/その破壊されたスピリット上のコアすべてを自分のスピリット1体の上に置く/, {kind: "event", trig: null, ev: {ev: "destroyed_any", subj: "mine", f: {kw: "激突"}, how: "BP比べで"}, steps: [SEL1("me"), {op: "deadCoreMove", of: "ev", tgt: "sel"}]}],
    [/自分のターンの最初のアタックをしたとき、そのスピリットを回復させる/, {kind: "event", trig: null, ev: {ev: "attack", subj: "mine", f: {kw: "激突"}, first: true}, steps: [{op: "selev"}, {op: "act", what: "untap", tgt: "sel"}]}]],
  "BS06-076": [[/自分の手札1枚を破棄することで、回復状態で自分のフィールドに残る/, {kind: "event", trig: null, once: true, ev: {ev: "destroyed_any", subj: "mine", f: {fam: ["無魔"]}}, steps: [{op: "may", what: "手札1枚を破棄して、回復状態でフィールドに残す"}, {op: "hsel", f: {}, type: null, n: 1, upto: false}, {op: "act", what: "discard", tgt: "sel"}, {op: "ifdid"}, {op: "revive", tgt: "ev"}]}]],
  "BS06-078": [[/アタックしたスピリットは、そのスピリット上のコア1個を持ち主のトラッシュに置く/, {kind: "event", trig: null, ev: {ev: "attack", subj: "op"}, steps: [{op: "selev"}, {op: "rmcore", tgt: "sel", n: 1, to: "trash"}]}]],
  "BS06-080": [[/【暴風】の指定数1につき、ボイドからコア1個を召喚されたスピリットに置く/, {kind: "event", trig: null, ev: {ev: "summoned", subj: "mine", f: {kw: "暴風"}}, steps: [{op: "count", what: "evKwN", kw: "暴風", per: 1}, {op: "selev"}, {op: "addcore", from: "void", n: 1, to: "sel", mult: true}]}],
    [/【暴風】で疲労した相手のスピリットすべてを好きな順番でデッキの下に戻す/, {kind: "event", trig: null, ev: {ev: "bp_win", subj: "mine", f: {kw: "暴風"}}, steps: [{op: "sel", who: "op", type: "spirit", all: true, f: {marked: "bofuTapped"}}, {op: "act", what: "deck_bottom", tgt: "sel"}]}]],
  "BS06-083": [[/取り除かれたコア1個につき、ボイドからコア1個を自分のリザーブに置く/, {kind: "event", trig: null, ev: {ev: "core_removed", subj: "mine", f: {}}, steps: [{op: "count", what: "evN", per: 1}, {op: "addcore", from: "void", n: 1, to: "reserve", mult: true}]}],
    [/ブロックしている自分のスピリットすべてを、疲労状態の自分のスピリット1体につき、BP\+1000する/, {kind: "static", steps: [{op: "count", what: "field", who: "me", type: "spirit", f: {state: "tapped"}, per: 1}, {op: "bpall", f: {battle: "ブロック"}, d: 1000, mult: true}]}]],
  "BS06-085": [[/自分が「BPを\+する」マジックの効果を使用したとき/, {kind: "event", trig: null, ev: {ev: "bp_up", subj: "mine", f: {}, magic: true}, steps: [{op: "selev"}, {op: "bp", tgt: "sel", d: 2000, dur: "turn"}]}]],
  "BS06-086": [[/相手がマジックの効果を使用するとき、コストはすべてリザーブから支払われなくてはならない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "op", k: "magicRule", v: {reserveOnly: true}, dur: "static"}]}]],
  "BS06-087": [[/相手のフィールドにシンボルが1色しかない間/, {kind: "static", steps: [{op: "if", c: {t: "sym_colors", who: "op", n: 1, max: 1}, skip: 1}, {op: "flag", tgt: "all", who: "me", k: "bpDieBack", f: {color: "黄"}, dur: "static"}]}]],
  "BS06-088": [[/相手のコスト1以下のスピリットすべてを疲労状態でブロックできる/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "blockTapped", f: {fam: ["闘神"]}, af: {costMax: 1}, dur: "static"}]}],
    [/そのブロックしたスピリットと同じコストを持つ、他の相手のスピリット1体を破壊する/, {kind: "event", trig: null, ev: {ev: "blocked", subj: "mine", f: {fam: ["闘神"]}}, steps: [SEL1("op", "spirit", {costEqBlocker: true}), {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS06-090": [[/その破壊したスピリットのコストと同じ枚数破棄する/, {kind: "event", trig: null, ev: {ev: "bp_win", subj: "mine", f: {kw: "粉砕"}}, steps: [{op: "mill", n: "killCost"}]}]],
  "BS06-091": [[/相手のネクサスを破壊した時、1枚ドローする/, {steps: [{op: "sel", who: "any", type: "nexus", n: 1, upto: false, chooser: "me", f: {}}, {op: "act", what: "destroy", tgt: "sel"}, {op: "if", c: {t: "sel_op"}, skip: 1}, {op: "draw", n: 1}]}]],
  "BS06-103": [[/この効果で回復した、系統：「戦騎」を持つスピリット以外のスピリットはアタックできない/, ab => ({steps: ab.steps.filter(t => t.op !== "note").concat([{op: "flag", tgt: "sel", k: "noAttack", dur: "turn", selF: {famNot: ["戦騎"]}}])})]],
  "BS07-015": [[/【呪撃】を持つ自分のスピリット1体を破壊することで/, {steps: [{op: "may", what: "【呪撃】を持つ自分のスピリット1体を破壊して、トラッシュの虚神／神将のスピリットカードを手札に戻す"}, SEL1("me", "spirit", {kw: "呪撃"}), {op: "act", what: "destroy", tgt: "sel"}, {op: "ifdid"}, {op: "tsel", f: {fam: ["虚神", "神将"]}, type: "spirit", n: 1, upto: false}, {op: "act", what: "bounce", tgt: "sel"}]}]],
  "BS07-016": [[/そのカードが紫のスピリットカードのとき、このスピリットは回復状態で自分のフィールドに残る|それが紫のスピリットカードなら、このスピリットは回復状態で自分のフィールドに残る/, {steps: [{op: "selfmill", n: 1}, {op: "if", c: {t: "milled_f", kind: "spirit", f: {color: "紫"}}, skip: 1}, {op: "revive"}]}]],
  "BS07-021": [[/BPを比べ相手のコスト3以下のスピリットだけを破壊した時、このスピリットを回復させる/, {steps: [{op: "delay", ev: "bp_win", tgt: "self", dur: "battle", steps: [{op: "if", c: {t: "kill_f", f: {costMax: 3}}, skip: 1}, {op: "act", what: "untap", tgt: "self"}]}]}]],
  "BS07-025": [[/バトル終了時、自分の手札のコスト3以下の緑のスピリットカード1枚をコストを支払わずに召喚できる/, {steps: [{op: "delay", ev: "battle_end", tgt: "self", dur: "battle", steps: [{op: "hsel", f: {costMax: 3, color: "緑"}, type: "spirit", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true, noTrig: true}]}]}]],
  "BS07-036": [[/『ブロック時』と指定されている効果はすべて、『アタック時』に発揮される/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "me", k: "blockAsAttack", f: {fam: ["機獣", "巨獣"]}, dur: "static"}]}]],
  "BS07-042": [[/系統：「想獣」を持つ自分のスピリット1体を疲労させることで、このスピリットは回復状態で自分のフィールドに戻る/, {steps: [{op: "may", what: "想獣のスピリット1体を疲労させて、このスピリットを回復状態でフィールドに戻す"}, SEL1("me", "spirit", {fam: ["想獣"], state: "up"}), {op: "act", what: "tap", tgt: "sel"}, {op: "ifdid"}, {op: "revive"}]}]],
  "BS07-045": [[/このスピリットが最高Lvではない相手のスピリットにブロックされた時/, {kind: "event", trig: null, ev: {ev: "blocked", subj: "self", byF: {notMaxLv: true}}, steps: [{op: "act", what: "untap", tgt: "self"}]}]],
  "BS07-050": [[/自分のトラッシュにあるネクサスカード1枚をコストを支払わずに配置できる/, {kind: "event", trig: null, ev: {ev: "summoned", subj: "mine", f: {fam: ["虚神", "神将"]}}, steps: [{op: "tsel", f: {}, type: "nexus", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "配置", free: true}]}]],
  "BS07-054": [[/このスピリットが回復するたび、相手のデッキの上から4枚を破棄する/, {kind: "event", trig: null, ev: {ev: "untapped", subj: "self"}, steps: [{op: "mill", n: 4}]}]],
  "BS07-058": [[/自分のフィールドのコアをコストとして使うことで/, {steps: [{op: "tsel", f: {fam: ["夜族"], costMax: 3}, type: "spirit", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: false}]}]],
  "BS07-060": [[/系統：「剣獣」を持つ自分のスピリットすべては、BPを比べ相手のスピリットだけを破壊したとき回復する/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "bpWinUntap", f: {fam: ["剣獣"]}, dur: "static"}]}]],
  "BS07-061": [[/相手のコスト2以下のスピリットがアタックした時、系統：「機獣」を持つ自分のスピリットすべては回復する/, {kind: "event", trig: null, ev: {ev: "attack", subj: "op", f: {costMax: 2}}, steps: [{op: "sel", who: "me", type: "spirit", all: true, f: {fam: ["機獣"]}}, {op: "act", what: "untap", tgt: "sel"}]}]],
  "BS07-071": [[/このバトル中、自分のスピリットのアタックによって相手のライフを減らした時、2枚ドローする/, {steps: [{op: "sel", who: "me", type: "spirit", all: true, f: {battle: "アタック"}}, {op: "delay", ev: "life_hit", tgt: "sel", dur: "battle", steps: [{op: "draw", n: 2}]}]}]],
  "BS07-074": [[/そのスピリットがBP比べで相手のスピリットだけを破壊した時、相手のスピリット1体を疲労させる/, {steps: [SEL1("me", "spirit", {fam: ["剣獣"]}), {op: "bp", tgt: "sel", d: 2000, dur: "battle"}, {op: "delay", ev: "bp_win", tgt: "sel", dur: "battle", steps: [SEL1("op"), {op: "act", what: "tap", tgt: "sel"}]}]}]],
  "BS07-075": [[/相手のスピリット\/ネクサス\/マジックの「BPを\+する」効果は発揮されない/, {steps: [{op: "turnRule", r: {k: "noBpPlus", who: "op"}, text: "相手のスピリットの BP+ は効かない（推定：相手の効果による BP+ をすべて無しとして扱う）"}]}]],
  "BS07-077": [[/そのブロックしたスピリット上からコア1個を自分のライフに置く/, {steps: [{op: "turnTrig", ev: {ev: "block_ev", subj: "mine", f: {fam: ["空魚"]}}, text: "空魚が相手のコスト3以下のスピリットをブロックした時、そのスピリットのコア1個を自分のライフへ", steps: [{op: "if", c: {t: "attacker_f", f: {costMax: 3}}, skip: 2}, {op: "selev"}, {op: "rmcore", tgt: "sel", n: 1, to: "life"}]}]}]],
  "BS07-078": [[/そのスピリットの『ブロック時』と指定されている効果はすべて、『アタック時』に発揮される/, {steps: [SEL1("me", "spirit", {text: "『ブロック時』"}), {op: "flag", tgt: "sel", k: "blockAsAttack", dur: "turn"}]}]],
  "BS07-079": [[/このバトル中、【聖命】を持つ自分のスピリットがブロックされたとき、ボイドからコア1個を自分のライフに置く/, {steps: [{op: "turnTrig", ev: {ev: "blocked", subj: "mine", f: {kw: "聖命"}}, text: "【聖命】を持つ自分のスピリットがブロックされた時、ボイドからコア1個を自分のライフへ", steps: [{op: "addcore", from: "void", n: 1, to: "life"}]}]}]],
  "BS07-080": [[/このターン中、コスト3以下のスピリットすべては、アタック\/ブロックできない/, {steps: [{op: "turnRule", r: {k: "noAttack", tgt: "all", who: "both", f: {costMax: 3}}, text: "コスト3以下のスピリットすべてはアタックできない"}, {op: "turnRule", r: {k: "noBlock", tgt: "all", who: "both", f: {costMax: 3}}, text: "コスト3以下のスピリットすべてはブロックできない"}]}]],
  "BS07-082": [[/自分の疲労状態のネクサス1つにつきBP\+2000する/, {steps: [SEL1("me", "spirit", {kw: "強襲"}), {op: "count", what: "field", who: "me", type: "nexus", f: {state: "tapped"}, per: 1}, {op: "bp", tgt: "sel", d: 2000, dur: "turn", mult: true}]}]],
  "BS07-083": [[/系統：「勇傑」を持つ自分のスピリットでアタックしているとき、相手はフラッシュのタイミングで手札の効果を使用できない/, {steps: [{op: "if", c: {t: "count", who: "me", type: "spirit", f: {fam: ["勇傑"], battle: "アタック"}, min: 1}, skip: 1}, {op: "noflash", what: "hand"},
    {op: "turnTrig", ev: {ev: "attack", subj: "mine", f: {fam: ["勇傑"]}}, text: "勇傑でアタックしているとき、相手はフラッシュで手札を使えない", steps: [{op: "noflash", what: "hand"}]}]}]],
  "BS07-X28": [[/その破壊した相手のスピリットのコストと同じ枚数破棄する/, {steps: [SEL1("op", "spirit", {costMax: 4}), {op: "act", what: "destroy", tgt: "sel"}, {op: "ifdid"}, {op: "mill", n: "selCost"}]}]],
  "BS08-002": [[/『召喚時』効果を持つBP3000以下の相手のスピリット1体を破壊する/, {trig: ["attack"], text: "『召喚時』効果を持つBP3000以下の相手のスピリット1体を破壊する", steps: [SEL1("op", "spirit", {bpMax: 3000, text: "『召喚時』"}), {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS08-007": [[/『召喚時』効果を持つBP5000以下の相手のスピリットすべてを破壊する/, {trig: ["summon"], text: "『召喚時』効果を持つBP5000以下の相手のスピリットすべてを破壊する", steps: [{op: "sel", who: "op", type: "spirit", all: true, f: {bpMax: 5000, text: "『召喚時』"}}, {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS08-003": [[/ドローステップ以外で相手がドローしたとき、BP4000以下の相手のスピリット1体を破壊する/, {kind: "event", trig: null, ev: {ev: "drew", subj: "opp", notDrawStep: true}, steps: [SEL1("op", "spirit", {bpMax: 4000}), {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS08-061": [[/ドローステップ以外で相手がドローしたとき、1枚ドローできる/, {kind: "event", trig: null, ev: {ev: "drew", subj: "opp", notDrawStep: true}, steps: [{op: "may", what: "1枚ドローする"}, {op: "draw", n: 1}]}],
    [/コスト4以下のスピリットすべての『召喚時』効果は発揮されない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "both", k: "noSummonTrig", f: {costMax: 4}, dur: "static"}]}]],
  "BS08-047": [[/お互い、ドローステップ以外でドローできない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "both", k: "noExtraDraw", dur: "static"}]}]],
  "BS08-008": [[/系統：「星竜」を持つ自分のスピリットすべてをBP\+3000し、さらに【激突】を与える/, {kind: "static", steps: [{op: "bpall", f: {fam: ["星竜"]}, d: 3000}, {op: "flag", tgt: "all", who: "me", k: "forceBlock", f: {fam: ["星竜"]}, kws: ["激突"], dur: "static"}]}]],
  "BS08-013": [[/自分のトラッシュにあるカード名に「勇者」と入っているスピリットカード1枚を召喚できる/, {steps: [{op: "tsel", f: {nameHas: "勇者"}, type: "spirit", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: false}]}]],
  "BS08-014": [[/系統：「虚神」を持つスピリットカードが出るまで破棄できる/, {steps: [{op: "may", what: "系統：「虚神」のスピリットカードが出るまでデッキを破棄する（上限6枚）"}, {op: "selfmillUntil", type: "spirit", f: {fam: ["虚神"]}, max: 6}, {op: "ifdid"}, {op: "act", what: "bounce", tgt: "sel"}]}]],
  "BS08-015": [[/【転召】を持たない相手のスピリットすべての上のコア1個ずつを、相手のリザーブに置く/, {kind: "event", trig: null, ev: {ev: "attack", subj: "mine", f: {fam: ["龍帝"]}}, steps: [{op: "sel", who: "op", type: "spirit", all: true, f: {kwNot: "転召"}}, {op: "rmcore", tgt: "sel", n: 1, to: "reserve"}]}]],
  "BS08-023": [[/自分のスピリットすべてが持つ【暴風】の指定体数を\+1する/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "me", k: "bofuPlus", v: 1, dur: "static"}]}]],
  "BS09-060": [[/【暴風】の効果で相手が疲労させるスピリットを自分で指定する/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "me", k: "bofuChooseMe", dur: "static"}]}]],
  "BS07-073": [[/【暴風】の効果で相手が疲労させるスピリットを自分で指定する/, {steps: [{op: "turnRule", r: {k: "bofuChooseMe", who: "me"}, text: "【暴風】で疲労させるスピリットを自分で指定する"}]}]],
  "BS06-101": [[/【暴風】の効果で相手がスピリットを疲労させるたび/, {steps: [{op: "turnRule", r: {k: "bofuCore", who: "me"}, text: "【暴風】で相手のスピリットを疲労させるたび、1体につきボイドからコア1個を自分のスピリットへ"}]}]],
  "BS08-074": [[/【暴風】の指定体数1につき、BP\+2000する/, {steps: [{op: "sel", who: "me", type: "spirit", all: true, f: {kw: "暴風"}}, {op: "bp", tgt: "sel", d: 2000, dur: "turn", each: "bofuN"}]}]],
  "BS08-009": [[/系統：「竜人」を持つスピリットで【転召】したとき/, ab => ({steps: ab.steps.filter(t => t.op !== "note").concat([{op: "if", c: {t: "tenshou_from", f: {fam: ["竜人"]}}, skip: 2}, {op: "hsel", who: "op", f: {}, type: "spirit", n: 1, upto: false, reveal: true}, {op: "act", what: "discard", tgt: "sel"}])})]],
  "BS08-016": [[/系統：「冥主」を持つスピリットで【転召】したとき、ドローするカードを3枚にする/, {steps: [{op: "if", c: {t: "tenshou_from", f: {fam: ["冥主"]}}, skip: 2}, {op: "draw", n: 3}, {op: "jump", n: 1}, {op: "draw", n: 1}]}]],
  "BS08-025": [[/「アントマン」と入っているスピリットで【転召】したとき、置くコアを4個にする/, {steps: [{op: "if", c: {t: "tenshou_from", f: {nameHas: "アントマン"}}, skip: 2}, {op: "addcore", from: "void", n: 4, to: "reserve"}, {op: "jump", n: 1}, {op: "addcore", from: "void", n: 2, to: "reserve"}]}]],
  "BS08-X30": [[/相手のスピリットすべての上のコア2個ずつを相手のリザーブに置く/, {steps: [{op: "sel", who: "op", type: "spirit", all: true, f: {}}, {op: "rmcore", tgt: "sel", n: 2, to: "reserve"}, {op: "if", c: {t: "tenshou_from", names: ["魔界七将デストロード", "魔界七将ベルゼビート"]}, skip: 1}, {op: "hand", who: "op", n: 4, to: "trash"}]}]],
  "BS08-040": [[/このスピリットが【転召】の対象になったとき、ボイドからコア1個を自分のライフに置く/, {kind: "event", trig: null, ev: {ev: "tenshou_target", subj: "self"}, steps: [{op: "addcore", from: "void", n: 1, to: "life"}]}]],
  "BS08-049": [[/このスピリットが【転召】の対象になったとき、自分のネクサス1つを指定する/, {kind: "event", trig: null, ev: {ev: "tenshou_target", subj: "self"}, steps: [SEL1("me", "nexus"), {op: "addcore", from: "void", n: 3, to: "sel"}]}]],
  "SD02-018": [[/このスピリットが【転召】の対象になったとき/, {kind: "event", trig: null, ev: {ev: "tenshou_target", subj: "self"}, steps: [{op: "sel", who: "op", type: "spirit", n: 2, upto: false, chooser: "me", f: {kwNot: "転召", bpMax: 4000}}, {op: "act", what: "destroy", tgt: "sel"}]}]],
  "SD02-019": [[/このスピリットが【転召】の対象になったとき/, {kind: "event", trig: null, ev: {ev: "tenshou_target", subj: "self"}, steps: [SEL1("op", "spirit", {kwNot: "転召"}), {op: "rmcore", tgt: "sel", n: 2, to: "trash"}]}]],
  "SD02-020": [[/このスピリットが【転召】の対象になったとき/, {kind: "event", trig: null, ev: {ev: "tenshou_target", subj: "self"}, steps: [{op: "addcore", from: "void", n: 2, to: "reserve"}]}]],
  "SD02-021": [[/このスピリットが【転召】の対象になったとき/, {kind: "event", trig: null, ev: {ev: "tenshou_target", subj: "self"}, steps: [SEL1("op", "spirit", {kwNot: "転召", bpMax: 5000}), {op: "act", what: "deck_top", tgt: "sel"}]}]],
  "BS08-029": [[/【転召】を持たない相手のスピリットすべてを疲労状態でブロックできる/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "blockTapped", af: {kwNot: "転召"}, dur: "static"}]}]],
  "BS08-036": [[/このスピリットは相手のスピリットすべてを疲労状態でブロックできる/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "blockTapped", dur: "static"}]}],
    [/相手のライフのコア1個を相手のトラッシュに置く/, {steps: [{op: "delay", ev: "bp_win", tgt: "self", dur: "battle", steps: [{op: "life", n: 1, to: "trash"}]}]}]],
  "SD02-007": [[/相手のコスト3以下のスピリットすべてを疲労状態でブロックできる/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "blockTapped", af: {costMax: 3}, dur: "static"}]}]],
  "BS08-077": [[/相手のスピリットすべてを疲労状態でブロックできる/, {steps: [{op: "turnRule", r: {k: "blockTapped", tgt: "all", who: "me", f: {fam: ["機獣", "武装"]}}, text: "機獣／武装のスピリットは疲労状態でブロックできる"}]}]],
  "BS08-030": [[/このスピリットを疲労させることで、このターン中、系統：「武装」を持つ自分のスピリット1体をBP\+（このスピリットのBP）する/, {steps: [{op: "act", what: "tap", tgt: "self", cost: true}, {op: "ifdid"}, {op: "selSrc"}, {op: "selSave"}, SEL1("me", "spirit", {fam: ["武装"]}), {op: "bp", tgt: "sel", dBpOf: "sel0", dur: "turn"}]}]],
  "BS06-X24": [[/系統：「武装」を持つ自分のスピリット1体を疲労させることで、このスピリットをBP\+（疲労させたスピリットのBP）する/, {steps: [{op: "may", what: "武装のスピリット1体を疲労させて、そのBPだけこのスピリットをBP+する"}, SEL1("me", "spirit", {fam: ["武装"], state: "up", notSelf: true}), {op: "act", what: "tap", tgt: "sel"}, {op: "ifdid"}, {op: "bp", tgt: "self", dBpOf: "sel", dur: "battle"}]}],
    [/相手のフィールドにあるシンボルの色の相手のスピリット\/ネクサス\/マジックの効果を受けない/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "armor", v: "$opSym", kws: ["装甲"], dur: "static"}]}]],
  "BS08-038": [[/手札にあるこのスピリットカードは、自分のライフが減った時、コストを支払わずに召喚できる/, {kind: "event", zone: "hand", trig: null, ev: {ev: "life_lost", subj: "me"}, steps: [{op: "may", what: "手札のこのカードをコストを支払わずに召喚する"}, {op: "selSrc"}, {op: "summon", tgt: "sel", how: "召喚", free: true}]}]],
  "BS09-035": [[/手札にあるこのスピリットカードは、相手のスピリットによって自分のライフが減った時、自分のライフが3以下なら/, {kind: "event", zone: "hand", trig: null, ev: {ev: "life_lost", subj: "me"}, steps: [{op: "if", c: {t: "life_le", n: 3}, skip: 3}, {op: "may", what: "手札のこのカードをコストを支払わずに召喚する"}, {op: "selSrc"}, {op: "summon", tgt: "sel", how: "召喚", free: true}]}]],
  "BS08-039": [[/自分のスピリットの体数が相手のスピリットより少ない間/, {kind: "static", steps: [{op: "if", c: {t: "fewer_sp"}, skip: 1}, {op: "flag", tgt: "all", who: "me", k: "lvAsAll", v: "max", f: {fam: ["想獣"]}, dur: "static"}]}]],
  "BS08-045": [[/「ペンタン」と入っている自分のスピリット1体をデッキの上に戻すことで、このスピリットを回復させる/, {steps: [{op: "may", what: "ペンタンのスピリット1体をデッキの上に戻して、このスピリットを回復させる"}, SEL1("me", "spirit", {nameHas: "ペンタン", notSelf: true}), {op: "act", what: "deck_top", tgt: "sel"}, {op: "ifdid"}, {op: "act", what: "untap", tgt: "self"}]}]],
  "BS08-048": [[/相手の手札が5枚以上のとき、自分のスピリットすべてをBP\+3000する/, {kind: "static", steps: [{op: "if", c: {t: "hand_ge", who: "op", n: 5}, skip: 1}, {op: "bpall", f: {}, d: 3000}]}]],
  "BS08-051": [[/自分のネクサス1つにつき1枚オープンできる/, {steps: [{op: "count", what: "field", who: "me", type: "nexus", f: {}, per: 1}, {op: "open", n: 1, mult: true}, {op: "pick", f: {fam: ["虚神", "神将"]}, type: "spirit", n: 1, upto: false, to: "hand"}, {op: "rest"}]}]],
  "BS08-052": [[/コスト合計4まで、相手のスピリットを好きなだけ破壊できる/, {kind: "event", trig: null, ev: {ev: "attack", subj: "mine", f: {fam: ["龍帝"]}}, steps: [{op: "sel", who: "op", type: "spirit", n: 99, upto: true, chooser: "me", f: {}, sum: {k: "cost", max: 4}}, {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS08-053": [[/\[猿人モンゴクウ\]\[豚人チョウハッカイ\]\[鮫人サンゴジョー\]1枚ずつを手札に戻す/, {steps: [{op: "tsel", f: {names: ["猿人モンゴクウ"]}, type: null, n: 1, upto: false}, {op: "act", what: "bounce", tgt: "sel"}, {op: "tsel", f: {names: ["豚人チョウハッカイ"]}, type: null, n: 1, upto: false}, {op: "act", what: "bounce", tgt: "sel"}, {op: "tsel", f: {names: ["鮫人サンゴジョー"]}, type: null, n: 1, upto: false}, {op: "act", what: "bounce", tgt: "sel"}]}],
    [/相手は、コスト4以下のスピリットはターンに1体しか召喚できない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "op", k: "summonTurnCap", v: 1, f: {costMax: 4}, dur: "static"}]}]],
  "BS08-055": [[/BP5000以下の相手のスピリットのアタックによって自分のライフが減らされたとき、そのスピリットを破壊する/, {kind: "event", trig: null, ev: {ev: "life_hit", subj: "op", f: {bpMax: 5000}}, steps: [{op: "selev"}, {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS08-078": [[/【転召】を持たない相手のスピリットのアタックによって自分のライフが減らされたとき、そのスピリットを破壊する/, {steps: [{op: "turnTrig", ev: {ev: "life_hit", subj: "op", f: {kwNot: "転召"}}, text: "【転召】を持たない相手のスピリットのアタックでライフが減ったとき、そのスピリットを破壊する", steps: [{op: "selev"}, {op: "act", what: "destroy", tgt: "sel"}]}]}]],
  "BS08-058": [[/そのコアはリザーブではなくボイドに置かれる/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "lifeToVoid", f: {fam: ["冥主"]}, dur: "static"}]}]],
  "BS08-057": [[/コア1個のスピリットはアタックできない/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "any", k: "noAttack", f: {cores: 1}, dur: "static"}]}]],
  "BS08-059": [[/スピリットすべての上のコアの数はLv1コストより少なくならない/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "any", k: "coreFloorLv1", f: {}, dur: "static"}]}],
    [/自分の手札にある【転召】を持つスピリットカード1枚を、【転召】させずに召喚できる/, {kind: "event", trig: null, ev: {ev: "life_lost", subj: "me"}, steps: [{op: "hsel", f: {kw: "転召"}, type: "spirit", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: false, skipKw: "転召", noTrig: true}]}]],
  "BS09-059": [[/自分のスピリットすべての上のコアの数はLv1コストより少なくならない/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "coreFloorLv1", f: {}, dur: "static"}]}]],
  "BS08-060": [[/BP6000以下の相手のスピリットがアタックした時、ボイドからコア1個を/, {kind: "event", trig: null, ev: {ev: "attack", subj: "op", f: {bpMax: 6000}}, steps: [SEL1("me", "spirit", {fam: ["殻虫", "殻人"]}), {op: "addcore", from: "void", n: 1, to: "sel"}]}]],
  "BS08-065": [[/相手のコスト3以下のスピリットがアタックした時、ボイドからコア1個を/, {kind: "event", trig: null, ev: {ev: "attack", subj: "op", f: {costMax: 3}}, steps: [SEL1("me", "spirit", {fam: ["獣頭"]}), {op: "addcore", from: "void", n: 1, to: "sel"}]}],
    [/系統：「獣頭」を持つ自分のスピリットすべてを、そのスピリットが持つ最高L/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "lvAsAll", v: "max", f: {fam: ["獣頭"]}, dur: "static"}]}]],
  "BS08-062": [[/お互い、コスト3以下のスピリットカードを召喚するとき、軽減シンボルによるコストの軽減はできなくなる/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "both", k: "noRed", type: "spirit", f: {costMax: 3}, dur: "static"}]}]],
  "BS08-075": [[/疲労状態の自分のスピリット1体につき、BP\+2000する/, {steps: [{op: "sel", who: "me", type: "spirit", all: true, f: {nameIn: ["ダーク", "ブラック"]}}, {op: "count", what: "field", who: "me", type: "spirit", f: {state: "tapped"}, per: 1}, {op: "bp", tgt: "sel", d: 2000, dur: "turn", mult: true}]}]],
  "BS08-076": [[/相手のコスト3以下のスピリットすべては、可能ならば必ずアタックする/, {steps: [{op: "turnRule", r: {k: "mustAttack", tgt: "all", who: "op", f: {costMax: 3}}, text: "相手のコスト3以下のスピリットすべては、可能ならアタックする"}]}]],
  "BS08-082": [[/このターン中、自分のスピリット1体をコスト\+3する/, {steps: [SEL1("me"), {op: "flag", tgt: "sel", k: "costPlus", v: 3, dur: "turn"}]}]],
  "BS08-083": [[/【粉砕】を持つ自分のスピリットがアタックした時、相手のコスト3以下のスピリット1体を破壊できる/, {steps: [{op: "turnTrig", ev: {ev: "attack", subj: "mine", f: {kw: "粉砕"}}, text: "【粉砕】を持つ自分のスピリットがアタックした時、相手のコスト3以下のスピリット1体を破壊できる", steps: [{op: "sel", who: "op", type: "spirit", n: 1, upto: true, chooser: "me", f: {costMax: 3}}, {op: "act", what: "destroy", tgt: "sel"}]}]}]],
  "SD01-023": [[/\[Lv2-Ｌｖ3\]/, "[Lv2-3]"]],
  "BS09-003": [[/軽減シンボルを2色以上持つ自分のスピリットすべてをBP\+2000する/, {kind: "static", steps: [{op: "bpall", f: {redColorsMin: 2}, d: 2000}]}]],
  "BS09-032": [[/軽減シンボルを2色以上持つ自分のスピリットすべてをBP\+2000する/, {kind: "static", steps: [{op: "bpall", f: {redColorsMin: 2}, d: 2000}]}]],
  "BS09-051": [[/自分のネクサスすべてをLv2として扱う/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "me", k: "nexusLvAs", v: 2, dur: "static"}]}]],
  "BS09-045": [[/自分のスピリットをブロックした相手のスピリットすべてはLv1として扱う/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "op", k: "lvAsBlocker", v: 1, f: {}, dur: "static"}]}]],
  "SD02-005": [[/【光芒】を持つ自分のスピリットをブロックした相手のスピリットすべてはLv1として扱う/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "op", k: "lvAsBlocker", v: 1, f: {kw: "光芒"}, dur: "static"}]}]],
  "BS09-071": [[/【不死】を持つ自分のスピリットが召喚された時、2枚ドローする/, {steps: [{op: "turnTrig", ev: {ev: "summoned", subj: "mine", f: {kw: "不死"}}, text: "【不死】を持つ自分のスピリットが召喚された時、2枚ドローする", steps: [{op: "draw", n: 2}]}]}]],
  "BS09-X39": [[/自分か相手がマジックの効果を使用したとき、このスピリットを回復させる/, {kind: "event", trig: null, ev: {ev: "magic", subj: "anyMagic"}, steps: [{op: "act", what: "untap", tgt: "self"}]}]],
  "BS08-X33": [[/マジックの効果が使用されたとき、1枚ドローする/, {kind: "event", trig: null, period: "お互いのアタックステップ", ev: {ev: "magic", subj: "anyMagic"}, steps: [{op: "draw", n: 1}]}],
    [/自分の手札を好きなだけ破棄する。その破棄したカード1枚につき、1枚ドローする/, {steps: [{op: "hsel", f: {}, type: null, n: 99, upto: true}, {op: "act", what: "discard", tgt: "sel"}, {op: "count", what: "sel", per: 1}, {op: "draw", n: 1, mult: true}]}],
    [/自分のトラッシュにある黄のマジックカード1枚を、手札にあるときと同様に使用できる/, {steps: [{op: "tsel", f: {color: "黄"}, type: "magic", n: 1, upto: true}, {op: "usemagic", timing: "flash"}]}]],
  "BS09-058": [[/相手がマジックの効果を使用したとき、相手のスピリット1体を指定する。それのコア1個をリザーブに置く/, {kind: "event", trig: null, ev: {ev: "magic", subj: "opMagic"}, steps: [SEL1("op"), {op: "rmcore", tgt: "sel", n: 1, to: "reserve", keepSoul: false}]}]],
  "BS09-050": [[/自分のネクサスが配置されたとき、ボイドからコア1個をこのスピリットに置く/, {kind: "event", trig: null, ev: {ev: "placed", subj: "mine", f: {orNexus: true}}, steps: [{op: "addcore", from: "void", n: 1, to: "self"}]}]],
  "P026": [[/このスピリットがブロックした系統：「空牙」を持つ相手のスピリット1体を手札に戻す/, {steps: [SEL1("op", "spirit", {battle: "アタック", fam: ["空牙"]}), {op: "act", what: "bounce", tgt: "sel"}]}]],
  "SD02-002": [[/アタックしている相手のスピリットと同じコストのスピリットすべてを疲労させる/, {steps: [{op: "sel", who: "any", type: "spirit", all: true, f: {costEqAttacker: true}}, {op: "act", what: "tap", tgt: "sel"}]}]],
  "BS09-084": [[/自分のデッキを上から1枚破棄する。破棄されたカードと同じコストの相手のスピリットすべてを破壊する/, {steps: [{op: "selfmill", n: 1}, {op: "sel", who: "op", type: "spirit", all: true, f: {costEqMilled: true}}, {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS08-X31": [[/相手のライフを減らしたとき、このスピリットのコア2個をボイドに置くことで、このスピリットを回復させる/, {steps: [{op: "delay", ev: "life_hit", tgt: "self", dur: "battle", steps: [{op: "may", what: "このスピリットのコア2個をボイドに置いて回復させる"}, {op: "rmcore", tgt: "self", n: 2, to: "void", keepSoul: false}, {op: "act", what: "untap", tgt: "self"}]}]}]],
  "BS08-063": [[/系統：「四道」を持つ自分のスピリットすべては、BPを比べBP7000以下の相手のスピリットに破壊された時、回復状態で自分のフィールドに戻る/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "bpDieBack", f: {fam: ["四道"]}, byBpMax: 7000, up: true, dur: "static"}]}]],
  "BS09-036": [[/コスト4以下のスピリットのアタックでは、お互いのライフは減らない/, "コスト4以下のスピリットのアタックでは、お互いのライフは減らされない"]],
  "SD01-024": [[/BP4000以下の相手のスピリットをブロックした時、このスピリットを回復させる/, {steps: [{op: "if", c: {t: "attacker_f", f: {bpMax: 4000}}, skip: 1}, {op: "act", what: "untap", tgt: "self"}]}]],
  "SD01-029": [[/相手の緑のスピリットがアタックかブロックした時、相手のスピリット1体を疲労させる/, {kind: "event", trig: null, ev: {ev: "attack", ev2: "block_ev", subj: "op", f: {color: "緑"}}, steps: [SEL1("op"), {op: "act", what: "tap", tgt: "sel"}]}]],
  "SD01-031": [[/相手の紫のスピリットすべての『召喚時』と『破壊時』効果は発揮されない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "op", k: "noSummonTrig", f: {color: "紫"}, dur: "static"}, {op: "flag", tgt: "rule", who: "op", k: "noDestroyTrig", f: {color: "紫"}, dur: "static"}]}]],
  "SD02-004": [[/自分のスピリットが相手のコスト4以下のスピリットにブロックされたとき、【転召】を持つ自分のスピリット1体を回復させる/, {kind: "event", trig: null, ev: {ev: "blocked", subj: "mine", f: {}, byF: {costMax: 4}}, steps: [SEL1("me", "spirit", {kw: "転召"}), {op: "act", what: "untap", tgt: "sel"}]}]],
  "BS09-016": [[/お互い、フィールドの【転召】を持たないスピリット1体を選び、破壊する/, {steps: [SEL1("me", "spirit", {kwNot: "転召"}), {op: "act", what: "destroy", tgt: "sel"}, {op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "op", f: {kwNot: "転召"}}, {op: "act", what: "destroy", tgt: "sel"}]}]],
  "P024": [[/自分の【聖命】を持つスピリットがいるなら、このスピリットは疲労状態で自分のフィールドに戻る/, {steps: [{op: "if", c: {t: "count", who: "me", type: "spirit", f: {kw: "聖命"}, min: 1}, skip: 1}, {op: "revive", mode: "all", tapped: true}]}]],
  "BS09-061": [[/系統：「巨獣」\/「戯狩」を持つスピリットが相手のスピリットをブロックした時、ボイドからコア1個をそのスピリット上に置く/, {kind: "event", trig: null, ev: {ev: "block_ev", subj: "mine", f: {fam: ["巨獣", "戯狩"]}}, steps: [{op: "selev"}, {op: "addcore", from: "void", n: 1, to: "sel"}]}]],
  "BS06-095": [[/アタックした自分の紫のスピリットが、BPを比べ相手のスピリットに破壊されるたび、2枚ドローする/, {steps: [{op: "turnTrig", ev: {ev: "destroyed_any", subj: "mine", f: {color: "紫"}, how: "BP比べで"}, text: "アタックした自分の紫のスピリットがBP比べで破壊された時、2枚ドローする", steps: [{op: "draw", n: 2}]}]}]],
  "SD01-039": [[/ブロックされなかった相手のスピリットのアタックでは、自分のライフは2以上減らされない/, {steps: [{op: "lifeguard", max: 1}]}]],
  "PX01": [[/この効果で破壊されたスピリット1体につき1枚、自分はデッキからドローする/, {steps: [{op: "sel", who: "any", type: "spirit", all: true, f: {bpMax: 3000}}, {op: "act", what: "destroy", tgt: "sel"}, {op: "count", what: "selGone", per: 1}, {op: "draw", n: 1, mult: true}]}]],
  "PX06": [[/この効果で破壊されたスピリット1体につき、相手のデッキの上から2枚を破棄する/, {steps: [{op: "sel", who: "any", type: "spirit", all: true, f: {costMax: 3}}, {op: "act", what: "destroy", tgt: "sel"}, {op: "count", what: "selGone", per: 1}, {op: "mill", n: 2, mult: true}]}]],
  "SD01-013": [[/コアを0個にはできない/, ab => ({steps: (ab.steps || []).filter(t => t.op !== "note").map(t => t.op === "rmcore" ? Object.assign({}, t, {floor1: true}) : t)})]],
  "BS09-018": [[/相手のスピリット上のコアを、このスピリットのLvと同じ個数、相手のリザーブに置く/, {steps: [{op: "count", what: "selfLv", per: 1}, {op: "coreTake", who: "op", from: ["field"], pick: "few", n: 1, mult: true, to: "reserve", keepSoul: false}]}]],
  "SD01-027": [[/【激突】を持つ自分のスピリットがBP比べで相手のスピリットだけを破壊した時、1枚ドローする/, {kind: "event", trig: null, ev: {ev: "bp_win", subj: "mine", f: {kwIn: ["覚醒", "激突"]}}, steps: [{op: "draw", n: 1}]}]],
  "SD01-030": [[/得られるコアを\+1個する/, "ボイドからコア1個を自分のリザーブに置く"]],
  "BS09-005": [[/^残りはデッキの下に戻す。?$/, {kind: "keyword", steps: null}]],
};
for (const [k, v] of Object.entries(FIX2)) FIX[k] = (FIX[k] || []).concat(v);
// 2期の残り（2026-12-09 続き）。FIX2 と同じ形。キーの重複は確かめる（同じキーは後が前を上書きする）
const FIX3 = {
  // PX09 鳥獣烈神ガルード Lv2：相手のスピリットが疲労するたび（暴風・ブロックで疲労した1体ごとに）3枚破棄（Q18436：ブロックで1体＋暴風で5体＝計6体×3枚＝18枚）
  "PX09": [[/相手のスピリットが疲労した時、そのスピリット1体につき、相手のデッキの上から3枚を破棄する/, {kind: "event", period: "自分のアタックステップ", trig: null, ev: {ev: "tapped", subj: "op"}, text: "相手のスピリットが疲労した時、そのスピリット1体につき、相手のデッキの上から3枚を破棄する", steps: [{op: "mill", n: 3}]}]],
  "BS06-060": [[/このスピリットが疲労状態の間、相手のスピリットすべては、召喚されたとき疲労する/, {kind: "event", trig: null, pre: {t: "self_state", up: false}, ev: {ev: "summoned", subj: "op"}, text: "このスピリットが疲労状態の間、召喚された相手のスピリットは疲労する", steps: [{op: "selev"}, {op: "act", what: "tap", tgt: "sel"}]}]],
  "BS08-022": [[/相手がドローしたカード1枚につき、系統：「剣獣」を持つ自分のスピリット1体を回復させる/, {kind: "event", trig: null, ev: {ev: "drew", subj: "opp"}, text: "相手がドローしたカード1枚につき、系統：「剣獣」を持つ自分のスピリット1体を回復させる", steps: [{op: "count", what: "evN", per: 1}, {op: "sel", who: "me", type: "spirit", n: 1, upto: false, chooser: "me", f: {fam: ["剣獣"], state: "tapped"}, mult: true}, {op: "act", what: "untap", tgt: "sel"}]}]],
  "BS09-055": [[/【転召】を持つスピリットカード1枚を破棄することで、ドローの枚数を\+1枚する/, {kind: "trigger", trig: ["draw_self"], text: "手札の【転召】を持つスピリットカード1枚を破棄して、1枚多くドローする", steps: [{op: "may", what: "手札の【転召】を持つスピリットカード1枚を破棄して、1枚多くドローする"}, {op: "hsel", f: {kw: "転召"}, type: "spirit", n: 1, upto: false}, {op: "act", what: "discard", tgt: "sel"}, {op: "ifdid"}, {op: "draw", n: 1}]}]],
  "BS09-066": [[/ネクサスカード1枚を破棄することで、ドローの枚数を\+1枚する/, {kind: "trigger", trig: ["draw_self"], text: "手札のネクサスカード1枚を破棄して、1枚多くドローする", steps: [{op: "may", what: "手札のネクサスカード1枚を破棄して、1枚多くドローする"}, {op: "hsel", f: {}, type: "nexus", n: 1, upto: false}, {op: "act", what: "discard", tgt: "sel"}, {op: "ifdid"}, {op: "draw", n: 1}]}],
    [/ただし、『召喚時』効果は発揮されない/, ab => ({steps: ab.steps.filter(t => t.op !== "note").map(t => t.op === "summon" ? Object.assign({}, t, {noTrig: true}) : t)})]],
  "BS09-058": [[/自分の手札1枚を自分のデッキの上に戻すことができる/, {steps: [{op: "if", c: {t: "deck_ge", who: "op", n: 1}, skip: 3}, {op: "hsel", f: {}, type: null, n: 1, upto: true}, {op: "act", what: "deck_top", tgt: "sel"}, {op: "jump", n: 0}]}]],
  "BS09-X36": [[/コスト4\/5の自分のスピリットが破壊されたとき/, "自分のコスト4/5のスピリットが破壊されたとき"]],
  "BS09-017": [[/【不死：コスト3\/4\/5\/6】『お互いのアタックステップ』\n*トラッシュにある/, "【不死：コスト3/4/5/6】『お互いのアタックステップ』トラッシュにある"],
    [/相手のスピリットすべてのLvコストを\+1する/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "op", k: "lvCostPlus", v: 1, f: {}, dur: "static"}]}]],
  "BS09-025": [[/相手のスピリットの効果で手札から破棄されたとき、コストを支払わずに召喚できる/, {kind: "event", zone: "trash", trig: null, lv: null, ev: {ev: "hand_discarded", subj: "self", byOp: true, srcKinds: ["spirit"]}, text: "相手のスピリットの効果で手札から破棄されたとき、コストを支払わずに召喚できる", steps: [{op: "may", what: "破棄されたこのカードをコストを支払わずに召喚する"}, {op: "selSrc"}, {op: "summon", tgt: "sel", how: "召喚", free: true}]}]],
  "BS09-047": [[/スピリットすべては、ネクサス\/マジックの効果で回復しない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "both", k: "noFxUntap", kinds: ["nexus", "magic"], dur: "static"}]}]],
  "BS09-060": [[/そのスピリットと同じコストの相手のスピリット1体を疲労させる/, {steps: [SEL1("op", "spirit", {costEqEv: true}), {op: "act", what: "tap", tgt: "sel"}]}]],
  "BS09-063": [[/そのスピリット上のコア1個をトラッシュに置くことで、疲労状態で自分のフィールドに戻る/, {steps: [{op: "may", what: "そのスピリットのコア1個をトラッシュに置いて、疲労状態でフィールドに戻す"}, {op: "revive", tgt: "ev", mode: "trash1", tapped: true}]}],
    [/相手のネクサスすべては疲労させることができない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "op", k: "nexusNoTap", dur: "static"}]}]],
  "BS09-064": [[/【聖命】の効果で自分のライフにコアが置かれたとき/, {kind: "event", trig: null, ev: {ev: "life_up", subj: "me", kw: "聖命"}, text: "【聖命】でライフにコアが置かれたとき、デッキの上から2枚をオープンし、マジックカード1枚を手札に加える", steps: [{op: "may", what: "デッキの上から2枚をオープンする"}, {op: "open", n: 2}, {op: "pick", type: "magic", f: {}, n: 1, to: "hand"}, {op: "rest", to: "deck_bottom"}]}]],
  "BS09-065": [[/自分のトラッシュにある緑\/青のネクサスカード1枚を配置できる/, {steps: [{op: "tsel", f: {colorIn: ["緑", "青"]}, type: "nexus", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "配置", free: false}]}]],
  "BS09-013": [[/自分のスピリットが【不死】の効果で召喚された時/, {kind: "event", trig: null, ev: {ev: "summoned", subj: "mine", f: {via: "fushi"}}, text: "自分のスピリットが【不死】で召喚された時、相手のスピリットのコア1個をリザーブに置く", steps: [SEL1("op"), {op: "rmcore", tgt: "sel", n: 1, to: "reserve"}]}]],
  "BS07-058": [[/ドローしないことで/, {steps: [{op: "may", what: "ドローしないかわりに、トラッシュの夜族のスピリットカード1枚を手札に戻す"}, {op: "undraw"}, {op: "ifdid"}, {op: "tsel", f: {fam: ["夜族"]}, type: "spirit", n: 1, upto: false}, {op: "act", what: "bounce", tgt: "sel"}]}]],
  "BS06-035": [[/\[フラッシュ\]【神速】手札にあるこのスピリットカードは、召喚コストの支払いと上に置くコアをリザーブから使用することで召喚できる。?/, "[フラッシュ]『お互いのアタックステップ』手札のこのカードは、召喚コストの支払いと上に置くコアをリザーブから使用して召喚できる。"]],
  "BS08-066": [[/系統：「異合」を持つ自分のスピリットすべてのシンボルを、そのスピリットが持つシンボルと同じ色のシンボル2つにする/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "symDup", f: {fam: ["異合"]}, dur: "static"}]}]],
  "BS09-008": [[/系統：「皇獣」を持つ自分のスピリットすべてのシンボルを、そのスピリットが持つシンボルと同じ色のシンボル2つにする/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "symDup", f: {fam: ["皇獣"]}, dur: "static"}]}]],
  "BS08-062": [[/自分がスピリットカードを召喚するとき、このネクサスのシンボルを白のシンボル3つにする/, {kind: "static", text: "自分のメインステップの間、このネクサスのシンボルを白のシンボル3つにする（推定：召喚のときに効く）", steps: [{op: "flag", tgt: "self", k: "symSet", v: ["白", "白", "白"], dur: "static"}]}]],
  "BS09-079": [[/相手のスピリットすべては、系統すべてをないものとして扱い/, {steps: [{op: "turnRule", r: {k: "noFam", who: "op", all: true}, text: "相手のスピリットすべては系統をないものとして扱う"}]}]],
  "BS09-081": [[/スピリットの色を1色指定する/, {steps: [{op: "pickcolor", all6: true}, {op: "turnRule", r: {k: "unblockBy", tgt: "all", who: "me", f: {fam: ["楽族"]}, by: {color: "$color"}}, text: "系統：「楽族」を持つ自分のスピリットすべては、指定した色の相手のスピリットからブロックされない"}]}]],
  "SD01-038": [[/アタックしている自分のスピリットすべてを、そのスピリットの軽減シンボル1つにつき、BP\+1000する/, {steps: [{op: "sel", who: "me", type: "spirit", all: true, f: {battle: "アタック"}}, {op: "bp", tgt: "sel", d: 1000, dur: "turn", each: "red"}]}]],
  "SD02-004": [[/系統：「想獣」か「獣頭」を選び/, {steps: [{op: "pickfam", only: ["想獣", "獣頭"]}, {op: "count", what: "per", cnt: {k: "field", who: "me", type: "spirit", f: {ctxFam: true}}, per: 1}, {op: "draw", n: 1, mult: true}]}]],
  "SD02-005": [[/自分の黄のシンボル1つにつき1枚オープンする/, {steps: [{op: "count", what: "per", cnt: {k: "sym", c: "黄"}, per: 1}, {op: "open", n: 1, mult: true}, {op: "pick", type: "magic", f: {}, n: 1, to: "hand"}, {op: "rest", to: "deck_bottom"}]}]],
  "SD02-011": [[/自分は相手の手札すべてを見て、その中のマジックカード1枚を破棄する/, {steps: [{op: "hsel", who: "op", type: "magic", f: {}, n: 1, upto: false}, {op: "act", what: "discard", tgt: "sel"}]}],
    [/相手は、相手のトラッシュにあるマジックカードと同じ色のマジックの効果を使用できない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "op", k: "magicRule", v: {noTrashColor: true}, dur: "static"}]}]],
  "SD02-015": [[/自分のスピリット1体をそのスピリットと同じ系統を持つ自分のスピリット1体につきBP\+1000する/, {steps: [SEL1("me"), {op: "count", what: "famShare", per: 1}, {op: "bp", tgt: "sel", d: 1000, dur: "turn", mult: true}]}]],
  "SD02-003": [[/今行っているバトルが終了したら、アタックステップを終了する/, {steps: [{op: "if", c: {t: "attacker_f", f: {costMax: 2}}, skip: 1}, {op: "turnRule", r: {k: "attackEnd", who: "op"}, text: "このバトルが終わったら、アタックステップを終了する"}]}]],
  "BS09-X38": [[/相手の手札が6枚以上のとき、【転召】を持たない相手のスピリット3体をデッキの上に好きな順番で戻す/, {steps: [{op: "if", c: {t: "hand_ge", who: "op", n: 6}, skip: 2}, {op: "sel", who: "op", type: "spirit", n: 3, upto: false, chooser: "me", f: {kwNot: "転召"}}, {op: "act", what: "deck_top", tgt: "sel"}]}]],
  "BS08-081": [[/相手のスピリットとネクサスすべてを破壊する/, {steps: [{op: "if", c: {t: "names_all", names: ["アルカナプリンス・オベロ", "アルカナプリンセス・アン", "アルカナキング・カール", "アルカナクィーン・パラス", "光帝竜騎アルカナジョーカー"]}, skip: 2}, {op: "sel", who: "op", type: "both", all: true, f: {}}, {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS08-069": [[/相手は、相手のスピリットを自分のスピリットと同じ体数になるように破壊する/, {steps: [{op: "if", c: {t: "step_not_main"}, skip: 3}, {op: "if", c: {t: "count", who: "me", type: "spirit", f: {}, min: 2}, skip: 2}, {op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "op", f: {}, nSpDiff: true}, {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS07-084": [[/自分のコスト4以下のスピリット1体を破壊し、そのスピリットのコストと同じ数の合計コストまで/, {steps: [{op: "if", c: {t: "count", who: "me", type: "spirit", f: {battle: "ブロック"}, min: 1}, skip: 5}, SEL1("me", "spirit", {costMax: 4}), {op: "selSave"}, {op: "act", what: "destroy", tgt: "sel"}, {op: "ifdid"}, {op: "sel", who: "op", type: "spirit", n: 99, upto: true, chooser: "me", f: {}, sum: {k: "cost", max: "sel0Cost"}}, {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS08-067": [[/系統：「龍帝」\/「竜騎」を持つ自分のスピリットがアタックした時、BP3000以下のお互いのスピリットすべてを破壊する/, {steps: [{op: "turnTrig", ev: {ev: "attack", subj: "mine", f: {fam: ["龍帝", "竜騎"]}}, text: "龍帝/竜騎がアタックした時、BP3000以下のお互いのスピリットすべてを破壊し、破壊した数だけドロー", steps: [{op: "sel", who: "any", type: "spirit", all: true, f: {bpMax: 3000}}, {op: "act", what: "destroy", tgt: "sel"}, {op: "count", what: "selGone", per: 1}, {op: "draw", n: 1, mult: true}]}]}]],
  "BS08-073": [[/系統：「殻虫」\/「殻人」を持つスピリットカードすべてに/, {steps: [{op: "hsel", f: {fam: ["殻虫", "殻人"]}, type: "spirit", n: 99, upto: false}, {op: "handGrant", k: "flashSummon", text: "お互いのアタックステップのフラッシュで、リザーブから払って召喚できる"}]}]],
  "BS08-084": [[/系統：「異合」を持つ自分のスピリットすべてに“【強襲：1】/, {steps: [{op: "turnRule", r: {k: "grant", tgt: "all", who: "me", f: {fam: ["異合"]}, kws: ["強襲"], v: {id: 9101, kind: "trigger", trig: ["attack"], lv: null, granted: true, kw: "強襲", text: "【強襲：1】自分のネクサス1つを疲労させて回復できる（ターンに1回まで）", steps: [{op: "if", c: {t: "uses_lt", key: "強襲", n: 1}, skip: 5}, {op: "sel", who: "me", type: "nexus", n: 1, upto: true, chooser: "me", f: {state: "up"}, sub: "強襲"}, {op: "act", what: "tap", tgt: "sel"}, {op: "ifdid"}, {op: "act", what: "untap", tgt: "self"}, {op: "useMark", key: "強襲"}]}}, text: "系統：「異合」を持つ自分のスピリットすべてに【強襲：1】を与える"}]}]],
  "SD01-036": [[/自分のスピリット1体に“【呪撃】/, {steps: [SEL1("me"), {op: "flag", tgt: "sel", k: "grant", v: {id: 9102, kind: "event", trig: null, lv: null, granted: true, ev: {ev: "blocked", subj: "self"}, text: "【呪撃】ブロックされた時、ブロックしている相手のスピリットをバトル終了時に破壊する", steps: [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {blockingSelf: true}}, {op: "delay", ev: "battle_end", tgt: "sel", dur: "battle", steps: [{op: "act", what: "destroy", tgt: "sel"}]}]}, kws: ["呪撃"], dur: "turn"}]}]],
  "BS06-098": [[/【呪撃】の効果を“【呪撃】『ブロック時』/, {steps: [{op: "turnRule", r: {k: "grant", tgt: "all", who: "me", f: {kw: "呪撃"}, v: {id: 9103, kind: "trigger", trig: ["block"], lv: null, granted: true, text: "【呪撃】ブロック時、バトルした相手のスピリットをバトル終了時に破壊する", steps: [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {battle: "アタック"}}, {op: "delay", ev: "battle_end", tgt: "sel", dur: "battle", steps: [{op: "act", what: "destroy", tgt: "sel"}]}]}}, text: "【呪撃】を持つ自分のスピリットすべては、ブロック時にバトルした相手のスピリットをバトル終了時に破壊する"}]}]],
  "BS09-074": [[/系統：「剣獣」\/「巨獣」を持つ自分のスピリットがBP比べで相手のスピリットだけを破壊した時、そのスピリットを回復させる/, {steps: [{op: "sel", who: "me", type: "spirit", all: true, f: {fam: ["剣獣", "巨獣"]}}, {op: "flag", tgt: "sel", k: "bpWinUntap", dur: "battle"}]}]],
  "BS09-077": [[/【氷壁】の効果は、『自分のターン』に発揮される/, {steps: [{op: "turnRule", r: {k: "kwPeriod", kw: "氷壁", period: "自分のターン"}, text: "自分のスピリットの【氷壁】は『自分のターン』に発揮される"}]}]],
  "BS09-062": [[/自分のスピリットの【氷壁】の効果を、自分のネクサス1つを代わりに疲労させることで使用できる/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "me", k: "negateTapNexus", dur: "static"}]}],
    [/自分の白\/黄のネクサスすべては相手のスピリット\/ネクサス\/マジックの効果では破壊されない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "me", k: "nexusNoDestroy", v: {opOnly: true, f: {colorIn: ["白", "黄"]}}, dur: "static"}]}]],
  "SD01-032": [[/自分の白のネクサスすべては、相手の赤のスピリット\/マジックの効果では破壊されない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "me", k: "nexusNoDestroy", v: {opOnly: true, f: {color: "白"}, byColors: "赤", byKinds: ["spirit", "magic"]}, dur: "static"}]}]],
  "SD02-014": [[/破壊されたネクサス1つを同じ状態で自分のフィールドに戻す/, {steps: [{op: "may", what: "フィールド/リザーブのコア1個をトラッシュに置いて、破壊されたネクサスを戻す"}, {op: "coreTake", who: "me", from: ["reserve", "field"], n: 1, to: "trash"}, {op: "ifdid"}, {op: "toField", tgt: "ev"}]}],
    [/相手がマジックの効果を使用したとき、その効果を無効にできる。その後、このネクサスをデッキの下に戻す/, {kind: "static", text: "相手のマジックの効果を無効にし、このネクサスをデッキの下に戻す（推定：使えるときは必ず使う）", steps: [{op: "flag", tgt: "rule", who: "me", k: "magicNegate", pay: "selfBottom", dur: "static"}]}]],
  "BS07-041": [[/このスピリットとバトルした相手のスピリットはLv1として扱う/, {kind: "static", trig: null, period: "アタック/ブロック中", steps: [{op: "flag", tgt: "self", k: "battleFoeLv", v: 1, dur: "static"}]}]],
  "BS09-044": [[/系統：「楽族」を持つ自分のスピリットすべてに“『アタック時』バトル解決時/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "passThrough", v: {blkLvMax: 1}, f: {fam: ["楽族"]}, dur: "static"}]}]],
  "SD02-016": [[/BPを比べずに相手のスピリットにブロックされなかったものとして扱う/, {steps: [SEL1("me"), {op: "flag", tgt: "sel", k: "passThrough", v: {lvGeBlocker: true}, dur: "turn"}]}]],
  "BS07-033": [[/相手のスピリットのアタックによって自分のライフが減るとき、自分のデッキを上から1枚破棄できる/, {kind: "static", text: "相手のアタックでライフが減るとき、デッキの上から1枚破棄し、白のマジックカードならライフは減らない（推定：必ず破棄する）", steps: [{op: "flag", tgt: "self", k: "lifeMillGuard", v: {kind: "magic", f: {color: "白"}}, dur: "static"}]}],
    [/このスピリットの効果で自分のデッキを破棄したとき、そのカードがマジックカードのとき手札に加える/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "millToHand", v: {kind: "magic"}, dur: "static"}]}]],
  "SD02-012": [[/【転召】を持たないLv1の相手のスピリットのアタックによって自分のライフが減らされるとき/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "lifeMillGuard", v: {kind: "spirit", af: {kwNot: "転召", lv: 1}}, dur: "static"}, {op: "flag", tgt: "self", k: "millToHand", v: {kind: "spirit", f: {kw: "転召"}}, dur: "static"}]}],
    [/【転召】を持つ自分のスピリットすべてのアタックは、同じLv以下の相手のスピリットからブロックされない/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "unblockBy", by: {lvLeAtk: true}, f: {kw: "転召"}, dur: "static"}]}]],
  "BS06-113": [[/デッキ破棄枚数の（上限\*枚）の数を\+10枚する/, {steps: [{op: "turnRule", r: {k: "millCapPlus", who: "me", v: 10}, text: "自分のスピリットすべてのデッキ破棄枚数の上限を+10枚する"}]}]],
  "BS06-065": [[/自分のネクサス1つにつき、相手のデッキの上から2枚を破棄する/, {steps: [{op: "count", what: "field", who: "me", type: "nexus", f: {}, per: 1}, {mult: true, op: "mill", n: 2, cap: 4}]}]],
  "BS09-049": [[/このスピリットは、「ブロックされない」効果を持つ相手のスピリットすべてをブロックできる/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "blockUnblockable", dur: "static"}]}],
    [/「ブロックされない」効果を持つ相手のスピリット1体を破壊する/, {steps: [SEL1("op", "spirit", {text: "ブロックされない"}), {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS09-027": [[/このスピリットをブロックしているスピリット上に置いてあるコアは取り除くことができない/, {steps: [{op: "flag", tgt: "self", k: "blockerNoRm", dur: "battle"}]}]],
  "BS09-X40": [[/このスピリットをブロックしているスピリット上に置いてあるコアは取り除くことができない/, {steps: [{op: "flag", tgt: "self", k: "blockerNoRm", dur: "battle"}]}]],
  "BS09-053": [[/このスピリットの【粉砕】の効果で破棄したカード1枚につき、ボイドからコア1個をこのスピリットに置く/, {kind: "static", trig: null, steps: [{op: "flag", tgt: "self", k: "funsaiCoreSelf", v: "each", dur: "static"}]}]],
  "BS08-X34": [[/このスピリットの【粉砕】で破棄するカードを、自分の青のシンボル1つにつき\+1枚する/, {kind: "static", trig: null, steps: [{op: "flag", tgt: "self", k: "funsaiPlus", vSym: "青", dur: "static"}]}]],
  // 3組目：一部手動の文（2026-12-09）
  "BS07-069": [[/系統：「星竜」を持つスピリットカードすべてに軽減シンボル赤を与える/, ab => ({steps: ab.steps.filter(t => t.op !== "note").concat([{op: "turnRule", r: {k: "addRed", who: "me", type: "spirit", f: {fam: ["星竜"]}, v: "赤"}, text: "自分の手札の系統：「星竜」を持つスピリットカードに軽減シンボル赤"}])})]],
  "BS07-072": [[/自分のスピリットがブロックされたとき、そのブロックした相手のスピリット/, {steps: [{op: "turnTrig", ev: {ev: "blocked", subj: "mine"}, text: "自分のスピリットがブロックされた時、ブロックした相手のスピリットのコア1個を相手のリザーブへ", steps: [{op: "sel", who: "op", type: "spirit", all: true, f: {battle: "ブロック"}}, {op: "rmcore", tgt: "sel", n: 1, to: "reserve"}]}]}]],
  "BS08-035": [[/このステップの最初に可能ならば必ずアタックする/, ab => ({steps: ab.steps.filter(t => t.op !== "note").concat([{op: "flag", tgt: "sel", k: "mustAttack", dur: "step"}])})]],
  "BS08-072": [[/自分のスピリット上のコア5個を自分のトラッシュに置くことで/, {steps: [{op: "may", what: "自分のスピリットのコア5個をトラッシュに置いて、相手のスピリットのコア5個を相手のトラッシュに置かせる"}, {op: "coreTake", who: "me", from: ["field"], n: 5, to: "trash", need: true}, {op: "coreTake", who: "op", from: ["field"], n: 5, to: "trash"}]}]],
  "BS09-070": [[/自分のスピリット上のコア1個を自分のトラッシュに置くことで/, {steps: [{op: "may", what: "自分のスピリットのコア1個をトラッシュに置いて、相手のスピリットのコア1個を相手のトラッシュに置かせる"}, {op: "coreTake", who: "me", from: ["field"], n: 1, to: "trash", need: true}, {op: "coreTake", who: "op", from: ["field"], n: 1, to: "trash"}]}]],
  "BS08-X29": [[/その中の系統：「龍帝」\/「竜騎」を持つスピリットカードすべてを/, {steps: [{op: "open", n: 7}, {op: "pick", f: {fam: ["龍帝", "竜騎"]}, type: "spirit", n: 7, upto: true, to: "sel"}, {op: "summon", tgt: "sel", how: "召喚", free: true, skipKw: "転召", noTrig: true}, {op: "rest", to: "trash"}]}]],
  "BS09-042": [[/このバトル中、そのスピリットはブロックできない/, ab => ({steps: ab.steps.filter(t => t.op !== "note").concat([{op: "flag", tgt: "sel", k: "noBlock", dur: "battle"}])})]],
  "BS09-076": [[/この効果で回復した、【転召】を持たないスピリットはアタックできない/, ab => ({steps: ab.steps.filter(t => t.op !== "note").concat([{op: "flag", tgt: "sel", k: "noAttack", selF: {kwNot: "転召"}, dur: "turn"}])})]],
  "BS09-082": [[/ネクサスとしての効果を失い“コスト：5\/系統：「造兵」/, ab => ({steps: ab.steps.filter(t => t.op !== "note").concat([{op: "flag", tgt: "sel", k: "asSpirit", v: [[1, 1, 6000]], dur: "turn"}])})]],
  "BS09-X37": [[/\[鉄騎皇イグドラシル\]で【転召】したとき、さらにボイドからコア6個をこのスピリットに置く/, ab => ({steps: ab.steps.filter(t => t.op !== "note").concat([{op: "if", c: {t: "tenshou_from", f: {names: ["鉄騎皇イグドラシル"]}}, skip: 1}, {op: "addcore", from: "void", n: 6, to: "self"}])})]],
  "SD01-033": [[/または、BP3000以下の相手のスピリット1体と相手のネクサス1つを破壊する/, {steps: [{op: "choice", q: "どちらを破壊する？", a: "BP3000以下の相手のスピリット2体", b: "BP3000以下の相手のスピリット1体と相手のネクサス1つ", skipA: 3},
    {op: "sel", who: "op", type: "spirit", n: 2, upto: false, chooser: "me", f: {bpMax: 3000}}, {op: "act", what: "destroy", tgt: "sel"}, {op: "jump", n: 4},
    {op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {bpMax: 3000}}, {op: "act", what: "destroy", tgt: "sel"}, {op: "sel", who: "op", type: "nexus", n: 1, upto: false, chooser: "me", f: {}}, {op: "act", what: "destroy", tgt: "sel"}]}]],
  "SD01-034": [[/そのカードが赤のスピリットカードのとき手札に加える/, {steps: [{op: "draw", n: 2}, {op: "open", n: 1}, {op: "pick", f: {color: "赤"}, type: "spirit", n: 1, to: "hand", auto: true}, {op: "rest", to: "deck_top"}]}]],
  "SD01-040": [[/自分のスピリットすべては、【装甲】をないものとして扱い、新たに得ることもない/, ab => ({steps: ab.steps.filter(t => t.op !== "note").concat([{op: "turnRule", r: {k: "noArmor", who: "me"}, text: "自分のスピリットは【装甲】をないものとして扱う"}])})]],
  "SD02-017": [[/3枚ドローする。その後、手札2枚を選んで破棄する。/, "3枚ドローする。その後、自分の手札2枚を破棄する。"]],
  // 3組目：手動の文（2026-12-09）
  "BS09-067": [[/自分の手札にある系統：「星竜」を持つスピリットカードすべてのコストを、自分のライフと同じ数にする/, {steps: [{op: "turnRule", r: {k: "costSet", who: "me", type: "spirit", f: {fam: ["星竜"]}, v: "life"}, text: "自分の手札の星竜のスピリットカードのコストを自分のライフと同じ数にする"}]}]],
  "SD02-013": [[/相手は、【転召】を持たないコスト3以下のスピリットカードを召喚するとき、1コスト余分に支払わなければならない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "op", k: "summonTax", v: 1, f: {kwNot: "転召", costMax: 3}, dur: "static"}]}],
    [/そのスピリットカードと同じ系統を持つ自分のスピリットすべてをコスト\+3する/, {kind: "static", period: "自分のメインステップ", steps: [{op: "flag", tgt: "all", who: "me", k: "tenshouCost", v: 3, sameFam: true, f: {}, dur: "static"}]}]],
  "BS08-031": [[/【転召】を持つスピリットカードを召喚するとき、このスピリットをコスト\+3する/, {kind: "static", period: "自分のメインステップ", steps: [{op: "flag", tgt: "self", k: "tenshouCost", v: 3, dur: "static"}]}]],
  "BS08-057": [[/【転召】を持つスピリットカードを召喚するとき、系統：「冥主」を持つ自分のスピリットすべてをコスト\+3する/, {kind: "static", period: "自分のメインステップ", steps: [{op: "flag", tgt: "all", who: "me", k: "tenshouCost", v: 3, f: {fam: ["冥主"]}, dur: "static"}]}]],
  "BS06-056": [[/そのマジックの効果の対象をこのスピリットのみにできる/, {kind: "static", period: "自分のターン", steps: [{op: "flag", tgt: "self", k: "redirectSel", v: {f: {costMin: 2, costMax: 2}, kinds: ["magic"]}, dur: "static"}]}]],
  "BS09-038": [[/その対象をこのスピリットのみにできる/, {kind: "static", period: "相手のアタックステップ", steps: [{op: "flag", tgt: "self", k: "redirectSel", v: {f: {fam: ["楽族"]}, kinds: ["magic", "spirit"]}, dur: "static"}]}]],
  "BS06-086": [[/お互いを対象としたマジックの効果は/, {kind: "static", period: "自分のターン", steps: [{op: "flag", tgt: "rule", who: "me", k: "magicSide", dur: "static"}]}]],
  "BS07-081": [[/自分のスピリットをブロックした【転召】を持たない相手のスピリットが持つ効果すべては発揮されない/, {steps: [{op: "turnTrig", ev: {ev: "blocked", subj: "mine"}, text: "自分のスピリットをブロックした【転召】を持たない相手のスピリットの効果は発揮されない", steps: [{op: "sel", who: "op", type: "spirit", all: true, f: {battle: "ブロック", kwNot: "転召"}}, {op: "flag", tgt: "sel", k: "silence", dur: "turn"}]}]}]],
  "BS07-018": [[/自分のスピリットすべての『破壊時』効果を、スピリットを破壊させずに発揮させる/, {steps: [{op: "sel", who: "me", type: "spirit", all: true, f: {}}, {op: "runkw", of: "sel", trig: "destroyed"}]}]],
  "BS07-X27": [[/自分のマジックカード1枚をコストを支払わずに使用でき、マジックの効果発揮後、同じ効果をもう1度だけ発揮できる/, {steps: [{op: "hsel", f: {}, type: "magic", n: 1, upto: true}, {op: "usemagic", timing: "flash", twice: true}]}]],
  "PX05": [[/自分のマジックカードすべてを、フラッシュタイミングでコストを支払わずに使用できる/, {steps: [{op: "hsel", f: {}, type: "magic", n: 99, upto: true}, {op: "usemagic", timing: "flash"}]}]],
  "BS07-070": [[/相手のスピリット\/ネクサス\/マジックの効果で破壊されて『破壊時』効果を発揮した自分のスピリットすべては手札に戻る/, {steps: [{op: "turnTrig", ev: {ev: "destroyed_any", subj: "mine", how: "相手の効果で", f: {hasTrig: "destroyed"}}, text: "相手の効果で破壊されて『破壊時』効果を発揮した自分のスピリットは手札に戻る", steps: [{op: "selev"}, {op: "act", what: "bounce", tgt: "sel"}]}]}]],
  "BS07-062": [[/ターンに1回、自分のスピリットが【転召】を持たない相手のスピリットをブロックした(?:とき|時)、/, {kind: "event", trig: null, once: true, period: "相手のアタックステップ", ev: {ev: "block_ev", subj: "mine"}, text: "ターンに1回、【転召】を持たない相手のスピリットをブロックした自分のスピリットは疲労しない（回復させる）", steps: [{op: "if", c: {t: "attacker_f", f: {kwNot: "転召"}}, skip: 2}, {op: "selev"}, {op: "act", what: "untap", tgt: "sel"}]}]],
  "BS09-039": [[/自分の手札の\[キャラクターロスト\]を破棄することで/, {steps: [{op: "may", what: "手札の[キャラクターロスト]を破棄して、相手の手札1枚を見る"}, {op: "hsel", f: {names: ["キャラクターロスト"]}, type: "magic", n: 1, upto: false}, {op: "act", what: "discard", tgt: "sel"}, {op: "ifdid"}, {op: "hsel", who: "op", f: {}, type: null, n: 1, upto: false, reveal: true}]}]],
  "PX07": [[/(回復できる。)(\[Lv1-3\]『アタック時』BP5000以下)/, "$1\n$2"]],
  "BS06-X22": [[/自分のトラッシュにある【呪撃】を持つスピリットカードをコスト合計13まで、コストを支払わずに召喚できる/, {steps: [{op: "tsel", f: {kw: "呪撃"}, type: "spirit", n: 99, upto: true, sum: {k: "cost", max: 13}}, {op: "summon", tgt: "sel", how: "召喚", free: true}]}]],
  "BS06-054": [[/自分の手札にあるマジックカード1枚をオープンして手元に置くことで/, {steps: [{op: "may", what: "手札のマジックカード1枚を見せて手元に置き、1枚ドローする"}, {op: "hsel", f: {}, type: "magic", n: 1, upto: false}, {op: "temoto", act: "put"}, {op: "ifdid"}, {op: "draw", n: 1}]}]],
  // 「このマジックカードが相手の効果で自分のデッキから破棄されたとき、この効果はコストを支払わずに即時に発揮される」：同じ手順を zone trash の出来事 milled_self にも
  "BS09-068": [[/このマジックカードが相手のスピリット\/ネクサス\/マジックの効果で自分のデッキから破棄されたとき/, ab => { const st = ab.steps.filter(t => t.op !== "note"); return {steps: st, extra: [{kind: "event", zone: "trash", ev: {ev: "milled_self", subj: "self", byOp: true}, text: "相手の効果でデッキから破棄された時、この効果をコストを支払わずに発揮", steps: JSON.parse(JSON.stringify(st))}]}; }]],
  "BS09-080": [[/このマジックカードが相手のスピリット\/ネクサス\/マジックの効果で自分のデッキから破棄されたとき/, ab => { const st = ab.steps.filter(t => t.op !== "note"); return {steps: st, extra: [{kind: "event", zone: "trash", ev: {ev: "milled_self", subj: "self", byOp: true}, text: "相手の効果でデッキから破棄された時、この効果をコストを支払わずに発揮", steps: JSON.parse(JSON.stringify(st))}]}; }]],
  "BS06-108": [[/このターン中、自分のデッキは破棄されない。このマジックカードが相手の/, () => { const st = [{op: "turnRule", r: {k: "noMill", who: "me"}, text: "自分のデッキは破棄されない"}]; return {steps: st, extra: [{kind: "event", zone: "trash", ev: {ev: "milled_self", subj: "self", byOp: true}, text: "相手の効果でデッキから破棄された時、この効果をコストを支払わずに発揮", steps: JSON.parse(JSON.stringify(st))}]}; }]],
  "BS08-064": [[/このネクサスが配置されたターンの間、自分のデッキは破棄されない/, {kind: "trigger", trig: ["place"], text: "配置されたターン中、自分のデッキは破棄されない", steps: [{op: "turnRule", r: {k: "noMill", who: "me"}, text: "自分のデッキは破棄されない"}],
    extra: [{kind: "event", zone: "trash", ev: {ev: "milled_self", subj: "self", byOp: true, srcKinds: ["spirit"]}, text: "相手のスピリットの効果でデッキから破棄された時、コストを支払わずに配置される", steps: [{op: "selev"}, {op: "summon", tgt: "sel", how: "配置", free: true}]}]}],
    [/【粉砕】以外の相手のスピリットの効果で自分のデッキが破棄されるとき、自分のライフのコア1個を自分のリザーブに置くことで/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "me", k: "millNeg", dur: "static"}]}]],
  "BS06-085": [[/自分のデッキから破棄されるマジックカードすべてをオープンして手元に置く/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "me", k: "millToTemoto", dur: "static"}]}]],
  "BS08-068": [[/カード名に「ヴルム」と入っている自分のスピリット1体に“/, {steps: [SEL1("me", "spirit", {nameHas: "ヴルム"}), {op: "flag", tgt: "sel", k: "grant", dur: "turn", v: {id: 9104, kind: "trigger", trig: ["attack"], lv: null, granted: true, text: "アタック時：BP比べで相手のスピリットだけを破壊した時、シンボルと同じ数、相手のライフのコアを相手のリザーブへ",
    steps: [{op: "delay", ev: "bp_win", tgt: "self", dur: "battle", steps: [{op: "count", what: "selfsym", per: 1}, {op: "life", n: 1, to: "reserve", mult: true}]}]}}]}]],
  "BS08-056": [[/【激突】を持つ自分のスピリット1体が自分のターンの最初のアタックをし、BPを比べ相手のスピリットだけを破壊した(?:とき|時)/, {kind: "event", trig: null, period: "自分のアタックステップ", ev: {ev: "bp_win", subj: "mine", f: {kw: "激突"}, first: true}, text: "【激突】のスピリットがターンの最初のアタックでBP比べで相手のスピリットだけを破壊した時、そのBPまで相手のスピリットを好きなだけ破壊できる",
    steps: [{op: "sel", who: "op", type: "spirit", n: 99, upto: true, chooser: "me", f: {}, sum: {k: "bp", max: "killBp"}}, {op: "act", what: "destroy", tgt: "sel"}]}],
    [/【激突】を持つ自分のスピリットが破壊された(?:とき|時)、自分のライフのコア1個をボイドに置くことで/, {kind: "event", trig: null, period: "自分のアタックステップ", ev: {ev: "destroyed_any", subj: "mine", f: {kw: "激突"}}, text: "【激突】の自分のスピリットが破壊された時、ライフのコア1個をボイドに置いて回復状態で戻せる",
    steps: [{op: "may", what: "自分のライフのコア1個をボイドに置いて、回復状態でフィールドに戻す"}, {op: "life", who: "me", n: 1, to: "void"}, {op: "ifdid"}, {op: "revive", tgt: "ev", mode: "all"}]}]],
  "BS07-059": [[/自分のスピリットが持つ【暴風】の効果を“【暴風[:：]1】『(?:このスピリットの)?ブロック時』/, {kind: "static", period: "相手のアタックステップ", steps: [{op: "flag", tgt: "all", who: "me", k: "kwOnBlock", v: ["暴風"], f: {kw: "暴風"}, dur: "static"}]}]],
  "BS08-080": [[/このフラッシュタイミングで相手が直前に使用したマジックを/, {steps: [{op: "copyMagic"}]}]],
  "SD01-029": [[/相手が緑のスピリット\/ネクサス\/マジックの効果で、コアを相手のフィールド\/リザーブに置いたとき/, {kind: "event", trig: null, period: "相手のターン", ev: {ev: "cores_added", subj: "opp", srcColor: "緑"}, text: "相手が緑の効果でコアを置いた時、相手は置いた数だけ相手のスピリットのコアをボイドへ", steps: [{op: "coreTake", who: "op", from: ["field"], n: "evN", to: "void", keepSoul: false}]}]],
  "SD01-031": [[/相手の紫のスピリット\/ネクサス\/マジックの効果で、相手の手札にカードが加えられたとき/, {kind: "event", trig: null, period: "相手のターン", ev: {ev: "hand_added", subj: "opp", srcColor: "紫"}, text: "相手の紫の効果で相手の手札が増えた時、1枚につき相手は手札1枚を破棄", steps: [{op: "count", what: "evN", per: 1}, {op: "hand", who: "op", n: 1, to: "trash", mult: true}]}]],
  "SD02-009": [[/このスピリットが【転召】の対象になったとき、このスピリットを手札に戻すことで/, {kind: "event", trig: null, ev: {ev: "tenshou_target", subj: "self"}, text: "【転召】の対象になった時、手札に戻して、コアを指定場所に置いたものとして扱える", steps: [{op: "may", what: "このスピリットを手札に戻して、コアを指定場所に置いたものとして扱う"}, {op: "act", what: "bounce", tgt: "self"}]}]],
  // 画面の仕組みも足した3つ（2026-12-09 ユーザー「アーティファクト、pages共に実装を許可」）
  "BS07-022": [[/自分の手札のこのスピリットカードは、バトルしている自分の\[カラカロッサム\]1体を手札に戻すことで/, {kind: "static", text: "フラッシュ：バトルしている自分の[カラカロッサム]1体を手札に戻して、手札のこのカードを疲労状態で召喚し、代わりにバトルする",
    steps: [{op: "flashSummon", period: "お互いのアタックステップ", c: {t: "count", who: "me", type: "spirit", f: {battle: "バトル", names: ["カラカロッサム"]}, min: 1}, text: "バトルしている[カラカロッサム]を手札に戻し、代わりにバトルする",
      then: [{op: "sel", who: "me", type: "spirit", n: 1, upto: false, chooser: "me", f: {battle: "バトル", names: ["カラカロッサム"], notSelf: true}}, {op: "selSave"}, {op: "swapBattler", tgt: "self"}, {op: "act", what: "tap", tgt: "self"}, {op: "act", what: "bounce", tgt: "sel0"}]}]}]],
  "BS08-071": [[/スピリットカード1枚の召喚に支払うコストすべて、または一部を、コスト1につき、自分の手札1枚を破棄することで支払うことができる/, {steps: [{op: "turnRule", r: {k: "handPay", who: "me"}, text: "スピリットカード1枚の召喚コストを、コスト1につき手札1枚の破棄で払える"}]}]],
  "BS08-055": [[/相手のスピリットの効果の対象になるたび、自分の手札1枚を破棄することで、その効果を受けない/, {kind: "static", period: "自分のアタックステップ", steps: [{op: "flag", tgt: "all", who: "me", k: "discardGuard", f: {fam: ["龍帝", "竜騎"]}, dur: "static"}]}]],
};
for (const [k, v] of Object.entries(FIX3)) FIX[k] = (FIX[k] || []).concat(v);
// 3期（星座編・2026-12-11）。FIX2 と同じ形
const FIX4 = {
  // ===== 3期 BS10（2026-12-11）
  "BS10-006": [[/トラッシュにあるスピリットカードか、ブレイヴカード1枚を手札に戻す/, {steps: [{op: "tsel", f: {braveOk: true}, type: "spirit", n: 1, upto: false}, {op: "act", what: "bounce", tgt: "sel"}]}]],
  "BS10-012": [[/その効果を発揮したスピリット上のコアすべてを相手のトラッシュに置く/, {kind: "trigger", trig: ["destroyed"], text: "相手のスピリットの効果で破壊された時、その効果を発揮したスピリットのコアすべてを相手のトラッシュに置く", steps: [{op: "if", c: {t: "died_opfx", srcKind: "spirit"}, skip: 2}, {op: "selKiller"}, {op: "rmcore", tgt: "sel", until: 0, to: "trash", keepSoul: false}]}]],
  "BS10-014": [[/その効果を発揮したスピリット上のコアすべてを相手のトラッシュに置く/, {kind: "trigger", trig: ["destroyed"], text: "相手のスピリットの効果で破壊された時、その効果を発揮したスピリットのコアすべてを相手のトラッシュに置く", steps: [{op: "if", c: {t: "died_opfx", srcKind: "spirit"}, skip: 2}, {op: "selKiller"}, {op: "rmcore", tgt: "sel", until: 0, to: "trash", keepSoul: false}]}]],
  "BS10-018": [[/相手のスピリットとネクサス合計3つまでを疲労させる/, {steps: [{op: "sel", who: "op", type: "both", n: 3, upto: true, chooser: "me", f: {state: "up"}}, {op: "act", what: "tap", tgt: "sel"}]}]],
  "BS10-019": [[/手札2枚を破棄することで、3枚ドローする/, {steps: [{op: "may", what: "手札2枚を破棄して3枚ドローする"}, {op: "hsel", f: {}, type: "any", n: 2, upto: false}, {op: "act", what: "discard", tgt: "sel"}, {op: "ifdid"}, {op: "draw", n: 3}]}],
    [/合計5個以下になるようにボイドに置く/, {steps: [{op: "coreCapVoid", who: "both", n: 5}]}]],
  "BS10-027": [[/バトル終了時、自分の合体しているスピリット1体からブレイヴを分離させ/, {steps: [{op: "delay", ev: "battle_end", tgt: "self", free: true, steps: [{op: "sel", who: "me", type: "spirit", n: 1, upto: true, chooser: "me", f: {fused: true}}, {op: "fuseTo", from: "sel", upto: true}]}]}]],
  "BS10-029": [[/手札にあるブレイヴカードを好きなだけ、コストを支払わずに召喚できる/, {steps: [{op: "hsel", f: {brave: true}, type: "spirit", n: 99, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true, noTrig: true}]}]],
  "BS10-046": [[/手札にあるマジックカードを好きなだけ破棄できる/, {kind: "event", trig: null, ev: {ev: "destroyed_any", subj: "mine"}, text: "自分のスピリットが破壊された時、手札のマジックカード1枚を破棄して、そのスピリットを疲労状態で戻せる", steps: [{op: "may", what: "手札のマジックカード1枚を破棄して、破壊されたスピリットを疲労状態で戻す"}, {op: "hsel", f: {}, type: "magic", n: 1, upto: false}, {op: "act", what: "discard", tgt: "sel"}, {op: "ifdid"}, {op: "revive", tgt: "ev", tapped: true, mode: "keep1"}]}],
    [/トラッシュにある黄のマジックカード1枚を、手札にあるときと同様に使用できる/, {steps: [{op: "tsel", f: {color: "黄"}, type: "magic", n: 1, upto: true}, {op: "usemagic", timing: "flash"}]}]],
  "BS10-047": [[/合体しているスピリットの次にアタックした時、このスピリットはブロックされない/, {steps: [{op: "if", c: {t: "prev_atk_fused"}, skip: 1}, {op: "flag", tgt: "self", k: "unblockable", dur: "battle"}]}]],
  "BS10-049": [[/自分の手札1枚につき、このスピリットをBP\+1000する/, {kind: "static", text: "自分の手札1枚につき、このスピリットをBP+1000する", steps: [{op: "count", what: "hand", per: 1}, {op: "bp", tgt: "self", d: 1000, mult: true, dur: "static"}]}]],
  "BS10-053": [[/青のネクサスすべては、相手のスピリット\/ネクサス\/マジックの効果では破壊されない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "me", k: "nexusNoDestroy", v: {opOnly: true, f: {color: "青"}}, dur: "static"}]}]],
  "BS10-056": [[/トラッシュにあるこのスピリットカードは、\[猿人モンゴクウ\]として扱う/, {kind: "static", text: "トラッシュでは[猿人モンゴクウ]として扱う", steps: [{op: "trashName", v: "猿人モンゴクウ"}]}],
    [/コアステップ以外でボイドからフィールド\/リザーブにコアを置けない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "both", k: "noVoidCore", dur: "static"}]}]],
  "BS10-059": [[/ネクサスがある間、手札にあるこのスピリットカードのコストを4にする/, {kind: "static", steps: [{op: "costmod", c: {t: "count", who: "me", type: "nexus", f: {}, min: 1}, set: 4}]}]],
  "BS10-061": [[/BP合計3000まで相手のスピリットを好きなだけ破壊する/, {steps: [{op: "sel", who: "op", type: "spirit", n: 99, upto: true, chooser: "me", f: {}, sum: {k: "bp", max: 3000}}, {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS10-063": [[/そのスピリットと同じ系統を持つ相手のスピリットすべてを破壊する/, {steps: [{op: "delay", ev: "bp_win", tgt: "self", dur: "battle", steps: [{op: "sel", who: "op", type: "spirit", all: true, chooser: "me", f: {killFam: true}}, {op: "act", what: "destroy", tgt: "sel"}]}]}]],
  "BS10-065": [[/そのスピリット上のコアすべてはボイドに置かれる/, {steps: [{op: "delay", ev: "bp_win", tgt: "self", dur: "battle", steps: [{op: "killCoresVoid"}]}]}]],
  "BS10-066": [[/この効果でそのスピリット上のコアが0個になったとき、1枚ドローする/, {steps: [SEL1("op"), {op: "rmcore", tgt: "sel", n: 2, to: "reserve"}, {op: "count", what: "vanishedNow", per: 1}, {op: "draw", n: 1, mult: true}]}], [/相手の合体していないスピリット上のコア1個を相手のリザーブに置く/, {steps: [SEL1("op", "spirit", {fused: false}), {op: "rmcore", tgt: "sel", n: 1, to: "reserve"}]}]],
  "BS10-070": [[/相手の合体していないスピリットがアタックした時、このスピリットを回復させる/, {kind: "event", trig: null, period: "相手のアタックステップ", ev: {ev: "attack", subj: "op", f: {fused: false}}, text: "相手の合体していないスピリットがアタックした時、このスピリットを回復させる", steps: [{op: "act", what: "untap", tgt: "self"}]}]],
  "BS10-072": [[/『ブロック時』効果すべては、『アタック時』に発揮される/, {steps: [{op: "turnRule", r: {k: "blockAtAttack", who: "me", tgt: "all", f: {}}, text: "このターン中、自分のスピリットの『ブロック時』は『アタック時』に発揮される"}]}]],
  "BS10-073": [[/Lv2の相手のスピリットからブロックされない/, {steps: [{op: "turnRule", r: {k: "unblockBy", who: "me", tgt: "all", f: {}, by: {lv: 2}}, text: "このターン中、自分のスピリットは Lv2 の相手のスピリットからブロックされない"}]}],
    [/BPのかわりにLvを比べ/, {steps: [{op: "battleRule", k: "lvCompare", text: "BP のかわりに Lv を比べる"}]}]],
  "BS10-078": [[/このスピリットは最高Lvとして扱う/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "lvAs", v: "max", dur: "static"}]}]],
  "BS10-079": [[/合体しているスピリットすべては、相手のスピリット\/ネクサス\/マジックの効果では、フィールドから手札に戻らない/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "noOpBounce", f: {fused: true}, dur: "static"}]}]],
  "BS10-080": [[/そのスピリットのLv1BP以下の相手のスピリット1体を破壊する/, {kind: "event", trig: null, period: "自分のメインステップ", ev: {ev: "summoned", subj: "mine", f: {vanilla: true}}, text: "効果の記述を持たない自分のスピリットが召喚された時、そのスピリットのLv1BP以下の相手のスピリット1体を破壊する", steps: [SEL1("op", "spirit", {bpLeEvLv1: true}), {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS10-081": [[/相手のスピリットを破壊した時、その破壊したスピリット1体につき、1枚ドローする/, {kind: "event", trig: null, period: "お互いのアタックステップ", ev: {ev: "destroyed_any", subj: "opsp"}, text: "相手のスピリットを破壊した時、1体につき1枚ドローする", steps: [{op: "draw", n: 1}]}]],
  "BS10-082": [[/「魔影」を持つ自分のスピリットが召喚された時、相手のスピリット1体の上のコアを、1個だけになるように/, {kind: "event", trig: null, ev: {ev: "summoned", subj: "mine", f: {fam: ["魔影"]}}, text: "系統：「魔影」を持つ自分のスピリットが召喚された時、相手のスピリット1体のコアを1個だけになるようにリザーブに置く", steps: [SEL1("op"), {op: "rmcore", tgt: "sel", until: 1, to: "reserve"}]}]],
  "BS10-084": [[/トラッシュにある《合体時》効果を持つスピリットカード1枚を召喚できる/, {kind: "trigger", trig: ["end_self"], text: "自分のエンドステップ：トラッシュの《合体時》効果を持つスピリットカード1枚を召喚できる", steps: [{op: "tsel", f: {text: "《合体時》", braveOk: true}, type: "spirit", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "召喚"}]}]],
  "BS10-085": [[/効果の記述を持たない自分のスピリットがアタックした時、ボイドからコア1個をそのスピリット上に置く/, {kind: "event", trig: null, period: "自分のアタックステップ", ev: {ev: "attack", subj: "mine", f: {vanilla: true}}, text: "効果の記述を持たない自分のスピリットがアタックした時、ボイドからコア1個をそれに置く", steps: [{op: "selev"}, {op: "addcore", from: "void", n: 1, to: "sel"}]}],
    [/効果の記述を持たないスピリットカードすべてに“【神速】/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "me", k: "handShinsoku", f: {vanilla: true}, dur: "static"}]}]],
  "BS10-086": [[/自分のスピリット状態のブレイヴすべてをBP\+2000する/, {kind: "static", steps: [{op: "bpall", f: {brave: true}, d: 2000}]}],
    [/バトル終了時、分離することで、そのスピリットを回復させる/, {kind: "event", trig: null, period: "お互いのアタックステップ", ev: {ev: "battle_end", subj: "mine", f: {fused: true}}, text: "自分の合体しているスピリットのバトル終了時、分離させて、そのスピリットを回復させる", steps: [{op: "may", what: "ブレイヴを分離させて、そのスピリットを回復させる"}, {op: "selev"}, {op: "braveSplit"}, {op: "ifdid"}, {op: "act", what: "untap", tgt: "sel"}]}]],
  "BS10-087": [[/ボイドからコアを自分のリザーブに置かないことで、1枚ドローする/, {kind: "trigger", trig: ["core_self"], text: "自分のコアステップ：ボイドからコアをリザーブに置かないで、1枚ドローできる", steps: [{op: "may", what: "コアステップのコアを置かずに1枚ドローする"}, {op: "coreStepUndo"}, {op: "ifdid"}, {op: "draw", n: 1}]}]],
  "BS10-088": [[/効果の記述を持たない自分のスピリットがブロックした時、ボイドからコア1個をそのスピリット上に置く/, {kind: "event", trig: null, period: "相手のアタックステップ", ev: {ev: "block_ev", subj: "mine", f: {vanilla: true}}, text: "効果の記述を持たない自分のスピリットがブロックした時、ボイドからコア1個をそれに置く", steps: [{op: "selev"}, {op: "addcore", from: "void", n: 1, to: "sel"}]}],
    [/相手のスピリットがアタックした時、効果の記述を持たない自分のスピリットすべては回復する/, {kind: "event", trig: null, period: "相手のアタックステップ", ev: {ev: "attack", subj: "op"}, text: "相手のスピリットがアタックした時、効果の記述を持たない自分のスピリットすべてを回復させる", steps: [{op: "sel", who: "me", type: "spirit", all: true, chooser: "me", f: {vanilla: true}}, {op: "act", what: "untap", tgt: "sel"}]}]],
  "BS10-089": [[/ドローステップ以外で相手がドローしたとき、1枚ドローできる/, {kind: "event", trig: null, period: "相手のターン", ev: {ev: "drew", subj: "opp", notDrawStep: true}, text: "ドローステップ以外で相手がドローした時、1枚ドローできる", steps: [{op: "may", what: "1枚ドローする"}, {op: "draw", n: 1}]}]],
  "BS10-091": [[/コスト2のスピリットすべては、相手のスピリットの効果を受けない/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "armor", v: "赤紫緑白黄青", kinds: ["spirit"], f: {cost: 2}, dur: "static"}]}]],
  "BS10-092": [[/手札にある黄のスピリットカードすべては、自分のフィールドのシンボルに加え、自分のトラッシュにあるカードのシンボルでも/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "me", k: "trashSymPay", v: {f: {color: "黄"}}, dur: "static"}]}],
    [/系統：「神星」\/「光導」\/「星魂」を持つ自分のスピリットが召喚された時、自分のリザーブからコア1個を自分のライフに置く/, {kind: "event", trig: null, period: "自分のメインステップ", ev: {ev: "summoned", subj: "mine", f: {fam: ["神星", "光導", "星魂"]}}, text: "系統：「神星」/「光導」/「星魂」の自分のスピリットが召喚された時、リザーブのコア1個をライフに置く", steps: [{op: "rsv2life", n: 1}]}]],
  "BS10-093": [[/黄のスピリットが相手のスピリットの効果で破壊された時、このターン中、自分のライフは減らされない/, {kind: "event", trig: null, period: "相手のアタックステップ", ev: {ev: "destroyed_any", subj: "mine", f: {color: "黄"}, how: "相手の効果で", srcKinds: ["spirit"]}, text: "自分の黄のスピリットが相手のスピリットの効果で破壊された時、このターン中、自分のライフは減らされない", steps: [{op: "lifeguard", f: {}, max: 0, dur: "turn"}]}]],
  "BS10-094": [[/相手のコスト4以下のスピリットすべてを疲労状態でブロックできる/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "blockTapped", f: {vanilla: true}, af: {costMax: 4}, dur: "static"}]}],
    [/効果の記述を持たない自分のスピリットすべてのLvを、1つ上のものとして扱う/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "lvAs", v: "up", f: {vanilla: true}, dur: "static"}]}]],
  "BS10-096": [[/その破壊したスピリットと同じコストのブレイヴカード1枚を、コストを支払わずに召喚できる/, {steps: [{op: "may", what: "自分のスピリット1体を破壊して、同じコストのブレイヴカードを手札から召喚する"}, SEL1("me"), {op: "selSave"}, {op: "act", what: "destroy", tgt: "sel"}, {op: "ifdid"}, {op: "hsel", f: {brave: true, costEqSel0: true}, type: "spirit", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true}]}]],
  "BS10-100": [[/トラッシュにあるブレイヴカード1枚を手札に戻す/, {steps: [{op: "tsel", f: {brave: true}, type: "spirit", n: 1, upto: false}, {op: "act", what: "bounce", tgt: "sel"}]}]],
  "BS10-101": [[/【不死】を持つ自分のスピリットが破壊された時、相手は、相手のスピリット1体を破壊する/, {steps: [{op: "turnTrig", ev: {ev: "destroyed_any", subj: "mine", f: {kw: "不死"}}, text: "このターン中、【不死】を持つ自分のスピリットが破壊された時、相手は相手のスピリット1体を破壊する", steps: [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "op", f: {}}, {op: "act", what: "destroy", tgt: "sel"}]}]}]],
  "BS10-102": [[/相手のスピリット1体の上のコアを、1個だけになるように相手のリザーブに置く/, {steps: [SEL1("op"), {op: "rmcore", tgt: "sel", until: 1, to: "reserve"}]}]],
  "BS10-105": [[/コスト3以上の自分のスピリット1体を破壊することで、ボイドからコア3個を自分のリザーブに置く/, {steps: [SEL1("me", "spirit", {costMin: 3}), {op: "act", what: "destroy", tgt: "sel"}, {op: "ifdid"}, {op: "addcore", from: "void", n: 3, to: "reserve"}]}]],
  "BS10-107": [[/合体していないスピリットのバトルが終了したとき、アタックステップを終了する/, {steps: [{op: "turnTrig", ev: {ev: "battle_end", subj: "anyF", f: {fused: false}}, text: "このターン中、合体していないスピリットのバトルが終わった時、アタックステップを終える", steps: [{op: "turnRule", r: {k: "attackEnd"}, text: "アタックステップを終える"}]}]}]],
  "BS10-110": [[/BPのかわりにコストを比べ/, {steps: [{op: "battleRule", k: "costCompare", text: "BP のかわりにコストを比べる"}]}]],
  "BS10-113": [[/「闘神」\/「星魂」を持つ自分のスピリットのアタックによって相手のライフを減らした時、相手のデッキの上から10枚を破棄する/, {steps: [{op: "turnTrig", ev: {ev: "life_hit", subj: "mine", f: {fam: ["闘神", "星魂"]}}, text: "このターン中、系統：「闘神」/「星魂」の自分のスピリットのアタックで相手のライフを減らした時、相手のデッキを上から10枚破棄する", steps: [{op: "mill", n: 10}]}]}]],
  "BS10-X01": [[/【超覚醒】/, {kind: "activated", act: ["フラッシュ"], text: "【超覚醒】自分のスピリットのコアを好きなだけこのスピリットに置く。置いたら、このスピリットを回復させる（推定：1体ずつ・何度でも）", kw: "超覚醒", steps: CHOKAKU}], [/このスピリットに置いてあるコアは取り除くことはできない/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "coreLock", dur: "static"}]}],
    [/破壊された相手のスピリットすべての上のコアすべてはボイドに置かれる/, {steps: [{op: "battleRule", k: "deadCoreVoid", text: "このバトル中、破壊された相手のスピリットのコアはボイドに置かれる"}]}]],
  "BS10-X02": [[/このスピリット以外のスピリットすべてのコア1個ずつを持ち主のリザーブに置く/, {steps: [{op: "sel", who: "any", type: "spirit", all: true, chooser: "me", f: {notSelf: true}}, {op: "rmcore", tgt: "sel", n: 1, to: "reserve"}, {op: "count", what: "vanishedNow", per: 1}, {op: "draw", n: 1, mult: true}]}],
    [/持つ自分のスピリット1体につき、お互い、それぞれの手札1枚を破棄する/, {steps: [{op: "count", what: "field", who: "me", type: "spirit", f: {fam: ["光導", "星魂"]}, per: 1}, {op: "hand", who: "op", n: 1, mult: true, to: "trash"}, {op: "hand", who: "me", n: 1, mult: true, to: "trash"}]}]],
  "BS10-X03": [[/相手はスピリット2体でないとブロックできない/, {kind: "event", trig: null, period: "自分のアタックステップ", ev: {ev: "attack", subj: "mine", f: {fam: ["光導", "星魂"]}}, text: "系統：「光導」/「星魂」の自分のスピリットがアタックした時、相手はスピリット2体でないとブロックできない（ブロックされたらどちらか1体とバトル）", steps: [{op: "selev"}, {op: "flag", tgt: "sel", k: "blockPair", v: 1, dur: "battle"}]}],
    [/このスピリットのアタックによって相手のライフを減らした時、相手のライフのコア1個をリザーブに置く/, {steps: [{op: "if", c: {t: "count", who: "me", type: "spirit", f: {fused: true}, min: 1}, skip: 1}, {op: "delay", ev: "life_hit", tgt: "self", dur: "battle", steps: [{op: "life", n: 1, to: "reserve"}]}]}]],
  "BS10-X04": [[/そのスピリットは可能ならば必ずアタックする/, {steps: [SEL1("op", "spirit", {fused: false}), {op: "flag", tgt: "sel", k: "mustAttack", dur: "turn"}]}], [/そのスピリットよりBPの低い相手のスピリットすべてを手札に戻す/, {steps: [{op: "delay", ev: "bp_win", tgt: "self", dur: "battle", steps: [{op: "sel", who: "op", type: "spirit", all: true, chooser: "me", f: {killBpLt: true}}, {op: "act", what: "bounce", tgt: "sel"}]}]}]],
  "BS10-X05": [[/^手札にあるこのスピリットカードは、自分のフィールドのシンボルに加え、自分のトラッシュにあるカードのシンボルでも召喚コストを軽減できる/, {kind: "static", steps: [{op: "costmod", trashSym: true}]}],
    [/マジックカードが出るまで破棄し、そのマジックカードのフラッシュ効果を、コストを支払わずに即時に発揮する/, {steps: [{op: "hsel", f: {}, type: "spirit", n: 1, upto: false}, {op: "act", what: "discard", tgt: "sel"}, {op: "ifdid"}, {op: "selfmillUntil", type: "magic", f: {}, max: 99}, {op: "ifdid"}, {op: "usemagic", timing: "flash"}]}]],
  "BS10-X06": [[/スピリット状態のブレイヴすべてを“コスト5\/系統：「光導・異合」\/①Lv1BP7000”のスピリット状態のブレイヴとして扱う/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "braveAs", v: {cost: 5, fams: ["光導", "異合"], lv1: 1, bp: 7000}, f: {brave: true}, dur: "static"}]}],
    [/このスピリットのコスト以下の相手の合体していないスピリット1体を破壊する/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "grant", f: {fam: ["光導", "星魂"]}, v: {id: 900, granted: true, kind: "trigger", trig: ["attack"], text: "『アタック時』このスピリットのコスト以下の相手の合体していないスピリット1体を破壊する", steps: [SEL1("op", "spirit", {fused: false, costLeSelf: true}), {op: "act", what: "destroy", tgt: "sel"}]}, dur: "static"}]}]],
  "BS10-008": [[/【激突】を持つ自分のスピリットすべてを回復させ、アタックステップとエンドステップを順番に1回ずつ行う/, {kind: "trigger", trig: ["end_self"], once: true, text: "自分のターン終了時、【激突】を持つ自分のスピリットすべてを回復させ、アタックステップとエンドステップをもう1回ずつ行う（ターンに1回）", steps: [{op: "sel", who: "me", type: "spirit", all: true, chooser: "me", f: {kw: "激突"}}, {op: "act", what: "untap", tgt: "sel"}, {op: "extraSteps"}]}]],
  "BS10-058": [[/青のネクサス1つをデッキの下に戻すことで、コストを支払わずに召喚できる/, {kind: "static", text: "自分のメインステップ：自分の青のネクサス1つをデッキの下に戻して、手札のこのカードをコストを支払わずに召喚できる", steps: [{op: "costmod", c: {t: "count", who: "me", type: "nexus", f: {color: "青"}, min: 1}, set: 0, altBottom: {f: {color: "青"}}}]}],
    [/相手の手札1枚を内容を見ないで選ぶ/, {steps: [{op: "peekDiscard", type: "magic", f: {}}]}]],
  "BS10-083": [[/スピリット状態のブレイヴすべてに“【呪撃】/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "grant", f: {brave: true}, dur: "static", v: {id: 900, granted: true, kind: "event", trig: null, kw: "呪撃", ev: {ev: "blocked", subj: "self"}, text: "【呪撃】ブロックされた時、ブロックしている相手のスピリットを指定し、このバトル終了時、それを破壊する",
    steps: [SEL1("op", "spirit", {battle: "ブロック"}), {op: "delay", ev: "battle_end", tgt: "sel", steps: [{op: "act", what: "destroy", tgt: "sel"}]}]}}]}]],
  "BS10-108": [[/『自分のエンドステップ』を3回行うまで、お互い、アタックステップは行えず/, {steps: [{op: "longRule", ks: ["noAttackStep", "noMill", "noLifeCore"], who: "both", ends: 3, text: "お互い、アタックステップは行えず、デッキは破棄されず、ライフにコアを置けない"}]}]],
  // ===== 3期 BS11（2026-12-11）
  "BS11-004": [[/カード名に「太陽」と入っている自分のスピリットが召喚された時、コストを支払わずに召喚できる/, {kind: "event", zone: "trash", trig: null, lv: null, ev: {ev: "summoned", subj: "mine", f: {nameHas: "太陽"}}, text: "カード名に「太陽」と入っている自分のスピリットが召喚された時、トラッシュのこのカードをコストを支払わずに召喚できる", steps: [{op: "may", what: "トラッシュのこのカードをコストを支払わずに召喚する"}, {op: "selSrc"}, {op: "summon", tgt: "sel", how: "召喚", free: true}]}]],
  "BS11-007": [[/バトル終了時、自分のデッキを上から、このスピリットのLvと同じ枚数オープンできる/, {steps: [{op: "delay", ev: "battle_end", tgt: "self", free: true, steps: [{op: "may", what: "デッキを上から、このスピリットのLvと同じ枚数オープンする"}, {op: "open", n: "lv"}, {op: "pick", f: {fam: ["星竜"], costMax: 7}, type: "spirit", n: 99, upto: true, to: "sel"}, {op: "summon", tgt: "sel", how: "召喚", free: true}, {op: "rest", to: "trash"}]}]}]],
  "BS11-008": [[/お互いのフィールドにBP10000以上のスピリットがいるとき、BP10000以上のお互いのスピリットすべてを破壊する/, {steps: [{op: "if", c: {t: "and", a: {t: "count", who: "me", type: "spirit", f: {bpMin: 10000}, min: 1}, b: {t: "count", who: "op", type: "spirit", f: {bpMin: 10000}, min: 1}}, skip: 2}, {op: "sel", who: "any", type: "spirit", all: true, chooser: "me", f: {bpMin: 10000}}, {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS11-011": [[/相手のスピリット2体の上のコア1個ずつを相手のリザーブに置く/, {steps: [{op: "sel", who: "op", type: "spirit", n: 2, upto: false, chooser: "me", f: {}}, {op: "rmcore", tgt: "sel", n: 1, to: "reserve"}]}]],
  "BS11-013": [[/自分のトラッシュにある【不死】を持つスピリットカードすべてに軽減シンボル紫を与える/, {kind: "static", text: "【不死】を持つスピリットカードに軽減シンボル紫を与える（推定：手札にあるときも）", steps: [{op: "flag", tgt: "rule", who: "me", k: "addRed", type: "spirit", f: {kw: "不死"}, v: "紫", dur: "static"}]}]],
  "BS11-014": [[/相手の合体しているスピリット1体のブレイヴ1つを破壊する/, {steps: [SEL1("op", "spirit", {fused: true}), {op: "braveKill"}]}]],
  "BS11-015": [[/相手の合体しているスピリット1体を分離させる。ただし、分離するときのコアの移動は相手が行う/, {steps: [SEL1("op", "spirit", {fused: true}), {op: "braveSplit"}]}]],
  "BS11-016": [[/相手の合体しているスピリットすべてのブレイヴ1つずつを破壊する/, {steps: [{op: "sel", who: "op", type: "spirit", all: true, chooser: "me", f: {fused: true}}, {op: "braveKill"}]}],
    [/自分のスピリットが【不死】の効果で召喚された時、疲労状態の相手のスピリット1体を破壊する/, {kind: "event", trig: null, ev: {ev: "summoned", subj: "mine", f: {via: "fushi"}}, text: "自分のスピリットが【不死】で召喚された時、疲労状態の相手のスピリット1体を破壊する", steps: [SEL1("op", "spirit", {state: "tapped"}), {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS11-017": [[/このスピリットをコスト\+3する/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "costPlus", v: 3, dur: "static"}]}]],
  "BS11-018": [[/【神速】を持つスピリットカードと、【神速】を持つブレイヴカードすべてに、軽減シンボル緑緑を与える/, {kind: "static", text: "手札の【神速】を持つスピリット／ブレイヴカードに軽減シンボル緑緑を与える", steps: [{op: "flag", tgt: "rule", who: "me", k: "addRed", type: "spirit", f: {kw: "神速"}, v: "緑緑", dur: "static"}]}]],
  "BS11-019": [[/このスピリット以外の系統：「星魂」を持つ自分のスピリット1体の上に置く/, {steps: [{op: "addcore", from: "void", n: 1, to: "reserve"}, SEL1("me", "spirit", {fam: ["星魂"], notSelf: true}), {op: "addcore", from: "void", n: 1, to: "sel"}]}]],
  "BS11-020": [[/自分の手札にあるブレイヴカード1枚を、このスピリットに直接合体するように召喚できる/, {steps: [{op: "hsel", f: {brave: true}, type: "spirit", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "召喚", fuse: "self"}]}]],
  "BS11-023": [[/相手がデッキからカードをドローしたとき、このスピリットを回復させる/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "untapOnOpDraw", dur: "static"}]}]],
  "BS11-027": [[/^\[Lv1-2\]自分のフィールドにネクサスが1つだけある間、このスピリットは、アタックできず/, {kind: "static", text: "自分のネクサスが1つだけの間、アタックできず、相手のスピリット/ネクサス/マジックの効果を受けない", steps: [{op: "if", c: {t: "and", a: {t: "count", who: "me", type: "nexus", f: {}, min: 1}, b: {t: "count", who: "me", type: "nexus", f: {}, max: 1}}, skip: 2}, {op: "flag", tgt: "self", k: "noAttack", dur: "static"}, {op: "flag", tgt: "self", k: "armor", v: "赤紫緑白黄青", kinds: ["spirit", "nexus", "magic"], dur: "static"}]}],
    [/^\[Lv2\]自分のフィールドにネクサスが1つだけある間、そのネクサスは破壊されない/, {kind: "static", steps: [{op: "if", c: {t: "and", a: {t: "count", who: "me", type: "nexus", f: {}, min: 1}, b: {t: "count", who: "me", type: "nexus", f: {}, max: 1}}, skip: 1}, {op: "flag", tgt: "rule", who: "me", k: "nexusNoDestroy", v: {}, dur: "static"}]}]],
  "BS11-030": [[/このターン中、指定された合体しているスピリットはアタックできない/, ab => ({steps: ab.steps.filter(t => t.op !== "note").concat([{op: "flag", tgt: "sel", k: "noAttack", dur: "turn"}])})]],
  "BS11-031": [[/このスピリットは、相手のスピリット\/マジックの効果を受けない/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "armor", v: "赤紫緑白黄青", kinds: ["spirit", "magic"], dur: "static"}]}]],
  "BS11-032": [[/この効果でコスト4以下のスピリットを手札に戻したとき、系統：「光導」\/「神星」を持つ自分のスピリット1体を回復させる/, {text: "相手のスピリット1体を手札に戻す。コスト4以下を戻したら（ターンに1回）、系統：「光導」/「神星」の自分のスピリット1体を回復させる", steps: [SEL1("op"), {op: "act", what: "bounce", tgt: "sel"}, {op: "if", c: {t: "and", a: {t: "sel_f", f: {costMax: 4}}, b: {t: "uses_lt", key: "u032", n: 1}}, skip: 3}, {op: "useMark", key: "u032"}, SEL1("me", "spirit", {fam: ["光導", "神星"], state: "tapped"}), {op: "act", what: "untap", tgt: "sel"}]}]],
  "BS11-034": [[/このスピリットが相手のスピリットの効果で破壊された時、シンボル2つ以上の相手の合体しているスピリットすべてを分離させる/, {kind: "trigger", trig: ["destroyed"], text: "相手のスピリットの効果で破壊された時、シンボル2つ以上の相手の合体しているスピリットすべてを分離させる", steps: [{op: "if", c: {t: "died_opfx", srcKind: "spirit"}, skip: 2}, {op: "sel", who: "op", type: "spirit", all: true, chooser: "me", f: {fused: true, symMin: 2}}, {op: "braveSplit"}]}]],
  "BS11-036": [[/自分の手札にあるマジックカード3枚までをオープンして手元に置くことで、オープンしたカード1枚につき、1枚ドローする/, {steps: [{op: "hsel", f: {}, type: "magic", n: 3, upto: true, reveal: true}, {op: "temoto", act: "put"}, {op: "count", what: "sel", per: 1}, {op: "draw", n: 1, mult: true}]}]],
  "BS11-037": [[/相手は、相手のリザーブのコア1個を相手のトラッシュに置かなければブロックできない/, {steps: [{op: "flag", tgt: "self", k: "blockTax", v: 1, dur: "battle"}]}]],
  "BS11-038": [[/コスト6\/7のスピリットカードが出るまで破棄できる/, {steps: [{op: "may", what: "コスト6/7のスピリットカードが出るまでデッキを破棄する（上限6枚）"}, {op: "selfmillUntil", type: "spirit", f: {costIn: [6, 7]}, max: 6}, {op: "ifdid"}, {op: "summon", tgt: "sel", how: "召喚", free: true, noTrig: true}]}]],
  "BS11-039": [[/^手札にあるこのスピリットカードは、自分のフィールドのシンボルに加え、自分のトラッシュにあるカードのシンボルでも召喚コストを軽減できる/, {kind: "static", steps: [{op: "costmod", trashSym: true}]}],
    [/自分がスピリットカードを召喚するとき、このスピリットのシンボルを黄のシンボル3つにする/, {kind: "static", text: "自分のメインステップの間、このスピリットのシンボルを黄のシンボル3つにする（推定：召喚のときに効く）", steps: [{op: "flag", tgt: "self", k: "symSet", v: ["黄", "黄", "黄"], dur: "static"}]}]],
  "BS11-040": [[/自分がマジックカードを使用した時、このスピリットを回復させる/, {kind: "event", trig: null, period: "アタック中", ev: {ev: "magic", subj: "me"}, text: "アタック中、自分がマジックカードを使用した時、このスピリットを回復させる", steps: [{op: "act", what: "untap", tgt: "self"}]}]],
  "BS11-042": [[/自分のスピリットの【粉砕】の効果で相手のトラッシュにスピリットカードが1枚以上置かれたとき/, {kind: "event", trig: null, ev: {ev: "milled", subj: "opp", funsai: true, spMin: 1}, text: "自分の【粉砕】で相手のスピリットカードが1枚以上破棄された時、自分のスピリット1体にボイドからコア1個を置く", steps: [SEL1("me"), {op: "addcore", from: "void", n: 1, to: "sel"}]}]],
  "BS11-043": [[/このスピリットは、相手のコスト5以下のスピリットすべてを疲労状態でブロックできる/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "blockTapped", af: {costMax: 5}, dur: "static"}]}]],
  "BS11-045": [[/お互い、ターンに1回しかマジックの効果を使えない/, "お互い、ターンに1回しかマジックの効果を使用できない"],
    [/その破棄されたカードと同じコストの相手のスピリット1体を破壊する/, ab => ({steps: ab.steps.filter(t => t.op !== "note").concat([SEL1("op", "spirit", {costEqMilled: true}), {op: "act", what: "destroy", tgt: "sel"}])})]],
  "BS11-047": [[/自分のコスト7以上のスピリットすべてのLvを、そのスピリットが持つ最高Lvとして扱う/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "lvAsAll", v: "max", f: {costMin: 7}, dur: "static"}]}]],
  "BS11-049": [[/このターン中、相手のスピリットすべては、【装甲】をないものとして扱い、新たに得ることもない/, {steps: [{op: "turnRule", r: {k: "noArmor", who: "op"}, text: "このターン中、相手のスピリットは【装甲】をないものとして扱う"}]}]],
  "BS11-050": [[/このスピリットがブロックされたとき、コア3個以下の相手のスピリット1体を破壊する/, {kind: "event", trig: null, period: "アタック中", ev: {ev: "blocked", subj: "self"}, text: "アタック中、ブロックされた時、コア3個以下の相手のスピリット1体を破壊する", steps: [SEL1("op", "spirit", {coresMax: 3}), {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS11-051": [[/その中の1枚を手札に加え、もう1枚は破棄する/, ab => ({steps: ab.steps.filter(t => t.op !== "note").concat([{op: "pick", f: {}, type: null, n: 1, upto: false, to: "hand"}, {op: "rest", to: "trash"}])})]],
  "BS11-052": [[/このスピリットのシンボル1つにつき、相手のスピリット1体を指定する。それのコア1個をリザーブに置く/, {steps: [{op: "count", what: "selfsym", per: 1}, {op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {}, nMult: true}, {op: "rmcore", tgt: "sel", n: 1, to: "reserve"}]}]],
  "BS11-054": [[/色1色を指定する。このターン中、指定した色のスピリットにブロックされたとき、このスピリットを回復させる/, {steps: [{op: "pickcolor", all6: true}, {op: "turnTrig", ev: {ev: "blocked", subj: "src", byF: {color: "$color"}}, text: "このターン中、指定した色のスピリットにブロックされた時、このスピリットを回復させる", steps: [{op: "act", what: "untap", tgt: "self"}]}]}]],
  "BS11-055": [[/指定したスピリットは、次の『相手のリフレッシュステップ』で回復できない/, ab => ({steps: ab.steps.filter(t => t.op !== "note").concat([{op: "skipRefresh"}])})],
    [/このスピリットは、相手のブレイヴの効果を受けない/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "armor", v: "赤紫緑白黄青", kinds: ["brave"], dur: "static"}]}]],
  "BS11-056": [[/このスピリットがBP比べで相手のスピリットだけを破壊した時、相手のスピリット\/ネクサス、どれか1つを手札に戻す/, {steps: [{op: "delay", ev: "bp_win", tgt: "self", dur: "battle", steps: [{op: "sel", who: "op", type: "both", n: 1, upto: false, chooser: "me", f: {}}, {op: "act", what: "bounce", tgt: "sel"}]}]}]],
  "BS11-057": [[/このターン中、相手のコスト4\/6\/8のスピリットすべてはブロックできない/, {steps: [{op: "turnRule", r: {k: "noBlock", who: "op", tgt: "all", f: {costIn: [4, 6, 8]}}, text: "このターン中、相手のコスト4/6/8のスピリットはブロックできない"}]}]],
  "BS11-058": [[/それがマジックカードなら、そのカードのフラッシュ効果を、コストを支払わずに即時に使用できる/, {text: "デッキの上から1枚をオープンできる。マジックならフラッシュ効果をコストを支払わずに使用する（推定：自動で使う）。ほかは手札に加える", steps: [{op: "may", what: "デッキの上から1枚をオープンする"}, {op: "open", n: 1}, {op: "pick", f: {}, type: null, n: 1, upto: false, to: "sel", auto: true}, {op: "if", c: {t: "sel_kind", kind: "magic"}, skip: 1}, {op: "usemagic", timing: "flash", fromOpen: true}, {op: "rest", to: "hand"}]}]],
  "BS11-060": [[/このバトル中、相手は、このスピリットの効果で破棄したカードと同じ色の手札のカードを使えない/, ab => ({steps: ab.steps.filter(t => t.op !== "note").concat([{op: "battleRule", k: "handBanColor", text: "このバトル中、相手は破棄したカードと同じ色の手札のカードを使えない"}])})]],
  "BS11-063": [[/自分の合体しているスピリットすべては、アタックするとき疲労状態の相手のスピリット1体を指定し、そのスピリットにアタックできる/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "grant", f: {fused: true}, v: {id: 900, granted: true, kind: "trigger", trig: ["attack"], text: "『アタック時』疲労状態の相手のスピリット1体を指定し、そのスピリットにアタックできる", steps: [{op: "sel", who: "op", type: "spirit", n: 1, upto: true, chooser: "me", f: {state: "tapped"}}, {op: "designate"}]}, dur: "static"}]}]],
  "BS11-064": [[/自分のスピリットが破壊された時、そのスピリットをコスト3\/4のスピリットとしても扱う/, {kind: "static", ev: null, text: "破壊された自分のスピリットを、コスト3/4のスピリットとしても扱う", steps: [{op: "flag", tgt: "rule", who: "me", k: "deadCostAlso", v: [3, 4], dur: "static"}]}],
    [/相手のスピリットが合体したとき、その合体しているスピリットは疲労する/, {kind: "event", trig: null, ev: {ev: "fused", subj: "op"}, text: "相手のスピリットが合体した時、そのスピリットを疲労させる", steps: [{op: "selev"}, {op: "act", what: "tap", tgt: "sel"}]}]],
  "BS11-065": [[/お互い、ドローできず、手札を破棄できない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "both", k: "noDraw", dur: "static"}, {op: "flag", tgt: "rule", who: "both", k: "noHandDiscard", dur: "static"}]}],
    [/自分のスピリットが【神速】の効果で召喚された時、相手のスピリット1体を疲労させる/, {kind: "event", trig: null, ev: {ev: "summoned", subj: "mine", f: {via: "shinsoku"}}, text: "自分のスピリットが【神速】で召喚された時、相手のスピリット1体を疲労させる", steps: [SEL1("op"), {op: "act", what: "tap", tgt: "sel"}]}]],
  "BS11-066": [[/自分の緑のネクサスが破壊された時、このネクサス上のコア1個を自分のトラッシュに置くことで/, {kind: "event", trig: null, ev: {ev: "destroyed_any", subj: "mine", f: {color: "緑", kindIs: "nexus"}}, text: "自分の緑のネクサスが破壊された時、このネクサスのコア1個をトラッシュに置いて、そのネクサスを同じ状態で戻せる", steps: [{op: "may", what: "このネクサスのコア1個をトラッシュに置いて、破壊されたネクサスを同じ状態で戻す"}, {op: "rmcore", tgt: "self", n: 1, to: "trash"}, {op: "ifdid"}, {op: "revive", tgt: "ev"}]}],
    [/自分のスピリットが破壊された時、このネクサス上のコア3個をトラッシュに置くことで、そのスピリットを疲労状態で自分のフィールドに戻す/, {text: "自分のスピリットが破壊された時、このネクサスのコア3個をトラッシュに置いて、そのスピリットを疲労状態で戻せる（推定：破壊されたときのコアで）", steps: [{op: "if", c: {t: "self_cores_ge", n: 3}, skip: 4}, {op: "may", what: "このネクサスのコア3個をトラッシュに置いて、破壊されたスピリットを疲労状態で戻す"}, {op: "rmcore", tgt: "self", n: 3, to: "trash"}, {op: "ifdid"}, {op: "revive", tgt: "ev", mode: "all", tapped: true}]}]],
  "BS11-067": [[/このネクサス上のコア3個をトラッシュに置くことで、ただちにバトルを終了させる/, {steps: [{op: "if", c: {t: "self_cores_ge", n: 3}, skip: 2}, {op: "rmcore", tgt: "self", n: 3, to: "trash"}, {op: "endbattle"}]}]],
  "BS11-068": [[/相手の合体していないスピリットがアタックした時、ボイドからコア1個を、系統：「空魚」\/「星魂」を持つ自分のスピリット1体の上に置く/, {kind: "event", trig: null, ev: {ev: "attack", subj: "op", f: {fused: false}}, text: "相手の合体していないスピリットがアタックした時、系統：「空魚」/「星魂」の自分のスピリット1体にボイドからコア1個を置く", steps: [SEL1("me", "spirit", {fam: ["空魚", "星魂"]}), {op: "addcore", from: "void", n: 1, to: "sel"}]}]],
  "BS11-069": [[/自分のネクサスすべてが黄の間、自分のネクサスすべては破壊されない/, {kind: "static", steps: [{op: "if", c: {t: "all", who: "me", type: "nexus", f: {color: "黄"}}, skip: 1}, {op: "flag", tgt: "rule", who: "me", k: "nexusNoDestroy", v: {}, dur: "static"}]}]],
  "BS11-071": [[/それがコスト3以下なら、相手のスピリット1体を疲労させる/, ab => ({steps: ab.steps.map(t => t.op === "ask" ? {op: "if", c: {t: "milled_f", f: {costMax: 3}}, skip: t.skip} : t)})]],
  "BS11-072": [[/お互い、ボイドからライフにコアを置けない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "both", k: "noVoidLife", dur: "static"}]}],
    [/効果と『召喚時』効果は発揮されない/, {kind: "static", trig: null, text: "相手のメインステップの間、お互いの『召喚時』効果は発揮されない", steps: [{op: "flag", tgt: "rule", who: "both", k: "noSummonTrig", dur: "static"}]}]],
  "BS11-073": [[/色1色を指定する。指定した色のネクサスすべてを破壊する/, {steps: [{op: "pickcolor", all6: true}, {op: "sel", who: "any", type: "nexus", all: true, chooser: "me", f: {ctxColor: true}}, {op: "act", what: "destroy", tgt: "sel"}, {op: "count", what: "selGone", per: 1}, {op: "draw", n: 1, mult: true}]}]],
  "BS11-075": [[/自分の手札にあるスピリットカード1枚かブレイヴカード1枚を破棄することで/, {steps: [{op: "hsel", f: {braveOk: true}, type: "spirit", n: 1, upto: true}, {op: "act", what: "discard", tgt: "sel"}, {op: "ifdid"}, SEL1("op"), {op: "rmcore", tgt: "sel", n: 2, to: "reserve"}]}]],
  "BS11-076": [[/自分のスピリット1体を破壊することで、相手は、コスト合計がその破壊したスピリットのコスト以上になるように/, {text: "自分のスピリット1体を破壊して、相手はコスト合計がそのコスト以上になるように自分のスピリットを破壊する（推定：相手の選び方は自動）", steps: [SEL1("me"), {op: "selSave"}, {op: "act", what: "destroy", tgt: "sel"}, {op: "ifdid"}, {op: "opCostSumKill"}, {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS11-078": [[/自分のスピリット状態のブレイヴ1体を、自分のスピリット1体に合体させる/, {steps: [SEL1("me", "spirit", {brave: true}), {op: "fuseTo", from: "sel"}]}]],
  "BS11-079": [[/このターン中、この効果で回復した、合体しているスピリット以外のスピリットはアタックできない/, {steps: [{op: "sel", who: "me", type: "spirit", all: true, chooser: "me", f: {state: "tapped", fused: false}}, {op: "act", what: "untap", tgt: "sel"}, {op: "flag", tgt: "sel", k: "noAttack", dur: "turn"}, {op: "sel", who: "me", type: "spirit", all: true, chooser: "me", f: {state: "tapped"}}, {op: "act", what: "untap", tgt: "sel"}]}]],
  "BS11-080": [[/相手のスピリット\/マジックの効果と、相手のコスト4以上のスピリットのアタックでは、自分のライフは0にならない/, {steps: [{op: "turnRule", r: {k: "lifeNoZero", who: "me", v: {fxKinds: ["spirit", "magic"], atkCostMin: 4}}, text: "このターン中、相手のスピリット/マジックの効果と、相手のコスト4以上のスピリットのアタックでは、自分のライフは0にならない"}]}]],
  "BS11-082": [[/効果の記述を持つ相手のスピリットすべてはアタックとブロックができず、相手は黄以外の手札のカードを使えない/, {steps: [{op: "turnRule", r: {k: "noAttack", who: "op", tgt: "all", f: {notVanilla: true}}, text: "このターン中、効果の記述を持つ相手のスピリットはアタックできない"}, {op: "turnRule", r: {k: "noBlock", who: "op", tgt: "all", f: {notVanilla: true}}, text: "このターン中、効果の記述を持つ相手のスピリットはブロックできない"}, {op: "turnRule", r: {k: "handColorOnly", who: "op", v: "黄"}, text: "このターン中、相手は黄以外の手札のカードを使えない"}]}]],
  "BS11-083": [[/「ブロックされない」効果を持つ相手のスピリットすべてを破壊する/, {steps: [{op: "sel", who: "op", type: "spirit", all: true, chooser: "me", f: {text: "ブロックされない"}}, {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS11-084": [[/【粉砕】を持つ自分のスピリットすべては、相手のスピリットすべてを疲労状態でブロックできる/, {steps: [{op: "turnRule", r: {k: "blockTapped", who: "me", tgt: "all", f: {kw: "粉砕"}}, text: "このターン中、【粉砕】を持つ自分のスピリットは疲労状態でブロックできる"}]}]],
  "BS11-X01": [[/このスピリットがBP比べで相手のスピリットだけを破壊した時、相手のスピリット\/ネクサス、どれか1つを破壊する/, {steps: [{op: "delay", ev: "bp_win", tgt: "self", dur: "battle", steps: [{op: "sel", who: "op", type: "both", n: 1, upto: false, chooser: "me", f: {}}, {op: "act", what: "destroy", tgt: "sel"}]}]}]],
  "BS11-X02": [[/このスピリットは合体できない/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "noFuse", dur: "static"}]}],
    [/相手の合体しているスピリット1体を指定し、その合体しているスピリットにアタックできる/, {steps: [{op: "sel", who: "op", type: "spirit", n: 1, upto: true, chooser: "me", f: {fused: true}}, {op: "designate"}]}],
    [/相手の合体しているスピリットとバトルしたとき、このスピリットをBP\+10000する/, {kind: "static", trig: null, period: "アタック/ブロック中", text: "相手の合体しているスピリットとバトルしている間、このスピリットをBP+10000する", steps: [{op: "if", c: {t: "battle_foe_f", f: {fused: true}}, skip: 1}, {op: "bp", tgt: "self", d: 10000, dur: "static"}]}],
    [/相手は、ブレイヴをスピリット状態にできない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "op", k: "noBraveSpirit", dur: "static"}]}]],
  "BS11-X03": [[/自分のライフが3以下なら、手札にあるこのスピリットカードのコストを4にする/, {kind: "static", steps: [{op: "costmod", c: {t: "life_le", n: 3}, set: 4}]}]],
  "BS11-X04": [[/合体していないスピリットは1体しか回復できない。また、ネクサスすべては回復できない/, {kind: "static", period: null, text: "お互いのリフレッシュステップ：合体していないスピリットは1体しか回復できず、ネクサスは回復できない（推定：コストの高いものを回復）", steps: [{op: "flag", tgt: "rule", who: "both", k: "refreshOne", dur: "static"}, {op: "flag", tgt: "rule", who: "both", k: "nexusNoRefresh", dur: "static"}]}],
    [/相手の合体しているスピリットすべては回復できない/, {kind: "static", period: null, text: "相手のリフレッシュステップ：相手の合体しているスピリットは回復できない", steps: [{op: "flag", tgt: "all", who: "op", k: "noRefresh", f: {fused: true}, dur: "static"}]}]],
  "BS11-X05": [[/系統：「神星」\/「光導」\/「星魂」を持つ自分のスピリットが手札から召喚された時、自分のデッキの上から1枚をオープンする/, {kind: "event", trig: null, ev: {ev: "summoned", subj: "mine", f: {fam: ["神星", "光導", "星魂"], fromHand: true}}, text: "系統：「神星」/「光導」/「星魂」の自分のスピリットが手札から召喚された時、デッキの上から1枚をオープンし、スピリット/ブレイヴならコストを支払わずに召喚、ほかは手札に加える", steps: [{op: "open", n: 1}, {op: "pick", f: {braveOk: true}, type: "spirit", n: 1, upto: false, to: "sel", auto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true}, {op: "rest", to: "hand"}]}],
    [/自分がコストを支払ってマジックの効果を使用したとき、その効果発揮後、自分のマジックカード1枚をコストを支払わずに使用できる/, {kind: "event", trig: null, ev: {ev: "magic", subj: "me", paid: true}, text: "自分がコストを支払ってマジックを使用した時、手札のマジックカード1枚をコストを支払わずに使用できる（ターンに2回）", steps: [{op: "if", c: {t: "uses_lt", key: "x05", n: 2}, skip: 4}, {op: "hsel", f: {}, type: "magic", n: 1, upto: true}, {op: "ifdid"}, {op: "useMark", key: "x05"}, {op: "usemagic", timing: "auto"}]}]],
  "BS11-X06": [[/このスピリットの【粉砕】で相手のデッキからスピリットカードが破棄されたとき、このスピリットを回復させる/, {kind: "event", trig: null, period: "アタック中", ev: {ev: "milled", subj: "opp", funsai: true, srcSelf: true, spMin: 1}, text: "アタック中、このスピリットの【粉砕】で相手のスピリットカードが破棄された時、このスピリットを回復させる", steps: [{op: "act", what: "untap", tgt: "self"}]}],
    [/このスピリットが回復状態の間、相手のライフを減らせない/, {kind: "static", trig: null, period: "アタック中", text: "アタック中、このスピリットが回復状態の間、相手のライフを減らせない", steps: [{op: "if", c: {t: "self_state", up: true}, skip: 1}, {op: "flag", tgt: "self", k: "noLife", dur: "static"}]}]],
  // ---- 3期 BS12（星座編 第2章）----
  "BS12-003": [[/このスピリットのBP以下の相手のスピリット、どちらか1つを破壊する/, {text: "このスピリットのBP（破壊されたときのBP）以下の相手のスピリット/ブレイヴ1つを破壊する", steps: [SEL1("op", "spirit", {bpLeSelf: true}), {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS12-004": [[/自分のスピリット状態のブレイヴ1体につき、このスピリットをBP\+2000する/, {steps: [{op: "count", what: "field", who: "me", type: "spirit", f: {brave: true}, per: 1}, {op: "bp", tgt: "self", d: 2000, mult: true, dur: "turn"}]}],
    [/自分のスピリット状態のブレイヴすべてをBP\+3000する/, {kind: "static", steps: [{op: "bpall", f: {brave: true}, d: 3000}]}]],
  "BS12-005": [[/相手によって自分のスピリットが破壊された時、自分の手札にあるブレイヴカード1枚/, {kind: "event", trig: null, ev: {ev: "destroyed_any", subj: "mine", f: {}, how: "相手によって"}, text: "相手によって自分のスピリットが破壊された時、手札のブレイヴカード1枚をコストを支払わずにスピリット状態で召喚できる。Lv2以上なら、そのとき1枚ドローする", steps: [{op: "hsel", f: {brave: true}, type: "spirit", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true}, {op: "if", c: {t: "and", a: {t: "did"}, b: {t: "self_lv", min: 2}}, skip: 1}, {op: "draw", n: 1}]}],
    [/このスピリットの効果でブレイヴが召喚された時、1枚ドローする/, {kind: "static", steps: [], text: "このスピリットの効果でブレイヴが召喚された時、1枚ドローする（上の効果の中で行う）"}]],
  "BS12-006": [[/シンボルを持たない自分のスピリット状態のブレイヴすべてと、シンボル1つを持つ自分の合体しているスピリットすべてに、赤のシンボル1つを追加する/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "sym", v: "赤", f: {brave: true, symEq: 0}, dur: "static"}, {op: "flag", tgt: "all", who: "me", k: "sym", v: "赤", f: {fused: true, symEq: 1}, dur: "static"}]}]],
  "BS12-007": [[/シンボル1つを持つ相手のスピリット2体を破壊する/, {steps: [{op: "sel", who: "op", type: "spirit", n: 2, upto: false, chooser: "me", f: {symEq: 1}}, {op: "act", what: "destroy", tgt: "sel"}]}],
    [/シンボル2つを持つ相手のスピリット1体を破壊する/, {steps: [SEL1("op", "spirit", {symEq: 2}), {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS12-008": [[/相手のフィールドで最もBPの高いスピリット1体を指定し、そのスピリットにアタックできる/, {steps: [{op: "sel", who: "op", type: "spirit", n: 1, upto: true, chooser: "me", f: {bpTopOp: true}}, {op: "designate"}]}]],
  "BS12-011": [[/相手がオープンして手元に置いてあるカードすべてを破棄し/, {steps: [{op: "temoto", act: "discard", who: "op"}, {op: "coreTake", who: "op", from: ["fieldAll", "reserve"], n: 1, mult: true, to: "void"}]}],
    [/このスピリットが相手のスピリット\/マジックの効果で疲労した時/, {kind: "event", trig: null, ev: {ev: "tapped", subj: "self", byOp: true}, text: "このスピリットが相手の効果で疲労した時、相手のスピリット1体のコア1個を相手のトラッシュに置く", steps: [SEL1("op"), {op: "rmcore", tgt: "sel", n: 1, to: "trash"}]}]],
  "BS12-012": [[/このスピリットのコアを好きなだけ自分のトラッシュに置くことで/, {text: "シンボル2つを持つ相手の合体しているスピリットを好きなだけ選び、1体につきこのスピリットのコア1個を自分のトラッシュに置いて、それのコア1個を相手のトラッシュに置く", steps: [{op: "sel", who: "op", type: "spirit", n: 99, upto: true, chooser: "me", f: {fused: true, symEq: 2}}, {op: "ifdid"}, {op: "count", what: "sel", per: 1}, {op: "rmcore", tgt: "self", n: 1, mult: true, to: "trash"}, {op: "rmcore", tgt: "sel", n: 1, to: "trash"}]}],
    [/このスピリットは、相手のスピリット\/ネクサス\/マジックの効果では疲労しない/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "noOpTap", dur: "static"}]}]],
  "BS12-014": [[/その破壊されたスピリット1体につき、1枚ドローする/, {steps: [{op: "draw", n: 1}]}]],
  "BS12-015": [[/自分のフィールドのコア3個をボイドに置くことで、相手のフィールドのコア4個をボイドに置く/, {steps: [{op: "may", what: "自分のフィールドのコア3個をボイドに置いて、相手のフィールドのコア4個をボイドに置く"}, {op: "coreTake", who: "me", from: ["fieldAll"], n: 3, to: "void", need: true}, {op: "coreTake", who: "op", from: ["fieldAll"], n: 4, to: "void"}]}],
    [/お互い、それぞれのスピリット1体を指定する。指定されなかったスピリットすべてを破壊する/, {steps: [{op: "sel", who: "me", type: "spirit", n: 1, upto: false, chooser: "me", f: {}}, {op: "mark", k: "keep"}, {op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "op", f: {}}, {op: "mark", k: "keep"}, {op: "sel", who: "any", type: "spirit", all: true, chooser: "me", f: {unmarked: "keep"}}, {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS12-016": [[/手札にあるこのスピリットカードのコストを3にする/, {kind: "static", steps: [{op: "costmod", c: {t: "trash_count", who: "me", f: {fam: ["無魔"]}, type: "spirit", min: 5}, set: 3}]}],
    [/コスト合計13まで自分のトラッシュにある/, {steps: [{op: "tsel", f: {fam: ["無魔"]}, type: "spirit", n: 99, upto: true, sum: {max: 13}}, {op: "act", what: "bounce", tgt: "sel"}]}]],
  "BS12-019": [[/バトルしている相手の合体しているスピリット1体のブレイヴ1つを分離させ/, {steps: [SEL1("op", "spirit", {fused: true, battle: "バトル"}), {op: "braveSplit"}]}]],
  "BS12-020": [[/シンボル2つを持つ合体しているスピリットのアタックでは、お互いのライフは減らされない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "both", k: "lifeGuardF", f: {fused: true, symEq: 2}, dur: "static"}]}],
    [/自分のターンの最初のアタックのとき、このスピリットを回復させる/, {steps: [{op: "if", c: {t: "attacks_eq", n: 1}, skip: 1}, {op: "act", what: "untap", tgt: "self"}]}]],
  "BS12-022": [[/カード名に「太陽」と入っている自分のスピリット上に置いてあるコアは取り除くことができない/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "noOpCoreMove", f: {nameHas: "太陽"}, dur: "static"}]}]],
  "BS12-023": [[/自分のスピリットが、相手のスピリット\/マジックの効果で破壊された時、【暴風】を持つ自分のスピリットすべてを回復させる/, {kind: "event", trig: null, ev: {ev: "destroyed_any", subj: "mine", f: {}, how: "相手の効果で"}, text: "自分のスピリットが相手の効果で破壊された時、【暴風】を持つ自分のスピリットすべてを回復させる", steps: [{op: "sel", who: "me", type: "spirit", all: true, chooser: "me", f: {kw: "暴風"}}, {op: "act", what: "untap", tgt: "sel"}]}]],
  "BS12-024": [[/自分の手札のブレイヴカード1枚と緑のスピリットカード1枚をコストを支払わずに召喚できる/, {steps: [{op: "hsel", f: {brave: true}, type: "spirit", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true}, {op: "hsel", f: {color: "緑"}, type: "spirit", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true}]}],
    [/系統：「神星」\/「星魂」を持つ自分のスピリットすべては、BPを比べ相手のスピリットだけを破壊したとき回復する/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "bpWinUntap", f: {fam: ["神星", "星魂"]}, dur: "static"}]}]],
  "BS12-027": [[/すべてを紫\/緑のスピリットとしても扱う/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "colorAs", v: "紫緑", f: {nameIn: ["月光神龍ルナテック・ストライクヴルム"]}, dur: "static"}]}]],
  "BS12-028": [[/自分の白のスピリットすべては、相手のブレイヴの効果を受けない/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "armor", v: "赤紫緑白黄青", kinds: ["brave"], f: {color: "白"}, dur: "static"}]}]],
  "BS12-031": [[/自分のスピリットすべてにこのスピリットが持つ【装甲】を与える/, {kind: "static", text: "自分のスピリットすべてに【装甲：緑】を与える", steps: [{op: "flag", tgt: "all", who: "me", k: "armor", v: "緑", kws: ["装甲"], f: {}, dur: "static"}]}]],
  "BS12-032": [[/このスピリットの【氷壁】の効果を使用したとき/, {kind: "static", text: "【氷壁】を使ったとき、このスピリットのコア1個を自分のトラッシュに置いて回復する（推定：Lv1を保てるなら必ず行う）", steps: [{op: "flag", tgt: "self", k: "hyouhekiUntap", dur: "static"}]}]],
  "BS12-034": [[/系統：「歌鳥」を持つ自分のスピリットすべてに、系統：「星魂」を与える/, {steps: [{op: "turnRule", r: {k: "famGive", who: "me", from: ["歌鳥"], v: "星魂"}, text: "このターン中、系統：「歌鳥」を持つ自分のスピリットに系統：「星魂」を与える"}]}]],
  "BS12-035": [[/このスピリット上からコア1個を自分のライフに置ける/, {text: "このスピリットにあったコア1個を自分のライフに置ける（推定：リザーブに戻ったコアから置く）", steps: [{op: "may", what: "このスピリットにあったコア1個をライフに置く"}, {op: "rsv2life", n: 1}]}]],
  "BS12-036": [[/バトルしている相手の合体しているスピリット1体のシンボル1つにつき、このスピリットをBP\+3000する/, {steps: [{op: "count", what: "foeSym", fused: true, per: 1}, {op: "bp", tgt: "self", d: 3000, mult: true, dur: "turn"}]}]],
  "BS12-037": [[/シンボル2つを持つ相手のスピリットがアタックした時、そのバトルの間、そのスピリットのLv1\/Lv2\/Lv3BPを2000として扱う/, {kind: "event", trig: null, ev: {ev: "attack", subj: "op", f: {symEq: 2}}, text: "シンボル2つを持つ相手のスピリットがアタックした時、そのバトルの間、そのスピリットのBPを2000として扱う", steps: [{op: "selev"}, {op: "flag", tgt: "sel", k: "bpSet", v: 2000, dur: "battle"}]}],
    [/自分のフィールドからコア1個を自分のライフに置ける/, {steps: [{op: "may", what: "自分のフィールドのコア1個をライフに置く"}, {op: "coreTake", who: "me", from: ["fieldAll"], n: 1, to: "life", need: true}]}]],
  "BS12-038": [[/このターン中、指定された相手のスピリットすべてはブロックできない/, ab => ({steps: ab.steps.filter(t => t.op !== "note").concat([{op: "flag", tgt: "sel", k: "noBlock", dur: "turn"}])})]],
  "BS12-039": [[/自分はデッキから1枚ドローし、自分のトラッシュにあるカード1枚を手札に戻す/, {steps: [{op: "draw", n: 1}, {op: "tsel", f: {}, type: null, n: 1, upto: false}, {op: "act", what: "bounce", tgt: "sel"}]}],
    [/バトルしている回復状態の相手のスピリット1体を破壊する/, {steps: [SEL1("op", "spirit", {battle: "バトル", state: "up"}), {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS12-040": [[/相手がマジックの効果を使用したとき、相手のスピリット1体を手札に戻す/, {kind: "event", trig: null, ev: {ev: "magic", subj: "opMagic"}, text: "相手がマジックの効果を使用した時、相手のスピリット1体を手札に戻す", steps: [SEL1("op"), {op: "act", what: "bounce", tgt: "sel"}]}],
    [/相手のスピリットが手札に戻ったとき、戻ったスピリット1体につき、ボイドからコア1個を自分のライフに置く/, {kind: "event", trig: null, ev: {ev: "bounced", subj: "op"}, text: "相手のスピリットが手札に戻った時（1体につき）、ボイドからコア1個を自分のライフに置く", steps: [{op: "addcore", from: "void", n: 1, to: "life"}]}]],
  "BS12-042": [[/自分の手札にあるネクサスカードすべての軽減シンボルすべてを青として扱う/, {steps: [{op: "turnRule", r: {k: "redAs", who: "me", type: "nexus", v: "青"}, text: "このターン中、手札のネクサスカードの軽減シンボルをすべて青として扱う"}]}],
    [/自分のネクサスすべては青のネクサスとしても扱う/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "me", k: "nexusColorAs", v: "青", dur: "static"}]}]],
  "BS12-043": [[/このスピリットを疲労させることで、このターン中、シンボル2つを持つ合体しているスピリットのアタックでは、自分のライフは減らされない/, {steps: [{op: "if", c: {t: "self_state", up: true}, skip: 3}, {op: "may", what: "このスピリットを疲労させて、このターン中、シンボル2つの合体スピリットのアタックでライフを減らされないようにする"}, {op: "act", what: "tap", tgt: "self"}, {op: "turnRule", r: {k: "lifeGuardF", who: "me", f: {fused: true, symEq: 2}}, text: "このターン中、シンボル2つを持つ合体スピリットのアタックでは、自分のライフは減らされない"}]}],
    [/コスト3以下のスピリットすべての『召喚時』効果は発揮されない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "both", k: "noSummonTrig", f: {costMax: 3}, dur: "static"}]}]],
  "BS12-045": [[/系統：「獣頭」を持つ自分のスピリットすべてを効果の記述を持たないスピリットとして扱う/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "vanillaAs", f: {fam: ["獣頭"]}, dur: "static"}]}],
    [/効果の記述を持たない自分のスピリットすべてのLvを、そのスピリットが持つ最高Lvとして扱う/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "lvAsAll", v: "max", f: {vanilla: true}, dur: "static"}]}]],
  "BS12-046": [[/相手は、マジックカードのコストを支払うとき、相手のスピリット上のコアでは支払えない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "op", k: "magicPayNoField", v: "spirit", dur: "static"}]}],
    [/このスピリットは効果の記述を持たないスピリットとして扱う/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "vanillaAs", dur: "static"}]}]],
  "BS12-047": [[/相手は、次の『相手のリフレッシュステップ』で、相手のトラッシュのコアを3個しか相手のリザーブに戻せない/, {steps: [{op: "refreshCap", n: 3}]}],
    [/相手は、マジックカードのコストを支払うとき、相手のフィールドのコアでは支払えない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "op", k: "magicPayNoField", v: "field", dur: "static"}]}]],
  "BS12-049": [[/または、効果発揮中のカード名に「シール」と入っている相手のマジックすべての効果を無効にする/, ab => ({text: "BP6000以下の相手のスピリット1体を破壊する（推定：「シール」のマジックを無効にする方は選ばない）", steps: ab.steps.filter(t => t.op !== "note")})]],
  "BS12-050": [[/自分はデッキから1枚ドローし、相手のネクサス1つを破壊する/, {steps: [{op: "draw", n: 1}, SEL1("op", "nexus"), {op: "act", what: "destroy", tgt: "sel"}]}],
    [/自分のスピリット1体を疲労させることで、このターン中、このスピリットをBP\+3000する/, {kind: "activated", act: ["フラッシュ"], text: "［フラッシュ］自分のスピリット1体を疲労させることで、このターン中、このスピリットをBP+3000する", steps: [{op: "sel", who: "me", type: "spirit", n: 1, upto: false, chooser: "me", f: {state: "up"}}, {op: "act", what: "tap", tgt: "sel"}, {op: "ifdid"}, {op: "bp", tgt: "self", d: 3000, dur: "turn"}]}]],
  "BS12-052": [[/自分のスピリットを好きなだけ破壊し、破壊したスピリット1体につき、1枚ドローする/, {steps: [{op: "sel", who: "me", type: "spirit", n: 99, upto: true, chooser: "me", f: {}}, {op: "act", what: "destroy", tgt: "sel", noTrig: true}, {op: "count", what: "selGone", per: 1}, {op: "draw", n: 1, mult: true}]}],
    [/自分の手札1枚を破棄することで、このスピリットは疲労状態で自分のフィールドに戻る/, {text: "手札1枚を破棄することで、このスピリットは疲労状態でフィールドに戻る（推定：破壊されたときのコアで戻る）", steps: [{op: "may", what: "手札1枚を破棄して、このスピリットを疲労状態でフィールドに戻す"}, {op: "hsel", f: {}, type: null, n: 1, upto: false}, {op: "act", what: "discard", tgt: "sel"}, {op: "ifdid"}, {op: "revive", mode: "all", tapped: true}]}]],
  "BS12-053": [[/破棄したとき、自分はデッキから相手の手札と同じ枚数ドローする/, ab => ({steps: ab.steps.filter(t => t.op !== "note").concat([{op: "ifdid"}, {op: "count", what: "ophand", per: 1}, {op: "draw", n: 1, mult: true}])})],
    [/相手がデッキからカードをドローしたとき、このスピリットを回復させる/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "untapOnOpDraw", dur: "static"}]}]],
  "BS12-054": [[/ただし、『召喚時』効果は発揮されない/, ab => ({steps: ab.steps.filter(t => t.op !== "note").map(t => t.op === "summon" ? Object.assign({}, t, {noTrig: true}) : t)})]],
  "BS12-055": [[/このターン中、このブレイヴと合体しているスピリットはブロックされない/, {steps: [{op: "selHost"}, {op: "flag", tgt: "sel", k: "unblockable", dur: "turn"}]}]],
  "BS12-056": [[/手札にあるこのブレイヴカードは、相手によって自分のライフが減った時、自分のライフが3以下なら/, {kind: "event", zone: "hand", trig: null, ev: {ev: "life_lost", subj: "me", byOp: true}, text: "手札にあるこのカードは、相手によって自分のライフが減った時、ライフが3以下なら、コストを支払わずに召喚できる", steps: [{op: "if", c: {t: "life_le", n: 3}, skip: 3}, {op: "may", what: "手札のこのカードをコストを支払わずに召喚する"}, {op: "selSrc"}, {op: "summon", tgt: "sel", how: "召喚", free: true}]}]],
  "BS12-057": [[/自分のトラッシュにあるコスト2のスピリットカード3枚をコストを支払わずに召喚する/, {steps: [{op: "tsel", f: {cost: 2}, type: "spirit", n: 3, upto: false}, {op: "summon", tgt: "sel", how: "召喚", free: true}]}],
    [/このスピリットのコアが0個になったとき、このスピリットは最高Lvとして破壊される/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "zeroMaxLv", dur: "static"}]}]],
  "BS12-058": [[/ブロックしている相手のスピリットのLv1\/Lv2\/Lv3BPを2000として扱う/, {steps: [{op: "turnTrig", ev: {ev: "magic", subj: "me"}, text: "このターン中、自分がマジックの効果を使用した時、ブロックしている相手のスピリットのBPをこのバトルの間2000として扱う", steps: [{op: "sel", who: "op", type: "spirit", all: true, chooser: "me", f: {battle: "ブロック"}}, {op: "flag", tgt: "sel", k: "bpSet", v: 2000, dur: "battle"}]}]}]],
  "BS12-059": [[/このスピリットは効果の記述を持たないスピリットとして扱う/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "vanillaAs", dur: "static"}]}]],
  "BS12-061": [[/このネクサスを疲労させることで、系統：「星魂」を持つ自分のコスト3のスピリット1体の上のコアすべてを指定場所に置いたものとして扱う/, {kind: "static", text: "【転召】するとき、このネクサスを疲労させることで、系統：「星魂」を持つ自分のコスト3のスピリットのコアを置いたものとして扱う", steps: [{op: "flag", tgt: "rule", who: "me", k: "tenshouNexus", f: {fam: ["星魂"], cost: 3}, dur: "static"}]}],
    [/ブレイヴが召喚された時、1枚ドローする/, {kind: "event", trig: null, ev: {ev: "brave_summoned", subj: "mine", f: {}}, text: "ブレイヴが召喚された時、1枚ドローする", steps: [{op: "draw", n: 1}]}]],
  "BS12-062": [[/相手のスピリット\/マジックの効果で自分のスピリットが疲労した時、疲労したスピリットのBP以下の相手のスピリット1体を破壊する/, {kind: "event", trig: null, ev: {ev: "tapped", subj: "mine", f: {}, byOp: true}, text: "相手の効果で自分のスピリットが疲労した時、そのスピリットのBP以下の相手のスピリット1体を破壊する", steps: [SEL1("op", "spirit", {bpLeEv: true}), {op: "act", what: "destroy", tgt: "sel"}]}],
    [/系統：「古竜」を持つ自分のスピリットすべてのLvを、そのスピリットが持つ最高Lvとして扱う/, {kind: "static", steps: [{op: "if", c: {t: "count", who: "me", type: "spirit", f: {}, max: 2}, skip: 1}, {op: "flag", tgt: "all", who: "me", k: "lvAsAll", v: "max", f: {fam: ["古竜"]}, dur: "static"}]}]],
  "BS12-064": [[/このネクサスを疲労させることで、系統：「星魂」を持つ自分のコスト3のスピリット1体の上のコアすべてを指定場所に置いたものとして扱う/, {kind: "static", text: "【転召】するとき、このネクサスを疲労させることで、系統：「星魂」を持つ自分のコスト3のスピリットのコアを置いたものとして扱う", steps: [{op: "flag", tgt: "rule", who: "me", k: "tenshouNexus", f: {fam: ["星魂"], cost: 3}, dur: "static"}]}],
    [/相手のスピリット\/マジックの効果で自分のスピリットが疲労した時、相手のスピリット1体を疲労させる/, {kind: "event", trig: null, ev: {ev: "tapped", subj: "mine", f: {}, byOp: true}, text: "相手の効果で自分のスピリットが疲労した時、相手のスピリット1体を疲労させる", steps: [SEL1("op"), {op: "act", what: "tap", tgt: "sel"}]}]],
  "BS12-065": [[/自分の緑のスピリットすべての上のコアの数はLv1コストより少なくならない/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "coreFloorLv1", f: {color: "緑"}, dur: "static"}]}],
    [/それが系統：「怪虫」\/「殻虫」\/「殻人」を持つスピリットカードなら/, {steps: [{op: "may", what: "デッキの上から1枚オープンする"}, {op: "open", n: 1}, {op: "pick", f: {fam: ["怪虫", "殻虫", "殻人"]}, type: "spirit", n: 1, upto: true, to: "sel"}, {op: "summon", tgt: "sel", how: "召喚", free: true}, {op: "rest", to: "trash"}]}]],
  "BS12-066": [[/このネクサスを疲労させることで、系統：「星魂」を持つ自分のコスト3のスピリット1体の上のコアすべてを指定場所に置いたものとして扱う/, {kind: "static", text: "【転召】するとき、このネクサスを疲労させることで、系統：「星魂」を持つ自分のコスト3のスピリットのコアを置いたものとして扱う", steps: [{op: "flag", tgt: "rule", who: "me", k: "tenshouNexus", f: {fam: ["星魂"], cost: 3}, dur: "static"}]}]],
  "BS12-067": [[/自分の手札は相手のスピリット\/マジックの効果を受けない/, {kind: "static", text: "自分の手札は相手の効果を受けない（推定：手札を破棄させる効果を防ぐ）", steps: [{op: "flag", tgt: "rule", who: "me", k: "handImmune", dur: "static"}]}],
    [/【装甲】を持つ自分のスピリットすべては、その【装甲】と同じ色の相手のブレイヴの効果を受けない/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "armor", v: "$armorOwn", kinds: ["brave"], f: {}, dur: "static"}]}]],
  "BS12-068": [[/【重装甲】を持つ自分のスピリットすべてに/, {kind: "static", text: "【装甲】/【重装甲】を持つ自分のスピリットすべてに【氷壁：紫/白】（相手のターン、相手の紫/白のマジックの効果を、疲労させて無効にする）を与える", steps: [{op: "flag", tgt: "all", who: "me", k: "grant", f: {kw: "装甲"}, v: {id: 901, granted: true, kind: "static", period: "相手のターン", lv: null, text: "【氷壁：紫/白】相手の紫/白のマジックの効果を、このスピリットを疲労させて無効にする", kw: "氷壁", steps: [{op: "flag", tgt: "rule", who: "me", k: "magicNegate", colors: "紫白", pay: "tapSelf", dur: "static"}]}, dur: "static"}]}],
    [/自分の合体しているスピリットが破壊された時、その合体しているスピリットのブレイヴを残し、スピリットだけを手札に戻す/, {text: "自分の合体スピリットが破壊された時、スピリットだけを手札に戻す（ブレイヴはふつうどおり残せる）", steps: [{op: "evTrashToHand"}]}]],
  "BS12-069": [[/相手のスピリット\/マジックの効果で自分のスピリット上のコアが0個になったとき、そのスピリットは最高Lvとして破壊される/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "zeroMaxLv", f: {}, dur: "static"}]}],
    [/シンボル2つを持つ相手のスピリットのアタックでは、自分のライフは減らされない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "me", k: "lifeGuardF", f: {symEq: 2}, dur: "static"}]}]],
  "BS12-070": [[/系統：「天霊」を持つ自分のスピリットが5体以上なら、自分のライフは0にならない/, {kind: "static", steps: [{op: "if", c: {t: "count", who: "me", type: "spirit", f: {fam: ["天霊"]}, min: 5}, skip: 1}, {op: "flag", tgt: "rule", who: "me", k: "lifeNoZero", v: {all: true}, dur: "static"}]}]],
  "BS12-071": [[/相手は、相手の手札にある効果の記述を持つスピリットカードはターンに1枚しか召喚できない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "op", k: "summonTurnCap", v: 1, f: {notVanilla: true}, dur: "static"}]}]],
  "BS12-072": [[/スピリット\/ネクサス\/マジックの効果でスピリットを召喚できない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "both", k: "noFxSummon", dur: "static"}]}],
    [/相手は、相手の手札にあるマジックカード1枚を破棄する。破棄できないとき、相手は、相手の手札すべてを公開する/, {steps: [{op: "hand", who: "op", n: 1, to: "trash", type: "magic", revealElse: true}]}]],
  "BS12-073": [[/このターン中、合体しているスピリット1体をBP\+5000する/, {steps: [{op: "sel", who: "any", type: "spirit", n: 1, upto: false, chooser: "me", f: {fused: true}}, {op: "bp", tgt: "sel", d: 5000, dur: "turn"}]}]],
  "BS12-074": [[/スピリットカード\/ブレイヴカードすべてを手札に加える/, {steps: [{op: "open", n: 3}, {op: "pick", f: {fam: ["光導", "星魂", "星竜"], braveOk: true}, type: "spirit", n: 99, upto: false, to: "hand"}, {op: "rest", to: "trash"}]}]],
  "BS12-075": [[/自分のトラッシュにある【不死】を持つスピリットカード1枚を召喚する/, {steps: [{op: "tsel", f: {kw: "不死"}, type: "spirit", n: 1, upto: false}, {op: "summon", tgt: "sel", how: "召喚"}]}]],
  "BS12-076": [[/相手の合体しているスピリット1体のブレイヴ1つを破壊する/, {steps: [SEL1("op", "spirit", {fused: true}), {op: "braveKill"}]}]],
  "BS12-077": [[/ボイドからコア1個を、自分のリザーブか、そのスピリット上に置く/, {steps: [{op: "turnTrig", ev: {ev: "attack", subj: "mine", f: {fam: ["怪虫", "殻虫", "殻人"]}}, text: "このターン中、系統：「怪虫」/「殻虫」/「殻人」を持つ自分のスピリットがアタックした時、ボイドからコア1個を自分のリザーブかそのスピリットに置く",
    steps: [{op: "choice", q: "ボイドからのコア1個をどこに置く？", a: "アタックしたスピリット", b: "自分のリザーブ", skipA: 3}, {op: "selev"}, {op: "addcore", from: "void", n: 1, to: "sel"}, {op: "jump", n: 1}, {op: "addcore", from: "void", n: 1, to: "reserve"}]}]}]],
  "BS12-079": [[/指定されたスピリットすべては可能ならば必ずアタックする/, {text: "相手のスピリットを好きなだけ指定する。このターン中、それらは可能ならアタックしなければならない（自分のフィールドにカード名に「ストライク」と入っているスピリットがいないと使えない）", steps: [{op: "if", c: {t: "count", who: "me", type: "spirit", f: {nameHas: "ストライク"}, min: 1}, skip: 2}, {op: "sel", who: "op", type: "spirit", n: 99, upto: true, chooser: "me", f: {}}, {op: "flag", tgt: "sel", k: "mustAttack", dur: "turn"}]}]],
  "BS12-080": [[/このターン中、相手のスピリットすべては指定した色のシンボル1つを失う/, {text: "色1色を指定する。このターン中、相手のスピリットすべては指定した色のシンボル1つを失う（自分のターンには使えない）", steps: [{op: "if", c: {t: "turn_of", who: "op"}, skip: 3}, {op: "pickcolor", all6: true}, {op: "sel", who: "op", type: "spirit", all: true, chooser: "me", f: {}}, {op: "flag", tgt: "sel", k: "symLose", dur: "turn"}]}]],
  "BS12-081": [[/スピリット1体は効果すべてを失い、新たに得ることもない/, {steps: [{op: "sel", who: "any", type: "spirit", n: 1, upto: false, chooser: "me", f: {}}, {op: "flag", tgt: "sel", k: "silence", dur: "turn"}, {op: "flag", tgt: "sel", k: "vanillaAs", dur: "turn"}]}]],
  "BS12-084": [[/相手のフィールドで最もコストが低いスピリット1体を破壊する/, {steps: [SEL1("op", "spirit", {costLowOp: true}), {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS12-X01": [[/相手のスピリットがブロックした時、そのスピリットとシンボルの数を比べる/, {kind: "event", trig: null, period: "アタック中", ev: {ev: "blocked", subj: "self"}, text: "アタック中、ブロックされた時、ブロックしたスピリットとシンボルの数を比べ、多いシンボル1つにつき相手のライフのコア1個を相手のリザーブに置く（Lv3：神星/光導のスピリット1体につき赤シンボル1つを足して比べる）", steps: [{op: "if", c: {t: "self_lv", min: 3}, skip: 2}, {op: "symCmpLife", plus: {fam: ["神星", "光導"]}}, {op: "jump", n: 1}, {op: "symCmpLife"}, {op: "life", who: "op", n: 1, mult: true, to: "reserve"}]}],
    [/このスピリットの効果でシンボルの数を比べるとき/, {kind: "static", steps: [], text: "シンボルの数を比べるとき、系統：「神星」/「光導」を持つ自分のスピリット1体につき、赤のシンボル1つを足す（上の効果の中で行う）"}]],
  "BS12-X02": [[/自分のスピリット1体につき、自分のトラッシュにある紫のカード1枚を手札に戻す/, {steps: [{op: "count", what: "field", who: "me", type: "spirit", f: {fam: ["光導", "星魂"]}, per: 1}, {op: "tsel", f: {color: "紫"}, type: null, n: 1, upto: false, mult: true}, {op: "act", what: "bounce", tgt: "sel"}]}],
    [/スピリット\/マジックの効果で相手のリザーブに置かれるコアすべては相手のトラッシュに置かれる/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "op", k: "rsvToTrash", dur: "static"}]}]],
  "BS12-X03": [[/スピリットすべての上のコアの数はLv1コストより少なくならない/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "any", k: "coreFloorLv1", f: {}, dur: "static"}]}],
    [/ボイドからコア2個を、自分のリザーブか、このスピリットに置く/, {steps: [{op: "choice", q: "ボイドからのコア2個をどこに置く？", a: "このスピリット", b: "自分のリザーブ", skipA: 3}, {op: "selSrc"}, {op: "addcore", from: "void", n: 2, to: "sel"}, {op: "jump", n: 1}, {op: "addcore", from: "void", n: 2, to: "reserve"}]}]],
  "BS12-X04": [[/このスピリットは、このスピリットが持つ色の相手のスピリット\/ネクサス\/マジックの効果を受けない/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "armor", v: "$self", kws: ["重装甲"], dur: "static"}]}],
    [/このスピリットのBP以下の相手のスピリット1体を手札に戻す/, {steps: [SEL1("op", "spirit", {bpLeSelf: true}), {op: "act", what: "bounce", tgt: "sel"}]}]],
  "BS12-X05": [[/自分のライフが5以下のとき、ボイドからコア1個を自分のライフに置く/, {steps: [{op: "if", c: {t: "life_le", n: 5}, skip: 1}, {op: "addcore", from: "void", n: 1, to: "life"}]}],
    [/相手のコスト2\/3\/5\/7\/11のスピリットはアタックできない/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "op", k: "noAttack", f: {costIn: [2, 3, 5, 7, 11]}, dur: "static"}]}],
    [/系統：「光導」\/「天霊」を持つ自分のスピリットすべては、相手によって破壊されたとき手札に戻る/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "dieToHand", f: {fam: ["光導", "天霊"]}, byOp: true, dur: "static"}]}]],
  "BS12-X06": [[/系統：「獣頭」を持つ自分のスピリットと同じコストの相手のスピリットすべてを破壊する/, {steps: [{op: "sel", who: "op", type: "spirit", all: true, chooser: "me", f: {costEqFam: ["獣頭"]}}, {op: "act", what: "destroy", tgt: "sel"}]}],
    [/バトル終了時、効果の記述を持たない自分のスピリット1体を破壊することで、このスピリットを回復させる/, {steps: [{op: "delay", ev: "battle_end", tgt: "self", free: true, steps: [{op: "may", what: "効果の記述を持たない自分のスピリット1体を破壊して、このスピリットを回復させる"}, {op: "sel", who: "me", type: "spirit", n: 1, upto: false, chooser: "me", f: {vanilla: true, notSelf: true}}, {op: "act", what: "destroy", tgt: "sel"}, {op: "ifdid"}, {op: "act", what: "untap", tgt: "self"}]}]}],
    [/自分のスピリットすべてを効果の記述を持たないスピリットとして扱う/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "vanillaAs", f: {}, dur: "static"}]}]],
  // ---- 3期 BS13（星座編 第3章）----
  "BS13-002": [[/自分のスピリットの【超覚醒】の効果を使用するとき/, {kind: "static", text: "【超覚醒】で、スピリットの上のかわりにリザーブからコアを置ける", steps: [{op: "flag", tgt: "rule", who: "me", k: "chokakuRsv", dur: "static"}]}]],
  "BS13-003": [[/本来のコストが7以上のスピリットカードを召喚するとき/, {kind: "static", text: "自分のメインステップで本来のコストが7以上のスピリットを召喚するとき、このスピリットに赤のシンボル2つを追加する", steps: [{op: "flag", tgt: "self", k: "paySym", v: ["赤", "赤"], min: 7, dur: "static"}]}]],
  "BS13-004": [[/バトル終了時、このスピリットと自分のコスト3以上のスピリット1体を破壊することで/, {steps: [{op: "delay", ev: "battle_end", tgt: "self", dur: "battle", steps: [{op: "may", what: "このスピリットと自分のコスト3以上のスピリット1体を破壊して、手札の神星を召喚する"}, {op: "sel", who: "me", type: "spirit", n: 1, upto: true, chooser: "me", f: {costMin: 3, notSelf: true}}, {op: "ifdid"}, {op: "act", what: "destroy", tgt: "sel"}, {op: "act", what: "destroy", tgt: "self"}, {op: "hsel", f: {fam: ["神星"]}, type: "spirit", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true}]}]}]],
  "BS13-005": [[/【超覚醒】を持つ自分の合体しているスピリットすべては分離できず/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "noSplit", f: {kw: "超覚醒", fused: true}, dur: "static"}, {op: "flag", tgt: "all", who: "me", k: "coreLock", f: {kw: "超覚醒", fused: true}, dur: "static"}]}],
    [/系統：「地竜」を持つ自分の合体しているスピリットすべてに“フラッシュ【超覚醒】/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "grant", f: {fam: ["地竜"], fused: true}, kws: ["超覚醒"], v: {id: 13051, kind: "activated", act: ["フラッシュ"], lv: null, granted: true, kw: "超覚醒", text: "【超覚醒】自分のスピリットのコアを好きなだけこのスピリットに置く。置いたら回復", steps: CHOKAKU}, dur: "static"}]}]],
  "BS13-006": [[/BP4000以下の相手のスピリットがアタックした時、そのスピリットを破壊する/, {steps: [{op: "selev"}, {op: "act", what: "destroy", tgt: "sel"}]}],
    [/自分のスピリット状態のブレイヴがいるなら、このスピリットに赤のシンボル1つを追加/, {steps: [{op: "if", c: {t: "count", who: "me", type: "spirit", f: {brave: true}, min: 1}, skip: 1}, {op: "flag", tgt: "self", k: "sym", v: "赤", dur: "turn"}]}]],
  "BS13-007": [[/自分のスピリット状態のブレイヴ1体と合体できる。その後/, {steps: [{op: "sel", who: "me", type: "spirit", n: 1, upto: true, chooser: "me", f: {brave: true}}, {op: "fuseTo", from: "sel", upto: true}, {op: "ifdid"}, {op: "braveTrig", self: true, trig: "attack"}]}]],
  "BS13-008": [[/BP合計（系統：「竜人」を持つ自分のスピリットのBP合計）まで/, {steps: [{op: "sel", who: "op", type: "spirit", n: 99, upto: true, chooser: "me", f: {}, sum: {k: "bp", max: "famBp", f: {fam: ["竜人"]}}}, {op: "act", what: "destroy", tgt: "sel"}]}],
    [/このスピリットがブロックされたとき、系統：「地竜」を持つ自分のスピリット1体を手札に戻すことで/, {kind: "event", trig: null, ev: {ev: "blocked", subj: "self"}, steps: [{op: "may", what: "地竜のスピリット1体を手札に戻して、このスピリットを回復させる"}, {op: "sel", who: "me", type: "spirit", n: 1, upto: true, chooser: "me", f: {fam: ["地竜"], notSelf: true}}, {op: "act", what: "bounce", tgt: "sel"}, {op: "ifdid"}, {op: "act", what: "untap", tgt: "self"}]}]],
  "BS13-010": [[/相手によってこのスピリットが破壊された時、自分のトラッシュにあるコスト1以下/, {kind: "trigger", trig: ["destroyed"], steps: [{op: "if", c: {t: "died_byop"}, skip: 2}, {op: "tsel", f: {costMax: 1}, type: "spirit", n: 2, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true}]}]],
  "BS13-011": [[/このスピリットの色を無いものとして扱う/, {steps: [{op: "flag", tgt: "self", k: "colorNone", dur: "turn"}]}]],
  "BS13-013": [[/相手のコスト3以下のスピリットすべての上のコア1個ずつを相手のリザーブに置く/, {steps: [{op: "sel", who: "op", type: "spirit", all: true, chooser: "me", f: {costMax: 3}}, {op: "rmcore", tgt: "sel", n: 1, to: "reserve"}]}]],
  "BS13-014": [[/トラッシュにあるこのスピリットカードは、系統：「妖蛇」を持つ自分のスピリットが破/, {kind: "event", zone: "trash", kw: "不死", lv: null, ev: {ev: "destroyed_any", subj: "mine", f: {fam: ["妖蛇"]}}, text: "【不死：妖蛇】自分の妖蛇のスピリットが破壊されたとき、トラッシュのこのカードを召喚できる", steps: [{op: "may", what: "トラッシュのこのカードを召喚する（【不死】）"}, {op: "selSrc"}, {op: "summon", tgt: "sel", how: "召喚", free: false, via: "fushi"}]}],
    [/【不死】の効果で召喚された時、自分のトラッシュにあるコスト7以上/, {steps: [{op: "if", c: {t: "via", how: "fushi"}, skip: 2}, {op: "tsel", f: {costMin: 7}, type: "spirit", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true, noTrig: true}]}]],
  "BS13-015": [[/自分のトラッシュにあるこのスピリットカードは、『自分のエンドステップ』に手札に戻る/, {kind: "event", zone: "trash", lv: null, ev: {ev: "end_step", subj: "me"}, text: "自分のエンドステップに、トラッシュのこのカードは手札に戻る", steps: [{op: "selSrc"}, {op: "act", what: "bounce", tgt: "sel"}]}],
    [/アタックしている【呪撃】\/【不死】を持つ自分のスピリットすべての色を無いものとして/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "colorNone", f: {kwIn: ["呪撃", "不死"], battle: "アタック"}, dur: "static"}]}]],
  "BS13-016": [[/自分のトラッシュにある、カード名に「ドラゴナーガ」と入っているスピリットカードす/, {steps: [{op: "tsel", f: {nameHas: "ドラゴナーガ"}, type: "spirit", n: 99, upto: false}, {op: "act", what: "bounce", tgt: "sel"}]}]],
  "BS13-019": [[/【神速】を持つ自分のスピリット1体を手札に戻すことで、このスピリットを回復させる/, {steps: [{op: "may", what: "【神速】のスピリット1体を手札に戻して、このスピリットを回復させる"}, {op: "sel", who: "me", type: "spirit", n: 1, upto: true, chooser: "me", f: {kw: "神速"}}, {op: "act", what: "bounce", tgt: "sel"}, {op: "ifdid"}, {op: "act", what: "untap", tgt: "self"}]}],
    [/自分のスピリットが合体したとき、そのスピリットを回復させる/, {kind: "event", trig: null, ev: {ev: "fused", subj: "mine"}, steps: [{op: "selev"}, {op: "act", what: "untap", tgt: "sel"}]}]],
  "BS13-022": [[/ボイドからこのスピリットのLvと同じ個数のコアを自分のリザーブに置く/, {steps: [{op: "count", what: "selfLv", per: 1}, {op: "addcore", from: "void", to: "reserve", n: 1, mult: true}]}]],
  "BS13-023": [[/Ｌｖ2以上の自分のスピリットすべてを回復させる/, {steps: [{op: "sel", who: "me", type: "spirit", all: true, chooser: "me", f: {lvMin: 2}}, {op: "act", what: "untap", tgt: "sel"}]}],
    [/バトル終了時、このスピリットのブレイヴ1つを手札に戻すことで/, {steps: [{op: "delay", ev: "battle_end", tgt: "self", dur: "battle", steps: [{op: "may", what: "このスピリットのブレイヴを手札に戻して、このスピリットを回復させる"}, {op: "selSrc"}, {op: "braveKill", to: "hand"}, {op: "ifdid"}, {op: "act", what: "untap", tgt: "self"}]}]}]],
  "BS13-024": [[/系統：「遊精」を持つ自分のスピリット1体を疲労させることで、このスピリットをBP/, {steps: [{op: "may", what: "遊精のスピリット1体を疲労させて、そのBPだけこのスピリットをBP+する"}, {op: "sel", who: "me", type: "spirit", n: 1, upto: true, chooser: "me", f: {fam: ["遊精"], notSelf: true, state: "up"}}, {op: "count", what: "selBp", per: 1}, {op: "act", what: "tap", tgt: "sel"}, {op: "ifdid"}, {op: "bp", tgt: "self", d: 1, mult: true, dur: "turn"}]}],
    [/「武神獣ディアル・ユキムラ」以外の自分のスピリットが回復したとき/, {kind: "event", trig: null, ev: {ev: "untapped", subj: "mine", f: {notName: "武神獣ディアル・ユキムラ"}}, steps: [{op: "act", what: "untap", tgt: "self"}]}]],
  "BS13-026": [[/このスピリットを疲労させることで、このターン中、系統：「光導」\/「星魂」を持つ自/, {steps: [{op: "if", c: {t: "self_state", up: true}, skip: 3}, {op: "act", what: "tap", tgt: "self"}, {op: "sel", who: "me", type: "spirit", all: true, chooser: "me", f: {fam: ["光導", "星魂"]}}, {op: "bp", tgt: "sel", d: 3000, dur: "turn"}]}],
    [/お互いのデッキは、スピリット\/ネクサス\/マジックの効果では、ターンに4枚以上破棄/, {kind: "static", text: "お互いのデッキは、効果ではターンに4枚以上破棄されない（推定：相手の効果での破棄に数える）", steps: [{op: "flag", tgt: "rule", who: "both", k: "millCap", v: 3, dur: "static"}]}]],
  "BS13-027": [[/このスピリットを手札に戻すことで、相手のスピリット1体を指定する/, {steps: [{op: "may", what: "このスピリットを手札に戻して、相手のスピリット1体のアタックでライフを減らされないようにする"}, {op: "selSrc"}, {op: "act", what: "bounce", tgt: "sel"}, {op: "ifdid"}, SEL1("op"), {op: "mark", k: "shitei"}, {op: "turnRule", r: {k: "lifeGuardF", who: "me", f: {marked: "shitei"}}, text: "指定した相手のスピリットのアタックでは、自分のライフは減らされない"}]}],
    [/相手のスピリットの効果では、自分のライフは減らされない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "me", k: "lifeGuardFx", kinds: ["spirit"], dur: "static"}]}]],
  "BS13-029": [[/自分の赤のスピリットすべては、BP6000以下の相手のスピリットすべてを疲労状態/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "blockTapped", f: {color: "赤"}, af: {bpMax: 6000}, dur: "static"}]}],
    [/自分の赤のスピリットすべては、相手の合体しているスピリットすべてを疲労状態でブロ/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "blockTapped", f: {color: "赤"}, af: {fused: true}, dur: "static"}]}]],
  "BS13-031": [[/系統：「甲竜」を持つ自分のスピリットすべては、相手のスピリットすべてを疲労状態で/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "blockTapped", f: {fam: ["甲竜"]}, dur: "static"}]}]],
  "BS13-034": [[/相手によって自分のデッキから破棄されたこのスピリットカードは/, {kind: "event", zone: "trash", lv: null, ev: {ev: "milled", subj: "selfMilled", byOp: true}, text: "相手の効果でデッキから破棄されたこのカードは、コストを支払わずに召喚できる。このターン中、自分のデッキは破棄されない", steps: [{op: "may", what: "破棄されたこのカードをコストを支払わずに召喚する"}, {op: "selSrc"}, {op: "summon", tgt: "sel", how: "召喚", free: true}, {op: "ifdid"}, {op: "turnRule", r: {k: "noMill", who: "me"}, text: "自分のデッキは破棄されない"}]}],
    [/自分のデッキを上から1枚オープンし、そのカードがコスト2のスピリットカードのとき/, {steps: [{op: "open", n: 1}, {op: "pick", f: {costIn: [2]}, type: "spirit", n: 1, upto: true, to: "hand"}, {op: "rest", to: "deck_top"}]}]],
  "BS13-035": [[/コスト0\/1\/4のスピリットすべてはアタックできない/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "both", k: "noAttack", f: {costIn: [0, 1, 4]}, dur: "static"}]}]],
  "BS13-036": [[/自分の黄のスピリットが破壊された時、自分のライフのコア1個を自分のリザーブに置く/, {steps: [{op: "may", what: "ライフのコア1個をリザーブに置いて、破壊された黄のスピリットを疲労状態で戻す"}, {op: "life", who: "me", n: 1, to: "reserve"}, {op: "ifdid"}, {op: "revive", tgt: "ev", mode: "all", tapped: true}]}]],
  "BS13-037": [[/このスピリットは\[皇帝アンプルール\]としても扱う/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "nameAs", v: "皇帝アンプルール", dur: "static"}]}]],
  "BS13-038": [[/系統：「導魔」を持つ自分のスピリットが破壊された時、自分の手札にあるスピリットカ/, {text: "導魔のスピリットが破壊された時、手札のスピリットカード1枚を破棄して、破壊されたそのスピリットを疲労状態で戻せる（推定：破壊1体ごとに1回）", steps: [{op: "hsel", f: {}, type: "spirit", n: 1, upto: true}, {op: "act", what: "discard", tgt: "sel"}, {op: "ifdid"}, {op: "revive", tgt: "ev", mode: "all", tapped: true}]}]],
  "BS13-039": [[/系統：「戯狩」を持つ自分のスピリット1体につき、手札にあるこのスピリットカードに/, {kind: "static", text: "戯狩のスピリット1体につき、コスト-1（推定：軽減シンボル黄1つとして）", steps: [{op: "costmod", per: {who: "me", type: "spirit", f: {fam: ["戯狩"]}, per: 1}, d: 1, max: null}]}],
    [/このターン中、相手のネクサスすべての効果は発揮されない/, {steps: [{op: "turnRule", r: {k: "silence", who: "op", type: "nexus"}, text: "相手のネクサスの効果は発揮されない"}]}],
    [/ターンに1回、バトル終了時、自分のライフのコア1個をリザーブに置くことで/, {once: true, steps: [{op: "delay", ev: "battle_end", tgt: "self", dur: "battle", steps: [{op: "may", what: "ライフのコア1個をリザーブに置いて、このスピリットを回復させる"}, {op: "life", who: "me", n: 1, to: "reserve"}, {op: "ifdid"}, {op: "act", what: "untap", tgt: "self"}]}]}]],
  "BS13-040": [[/手札にあるこのスピリットカードは、自分のフィールドのシンボルに加え/, {kind: "static", steps: [{op: "costmod", trashSym: true}]}],
    [/自分のデッキを上から3枚破棄することで、このスピリットは疲労状態で自分のフィールド/, {steps: [{op: "may", what: "デッキを上から3枚破棄して、このスピリットを疲労状態で戻す"}, {op: "selfmill", n: 3}, {op: "revive", mode: "all", tapped: true}]}],
    [/このスピリットが相手のスピリットにブロックされた時、このスピリットのシンボル1つ/, {steps: [{op: "count", what: "selfsym", per: 1}, {op: "addcore", from: "void", to: "life", n: 1, mult: true}]}]],
  "BS13-042": [[/相手がマジックの効果を使用したとき、その効果発揮後、コスト3以下の相手のスピリッ/, {kind: "event", trig: null, ev: {ev: "magic", subj: "opMagic"}, steps: [SEL1("op", "spirit", {costMax: 3}), {op: "act", what: "destroy", tgt: "sel"}]}],
    [/相手の手札の枚数が自分の手札の枚数以上のとき、相手のメインステップを終了する/, {kind: "event", trig: null, ev: {ev: "magic", subj: "opMagic"}, steps: [{op: "if", c: {t: "hand_ge_op"}, skip: 1}, {op: "endMain"}]}]],
  "BS13-043": [[/お互いのコスト3以下のスピリットがアタックするとき、持ち主のリザーブにあるコア1/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "both", k: "atkTax", v: 1, f: {costMax: 3}, dur: "static"}]}]],
  "BS13-044": [[/自分の手札1枚を破棄することで、相手の手札すべてを見て/, {steps: [{op: "may", what: "手札1枚を破棄して、相手の手札のマジックカード1枚を破棄する"}, {op: "hsel", f: {}, type: null, n: 1, upto: true}, {op: "act", what: "discard", tgt: "sel"}, {op: "ifdid"}, {op: "hand", who: "op", n: 1, type: "magic", chooser: "me", revealElse: true, to: "trash"}]}],
    [/相手は、トラッシュからカードを手札に戻せない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "op", k: "noTrashToHand", dur: "static"}]}]],
  "BS13-045": [[/自分のネクサス1つを破壊することで、相手のネクサス1つを破壊する/, {steps: [{op: "may", what: "自分のネクサス1つを破壊して、相手のネクサス1つを破壊する"}, {op: "sel", who: "me", type: "nexus", n: 1, upto: true, chooser: "me", f: {}}, {op: "act", what: "destroy", tgt: "sel"}, {op: "ifdid"}, SEL1("op", "nexus"), {op: "act", what: "destroy", tgt: "sel"}]}],
    [/系統：「闘神」を持つ自分のスピリットがバトルしたとき、カード名に「古代戦艦」と入/, {kind: "event", trig: null, ev: {ev: "attack", ev2: "block_ev", subj: "mine", f: {fam: ["闘神"]}}, text: "闘神のスピリットがバトルしたとき、古代戦艦のネクサス1つにつき相手のデッキを上から2枚破棄する（上限8枚）", steps: [{op: "count", what: "field", who: "me", type: "nexus", f: {nameHas: "古代戦艦"}, per: 1, max: 4}, {op: "mill", n: 2, mult: true}]}]],
  "BS13-046": [[/相手のコスト3以下のスピリット2体を破壊する。または、相手のコスト6のスピリット/, {steps: [{op: "choice", q: "どちらを破壊する？", a: "相手のコスト3以下のスピリット2体", b: "相手のコスト6のスピリット1体", skipA: 3}, {op: "sel", who: "op", type: "spirit", n: 2, upto: false, chooser: "me", f: {costMax: 3}}, {op: "act", what: "destroy", tgt: "sel"}, {op: "jump", n: 2}, SEL1("op", "spirit", {costIn: [6]}), {op: "act", what: "destroy", tgt: "sel"}]}],
    [/お互い、マジックの効果を使用したとき、その効果発揮後、メインステップを終了する/, {kind: "event", trig: null, ev: {ev: "magic", subj: "anyMagic"}, steps: [{op: "endMain"}]}]],
  "BS13-030": [[/このスピリットが持つ【重装甲】と同じ色の相手のスピリット1体ずつを手札に戻す/, {text: "紫のスピリット1体と青のスピリット1体を手札に戻す（推定：【重装甲】の色は紫/青のまま）", steps: [SEL1("op", "spirit", {color: "紫"}), {op: "act", what: "bounce", tgt: "sel"}, SEL1("op", "spirit", {color: "青"}), {op: "act", what: "bounce", tgt: "sel"}]}]],
  "BS13-047": [[/このターン中、このスピリットがアタックした時、相手は、手札にあるマジックカード1/, {steps: [{op: "flag", tgt: "self", k: "blockMagicTax", dur: "turn"}]}],
    [/系統：「異合」を持つ自分のスピリットすべてのシンボルを、青のシンボル2つにする/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "symSet", v: ["青", "青"], f: {fam: ["異合"]}, dur: "static"}]}]],
  "BS13-048": [[/ネクサスとしての効果を失い“コスト：6\/系統：「造兵・星魂」/, {kind: "static", trig: null, text: "お互いのアタックステップ、カード名に「古代戦艦」と入っているコア1個以上の自分のネクサスすべては、効果を失い Lv1 BP8000 のスピリットとして扱う（推定：系統は付けない）", steps: [{op: "flag", tgt: "self", k: "nexusAsSpirit", v: [[1, 1, 8000]], f: {nameHas: "古代戦艦"}, dur: "static"}]}],
    [/カード名に「古代戦艦」と入っている自分のネクサスが4種類あるとき、相手のスピリッ/, {steps: [{op: "if", c: {t: "nameKinds", who: "me", type: "nexus", f: {nameHas: "古代戦艦"}, min: 4}, skip: 2}, {op: "sel", who: "op", type: "both", all: true, chooser: "me", f: {}}, {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS13-049": [[/このブレイヴがスピリット状態の間、このスピリットに自分のブレイヴ1つを合体させる/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "braveHost", dur: "static"}]}],
    [/自分のスピリット状態のブレイヴ1体か、自分の合体しているスピリットのブレイヴ1つ/, {steps: [{op: "sel", who: "me", type: "spirit", n: 1, upto: true, chooser: "me", f: {anyOf: [{brave: true}, {fused: true}], notSelf: true}}, {op: "braveTrig", trig: "attack", one: true}]}]],
  "BS13-050": [[/BP8000以上の相手のスピリットを破壊した時、破壊したスピリット1体につき/, {steps: [{op: "turnTrig", ev: {ev: "destroyed_any", subj: "opsp", f: {bpMin: 8000}}, dur: "turn", text: "BP8000以上の相手のスピリットを破壊した時、相手のライフのコア1個をリザーブに置く", steps: [{op: "life", who: "op", n: 1, to: "reserve"}]}]}]],
  "BS13-051": [[/自分のスピリット1体を破壊することで、相手は、相手のスピリット1体を破壊する/, {steps: [{op: "may", what: "自分のスピリット1体を破壊して、相手に相手のスピリット1体を破壊させる"}, {op: "sel", who: "me", type: "spirit", n: 1, upto: true, chooser: "me", f: {}}, {op: "act", what: "destroy", tgt: "sel"}, {op: "ifdid"}, {op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "op", f: {}}, {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS13-052": [[/自分のスピリット1体が持つ『破壊時』効果1つを、スピリットを破壊させずに発揮させ/, {steps: [{op: "sel", who: "me", type: "spirit", n: 1, upto: true, chooser: "me", f: {hasTrig: "destroyed"}}, {op: "runkw", of: "sel", trig: "destroyed"}]}],
    [/このスピリットの色を無いものとして扱う/, {steps: [{op: "flag", tgt: "self", k: "colorNone", dur: "turn"}]}]],
  "BS13-053": [[/【神速】を持つ自分のスピリットが召喚された時、バトルしていないスピリット状態のこ/, {steps: [{op: "if", c: {t: "self_brave_free"}, skip: 3}, {op: "may", what: "このブレイヴを回復させ、召喚されたスピリットに合体させる"}, {op: "act", what: "untap", tgt: "self"}, {op: "fuseSelfTo", to: "ev"}]}],
    [/このバトル中、このスピリットがBP比べで相手のスピリットだけを破壊した時、【神速/, {steps: [{op: "delay", ev: "bp_win", tgt: "self", dur: "battle", steps: [{op: "may", what: "【神速】のスピリット1体を手札に戻して、相手のスピリット1体を手札に戻す"}, {op: "sel", who: "me", type: "spirit", n: 1, upto: true, chooser: "me", f: {kw: "神速"}}, {op: "act", what: "bounce", tgt: "sel"}, {op: "ifdid"}, SEL1("op"), {op: "act", what: "bounce", tgt: "sel"}]}]}]],
  "BS13-056": [[/このブレイヴがスピリット状態の間、自分のスピリットすべてに“【重装甲：赤】/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "armor", v: "赤", kws: ["重装甲"], f: {}, dur: "static"}]}],
    [/バトルしている相手のスピリット1体のシンボル1つにつき、このスピリットをBP\+5/, {steps: [{op: "count", what: "foeSym", per: 1}, {op: "bp", tgt: "self", d: 5000, mult: true, dur: "turn"}]}]],
  "BS13-057": [[/この合体しているスピリットのブレイヴを回復状態で自分のフィールドに残し/, {steps: [{op: "dieBraveKeep", spiritTo: "hand", state: "up"}]}]],
  "BS13-058": [[/ターンに1回、自分のデッキを上から5枚破棄することで、ボイドからコア1個を自分の/, {once: true, steps: [{op: "may", what: "デッキを上から5枚破棄して、ライフを1増やし、Lv1/Lv2の相手のスピリットからブロックされなくする"}, {op: "selfmill", n: 5}, {op: "addcore", from: "void", to: "life", n: 1}, {op: "flag", tgt: "self", k: "unblockBy", by: {lvMax: 2}, dur: "turn"}]}]],
  "BS13-059": [[/自分のトラッシュにある紫\/緑\/青のネクサスカードすべてを、コストを支払わずに自分/, {steps: [{op: "tsel", f: {colorIn: ["紫", "緑", "青"]}, type: "nexus", n: 99, upto: false}, {op: "summon", tgt: "sel", how: "配置", free: true}]}],
    [/コスト4以下のスピリットがアタックしているバトルが終了したとき、アタックステップ/, {kind: "event", trig: null, ev: {ev: "battle_end", subj: "anyF", f: {costMax: 4, battle: "アタック"}}, steps: [{op: "turnRule", r: {k: "attackEnd"}, text: "アタックステップを終了する"}]}]],
  "BS13-060": [[/自分のデッキを上から6枚破棄することで、このスピリットをBP\+6000する/, {steps: [{op: "may", what: "デッキを上から6枚破棄して、このスピリットをBP+6000する"}, {op: "selfmill", n: 6}, {op: "bp", tgt: "self", d: 6000, dur: "static"}, {op: "if", c: {t: "milled_f", type: "spirit", f: {fam: ["光導"]}}, skip: 1}, {op: "act", what: "untap", tgt: "self"}]}]],
  "BS13-061": [[/BP4000以下のスピリットがアタックした時、そのスピリットを破壊する/, {kind: "event", trig: null, ev: {ev: "attack", subj: "anyF", f: {bpMax: 4000}}, steps: [{op: "selev"}, {op: "act", what: "destroy", tgt: "sel"}]}],
    [/自分のライフのコア1個につき、系統：「地竜」と系統：「竜人」両方を持つ自分のスピ/, {kind: "static", steps: [{op: "count", what: "corezone", who: "me", zone: "life", per: 1}, {op: "bpall", f: {famAll: ["地竜", "竜人"]}, d: 1000, mult: true}]}]],
  "BS13-062": [[/自分の手札にある系統：「光導」を持つ自分のスピリットカードすべてのコストを5にす/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "me", k: "costSet", v: 5, type: "spirit", f: {fam: ["光導"]}, dur: "static"}]}],
    [/自分の手札にある系統：「神星」\/「光導」を持つスピリットカード1枚を破棄すること/, {once: true, steps: [{op: "hsel", f: {fam: ["神星", "光導"]}, type: "spirit", n: 1, upto: true}, {op: "act", what: "discard", tgt: "sel"}, {op: "ifdid"}, SEL1("me"), {op: "bp", tgt: "sel", d: 6000, dur: "battle"}, {op: "flag", tgt: "sel", k: "sym", v: "赤", dur: "battle"}]}]],
  "BS13-063": [[/コア2個以下のスピリットがアタックした時、そのスピリットを破壊する/, {kind: "event", trig: null, ev: {ev: "attack", subj: "anyF", f: {coresMax: 2}}, steps: [{op: "selev"}, {op: "act", what: "destroy", tgt: "sel"}]}],
    [/自分の手札にある【呪撃】\/【不死】を持つスピリットカード1枚を破棄することで、ド/, {kind: "trigger", trig: ["draw_self"], text: "自分のドローステップ開始時、手札の【呪撃】/【不死】のスピリットカード1枚を破棄して、2枚ドローできる（ドローの枚数+2）", steps: [{op: "hsel", f: {kwIn: ["呪撃", "不死"]}, type: "spirit", n: 1, upto: true}, {op: "act", what: "discard", tgt: "sel"}, {op: "ifdid"}, {op: "draw", n: 2}]}]],
  "BS13-064": [[/系統：「妖蛇」を持つLv2以上の自分のスピリットのアタックによって相手のライフを/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "lifeToVoid", f: {fam: ["妖蛇"], lvMin: 2}, dur: "static"}]}],
    [/相手のスピリットのアタックによって自分のライフが減らされたとき、アタックしたスピ/, {kind: "event", trig: null, ev: {ev: "life_lost", subj: "me", byAtk: true}, steps: [{op: "count", what: "atkSym", per: 1}, {op: "hand", who: "op", n: 1, mult: true, to: "trash"}]}]],
  "BS13-065": [[/お互い、系統：「遊精」\/「星魂」を持たないコスト3以下のスピリットカードを召喚す/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "both", k: "summonTapped", f: {famNot: ["遊精", "星魂"], costMax: 3}, dur: "static"}]}],
    [/相手のスピリットすべての上のコアは、相手の効果以外では取り除くことはできない/, {kind: "static", text: "相手のスピリットのコアは、相手の効果以外では取り除けない（推定：自分の効果では動かせない、として）", steps: [{op: "flag", tgt: "all", who: "op", k: "noOpCoreMove", dur: "static"}]}]],
  "BS13-066": [[/相手によって自分のスピリットが破壊された時、ボイドからコア1個を自分のリザーブに/, {kind: "event", trig: null, ev: {ev: "destroyed_any", subj: "mine", f: {}, how: "相手によって"}, steps: [{op: "addcore", from: "void", to: "reserve", n: 1}]}],
    [/相手のスピリットのアタックによって自分のライフが減らされたとき、ボイドからコア1/, {kind: "event", trig: null, ev: {ev: "life_lost", subj: "me", byAtk: true}, steps: [{op: "addcore", from: "void", to: "reserve", n: 1}, {op: "sel", who: "me", type: "spirit", n: 1, upto: true, chooser: "me", f: {state: "tapped"}}, {op: "act", what: "untap", tgt: "sel"}]}]],
  "BS13-067": [[/【重装甲】を持つ自分のスピリットすべては、BPを比べ【重装甲】で指定された色の相/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "bpDieBack", byArmor: true, f: {kw: "重装甲"}, dur: "static"}]}],
    [/相手がスピリット\/ネクサス\/マジックの効果でドローしたとき、その効果発揮後、相手/, {kind: "event", trig: null, ev: {ev: "drew", subj: "opp", fxDraw: true}, steps: [{op: "endMain"}]}]],
  "BS13-068": [[/お互い、シンボル2つを持つスピリットはターンに1回しかアタックできない/, {kind: "static", text: "お互い、シンボル2つを持つスピリットはターンに1回しかアタックできない（1体ごと）", steps: [{op: "flag", tgt: "all", who: "both", k: "atkLimit", v: 1, each: true, f: {symEq: 2}, dur: "static"}]}],
    [/BP4000以下の相手のスピリットがアタックした時、このネクサスを疲労させること/, {steps: [{op: "if", c: {t: "self_state", up: true}, skip: 3}, {op: "act", what: "tap", tgt: "self"}, {op: "selev"}, {op: "act", what: "bounce", tgt: "sel"}]}]],
  "BS13-069": [[/相手がネクサスを配置するとき、軽減シンボルによるコストの軽減はできない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "op", k: "noRed", type: "nexus", dur: "static"}]}],
    [/自分の合体しているスピリットすべてはコスト2としても扱う/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "costAlso", v: 2, f: {fused: true}, dur: "static"}]}]],
  "BS13-070": [[/相手によって自分のライフが減った時、このネクサスを疲労させることで/, {once: true, steps: [{op: "if", c: {t: "self_state", up: true}, skip: 2}, {op: "act", what: "tap", tgt: "self"}, {op: "addcore", from: "void", to: "life", n: 1}]}]],
  "BS13-071": [[/自分のスピリットが3体以下のとき、自分はアタックできない/, {kind: "static", steps: [{op: "if", c: {t: "count", who: "me", type: "spirit", f: {}, max: 3}, skip: 1}, {op: "flag", tgt: "all", who: "me", k: "noAttack", f: {}, dur: "static"}, {op: "if", c: {t: "count", who: "op", type: "spirit", f: {}, max: 3}, skip: 1}, {op: "flag", tgt: "all", who: "op", k: "noAttack", f: {}, dur: "static"}]}],
    [/相手がマジックの効果を2回以上使用したとき、その効果発揮後、相手のメインステップ/, {kind: "event", trig: null, ev: {ev: "magic", subj: "opMagic"}, steps: [{op: "if", c: {t: "op_magic_ge", n: 2}, skip: 1}, {op: "endMain"}]}]],
  "BS13-072": [[/相手は、トラッシュからカードを手札に戻せない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "op", k: "noTrashToHand", dur: "static"}]}],
    [/カード名に「古代戦艦」と入っている自分のネクサスすべてをLv2として扱う/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "me", k: "nexusLvAs", v: 2, f: {nameHas: "古代戦艦"}, dur: "static"}]}]],
  "BS13-073": [[/自分の手札にあるブレイヴカード1枚を、カード名に「アポロ」と入っている自分のスピ/, {steps: [SEL1("me", "spirit", {nameHas: "アポロ"}), {op: "ifdid"}, {op: "selSave"}, {op: "hsel", f: {brave: true}, type: "spirit", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true, fuse: "sel0"}, {op: "ifdid"}, {op: "selLoad"}, {op: "act", what: "untap", tgt: "sel"}]}]],
  "BS13-074": [[/自分のデッキの上から4枚をオープンする。その中の系統：「光導」を持つスピリットカ/, {steps: [{op: "open", n: 4}, {op: "pick", f: {fam: ["光導"]}, type: "spirit", n: 1, upto: true, to: "sel"}, {op: "summon", tgt: "sel", how: "召喚", free: true}, {op: "rest", to: "trash"}]}]],
  "BS13-075": [[/このターン中、自分のスピリットが破壊された時、1コスト支払う/, {steps: [{op: "turnTrig", ev: {ev: "destroyed_any", subj: "mine", f: {}}, dur: "turn", text: "自分のスピリットが破壊された時、1コスト支払って、トラッシュの妖蛇のスピリットカード1枚を召喚できる（『召喚時』は発揮されない）", steps: [{op: "may", what: "1コスト支払って、トラッシュの妖蛇を召喚する"}, {op: "pay", n: 1}, {op: "ifdid"}, {op: "tsel", f: {fam: ["妖蛇"]}, type: "spirit", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true, noTrig: true}]}]}]],
  "BS13-076": [[/疲労状態の相手の合体しているスピリット1体を破壊する。または/, {steps: [{op: "choice", q: "どちらを破壊する？", a: "疲労状態の相手の合体スピリット1体", b: "疲労状態の相手のコスト3以下のスピリット2体", skipA: 3}, SEL1("op", "spirit", {state: "tapped", fused: true}), {op: "act", what: "destroy", tgt: "sel"}, {op: "jump", n: 2}, {op: "sel", who: "op", type: "spirit", n: 2, upto: false, chooser: "me", f: {state: "tapped", costMax: 3}}, {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS13-078": [[/このターン中、自分のスピリット1体に“自分のスピリットがBP比べで相手のスピリッ/, {steps: [SEL1("me"), {op: "mark", k: "shitei"}, {op: "turnTrig", ev: {ev: "bp_win", subj: "mine", f: {}}, dur: "turn", text: "自分のスピリットがBP比べで相手のスピリットだけを破壊した時、指定したスピリットを回復させる", steps: [{op: "sel", who: "me", type: "spirit", all: true, chooser: "me", f: {marked: "shitei"}}, {op: "act", what: "untap", tgt: "sel"}]}]}]],
  "BS13-079": [[/このターン中、自分のスピリット\/ネクサス\/マジックの効果で手札に戻るスピリットす/, {steps: [{op: "turnRule", r: {k: "bounceTop"}, text: "自分の効果で手札に戻るスピリットは、デッキの上に戻る"}]}]],
  "BS13-080": [[/相手のスピリット1体を手札に戻す。その後、カード名に「ストライク」と入っている自/, {steps: [SEL1("op"), {op: "act", what: "bounce", tgt: "sel"}, {op: "if", c: {t: "count", who: "me", type: "spirit", f: {nameHas: "ストライク"}, min: 1}, skip: 2}, SEL1("op"), {op: "act", what: "bounce", tgt: "sel"}]}]],
  "BS13-082": [[/バトル解決時、BPを比べずにバトルを終了させる/, {steps: [{op: "endbattle"}, SEL1("me"), {op: "act", what: "untap", tgt: "sel"}]}]],
  "BS13-084": [[/自分のトラッシュにあるカード名に「古代戦艦」と入っているネクサスカードすべてを/, {steps: [{op: "tsel", f: {nameHas: "古代戦艦"}, type: "nexus", n: 99, upto: false}, {op: "summon", tgt: "sel", how: "配置", free: true}, {op: "if", c: {t: "nameKinds", who: "me", type: "nexus", f: {nameHas: "古代戦艦"}, min: 4}, skip: 2}, SEL1("me", "spirit", {nameHas: "古代戦艦アルゴ・ゴレム"}), {op: "runkw", of: "sel", trig: "summon"}]}]],
  "BS13-X01": [[/このスピリットはブレイヴ2つまでと合体できる/, {kind: "static", trig: null, steps: [{op: "flag", tgt: "self", k: "brave2", dur: "static"}]}],
    [/このスピリットのブレイヴ1つにつき、BP10000以下の相手のスピリット1体を破/, {steps: [{op: "count", what: "selfBrv", per: 1}, {op: "sel", who: "op", type: "spirit", n: 1, nMult: true, upto: false, chooser: "me", f: {bpMax: 10000}}, {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BS13-X02": [[/系統：「星魂」を持つ自分のスピリット1体を破壊することで、3枚ドローする/, {steps: [{op: "may", what: "星魂のスピリット1体を破壊して、3枚ドローする"}, {op: "sel", who: "me", type: "spirit", n: 1, upto: true, chooser: "me", f: {fam: ["星魂"]}}, {op: "act", what: "destroy", tgt: "sel"}, {op: "ifdid"}, {op: "draw", n: 3}]}],
    [/BPを比べ系統：「光導」\/「妖蛇」を持つ自分のスピリットが破壊された時、そのスピ/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "bpDieBack", up: true, f: {fam: ["光導", "妖蛇"]}, dur: "static"}]}],
    [/このスピリットがブロックした相手のスピリット上のコアすべてをボイドに置く/, {steps: [SEL1("op", "spirit", {battle: "アタック"}), {op: "rmcore", tgt: "sel", n: 99, to: "void", keepSoul: false}]}]],
  "BS13-X03": [[/お互い、系統：「遊精」を持たないスピリットカード、またはブレイヴカードを召喚する/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "both", k: "summonTapped", f: {famNot: ["遊精"]}, dur: "static"}]}],
    [/お互い、スピリットすべての上のコアは、【転召】以外で取り除くことができない/, {kind: "static", text: "お互い、スピリットのコアは効果で取り除けない（推定：【転召】の分はルールの処理なので止めない）", steps: [{op: "flag", tgt: "all", who: "both", k: "coreLock", f: {}, dur: "static"}]}]],
  "BS13-X04": [[/系統：「光導」\/「星魂」を持つ自分のスピリットすべてに白のシンボル1つを追加する/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "sym", v: "白", f: {fam: ["光導", "星魂"]}, dur: "static"}]}]],
  "BS13-X05": [[/このスピリットは、合体条件を無視して合体できる/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "fuseAnyCond", dur: "static"}]}],
    [/このスピリットと同じ系統を持つ自分のスピリット1体を疲労させることで/, {steps: [{op: "may", what: "同じ系統のスピリット1体を疲労させて、このスピリットを回復状態で戻す"}, {op: "sel", who: "me", type: "spirit", n: 1, upto: true, chooser: "me", f: {fam: ["想獣", "戯狩", "星魂"], state: "up"}}, {op: "act", what: "tap", tgt: "sel"}, {op: "ifdid"}, {op: "revive", mode: "all"}]}],
    [/このスピリットに、自分のスピリットすべてが持つ系統すべてを与える/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "famAs", v: "$mine", dur: "static"}]}]],
  "BS13-X06": [[/自分のネクサス1つにつき、スピリット状態の相手のブレイヴ1体か/, {steps: [{op: "count", what: "field", who: "me", type: "nexus", f: {}, per: 1}, {op: "sel", who: "op", type: "spirit", n: 1, nMult: true, upto: false, chooser: "me", f: {anyOf: [{brave: true}, {fused: true}]}}, {op: "braveKill", orSpirit: true}]}]],
  // ---- 3期 BSC05・P・PX・SD03（2026-12-12） ----
  "BSC05-003": [[/相手のスピリット2体の上のコアを、それぞれ1個だけになるように/, {steps: [{op: "sel", who: "op", type: "spirit", n: 2, upto: true, chooser: "me", f: {}}, {op: "rmcore", tgt: "sel", until: 1, to: "reserve"}]}],
    [/最初にアタックする自分のスピリット1体は、疲労状態の相手のスピリット1体を指定し/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "grant", f: {}, v: {id: 9131, granted: true, kind: "trigger", trig: ["attack"], text: "『アタック時』ターンの最初のアタックなら、疲労状態の相手のスピリット1体を指定し、そのスピリットにアタックできる", steps: [{op: "if", c: {t: "attacks_eq", n: 1}, skip: 2}, {op: "sel", who: "op", type: "spirit", n: 1, upto: true, chooser: "me", f: {state: "tapped"}}, {op: "designate"}]}, dur: "static"}]}]],
  "BSC05-006": [[/バトルしているスピリット上に置いてあるコアは取り除くことができない/, {steps: [{op: "flag", tgt: "self", k: "coreLock", dur: "battle"}, {op: "flag", tgt: "self", k: "blockerNoRm", dur: "battle"}]}],
    [/相手のライフを減らしたとき、[「\[]武神獣タイガード・シンゲン[」\]]以外の自分のスピリット/, {steps: [{op: "delay", ev: "life_hit", tgt: "self", dur: "battle", steps: [SEL1("me", "spirit", {notName: "武神獣タイガード・シンゲン", state: "tapped"}), {op: "act", what: "untap", tgt: "sel"}]}]}]],
  "BSC05-009": [[/合体していないスピリットすべてを疲労状態でブロックできる/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "blockTapped", af: {fused: false}, dur: "static"}]}],
    [/コスト合計4まで相手のスピリットを好きなだけ手札に戻す/, {steps: [{op: "delay", ev: "bp_win", tgt: "self", dur: "battle", steps: [{op: "sel", who: "op", type: "spirit", n: 99, upto: true, chooser: "me", f: {}, sum: {k: "cost", max: 4}}, {op: "act", what: "bounce", tgt: "sel"}]}]}]],
  "BSC05-011": [[/このスピリットを手札に戻すことで、その破壊されたスピリットを同じ状態で/, {text: "このスピリット以外の自分のスピリットが破壊された時、このスピリットを手札に戻して、破壊されたスピリットをフィールドに戻す（推定：回復状態・破壊されたときのコアで）", steps: [{op: "may", what: "このスピリットを手札に戻して、破壊されたスピリットをフィールドに戻す"}, {op: "selSrc"}, {op: "act", what: "bounce", tgt: "sel"}, {op: "ifdid"}, {op: "revive", tgt: "ev", mode: "all"}]}]],
  "BSC05-016": [[/ブロックした相手のスピリットがBP6000以下のとき、BPを比べずに/, {steps: [{op: "flag", tgt: "self", k: "passThrough", v: {blkBpMax: 6000}, dur: "battle"}]}]],
  "BSC05-017": [[/相手が、自分のスピリットを対象に含むスピリット\/マジックの効果を使用したとき/, {kind: "static", trig: null, text: "相手のスピリット/マジックの効果が自分のスピリットを含む2つ以上を対象にしたとき、その中の自分のスピリット1体を選び、対象をそれだけにできる", steps: [{op: "flag", tgt: "self", k: "redirectPick", v: {kinds: ["spirit", "magic"]}, dur: "static"}]}],
    [/自分の合体(?:している)?スピリットが疲労したとき/, {kind: "event", trig: null, ev: {ev: "tapped", subj: "mine", f: {fused: true}}, text: "自分の合体スピリットが疲労した時、1枚ドローする", steps: [{op: "draw", n: 1}]}]],
  "BSC05-018": [[/自分のスピリット状態のブレイヴが召喚された時/, {kind: "event", trig: null, ev: {ev: "summoned", subj: "mine", f: {brave: true}}, text: "自分のスピリット状態のブレイヴが召喚された時、ボイドからコア1個を自分のリザーブに置く", steps: [{op: "addcore", from: "void", n: 1, to: "reserve"}]}]],
  "BSC05-019": [[/ターンごとに相手のスピリット1体から1までしか減らされない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "me", k: "lifePerSpirit", dur: "static"}]}],
    [/自分のスピリット状態のブレイヴすべてに“【装甲：赤\/青】/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "armor", v: "赤青", kws: ["装甲"], f: {brave: true}, dur: "static"}]}]],
  "BSC05-020": [[/自分のライフが減らされたとき、自分のデッキの上から1枚をオープンできる/, {kind: "event", trig: null, ev: {ev: "life_lost", subj: "me"}, text: "自分のライフが減った時、デッキの上から1枚をオープンできる。コスト2以下のスピリットカードなら召喚でき、そうでなければ手札に加える", steps: [{op: "may", what: "デッキの上から1枚をオープンする"}, {op: "open", n: 1}, {op: "pick", f: {costMax: 2}, type: "spirit", n: 1, upto: true, to: "sel"}, {op: "summon", tgt: "sel", free: true}, {op: "rest", to: "hand"}]}],
    [/スピリット\/マジックの効果で回復した赤\/緑\/青のスピリットすべてを破壊する/, {kind: "event", trig: null, ev: {ev: "untapped", subj: "anyF", f: {colorIn: ["赤", "緑", "青"]}}, text: "効果で回復した赤/緑/青のスピリットを破壊する（推定：ネクサスの効果で回復したものも）", steps: [{op: "selev"}, {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BSC05-022": [[/合体していないスピリット上のコア2個を相手のリザーブに置く/, {steps: [SEL1("op", "spirit", {fused: false}), {op: "rmcore", tgt: "sel", n: 2, to: "reserve"}]}]],
  "BSC05-024": [[/系統を1つ指定する。指定した系統を持つ自分のスピリット2体を回復させる/, {steps: [{op: "pickfam", fieldTapped: true}, {op: "sel", who: "me", type: "spirit", n: 2, upto: true, chooser: "me", f: {ctxFam: true, state: "tapped"}}, {op: "act", what: "untap", tgt: "sel"}]}]],
  "BSC05-025": [[/自分の合体(?:している)?スピリット1体を回復させ/, {steps: [SEL1("me", "spirit", {fused: true}), {op: "act", what: "untap", tgt: "sel"}, {op: "bp", tgt: "sel", d: 2000, dur: "turn"}]}]],
  "BSC05-026": [[/自分のスピリット状態のブレイヴすべてはブロックされない/, {steps: [{op: "sel", who: "me", type: "spirit", all: true, chooser: "me", f: {brave: true}}, {op: "flag", tgt: "sel", k: "unblockable", dur: "turn"}]}]],
  "BSC05-027": [[/バトルしている自分のスピリット1体を破壊することで、そのスピリット上からコア1個を自分のライフに置く/, {steps: [SEL1("me", "spirit", {battle: true}), {op: "rmcore", tgt: "sel", n: 1, to: "life"}, {op: "act", what: "destroy", tgt: "sel"}]}]],
  "BSC05-028": [[/【転召】を持たない相手のスピリットすべてのLv1\/Lv2\/Lv3BPを2000として扱う/, {text: "このターン中、合体していない、または【転召】を持たない相手のスピリットすべてのBPを2000として扱う（メインステップでは使えない）", steps: [{op: "if", c: {t: "step_not_main"}, skip: 2}, {op: "sel", who: "op", type: "spirit", all: true, chooser: "me", f: {anyOf: [{fused: false}, {kwNot: "転召"}]}}, {op: "flag", tgt: "sel", k: "bpSet", v: 2000, dur: "turn"}]}]],
  "P030": [[/自分はデッキから1枚ドローし、相手のコスト4以下のスピリット上のコア1個/, {steps: [{op: "draw", n: 1}, SEL1("op", "spirit", {costMax: 4}), {op: "rmcore", tgt: "sel", n: 1, to: "reserve"}]}]],
  "P031": [[/自分のターンの最初のアタックのとき、このスピリット(?:は|を)回復/, {steps: [{op: "if", c: {t: "attacks_eq", n: 1}, skip: 1}, {op: "act", what: "untap", tgt: "self"}]}]],
  "P032": [[/このターンにBPを比べ自分のスピリットが破壊されているとき、このスピリットはブロックされない/, {steps: [{op: "if", c: {t: "destroyed_turn", bp: true}, skip: 1}, {op: "flag", tgt: "self", k: "unblockable", dur: "battle"}]}],
    [/相手のスピリットすべては指定した色のシンボル1つを失う/, {text: "色1色を指定する。このターン中、相手のスピリットすべては指定した色のシンボル1つを失う", steps: [{op: "pickcolor", all6: true}, {op: "sel", who: "op", type: "spirit", all: true, chooser: "me", f: {}}, {op: "flag", tgt: "sel", k: "symLose", dur: "turn"}]}]],
  "P035": [[/カード名に「月光」と入っている自分のスピリット上に置いてあるコアは取り除くことができない/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "noOpCoreMove", f: {nameHas: "月光"}, dur: "static"}]}],
    [/自分のスピリット上のコアが取り除かれたとき、取り除かれたコア1個につき/, {kind: "event", trig: null, ev: {ev: "core_removed", subj: "mine", f: {}}, text: "相手の効果で自分のスピリットのコアが取り除かれた時、相手のスピリットのコア1個をボイドに置く（推定：取り除かれた数によらず1個）", steps: [SEL1("op"), {op: "rmcore", tgt: "sel", n: 1, to: "void"}]}]],
  "P036": [[/BPを比べBP10000以上の相手のスピリットに破壊された時/, {kind: "static", trig: null, text: "ブロック中、BPを比べBP10000以上の相手のスピリットに破壊された時、このスピリットのコア1個をトラッシュに置いて、回復状態でフィールドに戻る（推定：コアがあれば必ず使う）", steps: [{op: "flag", tgt: "self", k: "bpDieBack", up: true, byBpMin: 10000, blockOnly: true, payTrash: 1, dur: "static"}]}],
    [/カード名に「月光」と入っている自分のスピリットすべては、相手のブレイヴの効果を受けない/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "armor", v: "赤紫緑白黄青", kinds: ["brave"], f: {nameHas: "月光"}, dur: "static"}]}]],
  "P037": [[/カード名に「月光」と入っているスピリットカードを召喚するとき、このスピリットに白のシンボル2つを追加/, {kind: "static", text: "自分のメインステップの間、このスピリットに白のシンボル2つを追加する（推定：「月光」の召喚に限らない）", steps: [{op: "flag", tgt: "self", k: "sym", v: "白白", dur: "static"}]}]],
  "P040": [[/お互い、コストを支払わなければブレイヴを召喚できない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "both", k: "noFreeBrave", dur: "static"}]}]],
  "P043": [[/コスト3\/4、どちらか1つを指定する。このバトル中、相手は指定されたコストのマジックカードを使えない/, {steps: [{op: "choice", q: "どちらのコストを指定する？", a: "コスト3", b: "コスト4", skipA: 2}, {op: "battleMagicBan", v: 3}, {op: "jump", n: 1}, {op: "battleMagicBan", v: 4}]}]],
  "P044": [[/このスピリットはカード名に「ジークヴルム」が入っているものとして扱う/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "nameAs", v: "ジークヴルム", dur: "static"}]}]],
  "P045": [[/自分のトラッシュにあるマジックカード1枚を、手札またはデッキの上に戻す/, {steps: [{op: "tsel", f: {}, type: "magic", n: 1, upto: false}, {op: "choice", q: "どこに戻す？", a: "手札", b: "デッキの上", skipA: 2}, {op: "act", what: "bounce", tgt: "sel"}, {op: "jump", n: 1}, {op: "act", what: "deck_top", tgt: "sel"}]}],
    [/自分の手札にあるマジックカードすべての軽減シンボルすべてを黄として扱う/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "me", k: "redAs", type: "magic", v: "黄", dur: "static"}]}]],
  "P047": [[/BP4000以下の(?:自分か相手の)?スピリット2体までを(?:指定する。それらを)?破壊/, {steps: [{op: "sel", who: "any", type: "spirit", n: 2, upto: true, chooser: "me", f: {bpMax: 4000}}, {op: "act", what: "destroy", tgt: "sel"}, {op: "count", what: "selGone", per: 1}, {op: "draw", n: 1, mult: true}]}],
    [/自分のスピリット状態のブレイヴ1体か、自分の合体(?:している)?スピリットのブレイヴ1つにつき/, {steps: [{op: "count", what: "field", who: "me", type: "spirit", f: {anyOf: [{brave: true}, {fused: true}]}, per: 1}, {op: "sel", who: "op", type: "spirit", n: 1, mult: true, upto: false, chooser: "me", f: {bpMax: 7000}}, {op: "act", what: "destroy", tgt: "sel"}]}]],
  "PX08": [[/このスピリットは疲労状態でブロックできる/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "blockTapped", dur: "static"}]}],
    [/このスピリットは回復し、相手のスピリット1体を疲労させる/, {steps: [{op: "delay", ev: "bp_win", tgt: "self", dur: "battle", steps: [{op: "act", what: "untap", tgt: "self"}, SEL1("op", "spirit", {state: "up"}), {op: "act", what: "tap", tgt: "sel"}]}]}]],
  "PX11": [[/BP5000以下の相手のスピリットすべてを手札に戻す。この効果で手札に戻したスピリット1体につき/, {steps: [{op: "sel", who: "op", type: "spirit", all: true, chooser: "me", f: {bpMax: 5000}}, {op: "act", what: "bounce", tgt: "sel"}, {op: "count", what: "selGone", per: 1}, {op: "addcore", from: "void", n: 1, to: "reserve", mult: true}]}],
    [/このスピリットは、相手のスピリットの効果を受けない/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "armor", v: "赤紫緑白黄青", kinds: ["spirit"], dur: "static"}]}]],
  "PX10": [[/相手のスピリットの効果で自分のデッキからマジックカードが破棄されたとき/, {kind: "event", trig: null, ev: {ev: "milled", subj: "me", byOp: true, kindIn: "magic", srcSpirit: true}, text: "相手のスピリットの効果で自分のデッキからマジックカードが破棄された時、このターン中、自分のデッキは破棄されない", steps: [{op: "turnRule", r: {k: "noMill", who: "me"}, text: "このターン中、自分のデッキは破棄されない"}]}],
    [/自分のトラッシュにあるカード1枚をデッキの下に戻すことで、相手のスピリット/, {steps: [{op: "may", what: "トラッシュのカード1枚をデッキの下に戻して、相手のスピリット1体のコア2個をリザーブに置く"}, {op: "tsel", f: {}, type: null, n: 1, upto: false}, {op: "act", what: "deck_bottom", tgt: "sel"}, {op: "ifdid"}, SEL1("op"), {op: "rmcore", tgt: "sel", n: 2, to: "reserve"}]}]],
  "PX13": [[/ブロックしたスピリットのコスト1につき/, {steps: [{op: "count", what: "blockerCost", per: 1}, {op: "coreTake", who: "op", from: ["field"], n: "mult", notBlocker: true, to: "trash", keepSoul: false}]}],
    [/相手によって自分のスピリットが手札に戻るとき、戻るスピリット1体につき/, {kind: "event", trig: null, ev: {ev: "bounced", subj: "mine", f: {}, byOp: true}, text: "相手によって自分のスピリットが手札に戻った時（1体につき）、相手は手札1枚を破棄する（推定：戻ったあとに）", steps: [{op: "hand", who: "op", n: 1, to: "trash"}]}]],
  "SD03-008": [[/ボイドから、?このスピリットのLvと同じ個数のコアを、自分のネクサス1つの上に置く/, {steps: [SEL1("me", "nexus"), {op: "count", what: "selfLv", per: 1}, {op: "addcore", from: "void", n: 1, to: "sel", mult: true}]}]],
  "SD03-009": [[/合体(?:している)?スピリットがいる(?:間|なら)、コスト4以下のスピリットはアタックできない/, {kind: "static", steps: [{op: "if", c: {t: "count", who: "me", type: "spirit", f: {fused: true}, min: 1}, skip: 1}, {op: "flag", tgt: "all", who: "both", k: "noAttack", f: {costMax: 4}, dur: "static"}]}]],
  "SD03-010": [[/自分はデッキから1枚ドローし、BP4000以下の相手のスピリット1体を破壊する/, {steps: [{op: "draw", n: 1}, SEL1("op", "spirit", {bpMax: 4000}), {op: "act", what: "destroy", tgt: "sel"}]}]],
  "SD03-012": [[/ターン中に1回まで、自分のデッキを上から5枚破棄することで回復できる/, {once: true, steps: [{op: "may", what: "デッキを上から5枚破棄して、このスピリットを回復させる"}, {op: "selfmill", n: 5}, {op: "act", what: "untap", tgt: "self"}]}]],
  "SD03-013": [[/自分の手札にあるブレイヴカードすべてに軽減シンボル赤を与える/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "me", k: "addRed", f: {brave: true}, v: "赤", dur: "static"}]}]],
  "SD03-014": [[/スピリット\/ネクサス\/マジックの効果でスピリットを召喚できない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "both", k: "noFxSummon", dur: "static"}]}],
    [/合体していないスピリットがアタックするとき、相手は、相手のリザーブのコア1個を相手のトラッシュに置かなければ/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "op", k: "atkTax", v: 1, f: {fused: false}, dur: "static"}]}]],
  "SD03-016": [[/合計BP5000まで相手のスピリットを好きなだけ破壊する。または、相手のネクサス1つを破壊する/, {steps: [{op: "choice", q: "どちらにする？", a: "合計BP5000まで相手のスピリットを破壊する", b: "相手のネクサス1つを破壊する", skipA: 3}, {op: "sel", who: "op", type: "spirit", n: 99, upto: true, chooser: "me", f: {}, sum: {k: "bp", max: 5000}}, {op: "act", what: "destroy", tgt: "sel"}, {op: "jump", n: 2}, SEL1("op", "nexus"), {op: "act", what: "destroy", tgt: "sel"}]}]],
  "P033": [[/自分がマジックカードを使用した時、その効果発揮後/, {kind: "event", trig: null, period: "アタック/ブロック中", ev: {ev: "magic", subj: "me"}, text: "このスピリットのバトル中、自分がマジックの効果を使用した時、その効果のあと、そのマジックのコスト以下の相手のスピリット1体を破壊する", steps: [SEL1("op", "spirit", {costLeEvMagic: true}), {op: "act", what: "destroy", tgt: "sel"}]}]],
  // @@FIX4
};
for (const [k, v] of Object.entries(FIX4)) FIX[k] = (FIX[k] || []).concat(v);
// 4期（覇王編・2026-12-12）。FIX4 と同じ形
// 4期の FIX5 で使う短い書き方
// @@FIX5H-BEGIN
const RF = (no, s) => { const x = (FIX[no] || []).find(([re]) => re.source.includes(s)); if (!x) throw new Error("FIX5 RF: " + no + " " + s); return x[1]; };  // ほかのカードの同じ文の直し方を借りる
const IFB = (o, none) => Object.assign({}, o, {steps: [{op: "if", c: {t: "burst_set", none: !!none}, skip: o.steps.length}].concat(o.steps)});  // 「自分のバーストがある（ない）なら」を頭に付ける
const ST = (steps, text) => Object.assign({kind: "static", steps}, text ? {text} : {});
const EVB = (steps, text, f) => ({kind: "event", trig: null, ev: {ev: "burst_done", subj: "me", f: f || {}}, text: "自分のバースト発動後：" + text, steps});  // 『自分のバースト発動後』
const BDC = what => [{op: "may", what: "自分のバースト1つを破棄して、" + what}, {op: "burstDiscard"}, {op: "ifdid"}];  // 「自分のバースト1つを破棄することで」
const DESTROY = {op: "act", what: "destroy", tgt: "sel"}, TAP = {op: "act", what: "tap", tgt: "sel"}, BOUNCE = {op: "act", what: "bounce", tgt: "sel"}, UNTAP_SELF = {op: "act", what: "untap", tgt: "self"};
const NOMILL = ST([{op: "flag", tgt: "rule", who: "both", k: "noMill", dur: "static"}], "お互いのデッキは破棄されない");
const LPS_B = ST([{op: "if", c: {t: "burst_set"}, skip: 1}, {op: "flag", tgt: "rule", who: "both", k: "lifePerSpirit", dur: "static"}], "自分のバーストがあるなら、お互いのライフは、ターンごとにスピリット1体から1までしか減らされない");
const COST7_B = ST([{op: "costmod", c: {t: "burst_set"}, set: 7}], "自分のバーストがあるなら、手札にあるこのスピリットカードをコスト7にする");
const KEEP = (tapped, text) => [{op: "revive", tapped: !!tapped}];  // 「このスピリットは回復（疲労）状態で自分のフィールドに残る」（破壊時）
// @@FIX5H-END
const FIX5 = {
  // @@FIX5-BEGIN
  // ===== 4期 BS14（2026-12-13）
  "BS14-010": [[/そのスピリットのBP以下の相手のスピリット1体を破壊する/, {kind: "event", trig: null, ev: {ev: "attack", subj: "mine", f: {fam: ["皇獣"]}}, text: "系統：「皇獣」を持つ自分のスピリットがアタックした時、そのスピリットのBP以下の相手のスピリット1体を破壊する", steps: [SEL1("op", "spirit", {bpLeEv: true}), DESTROY]}]],
  "BS14-011": [[/トラッシュのコアを、好きなだけこのスピリットに置ける/, {steps: [{op: "may", what: "トラッシュのコアをこのスピリットに置く"}, {op: "num", from: "trash", max: 99}, {op: "addcore", from: "trash", n: "num", to: "self"}]}],
    [/「古竜」を持つ自分のスピリットすべてに赤のシンボル1つを追加/, ST([{op: "flag", tgt: "all", who: "me", k: "sym", v: "赤", f: {fam: ["古竜"]}, dur: "static"}])]],
  "BS14-015": [[/自分のバースト1つを破棄することで▷疲労状態の相手のスピリット1体を破壊する/, {steps: BDC("疲労状態の相手のスピリット1体を破壊する").concat([SEL1("op", "spirit", {state: "tapped"}), DESTROY])}]],
  "BS14-019": [[/系統：「魔影」を持つコスト3以下のスピリットカード1枚を、コストを支払わずに召喚できる/, {steps: [{op: "may", what: "トラッシュの系統：「魔影」を持つコスト3以下のスピリットカード1枚を召喚する"}, {op: "tsel", f: {fam: ["魔影"], costMax: 3}, type: "spirit", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true}]}],
    [/自分のバースト効果で、相手のスピリットから/, ST([{op: "flag", tgt: "rule", who: "me", k: "rmPlus", v: 1, burstOnly: true, trashToo: true, dur: "static"}], "自分のバースト効果で、相手のスピリットから相手のリザーブ／トラッシュに置かれるコアを+1個")],
    [/「魔影」を持つスピリット1体につき、このスピリットをBP\+2000/, ST([{op: "if", c: {t: "burst_set"}, skip: 2}, {op: "count", what: "field", who: "any", type: "spirit", f: {fam: ["魔影"]}, per: 1}, {op: "bp", tgt: "self", d: 2000, mult: true, dur: "static"}])]],
  "BS14-021": [[/このスピリットのLvと同じ枚数ドローする/, {steps: [{op: "count", what: "selfLv", per: 1}, {op: "draw", n: 1, mult: true}]}]],
  "BS14-022": [[/相手のスピリットすべてのコアを、それぞれ1個だけになるように/, {steps: [{op: "sel", who: "op", type: "spirit", all: true, chooser: "me", f: {}}, {op: "rmcore", tgt: "sel", until: 1, to: "reserve"}]}],
    [/相手のスピリット2体のコアを、それぞれ1個ずつになるように/, EVB([{op: "sel", who: "op", type: "spirit", n: 2, upto: false, chooser: "me", f: {}}, {op: "rmcore", tgt: "sel", until: 1, to: "reserve"}], "相手のスピリット2体のコアを1個ずつになるようにリザーブに置く")]],
  "BS14-026": [[/ボイドからこのスピリットのLvと同じ個数のコア/, {steps: [{op: "count", what: "selfLv", per: 1}, {op: "addcore", from: "void", n: 1, to: "self", mult: true}]}]],
  "BS14-030": [[/BP7000以下のスピリットとバトルしたとき回復する/, {kind: "event", trig: null, ev: {ev: "blocked", subj: "mine", f: {fam: ["殻虫"]}, byF: {bpMax: 7000}}, text: "系統：「殻虫」を持つ自分のスピリットがBP7000以下のスピリットとバトルしたとき回復する（ブロックされた時）", steps: [{op: "selev"}, {op: "act", what: "untap", tgt: "sel"}],
    extra: [{kind: "event", ev: {ev: "block_ev", subj: "mine", f: {fam: ["殻虫"]}}, text: "（ブロックした時）", steps: [{op: "if", c: {t: "attacker_f", f: {bpMax: 7000}}, skip: 2}, {op: "selev"}, {op: "act", what: "untap", tgt: "sel"}]}]}]],
  "BS14-032": [[/【暴風】の効果で疲労した相手のスピリットすべてを手札に戻す/, ST([{op: "flag", tgt: "all", who: "me", k: "grant", f: {kw: "暴風"}, v: {kind: "trigger", trig: ["destroyed"], lv: null, line: "『アタック時』このスピリットが破壊された時、【暴風】で疲労した相手のスピリットすべてを手札に戻す", text: "アタック中に破壊された時、このターン【暴風】で疲労した相手のスピリットすべてを手札に戻す（推定）", steps: [{op: "if", c: {t: "step_attack", who: "me"}, skip: 2}, {op: "sel", who: "op", type: "spirit", all: true, chooser: "me", f: {marked: "bofuTapped"}}, BOUNCE]}, dur: "static"}])]],
  "BS14-033": [[/バトルしている相手のスピリットを破壊した時、このスピリットを回復させる/, {steps: [{op: "delay", ev: "bp_win", tgt: "self", dur: "battle", steps: [UNTAP_SELF]}]}],
    [/バトルしている相手のスピリットを破壊した時、相手のライフのコア1個をリザーブに置く/, {steps: [{op: "delay", ev: "bp_win", tgt: "self", dur: "battle", steps: [{op: "life", n: 1, to: "reserve"}]}]}]],
  "BS14-040": [[/このスピリットカードは、相手によって手札から破棄されたとき/, {kind: "event", zone: "hand", lv: null, ev: {ev: "hand_discarded", subj: "self", byOp: true}, text: "相手によって手札から破棄されたとき、コストを支払わずに召喚できる", steps: [{op: "may", what: "破棄されたこのカードをコストを支払わずに召喚する"}, {op: "selSrc"}, {op: "summon", tgt: "sel", how: "召喚", free: true}]}],
    [/ブロックされなかった相手のスピリットのBPがこのスピリットのBP以下/, ST([{op: "flag", tgt: "self", k: "lifeGuardBp", dur: "static"}])]],
  "BS14-041": [[/「機獣」を持つ自分のスピリットすべての『ブロック時』効果すべては/, ST([{op: "if", c: {t: "burst_set"}, skip: 1}, {op: "flag", tgt: "all", who: "me", k: "blockAtAttack", f: {fam: ["機獣"]}, dur: "static"}])]],
  "BS14-042": [[/【重装甲】と同じ色の相手のスピリットとBPを比べ破壊された時/, ST([{op: "flag", tgt: "self", k: "bpDieBack", up: true, blockOnly: true, byArmor: true, dur: "static"}], "ブロックして、【重装甲】と同じ色の相手のスピリットとBP比べで破壊された時、回復状態でフィールドに残る")]],
  "BS14-044": [[/このスピリットは、相手のスピリットの効果を受けない/, IFB(RF("PX11", "このスピリットは、相手のスピリットの効果を受けない"))]],
  "BS14-049": [[/相手によって自分のデッキから破棄されたこのスピリットカードは/, RF("BS13-034", "相手によって自分のデッキから破棄されたこのスピリットカードは")]],
  "BS14-051": [[/系統：「四道」を持つ自分のスピリット1体を疲労させることで▷このターン中、相手のスピリット1体をLv1として扱う/, {steps: [{op: "may", what: "系統：「四道」を持つ自分のスピリット1体を疲労させて、相手のスピリット1体をLv1として扱う"}, SEL1("me", "spirit", {fam: ["四道"], state: "up"}), TAP, {op: "ifdid"}, SEL1("op"), {op: "flag", tgt: "sel", k: "lvAs", v: 1, dur: "turn"}]}]],
  "BS14-053": [[/自分のバースト1つをオープンできる。そのカードがマジックカードのとき/, {steps: [{op: "may", what: "自分のバーストをオープンする（マジックなら手札に、ほかは破棄）"}, {op: "burstReveal", who: "me", kind: "magic", hit: "hand", miss: "trash"}]}],
    [/コスト2\/4\/6\/8の相手のスピリットはアタックできない/, ST([{op: "flag", tgt: "all", who: "op", k: "noAttack", f: {costIn: [2, 4, 6, 8]}, dur: "static"}])]],
  "BS14-054": [[/「天霊」を持つ自分のスピリットすべてに【聖命】を与える/, ST([{op: "flag", tgt: "all", who: "me", k: "grant", f: {fam: ["天霊"]}, kws: ["聖命"], v: {kind: "event", trig: null, lv: null, ev: {ev: "life_hit", subj: "self"}, line: "【聖命】このスピリットのアタックによって相手のライフを減らした時、ボイドからコア1個を自分のライフに置く", text: "【聖命】", steps: [{op: "addcore", from: "void", n: 1, to: "life", kw: "聖命"}]}, dur: "static"}])]],
  "BS14-055": [[/「導魔」を持つ自分のスピリットすべては、系統：「覇皇」を持たない相手のスピリットからブロックされない/, ST([{op: "flag", tgt: "all", who: "me", k: "unblockBy", f: {fam: ["導魔"]}, by: {famNot: ["覇皇"]}, dur: "static"}])],
    [/自分の黄のマジックカード1枚を、フラッシュタイミングでコストを支払わずに使用できる/, {steps: [{op: "may", what: "手札の黄のマジックカード1枚のフラッシュ効果をコストを支払わずに使う"}, {op: "hsel", f: {color: "黄"}, type: "magic", n: 1, upto: true}, {op: "usemagic", timing: "flash"}]}]],
  "BS14-057": [[/自分のトラッシュにある青のネクサスカード1枚をコストを支払わずに配置できる/, {steps: [{op: "if", c: {t: "burst_set"}, skip: 3}, {op: "may", what: "トラッシュの青のネクサスカード1枚を配置する"}, {op: "tsel", f: {color: "青"}, type: "nexus", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "配置", free: true}]}]],
  "BS14-060": [[/手札にあるこのスピリットカードは、自分のネクサスを配置したとき/, {kind: "event", zone: "hand", lv: null, ev: {ev: "placed", subj: "mine", f: {orNexus: true}}, text: "自分のネクサスを配置したとき、手札のこのカードをコストを支払わずに召喚できる", steps: [{op: "may", what: "手札のこのカードをコストを支払わずに召喚する"}, {op: "selSrc"}, {op: "summon", tgt: "sel", how: "召喚", free: true}]}],
    [/コスト3以下の相手のスピリットだけを破壊した時、このスピリットを回復させる/, {kind: "event", trig: null, ev: {ev: "bp_win", subj: "mine", f: {}, loseF: {costMax: 3}}, text: "自分のスピリットがBP比べでコスト3以下の相手のスピリットだけを破壊した時、このスピリットを回復させる", steps: [UNTAP_SELF]}]],
  "BS14-064": [[/自分のネクサス1つを疲労させることで▷破壊されたスピリット1体を疲労状態/, {steps: [{op: "may", what: "自分のネクサス1つを疲労させて、破壊されたスピリットを疲労状態で残す"}, SEL1("me", "nexus", {state: "up"}), TAP, {op: "ifdid"}, {op: "revive", tgt: "ev", tapped: true}]}]],
  "BS14-066": [[/このスピリットの【強襲】は、『ブロック時』に発揮される/, ST([{op: "flag", tgt: "rule", who: "me", k: "kwOnBlock", v: "強襲", dur: "static"}], "自分の【強襲】は『ブロック時』にも発揮される（推定：このスピリットに限らず自分のスピリットの【強襲】）")]],
  "BS14-070": [[/このブレイヴはスピリット状態のときアタックできない/, ST([{op: "flag", tgt: "self", k: "noAttack", dur: "static"}])]],
  "BS24-033": [[/回復状態で破壊された時、疲労状態でフィールドに残る/, {kind: "trigger", trig: ["destroyed"], text: "回復状態で破壊された時、疲労状態でフィールドに残る", steps: [{op: "if", c: {t: "self_died_up"}, skip: 1}, {op: "revive", tapped: true}]}]],  // 6期：条件 self_died_up
  "BS25-012": [[/自分のトラッシュにあるこのスピリットカードは、『自分のエンドステップ』に召喚できる/, {kind: "event", zone: "trash", lv: null, ev: {ev: "end_step", subj: "me"}, text: "自分のエンドステップに、トラッシュのこのカードをコストを支払って召喚できる", steps: [{op: "may", what: "トラッシュのこのカードを、コストを支払って召喚する"}, {op: "selSrc"}, {op: "summon", tgt: "sel", how: "召喚", free: false}]}]],
  "BS14-071": [[/相手のスピリットの効果で破壊された時、このスピリットは疲労状態で/, {kind: "trigger", trig: ["destroyed"], text: "相手のスピリットの効果で破壊された時、疲労状態でフィールドに残る", steps: [{op: "if", c: {t: "died_opfx", srcKind: "spirit"}, skip: 1}, {op: "revive", tapped: true}]}]],
  "BS14-073": [[/そのスピリットのコアすべては相手のトラッシュに置かれる/, {steps: [{op: "killCoresVoid", to: "trash"}]}]],
  "BS14-076": [[/相手のリザーブのコアすべてを、相手のトラッシュに置く/, {steps: [{op: "coreTake", who: "op", from: ["reserve"], n: 99, to: "trash"}]}],
    [/相手の合体しているスピリット1体を分離させる。ただし/, RF("BS11-015", "相手の合体しているスピリット1体を分離させる")]],
  "BS14-077": [[/スピリット\/ネクサス\/マジックの効果以外でコアを置いた相手のスピリットを疲労させる/, ST([{op: "flag", tgt: "all", who: "op", k: "tapOnManualAdd", f: {}, dur: "static"}])]],
  "BS14-079": [[/そのターンの間、召喚された自分のスピリットをBP\+2000する/, {steps: [{op: "selev"}, {op: "bp", tgt: "sel", d: 2000, dur: "turn"}]}]],
  "BS14-082": [[/自分の手札は相手のスピリット\/ネクサス\/マジックの効果を受けない/, RF("BS12-067", "自分の手札は相手のスピリット")],
    [/ドローステップ以外で相手がドローしたとき、1枚ドローできる/, RF("BS10-089", "ドローステップ以外で相手がドローしたとき")]],
  "BS14-083": [[/BP3000以下のスピリットのバトルが終了したとき、アタックステップを終了する/, {kind: "event", trig: null, ev: {ev: "battle_end", subj: "anyF", f: {bpMax: 3000}}, text: "BP3000以下のスピリットのバトルが終わった時、アタックステップを終える", steps: [{op: "turnRule", r: {k: "attackEnd"}, text: "アタックステップを終える"}]}]],
  "BS14-084": [[/トラッシュにあるこのネクサスカードは、一切の効果を受けない/, ST([{op: "flag", tgt: "self", k: "trashImmune", dur: "static"}])],
    [/自分のライフが0になるとき、このネクサスを自分のトラッシュに置くことで/, ST([{op: "flag", tgt: "rule", who: "me", k: "lifeNoZero", v: {selfTrash: true}, dur: "static"}], "自分のライフが0になるとき、このネクサスをトラッシュに置いて、ライフは0にならない。その後、ボイドからコア1個をリザーブに置く（推定：置くかは聞かずに置く）")]],
  "BS14-085": [[/お互い、メインステップでデッキは破棄されない/, Object.assign(ST([{op: "flag", tgt: "rule", who: "both", k: "noMill", dur: "static"}]), {period: "お互いのメインステップ"})],
    [/スピリット\/マジックの効果で回復した赤\/緑\/白\/青のスピリットすべてを破壊する/, {kind: "event", trig: null, ev: {ev: "untapped", subj: "anyF", f: {colorIn: ["赤", "緑", "白", "青"]}, srcKinds: ["spirit", "magic"]}, text: "スピリット/マジックの効果で赤/緑/白/青のスピリットが回復した時、それを破壊する", steps: [{op: "selev"}, DESTROY]}]],
  "BS14-095": [[/相手のネクサス1つのコアすべてを相手のトラッシュに置く/, {steps: [SEL1("op", "nexus"), {op: "rmcore", tgt: "sel", until: 0, to: "trash", keepSoul: false}]}]],
  "BS14-088": [[/お互い、コスト3以下のスピリットは、ターンに1回しかアタックできない/, ST([{op: "flag", tgt: "all", who: "both", k: "atkLimit", v: 1, each: true, f: {costMax: 3}, dur: "static"}], "お互い、コスト3以下のスピリットはターンに1回しかアタックできない（推定：その合計で数える。3期 BS13-068 と同じ）")],
    [/相手のスピリットすべての『召喚時』効果と、相手のブレイヴすべての『召喚時』効果は発揮されない/, ST([{op: "flag", tgt: "rule", who: "op", k: "noSummonTrig", dur: "static"}])]],
  "BS14-089": [[/自分の手札が5枚以上なら、自分は、自分の手札を4枚になるように破棄する/, {steps: [{op: "if", c: {t: "hand_ge", n: 5}, skip: 1}, {op: "hand", until: 4, to: "trash"}, {op: "if", c: {t: "hand_ge", who: "op", n: 5}, skip: 1}, {op: "hand", who: "op", until: 4, to: "trash"}]}],
    [/相手の手札にあるマジックカードすべての軽減シンボルすべてを無いものとして扱う/, ST([{op: "flag", tgt: "rule", who: "op", k: "noRed", type: "magic", f: {}, dur: "static"}])]],
  "BS14-090": [[/合体しているスピリットすべての「合体時BP\+」を0として扱う/, ST([{op: "flag", tgt: "rule", who: "both", k: "noBraveBp", dur: "static"}])]],
  "BS14-098": [[/このターンの最初に【不死】の効果によって召喚される/, {steps: [{op: "fushiFree"}]}]],
  "BS14-104": [[/破壊されたスピリット1体につき、相手のスピリット1体をデッキの上に戻す/, {steps: [{op: "turnTrig", ev: {ev: "destroyed_any", subj: "mine", f: {}}, text: "このターン中、自分のスピリットが破壊された時、相手のスピリット1体をデッキの上に戻す", steps: [SEL1("op"), {op: "act", what: "deck_top", tgt: "sel"}]}]}]],
  "BS14-106": [[/ボイドからコア1個ずつを自分のライフと、自分の白のスピリット1体に置く/, {steps: [{op: "addcore", from: "void", n: 1, to: "life"}, SEL1("me", "spirit", {color: "白"}), {op: "addcore", from: "void", n: 1, to: "sel"}]}]],
  "BS14-109": [[/コスト3以上の自分のスピリットすべては、BP比べで破壊された時、回復状態で/, {steps: [{op: "turnTrig", ev: {ev: "destroyed_any", subj: "mine", f: {costMin: 3}, how: "BP比べで"}, text: "このターン中、コスト3以上の自分のスピリットがBP比べで破壊された時、回復状態でフィールドに残る", steps: [{op: "revive", tgt: "ev"}]}]}]],
  "BS14-110": [[/このターン中、Lv1のスピリットのアタックでは、お互いのライフは減らない/, {steps: [{op: "turnRule", r: {k: "lifeGuardF", who: "both", f: {lv: 1}}, text: "このターン中、Lv1のスピリットのアタックでは、お互いのライフは減らない"}]}]],
  "BS14-112": [[/このターン中、自分のスピリット1体のLvを1つ上のものとして扱う/, {steps: [SEL1("me"), {op: "flag", tgt: "sel", k: "lvAs", v: "up", dur: "turn"}]}]],
  "BS14-113": [[/相手のトラッシュにあるカード1枚を相手のデッキの下に戻す/, {steps: [{op: "tsel", who: "op", f: {}, type: null, n: 1, upto: false}, {op: "act", what: "deck_bottom", tgt: "sel"}]}]],
  "BS14-X04": [[/コスト合計（戻したスピリットのコスト）まで/, {steps: [{op: "may", what: "自分のスピリット1体を手札に戻して、コスト合計（戻したスピリットのコスト）まで相手のスピリットを手札に戻す"}, SEL1("me"), BOUNCE, {op: "ifdid"}, {op: "selSave"}, {op: "sel", who: "op", type: "spirit", n: 99, upto: true, chooser: "me", f: {}, sum: {k: "cost", max: "sel0Cost"}}, BOUNCE]}]],
  "BS14-X06": [[/相手のスピリットすべての『破壊時』効果は発揮されない/, ST([{op: "flag", tgt: "rule", who: "op", k: "noDestroyTrig", dur: "static"}])],
    [/相手のデッキを上から5枚オープンできる/, {text: "相手のデッキの上から5枚をオープンでき、1枚を相手のデッキの下に、残りは上に戻す（推定：残りの順番は変えない）", steps: [{op: "may", what: "相手のデッキの上から5枚をオープンする"}, {op: "opDeckPeek", n: 5, bottom: 1}]}]],
  "BS15-015": [[/自分が使用する紫のマジックカードすべての色/, {steps: [{op: "turnRule", r: {k: "magicColorNone", who: "me", color: "紫"}, text: "このターン中、自分が使う紫のマジックの色を無いものとして扱う（推定：このターンの間。【装甲】の色に効く）"}]}],
    [/相手のネクサスすべてのLvコストを\+1する/, ST([{op: "flag", tgt: "all", who: "op", k: "lvCostPlusNx", v: 1, f: {}, dur: "static"}])]],
  "BS15-018": [[/相手のフィールドのスピリット\/ネクサスの色の数と同じ数まで/, {steps: [{op: "count", what: "fieldColors", who: "op", per: 1}, {op: "tsel", f: {costMax: 4, color: "紫"}, type: "spirit", n: 1, upto: true, mult: true}, {op: "summon", tgt: "sel", how: "召喚", free: true}]}]],
  "BS15-021": [[/破壊された緑のスピリット1体につき/, {kind: "event", trig: null, ev: {ev: "destroyed_any", subj: "mine", f: {color: "緑"}, how: "相手によって"}, text: "自分の緑のスピリットが相手によって破壊された時、相手のスピリット1体を疲労させる", steps: [SEL1("op"), TAP]}]],
  "BS15-028": [[/相手によって自分のデッキが破棄されるとき/, ST([{op: "flag", tgt: "self", k: "millGuardTap", dur: "static"}], "相手の効果で自分のデッキが破棄されるとき、このスピリットを疲労させて破棄させない（推定：使えるときは必ず使う）")]],
  "BS15-030": [[/相手によって自分のデッキが破棄されるとき/, ST([{op: "flag", tgt: "self", k: "millGuardTap", dur: "static"}], "相手の効果で自分のデッキが破棄されるとき、このスピリットを疲労させて破棄させない（推定：使えるときは必ず使う）")]],
  "BS15-034": [[/ネクサスすべての効果は発揮されない/, ST([{op: "flag", tgt: "rule", who: "both", k: "silenceNx", onlyColor: "白", dur: "static"}], "自分のフィールドが白だけなら、ネクサスすべての効果は発揮されない（推定：色は印刷の色で見る）")]],
  "BS15-036": [[/疲労状態でブロックできる/, ST([{op: "flag", tgt: "self", k: "blockTapped", dur: "static"}, {op: "flag", tgt: "all", who: "me", k: "blockTapped", f: {kw: "氷壁"}, dur: "static"}])]],
  "BS15-042": [[/相手のスピリットの効果で自分のデッキが破棄されるとき/, ST([{op: "flag", tgt: "self", k: "millGuardTap", v: {spiritOnly: true, bottom: true}, dur: "static"}], "相手のスピリットの効果で自分のデッキが破棄されるとき、このスピリットを疲労させて破棄させず、そのスピリットをデッキの下に戻す（推定：使えるときは必ず使う）")]],
  "BS15-045": [[/BPを比べずにブロックされなかったものとして扱う/, ST([{op: "flag", tgt: "self", k: "passCoreVoid", dur: "static"}, {op: "flag", tgt: "all", who: "me", k: "passCoreVoid", f: {kw: "聖命"}, dur: "static"}], "このスピリットと【聖命】を持つ自分のスピリットがBPを比べるとき、アタックしているスピリットのコア1個をボイドに置いて、ブロックされなかったものとして扱う（推定：負けるか相打ちで、コアを置いても残るときだけ使う）")]],
  "BS15-049": [[/その破壊されたスピリットすべてを疲労状態で自分のフィールドに残す/, {steps: [{op: "turnTrig", ev: {ev: "destroyed_any", subj: "mine", f: {kwIn: ["粉砕", "大粉砕"]}, how: "BP比べで"}, text: "このターン中、【粉砕】/【大粉砕】を持つ自分のスピリットがBP比べで破壊された時、疲労状態でフィールドに残す", steps: [{op: "revive", tgt: "ev", tapped: true}]}]}]],
  "BS15-052": [[/トラッシュにあるこのスピリットカードは、\[豚人チョウハッカイ\]として扱う/, {kind: "static", zone: "trash", lv: null, text: "トラッシュにあるこのカードは[豚人チョウハッカイ]として扱う", steps: [{op: "flag", tgt: "self", k: "nameAs", v: "豚人チョウハッカイ", dur: "static"}]}],
    [/手札を増やす\/破棄することができない/, ST([{op: "flag", tgt: "rule", who: "both", k: "noFxHand", dur: "static"}], "お互い、スピリット/ネクサス/マジックの効果で、手札を増やす/破棄することができない（推定：ドロー・トラッシュやデッキから手札へ・手札の破棄を止める）")]],
  "BS15-053": [[/【粉砕】でコスト4以上のカードを破棄したとき/, {kind: "event", trig: null, ev: {ev: "funsai_done", subj: "me", nosF: {costMin: 4}}, text: "自分のスピリットの【粉砕】でコスト4以上のカードを破棄した時、相手のスピリット1体を疲労させる", steps: [SEL1("op"), TAP]}]],
  "BS15-054": [[/【粉砕】で破棄したスピリットカード1枚につき/, {kind: "event", trig: null, ev: {ev: "funsai_done", subj: "me", nosF: {kind: "spirit"}}, text: "自分のスピリットの【粉砕】で破棄したスピリットカード1枚につき、コスト6以下の相手のスピリット1体を破壊する", steps: [{op: "count", what: "evN", per: 1}, Object.assign(SEL1("op", "spirit", {costMax: 6}), {mult: true}), DESTROY]}]],
  "BS15-060": [[/相手のバーストがあるなら、このスピリットは相手のマジックの効果を受けない/, ST([{op: "if", c: {t: "burst_set", who: "op"}, skip: 1}, {op: "flag", tgt: "self", k: "armor", v: "赤紫緑白黄青", kinds: ["magic"], dur: "static"}])]],
  "BS15-061": [[/破壊されたスピリット1体につき、相手のネクサス1つを破壊する/, {kind: "event", trig: null, ev: {ev: "destroyed_any", subj: "mine", f: {}, how: "相手によって"}, text: "自分のスピリットが相手によって破壊された時、相手のネクサス1つを破壊する", steps: [SEL1("op", "nexus"), DESTROY]}]],
  "BS15-064": [[/アタックしたスピリットの色を無いものとして扱う/, {kind: "event", trig: null, ev: {ev: "attack", subj: "mine", f: {color: "紫"}}, text: "自分の紫のスピリットがアタックした時、手札1枚を破棄して、そのバトルの間、アタックしたスピリットの色を無いものとして扱う", steps: [{op: "may", what: "手札1枚を破棄して、アタックしたスピリットの色をこのバトルの間なくす"}, {op: "hsel", f: {}, type: null, n: 1, upto: false}, {op: "act", what: "discard", tgt: "sel"}, {op: "ifdid"}, {op: "selev"}, {op: "flag", tgt: "sel", k: "colorNone", dur: "battle"}]}],
    [/トラッシュにある【不死】を持つコスト6以下のスピリットカードを召喚するとき/, ST([{op: "flag", tgt: "self", k: "fushiTapFree", f: {costMax: 6}, dur: "static"}], "自分のトラッシュの【不死】を持つコスト6以下のスピリットカードを召喚するとき、このネクサスを疲労させてコストを支払わずに召喚する（『召喚時』は発揮されない。推定：使えるときは必ず使う）")]],
  "BS15-066": [[/バトルしている自分のスピリットがBP比べで相手のスピリットだけを破壊した時、そのスピリットを回復させる/, {kind: "event", trig: null, ev: {ev: "bp_win", subj: "mine", f: {}}, text: "自分のフィールドが緑のスピリット/ネクサスだけなら、自分のスピリットがBP比べで相手のスピリットだけを破壊した時、そのスピリットを回復させる", steps: [{op: "if", c: {t: "only_color", c: "緑", sp: false}, skip: 2}, {op: "selev"}, {op: "act", what: "untap", tgt: "sel"}]}]],
  "BS15-067": [[/このターン相手が1回もアタックしてこなかったら、ボイドからコア1個/, {kind: "trigger", trig: ["end_op"], text: "相手のエンドステップ：このターン相手が1回もアタックしてこなかったら、ボイドからコア1個を自分のリザーブに置く（推定：アタックステップ終了時をエンドステップで見る）", steps: [{op: "if", c: {t: "op_no_attack"}, skip: 1}, {op: "addcore", from: "void", n: 1, to: "reserve"}]}],
    [/自分のスピリットが【氷壁】を使用したとき、このネクサスのコア1個/, ST([{op: "flag", tgt: "self", k: "hyouhekiNxUntap", dur: "static"}], "自分のスピリットが【氷壁】を使ったとき、このネクサスのコア1個をトラッシュに置いて、そのスピリットを回復させる（推定：使えるときは必ず使う）")]],
  "BS15-068": [[/色1色につき、相手の手札にあるマジックカードすべてをコスト\+1する/, ST([{op: "if", c: {t: "field_colors", who: "op", min: 2}, skip: 1}, {op: "flag", tgt: "rule", who: "op", k: "costTax", type: "magic", vFieldColors: true, dur: "static"}], "相手のフィールドが2色以上なら、相手の手札のマジックカードすべてを、相手のフィールドの色1色につきコスト+1する")]],
  "BS15-070": [[/このターン相手が1回もアタックしてこなかったら、1枚ドローする/, {kind: "trigger", trig: ["end_op"], text: "相手のエンドステップ：このターン相手が1回もアタックしてこなかったら、1枚ドローする（推定：アタックステップ終了時をエンドステップで見る）", steps: [{op: "if", c: {t: "op_no_attack"}, skip: 1}, {op: "draw", n: 1}]}]],
  "BS15-071": [[/自分と相手のバースト1つにつき、自分のスピリットの【粉砕】/, ST([{op: "flag", tgt: "rule", who: "me", k: "funsaiPlus", vBursts: true, dur: "static"}], "自分と相手のバースト1つにつき、自分のスピリットの【粉砕】で破棄する枚数を+1する")]],
  "BS15-072": [[/疲労状態のスピリットすべては、リフレッシュステップ以外で回復できない/, ST([{op: "flag", tgt: "rule", who: "both", k: "noFxUntap", kinds: ["spirit", "nexus", "magic", "brave"], dur: "static"}], "疲労状態のスピリットすべては、リフレッシュステップ以外で回復できない（推定：効果による回復を止める）")],
    [/『破壊時』自分のバーストがあるなら、効果は発揮されない/, ST([{op: "if", c: {t: "burst_set"}, skip: 1}, {op: "flag", tgt: "rule", who: "both", k: "noDestroyTrig", dur: "static"}], "自分のバーストがあるなら、『破壊時』効果は発揮されない")]],
  "BS15-073": [[/合体していない指定した系統を持つ自分のスピリットすべてをBP\+4000する/, {steps: [{op: "pickfam", fieldMine: true}, {op: "sel", who: "me", type: "spirit", all: true, f: {ctxFam: true, fused: false}}, {op: "bp", tgt: "sel", d: 4000, dur: "turn"}]}]],
  "BS15-076": [[/その破棄したカード1枚につき、相手のスピリット1体のコア1個/, {steps: [{op: "hsel", f: {}, type: null, n: 99, upto: true}, {op: "act", what: "discard", tgt: "sel"}, {op: "count", what: "sel", per: 1}, {op: "sel", who: "op", type: "spirit", n: 1, upto: true, chooser: "me", f: {}, mult: true}, {op: "rmcore", tgt: "sel", n: 1, to: "trash", keepSoul: false}]}]],
  "BS15-078": [[/指定した色の相手のスピリットすべてを疲労させる/, {steps: [{op: "if", c: {t: "field_colors", who: "op", min: 2}, skip: 3}, {op: "pickcolor"}, {op: "sel", who: "op", type: "spirit", all: true, f: {ctxColor: true}}, TAP]}]],
  "BS15-084": [[/自分のスピリット1体を回復させ、このターン中、そのスピリットのLvを1つ上/, {steps: [SEL1("me"), {op: "act", what: "untap", tgt: "sel"}, {op: "flag", tgt: "sel", k: "lvAs", v: "up", dur: "turn"}]}]],
  "BS15-X02": [[/相手のスピリットすべてのLvコストを\+1する/, ST([{op: "flag", tgt: "all", who: "op", k: "lvCostPlus", v: 1, f: {}, dur: "static"}])],
    [/自分のバーストがないなら、手札にあるこのスピリットカードをコスト11にする。【不死：夜族】/, "自分のバーストがないなら、手札にあるこのスピリットカードをコスト11にする。\n【不死：夜族】"], [/^自分のバーストがないなら、手札にあるこのスピリットカードをコスト11にする/, {kind: "static", lv: null, trig: null, text: "自分のバーストがないなら、手札のこのカードをコスト11にする", steps: [{op: "costmod", c: {t: "burst_set", none: true}, set: 11}]}]],
  "BS15-X03": [[/『アタック\/ブロック時』相手はバーストを発動できない/, {steps: [{op: "battleRule", k: "noBurst", text: "このバトル中、相手はバーストを発動できない"}]}]],
  "BS16-012": [[/お互いのスピリットすべては、フィールドから手札に戻らない/, ST([{op: "flag", tgt: "rule", who: "both", k: "noBounceField", dur: "static"}], "お互いのスピリットすべては、フィールドから手札に戻らない")]],
  "BS16-041": [[/Lv1の相手のネクサスすべての効果は発揮されない/, ST([{op: "flag", tgt: "rule", who: "op", k: "silenceNx", nxLv: 1, dur: "static"}], "Lv1の相手のネクサスすべての効果は発揮されない")]],
  "BS16-058": [[/お互い、バースト効果でスピリットを召喚できない/, {steps: [{op: "turnRule", r: {k: "noBurstSummon", who: "both"}, text: "このターン中、お互い、バースト効果でスピリットを召喚できない"}]}]],
  "BS16-063": [[/自分のバーストがあるなら、このネクサスに紫のシンボル1つを追加する/, ST([{op: "if", c: {t: "burst_set"}, skip: 1}, {op: "flag", tgt: "self", k: "sym", v: "紫", dur: "static"}])],
    [/自分の手札にある系統：「無魔」を持つスピリットカード1枚を破棄することで▷1枚ドローする/, {steps: [{op: "may", what: "手札の系統：「無魔」を持つスピリットカード1枚を破棄して、1枚ドローする"}, {op: "hsel", f: {fam: ["無魔"]}, type: "spirit", n: 1, upto: false, cost: true}, {op: "act", what: "discard", tgt: "sel"}, {op: "ifdid"}, {op: "draw", n: 1}]}]],
  "BS16-071": [[/系統：「海首」を持つ自分のスピリットすべてのLvを、1つ上のもの/, ST([{op: "flag", tgt: "all", who: "me", k: "lvAsAll", v: "up", f: {fam: ["海首"]}, dur: "static"}])]],
  "BS16-072": [[/お互いのスピリットすべては、ネクサス\/マジックの効果で回復しない/, ST([{op: "flag", tgt: "rule", who: "both", k: "noFxUntap", kinds: ["nexus", "magic"], dur: "static"}])]],
  "BS16-081": [[/自分の手札すべてを破棄することで▷3枚ドローする/, {steps: [{op: "may", what: "手札すべてを破棄して3枚ドローする"}, {op: "handall", to: "trash"}, {op: "draw", n: 3}]}]],
  "BS16-084": [[/シンボル2つ以上の自分のスピリットすべては疲労状態でブロックできる/, {steps: [{op: "sel", who: "me", type: "spirit", all: true, f: {symMin: 2}}, {op: "flag", tgt: "sel", k: "blockTapped", dur: "turn"}]}]],
  "BS17-026": [[/このスピリットカードは疲労状態で召喚する/, {kind: "static", zone: "hand", lv: null, text: "このスピリットカードは疲労状態で召喚する", steps: [{op: "flag", tgt: "self", k: "summonTappedSelf", dur: "static"}]}],
    [/このスピリットは効果の記述を持たないスピリットとして扱う/, ST([{op: "flag", tgt: "self", k: "asNoText", dur: "static"}])]],
  "BS17-031": [[/【氷壁】を持つ自分のスピリットすべては、疲労状態でブロックできる/, ST([{op: "flag", tgt: "all", who: "me", k: "blockTapped", f: {kw: "氷壁"}, dur: "static"}])]],
  "BS17-048": [[/お互い、ボイドからライフにコアを置けない/, ST([{op: "flag", tgt: "rule", who: "both", k: "noVoidLife", dur: "static"}])]],
  "BS17-057": [[/このスピリットのコアが2個なら、相手はバーストを発動できない/, {steps: [{op: "if", c: {t: "self_cores", n: 2}, skip: 1}, {op: "battleRule", k: "noBurst", text: "このバトル中、相手はバーストを発動できない"}]}]],
  "PX17": [[/このスピリットは、相手のスピリットの効果を受けない/, ST([{op: "flag", tgt: "self", k: "armor", v: "赤紫緑白黄青", kinds: ["spirit"], dur: "static"}])],
    [/バトル終了時、自分の白のスピリット1体を手札に戻すことで▷このスピリットを回復させる/, {steps: [{op: "delay", ev: "battle_end", tgt: "self", dur: "battle", text: "バトル終了時、自分の白のスピリット1体を手札に戻して、このスピリットを回復させる", steps: [{op: "may", what: "自分の白のスピリット1体を手札に戻して、このスピリットを回復させる"}, SEL1("me", "spirit", {color: "白"}), BOUNCE, {op: "ifdid"}, UNTAP_SELF]}]}]],
  "SD06-007": [[/バトル終了時、自分のバースト1つを破棄することで▷このスピリットを回復させる/, {steps: [{op: "delay", ev: "battle_end", tgt: "self", dur: "battle", text: "バトル終了時、自分のバースト1つを破棄して、このスピリットを回復させる", steps: BDC("このスピリットを回復させる").concat([UNTAP_SELF])}]}]],
  "SD06-008": [[/このスピリットを赤のスピリットとしても扱う/, ST([{op: "flag", tgt: "self", k: "colorAs", v: "赤", dur: "static"}, {op: "flag", tgt: "self", k: "symColorAs", v: "赤", dur: "static"}])]],
  "P066": [[/このスピリットは赤\/紫\/白\/黄\/青のスピリットとしても扱う/, ST([{op: "flag", tgt: "self", k: "colorAs", v: "赤紫白黄青", dur: "static"}, {op: "flag", tgt: "self", k: "symColorAs", v: "赤紫白黄青", dur: "static"}])]],
  "SD06-006": [[/相手のブレイヴ\/ネクサス、どちらか1つを破壊する/, {steps: [{op: "choice", q: "どちらを破壊する？", a: "相手の合体しているスピリットのブレイヴ1つ", b: "相手のネクサス1つ", skipA: 3}, SEL1("op", "spirit", {fused: true}), {op: "braveKill"}, {op: "jump", n: 2}, SEL1("op", "nexus"), DESTROY]}]],
  "SD06-010": [[/このスピリットとコスト2以下のスピリットはアタックできない/, ST([{op: "flag", tgt: "self", k: "noAttack", dur: "static"}, {op: "flag", tgt: "all", who: "any", k: "noAttack", f: {costMax: 2}, dur: "static"}])],
    [/自分のライフは、ターンごとに相手のスピリット1体から1までしか減らされない/, ST([{op: "flag", tgt: "rule", who: "me", k: "lifePerSpirit", dur: "static"}])]],
  "SD06-012": [[/カード名に「英雄皇」と入っている自分のネクサスすべては破壊されない/, ST([{op: "if", c: {t: "burst_set"}, skip: 1}, {op: "flag", tgt: "rule", who: "me", k: "nexusNoDestroy", v: {opOnly: false, f: {nameHas: "英雄皇"}}, dur: "static"}])]],
  "SD06-016": [[/このバトルが終了したとき、アタックステップを終了する/, {steps: [{op: "turnRule", r: {k: "attackEnd"}, text: "このバトルが終了したとき、アタックステップを終了する"}]}]],
  "P049": [[/自分のバーストがあるなら、合体していないこのスピリットをBP\+4000する/, {steps: [{op: "if", c: {t: "burst_set"}, skip: 3}, {op: "selSrc"}, {op: "if", c: {t: "sel_f", f: {fused: false}}, skip: 1}, {op: "bp", tgt: "self", d: 4000, dur: "turn"}]}]],
  "P052": [[/自分のバーストがあるなら、合体していないこのスピリットをBP\+4000する/, {steps: [{op: "if", c: {t: "burst_set"}, skip: 3}, {op: "selSrc"}, {op: "if", c: {t: "sel_f", f: {fused: false}}, skip: 1}, {op: "bp", tgt: "self", d: 4000, dur: "turn"}]}]],
  "BS17-X01": [[/自分のバーストがあるなら、このスピリットに赤のシンボル1つを追加する/, ST([{op: "if", c: {t: "burst_set"}, skip: 1}, {op: "flag", tgt: "self", k: "sym", v: "赤", dur: "static"}])]],
  "BS17-X02": [[/相手のスピリットのコア1個をボイドに置く/, {steps: [SEL1("op"), {op: "rmcore", tgt: "sel", n: 1, to: "void", keepSoul: false}]}]],
  "BS18-076": [[/相手のスピリット1体のコアを、1個だけになるように相手のトラッシュに置く/, {steps: [SEL1("op"), {op: "rmcore", tgt: "sel", until: 1, to: "trash"}]}]],
  "BS16-064": [[/相手のスピリット2体のコアを、それぞれ1個だけになるように相手のリザーブに置く/, {steps: [{op: "sel", who: "op", type: "spirit", n: 2, upto: true, chooser: "me", f: {}}, {op: "rmcore", tgt: "sel", until: 1, to: "reserve"}]}],
    [/効果を持つコスト5以下の自分のスピリットが破壊された時、その破壊されたスピリット1体を手札に戻すことができる/, {kind: "event", trig: null, ev: {ev: "destroyed_any", subj: "mine", f: {hasTrig: "summon", costMax: 5}}, text: "『召喚時』効果を持つコスト5以下の自分のスピリットが破壊された時、そのスピリットを手札に戻せる", steps: [{op: "may", what: "破壊されたスピリットを手札に戻す"}, {op: "selev"}, BOUNCE]}]],
  "BS16-068": [[/『配置時』このターン終了時、自分のスピリットすべてを回復させる/, {steps: [{op: "delay", ev: "end_step", tgt: "self", dur: "turn", text: "このターン終了時、自分のスピリットすべてを回復させる（推定：エンドステップで回復させる）", steps: [{op: "sel", who: "me", type: "spirit", all: true, f: {}}, {op: "act", what: "untap", tgt: "sel"}]}]}],
    [/このネクサスのシンボルを白のシンボル3つにする/, {kind: "static", text: "自分のメインステップの間、このネクサスのシンボルを白のシンボル3つにする（推定：召喚のときに効く）", steps: [{op: "flag", tgt: "self", k: "symSet", v: ["白", "白", "白"], dur: "static"}]}]],
  "P081": [[/このターン中、自分のスピリットすべてに“【激突】/, {steps: [{op: "sel", who: "me", type: "spirit", all: true, f: {}}, {op: "flag", tgt: "sel", k: "forceBlock", dur: "turn", kws: ["激突"]}]}],
    [/系統1つを指定する。指定した系統を持つ自分のスピリット2体を回復させる/, {steps: [{op: "pickfam", fieldMine: true}, {op: "sel", who: "me", type: "spirit", n: 2, upto: true, chooser: "me", f: {ctxFam: true}}, {op: "act", what: "untap", tgt: "sel"}]}]],
  "PX15": [[/BP合計10000まで相手のスピリットを好きなだけ疲労させる/, {steps: [{op: "sel", who: "op", type: "spirit", n: 99, upto: true, chooser: "me", f: {}, sum: {k: "bp", max: 10000}}, TAP]}],
    [/相手のライフを減らした時、このスピリットのコア3個を自分のトラッシュに置くことで▷このスピリットを回復させる/, {steps: [{op: "delay", ev: "life_hit", tgt: "self", dur: "battle", text: "相手のライフを減らした時、このスピリットのコア3個をトラッシュに置いて回復させる", steps: [{op: "may", what: "このスピリットのコア3個をトラッシュに置いて、このスピリットを回復させる"}, {op: "rmcore", tgt: "self", n: 3, to: "trash", keepSoul: false, cost: true}, {op: "ifdid"}, UNTAP_SELF]}]}]],
  "PX14": [[/カード名に「神」と入っている相手のスピリットとバトルしたとき、このスピリットをBP\+5000する/, {kind: "static", trig: null, period: "アタック/ブロック中", text: "カード名に「神」と入っている相手のスピリットとバトルしている間、このスピリットをBP+5000する", steps: [{op: "if", c: {t: "battle_foe_f", f: {nameHas: "神"}}, skip: 1}, {op: "bp", tgt: "self", d: 5000, dur: "static"}]}]],
  "BS18-031": [[/自分の合体していないスピリットすべてに【重装甲：赤\/白】を与える/, ST([{op: "flag", tgt: "all", who: "me", k: "armor", v: "赤白", f: {fused: false}, kws: ["重装甲"], dur: "static"}])]],
  "BS18-072": [[/コア4個以上の自分の青のスピリットすべての持つシンボルを、青のシンボル2つにする/, ST([{op: "flag", tgt: "all", who: "me", k: "symSet", v: ["青", "青"], f: {coresMin: 4, color: "青"}, dur: "static"}])]],
  "BS18-067": [[/「巨獣」\/「機獣」を持つ自分のスピリットがブロックした時、ボイドからコア1個をそのスピリットに置く/, {kind: "event", trig: null, ev: {ev: "block_ev", subj: "mine", f: {fam: ["巨獣", "機獣"]}}, text: "系統：「巨獣」/「機獣」を持つ自分のスピリットがブロックした時、ボイドからコア1個をそのスピリットに置く", steps: [{op: "selev"}, {op: "addcore", from: "void", n: 1, to: "sel"}]}]],
  "BS18-064": [[/相手のスピリットが召喚された時、自分のデッキの上から3枚を自分のトラッシュに置ける/, {kind: "event", trig: null, ev: {ev: "summoned", subj: "op"}, text: "相手のスピリットが召喚された時、自分のデッキの上から3枚をトラッシュに置ける", steps: [{op: "may", what: "自分のデッキの上から3枚をトラッシュに置く"}, {op: "selfmill", n: 3}]}]],
  "BS18-063": [[/お互い、スピリットの効果でボイドからコアを増やすことができない/, ST([{op: "flag", tgt: "rule", who: "both", k: "noVoidCore", kinds: ["spirit"], dur: "static"}], "お互い、スピリットの効果でボイドからコアを置けない")],
    [/自分の手札が5枚以上なら、自分のスピリットが相手によって破壊された時、1枚ドローする/, {kind: "event", trig: null, ev: {ev: "destroyed_any", subj: "mine", f: {}, how: "相手によって"}, text: "自分の手札が5枚以上なら、自分のスピリットが相手によって破壊された時、1枚ドローする", steps: [{op: "if", c: {t: "hand_ge", n: 5}, skip: 1}, {op: "draw", n: 1}]}]],
  "BS18-068": [[/コスト4以下のスピリットすべての『このスピリットの召喚時』効果は発揮しない/, ST([{op: "flag", tgt: "rule", who: "both", k: "noSummonTrig", f: {costMax: 4}, dur: "static"}])],
    [/BPを比べ自分のスピリットが破壊された時、相手のスピリット1体を手札に戻す/, {kind: "event", trig: null, ev: {ev: "destroyed_any", subj: "mine", f: {}, how: "BP比べで"}, text: "BPを比べ自分のスピリットが破壊された時、相手のスピリット1体を手札に戻す", steps: [SEL1("op"), BOUNCE]}]],
  "BS18-070": [[/コア1個の相手のスピリットのアタックでは、自分のライフは減らない/, ST([{op: "flag", tgt: "rule", who: "me", k: "lifeGuardF", f: {cores: 1}, dur: "static"}])]],
  "BS18-041": [[/自分か相手のライフにコアが置かれたとき、このスピリットを回復させる/, {kind: "event", trig: null, ev: {ev: "life_up", subj: "anyone"}, text: "自分か相手のライフにコアが置かれたとき、このスピリットを回復させる", steps: [UNTAP_SELF]}]],
  "BS18-042": [[/ネクサスすべてのLv1効果は発揮されない/, ST([{op: "flag", tgt: "rule", who: "both", k: "silenceNx", nxLv: 1, dur: "static"}])]],
  "BS18-043": [[/コスト0\/1\/3\/5\/7の相手のスピリットにブロックされない/, ST([{op: "flag", tgt: "self", k: "unblockBy", by: {costIn: [0, 1, 3, 5, 7]}, dur: "static"}, {op: "flag", tgt: "all", who: "me", k: "unblockBy", f: {names: ["創造主グリム・ジェイ"]}, by: {costIn: [0, 1, 3, 5, 7]}, dur: "static"}])],
    [/相手の効果では、フィールドから手札に戻らない/, ST([{op: "flag", tgt: "self", k: "noOpBounce", dur: "static"}, {op: "flag", tgt: "all", who: "me", k: "noOpBounce", f: {names: ["創造主グリム・ジェイ"]}, dur: "static"}])]],
  "BS18-044": [[/コスト0\/2\/4\/6\/8の相手のスピリットにブロックされない/, ST([{op: "flag", tgt: "self", k: "unblockBy", by: {costIn: [0, 2, 4, 6, 8]}, dur: "static"}, {op: "flag", tgt: "all", who: "me", k: "unblockBy", f: {names: ["創造主グリム・ウィル"]}, by: {costIn: [0, 2, 4, 6, 8]}, dur: "static"}])],
    [/相手によって破壊された時、疲労状態で自分のフィールドに残ることができる/, {kind: "event", trig: null, ev: {ev: "destroyed_any", subj: "selfOrMine", f: {names: ["創造主グリム・ウィル"]}, how: "相手によって"}, text: "このスピリットと自分の[創造主グリム・ウィル]が相手によって破壊された時、疲労状態でフィールドに残せる", steps: [{op: "may", what: "疲労状態でフィールドに残す"}, {op: "revive", tgt: "ev", tapped: true}]}]],
  "BS18-038": [[/このスピリットは相手によって破壊された時、疲労状態で自分のフィールドに残ることができる/, {kind: "trigger", trig: ["destroyed"], ev: null, text: "自分の[グリムの天使ヘンゼル]がいる間、このスピリットは相手によって破壊された時、疲労状態でフィールドに残せる", steps: [{op: "if", c: {t: "and", a: {t: "died_byop"}, b: {t: "count", who: "me", type: "spirit", f: {names: ["グリムの天使ヘンゼル"]}, min: 1}}, skip: 2}, {op: "may", what: "疲労状態でフィールドに残す"}, {op: "revive", tapped: true}]}]],
  "BS18-039": [[/このスピリットは相手によって破壊された時、疲労状態で自分のフィールドに残ることができる/, {kind: "trigger", trig: ["destroyed"], ev: null, text: "自分の[グリムの天使グレーテル]がいる間、このスピリットは相手によって破壊された時、疲労状態でフィールドに残せる", steps: [{op: "if", c: {t: "and", a: {t: "died_byop"}, b: {t: "count", who: "me", type: "spirit", f: {names: ["グリムの天使グレーテル"]}, min: 1}}, skip: 2}, {op: "may", what: "疲労状態でフィールドに残す"}, {op: "revive", tapped: true}]}]],
  "BS18-035": [[/コスト6以上の相手のスピリットをブロックした時、このスピリットをBP\+10000する/, {steps: [{op: "if", c: {t: "attacker_f", f: {costMin: 6}}, skip: 1}, {op: "bp", tgt: "self", d: 10000, dur: "turn"}]}],
    [/コスト6以上の相手のスピリットすべては、アタックするときこのスピリットを指定してアタックしなければならない/, {kind: "static", text: "コスト6以上の相手のスピリットすべては、アタックするときこのスピリットを指定してアタックしなければならない", steps: [{op: "flag", tgt: "self", k: "forceDesignate", f: {costMin: 6}, dur: "static"}]}]],
  "BS17-071": [[/コスト0\/3\/6のスピリットはブロックできない/, ST([{op: "flag", tgt: "all", who: "any", k: "noBlock", f: {costIn: [0, 3, 6]}, dur: "static"}])]],
  "BS17-054": [[/自分の\[ロック・アラディン\]すべては、相手のマジックの効果を受けない/, ST([{op: "flag", tgt: "all", who: "me", k: "armor", v: "赤紫緑白黄青", kinds: ["magic"], f: {names: ["ロック・アラディン"]}, dur: "static"}])],
    [/自分の\[ロック・アラディン\]がいるなら、このスピリットは、疲労状態で自分のフィールドに残る/, {steps: [{op: "if", c: {t: "count", who: "me", type: "spirit", f: {names: ["ロック・アラディン"]}, min: 1}, skip: 1}, {op: "revive", tapped: true}]}]],
  "BS17-072": [[/自分の\[ロック・アラディン\]すべては、相手のスピリットの効果を受けない/, ST([{op: "flag", tgt: "all", who: "me", k: "armor", v: "赤紫緑白黄青", kinds: ["spirit"], f: {names: ["ロック・アラディン"]}, dur: "static"}])],
    [/回復状態の相手のスピリットが3体になるように相手のスピリットを疲労させる/, {steps: [{op: "tapDownTo", who: "op", n: 3}, {op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "op", f: {state: "up"}}, TAP]}]],
  "BS17-066": [[/相手のスピリットによって自分のライフが減った時、ボイドからコア1個を自分のリザーブに置く/, {kind: "event", trig: null, ev: {ev: "life_lost", subj: "me", byOp: true}, text: "相手のスピリットによって自分のライフが減った時、ボイドからコア1個を自分のリザーブに置く（推定：アタックで減ったときを数える）", steps: [{op: "addcore", from: "void", n: 1, to: "reserve"}]}], [/相手がマジックカードを2回以上使用した時、相手のメインステップを終了する/, {kind: "event", trig: null, ev: {ev: "magic", subj: "opMagic"}, text: "相手がマジックカードを2回以上使用した時、相手のメインステップを終了する", steps: [{op: "if", c: {t: "op_magic_ge", n: 2}, skip: 1}, {op: "endMain"}]}]],
  "BS17-033": [[/このスピリットのブレイヴ1つを手札に戻すことができる/, {steps: [{op: "may", what: "このスピリットのブレイヴ1つを手札に戻す"}, {op: "selSrc"}, {op: "braveKill", to: "hand"}]}]],
  "PX16": [[/自分のスピリット1体が持つ『破壊時』効果1つを、スピリットを破壊させずに発揮させる/, RF("BS13-052", "自分のスピリット1体が持つ『破壊時』効果1つを")]],
  "BS16-073": [[/このターン中、自分のスピリット1体に“【激突】/, {steps: [SEL1("me"), {op: "flag", tgt: "sel", k: "forceBlock", dur: "turn", kws: ["激突"]}]}]],
  "BS16-018": [[/「覇皇」\/「雄将」を持つスピリットカード1枚を破棄することで▷疲労状態のコスト6以下の相手のスピリット1体を破壊する/, {steps: [{op: "may", what: "手札の系統：「覇皇」/「雄将」を持つスピリットカード1枚を破棄して、疲労状態のコスト6以下の相手のスピリット1体を破壊する"}, {op: "hsel", f: {fam: ["覇皇", "雄将"]}, type: "spirit", n: 1, upto: false, cost: true}, {op: "act", what: "discard", tgt: "sel"}, {op: "ifdid"}, SEL1("op", "spirit", {state: "tapped", costMax: 6}), DESTROY]}]],
  "BS16-055": [[/自分のトラッシュにあるバースト効果を持たない赤のスピリットカード1枚を手札に戻し、相手のネクサス1つを破壊する/, {steps: [{op: "tsel", f: {hasBurst: false, color: "赤"}, type: "spirit", n: 1, upto: false}, BOUNCE, SEL1("op", "nexus"), DESTROY]}]],
  "BS16-017": [[/「霊獣」を持つ自分のスピリット1体につき、相手のスピリット1体のコア1個を相手のリザーブに置く/, {steps: [{op: "count", what: "field", who: "me", type: "spirit", f: {fam: ["霊獣"]}, per: 1}, {op: "sel", who: "op", type: "spirit", n: 1, upto: true, chooser: "me", f: {}, mult: true}, {op: "rmcore", tgt: "sel", n: 1, to: "reserve", keepSoul: false}]}]],
  "BS16-042": [[/相手のライフが減ったとき、自分のトラッシュのマジックカード1枚を指定する/, {kind: "event", trig: null, ev: {ev: "life_lost", subj: "opp"}, text: "相手のライフが減ったとき、自分のトラッシュのマジックカード1枚を手札に戻す", steps: [{op: "tsel", f: {}, type: "magic", n: 1, upto: false}, BOUNCE]}]],
  "BS16-069": [[/「四道」を持つ自分のスピリットが破壊された時、その破壊されたスピリット1体をデッキの上に戻すことができる/, {kind: "event", trig: null, ev: {ev: "destroyed_any", subj: "mine", f: {fam: ["四道"]}}, text: "系統：「四道」を持つ自分のスピリットが破壊された時、そのスピリットをデッキの上に戻せる", steps: [{op: "may", what: "破壊されたスピリットをデッキの上に戻す"}, {op: "selev"}, {op: "act", what: "deck_top", tgt: "sel"}]}],
    [/自分の手札にある黄のスピリットカード1枚を破棄することで▷ドローの枚数を\+1枚する/, {kind: "trigger", trig: ["draw_self"], text: "手札の黄のスピリットカード1枚を破棄して、1枚多くドローする", steps: [{op: "may", what: "手札の黄のスピリットカード1枚を破棄して、1枚多くドローする"}, {op: "hsel", f: {color: "黄"}, type: "spirit", n: 1, upto: false}, {op: "act", what: "discard", tgt: "sel"}, {op: "ifdid"}, {op: "draw", n: 1}]}]],
  "BS17-036": [[/シンボルが1つの自分の合体しているスピリットすべてはブロックされない/, ST([{op: "flag", tgt: "all", who: "me", k: "unblockable", f: {fused: true, symEq: 1}, dur: "static"}])],
    [/赤\/白のブレイヴとの合体時、自分の合体しているスピリットすべては、相手のスピリットの効果を受けない/, {kind: "static", text: "赤/白のブレイヴとの合体時、自分の合体スピリットすべては、相手のスピリットの効果を受けない", steps: [{op: "if", c: {t: "self_brv_color", v: "赤白"}, skip: 1}, {op: "flag", tgt: "all", who: "me", k: "armor", v: "赤紫緑白黄青", kinds: ["spirit"], f: {fused: true}, dur: "static"}]}], [/紫\/緑\/黄\/青のブレイヴとの合体時、自分の合体しているスピリットすべては、相手のマジックの効果を受けない/, {kind: "static", text: "紫/緑/黄/青のブレイヴとの合体時、自分の合体スピリットすべては、相手のマジックの効果を受けない", steps: [{op: "if", c: {t: "self_brv_color", v: "紫緑黄青"}, skip: 1}, {op: "flag", tgt: "all", who: "me", k: "armor", v: "赤紫緑白黄青", kinds: ["magic"], f: {fused: true}, dur: "static"}]}]],
  "BS17-050": [[/相手がバーストをセットした時、ボイドからコア1個を自分のスピリット\/ネクサスに置く/, {kind: "event", trig: null, ev: {ev: "burst_set", subj: "opp"}, text: "相手がバーストをセットした時、ボイドからコア1個を自分のスピリット/ネクサスに置く", steps: [SEL1("me", "both"), {op: "addcore", from: "void", n: 1, to: "sel"}]}]],
  "BS17-068": [[/「機獣」を持つ自分のスピリットが相手によって破壊された時、破壊されたスピリット1体を手札に戻す/, {kind: "event", trig: null, ev: {ev: "destroyed_any", subj: "mine", f: {fam: ["機獣"]}, how: "相手によって"}, text: "系統：「機獣」を持つ自分のスピリットが相手によって破壊された時、そのスピリットを手札に戻す", steps: [{op: "selev"}, BOUNCE]}],
    [/相手のバーストが発動した時、相手は、相手のリザーブのコア2個を相手のトラッシュに置かなければ、その効果を発揮できない/, {kind: "static", ev: null, text: "相手は、リザーブのコア2個をトラッシュに置かなければ、バーストの効果を発揮できない", steps: [{op: "flag", tgt: "rule", who: "op", k: "burstTax", v: 2, dur: "static"}]}]],
  "BS17-083": [[/『召喚時』効果を持つスピリットすべてを疲労させる/, {steps: [{op: "sel", who: "any", type: "spirit", all: true, f: {hasTrig: "summon"}}, TAP]}]],
  "BS17-X04": [[/相手のスピリットすべては、次の『相手のリフレッシュステップ』で回復できない/, {steps: [{op: "sel", who: "op", type: "spirit", all: true, f: {}}, {op: "skipRefresh"}]}],
    [/このスピリットのブレイヴ1つにつき、相手のスピリット\/ネクサス1つを手札に戻す/, {steps: [{op: "count", what: "selfBrv", per: 1}, {op: "sel", who: "op", type: "both", n: 1, upto: true, chooser: "me", f: {}, mult: true}, BOUNCE]}],
    [/さらに、シンボルを持たないブレイヴ1つと合体できる/, {kind: "static", text: "このスピリットは、さらに、シンボルを持たないブレイヴ1つと合体できる", steps: [{op: "flag", tgt: "self", k: "brave2", noSym: true, dur: "static"}]}]],
  "BS18-040": [[/このスピリットとバトルしたコスト4以下の相手のスピリットをLv1として扱う/, {kind: "static", trig: null, period: "アタック/ブロック中", text: "このスピリットとバトルしているコスト4以下の相手のスピリットをLv1として扱う", steps: [{op: "if", c: {t: "battle_foe_f", f: {costMax: 4}}, skip: 1}, {op: "flag", tgt: "self", k: "battleFoeLv", v: 1, dur: "static"}]}],
    [/相手のスピリット\/ネクサスの効果でボイドからコアが増えたとき、増えたコア1個につき/, {kind: "event", trig: null, ev: {ev: "void_core", subj: "anyone", byWho: "op", srcKinds: ["spirit", "nexus"]}, text: "相手のスピリット/ネクサスの効果でボイドからコアが増えたとき、増えたコア1個につき、1枚ドローできる", steps: [{op: "may", what: "増えたコア1個につき1枚ドローする"}, {op: "count", what: "evN", per: 1}, {op: "draw", n: 1, mult: true}]}]],
  "BS18-053": [[/シンボル2つ以上の自分のスピリットがアタックしている間、相手は、手札にあるマジックカードを使用できない/, ST([{op: "if", c: {t: "attacker_f", f: {symMin: 2}}, skip: 1}, {op: "flag", tgt: "rule", who: "op", k: "magicRule", v: {all: true}, dur: "static"}], "シンボル2つ以上の自分のスピリットがアタックしている間、相手は手札のマジックカードを使えない")]],
  "BS18-057": [[/自分の手札のシンボル2つを持つスピリットカード1枚をコストを支払わずに召喚できる/, {steps: [{op: "hsel", f: {symEq: 2}, type: "spirit", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true, noTrig: true}]}]],
  "BS18-060": [[/お互いの手札にあるカードすべてのコストを8にする/, {steps: [{op: "turnRule", r: {k: "costSet", who: "both", v: 8}, text: "このターン中、お互いの手札のカードすべてのコストを8にする（推定：このターンの間）"}]}]],
  "BS18-069": [[/自分のスピリットが相手によって破壊された時、ターンに1回、自分の手札のカード名に「グリム」と入っているスピリットカード1枚をコストを支払わずに召喚できる/, {kind: "event", trig: null, once: true, ev: {ev: "destroyed_any", subj: "mine", f: {}, how: "相手によって"}, text: "自分のスピリットが相手によって破壊された時、ターンに1回、手札のカード名に「グリム」と入っているスピリットカード1枚をコストを支払わずに召喚できる", steps: [{op: "hsel", f: {nameHas: "グリム"}, type: "spirit", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true}]}]],
  "BS18-X03": [[/相手のライフのコア1個を相手のリザーブに置き、このスピリットを回復させる/, {steps: [{op: "delay", ev: "bp_win", tgt: "self", dur: "battle", text: "このバトル中、このスピリットがBP比べで相手のスピリットだけを破壊した時、相手のライフのコア1個をリザーブに置き、このスピリットを回復させる", steps: [{op: "life", n: 1, to: "reserve"}, UNTAP_SELF]}]}]],
  "BS15-X01": [[/相手の合体しているスピリットのブレイヴ1つか、相手のネクサス1つを破壊する/, {steps: [{op: "delay", ev: "bp_win", tgt: "self", dur: "battle", text: "このバトル中、このスピリットがBP比べで相手のスピリットだけを破壊した時、相手のブレイヴ1つか、相手のネクサス1つを破壊する", steps: [{op: "choice", q: "どちらを破壊する？", a: "相手の合体しているスピリットのブレイヴ1つ", b: "相手のネクサス1つ", skipA: 3}, SEL1("op", "spirit", {fused: true}), {op: "braveKill"}, {op: "jump", n: 2}, SEL1("op", "nexus"), DESTROY]}]}]],
  "P058": [[/自分のネクサスが配置されたとき、配置されたネクサス1つにつき、コスト3以下の相手のスピリット1体を破壊する/, {kind: "event", trig: null, ev: {ev: "placed", subj: "mine", f: {orNexus: true}}, text: "自分のネクサスが配置されたとき、コスト3以下の相手のスピリット1体を破壊する", steps: [SEL1("op", "spirit", {costMax: 3}), DESTROY]}]],
  "P064": [[/自分のバーストがあるなら、コスト6以上の相手のスピリットすべては、召喚されたとき疲労する/, {kind: "event", trig: null, pre: {t: "burst_set"}, ev: {ev: "summoned", subj: "op", f: {costMin: 6}}, text: "自分のバーストがあるなら、コスト6以上の相手のスピリットは召喚されたとき疲労する", steps: [{op: "selev"}, TAP]}]],
  "P074": [[/自分のリザーブのコア2個を自分のトラッシュに置くことで▷相手はバーストを発動できない/, {steps: [{op: "may", what: "自分のリザーブのコア2個をトラッシュに置いて、このバトル中、相手はバーストを発動できなくする"}, {op: "rsvmove", who: "me", n: 2, to: "trash"}, {op: "ifdid"}, {op: "battleRule", k: "noBurst", text: "このバトル中、相手はバーストを発動できない"}]}]],
  "P076": [[/自分がマジックカードを使用した時、使用したマジックカードのコスト以下の相手のスピリット1体を手札に戻す/, {kind: "event", trig: null, ev: {ev: "magic", subj: "me", f: {}}, text: "自分がマジックカードを使用した時、使用したマジックカードのコスト以下の相手のスピリット1体を手札に戻す", steps: [SEL1("op", "spirit", {costLeEvMagic: true}), BOUNCE]}]],
  "P078": [[/自分の緑\/白のスピリットがいる間、『破壊時』相手によって破壊されたなら、このスピリットは疲労状態で自分のフィールドに残る/, {kind: "trigger", trig: ["destroyed"], ev: null, text: "自分の緑/白のスピリットがいる間、相手によって破壊されたなら、このスピリットは疲労状態でフィールドに残る", steps: [{op: "if", c: {t: "and", a: {t: "died_byop"}, b: {t: "count", who: "me", type: "spirit", f: {colorIn: ["緑", "白"]}, min: 1}}, skip: 1}, {op: "revive", tapped: true}]}],
    [/自分の赤\/紫\/青のスピリットがいる間、このスピリットは、コスト6以上の相手のスピリットにブロックされない/, {steps: [{op: "if", c: {t: "count", who: "me", type: "spirit", f: {colorIn: ["赤", "紫", "青"]}, min: 1}, skip: 1}, {op: "flag", tgt: "self", k: "unblockBy", by: {costMin: 6}, dur: "battle"}]}]],
  "BS17-005": [[/自分のバーストがあるなら、系統：「覇皇」\/「雄将」を持つ自分のスピリットがアタックした時、1枚ドローする/, {kind: "event", trig: null, pre: {t: "burst_set"}, ev: {ev: "attack", subj: "mine", f: {fam: ["覇皇", "雄将"]}}, text: "自分のバーストがあるなら、系統：「覇皇」/「雄将」を持つ自分のスピリットがアタックした時、1枚ドローする", steps: [{op: "draw", n: 1}]}]],
  "BS17-063": [[/カード名に「闇騎士」と入っている自分のスピリットが相手のスピリット\/マジックの効果で破壊された時、相手は、相手のスピリット1体を破壊する/, {kind: "event", trig: null, ev: {ev: "destroyed_any", subj: "mine", f: {nameHas: "闇騎士"}, how: "相手の効果で"}, text: "カード名に「闇騎士」と入っている自分のスピリットが相手の効果で破壊された時、相手は相手のスピリット1体を破壊する（推定：ネクサスの効果も数える）", steps: [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "op", f: {}}, DESTROY]}],
    [/相手のスピリット\/(?:ブレイヴ\/)?ネクサスの効果では、ターンに1個までしか/, {kind: "static", text: "相手のスピリット/ブレイヴ/ネクサスの効果では、ターンに1個までしか、相手のボイド/トラッシュからコアを相手のライフ/フィールド/リザーブに置けない", steps: [{op: "flag", tgt: "rule", who: "op", k: "coreGainCap", dur: "static"}]}]],
  "BS16-082": [[/BPのかわりにLvを比べ、Lvの低いスピリットが破壊される/, {steps: [{op: "turnRule", r: {k: "lvCompareTurn", who: "both"}, text: "このターン中、バトルはBPのかわりにLvを比べる"}]}]],
  "BS16-X06": [[/バトル終了時、自分のトラッシュにあるネクサスカード1枚を、コストを支払わずに配置できる/, {steps: [{op: "delay", ev: "battle_end", tgt: "self", dur: "battle", text: "バトル終了時、トラッシュのネクサスカード1枚をコストを支払わずに配置できる", steps: [{op: "tsel", f: {}, type: "nexus", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "配置", free: true}]}]}]],
  "BS17-021": [[/このスピリットのアタックで相手のライフが減ったとき、相手はバーストを発動できない/, {steps: [{op: "battleRule", k: "noBurst", text: "このバトル中、相手はバーストを発動できない（推定：ライフが減ったときのバーストを止める）"}]}]],
  "BS18-073": [[/このターン中、自分の手札にある系統：「覇皇」を持つスピリットカードすべてのコストを、自分のライフと同じ数にする/, {steps: [{op: "turnRule", r: {k: "costSet", who: "me", v: "life", type: "spirit", f: {fam: ["覇皇"]}}, text: "このターン中、手札の系統：「覇皇」を持つスピリットカードすべてのコストを、自分のライフと同じ数にする"}]}]],
  "BS17-011": [[/このスピリットはカード名に「闇騎士」が入っているものとして扱う/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "nameAs", v: "闇騎士", dur: "static"}]}]],
  "BS18-059": [[/自分の手札にあるマジックカードすべての軽減シンボルすべてを黄として扱う/, {steps: [{op: "turnRule", r: {k: "redAs", who: "me", type: "magic", v: "黄"}, text: "このターン中、手札のマジックカードの軽減シンボルをすべて黄として扱う（推定：このターン中）"}]}]],
  "BS18-012": [[/その破棄したカード1枚につき、相手のスピリット1体のコア1個/, {steps: [{op: "hsel", f: {}, type: null, n: 2, upto: true}, {op: "act", what: "discard", tgt: "sel"}, {op: "count", what: "sel", per: 1}, {op: "sel", who: "op", type: "spirit", n: 1, upto: true, chooser: "me", f: {}, mult: true}, {op: "rmcore", tgt: "sel", n: 1, to: "trash", keepSoul: false}]}]],
  "BS18-006": [[/自分のバーストがセットされていなければ、自分の手札にあるバースト効果を持つカード1枚をセットできる/, {steps: [{op: "if", c: {t: "burst_set", none: true}, skip: 2}, {op: "hsel", f: {hasBurst: true}, type: null, n: 1, upto: true}, {op: "burstSet", from: "sel"}]}],
    [/自分のバースト1つを破棄することで▷このスピリットと同じLvの相手のスピリット1体を破壊する/, {steps: BDC("このスピリットと同じLvの相手のスピリット1体を破壊する").concat([SEL1("op", "spirit", {lvEqSelf: true}), DESTROY])}]],
  "BS17-014": [[/【装甲】\/【重装甲】を持つ相手のスピリットとバトルしている自分のスピリットすべてをBP\+3000する/, {kind: "static", steps: [{op: "bpall", f: {foeF: {kwIn: ["装甲", "重装甲"]}}, d: 3000}]}],
    [/ボイドから相手のライフにコアが置かれたとき、置かれたコア1個につき/, {kind: "event", trig: null, ev: {ev: "life_up", subj: "opp", fromVoid: true}, text: "ボイドから相手のライフにコアが置かれたとき、置かれたコア1個につき、相手は、相手の手札2枚を破棄する", steps: [{op: "count", what: "evN", per: 1}, {op: "hand", who: "op", n: 2, to: "trash", mult: true}]}]],
  "BS18-083": [[/自分の青のシンボルを合計し、その合計数以下のコストの相手のスピリット1体を破壊する/, {steps: [SEL1("op", "spirit", {costLeSyms: "青"}), DESTROY]}]],
  "BS16-045": [[/自分のバースト1つを破棄することで▷自分のライフが5になるように、ボイドからコアを置く/, {steps: BDC("ライフが5になるようにボイドからコアを置く").concat([{op: "addcore", from: "void", to: "life", untilN: 5}])}]],
  "BS17-079": [[/このバトル中、ブロックしている自分のスピリットが破壊された時、そのスピリットを疲労状態で自分のフィールドに残す/, {steps: [{op: "turnTrig", ev: {ev: "destroyed_any", subj: "mine", f: {battle: "ブロック"}}, text: "ブロックしている自分のスピリットが破壊された時、疲労状態でフィールドに残す（推定：このターン中のブロック）", steps: [{op: "revive", tgt: "ev", tapped: true}]}]}]],
  "BS18-X05": [[/このスピリットは、相手によって破壊された時、手札かデッキの上に戻ることができる/, {kind: "trigger", trig: ["destroyed"], ev: null, text: "相手によって破壊された時、手札かデッキの上に戻せる", steps: [{op: "if", c: {t: "died_byop"}, skip: 5}, {op: "may", what: "手札かデッキの上に戻す"}, {op: "choice", q: "どこに戻す？", a: "手札", b: "デッキの上", skipA: 2}, {op: "act", what: "bounce", tgt: "self"}, {op: "jump", n: 1}, {op: "act", what: "deck_top", tgt: "self"}]}]],
  "BS17-003": [[/自分のバーストがあるなら、相手の合体しているスピリット1体を指定し、そのスピリットにアタックできる/, {steps: [{op: "if", c: {t: "burst_set"}, skip: 2}, {op: "sel", who: "op", type: "spirit", n: 1, upto: true, chooser: "me", f: {fused: true}}, {op: "designate"}]}]],
  "BS18-003": [[/『召喚時』効果を持つ相手のスピリット1体を指定し、そのスピリットにアタックできる/, {steps: [{op: "sel", who: "op", type: "spirit", n: 1, upto: true, chooser: "me", f: {hasTrig: "summon"}}, {op: "designate"}]}]],
  "BS18-022": [[/系統：「雄将」を持つ自分のスピリットがアタックしている間、相手は、バースト条件が\[相手のスピリットのアタック後\]のバーストを発動できない/, {kind: "static", steps: [{op: "if", c: {t: "attacker_f", f: {fam: ["雄将"]}}, skip: 1}, {op: "flag", tgt: "rule", who: "op", k: "noBurstCond", v: "相手のスピリットのアタック後", dur: "static"}]}]],
  "BS18-023": [[/系統：「雄将」を持つ自分のスピリットがアタックしている間、相手は、バースト条件が\[相手による自分のスピリット破壊後\]のバーストを発動できない/, {kind: "static", steps: [{op: "if", c: {t: "attacker_f", f: {fam: ["雄将"]}}, skip: 1}, {op: "flag", tgt: "rule", who: "op", k: "noBurstCond", v: "相手による自分のスピリット破壊後", dur: "static"}]}]],
  "BS18-X06": [[/相手は、ブロック前のフラッシュタイミングで、相手の手札にあるコスト4以上のカードを使えない/, {steps: [{op: "battleRule", k: "handBanF", v: {preBlock: true, f: {costMin: 4}}, text: "相手は、ブロック前のフラッシュタイミングで手札のコスト4以上のカードを使えない"}]}]],
  "P077": [[/相手は、疲労状態の自分のネクサスと同じコストのマジックカードを使用できない/, {steps: [{op: "battleRule", k: "handBanF", v: {type: "magic", nxTappedCost: true}, text: "相手は、疲労状態の自分のネクサスと同じコストのマジックカードを使えない（推定：このバトル中。コストはアタック時に決める）"}]}]],
  "BS16-027": [[/相手のスピリットが破壊された時、そのスピリットと同じ系統を持つ相手のスピリットすべてを疲労させる/, {steps: [{op: "turnTrig", ev: {ev: "destroyed_any", subj: "op"}, text: "相手のスピリットが破壊された時、同じ系統を持つ相手のスピリットすべてを疲労させる（推定：このターン中）", steps: [{op: "sel", who: "op", type: "spirit", all: true, chooser: "me", f: {famShareEv: true}}, TAP]}]}]],
  "BS18-X04": [[/破壊したスピリット以外の、破壊したスピリットと同じ系統を持つ相手のスピリットすべてを手札に戻す/, {steps: [{op: "delay", ev: "bp_win", tgt: "self", dur: "battle", text: "BP比べで破壊した時、同じ系統の相手のスピリットすべてを手札に戻す（推定：BP比べで破壊したとき）", steps: [{op: "sel", who: "op", type: "spirit", all: true, chooser: "me", f: {killFam: true}}, BOUNCE]}]}],
    [/重装甲：∞/, {kind: "static", text: "【重装甲：∞】このスピリットは、相手のフィールドにあるシンボルの色の相手の効果を受けない", steps: [{op: "flag", tgt: "self", k: "armor", v: "$opSym", kws: ["重装甲"], dur: "static"}]}]],
  "BS18-084": [[/相手のバースト1つをオープンする。そのカードがスピリットカードのとき破棄する/, {steps: [{op: "burstReveal", who: "op", kind: "spirit", hit: "trash", miss: "keep"}]}]],
  "BS17-049": [[/自分のネクサス1つを疲労させることで▷相手のバースト1つの内容を見る/, {steps: [{op: "may", what: "自分のネクサス1つを疲労させて、相手のバーストを見る"}, SEL1("me", "nexus", {state: "up"}), TAP, {op: "ifdid"}, {op: "burstReveal", who: "op", peek: true}]}]],
  "BS17-004": [[/バースト効果を持つ自分のスピリット1体をバーストとしてセットできる/, {steps: [{op: "sel", who: "me", type: "spirit", n: 1, upto: true, chooser: "me", f: {hasBurst: true}}, {op: "burstSet", from: "sel"}]}]],
  "BS17-034": [[/このバトル中、このスピリットがBP比べで相手のスピリットだけを破壊した時、破壊したスピリット1体をデッキの上に戻すことができる/, {steps: [{op: "delay", ev: "bp_win", tgt: "self", dur: "battle", text: "BP比べで相手のスピリットだけを破壊した時、そのスピリットをデッキの上に戻せる", steps: [{op: "may", what: "破壊したスピリットをデッキの上に戻す"}, {op: "selKill"}, {op: "act", what: "deck_top", tgt: "sel"}]}]}]],
  "BS18-054": [[/このバトル中、このスピリットがBP比べで相手のスピリットだけを破壊した時、相手は、次のターンの『相手のメインステップ』を行えない/, {steps: [{op: "delay", ev: "bp_win", tgt: "self", dur: "battle", text: "BP比べで相手のスピリットだけを破壊した時、相手は次のターンのメインステップを行えない", steps: [{op: "skipMainNext"}]}]}]],
  "P071": [[/相手のデッキを上から2枚破棄し、バースト効果を持つカードが破棄されたとき、ボイドからコア1個を自分のスピリットに置く/, {steps: [{op: "mill", n: 2}, {op: "if", c: {t: "milled_f", f: {hasBurst: true}}, skip: 2}, SEL1("me"), {op: "addcore", from: "void", n: 1, to: "sel"}]}]],
  "BS15-X06": [[/相手のデッキを上から、このスピリットのLv1につき5枚破棄し、バースト効果を持つカードが破棄されたとき、相手のスピリット1体を破壊する/, {steps: [{op: "mill", n: "lv", mul: 5}, {op: "if", c: {t: "milled_f", f: {hasBurst: true}}, skip: 2}, SEL1("op"), DESTROY]}]],
  "BS16-060": [[/自分のネクサス1つを破壊することで▷相手のデッキを上から、破壊したネクサスのコストと同じ枚数破棄する/, {steps: [{op: "may", what: "自分のネクサス1つを破壊して、相手のデッキをそのコストと同じ枚数破棄する"}, SEL1("me", "nexus"), DESTROY, {op: "ifdid"}, {op: "mill", n: "selCost"}]}]],
  "BS18-058": [[/このスピリットは、【転召】を持たない相手のスピリットを疲労状態でブロックできる/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "blockTapped", af: {kwNot: "転召"}, dur: "static"}]}]],
  "P063": [[/このスピリットは、このスピリットのコスト以下の相手のスピリットすべてを疲労状態でブロックできる/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "blockTapped", af: {costMax: 6}, dur: "static"}]}]],
  "BS16-065": [[/自分の\[烈の覇王セイリュービ\]\/\[クマタカンウ\]\/\[バーバリ・チョウヒ\]すべてに“『アタック\/ブロック時』相手はバーストを発動できない”を与える/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "grant", v: {id: 900, line: "『アタック/ブロック時』相手はバーストを発動できない", lv: null, trig: ["attack", "block"], period: null, act: null, once: false, kind: "trigger", steps: [{op: "battleRule", k: "noBurst", text: "このバトル中、相手はバーストを発動できない"}], text: "相手はバーストを発動できない", granted: true}, f: {names: ["烈の覇王セイリュービ", "クマタカンウ", "バーバリ・チョウヒ"]}, orSelf: false, dur: "static"}]}],
    [/【神速】で自分の手札にあるスピリットカードを召喚するとき、召喚コストの支払いと上に置くコアをフィールドからも使用できる/, {kind: "static", text: "【神速】で手札のスピリットカードを召喚するとき、コストの支払いと置くコアをフィールドからも使用できる", steps: [{op: "flag", tgt: "rule", who: "me", k: "shinsokuSrc", v: "any", dur: "static"}]}]],
  "BS15-X05": [[/自分のリザーブのコア2個を自分のトラッシュに置くことで▷このバトル中、相手のスピリット1体のLv1\/Lv2\/Lv3\/Lv4BPを2000として扱う/, {steps: [{op: "rsvmove", who: "me", n: 2, to: "trash"}, {op: "ifdid"}, SEL1("op"), {op: "flag", tgt: "sel", k: "bpSet", v: 2000, dur: "battle"}]}]],
  "BS16-054": [[/相手は、相手のリザーブのコア2個を相手のトラッシュに置かなければブロックできない/, {steps: [{op: "selev"}, {op: "flag", tgt: "sel", k: "blockTax", v: 2, dur: "battle"}]}]],
  "BS16-067": [[/相手は、相手のリザーブのコア2個を相手のトラッシュに置かなければ、バーストをセットできない/, {kind: "static", steps: [{op: "flag", tgt: "rule", who: "op", k: "burstSetTax", v: 2, dur: "static"}]}],
    [/系統：「覇皇」\/「雄将」を持つ自分のスピリットすべてに“【氷壁：紫\/黄\/青】/, {kind: "static", text: "系統：「覇皇」/「雄将」を持つ自分のスピリットすべてに【氷壁：紫/黄/青】（相手のターン、相手の紫/黄/青のマジックの効果を、疲労させて無効にする）を与える", steps: [{op: "flag", tgt: "all", who: "me", k: "grant", f: {fam: ["覇皇", "雄将"]}, v: {id: 902, granted: true, kind: "static", period: "相手のターン", lv: null, text: "【氷壁：紫/黄/青】相手の紫/黄/青のマジックの効果を、このスピリットを疲労させて無効にする", kw: "氷壁", steps: [{op: "flag", tgt: "rule", who: "me", k: "magicNegate", colors: "紫黄青", pay: "tapSelf", dur: "static"}]}, dur: "static"}]}]],
  "BS16-014": [[/相手によって自分のデッキからこのスピリットカードが破棄されたとき、相手のライフのコア1個をボイドに置く/, {kind: "event", zone: "trash", lv: null, ev: {ev: "milled", subj: "selfMilled", byOp: true}, text: "相手によってデッキから破棄されたとき、相手のライフのコア1個をボイドに置く", steps: [{op: "life", who: "op", n: 1, to: "void"}]}]],
  "BS16-002": [[/相手のスピリットの効果によって自分のデッキからこのスピリットカードが破棄されたとき、そのスピリットを破壊する/, {kind: "event", zone: "trash", lv: null, ev: {ev: "milled", subj: "selfMilled", byOp: true, srcKinds: ["spirit"]}, text: "相手のスピリットの効果でデッキから破棄されたとき、そのスピリットを破壊する。このターン中、自分のデッキは破棄されない", steps: [{op: "selEvSrc"}, DESTROY, {op: "turnRule", r: {k: "noMill", who: "me"}, text: "自分のデッキは破棄されない"}]}]],
  "P061": [[/相手のスピリットの効果によって自分のデッキが1度に10枚以上破棄されたとき、相手のライフのコア2個をリザーブに置く/, {kind: "event", trig: null, ev: {ev: "milled", subj: "me", byOp: true, min: 10, srcKinds: ["spirit"]}, text: "相手のスピリットの効果でデッキが一度に10枚以上破棄されたとき、相手のライフのコア2個をリザーブに置く", steps: [{op: "life", who: "op", n: 2, to: "reserve"}]}]],
  "BS17-070": [[/相手によって自分のデッキからバースト効果を持つカードが破棄されたとき、そのカードを手札に加える/, {kind: "event", trig: null, ev: {ev: "milled_self", subj: "mine", f: {hasBurst: true}}, text: "相手によってデッキからバースト効果を持つカードが破棄されたとき、手札に加える。このターン中、自分のデッキは破棄されない", steps: [{op: "selev"}, {op: "act", what: "bounce", tgt: "sel"}, {op: "turnRule", r: {k: "noMill", who: "me"}, text: "自分のデッキは破棄されない"}]}]],
  "BS17-074": [[/同じカード名で2体以上いる相手のスピリット1体を指定する。指定したスピリットと同じカード名の相手のスピリットすべてを破壊する/, {steps: [SEL1("op", "spirit", {hasDup: true}), {op: "sel", who: "op", type: "spirit", all: true, f: {nameEqSel: true}}, DESTROY]}]],
  "BS16-X05": [[/系統：「四道」を持つ自分のスピリットが6体以上いるとき、相手のスピリットすべてを好きな順番でデッキの上に戻す/, {steps: [{op: "if", c: {t: "count", who: "me", type: "spirit", f: {fam: ["四道"]}, min: 6}}, {op: "sel", who: "op", type: "spirit", all: true, f: {}}, {op: "act", what: "deck_top", tgt: "sel"}]}], [/「アルカナマスター・オズ」以外の黄のスピリットカード3枚までを、コストを支払わずに召喚できる/, {text: "相手によって破壊されたなら、手札/トラッシュにある「アルカナマスター・オズ」以外の黄のスピリットカード3枚までを、コストを支払わずに召喚できる（『召喚時』は発揮されない）", steps: [{op: "hsel", alsoTrash: true, type: "spirit", f: {color: "黄", notName: "アルカナマスター・オズ"}, n: 3, upto: true}, {op: "summon", tgt: "sel", free: true, noTrig: true}]}]],
  "BS18-048": [[/お互い、スピリット\/ネクサス\/マジックの効果で、手札を増やすことができない/, ST([{op: "flag", tgt: "rule", who: "both", k: "noFxHand", addOnly: true, dur: "static"}], "お互い、スピリット/ネクサス/マジックの効果で、手札を増やすことができない")]],
  "BS16-047": [[/自分のネクサスが破壊された時、このスピリットのコア1個を自分のトラッシュに置くことで/, {ev: {ev: "destroyed_any", subj: "myNexus"}, text: "自分のネクサスが破壊された時、このスピリットのコア1個をトラッシュに置いて、破壊されたネクサスを同じ状態でフィールドに残せる", steps: [{op: "may", what: "このスピリットのコア1個をトラッシュに置いて、ネクサスを残す"}, {op: "rmcore", tgt: "self", n: 1, to: "trash", keepSoul: false}, {op: "ifdid"}, {op: "revive", tgt: "ev"}]}]],
  "BS18-X01": [[/自分のライフのコア1個をこのスピリットに置くことで▷このターン中、自分のスピリットすべてをBP\+5000する/, {text: "ライフのコア1個をこのスピリットに置いて、このターン中、自分のスピリットすべてをBP+5000", steps: [{op: "may", what: "ライフのコア1個をこのスピリットに置く"}, {op: "life", who: "me", n: 1, to: "reserve"}, {op: "ifdid"}, {op: "movecore", n: 1, from: "reserve", tgt: "self"}, {op: "sel", who: "me", type: "spirit", all: true, f: {}}, {op: "bp", tgt: "sel", d: 5000, dur: "turn"}]}],
    [/系統：「覇皇」を持つ自分のスピリット1体のコアすべてをボイドに置くことで/, {kind: "event", trig: null, burst: "自分のライフ減少後", zone: "burst", ev: {ev: "life_lost", subj: "me"}, text: "【バースト転召】自分のライフ減少後：系統：「覇皇」を持つ自分のスピリット1体のコアすべてをボイドに置くことで、このスピリットカードを召喚する。その後、ライフが5になるまでコアを置く", steps: [{op: "may", what: "バーストを発動する", burst: true}, {op: "burstOpen"}, {op: "if", c: {t: "count", who: "me", type: "spirit", f: {fam: ["覇皇"]}, min: 1}, skip: 7}, {op: "may", what: "系統：「覇皇」を持つ自分のスピリット1体のコアすべてをボイドに置く"}, SEL1("me", "spirit", {fam: ["覇皇"]}), {op: "rmcore", tgt: "sel", until: 0, to: "void", keepSoul: false, pre: true}, {op: "ifdid"}, {op: "selSrc"}, {op: "summon", tgt: "sel", how: "召喚", free: true}, {op: "fillLife", n: 5}]}]],
  "P079": [[/このターン中、スピリット1体に、本来持っている色とは別に、もう1色、好きな色を与える/, {steps: [SEL1("any"), {op: "pickcolor", all6: true}, {op: "flag", tgt: "sel", k: "colorAs", v: "$color", dur: "turn"}]}]],
  "BS15-038": [[/このターン中、このスピリットと相手のスピリット1体に、本来持っている色とは別に、もう1色、好きな色を与えることができる/, {text: "このターン中、このスピリットと相手のスピリット1体に、もう1色、好きな色を与えられる（推定：2体に同じ色）", steps: [{op: "may", what: "このスピリットと相手のスピリット1体に色を与える"}, SEL1("op"), {op: "pickcolor", all6: true}, {op: "flag", tgt: "self", k: "colorAs", v: "$color", dur: "turn"}, {op: "flag", tgt: "sel", k: "colorAs", v: "$color", dur: "turn"}]}]],
  "BS15-008": [[/お互い、それぞれのスピリットの色1色を指定する。指定されなかった色のスピリットすべてを破壊する/, {text: "お互い、自分のスピリットの色1色を指定し、指定されなかった色のスピリットすべてを破壊する（推定：それぞれ自分のスピリットについて）", steps: [{op: "pickcolor", who: "me", must: true, as: "color"}, {op: "pickcolor", who: "op", chooser: "op", must: true, as: "color2"}, {op: "sel", who: "me", type: "spirit", all: true, f: {colorNot: "$color"}}, {op: "sel", who: "op", type: "spirit", all: true, add: true, f: {colorNot: "$color2"}}, DESTROY]}]],
  "BS15-035": [[/相手は、相手のスピリットの色1色を指定する。相手は、指定した色のみになるように、相手のスピリットを手札に戻す/, {text: "相手は、自分のスピリットの色1色を指定し、その色を持たないスピリットを手札に戻す（推定）", steps: [{op: "pickcolor", who: "op", chooser: "op", must: true}, {op: "sel", who: "op", type: "spirit", all: true, f: {colorNot: "$color"}}, BOUNCE]}]],
  "BS15-055": [[/相手は、相手のスピリットの色1色を指定する。指定されなかった色の相手のスピリットとネクサスすべてを破壊する/, {text: "相手は、自分のスピリットの色1色を指定する。指定されなかった色の相手のスピリットとネクサスすべてを破壊する", steps: [{op: "pickcolor", who: "op", chooser: "op", must: true}, {op: "sel", who: "op", type: "both", all: true, f: {colorNot: "$color"}}, DESTROY]}]],
  "BS15-075": [[/お互いのフィールド\/リザーブ\/トラッシュのコアの合計個数を比べ/, {steps: [{op: "coreEqual"}]}]],
  "BS16-036": [[/そのスピリットが持つ【氷壁】と同じ色の相手のスピリット1体を手札に戻す/, {text: "【氷壁】を持つ自分のスピリットがアタックした時、その【氷壁】と同じ色の相手のスピリット1体を手札に戻す", steps: [SEL1("op", "spirit", {colorKwEv: true, kwName: "氷壁"}), BOUNCE]}]],
  "BS16-039": [[/自分のスピリットすべてのコアの数は、相手によってLv1コストより少なくならない/, ST([{op: "flag", tgt: "all", who: "me", k: "coreFloorLv1Op", f: {}, dur: "static"}], "自分のスピリットすべてのコアの数は、相手によってLv1コストより少なくならない")],
    [/破棄されたカード5枚までを好きな順番でデッキの上に戻す/, {kind: "event", trig: null, ev: {ev: "milled", subj: "me", byOp: true, min: 10, srcKinds: ["spirit"]}, text: "相手のスピリットの効果でデッキが一度に10枚以上破棄されたとき、破棄されたカード5枚までをデッキの上に戻す（推定：順番は選ばない）", steps: [{op: "tsel", n: 5, upto: true, fromMilled: true}, {op: "act", what: "deck_top", tgt: "sel"}]}]],
  "BS17-055": [[/BP合計4000まで相手のスピリットを好きなだけ破壊する。自分の\[天剣の覇王ジーク・スサノ・フリード\]がいるとき/, {steps: [{op: "alt", c: {t: "count", who: "me", type: "spirit", f: {names: ["天剣の覇王ジーク・スサノ・フリード"]}, min: 1}, patch: {sum: {k: "bp", max: 7000}}}, {op: "sel", who: "op", type: "spirit", n: 99, upto: true, chooser: "me", f: {}, sum: {k: "bp", max: 4000}}, DESTROY]}]],
  "P075": [[/相手の手札が増えたとき、増えたカード1枚につき、相手は、相手の手札1枚を破棄する/, {kind: "event", trig: null, ev: {ev: "hand_added", subj: "opp"}, text: "相手の手札が増えたとき、増えた1枚につき相手は手札1枚を破棄（推定：効果で増えたとき）", steps: [{op: "count", what: "evN", per: 1}, {op: "hand", who: "op", n: 1, to: "trash", mult: true}]}]],
  "BS18-066": [[/以外で相手の手札が増えたとき、相手は、相手の手札1枚を破棄する/, {kind: "event", trig: null, period: null, ev: {ev: "hand_added", subj: "opp", notDrawStep: true}, text: "相手のドローステップ以外で相手の手札が増えたとき、相手は手札1枚を破棄（推定：効果で増えたとき）", steps: [{op: "hand", who: "op", n: 1, to: "trash"}]}]],
  "BS16-X04": [[/相手の手札が増えたとき、相手のバースト1つを破棄する/, {kind: "event", trig: null, ev: {ev: "hand_added", subj: "opp"}, text: "相手の手札が増えたとき、相手のバースト1つを破棄する", steps: [{op: "burstDiscard", who: "op"}]}]],
  "BS17-067": [[/このネクサスのシンボルを白のシンボル2つにする/, {kind: "static", text: "自分のメインステップの間、このネクサスのシンボルを白のシンボル2つにする（推定：召喚のときに効く）", steps: [{op: "flag", tgt: "self", k: "symSet", v: ["白", "白"], dur: "static"}]}]],
  "PX19": [[/お互いのトラッシュにあるカードすべては、この効果以外の一切の効果を受けず/, ST([{op: "flag", tgt: "rule", who: "both", k: "trashLock", dur: "static"}], "お互いのトラッシュのカードすべては、この効果以外の効果を受けず、その効果を使えない")]],
  "P054": [[/自分のバーストがあるなら、相手の合体しているスピリットすべての「合体時BP\+」を0として扱う/, ST([{op: "flag", tgt: "rule", who: "op", k: "noBraveBp", burstReq: true, dur: "static"}], "自分のバーストがあるなら、相手の合体しているスピリットすべての「合体時BP+」を0として扱う")]],
  "BS18-047": [[/手札のカードの軽減シンボルを増やすことができない/, ST([{op: "flag", tgt: "rule", who: "both", k: "noRedUp", dur: "static"}], "お互い、スピリット/ネクサスの効果で、手札のカードの軽減シンボルを増やせない")]],
  "BS15-011": [[/この効果はスピリットの効果として扱う。【不死：コスト4】/, "この効果はスピリットの効果として扱う。\n【不死：コスト4】"], [/^\[フラッシュ\]『お互いのアタックステップ』手札にあるこのスピリットカードを破棄することで/, {kind: "activated", zone: "hand", act: ["フラッシュ"], period: "お互いのアタックステップ", lv: null, trig: null, text: "手札のこのカードを破棄して、自分か相手のスピリット1体をこのターン中BP+2000", steps: [{op: "selfDiscard"}, SEL1("any"), {op: "bp", tgt: "sel", d: 2000, dur: "turn"}]}]],
  "BS16-X03": [[/【烈神速】『お互いのアタックステップ』自分のトラッシュのコアが5個以上なら/, {kind: "activated", zone: "hand", act: ["フラッシュ"], period: "お互いのアタックステップ", lv: null, trig: null, text: "【烈神速】トラッシュのコアが5個以上なら、トラッシュのコアすべてを置いて、手札のこのカードをコストを支払わずに召喚（推定：コアはリザーブへ）", steps: [{op: "if", c: {t: "zone_cores", zone: "trash", min: 5}, skip: 3}, {op: "trash2rsv"}, {op: "selSrc"}, {op: "summon", tgt: "sel", how: "召喚", free: true, via: "shinsoku"}]}]],
  "BS18-016": [[/自分の紫のバーストを、バースト条件を無視して発動できる/, {text: "このターン相手が1回もアタックしていなかったなら、自分の紫のバーストを、バースト条件を無視して発動できる", steps: [{op: "burstForce", f: {color: "紫"}}]}]],
  "BS16-070": [[/そのバーストがマジックカードだったら、コストを支払わずにメイン\/フラッシュ効果を発揮できる/, {pre: {t: "last_burst_kind", v: "magic"}, text: "自分のバーストがマジックカードだったら、コストを支払わずにメイン/フラッシュ効果を発揮できる（推定：いまのタイミングの効果）", steps: [{op: "may", what: "そのマジックのメイン/フラッシュ効果をコストを支払わずに発揮する"}, {op: "selev"}, {op: "usemagic", timing: "auto"}]}]],
  "P072": [[/そのバースト発動時に自分のスピリットが召喚されていたら、このスピリットを疲労させることで/, {pre: {t: "last_burst_summoned"}, text: "そのバーストの効果で自分のスピリットが召喚されていたら、このスピリットを疲労させて、そのバースト効果をもう1度発揮する（推定）", steps: [{op: "if", c: {t: "self_state", up: true}, skip: 3}, {op: "may", what: "このスピリットを疲労させて、そのバースト効果をもう1度発揮する"}, {op: "act", what: "tap", tgt: "self"}, {op: "burstRun", from: "last"}]}]],
  "P060": [[/発動したカードのバースト条件が\[自分のライフ減少後\]だったら、自分のリザーブからコア1個を自分のライフに置く/, {pre: {t: "last_burst_ev", v: "life_lost"}, text: "発動したバーストの条件が[自分のライフ減少後]なら、リザーブのコア1個をライフに置く", steps: [{op: "rsv2life", n: 1}]}]],
  "BS15-069": [[/の自分のバーストは、\[自分のライフ減少後\]にも発動できる/, ST([{op: "flag", tgt: "rule", who: "me", k: "burstAlias", from: "summon_trig_done", to: "life_lost", dur: "static"}], "バースト条件が[相手の『このスピリットかブレイヴの召喚時』発揮後]の自分のバーストは、[自分のライフ減少後]にも発動できる")]],
  "BS16-X01": [[/自分のバースト1つをオープンできる。そのカードのバースト条件が/, {text: "自分のバーストをオープンでき、バースト条件が[相手の『このスピリットかブレイヴの召喚時』発揮後]なら発動させる。ほかはデッキの下に戻す", steps: [{op: "may", what: "自分のバーストをオープンする"}, {op: "burstForce", cond: "summon_trig_done", reveal: true, elseTo: "deck_bottom"}]}]],
  "BS17-043": [[/フラッシュタイミングで自分の手札にあるバースト効果を持つマジックカードのコストを支払うことで/, {kind: "activated", act: ["フラッシュ"], period: "自分のアタックステップ", trig: null, text: "自分の【光芒】/【魔光芒】を持つスピリットのアタック中、手札のバースト効果を持つマジックカードのコストを支払って、そのバースト効果を発揮する", steps: [{op: "if", c: {t: "attacker_f", f: {kwIn: ["光芒", "魔光芒"]}}, skip: 2}, {op: "hsel", type: "magic", f: {hasBurst: true}, n: 1, upto: true}, {op: "burstRun", from: "sel", pay: true}]}]],
  "BS16-005": [[/自分の手札にある赤のカード1枚を破棄することで▷このバトル中、系統：「覇皇」\/「雄将」を持つ自分のスピリット1体の持つシンボルを、赤のシンボル2つにする/, {text: "手札の赤のカード1枚を破棄して、このバトル中、系統：「覇皇」/「雄将」を持つ自分のスピリット1体のシンボルを赤のシンボル2つにする", steps: [{op: "hsel", f: {color: "赤"}, n: 1, upto: false}, {op: "act", what: "discard", tgt: "sel"}, {op: "ifdid"}, SEL1("me", "spirit", {fam: ["覇皇", "雄将"]}), {op: "flag", tgt: "sel", k: "symSet", v: ["赤", "赤"], dur: "battle"}]}]],
  "BS17-084": [[/コスト1つを指定する。このターン中、相手は、指定したコストのバーストの効果を発揮できない/, {steps: [{op: "pickCost"}, {op: "turnRule", r: {k: "noBurstCost", who: "op", v: "$num"}, text: "相手はコスト$numのバーストの効果を発揮できない"}]}]],
  "BS16-009": [[/以外の系統：「爬獣」を持つ自分のスピリットすべてのLv1\/Lv2\/Lv3BPを/, {kind: "static", text: "「爬獣使い百地ダイル」以外の系統：「爬獣」を持つ自分のスピリットすべてのLv1/Lv2/Lv3BPを、このスピリットのBPと同じとして扱う", steps: [{op: "flag", tgt: "self", k: "bpAsSrc", f: {fam: ["爬獣"], notName: "爬獣使い百地ダイル"}, dur: "static"}]}]],
  "BS16-061": [[/自分のスピリット\/マジックの効果で相手のスピリットを破壊するとき、その効果で破壊できるBPを\+1000する/, {kind: "static", text: "自分のスピリット/マジックの効果で相手のスピリットを破壊するとき、その効果で破壊できるBPを+1000する", steps: [{op: "flag", tgt: "rule", who: "me", k: "killBpPlus", v: 1000, dur: "static"}]}]],
  "BS17-023": [[/コスト3以下の自分のスピリットすべては、バトルでBPを比べるとき、そのスピリットが持つ最高LvのBPを使用する/, {kind: "static", text: "コスト3以下の自分のスピリットすべては、バトルでBPを比べるとき、最高LvのBPを使用する", steps: [{op: "flag", tgt: "all", who: "me", k: "maxLvBpBattle", f: {costMax: 3}, dur: "static"}]}]],
  "BS17-082": [[/BPを比べるとき、バトルしている自分のスピリットと相手のスピリットのBPを入れ替える/, {steps: [{op: "battleRule", k: "bpSwap", text: "このバトル中、BPを比べるとき、バトルしているスピリットのBPを入れ替える"}]}]],
  "P070": [[/バトル解決時、BPの低いスピリットではなく、BPの高いスピリットが破壊される/, {steps: [{op: "battleRule", k: "highLose", text: "このバトル中、BPの高いスピリットが破壊される（同じならお互い）"}]}]],
  "BS17-009": [[/上まわったBP3000につき、相手のライフのコア1個/, {text: "BP比べで相手のスピリットだけを破壊したとき、上まわったBP3000につき、相手のライフのコア1個を相手のリザーブに置く（上限3個）", steps: [{op: "delay", ev: "bp_win", tgt: "self", dur: "battle", steps: [{op: "count", what: "bpDiff", per: 3000, multMax: 3}, {op: "life", n: 1, to: "reserve", mult: true}]}]}]],
  "BS16-074": [[/系統：「覇皇」を持つ自分のスピリット1体に“/, {steps: [SEL1("me", "spirit", {fam: ["覇皇"]}), {op: "flag", tgt: "sel", k: "grant", dur: "turn", v: {id: 9140, kind: "trigger", trig: ["attack"], lv: null, granted: true, text: "アタック時：BP比べで相手のスピリットだけを破壊したとき、シンボルと同じ数、相手のライフのコアを相手のリザーブへ", steps: [{op: "delay", ev: "bp_win", tgt: "self", dur: "battle", steps: [{op: "count", what: "selfsym", per: 1}, {op: "life", n: 1, to: "reserve", mult: true}]}]}}]}]],
  "BS18-X02": [[/系統：「覇皇」を持つ自分の紫のスピリットがBPを比べ相手のスピリットだけを破壊したとき、その破壊したスピリットのコアすべては相手のトラッシュに置かれる|BP比べで相手のスピリットだけを破壊した時、その破壊したスピリットのコアすべては相手のトラッシュ/, {kind: "static", ev: null, text: "系統：「覇皇」を持つ自分の紫のスピリットがBP比べで相手のスピリットだけを破壊したとき、そのスピリットのコアすべては相手のトラッシュへ", steps: [{op: "flag", tgt: "all", who: "me", k: "bpKillCoreTrash", f: {fam: ["覇皇"], color: "紫"}, dur: "static"}]}]],
  "PX18": [[/自分のターン終了時、自分の赤のスピリットすべてを回復させ、アタックステップとエンドステップを順番に1回ずつ行う/, {once: false, text: "BP比べで相手のスピリットだけを破壊したとき、自分のターン終了時、自分の赤のスピリットすべてを回復させ、アタックステップとエンドステップをもう1回ずつ行う（ターンに1回）", steps: [{op: "delay", ev: "bp_win", tgt: "self", dur: "battle", steps: [{op: "delay", ev: "end_step", free: true, tgt: "self", text: "ターン終了時：赤のスピリットすべてを回復させ、アタックステップとエンドステップをもう1回ずつ行う", steps: [{op: "extraSteps", once: true}, {op: "sel", who: "me", type: "spirit", all: true, chooser: "me", f: {color: "赤"}}, {op: "act", what: "untap", tgt: "sel"}]}]}]}]],
  "BS18-029": [[/相手は、可能ならば必ずターンに1回以上アタックする/, {kind: "static", text: "相手は、可能ならば必ずターンに1回以上アタックする", steps: [{op: "flag", tgt: "rule", who: "op", k: "mustAttackOnce", dur: "static"}]}]],
  "BS18-052": [[/お互いの手札\/トラッシュにあるスピリットカードすべての効果は発揮されない/, {kind: "static", text: "お互いの手札/トラッシュにあるスピリットカードすべての効果は発揮されない", steps: [{op: "flag", tgt: "rule", who: "both", k: "muteHandTrashSp", dur: "static"}]}]],
  "BS18-001": [[/相手のスピリットの効果でボイドからコアが増えたとき、このスピリットを疲労させることで/, {kind: "event", trig: null, ev: {ev: "void_core", subj: "anyone", byWho: "op", srcKinds: ["spirit"]}, text: "相手のスピリットの効果でボイドからコアが増えたとき、このスピリットを疲労させることで、その効果を発揮したスピリット1体を破壊する", steps: [{op: "may", what: "このスピリットを疲労させて、その効果を発揮したスピリットを破壊する"}, {op: "act", what: "tap", tgt: "self", cost: true}, {op: "ifdid"}, {op: "selEvSrc"}, DESTROY]}]],
  "BS18-013": [[/スピリットの効果でボイドからコアが増えたとき、増えたコアすべてをボイドに置く/, {kind: "event", trig: null, ev: {ev: "void_core", subj: "anyone", srcKinds: ["spirit"]}, text: "スピリットの効果でボイドからコアが増えたとき、増えたコアすべてをボイドに置く。さらに、その効果を発揮したスピリットのコアすべてをボイドに置く", steps: [{op: "voidUndo"}, {op: "selEvSrc"}, {op: "rmcore", tgt: "sel", until: 0, to: "void", keepSoul: false}]}]],
  "BS15-X04": [[/自分のアタックステップ終了後、ドローステップ\/リフレッシュステップ\/メインステップの内、どれか1つを行う/, {kind: "static", once: false, text: "自分のアタックステップ終了後、ドローステップ/リフレッシュステップ/メインステップの内、どれか1つを行う（ターンに1回）", steps: [{op: "flag", tgt: "self", k: "oneStepAfterAtk", dur: "static"}]}]],
  "BS15-026": [[/【暴風】を持つ自分のスピリットがアタックした時、自分のリザーブのコアを/, {kind: "event", trig: null, ev: {ev: "attack", subj: "mine", f: {kw: "暴風"}}, text: "【暴風】を持つ自分のスピリットがアタックしたとき、リザーブのコアを【暴風】の数だけトラッシュに置くことで、相手のスピリットを同じ体数疲労させる", steps: [{op: "count", what: "evKwN", kw: "暴風", per: 1}, {op: "may", what: "リザーブのコアを【暴風】の数だけトラッシュに置いて、相手のスピリットを同じ体数疲労させる"}, {op: "pay", n: 1, mult: true}, {op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {state: "up"}, mult: true}, TAP]}]],
  "BS16-021": [[/【神速】で自分の手札にあるスピリットカードを召喚するとき、このスピリットを疲労させることで/, {kind: "static", text: "【神速】で手札のスピリットカードを召喚するとき、このスピリットを疲労させることで、リザーブから2コストまでを支払ったものとして扱う", steps: [{op: "flag", tgt: "self", k: "summonTapHelp", v: 2, shinsoku: true, dur: "static"}]}]],
  "BS17-062": [[/本来のコストが8以上のスピリットカードを召喚するとき、このネクサスを疲労させることで/, {kind: "static", once: false, text: "本来のコストが8以上のスピリットカードを召喚するとき、このネクサスを疲労させることで、リザーブから2コストまでを支払ったものとして扱う（ターンに1回）", steps: [{op: "flag", tgt: "self", k: "summonTapHelp", v: 2, f: {costMin: 8}, once: true, dur: "static"}]}]],
  "BS18-080": [[/バトルしていない自分のスピリットを好きなだけ疲労させる/, {notWhen: "main", steps: [{op: "sel", who: "me", type: "spirit", n: 99, upto: true, chooser: "me", f: {state: "up", notBattle: true}}, TAP, {op: "selSave"}, SEL1("me", "spirit"), {op: "bp", tgt: "sel", dBpOf: "sel0", dur: "turn"}]}]],
  "BS18-082": [[/アタックしていない相手のスピリット1体を疲労させ、そのスピリットでブロックする/, {notWhen: "opPreBlock", steps: [SEL1("op", "spirit", {notBattle: true}), TAP, {op: "forceBlockWith"}]}]],
  "P055": [[/自分のスピリットの【強襲】の効果を、このスピリットをネクサスの代わりに疲労させることで使用できる/, ST([{op: "flag", tgt: "self", k: "nexusSub", v: "強襲", dur: "static"}], "『お互いのアタックステップ』自分のスピリットの【強襲】は、ネクサスの代わりにこのスピリットを疲労させて使える")]],
  "BS17-051": [[/このスピリットが相手のライフを減らすとき、そのかわりに、相手のライフのコア7個以上のとき4個/, {kind: "static", trig: null, text: "このスピリットが相手のライフを減らすとき、そのかわりに、相手のライフのコアが7個以上なら4個、6個/5個なら3個、4個なら2個になるように相手のリザーブに置ける", steps: [{op: "flag", tgt: "self", k: "lifeTo", v: 1, dur: "static"}]}]],
  "BS17-X06": [[/系統：「覇皇」\/「雄将」を持つ自分のスピリットが相手のライフを減らすとき、そのかわりに/, ST([{op: "flag", tgt: "rule", who: "me", k: "lifeTo", f: {fam: ["覇皇", "雄将"]}, dur: "static"}], "系統：「覇皇」/「雄将」を持つ自分のスピリットが相手のライフを減らすとき、そのかわりに、相手のライフのコアが7個以上なら4個、6個/5個なら3個、4個なら2個になるように相手のリザーブに置ける")]],
  "BS17-061": [[/系統：「覇皇」を持つ自分のスピリットが、ターンの最初にアタックするとき、相手のスピリット1体を指定し/, ST([{op: "flag", tgt: "all", who: "me", k: "grant", f: {fam: ["覇皇"]}, v: {id: 9151, granted: true, kind: "trigger", trig: ["attack"], text: "『アタック時』ターンの最初のアタックなら、相手のスピリット1体を指定し、そのスピリットにアタックできる", steps: [{op: "if", c: {t: "first_atk"}, skip: 2}, {op: "sel", who: "op", type: "spirit", n: 1, upto: true, chooser: "me", f: {}}, {op: "designate"}]}, dur: "static"}], "系統：「覇皇」を持つ自分のスピリットがターンの最初にアタックするとき、相手のスピリット1体を指定し、そのスピリットにアタックできる")]],
  "BS17-060": [[/このターン中、相手が、マジックカードを使用したとき、相手は、相手の手札にある使用したマジックカード以上のコストのカード1枚を破棄しなければ/, {steps: [{op: "turnRule", r: {k: "magicTax", who: "op"}}]}]],
  "BS16-080": [[/このバトル中、自分のライフを減らした相手のスピリット1体を破壊する/, {steps: [SEL1("op", "spirit", {lifeHitMe: true}), DESTROY]}]],
  "BS17-016": [[/自分のトラッシュにある紫のスピリットカード2枚を手札に戻すことで/, {steps: [{op: "may", what: "バーストを発動する", burst: true}, {op: "burstOpen"}, {op: "if", c: {t: "trash_count", type: "spirit", f: {color: "紫"}, min: 2}, skip: 5}, {op: "may", what: "トラッシュの紫のスピリットカード2枚を手札に戻して、このスピリットカードを召喚する"}, {op: "tsel", f: {color: "紫"}, type: "spirit", n: 2, upto: false}, {op: "act", what: "bounce", tgt: "sel", pre: true}, {op: "selSrc"}, {op: "summon", tgt: "sel", how: "召喚", free: true}]}]],
  "BS18-014": [[/自分の紫のスピリットが相手のスピリット(?:\/ブレイヴ)?の効果によって疲労するとき/, ST([{op: "flag", tgt: "rule", who: "me", k: "tapMillGuard", f: {color: "紫"}, dur: "static"}], "自分の紫のスピリットが相手のスピリット/ブレイヴの効果で疲労するとき、1体につきデッキの上から1枚をトラッシュに置けば疲労しない")]],
  "BS18-018": [[/このスピリット以外のスピリットすべてのコア1個ずつを持ち主のリザーブに置く/, {steps: [{op: "sel", who: "any", type: "spirit", all: true, f: {notSelf: true}}, {op: "rmcore", tgt: "sel", n: 1, to: "reserve", keepSoul: false}, {op: "count", what: "selGone", per: 1}, {op: "addcore", from: "void", n: 1, to: "self", mult: true}]}]],
  "BS17-X05": [[/【魔光芒】/, {kind: "static", trig: null, ev: null, text: "【魔光芒】このスピリットのアタック中、自分がマジックを使用したとき、その効果発揮後、同じ効果をもう1度コストを支払わずに発揮できる。バトル終了時、このバトルで使ったマジックすべては手札に戻る", steps: [{op: "flag", tgt: "self", k: "magicTwice", v: 1, dur: "static"}]}]],
  "P065": [[/自分のスピリットの【粉砕】\/【大粉砕】で、バースト効果を持つカードが破棄されたとき/, ST([{op: "flag", tgt: "rule", who: "me", k: "funsaiBurstMill", v: 2, dur: "static"}], "自分のスピリットの【粉砕】/【大粉砕】でバースト効果を持つカードが破棄されたとき、さらに相手のデッキを上から2枚破棄する")]],
  // @@FIX5-END
};
for (const [k, v] of Object.entries(FIX5)) FIX[k] = (FIX[k] || []).concat(v);
// ===== 3期 Xレア（2026-12-14 ユーザー「3期に北斗7星竜ジークアポロドラゴンとセブンスアポロドラゴンがいない」）
const FIXX3 = {
  "X005": [[/自分の手札にあるブレイヴカード1枚を、コストを支払わずに召喚できる/, {steps: [{op: "hsel", f: {brave: true}, type: "spirit", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true}, {op: "ifdid"}, {op: "draw", n: 1}], text: "手札のブレイヴカード1枚をコストを支払わずに召喚できる。それで自分のブレイヴが召喚されたとき、1枚ドローする"}],
    [/BPを比べ相手のスピリットだけ破壊した時、相手のスピリットを1体破壊する/, {steps: [{op: "delay", ev: "bp_win", tgt: "self", dur: "battle", text: "このバトル中、このスピリットがBP比べで相手のスピリットだけを破壊した時、相手のスピリットを1体破壊する", steps: [SEL1("op", "spirit"), {op: "act", what: "destroy", tgt: "sel"}]}]}]],
  "X006": [[/カード名に「アポロ」と入ったスピリットカード1枚をコストを支払わずに召喚できる/, {steps: [{op: "hsel", f: {nameHas: "アポロ"}, type: "spirit", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true}]}]],
};
for (const k of ["X005A", "X005D", "X005E", "X005R", "X005S", "X005T"]) FIX[k] = (FIX[k] || []).concat(FIXX3.X005);
FIX.X006 = (FIX.X006 || []).concat(FIXX3.X006);
// ===== FIX6：残りのカード（2026-12-13 ユーザー「残り全て実装」）。3期 → 4期 → 5期の順に足す
// FIX6 の道具：手順のうち「読めない文（note）」「読めない条件（ask）」を、読める手順に差し替える
const REP = (re, steps) => ab => ({steps: ab.steps.flatMap(t => (t.op === "note" || t.op === "ask") && re.test(t.text || t.q || "") ? steps : [t])});
const ALT = (qa, qb, A, B) => ({steps: [{op: "choice", q: "どちらにする？", a: qa, b: qb, skipA: A.length + 1}].concat(A, [{op: "jump", n: B.length}], B)});  // 「〜する。または、〜する」（A か B）
const FIX6 = {
  // @@FIX6-BEGIN
  // ===== 4期 BS14（2026-12-13）
  "BS14-005": [[/バースト効果を持つスピリットカード1枚を指定する/, REP(/バースト効果を持つ/, [{op: "tsel", f: {anyOf: [{costMax: 4}, {hasBurst: true}]}, type: "spirit", n: 1, upto: false}])]],
  "BS14-043": [[/『アタック時』\/『アタック時』効果すべては発揮されない/, REP(/発揮されない/, [{op: "flag", tgt: "sel", k: "muteAtkTrig", dur: "turn"}])]],
  "BS14-051": [[/そのカードを好きな順番でデッキの上に戻す/, REP(/好きな順番で/, [{op: "rest", to: "deck_top"}])]],
  "BS14-086": [[/そのカードを好きな順番でデッキの上に戻す/, REP(/好きな順番で/, [{op: "rest", to: "deck_top"}])], [/オープンしたカードは手札に加える/, REP(/手札に加える/, [{op: "rest", to: "hand"}])]],
  "BS14-061": [[/青のスピリットが破壊されていたら/, REP(/青のスピリットが破壊/, [{op: "if", c: {t: "burst_card", f: {kindIs: "spirit", colorIn: ["青"]}}, skip: 2}])]],
  "BS14-X02": [[/紫のスピリットが破壊されていたら、さらに、1枚ドロー/, REP(/紫のスピリットが破壊/, [{op: "if", c: {t: "burst_card", f: {kindIs: "spirit", colorIn: ["紫"]}}, skip: 1}, {op: "draw", n: 1}])]],
  "BS14-101": [[/相手のスピリットすべてを疲労状態でブロックできる/, REP(/疲労状態でブロックできる/, [{op: "flag", tgt: "sel", k: "blockTapped", dur: "turn"}])]],
  "BS14-103": [[/ブロックされなかったそのスピリットのアタックでは、自分のライフは減らない/, REP(/ライフは減らない/, [{op: "lifeguard", tgt: "sel", max: 0, dur: "turn"}])]],
  "BS14-105": [[/この効果で回復した自分のスピリットすべてはアタックできない/, {steps: [{op: "sel", who: "me", type: "spirit", all: true, f: {state: "tapped"}}, {op: "act", what: "untap", tgt: "sel"}, {op: "flag", tgt: "sel", k: "noAttack", dur: "turn"}]}]],
  "BS14-111": [[/破棄したカードがスピリットカード\/ブレイヴカードのとき/, {steps: [{op: "mill", n: 1}, {op: "if", c: {t: "milled_f", kind: "spirit"}, skip: 2}, {op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "op", f: {}}, DESTROY,
    {op: "if", c: {t: "milled_f", kind: "nexus"}, skip: 2}, {op: "sel", who: "op", type: "nexus", n: 1, upto: false, chooser: "op", f: {}}, DESTROY, {op: "if", c: {t: "milled_f", kind: "magic"}, skip: 2}, {op: "sel", who: "op", type: "nexus", n: 1, upto: false, chooser: "op", f: {}}, DESTROY]}]],
  "BS14-X03": [[/コアが合計8個以上なら/, REP(/コアが合計8個以上/, [{op: "if", c: {t: "cores_total_ge", n: 8}, skip: 2}])], [/バトル終了時、このスピリットを手札に戻すことで/, {steps: [{op: "delay", ev: "battle_end", tgt: "self", dur: "battle", steps: [{op: "may", what: "このスピリットを手札に戻す"}, {op: "selfback"}, {op: "ifdid"}, SEL1("me", "spirit"), {op: "bp", tgt: "sel", d: 3000, dur: "turn"}]}]}]],
  "BS14-091": [[/または、相手のネクサス1つを破壊する/, ALT("相手の合体しているスピリットのブレイヴ1つを破壊する", "相手のネクサス1つを破壊する", [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {fused: true}}, {op: "braveKill"}], [SEL1("op", "nexus"), DESTROY])]],
  "BS14-092": [[/ブレイヴカード1枚か、赤のスピリットカード1枚を指定する/, REP(/ブレイヴカード1枚か/, [{op: "tsel", f: {anyOf: [{brave: true}, {kindIs: "spirit", colorIn: ["赤"]}]}, n: 1, upto: false}])]],
  "BS14-093": [[/バーストがセットされている間、さらに/, REP(/バーストがセットされている間/, [{op: "if", c: {t: "burst_set"}, skip: 2}, {op: "sel", who: "me", type: "spirit", all: true, f: {battle: "アタック"}}, {op: "bp", tgt: "sel", d: 2000, dur: "turn"}])]],
  // ===== 3期 BS10（2026-12-13）
  "BS10-062": [[/または、BP4000以下の相手のスピリット1体と相手のネクサス1つを破壊する/, {steps: [{op: "choice", q: "どちらを破壊する？", a: "BP4000以下の相手のスピリット2体", b: "BP4000以下の相手のスピリット1体と相手のネクサス1つ", skipA: 3},
    {op: "sel", who: "op", type: "spirit", n: 2, upto: false, chooser: "me", f: {bpMax: 4000}}, DESTROY, {op: "jump", n: 4},
    SEL1("op", "spirit", {bpMax: 4000}), DESTROY, SEL1("op", "nexus"), DESTROY]}]],
  "BS10-074": [[/疲労状態のネクサスすべての効果は発揮されない/, {steps: [{op: "sel", who: "op", type: "nexus", all: true, chooser: "me", f: {}}, TAP, {op: "turnRule", r: {k: "silence", who: "both", type: "nexus", tapped: true}, text: "疲労状態のネクサスすべての効果は発揮されない（推定：このターン中）"}]}]],
  "BS10-097": [[/アタックしている自分のスピリットすべてをBP\+1000する/, {steps: [{op: "sel", who: "me", type: "spirit", all: true, f: {battle: "アタック"}}, {op: "bp", tgt: "sel", d: 1000, dur: "turn"}, {op: "sel", who: "me", type: "spirit", all: true, f: {battle: "アタック", fused: true}}, {op: "bp", tgt: "sel", d: 3000, dur: "turn"}]}]],
  "BS10-106": [[/自分のブロックしているスピリットすべてをBP\+2000する/, {steps: [{op: "sel", who: "me", type: "spirit", all: true, f: {battle: "ブロック"}}, {op: "bp", tgt: "sel", d: 2000, dur: "turn"}, {op: "sel", who: "me", type: "spirit", all: true, f: {battle: "ブロック", fused: true}}, {op: "bp", tgt: "sel", d: 3000, dur: "turn"}]}]],
  "BS10-098": [[/2枚ドローする。または/, {steps: [{op: "choice", q: "どちらにする？", a: "2枚ドローする", b: "トラッシュのスピリットカード1枚を手札に戻す", skipA: 2}, {op: "draw", n: 2}, {op: "jump", n: 2}, {op: "tsel", f: {}, type: "spirit", n: 1, upto: false}, BOUNCE]}]],
  "BS10-104": [[/相手のスピリット1体を疲労させる。または/, {steps: [{op: "choice", q: "どちらにする？", a: "相手のスピリット1体を疲労させる", b: "コスト4以下の相手のスピリット3体を疲労させる", skipA: 3}, SEL1("op", "spirit"), TAP, {op: "jump", n: 2}, {op: "sel", who: "op", type: "spirit", n: 3, upto: false, chooser: "me", f: {costMax: 4}}, TAP]}]],
  "BS10-103": [[/自分のスピリット1体を指定する。このターン中、それをBP\+3000する。さらに/, {steps: [SEL1("me", "spirit"), {op: "bp", tgt: "sel", d: 3000, dur: "turn"}, {op: "num", from: "mine", max: 99}, {op: "coreTake", who: "me", from: ["reserve", "fieldAll"], n: "num", to: "trash", keepSoul: true}, {op: "bp", tgt: "sel", d: 1000, dur: "turn", mult: true}]}]],
  "BS10-111": [[/お互い、手札すべてを破棄する/, {steps: [{op: "handall", to: "trash"}, {op: "handall", to: "trash", who: "op"}, {op: "draw", n: 4}, {op: "draw", n: 4, who: "op"}]}]],
  "BS10-112": [[/自分のトラッシュのネクサスカード1枚をコストを支払わずに配置する/, {steps: [{op: "tsel", f: {}, type: "nexus", n: 1, upto: false}, {op: "summon", tgt: "sel", how: "配置", free: true}, {op: "tsel", f: {}, type: "nexus", n: 1, upto: false}, BOUNCE]}]],
  // ===== 4期 BS15（2026-12-13）
  "BS14-X05": [[/自分のデッキを上から1枚破棄できる/, REP(/デッキを上から1枚破棄できる/, [{op: "may", what: "デッキを上から1枚破棄する"}, {op: "selfmill", n: 1}])]],
  "BS15-074": [[/そのカードが赤のスピリットカードのとき手札に加える/, REP(/赤のスピリットカードのとき手札に加える/, [{op: "open", n: 1}, {op: "pick", f: {colorIn: ["赤"]}, type: "spirit", n: 1, upto: true, to: "hand"}])], [/他のカードのときは、自分のデッキの上に戻す/, REP(/デッキの上に戻す/, [{op: "rest", to: "deck_top"}])]],
  "BS15-077": [[/アタックによって相手のライフを減らした時、ボイドからコア1個を自分のリザーブに置く/, REP(/ライフを減らした時/, [{op: "delay", ev: "life_hit", tgt: "sel", dur: "turn", steps: [{op: "addcore", from: "void", n: 1, to: "reserve"}]}])]],
  "BS15-079": [[/可能ならば必ずアタックする/, REP(/必ずアタックする/, [{op: "flag", tgt: "sel", k: "mustAttack", dur: "turn"}])]],
  "BS15-041": [[/相手のフィールドのスピリットの色が2色以上なら/, REP(/スピリットの色が2色以上/, [{op: "if", c: {t: "colors_ge", who: "op", n: 2}, skip: 1}])]],
  "BS15-082": [[/スピリット\/ネクサスの色が2色以上なら/, REP(/ネクサスの色が2色以上/, [{op: "if", c: {t: "colors_ge", who: "op", n: 2, nexus: true}, skip: 2}])]],
  "BS15-026": [[/疲労状態のスピリットが合計3体以上いるとき/, REP(/疲労状態のスピリットが合計3体以上/, [{op: "if", c: {t: "tapped_ge", n: 3}, skip: 2}])]],
  "BS15-083": [[/この効果発揮後、コスト3以下の相手のスピリット1体を破壊する/, REP(/効果発揮後/, [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {costMax: 3}}, DESTROY])]],
  "BS15-007": [[/自分の手札1枚を破棄することで▷さらに、BP10000以上の相手のスピリット1体を破壊する/, REP(/手札1枚を破棄することで/, [{op: "may", what: "手札1枚を破棄して、BP10000以上の相手のスピリット1体を破壊する"}, {op: "hsel", f: {}, type: null, n: 1, upto: false}, {op: "act", what: "discard", tgt: "sel"}, {op: "ifdid"}, {op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {bpMin: 10000}}, DESTROY])]],
  "BS15-022": [[/自分のバースト1つを破棄することで▷さらに、ボイドからコア1個をこのスピリットに置く/, REP(/バースト1つを破棄することで/, BDC("ボイドからコア1個をこのスピリットに置く").concat([{op: "addcore", from: "void", n: 1, to: "self"}]))]],
  "BS15-017": [[/【不死】を持つスピリットカード1枚を破棄することで/, REP(/【不死】を持つスピリットカード1枚を破棄することで/, [{op: "may", what: "【不死】を持つスピリットカード1枚を破棄して、トラッシュの紫のスピリットカード1枚を手札に戻す"}, {op: "hsel", f: {kw: "不死"}, type: "spirit", n: 1, upto: false}, {op: "act", what: "discard", tgt: "sel"}, {op: "ifdid"}, {op: "tsel", f: {colorIn: ["紫"]}, type: "spirit", n: 1, upto: false}])]],
  "BS16-018": [[/紫のスピリットが破壊されていたら/, REP(/紫のスピリットが破壊/, [{op: "if", c: {t: "burst_card", f: {kindIs: "spirit", colorIn: ["紫"]}}, skip: 2}])]],
  "BS16-X04": [[/白のスピリットが破壊されていたら/, REP(/白のスピリットが破壊/, [{op: "if", c: {t: "burst_card", f: {kindIs: "spirit", colorIn: ["白"]}}, skip: 2}])]],
  "BS18-034": [[/系統：「機獣」を持つスピリットが破壊されていたら/, REP(/機獣/, [{op: "if", c: {t: "burst_card", f: {kindIs: "spirit", fam: ["機獣"]}}, skip: 2}])]],
  "BS18-045": [[/コスト5以上の白\/黄のスピリットが破壊されていたら/, REP(/コスト5以上の白/, [{op: "if", c: {t: "burst_card", f: {kindIs: "spirit", costMin: 5, colorIn: ["白", "黄"]}}, skip: 2}])], [/その中のスピリットカード1枚を、コストを支払わずに召喚できる/, REP(/スピリットカード1枚を、コストを支払わずに召喚できる/, [{op: "pick", f: {}, type: "spirit", n: 1, upto: true, to: "sel"}, {op: "summon", tgt: "sel", free: true}])], [/召喚しない、または、残りはデッキの下に戻す/, REP(/デッキの下に戻す/, [{op: "rest", to: "deck_bottom"}])]],
  "BS17-057": [[/自分のスピリット1体を回復する/, REP(/自分のスピリット1体を回復する/, [SEL1("me", "spirit"), {op: "act", what: "untap", tgt: "sel"}])]],
  "BS18-075": [[/自分はデッキから1枚ドローし、相手のスピリット1体を指定する/, REP(/デッキから1枚ドロー/, [{op: "draw", n: 1}, SEL1("op", "spirit")])]],
  "BS18-079": [[/そのスピリットは可能ならば必ずアタックする/, REP(/必ずアタックする/, [{op: "flag", tgt: "sel", k: "mustAttack", dur: "turn"}])], [/この効果で回復したスピリットはアタックできない/, REP(/回復したスピリットはアタックできない/, [{op: "flag", tgt: "sel", k: "noAttack", dur: "turn"}])], [/このターン中、そのスピリットをBP\+2000する/, REP(/BP\+2000/, [{op: "bp", tgt: "sel", d: 2000, dur: "turn"}])]],
  "BS18-008": [[/自分のスピリットのコア1個を、このスピリットに置ける/, REP(/コア1個を、このスピリットに置ける/, [{op: "sel", who: "me", type: "spirit", n: 1, upto: true, chooser: "me", f: {notSelf: true}}, {op: "num", from: "sel", max: 1}, {op: "movecore", n: "num", from: "sel", to: "self"}])]],
  "BS15-X05": [[/ボイドからコア1個を自分のライフか、自分のリザーブに置く/, REP(/ライフか、自分のリザーブ/, [{op: "choice", q: "ボイドからのコア1個をどこに置く？", a: "自分のライフ", b: "自分のリザーブ", skipA: 3}, {op: "addcore", from: "void", n: 1, to: "life"}, {op: "jump", n: 1}, {op: "addcore", from: "void", n: 1, to: "reserve"}])]],
  "BS16-076": [[/または、相手の合体しているスピリットのブレイヴ1つを破壊する/, ALT("相手の合体しているスピリット1体を破壊する", "相手の合体しているスピリットのブレイヴ1つを破壊する", [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {fused: true}}, DESTROY], [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {fused: true}}, {op: "braveKill"}])]],
  "P049": [[/または、相手のネクサス1つを破壊する/, ALT("BP4000以下の相手のスピリット1体を破壊する", "相手のネクサス1つを破壊する", [SEL1("op", "spirit", {bpMax: 4000}), DESTROY], [SEL1("op", "nexus"), DESTROY])]],
  "P034": [[/または、相手のネクサス1つを破壊する/, ALT("BP4000以下の相手のスピリット1体を破壊する", "相手のネクサス1つを破壊する", [SEL1("op", "spirit", {bpMax: 4000}), DESTROY], [SEL1("op", "nexus"), DESTROY])]],
  "BS17-032": [[/相手のメインステップに発動したとき/, REP(/相手のメインステップに発動/, [{op: "if", c: {t: "step_main_op"}, skip: 3}])], [/その後、相手のメインステップを終了する/, REP(/メインステップを終了/, [{op: "endMain"}])]],
  "BS16-059": [[/このバトル中、そのスピリットはブロックできない/, REP(/ブロックできない/, [{op: "flag", tgt: "sel", k: "noBlock", dur: "battle"}])]],
  "BSC05-023": [[/このターン中、そのスピリットは回復できない/, REP(/回復できない/, [{op: "flag", tgt: "sel", k: "noUntapT", dur: "turn"}])]],
  "BS18-027": [[/この効果で疲労したスピリットは回復しない/, REP(/回復しない/, [{op: "flag", tgt: "sel", k: "noUntapT", dur: "turn"}])]],
  "BS18-033": [[/次の『相手のリフレッシュステップ』で回復できない/, REP(/回復できない/, [{op: "skipRefresh"}])]],
  "PX17": [[/このターン中、指定されたスピリットはアタックできない/, REP(/アタックできない/, [{op: "flag", tgt: "sel", k: "noAttack", dur: "turn"}])]],
  "BS18-081": [[/指定されたスピリットはアタック\/ブロックできない/, REP(/アタック\/ブロックできない/, [{op: "flag", tgt: "sel", k: "noAttack", dur: "turn"}, {op: "flag", tgt: "sel", k: "noBlock", dur: "turn"}])]],
  "SD06-012": [[/指定された合体しているスピリットはバトルできない/, REP(/バトルできない/, [{op: "flag", tgt: "sel", k: "noAttack", dur: "turn"}, {op: "flag", tgt: "sel", k: "noBlock", dur: "turn"}])]],
  "BS18-067": [[/可能ならば必ずアタックする/, REP(/必ずアタックする/, [{op: "flag", tgt: "sel", k: "mustAttack", dur: "turn"}])]],
  "BS17-077": [[/体数が相手のスピリットの体数以上なら/, REP(/体数が相手のスピリットの体数以上/, [{op: "if", c: {t: "spirits_ge_op"}, skip: 2}])]],
  "BS16-077": [[/BP10000以上なら/, REP(/BP10000以上/, [{op: "if", c: {t: "sel_bp_ge", n: 10000}, skip: 2}])]],
  "BS17-073": [[/この効果で破壊したスピリットの『破壊時』効果は発揮されない/, {steps: [SEL1("op", "spirit", {bpMax: 4000}), {op: "flag", tgt: "sel", k: "silence", dur: "turn"}, DESTROY]}]],
  "PX14": [[/この効果でネクサスを破壊した時、このスピリットを回復させる/, REP(/回復させる/, [{op: "ifdid"}, UNTAP_SELF])]],
  "P068": [[/ボイドからコア1個を、自分の\[風の覇王ドルクス・ウシワカ\]か/, REP(/風の覇王/, [{op: "sel", who: "me", type: "spirit", n: 1, upto: false, chooser: "me", f: {names: ["風の覇王ドルクス・ウシワカ", "グラント・ベンケイ"]}}, {op: "addcore", from: "void", n: 1, to: "sel"}])]],
  "SD03-017": [[/または、自分のトラッシュのネクサスカード1枚を指定する/, ALT("相手のコスト3以下のスピリット1体を破壊する", "自分のトラッシュのネクサスカード1枚を手札に戻す", [SEL1("op", "spirit", {costMax: 3}), DESTROY], [{op: "tsel", f: {}, type: "nexus", n: 1, upto: false}, BOUNCE])]],
  "BS17-022": [[/それがコスト3以下のスピリットカードなら/, {steps: [{op: "may", what: "デッキの上から1枚をオープンする"}, {op: "open", n: 1}, {op: "pick", f: {costMax: 3}, type: "spirit", n: 1, upto: true, to: "sel"}, {op: "summon", tgt: "sel", free: true}, {op: "rest", to: "trash"}]}]],
  "BS14-081": [[/そのカードが緑のスピリットカードのとき召喚できる/, {steps: [{op: "may", what: "デッキの上から1枚をオープンする"}, {op: "open", n: 1}, {op: "pick", f: {colorIn: ["緑"]}, type: "spirit", n: 1, upto: true, to: "sel"}, {op: "summon", tgt: "sel"}, {op: "rest", to: "deck_top"}]}]],
  "SD03-004": [[/系統：「星竜」を持つスピリットカードか、系統：「星竜」を持つブレイヴカード1枚を手札に加える/, REP(/星竜/, [{op: "pick", f: {fam: ["星竜"]}, type: "spirit", n: 1, upto: true, to: "hand"}])], [/残りはデッキの下に戻す/, REP(/デッキの下に戻す/, [{op: "rest", to: "deck_bottom"}])]],
  "SD03-015": [[/自分のデッキを上から3枚オープンし、その中のブレイヴカード1枚を手札に加える/, REP(/ブレイヴカード1枚を手札に加える/, [{op: "open", n: 3}, {op: "pick", f: {brave: true}, type: "spirit", n: 1, upto: true, to: "hand"}])], [/残ったカードは好きな順番でデッキの上に戻す/, REP(/好きな順番/, [{op: "rest", to: "deck_top"}])]],
  "BS16-044": [[/系統：「四道」を持つスピリットカード2枚までを/, REP(/四道/, [{op: "pick", f: {fam: ["四道"]}, type: "spirit", n: 2, upto: true, to: "sel"}, {op: "summon", tgt: "sel", free: true, noTrig: true}])], [/それらの『召喚時』効果は発揮されない/, REP(/発揮されない/, [])]],
  "BS15-009": [[/【激突】を持つスピリットカードを好きなだけ/, REP(/【激突】/, [{op: "pick", f: {kw: "激突"}, type: "spirit", n: 99, upto: true, to: "sel"}, {op: "summon", tgt: "sel", free: true}])]],
  "BS18-X02": [[/それらの『召喚時』効果は発揮されない/, {steps: [{op: "tsel", f: {fam: ["覇皇"]}, type: "spirit", n: 99, upto: true}, {op: "summon", tgt: "sel", free: true, noTrig: true}]}]],
  "BS15-034": [[/BP5000以上のスピリットが破壊されていたら/, REP(/BP5000以上/, [{op: "if", c: {t: "burst_card", f: {kindIs: "spirit"}, bpMin: 5000}, skip: 2}])]],
  "BS15-X01": [[/アタックしたスピリットがBP5000以上なら/, REP(/BP5000以上/, [{op: "if", c: {t: "burst_card", f: {kindIs: "spirit"}, bpMin: 5000}, skip: 2}])]],
  "BS15-084": [[/破壊された自分のスピリットのコストと同じ枚数破棄する/, REP(/コストと同じ枚数破棄/, [{op: "mill", n: "burstCost"}])]],
  "BS16-083": [[/コスト合計（このバースト発動時に破壊された自分のスピリットのコスト）まで/, REP(/コスト合計/, [{op: "sel", who: "op", type: "spirit", n: 99, upto: true, chooser: "me", f: {}, sum: {k: "cost", max: "burstCost"}}, DESTROY])]],
  "BS15-X06": [[/召喚時効果を発揮したスピリットのコストと同じ枚数破棄し/, REP(/コストと同じ枚数破棄/, [{op: "mill", n: "burstCost"}, {op: "if", c: {t: "milled_f", f: {hasBurst: true}}, skip: 2}])]],
  "BS14-114": [[/コスト4以下からコスト1つを指定する/, REP(/コスト4以下からコスト1つ/, [{op: "pickCost", max: 4}])], [/指定したコストの相手のスピリットすべてを破壊する/, REP(/指定したコストの相手のスピリットすべて/, [{op: "sel", who: "op", type: "spirit", all: true, f: {costIn: "$num"}}, DESTROY])]],
  "BS14-112": [[/このターン中、相手はマジックを使用できない/, REP(/マジックを使用できない/, [{op: "turnRule", r: {k: "magicBanTurn", who: "op"}, text: "このターン中、相手はマジックを使用できない"}])]],
  "BS17-083": [[/召喚時効果を発揮したスピリットの色と同じ色のマジックカードは使用できない/, REP(/同じ色のマジックカード/, [{op: "turnRule", r: {k: "magicBanTurn", who: "op", colors: "$burstColors"}, text: "このターン中、相手は召喚時効果を発揮したスピリットと同じ色のマジックを使用できない"}])]],
  "BS16-072": [[/そのネクサスと同じコストの相手のスピリット1体を破壊する/, REP(/同じコストの相手のスピリット/, [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {costIn: "$selCost"}}, DESTROY])]],
  "P058": [[/指定したスピリットと同じコストの相手のスピリット1体を破壊する/, REP(/同じコストの相手のスピリット/, [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {costIn: "$selCost"}}, DESTROY])]],
  "BS15-073": [[/このバースト発動時に破壊された、自分のトラッシュにある系統：「覇皇」を持つスピリットカード1枚を召喚する/, REP(/このバースト発動時に破壊された/, [{op: "burstCardSel", f: {kindIs: "spirit", fam: ["覇皇"]}}, {op: "summon", tgt: "sel", noTrig: true}])]],
  "SD06-014": [[/BP6000以下の相手のスピリット1体と、相手の合体しているスピリットのブレイヴ1つと、相手のネクサス1つを破壊する/, {steps: [{op: "may", what: "バーストを発動する", burst: true}, {op: "burstOpen"}, SEL1("op", "spirit", {bpMax: 6000}), DESTROY, {op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {fused: true}}, {op: "braveKill"}, SEL1("op", "nexus"), DESTROY, {op: "may", what: "コストを支払って、このカードのメイン効果を発揮する", payCost: "self"}, {op: "burstFlash", timing: "main"}]}]],  // バーストの前後（発動する？・表にする・コストを払ってメイン効果）を足した（2026-12-14 試験で、発動を聞かず表にもならないと分かった）
  "SD06-017": [[/相手のスピリット\/ネクサス、どれか1つをデッキの下に戻す/, {steps: [{op: "may", what: "バーストを発動する", burst: true}, {op: "burstOpen"}, {op: "sel", who: "op", type: "both", n: 1, upto: false, chooser: "me", f: {}}, {op: "act", what: "deck_bottom", tgt: "sel"}, {op: "may", what: "コストを支払って、このカードのフラッシュ効果を発揮する", payCost: "self"}, {op: "burstFlash", timing: "flash"}]}]],  // バーストの前後を足した（同上）
  "BS17-001": [[/バトル終了時、自分のスピリット1体を指定する/, {steps: [{op: "delay", ev: "battle_end", tgt: "self", dur: "battle", steps: [SEL1("me", "spirit"), {op: "bp", tgt: "sel", d: 3000, dur: "turn"}]}]}]],
  "BS18-056": [[/この効果で相手のスピリットのコアを0個にはできない/, ab => ({steps: (ab.steps || []).filter(t => t.op !== "note").map(t => t.op === "rmcore" ? Object.assign({}, t, {floor1: true}) : t)})]],
  "BS18-064": [[/それを手札に戻すことができる/, REP(/手札に戻すことができる/, [{op: "may", what: "トラッシュのスピリットカード1枚を手札に戻す"}, BOUNCE])]],
  "BS17-069": [[/自分の手札にあるマジックカード1枚を破棄することで/, REP(/マジックカード1枚を破棄することで/, [{op: "hsel", f: {}, type: "magic", n: 1, upto: false}, {op: "act", what: "discard", tgt: "sel"}, {op: "ifdid"}, SEL1("me", "spirit")])]],
  "BS17-075": [[/コアの合計個数が、自分より3個以上多いとき/, REP(/合計個数が、自分より3個以上多い/, [{op: "if", c: {t: "cores_diff_ge", n: 3}, skip: 2}, SEL1("op", "spirit"), {op: "rmcore", n: 3, to: "void"}])]],
  // @@FIX6-END
};
for (const [k, v] of Object.entries(FIX6)) FIX[k] = (FIX[k] || []).concat(v);
// FIX6B：FIX6 と同じキーを足すとき用（同じカードの2つ目の行。キー重複の検査は FIX6 の中だけ）
const FIX6B = {
  "BS14-103": [[/このバースト発動時に破壊された、自分のトラッシュのスピリットカード1枚を指定する/, REP(/このバースト発動時に破壊された/, [{op: "burstCardSel", f: {kindIs: "spirit"}}])]],
  "BS15-083": [[/相手の手札が5枚以上なら、相手は、相手の手札を2枚になるように破棄する/, REP(/手札が5枚以上/, [{op: "if", c: {t: "hand_ge", who: "op", n: 5}, skip: 1}, {op: "hand", who: "op", until: 2, to: "trash"}])]],
};
for (const [k, v] of Object.entries(FIX6B)) FIX[k] = (FIX[k] || []).concat(v);



// ===== FIX7：5期（剣刃編。2026-12-14 ユーザー「5期の実装よろしく」）。【強化】は sentence の kyoka・【連鎖】は normalize が「自分の色シンボルがあるなら、」に直す
// 5期の言い回しを、読める言い回しに直す（normalize の最後に当てる）
const OLD5 = [
  [/(自分の(?:[^、。自]*?)スピリットすべては)、相手の効果で破壊された(?:とき|時)、(回復|疲労)状態で(?:自分の)?フィールドに残(る|ることができる)/g, (_, a, b, c) => a.replace(/すべては$/, "が") + "相手の効果で破壊された時、破壊されたスピリットを" + b + "状態で自分のフィールドに残" + (c === "る" ? "す" : "せる")],  // 5期 BS22-041（6期と同じ読み替え）
  [/(このスピリットのアタックによって相手のライフを減らした(?:とき|時)、[^\n]*?。自分の[赤紫緑白黄青]シンボルがあるなら、)このスピリットのアタックによって相手のライフを減らした(?:とき|時)、/g, "$1"],  // 【連鎖】の本文が、前の文と同じ「ライフを減らした時」の見出しを繰り返すとき（BS22-026）
  [/自分は、相手の手札(\d+)枚を破棄する/g, "相手は、相手の手札$1枚を破棄する"],
  [/(?<!\/)相手の効果によって破壊された(?!\/)/g, "相手の効果で破壊された"],
  [/た(?:とき|時)、/g, "た時、"],
  [/自分のデッキを上から(\d+)枚オープンし、その中の/g, "自分のデッキの上から$1枚をオープンする。その中の"],
  [/\[Lv(\d)-Lv(\d)\]/g, "[Lv$1-$2]"],
  [/\[Lv(\d)-Lv(\d)-Lv(\d)\]/g, "[Lv$1-$3]"],
  [/BP0になったとき、/g, "BP0になった時、"],
  // 【神速】のあとの【連鎖】：神速で召喚されたとき、続けて発揮する
  [/(手札のこのカードは、召喚コストの支払いと上に置くコアをリザーブから使用して召喚できる。)((?:自分の[赤紫緑白黄青]シンボルがあるなら、[^。\n]*。)+)/g, (m, a, b) => a + "\n『召喚時』" + b.split("。").filter(Boolean).map(x => "このスピリットが【神速】で召喚されていたなら、" + x + "。").join("")],
  [/(?:そのスピリット|このスピリット(?:\/ブレイヴ)?)の『召喚時』効果は発揮されない|『(?:そのスピリット|このスピリット(?:\/ブレイヴ)?)の召喚時』効果は発揮されない/g, "『召喚時』効果は発揮されない"],
];
const UNTAP_SEL = {op: "act", what: "untap", tgt: "sel"};
const SYM = c => ({t: "sym_ge", c, n: 1});   // 自分の c 色のシンボルがある
const EVT = (ev, steps, text) => Object.assign({kind: "event", trig: null, ev, steps}, text ? {text} : {});
const FIX7 = {
  // @@FIX7-BEGIN
  // ===== コストの支払い（BS22・BS23）
  "BS22-072": [[/お互い、コスト0\/3\/4のスピリットカード\/ブレイヴカードを召喚するとき/, ST([{op: "flag", tgt: "rule", who: "any", k: "costTax", type: "spirit", f: {costIn: [0, 3, 4]}, v: 1, dur: "static"}], "お互い、コスト0/3/4のスピリット/ブレイヴを召喚するとき、1コスト余分に支払わなければならない")],
    [/相手は、コスト6\/7のスピリットカード\/ブレイヴカードを召喚するとき/, ST([{op: "flag", tgt: "rule", who: "op", k: "costTax", type: "spirit", f: {costIn: [6, 7]}, v: 3, dur: "static"}], "相手は、コスト6/7のスピリット/ブレイヴを召喚するとき、3コスト余分に支払わなければならない")]],
  "BS23-005": [[/自分のトラッシュにあるこのスピリットカードは、カード名に「シャイニング・ドラゴン」と入っている自分のスピリットが召喚された時、手札に戻る/, {kind: "event", zone: "trash", lv: null, ev: {ev: "summoned", subj: "mine", f: {nameHas: "シャイニング・ドラゴン"}}, text: "トラッシュのこのカードは、カード名に「シャイニング・ドラゴン」と入っている自分のスピリットが召喚された時、手札に戻る", steps: [{op: "selSrc"}, {op: "act", what: "bounce", tgt: "sel"}]}]],
  "BS23-X06": [[/系統：「異合」を持つ自分のスピリットがアタックした時、相手は、相手の手札1枚を破棄しなければブロックできない/, EVT({ev: "attack", subj: "mine", f: {fam: ["異合"]}}, [{op: "selev"}, {op: "flag", tgt: "sel", k: "blockHandTax", dur: "turn"}], "系統：「異合」を持つ自分のスピリットがアタックした時、相手は手札1枚を破棄しなければブロックできない")],
    [/相手がバーストを発動するとき、相手はそのカードのコストを支払わなければ発動できない/, ST([{op: "flag", tgt: "rule", who: "op", k: "burstPay", dur: "static"}], "相手がバーストを発動するとき、そのカードのコストを支払わなければ発動できない")],
    [/シンボルを、そのスピリットが持つシンボルと同じ色のシンボル2つにする/, ST([{op: "flag", tgt: "all", who: "me", k: "symDup", f: {fam: ["異合"]}, dur: "static"}], "系統：「異合」を持つ自分のスピリットすべてのシンボルを、同じ色のシンボル2つにする")]],
  "BS22-012": [[/コスト4\/6\/7のスピリットカードを召喚するとき、持ち主のリザーブのコア1個をボイドに置かなければ召喚できない/, ST([{op: "flag", tgt: "rule", who: "any", k: "summonVoid", f: {costIn: [4, 6, 7]}, v: 1, dur: "static"}], "お互い、コスト4/6/7のスピリットを召喚するとき、リザーブのコア1個をボイドに置かなければ召喚できない")]],
  // ===== BS19（聖剣時代）
  "BS19-003": [[/重装甲】を持つ相手のスピリットにブロックされたとき回復する/, EVT({ev: "blocked", subj: "mine", f: {fam: ["星竜"]}, byF: {kw: "重装甲"}}, [{op: "selev"}, UNTAP_SEL], "系統：「星竜」を持つ自分のスピリットが【重装甲】を持つ相手のスピリットにブロックされたとき、そのスピリットを回復させる")]],
  "BS19-005": [[/自分の手札1枚につき、このスピリットをBP\+1000する/, ST([{op: "count", what: "hand"}, {op: "bp", tgt: "self", d: 1000, dur: "static", mult: true}], "自分の手札1枚につき、このスピリットをBP+1000する")]],
  "BS19-009": [[/ブロックされた時、BP6000以下の相手のスピリット1体を破壊する/, EVT({ev: "blocked", subj: "self", byF: {bpLeSelf: true}}, [SEL1("op", "spirit", {bpMax: 6000}), DESTROY], "このスピリットがこのスピリットのBP以下の相手のスピリットにブロックされた時、BP6000以下の相手のスピリット1体を破壊する")]],
  "BS19-010": [[/このターン中、系統：「地竜」を持つ自分のスピリットすべてに赤のシンボル1つを追加する/, REP(/赤のシンボル1つを追加/, [{op: "turnRule", r: {k: "sym", tgt: "all", who: "me", f: {fam: ["地竜"]}, v: ["赤"]}, text: "このターン中、系統：「地竜」を持つ自分のスピリットすべてに赤のシンボル1つを追加する"}])]],
  "BS19-011": [[/系統：「星竜」を持つ自分のスピリットがアタックした時、そのスピリットのBP以下の相手のスピリットにブロックされたら、/, "系統：「星竜」を持つ自分のスピリットがそのスピリットのBP以下の相手のスピリットにブロックされた時、"]],
  "BS19-014": [[/このターン中、このスピリットはLv1の相手のスピリットからブロックされない/, REP(/Lv1の相手のスピリットからブロックされない/, [{op: "flag", tgt: "self", k: "unblockBy", by: {lv: 1}, dur: "turn"}])],
    [/このスピリットは黄のスピリットとしても扱う/, REP(/黄のスピリットとしても扱う/, [{op: "flag", tgt: "self", k: "colorAs", v: "黄", dur: "static"}, {op: "flag", tgt: "self", k: "symColorAs", v: "黄", dur: "static"}])]],
  // @@FIX7-END
};
// 同じ文を持つ複数のカードに同じ直しを当てる（カード専用の関数ではなく、部品の組み合わせ）
const SAME = (ids, entry) => { for (const id of ids) (FIX7[id] = FIX7[id] || []).push(entry); };
SAME(["BS20-002", "BS20-013", "BS20-022", "BS20-030", "BS20-039", "BS20-047"], [/コスト3以下の自分のスピリットすべては、相手の効果で破壊された時、疲労状態でフィールドに残ることができる/,
  EVT({ev: "destroyed_any", subj: "mine", f: {costMax: 3}, how: "相手の効果で"}, [{op: "may", what: "疲労状態でフィールドに残す"}, {op: "revive", tgt: "ev", tapped: true}], "コスト3以下の自分のスピリットが相手の効果で破壊された時、疲労状態でフィールドに残ることができる")]);
for (const [k, v] of Object.entries(FIX7)) FIX[k] = (FIX[k] || []).concat(v);
// ===== 5期 区切り3（2026-12-14）：残りの能力を、既存の部品の組み合わせで書く
const FIX8 = {
  // @@FIX8-BEGIN
  "BS19-080": [[/そのスピリットと同じBPの相手のスピリット1体を破壊する/, EVT({ev: "attack", subj: "mine", f: {fam: ["地竜"]}}, [{op: "selev"}, SEL1("op", "spirit", {bpEqSel: true}), DESTROY], "系統：「地竜」を持つ自分のスピリットがアタックした時、そのスピリットと同じBPの相手のスピリット1体を破壊する")]],
  "BS19-088": [[/増えたカード1枚につき、(?:自分はデッキから)?1枚ドロー/, EVT({ev: "hand_added", subj: "opp", srcKinds: ["spirit", "magic"]}, [{op: "count", what: "evN", per: 1}, {op: "draw", n: 1, mult: true}], "相手のスピリット/マジックの効果で相手の手札が増えた時、増えたカード1枚につき、1枚ドローする")]],
  "BS20-030": [[/増えたカード1枚につき、相手は、相手の手札1枚を破棄する/, EVT({ev: "hand_added", subj: "opp"}, [{op: "count", what: "evN", per: 1}, {op: "hand", who: "op", n: 1, to: "trash", mult: true}], "相手の手札が増えた時、増えたカード1枚につき、相手は手札1枚を破棄する")]],
  "BS22-070": [[/増えたカード1枚につき、相手は、相手の手札1枚を破棄する/, EVT({ev: "hand_added", subj: "opp"}, [{op: "count", what: "evN", per: 1}, {op: "hand", who: "op", n: 1, to: "trash", mult: true}], "相手の効果によって相手の手札が増えた時、増えたカード1枚につき、相手は手札1枚を破棄する")]],
  "BS21-054": [[/増えたカード1枚につき、相手のデッキの上から1枚を破棄する/, EVT({ev: "hand_added", subj: "opp"}, [{op: "count", what: "evN", per: 1}, {op: "mill", n: 1, mult: true}], "相手の効果によって相手の手札が増えた時、増えたカード1枚につき、相手のデッキの上から1枚を破棄する")],
    [/そのスピリットのコストと同じ枚数破棄する/, EVT({ev: "life_hit", subj: "mine", f: {fam: ["星魂"]}}, [{op: "selev"}, {op: "mill", n: "selCost"}], "系統：「星魂」を持つ自分のスピリットのアタックによって相手のライフを減らした時、相手のデッキを上から、そのスピリットのコストと同じ枚数破棄する")]],
  "BS19-X04": [[/相手のスピリットが手札に戻った時、自分のスピリット1体を回復させる/, EVT({ev: "bounced", subj: "op", f: {kindIs: "spirit"}}, [SEL1("me", "spirit", {state: "tapped"}), UNTAP_SEL], "相手のスピリットが手札に戻った時、自分のスピリット1体を回復させる")]],
  "BS21-034": [[/そのスピリットをBP\+3000する/, EVT({ev: "block_ev", subj: "mine", f: {color: "白"}}, [{op: "selev"}, {op: "bp", tgt: "sel", d: 3000, dur: "turn"}], "自分の白のスピリットがブロックした時、そのスピリットをBP+3000する")],
    [/相手の合体していないスピリットすべては、可能ならば必ずアタックする/, ST([{op: "flag", tgt: "all", who: "op", k: "mustAttack", f: {fused: false}, dur: "static"}], "合体していない相手のスピリットすべては、可能ならば必ずアタックする")]],
  "BS21-069": [[/バトルしている自分のスピリットをBP\+2000する/, ST([{op: "bpall", f: {battling: true}, d: 2000}], "バトルしている自分のスピリットをBP+2000する")]],
  "BS20-025": [[/コア1個につき、そのスピリットをBP\+1000する/, ST([{op: "bpall", f: {battling: true}, d: 1000, perCore: true}], "バトルしている自分のスピリットのコア1個につき、そのスピリットをBP+1000する")]],
  "BS23-004": [[/そのコストを-2する/, ST([{op: "flag", tgt: "self", k: "summonTapHelp", v: 2, f: {fam: ["滅龍"], costMin: 9}, dur: "static"}], "系統：「滅龍」を持つコスト9以上のスピリットカードを召喚するとき、このスピリットを疲労させることで、そのコストを-2する")]],
  "BS23-010": [[/そのコストを-2する/, ST([{op: "flag", tgt: "self", k: "summonTapHelp", v: 2, f: {nameHas: "アルデウス"}, dur: "static"}], "カード名に「アルデウス」と入っているスピリットカードを召喚するとき、このスピリットを疲労させることで、そのコストを-2する")]],
  "BS23-037": [[/そのコストを-2する/, ST([{op: "flag", tgt: "self", k: "summonTapHelp", v: 2, f: {nameHas: "ベヒモス"}, dur: "static"}], "カード名に「ベヒモス」と入っているスピリットカードを召喚するとき、このスピリットを疲労させることで、そのコストを-2する")]],
  // @@FIX8-END
};
for (const [k, v] of Object.entries(FIX8)) FIX[k] = (FIX[k] || []).concat(v);
// 5期の残りを子セッションで分担（2026-12-14）：A＝BS19〜BS21、B＝BS22・P13・SD10〜SD17、C＝BS23。衝突を避けるため担当ごとに別の表に書く
const FIX8A = {
  // @@FIX8A-BEGIN
  // ===== BS19
  "BS19-054": [[/自分がマジックカードを使用するとき、このスピリットを疲労させることで/, ST([{op: "flag", tgt: "self", k: "summonTapHelp", type: "magic", v: 3, f: {}, dur: "static"}], "自分がマジックカードを使用するとき、このスピリットを疲労させることで、リザーブから3コストまでを支払ったものとして扱う")]],
  "BS19-068": [[/系統1つを指定する。指定した系統を持つBP5000以下の相手のスピリット2体を破壊する/, {steps: [{op: "pickfam", fieldOp: true}, {op: "sel", who: "op", type: "spirit", n: 2, upto: false, chooser: "me", f: {ctxFam: true, bpMax: 5000}}, DESTROY]}]],
  "BS19-083": [[/召喚するためにコアを置くとき以外で/, EVT({ev: "core_placed", subj: "op"}, [{op: "selev"}, TAP], "召喚するためにコアを置くとき以外で、コアを置かれた相手のスピリットは疲労する")]],
  "BS19-084": [[/相手によって自分のデッキが破棄されるとき/, ST([{op: "flag", tgt: "rule", who: "me", k: "millTax", v: 10, dur: "static"}], "相手によって自分のデッキが破棄されるとき、相手は、リザーブのコア10個をトラッシュに置かなければ破棄できない")]],
  "BS19-087": [[/【神速】で自分の手札にあるスピリットカード\/ブレイヴカードを召喚するとき/, ST([{op: "flag", tgt: "rule", who: "me", k: "shinsokuFree", f: {braveOk: true}, dur: "static"}], "【神速】で手札のスピリット/ブレイヴを召喚するとき、ターンに1回、コストを支払わずに召喚できる")]],
  "BS19-089": [[/その相手のスピリット1体を手札に戻す/, {steps: [{op: "selev"}, BOUNCE]}]],
  "BS19-090": [[/破壊された自分のスピリット1体を手札に戻す/, {steps: [{op: "evTrashToHand"}]}]],
  "BS19-092": [[/ボイドから自分のライフにコア1個を置ける/, {steps: [{op: "if", c: {t: "life_le", n: 2}, skip: 4}, {op: "may", what: "コアステップのコアをリザーブに置かず、ライフに置く"}, {op: "coreStepUndo"}, {op: "ifdid"}, {op: "addcore", from: "void", n: 1, to: "life"}]}]],
  "BS19-093": [[/そのブレイヴを手札に戻すことができる/, {steps: [{op: "may", what: "そのブレイヴを手札に戻す"}, {op: "evTrashToHand"}]}]],
  "BS19-X05": [[/BPを比べずにブロックされなかったものとして扱う/, ST([{op: "flag", tgt: "all", who: "me", k: "passThrough", v: {blkBpMax: 3000}, f: {fam: ["天霊"]}, dur: "static"}], "系統：「天霊」を持つ自分のスピリットすべては、ブロックした相手のスピリットがBP3000以下なら、BPを比べずにブロックされなかったものとして扱う")]],
  "BS19-X06": [[/相手のデッキを上から5枚破棄し、マジックカードが破棄された/, {steps: [{op: "mill", n: 5}, {op: "if", c: {t: "milled_f", kind: "magic", f: {}}, skip: 1}, {op: "flag", tgt: "self", k: "sym", v: "青", dur: "turn"}]}],
    [/相手へのデッキ破棄効果を発揮した(?:とき|時)、相手の効果で1枚も破棄できなければ/, EVT({ev: "mill_none", subj: "self"}, [{op: "if", c: {t: "uses_lt", key: "X06回復", n: 3}, skip: 2}, UNTAP_SELF, {op: "useMark", key: "X06回復"}], "相手へのデッキ破棄効果で、相手の効果で1枚も破棄できなければ、ターンに3回まで、このスピリットは回復できる")]],
  "BS19-094": [[/『召喚時』効果と、『召喚時』効果は発揮されない/, {kind: "static", trig: null, text: "お互い、『このスピリットの召喚時』『このブレイヴの召喚時』効果は発揮されない", steps: [{op: "flag", tgt: "rule", who: "me", k: "noSummonTrig", dur: "static"}, {op: "flag", tgt: "rule", who: "op", k: "noSummonTrig", dur: "static"}]}]],
  "BS19-104": [[/アタックするとき、相手はバーストを発動できない/, {steps: [{op: "turnRule", r: {k: "noBurstAtk", who: "me", f: {costMax: 4}}, text: "このターン中、コスト4以下の自分のスピリットがアタックするとき、相手はバーストを発動できない"}]}]],
  "BS19-114": [[/コスト5\/8\/11のバースト効果を持つスピリットすべてを破壊する/, {steps: [{op: "sel", who: "any", type: "spirit", all: true, chooser: "me", f: {costIn: [5, 8, 11], hasBurst: true}}, DESTROY]}]],
  // ===== BS20
  "BS20-007": [[/【超覚醒】自分のスピリットのコアを、好きなだけこのスピリットに置ける/, {steps: CHOKAKU}]],
  "BS20-009": [[/このスピリットをブロックしているスピリットの効果すべては発揮されない/, REP(/ブロックしているスピリットの効果すべては発揮されない/, [{op: "delay", ev: "blocked", tgt: "self", dur: "battle", byF: {}, steps: [SEL1("op", "spirit", {blockingSelf: true}), {op: "flag", tgt: "sel", k: "silence", dur: "battle"}]}])]],
  "BS20-071": [[/【強化】を持つ自分のスピリットが相手によって破壊された時/, EVT({ev: "destroyed_any", subj: "mine", f: {kw: "強化"}, how: "相手によって"}, [{op: "may", what: "このネクサスを疲労させて、そのスピリットを疲労状態でフィールドに残す"}, {op: "act", what: "tap", tgt: "self"}, {op: "ifdid"}, {op: "revive", tgt: "ev", tapped: true}], "【強化】を持つ自分のスピリットが相手によって破壊された時、このネクサスを疲労させることで、そのスピリットを疲労状態でフィールドに残す")]],
  "BS20-072": [[/『アタック\/バトル\/合体アタック時』効果すべてを発揮できない/, ST([{op: "flag", tgt: "rule", who: "me", k: "atkTrigTax", dur: "static"}], "相手がアタックした時、相手は、リザーブのコア1個をトラッシュに置かなければ『アタック時』効果を発揮できない")]],
  "BS20-X01": [[/自分のスピリット1体を破壊することで/, {steps: [{op: "if", c: {t: "uses_lt", key: "X01回復", n: 3}, skip: 5}, SEL1("me"), DESTROY, {op: "ifdid"}, UNTAP_SELF, {op: "useMark", key: "X01回復"}]}]],
  "BS20-X05": [[/相手のスピリットがBP0になった時、BP0になったスピリットすべてをデッキの上に戻すことができる/, {steps: [{op: "turnTrig", ev: {ev: "bp_zero", subj: "op"}, dur: "turn", text: "相手のスピリットがBP0になった時、BP0になったスピリットをデッキの上に戻すことができる", steps: [{op: "may", what: "BP0になったスピリットをデッキの上に戻す"}, {op: "selev"}, {op: "act", what: "deck_top", tgt: "sel"}]}]}]],
  "BS20-X07": [[/このブレイヴを破壊することで/, {steps: [{op: "may", what: "このブレイヴを破壊して、相手に自分のスピリット1体を破壊させる"}, {op: "selSrc"}, {op: "braveKill"}, {op: "ifdid"}, {op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "op", f: {}}, DESTROY]}]],
  // ===== BS21
  "BS21-025": [[/コアの数は、相手によってLv1コストより少なくならない/, ST([{op: "flag", tgt: "all", who: "me", k: "coreFloorLv1Op", f: {fam: ["爪鳥"]}, dur: "static"}], "系統：「爪鳥」を持つ自分のスピリットすべてのコアの数は、相手によってLv1コストより少なくならない")]],
  "BS21-047": [[/そのスピリットをBP\+2000し、相手のデッキの上から1枚を破棄する/, {steps: [{op: "selev"}, {op: "bp", tgt: "sel", d: 2000, dur: "turn"}, {op: "mill", n: 1}]}]],
  "BS21-052": [[/相手のバーストが発動した時、系統：「異合」を持つ自分のスピリット1体を破壊することで/, ST([{op: "flag", tgt: "rule", who: "me", k: "burstNegate", f: {fam: ["異合"]}, dur: "static"}], "相手のバーストが発動したとき、系統：「異合」を持つ自分のスピリット1体を破壊することで、そのバーストの発動を無効にして破棄する")]],
  "BS21-062": [[/このスピリットが紫のシンボルを持つとき、相手のフィールドのコア1個を相手のリザーブに置く/, REP(/このスピリットが紫のシンボルを持つとき/, [{op: "if", c: {t: "self_sym", c: "紫"}, skip: 1}, {op: "coreTake", who: "op", from: ["field"], n: 1, to: "reserve"}])]],
  "BS21-067": [[/BP10000以下の相手のスピリット1体を破壊する/, {steps: [SEL1("op", "spirit", {bpMax: 10000}), DESTROY]}]],
  "BS21-071": [[/手札にある系統：「想獣」\/「星魂」を持つスピリットカード1枚を破棄することで/, {steps: [{op: "may", what: "手札の系統：「想獣」/「星魂」を持つスピリットカード1枚を破棄して、ボイドからコア1個をリザーブに置く"}, {op: "hsel", f: {fam: ["想獣", "星魂"]}, type: "spirit", n: 1, upto: false}, {op: "act", what: "discard", tgt: "sel"}, {op: "ifdid"}, {op: "addcore", from: "void", n: 1, to: "reserve"}]}],
    [/自分がコスト7以上のスピリットカードを召喚するとき、このネクサスのシンボルを黄のシンボル3つにする/, ST([{op: "flag", tgt: "self", k: "paySym", min: 7, v: ["黄", "黄"], dur: "static"}], "自分がコスト7以上のスピリットカードを召喚するとき、このネクサスのシンボルを黄のシンボル3つにする（支払いの軽減に使うシンボルが黄2つ増える）")]],
  "BS21-072": [[/この効果でドローした時、自分の手札1枚を破棄する/, REP(/この効果でドローした時、自分の手札1枚を破棄する/, [{op: "ifdid"}, {op: "hand", who: "me", n: 1, to: "trash"}])]],
  "BS21-077": [[/合体していない系統：「爪鳥」を持つ自分のスピリット1体をBP\+5000し/, {steps: [SEL1("me", "spirit", {fused: false, fam: ["爪鳥"]}), {op: "bp", tgt: "sel", d: 5000, dur: "turn"}, {op: "turnTrig", ev: {ev: "destroyed_any", subj: "sel", how: "相手によって"}, dur: "turn", text: "そのスピリットが相手によって破壊された時、そのスピリットを手札に戻す", steps: [{op: "evTrashToHand"}]}]}]],
  "BS21-082": [[/自分の黄のスピリットすべてに“『アタック時』自分のライフのコア1個を/, {steps: [{op: "turnRule", r: {k: "grant", tgt: "all", who: "me", f: {color: "黄"}, v: {id: 9105, kind: "trigger", trig: ["attack"], lv: null, granted: true, text: "『アタック時』自分のライフのコア1個をこのスピリットに置くことで、このスピリットはブロックされない（この効果で自分はバーストを発動できない）", steps: [{op: "may", what: "ライフのコア1個をこのスピリットに置いて、ブロックされなくする"}, {op: "lifeToSpirit", tgt: "self", n: 1}, {op: "ifdid"}, {op: "flag", tgt: "self", k: "unblockable", dur: "turn"}, {op: "turnRule", r: {k: "noBurst", who: "me"}, text: "この効果で自分はバーストを発動できない"}]}}, text: "このターン中、自分の黄のスピリットすべてに“『アタック時』自分のライフのコア1個をこのスピリットに置くことで、このスピリットはブロックされない”を与える"}]}]],
  "BS21-X04": [[/相手がマジックカードを使用した時、このスピリットのコア2個を自分のトラッシュに置くことで/, ST([{op: "flag", tgt: "rule", who: "me", k: "magicNegate", pay: "coreTrash", n: 2, dur: "static"}], "相手がマジックカードを使用した時、このスピリットのコア2個を自分のトラッシュに置くことで、その効果を無効にする（コアが減ってもLv1を保てるときだけ・自動）")]],
  "BS21-068": [[/【呪撃】を“【呪撃】『ブロック時』/, ST([{op: "flag", tgt: "all", who: "me", k: "kwReplace", v: "呪撃", f: {kw: "呪撃"}, dur: "static"}, {op: "flag", tgt: "all", who: "me", k: "grant", f: {kw: "呪撃"}, v: {id: 9106, kind: "trigger", trig: ["block"], lv: null, granted: true, kw: "呪撃", text: "【呪撃】『ブロック時』バトル解決時にアタックしていた相手のスピリット1体をバトル終了時に破壊する", steps: [SEL1("op", "spirit", {battle: "アタック"}), {op: "delay", ev: "battle_end", tgt: "sel", dur: "battle", steps: [DESTROY]}]}, dur: "static"}], "自分のスピリットすべての【呪撃】を“【呪撃】『ブロック時』バトル解決時にアタックしていた相手のスピリット1体をバトル終了時に破壊する”に変更する")]],
  "BS19-X02": [[/自分の手札3枚までを裏向きでこのスピリットの下に置く/, {steps: [{op: "hsel", f: {}, type: null, n: 3, upto: true}, {op: "underHand"}]}],
    [/相手によって破壊される\/手札かデッキに戻るとき/, ST([{op: "flag", tgt: "self", k: "underSave", dur: "static"}], "相手によって破壊される/手札かデッキに戻るとき、下のカード1枚を破棄することで、回復状態でフィールドに残る（推定：使えるときは自動）")],
    [/下のカード1枚を破棄することで▷相手のスピリット1体を破壊し/, {steps: [{op: "may", what: "下のカード1枚を破棄して、相手のスピリット1体を破壊し、そのコア1個をボイドに置く"}, {op: "underDiscard", n: 1}, {op: "ifdid"}, SEL1("op"), {op: "rmcore", tgt: "sel", n: 1, to: "void"}, DESTROY]}]],
  // @@FIX8A-END
};
const FIX8B = {
  // @@FIX8B-BEGIN
  "BS22-009": [[/ブレイヴが持つ『アタック時』効果が発揮した時/, {steps: [{op: "may", what: "ブレイヴの『アタック時』効果1つを、もう1度発揮する"}, {op: "ifdid"}, {op: "braveTrig", self: true, trig: "attack", one: true}], text: "このスピリットのブレイヴが持つ『アタック時』効果の発揮後、同じ効果1つをもう1度だけ発揮できる"}]],
  "BS22-014": [[/緑のスピリットの効果でボイドからコアが増えた(?:とき|時)/, {kind: "event", trig: null, ev: {ev: "void_core", subj: "anyone", srcKinds: ["spirit"], srcColor: "緑"}, text: "お互い、緑のスピリットの効果でボイドからコアが増えた時、増えたコアすべてをボイドに置く。さらに、その効果を発揮したスピリットのコアすべてをボイドに置く", steps: [{op: "voidUndo"}, {op: "selEvSrc"}, {op: "rmcore", tgt: "sel", until: 0, to: "void", keepSoul: false}]}]],
  "BS22-015": [[/バースト条件が【自分のライフ減少後】のとき/, REP8B(/バースト1つの内容を見て/, [{op: "burstReveal", who: "op", peek: true, cond: "自分のライフ減少後"}, {op: "ifdid"}, {op: "turnRule", r: {k: "noBurst", who: "op"}, text: "このターン中、相手はバーストを発動できない"}])]],
  "BS22-016": [[/召喚時効果を持つスピリットすべては、フィールドから手札\/デッキに戻らない/, ST([{op: "flag", tgt: "rule", who: "both", k: "noBounceField", deck: true, f: {hasTrig: "summon"}, dur: "static"}], "召喚時効果を持つスピリットすべては、フィールドから手札/デッキに戻らない")],
    [/この効果で合体しているスピリットを破壊した時、ブレイヴはフィールドに残せない/, BRAVEGO8B(/ブレイヴはフィールドに残せない/)]],
  "BS22-017": [[/バースト1つの内容を見て、スピリットカードのとき破棄する/, REP8B(/バースト1つの内容を見て/, [{op: "burstReveal", who: "op", kind: "spirit", hit: "trash", miss: "keep"}])]],
  "BS22-018": [[/分離するときのコアの移動は持ち主が行う/, {steps: [{op: "sel", who: "any", type: "spirit", all: true, chooser: "me", f: {fused: true, costMax: 13}}, {op: "braveSplit"}]}]],
  "BS22-034": [[/ブレイヴ1つを手札に戻すことができる/, {steps: [{op: "may", what: "アタックしている相手の合体しているスピリットのブレイヴ1つを手札に戻す"}, SEL1("op", "spirit", {fused: true, battle: "アタック"}), {op: "braveKill", to: "hand"}]}]],
  "BS22-036": [[/相手の合体しているスピリットをブロックした時、このスピリットをBP\+8000する/, {steps: [{op: "if", c: {t: "attacker_f", f: {fused: true}}, skip: 1}, {op: "bp", tgt: "self", d: 8000, dur: "turn"}]}],
    [/相手のバーストがセットされているとき、このバトル中、このスピリットはブロックされない/, {steps: [{op: "if", c: {t: "burst_set", who: "op"}, skip: 1}, {op: "flag", tgt: "self", k: "unblockable", dur: "battle"}]}]],
  "BS22-038": [[/破壊されたスピリットからコア1個を自分のライフに置ける/, EVT({ev: "destroyed_any", subj: "mine", f: {color: "緑"}, how: "相手によって"}, [{op: "may", what: "破壊されたスピリットのコア1個を自分のライフに置く"}, {op: "rsv2life", n: 1}], "自分の緑のスピリットが相手によって破壊された時、破壊されたスピリットからコア1個を自分のライフに置ける")]],
  "BS22-043": [[/自分の黄のスピリットが回復状態の相手のスピリットをブロックした(?:とき|時)/, EVT({ev: "block_ev", subj: "mine", f: {color: "黄"}}, [{op: "if", c: {t: "attacker_f", f: {state: "up"}}, skip: 2}, SEL1("op", "spirit", {battle: "アタック"}), DESTROY], "自分の黄のスピリットが回復状態の相手のスピリットをブロックした時、その相手のスピリットを破壊する")]],
  "BS22-044": [[/BPのかわりにLvを比べ/, EVT({ev: "attack", subj: "mine", f: {fam: ["天霊"]}}, [{op: "battleRule", k: "lvCompare"}], "系統：「天霊」を持つ自分のスピリットがアタックしたバトルは、BPのかわりにLvを比べ、Lvの低いスピリットが破壊される（Lvが同じときはお互い破壊）")]],
  "BS22-045": [[/『召喚時』効果1つを、このスピリットの効果として発揮させる/, {steps: [{op: "tsel", f: {hasTrig: "summon", notName: "時空の魔女グランディース"}, type: "spirit", n: 1, upto: true}, {op: "runkw", of: "sel", trig: "summon", asHost: true}]}]],
  "BS22-049": [[/相手に見せることで/, {steps: [{op: "may", what: "自分の手札のスピリット/ブレイヴ1枚を相手に見せる"}, {op: "hsel", f: {anyOf: [{kindIs: "spirit"}, {kindIs: "brave"}]}, type: null, n: 1, upto: false, reveal: true}, {op: "ifdid"}, {op: "selSave"}, SEL1("op", "spirit", {costEqSel0: true}), DESTROY]}],
    [/コスト6\/7のスピリットすべての効果は発揮しない/, ST([{op: "flag", tgt: "rule", who: "both", k: "silenceF", f: {kindIs: "spirit", costIn: [6, 7], notName: "海皇子イオン"}, dur: "static"}], "[海皇子イオン]以外のコスト6/7のスピリットすべての効果は発揮しない")]],
  "BS22-050": [[/コスト0として扱う/, ST([{op: "flag", tgt: "rule", who: "both", k: "braveCost0", dur: "static"}], "お互いの合体しているスピリットのブレイヴすべてをコスト0として扱う")]],
  "BS22-024": [[/裏向きで自分のフィールドに置き/, {steps: [{op: "may", what: "【分身：1】デッキの上から1枚を裏向きで置き、リザーブのコアを置いて分身スピリットにする"}, {op: "bunshin", n: 1}], text: "【分身：1】相手によって破壊された時、デッキの上から1枚を裏向きで自分のフィールドに置き、リザーブのコア1個以上を置くことで、ゲーム終了時まで、そのカードを「コスト0/系統：「分身」/BP3000/緑」の分身スピリットにする"}]],
  "BS22-X03": [[/裏向きで自分のフィールドに置き/, {steps: [{op: "may", what: "【分身：2】デッキの上から2枚までを裏向きで置き、リザーブのコアを置いて分身スピリットにする"}, {op: "bunshin", n: 2}], text: "【分身：2】デッキの上から2枚までを裏向きで自分のフィールドに置き、リザーブのコア1個以上を置くことで、ゲーム終了時まで、そのカードを「コスト0/系統：「分身」/BP3000/緑」の分身スピリットにする"}]],
  "BS22-052": [[/バースト効果を持つ相手のスピリット1体を破壊する/, {steps: [SEL1("op", "spirit", {hasBurst: true}), DESTROY, {op: "if", c: SYM("緑"), skip: 1}, {op: "battleRule", k: "noBurst", text: "このバトル中、相手はバーストを発動できない"}, {op: "if", c: SYM("白"), skip: 3}, {op: "pickcolor", all6: true}, {op: "sel", who: "op", type: "nexus", all: true, chooser: "me", f: {ctxColor: true}}, BOUNCE]}]],
  "BS22-054": [[/コスト4\/6\/7の中からコスト1つを指定する/, {steps: [{op: "turnRule", r: {k: "braveCost0", who: "both"}, text: "このターン中、お互いの合体しているスピリットのブレイヴすべてをコスト0として扱う"}, {op: "pickCost", list: [4, 6, 7]}, {op: "sel", who: "any", type: "spirit", all: true, chooser: "me", f: {costIn: "$num"}}, {op: "act", what: "destroy", tgt: "sel", noTrig: true}]}],
    [/相手のバースト1つの内容を見て、コスト6以上のカードのとき破棄する/, {steps: [{op: "burstReveal", who: "op", f: {costMin: 6}, hit: "trash", miss: "keep"}]}]],
  "BS22-055": [[/合体時BP\+」を0として扱う/, REP8B(/合体時BP/, [{op: "turnRule", r: {k: "noBraveBp", who: "op"}, text: "このターン中、相手の合体しているスピリットすべての「合体時BP+」を0として扱う"}])]],
  "BS22-056": [[/シンボル1つだけを持つ相手のスピリットにブロックされた(?:とき|時)/, EVT({ev: "blocked", subj: "self", byF: {symEq: 1}}, [{op: "life", n: 1, to: "reserve"}], "このスピリットがシンボル1つだけを持つ相手のスピリットにブロックされた時、相手のライフのコア1個をリザーブに置く")]],
  "BS22-058": [[/相手のスピリットのコアをリザーブに置いた(?:とき|時)/, {steps: [{op: "turnTrig", ev: {ev: "core_removed", subj: "op", byWho: "me", to: "reserve"}, text: "このターン中、自分の効果で相手のスピリットのコアをリザーブに置いた時、その相手のスピリットを疲労させる", steps: [{op: "selev"}, TAP]}]}]],
  "BS22-062": [[/ブレイヴはフィールドに残せない/, BRAVEGO8B(/ブレイヴはフィールドに残せない/)]],
  "BS22-065": [[/相手の合体しているスピリットとバトルしている間/, {kind: "static", period: "アタック/ブロック中", steps: [{op: "if", c: {t: "battle_foe_f", f: {fused: true}}, skip: 1}, {op: "bp", tgt: "self", d: 10000, dur: "static"}], text: "相手の合体しているスピリットとバトルしている間、このスピリットをBP+10000する"}]],
  "BS22-067": [[/系統：「剣刃」を持つブレイヴと合体している/, ST([{op: "bpall", f: {fused: true, braveFam: ["剣刃"]}, d: 3000}], "系統：「剣刃」を持つブレイヴと合体している自分の合体しているスピリットすべてをBP+3000する")],
    [/コスト13以上の自分の合体しているスピリットすべては、相手のスピリット\/マジックの効果の対象になるたび/, ST([{op: "flag", tgt: "all", who: "me", k: "discardGuard", f: {fused: true, costMin: 13}, kinds: ["spirit", "magic"], dur: "static"}], "コスト13以上の自分の合体しているスピリットすべては、相手のスピリット/マジックの効果の対象になるたび、手札1枚を破棄することで、その効果を受けない")]],
  "BS22-068": [[/系統：「剣刃」を持たないブレイヴすべてを分離させる/, {steps: [{op: "sel", who: "any", type: "spirit", all: true, chooser: "me", f: {fused: true, braveFamNot: ["剣刃"]}}, {op: "braveSplit"}]}]],
  "BS22-069": [[/自分の分身スピリットすべてをBP\+2000する/, ST([{op: "bpall", f: {anyOf: [{fam: ["爪鳥"]}, {fam: ["分身"]}]}, d: 2000}], "系統：「爪鳥」を持つ自分のスピリットすべてと、自分の分身スピリットすべてをBP+2000する")],
    [/自分の分身スピリットがいる間/, ST([{op: "if", c: {t: "count", who: "me", type: "spirit", f: {fam: ["分身"]}, min: 1}, skip: 1}, {op: "flag", tgt: "all", who: "me", k: "armor", f: {fam: ["爪鳥"]}, v: "赤紫緑白黄青", kinds: ["spirit", "nexus"], dur: "static"}], "自分の分身スピリットがいる間、系統：「爪鳥」を持つ自分のスピリットすべては、相手のスピリット/ネクサスの効果を受けない")]],
  "BS22-071": [[/軽減シンボルすべてを黄としても扱う/, ST([{op: "flag", tgt: "rule", who: "me", k: "redAs", also: true, v: "黄", f: {anyOf: [{color: "赤", kindIs: "spirit"}, {color: "赤", kindIs: "brave"}]}, dur: "static"}], "自分の手札にある赤のスピリット/ブレイヴカードすべての軽減シンボルすべてを黄としても扱う")]],
  "BS22-073": [[/この効果で破壊したスピリット1体につき/, REP8B(/この効果発揮後/, [{op: "count", what: "actN", per: 1}, {op: "hsel", f: {}, type: "spirit", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "召喚", paidAs: "mult"}])]],
  "BS22-076": [[/コアすべてを自分のリザーブに置くことで/, {steps: [{op: "may", what: "自分のスピリット3体のコアすべてを自分のリザーブに置く"}, {op: "sel", who: "me", type: "spirit", n: 3, upto: false, chooser: "me", f: {}}, {op: "rmcore", tgt: "sel", until: 0, to: "reserve", keepSoul: false}, {op: "ifdid"}, {op: "sel", who: "op", type: "spirit", n: 3, upto: false, chooser: "op", f: {}}, {op: "rmcore", tgt: "sel", until: 0, to: "reserve", keepSoul: false}]}]],
  "BS22-077": [[/【分身：2】を発揮させる/, REP8B(/【分身：2】/, [{op: "sel", who: "me", type: "spirit", n: 1, upto: true, chooser: "me", f: {names: ["光牙鳳凰レックウマル"]}}, {op: "runkw", of: "sel", kw: "分身"}])]],
  "BS22-078": [[/このターン中、指定された合体しているスピリットはアタック\/ブロックできない/, REP8B(/アタック\/ブロックできない/, [{op: "flag", tgt: "sel", k: "noAttack", dur: "turn"}, {op: "flag", tgt: "sel", k: "noBlock", dur: "turn"}])]],
  "BS22-080": [[/コスト4以上の相手のスピリットのアタックでは/, {steps: [{op: "turnRule", r: {k: "lifeNoZero", who: "me", v: {fxKinds: ["spirit"], atkCostMin: 4}}, text: "このターン中、相手のスピリットの効果と、コスト4以上の相手のスピリットのアタックでは、自分のライフは0にならない"}, {op: "if", c: SYM("紫"), skip: 3}, {op: "may", what: "自分のトラッシュにあるコスト8以上のスピリットカード1枚を召喚する"}, {op: "tsel", f: {costMin: 8}, type: "spirit", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "召喚"}]}]],
  "BS22-081": [[/相手は、下の効果のうち1つを選ぶ/, ab => ({steps: [{op: "if", c: {t: "once_turn", key: "ドリーミングバタフライ"}, skip: 5},
    {op: "choice", who: "op", q: "どちらの効果を発揮させる？", a: "自分（相手）の紫/黄のスピリットすべてを回復させる", b: "このターン中、自分（相手）のスピリットすべてはアタックできない", skipA: 2},
    {op: "sel", who: "me", type: "spirit", all: true, chooser: "me", f: {colorIn: ["紫", "黄"]}}, UNTAP_SEL, {op: "jump", n: 1}, {op: "turnRule", r: {k: "noAttack", tgt: "all", who: "op", f: {}}, text: "このターン中、相手のスピリットすべてはアタックできない"}]})]],
  "BS22-084": [[/そのスピリット以下のコストの相手のスピリット1体を破壊する/, {steps: [{op: "may", what: "自分の合体していないスピリット1体を破壊する"}, SEL1("me", "spirit", {fused: false}), {op: "selSave"}, DESTROY, {op: "ifdid"}, SEL1("op", "spirit", {costLeSel0: true}), DESTROY]}]],
  "BS22-X01": [[/【激突】『アタック中』/, {kind: "static", period: "アタック中", steps: [{op: "flag", tgt: "self", k: "forceBlock", dur: "static"}], text: "【激突】相手のスピリットすべては、可能ならブロックする",
    extra: [{kind: "trigger", trig: ["attack"], period: null, text: "自分の緑シンボルがあるなら、ターンに1回、系統：「地竜」を持つ自分のスピリットすべてを回復させる", steps: [{op: "if", c: SYM("緑"), skip: 3, chain: "緑"}, {op: "if", c: {t: "once_turn", key: "BS22-X01"}, skip: 2}, {op: "sel", who: "me", type: "spirit", all: true, chooser: "me", f: {fam: ["地竜"]}}, UNTAP_SEL]}]}]],
  "BS22-X02": [[/相手は、相手のスピリット1体を破壊しなければブロックできない/, EVT({ev: "attack", subj: "mine", f: {fam: ["無魔"]}}, [{op: "selev"}, {op: "flag", tgt: "sel", k: "blockKillTax", dur: "turn"}], "系統：「無魔」を持つ自分のスピリットがアタックした時、相手は、ほかの相手のスピリット1体を破壊しなければブロックできない")],
    [/破壊されたスピリットよりコストの低いスピリットカード1枚/, {steps: [{op: "may", what: "トラッシュの、破壊されたスピリットよりコストの低いスピリット1枚を、コストを支払わずに召喚する"}, {op: "tsel", f: {costLtEv: true}, type: "spirit", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true, noTrig: true}]}]],
  "BS22-X05": [[/【聖命】で自分のライフが増えるかわりに/, ST([{op: "flag", tgt: "rule", who: "me", k: "seimeiAlt", dur: "static"}], "【聖命】で自分のライフが増えるかわりに、相手のライフのコア1個を相手のトラッシュに置くことができる")]],
  "BS22-X06": [[/バースト効果を持つカードが破棄された(?:とき|時)、相手のスピリット1体を破壊する/, {steps: [{op: "mill", n: "lv", mul: 5}, {op: "if", c: {t: "milled_f", f: {hasBurst: true}}, skip: 2}, SEL1("op"), DESTROY]}],
    [/【大粉砕】を与える/, ST([{op: "flag", tgt: "all", who: "me", k: "grant", f: {fam: ["闘神"], costMin: 5, fused: false}, kws: ["大粉砕"], v: {kind: "trigger", trig: ["attack"], lv: null, line: "【大粉砕】『アタック時』相手のデッキを上から、このスピリットのLv1につき5枚破棄し、バースト効果を持つカードが破棄された時、相手のスピリット1体を破壊する", text: "【大粉砕】", steps: [{op: "mill", n: "lv", mul: 5}, {op: "if", c: {t: "milled_f", f: {hasBurst: true}}, skip: 2}, SEL1("op"), DESTROY]}, dur: "static"}], "系統：「闘神」を持つコスト5以上の自分の合体していないスピリットすべてに【大粉砕】を与える")]],
  "BS22-X08": [[/自分のライフが5以下なら/, {steps: [{op: "if", c: {t: "life_le", n: 5}, skip: 2}, {op: "may", what: "自分のリザーブのコア1個を自分のライフに置く"}, {op: "rsv2life", n: 1}]}],
    [/ブロックされた(?:とき|時)、このスピリットを回復させる/, Object.assign(EVT({ev: "blocked", subj: "self"}, [UNTAP_SELF], "このスピリットが相手のスピリットにブロックされた時、このスピリットを回復させる"), {extra: [EVT({ev: "life_hit", subj: "self"}, [{op: "addcore", from: "void", n: 1, to: "life"}], "このスピリットがブロックされなかった時（相手のライフを減らした時＝推定）、ボイドからコア1個を自分のライフに置く")]})]],
  "P13-04": [[/BP4000以下のスピリットのアタックでは、お互いのライフは減らない/, ST([{op: "flag", tgt: "rule", who: "both", k: "lifeGuardF", f: {bpMax: 4000}, dur: "static"}, {op: "if", c: SYM("緑"), skip: 1, chain: "緑"}, {op: "flag", tgt: "all", who: "both", k: "coreFloorLv1", f: {}, dur: "static"}], "BP4000以下のスピリットのアタックでは、お互いのライフは減らない。緑：スピリットすべてのコアの数はLv1コストより少なくならない")]],
  "P13-06": [[/このスピリットのLv1につき、相手のデッキの上から1枚を破棄する/, {steps: [{op: "mill", n: "lv"}]}],
    [/このスピリットの【粉砕】でバースト効果を持つカードが破棄された(?:とき|時)/, EVT({ev: "funsai_done", subj: "me", nosF: {hasBurst: true}}, [SEL1("op", "spirit", {costMax: 5}), DESTROY], "自分のスピリットの【粉砕】でバースト効果を持つカードが破棄された時、コスト5以下の相手のスピリット1体を破壊する")]],
  "P13-09": [[/自分のフィールドか、トラッシュのコア1個をボイドに置く/, REP8B(/自分のフィールドか/, [{op: "choice", q: "どこのコアをボイドに置く？", a: "自分のフィールドのコア1個", b: "自分のトラッシュのコア1個", skipA: 2}, {op: "coreTake", who: "me", from: ["field"], n: 1, to: "void"}, {op: "jump", n: 1}, {op: "coreTake", who: "me", from: ["trash"], n: 1, to: "void"}])]],
  "P13-11": [[/相手は、相手のスピリット1体を疲労させる/, {steps: [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "op", f: {state: "up"}}, TAP, {op: "if", c: {t: "self_lv", min: 2}, skip: 2}, {op: "count", what: "actN", per: 1}, {op: "addcore", from: "void", n: 1, to: "self", mult: true}]}],
    [/このスピリットの効果で相手のスピリットを疲労させた(?:とき|時)/, {steps: []}]],
  "P13-16": [[/ブレイヴを残し、スピリットだけを手札に戻すことができる/, {steps: [{op: "may", what: "ブレイヴを残し、スピリットだけを手札に戻す"}, {op: "dieBraveKeep", spiritTo: "hand", of: "ev"}]}]],
  "P13-21": [[/相手のスピリットのコアが0個になった(?:とき|時)/, EVT({ev: "core_removed", subj: "op", byWho: "me", srcKinds: ["spirit"], zeroCores: true}, [{op: "draw", n: 1}], "自分のスピリットの効果で相手のスピリットのコアが0個になった時、1枚ドローする")]],
  "P13-25": [[/【強化】を持つコスト3以下の青のスピリットカードを好きなだけ/, {steps: [{op: "hsel", f: {kw: "強化", costMax: 3, color: "青"}, type: "spirit", n: 99, upto: true, alsoTrash: true}, {op: "summon", tgt: "sel", how: "召喚", free: true}]}]],
  "SD10-009": [[/系統：「星竜」を持つスピリットカード\/ブレイヴカード1枚を手札に戻す/, {steps: [{op: "tsel", f: {fam: ["星竜"], braveOk: true}, type: null, n: 1, upto: true}, BOUNCE]}]],
  "SD10-013": [[/アタックしたBP5000以下の相手のスピリット1体を破壊する/, {steps: [SEL1("op", "spirit", {bpMax: 5000, battle: "アタック"}), DESTROY]}],
    [/【強化】を持つ自分のスピリットが相手のスピリットを破壊した(?:とき|時)/, EVT({ev: "bp_win", subj: "mine", f: {kw: "強化"}}, [SEL1("op", "nexus"), DESTROY], "【強化】を持つ自分のスピリットがBP比べで相手のスピリットを破壊した時、相手のネクサス1つを破壊する（推定：BP比べのとき）")]],
  "SD10-015": [[/この効果は、相手のアタックステップでしか使えない/, ab => { const ss = ab.steps.filter(t => t.op !== "note"); return {steps: [{op: "if", c: {t: "step_attack", who: "op"}, skip: ss.length}].concat(ss)}; }]],
  "SD11-007": [[/相手は、可能ならば必ずターンに1回以上アタックする/, ST([{op: "flag", tgt: "all", who: "op", k: "mustAttack", f: {}, dur: "static"}], "相手は、可能ならば必ずターンに1回以上アタックする")]],
  "SD11-008": [[/『ブロック時』効果すべては、『アタック時』に発揮される/, ST([{op: "flag", tgt: "all", who: "me", k: "blockAtAttack", f: {fam: ["機獣"]}, dur: "static"}], "系統：「機獣」を持つ自分のスピリットすべての『ブロック時』効果すべては、『アタック時』に発揮される")]],
  "SD11-X01": [[/(?:BPを比べ|BP比べで)相手のスピリットだけを破壊した(?:とき|時)、このスピリットは回復し/, {steps: [{op: "delay", ev: "bp_win", tgt: "self", dur: "battle", steps: [UNTAP_SELF, {op: "bp", tgt: "self", d: 3000, dur: "turn"}]}]}]],
  "SD11-X02": [[/このスピリットの【連鎖】は、条件を無視して発揮する/, ST([{op: "flag", tgt: "self", k: "chainIgnore", dur: "static"}], "このスピリットの【連鎖】は、条件を無視して発揮する")]],
  "SD13-002": [[/その効果を発揮したスピリットのコアすべてを相手のトラッシュに置く/, EVT({ev: "destroyed_any", subj: "mine", f: {costMax: 3, color: "紫"}, how: "相手の効果で", srcKinds: ["spirit"]}, [{op: "selKiller", of: "ev"}, {op: "rmcore", tgt: "sel", until: 0, to: "trash", keepSoul: false}], "コスト3以下の自分の紫のスピリットが相手のスピリットの効果で破壊された時、その効果を発揮したスピリットのコアすべてを相手のトラッシュに置く")]],
  "SD13-005": [[/最もLvの高い相手のスピリット1体を疲労させる/, REP8B(/最もLvの高い/, [SEL1("op", "spirit", {lvTopOp: true}), TAP])]],
  "SD13-008": [[/色1色を指定する/, REP8B(/色1色を指定する/, [{op: "pickcolor", all6: true}])], [/指定した色のスピリットとして扱う/, REP8B(/指定した色のスピリットとして扱う/, [SEL1("me", "spirit", {}), {op: "flag", tgt: "sel", k: "colorAs", v: "$color", dur: "turn"}])]],
  "SD14-003": [[/白のマジックカードを使用できない/, REP8B(/白のマジックカード/, [{op: "battleRule", k: "handBanColor", colors: "白", kind: "magic", text: "相手は白のマジックカードを使用できない"}])]],
  "SD14-005": [[/ボイドからこのスピリットにコアが置かれるとき、その数を\+1個する/, ST([{op: "flag", tgt: "self", k: "corePlus", v: 1, dur: "static"}], "ボイドからこのスピリットにコアが置かれるとき、その数を+1個する")]],
  "SD14-006": [[/【神速】を持つ自分のスピリット2体に置く/, {steps: [{op: "sel", who: "me", type: "spirit", n: 2, upto: true, chooser: "me", f: {kw: "神速"}}, {op: "addcore", from: "void", n: 1, to: "sel"}]}]],
  "SD14-X01": [[/相手はスピリット2体でないとブロックできない/, EVT({ev: "attack", subj: "selfOrMine", f: {kw: "神速"}}, [{op: "selev"}, {op: "flag", tgt: "sel", k: "blockPair", v: 1, dur: "battle"}], "このスピリットか、【神速】を持つ自分のスピリットがアタックした時、相手はスピリット2体でないとブロックできない（ブロックされたらどちらか1体とバトル）")]],
  "SD15-004": [[/BPを比べずにブロックされなかったものとして扱う/, {steps: [{op: "flag", tgt: "self", k: "passThrough", v: {bpLtSelf: true}, dur: "battle"}]}]],
  "SD15-X01": [[/そのスピリットは手札に戻る/, REP8B(/そのスピリットは手札に戻る/, [{op: "evTrashToHand"}])],
    [/このスピリットの効果で相手のスピリットがBP0になった(?:とき|時)/, {steps: []}],
    [/このターンの間、相手のスピリット1体をBP-3000/, ab => ({steps: ab.steps.concat([{op: "if", c: {t: "self_lv", min: 2}, skip: 2}, {op: "if", c: {t: "sel_f", f: {bpMax: 0}}, skip: 1}, DESTROY])})]],
  "SD16-003": [[/自分の青のネクサスすべては、相手のスピリット\/ネクサス\/マジックの効果では破壊されない/, ST([{op: "flag", tgt: "rule", who: "me", k: "nexusNoDestroy", v: {opOnly: true, f: {color: "青"}}, dur: "static"}], "自分の青のネクサスすべては、相手のスピリット/ネクサス/マジックの効果では破壊されない")]],
  "SD16-004": [[/コスト3以下の相手のスピリットがアタックするとき/, ST([{op: "flag", tgt: "all", who: "op", k: "atkTax", v: 1, f: {costMax: 3}, dur: "static"}], "コスト3以下の相手のスピリットがアタックするとき、相手は、相手のリザーブのコア1個を相手のトラッシュに置かなければアタックできない")]],
  "SD16-008": [[/このネクサスを疲労させることで/, EVT({ev: "destroyed_any", subj: "mine", f: {orNexus: true, kindIs: "nexus", color: "青"}}, [{op: "may", what: "このネクサスを疲労させて、破壊された青のネクサスを疲労状態で残す"}, {op: "act", what: "tap", tgt: "self", cost: true}, {op: "ifdid"}, {op: "revive", tgt: "ev", tapped: true}], "自分のネクサスが破壊された時、このネクサスを疲労させることで、破壊された青のネクサス1つを疲労状態でフィールドに残す")],
    [/“【粉砕】『アタック時』相手のデッキを上から、このスピリットのLvと同じ枚数破棄する”を与える/, ST([{op: "flag", tgt: "all", who: "me", k: "grant", f: {fam: ["闘神"]}, kws: ["粉砕"], v: {kind: "trigger", trig: ["attack"], lv: null, line: "【粉砕】『アタック時』相手のデッキを上から、このスピリットのLvと同じ枚数破棄する", text: "【粉砕】", steps: [{op: "mill", n: "lv"}]}, dur: "static"}], "系統：「闘神」を持つ自分のスピリットすべてに“【粉砕】『アタック時』相手のデッキを上から、このスピリットのLvと同じ枚数破棄する”を与える")]],
  "SD17-008": [[/【激突】『アタック中』/, {kind: "static", period: "アタック中", steps: [{op: "flag", tgt: "self", k: "forceBlock", dur: "static"}], text: "【激突】相手のスピリットすべては、可能ならブロックする",
    extra: [{kind: "trigger", trig: ["attack"], period: null, text: "自分の緑シンボルがあるなら、自分のターンの最初のアタックのとき、このスピリットを回復させる", steps: [{op: "if", c: SYM("緑"), skip: 2, chain: "緑"}, {op: "if", c: {t: "first_atk"}, skip: 1}, UNTAP_SELF]}]}]],
  "SD17-X01": [[/(?:BPを比べ|BP比べで)相手のスピリットだけを破壊した(?:とき|時)、相手のライフのコア1個をリザーブに置く/, REP8B(/(?:BPを比べ|BP比べで)相手のスピリットだけを破壊した/, [{op: "delay", ev: "bp_win", tgt: "self", dur: "battle", steps: [{op: "life", n: 1, to: "reserve"}]}])]],
  // @@FIX8B-END
};
const FIX8C = {
  // @@FIX8C-BEGIN
  // ===== BS23（剣刃神話。担当C）
  "BS23-003": [[/自分のライフと同じ数にする/, {steps: [{op: "turnRule", r: {k: "costSet", who: "me", type: "spirit", f: {nameHas: "シャイニング・ドラゴン"}, v: "life"}, text: "このターン中、手札のカード名に「シャイニング・ドラゴン」と入っているスピリットカードのコストを自分のライフと同じ数にする"}]}]],
  "BS23-006": [[/この効果でスピリットを破壊した時/, {steps: [SEL1("op", "spirit", {bpMax: 3000}), DESTROY, {op: "if", c: {t: "and", a: {t: "did"}, b: {t: "step_attack", who: "op"}}, skip: 1}, UNTAP_SELF]}]],
  "BS23-008": [[/「合体時BP\+」を0として扱う/, ST([{op: "flag", tgt: "rule", who: "op", k: "noBraveBp", dur: "static"}], "相手の合体しているスピリットすべての「合体時BP+」を0として扱う")]],
  "BS23-014": [[/剣使」を持つスピリットカード1枚を召喚できる/, {steps: [{op: "tsel", f: {fam: ["剣使"]}, type: "spirit", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: false}, {op: "if", c: SYM("赤"), skip: 1}, {op: "draw", n: 1}]}]],
  "BS23-018": [[/裏向きでこのスピリットの下に置く/, EVT({ev: "bp_win", subj: "mine", f: {fam: ["無魔", "地竜"]}}, [{op: "under", tgt: "self", n: 1}], "系統：「無魔」/「地竜」を持つ自分のスピリットがBP比べで相手のスピリットだけを破壊した時、デッキの上から1枚を裏向きでこのスピリットの下に置く")],
    [/下のカード1枚を破棄することで/, {steps: [{op: "underDiscard", n: 1}, {op: "ifdid"}, SEL1("op", "spirit", {}), {op: "rmcore", tgt: "sel", n: 1, to: "void", keepSoul: false}]}]],
  "BS23-023": [[/ドローするかわりに/, {steps: [{op: "may", what: "ドローするかわりに、デッキの上から1枚をオープンする"}, {op: "undraw"}, {op: "ifdid"}, {op: "open", n: 1}, {op: "if", c: {t: "and", a: {t: "sel_kind", kind: "spirit"}, b: {t: "sel_f", f: {costIn: [8, 9]}}}, skip: 1}, {op: "addcore", from: "void", n: 1, to: "self"}, {op: "rest", to: "hand"}]}]],
  "BS23-024": [[/疲労させた時、ボイドからコア1個を自分のリザーブに置く/, EVT({ev: "tapped", subj: "op", byMe: true}, [{op: "addcore", from: "void", n: 1, to: "reserve"}], "自分の効果によって相手のスピリットを疲労させた時、ボイドからコア1個を自分のリザーブに置く")]],
  "BS23-031": [[/自分の合体しているスピリットの系統：「剣刃」を持つブレイヴすべては相手によって破壊されない/, ST([{op: "flag", tgt: "self", k: "braveNoKill", f: {fam: ["剣刃"]}, dur: "static"}], "自分の合体しているスピリットの系統：「剣刃」を持つブレイヴすべては相手によって破壊されない")],
    [/このスピリットのブレイヴすべての『アタック時』効果すべてを与える/, ST([{op: "flag", tgt: "self", k: "grantBraveAtk", f: {fam: ["武装"], costMin: 5}, dur: "static"}], "系統：「武装」を持つコスト5以上の自分の合体していないスピリットすべてに、このスピリットのブレイヴすべての『アタック時』効果すべてを与える")]],
  "BS23-032": [[/系統：「氷姫」を持つ自分のスピリット1体を疲労させることで/, {steps: [{op: "may", what: "系統：「氷姫」を持つ自分のスピリット1体を疲労させて、相手のスピリット1体の『自分のアタックステップ』効果を無効にする"}, SEL1("me", "spirit", {fam: ["氷姫"], state: "up"}), TAP, {op: "ifdid"}, SEL1("op", "spirit", {}), {op: "flag", tgt: "sel", k: "silencePeriod", period: "自分のアタックステップ", dur: "turn"}]}]],
  "BS23-035": [[/このステップの最初に可能ならば必ずアタックする/, {steps: [{op: "sel", who: "op", type: "spirit", n: 1, upto: true, chooser: "me", f: {}}, {op: "flag", tgt: "sel", k: "mustAttack", dur: "turn"}]}],
    [/このターンの最初のブロックのとき/, {steps: [{op: "if", c: {t: "blocks_eq", n: 1}, skip: 1}, UNTAP_SELF]}]],
  "BS23-036": [[/Lv1\/Lv2\/Lv3BPを、このスピリットのBPと同じとして扱う/, ST([{op: "flag", tgt: "self", k: "bpAsSrc", f: {nameHas: "近衛機", notName: "大近衛機ISS"}, dur: "static"}], "「大近衛機ISS」以外のカード名に「近衛機」と入っている自分のスピリットすべてのLv1/Lv2/Lv3BPを、このスピリットのBPと同じとして扱う")]],
  "BS23-038": [[/オープンして手元に置くことで/, {steps: [{op: "hsel", f: {brave: true, color: "黄"}, type: "spirit", n: 3, upto: true, reveal: true}, {op: "temoto", act: "put"}, {op: "count", what: "sel", per: 1}, {op: "draw", n: 1, mult: true}]}]],
  "BS23-039": [[/オープンする枚数を5枚にする/, {steps: [{op: "alt", c: {t: "count", who: "me", type: "spirit", f: {nameHas: "チャール"}, min: 1}, patch: {op: "open", n: 5}}, {op: "open", n: 3}, {op: "pick", f: {brave: true, fam: ["剣刃"]}, type: "spirit", n: 99, upto: true, to: "hand"}, {op: "rest", to: "trash"}]}]],
  "BS23-043": [[/“【聖命】このスピリットのアタックによって相手のライフを減らした時/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "grant", f: {brave: true, fam: ["剣刃"]}, orSelf: true, kws: ["聖命"], v: {kind: "event", trig: null, lv: null, granted: true, ev: {ev: "life_hit", subj: "self"}, line: "【聖命】このスピリットのアタックによって相手のライフを減らした時、ボイドからコア1個を自分のライフに置く", text: "【聖命】", steps: [{op: "addcore", from: "void", n: 1, to: "life", kw: "聖命"}]}, dur: "static"}]}],
    [/Lv1\/Lv3の相手のスピリットからブロックされない/, ST([{op: "flag", tgt: "all", who: "me", k: "unblockBy", f: {brave: true}, by: {lvIn: [1, 3]}, dur: "static"}], "自分のスピリット状態のブレイヴすべては、Lv1/Lv3の相手のスピリットからブロックされない")]],
  "BS23-044": [[/スピリット状態のブレイヴすべてをBP\+5000する/, ST([{op: "bpall", f: {brave: true}, d: 5000}], "自分のスピリット状態のブレイヴすべてをBP+5000する")],
    [/そのブレイヴの『アタック時』効果すべてを発揮させる/, EVT({ev: "attack", subj: "mine", f: {fam: ["剣刃"], brave: true}}, [{op: "selev"}, {op: "braveTrig", asSel: true, trig: "attack"}], "系統：「剣刃」を持つ自分のスピリット状態のブレイヴがアタックした時、そのブレイヴの『アタック時』効果すべてを発揮させる")]],
  "BS23-046": [[/そのコストを-1する/, ST([{op: "flag", tgt: "rule", who: "me", k: "costTax", type: "spirit", f: {names: ["海皇巨神デュランザム"]}, v: -1, dur: "static"}], "自分の手札にある[海皇巨神デュランザム]を召喚するとき、そのコストを-1する")]],
  "BS23-047": [[/相手のバースト1つの内容を見ることができる/, {steps: [{op: "may", what: "相手のバーストの内容を見る"}, {op: "burstReveal", who: "op", peek: true}]}],
    [/そのスピリットカードの軽減をすべて満たしたものとして扱う/, ST([{op: "flag", tgt: "self", k: "summonTapHelp", how: "redAll", f: {fam: ["異合"], costMin: 8}, dur: "static"}], "系統：「異合」を持つコスト8以上のスピリットカードを召喚するとき、このスピリットを破壊することで、そのスピリットカードの軽減をすべて満たしたものとして扱う")]],
  "BS23-048": [[/シンボル2つ以上の相手のスピリットをブロックした時/, {steps: [{op: "if", c: {t: "battle_foe_f", f: {symMin: 2}}, skip: 1}, {op: "bp", tgt: "self", d: 7000, dur: "turn"}, {op: "if", c: SYM("紫"), skip: 1}, {op: "draw", n: 1}]}]],
  "BS23-051": [[/コストを支払って召喚された時/, Object.assign(EVT({ev: "brave_summoned", subj: "anyF", f: {fam: ["剣刃"], brave: true}, paid: true}, [{op: "hsel", f: {}, type: "nexus", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "配置", free: true}], "系統：「剣刃」を持つブレイヴがコストを支払って召喚された時、自分の手札のネクサスカード1枚をコストを支払わずに配置できる"), {once: true})]],
  "BS23-052": [[/このスピリットのコスト以下の相手のスピリット1体を破壊できる/, {steps: [{op: "sel", who: "op", type: "spirit", n: 1, upto: true, chooser: "me", f: {costLeSelf: true}}, DESTROY, {op: "selSrc"}, {op: "braveKill"}]}]],
  "BS23-053": [[/コアが5個置かれているものとして扱う/, ST([{op: "flag", tgt: "all", who: "me", k: "coresAtLeast", v: 5, f: {names: ["戒めの天空の祠"]}, dur: "static"}], "自分の[戒めの天空の祠]すべては、コアが5個置かれているものとして扱う")]],
  "BS23-055": [[/自分のスピリットに直接合体するように召喚した時/, {steps: [{op: "if", c: {t: "brave_fused"}, skip: 2}, SEL1("op", "spirit", {bpMax: 6000}), DESTROY]}],
    [/自分のトラッシュにある\[炎月剣スカーレット・ムーン\]1枚を手札に戻す/, {steps: [{op: "draw", n: 1}, {op: "tsel", f: {names: ["炎月剣スカーレット・ムーン"], brave: true}, type: "spirit", n: 1, upto: true}, BOUNCE]}]],
  "BS23-056": [[/合体条件・ブレイヴ数を無視して1枚だけ追加で合体できる/, ST([{op: "flag", tgt: "self", k: "fuseOverride", names: ["太陽剣カーディナル・サン"], dur: "static"}], "このカードは、[太陽剣カーディナル・サン]と合体している自分の合体しているスピリットに、合体条件・ブレイヴ数を無視して1枚だけ追加で合体できる")],
    [/このスピリットに\[太陽剣カーディナル・サン\]が合体しているとき、さらに/, {steps: [SEL1("op", "spirit", {bpMax: 5000}), DESTROY, {op: "if", c: {t: "self_brave_named", names: ["太陽剣カーディナル・サン"]}, skip: 2}, SEL1("op", "spirit", {fused: true}), {op: "braveKill"}]}]],
  "BS23-058": [[/トラッシュにあるこのブレイヴカードは、一切の効果を受けない/, ST([{op: "flag", tgt: "self", k: "trashImmune", dur: "static"}], "トラッシュにあるこのブレイヴカードは、一切の効果を受けない")],
    [/「ダークネス」と入っているスピリットカードが出るまでオープンする/, {steps: [{op: "open", n: 6, until: {type: "spirit", f: {nameHas: "ダークネス"}}}, {op: "pick", f: {nameHas: "ダークネス"}, type: "spirit", n: 1, upto: true, to: "hand"}, {op: "rest", to: "trash"}]}]],
  "BS23-059": [[/このスピリットのコアを好きなだけ自分のトラッシュに置く/, {steps: [{op: "num", from: "self", max: 99}, {op: "rmcore", tgt: "self", n: "num", to: "trash"}, {op: "count", what: "num", per: 1}, {op: "bp", tgt: "self", d: 3000, dur: "turn", mult: true}, {op: "if", c: SYM("青"), skip: 2}, SEL1("op", "spirit", {costMax: 2}), DESTROY]}]],
  "BS23-061": [[/相手のマジックの効果を受けない/, {steps: [{op: "turnRule", r: {k: "armor", tgt: "all", who: "me", f: {fam: ["武装"]}, v: "赤紫緑白黄青", kinds: ["magic"]}, text: "系統：「武装」を持つ自分のスピリットすべては相手のマジックの効果を受けない"}]}]],
  "BS23-062": [[/このスピリットが系統：「剣使」を持つとき/, {steps: [{op: "alt", c: {t: "self_f", f: {fam: ["剣使"]}}, patch: {op: "sel", fRep: {bpMin: 10000}}}, SEL1("op", "spirit", {bpMax: 5000}), BOUNCE]}]],
  "BS23-064": [[/このスピリットが\[大天使アヴリエル\]のとき/, {steps: [SEL1("op", "spirit", {}), {op: "bp", tgt: "sel", d: -5000, dur: "turn"}, {op: "if", c: {t: "self_f", f: {names: ["大天使アヴリエル"]}}, skip: 2}, {op: "flag", tgt: "self", k: "sym", v: "黄", dur: "turn"}, {op: "flag", tgt: "self", k: "unblockBy", by: {lvIn: [1, 2]}, dur: "turn"}]}]],
  "BS23-065": [[/相手のバースト1つの内容を見て、マジックカードのとき/, {steps: [{op: "burstReveal", who: "op", kind: "magic", hit: "trash", miss: "keep"}, {op: "ifdid"}, {op: "turnRule", r: {k: "silence", who: "op", type: "spirit", battle: true}, text: "このバトル中、相手のスピリットの効果は発揮されない"}, {op: "turnRule", r: {k: "silence", who: "op", type: "nexus", battle: true}, text: "このバトル中、相手のネクサスの効果は発揮されない"}]}]],
  "BS23-066": [[/相手のライフのコア1個につき/, {steps: [{op: "count", what: "per", cnt: {k: "corezone", who: "op", zone: "life"}, per: 1}, {op: "sel", who: "op", type: "spirit", n: 1, nMult: true, upto: false, chooser: "me", f: {costMax: 3}}, DESTROY]}]],
  "BS23-067": [[/コスト8以上の赤のスピリットカードすべてを手札に戻す/, {steps: [{op: "tsel", f: {costMin: 8, color: "赤"}, type: "spirit", n: 99, upto: false}, BOUNCE]}]],
  "BS23-068": [[/アルデウス」と入っているスピリットカード1枚を指定する/, {steps: [{op: "tsel", f: {nameHas: "アルデウス"}, type: "spirit", n: 1, upto: true}, BOUNCE]}]],
  "BS23-069": [[/このネクサスを疲労させることで/, EVT({ev: "destroyed_any", subj: "mine", f: {kw: "神速"}, how: "相手によって"}, [{op: "may", what: "このネクサスを疲労させて、破壊されたスピリットを手札に戻し、相手のスピリット1体を疲労させる"}, {op: "act", what: "tap", tgt: "self", cost: true}, {op: "ifdid"}, {op: "selev"}, BOUNCE, SEL1("op", "spirit", {}), TAP], "【神速】を持つ自分のスピリットが相手によって破壊された時、このネクサスを疲労させることで、破壊されたスピリット1体を手札に戻し、相手のスピリット1体を疲労させる")]],
  "BS23-070": [[/【強化】を持たないスピリットすべては回復できない/, ST([{op: "flag", tgt: "all", who: "any", k: "noUntapFx", f: {kwNot: "強化"}, dur: "static"}], "【強化】を持たないスピリットすべては回復できない")]],
  "BS23-071": [[/トラッシュに置かれた時、2枚ドローする/, EVT({ev: "destroyed_any", subj: "mine", f: {fam: ["天霊"], costMin: 5}, how: "相手によって"}, [{op: "draw", n: 2}], "系統：「天霊」を持つコスト5以上の自分のスピリットが相手によって破壊され、自分のトラッシュに置かれた時、2枚ドローする")]],
  "BS23-072": [[/配置時を含め、このネクサスの効果以外でコアを置けない/, ST([{op: "flag", tgt: "self", k: "onlyOwnCore", dur: "static"}], "このカードには配置時を含め、このネクサスの効果以外でコアを置けない")],
    [/コストを支払って召喚された時、ボイドからコア1個をこのネクサスに置く/, EVT({ev: "brave_summoned", subj: "mine", f: {fam: ["剣刃"], brave: true}, paid: true}, [{op: "addcore", from: "void", n: 1, to: "self"}], "系統：「剣刃」を持つ自分のブレイヴがコストを支払って召喚された時、ボイドからコア1個をこのネクサスに置く")],
    [/このネクサスのコアが5個以上なら/, {kind: "activated", act: ["メイン"], steps: [{op: "if", c: {t: "self_cores_ge", n: 5}, skip: 3}, {op: "hsel", f: {fam: ["異合"]}, type: "spirit", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true}]}]],
  "BS23-073": [[/剣使」\/「地竜」を持つスピリットカード2枚までを手札に戻す/, {steps: [{op: "tsel", f: {fam: ["剣使", "地竜"]}, type: "spirit", n: 2, upto: true}, BOUNCE, {op: "if", c: SYM("緑"), skip: 2}, {op: "sel", who: "op", type: "spirit", n: 2, upto: false, chooser: "op", f: {state: "up"}}, TAP]}]],
  "BS23-074": [[/【抜刀】を持つスピリットカード\/系統：「剣刃」を持つブレイヴカードすべてを手札に加える/, {steps: [{op: "count", what: "field", who: "me", type: "spirit", f: {kw: "抜刀"}, per: 1}, {op: "open", n: 3, plusMult: true}, {op: "pick", f: {anyOf: [{kw: "抜刀"}, {brave: true, fam: ["剣刃"]}]}, type: "spirit", n: 99, upto: true, to: "hand"}, {op: "rest", to: "trash"}]}]],
  "BS23-075": [[/自分の合体しているスピリットのブレイヴ1つ\/スピリット状態のブレイヴ1体を破壊し/, {steps: [{op: "sel", who: "me", type: "spirit", n: 1, upto: false, chooser: "me", f: {anyOf: [{brave: true}, {fused: true}]}}, {op: "braveKill", orSpirit: true}, {op: "ifdid"}, {op: "sel", who: "op", type: "spirit", n: 2, upto: false, chooser: "op", f: {state: "tapped", costLeBk: true}}, DESTROY, {op: "if", c: {t: "count", who: "me", type: "spirit", f: {fam: ["剣使"]}, min: 1}, skip: 1}, {op: "magicback"}]}]],
  "BS23-076": [[/相手の緑のスピリットがいるとき、この効果で相手のリザーブに置かれるコアすべてはボイドに置かれる/, {steps: [SEL1("op", "spirit", {}), {op: "alt", c: {t: "count", who: "op", type: "spirit", f: {color: "緑"}, min: 1}, patch: {op: "rmcore", to: "void"}}, {op: "rmcore", tgt: "sel", n: 1, to: "reserve", keepSoul: false}, {op: "if", c: SYM("白"), skip: 2}, SEL1("me", "spirit", {color: "白"}), {op: "addcore", from: "void", n: 1, to: "sel"}]}]],
  "BS23-077": [[/このバトル中、系統：「剣使」を持つ自分のスピリット1体に/, {steps: [SEL1("op", "spirit", {}), TAP, SEL1("me", "spirit", {fam: ["剣使"]}), {op: "flag", tgt: "sel", k: "grant", dur: "battle", v: {kind: "trigger", trig: ["attack", "block"], lv: null, granted: true, line: "『アタック/ブロック時』このバトル中、このスピリットがBP比べで相手のスピリットだけを破壊した時、相手のライフのコア1個をリザーブに置く", text: "『アタック/ブロック時』このバトル中、BP比べで相手のスピリットだけを破壊した時、相手のライフのコア1個をリザーブに置く", steps: [{op: "turnTrig", ev: {ev: "bp_win", subj: "self"}, text: "BP比べで相手のスピリットだけを破壊した時、相手のライフのコア1個をリザーブに置く", steps: [{op: "life", n: 1, to: "reserve"}]}]}}]}]],
  "BS23-079": [[/指定したスピリットはこのターン中、相手のスピリットの効果を受けない/, {steps: [SEL1("me", "spirit", {}), {op: "flag", tgt: "sel", k: "armor", v: "赤紫緑白黄青", kinds: ["spirit"], dur: "turn"}, {op: "if", c: {t: "sel_f", f: {fam: ["剣使"]}}, skip: 1}, {op: "flag", tgt: "sel", k: "blockTapped", dur: "turn"}]}]],
  "BS23-082": [[/系統：「剣刃」を持つスピリット状態のブレイヴすべてを回復させる。または/, {steps: [{op: "choice", q: "どちらにする？", a: "系統：「剣刃」を持つスピリット状態のブレイヴすべてを回復させる", b: "系統：「剣刃」を持つブレイヴと合体している自分のスピリット1体を回復させる", skipA: 3}, {op: "sel", who: "me", type: "spirit", all: true, chooser: "me", f: {brave: true, fam: ["剣刃"]}}, UNTAP_SEL, {op: "jump", n: 2}, SEL1("me", "spirit", {fused: true, braveFam: ["剣刃"]}), UNTAP_SEL]}]],
  "BS23-083": [[/相手のバースト1つの内容を見て、相手のデッキを上から/, {steps: [{op: "burstReveal", who: "op", peek: true}, {op: "ifdid"}, {op: "mill", n: "revCost"}, {op: "if", c: {t: "count", who: "me", type: "spirit", f: {fam: ["剣使"]}, min: 1}, skip: 1}, {op: "mill", n: 5}]}]],
  "BS23-X01": [[/このスピリットカードは【強化】を持つものとして扱う/, ST([{op: "flag", tgt: "self", k: "kwAs", kws: ["強化"], dur: "static"}], "このスピリットカードは【強化】を持つものとして扱う")],
    [/系統：「剣使」を持つ自分のスピリットすべては、ブレイヴ2つまでと合体できる/, ST([{op: "flag", tgt: "all", who: "me", k: "brave2", f: {fam: ["剣使"]}, dur: "static"}], "系統：「剣使」を持つ自分のスピリットすべては、ブレイヴ2つまでと合体できる")],
    [/このスピリットのシンボル1つにつき、BP5000以下の相手のスピリット1体を破壊する/, {steps: [{op: "count", what: "selfsym", per: 1}, {op: "sel", who: "op", type: "spirit", n: 1, nMult: true, upto: false, chooser: "me", f: {bpMax: 5000}}, DESTROY]}],
    [/自分の「BP破壊効果」の上限を\+1000する/, ST([{op: "flag", tgt: "rule", who: "me", k: "killBpPlus", v: 1000, dur: "static"}], "自分の赤のスピリットすべてに“【強化】自分の「BP破壊効果」の上限を+1000する”を与える")]],
  "BS23-X02": [[/この効果でコアが0個になったスピリット1体につき/, {steps: [SEL1("op", "spirit", {}), {op: "rmcore", tgt: "sel", n: 3, to: "reserve", keepSoul: false}, {op: "count", what: "selGone", per: 1}, {op: "addcore", from: "void", n: 1, to: "reserve", mult: true}]}]],
  "BS23-X03": [[/手元に置いてある、コスト8\/9のスピリットカードを/, {steps: [{op: "hsel", f: {costIn: [8, 9]}, type: "spirit", n: 99, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true, noTrig: true}, {op: "if", c: SYM("赤"), skip: 2}, SEL1("op", "spirit", {bpMax: 10000}), DESTROY, {op: "if", c: SYM("白"), skip: 3}, {op: "count", what: "field", who: "me", type: "spirit", f: {costIn: [8, 9]}, per: 1}, {op: "sel", who: "op", type: "spirit", n: 1, nMult: true, upto: false, chooser: "me", f: {}}, BOUNCE]}]],
  "BS23-X08": [[/相手のスピリットのコア1個を相手のリザーブに置き、1枚ドローする/, {steps: [SEL1("op", "spirit", {}), {op: "rmcore", tgt: "sel", n: 1, to: "reserve", keepSoul: false}, {op: "draw", n: 1}]}],
    [/このスピリットの色を無いものとして扱う/, {steps: [{op: "flag", tgt: "self", k: "colorNone", dur: "turn"}]}]],
  "BS23-027": [[/【連鎖】の白が発揮した時/, EVT({ev: "chain", subj: "mine", f: {battle: "アタック"}, chainColor: "白"}, [SEL1("op", "spirit", {}), TAP], "アタックしている自分のスピリットの【連鎖】の白が発揮した時、相手のスピリット1体を疲労させる")],
    [/【連鎖】の緑が発揮した時/, EVT({ev: "chain", subj: "mine", f: {battle: "アタック"}, chainColor: "緑"}, [SEL1("op", "spirit", {fused: false}), BOUNCE], "アタックしている自分のスピリットの【連鎖】の緑が発揮した時、相手の合体していないスピリット1体を手札に戻す")]],
  "BS23-033": [[/【連鎖】でドローした時/, EVT({ev: "drew", subj: "me", chain: true}, [{op: "draw", n: 1}], "自分が【連鎖】でドローした時、1枚ドローする")]],
  "BS23-042": [[/バトル終了時に破壊する/, EVT({ev: "blocked", subj: "mine", f: {cost: 2}}, [SEL1("op", "spirit", {lv: 1, blockingAtk: {cost: 2}}), {op: "delay", ev: "battle_end", tgt: "sel", dur: "battle", steps: [DESTROY], text: "バトル終了時、そのスピリットを破壊する"}], "コスト2の自分のスピリットがLv1の相手のスピリットにブロックされた時、バトル終了時にそのブロックしたスピリットを破壊する")]],
  "BS23-013": [[/このスピリットのブレイヴ1つを破壊することで/, ST([{op: "flag", tgt: "self", k: "summonTapHelp", how: "braveDestroy", f: {nameHas: "アルデウス"}, dur: "static"}], "カード名に「アルデウス」と入っているスピリットカードを召喚するとき、このスピリットのブレイヴ1つを破壊することで、破壊したブレイヴのコストだけ召喚コストを支払ったものとして扱う")]],
  "BS23-X05": [[/コストを支払わずに召喚する。ただし/, ST([{op: "flag", tgt: "self", k: "summonTapHelp", how: "free", noTrig: true, f: {brave: true}, dur: "static"}], "手札のブレイヴカードを召喚するとき、自分のリザーブのコア1個を自分のトラッシュに置くことで、コストを支払わずに召喚する（『召喚時』効果は発揮されない）")]],
  "BS23-084": [[/疲労させたネクサス1つにつき、1コストを支払ったものとして扱う/, {steps: [{op: "turnRule", r: {k: "summonNexusHelp", who: "me"}, text: "このターン中、スピリット/ブレイヴを召喚するとき、自分のネクサスを好きなだけ疲労させることで、疲労させたネクサス1つにつき1コストを支払ったものとして扱う"}]}]],
  "BS23-019": [[/自分の分身スピリット1体につき、系統：「爪鳥」/, ST([{op: "bpall", f: {fam: ["爪鳥"]}, d: 1000, perF: {fam: ["分身"]}}], "自分の分身スピリット1体につき、系統：「爪鳥」を持つ自分のスピリットすべてをBP+1000する")],
    [/自分の分身スピリットが出た時/, Object.assign(EVT({ev: "bunshin", subj: "mine", f: {}}, [{op: "selev"}, {op: "addcore", from: "void", n: 1, to: "sel"}], "自分の分身スピリットが出た時、ボイドからコア1個をそのスピリットに置く"), {once: true})]],
  "BS23-022": [[/【分身：1】/, {kw: "分身", steps: [{op: "may", what: "デッキの上から1枚を裏向きで置き、リザーブのコア1個以上を置いて分身スピリットにする"}, {op: "bunshin", n: 1}]}],
    [/自分のスピリット1体の【分身】を発揮させる/, EVT({ev: "brave_summoned", subj: "mine", f: {fam: ["剣刃"], brave: true}}, [SEL1("me", "spirit", {kw: "分身"}), {op: "runkw", of: "sel", kw: "分身"}], "系統：「剣刃」を持つ自分のブレイヴが召喚された時、自分のスピリット1体の【分身】を発揮させる")]],
  "BS23-025": [[/【分身：1】/, {kw: "分身", steps: [{op: "may", what: "デッキの上から1枚を裏向きで置き、リザーブのコア1個以上を置いて分身スピリットにする"}, {op: "bunshin", n: 1}]}]],
  "SJ13-25": [[/【分身：1】/, {kw: "分身", steps: [{op: "may", what: "デッキの上から1枚を裏向きで置き、リザーブのコア1個以上を置いて分身スピリットにする"}, {op: "bunshin", n: 1}]}]],  // 5期 SJ13-25（BS23-025 と同じ文）
  "BS23-026": [[/『召喚時』自分のスピリット1体の【分身】を発揮させる|^\[Lv1-3\]『召喚時』/, {steps: [SEL1("me", "spirit", {kw: "分身"}), {op: "runkw", of: "sel", kw: "分身"}]}],
    [/自分の分身スピリット1体につき、このスピリットをBP\+3000/, {steps: [{op: "count", what: "field", who: "me", type: "spirit", f: {fam: ["分身"]}, per: 1}, {op: "bp", tgt: "self", d: 3000, dur: "turn", mult: true}]}]],
  "BS23-060": [[/このスピリットが持つ【分身】を発揮させる/, {steps: [{op: "selSrc"}, {op: "runkw", of: "sel", kw: "分身"}]}]],
  // @@FIX8C-END
};
for (const T of [FIX8A, FIX8B, FIX8C]) for (const [k, v] of Object.entries(T)) FIX[k] = (FIX[k] || []).concat(v);

// 担当B（BS22・P13・SD10〜17）の読み替えで使う道具（関数なので上の表から呼べる。部品の組み合わせを短く書くだけで、カード専用の処理ではない）
function REP8B(re, steps) {  // 読めない文（note/ask）を steps に置き換える。直前の if が飛ばす数も、増えた分だけ延ばす
  return ab => { const i = (ab.steps || []).findIndex(t => (t.op === "note" || t.op === "ask") && re.test(t.text || t.q || "")); if (i < 0) return {};
    const ss = ab.steps.slice(); ss.splice(i, 1, ...steps);
    for (let j = 0; j < i; j++) if (ss[j].op === "if" && j + ss[j].skip >= i) ss[j] = Object.assign({}, ss[j], {skip: ss[j].skip + steps.length - 1});
    return {steps: ss}; };
}
function BRAVEGO8B(re) {  // 「この効果で合体しているスピリットを破壊／手札に戻すとき、ブレイヴはフィールドに残せない」：その act の前後に braveGoes を挟み、文を消す
  return ab => { const ss = []; for (const t of ab.steps || []) { if ((t.op === "note" || t.op === "ask") && re.test(t.text || t.q || "")) continue;
    if (t.op === "act" && ["destroy", "bounce", "deck_bottom"].includes(t.what) && t.tgt === "sel") { ss.push({op: "braveGoes"}, t, {op: "braveGoes", off: true}); } else ss.push(t); }
    return {steps: ss}; };
}

// 2期のキーワード能力（どのカードでも同じ書き方）：行に当たる正規表現 → 能力を作る関数（2026-12-09）
const OLD_KW = [
  // 【暴風：N】ブロックされた時、相手は自分の回復状態のスピリットを N 体選んで疲労させる
  [/^(?:\[Lv[^\]]*\])?【暴風[:：](\d+)】『アタック時』このスピリットがブロックされたとき、相手は、相手のスピリット(?:を指定された体数|\d+体を)疲労させる。?$/, m => ({kind: "event", trig: null, ev: {ev: "blocked", subj: "self"},
    text: `【暴風：${m[1]}】ブロックされた時、相手は相手の回復状態のスピリット${m[1]}体を疲労させる`,
    steps: [{op: "sel", who: "op", type: "spirit", n: +m[1], upto: false, chooser: "op", f: {state: "up"}, nPlus: "bofuPlus", chooserMe: "bofuChooseMe"}, {op: "act", what: "tap", tgt: "sel"}, {op: "mark", tgt: "sel", k: "bofuTapped"},
      {op: "if", c: {t: "rule", k: "bofuCore"}, skip: 3}, {op: "count", what: "sel", per: 1}, SEL1("me"), {op: "addcore", from: "void", n: 1, to: "sel", mult: true}]})],  // 決まり bofuPlus／bofuChooseMe／bofuCore（2期 ゲラン准将・ワールウィンド・ミストラルコア）
  // 【強襲：N】アタック時、ターンに N 回まで、自分の回復状態のネクサス1つを疲労させて回復できる
  [/^(?:\[Lv[^\]]*\])?【強襲[:：](\d+)】『アタック時』(?:このスピリットは、ターン中?に(?:\d+回|指定された回数)まで、自分のネクサス1つを疲労させることで回復できる|自分のネクサス1つを疲労させることで、ターン中に指定された回数まで、このスピリットは回復できる)。?$/, m => ({kind: "trigger", trig: ["attack"], kw: "強襲",
    text: `【強襲：${m[1]}】自分のネクサス1つを疲労させて回復できる（ターンに${m[1]}回まで）`,
    steps: [{op: "if", c: {t: "uses_lt", key: "強襲", n: +m[1]}, skip: 5}, {op: "sel", who: "me", type: "nexus", n: 1, upto: true, chooser: "me", f: {state: "up"}, sub: "強襲"}, {op: "act", what: "tap", tgt: "sel"}, {op: "ifdid"},
      {op: "act", what: "untap", tgt: "self"}, {op: "useMark", key: "強襲"}]})],
  // 【転召】の対象になったとき、疲労させれば【転召】させずに召喚できる＝1期の「コアを置いたものとして扱う」と同じ（tenshouTap）
  [/^(?:\[Lv[^\]]*\])?(?:『自分のメインステップ』)?このスピリットが【転召】の対象になったとき、このスピリットを疲労させることで、【転召】させずに召喚できる。?$/, () => ({kind: "static", text: "【転召】の対象になったとき、疲労させれば【転召】させずに召喚できる", steps: [{op: "flag", tgt: "self", k: "tenshouTap", dur: "static"}]})],
  // 竜騎：ターンに1回、手札の【転召】を持つスピリットを【転召】させずに召喚（召喚時は出ない）。メインステップの起動効果として扱う
  [/^(?:\[Lv[^\]]*\])?『自分のメインステップ』ターンに1回、自分の手札にある【転召】を持つスピリットカード1枚を【転召】させずに召喚できる。ただし、『召喚時』効果は発揮されない。?$/, () => ({kind: "activated", act: ["メイン"], once: true, trig: null, period: null,
    text: "ターンに1回、手札の【転召】を持つスピリットを【転召】させずに召喚できる（『召喚時』は発揮されない）",
    steps: [{op: "hsel", f: {kw: "転召"}, type: "spirit", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: false, skipKw: "転召", noTrig: true}]})],
  // 【不死：コストA/B】『お互いのアタックステップ』トラッシュのこのカードは、自分のコストA/Bのスピリットが破壊されたとき召喚できる（コストは払う）
  [/^(?:\[Lv[^\]]*\])?【不死[:：](?:コスト)?([^】]+)】『お互いのアタックステップ』トラッシュにあるこの(?:スピリット|ブレイヴ)カードは、(?:自分のコスト[\d\/]+の|コスト[\d\/]+の自分の|系統：「[^」]+」を持つ自分の)スピリットが破壊されたとき召喚できる。?$/, m => ({kind: "event", zone: "trash", kw: "不死", period: "お互いのアタックステップ", lv: null,
    ev: {ev: "destroyed_any", subj: "mine", f: /^[\d\/]+$/.test(m[1]) ? {costIn: m[1].split("/").map(Number)} : {fam: m[1].split("/")}}, text: /^[\d\/]+$/.test(m[1]) ? `【不死：コスト${m[1]}】自分のコスト${m[1]}のスピリットが破壊されたとき、トラッシュのこのカードを召喚できる` : `【不死：${m[1]}】系統：「${m[1]}」を持つ自分のスピリットが破壊されたとき、トラッシュのこのカードを召喚できる`,  // 4期：「コストNの自分のスピリット」・【不死：系統】（2026-12-12）
    steps: [{op: "may", what: "トラッシュのこのカードを召喚する（【不死】）"}, {op: "selSrc"}, {op: "summon", tgt: "sel", how: "召喚", free: false, via: "fushi"}]})],
  // 【氷壁：色】『相手のターン』相手がその色のマジックの効果を使用したとき、このスピリットを疲労させることで、その効果を無効にする
  [/^(?:\[Lv[^\]]*\])?【氷壁[:：]([赤紫緑白黄青\/]+)】『相手のターン』相手が[赤紫緑白黄青\/]+のマジックの効果を使用したとき、このスピリットを疲労させることで[、▷]その(?:効果|使用)を無効にする。?$/, m => ({kind: "static", kw: "氷壁", period: "相手のターン",
    text: `【氷壁：${m[1]}】相手の${m[1]}のマジックの効果を、このスピリットを疲労させて無効にする`,
    steps: [{op: "flag", tgt: "rule", who: "me", k: "magicNegate", colors: m[1].replace(/\//g, ""), pay: "tapSelf", dur: "static"}]})],
];
// 年の無い Xレア・EX・KA12（2026-12-19 期に入れた）の直し。行の切れ目の無い文に改行を入れる
const NL = [/。(?=\[Lv)/g, "。\n"];
const FIXXEX = {
  "X002": [NL], "X004": [NL], "X010": [NL], "X021": [NL],
  "X007": [NL, [/お互い、このスピリット上に置いてあるコアは取り除くことはできない/, "お互い、このスピリットのコアは取り除くことができない"], [/。《合体時》/, "。\n《合体時》"]],
  "EX014": [NL],
};
// 年の無い Xレア・EX・KA12：読めない文を部品で書く（2026-12-19）
const BRV_C = cs => ({t: "self_brave_f", f: {colorIn: cs}});
const FIXXEX2 = {
  "X002": [[/カード名に「ジーク」と入ったスピリットカード1枚を、コストを支払わず、【転召】させずに召喚できる/, {steps: [{op: "hsel", f: {nameHas: "ジーク"}, type: "spirit", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true, skipKw: "転召"}]}]],
  "X007": [[/お互い、このスピリットに置いてあるコアは取り除くことはできない/, ST([{op: "flag", tgt: "self", k: "coreLock", dur: "static"}], "お互い、このスピリットのコアは取り除くことができない")],
    [/コアを好きなだけこのスピリットに置ける。この効果でコア1個以上を置かれるたび/, {kind: "activated", act: ["フラッシュ"], kw: "超覚醒", text: "【超覚醒】自分のスピリットのコアを好きなだけこのスピリットに置く。置いたら、このスピリットを回復させる", steps: CHOKAKU}]],
  "X008": [[/緑\/白\/黄のブレイヴとの合体時、相手のスピリットがアタックした時/, {kind: "event", trig: null, ev: {ev: "attack", subj: "op"}, steps: [{op: "if", c: BRV_C(["緑", "白", "黄"]), skip: 1}, {op: "act", what: "untap", tgt: "self"}]}],
    [/赤\/紫\/青のブレイヴとの合体時、BP10000以下/, {steps: [{op: "if", c: BRV_C(["赤", "紫", "青"]), skip: 2}, SEL1("op", "spirit", {bpMax: 10000}), {op: "act", what: "destroy", tgt: "sel"}]}]],
  "X009": [[/BP4000以下のお互いのスピリットすべてを破壊する。または、お互いのネクサスすべてを破壊する/, ALT("BP4000以下のスピリットすべてを破壊する", "ネクサスすべてを破壊する", [{op: "sel", who: "any", type: "spirit", all: true, f: {bpMax: 4000}}, {op: "act", what: "destroy", tgt: "sel"}], [{op: "sel", who: "any", type: "nexus", all: true, f: {}}, {op: "act", what: "destroy", tgt: "sel"}])]],
  "X010": [[/\[皇帝アンプルール\]で【転召】したとき/, {steps: [{op: "if", c: {t: "tenshou_from", f: {names: ["皇帝アンプルール"]}}, skip: 2}, {op: "hsel", alsoTrash: true, f: {nameHas: "ペンタン"}, type: "spirit", n: 99, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true, noTrig: true}]}]],
  "X011": [[/系統：「神星」\/「光導」を持つスピリットカードを好きなだけ、コストを支払わず、【転召】させずに召喚する/, {steps: [{op: "open", n: 12}, {op: "pick", f: {fam: ["神星", "光導"]}, type: "spirit", n: 99, upto: true, to: "sel"}, {op: "summon", tgt: "sel", how: "召喚", free: true, skipKw: "転召", noTrig: true}, {op: "rest", to: "trash"}]}]],
  "X019": [[/このスピリットは赤\/紫のスピリットとしても扱う/, ST([{op: "flag", tgt: "self", k: "colorAs", v: "赤紫", dur: "static"}, {op: "flag", tgt: "self", k: "symColorAs", v: "赤紫", dur: "static"}])],
    [/このスピリットと自分の\[星文学者リリア\]すべては、相手によって破壊されたとき手札に戻る/, ST([{op: "flag", tgt: "all", who: "me", k: "dieToHand", f: {nameIn: ["交渉人ミクス", "星文学者リリア"]}, byOp: true, dur: "static"}])]],
  "X020": [[/このスピリットは緑\/白のスピリットとしても扱う/, ST([{op: "flag", tgt: "self", k: "colorAs", v: "緑白", dur: "static"}, {op: "flag", tgt: "self", k: "symColorAs", v: "緑白", dur: "static"}])],
    [/相手のライフが減ったとき、自分の手札の系統：「光導」を持つスピリットカード1枚をコストを支払わずに召喚できる/, {kind: "event", trig: null, ev: {ev: "life_lost", subj: "op"}, steps: [{op: "hsel", f: {fam: ["光導"]}, type: "spirit", n: 1, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true}]}]],
  "X021": [[/その中のカード名に「ロード・ドラゴン」と入っているスピリットカードを好きなだけ、コストを支払わずに召喚する/, {steps: [{op: "open", n: 5}, {op: "pick", f: {nameHas: "ロード・ドラゴン"}, type: "spirit", n: 99, upto: true, to: "sel"}, {op: "summon", tgt: "sel", how: "召喚", free: true}, {op: "rest", to: "trash"}]}]],
  "EX004": [[/そのスピリットと同じ系統を持つ相手のスピリット1体を破壊する/, {steps: [{op: "delay", ev: "bp_win", tgt: "self", dur: "battle", steps: [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {killFam: true}}, {op: "act", what: "destroy", tgt: "sel"}]}]}]],
  "EX006": [[/相手のコスト4以下のスピリット1体を指定し、そのスピリットにアタックできる/, {steps: [{op: "sel", who: "op", type: "spirit", n: 1, upto: true, chooser: "me", f: {costMax: 4}}, {op: "designate"}]}]],
  "EX007": [[/このスピリットのコスト以下の相手のスピリット1体を手札に戻す/, {steps: [SEL1("op", "spirit", {costLeSelf: true}), {op: "act", what: "bounce", tgt: "sel"}]}]],
  "EX008": [[/相手のスピリットが回復したとき、このスピリットを回復させる/, {kind: "event", trig: null, ev: {ev: "untapped", subj: "op"}, steps: [{op: "act", what: "untap", tgt: "self"}]}]],
  "EX009": [[/自分の手札1枚か、オープンしたマジックカード1枚を破棄することで/, {text: "自分の手札1枚を破棄することで、このスピリットは回復状態で自分のフィールドに戻る（「オープンしたマジックカード1枚」は扱わない）", steps: [{op: "may", what: "手札1枚を破棄して、このスピリットを回復状態でフィールドに戻す"}, {op: "hsel", f: {}, type: null, n: 1, upto: false}, {op: "act", what: "discard", tgt: "sel", pre: true}, {op: "ifdid"}, {op: "revive"}]}]],
  "EX011": [[/このスピリットは、相手の白スピリット\/ネクサス\/マジックの効果を受けない/, {kind: "static", steps: [{op: "flag", tgt: "self", k: "armor", v: "白", dur: "static"}]}]],
  "EX013": [[/相手のスピリット1体の上のコアを、1個だけになるように相手のトラッシュに置く|相手のスピリット1体のコアを、1個だけになるように相手のトラッシュに置く/, {steps: [SEL1("op"), {op: "rmcore", tgt: "sel", until: 1, to: "trash", keepSoul: false}]}]],
  "EX021": [[/自分はデッキから1枚ドローし、コスト4以下の相手のスピリット1体を指定する/, {steps: [{op: "draw", n: 1}, SEL1("op", "spirit", {costMax: 4}), {op: "rmcore", tgt: "sel", n: 1, to: "reserve", keepSoul: false}]}]],
  "EX024": [[/相手によって破壊されたなら、相手のスピリット1体を破壊し、このスピリットは手札に戻る/, {steps: [{op: "if", c: {t: "died_byop"}, skip: 3}, SEL1("op"), {op: "act", what: "destroy", tgt: "sel"}, {op: "selfback"}]}]],
  "EX026": [[/自分のネクサスがある間、このスピリットをBP\+5000する/, {kind: "static", steps: [{op: "if", c: {t: "count", who: "me", type: "nexus", f: {}, min: 1}, skip: 1}, {op: "bp", tgt: "self", d: 5000, dur: "static"}]}]],
  "X016": [[/の自分のバーストは、\[相手による自分のスピリット破壊後\]にも発動できる/, ST([{op: "flag", tgt: "rule", who: "me", k: "burstAlias", from: "summon_trig_done", to: "destroyed_any", dur: "static"}], "バースト条件が[相手の『このスピリットかブレイヴの召喚時』発揮後]の自分のバーストは、[相手による自分のスピリット破壊後]にも発動できる")],
    [/相手のブレイヴ\/ネクサス、どちらか1つを破壊する/, ALT("相手の合体スピリットのブレイヴ1つを破壊する", "相手のネクサス1つを破壊する", [SEL1("op", "spirit", {fused: true, spu: true}), {op: "braveKill"}], [SEL1("op", "nexus"), {op: "act", what: "destroy", tgt: "sel"}])]],
  "X018": [[/BP15000以下の相手のスピリット1体を指定する。このターン中、そのスピリットはアタックできない/, {steps: [{op: "may", what: "バーストを発動する", burst: true}, {op: "burstOpen"}, {op: "if", c: {t: "life_le", n: 3}, skip: 2}, SEL1("op", "spirit", {bpMax: 15000}), {op: "flag", tgt: "sel", k: "noAttack", dur: "turn"}, {op: "selSrc"}, {op: "summon", tgt: "sel", how: "召喚", free: true}]}]],
  "P14-02": [[/この効果でリザーブに置かれるコアすべては相手のトラッシュに置かれる/, {steps: [{op: "sel", who: "op", type: "spirit", all: true, f: {costMax: 3}}, {op: "if", c: {t: "count", who: "me", type: "spirit", f: {ult: true}, min: 1}, skip: 2}, {op: "rmcore", tgt: "sel", n: 1, to: "trash", keepSoul: false}, {op: "jump", n: 1}, {op: "rmcore", tgt: "sel", n: 1, to: "reserve", keepSoul: false}]}]],
  "P14-38": [[/「リューマン・サージェント」以外のカード名に「リューマン」と入っている/, {steps: [{op: "tsel", f: {nameHas: "リューマン", notName: "リューマン・サージェント", spu: true}, type: "spirit", n: 1, upto: false}, {op: "act", what: "bounce", tgt: "sel"}]}]],
  "KA12-01": [[/系統：「華兵」を持つ自分のスピリットすべてに【暴風：1】を与える/, {kind: "static", steps: [{op: "flag", tgt: "all", who: "me", k: "kw", v: "暴風", n: 1, f: {fam: ["華兵"]}, dur: "static"}]}]],
};
for (const [k, v] of Object.entries(FIXXEX2)) FIX[k] = (FIX[k] || []).concat(v);
for (const [k, v] of Object.entries(FIXXEX)) FIX[k] = (FIX[k] || []).concat(v);
// 同じカードの別番号（EX のプロモ。2026-12-19）：直し方は元の番号のものを使う
const REPRINT = {EX001: "P001", EX002: "P002", EX003: "P006", EX010: "P023", EX011: "P028", EX015: "P034", EX016: "P031", EX017: "P043", EX021: "P030", EX022: "P045", EX023: "P027", EX027: "P079", EX028: "P080", EX029: "P081", EX030: "P082", EX031: "P083", EX032: "P042"};
for (const [k, v] of Object.entries(REPRINT)) if (FIX[v] && !FIX[k]) FIX[k] = FIX[v];
function kwAbs(abs) {
  for (const ab of abs) for (const [re, mk] of OLD_KW) { const m = (ab.line || "").trim().replace(/^《合体時》/, "").match(re); if (m) { const lv = ab.lv; Object.assign(ab, mk(m)); if (!ab.lv) ab.lv = lv; } }
  return abs;
}
function applyFix(no, eff) {
  for (const [a, b] of FIX[no] || []) if (typeof b === "string") eff = eff.replace(a, b);
  return eff;
}
function fixAbs(no, abs) {
  const more = [];
  for (const [a, b] of FIX[no] || []) if (typeof b !== "string") for (const ab of abs) if (a.test(ab.line)) {
    const o = typeof b === "function" ? b(ab) : JSON.parse(JSON.stringify(b));
    if (o.extra) { for (const x of o.extra) more.push(Object.assign({}, ab, {timing: undefined, trig: null, period: null, pre: null}, typeof x === "function" ? x(ab) : x)); delete o.extra; }  // extra：同じ文から別の能力も作る（2期 ランドマイン「デッキから破棄されたとき、この効果は即時に発揮される」）
    Object.assign(ab, o);
  }
  for (const x of more) abs.push(Object.assign(x, {id: Math.max(...abs.map(y => y.id || 0)) + 1}));
  return abs;
}
let SPLIT_ON = false;  // splitRenyo は 6期のカードを読むときだけ（ほかの期の結果を変えない）
function parseFace(f) {
  SPLIT_ON = !!f.no && (isEra7(f.no) || isEra6(f.no) || isEra5(f.no) || /カウント|煌臨|魂状態|顕現|ミラージュ/.test(f.effect || ""));  // 連用形で分ける読み方は5期・6期だけ
  try { return fusedLv(f, markBoth(parseFace0(f))); } finally { SPLIT_ON = false; }
}
// 「Xすることで、Y」：X と Y の両方を行えるときだけ宣言できる（総合ルール）。may の直後から ifdid までが X、その後ろが Y。
// 文に「ことで」がある能力の、そういう形の may に both を付ける（engine の mayBothOk が使う前に確かめる）
function markBoth(abs) {
  const walk = steps => {
    if (!Array.isArray(steps)) return;
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i];
      if (s && s.steps) walk(s.steps);
      if (!s || s.op !== "may" || s.payCost || s.burst || s.both === false) continue;
      let j = i + 1; while (j < steps.length && steps[j].op !== "ifdid" && steps[j].op !== "may") j++;
      if (j > i + 1 && j < steps.length && steps[j].op === "ifdid") s.both = true;
    }
  };
  for (const a of abs || []) if (/ことで/.test((a.text || "") + (a.line || ""))) walk(a.steps);
  return abs;
}
// スピリット・アルティメットの《合体時》効果で Lv の書き忘れたもの（DB の文が［Lv3］を落としている。X005 北斗七星龍ジーク・アポロドラゴン）は、そのカードのいちばん高い Lv の効果として扱う
function fusedLv(f, abs) {
  if (f.category === "ブレイヴ" || f.brave) return abs;
  const lvs = abs.filter(a => Array.isArray(a.lv)).flatMap(a => a.lv); if (!lvs.length) return abs;
  const top = Math.max(...lvs);
  for (const a of abs) if (a.fused && a.lv == null && /^《合体時》/.test(a.line || "")) a.lv = [top];
  return abs;
}
function parseFace0(f) {
  const unmark = abs => { for (const a of abs) for (const k of ["line", "text"]) if (typeof a[k] === "string") a[k] = a[k].replace(/⟦与:[^⟧]+⟧/g, "").replace(/系統：「\$self」を持つ/g, "このスピリットと同じ系統を持つ").replace(/⟦両⟧スピリットカード/g, "スピリットカード/アルティメットカード").replace(/⟦両⟧スピリット/g, "スピリット/アルティメット").replace(/⟦極⟧合体スピリット/g, "合体アルティメット").replace(/⟦極⟧スピリット(カード)?/g, "アルティメット$1"); return abs; };  // 6期の印（era6Words）も元の言葉に戻す  // 与えるキーワードの目印（normalize が入れる）は画面に出さない
  const old = f.old != null ? f.old : isOldCard(f.no);
  const eff = old ? applyFix(f.no, normalize(f.effect || "", true, f.no)) : normalize(f.effect || "", false, f.no);
  if ((f.category || "").includes("マジック")) { const mo = unmark(old ? fixAbs(f.no, parseMagic(eff)) : parseMagic(eff)); if ((isEra7(f.no) || isEra6(f.no)) && MANUAL7[f.no]) manual7(f.no, mo); return mo; }
  const abs = eff.split("\n").map((ln, i) => parseLine(ln, i)).filter(a => a.line.trim());
  const skip = NO_IMPL[f.no];
  if (skip) for (const a of abs) if (skip.test(a.line)) { a.steps = null; a.noImpl = true; }
  const out = unmark(old ? fixAbs(f.no, kwAbs(abs)) : abs);
  for (const a of out) if (a.seal) for (const t of a.steps || []) if (t.op === "costmod" && !t.c) t.c = {t: "sealed"};  // 《封印時》の手札のコスト変更は封印中だけ
  if (isEra7(f.no) && /\[[ＳS]バースト|［[ＳS]バースト/.test(f.effect || "")) for (const a of out) if (a.zone === "burst") a.sburst = true;  // Ｓバースト（【起導】で発動できる。engine.js burstForce の sOnly）
  for (const a of out) if (a.asMagic && a.steps && a.steps[0] && a.steps[0].op === "pay") a.steps[0] = {op: "pay", n: f.cost || 0, reds: [...(f.reduction || "")].filter(ch => "赤紫緑白黄青".includes(ch))};  // asMagic：カード自身のコスト・軽減シンボルを払う
  if ((isEra7(f.no) || isEra6(f.no)) && MANUAL7[f.no]) manual7(f.no, out);  // 6期・7期：手動扱いの効果（理由つき。MANUAL7）
  if (/【連鎖：/.test(f.effect || "")) for (const a of out) for (const t of a.steps || []) if (t.op === "if" && t.c && t.c.t === "sym_ge" && !t.chain) t.chain = t.c.c;  // 【連鎖】の色シンボルの条件に印（engine.js：発揮したら出来事 chain。BS23-027・033）
  if (/ブレイヴ/.test(f.category || "")) { for (const a of out) if (/《合体時》/.test(a.line || "")) a.fused = true; }  // ブレイヴの《合体時》：合体スピリットの効果（engine.js fieldAbs）
  else if (/スピリット/.test(f.category || "")) { for (const a of out) if (/^\s*《合体時》/.test(a.line || "")) a.fused = true; }  // スピリット自身の《合体時》：合体している間だけ（engine.js fieldAbs。3期 天王神龍スレイ・カエルスで見つけた）
  for (let i = 0; i + 1 < out.length; i++) if (/^\s*《合体時》(?:\s*【[^】]*】)*\s*$/.test(out[i].line || "") && !/^\s*(《|\[Lv|［Lv)/.test(out[i + 1].line || "")) out[i + 1].fused = true;  // 見出しだけの《合体時》の行に続く、見出しの無い次の行も合体時の効果（5期 BS21-063・BS22-061・BS22-063 ほか10枚）
  return out;
}

// ===== 7期 実装（BS31〜。2026-12-15）：7期特有の言い回しの規則。PARTS.md 20章
// @@ERA7-BEGIN
let LAST_ATKTAX_F = null;
const SEL7 = (who, type = "spirit", f = {}) => ({op: "sel", who, type, n: 1, upto: false, chooser: "me", f});
const KIND7 = {スピリット: "spirit", マジック: "magic", ネクサス: "nexus", ブレイヴ: "brave"};
const PICK7 = (desc, kind, n, to, upto = false) => {  // 部品：その中の〜カードを選ぶ（pick）。ブレイヴカードは f.brave
  const f = parseDesc(desc || ""); if (!f) return null; let type = {スピリット: "spirit", マジック: "magic", ネクサス: "nexus"}[kind] || null;
  if (kind === "ブレイヴ") { f.brave = true; type = null; }
  return {op: "pick", f, type, n, upto, to};
};
function sentence7(x) {
  let m;
  if (!x) return null;
  if ((m = x.match(/^自分の\[([^\]]+)\]の「BP破壊効果」の上限を\+(\d+)し、その「BP破壊効果」は【超装甲】では防げない$/))) return [{op: "flag", tgt: "rule", who: "me", k: "killBpPlus", v: +m[2], srcF: {names: m[1].split("/")}, pierceSuper: true, dur: "static"}];  // 部品 killBpPlus の srcF・pierceSuper（7期）
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットの「コスト破壊効果」の上限を\+(\d+)する$/))) { const f = parseDesc(m[1] + m[2]); return f && [{op: "flag", tgt: "rule", who: "me", k: "killCostPlus", v: +m[3], srcF: f, dur: "static"}]; }  // 部品 killCostPlus（7期）
  if ((m = x.match(/^自分のシンボルの色1色につき、(.+)$/))) { const r = sentence(m[1]); if (r && !r.some(t => t.op === "note")) return [{op: "count", what: "symColors", who: "me", per: 1}].concat(r.map(t => Object.assign({mult: true}, t))); }  // 部品 count symColors（7期）
  if ((m = x.match(/^(.*?)自分の(.*?)⟦極⟧スピリットカードすべては、召喚コストにソウルコアを使用することで▷召喚条件を無視する$/))) { const f = parseDesc(m[1] + m[2] + "⟦極⟧"); return f && [{op: "flag", tgt: "rule", who: "me", k: "ultNoCond", f, needSoul: true, dur: "static"}]; }  // 部品 ultNoCond の needSoul：召喚コストにソウルコアを使用したときだけ（7期）
  if ((m = x.match(/^【ソウルドライブ】この(?:アルティメット|スピリット)(?:カード)?のソウルコアをゲームから除外すると、(さらに、|かわりに、)?(.+)$/))) {  // 【ソウルドライブ】（部品 sdDone・soulmove removed。除外する＝コストなので任意）
    const r = sentence(m[2]); if (!r || r.some(t => t.op === "note")) return null;
    const may = {op: "may", what: "ソウルコアをゲームから除外して【ソウルドライブ】を発揮する"}, rm = {op: "soulmove", to: "removed", from: "self"}, done = {op: "sdDone"};
    if (m[1] === "かわりに、") { const patch = [may, rm].concat(r, [done]); may.skip = patch.length; return [{op: "alt", c: {t: "self_soul"}, patch: {op: "_replace", steps: patch}}]; }
    const rest = [rm, {op: "ifdid"}].concat(r, [done]); may.skip = rest.length;
    return [{op: "if", c: {t: "self_soul"}, skip: rest.length + 1}, may].concat(rest);
  }
  if ((m = x.match(/^それが(.*?)(スピリット|ブレイヴ|マジック|ネクサス)カードなら、(?:コストを支払わずに(疲労状態で)?召喚(?:する|できる)|手札に加える)$/))) {  // 開いた1枚が〜なら（7期）
    const sm = /召喚/.test(x), p = PICK7(m[1], m[2], 1, sm ? "sel" : "hand", true); if (p) return sm ? [p, {op: "summon", tgt: "sel", how: "召喚", free: true}] : [p]; }
  if ((m = x.match(/^(そのスピリットのLv1BP以下|破壊されたスピリットのコスト以下)の相手の(⟦[両極]⟧)?スピリット1体を(破壊する|疲労させる|手札に戻す)$/))) return [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: Object.assign({[/Lv1BP/.test(m[1]) ? "bpLeEvLv1" : "costLeEv"]: true}, m[2] === "⟦極⟧" ? {ult: true} : m[2] ? {spu: true} : {})}, {op: "act", what: ACT[m[3]], tgt: "sel"}];  // 部品 costLeEv・既存の bpLeEvLv1
  if ((m = x.match(/^(?:相手の合体しているブレイヴすべてをコスト0として扱い|ブレイヴのコストを無視して)、(.+)$/))) { const r = sentence(m[1]); return r && !r.some(t => t.op === "note") ? [{op: "turnRule", r: {k: "braveCost0", who: "op"}, text: "相手のブレイヴのコストを0として数える（推定：効果の間だけでなくこのターン中）"}].concat(r) : null; }  // 既存の braveCost0（推定：このターン中）
  if ((m = x.match(/^このスピリットは、ターンに(\d+)回まで、自分のネクサス1つを疲労させることで回復する$/))) return [{op: "if", c: {t: "uses_lt", key: "強襲", n: +m[1]}, skip: 5}, {op: "sel", who: "me", type: "nexus", n: 1, upto: true, chooser: "me", f: {state: "up"}, sub: "強襲"}, {op: "act", what: "tap", tgt: "sel"}, {op: "ifdid"}, {op: "act", what: "untap", tgt: "self"}, {op: "useMark", key: "強襲"}];  // 【強襲：N】（OLD_KW の強襲と同じ手順）
  if (/^このスピリットカードは、マジックカードとしても扱う$/.test(x) || /^このカードは、マジックカードとしても扱う$/.test(x)) return [{op: "flag", tgt: "self", k: "asMagic", dur: "static", anyZone: true}];  // 部品 asMagic：目印（使う効果は次の行の hand 起動効果）
  if (/^自分のリザーブのソウルコアを自分のライフに置ける$/.test(x)) return [{op: "may", what: "リザーブのソウルコアを自分のライフに置く"}, {op: "soulmove", to: "life", from: "reserve"}];
  if ((m = x.match(/^自分の合体スピリットすべてをBP([+-])(\d+)する$/))) return [{op: "bpall", f: {fused: true}, d: (m[1] === "-" ? -1 : 1) * +m[2]}];
  if (/^この効果でBP0になった(?:⟦[両極]⟧スピリット|スピリット)?(?:(?:とき|時)、そのスピリットを)?(?:を)?破壊する$/.test(x)) return [{op: "selBp0", ult: false}, {op: "act", what: "destroy", tgt: "sel"}];
  if ((m = x.match(/^(.*?)(自分|相手)の(.*?)創界神ネクサス(\d+)つを指定する$/))) { const f = parseDesc((m[1] + m[3]).replace(/の$/, "の")); if (f) return [{op: "sel", who: m[2] === "相手" ? "op" : "me", type: "nexus", n: +m[4], upto: false, chooser: "me", f: Object.assign({god: true}, f)}]; }  // 7期「相手の創界神ネクサス1つを指定する」「黄1色の自分の創界神ネクサス1つを指定する」
  if ((m = x.match(/^(自分か)?(.*?)創界神(自分|相手)のネクサス(\d+)つを指定する$/))) { const f = parseDesc(m[2]); if (f) return [{op: "sel", who: m[1] ? "any" : m[3] === "相手" ? "op" : "me", type: "nexus", n: +m[4], upto: false, chooser: "me", f: Object.assign({god: true}, f)}]; }  // 「創界神相手のネクサス1つを指定する」（era6Words の並びで「創界神」が前に出る）。f.god＝創界神ネクサスを対象にした効果
  if ((m = x.match(/^ボイドからコア(\d+)個を(.*?)自分の(.*?)創界神ネクサスに置く$/))) { const f = parseDesc(m[2] + m[3]); if (f) return [{op: "sel", who: "me", type: "nexus", n: 1, upto: false, chooser: "me", f: Object.assign({god: true}, f)}, {op: "addcore", from: "void", n: +m[1], to: "sel"}]; }
  if ((m = x.match(/^その中の(.*?)(スピリット|ブレイヴ|マジック|ネクサス)カードと、(.*?)(スピリット|ブレイヴ|マジック|ネクサス)カード1枚ずつを手札に加える$/))) { const a = PICK7(m[1], m[2], 1, "hand"), b = PICK7(m[3], m[4], 1, "hand"); if (a && b) return [a, b]; }
  if ((m = x.match(/^その中の(.*?)(スピリット|ブレイヴ|マジック|ネクサス)カード(\/ブレイヴカード)?(?:(\d+)枚|すべて)?を、?コストを支払わずに(好きなだけ)?召喚(?:する|できる)$/))) {  // 開いたカードから召喚（7期）
    const all = !m[4]; const p = PICK7(m[1], m[2], all || m[5] ? 99 : +m[4], "sel", true); if (p) { if (m[3]) p.f.braveOk = true; return [p, {op: "summon", tgt: "sel", how: "召喚", free: true}]; } }
  if (/^(?:この(?:スピリット|ブレイヴ|ネクサス)?カード)をコストを支払わずに(召喚|配置)する$/.test(x)) return [{op: "selSrc"}, {op: "summon", tgt: "sel", how: x.includes("配置") ? "配置" : "召喚", free: true}];
  if ((m = x.match(/^トラッシュにあるこの(?:スピリット|ブレイヴ|アルティメット)カードはコスト(\d+)として扱う$/))) return [{op: "flag", tgt: "self", k: "trashCost", v: +m[1], dur: "static"}];  // 部品 trashCost（engine.js cardOk の f._trash）
  if ((m = x.match(/^このスピリット\/スピリットカードはカード名に「([^」]+)」が入っているものとして扱う$/))) return [{op: "flag", tgt: "self", k: "nameAs", v: m[1], dur: "static", anyZone: true}];  // 部品 nameAs（anyZone：手札・トラッシュでも）
  if ((m = x.match(/^(このスピリット|(?:(.*?)自分の(.*?)スピリット))のソウルコアを自分のライフに置ける$/))) { const f = m[2] != null || m[3] != null ? parseDesc((m[2] || "") + (m[3] || "")) : {}; return f && [{op: "may", what: "ソウルコアを自分のライフに置く"}, {op: "soulmove", to: "life", from: m[1] === "このスピリット" ? "self" : "any", f}]; }  // 7期
  if ((m = x.match(/^自分はデッキの下から(\d+)枚ドロー(する|できる)$/))) return (m[2] === "できる" ? [{op: "may", what: `デッキの下から${m[1]}枚ドローする`}] : []).concat([{op: "draw", n: +m[1], bottom: true}]);  // 部品 draw bottom
  if (/^このスピリットは、?相手の効果を受けない$/.test(x)) return [{op: "flag", tgt: "self", k: "armor", v: "赤紫緑白黄青", dur: "static"}];
  if ((m = x.match(/^(?:バトルしていない)?疲労状態のこのスピリットは、?相手の((?:⟦[両極]⟧)?スピリット|ネクサス|マジック|ブレイヴ)((?:\/(?:スピリット|ネクサス|マジック|ブレイヴ))*)の効果を受けない$/))) { const r = sentence("このスピリットは、相手の" + m[1] + m[2] + "の効果を受けない"); return r && [{op: "if", c: Object.assign({t: "self_state", up: false}, /^バトルしていない/.test(x) ? {noBattle: true} : {}), skip: r.length}].concat(r); }
  if ((m = x.match(/^(?:(.*?)、)?この(?:スピリット|ネクサス)は(回復)(する|できる)$/)) && /^ターンに1回$/.test(m[1] || "")) { const key = "t1回復"; return [{op: "if", c: {t: "uses_lt", key, n: 1}, skip: m[3] === "できる" ? 3 : 2}].concat(m[3] === "できる" ? [{op: "may", what: "このスピリットを回復させる"}] : [], [{op: "act", what: "untap", tgt: "self"}, {op: "useMark", key}]); }
  if ((m = x.match(/^(.*?)相手の(⟦[両極]⟧)?スピリット1体を指定(?:し、そのスピリットに|して)アタックできる$/))) { const f = parseDesc(m[1] + (m[2] || "")); return f && [{op: "sel", who: "op", type: "spirit", n: 1, upto: true, chooser: "me", f}, {op: "designate"}]; }  // 7期：指定アタック
  if ((m = x.match(/^このカードの軽減シンボルは((?:[赤紫緑白黄青]\/?)+)としても扱う$/))) return [{op: "flag", tgt: "self", k: "redAlso", v: m[1].replace(/\//g, ""), dur: "static"}];  // 部品 redAlso（engine.js payCost）
  if ((m = x.match(/^(.*?)相手の(⟦[両極]⟧)?スピリットすべては回復できない$/)) && m[1] !== "") { const f = parseDesc(m[1] + (m[2] || "")); return f && [{op: "flag", tgt: "all", who: "op", k: "noRefresh", f, dur: "static"}]; }  // 「コスト8以上の相手のスピリットすべては回復できない」（リフレッシュで回復しない）
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットを、そのスピリットが持つ最高Lvとして扱う$/)) && (m[1] || m[2])) { const f = parseDesc(m[1] + m[2]); return f && [{op: "flag", tgt: "all", who: "me", k: "lvAsAll", v: "max", f, dur: "static"}]; }
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットをBP([+-])(\d+)する$/)) && (m[1] || m[2])) { const f = parseDesc(m[1] + m[2]); return f && [{op: "bpall", f, d: (m[3] === "-" ? -1 : 1) * +m[4]}]; }  // 「ソウルコアが置かれている自分のスピリットをBP+N」（すべて）
  if ((m = x.match(/^自分の手元の【アクセル】を持つ(.*?)スピリットカード1枚につき、(.+)$/))) { const f = parseDesc(m[1]), d = f && perMod(m[2]); if (d) return [Object.assign({op: "permod", cnt: {k: "temoto", f: Object.assign(f, {hasAccel: true})}}, d)]; }  // 7期 BS37-077「〜1枚につき、この効果で破壊するコストを+1する」
  if ((m = x.match(/^自分の手元の【アクセル】を持つ(.*?)スピリットカード(\d+)枚につき、(.+)$/))) { const f = parseDesc(m[1]); if (f) { f.hasAccel = true; f.temoto = true; const r = sentence(m[3]); if (r && !r.some(t => t.op === "note")) return [{op: "count", what: "temoto", per: +m[2], f}].concat(r.map(t => Object.assign({mult: true}, t))); } }  // 部品 count temoto：手元の【アクセル】を持つカードの数
  if ((m = x.match(/^自分の手元の【アクセル】を持つ(.*?)スピリットカード(1枚|を、?好きなだけ)(?:を)?、?コストを支払わずに召喚できる$/))) { const f = parseDesc(m[1]); if (f) { f.hasAccel = true; f.temoto = true; return [{op: "hsel", f, type: "spirit", n: m[2] === "1枚" ? 1 : 99, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true}]; } }
  if ((m = x.match(/^このターン中、(相手|自分)は効果でアタックステップを終了できない$/))) return [{op: "turnRule", r: {k: "noEndAttack", who: m[1] === "相手" ? "op" : "me"}, text: `${m[1]}は効果でアタックステップを終了できない`}];  // 部品 noEndAttack（engine.js turnRule attackEnd）
  if (/^このカードはオープンして手元に置く$/.test(x)) return [{op: "magicback", temoto: true}];  // マジックを使った後、手札に戻して手元の印（7期。部品 magicback の temoto）
  if (/^相手のバーストは発動できない$/.test(x) || /^相手は、?バースト効果を発揮できない$/.test(x)) return [{op: "flag", tgt: "rule", who: "op", k: "noBurst", dur: "static", text: "相手はバーストを発動できない"}];
  if (/^相手の(?:⟦[両極]⟧)?スピリットは、?可能ならブロックする$/.test(x)) return [{op: "flag", tgt: "self", k: "forceBlock", v: {bf: {}}, dur: "battle"}];
  if ((m = x.match(/^このカードは系統：「([^」]+)」を持つ$/))) return [{op: "flag", tgt: "self", k: "famAlso", v: m[1], dur: "static", anyZone: true}];  // 部品 famAlso（engine.js makeFace が families に足す）
  if ((m = x.match(/^このカードはカード名：「([^」]+)」としても扱う$/))) return [{op: "flag", tgt: "self", k: "nameAs", v: m[1], dur: "static", anyZone: true}];
  if ((m = x.match(/^このネクサスのシンボルは([赤紫緑白黄青])としても扱う$/))) return [{op: "flag", tgt: "self", k: "symColorAs", v: m[1], dur: "static"}];
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットすべては、?相手の効果では、?(?:フィールドから)?手札\/デッキに戻らない$/))) { const f = parseDesc(m[1] + m[2]); return f && [{op: "flag", tgt: "rule", who: "me", k: "noBounceField", deck: true, opOnly: true, f, dur: "static", text: "相手の効果では手札/デッキに戻らない"}]; }  // 部品 noBounceField の opOnly（相手の効果だけ）
  if ((m = x.match(/^自分の((?:スピリット|ブレイヴ|マジック)(?:\/(?:スピリット|ブレイヴ|マジック))*)の「BP破壊効果」の上限を\+(\d+)する$/))) return [{op: "flag", tgt: "rule", who: "me", k: "bpDestroyUp", v: +m[2], kinds: m[1].split("/").map(k => KIND7[k]), dur: "static", text: `BP破壊効果の上限+${m[2]}`}];  // 部品 bpDestroyUp（engine.js sel：直後が破壊の「BP○○以下」の指定の上限を足す）
  if (/^お互い、効果でボイドからコアを増やすとき、ボイドではなく、その効果を発揮した持ち主のライフから置く$/.test(x)) return [{op: "flag", tgt: "rule", who: "both", k: "voidFromLife", dur: "static", text: "効果でボイドからコアを増やすとき、かわりに持ち主のライフから置く"}];  // 部品 voidFromLife（engine.js addcore）
  if (/^この効果でライフが減ってもお互いはバーストを発動できない$/.test(x)) return [];  // voidFromLife の補足：ライフが減るのは効果の置き換えなので、バーストは元々発動しない
  if (/^そのスピリットのBP以下の相手のスピリットからブロックされない$/.test(x)) return [{op: "flag", tgt: "evsel", k: "unblockBy", by: {bpLeAtk: true}, dur: "battle"}];  // 部品 bpLeAtk（engine.js unblockBy：アタックしているスピリットのBP以下はブロックできない）
  if ((m = x.match(/^その効果発揮後、(.+)$/)) && !/^このカード/.test(m[1])) { const r = sentence(m[1]); return r && !r.some(t => t.op === "note") ? r : null; }  // 「自分がマジックを使用した時、その効果発揮後、〜」：使用した時の続きとして扱う（推定：マジックの効果のあとに処理するのと同じ扱い）
  if ((m = x.match(/^相手は、本来のコストが(\d+)(以下|以上)のスピリットカードを召喚する(?:時|とき)、軽減シンボルによるコストの軽減はできなくなる$/))) return [{op: "flag", tgt: "rule", who: "op", k: "noRed", type: "spirit", f: {[m[2] === "以下" ? "costMax" : "costMin"]: +m[1]}, dur: "static", text: "軽減シンボルによる軽減ができない"}];  // 既存の noRed（engine.js payCost）に相手側の絞りを付けた（f は本来のコスト）
  if (/^お互い、効果で1度に2枚以上ドローした(?:時|とき)、その効果を発揮した持ち主の(?:⟦両⟧)?スピリット(?:\/アルティメット)?\/ネクサス\/手札すべてをデッキの下に戻す$/.test(x)) return [{op: "flag", tgt: "rule", who: "both", k: "drawBounce", dur: "static", text: "効果で1度に2枚以上ドローしたら、スピリット/ネクサス/手札すべてをデッキの下に戻す"}];  // 部品 drawBounce（engine.js draw）
  if (/^相手は、自分のネクサスと同じコストのバーストを発動できず、自分のネクサスと同じコストのマジックカードを使用できない$/.test(x)) return [{op: "flag", tgt: "rule", who: "op", k: "costBanNexus", kinds: ["burst", "magic"], dur: "static", text: "相手は自分のネクサスと同じコストのバースト/マジックを使えない"}];  // 部品 costBanNexus（engine.js）
  if ((m = x.match(/^消滅\/破壊されたネクサス1つにつき、(.+)$/))) { const r = sentence(m[1]); return r && !r.some(t => t.op === "note") ? r : null; }  // 出来事がネクサス1つごとに起きるので、1回分の効果にする
  if ((m = x.match(/^自分は相手の手札すべての内容を見て、その中の(スピリット|ネクサス|マジック)カード(\d+)枚を破棄する$/))) return [{op: "hand", who: "op", n: +m[2], chooser: "me", revealElse: true, to: "trash", type: {スピリット: "spirit", ネクサス: "nexus", マジック: "magic"}[m[1]]}];  // 種類つき（6期 BS27-060）
  if ((m = x.match(/^ボイドからコア(\d+)個ずつを自分のネクサス(\d+)つに置く$/))) return sentence(`自分のネクサス${m[2]}つを指定する。ボイドからコア${m[1]}個ずつをそれらに置く`.split("。")[0]) && sentence(`自分のネクサス${m[2]}つを指定する`).concat(sentence(`ボイドからコア${m[1]}個ずつをそれらに置く`) || [{op: "note", text: x}]);  // 6期 BS27-043（2期 BS09-083 と同じ）
  if ((m = x.match(/^自分は相手の手札すべての内容を見て、その中のカード(\d+)枚を破棄する$/))) return [{op: "hand", who: "op", n: +m[1], chooser: "me", revealElse: true, to: "trash"}];  // 手札を見て自分が選んで破棄（BS13-044 と同じ hand op の chooser:"me"）
  if ((m = x.match(/^相手は、相手のリザーブのコア(\d+)個を相手のトラッシュに置かなければブロックできない$/))) return [{op: "flag", tgt: "self", k: "blockTax", v: +m[1], dur: "battle"}];  // 既存の blockTax（アタックしたスピリットに付く効果。ブレイヴの『アタック時』は合体スピリットの効果になる）
  if ((m = x.match(/^(ソウルコアが置かれていない)?相手の(?:⟦両⟧)?スピリット(?:\/アルティメット)?がアタックする(?:時|とき)、相手は、相手のリザーブのコア(\d+)個を相手のトラッシュに置かなければアタックできない$/)) || (m = x.match(/^相手の(合体していない)スピリットがアタックする(?:時|とき)、相手は、相手のリザーブのコア(\d+)個を相手のトラッシュに置かなければアタックできない$/))) { LAST_ATKTAX_F = m[1] === "合体していない" ? {fused: false} : m[1] ? {noSoul: true} : {};  /* 合体していない：7期 BS36-071 */ return [{op: "flag", tgt: "all", who: "op", k: "atkTax", v: +m[2], f: LAST_ATKTAX_F, dur: "static"}]; }  // 既存の atkTax（コアをトラッシュに置く＝コスト支払いと同じ）
  if ((m = x.match(/^この効果でトラッシュに置くコアを\+(\d+)個する$/)) && LAST_ATKTAX_F) return [{op: "flag", tgt: "all", who: "op", k: "atkTax", v: +m[1], f: LAST_ATKTAX_F, dur: "static"}];  // 直前の atkTax と同じ絞りで足す
  if ((m = x.match(/^このスピリットはアタックできず、(.+)$/))) { const r1 = sentence("このスピリットはアタックできない"), r2 = sentence(m[1]) || sentence("このスピリットは" + m[1]); if (r1 && r2 && !r2.some(t => t.op === "note")) return r1.concat(r2); }
  if ((m = x.match(/^このネクサスに([赤紫緑白黄青])のシンボル(\d+)つを追加する$/))) return [{op: "flag", tgt: "self", k: "sym", v: m[1].repeat(+m[2]), dur: "static"}];
  if (/^増えたカード1枚につき、相手は、相手の手札1枚を破棄する$/.test(x)) return [{op: "count", what: "evN", per: 1}, {op: "hand", who: "op", n: 1, to: "trash", mult: true}];
  if ((m = x.match(/^このターン中、相手の(⟦[両極]⟧)?スピリットすべてのLvコストを\+(\d+)する$/))) { const f = parseDesc(m[1] || ""); return f && [{op: "flag", tgt: "all", who: "op", k: "lvCostPlus", v: +m[2], f, dur: "turn", text: `このターン中、相手のスピリットすべてのLvコスト+${m[2]}`}]; }  // 6期 BS27-052（このターン中の決まり）
  if ((m = x.match(/^(.*?)相手の(⟦[両極]⟧)?(スピリット|ネクサス)すべてのLvコストを\+(\d+)する$/))) { const f = parseDesc(m[1] + (m[2] || "")); return f && [{op: "flag", tgt: "all", who: "op", k: m[3] === "ネクサス" ? "lvCostPlusNx" : "lvCostPlus", v: +m[4], f, dur: "static"}]; }  // 既存の lvCostPlus（スピリット）・lvCostPlusNx（ネクサス）
  if ((m = x.match(/^(.*?)相手の(⟦[両極]⟧)?スピリットすべては、?効果すべてを失い、新たに得ることもない$/))) { const f = parseDesc(m[1] + (m[2] || "")); return f && [{op: "flag", tgt: "rule", who: "op", k: "silenceF", f: Object.assign({kindIs: "spirit"}, f), dur: "static"}]; }  // 7期 BS36-070（常時。「新たに得ることもない」は silenceF で足りる）
  if ((m = x.match(/^(.*?)相手の(⟦[両極]⟧)?スピリットすべての効果は発揮しない$/))) { const f = parseDesc(m[1] + (m[2] || "")); return f && [{op: "flag", tgt: "rule", who: "op", k: "silenceF", f: Object.assign({kindIs: "spirit"}, f), dur: "static"}]; }  // 既存の silenceF
  if (/^(自分|お互い)のライフは、ターンごとに、相手の(?:⟦[両極]⟧)?スピリット1体から1までしか減らされない$/.test(x)) return [{op: "flag", tgt: "rule", who: /^自分/.test(x) ? "me" : "both", k: "lifePerSpirit", f: {}, dur: "static"}];
  if (/^相手は、最もBPの高い相手のスピリットでしかブロックできない$/.test(x)) return [{op: "flag", tgt: "rule", who: "op", k: "blockOnlyF", f: {bpTop: true}, dur: "static"}];  // 7期 BS34-071
  if ((m = x.match(/^相手は、(アタックしている自分のスピリットと同じコストの|(.*?))(⟦[両極]⟧)?スピリットでしかブロックできない$/))) { const f = m[2] != null ? parseDesc(m[2].replace(/(^|の)相手の$/, "$1") + (m[3] || "")) : Object.assign({costEqAtk: true}, m[3] ? {spu: true} : {}); return f && [{op: "flag", tgt: "rule", who: "op", k: "blockOnlyF", f, dur: "static"}]; }  // 部品 blockOnlyF（engine.js blockOnlyOk）
  if ((m = x.match(/^(.*?)相手の(⟦[両極]⟧)?スピリットすべては、可能ならこのスピリットにアタックしなければならない$/))) { const f = parseDesc(m[1] + (m[2] || "")); return f && [{op: "flag", tgt: "self", k: "forceDesignate", f, dur: "static"}]; }  // 既存の forceDesignate
  if ((m = x.match(/^この効果でバーストを破棄した(?:とき|時)、(.+)$/))) { const r = sentence(m[1]); return r && !r.some(t => t.op === "note") ? [{op: "ifdid"}].concat(r) : null; }
  if (/^⟦両⟧スピリット\/相手のネクサス1つを指定する$/.test(x)) return [{op: "sel", who: "op", type: "both", n: 1, upto: false, chooser: "me", f: {spu: true}}];
  if ((m = x.match(/^ボイドからコア1個ずつを(.*?)自分の(.*?)スピリット(\d+)体に置く$/))) { const f = parseDesc(m[1] + m[2]); return f && [{op: "sel", who: "me", type: "spirit", n: +m[3], upto: false, chooser: "me", f}, {op: "addcore", from: "void", n: 1, to: "sel"}]; }
  if ((m = x.match(/^BP(\d+)以下の相手のスピリット1体か、BP(\d+)以下の相手の(?:アルティメット|⟦極⟧スピリット)1体を疲労させる$/))) return [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {spu: true, anyOf: [{bpMax: +m[1]}, {ult: true, bpMax: +m[2]}]}}, {op: "act", what: "tap", tgt: "sel"}];
  if ((m = x.match(/^そうした(?:とき|時)、(.+)$/))) { const r = sentence(m[1]); return r && !r.some(t => t.op === "note") ? [{op: "ifdid"}].concat(r) : null; }  // 「〜できる。そうした時、〜」：直前ができていたら続き（推定）
  if ((m = x.match(/^(?:その後、)?このカードを自分のフィールドに置(く|ける)$/))) return (m[1] === "ける" ? [{op: "may", what: "このカードを自分のフィールドに置く"}] : []).concat([{op: "magicField"}]);  // マジックを解決後に自分のフィールドに置く（7期）
  if (/^この効果は(?:相手の効果|【重装甲】\/【超装甲】|効果名に「[^」]*」を含む効果)(?:以外)?では防げない$/.test(x)) return [{op: "unstoppable"}];  // 部品 unstoppable：目印だけ（防げない相手の効果の種類は見ない・未実装）
  if ((m = x.match(/^(.*?自分のスピリット)にソウルコアが置かれているなら、この効果で破棄する自分の手札の枚数を-(\d+)枚する$/))) { const f = parseDesc(m[1].replace(/自分のスピリット$/, "")); if (f) { f.soul = true; return [{op: "modhand", hsel: true, c: {t: "count", who: "me", type: "spirit", f, min: 1}, d: +m[2]}]; } }  // BS31-112
  if ((m = x.match(/^(.+?)なら、この効果でドローする枚数を\+(\d+)枚する$/))) { const c = parseCond(m[1]); return c && [{op: "moddraw", c, d: +m[2]}]; }  // BS31-084：召喚コストにソウルコアを使用していたなら
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットのソウルコアを自分のトラッシュに置く$/)) && (m[1] || m[2])) { const f = parseDesc(m[1] + m[2]); return f && [{op: "soulmove", to: "trash", from: "any", f}]; }  // 7期：系統：Xを持つ自分のスピリットのソウルコアをトラッシュへ（コスト。BS31-055）
  if ((m = x.match(/^このスピリットのソウルコアを自分の(トラッシュ|リザーブ)に置く$/))) return [{op: "soulmove", to: m[1] === "トラッシュ" ? "trash" : "reserve", from: "self"}];  // 7期：コスト（このスピリットにあるソウルコア）
  if ((m = x.match(/^自分の(?:([赤紫緑白黄青])の)?Ｓバースト1つをただちに発動させる$/))) return [{op: "burstForce", f: m[1] ? {color: m[1]} : {}, sOnly: true, qidou: true}];  // 【起導】（部品 burstForce の sOnly・qidou。バースト条件は見ない）
  if ((m = x.match(/^そのバースト発動後、(.+)$/))) { const r = sentence(m[1]); return r && !r.some(t => t.op === "note") ? [{op: "ifdid"}].concat(r) : null; }  // 推定：発動できていたら続き
  if ((m = x.match(/^このスピリットは【(重装甲|超装甲|装甲)[:：]([赤紫緑白黄青\/]+)】を得る$/))) return [{op: "flag", tgt: "self", k: "armor", v: m[2].replace(/\//g, ""), kws: [m[1]], dur: "static"}];  // 【超装甲】は【重装甲】と同じ扱い（推定）
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットすべてに【(超装甲)[:：]([赤紫緑白黄青\/]+)】を与える$/))) { const f = parseDesc(m[1] + m[2]); return f && [{op: "flag", tgt: "all", who: "me", k: "armor", v: m[4].replace(/\//g, ""), f, kws: [m[3]], dur: "static"}]; }
  if ((m = x.match(/^そのスピリットをBP([+-])(\d+)する$/))) return [{op: "selev", keep: true}, {op: "bp", tgt: "sel", d: (m[1] === "-" ? -1 : 1) * +m[2], dur: "battle"}];  // 出来事の相手（7期）
  if ((m = x.match(/^自分のデッキを上から(\d+)枚破棄できる$/))) return [{op: "may", what: `自分のデッキを上から${m[1]}枚破棄する`}, {op: "selfmill", n: +m[1]}];
  if ((m = x.match(/^(相手の合体しているブレイヴ)1つを破壊する$/))) return [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {fused: true}}, {op: "braveKill"}];
  if ((m = x.match(/^自分のトラッシュにある(.*?)(?:スピリット)?カードすべてをコスト(\d+)として扱う$/))) { const f = parseDesc(m[1]); return f && [{op: "flag", tgt: "rule", who: "me", k: "trashCostSet", f, v: +m[2], dur: "static"}]; }  // 部品 trashCostSet（engine.js cardOk の f._trash）
  if ((m = x.match(/^自分の手札にある(.*?)(スピリット|マジック)カードすべてを、?コスト(\d+)として扱う$/))) { const f = parseDesc(m[1]); return f && [{op: "flag", tgt: "rule", who: "me", k: "costSet", type: m[2] === "マジック" ? "magic" : "spirit", f, v: +m[3], dur: "static"}]; }
  if ((m = x.match(/^自分の手札にある(.*?)(スピリット|マジック)カードすべてのコストを-(\d+)する$/))) { const f = parseDesc(m[1]); return f && [{op: "flag", tgt: "rule", who: "me", k: "costTax", type: m[2] === "マジック" ? "magic" : "spirit", f, v: -m[3], dur: "static"}]; }
  if (/^相手のネクサスすべてのコアすべてを相手のトラッシュに置く$/.test(x)) return [{op: "sel", who: "op", type: "nexus", all: true, chooser: "me", f: {}}, {op: "rmcore", tgt: "sel", n: 99, to: "trash"}];
  if ((m = x.match(/^相手の(⟦[両極]⟧)?スピリットのコアすべてを相手のトラッシュに置く$/))) return [{op: "sel", who: "op", type: "spirit", all: true, chooser: "me", f: m[1] === "⟦極⟧" ? {ult: true} : m[1] ? {spu: true} : {}}, {op: "rmcore", tgt: "sel", n: 99, to: "trash"}];
  if ((m = x.match(/^自分のトラッシュにある(.*?)スピリットカードかブレイヴカード1枚を召喚する$/))) { const r = sentence(`自分のトラッシュにある${m[1]}スピリットカード1枚を召喚する`); if (r && r[0] && r[0].op === "tsel") { r[0] = Object.assign({}, r[0], {type: null, types: ["spirit", "brave"]}); return r; } }
  if ((m = x.match(/^自分のライフが(\d+)の間、自分の(.*?)スピリットすべては相手の効果すべてを受けない$/)) && false) return null;
  if ((m = x.match(/^この効果で(.*?)(スピリット|マジック|ネクサス|ブレイヴ)?カードが破棄された時、(.+)$/))) {  // 部品 milled_f：直前の破棄で、その種類のカードが破棄されていたら
    const f = m[1] ? parseDesc(m[1]) : {}, r = f && sentence(m[3]); if (r && !r.some(t => t.op === "note")) return [{op: "if", c: Object.assign({t: "milled_f", f}, m[2] ? {kind: KIND7[m[2]]} : {}), skip: r.length}].concat(r); }
  return null;
}
// @@ERA7-BS36-BEGIN 7期 BS36 の文（2026-12-16 BS36 担当。部品は PARTS.md 24章）
function braveCond36(c) {  // 「シンボルを持たないブレイヴとの合体時」「系統：「X」を持つブレイヴとの合体時」
  let m;
  if (/^シンボルを持たないブレイヴとの合体時$/.test(c)) return {t: "brave_is", noSym: true};
  if ((m = c.match(/^系統：「([^」]+)」を持つブレイヴとの合体時$/))) return {t: "brave_is", fam: [m[1]]};
  return null;
}
function sentence36(x) {
  let m;
  if (!x) return null;
  if ((m = x.match(/^このターン中、(自分の.*?スピリットがアタックしている)なら、相手はバーストを発動できない$/))) { const c = parseCond(m[1]); if (c) return [{op: "turnRule", r: {k: "noBurst", who: "op", c}, text: x}]; }  // 7期 BS37-074：このターン中、条件に合う間だけ
  if ((m = x.match(/^このスピリット以外の(?:スピリット\/アルティメット|⟦両⟧スピリット)すべてを(.+)$/))) return sentence("このスピリット以外のお互いの⟦両⟧スピリットすべてを" + m[1]);  // 7期 BS37-XX01
  if ((m = x.match(/^相手のスピリットのコア(\d+)個を(.+)$/))) return sentence("相手のスピリット1体のコア" + m[1] + "個を" + m[2]);  // 7期 BS37-073
  if (/^このスピリットは回復できる$/.test(x)) return [{op: "may", what: "このスピリットを回復させる"}, {op: "act", what: "untap", tgt: "self"}];  // 7期 BS37-042
  if ((m = x.match(/^自分のトラッシュにある(.*?)スピリットカードを、?コストを支払わずに好きなだけ召喚する$/))) { const f = parseDesc(m[1]); return f && [{op: "tsel", f, type: "spirit", n: 99, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true}]; }  // トラッシュから好きなだけ
  if ((m = x.match(/^自分のトラッシュにある(.*?)スピリットカードを、本来のコストを支払ったものとして、(コストを支払わずに好きなだけ召喚する)$/))) { const r = sentence("自分のトラッシュにある" + m[1] + "スピリットカードを、" + m[2]); return r && r.map(t => t.op === "summon" ? Object.assign({}, t, {asPaid: true}) : t); }  // 部品 summon asPaid
  if ((m = x.match(/^本来のコストを支払って召喚した時、(.+)$/))) { const r = sentence(m[1]); return r && !r.some(t => t.op === "note") ? [{op: "if", c: {t: "orig_paid"}, skip: r.length}].concat(r) : null; }  // 部品 orig_paid
  if ((m = x.match(/^自分の手札(\/トラッシュ)?にある\[([^\]]+)\]1枚を召喚できる$/))) return [{op: "hsel", f: {nameExact: m[2]}, type: null, n: 1, upto: true, ...(m[1] ? {alsoTrash: true} : {})}, {op: "summon", tgt: "sel", how: "召喚"}];  // 7期 BS35-038・039（コストを支払って召喚）
  if ((m = x.match(/^自分の手札\/トラッシュにある(.+)$/))) { const r = sentence("自分の手札にある" + m[1]); if (r && r[0] && r[0].op === "hsel") { r[0] = Object.assign({}, r[0], {alsoTrash: true}); return r; } }  // 手札/トラッシュから（hsel の alsoTrash）
  if (/^その自分のスピリットを回復させる$/.test(x)) return [{op: "selev"}, {op: "act", what: "untap", tgt: "sel"}];  // 出来事のスピリット（BP比べで破壊した自分のスピリット）
  if ((m = x.match(/^その自分のスピリットを(BP[+-]\d+する)$/))) { const r = sentence("それを" + m[1]); return r && !r.some(t => t.op === "note") ? [{op: "selev"}].concat(r) : null; }  // 6期 BS25-064：出来事の自分のスピリット
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットすべては、相手の効果で疲労しない$/)) && (m[1] || m[2])) { const f = parseDesc(m[1] + m[2]); return f && [{op: "flag", tgt: "all", who: "me", k: "noOpTap", f, dur: "static"}]; }  // 部品 noOpTap（f つき）
  if ((m = x.match(/^このターン中、(.*?)自分の(.*?)スピリットがブロックされた(?:とき|時)、(.+)$/))) { const f = parseDesc(m[1] + m[2]), r = f && sentence(m[3]); return r && !r.some(t => t.op === "note") ? [{op: "sel", who: "me", type: "spirit", all: true, f}, {op: "delay", ev: "blocked", tgt: "sel", dur: "turn", steps: r}] : null; }  // 7期 BS36-077（その時フィールドにいるスピリットだけ）
  if ((m = x.match(/^(.*?)相手のスピリット1体か、(.*?)相手のスピリット1体を(破壊する|手札に戻す|疲労させる)$/))) { const a = parseDesc(m[1]), b = parseDesc(m[2]); return a && b && [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {anyOf: [a, b]}}, {op: "act", what: {破壊する: "destroy", 手札に戻す: "bounce", 疲労させる: "tap"}[m[3]], tgt: "sel"}]; }  // 7期 BS36-066「AかB」の1体
  if ((m = x.match(/^(このバトル中|このターン中)、(.*?)自分の(.*?)スピリット(\d+)体は、?BP比べでは?破壊されない$/))) { const f = parseDesc(m[2] + m[3]); return f && [{op: "sel", who: "me", type: "spirit", n: +m[4], upto: false, chooser: "me", f}, {op: "flag", tgt: "sel", k: "noBpDestroy", dur: m[1] === "このバトル中" ? "battle" : "turn"}]; }  // 7期 BS36-072
  if ((m = x.match(/^自分の手札にある(\[[^\]]+\](?:\/\[[^\]]+\])*)すべてをコスト(\d+)として扱う$/))) { const f = parseDesc(m[1]); return f && [{op: "flag", tgt: "rule", who: "me", k: "costSet", type: "spirit", f, v: +m[2], dur: "static"}]; }  // 7期 BS36-055（召喚のコストだけ。手札のコストを見るほかの効果には効かない）
  if ((m = x.match(/^(.*?自分の.*?スピリットがアタックしている)なら、相手がバーストを発動するとき、相手はそのカードのコストを支払わなければ発動できない$/))) { const c = parseCond(m[1]); return c && [{op: "if", c, skip: 1}, {op: "flag", tgt: "rule", who: "op", k: "burstPay", dur: "static"}]; }  // 7期 BS36-052（常時）
  if ((m = x.match(/^(.*?自分の.*?スピリットがアタックしている)なら、相手はマジックカードを使用できない$/))) { const c = parseCond(m[1]); return c && [{op: "if", c, skip: 1}, {op: "flag", tgt: "rule", who: "op", k: "magicBanTurn", dur: "static"}]; }  // 7期 BS36-071（常時）
  if ((m = x.match(/^その中のカード名の異なる、(.+)$/))) { const r = sentence("その中の" + m[1]); return r && r.length === 1 && r[0].op === "pick" ? [Object.assign({}, r[0], {distinct: true})] : null; }  // 7期 BS36-055
  if ((m = x.match(/^(.+?との合体時)、(.+)$/)) && braveCond36(m[1])) { const r = sentence(m[2]); return r && !r.some(t => t.op === "note") ? [{op: "if", c: braveCond36(m[1]), skip: r.length}].concat(r) : null; }  // 部品 brave_is
  return null;
}
function parseCond36(c) {
  const b = braveCond36(c); if (b) return b;
  return null;
}
function parseEvent36(c) {
  let m;
  if (/(?:消滅\/破壊した)$/.test(c)) { const r = parseEvent(c.replace(/消滅\/破壊した$/, "破壊した")); if (r) return r; }  // 消滅も破壊と同じ（推定）
  if (/^相手のデッキが破棄された$/.test(c)) return {ev: "milled", subj: "opp"};  // 7期 BS36-049（自分の効果で破棄したときだけ数える。相手が自分で破棄したときは未対応）
  return null;
}
// @@ERA7-BS36-END
// @@ERA5-2013-BEGIN（5期 2013年の年つき番号の商品：Xレアパック2013 X13・EX13・SJ13・CP13・PX13。2026-12-18。PARTS.md 27章）
function sentence5x(x) {
  let m;
  if (!x) return null;
  // X13-12 裁きの神剣リ・ジェネシス：召喚の追加の条件。部品 sumDiscard（このカードを召喚するとき、自分の手札の type のカード v 枚を破棄する。破棄できなければ召喚できない）
  if ((m = x.match(/^この(?:ブレイヴ|スピリット)カードは、?自分の手札にある(スピリット|ブレイヴ|マジック)?カード(\d+)枚を破棄しなければ召喚できない$/))) return [{op: "flag", tgt: "self", k: "sumDiscard", type: {スピリット: "spirit", ブレイヴ: "brave", マジック: "magic"}[m[1]] || null, v: +m[2], dur: "static"}];
  if ((m = x.match(/^このスピリットカードは、?(\d+)コスト以上支払わなければ召喚できない$/))) return [{op: "flag", tgt: "self", k: "minPay", v: +m[1], dur: "static"}];  // X13-17（minPay はブレイヴと同じ部品）
  // CP13-01：「自分の[X]1体につき」＝名前が X の自分のスピリットの数
  if ((m = x.match(/^自分の\[([^\]]+)\]1体につき、(.+)$/))) { const r = sentence(`カード名に「${m[1]}」と入っている自分のスピリット1体につき、${m[2]}`); if (r && r[0] && r[0].op === "count") { r[0] = Object.assign({}, r[0], {f: {names: [m[1]]}}); return r; } return null; }
  // EX13-02
  if ((m = x.match(/^(.*?)相手の(.*?)スピリット1体のコアを、?1個だけになるように相手のリザーブに置く$/))) { const f = parseDesc(m[1] + m[2]); return f && [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f}, {op: "rmcore", until: 1, to: "reserve"}]; }
  // EX13-06：「このスピリットのLv1につき」＝このスピリットの Lv の数だけ
  if ((m = x.match(/^このスピリットのLv1につき、(.+)$/))) { const r = sentence(`このスピリットのシンボル1つにつき、${m[1]}`); if (r && r[0] && r[0].op === "count") { r[0] = {op: "count", what: "selfLv", per: 1}; return r; } return null; }
  // EX13-08・SJ13-02・SJ13-23：「この効果で（Xを）疲労させた／手札に戻した／召喚された時、Y」＝その効果が起きたら、（選んだものが X なら）Y
  if ((m = x.match(/^この効果で(.*?)(?:スピリット|ブレイヴ)?(?:を疲労させた|を手札に戻した|が召喚された)(?:時|とき)、(.+)$/))) {
    const d = m[1].replace(/^(?:自分|相手)の/, "").replace(/(?:自分|相手)の$/, ""), f = d ? parseDesc(d) : {}, r = sentence(m[2]);
    if (!f || !r || r.some(t => t.op === "note")) return null;
    return [{op: "ifdid"}].concat(Object.keys(f).length ? [{op: "if", c: {t: "sel_f", f}, skip: r.length}] : [], r);
  }
  // EX13-09：「このスピリットの【粉砕】で（バースト効果を持つ）カードを破棄した時、Y」（部品 funsai_has の burst。推定：【粉砕】を先に処理したときだけ）
  if ((m = x.match(/^このスピリットの【粉砕】でバースト効果を持つカードを破棄した(?:時|とき)、(.+)$/))) { const r = sentence(m[1]); return r && [{op: "if", c: {t: "funsai_has", burst: true}, skip: r.length}].concat(r); }
  // EX13-12：部品 blockTapped の afCostLeSelf（アタックしているスピリットのコストがこのスピリットのコスト以下）
  if (/^このスピリットは、?このスピリットのコスト以下の相手のスピリットすべてを疲労状態でブロックできる$/.test(x)) return [{op: "flag", tgt: "self", k: "blockTapped", afCostLeSelf: true, dur: "static"}];
  // PX13-01〜05：相手の効果で手札かデッキに戻るとき、回復状態でフィールドに残る（部品 noOpBounce・noOpDeck に bounceStayUp）
  if (/^このスピリットは、?相手の効果で手札かデッキに戻るとき、回復状態で(?:自分の)?フィールドに残る$/.test(x)) return [{op: "flag", tgt: "self", k: "noOpBounce", dur: "static"}, {op: "flag", tgt: "self", k: "noOpDeck", dur: "static"}, {op: "flag", tgt: "self", k: "bounceStayUp", dur: "static"}];
  // PX13-03：決まり noAtkTrig（スピリットすべての『アタック時』効果は発揮しない）
  if (/^スピリットすべての『(?:このスピリットの)?アタック時』効果は発揮しない$/.test(x)) return [{op: "flag", tgt: "rule", who: "both", k: "noAtkTrig", dur: "static"}];
  // PX13-04：決まり noFreeFxSummon（効果でコストを支払わずにスピリットを召喚できない。バースト効果も効果に含む）
  if (/^お互い、効果\/バースト効果によってコストを支払わずにスピリットを召喚できない$/.test(x)) return [{op: "flag", tgt: "rule", who: "both", k: "noFreeFxSummon", dur: "static"}];
  // SJ13-03
  if (/^BPを比べ破壊した相手のスピリットのコアと、このスピリットのアタックによって減る相手のライフのコアすべては、相手のリザーブではなく相手のトラッシュに置かれる$/.test(x)) return [{op: "flag", tgt: "self", k: "bpKillCoreTrash", dur: "battle"}, {op: "flag", tgt: "self", k: "lifeToTrash", dur: "battle"}];
  // X13-15：相手が選ぶ（推定：相手はリザーブにコアがあれば置く）
  if (/^相手は、相手のリザーブからコア1個を相手のライフに置ける$/.test(x)) return [{op: "rsvmove", who: "op", n: 1, to: "life"}];
  if (/^この効果で相手のライフにコアが置かれた(?:時|とき)、自分は、自分のリザーブからコア1個を自分のライフに置ける$/.test(x)) return [{op: "ifdid"}, {op: "may", what: "自分のリザーブのコア1個を自分のライフに置く"}, {op: "rsvmove", who: "me", n: 1, to: "life"}];
  // SJ13-24：「〜いるとき、Y」＝「〜いるなら、Y」
  if ((m = x.match(/^(.+?いる)とき、(.+)$/)) && parseCond(m[1])) return sentence(`${m[1]}なら、${m[2]}`);
  // X13-16：「Aの間/Bの間、Y」＝A か B のあいだ
  if ((m = x.match(/^([^、\/]+?)間\/([^、\/]+?)間、(.+)$/))) { const a = parseCond(m[1]), b = parseCond(m[2]), r = sentence(m[3]); return a && b && r && [{op: "if", c: {t: "or", a, b}, skip: r.length}].concat(r); }
  if ((m = x.match(/^(.+?)のとき、(このスピリットカードを召喚する)$/))) { const c = parseCond(m[1]), r = sentence(m[2]); return c && r && [{op: "if", c, skip: r.length}].concat(r); }
  // X13-05
  if (/^このスピリットは、?(?:合体)?条件を無視して合体できる$/.test(x)) return [{op: "flag", tgt: "self", k: "fuseAnyCond", dur: "static"}];
  // X13-03
  if (/自分のリザーブにあるコア/.test(x)) return sentence(x.replace(/自分のリザーブにあるコア/g, "自分のリザーブのコア"));
  // X13-04：「Xを疲労させることで▷このスピリットをBP+（疲労させたスピリットのBP）する」（部品 bp の dBpOf sel）
  if ((m = x.match(/^(.+?)を疲労させることで▷このスピリットをBP\+(?:（疲労させたスピリットのBP）|疲労させたBP)する$/))) { const r = sentence(`${m[1]}を疲労させることで▷このスピリットをBP+1000する`); if (!r) return null; const sel = r.find(t => t.op === "sel"); if (sel) sel.f = Object.assign({}, sel.f, {state: "up", notSelf: true}); const b = r[r.length - 1]; if (!b || b.op !== "bp") return null; r[r.length - 1] = {op: "bp", tgt: "self", dBpOf: "sel", dur: "battle"}; return r; }
  // X13-14：「Xを破壊することで▷Y。ただし、『破壊時』効果は発揮されない」（body で書き換えた文。act destroy の noTrig）
  if ((m = x.match(/^(.+?)を破壊時効果なしで破壊する$/))) { const r = sentence(`${m[1]}を破壊する`); if (!r) return null; const d = r.find(t => t.op === "act" && t.what === "destroy"); if (!d) return null; d.noTrig = true; return r; }
  // X13-13：指定してアタックする（できる、ではなく必ず）
  if ((m = x.match(/^(.*?)相手の(.*?)スピリット1体を指定し、そのスピリットにアタックする$/))) { const r = sentence(`${m[1]}相手の${m[2]}スピリット1体を指定し、そのスピリットにアタックできる`); if (r && r[0] && r[0].op === "sel") { r[0] = Object.assign({}, r[0], {upto: false}); return r; } return null; }
  // X13-17：部品 burstForce の likeSel（戻したスピリットのコスト以下で同じ色のバースト）
  if (/^戻したスピリットのコスト以下で同じ色の自分のバーストを、?バースト条件を無視して発動する$/.test(x)) return [{op: "burstForce", likeSel: true}];
  // X13-11 ソードディスティニー（body で【剣運命】にまとめた文）
  if ((m = x.match(/^【剣運命】(.+)$/))) { const f = parseDesc(m[1]); if (!f) return null;
    const r = [{op: "sel", who: "me", type: "spirit", n: 1, upto: false, chooser: "me", f: Object.assign({}, f, {battling: true})}, {op: "ifdid"}, {op: "flag", tgt: "sel", k: "brave2", dur: "battle"}, {op: "selSave"}, {op: "hsel", f: {brave: true}, type: "spirit", n: 1, upto: false}, {op: "summon", tgt: "sel", how: "召喚", free: true, fuse: "sel0", noTrig: true}, {op: "ifdid"}, {op: "delay", ev: "battle_end", dur: "battle", free: true, steps: [{op: "braveOff"}], text: "この効果で召喚したブレイヴは、バトル終了時に破壊される"}];
    return [{op: "if", c: {t: "uses_lt", key: "t1:剣運命", n: 1}, skip: r.length + 1}].concat(r, [{op: "useMark", key: "t1:剣運命"}]); }
  return null;
}
// @@ERA5-2013-END
// @@ERA6-UNIT-BEGIN 6期 BSC18（2026-12-18）：【マイユニット】と【歌】を持つマジックカード（フィールドに置いたもの）
function sentence6u(x) {
  let m;
  // 【マイユニット】のコスト：「系統：「詩姫」を持つ回復状態の自分のスピリットN体をこのスピリットの右隣/両隣に並べる」（部品 myunit。盤面の並びは持たないので、選ぶだけ。疲労はさせない（未確認））
  if ((m = x.match(/^(.*?)回復状態の自分のスピリット(\d+)体をこのスピリットの(?:右隣|両隣)に並べる$/))) { const f = parseDesc(m[1]); if (!f) return null; return [{op: "sel", who: "me", type: "spirit", n: +m[2], upto: false, chooser: "me", f: Object.assign(f, {state: "up", notSelf: true})}, {op: "myunit"}]; }
  // 「【マイユニット】で「X」/系統：「Y」を持つスピリットを並べた時、Z」（部品 myunitWhen：このアタックの【マイユニット】で並べたスピリットに合うものがあれば Z）
  if ((m = x.match(/^【マイユニット】で(.+?)を並べた(?:時|とき)、(.+)$/))) { const d = m[1].replace(/スピリット$/, ""), f = parseDesc(d) || (/^「[^」]+」$/.test(d) ? {names: [d.slice(1, -1)]} : null); const r = f && sentence(m[2]); if (!r) return null; return [{op: "myunitWhen", f, steps: r.map(t => t.op === "flag" && t.tgt === "self" && t.dur === "static" ? Object.assign({}, t, {dur: "battle"}) : t)}]; }  // アタック時に起きる効果なので、このバトルの間
  // 「（このバトル中、）アタックしている自分のスピリットは/に/を、Y」（【マイユニット】で並べたスピリットの効果。アタックしているスピリットを選んで Y）
  if ((m = x.match(/^(?:(このバトル中|このターン中)、)?アタックしている自分のスピリット(は、?|に|を、?)(.+)$/))) {
    const dur = m[1] === "このターン中" ? "turn" : "battle", ATK = {op: "sel", who: "me", type: "spirit", all: true, chooser: "me", f: {battle: "アタック"}};
    let r = null, mm;
    if (m[2] === "に" && (mm = m[3].match(/^([赤紫緑白黄青])のシンボル1つを追加する$/))) return [ATK, {op: "flag", tgt: "sel", k: "sym", v: mm[1], dur}];
    if (m[2].startsWith("を") && /^相手は可能なら(?:(?:⟦両⟧)?スピリット(?:\/アルティメット)?で)?ブロックする$/.test(m[3])) return [ATK, {op: "flag", tgt: "sel", k: "forceBlock", v: {bf: {}}, dur}];
    if (m[2].startsWith("は") && (mm = m[3].match(/^(.*?)相手の(.*?)スピリット1体を指定し、そのスピリットにアタックできる$/))) { r = sentence(`${mm[1]}相手の${mm[2]}スピリット1体を指定し、そのスピリットにアタックできる`); if (!r) return null; return r.map(t => t.op === "designate" ? Object.assign({}, t, {atk: true}) : t); }
    if (m[2].startsWith("は")) { r = sentence("このスピリットは" + m[3]); if (!r || !r.length || !r.every(t => t.op === "flag" && t.tgt === "self")) return null; return [ATK].concat(r.map(t => Object.assign({}, t, {tgt: "sel", dur: t.dur === "static" ? dur : t.dur}))); }
    return null;
  }
  // 【歌】を持つマジックカード（フィールドに置いたもの＝pl.stay）
  if ((m = x.match(/^(自分|相手)のフィールドにある【歌】を持つマジックカード1枚を破棄する$/))) return [{op: "song", act: "discard", who: WHO[m[1]]}];
  if ((m = x.match(/^自分のフィールド\/トラッシュにある【歌】を持つマジックカード1枚を手札に戻す$/))) return [{op: "song", act: "hand", who: "me", trash: true}];
  if ((m = x.match(/^【歌】を持つマジックカードが自分のフィールドにある(?:とき|なら)、(?:さらに、)?(.+)$/))) { const r = sentence(m[1]); if (!r) return null; return [{op: "if", c: {t: "song_on", who: "me"}, skip: r.length}].concat(r); }
  if ((m = x.match(/^【歌】を持つマジックカードが自分のフィールドにある間、(.+)$/))) { const r = sentence(m[1]); if (!r || !r.every(t => t.op === "flag")) return null; return [{op: "if", c: {t: "song_on", who: "me"}, skip: r.length}].concat(r); }  // 常在の効果は staticActive が if を見る
  return null;
}
// @@ERA6-UNIT-END
// @@ERA6-REST-BEGIN 6期の残り（BS24〜BS30・BSC・SD・P14 ほか。2026-12-18 v5.64〜）
const BURST_KILL = "相手による自分のスピリット破壊後";
function sentence6x(x) {
  let m;
  // BS26-056 ほか【トリガーカウンター】■「ヒットしたカードが〜ならガードとする」：相手の Uトリガーをガードにする（engine.js uguardIt）
  if (/^ガードとする$/.test(x)) return [{op: "uguardIt"}];
  if (/^自分のスピリットのコア1個をこのスピリットに置くことで▷このスピリットをBP\+(\d+)する$/.test(x)) { const d = +x.match(/BP\+(\d+)/)[1]; return [{op: "sel", who: "me", type: "spirit", n: 1, upto: true, chooser: "me", f: {notSelf: true, spu: true}}, {op: "movecore", n: 1, from: "sel", to: "self"}, {op: "ifdid"}, {op: "bp", tgt: "self", d, dur: "turn"}]; }  // 6期 SD19-X01
  if ((m = x.match(/^自分の\[([^\]]+)\]1体を回復させ、(このスピリットは.+)$/))) { const b = sentence("このターン中、" + m[2]); if (b) return [{op: "sel", who: "me", type: "spirit", n: 1, upto: false, chooser: "me", f: {nameIn: [m[1]]}}, {op: "act", what: "untap", tgt: "sel"}].concat(b); }  // 6期 SJ14-20
  if (/^(?:その後、)?このターン中、自分のスピリットすべては疲労状態でブロックできる$/.test(x)) return [{op: "flag", tgt: "all", who: "me", k: "blockTapped", f: {}, dur: "turn"}];  // 6期 BSC18-003
  if ((m = x.match(/^自分はデッキから(\d+)枚ドローし、(.+)$/))) { const r = sentence(m[2]); if (r && !r.some(t => t.op === "note")) return [{op: "draw", n: +m[1]}].concat(r); }  // 6期 BSC18-037
  if ((m = x.match(/^(?:その中の)?カード名に「([^」]+)」か「([^」]+)」と入っているスピリットカード1枚を手札に加える$/))) return [{op: "pick", f: {anyOf: [{nameHas: m[1]}, {nameHas: m[2]}]}, type: "spirit", n: 1, upto: false, to: "hand"}];  // 6期 BSC19-044
  if ((m = x.match(/^その中の((?:\[[^\]]+\]と?)+)すべてを手札に加える$/))) return [{op: "pick", f: {nameIn: m[1].match(/\[([^\]]+)\]/g).map(t => t.slice(1, -1))}, type: null, n: 99, upto: true, to: "hand"}];  // 6期 BSC19-041
  if ((m = x.match(/^(?:この効果発揮後、)?自分のトラッシュにある(カード名に「[^」]+」と入っている)スピリットカードを、?好きなだけ手札に戻す$/))) { const f = parseDesc(m[1]); if (f) return [{op: "tsel", f, type: "spirit", n: 99, upto: true}, {op: "act", what: "bounce", tgt: "sel"}]; }  // 6期 BSC19-047
  if ((m = x.match(/^この効果で(カード名に「[^」]+」と入っている)スピリットが回復した(?:とき|時)、(.+)$/))) { const f = parseDesc(m[1]), r = sentence(m[2]); if (f && r) return [{op: "if", c: {t: "sel_fc", f}, skip: r.length}].concat(r); }  // 6期 BSC19-049
  if ((m = x.match(/^回復したスピリットが合体しているスピリットのとき、さらに、(.+)$/))) { const r = sentence(m[1].replace(/そのスピリット/, "それ")); if (r) return [{op: "if", c: {t: "sel_fc", f: {fused: true}}, skip: r.length}].concat(r); }  // 6期 SJ14-19
  if ((m = x.match(/^(?:Uトリガーがヒットした(?:とき|時)、)?自分のデッキを上から(\d+)枚まで好きなだけオープンする$/))) return [{op: "open", n: +m[1]}];  // 6期 SD27-X02（推定：枚数は選ばず上限まで）
  if (/^このターン中、この効果で回復した(?:⟦極⟧スピリット|アルティメット)すべてのUトリガーは発揮しない$/.test(x)) return [{op: "flag", tgt: "sel", k: "noUtrig", dur: "turn"}];  // 6期 SD28-015
  if ((m = x.match(/^ヒットしたUトリガー1回につき、バトルしていない相手のスピリット1体を手札に戻す$/))) return [{op: "count", what: "uhit", per: 1}, {op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {notBattling: true}, mult: true}, {op: "act", what: "bounce", tgt: "sel", mult: true}];  // 6期 CP14-X12
  if ((m = x.match(/^その中の「([^」]+)」\/「([^」]+)」1枚を(?:自分の)?手札に加える$/))) return [{op: "pick", f: {anyOf: [{nameHas: m[1]}, {nameHas: m[2]}]}, type: null, n: 1, upto: false, to: "hand"}];  // 6期 BSC16-006
  if ((m = x.match(/^疲労状態の(⟦両⟧)?スピリット1体を指定し、その(?:⟦両⟧)?スピリットにアタックできる$/))) return [{op: "sel", who: "op", type: "spirit", n: 1, upto: true, chooser: "me", f: Object.assign({state: "tapped"}, m[1] ? {spu: true} : {})}, {op: "designate"}];  // 6期 BS30-057
  if ((m = x.match(/^この効果でこのスピリットを疲労させた(?:とき|時)、(.+)$/))) { const r = sentence(m[1]); if (r) return r; }  // 6期 BS30-037（疲労はコストなので、ここまで来れば疲労させている）
  if ((m = x.match(/^この効果で戻した(?:⟦[両極]⟧)?スピリット1体につき、(.+)$/))) { const r = sentence(m[1]); if (r && !r.some(t => t.op === "note")) return [{op: "count", what: "sel", per: 1}].concat(r.map(t => Object.assign({mult: true}, t))); }  // 6期 BS30-X03
  if ((m = x.match(/^指定した(⟦[両極]⟧)スピリットにブロックされた(?:とき|時)、(.+)$/))) { const r = sentence(m[2]); if (r) return [{op: "delay", ev: "blocked", tgt: "self", dur: "battle", byF: m[1] === "⟦極⟧" ? {ult: true} : {spu: true}, steps: r}]; }  // 6期 BS30-X01（推定：指定したかは見ず、⟦極⟧にブロックされたら）
  if ((m = x.match(/^自分のデッキを上から(\d+)枚破棄し、(自分のトラッシュにある.+)$/))) { const a = sentence(`自分のデッキを上から${m[1]}枚破棄する`), b = sentence(m[2].replace(/カードを、コストを支払わずに好きなだけ召喚できる$/, "カードを好きなだけ、コストを支払わずに召喚できる")); if (a && b) return a.concat(b); }  // 6期 BS30-012
  if ((m = x.match(/^自分の(?:アルティメット|⟦極⟧スピリット)カードを召喚する(?:とき|時)、このスピリットを(\d+)体として、召喚条件に数えることができる$/))) return [{op: "flag", tgt: "self", k: "countAs", v: +m[1], ultCond: true, dur: "static"}];  // 6期 BS30-007
  if (/^ただし、(?:それらの)?『?召喚時』?効果は発揮されない$/.test(x)) return [{op: "summonNoTrig"}];  // body が前の召喚に noTrig を付ける
  if (/^このヒット効果でBP0になったスピリット1体を破壊する$/.test(x)) return [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {bpMax: 0}}, {op: "act", what: "destroy", tgt: "sel"}];  // 6期 BS29-049
  if (/^このスピリットのUトリガーを発揮できる$/.test(x)) return [{op: "may", what: "このスピリットのUトリガーを発揮する"}, {op: "selfUtrig"}];  // 6期 BS29-042・BS30-054
  if ((m = x.match(/^このスピリットのUトリガーを発揮させないことで▷(?:さらに、)?(.+)$/))) { const r = sentence(m[1]); return r && [{op: "may", what: "このバトルでこのスピリットのUトリガーを発揮させない"}, {op: "flag", tgt: "self", k: "noUtrig", dur: "battle"}].concat(r); }  // 6期 BS29-055・059
  if ((m = x.match(/^その相手の(⟦[両極]⟧)?スピリットすべてを指定する$/))) return [{op: "sel", who: "op", type: "spirit", all: true, f: m[1] === "⟦両⟧" ? {spu: true} : m[1] ? {ult: true} : {}}];  // 6期 BS29-044
  if ((m = x.match(/^(?:ターンに1回、)?フィールドにある(.*?)自分のブレイヴ1つの『召喚時』効果を発揮できる$/))) { const f = parseDesc(m[1]); if (f) { const r = [{op: "sel", who: "me", type: "spirit", n: 1, upto: true, chooser: "me", f: {anyOf: [Object.assign({brave: true}, f), Object.assign({fused: true, spu: true}, f.fam ? {braveFam: f.fam} : {})]}}, {op: "braveTrig", trig: "summon", one: true}]; if (/^ターンに1回/.test(x)) { const key = "t1:braveSummon"; return [{op: "if", c: {t: "uses_lt", key, n: 1}, skip: r.length + 1}].concat(r, [{op: "useMark", key}]); } return r; } }  // 6期 BS29-032
  if ((m = x.match(/^自分の(⟦極⟧)スピリットに直接合体するように召喚した(?:とき|時)、(.+)$/))) { const r = sentence(m[2]); if (r) return [{op: "if", c: {t: "brave_fused"}, skip: r.length}].concat(r); }  // 6期 BS29-057（アルティメットへの直接合体）
  // 6期 BS29-019・025・039：フィールドにある（スピリット状態か、合体しているスピリットの）ブレイヴ1つを合体させる
  if ((m = x.match(/^フィールドにある(.*?)自分のブレイヴ1つを、(合体していないこのスピリット|自分の合体していない(⟦[両極]⟧)?スピリット)に合体(させる|できる|させることで▷(.+))$/))) {
    const f = parseDesc(m[1]), r = m[5] ? sentence(m[5]) : [];
    if (f && r) { const self = m[2] === "合体していないこのスピリット", g = Object.assign({fused: false}, m[3] === "⟦両⟧" ? {spu: true} : m[3] ? {ult: true} : {});
      return [{op: "sel", who: "me", type: "spirit", n: 1, upto: true, chooser: "me", f: {anyOf: [Object.assign({brave: true}, f), Object.assign({fused: true, spu: true}, f.fam ? {braveFam: f.fam} : {})]}}, Object.assign({op: "fuseTo", from: "sel"}, self ? {to: "self"} : {f: g, upto: true})].concat(r.length ? [{op: "ifdid"}].concat(r) : []); } }
  if ((m = x.match(/^(?:このバトル中、)?(?:このスピリットが)?BP(?:を比べ|比べで)このスピリットだけが破壊された(?:とき|時)、(.+)$/))) { const r = sentence(m[1]); return r && [{op: "delay", ev: "bp_lose", tgt: "self", dur: "battle", steps: r}]; }  // 6期 BS29-056
  if ((m = x.match(/^バトルした相手の(⟦[両極]⟧)?スピリット(\d+)体を(.+)$/))) { const r = sentence(`相手の${m[1] || ""}スピリット${m[2]}体を${m[3]}`); if (r && r[0].op === "sel") { r[0].f = Object.assign({}, r[0].f, {battle: "バトル"}); return r; } }  // 6期 BS29-056
  if ((m = x.match(/^(自分のライフが\d+以下なら、)?コスト合計(\d+)まで(相手の(?:⟦両⟧)?スピリット)を(デッキの下に戻す|破壊する|手札に戻す)$/))) { const r = sentence(`コスト合計${m[2]}まで、${m[3]}を好きなだけ${m[4]}`); const c = m[1] ? parseCond(m[1].replace(/なら、$/, "")) : null; return r && (!m[1] || c) ? (c ? [{op: "if", c, skip: r.length}] : []).concat(r) : null; }  // BS28-X02
  if (/^このヒット効果はゲーム中に1回しか発揮しない$/.test(x)) return [{op: "hitOnceGame"}];  // BS28-065
  if ((m = x.match(/^それがカード名に「([^」]+)」と入った(スピリット|ネクサス)カードのとき、コストを支払わずに(召喚|配置)できる$/))) return sentence(`その中のカード名に「${m[1]}」と入っている${m[2]}カード1枚をコストを支払わずに${m[3]}できる`);  // BS28-068（オープンした1枚）
  if ((m = x.match(/^(?:その後、)?自分のスピリット(\d+)体の【毒刃】を発揮させる$/))) return [{op: "sel", who: "me", type: "spirit", n: +m[1], upto: true, chooser: "me", f: {kw: "毒刃"}}, {op: "runkw", of: "sel", kw: "毒刃"}];  // BS28-017・074（【毒刃】を持つスピリットを選び、その【毒刃】を発揮させる）
  if (/^ただし、すでに同じカード名の自分の⟦極⟧スピリットがいるときは召喚できない$/.test(x)) return [{op: "pickMod", f: {notNameOnField: true}}];  // BS27-006（直前の pick に足す：parseFace の後処理）
  if (/^この効果で相手のトラッシュに⟦両⟧スピリットカードが1枚以上置かれた時、このスピリットを回復させる$/.test(x)) return [{op: "if", c: {t: "or", a: {t: "milled_f", kind: "spirit"}, b: {t: "milled_f", kind: "ultimate"}}, skip: 1}, {op: "act", what: "untap", tgt: "self"}];  // BS27-X08
  if (/^【トリガーカウンター】で自分の手札にあるブレイヴカードを召喚する時、コストを支払わずに召喚できる$/.test(x)) return [{op: "flag", tgt: "rule", who: "me", k: "tcFree", brave: true, dur: "static"}];  // BS26-066
  if ((m = x.match(/^(.+?)、召喚条件を無視して、(.+召喚(?:する|できる))$/))) { const r = sentence(m[1] + "、" + m[2]); const i = r ? r.findIndex(t => t.op === "summon") : -1; if (i >= 0) { r[i] = Object.assign({}, r[i], {noCond: true}); return r; } }  // BS26-075 ほか「召喚条件を無視して」（engine.js ultCondOk s.noCond）
  if (/^戻した(?:ブレイヴ|スピリット)?カード1枚につき、相手のスピリット1体を指定する$/.test(x)) return [{op: "count", what: "sel", per: 1}, {op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {}, mult: true}];  // BS26-016（戻した数だけ指定する）
  if (/^この効果でスピリットが消滅した時、そのスピリットをデッキの上に戻すことができる$/.test(x)) return [{op: "if", c: {t: "sel_gone"}, skip: 2}, {op: "may", what: "消滅したそのスピリットをデッキの上に戻す"}, {op: "act", what: "deck_top", tgt: "sel", fromTrash: true}];  // BS26-014
  if ((m = x.match(/^それが([赤紫緑白黄青])のスピリットカード\/ブレイヴカードなら、(.+)$/))) { const r = sentence(m[2]); return r && [{op: "if", c: {t: "milled_f", kind: "spirit", f: {color: m[1]}}, skip: r.length}].concat(r); }  // BS26-013（破棄した1枚）
  if ((m = x.match(/^その中の(.*?)(スピリット|ブレイヴ)カードを好きなだけ手札に加える$/))) return sentence(`その中の${m[1]}${m[2]}カード好きなだけを手札に加える`);  // BS26-008
  // BS26-060：このバトル中、〜相手のアルティメットは効果すべてを失う（flag silence）
  if ((m = x.match(/^このバトル中、(.*?)相手の(⟦極⟧)?スピリットは効果すべてを失う$/))) { const f = parseDesc(m[1]); if (f) { if (m[2]) f.ult = true; return [{op: "sel", who: "op", type: "spirit", all: true, f}, {op: "flag", tgt: "sel", k: "silence", dur: "battle"}]; } }
  if ((m = x.match(/^(?:さらに、)?(ヒットしたカードが.+?)(?:なら|のとき)、?ガードとする$/))) { const c = parseCond(m[1]); return c && [{op: "if", c, skip: 1}, {op: "uguardIt"}]; }
  // BS25-030：このスピリットのコアすべてを自分のトラッシュ/リザーブに置く
  if ((m = x.match(/^このスピリットのコアすべてを(?:自分の)?(リザーブ|トラッシュ)に置く$/))) return [{op: "rmcore", tgt: "self", until: 0, to: m[1] === "リザーブ" ? "reserve" : "trash", keepSoul: false}];
  // BS25-031：【連鎖】の書き換えで残った「ステップ開始時、」（見出しの期間の続き）
  if ((m = x.match(/^自分の([赤紫緑白黄青])シンボルがあるなら、ステップ開始時、(.+)$/))) return sentence("自分の" + m[1] + "シンボルがあるなら、" + m[2]);
  // BS25-X05：「バトル解決時に、〜」：バトル終了時に行う（近似。バトル解決とバトル終了の間の効果は見ない）
  if ((m = x.match(/^バトル解決時に、(.+)$/))) { const r = sentence(m[1]); return r && !r.some(t => t.op === "note") && [{op: "delay", ev: "battle_end", tgt: "self", free: true, dur: "battle", steps: r}]; }
  // BS24-003：BP5000以下のスピリットの破壊では、お互いは［相手による自分のスピリット破壊後］のバーストを発動できない
  if ((m = x.match(/^BP(\d+)以下のスピリットの破壊では、(お互い|相手|自分)はバースト条件が\[相手による自分のスピリット破壊後\]のバーストを発動できない$/))) return [{op: "flag", tgt: "rule", who: {お互い: "both", 相手: "op", 自分: "me"}[m[2]], k: "noBurstCond", v: BURST_KILL, killBpMax: +m[1], dur: "static"}];
  // BS24-099：〜を破壊する。この効果では、相手はバースト条件が［…］のバーストを発動できない
  if ((m = x.match(/^(.+?)を破壊後バーストなしで破壊する$/))) { const r = sentence(m[1] + "を破壊する"); if (!r || r[r.length - 1].op !== "act" || r[r.length - 1].what !== "destroy") return null; r[r.length - 1] = Object.assign({}, r[r.length - 1], {noBurstCond: BURST_KILL}); return r; }
  // BS24-008/019：アルティメット以外の自分の「BP破壊効果」/「コア除去効果」（killBpPlus はもともとスピリット・マジックの効果だけ）
  if ((m = x.match(/^(?:【強化】)?(?:アルティメット|⟦極⟧スピリット)以外の(自分の「(?:BP破壊効果|コア除去効果|BP-効果)」.+)$/))) { const r = sentence(m[1]); if (!r || r.length !== 1 || r[0].op !== "flag") return null; return r[0].k === "kyoka" ? [Object.assign({}, r[0], {notUlt: true})] : r; }  // BS25-035「BP-効果」も
  // BS24-012：（相手の）手元に置いてあるカードN枚を破棄する
  if ((m = x.match(/^(相手|自分)の手元に置いてあるカード(\d+)枚を破棄する$/))) return [{op: "temoto", act: "discard", who: m[1] === "相手" ? "op" : "me", n: +m[2]}];
  // BS24-023：相手が選んで疲労させる。自分のアルティメットがいれば自分で指定する
  if (/^相手が選ぶ相手のスピリット1体を疲労させる・極なら自分で指定$/.test(x)) return [{op: "if", c: {t: "count", who: "me", type: "spirit", f: {ult: true}, min: 1}, skip: 3}, {op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {}}, {op: "act", what: "tap", tgt: "sel"}, {op: "jump", n: 2}, {op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "op", f: {}}, {op: "act", what: "tap", tgt: "sel"}];
  // BS24-043：自分の[A]/[B]/…が1体ずついる間、Y
  if ((m = x.match(/^自分の((?:\[[^\]]+\]\/?)+)が1体ずついる間、(.+)$/))) { const names = m[1].match(/\[([^\]]+)\]/g).map(t => t.slice(1, -1)), r = sentence(m[2]); return r && [{op: "if", c: {t: "names_each", names}, skip: r.length}].concat(r); }
  // BS24-056：相手のスピリット1体を指定し、このターン中、可能ならそれでブロックさせる
  if (/^相手のスピリット1体を指定し、このターン中、可能ならそれでブロックさせる$/.test(x)) return [{op: "sel", who: "op", type: "spirit", n: 1, upto: true, chooser: "me", f: {}}, {op: "flag", tgt: "sel", k: "mustBlockMe", dur: "turn"}];
  // BS24-064：自分のアルティメットのコア1個を自分のライフに置ける
  if ((m = x.match(/^自分の⟦極⟧スピリットのコア(\d+)個を自分のライフに置(く|ける)$/))) return (m[2] === "ける" ? [{op: "may", what: "自分のアルティメットのコアをライフに置く"}] : []).concat([{op: "sel", who: "me", type: "spirit", n: 1, upto: false, chooser: "me", f: {ult: true}}, {op: "rmcore", tgt: "sel", n: +m[1], to: "life"}]);
  // BS24-072/073：このターン中、このスピリットは、（Uトリガーで）トラッシュに置いたカードのコスト以下の相手のスピリットにブロックされず、Y
  if ((m = x.match(/^このターン中、このスピリットは、トラッシュに置いたカードのコスト以下の相手のスピリットにブロックされず、(.+)$/))) { const r = sentence(m[1]); return r && [{op: "flag", tgt: "self", k: "unblockBy", by: {costMaxU: true}, dur: "turn"}].concat(r); }
  // BS24-084：この効果でマジックカードが破棄されるたび、Y（破棄したマジックカード1枚につき）
  if ((m = x.match(/^この効果でマジックカードが破棄されるたび、(.+)$/))) { const r = sentence(m[1]); return r && r.length === 1 && r[0].n != null && [{op: "count", what: "milledKind", kind: "magic", per: 1}, Object.assign({}, r[0], {mult: true})]; }
  // BS24-092：増えたカードの枚数だけ、相手の手札を破棄する
  if (/^増えたカードの枚数だけ、相手の手札を破棄する$/.test(x)) return [{op: "count", what: "evN", per: 1}, {op: "hand", who: "op", n: 1, mult: true, to: "trash"}];
  // BS24-098：手札に加えたカードが「X」なら、Y
  if ((m = x.match(/^手札に加えたカードが「([^」]+)」なら、(.+)$/))) { const r = sentence(m[2]); return r && [{op: "if", c: {t: "picked_name", name: m[1]}, skip: r.length}].concat(r); }
  // BS24-094：自分のマジックの効果でドローするとき、このネクサスを疲労させることで▷ドロー枚数を倍にする
  if (/^自分のマジックの効果でドローする(?:とき|時)、このネクサスを疲労させることで▷ドロー枚数を倍にする$/.test(x)) return [{op: "flag", tgt: "rule", who: "me", k: "drawDoubleTap", dur: "static"}];
  // BS24-103：（〜なら、）バトル終了時、トラッシュにあるこのマジックカードは手札に戻る
  if (/^バトル終了時、トラッシュにあるこのマジックカードは手札に戻る$/.test(x)) return [{op: "delay", ev: "battle_end", tgt: "self", free: true, dur: "battle", steps: [{op: "act", what: "bounce", tgt: "sel"}]}];
  // BS24-X07：自分の手札にある/手元に置いてあるマジックカード1枚を、フラッシュタイミングでコストを支払わずに使用できる
  if (/^自分の手札にある\/手元に置いてあるマジックカード1枚を、フラッシュタイミングでコストを支払わずに使用できる$/.test(x)) return [{op: "may", what: "手札のマジックカード1枚をコストを支払わずに使う"}, {op: "hsel", f: {}, type: "magic", n: 1, upto: true}, {op: "usemagic", timing: "flash"}];
  // BS24-027：自分の分身スピリットすべてのLv1BPをNとして扱う
  if ((m = x.match(/^自分の分身スピリットすべてのLv1BPを(\d+)として扱う$/))) return [{op: "flag", tgt: "all", who: "me", k: "lv1BpAs", f: {fam: ["分身"]}, v: +m[1], dur: "static"}];
  return null;
}
function parseEvent6x(c) {
  let m;
  if (/^このスピリットがこのスピリットよりBPの低い相手の(?:⟦両⟧)?(?:相手の)?スピリットにブロックされた$/.test(c)) return {ev: "blocked", subj: "self", byF: {bpLeSelf: true, bpLt: true, spu: true}};  // BS26-008（BP の低い＝より小さい。engine.js byF.bpLt）
  if (/^自分の⟦極⟧スピリットの「デッキ破棄効果」で、?マジックカードが破棄された$/.test(c)) return {ev: "milled", subj: "opp", byWho: "me", kindIn: "magic", srcUlt: true};  // BS24-056・078
  if (/^自分の「コア除去効果」で相手の(?:⟦両⟧)?スピリットが消滅した$/.test(c)) return {ev: "vanished", subj: "op", byMe: true};  // BS24-064
  if ((m = c.match(/^自分のライフが減って((?:\d\/?)+)になった$/))) return {ev: "life_lost", subj: "me", lifeIn: m[1].split("/").map(Number)};  // BS24-089
  if (/^相手の手札が増えた$/.test(c)) return {ev: "hand_added", subj: "opp"};  // BS24-092
  if ((m = c.match(/^相手の「デッキ破棄効果」で自分のデッキから(⟦極⟧スピリット|マジック|スピリット|ネクサス|ブレイヴ)カードが破棄された$/))) return {ev: "milled", subj: "me", byWho: "op", kindIn: {"⟦極⟧スピリット": "ultimate", "マジック": "magic", "スピリット": "spirit", "ネクサス": "nexus", "ブレイヴ": "brave"}[m[1]]};  // BS25-054
  return null;
}
// @@ERA6-REST-END
// @@BS37-BEGIN（7期 BS37：2026-12-16。PARTS.md 21章）
function sentence37(x) {
  let m;
  if (!x) return null;
  // 【一騎打】（7期 BS33-004/007/009・BS34-005・BSC22-016）：相手が指定した相手のスピリットとBPを比べ、同じか低いほうを破壊。相手のスピリットだけを破壊したら続きを発揮
  if (/^このスピリットと相手が指定する相手のスピリット1体のBPを比べる$/.test(x)) return [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "op", duel: true, f: {}}, {op: "duel"}];
  if (/^BPが同じか低いスピリットが破壊され、相手のスピリットだけを破壊した(?:時|とき)、次の効果を発揮する$/.test(x)) return [{op: "ifdid"}];
  if ((m = x.match(/^■(.+)$/))) return sentence(m[1]);
  if ((m = x.match(/^自分のデッキの上から(\d+)枚のカードの内容を見て、好きなだけ自分のデッキの下に置き、残りを上に戻す$/))) return [{op: "scry", n: +m[1]}];  // 部品 scry（BS33-064。並べ替えは扱わない）
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットすべてのシンボルを、?((?:[赤紫緑白黄青]){2,})(?:（[^）]*）)?にする$/))) { const f = parseDesc(m[1] + m[2]); if (f) return [{op: "flag", tgt: "all", who: "me", k: "symSet", v: [...m[3]], f, dur: "static"}]; }  // BS33-XX01
  if ((m = x.match(/^(.+?)なら、この効果で相手はバーストを発動できない$/))) { const c = parseCond(m[1]); if (c) return [{op: "if", c, skip: 1}, {op: "battleRule", k: "noBurst", text: "このバトル中、相手はバーストを発動できない"}]; }  // BS33-013（近似：このバトル中）
  if ((m = x.match(/^このターン中、相手はコスト(\d+)以下の(⟦両⟧スピリット|スピリット\/アルティメット|スピリット)(\/ブレイヴ)?を召喚できない$/))) return [{op: "turnRule", r: {k: "noSummonF", who: "op", f: {costMax: +m[1]}, ult: m[2] !== "スピリット", brave: !!m[3]}, text: x}];  // 部品 turnRule noSummonF（BS33-004）
  if ((m = x.match(/^【一騎打】の間、このスピリットをBP\+(\d+)する$/))) return [{op: "flag", tgt: "self", k: "duelBp", v: +m[1], dur: "static"}];
  if (/^自分の【一騎打】で、相手のスピリットを自分が指定できる$/.test(x)) return [{op: "flag", tgt: "rule", who: "me", k: "duelPick", dur: "static"}];
  if ((m = x.match(/^このスピリットは疲労状態でブロックでき、(.+)$/))) { const r = sentence(m[1]); if (r && r.every(t => t.op === "flag")) return [{op: "flag", tgt: "self", k: "blockTapped", dur: "static"}].concat(r); }  // 7期 BS37-047
  if (/^自分の手元にあるこのスピリットカードのシンボルは、?フィールドにあるものとしても扱う$/.test(x)) return [{op: "flag", tgt: "self", k: "symAsField", dur: "static"}];  // 7期 BS37-060・061（engine.js fieldSymbols）
  if (/^相手の効果で自分のライフが減るとき、自分の手元にあるこのスピリットカードを破棄することで▷自分のライフは減らない$/.test(x)) return [{op: "flag", tgt: "self", k: "lifeSaveTemoto", dur: "static"}];  // 7期 BS37-049・055・CP03（engine.js life：手元にあれば自動で使う）
  if ((m = x.match(/^このターン中、(.*?)相手の(⟦[両極]⟧)スピリットのアタックでは、?自分のライフは減ら(?:され)?ない$/))) { const f = parseDesc(m[1] + m[2]); if (f) return [{op: "flag", tgt: "rule", who: "me", k: "lifeGuardF", f, dur: "static"}]; }  // 7期 BS37-041
  if ((m = x.match(/^(相手|自分)の(.*?スピリット\d+体)を(相手|自分)が(破壊する|疲労させる|手札に戻す)$/))) return m[1] === m[3] ? sentence(m[1] === "相手" ? `相手は、相手の${m[2]}を${m[4]}` : `自分の${m[2]}を${m[4]}`) : null;  // 7期 BS37-020「相手のスピリット1体を相手が破壊する」
  if ((m = x.match(/^(.*?の(?:⟦[両極]⟧)?スピリット\d+体)をデッキの上か下に戻す$/))) return sentence(m[1] + "をデッキの下に戻す");  // 7期 BS37-X04：上か下は下にする（近似）
  if (/^それらのカードは手札に加える$/.test(x)) return [{op: "rest", to: "hand"}];  // 開いたカードすべてを手札へ（rest hand）
  if ((m = x.match(/^その中の(.*?)(スピリット|ブレイヴ|マジック|ネクサス)カード1枚か、(.*?)(スピリット|ブレイヴ|マジック|ネクサス)カード1枚を手札に加える$/))) {  // 「AかB」を1枚（f.anyOf）
    const a = PICK7(m[1], m[2], 1, "hand"), b = PICK7(m[3], m[4], 1, "hand"); if (a && b) { a.f = {anyOf: [a.f, b.f]}; if (a.type !== b.type) a.type = null; return [a]; } }
  if (/^このスピリットは手札に戻ることができる$/.test(x)) return [{op: "may", what: "このスピリットを手札に戻す"}, {op: "act", what: "bounce", tgt: "self"}];  // 「そうした時」は ifdid
  if ((m = x.match(/^自分の手札にある、?(.*?)ブレイヴカードと、(.*?)スピリットカード1枚ずつを、?コストを支払わずに召喚できる$/))) {  // ブレイヴ1枚とスピリット1枚（それぞれ任意）
    const a = sentence(`自分の手札にある${m[1]}ブレイヴカード1枚を、コストを支払わずに召喚できる`), b = sentence(`自分の手札にある${m[2]}スピリットカード1枚を、コストを支払わずに召喚できる`); if (a && b) return a.concat(b); }
  if (/^相手の合体スピリットすべての「合体時BP\+」を0として扱い、(.+)$/.test(x)) { const r = sentence(x.replace(/^[^、]*、/, "")); return r && !r.some(t => t.op === "note") ? [{op: "turnRule", r: {k: "noBraveBp", who: "op"}, text: "このターン中、相手の合体スピリットすべての「合体時BP+」を0として扱う"}].concat(r) : null; }
  if (/^相手の合体スピリットすべての「合体時BP\+」を0として扱う$/.test(x)) return [{op: "flag", tgt: "rule", who: "op", k: "noBraveBp", dur: "static"}];  // 既存 noBraveBp
  if ((m = x.match(/^自分の手元(か、?トラッシュ)?(?:にある|の)【アクセル】を持つ(.*?)スピリットカード1枚を手札に戻す(こと)?$/))) { const f = parseDesc(m[2]); if (f) return [{op: "tsel", f: Object.assign({hasAccel: true}, f), type: "spirit", n: 1, upto: false, orTemoto: !!m[1], onlyTemoto: !m[1]}, {op: "temotoReturn"}]; }  // 部品 tsel orTemoto・temotoReturn
  if ((m = x.match(/^自分の手元の【アクセル】を持つ(.*?)スピリットカード(\d+)枚につき、(.+)$/))) { const f = parseDesc(m[1]); if (f) { f.hasAccel = true; f.temoto = true; const r = sentence(m[3]); if (r && !r.some(t => t.op === "note")) return [{op: "count", what: "temoto", per: +m[2], f}].concat(r.map(t => Object.assign({mult: true}, t))); } }  // sentence7 の先の分岐が null を返すときの再掲（「このスピリットをBP+N」）
  if ((m = x.match(/^自分の手元の【アクセル】を持つスピリットカードを、コストを支払わずに好きなだけ召喚できる$/))) return [{op: "hsel", f: {hasAccel: true, temoto: true}, type: "spirit", n: 99, upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: true}];
  if ((m = x.match(/^(相手のスピリットのコア1個を相手のリザーブに置き)、(1枚ドローする)$/))) { const a = sentence(m[1].replace(/置き$/, "置く")), b = sentence(m[2]); if (a && b) return a.concat(b); }
  if ((m = x.match(/^この効果で破棄した(スピリット|マジック|ネクサス|ブレイヴ)カード1枚につき、(.+)$/))) { const r = sentence(m[2]); if (r && !r.some(t => t.op === "note")) return [{op: "count", what: "milledKind", kind: {スピリット: "spirit", マジック: "magic", ネクサス: "nexus", ブレイヴ: "brave"}[m[1]], per: 1}].concat(r.map(t => Object.assign({mult: true}, t))); }  // 部品 count milledKind（7期 BS36-051）
  if ((m = x.match(/^カード名の異なる、カード名に「([^」]+)」と入っているスピリット1体につき、(.+)$/))) { const r = sentence(m[2]); if (r && !r.some(t => t.op === "note")) return [{op: "count", what: "distinctName", per: 1, f: {nameHas: m[1]}}].concat(r.map(t => Object.assign({mult: true}, t))); }  // 部品 count distinctName
  if ((m = x.match(/^(自分|相手)の手札にある(.*?)(スピリット|マジック)カードすべてをコスト\+(\d+)する$/))) { const f = parseDesc(m[2]); return f && [{op: "flag", tgt: "rule", who: m[1] === "相手" ? "op" : "me", k: "costTax", type: m[3] === "マジック" ? "magic" : "spirit", f, v: +m[4], dur: "static"}]; }  // 既存 costTax（v が正＝コスト+N。mult で「〜につき」）
  if ((m = x.match(/^相手の(?:⟦両⟧)?スピリット(?:\/アルティメット)?すべてのコアを、それぞれ(\d+)個だけになるように相手のリザーブに置く$/))) return [{op: "sel", who: "op", type: "spirit", all: true, chooser: "me", f: {}}, {op: "rmcore", tgt: "sel", n: 0, until: +m[1], to: "reserve"}];  // 部品 rmcore until（既存）
  return null;
}
// @@BS37-END
function parseCond7(c) {
  let m;
  if ((m = c.match(/^(自分|相手)の(?:フィールドに)?(?:カード名[:：]「([^」]+)」|\[([^\]]+)\])がある$/))) return {t: "count", who: m[1] === "相手" ? "op" : "me", type: "both", f: {names: [m[2] || m[3]]}, min: 1};  // 7期 BS56-006「自分のカード名：「幻星創られし場所」があるなら」
  if ((m = c.match(/^(?:自分の)?(.*?)創界神ネクサスがある$/))) { const f = m[1] ? parseDesc(m[1]) : {}; if (f) return {t: "count", who: "me", type: "nexus", f: Object.assign(f, {god: true}), min: 1}; }  // 7期 BS45-031 ほか
  if ((m = c.match(/^(自分|相手)が?バーストをセットして(いる|いない)$/))) return {t: "burst_set", who: WHO[m[1]], none: m[2] === "いない"};  // 7期の書き方
  if (c.includes("、") && /^自分のフィールドに[赤紫緑白黄青]のシンボルしかなく、/.test(c)) { const [a1, ...rest] = c.split("、"), c1 = parseCond7(a1), c2 = parseCond(rest.join("、")); if (c1 && c2) return {t: "and", a: c1, b: c2}; }
  { const r36 = parseCond36(c); if (r36) return r36; }  // 7期 BS36
  if (/^自分が封印中$/.test(c)) return {t: "sealed"};  // 部品 sealed：自分のソウルコアがライフにある
  if ((m = c.match(/^自分の([^⟦系統：「」]+?)(⟦[両極]⟧)スピリット(?:が)?(\d+)体以上$/)) && !/[赤紫緑白黄青]$/.test(m[1]) && !/^[赤紫緑白黄青](?:\/[赤紫緑白黄青])*の$/.test(m[1]) && m[1].length <= 6) return {t: "count", who: "me", type: "spirit", f: Object.assign({fam: [m[1]]}, m[2] === "⟦極⟧" ? {ult: true} : {spu: true}), min: +m[3]};  // 《召喚条件：自分の爪鳥スピリット/アルティメット1体以上》（系統名だけ）
  if ((m = c.match(/^(相手|自分)の手札が(\d+)枚以上$/)) && m[1] === "相手") return {t: "hand_ge", who: "op", n: +m[2]};
  if ((m = c.match(/^自分のライフ(\d+)(以上|以下)$/))) return m[2] === "以上" ? {t: "life_ge", n: +m[1]} : {t: "life_le", n: +m[1]};  // 《召喚条件：自分のライフ3以下》
  if ((m = c.match(/^自分のライフが(\d+)$/))) return {t: "and", a: {t: "life_ge", n: +m[1]}, b: {t: "life_le", n: +m[1]}};  // ちょうどN
  if (/^封印中$/.test(c)) return {t: "sealed"};  // 部品 sealed：自分のライフにソウルコアが置かれている（《封印中》）
  if ((m = c.match(/^自分の(⟦[両極]⟧)?(スピリット|ネクサス)((?:\/(?:スピリット|ネクサス))*)にソウルコアが置かれている$/))) return {t: "soul_mine"};  // 部品 soul_mine（「自分のスピリット/アルティメット/ネクサスに〜」＝自分のどのカードでも）
  if ((m = c.match(/^発動したバーストが([赤紫緑白黄青])のカードだった$/))) return {t: "last_burst_color", v: m[1]};  // 部品 last_burst_color（BS33）
  if ((m = c.match(/^自分のシンボルが(\d+)色以上(?:ある)?$/))) return {t: "symcol_ge", n: +m[1]};
  if ((m = c.match(/^自分のフィールドに([赤紫緑白黄青])のシンボルしかなく$/))) return {t: "symcol_only", color: m[1]};
  if (/^このスピリットがデッキから召喚されていた$/.test(c)) return {t: "via_deck"};  // 部品 via_deck（fc.viaDeck）
  if (/^このターン、自分のライフが減っていなかった$/.test(c)) return {t: "life_not_lost_turn"};
  if (/^(?:手札からこのバーストが発動していた|このバーストが手札から発動していた)$/.test(c)) return {t: "handBurst"};  // 7期 BS38
  if (/^自分のソウルコアが除外されている$/.test(c)) return {t: "soul_removed"};  // 7期 BS38-071
  if ((m = c.match(/^この効果で召喚したスピリットがコスト(\d+(?:\/\d+)*)$/))) return {t: "sel_fc", f: {costIn: m[1].split("/").map(Number)}};  // 7期 BS38-075  // 部品 life_not_lost_turn（engine.js st.lifeLost）
  if (/^(?:【起導】でこのバーストが発動していた|このバーストが【起導】で発動していた)$/.test(c)) return {t: "qidou"};  // 部品 qidou：このバーストが【起導】で発動した（burstForce の qidou が ctx に覚える）
  return null;
}
function parseEvent7(c) {
  let m;
  { const r36 = parseEvent36(c); if (r36) return r36; }  // 7期 BS36
  const desc = x => (x ? parseDesc(x) : {});
  if ((m = c.match(/^相手の(.*?)(⟦両⟧)?スピリット(?:\/アルティメット)?を手札に戻した$/))) { const f = desc(m[1]); return f && {ev: "bounced", subj: "op", f, byMe: true}; }  // 7期 BS35-079：自分が（効果で）相手のスピリットを手札に戻した
  if (/^相手の合体していないスピリットか、相手の(?:アルティメット|⟦極⟧スピリット)がアタックした$/.test(c)) return {ev: "attack", subj: "op", f: {spu: true, anyOf: [{fused: false, kindIs: "spirit"}, {kindIs: "ultimate"}]}};  // BS39-062
  if (/^相手の(?:⟦両⟧スピリット|スピリット(?:\/アルティメット)?)が合体した$/.test(c)) return {ev: "fused", subj: "op"};  // BS39-061
  if ((m = c.match(/^(.*?)自分の(⟦両⟧スピリット|スピリット(?:\/アルティメット)?)の効果で相手のデッキを破棄した$/)) && m[1]) { const f = desc(m[1]); if (f) return {ev: "milled", subj: "opp", byWho: "me", srcF: Object.assign(m[2] === "スピリット" ? {} : {spu: true}, f)}; }  // BS39-044
  if ((m = c.match(/^自分が《煌臨》(?:で(?:([赤紫緑白黄青])の)?カードを重ねる|した)$/))) return {ev: "kourin", subj: "mine", f: m[1] ? {color: m[1]} : {}};  // BS40-030 ほか（重ねるとき：煌臨したあとに近似）
  if (/^相手のスピリット\/マジックの効果で相手の手札が増えた$/.test(c)) return {ev: "hand_added", subj: "opp", srcKinds: ["spirit", "magic"]};  // BS40-073（BS19-088 と同じ）
  if ((m = c.match(/^(.+?)自分のスピリットが《煌臨》した$/))) { const f = desc(m[1]); if (f) return {ev: "kourin", subj: "mine", f}; }  // BS41-022・060
  if (/^相手がブレイヴを召喚した$/.test(c)) return {ev: "brave_summoned", subj: "op", f: {}};  // BS41-XX01
  if ((m = c.match(/^自分の([赤紫緑白黄青])の【アクセル】の効果発揮(?:後|時)?$/))) return {ev: "accel", subj: "me", f: {color: m[1]}};  // BS42-012
  if ((m = c.match(/^(.+?)自分の(.*?)スピリットが回復した$/))) { const f = desc(m[1] + m[2]); if (f) return {ev: "untapped", subj: "mine", f}; }  // BS42-082
  if ((m = c.match(/^(.+?)自分のスピリットが召喚された\/《煌臨》した$/))) { const f = desc(m[1]); if (f) return {ev: "summoned", ev2: "kourin", subj: "mine", f}; }  // BS42-051
  if ((m = c.match(/^自分のスピリットに《煌臨》で(.+?)スピリットカードを重ねる$/))) { const f = desc(m[1]); if (f) return {ev: "kourin", subj: "mine", f: Object.assign({kindIs: "spirit"}, f)}; }  // BS42-066（重ねたあとに近似）
  if ((m = c.match(/^(.+?)自分のスピリットカードの【アクセル】の効果発揮(?:後|時)?$/))) { const f = desc(m[1]); if (f) return {ev: "accel", subj: "me", f}; }  // BS42-086
  if ((m = c.match(/^相手によって自分の(.*?)スピリットが破壊された$/))) { const f = desc(m[1]); if (f) return {ev: "destroyed_any", subj: "mine", f, how: "相手によって"}; }  // 7期 BS43-081
  if (/^自分の《神託》か効果でボイドからコアが増えた$/.test(c)) return {ev: "void_core", subj: "anyone", byWho: "me"};  // 7期 BS44-039 ほか
  if (/^相手の効果(?:によって|で)自分のライフが減った$/.test(c)) return {ev: "life_lost", subj: "me", byOp: true, fxOnly: true};  // 7期 BS46-018
  if ((m = c.match(/^自分のカード名：「([^」]+)」がアタックした$/))) return {ev: "attack", subj: "mine", f: {names: [m[1]]}};  // 7期 BS47-069
  if (/^ドローステップ以外で相手がドローした$/.test(c)) return {ev: "drew", subj: "opp", notDrawStep: true};  // BS41-039
  if (/^自分のネクサスを配置した$/.test(c)) return {ev: "placed", subj: "mine", f: {kindIs: "nexus"}};  // BS41-063
  if (/^相手の効果によって相手の手札が増えた$/.test(c)) return {ev: "hand_added", subj: "opp"};  // 推定：効果で増えたとき（ドローステップは除く）
  if ((m = c.match(/^自分の「相手へのデッキ破棄効果」で(マジック|スピリット|ネクサス|ブレイヴ)?カードが破棄された$/))) return Object.assign({ev: "milled", subj: "opp", byWho: "me"}, m[1] ? {kindIn: KIND7[m[1]]} : {});  // 既存の milled（kindIn・byWho）
  if (/^このスピリットの効果で相手のデッキを破棄した$/.test(c)) return {ev: "milled", subj: "opp", srcSelf: true, byWho: "me"};
  if (/^自分の【ソウルドライブ】の効果発揮$/.test(c)) return {ev: "soulDrive", subj: "me"};  // 部品 ev soulDrive（engine.js sdDone が起こす）
  if (/^自分の【アクセル】の効果発揮$/.test(c)) return {ev: "accel", subj: "me"};  // 部品 ev accel（engine.js temotoSelf が起こす）
  if ((m = c.match(/^(.*?)自分の(.*?)スピリットが相手の(⟦[両極]⟧)スピリットにブロックされた$/))) { const f = desc(m[1] + m[2]), g = m[3] === "⟦極⟧" ? {ult: true} : {spu: true}; return f && {ev: "blocked", subj: "mine", f, byF: g}; }
  if ((m = c.match(/^(.*?自分の.*?スピリットが.*?相手の)(⟦[両極]⟧)(スピリットを破壊した)$/))) { const r = parseEventA(m[1] + m[3]); if (r && r.f) { r.f = Object.assign({}, r.f, m[2] === "⟦極⟧" ? {ult: true} : {spu: true}); return r; } }
  if (/^自分のネクサスが相手によって(?:消滅\/破壊|破壊)された$/.test(c)) return {ev: "destroyed_any", subj: "myNexus", byOpFx: true};  // 既存の destroyed_any（myNexus）。消滅は破壊と同じ扱い（推定）
  if (/^自分のスピリットの召喚コストにソウルコアを使用した$/.test(c)) return {ev: "summoned", subj: "mine", f: {soulPaid: true}};  // 絞り soulPaid（engine.js cardOk）
  return null;
}
// 手動扱い：自動で処理しない効果（読めない文の代わりに、ここだけ手動で処理してもらう note を置く。理由は why）。カード番号 → [[行に合う正規表現, 理由], …]
const MANUAL7 = (typeof process !== "undefined" && process.env && process.env.NOMANUAL) ? {} : {
  // 6期（v5.64〜）：手動扱いの効果
  "BS24-013": [[/ボイドからコアを増やすとき/, "相手がボイドからコアを置く場所を変える（置き換え）仕組みが無い"]],
  "BS24-022": [[/Lv1コストより少なくならない/, "コアを取り除かれる時に手札を見せて下限を作る（置き換え）仕組みが無い"]],
  "BS24-029": [[/スピリット2体でないとブロックできない/, "複数体でのブロック（2体でないとブロックできない・1体とだけバトル）の仕組みが無い"]],
  "BS24-038": [[/回復状態でフィールドに残る/, "消滅の置き換え（リザーブのコアを置いて残る）の仕組みが無い"]],
  "BS24-066": [[/スピリット3体でないとブロックできない/, "複数体でのブロック（3体でないとブロックできない・1体とだけバトル）の仕組みが無い"]],
  "BS24-067": [[/スピリット3体でないとブロックできない/, "複数体でのブロック（3体でないとブロックできない・1体とだけバトル）の仕組みが無い"]],
  "BS24-089": [[/ボイドからコア1個をそのカードに置いて/, "分身スピリットを出すときのコアの置き換え（ボイドから置く）の仕組みが無い"]],
  "BS24-095": [[/6枚以下しか破棄されなかった/, "Uトリガーの破棄枚数を見て追加で破棄する仕組みが無い"]],
  "BS24-X02": [[/【呪滅撃】を与える/, "【呪滅撃】（ライフのコアをボイドに置く）の仕組みが無い"], [/【呪滅撃】を持つ/, "【呪滅撃】（ライフのコアをボイドに置く）の仕組みが無い"]],
  "BS24-X07": [[/手札\/デッキに戻したら/, "「このターン、マジックの効果で相手のスピリットを手札・デッキに戻した」を覚える仕組みが無い"]],
  "BS24-X08": [[/「デッキは破棄されない」効果すべてを無効/, "相手の「デッキは破棄されない」効果を無効にする仕組みが無い"]],
  "BS25-002": [[/効果で消滅\/破壊された時/, "このスピリットがスピリット・アルティメットの効果で消滅・破壊された出来事（場を離れたこのスピリットで発揮）が無い"]],
  "BS25-006": [[/バースト条件を無視して発動できる/, "手札のバーストをバースト条件を無視して発動する仕組みが無い"]],
  "BS25-011": [[/「アタックステップを終了する」効果を発揮した時/, "相手のマジックの「アタックステップを終了する」効果を発揮した出来事が無い"]],
  "BS25-013": [[/召喚するスピリットカードを2枚にできる/, "ほかのカードのUトリガーの効果の枚数を変える仕組みが無い"]],
  "BS25-015": [[/フィールドのコア1個を相手のトラッシュに置かなければブロックできない/, "ブロックの条件にフィールド（スピリットの上）のコアを払わせる仕組みが無い（リザーブからは blockTax がある）"]],
  "BS25-017": [[/ドローステップ』に破棄することで/, "手札のカードの『自分のドローステップ』の効果（手札で発揮）が無い"], [/スピリットを破壊させずに発揮できる/, "ほかのスピリットの『破壊時』効果を破壊せずに発揮させる仕組みが無い"]],
  "BS25-020": [[/分身スピリットにする/, "『相手によるこのスピリットの消滅時』（消滅で発揮）が無い"]],
  "BS25-023": [[/上に重ねることで/, "分身スピリットを重ねて1体として扱う仕組みが無い"]],
  "BS25-033": [[/Uトリガーでトラッシュに置かれた時、そのカードのコストを\+1/, "Uトリガーでめくられたカードのコストを変える仕組みが無い"], [/自分もリフレッシュステップを行う/, "相手のリフレッシュステップに自分も回復する仕組みが無い"]],
  "BS25-040": [[/Uトリガーでトラッシュに置かれた時、そのカードのコストを\+1/, "Uトリガーでめくられたカードのコストを変える仕組みが無い"]],
  "BS25-047": [[/疲労状態でフィールドに残す/, "ほかのスピリットの破壊を置き換えて残す仕組みが無い"]],
  "BS25-064": [[/軽減シンボル極としても扱う/, "軽減シンボルを極としても扱う仕組みが無い"]],
  "BS25-069": [[/裏向きでこのネクサスの下に置く/, "ネクサスの下にカードを置く仕組みが無い"], [/Uトリガーでトラッシュに置かれたカードのコストを\+2/, "Uトリガーでめくられたカードのコストを変える仕組みが無い"]],
  "BS25-070": [[/【招雷】の効果を発揮できる/, "【招雷】の仕組みが無い"]],
  "BS25-072": [[/【真・激突】/, "【真・激突】（ブロックするものを指定する）の仕組みが無い"]],
  "BS25-074": [[/ブレイヴをフィールドに残した時/, "破壊した合体スピリットのブレイヴが場に残ったかを見る仕組みが無い"]],
  "BS25-081": [[/ターンで初めてBP0になった時/, "この効果で選んだものが初めてBP0になった時（あとで起きる効果）が無い"]],
  "BS25-X01": [[/『ブロック時』効果は、『アタック時』にも発揮される/, "『ブロック時』効果を『アタック時』にも発揮させる・青シンボルでLv3として扱う仕組みが無い"]],
  "BS25-X03": [[/コアが1個以上置かれたら/, "自分のスピリットすべてのコアを集めて、置けたら続く効果が無い"], [/コアすべてはボイドに置かれる/, "破壊されたスピリットのコアの行き先をボイドにする仕組みが無い"]],
  "BS25-X06": [[/同じ体数の相手のスピリットを残し/, "Uトリガーのコストの体数だけ残してほかを戻す効果が無い"]],
  "BS25-X08": [[/【粉砕】/, "与える【粉砕】（Lvと同じ枚数）の仕組みが無い"], [/1度に6枚以上破棄された時/, "このターン、一度に6枚以上破棄された出来事が無い"]],
  "BS26-004": [[/「BP破壊効果」の上限/, "「BP破壊効果」の上限を上げる部品が無い"]],
  "BS26-007": [[/トラッシュのコアすべてを、/, "トラッシュのコアを好きなように分けて置く部品が無い"]],
  "BS26-011": [[/相手の効果で疲労した時/, "アルティメットが相手の効果で疲労した時の出来事と、コストを払って回復する手順が無い"]],
  "BS26-012": [[/相手のアルティメットに破壊された時/, "相手のアルティメットに破壊された時だけ増える効果の条件が無い"]],
  "BS26-016": [[/置かなければアルティメットでブロックできない/, "コアを払わなければアルティメットでブロックできない決まりが無い"]],
  "BS26-019": [[/相手のアルティメットとバトルしている/, "相手のアルティメットとバトルしているスピリットを選ぶ条件が無い"]],
  "BS26-025": [[/【トリガーカウンター】を持つブレイヴ1つを手札に戻す/, "合体しているブレイヴを手札に戻すコストの部品が無い"]],
  "BS26-026": [[/Uトリガーがヒットした自分のアルティメットは/, "Uトリガーがヒットしたアルティメットにだけ付く効果が無い"]],
  "BS26-029": [[/この効果で系統：「光導」を持つブレイヴが召喚された時/, "召喚したブレイヴの系統で追加の効果を出す条件が無い"], [/相手の効果の対象になるとき/, "対象になるときに手札を破棄して受けない部品が無い"]],
  "BS26-032": [[/相手の効果で手札に戻るとき/, "相手の効果で手札に戻るときの出来事が無い"]],
  "BS26-037": [[/BPを比べずにブロックされなかったものとして扱う/, "ブレイヴを手札に戻すコストで、ブロックされなかったものとして扱う手順が無い"]],
  "BS26-038": [[/マジックカードすべてを手札に加え、/, "オープンした中から手札に加えるものと召喚するものを分ける手順が無い"]],
  "BS26-040": [[/同じ状態でフィールドに残る/, "相手のデッキを破棄するコストでフィールドに残る部品が無い"]],
  "BS26-041": [[/【招雷】で召喚できるスピリット/, "【招雷】で召喚できる数とコストを変える部品が無い"]],
  "BS26-045": [[/同じ色の手札のカードを使えない/, "破棄したカードと同じ色の手札を使えなくする部品が無い"]],
  "BS26-053": [[/「BP破壊効果」の対象を/, "効果の対象をスピリットからアルティメットに変える部品が無い"]],
  "BS26-057": [[/「相手への疲労効果」の対象を/, "効果の対象をスピリットからアルティメットに変える部品が無い"]],
  "BS26-061": [[/それのコア1個をトラッシュに置くことで/, "自分のスピリットのコアを払うコストの部品が無い"]],
  "BS26-065": [[/コストを、自分のライフと同じ数にする/, "手札のカードのコストをライフの数にする部品が無い"], [/スピリットとしても扱うことができる/, "召喚条件のためにアルティメットをスピリットとして扱う部品が無い"]],
  "BS26-067": [[/破壊されたスピリットのコストより低い/, "破壊されたスピリットのコストと比べる条件が無い"]],
  "BS26-068": [[/アルティメットの召喚条件を満たせない/, "召喚条件を満たせなくする決まりが無い"]],
  "BS26-069": [[/1度に2以上減った時/, "ライフが一度に2以上減った出来事と、そのバトルの後にアタックステップを終える手順が無い"]],
  "BS26-070": [[/相手の効果で消滅するとき/, "消滅するときにライフのコアを置いて残る置き換えが無い"]],
  "BS26-071": [[/リザーブのコア2個を相手のトラッシュに置かなければアタックできない/, "コアを払わなければアタックできない決まりが無い"]],
  "BS26-081": [[/かわりに、そのアルティメットのBPを比べる/, "BPを比べるときに別のカードのBPを使う部品が無い"]],
  "BS26-X02": [[/マジックカードの【トリガーカウンター】/, "マジックの【トリガーカウンター】の使用が無い"]],
  "BS26-X07": [[/スピリット2体\/アルティメット2体でないとブロックできない/, "2体でブロックする決まりが無い"]],
  "BS26-X08": [[/召喚時効果を持たないブレイヴ1つを手札に戻すことで/, "合体しているブレイヴを手札に戻すコストの部品が無い"]],
  "BS27-003": [[/そのスピリットが持つ最高Lvとして扱う/, "最高Lvとして扱う部品が無い"]],
  "BS27-009": [[/その下のカード1枚につきコストを-1する/, "下のカードの枚数でコストを変える部品が無い"]],
  "BS27-012": [[/下にあるカードの枚数より少ないコアの相手のネクサス/, "下のカードの枚数とネクサスのコアを比べる条件が無い"]],
  "BS27-013": [[/コア1個を相手のトラッシュに置かなければアタック\/ブロックできない/, "コアを払わなければアタック/ブロックできない決まりが無い"]],
  "BS27-028": [[/『ブロック時』にも発揮される/, "『アタック時』効果をブロック時にも発揮させる部品が無い"]],
  "BS27-032": [[/ブレイヴの合体条件を無視して合体できる/, "合体条件を無視する部品が無い"]],
  "BS27-037": [[/【トリガーカウンター】を持たないマジックカードすべてに/, "マジックに【トリガーカウンター】を与えて使う仕組みが無い"]],
  "BS27-038": [[/BPを比べ相手のアルティメットに破壊された時/, "相手のアルティメットにBP比べで破壊されたときにだけ残る置き換えが無い"]],
  "BS27-039": [[/Lv1の相手のスピリットのアタックでは/, "相手のスピリットのLvで決まるライフの守りが無い"]],
  "BS27-045": [[/【招雷】で自分のトラッシュにあるスピリットカードを召喚できる/, "【招雷】の召喚元をトラッシュに広げる部品が無い"]],
  "BS27-048": [[/【強襲】で自分のネクサスが疲労した時/, "【強襲】でネクサスが疲労した出来事が無い"]],
  "BS27-059": [[/次にアタックする/, "次にアタックするアルティメットのコストを上げる部品が無い"]],
  "BS27-062": [[/【毒刃】で置くカードの枚数を\+1枚する/, "【毒刃】の枚数を増やす部品が無い"]],
  "BS27-070": [[/相手のアルティメットだけを破壊した時/, "BP比べでアルティメットだけを破壊した出来事が無い"]],
  "BS27-071": [[/色を無いものとして扱い/, "色を無いものとして扱う部品が無い"], [/相手のスピリット\/アルティメットを消滅させた時、そのスピリット\/アルティメットの下にあるカード1枚につき/, "消滅したものの下のカードの枚数を数える部品が無い"]],
  "BS27-072": [[/ボイドからコアを自分のリザーブに置かないことで/, "コアを置かないことをコストにする部品が無い"]],
  "BS27-074": [[/召喚条件に数えることができる/, "ネクサスをスピリットとして召喚条件に数える部品が無い"]],
  "BS27-078": [[/下にあるカードすべてを他の相手のスピリット/, "下のカードを他のスピリットの下に移す部品が無い"]],
  "BS27-X01": [[/下にあるカード3枚につき/, "相手の下のカードの合計を数える部品が無い"]],
  "BS27-X05": [[/ダブルヒット：Uトリガーが2回ヒットしたら/, "ダブルヒットのアルティメットすべてが残る置き換えが無い"]],
  "BS27-X07": [[/1コスト以上支払わなければ召喚できず/, "1コスト以上払う召喚の決まりが無い"]],
  "BS28-007": [[/好きなだけこのスピリットに置ける/, "自分のスピリットのコアを好きなだけ移す手順と、その後の回復の条件が無い"]],
  "BS28-010": [[/【毒刃】を持つ自分のスピリットがいる間/, "アタックできない・破壊されない・戻らないをまとめて付ける部品が無い"]],
  "BS28-015": [[/カードが2枚以上、下にある/, "下のカードの枚数で効果を消す部品が無い"]],
  "BS28-025": [[/コア1個を自分のトラッシュに置くことで▷回復状態でフィールドに残る/, "コアを払ってフィールドに残る置き換えが無い"]],
  "BS28-029": [[/ドローステップを行う/, "アタックステップの後にドローステップを行う手順が無い"]],
  "BS28-031": [[/【超装甲】すべてを与える/, "他のスピリットの【超装甲】を集めて与える部品が無い"]],
  "BS28-035": [[/相手のアルティメットの効果で破壊された時/, "アルティメットの効果で破壊されたときだけ残る置き換えが無い"]],
  "BS28-038": [[/としても扱う/, "カードを別のキーワードとしても扱う部品が無い"]],
  "BS28-040": [[/バースト条件を無視して発動できる/, "破棄されたバーストを発動する仕組みが無い"]],
  "BS28-042": [[/軽減シンボルすべてを黄としても扱う/, "手札の軽減シンボルの色を変える部品が無い"]],
  "BS28-043": [[/セットしているこのカードが相手によって破棄された時/, "セットしたバーストが破棄された出来事が無い"], [/シンボルを黄のシンボル2つにする/, "シンボルを置き換える部品が無い"]],
  "BS28-044": [[/BP0になった時/, "BP0になった出来事が無い"]],
  "BS28-050": [[/がバトルしている間、相手はマジックカードを使用できない/, "バトルしている間だけマジックを止める決まりが無い"]],
  "BS28-066": [[/バースト効果で召喚されるとき、召喚条件を無視する/, "バーストで召喚するときだけ召喚条件を無視する部品が無い"]],
  "BS28-068": [[/このネクサスは、相手の効果で破壊されず、手札に戻らない/, "ネクサスに付ける破壊されない・戻らないの部品が無い"]],
  "BS28-069": [[/ドローするかわりに/, "ドローの置き換えが無い"]],
  "BS28-070": [[/BPを比べずにブロックされなかったものとして扱う/, "ネクサスを疲労させてブロックされなかったものとして扱う手順が無い"]],
  "BS28-071": [[/破棄する自分の手札の枚数を-1枚する/, "自分の手札を破棄する枚数を減らす部品が無い"]],
  "BS28-074": [[/このカードのフラッシュ効果を発揮する/, "バーストのあとにコストを払ってフラッシュ効果を使う手順が無い"], [/相手によって破棄された時、バースト条件を無視して発動できる/, "破棄されたバーストを発動する仕組みが無い"]],
  "BS28-080": [[/コアを好きに置き換えることができる/, "相手のスピリットのコアを置き換える部品が無い"]],
  "BS28-083": [[/相手の合体しているブレイヴ1つを破壊することで/, "相手のブレイヴを破壊するコストの部品が無い"]],
  "BS28-X02": [[/このスピリットの色の相手の/, "このスピリットの色の効果を受けない部品が無い"]],
  "BS28-X05": [[/【烈神速】/, "【烈神速】の仕組みが無い"]],
  "BS28-X06": [[/ターンに1回、このスピリットは相手のライフを減らしたら回復する/, "ターンに1回、ライフを減らしたら回復する部品が無い"]],
  // ===== 7期 BS33（2026-12-19）
  "BS33-006": [[/「センゴクコンドル」以外のバースト効果を持つ/, "トラッシュのカードをバーストにセットする仕組みが無い"]],
  "BS33-008": [[/【覚醒】でこのスピリットにソウルコアが置かれた時/, "【覚醒】でソウルコアが置かれた時の出来事が無い"]],
  "BS33-009": [[/相手が指定する相手のスピリット1体のBPを比べる/, "相手が選んだスピリットと BP を比べる効果の読み取りが足りない"]],
  "BS33-010": [[/【覚醒】で自分のスピリットが消滅した時/, "【覚醒】で消滅した時の出来事が無い"], [/【覚醒】で自分のスピリットにソウルコアが置かれた時/, "【覚醒】でソウルコアが置かれた時の出来事が無い"]],
  "BS33-011": [[/「アタックステップを終了する」効果を発揮するとき/, "相手のマジックの効果を打ち消す仕組みが無い"]],
  "BS33-017": [[/ソウルコアが自分のトラッシュにあるなら、召喚す/, "トラッシュのソウルコアで変わる召喚の読み取りが無い"]],
  "BS33-019": [[/自分のデッキを上から3枚まで破棄できる/, "召喚する時に破棄して軽くする仕組みが無い"], [/5コスト余分に支払わなければ召喚できない/, "効果での召喚に追加のコストを払わせる仕組みが無い"]],
  "BS33-020": [[/コアステップ以外でボイドからコアを増やした時/, "相手がボイドからコアを増やした時の出来事が無い"]],
  "BS33-022": [[/召喚コストの支払いと上に置くコアをリザーブから使用して召喚で/, "この書き方の【神速】の読み取りが無い"]],
  "BS33-028": [[/破壊された自分の分身スピリットすべてを手札に加える/, "分身スピリットを手札に加える置き換えが無い"]],
  "BS33-029": [[/自分のリザーブとスピリットとアルティメットにあるコア1個につき/, "コアの数を数えて置く【ソウルドライブ】の読み取りが無い"]],
  "BS33-033": [[/相手の効果の対象になるとき、手札にあるこのスピリットカードを召喚できる/, "【影武者】（対象を移す）の仕組みが無い"], [/【影武者】によって対象になった効果で/, "【影武者】（対象を移す）の仕組みが無い"]],
  "BS33-034": [[/自分の手札にあるアルティメットカード1枚を相手に見せることで/, "手札を見せるコストの仕組みが無い"]],
  "BS33-037": [[/系統：「機獣」を持つ自分のスピリットがアタックした時、相手は、相手の手札1/, "ソウルコアの条件つきで相手に手札を破棄させる出来事の読み取りが無い"]],
  "BS33-038": [[/カード名に「源氏」と入っている自分のスピリットすべてに“『アタック時』/, "コストつきのアタック時効果を与える仕組みが無い"]],
  "BS33-040": [[/スピリット以外の一切の効果を受けない/, "名前の絞りつきで効果を受けない仕組みが無い"]],
  "BS33-045": [[/デッキの1番上のカードをひっくり返す/, "デッキの上を表にする仕組みが無い"]],
  "BS33-046": [[/このスピリットは疲労状態で自分のフィールドに残る/, "ライフのコアを置いてフィールドに残る置き換えが無い"]],
  "BS33-047": [[/BPのかわりにLvを比べ/, "Lv を比べるバトルの仕組みが無い"]],
  "BS33-050": [[/アタックステップで自分が黄のマジックカードを使用した時、その効果発揮後/, "手札から誘発して召喚する出来事の読み取りが無い"], [/ソウルコアを使用して黄のマジックカードを使用した時/, "ソウルコアで使ったマジックの出来事が無い"]],
  "BS33-052": [[/召喚コストにソウルコアを使用していたなら/, "ほかのスピリットの召喚コストのソウルコアを見る仕組みが無い"]],
  "BS33-056": [[/ソウルコアが置かれていたスピリットのコ/, "ソウルコアを置いていたスピリットのコストで変わる効果の仕組みが無い"]],
  "BS33-062": [[/自分の手札からコスト3のスピリットが召喚された時/, "手札から召喚された時（コストの絞りつき）の出来事が無い"], [/このネクサスのソウルコアを自分のスピリットに置くことで/, "ネクサスのソウルコアを動かすコストの仕組みが無い"]],
  "BS33-068": [[/“【光芒】/, "【光芒】を与える仕組みが無い"]],
  "BS33-071": [[/このネクサスは3つ分として扱う/, "ネクサスを複数として数える仕組みが無い"]],
  "BS33-073": [[/その後、このバトル中、ソウルコアが置かれている自分のスピリットが/, "このバトル中の出来事（ソウルコアの絞りつき）を置く仕組みが無い"]],
  "BS33-075": [[/コア1個をボイドに置かなければ、アタック\/ブロ/, "アタック・ブロックの代償の仕組みが無い"]],
  "BS33-076": [[/自分の分身スピリット1体を表にする/, "分身スピリットを表にする仕組みが無い"]],
  "BS33-077": [[/系統：「主君」\/「家臣」を持/, "ソウルコアで変わる付与の読み取りが無い"]],
  "BS33-078": [[/その後、そのスピリット\/アルティメットは疲労/, "選んだスピリットを後で疲労させる読み取りが無い"]],
  "BS33-080": [[/ブロックされなかった自分のスピリットのシン/, "ブロックされなかった時のシンボル追加の仕組みが無い"]],
  "BS33-X01": [[/相手のスピリット\/アルティメット1体を指定してアタックでき/, "常時の指定アタックの仕組みが無い"], [/“\[フラッシュ\]【覚醒】/, "【覚醒】を与える仕組みが無い"]],
  "BS33-X02": [[/このスピリットのLv1につき/, "Lv の数だけ選ぶ【ソウルドライブ】の仕組みが無い"]],
  "BS33-X03": [[/相手は、相手のスピリット1体を疲労させる/, "相手に選ばせて疲労させる仕組みが無い"]],
  "BS33-X05": [[/Ｓバースト1つをただちに発動させる/, "Ｓバーストをただちに発動させる仕組みが無い"]],
  "BS33-X06": [[/【ソウルドライブ】このスピリットのソウルコアをゲームから除外すると、さらに/, "【ソウルドライブ】の読み取りが足りない"]],
  "BS33-XX02": [[/相手の効果でフィールドを離れるとき、相手のトラッシュにカード/, "フィールドを離れる置き換えの仕組みが無い"], [/デッキから手札を増やせず、ボイドからコアを増やせない/, "手札・コアを増やせなくする仕組みが無い"]],
  // ===== 7期 BS34（2026-12-19）
  "BS34-003": [[/ピリットの効果で自分のトラッシュにソウル/, "効果でトラッシュにソウルコアが置かれた時の出来事が無い"]],
  "BS34-006": [[/リットのソウルコアを自分のトラッシュに置/, "Ｓバーストをただちに発動させる仕組みが無い"]],
  "BS34-009": [[/札にある系統：「主君」を持つ赤\/紫\/緑\//, "色ごとに1枚ずつ召喚する仕組みが無い"], [/主君」を持つ自分のスピリットがアタックし/, "系統のスピリットのアタックで別のスピリットに働く効果の読み取りが無い"]],
  "BS34-010": [[/ュにあるこのスピリットカードは、自分の\[/, "トラッシュから誘発して召喚する（名前の召喚で）仕組みが無い"]],
  "BS34-012": [[/戦国六武将ムドウ\]がいるなら、相手のスピ/, "名前の条件つきで相手のコアを選んで置く仕組みが無い"]],
  "BS34-015": [[/呪鬼」を持つ自分のスピリットがアタックし/, "アタック時にソウルコアを動かすコストの読み取りが無い"]],
  "BS34-017": [[/リットのソウルコアを自分のトラッシュに置/, "Ｓバーストをただちに発動させる仕組みが無い"]],
  "BS34-019": [[/ュにあるこのスピリットカードはコスト5と/, "トラッシュから召喚する（コストを変えて）仕組みが無い"]],
  "BS34-021": [[/戦国六武将テンセイ\]がいるなら、自分の緑/, "名前の条件つきのバトル終了時の効果の読み取りが無い"]],
  "BS34-025": [[/大名獣ヤイバノカミ\]がいるなら、系統：「/, "名前の条件つきの付与の読み取りが無い"]],
  "BS34-029": [[/ブロックするならスピリット2体か、アルテ/, "複数体でのブロックの仕組みが無い"]],
  "BS34-032": [[/タックステップ終了後、自分の\[戦国六武将/, "リフレッシュステップを追加で行う仕組みが無い"]],
  "BS34-036": [[/スピリット\/アルティメット\/ネクサスすべ/, "色とシンボルをすべて白として扱う仕組みが無い"]],
  "BS34-037": [[/ン、自分のライフが減っていなかったなら、/, "「このターン、ライフが減っていなかった」条件が無い"]],
  "BS34-038": [[/アが置かれている自分のスピリットが相手の/, "【影武者】（対象を移す）の仕組みが無い"]],
  "BS34-039": [[/リットにソウルコアが置かれているなら、カ/, "ソウルコアの条件つきの付与の読み取りが無い"]],
  "BS34-041": [[/戦国六武将バケルカッツェ\]がいるなら、自/, "名前の条件つきでライフのコアを置くコストの仕組みが無い"]],
  "BS34-043": [[/了時、自分のトラッシュにある、このバトル/, "このバトルで使ったマジックを手札に戻す仕組みが無い"], [/リットのソウルコアを自分のトラッシュに置/, "ソウルコアをコストに手札のマジックを使う仕組みが無い"]],
  "BS34-044": [[/札にあるこのスピリットカードは、自分の効/, "手札から誘発して召喚する出来事の読み取りが無い"], [/妖戒」を持つ自分のスピリットすべては、相/, "効果で破壊された時にフィールドに残る置き換えが無い"]],
  "BS34-045": [[/シュ\]（この効果は、フィールドにいるなら/, "手札から使う効果（フィールドにいないとき）の仕組みが無い"]],
  "BS34-046": [[/ッキの上から5枚をオープンできる。その中/, "カード名の異なるカードを選ぶ仕組みが無い"], [/ピリット\/アルティメット1体を指定する。/, "BP0 になった時の出来事が無い"]],
  "BS34-047": [[/シュ\]（この効果は、フィールドにいるなら/, "Lv を比べるバトルの仕組みが無い"]],
  "BS34-052": [[/戦国六武将タイダル・ブルー\]がいるなら、/, "相手のバースト・マジックを打ち消す仕組みが無い"]],
  "BS34-054": [[/ースト1つの内容を見て、スピリットカード/, "相手のバーストの内容を見て破棄する仕組みが無い"], [/リットの効果で破棄したバーストのバースト/, "相手のバーストを自分が発動する仕組みが無い"]],
  "BS34-055": [[/トラッシュにあるカードすべては、この効果/, "トラッシュのカードの効果をすべて止める仕組みが無い"]],
  "BS34-056": [[/異合」\/「獣頭」を持つ自分のスピリットが/, "系統の絞りつきの BP比べの出来事の読み取りが無い"]],
  "BS34-060": [[/ピリット\/リザーブのソウルコアを自分のト/, "ソウルコアをコストにする効果の読み取りが無い"]],
  "BS34-061": [[/家臣」を持つ自分のスピリット1体につき、/, "数に応じて手札から召喚する仕組みが無い"], [/主君」を持つ自分のスピリットすべては、系/, "同じ色のスピリットで変わる効果の仕組みが無い"]],
  "BS34-062": [[/ラッシュから紫のスピリットが召喚された時/, "トラッシュから召喚された時の出来事が無い"]],
  "BS34-064": [[/ピリットがアタックした時、自分のスピリッ/, "相手のアタックで誘発するソウルコアのコストの読み取りが無い"]],
  "BS34-065": [[/ピリットが【起導】を発揮した時、そのバー/, "【起導】の出来事の読み取りが無い"], [/ピリット\/マジックの効果で相手の手札が増/, "相手の手札が増えた時の出来事が無い"]],
  "BS34-066": [[/果で相手のスピリットを手札に戻すとき、自/, "手札に戻す効果に足す仕組みが無い"]],
  "BS34-067": [[/るかわりに、自分のデッキを上から1枚破棄/, "ドローの置き換えが無い"]],
  "BS34-068": [[/ピリット\/リザーブのソウルコアを自分のト/, "軽減シンボルを変える仕組みが無い"]],
  "BS34-070": [[/ピリット\/リザーブのソウルコアを自分のト/, "効果の記述を持たないものとして扱う仕組みが無い"]],
  "BS34-074": [[/手のスピリット1体を指定する。それのコア/, "【起導】で発動していた時の分岐の読み取りが無い"]],
  "BS34-075": [[/ラッシュの紫\/白のスピリットカード1枚を/, "トラッシュのカードを戻してから続く効果の読み取りが無い"]],
  "BS34-076": [[/ピリット1体を疲労させる。または、相手の/, "相手のトラッシュの同じ名前のカードを選ぶ仕組みが無い"]],
  "BS34-079": [[/ピリット\/アルティメット1体を手札に戻す/, "「源氏」が8体以上の置き換えの読み取りが無い"]],
  "BS34-081": [[/ラッシュにソウルコアがあるなら、自分の手/, "手札とトラッシュからまとめて召喚する読み取りが無い"]],
  "BS34-X01": [[/リットのソウルコアを自分のトラッシュに置/, "【ソウルドライブ】の読み取りが足りない"]],
  "BS34-X02": [[/ピリットが相手の効果によって破壊された\//, "破壊・手札に戻る置き換えの仕組みが無い"]],
  "BS34-X03": [[/るこのスピリットカードは、相手のソウルコ/, "相手のソウルコアがトラッシュに置かれた時の出来事が無い"]],
  "BS34-X05": [[/ジックカードを使用した時、その効果発揮後/, "マジックの使用後のバトルの間の効果の読み取りが無い"]],
  "BS34-X06": [[/イフが3以下なら、このスピリットのコスト/, "ライフの条件つきでコスト以下を破壊する読み取りが足りない"]],
  "BS34-XX01": [[/札にあるカード名に「戦国六武将」と入って/, "手札のカードのコストを変える仕組みが無い"], [/リットのソウルコアをゲームから除外すると/, "【ソウルドライブ】の読み取りが足りない"]],
  "BS34-XX02": [[/ラッシュにあるこのスピリットカードは、自/, "アタック終了時に手札・トラッシュから召喚する仕組みが無い"], [/ースト1つを破棄する。自分のシンボルが4/, "シンボルの色の数の条件の読み取りが無い"]],
  // ===== 7期 BS35（2026-12-19）
  "BS35-014": [[/ーする。召喚コストにソウルコアを使用して/, "ソウルコアで変わる置き換えの読み取りが無い"]],
  "BS35-018": [[/ピリットの『相手による破壊時』効果1つを/, "ほかのスピリットの破壊時効果を発揮させる仕組みが無い"]],
  "BS35-022": [[/リットのソウルコアを自分のトラッシュに置/, "Ｓバーストをただちに発動させる仕組みが無い"]],
  "BS35-024": [[/体スピリットのブレイヴ1つを分離させ、ス/, "相手のブレイヴを分離させてスピリット状態にする仕組みが無い"]],
  "BS35-027": [[/ラッシュにあるスピリットカードすべては、/, "トラッシュのカードの効果をすべて止める仕組みが無い"]],
  "BS35-033": [[/\[フラッシュ\]『お互いのアタックステップ』/, "手札から召喚できる時の書き方が読めない"], [/るこのスピリットカードは、コストを支払わ/, "手札から条件なしで召喚する読み取りが足りない"]],
  "BS35-043": [[/スト発動時に白のスピリットが破壊されてい/, "バーストの発動時に破壊されたスピリットの色を見る仕組みが無い"]],
  "BS35-044": [[/リットカードは、自分の\[未の十二神皇グロ/, "名前の効果で破棄された時の出来事が無い"]],
  "BS35-049": [[/述を持たない自分のスピリットが最高Lvの/, "最高 Lv の間のシンボルの書き換えの仕組みが無い"]],
  "BS35-051": [[/リットにソウルコアが置かれているなら、自/, "手札のマジックをフラッシュで使う付与の仕組みが無い"]],
  "BS35-072": [[/以下の相手のスピリット1体を破壊すること/, "コストつきで相手の召喚を止める読み取りが無い"]],
  "BS35-075": [[/ラッシュにソウルコアがあるなら、自分のト/, "トラッシュのＳバーストを使う仕組みが無い"]],
  "BS35-076": [[/死竜」を持つ自分のスピリットカードの召喚/, "ソウルコアを2コストとして払う仕組みが無い"], [/果で自分の合体スピリットのブレイヴが破壊/, "破壊されたブレイヴを手札に戻す置き換えが無い"]],
  "BS35-078": [[/スピリットの効果でドローした時、ドローし/, "相手がドローした時（スピリットの効果で）の出来事が無い"]],
  "BS35-080": [[/タックステップ終了後、系統：「神皇」\/「/, "アタックステップ終了後の追加の効果の仕組みが無い"], [/ッキからスピリットカードが破棄された時、/, "デッキからスピリットカードが破棄された時の出来事の読み取りが無い"]],
  "BS35-082": [[/サスにソウルコアが置かれているなら、自分/, "【増食】の枚数を変える仕組みが無い"]],
  "BS35-083": [[/サスにソウルコアが置かれているなら、お互/, "手札のカードのコストを変える仕組みが無い"]],
  "BS35-084": [[/トラッシュにあるカードすべては、この効果/, "トラッシュのカードの効果をすべて止める仕組みが無い"]],
  "BS35-087": [[/剣刃」を持つ自分のスピリット状態のブレイ/, "スピリット状態のブレイヴを回復させて合体させる読み取りが無い"]],
  "BS35-092": [[/ピリット1体を疲労させる。または、コスト/, "コストつきの選択の読み取りが無い"]],
  "BS35-097": [[/ル中、BPを比べるとき、お互いのバトルし/, "BP を入れ替える仕組みが無い"]],
  "BS35-098": [[/ル中、系統：「漂精」\/「楽族」を持つ自分/, "バトルの相手で変わる効果の仕組みが無い"]],
  "BS35-X01": [[/ラッシュのコアを、系統：「武竜」を持つス/, "トラッシュのコアを好きなように配る仕組みが無い"], [/支払うことで▷BP6000以下の相手のス/, "コストを払う選択の読み取りが無い"]],
  "BS35-X02": [[/体スピリットがアタックしているなら、相手/, "相手のマジックの使用に代償を付ける仕組みが無い"]],
  "BS35-X04": [[/って自分のライフが減るとき、自分のデッキ/, "ライフが減る置き換えの仕組みが無い"]],
  "BS35-X05": [[/ピリット\/アルティメットがBP0になった/, "BP0 になった時の出来事が無い"]],
  "BS35-X06": [[/それぞれの手札が4枚以上になった時、手札/, "手札の枚数の上限の仕組みが無い"]],
  "BS35-XX02": [[/\[フラッシュ\]『お互いのアタックステップ』/, "手札から召喚できる時の書き方が読めない"], [/るこのスピリットカードは、カード名に「ゴ/, "名前の条件つきで手札から召喚する仕組みが無い"], [/ピリットすべては、相手のスピリット\/マジ/, "シンボルの色の数の条件つきの耐性の読み取りが無い"]],
  // ===== 7期 BS36（2026-12-19）
  "BS36-008": [[/ピリットがアタックした時、カード名に「五/, "相手のアタックで名前のスピリットを手札に戻す読み取りが無い"]],
  "BS36-016": [[/統：「死竜」を持つスピリットカード\/ブレ/, "相手のリザーブのソウルコアを使う仕組みが無い"]],
  "BS36-018": [[/ているこのカードは、相手によって破棄され/, "相手に破棄されたバーストを発動する仕組みが無い"]],
  "BS36-020": [[/リットは、フィールドにある自分のブレイヴ/, "フィールドのブレイヴとの合体の選択の読み取りが無い"]],
  "BS36-026": [[/ピリット1体を疲労させ、このバースト発動/, "バーストの発動時に破壊されたスピリットを選ぶ仕組みが無い"]],
  "BS36-028": [[/ッキにあるこのスピリットカードはコスト3/, "デッキのカードのコストを変える仕組みが無い"]],
  "BS36-039": [[/リットカードが相手の「デッキ破棄効果」で/, "デッキ破棄で破棄された時の出来事の読み取りが無い"]],
  "BS36-041": [[/リットカードが召喚されるとき、相手のスピ/, "召喚の間だけ相手の効果を失わせる仕組みが無い"]],
  "BS36-043": [[/札\/手元にある黄のマジックカード1枚をフ/, "手札・手元のマジックをコストを支払わずに使う仕組みが無い"]],
  "BS36-045": [[/を持たない自分のブレイヴが召喚された時、/, "ほかのスピリットの【増食】を発揮させる仕組みが無い"]],
  "BS36-046": [[/このスピリットの【増食】を発揮できる/, "【増食】をもう一度発揮する仕組みが無い"]],
  "BS36-047": [[/でオープンされたこのスピリットカードはコ/, "【増食】でオープンされたカードのコストを変える仕組みが無い"], [/ピリットが【増食】を発揮した時、その効果/, "【増食】を発揮した時の出来事が無い"]],
  "BS36-056": [[/札にあるこのスピリットカードは自分の効果/, "手札から破棄される置き換えの仕組みが無い"]],
  "BS36-067": [[/神皇」\/「十冠」を持つ自分のスピリットが/, "手札を破棄して続く破壊時の読み取りが無い"]],
  "BS36-069": [[/ッキの上から4枚をオープンする。その中の/, "配置コストの読み取りが無い"]],
  "BS36-075": [[/ピリット1体を手札に戻す。系統：「異魔神/, "ブレイヴ1つに2体が合体している条件が無い"]],
  "BS36-X02": [[/ステップの開始時、リザーブ\/相手のスピリ/, "相手の各ステップの開始時の出来事が無い"], [/神皇」\/「十冠」を持つ自分のスピリットが/, "消滅・破壊された時の続きの読み取りが無い"]],
  "BS36-X03": [[/類1つを指定する。お互いのトラッシュにあ/, "トラッシュのカードを除外する仕組みが無い"]],
  "BS36-X05": [[/でオープンされたこのスピリットカードは、/, "【増食】で召喚する仕組みが無い"], [/楽族」\/「漂精」を持つ自分のスピリットが/, "同じ状態でフィールドに残る置き換えが無い"], [/でスピリットを召喚した時、その【増食】で/, "【増食】で召喚した時の出来事が無い"]],
  "BS36-X06": [[/トの低い相手のスピリット1体を指定してア/, "最もコストの低いスピリットを指定するアタックの仕組みが無い"], [/神皇」\/「十冠」を持つ自分のスピリットを/, "ブロックしたスピリットが消滅・破壊された時の出来事が無い"]],
  "BS36-XX01": [[/1回、相手が、マジックの効果か、バースト/, "相手の効果を打ち消す仕組みが無い"], [/タックステップ終了後、リフレッシュステッ/, "リフレッシュステップを追加で行う仕組みが無い"]],
  "BS36-XX02": [[/自分のネクサスすべては相手の効果を受けない/, "ネクサスが効果を受けない仕組み（すべて）が無い"], [/以上の自分のネクサスすべては、ネクサスと/, "ネクサスをスピリットとして扱う仕組みが無い"]],
  // ===== 7期 BS37（2026-12-19）
  "BS37-002": [[/統：「龍帝」を持つスピリットカードを召喚/, "召喚する時に疲労させて助ける仕組みが無い"]],
  "BS37-003": [[/自分の【砲撃】でオープンするカードを3枚にする/, "【砲撃】の枚数を変える仕組みが無い"]],
  "BS37-016": [[/ピリット\/リザーブのコア1個を相手のトラ/, "コストを払ってフィールドに残る置き換えが無い"], [/アクセル】の効果で、相手のスピリット\/ア/, "【アクセル】で消滅・破壊された時の出来事が無い"]],
  "BS37-023": [[/元にあるこのスピリットカードを召喚する時/, "手元から召喚する時に破棄して軽くする仕組みが無い"]],
  "BS37-029": [[/シュ\]【アクセル】コスト3緑緑（この効果/, "この【アクセル】の読み取りが足りない"]],
  "BS37-031": [[/シュ\]『お互いのアタックステップ』手札の/, "この書き方の【神速】の読み取りが無い"]],
  "BS37-047": [[/るこのスピリットカードは、カード名に「グ/, "名前の条件つきで手札から召喚する仕組みが無い"]],
  "BS37-050": [[/シュ\]【アクセル】コスト3黄黄（この効果/, "バトル解決時の BP の低いスピリットの読み取りが無い"]],
  "BS37-052": [[/増食】でスピリットが召喚されなかった時、/, "【増食】をもう一度発揮する仕組みが無い"]],
  "BS37-053": [[/ッキから1枚ドローし、このスピリットは同/, "同じ状態でフィールドに残る置き換えが無い"]],
  "BS37-054": [[/に「猿」か「申」と入った自分のスピリット/, "破壊されたスピリットを使う続きの読み取りが無い"]],
  "BS37-058": [[/漂精」を持つ自分のスピリットがBPを比べ/, "BP を比べる時に相手のデッキをオープンする仕組みが無い"]],
  "BS37-062": [[/闘神」を持つ自分のスピリットすべては、「/, "「ブロックされない」効果を持つ相手で変わる効果の仕組みが無い"]],
  "BS37-077": [[/自分の手札の【アクセル】のコストを-1する/, "【アクセル】のコストを変える仕組みが無い"]],
  "BS37-X01": [[/砲撃】で相手のライフが減らなかった時、こ/, "【砲撃】でライフが減らなかった時の出来事が無い"]],
  "BS37-X02": [[/異魔神」を持つブレイヴと合体している自分/, "ブレイヴの系統で変わる相手への制限の読み取りが無い"]],
  "BS37-X03": [[/るこのスピリットカードは、『自分のアタッ/, "相手のマジックの使用で手札から誘発する仕組みが無い"], [/緑緑白白（この効果は手札から使用できる）/, "マジックの効果を無効にする仕組みが無い"]],
  "BS37-X05": [[/札の【アクセル】をコストを支払わずに使用/, "手札の【アクセル】をコストを支払わずに使う仕組みが無い"]],
  "BS37-X06": [[/リットカードをコストを支払わずに召喚する/, "相手のターンの分岐の読み取りが無い"], [/元の【アクセル】を持つスピリットカードの/, "手元の【アクセル】の枚数で絞る仕組みが無い"]],
  "BS37-XX02": [[/計6まで、自分のトラッシュにある紫のスピ/, "コスト合計でまとめて召喚する読み取りが無い"]],
  "BS33-CP01": [[/ースト発動後時、自分のバーストをセットし/, "バーストをセットしていない条件つきのセットの読み取りが無い"], [/開始時、自分のスピリット1体を手札に戻す/, "相手のステップ開始時にコストを払う効果の仕組みが無い"]],
  "BS33-CP02": [[/ピリット\/アルティメットがBP0になった/, "BP0 になった時の出来事が無い"]],
  "BS34-CP07": [[/リットが、ソウルコアが置かれている相手の/, "ソウルコアの置かれた相手を破壊した時の出来事が無い"]],
  // ===== 7期 SD29〜SD39・BSC20・BSC21・P15（2026-12-19。理由は文の型から付けた）
  "BSC20-001": [[/でこのスピリット以外の自分のスピリットが/, "【覚醒】で起きる出来事が無い"]],
  "BSC20-003": [[/でこのスピリット以外の自分のスピリットが/, "【覚醒】で起きる出来事が無い"]],
  "BSC20-005": [[/ラッシュからコスト6以上のスピリットが召/, "この出来事の読み取りが無い"]],
  "BSC20-006": [[/\[フラッシュ\]『お互いのアタックステップ』/, "この見出しの書き方が読めない"], [/トにソウルコアを使用することで▷自分のト/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BSC20-010": [[/効果によって相手の手札が増えた時、ボイド/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BSC20-013": [[/クサス1つをデッキの下に戻す。このスピリ/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BSC20-015": [[/リットにソウルコアが置かれているなら、自/, "手元のカードを使う効果の仕組みが無い"]],
  "BSC20-016": [[/リットにソウルコアが置かれているなら、自/, "【聖命】に関わるこの効果の読み取りが無い"]],
  "BSC20-019": [[/クサスが疲労した時、疲労したネクサスのコ/, "この出来事の読み取りが無い"], [/リットにソウルコアが置かれているなら、自/, "コストを書き換える仕組みが無い"]],
  "BSC20-020": [[/ソウルコアが置かれていないBP7000以/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BSC20-X01": [[/でこのスピリット以外の自分のスピリットが/, "【覚醒】で起きる出来事が無い"]],
  "BSC20-X02": [[/リットのコア1個につき、⟦両⟧相手のスピ/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BSC20-X03": [[/るこのスピリットカードは、相手のバースト/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"], [/ーストは、\[自分のライフ減少後\]\/\[相手/, "バーストに関わるこの効果の読み取りが無い"], [/リットにソウルコアが置かれているなら、こ/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BSC21-005": [[/分のスピリット1体を指定する。それのコア/, "バーストに関わるこの効果の読み取りが無い"], [/\[フラッシュ\]『アタック時』/, "合体に関わるこの効果の読み取りが無い"], [/1回、相手のスピリットのコア1個を他の相/, "この文を自動で処理する部品が無い"]],
  "BSC21-006": [[/起導者」\/「剣使」\/「剣刃」を持つ自分の/, "バーストに関わるこの効果の読み取りが無い"]],
  "BSC21-007": [[/\[フラッシュ\]『自分のアタックステップ』/, "合体に関わるこの効果の読み取りが無い"], [/イヴを他の自分のスピリットに合体させるこ/, "合体に関わるこの効果の読み取りが無い"]],
  "BSC21-008": [[/ピリット1体を指定できる。そのスピリット/, "合体に関わるこの効果の読み取りが無い"]],
  "BSC21-009": [[/イヴ\/ブレイヴカードは、自分の\[剣聖姫ツ/, "合体に関わるこの効果の読み取りが無い"]],
  "BSC21-010": [[/ン中、相手のスピリット\/ネクサスすべては/, "効果を失わせるこの書き方の読み取りが無い"]],
  "BSC21-012": [[/相手の手札すべてを見て、その中のマジック/, "バーストに関わるこの効果の読み取りが無い"]],
  "BSC21-X01": [[/リットのソウルコアを自分のトラッシュに置/, "Ｓバーストをただちに発動させる仕組みが無い"]],
  "BSC21-X03": [[/ッキを上から5枚までオープンできる。その/, "バーストに関わるこの効果の読み取りが無い"], [/リットのソウルコアを自分のトラッシュに置/, "Ｓバーストをただちに発動させる仕組みが無い"]],
  "BSC21-X04": [[/\[フラッシュ\]『アタック時』/, "合体に関わるこの効果の読み取りが無い"], [/1回、自分のトラッシュにあるソウルコアを/, "ソウルコアの扱いのこの読み取りが無い"]],
  "P15-03": [[/リットがトラッシュから召喚されていたなら/, "この文を自動で処理する部品が無い"]],
  "P15-06": [[/札にあるバースト効果を持つカード1枚をセ/, "バーストに関わるこの効果の読み取りが無い"]],
  "P15-08": [[/リットのソウルコアを自分のトラッシュに置/, "【連刃】に関わるこの効果の読み取りが無い"], [/でBPを比べ、破壊した相手のスピリット\//, "【連刃】に関わるこの効果の読み取りが無い"]],
  "P15-09": [[/ラッシュのマジックカード1枚を指定する。/, "置き換え（かわりに）の仕組みが無い"]],
  "P15-10": [[/ピリット\/アルティメット1体を疲労させる/, "【起導】に関わるこの効果の読み取りが無い"]],
  "P15-12": [[/シュ\]（この効果は、フィールドにいるなら/, "この見出しの書き方が読めない"]],
  "P15-13": [[/リットのソウルコアを自分のトラッシュに置/, "【連刃】に関わるこの効果の読み取りが無い"]],
  "P15-14": [[/ーする。このスピリットにソウルコアが置か/, "ソウルコアの扱いのこの読み取りが無い"]],
  "P15-15": [[/リットのソウルコアをゲームから除外すると/, "【ソウルドライブ】の読み取りが足りない"]],
  "P15-18": [[/シュ\]（この効果は、フィールドにいるなら/, "この見出しの書き方が読めない"]],
  "P15-19": [[/リットのソウルコアを自分のトラッシュに置/, "ソウルコアの扱いのこの読み取りが無い"]],
  "P15-20": [[/忍風」を持つ自分のスピリットすべてに“【/, "Ｓバーストをただちに発動させる仕組みが無い"], [/ザーブのソウルコアを自分のスピリットに置/, "ソウルコアの扱いのこの読み取りが無い"]],
  "P15-22": [[/ピリット\/アルティメット2体を指定する。/, "ソウルコアの扱いのこの読み取りが無い"]],
  "P15-25": [[/1回、自分のライフのコア1個を自分のトラ/, "合体に関わるこの効果の読み取りが無い"]],
  "SD29-004": [[/リットをBP\+3000する。このスピリッ/, "ソウルコアの扱いのこの読み取りが無い"]],
  "SD29-006": [[/ルティメットとバトルしているなら、このス/, "この文を自動で処理する部品が無い"]],
  "SD29-012": [[/って自分のライフが減った時、BP5000/, "この文を自動で処理する部品が無い"], [/サスにソウルコアが置かれているなら、自分/, "ソウルコアの扱いのこの読み取りが無い"]],
  "SD31-009": [[/了時、このスピリットを手札に戻すことがで/, "バーストに関わるこの効果の読み取りが無い"]],
  "SD31-012": [[/札すべて（最低1枚以上）を破棄することで/, "この文を自動で処理する部品が無い"]],
  "SD31-013": [[/ピリット1体を疲労させる。コストの支払い/, "リフレッシュステップを追加で行う仕組みが無い"]],
  "SD31-X01": [[/シュ\]【ソウル神速】『お互いのアタックス/, "この見出しの書き方が読めない"], [/るこのスピリットカードは、リザーブのソウ/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"]],
  "SD32-002": [[/札にある\[天魔王ゴッド・ゼクス\]すべてを/, "コストを書き換える仕組みが無い"]],
  "SD32-004": [[/スト：相手による自分のスピリット消滅\/破/, "バーストに関わるこの効果の読み取りが無い"], [/ピリット1体を手札に戻す。この効果発揮後/, "この文を自動で処理する部品が無い"], [/リットにソウルコアが置かれているなら、色/, "ソウルコアの扱いのこの読み取りが無い"]],
  "SD32-006": [[/このネクサスの色とシンボルは紫としても扱う/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "SD32-007": [[/ピリット1体を手札に戻す。自分の赤\/紫の/, "ソウルコアの扱いのこの読み取りが無い"]],
  "SD32-X01": [[/ンボルの色1色につき、相手のスピリット\//, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "SD32-X02": [[/リットにソウルコアが置かれているなら、色/, "ソウルコアの扱いのこの読み取りが無い"]],
  "SD33-010": [[/札にある本来のコストが8以上のスピリット/, "コストを書き換える仕組みが無い"]],
  "SD33-011": [[/果で自分のスピリットが消滅した時、自分の/, "この出来事の読み取りが無い"]],
  "SD34-008": [[/札かトラッシュにある系統：「異魔神」を持/, "この文を自動で処理する部品が無い"], [/リットが合体しているブレイヴの《合体時》/, "合体に関わるこの効果の読み取りが無い"]],
  "SD34-010": [[/ピリット\/アルティメットのコア4個を、相/, "この文を自動で処理する部品が無い"], [/相手のスピリット1体のコア2個を相手のト/, "アタック・ブロックの代償の仕組みが無い"]],
  "SD34-011": [[/ッキの上から5枚をオープンできる。その中/, "この文を自動で処理する部品が無い"], [/揮した自分のスピリットすべては、自分のト/, "この文を自動で処理する部品が無い"]],
  "SD34-012": [[/ラッシュにあるコスト3以下のスピリットカ/, "この文を自動で処理する部品が無い"]],
  "SD34-013": [[/両⟧自分のスピリット1体を指定する。それ/, "バーストに関わるこの効果の読み取りが無い"]],
  "SD35-008": [[/遊精」\/「爪鳥」を持つ自分のスピリットが/, "この出来事の読み取りが無い"]],
  "SD35-011": [[/らコアを自分のリザーブに置かないことで▷/, "この文を自動で処理する部品が無い"]],
  "SD35-013": [[/ン中、自分のスピリット1体をBP\+300/, "この出来事の読み取りが無い"]],
  "SD35-014": [[/ッキの上から3枚をオープンする。その中の/, "バーストに関わるこの効果の読み取りが無い"]],
  "SD35-015": [[/【連鎖：条件《白シンボル》】/, "【連鎖】の色の条件の書き方が読めない"]],
  "SD35-X01": [[/\[フラッシュ\]《神速封印》/, "《封印》に関わるこの効果の読み取りが無い"], [/るこのスピリットカードは、召喚コストの支/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"]],
  "SD36-002": [[/ルティメットカードを召喚する時、このスピ/, "この文を自動で処理する部品が無い"], [/リットに赤と緑のシンボル1つずつを追加す/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "SD36-003": [[/リットのソウルコアをゲームから除外すると/, "【ソウルドライブ】の読み取りが足りない"]],
  "SD36-004": [[/\/緑のスピリットが持つ『召喚時』効果すべ/, "この文を自動で処理する部品が無い"]],
  "SD36-005": [[/このネクサスの色とシンボルは緑としても扱う/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/ルティメットカードを召喚する時、このネク/, "この文を自動で処理する部品が無い"]],
  "SD36-X02": [[/リットのソウルコアをゲームから除外すると/, "【ソウルドライブ】の読み取りが足りない"], [/リットの【ソウルドライブ】の効果発揮後、/, "【ソウルドライブ】の読み取りが足りない"]],
  "SD36-X03": [[/ーがヒットした時、相手のスピリット\/アル/, "リフレッシュステップを追加で行う仕組みが無い"]],
  "SD37-002": [[/砲撃】\/【煌砲撃】でオープンするカードを/, "【砲撃】を変える効果の仕組みが無い"]],
  "SD37-006": [[/ラッシュの《煌臨》を持つスピリットカード/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "SD37-007": [[/】の自分のスピリットすべては、相手によっ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "SD37-008": [[/】の自分のスピリットがいるなら、自分のデ/, "【砲撃】を変える効果の仕組みが無い"]],
  "SD37-010": [[/自分が《煌臨》した時、1枚ドローする/, "《煌臨》に関わるこの効果の読み取りが無い"], [/のスピリットすべてをBP\+3000する。/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "SD37-011": [[/煌臨》した時、BP10000以下の相手の/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "SD37-012": [[/ーする。その後、自分のデッキの上から3枚/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "SD37-013": [[/体しているブレイヴ1つを破壊する。この効/, "合体に関わるこの効果の読み取りが無い"]],
  "SD37-014": [[/000以下の相手のスピリット\/アルティメ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "SD37-X01": [[/ッキの上から1枚をオープンできる。それが/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "SD38-003": [[/ッキの上から2枚をオープンできる。その中/, "この文を自動で処理する部品が無い"]],
  "SD38-006": [[/リットの煌臨元カード1枚を手札に戻すこと/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "SD38-007": [[/果で破壊されたなら、このスピリットは同じ/, "フィールドに残る置き換えの仕組みが無い"]],
  "SD38-008": [[/リットは回復し、このターン中、このスピリ/, "この文を自動で処理する部品が無い"]],
  "SD38-009": [[/ッキの上から3枚をオープンできる。その中/, "この出来事の読み取りが無い"]],
  "SD38-011": [[/らコアを自分のリザーブに置かないことで▷/, "この文を自動で処理する部品が無い"], [/爪鳥」を持つ自分のスピリットが破壊された/, "この出来事の読み取りが無い"]],
  "SD38-012": [[/ピリット1体を指定する。このターン中、そ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "SD38-013": [[/ピリット\/アルティメット1体を疲労させる/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "SD38-014": [[/ピリット1体を疲労させる。その後、【煌臨/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "SD38-X01": [[/【煌臨中】の自分のスピリットすべてを回復させる/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "SD39-001": [[/煌臨》でカードを重ねるとき、ボイドからコ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "SD39-003": [[/リットカードは、デッキから破棄された時、/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"]],
  "SD39-005": [[/ッキの上から5枚をオープンできる。その中/, "《煌臨》に関わるこの効果の読み取りが無い"], [/リットをBP\+3000する。さらに、自分/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "SD39-006": [[/以下の相手のスピリットすべてをデッキの下/, "バーストに関わるこの効果の読み取りが無い"]],
  "SD39-008": [[/ッキを上から3枚破棄できる。その中の系統/, "《煌臨》に関わるこの効果の読み取りが無い"], [/って自分のライフが減るとき、このスピリッ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "SD39-009": [[/リットカードは、デッキから破棄された時、/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"]],
  "SD39-010": [[/イヴカードは、デッキから破棄された時、コ/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"], [/リットをBP\+5000する。さらに、カー/, "この絞りの耐性の仕組みが無い"]],
  "SD39-011": [[/ドは、カード名に「ジーク」を含む自分のス/, "合体に関わるこの効果の読み取りが無い"], [/ト状態のこのブレイヴには《煌臨》できる。/, "《煌臨》に関わるこの効果の読み取りが無い"], [/ピリットとの合体時、このスピリットはブロ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "SD39-012": [[/系統：「武装」以外の『召喚時』効果は発揮されない/, "この文を自動で処理する部品が無い"], [/ン、自分のライフが減っていなかったなら、/, "この文を自動で処理する部品が無い"]],
  "SD39-013": [[/スト発動時に消滅\/破壊された、自分のトラ/, "バーストに関わるこの効果の読み取りが無い"]],
  "SD39-014": [[/ピリット1体を手札に戻す。その後、自分の/, "合体に関わるこの効果の読み取りが無い"]],
  "SD39-X01": [[/を指定し、自分のデッキを上から、指定した/, "この出来事の読み取りが無い"], [/リットは相手の効果を受けず、バトル終了時/, "合体に関わるこの効果の読み取りが無い"]],

  // ===== 6期 BSC15〜19・CP14・P14・PX14・SD19〜28・SJ14（2026-12-19）
  "BSC15-007": [[/このスピリットは疲労状態で自分のフィールドに残る/, "コストを払ってフィールドに残る置き換えが無い"]],
  "BSC15-011": [[/ブレイヴすべてをコスト0として扱い/, "ブレイヴのコストを0として扱う仕組みが無い"]],
  "BSC15-X01": [[/アルティメットカード1枚か、系統：「竜人」を持つスピリットカード2枚を破棄することで/, "どちらかの破棄をコストにする仕組みが無い"]],
  "BSC16-005": [[/しかいないなら、このスピリットは疲労状態でブロックできる/, "「〜しかいない」条件が無い"]],
  "BSC16-009": [[/すべてに黄のシンボル1つを追加する/, "ほかのスピリットにシンボルを足す仕組み（名前の絞りつき）が無い"]],
  "BSC16-015": [[/相手のトラッシュに置かなければブロックできない/, "ブロックの代償の仕組みが無い"]],
  "BSC16-021": [[/以外の、【アブソリューツ】を持つ自分のスピリットが疲労した時/, "ほかのスピリットが疲労した時の出来事が無い"]],
  "BSC16-028": [[/『相手のアタックステップ』\/『ブロック時』効果は発揮しない/, "効果の種類を選んで止める仕組みが無い"]],
  "BSC16-031": [[/【シャイニーハーツ】【アブソリューツ】を与える/, "【シャイニーハーツ】【アブソリューツ】を与える仕組みが無い"]],
  "BSC16-035": [[/BP\+（疲労させたスピリットのBP）/, "疲労させたスピリットの BP を足す仕組みが無い"]],
  "BSC16-037": [[/アタックステップを終了する/, "バトル終了時にアタックステップを終わらせる仕組みが無い"]],
  "BSC16-038": [[/ボイドに置くことで▷かわりに/, "コストを払って対象を置き換える仕組みが無い"]],
  "BSC16-039": [[/好きなだけデッキの下に戻すことで▷戻したスピリット1体につき/, "戻した数だけオープンする仕組みが無い"]],
  "BSC17-004": [[/スピリットの効果でボイドからコアを増やすことができない/, "ボイドからのコアを止める仕組みが無い"]],
  "BSC17-006": [[/このバースト発動時に『召喚時』効果が発揮されていたら/, "バーストの条件になった効果の種類を見る仕組みが無い"]],
  "BSC17-009": [[/このスピリットに究極シンボル1つを追加する/, "究極シンボルを足す仕組みが無い"]],
  "BSC17-013": [[/トラッシュにあるカードすべては、この効果以外の一切の効果を受けず/, "トラッシュのカードの効果をすべて止める仕組みが無い"]],
  "BSC17-X01": [[/バースト条件を無視して発動できる/, "セットしたバーストを条件を無視して発動する仕組みが無い"]],
  "BSC17-X02": [[/召喚するときコスト5として扱う/, "召喚コストを変える仕組みが無い"], [/Lv1コストを0にする/, "Lv コストを書き換える仕組みが無い"]],
  "BSC18-004": [[/【オンステージ】で召喚する対象を/, "【オンステージ】の対象を変える仕組みが無い"]],
  "BSC18-008": [[/破壊されたスピリットよりコストの低いスピリットカード/, "破壊されたスピリットのコストで絞る仕組みが無い"]],
  "BSC18-010": [[/【オンステージ】でドローする枚数/, "【オンステージ】のドロー枚数を変える仕組みが無い"]],
  "BSC18-021": [[/系統：「詩姫」を持つ自分のスピリット1体を回復させる/, "BP比べで破壊した時に別のスピリットを回復させる出来事の読み取りが無い"]],
  "BSC18-030": [[/自分のトラッシュのコアすべてを自分のスピリットに好きなように置く/, "コアを好きなように配る仕組みが無い"]],
  "BSC18-032": [[/BPを比べ破壊した相手のスピリットのコアすべてはボイドに置かれる/, "条件つきでコアをボイドに置く仕組みが無い"]],
  "BSC18-035": [[/ターンで初めてBP0になった時/, "ターンで初めて BP0 になった時の出来事が無い"]],
  "BSC18-036": [[/合体元のスピリットが系統/, "合体元の系統で変わる効果の仕組みが無い"]],
  "BSC18-039": [[/デッキの下に戻したものとして扱う/, "【オンステージ】の扱いを変える仕組みが無い"], [/ターンごとに、シンボル2つ以上の相手/, "1体からターンに1までしかライフが減らない仕組みが無い"]],
  "BSC18-040": [[/このネクサスの効果以外でコアを置けない/, "ネクサスにコアを置けなくする仕組みが無い"]],
  "BSC18-041": [[/ブレイヴ1つを分離する/, "ブレイヴを分離して別のブレイヴを直接合体させる仕組みが無い"]],
  "BSC18-045": [[/ブレイヴすべてを分離させる/, "相手のブレイヴを分離させる仕組みが無い"]],
  "BSC18-X02": [[/【トワイライトゴシック】を持つ自分のスピリットがBP比べで/, "【トワイライトゴシック】の出来事の読み取りが無い"], [/ブレイヴをスピリット状態にできない/, "ブレイヴをスピリット状態にできなくする仕組みが無い"]],
  "BSC19-012": [[/コスト3として扱う/, "条件つきで召喚コストを変える仕組みが無い"]],
  "BSC19-039": [[/コスト3として扱う/, "条件つきで召喚コストを変える仕組みが無い"]],
  "BSC19-040": [[/コスト1として扱う/, "条件つきで配置コストを変える仕組みが無い"]],
  "CP14-02": [[/BP\+（指定したアルティメットのBP）/, "指定したアルティメットの BP を足す仕組みが無い"]],
  "CP14-X10": [[/シンボルの数を比べ/, "シンボルの数を比べる仕組みが無い"]],
  "CP14-X13": [[/ブロックされたら、相手のライフのコア/, "このターン中、アルティメットがブロックされた時の効果を置く仕組みが無い"]],
  "CP14-X19": [[/Lv3の相手のスピリットと、Lv5/, "レベルごとにブロックされない仕組みが無い"]],
  "CP14-X21": [[/スピリット2体として数える/, "スピリットの効果でだけ2体と数える仕組みが無い"], [/と同じ枚数破棄する/, "系統のスピリットの数だけ破棄する仕組みが無い"]],
  "P14-06": [[/破壊されたスピリットのコストと同じ枚数破棄する/, "破壊されたスピリットのコストで破棄する仕組みが無い"]],
  "P14-21": [[/マジックカードすべての色を無いものとして扱う/, "マジックの色を消す仕組みが無い"]],
  "P14-27": [[/合計3体までしか召喚できない/, "相手の召喚の回数を数える仕組みが無い"]],
  "P14-32": [[/相手のネクサスすべてのLvコストを\+1する/, "ネクサスの Lv コストを上げる仕組みが無い"]],
  "P14-33": [[/色1色を指定する/, "ネクサスに指定した色のシンボルを足す仕組みが無い"], [/色2色を指定する/, "ネクサスに指定した色のシンボルを足す仕組みが無い"]],
  "P14-39": [[/そのアルティメットに究極シンボル1つを追加する/, "究極シンボルを足す仕組みが無い"]],
  "P14-X01": [[/ブレイヴ2つまでと合体できる/, "ブレイヴ2つと合体する仕組み（色の絞りつき）が無い"]],
  "PX14-02": [[/Lv1の相手のスピリット\/Lv3の相手のアルティメットを疲労状態でブロックできる/, "レベルで絞った疲労ブロックの仕組みが無い"]],
  "PX14-05": [[/黄のマジックカードすべてを手札に戻すことで/, "トラッシュのカードを戻してフィールドに残る置き換えが無い"]],
  "SD19-014": [[/自分のライフは1しか減らない/, "ライフの減る数を1にする仕組みが無い"]],
  "SD20-011": [[/自分のライフは1しか減らない/, "ライフの減る数を1にする仕組みが無い"]],
  "SD23-011": [[/手札\/デッキに戻った時、戻ったスピリット1体につき/, "相手の効果で手札・デッキに戻った時の出来事が無い"], [/ターンで初めてBP0になった時/, "ターンで初めて BP0 になった時の出来事が無い"]],
  "SD23-014": [[/効果の記述を持たないスピリットとして扱う/, "効果の記述を持たないスピリットとして扱う仕組みが無い"]],
  "SD23-X01": [[/自分のトラッシュにあるマジックカード/, "クリティカルヒットのトラッシュ回収の読み取りが無い"]],
  "SD24-009": [[/相手のデッキを上から3枚オープンできる/, "相手のデッキをオープンして選ぶ仕組みが無い"]],
  "SD24-010": [[/ブレイヴすべてをコスト0として扱う/, "ブレイヴのコストを0として扱う仕組みが無い"]],
  "SD24-011": [[/“【強襲：1】/, "アルティメットに【強襲】を与える仕組みが無い"]],
  "SD24-012": [[/トラッシュにあるこのネクサスカードは、一切の効果を受けない/, "トラッシュのカードが効果を受けない仕組みが無い"]],
  "SD24-016": [[/ブレイヴすべてをコスト0として扱い/, "ブレイヴのコストを0として扱う仕組みが無い"]],
  "SD24-X01": [[/相手は、コスト5以上の相手のスピリット1体を破壊する/, "相手に選ばせて破壊する仕組み（Uトリガーのヒット効果）の読み取りが無い"]],
  "SD25-X02": [[/このスピリットに究極シンボル1つを追加する/, "究極シンボルを足す仕組みが無い"], [/指定したスピリットを破壊したら/, "指定したスピリットを破壊した時の効果の仕組みが無い"]],
  "SD26-006": [[/「BP破壊効果」の上限を/, "BP破壊効果の上限を変える仕組みが無い"]],
  "SD26-015": [[/合体しているスピリット\/アルティメットがBP比べで/, "このターン中の BP比べの出来事を置く仕組み（合体の絞りつき）が無い"]],
  "SD27-001": [[/スピリットカードすべてをコスト5にする/, "手札・手元のカードのコストを変える仕組みが無い"]],
  "SD27-002": [[/オープンして手元に置くことで/, "手札のカードを手元に置く仕組みが無い"]],
  "SD27-003": [[/軽減すべてを満たしたものとして扱う/, "軽減を満たしたものとして扱う仕組みが無い"]],
  "SD27-004": [[/自分のライフと同じ数にする/, "手札のカードのコストを変える仕組みが無い"], [/ブレイヴカードを、コストを支払わずに好きなだけ召喚できる/, "手札のブレイヴを好きなだけ召喚する読み取りが無い"]],
  "SD27-005": [[/相手のアルティメットも対象にできる/, "効果の対象を広げる仕組みが無い"]],
  "SD27-X02": [[/そのスピリットが持つ最高Lvとして扱い、BP\+5000する/, "系統のスピリットすべてを最高 Lv として扱う仕組みが無い"]],
  "SD28-004": [[/Uトリガーでトラッシュに置かれた時、Uトリガー後/, "Uトリガー後に、めくられたカードを手札に加える仕組みが無い"]],
  "SD28-006": [[/「相手への疲労効果」の対象/, "効果の対象を変える仕組みが無い"]],
  "SD28-X02": [[/XUトリガーを持たないアルティメットと合体している間/, "合体先で変わるブレイヴのコストの仕組みが無い"]],
  "SJ14-09": [[/ターンに1回しかマジックカードを使用できない/, "相手のマジックをターンに1回にする仕組みが無い"]],
  "SJ14-15": [[/「合体時BP\+」を0として扱い/, "合体時 BP+ を0として扱う仕組みが無い"]],
  "SJ14-25": [[/相手のフィールドにあるシンボルの色の/, "相手のシンボルの色で変わる耐性の仕組みが無い"]],
  "SJ14-26": [[/ヒットしたカードのコストが0\/1\/2なら/, "ヒットしたカードのコストで分ける仕組みが無い"]],
  "SJ14-27": [[/「BP破壊効果」の上限を/, "BP破壊効果の上限を変える仕組みが無い"]],
  // ===== BS30（2026-12-19）
  "BS30-005": [[/すべてをコスト4にする/, "手札・デッキのカードのコストを変える仕組みが無い"]],
  "BS30-008": [[/相手のUトリガーでトラッシュに置かれた時、Uトリガー後/, "Uトリガー後に、めくられたカードを召喚する仕組みが無い"]],
  "BS30-017": [[/【神速】で召喚されていたなら、自分の青シンボルがあるなら/, "二重の条件と召喚された時の分岐が読めない"]],
  "BS30-020": [[/手札にあるこのスピリットカードを召喚する時、コスト3として扱う/, "条件つきで召喚コストを変える仕組みが無い"]],
  "BS30-021": [[/相手のUトリガーでトラッシュに置かれた時、Uトリガー後/, "Uトリガー後に、めくられたカードを手札に加える仕組みが無い"]],
  "BS30-033": [[/「デッキ破棄効果」によって自分のデッキからトラッシュに置かれた時/, "デッキ破棄で誘発してアルティメットを戻す仕組みが無い"]],
  "BS30-039": [[/【強襲】で自分のネクサスが疲労した時/, "【強襲】でネクサスが疲労した時の出来事が無い"]],
  "BS30-040": [[/1枚ずつか、\[究極なる女王アンターク\]1枚を手札に戻す/, "色ごとに1枚ずつ選ぶ仕組みが無い"]],
  "BS30-049": [[/1体につき、このスピリットをコスト\+1する/, "数に応じてコストを上げる仕組みが無い"]],
  "BS30-052": [[/同じ色のシンボル2つにする/, "シンボルを2つにする仕組み（系統の絞りつき）が無い"]],
  "BS30-058": [[/Uトリガー1つを、アタックごとに1回、このスピリットのUトリガーとして発揮できる/, "ほかのアルティメットの Uトリガーを借りる仕組みが無い"]],
  "BS30-063": [[/このブレイヴを手札に戻すことで▷このスピリットは、疲労状態でフィールドに残る/, "破壊時にブレイヴを戻してフィールドに残る置き換えが無い"]],
  "BS30-068": [[/このネクサスのシンボルを白のシンボル3つにする/, "召喚の間だけネクサスのシンボルを変える仕組みが無い"]],
  "BS30-071": [[/が1体ずついる間/, "6種が1体ずついる条件が無い"]],
  "BS30-072": [[/直接合体するように召喚することで▷/, "手札のブレイヴを直接合体させるコストが無い"]],
  "BS30-074": [[/好きな順番でデッキの上か下だけに戻し/, "トラッシュの紫のカードをデッキの上か下に戻す仕組みが無い"]],
  "BS30-076": [[/とバトルしている間、さらに、そのスピリットをBP/, "選んだスピリットのバトルの相手で BP を足す仕組みが無い"]],
  "BS30-X02": [[/コスト3として召喚できる/, "ブレイヴの召喚に合わせて安く召喚する仕組みが無い"]],
  "BS30-X03": [[/Lv3\/Lv4\/Lv5BPを1000にする/, "アルティメットのレベルごとの BP を書き換える仕組みが無い"]],
  "BS30-X05": [[/破壊しなければブロックできない/, "ブロックの代償として破壊させる仕組みが無い"]],
  "BS30-X06": [[/ブレイヴ1つずつと合体できる/, "色ごとに1つずつ合体する仕組みが無い"], [/Lv1\/Lv2の相手のスピリット1体か、Lv3の相手/, "シンボルの数だけ、レベルで分けた2つの対象から選ぶ仕組みが無い"]],
  "BS30-X07": [[/XUトリガーがヒットした時/, "XUトリガーのヒット効果（相手のスピリットを手札に戻す）の読み取りが足りない"]],
  "BS30-X08": [[/《合体時》効果を使えるようにする/, "合体していないアルティメットが《合体時》効果を使う仕組みが無い"]],
  // ===== BS29（2026-12-19）
  "BS29-002": [[/のヒット効果に書かれた/, "効果の文を書き換える仕組みが無い"]],
  "BS29-003": [[/【真・激突】/, "合体しているブレイヴの色で絞って【真・激突】を与える仕組みが無い"]],
  "BS29-005": [[/相手のライフを減らすかわりに/, "ライフを減らすかわりにドローする置き換えが無い"]],
  "BS29-026": [[/ターンごとに相手のスピリット/, "1体からターンに1までしかライフが減らない仕組みが無い"]],
  "BS29-051": [[/スピリットカードとしても扱う/, "手札でスピリットカードとして扱う仕組みが無い"]],
  "BS29-053": [[/ブレイヴすべてをコスト0として扱い/, "ブレイヴのコストを0として扱う仕組みが無い"]],
  "BS29-054": [[/【招雷】を発揮するとき/, "【招雷】で手札をスピリットカードとして扱う仕組みが無い"]],
  "BS29-060": [[/疲労状態でフィールドに残ることができる/, "効果の破壊でフィールドに残る置き換えが無い"]],
  "BS29-062": [[/フラッシュ効果を『アタック時』効果として発揮/, "手元のマジックのフラッシュ効果を発揮する仕組みが無い"]],
  "BS29-063": [[/クリティカルヒットとする/, "Uトリガーを必ずクリティカルヒットにする仕組みが無い"]],
  "BS29-066": [[/このネクサスに赤のシンボル1つを追加する/, "ブレイヴの数でネクサスにシンボルを足す仕組みが無い"]],
  "BS29-068": [[/「四甲天」が入っているものとして扱う/, "カード名を足して扱う仕組みが無い"]],
  "BS29-069": [[/軽減シンボルすべてを無いものとして扱う/, "軽減シンボルを消す仕組みが無い"], [/『ブロック時』効果は、『アタック時』にも発揮する/, "ブロック時効果をアタック時にも発揮する仕組み（系統の絞りつき）が無い"]],
  "BS29-070": [[/【スピリットソウル】を無いものとして扱い/, "【スピリットソウル】を消す仕組みが無い"]],
  "BS29-071": [[/バースト効果ではドローできない/, "バースト効果のドローを止める仕組みが無い"]],
  "BS29-078": [[/によって自分のライフが減った時/, "このバトル中にライフを減らした相手を破壊する仕組みが無い"]],
  "BS29-081": [[/お互い、デッキを上から1枚ずつオープンする/, "お互いにオープンしてコストを比べる仕組みが無い"]],
  "BS29-082": [[/相手のバースト1つをオープンする/, "相手のバーストをオープンする仕組みが無い"]],
  "BS29-X01": [[/【分散】を持つ自分のスピリットすべてに/, "手札のマジックをコストを支払わずに使う効果を与える仕組みが無い"]],
  "BS29-X02": [[/究極・究極/, "【究極・究極】の仕組みが無い"]],
  "BS29-X04": [[/下にあるカード3枚につき/, "スピリットの下のカードの枚数を数える仕組みが無い"]],
  "BS29-X05": [[/アタックによって相手のライフを減らしたら、相手のライフのコア/, "このターン中のライフを減らした時の効果を置く仕組みが無い"]],
  "BS29-X06": [[/紫シンボルの数だけ追加で発揮する/, "Uトリガーを追加で発揮する仕組みが無い"]],
  "BS29-X07": [[/そのヒット効果のかわりに/, "ヒット効果の置き換えと追加のステップが無い"]],
  "BS29-X08": [[/自分のライフのコアを好きなだけ自分のトラッシュに置く/, "ライフのコアを好きなだけ置いて数える仕組みが無い"], [/消滅\/破壊したスピリット1体につき、相手は、相手の手札1枚を破棄する/, "消滅・破壊した数で相手の手札を破棄させる仕組みが無い"]],
  "BS31-004": [[/真・激突/, "【真・激突】【連刃】のブロッカー指定（相手がブロックするスピリットを自分が指定する）の仕組みが無い"]],
  "BS31-008": [[/【覚醒】でこのスピリットにソウルコアが置かれ/, "【覚醒】でソウルコアが置かれた出来事が無い"]],
  "BS31-010": [[/このスピリットのBP以下/, "「このスピリットのBP以下」の指定と、BP7000以上を破壊したときの追加効果が無い"]],
  "BS31-017": [[/Lvコストを\+2/, "ネクサスのLvコスト（Lv上昇に必要なコア）を増やす仕組みが無い"]],
  "BS31-019": [[/その中のスピリットカード1枚につき/, "破棄したカードの種類を数えて「〜につき」で対象を選び直す部品が無い（count milledF）"]],
  "BS31-028": [[/デッキから召喚されていたら/, "「デッキから召喚された」（召喚元がデッキ）を覚える仕組みが無い"]],
  "BS31-031": [[/オープンする。そのカード/, "オープンして条件に合えばコスト0で召喚、合わなければデッキの下へ（開いたカードの条件分岐＋召喚）が複文で読めない"]],
  "BS31-032": [[/デッキから召喚されていたら/, "「デッキから召喚された」を覚える仕組みが無い"]],
  "BS31-036": [[/コア1個ずつを自分のスピリット2体に置くことで|疲労させることで▷相手のライフ/, "コアを複数の対象に1個ずつ置くコスト・「AかB」の選択コストが読めない"]],
  "BS31-040": [[/デッキから召喚されていたら|ライフが減っていなかった/, "「このターン、自分のライフが減っていなかった」を覚える仕組みが無い"]],
  "BS31-042": [[/手札が増えた/, "「相手の手札が増えた」出来事とその枚数が無い"]],
  "BS31-043": [[/ブロックされない/, "ソウルコアをトラッシュに置くコストの後ろの『相手のスピリットからブロックされない』が読めない"]],
  "BS31-044": [[/バーストを破棄した時|バーストを破棄した/, "「この効果でバーストを破棄した時」（直前のバースト破棄が成功したか）の条件が読めない"]],
  "BS31-045": [[/ライフが減っていなかった/, "「このターン、自分のライフが減っていなかった」を覚える仕組みが無い"]],
  "BS31-048": [[/アタックしなければならない/, "「BP以下の相手のスピリットすべては、可能ならこのスピリットにアタックしなければならない」（指定先つきの強制アタック）が無い"]],
  "BS31-052": [[/デッキ破棄効果/, "「相手のデッキ破棄効果で破棄された時」（トラッシュのカードの誘発）が無い"]],
  "BS31-053": [[/オープンできる枚数を6枚/, "「コストにソウルコアを使用していたら、オープンできる枚数を+」の差し替えが読めない"]],
  "BS31-054": [[/召喚された時/, "「ソウルコアが置かれているなら、〜召喚された時」の複合（条件つきの出来事）が読めない"]],
  "BS31-056": [[/\[?カシャネコ\]?|「カシャネコ」/, "「[名前]以外の」の絞り（notName）が回復させる対象に付いていない"]],
  "BS31-058": [[/本来のコスト以下/, "「そのマジックカードの本来のコスト以下」（出来事のカードのコストを対象の絞りに使う）が無い"]],
  "BS31-060": [[/同じコストのスピリット/, "「アタックしている自分のスピリットと同じコストのスピリットでしかブロックできない」が無い"]],
  "BS31-061": [[/軽減すべてを満たした/, "「召喚できる」＋軽減をすべて満たす扱いの組み合わせが無い"]],
  "BS31-062": [[/召喚する時、このスピリットに青シンボル/, "「〜を召喚する時、このスピリットにシンボルを追加」（手札のカード名を条件にした summonSym）が読めない"]],
  "BS31-063": [[/コアを取り除くことができない/, "手札が相手の効果を受けない＋「コアを取り除けない」の複合が読めない"]],
  "BS31-065": [[/相手のデッキを上から3枚破棄できる/, "「そうしたとき、そのスピリットは疲労状態でフィールドに残る」（破壊の置き換え）が無い"]],
  "BS31-067": [[/効果は発揮しない/, "「コスト4以下の相手のスピリットすべての効果は発揮しない」（効果の無効）が無い"]],
  "BS31-068": [[/相手へのデッキ破棄効果/, "「自分の「相手へのデッキ破棄効果」で〜が破棄された時」の出来事が無い"]],
  "BS31-070": [[/デッキを破棄した時|デッキの上から7枚/, "「このスピリットの効果で相手のデッキを破棄した時、」の出来事が無い"]],
  "BS31-071": [[/ソウルコアが置かれているスピリットでしかブロックできない/, "「ソウルコアが置かれているスピリットでしかブロックできない」が無い"]],
  "BS31-072": [[/相手へのデッキ破棄効果/, "手札のこのカードの「デッキ破棄効果でバースト効果を持つカードが破棄された時」の誘発が無い"]],
  "BS31-086": [[/Lv1BP以下/, "「そのスピリットのLv1BP以下」（出来事のスピリットのLv1BPを絞りにする）が無い"]],
  "BS31-087": [[/破壊されたスピリットのコスト以下/, "「破壊されたスピリットのコスト以下」（出来事のカードのコストを絞りにする）が無い"]],
  "BS31-088": [[/召喚コストにソウルコアを使用することで召喚できる/, "トラッシュのスピリットを「召喚コストにソウルコアを使用することで召喚できる」とする許可が無い"]],
  "BS31-089": [[/減ったライフのコア|神速】で使用するコア/, "減ったライフの数・【神速】のコアの出どころの拡張が無い"]],
  "BS31-091": [[/ターンの最初に|減らされない/, "「ターンの最初に〜召喚された時」「BP以下のアルティメットから減らされない」が無い"]],
  "BS31-092": [[/ライフが減っていなかった|オープンする。そのカード/, "「このターン、自分のライフが減っていなかった」・開いたカードの条件分岐が読めない"]],
  "BS31-094": [[/効果すべてを失う/, "「カード名に〜が入っていない相手のネクサスすべては効果すべてを失う」が無い"]],
  "BS31-095": [[/アタックした時、相手のデッキを上から1枚破棄/, "ネクサスの出来事『自分の青のスピリットがアタックした時』＋破棄＋BP+の複合が読めない"]],
  "BS31-096": [[/アタック時』効果で相手のデッキを破棄した時/, "「『アタック時』効果で相手のデッキを破棄した時」の出来事が無い"]],
  "BS31-097": [[/ソウルコアが置かれている自分のスピリットをBP/, "「ソウルコアが置かれている自分のスピリット」の絞りが無い"]],
  "BS31-098": [[/ソウルコアを使用していたら、BP7000/, "「この効果発揮後、コストの支払いにソウルコアを使用していたら」の複合が読めない"]],
  "BS31-103": [[/同じカード名の自分のスピリットすべて/, "「この効果で回復したスピリットと同じカード名」の絞りが無い"]],
  "BS31-105": [[/破壊された自分のスピリットすべては手札に戻る/, "「破壊された自分のスピリットすべては手札に戻る」（破壊の置き換え）が無い"]],
  "BS31-107": [[/疲労状態でフィールドに残る/, "「このバトルで相手によって破壊された自分のスピリットすべて」の置き換えが無い"]],
  "BS31-111": [[/対象を系統/, "「効果の対象を系統：〜1体につき〜に変更する」が無い"]],
  "BS31-112": [[/破棄する自分の手札の枚数を-1枚/, "「破棄する枚数を-1」（直前の手札破棄の枚数の変更）が読めない"]],
  "BS31-114": [[/コスト0として扱い/, "「相手の合体しているブレイヴすべてをコスト0として扱い」（コストの書き換え）が無い"]],
  "BS31-CP01": [[/ブロックされた時/, "「BP以下の相手のスピリットか、BP以下のアルティメットにブロックされた時」の出来事の絞りが読めない"]],
  "BS31-CP06": [[/召喚された時/, "「ソウルコアが置かれているなら、〜召喚された時」の複合が読めない"]],
  "BS31-X01": [[/連刃】/, "【連刃】（2体でブロックして同時にバトル）の仕組みが無い"]],
  "BS31-X02": [[/ソウルコアを自分のトラッシュに置くことで▷自分のトラッシュ|同じ状態で自分のフィールドに残る/, "トラッシュのカードをコスト0で召喚/合体する選択と、「破棄することで同じ状態で残る」（破壊の置き換え）が無い"]],
  "BS31-X03": [[/オープンする。その中/, "開いたカードのうち条件に合うものを複数召喚する選択が読めない"]],
  "BS31-X04": [[/機巧|デッキの下に戻る/, "「相手のスピリットの効果を受けない」の対象絞り・「手札に戻る相手のスピリットはデッキの下に戻る」（置き換え）が無い"]],
  "BS31-X05": [[/ブロックされない|フラッシュタイミングでコストを支払わずに使用/, "「マジックを使用した時、そのバトルの間ブロックされない」・手札のマジックを無料で使用する許可が無い"]],
  "BS31-X06": [[/コスト3のカード|コスト1につき/, "「破壊したスピリットのコスト1につき」「コスト3のカードが破棄された時」が無い"]],
  "BS31-023": [[/ネクサス1つを指定/, "スピリット/アルティメットと相手のネクサスが混ざった対象を1つ選んでコアを取る指定が読めない"]],
  "BS31-055": [[/ソウルコアを自分のトラッシュに置くことで/, "「系統を持つ自分のスピリットのソウルコアを自分のトラッシュに置くことで」（コストにする自分のスピリットを選ぶ）が読めない"]],
  "BS31-082": [[/指定する。それを手札に戻す/, "「AカードかBカードを1枚指定する」（2種類のどちらか1枚を選ぶ）が読めない"], [/黄シンボル2つ/, "「マジックを使用した時、その効果発揮後、シンボルを〜にする」が無い"]],
  "BS31-084": [[/ドローする枚数を\+1枚/, "直前のドローの枚数を後から変える（draw の枚数の書き換え）が読めない"]],
  "BS31-113": [[/コスト1につき/, "「破壊したスピリットのコスト1につき」（破壊した相手のコストを数える）が無い"]],
  "BS31-CP03": [[/コア1個ずつを系統/, "コアを自分のスピリット2体に1個ずつ置く（複数対象へ分けて置く）が読めない"]],
  "BS31-XX02": [[/白以外|ライフが1/, "「白以外のスピリットがいるなら、このカードはコスト8」（手札のコスト書き換えの条件）が読めない／「相手の効果すべてを受けない」の絞り"]],
  "BS32-016": [[/このスピリットカードは、/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（このスピリットカードは、相手のUトリガー/お互いの「デッキ破棄効果」によって自分のデッキ）"], [/自分の手札3枚までを破棄/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（自分の手札3枚までを破棄することで▷その破棄したカード1枚につき、相手のスピリット1体を）"]],
  "BS32-018": [[/このスピリットにソウルコ/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（このスピリットにソウルコアが置かれているなら、系統：「主君」/「家臣」を持つ自分のスピリ）"]],
  "BS32-020": [[/自分のスピリットのソウル/, "ソウルコアを別のスピリットへ移す文が読めない（自分のスピリットのソウルコアを、そのスピリット以外の自分のスピリットに置ける。）"]],
  "BS32-021": [[/手札のこのカードは、召喚/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（手札のこのカードは、召喚コストの支払いと上に置くコアをリザーブから使用して召喚できる。召）"]],
  "BS32-022": [[/このスピリットにソウルコ/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（このスピリットにソウルコアが置かれているなら、自分の手札にある系統：「忍風」を持つスピリ）"]],
  "BS32-023": [[/相手の手札が5枚以上/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（相手の手札が5枚以上）"]],
  "BS32-026": [[/相手のフィールドの⟦両⟧/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（相手のフィールドの⟦両⟧スピリット/ネクサスの色が2色以上）"], [/相手のスピリット1体を疲労させる。相手のフィールド/, "「相手のフィールドの色が2色以上のとき、かわりに」（フィールドの色数の条件＋置き換え）が読めない"]],
  "BS32-027": [[/そのバースト発動後、バー/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（そのバースト発動後、バースト効果を持つ自分のスピリット1体をバーストとしてセットできる）"]],
  "BS32-031": [[/ソウルコアが置かれている/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（ソウルコアが置かれている自分のスピリットが相手の効果の対象になるとき、手札にあるこのスピ）"]],
  "BS32-032": [[/ソウルコアが置かれている/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（ソウルコアが置かれている自分のスピリットが相手の効果の対象になるとき、手札にあるこのスピ）"]],
  "BS32-033": [[/ソウルコアが置かれている/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（ソウルコアが置かれている自分のスピリットが相手の効果の対象になるとき、手札にあるこのスピ）"]],
  "BS32-035": [[/そのバースト発動後、この/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（そのバースト発動後、このバトル中、このスピリットは、相手のマジックの効果を受けない）"]],
  "BS32-039": [[/自分がマジックカードを手/, "『手元』（オープンして手元に置く）の仕組みが無い（自分がマジックカードを手札から使用した時、その効果発揮後、そのマジックカードをオープンし）"]],
  "BS32-040": [[/このスピリットカードは、/, "スピリットカードをマジックカードとしても使う（カードの種類が2つ）仕組みが無い（このスピリットカードは、マジックカードとしても扱う。）"], [/（この効果は、フィールド/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（（この効果は、フィールドにいるなら、使用できない））"], [/このバトルが終了した時、/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（このバトルが終了した時、自分のライフが2以下なら、アタックステップを終了する。）"]],
  "BS32-042": [[/このスピリットカードは、/, "スピリットカードをマジックカードとしても使う（カードの種類が2つ）仕組みが無い（このスピリットカードは、マジックカードとしても扱う。）"], [/（この効果は、フィールド/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（（この効果は、フィールドにいるなら、使用できない））"], [/相手のスピリット1体を指/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（相手のスピリット1体を指定する。このターン中、それをBP-4000する。この効果でBP0）"]],
  "BS32-043": [[/自分の手元にあるバースト/, "『手元』（オープンして手元に置く）の仕組みが無い（自分の手元にあるバースト効果を持つカード1枚をセットできる。）"]],
  "BS32-045": [[/【起導】でこのバーストが/, "【起導】の続きの文（バースト発動後の追加効果・手札のセット等）が読めない（【起導】でこのバーストが発動していたなら、さらに、自分のトラッシュにあるマジックカード1）"]],
  "BS32-047": [[/自分が\[蓮華王センジュ\]/, "「好きなだけ」（コスト・対象の数を後で決める）が読めない（自分が[蓮華王センジュ]を召喚する時、自分のネクサスを好きなだけ疲労させることで▷この効）"]],
  "BS32-048": [[/効果を持つお互いのスピリ/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（効果を持つお互いのスピリットすべての効果は発揮しない。）"], [/このスピリットにソウルコ/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（このスピリットにソウルコアが置かれているなら、『破壊時』相手の効果で破壊されたなら、この）"]],
  "BS32-051": [[/このスピリットは、ターン/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（このスピリットは、ターンに2回まで、自分のネクサス1つを疲労させることで回復する。）"], [/自分のスピリットが【強襲/, "【強襲】（ネクサスを疲労させて回復する・回数）の読み替えが無い（自分のスピリットが【強襲】を発揮するとき、自分のトラッシュのネクサスカード1枚を指定する）"]],
  "BS32-054": [[/自分の手札\/トラッシュに/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（自分の手札/トラッシュにあるネクサスカード3枚までをコストを支払わずに配置できる）"], [/このスピリットは、ターン/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（このスピリットは、ターンに3回まで、自分のネクサス1つを疲労させることで回復する。）"]],
  "BS32-055": [[/BP5000以下の相手の/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（BP5000以下の相手のスピリット1体か、相手のネクサス1つを破壊する）"]],
  "BS32-056": [[/バトル終了時、ターンに1/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（バトル終了時、ターンに1回、自分のトラッシュにあるソウルコアを自分の赤1色のスピリットに）"]],
  "BS32-058": [[/自分のターンの最初のアタ/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（自分のターンの最初のアタックのとき、このスピリットのソウルコアをこのスピリット以外の自分）"]],
  "BS32-061": [[/『相手のアタックステップ』/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（）"], [/自分のネクサス1つを疲労/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（自分のネクサス1つを疲労させることで▷このスピリットを回復させる。）"]],
  "BS32-062": [[/自分のバーストをセットし/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（自分のバーストをセットしているなら、このネクサスに赤のシンボル1つを追加する。）"], [/このネクサスのソウルコア/, "ソウルコアを別のスピリットへ移す文が読めない（このネクサスのソウルコアを自分のスピリットに置くことで▷そのスピリットのBP以下の相手の）"]],
  "BS32-063": [[/このネクサスのソウルコア/, "ソウルコアを別のスピリットへ移す文が読めない（このネクサスのソウルコアを自分のスピリットに置くことで▷相手のスピリット1体を指定する）"]],
  "BS32-066": [[/自分の【影武者】でスピリ/, "【影武者】（効果の対象になるとき手札から召喚して対象を変える）が無い（自分の【影武者】でスピリットカードを召喚する時、このネクサスを疲労させることで▷コストを）"], [/相手の効果によって相手の/, "「相手の手札が増えた」出来事が無い（相手の効果によって相手の手札が増えた時、増えたカード1枚につき、相手は、相手の手札1枚を）"]],
  "BS32-067": [[/自分のライフは、ターンご/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（自分のライフは、ターンごとに、相手のスピリット/アルティメット1体から1までしか減らされ）"], [/相手のスピリットがアタッ/, "ソウルコアを別のスピリットへ移す文が読めない（相手のスピリットがアタックした時、このネクサスのソウルコアを自分のスピリットに置くことで）"]],
  "BS32-068": [[/自分の手札にあるスピリッ/, "『手元』（オープンして手元に置く）の仕組みが無い（自分の手札にあるスピリットカード/マジックカード1枚をオープンして手元に置くことで▷1枚）"], [/スピリット\/アルティメッ/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（スピリット/アルティメット/マジックの効果で回復した赤/緑/青のスピリット/アルティメッ）"]],
  "BS32-069": [[/このネクサスのソウルコア/, "ソウルコアを別のスピリットへ移す文が読めない（このネクサスのソウルコアを自分のスピリットに置くことで▷このターン中、シンボル2つ以上の）"]],
  "BS32-072": [[/【起導】でこのバーストが/, "【起導】の続きの文（バースト発動後の追加効果・手札のセット等）が読めない（【起導】でこのバーストが発動していたなら、さらに、このターン中、自分のスピリットすべてに）"]],
  "BS32-074": [[/自分のスピリットを好きな/, "「好きなだけ」（コスト・対象の数を後で決める）が読めない（自分のスピリットを好きなだけ破壊することで▷破壊した自分のスピリット1体につき、自分のト）"]],
  "BS32-077": [[/その中のコスト5以下のス/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（その中のコスト5以下のスピリットカードすべてを、コストを支払わずに召喚できる）"], [/そのスピリットがBP10/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（そのスピリットがBP10000以上）"]],
  "BS32-079": [[/【起導】でこのバーストが/, "【起導】の続きの文（バースト発動後の追加効果・手札のセット等）が読めない（【起導】でこのバーストが発動していたなら、さらに、このバトル中、アタックしている自分のス）"]],
  "BS32-080": [[/自分はデッキから1枚ドロ/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（自分はデッキから1枚ドローし、自分か相手のスピリット1体を指定する）"]],
  "BS32-081": [[/相手のスピリット\/アルテ/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（相手のスピリット/アルティメット1体を指定する。このターン中、それはアタック/ブロックで）"]],
  "BS32-082": [[/相手の合体しているブレイ/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（相手の合体しているブレイヴすべてを破壊する）"], [/系統：「闘神」を持つ自分/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（系統：「闘神」を持つ自分のスピリット1体を回復させ、このターン中、そのスピリットが持つ最）"]],
  "BS32-CP01": [[/その中のSバースト効果を/, "【起導】の続きの文（バースト発動後の追加効果・手札のセット等）が読めない（その中のSバースト効果を持つカードと、系統：「起導者」を持つスピリットカード1枚ずつを手）"]],
  "BS32-X01": [[/このスピリットにソウルコ/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（このスピリットにソウルコアが置かれているなら、この効果でスピリットを破壊したら、さらに、）"]],
  "BS32-X02": [[/このスピリットにソウルコ/, "ネクサスのLvコストを増減する仕組みが無い（このスピリットにソウルコアが置かれているなら、コスト0/2/4/7の相手のスピリットすべ）"], [/系統：「主君」\/「家臣」/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（系統：「主君」/「家臣」を持つスピリットカードを戻した時、相手は、相手のスピリット1体を）"]],
  "BS32-X03": [[/このスピリットのコア2個/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（このスピリットのコア2個か、ソウルコア1個を自分のリザーブに置くことで▷相手のスピリット）"]],
  "BS32-X04": [[/系統：「主君」\/「家臣」/, "【影武者】（効果の対象になるとき手札から召喚して対象を変える）が無い（系統：「主君」/「家臣」を持つ自分のスピリットが相手の効果の対象になるとき、そのスピリッ）"], [/系統：「機巧」を持つ自分/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（系統：「機巧」を持つ自分のスピリット1体を手札に戻すことで▷このスピリットは回復し、この）"]],
  "BS32-X05": [[/系統：「主君」\/「妖戒」/, "スピリットカードをマジックカードとしても使う（カードの種類が2つ）仕組みが無い（系統：「主君」/「妖戒」を持つ自分のスピリットカードすべてを、“[フラッシュ] 相手のス）"], [/このスピリットにソウルコ/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（このスピリットにソウルコアが置かれているなら、スピリットカードをマジックカードとして使用）"]],
  "BS32-XX01": [[/自分のフィールドに緑のシ/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（自分のフィールドに緑のシンボルしかないなら、コアステップで得られるコアを+3個する。）"], [/自分のフィールド\/リザー/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（自分のフィールド/リザーブ/トラッシュにコアが30個以上あるなら、自分の効果で疲労した相）"]],
  "BS32-XX02": [[/自分のフィールドに黄のシ/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（自分のフィールドに黄のシンボルしかないなら、自分のライフが0になってもゲームに敗北しない）"], [/自分のライフのコアが0個/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（自分のライフのコアが0個なら、自分のデッキを上から6枚トラッシュに置く。この効果は重複し）"], [/自分の黄のシンボルが10/, "対応する出来事・置き換え・絞りのいずれかの部品が無い（自分の黄のシンボルが10個以上あるなら、相手のスピリット/アルティメットすべてをBP0に）"]],
  // 7期 BS38（2026-12-19 v5.73）：仕組みを先に作ったあとの残り（理由は scratch/int/automan.js の型）
  "BS38-002": [[/寅の十二神皇リボル・ティーガ\]の効果でオ/, "オープンされたカードを召喚する仕組みが無い"]],
  "BS38-006": [[/寅の十二神皇リボル・ティーガ\]の効果でオ/, "オープンされたカードを召喚する仕組みが無い"]],
  "BS38-012": [[/の異なる、カード名に「四騎龍」と入ってい/, "この文を自動で処理する部品が無い"]],
  "BS38-016": [[/るこのスピリットカードは、系統：「死竜」/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"]],
  "BS38-037": [[/札にある\[申の十二神皇ハヌマーリン\]を召/, "手元のカードを使う効果の仕組みが無い"]],
  "BS38-039": [[/漂精」を持つ自分のスピリットがコスト4以/, "この文を自動で処理する部品が無い"]],
  "BS38-046": [[/トの低い相手のスピリット\/アルティメット/, "この文を自動で処理する部品が無い"]],
  "BS38-047": [[/ッキを上から、アタックしているスピリット/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS38-051": [[/ザーブのソウルコアをゲームから除外すると/, "【ソウルドライブ】の読み取りが足りない"]],
  "BS38-053": [[/ーがヒットした時、相手のスピリットすべて/, "XUトリガーの仕組みが無い"], [/ガーがヒットした時、疲労状態の相手のスピ/, "XUトリガーの仕組みが無い"]],
  "BS38-057": [[/たUトリガー1回につき、自分の手札\/トラ/, "この文を自動で処理する部品が無い"]],
  "BS38-061": [[/トリガーがヒットした時、ヒットしたUトリ/, "この出来事の読み取りが無い"]],
  "BS38-068": [[/ピリット1体を指定する。それのコア1個を/, "この出来事の読み取りが無い"]],
  "BS38-069": [[/ピリット1体を破壊する。自分はデッキから/, "この文を自動で処理する部品が無い"]],
  "BS38-072": [[/ピリット1体を回復させる。このターン中、/, "この出来事の読み取りが無い"]],
  "BS38-076": [[/ーする。その後、自分の手札2枚を破棄する/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS38-CP01": [[/イヴの左右に系統：「神皇」を持つスピリッ/, "異魔神ブレイヴの左右の合体の仕組みが無い"]],
  "BS38-CP02": [[/イヴの左右に系統：「神皇」を持つスピリッ/, "異魔神ブレイヴの左右の合体の仕組みが無い"]],
  "BS38-CP03": [[/イヴの左右に系統：「神皇」\/「十冠」を持/, "異魔神ブレイヴの左右の合体の仕組みが無い"]],
  "BS38-CP04": [[/スト発動時に消滅\/破壊された、自分のトラ/, "【起導】に関わるこの効果の読み取りが無い"]],
  "BS38-CP06": [[/のバーストは、\[相手のスピリット\/アルテ/, "バーストに関わるこの効果の読み取りが無い"], [/ている自分のバーストが、相手によって破棄/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS38-CP08": [[/札にある、系統：「異合」を持つスピリット/, "この文を自動で処理する部品が無い"]],
  "BS38-RV X01": [[/リットは異魔神ブレイヴを左右に1つずつ合/, "異魔神ブレイヴの左右の合体の仕組みが無い"]],
  "BS38-RV X02": [[/でトラッシュに置かれる、ソウルコア以外の/, "《封印》に関わるこの効果の読み取りが無い"]],
  "BS38-RV X03": [[/神皇」\/「十冠」を持つ自分のスピリットが/, "この出来事の読み取りが無い"], [/レイヴとの合体時、このスピリットのアタッ/, "異魔神ブレイヴの左右の合体の仕組みが無い"]],
  "BS38-RV X05": [[/神皇」\/「十冠」を持つ自分のスピリットが/, "この出来事の読み取りが無い"]],
  "BS38-RV X06": [[/以上のスピリット状態の自分の異魔神ブレイ/, "異魔神ブレイヴの左右の合体の仕組みが無い"]],
  "BS38-RV007": [[/\]【アクセル】コスト4紫紫（この効果は手/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS38-RV010": [[/シュ\]【ソウル神速】『お互いのアタックス/, "【ソウル神速】の仕組みが無い"], [/るこのスピリットカードは、リザーブのソウ/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"]],
  "BS38-RV012": [[/リットカードが手元にあるなら、お互いのデ/, "手元のカードを使う効果の仕組みが無い"]],
  "BS38-RV015": [[/で召喚したスピリット1体につき、ボイドか/, "《封印》に関わるこの効果の読み取りが無い"]],
  "BS38-RV025": [[/たスピリットを分離し、そのスピリットだけ/, "合体に関わるこの効果の読み取りが無い"]],
  "BS38-RV028": [[/以下のスピリット\/アルティメットがアタッ/, "この出来事の読み取りが無い"]],
  "BS38-RV031": [[/イフのコア1個を自分のトラッシュに置くこ/, "《封印》に関わるこの効果の読み取りが無い"]],
  "BS38-RV033": [[/復した赤\/緑\/白\/青のスピリットすべてを/, "この文を自動で処理する部品が無い"]],
  "BS38-RV035": [[/召喚時』効果は発揮されない。自分が封印中/, "《封印》に関わるこの効果の読み取りが無い"]],
  "BS38-RV037": [[/ピリット\/アルティメット1体を疲労させる/, "この文を自動で処理する部品が無い"]],
  "BS38-RV038": [[/ン中、相手の効果と、相手のコスト4以上の/, "《封印》に関わるこの効果の読み取りが無い"]],
  "BS38-RV039": [[/ン中、スピリット\/アルティメット1体は効/, "効果を失わせるこの書き方の読み取りが無い"]],
  "BS38-X01": [[/シュ\]【アクセル】コスト4赤赤白（この効/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS38-X04": [[/\[《バースト封印》：自分のライフ減少後\]/, "《封印》に関わるこの効果の読み取りが無い"], [/イフが3以下なら、このスピリットカードを/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BS38-X05": [[/神皇」\/「十冠」を持つ自分のスピリットが/, "《封印》に関わるこの効果の読み取りが無い"]],
  "BS38-X06": [[/リットのソウルコアをゲームから除外すると/, "【ソウルドライブ】の読み取りが足りない"]],
  "BS38-XX01": [[/リットのソウルコアをゲームから除外すると/, "【ソウルドライブ】の読み取りが足りない"]],
  "BS38-XX02": [[/札にあるスピリットカード\/マジックカード/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  // 7期 BS39（2026-12-20 v5.74）：仕組みを先に作ったあとの残り（理由は scratch/int/automan.js の型を見直したもの）
  "BS39-007": [[/ウルコアが除外されているなら、自分の\[獄/, "【ソウルドライブ】の読み取りが足りない"]],
  "BS39-009": [[/スト発動時に効果で召喚された相手のスピリ/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS39-012": [[/手札1枚を同時に破棄する。相手の破棄した/, "手札を同時に破棄してコストを比べる仕組みが無い"]],
  "BS39-014": [[/の相手のスピリット\/アルティメット1体を/, "破壊したスピリットのシンボルを得る仕組みが無い"]],
  "BS39-017": [[/ルティメットカードを召喚する時、このスピ/, "究極シンボルを足す仕組みが無い"]],
  "BS39-018": [[/マジックのバースト効果で、メイン\/フラッ/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS39-021": [[/爪鳥」\/「遊精」を持つ自分のスピリットが/, "フィールドに残る置き換えの仕組みが無い"]],
  "BS39-023": [[/果名に「神速」と入っている効果を持つスピ/, "コストを書き換える仕組みが無い"]],
  "BS39-025": [[/コスト3以下のスピリットカード\/アルティ/, "軽減シンボルによる軽減を止める仕組みが無い"]],
  "BS39-031": [[/リットカードは、自分の\[未の十二神皇グロ/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"], [/ッキが破棄された時、破棄されたスピリット/, "自分のデッキが破棄された時の出来事の仕組みが無い"]],
  "BS39-036": [[/リットにソウルコアが置かれているなら、自/, "【増食】を変える・使う効果の仕組みが無い"]],
  "BS39-037": [[/ピリット1体をデッキの下に戻すことで▷相/, "相手のトラッシュのカードを召喚する仕組みが無い"]],
  "BS39-040": [[/リットカードを召喚する時、系統：「漂精」/, "コストを書き換える仕組みが無い"]],
  "BS39-042": [[/神皇」\/「十冠」を持つ自分のスピリット1/, "フィールドのスピリットのコストを変える仕組みが無い"]],
  "BS39-045": [[/効果でアルティメットカードを召喚する時、/, "効果での召喚に条件を付ける仕組みが無い"]],
  "BS39-053": [[/イヴの左右に系統：「爪鳥」\/「遊精」を持/, "異魔神ブレイヴの左右の合体の仕組みが無い"]],
  "BS39-058": [[/リットを最高Lvとして扱う。このブレイヴ/, "異魔神ブレイヴの左右の合体の仕組みが無い"]],
  "BS39-061": [[/札にある系統：「神皇」を持つスピリットカ/, "軽減シンボルの色を変える仕組みが無い"]],
  "BS39-062": [[/「神速」と入っている効果を使用するとき、/, "ネクサスのコアをリザーブにあるものとして扱う仕組みが無い"]],
  "BS39-063": [[/以下の相手のスピリット\/アルティメットの/, "ライフの減り方を変える仕組みが無い"], [/サスにソウルコアが置かれているなら、自分/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS39-064": [[/でオープンされたこのネクサスカードは、コ/, "【増食】を変える・使う効果の仕組みが無い"]],
  "BS39-065": [[/強奪】で、相手のスピリットカードも選べる/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS39-RV003": [[/この「BP破壊効果」の上限を\+3000する/, "「BP破壊効果」の上限を変える仕組みが無い"]],
  "BS39-RV006": [[/ているこのカードは相手によって破棄されな/, "セットしたバーストの耐性の仕組みが無い"], [/神皇」\/「妖蛇」を持つ自分のスピリットす/, "フィールドに残る置き換えの仕組みが無い"]],
  "BS39-RV010": [[/了時、自分の合体スピリットのブレイヴ1つ/, "合体に関わるこの効果の読み取りが無い"]],
  "BS39-RV019": [[/リットが相手の効果の対象になるとき、この/, "この絞りの耐性の仕組みが無い"]],
  "BS39-RV033": [[/「装甲」と入っている効果を持つ自分のスピ/, "【装甲】の指定の色を見る耐性の仕組みが無い"]],
  "BS39-RV X02": [[/ピリット\/アルティメットすべてのコア1個/, "「次の自分のスタートステップまで」の期間の仕組みが無い"]],
  "BS39-RV X03": [[/系統：「遊精」\/「爪鳥」\/「異魔神」を持/, "系統を持たないカードを疲労状態で召喚させる仕組みが無い"], [/ト\/アルティメットすべてのコアは、取り除/, "コアを取り除けなくする仕組みが無い"]],
  "BS39-RV X04": [[/神皇」を持つ自分のスピリットすべてに“【/, "この絞りの耐性の仕組みが無い"]],
  "BS39-RV X06": [[/リットの効果で相手のデッキからスピリット/, "この出来事の読み取りが無い"], [/リットが回復状態の間、相手のライフを減ら/, "回復状態の間ライフを減らせない制限の仕組みが無い"]],
  "BS39-X01": [[/神皇」\/「十冠」を持つ自分のスピリットと/, "数を決めて好きなだけ破壊し、指定アタックとライフを減らす組み合わせの仕組みが無い"]],
  "BS39-X02": [[/神皇」を持つ自分のスピリットがアタックし/, "ブロックにコストを課す仕組みが無い"]],
  "BS39-X03": [[/シュ\]【雷神速】『お互いのアタックステッ/, "【雷神速】の仕組みが無い"], [/支払うことで▷系統：「神皇」を持つ自分の/, "このスピリットのコアの数以下からブロックされない仕組みが無い"]],
  "BS39-X04": [[/リットは、このスピリットの色の相手のスピ/, "この絞りの耐性の仕組みが無い"], [/リットは自分の手元にあるブレイヴカードの/, "手元のカードを使う効果の仕組みが無い"], [/元にある系統：「異魔神」を持つブレイヴカ/, "異魔神ブレイヴの左右の合体の仕組みが無い"]],
  "BS39-X05": [[/札の【アクセル】\/マジックカードをコスト/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS39-X06": [[/札すべてを見て、その中のマジックカード1/, "相手のマジックの効果を使う仕組みが無い"], [/3回まで、相手の手札が減った時、系統：「/, "相手の手札が減った時の出来事の仕組みが無い"]],
  // 7期 BS40（2026-12-20 v5.75）：仕組みを先に作ったあとの残り（理由は scratch/int/automan.js の型を見直したもの）
  "BS40-005": [[/リットカードが効果名に「砲撃」を含む効果/, "効果名に「砲撃」を含む効果でオープンされた時の出来事の仕組みが無い"]],
  "BS40-006": [[/の「BP\+」を無視して、BP合計8000/, "ブレイヴの「BP+」を除いたBPの合計の仕組みが無い"]],
  "BS40-008": [[/るこのスピリットカードは、相手の「手札の/, "この絞りの耐性の仕組みが無い"]],
  "BS40-009": [[/00以下の相手のスピリット\/アルティメッ/, "トラッシュのコアを好きなだけ配る仕組みが無い"]],
  "BS40-019": [[/ピリット1体を指定する。それのコア1個を/, "名前で選ぶ煌臨元カードを破棄する仕組みが無い"]],
  "BS40-020": [[/札\/トラッシュにある、系統：「妖蛇」を持/, "この文を自動で処理する部品が無い"]],
  "BS40-022": [[/ているこのバーストは相手の「バーストを発/, "この絞りの耐性の仕組みが無い"]],
  "BS40-033": [[/ン中、このスピリットに《煌臨》したスピリ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS40-040": [[/ドに【煌臨中】のカードがフィールドを離れ/, "《煌臨》に関わるこの効果の読み取りが無い"], [/はない相手のスピリット\/アルティメット1/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BS40-042": [[/リットカードをコストを支払わずに召喚する/, "この絞りの耐性の仕組みが無い"], [/を2回続けて行う/, "この文を自動で処理する部品が無い"], [/やすかわりに、相手のスピリット\/アルティ/, "置き換え（かわりに）の仕組みが無い"]],
  "BS40-048": [[/ッキの上から3枚をオープンできる。その中/, "この文を自動で処理する部品が無い"]],
  "BS40-052": [[/ウルコアをトラッシュに置かずに、このスピ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS40-062": [[/戌の十二神皇グリードッグ\]がバトルしてい/, "相手の「手札は効果を受けない」効果を無効にする仕組みが無い"]],
  "BS40-065": [[/ッキの上から5枚を破棄する。この効果でマ/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BS40-068": [[/ピリット\/アルティメットのアタックで自分/, "この文を自動で処理する部品が無い"], [/のスピリットすべてのLv2コストを-1す/, "コストを書き換える仕組みが無い"]],
  "BS40-070": [[/サスのコアすべて（最低3個）を自分のトラ/, "この文を自動で処理する部品が無い"]],
  "BS40-073": [[/ン、自分が《煌臨》していた時、自分のトラ/, "「次の相手のターンの間」の期間の仕組みが無い"]],
  "BS40-075": [[/】の自分のスピリットがいるなら、系統：「/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS40-078": [[/ン中、系統：「地竜」を持つ自分のスピリッ/, "この文を自動で処理する部品が無い"]],
  "BS40-083": [[/スト発動時に紫のスピリットが消滅\/破壊さ/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS40-088": [[/スト発動時に減ったライフのコア1個につき/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS40-089": [[/ッキの上から2枚をオープンする。その中の/, "この文を自動で処理する部品が無い"]],
  "BS40-091": [[/なっている自分のスピリットカード1枚を、/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS40-093": [[/】の自分のスピリット1体を破壊することで/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS40-CP01": [[/ィールドが【赤シンボルのみ＆3つ以上】の/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS40-CP02": [[/ィールドが【緑シンボルのみ＆3つ以上】の/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS40-CP03": [[/ィールドが【白シンボルのみ＆3つ以上】の/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS40-RV002": [[/ン中、このスピリットに《煌臨》した赤のス/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS40-RV004": [[/元カードが、このカードに【煌臨中】のスピ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS40-RV006": [[/リットがバトルしているなら、バトルしてい/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS40-RV009": [[/リットに《煌臨》で系統：「天霊」を持つカ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS40-RV010": [[/ピリット\/アルティメット1体を指定する。/, "「この効果をもう1度だけ発揮できる」の仕組みが無い"], [/札の【アクセル】1枚を、フラッシュタイミ/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS40-RV012": [[/リットカードをコストを支払わずに召喚する/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS40-X01": [[/リットの煌臨元カード1枚を破棄することで/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS40-X02": [[/札を好きなだけ破棄できる。この効果で破棄/, "この文を自動で処理する部品が無い"], [/リットが相手の効果でフィールドを離れると/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS40-X03": [[/札にある《煌臨》を持つスピリットカード3/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS40-X04": [[/るこのスピリットカードは相手の効果を受け/, "この絞りの耐性の仕組みが無い"]],
  "BS40-X05": [[/】の自分のスピリットすべては、このスピリ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS40-X06": [[/リットの煌臨元カード3枚までを破棄できる/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS40-XX01": [[/元カードが、このカードに【煌臨中】の青の/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS40-XX02": [[/シュ\]《煌臨：邪神＆コスト6以上》『お互/, "ソウルコアの扱いのこの読み取りが無い"], [/手のスピリット1体を指定する。それのコア/, "特定のカードに煌臨した時の追加の仕組みが無い"], [/3回、自分の手札1枚を破棄することで▷⟦/, "この文を自動で処理する部品が無い"]],
  // 7期 BS41（2026-12-20 v5.76）：仕組みを先に作ったあとの残り（理由は scratch/int/automan.js の型を見直したもの）
  "BS41-006": [[/ッキの上から5枚をオープンできる。その中/, "この文を自動で処理する部品が無い"]],
  "BS41-007": [[/レイヴ\/ネクサス、どちらか1つを破壊でき/, "このスピリットを煌臨元カードとして下に追加する仕組みが無い"], [/リットのBP以下の相手のスピリット1体を/, "このスピリットを煌臨元カードとして下に追加する仕組みが無い"]],
  "BS41-010": [[/ているこのバーストが相手によって破棄され/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS41-021": [[/札\/トラッシュにある系統：「虚神」を持つ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS41-023": [[/ラッシュにあるカード名に「魔界」を含むス/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS41-026": [[/リットが合体していないなら、このスピリッ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS41-027": [[/ラッシュにあるスピリットカードすべては、/, "この文を自動で処理する部品が無い"]],
  "BS41-030": [[/リットと系統：「誕晶神」を持つ自分のスピ/, "フィールドに残る置き換えの仕組みが無い"]],
  "BS41-031": [[/トすべてのソウルコア以外のコアは、取り除/, "コアを取り除けなくする仕組みが無い"]],
  "BS41-032": [[/体していないカード名：「ヒナレンカク」を/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS41-033": [[/ッキの上から3枚をオープンできる。その中/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS41-045": [[/リットカードをコストを支払わずに召喚する/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS41-053": [[/リットが合体していないなら、このスピリッ/, "《煌臨》に関わるこの効果の読み取りが無い"], [/リットの効果でカード名：「モビルペンタン/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS41-054": [[/ピリットのコア1個を他の相手のスピリット/, "この文を自動で処理する部品が無い"]],
  "BS41-055": [[/リットに《煌臨》で系統：「天霊」を持つカ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS41-056": [[/ッキの上から5枚をオープンできる。その中/, "この文を自動で処理する部品が無い"]],
  "BS41-057": [[/でオープンされたこのスピリットカードは、/, "【増食】を変える・使う効果の仕組みが無い"]],
  "BS41-059": [[/リットの黄の煌臨元カード1枚につき、この/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS41-061": [[/に「海賊」を含む自分のスピリットすべては/, "この文を自動で処理する部品が無い"]],
  "BS41-062": [[/トラッシュにあるスピリットカードすべては/, "この文を自動で処理する部品が無い"]],
  "BS41-066": [[/リットカードは、コア1個以上の自分の青の/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS41-067": [[/リットの煌臨元カード1枚を破棄することで/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS41-069": [[/効果以外で相手がコストを支払わずにスピリ/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"], [/バースト効果以外でコストを支払わずにスピ/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS41-072": [[/果で破壊した相手のスピリット\/アルティメ/, "この文を自動で処理する部品が無い"]],
  "BS41-074": [[/妖蛇」を持つ自分のスピリットが相手によっ/, "この文を自動で処理する部品が無い"]],
  "BS41-076": [[/のスピリット\/アルティメットすべてのコア/, "この文を自動で処理する部品が無い"]],
  "BS41-077": [[/ラッシュにあるスピリットカード\/ブレイヴ/, "この文を自動で処理する部品が無い"]],
  "BS41-078": [[/るかわりに、自分のデッキの上から2枚をオ/, "置き換え（かわりに）の仕組みが無い"]],
  "BS41-079": [[/ッキは、相手の「デッキ破棄効果」では、タ/, "この文を自動で処理する部品が無い"]],
  "BS41-080": [[/デッキ破棄効果」で、自分のデッキが1度に/, "この文を自動で処理する部品が無い"]],
  "BS41-081": [[/異魔神ブレイヴのシンボルは0になり、系統/, "異魔神ブレイヴのシンボルを0にする仕組みが無い"], [/るかわりに、自分のトラッシュの系統：「天/, "置き換え（かわりに）の仕組みが無い"]],
  "BS41-084": [[/2つ以上の相手のスピリット\/アルティメッ/, "破壊したスピリットの効果を止める仕組みが無い"]],
  "BS41-085": [[/ラッシュにある、スピリットカード1枚か、/, "この文を自動で処理する部品が無い"]],
  "BS41-090": [[/ル中、自分のスピリット1体は疲労状態でブ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS41-091": [[/ン中、相手によって自分のライフが減るとき/, "ライフの減り方を変える仕組みが無い"]],
  "BS41-093": [[/ピリット1体を指定する。このターン中、そ/, "この絞りの耐性の仕組みが無い"]],
  "BS41-094": [[/ッキの上から3枚をオープンする。その中の/, "この文を自動で処理する部品が無い"]],
  "BS41-CP01": [[/ィールドが【紫シンボルのみ＆3つ以上】の/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS41-CP02": [[/ラッシュが【緑シンボルのみ＆3つ以上】の/, "手元のカードを使う効果の仕組みが無い"]],
  "BS41-CP03": [[/ィールドが【青シンボルのみ＆3つ以上】で/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS41-CP04": [[/リットカードのコストを、自分のライフと同/, "この文を自動で処理する部品が無い"], [/ピリット\/アルティメットは、可能ならブロ/, "《煌臨》に関わるこの効果の読み取りが無い"], [/リットに《煌臨》で系統：「星竜」を持つス/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS41-CP05": [[/ラッシュにある系統：「呪鬼」を持つスピリ/, "コスト合計で召喚した数で数える仕組みが無い"]],
  "BS41-CP07": [[/分のスタートステップ』まで、系統：「武装/, "この絞りの耐性の仕組みが無い"]],
  "BS41-CP08": [[/札の、カード名：「天使長ソフィア」以外の/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS41-CP09": [[/リットは、ターンに2回まで、自分のネクサ/, "この出来事の読み取りが無い"]],
  "BS41-RV003": [[/元カードが自分の効果で破棄された時、相手/, "《煌臨》に関わるこの効果の読み取りが無い"], [/のスピリットが相手の効果でフィールドを離/, "この文を自動で処理する部品が無い"]],
  "BS41-RV007": [[/煌臨》で系統：「虚神」を持つスピリットカ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS41-RV008": [[/リットは疲労状態でブロックでき、このスピ/, "この文を自動で処理する部品が無い"], [/ジックカード\/【アクセル】を使用した時、/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS41-RV010": [[/リットの煌臨元になっている系統：「虚神」/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS41-X01": [[/の「BP\+」を無視して、BP10000以/, "この文を自動で処理する部品が無い"], [/リットの赤の煌臨元カード3枚を破棄するこ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS41-X04": [[/ドに【煌臨中】のカードが相手の効果でフィ/, "《煌臨》に関わるこの効果の読み取りが無い"], [/煌臨中ではない相手のスピリットすべてを手札に戻す/, "この文を自動で処理する部品が無い"], [/リットを、《煌臨》を持つ自分のスピリット/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS41-X05": [[/札にある系統：「天霊」を持つカード1枚を/, "《煌臨》に関わるこの効果の読み取りが無い"], [/自分はフラッシュタイミングを先に行う/, "この文を自動で処理する部品が無い"]],
  "BS41-X06": [[/クサスを、《煌臨》を持つ自分のスピリット/, "《煌臨》に関わるこの効果の読み取りが無い"], [/されなかった時、このスピリットの煌臨元カ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS41-XX02": [[/札が5枚以上なら、相手は、デッキ\/オープ/, "この文を自動で処理する部品が無い"], [/札が4枚以上なら、このターン、自分のライ/, "この文を自動で処理する部品が無い"]],
  // 7期 BS42（2026-12-20 v5.77）：仕組みを先に作ったあとの残り（理由は scratch/int/automan.js の型を見直したもの）
  "BS42-004": [[/リットカードが手元にあるなら、お互い、系/, "手元にあるあいだブレイヴの召喚・合体を止める仕組みが無い"], [/シュ\]【アクセル】コスト4赤赤赤（この効/, "【アクセル】の発揮後にこのカードを手元に置く仕組みが無い"]],
  "BS42-005": [[/誕晶神」を持つ自分のスピリットがいるなら/, "この文を自動で処理する部品が無い"]],
  "BS42-011": [[/リットに《煌臨》でカードを重ねるとき、自/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS42-013": [[/リットカードは、手元からでも《煌臨》で重/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS42-018": [[/妖蛇」を持つ自分のスピリットの効果で相手/, "この文を自動で処理する部品が無い"]],
  "BS42-019": [[/リットカードが手元にあるなら、相手の効果/, "コアの増え方に上限を付ける仕組みが無い"]],
  "BS42-020": [[/1回、自分のトラッシュにあるカード名：「/, "この文を自動で処理する部品が無い"], [/妖蛇」を持つ自分のスピリットの効果で自分/, "この文を自動で処理する部品が無い"]],
  "BS42-021": [[/元\/トラッシュにある系統：「死竜」\/「無/, "手元のカードを使う効果の仕組みが無い"]],
  "BS42-022": [[/リットの煌臨元カードを好きなだけ破棄する/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS42-025": [[/神将」を持つ自分のスピリットは、相手によ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS42-026": [[/ラッシュにある紫の【アクセル】1枚を、コ/, "【アクセル】を変える・使う効果の仕組みが無い"], [/用する紫の【アクセル】すべての色を無いも/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS42-030": [[/煌臨》で系統：「剣獣」を持つカードを重ね/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS42-034": [[/剣獣」を持つ自分のスピリットがアタックし/, "アタック・ブロックの代償の仕組みが無い"]],
  "BS42-035": [[/手の手元にあるカード1枚を破棄することで/, "手元のカードを使う効果の仕組みが無い"]],
  "BS42-036": [[/ピリット3体を疲労させる。さらに、系統：/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS42-038": [[/統：「武装」を持つスピリットカード\/ブレ/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS42-039": [[/リットに《煌臨》でカードを重ねるとき、相/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS42-045": [[/ピリット1体を手札に戻す。このスピリット/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS42-046": [[/ピリット1体を手札に戻す。このバースト発/, "置き換え（かわりに）の仕組みが無い"]],
  "BS42-047": [[/リットカードが手元にあるなら、お互い、バ/, "効果による召喚を止める仕組みが無い"]],
  "BS42-049": [[/シュ\]【アクセル】コスト2黄（この効果は/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS42-051": [[/ピリット\/アルティメット1体を手札に戻し/, "フィールドのこのスピリットを手元に置く仕組みが無い"]],
  "BS42-052": [[/果でボイドからコアを増やすとき、そのコア/, "この文を自動で処理する部品が無い"]],
  "BS42-054": [[/ピリット1体を指定する。このターン中、そ/, "手元のカードを使う効果の仕組みが無い"]],
  "BS42-057": [[/リットカードが手元にあるなら、お互い、バ/, "効果による召喚を止める仕組みが無い"]],
  "BS42-059": [[/ッキの上から4枚をオープンする。その中の/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS42-060": [[/ラッシュにある系統：「天霊」を持つスピリ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS42-061": [[/ッキの上から1枚をオープンする。それが【/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS42-066": [[/ピリットに《煌臨》で系統：「異合」を持つ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS42-067": [[/リットカードをコストを支払わずに召喚する/, "相手の手札を決まった枚数まで破棄する部品が無い"]],
  "BS42-069": [[/るこのスピリットカードは、相手が系統：「/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"]],
  "BS42-071": [[/札すべてを見て、その中のマジックカードか/, "【アクセル】を変える・使う効果の仕組みが無い"], [/このスピリットの『煌臨時』効果を発揮する/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS42-075": [[/\[フラッシュ\]『アタック時』/, "この見出しの書き方が読めない"], [/1回、相手のスピリット1体をデッキの下に/, "ターンに回数つきの任意の効果の読み取りが無い"]],
  "BS42-076": [[/相手の手札が減った時、このスピリットを回復させる/, "この出来事の読み取りが無い"]],
  "BS42-077": [[/相手のリザーブのコア1個をトラッシュに置/, "【アクセル】・マジックを使うときの代償の仕組みが無い"]],
  "BS42-078": [[/デッキは、「デッキ破棄効果」では、ターン/, "この文を自動で処理する部品が無い"]],
  "BS42-079": [[/ピリットが相手のライフを減らした時、自分/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS42-081": [[/虚神」\/「神将」を持つスピリットカードを/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS42-083": [[/お互い、スピリットすべてのコアは0個にならない/, "この文を自動で処理する部品が無い"]],
  "BS42-087": [[/四道」を持つ自分のスピリットが相手によっ/, "破壊されたカードの行き先を手元に変える仕組みが無い"], [/イフは、ターンごとに、シンボル2つ以上の/, "ライフの減り方を変える仕組みが無い"]],
  "BS42-089": [[/いない相手のスピリットがアタックするとき/, "アタック・ブロックの代償の仕組みが無い"]],
  "BS42-092": [[/ピリット1体を回復させる。このターン中、/, "置き換え（かわりに）の仕組みが無い"]],
  "BS42-094": [[/札にある系統：「神銃」を持つブレイヴカー/, "この文を自動で処理する部品が無い"]],
  "BS42-095": [[/ン中、自分の手札にあるネクサスカードは、/, "この文を自動で処理する部品が無い"]],
  "BS42-CP01": [[/ラッシュが【赤シンボルのみ＆3つ以上】の/, "【〜シンボルのみ＆Nつ以上】の条件の読み取りが無い"]],
  "BS42-CP02": [[/ィールドが【黄シンボルのみ＆3つ以上】の/, "【〜シンボルのみ＆Nつ以上】の条件の読み取りが無い"]],
  "BS42-CP03": [[/ラッシュが【青シンボルのみ＆3つ以上】の/, "【〜シンボルのみ＆Nつ以上】の条件の読み取りが無い"]],
  "BS42-CP04": [[/リットにソウルコアが置かれているなら、自/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS42-CP05": [[/リットにソウルコアが置かれているなら、自/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS42-CP06": [[/リットにソウルコアが置かれているなら、自/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS42-CP07": [[/リットにソウルコアが置かれているなら、自/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS42-CP08": [[/リットにソウルコアが置かれているなら、自/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS42-CP09": [[/リットにソウルコアが置かれているなら、自/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS42-RV002": [[/星竜」を持つ自分のスピリットすべては、ア/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS42-RV003": [[/ュにあるこのスピリットカードは、紫の自分/, "《煌臨》に関わるこの効果の読み取りが無い"], [/以下の相手のスピリット1体を指定する。そ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS42-RV004": [[/煌臨》で系統：「虚神」を持つスピリットカ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS42-RV005": [[/らコア2個をこのスピリットに置く。さらに/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS42-RV006": [[/神銃」を持つブレイヴとの合体時、相手のラ/, "合体に関わるこの効果の読み取りが無い"]],
  "BS42-RV007": [[/ード名：「巨神機トール」\/「鎧神機ヴァル/, "この出来事の読み取りが無い"]],
  "BS42-RV008": [[/リットは、相手のフィールドにあるシンボル/, "この絞りの耐性の仕組みが無い"]],
  "BS42-RV010": [[/天霊」を持つ自分のスピリットがアタックし/, "この出来事の読み取りが無い"], [/ード名に「大天使」を含む自分のスピリット/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS42-RV012": [[/\[フラッシュ\]『相手のアタックステップ』/, "この見出しの書き方が読めない"], [/るこのカードは、「ブロックされない」効果/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"], [/リットは、「ブロックされない」効果を持つ/, "この文を自動で処理する部品が無い"]],
  "BS42-X01": [[/札\/手元にある系統：「星竜」を持つカード/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS42-X02": [[/ラッシュにある【アクセル】を持つスピリッ/, "【アクセル】を変える・使う効果の仕組みが無い"], [/札にある紫の【アクセル】すべてを【コスト/, "【アクセル】を変える・使う効果の仕組みが無い"], [/ィールドと手元が【紫のカードのみ＆10枚/, "【〜のカードのみ＆N枚以上】の条件の読み取りが無い"]],
  "BS42-X03": [[/るこのカードは、系統：「神銃」を持つ自分/, "《煌臨》に関わるこの効果の読み取りが無い"], [/ィールドとトラッシュが【緑のカードのみ＆/, "【〜のカードのみ＆N枚以上】の条件の読み取りが無い"]],
  "BS42-X04": [[/ラッシュにある白のカードすべてをデッキの/, "この文を自動で処理する部品が無い"], [/神銃」を持つブレイヴと合体している自分の/, "合体に関わるこの効果の読み取りが無い"]],
  "BS42-X05": [[/札\/フィールドの【アクセル】1つをコスト/, "【アクセル】を変える・使う効果の仕組みが無い"], [/札\/手元にある系統：「古竜」\/「四道」を/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS42-X06": [[/ウルコアをトラッシュに置くことで▷このタ/, "《煌臨》に関わるこの効果の読み取りが無い"], [/札にあるブレイヴカード\/ネクサスカード1/, "アタック・ブロックの代償の仕組みが無い"]],
  "BS42-XX01": [[/リットカードの【アクセル】はトラッシュか/, "【アクセル】を変える・使う効果の仕組みが無い"], [/札にある【アクセル】の記述を持たない紫の/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS42-XX02": [[/札すべて（最低1枚以上）を破棄することで/, "この文を自動で処理する部品が無い"], [/の効果でボイドからコアを増やした時、その/, "この出来事の読み取りが無い"]],
  // 7期 BS43（2026-12-20 v5.78）：仕組みを先に作ったあとの残り（理由は scratch/int/automan.js の型を見直したもの）
  "BS43-002": [[/リットに《煌臨》でカードを重ねるとき、自/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS43-008": [[/札にある系統：「地竜」を持つカード1枚を/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS43-010": [[/ウルコアをトラッシュに置くことで▷対象の/, "ソウルコアの扱いのこの読み取りが無い"], [/皇獣」を持つ自分のスピリットをこのスピリ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS43-012": [[/効果でスピリットカード\/ブレイヴカードを/, "効果による召喚に追加のコストを課す仕組みが無い"]],
  "BS43-013": [[/札にある系統：「妖蛇」を持つスピリットカ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS43-014": [[/誕晶神」\/「輝属」\/「死竜」を持つ自分の/, "リザーブ・スピリット・ネクサスのどれか1つを指定する仕組みが無い"]],
  "BS43-017": [[/の相手のスピリットはアタックできない。自/, "ライフの減り方を変える仕組みが無い"]],
  "BS43-018": [[/リットカードの【アクセル】は、1コスト以/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS43-019": [[/るこのスピリットカードは、自分の【アクセ/, "【アクセル】を変える・使う効果の仕組みが無い"], [/ステップの開始時、リザーブ\/相手のスピリ/, "相手の各ステップの開始時の出来事の読み取りが無い"]],
  "BS43-023": [[/手の手札1枚を破棄しなければ、ボイドから/, "相手に選ばせる代償の仕組みが無い"]],
  "BS43-025": [[/シュ\]【アクセル】コスト5緑緑緑（この効/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS43-029": [[/ン中、系統：「爪鳥」を持つ自分のスピリッ/, "効果を与える（“〜”を与える）仕組みのうちバースト禁止が無い"]],
  "BS43-033": [[/るこのスピリットカードは、系統：「爪鳥」/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS43-036": [[/コスト3のネクサス\/マジックの効果は発揮/, "コストで効果を止める仕組みが無い"]],
  "BS43-041": [[/リットが相手によってフィールドを離れると/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS43-042": [[/はないこのスピリットはアタックできず、相/, "煌臨中かどうかで決まりを変える仕組みが無い"]],
  "BS43-049": [[/シュ\]【アクセル】コスト4黄黄（この効果/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS43-051": [[/札にあるマジックカードとしても扱うスピリ/, "コストを書き換える仕組みが無い"]],
  "BS43-054": [[/以下の相手のスピリット1体を手札に戻す。/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS43-056": [[/アクセル】の効果発揮時、同じ効果をもう1/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS43-057": [[/札\/トラッシュにあるマジックカードを、こ/, "《煌臨》に関わるこの効果の読み取りが無い"], [/リットの煌臨元になっているマジックカード/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS43-058": [[/札にある系統：「爆蒼」を持つスピリットカ/, "この文を自動で処理する部品が無い"]],
  "BS43-060": [[/イフは、最もコストの高い相手のスピリット/, "この文を自動で処理する部品が無い"]],
  "BS43-062": [[/元にあるこのスピリットカードのシンボルは/, "手元のカードを使う効果の仕組みが無い"]],
  "BS43-064": [[/リットの効果で、自分の手札にある系統：「/, "この効果で手札を破棄した時の出来事の読み取りが無い"]],
  "BS43-068": [[/\]【アクセル】コスト5青青青（この効果は/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS43-069": [[/爆蒼」を持つ自分のスピリットがアタックし/, "この効果で破棄されたカードの種類で続ける仕組みが無い"]],
  "BS43-071": [[/ている\/トラッシュにあるこのカードは、一/, "この絞りの耐性の仕組みが無い"]],
  "BS43-072": [[/\[フラッシュ\]『アタック時』/, "この見出しの書き方が読めない"], [/1回、自分のトラッシュにある系統：「地竜/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS43-074": [[/シュ\]【アクセル】コスト6紫紫紫（この効/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS43-077": [[/ト状態のこのブレイヴには黄のカードしか《/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS43-078": [[/ード名に「ジークフリード」を含むスピリッ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS43-079": [[/煌臨》で系統：「星竜」を持つスピリットカ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS43-080": [[/煌臨》でカード名に「魔界」を含むスピリッ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS43-081": [[/果でボイドからコアを増やすとき、そのコア/, "この文を自動で処理する部品が無い"]],
  "BS43-082": [[/らコアを自分のリザーブに置かないことで▷/, "この文を自動で処理する部品が無い"]],
  "BS43-085": [[/以上のこのネクサスには、系統：「武装」を/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS43-086": [[/って自分のライフが減るとき、自分のデッキ/, "ライフの減り方を変える仕組みが無い"]],
  "BS43-087": [[/ッキの上から4枚をオープンできる。その中/, "この文を自動で処理する部品が無い"], [/煌臨》で系統：「天霊」を持つカードを重ね/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS43-091": [[/ーする。その後、自分のデッキの上から6枚/, "この文を自動で処理する部品が無い"]],
  "BS43-094": [[/スト2つを指定し、自分の手元に、指定した/, "手元のカードを使う効果の仕組みが無い"]],
  "BS43-CP01": [[/ラッシュが【紫シンボルのみ＆3つ以上】の/, "【〜シンボルのみ＆Nつ以上】の条件の読み取りが無い"]],
  "BS43-CP02": [[/ラッシュが【白シンボルのみ＆3つ以上】の/, "【〜シンボルのみ＆Nつ以上】の条件の読み取りが無い"]],
  "BS43-CP03": [[/ラッシュが【黄シンボルのみ＆3つ以上】の/, "【〜シンボルのみ＆Nつ以上】の条件の読み取りが無い"]],
  "BS43-RV004": [[/リットカードを召喚する時、自分のライフの/, "コストを書き換える仕組みが無い"], [/煌臨》で系統：「星竜」を持つカードを重ね/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS43-RV005": [[/リットと、コア1個の自分のスピリットすべ/, "この文を自動で処理する部品が無い"]],
  "BS43-RV007": [[/元にあるカード1枚を破棄できる。この効果/, "手元のカードを使う効果の仕組みが無い"]],
  "BS43-RV008": [[/ッキを上から、系統：「虚神」を持つスピリ/, "この出来事の読み取りが無い"], [/煌臨》で系統：「虚神」を持つスピリットカ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS43-RV010": [[/このスピリットをコスト\+4する/, "この文を自動で処理する部品が無い"]],
  "BS43-RV015": [[/リットカードは、相手の効果で手札\/デッキ/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"]],
  "BS43-RV017": [[/リットを、《煌臨》を持つ自分のスピリット/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS43-RV018": [[/煌臨》で系統：「虚神」を持つスピリットカ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS43-RV019": [[/リットをBP\+5000し、疲労状態でブロ/, "この文を自動で処理する部品が無い"]],
  "BS43-RV022": [[/に「ペンタン」\/「アンプルール」を含む自/, "この文を自動で処理する部品が無い"]],
  "BS43-RV023": [[/了時、自分のトラッシュにある、このバトル/, "この文を自動で処理する部品が無い"]],
  "BS43-RV024": [[/リット\/スピリットカードはカード名：「ペ/, "この文を自動で処理する部品が無い"], [/ン中、カード名に「ペンタン」を含む自分の/, "この文を自動で処理する部品が無い"], [/札\/トラッシュにあるカード名に「ペンタン/, "コストを書き換える仕組みが無い"]],
  "BS43-RV025": [[/札のブレイヴカードすべてをコスト2黄\(軽/, "コストを書き換える仕組みが無い"], [/を持つ自分のスピリットすべては、系統：「/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS43-RV026": [[/ード名：「神造巨兵オリハルコン・ゴレム」/, "この文を自動で処理する部品が無い"]],
  "BS43-RV028": [[/ピリットが効果名に「強襲」を含む効果を発/, "この文を自動で処理する部品が無い"]],
  "BS43-RV030": [[/クサスがあるなら、手札にあるこのスピリッ/, "コストを書き換える仕組みが無い"]],
  "BS43-RV031": [[/リットは、ターンに2回まで、自分のネクサ/, "回数つきの「〜することで回復する」の読み取りが無い"], [/リットの【大強襲】で破棄するカードを、自/, "【強襲】の枚数を変える仕組みが無い"]],
  "BS43-RVXX01": [[/ラッシュのコアすべてをこのスピリットに置/, "この文を自動で処理する部品が無い"], [/20000まで相手のスピリットを好きなだ/, "BPの合計まで好きなだけ選ぶ仕組みが無い"]],
  "BS43-RV X01": [[/の「BP\+」を無視して、BP10000以/, "この文を自動で処理する部品が無い"], [/了時、このスピリットは、自分のネクサス1/, "「〜することで回復する」の読み取りが無い"]],
  "BS43-RV X03": [[/ピリットすべてのコア2個ずつを相手のリザ/, "この文を自動で処理する部品が無い"]],
  "BS43-RV X04": [[/で相手のスピリットだけを破壊した時、相手/, "BP比べでスピリットだけを破壊した時の出来事の読み取りが無い"]],
  "BS43-RV X05": [[/札\/手元にあるこのカードは、自分のカード/, "手元のカードを使う効果の仕組みが無い"]],
  "BS43-RV X06": [[/るこのスピリットカードは、相手がマジック/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS43-X01": [[/ジックカード\/【アクセル】を使用した時、/, "【アクセル】を変える・使う効果の仕組みが無い"], [/リットのカード名に「ジークフリード」を含/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS43-X02": [[/ピリットすべては、コアを3個以上にできな/, "この文を自動で処理する部品が無い"], [/札にある系統：「虚神」を持つスピリットカ/, "《煌臨》に関わるこの効果の読み取りが無い"], [/ピリットがアタックした時、相手は、相手の/, "アタック・ブロックの代償の仕組みが無い"]],
  "BS43-X03": [[/ピリットを、このスピリットの下に煌臨元カ/, "《煌臨》に関わるこの効果の読み取りが無い"], [/リットが相手の効果の対象になるとき、この/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS43-X04": [[/リットカードをコストを支払わずに召喚する/, "手元のカードを使う効果の仕組みが無い"], [/ィールドと手元が【白のカードのみ＆4枚以/, "【〜のカードのみ＆N枚以上】の条件の読み取りが無い"]],
  "BS43-X05": [[/シュ\]（この効果は、フィールドにいるなら/, "この見出しの書き方が読めない"]],
  "BS43-X06": [[/元にあるこのカードは、自分の青のスピリッ/, "手元のカードを使う効果の仕組みが無い"], [/シュ\]【アクセル】コスト6青青青（この効/, "【アクセル】を変える・使う効果の仕組みが無い"], [/ースト1つの内容を見て、スピリットカード/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS43-XX01": [[/札\/手元のカードすべてをゲームから除外す/, "手元のカードを使う効果の仕組みが無い"], [/ピリットがBPを比べるとき、自分の手札1/, "この文を自動で処理する部品が無い"]],
  // 7期 BS44（2026-12-20 v5.79）：仕組みを先に作ったあとの残り（理由は scratch/int/automan.js の型を見直したもの）
  "BS44-002": [[/リットが破壊した相手のスピリットの効果は/, "破壊したスピリットの効果を止める仕組みが無い"]],
  "BS44-005": [[/ッキの上から3枚をオープンできる。その中/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS44-006": [[/ラッシュの創界神ネクサスカード1枚を指定/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS44-008": [[/シュ\]【アクセル】コスト5赤赤神（この効/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS44-010": [[/ラッシュのソウルコア以外のコアを、このス/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BS44-011": [[/るこのカードは、カード名に「ジークフリー/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS44-013": [[/000以下の相手のスピリット\/アルティメ/, "この文を自動で処理する部品が無い"], [/神自分のネクサス1つを指定する。それのコ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS44-018": [[/ッキの上から3枚をオープンできる。その中/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS44-020": [[/このスピリットのLv1コストを0にする/, "この文を自動で処理する部品が無い"]],
  "BS44-021": [[/ラッシュにある創界神ネクサスカード以外の/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS44-022": [[/ピリット1体を指定する。それのコア1個を/, "ネクサスの数でコアの数を増やす仕組みが無い"]],
  "BS44-023": [[/統：「妖蛇」を持つスピリットカードを召喚/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS44-024": [[/1回、自分のカード名：「創界神オシリス」/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS44-025": [[/札の系統：「妖蛇」を持つスピリットカード/, "この文を自動で処理する部品が無い"], [/された時、ブロックした相手のスピリットの/, "ブロックした相手のコアを代償にする仕組みが無い"]],
  "BS44-026": [[/ラッシュにあるコスト6以下の紫のスピリッ/, "コストとLvを決めて召喚する仕組みが無い"]],
  "BS44-027": [[/果によって相手の手札が増えた時、増えたカ/, "増えた枚数につきランダムに破棄する部品が無い"]],
  "BS44-028": [[/リットが相手の効果でフィールドを離れると/, "フィールドを離れるときの出来事が無い"]],
  "BS44-030": [[/札は6枚以上にならず、すでに6枚以上なら/, "手札の上限の仕組みが無い"]],
  "BS44-032": [[/るこのカードが相手の効果で破棄された時、/, "手札から破棄された時の出来事の読み取りが無い"]],
  "BS44-033": [[/らコア2個をこのスピリットに置ける。さら/, "相手のトラッシュすべてを除外する部品が無い"]],
  "BS44-034": [[/ピリット3体を疲労させる。この効果発揮後/, "バースト効果の発揮後に召喚する読み取りが無い"]],
  "BS44-035": [[/のカードは、《煌臨》を持つスピリットがい/, "《煌臨》に関わるこの効果の読み取りが無い"], [/界神ネクサス1つのコアすべてを相手のリザ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS44-036": [[/リットをデッキの下に戻すことで▷ボイドか/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS44-037": [[/手がバーストをセットした時、相手のスピリ/, "この出来事の読み取りが無い"]],
  "BS44-038": [[/ッキの上から3枚をオープンできる。その中/, "オープンしたカードをコストを支払って召喚する部品が無い"]],
  "BS44-040": [[/ッキの上から6枚をオープンできる。その中/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS44-042": [[/果で自分のライフが減るとき、手札にあるこ/, "ライフの減り方を変える仕組みが無い"]],
  "BS44-045": [[/ッキの上から3枚をオープンできる。その中/, "オープンしたカードをコストを支払って召喚する部品が無い"]],
  "BS44-047": [[/ピリット1体を手札に戻す。さらに、『相手/, "この出来事の読み取りが無い"]],
  "BS44-048": [[/るこのカードは、相手によって自分のライフ/, "ライフの減り方を変える仕組みが無い"], [/支払って召喚した時、自分のスピリット\/ア/, "この出来事の読み取りが無い"]],
  "BS44-050": [[/シュ\]【アクセル】コスト5黄黄黄（この効/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS44-052": [[/果で破壊されたなら、このスピリットはボイ/, "フィールドに残る置き換えの仕組みが無い"]],
  "BS44-053": [[/ッキの上から1枚をオープンできる。そのカ/, "この文を自動で処理する部品が無い"], [/ピリットすべての【闇奥義・地獄\/天獄】は/, "この文を自動で処理する部品が無い"]],
  "BS44-055": [[/1回、自分のライフのコア1個を自分のスピ/, "ライフのコアを代償に回復する読み取りが無い"]],
  "BS44-056": [[/ッキの上から5枚をオープンできる。その中/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS44-057": [[/ン中、相手のスピリットすべてのLv1\/L/, "LvごとのBPを書き換える仕組みが無い"]],
  "BS44-058": [[/らコア1個を自分のネクサスか創界神ネクサ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS44-059": [[/ースト1つの内容を見て、スピリットカード/, "バーストを見て手札に戻す部品が無い"]],
  "BS44-060": [[/バースト効果以外でコストを支払わずにスピ/, "この出来事の読み取りが無い"]],
  "BS44-061": [[/リットは、「ブロックされない」効果を持つ/, "この文を自動で処理する部品が無い"]],
  "BS44-065": [[/相手の創界神ネクサスのコア1個をボイドに置ける/, "創界神に関わるこの効果の読み取りが無い"], [/クサス1つを疲労させることで▷カード名に/, "この文を自動で処理する部品が無い"], [/に「海賊」\/「砂海」を含む自分のスピリッ/, "この絞りの耐性の仕組みが無い"]],
  "BS44-066": [[/札が6枚以上なら、相手の手札すべてを破棄/, "相手の手札すべてを破棄する部品が無い"], [/のコストを無視して、コスト7以下の相手の/, "ネクサスの数で体数を増やす仕組みが無い"]],
  "BS44-068": [[/ピリット1体を指定する。それのコア1個を/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS44-069": [[/バトルしているスピリット\/アルティメット/, "この文を自動で処理する部品が無い"]],
  "BS44-072": [[/ーする。その後、自分の手札1枚を破棄する/, "破棄したカードの色で続ける仕組みが無い"]],
  "BS44-073": [[/ード名：「創界神アポローン」すべてのLv/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS44-074": [[/のスピリットすべては、相手の効果でフィー/, "この文を自動で処理する部品が無い"]],
  "BS44-075": [[/ード名：「創界神オシリス」すべてのLv2/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS44-076": [[/果で相手のスピリットを消滅\/破壊した時、/, "この出来事の読み取りが無い"]],
  "BS44-077": [[/剣獣」を持つ自分のスピリットの効果でデッ/, "この文を自動で処理する部品が無い"]],
  "BS44-078": [[/イフが減った時、減ったライフのコア1個に/, "この文を自動で処理する部品が無い"], [/トラッシュにあるカードすべては、この効果/, "この絞りの耐性の仕組みが無い"]],
  "BS44-079": [[/バースト効果以外でコストを支払わずにスピ/, "この出来事の読み取りが無い"], [/統：「機獣」を持つスピリットカードを召喚/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS44-080": [[/って自分のライフが1度に2以上減るとき、/, "この文を自動で処理する部品が無い"]],
  "BS44-082": [[/界神ネクサスを配置した時、ターンに1回、/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS44-083": [[/トラッシュにあるカードすべては、この効果/, "この文を自動で処理する部品が無い"], [/札にある青のカード1枚をオープンしデッキ/, "この文を自動で処理する部品が無い"]],
  "BS44-084": [[/ピリットが、相手のスピリットを破壊したか/, "この出来事の読み取りが無い"]],
  "BS44-086": [[/2つ以上の相手のスピリット\/アルティメッ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS44-088": [[/ピリット\/アルティメットすべてのコアを、/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS44-090": [[/ッキの上から3枚をオープンする。その中の/, "この出来事の読み取りが無い"]],
  "BS44-091": [[/の「BP\+」を無視して、BP7000以下/, "この文を自動で処理する部品が無い"]],
  "BS44-092": [[/ルが終了した時、アタックステップを終了す/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS44-094": [[/ピリット1体を指定する。このターン中、そ/, "この文を自動で処理する部品が無い"]],
  "BS44-095": [[/\/5の相手のスピリット1体ずつを破壊する/, "この出来事の読み取りが無い"]],
  "BS44-10thX01": [[/ドは、2コスト以上支払わなければ召喚でき/, "この文を自動で処理する部品が無い"], [/ン終了後、『自分のターン』をもう1回行う/, "追加のターンの仕組みが無い"]],
  "BS44-10thX03": [[/イヴは、疲労せず、スピリット状態のとき、/, "この文を自動で処理する部品が無い"], [/の相手のスピリット1体を指定してアタック/, "相手を指定してアタックする仕組みが無い"]],
  "BS44-CP01": [[/ッキの上から3枚をオープンできる。その中/, "創界神に関わるこの効果の読み取りが無い"], [/1回、自分の創界神ネクサスのコア1個をこ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS44-CP03": [[/の「BP\+」を無視して、BP5000以下/, "ブレイヴのBP+を無視する仕組みが無い"]],
  "BS44-RV001": [[/神自分のネクサス1つを指定する。それのコ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS44-RV002": [[/ーする。系統：「妖蛇」を持つスピリットに/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS44-RV004": [[/ドからコア2個を自分の白1色の創界神ネク/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS44-RV007": [[/ラッシュのバースト効果を持つカードか、赤/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS44-RV012": [[/手のネクサス1つを指定する。それのコア1/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS44-X01": [[/ラッシュのソウルコア以外のコア2個か、自/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS44-X02": [[/以上の相手のスピリットすべてを破壊する。/, "創界神に関わるこの効果の読み取りが無い"], [/の創界神ネクサスのコア3個をこのスピリッ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS44-X04": [[/ピリット3体までをデッキの下に戻す。自分/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS44-X05": [[/イフのコア1個をこのスピリットに置ける。/, "この出来事の読み取りが無い"]],
  "BS44-X06": [[/ドをコストを支払わずに召喚する。その後、/, "バーストに関わるこの効果の読み取りが無い"], [/ィールドと手元が【青のカードのみ＆5枚以/, "【〜のカードのみ＆N枚以上】の条件の読み取りが無い"]],
  "BS44-X09": [[/このバトル中、アタックでは自分のライフは減らない/, "ライフの減り方を変える仕組みが無い"], [/のコストを無視して、系統：「機獣」を持つ/, "ブレイヴのコストを無視する仕組みが無い"]],
  "BS44-XX01": [[/札にあるカード名：「世界龍グラン・ロロ・/, "この文を自動で処理する部品が無い"], [/界神ネクサスのコア2個をこのスピリットに/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS44-XX02": [[/サスのシンボルは、赤\/紫\/緑\/白\/黄\/青/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  // 7期 BS45（2026-12-21 v5.80）：仕組みを先に作ったあとの残り（理由は scratch/int/automan.js の型を見直したもの）
  "BS45-002": [[/ュにあるこのカードは、『自分のスタートス/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS45-003": [[/リットに系統：「界渡」\/「化神」を持つ自/, "《煌臨》に関わるこの効果の読み取りが無い"], [/界神ネクサスと系統：「界渡」\/「化神」を/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS45-004": [[/リットが相手のスピリット\/アルティメット/, "効果名で防げる効果を変える仕組みが無い"]],
  "BS45-007": [[/札にあるコスト3\/6\/9のスピリットカー/, "相手の手札の召喚・《煌臨》を止める仕組みが無い"]],
  "BS45-008": [[/リットの効果でスピリットを召喚した時、B/, "この効果で召喚した時の出来事の読み取りが無い"]],
  "BS45-009": [[/リット以外のBP25000以下のスピリッ/, "この効果で破壊した数につき召喚する部品が無い"]],
  "BS45-010": [[/ッキの上から3枚をオープンできる。その中/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS45-012": [[/リットが相手の効果でフィールドを離れると/, "フィールドを離れるときの出来事が無い"]],
  "BS45-013": [[/ラッシュの、創界神ネクサスカード\/系統：/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS45-014": [[/リットはカード名：「魔界七将デスペルト」/, "別のカード名として扱う仕組みが無い"]],
  "BS45-017": [[/ピリット\/アルティメット3体のコアを、そ/, "コアを決まった数に減らす部品が無い"]],
  "BS45-018": [[/るこのカードを『自分のドローステップ』に/, "ドローステップに手札から使う効果の仕組みが無い"]],
  "BS45-019": [[/剣獣」を持つ自分のスピリットすべては、「/, "ブロックの制限を外す仕組みが無い"]],
  "BS45-022": [[/ッキの上から4枚をオープンできる。その中/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS45-023": [[/リットが相手の効果でフィールドを離れると/, "フィールドに残る置き換えの仕組みが無い"]],
  "BS45-024": [[/ドが手元にあるなら、お互い、赤\/紫\/黄\//, "色の効果でのドローを止める仕組みが無い"]],
  "BS45-027": [[/「装甲」を含む効果を持つ相手のスピリット/, "効果名で絞る仕組みが無い"]],
  "BS45-028": [[/らコア1個をこのスピリットに置く。さらに/, "この文を自動で処理する部品が無い"], [/剣獣」を持つ自分のスピリット\/アルティメ/, "この文を自動で処理する部品が無い"]],
  "BS45-030": [[/らコア2個をこのスピリットに置く。さらに/, "この出来事の読み取りが無い"], [/リットに、コスト8の自分の緑のスピリット/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS45-032": [[/るこのカードは、相手の効果で破棄された時/, "手札から破棄された時の出来事の読み取りが無い"], [/剣獣」を持つ自分のスピリットがBP比べで/, "この出来事の読み取りが無い"], [/スピリット\/アルティメットすべての、ソウ/, "コアを取り除けない決まりの仕組みが無い"]],
  "BS45-033": [[/イフが3以下なら、このスピリットを破壊で/, "この出来事の読み取りが無い"]],
  "BS45-034": [[/の創界神ネクサスの効果でデッキからトラッ/, "創界神に関わるこの効果の読み取りが無い"], [/果でドローした時、相手のスピリット1体を/, "この出来事の読み取りが無い"]],
  "BS45-035": [[/リットが相手の効果でフィールドを離れると/, "フィールドを離れるときの出来事が無い"]],
  "BS45-040": [[/るこのカードは、相手の『煌臨時』効果が発/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"]],
  "BS45-041": [[/シュ\]【アクセル】コスト4白白（この効果/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS45-042": [[/ピリット\/アルティメット1体をデッキの下/, "破棄されたバーストを払ってセットし直す仕組みが無い"]],
  "BS45-044": [[/ラッシュの系統：「エジット」を持つ創界神/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS45-045": [[/手のエンドステップ』まで、このスピリット/, "「次の相手のエンドステップまで」の期間の仕組みが無い"]],
  "BS45-046": [[/リットと系統：「天霊」を持つ自分のアルテ/, "フィールドに残る置き換えの仕組みが無い"]],
  "BS45-047": [[/ッキの上から3枚をオープンできる。その中/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS45-051": [[/ドはマジックカードとしても扱い、相手の効/, "マジックとしても扱うスピリットの仕組みが無い"], [/シュ\]（この効果は、フィールドにいるなら/, "この見出しの書き方が読めない"], [/煌臨》するとき、このスピリットをコスト6/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS45-052": [[/イフのコア1個か、黄1色の創界神自分のネ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS45-054": [[/ドをコストを支払わずに召喚する。その後、/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BS45-055": [[/るこのカードがバースト条件を満たした時、/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS45-057": [[/造兵」を持つ自分のスピリットを召喚する時/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS45-058": [[/このスピリットを手元に置く/, "フィールドのこのスピリットを手元に置く仕組みが無い"], [/色が一致するスピリット\/ネクサスにしか《/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS45-059": [[/ッキの上から4枚をオープンできる。その中/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS45-060": [[/自分の「コスト破壊効果」の上限を\+1する/, "「コスト破壊効果」の上限の仕組みが無い"]],
  "BS45-061": [[/クサス1つにつき、このスピリットをBP\+/, "創界神に関わるこの効果の読み取りが無い"], [/リットの【強襲】に書かれた「ネクサス」を/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS45-062": [[/ドは、自分の青の効果でデッキの下に戻すと/, "手元のカードを使う効果の仕組みが無い"], [/らコア1個を自分のカード名：「創界神セト/, "創界神に関わるこの効果の読み取りが無い"], [/1回、カード名に「砂海」を含む自分のスピ/, "この出来事の読み取りが無い"]],
  "BS45-063": [[/ドを召喚する時、自分のトラッシュにあるネ/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS45-064": [[/クサスがあるなら、手札にあるこのカードを/, "創界神に関わるこの効果の読み取りが無い"], [/札にあるネクサスカード1枚を、1コスト支/, "この文を自動で処理する部品が無い"], [/1回、このスピリットは自分のネクサス\/創/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS45-066": [[/ドは、コア1個以上の自分のネクサスにも《/, "《煌臨》に関わるこの効果の読み取りが無い"], [/に「砂海」を含むコスト5以上の自分のスピ/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS45-071": [[/らコア1個をこのスピリット\/自分の緑1色/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS45-072": [[/たUトリガー1回につき、相手のスピリット/, "Uトリガーの回数を数える仕組みが無い"]],
  "BS45-074": [[/イフのコア1個か、黄1色の創界神自分のネ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS45-075": [[/リットには、黄のスピリットカードを《煌臨/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS45-077": [[/ーする。その後、自分の手札1枚を破棄する/, "破棄したカードの種類で続ける仕組みが無い"]],
  "BS45-083": [[/らコア1個を系統：「エジット」を持つ自分/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS45-084": [[/らコア1個を系統：「エジット」を持つ自分/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS45-085": [[/創界神ネクサス以外のネクサスすべてのシン/, "創界神に関わるこの効果の読み取りが無い"], [/分のネクサス1つを指定する。それのコア1/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS45-086": [[/札のカード名に「魔界」を含むカード2枚ま/, "この文を自動で処理する部品が無い"], [/ード名に「魔界」を含むスピリットカードを/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS45-087": [[/に「英雄獣」を含む自分のスピリットがアタ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS45-088": [[/1色の創界神ネクサスの《神託》でトラッシ/, "創界神に関わるこの効果の読み取りが無い"], [/ン中、自分のカード名：「創界神アルテミス/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS45-089": [[/るかわりに、自分のデッキの上から3枚をオ/, "置き換え（かわりに）の仕組みが無い"], [/ード名：「創界神イシス」すべてのLv2コ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS45-090": [[/色が一致するスピリットにしか《煌臨》でき/, "《煌臨》に関わるこの効果の読み取りが無い"], [/ード名：「創界神セト」すべての【神技】の/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS45-091": [[/の「BP\+」を無視して、BP15000以/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS45-092": [[/の相手のスピリット\/アルティメット1体を/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS45-096": [[/のコストを無視して、コスト7\/8\/9の自/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS45-10thX01": [[/たUトリガー1回につき、1枚ドローする。/, "Uトリガーの回数を数える仕組みが無い"]],
  "BS45-10thX02": [[/\[フラッシュ\]/, "この見出しの書き方が読めない"], [/手札にあるこのカードを召喚できる/, "フラッシュタイミングに手札から召喚する条件の読み取りが無い"], [/たUトリガー1回につき、疲労状態の相手の/, "Uトリガーの回数を数える仕組みが無い"]],
  "BS45-10thX03": [[/《召喚条件：自分の6色の創界神ネクサス1つ以上》/, "創界神に関わるこの効果の読み取りが無い"], [/ガーがヒットした時、このスピリットに究極/, "XUトリガーの仕組みが無い"]],
  "BS45-RV001": [[/レイヴ1つか、相手のネクサス1つを破壊す/, "この文を自動で処理する部品が無い"]],
  "BS45-RV002": [[/ッキの上から6枚をオープンできる。その中/, "この文を自動で処理する部品が無い"]],
  "BS45-RV003": [[/リットが相手の効果でフィールドを離れると/, "創界神に関わるこの効果の読み取りが無い"], [/タックステップ終了後、自分のフィールドに/, "この文を自動で処理する部品が無い"]],
  "BS45-RV004": [[/手のスピリット\/アルティメット1体を対象/, "この文を自動で処理する部品が無い"]],
  "BS45-RV005": [[/ッキの上から4枚をオープンできる。その中/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS45-RV006": [[/るこのカードは、自分のアルティメットが召/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"], [/ガーを持たないアルティメットとの合体中、/, "XUトリガーの仕組みが無い"]],
  "BS45-RV010": [[/ピリット1体を回復させる。さらに、白1色/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS45-X01": [[/らコア3個ずつを自分の赤1色の創界神ネク/, "創界神に関わるこの効果の読み取りが無い"], [/000以下の相手のスピリット\/アルティメ/, "この文を自動で処理する部品が無い"], [/このスピリットの【龍射撃】を発揮する/, "この文を自動で処理する部品が無い"]],
  "BS45-X02": [[/ドを召喚する時、カード名に「魔界七将」を/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/ン中、このスピリットの色とシンボルを無色/, "色とシンボルを書き換える仕組みが無い"], [/呪鬼」\/「妖蛇」\/「冥主」を持つ自分のス/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS45-X03": [[/ピリット\/アルティメット2体を手元に置く/, "フィールドのカードを手元に置く仕組みが無い"], [/元のカード2枚につき、このスピリットに緑/, "手元のカードを使う効果の仕組みが無い"]],
  "BS45-X04": [[/リットが相手によってフィールドを離れると/, "フィールドに残る置き換えの仕組みが無い"]],
  "BS45-X05": [[/の創界神ネクサスのコア2個か、自分のライ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS45-X06": [[/ッキの上から3枚を相手のトラッシュに置く/, "この文を自動で処理する部品が無い"], [/\/5\/7\/9の相手のスピリット1体を破壊/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS45-X07": [[/札すべて（最低1枚以上）を破棄する。その/, "この文を自動で処理する部品が無い"], [/剣獣」を持つコスト4以上の自分のスピリッ/, "この文を自動で処理する部品が無い"]],
  "BS45-X08": [[/このネクサスのシンボルは黄\/究極としても扱う/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/天霊」を持つ自分のスピリット\/アルティメ/, "この文を自動で処理する部品が無い"]],
  "BS45-X09": [[/このネクサスのシンボルは青\/究極としても扱う/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/獣頭」を持つ自分のスピリット\/アルティメ/, "この文を自動で処理する部品が無い"]],
  "BS45-XX01": [[/神託》でトラッシュにカードを置いた時、そ/, "《煌臨》に関わるこの効果の読み取りが無い"], [/リットの煌臨元カード1枚を破棄するか、自/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS45-XX02": [[/サスのシンボルは、赤\/紫\/緑\/白\/黄\/青/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/札1枚を、《煌臨》を持つ自分のスピリット/, "《煌臨》に関わるこの効果の読み取りが無い"], [/効果でドローするとき、1枚しかドローでき/, "この文を自動で処理する部品が無い"]],
  // 7期 BS46（2026-12-21 v5.81）：仕組みを先に作ったあとの残り（理由は scratch/int/automan.js の型を見直したもの）
  "BS46-003": [[/ッキの上から1枚をオープンできる。それが/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS46-004": [[/1色の創界神ネクサスの《神託》でトラッシ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS46-005": [[/相手の創界神ネクサスすべてのシンボルを0にする/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS46-006": [[/皇獣」を持つ自分のスピリット\/アルティメ/, "この文を自動で処理する部品が無い"]],
  "BS46-008": [[/皇獣」を持つ自分のスピリットが破壊した相/, "破壊したスピリットの効果を止める仕組みが無い"]],
  "BS46-010": [[/オリン」を持つ自分の創界神ネクサスすべて/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS46-011": [[/リットが破壊した相手のスピリット\/アルテ/, "破壊したスピリットの効果を止める仕組みが無い"]],
  "BS46-012": [[/1色の創界神ネクサス1つにコア4個以上な/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS46-014": [[/ッキの上から1枚をオープンできる。それが/, "この文を自動で処理する部品が無い"]],
  "BS46-017": [[/ュにあるこのカードは、『自分のエンドステ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS46-018": [[/果で破壊されたなら、このスピリットは自分/, "フィールドに残る置き換えの仕組みが無い"]],
  "BS46-019": [[/1回、相手のスピリットのコア1個を他の相/, "相手のスピリットの間でコアを動かす部品が無い"]],
  "BS46-020": [[/緑\/白\/青の効果でスピリットカード\/ブレ/, "効果による召喚に追加のコストを課す仕組みが無い"]],
  "BS46-022": [[/ーできる。ネクサスがあるなら、この効果で/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS46-023": [[/ド\/スピリットは系統：「魔影」\/「幽魔」/, "系統を得る仕組みが無い"], [/ーできる。さらに、同じカード名の相手の創/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS46-025": [[/ピリットのコア1個を相手のリザーブに置け/, "「または」で選ぶ効果の読み取りが無い"]],
  "BS46-026": [[/るこのカードは、自分のカード名：「創界神/, "創界神に関わるこの効果の読み取りが無い"], [/ピリット\/アルティメット1体のコア2個を/, "この文を自動で処理する部品が無い"]],
  "BS46-027": [[/札\/トラッシュにある系統：「呪鬼」を持つ/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS46-028": [[/ーできる。さらに、ネクサスがあるなら、疲/, "この文を自動で処理する部品が無い"]],
  "BS46-029": [[/ラッシュにある、系統：「妖蛇」を持つコス/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS46-030": [[/の相手のスピリット1体を破壊する。さらに/, "この文を自動で処理する部品が無い"]],
  "BS46-031": [[/ッキの上から1枚をオープンできる。それが/, "この文を自動で処理する部品が無い"]],
  "BS46-032": [[/果で破壊されたなら、このスピリットはボイ/, "フィールドに残る置き換えの仕組みが無い"], [/果で自分のライフが減った時、ボイドからコ/, "この文を自動で処理する部品が無い"]],
  "BS46-033": [[/相手の手札1枚を内容を見ないでオープンし/, "手元のカードを使う効果の仕組みが無い"]],
  "BS46-034": [[/爪鳥」を持つ自分のスピリット\/アルティメ/, "この出来事の読み取りが無い"], [/爪鳥」を持つ自分のスピリット\/アルティメ/, "この出来事の読み取りが無い"]],
  "BS46-036": [[/らコア2個をこのスピリットに置く。さらに/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS46-037": [[/るこのカードは相手の効果を受けず、セット/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"]],
  "BS46-038": [[/ピリット\/アルティメット2体を疲労させる/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS46-040": [[/手元にあるこのカードは、相手の効果を受けない/, "手元のカードを使う効果の仕組みが無い"], [/\/黄のマジックカードを使用した時、その効/, "この出来事の読み取りが無い"]],
  "BS46-043": [[/リット以外の系統：「調査員」\/「機人」を/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BS46-044": [[/バースト\/【アクセル】\/創界神ネクサスの/, "効果の種類で止める仕組みが無い"]],
  "BS46-046": [[/に「鋼鉄」を含む自分のスピリットすべてを/, "数でBPを上げる「すべて」の読み取りが無い"]],
  "BS46-047": [[/らコア2個を自分のカード名：「創界神アテ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS46-048": [[/1回、自分の《神託》か効果でボイドからコ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS46-049": [[/シュ\]【アクセル】コスト2白（この効果は/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS46-050": [[/ド\/スピリットは、お互いの効果でフィール/, "手元のカードを使う効果の仕組みが無い"], [/\]【アクセル】コスト4白神（この効果は手/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS46-056": [[/想獣」を持つコスト2\/8の自分のスピリッ/, "フィールドに残る置き換えの仕組みが無い"], [/クサス\/創界神ネクサスすべてのシンボルを/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS46-058": [[/札にある、系統：「想獣」を持つスピリット/, "フィールドのシンボルの色で続ける読み取りが無い"], [/自分は、このスピリットのコアを0個にできない/, "コアを0個にできない決まりの仕組みが無い"]],
  "BS46-059": [[/想獣」を持つ自分のスピリットが相手の効果/, "フィールドを離れるときの出来事が無い"]],
  "BS46-060": [[/シュ\]【アクセル】コスト3黄（この効果は/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS46-062": [[/るこのカードは、相手によって自分のライフ/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"], [/このスピリット以外の黄のシンボルがあるな/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS46-064": [[/果で自分のライフが減るとき、自分の手元に/, "手元のカードを使う効果の仕組みが無い"]],
  "BS46-065": [[/ラッシュにある、系統：「想獣」を持つコス/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS46-066": [[/シュ\]《煌臨：想獣＆コスト2\/4》『お互/, "ソウルコアの扱いのこの読み取りが無い"], [/札にある、系統：「想獣」を持つコスト2\//, "この文を自動で処理する部品が無い"], [/想獣」を持つ自分のスピリットがアタックし/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS46-067": [[/ラッシュの青1色の創界神ネクサスカード1/, "創界神に関わるこの効果の読み取りが無い"], [/に「砂海」を含む自分のスピリットが相手に/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS46-068": [[/効果と『煌臨時』効果は発揮されない/, "『召喚時』『煌臨時』を止める決まりの仕組みが無い"], [/ッキの上から6枚を破棄する。この効果で1/, "この文を自動で処理する部品が無い"]],
  "BS46-069": [[/に「アンターク」を含む自分のアルティメッ/, "アタック・ブロックの代償の仕組みが無い"]],
  "BS46-070": [[/ーする。その後、自分の手札1枚を破棄する/, "破棄したカードの種類で続ける仕組みが無い"]],
  "BS46-071": [[/1回、ボイドからコア1個を自分のネクサス/, "この出来事の読み取りが無い"]],
  "BS46-072": [[/リットがフィールドを離れるとき、青1色の/, "創界神に関わるこの効果の読み取りが無い"], [/1色の創界神ネクサス1つを疲労させること/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS46-073": [[/クサスがあるなら、手札にあるこのカードを/, "コストを書き換える仕組みが無い"], [/ボイドからコア1個を自分の青1色のネクサスに置く/, "この文を自動で処理する部品が無い"], [/クサス\/創界神ネクサス1つを疲労させるこ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS46-074": [[/リットが『自分のアタックステップ』に《煌/, "《煌臨》に関わるこの効果の読み取りが無い"], [/1色の創界神ネクサス1つにコア6個以上な/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS46-075": [[/されたこのカードが召喚されるとき、召喚条/, "オープンされたカードの召喚条件を無視する仕組みが無い"], [/らコア1個を自分のスピリット\/アルティメ/, "この文を自動で処理する部品が無い"]],
  "BS46-076": [[/されたこのカードが召喚されるとき、召喚条/, "オープンされたカードの召喚条件を無視する仕組みが無い"], [/ッキの上から3枚をオープンできる。その中/, "創界神に関わるこの効果の読み取りが無い"], [/ン中、系統：「爪鳥」を持つ自分のスピリッ/, "この文を自動で処理する部品が無い"]],
  "BS46-077": [[/天霊」を持つ自分のスピリット\/アルティメ/, "この出来事の読み取りが無い"]],
  "BS46-078": [[/イフのコア1個か、黄1色の創界神自分のネ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS46-079": [[/ード名に「砂海」を含むコスト7以上のアル/, "この文を自動で処理する部品が無い"], [/ード名：「砂海嵐神タイフォーム」の効果で/, "この文を自動で処理する部品が無い"]],
  "BS46-081": [[/ている相手のスピリット\/アルティメットだ/, "この文を自動で処理する部品が無い"]],
  "BS46-082": [[/らコア1個を系統：「オリン」を持つ自分の/, "創界神に関わるこの効果の読み取りが無い"], [/リットの『破壊時』効果1つを、破壊させず/, "『破壊時』を破壊させずに発揮する仕組みが無い"]],
  "BS46-087": [[/の効果でデッキからオープンされたこのカー/, "オープンされたカードを別の種類として扱う仕組みが無い"], [/1回、系統：「皇獣」を持つ自分のスピリッ/, "この出来事の読み取りが無い"], [/1回、カード名に「Z」を含む自分のスピリ/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BS46-088": [[/の効果でデッキからオープンされたこのカー/, "オープンされたカードを別の種類として扱う仕組みが無い"], [/呪鬼」を持つ自分のスピリットが相手によっ/, "創界神に関わるこの効果の読み取りが無い"], [/らコア1個を自分のカード名：「創界神ヘラ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS46-089": [[/の効果でデッキからオープンされたこのカー/, "オープンされたカードを別の種類として扱う仕組みが無い"], [/：「アテナの城塞神殿」以外の効果で相手の/, "この文を自動で処理する部品が無い"], [/1回、自分のカード名：「創界神アテナ」の/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS46-090": [[/の効果でデッキからオープンされたこのカー/, "オープンされたカードを別の種類として扱う仕組みが無い"], [/札にある、系統：「想獣」を持つカードと黄/, "この絞りの耐性の仕組みが無い"]],
  "BS46-091": [[/15000まで相手のスピリット\/アルティ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS46-092": [[/の相手のスピリット\/アルティメット2体を/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS46-093": [[/ピリット\/アルティメット3体を重疲労させ/, "この文を自動で処理する部品が無い"]],
  "BS46-094": [[/ピリット\/アルティメットすべての効果を無/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS46-095": [[/ン中、BP10000以下の相手のスピリッ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS46-096": [[/ン中、系統：「異合」を持つ自分のスピリッ/, "この文を自動で処理する部品が無い"]],
  "BS46-10thX01": [[/界神ネクサス1つにコア4個以上なら、セッ/, "創界神に関わるこの効果の読み取りが無い"], [/ト：相手の『召喚\/煌臨時』発揮後\]BP1/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS46-10thX02": [[/に「ゴッド・ゼクス」を含む自分のスピリッ/, "この文を自動で処理する部品が無い"], [/ンボルが4色以上あるなら、系統：「天魔王/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS46-10thX03": [[/ドを召喚する時、自分の手札を4枚まで破棄/, "コストを書き換える仕組みが無い"], [/リットのソウルコアをゲームから除外すると/, "【ソウルドライブ】の読み取りが足りない"]],
  "BS46-CP02": [[/ボイドからコア2個をこのネクサスに置く/, "この文を自動で処理する部品が無い"], [/1回、カード名に「ソウルドラゴン」を含む/, "この文を自動で処理する部品が無い"]],
  "BS46-RV001": [[/調査員」を持つ自分のスピリットすべてに“/, "この文を自動で処理する部品が無い"], [/に「アンターク」を含む自分のアルティメッ/, "この文を自動で処理する部品が無い"]],
  "BS46-RV010": [[/札のスピリットカード\/ブレイヴカード1枚/, "この文を自動で処理する部品が無い"]],
  "BS46-RV012": [[/のお互いのスピリットすべてを回復させる。/, "この文を自動で処理する部品が無い"]],
  "BS46-X01": [[/シュ\]《神煌臨：皇獣＆コスト5以上》『自/, "この見出しの書き方が読めない"], [/ウルコアをトラッシュに置くか、自分の創界/, "創界神に関わるこの効果の読み取りが無い"], [/了時、自分の手札の系統：「皇獣」を持つカ/, "《煌臨》に関わるこの効果の読み取りが無い"], [/イフが3以下なら、このスピリットの、カー/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS46-X02": [[/効果で手札から破棄されたこのカードは召喚できる/, "この文を自動で処理する部品が無い"], [/ッキを上から1枚破棄できる。それが系統：/, "この文を自動で処理する部品が無い"], [/ピリット\/アルティメット1体を相手が破壊/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS46-X03": [[/ウルコアをトラッシュに置くことで▷対象の/, "ソウルコアの扱いのこの読み取りが無い"], [/ロックするならスピリット3体でないとブロ/, "この出来事の読み取りが無い"], [/界神ネクサスすべてのコア2個ずつをボイド/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS46-X04": [[/ドを召喚する時、自分の手元の系統：「機人/, "手元のカードを使う効果の仕組みが無い"], [/リットは、相手のスピリット\/マジックの効/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS46-X05": [[/シュ\]《神煌臨：想獣＆コスト2\/4\/6\//, "この見出しの書き方が読めない"], [/ウルコアをトラッシュに置くか、自分の創界/, "創界神に関わるこの効果の読み取りが無い"], [/ピリット\/アルティメット1体を指定する。/, "《煌臨》に関わるこの効果の読み取りが無い"], [/なって効果で破壊された相手のスピリット\//, "この文を自動で処理する部品が無い"]],
  "BS46-X06": [[/手のネクサス1つを指定する。それのコア3/, "創界神に関わるこの効果の読み取りが無い"], [/ッキの上から5枚を破棄する。この効果で破/, "この文を自動で処理する部品が無い"]],
  "BS46-X07": [[/されたこのカードが召喚されるとき、召喚条/, "オープンされたカードの召喚条件を無視する仕組みが無い"], [/ている相手のスピリット\/アルティメットす/, "この文を自動で処理する部品が無い"]],
  "BS46-X08": [[/獣頭」を持つ自分のアルティメットが相手の/, "フィールドに残る置き換えの仕組みが無い"], [/界神ネクサスすべてのLv2コストを\+3し/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS46-X09": [[/オリン」を持つ自分の創界神ネクサスすべて/, "創界神に関わるこの効果の読み取りが無い"], [/、シンボル1つの相手のスピリット\/アルテ/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/ン終了後、『自分のターン』を行う。ただし/, "追加のターンの仕組みが無い"]],
  "BS46-X10": [[/ーする。その後、自分の手札の系統：「呪鬼/, "この文を自動で処理する部品が無い"]],
  "BS46-X11": [[/機人」を持つ自分のスピリット1体を回復さ/, "手元のカードを使う効果の仕組みが無い"], [/元の系統：「機人」を持つカード1枚を召喚/, "手元のカードを使う効果の仕組みが無い"]],
  "BS46-X12": [[/エジット」を持つ自分の創界神ネクサスすべ/, "創界神に関わるこの効果の読み取りが無い"], [/ッキの上から3枚をオープンする。その中の/, "この文を自動で処理する部品が無い"]],
  "BS46-XX01": [[/件：自分の「アンターク」を含むアルティメ/, "この文を自動で処理する部品が無い"], [/る自分の色1色のスピリット1体につき、相/, "この文を自動で処理する部品が無い"], [/界神ネクサスのコア1個をこのスピリットに/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS46-XX02": [[/（このネクサスに置けるコアは最大6個）/, "創界神に関わるこの効果の読み取りが無い"], [/以下の自分のアルティメットか、系統：「調/, "この文を自動で処理する部品が無い"], [/以下の自分のアルティメットカードの召喚条/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  // 7期 BS47（2026-12-21 v5.82）：仕組みを先に作ったあとの残り（理由は scratch/int/automan.js の型を見直したもの）
  "BS47-003": [[/1回、自分のカード名：「創界神アポローン/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-004": [[/リットは相手のネクサスの効果を受けず、相/, "この文を自動で処理する部品が無い"], [/トラッシュにあるカードすべては、この効果/, "この文を自動で処理する部品が無い"]],
  "BS47-006": [[/創界神自分のネクサス1つを指定する。それ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-007": [[/00以下の相手のスピリット1体を破壊する/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-009": [[/ード名：「創界神アポローン」のコア2個を/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-010": [[/000以下の相手のスピリット1体を破壊す/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-012": [[/ドは、カード名に「ブレイドラ」を含む自分/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS47-013": [[/の創界神ネクサスのコアが相手の効果でボイ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-015": [[/1回、自分のカード名：「創界神オシリス」/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-016": [[/ーできる。または、自分のカード名に「ドー/, "この文を自動で処理する部品が無い"]],
  "BS47-017": [[/札にある系統：「呪鬼」を持つコスト4\/6/, "創界神に関わるこの効果の読み取りが無い"], [/\/相手のスピリット1体を指定する。それの/, "この文を自動で処理する部品が無い"]],
  "BS47-018": [[/札1枚をゲームから除外することで▷このス/, "この文を自動で処理する部品が無い"]],
  "BS47-019": [[/るこのカードは、自分のカード名：「創界神/, "創界神に関わるこの効果の読み取りが無い"], [/タックステップなら、自分のデッキを上から/, "この文を自動で処理する部品が無い"]],
  "BS47-020": [[/手のスピリット1体を指定する。それのコア/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS47-021": [[/ッキを上から、カード名：「魔界神デスフェ/, "この出来事の読み取りが無い"], [/札にあるカード名：「魔界神デスフェルミオ/, "この文を自動で処理する部品が無い"]],
  "BS47-023": [[/界神ネクサスのコア2個をボイドに置ける。/, "創界神に関わるこの効果の読み取りが無い"], [/ラッシュのコア6個以下なら、⟦両⟧相手の/, "この文を自動で処理する部品が無い"]],
  "BS47-024": [[/ラッシュに紫のスピリットカードが5枚以上/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS47-026": [[/リットが相手の効果で消滅\/破壊された時、/, "フィールドに残る置き換えの仕組みが無い"]],
  "BS47-027": [[/光導」を持つ自分のスピリットすべては、相/, "この文を自動で処理する部品が無い"]],
  "BS47-029": [[/ード名：「創界神ホルス」すべては、相手の/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-030": [[/ード名：「創界神ホルス」の【神技】でオー/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-032": [[/ード名：「創界神ホルス」の【神技】でオー/, "創界神に関わるこの効果の読み取りが無い"], [/爪鳥」を持つ自分のスピリット\/アルティメ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-033": [[/剣獣」を持つ自分のスピリットが、相手の「/, "この出来事の読み取りが無い"]],
  "BS47-034": [[/ドが自分のカード名：「創界神ホルス」の【/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-035": [[/相手の手札1枚を内容を見ないでオープンし/, "手元のカードを使う効果の仕組みが無い"], [/リットは、相手のネクサス\/紫のスピリット/, "この絞りの耐性の仕組みが無い"]],
  "BS47-036": [[/らコア2個をこのスピリットに置く。さらに/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-038": [[/に「聖刻」を含む自分のスピリット\/アルテ/, "フィールドに残る置き換えの仕組みが無い"], [/終了後、自分のスピリット\/アルティメット/, "この文を自動で処理する部品が無い"]],
  "BS47-039": [[/ード名に「聖刻」を含むカードを召喚する時/, "創界神に関わるこの効果の読み取りが無い"], [/リットにソウルコアが置かれているなら、自/, "この絞りの耐性の仕組みが無い"]],
  "BS47-040": [[/果で自分のライフが減るとき、手札にあるこ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-041": [[/ード名：「創界神アテナ」の【神技】で手札/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-043": [[/らコア1個を、コア4個以下の自分のカード/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-044": [[/ピリット\/アルティメットすべてが系統：「/, "この文を自動で処理する部品が無い"]],
  "BS47-045": [[/リットが相手の効果の対象になるとき、自分/, "手元のカードを使う効果の仕組みが無い"]],
  "BS47-048": [[/\]【アクセル】コスト3白（この効果は手札/, "【アクセル】を変える・使う効果の仕組みが無い"], [/元にあるカード名に「鋼鉄」を含むカード2/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-049": [[/ード名：「聖刻兵トルーパー・アージュ」1/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS47-050": [[/るこのカードを召喚する時、自分のソウルコ/, "手元のカードを使う効果の仕組みが無い"], [/機人」を持つ自分のスピリットすべては、相/, "この文を自動で処理する部品が無い"]],
  "BS47-051": [[/ドをコストを支払わずに召喚する。その後、/, "この絞りの耐性の仕組みが無い"], [/ッキの上から3枚をオープンできる。その中/, "この文を自動で処理する部品が無い"]],
  "BS47-052": [[/リットが自分の《神託》の対象に含まれない/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-053": [[/リットが相手の効果でフィールドを離れると/, "この文を自動で処理する部品が無い"]],
  "BS47-054": [[/スト発動時に系統：「想獣」を持つスピリッ/, "バーストに関わるこの効果の読み取りが無い"], [/1回、自分の手札にある系統：「想獣」を持/, "この文を自動で処理する部品が無い"]],
  "BS47-055": [[/このカードは疲労状態で召喚する/, "この文を自動で処理する部品が無い"], [/ーできる。そうした時、相手はデッキから1/, "この出来事の読み取りが無い"], [/リットが回復状態の間、お互い、創界神ネク/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-056": [[/ッキの上から3枚をオープンできる。その中/, "創界神に関わるこの効果の読み取りが無い"], [/光導」を持つ自分のスピリットすべては、相/, "この絞りの耐性の仕組みが無い"]],
  "BS47-057": [[/光導」を持つコスト4以下の自分のスピリッ/, "フィールドに残る置き換えの仕組みが無い"]],
  "BS47-058": [[/札にある、系統：「想獣」を持つスピリット/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/自分は、このスピリットのコアを0個にできない/, "この文を自動で処理する部品が無い"]],
  "BS47-059": [[/札にある、カード名に「熾天使」を含むスピ/, "この文を自動で処理する部品が無い"]],
  "BS47-060": [[/るこのカードを効果で召喚する時、コスト2/, "コストを書き換える仕組みが無い"], [/ピリット1体を手札に戻せる。そうした時、/, "この出来事の読み取りが無い"]],
  "BS47-061": [[/ーする。その後、自分の手札1枚を破棄する/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS47-063": [[/\/4の自分か相手のスピリット1体を破壊で/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS47-064": [[/らコア1個をこのスピリットに置く。さらに/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS47-065": [[/イフが5以上なら、2枚ドローする。その後/, "この文を自動で処理する部品が無い"]],
  "BS47-067": [[/1色の創界神ネクサス1つにコア3個以上な/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS47-068": [[/ーする。その後、自分の手札1枚を破棄する/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS47-069": [[/ッキの上から6枚を破棄する。または、この/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS47-070": [[/の創界神ネクサスのコア2個をボイドに置け/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-071": [[/トの低い相手のスピリット\/アルティメット/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-072": [[/以下の相手のスピリット1体を破壊する。さ/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS47-073": [[/ッキの上から8枚を破棄する。または、この/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS47-074": [[/ッキの上から1枚をオープンする。その中の/, "この文を自動で処理する部品が無い"]],
  "BS47-075": [[/のスタートステップまで、相手のスピリット/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS47-076": [[/されたこのカードが召喚されるとき、召喚条/, "この文を自動で処理する部品が無い"]],
  "BS47-077": [[/されたこのカードが召喚されるとき、召喚条/, "この文を自動で処理する部品が無い"]],
  "BS47-078": [[/されたこのカードが召喚されるとき、召喚条/, "この文を自動で処理する部品が無い"], [/このカードをコストを支払わずに召喚する/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS47-079": [[/ッキの上から4枚をオープンできる。その中/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-080": [[/武装」を持つ自分のアルティメットすべてを/, "この文を自動で処理する部品が無い"], [/イフは、ターンごとに相手のスピリット1体/, "この文を自動で処理する部品が無い"]],
  "BS47-081": [[/ステップに1回、系統：「武装」を持つ自分/, "この文を自動で処理する部品が無い"]],
  "BS47-082": [[/ード名：「創界神イシス」すべては、相手の/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-083": [[/ドをコストを支払わずに召喚する。その後、/, "ソウルコアの扱いのこの読み取りが無い"], [/イフのコア3個までを、このスピリット\/自/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-086": [[/に「砂海」を含む自分のアルティメットがバ/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS47-087": [[/ピリット\/アルティメット1体を指定してア/, "相手を指定してアタックする仕組みが無い"]],
  "BS47-089": [[/らコア1個を系統：「エジット」を持つ自分/, "創界神に関わるこの効果の読み取りが無い"], [/\[フラッシュ\]『アタック時』/, "この見出しの書き方が読めない"], [/1回、疲労状態の相手のスピリット1体を手/, "この文を自動で処理する部品が無い"]],
  "BS47-090": [[/シュ\]【アクセル】コスト3白白（この効果/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS47-091": [[/ピリット\/アルティメット1体をデッキの下/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-092": [[/1回ずつ、自分のデッキを上から5枚破棄す/, "この文を自動で処理する部品が無い"]],
  "BS47-093": [[/らコア2個を自分のカード名：「創界神ポセ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-094": [[/の効果でデッキからオープンされたこのカー/, "この文を自動で処理する部品が無い"]],
  "BS47-095": [[/デッキは破棄されない。さらに、お互い、効/, "この文を自動で処理する部品が無い"]],
  "BS47-096": [[/の効果でデッキからオープンされたこのカー/, "この文を自動で処理する部品が無い"], [/効果で1度に2個までしかボイドからコアを/, "この文を自動で処理する部品が無い"], [/サスは、このネクサス以外の一切の効果を受/, "この絞りの耐性の仕組みが無い"]],
  "BS47-097": [[/ーする。その後、自分のデッキの上から4枚/, "創界神に関わるこの効果の読み取りが無い"], [/000以下の相手のスピリット\/アルティメ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-098": [[/手のスピリット1体を指定する。それのコア/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-099": [[/ピリット\/アルティメット3体を疲労させる/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-100": [[/ン中、相手の効果とコスト4以上の相手のス/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-101": [[/バトルを終了させる。さらに、自分のカード/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-102": [[/のコストを無視して、コスト合計7まで相手/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-10thX01": [[/界神ネクサスのコア3個をこのスピリットに/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS47-10thX02": [[/サスの《神託》でトラッシュに置かれた系統/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-CP01": [[/ト：相手の【神技】発揮後\]BP30000/, "「相手の【神技】発揮後」のバースト条件が無い"]],
  "BS47-CP02": [[/ト：相手の【神技】発揮後\]⟦両⟧相手のス/, "「相手の【神技】発揮後」のバースト条件が無い"], [/の相手のスピリット\/アルティメット1体を/, "この出来事の読み取りが無い"]],
  "BS47-CP03": [[/ト：相手の【神技】発揮後\]疲労状態の相手/, "「相手の【神技】発揮後」のバースト条件が無い"]],
  "BS47-CP04": [[/ト：相手の【神技】発揮後\]相手のバースト/, "「相手の【神技】発揮後」のバースト条件が無い"], [/ン、相手がアタックしていなかったなら、相/, "この文を自動で処理する部品が無い"]],
  "BS47-CP05": [[/ト：相手の【神技】発揮後\]このカードをコ/, "創界神に関わるこの効果の読み取りが無い"], [/1回、自分のデッキを上から3枚ゲームから/, "この文を自動で処理する部品が無い"]],
  "BS47-CP06": [[/ト：相手の【神技】発揮後\]相手のデッキの/, "「相手の【神技】発揮後」のバースト条件が無い"], [/ッキを上から、このスピリットのLv1につ/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS47-CP07": [[/（召喚\/煌臨での神託はターンに1回）/, "創界神に関わるこの効果の読み取りが無い"], [/ン中、系統：「爬獣」\/「地竜」\/「翼竜」/, "この出来事の読み取りが無い"]],
  "BS47-RV001": [[/000以下の相手のスピリット\/アルティメ/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS47-RV002": [[/手のスピリット1体を指定する。それのコア/, "この文を自動で処理する部品が無い"]],
  "BS47-RV003": [[/ピリット\/アルティメット1体を重疲労させ/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS47-RV004": [[/ル中、相手によって自分のライフが減った時/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS47-RV005": [[/ラッシュにあるマジックカード1枚をデッキ/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS47-RV006": [[/ッキを上から、このバースト発動時に消滅\//, "バーストに関わるこの効果の読み取りが無い"], [/ピリット1体を回復させ、このターン中、そ/, "この文を自動で処理する部品が無い"]],
  "BS47-X01": [[/ラッシュのソウルコア以外のコアすべてをこ/, "ソウルコアの扱いのこの読み取りが無い"], [/リットのBP以下の相手のスピリット\/アル/, "この文を自動で処理する部品が無い"]],
  "BS47-X02": [[/ザーブかスピリット\/アルティメット1体の/, "ソウルコアの扱いのこの読み取りが無い"], [/札にある系統：「呪鬼」を持つカード1枚を/, "この文を自動で処理する部品が無い"]],
  "BS47-X03": [[/されたこのカードが召喚されるとき、召喚条/, "この文を自動で処理する部品が無い"], [/ッキの上から3枚をオープンできる。その中/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-X04": [[/の創界神ネクサスのコア2個をこのスピリッ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS47-X05": [[/リットが相手の効果で消滅\/破壊された時、/, "フィールドに残る置き換えの仕組みが無い"], [/ーする。または、自分のフィールドとトラッ/, "この文を自動で処理する部品が無い"]],
  "BS47-X06": [[/ラッシュにあるカードすべてをゲームから除/, "創界神に関わるこの効果の読み取りが無い"], [/ッキの上から10枚を破棄する。さらに、こ/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS47-X07": [[/このネクサスのシンボルは緑\/究極としても扱う/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/ッキの上から3枚をオープンする。その中の/, "創界神に関わるこの効果の読み取りが無い"], [/1回、このネクサスの【神技：4】を【神技/, "この文を自動で処理する部品が無い"]],
  "BS47-X08": [[/このネクサスのシンボルは白\/究極としても扱う/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/武装」を持つ自分のアルティメットが召喚さ/, "この絞りの耐性の仕組みが無い"], [/終了後、自分のスピリット\/アルティメット/, "この文を自動で処理する部品が無い"]],
  "BS47-X09": [[/1回、相手が手札のカードを使用した時、そ/, "この出来事の読み取りが無い"], [/異合」\/「化神」を持つ自分のスピリットす/, "この文を自動で処理する部品が無い"]],
  "BS47-XX01": [[/ュにあるこのカードは一切の効果を受けず、/, "創界神に関わるこの効果の読み取りが無い"], [/ドをコストを支払わずに召喚する。その後、/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS47-XX02": [[/（召喚\/煌臨での神託はターンに1回）/, "創界神に関わるこの効果の読み取りが無い"], [/ースト効果で相手のスピリット\/アルティメ/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS47-XX03": [[/（召喚\/煌臨での神託はターンに1回）/, "創界神に関わるこの効果の読み取りが無い"], [/ースト1つをただちに発動させる。そのバー/, "バーストに関わるこの効果の読み取りが無い"], [/サスのシンボルは、赤\/紫\/緑\/白\/黄\/青/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  // 7期 BS48（2026-12-21 v5.83）：仕組みを先に作ったあとの残り（神話ブレイヴの合体は理由をそろえた）
  "BS48-001": [[/の効果でデッキからオープンされたか、自分/, "創界神に関わるこの効果の読み取りが無い"], [/リットが相手によってフィールドを離れると/, "手元のカードを使う効果の仕組みが無い"]],
  "BS48-003": [[/ッキの上から3枚をオープンできる。その中/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS48-004": [[/の効果でデッキからオープンされたか、自分/, "創界神に関わるこの効果の読み取りが無い"], [/リットが相手によってフィールドを離れると/, "手元のカードを使う効果の仕組みが無い"]],
  "BS48-005": [[/元にあるカードは、相手の効果で手札に戻せ/, "手元のカードを使う効果の仕組みが無い"]],
  "BS48-007": [[/リットに系統：「星竜」を持つスピリットカ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS48-009": [[/000以下の相手のスピリット1体を破壊し/, "《煌臨》に関わるこの効果の読み取りが無い"], [/1回、自分の手札\/手元にある系統：「創造/, "手元のカードを使う効果の仕組みが無い"]],
  "BS48-010": [[/るこのカードは、追加したターンの自分のア/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"]],
  "BS48-011": [[/界神ネクサス1つにつき、BP8000以下/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS48-015": [[/皇獣」を持つ自分のスピリット1体の持つバ/, "合体に関わるこの効果の読み取りが無い"]],
  "BS48-016": [[/ュにあるこのカードは、自分のエンドステッ/, "この文を自動で処理する部品が無い"], [/トラッシュから召喚された時、1枚ドローする/, "この出来事の読み取りが無い"]],
  "BS48-017": [[/ッキの上から3枚をオープンできる。その中/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS48-018": [[/呪鬼」を持つ自分のスピリットが召喚された/, "手元のカードを使う効果の仕組みが無い"]],
  "BS48-019": [[/札1枚を裏向きで手元に置くことで▷1枚ド/, "創界神に関わるこの効果の読み取りが無い"], [/死竜」を持つ自分のスピリットが相手の効果/, "手元のカードを使う効果の仕組みが無い"]],
  "BS48-021": [[/死竜」を持つ自分のスピリットがアタックし/, "手元のカードを使う効果の仕組みが無い"]],
  "BS48-022": [[/札1枚を裏向きで手元に置くことで▷2枚ド/, "手元のカードを使う効果の仕組みが無い"], [/死竜」を持つ自分のスピリットすべては、コ/, "この文を自動で処理する部品が無い"]],
  "BS48-025": [[/ッキを上から2枚裏向きで手元に置ける。そ/, "手元のカードを使う効果の仕組みが無い"], [/札2枚を裏向きで手元に置くことで▷自分は/, "手元のカードを使う効果の仕組みが無い"]],
  "BS48-026": [[/以下の相手のスピリット\/アルティメット2/, "手元のカードを使う効果の仕組みが無い"], [/元にある裏向きのカードが5枚以上なら、系/, "手元のカードを使う効果の仕組みが無い"]],
  "BS48-027": [[/ッキを上から2枚裏向きで手元に置ける。そ/, "手元のカードを使う効果の仕組みが無い"], [/札1枚を裏向きで手元に置くことで▷このス/, "手元のカードを使う効果の仕組みが無い"]],
  "BS48-029": [[/札にある神話ブレイヴカード1枚を、コスト/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/札2枚を裏向きで手元に置くことで▷4枚ド/, "手元のカードを使う効果の仕組みが無い"]],
  "BS48-030": [[/ているこのカードは相手の効果で自分のライ/, "置き換え（かわりに）の仕組みが無い"]],
  "BS48-031": [[/札\/トラッシュにある系統：「妖蛇」を持つ/, "この文を自動で処理する部品が無い"]],
  "BS48-032": [[/創界神自分のネクサス1つを指定する。それ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS48-033": [[/元にスピリットカードが2枚以上あるなら、/, "手元のカードを使う効果の仕組みが無い"]],
  "BS48-034": [[/爪鳥」を持つコスト3以下の自分のスピリッ/, "バーストに関わるこの効果の読み取りが無い"], [/ースト発動後、自分の手札の系統：「爪鳥」/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS48-035": [[/らコア1個をこのスピリットか、自分の緑の/, "創界神に関わるこの効果の読み取りが無い"], [/ピリット\/アルティメット1体を疲労させる/, "合体に関わるこの効果の読み取りが無い"]],
  "BS48-036": [[/果で自分のライフが減るとき、手札にあるこ/, "ライフの減り方を変える仕組みが無い"], [/1回、自分のカード名：「創界神ヘルメス」/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS48-037": [[/重疲労させる体数を\+1体する/, "《封印》に関わるこの効果の読み取りが無い"]],
  "BS48-038": [[/相手の手元のカードすべてのコストを\+3する/, "手元のカードを使う効果の仕組みが無い"], [/の相手のスピリット1体を手元に置く。また/, "手元のカードを使う効果の仕組みが無い"]],
  "BS48-039": [[/ピリット\/アルティメット2体を疲労させる/, "バーストに関わるこの効果の読み取りが無い"], [/創界神自分のネクサス1つを指定する。それ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS48-040": [[/加のターンを行う効果を発揮した時、手札に/, "この出来事の読み取りが無い"], [/イフは、ターンごとに相手の効果では1しか/, "この文を自動で処理する部品が無い"], [/リットを疲労させることで▷次の自分のメイ/, "この絞りの耐性の仕組みが無い"]],
  "BS48-042": [[/らコア1個をこのスピリットに置く。その後/, "この文を自動で処理する部品が無い"], [/イヴとの合体中、相手の手札が5枚以上なら/, "合体に関わるこの効果の読み取りが無い"]],
  "BS48-043": [[/リットは、緑\/白\/青の相手の効果を受けな/, "この絞りの耐性の仕組みが無い"]],
  "BS48-044": [[/ースト1つを破棄することで▷このスピリッ/, "バーストに関わるこの効果の読み取りが無い"], [/イヴとの合体中、ボイドからコア1個を自分/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS48-045": [[/1回、自分の手元にある【アクセル】1つを/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS48-046": [[/手元にあるこのカードはセットできる/, "手元のカードを使う効果の仕組みが無い"], [/元にあるカード1枚を破棄することで▷この/, "手元のカードを使う効果の仕組みが無い"]],
  "BS48-047": [[/ッキの上から1枚をオープンできる。そのカ/, "この文を自動で処理する部品が無い"]],
  "BS48-048": [[/ッキの上から3枚をオープンできる。その中/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS48-049": [[/札にある系統：「楽族」を持つマジックカー/, "この出来事の読み取りが無い"], [/楽族」を持つ自分のスピリットが相手の効果/, "この文を自動で処理する部品が無い"]],
  "BS48-050": [[/ィールドにあるマジックカード1枚につき、/, "この文を自動で処理する部品が無い"]],
  "BS48-051": [[/ピリット2体を指定する。このターン中、そ/, "この出来事の読み取りが無い"], [/ィールドにマジックカードが置かれた時、ボ/, "この文を自動で処理する部品が無い"]],
  "BS48-052": [[/\/4\/6\/8の自分のスピリットが相手によ/, "この文を自動で処理する部品が無い"], [/\/4\/8の自分のスピリットがアタックして/, "この文を自動で処理する部品が無い"]],
  "BS48-053": [[/ッキの上から1枚をオープンできる。そのカ/, "この文を自動で処理する部品が無い"], [/ィールドにマジックカードが置かれた時、相/, "この文を自動で処理する部品が無い"]],
  "BS48-054": [[/ィールドにある系統：「楽族」を持つマジッ/, "この文を自動で処理する部品が無い"]],
  "BS48-056": [[/ドをコストを支払わずに召喚する。その後、/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS48-057": [[/ン中、Lv1\/Lv2の相手のスピリットす/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS48-058": [[/目のとき、このスピリットを疲労させること/, "この文を自動で処理する部品が無い"], [/このスピリットのシンボルを0にする/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS48-059": [[/に「神海」を含むコスト3以下の自分のスピ/, "フィールドに残る置き換えの仕組みが無い"], [/ッキの上から2枚を破棄する。さらに、この/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS48-060": [[/ーする。その後、自分の手札2枚を破棄する/, "この出来事の読み取りが無い"], [/1回、自分のカード名：「創界神セト」のコ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS48-061": [[/ッキの上から3枚を破棄する。さらに、この/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/このスピリットは相手によって破壊されない/, "この文を自動で処理する部品が無い"]],
  "BS48-062": [[/1回、自分の赤\/青の創界神ネクサス1つを/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS48-063": [[/ッキの上から5枚を破棄する。さらに、この/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS48-064": [[/るこのカードは、自分の青1色のバースト発/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"], [/ッキの上から6枚を破棄する。さらに、この/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS48-065": [[/されたこのカードが召喚されるとき、召喚条/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS48-066": [[/されたこのカードが召喚されるとき、召喚条/, "この文を自動で処理する部品が無い"], [/の相手のスピリット2体を好きな順番でデッ/, "この文を自動で処理する部品が無い"]],
  "BS48-067": [[/加のターンを行う効果を発揮するとき、その/, "この文を自動で処理する部品が無い"]],
  "BS48-068": [[/界神ネクサスすべてのコアすべてをボイドに/, "創界神に関わるこの効果の読み取りが無い"], [/らコア1個を自分のカード名：「創界神トト/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS48-069": [[/ド\/アルティメットは系統：「天霊」\/「想/, "創界神に関わるこの効果の読み取りが無い"], [/ラッシュのソウルコア以外のコア1個を自分/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS48-070": [[/リットが相手の効果でフィールドを離れると/, "フィールドに残る置き換えの仕組みが無い"], [/イフのコア1個をこのスピリットに置くこと/, "合体に関わるこの効果の読み取りが無い"]],
  "BS48-071": [[/らコア1個をカード名に「砂海」を含む自分/, "創界神に関わるこの効果の読み取りが無い"], [/ード名：「砂海嵐神タイフォーム」の効果に/, "この文を自動で処理する部品が無い"]],
  "BS48-072": [[/以下の相手のスピリット1体を破壊する。そ/, "創界神に関わるこの効果の読み取りが無い"], [/相手の創界神ネクサスの【神技】は発揮できない/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS48-074": [[/\/創界神ネクサス/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/リットが相手のスピリットを破壊した時、タ/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/\[フラッシュ\]『自分のアタックステップ』/, "この見出しの書き方が読めない"], [/00以下の相手のスピリット1体を破壊する/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS48-075": [[/ン中、このスピリットの色とシンボルを無色/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/死竜」\/「創界神」を持つ自分のスピリット/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS48-076": [[/手のスピリット1体を指定する。それのコア/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS48-077": [[/いるなら、このブレイヴをコスト0にする。/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/爪鳥」を持つ自分のスピリット\/アルティメ/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS48-078": [[/\/創界神ネクサス/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/の相手のスピリット\/アルティメット1体を/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS48-079": [[/いるなら、このブレイヴをコスト0にする。/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/\[フラッシュ\]『お互いのアタックステップ』/, "この見出しの書き方が読めない"], [/武装」を持つ自分のアルティメット1体を回/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS48-080": [[/\/創界神ネクサス/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/ピリット1体を手札に戻す。この効果で戻し/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/のコストを無視して、コスト8以上の自分の/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS48-081": [[/【神域\]『お互いのアタックステップ』/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/統：「楽族」を持つマジックカードを使用し/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS48-082": [[/いるなら、このブレイヴをコスト0にする。/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/\[フラッシュ\]『自分のアタックステップ』/, "この見出しの書き方が読めない"], [/イフのコア1個を自分のトラッシュに置くこ/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS48-083": [[/\/「創界神ポセイドン」/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS48-084": [[/いるなら、このブレイヴをコスト0にする。/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/ーストを発動するとき、相手は3コスト支払/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/\[フラッシュ\]『お互いのアタックステップ』/, "この見出しの書き方が読めない"], [/以下の相手のスピリット\/アルティメット1/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS48-085": [[/バースト効果以外でコスト5以上のスピリッ/, "バーストに関わるこの効果の読み取りが無い"], [/自分が【転神】を発揮した時、1枚ドローする/, "この出来事の読み取りが無い"]],
  "BS48-086": [[/札にあるカード1枚を裏向きで手元に置くこ/, "手元のカードを使う効果の仕組みが無い"], [/元は相手の効果を受けず、相手の効果で数え/, "手元のカードを使う効果の仕組みが無い"]],
  "BS48-087": [[/楽族」を持つマジックカードを使用した時、/, "この出来事の読み取りが無い"]],
  "BS48-088": [[/000以下の相手のスピリット\/アルティメ/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS48-089": [[/ピリット\/アルティメットすべてのコアを、/, "手元のカードを使う効果の仕組みが無い"]],
  "BS48-091": [[/ピリット\/アルティメット1体を手札に戻す/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS48-092": [[/ッキの上から2枚をオープンする。その中の/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS48-094": [[/ン中、BP5000以上の相手のスピリット/, "ライフの減り方を変える仕組みが無い"]],
  "BS48-095": [[/ン中、相手のスピリット\/アルティメットす/, "この文を自動で処理する部品が無い"]],
  "BS48-096": [[/トの低い相手のスピリット\/アルティメット/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS48-10thX01": [[/色の創界神ネクサスのコア2個を自分のスピ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS48-10thX02": [[/光導」を持つ自分のスピリットが相手の効果/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS48-10thX03": [[/光導」を持つ自分のスピリット1体につき、/, "創界神に関わるこの効果の読み取りが無い"], [/リットの効果で相手のデッキからスピリット/, "この出来事の読み取りが無い"]],
  "BS48-RV001": [[/ラッシュのコアを、好きなだけこのスピリッ/, "この文を自動で処理する部品が無い"], [/古竜」\/「創界神」を持つ自分のスピリット/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS48-RV002": [[/ュにあるこのカードは、コスト3\/6の自分/, "この出来事の読み取りが無い"]],
  "BS48-RV003": [[/ッキの上から4枚をオープンできる。その中/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS48-RV004": [[/ッキの上から4枚をオープンできる。その中/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS48-RV005": [[/1回、自分の手札にある系統：「楽族」を持/, "この文を自動で処理する部品が無い"]],
  "BS48-RV008": [[/以下の相手のスピリット\/アルティメット1/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS48-RV009": [[/札1枚につき、相手のスピリット\/アルティ/, "この文を自動で処理する部品が無い"]],
  "BS48-RV010": [[/ピリット\/アルティメット1体を回復させる/, "この文を自動で処理する部品が無い"]],
  "BS48-RV012": [[/ースト1つの内容を見て、相手のデッキを上/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS48-X01": [[/札\/手元の系統：「創造」を持つカード3枚/, "手元のカードを使う効果の仕組みが無い"], [/ッキを上から、系統：「創造」を持つカード/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS48-X02": [[/シュ\]《神煌臨：死竜＆コスト6以上》『お/, "この見出しの書き方が読めない"], [/ウルコアをトラッシュに置くか、自分の創界/, "創界神に関わるこの効果の読み取りが無い"], [/リット以外のスピリット\/アルティメット\//, "手元のカードを使う効果の仕組みが無い"], [/元の裏向きのカード4枚をゲームから除外す/, "手元のカードを使う効果の仕組みが無い"]],
  "BS48-X03": [[/されたこのカードが召喚されるとき、召喚条/, "この文を自動で処理する部品が無い"], [/らコア1個をこのスピリットに置く。さらに/, "この文を自動で処理する部品が無い"]],
  "BS48-X04": [[/ピリット\/アルティメット2体をデッキの上/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS48-X05": [[/ィールドにあるマジックカード1枚を疲労さ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS48-X06": [[/相手のデッキを上から2枚ゲームから除外できる/, "この文を自動で処理する部品が無い"], [/に「神海」を含む自分のスピリットがアタッ/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS48-X07": [[/\/創界神ネクサス/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/界神ネクサスのコア2個をこのスピリットに/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/1回、このネクサスの【神技】\/【転神】を/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS48-X08": [[/札\/手元にある系統：「創造」を持つカード/, "手元のカードを使う効果の仕組みが無い"]],
  "BS48-X09": [[/1回、自分の手札1枚を裏向きで手元に置く/, "手元のカードを使う効果の仕組みが無い"]],
  "BS48-X10": [[/ン中、相手のスピリット\/アルティメット1/, "この文を自動で処理する部品が無い"]],
  "BS48-XX01": [[/ド\/【アクセル】の軽減シンボルは赤\/紫\//, "【アクセル】を変える・使う効果の仕組みが無い"], [/1回、自分の6色の創界神ネクサスのコア2/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS48-XX02": [[/イフが減った時、減ったライフのコア1個に/, "手元のカードを使う効果の仕組みが無い"]],
  // 7期 BS49（2026-12-21 v5.84）：仕組みを先に作ったあとの残り（神話ブレイヴの合体は理由をそろえた）
  "BS49-001": [[/のスピリットの効果でデッキからオープンさ/, "この文を自動で処理する部品が無い"]],
  "BS49-003": [[/元にあるカード2枚を破棄することで▷この/, "手元のカードを使う効果の仕組みが無い"]],
  "BS49-004": [[/ンにアタックしたスピリット\/アルティメッ/, "ライフの減り方を変える仕組みが無い"], [/元にある系統：「創造」を持つカードすべて/, "手元のカードを使う効果の仕組みが無い"]],
  "BS49-005": [[/リットを手札に戻すことで▷手札にあるカー/, "この文を自動で処理する部品が無い"]],
  "BS49-007": [[/の効果でデッキからオープンされたこのカー/, "創界神に関わるこの効果の読み取りが無い"], [/リットが相手によってフィールドを離れると/, "手元のカードを使う効果の仕組みが無い"]],
  "BS49-008": [[/00以下の相手のスピリット\/アルティメッ/, "創界神に関わるこの効果の読み取りが無い"], [/イフは、ターンごとに、相手のアルティメッ/, "この文を自動で処理する部品が無い"]],
  "BS49-009": [[/リットは、相手の効果でフィールドを離れる/, "手元のカードを使う効果の仕組みが無い"]],
  "BS49-010": [[/ッキの上から1枚をオープンできる。それが/, "この文を自動で処理する部品が無い"]],
  "BS49-012": [[/000以下の相手のスピリット\/アルティメ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS49-013": [[/000以下の相手のスピリット\/アルティメ/, "この文を自動で処理する部品が無い"]],
  "BS49-014": [[/000以下の相手のスピリット\/アルティメ/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS49-015": [[/ュにあるこのカードは、自分のカード名：「/, "この出来事の読み取りが無い"], [/ッキの上から2枚をオープンできる。その中/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS49-016": [[/リットを疲労させることで▷自分のデッキを/, "手元のカードを使う効果の仕組みが無い"], [/元に裏向きのカードがあるなら、このスピリ/, "手元のカードを使う効果の仕組みが無い"], [/相手の創界神ネクサスすべてのシンボルを0にする/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS49-017": [[/ピリット\/アルティメットが効果で回復した/, "ライフの減り方を変える仕組みが無い"]],
  "BS49-018": [[/ンにアタックしたスピリット\/アルティメッ/, "ライフの減り方を変える仕組みが無い"], [/元にある裏向きのカードすべては相手の効果/, "手元のカードを使う効果の仕組みが無い"]],
  "BS49-019": [[/死竜」を持つ自分のスピリットがアタックし/, "手元のカードを使う効果の仕組みが無い"], [/ーストが発動するとき、自分の手元にある裏/, "手元のカードを使う効果の仕組みが無い"]],
  "BS49-020": [[/ーする。その後、このスピリットと、自分の/, "この文を自動で処理する部品が無い"]],
  "BS49-021": [[/元にある緑\/白のカードすべてを破棄できる/, "手元のカードを使う効果の仕組みが無い"]],
  "BS49-022": [[/の相手のスピリット\/アルティメット1体を/, "創界神に関わるこの効果の読み取りが無い"], [/1色の神話ブレイヴがあるなら、カード名に/, "アタック・ブロックの代償の仕組みが無い"]],
  "BS49-023": [[/る裏向きのこのカードがバースト条件を満た/, "手元のカードを使う効果の仕組みが無い"]],
  "BS49-024": [[/ラッシュにある、カード名に「魔界七将」\//, "バーストに関わるこの効果の読み取りが無い"], [/リットの効果で召喚したスピリットの『召喚/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS49-025": [[/\[フラッシュ\]『お互いのアタックステップ』/, "この見出しの書き方が読めない"], [/るこのカードは、1コスト支払うか、自分の/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS49-026": [[/らコア1個を系統：「殻人」を持つ自分のス/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS49-027": [[/らコア1個を自分のリザーブ\/スピリット\//, "創界神に関わるこの効果の読み取りが無い"]],
  "BS49-028": [[/\[フラッシュ\]『お互いのアタックステップ』/, "この見出しの書き方が読めない"], [/るこのカードを召喚できる。そうした時、相/, "手元のカードを使う効果の仕組みが無い"], [/シュ\]【アクセル】コスト2緑（この効果は/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS49-029": [[/るかわりに、このスピリットの『召喚時』効/, "置き換え（かわりに）の仕組みが無い"]],
  "BS49-030": [[/ンにアタックしたスピリット\/アルティメッ/, "ライフの減り方を変える仕組みが無い"], [/\/紫\/青の効果でドローするとき、1枚しか/, "この文を自動で処理する部品が無い"]],
  "BS49-031": [[/\[フラッシュ\]『お互いのアタックステップ』/, "この見出しの書き方が読めない"], [/るこのカードを召喚できる。そうした時、創/, "創界神に関わるこの効果の読み取りが無い"], [/シュ\]【アクセル】コスト3緑緑（この効果/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS49-032": [[/札すべてを破棄できる。この効果で系統：「/, "創界神に関わるこの効果の読み取りが無い"], [/リットは相手の効果で、破壊されず、フィー/, "この文を自動で処理する部品が無い"]],
  "BS49-033": [[/の創界神ネクサスがあるなら、相手は手元に/, "創界神に関わるこの効果の読み取りが無い"], [/の相手のスピリット\/アルティメット1体を/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS49-034": [[/ピリット\/アルティメット1体を疲労させる/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BS49-035": [[/ード名：「凸騎士カブドルム」\/「凹騎士ク/, "フィールドに残る置き換えの仕組みが無い"]],
  "BS49-036": [[/ピリット\/アルティメット2体を疲労させる/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS49-037": [[/ストが6\/7\/8の相手のスピリット\/アル/, "手元のカードを使う効果の仕組みが無い"], [/ーストは発動できない。さらに、相手の手元/, "手元のカードを使う効果の仕組みが無い"]],
  "BS49-038": [[/るこのカードは、系統：「殻人」を持つ自分/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"]],
  "BS49-039": [[/札\/手元にあるカード合計3枚につき、ボイ/, "手元のカードを使う効果の仕組みが無い"]],
  "BS49-040": [[/ッキの上から4枚をオープンできる。その中/, "創界神に関わるこの効果の読み取りが無い"], [/甲竜」を持つ自分のスピリットすべては、B/, "この文を自動で処理する部品が無い"]],
  "BS49-041": [[/ンにアタックしたスピリット\/アルティメッ/, "ライフの減り方を変える仕組みが無い"], [/札\/手元にあるカードの合計枚数が相手と同/, "手元のカードを使う効果の仕組みが無い"]],
  "BS49-042": [[/ッキの上から4枚をオープンできる。その中/, "創界神に関わるこの効果の読み取りが無い"], [/インディーダ」を持つ自分の白1色の創界神/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS49-044": [[/ピリット\/アルティメット1体を手札に戻す/, "手元のカードを使う効果の仕組みが無い"], [/ピリット\/アルティメットすべてが系統：「/, "この文を自動で処理する部品が無い"]],
  "BS49-045": [[/札\/手元のカードが合計6枚以上なら、手札/, "手元のカードを使う効果の仕組みが無い"], [/話ブレイヴがあるなら、ターンに1回、相手/, "この文を自動で処理する部品が無い"]],
  "BS49-046": [[/ースト1つを破棄する。さらに、相手のスピ/, "バーストに関わるこの効果の読み取りが無い"], [/している相手のスピリットが手札に戻った時/, "この文を自動で処理する部品が無い"]],
  "BS49-047": [[/札\/手元にあるカードの合計枚数が相手と同/, "手元のカードを使う効果の仕組みが無い"]],
  "BS49-048": [[/話ブレイヴがあるなら、このスピリットは“/, "この絞りの耐性の仕組みが無い"]],
  "BS49-049": [[/元にある白のカードが相手の効果で破棄\/除/, "手元のカードを使う効果の仕組みが無い"]],
  "BS49-050": [[/1色の神話ブレイヴがあるなら、手札にある/, "コストを書き換える仕組みが無い"]],
  "BS49-051": [[/るこのカードは、自分のメインステップに相/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"]],
  "BS49-052": [[/ンにアタックしたスピリット\/アルティメッ/, "ライフの減り方を変える仕組みが無い"], [/のアルティメットすべてをLv3として扱う/, "この文を自動で処理する部品が無い"]],
  "BS49-053": [[/統：「楽族」を持つ、スピリットカードを召/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS49-054": [[/ッキの上から4枚をオープンできる。その中/, "創界神に関わるこの効果の読み取りが無い"], [/ィールドにあるマジックカード1枚につき、/, "手元のカードを使う効果の仕組みが無い"]],
  "BS49-055": [[/札にあるコスト4以下の黄のマジックカード/, "この文を自動で処理する部品が無い"]],
  "BS49-056": [[/札にある、系統：「想獣」を持つコスト4以/, "この出来事の読み取りが無い"], [/お互い、このスピリットのコアを0個にできない/, "この文を自動で処理する部品が無い"]],
  "BS49-057": [[/札にある、系統：「想獣」を持つコスト4以/, "この出来事の読み取りが無い"], [/お互い、このスピリットのコアを0個にできない/, "この文を自動で処理する部品が無い"]],
  "BS49-058": [[/ピリット\/アルティメット1体を指定する。/, "この文を自動で処理する部品が無い"], [/ィールドにある【華】を持つマジックカード/, "この文を自動で処理する部品が無い"]],
  "BS49-059": [[/ッキの上から4枚をオープンできる。その中/, "創界神に関わるこの効果の読み取りが無い"], [/ピリット\/アルティメットすべては効果で回/, "この文を自動で処理する部品が無い"]],
  "BS49-060": [[/手札にあるこのカードは、コスト2の相手のスピリットがアタック/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"]],
  "BS49-062": [[/ンにアタックしたスピリット\/アルティメッ/, "ライフの減り方を変える仕組みが無い"], [/イフは、本来のコストが7以下の相手のスピ/, "この文を自動で処理する部品が無い"]],
  "BS49-063": [[/ッキが効果でオープンされた時、その中のカ/, "創界神に関わるこの効果の読み取りが無い"], [/ッキの上から2枚を破棄する。さらに、この/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS49-064": [[/札\/手元にあるカードが合計6枚以上なら、/, "手元のカードを使う効果の仕組みが無い"], [/ッキの上から2枚を破棄する。さらに、この/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS49-066": [[/リットのシンボルを0にする。さらに、この/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/らコア1個を自分のカード名：「創界神ポセ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS49-067": [[/ーする。その後、自分の手札2枚を破棄する/, "この出来事の読み取りが無い"]],
  "BS49-068": [[/ッキの上から3枚をオープンできる。その中/, "この文を自動で処理する部品が無い"], [/このスピリットのシンボルを0にする/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS49-069": [[/トの高い相手のスピリット\/アルティメット/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS49-070": [[/以下の相手のスピリット\/アルティメット2/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS49-071": [[/らコア4個を系統：「オリン」を持つ自分の/, "創界神に関わるこの効果の読み取りが無い"], [/ッキを上から2枚ゲームから除外する。さら/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS49-072": [[/されたこのカードが召喚されるとき、召喚条/, "この文を自動で処理する部品が無い"], [/ッキが効果でオープンされた時、その中のカ/, "創界神に関わるこの効果の読み取りが無い"], [/ラッシュ\/手元にあるカード合計3枚をゲー/, "手元のカードを使う効果の仕組みが無い"]],
  "BS49-073": [[/されたこのカードが召喚されるとき、召喚条/, "この文を自動で処理する部品が無い"], [/爪鳥」を持つ自分のアルティメットがアタッ/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BS49-074": [[/件：自分のエジット創界神ネクサス1つ以上/, "創界神に関わるこの効果の読み取りが無い"], [/の異なる系統：「エジット」を持つ自分の創/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS49-075": [[/元にカードがあるなら、このスピリットは相/, "手元のカードを使う効果の仕組みが無い"], [/ピリット\/アルティメットが効果で回復した/, "手元のカードを使う効果の仕組みが無い"]],
  "BS49-076": [[/るこのカードは、相手によって自分のライフ/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"], [/ザーブのソウルコア以外のコア1個を自分の/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BS49-077": [[/元にある表向きのカード2枚を破棄すること/, "手元のカードを使う効果の仕組みが無い"]],
  "BS49-078": [[/るこのカードは、【転神】している相手の創/, "創界神に関わるこの効果の読み取りが無い"], [/1回、【転神】している相手の創界神ネクサ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS49-079": [[/\/創界神ネクサス/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS49-080": [[/に「ドール」を含むスピリットとの合体中、/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/界神ネクサスすべては【神技】を発揮できな/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS49-081": [[/のスピリットすべては、相手の紫のスピリッ/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS49-082": [[/\/「創界神アレス」/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/リットの「疲労効果」\/「重疲労効果」は、/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/効果名に「界放」を含む効果以外で、スピリ/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS49-083": [[/サスと系統：「甲竜」を持つ自分のスピリッ/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS49-084": [[/いるなら、このブレイヴをコスト0にする。/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/リットが黄1色のとき、自分のライフのコア/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/界神ネクサスすべてのシンボルを黄として扱/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS49-085": [[/\/創界神ネクサス/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/地竜」\/「海首」を持つスピリットとの合体/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS49-086": [[/ード名：「創界神アレス」があるなら、相手/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS49-087": [[/インディーダ」を持つ白1色の創界神ネクサ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS49-088": [[/ード名：「創界神スサノヲ」のLv1・Lv/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS49-089": [[/000以下の相手のスピリット\/アルティメ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS49-090": [[/以下の相手のスピリット1体を破壊するか、/, "この文を自動で処理する部品が無い"]],
  "BS49-091": [[/札すべてを破棄する。この効果で系統：「殻/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS49-092": [[/ピリット\/アルティメットすべての効果を無/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS49-093": [[/ピリット1体を指定する。それをBP-60/, "この文を自動で処理する部品が無い"]],
  "BS49-094": [[/ーする。その後、自分は手札にある、系統：/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS49-10thX01": [[/リットはBP比べで破壊されない。さらに、/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS49-10thX02": [[/光導」\/「化神」を持つ自分のスピリットが/, "この出来事の読み取りが無い"], [/によって相手のライフを減らした時、相手の/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS49-10thX03": [[/ピリット\/アルティメットすべては回復でき/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS49-CP01": [[/る裏向きのこのカードは、自分の紫1色のス/, "手元のカードを使う効果の仕組みが無い"], [/1回、自分の手元にある裏向きのカード1枚/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS49-CP02": [[/らコア2個をこのスピリットに置く。自分の/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS49-CP03": [[/リットは、相手の効果でフィールドを離れる/, "フィールドに残る置き換えの仕組みが無い"], [/ーする。さらに、自分のフィールドに【華】/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS49-CP04": [[/ースト1つを見て、それがスピリットカード/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS49-RV002": [[/ッキの上から4枚をオープンできる。その中/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS49-RV003": [[/ッキを上から2枚裏向きで手元に置ける。そ/, "手元のカードを使う効果の仕組みが無い"], [/札1枚を裏向きで手元に置ける。そうした時/, "手元のカードを使う効果の仕組みが無い"]],
  "BS49-RV004": [[/シュ\]【アクセル】コスト3緑緑（この効果/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS49-RV005": [[/殻人」を持つ自分のスピリットすべては、相/, "この文を自動で処理する部品が無い"], [/以上のスピリット\/アルティメットすべては/, "この文を自動で処理する部品が無い"]],
  "BS49-RV006": [[/イフが3以下なら、このカードをコスト6に/, "コストを書き換える仕組みが無い"], [/で相手のスピリット\/アルティメットだけを/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS49-RV007": [[/シンボルがあるなら、お互いのライフは、タ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS49-RV008": [[/復した相手の赤\/紫\/白のスピリット\/アル/, "この文を自動で処理する部品が無い"]],
  "BS49-RV009": [[/ッキから、手札が4枚になるまでドローする/, "この文を自動で処理する部品が無い"]],
  "BS49-RV010": [[/ピリット1体を指定する。それのコア1個を/, "この文を自動で処理する部品が無い"]],
  "BS49-RV011": [[/ン中、系統：「怪虫」\/「殻虫」\/「殻人」/, "この出来事の読み取りが無い"]],
  "BS49-X01": [[/\/青の創界神ネクサスのコア2個をこのスピ/, "創界神に関わるこの効果の読み取りが無い"], [/リットが相手のスピリット\/アルティメット/, "この出来事の読み取りが無い"]],
  "BS49-X02": [[/ド\/スピリットは、お互いの効果でフィール/, "手元のカードを使う効果の仕組みが無い"], [/\[フラッシュ\]『相手のアタックステップ』/, "この見出しの書き方が読めない"], [/向きで手元にあるこのカードを召喚すること/, "手元のカードを使う効果の仕組みが無い"]],
  "BS49-X03": [[/ピリット\/アルティメット2体までを重疲労/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS49-X04": [[/ピリット\/アルティメット3体を手札に戻す/, "創界神に関わるこの効果の読み取りが無い"], [/1回、ボイドからコア2個をこのスピリット/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS49-X05": [[/札\/手元のコスト4以下のカードを使用した/, "手元のカードを使う効果の仕組みが無い"], [/リットはブロックされない。バトル終了時、/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS49-X06": [[/\/青の創界神ネクサスのコア2個をこのスピ/, "創界神に関わるこの効果の読み取りが無い"], [/地竜」\/「海首」を持つ自分のスピリットが/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS49-X07": [[/界神ネクサスのコア1個をこのスピリットに/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/光導」を持つ本来のコストが5以上の自分の/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS49-X08": [[/系統：「殻人」を持つシンボル2つ以下のス/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS49-X09": [[/サスか、系統：「甲竜」を持つ自分のスピリ/, "この文を自動で処理する部品が無い"]],
  "BS49-X10": [[/このネクサスのシンボルは赤\/青としても扱う/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/果でアタックステップを終了できない。さら/, "この文を自動で処理する部品が無い"]],
  "BS49-XX01": [[/ピリット\/創界神ネクサスのブレイヴ1つを/, "創界神に関わるこの効果の読み取りが無い"], [/の創界神ネクサスのコア2個をこのスピリッ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS49-XX02": [[/古竜」を持つ自分のスピリットがアタックし/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  // 7期 BS50（2026-12-21 v5.85）：仕組みを先に作ったあとの残り（神話ブレイヴの合体は理由をそろえた）
  "BS50-003": [[/ドが手元にあるなら、自分の手元にある系統/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS50-006": [[/ラッシュにあるカード名：「創界神アヌビス/, "創界神に関わるこの効果の読み取りが無い"], [/クサス1つを破壊する。この効果発揮後、相/, "手元のカードを使う効果の仕組みが無い"]],
  "BS50-009": [[/らコア2個を自分のカード名：「創界神アヌ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS50-010": [[/ピリットすべてに“『アタック時』相手のス/, "この出来事の読み取りが無い"], [/リットに《煌臨》した時、この煌臨元カード/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS50-011": [[/ラッシュにあるこのカードは、セットしてい/, "この出来事の読み取りが無い"], [/の「BP\+」を無視して、BP12000以/, "この文を自動で処理する部品が無い"]],
  "BS50-012": [[/札にあるコスト2\/8の黄\/青のスピリット/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS50-013": [[/\[フラッシュ\]『相手のアタックステップ』/, "この見出しの書き方が読めない"], [/るこのカードは、自分のトラッシュに系統：/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"], [/リットは、神話ブレイヴ以外のブレイヴと合/, "合体に関わるこの効果の読み取りが無い"]],
  "BS50-015": [[/イフのコア1個をこのスピリットに置くこと/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS50-016": [[/自分のデッキを上から1枚裏向きで手元に置く/, "手元のカードを使う効果の仕組みが無い"], [/死竜」\/「創界神」を持つ自分のスピリット/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS50-019": [[/イフのコア1個をこのスピリットに置ける。/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS50-020": [[/手のスピリット1体を指定する。それのコア/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS50-021": [[/元にある裏向きのカード1枚につき、相手の/, "手元のカードを使う効果の仕組みが無い"], [/ッキを上から1枚裏向きで手元に置くことで/, "手元のカードを使う効果の仕組みが無い"]],
  "BS50-022": [[/リット以外の自分のスピリット1体を破壊で/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS50-023": [[/ィールドにマジックカードがあるなら、手札/, "コストを書き換える仕組みが無い"], [/妖蛇」を持つ自分のスピリットがアタックし/, "この出来事の読み取りが無い"]],
  "BS50-024": [[/ード名：「創界神ヘラ」の効果で破棄された/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS50-026": [[/手元にあるこのカードは、相手の効果で破棄/, "手元のカードを使う効果の仕組みが無い"], [/札\/手元にあるカード2枚をゲームから除外/, "手元のカードを使う効果の仕組みが無い"], [/元にある裏向きのカード1枚を手札に戻せる/, "手元のカードを使う効果の仕組みが無い"]],
  "BS50-027": [[/相手の創界神ネクサス1つのコアすべてをボ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS50-028": [[/スピリットの効果でデッキ\/オープンから手/, "この文を自動で処理する部品が無い"], [/している系統：「殻人」を持つ自分のスピリ/, "この文を自動で処理する部品が無い"]],
  "BS50-029": [[/らコア1個をこのスピリットに置く。さらに/, "この文を自動で処理する部品が無い"]],
  "BS50-030": [[/相手の手札1枚を内容を見ないでオープンし/, "手元のカードを使う効果の仕組みが無い"], [/元のカード1枚につき、ボイドからコア1個/, "手元のカードを使う効果の仕組みが無い"]],
  "BS50-032": [[/の効果でデッキからオープンされたか、トラ/, "この文を自動で処理する部品が無い"], [/\[フラッシュ\]『お互いのアタックステップ』/, "この見出しの書き方が読めない"], [/手元にあるこのカードを召喚できる/, "手元のカードを使う効果の仕組みが無い"]],
  "BS50-033": [[/札にある神話ブレイヴカード1枚を、コスト/, "創界神に関わるこの効果の読み取りが無い"], [/リットは、緑1色の神話ブレイヴの合体条件/, "合体に関わるこの効果の読み取りが無い"]],
  "BS50-034": [[/1色の神話ブレイヴがあるなら、系統：「殻/, "この出来事の読み取りが無い"]],
  "BS50-035": [[/剣獣」を持つ自分のスピリットがアタックし/, "手元のカードを使う効果の仕組みが無い"], [/元のカード1枚につき、自分のデッキの上か/, "手元のカードを使う効果の仕組みが無い"]],
  "BS50-036": [[/るこのカードを召喚する時、系統：「殻人」/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS50-037": [[/ード名：「維持の創界神ヴィシュヌ」\/「創/, "創界神に関わるこの効果の読み取りが無い"], [/加のターンを行う効果を発揮するとき、その/, "この文を自動で処理する部品が無い"]],
  "BS50-041": [[/るこのカードは、自分のメインステップにコ/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"], [/ピリット1体を手札に戻す。その後、自分の/, "手元のカードを使う効果の仕組みが無い"]],
  "BS50-042": [[/ッキの上から1枚をオープンできる。それが/, "この文を自動で処理する部品が無い"]],
  "BS50-043": [[/ピリット1体を手札に戻す。その後、自分の/, "手元のカードを使う効果の仕組みが無い"]],
  "BS50-044": [[/札\/手元にある白のカードが相手の効果で破/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS50-045": [[/甲竜」\/「インディーダ」を持つ自分のスピ/, "創界神に関わるこの効果の読み取りが無い"], [/1色の創界神ネクサスが回復した時、相手の/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS50-046": [[/ピリット\/アルティメット1体を手札に戻す/, "この文を自動で処理する部品が無い"], [/に1回、系統：「界渡」\/「化神」を持つ自/, "この文を自動で処理する部品が無い"]],
  "BS50-047": [[/札\/手元のカードが合計6枚以上なら、手札/, "手元のカードを使う効果の仕組みが無い"], [/ースト1つを破棄する。さらに、相手の創界/, "創界神に関わるこの効果の読み取りが無い"], [/札\/手元にあるカードの合計枚数が相手と同/, "手元のカードを使う効果の仕組みが無い"]],
  "BS50-048": [[/の異なる、カード名に「セブンシスターズ」/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS50-049": [[/ュにあるこのカードは、コスト2以下の相手/, "バーストに関わるこの効果の読み取りが無い"], [/ピリットすべての効果を無効にし、BP50/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS50-051": [[/ード名：「創界神ツクヨミ」の効果でデッキ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS50-053": [[/リットにソウルコアが置かれているなら、コ/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BS50-054": [[/魔影」\/「妖戒」を持つ自分のスピリットが/, "この文を自動で処理する部品が無い"]],
  "BS50-055": [[/ドが手元にあるなら、相手のスピリット\/ア/, "手元のカードを使う効果の仕組みが無い"], [/シュ\]【アクセル】コスト3黄（この効果は/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS50-056": [[/札にある、系統：「想獣」を持つコスト4以/, "この出来事の読み取りが無い"], [/お互い、このスピリットのコアを0個にできない/, "この文を自動で処理する部品が無い"]],
  "BS50-057": [[/札にある、系統：「想獣」を持つコスト4以/, "この出来事の読み取りが無い"], [/お互い、このスピリットのコアを0個にできない/, "この文を自動で処理する部品が無い"], [/に「風獣」を含む自分のスピリットすべてを/, "コストを書き換える仕組みが無い"]],
  "BS50-059": [[/ラッシュにある系統：「魔影」\/「妖戒」を/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS50-060": [[/ィールドにあるマジックカード1枚を手札に/, "この文を自動で処理する部品が無い"], [/リットは、相手の効果でフィールドを離れる/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS50-061": [[/効果でライフにソウルコア以外のコアを置け/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS50-062": [[/札にある青1色の神話ブレイヴカード1枚は/, "置き換え（かわりに）の仕組みが無い"]],
  "BS50-063": [[/ピリット\/アルティメットすべてが系統：「/, "この文を自動で処理する部品が無い"]],
  "BS50-064": [[/果でデッキからオープンされた青1色の神話/, "この文を自動で処理する部品が無い"]],
  "BS50-065": [[/ッキの上から2枚を破棄する。さらに、この/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS50-066": [[/地竜」\/「海首」を持つコスト6以上の自分/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS50-067": [[/ーストを発動するとき、相手は2コスト支払/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS50-068": [[/界神ネクサスのコア1個をボイドに置き、コ/, "創界神に関わるこの効果の読み取りが無い"], [/ード名：「恐龍武神ムラクモレックス」の【/, "この文を自動で処理する部品が無い"]],
  "BS50-069": [[/話ブレイヴ1つにつき、創界神相手のネクサ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS50-070": [[/ッキの上から3枚を破棄する。さらに、この/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/相手へのデッキ破棄効果」を発揮した時、相/, "この出来事の読み取りが無い"]],
  "BS50-071": [[/ュにあるこのカードは、自分のエンドステッ/, "この文を自動で処理する部品が無い"], [/1色の神話ブレイヴがあるなら、このバトル/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS50-072": [[/以下の相手のスピリット1体を破壊する。そ/, "バーストに関わるこの効果の読み取りが無い"], [/天界放】を発揮したターンの間、相手が手札/, "手元のカードを使う効果の仕組みが無い"]],
  "BS50-074": [[/\/カード名に「アポローン」を含む創界神ネクサス/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/界神ネクサス\/赤1色のスピリットの「BP/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS50-075": [[/ィールドのコア1個を相手のトラッシュに置/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/\[フラッシュ\]『お互いのアタックステップ』/, "この見出しの書き方が読めない"], [/ラッシュにある系統：「魔影」\/「妖戒」を/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS50-076": [[/いるなら、このブレイヴをコスト0にする。/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS50-078": [[/ッキの上から3枚をオープンできる。その中/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/造兵」を持つ自分のスピリットが相手の効果/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS50-079": [[/ド\/ブレイヴは、自分の青1色のカード名：/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/手札にあるコスト3以下のスピリットカード/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS50-080": [[/ド\/ブレイヴは、自分の青1色のカード名：/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/造兵」を持つ自分のスピリットがアタックし/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS50-081": [[/札\/トラッシュにある系統：「地竜」を持つ/, "この絞りの耐性の仕組みが無い"], [/ード名：「創界神アヌビス」か、系統：「地/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS50-083": [[/ピリットの効果によって相手の手札が増えた/, "この文を自動で処理する部品が無い"]],
  "BS50-084": [[/このカードは系統：「天渡」\/「造兵」を持つ/, "この文を自動で処理する部品が無い"], [/以下の相手のスピリット\/アルティメットが/, "アタック・ブロックの代償の仕組みが無い"]],
  "BS50-085": [[/札にある系統：「神星」\/「光導」を持つコ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS50-087": [[/00以下の相手のスピリット\/アルティメッ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS50-088": [[/ラッシュにある系統：「魔影」\/「妖戒」を/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS50-090": [[/ル中、自分のライフは減らない。さらに、自/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS50-091": [[/ッキの上から3枚をオープンする。その中の/, "この文を自動で処理する部品が無い"]],
  "BS50-092": [[/ン中、相手のスピリット\/アルティメット1/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS50-093": [[/ン中、BP10000以下の相手のスピリッ/, "バーストに関わるこの効果の読み取りが無い"], [/ではない相手のスピリット\/アルティメット/, "この文を自動で処理する部品が無い"]],
  "BS50-094": [[/のコストを無視して、コスト6以下の相手の/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS50-10thX01": [[/このスピリットはブレイヴ2つまでと合体できる/, "合体に関わるこの効果の読み取りが無い"], [/リットのBP以下の相手のスピリット\/アル/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS50-10thX02": [[/光導」を持つ自分のスピリットがアタックし/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS50-10thX03": [[/ザーブ\/6色の創界神ネクサスのコア2個を/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS50-CP01": [[/（このネクサスに置けるコアは最大5個）/, "創界神に関わるこの効果の読み取りが無い"], [/：「天翔ける創界神アレックス」以外の【転/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS50-RV002": [[/ィールドのコア1個を相手のトラッシュに置/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS50-RV003": [[/爪鳥」を持つ自分のスピリット\/アルティメ/, "この出来事の読み取りが無い"]],
  "BS50-RV004": [[/リットを手札に戻すことで▷相手のスピリッ/, "この文を自動で処理する部品が無い"], [/自分のライフは相手の効果では減らない/, "この文を自動で処理する部品が無い"]],
  "BS50-RV008": [[/のデッキ破棄効果」でコスト4以上のカード/, "この出来事の読み取りが無い"]],
  "BS50-RV009": [[/らコア1個を自分のカード名：「創界神ツク/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS50-RV012": [[/スト発動時に消滅\/破壊された、自分のトラ/, "バーストに関わるこの効果の読み取りが無い"], [/らコア1個ずつを自分のライフと、自分の白/, "この文を自動で処理する部品が無い"]],
  "BS50-RV013": [[/ドをゲームから除外し、このターン中、相手/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BS50-RV014": [[/札が5枚以上なら、相手は、手札が2枚にな/, "バーストに関わるこの効果の読み取りが無い"], [/体しているブレイヴ1つを破壊する。この効/, "合体に関わるこの効果の読み取りが無い"]],
  "BS50-X01": [[/12000まで相手のスピリット\/アルティ/, "創界神に関わるこの効果の読み取りが無い"], [/地竜」を持つ疲労状態のコスト6以上の自分/, "この絞りの耐性の仕組みが無い"]],
  "BS50-X02": [[/\/黄の創界神ネクサスのコア2個をこのスピ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS50-X03": [[/タックステップで、相手が手札\/手元のカー/, "創界神に関わるこの効果の読み取りが無い"], [/自分のカード名：「創界神アレス」のLv2/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS50-X04": [[/シュ\]《神煌臨：甲竜＆コスト5以上》『お/, "この見出しの書き方が読めない"], [/ウルコアをトラッシュに置くか、自分の創界/, "創界神に関わるこの効果の読み取りが無い"], [/ピリット\/バースト1つを手札に戻すことで/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS50-X05": [[/るこのカードは、系統：「魔影」\/「妖戒」/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"], [/\/黄の創界神ネクサスのコア1個をこのスピ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS50-X06": [[/ッキを上から1枚オープンする。その中のス/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS50-X07": [[/された時、相手のライフのコア1個をリザー/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/サスの【神技】で指定されたコアの数を-1/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS50-X08": [[/転神】を発揮した時、ターンに1回、相手の/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS50-X09": [[/\/創界神ネクサス/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/\[フラッシュ\]『自分のアタックステップ』/, "この見出しの書き方が読めない"], [/ン中、白1色のこのネクサスか、系統：「甲/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS50-X10": [[/分の手札が増えた時、自分の手札にある系統/, "この文を自動で処理する部品が無い"]],
  "BS50-X11": [[/このネクサスのシンボルは紫\/黄としても扱う/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/ラッシュにある系統：「魔影」\/「妖戒」を/, "創界神に関わるこの効果の読み取りが無い"], [/果でスピリットが召喚された時、相手のスピ/, "この出来事の読み取りが無い"]],
  "BS50-X12": [[/ン中、このネクサスは、Lv1\/Lv2BP/, "創界神に関わるこの効果の読み取りが無い"], [/サスと系統：「甲竜」を持つ本来のコストが/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS50-X13": [[/造兵」を持つ自分のスピリット1体を回復さ/, "この文を自動で処理する部品が無い"], [/ラッシュに系統：「造兵」を持つカードが3/, "この文を自動で処理する部品が無い"]],
  "BS50-XX01": [[/シュ\]《神煌臨：煌臨中》『お互いのアタッ/, "この見出しの書き方が読めない"], [/ウルコアをトラッシュに置くか、自分の創界/, "創界神に関わるこの効果の読み取りが無い"], [/ピリット3体を回復させる。その後、系統：/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS50-XX02": [[/界神ネクサス1つのコアすべてをボイドに置/, "創界神に関わるこの効果の読み取りが無い"], [/している相手の創界神ネクサス1つを破壊する/, "創界神に関わるこの効果の読み取りが無い"], [/相手の手札を4枚になるように、内容を見な/, "この文を自動で処理する部品が無い"]],
  // 7期 BS51（2026-12-21 v5.86）：仕組みを先に作ったあとの残り（神話ブレイヴの合体は理由をそろえた）
  "BS51-001": [[/の効果でデッキからオープンされたか、自分/, "創界神に関わるこの効果の読み取りが無い"], [/リットが相手によってフィールドを離れると/, "手元のカードを使う効果の仕組みが無い"]],
  "BS51-003": [[/武竜」\/「機巧」を持つ自分のスピリットす/, "フィールドに残る置き換えの仕組みが無い"], [/ン、自分のライフが減っていなかったなら、/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS51-004": [[/ドがトラッシュにあるなら、自分のカード名/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS51-006": [[/リットと相手が指定する相手のスピリット1/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS51-008": [[/ッキの上から4枚をオープンできる。その中/, "この文を自動で処理する部品が無い"], [/に「ジェネレイター」\/「アバター」を含む/, "この文を自動で処理する部品が無い"]],
  "BS51-010": [[/リットは、相手の効果でフィールドを離れる/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS51-012": [[/リットのBP以下の相手のスピリット\/アル/, "この出来事の読み取りが無い"]],
  "BS51-013": [[/ュにあるこのカードは、系統：「地竜」\/「/, "この出来事の読み取りが無い"]],
  "BS51-015": [[/ュにあるこのカードは、相手のスピリットが/, "この出来事の読み取りが無い"], [/イフは、ターンごとに、相手の効果では1し/, "この文を自動で処理する部品が無い"]],
  "BS51-016": [[/リットにソウルコアが置かれているなら、自/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS51-017": [[/の相手のスピリット1体を指定してアタック/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS51-018": [[/リットの効果でデッキからオープンされた系/, "この文を自動で処理する部品が無い"]],
  "BS51-019": [[/札が3枚以下なら、このスピリットは回復し/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS51-020": [[/無魔」を持つコスト6以下の自分のスピリッ/, "この出来事の読み取りが無い"]],
  "BS51-021": [[/ュにあるこのカードは、シンボル2つ以上の/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/のBP7000以下の相手のスピリット1体/, "この文を自動で処理する部品が無い"]],
  "BS51-022": [[/魔影」\/「妖戒」を持つ自分のスピリット1/, "手元のカードを使う効果の仕組みが無い"]],
  "BS51-023": [[/リットが相手の効果でフィールドを離れると/, "この出来事の読み取りが無い"]],
  "BS51-024": [[/ーする。その後、自分の手札が6枚以下なら/, "バーストに関わるこの効果の読み取りが無い"], [/無魔」を持つ自分のスピリットの効果で相手/, "この文を自動で処理する部品が無い"]],
  "BS51-025": [[/札\/手元\/トラッシュにある系統：「剣刃」/, "手元のカードを使う効果の仕組みが無い"], [/相手のスピリットのコア1個をボイドに置か/, "アタック・ブロックの代償の仕組みが無い"]],
  "BS51-026": [[/ッキを上から1枚裏向きで手元に置ける。そ/, "創界神に関わるこの効果の読み取りが無い"], [/ード名：「破壊の創界神シヴァ」すべては【/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS51-027": [[/\[フラッシュ\]『相手のアタックステップ』/, "この見出しの書き方が読めない"], [/ているこのカードは、自分のカード名：「創/, "創界神に関わるこの効果の読み取りが無い"], [/ピリット1体を指定する。それのコア3個を/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS51-028": [[/ドは、自分のライフが3以下なら、トラッシ/, "《煌臨》に関わるこの効果の読み取りが無い"], [/ラッシュにあるカード名：「超龍騎神グラン/, "この文を自動で処理する部品が無い"]],
  "BS51-029": [[/札\/トラッシュにある、カード名に「冥府」/, "この文を自動で処理する部品が無い"]],
  "BS51-030": [[/リットを疲労させることで▷自分のトラッシ/, "この文を自動で処理する部品が無い"]],
  "BS51-031": [[/シュ\]【音速】『お互いのアタックステップ/, "この見出しの書き方が読めない"], [/るこのカードは、召喚コストを、自分のリザ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS51-033": [[/の効果でデッキからオープンされたカード名/, "この文を自動で処理する部品が無い"]],
  "BS51-034": [[/ィールドにあるマジックカード1枚を相手が/, "この文を自動で処理する部品が無い"], [/トラッシュにあるスピリットカードを召喚す/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS51-036": [[/のスピリットの効果でデッキからオープンさ/, "ライフの減り方を変える仕組みが無い"], [/自分のライフは相手の効果では減らない/, "この文を自動で処理する部品が無い"]],
  "BS51-037": [[/シュ\]【音速】『お互いのアタックステップ/, "この見出しの書き方が読めない"], [/るこのカードは、召喚コストを、自分のリザ/, "創界神に関わるこの効果の読み取りが無い"], [/リットは「ブロックされない」効果を持つ相/, "この文を自動で処理する部品が無い"]],
  "BS51-038": [[/シュ\]【音速】『お互いのアタックステップ/, "この見出しの書き方が読めない"], [/るこのカードは、召喚コストを、自分のリザ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS51-039": [[/殻人」を持つ自分のスピリットすべてのコア/, "この文を自動で処理する部品が無い"]],
  "BS51-040": [[/ード名：「バグズリバース」か、系統：「殻/, "手元のカードを使う効果の仕組みが無い"]],
  "BS51-041": [[/ン中、【音速】を持つ自分のスピリットすべ/, "この出来事の読み取りが無い"], [/自分の赤\/緑の創界神ネクサスすべてをBP/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS51-042": [[/リットを疲労させることで▷ボイドからコア/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS51-043": [[/遊精」を持つ自分のスピリットか【転神】し/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS51-044": [[/剣獣」を持つ自分のスピリットの効果でデッ/, "この文を自動で処理する部品が無い"], [/に「七大英雄獣」\/「アルゴの英雄獣」を含/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS51-045": [[/札\/手元にある系統：「殻人」を持つコスト/, "手元のカードを使う効果の仕組みが無い"]],
  "BS51-049": [[/ュにあるこのカードは、自分の手札\/手元に/, "手元のカードを使う効果の仕組みが無い"], [/界神ネクサスすべては、ターンごとに、それ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS51-053": [[/ッキの上から4枚をオープンできる。その中/, "創界神に関わるこの効果の読み取りが無い"], [/イフは、ターンごとに、相手の効果では1し/, "この文を自動で処理する部品が無い"]],
  "BS51-054": [[/】を持つ自分のスピリットすべては、そのス/, "この出来事の読み取りが無い"]],
  "BS51-055": [[/るこのカードは、相手がバースト効果以外で/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"], [/らコア1個ずつを、このスピリット以外の系/, "この文を自動で処理する部品が無い"]],
  "BS51-056": [[/ドを【重装甲】を持つ自分のスピリットに《/, "《煌臨》に関わるこの効果の読み取りが無い"], [/ピリット2体を手札に戻し、ボイドからコア/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS51-058": [[/家臣」\/「主君」を持つコスト7以下の自分/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS51-059": [[/るこのカードを召喚する時、創界神相手のネ/, "創界神に関わるこの効果の読み取りが無い"], [/】を持つ自分のスピリットすべては、そのス/, "この文を自動で処理する部品が無い"]],
  "BS51-060": [[/ピリット\/アルティメット\/ネクサス合計4/, "この出来事の読み取りが無い"]],
  "BS51-061": [[/\/黄の効果でデッキからオープンされたこの/, "この文を自動で処理する部品が無い"], [/シュ\]（この効果は、フィールドにいるなら/, "この見出しの書き方が読めない"], [/らコア1個を自分のカード名：「創界神ツク/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS51-063": [[/果でフィールドから手札\/デッキに戻る系統/, "この出来事の読み取りが無い"]],
  "BS51-064": [[/ッキの上から1枚をオープンできる。それが/, "ライフの減り方を変える仕組みが無い"]],
  "BS51-065": [[/ッキの上から1枚をオープンできる。それが/, "この文を自動で処理する部品が無い"], [/リットに、系統：「魔影」\/「妖戒」を持つ/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS51-068": [[/ィールドに【華】を持つマジックカードが2/, "この文を自動で処理する部品が無い"], [/リットは、相手の効果でフィールドを離れる/, "フィールドに残る置き換えの仕組みが無い"]],
  "BS51-069": [[/コスト6以下の『召喚時』効果は発揮されない/, "この文を自動で処理する部品が無い"], [/リットは、相手の効果でフィールドを離れる/, "フィールドに残る置き換えの仕組みが無い"]],
  "BS51-070": [[/イフは、ターンごとに、相手の効果では1し/, "この文を自動で処理する部品が無い"]],
  "BS51-072": [[/ッキの上から2枚を破棄する。さらに、この/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS51-073": [[/『召喚時』効果を持つスピリットカード\/ア/, "この文を自動で処理する部品が無い"]],
  "BS51-074": [[/シュ\]手札にあるこのカードは、『召喚時』/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"], [/ッキを上から2枚オープンできる。その中に/, "この文を自動で処理する部品が無い"]],
  "BS51-075": [[/らコア2個を系統：「地竜」を持つ自分のス/, "この文を自動で処理する部品が無い"], [/リット以外の系統：「地竜」\/「海首」を持/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BS51-077": [[/\/創界神ネクサス/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/\[フラッシュ\]『お互いのアタックステップ』/, "この見出しの書き方が読めない"], [/ラッシュの系統：「主君」を持つスピリット/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS51-078": [[/ード名：「創界神ディオニュソス」の【神域/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS51-079": [[/\/「創界神サラスヴァティー」/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/自分の創界神ネクサスすべてをBP\+100/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS51-080": [[/\/創界神ネクサス/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/ピリット\/創界神ネクサスの効果で追加のタ/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS51-081": [[/ド\/ブレイヴは、自分の青1色のカード名：/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/リットの効果でデッキからカードをオープン/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/\[フラッシュ\]『お互いのアタックステップ』/, "この見出しの書き方が読めない"], [/効果を持つ相手のスピリット1体を破壊する/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS51-082": [[/\/創界神ネクサス/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/ト状態の自分の神話ブレイヴすべてはブロッ/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS51-083": [[/ドの軽減シンボルは赤\/紫\/緑\/白\/黄\/青/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/サスは相手の効果で、破壊されず、コアは3/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS51-084": [[/武竜」\/「機巧」を持つ自分のスピリットす/, "フィールドに残る置き換えの仕組みが無い"], [/1色\/白1色の創界神ネクサスすべてのシン/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS51-086": [[/自分の創界神ネクサスすべてをBP\+200/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS51-087": [[/ーする。その後、自分のカード名：「創界神/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS51-088": [[/の相手のスピリット\/アルティメット1体を/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS51-089": [[/の相手のスピリット\/アルティメット1体を/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS51-090": [[/ン中、コスト4以上のスピリット\/アルティ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS51-091": [[/ラッシュにあるカード名：「琴古ぬし」\/「/, "この出来事の読み取りが無い"]],
  "BS51-092": [[/ピリット2体を指定する。このターン中、そ/, "この文を自動で処理する部品が無い"]],
  "BS51-10thX01": [[/色の創界神ネクサスのコア2個を自分のスピ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS51-10thX02": [[/1回、自分の6色の創界神ネクサスのコア2/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS51-10thX03": [[/光導」を持つスピリット状態の自分のブレイ/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/リットのコスト以下の相手のスピリット\/ア/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS51-10thX04": [[/シュ\]《超煌臨：煌臨中》『お互いのアタッ/, "この見出しの書き方が読めない"], [/ザーブ\/トラッシュのソウルコアを系統：「/, "ソウルコアの扱いのこの読み取りが無い"], [/1回、このスピリットは回復できる。さらに/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS51-CP01": [[/ドは自分の手札にあるスピリットカード1枚/, "この文を自動で処理する部品が無い"]],
  "BS51-CP02": [[/リットの色とシンボルを無色として扱う。さ/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS51-CP03": [[/シュ\]【アクセル】コスト5緑緑緑（この効/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS51-CP04": [[/らコア1個をこのスピリットに置く。さらに/, "合体に関わるこの効果の読み取りが無い"]],
  "BS51-CP05": [[/想獣」を持つスピリットとの合体中、ブロッ/, "合体に関わるこの効果の読み取りが無い"]],
  "BS51-CP06": [[/シュ\]【アクセル】コスト2青（この効果は/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS51-RV001": [[/無魔」を持つ自分のスピリットすべてに【呪/, "この文を自動で処理する部品が無い"], [/】を持つ自分のスピリットによって相手のラ/, "この文を自動で処理する部品が無い"]],
  "BS51-RV002": [[/無魔」を持つ自分のスピリットがアタックし/, "アタック・ブロックの代償の仕組みが無い"], [/無魔」を持つ自分のスピリットが相手によっ/, "この出来事の読み取りが無い"]],
  "BS51-RV003": [[/ッキの上から3枚を裏向きでこのスピリット/, "この文を自動で処理する部品が無い"], [/リットは、相手によってフィールドを離れる/, "フィールドに残る置き換えの仕組みが無い"], [/リットの下のカード1枚を破棄することで▷/, "この文を自動で処理する部品が無い"]],
  "BS51-RV004": [[/シュ\]（この効果は、フィールドにいるなら/, "この見出しの書き方が読めない"]],
  "BS51-RV005": [[/創界神」を持たなければ、このスピリットを/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS51-RV006": [[/ュにあるこのカードは、系統：「無魔」を持/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/\[フラッシュ\]『お互いのアタックステップ』/, "この見出しの書き方が読めない"], [/ピリット1体を破壊する。そうした時、相手/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS51-RV007": [[/シュ\]『お互いのアタックステップ』手札の/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/\[フラッシュ\]『お互いのアタックステップ』/, "この見出しの書き方が読めない"], [/ピリット\/アルティメット1体を重疲労させ/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS51-RV008": [[/メットと合体しているなら、このブレイヴを/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/ン中、相手のスピリット1体をBP-500/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS51-RV012": [[/ン中、系統：「遊精」を持つ自分のスピリッ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS51-RV013": [[/ピリット\/アルティメット1体を指定する。/, "この文を自動で処理する部品が無い"]],
  "BS51-RV015": [[/ン中、系統：「造兵」を持つ自分のスピリッ/, "コストを書き換える仕組みが無い"]],
  "BS51-X01": [[/シュ\]《神煌臨：主君＆コスト6以上》『自/, "この見出しの書き方が読めない"], [/ウルコアをトラッシュに置くか、自分の創界/, "創界神に関わるこの効果の読み取りが無い"], [/000以下の相手のスピリット1体を破壊す/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS51-X02": [[/リットは、コアが0個なら、相手の効果を受/, "この絞りの耐性の仕組みが無い"], [/ィールドのコア3個を相手のリザーブに置く/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS51-X03": [[/らコア2個ずつを系統：「インディーダ」を/, "創界神に関わるこの効果の読み取りが無い"], [/らコア1個ずつを、系統：「遊精」を持つ自/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS51-X04": [[/ト：相手のスピリット\/アルティメットのア/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS51-X05": [[/ピリット\/アルティメット1体を指定する。/, "この文を自動で処理する部品が無い"], [/札\/トラッシュにある、カード名に「妖戒帝/, "この文を自動で処理する部品が無い"]],
  "BS51-X06": [[/造兵」を持つ自分のスピリットがアタックし/, "この出来事の読み取りが無い"], [/造兵」を持つ自分のスピリットの効果で、相/, "この文を自動で処理する部品が無い"]],
  "BS51-X07": [[/\/創界神ネクサス/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/1回、自分の創界神ネクサスのコア2個をこ/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/イフは、ターンごとに、相手の効果では1し/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS51-X08": [[/アマハラ」を持つ自分の創界神ネクサスすべ/, "創界神に関わるこの効果の読み取りが無い"], [/って自分のライフが減るとき、このネクサス/, "ライフの減り方を変える仕組みが無い"], [/武竜」\/「機巧」を持つ自分のスピリットに/, "この文を自動で処理する部品が無い"]],
  "BS51-X09": [[/に「冥府」を含む自分のスピリットすべての/, "この文を自動で処理する部品が無い"], [/の相手のスピリット1体を破壊する。この効/, "この出来事の読み取りが無い"]],
  "BS51-X10": [[/サスの色は赤としても扱い、シンボルは緑と/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/了時、このネクサスのコア3個をボイドに置/, "この文を自動で処理する部品が無い"]],
  "BS51-XX01": [[/ッキを上から12枚破棄することで▷お互い/, "創界神に関わるこの効果の読み取りが無い"], [/ラッシュにある系統：「光導」を持つスピリ/, "この出来事の読み取りが無い"]],
  "BS51-XX02": [[/らコア3個をこのスピリットに置く。その後/, "この文を自動で処理する部品が無い"], [/に「アレックス」を含む自分の創界神ネクサ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS51-XX03": [[/（召喚\/煌臨での神託はターンに1回）/, "創界神に関わるこの効果の読み取りが無い"], [/サスの《神託》でトラッシュに置かれたカー/, "創界神に関わるこの効果の読み取りが無い"], [/界神ネクサスが2つ以下のとき、自分のトラ/, "創界神に関わるこの効果の読み取りが無い"], [/サスのシンボルは、赤\/紫\/緑\/白\/黄\/青/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  // 7期 BS52（2026-12-21 v5.87）：仕組みを先に作ったあとの残り（転醒の弾）
  "BS52-002": [[/00以下の相手のスピリット3体を破壊する/, "ライフの減り方を変える仕組みが無い"]],
  "BS52-003": [[/ッキの上から3枚をオープンできる。その中/, "この文を自動で処理する部品が無い"], [/相手の創界神ネクサスすべてのシンボルを0にする/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS52-004": [[/アマハラ」を持つ自分の創界神ネクサスすべ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS52-005": [[/るこのカードは、相手の効果名に「界放」を/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"], [/ボル神を持つ相手のスピリット1体を破壊す/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/起幻」を持つ自分の赤のスピリットがアタッ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS52-006": [[/00以下の相手のスピリット1体を破壊し、/, "この文を自動で処理する部品が無い"]],
  "BS52-007": [[/1回、自分のトラッシュのソウルコア以外の/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BS52-008": [[/ラッシュのソウルコア以外のコア5個までを/, "ソウルコアの扱いのこの読み取りが無い"], [/ストが5以上の自分のスピリットの「ネクサ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS52-009": [[/00以下の相手のスピリット1体を破壊する/, "《転醒》の仕組みが無い"]],
  "BS52-011": [[/\[フラッシュ\]『相手のアタックステップ』/, "この見出しの書き方が読めない"], [/ュにあるこのカードは、「ブロックされない/, "この文を自動で処理する部品が無い"], [/リットは、「ブロックされない」相手のスピ/, "この文を自動で処理する部品が無い"]],
  "BS52-012": [[/ード名：「創界神ディオニュソス」があるな/, "創界神に関わるこの効果の読み取りが無い"], [/に「ディオニュソス」を含む自分の創界神ネ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS52-013": [[/ュにあるこのカードは、相手の効果で自分の/, "この文を自動で処理する部品が無い"]],
  "BS52-014": [[/ウントが増えたとき1以上なら、相手のスピ/, "この文を自動で処理する部品が無い"]],
  "BS52-015": [[/ィールド\/リザーブのソウルコアをトラッシ/, "《転醒》の仕組みが無い"], [/トラッシュのソウルコアをリザーブに戻せな/, "リフレッシュステップを追加で行う仕組みが無い"]],
  "BS52-016": [[/以上の相手のスピリット1体を破壊する。さ/, "この文を自動で処理する部品が無い"], [/ィールド\/リザーブのソウルコアをトラッシ/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BS52-017": [[/ッキを上から3枚破棄できる。その後、自分/, "この文を自動で処理する部品が無い"], [/無魔」を持つ自分のスピリット2体につき、/, "手元のカードを使う効果の仕組みが無い"]],
  "BS52-018": [[/手元にあるこのカードは、自分の紫の創界神/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS52-019": [[/ピリット1体を指定する。それのコア2個を/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS52-020": [[/シュ\]【音速】『お互いのアタックステップ/, "この見出しの書き方が読めない"], [/るこのカードは、召喚コストを、自分のリザ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS52-021": [[/ード名：「創界神サラスヴァティー」がある/, "創界神に関わるこの効果の読み取りが無い"], [/に「サラスヴァティー」を含む自分の創界神/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS52-022": [[/リットは、相手の効果でフィールドから手札/, "フィールドに残る置き換えの仕組みが無い"]],
  "BS52-023": [[/\/【絶対音速】を持つ自分のスピリット3体/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BS52-027": [[/らコア1個を自分のリザーブに置く。さらに/, "合体に関わるこの効果の読み取りが無い"]],
  "BS52-029": [[/リットの効果でデッキからオープンされた白/, "《転醒》の仕組みが無い"]],
  "BS52-030": [[/お互いの創界神ネクサスすべてのシンボルを0にする/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS52-031": [[/リットにソウルコアが置かれている間か、自/, "フィールドに残る置き換えの仕組みが無い"], [/果でボイドからコアが増えるとき、コアを増/, "置き換え（かわりに）の仕組みが無い"]],
  "BS52-032": [[/札の枚数が相手より少ないなら、自分はデッ/, "この文を自動で処理する部品が無い"]],
  "BS52-034": [[/アタックステップのフラッシュタイミングで/, "《転醒》の仕組みが無い"]],
  "BS52-036": [[/天照界放】か【天界放】が発揮するとき、指/, "この文を自動で処理する部品が無い"]],
  "BS52-037": [[/ウント3以上なら、このスピリットのシンボ/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS52-039": [[/るこのカードは、相手の効果で自分のライフ/, "ライフの減り方を変える仕組みが無い"]],
  "BS52-040": [[/ッキの上から3枚をオープンできる。その中/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS52-041": [[/ッキを上から1枚破棄できる。それが系統：/, "この文を自動で処理する部品が無い"], [/ラッシュにある系統：「導魔」を持つカード/, "この絞りの耐性の仕組みが無い"]],
  "BS52-042": [[/導魔」を持つ自分のスピリットすべては、相/, "フィールドに残る置き換えの仕組みが無い"], [/に「デメテール」を含む自分の創界神ネクサ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS52-043": [[/ッキを上から3枚破棄できる。その後、自分/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS52-044": [[/ッキの上から3枚をオープンできる。その中/, "この文を自動で処理する部品が無い"]],
  "BS52-045": [[/ッキの下から2枚ドローする。または、自分/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS52-046": [[/リットがアタックした時、自分のトラッシュ/, "《転醒》の仕組みが無い"], [/らコア1個を自分の黄の創界神ネクサスに置/, "《転醒》の仕組みが無い"]],
  "BS52-047": [[/ピリット1体をデッキの上に戻す。この効果/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS52-048": [[/ラッシュにある系統：「導魔」を持つカード/, "この文を自動で処理する部品が無い"], [/ウント3以上なら、自分はフラッシュタイミ/, "この文を自動で処理する部品が無い"]],
  "BS52-049": [[/ピリットすべては、「ブロックされない」相/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS52-050": [[/札のコスト4以下の青のネクサスカード1枚/, "この出来事の読み取りが無い"], [/起幻」を持つ自分の青のスピリットすべては/, "フィールドに残る置き換えの仕組みが無い"]],
  "BS52-051": [[/リットの効果でデッキからオープンされた青/, "《転醒》の仕組みが無い"]],
  "BS52-052": [[/1色のスピリットの効果でドローした時、相/, "この出来事の読み取りが無い"]],
  "BS52-053": [[/ーした後、手札2枚を破棄する。または、自/, "この文を自動で処理する部品が無い"]],
  "BS52-054": [[/ーした後、手札1枚を破棄する。破棄したカ/, "この文を自動で処理する部品が無い"]],
  "BS52-055": [[/リットは、相手の効果でフィールドを離れる/, "フィールドに残る置き換えの仕組みが無い"], [/イフは、「ブロックされない」相手のスピリ/, "この文を自動で処理する部品が無い"]],
  "BS52-057": [[/らコア1個ずつをこのスピリットと自分の青/, "この文を自動で処理する部品が無い"], [/イフが2以下なら、相手のデッキを残り5枚/, "《転醒》の仕組みが無い"]],
  "BS52-058": [[/るこのカードは、相手が《煌臨》した時、1/, "《煌臨》に関わるこの効果の読み取りが無い"]],
  "BS52-060": [[/起幻」を持つコスト3以上の自分の赤のスピ/, "この文を自動で処理する部品が無い"], [/1回、フィールド以外で効果発揮中の相手の/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS52-062": [[/ピリットが疲労したか、このネクサスが相手/, "《転醒》の仕組みが無い"], [/イフは相手の効果では減らず、相手によって/, "この文を自動で処理する部品が無い"], [/のスピリットがアタックしているなら、相手/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS52-063": [[/起幻」を持つ自分の白のスピリットがブロッ/, "《転醒》の仕組みが無い"], [/ピリット1体を手札に戻す。または、ボイド/, "この文を自動で処理する部品が無い"]],
  "BS52-064": [[/ラッシュに系統：「起幻」を持つ黄のカード/, "《転醒》の仕組みが無い"], [/系統：「起幻」を持たないコスト3以下のカ/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/1回、自分の手札の系統：「導魔」を持つカ/, "創界神に関わるこの効果の読み取りが無い"], [/リットは、相手の効果でフィールドを離れる/, "フィールドに残る置き換えの仕組みが無い"]],
  "BS52-065": [[/青以外のスピリットがアタックするとき、そ/, "アタック・ブロックの代償の仕組みが無い"], [/青以外のスピリットがアタックするとき、そ/, "アタック・ブロックの代償の仕組みが無い"]],
  "BS52-072": [[/ッキの上から3枚をオープンする。その中の/, "この文を自動で処理する部品が無い"]],
  "BS52-074": [[/ン中、相手のスピリット1体はアタック\/ブ/, "この文を自動で処理する部品が無い"]],
  "BS52-CP01": [[/光導」\/「古竜」を持つコスト4以上の自分/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS52-CP02": [[/界神ネクサスすべてのコア1個ずつをボイド/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS52-CP03": [[/リットの色とシンボルを無色として扱う。さ/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/光導」を持つ自分のスピリットのアタックに/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS52-CP04": [[/光導」\/「遊精」\/「創界神」を持つ自分の/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS52-CP05": [[/ピリット\/創界神ネクサスすべては回復でき/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS52-CP06": [[/1回、自分のスピリットが召喚された時、自/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS52-CP07": [[/ン中、コスト1\/4\/6\/8\/9\/10\/1/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/光導」を持つ自分のスピリットが相手によっ/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS52-CP08": [[/ッキを上から1枚破棄し、それがスピリット/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/ラッシュにあるカードすべては、この効果以/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS52-CP09": [[/ラッシュのカード名に「弾」\/「ダン」を含/, "創界神に関わるこの効果の読み取りが無い"], [/に「弾」\/「ダン」を含む自分の創界神ネク/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS52-CP10": [[/ーする。その後、カード名に「弾」\/「ダン/, "創界神に関わるこの効果の読み取りが無い"], [/に「ジーク」\/「ヴルム」を含む自分のスピ/, "この文を自動で処理する部品が無い"]],
  "BS52-CP12": [[/手のスピリット1体を指定する。それのコア/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS52-CP14": [[/ン中、自分のカード名：「超龍騎神グラン・/, "この出来事の読み取りが無い"]],
  "BS52-RV001": [[/起幻」を持つ自分の赤のスピリットすべては/, "フィールドに残る置き換えの仕組みが無い"]],
  "BS52-RV002": [[/ボイドからコアを増やすか、系統：「起幻」/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS52-RV003": [[/ている相手のスピリットが消滅\/破壊した時/, "この出来事の読み取りが無い"], [/ている相手のスピリットすべてのコアは、取/, "この文を自動で処理する部品が無い"]],
  "BS52-RV005": [[/ュにあるこのカードは、相手によって自分の/, "この出来事の読み取りが無い"], [/札にあるマジックカード1枚のフラッシュ効/, "この文を自動で処理する部品が無い"], [/のマジックカードの効果発揮後、相手のライ/, "この文を自動で処理する部品が無い"]],
  "BS52-RV006": [[/ラッシュにある青のネクサスカード1枚を手/, "《転醒》の仕組みが無い"], [/の転醒スピリットがアタックした時、コスト/, "《転醒》の仕組みが無い"]],
  "BS52-RV007": [[/リットを疲労させることで▷1枚ドローする/, "この文を自動で処理する部品が無い"]],
  "BS52-TCP01": [[/イフが減ったか、このスピリットが相手によ/, "《転醒》の仕組みが無い"], [/（召喚\/煌臨での神託はターンに1回）/, "創界神に関わるこの効果の読み取りが無い"], [/界神ネクサスのコア2個をボイドに置き、ボ/, "《転醒》の仕組みが無い"]],
  "BS52-TCP02": [[/らコア1個ずつをこのスピリットと、このス/, "《転醒》の仕組みが無い"], [/イフが減ったか、このスピリットが相手によ/, "《転醒》の仕組みが無い"], [/（召喚\/煌臨での神託はターンに1回）/, "創界神に関わるこの効果の読み取りが無い"], [/の相手のスピリット1体をデッキの下に戻す/, "《転醒》の仕組みが無い"]],
  "BS52-TCP03": [[/イフが減ったか、このスピリットが相手によ/, "《転醒》の仕組みが無い"], [/（召喚\/煌臨での神託はターンに1回）/, "創界神に関わるこの効果の読み取りが無い"], [/札にあるマジックカード1枚を、コストを支/, "この文を自動で処理する部品が無い"]],
  "BS52-TX01": [[/以上の自分の赤のスピリットがアタックした/, "《転醒》の仕組みが無い"], [/000以下の相手のスピリット1体を破壊す/, "《転醒》の仕組みが無い"], [/果でフィールドを離れるとき、裏返して配置/, "この文を自動で処理する部品が無い"], [/ストが5以上の自分の赤のスピリットすべて/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS52-TX02": [[/のスピリットがブロック\/効果で回復したか/, "《転醒》の仕組みが無い"], [/果でフィールドを離れるとき、裏返して配置/, "この文を自動で処理する部品が無い"]],
  "BS52-TX03": [[/手のライフが減ったか、このネクサスが相手/, "《転醒》の仕組みが無い"], [/界神ネクサスすべてのコアすべてをボイドに/, "創界神に関わるこの効果の読み取りが無い"], [/ピリットが『召喚\/煌臨\/転醒時』効果を発/, "《転醒》の仕組みが無い"], [/ピリット1体か、系統：「起幻」を持たない/, "《転醒》の仕組みが無い"], [/果でフィールドを離れるとき、裏返して配置/, "この文を自動で処理する部品が無い"]],
  "BS52-X01": [[/リットのBP以下の相手のスピリット1体を/, "この文を自動で処理する部品が無い"]],
  "BS52-X02": [[/リットは、コアが0個なら、相手の効果を受/, "この絞りの耐性の仕組みが無い"], [/された時、このスピリットの色を無色として/, "この出来事の読み取りが無い"]],
  "BS52-X03": [[/シュ\]【絶対音速】『お互いのアタックステ/, "この見出しの書き方が読めない"], [/るこのカードは、召喚コストの支払いにソウ/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"]],
  "BS52-X04": [[/ウント3以上なら、系統：「起幻」を持つ自/, "この文を自動で処理する部品が無い"]],
  "BS52-X05": [[/るこのカードは、系統：「導魔」を持つ自分/, "《転醒》の仕組みが無い"]],
  "BS52-X06": [[/お互い、手札\/手元の青以外のカードを使用できない/, "手元のカードを使う効果の仕組みが無い"], [/イフのコア1個をリザーブに置く。バトル終/, "この文を自動で処理する部品が無い"]],
  "BS52-X07": [[/導魔」を持つ本来のコストが6\/7\/8の自/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS52-X08": [[/サスの《神託》でトラッシュに置かれた転醒/, "《転醒》の仕組みが無い"], [/統：「起幻」を持つカードを召喚\/配置\/使/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS52-X09": [[/ーする。さらに、系統：「起幻」を持たない/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS52-XX01": [[/るこのカードは、自分のカウントが増えた時/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"], [/リットのシンボルは赤\/紫\/緑\/白\/黄\/青/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS52-XX02": [[/るこのカードは、自分のカウントが増えたと/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"]],
  "BS52-XX03": [[/るこのカードは、自分のカウントが増えた時/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"], [/リットのシンボルは赤\/紫\/緑\/白\/黄\/青/, "フィールドに残る置き換えの仕組みが無い"]],
  // 7期 BS53（2026-12-21 v5.88）：仕組みを先に作ったあとの残り（転醒の弾）
  "BS53-002": [[/ルティメットカードを召喚する時、相手のラ/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS53-004": [[/1回、コスト6以下の相手のスピリット\/ア/, "《転醒》の仕組みが無い"], [/ラッシュにある赤1色\/青1色のネクサスカ/, "この文を自動で処理する部品が無い"]],
  "BS53-005": [[/ッキの上から2枚をオープンできる。その中/, "この文を自動で処理する部品が無い"]],
  "BS53-007": [[/00以下の相手のスピリット1体と、BP2/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BS53-008": [[/00以下の相手のスピリット3体を破壊する/, "この文を自動で処理する部品が無い"], [/ウント2につき、このスピリットの「BP破/, "この文を自動で処理する部品が無い"]],
  "BS53-009": [[/リットのソウルコアをトラッシュに置くこと/, "Ｓバーストをただちに発動させる仕組みが無い"]],
  "BS53-010": [[/\[フラッシュ\]『自分のアタックステップ』/, "この見出しの書き方が読めない"], [/ているこのカードは、カード名に「アポロ」/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS53-012": [[/リットは相手の効果で破壊されず、相手は、/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS53-013": [[/手札から召喚していた時、1枚ドローできる/, "この文を自動で処理する部品が無い"]],
  "BS53-014": [[/ッキの上から3枚をオープンできる。その中/, "この文を自動で処理する部品が無い"], [/相手の創界神ネクサスすべてのシンボルを0にする/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS53-015": [[/ラッシュにあるカード名：「創界神ディオニ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS53-016": [[/1回、相手のスピリットのコア1個をリザー/, "この文を自動で処理する部品が無い"], [/このスピリットの色を無色として扱う/, "この文を自動で処理する部品が無い"]],
  "BS53-017": [[/醒後スピリットすべてと、系統：「起幻」を/, "《転醒》の仕組みが無い"]],
  "BS53-018": [[/醒後スピリットすべてと、系統：「夜族」\//, "《転醒》の仕組みが無い"]],
  "BS53-020": [[/ピリット1体のコアをこのスピリットと同じ/, "この文を自動で処理する部品が無い"], [/果で破壊されたなら、このスピリットは相手/, "この文を自動で処理する部品が無い"]],
  "BS53-021": [[/ピリット1体のコア2個をリザーブに置き、/, "ソウルコアの扱いのこの読み取りが無い"], [/1回、相手のスピリット1体を指定する。そ/, "この文を自動で処理する部品が無い"]],
  "BS53-022": [[/に「竜騎士」\/「龍騎皇」を含む自分のスピ/, "この文を自動で処理する部品が無い"], [/ラッシュのソウルコア以外のコア1個をボイ/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BS53-023": [[/シュ\]【音速】『お互いのアタックステップ/, "この見出しの書き方が読めない"], [/るこのカードは、召喚コストを、自分のリザ/, "創界神に関わるこの効果の読み取りが無い"], [/札の効果名に「音速」を含む効果を持つスピ/, "この文を自動で処理する部品が無い"]],
  "BS53-024": [[/リットは相手の効果で破壊されず、お互い、/, "この文を自動で処理する部品が無い"]],
  "BS53-025": [[/リットの効果でデッキからオープンされた緑/, "《転醒》の仕組みが無い"]],
  "BS53-026": [[/アルティメットカード\/コスト3のスピリッ/, "この文を自動で処理する部品が無い"]],
  "BS53-027": [[/ラッシュにあるカード1枚をゲームから除外/, "この文を自動で処理する部品が無い"]],
  "BS53-028": [[/ピリット\/アルティメット\/コスト6以上の/, "《転醒》の仕組みが無い"], [/ピリット\/アルティメット1体を疲労させる/, "この文を自動で処理する部品が無い"], [/1回、BP7000以下の相手のスピリット/, "この出来事の読み取りが無い"]],
  "BS53-029": [[/音速】\/【絶対音速】を持つカードを召喚す/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS53-031": [[/ラッシュにあるカード名：「殻醒剣士リノケ/, "《転醒》の仕組みが無い"]],
  "BS53-032": [[/ッキの上から3枚をオープンする。その中の/, "《転醒》の仕組みが無い"], [/醒後スピリットか、系統：「起幻」を持つ自/, "《転醒》の仕組みが無い"]],
  "BS53-033": [[/\[フラッシュ\]『お互いのアタックステップ』/, "この見出しの書き方が読めない"], [/るこのカードは、自分のカウント2\/3なら/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"]],
  "BS53-034": [[/ピリット1体を重疲労させる。その後、自分/, "この文を自動で処理する部品が無い"]],
  "BS53-035": [[/コスト3以下のスピリットカードを召喚する/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/醒前スピリット\/転醒前ネクサスが転醒した/, "《転醒》の仕組みが無い"]],
  "BS53-038": [[/のスピリットがブロック\/効果で回復した時/, "《転醒》の仕組みが無い"], [/ッキを上から2枚破棄し、1枚ドローできる/, "《転醒》の仕組みが無い"], [/このスピリットは、手札に戻ることができる/, "この文を自動で処理する部品が無い"]],
  "BS53-039": [[/ン中、系統：「主君」を持つ自分のスピリッ/, "【起導】に関わるこの効果の読み取りが無い"]],
  "BS53-041": [[/\[フラッシュ\]『お互いのアタックステップ』/, "この見出しの書き方が読めない"], [/るこのカードを破棄することで▷カード名に/, "手元のカードを使う効果の仕組みが無い"]],
  "BS53-042": [[/1回、このスピリットを回復させる。さらに/, "この文を自動で処理する部品が無い"]],
  "BS53-043": [[/リットは相手のスピリットの効果を受けない/, "この絞りの耐性の仕組みが無い"], [/000以下の相手のスピリットすべては、可/, "この出来事の読み取りが無い"]],
  "BS53-045": [[/起幻」を持つ自分のスピリットすべてをBP/, "置き換え（かわりに）の仕組みが無い"]],
  "BS53-046": [[/ストが3の相手のスピリットすべてと、本来/, "この文を自動で処理する部品が無い"], [/リットはアタックできず、相手の効果でフィ/, "フィールドに残る置き換えの仕組みが無い"]],
  "BS53-047": [[/ッキの上から3枚をオープンできる。その中/, "この文を自動で処理する部品が無い"], [/相手の創界神ネクサスすべてのシンボルを0にする/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS53-048": [[/イフが減ったか、系統：「起幻」を持つ効果/, "《転醒》の仕組みが無い"], [/醒後スピリットか、系統：「導魔」を持つ自/, "《転醒》の仕組みが無い"]],
  "BS53-049": [[/リットはアタック\/ブロックできず、相手の/, "この絞りの耐性の仕組みが無い"], [/醒後スピリットか、系統：「起幻」を持つコ/, "《転醒》の仕組みが無い"]],
  "BS53-050": [[/起幻」を持つ自分の黄のスピリットすべては/, "フィールドに残る置き換えの仕組みが無い"]],
  "BS53-051": [[/ッキの下から1枚ドローする。その後、自分/, "《転醒》の仕組みが無い"]],
  "BS53-053": [[/ドを召喚する時、自分のトラッシュにある系/, "コストを書き換える仕組みが無い"], [/相手は効果でアタックステップを終了できない/, "この文を自動で処理する部品が無い"]],
  "BS53-054": [[/相手のスピリット2体か、Lv3の相手のア/, "この文を自動で処理する部品が無い"]],
  "BS53-055": [[/1回、2枚ドローできる。そうした時、自分/, "この出来事の読み取りが無い"], [/に「WBS」を含む自分のスピリットすべて/, "フィールドに残る置き換えの仕組みが無い"]],
  "BS53-056": [[/ッキの上から3枚をオープンできる。その中/, "創界神に関わるこの効果の読み取りが無い"], [/に「WBS」を含む自分のカードが、手札か/, "手元のカードを使う効果の仕組みが無い"]],
  "BS53-057": [[/るこのカードは、カード名に「WBS」を含/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS53-058": [[/のコストを無視して、コスト4以下の相手の/, "この文を自動で処理する部品が無い"]],
  "BS53-059": [[/るこのカードが、カード名に「WBS」を含/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS53-060": [[/札を好きなだけ破棄できる。そうした時、破/, "この出来事の読み取りが無い"]],
  "BS53-061": [[/るこのカードは、カード名に「WBS」を含/, "創界神に関わるこの効果の読み取りが無い"], [/ーした後、手札2枚を破棄するか、手札にあ/, "この文を自動で処理する部品が無い"]],
  "BS53-062": [[/るこのカードは、カード名に「WBS」を含/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS53-063": [[/るこのカードは、カード名に「WBS」を含/, "創界神に関わるこの効果の読み取りが無い"], [/召喚していた時、相手の手札すべてを破棄で/, "手元のカードを使う効果の仕組みが無い"]],
  "BS53-064": [[/統：「起幻」と「闘神」を持つスピリットカ/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS53-065": [[/\/紫のスピリットが相手の効果で破壊された/, "この出来事の読み取りが無い"]],
  "BS53-066": [[/ドは自分のカード名：「創界神ラクシュミー/, "創界神に関わるこの効果の読み取りが無い"], [/に「WBS」を含むコスト5以上の自分のス/, "《転醒》の仕組みが無い"], [/らコア1個ずつをこのスピリットと自分のカ/, "《転醒》の仕組みが無い"]],
  "BS53-069": [[/ピリットすべてのコアをそれぞれ1個になる/, "ライフの減り方を変える仕組みが無い"]],
  "BS53-073": [[/ピリット2体を指定する。このターン中、自/, "この文を自動で処理する部品が無い"]],
  "BS53-075": [[/起幻」を持つ自分のスピリット\/ネクサス合/, "この文を自動で処理する部品が無い"]],
  "BS53-077": [[/ン中、系統：「起幻」を持つ自分のスピリッ/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS53-078": [[/のコストを無視して、コスト4\/5\/6の相/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS53-CP01": [[/ッキの上から2枚までを裏向きでフィールド/, "手元のカードを使う効果の仕組みが無い"]],
  "BS53-CP02": [[/札\/手元にあるスピリットカードすべてのコ/, "手元のカードを使う効果の仕組みが無い"], [/ラッシュにあるカード名：「「憂鬱の魔王」/, "この文を自動で処理する部品が無い"]],
  "BS53-CP03": [[/このスピリットのシンボルを緑シンボル4つにする/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/タックによって自分のライフが減るとき、減/, "この文を自動で処理する部品が無い"]],
  "BS53-CP06": [[/ィールド\/リザーブのソウルコア以外のコア/, "手元のカードを使う効果の仕組みが無い"], [/相手のスピリット1体を手元に置く/, "手元のカードを使う効果の仕組みが無い"]],
  "BS53-CP07": [[/ストを支払って召喚した時、相手のトラッシ/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BS53-CP08": [[/リットが召喚されたターンの最初にアタック/, "この文を自動で処理する部品が無い"]],
  "BS53-CP09": [[/（このネクサスに置けるコアは最大5個）/, "創界神に関わるこの効果の読み取りが無い"], [/統：「ミニオン」を持つカードを召喚する時/, "この文を自動で処理する部品が無い"]],
  "BS53-CP10": [[/（このネクサスに置けるコアは最大5個）/, "創界神に関わるこの効果の読み取りが無い"], [/統：「ミニオン」を持つカードを召喚する時/, "この文を自動で処理する部品が無い"]],
  "BS53-CP11": [[/（このネクサスに置けるコアは最大5個）/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS53-CP12": [[/（このネクサスに置けるコアは最大5個）/, "創界神に関わるこの効果の読み取りが無い"], [/ル中、ブレイヴのコストを無視して、コスト/, "ライフの減り方を変える仕組みが無い"], [/ピリットがアタックした時、相手のスピリッ/, "この出来事の読み取りが無い"]],
  "BS53-RV001": [[/1回、系統：「起幻」\/「星竜」を持つ自分/, "この出来事の読み取りが無い"]],
  "BS53-RV002": [[/醒後スピリットか、系統：「夜族」\/「醒皇/, "《転醒》の仕組みが無い"]],
  "BS53-RV003": [[/起幻」を持つ自分のスピリットすべてのコア/, "この文を自動で処理する部品が無い"], [/果で相手のスピリットが疲労した時、このス/, "この出来事の読み取りが無い"], [/ピリット1体を疲労させる。自分のカウント/, "置き換え（かわりに）の仕組みが無い"]],
  "BS53-RV004": [[/このスピリットのブレイヴは相手の効果を受けない/, "この絞りの耐性の仕組みが無い"]],
  "BS53-RV005": [[/起幻」を持つ自分のスピリット1体につき、/, "この文を自動で処理する部品が無い"]],
  "BS53-RV006": [[/ドを召喚する時、自分の手元の系統：「起幻/, "手元のカードを使う効果の仕組みが無い"]],
  "BS53-TCP01": [[/イフが減ったか、このスピリットが相手によ/, "《転醒》の仕組みが無い"], [/（召喚\/煌臨での神託はターンに1回）/, "創界神に関わるこの効果の読み取りが無い"], [/ル中、系統：「起幻」\/「星竜」を持つ自分/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS53-TCP02": [[/シュ\]【アクセル】コスト3白（この効果は/, "【アクセル】を変える・使う効果の仕組みが無い"], [/イフが減ったか、このスピリットが相手によ/, "《転醒》の仕組みが無い"], [/（召喚\/煌臨での神託はターンに1回）/, "創界神に関わるこの効果の読み取りが無い"], [/ッキの上から2枚をオープンできる。その中/, "《転醒》の仕組みが無い"]],
  "BS53-TCP03": [[/ッキを上から2枚破棄し、ブレイヴのコスト/, "この文を自動で処理する部品が無い"], [/イフが減ったか、自分のアタックステップで/, "《転醒》の仕組みが無い"], [/（召喚\/煌臨での神託はターンに1回）/, "創界神に関わるこの効果の読み取りが無い"], [/ッキを上から3枚ゲームから除外し、除外し/, "《転醒》の仕組みが無い"]],
  "BS53-TX01": [[/ウント2以上なら、相手のスピリットのコア/, "この文を自動で処理する部品が無い"], [/000以下の相手のスピリット\/BP300/, "《転醒》の仕組みが無い"]],
  "BS53-TX02": [[/ピリットを消滅\/破壊したか、このネクサス/, "《転醒》の仕組みが無い"], [/クサスすべてが紫の間、相手のスピリットが/, "この出来事の読み取りが無い"], [/果でフィールドを離れるとき、裏返して配置/, "この文を自動で処理する部品が無い"], [/起幻」を持つ自分の紫1色のスピリットが相/, "この文を自動で処理する部品が無い"]],
  "BS53-TX03": [[/ピリット\/コスト6以上の自分の緑のスピリ/, "《転醒》の仕組みが無い"], [/サス以外の系統：「起幻」を持つ自分の緑の/, "置き換え（かわりに）の仕組みが無い"], [/果でフィールドを離れるとき、裏返して配置/, "この文を自動で処理する部品が無い"], [/起幻」を持つ自分の緑の効果でコアが増える/, "置き換え（かわりに）の仕組みが無い"]],
  "BS53-TX04": [[/イフが減ったか、系統：「起幻」を持つ効果/, "《転醒》の仕組みが無い"], [/ストが6以下の相手のスピリットすべては効/, "この文を自動で処理する部品が無い"], [/ウント1につき、このターン中、相手のスピ/, "《転醒》の仕組みが無い"], [/果でフィールドを離れるとき、裏返して配置/, "この文を自動で処理する部品が無い"], [/醒後スピリットか、系統：「起幻」を持つ自/, "《転醒》の仕組みが無い"]],
  "BS53-X01": [[/るこのカードは、自分のアタックステップに/, "《転醒》の仕組みが無い"]],
  "BS53-X02": [[/ラッシュにある紫の転醒スピリットカード\//, "《転醒》の仕組みが無い"], [/ン中、相手のスピリット\/ネクサスすべての/, "コストを書き換える仕組みが無い"]],
  "BS53-X03": [[/ピリット\/アルティメット\/ネクサス1つを/, "この文を自動で処理する部品が無い"]],
  "BS53-X04": [[/ド\/スピリットは、お互いの効果でフィール/, "手元のカードを使う効果の仕組みが無い"]],
  "BS53-X05": [[/ン中、相手のスピリット\/アルティメット1/, "この文を自動で処理する部品が無い"], [/イフが増えるとき、ライフを増やすかわりに/, "置き換え（かわりに）の仕組みが無い"]],
  "BS53-X06": [[/トの低い相手のスピリット1体を破壊でき、/, "この出来事の読み取りが無い"], [/起幻」を持つ自分の青の転醒前スピリット\//, "《転醒》の仕組みが無い"]],
  "BS53-X07": [[/るこのカードは、カード名に「WBS」を含/, "創界神に関わるこの効果の読み取りが無い"], [/以下の相手のスピリット1体を破壊できる。/, "この文を自動で処理する部品が無い"]],
  "BS53-X08": [[/ウント2以上なら、自分はデッキから1枚ド/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"], [/リットは、相手の効果でフィールドを離れる/, "神話ブレイヴ（アルティメット・創界神ネクサスとの合体）の仕組みが無い"]],
  "BS53-X09": [[/サスの色は白としても扱い、シンボルは青と/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/ン中、このネクサスは、“『アタック時』1/, "創界神に関わるこの効果の読み取りが無い"], [/に「WBS」を含む自分のカードが、手札か/, "手元のカードを使う効果の仕組みが無い"]],
  "BS53-XX02": [[/起幻」を持つコスト8以上の自分のスピリッ/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  // 7期 BS54（2026-12-21 v5.89）：仕組みを先に作ったあとの残り（創界石の弾。解封・創界石ネクサスの転醒は手動）
  "BS54-001": [[/ード名に「大創界石」を含むネクサスカード/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/の創界石ネクサスすべてに赤シンボル1つを/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS54-003": [[/のこのスピリットは、重疲労させることでア/, "この文を自動で処理する部品が無い"]],
  "BS54-004": [[/00以下の相手のスピリット1体を破壊する/, "《転醒》の仕組みが無い"]],
  "BS54-006": [[/ラッシュのソウルコア以外のコア5個までを/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BS54-007": [[/00以下の相手のスピリット3体を破壊でき/, "この文を自動で処理する部品が無い"], [/リットがアタックした時、自分の手札が5枚/, "《転醒》の仕組みが無い"]],
  "BS54-008": [[/クサスがあるなら、手札にあるこのカードを/, "コストを書き換える仕組みが無い"], [/1回、相手のネクサス1つを破壊する。この/, "この文を自動で処理する部品が無い"], [/リットをBP\+5000する。さらに、この/, "この文を自動で処理する部品が無い"]],
  "BS54-009": [[/クサス2つを破壊する。この効果発揮後、こ/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS54-010": [[/るこのカードは、系統：「竜人」を持つ自分/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"], [/竜人」を持つ自分のスピリットが破壊した相/, "この文を自動で処理する部品が無い"]],
  "BS54-011": [[/ード名に「大創界石」を含むネクサスカード/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/の創界石ネクサスすべてに紫シンボル1つを/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS54-012": [[/ュにあるこのカードは、自分の紫の効果で手/, "この文を自動で処理する部品が無い"]],
  "BS54-014": [[/\[フラッシュ\]『相手のアタックステップ』/, "この見出しの書き方が読めない"], [/るこのカードは、相手のスピリット\/アルテ/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"]],
  "BS54-015": [[/ピリットのコア1個をリザーブに置き、消滅/, "この出来事の読み取りが無い"], [/ウント2以上なら、このスピリットの「コア/, "この文を自動で処理する部品が無い"]],
  "BS54-016": [[/リットがアタックした時、自分のライフが4/, "《転醒》の仕組みが無い"], [/札\/トラッシュにある、コスト5以外のカー/, "《転醒》の仕組みが無い"]],
  "BS54-017": [[/リット以外の系統：「起幻」を持つ自分の紫/, "この文を自動で処理する部品が無い"]],
  "BS54-018": [[/ラッシュにあるこのカードが自分の紫の効果/, "この出来事の読み取りが無い"]],
  "BS54-019": [[/ているこのカードは、自分で破棄するとき、/, "この文を自動で処理する部品が無い"]],
  "BS54-020": [[/るこのカードは、自分の紫1色の転醒ネクサ/, "《転醒》の仕組みが無い"], [/ーできる。その後、相手のフィールドのコア/, "この文を自動で処理する部品が無い"]],
  "BS54-021": [[/シュ\]『お互いのアタックステップ』手札の/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS54-022": [[/ード名に「大創界石」を含むネクサスカード/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/の創界石ネクサスすべてに緑シンボル1つを/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS54-024": [[/リット以外の系統：「起幻」を持つ自分の緑/, "《転醒》の仕組みが無い"]],
  "BS54-025": [[/リットの効果でデッキからオープンされたカ/, "この文を自動で処理する部品が無い"]],
  "BS54-026": [[/ピリットすべてが系統：「殻人」を持つ間、/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS54-028": [[/ッキの上から1枚を裏向きでフィールドに置/, "手元のカードを使う効果の仕組みが無い"], [/身スピリット1体を表にし、緑のスピリット/, "この文を自動で処理する部品が無い"]],
  "BS54-030": [[/ドをコストを支払わずに召喚する。その後、/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS54-031": [[/ード名に「大創界石」を含むネクサスカード/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/の創界石ネクサスすべてに白シンボル1つを/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS54-032": [[/ッキの上から4枚をオープンできる。その中/, "《転醒》の仕組みが無い"], [/1色のスピリットがブロック\/効果で回復し/, "《転醒》の仕組みが無い"], [/氷姫」を持つ自分の白1色のスピリット\/ブ/, "この文を自動で処理する部品が無い"]],
  "BS54-035": [[/リットは、相手によってフィールドを離れる/, "フィールドに残る置き換えの仕組みが無い"], [/リットか系統：「醒皇」を持つ自分のスピリ/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS54-037": [[/リットのシンボルを白シンボル2つにする。/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS54-038": [[/ン中、相手のスピリット\/アルティメット1/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS54-039": [[/リットのコア1個をこのスピリット以外の系/, "この文を自動で処理する部品が無い"]],
  "BS54-041": [[/ピリット\/アルティメット1体を指定する。/, "この文を自動で処理する部品が無い"], [/効果」を受けている相手のスピリット\/アル/, "この文を自動で処理する部品が無い"]],
  "BS54-042": [[/札が5枚以下なら、自分のカード名：「マカ/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS54-043": [[/ード名に「大創界石」を含むネクサスカード/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/の創界石ネクサスすべてに黄シンボル1つを/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS54-044": [[/アルティメットカードを召喚する時、軽減シ/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS54-046": [[/リットがアタックした時、自分の手札が4枚/, "《転醒》の仕組みが無い"], [/札が7枚以上なら、このスピリットのシンボ/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS54-047": [[/リットのソウルコア以外のコア1個をライフ/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BS54-048": [[/起幻」を持つ自分の黄1色のスピリットすべ/, "この文を自動で処理する部品が無い"], [/ピリット\/アルティメット1体を指定する。/, "この文を自動で処理する部品が無い"]],
  "BS54-049": [[/ピリット\/ネクサス1つをデッキの下に戻す/, "バーストに関わるこの効果の読み取りが無い"], [/ピリット1体を指定する。このターン中、そ/, "この文を自動で処理する部品が無い"]],
  "BS54-050": [[/ン中、相手のスピリット2体をBP-100/, "この文を自動で処理する部品が無い"], [/ッキの下から1枚ドローする。さらに、系統/, "合体に関わるこの効果の読み取りが無い"]],
  "BS54-051": [[/ード名に「大創界石」を含むネクサスカード/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/時冠」を持つ相手のスピリットすべてのシン/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/の創界石ネクサスすべてに青シンボル1つを/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS54-052": [[/リットの効果でデッキからオープンされたカ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS54-053": [[/アが置かれていないネクサスすべての効果は/, "ソウルコアの扱いのこの読み取りが無い"], [/リットをBP\+10000し、シンボルを青/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS54-054": [[/るこのカードは、カード名に「WBS」を含/, "創界神に関わるこの効果の読み取りが無い"], [/に「WBS」を含む自分のスピリットすべて/, "この文を自動で処理する部品が無い"]],
  "BS54-055": [[/らコア1個ずつをこのスピリットと自分のネ/, "この文を自動で処理する部品が無い"], [/リットがアタックした時、自分か相手のネク/, "《転醒》の仕組みが無い"], [/札すべてを見て、その中の、マジックカード/, "《転醒》の仕組みが無い"]],
  "BS54-056": [[/に「WBS」を含む自分のスピリットが相手/, "手元のカードを使う効果の仕組みが無い"]],
  "BS54-057": [[/\[フラッシュ\]『お互いのアタックステップ』/, "この見出しの書き方が読めない"], [/るこのカードは、自分の青1色の転醒後スピ/, "《転醒》の仕組みが無い"], [/札の青1色の転醒ネクサスカード1枚をコス/, "《転醒》の仕組みが無い"]],
  "BS54-058": [[/醒ネクサス1つを疲労させることで▷このス/, "《転醒》の仕組みが無い"]],
  "BS54-059": [[/ているこのカードは、相手のアルティメット/, "バーストに関わるこの効果の読み取りが無い"], [/ン中、アタックでは自分のライフは減らない/, "ライフの減り方を変える仕組みが無い"]],
  "BS54-060": [[/るこのカードは、カード名に「WBS」を含/, "創界神に関わるこの効果の読み取りが無い"], [/インステップなら、ボイドからコア4個を、/, "この文を自動で処理する部品が無い"]],
  "BS54-061": [[/サスのコアが3個以上になった時、このネク/, "《転醒》の仕組みが無い"], [/に「ドラグノ」を含む自分のスピリットすべ/, "この文を自動で処理する部品が無い"]],
  "BS54-062": [[/サスのコアが4個以上になった時、このネク/, "《転醒》の仕組みが無い"], [/に「竜騎士」を含む自分のスピリットが相手/, "この文を自動で処理する部品が無い"], [/リットの色を無色として扱う。さらに、相手/, "合体に関わるこの効果の読み取りが無い"]],
  "BS54-063": [[/サスのコアが4個以上になった時、このネク/, "《転醒》の仕組みが無い"]],
  "BS54-064": [[/サスのコアが4個以上になった時、このネク/, "《転醒》の仕組みが無い"], [/氷姫」を持つ自分のスピリットすべてをBP/, "この文を自動で処理する部品が無い"]],
  "BS54-065": [[/サスのコアが3個以上になった時、このネク/, "《転醒》の仕組みが無い"], [/札の系統：「導魔」を持つカード1枚を破棄/, "この文を自動で処理する部品が無い"]],
  "BS54-066": [[/サスのコアが3個以上になった時、このネク/, "《転醒》の仕組みが無い"], [/のスピリットの効果でドローした時、相手は/, "この出来事の読み取りが無い"], [/トの高い相手のスピリット1体と最もコスト/, "《転醒》の仕組みが無い"]],
  "BS54-068": [[/の「BP\+」を無視して、BP合計1200/, "この文を自動で処理する部品が無い"]],
  "BS54-069": [[/ラッシュにあるカード名に「竜騎士」を含む/, "合体に関わるこの効果の読み取りが無い"]],
  "BS54-070": [[/手のスピリット1体を指定する。それのコア/, "この文を自動で処理する部品が無い"]],
  "BS54-071": [[/起幻」を持つ自分のスピリット2体を回復さ/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS54-075": [[/のスタートステップまで、相手は、相手の効/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS54-076": [[/起幻」を持たない赤\/紫\/緑\/白\/青のスピ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS54-077": [[/のコストを無視して、コスト5以下の相手の/, "この文を自動で処理する部品が無い"]],
  "BS54-RV001": [[/のこのスピリットは、重疲労させることでア/, "この文を自動で処理する部品が無い"]],
  "BS54-RV002": [[/のこのスピリットは、重疲労させることでア/, "この文を自動で処理する部品が無い"]],
  "BS54-RV004": [[/って自分のライフが減るとき、自分のデッキ/, "ライフの減り方を変える仕組みが無い"], [/リットの効果でデッキからオープンされた系/, "この文を自動で処理する部品が無い"]],
  "BS54-RV006": [[/リットの効果で相手のスピリットを破壊した/, "この出来事の読み取りが無い"]],
  "BS54-TCP01": [[/イフが減ったか、このスピリットが相手によ/, "《転醒》の仕組みが無い"], [/（召喚\/煌臨での神託はターンに1回）/, "創界神に関わるこの効果の読み取りが無い"], [/ド以外で効果発揮中の相手の白のマジック\//, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS54-TCP02": [[/イフが減ったか、このスピリットが相手によ/, "《転醒》の仕組みが無い"], [/（召喚\/煌臨での神託はターンに1回）/, "創界神に関わるこの効果の読み取りが無い"], [/らコア2個を、このネクサスか系統：「殻人/, "《転醒》の仕組みが無い"]],
  "BS54-TCP03": [[/イフが減ったか、このスピリットが相手によ/, "《転醒》の仕組みが無い"], [/（召喚\/煌臨での神託はターンに1回）/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS54-TX01": [[/サスのコアが4個以上になった時、このネク/, "《転醒》の仕組みが無い"], [/系統：「起幻」を持つ赤1色\/青1色のカー/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/リット以外のスピリット\/アルティメットす/, "《転醒》の仕組みが無い"], [/ウントを6として扱う。さらに、このスピリ/, "この文を自動で処理する部品が無い"]],
  "BS54-TX02": [[/サスのコアが3個以上になった時、このネク/, "《転醒》の仕組みが無い"], [/ストが6以下の6色のスピリット\/アルティ/, "創界神に関わるこの効果の読み取りが無い"], [/ラッシュのソウルコア以外のコア3個を、こ/, "《転醒》の仕組みが無い"], [/果でアタックステップを終了できない。さら/, "この出来事の読み取りが無い"]],
  "BS54-TX03": [[/サスのコアが3個以上になった時、このネク/, "《転醒》の仕組みが無い"], [/起幻」を持つ自分の緑1色\/白1色のスピリ/, "創界神に関わるこの効果の読み取りが無い"], [/ィールドのコアを、このスピリット\/自分の/, "《転醒》の仕組みが無い"]],
  "BS54-TX04": [[/ン中、相手のスピリット\/アルティメット1/, "《転醒》の仕組みが無い"], [/ン中、自分のライフは相手のスピリット\/ア/, "《転醒》の仕組みが無い"], [/リットのLvを1つ上のものとして扱う。さ/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS54-X01": [[/のこのスピリットは、相手の効果を受けず、/, "この文を自動で処理する部品が無い"]],
  "BS54-X02": [[/ウント1以上なら、自分か相手のカウント\+/, "創界神に関わるこの効果の読み取りが無い"], [/1回、自分か相手のカウント-1できる（自/, "この出来事の読み取りが無い"]],
  "BS54-X03": [[/るこのカードを自分のスタートステップに破/, "この文を自動で処理する部品が無い"], [/リットは、ブロックされず、相手の効果で疲/, "この文を自動で処理する部品が無い"], [/-4する（自分のカウントエリアのコア4個/, "この文を自動で処理する部品が無い"]],
  "BS54-X04": [[/の相手のスピリット1体と疲労状態の相手の/, "この文を自動で処理する部品が無い"]],
  "BS54-X05": [[/氷姫」\/「醒皇」を持つ自分のスピリットす/, "フィールドに残る置き換えの仕組みが無い"]],
  "BS54-X06": [[/\[フラッシュ\]『相手のアタックステップ』/, "この見出しの書き方が読めない"], [/るこのカードは召喚できる。この効果で召喚/, "コストを書き換える仕組みが無い"]],
  "BS54-X07": [[/るこのカードは、カード名に「WBS」を含/, "創界神に関わるこの効果の読み取りが無い"], [/フラッシュタイミングで手札\/手元のカード/, "手元のカードを使う効果の仕組みが無い"]],
  "BS54-X08": [[/イヴの左右に系統：「起幻」\/「神皇」を持/, "異魔神ブレイヴの左右の合体の仕組みが無い"]],
  "BS54-XX01": [[/シュ\]《煌臨：色1色＆転醒後》『お互いの/, "《転醒》の仕組みが無い"], [/000以下の相手のスピリット\/アルティメ/, "この文を自動で処理する部品が無い"]],
  "BS54-XX02": [[/シュ\]《煌臨：色1色＆転醒後》『お互いの/, "《転醒》の仕組みが無い"]],
  "BS54-XX03": [[/シュ\]《煌臨：色1色＆転醒後》『お互いの/, "《転醒》の仕組みが無い"], [/ウント1につき、相手のスピリット\/アルテ/, "この文を自動で処理する部品が無い"]],
  // 7期 BS55（2026-12-21 v5.90）：仕組みを先に作ったあとの残り
  "BS55-001": [[/覇皇」を持つ自分のバーストは\[相手の『召/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS55-002": [[/リットが相手によってフィールドを離れると/, "《転醒》の仕組みが無い"], [/札にあるカード名に「ドラグノ」を含むスピ/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS55-003": [[/に「ゼウス」を含む自分の創界神ネクサスす/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS55-004": [[/クサス1つか、系統：「起幻」を持たない相/, "創界神に関わるこの効果の読み取りが無い"], [/に「ドラグノ」を含むコスト6以上の自分の/, "この文を自動で処理する部品が無い"]],
  "BS55-005": [[/の「BP\+」を無視して、BP12000以/, "バーストに関わるこの効果の読み取りが無い"], [/1回、自分のバーストをセットした時、転醒/, "《転醒》の仕組みが無い"]],
  "BS55-007": [[/イフが4以下なら、自分の手札にある、赤の/, "《転醒》の仕組みが無い"], [/000以下の相手のスピリット\/アルティメ/, "この出来事の読み取りが無い"]],
  "BS55-008": [[/ドをコストを支払わずに召喚する。その後、/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS55-009": [[/ているこのカードは、系統：「竜人」を持つ/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS55-010": [[/ラッシュにあるこのカードは、自分のメイン/, "この文を自動で処理する部品が無い"], [/の創界石ネクサスすべてに紫シンボル1つを/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS55-011": [[/るこのカードは、自分のメインステップに、/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS55-012": [[/ーする。さらに、コスト3以下の相手の6色/, "この文を自動で処理する部品が無い"], [/リットが相手によってフィールドを離れると/, "《転醒》の仕組みが無い"], [/ーする。さらに、コスト3以下の相手の6色/, "《転醒》の仕組みが無い"], [/界神ネクサスすべての【神域】は発揮されな/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS55-013": [[/ッキの上から3枚をオープンできる。その中/, "創界神に関わるこの効果の読み取りが無い"], [/統：「霊獣」\/「樹魔」\/「アマハラ」を持/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS55-014": [[/醒前ネクサスすべては、裏返せない。さらに/, "《転醒》の仕組みが無い"]],
  "BS55-015": [[/に「竜騎士」\/「龍騎皇」を含む自分のスピ/, "合体に関わるこの効果の読み取りが無い"]],
  "BS55-016": [[/\[フラッシュ\]『お互いのアタックステップ』/, "この見出しの書き方が読めない"], [/ュにあるこのカードは、自分のカード名：「/, "創界神に関わるこの効果の読み取りが無い"], [/ピリット1体を指定する。それのコア1個を/, "置き換え（かわりに）の仕組みが無い"]],
  "BS55-017": [[/ッキを上から2枚破棄する。その後、自分の/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS55-018": [[/札にある系統：「起幻」を持つ紫1色のカー/, "この文を自動で処理する部品が無い"], [/夜族」を持つ自分のスピリットがアタックし/, "アタック・ブロックの代償の仕組みが無い"]],
  "BS55-019": [[/ーする。その後、自分のカード名：「創界神/, "創界神に関わるこの効果の読み取りが無い"], [/霊獣」\/「樹魔」を持つ自分のスピリット1/, "コストを書き換える仕組みが無い"]],
  "BS55-020": [[/リットは、相手によってフィールドを離れる/, "フィールドに残る置き換えの仕組みが無い"], [/ピリットのコア1個をリザーブに置き、ター/, "この文を自動で処理する部品が無い"]],
  "BS55-021": [[/リットがアタックしたか、相手のスピリット/, "《転醒》の仕組みが無い"], [/に「竜騎士」\/「龍騎皇」を含む自分のスピ/, "《転醒》の仕組みが無い"], [/に「竜騎士」\/「龍騎皇」を含む自分のスピ/, "この文を自動で処理する部品が無い"]],
  "BS55-022": [[/ラッシュにある、カード名に「黄泉」\/「神/, "創界神に関わるこの効果の読み取りが無い"], [/ピリット\/アルティメット1体のコア3個を/, "この出来事の読み取りが無い"]],
  "BS55-023": [[/ているこのカードは、自分のスピリットが効/, "バーストに関わるこの効果の読み取りが無い"], [/相手のライフのコア2個をトラッシュに置か/, "アタック・ブロックの代償の仕組みが無い"]],
  "BS55-024": [[/ているこのカードは、カード名に「竜騎士」/, "バーストに関わるこの効果の読み取りが無い"], [/に「竜騎士」を含む自分のスピリットの「コ/, "この文を自動で処理する部品が無い"]],
  "BS55-025": [[/ステップなら、相手のスピリット\/アルティ/, "置き換え（かわりに）の仕組みが無い"]],
  "BS55-026": [[/ド\/スピリットは、お互いの効果でフィール/, "手元のカードを使う効果の仕組みが無い"]],
  "BS55-027": [[/らコア1個をこのスピリットに置く。さらに/, "この文を自動で処理する部品が無い"], [/ピリット\/アルティメットが疲労したか、こ/, "《転醒》の仕組みが無い"], [/らコア1個ずつをこのネクサスと系統：「霊/, "《転醒》の仕組みが無い"], [/霊獣」\/「樹魔」を持つ自分のスピリットに/, "この文を自動で処理する部品が無い"]],
  "BS55-028": [[/ピリットすべてのコアは、相手によって1個/, "この文を自動で処理する部品が無い"], [/札にある、カード名に「黄泉」\/「神産」を/, "この絞りの耐性の仕組みが無い"]],
  "BS55-029": [[/ッキの上から3枚をオープンできる。その中/, "創界神に関わるこの効果の読み取りが無い"], [/統：「霊獣」\/「樹魔」\/「アマハラ」を持/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS55-030": [[/るこのカードは、相手が6色のネクサスを配/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"]],
  "BS55-033": [[/リットを疲労できる。そうした時、相手の創/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS55-034": [[/ピリット\/アルティメットか、自分の緑1色/, "《転醒》の仕組みが無い"], [/らコア1個ずつをこのスピリットと系統：「/, "《転醒》の仕組みが無い"], [/リットと系統：「醒皇」\/「凶王」を持つ自/, "この出来事の読み取りが無い"]],
  "BS55-035": [[/霊獣」\/「樹魔」を持つ自分のスピリットが/, "この文を自動で処理する部品が無い"]],
  "BS55-037": [[/のスピリットと緑のスピリット1体ずつにつ/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS55-038": [[/るこのカードは、相手の効果を受けず、自分/, "ライフの減り方を変える仕組みが無い"], [/リットと系統：「醒皇」\/「凶王」を持つ自/, "この文を自動で処理する部品が無い"]],
  "BS55-039": [[/手札\/トラッシュにあるカードを召喚する」/, "この文を自動で処理する部品が無い"]],
  "BS55-040": [[/リットが相手によってフィールドを離れると/, "《転醒》の仕組みが無い"], [/氷姫」を持つ自分のスピリット\/自分の白の/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS55-041": [[/リットの色とシンボルは赤としても扱い、こ/, "この絞りの耐性の仕組みが無い"], [/に「ロクテン」を含む自分のスピリットすべ/, "この絞りの耐性の仕組みが無い"]],
  "BS55-044": [[/1回、相手のバースト1つを破棄し、破棄で/, "《転醒》の仕組みが無い"]],
  "BS55-045": [[/クサス1つをデッキの下に戻すか、系統：「/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS55-047": [[/ているこのカードは、系統：「氷姫」を持つ/, "バーストに関わるこの効果の読み取りが無い"], [/ン中、系統：「氷姫」を持つ自分のスピリッ/, "この絞りの耐性の仕組みが無い"]],
  "BS55-049": [[/以下の青のネクサスすべての効果は発揮され/, "この文を自動で処理する部品が無い"]],
  "BS55-050": [[/リットが相手の効果でフィールドを離れると/, "置き換え（かわりに）の仕組みが無い"]],
  "BS55-051": [[/1色のスピリットが相手によってフィールド/, "《転醒》の仕組みが無い"], [/四道」\/「想獣」を持つ自分のスピリットす/, "フィールドに残る置き換えの仕組みが無い"]],
  "BS55-052": [[/るこのカードは、相手が『配置時』効果を持/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"]],
  "BS55-053": [[/リットが、アタックしたか、相手の効果でフ/, "《転醒》の仕組みが無い"], [/イフのコア1個をこのスピリットに置ける。/, "《転醒》の仕組みが無い"]],
  "BS55-054": [[/ッキの下から1枚ドローする。その後、自分/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS55-055": [[/ラッシュにある系統：「導魔」を持つカード/, "この出来事の読み取りが無い"]],
  "BS55-056": [[/札にあるマジックカード1枚のフラッシュ効/, "この文を自動で処理する部品が無い"], [/イフが5以下なら、ボイドからコア1個を自/, "この文を自動で処理する部品が無い"]],
  "BS55-057": [[/ているこのカードは、自分のライフが増えた/, "バーストに関わるこの効果の読み取りが無い"], [/ドをコストを支払わずに召喚する。その後、/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS55-059": [[/るこのカードは、カード名に「WBS」を含/, "置き換え（かわりに）の仕組みが無い"], [/札にあるカード名に「WBS」を含むカード/, "手元のカードを使う効果の仕組みが無い"]],
  "BS55-062": [[/るこのカードは、カード名に「WBS」を含/, "創界神に関わるこの効果の読み取りが無い"], [/以下の相手のスピリット1体を破壊し、破壊/, "この出来事の読み取りが無い"], [/ーした後、手札2枚を破棄するか、手札にあ/, "《転醒》の仕組みが無い"], [/に「WBS」を含む自分のスピリット\/自分/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS55-063": [[/時冠」を持つ自分のスピリットによって相手/, "《転醒》の仕組みが無い"], [/手の手札にあるマジックカード1枚を破棄し/, "《転醒》の仕組みが無い"]],
  "BS55-064": [[/るこのカードは、カード名に「WBS」を含/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS55-065": [[/起幻」を持つ相手のネクサスがあるなら、手/, "コストを書き換える仕組みが無い"], [/手のネクサス1つを破壊し、ターンに1回、/, "この文を自動で処理する部品が無い"]],
  "BS55-066": [[/るこのカードは、カード名に「WBS」を含/, "創界神に関わるこの効果の読み取りが無い"], [/ドをコストを支払わずに召喚する。その後、/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS55-068": [[/ン中、相手は効果でアタックステップを終了/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS55-070": [[/ラッシュにある、カード名に「黄泉」\/「神/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS55-071": [[/札すべてを破棄する。この効果で系統：「樹/, "この出来事の読み取りが無い"]],
  "BS55-072": [[/の相手のスピリット\/アルティメット1体を/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS55-075": [[/ッキの下から1枚ドローする。さらに、自分/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS55-076": [[/ピリット\/アルティメット1体を指定する。/, "この文を自動で処理する部品が無い"]],
  "BS55-RV001": [[/リットが相手の効果で消滅\/破壊された時、/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/リットと、自分の赤の創界石ネクサスすべて/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS55-RV002": [[/の創界石ネクサスがあるなら、このスピリッ/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS55-RV003": [[/の創界石ネクサスがあるなら、このスピリッ/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS55-RV004": [[/リットの色とシンボルは緑\/黄\/青としても/, "フィールドに残る置き換えの仕組みが無い"]],
  "BS55-RV005": [[/ウントが増えたとき1以上なら、このターン/, "この文を自動で処理する部品が無い"]],
  "BS55-RV006": [[/るこのカードは、お互いの転醒前スピリット/, "《転醒》の仕組みが無い"]],
  "BS55-TCP01": [[/イフが減ったか、このスピリットが相手によ/, "《転醒》の仕組みが無い"], [/（召喚\/煌臨での神託はターンに1回）/, "創界神に関わるこの効果の読み取りが無い"], [/のスタートステップまで、系統：「起幻」\//, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS55-TCP02": [[/イフが減ったか、このスピリットが相手によ/, "《転醒》の仕組みが無い"], [/（召喚\/煌臨での神託はターンに1回）/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS55-TCP03": [[/効果と『配置時』効果は発揮されない/, "この文を自動で処理する部品が無い"], [/イフが減ったか、このスピリットが相手によ/, "《転醒》の仕組みが無い"], [/（召喚\/煌臨での神託はターンに1回）/, "創界神に関わるこの効果の読み取りが無い"], [/ーした後、手札1枚以上を好きなだけ破棄す/, "《転醒》の仕組みが無い"], [/起幻」\/「造兵」を持つ自分のスピリットが/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS55-TCP04": [[/リットをBP\+10000する。さらに、バ/, "この出来事の読み取りが無い"]],
  "BS55-TCP05": [[/1回、疲労状態の相手のスピリット\/アルテ/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BS55-TCP06": [[/界神ネクサスが1つだけになるように破壊で/, "《転醒》の仕組みが無い"]],
  "BS55-TCP07": [[/このバトル中、自分のライフは減らない/, "ライフの減り方を変える仕組みが無い"]],
  "BS55-TCP08": [[/ン中、相手のスピリット\/アルティメット2/, "この文を自動で処理する部品が無い"], [/ラッシュの、カード名：「ギフト・オブ・ザ/, "《転醒》の仕組みが無い"], [/リットはブロックされない。さらに、自分の/, "この文を自動で処理する部品が無い"]],
  "BS55-TCP09": [[/ッキを上から、このスピリットのLv1につ/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS55-TCP10": [[/ン中、相手のスピリット\/ネクサス1つの効/, "この文を自動で処理する部品が無い"], [/イフが減ったか、このスピリットが相手によ/, "《転醒》の仕組みが無い"], [/らコア1個を自分のフィールド\/リザーブ\//, "《転醒》の仕組みが無い"], [/果で自分のライフが減るとき、このネクサス/, "ライフの減り方を変える仕組みが無い"]],
  "BS55-TX01": [[/ステップなら、相手のデッキの上から10枚/, "《転醒》の仕組みが無い"], [/ウント5以上なら、このスピリットの「相手/, "この文を自動で処理する部品が無い"]],
  "BS55-TX02": [[/リットが、効果でスピリットを召喚したか、/, "《転醒》の仕組みが無い"], [/札にある系統：「霊獣」\/「樹魔」を持つス/, "この文を自動で処理する部品が無い"], [/ィールドのコア2個につき、⟦両⟧相手のス/, "《転醒》の仕組みが無い"], [/リットは、相手によってフィールドを離れる/, "この文を自動で処理する部品が無い"]],
  "BS55-TX03": [[/イフが減ったか、相手がマジックカード\/【/, "【アクセル】を変える・使う効果の仕組みが無い"], [/トの高い相手のスピリット1体を破壊し、破/, "この出来事の読み取りが無い"], [/ラッシュにある系統：「時冠」を持つ青のス/, "《転醒》の仕組みが無い"]],
  "BS55-TX04": [[/サスのコアが4個以上になった時、このネク/, "《転醒》の仕組みが無い"], [/以下のネクサス\/創界神ネクサスすべてのシ/, "創界神に関わるこの効果の読み取りが無い"], [/起幻」を持つ自分のスピリット1体を回復し/, "《転醒》の仕組みが無い"]],
  "BS55-X01": [[/000以下の相手のスピリット3体と、相手/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS55-X02": [[/ドをコストを支払わずに召喚する。その後、/, "創界神に関わるこの効果の読み取りが無い"], [/リットは相手の効果を受けない。このスピリ/, "この絞りの耐性の仕組みが無い"]],
  "BS55-X03": [[/1回、相手のフィールドのコア2個をトラッ/, "この文を自動で処理する部品が無い"], [/ウント5以下なら、カード名に「竜騎士」を/, "《転醒》の仕組みが無い"]],
  "BS55-X04": [[/らコア1個ずつを自分の緑の創界石ネクサス/, "この文を自動で処理する部品が無い"], [/ピリット\/アルティメット1体を重疲労でき/, "この出来事の読み取りが無い"]],
  "BS55-X05": [[/-4する（自分のカウントエリアのコア4個/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS55-X06": [[/ピリット\/バースト1つをデッキの下に戻す/, "バーストに関わるこの効果の読み取りが無い"], [/相手のスピリット1体をデッキの下に戻さな/, "この文を自動で処理する部品が無い"]],
  "BS55-X07": [[/ン中、相手のスピリット\/アルティメット1/, "この文を自動で処理する部品が無い"], [/起幻」を持つ自分の黄のスピリットすべては/, "置き換え（かわりに）の仕組みが無い"]],
  "BS55-X09": [[/サスの本来のシンボル2つは緑1つと紫1つ/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/ラッシュにあるカード名に「黄泉」\/「神産/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS55-XX01": [[/このカードは一切の効果を受けない/, "この絞りの耐性の仕組みが無い"], [/リットは合体できず、このスピリット以外の/, "この絞りの耐性の仕組みが無い"]],
  "BS55-XX02": [[/ードをセットしているなら、お互いのバース/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS55-XX03": [[/「バーストは発動できない\/バースト効果を/, "バーストに関わるこの効果の読み取りが無い"]],
  // 7期 BS56（2026-12-21 v5.91）：仕組みを先に作ったあとの残り（ミラージュなど）
  "BS56-001": [[/の効果で相手のスピリット\/アルティメット/, "ミラージュに関わるこの効果の読み取りが無い"]],
  "BS56-003": [[/るこのカードは、自分の赤の創界石ネクサス/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"], [/\/【大追撃】を持つ自分のスピリットがアタ/, "創界神に関わるこの効果の読み取りが無い"], [/のこのスピリットは、重疲労させることでア/, "この文を自動で処理する部品が無い"]],
  "BS56-004": [[/ーする。その後、自分の赤\/白のミラージュ/, "ミラージュに関わるこの効果の読み取りが無い"]],
  "BS56-006": [[/果で破壊されたなら、このスピリットは自分/, "この文を自動で処理する部品が無い"], [/醒スピリット1体につき、BP10000以/, "《転醒》の仕組みが無い"]],
  "BS56-007": [[/00以下の相手のスピリット\/アルティメッ/, "ミラージュに関わるこの効果の読み取りが無い"], [/ラッシュのソウルコア以外のコア5個までを/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BS56-008": [[/の高い相手のスピリット1体と最もBPの高/, "この出来事の読み取りが無い"]],
  "BS56-009": [[/「装甲」を含む効果を持つ相手のスピリット/, "この文を自動で処理する部品が無い"], [/ラージュ1つを破棄することで▷このバトル/, "ミラージュに関わるこの効果の読み取りが無い"]],
  "BS56-010": [[/\[フラッシュ\]『お互いのアタックステップ』/, "この見出しの書き方が読めない"], [/るこのカードは、自分の赤\/白のミラージュ/, "ミラージュに関わるこの効果の読み取りが無い"], [/機竜」を持つ自分のスピリットがアタックし/, "この文を自動で処理する部品が無い"]],
  "BS56-012": [[/札1枚を破棄することで▷1枚ドローする。/, "ミラージュに関わるこの効果の読み取りが無い"]],
  "BS56-013": [[/リットが相手の効果でフィールドを離れると/, "この文を自動で処理する部品が無い"], [/リット以外のカード名に「黄泉」\/「神産」/, "この文を自動で処理する部品が無い"]],
  "BS56-014": [[/ピリット\/アルティメットのコア1個をリザ/, "この文を自動で処理する部品が無い"]],
  "BS56-016": [[/果で破壊されたなら、このスピリットは自分/, "この文を自動で処理する部品が無い"], [/1色の転醒スピリットがいるなら、ドローの/, "《転醒》の仕組みが無い"]],
  "BS56-017": [[/以下の相手のスピリット1体を破壊でき、破/, "《転醒》の仕組みが無い"], [/に「バル・マスケ」を含む自分のスピリット/, "ソウルコアの扱いのこの読み取りが無い"]],
  "BS56-018": [[/ピリットのコア1個をリザーブに置き、消滅/, "この出来事の読み取りが無い"]],
  "BS56-021": [[/ラッシュにあるカード名に「黄泉」\/「神産/, "この出来事の読み取りが無い"], [/ラッシュにあるカード名に「黄泉」\/「神産/, "この文を自動で処理する部品が無い"]],
  "BS56-022": [[/紫\/青のスピリットの効果でドローできない/, "この文を自動で処理する部品が無い"]],
  "BS56-023": [[/1回、カード名に「黄泉」を含むコスト4以/, "この出来事の読み取りが無い"], [/1回、カード名に「神産」を含むコスト4以/, "この出来事の読み取りが無い"]],
  "BS56-024": [[/ステップなら、系統：「占征」\/「刃虫」を/, "この文を自動で処理する部品が無い"]],
  "BS56-025": [[/黄\/青のスピリット\/ブレイヴの効果でドロ/, "この文を自動で処理する部品が無い"], [/起幻」を持たない相手の創界神ネクサスすべ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS56-026": [[/らコア1個をこのスピリットに置く。さらに/, "この文を自動で処理する部品が無い"], [/刃虫」を持つ自分のスピリットすべては、相/, "この出来事の読み取りが無い"]],
  "BS56-027": [[/バースト効果を発揮できない。さらに、ター/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS56-028": [[/札にあるミラージュ効果を持つ緑\/黄のカー/, "ミラージュに関わるこの効果の読み取りが無い"]],
  "BS56-029": [[/ラージュをセットしているなら、手札にある/, "ミラージュに関わるこの効果の読み取りが無い"], [/相手のスピリット\/アルティメット\/創界神/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS56-030": [[/ているこのカードは、相手のスピリット\/ア/, "バーストに関わるこの効果の読み取りが無い"], [/札にあるカード名に「黄泉」\/「神産」を含/, "バーストに関わるこの効果の読み取りが無い"]],
  "BS56-031": [[/アタックステップで、ボイドからコアがこの/, "《転醒》の仕組みが無い"], [/に「ボタニ」を含む自分のスピリットがアタ/, "この出来事の読み取りが無い"]],
  "BS56-032": [[/ピリット\/アルティメット2体を疲労させる/, "ミラージュに関わるこの効果の読み取りが無い"]],
  "BS56-034": [[/のメインステップまで、このスピリットは合/, "フィールドに残る置き換えの仕組みが無い"], [/ウントが増えたとき3以上なら、自分の手札/, "この文を自動で処理する部品が無い"]],
  "BS56-035": [[/ピリット1体を手札に戻す。さらに、自分の/, "ミラージュに関わるこの効果の読み取りが無い"]],
  "BS56-036": [[/るこのカードは、自分の白の創界石ネクサス/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"], [/ピリットが手札\/デッキに戻った時、このス/, "《転醒》の仕組みが無い"]],
  "BS56-037": [[/果で破壊されたなら、このスピリットは自分/, "この文を自動で処理する部品が無い"], [/以上の自分の転醒スピリットがいるなら、ボ/, "《転醒》の仕組みが無い"]],
  "BS56-038": [[/\[フラッシュ\]『相手のアタックステップ』/, "この見出しの書き方が読めない"], [/るこのカードは、相手のスピリット\/アルテ/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"], [/リットがブロックした時、このスピリットを/, "《転醒》の仕組みが無い"], [/ピリット\/アルティメット1体をデッキの下/, "《転醒》の仕組みが無い"]],
  "BS56-039": [[/ッキの上から2枚をオープンできる。その中/, "ミラージュに関わるこの効果の読み取りが無い"], [/リットは、相手の効果でフィールドを離れる/, "フィールドに残る置き換えの仕組みが無い"]],
  "BS56-041": [[/ピリット\/アルティメット\/ネクサス1つを/, "バーストに関わるこの効果の読み取りが無い"], [/ッキの上から5枚をオープンできる。その中/, "この文を自動で処理する部品が無い"]],
  "BS56-043": [[/るこのカードは、自分のメインステップに、/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"], [/1色の創界石ネクサスすべてに黄シンボル1/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS56-044": [[/ジックカードのミラージュをセットした時、/, "ミラージュに関わるこの効果の読み取りが無い"]],
  "BS56-045": [[/起幻」を持つ自分の黄のスピリットすべての/, "この文を自動で処理する部品が無い"], [/起幻」を持つ自分のスピリットの効果で自分/, "《転醒》の仕組みが無い"]],
  "BS56-046": [[/ン中、相手のスピリット1体をBP-（この/, "この文を自動で処理する部品が無い"], [/ている自分のカード1枚につき、このスピリ/, "この文を自動で処理する部品が無い"]],
  "BS56-047": [[/ン中、相手のスピリット\/アルティメット1/, "ミラージュに関わるこの効果の読み取りが無い"], [/ピリット\/アルティメットをBP0にして破/, "《転醒》の仕組みが無い"], [/ン中、相手のスピリット\/アルティメット1/, "《転醒》の仕組みが無い"]],
  "BS56-048": [[/相手のスピリットすべてのコア1個ずつをリ/, "この文を自動で処理する部品が無い"]],
  "BS56-049": [[/ッキを上から4枚まで破棄できる。そうした/, "この出来事の読み取りが無い"], [/1回、自分がマジックカードを使用した時、/, "この出来事の読み取りが無い"]],
  "BS56-050": [[/シュ\]（この効果は、フィールドにいるなら/, "ミラージュに関わるこの効果の読み取りが無い"]],
  "BS56-051": [[/ン中、相手のスピリットすべてをBP-12/, "ミラージュに関わるこの効果の読み取りが無い"], [/リットを手札に戻すことで▷ただちにバトル/, "この文を自動で処理する部品が無い"]],
  "BS56-052": [[/占征」を持つ自分の紫\/青のスピリットがア/, "ミラージュに関わるこの効果の読み取りが無い"]],
  "BS56-053": [[/ュにあるこのカードは、系統：「占征」を持/, "この出来事の読み取りが無い"], [/本来のコストが3以下の創界神ネクサスすべ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS56-054": [[/している『召喚\/転醒時』効果を持つコスト/, "《転醒》の仕組みが無い"]],
  "BS56-055": [[/リットは、相手の効果でフィールドを離れる/, "フィールドに残る置き換えの仕組みが無い"], [/トラッシュにあるカードすべては、系統：「/, "この文を自動で処理する部品が無い"]],
  "BS56-056": [[/1回、自分の手札にある系統：「時冠」を持/, "この出来事の読み取りが無い"]],
  "BS56-058": [[/占征」を持つ紫\/青のスピリットがアタック/, "この文を自動で処理する部品が無い"]],
  "BS56-059": [[/ーした後、手札1枚を破棄する。さらに、自/, "ミラージュに関わるこの効果の読み取りが無い"]],
  "BS56-060": [[/以下の相手のスピリット\/アルティメット1/, "バーストに関わるこの効果の読み取りが無い"], [/のコストを無視して、コスト5\/6\/7の相/, "この出来事の読み取りが無い"]],
  "BS56-061": [[/ン中、系統：「獣頭」を持つ自分のスピリッ/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/ル中、相手は、相手のスピリットのコア2個/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS56-063": [[/機竜」を持つ自分のスピリットの「BP破壊/, "この文を自動で処理する部品が無い"], [/機竜」を持つコスト3以上の自分のスピリッ/, "《転醒》の仕組みが無い"], [/ピリット\/リザーブのコアを、このスピリッ/, "《転醒》の仕組みが無い"]],
  "BS56-064": [[/\[フラッシュ\]『自分のターン』/, "この文を自動で処理する部品が無い"], [/札の系統：「機竜」を持つコスト4以上のカ/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS56-065": [[/に「ガイ・アスラ」を含む自分のスピリット/, "コストを書き換える仕組みが無い"], [/ード名：「幻羅星龍ガイ・アスラX」が転醒/, "《転醒》の仕組みが無い"]],
  "BS56-067": [[/ピリット\/アルティメットが疲労したか、こ/, "《転醒》の仕組みが無い"]],
  "BS56-068": [[/占征」\/「刃虫」を持つコスト4\/6\/8の/, "この出来事の読み取りが無い"], [/って自分のライフが減った時、1枚ドローす/, "創界神に関わるこの効果の読み取りが無い"]],
  "BS56-069": [[/1色のスピリットがコストを支払って召喚さ/, "この出来事の読み取りが無い"], [/コスト3以下のカードを召喚\/配置するとき/, "シンボルを変える・数えるこの効果の仕組みが無い"]],
  "BS56-070": [[/1色のマジックカードを使用するとき、その/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/お互い、ネクサスカードを配置できない/, "この文を自動で処理する部品が無い"]],
  "BS56-071": [[/占征」を持つ自分の紫\/青のスピリットがア/, "アタック・ブロックの代償の仕組みが無い"], [/手札\/手元にあるマジックカード\/【アクセ/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS56-072": [[/本来のコストが3以下の創界神ネクサスすべ/, "創界神に関わるこの効果の読み取りが無い"], [/手のライフが減ったか、このネクサスが相手/, "《転醒》の仕組みが無い"], [/ン中、系統：「占征」を持つ自分の紫\/青の/, "《転醒》の仕組みが無い"]],
  "BS56-073": [[/000以下の相手のスピリット\/アルティメ/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS56-077": [[/ン中、相手のスピリット\/アルティメット1/, "この文を自動で処理する部品が無い"]],
  "BS56-078": [[/計6まで相手のスピリット\/アルティメット/, "この出来事の読み取りが無い"]],
  "BS56-RV002": [[/ピリット\/アルティメット1体のコアを、1/, "この文を自動で処理する部品が無い"]],
  "BS56-RV003": [[/札すべて（最低1枚以上）を破棄することで/, "ミラージュに関わるこの効果の読み取りが無い"]],
  "BS56-RV004": [[/クサス1つをデッキの上に戻す。または、自/, "この文を自動で処理する部品が無い"]],
  "BS56-RV005": [[/ーする。その後、自分のデッキの上から4枚/, "ミラージュに関わるこの効果の読み取りが無い"]],
  "BS56-TCP01": [[/リットが破壊した相手のスピリットの効果を/, "合体に関わるこの効果の読み取りが無い"], [/リットが相手によってフィールドを離れると/, "この文を自動で処理する部品が無い"], [/相手のライフのコア1個をリザーブに置かな/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS56-TCP02": [[/シュ\]『お互いのアタックステップ』手札の/, "合体に関わるこの効果の読み取りが無い"], [/リットが相手によってフィールドを離れると/, "この文を自動で処理する部品が無い"], [/しているスピリット\/アルティメットを消滅/, "この出来事の読み取りが無い"]],
  "BS56-TCP03": [[/相手のフィールドにあるシンボルと同じ色を/, "【アクセル】を変える・使う効果の仕組みが無い"], [/リットが相手によってフィールドを離れると/, "この文を自動で処理する部品が無い"], [/相手のフィールドにあるシンボルと同じ色を/, "【アクセル】を変える・使う効果の仕組みが無い"]],
  "BS56-TX01": [[/リットがアタックした時、自分のトラッシュ/, "《転醒》の仕組みが無い"], [/このスピリットのコアは、取り除けない/, "この文を自動で処理する部品が無い"], [/ピリットのコアを、このスピリットに好きな/, "この出来事の読み取りが無い"], [/相手によって破壊された時、裏返して召喚できる/, "この出来事の読み取りが無い"], [/このスピリットのコアは、取り除けない/, "この文を自動で処理する部品が無い"], [/ウントエリア\/スピリットのコアを、このス/, "この出来事の読み取りが無い"]],
  "BS56-TX02": [[/に「竜騎士」\/「龍騎皇」を含むコスト5以/, "《転醒》の仕組みが無い"], [/に「竜騎士」\/「龍騎皇」を含む自分のスピ/, "アタック・ブロックの代償の仕組みが無い"], [/ン中、カード名に「竜騎士」\/「闇騎士」\//, "この文を自動で処理する部品が無い"]],
  "BS56-TX03": [[/ウント2以上なら、相手のスピリットのコア/, "この文を自動で処理する部品が無い"], [/了時、ターンに1回、このスピリットは回復/, "シンボルを変える・数えるこの効果の仕組みが無い"], [/に「竜騎士」\/「龍騎皇」を含む自分のスピ/, "この文を自動で処理する部品が無い"]],
  "BS56-X01": [[/15000まで相手のスピリット\/アルティ/, "この文を自動で処理する部品が無い"], [/ラージュ1つを破棄することで▷自分の手札/, "ミラージュに関わるこの効果の読み取りが無い"]],
  "BS56-X02": [[/手のスピリット1体を指定する。それのコア/, "コストを書き換える仕組みが無い"]],
  "BS56-X03": [[/るこのカードは、相手によって自分のライフ/, "手札・トラッシュ・デッキから誘発する召喚の仕組みが無い"], [/ピリット\/アルティメット2体を重疲労させ/, "この文を自動で処理する部品が無い"]],
  "BS56-X04": [[/ピリット\/アルティメット2体を疲労させ、/, "ミラージュに関わるこの効果の読み取りが無い"]],
  "BS56-X05": [[/ッキの上から1枚を裏向きで、このスピリッ/, "この出来事の読み取りが無い"], [/って自分のライフが減るとき、このスピリッ/, "この文を自動で処理する部品が無い"], [/占征」を持つ自分の赤\/白のスピリットすべ/, "この絞りの耐性の仕組みが無い"]],
  "BS56-X06": [[/-4できる（自分のカウントエリアのコア4/, "この出来事の読み取りが無い"]],
  "BS56-X07": [[/ッキを上から3枚破棄できる。そうした時、/, "ミラージュに関わるこの効果の読み取りが無い"], [/占征」を持つ自分のスピリットすべては、L/, "この文を自動で処理する部品が無い"]],
  "BS56-X08": [[/\/青のミラージュは、『配置時』効果以外の/, "ミラージュに関わるこの効果の読み取りが無い"], [/占征」を持つ自分の紫\/青のスピリットのバ/, "この文を自動で処理する部品が無い"]],
  "BS56-X09": [[/ているこのカードは、自分の紫\/青のミラー/, "ミラージュに関わるこの効果の読み取りが無い"]],
  "BS56-XX01": [[/のミラージュをセットしているなら、手札に/, "ミラージュに関わるこの効果の読み取りが無い"], [/リットは合体できない。さらに、系統：「来/, "この絞りの耐性の仕組みが無い"]],
  "BS56-XX02": [[/ードをセットしているなら、ボイドからコア/, "ミラージュに関わるこの効果の読み取りが無い"], [/リットのコアは相手の効果で3個より少なく/, "この文を自動で処理する部品が無い"]],
};

function manual7(no, abs) {
  for (const a of abs) {
    if (abReady(a)) continue;
    const hit = (MANUAL7[no] || []).find(([re]) => re.test(a.line || "") || re.test(a.text || ""));
    if (!hit) continue;
    const why = hit[1];
    if (a.kind === "other") a.kind = "static";
    a.manual = why;
    if (a.steps && a.steps.some(t => t.op === "note")) a.steps = a.steps.map(t => t.op === "note" ? Object.assign({}, t, {manual: true, why}) : t);
    else if (a.kind !== "static") a.steps = [{op: "note", text: (a.text || a.line || "").replace(/。$/, ""), manual: true, why}];
    else if (!a.steps) a.steps = [];
    if (!abReady(a) && a.kind !== "static") a.steps = [{op: "note", text: (a.text || a.line || "").replace(/。$/, ""), manual: true, why}];  // 読めない条件（ask）が残るときは、文ごと手動に
  }
}
// @@ERA7-END

// ===== 5期 実装A（BS19〜BS21。2026-12-14）：担当Aの言い回しの規則。ほかの担当の規則と混ざらないよう、ここにまとめる
// @@SENTA-BEGIN
function parseCondA(c) {
  let m;
  if ((m = c.match(/^このスピリットが([赤紫緑白黄青])(?:の)?シンボルを持つ$/))) return {t: "self_sym", c: m[1]};  // 部品 self_sym（BS21-062）
  if ((m = c.match(/^このスピリットが(.*?)ブレイヴと合体している(?:間)?$/))) { const f = parseDesc(m[1]); return f && {t: "self_brave_f", f}; }  // 部品 self_brave_f（BS19-040）
  return null;
}
function parseEventA(c) {
  let m;
  if ((m = c.match(/^(.*?)自分の(.*?)スピリットが(.*?)相手のスピリットを破壊した$/)) && (m[1] || m[2]) && !/効果で/.test(m[3])) { const kf = parseDesc(m[1] + m[2]), f = m[3] ? parseDesc(m[3]) : {}; return kf && f && {ev: "destroyed_any", subj: "opsp", f, killerF: kf}; }  // 部品 ev killerF：〜を持つ自分のスピリットが相手のスピリットを破壊した（BS19-079）
  if ((m = c.match(/^(.*?)自分の(.*?)スピリットがBPを比べ相手のスピリットだけに破壊された$/))) { const f = parseDesc(m[1] + m[2]); return f && {ev: "destroyed_any", subj: "mine", f, how: "BP比べで", sole: true}; }  // 部品 ev sole（BS19-091）
  if ((m = c.match(/^自分の(スピリット|マジック|ネクサス)?の?効果(?:で|によって)、?相手のスピリットのコアが0個になった$/))) return {ev: "vanished", subj: "op", byMe: true, srcKinds: m[1] ? [{スピリット: "spirit", マジック: "magic", ネクサス: "nexus"}[m[1]]] : null};  // 相手のスピリットのコアが0個になった＝消滅（BS20-017・BS21-068）
  if ((m = c.match(/^自分の(スピリット|マジック)の効果で、?相手のスピリットを疲労させた$/))) return {ev: "tapped", subj: "opsp2", byMe: true, srcKind: m[1] === "スピリット" ? "spirit" : "magic"};  // BS20-069
  if ((m = c.match(/^相手の(.*?)(アルティメット|スピリット)が自分の効果で消滅した$/))) { const f = parseDesc(m[1] + (m[2] === "アルティメット" ? "⟦極⟧" : "")); return f && {ev: "vanished", subj: "op", byMe: true, f}; }  // 6期 BS26-054
  if ((m = c.match(/^自分のマジックの効果で相手のスピリットが疲労した$/))) return {ev: "tapped", subj: "opsp2", byMe: true, srcKind: "magic"};  // BS21-025
  if (/^このスピリットの効果で相手のデッキを破棄した$/.test(c)) return {ev: "milled", subj: "opp", srcSelf: true};  // BS21-058
  if (/^このネクサスが相手によって破壊された$/.test(c)) return {ev: "destroyed_any", subj: "myNexus", byOpFx: true, selfOnly: true};  // BS21-067
  if (/^自分の合体しているスピリットのブレイヴだけが破壊された$/.test(c)) return {ev: "brave_destroyed", subj: "mine"};  // 部品 ev brave_destroyed（BS19-093）
  return null;
}
const SEL1A = (who, type = "spirit", f = {}) => ({op: "sel", who, type, n: 1, upto: false, chooser: "me", f});
const DESTROY_SEL = {op: "act", what: "destroy", tgt: "sel"};
function sentenceA(x) {
  let m;
  if ((m = x.match(/^このブレイヴがスピリット状態の間、(.+)$/))) return sentence(m[1]);  // ブレイヴ自身の（《合体時》でない）効果は、スピリット状態のときだけ働く（BS21-059・064・065）
  if ((m = x.match(/^(このスピリットが[^、]*?ブレイヴと合体している)間、(.+)$/))) { const c = parseCond(m[1]), r = c && sentence(m[2]); return r && !r.some(t => t.op === "note") ? [{op: "if", c, skip: r.length}].concat(r) : null; }  // 〜している間、（常時の条件つき。staticActive が if を見る）
  if (/^このスピリットのブレイヴは破壊されない$/.test(x)) return [{op: "flag", tgt: "self", k: "braveNoDestroy", dur: "static"}];  // 部品 braveNoDestroy
  if ((m = x.match(/^自分の(.*?)マジックカード(\d+)枚を、?フラッシュタイミングでコストを支払わずに使用(する|できる)$/))) { const f = parseDesc(m[1]); return f && [{op: "may", what: `手札の${m[1]}マジックカード${m[2]}枚のフラッシュ効果をコストを支払わずに使う`}, {op: "hsel", f, type: "magic", n: +m[2], upto: true}, {op: "usemagic", timing: "flash"}]; }
  // 【呪撃】『アタック時』：ブロックされたら、バトル解決時にブロックしていたスピリットをバトル終了時に破壊する／『ブロック時』：アタックしていたスピリット（5期 BS19-069・BS21-011・BS21-X02・BS21-068）
  if (/^バトル解決時にブロックしていた相手のスピリット1体を、?バトル終了時に破壊する$/.test(x)) return [{op: "delay", ev: "blocked", tgt: "self", dur: "battle", byF: {}, steps: [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {blockingSelf: true}}, {op: "delay", ev: "battle_end", tgt: "sel", dur: "battle", steps: [DESTROY_SEL]}]}];
  if (/^バトル解決時にアタックしていた相手のスピリット1体を、?バトル終了時に破壊する$/.test(x)) return [{op: "sel", who: "op", type: "spirit", n: 1, upto: false, chooser: "me", f: {battle: "アタック"}}, {op: "delay", ev: "battle_end", tgt: "sel", dur: "battle", steps: [DESTROY_SEL]}];
  if ((m = x.match(/^相手の手札にある(.*?)マジックカードすべての軽減シンボルすべてを無いものとして扱う$/))) { const f = parseDesc(m[1]); return f && [{op: "turnRule", r: {k: "noRed", who: "op", type: "magic", f}, text: x}]; }  // このターン中：コストの軽減ができない
  if ((m = x.match(/^このターン中、指定された相手のスピリットのアタック(\/効果)?によって、自分のライフは減らない$/))) return [{op: "lifeguard", tgt: "sel", max: 0, fx: !!m[1], dur: "turn"}];  // 部品 lifeguard の fx
  if (/^バトル解決時、BPを比べずにバトルを終了させる$/.test(x)) return [{op: "battleRule", k: "noCompare", text: "バトル解決時、BPを比べずにバトルを終了する"}];  // 部品 battleRule noCompare
  if ((m = x.match(/^このターン中、この効果で回復した、?(.*?)スピリットはアタックできない$/))) { const f = parseDesc(m[1]); return f && [{op: "mark", tgt: "sel", k: "fxUntap"}, {op: "turnRule", r: {k: "noAttack", tgt: "all", who: "me", f: Object.assign({marked: "fxUntap"}, f)}, text: x}]; }
  if ((m = x.match(/^ボイドからコア(\d+)個を自分のリザーブか、自分のスピリットに置く$/))) return [{op: "choice", q: "どこにコアを置く？", a: "自分のリザーブ", b: "自分のスピリット", skipA: 2}, {op: "addcore", from: "void", n: +m[1], to: "reserve"}, {op: "jump", n: 2}, SEL1A("me"), {op: "addcore", from: "void", n: +m[1], to: "sel"}];
  if (/^バトル終了時、このスピリットは手札に戻ることができる$/.test(x)) return [{op: "delay", ev: "battle_end", tgt: "self", dur: "battle", steps: [{op: "may", what: "このスピリットを手札に戻す"}, {op: "act", what: "bounce", tgt: "self"}]}];
  if ((m = x.match(/^その中の(.*?)(スピリット|マジック|ネクサス)カード1枚につき、(.+)$/))) { const f = parseDesc(m[1]), r = f && sentence(m[3]); return r && !r.some(t => t.op === "note") ? [{op: "count", what: "openF", f, type: {スピリット: "spirit", マジック: "magic", ネクサス: "nexus"}[m[2]], per: 1}].concat(r.map(t => t.op === "sel" ? Object.assign({nMult: true}, t) : Object.assign({mult: true}, t))) : null; }  // オープンしたカードの枚数につき（BS20-036）
  if (/^オープンしたカードは破棄する$/.test(x)) return [{op: "rest", to: "trash"}];
  if ((m = x.match(/^このターン中、(.*?)自分のスピリットすべての色を無いものとして扱う$/))) { const f = parseDesc(m[1]); return f && [{op: "turnRule", r: {k: "colorNone", tgt: "all", who: "me", f}, text: x}]; }  // BS20-075
  if (/^このターン中、それはBPを比べ相手のスピリットだけを破壊したとき回復する$/.test(x)) return [{op: "delay", ev: "bp_win", tgt: "sel", dur: "turn", steps: [{op: "act", what: "untap", tgt: "sel"}]}];  // BS20-078
  if (/^(?:その後、)?このターン中、この効果で回復した自分のスピリットすべては、相手のスピリットの効果を受けない$/.test(x)) return [{op: "mark", tgt: "sel", k: "fxUntap2"}, {op: "turnRule", r: {k: "armor", tgt: "all", who: "me", f: {marked: "fxUntap2"}, v: "赤紫緑白黄青", kinds: ["spirit"]}, text: x}];  // BS20-080
  if ((m = x.match(/^このターン中、相手の(⟦両⟧)?スピリット1体のシンボルを0にする$/))) return [SEL1A("op", "spirit", m[1] ? {spu: true} : {}), {op: "flag", tgt: "sel", k: "symSet", v: [], dur: "turn"}];  // BS20-081
  if ((m = x.match(/^そのスピリットがBP比べで相手のスピリットだけを破壊した時、(.+)$/))) { const r = sentence(m[1]); return r && !r.some(t => t.op === "note") ? [{op: "delay", ev: "bp_win", tgt: "sel", dur: "battle", steps: r}] : null; }  // BS20-084
  if ((m = x.match(/^BPを比べ相手のスピリットだけを破壊した(?:とき|時)、(.+)$/))) { const r = sentence(m[1]); return r && !r.some(t => t.op === "note") ? [{op: "delay", ev: "bp_win", tgt: "self", dur: "battle", steps: r}] : null; }  // BS20-X06・BS21-003・009
  if (/^破壊された自分のスピリットのコアすべては、自分のリザーブではなく、このスピリットに置かれる$/.test(x)) return [{op: "flag", tgt: "self", k: "deadCoreHost", f: {}, dur: "static"}];  // BS20-X01
  if (/^BP合計まで相手のスピリットを、?好きなだけ手札に戻す$/.test(x)) return [{op: "sel", who: "op", type: "spirit", n: 99, upto: true, chooser: "me", sum: {k: "bp", max: "selfBp"}, f: {}}, {op: "act", what: "bounce", tgt: "sel"}];  // BS20-X04（BP合計＝このスピリットのBP）
  if (/^相手は、?相手のフィールドにあるシンボルと同じ色のバーストしか発動できない$/.test(x)) return [{op: "flag", tgt: "rule", who: "op", k: "burstFieldColor", dur: "static"}];  // BS20-X06
  if (/^(?:(?:このバトル中|そのバトルの間)、)?相手はマジックカードを使用できない$/.test(x)) return [{op: "battleRule", k: "handBanF", v: {type: "magic", f: {}}, text: "このバトル中、相手はマジックカードを使用できない"}];  // BS20-X06（『アタック時』）
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットすべてに系統[:：]「([^」]+)」を与える$/)) && m[1]) { const f = parseDesc(m[1] + m[2]); return f && [{op: "flag", tgt: "all", who: "me", k: "famAs", v: m[3], f, dur: "static"}]; }  // BS21-007
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットすべてに([赤紫緑白黄青])のシンボル(\d+)つを追加する$/))) { const f = parseDesc(m[1] + m[2]); return f && [{op: "flag", tgt: "all", who: "me", k: "sym", v: m[3].repeat(+m[4]), f, dur: "static"}]; }  // BS21-X01
  if ((m = x.match(/^(.*?)自分の(.*?)スピリットすべては、相手のスピリットの効果を受けない$/)) && m[1]) { const f = parseDesc(m[1] + m[2]); return f && [{op: "flag", tgt: "all", who: "me", k: "armor", v: "赤紫緑白黄青", kinds: ["spirit"], f, dur: "static"}]; }  // BS21-X04
  if (/^相手のスピリットすべてをLv1として扱う$/.test(x)) return [{op: "flag", tgt: "all", who: "op", k: "lvAsAll", v: 1, f: {}, dur: "static"}];  // BS21-X05
  if ((m = x.match(/^相手のブレイヴ\/ブレイヴカードすべての合体条件をコスト(\d+)以上にする$/))) return [{op: "flag", tgt: "rule", who: "op", k: "fuseCondSet", v: +m[1], dur: "static"}];  // BS21-X06
  if (/^相手は、?相手のフィールドにあるシンボルと同じ色のバーストしか発動できず、相手のフィールドにあるシンボルと同じ色のマジックカードしか使用できない$/.test(x)) return [{op: "flag", tgt: "rule", who: "op", k: "burstFieldColor", dur: "static"}, {op: "flag", tgt: "rule", who: "op", k: "magicFieldColor", dur: "static"}];  // BS21-X08
  if (/^相手のスピリットの【強化】は発揮されない$/.test(x)) return [{op: "flag", tgt: "rule", who: "op", k: "kyokaOff", dur: "static"}];  // BS21-053
  if (/^お互い、トラッシュのコアをフィールド\/リザーブに置くことができない$/.test(x)) return [{op: "flag", tgt: "rule", who: "both", k: "noTrashCoreOut", dur: "static"}];  // BS21-013
  if (/^このスピリットを手札に戻すことができる$/.test(x)) return [{op: "may", what: "このスピリットを手札に戻す"}, {op: "selfback"}];  // BS21-X02
  if (/^このバトル中、相手のスピリットすべては回復できない$/.test(x)) return [{op: "sel", who: "op", type: "spirit", all: true, chooser: "me", f: {}}, {op: "flag", tgt: "sel", k: "noUntapT", dur: "battle"}];  // BS21-048
  if (/^このターン中、自分のスピリット1体の色を無いものとして扱う$/.test(x)) return [SEL1A("me"), {op: "flag", tgt: "sel", k: "colorNone", dur: "turn"}];  // BS21-014
  if (/^この効果でコアが0個になったスピリット1体につき、(.+)$/.test(x)) { const r = sentence(RegExp.$1); return r && !r.some(t => t.op === "note") ? [{op: "count", what: "vanishedNow", per: 1}].concat(r.map(t => Object.assign({mult: true}, t))) : null; }  // BS21-014
  if ((m = x.match(/^この効果で破壊したネクサス1つにつき、(.+)$/))) { const r = sentence(m[1]); return r && !r.some(t => t.op === "note") ? [{op: "count", what: "selGone", per: 1}].concat(r.map(t => Object.assign({mult: true}, t))) : null; }  // BS21-074
  if ((m = x.match(/^自分のトラッシュにある(.*?)ネクサスカードすべてを手札に戻す$/))) { const f = parseDesc(m[1]); return f && [{op: "tsel", f, type: "nexus", n: 99, upto: true}, {op: "act", what: "bounce", tgt: "sel"}]; }  // BS21-066
  if ((m = x.match(/^相手のスピリット(\d+)体のコアを、それぞれ1個だけになるように相手のリザーブに置く$/))) return [{op: "sel", who: "op", type: "spirit", n: +m[1], upto: false, chooser: "me", f: {}}, {op: "rmcore", tgt: "sel", until: 1, to: "reserve"}];  // BS21-076
  if (/^このターン中、それは、?疲労状態でブロックできる$/.test(x)) return [{op: "flag", tgt: "sel", k: "blockTapped", dur: "turn"}];  // BS21-079
  if ((m = x.match(/^このターン中、相手は、?バースト条件が\[(.+?)\]のバーストを発動できない$/))) return [{op: "turnRule", r: {k: "noBurstCond", who: "op", v: m[1]}, text: x}];  // BS21-080
  if ((m = x.match(/^自分のトラッシュにある(.*?)スピリットカード(\d+)枚を召喚(?:する|できる)$/))) { const f = parseDesc(m[1]); return f && [{op: "tsel", f, type: "spirit", n: +m[2], upto: true}, {op: "summon", tgt: "sel", how: "召喚", free: false}]; }  // BS21-073（ただし『召喚時』は…は次の文）
  if ((m = x.match(/^このバトル中、アタックしている自分の(⟦両⟧)?スピリットは、その(?:⟦両⟧)?スピリットより低いLvの(⟦[両極]⟧)?相手の(?:⟦[両極]⟧)?スピリットからブロックされない$/))) { const f = m[2] === "⟦両⟧" ? {spu: true} : m[2] ? {ult: true} : {}; return [SEL1A("me", "spirit", Object.assign(m[1] ? {spu: true} : {}, {battle: "アタック"})), {op: "flag", tgt: "sel", k: "unblockBy", by: Object.assign({}, f, {lvLtAtk: true}), dur: "battle"}]; }  // 6期 BS29-079
  if ((m = x.match(/^このバトル中、アタックしている自分のスピリット1体は、(.+?)の相手のスピリットからブロックされない$/))) { const by = parseDesc(m[1] + "の"); return by && [SEL1A("me", "spirit", {battle: "アタック"}), {op: "flag", tgt: "sel", k: "unblockBy", by, dur: "battle"}]; }  // BS21-073
  if ((m = x.match(/^(.*?)自分のネクサスの数以下のコストの相手のスピリット1体を破壊する$/))) return [SEL1A("op", "spirit", {costLeMyNexus: true}), DESTROY_SEL];  // BS21-083
  if ((m = x.match(/^この効果で(.+?)スピリットを破壊した(?:時|とき)、(.+)$/))) { const f = parseDesc(m[1]), r = f && sentence(m[2]); return r && !r.some(t => t.op === "note") ? [{op: "ifdid"}, {op: "if", c: {t: "sel_f", f}, skip: r.length}].concat(r) : null; }  // この効果で〜（絞り）を破壊した時
  return null;
}
// @@SENTA-END
const faceReady = f => parseFace(f).every(abReady);
// ===== 6期 v5.35〜：残りの文（2026-12-15）。sentence0 と parseEvent の先頭近くから呼ぶ（SPLIT_ON のときだけ）
const BUNSHIN_RE = /^自分のデッキの上から(\d+)枚(まで)?を裏向きで自分のフィールドに置き、自分のリザーブのコア1個以上を置くことで▷ゲーム終了時まで、そのカード(?:すべて)?を“コスト0\/系統：「分身」\/①Lv1\/BP3000\/緑”の緑の分身スピリットにする$/;
function era6Sentence(x) {
  let m;
  if ((m = x.match(/^このスピリットは、?(.*?)相手の(⟦[両極]⟧)?スピリットからブロックされない$/))) { const by = parseDesc(m[1]); if (!by) return null; if (m[2] === "⟦極⟧") by.ult = true; else if (m[2] === "⟦両⟧") by.spu = true; return [{op: "flag", tgt: "self", k: "unblockBy", by, dur: "static"}]; }
  if ((m = x.match(/^(.*?)スピリットすべては回復できない$/)) && !/(?:相手|自分|お互い)の/.test(m[1])) { const f = parseDesc(m[1]); return f && [{op: "flag", tgt: "all", who: "both", k: "noRefresh", f, dur: "static"}, {op: "flag", tgt: "all", who: "both", k: "noUntapFx", f, dur: "static"}]; }
  if (/^相手の効果で自分のデッキは破棄されない$/.test(x)) return [{op: "flag", tgt: "rule", who: "me", k: "noMill", opOnly: true, dur: "static"}];
  if ((m = x.match(/^(相手|お互い)はコスト((?:\d+\/)*\d+)のマジック(?:カード)?を使用できない$/))) return [{op: "flag", tgt: "rule", who: m[1] === "相手" ? "op" : "both", k: "magicRule", v: {costIn: m[2].split("/").map(Number)}, dur: "static"}];
  if ((m = x.match(/^このスピリットに系統[:：]「([^」]+)」を与える$/))) return [{op: "flag", tgt: "self", k: "famAs", v: m[1], dur: "static"}];
  if ((m = x.match(/^スピリットと(相手|自分)の⟦両⟧スピリットすべてを指定する$/))) return sentence(m[1] + "の⟦両⟧スピリットすべてを指定する");  // 6期：「相手のスピリットとアルティメットすべてのコアN個ずつ」を分けたとき前の「相手の」が落ちる
  if ((m = x.match(/^自分のトラッシュにある(.*?)((?:スピリット|ブレイヴ|マジック|ネクサス|アルティメット)カード(?:\/(?:スピリット|ブレイヴ|マジック|ネクサス|アルティメット)カード)+)(\d+)枚を手札に戻す$/))) {  // 部品 tsel types（6期）：「黄のスピリットカード/ブレイヴカードN枚」
    const f = m[1] ? parseDesc(m[1]) : {}; if (!f) return null; const K = {スピリット: "spirit", ブレイヴ: "brave", マジック: "magic", ネクサス: "nexus", アルティメット: "ultimate"};
    return [{op: "tsel", f, type: null, types: m[2].split("/").map(t => K[t.replace("カード", "")]), n: +m[3], upto: false}, {op: "act", what: "bounce", tgt: "sel"}]; }
  if ((m = x.match(/^(このターン中、|このバトル中、)?(.*?)自分の(.*?)(⟦極⟧|⟦両⟧)?(スピリット)?(すべて|\d+体)に、?([赤紫緑白黄青]+)のシンボル(\d+)つを追加する$/))) {  // 部品 sym（6期）：〜自分のスピリットすべて／N体にシンボルを追加
    if (!m[5] && !/\]$/.test(m[3])) return null;  // 「スピリット」と書かないのは [名前]すべて だけ
    const f = parseDesc(m[2] + m[3]); if (!f) return null; if (m[4] === "⟦極⟧") f.ult = true; else if (m[4] === "⟦両⟧") f.spu = true;
    const v = m[7].split("").map(c => c.repeat(+m[8])).join(""), dur = m[1] ? (m[1] === "このバトル中、" ? "battle" : "turn") : "static";
    return m[6] === "すべて" && !m[1] ? [{op: "flag", tgt: "all", who: "me", k: "sym", v, f, dur}] : [m[6] === "すべて" ? {op: "sel", who: "me", type: "spirit", all: true, f} : {op: "sel", who: "me", type: "spirit", n: +m[6].replace("体", ""), upto: false, chooser: "me", f}, {op: "flag", tgt: "sel", k: "sym", v, dur}]; }
  if ((m = x.match(/^(このターン中、)?(.*?)自分の(.*?)(⟦極⟧|⟦両⟧)?スピリット(すべて|\d+体)をコスト(\d+)として扱う$/))) { const f = parseDesc(m[2] + m[3]); if (!f) return null; if (m[4] === "⟦極⟧") f.ult = true; else if (m[4] === "⟦両⟧") f.spu = true;  // 部品 costAs
    return m[5] === "すべて" && !m[1] ? [{op: "flag", tgt: "all", who: "me", k: "costAs", v: +m[6], f, dur: "static"}] : [m[5] === "すべて" ? {op: "sel", who: "me", type: "spirit", all: true, f} : {op: "sel", who: "me", type: "spirit", n: +m[5].replace("体", ""), upto: false, chooser: "me", f}, {op: "flag", tgt: "sel", k: "costAs", v: +m[6], dur: m[1] ? "turn" : "static"}]; }
  if ((m = x.match(/^(.*?)自分の(.*?)(?:(⟦極⟧|⟦両⟧)?スピリット)が(バトル|アタック)している間、相手はバーストを発動できない$/))) { const f = parseDesc(m[1] + m[2]); if (!f) return null; if (m[3] === "⟦極⟧") f.ult = true; else if (m[3] === "⟦両⟧") f.spu = true; return [{op: "if", c: {t: "battling_f", f, atk: m[4] === "アタック"}, skip: 1}, {op: "flag", tgt: "rule", who: "op", k: "noBurst", dur: "static", text: "相手はバーストを発動できない"}]; }  // 部品 cond battling_f
  if ((m = x.match(/^相手のスピリットが(\d+)体もいない間、このスピリットはブロックされない$/))) return [{op: "if", c: {t: "count", who: "op", type: "spirit", f: {}, max: +m[1] - 1}, skip: 1}, {op: "flag", tgt: "self", k: "unblockable", dur: "static"}];
  if ((m = x.match(/^指定した(?:相手の)?(?:⟦[両極]⟧)?スピリットは(アタック|ブロック)できない$/))) return [{op: "flag", tgt: "sel", k: m[1] === "アタック" ? "noAttack" : "noBlock", dur: "turn"}];
  if ((m = x.match(/^このターン中、(.*?)自分の(.*?)(⟦極⟧|⟦両⟧)?スピリットすべてのLvを(\d)つ上のものとして扱う$/))) { const f = parseDesc(m[1] + m[2]); if (!f) return null; if (m[3] === "⟦極⟧") f.ult = true; else if (m[3] === "⟦両⟧") f.spu = true; return [{op: "sel", who: "me", type: "spirit", all: true, f}, {op: "flag", tgt: "sel", k: "lvAs", v: m[4] === "1" ? "up" : "up2", dur: "turn"}]; }
  if ((m = x.match(/^(このターン中|このバトル中)、(.*?)自分の(.*?)(⟦極⟧|⟦両⟧)?スピリットすべては、相手の((?:⟦[両極]⟧)?スピリット|マジック|ネクサス|ブレイヴ)((?:\/(?:(?:⟦[両極]⟧)?スピリット|マジック|ネクサス|ブレイヴ))*)の効果を受けない$/))) {  // 種類で弾く（全色）。対象がアルティメットなら f.ult
    const f = parseDesc(m[2] + m[3]); if (!f) return null; if (m[4] === "⟦極⟧") f.ult = true; else if (m[4] === "⟦両⟧") f.spu = true;
    const ks = [m[5]].concat(m[6].split("/").filter(Boolean)).flatMap(k => k === "⟦両⟧スピリット" ? ["spirit", "ultimate"] : k === "⟦極⟧スピリット" ? ["ultimate"] : [{スピリット: "spirit", ネクサス: "nexus", マジック: "magic", ブレイヴ: "brave"}[k]]);
    return [{op: "flag", tgt: "all", who: "me", k: "armor", v: "赤紫緑白黄青", kinds: ks, f, dur: m[1] === "このターン中" ? "turn" : "battle"}]; }
  if ((m = x.match(/^このスピリットのBPを倍にする$/))) return [{op: "bp", tgt: "self", dbl: true, d: 0, dur: "static"}];  // 部品 bp dbl：今のBPと同じだけ足す
  if ((m = x.match(/^このターン中、(相手|自分|お互い)の(.*?)(⟦両⟧|⟦極⟧)?スピリットすべてを最低Lvとして扱う$/))) { const f = parseDesc(m[2]); if (!f) return null; if (m[3] === "⟦極⟧") f.ult = true; else if (m[3] === "⟦両⟧") f.spu = true; return [{op: "sel", who: WHO[m[1]], type: "spirit", all: true, f}, {op: "flag", tgt: "sel", k: "lvAs", v: "min", dur: "turn"}]; }
  if (/^相手は、次のターンの『相手のメインステップ』を行えない$/.test(x)) return [{op: "skipMainNext"}];
  if ((m = x.match(/^コスト((?:\d+\/)+\d+)の(相手|自分)の(.*?)スピリット(\d+)体ずつを(破壊する|疲労させる|手札に戻す|デッキの下に戻す)$/))) { const out = []; for (const c of m[1].split("/")) { const r = sentence0(`コスト${c}の${m[2]}の${m[3]}スピリット${m[4]}体を${m[5]}`); if (!r) return null; out.push(...r); } return out; }
  if ((m = x.match(BUNSHIN_RE))) return [{op: "may", what: `【分身】デッキの上から${m[1]}枚${m[2] ? "まで" : ""}を裏向きで置き、リザーブのコアを置いて分身スピリットにする`}, {op: "bunshin", n: +m[1]}];  // 部品 bunshin
  if ((m = x.match(/^自分の(?:スピリット(\d+)体|スピリットすべて)の【分身】を発揮(させる|できる)$/))) return (m[2] === "できる" ? [{op: "may", what: "【分身】を発揮する"}] : []).concat([m[1] ? {op: "sel", who: "me", type: "spirit", n: +m[1], upto: false, chooser: "me", f: {kw: "分身"}} : {op: "sel", who: "me", type: "spirit", all: true, f: {kw: "分身"}}, {op: "runkw", of: "sel", kw: "分身"}]);
  if ((m = x.match(/^(.*?)(相手|自分)の(.*?)スピリットすべて(?:のコストを|をコスト)([+-]\d+)する$/)) && !/^この(?:ターン|バトル)中/.test(m[1])) { const f = parseDesc(m[1] + m[3]); return f && [{op: "flag", tgt: "all", who: WHO[m[2]], k: "costPlus", v: +m[4], f, dur: "static"}]; }  // 部品 costPlus（常時。「このターン中」は別の文）
  if ((m = x.match(/^それをBP([+-]\d+)する$/))) return [{op: "bp", tgt: "sel", d: +m[1], dur: "turn"}];
  if ((m = x.match(/^自分のリザーブ(?:\/スピリット)?のコア(\d+)個を自分のライフに置(く|ける)$/))) return (m[2] === "ける" ? [{op: "may", what: "リザーブのコアをライフに置く"}] : []).concat([{op: "rsv2life", n: +m[1]}]);
  if (/^このスピリットは、?相手の効果では、?フィールドから手札に戻らない$/.test(x)) return [{op: "flag", tgt: "self", k: "noOpBounce", dur: "static"}];
  if (/^このスピリットは、?相手の効果で破壊されず、?手札に戻らない$/.test(x)) return [{op: "flag", tgt: "self", k: "noFxDestroy", opOnly: true, dur: "static"}, {op: "flag", tgt: "self", k: "noOpBounce", dur: "static"}];
  if ((m = x.match(/^(.*?)相手の(.*?)スピリット(\d+)体を指定し、その(?:⟦[両極]⟧)?スピリットにアタックできる$/))) { const f = parseDesc(m[1] + m[2]); return f && [{op: "sel", who: "op", type: "spirit", n: +m[3], upto: true, chooser: "me", f}, {op: "designate"}]; }  // 指定アタック
  if ((m = x.match(/^自分のトラッシュにある(.*?)カードすべてを手札に戻す$/))) { const r = sentence0(`自分のトラッシュにある${m[1]}カード1枚を手札に戻す`), t = r && r.find(y => y.op === "tsel"); if (t) { t.n = 99; t.upto = false; return r; } }
  if (/^相手のスピリットは、?可能なら(?:ば)?(?:必ず)?ブロックする$/.test(x)) return [{op: "flag", tgt: "self", k: "forceBlock", v: {bf: {}}, dur: "battle"}];
  if (/^この効果は、?メインステップで使えない$/.test(x)) return [{op: "noMain"}];
  if ((m = x.match(/^(.*?)自分の(.*?)⟦極⟧スピリットの究極シンボルすべてを([赤紫緑白黄青](?:\/[赤紫緑白黄青])*)のシンボルとしても扱う$/))) { const f = parseDesc(m[1] + m[2] + "⟦極⟧"); return f && [{op: "flag", tgt: "rule", who: "me", k: "ultSymAs", v: m[3].replace(/\//g, ""), f, dur: "static"}]; }  // 部品 ultSymAs（f：その⟦極⟧スピリットだけ）
  if ((m = x.match(/^(.*?)(相手|自分|お互い)の(.*?)スピリットすべては回復できない$/)) && (m[1] || m[3])) { const f = parseDesc(m[1] + m[3]); return f && [{op: "flag", tgt: "all", who: m[2] === "お互い" ? "both" : WHO[m[2]], k: "noRefresh", f, dur: "static"}, {op: "flag", tgt: "all", who: m[2] === "お互い" ? "both" : WHO[m[2]], k: "noUntapFx", f, dur: "static"}]; }  // リフレッシュでも効果でも回復しない
  if (/^このスピリットを最高Lvとして扱う$/.test(x)) return [{op: "flag", tgt: "self", k: "lvAs", v: "max", dur: "turn"}];
  if ((m = x.match(/^そのスピリットをBP([+-]\d+)する$/))) return [{op: "bp", tgt: "evsel", d: +m[1], dur: "turn"}];
  if ((m = x.match(/^(.*?)(自分|相手)の(.*?)(スピリット|\])がいる間、このスピリットをBP([+-]\d+)する$/))) { const f = parseDesc(m[1] + m[3] + (m[4] === "]" ? "]" : "")); return f && [{op: "if", c: {t: "count", who: m[2] === "自分" ? "me" : "op", type: "spirit", f, min: 1}, skip: 1}, {op: "bp", tgt: "self", d: +m[5], dur: "static"}]; }  // 名前指定・相手のも
  if ((m = x.match(/^相手のスピリット(\d+)体と⟦極⟧スピリット(\d+)体を(疲労させる|破壊する|手札に戻す)$/))) { const a = sentence0(`相手のスピリット${m[1]}体を${m[3]}`), b = sentence0(`相手の⟦極⟧スピリット${m[2]}体を${m[3]}`); return a && b && a.concat(b); }
  if ((m = x.match(/^(?:ドロー後、自分の手札|その後、自分は手札から)(\d+)枚(?:を)?破棄する$/))) return sentence0(`自分の手札${m[1]}枚を破棄する`);
  if (/^残(?:った|り)(?:の)?カードは(?:デッキの下に好きな順番で|好きな順番でデッキの下に)戻す$/.test(x)) return [{op: "rest"}];
  if ((m = x.match(/^このターン中、(相手|お互い)はマジックカードを使用できない$/))) return [{op: "turnRule", r: {k: "magicBanTurn", who: m[1] === "相手" ? "op" : "both"}, text: x}];
  if (/^疲労状態のお互いのスピリットすべてを回復し、回復状態のお互いのスピリットすべてを疲労させる$/.test(x)) return [{op: "sel", who: "any", type: "spirit", all: true, f: {state: "tapped"}}, {op: "selSave"}, {op: "sel", who: "any", type: "spirit", all: true, f: {state: "up"}}, {op: "act", what: "tap", tgt: "sel"}, {op: "selLoad"}, {op: "act", what: "untap", tgt: "sel"}];  // 入れ替える（先に回復していたものを控える）
  if ((m = x.match(/^(.*?)(相手|自分)の(⟦[両極]⟧)スピリット(\d+)体を(破壊する|疲労させる|回復させる|手札に戻す|デッキの下に戻す)ことができる$/))) { const r = sentence0(`${m[1]}${m[2]}の${m[3]}スピリット${m[4]}体を${m[5]}`), t = r && r.find(y => y.op === "sel"); if (t) { t.upto = true; return r; } }
  if ((m = x.match(/^(このターン中|このバトル中)、指定された(?:相手の)?(?:⟦[両極]⟧)?スピリットすべては(アタック\/ブロック|アタック|ブロック)できない$/))) return (m[2] === "アタック/ブロック" ? ["noAttack", "noBlock"] : [m[2] === "アタック" ? "noAttack" : "noBlock"]).map(k => ({op: "flag", tgt: "sel", k, dur: m[1] === "このターン中" ? "turn" : "battle"}));
  if ((m = x.match(/^自分のデッキを上から1枚オープンし、(?:そのカードが)?(.*?)(スピリット|マジック|ブレイヴ|ネクサス)カードなら(手元に置く|手札に加える)$/))) { const f = parseDesc(m[1]); return f && [{op: "open", n: 1}, {op: "pick", f, type: {スピリット: "spirit", マジック: "magic", ブレイヴ: "brave", ネクサス: "nexus"}[m[2]], n: 1, to: "hand", auto: true}].concat(m[3] === "手元に置く" ? [{op: "temoto", act: "put", from: "picked"}] : []); }
  if ((m = x.match(/^そのカードが(.*?)(⟦極⟧スピリット|スピリット|マジック|ブレイヴ|ネクサス)カードのとき手札に加える$/))) { const f = parseDesc(m[1] + (m[2] === "⟦極⟧スピリット" ? "⟦極⟧" : "")); return f && [{op: "pick", f, type: {スピリット: "spirit", "⟦極⟧スピリット": "spirit", マジック: "magic", ブレイヴ: "brave", ネクサス: "nexus"}[m[2]], n: 1, to: "hand", auto: true}]; }
  if ((m = x.match(/^他のカードのときは、?(手札にする|破棄する|デッキの下に戻す|デッキの上に戻す)$/))) return [{op: "rest", to: {手札にする: "hand", 破棄する: "trash", デッキの下に戻す: undefined, デッキの上に戻す: "deck_top"}[m[1]]}];
  if ((m = x.match(/^さらに、(.+)$/))) return sentence(m[1]);  // 「さらに、」だけ外して読む（前の条件は body の if が受け持つ）
  return null;
}
function parseEvent6(c) {
  { const md = c.match(/^(.*?)相手の(.*?)スピリットが(消滅\/)?破壊された$/); if (md) { const f = parseDesc(md[1] + md[2]); if (f) return Object.assign({ev: "destroyed_any", subj: "op", f}, md[3] ? {ev2: "vanished"} : {}); } }  // 6期 BS30-013
  if (/^自分\/相手のライフが減った$|^自分か相手のライフが減った$/.test(c)) return {ev: "life_lost", subj: "anyone"};  // 6期 BS29-003
  { const ml = c.match(/^(.*?)相手の(.*?)スピリットのアタックによって自分のライフが減った$/); if (ml) { const f = parseDesc(ml[1] + ml[2]); if (f) return {ev: "life_hit", subj: "op", f}; } }  // 6期 BS27-012（BS08-078 と同じ形）
  { const ml = c.match(/^このスピリット\/自分の(.*?)スピリットがアタックによって相手のライフを減らした$/); if (ml) { const f = parseDesc(ml[1]); if (f) return {ev: "life_hit", subj: "mine", f}; } }  // 6期 BS25-X04（このスピリットも自分のスピリット）
  { const mu = c.match(/^カードが(相手|自分)の(⟦両⟧)?スピリットの下に置かれた$/); if (mu) return Object.assign({ev: "under_placed", subj: mu[1] === "相手" ? "op" : "mine"}, mu[2] ? {f: {spu: true}} : {}); }  // 6期 BS29-067
  if (/^このスピリットが効果で回復した$/.test(c)) return {ev: "untapped", subj: "self"};  // 6期 BS29-064（untapped は効果で回復したときだけ起きる）
  { const mt = c.match(/^ターンの最初に(.*?)自分の(.*?)スピリットがアタックした$/); if (mt) { const f = parseDesc(mt[1] + mt[2]); if (f) return {ev: "attack", subj: "mine", f, first: true}; } }  // 6期 SD19-012（そのターンの最初のアタック）
  { const mb = c.match(/^(.*?)自分の(.*?)(スピリット|(?:\[[^\]\[]+\]\/?)+)がバトルした$/); if (mb) { const f = parseDesc(mb[1] + mb[2] + (mb[3] === "スピリット" ? "" : mb[3])); if (f) return {ev: "attack", ev2: "block_ev", subj: "mine", f}; } }  // 6期 BS24-053「自分の白/青のアルティメットがバトルした」（アタックかブロックをした）
  { const mo = c.match(/^(.*?)相手の(.*?)スピリットがBP(?:比べで|を比べ)破壊された$/); if (mo) { const f = parseDesc(mo[1] + mo[2]); if (f) return Object.assign({ev: "destroyed_any", subj: "op", how: "BP比べで"}, Object.keys(f).length ? {f} : {}); } }  // 6期 SD19-012
  { const mu = c.match(/^(.*?)自分のアルティメットが召喚された$/); if (mu) return parseEvent(mu[1] + "自分の⟦極⟧スピリットが召喚された"); }  // 6期：「アルティメット」の書き方
  { const mn = c.match(/^自分の\[([^\]]+)\]が(相手によって)?破壊された$/); if (mn) return {ev: "destroyed_any", subj: "mine", f: {names: [mn[1]]}, how: mn[2] || null}; }  // 6期：自分の[カード名]が破壊された
  { const mg = c.match(/^(.*?)自分の(.*?)(⟦極⟧|⟦両⟧)スピリットのUトリガーがガードされた$/); if (mg) { const f = parseDesc(mg[1] + mg[2]); if (f) { if (mg[3] === "⟦極⟧") f.ult = true; else f.spu = true; return {ev: "utrig", subj: "uGuardMe", f}; } } }  // 6期：〜自分のアルティメットのUトリガーがガードされた時
  if (/^相手のバースト発動後$/.test(c)) return {ev: "burst_done", subj: "opp"};  // 6期（1138行の「相手のバーストが発動した」と同じ）
  if (/^自分がドローした$/.test(c)) return {ev: "drew", subj: "me"};  // 6期
  { const mm = c.match(/^([^自相お]*?)スピリットが破壊された$/); if (mm && !/[自相]/.test(mm[1] || "")) { const f = parseDesc(mm[1]); if (f) return {ev: "destroyed_any", subj: "anyF", f}; } }  // 6期：持ち主を書かない「コストN以上のスピリットが破壊された時」はお互いのスピリット
  let m;
  if ((m = c.match(/^(.*?)自分の(.*?)(⟦極⟧|⟦両⟧)(合体している)?スピリットのUトリガーがヒットした$/))) { const f = parseDesc(m[1] + m[2]); if (!f) return null; if (m[3] === "⟦極⟧") f.ult = true; else f.spu = true; if (m[4]) f.fused = true; return {ev: "utrig", subj: "uHitMe", f}; }  // 部品 uHitMe
  if ((m = c.match(/^(.*?)自分の(.*?)ブレイヴが召喚された$/))) { const f = parseDesc(m[1] + m[2]); return f && {ev: "brave_summoned", subj: "mine", f: Object.assign(f, {brave: true})}; }
  if ((m = c.match(/^(.*?)相手の(.*?)スピリットが(疲労した|召喚された|アタックした|消滅した|ブロックした|回復した)$/)) && (m[1] || m[2])) { const f = parseDesc(m[1] + m[2]); return f && {ev: {疲労した: "tapped", 召喚された: "summoned", アタックした: "attack", 消滅した: "vanished", ブロックした: "block_ev", 回復した: "untapped"}[m[3]], subj: "op", f}; }
  if ((m = c.match(/^相手の(⟦[両極]⟧)スピリット(.+)$/))) return parseEvent(m[1] + "相手のスピリット" + m[2]);  // 「相手の⟦極⟧スピリットの〜」→ 前に出して既存の読み方で
  return null;
}
root.EffectParser = {parseFace, sentence, parseDesc, parseEvent: c => parseEvent(c), parseCond: c => parseCond(c), normalize, isOldCard, isEra1, isEra2, isEra3, isEra4, isEra5, isEra6, isEra7, isEra7Open, ERA7_OPEN, eternalReady, isEternalFormat, faceReady, abReady, body, with6: fn => { SPLIT_ON = true; try { return fn(); } finally { SPLIT_ON = false; } }};
})(typeof window !== "undefined" ? window : globalThis);
