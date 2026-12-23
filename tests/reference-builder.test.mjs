import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// FAO 집계 검증은 표준 Python만 사용합니다. Render에 DuckDB를 추가하지 않습니다.
test("FAO builder separates units, rejects duplicate/aggregate keys, preserves zero and missing data", () => {
  const program = String.raw`
import csv, importlib.util, io, pathlib, sys, tempfile, zipfile
sys.dont_write_bytecode=True
spec=importlib.util.spec_from_file_location('builder', sys.argv[1])
builder=importlib.util.module_from_spec(spec);spec.loader.exec_module(builder)
def csvdata(fields, rows):
 out=io.StringIO();w=csv.DictWriter(out,fieldnames=fields);w.writeheader();w.writerows(rows);return out.getvalue()
fields=['COUNTRY.UN_CODE','SPECIES.ALPHA_3_CODE','AREA.CODE','MEASURE','PERIOD','VALUE','STATUS']
def row(country='840',area='01',measure='Q_tlw',year='2024',value='2',flag='A'):
 return dict(zip(fields,[country,'AAA',area,measure,year,value,flag]))
def build(rows,extra_country=None):
 with tempfile.TemporaryDirectory() as directory:
  path=pathlib.Path(directory)/'test.zip'
  countries=[{'UN_Code':'840','Name_En':'United States of America'},{'UN_Code':'410','Name_En':'Republic of Korea'}]
  if extra_country:countries.append(extra_country)
  with zipfile.ZipFile(path,'w') as z:
   z.writestr('Capture_Quantity.csv',csvdata(fields,rows))
   z.writestr('CL_FI_COUNTRY_GROUPS.csv',csvdata(['UN_Code','Name_En'],countries))
   z.writestr('CL_FI_WATERAREA_GROUPS.csv',csvdata(['Code'],[{'Code':c} for c in ['01','02','03']]))
   z.writestr('FSJ_UNIT.csv',csvdata(['Code','Multiplier','Unit'],[{'Code':'Q_tlw','Multiplier':'1','Unit':'t'}]))
  return builder.production(path,'Capture')
rows=[row(),row(area='02',value='3'),row(country='410',value='0'),row(area='03',value='',flag='O'),row(measure='Q_no_1',value='999'),row(year='2014',value='9999'),row(year='2015',value='1')]
data,meta=build(rows);r=data['AAA']
assert r['world']==5 and r['korea']==0 and r['korea_status']=='reported',r
assert r['missing_rows']==1 and r['year']==2024 and r['unit']=='tonnes live weight',r
assert [v['year'] for v in r['series']]==[2015,2024]
assert meta['excluded_other_unit_rows']=={'Q_no_1':1}
assert build([row()])[0]['AAA']['korea'] is None
try:build([row(),row()]);raise AssertionError('duplicate accepted')
except ValueError as e:assert 'Duplicate' in str(e)
try:build([row(country='900')],{'UN_Code':'900','Name_En':'World total'});raise AssertionError('aggregate accepted')
except ValueError as e:assert 'Aggregate' in str(e)
try:build([row(country='999')]);raise AssertionError('unknown code accepted')
except ValueError as e:assert 'Unknown' in str(e)
print('FAO aggregation invariants passed')
`;
  const result = spawnSync(
    "python3",
    [
      "-c",
      program,
      fileURLToPath(
        new URL("../scripts/update-reference-data.py", import.meta.url),
      ),
    ],
    { encoding: "utf8", timeout: 30000 },
  );
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  assert.match(result.stdout, /invariants passed/);
});
