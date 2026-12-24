# 외부 DB 연결과 결과 해석

이 문서는 2026-12-24에 구현·확인한 연결 범위를 설명합니다. PDF 추출값은 외부 조회값으로 덮어쓰지 않습니다. 외부 API는 Render에서 호출하며, 응답에는 조회일시·조회어·출처 URL·상태를 남깁니다. API 인증값은 출처 URL·내보내기·오류 응답에 포함하지 않습니다.

물질명과 subtype 중 더 짧은 분류명을 무조건 우선하지 않습니다. 예를 들어 원문 `microcystin-LR`를 `microcystin`으로 축약해 CAS를 확정하지 않습니다. 두 필드의 전체 이름 토큰 관계가 명확할 때만 더 구체적인 염·수화물 이름을 사용하며, 변이체·염 이름이 상충하면 후보와 확인 필요 상태를 남깁니다. 기존 조회 사본은 자동 수정하지 않으므로 이전 결과에는 외부 DB 재조회가 필요합니다.

## Render 설정

Render 서비스의 **Environment**에 다음 이름으로 등록합니다. GitHub Pages, `config.js`, GitHub 저장소에는 실제 값을 넣지 않습니다. 로컬 개발 때만 `.env.example`을 `.env`로 복사합니다. 운영 대시보드를 쓰는 사용자의 컴퓨터에는 `.env`가 필요하지 않습니다.

| 환경 변수                | 용도                                    |
| ------------------------ | --------------------------------------- |
| `KECO_API_KEY`           | 한국환경공단 화학물질 정보              |
| `KOSHA_API_KEY`          | 안전보건공단 MSDS                       |
| `KOSIS_API_KEY`          | 어업 통계표 카탈로그·품종군 생산량      |
| `LAW_API_OC`             | 법제처 국가법령정보센터 고시 조회       |
| `KOSIS_SPECIES_MAP_JSON` | 선택 설정: 검토된 학명-통계표 분류 매핑 |

키는 각 발급 기관에만 전송합니다. 공공데이터포털의 인코딩 키와 디코딩 키를 둘 다 입력할 수 있으며, 요청 때 이중 인코딩하지 않습니다. 법령 API의 `OC`도 서버에서만 사용합니다. 제공받은 TXT의 Claude MCP 설치 명령은 이 서비스에 필요하지 않습니다.

## 실제 조회 범위

| 공급자                   | 연결 방식과 제공 정보                                                                     | 주의할 구분                                                            |
| ------------------------ | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| PubChem                  | 원문 CAS 조회. CAS 미보고 시 물질명 조회 후 정확한 동의어·유일한 유효 CAS 재확인          | 외부 CAS를 논문 보고 CAS로 바꾸지 않음. 제형·입자 크기 확인은 별도     |
| KECO                     | CAS 검색으로 물질분류·함량·용도·예외·고시일 조회                                          | 동일 CAS에 여러 입자 형태가 나오면 `ambiguous`; 규제 조건을 모두 보존  |
| KOSHA                    | CAS 목록 조회 후 유해성(02), 생태독성(12), 법적 규제현황(15)                              | 참고용 MSDS이며 제조·수입자 문서나 법적 판단을 대체하지 않음           |
| PubChem GHS              | CID의 GHS 주석과 ECHA 등 원출처·이용조건                                                  | ECHA C&L 신고 유해성과 EU 금지·허가·제한 여부는 다름                   |
| PubChem 공급처           | CID에 연결된 공급자 기탁 제품 목록                                                        | 현재 재고·가격·순도·구매 권장 여부는 조회하지 않음                     |
| WoRMS                    | 정확한 학명, 유효 학명, AphiaID, 분류, 해수/기수/담수 구분                                | 불분명한 이름·복수 후보는 자동으로 확정하지 않음                       |
| GBIF                     | 정확한 학명 및 WoRMS 교차 확인, 공개 관측자료 건수                                        | 퍼지 매칭·충돌·동명이종은 `ambiguous`. 관측건수는 생산량/개체수 아님   |
| OBIS                     | 확인한 AphiaID로 관측건수·자료집 수·연도 범위 조회                                        | 0건은 해당 생물의 부재를 뜻하지 않음                                   |
| GBIF 사진                | 정확한 종 식별자와 사진별 CC BY/CC0 이용조건을 확인한 공개 사진                           | 논문 시험 개체의 사진이 아님. 저작자·라이선스·원출처 보존              |
| KOSIS                    | 어업생산동향조사 품종군 연간 생산량 API 및 공식 CSV 예비자료                              | 품종군과 단일 종을 구분. 미검토 학명은 연결하지 않음                   |
| 국가법령정보센터         | 기존 고시 4종의 현행 제목·발령일·시행일·원문 링크 조회                                    | 고시 존재/현행 여부가 해당 물질의 규제 적용 판정은 아님                |
| FishBase·SeaLifeBase·FAO | 공식 파일에서 생성한 배포 인덱스와 런타임 최신판 확인. GitHub Actions의 파일 갱신         | 실제 값은 배포된 판 기준이며 매 요청 원본 전체를 받지 않음             |
| EU REACH·CLP             | CELLAR 공식 API로 받은 법령 XML의 CAS 인덱스. Annex XIV/XVII·CLP VI 및 Entry 78 일반 조항 | 출처·통합본 날짜·조건·예외를 제공하며 제품별 규제 적용을 판정하지 않음 |
| ECHA SVHC Candidate List | 공식 목록·내보내기 링크와 수동 확인 필요 상태                                             | 현재 자동 수집·인덱스 조회 미완료. REACH/CLP 법령 연결과 구분          |
| 기존 국내 규제목록       | 확인된 CAS의 `kr_reg.json` 기록을 외부 조회 저장 시 논문별 사본으로 보관                  | KECO 실시간 응답과 별도 카드·`KR reference` 시트로 표시                |

