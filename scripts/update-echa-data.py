#!/usr/bin/env python3
"""EU CELLAR 공식 API의 날짜별 REACH/CLP 통합 XML에서 CAS 참조를 생성합니다.

ECHA 웹사이트 수집·접근 제한 우회는 하지 않습니다. 통합본은 법적 판단 자체가
아니며, 행의 조건·예외·각주를 보존한 검토용 참고자료로만 제공합니다.
"""
import argparse
import collections
import datetime
import gzip
import hashlib
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
import zipfile

BASE = pathlib.Path(__file__).resolve().parents[1]
DEFAULTS = {"reach": "02006R1907-20260622", "clp": "02008R1272-20260701"}
SERIES = {kind: value.split("-")[0] for kind, value in DEFAULTS.items()}
SPARQL_ENDPOINT = "https://publications.europa.eu/webapi/rdf/sparql"
VERSION_LIMIT = 500
CAS = re.compile(r"(?<!\d)\d{2,7}-\d{2}-\d(?!\d)")


def utc_now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


def curl_file(target, url, extra=(), max_bytes=15000000):
    """공식 API만 TLS 검증으로 읽고, 실패 시 HTTP 상태·응답 유형을 남깁니다."""
    result = subprocess.run([
        "curl", "--fail", "--silent", "--show-error", "--location",
        "--connect-timeout", "20", "--max-time", "90",
        "--max-filesize", str(max_bytes), "--output", str(target),
        "--write-out", "%{http_code}\n%{content_type}\n%{size_download}",
        *extra, url,
    ], capture_output=True, text=True)
    values = result.stdout.strip().splitlines()
    response = {
        "http_status": values[0] if values else "unknown",
        "content_type": values[1] if len(values) > 1 else "unknown",
        "response_bytes": values[2] if len(values) > 2 else "unknown",
    }
    if result.returncode or response["http_status"] != "200":
        raise RuntimeError(f"Official source request failed: {url}; {response}; curl exit={result.returncode}; {result.stderr.strip()[:1500]}")
    if not target.is_file() or target.stat().st_size > max_bytes:
        raise ValueError(f"Official response absent or oversized: {url}")
    return response


def version_query(kind):
    series = SERIES[kind]
    return f"""PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>
PREFIX bif: <bif:>
SELECT DISTINCT ?celex ?date WHERE {{
  ?work cdm:resource_legal_id_celex ?celex .
  ?celex bif:contains \"'{series}'\" .
  FILTER(REGEX(STR(?celex), '^{series}-[0-9]{{8}}$'))
  OPTIONAL {{ ?work cdm:work_date_document ?date }}
}} ORDER BY DESC(?celex) LIMIT {VERSION_LIMIT}
"""


def select_latest(payload, kind, as_of):
    """발행일·제작일이 아닌 통합본 START.DATE 기준으로 미래 버전을 제외합니다."""
    bindings = payload.get("results", {}).get("bindings")
    if not isinstance(bindings, list) or not bindings or len(bindings) >= VERSION_LIMIT:
        raise ValueError("Empty, invalid or truncated CELLAR version response")
    versions = {}
    for item in bindings:
        celex = item.get("celex", {}).get("value", "")
        document_date = item.get("date", {}).get("value", "")
        if not re.fullmatch(re.escape(SERIES[kind]) + r"-\d{8}", celex):
            raise ValueError("CELLAR returned an unexpected CELEX series")
        start = datetime.datetime.strptime(celex[-8:], "%Y%m%d").date()
        if document_date != start.isoformat():
            raise ValueError(f"CELLAR document date disagrees with consolidation CELEX: {celex} / {document_date}")
        versions[celex] = start
    eligible = sorted((c for c, date in versions.items() if date <= as_of), reverse=True)
    if not eligible:
        raise ValueError("CELLAR has no consolidated version effective on/before the check date")
    selected = eligible[0]
    return {
        "selected_celex": selected,
        "consolidation_start_date": versions[selected].isoformat(),
        "document_date": versions[selected].isoformat(),
        "candidate_count": len(versions),
        "future_versions_excluded": sorted(c for c, date in versions.items() if date > as_of),
        "as_of": as_of.isoformat(),
    }


