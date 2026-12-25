import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { referenceLookup } from "../server/providers-reference.mjs";

const [
  appSource,
  statisticsSource,
  figuresSource,
  extractionSource,
  conditionsSource,
  sourceAuditSource,
  reviewLinksSource,
] = await Promise.all(
  [
    "app.js",
    "statistics.js",
    "figures.js",
    "extraction.js",
    "conditions.js",
    "source-audit.js",
    "review-links.js",
  ].map((file) => readFile(new URL(`../${file}`, import.meta.url), "utf8")),
);

function harness(workspace) {
  // 초기 화면 이벤트/네트워크만 제외하고 실제 카드·내보내기 함수를 실행합니다.
  const downloads = [];
  const marker = "  /* ---------- 이벤트 ---------- */";
  assert.ok(
    appSource.includes(marker),
    "app initialization boundary must exist",
  );
  const context = vm.createContext({
    structuredClone,
    URL,
    Blob,
    addEventListener() {},
    FishRuntime: {
      load: () => structuredClone(workspace),
      download: async (name, data) => downloads.push({ name, data }),
    },
    document: {
      createElement() {
        return {
          innerHTML: "",
          get value() {
            return this.innerHTML
              .replace(/&amp;/g, "&")
              .replace(/&lt;/g, "<")
              .replace(/&gt;/g, ">")
              .replace(/&quot;/g, '"');
          },
        };
      },
      getElementById() {
        return { value: "", checked: false };
      },
    },
  });
  vm.runInContext("globalThis.window = globalThis;", context);
  vm.runInContext(statisticsSource, context);
  vm.runInContext(figuresSource, context);
  vm.runInContext(extractionSource, context);
  vm.runInContext(conditionsSource, context);
  vm.runInContext(sourceAuditSource, context);
  vm.runInContext(reviewLinksSource, context);
  vm.runInContext(
    appSource.slice(0, appSource.indexOf(marker)) +
      "\n globalThis.__app = {S,hydrate,tables,exportCsv,spCols,casInfo,captureDomesticReference,photoFig,vendorCard,speciesCard,prodTable,kosisTable,ghsCard,koshaCard,tabTox,tabExp,tabSrc,externalLookupCard,periodRows,reviewStudyCell,reviewLinkCard,graphStageNote,statisticCell,figLabels};\n}",
    context,
  );
  const app = context.__app;
  app.hydrate(structuredClone(workspace));
  app.S.storageReady = true;
  app.downloads = downloads;
  return app;
}

function allRows(app) {
  return app.S.papers.map((p) => ({
    p,
    d: app.S.data[p.id] || {},
    rows: app.S.rows[p.id] || [],
  }));
}

function assertAligned(tables) {
  for (const [name, rows] of Object.entries(tables)) {
    assert.ok(rows.length > 0, `${name} header exists`);
    for (let i = 1; i < rows.length; i++)
      assert.equal(
        rows[i].length,
        rows[0].length,
        `${name} row ${i} must match ${rows[0].length} columns`,
      );
  }
}

function cell(table, column) {
  const index = table[0].indexOf(column);
  assert.ok(index >= 0, `column ${column} exists`);
  return table[1][index];
}

function minimalWorkspace() {
  const p = { id: "test-paper", title: "Test publication" };
  const d = {
    publication: { title: p.title, study_type: "original" },
    toxicants: [
      {
        id: "T1",
        name: "Test toxicant",
        cas: "96180-79-9",
        cas_source: "paper",
        supplier: "Paper supplier",
      },
    ],
    organisms: [{ id: "O1", scientific_name: "Oreochromis niloticus" }],
    groups: [],
    meta: {},
    external_lookups: [],
  };
  return {
    papers: { [p.id]: p },
    data: { [p.id]: d },
    rows: {
      [p.id]: [
        {
          toxicant_id: "T1",
          organism_id: "O1",
          endpoint: "Example",
          mean: "2.6",
          value_unit: "fold",
          response: "Decrease",
          value_source: "text",
        },
      ],
    },
    enrich: {},
    casmap: {},
    kosha: {},
    species: {},
  };
}

test("Results serialize combined toxicant IDs identically for Excel cells and CSV without changing raw rows", async () => {
  const workspace = minimalWorkspace();
  const template = workspace.rows["test-paper"][0];
  workspace.rows["test-paper"] = [["T1", "T2"], "T1", null, []].map((id) => ({
    ...template,
    toxicant_id: id,
  }));
  const before = JSON.stringify(workspace);
  const app = harness(workspace);
  const table = app.tables(allRows(app)).Results;
  const column = table[0].indexOf("toxicant_id");
  const expected = ["T1; T2", "T1", "", ""];
  assert.deepEqual(
    Array.from(table.slice(1), (row) => row[column]),
    expected,
  );
  assert.equal(table[0].length, 64);
  assert.ok(table.every((row) => row.length === 64));
  await app.exportCsv();
  const csv = app.downloads.find((file) => file.name.endsWith(".csv"));
  assert.ok(csv);
  const rows = csv.data
    .replace(/^\uFEFF/, "")
    .split("\r\n")
    .map((line) =>
      Array.from(line.matchAll(/(?:^|,)"((?:[^"]|"")*)"/g), (match) =>
        match[1].replace(/""/g, '"'),
      ),
    );
  assert.ok(rows.every((row) => row.length === 64));
  assert.deepEqual(
    rows.slice(1).map((row) => row[column]),
    expected,
  );
  assert.equal(JSON.stringify(workspace), before);
  assert.deepEqual(Array.from(app.S.rows["test-paper"][0].toxicant_id), [
    "T1",
    "T2",
  ]);
});

test("graph export preserves observation evidence and excludes explicitly hidden endpoints", () => {
  const workspace = minimalWorkspace();
  workspace.data["test-paper"].figimgs = [
    {
      label: "Fig. 1",
      page: 2,
      keep: true,
      structure: {
        panels: [
          {
            id: "A",
            plot_type: "bar",
            statistic_type: "mean",
            statistic_evidence: "Bars show means.",
            error_bar_type: "sd",
            error_bar_axis: "y",
            error_bar_evidence: "Error bars show standard deviations.",
            x_axis: { label: "Treatment", scale: "categorical" },
            y_axis: { label: "Response", scale: "linear" },
            series: [
              {
                label: "Group",
                points: [
                  {
                    x: "Control",
                    mean: 4,
                    sd: 1,
                    error_bar_low: 3,
                    error_bar_high: 5,
                    observations: {
                      mean: {
                        status: "visible",
                        evidence: "Top of the bar is visible.",
                      },
                      error_bar_low: {
                        status: "hidden",
                        evidence: "Lower cap is obscured by the bar.",
                      },
                      error_bar_high: {
                        status: "visible",
                        evidence: "Upper cap is visible.",
                      },
                    },
                  },
                ],
              },
            ],
          },
        ],
      },
    },
  ];
  const app = harness(workspace),
    before = JSON.stringify(app.S.data);
  const tables = app.tables(allRows(app)),
    graph = tables["Graph readings"];
  assertAligned(tables);
  assert.equal(graph[0].length, 45);
  assert.equal(cell(graph, "error_bar_axis"), "y");
  assert.equal(cell(graph, "error_bar_low"), "");
  assert.equal(cell(graph, "error_bar_high"), 5);
  assert.equal(
    JSON.parse(cell(graph, "observations")).error_bar_low.status,
    "hidden",
  );
  assert.equal(JSON.parse(cell(graph, "excluded_values")).error_bar_low, 3);
  assert.equal(tables.Results[0].length, 64);
  assert.equal(JSON.stringify(app.S.data), before);
});

