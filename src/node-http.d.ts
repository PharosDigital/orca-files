// Types minimaux de node:http pour worker.test.ts (le plugin n'a pas @types/node).
declare module 'node:http' {
  export type IncomingMessage = {
    method?: string
    url?: string
    headers: Record<string, string | string[] | undefined>
    on(event: 'data', listener: (chunk: { toString(): string }) => void): IncomingMessage
    on(event: 'end', listener: () => void): IncomingMessage
  }
  export type ServerResponse = {
    writeHead(status: number, headers?: Record<string, string>): ServerResponse
    end(body?: string): void
  }
  export type Server = {
    listen(port: number, host: string, callback: () => void): Server
    address(): { port: number } | string | null
    close(callback?: (err?: Error) => void): Server
    closeAllConnections(): void
  }
  export function createServer(handler: (req: IncomingMessage, res: ServerResponse) => void): Server
}
