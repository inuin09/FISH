import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createEchaLookup } from "../server/providers-echa.mjs";

const lookup = createEchaLookup();

test("lead CAS preserves different particle forms, all restriction conditions and derogations", async () => {
  const result = await lookup("7439-92-1");
  const eu = result.data.eu_regulatory;
  assert.equal(eu.is_regulatory_decision, false);
  const forms = eu.lists.clp_annex_vi.records;
  assert.equal(forms.length, 2);
  assert.match(forms[0].fields.chemical_name, /particle diameter/);
  assert.match(forms[1].fields.chemical_name, /particle diameter/);
  const lead = eu.lists.reach_annex_xvii.records.find((r) => r.id === "63");
  assert.match(lead.full_entry_text, /0,05/);
  assert.match(lead.full_entry_text, /derogation/i);
  assert.ok(
    lead.full_entry_text.length > 10000,
    "긴 예외 조건을 요약·절단하면 안 됩니다",
  );
  const cmr = eu.lists.reach_annex_xvii.records.find((r) =>
    r.id.startsWith("30/Appendix 5/"),
  );
  assert.match(cmr.fields.conditions_of_restriction, /general public/);
  assert.match(
    cmr.referenced_derogations,
    /Derogations for specific substances/,
  );
});

test("DEHP authorisation dates and exemptions remain separate from matching status", async () => {
  const result = await lookup("117-81-7");
  const list = result.data.eu_regulatory.lists.reach_annex_xiv;
  assert.equal(list.status, "ok");
  assert.equal(list.records.length, 1);
  const row = list.records[0];
  assert.ok(row.fields.latest_application_date);
  assert.ok(row.fields.sunset_date);
  assert.ok(Object.hasOwn(row.fields, "exempted_uses"));
  assert.equal(row.requires_manual_review, true);
  assert.equal(
    result.data.eu_regulatory.candidate_list.status,
    "manual_check_required",
  );
});

test("unknown CAS does not imply no regulation and invalid CAS is skipped", async () => {
  const missing = await lookup("1".repeat(7) + "-11-0");
  assert.equal(missing.lookups[0].status, "skipped");
  const validMissing = await lookup("1234567-89-5");
  assert.equal(validMissing.data.eu_regulatory.status, "notfound");
  assert.match(
    validMissing.lookups[0].reason,
    /규제 없음으로 해석할 수 없습니다/,
  );
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(lookup("7439-92-1", controller.signal));
});

test("snapshot read failure is an error and does not become notfound", async () => {
  const broken = createEchaLookup({
    directory: "/private/tmp/nonexistent-fish-eu-snapshot",
  });
  const result = await broken("7439-92-1");
  assert.equal(result.lookups[0].status, "error");
});

test("microplastic rule retains conditions and degradability/solubility appendices without assigning CAS applicability", async () => {
  const result = await lookup.generalRule("78");
  assert.equal(result.applicability, "not_assessed");
  assert.match(result.rule.designation, /Synthetic polymer microparticles/i);
  assert.ok(result.rule.conditions_of_restriction.length > 10000);
  assert.match(result.rule.referenced_appendices["15"], /degradability/i);
  assert.match(result.rule.referenced_appendices["16"], /solubility/i);
});

test("Formex deleted history is removed and row spans/footnotes retain their meaning", () => {
  const code = String.raw`
import importlib.util, xml.etree.ElementTree as E
s=importlib.util.spec_from_file_location('b','scripts/update-echa-data.py');m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
xml='<R>before<?CLG.MDFO ID="a" ACTION="DELETED"?>old<?CLG.MDFO ID="b" ACTION="INSERTED"?>nested<?CLG.MDFC IDREF="b"?><?CLG.MDFC IDREF="a"?>after</R>'
clean,count=m.current_formex(xml)
assert E.fromstring(clean).text == 'beforeafter' and count==1
try:m.current_formex('<R><?CLG.MDFO ID="a" ACTION="DELETED"?>x<?CLG.MDFC IDREF="wrong"?></R>');assert False
except ValueError:pass
root=E.fromstring('<R><NOTE NOTE.ID="N1"><P>exact exemption</P></NOTE><TBL><CORPUS><ROW><CELL COL="1" ROWSPAN="2">group</CELL><CELL COL="2">50-00-0<NOTE NOTE.REF="N1"/></CELL></ROW><ROW><CELL COL="2">7439-92-1</CELL></ROW></CORPUS></TBL></R>')
rows=list(m.table_rows(root.find('TBL'),m.footnotes(root)))
assert rows[1][1][0]=='group' and rows[1][2][0]=='7439-92-1'
assert 'exact exemption' in rows[0][2][0]
`;
  execFileSync("python3", ["-c", code], {
    cwd: new URL("..", import.meta.url),
    encoding: "utf8",
  });
});
