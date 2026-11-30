declare module '@deepseek-ai/dsh-typert-protocol' {
  export class TypertRemoteService {
    constructor(ctx: any, serviceKey: string, options?: { namespace?: string })
    ctx: any
  }
  export function Remote(options: string | { name: string; resources: Record<string, (value: unknown) => unknown> }): (method: any, context: ClassMethodDecoratorContext) => void
}
