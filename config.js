/* 공개 설정입니다. API 키나 접속 토큰을 넣지 마세요.
 * 로컬 실행에서는 현재 서버의 /api를 사용합니다.
 * 배포된 대시보드는 아래 Render 주소에 자동 연결합니다.
 */
window.FISH_CONFIG = {
  apiBaseUrl: ["localhost", "127.0.0.1", "[::1]"].includes(
    window.location.hostname,
  )
    ? ""
    : "https://fish-toxicity-api.onrender.com",
};