def discover_latest(kind, as_of):
    with tempfile.TemporaryDirectory() as temporary:
        folder = pathlib.Path(temporary)
        query = version_query(kind)
        (folder / "query.sparql").write_text(query, encoding="utf-8")
        target = folder / "versions.json"
        response = curl_file(target, SPARQL_ENDPOINT, [
            "--get", "--data-urlencode", f"query@{folder / 'query.sparql'}",
            "--data-urlencode", "format=application/sparql-results+json",
        ], max_bytes=1000000)
        try:
            selection = select_latest(json.loads(target.read_text()), kind, as_of)
        except (ValueError, KeyError, TypeError) as error:
            raise ValueError(f"Invalid official CELLAR version data: {response}; {error}") from error
        return {
            **selection, **response, "source_url": SPARQL_ENDPOINT,
            "checked_at": utc_now(), "method": "CELLAR SPARQL dated consolidated CELEX",
            "query": query, "response_sha256": hashlib.sha256(target.read_bytes()).hexdigest(),
        }


def amendment_dates(root):
    """개정문 작성일·관보 발행일은 통합본 기준일/개별 조항 시행일과 구분합니다."""
    acts = []
    for item in root.iter("MOD.ACT"):
        bib = item.find("BIB.DATA")
        if bib is None:
            continue
        celex = bib.findtext("NO.CELEX", "")
        if not celex:
            continue
        def iso(path):
            element = bib.find(path)
            value = element.get("ISO", "") if element is not None else ""
            return datetime.datetime.strptime(value, "%Y%m%d").date().isoformat() if value else None
        acts.append({
            "celex": celex, "type": item.get("TYPE"),
            "act_date": iso("DATE"), "oj_publication_date": iso("BIB.INSTANCE.CONS/DATE"),
            "source_url": f"https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:{celex}",
        })
    return acts


def valid_cas(value):
    digits = value.replace("-", "")
    return bool(CAS.fullmatch(value)) and sum((i + 1) * int(v) for i, v in enumerate(reversed(digits[:-1]))) % 10 == int(digits[-1])


def current_formex(xml):
    """삭제 이력도 포함하는 Formex에서 DELETED 구간을 실제로 제거합니다.

    일반 XML 파서는 처리명령을 버리므로 그대로 사용하면 폐지된 법문을 되살립니다.
    열고 닫는 ID를 확인하고 구조가 바뀌면 저장하지 않고 실패합니다.
    """
    if re.search(r"<!DOCTYPE|<!ENTITY", xml, re.I):
        raise ValueError("DTD/entities are not accepted")
    output, stack, pos, deleted = [], [], 0, 0
    for match in re.finditer(r"<\?CLG\.(MDFO|MDFC)\s+(.*?)\?>", xml, re.S):
        if not any(item[1] for item in stack):
            output.append(xml[pos:match.start()])
        attrs = dict(re.findall(r'([\w.]+)="([^"]*)"', match[2]))
        if match[1] == "MDFO":
            if attrs.get("ACTION") not in {"DELETED", "REPLACED", "INSERTED"}:
                raise ValueError("Unknown Formex amendment action")
            is_deleted = attrs["ACTION"] == "DELETED"
            stack.append((attrs["ID"], is_deleted))
            deleted += int(is_deleted)
        else:
            if not stack or stack[-1][0] != attrs.get("IDREF"):
                raise ValueError("Unbalanced Formex amendment markers")
            stack.pop()
        pos = match.end()
    if stack:
        raise ValueError("Unclosed Formex amendment markers")
    output.append(xml[pos:])
    return "".join(output), deleted


BLOCKS = {"P", "NP", "ALINEA", "ITEM", "ROW", "CELL", "TITLE", "GR.SEQ", "NO.P", "TERM", "DEFINITION"}


def full_text(element, notes=None):
    """블록 간 줄바꿈, 위/아래 첨자 표시, 따옴표, 각주를 보존합니다. 자르지 않습니다."""
    def walk(node):
        if node.tag in {"QUOT.START", "QUOT.END"}:
            try:
                return chr(int(node.get("CODE", "2019"), 16))
            except ValueError:
                return "'"
        if node.tag == "NOTE" and node.get("NOTE.REF"):
            ref = node.get("NOTE.REF")
            return " [" + ref + ": " + (notes or {}).get(ref, "원문 각주 확인") + "] "
        value = node.text or ""
        for child in node:
            rendered = walk(child)
            if child.tag == "HT" and child.get("TYPE") in {"SUP", "SUB"}:
                rendered = ("^(" if child.get("TYPE") == "SUP" else "_(") + rendered + ")"
            value += rendered + (child.tail or "")
        return value + ("\n" if node.tag in BLOCKS else "")
    return re.sub(r"\n{3,}", "\n\n", "\n".join(re.sub(r"[ \t\r]+", " ", line).strip() for line in walk(element).splitlines())).strip()