test("chemical form identity takes priority over a legacy common-name mapping", () => {
  const workspace = minimalWorkspace();
  const paper = workspace.data["test-paper"];
  const nitrate = {
    id: "T1",
    name: "lead",
    subtype: "Lead (II) nitrate",
    cas: "NR",
    cas_source: "unreported",
  };
  const metal = {
    id: "T2",
    name: "lead",
    subtype: "elemental lead",
    cas: "NR",
    cas_source: "unreported",
  };
  paper.toxicants = [nitrate, metal];
  paper.external_snapshot = {
    casmap: {
      lead: { status: "confirmed", cas: "7439-92-1" },
      'identity:["lead","lead (ii) nitrate"]': {
        status: "confirmed",
        cas: "10099-74-8",
        identity_query: "Lead (II) nitrate",
        identity_basis: "reported_subtype",
      },
      'identity:["lead","elemental lead"]': {
        status: "confirmed",
        cas: "7439-92-1",
      },
    },
  };
  const app = harness(workspace);
  const d = app.S.data["test-paper"];
  assert.equal(app.casInfo(nitrate, d).cas, "10099-74-8");
  assert.equal(app.casInfo(metal, d).cas, "7439-92-1");
  assert.equal(
    app.casInfo({ ...nitrate, cas: "7439-92-1", cas_source: "paper" }, d).cas,
    "7439-92-1",
  );
  const exported = app.tables(allRows(app)).Toxicant;
  assertAligned(app.tables(allRows(app)));
  assert.ok(exported[1].includes("10099-74-8"));
  assert.match(app.tabTox(d), /조회한 화학형태: Lead \(II\) nitrate/);
});

test("CAS candidates remain visible and exportable without becoming a confirmed identifier", () => {
  const workspace = minimalWorkspace();
  const paper = workspace.data["test-paper"];
  paper.toxicants = [
    {
      id: "T1",
      name: "Example substance",
      cas: "NR",
      cas_source: "unreported",
    },
  ];
  paper.external_snapshot = {
    casmap: {
      "example substance": {
        status: "check",
        match_status: "ambiguous",
        reason_code: "multiple_cas",
        cas: "50-00-0",
        candidates: ["50-00-0", "64-17-5"],
        candidate_count: 2,
        source: "PubChem exact synonym",
        fetched: "2026-12-24",
        source_url:
          "https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/cid/1/synonyms/JSON",
        candidate_details: [
          {
            cas: "50-00-0",
            cid: 1,
            name: "<Example>",
            formula: "X",
            exact_name_match: true,
          },
          {
            cas: "64-17-5",
            cid: 1,
            name: "<Example>",
            formula: "X",
            exact_name_match: true,
          },
        ],
      },
    },
  };
  const app = harness(workspace),
    d = app.S.data["test-paper"];
  const before = JSON.stringify(d);
  assert.equal(app.casInfo(d.toxicants[0], d).cas, "");
  const html = app.tabTox(d);
  assert.match(html, /CAS 후보 2개 · 미확정/);
  assert.match(html, /50-00-0/);
  assert.match(html, /64-17-5/);
  assert.match(html, /PubChem CID/);
  assert.match(html, /&lt;Example&gt;/);
  assert.doesNotMatch(html, /출처끼리 CAS가 달라|<Example>/);
  const tables = app.tables(allRows(app));
  assertAligned(tables);
  assert.equal(cell(tables.Toxicant, "cas"), "");
  assert.equal(cell(tables.Toxicant, "cas_candidates"), "50-00-0; 64-17-5");
  assert.match(
    cell(tables.Toxicant, "cas_candidate_details"),
    /CAS 50-00-0 · CID 1/,
  );
  assert.match(
    cell(tables.Toxicant, "cas_candidate_details"),
    /CAS 64-17-5 · CID 1/,
  );
  assert.equal(JSON.stringify(d), before);
});

test("CAS no-match and API errors have different display and export states", () => {
  for (const [status, expected] of [
    ["notfound", "CAS 후보 없음"],
    ["error", "CAS 조회 오류"],
  ]) {
    const workspace = minimalWorkspace(),
      paper = workspace.data["test-paper"];
    paper.toxicants = [
      { id: "T1", name: "Test toxicant", cas: "NR", cas_source: "unreported" },
    ];
    paper.external_snapshot = {
      casmap: {
        "test toxicant": {
          status,
          match_status: status,
          candidates: [],
          reason:
            status === "error"
              ? "응답을 확인하지 못했습니다."
              : "CAS 동의어가 없습니다.",
          ...(status === "error" ? { http_status: 503 } : {}),
        },
      },
    };
    const app = harness(workspace),
      d = app.S.data["test-paper"];
    const html = app.tabTox(d);
    assert.ok(html.includes(expected));
    assert.equal(html.includes("HTTP 503"), status === "error");
    assert.equal(html.includes("CAS 조회 오류"), status === "error");
    const toxicant = app.tables(allRows(app)).Toxicant;
    assert.equal(cell(toxicant, "cas_match_status"), status);
    assert.equal(cell(toxicant, "cas_candidates"), "");
    assert.ok(cell(toxicant, "cas_check").includes(expected));
  }
});

test("unconfirmed model CAS never joins another chemical's cached data", () => {
  for (const status of ["error", "notfound", "check", null]) {
    const workspace = minimalWorkspace(),
      paper = workspace.data["test-paper"];
    paper.toxicants = [
      {
        id: "T1",
        name: "Unconfirmed substance",
        cas: "50-00-0",
        cas_source: "model",
      },
    ];
    paper.external_snapshot = {
      casmap: status
        ? { "unconfirmed substance": { status, cas: "50-00-0" } }
        : {},
      enrich: {
        "50-00-0": {
          status: "ok",
          formula: "UNRELATED_COMPOUND_SENTINEL",
          cid: 1,
        },
      },
    };
    const app = harness(workspace),
      d = app.S.data["test-paper"];
    const before = JSON.stringify(d);
    const info = app.casInfo(d.toxicants[0], d);
    assert.equal(info.cas, "");
    assert.equal(info.model_cas, "50-00-0");
    const html = app.tabTox(d);
    assert.match(html, /모델 제안 번호: 50-00-0/);
    assert.doesNotMatch(html, /UNRELATED_COMPOUND_SENTINEL/);
    const exported = app.tables(allRows(app));
    assertAligned(exported);
    assert.equal(cell(exported.Toxicant, "cas"), "");
    assert.equal(cell(exported.Toxicant, "cas_model_proposal"), "50-00-0");
    assert.equal(cell(exported.Toxicant, "db_formula"), undefined);
    assert.equal(JSON.stringify(d), before);
  }
});