키가 필요한 4개 기관은 키 등록 여부와 실제 조회 성공 여부를 별도로 관리합니다. `configured`는 설정이 있다는 뜻이며, 자료가 조회되었다는 뜻은 아닙니다.

물질 식별은 논문에 보고된 유효 CAS를 우선합니다. CAS 미보고 시 구체적인 화학 형태가 `subtype`에 있으면 그 이름의 PubChem 동의어와 유일한 유효 CAS를 확인합니다. 산화수 괄호 주변 공백만 정규화하며 염·수화물·이성질체 표기를 제거하지 않습니다. 불명확한 염·혼합물·입자 형태는 추측하지 않고, 세부 형태 조회가 실패해도 일반 원소명으로 대체하지 않습니다. 범주만 표시한 subtype은 물질 식별어로 사용하지 않습니다. 결과에는 일반명·세부 형태·실제 조회어·식별 근거를 보존하고, 같은 일반명에 다른 형태가 있으면 각각 별도 키로 저장합니다. 외부 화학 형태의 식별은 논문 농도의 원소 질량과 화합물 질량을 자동 변환한다는 뜻이 아닙니다.

## 상태와 원문 보존

- `ok`: 요청 범위에서 응답·대응 조건 확인.
- `notfound`: 정상 조회했으나 일치 자료 없음. 안전/미규제/생물 부재를 뜻하지 않음.
- `ambiguous`: 복수 후보, 동명이종, DB 간 충돌, 조건별 물질 형태 등으로 자동 단일 연결 불가.
- `not_configured`: 키 또는 검토된 종별 통계 매핑이 없음.
- `error`: HTTP/API 인증 오류, 응답 형식 오류, 시간 초과 등. 자료 없음과 구분.
- `skipped`: 유효한 조회 식별자가 없어 후속 조회 생략.
- `unsupported`: 해당 공급자가 원하는 조회를 제공하지 않거나 현재 구현하지 않은 범위.
- `manual_check_required`: 자동 수집하지 못한 Candidate List 등에서 공식 원문 확인이 필요한 상태. 미등재 판정이 아님.

KOSHA의 일부 섹션만 실패하면 `partial: true`와 섹션별 상태를 남깁니다. KOSIS 내수면 어법 자료의 부분 실패는 `method_status`·`method_partial`로 구분합니다. KOSIS의 `status=ok`라도 `source_mode=official_csv_snapshot`이면 실시간 조회 성공이 아니라 날짜가 표시된 예비자료이며 `live_status`를 함께 확인해야 합니다. KECO의 함량·예외·발효 조건을 생략하여 단순 위험 점수로 바꾸지 않습니다. 논문 결과, 물질의 유해성, 법적 규제, 관측자료, 생산 통계는 서로 다른 자료입니다.

