/** Reasons for which a file is refused. The page translates the code, the command line prints the message. */
const MESSAGES = {
  "not-zip": "This is not an .xlsx file.",
  "old-or-encrypted": "This file is password-protected or in the old .xls format. Save it as .xlsx without a password.",
  "zip": "The archive is damaged or uses an unsupported ZIP feature.",
  "too-big": "The archive is larger than this program accepts once unpacked.",
  "xml": "A part of the workbook is not valid XML.",
  "structure": "The file is an archive but its workbook structure is incomplete.",
  "binary": "Binary workbooks (.xlsb) are not supported. Save the file as .xlsx.",
  "dates": "The three workbooks do not count dates from the same year (1900 or 1904), so their values cannot be mixed.",
  "limits": "The result would exceed the size of a sheet.",
} as const;
export type Refusal = keyof typeof MESSAGES;

export class WorkbookError extends Error {
  readonly code: Refusal;
  readonly detail: string;
  /** Name of the file at fault, when there is one. */
  file?: string;
  constructor(code: Refusal, detail = "") {
    super(detail ? `${MESSAGES[code]} (${detail})` : MESSAGES[code]);
    this.name = "WorkbookError";
    this.code = code;
    this.detail = detail;
  }
}