test("legacy CAS and CID candidates are preserved and truncated searches are disclosed", () => {
  for (const [candidates, expected, casList] of [
    [["50-00-0", "64-17-5"], "CAS 후보 2개", "50-00-0; 64-17-5"],
    [[101, 102], "물질 후보 2개", ""],
  ]) {
    const workspace = minimalWorkspace(),
      paper = workspace.data["test-paper"];
    paper.toxicants = [
      { id: "T1", name: "Test toxicant", cas: "NR", cas_source: "unreported" },
    ];
    paper.external_snapshot = {
      casmap: {
        "test toxicant": {
          status: "check",
          match_status: "ambiguous",
          candidates,
          reason: "유일한 유효 CAS를 확인하지 못했습니다.",
          candidates_truncated: true,
        },
      },
    };
    const app = harness(workspace),
      d = app.S.data["test-paper"];
    const html = app.tabTox(d);
    assert.ok(html.includes(expected));
    assert.match(html, /조회 한도로 후보 일부만 확인/);
    assert.doesNotMatch(html, /유일한 유효 CAS를 확인하지 못/);
    const toxicant = app.tables(allRows(app)).Toxicant;
    assert.equal(cell(toxicant, "cas_candidates"), casList);
    for (const candidate of candidates)
      assert.ok(
        cell(toxicant, "cas_candidate_details").includes(String(candidate)),
      );
  }
});

test("source audit preserves scope and evidence in the UI and Excel without changing values", () => {
  const workspace = minimalWorkspace(),
    paper = workspace.data["test-paper"];
  paper.organisms[0].body_weight = "18.2 7 1.3 g";
  paper.source_audit = {
    version: "2026-12-24.1",
    scope: "pdf_text_and_extracted_fields",
    status: "needs_review",
    checked_pages: [2],
    limitations: "개발용 대조",
    summary: { total: 1 },
    issues: [
      {
        id: "ocr-size",
        kind: "ocr_ambiguity",
        field: "organisms[0].body_weight",
        message: "± 기호 확인",
        status: "needs_review",
        origin: "rule",
        values: ["18.2 7 1.3 g"],
        evidence: [
          { page: 2, text: "Weight <as printed>", source: "pdf_text" },
        ],
      },
    ],
  };
  const app = harness(workspace),
    d = app.S.data["test-paper"],
    before = JSON.stringify(d);
  const html = app.tabSrc(d, []);
  assert.match(html, /원문 대조 · 확인할 항목 1개/);
  assert.match(html, /PDF 텍스트와 추출값을 함께 검사/);
  assert.match(html, /Weight &lt;as printed&gt;/);
  const tables = app.tables(allRows(app));
  assertAligned(tables);
  assert.equal(
    cell(tables["Source audit"], "scope"),
    "pdf_text_and_extracted_fields",
  );
  assert.equal(cell(tables["Source audit"], "values"), "18.2 7 1.3 g");
  assert.match(
    cell(tables["Source audit"], "evidence_json"),
    /Weight <as printed>/,
  );
  assert.equal(tables.Results[0].length, 64);
  assert.equal(JSON.stringify(d), before);
});

test("water quality uses explicit table units in display and Excel while preserving the original", () => {
  const workspace = minimalWorkspace();
  const paper = workspace.data["test-paper"];
  paper.organisms[0].id = "O1";
  paper.groups = [
    {
      id: "G1",
      organism_id: "O1",
      water_temperature: "18 7 1 °C",
      ph: "7.5 7 0.2",
      dissolved_oxygen: "6 7 0.1 mg/L",
      other_conditions: [{ name: "Ammonia", value: "2 7 0.1 mg/L" }],
      experiments: [{ id: "E1" }],
    },
  ];
  paper.tabledata = [
    {
      label: "Table 1",
      page: 2,
      caption: "Water quality and experimental conditions.",
      columns: ["Item", "Value"],
      rows: [
        ["Temperature (°C)", "18 ± 1"],
        ["pH", "7.5 ± 0.2"],
        ["Dissolved oxygen (mg/L)", "6 ± 0.1"],
        ["Ammonia (μg/L)", "2 ± 0.1"],
      ],
    },
  ];
  const app = harness(workspace);
  app.S.grp = "G1";
  const before = JSON.stringify(app.S.data);
  const html = app.tabExp(app.S.data["test-paper"]);
  const result = app.tables(allRows(app));
  assertAligned(result);
  assert.match(cell(result.Exposure, "other_conditions"), /2 ± 0.1 μg\/L/);
  assert.match(html, /2 ± 0.1 μg\/L/);
  assert.match(html, /최초 추출/);
  assert.match(html, /사람 검증 전/);
  const audit = result["Condition audit"];
  const status = audit[0].indexOf("status");
  assert.equal(
    audit.slice(1).filter((row) => row[status] === "table_preferred").length,
    4,
  );
  assert.ok(
    audit
      .slice(1)
      .some(
        (row) => row[audit[0].indexOf("difference_type")] === "unit_conflict",
      ),
  );
  assert.equal(JSON.stringify(app.S.data), before);
});

test("legacy vendor objects and new vendor arrays render and export without column drift", () => {
  const cases = [
    {
      vendors: {
        list: [{ name: "Legacy vendor", n: 3, mylist: "matched" }],
        sellers: 1,
        fetched: "2026-12-24",
      },
      expected: "Legacy vendor (3)",
    },
    {
      vendors: [
        {
          name: "New <vendor>",
          product_id: "P-123",
          url: "https://example.org/product",
        },
      ],
      vendors_total_count: 1,
      fetched: "2026-12-24",
      expected: "New <vendor> (P-123)",
    },
    {
      vendors: [],
      vendors_total_count: 0,
      vendors_note: "No registered vendors",
      expected: "전체 0곳",
    },
  ];
  for (const entry of cases) {
    const workspace = minimalWorkspace();
    workspace.enrich["96180-79-9"] = { status: "ok", ...entry };
    const app = harness(workspace);
    const result = app.tables(allRows(app));
    assertAligned(result);
    assert.ok(
      cell(result.Toxicant, "vendors_pubchem").includes(entry.expected),
    );
    const html = app.vendorCard(
      workspace.data["test-paper"].toxicants[0],
      "96180-79-9",
      workspace.enrich["96180-79-9"],
    );
    assert.equal(typeof html, "string");
    if (entry.expected.startsWith("New")) {
      assert.match(html, /New &lt;vendor&gt;/);
      assert.doesNotMatch(html, /<vendor>/);
    }
  }
});

