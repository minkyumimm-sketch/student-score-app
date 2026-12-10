// SCORE-HISTORY-VIEW-1: これまでの結果（テスト結果・内申点・学年平均点）の表示用helper。
// 計算・整形・表の組み立てだけを持つ（通信・state・画面遷移はapp.jsの責務）。app.jsの肥大化を避けるため分離した。
//
// データの正本はすべて既存の認可済みAPIの応答で、ここでは新しい値を作らない:
//   - 内申点: listGradeHistory（9教科評定。前期・後期だけを表示し、講師の進路指導用の「仮評定」は表示しない）
//   - 学年平均点: getRelativeGrowth の current_gap（＝本人点数 − 同じ学校・学年・テストの学年平均点。学校・学年は
//     サーバーが各テスト受験時点の登録内容から解決する）。学年平均点そのものは「本人点数 − current_gap」で求める。
//     本人点数が無いテスト・平均が未登録の教科は比較できないため表示しない（推測で他の値を使わない）。
//   - 都立入試の換算内申（65点満点など）はここでは扱わない（9教科評定の合計と混同させないため）。
// 空欄（未登録）は0にしない。合計は必要な教科がすべてそろっているときだけ出す。
// 表示文字列はすべてtextContentで入れる（innerHTMLに値を入れない）。