def annex(root, title):
    matches = [a for a in root.iter("CONS.ANNEX") if full_text(a.find("TITLE/TI")) == title]
    if len(matches) != 1:
        raise ValueError(f"Expected one {title}, got {len(matches)}")
    return matches[0]


def table_rows(table, notes):
    """COL/ROWSPAN 기준으로 빈 셀과 이전 행에서 이어진 셀의 위치를 복원합니다."""
    active = {}
    for row in table.findall("./CORPUS/ROW"):
        cells = {col: (value, element) for col, (left, value, element) in active.items() if left > 0}
        active = {col: (left - 1, value, element) for col, (left, value, element) in active.items() if left > 1}
        for cell in row.findall("CELL"):
            col = int(cell.get("COL"))
            value = full_text(cell, notes)
            cells[col] = (value, cell)
            if int(cell.get("ROWSPAN", "1")) > 1:
                active[col] = (int(cell.get("ROWSPAN")) - 1, value, cell)
        if row.get("TYPE") != "HEADER":
            yield cells


def footnotes(root):
    return {n.get("NOTE.ID") or n.get("IDENTIFIER") or n.get("ID"): full_text(n) for n in root.iter("NOTE") if (n.get("NOTE.ID") or n.get("IDENTIFIER") or n.get("ID")) and not n.get("NOTE.REF")}


def record(cells, cas_column, source, kind, identifier, names):
    identifiers = sorted({c for c in CAS.findall(cells.get(cas_column, ("",))[0]) if valid_cas(c)})
    if not identifiers:
        return None
    fields = {name: cells.get(i, ("",))[0] for i, name in names.items()}
    return {"id": identifier, "list": kind, "cas_numbers": identifiers, "fields": fields, "full_entry_text": "\n\n".join(f"{key}\n{value}" for key, value in fields.items()), "source_celex": source, "source_url": f"https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:{source}", "match_scope": "explicit CAS in identifier column; form/use/exemptions must be reviewed", "requires_manual_review": True}