test("new reference shape renders and exports actual numeric values, zero and missing ranges", async () => {
  const workspace = minimalWorkspace();
  const reference = await referenceLookup("Oreochromis niloticus");
  workspace.species["oreochromis niloticus"] = {
    scientific_name_reported: "Oreochromis niloticus",
    accepted_scientific_name: "Oreochromis niloticus",
    sources: [],
    ...reference.data,
  };
  const app = harness(workspace);
  assert.ok(
    app
      .speciesCard("Oreochromis niloticus")
      .includes(reference.data.fishbase.version),
  );
  assert.ok(
    app
      .prodTable(reference.data.fao)
      .includes(String(reference.data.fao.capture.year)),
  );
  // 최신판의 정당한 수치 수정을 허용하되, 0 경계값 보존은 명시한 입력으로 검증합니다.
  app.S.species["oreochromis niloticus"].fishbase.depth_range = [0, 20];
  let result = app.tables(allRows(app));
  assertAligned(result);
  assert.equal(cell(result.Organism, "ext_fishbase_speccode"), 2);
  assert.equal(cell(result.Organism, "ext_fao_asfis"), "TLN");
  assert.equal(
    cell(result.Organism, "ext_fao_capture_t"),
    `${reference.data.fao.capture.year}: ${reference.data.fao.capture.world}`,
  );
  assert.equal(cell(result.Organism, "ext_depth_range_m"), "0~20");
  const fb = app.S.species["oreochromis niloticus"].fishbase;
  delete fb.temp_min;
  fb.temp_max = 2.3;
  result = app.tables(allRows(app));
  assertAligned(result);
  assert.ok(
    String(cell(result.Organism, "ext_temp_range_c")).includes("2.3"),
    "upper-only temperature must survive Excel export",
  );
  fb.temp_min = 20;
  delete fb.temp_max;
  result = app.tables(allRows(app));
  assert.ok(String(cell(result.Organism, "ext_temp_range_c")).includes("20"));
  assert.doesNotMatch(
    String(cell(result.Organism, "ext_temp_range_c")),
    /undefined|null/,
  );
  assert.match(app.speciesCard("Oreochromis niloticus"), /20/);
});

test("wide source tables extend their Excel headers and pad shorter rows without losing values", () => {
  const workspace = minimalWorkspace();
  workspace.data["test-paper"].tabledata = [
    {
      label: "Table 1",
      caption: "Wide table",
      page: 1,
      columns: Array.from({ length: 23 }, (_, index) => `Column ${index + 1}`),
      rows: [Array.from({ length: 23 }, (_, index) => index), ["short"]],
      notes: "Table note",
    },
  ];
  const app = harness(workspace);
  const result = app.tables(allRows(app));
  assertAligned(result);
  assert.equal(result.Tables[0].length, 28);
  assert.equal(result.Tables[0].at(-1), "c23");
  assert.equal(result.Tables[2].at(-1), 22);
  assert.equal(result.Tables[3][5], "short");
  assert.ok(result.Tables[3].slice(6).every((value) => value === ""));
});

