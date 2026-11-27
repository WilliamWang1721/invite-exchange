// worker 用到的 node:crypto（Workers 开了 nodejs_compat，Node 原生就有）。只声明用到的部分，免得引入整套 Node 类型。
declare module 'node:crypto' {
  interface Hash {
    update(data: string, encoding?: 'utf8'): Hash
    digest(encoding: 'hex'): string
  }
  export function createHash(algorithm: string): Hash
}
