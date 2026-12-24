#!/usr/bin/env python3
"""공식 공개 원본에서 작은 종·생산량 참조 인덱스를 재생성합니다.

실행 환경만 duckdb가 필요합니다. Render 실행 환경은 이 스크립트를 실행하지 않습니다.
원본과 논문은 server/data에 복사하지 않습니다. 생성 자료의 별도 라이선스는 문서를 참고하세요.
"""
import argparse
import collections
import csv
import datetime
import gzip
import hashlib
import io
import json
import pathlib
import re
import subprocess
import zipfile
from decimal import Decimal, InvalidOperation

BASE = pathlib.Path(__file__).resolve().parents[1]
FAO_TERMS = "https://www.fao.org/contact-us/terms/db-terms-of-use/en/"
FB_TERMS = "https://www.fishbase.se/"
SLB_TERMS = "https://www.sealifebase.org/index.htm"


def key(name):
    return " ".join(str(name or "").lower().split())


def binomial(name):
    return bool(re.fullmatch(r"[a-z][a-z-]+ [a-z][a-z-]+(?: [a-z][a-z-]+)?", key(name))) and not re.search(r"\b(?:spp?|nei|cf|aff)\b", key(name))


def download(url, path, refresh):
    origin_path = path.with_suffix(path.suffix + ".source.json")
    try:
        origin = json.loads(origin_path.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        origin = {}
    valid_cache = path.exists() and origin.get("url") == url and origin.get("sha256") == hashlib.sha256(path.read_bytes()).hexdigest()
    if refresh or not valid_cache:
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_suffix(path.suffix + ".part")
        headers_path = temporary.with_suffix(temporary.suffix + ".headers")
        subprocess.run(["curl", "--fail", "--silent", "--show-error", "--location", "--retry", "2", "--max-time", "120", "--dump-header", str(headers_path), url, "-o", str(temporary)], check=True)
        temporary.replace(path)
        headers = {}
        for line in headers_path.read_text().splitlines():
            if line.startswith("HTTP/"):
                headers = {}
            elif ":" in line:
                name, value = line.split(":", 1)
                headers[name.lower()] = value.strip()
        origin = {"etag": headers.get("etag"), "last_modified": headers.get("last-modified")}
        headers_path.unlink()
    provenance = {"url": url, "file": path.name, "sha256": hashlib.sha256(path.read_bytes()).hexdigest(), "bytes": path.stat().st_size}
    provenance.update({name: origin.get(name) for name in ["etag", "last_modified"]})
    origin_path.write_text(json.dumps(provenance) + "\n")
    return provenance


def csv_rows(archive, filename):
    return csv.DictReader(io.TextIOWrapper(archive.open(filename), encoding="utf-8-sig"))


def production(archive_path, category):
    """서로 배타적인 원본 관측 단위만 합산합니다. 단위·중복 검증 실패 시 생성 중단."""
    with zipfile.ZipFile(archive_path) as archive:
        filename = f"{category}_Quantity.csv"
        latest = max(int(row["PERIOD"]) for row in csv_rows(archive, filename))
        countries = {r["UN_Code"]: r["Name_En"] for r in csv_rows(archive, "CL_FI_COUNTRY_GROUPS.csv")}
        areas = {r["Code"] for r in csv_rows(archive, "CL_FI_WATERAREA_GROUPS.csv")}
        units = {r["Code"]: r for r in csv_rows(archive, "FSJ_UNIT.csv")}
        assert units["Q_tlw"]["Multiplier"] == "1" and units["Q_tlw"]["Unit"] == "t"
        observations = set()
        totals = collections.defaultdict(lambda: collections.defaultdict(lambda: collections.defaultdict(Decimal)))
        flags = collections.defaultdict(lambda: collections.defaultdict(collections.Counter))
        missing = collections.defaultdict(lambda: collections.defaultdict(int))
        excluded_units = collections.Counter()
        for row in csv_rows(archive, filename):
            year = int(row["PERIOD"])
            if year < latest - 9:
                continue
            code, country, area = row["SPECIES.ALPHA_3_CODE"], row["COUNTRY.UN_CODE"], row["AREA.CODE"]
            if row["MEASURE"] != "Q_tlw":
                excluded_units[row["MEASURE"]] += 1
                continue
            if country not in countries or area not in areas:
                raise ValueError(f"Unknown country/area code: {country}/{area}")
            if re.search(r"\b(?:world|total|all countries)\b", countries[country], re.I):
                raise ValueError("Aggregate country found; refusing to double count")
            environment = row.get("ENVIRONMENT.ALPHA_2_CODE", "")
            if category == "Aquaculture" and environment not in {"IN", "MA", "BW"}:
                raise ValueError(f"Unexpected aquaculture environment {environment}")
            observation = (code, country, area, environment, year, row["MEASURE"])
            if observation in observations:
                raise ValueError(f"Duplicate observation {observation}")
            observations.add(observation)
            flag = row.get("STATUS", "")
            flags[code][year][flag] += 1
            try:
                value = Decimal(row["VALUE"])
                if not value.is_finite() or value < 0:
                    raise InvalidOperation
            except (InvalidOperation, ValueError):
                missing[code][year] += 1
                continue
            totals[code][year][country] += value
        output = {}
        for code, years in totals.items():
            year = max(years)
            selected = years[year]
            top = sorted(selected.items(), key=lambda item: (-item[1], item[0]))[:5]
            output[code] = {
                "year": year, "dataset_latest_year": latest,
                "world": float(sum(selected.values())),
                "korea": float(selected["410"]) if "410" in selected else None,
                "korea_status": "reported" if "410" in selected else "not_reported",
                "top": [{"country": countries[c], "country_code": c, "t": float(v)} for c, v in top],
                "series": [{"year": y, "t": float(sum(years[y].values())), "missing_rows": missing[code][y], "flags": dict(sorted(flags[code][y].items()))} for y in sorted(years)],
                "unit": "tonnes live weight", "measure_code": "Q_tlw",
                "aggregation": "sum of reported country/area/environment observations for this ASFIS species code only",
                "reported_countries": len(selected), "missing_rows": missing[code][year],
                "flags": dict(sorted(flags[code][year].items())),
            }
        return output, {"latest_year": latest, "retained_from_year": latest - 9, "excluded_other_unit_rows": dict(excluded_units), "species_codes": len(output), "duplicate_observations": 0}


def row_dicts(connection, path, columns, where=""):
    available = {r[0] for r in connection.execute("DESCRIBE SELECT * FROM read_parquet(?)", [str(path)]).fetchall()}
    selected = [c for c in columns if c in available]
    sql = "SELECT " + ",".join('"' + c + '"' for c in selected) + " FROM read_parquet(?) " + where
    for row in connection.execute(sql, [str(path)]).fetchall():
        yield dict(zip(selected, row))


def clean(value):
    if value is None:
        return None
    if isinstance(value, str):
        return value.strip() or None
    if isinstance(value, float):
        # Parquet float32 변환 흔적만 정리하며 실제 자료보다 정밀한 소수를 만들지 않습니다.
        return float(format(value, ".7g"))
    if isinstance(value, (datetime.date, datetime.datetime)):
        return value.isoformat()
    return value


def fishbase(connection, source_dir, prefix, version, index):
    species_columns = ["SpecCode", "Genus", "Species", "Author", "FBname", "SpeciesRefNo", "Fresh", "Brack", "Saltwater", "DemersPelag", "AnaCat", "MigratRef", "DepthRangeShallow", "DepthRangeDeep", "DepthRangeRef", "Length", "LTypeMaxM", "MaxLengthRef"]
    stock_columns = ["StockCode", "SpecCode", "Level", "TempMin", "TempMax", "TempRef", "EnvTemp", "IUCN_Code", "IUCN_DateAssessed", "IUCN_ID", "StocksRefNo", "Northernmost", "NorthSouthN", "Southermost", "NorthSouthS", "BoundingRef"]
    ecology_columns = ["SpecCode", "StockCode", "FeedingType", "FeedingTypeRef", "DietTroph", "DietRef", "EcologyRefNo"]
    stocks = collections.defaultdict(list)
    for row in row_dicts(connection, source_dir / f"{prefix}_stocks.parquet", stock_columns, "WHERE lower(Level)='species in general'"):
        stocks[row["SpecCode"]].append(row)
    ecology = collections.defaultdict(list)
    for row in row_dicts(connection, source_dir / f"{prefix}_ecology.parquet", ecology_columns):
        ecology[(row["SpecCode"], row["StockCode"])].append(row)
    db = "FishBase" if prefix == "fb" else "SeaLifeBase"
    host = "www.fishbase.se" if prefix == "fb" else "www.sealifebase.org"
    count = 0
    for sp in row_dicts(connection, source_dir / f"{prefix}_species.parquet", species_columns):
        name = f"{sp['Genus']} {sp['Species']}"
        if not binomial(name):
            continue
        code = sp["SpecCode"]
        candidates = stocks.get(code, [])
        stock = candidates[0] if len(candidates) == 1 else {}
        ecos = ecology.get((code, stock.get("StockCode")), [])
        eco = ecos[0] if len(ecos) == 1 else {}
        values = {
            "db": db, "version": version, "spec_code": code, "scientific_name": name,
            "authority": sp.get("Author"), "common_name": sp.get("FBname"),
            "habitat_type": [label for field, label in [("Fresh", "freshwater"), ("Brack", "brackish"), ("Saltwater", "marine")] if sp.get(field) in [1, True]],
            "life_mode": sp.get("DemersPelag"), "migration": sp.get("AnaCat"),
            "depth_range": [sp.get("DepthRangeShallow"), sp.get("DepthRangeDeep")],
            "max_length_cm": sp.get("Length"), "max_length_type": sp.get("LTypeMaxM"),
            "climate_zone": stock.get("EnvTemp"), "temp_min": stock.get("TempMin"), "temp_max": stock.get("TempMax"),
            "iucn_status": stock.get("IUCN_Code"), "iucn_assessed": stock.get("IUCN_DateAssessed"),
            "feeding_type": eco.get("FeedingType"), "trophic_level": eco.get("DietTroph"), "trophic_basis": "DietTroph" if eco.get("DietTroph") is not None else None,
            "stock_code": stock.get("StockCode"), "stock_level": stock.get("Level"),
            "url": f"https://{host}/summary/{code}",
            "source_references": {"species": sp.get("SpeciesRefNo"), "depth": sp.get("DepthRangeRef"), "length": sp.get("MaxLengthRef"), "stock": stock.get("StocksRefNo"), "temperature": stock.get("TempRef"), "ecology": eco.get("EcologyRefNo"), "feeding": eco.get("FeedingTypeRef"), "trophic": eco.get("DietRef")},
            "match": "exact scientific name", "license": "CC BY-NC 4.0",
        }
        if all(v is None for v in values["depth_range"]):
            values.pop("depth_range")
        if stock.get("Northernmost") is not None or stock.get("Southermost") is not None:
            values["latitude_range"] = f"{stock.get('Northernmost', '')}{stock.get('NorthSouthN', '')} – {stock.get('Southermost', '')}{stock.get('NorthSouthS', '')}"
        if len(candidates) != 1 or len(ecos) > 1:
            values["note"] = "종 전체를 대표하는 단일 stock/ecology 기록이 없는 필드는 비워 두었습니다. 지역·양식 계통 자료를 임의 선택하지 않았습니다."
        values = {k: clean(v) if not isinstance(v, (dict, list)) else v for k, v in values.items() if v is not None}
        values["source_references"] = {k: v for k, v in values["source_references"].items() if v is not None}
        index[key(name)].setdefault("fishbase", []).append(values)
        count += 1
    return count


def main():
    import duckdb

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-dir", type=pathlib.Path, default=BASE / "local-data/reference-source/current")
    parser.add_argument("--output-dir", type=pathlib.Path, default=BASE / "server/data/reference")
    parser.add_argument("--fishbase-version", default="26.06")
    parser.add_argument("--fao-version", default="2026.1.0")
    parser.add_argument("--sealifebase-version")
    parser.add_argument("--capture-version")
    parser.add_argument("--aquaculture-version")
    parser.add_argument("--versions-from", type=pathlib.Path, help="공식 목록 확인 계획 JSON을 사용합니다.")
    parser.add_argument("--refresh", action="store_true", help="버전 고정 원본도 다시 다운로드")
    args = parser.parse_args()
    update_plan = None
    if args.versions_from:
        update_plan = json.loads(args.versions_from.read_text())
        latest = update_plan["latest"]
        if not all(latest[k]["status"] == "ok" for k in ["fishbase", "sealifebase", "production", "asfis"]):
            parser.error("Official source version check did not succeed")
        args.fishbase_version = latest["fishbase"]["version"]
        args.sealifebase_version = latest["sealifebase"]["version"]
        args.capture_version = latest["production"]["capture"]
        args.aquaculture_version = latest["production"]["aquaculture"]
    args.sealifebase_version = args.sealifebase_version or args.fishbase_version
    args.capture_version = args.capture_version or args.fao_version
    args.aquaculture_version = args.aquaculture_version or args.fao_version
    if not all(re.fullmatch(r"\d{2}\.\d{2}", v) for v in [args.fishbase_version, args.sealifebase_version]) or not all(re.fullmatch(r"\d{4}\.\d+\.\d+", v) for v in [args.capture_version, args.aquaculture_version]):
        parser.error("Invalid dataset version")
    args.fao_version = args.capture_version if args.capture_version == args.aquaculture_version else f"Capture {args.capture_version}; Aquaculture {args.aquaculture_version}"
    database_versions = {"fb": args.fishbase_version, "slb": args.sealifebase_version}
    production_versions = {"Capture": args.capture_version, "Aquaculture": args.aquaculture_version}
    sources = []
    for db in ["fb", "slb"]:
        for table in ["species", "stocks", "ecology"]:
            url = f"https://data.source.coop/cboettig/fishbase/{db}/v{database_versions[db]}/parquet/{table}.parquet"
            sources.append(download(url, args.source_dir / f"{db}_{table}.parquet", args.refresh))
    for category in ["Capture", "Aquaculture"]:
        filename = f"{category}_{production_versions[category]}.zip"
        sources.append(download(f"https://www.fao.org/fishery/static/Data/{filename}", args.source_dir / filename, args.refresh))
    sources.append(download("https://www.fao.org/fishery/static/ASFIS/ASFIS_sp.zip", args.source_dir / "ASFIS_current.zip", args.refresh))
    if update_plan:
        for source in sources:
            expected = next((item for item in update_plan["sources"] if item["file"] == source["file"]), None)
            if not expected or expected["url"] != source["url"]:
                raise ValueError("Downloaded source does not match the official update plan")
            if expected.get("etag") and source.get("etag") and expected["etag"] != source["etag"]:
                raise ValueError("Source changed between metadata check and download; check again")
    index = collections.defaultdict(dict)
    connection = duckdb.connect()
    connection.execute("SET memory_limit='192MB'")
    connection.execute("SET threads=1")
    counts = {prefix: fishbase(connection, args.source_dir, prefix, database_versions[prefix], index) for prefix in ["fb", "slb"]}
    capture, capture_meta = production(args.source_dir / f"Capture_{args.capture_version}.zip", "Capture")
    aquaculture, aqua_meta = production(args.source_dir / f"Aquaculture_{args.aquaculture_version}.zip", "Aquaculture")
    with zipfile.ZipFile(args.source_dir / "ASFIS_current.zip") as archive:
        names = [n for n in archive.namelist() if n.endswith(".csv")]
        if len(names) != 1:
            raise ValueError("Expected one ASFIS CSV")
        asfis_version = names[0].removeprefix("ASFIS_sp_").removesuffix(".csv")
        if update_plan and asfis_version != update_plan["latest"]["asfis"]["version"]:
            raise ValueError("ASFIS changed between metadata check and download; retry with a new update plan")
        asfis_count = 0
        for row in csv_rows(archive, names[0]):
            name = row["Scientific_Name"]
            if not binomial(name):
                continue
            code = row["Alpha3_Code"]
            index[key(name)].setdefault("fao", []).append({"asfis_code": code, "asfis_name": name, "asfis_en": row["English_name"], "asfis_version": asfis_version, "production_version": args.fao_version, "match": "exact scientific name", "capture": capture.get(code), "aquaculture": aquaculture.get(code), "production_unit": "tonnes live weight (Q_tlw)", "source": f"FAO FishStat {args.fao_version}; ASFIS {asfis_version}", "url": "https://www.fao.org/fishery/en/collection/global_production", "license": "CC BY 4.0 + FAO statistical database terms", "note": "종 코드에 직접 보고된 국가·수역·환경별 수량만 합산했습니다. 속·과·혼합종 NEI 생산량은 배분하지 않았습니다. 미보고는 0이 아니며 합계는 보고값 기준입니다."})
            asfis_count += 1
    args.output_dir.mkdir(parents=True, exist_ok=True)
    shards = {format(i, "x"): {} for i in range(16)}
    for name in sorted(index):
        shard = hashlib.sha256(name.encode()).hexdigest()[0]
        shards[shard][name] = index[name]
    shard_meta = {}
    for shard, records in shards.items():
        payload = json.dumps(records, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
        if len(payload) > 16 * 1024 * 1024:
            raise ValueError("Reference shard exceeds the Render runtime memory bound")
        compressed = gzip.compress(payload, compresslevel=9, mtime=0)
        filename = f"references-{shard}.json.gz"
        (args.output_dir / filename).write_bytes(compressed)
        shard_meta[shard] = {"file": filename, "bytes": len(compressed), "uncompressed_bytes": len(payload), "records": len(records), "sha256": hashlib.sha256(compressed).hexdigest()}
    manifest = {"schema_version": 1, "generated_at": datetime.datetime.now(datetime.timezone.utc).isoformat(), "fishbase_version": args.fishbase_version, "fao_version": args.fao_version, "asfis_version": asfis_version, "record_counts": {**counts, "asfis": asfis_count, "unique_names": len(index)}, "production": {"capture": capture_meta, "aquaculture": aqua_meta}, "sources": sources, "licenses": {"FishBase": {"name": "CC BY-NC 4.0", "url": FB_TERMS}, "SeaLifeBase": {"name": "CC BY-NC 4.0", "url": SLB_TERMS}, "FAO": {"name": "CC BY 4.0 + FAO statistical database terms", "url": FAO_TERMS}}, "modifications": "Selected structured fields, exact species names, species-in-general stocks only, last 10 reported years aggregated without overlapping species codes; no photographs, source descriptions or paper contents.", "shards": shard_meta}
    manifest.update({"sealifebase_version": args.sealifebase_version, "capture_version": args.capture_version, "aquaculture_version": args.aquaculture_version})
    if update_plan:
        manifest["latest_check"] = {"checked_at": update_plan["checked_at"], "latest": update_plan["latest"]}
    (args.output_dir / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps({"records": manifest["record_counts"], "compressed_bytes": sum(v["bytes"] for v in shard_meta.values()), "production": manifest["production"]}, ensure_ascii=False))


if __name__ == "__main__":
    main()
