import { errors as formidableErrors } from "formidable";

export const MAX_UPLOAD_BYTES = 350 * 1024 * 1024;

export const uploadError = (error: { code?: number }) => {
  switch (error.code) {
    case formidableErrors.noEmptyFiles:
      return createError({
        statusCode: 400,
        statusMessage: "The upload contains an empty file. Remove it and try again.",
      });
    case formidableErrors.maxFieldsExceeded:
      return createError({
        statusCode: 413,
        statusMessage: "Too many files in one import. Import fewer files at a time.",
      });
    case formidableErrors.biggerThanMaxFileSize:
    case formidableErrors.biggerThanTotalMaxFileSize:
      return createError({
        statusCode: 413,
        statusMessage: `The upload is larger than the ${MAX_UPLOAD_BYTES / 1024 / 1024} MB limit.`,
      });
    default:
      return error;
  }
};
