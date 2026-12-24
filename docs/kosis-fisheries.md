# KOSIS 국내 생산량 연결

`KOSIS_API_KEY`를 Render에 등록하면 검토된 학명에 대해 공식 OpenAPI를 조회합니다. API 문서는 [통계자료](https://kosis.kr/openapi/devGuide/devGuide_0201List.do)와 [메타데이터](https://kosis.kr/openapi/file/openApi_manual_v1.0.pdf)를 기준으로 구현했습니다. 2026-12-24에 실제 응답과 공식 CSV를 대조했습니다.

## 통계 범위

품종은 생물학적 종과 일치하지 않을 수 있습니다. 모든 기본 연결은 `scope: statistical_variety_group`, `is_species_total: false`를 반환합니다. 특히 틸라피아·송어류·넙치류·굴류·뱀장어는 논문의 단일 종 생산량으로 표시하거나 FAO의 종별 값에 합산하면 안 됩니다. 국명이 동일한 조피볼락·흰다리새우도 KOSIS의 품종 집계라는 출처 범위를 유지합니다.

| 정확 학명                               | KOSIS 품종       | 어업/품종 코드 쌍                  | 학명·국명 연결 근거                                                                                                                                                                |
| --------------------------------------- | ---------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Oreochromis niloticus                   | 틸라피아(민물돔) | `4/410015`                         | [FAO Nile tilapia](https://www.fao.org/fishery/docs/DOCUMENT/aquaculture/CulturedSpecies/file/en/en_niletilapia.htm)                                                               |
| Sebastes schlegelii                     | 조피볼락         | `1/110099`, `2/210099`             | [국립해양생물자원관](https://www.mbris.kr/pub/marine/tsearch/tsearchDetail.do?spcTxnId=270000016253)                                                                               |
| Litopenaeus vannamei / Penaeus vannamei | 흰다리새우       | `1/120223`, `2/220223`             | [국립수산과학원 연구의 KCI 서지](https://www.kci.go.kr/kciportal/landing/article.kci?arti_id=ART003028312), [FAO](https://www.fao.org/fishery/culturedspecies/Penaeus_vannamei/en) |
| Paralichthys olivaceus                  | 넙치류           | `1/110024`, `2/210024`             | [부산 수산자원연구소](https://www.busan.go.kr/fisheries/frfishpoint05)                                                                                                             |
| Oncorhynchus mykiss                     | 송어류           | `1/110120`, `2/210120`, `4/410036` | [국립해양생물자원관](https://www.mbris.kr/pub/marine/tsearch/tsearchDetail.do?spcTxnId=270000012139)                                                                               |
| Crassostrea gigas / Magallana gigas     | 굴류             | `1/130306`, `2/230306`             | [시험기준의 참굴 학명](https://www.law.go.kr/LSW/flDownload.do?bylClsCd=200201&flSeq=167092969), [변경 학명](https://www.law.go.kr/LSW/flDownload.do?flSeq=171672791)              |
| Cyprinus carpio                         | 잉어, 비단잉어   | `4/410060`, `4/410057`             | [부산 수산자원연구소](https://www.busan.go.kr/fisheries/frstudy03)                                                                                                                 |
| Anguilla japonica                       | 뱀장어           | `4/410018`                         | [부산 수산자원연구소](https://www.busan.go.kr/fisheries/frfishpoint14)                                                                                                             |

`1`은 연근해어업, `2`는 해면양식업, `4`는 내수면어업입니다. 잉어 연결은 검토한 두 품종을 각각 표시하며 향어 등을 포함한 종 전체 생산량을 계산하지 않습니다. 학명 축약·유사 문자열·미검토 이명은 자동 연결하지 않습니다. 새 학명은 `server/kosis-mappings.mjs`에서 출처와 코드 쌍을 함께 검토해 추가합니다. 운영자가 지정한 `KOSIS_SPECIES_MAP_JSON`은 기본 연결보다 우선합니다.

## API 요청과 중복 방지

- 기본 표: [DT_1EW0004 어업별 품종별 통계](https://kosis.kr/statHtml/statHtml.do?orgId=101&tblId=DT_1EW0004).
- 참고 표: [DT_1EW0005 어업별 품종별 어법별 통계](https://kosis.kr/statHtml/statHtml.do?orgId=101&tblId=DT_1EW0005). 내수면어업의 어로(`4300100`)와 양식(`4300200`)만 별도 조회합니다.
- `statisticsData.do?method=getMeta&type=ITM`에서 항목·품종명·어업명·분류 축을 확인한 후 `Param/statisticsParameterData.do?method=getList`를 호출합니다. 검토한 명칭·축이 바뀌면 실시간 값을 연결하지 않고 변경 상태를 남깁니다.
- 기본 표의 축은 C(어업), E(품종), A(행정구역), B(판매형태)입니다. 어법 표는 C/E/D(어법)/A/B입니다. 행정구역 `00=계`, 판매형태 `0=계`만 조회합니다.
- `itmId=T01`은 `생산량:계`, `prdSe=Y`, 최근 연간 시점 3개입니다. 응답은 연간을 `PRD_SE=A`로 표시합니다. 실조회 메타데이터의 연간 최종 시점은 2025년이었습니다. 월별 통계를 섞지 않습니다.
- 응답의 `UNIT_NM`은 표 공통 단위인 `톤 천원`입니다. 생산량 `T01`만 선택하므로 표시 단위는 톤으로 설정하고 원문을 `UNIT_NM_RAW`에 보존합니다. 생산금액 항목 `T05~T08`을 조회하거나 더하지 않습니다.
- 총계/하위 분류, 지역, 판매형태, 어로/양식을 합산하지 않습니다. 동일 키의 같은 값만 중복 제거하고 값이 충돌하면 오류로 남깁니다. `-`, 공백, 자료 없음은 0톤이 아닙니다.
- 공식 오류 코드 `30`은 메타데이터 검증을 통과한 생산량 요청에서만 `notfound`로 구분합니다. 키·서버 오류는 이 상태와 구분합니다.
- 메타데이터와 결과는 서버 메모리에 최대 24시간 캐시합니다. API의 새 연간 자료는 캐시 만료 후 새 외부 조회에 반영됩니다. 이미 저장된 논문별 사본은 재조회 전까지 유지하며 사용자 논문·추출 결과를 서버 파일로 저장하지 않습니다.

## API 실패 시 공식 CSV 예비자료

[KOSIS 공식 대용량 다운로드](https://kosis.kr/statisticsList/mass/mass_list.jsp?org_id=101&tbl_id=DT_1EW0004&srh_prd=Y)에서 2025년 파일 `101_DT_1EW0004_Y_2025.csv`를 확인했습니다. 생성일은 2026-11-30, 다운로드일은 2026-12-24입니다. 이 파일에서 검토한 코드 쌍·전국·판매형태 전체의 `생산량:계`만 추린 14행을 `server/data/kosis-fisheries-2025.json`에 보관합니다. 이는 공공 통계 참조자료이며 논문 추출 결과 저장소가 아닙니다.

실시간 요청이 실패하거나 API 키가 없으면 이 자료를 제공하되 `source_mode=official_csv_snapshot`, `snapshot_year`, `snapshot_generated`, `snapshot_downloaded`, `live_status`, `live_reason`을 함께 표시해야 합니다. API가 정상적으로 자료 없음을 반환하면 예비자료로 덮지 않습니다. 공식 CSV에는 소수점 넷째 자리 반올림이 있어 API의 더 긴 소수점 값과 문자열이 다를 수 있습니다. 예비자료를 최신 실시간 수치로 표시하지 않습니다.

파일을 갱신하려면 위 공식 다운로드에서 새 연간 CSV를 받아, CP949 인코딩의 3번째 줄 헤더를 읽고 다음 조건만 선택합니다: 등록된 `(C어업별,C품종별)` 쌍, `C행정구역별=00`, `C판매형태별=0`, 항목 `생산량:계`. 코드 앞의 작은따옴표는 제거합니다. 관측값은 원문 문자열을 유지하고 파일명·생성일·다운로드일·다운로드 ZIP SHA-256을 갱신합니다. 새로운 품종을 추가할 때에는 코드 메타데이터와 학명 출처를 먼저 검토합니다. 예비자료 자체는 자동 갱신하지 않으며 실시간 API가 주 경로입니다.

## 반환 필드와 검증

- `observations`: 원자료 필드와 `UNIT_NM_RAW`, `numeric_tonnes`. `group_rows`는 연도·품종·어업별 표시/내보내기용 요약입니다.
- `scope`, `is_species_total`, `group_label`, `group_note`, `mapping_sources`, `mapping_reviewed`: 품종군 연결의 근거와 한계.
- `source_mode`, `table_url`, `requests`: 자료 경로와 비밀키가 제거된 메타/API 출처. `method_observations`는 별도 표의 어법 참고자료입니다.
- `missing_series`: 검토한 코드 중 조회기간 응답이 없었던 어업/품종 쌍. 값은 생성하지 않습니다.

88번 논문의 틸라피아군은 2023/2024/2025년 각각 213.794/188.776/146.818톤이고, 내수면 양식 자료도 같은 값을 반환했습니다. 3번 논문의 조피볼락은 2025년 연근해 1,313.8471톤, 해면양식 11,820.60085톤을 반환했습니다. 흰다리새우 해면양식은 2025년 7,901.273톤입니다. 이 값은 관련 품종의 국내 생산량이며 독성 실험 결과·노출량 또는 추출 정확도의 평가값이 아닙니다.

틸라피아·조피볼락·흰다리새우·넙치·무지개송어·참굴·잉어·뱀장어의 8개 입력 학명에서 실시간 기본 표 응답을 확인했습니다. 내수면 참고 어법 표도 확인했으며, 잉어와 비단잉어는 품종별 요청으로 나누어 지연을 줄였습니다.

`node --test tests/kosis.test.mjs`는 품종군 표시, 통계부호와 실제 0 구분, 중복 총계 제외, 분류 변경 차단, 과거 CSV 표시, 캐시 및 비밀키 제거를 검사합니다.
