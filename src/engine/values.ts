/** Contents of cells, numbered. Two cells of any of the workbooks hold the same thing when they have the same number. */
export const EMPTY = 0, NUMBER = 1, TEXT = 2, BOOLEAN = 3, ERROR = 4;

/** Where a text that is more than its characters was read: what is inside its element, and the prefix used there. */
export interface Markup {
  bytes: Uint8Array;
  from: number;
  to: number;
  prefix: string;
}

export class Values {
  readonly kinds: number[] = [EMPTY];
  readonly data: (number | string | boolean | undefined)[] = [undefined];
  readonly markup = new Map<number, Markup>();
  readonly #numbers = new Map<number, number>();
  readonly #texts = new Map<string, number>();
  readonly #rich = new Map<string, number>();
  readonly #others = new Map<string, number>();

  #add(kind: number, value: number | string | boolean) {
    this.kinds.push(kind);
    return this.data.push(value) - 1;
  }
  number(value: number): number {
    let id = this.#numbers.get(value);
    if (id === undefined) this.#numbers.set(value, (id = this.#add(NUMBER, value)));
    return id;
  }
  text(value: string): number {
    let id = this.#texts.get(value);
    if (id === undefined) this.#texts.set(value, (id = this.#add(TEXT, value)));
    return id;
  }
  /** Text whose runs have formats of their own. It differs from the same text written plainly, and is copied as it was read. */
  rich(value: string, runs: string, markup: Markup): number {
    const key = `${runs}\n${value}`;
    let id = this.#rich.get(key);
    if (id === undefined) {
      this.#rich.set(key, (id = this.#add(TEXT, value)));
      this.markup.set(id, markup);
    }
    return id;
  }
  boolean(value: boolean): number {
    const key = value ? "TRUE" : "FALSE";
    let id = this.#others.get(key);
    if (id === undefined) this.#others.set(key, (id = this.#add(BOOLEAN, value)));
    return id;
  }
  error(value: string): number {
    let id = this.#others.get(value);
    if (id === undefined) this.#others.set(value, (id = this.#add(ERROR, value)));
    return id;
  }
}

/** A list of integers that grows. */
export class Ints {
  data: Int32Array;
  length = 0;
  constructor(capacity = 1024) {
    this.data = new Int32Array(capacity);
  }
  push(value: number) {
    if (this.length === this.data.length) {
      const data = new Int32Array(this.length * 2);
      data.set(this.data);
      this.data = data;
    }
    this.data[this.length++] = value;
  }
  done(): Int32Array {
    return this.data.slice(0, this.length);
  }
}