## KOSIS 품종군 매핑

공식 `DT_1EW0004`/`DT_1EW0005`의 분류를 대조한 틸라피아·조피볼락·흰다리새우·넙치류·송어류·굴류·잉어/비단잉어·뱀장어 연결을 기본 제공합니다. 키 외 별도 매핑 설정 없이 최근 3개 연간 자료를 조회합니다. 모든 결과는 품종군 집계이며 단일 종 생산량으로 표시하지 않습니다. API 실패 시 공식 2025년 CSV 예비자료를 날짜와 실패 상태를 함께 표시해 제공합니다.

[코드·근거 출처·집계 범위·반환 필드·CSV 갱신 방법](kosis-fisheries.md)을 확인하세요. 추가 종은 공식 학명·국명 근거와 분류 코드를 검토해 기본 매핑에 추가하거나 `KOSIS_SPECIES_MAP_JSON`으로 운영자가 지정할 수 있습니다. 미검토 학명을 유사한 품종에 자동 연결하지 않습니다.

## 무료 연결 점검에서 확인한 결과

2026-12-24 KST에 무료 공식 API만 이용해 다음을 확인했습니다. 이는 추출 정확도에 대한 정답 평가가 아니라 연결 기능 검증입니다.

- `Microcystin-LA`: PubChem CID `6437382`, 정확 동의어 및 유일한 유효 CAS `96180-79-9` 확인. 논문 CAS의 `NR`은 유지합니다.
- 이 CAS의 KECO/KOSHA 결과는 정상 응답의 `notfound`입니다. 키 미설정이나 연결 실패와 다릅니다.
- 동일 물질의 PubChem GHS는 ECHA C&L 정보를 원출처로 제공하며, 공급처 제품 참조도 제공했습니다.
- `Oreochromis niloticus`: WoRMS AphiaID `293639`, GBIF 식별자 `4285694`가 일치했고 GBIF·OBIS 관측 통계와 사진 라이선스를 확인했습니다.
- 납 `7439-92-1` 대조군: KOSHA 세 섹션 성공. KECO는 입자 크기 조건이 다른 두 자료를 반환하므로 단일 규제값으로 합치지 않습니다.
- 기존 고시 4종의 현행 메타데이터와 KOSIS 품종군의 연간 생산량 API 연결을 확인했습니다.
- 배포 서버에서도 물질·학명 입력의 외부 조회를 확인했습니다. 응답 상태 집계와 자동 갱신 작업의 실제 확인 범위는 [연결 현황](connection-status.md#배포와-검증-범위)을 따릅니다.

조회 건수·최신 버전은 이후 바뀔 수 있으므로 논문 비교 실험에는 각 실행에서 내려받은 JSON의 조회일시와 출처를 함께 보관해야 합니다. 여러 모델 결과가 같다는 것만으로 추출 정확성을 입증할 수 없으며, 원문에 근거한 별도 정답/검토 집합이 필요합니다.

## 저장·호출 제한

논문 PDF와 추출 결과를 별도 백엔드 DB에 저장하지 않습니다. 외부 공개 API 응답만 프로세스 메모리에 최대 24시간 캐시하며, 최대 1,000건/총 32 MiB로 제한하고 재시작하면 사라집니다. 개별 응답 크기와 시간 제한(기본 1 MiB/12초), 호출 간격(250ms)을 적용하며 자동 재시도하지 않습니다. 호출 전체 제한은 서버의 요청 시간 제한을 따릅니다. 키를 가진 요청의 리디렉션은 차단합니다.

## 자료 갱신과 논문별 보존

런타임 API는 조회 시점의 응답을 가져오며 서버 메모리 캐시가 적용됩니다. FishBase·SeaLifeBase·FAO와 EU 법령은 공식 원본을 내려받아 생성한 **배포 파일**을 조회합니다. GitHub Actions가 일간/주간으로 원본 변경을 확인해 검증 후 해당 공개 파일을 커밋하며, 운영 서버에 반영하려면 그 커밋을 Render에 배포해야 합니다. 현재 서비스는 [자동 배포가 지원되지 않는 Public Git Repository URL 방식](https://render.com/docs/deploys)이므로 **Manual Deploy → Deploy latest commit** 후 `/api/health`의 실행 커밋을 확인합니다. 화면의 `On Commit` 선택만으로 데이터가 자동 반영된다고 해석하지 않습니다. [해외 참조자료](reference-data.md)와 [EU 법령 갱신](echa-integration.md)의 실행·배포 구분을 확인하세요.

브라우저의 논문별 `external_snapshot`은 사용자가 다시 외부 조회를 실행할 때 갱신합니다. 다른 논문 조회나 서버 데이터 갱신으로 기존 논문의 결과를 바꾸지 않습니다. 기존 국내 `kr_reg.json`의 사본은 확인된 CAS에 대해서만 함께 저장하며, 이미 있는 조회본에 누락된 자료를 자동 보충하지 않습니다. KOSIS 예비 CSV와 `kr_reg.json` 파일은 현재 정기 자동 갱신 대상이 아닙니다.

## 남은 제한

- EU REACH Annex XIV/XVII·CLP Annex VI는 공식 CELLAR 법령 스냅샷으로 연결되어 있습니다. 실시간 법률 판정 API는 아니며, 명시적 CAS가 없는 포괄 물질군·혼합물·형태·용도별 적용과 다른 법령까지 자동 판정하지 않습니다. PubChem의 ECHA 출처 GHS와도 구분합니다.
- ECHA SVHC Candidate List는 공식 파일 제공을 확인했지만 직접 접근의 HTTP 403 등으로 자동 수집을 완료하지 못했습니다. 공식 링크와 `manual_check_required` 상태를 제공하며, 원문 파일·재사용 조건을 확인하는 수동 작업이 남습니다.
- KOSIS는 검토된 품종군의 생산량을 제공합니다. 미검토 학명은 시계열을 추측 연결하지 않으며 품종군을 단일 종의 생산량으로 표시하지 않습니다.
- 판매처 가격·실시간 재고는 미연결입니다. 사진은 최대 10개 공개 관측자료 중 정확한 종·이용조건이 확인된 항목만 채택하므로 모든 종에서 확보되지 않습니다.
- 정상 조회의 `notfound`, 인증·시간 초과 등의 `error`, 미설정, 수동 확인 필요는 서로 다릅니다. 어느 상태도 안전·미규제의 증거가 아닙니다.

## 공식 문서

- [한국환경공단 화학물질 API](https://www.data.go.kr/data/15149420/openapi.do): `ncissbstn/chemSbstnList`, CAS 검색 구분 `2`.
- [안전보건공단 MSDS API](https://www.data.go.kr/data/15157612/openapi.do): `msdschem1/getChemList001`, CAS 검색 구분 `1`, 상세 섹션 조회.
- [PubChem PUG REST](https://pubchem.ncbi.nlm.nih.gov/docs/pug-rest), [PUG View](https://pubchem.ncbi.nlm.nih.gov/docs/pug-view), [ECHA 이용조건](https://echa.europa.eu/legal-notice).
- [WoRMS REST](https://www.marinespecies.org/rest/), [GBIF API](https://techdocs.gbif.org/en/openapi/), [OBIS API](https://api.obis.org/).
- [KOSIS 통계자료](https://kosis.kr/openapi/devGuide/devGuide_0201List.do), [KOSIS 통합검색](https://kosis.kr/openapi/devGuide/devGuide_0701List.do).
- [국가법령정보 공동활용](https://open.law.go.kr/LSO/openApi/guideList.do): 행정규칙 목록 조회 `lawSearch.do?target=admrul`.
- [CELLAR 공개 API](https://op.europa.eu/en/web/cellar/cellar-data/publications), [EUR-Lex 기계 판독 형식](https://eur-lex.europa.eu/content/tools/Retrieval_machine-readable_formats.pdf), [ECHA Candidate List](https://echa.europa.eu/candidate-list-table).
- [rOpenSci FishBase 연결 방식 변경 안내](https://github.com/ropensci/fishbaseapi): 기존 REST 서비스 폐기와 Parquet/S3 접근 방식.
