/** 사용자에게 전달할 오류만 명시적으로 지정합니다. 원문/키/외부 오류 본문은 노출하지 않습니다. */
export class ApiError extends Error {
  constructor(status, code, message, meta) {
    super(message);
    this.status = status;
    this.code = code;
    this.meta = meta;
  }
}
