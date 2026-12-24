# EU 법령·ECHA 자료 연결

2026-12-24 조사에서 ECHA 사이트의 직접 요청은 HTTP 403으로 거절됐다. 접근 제한은 우회하지 않았다. EU가 문서 재사용용으로 제공하는 **CELLAR 공개 API**에서는 날짜가 지정된 REACH·CLP XML을 실제 다운로드했고 서버 참조 스냅샷을 생성했다. API 키·유료 서비스는 필요하지 않다. 사용자 논문·추출 결과를 서버에 저장하는 기능이 아니다.

## 제공 범위

| 자료                  | 연결                       | 범위                                                                             |
| --------------------- | -------------------------- | -------------------------------------------------------------------------------- |
| REACH Annex XIV       | EUR-Lex/CELLAR 원문 스냅샷 | 명시적 CAS 53개 행. 신청 마감·sunset date·면제 용도 보존                         |
| REACH Annex XVII      | 동일                       | 명시적 CAS 1,908개 행. 본표, CMR 부록 1–6, azo 부록 8–9, 농도 부록 12–13         |
| CLP Annex VI Table 3  | 동일                       | 명시적 CAS 3,839개 행. 분류·표시·농도 한계·M-factor·ATE·주석 정의                |
| 미세플라스틱 Entry 78 | 일반 조항 별도 조회        | 조건 전체와 분해성·용해성 Appendix 15·16. 고분자 CAS로 규제 적용을 판정하지 않음 |
| ECHA Candidate List   | 공식 링크·상태             | 공식 CSV 등 존재 확인. 현재 자동 수집/복제는 하지 않음                           |

총 5,800개 참조 행, 서로 다른 유효 CAS 4,293개다. 동일 CAS의 물질 형태를 합치지 않는다. 납 7439-92-1의 경우 분말 `<1 mm`와 큰 입자 `≥1 mm` CLP 행을 각각 반환한다. 행 수는 전체 규제 물질 수가 아니다.

통합본은 REACH **02006R1907-20260622**, CLP **02008R1272-20260701**이다. 통합본 기준일과 다운로드일을 구분한다. 통합본은 정보 제공용이며 실제 법적 효력은 Official Journal의 원문·개정문에서 확인해야 한다. [REACH 원문](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:02006R1907-20260622), [CLP 원문](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:02008R1272-20260701)

## Candidate List 및 전달받은 ZIP 확인

전달받은 수집자료 ZIP의 전체 목록을 확인했다. FAO CSV/ZIP, FishBase/SeaLifeBase Parquet, NCIS 국내 CSV/JSON, 국내 고시 XML이 있으며 **ECHA Candidate List·Annex XIV·Annex XVII·CLP 원본 또는 추출본은 없다**. 따라서 전달자료에서 Candidate List 날짜·출처를 검증하여 재활용할 파일은 발견되지 않았다.

