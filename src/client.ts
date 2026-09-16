import type { Request } from "./core/worker";
export class Engine {
  private worker: Worker;
  private sequence = 0;
  private pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  constructor() {
    this.worker = new Worker(new URL("./core/worker.ts", import.meta.url), { type: "module" });
    this.worker.onmessage = (e) => {
      const p = this.pending.get(e.data.id);
      if (!p) return;
      this.pending.delete(e.data.id);
      if (e.data.error) p.reject(new Error(e.data.error));
      else p.resolve(e.data.result);
    };
    this.worker.onerror = () =>
      this.close("Le moteur s’est arrêté. Rouvrez votre dossier ou rechargez les fichiers.");
  }
  request<T>(data: Request): Promise<T> {
    return new Promise((resolve, reject) => {
      const id = ++this.sequence;
      this.pending.set(id, { resolve: (value) => resolve(value as T), reject });
      this.worker.postMessage({ ...data, id });
    });
  }
  close(message = "Traitement annulé.") {
    this.worker.terminate();
    for (const p of this.pending.values()) p.reject(new Error(message));
    this.pending.clear();
  }
}
export function download(
  bytes: Uint8Array | string,
  filename: string,
  type = "application/octet-stream",
) {
  const blob = new Blob([typeof bytes === "string" ? bytes : Uint8Array.from(bytes)], { type });
  const url = URL.createObjectURL(blob),
    link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
