/* 통계 값의 의미를 보존하는 공통 모듈. 원본 행을 수정하지 않으며 검증 완료를 주장하지 않습니다. */
(function (root, factory) {
  const api = factory();
  root.FishStatistics = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";
  const VERSION = 2;
  const TYPES = new Set([
    "mean",
    "median",
    "fold_change",
    "percent",
    "range",
    "point_estimate",
    "qualitative",
    "unknown",
  ]);
  const QUANTITIES = [
    "value",
    "mean",
    "median",
    "q1",
    "q3",
    "whisker_low",
    "whisker_high",
    "range_min",
    "range_max",
  ];
  const SNAPSHOT_FIELDS = [
    ...QUANTITIES,
    "sd",
    "se",
    "n",
    "statistic_type",
    "value_unit",
    "value_source",
    "response",
    "source_text",
  ];
  const LABELS = {
    mean: "평균",
    median: "중앙값",
    fold_change: "배수 변화",
    percent: "백분율",
    range: "범위",
    point_estimate: "점 추정값",
    qualitative: "정성 결과",
    unknown: "통계 유형 미확인",
  };
  const GRAPH_LABELS = {
    numerical: "그래프 수치 판독 · 검토 필요",
    qualitative_only: "그래프 정성 정보만 확인",
    unreadable: "그래프 수치 판독 불가",
    not_requested: "그래프 수치 판독 미요청",
    not_applicable: "그래프 수치 판독 대상 아님",
  };
  const clone = (value) =>
    value === undefined
      ? undefined
      : typeof structuredClone === "function"
        ? structuredClone(value)
        : JSON.parse(JSON.stringify(value));
  const text = (value) =>
    value === null || value === undefined ? "" : String(value).trim();
  function present(value) {
    return !/^(?:|nr|na|n\/a|null|undefined|not reported|미보고|해당\s*없음|[-–—])$/i.test(
      text(value),
    );
  }
  function isNumeric(value) {
    if (!present(value) || typeof value === "boolean") return false;
    const candidate = text(value).replace(/−/g, "-");
    // 일부 논문의 중점 소수 표기는 판정할 때만 변환합니다. 원문 문자열은 그대로 보존합니다.
    // 숫자 사이 중점 하나만 허용하여 곱셈식·단위·범위 등을 수치로 오인하지 않습니다.
    const decimal = /^[+-]?\d+·\d+(?:e[+-]?\d+)?$/i.test(candidate)
      ? candidate.replace("·", ".")
      : candidate;
    return (
      /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(decimal) &&
      Number.isFinite(Number(decimal))
    );
  }
  function graphSource(value) {
    return /^(?:graph(?:_estimate)?|figure)$/i.test(text(value));
  }
  function significance(value) {
    const s = text(value).toLowerCase();
    if (/\bns\b|not significant|no significant|비유의|유의하지/.test(s))
      return "not_significant";
    if (/p\s*[<≤]\s*0?\.(?:0[0-4]\d*|05)\b|^significant$|유의함/.test(s))
      return "significant";
    return "unknown";
  }
  // 같은 비교에 한해 단순 모순을 표시합니다. 이 검사는 논문의 진위를 검증하지 않습니다.
  function detectConflicts(sources) {
    const details = [];
    for (let i = 0; i < sources.length; i++)
      for (let j = i + 1; j < sources.length; j++) {
        const a = sources[i],
          b = sources[j];
        const scope = [
          "group_id",
          "endpoint",
          "tissue",
          "duration",
          "duration_value",
          "concentration",
          "concentration_value",
          "comparison_reference",
        ];
        if (
          scope.some(
            (key) =>
              present(a[key]) &&
              present(b[key]) &&
              text(a[key]) !== text(b[key]),
          )
        )
          continue;
        const sa = significance(a.significance),
          sb = significance(b.significance);
        if (sa !== "unknown" && sb !== "unknown" && sa !== sb)
          details.push(`근거 ${i + 1}과 ${j + 1}의 유의성 보고가 다름`);
      }
    return details;
  }
  function normalizeRow(input, options = {}) {
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw new TypeError("결과 행은 객체여야 합니다.");
    const row = clone(input);
    const notes = Array.isArray(row.normalization_notes)
      ? [...row.normalization_notes]
      : present(row.normalization_notes)
        ? [text(row.normalization_notes)]
        : [];
    const note = (message) => {
      if (!notes.includes(message)) notes.push(message);
    };
    const audit = () => {
      if (!row.statistic_original)
        row.statistic_original = Object.fromEntries(
          SNAPSHOT_FIELDS.filter((key) => Object.hasOwn(input, key)).map(
            (key) => [key, clone(input[key])],
          ),
        );
    };
    let type = text(row.statistic_type).toLowerCase();
    if (type === "estimate") type = "point_estimate";
    const foldUnit =
      /^(?:fold(?:[ _-]?(?:change|increase|decrease))?|배(?:수|수 변화)?)$/i.test(
        text(row.value_unit),
      );
    // fold 단위로 보고된 평균·중앙값도 있으므로, 명시된 통계 유형을 단위로 덮어쓰지 않습니다.
    if (foldUnit && (!TYPES.has(type) || type === "unknown")) {
      audit();
      type = "fold_change";
      note("배수 단위가 명시되어 fold_change로 분류함");
    }
    if (!TYPES.has(type)) {
      if (type) note(`지원되지 않은 통계 유형 '${type}'을 unknown으로 표시함`);
      type = present(row.median)
        ? "median"
        : present(row.range_min) || present(row.range_max)
          ? "range"
          : QUANTITIES.some((key) => present(row[key]))
            ? "unknown"
            : "qualitative";
    }
    row.statistic_type = type;
    // 유형 자체가 배수 변화임을 명시한 경우의 표시 단위 보완입니다. 원문 단위를 새로 추출한 것은 아닙니다.
    if (type === "fold_change" && !present(row.value_unit)) {
      audit();
      row.value_unit = "fold";
      note(
        "명시된 fold_change 유형에 따라 표시 단위를 fold로 보완함; 원문 단위 직접 보고 여부는 원본에 보존함",
      );
    }
    // 구 버전 mean 칸은 배수·기타 수치도 담았으므로 명시된 평균만 평균으로 취급합니다.
    if (present(row.mean) && type !== "mean") {
      audit();
      const destination = type === "median" ? "median" : "value";
      if (!present(row[destination]) && type !== "range")
        row[destination] = row.mean;
      else if (type !== "range" && text(row[destination]) !== text(row.mean))
        note("기존 mean과 주 값이 달라 원본 필드를 별도 보존함");
      row.mean = "";
      note(
        type === "fold_change"
          ? "기존 mean의 배수 값을 value로 이동함; 평균으로 해석하지 않음"
          : "명시된 통계 유형에 따라 기존 mean을 분리하고 원본을 보존함",
      );
    }
    if (type === "mean" || type === "median") {
      if (!present(row[type]) && present(row.value)) row[type] = row.value;
      if (!present(row.value) && present(row[type])) row.value = row[type];
      if (
        present(row.value) &&
        present(row[type]) &&
        text(row.value) !== text(row[type])
      )
        note("주 값과 통계 값이 서로 달라 수동 확인이 필요함");
    }
    if (!present(row.comparison_direction)) {
      if (/^(?:increase|increased|up|증가)$/i.test(text(row.response)))
        row.comparison_direction = "increase";
      else if (/^(?:decrease|decreased|down|감소)$/i.test(text(row.response)))
        row.comparison_direction = "decrease";
      else if (/^(?:no change|unchanged|변화 없음)$/i.test(text(row.response)))
        row.comparison_direction = "no_change";
      else row.comparison_direction = "unknown";
    }
    row.comparison_reference = present(row.comparison_reference)
      ? row.comparison_reference
      : "";
    row.evidence_sources = Array.isArray(row.evidence_sources)
      ? row.evidence_sources.filter(
          (source) =>
            source && typeof source === "object" && !Array.isArray(source),
        )
      : [];
    row.has_numeric_result = QUANTITIES.some((key) => isNumeric(row[key]));
    if (typeof options.graphRequested === "boolean")
      row.graph_reading_requested = options.graphRequested;
    const isGraph = graphSource(row.value_source);
    const graphEvidence = row.evidence_sources.filter((source) =>
      graphSource(source.source_type || source.value_source),
    );
    const graphHasNumber =
      (isGraph && row.has_numeric_result) ||
      graphEvidence.some(
        (source) =>
          !/^(?:p_?value|sample_size|significance|n)$/i.test(
            text(source.claim_type),
          ) && QUANTITIES.some((key) => isNumeric(source[key])),
      );
    const graphPresent = isGraph || graphEvidence.length > 0;
    if (row.graph_reading_requested === false)
      row.graph_reading_status = "not_requested";
    else if (graphPresent)
      row.graph_reading_status = graphHasNumber
        ? "numerical"
        : row.graph_reading_status === "unreadable" ||
            /unreadable|판독\s*(?:불가|불가능)|해상도.*부족/i.test(
              text(row.missing_reason),
            )
          ? "unreadable"
          : "qualitative_only";
    else
      row.graph_reading_status =
        row.graph_reading_requested === true
          ? "not_applicable"
          : "not_requested";
    if (
      graphPresent &&
      !graphHasNumber &&
      input.graph_reading_status === "numerical"
    )
      note("그래프 수치가 없어 numerical 상태를 정정함");
    if (
      type === "mean" &&
      /box\s*plot|boxplot|상자/i.test(
        text(row.graph_details?.chart_type || row.chart_type),
      ) &&
      !/^mean$/i.test(text(row.graph_details?.central_tendency))
    )
      note(
        "상자그림의 평균 여부를 범례에서 확인해야 함; 중앙값으로 자동 변환하지 않음",
      );
    const conflicts = detectConflicts(row.evidence_sources);
    const existing = Array.isArray(row.conflict_details)
      ? row.conflict_details
      : present(row.conflict_details)
        ? [text(row.conflict_details)]
        : [];
    row.conflict_details = [...new Set([...existing, ...conflicts])];
    row.evidence_conflict =
      row.evidence_conflict === true ||
      row.evidence_conflict === "true" ||
      row.conflict_details.length > 0;
    row.evidence_conflict_status = row.evidence_conflict
      ? "detected"
      : row.evidence_sources.length > 1
        ? "not_detected"
        : "not_checked";
    row.requires_manual_review = Boolean(
      row.requires_manual_review ||
      notes.length ||
      row.evidence_conflict ||
      graphPresent ||
      type === "unknown",
    );
    row.normalization_notes = notes;
    row.statistics_schema_version = VERSION;
    return row;
  }
  const normalizeRows = (rows, options) => {
    if (!Array.isArray(rows)) throw new TypeError("결과는 배열이어야 합니다.");
    return rows.map((row) => normalizeRow(row, options));
  };
  function describeRow(input, options) {
    const row = normalizeRow(input, options),
      details = [];
    const type = row.statistic_type;
    let value =
      type === "mean" ? row.mean : type === "median" ? row.median : row.value;
    if (type === "range")
      value =
        present(row.range_min) || present(row.range_max)
          ? `${present(row.range_min) ? row.range_min : "미보고"}–${present(row.range_max) ? row.range_max : "미보고"}`
          : "";
    let valueText = present(value)
      ? `${value}${present(row.value_unit) ? ` ${row.value_unit}` : ""}`
      : type === "qualitative" && present(row.response)
        ? text(row.response)
        : "수치 미보고";
    if (type === "mean") {
      if (present(row.sd)) details.push(`SD ${row.sd}`);
      if (present(row.se)) details.push(`SE ${row.se}`);
    }
    if (type === "median") {
      if (present(row.q1) || present(row.q3))
        details.push(
          `Q1 ${present(row.q1) ? row.q1 : "미보고"}, Q3 ${present(row.q3) ? row.q3 : "미보고"}`,
        );
      if (present(row.whisker_low) || present(row.whisker_high))
        details.push(
          `수염 ${present(row.whisker_low) ? row.whisker_low : "미보고"}–${present(row.whisker_high) ? row.whisker_high : "미보고"}`,
        );
    }
    if (present(row.n)) details.push(`n=${row.n}`);
    if (type === "fold_change")
      details.push(
        { increase: "증가", decrease: "감소", no_change: "변화 없음" }[
          row.comparison_direction
        ] || "방향 미확인",
      );
    if (present(row.comparison_reference))
      details.push(`비교 기준: ${row.comparison_reference}`);
    if (present(row.graph_uncertainty))
      details.push(
        `판독 불확실성: ${typeof row.graph_uncertainty === "object" ? JSON.stringify(row.graph_uncertainty) : row.graph_uncertainty}`,
      );
    return {
      label: LABELS[type],
      valueText,
      details,
      graphStatus: row.graph_reading_status,
      graphStatusLabel: GRAPH_LABELS[row.graph_reading_status],
      needsReview: row.requires_manual_review,
      warnings: [...row.normalization_notes, ...row.conflict_details],
    };
  }
  function formatValue(row, options) {
    const d = describeRow(row, options);
    return `${d.label}: ${d.valueText}${d.details.length ? ` (${d.details.join("; ")})` : ""}`;
  }
  // 기존 Results 열은 유지하고 아래 열만 뒤에 붙입니다.
  const exportColumns = Object.freeze([
    "statistic_type",
    "value",
    "median",
    "q1",
    "q3",
    "whisker_low",
    "whisker_high",
    "range_min",
    "range_max",
    "comparison_reference",
    "comparison_direction",
    "graph_reading_status",
    "graph_uncertainty",
    "graph_details",
    "evidence_conflict",
    "evidence_conflict_status",
    "conflict_details",
    "evidence_sources",
    "requires_manual_review",
    "normalization_notes",
    "statistic_original",
    "statistics_schema_version",
  ]);
  function exportValues(input, options) {
    const row = normalizeRow(input, options);
    return exportColumns.map((key) =>
      row[key] === undefined || row[key] === null
        ? ""
        : typeof row[key] === "object"
          ? JSON.stringify(row[key])
          : row[key],
    );
  }
  function summarizeRows(rows, options) {
    const normalized = normalizeRows(rows, options);
    return {
      total: normalized.length,
      numeric: normalized.filter((row) => row.has_numeric_result).length,
      graph_numerical: normalized.filter(
        (row) => row.graph_reading_status === "numerical",
      ).length,
      graph_qualitative_only: normalized.filter(
        (row) => row.graph_reading_status === "qualitative_only",
      ).length,
      graph_unreadable: normalized.filter(
        (row) => row.graph_reading_status === "unreadable",
      ).length,
      conflicts: normalized.filter((row) => row.evidence_conflict).length,
      needs_review: normalized.filter((row) => row.requires_manual_review)
        .length,
    };
  }
  // 본문 Results와 별도 그림 판독은 서로 다른 레코드입니다. 표시할 개수만 계산합니다.
  // 관련 그림 선택은 호출자가 맡으며, 수치나 검증 상태를 Results 행으로 옮기지 않습니다.
  function graphStageContext(row, figureReadings = []) {
    const figures = figureReadings
      .filter((figure) => Array.isArray(figure.rows) && figure.rows.length)
      .map((figure) => ({
        label: figure.label,
        total: figure.rows.length,
        numerical: figure.rows.filter(
          (point) =>
            point.reading_status === "numerical_estimate" &&
            QUANTITIES.some((key) => isNumeric(point[key])),
        ).length,
        canOpen: figure.canOpen === true,
      }));
    if (!figures.length) return null;
    return {
      figures,
      total: figures.reduce((sum, figure) => sum + figure.total, 0),
      numerical: figures.reduce((sum, figure) => sum + figure.numerical, 0),
      resultRowHasNumber: row
        ? QUANTITIES.some((key) => isNumeric(row[key]))
        : null,
      note: "Graph readings에 따로 저장된 그림 단위 기록입니다. Results의 개별 행과 자동 대응하거나 검증한 값은 아닙니다.",
    };
  }
  const rowSchema = Object.freeze({
    statistic_type:
      "mean|median|fold_change|percent|range|point_estimate|qualitative|unknown",
    value: "",
    mean: "",
    median: "",
    q1: "",
    q3: "",
    whisker_low: "",
    whisker_high: "",
    range_min: "",
    range_max: "",
    sd: "",
    se: "",
    n: "",
    comparison_reference: "",
    comparison_direction: "increase|decrease|no_change|unknown",
    graph_reading_status:
      "numerical|qualitative_only|unreadable|not_requested|not_applicable",
    graph_uncertainty: "",
    graph_details: {
      chart_type: "",
      central_tendency: "",
      axis_scale: "",
      axis_unit: "",
      panel: "",
      limitations: "",
    },
    evidence_sources: [],
    evidence_conflict: false,
    conflict_details: [],
  });
  function promptInstructions({
    withImages = false,
    graphRequested,
    separateFigureStage = false,
  } = {}) {
    const stage = [
      "현재 본문 추출 요청과 전체 논문 작업의 그래프 옵션을 구분한다.",
      typeof graphRequested === "boolean"
        ? `전체 논문 작업의 그래프 수치 판독 옵션은 ${graphRequested ? "활성화" : "비활성화"}되어 있다.`
        : "전체 논문 작업의 그래프 옵션 상태는 이 요청만으로 추정하지 않는다.",
      graphRequested && separateFigureStage
        ? "별도 그림 단계에서 Graph readings를 추출하도록 설정되어 있다. 이 본문 요청에 그림 수치를 쓰지 않았다는 이유로 전체 그래프 판독이 미요청·실패했다고 기록하지 않는다. 별도 단계가 완료됐다고 미리 단정하지도 않는다."
        : "다른 추출 단계의 실행 여부나 완료 상태를 이 요청의 결과만으로 단정하지 않는다.",
      !withImages
        ? 'graph_uncertainty나 missing_reason에 이미지 제약을 쓸 때는 "현재 본문 추출 요청에 그래프 이미지가 제공되지 않아 좌표를 판독하지 않음"처럼 현재 요청 범위만 설명한다.'
        : "현재 요청에 제공된 이미지 범위와 여기서 실제 확인한 근거만 설명한다.",
    ].join(" ");
    return `통계 추출 규칙 v2:\n- mean에는 원문·표·범례가 평균이라고 명시한 값만 쓴다. 중앙값은 median, 배수 변화는 fold_change와 value, 백분율은 percent와 value, 범위는 range_min/range_max에 분리한다. 통계 유형이 불명확하면 unknown이다.\n- 2.6-fold decrease는 value=2.6, comparison_direction=decrease로 기록한다. 임의로 역수나 평균을 계산하지 않는다. 비교 기준을 comparison_reference에 원문대로 적는다.\n- 상자그림은 범례에서 중앙선·상자·수염의 정의를 확인하고 median/q1/q3/whisker_low/whisker_high를 별도 기록한다. 수염을 min/max로 간주하거나 SD/SE로 변환하지 않는다.\n- 없는 수치, SD, SE, n을 만들지 말고 빈 문자열로 둔다. 0은 유효한 값이다. n과 유의성만 확인한 경우 수치 판독 성공이 아니다.\n- graph_reading_status=numerical은 그래프에서 실제 결과값을 읽은 경우에만 사용한다. 정성·유의성만 읽으면 qualitative_only, 수치 판독이 불가능하면 unreadable이다. 추정 수치에는 graph_uncertainty, graph_details의 축 단위·선형/로그·패널·한계를 적는다.\n- evidence_sources는 [{source_type:'text|table|graph',source_page:'',figure_table:'',source_text:'짧은 원문 근거',endpoint:'',duration_value:'',comparison_reference:'',significance:'',value:'',median:''}] 형식으로 근거를 분리한다. 본문과 그림이 다르면 양쪽을 보존하고 evidence_conflict=true와 conflict_details에 차이를 적는다. 모델 판단을 검증 완료로 표시하지 않는다.\n- ${withImages ? "제공된 이미지의 축·범례가 식별되는 경우에만 수치를 판독한다. 불명확하면 값은 비워 둔다." : "이번 요청에는 그래프 이미지가 없으므로 그래프 좌표를 새로 판독하지 않는다. 본문·표의 수치와 정성적인 그림 언급만 사용한다."}\n- ${stage}`;
  }
  return {
    VERSION,
    rowSchema,
    promptInstructions,
    normalizeRow,
    normalizeRows,
    describeRow,
    formatValue,
    exportColumns,
    exportValues,
    summarizeRows,
    graphStageContext,
    isNumeric,
  };
});