[Candidate List 공식 페이지](https://echa.europa.eu/candidate-list-table)는 XLS/CSV/XML 내보내기를 제공한다. 갱신 파일을 직접 받는 경로는 해당 페이지에서 검색 필터를 지우고 **Export search results to → CSV/XML**을 선택하는 것이다. 날짜·원본 URL·전체/필터 결과 여부를 함께 보존해야 한다. 그룹과 수화물은 표의 CAS만으로 범위가 닫히지 않는다.

[SCIP Candidate List package](https://echa.europa.eu/candidate-list-package)에는 참조물질 CSV와 IUCLID 패키지가 있다. 이 참조 패키지를 법적 Candidate List 전체와 동일하게 취급하지 않는다. 현재 공식 페이지가 403을 반환하므로 이 실행에서는 파일을 받지 못했다. 수동 다운로드나 기관이 이미 확보한 원본의 활용 가능성은 남아 있다. `manual_check_required`는 미조회 상태이지 비규제라는 뜻이 아니다.

[ECHA legal notice](https://echa.europa.eu/legal-notice)는 일반 자료와 데이터베이스 전체·상당 부분의 복제를 구분하고, 연구 목적 텍스트·데이터 마이닝 예외의 요건도 명시한다. 연구기관의 요건 충족 여부나 공개 웹앱 재배포 권한을 이 도구가 판정하지 않는다. 별도 사용자 승인 절차를 만든 것은 아니다. 기술적 접근 실패와 자료 재사용 조건 검토를 각각 기록했다.

[ECHA CLP Excel 안내](https://echa.europa.eu/information-on-chemicals/annex-vi-to-clp)는 Excel을 편의용 비공식 자료로 설명하며 재생산 제한도 명시한다. 그 파일을 배포하지 않고 EU 법령 XML을 이용했다. [C&L Inventory 안내](https://echa.europa.eu/en/regulations/clp/cl-inventory)도 조화분류와 기업 신고를 구분하므로 PubChem GHS 신고와 이 모듈의 법령 참조를 합치면 안 된다.

## 통합 API

```js
import { echaLookup } from "./server/providers-echa.mjs";
const { data, lookups } = await echaLookup(cas, signal);
Object.assign(output.enrich[cas], data);
output.lookups.push(...lookups);

// CAS 미확정 미세플라스틱에도 일반 참고자료로 제시할 수 있다.
const reference = await echaLookup.generalRule("78", signal);
```

`data.eu_regulatory.lists` 키는 `reach_annex_xiv`, `reach_annex_xvii`, `clp_annex_vi`다. 각 목록은 `status`, `snapshot_version`, `consolidation_date`, `source_retrieved_at`, `records`를 가진다. 행에는 `fields`, 조건·예외·각주·연결 부록을 포함한 `full_entry_text`, `notes_definitions`, 원문 URL이 있다. 표시할 때 전문을 접는 것은 가능하지만 저장·내보내기에서 자르면 안 된다. `is_regulatory_decision=false`, `requires_manual_review=true`를 유지한다.

CAS 정확 일치는 참고 항목 연결일 뿐이다. 형태·농도·용도·예외·시행일은 사람이 확인해야 한다. CAS 미일치 `notfound`는 규제 없음이 아니다. 포괄적 물질군, 이명·수화물, 혼합물, 다른 EU 법령은 모두 해석하지 않는다. 논문 CAS와 외부 DB가 찾은 CAS는 상위 흐름에서 구분해야 한다. `generalRule` 역시 `applicability=not_assessed`다.

## 재생성 및 갱신

Python 표준 라이브러리와 curl만 필요하다. 공식 CELLAR에서 Formex XML ZIP 두 개를 받는다. [EU 기계 판독 형식 안내](https://eur-lex.europa.eu/content/tools/Retrieval_machine-readable_formats.pdf), [CELLAR 다운로드 API](https://op.europa.eu/en/web/cellar/cellar-data/publications)

```sh
# 공식 API에서 현재 UTC 날짜 이하의 최신 통합본을 찾고 갱신한다.
python3 scripts/update-echa-data.py --discover-latest

# 특정 날짜의 원문을 재현할 때는 명시적으로 지정한다.
python3 scripts/update-echa-data.py \
  --reach-celex 02006R1907-20260622 \
  --clp-celex 02008R1272-20260701

node --test tests/echa.test.mjs tests/eu-reference-updates.test.mjs tests/external-integrations.test.mjs
```

`--discover-latest`는 [CELLAR 공식 SPARQL 인터페이스](https://op.europa.eu/en/web/cellar/cellar-data)의 `resource_legal_id_celex`와 `work_date_document`를 조회한다. `02006R1907-YYYYMMDD`, `02008R1272-YYYYMMDD` 형식만 허용하며 현재 UTC 날짜 이하의 가장 최근 통합본을 고른다. HTTP 200이어도 JSON 구조·날짜가 틀리거나 결과가 잘리면 실패한다. 이미 배포된 통합본보다 오래된 결과로 자동 후퇴하지 않는다. 이 메타데이터가 모든 미통합 개정 법령을 즉시 포함한다고 보장하지는 않는다.

2026-12-24 한국 시각의 실제 공식 API 조회에서는 REACH **69개** 날짜별 통합본 중 **2026-06-22**, CLP **33개** 중 **2026-07-01**을 선택했다. CLP의 **2027-01-01·2027-02-01** 미래 통합본은 탐지하되 적용하지 않았다. 각 SPARQL 응답은 약 16 KB·8 KB이며 전체 RDF 트리를 다운로드하지 않는다. 본문 ZIP은 약 0.7 MB·7 MB다. 버전이 같아도 ZIP 해시를 검사하여 같은 CELEX의 정오표·제작본 변경을 발견한다. 변경이 없으면 공개 파일을 다시 쓰거나 재배포 커밋을 만들지 않는다.

`.github/workflows/update-eu-reference.yml`은 매주 월요일 04:41 UTC에 확인하도록 설정했다. GitHub Actions의 **Update EU legal reference data → Run workflow**로 즉시 실행할 수도 있다. 이 공개 저장소 `inuin09/FISH`의 `main`과 기본 `ubuntu-latest` runner에서만 실행하며 비공개 저장소·유료 runner에서는 실행하지 않는다. 외부 키나 유료 호스팅은 필요하지 않다. 공식 원문 검증과 회귀 테스트를 통과한 경우 `server/data/echa`만 커밋한다. Render는 이미 배포된 작은 공개 참조파일만 읽으므로 사용자 요청이나 콜드 스타트마다 원문을 다운로드하지 않는다.

2026-12-24 [수동 실행](https://github.com/inuin09/FISH/actions/runs/51514653682)은 성공했으며 원본이 같아 데이터 커밋을 만들지 않았다. 이후 변경된 파일이 커밋되면 Render에 그 커밋을 배포해야 운영 조회가 바뀐다. 현재 Render 서비스는 [공식 문서상 자동 배포 미지원인 Public Git Repository URL 방식](https://render.com/docs/deploys)이므로 **Manual Deploy → Deploy latest commit**이 필요하다. 화면의 `On Commit` 선택은 자동 반영을 보장하지 않는다. `99053e5`는 수동 배포로 확인했다. 예약 작업 구성·변경 없음 실행 성공·실제 새 데이터 배포는 구분한다. Candidate List는 이 갱신 작업의 대상이 아니다.

공개 저장소의 표준 GitHub runner 사용이 무료라는 [GitHub 요금 안내](https://docs.github.com/en/billing/concepts/product-billing/github-actions)를 확인했다. 이 워크플로는 유료 artifact·cache 저장을 사용하지 않으며 보고서는 실행 로그와 Step Summary에만 남긴다. 실제 공식 API로 재생성과 재확인을 각각 실행했고, 두 번째에는 `unchanged`로 종료되며 manifest와 압축 인덱스가 바이트 단위로 유지됨을 확인했다.

실행 결과는 `local-data/eu-reference-update.json`과 Actions 실행 로그·Step Summary에 남는다. 선택한 버전, 미래 버전 제외 목록, 확인 시각, 응답 HTTP 상태/유형, 원본 해시를 확인할 수 있다. 접근 제한·타임아웃·원문 구조 변경은 실패 사유와 함께 기록하고 기존 스냅샷을 유지한다. 같은 원본이면 마지막 성공 확인은 Actions 보고서에 남고, manifest의 생성/원본 다운로드 시각은 바꾸지 않는다. GitHub의 예약 실행 지연·비활성화나 공급자 장애 가능성이 있으므로 화면은 “실시간 최신 규제”라고 표시하지 않는다.

날짜는 다음처럼 별도로 보존한다.

| 필드                                         | 의미                                                                                                              |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `consolidation_date`                         | CELEX·CELLAR 문서 날짜·Formex `START.DATE`가 일치하는 통합본 기준일. 모든 개별 조항의 시행/적용일이라는 뜻은 아님 |
| `production_date`                            | Formex `CONSLEG.DATE`, XML 제작일                                                                                 |
| `formex_last_modification_date`              | Formex `DATE.LAST.MOD`, 문서 메타데이터의 최종 변경일                                                             |
| `amending_acts[].act_date`                   | 통합본이 참조하는 개정문·정오표의 문서 날짜                                                                       |
| `amending_acts[].oj_publication_date`        | 해당 문서의 Official Journal 발행일                                                                               |
| `version_checked_at` / `source_retrieved_at` | 버전 탐지 시각 / 파일을 가져온 시각                                                                               |

개별 조항의 발효·유예·적용일을 제작일이나 발행일에서 추정하지 않는다. 원문 행의 조건과 해당 개정문을 확인하도록 보존한다. 예를 들어 CLP 2026-07-01 통합본의 제작일은 2026-04-10이고 최종 변경 메타데이터는 2025-09-22로 서로 다르다.

## 원문 처리·검증·출처

Formex XML은 삭제 이력도 포함한다. `CLG.MDFO ACTION=DELETED` 구간을 대응 종료 ID와 함께 확인하여 제거한다. 이번 원본의 REACH 419개, CLP 925개 삭제 이력 구간을 제거했고 폐지된 CLP Table 3.2를 되살리지 않았다. 병합 셀, 각주, 위/아래 첨자, 농도 부등식 및 연결된 Appendix 조건을 보존한다. 원문에 남은 주석 중 정의가 없는 경우에는 원문 확인 필요 문구를 남긴다.

납의 입자 형태, DEHP 허가 날짜·면제, CMR의 제한·면제 부록, 미세플라스틱 시험 부록, 미일치·파일 오류·취소, 삭제 이력·병합 셀·각주를 검증한다. 자동 갱신에는 미래 통합본 제외, 날짜 불일치·잘린 응답 거절, 버전 후퇴 방지, 개정문/발행일 구분, HTTP 403 실패 로그와 기존 파일 보존 테스트를 추가했다. PubChem에 ECHA 출처의 GHS 정보가 있어도 EU 법령의 미일치를 규제 없음으로 바꾸지 않는 통합 회귀 테스트도 포함한다. 납·DEHP·포름알데히드·아크릴아미드 실제 항목도 점검했다. 제품별 법률 적용을 검증했다는 뜻은 아니다.

© European Union; source: EUR-Lex/CELLAR. 통합본은 CC BY 4.0의 출처·변경 표시를 적용했다. 변경 내용은 삭제 이력 제거, 명시적 CAS 인덱스 생성, 행 병합 복원, 텍스트·각주 연결이다. 법령 조건을 요약해 적용을 판정하지 않았다. [EUR-Lex legal notice](https://eur-lex.europa.eu/content/legal-notice/legal-notice.html), [재사용 안내](https://eur-lex.europa.eu/content/help/content/help/data-reuse/reuse-contents-eurlex-details.html)
