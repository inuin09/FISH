/* 큰 표의 출력 한도를 줄이고 실패한 작업만 다시 처리하는 공통 도우미입니다. */
(() => {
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
      return output.rows;
    }
    const columns = output.columns;
    const allowed = new Set(allowedColumns);
    if (
      !Array.isArray(columns) ||
      !columns.length ||
      new Set(columns).size !== columns.length ||
      columns.some(
        (column) =>
          !allowed.has(column) ||
          ["__proto__", "prototype", "constructor"].includes(column),
      )
    )
      throw new Error("결과 열 이름이 누락되었거나 중복·미지원 열이 있습니다.");
    return output.rows.map((row) => {
      if (!Array.isArray(row) || row.length !== columns.length)
        throw new Error(
          "결과 행의 값 개수가 열 개수와 다릅니다. 부분 행은 저장하지 않습니다.",
        );
      return Object.fromEntries(
        columns.map((column, index) => [column, row[index]]),
      );
    });
  }

  function retryPlan(data, rows) {
    const sourceSections = data.results_sections?.length
      ? data.results_sections
      : [{ id: "all", title: "결과 전체", kind: "endpoint" }];
    const sections = sourceSections.filter((section) =>
      (data.meta?.failed_sections || []).includes(section.id),
    );
    const failedTasks = data.meta?.failed_tasks;
    const pending = tasks(sections).filter(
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
      tasks: pending,
      retainedRows: rows.filter(retain),
      retainedAnalyses: (data.analyses || []).filter(retain),
    };
  }

  function callsForRun(calls, run) {
    return calls.map((call) => ({
      ...call,
      prompt_version: call.prompt_version || run.prompt_version,
      context_mode: call.context_mode || run.context_mode,
      run_started_at: call.run_started_at || run.started_at,
    }));
  }

  // 재시도는 최초 그림/개요 메타데이터를 덮지 않고 별도 실행 이력으로 남깁니다.
  function retryMetadata(previous, run, failedSections, failedTasks) {
    return {
      ...previous,
      latest_prompt_version: run.prompt_version,
      status: failedSections.length ? "partial" : "complete",
      api_calls: [
        ...callsForRun(previous.api_calls || [], previous),
        ...callsForRun(run.api_calls || [], run),
      ],
      retry_history: [
        ...(previous.retry_history || []),
        { ...run, failed_tasks: [...failedTasks] },
      ],
      failed_sections: [...new Set(failedSections)],
      failed_tasks: [...new Set(failedTasks)],
    };
  }
  globalThis.FishExtraction = Object.freeze({
    tasks,
    resultRows,
    retryPlan,
    callsForRun,
    retryMetadata,
  });
})();
