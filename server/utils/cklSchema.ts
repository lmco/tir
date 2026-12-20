import { MalformedXmlError, validateXml, XmlTooLargeError } from "./validateXml";

const CKL_SCHEMA = "U_Checklist_Schema_V2.xsd";

type CklSchemaFinding = { reason: string; errors: string[] };

const checkCklSchema = (xml: Buffer): CklSchemaFinding | undefined => {
  try {
    const { valid, errors } = validateXml(xml, CKL_SCHEMA);
    return valid ? undefined : { reason: "invalid", errors };
  } catch (error) {
    if (error instanceof MalformedXmlError) {
      return { reason: "malformed", errors: error.errors };
    }
    if (error instanceof XmlTooLargeError) {
      return { reason: "too-large", errors: [error.message] };
    }
    return { reason: "error", errors: [String(error)] };
  }
};

export const logCklSchemaFindings = (xml: Buffer, fileName: string): void => {
  const finding = checkCklSchema(xml);
  if (!finding) {
    return;
  }

  logger.warning({
    service: "SchemaValidation",
    event: "ckl.schema.failed",
    message: `CKL v2 schema check failed (${finding.reason}) for ${fileName}, importing anyway.`,
    fileName,
    ...finding,
  });
};