def parse_source(xml, celex, kind):
    current, deleted = current_formex(xml)
    root = ET.fromstring(current)
    info = root.find("INFO.CONSLEG").attrib
    if info.get("START.DATE") != celex.rsplit("-", 1)[1]:
        raise ValueError("Requested and returned consolidation dates differ")
    notes = footnotes(root)
    records, excluded, general_rules = [], collections.Counter(), {}
    if kind == "reach":
        a = annex(root, "ANNEX XIV")
        names = {1: "entry_number", 2: "substance_and_identifiers", 3: "intrinsic_properties", 4: "latest_application_date", 5: "sunset_date", 6: "exempted_uses", 7: "review_periods"}
        for cells in table_rows(a.find(".//TBL"), notes):
            r = record(cells, 2, celex, "reach_annex_xiv", cells.get(1, ("",))[0], names)
            if r:
                records.append(r)
            else:
                excluded["annex_xiv_without_explicit_cas"] += 1
        a = annex(root, "ANNEX XVII")
        main = next(t for t in a.iter("TBL") if t.get("COLS") == "2")
        entries = {}
        for cells in table_rows(main, notes):
            designation = cells.get(1, ("",))[0]
            m = re.match(r"\s*(\d+)\.", designation)
            if not m:
                continue
            entries[m[1]] = {i: item for i, item in cells.items()}
            for number in cells[1][1].findall("./NP/NO.P"):
                alias = re.fullmatch(r"(\d+)\.", full_text(number))
                if alias:
                    entries[alias[1]] = entries[m[1]]
            r = record(cells, 1, celex, "reach_annex_xvii", m[1], {1: "designation_and_identifiers", 2: "conditions_of_restriction"})
            if r:
                records.append(r)
            else:
                excluded["annex_xvii_without_explicit_cas"] += 1
        # Formex의 Appendix는 ANNEX XVII 뒤의 독립 CONS.ANNEX입니다.
        # 부록의 물질 식별과 이를 참조하는 제한 조건을 분리하지 않습니다.
        appendices = {}
        for section in root.iter("CONS.ANNEX"):
            title = full_text(section.find("TITLE")) if section.find("TITLE") is not None else ""
            m = re.match(r"Appendix\s+(\d+)\b", title)
            if not m:
                continue
            appendices[int(m[1])] = section
        for number, section in appendices.items():
            if number in range(1, 7):
                entry, cas_col = str(28 + (number - 1) // 2), 4
                names = {1: "substance", 2: "index_number", 3: "ec_number", 4: "cas_number", 5: "notes"}
            elif number in {8, 9}:
                entry, cas_col = "43", 2
                names = {1: "row_number", 2: "cas_number", 3: "index_number", 4: "ec_number", 5: "substance"}
            elif number == 12:
                entry, cas_col = "72", 3
                names = {1: "substance", 2: "index_number", 3: "cas_number", 4: "ec_number", 5: "concentration_limit"}
            elif number == 13:
                entry, cas_col = "75", 3
                names = {1: "substance", 2: "ec_number", 3: "cas_number", 4: "concentration_limit"}
            else:
                continue
            for table in section.findall(".//TBL"):
                for index, cells in enumerate(table_rows(table, notes)):
                    r = record(cells, cas_col, celex, "reach_annex_xvii", f"{entry}/Appendix {number}/{index + 1}", names)
                    if r:
                        r["fields"]["linked_restriction_entry"] = entry
                        r["fields"]["conditions_of_restriction"] = entries[entry][2][0]
                        r["full_entry_text"] += "\n\nConditions of restriction (entry " + entry + ")\n" + entries[entry][2][0]
                        if entry in {"28", "29", "30"} and 11 in appendices:
                            r["referenced_derogations"] = full_text(appendices[11], notes)
                        records.append(r)
        for number, cells in entries.items():
            general_rules[number] = {"id": number, "list": "reach_annex_xvii", "designation": cells[1][0], "conditions_of_restriction": cells[2][0], "source_celex": celex, "source_url": f"https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:{celex}", "applicability": "not_assessed", "requires_manual_review": True}
        # 미세플라스틱 항목은 고분자 CAS만으로 자동 판정하지 않고 조건 전체를 별도 제공합니다.
        if "78" in general_rules:
            general_rules["78"]["referenced_appendices"] = {str(n): full_text(appendices[n], notes) for n in [15, 16] if n in appendices}
        for r in records:
            if r["list"] == "reach_annex_xvii":
                # 표에 붙은 각주 외에도 Annex XVII의 적용·해석 문맥을 출처로 남깁니다.
                r["context_source_url"] = r["source_url"]
                r["context_note"] = "Annex XVII 일반 규정 및 참조된 다른 법령·시험법의 적용 여부는 원문에서 확인해야 합니다. CAS 일치는 적용 판정이 아닙니다."
                referenced = {int(n) for n in re.findall(r"Appendix\s+(\d+)", r["full_entry_text"], re.I)}
                r["referenced_appendices"] = {str(n): full_text(appendices[n], notes) for n in referenced if n >= 7 and n in appendices}
                for n, content in r["referenced_appendices"].items():
                    r["full_entry_text"] += "\n\nReferenced Appendix " + n + "\n" + content
                if r.get("referenced_derogations") and "11" not in r["referenced_appendices"]:
                    r["full_entry_text"] += "\n\nReferenced derogations\n" + r["referenced_derogations"]
    else:
        a = annex(root, "ANNEX VI")
        definitions = {}
        for section in a.iter("GR.SEQ"):
            title = full_text(section.find("TITLE")) if section.find("TITLE") is not None else ""
            m = re.fullmatch(r"Note\s+([A-Z]|\d+)(?:\s*\(Table\s+3\))?\s*:", title)
            if m:
                definitions[m[1]] = full_text(section, notes)
        tables = [t for t in a.iter("TBL") if t.get("COLS") == "11"]
        if len(tables) != 1:
            raise ValueError("Expected one current CLP Table 3")
        names = {1: "index_number", 2: "chemical_name", 3: "ec_number", 4: "cas_number", 5: "hazard_class_category", 6: "classification_hazard_codes", 7: "pictogram_signal_word", 8: "labelling_hazard_codes", 9: "supplemental_hazard_codes", 10: "specific_concentration_limits_m_factors_ates", 11: "notes"}
        for cells in table_rows(tables[0], notes):
            r = record(cells, 4, celex, "clp_annex_vi", cells.get(1, ("",))[0], names)
            if r:
                keys = re.findall(r"\b(?:[A-Z]|\d+)\b", r["fields"]["notes"])
                r["notes_definitions"] = {key: definitions.get(key, "원문 Annex VI Part 1의 해당 주석 확인 필요") for key in keys}
                for content in r["notes_definitions"].values():
                    r["full_entry_text"] += "\n\n" + content
                records.append(r)
            else:
                excluded["clp_without_explicit_cas"] += 1
    return records, {
        "consolidation_date": info["START.DATE"],
        "production_date": info.get("CONSLEG.DATE"),
        "formex_last_modification_date": info.get("DATE.LAST.MOD"),
        "amending_acts": amendment_dates(root),
        "deleted_history_blocks_removed": deleted,
        "records": len(records), "excluded": dict(excluded),
    }, general_rules


def download(celex, target):
    url = f"https://publications.europa.eu/resource/celex/{celex}"
    curl_file(target, url, ["-H", "Accept: application/zip;mtype=fmx4", "-H", "Accept-Language: eng"])
    return url


def build(args, report=None):
    today = datetime.datetime.now(datetime.timezone.utc).date()
    report = report if report is not None else {}
    target = pathlib.Path(args.output)
    previous_file = target / "manifest.json"
    previous = json.loads(previous_file.read_text()) if previous_file.is_file() else {}
    report.update({"checked_at": utc_now(), "as_of": today.isoformat(), "sources": {}})
    selections = {}
    # 두 자료의 최신 탐지가 모두 성공한 뒤에만 본문 다운로드/교체를 진행합니다.
    for kind in SERIES:
        if args.discover_latest:
            report["checking_source"] = kind
            selections[kind] = discover_latest(kind, today)
            celex = selections[kind]["selected_celex"]
            old_celex = previous.get("sources", {}).get(kind, {}).get("celex", "")
            if old_celex and celex < old_celex:
                raise ValueError(f"Refusing automatic rollback: {kind} {old_celex} -> {celex}")
            setattr(args, kind + "_celex", celex)
            report["sources"][kind] = dict(selections[kind])
    sources, records, general_rules = {}, [], {}
    for kind in ["reach", "clp"]:
        celex = getattr(args, kind + "_celex")
        if not re.fullmatch(re.escape(SERIES[kind]) + r"-\d{8}", celex):
            raise ValueError("Unexpected CELEX identifier")
        if datetime.datetime.strptime(celex[-8:], "%Y%m%d").date() > today:
            raise ValueError("Future consolidation is not applied automatically")
        local = getattr(args, kind + "_zip")
        with tempfile.TemporaryDirectory() as temporary:
            archive = pathlib.Path(local) if local else pathlib.Path(temporary) / "source.zip"
            url = f"https://publications.europa.eu/resource/celex/{celex}"
            if not local:
                download(celex, archive)
            with zipfile.ZipFile(archive) as z:
                documents = [i for i in z.infolist() if i.filename.endswith(".xml") and not i.filename.endswith(".doc.xml") and i.file_size > 10000]
                if len(documents) != 1 or documents[0].file_size > 15000000:
                    raise ValueError("Unexpected Formex package structure/size")
                xml = z.read(documents[0]).decode("utf-8")
            rows, detail, rules = parse_source(xml, celex, kind)
            general_rules.update(rules)
            if len(rows) < (50 if kind == "reach" else 1000):
                raise ValueError("Record count unexpectedly small; preserving previous snapshot")
            records.extend(rows)
            sources[kind] = {"celex": celex, "download_url": url, "source_url": f"https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:{celex}", "retrieved_at": utc_now(), "source_zip_sha256": hashlib.sha256(archive.read_bytes()).hexdigest(), **detail}
            if kind in selections:
                sources[kind]["version_discovery"] = selections[kind]
            report["sources"].setdefault(kind, {}).update({
                "download_url": url, "source_zip_sha256": sources[kind]["source_zip_sha256"],
                "source_zip_bytes": archive.stat().st_size,
                "source_zip_origin": "local_file" if local else "official_CELLAR_download",
            })
    unchanged = previous.get("schema_version") == 1 and all(
        previous.get("sources", {}).get(kind, {}).get(key) == sources[kind][key]
        for kind in SERIES for key in ["celex", "source_zip_sha256"]
    )
    # 같은 CELEX의 정오표·제작본 변경도 ZIP 해시로 확인합니다. 내용이 같으면
    # 확인 시각만으로 공개 스냅샷 커밋/Render 재배포를 매주 유발하지 않습니다.
    if args.discover_latest and unchanged and not args.force:
        report.update({"status": "unchanged", "updated": False, "snapshot_generated_at": previous.get("generated_at")})
        return report
    index = collections.defaultdict(list)
    for i, row in enumerate(records):
        for cas in row["cas_numbers"]:
            index[cas].append(i)
    manifest = {
        "schema_version": 1, "generated_at": utc_now(), "sources": sources,
        "records": len(records), "cas_count": len(index),
        "license": "EU consolidated texts: CC BY 4.0; source attribution and transformation indicated",
        "license_url": "https://eur-lex.europa.eu/content/legal-notice/legal-notice.html",
        "attribution": "© European Union; source: EUR-Lex/CELLAR",
        "transformation": "DELETED Formex history removed; active identifier-column CAS indexed; row spans expanded; complete row text/footnotes retained; no applicability decision",
        "coverage": "Explicit CAS only; group entries, synonyms, hydrates, mixtures, particle forms and other EU laws are not exhaustively resolved",
        "freshness": "Dated consolidation snapshot; public GitHub Actions is configured to check CELLAR CELEX versions and ZIP fingerprints weekly. Actual check success/time is in the Actions report; runtime is not live legal advice."
        if args.discover_latest else "Manually selected dated consolidation snapshot; latest discovery was not run for this build.",
        "date_semantics": {
            "consolidation_date": "Formex START.DATE, validated against CELEX and CELLAR document date; not every provision's application date",
            "production_date": "Formex CONSLEG.DATE, XML production date; not legal applicability",
            "formex_last_modification_date": "Formex DATE.LAST.MOD metadata; not automatically the date of an amending act",
            "amending_acts": "Act adoption/document date and Official Journal publication date from BIB.DATA; entry into force and transitional/application dates require the individual act and provision",
        },
        "candidate_list_status": "manual_check_required",
        "candidate_list_reason": "ECHA public page returned 403; database replication conditions require separate review. No bypass or bulk replication performed.",
    }
    target.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target) as temporary:
        tmp = pathlib.Path(temporary)
        with gzip.GzipFile(filename=str(tmp / "eu-regulatory.json.gz"), mode="wb", mtime=0) as f:
            f.write(json.dumps({"records": records, "index": index, "general_rules": general_rules},ensure_ascii=False,separators=(",", ":")).encode())
        (tmp / "manifest.json").write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+"\n")
        (tmp / "eu-regulatory.json.gz").replace(target / "eu-regulatory.json.gz")
        (tmp / "manifest.json").replace(target / "manifest.json")
    report.update({"status": "updated", "updated": True, "records": len(records), "cas_count": len(index), "snapshot_generated_at": manifest["generated_at"]})
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reach-celex", default=DEFAULTS["reach"])
    parser.add_argument("--clp-celex", default=DEFAULTS["clp"])
    parser.add_argument("--reach-zip")
    parser.add_argument("--clp-zip")
    parser.add_argument("--output", default=str(BASE / "server/data/echa"))
    parser.add_argument("--discover-latest", action="store_true", help="공식 CELLAR에서 현재 날짜 이하 최신 통합본을 탐지합니다")
    parser.add_argument("--force", action="store_true", help="원본 해시가 같아도 인덱스를 다시 만듭니다")
    parser.add_argument("--report", default=str(BASE / "local-data/eu-reference-update.json"))
    args = parser.parse_args()
    report = {}
    try:
        build(args, report)
    except Exception as error:
        report.update({"status": "error", "updated": False, "error": str(error), "previous_snapshot_preserved": True})
    report_path = pathlib.Path(args.report)
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as handle:
            handle.write(f"updated={str(report.get('updated', False)).lower()}\n")
    print(json.dumps(report, ensure_ascii=False))
    sys.exit(1 if report.get("status") == "error" else 0)
