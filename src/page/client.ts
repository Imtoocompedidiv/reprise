/** The page's side of the conversation with the engine. */
import type { Answered, Asked, Questions } from "./protocol.ts";

export class Refused extends Error {
  readonly code: string;
  readonly file: string | undefined;
  constructor(code: string, file?: string) {
    super(code);
    this.code = code;
    this.file = file;
  }
}

const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
const waiting = new Map<number, { resolve: (answer: never) => void; reject: (problem: Error) => void }>();
let count = 0;

worker.addEventListener("message", ({ data }: MessageEvent<Answered>) => {
  const asked = waiting.get(data.key);
  waiting.delete(data.key);
  if ("code" in data) asked?.reject(new Refused(data.code, data.file));
  else asked?.resolve(data.answer as never);
});
// A thread that dies answers nothing any more. Memory is the usual cause.
worker.addEventListener("error", () => {
  for (const { reject } of waiting.values()) reject(new Refused("unexpected"));
  waiting.clear();
});

export function ask<K extends keyof Questions>(name: K, ...input: Parameters<Questions[K]>): Promise<ReturnType<Questions[K]>> {
  const key = ++count;
  return new Promise((resolve, reject) => {
    waiting.set(key, { resolve, reject });
    worker.postMessage({ key, name, input } as Asked);
  });
}
