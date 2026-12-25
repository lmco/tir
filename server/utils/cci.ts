import { parseStringPromise } from "xml2js";
import { Transaction } from "sequelize";
import { asList } from "../../lib/checklistFields";
import { CciList, CciItem, CciReference, PolicyDocument } from "../../db/models";
import {
  MalformedXmlError,
  validateXml,
  XmlTooLargeError,
  type XmlValidationResult,
} from "./validateXml";

import type { ProgressStreamer } from "~/server/utils/progressBar";

let runningImport: Promise<{ success: boolean; error?: string }> | null = null;

// One import at a time per server process: two imports of overlapping lists
// would otherwise share the newest row and could mark each other complete.
export const importCciList = async (
  xml: string,
  streamer: ProgressStreamer,
): Promise<{ success: boolean; error?: string }> => {
  if (runningImport) {
    return { success: false, error: "A CCI import is already running. Try again when it has finished." };
  }
  runningImport = runCciImport(xml, streamer);
  try {
    return await runningImport;
  } finally {
    runningImport = null;
  }
};

const runCciImport = async (
  xml: string,
  streamer: ProgressStreamer,
): Promise<{ success: boolean; error?: string }> => {
  streamer.status("Parsing XML");
  const jsonObj = await parseStringPromise(xml, { explicitArray: false });

  const cciListDate = jsonObj.cci_list.metadata.publishdate;

  const newestList = await CciList.findOne({ order: [["publishdate", "DESC"]] });
  const newerListExists = newestList && newestList.publishdate > cciListDate;
  const sameListComplete = newestList && newestList.publishdate === cciListDate && newestList.importComplete;
  if (newerListExists || sameListComplete) {
    return { success: false, error: "Newer CCIList already imported." };
  }

  const newCciList = newestList ?? CciList.build();
  newCciList.publishdate = cciListDate;
  newCciList.version = jsonObj.cci_list.metadata.version;
  newCciList.importComplete = false;
  newCciList.lastUpdate = new Date().toISOString();
  let cciImportTransaction = await sequelize.transaction({ type: Transaction.TYPES.IMMEDIATE });

  try {
    await newCciList.save({ transaction: cciImportTransaction });
    const currentCciItems = await CciItem.findAll({
      where: { CciListId: newCciList.id },
      transaction: cciImportTransaction,
    });
    const currentPolicyDocuments = await PolicyDocument.findAll({ transaction: cciImportTransaction });
    const currentCciReferences = await CciReference.findAll({ transaction: cciImportTransaction });
    const items = asList<any>(jsonObj.cci_list.cci_items.cci_item);
    streamer.status(`Number of CCI Items ${items.length}`);
    streamer.progress(0);
    let lastPercentage = -1;
    for (let index = 0; index < items.length; index++) {
      const item = items[index];

      const existingCciItem = currentCciItems.find((ci) => ci.cciId === item.$.id);

      let cciItem;

      if (!existingCciItem || item.publishdate > existingCciItem?.publishdate) {
        let typePolicy = false;
        let typeTechnical = false;

        if (typeof item.type === "string") {
          typePolicy = item.type === "policy";
          typeTechnical = item.type === "technical";
        } else if (Array.isArray(item.type)) {
          typePolicy = item.type.includes("policy");
          typeTechnical = item.type.includes("technical");
        }

        [cciItem] = await CciItem.upsert(
          {
            cciId: item.$.id,
            status: item.status,
            publishdate: item.publishdate,
            contributor: item.contributor,
            definition: item.definition,
            typePolicy,
            typeTechnical,
            CciListId: newCciList.id,
          },
          { transaction: cciImportTransaction },
        );
      } else {
        cciItem = existingCciItem;
      }

      if (item.references && item.references.reference) {
        let references = item.references.reference;

        if (!Array.isArray(references)) {
          references = [references];
        }
        for (const ref of references) {
          const policyDocKey = `${ref.$.title}-${ref.$.version}`;
          const existingPolicyDoc = currentPolicyDocuments.find(
            (pd) => `${pd.title}-${pd.version}` === policyDocKey,
          );

          let policyDocument: PolicyDocument;
          if (!existingPolicyDoc) {
            policyDocument = await PolicyDocument.create(
              {
                title: ref.$.title,
                version: ref.$.version,
              },
              { transaction: cciImportTransaction },
            );
            currentPolicyDocuments.push(policyDocument);
          } else {
            policyDocument = existingPolicyDoc;
          }

          const refKey = `${policyDocument.id}-${ref.$.index}`;
          const existingRef = currentCciReferences.find(
            (cr) => `${cr.PolicyDocumentId}-${cr.index}` === refKey,
          );

          let cciReference: CciReference;
          if (!existingRef) {
            cciReference = await CciReference.create(
              {
                PolicyDocumentId: policyDocument.id,
                creator: ref.$.creator,
                location: ref.$.location,
                index: ref.$.index,
              },
              { transaction: cciImportTransaction },
            );

            await cciItem.addCciReference(cciReference, {
              transaction: cciImportTransaction,
            });
            currentCciReferences.push(cciReference);
          } else {
            cciReference = existingRef;
          }

          const existingAssociation = await cciItem.hasCciReference(cciReference, {
            transaction: cciImportTransaction,
          });

          // If the association does not exist, create it
          if (!existingAssociation) {
            await cciItem?.addCciReference(cciReference, { transaction: cciImportTransaction });
          }
        }
      }

      // Sqlite lock will time out if we try to transact a full index
      if (sequelize.getDialect() === "sqlite") {
        if (item.$.id === "CCI-002500") {
          await cciImportTransaction.commit();
          cciImportTransaction = await sequelize.transaction({ type: Transaction.TYPES.IMMEDIATE });
        }
      }
      streamer.status(
        `Processing ${index + 1}/${items.length}: ${item.$.id}`,
      );
      const progress = Math.round(((index + 1) / items.length) * 100);

      if (progress !== lastPercentage) {
        streamer.progress(progress);
        lastPercentage = progress;
      }
    }

    const storedList = await CciList.findByPk(newCciList.id, { transaction: cciImportTransaction });
    if (storedList?.publishdate !== cciListDate) {
      throw new Error(`The CCI list row now holds ${storedList?.publishdate ?? "no list"}, not ${cciListDate}`);
    }
    await newCciList.update({ importComplete: true, lastUpdate: new Date().toISOString() }, { transaction: cciImportTransaction });
    await cciImportTransaction.commit();

    return { success: true, error: "" };
  } catch (error) {
    logger.error("CCI import error", error);
    await cciImportTransaction.rollback();
    return { success: false, error: `CCI Import failed. ${error}` };
  }
};

