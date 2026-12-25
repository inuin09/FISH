/* 리뷰의 연구 연결을 파생 검사합니다. 원문 값·저장 ID·사람의 검증 상태는 바꾸지 않습니다. */
(() => {
  const version = "2026-12-25.1";
  const copy = (value) =>
    value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  const list = (value) => (Array.isArray(value) ? value : []);
  const key = (value) =>
    typeof value === "string"
      ? value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim()
      : "";
  const present = (value) =>
    key(value) &&
    !/^(?:nr|na|n\/a|unknown|not reported|미보고)$/.test(key(value));
  const refKey = (value) =>
    key(value)
      .replace(/[\[\]()]/g, "")
      .trim();
  const idKey = (value) => (typeof value === "string" ? value.trim() : "");
  const reasons = Object.freeze({
    missing_study: "저장된 연구 ID가 연구 목록에 없습니다.",
    duplicate_study_id:
      "같은 연구 ID가 여러 레코드에 있어 연결을 확정하지 않았습니다.",
    missing_section: "절 정보가 부족해 같은 절의 연구인지 확인할 수 없습니다.",
    section_mismatch: "결과와 연구 레코드의 절이 다릅니다.",
    missing_reference: "인용 정보가 부족해 같은 연구인지 확인할 수 없습니다.",
    reference_mismatch: "결과와 연구 레코드의 인용이 다릅니다.",
    missing_toxicant: "물질 정보가 부족해 연결을 확인할 수 없습니다.",
    toxicant_mismatch: "결과와 연구 레코드의 물질명이 다릅니다.",
    missing_organism: "생물 정보가 부족해 연결을 확인할 수 없습니다.",
    organism_mismatch: "결과와 연구 레코드의 생물명이 다릅니다.",
  });
  const labels = Object.freeze({
    matched: "연결 필드 일치",
    filtered: "원본 연결 일부 확인 필요",
    ambiguous: "연결 후보 여러 개·확인 필요",
    unresolved: "연결 확인 필요",
    not_applicable: "개별 인용 연구 연결 대상 아님",
  });

  function references(value) {
    const refs = list(typeof value === "string" ? value.split(/;\s*/) : [])
      .filter(present)
      .map(refKey)
      .filter(Boolean);
    // 저자명 뒤에 연도만 나열한 축약 인용도 단일 연구로 확정하지 않습니다.
    const years =
      typeof value === "string"
        ? value.match(/\b(?:18|19|20)\d{2}[a-z]?\b/gi) || []
        : [];
    return {
      values: [...new Set(refs)],
      ambiguous: refs.length > 1 || years.length > 1,
    };
  }

  function mismatchCodes(row, study, refs) {
    const codes = [];
    if (!present(row.section) || !present(study.section))
      codes.push("missing_section");
    else if (key(row.section) !== key(study.section))
      codes.push("section_mismatch");
    if (!refs.values.length || !present(study.ref))
      codes.push("missing_reference");
    else if (!refs.values.includes(refKey(study.ref)))
      codes.push("reference_mismatch");
    for (const [field, name] of [
      ["toxicant_name", "toxicant"],
      ["scientific_name_reported", "organism"],
    ]) {
      const value =
        field === "scientific_name_reported"
          ? present(study[field])
            ? study[field]
            : study.organism_name
          : study[field];
      if (!present(row[field]) || !present(value))
        codes.push(`missing_${name}`);
      else if (key(row[field]) !== key(value)) codes.push(`${name}_mismatch`);
    }
    return codes;
  }

  function hasHumanVerification(value) {
    const status = key(value);
    return /^(?:verified|(?:human|manually)[ _-]?verified|confirmed|reviewed|검증\s*완료|확인\s*완료|검증됨|확인됨)$/.test(
      status,
    );
  }

  /**
   * 저장된 ID의 엄격한 일치 여부만 검사합니다.
   * 후보가 하나여도 원래 연결에 없으면 새 ID를 자동 추가하지 않습니다.
   * 같은 인용의 여러 조건은 논문 한 편이라는 이유로 합치거나 임의 선택하지 않습니다.
   */
  function auditRow(input, studies) {
    const row =
      input && typeof input === "object" && !Array.isArray(input) ? input : {};
    const originalIds = Object.hasOwn(row, "study_ids")
      ? copy(row.study_ids)
      : [];
    const recorded = [
      ...new Set(list(row.study_ids).map(idKey).filter(Boolean)),
    ];
    const refs = references(row.ref);
    const warnings = [];
    const warn = (code, message, ids = []) => {
      if (!warnings.some((warning) => warning.code === code))
        warnings.push({ code, message, study_ids: [...ids] });
    };
    const index = new Map();
    for (const study of list(studies)) {
      if (!study || typeof study !== "object" || Array.isArray(study)) continue;
      const id = idKey(study.id);
      if (!id) continue;
      index.set(id, [...(index.get(id) || []), study]);
    }
    const invalidIds =
      Object.hasOwn(row, "study_ids") &&
      (!Array.isArray(row.study_ids) || row.study_ids.some((id) => !idKey(id)));
    if (invalidIds)
      warn(
        "invalid_study_ids",
        "저장된 연구 ID 형식이 올바르지 않아 자동 확정하지 않았습니다.",
      );
    if (list(row.study_ids).length > recorded.length && !invalidIds)
      warn(
        "duplicate_recorded_ids",
        "같은 연구 ID가 원본 연결에 반복되어 있습니다.",
      );
    if (refs.ambiguous)
      warn(
        "multiple_references",
        "여러 연구가 함께 인용되어 있어 개별 결과의 연결을 자동 확정하지 않았습니다.",
      );
    const unclear = key(row.link_status) === "unclear";
    if (unclear)
      warn(
        "source_link_unclear",
        "원래 추출 결과가 연결 미확인으로 표시되어 있습니다.",
      );

    const candidateIds = [];
    for (const [id, entries] of index)
      if (entries.length === 1 && !mismatchCodes(row, entries[0], refs).length)
        candidateIds.push(id);
    const rejected = [];
    const compatible = [];
    for (const id of recorded) {
      const entries = index.get(id);
      const codes = !entries
        ? ["missing_study"]
        : entries.length !== 1
          ? ["duplicate_study_id"]
          : mismatchCodes(row, entries[0], refs);
      if (codes.length)
        rejected.push({
          id,
          codes,
          messages: codes.map((code) => reasons[code]),
        });
      else compatible.push(id);
    }
    for (const code of Object.keys(reasons)) {
      const ids = rejected
        .filter((item) => item.codes.includes(code))
        .map((item) => item.id);
      if (ids.length) warn(code, reasons[code], ids);
    }
    if (candidateIds.length > 1)
      warn(
        "multiple_candidates",
        "같은 절·인용·물질·생물에 여러 연구 레코드가 있습니다. 농도·기간·조직 등 조건을 확인해야 합니다.",
        candidateIds,
      );
    if (candidateIds.length === 1 && !compatible.includes(candidateIds[0]))
      warn(
        "unrecorded_candidate",
        "일치하는 후보가 있으나 원본 연결에 없어 자동 추가하지 않았습니다.",
        candidateIds,
      );

    const synthesized =
      !present(row.ref) &&
      recorded.length === 0 &&
      [
        "synthesized evidence",
        "hypothesized mechanism",
        "meta-analytic evidence",
      ].includes(key(row.evidence_type));
    const notApplicable = synthesized && !invalidIds && !unclear;
    const canResolve =
      !notApplicable &&
      !invalidIds &&
      !refs.ambiguous &&
      !unclear &&
      candidateIds.length === 1 &&
      compatible.includes(candidateIds[0]);
    const resolved = canResolve ? [...candidateIds] : [];
    if (!notApplicable && !resolved.length && !warnings.length)
      warn(
        "no_strict_match",
        "절·인용·물질·생물이 모두 일치하는 연결을 확인하지 못했습니다.",
      );
    if (warnings.length && hasHumanVerification(row.verification_status))
      warn(
        "verification_conflict",
        "기존 검증 표시는 보존했습니다. 파생 연결 검사와의 차이는 사람이 다시 확인해야 합니다.",
      );
    const status = notApplicable
      ? "not_applicable"
      : resolved.length
        ? warnings.length
          ? "filtered"
          : "matched"
        : refs.ambiguous || unclear || candidateIds.length > 1
          ? "ambiguous"
          : "unresolved";
    return {
      version,
      status,
      status_label: labels[status],
      original_study_ids: originalIds,
      recorded_ids: recorded,
      compatible_ids: compatible,
      resolved_ids: resolved,
      candidate_ids: candidateIds,
      rejected,
      warnings,
      requires_review: !notApplicable && warnings.length > 0,
      original_verification_status: copy(row.verification_status),
      derived_human_verified: false,
      basis: "exact_section_reference_toxicant_organism",
    };
  }

  function audit(data, rows) {
    const results = list(rows).map((row, rowIndex) => ({
      row_index: rowIndex,
      ...auditRow(row, data?.reviewed_studies),
    }));
    const summary = {
      total_rows: results.length,
      requires_review: results.filter((row) => row.requires_review).length,
      cross_section_rows: results.filter((row) =>
        row.rejected.some((item) => item.codes.includes("section_mismatch")),
      ).length,
    };
    for (const status of Object.keys(labels))
      summary[status] = results.filter((row) => row.status === status).length;
    return { version, rows: results, summary, source_modified: false };
  }

  globalThis.FishReviewLinks = Object.freeze({ version, auditRow, audit });
})();
