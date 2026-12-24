import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const context = vm.createContext({});
vm.runInContext(
  readFileSync(new URL("../conditions.js", import.meta.url), "utf8"),
  context,
);
const { resolve } = context.FishConditions;
const plain = (value) => JSON.parse(JSON.stringify(value));
const fixture = () => ({
  organisms: [{ id: "O1", scientific_name: "Sebastes schlegelii" }],
  groups: [
    {
      id: "G1",
      organism_id: "O1",
      experiments: [{ id: "E1" }],
      water_temperature: "20.0 7 0.5 °C",
      ph: "8.1 7 0.5",
      salinity: "33.2 7 0.5 ‰",
      dissolved_oxygen: "7.1 7 0.3 mg/L",
      other_conditions: [
        { name: "Ammonia", value: "11.7 7 0.8 mg/L" },
        { name: "light", value: "12 h" },
      ],
    },
  ],
  tabledata: [
    {
      label: "Table 1",
      page: 2,
      caption:
        "The chemical components of seawater and experimental condition used in the experiments.",
      columns: ["Item", "Value"],
      rows: [
        ["Temperature (°C)", "20.0 ± 0.5"],
        ["pH", "8.1 ± 0.5"],
        ["Salinity (‰)", "33.2 ± 0.5"],
        ["Dissolved oxygen (mg/L)", "7.1 ± 0.3"],
        ["Ammonia (μg/L)", "11.7 ± 0.8"],
      ],
    },
  ],
});
function freeze(value) {
  if (value && typeof value === "object") {
    Object.freeze(value);
    Object.values(value).forEach(freeze);
  }
  return value;
}

test("uses explicit table strings without changing raw groups or inferring statistics", () => {
  const source = freeze(fixture()),
    before = JSON.stringify(source),
    result = resolve(source);
  assert.equal(JSON.stringify(source), before);
  assert.equal(result.status, "table_preferred");
  assert.equal(result.applied_count, 5);
  assert.equal(result.groups[0].water_temperature, "20.0 ± 0.5 °C");
  assert.equal(result.groups[0].other_conditions[0].value, "11.7 ± 0.8 μg/L");
  assert.equal(result.groups[0].other_conditions[1].value, "12 h");
  const ammonia = result.audit.find((row) => row.name === "Ammonia");
  assert.equal(ammonia.original_value, "11.7 7 0.8 mg/L");
  assert.equal(ammonia.difference_type, "unit_conflict");
  assert.equal(ammonia.raw_label, "Ammonia (μg/L)");
  assert.equal(ammonia.raw_cell, "11.7 ± 0.8");
  assert.equal(ammonia.page, 2);
  assert(ammonia.requires_manual_review);
  assert.equal(
    ammonia.source_verification,
    "unverified_model_table_extraction",
  );
  assert(!("mean" in ammonia) && !("sd" in ammonia) && !("se" in ammonia));
});

test("blocks multiple groups, organisms, experiments, and conflicting links", () => {
  for (const change of [
    (d) => d.groups.push({ ...d.groups[0], id: "G2" }),
    (d) => d.organisms.push({ id: "O2" }),
    (d) => d.groups[0].experiments.push({ id: "E2" }),
    (d) => (d.groups[0].organism_id = "O9"),
  ]) {
    const source = fixture();
    change(source);
    const result = resolve(source);
    assert.equal(result.status, "blocked");
    assert.equal(result.applied_count, 0);
    assert.deepEqual(plain(result.groups), source.groups);
    assert(result.warnings.length);
  }
});

test("blocks multiple water tables, repeated parameters, and truncated rows", () => {
  for (const change of [
    (d) => d.tabledata.push({ ...d.tabledata[0], label: "Table 2" }),
    (d) => d.tabledata[0].rows.push(["Ammonia (mg/L)", "2"]),
    (d) => d.tabledata[0].rows[0].pop(),
  ]) {
    const source = fixture();
    change(source);
    const result = resolve(source);
    assert.equal(result.status, "blocked");
    assert.equal(result.applied_count, 0);
    assert.deepEqual(plain(result.groups), source.groups);
  }
});