export const verifyCciList = (
  xmlData: Buffer,
): { result: boolean; error: boolean; errormsg: string } => {
  let validation: XmlValidationResult;
  try {
    validation = validateXml(xmlData, "cci.xsd");
  } catch (error) {
    if (error instanceof MalformedXmlError) {
      return { result: false, error: true, errormsg: `Error parsing XML` };
    }
    if (error instanceof XmlTooLargeError) {
      logger.error({ service: "SchemaValidation", message: error.message });
      return { result: false, error: true, errormsg: error.message };
    }
    logger.error(error);
    return { result: false, error: true, errormsg: "Error attempting cci xml validation" };
  }

  if (validation.valid) {
    return { result: true, error: false, errormsg: "" };
  }

  validation.errors.forEach((error) =>
    logger.error({ service: "SchemaValidation", message: error }),
  );
  return { result: false, error: true, errormsg: "CCI XML validation failed." };
};

export async function getReference(cci: string, policyDocumentId?: number) {
  const reference = await CciReference.findOne({
    include: [
      {
        model: CciItem,
        where: {
          cciId: cci,
        },
      },
      {
        model: PolicyDocument,
        where: {
          id: policyDocumentId,
        },
      },
    ],
  });

  return reference;
}

export function getIndexesByCciIds(cciIds: string[], cciData: CciItem[]): string[] {
  return cciIds.map((cciId) => {
    const item = cciData.find((item) => item.cciId === cciId);

    if (item && item.CciReferences && item.CciReferences.length > 0) {
      return item.CciReferences[0].index;
    }

    return "";
  });
}
