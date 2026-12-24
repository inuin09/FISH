/* 큰 표의 출력 한도를 줄이고 실패한 작업만 다시 처리하는 공통 도우미입니다. */
(() => {
  const copy = (value) =>
    value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  const pageNumbers = (values, count = Infinity) =>
    [
      ...new Set(
        (Array.isArray(values) ? values : []).filter(
          (page) => Number.isInteger(page) && page >= 1 && page <= count,
        ),
      ),
    ].sort((a, b) => a - b);
  const labelKey = (value) =>
    typeof value === "string"
      ? value
          .trim()
          .toLowerCase()
          .replace(/^figure\b/, "fig")
          .replace(/[.\s]+/g, "")
      : "";
  function scopePages(task, overview, pageCount) {
    if (Object.hasOwn(task, "output_pages"))
      return pageNumbers(task.output_pages, pageCount);
    const cited = [];
    for (const key of ["figures", "tables"]) {
      const labels = new Set(
        (Array.isArray(task[key]) ? task[key] : [])
          .map(labelKey)
          .filter(Boolean),
      );
      for (const entry of Array.isArray(overview?.[key]) ? overview[key] : [])
        if (labels.has(labelKey(entry?.label)))
          cited.push(
            entry.page,
            ...(Array.isArray(entry.pages) ? entry.pages : []),
          );
    }
    return pageNumbers(
      [...(Array.isArray(task.pages) ? task.pages : []), ...cited],
      pageCount,
    );
  }

  function tasks(sections) {
    return sections.flatMap((section) => {
      const tables = [...new Set(section.tables || [])];
      if (section.kind !== "endpoint" || tables.length < 2)
        return [{ ...section, task_id: section.id }];
      return [
        {
          ...section,
          tables: [],
          part: "text",
          task_id: `${section.id}::text`,
        },
        ...tables.map((table) => ({
          ...section,
          figures: [],
          tables: [table],
          part: "table",
          target_table: table,
          task_id: `${section.id}::table:${table}`,
        })),
      ];
    });
  }

  /** 출력 한도 복구만을 위한 제한된 쪽 분할입니다. 원문 맥락은 자식에도 그대로 남깁니다. */
  function splitTask(task, overview, pageCount) {
    if (!task || !Number.isInteger(pageCount) || pageCount < 1) return [];
    const depth = task.recovery_depth ?? 0;
    const parent = task.task_id || task.id;
    if (
      typeof parent !== "string" ||
      !parent ||
      !Number.isInteger(depth) ||
      depth < 0 ||
      depth >= 2
    )
      return [];
    // 이미 분할한 범위를 원래 섹션 쪽으로 다시 넓히면 성공한 자식과 중복됩니다.
    const pages = scopePages(task, overview, pageCount);
    if (pages.length < 2) return [];
    const middle = Math.ceil(pages.length / 2);
    return [pages.slice(0, middle), pages.slice(middle)].map((outputPages) => ({
      ...copy(task),
      task_id: `${parent}::pages:${outputPages.join(",")}`,
      recovery_parent: parent,
      recovery_root: task.recovery_root || parent,
      recovery_depth: depth + 1,
      output_pages: outputPages,
    }));
  }

  // 같은 캡션·원문 근거를 행마다 반복하지 않고 응답에서 한 번만 받습니다.
  // 저장할 때에는 다시 각 행에 펼치므로 기존 JSON·Excel 형식은 유지됩니다.
  const SHARED_EVIDENCE_FIELDS = new Set([
    "source_text",
    "source_page",
    "source_line",
    "figure_table",
    "value_source",
    "evidence_sources",
    "missing_reason",
    "graph_uncertainty",
    "graph_details",
  ]);
  function expandEvidence(output, rows, allowedColumns) {
    if (
      !Object.hasOwn(output, "evidence") &&
      !rows.some((row) => Object.hasOwn(row, "evidence_id"))
    )
      return rows;
    if (!Array.isArray(output.evidence))
      throw new Error("공통 근거 evidence 배열이 없습니다.");
    const allowed = new Set(allowedColumns);
    const evidence = new Map();
    for (const entry of output.evidence) {
      if (
        !entry ||
        typeof entry !== "object" ||
        Array.isArray(entry) ||
        typeof entry.id !== "string" ||
        !/^[A-Za-z][\w-]{0,63}$/.test(entry.id) ||
        evidence.has(entry.id) ||
        Object.keys(entry).some(
          (key) =>
            key !== "id" &&
            (!SHARED_EVIDENCE_FIELDS.has(key) || !allowed.has(key)),
        )
      )
        throw new Error(
          "공통 근거 ID가 중복되었거나 근거 필드가 올바르지 않습니다.",
        );
      evidence.set(
        entry.id,
        Object.fromEntries(
          Object.entries(entry).filter(([key]) => key !== "id"),
        ),
      );
    }
    const clone = (value) => JSON.parse(JSON.stringify(value));
    return rows.map((row) => {
      const { evidence_id: id, ...own } = row;
      if (id === null || id === undefined || id === "") return own;
      if (typeof id !== "string" || !evidence.has(id))
        throw new Error("결과 행이 존재하지 않는 공통 근거 ID를 참조합니다.");
      // 명시한 행별 값(0·빈 문자열·null 포함)은 공통 근거로 덮어쓰지 않습니다.
      return { ...clone(evidence.get(id)), ...own };
    });
  }

  function resultRows(output, allowedColumns) {
    if (!output || !Array.isArray(output.rows))
      throw new Error("모델 응답에 rows 배열이 없습니다.");
    if (!Object.hasOwn(output, "columns")) {
      if (
        output.rows.some(
          (row) => !row || typeof row !== "object" || Array.isArray(row),
        )
      )
        throw new Error("결과 행 형식이 올바르지 않습니다.");
      return expandEvidence(output, output.rows, allowedColumns);
    }
    const columns = output.columns;
    const allowed = new Set(allowedColumns);
    if (
      !Array.isArray(columns) ||
      // 빈 결과는 열도 비어 있을 수 있습니다. 행이 하나라도 있으면 열 정의가 필요합니다.
      (!columns.length && output.rows.length > 0) ||
      new Set(columns).size !== columns.length ||
      columns.some(
        (column) =>
          (!allowed.has(column) && column !== "evidence_id") ||
          ["__proto__", "prototype", "constructor"].includes(column),
      )
    )
      throw new Error("결과 열 이름이 누락되었거나 중복·미지원 열이 있습니다.");
    const rows = output.rows.map((row) => {
      if (!Array.isArray(row) || row.length !== columns.length)
        throw new Error(
          "결과 행의 값 개수가 열 개수와 다릅니다. 부분 행은 저장하지 않습니다.",
        );
      return Object.fromEntries(
        columns.map((column, index) => [column, row[index]]),
      );
    });
    return expandEvidence(output, rows, allowedColumns);
  }

  function retryPlan(data, rows) {
    const review = data.review_structure === true;
    const pendingReviewReferences =
      review &&
      ((data.meta?.failed_sections || []).includes("references") ||
        (data.reviewed_studies || []).some(
          (study) => study.reference_status === "pending",
        ));
    const pendingReviewFindings =
      review && (data.meta?.failed_sections || []).includes("findings");
    const retryState = (pending) => ({
      pendingReviewReferences,
      pendingReviewFindings,
      canRetry:
        pending.length > 0 || pendingReviewReferences || pendingReviewFindings,
    });
    const sourceSections = review
      ? data.review_sections?.length
        ? data.review_sections
        : [{ id: "all", title: "본문 전체" }]
      : data.results_sections?.length
        ? data.results_sections
        : [{ id: "all", title: "결과 전체", kind: "endpoint" }];
    const sectionTasks = (sections) =>
      review
        ? sections.map((section) => ({ ...section, task_id: section.id }))
        : tasks(sections);
    const definitions = data.meta?.section_tasks;
    if (Array.isArray(definitions)) {
      const roots = new Map(
        sectionTasks(sourceSections).map((task) => [task.task_id, task]),
      );
      const ignored = new Set([
        "task_id",
        "output_pages",
        "recovery_parent",
        "recovery_root",
        "recovery_depth",
      ]);
      const canonical = (value) =>
        Array.isArray(value)
          ? value.map(canonical)
          : value && typeof value === "object"
            ? Object.fromEntries(
                Object.keys(value)
                  .sort()
                  .map((key) => [key, canonical(value[key])]),
              )
            : value;
      const context = (task) =>
        JSON.stringify(
          canonical(
            Object.fromEntries(
              Object.entries(task).filter(([key]) => !ignored.has(key)),
            ),
          ),
        );
      const seen = new Set();
      const valid = definitions.filter((task) => {
        if (
          !task ||
          typeof task !== "object" ||
          typeof task.task_id !== "string" ||
          seen.has(task.task_id)
        )
          return false;
        const root = roots.get(task.recovery_root || task.task_id);
        if (!root || context(root) !== context(task)) return false;
        if (task.task_id !== root.task_id) {
          const pages = pageNumbers(task.output_pages);
          const scope = new Set(
            scopePages(
              root,
              data,
              Number.isInteger(data.meta.pages) ? data.meta.pages : Infinity,
            ),
          );
          if (
            ![1, 2].includes(task.recovery_depth) ||
            !pages.length ||
            pages.some((page) => !scope.has(page)) ||
            JSON.stringify(pages) !== JSON.stringify(task.output_pages) ||
            typeof task.recovery_parent !== "string" ||
            !(
              task.recovery_parent === root.task_id ||
              task.recovery_parent.startsWith(root.task_id + "::pages:")
            ) ||
            task.task_id !== `${task.recovery_parent}::pages:${pages.join(",")}`
          )
            return false;
        }
        seen.add(task.task_id);
        return true;
      });
      const leaves = valid.filter(
        (task) =>
          !valid.some(
            (other) =>
              other !== task &&
              other.task_id.startsWith(task.task_id + "::pages:"),
          ),
      );
      const pending = leaves.filter((task) =>
        Array.isArray(data.meta.failed_tasks)
          ? data.meta.failed_tasks.includes(task.task_id)
          : (data.meta.failed_sections || []).includes(task.id),
      );
      const ids = new Set(pending.map((task) => task.task_id));
      // 출처 없는 옛 행은 어느 자식 범위인지 알 수 없으므로 추측해 삭제하지 않습니다.
      const retain = (row) =>
        !row.extraction_task || !ids.has(row.extraction_task);
      return {
        ...retryState(pending),
        tasks: copy(pending),
        retainedRows: rows.filter(retain),
        retainedAnalyses: (data.analyses || []).filter(retain),
        retainedStudies: (data.reviewed_studies || []).filter(retain),
      };
    }
    const sections = sourceSections.filter((section) =>
      (data.meta?.failed_sections || []).includes(section.id),
    );
    const failedTasks = data.meta?.failed_tasks;
    const pending = sectionTasks(sections).filter(
      (task) => !failedTasks?.length || failedTasks.includes(task.task_id),
    );
    const ids = new Set(pending.map((task) => task.task_id));
    const pendingSections = sections.filter((section) =>
      pending.some((task) => task.id === section.id),
    );
    const retain = (row) =>
      row.extraction_task
        ? !ids.has(row.extraction_task)
        : !pendingSections.some(
            (section) => row.section === `${section.id} ${section.title}`,
          );
    return {
      ...retryState(pending),
      tasks: pending,
      retainedRows: rows.filter(retain),
      retainedAnalyses: (data.analyses || []).filter(retain),
      retainedStudies: (data.reviewed_studies || []).filter(retain),
    };
  }

  function callsForRun(calls, run) {
    return calls.map((call) => ({
      ...copy(call),
      prompt_version: call.prompt_version || run.prompt_version,
      context_mode: call.context_mode || run.context_mode,
      run_started_at: call.run_started_at || run.started_at,
    }));
  }

  // 재시도는 최초 그림/개요 메타데이터를 덮지 않고 별도 실행 이력으로 남깁니다.
  function retryMetadata(previous, run, failedSections, failedTasks) {
    const previousTasks = Array.isArray(previous.section_tasks)
      ? previous.section_tasks
      : [];
    const runTasks = Array.isArray(run.section_tasks) ? run.section_tasks : [];
    const replacements = new Map(
      [...previousTasks, ...runTasks]
        .filter((task) => task && typeof task.task_id === "string")
        .map((task) => [task.task_id, copy(task)]),
    );
    const removed = new Set();
    for (const task of runTasks) {
      if (task.recovery_root && task.recovery_root !== task.task_id)
        removed.add(task.recovery_root);
      let parent = task.recovery_parent;
      while (typeof parent === "string" && parent && !removed.has(parent)) {
        removed.add(parent);
        parent = replacements.get(parent)?.recovery_parent;
      }
    }
    for (const event of Array.isArray(run.recovery_history)
      ? run.recovery_history
      : [])
      if (
        event?.task_id &&
        (event.children || []).some((child) =>
          runTasks.some(
            (task) =>
              task.task_id === child ||
              task.task_id?.startsWith(child + "::pages:"),
          ),
        )
      )
        removed.add(event.task_id);
    const hasDefinitions =
      Array.isArray(previous.section_tasks) || Array.isArray(run.section_tasks);
    const hasRecovery =
      Array.isArray(previous.recovery_history) ||
      Array.isArray(run.recovery_history);
    return {
      ...copy(previous),
      latest_prompt_version: run.prompt_version,
      status: failedSections.length ? "partial" : "complete",
      api_calls: [
        ...callsForRun(previous.api_calls || [], previous),
        ...callsForRun(run.api_calls || [], run),
      ],
      retry_history: [
        ...copy(previous.retry_history || []),
        { ...copy(run), failed_tasks: [...failedTasks] },
      ],
      ...(hasDefinitions
        ? {
            section_tasks: [...replacements.values()].filter(
              (task) => !removed.has(task.task_id),
            ),
          }
        : {}),
      ...(hasRecovery
        ? {
            recovery_history: [
              ...copy(previous.recovery_history || []),
              ...copy(run.recovery_history || []),
            ],
          }
        : {}),
      failed_sections: [...new Set(failedSections)],
      failed_tasks: [...new Set(failedTasks)],
    };
  }
  globalThis.FishExtraction = Object.freeze({
    tasks,
    splitTask,
    resultRows,
    retryPlan,
    callsForRun,
    retryMetadata,
  });
})();
