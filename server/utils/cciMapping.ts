import { CciItem, CciReference } from "~/db/models";

const CCI_CONTROL_INDEX =
  /^([A-Z]{2})-\s*(\d+)(?:\s*\((\d+)\))?(?:\.\d+)*(?:\s*\([A-Z0-9]+(?:\s+(?:AND|OR)\s+[A-Z0-9]+)*\)|\s+(?:[A-Z]|\d+))*$/;

function stripZeroPadding(digits: string): string {
  return digits.replace(/^0+(?=\d)/, "");
}

export function normalizeCciControlIndex(index: string): string | null {
  const controlMatch = index.trim().toUpperCase().match(CCI_CONTROL_INDEX);
  if (!controlMatch) return null;

  const [, family, control, enhancement] = controlMatch;
  const enhancementSuffix = enhancement === undefined ? "" : `(${stripZeroPadding(enhancement)})`;
  return `${family}-${stripZeroPadding(control)}${enhancementSuffix}`;
}

export async function getCciMappingData(policyDocumentId: number | null | undefined) {
  const cciItems =
    policyDocumentId == null
      ? []
      : await CciItem.findAll({
          attributes: ["cciId", "definition"],
          include: [
            {
              model: CciReference,
              attributes: ["index"],
              through: { attributes: [] },
              where: {
                PolicyDocumentId: policyDocumentId,
              },
            },
          ],
        });
  const cciItemMap = new Map(cciItems.map((item) => [item.cciId, item]));
  const cciMap = new Map<string, string[]>();

  for (const cciItem of cciItems) {
    for (const ref of cciItem.CciReferences ?? []) {
      if (!ref.index) continue;

      const normalizedIndex = normalizeCciControlIndex(ref.index);
      if (!normalizedIndex) continue;

      const cciIds = cciMap.get(normalizedIndex) ?? [];

      if (!cciIds.includes(cciItem.cciId)) {
        cciIds.push(cciItem.cciId);
      }

      cciMap.set(normalizedIndex, cciIds);
    }
  }

  return {
    cciItemMap,
    cciMap,
  };
}
