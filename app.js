// GitHub Pages版 成績・進路管理アプリ（旧称：点数入力）。生徒検索→生徒ごとのメニュー（点数・順位／内申点／
// 学年平均点の入力、これまでの結果、私立受験校）→確認→保存→同じ生徒のメニューへ戻る。
// 既存GAS版 StudentScoreEntry.html と異なり、生年月日認証は行わない（教室共用タブレット用途で
// 毎回8桁入力させる負担を優先し、誤登録は最終確認画面の生徒名強調表示＋講師側の修正/削除運用で
// 対応する方針。既存GAS版StudentScoreEntry.htmlの生年月日認証はそのまま維持している）。
// 教科の並び順（英語→数学→理科→社会→国語）は既存GAS版を踏襲する。

(function () {
  var SEARCH_DEBOUNCE_MS = 250; // 既存GAS版と同じdebounce値
  var SUBJECT_KEYS = ['english', 'math', 'science', 'social', 'japanese']; // 既存GAS版と同じ順序
  // AVG-BUTTON-LATEST (2026-12-10): 平均ボタン判定・平均入力欄の読み込みの世代（古い応答を反映しない）。
  var averageStatusSeq_ = 0;
  var averageFormSeq_ = 0;
  // Phase 2C: 学年平均との相対成長の表示用ラベル。SUBJECT_KEYSと同じ並び順で使う。
  var SUBJECT_LABELS_ = { english: '英語', math: '数学', science: '理科', social: '社会', japanese: '国語' };
  // R3-Public: 学年順位（任意）。keyはPrivate repoのScoreRepository.gs（SCORE_RANK_FIELDS）・
  // PublicApi.gs（handleSubmitStudentScore_）と完全一致させる（別名を作らない）。
  var RANK_FIELDS = [
    { key: 'englishRank', id: 'r_english', label: '英語' },
    { key: 'mathRank', id: 'r_math', label: '数学' },
    { key: 'scienceRank', id: 'r_science', label: '理科' },
    { key: 'socialRank', id: 'r_social', label: '社会' },
    { key: 'japaneseRank', id: 'r_japanese', label: '国語' },
    { key: 'totalRank', id: 'r_total', label: '5科合計' }
  ];
  // STEP B: 学年順位の後追い入力（結果詳細画面）。RANK_FIELDSと同じkey・同じ並び順だが、
  // 同一DOM内でstep-scoreの入力欄(r_*)と共存するためid・safe response上のkeyを分けている。
  // snakeKeyはPrivate repoのmapScoreHistoryEntryForExternalApi_が返すsnake_caseフィールド名
  // （既存のcamelCase keyとは別名、複製ではなく変換のためのペア定義）。
  var HISTORY_RANK_FIELDS = [
    { key: 'englishRank', snakeKey: 'english_rank', id: 'hdr_english', label: '英語' },
    { key: 'mathRank', snakeKey: 'math_rank', id: 'hdr_math', label: '数学' },
    { key: 'scienceRank', snakeKey: 'science_rank', id: 'hdr_science', label: '理科' },
    { key: 'socialRank', snakeKey: 'social_rank', id: 'hdr_social', label: '社会' },
    { key: 'japaneseRank', snakeKey: 'japanese_rank', id: 'hdr_japanese', label: '国語' },
    { key: 'totalRank', snakeKey: 'total_rank', id: 'hdr_total', label: '5科合計' }
  ];
  // クライアント側入力補助のみの上限値。サーバー側（validateScoreInput_）には意図的に
  // 上限チェックがない（配点が異なるテストに対応するため、既存の意図的仕様）ため、
  // ここでの100という値も入力のしやすさのためだけで、100点超の送信自体は拒否しない。
  var MAX_SCORE = 100;

  // STUDENT-GRADE-9SUBJECT-PUBLIC-UI-IMPL-1: 内申点（9教科評定）入力。教科キー・並び順は
  // Private側GradeHistoryRepository.gsのGRADE_HISTORY_SUBJECT_FIELDSと完全一致させる
  // （別名を作らない、既存RANK_FIELDS等と同じ方針）。
  var GRADE_SUBJECT_KEYS = ['japanese', 'social', 'math', 'science', 'music', 'art', 'pe', 'tech_home', 'english'];
  var GRADE_LEVEL_OPTIONS = ['中1', '中2', '中3'];
  var GRADE_TERM_OPTIONS = ['前期', '後期'];
  // Private側GradeHistoryRepository.gsのgetGradeHistoryYearOptions_(末尾_付きの内部関数、
  // Publicから直接呼べない)と同じ「実行時の年基準・現在年の5年前〜4年後」の式を、新規Private API
  // を追加せずにPublic側でも独立に再現する（GATE3確定事項：最小案）。配列は昇順10件で
  // 固定長のため、インデックス5が常に「現在年」になる。
  // 残存リスク：Private側がこの式を変更した場合、この定数は自動追従しない（値の二重管理）。
  var GRADE_YEAR_CURRENT_INDEX_ = 5;
  // EXAM-GUIDANCE-PHASE3C: 私立受験校・受験日の導線を出す学年（表示だけの制御。server側でも中3を確認する）。
  var PRIVATE_EXAM_GRADES = ['中3'];
  var PRIVATE_EXAM_AMBIGUOUS_MESSAGE = '保存結果を確認できませんでした。登録内容をもう一度確認してください。';
  var privateExamRequestSeq_ = 0; // stateより先に宣言する（freshPrivateExamState_がstate初期化時に使う）
  function buildGradeYearOptions_() {
    var currentYear = new Date().getFullYear();
    var years = [];
    for (var i = -5; i <= 4; i++) years.push(currentYear + i);
    return years;
  }

  // STEP 3の点数入力・保存を含め、状態はこの1箇所にまとめる。
  // 生年月日認証は廃止したため、認証関連の状態は持たない（localStorage/sessionStorageへの
  // 保存もこれまで通り行わない。reload時は最初からやり直し）。
  var state = {
    currentStep: 'search',
    selectedStudent: null, // {studentId, displayName, grade}
    availableTests: [],
    selectedTest: null, // {testId, testName}
    pendingSubjects: null, // 確認画面へ渡す直前に確定した5教科の入力値
    pendingRanks: null, // R3-Public: 確認画面へ渡す直前に確定した学年順位6項目の入力値（すべて任意）
    // Phase 2B STEP 5: 学年平均入力用のstate。通常点数入力state（上記4項目）とは
    // 完全に分離し、混線させない（通常フローのロジックはこれらを一切参照しない）。
    isAverageMember: false,
    averageAvailableTests: [],
    averageSelectedTest: null, // {testId, testName}
    averagePendingSubjects: null,
    // STEP C: 楽観的ロック用。getSchoolGradeAverageが返したupdated_at(nullまたはISO文字列)を
    // 保持し、保存時にそのままexpectedUpdatedAtとして送り返す。
    averageExpectedUpdatedAt: null,
    averageFormReady: false, // AVG-BUTTON-LATEST: 平均入力欄の登録状況を読み込めたか
    averageRegistered: {}, // AVG-BUTTON-LATEST: 登録済みの教科 → 値（変更不可）
    // Phase 2D STEP 3: 後日フィードバック（これまでの結果を見る）用のstate。
    // 通常点数入力state・学年平均入力stateとは完全に分離し、混線させない。
    scoreHistory: [],
    historyEnrollmentMarked: false, // SCORE-HISTORY-ENROLLMENT: getScoreHistory の enrollmentMarked（入塾前点数に印を付けるサーバーか）
    selectedHistoryEntry: null, // getScoreHistoryの1件（{test_id, test_name, japanese, math, english, science, social, five_subject_total}）
    // SCORE-HISTORY-VIEW-1: これまでの結果の表示区分（'tests' | 'grades' | 'averages'）。
    historyTab: 'tests',
    // STUDENT-GRADE-9SUBJECT-PUBLIC-UI-IMPL-1: 内申点（9教科評定）入力用のstate。
    // 通常点数入力・学年平均入力・結果履歴のいずれのstateとも完全に分離し、混線させない。
    gradeInput: freshGradeInputState_(),
    // EXAM-GUIDANCE-PHASE3C: 私立受験校・受験日のstate。他の入力stateとは完全に分離する。
    privateExams: freshPrivateExamState_()
  };

  // GATE4: 通信失敗時は未登録とみなさない。fetched=falseのままにすることで、取得エラー時に
  // expectedRevision=0で新規保存できる状態に進ませない（fetchGradeHistory_参照）。
  function freshGradeInputState_() {
    return {
      year: null,
      gradeLevel: null,
      term: null,
      fetched: false, // true = 直近の選択でgetGradeHistoryが成功した（record有無に関わらず）
      existingRecord: null, // fetched=trueの時のみ有効。null=未登録、objectは既存レコード
      expectedRevision: 0,
      pendingSubjects: null, // 確認画面へ渡す直前に確定した9教科の入力値
      // STUDENT-GRADE-9SUBJECT-PUBLIC-UI-REGRESSION-FIX-1 GATE5: 直近に送信を試みたsubjects/
      // expectedRevisionを記録する。通信結果不明時に「保存されている内容が送信内容と一致するか」を
      // 後から確認するために使う（recheckGradeSaveStatus参照）。
      lastAttemptedSubmission: null // {subjects, expectedRevision} | null
    };
  }

  // GATE5: 保存済みrecordのsubjectsと、直前に送信を試みたsubjectsが一致するかを比較する。
  function gradeSubjectsMatch_(a, b) {
    if (!a || !b) return false;
    return GRADE_SUBJECT_KEYS.every(function (key) { return a[key] === b[key]; });
  }

  var searchTimer = null;
  // SCORE-OPEN-NAME-SELECT: true once this page was opened from a link (#hs= or #pe=). See goToStep.
  var linkPageMode_ = false;
  // CLASSROOM-KEY (2026-11-29): which entry page this is (set by the page's HTML before the scripts):
  //   'classroom' (classroom/index.html): name search for a browser registered with the shared classroom key.
  //   anything else (the root index.html = the URL already given out): ONLY the student links (#hs= / #pe=); without a
  //   link it shows a notice (step-moved). The root page never uses a classroom registration.
  var PAGE_ = window.SCORE_APP_PAGE === 'classroom' ? 'classroom' : 'link';
  // Per tab (sessionStorage, no credential): this tab opened a link. A reload then shows a notice instead of silently
  // going back to the classroom screen with the stored classroom registration.
  var LINK_TAB_FLAG_ = 'scoreApp.linkTab.v1';
  function markLinkTab_() {
    try { window.sessionStorage.setItem(LINK_TAB_FLAG_, '1'); } catch (e) { /* storage blocked: the current load is still guarded */ }
  }
  function wasLinkTab_() {
    try { return window.sessionStorage.getItem(LINK_TAB_FLAG_) === '1'; } catch (e) { return false; }
  }
  function clearLinkTab_() {
    try { window.sessionStorage.removeItem(LINK_TAB_FLAG_); } catch (e) { /* nothing stored */ }
  }
  // SCORE-HISTORY-VIEW-1: 内申点・学年平均点タブの読み込み番号。生徒切替・タブ切替・画面離脱のたびに増やし、
  // 遅れて返った古い応答（前の生徒・前のタブ）を画面へ反映しない。
  var historyViewSeq_ = 0;
  // SCORE-HISTORY-ENROLLMENT: getScoreHistory の読み込み番号（生徒の切替・読み直しで増やし、古い応答を描かない）。
  var historyLoadSeq_ = 0;

  // UX-INPUT-2: 検索画面へ入るたびにstudentSearchへfocusするためのhelper。
  // focusするだけで、検索APIの発火・debounce・候補一覧には一切触れない。
  function focusStudentSearch_() {
    var el = document.getElementById('studentSearch');
    if (el) el.focus();
  }

  // PERF-4C(案B): 検索候補1位の生徒だけ、候補表示が完了した「後」にbackgroundで
  // listAvailableTestsをpreloadする。stateオブジェクトとは意図的に分離する
  // （resetStudentDependentState_によるリセットへ巻き込まれないようにするため。
  // PERF-4Bのモデル検証で確認済みの設計）。searchScoreEntryStudentsのレスポンス生成・
  // renderStudentListの描画処理自体には一切手を加えない（検索クリティカルパス不変）。
  var TOP_CANDIDATE_PRELOAD_TTL_MS = 5000; // PERF-4B比較検討により採用した値。断定的な最適値ではない。
  var topCandidatePreload_ = null; // { studentId, promise, status: 'pending'|'resolved'|'failed', result, timestamp }

  function isTopCandidatePreloadFresh_(entry) {
    return !!entry && (Date.now() - entry.timestamp) < TOP_CANDIDATE_PRELOAD_TTL_MS;
  }

  function startTopCandidatePreload_(studentId) {
    var entry = { studentId: studentId, status: 'pending', result: null, timestamp: Date.now() };
    entry.promise = ScoreApi.read('listAvailableTests', { studentId: studentId }).then(function (result) {
      entry.status = 'resolved';
      entry.result = result;
      return result;
    }, function (err) {
      entry.status = 'failed';
      throw err;
    });
    entry.promise.catch(function () {}); // preloadは裏方のため、誰も拾わなくてもunhandled rejectionにしない。
    topCandidatePreload_ = entry;
  }

  // 同じ検索候補1位が続けて現れる場合（名前を1文字ずつ入力する間、上位候補が変わらないことが多い）に
  // 重複GETを発行しないための判定。新しい候補1位が現れたとき、または有効期限切れのときだけ再発火する。
  function maybeStartTopCandidatePreload_(students) {
    if (!students.length) return;
    var topId = students[0].studentId;
    if (topCandidatePreload_ && topCandidatePreload_.studentId === topId && isTopCandidatePreloadFresh_(topCandidatePreload_)) {
      return;
    }
    startTopCandidatePreload_(topId);
  }

  // CLASSROOM-KEY: the screen moves to another person or credential. Requests started before never update the screen
  // (api.js keeps their promises pending), so buttons they disabled are released here and the preloaded list is dropped.
  var BUSY_BUTTON_IDS_ = ['submitScoreBtn', 'saveHistoryRankBtn', 'submitAverageBtn', 'gradeSelectNextBtn', 'gradeConfirmSaveBtn',
    'gradeConfirmBackBtn', 'gradeConfirmRecheckBtn',
    'careerEditBtn', 'careerCompleteBtn', 'careerReloadBtn', 'careerSaveBtn', 'careerBackToEditBtn', 'careerToConfirmBtn', // + CAREER-TARGET-SCHOOLS-1
    'provToConfirmBtn', 'provReloadBtn', 'provSaveBtn', 'provBackBtn']; // + CAREER-GRADES-3
  var BUSY_MESSAGE_IDS_ = ['confirmMessage', 'hdRankMessage', 'avgConfirmMessage', 'gradeSelectMessage', 'gradeConfirmMessage', 'testsMessage',
    'careerMessage', 'careerEditMessage', 'careerConfirmMessage', 'provMessage', 'provConfirmMessage'];
  function newRequestEpoch_() {
    if (window.ScoreApi && typeof window.ScoreApi.bumpEpoch === 'function') window.ScoreApi.bumpEpoch();
    clearTimeout(searchTimer);
    topCandidatePreload_ = null;
    BUSY_BUTTON_IDS_.forEach(function (id) { var b = document.getElementById(id); if (b) b.disabled = false; });
    BUSY_MESSAGE_IDS_.forEach(function (id) { if (document.getElementById(id)) showMessage(id, '', ''); });
  }

  function resetStudentDependentState_() {
    // 生徒を選び直したときに、前の生徒のテスト一覧・入力途中の点数を必ずクリアする
    // （共用タブレットのため、次の生徒へ前の生徒の情報を引き継がない）。
    state.availableTests = [];
    state.selectedTest = null;
    state.pendingSubjects = null;
    state.pendingRanks = null;
    // SCORE-HISTORY-VIEW-1: 前の生徒のテスト一覧（画面上のDOM）も残さない。
    var testListEl = document.getElementById('testList');
    if (testListEl) testListEl.innerHTML = '';
    // Phase 2B STEP 5: 担当者判定・平均入力の状態も同じ理由で必ずクリアする。
    state.isAverageMember = false;
    state.averageAvailableTests = [];
    state.averageSelectedTest = null;
    state.averagePendingSubjects = null;
    state.averageExpectedUpdatedAt = null;
    resetAverageFormStatus_(); // AVG-BUTTON-LATEST: the previous student's registration status never carries over
    averageStatusSeq_ += 1; // AVG-BUTTON-LATEST: a status answer requested for the previous selection is never applied
    var averageButton = document.getElementById('showAverageInputBtn');
    if (averageButton) averageButton.hidden = true;
    // Phase 2D STEP 3: 生徒を選び直したときに、前の生徒の結果履歴・選択中の詳細を必ずクリアする
    // （共用タブレットのため、次の生徒へ前の生徒の結果を一瞬たりとも引き継がない）。
    state.scoreHistory = [];
    state.selectedHistoryEntry = null;
    var historyListEl = document.getElementById('historyList');
    if (historyListEl) historyListEl.innerHTML = '';
    historyLoadSeq_ += 1; // SCORE-HISTORY-ENROLLMENT: an answer requested for the previous selection is never drawn
    clearEnrollmentSection_(); // SCORE-HISTORY-ENROLLMENT: the previous student's 入塾前の点数 never carries over
    var historyMessageEl = document.getElementById('historyMessage');
    if (historyMessageEl) showMessage('historyMessage', '', '');
    clearHistoryDetailDisplay_();
    // SCORE-HISTORY-VIEW-1: 前の生徒の内申点・学年平均点の表示も残さない（読み込み中の応答も無効にする）。
    resetHistoryViews_();
    resetTargetSchoolsView_(); // EXAM-GUIDANCE-STUDENT-VIEW
    resetCareer_(); // CAREER-TARGET-SCHOOLS-1: the previous student's target schools / unsent choices never carry over
    resetProvisional_(); // CAREER-GRADES-3: the previous student's 仮評定 / unsent values never carry over
    // STUDENT-GRADE-9SUBJECT-PUBLIC-UI-IMPL-1: 生徒を選び直したとき（共用タブレット）に、
    // 前の生徒の評定入力・取得済みrecordを一瞬たりとも引き継がない。
    resetGradeInputForNewStudent_();
    // EXAM-GUIDANCE-PHASE3C: 前の生徒の学校名・受験日・privateExamIdを一瞬たりとも引き継がない。
    resetPrivateExamsForNewStudent_();
    // EXAM-GUIDANCE-PHASE3C-2: also discard the per-student link token (no access rights carry over to the next person).
    clearPrivateExamAccess_();
  }

  // GATE2/GATE8: 別生徒へ切り替えた場合に前生徒の評定値を残さない。stateとDOM（年度・学年・
  // 学期の選択・9教科入力欄・エラーメッセージ）の両方をクリアする。
  function resetGradeInputForNewStudent_() {
    state.gradeInput = freshGradeInputState_();
    var yearSelect = document.getElementById('gradeYearSelect');
    if (yearSelect) yearSelect.selectedIndex = GRADE_YEAR_CURRENT_INDEX_;
    var levelSelect = document.getElementById('gradeLevelSelect');
    if (levelSelect) levelSelect.selectedIndex = 0;
    var termSelect = document.getElementById('gradeTermSelect');
    if (termSelect) termSelect.selectedIndex = 0;
    clearGradeFormDisplay_();
  }

  function clearGradeFormDisplay_() {
    GRADE_SUBJECT_KEYS.forEach(function (key) {
      var el = document.getElementById('g_' + key);
      if (el) el.value = '';
    });
    if (document.getElementById('gradeSelectMessage')) showMessage('gradeSelectMessage', '', '');
    if (document.getElementById('gradeFormMessage')) showMessage('gradeFormMessage', '', '');
    if (document.getElementById('gradeConfirmMessage')) showMessage('gradeConfirmMessage', '', '');
  }

  // Phase 2D STEP 3: 結果詳細画面の表示をクリアする（前の生徒・前のテストの表示が
  // 一瞬でも残らないようにする、doneRelativeGrowthのresetAllクリアと同じ考え方）。
  function clearHistoryDetailDisplay_() {
    var feedbackEl = document.getElementById('historyFeedback');
    if (feedbackEl) feedbackEl.innerHTML = '';
    var growthItemsEl = document.getElementById('historyRelativeGrowthItems');
    if (growthItemsEl) growthItemsEl.innerHTML = '';
    var growthEl = document.getElementById('historyRelativeGrowth');
    if (growthEl) growthEl.hidden = true;
    var comparisonTableEl = document.getElementById('historyAverageComparisonTable');
    if (comparisonTableEl) comparisonTableEl.innerHTML = '';
    var comparisonEl = document.getElementById('historyAverageComparison');
    if (comparisonEl) comparisonEl.hidden = true;
  }

  // SCORE-HISTORY-VIEW-1: 内申点・学年平均点タブの表示を消し、テスト結果タブへ戻す（DOMが無い環境でも落ちない）。
  function resetHistoryViews_() {
    historyViewSeq_ += 1;
    state.historyTab = 'tests';
    ['gradeHistoryList', 'averageHistoryList', 'averageHistoryDetail'].forEach(function (id) {
      var e = document.getElementById(id);
      if (e) e.innerHTML = '';
    });
    ['gradeHistoryMessage', 'averageHistoryMessage'].forEach(function (id) {
      if (document.getElementById(id)) showMessage(id, '', '');
    });
    applyHistoryTabDisplay_();
  }

  function applyHistoryTabDisplay_() {
    [['tests', 'historyTabTests', 'historyPanelTests'], ['grades', 'historyTabGrades', 'historyPanelGrades'],
      ['averages', 'historyTabAverages', 'historyPanelAverages']].forEach(function (t) {
      var tab = document.getElementById(t[1]);
      var panel = document.getElementById(t[2]);
      var on = state.historyTab === t[0];
      if (tab && tab.classList && typeof tab.classList.add === 'function') {
        if (on) tab.classList.add('active'); else tab.classList.remove('active');
      }
      if (panel) panel.hidden = !on;
    });
  }

  function applyScoreInputRange_() {
    SUBJECT_KEYS.forEach(function (key) {
      var el = document.getElementById('s_' + key);
      el.min = 0;
      el.max = MAX_SCORE;
    });
  }

  // SCORE-OPEN-NAME-SELECT (2026-11-28): the normal URL needs no registration (the S1 device step was removed).
  // SCORE-HOME-ACCESS-S3: a page opened from a per-student home link may use the student's own screens (never the search).
  // A page opened from a link (#hs= / #pe=) never falls back to the name search of the normal URL: once the link is invalid,
  // revoked or finished, the page shows the end screen (step-home) until the student opens a link or the normal URL again.
  var LINK_ENDED_MESSAGE_ = '終了しました。このページを閉じてください。';
  function goToStep(name) {
    var homeMode = isHomeMode_();
    if (homeMode && name === 'search') name = 'home';
    // CLASSROOM-KEY: the name search exists only on the classroom page of a registered browser.
    if (name === 'search' && !linkPageMode_ && !homeMode) {
      if (PAGE_ !== 'classroom') name = 'moved';
      else if (!(window.ClassroomAuth && window.ClassroomAuth.isRegistered())) name = 'classroom-register';
    }
    if (!document.getElementById('step-' + name)) name = 'home'; // an older cached index.html without the new steps
    if (linkPageMode_ && !homeMode && name !== 'private-exams' && name !== 'home') {
      name = 'home';
      var msg = document.getElementById('homeMessage');
      if (msg && !msg.textContent) showMessage('homeMessage', '', LINK_ENDED_MESSAGE_);
    }
    state.currentStep = name;
    document.querySelectorAll('.step').forEach(function (el) { el.classList.remove('active'); });
    document.getElementById('step-' + name).classList.add('active');
    // CLASSROOM-KEY: on the classroom page, a tab that opened a link offers the explicit way back (a clean reload).
    var back = document.getElementById('classroomReturnBtn');
    if (back) back.hidden = !(PAGE_ === 'classroom' && name === 'home' && (linkPageMode_ || wasLinkTab_()) && !homeMode);
    if (name === 'moved' && !document.getElementById('step-moved')) showMessage('homeMessage', '', MOVED_MESSAGE_);
  }
  var MOVED_MESSAGE_ = 'このページは変わりました。生徒の方は、先生から渡された「生徒専用リンク」を開いてください。教室の端末は、先生が教室用のページを設定します。';

  function showMessage(elId, type, text) {
    var el = document.getElementById(elId);
    el.className = 'message' + (type ? ' ' + type : '');
    el.textContent = text || '';
  }

  // ===== Step 1: 生徒検索 =====

  function onStudentSearchInput() {
    clearTimeout(searchTimer);
    var keyword = document.getElementById('studentSearch').value.trim();
    var container = document.getElementById('studentList');
    if (!keyword) {
      container.innerHTML = '';
      return;
    }
    searchTimer = setTimeout(function () {
      ScoreApi.read('searchScoreEntryStudents', { keyword: keyword }).then(function (result) {
        // PERF-3B: 応答が返ってくる前に検索語が変わっていたら、古い応答を反映しない
        // （stale response guard。checkAverageInputMember_等、他箇所の既存パターンと同じ考え方）。
        var currentKeyword = document.getElementById('studentSearch').value.trim();
        if (currentKeyword !== keyword) return;
        if (!result.ok) {
          container.textContent = result.error;
          return;
        }
        renderStudentList(result.students);
        // PERF-4C(案B): 候補表示が完了した後にだけpreloadを開始する（検索のcritical pathには
        // 一切影響しない。renderStudentListは同期的なDOM描画のみのため、この時点で描画は完了済み）。
        maybeStartTopCandidatePreload_(result.students);
      });
    }, SEARCH_DEBOUNCE_MS);
  }

  function renderStudentList(students) {
    var container = document.getElementById('studentList');
    container.innerHTML = '';
    if (!students.length) {
      container.textContent = '該当する生徒が見つかりません。';
      return;
    }
    students.slice(0, 10).forEach(function (s) {
      var item = document.createElement('div');
      item.className = 'tap-item';
      item.textContent = s.displayName + '（' + s.grade + '）';
      item.onclick = function () { selectStudent(s); };
      container.appendChild(item);
    });
  }

  // 生年月日認証は廃止したため、生徒選択後は確認画面を挟まず直接テスト一覧を取得する
  // （誤選択への対策は最終確認画面の生徒名強調表示で担保する、追加の1タップ確認は入れない）。
  function selectStudent(s) {
    state.selectedStudent = s;
    resetStudentDependentState_();
    document.getElementById('testsStudentLabel').textContent = s.displayName + ' さん';
    // CAREER-PRIVATE-EXAMS-2: 中3 on a registered classroom browser and on an 入力可 link of a server with the entry
    // (features.privateExamsEntry). Never on a 閲覧のみ link (the B3 link has its own screen).
    applyPrivateExamMenuButton_(s);
    // EXAM-GUIDANCE-STUDENT-VIEW / CAREER-TARGET-SCHOOLS-1: 中3 only. 「都立志望校を入力・確認する」 on a registered classroom
    // browser and on an 入力可 link; 「志望校を見る」 (read-only) on a 閲覧のみ link.
    applyCareerMenuButtons_(s);
    applyProvisionalMenuButton_(s); // CAREER-GRADES-3: 中3 on a registered classroom browser / an 入力可 link of a server with the entry
    var backToSearchBtn = document.getElementById('backToSearchBtn');
    if (backToSearchBtn) backToSearchBtn.hidden = isHomeMode_(); // SCORE-HOME-ACCESS-S3: no name search from a home link
    if (applyHomeReadOnlyMenu_()) return; // HOME-LINK-READ-ONLY: a home link only shows results (no entry list is loaded)
    loadAvailableTests();
    checkAverageInputMember_(); // 通常点数入力(loadAvailableTests)とは独立して並行実行する
  }

  // Phase 2B STEP 5: 学年平均入力担当者かどうかの判定。通常点数入力の可否には一切影響させない
  // （このAPI呼び出しが失敗・エラーになっても、loadAvailableTestsは独立して進行するため
  // 通常点数入力は引き続き利用できる。安全側として「担当者ボタンを出さない」に倒すだけ）。
  // AVG-BUTTON-LATEST (2026-12-10): 担当者でも、本人の学校・学年の「最新テスト」の学年平均が5教科すべて登録済みなら
  // ボタンを出さない。最新テスト = listAverageInputTests の先頭（サーバーが年度・学期の新しい順に並べる、入塾前点数は除外）。
  // 登録状況は getSchoolGradeAverage（学校・学年はサーバーが studentId から解決）だけで判定するので、他校・他学年・別テストの
  // 登録は影響しない。読込中・通信失敗・不明な応答は「未登録」と判定しない（ボタンは出さない。メニューに戻ると再確認する）。
  // 0点は登録済み（数値なら登録済み、null/空欄だけが未登録）。
  function checkAverageInputMember_() {
    var studentId = state.selectedStudent.studentId;
    var seq = ++averageStatusSeq_;
    var base = window.SCORE_APP_CONFIG.AVERAGE_API_BASE_URL;
    function stale() { return seq !== averageStatusSeq_ || !state.selectedStudent || state.selectedStudent.studentId !== studentId; }
    function showButton(show) {
      var averageButton = document.getElementById('showAverageInputBtn');
      if (averageButton) averageButton.hidden = !show;
    }
    ScoreApi.read('isAverageInputMember', { studentId: studentId }, base)
      .then(function (result) {
        // 判定結果が返ってくる前に生徒が切り替わっていたら、古い判定結果を反映しない。
        if (stale()) return;
        state.isAverageMember = !!(result && result.ok && result.isMember);
        showButton(false); // 担当者でも、最新テストの登録状況が分かるまでは出さない
        if (!state.isAverageMember) return;
        ScoreApi.read('listAverageInputTests', { studentId: studentId }, base).then(function (list) {
          if (stale()) return;
          if (!list || list.ok !== true || !Array.isArray(list.tests)) return; // 状況不明 → 出さない
          if (!list.tests.length) { showButton(true); return; } // 対象テストなし → 従来どおり（一覧で「ありません」と出る）
          var latest = list.tests[0];
          ScoreApi.read('getSchoolGradeAverage', { studentId: studentId, testId: latest.testId }, base).then(function (avg) {
            if (stale()) return;
            if (!avg || avg.ok !== true) return; // 状況不明 → 出さない
            showButton(averageMissingKeys_(avg.average).length > 0); // 未登録(null)・一部未登録 → 出す、全教科登録済み → 出さない
          });
        });
      });
  }

  function isAverageValue_(v) {
    return typeof v === 'number' && isFinite(v);
  }

  // 学年平均が未登録の教科（averageがnull＝まだ1教科も登録されていない場合は全教科）。
  function averageMissingKeys_(average) {
    return SUBJECT_KEYS.filter(function (key) { return !(average && isAverageValue_(average[key])); });
  }

  // HOME-LINK-READ-ONLY (2026-11-29): from a home link (#hs=) the menu is for checking results only. Shows the notice and
  // hides the entry parts (test entry list, grade-average / grade / private exam entry). On the normal URL it shows the
  // entry block again (so switching back to name selection restores it). Returns true in home mode.
  var HOME_READ_ONLY_HIDDEN_IDS_ = ['showAverageInputBtn', 'showGradeInputBtn', 'showPrivateExamsBtn', 'showCareerTargetsBtn'];
  // STUDENT-LINK-ENTRY (2026-11-29): only a 閲覧のみ link (the server said access 'view') gets the read-only menu. An
  // 入力・閲覧可 link gets the classroom's entry menu for the student's own records (without the name search / B3).
  function applyHomeReadOnlyMenu_() {
    var entryNotice = document.getElementById('homeEntryNotice');
    if (entryNotice) entryNotice.hidden = !(isHomeMode_() && homeCanEnter_());
    var homeMode = isHomeMode_() && !homeCanEnter_();
    var notice = document.getElementById('homeReadOnlyNotice');
    if (notice) notice.hidden = !homeMode;
    ['scoreEntryBlock', 'testList'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.hidden = homeMode;
    });
    var gradeBtn = document.getElementById('showGradeInputBtn');
    if (gradeBtn) gradeBtn.hidden = homeMode; // always shown on the normal URL (the other two are set by selectStudent)
    if (!homeMode) return false;
    HOME_READ_ONLY_HIDDEN_IDS_.forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.hidden = true;
    });
    state.availableTests = [];
    var list = document.getElementById('testList');
    if (list) list.innerHTML = '';
    showMessage('testsMessage', '', '');
    return true;
  }

  // ===== Step 2: 入力可能テスト一覧 =====

  // PERF-4C(案B): 応答が返ってくる前に別の生徒へ切り替わっていたら、古い結果を反映しない
  // （checkAverageInputMember_等、既存の他箇所と同じstaleガードの考え方。preload共有により
  // 応答到着までの時間が従来より延びる可能性があるため、このガードを新設する）。
  function applyAvailableTestsResult_(studentId, result) {
    if (!state.selectedStudent || state.selectedStudent.studentId !== studentId) return;
    if (!result.ok) {
      showMessage('testsMessage', '', result.error);
      return;
    }
    showMessage('testsMessage', '', '');
    state.availableTests = result.tests;
    renderTestList();
    // CAREER-PRIVATE-EXAMS-2 (seen in the isolated QA): the list may arrive after the student already opened another screen
    // from the menu (a student link shows the menu at once; 「メニューに戻る」 too). Only the name search (waiting for this
    // list) moves on to the menu; any other screen stays where the student is (the list is still updated behind it).
    if (state.currentStep === 'search' || state.currentStep === 'tests') goToStep('tests');
  }

  function loadAvailableTests() {
    showMessage('testsMessage', 'info', '読み込み中…');
    var studentId = state.selectedStudent.studentId;
    // PERF-4C(案B): 検索候補1位としてpreload済み/preload中の生徒を選んだ場合は、
    // 新規GETを発行せずpreloadの結果(または進行中のPromise)をそのまま使う。
    // 対象外・期限切れ・preload失敗時は、従来どおりの新規GETへ安全にfallbackする。
    var freshEntry = (topCandidatePreload_ && topCandidatePreload_.studentId === studentId && isTopCandidatePreloadFresh_(topCandidatePreload_)) ? topCandidatePreload_ : null;

    if (freshEntry && freshEntry.status === 'resolved') {
      applyAvailableTestsResult_(studentId, freshEntry.result);
      return;
    }
    if (freshEntry && freshEntry.status === 'pending') {
      freshEntry.promise.then(function (result) {
        applyAvailableTestsResult_(studentId, result);
      }, function () {
        ScoreApi.read('listAvailableTests', { studentId: studentId }).then(function (result) {
          applyAvailableTestsResult_(studentId, result);
        });
      });
      return;
    }
    ScoreApi.read('listAvailableTests', { studentId: studentId }).then(function (result) {
      applyAvailableTestsResult_(studentId, result);
    });
  }

  function renderTestList() {
    var container = document.getElementById('testList');
    container.innerHTML = '';
    if (!state.availableTests.length) {
      container.textContent = '現在入力できるテストはありません（提出済み、または入力期限を過ぎています）。';
      return;
    }
    state.availableTests.forEach(function (t) {
      var item = document.createElement('div');
      item.className = 'tap-item';
      // SCORE-EDIT-LOCK-S2: resubmit = a registered test the teacher allowed the student to enter again (once).
      item.textContent = t.testName + (t.resubmit ? '（先生の許可で修正）' : '');
      item.onclick = function () { selectTest(t); };
      container.appendChild(item);
    });
  }

  function selectTest(t) {
    state.selectedTest = t;
    document.getElementById('scoreLabel').textContent = state.selectedStudent.displayName + ' さん / ' + t.testName;
    SUBJECT_KEYS.forEach(function (key) {
      document.getElementById('s_' + key).value = '';
    });
    RANK_FIELDS.forEach(function (f) {
      document.getElementById(f.id).value = '';
    });
    showMessage('scoreMessage', '', '');
    goToStep('score');
  }

  // ===== Step 4: 5教科入力 =====

  function collectSubjects_() {
    var subjects = {};
    SUBJECT_KEYS.forEach(function (key) {
      subjects[key] = document.getElementById('s_' + key).value.trim();
    });
    return subjects;
  }

  // R3-Public: 学年順位（任意）。空欄はそのまま返す（未入力=null、Private側validateRankInput_と
  // 同じ扱い）。ここでのvalidationは送信前のUX補助であり、正本はサーバー側
  // （PublicApi.gs -> createScore -> validateRankInput_）が引き続き担う多層防御構成。
  function collectRanks_() {
    var ranks = {};
    RANK_FIELDS.forEach(function (f) {
      ranks[f.key] = document.getElementById(f.id).value.trim();
    });
    return ranks;
  }

  // クライアント側validationはUX用（早期に気づかせるためだけ）であり、正本はGAS側の
  // validateScoreInput_（全空欄拒否・非数値拒否・負数拒否）。100点超はここでも拒否しない
  // （既存の意図的仕様、配点が異なるテストに対応するため）。
  function goToConfirm() {
    var subjects = collectSubjects_();
    // STEP A: 生徒による新規登録は5科目すべて必須（UX用チェック、正本はサーバー側
    // validateStudentNewScoreInput_）。0点は入力済みとして扱う（=== ''のみ未入力判定）。
    var hasMissing = SUBJECT_KEYS.some(function (key) { return subjects[key] === ''; });
    if (hasMissing) {
      showMessage('scoreMessage', '', '5科目すべての点数を入力してください。');
      return;
    }
    var invalid = SUBJECT_KEYS.some(function (key) {
      return subjects[key] !== '' && (isNaN(Number(subjects[key])) || Number(subjects[key]) < 0);
    });
    if (invalid) {
      showMessage('scoreMessage', '', '点数は0以上の数値で入力してください。');
      return;
    }

    var ranks = collectRanks_();
    var invalidRank = RANK_FIELDS.some(function (f) {
      var v = ranks[f.key];
      if (v === '') return false;
      var n = Number(v);
      return isNaN(n) || !isFinite(n) || !Number.isInteger(n) || n <= 0;
    });
    if (invalidRank) {
      showMessage('scoreMessage', '', '学年順位は1以上の整数で入力してください（分からない教科は空欄のままでOKです）。');
      return;
    }
    showMessage('scoreMessage', '', '');

    state.pendingSubjects = subjects;
    state.pendingRanks = ranks;
    var total = 0;
    document.getElementById('c_student').textContent = state.selectedStudent.displayName;
    document.getElementById('c_test').textContent = state.selectedTest.testName;
    SUBJECT_KEYS.forEach(function (key) {
      var value = subjects[key];
      document.getElementById('c_' + key).textContent = value === '' ? '（未入力）' : value + '点';
      if (value !== '') total += Number(value);
    });
    document.getElementById('c_total').textContent = total + '点';

    // 順位は「1つ以上入力されている場合だけ」セクションごと表示し、入力された項目だけを並べる
    // （未入力の項目まで「未入力」と表示して確認画面を無駄に長くしない）。
    var rankRows = document.getElementById('c_rankRows');
    rankRows.innerHTML = '';
    var hasAnyRank = false;
    RANK_FIELDS.forEach(function (f) {
      var value = ranks[f.key];
      if (value === '') return;
      hasAnyRank = true;
      var row = document.createElement('div');
      row.className = 'summary-row';
      var labelSpan = document.createElement('span');
      labelSpan.textContent = f.label;
      var valueSpan = document.createElement('span');
      valueSpan.textContent = value + '位';
      row.appendChild(labelSpan);
      row.appendChild(valueSpan);
      rankRows.appendChild(row);
    });
    document.getElementById('c_rankSection').style.display = hasAnyRank ? 'block' : 'none';

    showMessage('confirmMessage', '', '');
    goToStep('confirm');
  }

  // ===== Step 5: 確認・送信 =====

  function submitScore() {
    var subjects = state.pendingSubjects;
    var ranks = state.pendingRanks || {};
    var btn = document.getElementById('submitScoreBtn');
    btn.disabled = true;
    showMessage('confirmMessage', 'info', '登録中…');

    var payload = {
      studentId: state.selectedStudent.studentId,
      testId: state.selectedTest.testId,
      english: subjects.english,
      math: subjects.math,
      science: subjects.science,
      social: subjects.social,
      japanese: subjects.japanese,
      englishRank: ranks.englishRank,
      mathRank: ranks.mathRank,
      scienceRank: ranks.scienceRank,
      socialRank: ranks.socialRank,
      japaneseRank: ranks.japaneseRank,
      totalRank: ranks.totalRank
    };
    // STALE-SAVE-GUARD (2026-11-30): a re-entry presents the teacher's permission it was shown (listAvailableTests grantedAt);
    // the server uses the permission only for that exact value, so a save prepared before a newer permission can't use it.
    if (state.selectedTest && state.selectedTest.resubmit && typeof state.selectedTest.grantedAt === 'string') payload.editGrantedAt = state.selectedTest.grantedAt;

    var submittingStudentId = payload.studentId;
    ScoreApi.post('submitStudentScore', payload).then(function (result) {
      btn.disabled = false;
      // SCORE-HISTORY-VIEW-1: 送信中に別の生徒へ切り替わっていたら、古い応答を新しい画面へ反映しない。
      if (!state.selectedStudent || state.selectedStudent.studentId !== submittingStudentId) return;
      if (!result.ok) {
        // 失敗時は完了画面へ進まない（期限切れ・重複・存在しない生徒・active=false・
        // test不存在・点数validation・通信失敗のいずれも確認画面に留まって再操作を促す）。
        showMessage('confirmMessage', '', result.error + '\n直し方が分からない場合は先生に伝えてください。');
        return;
      }

      var doneStudentName = state.selectedStudent.displayName;
      var doneTestName = state.selectedTest.testName;
      document.getElementById('doneStudent').textContent = doneStudentName;
      document.getElementById('doneTest').textContent = doneTestName;
      renderDoneFeedback_(result.feedback);
      renderDoneRelativeGrowth_(result.relativeGrowth);

      // SCORE-HISTORY-VIEW-1: 入力途中の値・取得済みの一覧は消すが、生徒は選んだまま完了画面を出す
      // （「メニューに戻る」で同じ生徒の総合メニューへ。「利用終了・生徒切替」は従来どおり全部消す）。
      finishSaveKeepingStudent_('done');
    });
  }

  // SCORE-HISTORY-VIEW-1: 保存成功後の共通処理。入力中・取得済みのデータはすべて消し（次の画面で古い値を出さない）、
  // 選択中の生徒（教室端末は検索で選んだ生徒、家庭用リンクはリンクの本人）だけを残して完了画面を出す。
  // 家庭用リンクでは「利用終了・生徒切替」を出さない（リンクの本人以外へは切り替えられないため）。
  function finishSaveKeepingStudent_(doneStep) {
    var student = state.selectedStudent;
    resetStudentDependentState_();
    state.selectedStudent = student;
    // 検索時に先読みしたテスト一覧は保存前の状態（いま保存したテストがまだ入力可能に見える）なので使わない。
    topCandidatePreload_ = null;
    // 点数・順位・学年平均点の入力欄も空にする（評定の入力欄はresetStudentDependentState_で消える）。
    SUBJECT_KEYS.forEach(function (key) {
      ['s_', 'avg_'].forEach(function (prefix) { var e = document.getElementById(prefix + key); if (e) e.value = ''; });
    });
    RANK_FIELDS.forEach(function (f) { var e = document.getElementById(f.id); if (e) e.value = ''; });
    var homeMode = isHomeMode_();
    ['doneExitBtn', 'avgDoneExitBtn', 'gradeDoneExitBtn', 'doneExitHint', 'avgDoneExitHint', 'gradeDoneExitHint'].forEach(function (id) {
      var b = document.getElementById(id);
      if (b) b.hidden = homeMode;
    });
    goToStep(doneStep);
  }

  // SCORE-HISTORY-VIEW-1: 完了画面の「メニューに戻る」。同じ生徒の総合メニュー（テスト一覧など）を最新の状態で開き直す。
  // 生徒が選ばれていなければ従来の最初の画面へ戻る（resetAll）。家庭用リンクはリンクの本人のメニューへ戻る。
  function backToStudentMenu() {
    if (isHomeMode_()) {
      if (returnToHomeStudent_()) return;
      resetAll();
      return;
    }
    var student = state.selectedStudent;
    if (!student) { resetAll(); return; }
    var testList = document.getElementById('testList');
    if (testList) testList.innerHTML = '';
    selectStudent(student);
    goToStep('tests');
  }

  // Phase 2A: 事実として確認できるプラスの成長だけを表示する（サーバー側で positive only
  // に絞り込み済みのfeedback配列をそのまま描画するだけ。0件なら何も追加表示しない＝
  // 完了メッセージのみになる。DOWN・平均比較・順位等は元々配列に含まれない）。
  // Phase 2D STEP 3: 完了画面(doneFeedback)と結果詳細画面(historyFeedback)の両方から
  // 同じ表示ロジックを使うため、描画先のcontainerIdだけを引数化した共通helperへ抽出した
  // （feedback selectionロジック自体はサーバー側のまま、ここではコピーしていない）。
  function renderFeedbackList_(containerId, feedback) {
    var container = document.getElementById(containerId);
    container.innerHTML = '';
    (feedback || []).forEach(function (item) {
      var el = document.createElement('div');
      el.className = 'feedback-item';
      el.textContent = item.text;
      container.appendChild(el);
    });
  }

  function renderDoneFeedback_(feedback) {
    renderFeedbackList_('doneFeedback', feedback);
  }

  // Phase 2C: 学年平均との相対成長（参考情報）。Phase 2Aのfeedbackとは完全に独立した
  // ブロックとして扱い、片方が0件・欠損でももう片方の表示には一切影響させない。
  // relativeGrowthはundefined/null（旧production@28・内部エラー時のfallback）の場合が
  // あり得るため、その場合と「比較可能な項目が1つもない場合」の両方でブロックごと非表示にする
  // （Phase 2Aの「0件なら何も追加表示しない」という既存方針をそのまま踏襲する。
  // 比較不能はネガティブな情報ではなく単に「まだ判断材料がない」だけなので、
  // その旨を説明するメッセージも出さない）。
  // Phase 2D STEP 3: 完了画面(doneRelativeGrowth)と結果詳細画面(historyRelativeGrowth)の
  // 両方から同じ表示ロジックを使うため、描画先のcontainerId/itemsContainerIdだけを引数化した
  // 共通helperへ抽出した（collectRelativeGrowthLines_・formatRelativeGrowthDiff_という
  // Phase 2Cの解釈ロジック自体は一切変更・複製せず、そのまま呼ぶだけ）。
  function renderRelativeGrowthList_(containerId, itemsContainerId, relativeGrowth) {
    var container = document.getElementById(containerId);
    var itemsContainer = document.getElementById(itemsContainerId);
    itemsContainer.innerHTML = '';

    var lines = collectRelativeGrowthLines_(relativeGrowth);
    if (!lines.length) {
      container.hidden = true;
      return;
    }
    lines.forEach(function (text) {
      var el = document.createElement('div');
      el.className = 'relative-growth-item';
      el.textContent = text; // XSS対策: 必ずtextContentを使う（innerHTML化しない）
      itemsContainer.appendChild(el);
    });
    container.hidden = false;
  }

  function renderDoneRelativeGrowth_(relativeGrowth) {
    renderRelativeGrowthList_('doneRelativeGrowth', 'doneRelativeGrowthItems', relativeGrowth);
  }

  // comparable:trueの項目（5教科合計・各科目）だけを表示対象として文字列化する。
  // ランキング・偏差値・順位には一切触れず、「学年平均との差が前回からどれだけ変化したか」
  // という数値（difference_change）のみを、悪化/下がった等の断定的な言葉を使わずに示す。
  // STEP RG-2: 「今回本人点と今回平均との差」(current_gap)を第一に表示する。前回データが
  // 欠損していても今回分の比較までは消さない（current_comparable===trueの行は必ず表示する）。
  // 前回との推移(gapChange/difference_change)は、前回も含めて比較可能(comparable===true)な
  // 場合だけ追加で括弧書きする。T0006本人点とT0002平均のような異なるテスト同士の比較や、
  // student_masterの現在学年による過去の無条件補完は、サーバー側(ScoreRelativeGrowthService.gs)
  // が一切行わない設計のため、ここでも行わない（取得したcurrent_gap/difference_changeを
  // そのまま文言化するだけ）。
  function collectRelativeGrowthLines_(relativeGrowth) {
    if (!relativeGrowth || typeof relativeGrowth !== 'object') return [];
    var lines = [];
    function pushLine(label, fact) {
      if (!fact || fact.current_comparable !== true) return; // current比較不可の行は表示しない
      // UI-AVG-1: 平均点を上回っている場合だけ表示する（同点・未満は非表示、代替文言も出さない）。
      // 表示文言(formatRelativeGrowthGap_)と同じ丸め処理(formatMagnitude_)で判定することで、
      // 「丸めると同点扱いになる値」が「学年平均と同じ」という文言で表示されてしまう事故を防ぐ
      // （表示の可否と表示文言の基準を一致させる）。
      if (typeof fact.current_gap !== 'number' || !isFinite(fact.current_gap)) return;
      if (formatMagnitude_(fact.current_gap).rounded <= 0) return;
      var text = label + '：' + formatRelativeGrowthGap_(fact.current_gap);
      // UP-ONLY (2026-12-10): 前回との推移は上がったときだけ括弧書きする（下がった・同じ・前回なしは何も付けない）。
      var change = fact.comparable === true ? formatRelativeGrowthChange_(fact.difference_change) : '';
      if (change) text += '（' + change + '）';
      lines.push(text);
    }
    pushLine('5教科合計', relativeGrowth.five_subject);
    var subjects = relativeGrowth.subjects;
    if (subjects) {
      SUBJECT_KEYS.forEach(function (key) { pushLine(SUBJECT_LABELS_[key], subjects[key]); });
    }
    return lines;
  }

  // 小数第1位までに丸め、末尾の".0"を除去した絶対値の文字列表現と符号を返す共通helper。
  // ±0.05未満は0扱い（誤差吸収）。current_gap/difference_changeはサーバー側の設計上
  // NaN/Infinityにならないが、万一の異常値でも画面を壊さないよう呼び出し側で防御する。
  function formatMagnitude_(value) {
    var rounded = Math.round(value * 10) / 10;
    if (Math.abs(rounded) < 0.05) rounded = 0;
    return { rounded: rounded, text: Math.abs(rounded).toFixed(1).replace(/\.0$/, '') };
  }

  // 今回本人点と今回平均との差（current_gap）の文言。正なら「学年平均よりX点上」、
  // 負なら「学年平均よりX点下」、0なら「学年平均と同じ」。
  function formatRelativeGrowthGap_(value) {
    if (typeof value !== 'number' || !isFinite(value)) return '学年平均と同じ';
    var m = formatMagnitude_(value);
    if (m.rounded === 0) return '学年平均と同じ';
    return '学年平均より' + m.text + '点' + (m.rounded > 0 ? '上' : '下');
  }

  // 前回との推移（difference_change）の文言。UP-ONLY (2026-12-10): 正（丸めて0.1以上）のときだけ「前回よりX点UP」。
  // 負・0・数値でない値は ''（DOWN・マイナス・「変化なし」は生徒向け画面に出さない）。
  function formatRelativeGrowthChange_(value) {
    if (typeof value !== 'number' || !isFinite(value)) return '';
    var m = formatMagnitude_(value);
    if (m.rounded <= 0) return '';
    return '前回より' + m.text + '点UP';
  }

  // ===== Phase 2D STEP 3: これまでの結果を見る（後日フィードバック） =====
  // 通常点数入力（生徒検索→テスト選択→点数入力→確認→保存）とは別画面・別stateとして扱う。
  // 本人確認画面は挟まない（Phase 2D STEP 1/2確定仕様どおり、氏名検索→生徒選択という
  // 既存Publicアプリのセキュリティ境界のまま）。Phase 2A/2Cの計算ロジックは一切複製せず、
  // 既存GET API（getScoreHistory/getScoreFeedback/getRelativeGrowth）が返した結果を
  // そのまま表示するだけに徹する。

  function showScoreHistory() {
    resetHistoryViews_(); // SCORE-HISTORY-VIEW-1: 開くたびに「テスト結果」タブから（内申点・平均は開いたときに最新を取得）
    document.getElementById('historyStudentLabel').textContent = state.selectedStudent.displayName + ' さん';
    showMessage('historyMessage', 'info', '読み込み中…');
    document.getElementById('historyList').innerHTML = '';
    clearEnrollmentSection_();
    var studentId = state.selectedStudent.studentId;
    // SCORE-HISTORY-ENROLLMENT: only the latest request may draw (a slower earlier answer, even for the same student, is dropped).
    var seq = ++historyLoadSeq_;
    // SCORE-HISTORY-VIEW-1: 取得中・取得失敗は、いま表示しているメニュー画面にも出す（以前は非表示の履歴画面にだけ出ていた）。
    if (document.getElementById('testsMessage')) showMessage('testsMessage', 'info', '結果を読み込み中…');
    ScoreApi.read('getScoreHistory', { studentId: studentId }).then(function (result) {
      // 取得結果が返ってくる前に生徒が切り替わっていたら、古い結果を反映しない。
      if (!state.selectedStudent || state.selectedStudent.studentId !== studentId) return;
      if (seq !== historyLoadSeq_) return;
      if (!result.ok) {
        showMessage('historyMessage', '', result.error);
        if (document.getElementById('testsMessage')) {
          showMessage('testsMessage', '', result.error + '\n結果を読み込めませんでした。もう一度「これまでの結果を見る」を押してください。');
        }
        return;
      }
      if (document.getElementById('testsMessage')) showMessage('testsMessage', '', '');
      showMessage('historyMessage', '', '');
      // APIが返した順序をそのまま使う（Public側で独自ソートしない、入塾前点数も
      // 特別扱いせず通常の履歴項目としてそのまま並べる）。
      state.scoreHistory = result.history;
      state.historyEnrollmentMarked = result.enrollmentMarked === true;
      renderScoreHistoryList_();
      goToStep('score-history');
    });
  }

  // SCORE-HISTORY-ENROLLMENT (2026-12-01): 入塾前の点数の欄を空にして隠す（生徒の切替・読み直しのたび）。
  function clearEnrollmentSection_() {
    state.historyEnrollmentMarked = false;
    var box = document.getElementById('enrollmentScores');
    if (box) box.innerHTML = '';
    var section = document.getElementById('enrollmentSection');
    if (section) section.hidden = true;
  }

  var ENROLLMENT_NONE_TEXT_ = '入塾前の点数はまだ登録されていません。';

  // 入塾前点数（サーバーの is_enrollment）は「入塾前の点数」の欄にだけ、ほかのテストは従来の一覧にだけ出す（同じ記録を2回出さない）。
  // 印を付けない古いサーバーの応答（enrollmentMarked なし）では欄を出さず、従来どおり全件を1つの一覧に並べる。
  function renderScoreHistoryList_() {
    var container = document.getElementById('historyList');
    container.innerHTML = '';
    var HV = window.ScoreHistoryView;
    var split = HV ? HV.splitEnrollmentHistory(state.scoreHistory, state.historyEnrollmentMarked) : { enrollment: null, others: state.scoreHistory };
    var section = document.getElementById('enrollmentSection');
    var box = document.getElementById('enrollmentScores');
    if (section && box && split.enrollment) {
      box.innerHTML = '';
      if (!split.enrollment.length) {
        var none = document.createElement('div');
        none.className = 'hint';
        none.textContent = ENROLLMENT_NONE_TEXT_;
        box.appendChild(none);
      }
      split.enrollment.forEach(function (entry) { box.appendChild(HV.buildEnrollmentCard(document, entry)); });
      section.hidden = false;
    } else {
      split = { enrollment: null, others: state.scoreHistory };
      if (section) section.hidden = true;
    }
    if (!split.others.length) {
      container.textContent = split.enrollment && split.enrollment.length ? 'ほかのテストの結果はまだありません。' : 'まだ登録された結果はありません。';
      return;
    }
    split.others.forEach(function (entry) {
      var item = document.createElement('div');
      item.className = 'tap-item';
      // five_subject_totalがnullの場合（5教科揃っていない）は合計を表示しない。
      item.textContent = (typeof entry.five_subject_total === 'number')
        ? entry.test_name + '（5教科合計：' + entry.five_subject_total + '点）'
        : entry.test_name;
      item.onclick = function () { selectHistoryEntry_(entry); };
      container.appendChild(item);
    });
  }

  // 0点は"0点"、null/未入力は"—"（0点扱いにしない）。科目・5教科合計の両方で使う共通format。
  function formatHistoryPointValue_(value) {
    return (typeof value === 'number') ? String(value) + '点' : '—';
  }

  // 基本点数は履歴一覧の取得結果からそのまま即時表示する（追加APIを呼ばない）。
  // Phase 2A feedback / Phase 2C relative growthは、この後で独立して追加取得する
  // （片方が失敗しても基本点数の表示は消さない。Gate H方針）。
  function selectHistoryEntry_(entry) {
    state.selectedHistoryEntry = entry;
    clearHistoryDetailDisplay_();

    document.getElementById('hd_test').textContent = entry.test_name;
    SUBJECT_KEYS.forEach(function (key) {
      document.getElementById('hd_' + key).textContent = formatHistoryPointValue_(entry[key]);
    });
    document.getElementById('hd_total').textContent = formatHistoryPointValue_(entry.five_subject_total);
    fillHistoryRankInputs_(entry);
    showMessage('hdRankMessage', '', '');
    applyHistoryRankLock_(entry, true);

    goToStep('score-history-detail');
    fetchHistoryFeedback_(entry.test_id);
    fetchHistoryRelativeGrowth_(entry.test_id);
  }

  // STEP B: 既存順位があれば現在値を入力欄へ、未登録(null)なら空欄にする。
  function fillHistoryRankInputs_(entry) {
    HISTORY_RANK_FIELDS.forEach(function (f) {
      var value = entry[f.snakeKey];
      document.getElementById(f.id).value = (typeof value === 'number') ? String(value) : '';
    });
  }

  // SCORE-EDIT-LOCK-S2: a rank that is already registered can't be changed by the student (blank ones can still be
  // entered later). With the teacher's permission (entry.edit_granted) everything is editable once. The server enforces
  // the same rule; this only avoids showing inputs that would be rejected.
  var EDIT_LOCKED_HINT_ = '修正が必要な場合は先生に伝えてください。';
  var HISTORY_RANK_HINT_ENTRY_ = '学年順位（任意・分かる教科だけ入力・訂正してください）';
  var HISTORY_RANK_HINT_VIEW_ = '学年順位（登録されている順位です。空欄はまだ登録されていません）';
  function applyHistoryRankLock_(entry, showHint) {
    // HOME-LINK-READ-ONLY: from a 閲覧のみ link the ranks are shown only (every input disabled, no save button, no edit hint).
    // STUDENT-LINK-ENTRY: an 入力・閲覧可 link follows the classroom's rules below (blank ranks can be filled, S2 lock).
    var rankHint = document.getElementById('historyRankHint');
    if (isHomeMode_() && !homeCanEnter_()) {
      if (rankHint) rankHint.textContent = HISTORY_RANK_HINT_VIEW_;
      HISTORY_RANK_FIELDS.forEach(function (f) { document.getElementById(f.id).disabled = true; });
      document.getElementById('saveHistoryRankBtn').hidden = true;
      if (showHint) showMessage('hdRankMessage', '', '');
      return;
    }
    if (rankHint) rankHint.textContent = HISTORY_RANK_HINT_ENTRY_;
    var granted = !!(entry && entry.edit_granted === true);
    var allFilled = true;
    HISTORY_RANK_FIELDS.forEach(function (f) {
      var filled = typeof entry[f.snakeKey] === 'number';
      if (!filled) allFilled = false;
      document.getElementById(f.id).disabled = filled && !granted;
    });
    var btn = document.getElementById('saveHistoryRankBtn');
    btn.hidden = allFilled && !granted;
    if (!showHint) return;
    if (granted) showMessage('hdRankMessage', 'info', '先生の許可で、登録済みの順位も修正できます（保存すると元に戻ります）。');
    else if (allFilled) showMessage('hdRankMessage', 'info', '学年順位は登録済みです。' + EDIT_LOCKED_HINT_);
    else if (HISTORY_RANK_FIELDS.some(function (f) { return typeof entry[f.snakeKey] === 'number'; })) {
      showMessage('hdRankMessage', 'info', '登録済みの順位は変更できません（空欄の教科だけ入力できます）。' + EDIT_LOCKED_HINT_);
    }
  }

  // Phase 2A feedbackの後日取得。renderDoneFeedback_と同じrenderFeedbackList_を再利用するだけで、
  // feedback selectionロジック自体はサーバー側（buildPositiveScoreFeedback_）のまま。
  // 失敗時はfeedbackブロックを単に空のままにする（完了画面の「0件なら何も追加表示しない」と同じ扱い）。
  function fetchHistoryFeedback_(testId) {
    var studentId = state.selectedStudent.studentId;
    ScoreApi.read('getScoreFeedback', { studentId: studentId, testId: testId }).then(function (result) {
      // 応答が返る前に別の生徒・別のテストへ切り替わっていたら反映しない（stale防止）。
      if (!state.selectedStudent || state.selectedStudent.studentId !== studentId) return;
      if (!state.selectedHistoryEntry || state.selectedHistoryEntry.test_id !== testId) return;
      renderFeedbackList_('historyFeedback', result.ok ? result.feedback : []);
    });
  }

  // Phase 2C relative growthの後日取得。renderDoneRelativeGrowth_と同じrenderRelativeGrowthList_を
  // 再利用するだけで、比較ロジック自体はサーバー側（computeScoreRelativeGrowthFacts_）のまま。
  // 失敗時はrelativeGrowthブロックを非表示のままにする（完了画面のundefined/null時と同じ扱い）。
  function fetchHistoryRelativeGrowth_(testId) {
    var studentId = state.selectedStudent.studentId;
    ScoreApi.read('getRelativeGrowth', { studentId: studentId, testId: testId }).then(function (result) {
      if (!state.selectedStudent || state.selectedStudent.studentId !== studentId) return;
      if (!state.selectedHistoryEntry || state.selectedHistoryEntry.test_id !== testId) return;
      renderRelativeGrowthList_('historyRelativeGrowth', 'historyRelativeGrowthItems', result.ok ? result.relativeGrowth : null);
      renderHistoryAverageComparison_(state.selectedHistoryEntry, result.ok ? result.relativeGrowth : null);
    });
  }

  // SCORE-HISTORY-VIEW-1: 結果詳細の「学年平均点との比較」（自分・学年平均点・差）。比較できる教科が1つも無い・
  // 取得失敗のときはブロックごと出さない（上の「参考：学年平均との比較」の既存表示はそのまま）。
  function renderHistoryAverageComparison_(entry, relativeGrowth) {
    var box = document.getElementById('historyAverageComparison');
    var tableHost = document.getElementById('historyAverageComparisonTable');
    var HV = window.ScoreHistoryView;
    if (!box || !tableHost || !HV) return;
    tableHost.innerHTML = '';
    var rows = HV.averageComparisonRows(entry, relativeGrowth);
    if (!relativeGrowth || !HV.hasAnyAverage(rows)) { box.hidden = true; return; }
    tableHost.appendChild(HV.buildAverageComparison(document, rows));
    box.hidden = false;
  }

  // ===== SCORE-HISTORY-VIEW-1: 「これまでの結果」の3区分（テスト結果・内申点・学年平均点） =====
  // 表示だけの追加で、書き込みは一切しない（S2の再編集許可も消費しない）。使うのは既存の読み取りactionだけ
  // （listGradeHistory・getRelativeGrowth。教室端末キー／家庭用リンクの本人限定はapi.js・サーバー側のまま）。
  function showHistoryTab(name) {
    if (name !== 'tests' && name !== 'grades' && name !== 'averages') return;
    if (!state.selectedStudent) return;
    historyViewSeq_ += 1; // 前のタブの読み込み中の応答は捨てる
    state.historyTab = name;
    applyHistoryTabDisplay_();
    if (name === 'grades') loadGradeHistoryView_();
    if (name === 'averages') renderAverageHistoryList_();
  }

  function isHistoryViewCurrent_(seq, studentId, tab) {
    return seq === historyViewSeq_ && state.historyTab === tab && !!state.selectedStudent && state.selectedStudent.studentId === studentId;
  }

  // 内申点（全学年）。登録済みの前期・後期の評定を年度×学年ごとに表示する。取得失敗は「未登録」と言わない。
  function loadGradeHistoryView_() {
    var list = document.getElementById('gradeHistoryList');
    var HV = window.ScoreHistoryView;
    if (!list) return;
    list.innerHTML = '';
    if (!HV) { showMessage('gradeHistoryMessage', '', '内申点を表示できませんでした。ページを開き直してください。'); return; }
    var seq = historyViewSeq_;
    var studentId = state.selectedStudent.studentId;
    showMessage('gradeHistoryMessage', 'info', '読み込み中…');
    ScoreApi.read('listGradeHistory', { studentId: studentId }).then(function (result) {
      if (!isHistoryViewCurrent_(seq, studentId, 'grades')) return;
      if (!result || !result.ok) {
        showMessage('gradeHistoryMessage', '', ((result && result.error) || '読み込めませんでした。') + '\nもう一度「内申点」を押してください。直らない場合は先生に伝えてください。');
        return;
      }
      var groups = HV.groupGradeRecords(result.history);
      if (!groups.length) {
        showMessage('gradeHistoryMessage', '', 'まだ登録された内申点はありません。');
        return;
      }
      showMessage('gradeHistoryMessage', '', '');
      groups.forEach(function (g) { list.appendChild(HV.buildGradeGroupCard(document, g)); });
      var note = document.createElement('div');
      note.className = 'hint';
      note.textContent = '合計は、その教科がすべて登録されているときだけ表示します。増減は同じ年度・学年の前期→後期です。';
      list.appendChild(note);
    });
  }

  // 学年平均点（SCORE-SCHOOL-AVERAGE-VIEW）。本人の点数が登録済みのテストだけ、登録済みの学年平均点をサーバー
  // （listStudentSchoolAverages）から読む（2026-11-29: 点数未登録のテストは一覧に出さない）。どの学校・学年の平均かは
  // サーバーが点数の記録（受験時点の学校・学年）で決める。差は本人点と平均の両方がある教科だけ（未入力は「—」、0にしない）。
  var schoolAverageItems_ = [];
  // SCORE-SCHOOL-AVERAGE-VIEW: which record the server used to confirm the school / grade at the time of the test.
  var SCHOOL_AVERAGE_BASIS_TEXT_ = {
    SCORE_SNAPSHOT: '（学校・学年は、この点数を登録したときの記録で確認しました）'
  };

  function renderAverageHistoryList_() {
    var list = document.getElementById('averageHistoryList');
    var detail = document.getElementById('averageHistoryDetail');
    if (!list || !state.selectedStudent) return;
    list.innerHTML = '';
    if (detail) detail.innerHTML = '';
    schoolAverageItems_ = [];
    var seq = historyViewSeq_;
    var studentId = state.selectedStudent.studentId;
    showMessage('averageHistoryMessage', 'info', '読み込み中…');
    ScoreApi.read('listStudentSchoolAverages', { studentId: studentId }).then(function (result) {
      if (!isHistoryViewCurrent_(seq, studentId, 'averages')) return;
      if (!result || !result.ok || !Array.isArray(result.tests)) {
        showMessage('averageHistoryMessage', '', ((result && result.error) || '読み込めませんでした。') + '\nもう一度「学年平均点」を押してください。直らない場合は先生に伝えてください。');
        return;
      }
      schoolAverageItems_ = result.tests;
      if (!result.tests.length) {
        showMessage('averageHistoryMessage', '', 'まだ表示できる学年平均点はありません（点数を登録したテストだけ表示します）。');
        return;
      }
      showMessage('averageHistoryMessage', '', '');
      result.tests.forEach(function (item) {
        var row = document.createElement('div');
        row.className = 'tap-item';
        var suffix = item.status === 'OK' ? '' : (item.status === 'UNRESOLVED' ? '（対象を確認できません）' : '（未登録）');
        row.textContent = item.test_name + suffix;
        row.onclick = function () { selectAverageHistoryEntry_(item); };
        list.appendChild(row);
      });
    });
  }

  function selectAverageHistoryEntry_(item) {
    var detail = document.getElementById('averageHistoryDetail');
    var HV = window.ScoreHistoryView;
    if (!detail || !state.selectedStudent) return;
    detail.innerHTML = '';
    if (!HV) { showMessage('averageHistoryMessage', '', '学年平均点を表示できませんでした。ページを開き直してください。'); return; }
    var title = document.createElement('div');
    title.className = 'view-card-title';
    title.textContent = item.test_name;
    detail.appendChild(title);
    if (item.status === 'UNRESOLVED') {
      showMessage('averageHistoryMessage', '', item.test_name + 'は、対象の学校・学年を確認できません。');
      return;
    }
    if (item.status !== 'OK' || !item.average) {
      showMessage('averageHistoryMessage', '', item.test_name + 'の学年平均点は未登録です。');
      return;
    }
    var own = state.scoreHistory.filter(function (e) { return e.test_id === item.test_id; })[0] || null;
    showMessage('averageHistoryMessage', '', '');
    detail.appendChild(HV.buildAverageComparison(document, HV.registeredAverageRows(own, item.average)));
    var note = document.createElement('div');
    note.className = 'hint';
    note.textContent = '学年平均点は、そのテストを受けたときの学校・学年の平均です。点数・平均が未登録の教科は「—」です。' +
      (SCHOOL_AVERAGE_BASIS_TEXT_[item.basis] || '');
    detail.appendChild(note);
  }

  // STEP B: 学年順位の後追い入力・訂正の保存。点数5科目は一切再送信しない
  // （payloadに含めない＝サーバー側updateScoreRankも点数列には触れない既存設計）。
  // クライアント側validationはgoToConfirmの順位validationと同じルール（UX用、正本はサーバー側
  // validateRankInput_）。保存中は二重送信防止のためボタンをdisabledにする。
  function saveHistoryRank_() {
    var ranks = {};
    HISTORY_RANK_FIELDS.forEach(function (f) {
      ranks[f.key] = document.getElementById(f.id).value.trim();
    });
    var invalidRank = HISTORY_RANK_FIELDS.some(function (f) {
      var v = ranks[f.key];
      if (v === '') return false;
      var n = Number(v);
      return isNaN(n) || !isFinite(n) || !Number.isInteger(n) || n <= 0;
    });
    if (invalidRank) {
      showMessage('hdRankMessage', '', '学年順位は1以上の整数で入力してください（分からない教科は空欄のままでOKです）。');
      return;
    }

    var studentId = state.selectedStudent.studentId;
    var testId = state.selectedHistoryEntry.test_id;
    var btn = document.getElementById('saveHistoryRankBtn');
    btn.disabled = true;
    showMessage('hdRankMessage', 'info', '保存中…');

    var payload = {
      studentId: studentId,
      testId: testId,
      englishRank: ranks.englishRank,
      mathRank: ranks.mathRank,
      scienceRank: ranks.scienceRank,
      socialRank: ranks.socialRank,
      japaneseRank: ranks.japaneseRank,
      totalRank: ranks.totalRank
    };
    // STALE-SAVE-GUARD: present the permission shown on this history entry (getScoreHistory edit_granted_at), if any.
    var shownEntry = state.selectedHistoryEntry;
    if (shownEntry && shownEntry.edit_granted === true && typeof shownEntry.edit_granted_at === 'string') payload.editGrantedAt = shownEntry.edit_granted_at;

    ScoreApi.post('saveScoreRank', payload).then(function (result) {
      btn.disabled = false;
      // 応答が返る前に別の生徒・別のテストへ切り替わっていたら反映しない（fetchHistoryFeedback_等と同じstale防止）。
      if (!state.selectedStudent || state.selectedStudent.studentId !== studentId) return;
      if (!state.selectedHistoryEntry || state.selectedHistoryEntry.test_id !== testId) return;

      if (!result.ok) {
        showMessage('hdRankMessage', '', result.error + '\n直し方が分からない場合は先生に伝えてください。');
        return;
      }

      // 保存成功後、サーバーが返した最新値(result.history)を正本として画面・stateへ反映する
      // （O-1/O-2で起きた「保存後に再取得されず古い表示が残る」問題の再発を防ぐため、
      // 別途GETし直すのではなく、この保存レスポンス自体を正本として使う設計）。
      // feedback/relative growthブロックには一切触れない（不必要に消したり再取得しない）。
      state.selectedHistoryEntry = result.history;
      var idx = state.scoreHistory.findIndex(function (e) { return e.test_id === testId; });
      if (idx !== -1) state.scoreHistory[idx] = result.history;
      fillHistoryRankInputs_(result.history);
      applyHistoryRankLock_(result.history, false); // S2: saved values are locked again (a permission is used up)
      showMessage('hdRankMessage', 'success', '学年順位を保存しました。');
    });
  }

  function backToTestsFromHistory() {
    resetHistoryViews_(); // SCORE-HISTORY-VIEW-1: 読み込み中の内申点・平均の応答を捨てる
    // 通常テスト一覧はstateに残っているため再取得しない（backToTestsFromAverageと同じ考え方）。
    renderTestList();
    goToStep('tests');
  }

  function backToScoreHistory() {
    // 取得済みの履歴一覧はstateに残っているため再取得しない（backToAverageTestsと同じ考え方）。
    renderScoreHistoryList_();
    goToStep('score-history');
  }

  // ===== Phase 2B STEP 5: 学年平均入力 =====
  // 通常点数入力（生徒検索→テスト選択→点数入力→確認→保存）とは別state・別画面として扱う。
  // 「学年平均を登録する」ボタン（担当者のみ表示、checkAverageInputMember_参照）から入る。

  function showAverageInputTests() {
    document.getElementById('avgTestsStudentLabel').textContent = state.selectedStudent.displayName + ' さん';
    showMessage('avgTestsMessage', 'info', '読み込み中…');
    document.getElementById('avgTestList').innerHTML = '';
    ScoreApi.read('listAverageInputTests', { studentId: state.selectedStudent.studentId }, window.SCORE_APP_CONFIG.AVERAGE_API_BASE_URL)
      .then(function (result) {
        if (!result.ok) {
          showMessage('avgTestsMessage', '', result.error);
          return;
        }
        showMessage('avgTestsMessage', '', '');
        // 入塾前点数の除外・入力期限の扱いはすべてサーバー(listAverageInputTests)の判断に従う。
        // クライアント側で再度term/deadlineを判定・フィルタしない。
        state.averageAvailableTests = result.tests;
        renderAverageTestList_();
        goToStep('avg-tests');
      });
  }

  function renderAverageTestList_() {
    var container = document.getElementById('avgTestList');
    container.innerHTML = '';
    if (!state.averageAvailableTests.length) {
      container.textContent = '現在、学年平均を登録できるテストはありません。';
      return;
    }
    state.averageAvailableTests.forEach(function (t) {
      var item = document.createElement('div');
      item.className = 'tap-item';
      item.textContent = t.testName;
      item.onclick = function () { selectAverageTest_(t); };
      container.appendChild(item);
    });
  }

  // テストを選ぶと、既存の学年平均(getSchoolGradeAverage)を取得してフォームへ初期表示する。
  // これにより同じ画面でCREATE（未登録→新規入力）とUPDATE（既存値を修正）の両方を扱える。
  // 既存平均の取得に失敗しても空欄のまま入力を継続できるようにする（保存自体は妨げない）。
  // AVG-BUTTON-LATEST (2026-12-10): 入力欄は登録状況を読み込めるまで入力できない。登録済みの教科は変更できない
  // （値を表示して入力不可）、未登録の教科だけ入力できる。読み込みに失敗したら、どの欄も入力できず確認へ進めない
  // （失敗を「未登録」とみなして空欄で出すと、登録済みの平均を空欄で上書きしかねないため）。
  function resetAverageFormStatus_() {
    averageFormSeq_ += 1;
    state.averageFormReady = false;
    state.averageRegistered = {};
    SUBJECT_KEYS.forEach(function (key) {
      var e = document.getElementById('avg_' + key);
      if (e) e.disabled = false;
    });
  }

  function selectAverageTest_(t) {
    state.averageSelectedTest = t;
    // STEP C: 取得前はnull(=「まだレコードが存在しないはず」)にしておく。取得が失敗した場合
    // もnullのままとなり、保存時にサーバー側がそれを基準に競合判定する（実際に既存レコードが
    // あればCONFLICTとして安全側に拒否される。無言の上書きより安全なfail-safe）。
    state.averageExpectedUpdatedAt = null;
    resetAverageFormStatus_();
    var seq = averageFormSeq_;
    var studentId = state.selectedStudent.studentId;
    document.getElementById('avgFormLabel').textContent = t.testName;
    SUBJECT_KEYS.forEach(function (key) {
      var e = document.getElementById('avg_' + key);
      e.value = '';
      e.disabled = true; // 読込中は入力させない
    });
    showMessage('avgFormMessage', 'info', '既存の平均を確認中…');
    goToStep('avg-form');

    ScoreApi.read('getSchoolGradeAverage', { studentId: studentId, testId: t.testId }, window.SCORE_APP_CONFIG.AVERAGE_API_BASE_URL)
      .then(function (result) {
        // 取得結果が返ってくる前に選択テスト・生徒が切り替わっていたら反映しない。
        if (seq !== averageFormSeq_ || !state.averageSelectedTest || state.averageSelectedTest.testId !== t.testId) return;
        if (!state.selectedStudent || state.selectedStudent.studentId !== studentId) return;
        if (!result || result.ok !== true) {
          showMessage('avgFormMessage', '', ((result && result.error) ? result.error + '\n' : '') +
            '登録済みの平均点を確認できませんでした。「戻る」を押して、もう一度テストを選んでください。');
          return; // 入力欄は入力不可のまま、確認へ進めない
        }
        var avg = result.average; // null = このテストの平均はまだ1教科も登録されていない
        state.averageExpectedUpdatedAt = avg ? avg.updated_at : null;
        var registered = {};
        SUBJECT_KEYS.forEach(function (key) {
          // サーバーはnull(未登録科目)または数値を返す。nullを"0"等へ変換しない。0は登録済み。
          var value = avg ? avg[key] : null;
          var e = document.getElementById('avg_' + key);
          if (isAverageValue_(value)) {
            registered[key] = value;
            e.value = String(value);
            e.disabled = true;
          } else {
            e.value = '';
            e.disabled = false;
          }
        });
        state.averageRegistered = registered;
        state.averageFormReady = true;
        var missing = averageMissingKeys_(avg);
        if (!missing.length) {
          showMessage('avgFormMessage', 'info', 'このテストの学年平均は、すべての教科が登録済みです。');
        } else if (missing.length < SUBJECT_KEYS.length) {
          showMessage('avgFormMessage', 'info', '登録済みの教科は変更できません。まだ登録されていない教科だけ入力してください。');
        } else {
          showMessage('avgFormMessage', '', '');
        }
      });
  }

  function collectAverageSubjects_() {
    var subjects = {};
    SUBJECT_KEYS.forEach(function (key) {
      subjects[key] = document.getElementById('avg_' + key).value.trim();
    });
    return subjects;
  }

  // クライアント側validationはUX用のみ。正本はGAS側のvalidateAverageInput_
  // （全空欄拒否・非数値拒否・負数拒否・NaN/Infinity拒否）。上限は追加しない（既存点数入力と同じ方針）。
  // 空欄("")はここで一切Number()化しない。"" のまま送信し、サーバー側でnull/0を区別させる
  // （Number("")===0という罠を避けるため、クライアントは文字列のまま持ち回るだけに徹する）。
  function goToAverageConfirm() {
    // AVG-BUTTON-LATEST: 登録状況を読み込めていなければ進めない。登録済みの教科は登録済みの値をそのまま送る
    // （空欄で送ると保存済みの平均が消えるため。値は変わらない）。入力できるのは未登録の教科だけ。
    if (!state.averageFormReady) {
      showMessage('avgFormMessage', '', '登録済みの平均点を確認できていません。「戻る」を押して、もう一度テストを選んでください。');
      return;
    }
    var registered = state.averageRegistered || {};
    var subjects = collectAverageSubjects_();
    SUBJECT_KEYS.forEach(function (key) {
      if (Object.prototype.hasOwnProperty.call(registered, key)) subjects[key] = String(registered[key]);
    });
    var hasAny = SUBJECT_KEYS.some(function (key) {
      return !Object.prototype.hasOwnProperty.call(registered, key) && subjects[key] !== '';
    });
    if (!hasAny) {
      showMessage('avgFormMessage', '', Object.keys(registered).length
        ? (Object.keys(registered).length === SUBJECT_KEYS.length ? 'このテストの学年平均は、すべての教科が登録済みです。' : 'まだ登録されていない教科の平均点を入力してください。')
        : '少なくとも1教科の平均点を入力してください。');
      return;
    }
    var invalid = SUBJECT_KEYS.some(function (key) {
      return subjects[key] !== '' && (isNaN(Number(subjects[key])) || Number(subjects[key]) < 0);
    });
    if (invalid) {
      showMessage('avgFormMessage', '', '平均点は0以上の数値で入力してください。');
      return;
    }
    showMessage('avgFormMessage', '', '');

    state.averagePendingSubjects = subjects;
    document.getElementById('avgc_test').textContent = state.averageSelectedTest.testName;
    SUBJECT_KEYS.forEach(function (key) {
      var value = subjects[key];
      var done = Object.prototype.hasOwnProperty.call(registered, key);
      document.getElementById('avgc_' + key).textContent = value === '' ? '（未入力）' : value + '点' + (done ? '（登録済み）' : '');
    });
    // five_subject_totalは保存値ではなく派生値のため、部分入力時に合計を作って表示しない
    // （STEP 5では確認画面に合計行を設けない）。
    showMessage('avgConfirmMessage', '', '');
    goToStep('avg-confirm');
  }

  function saveAverageScore() {
    var subjects = state.averagePendingSubjects;
    var btn = document.getElementById('submitAverageBtn');
    btn.disabled = true;
    showMessage('avgConfirmMessage', 'info', '登録中…');

    // 保存先の特定はstudentId+testIdのみ。school_id/gradeはクライアントから送らない
    // （サーバー側でstudentIdから毎回再解決する設計、AverageInputService.gs参照）。
    // STEP C: expectedUpdatedAtを必ず含める(nullも明示的に送る)。複数の平均点担当者が
    // 同時に同じschool×grade×testを編集しても、古い画面からの保存が無言で最新値を
    // 上書きしないようにするための楽観的ロック。
    var payload = {
      studentId: state.selectedStudent.studentId,
      testId: state.averageSelectedTest.testId,
      english: subjects.english,
      math: subjects.math,
      science: subjects.science,
      social: subjects.social,
      japanese: subjects.japanese,
      expectedUpdatedAt: state.averageExpectedUpdatedAt
    };

    var savingStudentId = payload.studentId;
    ScoreApi.post('saveSchoolGradeAverage', payload, window.SCORE_APP_CONFIG.AVERAGE_API_BASE_URL).then(function (result) {
      btn.disabled = false;
      // SCORE-HISTORY-VIEW-1: 保存中に別の生徒へ切り替わっていたら反映しない。
      if (!state.selectedStudent || state.selectedStudent.studentId !== savingStudentId) return;
      if (!result.ok) {
        // STEP C: 競合(CONFLICT)の場合は、古い値のまま突き進ませず最新データを自動で
        // 読み直す（selectAverageTest_を再利用し、expectedUpdatedAtも最新化される）。
        // ユーザーは入力画面に戻り、最新値を確認してから編集・保存し直す。
        if (result.errorCode === 'CONFLICT') {
          showMessage('avgConfirmMessage', '', result.error);
          selectAverageTest_(state.averageSelectedTest);
          return;
        }
        // それ以外の失敗（権限なし・対象外テスト・validation失敗・通信失敗）は既存どおり
        // 確認画面に留まって再操作を促す（通常点数入力のsubmitScoreと同じ方針）。
        showMessage('avgConfirmMessage', '', result.error + '\n直し方が分からない場合は先生に伝えてください。');
        return;
      }

      document.getElementById('avgDoneTest').textContent = state.averageSelectedTest.testName;
      // SCORE-HISTORY-VIEW-1: 平均入力のstate・入力値は消し（resetStudentDependentState_）、生徒は選んだまま完了画面へ。
      finishSaveKeepingStudent_('avg-done');
    });
  }

  function backToTestsFromAverage() {
    // 通常テスト一覧はstateに残っているため再取得しない（backToTestsと同じ考え方）。
    renderTestList();
    goToStep('tests');
  }

  function backToAverageTests() {
    renderAverageTestList_();
    goToStep('avg-tests');
  }

  function backToAverageForm() {
    // 入力欄の値には触れない（修正時に再入力を不要にするため、backToScoreと同じ方針）。
    goToStep('avg-form');
  }

  // ===== STUDENT-GRADE-9SUBJECT-PUBLIC-UI-IMPL-1: 内申点（9教科評定）入力 =====
  // 通常点数入力・学年平均入力・結果履歴のいずれとも別画面・別stateとして扱う。本人確認は
  // 既存の氏名検索→生徒選択のまま（追加のPIN等は導入しない）。
  //
  // GATE6: 保存前の確認画面では9教科の入力値のみ表示し、素内申/換算内申/参考300点換算は
  // 保存成功後のサーバー応答(record)を正本として表示する。GradeCalc.gsの計算ロジックを
  // クライアント側で複製しない方式（複製する場合に必須となる「計算仕様の差異検出テスト」の
  // 新設という複雑化を避けるため、GATE6が許容する簡易方式を採用した）。

  function showGradeInput() {
    document.getElementById('gradeSelectStudentLabel').textContent = state.selectedStudent.displayName + ' さん';
    showMessage('gradeSelectMessage', '', '');
    goToStep('grade-select');
  }

  function backToTestsFromGrade() {
    renderTestList();
    goToStep('tests');
  }

  // GATE4: 通信失敗時は未登録とみなさない。取得エラーとrecord=nullを明確に区別し、取得エラー時は
  // state.gradeInput.fetched=falseのままにする（expectedRevision=0での新規保存を許可しない）。
  // errorMessageElIdは呼び出し元の画面に応じてエラー表示先を切り替えるための引数（grade-select
  // からの初回取得とgrade-confirmからの再取得(recheckGradeSaveStatus)の両方で共有するため）。
  // callback(ok)のokがtrueのときだけ呼び出し元は次の画面へ進んでよい。
  function fetchGradeHistory_(year, gradeLevel, term, errorMessageElId, callback) {
    var studentId = state.selectedStudent.studentId;
    ScoreApi.read('getGradeHistory', { studentId: studentId, year: year, grade: gradeLevel, term: term }).then(function (result) {
      // 応答が返る前に別の生徒へ切り替わっていたら反映しない（既存の他箇所と同じstale防止）。
      if (!state.selectedStudent || state.selectedStudent.studentId !== studentId) return;
      if (!result.ok) {
        state.gradeInput.fetched = false;
        showMessage(errorMessageElId, '', result.error + '\n直し方が分からない場合は先生に伝えてください。');
        callback(false);
        return;
      }
      state.gradeInput.year = year;
      state.gradeInput.gradeLevel = gradeLevel;
      state.gradeInput.term = term;
      state.gradeInput.fetched = true;
      state.gradeInput.existingRecord = result.record; // nullまたはrecordオブジェクト
      state.gradeInput.editGranted = result.editGranted === true; // SCORE-EDIT-LOCK-S2
      state.gradeInput.editGrantedAt = typeof result.editGrantedAt === 'string' ? result.editGrantedAt : null; // STALE-SAVE-GUARD
      state.gradeInput.expectedRevision = result.record ? result.record.revision : 0;
      callback(true);
    });
  }

  // 取得済みstate.gradeInputの内容を9教科入力欄へ反映する。
  function applyGradeFormFromState_() {
    var record = state.gradeInput.existingRecord;
    GRADE_SUBJECT_KEYS.forEach(function (key) {
      var el = document.getElementById('g_' + key);
      var value = record ? record.subjects[key] : null;
      el.value = (typeof value === 'number') ? String(value) : '';
      // SCORE-EDIT-LOCK-S2: a registered subject is read-only for the student unless the teacher allowed a re-edit.
      el.disabled = !!record && typeof value === 'number' && !state.gradeInput.editGranted;
    });
    var allFilled = !!record && GRADE_SUBJECT_KEYS.every(function (key) { return typeof record.subjects[key] === 'number'; });
    document.getElementById('gradeFormConfirmBtn').hidden = allFilled && !state.gradeInput.editGranted;
  }

  function gradeLockNotice_() {
    var record = state.gradeInput.existingRecord;
    if (!record) return '';
    if (state.gradeInput.editGranted) return '先生の許可で、登録済みの教科も修正できます（保存すると元に戻ります）。';
    var allFilled = GRADE_SUBJECT_KEYS.every(function (key) { return typeof record.subjects[key] === 'number'; });
    return allFilled ? '内申点は登録済みです。修正が必要な場合は先生に伝えてください。'
      : '登録済みの教科は変更できません（空欄の教科だけ入力できます）。修正が必要な場合は先生に伝えてください。';
  }

  function goToGradeForm() {
    var year = Number(document.getElementById('gradeYearSelect').value);
    var gradeLevel = document.getElementById('gradeLevelSelect').value;
    var term = document.getElementById('gradeTermSelect').value;
    showMessage('gradeSelectMessage', 'info', '読み込み中…');
    var btn = document.getElementById('gradeSelectNextBtn');
    btn.disabled = true;
    fetchGradeHistory_(year, gradeLevel, term, 'gradeSelectMessage', function (ok) {
      btn.disabled = false;
      if (!ok) return; // fetchGradeHistory_が既にgradeSelectMessageへエラーを表示済み
      // CAREER-GRADES-3: a 中3 student's NEW entry for this school year's 中3 goes to 仮評定 (no 前期／後期 choice). Existing
      // records (e.g. entered by the teacher) still open here; 中1・中2 and earlier years are unchanged.
      if (gradeCurrentYearG3New_(year, gradeLevel)) {
        showMessage('gradeSelectMessage', 'info', '中3の今年度の内申は、メニューの「仮評定を入力・確認する」から入力してください（前期・後期を選ぶ必要はありません）。');
        return;
      }
      showMessage('gradeSelectMessage', '', '');
      document.getElementById('gradeFormLabel').textContent =
        state.selectedStudent.displayName + ' さん / ' + year + '年度 ' + gradeLevel + ' ' + term;
      applyGradeFormFromState_();
      var notice = gradeLockNotice_();
      showMessage('gradeFormMessage', notice ? 'info' : '', notice);
      goToStep('grade-form');
    });
  }

  function gradeSchoolYearNow_() {
    var d = new Date();
    return d.getMonth() + 1 >= 4 ? d.getFullYear() : d.getFullYear() - 1;
  }
  function gradeCurrentYearG3New_(year, gradeLevel) {
    var s = state.selectedStudent;
    return !!s && s.grade === '中3' && gradeLevel === '中3' && Number(year) === gradeSchoolYearNow_() && !state.gradeInput.existingRecord &&
      typeof provisionalEntryAvailable_ === 'function' && provisionalEntryAvailable_();
  }

  function backToGradeSelect() {
    // 年度・学年・学期の選択はDOMに残っているため再設定しない（既存backToAverageTests等と同じ考え方）。
    goToStep('grade-select');
  }

  function collectGradeSubjects_() {
    var subjects = {};
    GRADE_SUBJECT_KEYS.forEach(function (key) {
      subjects[key] = document.getElementById('g_' + key).value.trim();
    });
    return subjects;
  }

  // GATE5: 0・6・小数・不正文字列は入力不可。<select>のoptionは空欄/1〜5のみのためUI操作では
  // 原理的に不正値は発生しないが、既存goToConfirm/goToAverageConfirmと同じ多層防御方針として
  // ここでも検証する。
  function goToGradeConfirm() {
    var subjects = collectGradeSubjects_();
    var invalid = GRADE_SUBJECT_KEYS.some(function (key) {
      var v = subjects[key];
      if (v === '') return false;
      var n = Number(v);
      return isNaN(n) || !isFinite(n) || !Number.isInteger(n) || n < 1 || n > 5;
    });
    if (invalid) {
      showMessage('gradeFormMessage', '', '評定は1〜5の整数で入力してください（分からない教科は空欄のままでOKです）。');
      return;
    }
    showMessage('gradeFormMessage', '', '');

    state.gradeInput.pendingSubjects = subjects;
    document.getElementById('gc_student').textContent = state.selectedStudent.displayName;
    document.getElementById('gc_year').textContent = state.gradeInput.year + '年度';
    document.getElementById('gc_gradeLevel').textContent = state.gradeInput.gradeLevel;
    document.getElementById('gc_term').textContent = state.gradeInput.term;
    GRADE_SUBJECT_KEYS.forEach(function (key) {
      var value = subjects[key];
      document.getElementById('gc_' + key).textContent = value === '' ? '（未入力）' : value;
    });
    // GATE6: 確認画面へ入るたびに3つのボタンを必ず有効な状態にする（直前の保存試行で
    // disabledのまま残っていても、ここで確実にリセットする）。
    document.getElementById('gradeConfirmSaveBtn').disabled = false;
    document.getElementById('gradeConfirmBackBtn').disabled = false;
    document.getElementById('gradeConfirmRecheckBtn').disabled = false;
    showMessage('gradeConfirmMessage', '', '');
    goToStep('grade-confirm');
  }

  function backToGradeForm() {
    // 入力欄の値には触れない（修正時に再入力を不要にするため、backToScoreと同じ方針）。
    goToStep('grade-form');
  }

  // 通信結果不明時に、成功と断定せず・自動再送もせずに保存状態を確認できる導線。
  // GETは副作用のない再取得のため、ここから呼んでも非冪等なPOSTの再送にはならない。
  // GATE5: 再取得したrecordと直前に送信を試みた内容(lastAttemptedSubmission)が一致するかを
  // 比較し、一致していても「保存に成功した」と断定せず「現在保存されている内容は送信内容と
  // 一致しています」とだけ伝える。一致しない場合は最新データを表示し、ユーザーに再編集の
  // 判断を委ねる。GATE4/GATE6: 再取得が失敗した場合は、保存操作を再開できない状態
  // （確認画面に留まり、ボタンはdisabledのまま）を維持する。
  function recheckGradeSaveStatus() {
    var studentId = state.selectedStudent.studentId;
    document.getElementById('gradeConfirmSaveBtn').disabled = true;
    document.getElementById('gradeConfirmBackBtn').disabled = true;
    document.getElementById('gradeConfirmRecheckBtn').disabled = true;
    showMessage('gradeConfirmMessage', 'info', '最新の保存状態を確認しています…');
    fetchGradeHistory_(state.gradeInput.year, state.gradeInput.gradeLevel, state.gradeInput.term, 'gradeConfirmMessage', function (ok) {
      if (!state.selectedStudent || state.selectedStudent.studentId !== studentId) return;
      if (!ok) return; // fetchGradeHistory_が既にgradeConfirmMessageへエラーを表示済み。保存状態不明のままボタンもdisabledのまま維持する。

      applyGradeFormFromState_();
      var last = state.gradeInput.lastAttemptedSubmission;
      var record = state.gradeInput.existingRecord;
      if (last && record && record.revision === last.expectedRevision + 1 && gradeSubjectsMatch_(record.subjects, last.subjects)) {
        showMessage('gradeFormMessage', '', '現在保存されている内容は、送信内容と一致しています。');
      } else if (last) {
        showMessage('gradeFormMessage', '', '送信した内容とは異なるデータが保存されています。最新の内容を確認し、必要であれば入力し直してください。');
      } else {
        showMessage('gradeFormMessage', '', '最新データを確認しました。内容を確認してください。');
      }
      document.getElementById('gradeConfirmSaveBtn').disabled = false;
      document.getElementById('gradeConfirmBackBtn').disabled = false;
      document.getElementById('gradeConfirmRecheckBtn').disabled = false;
      goToStep('grade-form');
    });
  }

  function renderGradeDoneResult_(record) {
    var container = document.getElementById('gradeDoneResult');
    container.innerHTML = '';
    if (record.sonNaishin === null || record.kansanNaishin === null || record.referenceScore300 === null) {
      var incompleteEl = document.createElement('div');
      incompleteEl.className = 'message';
      incompleteEl.textContent = '9教科すべてが入力されていないため、計算結果は未完成です。';
      container.appendChild(incompleteEl);
      return;
    }
    function appendRow(label, value) {
      var row = document.createElement('div');
      row.className = 'summary-row';
      var labelSpan = document.createElement('span');
      labelSpan.textContent = label;
      var valueSpan = document.createElement('span');
      valueSpan.textContent = value;
      row.appendChild(labelSpan);
      row.appendChild(valueSpan);
      container.appendChild(row);
    }
    appendRow('素内申（45点満点）', record.sonNaishin + '点');
    appendRow('換算内申（65点満点）', record.kansanNaishin + '点');
    appendRow('参考300点換算', record.referenceScore300 + '点');
    var noteEl = document.createElement('div');
    noteEl.className = 'hint';
    noteEl.textContent = '※正式な調査書点ではない参考値です。';
    container.appendChild(noteEl);
  }

  function saveGradeHistoryEntry() {
    var subjects = state.gradeInput.pendingSubjects;
    var studentId = state.selectedStudent.studentId;
    var saveBtn = document.getElementById('gradeConfirmSaveBtn');
    var backBtn = document.getElementById('gradeConfirmBackBtn');
    var recheckBtn = document.getElementById('gradeConfirmRecheckBtn');
    // GATE6: 保存中は確認画面の3ボタン（保存・修正・保存状態確認）すべてを無効化する。
    saveBtn.disabled = true;
    backBtn.disabled = true;
    recheckBtn.disabled = true;
    showMessage('gradeConfirmMessage', 'info', '保存中…');

    var payload = {
      studentId: studentId,
      year: state.gradeInput.year,
      grade: state.gradeInput.gradeLevel,
      term: state.gradeInput.term,
      subjects: {},
      expectedRevision: state.gradeInput.expectedRevision
    };
    if (state.gradeInput.editGranted && state.gradeInput.editGrantedAt) payload.editGrantedAt = state.gradeInput.editGrantedAt; // STALE-SAVE-GUARD
    // GATE5: 未入力はnullとして送信する（送信時には9教科すべてのキーを含める。部分PATCHにしない）。
    GRADE_SUBJECT_KEYS.forEach(function (key) {
      var v = subjects[key];
      payload.subjects[key] = (v === '') ? null : Number(v);
    });
    // GATE5: 通信結果不明時に「送信内容と保存内容が一致するか」を後で確認できるよう、
    // 直前に送信した内容を記録する（recheckGradeSaveStatus参照）。
    state.gradeInput.lastAttemptedSubmission = { subjects: payload.subjects, expectedRevision: payload.expectedRevision };

    function reenableConfirmButtons_() {
      saveBtn.disabled = false;
      backBtn.disabled = false;
      recheckBtn.disabled = false;
    }

    ScoreApi.post('saveGradeHistory', payload).then(function (result) {
      // GATE6: 保存中に別の生徒へ切り替わっていたら、古い生徒の応答を新しい生徒の画面へ反映しない。
      if (!state.selectedStudent || state.selectedStudent.studentId !== studentId) return;

      if (!result.ok) {
        if (result.errorCode === 'CONFLICT') {
          // GATE4: 保存成功扱いにしない。最新データを自動で読み直す。再取得が成功した場合のみ
          // grade-form画面へ戻して再編集可能にする（既存saveAverageScoreのCONFLICT処理と同じ
          // auto re-fetchの方針。再取得自体が失敗した場合は、保存操作を再開できない状態
          // （確認画面に留まり、ボタンはdisabledのまま）を維持する）。
          fetchGradeHistory_(state.gradeInput.year, state.gradeInput.gradeLevel, state.gradeInput.term, 'gradeConfirmMessage', function (ok) {
            if (!state.selectedStudent || state.selectedStudent.studentId !== studentId) return;
            if (!ok) return; // fetchGradeHistory_が既にgradeConfirmMessageへエラーを表示済み。ボタンはdisabledのまま。
            applyGradeFormFromState_();
            // GATE4: 未保存だったあなたの入力は失われ、最新の保存済みデータに置き換わったことを
            // 明示する（入力値を保持したままrevisionだけ更新して再送信可能にする、という危険な
            // 状態にはしない）。
            showMessage('gradeFormMessage', '', result.error + ' あなたが入力した内容は保存されていません。最新の保存済みデータに置き換えました。内容を確認し、必要であれば入力し直してもう一度保存してください。');
            reenableConfirmButtons_();
            goToStep('grade-form');
          });
          return;
        }
        // NET-2B/NET-2D(api.js)の既存契約: 通信エラー（fetch失敗・timeout・JSON解釈失敗）は
        // 必ず「通信エラー: 」で始まる。サーバーが明確に返したvalidation拒否等とは、この
        // prefixの有無で区別できる（新しい判定基準を独自に作らず、既存の契約を再利用する）。
        var isAmbiguousNetworkFailure = typeof result.error === 'string' && result.error.indexOf('通信エラー:') === 0;
        if (isAmbiguousNetworkFailure) {
          // GATE5: 通信結果不明時は「保存失敗が確定した」と扱わない。保存ボタンは無効のままにし、
          // 自動retryはしない。「保存状態を確認する」から明示的に再取得して確認してもらう。
          showMessage('gradeConfirmMessage', '', result.error + '\n保存結果が不明です。下の「保存状態を確認する」から最新の状態を確認してください。');
          recheckBtn.disabled = false; // 確認導線だけは使えるようにする（保存ボタンはdisabledのまま維持する）
          return;
        }
        // 通信結果不明ではない明確な拒否（studentId/year/grade/term/教科値のvalidation拒否等）は
        // 既存submitScore/saveAverageScoreと同じ方針で確認画面に留まり再操作を促す。
        showMessage('gradeConfirmMessage', '', result.error + '\n直し方が分からない場合は先生に伝えてください。');
        reenableConfirmButtons_();
        return;
      }

      var record = result.record;
      document.getElementById('gdone_year').textContent = record.year + '年度';
      document.getElementById('gdone_gradeLevel').textContent = record.grade;
      document.getElementById('gdone_term').textContent = record.term;
      renderGradeDoneResult_(record);

      // SCORE-HISTORY-VIEW-1: 評定の入力値・取得済みrecordは消し、生徒は選んだまま完了画面へ（submitScoreと同じ）。
      finishSaveKeepingStudent_('grade-done');
    });
  }

  // ===== EXAM-GUIDANCE-PHASE3C: 私立受験校・受験日（中3のみ） =====
  //
  // 講師の受験・志望校管理（私立併願）と同じstudent_private_examsを、Private PublicApiの
  // listStudentPrivateExams / saveStudentPrivateExam / deleteStudentPrivateExam で読み書きする。
  // 学年確認・exam_year導出・所有確認・日付範囲の検証はすべてserver側の責務（client表示の中3限定は導線のみ）。
  // 保存・削除は1校ずつ（一覧全体を送らない）ため、送らなかった受験校が消えることはない。
  // POSTは既存どおり自動retryしない。通信結果が不明なときは保存成功とも失敗とも扱わず、一覧を
  // 読み直して表示する（同じPOSTを自動再送しない）。
  //
  // EXAM-GUIDANCE-PHASE3C-2 (B3): the 3 actions only work through the per-student link the teacher issued
  // (index.html#pe=<token>). Picking a name from the search is not enough to view or edit (the screen shows
  // "please open it from the link your teacher gave you").
  //   - The token is read from the URL fragment (which never reaches the server) when the page opens, then
  //     immediately removed from the URL with history.replaceState.
  //   - It is kept only in memory (privateExamAccess_). Nothing goes to localStorage, sessionStorage, cookies,
  //     console, or URL queries.
  //   - It is discarded on student switch, back, resetAll, pagehide, and when the server says the link is invalid.
  //     A reload starts over (opening the link again lets the student use it again).
  //   - Listing is POST too (ScoreApi.post), so the token goes in the body. This is not identity verification:
  //     whoever holds the link can use it (bearer link).
  var PRIVATE_EXAM_LINK_PATTERN_ = /^#pe=(pe1_[0-9a-f]{64})$/;
  var PRIVATE_EXAM_ACCESS_DENIED_CODE_ = 'PRIVATE_EXAM_ACCESS_DENIED';
  var PRIVATE_EXAM_LINK_REQUIRED_MESSAGE_ = '私立受験校・受験日の入力は、先生から渡された専用リンクで開いてください。';
  // CAREER-PRIVATE-EXAMS-2 (2026-11-30): the same screen also opens for the chosen student:
  //   { kind: 'link', token, displayName }       : the B3 link (#pe=), the B3 actions with accessToken (as before)
  //   { kind: 'student', studentId, displayName } : a registered classroom browser (the chosen active 中3) or the student's own
  //                                                 入力可 link; the entry actions with studentId (api.js adds the classroom
  //                                                 session or the link token; the server forces the link's student).
  // Both read and write the same list (student_private_exams), 入力完了 and the teacher's re-edit permission on the server.
  var privateExamAccess_ = null; // memory only, never stored anywhere
  var PRIVATE_EXAM_LINK_ACTIONS_ = { list: 'listStudentPrivateExams', save: 'saveStudentPrivateExam', del: 'deleteStudentPrivateExam', complete: 'completeStudentPrivateExams' };
  var PRIVATE_EXAM_ENTRY_ACTIONS_ = { list: 'getStudentPrivateExamsEntry', save: 'saveStudentPrivateExamEntry', del: 'deleteStudentPrivateExamEntry', complete: 'completeStudentPrivateExamsEntry' };
  var PRIVATE_EXAM_LINK_HINT_ = '学校HP・募集要項を確認して、自分の受験校と受験日を入力してください。専用リンクは自分だけで使い、他の人に送らないでください。共用の端末では、入力が終わったら「戻る」を押してください。';
  var PRIVATE_EXAM_ENTRY_HINT_ = '学校HP・募集要項を確認して、自分の受験校と受験日を1校ずつ入力・保存してください（最大10校）。全部そろったら「入力を完了する」を押してください。';

  function privateExamPost_(access, op, extra) {
    var isLink = access.kind === 'link';
    var payload = Object.assign({}, extra || {}, isLink ? { accessToken: access.token } : { studentId: access.studentId });
    return ScoreApi.post((isLink ? PRIVATE_EXAM_LINK_ACTIONS_ : PRIVATE_EXAM_ENTRY_ACTIONS_)[op], payload).then(function (result) {
      // A list of another student is never shown (the server always names the student it answered for).
      if (!isLink && result && result.ok && result.studentId !== access.studentId) return { ok: false, error: '読み込めませんでした。' };
      return result;
    });
  }
  // The credential was refused: the B3 link drops its token here; a student link / the classroom registration was already
  // ended by HomeAuth / ClassroomAuth (their handlers reset the screen). Returns true when nothing else should be shown.
  function privateExamDenied_(access, result) {
    if (!result || result.ok) return false;
    if (access.kind === 'link') {
      if (result.errorCode !== PRIVATE_EXAM_ACCESS_DENIED_CODE_) return false;
      handlePrivateExamAccessDenied_(result);
      return true;
    }
    return !!((window.HomeAuth && window.HomeAuth.isDenied(result)) || (window.ClassroomAuth && window.ClassroomAuth.isDenied(result)));
  }
  function privateExamsEntryAvailable_() {
    if (isHomeMode_()) return homeCanEnter_() && !!(homeStudent_ && homeStudent_.features && homeStudent_.features.privateExamsEntry === true);
    return PAGE_ === 'classroom' && !linkPageMode_;
  }
  function applyPrivateExamMenuButton_(s) {
    var btn = document.getElementById('showPrivateExamsBtn');
    if (btn) btn.hidden = !(s && isPrivateExamGrade_(s.grade) && privateExamsEntryAvailable_());
  }
  function applyPrivateExamScreenTexts_(kind) {
    var hint = document.getElementById('privateExamsHint');
    if (hint) hint.textContent = kind === 'student' ? PRIVATE_EXAM_ENTRY_HINT_ : PRIVATE_EXAM_LINK_HINT_;
    var back = document.getElementById('privateExamsBackBtn');
    if (back) back.textContent = kind === 'student' ? 'メニューに戻る' : '戻る';
  }

  function clearPrivateExamAccess_() {
    privateExamAccess_ = null;
  }

  // If the URL has #pe=..., remove it from the address bar right away (even an invalid one, so nothing remains in
  // the URL). Returns the token only when the format is valid.
  function takePrivateExamLinkFromUrl_() {
    var hash = String((window.location && window.location.hash) || '');
    if (hash.indexOf('#pe=') !== 0) return { present: false, token: null };
    var m = PRIVATE_EXAM_LINK_PATTERN_.exec(hash);
    try {
      if (window.history && typeof window.history.replaceState === 'function') {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      } else {
        window.location.hash = '';
      }
    } catch (e) {
      window.location.hash = '';
    }
    return { present: true, token: m ? m[1] : null };
  }

  // Open the private exam screen from the per-student link (on page load and when the hash changes in the same tab).
  // Any previous student's state on this device is discarded first.
  function startPrivateExamLinkSession_() {
    var link = takePrivateExamLinkFromUrl_();
    if (!link.present) return false;
    enterLinkTab_(); // SCORE-OPEN-NAME-SELECT / CLASSROOM-KEY: never the name search or the classroom registration in this tab
    showMessage('homeMessage', '', '');
    resetStudentDependentState_(); // also calls clearPrivateExamAccess_
    clearHomeAccess_(); // SCORE-HOME-ACCESS-S3: the B3 link is a separate credential; do not keep a home link alongside it
    state.selectedStudent = null;
    document.getElementById('privateExamsStudentLabel').textContent = '';
    goToStep('private-exams');
    if (!link.token) {
      renderPrivateExams_();
      showMessage('privateExamsMessage', '', 'この専用リンクは使えません。先生から渡された最新の専用リンクで開いてください。');
      return true;
    }
    privateExamAccess_ = { kind: 'link', token: link.token, displayName: '' };
    applyPrivateExamScreenTexts_('link');
    loadPrivateExams_('');
    return true;
  }

  // The server rejected the link (invalid, revoked, reissued, expired, etc.): discard the token and drop the
  // screen back to a state where nothing can be edited.
  function handlePrivateExamAccessDenied_(result) {
    clearPrivateExamAccess_();
    state.privateExams = freshPrivateExamState_();
    renderPrivateExams_();
    showMessage('privateExamsMessage', '', result.error || 'この専用リンクは使えません。先生から渡された最新の専用リンクで開いてください。');
  }

  function isPrivateExamGrade_(grade) {
    return PRIVATE_EXAM_GRADES.indexOf(grade) !== -1;
  }

  // seqは生徒切替・画面離脱・再取得のたびに増える。応答時にseqと生徒が一致しなければ反映しない。
  function freshPrivateExamState_() {
    privateExamRequestSeq_ += 1;
    return {
      seq: privateExamRequestSeq_,
      loaded: false, // true = 直近のGETが成功した（0件を含む）。失敗時は未登録とみなさない
      entryState: 'open', // SCORE-EDIT-LOCK-S2: 'open' (入力中・許可中) | 'locked' (入力完了・登録済み). Server decides.
      editGranted: false,
      today: null, // server(Asia/Tokyo)の今日。残り日数の表示はこの日付を基準にする
      maxPrivateExams: 0,
      rows: [], // {key, privateExamId|null, schoolName, courseName, examDate, message}
      busy: false,
      nextDraftKey: 1
    };
  }

  function resetPrivateExamsForNewStudent_() {
    state.privateExams = freshPrivateExamState_();
    var list = document.getElementById('privateExamList');
    if (list) list.innerHTML = '';
    // EXAM-GUIDANCE-PHASE3C-2: don't leave the previous student's name either (including in the hidden screen / back-forward cache).
    var label = document.getElementById('privateExamsStudentLabel');
    if (label) label.textContent = '';
    if (document.getElementById('privateExamsMessage')) showMessage('privateExamsMessage', '', '');
    var btn = document.getElementById('showPrivateExamsBtn');
    if (btn) btn.hidden = true;
  }

  // A response counts only if the same link (token) is still in use and seq matches (ignore late responses after switch/back).
  // CAREER-PRIVATE-EXAMS-2: the same access object (a new one per opening), and for the chosen student the same student.
  function isPrivateExamResponseCurrent_(access, seq) {
    if (!privateExamAccess_ || privateExamAccess_ !== access || state.privateExams.seq !== seq) return false;
    return access.kind !== 'student' || (!!state.selectedStudent && state.selectedStudent.studentId === access.studentId);
  }

  function privateExamDraftRow_() {
    var key = 'draft-' + state.privateExams.nextDraftKey;
    state.privateExams.nextDraftKey += 1;
    return { key: key, privateExamId: null, schoolName: '', courseName: '', examDate: '', message: '' };
  }

  function privateExamRowFromServer_(item) {
    return {
      key: 'id-' + item.privateExamId,
      privateExamId: item.privateExamId,
      schoolName: item.schoolName || '',
      courseName: item.courseName || '',
      examDate: item.examDate || '',
      message: ''
    };
  }

  // 'yyyy-MM-dd'同士の日数差（server todayを基準にした表示用。serverのdaysRemainingと同じ定義）。
  function privateExamDaysBetween_(fromStr, toStr) {
    var re = /^(\d{4})-(\d{2})-(\d{2})$/;
    var a = re.exec(fromStr || '');
    var b = re.exec(toStr || '');
    if (!a || !b) return null;
    return Math.round((Date.UTC(+b[1], +b[2] - 1, +b[3]) - Date.UTC(+a[1], +a[2] - 1, +a[3])) / 86400000);
  }

  function privateExamCountdown_(examDate) {
    var days = privateExamDaysBetween_(state.privateExams.today, examDate);
    if (days === null) return { cls: 'empty', text: '受験日を入力すると、受験までの日数が表示されます。' };
    if (days > 0) return { cls: '', text: '受験まであと' + days + '日' };
    if (days === 0) return { cls: 'today', text: '本日が受験日です' };
    return { cls: 'past', text: '受験日を過ぎています' };
  }

  // 再描画の前に、画面上の入力値をstateへ戻す（他の受験校の入力途中の値を失わないため）。
  var privateExamRowEls_ = {};
  function syncPrivateExamRowsFromDom_() {
    state.privateExams.rows.forEach(function (row) {
      var els = privateExamRowEls_[row.key];
      if (!els) return;
      row.schoolName = els.school.value;
      row.courseName = els.course.value;
      row.examDate = els.date.value;
    });
  }

  function makePrivateExamInput_(type, value, placeholder) {
    var input = document.createElement('input');
    input.type = type;
    input.value = value;
    if (placeholder) input.placeholder = placeholder;
    return input;
  }

  function makePrivateExamLabel_(text) {
    var label = document.createElement('label');
    label.className = 'private-exam-field-label';
    label.textContent = text;
    return label;
  }

  function renderPrivateExams_() {
    var pe = state.privateExams;
    var list = document.getElementById('privateExamList');
    list.innerHTML = '';
    privateExamRowEls_ = {};
    pe.rows.forEach(function (row, index) {
      var card = document.createElement('div');
      card.className = 'private-exam-card';
      var title = document.createElement('div');
      title.className = 'private-exam-title';
      title.textContent = '私立受験校 ' + (index + 1) + (row.privateExamId ? '' : '（未保存）');
      card.appendChild(title);

      card.appendChild(makePrivateExamLabel_('学校名（必須）'));
      var school = makePrivateExamInput_('text', row.schoolName, '例：○○高等学校');
      card.appendChild(school);
      card.appendChild(makePrivateExamLabel_('コース・学科（任意）'));
      var course = makePrivateExamInput_('text', row.courseName, '例：特進コース');
      card.appendChild(course);
      card.appendChild(makePrivateExamLabel_('受験日（必須）'));
      var date = makePrivateExamInput_('date', row.examDate, '');
      card.appendChild(date);

      var countdown = document.createElement('div');
      var cd = privateExamCountdown_(row.examDate);
      countdown.className = 'private-exam-countdown' + (cd.cls ? ' ' + cd.cls : '');
      countdown.textContent = cd.text;
      card.appendChild(countdown);
      date.oninput = function () {
        var next = privateExamCountdown_(date.value);
        countdown.className = 'private-exam-countdown' + (next.cls ? ' ' + next.cls : '');
        countdown.textContent = next.text;
      };
      date.onchange = date.oninput;

      var message = document.createElement('div');
      message.className = 'message';
      message.textContent = row.message || '';
      card.appendChild(message);

      var locked = pe.entryState === 'locked';
      if (locked) { school.disabled = true; course.disabled = true; date.disabled = true; }

      var saveBtn = document.createElement('button');
      saveBtn.className = 'big-button';
      saveBtn.hidden = locked;
      saveBtn.textContent = row.privateExamId ? 'この内容で更新する' : 'この受験校を保存する';
      saveBtn.disabled = pe.busy;
      saveBtn.onclick = function () { savePrivateExamRow_(row.key); };
      card.appendChild(saveBtn);

      var deleteBtn = document.createElement('button');
      deleteBtn.className = 'big-button secondary';
      deleteBtn.hidden = locked;
      deleteBtn.textContent = row.privateExamId ? 'この受験校の登録を削除する' : '入力を取り消す';
      deleteBtn.disabled = pe.busy;
      deleteBtn.onclick = function () { deletePrivateExamRow_(row.key); };
      card.appendChild(deleteBtn);

      list.appendChild(card);
      privateExamRowEls_[row.key] = { school: school, course: course, date: date, message: message, saveBtn: saveBtn, deleteBtn: deleteBtn };
    });
    var addBtn = document.getElementById('addPrivateExamBtn');
    var canAdd = !!privateExamAccess_ && pe.loaded && pe.entryState !== 'locked' && pe.rows.length < pe.maxPrivateExams;
    addBtn.hidden = !canAdd;
    addBtn.disabled = pe.busy;
    // SCORE-EDIT-LOCK-S2: 入力完了 is offered only while the list is open and has at least one saved school.
    var completeBtn = document.getElementById('completePrivateExamsBtn');
    completeBtn.hidden = !(privateExamAccess_ && pe.loaded && pe.entryState !== 'locked' && pe.rows.some(function (r) { return !!r.privateExamId; }));
    completeBtn.disabled = pe.busy;
    var reloadBtn = document.getElementById('reloadPrivateExamsBtn');
    reloadBtn.hidden = !privateExamAccess_;
    reloadBtn.disabled = pe.busy;
  }

  // CAREER-PRIVATE-EXAMS-2: from the chosen student's menu (registered classroom browser / 入力可 link) the list of that student
  // opens here. Anywhere else (no entry on this page or server) only the guidance is shown (no API calls).
  function showPrivateExams() {
    var s = state.selectedStudent;
    if (!s || !isPrivateExamGrade_(s.grade)) return;
    resetPrivateExamsForNewStudent_();
    clearPrivateExamAccess_();
    document.getElementById('privateExamsStudentLabel').textContent = s.displayName + ' さん';
    applyPrivateExamMenuButton_(s); // resetで隠れた導線を元に戻す（同じ生徒のまま）
    applyPrivateExamScreenTexts_('student');
    goToStep('private-exams');
    if (!privateExamsEntryAvailable_()) {
      renderPrivateExams_();
      showMessage('privateExamsMessage', 'info', PRIVATE_EXAM_LINK_REQUIRED_MESSAGE_);
      return;
    }
    privateExamAccess_ = { kind: 'student', studentId: s.studentId, displayName: s.displayName };
    loadPrivateExams_('');
  }

  // Re-read the list over POST (with the token) and rebuild the screen from the server (unsaved input is discarded).
  function loadPrivateExams_(noticeText, noticeType) {
    if (!privateExamAccess_) return;
    var access = privateExamAccess_;
    var pe = state.privateExams;
    pe.seq = ++privateExamRequestSeq_;
    var seq = pe.seq;
    pe.busy = true;
    pe.loaded = false;
    pe.rows = [];
    renderPrivateExams_();
    showMessage('privateExamsMessage', 'info', '登録内容を読み込み中…');
    privateExamPost_(access, 'list').then(function (result) {
      if (!isPrivateExamResponseCurrent_(access, seq)) return;
      pe.busy = false;
      if (privateExamDenied_(access, result)) return;
      if (!result.ok) {
        // 通信失敗・server拒否のどちらでも「0件」とはみなさない（追加・保存の導線を出さない）。
        renderPrivateExams_();
        showMessage('privateExamsMessage', '', (noticeText ? noticeText + '\n' : '') + result.error + '\n「最新の登録内容を再取得」をもう一度押してください。直らない場合は先生に伝えてください。');
        return;
      }
      pe.loaded = true;
      pe.today = result.today;
      pe.maxPrivateExams = result.maxPrivateExams;
      if (typeof result.displayName === 'string' && result.displayName) {
        access.displayName = result.displayName;
        document.getElementById('privateExamsStudentLabel').textContent = result.displayName + ' さん';
      }
      pe.rows = (result.privateExams || []).map(privateExamRowFromServer_);
      applyPrivateExamEntryState_(result);
      if (!pe.rows.length && pe.entryState !== 'locked') pe.rows.push(privateExamDraftRow_());
      renderPrivateExams_();
      var lockNote = privateExamLockNotice_();
      showMessage('privateExamsMessage', noticeType || (lockNote ? 'info' : ''), [noticeText || '', lockNote].filter(Boolean).join('\n'));
    });
  }

  // SCORE-EDIT-LOCK-S2
  function applyPrivateExamEntryState_(result) {
    state.privateExams.entryState = result.entryState === 'locked' ? 'locked' : 'open';
    state.privateExams.editGranted = result.editGranted === true;
  }
  function privateExamLockNotice_() {
    var pe = state.privateExams;
    if (pe.entryState === 'locked') return '私立受験校は入力完了（登録済み）です。修正が必要な場合は先生に伝えてください。';
    if (pe.editGranted) return '先生の許可で修正できます。直し終わったら「入力を完了する」を押してください。';
    return '';
  }

  // 入力完了: locks the whole list (the server checks the link and the state). Exactly one request, no automatic resend.
  function completePrivateExams() {
    var pe = state.privateExams;
    if (pe.busy || !privateExamAccess_ || !pe.loaded || pe.entryState === 'locked') return;
    syncPrivateExamRowsFromDom_();
    var unsaved = pe.rows.some(function (r) { return !r.privateExamId && (String(r.schoolName || '').trim() || String(r.examDate || '').trim()); });
    if (unsaved) {
      showMessage('privateExamsMessage', '', '保存していない受験校があります。保存するか「入力を取り消す」を押してから、入力を完了してください。');
      return;
    }
    if (!window.confirm('入力を完了すると、この一覧は自分では変更できなくなります（修正は先生に頼みます）。完了しますか？')) return;
    var access = privateExamAccess_;
    var seq = pe.seq;
    pe.busy = true;
    renderPrivateExams_();
    showMessage('privateExamsMessage', 'info', '送信中…');
    privateExamPost_(access, 'complete').then(function (result) {
      if (!isPrivateExamResponseCurrent_(access, seq)) return;
      pe.busy = false;
      if (privateExamDenied_(access, result)) return;
      if (!result.ok) {
        // Unknown result or a clear rejection: show the server's current state instead of sending again.
        loadPrivateExams_(isAmbiguousNetworkFailure_(result) ? PRIVATE_EXAM_AMBIGUOUS_MESSAGE : result.error);
        return;
      }
      pe.rows = (result.privateExams || []).map(privateExamRowFromServer_);
      applyPrivateExamEntryState_(result);
      renderPrivateExams_();
      showMessage('privateExamsMessage', 'success', '入力を完了しました。修正が必要な場合は先生に伝えてください。');
    });
  }

  function reloadPrivateExams() {
    if (!privateExamAccess_ || state.privateExams.busy) return;
    loadPrivateExams_('');
  }

  function addPrivateExamRow() {
    var pe = state.privateExams;
    if (pe.busy || !pe.loaded || pe.rows.length >= pe.maxPrivateExams) return;
    syncPrivateExamRowsFromDom_();
    pe.rows.push(privateExamDraftRow_());
    renderPrivateExams_();
  }

  function findPrivateExamRow_(key) {
    return state.privateExams.rows.filter(function (r) { return r.key === key; })[0] || null;
  }

  // 保存・削除の成功応答（serverの最新一覧）で画面を作り直す。対象以外の行は入力途中の値を残す。
  function applyPrivateExamServerList_(result, handledKey, savedPrivateExamId) {
    var pe = state.privateExams;
    var kept = {};
    var keptDrafts = [];
    pe.rows.forEach(function (row) {
      if (row.key === handledKey) return;
      if (row.privateExamId) kept[row.privateExamId] = row;
      else keptDrafts.push(row);
    });
    pe.today = result.today;
    pe.maxPrivateExams = result.maxPrivateExams;
    applyPrivateExamEntryState_(result); // SCORE-EDIT-LOCK-S2
    pe.rows = (result.privateExams || []).map(function (item) {
      var fresh = privateExamRowFromServer_(item);
      var prev = kept[item.privateExamId];
      if (prev && item.privateExamId !== savedPrivateExamId) {
        fresh.schoolName = prev.schoolName;
        fresh.courseName = prev.courseName;
        fresh.examDate = prev.examDate;
        fresh.message = prev.message;
      }
      return fresh;
    }).concat(keptDrafts);
    if (!pe.rows.length) pe.rows.push(privateExamDraftRow_());
  }

  function isAmbiguousNetworkFailure_(result) {
    return typeof result.error === 'string' && result.error.indexOf('通信エラー:') === 0;
  }

  function savePrivateExamRow_(key) {
    var pe = state.privateExams;
    if (pe.busy || !privateExamAccess_) return;
    syncPrivateExamRowsFromDom_();
    var row = findPrivateExamRow_(key);
    if (!row) return;
    var schoolName = String(row.schoolName || '').trim();
    var examDate = String(row.examDate || '').trim();
    if (!schoolName || !examDate) {
      row.message = !schoolName ? '学校名を入力してください。' : '受験日を入力してください。';
      renderPrivateExams_();
      return;
    }
    var access = privateExamAccess_;
    var seq = pe.seq;
    var payload = { schoolName: schoolName, courseName: String(row.courseName || '').trim(), examDate: examDate };
    if (row.privateExamId) payload.privateExamId = row.privateExamId;
    row.message = '';
    pe.busy = true;
    renderPrivateExams_();
    showMessage('privateExamsMessage', 'info', '保存中…');
    privateExamPost_(access, 'save', payload).then(function (result) {
      if (!isPrivateExamResponseCurrent_(access, seq)) return;
      pe.busy = false;
      if (privateExamDenied_(access, result)) return;
      if (!result.ok) {
        if (isAmbiguousNetworkFailure_(result)) {
          // 保存されたかどうか分からない。自動再送はせず、serverの登録内容を読み直して見せる。
          loadPrivateExams_(PRIVATE_EXAM_AMBIGUOUS_MESSAGE);
          return;
        }
        if (result.errorCode === 'EDIT_LOCKED') { loadPrivateExams_(result.error); return; } // S2: show the locked list
        syncPrivateExamRowsFromDom_();
        row.message = result.error + '\n直し方が分からない場合は先生に伝えてください。';
        renderPrivateExams_();
        showMessage('privateExamsMessage', '', '');
        return;
      }
      applyPrivateExamServerList_(result, key, result.savedPrivateExamId);
      renderPrivateExams_();
      showMessage('privateExamsMessage', 'success', '保存しました。');
    });
  }

  function deletePrivateExamRow_(key) {
    var pe = state.privateExams;
    if (pe.busy || !privateExamAccess_) return;
    syncPrivateExamRowsFromDom_();
    var row = findPrivateExamRow_(key);
    if (!row) return;
    if (!row.privateExamId) {
      // 未保存の入力欄はserverに無いので、画面から消すだけ（確認不要・通信なし）。
      pe.rows = pe.rows.filter(function (r) { return r.key !== key; });
      renderPrivateExams_();
      return;
    }
    if (!window.confirm('この受験校の登録を削除しますか？')) return;
    var access = privateExamAccess_;
    var seq = pe.seq;
    pe.busy = true;
    renderPrivateExams_();
    showMessage('privateExamsMessage', 'info', '削除中…');
    privateExamPost_(access, 'del', { privateExamId: row.privateExamId }).then(function (result) {
      if (!isPrivateExamResponseCurrent_(access, seq)) return;
      pe.busy = false;
      if (privateExamDenied_(access, result)) return;
      if (!result.ok) {
        if (isAmbiguousNetworkFailure_(result)) {
          loadPrivateExams_(PRIVATE_EXAM_AMBIGUOUS_MESSAGE);
          return;
        }
        // 他の行で削除済み等の明確な拒否も、serverの最新状態で表示し直す。
        loadPrivateExams_(result.error);
        return;
      }
      applyPrivateExamServerList_(result, key, null);
      renderPrivateExams_();
      showMessage('privateExamsMessage', 'success', '削除しました。');
    });
  }

  // "Back": if the screen was opened from the per-student link, discard the token and return to the first screen
  // (on a shared tablet the next person gets no access). If it was opened from the name search, go back to the test list as before.
  // CAREER-PRIVATE-EXAMS-2: the classroom and an 入力可 link go back to the same student's menu (unsent input is discarded);
  // the B3 link ends as before.
  function backToTestsFromPrivateExams() {
    if ((privateExamAccess_ && privateExamAccess_.kind === 'link') || !state.selectedStudent) {
      clearPrivateExamAccess_();
      resetAll();
      return;
    }
    clearPrivateExamAccess_();
    resetPrivateExamsForNewStudent_();
    applyPrivateExamMenuButton_(state.selectedStudent);
    renderTestList();
    goToStep('tests');
  }

  // ===== EXAM-GUIDANCE-STUDENT-VIEW: 中3本人の志望校（家庭用リンクのみ・読み取り専用） =====
  // サーバー（getStudentTargetSchoolsView、auth 'home'）がリンクから生徒を決め、在籍・中3・対象年度を確認する。
  // 正式な評定（前期・後期）だけで計算した内申・必要当日点を表示する。生徒による志望校の登録・編集はしない。
  // TOKYO-R9-PROVISIONAL (2026-12-05): 中3 は、サーバーが provisionalOnly を返すとき中3の仮評定による目安だけを表示する
  // （HV.buildTargetSchoolsView が判断。中1・中2 と旧サーバーの応答は従来どおり）。
  var targetSchoolsSeq_ = 0;

  function resetTargetSchoolsView_() {
    targetSchoolsSeq_ += 1;
    var view = document.getElementById('targetSchoolsView');
    if (view) view.innerHTML = '';
    if (document.getElementById('targetSchoolsMessage')) showMessage('targetSchoolsMessage', '', '');
    var label = document.getElementById('targetSchoolsStudentLabel');
    if (label) label.textContent = '';
    var btn = document.getElementById('showTargetSchoolsBtn');
    if (btn) btn.hidden = true;
  }

  function showTargetSchools() {
    // CAREER-TARGET-SCHOOLS-1: also from the classroom (「内申・必要当日点を見る」 on the entry list). The server decides.
    if (!state.selectedStudent || CAREER_GRADES_.indexOf(state.selectedStudent.grade) === -1) return;
    if (!isHomeMode_() && !careerEntryAvailable_()) return;
    // CAREER-GRADES-3: 中1・中2 only where they can enter (classroom / 入力可 link of a server with it); 閲覧のみ keeps 中3 only.
    if (state.selectedStudent.grade !== '中3' && !(careerEntryAvailable_() && careerGradeAvailable_(state.selectedStudent.grade))) return;
    var HV = window.ScoreHistoryView;
    var studentId = state.selectedStudent.studentId;
    targetSchoolsSeq_ += 1;
    var seq = targetSchoolsSeq_;
    var view = document.getElementById('targetSchoolsView');
    view.innerHTML = '';
    document.getElementById('targetSchoolsStudentLabel').textContent = state.selectedStudent.displayName + ' さん';
    showMessage('targetSchoolsMessage', 'info', '読み込み中…');
    goToStep('target-schools');
    ScoreApi.read('getStudentTargetSchoolsView', { studentId: studentId }).then(function (result) {
      if (seq !== targetSchoolsSeq_ || !state.selectedStudent || state.selectedStudent.studentId !== studentId) return;
      if (!result || !result.ok || !result.view) {
        if (window.HomeAuth && window.HomeAuth.isDenied(result)) return; // handleHomeDenied_ already ended the page
        showMessage('targetSchoolsMessage', '', ((result && result.error) || '読み込めませんでした。') + '\n戻ってから、もう一度開いてください。');
        return;
      }
      if (!HV) { showMessage('targetSchoolsMessage', '', '表示できませんでした。ページを開き直してください。'); return; }
      showMessage('targetSchoolsMessage', '', '');
      view.appendChild(HV.buildTargetSchoolsView(document, result.view));
    });
  }

  function backToTestsFromTargetSchools() {
    var student = state.selectedStudent;
    var fromCareer = state.career && state.career.viewFrom === 'career' && state.career.studentId && student && state.career.studentId === student.studentId;
    resetTargetSchoolsView_();
    applyCareerMenuButtons_(student);
    if (fromCareer) { // CAREER-TARGET-SCHOOLS-1: back to the same student's entry list
      state.career.viewFrom = null;
      renderCareerList_();
      goToStep('career-targets');
      return;
    }
    renderTestList();
    goToStep('tests');
  }

  // ===== CAREER-TARGET-SCHOOLS-1 (2026-11-30): 中3の都立志望校（第1〜第3志望）の入力 =====
  // Who: a 中3 student chosen on a registered classroom browser, or the student's own 入力可 link (the server forces the
  // link's student). A 閲覧のみ link keeps 「志望校を見る」 only. Everything (exam year, student, lock, permission) is
  // decided by the server; this screen only shows what the server returned and sends the 3 slots + the list version.
  // Flow: 一覧 -> 選ぶ・変更する -> 確認（生徒名・第1〜第3志望） -> 保存 -> 同じ生徒の一覧. A draft may keep a gap
  // (e.g. 第2 empty, 第3 set); it is never moved up. 入力完了 needs 第1から連続する1〜3校.
  // Shared tablet: every response is checked against the student and the request number it was made for (and api.js drops
  // responses from before a student switch), so the previous student's list never reaches the next one.
  var CAREER_MAX_CANDIDATES_ = 12;
  var CAREER_STATUS_TEXT_ = {
    empty: '未登録です。「志望校を選ぶ・変更する」から選んでください。',
    editing: '入力中（未完了）です。「入力を完了する」を押すまで何度でも変更できます。',
    done: '入力完了（登録済み）です。変更したいときは先生に伝えてください。',
    granted: '先生が1回だけ修正を許可しています。変更して「変更を確定する」を押すと、再び変更できなくなります。'
  };
  // CAREER-GRADES-3 (2026-11-30): 中1・中2 too. Their list (own entrance year) is saved with 「志望校を保存」 and stays changeable
  // at the next career talk (no 入力完了; entry.completionRequired === false). A list the teacher entered or closed stays locked.
  var CAREER_GRADES_ = ['中1', '中2', '中3'];
  var CAREER_STATUS_TEXT_LOWER_ = {
    empty: '未登録です。「志望校を選ぶ・変更する」から選んでください。',
    editing: '保存済みです。次の面談などで、いつでも変更できます。',
    done: '登録済みです。変更したいときは先生に伝えてください。',
    granted: CAREER_STATUS_TEXT_.granted
  };
  function careerLowerGrade_() {
    var e = state.career && state.career.entry;
    return !!e && e.completionRequired === false;
  }
  function careerGradeAvailable_(grade) {
    if (grade === '中3') return true;
    if (CAREER_GRADES_.indexOf(grade) === -1) return false;
    if (isHomeMode_()) return !!(homeStudent_ && homeStudent_.features && homeStudent_.features.targetSchoolsLowerGrades === true);
    return true;
  }
  var CAREER_MISSING_MESSAGE_ = '一覧にない学校・学科は先生に伝えてください。この欄は空けたまま保存できます。';
  var CAREER_AMBIGUOUS_MESSAGE_ = '保存の結果を確認できませんでした。最新の内容を表示しています。登録内容を確認してください。';
  var careerSeq_ = 0;

  function freshCareerState_() {
    careerSeq_ = (careerSeq_ || 0) + 1; // may run before this block's own initializers
    return { seq: careerSeq_, studentId: null, loaded: false, busy: false, entry: null, draft: null, queries: ['', '', ''], viewFrom: null };
  }
  state.career = freshCareerState_();

  function careerEntryAvailable_() {
    if (isHomeMode_()) return homeCanEnter_() && !!(homeStudent_ && homeStudent_.features && homeStudent_.features.targetSchoolsEntry === true);
    return PAGE_ === 'classroom' && !linkPageMode_;
  }
  function applyCareerMenuButtons_(s) {
    var is3 = !!s && s.grade === '中3';
    var entryBtn = document.getElementById('showCareerTargetsBtn');
    if (entryBtn) entryBtn.hidden = !(!!s && careerGradeAvailable_(s.grade) && careerEntryAvailable_()); // CAREER-GRADES-3: 中1〜中3
    var viewBtn = document.getElementById('showTargetSchoolsBtn');
    // 閲覧のみ link (and an 入力可 link on a server without the entry): the read-only 「志望校を見る」 as before.
    if (viewBtn) viewBtn.hidden = !(is3 && isHomeMode_() && !(entryBtn && !entryBtn.hidden));
  }

  function resetCareer_() {
    state.career = freshCareerState_();
    ['careerList', 'careerSlots', 'careerConfirmRows'].forEach(function (id) { var e = document.getElementById(id); if (e) e.innerHTML = ''; });
    ['careerStudentLabel', 'careerEditStudentLabel', 'careerConfirmStudent', 'careerStatus'].forEach(function (id) { var e = document.getElementById(id); if (e) e.textContent = ''; });
    ['careerMessage', 'careerEditMessage', 'careerConfirmMessage'].forEach(function (id) { if (document.getElementById(id)) showMessage(id, '', ''); });
    var btn = document.getElementById('showCareerTargetsBtn');
    if (btn) btn.hidden = true;
  }

  function careerCurrent_(seq, studentId) {
    var c = state.career;
    return c.seq === seq && !!state.selectedStudent && state.selectedStudent.studentId === studentId && c.studentId === studentId;
  }
  function careerSetBusy_(busy) {
    state.career.busy = busy;
    ['careerEditBtn', 'careerCompleteBtn', 'careerReloadBtn', 'careerSaveBtn', 'careerBackToEditBtn', 'careerToConfirmBtn'].forEach(function (id) {
      var b = document.getElementById(id);
      if (b) b.disabled = busy;
    });
  }
  function careerNormalize_(text) {
    var t = String(text || '');
    if (typeof t.normalize === 'function') t = t.normalize('NFKC');
    return t.replace(/\s+/g, '').toLowerCase();
  }
  function careerSchoolById_(schoolId) {
    var e = state.career.entry;
    return (e && e.schools || []).filter(function (s) { return s.schoolId === schoolId; })[0] || null;
  }
  function careerSlotText_(slot) {
    if (!slot || !slot.programId) return '（未選択）';
    return slot.displayName + (slot.active === false ? '（募集終了・登録済み）' : '');
  }
  function careerDraftFromEntry_(entry) {
    var draft = [];
    for (var p = 1; p <= entry.maxPriority; p++) {
      var t = (entry.targetSchools || []).filter(function (x) { return x.priority === p; })[0] || null;
      draft.push(t ? { schoolId: t.schoolId, programId: t.programId, displayName: t.displayName, active: t.active } : { schoolId: '', programId: '', displayName: '', active: true });
    }
    return draft;
  }

  function showCareerTargets() {
    openCareerTargets_('', '');
  }
  // PROV-TO-TARGETS (2026-12-08): also opened right after a 仮評定 save (with that save's result as the notice).
  // Returns false (and changes nothing) when the 都立志望校 entry is not available here.
  function openCareerTargets_(noticeType, noticeText) {
    var s = state.selectedStudent;
    if (!s || !careerGradeAvailable_(s.grade) || !careerEntryAvailable_()) return false; // CAREER-GRADES-3: 中1〜中3
    resetCareer_();
    applyCareerMenuButtons_(s);
    state.career.studentId = s.studentId;
    document.getElementById('careerStudentLabel').textContent = s.displayName + ' さん';
    goToStep('career-targets');
    loadCareer_(noticeType || '', noticeText || '');
    return true;
  }

  // Reads the list from the server and shows the list screen. Unsent choices are discarded.
  function loadCareer_(noticeType, noticeText) {
    var c = state.career;
    var studentId = c.studentId;
    if (!studentId) return;
    c.seq = ++careerSeq_;
    var seq = c.seq;
    c.loaded = false;
    c.entry = null;
    c.draft = null;
    renderCareerList_();
    careerSetBusy_(true);
    showMessage('careerMessage', 'info', (noticeText ? noticeText + '\n' : '') + '読み込み中…');
    ScoreApi.read('getStudentTargetSchoolsEntry', { studentId: studentId }).then(function (result) {
      if (!careerCurrent_(seq, studentId)) return;
      careerSetBusy_(false);
      if (!result || !result.ok || !result.entry || result.entry.studentId !== studentId) {
        if (isHomeMode_() && window.HomeAuth && window.HomeAuth.isDenied(result)) return; // the link session ended
        renderCareerList_();
        showMessage('careerMessage', '', (noticeText ? noticeText + '\n' : '') + ((result && result.error) || '読み込めませんでした。') +
          '\n「最新の内容を読み込み直す」を押してください。直らない場合は先生に伝えてください。');
        return;
      }
      c.loaded = true;
      c.entry = result.entry;
      renderCareerList_();
      showMessage('careerMessage', noticeType || '', noticeText || '');
    });
  }

  function renderCareerList_() {
    var c = state.career;
    var list = document.getElementById('careerList');
    if (!list) return;
    list.innerHTML = '';
    var e = c.loaded ? c.entry : null;
    var status = document.getElementById('careerStatus');
    if (status) status.textContent = e ? ((careerLowerGrade_() ? CAREER_STATUS_TEXT_LOWER_ : CAREER_STATUS_TEXT_)[e.status] || '') : '';
    if (e) {
      careerDraftFromEntry_(e).forEach(function (slot, i) {
        var row = document.createElement('div');
        row.className = 'summary-row career-row';
        var a = document.createElement('span');
        a.textContent = '第' + (i + 1) + '志望';
        var b = document.createElement('span');
        b.textContent = careerSlotText_(slot);
        row.appendChild(a);
        row.appendChild(b);
        list.appendChild(row);
      });
    }
    var editBtn = document.getElementById('careerEditBtn');
    if (editBtn) editBtn.hidden = !(e && e.editable === true);
    var completeBtn = document.getElementById('careerCompleteBtn');
    if (completeBtn) completeBtn.hidden = !(e && e.status === 'editing' && e.completionRequired !== false); // none below 中3
  }

  function careerReload() {
    if (state.career.busy || !state.career.studentId) return;
    loadCareer_('', '');
  }

  // ---- 選ぶ・変更する
  function careerStartEdit() {
    var c = state.career;
    if (c.busy || !c.loaded || !c.entry || c.entry.editable !== true) return;
    c.draft = careerDraftFromEntry_(c.entry);
    c.queries = ['', '', ''];
    document.getElementById('careerEditStudentLabel').textContent = state.selectedStudent.displayName + ' さん';
    showMessage('careerEditMessage', '', c.entry.status === 'granted' ? '先生の許可による修正です。第1志望から順に選んでください。' : '');
    renderCareerSlots_();
    goToStep('career-edit');
  }

  function renderCareerSlots_() {
    var c = state.career;
    var box = document.getElementById('careerSlots');
    box.innerHTML = '';
    if (!c.draft) return;
    c.draft.forEach(function (slot, i) {
      var card = document.createElement('div');
      card.className = 'private-exam-card career-slot';
      var title = document.createElement('div');
      title.className = 'private-exam-title';
      title.textContent = '第' + (i + 1) + '志望';
      card.appendChild(title);
      var cur = document.createElement('div');
      cur.className = 'career-current';
      cur.textContent = '選択中：' + (slot.programId ? careerSlotText_(slot) : (slot.schoolId ? (careerSchoolById_(slot.schoolId) || {}).schoolName + '（学科・コースを選んでください）' : '（未選択）'));
      card.appendChild(cur);
      // department / course of the chosen school (only when there is a choice to make)
      var school = slot.schoolId ? careerSchoolById_(slot.schoolId) : null;
      if (school && school.programs.length > 1) {
        var pl = document.createElement('div');
        pl.className = 'tap-list career-programs';
        school.programs.forEach(function (prog) {
          var b = document.createElement('div');
          b.className = 'tap-item' + (prog.programId === slot.programId ? ' selected' : '');
          b.textContent = (prog.programId === slot.programId ? '✓ ' : '') + (prog.label || '（学科名なし）') + (prog.active === false ? '（募集終了・登録済み）' : '');
          b.onclick = function () { careerPickProgram_(i, school, prog); };
          pl.appendChild(b);
        });
        card.appendChild(pl);
      }
      var lbl = document.createElement('label');
      lbl.className = 'private-exam-field-label';
      lbl.textContent = slot.schoolId ? '別の学校にする（学校名の一部）' : '学校名の一部を入力';
      card.appendChild(lbl);
      var input = document.createElement('input');
      input.type = 'text';
      input.className = 'career-search';
      input.placeholder = '学校名';
      input.value = c.queries[i] || '';
      input.oninput = function () { c.queries[i] = input.value; renderCareerCandidates_(i, cand); };
      card.appendChild(input);
      var cand = document.createElement('div');
      cand.className = 'tap-list career-candidates';
      card.appendChild(cand);
      renderCareerCandidates_(i, cand);
      if (slot.schoolId || slot.programId) {
        var clear = document.createElement('button');
        clear.className = 'big-button secondary';
        clear.textContent = 'この欄を空ける';
        clear.onclick = function () { c.draft[i] = { schoolId: '', programId: '', displayName: '', active: true }; c.queries[i] = ''; renderCareerSlots_(); };
        card.appendChild(clear);
      }
      box.appendChild(card);
    });
    var hint = document.createElement('div');
    hint.className = 'hint';
    hint.textContent = CAREER_MISSING_MESSAGE_;
    box.appendChild(hint);
  }

  function renderCareerCandidates_(i, el) {
    var c = state.career;
    el.innerHTML = '';
    var q = careerNormalize_(c.queries[i]);
    if (!q) return;
    var hits = (c.entry.schools || []).filter(function (s) { return careerNormalize_(s.schoolName).indexOf(q) !== -1; });
    hits.slice(0, CAREER_MAX_CANDIDATES_).forEach(function (s) {
      var b = document.createElement('div');
      b.className = 'tap-item';
      b.textContent = s.schoolName + (s.active === false ? '（募集終了）' : '');
      b.onclick = function () { careerPickSchool_(i, s); };
      el.appendChild(b);
    });
    if (!hits.length) {
      var none = document.createElement('div');
      none.className = 'hint';
      none.textContent = '候補がありません。' + CAREER_MISSING_MESSAGE_;
      el.appendChild(none);
    } else if (hits.length > CAREER_MAX_CANDIDATES_) {
      var more = document.createElement('div');
      more.className = 'hint';
      more.textContent = '候補が多いため一部だけ表示しています。学校名をもう少し入力してください。';
      el.appendChild(more);
    }
  }

  // Changing the school always clears the department / course (picked again; automatic only when there is just one).
  function careerPickSchool_(i, school) {
    var c = state.career;
    var only = school.programs.length === 1 ? school.programs[0] : null;
    c.draft[i] = only
      ? { schoolId: school.schoolId, programId: only.programId, displayName: [school.schoolName, only.label].filter(Boolean).join(' '), active: only.active !== false }
      : { schoolId: school.schoolId, programId: '', displayName: '', active: true };
    c.queries[i] = '';
    showMessage('careerEditMessage', '', '');
    renderCareerSlots_();
  }
  function careerPickProgram_(i, school, prog) {
    state.career.draft[i] = { schoolId: school.schoolId, programId: prog.programId, displayName: [school.schoolName, prog.label].filter(Boolean).join(' '), active: prog.active !== false };
    showMessage('careerEditMessage', '', '');
    renderCareerSlots_();
  }

  function careerCancelEdit() {
    var c = state.career;
    if (c.busy) return;
    c.draft = null;
    renderCareerList_();
    goToStep('career-targets');
  }

  // first missing priority of a list that must be 第1から連続 (null when complete; 0 when nothing is chosen)
  function careerFirstGap_(draft) {
    var last = 0;
    draft.forEach(function (s, i) { if (s.programId) last = i + 1; });
    if (!last) return 0;
    for (var p = 1; p <= last; p++) if (!draft[p - 1].programId) return p;
    return null;
  }

  function careerToConfirm() {
    var c = state.career;
    if (c.busy || !c.draft) return;
    for (var i = 0; i < c.draft.length; i++) {
      if (c.draft[i].schoolId && !c.draft[i].programId) { showMessage('careerEditMessage', '', '第' + (i + 1) + '志望の学科・コースを選んでください。'); return; }
    }
    var seen = {};
    for (var j = 0; j < c.draft.length; j++) {
      var pid = c.draft[j].programId;
      if (pid && seen[pid]) { showMessage('careerEditMessage', '', '同じ学校・学科が第' + seen[pid] + '志望と第' + (j + 1) + '志望に選ばれています。'); return; }
      if (pid) seen[pid] = j + 1;
    }
    var granted = c.entry.status === 'granted';
    if (granted) {
      var gap = careerFirstGap_(c.draft);
      if (gap !== null) { showMessage('careerEditMessage', '', gap === 0 ? '第1志望を選んでください。' : '第' + gap + '志望が空いています。修正を確定するときは第1志望から順に選んでください。'); return; }
    }
    document.getElementById('careerConfirmStudent').textContent = state.selectedStudent.displayName + ' さん';
    var rows = document.getElementById('careerConfirmRows');
    rows.innerHTML = '';
    c.draft.forEach(function (slot, k) {
      var row = document.createElement('div');
      row.className = 'summary-row career-row';
      var a = document.createElement('span');
      a.textContent = '第' + (k + 1) + '志望';
      var b = document.createElement('span');
      b.textContent = slot.programId ? careerSlotText_(slot) : '（空欄）';
      row.appendChild(a);
      row.appendChild(b);
      rows.appendChild(row);
    });
    var lower = careerLowerGrade_();
    document.getElementById('careerConfirmHint').textContent = granted
      ? '先生の許可による修正です。「変更を確定する」を押すと保存され、その後は再び変更できません。'
      : (lower ? 'この内容で志望校を保存します。次の面談などで、あとから何度でも変更できます。'
        : 'この内容で保存します（下書き）。「入力を完了する」を押すまで、あとから変更できます。');
    document.getElementById('careerSaveBtn').textContent = granted ? '変更を確定する（保存後は再び変更できません）' : (lower ? '志望校を保存' : '保存する');
    showMessage('careerConfirmMessage', '', '');
    goToStep('career-confirm');
  }
  function careerBackToEdit() {
    if (state.career.busy) return;
    renderCareerSlots_();
    goToStep('career-edit');
  }

  // Exactly one request, no automatic resend. Unknown result / CONFLICT / lock: show the server's current list.
  function careerSave() {
    var c = state.career;
    if (c.busy || !c.draft || !c.entry) return;
    var studentId = c.studentId;
    var seq = c.seq;
    var payload = {
      studentId: studentId,
      slots: c.draft.map(function (s, i) { return { priority: i + 1, programId: s.programId || '' }; }),
      expectedVersion: c.entry.version
    };
    if (c.entry.status === 'granted' && c.entry.editGrantedAt) payload.editGrantedAt = c.entry.editGrantedAt;
    careerSetBusy_(true);
    showMessage('careerConfirmMessage', 'info', '保存中…');
    ScoreApi.post('saveStudentTargetSchools', payload).then(function (result) {
      if (!careerCurrent_(seq, studentId)) return;
      careerSetBusy_(false);
      if (result && result.ok && result.entry && result.entry.studentId === studentId) {
        showMessage('careerConfirmMessage', '', ''); // the confirm screen is left; don't keep 「保存中…」 there
        c.entry = result.entry;
        c.loaded = true;
        c.draft = null;
        renderCareerList_();
        goToStep('career-targets');
        var text = result.entry.reedited ? '変更を確定しました。これ以降の変更は先生に伝えてください。'
          : (!result.entry.saved ? '変更はありませんでした。'
            : (result.entry.completionRequired === false ? '志望校を保存しました。次の面談などで、いつでも変更できます。' // CAREER-GRADES-3
              : '保存しました（下書き）。' + (result.entry.canComplete ? '内容がよければ「入力を完了する」を押してください。' : '')));
        showMessage('careerMessage', 'success', text);
        return;
      }
      if (isHomeMode_() && window.HomeAuth && window.HomeAuth.isDenied(result)) return;
      var code = result && result.errorCode;
      if (code === 'TARGET_SCHOOLS_GAP' || code === 'TARGET_SCHOOLS_EMPTY' || code === 'DUPLICATE_PROGRAM') {
        showMessage('careerConfirmMessage', '', result.error);
        return;
      }
      showMessage('careerConfirmMessage', '', '');
      goToStep('career-targets');
      var notice = !result || isAmbiguousNetworkFailure_(result) ? CAREER_AMBIGUOUS_MESSAGE_
        : (code === 'CONFLICT' ? '別の画面（先生など）で志望校が変更されていました。最新の内容を表示しています。もう一度選んでください。' : result.error);
      loadCareer_('', notice);
    });
  }

  function careerComplete() {
    var c = state.career;
    if (c.busy || !c.loaded || !c.entry || c.entry.status !== 'editing') return;
    var gap = careerFirstGap_(careerDraftFromEntry_(c.entry));
    if (gap !== null) {
      showMessage('careerMessage', '', gap === 0 ? '志望校が1校も選ばれていません。第1志望を選んでください。' : '第' + gap + '志望が空いています。第1志望から順に選んでから「入力を完了する」を押してください（今の下書きはそのまま残っています）。');
      return;
    }
    if (!window.confirm('入力を完了すると、志望校は自分では変更できなくなります（変更は先生に頼みます）。完了しますか？')) return;
    var studentId = c.studentId;
    var seq = c.seq;
    careerSetBusy_(true);
    showMessage('careerMessage', 'info', '送信中…');
    ScoreApi.post('completeStudentTargetSchools', { studentId: studentId, expectedVersion: c.entry.version }).then(function (result) {
      if (!careerCurrent_(seq, studentId)) return;
      careerSetBusy_(false);
      if (result && result.ok && result.entry && result.entry.studentId === studentId) {
        c.entry = result.entry;
        renderCareerList_();
        showMessage('careerMessage', 'success', '入力を完了しました。変更したいときは先生に伝えてください。');
        return;
      }
      if (isHomeMode_() && window.HomeAuth && window.HomeAuth.isDenied(result)) return;
      if (result && (result.errorCode === 'TARGET_SCHOOLS_GAP' || result.errorCode === 'TARGET_SCHOOLS_EMPTY')) {
        showMessage('careerMessage', '', result.error);
        return;
      }
      loadCareer_('', !result || isAmbiguousNetworkFailure_(result) ? CAREER_AMBIGUOUS_MESSAGE_
        : (result.errorCode === 'CONFLICT' ? '別の画面で志望校が変更されていました。最新の内容を表示しています。' : result.error));
    });
  }

  // 「内申・必要当日点を見る」: the existing student view (opened only when pressed; it returns to this list).
  function careerShowView() {
    if (state.career.busy) return;
    state.career.viewFrom = 'career';
    showTargetSchools();
  }

  function backToTestsFromCareer() {
    var s = state.selectedStudent;
    resetCareer_();
    applyCareerMenuButtons_(s);
    renderTestList();
    goToStep('tests');
  }


  // ===== CAREER-GRADES-3 (2026-11-30): 中3の仮評定（生徒の申告） =====
  // Who: a 中3 student chosen on a registered classroom browser, or the student's own 入力可 link (the server forces the
  // link's student and refuses a 閲覧のみ link). The school year, the lock, the permission and every calculation are the
  // server's (getStudentProvisionalGrade / saveStudentProvisionalGrade). This screen only shows them and sends the whole
  // record (9 subjects + 4 totals, each a number or null) with the revision it read.
  //   - The method choice (教科別 / 合計, two radio buttons) only shows / hides the two groups: switching never clears anything.
  //   - PROVISIONAL-UI (2026-12-03): the student is not asked what the values are for (uses); the screen shows what was saved
  //     and which numbers can be used (「3科合計 登録済み」「都立の換算内申 計算可」 ...).
  //   - Every value is a native <select> (scroll picker on phones) starting at 「未入力」.
  //   - A saved value is shown fixed (the student can't change it; the teacher can allow one re-edit). A total the entered
  //     subjects already determine is shown as calculated and is never typed a second time.
  //   - Opening the screen writes nothing. A save is sent once (no automatic resend); an unknown result reloads.
  // Shared tablet: responses are checked against the student / request number they were made for.
  var PROV_SUBJECTS_ = [['english', '英語'], ['math', '数学'], ['japanese', '国語'], ['science', '理科'], ['social', '社会'],
    ['music', '音楽'], ['art', '美術'], ['pe', '保健体育'], ['tech_home', '技術家庭']];
  // PROVISIONAL-UI (2026-12-03): short row names (3科 / 5科 / 副教科4科 / 9科); the breakdown and the range are a short note.
  var PROV_TOTALS_ = [
    { key: 'total3', name: '3科', sumName: '3科合計', parts: '英語・数学・国語', min: 3, max: 15, subjects: ['english', 'math', 'japanese'] },
    { key: 'total5', name: '5科', sumName: '5科合計', parts: '英語・数学・国語・理科・社会', min: 5, max: 25, subjects: ['english', 'math', 'japanese', 'science', 'social'] },
    { key: 'totalSub4', name: '副教科4科', sumName: '副教科4科合計', parts: '音楽・美術・保健体育・技術家庭', min: 4, max: 20, subjects: ['music', 'art', 'pe', 'tech_home'] },
    { key: 'total9', name: '9科', sumName: '9科合計', parts: '9教科すべて', min: 9, max: 45, subjects: ['english', 'math', 'japanese', 'science', 'social', 'music', 'art', 'pe', 'tech_home'] }
  ];
  // where a total came from (the server's analysis). Only a sum of the subjects is 「教科別の合計」; a total found from the
  // other two totals is 「9科＝5科＋副教科4科」.
  var PROV_SOURCE_TEXT_ = { entered: '入力した値', subjects: '自動計算（教科別の合計）', calculated: '自動計算（9科＝5科＋副教科4科）' };
  var PROV_GRANT_NOTICE_ = '先生の許可で、登録済みの値も1回だけ修正できます（保存すると元に戻ります）。';
  var PROV_TO_TARGETS_NOTICE_ = '続けて都立志望校を確認してください。都立を受けない場合や後で入力する場合は「メニューに戻る」を押してください。';
  var PROV_AMBIGUOUS_MESSAGE_ ='保存の結果を確認できませんでした。最新の内容を表示しています。登録内容を確認してください。';
  var provSeq_ = 0;
  function freshProvState_() {
    provSeq_ = (provSeq_ || 0) + 1;
    return { seq: provSeq_, studentId: null, loaded: false, busy: false, entry: null, pending: null, fields: {}, errs: {}, badges: {} };
  }
  state.provisional = freshProvState_();

  function provisionalEntryAvailable_() {
    if (isHomeMode_()) return homeCanEnter_() && !!(homeStudent_ && homeStudent_.features && homeStudent_.features.provisionalGradeEntry === true);
    return PAGE_ === 'classroom' && !linkPageMode_;
  }
  function applyProvisionalMenuButton_(s) {
    var btn = document.getElementById('showProvisionalBtn');
    if (btn) btn.hidden = !(s && s.grade === '中3' && provisionalEntryAvailable_());
  }
  function resetProvisional_() {
    state.provisional = freshProvState_();
    ['provStatus', 'provSubjects', 'provTotals', 'provConfirmRows'].forEach(function (id) { var e = document.getElementById(id); if (e) e.innerHTML = ''; });
    ['provStudentLabel', 'provConfirmStudent'].forEach(function (id) { var e = document.getElementById(id); if (e) e.textContent = ''; });
    ['provMessage', 'provConfirmMessage'].forEach(function (id) { if (document.getElementById(id)) showMessage(id, '', ''); });
    provSetMode_('subjects');
    var btn = document.getElementById('showProvisionalBtn');
    if (btn) btn.hidden = true;
  }
  function provCurrent_(seq, studentId) {
    var p = state.provisional;
    return p.seq === seq && !!state.selectedStudent && state.selectedStudent.studentId === studentId && p.studentId === studentId;
  }
  function provSetBusy_(busy) {
    state.provisional.busy = busy;
    ['provToConfirmBtn', 'provReloadBtn', 'provSaveBtn', 'provBackBtn'].forEach(function (id) { var b = document.getElementById(id); if (b) b.disabled = busy; });
  }

  function showProvisional() {
    var s = state.selectedStudent;
    if (!s || s.grade !== '中3' || !provisionalEntryAvailable_()) return;
    resetProvisional_();
    applyProvisionalMenuButton_(s);
    state.provisional.studentId = s.studentId;
    document.getElementById('provStudentLabel').textContent = s.displayName + ' さん';
    goToStep('provisional');
    loadProvisional_('', '');
  }

  function loadProvisional_(noticeType, noticeText) {
    var p = state.provisional;
    var studentId = p.studentId;
    if (!studentId) return;
    p.seq = ++provSeq_;
    var seq = p.seq;
    p.loaded = false;
    p.entry = null;
    renderProvisional_();
    provSetBusy_(true);
    showMessage('provMessage', 'info', (noticeText ? noticeText + '\n' : '') + '読み込み中…');
    ScoreApi.read('getStudentProvisionalGrade', { studentId: studentId }).then(function (result) {
      if (!provCurrent_(seq, studentId)) return;
      provSetBusy_(false);
      if (!result || !result.ok || !result.entry || result.entry.studentId !== studentId) {
        if (isHomeMode_() && window.HomeAuth && window.HomeAuth.isDenied(result)) return;
        showMessage('provMessage', '', (noticeText ? noticeText + '\n' : '') + ((result && result.error) || '読み込めませんでした。') +
          '\n「最新の内容を読み込み直す」を押してください。直らない場合は先生に伝えてください。');
        return;
      }
      p.loaded = true;
      p.entry = result.entry;
      renderProvisional_();
      // keep the teacher's re-edit notice (renderProvisional_ shows it) next to any notice of this load
      var text = [noticeText, result.entry.editGranted === true ? PROV_GRANT_NOTICE_ : ''].filter(Boolean).join(String.fromCharCode(10));
      showMessage('provMessage', noticeText ? (noticeType || '') : (text ? 'info' : ''), text);
    });
  }

  function provMakeSelect_(id, min, max, value, disabled) {
    var sel = document.createElement('select');
    sel.id = id;
    var o0 = document.createElement('option');
    o0.value = '';
    o0.textContent = '未入力';
    sel.appendChild(o0);
    for (var v = min; v <= max; v++) {
      var o = document.createElement('option');
      o.value = String(v);
      o.textContent = String(v);
      sel.appendChild(o);
    }
    sel.value = typeof value === 'number' ? String(value) : '';
    sel.disabled = !!disabled;
    return sel;
  }
  // One field: the name (a <label> tied to the select) and a badge (登録済み / 自動計算) on the left, the select on the right
  // (it moves under the name when the width is short), and an optional short note (breakdown + range) on its own line under
  // them, using the whole width (the range is kept on one line).
  function provRow_(key, title, sub, control, badgeText, range) {
    var wrap = document.createElement('div');
    wrap.className = 'prov-field';
    var row = document.createElement('div');
    row.className = 'prov-row';
    var col = document.createElement('div');
    col.className = 'prov-label-col';
    var label = document.createElement('label');
    label.className = 'prov-label';
    label.htmlFor = control.id;
    label.textContent = title;
    col.appendChild(label);
    var described = [];
    var badge = document.createElement('span');
    badge.id = control.id + '_badge';
    col.appendChild(badge);
    row.appendChild(col);
    row.appendChild(control);
    if (sub) {
      var s = document.createElement('div');
      s.className = 'prov-sub';
      s.id = control.id + '_sub';
      s.textContent = sub;
      if (range) {
        var rg = document.createElement('span');
        rg.className = 'prov-range';
        rg.textContent = range;
        s.appendChild(rg);
      }
      row.appendChild(s);
      described.push(s.id);
    }
    described.push(badge.id);
    if (typeof control.setAttribute === 'function') control.setAttribute('aria-describedby', described.join(' '));
    wrap.appendChild(row);
    var err = document.createElement('div');
    err.className = 'message prov-field-error';
    state.provisional.errs[key] = err; // kept by reference (built at run time)
    state.provisional.badges[key] = badge;
    provSetBadge_(key, badgeText, false);
    wrap.appendChild(err);
    return wrap;
  }
  function provSetBadge_(key, text, auto) {
    var b = state.provisional.badges[key];
    if (!b) return;
    b.textContent = text || '';
    b.hidden = !text;
    b.className = 'prov-badge' + (auto ? ' prov-badge-auto' : '');
  }

  // the server's record as the starting values of the form (only the student's own entries; never the teacher's 仮評定)
  function renderProvisional_() {
    var p = state.provisional;
    var e = p.loaded ? p.entry : null;
    renderProvisionalStatus_(e);
    var subjBox = document.getElementById('provSubjects');
    var totBox = document.getElementById('provTotals');
    if (!subjBox || !totBox) return;
    subjBox.innerHTML = '';
    totBox.innerHTML = '';
    p.fields = {};
    p.errs = {};
    p.badges = {};
    var form = document.getElementById('provForm');
    if (form) form.hidden = !e;
    if (!e) return;
    var rec = e.record;
    var open = e.editGranted === true;
    PROV_SUBJECTS_.forEach(function (sj) {
      var v = rec.subjects[sj[0]];
      var locked = typeof v === 'number' && !open;
      var sel = provMakeSelect_('prov_' + sj[0], 1, 5, v, locked);
      sel.onchange = provRefreshDerived_;
      p.fields[sj[0]] = sel;
      subjBox.appendChild(provRow_(sj[0], sj[1], '', sel, locked ? '登録済み' : ''));
    });
    PROV_TOTALS_.forEach(function (t) {
      var info = rec.totals[t.key] || {};
      var locked = typeof info.entered === 'number' && !open;
      var sel = provMakeSelect_('prov_' + t.key, t.min, t.max, info.entered, locked);
      sel.onchange = provRefreshDerived_;
      p.fields[t.key] = sel;
      totBox.appendChild(provRow_(t.key, t.name, t.parts, sel, locked ? '登録済み' : '', '（' + t.min + '〜' + t.max + '）'));
    });
    provSetMode_(rec.inputMode || (rec.hasSubjects || !PROV_TOTALS_.some(function (t) { return typeof (rec.totals[t.key] || {}).entered === 'number'; }) ? 'subjects' : 'totals'));
    provRefreshDerived_();
    if (open) showMessage('provMessage', 'info', PROV_GRANT_NOTICE_);
  }

  // What the saved record gives: 「3科合計 登録済み」「都立の換算内申 計算可」 ... (no use / school is asked or guessed).
  function provReadyItems_(r) {
    var ready = [];
    var need = [];
    PROV_TOTALS_.forEach(function (t) {
      var info = r.totals[t.key] || {};
      if (typeof info.value === 'number') ready.push(t.sumName + ' ' + (info.source === 'calculated' ? '計算済み' : '登録済み'));
    });
    if (typeof r.kansanNaishin === 'number') ready.push('都立の換算内申 計算可');
    else if (r.tokyoImplied) need.push('都立の換算には追加の入力が必要です');
    return { ready: ready, need: need };
  }
  // 換算内申 = 5科 + 2 × 副教科4科: what is still missing, in one short sentence
  function provKansanMissing_(r) {
    var has = function (k) { return typeof (r.totals[k] || {}).value === 'number'; };
    if (has('total5') && !has('totalSub4')) return '計算には副教科4科の合計（または9科）が必要です。';
    if (!has('total5') && has('totalSub4')) return '計算には5科の合計（または9科）が必要です。';
    return '計算には5科と副教科4科の合計が必要です（片方と9科でも計算できます）。';
  }
  function provSumRow_(box, name, value, source) {
    var row = document.createElement('div');
    row.className = 'prov-sum-row';
    var a = document.createElement('span'); a.className = 'prov-sum-name'; a.textContent = name;
    var b = document.createElement('span'); b.className = 'prov-sum-value'; b.textContent = value;
    row.appendChild(a); row.appendChild(b);
    if (source) { var c = document.createElement('span'); c.className = 'prov-sum-source'; c.textContent = source; row.appendChild(c); }
    box.appendChild(row);
  }
  function renderProvisionalStatus_(e) {
    var box = document.getElementById('provStatus');
    if (!box) return;
    box.innerHTML = '';
    if (!e) return;
    var r = e.record;
    var card = document.createElement('div');
    card.className = 'prov-status';
    var title = document.createElement('div');
    title.className = 'prov-status-title';
    title.textContent = e.schoolYear + '年度 中3の仮評定';
    card.appendChild(title);
    box.appendChild(card);
    if (r.status === 'empty') { // nothing saved yet: one line, so the first field stays on the screen
      var none = document.createElement('div');
      none.className = 'hint';
      none.textContent = 'まだ入力されていません。';
      card.appendChild(none);
      return;
    }
    var items = provReadyItems_(r);
    var ul = document.createElement('ul');
    ul.className = 'prov-ready-list';
    items.ready.concat(items.need).forEach(function (text, i) {
      var li = document.createElement('li');
      li.className = i >= items.ready.length ? 'prov-need' : '';
      li.textContent = (i >= items.ready.length ? '・' : '✓ ') + text;
      ul.appendChild(li);
    });
    if (!items.ready.length && !items.need.length) {
      var li0 = document.createElement('li');
      li0.textContent = '教科の値を保存しています（合計はまだ決まっていません）。';
      ul.appendChild(li0);
    }
    card.appendChild(ul);
    PROV_TOTALS_.forEach(function (t) {
      var info = r.totals[t.key] || {};
      if (typeof info.value === 'number') provSumRow_(card, t.sumName, String(info.value), PROV_SOURCE_TEXT_[info.source] || '');
    });
    var k = document.createElement('div');
    k.className = 'prov-kansan';
    var kn = document.createElement('div'); kn.className = 'prov-kansan-name'; kn.textContent = '換算内申';
    var kd = document.createElement('div'); kd.className = 'prov-kansan-desc'; kd.textContent = '都立・標準の5教科受検';
    k.appendChild(kn); k.appendChild(kd);
    if (typeof r.kansanNaishin === 'number') {
      var kv = document.createElement('div'); kv.className = 'prov-kansan-value'; kv.textContent = r.kansanNaishin + ' / ' + r.kansanMax;
      k.appendChild(kv);
      if (typeof r.referenceScore300 === 'number') provSumRow_(k, '調査書点（300点満点換算）', r.referenceScore300 + '点', '');
    } else {
      var km = document.createElement('div'); km.className = 'prov-kansan-missing'; km.textContent = provKansanMissing_(r);
      k.appendChild(km);
    }
    card.appendChild(k);
    var note = document.createElement('div');
    note.className = 'hint';
    note.textContent = '数値がそろったことと、その高校の出願基準を満たしたかどうかは別です。';
    card.appendChild(note);
  }

  // 入力方法: two radio buttons (教科別 / 合計). Switching only shows / hides the two groups; nothing is cleared.
  function provMode_() {
    var t = document.getElementById('provModeTotals');
    return t && t.checked ? 'totals' : 'subjects';
  }
  function provSetMode_(mode) {
    var a = document.getElementById('provModeSubjects');
    var b = document.getElementById('provModeTotals');
    if (a) a.checked = mode !== 'totals';
    if (b) b.checked = mode === 'totals';
    provApplyMode_();
  }
  function provApplyMode_() {
    var mode = provMode_();
    var a = document.getElementById('provSubjectsBlock');
    var b = document.getElementById('provTotalsBlock');
    if (a) a.hidden = mode !== 'subjects';
    if (b) b.hidden = mode !== 'totals';
    [['provModeSubjectsLabel', 'subjects'], ['provModeTotalsLabel', 'totals']].forEach(function (x) {
      var l = document.getElementById(x[0]);
      if (l) l.className = 'prov-mode-option' + (mode === x[1] ? ' is-selected' : '');
    });
  }
  function provChangeMode() {
    provApplyMode_(); // only shows / hides; nothing is cleared
  }
  // A total that the subjects on the form (all of its group) determine, or that the saved record determines from the other
  // two totals, is shown as 「自動計算」 and can't be typed.
  function provRefreshDerived_() {
    var p = state.provisional;
    var e = p.entry;
    if (!e) return;
    var open = e.editGranted === true;
    PROV_TOTALS_.forEach(function (t) {
      var sel = p.fields[t.key];
      if (!sel) return;
      var info = e.record.totals[t.key] || {};
      var vals = t.subjects.map(function (k) { var el = p.fields[k]; return el && el.value !== '' ? Number(el.value) : null; });
      var all = vals.every(function (v) { return v !== null; });
      var savedEntered = typeof info.entered === 'number';
      // the saved record already determines it from the other two (9科 = 5科 + 副教科4科): shown as calculated, not typed
      var savedCalculated = !savedEntered && info.source === 'calculated' && typeof info.value === 'number';
      if (all && !savedEntered) {
        sel.value = String(vals.reduce(function (s, v) { return s + v; }, 0));
        sel.disabled = true;
        sel.provDerived = 'subjects';
      } else if (savedCalculated) {
        sel.value = String(info.value);
        sel.disabled = true;
        sel.provDerived = 'calculated';
      } else if (sel.provDerived) {
        sel.provDerived = false;
        sel.value = '';
        sel.disabled = savedEntered && !open;
      }
      provSetBadge_(t.key, sel.provDerived ? '自動計算' : (savedEntered && !open ? '登録済み' : ''), !!sel.provDerived);
    });
  }

  // uses: the screen doesn't ask for them. A server that keeps the saved uses when they are left out (usesOptional) gets
  // none; an older server gets the saved uses back unchanged (so a save never clears them).
  function provCollect_() {
    var p = state.provisional;
    var subjects = {};
    PROV_SUBJECTS_.forEach(function (sj) { var el = p.fields[sj[0]]; subjects[sj[0]] = el && el.value !== '' ? Number(el.value) : null; });
    var totals = {};
    PROV_TOTALS_.forEach(function (t) {
      var el = p.fields[t.key];
      totals[t.key] = el && !el.provDerived && el.value !== '' ? Number(el.value) : null;
    });
    var out = { subjects: subjects, totals: totals, inputMode: provMode_() };
    if (!(p.entry && p.entry.usesOptional === true)) out.uses = ((p.entry && p.entry.record && p.entry.record.uses) || []).slice();
    return out;
  }
  function provClearFieldErrors_() {
    PROV_SUBJECTS_.map(function (s) { return s[0]; }).concat(PROV_TOTALS_.map(function (t) { return t.key; })).forEach(function (k) {
      var e = state.provisional.errs[k];
      if (e) { e.textContent = ''; e.className = 'message prov-field-error'; }
    });
  }
  function provShowFieldErrors_(list) {
    provClearFieldErrors_();
    (list || []).forEach(function (fe) { var e = state.provisional.errs[fe.field]; if (e) e.textContent = fe.message; });
    // show the group that has the first error
    var first = (list || [])[0];
    if (first) {
      var isTotal = PROV_TOTALS_.some(function (t) { return t.key === first.field; });
      var f0 = state.provisional.fields[first.field];
      if (provMode_() !== (isTotal ? 'totals' : 'subjects') && !(isTotal && f0 && f0.disabled)) provSetMode_(isTotal ? 'totals' : 'subjects');
    }
  }

  function provToConfirm() {
    var p = state.provisional;
    if (p.busy || !p.loaded || !p.entry) return;
    provClearFieldErrors_();
    var data = provCollect_();
    p.pending = data;
    document.getElementById('provConfirmStudent').textContent = state.selectedStudent.displayName + ' さん';
    var rows = document.getElementById('provConfirmRows');
    rows.innerHTML = '';
    var add = function (label, value) {
      var row = document.createElement('div');
      row.className = 'prov-confirm-row';
      var a = document.createElement('span'); a.textContent = label;
      var b = document.createElement('span'); b.textContent = value;
      row.appendChild(a); row.appendChild(b);
      rows.appendChild(row);
    };
    var anySubject = PROV_SUBJECTS_.some(function (sj) { return data.subjects[sj[0]] !== null; });
    if (anySubject) PROV_SUBJECTS_.forEach(function (sj) { add(sj[1], data.subjects[sj[0]] === null ? '未入力' : String(data.subjects[sj[0]])); });
    PROV_TOTALS_.forEach(function (t) {
      var el = p.fields[t.key];
      var derived = !!el && !!el.provDerived;
      add(t.name, derived ? el.value + '（自動計算）' : (data.totals[t.key] === null ? '未入力' : String(data.totals[t.key])));
    });
    showMessage('provConfirmMessage', '', '');
    goToStep('provisional-confirm');
  }
  function provBackToForm() {
    if (state.provisional.busy) return;
    goToStep('provisional');
  }
  function provReload() {
    if (state.provisional.busy || !state.provisional.studentId) return;
    loadProvisional_('', '');
  }

  // Exactly one request, no automatic resend. Field errors: back to the form with the student's input kept.
  function provSave() {
    var p = state.provisional;
    if (p.busy || !p.entry || !p.pending) return;
    var studentId = p.studentId;
    var seq = p.seq;
    var payload = {
      studentId: studentId,
      subjects: p.pending.subjects,
      totals: p.pending.totals,
      inputMode: p.pending.inputMode,
      expectedRevision: p.entry.revision
    };
    if (p.pending.uses) payload.uses = p.pending.uses;
    if (p.entry.editGranted && p.entry.editGrantedAt) payload.editGrantedAt = p.entry.editGrantedAt;
    provSetBusy_(true);
    showMessage('provConfirmMessage', 'info', '保存中…');
    ScoreApi.post('saveStudentProvisionalGrade', payload).then(function (result) {
      if (!provCurrent_(seq, studentId)) return;
      provSetBusy_(false);
      showMessage('provConfirmMessage', '', '');
      if (result && result.ok && result.entry && result.entry.studentId === studentId) {
        p.entry = result.entry;
        p.loaded = true;
        p.pending = null;
        renderProvisional_();
        var items = provReadyItems_(result.entry.record);
        // PROV-TO-TARGETS (2026-12-08): after a save that was written (also a partial one), go on to the 都立志望校 list of the
        // same student (it reads the saved schools; choosing is not forced, 「メニューに戻る」 is there). The 仮評定 shown
        // here stays as saved; opening it again reads it from the server. No change saved -> stay here as before.
        if (result.entry.saved === true && openCareerTargets_('success', ['仮評定を保存しました。'].concat(items.ready, items.need, [PROV_TO_TARGETS_NOTICE_]).join(String.fromCharCode(10)))) return;
        goToStep('provisional');
        var lines = result.entry.saved ? ['保存しました。'].concat(items.ready, items.need) : ['変更はありませんでした。'];
        showMessage('provMessage', 'success', lines.join(String.fromCharCode(10)));
        return;
      }
      if (isHomeMode_() && window.HomeAuth && window.HomeAuth.isDenied(result)) return;
      var code = result && result.errorCode;
      if (code === 'PROVISIONAL_GRADE_INCONSISTENT' || code === 'PROVISIONAL_GRADE_INVALID_VALUE') {
        goToStep('provisional');
        provShowFieldErrors_(result.fieldErrors);
        showMessage('provMessage', '', result.error + '（前に保存した内容はそのままです）');
        return;
      }
      goToStep('provisional');
      var notice = !result || isAmbiguousNetworkFailure_(result) ? PROV_AMBIGUOUS_MESSAGE_
        : (code === 'CONFLICT' ? '別の画面で仮評定が変更されていました。最新の内容を表示しています。もう一度確認してください。'
          : (code === 'EDIT_LOCKED' ? result.error + ' 最新の内容を表示しています。' : result.error));
      loadProvisional_('', notice);
    });
  }

  function backToTestsFromProvisional() {
    var s = state.selectedStudent;
    resetProvisional_();
    applyProvisionalMenuButton_(s);
    renderTestList();
    goToStep('tests');
  }

  // ===== 戻る操作 =====

  // CLASSROOM-KEY (2026-11-29, 「利用終了・生徒切替」): the previous person's screens, preloaded data, unsent input and late
  // responses are discarded (the classroom registration of the browser stays). The search term and candidate list are
  // cleared too (they were typed by the previous person; UX-INPUT-2 used to keep them).
  function backToSearch() {
    resetAll();
  }

  function backToTests() {
    // 認証済み・取得済みのテスト一覧はstateに残っているため再取得しない。
    renderTestList();
    goToStep('tests');
  }

  function backToScore() {
    // 入力欄の値には触れない（修正時に点数の再入力を不要にするため）。
    goToStep('score');
  }

  function resetAll() {
    newRequestEpoch_(); // CLASSROOM-KEY: late responses of the previous person never reach the next screen
    resetStudentDependentState_();
    state.selectedStudent = null;
    document.getElementById('studentSearch').value = '';
    document.getElementById('studentList').innerHTML = '';
    SUBJECT_KEYS.forEach(function (key) { document.getElementById('s_' + key).value = ''; });
    // Phase 2C: 次の生徒の完了画面に前の生徒の相対成長表示が一瞬でも残らないよう、
    // 明示的にクリアする（次回submitScore成功時にrenderDoneRelativeGrowth_で必ず
    // 上書きされるため必須ではないが、Phase 2Aのdoneフィードバックと同様に防御的に行う）。
    document.getElementById('doneRelativeGrowthItems').innerHTML = '';
    document.getElementById('doneRelativeGrowth').hidden = true;
    // Phase 2D STEP 3: 次の生徒の履歴画面に前の生徒の結果が一瞬でも残らないよう、
    // 明示的にクリアする（resetStudentDependentState_で既にstate/DOMともクリア済みだが、
    // Phase 2Aと同様に防御的に行う）。
    document.getElementById('historyList').innerHTML = '';
    // unsent input of the previous person (ranks, grade averages; the grade form is cleared by resetStudentDependentState_)
    RANK_FIELDS.forEach(function (f) { var e = document.getElementById(f.id); if (e) e.value = ''; });
    SUBJECT_KEYS.forEach(function (key) { var e = document.getElementById('avg_' + key); if (e) e.value = ''; });
    HISTORY_RANK_FIELDS.forEach(function (f) { var e = document.getElementById(f.id); if (e) e.value = ''; });
    if (returnToHomeStudent_()) return; // SCORE-HOME-ACCESS-S3: a home link goes back to the same student's tests
    goToStep('search');
    focusStudentSearch_(); // UX-INPUT-2: 検索語・候補のclearはこれまでどおり維持したうえでfocusを当てる。
  }

  // ===== SCORE-HOME-ACCESS-S3: 家庭用リンク（自分のスマホ） =====
  // index.html#hs=<token>: the teacher's per-student link. The server decides the student from the link (verifyHomeAccess)
  // and allows only that student's own scores, ranks and grades. There is no name search in this mode.
  //   - The token is taken from the URL fragment and removed from the address bar at once (even an invalid one).
  //   - It is kept only in memory (HomeAuth in device-auth.js). Leaving / reloading the page forgets it.
  //   - It is never sent with the classroom device key, and the classroom device key is never stored by this mode.
  var HOME_LINK_PATTERN_ = /^#hs=(hs1_[0-9a-f]{64})$/;
  var HOME_LINK_DENIED_MESSAGE_ = 'このリンクは使えません。先生から渡された最新のリンクで開いてください。';
  var homeStudent_ = null; // { studentId, displayName, grade } from the server (memory only)
  var homeVerifySeq_ = 0;

  function isHomeMode_() {
    return !!(window.HomeAuth && typeof window.HomeAuth.isActive === 'function' && window.HomeAuth.isActive());
  }
  // STUDENT-LINK-ENTRY: true only when the server said this link is 入力・閲覧可 (verifyHomeAccess access 'entry').
  function homeCanEnter_() {
    return isHomeMode_() && typeof window.HomeAuth.canEnter === 'function' && window.HomeAuth.canEnter();
  }
  // CLASSROOM-KEY: a link (#hs= / #pe=) was opened in this tab: never use the classroom registration in it again.
  function enterLinkTab_() {
    linkPageMode_ = true;
    markLinkTab_();
    if (window.ScoreApi && typeof window.ScoreApi.enterLinkTab === 'function') window.ScoreApi.enterLinkTab();
    newRequestEpoch_();
  }

  function clearHomeAccess_() {
    if (window.HomeAuth) window.HomeAuth.clear();
    homeStudent_ = null;
    homeVerifySeq_++;
  }

  function returnToHomeStudent_() {
    if (!isHomeMode_() || !homeStudent_) return false;
    selectStudent(homeStudent_);
    goToStep('tests');
    return true;
  }

  function takeHomeLinkFromUrl_() {
    var hash = String((window.location && window.location.hash) || '');
    if (hash.indexOf('#hs=') !== 0) return { present: false, token: null };
    var m = HOME_LINK_PATTERN_.exec(hash);
    try {
      if (window.history && typeof window.history.replaceState === 'function') {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      } else {
        window.location.hash = '';
      }
    } catch (e) {
      window.location.hash = '';
    }
    return { present: true, token: m ? m[1] : null };
  }

  function showHomeStep_(type, text) {
    showMessage('homeMessage', type, text);
    goToStep('home');
  }

  // Open the student's own screens from the home link (on page load and when the hash changes in the same tab).
  // Any previous student's state on this device is discarded first.
  function startHomeLinkSession_() {
    var link = takeHomeLinkFromUrl_();
    if (!link.present) return false;
    enterLinkTab_(); // SCORE-OPEN-NAME-SELECT / CLASSROOM-KEY: an invalid / revoked link ends here (no name search, no classroom)
    resetStudentDependentState_();
    clearHomeAccess_();
    state.selectedStudent = null;
    document.getElementById('studentSearch').value = '';
    document.getElementById('studentList').innerHTML = '';
    if (!link.token || !window.HomeAuth.setToken(link.token)) {
      showHomeStep_('error', HOME_LINK_DENIED_MESSAGE_);
      return true;
    }
    var seq = homeVerifySeq_;
    var token = link.token;
    showHomeStep_('', '確認中…');
    ScoreApi.read('verifyHomeAccess', {}).then(function (result) {
      if (seq !== homeVerifySeq_ || window.HomeAuth.getToken() !== token) return; // a newer link / leaving the page won
      if (!result || result.ok !== true || !result.student || !result.student.studentId) {
        if (window.HomeAuth.isDenied(result)) return; // handleHomeDenied_ already reset the screen
        clearHomeAccess_();
        showHomeStep_('error', ((result && result.error) || '確認できませんでした。') + ' もう一度リンクを開いてください。');
        return;
      }
      homeStudent_ = { studentId: String(result.student.studentId), displayName: String(result.student.displayName || ''), grade: String(result.student.grade || ''),
        features: { targetSchoolsEntry: !!(result.features && result.features.targetSchoolsEntry === true), // CAREER-TARGET-SCHOOLS-1
          privateExamsEntry: !!(result.features && result.features.privateExamsEntry === true), // CAREER-PRIVATE-EXAMS-2
          targetSchoolsLowerGrades: !!(result.features && result.features.targetSchoolsLowerGrades === true), // CAREER-GRADES-3
          provisionalGradeEntry: !!(result.features && result.features.provisionalGradeEntry === true) } }; // CAREER-GRADES-3
      window.HomeAuth.setAccess(result.access); // STUDENT-LINK-ENTRY: 'entry' only when the server says so
      showMessage('homeMessage', '', '');
      returnToHomeStudent_();
    });
    return true;
  }

  // The server refused the home link (revoked, reissued, expired, ...). HomeAuth already forgot it.
  function handleHomeDenied_() {
    newRequestEpoch_();
    resetStudentDependentState_();
    state.selectedStudent = null;
    homeStudent_ = null;
    homeVerifySeq_++;
    showHomeStep_('error', HOME_LINK_DENIED_MESSAGE_);
  }

  // ===== CLASSROOM-KEY (2026-11-29): 教室用の端末の登録（classroom/ のページだけ） =====
  // The teacher types the shared key once per browser. The key goes only into the registerClassroom POST and is removed
  // from the input at once (never stored or resent); ClassroomAuth keeps a non-extractable signing key in IndexedDB.
  var CLASSROOM_DENIED_MESSAGE_ = 'この端末の教室用の登録が無効になりました（先生が教室用キーを更新・失効したため）。先生に新しいキーで登録してもらってください。';
  var classroomRegisterBusy_ = false;
  function showClassroomRegister_(type, text) {
    goToStep('classroom-register');
    if (document.getElementById('classroomRegisterMessage')) showMessage('classroomRegisterMessage', type, text);
    var input = document.getElementById('classroomKeyInput');
    if (input) input.focus();
  }

  function registerClassroom() {
    if (PAGE_ !== 'classroom' || linkPageMode_ || classroomRegisterBusy_ || !window.ClassroomAuth) return;
    var input = document.getElementById('classroomKeyInput');
    var btn = document.getElementById('classroomRegisterBtn');
    var typed = input ? input.value : '';
    if (input) input.value = ''; // the key is not kept on the screen
    classroomRegisterBusy_ = true;
    if (btn) btn.disabled = true;
    showMessage('classroomRegisterMessage', 'info', '登録中…');
    window.ClassroomAuth.register(typed).then(function (result) {
      typed = null;
      classroomRegisterBusy_ = false;
      if (btn) btn.disabled = false;
      if (linkPageMode_) return; // a link was opened meanwhile: this tab stays a link tab
      if (!result || result.ok !== true) {
        showMessage('classroomRegisterMessage', 'error', (result && result.error) || '登録できませんでした。');
        return;
      }
      showMessage('classroomRegisterMessage', '', '');
      newRequestEpoch_();
      goToStep('search');
      focusStudentSearch_();
    });
  }

  // The server refused the classroom session (key reissued / revoked). ClassroomAuth already forgot the registration.
  function handleClassroomDenied_() {
    if (PAGE_ !== 'classroom' || linkPageMode_) return;
    resetAll();
    showClassroomRegister_('error', CLASSROOM_DENIED_MESSAGE_);
  }

  // A classroom tab that showed a link: the teacher explicitly goes back to the classroom screen (clean reload).
  function returnToClassroom() {
    clearLinkTab_();
    try {
      window.location.replace(window.location.pathname + window.location.search);
    } catch (e) {
      window.location.hash = '';
      window.location.reload();
    }
  }

  // Without a link: the classroom page starts at the name search of a registered browser (or the registration); the root
  // page shows the notice. A tab that had opened a link shows the end notice after a reload (no automatic return).
  function startPlainPage_() {
    if (wasLinkTab_()) {
      linkPageMode_ = true;
      if (window.ScoreApi && typeof window.ScoreApi.enterLinkTab === 'function') window.ScoreApi.enterLinkTab();
      showMessage('homeMessage', '', LINK_ENDED_MESSAGE_ + (PAGE_ === 'classroom' ? ' 教室で使う場合は「教室用の画面に戻る」を押してください。' : ' 続けて使う場合は、もう一度リンクを開いてください。'));
      goToStep('home');
      return;
    }
    if (PAGE_ !== 'classroom') {
      goToStep('moved');
      return;
    }
    if (!window.ClassroomAuth) { showMessage('homeMessage', 'error', '読み込みに失敗しました。ページを再読み込みしてください。'); goToStep('home'); return; }
    window.ClassroomAuth.init();
    showMessage('homeMessage', 'info', '確認中…');
    goToStep('home');
    window.ClassroomAuth.whenReady(function (status) {
      if (linkPageMode_) return; // a link was opened meanwhile
      showMessage('homeMessage', '', '');
      if (status === 'registered') {
        goToStep('search');
        focusStudentSearch_();
        return;
      }
      if (status === 'unsupported') {
        showClassroomRegister_('error', 'このブラウザでは教室用の登録を保存できません。別のブラウザ（Chrome・Safari・Edgeの最新版）で開いてください。');
        return;
      }
      showClassroomRegister_('', '');
    });
  }

  // PERF-3B: ページ読み込み直後に、Spreadsheetへ一切アクセスしない軽量なping action
  // （PublicApi.gsのhandleGetPing_）を1回投げ、ユーザーが生徒検索欄へ入力を始める前に
  // GAS Web Appのcold start分を先取りする。結果は一切使わない(fire-and-forget)。
  // ScoreApi.getは内部でfetch失敗もok:falseへ正規化し例外を投げないため、ここでも
  // .catch等は不要（失敗してもUIには一切影響しない）。
  function warmUpApi_() {
    ScoreApi.get('ping', {});
  }

  // UX-INPUT-2: 5科目+順位欄のEnterキー移動対象を、既存の正本配列SUBJECT_KEYS/RANK_FIELDSから
  // 動的に導出する（11個のIDを別定数として二重管理しない。将来の科目数・順位欄変更にも
  // そのまま追従する）。並び順はDOM上の既存入力順（english→math→science→social→japanese→
  // englishRank→mathRank→scienceRank→socialRank→japaneseRank→totalRank）と完全に一致する。
  function buildScoreEnterNavigationIds_() {
    var ids = SUBJECT_KEYS.map(function (key) { return 's_' + key; });
    RANK_FIELDS.forEach(function (f) { ids.push(f.id); });
    return ids;
  }

  // UX-INPUT-2: 5科目+順位欄をEnterキーで既存入力順どおり次へfocus移動するためのsetup。
  // 桁数・inputイベント・blur・入力値による自動advanceは一切行わない（Enterキーの明示的な
  // 押下のみで移動する）。最終欄(r_total)のEnterは「確認する」button(scoreConfirmBtn)へ
  // focusを移すだけで、goToConfirm()・submitScore()・ScoreApi.post()のいずれも直接呼ばない
  // （確認画面への遷移・保存は、button側の標準動作またはユーザーの別操作に委ねる）。
  function setupScoreFieldEnterNavigation_() {
    var ids = buildScoreEnterNavigationIds_();
    ids.forEach(function (id, index) {
      var el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('keydown', function (event) {
        if (event.key !== 'Enter') return;
        if (event.isComposing || event.keyCode === 229) return; // IME変換確定のEnterは無視する。
        if (event.repeat) return; // 長押しによるkeydown連続発火で複数欄分移動しないようにする。
        event.preventDefault();
        var nextId = ids[index + 1];
        var nextEl = nextId ? document.getElementById(nextId) : document.getElementById('scoreConfirmBtn');
        if (nextEl) nextEl.focus();
      });
    });
  }

  // STUDENT-GRADE-9SUBJECT-PUBLIC-UI-IMPL-1: 年度選択肢は実行時の年に依存するため、静的HTMLでは
  // 書けずJSで構築する（学年・学期はPrivate側の固定選択肢と同じく静的HTMLのままで十分なため、
  // あえて動的構築しない）。
  function populateGradeYearOptions_() {
    var select = document.getElementById('gradeYearSelect');
    var years = buildGradeYearOptions_();
    select.innerHTML = '';
    years.forEach(function (y) {
      var opt = document.createElement('option');
      opt.value = String(y);
      opt.textContent = y + '年度';
      select.appendChild(opt);
    });
    select.selectedIndex = GRADE_YEAR_CURRENT_INDEX_; // 配列は昇順固定長10件、インデックス5=現在年
  }

  applyScoreInputRange_();
  populateGradeYearOptions_();
  warmUpApi_();
  // UX-INPUT-2: the search field gets the focus when the search screen is shown (startPlainPage_; CLASSROOM-KEY: on the
  // classroom page only, after the stored registration was found).
  setupScoreFieldEnterNavigation_();
  // EXAM-GUIDANCE-PHASE3C-2: if opened from a per-student link (#pe=...), go straight to the private exam screen.
  // Otherwise: a registered device starts at the name search, an unregistered one at the registration step.
  // SCORE-HOME-ACCESS-S3: a home link (#hs=...) goes straight to that student's own screens.
  if (window.HomeAuth) window.HomeAuth.onDenied(handleHomeDenied_);
  if (window.ClassroomAuth && typeof window.ClassroomAuth.onDenied === 'function') window.ClassroomAuth.onDenied(handleClassroomDenied_);
  // CLASSROOM-KEY: without a link, the classroom page starts at the name search of a registered browser (otherwise the
  // registration step), and the root page shows the notice (startPlainPage_).
  if (!startPrivateExamLinkSession_() && !startHomeLinkSession_()) {
    startPlainPage_();
  }
  if (typeof window.addEventListener === 'function') {
    window.addEventListener('hashchange', function () { if (!startPrivateExamLinkSession_()) startHomeLinkSession_(); });
  // Leaving the page (closing the tab, navigating away, reloading): discard the token and the screen contents (also
  // so they don't remain in the back/forward cache). Just moving to the background doesn't fire this (a residual risk
  // when a device is left unattended).
    // SCORE-OPEN-NAME-SELECT: on the normal URL too (any student can be opened by name, so a page restored from the
    // back/forward cache must not show the previous student).
    window.addEventListener('pagehide', function () {
      clearPrivateExamAccess_();
      clearHomeAccess_(); // SCORE-HOME-ACCESS-S3: forget the home link too
      resetAll();
    });
  }

  window.ScoreAppUi = {
    registerClassroom: registerClassroom, // CLASSROOM-KEY
    returnToClassroom: returnToClassroom, // CLASSROOM-KEY
    completePrivateExams: completePrivateExams, // SCORE-EDIT-LOCK-S2
    onStudentSearchInput: onStudentSearchInput,
    goToConfirm: goToConfirm,
    submitScore: submitScore,
    backToSearch: backToSearch,
    backToTests: backToTests,
    backToScore: backToScore,
    resetAll: resetAll,
    // Phase 2B STEP 5: 学年平均入力
    showAverageInputTests: showAverageInputTests,
    goToAverageConfirm: goToAverageConfirm,
    saveAverageScore: saveAverageScore,
    backToTestsFromAverage: backToTestsFromAverage,
    backToAverageTests: backToAverageTests,
    backToAverageForm: backToAverageForm,
    // Phase 2D STEP 3: これまでの結果を見る
    showScoreHistory: showScoreHistory,
    backToTestsFromHistory: backToTestsFromHistory,
    showHistoryTab: showHistoryTab, // SCORE-HISTORY-VIEW-1
    showTargetSchools: showTargetSchools, // EXAM-GUIDANCE-STUDENT-VIEW
    backToTestsFromTargetSchools: backToTestsFromTargetSchools,
    // CAREER-TARGET-SCHOOLS-1: 都立志望校の入力
    showCareerTargets: showCareerTargets,
    careerReload: careerReload,
    careerStartEdit: careerStartEdit,
    careerCancelEdit: careerCancelEdit,
    careerToConfirm: careerToConfirm,
    careerBackToEdit: careerBackToEdit,
    careerSave: careerSave,
    careerComplete: careerComplete,
    careerShowView: careerShowView,
    backToTestsFromCareer: backToTestsFromCareer,
    // CAREER-GRADES-3: 中3の仮評定
    showProvisional: showProvisional,
    provChangeMode: provChangeMode,
    provToConfirm: provToConfirm,
    provBackToForm: provBackToForm,
    provReload: provReload,
    provSave: provSave,
    backToTestsFromProvisional: backToTestsFromProvisional,
    backToStudentMenu: backToStudentMenu, // SCORE-HISTORY-VIEW-1: 保存後に同じ生徒のメニューへ
    backToScoreHistory: backToScoreHistory,
    // STEP B: 学年順位の後追い入力
    saveHistoryRank: saveHistoryRank_,
    // STUDENT-GRADE-9SUBJECT-PUBLIC-UI-IMPL-1: 内申点（9教科評定）入力
    showGradeInput: showGradeInput,
    backToTestsFromGrade: backToTestsFromGrade,
    goToGradeForm: goToGradeForm,
    backToGradeSelect: backToGradeSelect,
    goToGradeConfirm: goToGradeConfirm,
    backToGradeForm: backToGradeForm,
    recheckGradeSaveStatus: recheckGradeSaveStatus,
    saveGradeHistoryEntry: saveGradeHistoryEntry,
    // EXAM-GUIDANCE-PHASE3C: 私立受験校・受験日
    showPrivateExams: showPrivateExams,
    addPrivateExamRow: addPrivateExamRow,
    reloadPrivateExams: reloadPrivateExams,
    backToTestsFromPrivateExams: backToTestsFromPrivateExams
  };
})();
