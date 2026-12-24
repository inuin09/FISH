import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

test("EU version discovery excludes future laws and fails on ambiguous or incomplete metadata", () => {
  execFileSync("python3", ["-c", String.raw`
import datetime, importlib.util, tempfile, pathlib, json
from types import SimpleNamespace
s=importlib.util.spec_from_file_location('eu','scripts/update-echa-data.py');m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
def payload(rows):
    return {'results': {'bindings': [{'celex':{'value': c},'date':{'value':d}} for c,d in rows]}}
today=datetime.date(2026,12,24)
p=payload([('02008R1272-20270201','2027-02-01'),('02008R1272-20270101','2027-01-01'),('02008R1272-20260701','2026-07-01'),('02008R1272-20250901','2025-09-01')])
r=m.select_latest(p,'clp',today)
assert r['selected_celex']=='02008R1272-20260701'
assert len(r['future_versions_excluded'])==2
assert m.select_latest(p,'clp',datetime.date(2027,1,1))['selected_celex']=='02008R1272-20270101'
for invalid in [payload([]),payload([('02006R1907-20260622','2026-06-22')]),payload([('02008R1272-20260701','2026-04-10')]),payload([('02008R1272-20270230','2027-02-30')]),payload([('02008R1272-20270101','2027-01-01')]),{'results':{'bindings': [{}]*m.VERSION_LIMIT}}]:
    try: m.select_latest(invalid,'clp',today);assert False,'invalid metadata accepted'
    except ValueError: pass
# 메타데이터 지연으로 이전 버전만 반환되면 이미 배포한 인덱스로 후퇴하지 않습니다.
with tempfile.TemporaryDirectory() as d:
    path=pathlib.Path(d)/'manifest.json'
    text=json.dumps({'sources':{'reach':{'celex':'02006R1907-20260622'}}})
    path.write_text(text)
    m.discover_latest=lambda kind,date: {'selected_celex':'02006R1907-20260511'}
    try: m.build(SimpleNamespace(output=d,discover_latest=True),{});assert False,'rollback accepted'
    except ValueError as error: assert 'rollback' in str(error)
    assert path.read_text()==text
`], { cwd: new URL("..", import.meta.url), encoding: "utf8" });
});

test("EU amendment adoption/publication dates remain separate from consolidation applicability", () => {
  execFileSync("python3", ["-c", String.raw`
import importlib.util,xml.etree.ElementTree as E
s=importlib.util.spec_from_file_location('eu','scripts/update-echa-data.py');m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
root=E.fromstring('<R><INFO.CONSLEG START.DATE="20260701" CONSLEG.DATE="20260410"/><MOD.ACT TYPE="MOD"><BIB.DATA><BIB.INSTANCE.CONS><DATE ISO="20241120"/></BIB.INSTANCE.CONS><NO.CELEX>32024R2865</NO.CELEX><DATE ISO="20241023"/></BIB.DATA></MOD.ACT></R>')
r=m.amendment_dates(root)[0]
assert r['act_date']=='2024-10-23' and r['oj_publication_date']=='2024-11-20'
assert 'entry_into_force' not in r and 'application_date' not in r
assert r['source_url'].endswith('32024R2865')
`], { cwd: new URL("..", import.meta.url), encoding: "utf8" });
});

test("a failed official request records the response and preserves the existing snapshot", () => {
  execFileSync("python3", ["-c", String.raw`
import json,os,pathlib,subprocess,tempfile,sys
with tempfile.TemporaryDirectory() as d:
    folder=pathlib.Path(d)
    (folder/'manifest.json').write_text('{"existing":"keep"}')
    (folder/'eu-regulatory.json.gz').write_bytes(b'keep-existing-data')
    curl=folder/'curl'
    curl.write_text('#!/bin/sh\nprintf "403\\ntext/html\\n0"\nprintf "Access denied" >&2\nexit 22\n')
    curl.chmod(0o700)
    env={**os.environ,'PATH':str(folder)+os.pathsep+os.environ['PATH']}
    env.pop('GITHUB_OUTPUT',None)
    report=folder/'report.json'
    result=subprocess.run([sys.executable,'scripts/update-echa-data.py','--discover-latest','--output',d,'--report',str(report)],env=env,capture_output=True,text=True)
    assert result.returncode==1
    r=json.loads(report.read_text())
    assert r['status']=='error' and r['updated'] is False
    assert '403' in r['error'] and 'text/html' in r['error'] and 'Access denied' in r['error']
    assert r['checking_source']=='reach'
    assert (folder/'manifest.json').read_text()=='{"existing":"keep"}'
    assert (folder/'eu-regulatory.json.gz').read_bytes()==b'keep-existing-data'
`], { cwd: new URL("..", import.meta.url), encoding: "utf8" });
});

test("EU scheduled workflow is restricted to this public repository and records errors before any publication", () => {
  const workflow = readFileSync(new URL("../.github/workflows/update-eu-reference.yml", import.meta.url), "utf8");
  assert.match(workflow, /github\.repository == 'inuin09\/FISH'/);
  assert.match(workflow, /github\.event\.repository\.private == false/);
  assert.match(workflow, /runs-on: ubuntu-latest/);
  assert.match(workflow, /--discover-latest/);
  assert.match(workflow, /if: always\(\)/);
  assert.ok(workflow.indexOf("node --test") < workflow.indexOf("git push"));
  assert.match(workflow, /git add -- server\/data\/echa/);
});
