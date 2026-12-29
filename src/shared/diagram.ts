export const diagramAsset = 'mermaid-11.17.2.js.gz'
export const beautifulAsset = 'beautiful/beautiful-mermaid-1.1.3.js.gz'
export const beautifulDigest = '29be8947e4ba72f4c0a025bf67aedab771f7ba9f1d51e0fc3d7a67b8c397c270'
export type DiagramKind = 'beautiful' | 'native'

// 美化库会把不认识的图形当成流程图，并可能静默忽略扩展语法。保守分流，原文不改写。
export function supportsBeautiful(code: string) {
  if (code.length > 12000 || /%%\{|^\s*---\s*$|;\s*\S|@\{|^\s*(?:click|linkStyle|style|classDef|accTitle|accDescr|direction|autonumber|create participant|destroy participant)\b/im.test(code)) return false
  const header = code.trim().split('\n', 1)[0].trim()
  if (!/^(?:(?:graph|flowchart)\s+(?:TD|TB|BT|LR|RL)|stateDiagram(?:-v2)?|sequenceDiagram|classDiagram|erDiagram|xychart(?:-beta)?(?:\s+horizontal)?)$/i.test(header)) return false
  if (/^(?:graph|flowchart)\b/i.test(header) && /(?:-->|==>|-\.->|---)\s*$|\s&\s|--\s+[^\n]+?\s+-->|:::|<br\s*\/?>/im.test(code)) return false
  return true
}
export const diagramDigest = '581ed7d74bd9048d0e3a91363927d72ef22942d7722546b27f7cc29e35390eb8'
export const chunkBytes = 256 * 1024
export const maxDiagramLength = 50_000

export function complexDiagram(code: string) {
  return code.length > 3000 || code.split('\n', 62).length > 60 || (code.match(/-->|---|==>|-\.->|->>|-->>|;/g)?.length ?? 0) > 65
}

/** 按近用顺序淘汰，同时限制总字符数，避免长期对话累积。 */
export class DiagramCache {
  private data = new Map<string, string>()
  private size = 0
  constructor(private limit = 16, private chars = 3_000_000) {}
  get(key: string) {
    const value = this.data.get(key)
    if (value) { this.data.delete(key); this.data.set(key, value) }
    return value
  }
  set(key: string, value: string) {
    this.remove(key)
    if (value.length + key.length > this.chars) return
    this.data.set(key, value); this.size += key.length + value.length
    while (this.data.size > this.limit || this.size > this.chars) this.remove(this.data.keys().next().value!)
  }
  private remove(key: string) {
    const value = this.data.get(key)
    if (value !== undefined) { this.size -= key.length + value.length; this.data.delete(key) }
  }
  clear() { this.data.clear(); this.size = 0 }
}