test("paper 88 legacy workspace and new live external response render and export without mutating paper data", async (t) => {
  let original, live;
  try {
    original = JSON.parse(
      await readFile(
        new URL(
          "../local-data/smoke-20261224-011647/toxicity_all_20261224.json",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    live = JSON.parse(
      await readFile(
        "/private/tmp/fish-external-live-verification.json",
        "utf8",
      ),
    );
  } catch (error) {
    if (error.code === "ENOENT")
      return t.skip("Private regression inputs intentionally remain local");
    throw error;
  }
  const before = JSON.stringify(original);
  const oldApp = harness(original.workspace);
  assertAligned(oldApp.tables(allRows(oldApp)));
  const updated = structuredClone(original.workspace);
  for (const field of ["enrich", "casmap", "kosha", "species"])
    Object.assign(updated[field], live[field] || {});
  const reference = await referenceLookup("Oreochromis niloticus");
  Object.assign(updated.species["oreochromis niloticus"], reference.data);
  const id = Object.keys(updated.papers)[0];
  updated.data[id].external_lookups = [
    ...(live.lookups || []),
    ...reference.lookups,
  ];
  // 실제 외부 재조회처럼 논문별 조회본도 함께 갱신합니다. 공용 캐시 갱신만으로 원 논문을 바꾸지 않습니다.
  updated.data[id].external_snapshot = structuredClone(live);
  updated.data[id].external_snapshot.species ||= {};
  Object.assign(
    (updated.data[id].external_snapshot.species["oreochromis niloticus"] ||=
      {}),
    reference.data,
  );
  const app = harness(updated);
  const result = app.tables(allRows(app));
  assertAligned(result);
  assert.equal(result.Results.length - 1, 35);
  assert.equal(cell(result.Organism, "ext_fishbase_speccode"), 2);
  assert.equal(cell(result.Organism, "ext_fao_asfis"), "TLN");
  const d = updated.data[id],
    toxicant = d.toxicants[0];
  for (const html of [
    app.vendorCard(toxicant, "96180-79-9", updated.enrich["96180-79-9"]),
    app.speciesCard("Oreochromis niloticus"),
    app.tabTox(d),
    app.tabExp(d),
    app.tabSrc(d, updated.rows[id]),
  ])
    assert.equal(typeof html, "string");
  assert.equal(
    JSON.stringify(original),
    before,
    "original legacy export remains unchanged",
  );
});

test("KOSIS group statistics retain scope, zeros, missing values and fallback provenance", () => {
  const workspace = minimalWorkspace();
  const kosis = {
    scope: "statistical_variety_group",
    group_label: "틸라피아(민물돔)",
    group_note: "품종군 통계이며 개별 종 전체 생산량이 아님",
    note: "총계와 어법은 합산하지 않음",
    source_mode: "official_csv_snapshot",
    snapshot_year: "2025",
    snapshot_generated: "2026-11-30",
    snapshot_downloaded: "2026-12-24",
    source_url:
      "https://kosis.kr/statisticsList/mass/mass_list.jsp?tbl_id=DT_1EW0004",
    status: "ok",
    live_status: "error",
    live_reason: "API unavailable",
    table_url:
      "https://kosis.kr/statHtml/statHtml.do?orgId=101&tblId=DT_1EW0004",
    observations: [
      {
        TBL_ID: "DT_1EW0004",
        PRD_DE: "2025",
        C1_NM: "내수면어업",
        C2_NM: "틸라피아",
        DT: "0",
        numeric_tonnes: 0,
        UNIT_NM: "톤",
      },
      {
        TBL_ID: "DT_1EW0004",
        PRD_DE: "2024",
        C1_NM: "내수면어업",
        C2_NM: "틸라피아",
        DT: "-",
        numeric_tonnes: null,
        UNIT_NM: "톤",
      },
    ],
  };
  workspace.species["oreochromis niloticus"] = { kosis };
  const app = harness(workspace);
  const tables = app.tables(allRows(app));
  assertAligned(tables);
  assert.equal(cell(tables.Organism, "ext_kosis_korea_t"), "");
  assert.equal(
    cell(tables["KOSIS groups"], "scope"),
    "statistical_variety_group",
  );
  assert.equal(cell(tables["KOSIS groups"], "tonnes"), 0);
  assert.equal(
    tables["KOSIS groups"][2][tables["KOSIS groups"][0].indexOf("tonnes")],
    "",
  );
  const html = app.kosisTable(kosis);
  assert.match(html, /개별 종 생산량과 구분/);
  assert.match(html, /공식 CSV 예비자료/);
  assert.match(html, /2025년/);
  assert.match(html, /API unavailable/);
  assert.match(html, /생성일 2026-11-30/);
  assert.match(html, /다운로드일 2026-12-24/);
  assert.equal(
    cell(tables["KOSIS groups"], "snapshot_generated"),
    "2026-11-30",
  );
  assert.equal(
    cell(tables["KOSIS groups"], "snapshot_downloaded"),
    "2026-12-24",
  );
  assert.equal(cell(tables["KOSIS groups"], "source_url"), kosis.source_url);
});

test("EU law conditions and candidate-list gaps remain separate from GHS and export intact", async () => {
  const { echaLookup } = await import("../server/providers-echa.mjs");
  const eu = await echaLookup("7439-92-1");
  const workspace = minimalWorkspace();
  const paper = workspace.data["test-paper"];
  paper.toxicants[0].cas = "7439-92-1";
  paper.toxicants[0].name = "Lead";
  workspace.enrich["7439-92-1"] = { status: "ok", cid: 5352425, ...eu.data };
  const before = structuredClone(workspace);
  const app = harness(workspace);
  const tables = app.tables(allRows(app));
  assertAligned(tables);
  const exported = tables["EU regulations"];
  assert.ok(exported.length > 3);
  assert.match(exported.map((r) => r[8]).join("\n"), /0,05|0\.05/);
  assert.ok(exported.some((r) => r[5] === "manual_check_required"));
  assert.ok(exported.slice(1).every((r) => r[10] === true));
  const html = app.tabTox(paper);
  assert.match(html, /통합본 기준/);
  assert.match(html, /REACH 제한 조건/);
  assert.match(html, /SVHC 후보목록/);
  assert.doesNotMatch(html, /현재 ECHA 규제 API는 연결되어 있지 않습니다/);
  assert.deepEqual(workspace, before);
});

function snapshotFixture(value) {
  const cas = "96180-79-9";
  const species = "oreochromis niloticus";
  return {
    casmap: {
      "test toxicant": {
        status: "confirmed",
        cas,
        basis: `mapping-${value}`,
        fetched: "2026-12-24",
      },
    },
    enrich: {
      [cas]: {
        status: "ok",
        cid: value,
        formula: `formula-${value}`,
        fetched: "2026-12-24",
        vendors: [{ name: `vendor-${value}`, product_id: `product-${value}` }],
        keco: {
          status: "ok",
          fetched: "2026-12-24",
          records: [{ name_kor: `KECO-${value}`, classifications: [] }],
        },
        eu_regulatory: {
          lists: {
            clp_annex_vi: {
              provider: "CLP",
              status: "ok",
              consolidation_date: "2026-12-01",
              source_url: "https://eur-lex.europa.eu/",
              records: [
                {
                  id: `entry-${value}`,
                  full_entry_text: `conditions-${value}`,
                  source_url: "https://eur-lex.europa.eu/",
                },
              ],
            },
          },
        },
      },
    },
    kosha: {
      [cas]: {
        status: "ok",
        chem_id: `MSDS-${value}`,
        name_kor: `name-${value}`,
        fetched: "2026-12-24",
      },
    },
    species: {
      [species]: {
        scientific_name_reported: "Oreochromis niloticus",
        accepted_scientific_name: "Oreochromis niloticus",
        sources: [`source-${value}`],
        fishbase: {
          db: "FishBase",
          spec_code: value,
          version: `version-${value}`,
        },
        fao: {
          asfis_code: "TLN",
          capture: {
            year: 2025,
            world: value,
            korea: value,
            top: [],
            series: [],
          },
        },
        photo: {
          url: `https://example.org/photo-${value}.jpg`,
          author: `author-${value}`,
          page: `https://example.org/record-${value}`,
          license: "CC BY 4.0",
          source: "GBIF",
        },
        kosis: {
          scope: "statistical_variety_group",
          status: "ok",
          source_mode: "live_api",
          live_status: "ok",
          group_label: "틸라피아",
          group_note: "품종군 통계",
          table_url: "https://kosis.kr/statHtml/statHtml.do?tblId=DT_1EW0004",
          observations: [
            {
              TBL_ID: "DT_1EW0004",
              PRD_DE: "2025",
              C1_NM: "내수면어업",
              C2_NM: "틸라피아",
              DT: String(value),
              numeric_tonnes: value,
              UNIT_NM: "톤",
            },
          ],
        },
      },
    },
  };
}

test("per-paper snapshots keep identical taxa and chemicals independent from later global refreshes", () => {
  const workspace = minimalWorkspace();
  const original = structuredClone(workspace.data["test-paper"]);
  original.toxicants[0].cas = "NR";
  original.toxicants[0].cas_source = "unreported";
  original.groups = [{ id: "G1", organism_id: "O1", toxicant_ids: ["T1"] }];
  workspace.papers = {};
  workspace.data = {};
  workspace.rows = {};
  for (const [id, value] of [
    ["P1", 101],
    ["P2", 202],
    ["empty", null],
    ["partial", null],
    ["legacy", null],
  ]) {
    workspace.papers[id] = { id, title: id };
    workspace.data[id] = structuredClone(original);
    workspace.rows[id] = [];
    if (value) workspace.data[id].external_snapshot = snapshotFixture(value);
    else if (id === "empty") workspace.data[id].external_snapshot = {};
    else if (id === "partial")
      workspace.data[id].external_snapshot = {
        casmap: snapshotFixture(1).casmap,
        species: {},
      };
  }
  Object.assign(workspace, snapshotFixture(999));
  const app = harness(workspace);
  const before = JSON.stringify(app.S.data);
  app.S.sel = "P1";
  app.S.grp = "G1";
  app.S.krDate = "2000-01-01";
  app.S.kr = new Map([
    ["96180-79-9", ["96180-79-9", "Static global", "", [0]]],
  ]);
  app.S.krDict = [
    ["STATIC-GLOBAL-REGULATION", "", "", "legacy-notice", "20000101"],
  ];
  const tables = app.tables(allRows(app));
  assertAligned(tables);
  const valueFor = (tableName, id, column) => {
    const rows = tables[tableName];
    return rows.find((row, index) => index && row[0] === id)?.[
      rows[0].indexOf(column)
    ];
  };
  for (const [id, value] of [
    ["P1", 101],
    ["P2", 202],
    ["legacy", 999],
  ]) {
    assert.equal(valueFor("Toxicant", id, "db_pubchem_cid"), value);
    assert.equal(valueFor("Toxicant", id, "kosha_chem_id"), `MSDS-${value}`);
    assert.match(
      valueFor("Toxicant", id, "vendors_pubchem"),
      new RegExp(`vendor-${value}`),
    );
    assert.equal(valueFor("Organism", id, "ext_fishbase_speccode"), value);
    assert.equal(
      valueFor("Organism", id, "ext_fao_capture_t"),
      `2025: ${value}`,
    );
    assert.equal(valueFor("KOSIS groups", id, "tonnes"), value);
    assert.equal(
      valueFor("EU regulations", id, "conditions_and_classification"),
      `conditions-${value}`,
    );
  }
  // 빈 하위 맵·조회본도 글로벌 값으로 채우지 않습니다.
  for (const id of ["empty", "partial"]) {
    assert.equal(valueFor("Toxicant", id, "db_pubchem_cid"), undefined);
    assert.equal(valueFor("Toxicant", id, "kosha_chem_id"), "");
    assert.equal(valueFor("Organism", id, "ext_fishbase_speccode"), "");
    assert.equal(valueFor("KOSIS groups", id, "tonnes"), undefined);
    assert.equal(
      valueFor("EU regulations", id, "conditions_and_classification"),
      undefined,
    );
    assert.equal(valueFor("Toxicant", id, "kr_regulation"), "");
    assert.equal(valueFor("Toxicant", id, "kr_basis_date"), "");
    assert.doesNotMatch(
      app.tabTox(app.S.data[id]),
      /formula-999|vendor-999|MSDS-999/,
    );
    assert.doesNotMatch(
      app.speciesCard("Oreochromis niloticus", app.S.data[id]),
      /version-999/,
    );
  }
  assert.match(valueFor("Toxicant", "P1", "kr_regulation"), /KECO-101/);
  assert.doesNotMatch(app.tabTox(app.S.data.P1), /STATIC-GLOBAL-REGULATION/);
  assert.match(
    valueFor("Toxicant", "legacy", "kr_regulation"),
    /STATIC-GLOBAL-REGULATION/,
  );
  assert.equal(app.casInfo(original.toxicants[0], app.S.data.empty).cas, "");
  assert.equal(
    app.casInfo(original.toxicants[0], app.S.data.P1).m.basis,
    "mapping-101",
  );
  assert.match(app.speciesCard("Oreochromis niloticus"), /version-101/);
  assert.doesNotMatch(app.speciesCard("Oreochromis niloticus"), /version-999/);
  assert.match(
    app.photoFig("Oreochromis niloticus", app.S.data.P2),
    /photo-202/,
  );
  assert.match(app.tabTox(app.S.data.P1), /formula-101/);
  assert.match(app.tabExp(app.S.data.P1), /version-101/);
  assert.match(app.tabSrc(app.S.data.P1, []), /CID 101/);
  assert.ok(
    tables.Evidence.some((row) => row[0] === "P1" && row.at(-1) === "CID 101"),
  );
  // 공용 캐시를 다시 바꿔도 이미 저장된 두 논문은 같은 값이어야 합니다.
  Object.assign(app.S, snapshotFixture(888));
  const again = app.tables(allRows(app));
  assert.equal(
    again["KOSIS groups"].find((row) => row[0] === "P1")[
      again["KOSIS groups"][0].indexOf("tonnes")
    ],
    101,
  );
  assert.equal(JSON.stringify(app.S.data), before);
});

test("KOSIS method rows preserve their own source and expose partial requests without summing totals", () => {
  const workspace = minimalWorkspace();
  workspace.data["test-paper"].external_snapshot = snapshotFixture(101);
  const k =
    workspace.data["test-paper"].external_snapshot.species[
      "oreochromis niloticus"
    ].kosis;
  k.method_status = "ok";
  k.method_partial = true;
  k.method_table_url = "https://kosis.kr/statHtml/statHtml.do?tblId=DT_1EW0005";
  k.method_observations = [
    { ...k.observations[0], TBL_ID: "DT_1EW0005", C3_NM: "양식" },
  ];
  const app = harness(workspace);
  const tables = app.tables(allRows(app));
  assertAligned(tables);
  const rows = tables["KOSIS groups"];
  const column = (key) => rows[0].indexOf(key);
  assert.equal(rows[1][column("aggregation_role")], "fishery_variety_total");
  assert.equal(rows[2][column("aggregation_role")], "method_detail");
  assert.equal(rows[2][column("source_url")], k.method_table_url);
  assert.equal(rows[2][column("method_partial")], true);
  assert.equal(rows[2][column("method_status")], "ok");
  assert.match(rows[2][column("aggregation_note")], /합산하지/);
  const html = app.kosisTable(k);
  assert.match(html, /일부 요청 실패/);
  assert.match(html, /DT_1EW0005/);
  k.method_observations = [];
  k.method_status = "error";
  assert.match(app.kosisTable(k), /어법 자료를 확인하지 못했습니다/);
});

test("domestic reference capture uses only paper or newly confirmed DB CAS and copies missing-list results", () => {
  const app = harness(minimalWorkspace());
  app.S.krDate = "2026-12-09";
  app.S.krDict = [
    [
      "목록 분류",
      "적용 물질",
      "함량 0.1% 이상; 예외 있음",
      "고시-1",
      "20261209",
    ],
  ];
  app.S.kr = new Map([
    ["7439-92-1", ["7439-92-1", "납", "Lead", [0]]],
    ["96180-79-9", ["96180-79-9", "확인 물질", "DB substance", [0]]],
    ["50-00-0", ["50-00-0", "추정 물질", "Unconfirmed", [0]]],
    ["7647-14-5", ["7647-14-5", "후보 물질", "Ambiguous", [0]]],
  ]);
  app.S.casmap["model estimate"] = { status: "confirmed", cas: "50-00-0" };
  const d = {
    toxicants: [
      { name: "Paper lead", cas: "7439-92-1", cas_source: "paper" },
      { name: "DB toxicant", cas: "NR", cas_source: "unreported" },
      { name: "Model estimate", cas: "50-00-0", cas_source: "model" },
      { name: "Ambiguous", cas: "NR", cas_source: "unreported" },
      { name: "Missing in list", cas: "64-17-5", cas_source: "paper" },
      { name: "Invalid CAS", cas: "50-00-1", cas_source: "paper" },
    ],
  };
  const result = {
    casmap: {
      "db toxicant": { status: "confirmed", cas: "96180-79-9" },
      ambiguous: { status: "check", cas: "7647-14-5" },
    },
  };
  const before = JSON.stringify({ d, result });
  const reference = app.captureDomesticReference(d, result);
  assert.deepEqual(Object.keys(reference.by_cas).sort(), [
    "64-17-5",
    "7439-92-1",
    "96180-79-9",
  ]);
  assert.equal(reference.source, "kr_reg.json");
  assert.equal(reference.basis_date, "2026-12-09");
  assert.equal(reference.by_cas["64-17-5"].none, true);
  assert.equal(
    reference.by_cas["7439-92-1"].types[0][2],
    "함량 0.1% 이상; 예외 있음",
  );
  app.S.krDict[0][2] = "다른 기준";
  assert.equal(
    reference.by_cas["7439-92-1"].types[0][2],
    "함량 0.1% 이상; 예외 있음",
  );
  assert.equal(JSON.stringify({ d, result }), before);
});

test("KR reference snapshots retain their own dates and conditions after the bundled list changes", () => {
  const workspace = minimalWorkspace();
  const original = structuredClone(workspace.data["test-paper"]);
  workspace.papers = {};
  workspace.data = {};
  workspace.rows = {};
  for (const id of ["older", "newer", "no-reference", "legacy"]) {
    workspace.papers[id] = { id, title: id };
    workspace.data[id] = structuredClone(original);
    workspace.rows[id] = [];
    if (id !== "legacy")
      workspace.data[id].external_snapshot = snapshotFixture(101);
  }
  workspace.data.older.external_snapshot.domestic_reference = {
    source: "kr_reg.json",
    basis_date: "2025-01-01",
    by_cas: {
      "96180-79-9": {
        kor: "옛 이름",
        eng: "Old name",
        types: [
          [
            "옛 분류",
            "옛 대상",
            "함량 0.1% 이상; 제외 조건",
            "고시-OLD",
            "20250101",
          ],
        ],
      },
    },
  };
  workspace.data.newer.external_snapshot.domestic_reference = {
    source: "kr_reg.json",
    basis_date: "2025-02-01",
    by_cas: { "96180-79-9": { none: true } },
  };
  const app = harness(workspace);
  const before = JSON.stringify(app.S.data);
  app.S.krDate = "2026-12-09";
  app.S.kr = new Map([
    ["96180-79-9", ["96180-79-9", "Global name", "Global", [0]]],
  ]);
  app.S.krDict = [
    [
      "GLOBAL-CLASS",
      "Global target",
      "GLOBAL-CONDITION",
      "global-notice",
      "20261209",
    ],
  ];
  const values = (table, id) => table.filter((row, i) => i && row[0] === id);
  let result = app.tables(allRows(app));
  assertAligned(result);
  const table = result["KR reference"];
  const col = (key) => table[0].indexOf(key);
  const older = values(table, "older")[0];
  const newer = values(table, "newer")[0];
  assert.equal(older[col("basis_date")], "2025-01-01");
  assert.equal(older[col("source")], "kr_reg.json");
  assert.equal(older[col("source_mode")], "paper_snapshot");
  assert.equal(older[col("conditions")], "함량 0.1% 이상; 제외 조건");
  assert.equal(older[col("classification")], "옛 분류");
  assert.equal(older[col("target_substance")], "옛 대상");
  assert.equal(older[col("notice")], "고시-OLD");
  assert.equal(older[col("notice_date")], "20250101");
  assert.equal(newer[col("basis_date")], "2025-02-01");
  assert.equal(newer[col("status")], "notfound");
  assert.match(newer[col("note")], /미규제·안전을 의미하지 않음/);
  assert.equal(values(table, "no-reference").length, 0);
  assert.equal(
    values(table, "legacy")[0][col("source_mode")],
    "legacy_reference",
  );
  assert.equal(
    values(table, "legacy")[0][col("conditions")],
    "GLOBAL-CONDITION",
  );
  const oldHtml = app.tabTox(app.S.data.older);
  assert.match(oldHtml, /기존 국내 목록 기준일 2025-01-01/);
  assert.match(oldHtml, /함량 0.1% 이상; 제외 조건/);
  assert.match(oldHtml, /KECO 실시간 조회와 구분/);
  assert.doesNotMatch(oldHtml, /GLOBAL-CONDITION/);
  assert.doesNotMatch(
    app.tabTox(app.S.data["no-reference"]),
    /기존 국내 목록 기준일|GLOBAL-CONDITION/,
  );
  assert.match(
    app.tabTox(app.S.data.newer),
    /국내 목록\(2025-02-01\)에서 이 CAS를 찾지 못했습니다/,
  );
  app.S.krDate = "2026-12-24";
  app.S.krDict[0][2] = "REPLACED-GLOBAL-CONDITION";
  result = app.tables(allRows(app));
  assert.deepEqual(
    values(result["KR reference"], "older"),
    values(table, "older"),
  );
  assert.deepEqual(
    values(result["KR reference"], "newer"),
    values(table, "newer"),
  );
  assert.equal(JSON.stringify(app.S.data), before);
  // KECO 값은 기존 목록에 의해 바뀌지 않고 원래의 별도 열에 남습니다.
  const toxicantRows = result.Toxicant;
  assert.match(
    values(toxicantRows, "older")[0][toxicantRows[0].indexOf("kr_regulation")],
    /KECO-101/,
  );
});

test("외부 조회 기록은 접힌 요약에서 성공·미일치·실패를 구분하고 세부 기록을 유지한다", () => {
  const app = harness(minimalWorkspace());
  const records = [
    { provider: "A", status: "ok", query: "fish" },
    { provider: "B", status: "notfound", reason: "no record" },
    { provider: "C", status: "error", reason: "timeout" },
  ];
  const before = JSON.stringify(records);
  const html = app.externalLookupCard({ external_lookups: records });
  assert.match(html, /^<details class="card from-ext lookup-log">/);
  assert.match(html, /조회 성공 1건/);
  assert.match(html, /일치 자료 없음 1건/);
  assert.match(html, /조회 실패 1건/);
  assert.match(html, /timeout/);
  assert.equal(JSON.stringify(records), before);
});

test("기간 구분은 원래 행 순서와 값을 보존하며 미보고 시점을 별도로 표시한다", () => {
  const app = harness(minimalWorkspace());
  const rows = [
    { id: "a", duration_text: "2 weeks" },
    { id: "b", duration_text: "2 weeks" },
    { id: "c", duration_text: "4 weeks" },
    { id: "d", duration_text: "NR" },
    { id: "e", duration_text: "2 weeks" },
  ];
  const before = JSON.stringify(rows);
  const html = app.periodRows(rows, 9, (r) => `<tr><td>${r.id}</td></tr>`);
  assert.equal((html.match(/period-heading/g) || []).length, 4);
  assert.match(html, /노출기간 · 기간 미보고/);
  assert.ok(
    html.indexOf(">a<") < html.indexOf(">b<") &&
      html.indexOf(">c<") < html.indexOf(">d<") &&
      html.indexOf(">d<") < html.indexOf(">e<"),
  );
  assert.equal(JSON.stringify(rows), before);
  assert.doesNotMatch(
    app.periodRows(rows.slice(0, 2), 9, () => "row"),
    /period-heading/,
  );
});

test("리뷰 연결 검사는 원래 Results ID와 사람 검증 상태를 보존한 별도 시트다", () => {
  const w = minimalWorkspace(),
    d = w.data["test-paper"];
  d.publication.paper_type = "Narrative review";
  d.publication.study_type = "review";
  d.review_structure = true;
  d.reviewed_studies = [
    {
      id: "S1",
      section: "2",
      ref: "A (2020)",
      toxicant_name: "zinc",
      scientific_name_reported: "Danio rerio",
    },
    {
      id: "S2",
      section: "3",
      ref: "A (2020)",
      toxicant_name: "zinc",
      scientific_name_reported: "Danio rerio",
    },
  ];
  w.rows["test-paper"] = [
    {
      section: "3",
      ref: "A (2020)",
      toxicant_name: "zinc",
      scientific_name_reported: "Danio rerio",
      study_ids: ["S1", "S2"],
      verification_status: "verified",
    },
  ];
  const before = JSON.stringify(w),
    app = harness(w),
    out = app.tables(allRows(app));
  assertAligned(out);
  assert.equal(cell(out.Results, "study_ids"), "S1; S2");
  assert.equal(cell(out["Review link audit"], "resolved_study_ids"), "S2");
  assert.equal(
    cell(out["Review link audit"], "original_verification_status"),
    "verified",
  );
  assert.equal(cell(out["Review link audit"], "derived_human_verified"), false);
  assert.match(
    app.reviewStudyCell(w.rows["test-paper"][0], d.reviewed_studies),
    /연결 확인 필요/,
  );
  assert.equal(JSON.stringify(w), before);
  assert.ok(
    Array.isArray(JSON.parse(cell(out["Review link audit"], "warnings_json"))),
  );
});

test("외부 한국명과 사진 출처는 논문 일반명을 바꾸지 않고 별도 내보낸다", () => {
  const w = minimalWorkspace(),
    name = "Oreochromis niloticus";
  w.data["test-paper"].organisms[0].common_name = "paper name";
  w.species[name.toLowerCase()] = {
    scientific_name_reported: name,
    korean_name: {
      name: "외부 한국명",
      source: "Wikidata",
      source_url: "https://www.wikidata.org/wiki/Q1",
      matched_scientific_name: name,
    },
    photo: {
      url: "https://upload.wikimedia.org/test.png",
      page: "https://commons.wikimedia.org/wiki/File:Test.png",
      source: "Wikimedia Commons",
      author: "Test",
      license: "CC BY",
      selection_basis: "학명 일치",
    },
  };
  const app = harness(w),
    out = app.tables(allRows(app));
  assertAligned(out);
  assert.equal(cell(out.Organism, "common_name"), "paper name");
  assert.equal(
    cell(out["Species media"], "korean_name_external"),
    "외부 한국명",
  );
  assert.equal(cell(out["Species media"], "selection_basis"), "학명 일치");
  assert.match(
    app.speciesCard(name, w.data["test-paper"]),
    /한국명 \(외부 자료\)/,
  );
  assert.match(app.photoFig(name, w.data["test-paper"]), /사진 선택 기준/);
});

test("Results shows only cited figure-stage records without changing raw values or 64 export columns", () => {
  const w = minimalWorkspace(),
    d = w.data["test-paper"];
  d.figures = [{ label: "Fig. 1" }, { label: "Fig. 2" }];
  const figure = (label, values) => ({
    label,
    keep: true,
    url: "https://example.org/figure.png",
    structure: {
      panels: [
        {
          id: "A",
          plot_type: "bar",
          statistic_type: "mean",
          statistic_evidence: "Bars show means.",
          series: [
            {
              label: "Treatment",
              points: values.map((mean, i) => ({ x: i, mean })),
            },
          ],
        },
      ],
    },
  });
  d.figimgs = [figure("Fig. 1", [1, 2]), figure("Fig. 2", [3])];
  const row = w.rows["test-paper"][0];
  Object.assign(row, {
    statistic_type: "qualitative",
    mean: "",
    value: "",
    value_source: "text",
    figure_table: "Fig. 2A",
    graph_reading_requested: true,
    graph_uncertainty: "그래프 수치 판독은 요청되지 않았음",
  });
  const before = JSON.stringify(w),
    app = harness(w);
  const html = app.statisticCell(row, d);
  assert.match(html, /별도 Fig\. 2 판독 1개 보기/);
  assert.match(html, /정성 결과/);
  assert.match(html, /<details><summary class="src">저장된 판독 설명/);
  assert.doesNotMatch(html, /<details open/);
  assert.match(html, /data-fig="Fig\. 2"/);
  assert.doesNotMatch(html, /data-fig="Fig\. 1"/);
  assert.match(html, /그래프 수치 판독은 요청되지 않았음/);
  assert.match(
    html,
    /전체 작업의 그래프 판독 여부는 위의 별도 판독 기록과 구분/,
  );
  assert.match(app.graphStageNote(d), /이 논문의 별도 그림 판독 3개/);
  assert.equal(app.graphStageNote(d, { ...row, figure_table: "Table 2" }), "");
  assert.equal(app.graphStageNote({ figimgs: [] }, row), "");
  const exported = app.tables(allRows(app));
  assert.equal(exported.Results[0].length, 64);
  assert.equal(
    cell(exported.Results, "graph_uncertainty"),
    row.graph_uncertainty,
  );
  assert.equal(cell(exported.Results, "mean"), "");
  assert.equal(JSON.stringify(w), before);
  d.figimgs[1].keep = false;
  const unavailableImage = app.graphStageNote(d, row);
  assert.match(unavailableImage, /Excel Graph readings 참조/);
  assert.doesNotMatch(unavailableImage, /data-fig=/);
});

test("lowercase supplementary figure references never link to the main figure", () => {
  const app = harness(minimalWorkspace());
  const d = {
    figures: [{ label: "Fig. 2" }, { label: "Fig. S2" }, { label: "Fig. 20" }],
    tables: [{ label: "Table 2" }, { label: "Table S2" }],
  };
  assert.equal(
    JSON.stringify(app.figLabels(d, "Fig. s2A; table s2")),
    JSON.stringify(["Fig. S2", "Table S2"]),
  );
  assert.equal(
    JSON.stringify(app.figLabels(d, "Fig. 2A; Fig. 20")),
    JSON.stringify(["Fig. 2", "Fig. 20"]),
  );
});

test("KOSIS unreviewed species mapping is distinct from missing credentials and configuration errors", () => {
  const w = minimalWorkspace(),
    app = harness(w);
  const mapping = {
    provider: "KOSIS",
    status: "not_configured",
    credential_configured: true,
    reason: "이 학명과 KOSIS 품종군의 대응은 아직 검토되지 않았습니다.",
  };
  const before = JSON.stringify(mapping);
  const html = app.externalLookupCard({ external_lookups: [mapping] });
  assert.match(html, /종 연결 미검토 1건/);
  assert.match(html, /<td>종 연결 미검토<\/td>/);
  assert.doesNotMatch(html, /설정 필요/);
  for (const record of [
    { ...mapping, credential_configured: false },
    { ...mapping, reason: "KOSIS_SPECIES_MAP_JSON 형식을 확인하세요." },
    { ...mapping, provider: "Other API" },
  ])
    assert.match(
      app.externalLookupCard({ external_lookups: [record] }),
      /설정 필요/,
    );
  assert.equal(JSON.stringify(mapping), before);
});
