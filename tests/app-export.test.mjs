import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { referenceLookup } from "../server/providers-reference.mjs";

const [appSource, statisticsSource, figuresSource] = await Promise.all(
  ["app.js", "statistics.js", "figures.js"].map((file) =>
    readFile(new URL(`../${file}`, import.meta.url), "utf8"),
  ),
);

function harness(workspace) {
  // 초기 화면 이벤트/네트워크만 제외하고 실제 카드·내보내기 함수를 실행합니다.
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
    FishRuntime: { load: () => structuredClone(workspace) },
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
  vm.runInContext(
    appSource.slice(0, appSource.indexOf(marker)) +
      "\n globalThis.__app = {S,hydrate,tables,spCols,vendorCard,speciesCard,prodTable,kosisTable,ghsCard,koshaCard,tabTox,tabExp,tabSrc};\n}",
    context,
  );
  const app = context.__app;
  app.hydrate(structuredClone(workspace));
  app.S.storageReady = true;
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
  assert.match(app.speciesCard("Oreochromis niloticus"), /13.5/);
  assert.match(app.prodTable(reference.data.fao), /2024/);
  let result = app.tables(allRows(app));
  assertAligned(result);
  assert.equal(cell(result.Organism, "ext_fishbase_speccode"), 2);
  assert.equal(cell(result.Organism, "ext_fao_asfis"), "TLN");
  assert.equal(cell(result.Organism, "ext_fao_capture_t"), "2024: 320384.318");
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
