import { z } from "zod";
import { H3String, H3OptionalString } from "./h3";

const digitsOnly = z.string().regex(/^\d+$/, { message: "Expected a whole number." });
const positiveInt = z.number().int().positive();

export const BoundaryIdSchema = H3String.pipe(digitsOnly).transform(Number).pipe(positiveInt);

export const BoundaryIdOptionalSchema = H3OptionalString.pipe(digitsOnly.optional())
  .transform((s) => (s === undefined ? undefined : Number(s)))
  .pipe(positiveInt.optional());
