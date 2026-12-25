/** The engine in its own thread. Questions are answered one at a time, in order. */
import { WorkbookError } from "../engine/errors.ts";
import type { Answered, Asked } from "./protocol.ts";
import { View } from "./view.ts";

const view = new View();
let last = Promise.resolve();
const reply = (message: Answered) => postMessage(message);

addEventListener("message", ({ data }: MessageEvent<Asked>) => {
  last = last.then(async () => {
    try {
      const answer = await (view[data.name] as (...input: unknown[]) => unknown)(...data.input);
      reply({ key: data.key, answer });
    } catch (problem) {
      const known = problem instanceof WorkbookError;
      if (!known) console.error(problem);
      reply({ key: data.key, code: known ? problem.code : "unexpected", file: known ? problem.file : undefined });
    }
  });
});
