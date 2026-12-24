export class RuntimeFault extends Error {
  // `step` names the preflight step that failed so the UI can say which one and offer a retry.
  constructor(code, message, { step } = {}) {
    super(message)
    this.code = code
    if (step) this.step = step
  }
}

export const stepTimeout = (step, ms) => new RuntimeFault('cli-timeout',
  `CLI 预检超时：${step}超过 ${Math.round(ms / 1000)} 秒没有返回，请检查网络和代理后重试`, { step })

export function providerFault(error) {
  if (error instanceof RuntimeFault) return error
  const message = String(error?.remoteMessage ?? error?.message ?? error ?? '')
  if (/quota|rate.?limit|usage[_ ]limit|out of credits|insufficient[_ ]credits|\b429\b/i.test(message)) return new RuntimeFault('rate-limited', '服务额度已用尽或暂时限流')
  if (/model_(?:not_found|unavailable|not_supported)|(?:unknown|unsupported|unavailable|invalid)\s+model|model\b.{0,120}\b(?:not found|not available|not supported|does not exist|does not support)/i.test(message)) {
    return new RuntimeFault('model-rejected', '上游拒绝所选型号，请核对中转支持的完整型号')
  }
  if (/\b(?:404|405)\b|not_found_error/i.test(message)) {
    return new RuntimeFault('endpoint-route', '上游未找到请求路径，请核对 Base URL')
  }
  if (/\b407\b|proxy authentication|proxy connect/i.test(message)) {
    return new RuntimeFault('proxy-connection', '代理连接失败，请检查代理可用性和认证')
  }
  if (/\b(?:401|403)\b|invalid[_ ](?:api[_ ]?key|token)|authentication_failed|permission_error/i.test(message)) {
    return new RuntimeFault('credentials-rejected', '上游拒绝认证，请核对凭据和认证头类型')
  }
  if (/authentication|missing[_ ]credential|no api key|login required|not (?:logged|signed) in|no credentials|sign.?in required/i.test(message)) {
    return new RuntimeFault('needs-login', '请完成该运行时的账号登录')
  }
  if (/\b400\b|invalid_request_error/i.test(message)) {
    return new RuntimeFault('request-rejected', '上游拒绝请求，请核对型号、思考力度和 Base URL')
  }
  if (/timed? ?out|ECONN|fetch failed|network|socket|proxy|\b50[234]\b/i.test(message)) {
    return new RuntimeFault('connection-failed', '无法连接模型服务')
  }
  return new RuntimeFault('runtime-failed', '运行时未完成本轮')
}

export function safeDetail(text) {
  if (typeof text !== 'string') return ''
  return text.replace(/\b(?:Bearer\s+\S+|(?:sk-|ghp_|eyJ)[\w.-]{8,})/gi, '[已隐藏]')
    .replace(/((?:API[_-]?KEY|AUTH[_-]?TOKEN|PASSWORD|CLIENT[_-]?SECRET)\s*[=:]\s*)\S+/gi, '$1[已隐藏]')
    .slice(0, 1000)
}