(function () {
  var TEST_SUBJECTS = [
    { key: 'english', label: '英語' },
    { key: 'math', label: '数学' },
    { key: 'science', label: '理科' },
    { key: 'social', label: '社会' },
    { key: 'japanese', label: '国語' }
  ];
  // 並び順・keyはPrivate側GradeHistoryRepository.gsのGRADE_HISTORY_SUBJECT_FIELDS（app.jsのGRADE_SUBJECT_KEYS）と同じ。
  var GRADE_SUBJECTS = [
    { key: 'japanese', label: '国語' },
    { key: 'social', label: '社会' },
    { key: 'math', label: '数学' },
    { key: 'science', label: '理科' },
    { key: 'music', label: '音楽' },
    { key: 'art', label: '美術' },
    { key: 'pe', label: '保健体育' },
    { key: 'tech_home', label: '技術・家庭' },
    { key: 'english', label: '英語' }
  ];
  var FIVE_GRADE_KEYS = ['japanese', 'social', 'math', 'science', 'english'];
  var NINE_GRADE_KEYS = GRADE_SUBJECTS.map(function (s) { return s.key; });
  var OFFICIAL_TERMS = ['前期', '後期']; // 仮評定は表示しない
  var GRADE_LEVELS = ['中1', '中2', '中3'];
  var EMPTY = '—';

  function isGradeValue(v) {
    return typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v >= 1 && v <= 5;
  }

  function isNumber(v) {
    return typeof v === 'number' && isFinite(v);
  }

  // 指定教科がすべて登録済み（1〜5）のときだけ合計。1つでも未登録ならnull（0として足さない）。
  function gradeTotal(subjects, keys) {
    if (!subjects) return null;
    var sum = 0;
    for (var i = 0; i < keys.length; i++) {
      var v = subjects[keys[i]];
      if (!isGradeValue(v)) return null;
      sum += v;
    }
    return sum;
  }

  // 前期・後期（中1〜中3）の正式な評定だけを、サーバーの並び（年度・学年の新しい順）のまま年度×学年ごとにまとめる。
  function groupGradeRecords(records) {
    var groups = [];
    var byKey = {};
    (records || []).forEach(function (r) {
      if (!r || OFFICIAL_TERMS.indexOf(r.term) === -1 || GRADE_LEVELS.indexOf(r.grade) === -1) return;
      var year = Number(r.year);
      if (!isFinite(year)) return;
      var key = year + '|' + r.grade;
      if (!byKey[key]) {
        byKey[key] = { year: year, grade: r.grade, first: null, second: null };
        groups.push(byKey[key]);
      }
      if (r.term === '前期') byKey[key].first = r;
      else byKey[key].second = r;
    });
    return groups;
  }

  function delta(a, b) {
    return (isNumber(a) && isNumber(b)) ? b - a : null;
  }

  // 浮動小数の計算誤差（例: 80 − 12.400000000000006）だけを取り除く。登録された平均点の桁（62.345など）は丸めない
  // （サーバーのcurrent_gapは丸めていない生の差なので、本人点数 − 差 は登録された平均と一致する）。
  var NOISE_SCALE = 1e6;
  function denoise(n) {
    var r = Math.round(n * NOISE_SCALE) / NOISE_SCALE;
    return Math.abs(r) < 0.5 / NOISE_SCALE ? 0 : r;
  }

  function formatNumber(n) {
    if (!isNumber(n)) return EMPTY;
    return String(denoise(n));
  }

  function formatSigned(n) {
    if (!isNumber(n)) return '';
    var r = denoise(n);
    if (r === 0) return '±0';
    return (r > 0 ? '+' : '−') + String(Math.abs(r));
  }

  // 1つのテストについて「自分・学年平均点・差」を教科ごとに作る。entryはgetScoreHistoryの1件、
  // relativeGrowthはgetRelativeGrowthのrelativeGrowth。比較できない教科はaverage/diffがnull。
  function averageComparisonRows(entry, relativeGrowth) {
    var rg = (relativeGrowth && typeof relativeGrowth === 'object') ? relativeGrowth : null;
    function row(label, score, fact) {
      var gap = (fact && fact.current_comparable === true && isNumber(fact.current_gap)) ? fact.current_gap : null;
      var ok = isNumber(score) && gap !== null;
      return { label: label, score: isNumber(score) ? score : null, average: ok ? score - gap : null, diff: ok ? gap : null };
    }
    var rows = TEST_SUBJECTS.map(function (s) {
      return row(s.label, entry ? entry[s.key] : null, rg && rg.subjects ? rg.subjects[s.key] : null);
    });
    rows.push(row('5教科合計', entry ? entry.five_subject_total : null, rg ? rg.five_subject : null));
    return rows;
  }

  // SCORE-SCHOOL-AVERAGE-VIEW: 登録済みの学年平均点（listStudentSchoolAverages）から「自分・学年平均点・差」を作る。
  // entryは本人のgetScoreHistoryの1件（点数未入力ならnull）。差は両方そろう教科だけ。
  function registeredAverageRows(entry, average) {
    var avg = average || {};
    function row(label, score, a) {
      var sc = isNumber(score) ? score : null;
      var av = isNumber(a) ? a : null;
      return { label: label, score: sc, average: av, diff: (sc !== null && av !== null) ? sc - av : null };
    }
    var rows = TEST_SUBJECTS.map(function (s) { return row(s.label, entry ? entry[s.key] : null, avg[s.key]); });
    rows.push(row('5教科合計', entry ? entry.five_subject_total : null, avg.five_subject_total));
    return rows;
  }

  function hasAnyAverage(rows) {
    return (rows || []).some(function (r) { return r.average !== null; });
  }

  // ===== DOM組み立て（docはdocument。値はすべてtextContent） =====

  function el(doc, tag, className, text) {
    var e = doc.createElement(tag);
    if (className) e.className = className;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }

  function tableRow(doc, cells, rowClass) {
    var r = el(doc, 'div', 'view-row' + (rowClass ? ' ' + rowClass : ''));
    cells.forEach(function (c) { r.appendChild(el(doc, 'span', c.cls || '', c.text)); });
    return r;
  }

  // テスト結果の詳細・学年平均点タブで使う表: 教科 / 自分 / 学年平均点 / 差
  function buildAverageComparison(doc, rows) {
    var box = el(doc, 'div', 'view-table');
    box.appendChild(tableRow(doc, [{ text: '教科' }, { text: '自分' }, { text: '学年平均点' }, { text: '差' }], 'view-head'));
    rows.forEach(function (r) {
      box.appendChild(tableRow(doc, [
        { text: r.label },
        { text: r.score === null ? EMPTY : formatNumber(r.score) },
        { text: r.average === null ? EMPTY : formatNumber(r.average) },
        { text: r.diff === null ? '' : formatSigned(r.diff), cls: r.diff === null ? '' : (r.diff > 0 ? 'diff-up' : (r.diff < 0 ? 'diff-down' : '')) }
      ], r.label === '5教科合計' ? 'view-total' : ''));
    });
    return box;
  }

  // UP-ONLY (2026-12-10): 前回（前期）との比較は上がったときだけ「+N」を出す。下がった・同じ・片方未登録は空欄
  // （マイナスの差分・下降の色は生徒向け画面に出さない）。学年平均との差（buildAverageComparison）はこれを使わない。
  function upOnlyCell(d) {
    return (isNumber(d) && denoise(d) > 0) ? { text: formatSigned(d), cls: 'diff-up' } : { text: '' };
  }

  // 内申点タブ: 年度×学年ごとに 教科 / 前期 / 後期 / 増減（増減は上がったときだけ）
  function buildGradeGroupCard(doc, group) {
    var card = el(doc, 'div', 'view-card');
    card.appendChild(el(doc, 'div', 'view-card-title', group.year + '年度 ' + group.grade));
    var first = group.first ? group.first.subjects : null;
    var second = group.second ? group.second.subjects : null;
    var table = el(doc, 'div', 'view-table');
    table.appendChild(tableRow(doc, [{ text: '教科' }, { text: group.first ? '前期' : '前期（未登録）' },
      { text: group.second ? '後期' : '後期（未登録）' }, { text: '増減' }], 'view-head'));
    function cell(v) { return isGradeValue(v) ? String(v) : EMPTY; }
    GRADE_SUBJECTS.forEach(function (s) {
      var a = first ? first[s.key] : null;
      var b = second ? second[s.key] : null;
      var d = (isGradeValue(a) && isGradeValue(b)) ? b - a : null;
      table.appendChild(tableRow(doc, [{ text: s.label }, { text: cell(a) }, { text: cell(b) }, upOnlyCell(d)]));
    });
    [{ label: '5教科合計（25点満点）', keys: FIVE_GRADE_KEYS }, { label: '9教科合計（45点満点）', keys: NINE_GRADE_KEYS }].forEach(function (t) {
      var a = gradeTotal(first, t.keys);
      var b = gradeTotal(second, t.keys);
      var d = delta(a, b);
      table.appendChild(tableRow(doc, [{ text: t.label }, { text: a === null ? EMPTY : String(a) }, { text: b === null ? EMPTY : String(b) },
        upOnlyCell(d)], 'view-total'));
    });
    card.appendChild(table);
    var unconfirmed = [group.first, group.second].some(function (r) { return r && r.confirmationStatus === 'unconfirmed'; });
    if (unconfirmed) card.appendChild(el(doc, 'div', 'hint', '先生の確認前の評定を含みます。'));
    return card;
  }

  // SCORE-HISTORY-ENROLLMENT (2026-12-01): 「テスト結果」の入塾前の点数。区分はサーバーが付ける is_enrollment だけを根拠にする
  // （テスト名・日付・順番からは推測しない）。marked は応答の enrollmentMarked（印を付けるサーバーか）。印を付けない旧サーバーの
  // 応答では enrollment を null にして、画面は従来の1つの一覧のままにする（「未登録」と誤って出さない）。
  // 並びはサーバーの順のまま。同じ記録はどちらか一方にだけ入る。
  function splitEnrollmentHistory(history, marked) {
    var list = Array.isArray(history) ? history : [];
    if (marked !== true) return { enrollment: null, others: list.slice() };
    var enrollment = [];
    var others = [];
    list.forEach(function (h) { (h && h.is_enrollment === true ? enrollment : others).push(h); });
    return { enrollment: enrollment, others: others };
  }

  var TEST_RANK_KEYS = { english: 'english_rank', math: 'math_rank', science: 'science_rank', social: 'social_rank', japanese: 'japanese_rank' };
  function formatPoint(v) { return isNumber(v) ? String(v) + '点' : EMPTY; }

  // 入塾前の点数1件（getScoreHistoryの1件、表示のみ）。0点は「0点」、未入力は「—」。5教科合計はサーバーが5教科そろったときだけ
  // 返す five_subject_total をそのまま使う（ここで足し算しない）。順位は登録されているときだけ列を出す。
  // 日付は持たないので出さない。登録時の学年（registered_grade）も出さない（後から登録した記録だと、受験したときの学年と
  // 誤解されるため。2026-12-01 塾長判断）。
  function buildEnrollmentCard(doc, entry) {
    var card = el(doc, 'div', 'view-card');
    card.appendChild(el(doc, 'div', 'view-card-title', entry.test_name || '入塾前の点数'));
    var hasRank = TEST_SUBJECTS.some(function (s) { return isNumber(entry[TEST_RANK_KEYS[s.key]]); }) || isNumber(entry.total_rank);
    var table = el(doc, 'div', 'view-table');
    table.appendChild(tableRow(doc, hasRank ? [{ text: '教科' }, { text: '点数' }, { text: '学年順位' }] : [{ text: '教科' }, { text: '点数' }], 'view-head'));
    function rank(v) { return isNumber(v) ? String(v) + '位' : EMPTY; }
    TEST_SUBJECTS.forEach(function (s) {
      var cells = [{ text: s.label }, { text: formatPoint(entry[s.key]) }];
      if (hasRank) cells.push({ text: rank(entry[TEST_RANK_KEYS[s.key]]) });
      table.appendChild(tableRow(doc, cells));
    });
    var totalCells = [{ text: '5教科合計' }, { text: formatPoint(entry.five_subject_total) }];
    if (hasRank) totalCells.push({ text: rank(entry.total_rank) });
    table.appendChild(tableRow(doc, totalCells, 'view-total'));
    card.appendChild(table);
    if (!isNumber(entry.five_subject_total)) card.appendChild(el(doc, 'div', 'hint', '5教科がそろっていないため、合計は表示していません。'));
    return card;
  }

  // EXAM-GUIDANCE-STUDENT-VIEW: 中3本人の志望校（getStudentTargetSchoolsViewのview）。値はすべてサーバーの計算結果。
  function summaryRow(doc, label, value) {
    var r = el(doc, 'div', 'summary-row');
    r.appendChild(el(doc, 'span', '', label));
    r.appendChild(el(doc, 'span', '', value));
    return r;
  }

  // CAREER-GRADES-3 (2026-11-30): one school's required score (shared by the formal, the 仮評定 and the 中1・中2 views).
  // TOKYO-R9-PROVISIONAL: stacked = the long label on its own line and the value under it (no side-by-side wrap at 360px).
  function requirementRow(doc, name, value, stacked) {
    var row = summaryRow(doc, name, value);
    if (stacked) row.className += ' stacked';
    return row;
  }

  function appendRequirement(doc, card, req, label, stacked) {
    var r = req || {};
    var name = label || '必要当日点';
    if (r.status === 'NOT_COMPUTABLE') {
      card.appendChild(requirementRow(doc, name, '算出できません', stacked));
      (r.reasons || []).forEach(function (x) { card.appendChild(el(doc, 'div', 'hint', '・' + x)); });
      return;
    }
    if (r.status === 'OK') card.appendChild(requirementRow(doc, name, r.requiredRawScore + '点（' + r.rawScoreMax + '点満点）', stacked));
    card.appendChild(el(doc, 'div', 'hint', r.message || ''));
    // STUDENT-VIEW-ESATJ-LABEL (2026-11-29): per school. A target without ESAT-J says so (no ESAT-J points are added);
    // the ESAT-J note appears only for a school whose calculation really used ESAT-J.
    if (r.targetIncludesEsatj === false) card.appendChild(el(doc, 'div', 'hint', 'この合格目安はESAT-Jを含まない基準です（ESAT-Jの点は加えていません）。'));
    if (r.esatjUsed === 'estimated') card.appendChild(el(doc, 'div', 'hint', 'ESAT-Jは見込みの値で計算しています。'));
    if (r.esatjUsed === 'actual') card.appendChild(el(doc, 'div', 'hint', 'ESAT-Jは結果の値で計算しています。'));
  }

  var PROVISIONAL_TOTAL_ROWS = [['total3', '英数国3科（15点満点）'], ['total5', '5科（25点満点）'], ['totalSub4', '副教科4科（20点満点）'], ['total9', '9科（45点満点）']];

  // TOKYO-R9-PROVISIONAL (2026-12-05): one school's estimate from the 中3 仮評定 (server: targetSchools[i].estimate).
  // A required score that can't be computed lists only the reason groups the server returned (仮評定の不足 /
  // 学校の方式・目安の不足 / 選抜方式が計算未対応 / ESAT-J), each with its messages.
  function appendEstimate(doc, card, est) {
    var e = est || {};
    var name = e.label || '必要当日点（中3の仮評定による目安）';
    if (e.status === 'NOT_COMPUTABLE') {
      card.appendChild(requirementRow(doc, name, '算出できません', true));
      (Array.isArray(e.reasonGroups) ? e.reasonGroups : []).forEach(function (g) { // one line per group (title once)
        card.appendChild(el(doc, 'div', 'hint', '・' + g.title + '：' + (g.messages || []).join('')));
      });
      return;
    }
    appendRequirement(doc, card, e, name, true);
  }

  function buildProvisionalCard(doc, pv, guide) {
    var pc = el(doc, 'div', 'view-card');
    pc.appendChild(el(doc, 'div', 'view-card-title', '中3の仮評定（自分で入力した値）'));
    if (pv) {
      if (!pv.subjects) pc.appendChild(el(doc, 'div', 'hint', '学校から伝えられた合計だけで計算しています（教科別の内訳はありません）。'));
      PROVISIONAL_TOTAL_ROWS.forEach(function (r) {
        var t = (pv.totals || {})[r[0]] || {};
        pc.appendChild(summaryRow(doc, r[1], isNumber(t.value) ? t.value + '点' : EMPTY));
      });
      pc.appendChild(summaryRow(doc, '換算内申（65点満点）', isNumber(pv.kansanNaishin) ? pv.kansanNaishin + '点' : '算出できません'));
      pc.appendChild(summaryRow(doc, '調査書点（300点満点換算）', isNumber(pv.referenceScore300) ? pv.referenceScore300 + '点' : '算出できません'));
    }
    var g = guide || {};
    if (g.missing) pc.appendChild(el(doc, 'div', 'message', g.missing));
    if (g.entryHint) pc.appendChild(el(doc, 'div', 'hint', g.entryHint));
    return pc;
  }

  // 中3 on a server with TOKYO-R9-PROVISIONAL: the 仮評定 only (the formal grade's result / warning / guidance are not shown here).
  function buildProvisionalOnlyView(doc, v) {
    var box = el(doc, 'div', 'target-view');
    box.appendChild(el(doc, 'div', 'view-card-title', (v.examYear ? v.examYear + '年 ' : '') + '都立入試'));
    box.appendChild(buildProvisionalCard(doc, v.provisional || null, v.provisionalGuide));
    var schools = Array.isArray(v.targetSchools) ? v.targetSchools : [];
    if (!schools.length) box.appendChild(el(doc, 'div', 'message', '志望校はまだ登録されていません。'));
    schools.forEach(function (t) {
      var card = el(doc, 'div', 'view-card');
      card.appendChild(el(doc, 'div', 'view-card-title', '第' + t.priority + '志望　' + (t.displayName || '')));
      appendEstimate(doc, card, t.estimate);
      box.appendChild(card);
    });
    box.appendChild(el(doc, 'div', 'hint', '必要当日点は' + (v.targetLabel || '合格目安') + 'から計算した参考値です。'));
    if (v.estimateNote) box.appendChild(el(doc, 'div', 'hint', v.estimateNote));
    return box;
  }

  function buildTargetSchoolsView(doc, view) {
    var v = view || {};
    var lower = v.lowerGrade === true; // CAREER-GRADES-3: 中1・中2
    if (!lower && v.provisionalOnly === true) return buildProvisionalOnlyView(doc, v); // TOKYO-R9-PROVISIONAL (older server: below)
    var box = el(doc, 'div', 'target-view');
    box.appendChild(el(doc, 'div', 'view-card-title', (v.examYear ? v.examYear + '年 ' : '') + '都立入試' + (lower ? '（入学予定）' : '')));
    if (lower) {
      box.appendChild(el(doc, 'div', 'message', v.estimateTitle || '今の成績が中3まで続いた場合の目安'));
      box.appendChild(el(doc, 'div', 'hint', (v.standardModel || '標準方式での試算') + 'です。特定の学校の確定した点数ではありません。'));
    }

    var gradeCard = el(doc, 'div', 'view-card');
    gradeCard.appendChild(el(doc, 'div', 'view-card-title', lower ? '内申点（今の学年の正式な評定）' : '内申点（正式な評定）'));
    if (!v.grade) {
      gradeCard.appendChild(el(doc, 'div', 'hint', lower
        ? '今の学年の正式な評定（前期または後期）がまだ登録されていません。メニューの「内申点（9教科評定）を入力する」から入力できます。志望校はこのまま保存・変更できます。'
        : '中3の正式な評定（前期または後期）がまだ登録されていません。'));
    } else {
      gradeCard.appendChild(el(doc, 'div', 'hint', (lower ? '使用した内申：' : '使用した評定：') + v.grade.label));
      gradeCard.appendChild(summaryRow(doc, '素内申（45点満点）', isNumber(v.grade.sonNaishin) ? v.grade.sonNaishin + '点' : EMPTY));
      gradeCard.appendChild(summaryRow(doc, '換算内申（65点満点）', isNumber(v.grade.kansanNaishin) ? v.grade.kansanNaishin + '点' : EMPTY));
      gradeCard.appendChild(summaryRow(doc, lower ? '調査書点の目安（300点満点換算）' : '調査書点（300点満点換算）', isNumber(v.grade.referenceScore300) ? v.grade.referenceScore300 + '点' : EMPTY));
      if (v.grade.isComplete !== true) gradeCard.appendChild(el(doc, 'div', 'hint', '9教科がそろっていないため、内申点を算出できません（他の学期・学年の評定では補いません）。'));
    }
    box.appendChild(gradeCard);

    // CAREER-GRADES-3: 中3 仮評定 (the student's own report), kept apart from the formal grade above.
    var pv = v.provisional || null;
    if (pv) {
      var pc = el(doc, 'div', 'view-card');
      pc.appendChild(el(doc, 'div', 'view-card-title', pv.label || '中3 仮評定による参考値'));
      // PROVISIONAL-UI (2026-12-03): what the saved values give (no use / 登録完了 wording; the student is not asked for uses)
      var pvReady = PROVISIONAL_TOTAL_ROWS.filter(function (r) { return isNumber(((pv.totals || {})[r[0]] || {}).value); }).map(function (r) { return r[1].replace(/（.*）$/, ''); });
      if (isNumber(pv.kansanNaishin)) pvReady.push('都立の換算内申');
      pc.appendChild(el(doc, 'div', 'hint', 'そろっている数値：' + (pvReady.length ? pvReady.join('・') : 'なし')));
      if (!pv.subjects) pc.appendChild(el(doc, 'div', 'hint', '学校から伝えられた合計だけで計算しています（教科別の内訳はありません）。'));
      PROVISIONAL_TOTAL_ROWS.forEach(function (r) {
        var t = (pv.totals || {})[r[0]] || {};
        pc.appendChild(summaryRow(doc, r[1], isNumber(t.value) ? t.value + '点' : EMPTY));
      });
      pc.appendChild(summaryRow(doc, '換算内申（65点満点）', isNumber(pv.kansanNaishin) ? pv.kansanNaishin + '点' : '算出できません'));
      pc.appendChild(summaryRow(doc, '調査書点（300点満点換算）', isNumber(pv.referenceScore300) ? pv.referenceScore300 + '点' : EMPTY));
      box.appendChild(pc);
    }

    var schools = Array.isArray(v.targetSchools) ? v.targetSchools : [];
    if (!schools.length) {
      box.appendChild(el(doc, 'div', 'message', '志望校はまだ登録されていません。'));
    }
    schools.forEach(function (t) {
      var card = el(doc, 'div', 'view-card');
      card.appendChild(el(doc, 'div', 'view-card-title', '第' + t.priority + '志望　' + (t.displayName || '')));
      if (lower && isNumber(t.materialYear) && t.materialYear !== v.examYear) {
        card.appendChild(el(doc, 'div', 'hint', v.examYear + '年度入試を予定／' + t.materialYear + '年度資料で試算'));
      }
      appendRequirement(doc, card, t.requirement, pv ? '必要当日点（正式な評定）' : '必要当日点');
      if (pv && t.provisionalRequirement) appendRequirement(doc, card, t.provisionalRequirement, '必要当日点（中3 仮評定による参考値）');
      box.appendChild(card);
    });
    box.appendChild(el(doc, 'div', 'hint', '必要当日点は' + (v.targetLabel || '合格目安') + 'から計算した参考値です。' + (lower ? '標準方式での試算で、資料は年度によって変わります。' : '')));
    return box;
  }

  window.ScoreHistoryView = {
    registeredAverageRows: registeredAverageRows,
    buildTargetSchoolsView: buildTargetSchoolsView,
    splitEnrollmentHistory: splitEnrollmentHistory,
    buildEnrollmentCard: buildEnrollmentCard,
    EMPTY: EMPTY,
    TEST_SUBJECTS: TEST_SUBJECTS,
    GRADE_SUBJECTS: GRADE_SUBJECTS,
    isGradeValue: isGradeValue,
    gradeTotal: gradeTotal,
    groupGradeRecords: groupGradeRecords,
    formatNumber: formatNumber,
    formatSigned: formatSigned,
    averageComparisonRows: averageComparisonRows,
    hasAnyAverage: hasAnyAverage,
    buildAverageComparison: buildAverageComparison,
    buildGradeGroupCard: buildGradeGroupCard,
    FIVE_GRADE_KEYS: FIVE_GRADE_KEYS,
    NINE_GRADE_KEYS: NINE_GRADE_KEYS
  };
})();
