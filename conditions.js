/* 명시적인 단일 수질 표만 표시용 그룹에 연결합니다. 최초 추출 객체는 변경하지 않습니다. */
(() => {
  const VERSION = "2026-12-24.1";
  const NOTICE =
    "수질 표 기준으로 표시 · 최초 추출은 보존됨 · 표 판독값도 사람 검증 전";
  const DEFINITIONS = [
    {
      name: "Temperature",
      key: "water_temperature",
      core: true,
      aliases: ["temperature", "water temperature", "수온"],
    },
    { name: "pH", key: "ph", core: true, aliases: ["ph"] },
    {
      name: "Salinity",
      key: "salinity",
      core: true,
      aliases: ["salinity", "염분"],
    },
    {
      name: "Dissolved oxygen",
      key: "dissolved_oxygen",
      core: true,
      aliases: ["dissolved oxygen", "do", "용존산소", "용존 산소"],
    },
    {
      name: "Chemical oxygen demand",
      aliases: [
        "chemical oxygen demand",
        "cod",
        "화학적 산소 요구량",
        "화학적 산소요구량",
      ],
    },
    { name: "Ammonia", aliases: ["ammonia", "암모니아"] },
    { name: "Nitrite", aliases: ["nitrite", "아질산", "아질산염"] },
    { name: "Nitrate", aliases: ["nitrate", "질산", "질산염"] },
  ];
  const clone = (value) =>
    Array.isArray(value)
      ? value.map(clone)
      : value && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value).map(([key, item]) => [key, clone(item)]),
          )
        : value;
  const text = (value) => (value == null ? "" : String(value));
  const norm = (value) => text(value).normalize("NFKC").toLowerCase().trim();
  const comparable = (value) =>
    norm(value).replace(/μ|µ/g, "u").replace(/\+\/-/g, "±").replace(/\s+/g, "");
  const unitKey = (value) =>
    comparable(value)
      .replace(/\^/g, "")
      .replace(/g([npo]2?)?l-1$/, "g$1/l");
  function parameter(label) {
    const bare = norm(label)
      .replace(/\([^()]*\)|\[[^\[\]]*\]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    return DEFINITIONS.find((definition) => definition.aliases.includes(bare));
  }
  function waterCaption(caption) {
    const value = norm(caption);
    if (
      /\b(?:effects?|responses?|changes?|before|after|different|treatments?|control|recovery)\b|처리별|처리군별|노출 후|회복 후|변화/.test(
        value,
      )
    )
      return false;
    return /\b(?:water|seawater)\s+(?:quality|parameters?|conditions?|characteristics)\b|\bexperimental\s+(?:conditions?|water quality)\b|\b(?:chemical|physical|physicochemical|physico-chemical)\s+(?:components?|characteristics|parameters?|properties)\s+of\s+(?:sea)?water\b|수질\s*(?:조건|특성|성분|환경)?|(?:해수|사육수)\s*(?:조건|특성|성분)/.test(
      value,
    );
  }
  function knownUnit(definition, unit) {
    const key = unitKey(unit);
    if (definition.key === "ph") return key === "" || key === "ph";
    if (definition.key === "water_temperature")
      return ["°c", "°f", "k"].includes(key);
    if (definition.key === "salinity")
      return ["‰", "ppt", "psu", "%", "g/l"].includes(key);
    return (
      /^(?:[num]?g(?:n|p|o2)?|[um]?mol)\/(?:l|ml)$/.test(key) ||
      key === "ppm" ||
      (definition.key === "dissolved_oxygen" && key === "%")
    );
  }
  function labelUnit(label, definition) {
    const groups = [
      ...text(label).matchAll(/\(([^()]*)\)|\[([^\[\]]*)\]/g),
    ].map((match) => (match[1] ?? match[2]).trim());
    const units = groups.filter((value) => knownUnit(definition, value));
    if (definition.key === "ph" && !groups.length) return "";
    // (control), (treatment A) 같은 추가 수식어를 단위로 오인하지 않습니다.
    return units.length === 1 && groups.length === 1 ? units[0] : null;
  }
  // 수치/범위를 문자열로 보존할 뿐 평균·SD·SE로 해석하거나 단위를 환산하지 않습니다.
  const NUMBER = "[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?";
  const VALUE = new RegExp(
    `^([<>≤≥]?\\s*${NUMBER}(?:\\s*(?:±|\\+\\/-|–|-|to)\\s*${NUMBER})?)(.*)$`,
    "u",
  );
  function tableValue(raw, unit, definition) {
    if (
      typeof raw !== "string" &&
      !(typeof raw === "number" && Number.isFinite(raw))
    )
      return null;
    const cell = text(raw).trim(),
      match = cell.match(VALUE);
    if (!match) return null;
    const suffix = match[2].trim();
    if (
      suffix &&
      (!knownUnit(definition, suffix) || unitKey(suffix) !== unitKey(unit))
    )
      return null;
    return suffix || !unit ? cell : `${cell} ${unit}`;
  }
  function originalUnit(value, definition) {
    const input = text(value).trim();
    // OCR로 ±가 깨진 본문도 단위 비교는 가능하지만 수치 자체를 고치지는 않습니다.
    const suffix = input.match(
      /(°[CF]|K|‰|ppt|psu|%|(?:[nμµum]?g(?:\s*[NPO]2?)?|[μµum]?mol)\s*(?:\/\s*(?:m?L)|L[⁻-]?[¹1])|ppm)\s*$/i,
    )?.[1];
    return suffix && knownUnit(definition, suffix) ? suffix : null;
  }
  function sourceAudit(group, table, row, definition, extra = {}) {
    return {
      group_id: group?.id ?? null,
      field:
        definition?.key ||
        (definition ? `other_conditions.${definition.name}` : "*"),
      name: definition?.name || "수질 표 범위",
      original_value: null,
      table_value: null,
      table_label: table?.label ?? null,
      page: table?.page ?? null,
      raw_label: row?.[0] ?? null,
      raw_cell: row?.[1] ?? null,
      status: "blocked",
      difference_type: null,
      requires_manual_review: true,
      source_verification: "unverified_model_table_extraction",
      ...extra,
    };
  }
  function resolve(data = {}) {
    const groups = Array.isArray(data.groups) ? clone(data.groups) : [];
    const audit = [],
      warnings = [];
    const result = {
      version: VERSION,
      status: "not_applicable",
      groups,
      audit,
      warnings,
      applied_count: 0,
      matched_count: 0,
      blocked_count: 0,
      notice: "최초 수질 추출값 표시 · 명시적인 표 연결이 확인되지 않음",
    };
    const tables = (Array.isArray(data.tabledata) ? data.tabledata : []).filter(
      (table) => table && waterCaption(table.caption),
    );
    const block = (reason) => {
      result.status = "blocked";
      result.notice =
        "최초 수질 추출값 표시 · 수질 표 적용 보류 · 사람 확인 필요";
      warnings.push(reason);
      for (const table of tables.length ? tables : [null])
        audit.push(sourceAudit(groups[0], table, null, null, { reason }));
      result.blocked_count = audit.length;
      return result;
    };
    if (!tables.length) return result;
    if (
      groups.length !== 1 ||
      !Array.isArray(data.organisms) ||
      data.organisms.length !== 1
    )
      return block(
        "복수 그룹·생물 또는 누락된 실험 범위 때문에 수질 표를 자동 적용하지 않았습니다.",
      );
    const group = groups[0];
    if (!group?.organism_id || group.organism_id !== data.organisms[0]?.id)
      return block(
        "그룹과 생물의 연결이 명시적으로 일치하지 않아 적용을 보류했습니다.",
      );
    if (
      (group.experiments != null && !Array.isArray(group.experiments)) ||
      (group.experiments?.length || 0) > 1
    )
      return block(
        "여러 실험 또는 불명확한 실험 범위 때문에 수질 표 적용을 보류했습니다.",
      );
    if (tables.length !== 1)
      return block(
        "수질 조건 표가 여러 개여서 적용 범위를 확정하지 않았습니다.",
      );
    const table = tables[0];
    if (
      table.error ||
      !text(table.label).trim() ||
      !/^\d+$/.test(text(table.page)) ||
      Number(table.page) < 1
    )
      return block("표 추출 오류 또는 표 번호·페이지 근거가 부족합니다.");
    if (
      !Array.isArray(table.columns) ||
      table.columns.length !== 2 ||
      !Array.isArray(table.rows) ||
      table.rows.some((row) => !Array.isArray(row) || row.length !== 2)
    )
      return block(
        "명시적인 항목/값 2열 표가 아니거나 잘린 행이 있어 적용을 보류했습니다.",
      );
    if (
      !/^(?:items?|parameters?|variables?|conditions?|항목|수질 항목)$/i.test(
        text(table.columns[0]).trim(),
      ) ||
      !/^(?:values?|ranges?|측정값|값|범위)$/i.test(
        text(table.columns[1]).trim(),
      )
    )
      return block("수질 표의 항목/값 열 제목을 확정하지 못했습니다.");
    const recognized = table.rows
      .map((row) => ({ row, definition: parameter(row[0]) }))
      .filter((entry) => entry.definition);
    const names = recognized.map((entry) => entry.definition.name);
    if (new Set(names).size !== names.length)
      return block(
        "같은 수질 항목이 표에 반복되어 그룹·기간 범위를 확정하지 못했습니다.",
      );
    if (
      recognized.length < 3 ||
      recognized.filter((entry) => entry.definition.core).length < 2
    )
      return block(
        "수질 조건 표임을 뒷받침하는 지표가 부족합니다(서로 다른 지표 3개, 기본 수질 지표 2개 이상 필요).",
      );
    if (
      group.other_conditions != null &&
      !Array.isArray(group.other_conditions)
    )
      return block(
        "기존 기타 수질 항목의 형식이 불명확해 적용을 보류했습니다.",
      );
    for (const { row, definition } of recognized) {
      const others = (group.other_conditions || [])
        .map((entry, index) => ({ entry, index }))
        .filter(
          ({ entry }) => parameter(entry?.name)?.name === definition.name,
        );
      const original = definition.key
        ? group[definition.key]
        : others.length === 1
          ? others[0].entry.value
          : null;
      const unit = labelUnit(row[0], definition);
      const value = unit == null ? null : tableValue(row[1], unit, definition);
      const record = sourceAudit(group, table, row, definition, {
        original_value: original ?? null,
        table_value: value,
      });
      audit.push(record);
      if (!definition.key && others.length > 1) {
        record.reason =
          "기존 그룹에 동일 수질 항목이 여러 개 있어 어느 항목인지 확정하지 않았습니다.";
      } else if (unit == null) {
        record.reason =
          "행 라벨의 단위가 없거나 불명확합니다. pH 외에는 단위를 추정하지 않습니다.";
      } else if (value == null) {
        record.reason =
          "셀의 명시 값과 행 단위가 일치하지 않거나 숫자·범위를 확정하지 못했습니다.";
      } else if (comparable(original) === comparable(value)) {
        record.status = "matched";
        record.reason =
          "표 값과 최초 추출값이 같은 표기입니다. 표 판독의 정확성을 인증하지 않습니다.";
      } else {
        record.status = "table_preferred";
        const priorUnit = originalUnit(original, definition);
        record.difference_type =
          priorUnit && unitKey(priorUnit) !== unitKey(unit)
            ? "unit_conflict"
            : "text_mismatch";
        record.reason =
          "단일 실험 범위의 명시적 수질 표 값을 표시용 복제본에 적용했습니다. 최초 추출값은 audit와 원본 그룹에 보존됩니다.";
        if (definition.key) group[definition.key] = value;
        else if (others.length === 1)
          group.other_conditions[others[0].index].value = value;
        else
          (group.other_conditions ||= []).push({
            name: definition.name,
            value,
          });
      }
    }
    result.applied_count = audit.filter(
      (entry) => entry.status === "table_preferred",
    ).length;
    result.matched_count = audit.filter(
      (entry) => entry.status === "matched",
    ).length;
    result.blocked_count = audit.filter(
      (entry) => entry.status === "blocked",
    ).length;
    if (result.applied_count)
      result.status = result.blocked_count ? "partial" : "table_preferred";
    else if (result.matched_count)
      result.status = result.blocked_count ? "partial" : "matched";
    else result.status = "blocked";
    result.notice =
      result.applied_count || result.matched_count
        ? NOTICE
        : "최초 수질 추출값 표시 · 수질 표 적용 보류 · 사람 확인 필요";
    if (result.applied_count)
      warnings.push(
        "수질 표와 최초 추출값에 차이가 있습니다. 아래 원래 값·표 값·단위 불일치를 확인하세요.",
      );
    if (result.blocked_count)
      warnings.push(
        "단위나 적용 범위가 불명확한 항목은 최초 추출값을 유지했습니다.",
      );
    return result;
  }
  globalThis.FishConditions = Object.freeze({ VERSION, NOTICE, resolve });
})();
