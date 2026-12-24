/* 원문·추출값의 의심 지점을 기록합니다. 원문 오류를 추정해 고치거나 원본 값을 덮지 않습니다. */
(() => {
  const version = "2026-12-24.2";
  const string = (value) => String(value ?? "");
  const oneLine = (value) => string(value).replace(/\s+/g, " ").trim();
  const list = (value) => (Array.isArray(value) ? value : []);
  const escapeRegex = (value) =>
    string(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const nonempty = (value) =>
    oneLine(value) && !/^(NR|NA|N\/A|unknown)$/i.test(oneLine(value));
  const metadataWords =
    /\b(?:body\s+(?:length|weight)|mean\s+(?:length|weight)|water\s+temperature|salinity|dissolved\s+oxygen)\b/i;
  const numberPattern =
    /\b\d+(?:\.\d+)?\s+7\s+\d+(?:\.\d+)?\b|\b\d+\.\d*7\d*\.\d+\b|\d\s*�\s*\d/g;
  const metalNames = new Set([
    "lead",
    "cadmium",
    "chromium",
    "mercury",
    "arsenic",
    "copper",
    "zinc",
    "nickel",
    "cobalt",
    "aluminium",
    "aluminum",
    "iron",
    "manganese",
    "selenium",
    "silver",
    "tin",
  ]);
  const metals = new RegExp(`\\b(?:${[...metalNames].join("|")})\\b`, "gi");

  const promptGuidance = `Source consistency rules:
- PDF text may corrupt ±, minus signs, exponents, µ/μ or degree signs. For example µg can become mg and µmol can become mmol: verify the printed unit on an attached image and never normalize these prefixes from plausibility. A numeric token such as "12.3 7 0.4" or "12.370.4" is suspect, not a license to replace every 7 with ±. If an attached page image clearly resolves the glyph, transcribe what is printed and preserve the page/quote as evidence. Otherwise keep the raw form or mark it unreadable; do not invent a corrected value, SD, SE or sample size.
- Compare exposure units and specimen labels across abstract, Methods, tables and Results. Preserve each source statement if they differ; never silently harmonize mg/L with mg/kg or serum with plasma. Different matrices/routes may legitimately use different units: flag for review instead of declaring an error.
- Preserve an internally inconsistent reagent or recipe statement in the evidence even if it seems like an author typo. Do not replace its chemical name with the study's main toxicant or discard the unexpected name.`;
  const overviewGuidance = `Also return "source_issues": [] or a list of {"kind":"ocr_ambiguity|unit_discrepancy|specimen_label_discrepancy|reagent_discrepancy|other","field":"affected field","message":"short Korean review note","values":["each conflicting value verbatim"],"evidence":[{"page":1,"text":"verbatim excerpt, at most 300 characters"}]}. Record only issues supported by this PDF. These are review candidates, not corrections. Include body length/weight evidence; when a page image resolves corrupted PDF text, add kind="ocr_resolved_from_image" and preserve the raw text and visually read value in values. Do not claim human verification.`;

  function suspiciousNumbers(value) {
    return [...string(value).matchAll(new RegExp(numberPattern))].map(
      (match) => ({
        value: match[0],
        index: match.index,
      }),
    );
  }

  // Methods·농도/수질 표를 우선 보고 의심 숫자가 있는 쪽을 보완합니다.
  // µ→m처럼 겉보기에는 정상인 텍스트 오염도 있어 기호 오류 정규식만으로 고르지 않습니다.
  function overviewImagePages(pages, maxImages = 2) {
    const limit = Math.max(
      0,
      Math.min(4, Number.isFinite(maxImages) ? Math.floor(maxImages) : 2),
    );
    return list(pages)
      .map((page, index) => {
        const text = oneLine(page);
        const methods =
          /(?:materials?\s+and\s+methods?|experimental\s+(?:design|fish|animals?|conditions?|diets?)|feed\s+ingredients|diets?\s+formulation)/i.test(
            text,
          );
        const conditionTable =
          /\btable\s+\d+\b/i.test(text) &&
          /(?:chemical\s+components\s+of\s+(?:sea)?water|water\s+quality|composition\s+(?:of\s+)?(?:the\s+)?(?:experimental\s+)?diets?|formulation\s+of\s+(?:the\s+)?(?:experimental\s+)?diet|sodium\s+selenite|dietary\s+(?:concentrations?|levels?)|experimental\s+conditions?)/i.test(
            text,
          );
        const suspicious = suspiciousNumbers(page).filter((match) =>
          metadataWords.test(
            string(page).slice(
              Math.max(0, match.index - 110),
              match.index + match.value.length + 70,
            ),
          ),
        ).length;
        return {
          page: index + 1,
          score:
            (conditionTable ? 12 : 0) +
            (methods ? 7 : 0) +
            Math.min(4, suspicious),
        };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || a.page - b.page)
      .slice(0, limit)
      .map((item) => item.page)
      .sort((a, b) => a - b);
  }

  function excerpt(source, start = 0, length = 300) {
    const from = Math.max(0, start);
    return {
      page:
        Number.isInteger(Number(source.page)) && Number(source.page) > 0
          ? Number(source.page)
          : null,
      text: string(source.text).slice(from, from + Math.min(300, length)),
      source: source.source || "stored_evidence",
      ...(source.field ? { field: source.field } : {}),
    };
  }
  function deduplicate(items) {
    return [
      ...new Map(
        items
          .filter((item) => item.text)
          .map((item) => [
            JSON.stringify([item.page, item.text, item.source]),
            item,
          ]),
      ).values(),
    ];
  }
  function bibliographyStart(raw, nextPage = "") {
    const standalone =
      /(?:^|\n)\s*(?:References|Bibliography)\s*(?:\n|$)/im.exec(raw);
    let boundary = standalone?.index ?? null;
    // 2단 조판은 다른 단의 본문 문장 뒤에 참고문헌 제목을 붙일 수 있습니다.
    // 문장 끝·제목 뒤 줄바꿈·이어지는 복수 저자/연도 서지를 모두 확인합니다.
    // "see references" 같은 본문 언급만으로 나머지 본문을 버리지 않습니다.
    for (const heading of raw.matchAll(
      /[.!?][ \t]+(References|Bibliography)[ \t]*(?=\r?\n|$)/g,
    )) {
      const start = heading.index + heading[0].indexOf(heading[1]);
      if (boundary !== null && start >= boundary) continue;
      const following =
        `${raw.slice(start + heading[1].length)}\n${nextPage}`.slice(0, 3000);
      const entries = [
        ...following.matchAll(
          /\b[A-Z][A-Za-z'’−-]+,\s*(?:[A-Z]\.\s*){1,4}[^\n]{0,350}?\b(?:18|19|20)\d{2}[a-z]?\)?\./g,
        ),
      ];
      if (entries.length >= 2) boundary = start;
    }
    return boundary;
  }

  function sourcesFor(data, rows, pages) {
    const sources = [];
    let referencesReached = false;
    list(pages).forEach((page, i) => {
      if (referencesReached) return;
      const raw = string(page);
      const references = bibliographyStart(raw, string(pages[i + 1]));
      sources.push({
        page: i + 1,
        text: references !== null ? raw.slice(0, references) : raw,
        source: "pdf_text",
      });
      if (references !== null) referencesReached = true;
    });
    for (const item of [
      ...list(data.evidence),
      ...list(data.source_audit?.source_excerpts),
    ])
      sources.push({
        page: item.page,
        text: item.text,
        source: "stored_evidence",
        field: item.field,
      });
    for (const group of list(data.groups))
      for (const item of list(group.experiments))
        sources.push({
          page: item.source_page,
          text: item.source_text,
          source: "stored_evidence",
          field: `group:${group.id || ""}`,
        });
    for (const row of list(rows)) {
      sources.push({
        page: row.source_page,
        text: row.source_text,
        source: "result_evidence",
        field: row.endpoint,
      });
      for (const item of list(row.evidence_sources))
        sources.push({
          page: item.source_page,
          text: item.source_text,
          source: "result_evidence",
          field: row.endpoint,
        });
    }
    for (const table of list(data.tabledata))
      sources.push({
        page: table.page,
        text: [table.caption, table.notes].filter(Boolean).join("\n"),
        source: "table_caption",
        field: table.label,
      });
    return deduplicate(sources);
  }
  function mentions(text, names) {
    return names.some((name) =>
      new RegExp(`(?:^|[^a-z])${escapeRegex(name)}(?:$|[^a-z])`, "i").test(
        oneLine(text),
      ),
    );
  }
  function massUnits(value) {
    return [
      ...string(value).matchAll(
        /(?<![A-Za-zµμ])([numkµμ]?g)\s*(?:[A-Z][A-Za-z0-9+()]*\s*)?\/\s*(ml|l|kg|g)\b/gi,
      ),
    ].map((match) => ({
      unit: match[0],
      dimension: /^(?:ml|l)$/i.test(match[2]) ? "mass/volume" : "mass/mass",
      index: match.index,
      value:
        oneLine(
          string(value).slice(Math.max(0, match.index - 25), match.index),
        ).match(/([\d.]+)\s*$/)?.[1] || "",
    }));
  }

  function audit(data = {}, { rows = [], pages = [] } = {}) {
    const sources = sourcesFor(data, rows, pages);
    const issues = [];
    const add = (issue) => {
      const values = [
        ...new Set(list(issue.values).map(string).filter(Boolean)),
      ];
      const evidence = deduplicate(
        list(issue.evidence).map((item) => excerpt(item)),
      );
      issues.push({
        id: `${issue.kind}:${issue.field || "paper"}:${issues.length + 1}`,
        status: "needs_review",
        origin: "deterministic_rule",
        ...issue,
        values,
        evidence,
        corrected_value: null,
      });
    };

    for (const organism of list(data.organisms)) {
      for (const field of ["body_length", "body_weight"]) {
        const value = string(organism[field]);
        if (!suspiciousNumbers(value).length) continue;
        const terms =
          field === "body_length"
            ? /(?:body|mean)\s+length/i
            : /(?:body|mean)\s+weight/i;
        const support = sources
          .flatMap((source) => {
            const match = terms.exec(source.text);
            return match
              ? [excerpt(source, Math.max(0, match.index - 30), 250)]
              : [];
          })
          .slice(0, 4);
        add({
          kind: "ocr_ambiguity",
          field: `organism:${organism.id || ""}.${field}`,
          message:
            "숫자 사이의 7 또는 깨진 문자가 ± 등 기호의 판독 오류일 수 있습니다. 원문 이미지를 확인하기 전에는 자동 교정하지 않습니다.",
          values: [value],
          evidence: support,
        });
      }
    }

    const original = !/review|meta.analysis|perspective/i.test(
      string(data.publication?.study_type) +
        " " +
        string(data.publication?.paper_type),
    );
    const simple =
      original &&
      list(data.groups).length === 1 &&
      list(data.groups[0]?.experiments).length <= 1 &&
      list(data.toxicants).length === 1 &&
      !/yes/i.test(string(data.groups[0]?.combined_exposure));
    if (simple) {
      const toxicant = data.toxicants[0];
      const names = [toxicant.name, toxicant.subtype, toxicant.abbreviation]
        .filter(nonempty)
        .map(oneLine);
      const group = data.groups[0];
      const concentrations = list(group.concentrations).map(string);
      const expected = concentrations.flatMap(massUnits);
      const expectedDimensions = [
        ...new Set(expected.map((unit) => unit.dimension)),
      ];
      const doseValues = new Set(
        concentrations
          .flatMap((value) =>
            [...value.matchAll(/\d+(?:\.\d+)?/g)].map((match) =>
              Number(match[0]),
            ),
          )
          .filter((value) => value > 0),
      );
      if (expectedDimensions.length === 1) {
        const mismatches = [];
        for (const source of sources) {
          for (const unit of massUnits(source.text)) {
            if (
              unit.dimension === expectedDimensions[0] ||
              !doseValues.has(Number(unit.value))
            )
              continue;
            const context = excerpt(source, Math.max(0, unit.index - 190), 300);
            if (
              !mentions(context.text, names) ||
              !/\b(?:expos\w*|dietary|dose|concentrations?|levels?)\b/i.test(
                context.text,
              )
            )
              continue;
            mismatches.push({ ...context, unit: unit.unit });
          }
        }
        if (mismatches.length)
          add({
            kind: "unit_discrepancy",
            field: `group:${group.id || ""}.concentrations`,
            message:
              "원문 노출 문맥과 추출된 단일 실험군에서 같은 농도 숫자에 서로 다른 차원의 단위가 나타납니다. 저자 표기 차이·다른 노출 기준·추출 오류 가능성을 원문으로 검토해야 하며 단위를 자동 통일하지 않습니다.",
            values: [...concentrations, ...mismatches.map((item) => item.unit)],
            evidence: [
              ...mismatches.slice(0, 4),
              {
                page: null,
                text: concentrations.join("; "),
                source: "extracted_field",
                field: "concentrations",
              },
            ],
          });
      }

      const specimens = ["serum", "plasma"].map((term) => {
        const expression = new RegExp(`\\b${term}\\b`, "i");
        const found = sources.flatMap((source) => {
          const match = expression.exec(source.text);
          return match
            ? [excerpt(source, Math.max(0, match.index - 70), 250)]
            : [];
        });
        return { term, evidence: found.slice(0, 2) };
      });
      if (specimens.every((item) => item.evidence.length))
        add({
          kind: "specimen_label_discrepancy",
          field: "specimen",
          message:
            "단일 실험 설계의 근거에 serum과 plasma가 모두 나옵니다. 실제로 다른 시료인지 원문 용어 불일치인지 확인해야 하며 두 조직명을 합치지 않습니다.",
          values: specimens.map((item) => item.term),
          evidence: specimens.flatMap((item) => item.evidence),
        });

      const declaredMetals = [
        ...new Set(
          names.flatMap((name) =>
            [...name.matchAll(new RegExp(metals))].map((match) =>
              match[0].toLowerCase(),
            ),
          ),
        ),
      ];
      for (const source of sources) {
        for (const match of string(source.text).matchAll(
          /\bpremix\s+(?:was\s+)?(?:made\s+up\s+of|consisted\s+of|contained)\b/gi,
        )) {
          const context = excerpt(source, Math.max(0, match.index - 50), 300);
          const recipe = string(source.text)
            .slice(match.index, match.index + 160)
            .split(/\.(?:\s|$)/)[0];
          const unexpected = [
            ...recipe.matchAll(
              /\b\d+(?:\.\d+)?\s*(?:mg|g)\s+(?:of\s+)?([a-z]+)\b/gi,
            ),
          ]
            .map((item) => item[1].toLowerCase())
            .filter(
              (name) => metalNames.has(name) && !declaredMetals.includes(name),
            );
          if (
            declaredMetals.length &&
            unexpected.length &&
            mentions(context.text, declaredMetals)
          )
            add({
              kind: "reagent_discrepancy",
              field: "toxicant.recipe",
              message:
                "주요 독성물질 premix의 조제 문장에 별도의 금속명이 적혀 있습니다. 원문 오류인지 실제 성분인지 확인하기 전에는 해당 문장을 버리거나 물질명을 자동 교정하지 않습니다.",
              values: [...declaredMetals, ...unexpected],
              evidence: [context],
            });
        }
      }
    }

    // 배열 대신 단일 객체를 반환해도 내용을 버리지 않습니다. 형식 차이와 실제 검토 항목을 분리합니다.
    const rawReported = data.source_issues;
    const hasReported = Object.hasOwn(data, "source_issues");
    const reported = Array.isArray(rawReported)
      ? rawReported
      : rawReported && typeof rawReported === "object"
        ? [rawReported]
        : [];
    const malformed = reported.filter(
      (item) =>
        !item ||
        typeof item !== "object" ||
        !list(item.evidence).some((e) => e?.text),
    ).length;
    if ((hasReported && !Array.isArray(rawReported)) || malformed) {
      add({
        kind: "source_issue_format",
        field: "source_issues",
        origin: "response_validation",
        message:
          "모델의 원문 검토 기록 형식이 요청한 배열·근거 구조와 다릅니다. 읽을 수 있는 단일 객체는 표시하며 원래 source_issues 응답은 JSON에 그대로 보존합니다.",
        values: [
          `반환 형식: ${Array.isArray(rawReported) ? "array" : rawReported === null ? "null" : typeof rawReported}`,
          ...(malformed ? [`근거 구조가 불완전한 항목: ${malformed}개`] : []),
        ],
        evidence: [],
      });
    }
    // 모델이 발견한 다른 충돌도 별도 출처로 보존합니다. 규칙 기반 탐지와 전문가 판정을 섞지 않습니다.
    for (const item of reported.slice(0, 30)) {
      if (
        !item ||
        typeof item !== "object" ||
        !list(item.evidence).some((e) => e?.text)
      )
        continue;
      add({
        kind: oneLine(item.kind).slice(0, 80) || "model_source_issue",
        field: oneLine(item.field).slice(0, 150),
        message: oneLine(item.message).slice(0, 800),
        values: list(item.values)
          .slice(0, 10)
          .map((value) => string(value).slice(0, 300)),
        evidence: list(item.evidence)
          .slice(0, 6)
          .map((e) => ({
            page: e.page,
            text: e.text,
            source: "model_reported_evidence",
          })),
        origin: "model_reported",
      });
    }
    const uniqueIssues = [
      ...new Map(
        issues.map((issue) => [
          JSON.stringify([issue.kind, issue.field, issue.values]),
          issue,
        ]),
      ).values(),
    ];
    return {
      version,
      status: uniqueIssues.length
        ? "review_needed"
        : "no_flags_in_checked_scope",
      scope: list(pages).length
        ? "pdf_text_and_extracted_fields"
        : "stored_evidence_and_extracted_fields",
      checked_pages: [
        ...new Set(
          sources
            .filter((source) => source.source === "pdf_text")
            .map((source) => source.page),
        ),
      ],
      rules: [
        "organism_size_numeric_glyphs",
        "single_design_exposure_unit_dimensions",
        "single_design_serum_plasma_labels",
        "single_design_metal_premix_names",
        "model_reported_issues",
      ],
      limitations:
        "일부 패턴과 저장된 근거만 검사합니다. PDF 텍스트 검사는 식별된 참고문헌 경계에서 멈추며, 2단 조판으로 뒤섞인 본문 일부는 제외될 수 있습니다. 경고 없음은 추출 정확도 검증 완료가 아닙니다. 다중 실험·다중 물질·리뷰에는 단일 설계 충돌 규칙을 적용하지 않습니다.",
      issues: uniqueIssues,
      summary: {
        total: uniqueIssues.length,
        by_kind: Object.fromEntries(
          [...new Set(uniqueIssues.map((issue) => issue.kind))].map((kind) => [
            kind,
            uniqueIssues.filter((issue) => issue.kind === kind).length,
          ]),
        ),
      },
      source_excerpts: deduplicate(
        uniqueIssues
          .flatMap((issue) => issue.evidence)
          .filter((evidence) => evidence.source !== "extracted_field"),
      ),
    };
  }
  globalThis.FishSourceAudit = Object.freeze({
    version,
    promptGuidance,
    overviewGuidance,
    overviewImagePages,
    audit,
  });
})();
