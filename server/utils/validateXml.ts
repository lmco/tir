import { isUtf8 } from "buffer";
import * as fs from "fs";
import * as path from "path";
import { pathToFileURL } from "node:url";
import {
  ParseOption,
  XmlBufferInputProvider,
  XmlDocument,
  XmlParseError,
  XsdValidator,
  xmlRegisterInputProvider,
} from "libxml2-wasm";
import * as libxml2 from "libxml2-wasm/lib/libxml2.mjs";

export interface XmlValidationResult {
  valid: boolean;
  errors: string[];
}

export class MalformedXmlError extends Error {
  readonly errors: string[];

  constructor(errors: string[]) {
    super("The XML file is not well formed.");
    this.errors = errors;
  }
}

export class XmlTooLargeError extends Error {
  constructor() {
    super("The XML file is too large to validate.");
  }
}

const SCHEMA_DIR = path.resolve("lib/schema");
const MAX_REPORTED_ERRORS = 100;
// libxml2-wasm copies the upload into the heap without checking its allocation.
const MAX_DOCUMENT_BYTES = 350 * 1024 * 1024;
const UPLOAD_PARSE_OPTIONS = ParseOption.XML_PARSE_BIG_LINES | ParseOption.XML_PARSE_NO_XXE;

const { addFunction } = libxml2 as unknown as {
  addFunction: (handler: (data: number, error: number) => void, signature: string) => number;
};
const pointerOf = (disposable: XmlDocument | XsdValidator) =>
  (disposable as unknown as { _ptr: number })._ptr;

// libxml2 reports an exhausted wasm heap as a fatal error with an empty message.
const isOutOfMemory = (message: string) => message.trim() === "";

const collected = { errors: [] as string[], count: 0, outOfMemory: false };

// XsdValidator.validate builds an XPath for every error, which is quadratic in sibling count.
const collectError = addFunction((_data, error) => {
  const message = libxml2.XmlErrorStruct.message(error);
  if (isOutOfMemory(message)) {
    collected.outOfMemory = true;
    return;
  }
  collected.count++;
  if (collected.errors.length >= MAX_REPORTED_ERRORS) {
    return;
  }
  collected.errors.push(`line ${libxml2.XmlErrorStruct.line(error)}: ${message.trim()}`);
}, "vii");

const validators = new Map<string, { validator: XsdValidator; schemaDoc: XmlDocument }>();
let schemaFiles: Record<string, Buffer> | undefined;

// libxml resolves schemaLocation with forward slashes. path.join on Windows
// uses backslashes, so a registered C:\...\xml.xsd never matches C:/.../xml.xsd.
const schemaLookupKeys = (file: string): string[] => {
  const slashed = file.replaceAll("\\", "/");
  return [...new Set([file, slashed, pathToFileURL(file).href])];
};

const loadSchemaFiles = (): Record<string, Buffer> => {
  if (schemaFiles) {
    return schemaFiles;
  }
  const loaded: Record<string, Buffer> = {};
  for (const name of fs.readdirSync(SCHEMA_DIR)) {
    const file = path.join(SCHEMA_DIR, name);
    const bytes = fs.readFileSync(file);
    for (const key of schemaLookupKeys(file)) {
      loaded[key] = bytes;
    }
  }
  xmlRegisterInputProvider(new XmlBufferInputProvider(loaded));
  schemaFiles = loaded;
  return schemaFiles;
};

const loadValidator = (schemaFile: string): XsdValidator => {
  const cached = validators.get(schemaFile);
  if (cached) {
    return cached.validator;
  }

  const url = path.join(SCHEMA_DIR, schemaFile).replaceAll("\\", "/");
  const schemaBuffer = loadSchemaFiles()[url];
  if (!schemaBuffer) {
    throw new Error(`Unknown XML schema ${schemaFile}.`);
  }

  const schemaDoc = XmlDocument.fromBuffer(schemaBuffer, { url });
  try {
    const validator = XsdValidator.fromDoc(schemaDoc);
    // The compiled schema keeps pointers into its source document.
    validators.set(schemaFile, { validator, schemaDoc });
    return validator;
  } catch (error) {
    schemaDoc.dispose();
    throw error;
  }
};

const importerText = (xml: Buffer | string): Buffer => {
  if (typeof xml === "string") {
    return Buffer.from(xml);
  }
  // The importers read every upload as UTF-8 text, so validate that text, whatever it declares.
  return isUtf8(xml) ? xml : Buffer.from(xml.toString("utf-8"));
};

const parseDocument = (xml: Buffer | string): XmlDocument => {
  const bytes = importerText(xml);
  if (bytes.length > MAX_DOCUMENT_BYTES) {
    throw new XmlTooLargeError();
  }

  try {
    return XmlDocument.fromBuffer(bytes, { option: UPLOAD_PARSE_OPTIONS, encoding: "UTF-8" });
  } catch (error) {
    if (!(error instanceof XmlParseError)) {
      throw error;
    }
    const details = error.details ?? [];
    if (details.some((detail) => isOutOfMemory(detail.message))) {
      throw new XmlTooLargeError();
    }
    const messages = details.map((detail) => `line ${detail.line}: ${detail.message.trim()}`);
    throw new MalformedXmlError(
      (messages.length ? messages : [error.message]).slice(0, MAX_REPORTED_ERRORS),
    );
  }
};

const runValidation = (validator: XsdValidator, doc: XmlDocument): XmlValidationResult => {
  const context = libxml2.xmlSchemaNewValidCtxt(pointerOf(validator));
  if (!context) {
    throw new XmlTooLargeError();
  }
  collected.errors = [];
  collected.count = 0;
  collected.outOfMemory = false;

  try {
    libxml2.xmlSchemaSetValidStructuredErrors(context, collectError, 0);
    const status = libxml2.xmlSchemaValidateDoc(context, pointerOf(doc));
    if (collected.outOfMemory) {
      throw new XmlTooLargeError();
    }
    if (status === 0) {
      return { valid: true, errors: [] };
    }
    if (!collected.errors.length) {
      throw new Error(`Schema validation failed with status ${status} and no error.`);
    }

    const hidden = collected.count - collected.errors.length;
    return {
      valid: false,
      errors:
        hidden > 0 ? [...collected.errors, `${hidden} more errors not shown.`] : collected.errors,
    };
  } finally {
    libxml2.xmlSchemaFreeValidCtxt(context);
    collected.errors = [];
  }
};

export const validateXml = (xml: Buffer | string, schemaFile: string): XmlValidationResult => {
  const validator = loadValidator(schemaFile);
  const doc = parseDocument(xml);
  try {
    return runValidation(validator, doc);
  } finally {
    doc.dispose();
  }
};