test("requires explicit caption, stable parameters, source location, and two-column headers", () => {
  for (const change of [
    (d) => (d.tabledata[0].caption = "Effects of treatments on water quality"),
    (d) =>
      (d.tabledata[0].rows = [
        ["Ammonia (mg/L)", "1"],
        ["Nitrate (mg/L)", "2"],
      ]),
    (d) => delete d.tabledata[0].page,
    (d) => (d.tabledata[0].columns = ["Control", "Treatment"]),
  ]) {
    const source = fixture();
    change(source);
    const result = resolve(source);
    assert.equal(result.applied_count, 0);
    assert.deepEqual(plain(result.groups), source.groups);
    assert(["blocked", "not_applicable"].includes(result.status));
  }
});

test("leaves missing/unsupported units unresolved but permits dimensionless pH and zero", () => {
  const source = fixture();
  source.tabledata[0].rows[0][0] = "Temperature";
  source.tabledata[0].rows[1][1] = 0;
  const result = resolve(source);
  assert.equal(result.status, "partial");
  assert.equal(
    result.groups[0].water_temperature,
    source.groups[0].water_temperature,
  );
  assert.equal(result.groups[0].ph, "0");
  assert.equal(
    result.audit.find((r) => r.name === "Temperature").status,
    "blocked",
  );
});

test("does not accept cell/header unit conflicts, OCR 7, or invented missing quantities", () => {
  for (const raw of [
    "11.7 ± 0.8 mg/L",
    "11.7 7 0.8",
    "NR",
    "not detected",
    { value: 11.7 },
  ]) {
    const source = fixture();
    source.tabledata[0].rows[4][1] = raw;
    const result = resolve(source);
    assert.equal(
      result.audit.find((r) => r.name === "Ammonia").status,
      "blocked",
    );
    assert.equal(result.groups[0].other_conditions[0].value, "11.7 7 0.8 mg/L");
  }
});

test("does not discard extra parenthetical scope qualifiers while reading units", () => {
  const source = fixture();
  source.tabledata[0].rows[4][0] = "Ammonia (control) (μg/L)";
  const result = resolve(source);
  assert.equal(
    result.audit.find((r) => r.name === "Ammonia").status,
    "blocked",
  );
  assert.equal(result.groups[0].other_conditions[0].value, "11.7 7 0.8 mg/L");
});

test("preserves explicit ranges and units already present without conversions", () => {
  const source = fixture();
  source.tabledata[0].rows[0][1] = "19–21 °C";
  source.tabledata[0].rows[4][1] = "<0.5 μg/L";
  const result = resolve(source);
  assert.equal(result.groups[0].water_temperature, "19–21 °C");
  assert.equal(result.groups[0].other_conditions[0].value, "<0.5 μg/L");
});

test("recognizes equivalent whitespace and micro symbols while reporting matched/unverified", () => {
  const source = fixture();
  source.groups[0].other_conditions[0].value = "11.7±0.8 µg/L";
  const result = resolve(source),
    row = result.audit.find((r) => r.name === "Ammonia");
  assert.equal(row.status, "matched");
  assert.equal(row.requires_manual_review, true);
  assert.equal(result.groups[0].other_conditions[0].value, "11.7±0.8 µg/L");
});

test("does not overwrite duplicate existing other conditions and keeps audit of blocked fields", () => {
  const source = fixture();
  source.groups[0].other_conditions.push({ name: "Ammonia", value: "22 mg/L" });
  const result = resolve(source);
  assert.equal(
    result.audit.find((r) => r.name === "Ammonia").status,
    "blocked",
  );
  assert.deepEqual(
    plain(result.groups[0].other_conditions),
    source.groups[0].other_conditions,
  );
});

test("reports no-applicable-table without fabricating values or source verification", () => {
  const source = fixture();
  source.tabledata = [];
  const result = resolve(source);
  assert.equal(result.status, "not_applicable");
  assert.equal(result.applied_count, 0);
  assert.deepEqual(plain(result.groups), source.groups);
  assert.equal(result.audit.length, 0);
});
