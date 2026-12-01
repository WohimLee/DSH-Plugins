declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap { sessionBridge: keyof typeof zh }
}
const zh = {
  from: '来自其他会话的 Agent', openSource: '打开来源会话',
  sourceUnavailable: '来源会话当前不可用', more: '展开更多', less: '收起',
  copy: '复制消息', copied: '已复制', copyFailed: '复制失败，请选择正文复制',
  timeLocale: 'zh-CN',
};
const en: Record<keyof typeof zh, string> = {
  from: 'Sent by an Agent from another chat', openSource: 'Open source chat',
  sourceUnavailable: 'Source chat is currently unavailable', more: 'Show more', less: 'Show less',
  copy: 'Copy message', copied: 'Copied', copyFailed: 'Copy failed. Select the message to copy it.',
  timeLocale: 'en-US',
};
export const messages = { zh, en };
